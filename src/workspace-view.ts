import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SHARED_FILES } from "./config.ts";
import { cleanDesignFile, collectRelativeAssets, extractCssUrls, resolveRelativeAsset, rewriteCssUrls } from "./design.ts";
import { bin, findTools, helperArgv, helperBase, helperPath, isInside, realish } from "./security.ts";
import type { ZipEntry } from "./zip.ts";

// What a UI shows beside a conversation: the files of the folder it works in, and what changed
// there according to git. Everything here only reads. None of it reaches a model.

export interface Change {
	/** Path from the top of the repository. */
	path: string;
	/** "M" changed, "A" added, "D" deleted, "R" renamed, "?" not tracked yet. */
	status: string;
	added?: number;
	removed?: number;
}

const MAX_OUT = 2_000_000;

/**
 * Run git so that it can only look. A repository's own configuration can name programs for git
 * to run (filters, diff drivers, hooks, a file system monitor); a folder somebody cloned must not
 * get to run anything with the daemon's rights just because it was looked at. So git runs in a
 * sandbox that can neither write nor use the network, and with the programs it would start for
 * a diff turned off. Every git call of the daemon goes through here.
 */
export function git(cwd: string, args: string[], opts: GitOptions = {}): Promise<{ code: number; out: string; raw: Buffer; err: string }> {
	const none = { out: "", raw: Buffer.alloc(0) };
	const jail = helperArgv(opts.write, opts.network ? { network: true } : undefined);
	if (!jail) return Promise.resolve({ code: 127, ...none, err: "there is no sandbox on this system to run git in" });
	const safe = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "core.pager=cat", "-c", "diff.external=", "-c", "safe.directory=*", "-c", "color.ui=false", "-c", "core.quotePath=false"];
	const max = opts.maxBytes ?? MAX_OUT;
	const netEnv = opts.network && process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {};
	// On a Mac git is found once, outside the sandbox, before the first call (`findTools`).
	return findTools().then(() => new Promise((resolve) => {
		const child = spawn(jail[0], [...jail.slice(1), bin("git"), "-C", cwd, ...safe, ...args], { stdio: [opts.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"], env: { ...helperBase(), PATH: helperPath(), HOME: process.env.HOME ?? os.homedir(), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...netEnv, ...opts.env } });
		const chunks: Buffer[] = [];
		let size = 0;
		let err = "";
		child.stdout!.on("data", (d: Buffer) => {
			size += d.length;
			if (size <= max) chunks.push(d);
			else child.kill("SIGKILL");
		});
		child.stderr!.on("data", (d: Buffer) => {
			if (err.length < 2000) err += d.toString("utf8", 0, 2000 - err.length);
		});
		if (opts.stdin !== undefined) {
			child.stdin!.on("error", () => {});
			child.stdin!.end(opts.stdin);
		}
		const timer = setTimeout(() => child.kill("SIGKILL"), opts.timeoutMs ?? 15_000);
		child.on("error", (e) => (clearTimeout(timer), resolve({ code: 127, ...none, err: e.message })));
		child.on("close", (code) => {
			clearTimeout(timer);
			const raw = Buffer.concat(chunks);
			// A short-lived git may have exited successfully before the kill reached it.
			// Never let a partial status or list of paths count as a successful read.
			if (size > max) resolve({ code: 128, out: raw.toString("utf8"), raw, err: `git output exceeded ${max} bytes` });
			else resolve({ code: code ?? 128, out: raw.toString("utf8"), raw, err });
		});
	}));
}

/**
 * What keeps a repository's configuration from running programs in pine's git calls: every
 * filter it names is replaced by one that does nothing (`true` fails the handshake, and a filter
 * that is not required is then left out), and every merge driver by `false`, which leaves such a
 * file to the agent as a conflict. Large files of Git LFS arrive as their pointers.
 */
export async function neutral(cwd: string): Promise<string[]> {
	const r = await git(cwd, ["config", "--name-only", "--get-regexp", "^(filter|merge)\\."]);
	// Exit 1 means no matching keys. Never work from an incomplete list of drivers.
	if (r.code !== 0 && r.code !== 1) throw new Error(r.err.trim() || `git config ended with ${r.code}`);
	const filters = new Set<string>();
	const merges = new Set<string>();
	for (const line of r.out.split("\n")) {
		const f = /^filter\.(.+)\.[^.]+$/.exec(line.trim());
		if (f) filters.add(f[1]);
		const m = /^merge\.(.+)\.driver$/.exec(line.trim());
		if (m) merges.add(m[1]);
	}
	// `-c` ends a key at its first "=": such a name cannot be replaced, and its program would run.
	const odd = [...filters, ...merges].find((n) => n.includes("="));
	if (odd) throw new Error(`the repository names a filter or merge driver "${odd}", which pine cannot turn off`);
	return [...[...filters].flatMap((f) => ["-c", `filter.${f}.process=cat`, "-c", `filter.${f}.clean=cat`, "-c", `filter.${f}.smudge=cat`, "-c", `filter.${f}.required=false`]), ...[...merges].flatMap((m) => ["-c", `merge.${m}.driver=false`])];
}

/**
 * What a git call may do beyond looking. The snapshots behind undo (`src/snapshots.ts`) are the
 * one user: they write into a git directory of pine's own and, for a restore the owner asked
 * for, into the folder itself. `write` is enforced by the sandbox, not by git.
 */
export interface GitOptions {
	/** Folders git may write in. Without any it can only look. */
	write?: string[];
	stdin?: Buffer | string;
	/** More environment: a git directory, an index file of its own. */
	env?: Record<string, string>;
	/** Allow outbound network (only for owner-initiated remote-base `git fetch`). Defaults to false. */
	network?: boolean;
	maxBytes?: number;
	timeoutMs?: number;
}

export interface GitPrBrief {
	/** Pull request number on GitHub. */
	number: number;
	/** Normalized pull request state. */
	state: "draft" | "open" | "merged" | "closed";
	/** Validated https://github.com/... pull request URL. */
	url: string;
	/** Pull request title, when available. */
	title?: string;
	/** Target base branch on GitHub (`baseRefName`). */
	base?: string;
	/** Aggregated CI check status on the PR head commit, when checks exist. */
	ci?: "pass" | "fail" | "pending";
}

export interface GitStackBrief {
	/** 1-based position of this branch in its stack (1 = bottom branch directly on root). */
	index: number;
	/** Total length of the stack through this branch (> 1). */
	size: number;
	/** Root base branch of the stack (e.g. "main" or "next"). */
	root: string;
	/** Immediate parent branch this branch targets. */
	parent: string;
}

export interface GitBrief {
	/** Checked-out branch name (or a short commit hash when detached). */
	branch?: string;
	/** Upstream tracking branch, or the base branch a worktree compares against. */
	base?: string;
	/** Commits ahead of upstream (or ahead of base for a worktree). */
	ahead: number;
	/** Commits behind upstream (or behind base for a worktree). */
	behind: number;
	/** Uncommitted or untracked files. */
	dirty: number;
	/** Added lines (uncommitted for a folder; total branch + uncommitted vs base for a worktree), present when > 0. */
	added?: number;
	/** Deleted lines (uncommitted for a folder; total branch + uncommitted vs base for a worktree), present when > 0. */
	removed?: number;
	/** Worktree only: had commits of its own that are now merged into its base. */
	merged?: boolean;
	/** Worktree only: the checkout folder is gone from disk. */
	gone?: boolean;
	/** Pull request matching this branch on GitHub, when available. */
	pr?: GitPrBrief;
	/** Stack position when this branch is part of a branch chain of length > 1. */
	stack?: GitStackBrief;
}

/** Parse `git diff --shortstat` output into total added and removed line counts. */
export function parseShortStat(out: string): { added: number; removed: number } {
	const ins = /(\d+) insertion/.exec(out);
	const del = /(\d+) deletion/.exec(out);
	return { added: ins ? Number(ins[1]) : 0, removed: del ? Number(del[1]) : 0 };
}

/** Count lines in a non-binary file buffer (returns 0 for empty or binary files). */
function countTextLines(buf: Buffer): number {
	if (buf.length === 0) return 0;
	if (buf.subarray(0, Math.min(buf.length, 8000)).includes(0)) return 0;
	let lines = 0;
	for (let i = 0; i < buf.length; i++) if (buf[i] === 10) lines++;
	if (buf[buf.length - 1] !== 10) lines++;
	return lines;
}

/**
 * Added and removed lines between `ref` and the current working tree (staged + unstaged tracked
 * changes, plus optional line counts of untracked text files). Bounded so large binaries or huge
 * untracked trees stay fast.
 */
async function diffStatAgainst(dir: string, ref: string, includeUntracked: boolean): Promise<{ added: number; removed: number }> {
	const diffArgs = ["diff", "--shortstat", "--no-ext-diff", "--no-textconv"];
	const [diffRef, untracked] = await Promise.all([
		git(dir, [...diffArgs, ref]),
		includeUntracked ? git(dir, ["ls-files", "--others", "--exclude-standard", "-z"]) : Promise.resolve(undefined),
	]);
	let added = 0;
	let removed = 0;
	if (diffRef.code === 0) {
		const s = parseShortStat(diffRef.out);
		added += s.added;
		removed += s.removed;
	} else if (ref === "HEAD") {
		// Unborn repository with no HEAD commit yet: combine staged and unstaged diffs.
		const [staged, unstaged] = await Promise.all([
			git(dir, [...diffArgs, "--cached"]),
			git(dir, diffArgs),
		]);
		if (staged.code === 0) {
			const s = parseShortStat(staged.out);
			added += s.added;
			removed += s.removed;
		}
		if (unstaged.code === 0) {
			const s = parseShortStat(unstaged.out);
			added += s.added;
			removed += s.removed;
		}
	}
	if (untracked && untracked.code === 0 && untracked.out) {
		const files = untracked.out.split("\0").filter(Boolean).slice(0, 100);
		for (const rel of files) {
			const full = inside(dir, rel);
			if (!full) continue;
			try {
				const st = fs.lstatSync(full);
				if (!st.isFile() || st.size === 0 || st.size > 256 * 1024) continue;
				added += countTextLines(fs.readFileSync(full));
			} catch {
				// gone or unreadable since ls-files
			}
		}
	}
	return { added, removed };
}

/** Total uncommitted added and removed lines in a repository or worktree against HEAD. */
export async function uncommittedDiffStat(dir: string): Promise<{ added: number; removed: number }> {
	return diffStatAgainst(dir, "HEAD", true);
}

/**
 * Total added and removed lines of a worktree compared to its base (committed branch changes plus
 * any uncommitted tracked/untracked changes), measured from the closest merge-base with `HEAD`
 * across the local base branch and its upstream/origin tracking ref so neither commits added to
 * `base` later nor a stale local `base` branch behind `origin/<base>` pollute the count.
 */
export async function worktreeDiffStat(dir: string, base: string, from: string, includeUntracked: boolean): Promise<{ added: number; removed: number }> {
	return diffStatAgainst(dir, await branchBase(dir, base, from), includeUntracked);
}

/**
 * The commit a worktree's branch left its base at: the closest merge-base with `HEAD` across the
 * local base branch, its upstream, `origin/<base>` and every remote's default branch (a worktree
 * attached from a fork's stale branch still counts from where it left the project's), falling back
 * to `base` and then `from` as given, and to `HEAD` when none is found. What the side bar's line counts and the code panel's
 * "Since base" both measure from.
 */
export async function branchBase(dir: string, base: string, from: string): Promise<string> {
	let ref = "HEAD";
	const named =
		base && !base.startsWith("-") && !base.includes("..") && !base.includes("@{")
			? [`refs/heads/${base}`, `${base}@{upstream}`, `refs/remotes/origin/${base}`, `refs/remotes/${base}`]
			: [];
	const heads = await git(dir, ["for-each-ref", "--format=%(refname)", "refs/remotes/*/HEAD"]);
	const defaults = heads.code === 0 ? heads.out.split("\n").filter((line) => /^refs\/remotes\/[^/]+\/HEAD$/.test(line)) : [];
	const branchRefs = named.length > 0 ? [...named, ...defaults] : [];
	const bases: string[] = [];
	if (branchRefs.length > 0) {
		const results = await Promise.all(branchRefs.map((candidate) => git(dir, ["merge-base", candidate, "HEAD"])));
		for (const mb of results) {
			const sha = mb.code === 0 ? mb.out.trim() : "";
			if (/^[0-9a-f]{40,}$/i.test(sha) && !bases.includes(sha)) bases.push(sha);
		}
	}
	if (bases.length === 1) {
		ref = bases[0];
	} else if (bases.length > 1) {
		// Pick the merge-base closest to HEAD: handles both a stale local `base` behind its upstream
		// and a local `base` with unpushed commits ahead of its upstream.
		const counts = await Promise.all(
			bases.map(async (sha) => {
				const r = await git(dir, ["rev-list", "--count", `${sha}..HEAD`]);
				const n = r.code === 0 ? Number(r.out.trim()) : Number.POSITIVE_INFINITY;
				return Number.isFinite(n) ? n : Number.POSITIVE_INFINITY;
			}),
		);
		let best = 0;
		for (let i = 1; i < counts.length; i++) if (counts[i] < counts[best]) best = i;
		ref = bases[best];
	} else {
		for (const candidate of [base, from]) {
			if (!candidate || candidate.startsWith("-")) continue;
			const mb = await git(dir, ["merge-base", candidate, "HEAD"]);
			if (mb.code === 0 && mb.out.trim()) {
				ref = mb.out.trim();
				break;
			}
		}
	}
	return ref;
}

/** Keep the exact HEAD fields separate from the display name used for detached checkouts. */
export function checkoutStatus(out: string): { head?: string; oid?: string; brief: GitBrief } {
	let head: string | undefined;
	let oid: string | undefined;
	let base: string | undefined;
	let ahead = 0;
	let behind = 0;
	let dirty = 0;
	const parts = out.split("\0");
	for (let i = 0; i < parts.length; i++) {
		const entry = parts[i];
		if (!entry) continue;
		if (entry.startsWith("# ")) {
			if (entry.startsWith("# branch.head ")) head = entry.slice(14);
			else if (entry.startsWith("# branch.oid ")) oid = entry.slice(13);
			else if (entry.startsWith("# branch.upstream ")) base = entry.slice(18);
			else if (entry.startsWith("# branch.ab ")) {
				const m = /^\+(\d+)\s+-(\d+)$/.exec(entry.slice(12));
				if (m) [ahead, behind] = [Number(m[1]), Number(m[2])];
			}
			continue;
		}
		// A rename/copy entry is followed by a second NUL-terminated token for the original path.
		if (entry.startsWith("2 ")) {
			dirty++;
			i++;
		} else if (entry.startsWith("1 ") || entry.startsWith("u ") || entry.startsWith("? ")) {
			dirty++;
		}
	}
	const branch = head && head !== "(detached)" ? head : oid && oid !== "(initial)" ? oid.slice(0, 7) : undefined;
	return { head, oid, brief: { ...(branch ? { branch } : {}), ...(base ? { base } : {}), ahead, behind, dirty } };
}

/** Parse `git status --porcelain=v2 --branch -z` output into a single-line git summary. */
export function parsePorcelainV2(out: string): GitBrief {
	return checkoutStatus(out).brief;
}

/** One-call git summary of a folder (branch, upstream ahead/behind, dirty count, uncommitted line diff), or undefined outside a repo. */
export async function gitBrief(root: string): Promise<GitBrief | undefined> {
	const r = await git(root, ["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=normal"]);
	if (r.code !== 0) return undefined;
	const brief = parsePorcelainV2(r.out);
	if (brief.dirty > 0) {
		const stat = await uncommittedDiffStat(root);
		if (stat.added > 0) brief.added = stat.added;
		if (stat.removed > 0) brief.removed = stat.removed;
	}
	return brief;
}

/** The repository a folder lies in, if any: its top folder and the branch that is checked out. */
async function repository(root: string): Promise<{ top: string; branch: string } | undefined> {
	const top = await git(root, ["rev-parse", "--show-toplevel"]);
	if (top.code !== 0 || !top.out.trim()) return undefined;
	const branch = await git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
	return { top: realish(top.out.trim()), branch: branch.code === 0 ? branch.out.trim() : "" };
}

/** A full commit sha, as git prints one: what `since` must be, so that no ref or flag gets through. */
export const isSha = (s: string): boolean => /^[0-9a-f]{40,}$/i.test(s);

/**
 * What differs from the last commit in a folder: changed, added, deleted and new files, with line
 * counts. With `since`, a commit the daemon worked out itself (`branchBase`, never one a client
 * named), what differs from there: everything the branch changed, committed or not.
 */
export async function changes(root: string, from: { since?: string } = {}): Promise<{ repo: boolean; branch?: string; top?: string; files: Change[]; more: boolean }> {
	const repo = await repository(root);
	if (!repo) return { repo: false, files: [], more: false };
	const since = from.since && isSha(from.since) ? from.since : undefined;
	if (from.since && !since) return { repo: true, branch: repo.branch, top: repo.top, files: [], more: false };
	// A new folder is listed file by file: each can then be read and discarded on its own.
	const status = await git(repo.top, ["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", root]);
	let files: Change[] = [];
	const parts = status.out.split("\0");
	for (let i = 0; i < parts.length; i++) {
		const entry = parts[i];
		if (entry.length < 4) continue;
		const xy = entry.slice(0, 2);
		const file = entry.slice(3);
		// A rename is followed by the name it had before.
		if (xy.includes("R") || xy.includes("C")) i++;
		// Since a base, tracked files come from the diff below; git status adds only the new ones.
		if (since && xy !== "??") continue;
		const code = xy === "??" ? "?" : xy.includes("D") ? "D" : xy.includes("A") ? "A" : xy.includes("R") ? "R" : "M";
		files.push({ path: file, status: code });
	}
	if (since) {
		// The working tree against the base: the branch's commits and what is not committed yet, in one.
		// Without renames, so that each path stands alone (a rename is a delete and an add).
		const named = await git(repo.top, ["diff", "--name-status", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", since, "--", root]);
		const tracked: Change[] = [];
		const tokens = named.out.split("\0");
		for (let i = 0; i + 1 < tokens.length; i += 2) {
			const code = tokens[i].charAt(0);
			if (!code) continue;
			tracked.push({ path: tokens[i + 1], status: code === "A" || code === "D" ? code : "M" });
		}
		// A file of the base the branch stopped tracking but kept on disk is both deleted and new: one row,
		// the deletion, which is what the branch will commit.
		const known = new Set(tracked.map((f) => f.path));
		files = tracked.concat(files.filter((f) => !known.has(f.path)));
	}
	const more = files.length > 300;
	const shown = files.slice(0, 300);
	const hasHead = !since && (await git(repo.top, ["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0;
	const counts = await git(repo.top, ["diff", "--numstat", "-z", "--no-ext-diff", "--no-textconv", ...(since ? ["--no-renames", since] : hasHead ? ["HEAD"] : []), "--", root]);
	const byPath = new Map(shown.map((f) => [f.path, f]));
	for (const line of counts.out.split("\0")) {
		const m = /^(\d+|-)\t(\d+|-)\t(.+)$/.exec(line);
		const file = m && byPath.get(m[3]);
		if (m && file && m[1] !== "-") Object.assign(file, { added: Number(m[1]), removed: Number(m[2]) });
	}
	// A new file has no counts from git; its lines are all new.
	for (const f of shown) {
		if (f.status !== "?" || f.path.endsWith("/")) continue;
		try {
			const full = inside(repo.top, f.path);
			if (!full) continue;
			const st = fs.lstatSync(full);
			// Since a base, counted as the side bar counts (a last line without a newline is a line, a binary file none).
			if (st.isFile() && st.size < 1_000_000) f.added = since ? countTextLines(fs.readFileSync(full)) : fs.readFileSync(full, "utf8").split("\n").length - 1;
		} catch {
			// gone since
		}
	}
	return { repo: true, branch: repo.branch, top: repo.top, files: shown, more };
}

/** The diff of one file against the last commit (or `since`). A file git does not know yet is shown as all new. */
export async function diffOf(root: string, file: string, from: { since?: string } = {}): Promise<{ diff: string; truncated: boolean } | undefined> {
	if (from.since && !isSha(from.since)) return undefined;
	const repo = await repository(root);
	if (!repo || !file || file.includes("\0") || path.isAbsolute(file)) return undefined;
	const base = realish(root);
	const top = realish(repo.top);
	const resolved = path.resolve(top, file);
	const target = realish(resolved);
	if (!isInside(base, target) && target !== base) return undefined;
	if (!isInside(top, target) && target !== top) return undefined;
	const rel = path.relative(top, target);
	if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return undefined;
	const hasHead = !from.since && (await git(repo.top, ["rev-parse", "--verify", "--quiet", "HEAD"])).code === 0;
	let r = await git(repo.top, ["diff", "--no-ext-diff", "--no-textconv", ...(from.since ? ["--no-renames", from.since] : hasHead ? ["HEAD"] : []), "--", rel]);
	if (!r.out.trim()) {
		try {
			if (!fs.lstatSync(resolved).isFile()) return { diff: "", truncated: false };
		} catch {
			return { diff: "", truncated: false };
		}
		r = await git(repo.top, ["diff", "--no-ext-diff", "--no-textconv", "--no-index", "--", "/dev/null", rel]);
	}
	const max = 200_000;
	return { diff: r.out.slice(0, max), truncated: r.out.length > max };
}

/** A path inside a folder, with links resolved, or undefined when it leads out of it. */
function inside(root: string, rel: string): string | undefined {
	if (rel.includes("\0")) return undefined;
	const base = realish(root);
	const target = realish(path.join(base, rel));
	return target === base || isInside(base, target) ? target : undefined;
}

/**
 * Files of a folder whose path fits what somebody typed, the best first: for pointing an agent at
 * a file by a few letters of its name. In a repository these are the files git knows or would add
 * (ignored ones are left out); elsewhere a walk of bounded size that skips hidden folders and
 * `node_modules`. Nothing outside the folder is named.
 */
export async function findFiles(root: string, query: string, limit = 20): Promise<string[]> {
	const base = realish(root);
	let files: string[] = [];
	const listed = await git(base, ["ls-files", "-co", "--exclude-standard", "-z"]);
	if (listed.code === 0) files = listed.out.split("\0").filter(Boolean);
	else {
		const visited = new Set<string>();
		const walk = (rel: string, depth: number) => {
			if (files.length >= 5000 || visited.size >= 5000 || depth > 6) return;
			const dir = inside(base, rel);
			if (!dir || visited.has(dir)) return;
			visited.add(dir);
			for (const e of listDir(base, rel)?.entries ?? []) {
				if (files.length >= 5000) break;
				const next = rel ? `${rel}/${e.name}` : e.name;
				if (!e.dir) files.push(next);
				else if (!e.name.startsWith(".") && e.name !== "node_modules") walk(next, depth + 1);
			}
		};
		walk("", 0);
	}
	const q = query.trim().toLowerCase();
	if (!q) return files.sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b)).slice(0, limit);
	const words = q.split(/\s+/).filter(Boolean);
	// Letters in order, with anything between them: "agts" finds "src/agents.ts".
	const inOrder = (text: string) => {
		let i = 0;
		for (const ch of text) if (ch === q[i] && ++i === q.length) return true;
		return false;
	};
	const rank = (file: string) => {
		const lower = file.toLowerCase();
		const name = lower.slice(lower.lastIndexOf("/") + 1);
		if (name === q) return 0;
		if (name.startsWith(q)) return 1;
		if (name.includes(q)) return 2;
		if (lower.includes(q)) return 3;
		if (words.length > 1 && words.every((w) => lower.includes(w))) return words.every((w) => name.includes(w)) ? 2.5 : 3.5;
		if (words.length === 1 && inOrder(name)) return 4;
		if (words.length === 1 && inOrder(lower)) return 5;
		return -1;
	};
	return files
		.map((file) => ({ file, rank: rank(file) }))
		.filter((x) => x.rank >= 0)
		.sort((a, b) => a.rank - b.rank || a.file.length - b.file.length || a.file.localeCompare(b.file))
		.slice(0, limit)
		.map((x) => x.file);
}

/** A file whose text holds what somebody looked for, with the first line that does. */
export interface Found {
	path: string;
	line: number;
	text: string;
}

/**
 * Files of a folder whose text holds what somebody typed, ignoring case, each with its first line
 * that does: for finding a file by what is in it. git's grep, which looks only (`git`): in a
 * repository the files it knows or would add, elsewhere every file but what a .gitignore leaves
 * out, and never `node_modules`. Binary files are skipped. Nothing outside the folder is named.
 */
export async function grepFiles(root: string, query: string, limit = 100): Promise<Found[]> {
	if (!query || query.includes("\0")) return [];
	const base = realish(root);
	const where = (await git(base, ["rev-parse", "--show-toplevel"])).code === 0 ? ["--untracked"] : ["--no-index", "--exclude-standard"];
	const r = await git(base, ["grep", ...where, "-I", "-i", "-F", "-n", "-z", "--max-count=1", "-e", query, "--", ".", ":(exclude,glob)**/node_modules/**"], { maxBytes: 1_000_000, timeoutMs: 10_000 });
	const found: Found[] = [];
	for (const row of r.out.split("\n")) {
		const [file, line, ...rest] = row.split("\0");
		if (!file || !line) continue;
		const text = rest.join("\0");
		// A long line is cut around what was found.
		const at = Math.max(0, text.toLowerCase().indexOf(query.toLowerCase()) - 40);
		found.push({ path: file, line: Number(line), text: (at ? "…" : "") + text.slice(at, at + 200).trim() });
		if (found.length >= limit) break;
	}
	return found;
}

export interface Entry {
	name: string;
	dir: boolean;
	size: number;
}

/** What is in one folder: folders first, then files, by name. Git's own folder is left out. */
export function listDir(root: string, rel: string): { entries: Entry[]; more: boolean } | undefined {
	const dir = inside(root, rel);
	if (!dir) return undefined;
	const base = realish(root);
	let names: fs.Dirent[];
	try {
		names = fs.readdirSync(dir, { withFileTypes: true });
	} catch {
		return undefined;
	}
	const entries: Entry[] = [];
	for (const d of names) {
		if (d.name === ".git" || d.name === ".DS_Store") continue;
		const full = path.join(dir, d.name);
		try {
			const stat = fs.statSync(full);
			// A link that leads out of the folder is not shown as part of it.
			const target = realish(full);
			if (target !== base && !isInside(base, target)) continue;
			entries.push({ name: d.name, dir: stat.isDirectory(), size: stat.isDirectory() ? 0 : stat.size });
		} catch {
			// a broken link
		}
	}
	entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
	return { entries: entries.slice(0, 500), more: entries.length > 500 };
}

/** The most text one read or one write of a file carries: what an editor or Design import works on. */
export const MAX_EDIT = 32 * 1024 * 1024;

/** Read from the same descriptor we measured, even if a file changes during a preview. */
function readPrefix(file: string, max: number): { buf: Buffer; stat: fs.Stats } | undefined {
	const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (fs.constants.O_NOFOLLOW ?? 0));
	try {
		const stat = fs.fstatSync(fd);
		if (!stat.isFile()) return undefined;
		const buf = Buffer.allocUnsafe(Math.min(stat.size, max));
		let used = 0;
		while (used < buf.length) {
			const n = fs.readSync(fd, buf, used, buf.length - used, used);
			if (!n) break;
			used += n;
		}
		return { buf: buf.subarray(0, used), stat };
	} finally {
		fs.closeSync(fd);
	}
}

export function readText(root: string, rel: string, max = 256 * 1024): { text?: string; size: number; mtime: number; binary: boolean; truncated: boolean } | undefined {
	const file = inside(root, rel);
	if (!file) return undefined;
	try {
		const read = readPrefix(file, max);
		if (!read) return undefined;
		const { buf, stat } = read;
		const mtime = Math.trunc(stat.mtimeMs);
		if (buf.subarray(0, 8192).includes(0)) return { size: stat.size, mtime, binary: true, truncated: false };
		return { text: buf.toString("utf8"), size: stat.size, mtime, binary: false, truncated: stat.size > max };
	} catch {
		return undefined;
	}
}

/**
 * What in pine's home holds a secret, by its path there: the keys of `.env`, sign-ins (`auth.json`, the MCP sign-ins
 * pi keeps under `data/pi`), the control API's token, the words of the browser's doors, the model servers' keys and
 * key files of any kind. The home's file browser lists them and never shows what is in them: the page that draws the
 * file is the one that draws outside content, and holds no secret (rule 10).
 */
export function homeSecret(rel: string): boolean {
	const parts = rel.split(/[\\/]+/).filter((p) => p && p !== ".");
	if (!parts.length) return false;
	const top = parts.join("/");
	if (/^(data\/(pi|chrome|browser-view|computer-views|simulator-views)|chrome|acp\/[^/]+\/home)(\/|$)/.test(top) || top === "data/http-token") return true;
	const name = parts[parts.length - 1].toLowerCase();
	return name.startsWith(".env") || name === "auth.json" || /^models.*\.(json|bak)$/.test(name) || /\.(pem|key|p12|pfx|keystore|jks)$/.test(name) || /^id_(rsa|ed25519|ecdsa|dsa)/.test(name) || /^\.?(netrc|npmrc|git-credentials|pgpass)$/.test(name) || /(token|secret|credential|password)/.test(name);
}

/**
 * Whether a path in pine's home holds a secret, by its name there and by where it leads: a link in an agent's
 * workspace that points at `.env` is that file under another name, and an agent can make one.
 */
function secretIn(home: string, rel: string): boolean {
	if (homeSecret(rel)) return true;
	const file = inside(home, rel);
	return Boolean(file && homeSecret(path.relative(realish(home), file)));
}

/** A folder of pine's home for its file browser: as `listDir`, each entry marked where it holds a secret. */
export function homeTree(home: string, rel: string): { entries: Array<Entry & { secret?: true }>; more: boolean } | undefined {
	const read = listDir(home, rel);
	if (!read) return undefined;
	return { ...read, entries: read.entries.map((e) => (secretIn(home, rel ? `${rel}/${e.name}` : e.name) ? { ...e, secret: true as const } : e)) };
}

/** What of pine's home lies where: the home, and each agent's workspace by its id. */
export interface HomePlaces {
	home: string;
	workspaces: Record<string, string>;
}

export const homePlaces = (cfg: { home: string; agents: Record<string, { workspace: string }> }): HomePlaces => ({ home: cfg.home, workspaces: Object.fromEntries(Object.entries(cfg.agents).map(([id, a]) => [id, a.workspace])) });

/** The folders of pine's home whose files are the owner's to change by hand: how pine looks, what a view draws, what a skill says. */
const OWNERS_FOLDERS = ["themes", "views", "skills"];

/**
 * Whether the owner may change a file of pine's home in the app's file browser, and through what. The answer is a
 * short list, and everything else is locked:
 *
 * - a file in an agent's workspace, as the pane beside a conversation changes it (`folder`: written inside that
 *   workspace and nowhere else);
 * - a file in `themes`, `views` or `skills`, or in an agent's `skills` (`folder`: inside that folder);
 * - the files for all agents and the owner's rules for one agent (`name`: one fixed name, made anew, never
 *   written through).
 *
 * All of it is text the owner's own API changes already (instructions, skills) or that only looks and draws.
 * pine's configuration is not on the list (`settings`): pine checks it and puts it back when it does not load, which
 * a file written by hand skips. Nor is anything pine keeps itself or runs (`pine`: data, sessions, packages).
 * It goes by where a path leads, so a link is what it points at.
 */
export function homeEdit(places: HomePlaces, rel: string): { folder: string; rel: string } | { name: string } | { locked: "settings" | "pine" | "secret" } {
	const home = realish(places.home);
	const file = inside(places.home, rel);
	if (!file || file === home) return { locked: "pine" };
	if (secretIn(places.home, rel)) return { locked: "secret" };
	const at = path.relative(home, file).split(path.sep);
	for (const ws of Object.values(places.workspaces)) {
		const base = realish(ws);
		if (isInside(base, file)) return { folder: base, rel: path.relative(base, file) };
	}
	if (at.length === 1 && SHARED_FILES.includes(at[0])) return { name: file };
	if (at[0] === "agents" && at.length === 3 && at[2] === "AGENTS.md" && at[1] in places.workspaces) return { name: file };
	const folder = OWNERS_FOLDERS.includes(at[0]) && at.length > 1 ? [at[0]] : at[0] === "agents" && at[2] === "skills" && at.length > 3 ? at.slice(0, 3) : undefined;
	// What pine itself puts beside the views (its copy of `pine/view` for editors) is pine's.
	if (folder && !(at[0] === "views" && at[1] === ".pine")) return { folder: path.join(home, ...folder), rel: at.slice(folder.length).join("/") };
	return { locked: /\.json$/i.test(at[at.length - 1]) && (at.length === 1 || (at[0] === "agents" && at.length === 3)) ? "settings" : "pine" };
}

/**
 * A file of pine's home for its file browser: as `readText`, without the text of a file that holds a secret, and
 * with why the owner does not change it here where they do not (`locked`).
 */
export function homeFile(places: HomePlaces, rel: string, max?: number): { text?: string; size: number; mtime?: number; binary: boolean; truncated: boolean; secret?: true; locked?: "settings" | "pine" } | undefined {
	const read = readText(places.home, rel, max);
	if (!read) return undefined;
	const edit = homeEdit(places, rel);
	if ("locked" in edit && edit.locked === "secret") return { size: read.size, binary: read.binary, truncated: false, secret: true };
	return "locked" in edit ? { ...read, locked: edit.locked as "settings" | "pine" } : read;
}

/**
 * Write a file of pine's home: what the owner changed in the app's file browser. Only what `homeEdit` lists, and
 * only a file that is there (the browser makes none). In a folder it is `writeText`, which keeps the write inside
 * that folder; a file with a fixed name is taken away and made anew, as the owner's API writes the files for all
 * agents, so that a link of that name is never written through.
 */
export async function homeWrite(places: HomePlaces, rel: string, text: string): Promise<{ size: number }> {
	const edit = homeEdit(places, rel);
	if ("locked" in edit) throw new Error(edit.locked === "settings" ? `${rel} is pine's configuration: change it in Settings, where pine checks it` : edit.locked === "secret" ? `${rel} holds secrets and is not changed here` : `${rel} is a file pine keeps itself and is not changed here`);
	if ("folder" in edit) {
		if (!fs.statSync(path.join(edit.folder, edit.rel), { throwIfNoEntry: false })?.isFile()) throw new Error(`there is no file ${rel}; the file browser changes files that are there`);
		return writeText(edit.folder, edit.rel, text);
	}
	if (typeof text !== "string") throw new Error("text: what the file is to hold");
	const bytes = Buffer.from(text, "utf8");
	if (bytes.length > MAX_EDIT) throw new Error(`that is too much for one file here (${bytes.length} bytes, at most ${MAX_EDIT})`);
	const there = fs.lstatSync(edit.name, { throwIfNoEntry: false });
	if (!there?.isFile()) throw new Error(`${rel} is not a file of its own here; the file browser changes files that are there`);
	fs.rmSync(edit.name, { force: true });
	fs.writeFileSync(edit.name, bytes, { mode: there.mode & 0o777, flag: "wx" });
	return { size: bytes.length };
}

/**
 * Where a file of pine's home lies, for what shows it as something other than text (a picture, a video, a sound):
 * inside the home wherever a link leads, and never a file that holds a secret.
 */
export function homePath(home: string, rel: string): string | undefined {
	if (!rel || secretIn(home, rel)) return undefined;
	return inside(home, rel);
}

/**
 * Write a file's text: what the owner changed in an editor of a UI. The one place here that
 * does not only read, and the owner's alone (the control API; no tool reaches it).
 *
 * The folder is one an agent writes in, so nothing in it is taken at its word: a file of that
 * name may be a link to somewhere else or a second name of a file that lies elsewhere too, and a
 * folder on the way may become a link between a look and the write. The path is looked at
 * first, for a clear refusal. What keeps the write inside is not that look but `putInto`.
 * A missing file is made; a missing folder is not.
 */
export async function writeText(root: string, rel: string, text: string): Promise<{ size: number }> {
	if (typeof rel !== "string" || !rel || rel.includes("\0")) throw new Error("path: the file to write, from the top of the folder");
	if (typeof text !== "string") throw new Error("text: what the file is to hold");
	const bytes = Buffer.from(text, "utf8");
	if (bytes.length > MAX_EDIT) throw new Error(`that is too much for one file here (${bytes.length} bytes, at most ${MAX_EDIT})`);
	const base = realish(root);
	const named = path.resolve(base, rel);
	if (!isInside(base, named)) throw new Error(`${rel} is not a file in ${base}`);
	const dir = realish(path.dirname(named));
	if (dir !== base && !isInside(base, dir)) throw new Error(`${rel} leads out of ${base}: a link on the way points elsewhere`);
	let parent: fs.Stats | undefined;
	try {
		parent = fs.statSync(dir);
	} catch {
		// said below
	}
	if (!parent?.isDirectory()) throw new Error(`there is no folder ${path.dirname(rel)} in ${base}; a file is written into a folder that exists`);
	// Where a link of that name leads, if it is one: a link that stays in the folder is edited where its file lies.
	const target = realish(path.join(dir, path.basename(named)));
	if (!isInside(base, target)) throw new Error(`${rel} is a link that leads out of ${base}; the file it points at is not written from here`);
	// A file keeps its rights (a script stays one); a new one gets the usual ones.
	let mode = 0o644;
	try {
		const there = fs.statSync(target);
		if (there.isDirectory()) throw new Error(`${rel} is a folder`);
		if (there.isFile()) mode = there.mode & 0o777;
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
	}
	const done = await putInto(base, target, bytes, mode);
	if (done.code !== 0) throw new Error(`${rel} could not be written: ${done.err.trim().split("\n")[0] || `the helper ended with ${done.code}`}`);
	return { size: bytes.length };
}

/**
 * Put bytes into place as the file `target`, by a helper that the system's sandbox lets write
 * in `base` and nowhere else, as a restore of the snapshots relies on: whatever a path has
 * become since it was looked at, nothing outside the folder is written. The bytes go into a new
 * file beside the target, which is then moved over it. So the file that was there is never
 * written through, and what else it was (a link, another name of a file elsewhere) is left as
 * it is, with what it pointed at.
 */
export function putInto(base: string, target: string, bytes: Buffer, mode = 0o644): Promise<{ code: number; err: string }> {
	// A name nobody can have put there before; and should one be there, it is not written into (-C).
	const fresh = `${target}.pine-${crypto.randomBytes(9).toString("hex")}`;
	const script = 'set -eC; mkdir -p "$(dirname "$1")"; trap \'rm -f "$2"\' EXIT; cat > "$2"; chmod "$3" "$2"; mv -f "$2" "$1"';
	return inFolder(base, script, [target, fresh, (mode & 0o777).toString(8)], bytes);
}

/**
 * Run a fixed script of the shell's in a sandbox that lets it write in `base` and nowhere else: how
 * everything that changes a folder for the owner's hand is done (`putInto`, `changeFiles`). The
 * paths are arguments of their own, never part of the command's text.
 */
export function inFolder(base: string, script: string, args: string[], stdin?: Buffer, timeoutMs = 60_000): Promise<{ code: number; err: string }> {
	const jail = helperArgv([base]);
	if (!jail) return Promise.resolve({ code: 127, err: "there is no sandbox on this system to change the folder in, and without one pine changes nothing in a folder an agent works in. Do it with a program of your own" });
	return new Promise((resolve) => {
		const child = spawn(jail[0], [...jail.slice(1), bin("sh"), "-c", script, "sh", ...args], { stdio: [stdin ? "pipe" : "ignore", "ignore", "pipe"], env: { ...helperBase(), PATH: helperPath(), LC_ALL: "C" } });
		let err = "";
		child.stderr!.on("data", (d: Buffer) => {
			if (err.length < 2000) err += d.toString("utf8", 0, 2000 - err.length);
		});
		if (stdin) {
			child.stdin!.on("error", () => {});
			child.stdin!.end(stdin);
		}
		const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
		child.on("error", (e) => (clearTimeout(timer), resolve({ code: 127, err: e.message })));
		child.on("close", (code) => (clearTimeout(timer), resolve({ code: code ?? 1, err })));
	});
}

/**
 * Put files of a repository back as the last commit has them, in its index too, and remove those git
 * does not know (ignored files stay, also inside a new folder). git writes in the folder and in the
 * repository's own git directory and nowhere else. Where the attributes of any file it would touch
 * name a filter, nothing is changed: restoring that file would run a program of the repository's.
 */
async function discard(base: string, files: string[]): Promise<void> {
	const run = (args: string[], opts: GitOptions = {}) => git(base, ["--literal-pathspecs", ...args], { maxBytes: 256 * 1024 * 1024, timeoutMs: 120_000, ...opts });
	const must = async (args: string[], opts: GitOptions = {}) => {
		const r = await run(args, opts);
		if (r.code !== 0) throw new Error(r.err.trim().split("\n")[0] || `git ended with ${r.code}`);
		return r;
	};
	const [dir, common] = (await must(["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"])).out.trim().split("\n").map(realish);
	if (!dir || !common || path.basename(common) !== ".git" || (dir !== common && !isInside(common, dir))) throw new Error("this repository keeps its git folder elsewhere: discard the changes with git itself");
	if ((await run(["rev-parse", "--verify", "--quiet", "HEAD"])).code !== 0) throw new Error("there is no commit yet to go back to");
	// Every file in them, also one that is deleted: git gives a folder no attributes of the files inside it.
	const touched = Buffer.concat([Buffer.from(files.map((f) => `${f}\0`).join("")), (await must(["ls-tree", "-r", "--name-only", "-z", "HEAD", "--", ...files])).raw, (await must(["ls-files", "-z", "--", ...files])).raw]);
	const unfiltered = async (args: string[], opts: GitOptions = {}) => {
		const attrs = (await must(["check-attr", ...args, "-z", "--stdin", "filter"], { ...opts, stdin: touched })).out.split("\0");
		for (let i = 0; i + 2 < attrs.length; i += 3) if (!["unspecified", "unset"].includes(attrs[i + 2])) throw new Error(`${attrs[i]} goes through a filter of the repository (${attrs[i + 2]}): discard its changes with git itself`);
	};
	// By the .gitattributes there are now, and by those of the last commit, which the restore may bring back first.
	await unfiltered([]);
	const tmp = realish(fs.mkdtempSync(path.join(os.tmpdir(), "pine-discard-")));
	try {
		const env = { GIT_INDEX_FILE: path.join(tmp, "index") };
		await must(["read-tree", "HEAD"], { env, write: [tmp] });
		await unfiltered(["--cached"], { env });
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
	// What git knows, in the last commit or in its index; the rest is new.
	const known: string[] = [];
	const fresh: string[] = [];
	for (const f of files) {
		const has = (await must(["ls-tree", "--name-only", "-z", "HEAD", "--", f])).out || (await must(["ls-files", "-z", "--", f])).out;
		(has ? known : fresh).push(f);
	}
	const write = [base, dir];
	// The attributes can still change under the restore (an agent, a mix of old and new .gitattributes): with the
	// filters turned off as well, no program runs then either. A submodule has settings of its own and is left alone.
	const knobs = await neutral(base);
	if (known.length) await must([...knobs, "restore", "--no-recurse-submodules", "--source=HEAD", "--staged", "--worktree", "--", ...known], { write });
	if (fresh.length) await must([...knobs, "clean", "-f", "-d", "-q", "--", ...fresh], { write });
}

/** What the owner does to the files of a conversation's folder from a UI's file tree, besides writing one. */
export type FileChange =
	| { op: "folder" | "file"; path: string }
	| { op: "rename"; path: string; to: string }
	| { op: "copy" | "move"; paths: string[]; into: string }
	| { op: "delete"; paths: string[] }
	/** Back to the last commit: what changed in these files is given up, and new ones are removed. */
	| { op: "discard"; paths: string[] };

/**
 * A name in the folder, as it is to be acted on: the folder it lies in with links resolved (which
 * has to be inside), and the last part as it is, so that a link is moved, copied or deleted itself
 * and never what it points at. The root itself is no such name. As for `writeText`, this look is for
 * a clear refusal; what keeps every change inside is the sandbox of `inFolder`.
 */
function nameIn(base: string, rel: unknown, what: string): string {
	if (typeof rel !== "string" || !rel || rel.includes("\0")) throw new Error(`${what}: a path from the top of the folder`);
	const named = path.resolve(base, rel);
	if (named === base || !isInside(base, named)) throw new Error(`${rel} is not a name in ${base}`);
	const dir = realish(path.dirname(named));
	if (dir !== base && !isInside(base, dir)) throw new Error(`${rel} leads out of ${base}: a link on the way points elsewhere`);
	return path.join(dir, path.basename(named));
}

/** The entry itself (a link as the link), or undefined where there is none. */
const same = (p: string) => {
	try {
		return fs.lstatSync(p);
	} catch {
		return undefined;
	}
};

const exists = (p: string) => same(p) !== undefined;

/** "name copy.ext", then "name copy 2.ext" and on: a name for a copy that nothing in `dir` has. */
function freeName(dir: string, name: string): string {
	if (!exists(path.join(dir, name))) return name;
	const dot = name.lastIndexOf(".");
	const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
	for (let n = 1; ; n++) {
		const next = `${stem} copy${n > 1 ? ` ${n}` : ""}${ext}`;
		if (!exists(path.join(dir, next))) return next;
	}
}

const TAKEN = 17;
// Each script refuses to put anything where something already is (TAKEN), and makes the folders a new name needs.
const SCRIPTS = {
	folder: `if [ -e "$1" ] || [ -L "$1" ]; then exit ${TAKEN}; fi; mkdir -p -- "$1"`,
	file: `set -e; if [ -e "$1" ] || [ -L "$1" ]; then exit ${TAKEN}; fi; mkdir -p -- "$(dirname -- "$1")"; set -C; : > "$1"`,
	// Only skip the target-exists check when source and destination are the same inode (case-only rename on a case-insensitive FS).
	rename: `set -e; if { [ -e "$2" ] || [ -L "$2" ]; } && ! [ "$1" -ef "$2" ]; then exit ${TAKEN}; fi; mkdir -p -- "$(dirname -- "$2")"; mv -- "$1" "$2"`,
	// -P: a link is copied as the link it is, never followed.
	copy: `set -e; while [ $# -gt 1 ]; do if [ -e "$2" ] || [ -L "$2" ]; then exit ${TAKEN}; fi; cp -RP -- "$1" "$2"; shift 2; done`,
	move: `set -e; while [ $# -gt 1 ]; do if [ -e "$2" ] || [ -L "$2" ]; then exit ${TAKEN}; fi; mv -- "$1" "$2"; shift 2; done`,
	// rm does not follow a link, to a folder or anywhere else.
	delete: `rm -rf -- "$@"`,
};

/**
 * Make, rename, copy, move or delete files of a conversation's folder: what the owner does in a UI's
 * file tree. The owner's alone (the control API; no tool reaches it), and done as `writeText` writes:
 * every name looked at for a clear refusal (`nameIn`), the change itself made by a fixed script in a
 * sandbox that writes in the folder and nowhere else (`inFolder`). Nothing is put where something
 * already is: a copy gets a free name, anything else is refused. Returns the names as they are now.
 *
 * `keep` names files at the top of the folder that stay where they are, whatever is asked: in an
 * agent's workspace its own files (`WORKSPACE_FILES`), which can be edited and copied but are not
 * deleted, moved or renamed. A deletion or a move of several names leaves those out and says so
 * (`kept`); a rename of one is refused.
 */
export async function changeFiles(root: string, change: FileChange, keep: string[] = []): Promise<{ paths: string[]; kept?: string[] }> {
	const base = realish(root);
	// One of `keep` is the same entry of the folder, whatever case the name was asked in: where the
	// system ignores case "agents.md" is AGENTS.md, and where it does not it is another file.
	const kept = keep.map((k) => same(path.join(base, k))).filter((s): s is fs.Stats => Boolean(s));
	const own = (p: string) => {
		const s = path.dirname(p) === base ? same(p) : undefined;
		return Boolean(s && kept.some((k) => k.ino === s.ino && k.dev === s.dev));
	};
	const rel = (p: string) => path.relative(base, p).split(path.sep).join("/");
	const run = async (script: string, args: string[], what: string) => {
		const done = await inFolder(base, script, args);
		if (done.code === TAKEN) throw new Error(`there is already something named ${what}`);
		if (done.code !== 0) throw new Error(`${what}: ${done.err.trim().split("\n")[0] || `the helper ended with ${done.code}`}`);
	};
	const many = (paths: unknown) => {
		if (!Array.isArray(paths) || !paths.length || paths.length > 1000) throw new Error("paths: the files and folders, from the top of the folder");
		return [...new Set(paths.map((p) => nameIn(base, p, "paths")))];
	};
	switch (change?.op) {
		case "folder":
		case "file": {
			const target = nameIn(base, change.path, "path");
			await run(SCRIPTS[change.op], [target], rel(target));
			return { paths: [rel(target)] };
		}
		case "rename": {
			const from = nameIn(base, change.path, "path");
			const to = nameIn(base, change.to, "to");
			if (!exists(from)) throw new Error(`there is no ${rel(from)}`);
			if (own(from)) throw new Error(`${rel(from)} is one of the agent's own files: it can be edited, not renamed`);
			if (to === from) return { paths: [rel(to)] };
			if (isInside(from, to)) throw new Error(`${rel(from)} cannot go inside itself`);
			await run(SCRIPTS.rename, [from, to], rel(to));
			return { paths: [rel(to)] };
		}
		case "copy":
		case "move": {
			const asked = many(change.paths);
			const kept = change.op === "move" ? asked.filter(own) : [];
			const sources = asked.filter((p) => !kept.includes(p));
			const into = change.into === "" ? base : nameIn(base, change.into, "into");
			let folder: fs.Stats | undefined;
			try {
				folder = fs.statSync(into);
			} catch {
				// said below
			}
			if (!folder?.isDirectory()) throw new Error(`${change.into || "the top"} is not a folder`);
			const dir = realish(into);
			if (dir !== base && !isInside(base, dir)) throw new Error(`${change.into} leads out of ${base}: it is a link to a folder elsewhere`);
			const pairs: string[] = [];
			const now: string[] = [];
			for (const from of sources) {
				if (!exists(from)) throw new Error(`there is no ${rel(from)}`);
				if (isInside(from, dir)) throw new Error(`${rel(from)} cannot go inside itself`);
				// Moved where it already is: nothing to do.
				if (change.op === "move" && path.dirname(from) === dir) {
					now.push(rel(from));
					continue;
				}
				const to = path.join(dir, change.op === "copy" ? freeName(dir, path.basename(from)) : path.basename(from));
				if (pairs.includes(to)) throw new Error(`two of these are named ${path.basename(from)}`);
				pairs.push(from, to);
				now.push(rel(to));
			}
			if (pairs.length) await run(SCRIPTS[change.op], pairs, change.op === "copy" ? "the copy" : now.join(", "));
			return kept.length ? { paths: now, kept: kept.map(rel) } : { paths: now };
		}
		case "delete": {
			const asked = many(change.paths);
			const kept = asked.filter(own);
			const targets = asked.filter((p) => !kept.includes(p));
			if (targets.length) await run(SCRIPTS.delete, targets, targets.map(rel).join(", "));
			return kept.length ? { paths: [], kept: kept.map(rel) } : { paths: [] };
		}
		case "discard": {
			const asked = many(change.paths);
			const kept = asked.filter(own);
			const targets = asked.filter((p) => !kept.includes(p)).map(rel);
			if (targets.length) await discard(base, targets);
			return kept.length ? { paths: [], kept: kept.map(rel) } : { paths: [] };
		}
		default:
			throw new Error('op: "folder", "file", "rename", "copy", "move", "delete" or "discard"');
	}
}

export class DownloadError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

export type DownloadPlan =
	| { kind: "file"; path: string; name: string; size: number }
	| { kind: "zip"; name: string; entries: ZipEntry[]; totalBytes: number };

const formatMb = (bytes: number) => {
	const mb = bytes / (1024 * 1024);
	return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
};

function cleanRel(raw: unknown): string {
	if (typeof raw !== "string" || !raw.trim() || raw.includes("\0") || /^[\\/]/.test(raw)) throw new DownloadError(400, "invalid path");
	const parts = raw.split(/[\\/]+/).filter((p) => p && p !== ".");
	if (!parts.length || parts.some((p) => p === "..")) throw new DownloadError(400, "invalid path");
	return parts.join("/");
}

/**
 * Resolve one or more selected files/folders inside `root` into either a single-file stream or a
 * ZIP archive plan. Enforces root containment (`inside`), deduplicates overlapping selections (a
 * folder plus files inside it), skips `.git` and `.DS_Store`, and enforces size/file caps before
 * any bytes are streamed.
 */
export function prepareDownload(root: string, rawPaths: unknown, opts?: { skip?: (rel: string) => boolean; folderName?: string; maxBytes?: number; maxFiles?: number }): DownloadPlan {
	if (!Array.isArray(rawPaths) || !rawPaths.length) throw new DownloadError(400, "paths required");
	const maxBytes = opts?.maxBytes ?? Number.POSITIVE_INFINITY;
	const maxFiles = opts?.maxFiles ?? Number.POSITIVE_INFINITY;
	if (rawPaths.length > maxFiles) throw new DownloadError(413, `that selection has more than ${maxFiles} items. Select fewer files or a smaller folder.`);

	const base = realish(root);
	const byRel = new Map<string, { rel: string; real: string; dir: boolean; size: number; stat: fs.Stats }>();
	for (const raw of rawPaths) {
		const rel = cleanRel(raw);
		if (byRel.has(rel)) continue;
		const real = inside(root, rel);
		if (!real || real === base) throw new DownloadError(404, `not found: ${rel}`);
		const realRel = path.relative(base, real).split(path.sep).join("/");
		if (opts?.skip?.(rel) || opts?.skip?.(realRel)) throw new DownloadError(403, `${rel} holds secrets and is not downloaded`);
		let stat: fs.Stats;
		try {
			stat = fs.statSync(real);
		} catch {
			throw new DownloadError(404, `not found: ${rel}`);
		}
		if (!stat.isFile() && !stat.isDirectory()) throw new DownloadError(400, `cannot download ${rel}`);
		byRel.set(rel, { rel, real, dir: stat.isDirectory(), size: stat.isDirectory() ? 0 : stat.size, stat });
	}

	// Sort shallower paths first so selecting both `dir` and `dir/file` keeps only `dir`.
	const ordered = [...byRel.values()].sort((a, b) => a.rel.split("/").length - b.rel.split("/").length || a.rel.localeCompare(b.rel));
	const selected: typeof ordered = [];
	for (const item of ordered) {
		if (selected.some((kept) => kept.dir && item.rel.startsWith(`${kept.rel}/`))) continue;
		selected.push(item);
	}

	if (selected.length === 1 && !selected[0].dir) {
		const one = selected[0];
		if (one.size > maxBytes) throw new DownloadError(413, `${one.rel} is larger than ${formatMb(maxBytes)} (${formatMb(one.size)}).`);
		return { kind: "file", path: one.real, name: path.basename(one.rel), size: one.size };
	}

	// Strip the longest common parent directory so sibling selections extract cleanly without redundant leading folders.
	let common = selected[0].rel.split("/").slice(0, -1);
	for (let i = 1; i < selected.length && common.length; i++) {
		const parts = selected[i].rel.split("/").slice(0, -1);
		let k = 0;
		while (k < common.length && k < parts.length && common[k] === parts[k]) k++;
		common = common.slice(0, k);
	}
	const stripPrefix = common.length ? `${common.join("/")}/` : "";
	const toEntryName = (rel: string) => (stripPrefix && rel.startsWith(stripPrefix) ? rel.slice(stripPrefix.length) : rel);
	const zipBase = selected.length === 1 ? path.basename(selected[0].rel) : common.length ? common[common.length - 1] : opts?.folderName ? path.basename(opts.folderName) : "files";
	const zipName = `${zipBase || "files"}.zip`;

	const entries: ZipEntry[] = [];
	const seenNames = new Set<string>();
	const visitedDirs = new Set<string>();
	let files = 0;
	let totalBytes = 0;

	const addFile = (rel: string, real: string, stat: fs.Stats) => {
		if (++files > maxFiles) throw new DownloadError(413, `that selection has more than ${maxFiles} files. Select fewer files or a smaller folder.`);
		if (totalBytes + stat.size > maxBytes) throw new DownloadError(413, `that selection is larger than ${formatMb(maxBytes)}. Select fewer files or a smaller folder.`);
		totalBytes += stat.size;
		const name = toEntryName(rel);
		if (!seenNames.has(name)) {
			seenNames.add(name);
			entries.push({ name, filePath: real, mtime: stat.mtime });
		}
	};

	const walkDir = (rel: string, real: string, stat: fs.Stats) => {
		if (visitedDirs.has(real)) return;
		visitedDirs.add(real);
		let names: fs.Dirent[];
		try {
			names = fs.readdirSync(real, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
		} catch {
			return;
		}
		let added = 0;
		for (const d of names) {
			if (d.name === ".git" || d.name === ".DS_Store") continue;
			const childRel = `${rel}/${d.name}`;
			const childReal = inside(root, childRel);
			if (!childReal || childReal === base) continue;
			const realRel = path.relative(base, childReal).split(path.sep).join("/");
			if (opts?.skip?.(childRel) || opts?.skip?.(realRel)) continue;
			let childStat: fs.Stats;
			try {
				childStat = fs.statSync(childReal);
			} catch {
				continue;
			}
			if (childStat.isDirectory()) {
				walkDir(childRel, childReal, childStat);
				added++;
			} else if (childStat.isFile()) {
				addFile(childRel, childReal, childStat);
				added++;
			}
		}
		if (added === 0) {
			const dirName = `${toEntryName(rel)}/`;
			if (!seenNames.has(dirName)) {
				seenNames.add(dirName);
				entries.push({ name: dirName, dir: true, mtime: stat.mtime });
			}
		}
	};

	for (const item of selected) {
		if (item.dir) walkDir(item.rel, item.real, item.stat);
		else addFile(item.rel, item.real, item.stat);
	}

	return { kind: "zip", name: zipName, entries, totalBytes };
}

/** Resolve a single file of pine's home for download; secret files are always refused. */
export function prepareHomeDownload(places: HomePlaces, rel: unknown, opts?: { maxBytes?: number }): DownloadPlan {
	const cleaned = cleanRel(rel);
	if (secretIn(places.home, cleaned)) throw new DownloadError(403, `${cleaned} holds secrets and is not downloaded`);
	const plan = prepareDownload(places.home, [cleaned], { skip: (p) => secretIn(places.home, p), maxBytes: opts?.maxBytes });
	if (plan.kind !== "file") throw new DownloadError(400, "only a single file can be downloaded from pine's home");
	return plan;
}

// ---- Design mode: read-only HTML discovery, local asset bundling & standalone export -----------

const DESIGN_SKIP_DIRS = new Set([".git", "node_modules", ".pine", "dist", "build", ".next", ".nuxt", ".svelte-kit", ".cache", "coverage", "out"]);
const DESIGN_MIME: Record<string, string> = {
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".avif": "image/avif",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".otf": "font/otf",
	".json": "application/json",
};

/** Discovers HTML design files in a conversation's folder, strictly inside `root` (no symlink escapes). */
export function listDesignFiles(root: string, opts: { limit?: number; maxDepth?: number } = {}): string[] {
	const base = realish(root);
	const limit = opts.limit ?? 100;
	const maxDepth = opts.maxDepth ?? 5;
	const found: string[] = [];
	const seen = new Set([base]);

	const walk = (dir: string, relDir: string, depth: number) => {
		if (depth > maxDepth || found.length >= limit) return;
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const d of entries) {
			if (found.length >= limit) return;
			if (d.name.startsWith(".") && d.name !== ".well-known") continue;
			if (d.isDirectory() && DESIGN_SKIP_DIRS.has(d.name)) continue;
			const full = path.join(dir, d.name);
			const rel = relDir ? `${relDir}/${d.name}` : d.name;
			let stat: fs.Stats;
			let real: string;
			try {
				stat = fs.statSync(full);
				real = realish(full);
			} catch {
				continue;
			}
			if (real !== base && !isInside(base, real)) continue;
			if (stat.isDirectory()) {
				if (!seen.has(real)) {
					seen.add(real);
					walk(full, rel, depth + 1);
				}
			} else if (stat.isFile() && /\.html?$/i.test(d.name)) {
				found.push(rel);
			}
		}
	};

	walk(base, "", 0);
	// Prioritize designs/ folder and root index.html so the most relevant artboard opens first.
	found.sort((a, b) => {
		const rank = (p: string) => (p.startsWith("designs/") ? 0 : p === "index.html" ? 1 : !p.includes("/") ? 2 : 3);
		return rank(a) - rank(b) || a.localeCompare(b);
	});
	return found;
}

export interface DesignBundle {
	file: string;
	html: string;
	assets: Record<string, { mime: string; data: string }>;
	truncated?: boolean;
	/** Stat-based fingerprint for fast conditional reloads (avoids resending unchanged base64 assets). */
	etag?: string;
}

interface CachedBundle {
	files: Array<{ full: string; stamp?: string }>;
	bundle: DesignBundle;
	bytes: number;
}

const BUNDLE_CACHE_MAX = 32;
const BUNDLE_CACHE_BYTES = 128 * 1024 * 1024;
const bundleCache = new Map<string, CachedBundle>();

function stamp(st?: fs.Stats): string | undefined {
	return st?.isFile() ? `${st.dev}:${st.ino}:${st.mtimeMs}:${st.size}` : undefined;
}

function isCachedBundleFresh(entry: CachedBundle): boolean {
	try {
		return entry.files.every((f) => stamp(fs.statSync(f.full, { throwIfNoEntry: false })) === f.stamp);
	} catch {
		return false;
	}
}

/**
 * Reads an HTML design file and its referenced local relative assets (CSS, images, fonts) inside
 * `root`, bounded by asset count and total bytes. Safe to transfer over HTTP, SSH, or WebRTC.
 * Uses a bounded stat-validated LRU cache so unchanged hot-reload polls avoid re-reading and
 * base64-encoding megabytes of assets.
 */
export function bundleDesignFile(root: string, rel: string, opts: { maxAssets?: number; maxTotalBytes?: number } = {}): DesignBundle | undefined {
	const cleaned = cleanDesignFile(rel);
	if (!cleaned) return undefined;
	const maxAssets = opts.maxAssets ?? 60;
	const maxTotalBytes = opts.maxTotalBytes ?? 64 * 1024 * 1024;
	const cacheKey = `${root}\0${cleaned}\0${maxAssets}\0${maxTotalBytes}`;
	const hit = bundleCache.get(cacheKey);
	if (hit) {
		bundleCache.delete(cacheKey);
		if (isCachedBundleFresh(hit)) {
			bundleCache.set(cacheKey, hit);
			return hit.bundle;
		}
	}

	const htmlFull = inside(root, cleaned);
	let htmlStat: fs.Stats | undefined;
	if (htmlFull) {
		try {
			const st = fs.statSync(htmlFull);
			if (st.isFile()) htmlStat = st;
		} catch {}
	}
	const doc = readText(root, cleaned, MAX_EDIT);
	if (!doc || doc.binary || doc.text === undefined) return undefined;
	const assets: Record<string, { mime: string; data: string }> = {};
	// Track requested paths, not just resolved targets: a link can change, or a missing asset can appear.
	const tracked: CachedBundle["files"] = [{ full: path.join(root, cleaned), stamp: stamp(htmlStat) }];
	const queue = new Set(collectRelativeAssets(doc.text, cleaned));
	let totalBytes = Buffer.byteLength(doc.text, "utf8");
	let bytes = doc.text.length * 2;
	let count = 0;
	let truncated = doc.truncated;

	// Set iteration also visits new CSS dependencies, once each, in insertion order.
	for (const assetRel of queue) {
		if (count >= maxAssets) break;
		const ext = path.extname(assetRel).toLowerCase();
		const mime = DESIGN_MIME[ext];
		if (!mime) continue;
		const full = inside(root, assetRel);
		if (!full) continue;
		let stat: fs.Stats | undefined;
		try {
			stat = fs.statSync(full, { throwIfNoEntry: false });
		} catch {
			continue;
		}
		const asset = { full: path.join(root, assetRel), stamp: stamp(stat) };
		tracked.push(asset);
		if (!stat?.isFile()) continue;
		if (totalBytes + stat.size > maxTotalBytes) {
			truncated = true;
			continue;
		}
		try {
			const read = readPrefix(full, stat.size);
			if (!read || read.buf.length !== read.stat.size) {
				asset.stamp = undefined;
				continue;
			}
			asset.stamp = stamp(read.stat);
			const raw = read.buf;
			totalBytes += raw.length;
			const data = raw.toString("base64");
			assets[assetRel] = { mime, data };
			count++;
			bytes += data.length;
			if (ext === ".css") {
				for (const u of extractCssUrls(raw.toString("utf8"))) {
					const nested = resolveRelativeAsset(assetRel, u);
					if (nested) queue.add(nested);
				}
			}
		} catch {
			// Retry an unreadable file on the next poll.
			asset.stamp = undefined;
		}
	}

	const etag = crypto.createHash("sha256").update(tracked.map((f) => f.stamp).join("|")).digest("hex");
	const bundle: DesignBundle = { file: cleaned, html: doc.text, assets, ...(truncated ? { truncated: true } : {}), etag };
	// A count limit alone could retain over 2 GB of base64. Don't cache unbounded lists of missing files either.
	if (htmlStat && tracked.length <= maxAssets + 1 && bytes <= BUNDLE_CACHE_BYTES) {
		let total = bytes;
		for (const entry of bundleCache.values()) total += entry.bytes;
		for (const [key, entry] of bundleCache) {
			if (bundleCache.size < BUNDLE_CACHE_MAX && total <= BUNDLE_CACHE_BYTES) break;
			bundleCache.delete(key);
			total -= entry.bytes;
		}
		bundleCache.set(cacheKey, { files: tracked, bundle, bytes });
	}
	return bundle;
}

/** Builds a self-contained single-file HTML export with local CSS and image/font assets inlined as data URIs. */
export function exportStandaloneHtml(root: string, rel: string): { name: string; html: string } | undefined {
	const bundle = bundleDesignFile(root, rel);
	if (!bundle) return undefined;
	const dataUrls: Record<string, string> = {};
	for (const [assetRel, info] of Object.entries(bundle.assets)) {
		if (!assetRel.toLowerCase().endsWith(".css")) {
			dataUrls[assetRel] = `data:${info.mime};base64,${info.data}`;
		}
	}
	// Resolve CSS files with inlined url(...) references.
	const cssTextByPath: Record<string, string> = {};
	for (const [assetRel, info] of Object.entries(bundle.assets)) {
		if (assetRel.toLowerCase().endsWith(".css")) {
			const rawCss = Buffer.from(info.data, "base64").toString("utf8");
			cssTextByPath[assetRel] = rewriteCssUrls(rawCss, assetRel, dataUrls);
		}
	}
	let out = bundle.html;
	// Inline <link rel="stylesheet" href="..."> referencing local CSS files.
	out = out.replace(/<link\b([^>]*?)>/gi, (full, attrs: string) => {
		if (!/rel\s*=\s*["']?stylesheet/i.test(attrs)) return full;
		const hm = /href\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(attrs);
		const href = hm?.[1] ?? hm?.[2] ?? hm?.[3];
		const resolved = href ? resolveRelativeAsset(bundle.file, href) : undefined;
		if (!resolved || cssTextByPath[resolved] === undefined) return full;
		return `<style>\n${cssTextByPath[resolved]}\n</style>`;
	});
	// Rewrite <style> url(...), inline style="...url(...)...", and attribute src/poster/xlink:href.
	out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_m, open: string, css: string, close: string) => `${open}${rewriteCssUrls(css, bundle.file, dataUrls)}${close}`);
	out = out.replace(/(\bstyle\s*=\s*)(?:"([^"]*url\([^"]*)"|'([^']*url\([^']*)')/gi, (_m, prefix: string, dq?: string, sq?: string) => {
		const q = dq !== undefined ? '"' : "'";
		const raw = dq ?? sq ?? "";
		const rewritten = rewriteCssUrls(raw, bundle.file, dataUrls);
		return `${prefix}${q}${q === '"' ? rewritten.replace(/"/g, "'") : rewritten.replace(/'/g, '"')}${q}`;
	});
	out = out.replace(/(\b(?:src|poster|xlink:href)\s*=\s*)(["'])([^"']+)\2/gi, (full, prefix: string, q: string, raw: string) => {
		const resolved = resolveRelativeAsset(bundle.file, raw);
		if (!resolved || !dataUrls[resolved]) return full;
		return `${prefix}${q}${dataUrls[resolved]}${q}`;
	});
	return { name: path.basename(bundle.file), html: out };
}
