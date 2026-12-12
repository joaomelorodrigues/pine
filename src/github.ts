// GitHub PR and CI status for repositories opened in pine (Rule 6, Rule 8, Rule 11).
//
// Token resolution checks `<home>/.env` (`GITHUB_TOKEN`) first, then falls back to `gh auth token`
// (when the GitHub CLI is already installed and signed in on github.com) so owners don't have to
// paste a PAT manually. Tokens are kept strictly in daemon memory (never exported to process.env
// or agent shells, never persisted from `gh`), and go exclusively to GITHUB.url with
// redirect: "error" and publicOnlyAgent. Remote URLs are read locally through git() in the helper
// sandbox and never used to choose an API host.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fetch } from "undici";
import type { PineConfig } from "./config.ts";
import { setEnv, unsetEnv } from "./env-file.ts";
import { isLocalHost, publicOnlyAgent } from "./net.ts";
import { errText } from "./util.ts";
import { type GitPrBrief, type GitStackBrief, git } from "./workspace-view.ts";

/**
 * Fixed GitHub endpoints and secret name. Only tests move `url` or override `readGhToken`; hosts
 * parsed from `.git/config` are never contacted.
 */
export const GITHUB: {
	keyName: string;
	url: string;
	webOrigin: string;
	console: string;
	readGhToken?: () => Promise<string | undefined>;
} = {
	keyName: "GITHUB_TOKEN",
	url: "https://api.github.com",
	webOrigin: "https://github.com",
	console: "https://github.com/settings/personal-access-tokens",
};

const GH_FOUND_TTL_MS = 5 * 60_000;
const GH_MISSING_TTL_MS = 60_000;
let ghTokenCache: { at: number; token?: string } | undefined;
let ghTokenPending: Promise<string | undefined> | undefined;

/** Clear the in-memory `gh auth token` cache (for sign-out, token rotation, 401 backoff, or tests). */
export function clearGhTokenCache(): void {
	ghTokenCache = undefined;
	ghTokenPending = undefined;
}

function findGhBinary(): string | undefined {
	const exe = process.platform === "win32" ? "gh.exe" : "gh";
	const dirs = [
		...(process.env.PATH ?? process.env.Path ?? "").split(path.delimiter).filter((d) => path.isAbsolute(d)),
		...(process.platform === "win32"
			? [path.join(process.env.ProgramFiles || "C:\\Program Files", "GitHub CLI")]
			: ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]),
	];
	for (const dir of new Set(dirs)) {
		const full = path.join(dir, exe);
		try {
			if (fs.statSync(full).isFile()) return full;
		} catch {}
	}
	return undefined;
}

/** Read an existing github.com token non-interactively via `gh auth token` when the CLI is installed. */
async function readGhCliToken(): Promise<string | undefined> {
	const gh = findGhBinary();
	if (!gh) return undefined;
	const env: NodeJS.ProcessEnv = { GH_PROMPT_DISABLED: "1", NO_COLOR: "1" };
	for (const k of ["HOME", "PATH", "Path", "USER", "LOGNAME", "XDG_CONFIG_HOME", "GH_CONFIG_DIR", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "SystemRoot"]) {
		if (process.env[k] !== undefined) env[k] = process.env[k];
	}
	return await new Promise<string | undefined>((resolve) => {
		execFile(gh, ["auth", "token", "--hostname", "github.com"], { timeout: 3000, maxBuffer: 64 * 1024, env }, (err, stdout) => {
			if (err) return resolve(undefined);
			const token = String(stdout ?? "").trim();
			resolve(token && !/\s/.test(token) ? token : undefined);
		});
	});
}

/**
 * Resolve the active GitHub token: explicit `<home>/.env` `GITHUB_TOKEN` first, then cached
 * `gh auth token` fallback. Never writes the `gh` token to disk or exports it to child shells.
 */
export async function resolveGitHubToken(cfg: PineConfig): Promise<{ token: string; source: "env" | "gh" } | undefined> {
	if (cfg.githubToken) return { token: cfg.githubToken, source: "env" };
	const now = Date.now();
	if (ghTokenCache) {
		const ttl = ghTokenCache.token ? GH_FOUND_TTL_MS : GH_MISSING_TTL_MS;
		if (now - ghTokenCache.at < ttl) {
			if (!ghTokenCache.token) return undefined;
			if (ghTokenCache.token.length >= 8 && !cfg.secrets.includes(ghTokenCache.token)) cfg.secrets.push(ghTokenCache.token);
			return { token: ghTokenCache.token, source: "gh" };
		}
	}
	if (!ghTokenPending) {
		const reader = GITHUB.readGhToken ?? readGhCliToken;
		const run = Promise.resolve()
			.then(() => reader())
			.then((t) => {
				const clean = typeof t === "string" ? t.trim() : "";
				const token = clean && !/\s/.test(clean) ? clean : undefined;
				ghTokenCache = { at: Date.now(), token };
				return token;
			})
			.catch(() => {
				ghTokenCache = { at: Date.now(), token: undefined };
				return undefined;
			})
			.finally(() => {
				if (ghTokenPending === run) ghTokenPending = undefined;
			});
		ghTokenPending = run;
	}
	const token = await ghTokenPending;
	if (!token) return undefined;
	if (token.length >= 8 && !cfg.secrets.includes(token)) cfg.secrets.push(token);
	return { token, source: "gh" };
}

const SLUG_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const GITHUB_REMOTE_PREFIX_RE = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)(.+)$/i;

/**
 * Extract `owner/repo` from a github.com HTTPS or SSH remote URL, rejecting credentials, other
 * hosts, extra path segments, query/hash components, and traversal.
 */
export function parseGitHubSlug(remoteUrl: string): string | undefined {
	const raw = remoteUrl.trim();
	if (!raw || /[\s\\?#%]/.test(raw)) return undefined;
	const match = GITHUB_REMOTE_PREFIX_RE.exec(raw);
	if (!match) return undefined;
	let rest = match[1];
	if (rest.endsWith("/")) rest = rest.slice(0, -1);
	if (rest.endsWith(".git")) rest = rest.slice(0, -4);
	if (!SLUG_RE.test(rest) || rest.includes("..")) return undefined;
	const [owner, repo] = rest.split("/");
	if (owner === "." || owner === ".." || repo === "." || repo === "..") return undefined;
	return `${owner}/${repo}`;
}

/** Read `remote.origin.url` through the read-only git sandbox and parse a github.com `owner/repo` slug. */
export async function repoGitHubSlug(dir: string): Promise<string | undefined> {
	const r = await git(dir, ["config", "--get", "remote.origin.url"]);
	if (r.code !== 0) return undefined;
	return parseGitHubSlug(r.out);
}

function validGitHubUrl(u: unknown): u is string {
	if (typeof u !== "string" || !u.startsWith(`${GITHUB.webOrigin}/`) || /\s/.test(u)) return false;
	try {
		return new URL(u).origin === GITHUB.webOrigin;
	} catch {
		return false;
	}
}

function normalizeCi(state: unknown): GitPrBrief["ci"] | undefined {
	if (state === "SUCCESS") return "pass";
	if (state === "FAILURE" || state === "ERROR") return "fail";
	if (state === "PENDING" || state === "EXPECTED") return "pending";
	return undefined;
}

function normalizePr(node: any): { branch: string; pr: GitPrBrief } | undefined {
	if (!node || typeof node !== "object") return undefined;
	const num = node.number;
	if (typeof num !== "number" || !Number.isInteger(num) || num <= 0) return undefined;
	if (!validGitHubUrl(node.url)) return undefined;
	let state: GitPrBrief["state"];
	if (node.state === "OPEN") state = node.isDraft === true ? "draft" : "open";
	else if (node.state === "MERGED") state = "merged";
	else if (node.state === "CLOSED") state = "closed";
	else return undefined;
	const branch = typeof node.headRefName === "string" && node.headRefName ? node.headRefName : undefined;
	if (!branch) return undefined;
	const ci = normalizeCi(node.commits?.nodes?.[0]?.commit?.statusCheckRollup?.state);
	const title = typeof node.title === "string" && node.title ? node.title : undefined;
	const base = typeof node.baseRefName === "string" && node.baseRefName ? node.baseRefName : undefined;
	return {
		branch,
		pr: {
			number: num,
			state,
			url: node.url,
			...(title ? { title } : {}),
			...(base ? { base } : {}),
			...(ci ? { ci } : {}),
		},
	};
}

function parseRateLimitUntil(headers: { get(name: string): string | null }, now = Date.now()): number | undefined {
	const retryAfter = headers.get("retry-after");
	if (retryAfter) {
		const sec = Number(retryAfter.trim());
		if (Number.isFinite(sec) && sec > 0) return now + Math.ceil(sec * 1000);
		const date = Date.parse(retryAfter);
		if (Number.isFinite(date) && date > now) return date;
	}
	const remaining = headers.get("x-ratelimit-remaining");
	if (remaining !== null && remaining.trim() === "0") {
		const reset = Number(headers.get("x-ratelimit-reset")?.trim());
		if (Number.isFinite(reset) && reset > 0) {
			const ms = reset * 1000;
			return ms > now ? ms : now + 60_000;
		}
		return now + 60_000;
	}
	return undefined;
}

/**
 * Fetch open PRs and recent PRs for up to 50 tracked branches in one GraphQL POST to GITHUB.url.
 * Returns normalized PR briefs keyed by head branch name plus an optional rate-limit timestamp.
 */
export async function fetchRepoPrs(slug: string, branches: string[], token: string): Promise<{ prs: Map<string, GitPrBrief>; rateLimitedUntil?: number; unauthorized?: true }> {
	if (!SLUG_RE.test(slug) || slug.includes("..")) return { prs: new Map() };
	const [owner, name] = slug.split("/");
	if (owner === "." || owner === ".." || name === "." || name === "..") return { prs: new Map() };

	const tracked = [...new Set(branches.filter((b) => typeof b === "string" && b.length > 0))].slice(0, 50);
	const varDecls = ["$owner: String!", "$name: String!", ...tracked.map((_, i) => `$b${i}: String!`)];
	const aliasFields = tracked.map((_, i) => `b${i}: pullRequests(headRefName: $b${i}, first: 3, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...PrFields } }`);
	const query = [
		`query(${varDecls.join(", ")}) {`,
		`  repository(owner: $owner, name: $name) {`,
		`    open: pullRequests(states: [OPEN], first: 50, orderBy: { field: UPDATED_AT, direction: DESC }) { nodes { ...PrFields } }`,
		...aliasFields.map((f) => `    ${f}`),
		`  }`,
		`}`,
		`fragment PrFields on PullRequest {`,
		`  number title url state isDraft headRefName baseRefName`,
		`  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }`,
		`}`,
	].join("\n");
	const variables: Record<string, string> = { owner, name };
	tracked.forEach((branch, i) => (variables[`b${i}`] = branch));

	const guard = isLocalHost(new URL(GITHUB.url).hostname) ? undefined : publicOnlyAgent(10_000);
	try {
		const res = await fetch(`${GITHUB.url}/graphql`, {
			method: "POST",
			headers: {
				accept: "application/vnd.github+json",
				"content-type": "application/json",
				authorization: `Bearer ${token}`,
				"user-agent": "pine",
			},
			body: JSON.stringify({ query, variables }),
			redirect: "error",
			signal: AbortSignal.timeout(10_000),
			...(guard ? { dispatcher: guard } : {}),
		});
		let rateLimitedUntil = parseRateLimitUntil(res.headers);
		if (res.status === 401) {
			await res.body?.cancel().catch(() => {});
			return { prs: new Map(), unauthorized: true };
		}
		if (res.status === 429 || (res.status === 403 && rateLimitedUntil !== undefined)) {
			await res.body?.cancel().catch(() => {});
			return { prs: new Map(), rateLimitedUntil: rateLimitedUntil ?? Date.now() + 60_000 };
		}
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			return { prs: new Map(), ...(rateLimitedUntil ? { rateLimitedUntil } : {}) };
		}
		const body = (await res.json().catch(() => undefined)) as any;
		if (!rateLimitedUntil && Array.isArray(body?.errors) && body.errors.some((e: any) => e?.type === "RATE_LIMITED")) {
			rateLimitedUntil = Date.now() + 60_000;
		}
		const prs = new Map<string, GitPrBrief>();
		const rank = (s: GitPrBrief["state"]) => (s === "open" || s === "draft" ? 3 : s === "merged" ? 2 : 1);
		const put = (node: any, fallbackBranch?: string) => {
			const parsed = normalizePr(fallbackBranch && node && typeof node === "object" && !node.headRefName ? { ...node, headRefName: fallbackBranch } : node);
			if (!parsed) return;
			const existing = prs.get(parsed.branch);
			if (!existing || rank(parsed.pr.state) > rank(existing.state)) prs.set(parsed.branch, parsed.pr);
		};
		const repo = body?.data?.repository;
		if (repo && typeof repo === "object") {
			if (Array.isArray(repo.open?.nodes)) for (const node of repo.open.nodes) put(node);
			for (let i = 0; i < tracked.length; i++) {
				const nodes = repo[`b${i}`]?.nodes;
				if (Array.isArray(nodes)) for (const node of nodes) put(node, tracked[i]);
			}
		}
		return { prs, ...(rateLimitedUntil ? { rateLimitedUntil } : {}) };
	} finally {
		await guard?.close().catch(() => {});
	}
}

/**
 * Compute 1-based stack positions per repository for chains of length > 1. Pure and cycle-safe, so
 * it works offline from local worktree bases as well as with GitHub PR base branches.
 */
export function computeStacks(entries: Array<{ key: string; repo: string; branch?: string; parent?: string }>): Map<string, GitStackBrief> {
	const out = new Map<string, GitStackBrief>();
	const byRepo = new Map<string, Array<{ key: string; branch: string; parent: string }>>();
	for (const e of entries) {
		if (!e.branch || !e.parent || e.branch === e.parent) continue;
		let list = byRepo.get(e.repo);
		if (!list) byRepo.set(e.repo, (list = []));
		list.push({ key: e.key, branch: e.branch, parent: e.parent });
	}
	for (const list of byRepo.values()) {
		const parentOf = new Map<string, string>();
		for (const e of list) if (!parentOf.has(e.branch)) parentOf.set(e.branch, e.parent);

		// Walk outwards from real roots. A cycle (and any branch based on it) has no root,
		// so it never enters the queue. Each branch has only one parent.
		const children = new Map<string, string[]>();
		const order: string[] = [];
		for (const [branch, parent] of parentOf) {
			if (!parentOf.has(parent)) order.push(branch);
			else {
				const siblings = children.get(parent);
				if (siblings) siblings.push(branch);
				else children.set(parent, [branch]);
			}
		}
		const stacks = new Map<string, GitStackBrief>();
		for (let i = 0; i < order.length; i++) {
			const branch = order[i];
			const parent = parentOf.get(branch)!;
			const base = stacks.get(parent);
			const index = (base?.index ?? 0) + 1;
			stacks.set(branch, { index, size: index, root: base?.root ?? parent, parent });
			for (const child of children.get(branch) ?? []) order.push(child);
		}
		// Children precede parents on the way back, so one pass propagates the deepest leaf.
		for (const branch of order.reverse()) {
			const stack = stacks.get(branch)!;
			const base = stacks.get(stack.parent);
			if (base) base.size = Math.max(base.size, stack.size);
		}
		for (const e of list) {
			const stack = stacks.get(e.branch);
			if (stack && stack.size > 1) out.set(e.key, { ...stack });
		}
	}
	return out;
}

/**
 * Verify a GitHub personal access token with `GET /user`. Throws a plain explanation when it fails.
 * A rate-limited token (429, or 403 with rate-limit headers) is accepted as a valid token.
 */
export async function githubTokenWorks(token: string): Promise<void> {
	const guard = isLocalHost(new URL(GITHUB.url).hostname) ? undefined : publicOnlyAgent(10_000);
	let status: number;
	let rateLimited = false;
	try {
		const res = await fetch(`${GITHUB.url}/user`, {
			headers: {
				accept: "application/vnd.github+json",
				authorization: `Bearer ${token}`,
				"user-agent": "pine",
			},
			redirect: "error",
			signal: AbortSignal.timeout(10_000),
			...(guard ? { dispatcher: guard } : {}),
		});
		status = res.status;
		rateLimited = parseRateLimitUntil(res.headers) !== undefined;
		await res.body?.cancel().catch(() => {});
	} catch (e) {
		throw new Error(`GitHub could not be reached to try the token: ${errText(e)}. Nothing was kept; try again in a moment`);
	} finally {
		await guard?.close().catch(() => {});
	}
	if (status === 401 || (status === 403 && !rateLimited)) {
		throw new Error(`GitHub did not accept that token. Nothing was kept. A token is made at ${GITHUB.console}`);
	}
	if (!(status < 300 || status === 429 || (status === 403 && rateLimited))) {
		throw new Error(`GitHub answered ${status} when pine tried the token. Nothing was kept; try again in a moment`);
	}
}

/** Validate and save a GitHub personal access token in `<home>/.env`, updating `cfg.githubToken` and `cfg.secrets`. */
export async function signInGitHub(cfg: PineConfig, token: string): Promise<void> {
	const value = token.trim();
	if (!value) throw new Error("the token is empty");
	if (/\s/.test(value)) throw new Error("a token has no spaces in it: copy it again from GitHub");
	await githubTokenWorks(value);
	setEnv(cfg.home, { [GITHUB.keyName]: value });
	cfg.githubToken = value;
	clearGhTokenCache();
	if (value.length >= 8 && !cfg.secrets.includes(value)) cfg.secrets.push(value);
}

/** Remove the GitHub token from `<home>/.env` and memory. */
export function signOutGitHub(cfg: PineConfig): void {
	unsetEnv(cfg.home, [GITHUB.keyName]);
	delete cfg.githubToken;
	clearGhTokenCache();
}

/** Where GitHub integration stands, for Settings and control-API responses. */
export async function githubState(cfg: PineConfig): Promise<{ configured: boolean; source?: "env" | "gh"; console: string }> {
	const resolved = await resolveGitHubToken(cfg);
	return { configured: Boolean(resolved), ...(resolved ? { source: resolved.source } : {}), console: GITHUB.console };
}
