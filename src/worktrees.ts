import fs from "node:fs";
import path from "node:path";
import { isInside, realish } from "./security.ts";
import { checkoutStatus, git, inFolder, type GitOptions } from "./workspace-view.ts";

// A worktree is a second checkout of a repository, on a branch of its own, sharing the history.
// pine makes one for a conversation (or a sub-agent's task) so that several of them can work on
// the same project without writing over each other's files. They lie in the repository itself,
// under .pine/worktrees, which ignores itself; their branches are pine/<name>.
//
// Every git call here runs behind `helperArgv`, as the code pane's do, and may write only what it
// is for. The repository is one agents work in, so its configuration is not taken at its word:
// besides the hooks and the file system monitor that `git()` turns off, the filters and merge
// drivers it names are replaced by harmless programs for pine's calls (`neutral`).

export interface Worktree {
	/** The main checkout: the folder that holds .git. */
	repo: string;
	/** The repository's git folder, which all its worktrees share. */
	common: string;
	/** The worktree's own part of it: its HEAD, its index (`<common>/worktrees/<id>`). */
	admin: string;
	/** Where the worktree is checked out. */
	path: string;
	/** Its branch, pine/<name>. */
	branch: string;
	/** What it was made from and is merged back into: a branch name, or a commit when the folder had none checked out. */
	base: string;
	/** The commit it started at. */
	from: string;
	/** The folder of the conversation, relative to the top of the checkout ("" for the top). */
	sub: string;
	made: number;
	/** For a conversation of the owner's, or for one task (a sub-agent, a delegated run). */
	kind: "conversation" | "task";
	/** The last commit of the branch that was squashed into the base. */
	squashed?: string;
	/** The last commit of the branch that was merged into the base via pine (ff, merge, or squash). */
	mergedCommit?: string;
	/** Ignored directories from `.worktreeinclude` linked read-only into this worktree (relative paths in `repo`). */
	linked?: string[];
	/** For `kind: "task"`: the conversation that owns this worktree while it stays open. */
	owner?: { agent: string; session: string };
}

/** Where the worktrees of a repository lie, from its top. */
export const WORKTREES = path.join(".pine", "worktrees");
const LONG = 300_000;
const FETCH_TIMEOUT = 8_000;
const MAX_INCLUDED = 200;
const MAX_INCLUDED_SIZE = 1_000_000;
const MAX_LINKED = 20;

/** Parse `git status --porcelain=v1 -z` entries, skipping the original path field of renames and copies. */
function porcelainEntries(out: string): Array<{ xy: string; file: string }> {
	const parts = out.split("\0");
	const entries: Array<{ xy: string; file: string }> = [];
	for (let i = 0; i < parts.length; i++) {
		const e = parts[i];
		if (!/^.. /.test(e)) continue;
		const xy = e.slice(0, 2);
		entries.push({ xy, file: e.slice(3) });
		if (xy.includes("R") || xy.includes("C")) i++;
	}
	return entries;
}

/** A run of git that has to succeed: its output, or an error with what git said. */
async function must(cwd: string, args: string[], opts: GitOptions = {}): Promise<string> {
	const r = await git(cwd, args, opts);
	if (r.code !== 0) throw new Error(said(r.err) || `git ${args.find((a) => !a.startsWith("-") && !a.includes("=")) ?? ""} ended with ${r.code}`);
	return r.out;
}

/** git's own words, without its "fatal:" and "error:" and the advice it adds. */
const said = (err: string) =>
	err
		.split("\n")
		.map((l) => l.replace(/^(fatal|error|hint): /, "").trim())
		.filter((l) => l && !/^(could not read greeting|initialization for subprocess|cat died|Unexpected line 'git-filter-client')/.test(l))
		.slice(0, 6)
		.join("\n");

/**
 * What keeps a repository's configuration from running programs in pine's git calls: every
 * filter it names is replaced by one that does nothing (`true` fails the handshake, and a filter
 * that is not required is then left out), and every merge driver by `false`, which leaves such a
 * file to the agent as a conflict. Large files of Git LFS arrive as their pointers.
 */
async function neutral(cwd: string): Promise<string[]> {
	const r = await git(cwd, ["config", "--name-only", "--get-regexp", "^(filter|merge)\\."]);
	// Exit 1 means no matching keys. Never work from an incomplete list of drivers.
	if (r.code !== 0 && r.code !== 1) throw new Error(said(r.err) || `git config ended with ${r.code}`);
	const filters = new Set<string>();
	const merges = new Set<string>();
	for (const line of r.out.split("\n")) {
		const f = /^filter\.(.+)\.[^.]+$/.exec(line.trim());
		if (f) filters.add(f[1]);
		const m = /^merge\.(.+)\.driver$/.exec(line.trim());
		if (m) merges.add(m[1]);
	}
	return [...[...filters].flatMap((f) => ["-c", `filter.${f}.process=cat`, "-c", `filter.${f}.clean=cat`, "-c", `filter.${f}.smudge=cat`, "-c", `filter.${f}.required=false`]), ...[...merges].flatMap((m) => ["-c", `merge.${m}.driver=false`])];
}

/** Who a commit of pine's is by: the owner, as git knows them, or pine where git knows nobody. */
async function author(cwd: string): Promise<Record<string, string>> {
	const name = (await git(cwd, ["config", "user.name"])).out.trim();
	const email = (await git(cwd, ["config", "user.email"])).out.trim();
	if (name && email) return {};
	return { GIT_AUTHOR_NAME: name || "pine", GIT_AUTHOR_EMAIL: email || "pine@localhost", GIT_COMMITTER_NAME: name || "pine", GIT_COMMITTER_EMAIL: email || "pine@localhost" };
}

/** A fixed shell script behind the helper sandbox, with its paths as arguments of their own. */
function shell(folder: string, script: string, args: string[]) {
	return inFolder(folder, script, args, undefined, LONG);
}

export interface Place {
	/** The top of the checkout the folder lies in (a worktree's own top, if it is one). */
	top: string;
	/** The main checkout. */
	repo: string;
	common: string;
	head: string;
	/** The branch checked out there, if one is. */
	branch?: string;
	sub: string;
}

/** Whether `folder` lies inside a git repository (a `.git` folder or file here or in an ancestor). Read-only, runs no git. */
export function inRepo(folder: string): boolean {
	try {
		let cur = realish(folder);
		while (true) {
			if (fs.existsSync(path.join(cur, ".git"))) return true;
			const up = path.dirname(cur);
			if (up === cur) return false;
			cur = up;
		}
	} catch {
		return false;
	}
}

/** The repository a folder lies in, as a worktree is made from it; or an error that says why there is none to make. */
export async function inspect(folder: string): Promise<Place> {
	const f = realish(folder);
	const r = await git(f, ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"]);
	if (r.code !== 0) throw new Error(`${folder} is not in a git repository. A worktree is a second checkout of a repository: run git init there and commit once, or open a folder that is a repository`);
	const [top, common] = r.out.trim().split("\n").map((l) => realish(l.trim()));
	if (!top || !common || path.basename(common) !== ".git") throw new Error("this repository keeps the git folder elsewhere (a bare repository, or one made with --separate-git-dir); pine makes worktrees only for a repository with a .git folder at the top");
	const head = await git(top, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
	if (head.code !== 0) throw new Error("the repository has no commit yet, and a worktree starts from one. Commit once, then try again");
	const branch = await git(top, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	return { top, repo: path.dirname(common), common, head: head.out.trim(), branch: branch.code === 0 && branch.out.trim() ? branch.out.trim() : undefined, sub: path.relative(top, f) };
}

/** A name git takes for a branch and a folder: letters, digits, dot, dash and underscore. */
export function worktreeName(wanted: string): string {
	const s = wanted
		.replace(/[^A-Za-z0-9._-]+/g, "-")
		.replace(/\.{2,}/g, ".")
		.replace(/^[.-]+|[.-]+$/g, "")
		.replace(/\.lock$/i, "")
		.slice(0, 40)
		.replace(/[.-]+$/, "");
	return s || "work";
}

/** The folder in which a repository's worktrees lie, made if need be, with the file that keeps git from listing it. */
async function parent(repo: string): Promise<string> {
	const dir = path.join(repo, WORKTREES);
	// Made by a fixed script that may write only in the repository: should .pine be a link that
	// leads out of it, nothing is made there, and the look below refuses it.
	const r = await shell(repo, 'set -e; mkdir -p "$1/.pine/worktrees"; [ -e "$1/.pine/.gitignore" ] || printf "*\\n" > "$1/.pine/.gitignore"', [repo]);
	const real = (p: string) => {
		try {
			return !fs.lstatSync(p).isSymbolicLink() && fs.statSync(p).isDirectory();
		} catch {
			return false;
		}
	};
	if (r.code !== 0 || !real(path.join(repo, ".pine")) || !real(dir) || realish(dir) !== dir) throw new Error(`${dir} could not be made as a folder of the repository${r.err.trim() ? `: ${r.err.trim().split("\n")[0]}` : ""}. Is .pine in the repository a link, or a file?`);
	return dir;
}

async function branchExists(cwd: string, branch: string): Promise<boolean> {
	return (await git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`])).code === 0;
}

export interface RepoBranches {
	/** Whether the folder lies inside a git repository. */
	repo: boolean;
	/** The top-level repository checkout path when `repo` is true. */
	root?: string;
	/** The currently checked-out branch name, if not detached. */
	head?: string;
	/** True when `HEAD` is detached on a commit. */
	detached?: boolean;
	/** Available branches (checked-out `head` first, then local branches, then remote-only branches). */
	branches: string[];
}

/** Validate a user-supplied base ref/branch before passing it to git (prevents flag injection and malformed refs). */
export function validateBaseRef(raw: string): string {
	const ref = raw.trim();
	if (!ref || ref.length > 255) throw new Error("base branch must be a non-empty ref name");
	if (ref.startsWith("-") || ref.startsWith("/") || ref.endsWith("/") || ref.endsWith(".") || ref.endsWith(".lock") || ref.includes("..") || ref.includes("@{") || ref.includes("//") || /[\x00-\x1f\x7f\s~^:?*[\\]/.test(ref)) {
		throw new Error(`invalid base branch "${ref}"`);
	}
	return ref;
}

/** Read-only probe of whether `folder` is inside a git repository and which branches can be branched from. */
export async function branches(folder: string): Promise<RepoBranches> {
	const f = realish(folder);
	try {
		if (!fs.statSync(f).isDirectory()) return { repo: false, branches: [] };
	} catch {
		return { repo: false, branches: [] };
	}
	if (!inRepo(f)) return { repo: false, branches: [] };
	const topRes = await git(f, ["rev-parse", "--path-format=absolute", "--show-toplevel"]);
	if (topRes.code !== 0 || !topRes.out.trim()) return { repo: false, branches: [] };
	const top = realish(topRes.out.trim());
	const sym = await git(top, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	const head = sym.code === 0 && sym.out.trim() ? sym.out.trim() : undefined;
	let detached = false;
	if (!head) {
		const commit = await git(top, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
		detached = commit.code === 0;
	}
	const localRes = await git(top, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"]);
	const remoteRes = await git(top, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/remotes"]);
	const upstreamRes = head ? await git(top, ["rev-parse", "--abbrev-ref", "--quiet", `${head}@{upstream}`]) : undefined;
	const upstream = upstreamRes?.code === 0 ? upstreamRes.out.trim() : undefined;
	const locals = localRes.code === 0 ? localRes.out.split("\n").map((s) => s.trim()).filter((s) => s && (!s.startsWith("pine/") || s === head)) : [];
	const remotes = remoteRes.code === 0
		? remoteRes.out
				.split("\n")
				.map((s) => s.trim())
				.filter((s) => {
					if (!s || s.endsWith("/HEAD")) return false;
					const slash = s.indexOf("/");
					if (slash === -1) return false;
					const short = s.slice(slash + 1);
					return Boolean(short && short !== "HEAD" && !short.startsWith("pine/"));
				})
		: [];
	const ordered: string[] = [];
	const seen = new Set<string>();
	const add = (name?: string) => {
		if (!name || seen.has(name)) return;
		seen.add(name);
		ordered.push(name);
	};
	add(head);
	if (upstream && remotes.includes(upstream)) add(upstream);
	for (const b of locals) add(b);
	for (const b of remotes) add(b);
	return { repo: true, root: top, ...(head ? { head } : {}), ...(detached ? { detached: true } : {}), branches: ordered };
}

/** Local repo config keys that can run arbitrary programs or widen transport protocols during `git fetch`. */
const UNSAFE_FETCH_CONFIG = "^(core\\.(sshcommand|askpass|gitproxy)|credential(\\..+)?\\.helper|remote\\..*\\.(uploadpack|vcs|proxy)|protocol\\..*\\.allow)$";

/** Split a remote-tracking base like `origin/next` into `{ remote, branch }` against the repo's configured remotes. */
async function parseRemoteBase(repo: string, base: string): Promise<{ remote: string; branch: string } | undefined> {
	const r = await git(repo, ["remote"]);
	if (r.code !== 0) return undefined;
	const remotes = r.out
		.split("\n")
		.map((s) => s.trim())
		.filter((s) => s && !s.startsWith("-"))
		.sort((a, b) => b.length - a.length);
	for (const remote of remotes) {
		if (!base.startsWith(`${remote}/`)) continue;
		const branch = base.slice(remote.length + 1);
		if (branch && !branch.startsWith("-")) return { remote, branch };
	}
	return undefined;
}

/**
 * Best-effort hardened fetch for a single remote-tracking base ref (e.g. `origin/next`) before
 * creating or updating an owner worktree. Skips local branches, refuses repos whose local
 * `.git/config` defines executable/protocol overrides (Rule 11), and falls back silently to the
 * cached local ref when offline or unavailable.
 */
async function fetchRemoteBase(repo: string, common: string, base: string): Promise<boolean> {
	if (!base || base.startsWith("-") || base.includes("..") || base.includes("@{")) return false;
	const local = await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${base}^{commit}`]);
	if (local.code === 0) return false;
	const target = await parseRemoteBase(repo, base);
	if (!target) return false;
	// Never execute programs or protocol overrides named by a repository's own `.git/config`.
	const badCfg = await git(repo, ["config", "--local", "--includes", "--name-only", "--get-regexp", UNSAFE_FETCH_CONFIG]);
	if (badCfg.code !== 1) return false;
	const urlRes = await git(repo, ["config", "--get", `remote.${target.remote}.url`]);
	const remoteUrl = urlRes.out.trim();
	if (urlRes.code !== 0 || !remoteUrl || remoteUrl.startsWith("-") || remoteUrl.includes("::")) return false;
	const r = await git(
		repo,
		[
			"-c", "core.askPass=",
			"-c", "core.gitProxy=",
			"-c", "protocol.allow=never",
			"-c", "protocol.https.allow=always",
			"-c", "protocol.http.allow=always",
			"-c", "protocol.ssh.allow=always",
			"-c", "protocol.git.allow=always",
			"-c", "protocol.file.allow=always",
			"fetch",
			"--quiet",
			"--no-tags",
			"--no-recurse-submodules",
			"--upload-pack=git-upload-pack",
			"--",
			target.remote,
			`+refs/heads/${target.branch}:refs/remotes/${target.remote}/${target.branch}`,
		],
		{
			write: [common],
			network: true,
			timeoutMs: FETCH_TIMEOUT,
			env: { GIT_ASKPASS: "", GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o ConnectTimeout=5" },
		},
	);
	return r.code === 0;
}

/**
 * Make a worktree of the repository a folder lies in, on a new branch pine/<name> from what is
 * checked out there (or an explicit `base` branch/ref when given; what is not committed stays where
 * it is). Locked, so that git does not remove it while its folder is away, and so that it can be
 * told apart as pine's.
 */
export async function make(o: { folder: string; name: string; kind: Worktree["kind"]; base?: string; owner?: { agent: string; session: string } }): Promise<Worktree & { copied: string[] }> {
	const at = await inspect(o.folder);
	let startCommit = at.head;
	let baseLabel = at.branch ?? at.head;
	if (o.base !== undefined) {
		const wantedBase = validateBaseRef(o.base);
		if (o.kind === "conversation") await fetchRemoteBase(at.top, at.common, wantedBase);
		let resolved = await git(at.top, ["rev-parse", "--verify", "--quiet", `refs/heads/${wantedBase}^{commit}`]);
		if (resolved.code !== 0) resolved = await git(at.top, ["rev-parse", "--verify", "--quiet", `refs/remotes/${wantedBase}^{commit}`]);
		if (resolved.code !== 0) resolved = await git(at.top, ["rev-parse", "--verify", "--quiet", `${wantedBase}^{commit}`]);
		if (resolved.code !== 0 || !resolved.out.trim()) throw new Error(`base branch "${wantedBase}" was not found in this repository`);
		startCommit = resolved.out.trim();
		baseLabel = wantedBase;
	}
	const dir = await parent(at.repo);
	const wanted = worktreeName(o.name);
	let name = wanted;
	for (let n = 2; fs.existsSync(path.join(dir, name)) || (await branchExists(at.top, `pine/${name}`)); n++) name = `${wanted}-${n}`;
	const where = path.join(dir, name);
	const branch = `pine/${name}`;
	const knobs = await neutral(at.top);
	await must(at.top, [...knobs, "worktree", "add", "--quiet", "--lock", "--reason", "pine: a conversation works here", "-b", branch, where, startCommit], { write: [at.common, dir], timeoutMs: LONG });
	const admin = realish((await must(where, ["rev-parse", "--path-format=absolute", "--git-dir"])).trim());
	// Pre-create an empty `config.worktree` inside the worktree admin dir so Linux bwrap always mounts it
	// read-only (`fixed`), preventing an agent from creating it later to inject git hooks/aliases.
	await shell(at.common, 'set -e; [ -e "$1" ] || [ -L "$1" ] || : > "$1"', [path.join(admin, "config.worktree")]);
	const { copied, linked } = await include(at.top, where, at.common, at.repo);
	return {
		repo: at.repo,
		common: at.common,
		admin,
		path: realish(where),
		branch,
		base: baseLabel,
		from: startCommit,
		sub: at.sub,
		made: Date.now(),
		kind: o.kind,
		...(linked.length ? { linked } : {}),
		...(o.owner ? { owner: o.owner } : {}),
		copied,
	};
}

/**
 * The ignored files and directories a repository lists in `.worktreeinclude` (in `.gitignore`
 * patterns, and only entries git ignores, never tracked ones):
 * - Regular files (`.env`, etc.): copied into the new worktree (at most `MAX_INCLUDED` of `MAX_INCLUDED_SIZE`).
 * - Ignored directories (`node_modules/`, etc.): linked into the new worktree (at most `MAX_LINKED`) and
 *   opened read-only in the worktree's sandbox (`gitRights`), so tests and builds work without copying
 *   gigabytes or letting a worktree mutate the main checkout's dependencies.
 * Neither follows symlinks outside the repository.
 */
async function include(from: string, to: string, common: string, repo: string): Promise<{ copied: string[]; linked: string[] }> {
	const list = path.join(from, ".worktreeinclude");
	try {
		if (!fs.lstatSync(list).isFile()) return { copied: [], linked: [] };
	} catch {
		return { copied: [], linked: [] };
	}
	const listed = await git(from, ["ls-files", "-z", "--others", "--ignored", "--directory", `--exclude-from=${list}`], { maxBytes: 500_000 });
	if (listed.code !== 0 || !listed.out) return { copied: [], linked: [] };
	const wanted = listed.out.split("\0").filter(Boolean);
	const rawFiles: string[] = [];
	const rawDirs: string[] = [];
	const parents = new Set<string>();
	for (const entry of wanted) {
		for (let i = entry.indexOf("/"); i >= 0 && i < entry.length - 1; i = entry.indexOf("/", i + 1)) parents.add(entry.slice(0, i + 1));
	}
	for (const entry of wanted) {
		if (!entry.endsWith("/")) rawFiles.push(entry);
		// Only a directory matched as a whole by `.worktreeinclude` (not an ancestor git descended through).
		else if (!parents.has(entry)) rawDirs.push(entry);
	}
	const candidates = [...rawFiles, ...rawDirs];
	if (!candidates.length) return { copied: [], linked: [] };
	const ignored = new Set((await git(from, ["check-ignore", "-z", "--stdin"], { stdin: candidates.join("\0") })).out.split("\0").filter(Boolean));
	const safeRel = (p: string) => {
		const segs = p.split("/");
		return !segs.includes(".git") && !segs.includes("..") && !p.startsWith(".pine/");
	};
	const files = rawFiles
		.filter((f) => ignored.has(f) && safeRel(f))
		.filter((f) => {
			try {
				const s = fs.lstatSync(path.join(from, f));
				return !s.isSymbolicLink() && s.isFile() && s.size <= MAX_INCLUDED_SIZE;
			} catch {
				return false;
			}
		})
		.slice(0, MAX_INCLUDED);
	let copied: string[] = [];
	if (files.length) {
		const r = await shell(to, 'set -e; s=$1; d=$2; shift 2; for f; do mkdir -p "$d/$(dirname "$f")"; cp -P "$s/$f" "$d/$f"; done', [from, to, ...files]);
		if (r.code === 0) copied = files;
	}
	const realRepo = realish(repo);
	const links: Array<{ src: string; rel: string; repoRel: string }> = [];
	for (const entry of rawDirs) {
		if (links.length >= MAX_LINKED) break;
		const rel = entry.slice(0, -1);
		if (!(ignored.has(entry) || ignored.has(rel)) || !safeRel(rel)) continue;
		const pick = (base: string): string | undefined => {
			try {
				const full = path.join(base, rel);
				const s = fs.lstatSync(full);
				if (s.isSymbolicLink() || !s.isDirectory()) return undefined;
				const resolved = realish(full);
				return isInside(realRepo, resolved) ? resolved : undefined;
			} catch {
				return undefined;
			}
		};
		const src = pick(from) ?? (from !== repo ? pick(repo) : undefined);
		if (!src) continue;
		links.push({ src, rel, repoRel: path.relative(realRepo, src) });
	}
	const linked: string[] = [];
	if (links.length) {
		const args = links.flatMap((l) => [l.src, l.rel]);
		const r = await shell(to, 'set -e; t=$1; shift; while [ $# -ge 2 ]; do src=$1; rel=$2; shift 2; if [ ! -e "$t/$rel" ] && [ ! -L "$t/$rel" ]; then mkdir -p "$t/$(dirname "$rel")"; ln -s "$src" "$t/$rel"; fi; done', [to, ...args]);
		if (r.code === 0) {
			const rels = links.map((l) => l.rel);
			// A `.gitignore` pattern with a trailing slash (`node_modules/`) matches directories, not symlinks.
			// Exclude any linked path git would otherwise show as an untracked symlink in the worktree.
			const alreadyIgnored = new Set((await git(to, ["check-ignore", "-z", "--stdin"], { stdin: rels.join("\0") })).out.split("\0").filter(Boolean));
			const needExclude = rels.filter((rel) => !alreadyIgnored.has(rel));
			if (needExclude.length) {
				await shell(
					common,
					'set -e; ex="$1/info/exclude"; shift; mkdir -p "$(dirname "$ex")"; touch "$ex"; for p; do grep -qxF "/$p" "$ex" || { [ ! -s "$ex" ] || [ "$(tail -c 1 "$ex" | wc -l)" -gt 0 ] || printf "\\n" >> "$ex"; printf "/%s\\n" "$p" >> "$ex"; }; done',
					[common, ...needExclude],
				);
			}
			for (const l of links) if (!linked.includes(l.repoRel)) linked.push(l.repoRel);
		}
	}
	return { copied, linked };
}

export interface Status {
	/** The worktree's folder is gone. */
	gone?: boolean;
	/** Files changed and not committed. */
	dirty: number;
	/** Commits of its branch that the base lacks. */
	ahead: number;
	/** Commits of the base that its branch lacks. */
	behind: number;
	/** Whether everything of the branch is in the base. */
	merged: boolean;
	/**
	 * Every commit of the branch is in the base by content under another sha: what a squash or a
	 * rebase merge made outside pine (GitHub's "Squash and merge") leaves behind. `ahead` is 0 then,
	 * because nothing of the branch is missing from the base.
	 */
	upstreamed?: boolean;
	/** The base is a branch (and not a commit), so the worktree can be merged into it. */
	mergeable: boolean;
	head?: string;
}

/**
 * Refs that stand for a worktree's base: the local branch, what it tracks, and origin's copy of
 * it. A base branch that was never pulled is behind the remote, and a merge that landed there is
 * only visible on the remote ref (`worktreeDiffStat` measures from the same three).
 */
function baseRefs(base: string): string[] {
	if (!base || base.startsWith("-") || base.includes("..") || base.includes("@{")) return [];
	return [`refs/heads/${base}`, `${base}@{upstream}`, `refs/remotes/origin/${base}`, `refs/remotes/${base}`];
}

type Upstream = false | "ancestor" | "content";

// Answers of alreadyUpstream, by the two commits they were worked out from. Both are immutable, so
// an answer never goes stale; the sidebar asks for a worktree's status again every few seconds.
const upstreamedAnswers = new Map<string, Upstream>();
const UPSTREAMED_KEPT = 500;
/** Compare bounded histories only. Longer branches keep their actual ahead count. */
const UPSTREAMED_MAX = 200;
const MAX_GIT_BYTES = 8_000_000;

// Neither git cherry nor patch-id is proof for deletion: both can discard significant whitespace.
// Raw tree diffs give both modes and full object IDs (including binary blobs) and NUL-delimited
// paths. Latin-1 keeps every byte distinct, even for names that aren't valid UTF-8.
const RAW_CHANGES = ["-r", "--raw", "-z", "--no-abbrev", "--no-renames", "--ignore-submodules=none", "--no-ext-diff", "--no-textconv"];
const HISTORY = { maxBytes: MAX_GIT_BYTES, timeoutMs: LONG };

/** Exact changes, newest first. Don't compare a partial series or skip a merge's resolution. */
async function changesSince(repo: string, from: string, to: string): Promise<string[]> {
	const r = await git(repo, [
		"--no-replace-objects", "log", "--first-parent", "--diff-merges=first-parent", "--no-show-signature", "--no-notes",
		"--format=tformat:%x00%P", `--max-count=${UPSTREAMED_MAX + 1}`, ...RAW_CHANGES, `${from}..${to}`, "--",
	], HISTORY);
	if (r.code !== 0 || r.raw[0] !== 0 || r.raw.at(-1) !== 0) return [];
	// Each commit starts with an extra NUL and its parents. Raw diff fields are never empty.
	const commits = r.raw.toString("latin1", 1, r.raw.length - 1).split("\0\0");
	if (commits.length > UPSTREAMED_MAX || !commits.at(-1)?.startsWith(from)) return [];
	return commits.map((c) => {
		const end = c.indexOf("\0");
		return end >= 0 && c.startsWith("\n:", end + 1) ? c.slice(end + 2) : "";
	});
}

/**
 * Whether the work of the branch is already in one of the base's refs, either directly as an
 * ancestor (e.g. a remote merge commit or a manual reset to `origin/<base>` while the local base
 * lags behind) or by content under other shas, which is what a squash or a rebase merge made
 * outside pine leaves behind: GitHub's "Squash and merge" commits the whole branch as one new
 * commit, "Rebase and merge" copies every commit. Not one sha of the branch is then in the base,
 * so without this the worktree reads as commits ahead with every line of its landed work counted
 * as unmerged.
 *
 * Returns `"ancestor"` when `tip` is reachable from a base ref by sha, `"content"` when its
 * changes landed under other shas (as one squash or a series of exact copies), and `false` otherwise.
 * Distinguishing the two lets `wasMerged` apply the first-parent spine check to remote ancestors
 * instead of treating a reset to `origin/<base>` as merged.
 *
 * A merge somebody made by hand that changed the work on the way (a conflict settled differently,
 * a part dropped) has other content and is not found here; that worktree keeps reading as ahead.
 */
async function alreadyUpstream(w: Worktree, tip: string, ahead: number): Promise<Upstream> {
	const checkContent = ahead <= UPSTREAMED_MAX;
	for (const ref of baseRefs(w.base)) {
		const at = await git(w.repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
		if (at.code !== 0) continue;
		const sha = at.out.trim();
		if (!/^[0-9a-f]{40,}$/i.test(sha)) continue;
		const key = `${tip} ${sha}`;
		const known = upstreamedAnswers.get(key);
		if (known !== undefined) {
			if (known) return known;
			continue;
		}
		const anc = sha === tip || (await git(w.repo, ["--no-replace-objects", "merge-base", "--is-ancestor", tip, sha])).code === 0;
		if (anc) {
			if (upstreamedAnswers.size >= UPSTREAMED_KEPT) upstreamedAnswers.clear();
			upstreamedAnswers.set(key, "ancestor");
			return "ancestor";
		}
		if (!checkContent) continue;
		const landed: Upstream = (await landedByContent(w.repo, sha, tip)) ? "content" : false;
		if (upstreamedAnswers.size >= UPSTREAMED_KEPT) upstreamedAnswers.clear();
		upstreamedAnswers.set(key, landed);
		if (landed) return landed;
	}
	return false;
}

/** Whether everything `tip` carries over its merge-base with `base` is in `base` by content under other shas. */
async function landedByContent(repo: string, base: string, tip: string): Promise<boolean> {
	const fork = await git(repo, ["--no-replace-objects", "merge-base", "--all", base, tip]);
	const from = fork.out.trim();
	if (fork.code !== 0 || !/^[0-9a-f]{40,64}$/.test(from) || from === base) return false;
	const theirs = await changesSince(repo, from, base);
	if (!theirs.length) return false;

	// A squash is one commit with exactly the net changes of the branch.
	const whole = await git(repo, ["--no-replace-objects", "diff-tree", ...RAW_CHANGES, from, tip, "--"], HISTORY);
	if (whole.code !== 0 || whole.raw.at(-1) !== 0) return false;
	if (theirs.includes(whole.raw.toString("latin1", 0, whole.raw.length - 1))) return true;

	// A rebase copies the commits in order. Never match a partial, reordered or repeated set.
	if (theirs.length < 2) return false;
	const ours = await changesSince(repo, from, tip);
	return ours.length > 1 && !ours.includes("") && theirs.some((_, i) => ours.every((change, j) => change === theirs[i + j]));
}

/** The commit a worktree's base stands at now. */
async function baseCommit(w: Worktree): Promise<{ commit?: string; branch: boolean }> {
	const ref = await git(w.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${w.base}^{commit}`]);
	if (ref.code === 0) return { commit: ref.out.trim(), branch: true };
	const remote = await git(w.repo, ["rev-parse", "--verify", "--quiet", `refs/remotes/${w.base}^{commit}`]);
	if (remote.code === 0) return { commit: remote.out.trim(), branch: false };
	const c = await git(w.repo, ["rev-parse", "--verify", "--quiet", `${w.base}^{commit}`]);
	return { commit: c.code === 0 ? c.out.trim() : undefined, branch: false };
}

/** Cleanup relies on `merged`: a missing comparison isn't evidence, nor is a different checkout's history. */
export function summarizeWorktree(w: Pick<Worktree, "branch" | "squashed">, state: { tip?: string; checkout?: string; ahead?: number; behind?: number; upstream?: Upstream; mergeable: boolean }): Status {
	const { tip, checkout, ahead, behind, upstream, mergeable } = state;
	const current = checkout === undefined ? undefined : checkoutStatus(checkout);
	const sameHead = !current || (current.head === w.branch && current.oid === tip);
	const landed = Boolean(tip && (tip === w.squashed || upstream));
	const merged = Boolean(tip && sameHead && (ahead === 0 || landed));
	return { gone: !current || undefined, dirty: current?.brief.dirty ?? 0, ahead: landed ? 0 : ahead ?? 0, behind: behind ?? 0, merged, ...(upstream === "content" ? { upstreamed: true } : {}), mergeable, head: tip };
}

async function checkout(w: Worktree): Promise<string> {
	return must(w.path, ["--no-replace-objects", ...(await neutral(w.path)), "status", "--porcelain=v2", "--branch", "--no-ahead-behind", "-z", "--untracked-files=all", "--ignore-submodules=none"]);
}

export async function status(w: Worktree): Promise<Status> {
	const head = await git(w.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${w.branch}^{commit}`]);
	const tip = head.code === 0 ? head.out.trim() : undefined;
	const base = await baseCommit(w);
	let ahead: number | undefined;
	let behind: number | undefined;
	if (tip && base.commit) {
		const counts = await must(w.repo, ["--no-replace-objects", "rev-list", "--left-right", "--count", `${base.commit}...${tip}`]);
		const m = /^(\d+)\s+(\d+)$/.exec(counts.trim());
		if (m) [behind, ahead] = [Number(m[1]), Number(m[2])];
	}
	const upstream = tip && tip !== w.squashed && ahead ? await alreadyUpstream(w, tip, ahead) : false;
	// Check the checkout last. Looking for a squash upstream can take a while.
	const current = fs.existsSync(w.path) ? await checkout(w) : undefined;
	return summarizeWorktree(w, { tip, checkout: current, ahead, behind, upstream, mergeable: base.branch });
}

/**
 * Whether a worktree's own commits were actually merged into its base (for the sidebar `merged`
 * badge), as opposed to merely having `ahead === 0` because the worktree was untouched or was
 * manually fast-forwarded/reset along `base` (e.g. `git reset --hard origin/next`).
 */
export async function wasMerged(w: Worktree, s: Status): Promise<boolean> {
	if (!s.merged || !s.head || s.head === w.from) return false;
	if (s.head === w.mergedCommit || s.head === w.squashed) return true;
	// Its commits are in the base by content, so they were merged, whoever did it and however.
	if (s.upstreamed) return true;
	// s.head is an ancestor of a base ref (local or remote). It lies on that ref's first-parent
	// spine iff the last commit walked by `rev-list --first-parent head..ref` has `head` as its
	// first parent. A side branch merged via a merge commit sits off that spine; a manual reset or
	// fast-forward onto base / origin/base sits directly on it (or at the tip itself).
	const shas: string[] = [];
	const seen = new Set<string>();
	const add = (sha: string) => {
		if (/^[0-9a-f]{40,}$/i.test(sha) && !seen.has(sha)) {
			seen.add(sha);
			shas.push(sha);
		}
	};
	for (const ref of baseRefs(w.base)) {
		const at = await git(w.repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
		if (at.code === 0) add(at.out.trim());
	}
	if (!shas.length) {
		const base = (await baseCommit(w)).commit;
		if (base) add(base);
	}
	for (const sha of shas) {
		if (sha === s.head) continue;
		const anc = await git(w.repo, ["merge-base", "--is-ancestor", s.head, sha]);
		if (anc.code !== 0) continue;
		const r = await git(w.repo, ["rev-list", "--first-parent", "--parents", `${s.head}..${sha}`]);
		if (r.code !== 0) continue;
		const lines = r.out.trimEnd().split("\n");
		const last = lines[lines.length - 1];
		if (last && last.split(" ")[1] !== s.head) return true;
	}
	return false;
}

/** Where a branch is checked out, if anywhere: the main checkout or one of the worktrees. */
async function checkedOut(repo: string, branch: string): Promise<string | undefined> {
	const list = await must(repo, ["worktree", "list", "--porcelain", "-z"]);
	let at: string | undefined;
	for (const field of list.split("\0")) {
		if (field.startsWith("worktree ")) at = field.slice(9);
		else if (field === `branch refs/heads/${branch}` && at && fs.existsSync(at)) return realish(at);
	}
	return undefined;
}

export interface Merged {
	/** "ff": the base moved forward to the branch; "merge": a merge commit; "squash": one commit with all of it. */
	how: "ff" | "merge" | "squash";
	commit: string;
	commits: number;
	/** Where the base is checked out, whose files were brought up to date; undefined when it is not checked out anywhere. */
	updated?: string;
}

/** What could not be merged without a person: the files both sides changed. Nothing was touched. */
export class Conflict extends Error {
	readonly files: string[];
	constructor(files: string[], message: string) {
		super(message);
		this.files = files;
	}
}

/**
 * Bring a worktree's branch into its base. The merge is worked out by git without a working tree
 * (`merge-tree --write-tree`), so a conflict changes nothing anywhere. Then the base moves to the
 * result: where it is checked out, as a fast-forward there, which git refuses when local changes
 * would be overwritten; elsewhere, its ref alone, and only if it still is where it was.
 */
export async function merge(w: Worktree, how: "merge" | "squash", message?: string): Promise<Merged> {
	const s = await status(w);
	if (!s.mergeable) throw new Error(`${w.branch} was made from a commit (${w.base.slice(0, 12)}), not from a branch, so there is nothing to merge it into here. Merge it with git yourself`);
	if (s.dirty) throw new Error(`${s.dirty} file${s.dirty === 1 ? "" : "s"} in the worktree ${s.dirty === 1 ? "is" : "are"} changed and not committed. Ask the agent to commit what it wants to keep, then merge`);
	if (!s.ahead || !s.head) throw new Error(`there is nothing to merge: ${w.base} has everything of ${w.branch} already`);
	const tip = s.head;
	const old = (await baseCommit(w)).commit!;
	const ff = how === "merge" && (await git(w.repo, ["merge-base", "--is-ancestor", old, tip])).code === 0;
	let commit = tip;
	if (!ff) {
		const knobs = await neutral(w.repo);
		const mt = await git(w.repo, [...knobs, "merge-tree", "--write-tree", "--name-only", "--no-messages", old, tip], { write: [path.join(w.common, "objects")], timeoutMs: LONG });
		const lines = mt.out.split("\n").map((l) => l.trim());
		if (mt.code === 1) {
			const files = [...new Set(lines.slice(1).filter(Boolean))];
			throw new Conflict(files, `${w.branch} and ${w.base} both changed ${files.length === 1 ? files[0] : `${files.length} files (${files.slice(0, 5).join(", ")}${files.length > 5 ? ", ..." : ""})`}. Nothing was changed. Update the worktree from ${w.base} and have the agent settle the conflict there, then merge`);
		}
		if (mt.code !== 0 || !/^[0-9a-f]{40,64}$/.test(lines[0] ?? "")) throw new Error(/merge-tree|write-tree|unknown option/i.test(mt.err) ? `merging needs git 2.38 or newer (${said(mt.err).split("\n")[0]})` : said(mt.err) || "git could not work out the merge");
		const text = message?.trim() || (how === "squash" ? `${w.branch}: ${s.ahead} commit${s.ahead === 1 ? "" : "s"} squashed` : `Merge branch '${w.branch}' into ${w.base}`);
		commit = (await must(w.repo, ["commit-tree", "--no-gpg-sign", "-p", old, ...(how === "merge" ? ["-p", tip] : []), "-m", text, lines[0]], { write: [path.join(w.common, "objects")], env: await author(w.repo) })).trim();
	}
	const at = await checkedOut(w.repo, w.base);
	if (at) {
		// The files of the checkout move with it. git refuses what would overwrite a change there, and says which.
		const knobs = await neutral(at);
		const r = await git(at, [...knobs, "merge", "--ff-only", "--no-edit", "--quiet", commit], { write: [at, w.common], timeoutMs: LONG });
		if (r.code !== 0) throw new Error(`${w.base} is checked out in ${at}, and git did not move it there:\n${said(r.err)}\nNothing was changed. Commit or put aside the changes there, then merge again`);
	} else await must(w.repo, ["update-ref", "-m", `pine: ${how} ${w.branch}`, `refs/heads/${w.base}`, commit, old], { write: [w.common] });
	return { how: ff ? "ff" : how, commit, commits: s.ahead, updated: at };
}

/**
 * Bring what the base got since into the worktree's branch, in the worktree: the way to settle a
 * conflict, which is then the agent's to resolve. When git cannot merge it, nothing stays changed.
 */
export async function update(w: Worktree): Promise<{ merged: number } | { conflicts: string[] }> {
	await fetchRemoteBase(w.repo, w.common, w.base);
	const s = await status(w);
	if (s.gone) throw new Error(`the worktree's folder ${w.path} is gone`);
	if (s.dirty) throw new Error(`${s.dirty} file${s.dirty === 1 ? "" : "s"} in the worktree ${s.dirty === 1 ? "is" : "are"} changed and not committed. Ask the agent to commit first`);
	if (!s.behind) return { merged: 0 };
	const base = (await baseCommit(w)).commit!;
	const knobs = await neutral(w.path);
	const r = await git(w.path, [...knobs, "merge", "--no-edit", "--no-gpg-sign", "--quiet", "-m", `Merge ${w.base} into ${w.branch}`, base], { write: [w.path, w.common], env: await author(w.path), timeoutMs: LONG });
	if (r.code === 0) return { merged: s.behind };
	const files = (await git(w.path, [...knobs, "diff", "--name-only", "--diff-filter=U"])).out.split("\n").filter(Boolean);
	await git(w.path, [...knobs, "merge", "--abort"], { write: [w.path, w.common] });
	if (!files.length) throw new Error(said(r.err) || "git could not merge");
	return { conflicts: files };
}

/** A missing checkout can still have an unmerged branch. Only a verified merge lets cleanup drop it. */
export async function removeClean(w: Worktree, s: Status): Promise<boolean> {
	if (s.dirty || (!s.gone && !s.merged)) return false;
	// Removing a locked checkout takes --force twice. Recheck both refs and the checkout
	// before doing that: the base can move back even if the worktree itself hasn't changed.
	if (!s.gone) await checkIndex(w);
	const now = await status(w);
	if (now.dirty || now.head !== s.head || now.gone !== s.gone || now.merged !== s.merged) return false;
	await removeCheckout(w, !now.merged, now);
	return true;
}

/** An explicit discard takes the folder, whatever is in it, and its branch unless that is to stay. */
export async function remove(w: Worktree, o: { keepBranch?: boolean } = {}): Promise<void> {
	await removeCheckout(w, Boolean(o.keepBranch));
}

// A clean status can hide edits to assume-unchanged or skip-worktree paths. A normal cached
// entry is H; -v also flags unmerged entries and lowercases assume-unchanged entries.
async function checkIndex(w: Worktree): Promise<void> {
	const files = await must(w.path, ["ls-files", "-v", "-z"], { maxBytes: MAX_GIT_BYTES });
	if (files.split("\0").some((f) => f && !f.startsWith("H "))) throw new Error(`resolve conflicts and clear any assume-unchanged or skip-worktree flags in ${w.path} before cleanup`);
}

async function removeCheckout(w: Worktree, keepBranch: boolean, checked?: Pick<Status, "head" | "gone">): Promise<void> {
	// Git can remove the registration even when the checkout is gone. A global prune skips
	// locked worktrees like ours and can remove unrelated registrations instead.
	const present = fs.existsSync(w.path);
	if (checked && present === Boolean(checked.gone)) throw new Error(`the worktree ${w.path} changed during cleanup. Check it before trying again`);
	if (present || fs.existsSync(w.admin)) {
		// A locked registration can be the only record of a detached HEAD or a staged file.
		if (checked && !present) {
			const dir = `--git-dir=${w.admin}`;
			const sym = await git(w.repo, [dir, "symbolic-ref", "--quiet", "HEAD"]);
			const onBranch = sym.code === 0 && sym.out.trim() === `refs/heads/${w.branch}`;
			if (!onBranch || (await git(w.repo, [dir, "--no-replace-objects", "diff-index", "--cached", "--quiet", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", "HEAD", "--"])).code !== 0) {
				throw new Error(`the missing worktree ${w.path} may still have a detached commit or staged changes. Restore it before trying again`);
			}
		}
		const write = present ? [w.common, path.dirname(w.path)] : [w.common];
		const r = await git(w.repo, [...(await neutral(w.repo)), "worktree", "remove", "--force", "--force", w.path], { write, timeoutMs: LONG });
		if (r.code !== 0 && (fs.existsSync(w.path) || fs.existsSync(w.admin))) throw new Error(`the worktree ${w.path} could not be removed: ${said(r.err)}`);
	}
	if (keepBranch) return;
	if (checked) {
		const tip = (await must(w.repo, ["rev-parse", "--verify", `refs/heads/${w.branch}^{commit}`])).trim();
		if (tip !== checked.head) throw new Error(`${w.branch} moved during cleanup. The branch was kept`);
	} else if (!(await branchExists(w.repo, w.branch))) return;
	await must(w.repo, ["branch", "-D", w.branch], { write: [w.common] });
}

export interface TaskState {
	gone?: boolean;
	head?: string;
	/** Checked-out branch inside the worktree, or undefined when HEAD is detached. */
	headBranch?: string;
	/** Whether HEAD moved from `w.from` or switched off `w.branch`. */
	moved: boolean;
	/** Commits on HEAD since `w.from`. */
	commits: number;
	/** Files changed across commits since `w.from`. */
	committedFiles: string[];
	/** Modified, staged or untracked files currently in the working tree. */
	dirtyFiles: string[];
}

/**
 * Inspect an open task worktree without changing or committing anything: where HEAD stands,
 * what is committed since it was made, and which files are uncommitted.
 */
export async function taskState(w: Worktree): Promise<TaskState> {
	if (!fs.existsSync(w.path)) return { gone: true, moved: false, commits: 0, committedFiles: [], dirtyFiles: [] };
	const knobs = await neutral(w.path);
	const headRes = await git(w.path, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
	const head = headRes.code === 0 ? headRes.out.trim() : "";
	const sym = await git(w.path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	const headBranch = sym.code === 0 && sym.out.trim() ? sym.out.trim() : undefined;
	const s = await must(w.path, [...knobs, "status", "--porcelain=v1", "-z", "--untracked-files=all"]);
	const dirtyFiles = porcelainEntries(s).map((e) => e.file);
	const moved = head !== w.from || headBranch !== w.branch;
	const commits = head && head !== w.from ? Number((await git(w.repo, ["rev-list", "--count", `${w.from}..${head}`])).out.trim()) || 0 : 0;
	const committedFiles = commits ? (await git(w.repo, ["diff", "--name-only", "-z", w.from, head])).out.split("\0").filter(Boolean) : [];
	return { head: head || undefined, headBranch, moved, commits, committedFiles, dirtyFiles };
}

/**
 * Fold a worktree away: what it left uncommitted is committed on its branch (never auto-staging
 * untracked symlinks), the folder goes, and the branch stays if it holds anything. Used when
 * folding an abandoned worktree or cleaning up a legacy task worktree left behind by a stopped pine.
 */
export async function finish(w: Worktree, label: string): Promise<{ branch?: string; commits: number; files: string[] }> {
	const gone = !fs.existsSync(w.path);
	if (!gone) {
		const sym = await git(w.path, ["symbolic-ref", "--quiet", "HEAD"]);
		// Exit 1 is a detached HEAD. Never auto-commit changes on a different branch.
		if (sym.code !== 1 && (sym.code !== 0 || sym.out.trim() !== `refs/heads/${w.branch}`)) throw new Error(`switch back to ${w.branch} before folding this worktree`);
		await checkIndex(w);
		const knobs = ["--no-replace-objects", ...(await neutral(w.path))];
		// Show renames as delete + add so we also see a re-created source, even if ignored.
		const s = await must(w.path, [...knobs, "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all", "--ignore-submodules=none"]);
		if (s.includes("\ufffd")) throw new Error(`check the filenames in ${w.path} before folding. A name may not be valid UTF-8`);
		const tracked: string[] = [];
		const untracked: string[] = [];
		for (const { xy, file } of porcelainEntries(s)) {
			const at = path.join(w.path, file);
			if (xy === "??") {
				const entry = fs.lstatSync(at);
				if (entry.isSymbolicLink()) continue;
				if (!entry.isFile()) throw new Error(`check ${at} before folding. It isn't a regular file`);
				untracked.push(file);
			} else if (xy[0] === " ") tracked.push(file);
			else if (xy[1] !== " " || (xy[0] === "D" && fs.lstatSync(at, { throwIfNoEntry: false }))) {
				throw new Error(`the staged and working copies of ${file} differ. Commit the version you want to keep before folding`);
			}
		}
		// Never refresh the whole index: git add -u could overwrite a staged version.
		const add = async (files: string[], ...args: string[]) => {
			if (!files.length) return;
			await must(w.path, [...knobs, "--literal-pathspecs", "add", ...args, "--pathspec-from-file=-", "--pathspec-file-nul"], { write: [w.path, w.common], stdin: files.join("\0"), timeoutMs: LONG });
		};
		await add(tracked, "-u");
		await add(untracked);
		const staged = await git(w.path, [...knobs, "diff", "--cached", "--quiet", "--no-ext-diff", "--no-textconv", "--ignore-submodules=none"]);
		if (staged.code !== 0 && staged.code !== 1) throw new Error(said(staged.err) || `git diff ended with ${staged.code}`);
		if (staged.code === 1) {
			await must(w.path, [...knobs, "commit", "--quiet", "--no-verify", "--no-gpg-sign", "-m", `pine: what a sub-task did\n\n${label}`], { write: [w.path, w.common], env: await author(w.path), timeoutMs: LONG });
		}
		// If HEAD was detached (e.g. a PR checkout), record it on the worktree's branch so folding loses nothing.
		const head = (await must(w.path, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
		const ref = `refs/heads/${w.branch}`;
		const branch = (await must(w.repo, ["rev-parse", "--verify", `${ref}^{commit}`])).trim();
		if (head !== branch) {
			if ((await git(w.repo, ["--no-replace-objects", "merge-base", "--is-ancestor", branch, head])).code !== 0) throw new Error(`merge the detached commits into ${w.branch} before folding this worktree`);
			await must(w.repo, ["update-ref", "-m", "pine: fold detached worktree", ref, head, branch], { write: [w.common] });
		}
	}
	const tip = (await must(w.repo, ["rev-parse", "--verify", `refs/heads/${w.branch}^{commit}`])).trim();
	const count = (await must(w.repo, ["--no-replace-objects", "rev-list", "--count", `${w.from}..${tip}`])).trim();
	if (!/^\d+$/.test(count)) throw new Error("git didn't report a commit count");
	const commits = Number(count);
	const files = commits ? (await git(w.repo, ["diff", "--name-only", "-z", w.from, tip])).out.split("\0").filter(Boolean) : [];
	// Zero commits since the fork doesn't prove a merge if the base moved or disappeared.
	const keepBranch = commits > 0 || !(await status(w)).merged;
	if (!gone) {
		// Only untracked symlinks may still be open. Check even after a successful commit.
		const out = await checkout(w);
		const { head, oid } = checkoutStatus(out);
		const clean = out.split("\0").every((e) => !e || e.startsWith("# ") || (e.startsWith("? ") && fs.lstatSync(path.join(w.path, e.slice(2))).isSymbolicLink()));
		if (oid !== tip || (head !== w.branch && head !== "(detached)") || !clean) throw new Error(`the worktree ${w.path} changed during cleanup. Check it before trying again`);
	}
	await removeCheckout(w, keepBranch, { gone, head: tip });
	return { branch: keepBranch ? w.branch : undefined, commits, files };
}

/** pine's worktrees that git knows of in a repository: where they are and on which branch. */
export async function listed(repo: string): Promise<Array<{ path: string; branch?: string; locked: boolean }>> {
	const out: Array<{ path: string; branch?: string; locked: boolean }> = [];
	const list = await git(repo, ["worktree", "list", "--porcelain", "-z"]);
	let cur: { path: string; branch?: string; locked: boolean } | undefined;
	for (const field of [...list.out.split("\0"), ""]) {
		if (field.startsWith("worktree ")) cur = { path: field.slice(9), locked: false };
		else if (field.startsWith("branch refs/heads/") && cur) cur.branch = field.slice(18);
		else if (field.startsWith("locked") && cur) cur.locked = true;
		else if (field === "" && cur) {
			if (isInside(path.join(realish(repo), WORKTREES), realish(cur.path)) && cur.path !== realish(repo)) out.push(cur);
			cur = undefined;
		}
	}
	return out;
}

/**
 * A worktree git lists that pine has no note of (one from before pine noted them, or one whose
 * note was lost), described as a worktree of pine's again. What it was made from is not known any
 * more, so it counts as made from what the main checkout has checked out now: "merged" then means
 * that everything on its branch is in there, which is what makes it safe to remove.
 */
export async function adopt(repo: string, l: { path: string; branch?: string }): Promise<Worktree | undefined> {
	if (!l.branch?.startsWith("pine/") || !fs.existsSync(l.path)) return undefined;
	const main = await inspect(repo);
	const at = await inspect(l.path);
	if (at.repo !== main.repo) return undefined;
	const admin = realish((await must(l.path, ["rev-parse", "--path-format=absolute", "--git-dir"])).trim());
	const base = main.branch ?? main.head;
	const from = (await git(repo, ["merge-base", main.head, at.head])).out.trim() || at.head;
	return { repo: main.repo, common: main.common, admin, path: realish(l.path), branch: l.branch, base, from, sub: "", made: Date.now(), kind: "conversation" };
}

/**
 * Adopt any linked git worktree at `dir` (a checkout whose `.git` is a file pointing into a main
 * repository's `.git/worktrees/`), regardless of branch prefix, so a conversation can bind to a
 * worktree created outside pine. Returns `undefined` for main checkouts, non-git folders, or
 * detached HEAD worktrees.
 */
export async function adoptPath(dir: string): Promise<Worktree | undefined> {
	const resolved = realish(dir);
	if (!fs.existsSync(resolved)) return undefined;
	let top = resolved;
	try {
		if (!fs.statSync(resolved).isDirectory()) top = path.dirname(resolved);
	} catch {
		return undefined;
	}
	let linkedTop: string | undefined;
	let cur = top;
	while (true) {
		const dotGit = path.join(cur, ".git");
		try {
			const st = fs.lstatSync(dotGit);
			if (st.isFile()) {
				linkedTop = cur;
				break;
			}
			if (st.isDirectory()) return undefined;
		} catch {}
		const up = path.dirname(cur);
		if (up === cur) return undefined;
		cur = up;
	}
	const at = await inspect(linkedTop).catch(() => undefined);
	if (!at || at.top === at.repo || !at.branch) return undefined;
	const main = await inspect(at.repo).catch(() => undefined);
	if (!main) return undefined;
	const admin = realish((await must(at.top, ["rev-parse", "--path-format=absolute", "--git-dir"])).trim());
	const base = main.branch ?? main.head;
	const from = (await git(at.repo, ["merge-base", main.head, at.head])).out.trim() || at.head;
	const sub = path.relative(at.top, top);
	return { repo: main.repo, common: main.common, admin, path: at.top, branch: at.branch, base, from, sub, made: Date.now(), kind: "conversation" };
}

/**
 * Delete the branches sub-agents left (pine/<name>-sub, -sub-2, ...) that are checked out nowhere
 * and whose every commit is in what the repository has checked out: the conversation that started
 * them has merged them, and was told to delete them. Returns their names.
 */
export async function sweepBranches(repo: string): Promise<string[]> {
	const at = await inspect(repo);
	if (!at.branch) return []; // A detached HEAD may be the only other reference to the work.
	const merged = (await must(repo, ["--no-replace-objects", "for-each-ref", "--format=%(refname:short)", "--merged", at.head, "refs/heads/pine/"])).split("\n").map((b) => b.trim()).filter((b) => /^pine\/.+-sub(-\d+)?$/.test(b));
	if (!merged.length) return [];
	const out: string[] = [];
	const list = new Set((await must(repo, ["worktree", "list", "--porcelain", "-z"])).split("\0"));
	for (const branch of merged) {
		if (list.has(`branch refs/heads/${branch}`)) continue;
		if ((await git(repo, ["--no-replace-objects", "branch", "-d", branch], { write: [at.common] })).code === 0) out.push(branch);
	}
	return out;
}

/**
 * What a run in a worktree may touch: all of the worktree, and of the repository's shared git
 * folder read all of it, write the objects, its own part, and the branches under pine/. Never the configuration or the hooks,
 * never another branch, never another worktree's part; and never the files that say where the
 * worktree's git folder is (`fixed`), which would let the next git command of the owner's there
 * read a configuration of the agent's.
 */
export function gitRights(w: Worktree): { read: string[]; write: string[]; fixed: string[] } {
	const realRepo = realish(w.repo);
	const linked = (w.linked ?? []).map((rel) => path.join(w.repo, rel)).filter((p) => isInside(realRepo, realish(p)));
	return {
		// The whole worktree is the run's, also where its folder is a part of it (git works from the top).
		// Any ignored directories linked from `.worktreeinclude` are readable only, never writable.
		read: [w.common, w.path, ...linked],
		write: [w.path, path.join(w.common, "objects"), w.admin, path.join(w.common, "refs", "heads", "pine"), path.join(w.common, "logs", "refs", "heads", "pine")],
		fixed: [path.join(w.path, ".git"), ...["commondir", "gitdir", "config.worktree", "locked"].map((f) => path.join(w.admin, f))],
	};
}
