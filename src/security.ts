import { installedSources } from "./extensions.ts";
import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type AgentConfig, agentDesignsDir, agentSkillsDir, conversationsDir, globalSkillsDir, type Level, mainAgentId, PINE_ROOT, type PineConfig, sharedFiles, unsandboxed, WORKSPACE_FILES } from "./config.ts";
import type { DenialTools } from "./access.ts";
import { globMatch, type PersistOffer } from "./permissions.ts";
import { bwrapArgs, Guard, helperArgs, jailed, type Protected, protectedNow, SESSIONS } from "./sandbox-linux.ts";
import type { Bus } from "./store.ts";
import { type Logger, truncate } from "./util.ts";

/** realpath of the deepest existing ancestor, plus the part that does not exist yet. Defeats symlink escapes. */
export function realish(p: string): string {
	let cur = path.resolve(p);
	const rest: string[] = [];
	for (;;) {
		try {
			// The system's own resolution everywhere: it reports the case of the file on disk, where the
			// JavaScript one hands back the case it was given, in a file system that ignores case (APFS by
			// default) and would let a re-cased path past a check that compares text. On Windows it also
			// turns a short name like RUNNER~1 into the long one.
			return path.join(fs.realpathSync.native(cur), ...rest.reverse());
		} catch {
			const parent = path.dirname(cur);
			if (parent === cur) return path.resolve(p);
			rest.push(path.basename(cur));
			cur = parent;
		}
	}
}

export const isInside = (root: string, p: string) => {
	// macOS (APFS default) and Windows ignore case by default; Windows also normalizes separators.
	if (process.platform === "win32" || process.platform === "darwin") {
		const [r, q] = [path.resolve(root).toLowerCase(), path.resolve(p).toLowerCase()];
		return q === r || q.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
	}
	return p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
};

/** Files that steer an agent or the daemon. A run that has seen outside content must not change them. */
export const INSTRUCTION_FILES = ["AGENTS.md", "AGENTS.override.md", "CLAUDE.md", "SYSTEM.md"];
const INSTRUCTION_DIRS = [".pi", ".agents", ".claude/skills", ".git/hooks"];

export interface Roots {
	workspace: string;
	/** Private HOME and TMPDIR of the agent's shell commands. */
	sandboxHome: string;
	/** pine's home directory: off limits except for the parts listed in ownedRead / ownedWrite. */
	home: string;
	read: string[];
	write: string[];
	/** The agent's own roots, without the shared temp directories. */
	ownedRead: string[];
	ownedWrite: string[];
	/**
	 * Where this session's shell and file tools start. The agent's workspace, or the folder the
	 * owner opened for the conversation, which is then readable and writable like the workspace.
	 */
	cwd: string;
	/** The folder the owner opened for the conversation, if any. Its instruction files are guarded like the workspace's. */
	folder?: string;
	/**
	 * What this run never writes, in any variant and whatever the owner grants: where the folder is
	 * one of pine's worktrees, the files that say where its git folder is (`gitRights` in
	 * src/worktrees.ts). Besides these, the worktrees of other conversations that lie in the folder
	 * (`.pine/worktrees`, at any depth) are closed for writing (`fixedPath`).
	 */
	fixed?: string[];
	/**
	 * The files in pine's home that are in every agent's prompt (AGENTS.md, TOOLS.md, USER.md: what
	 * holds for all agents). Only the main agent may write them.
	 */
	shared: string[];
	/**
	 * The owner let this conversation change the agent's own files (MEMORY.md, AGENTS.md, SOUL.md, TOOLS.md,
	 * and for the main agent the files for all agents) although it has read outside content.
	 */
	ownOpen?: boolean;
	/**
	 * The agent's skill folders: folders of skills that lie where the agent writes (its workspace),
	 * so that it keeps those skills itself, as files. What is in them is read as instructions, like
	 * its own files, and is guarded like them: closed to a run that has handled outside content
	 * until `ownOpen`.
	 */
	ownDirs: string[];
	/** Read access is refused here even when a broader rule would allow it. */
	secrets: string[];
	/** Workspaces of the other agents. Agents exchange information through delegation, not through each other's files. */
	others: string[];
	/**
	 * Folders of files that event sources received for this agent: its own sources and the ones it
	 * is subscribed to (`received`). Read, never written, also where they lie in pine's data
	 * folder, which is closed otherwise. Filled in by the session, since subscriptions come and go.
	 */
	sources: string[];
	/**
	 * Read-only folders inside an ACP program's home that this conversation may read (e.g. Antigravity's
	 * spilled large tool outputs under `.system_generated`). Filled in dynamically by the session.
	 */
	acpRead?: string[];
	/**
	 * Read-only folder of files this agent's browser downloaded (`data/downloads/<agent>`).
	 * Written only by pine's browser server; read-only to the agent so it cannot plant symlinks.
	 */
	downloads?: string;
}

/** Where pine keeps files downloaded by an agent's browser (`data/downloads/<agent>`). */
export const browserDownloadsDir = (dataDir: string, agentId: string): string => path.join(dataDir, "downloads", agentId);

/**
 * pine's `open` and `xdg-open` for programs in a sandbox (`sandbox-bin/`): first on their PATH and
 * their BROWSER, so that a server's sign-in page or a command's link reaches the owner's browser
 * through pine (`AgentManager.openFromSandbox`). Read, never written, by the agent.
 */
export const SANDBOX_BIN = realish(path.join(PINE_ROOT, "sandbox-bin"));

export function rootsFor(cfg: PineConfig, agent: AgentConfig): Roots {
	const sandboxHome = path.join(cfg.home, "sandbox", agent.id);
	fs.mkdirSync(path.join(sandboxHome, "tmp"), { recursive: true });
	const workspace = realish(agent.workspace);
	const home = realish(cfg.home);
	const tmp = agent.sandbox.sharedTmp ? [...new Set([realish(os.tmpdir()), "/private/tmp"])] : [];
	// pine's manual is readable by every agent, so it can explain how its owner changes the setup.
	// The files of pine's home that an agent may touch: what holds for all agents, and only for the main agent.
	const shared = sharedFiles(cfg).map((f) => path.join(home, path.basename(f)));
	const keepsUser = agent.id === mainAgentId(cfg) ? shared : [];
	const designsDir = realish(agentDesignsDir(agent));
	// Skills are read, never written, by the agent they are for: its own, its conversations', and those for all agents.
	const skills = [agentSkillsDir(agent), conversationsDir(agent), globalSkillsDir(cfg), ...cfg.skills, ...agent.skills].map(realish);
	// Write access always implies read access, both in path checks and in the OS sandbox.
	const ownedWrite = [...new Set([workspace, designsDir, realish(sandboxHome), ...agent.sandbox.write.map(realish), ...keepsUser])];
	// And pine's `open` for the sandbox (SANDBOX_BIN), which hands a web address to the owner's browser through pine.
	const ownedRead = [...new Set([...ownedWrite, realish(path.join(PINE_ROOT, "docs")), realish(path.join(PINE_ROOT, "skills")), SANDBOX_BIN, ...skills, ...agent.sandbox.read.map(realish)])];
	return {
		ownDirs: skillFolders(cfg, agent),
		workspace,
		cwd: workspace,
		sandboxHome: realish(sandboxHome),
		home,
		read: [...ownedRead, ...tmp],
		write: [...ownedWrite, ...tmp],
		ownedRead,
		ownedWrite,
		shared,
		secrets: [path.join(home, ".env"), path.join(home, "auth.json"), path.join(home, "models.json"), path.join(home, "pine.json"), realish(cfg.dataDir)],
		others: Object.values(cfg.agents)
			.filter((a) => a.id !== agent.id)
			.flatMap((a) => [realish(a.workspace), realish(agentDesignsDir(a)), realish(conversationsDir(a))])
			.filter((w) => ![...ownedRead, ...ownedWrite].some((own) => isInside(own, w) || isInside(w, own))),
		sources: [],
		downloads: realish(browserDownloadsDir(cfg.dataDir, agent.id)),
	};
}

/**
 * Which of the folders that an agent's sources keep received files in the agent may read. A
 * source of pine's keeps them in its own folder under `data/sources`, and that is the one part
 * of pine's data that is opened. A folder elsewhere (a watched one) counts when it lies outside
 * pine's home and is not another agent's: a subscription opens nothing that is closed for a reason.
 */
export function received(cfg: PineConfig, roots: Roots, dirs: string[]): string[] {
	const kept = realish(path.join(cfg.dataDir, "sources"));
	const about = (root: string, p: string) => isInside(root, p) || isInside(p, root);
	return [...new Set(dirs.map(realish))].filter((d) => (isInside(kept, d) && d !== kept) || (!about(roots.home, d) && !roots.secrets.some((s) => about(s, d)) && !roots.others.some((o) => about(o, d))));
}

/**
 * How far a call reaches.
 * normal:     the agent's own folders, inside the sandbox ("safe" and "manual").
 * restricted: the same, and its instruction files are read-only (the run has handled outside content).
 * open:       no sandbox: the whole user account ("auto", in a conversation of the owner's).
 *             pine's home and pine's own code stay closed, by the checks in this file and in
 *             actions.ts, not by the operating system.
 * open-restricted: the same reach, in a conversation that has read outside content. Writing
 *             agent instruction files or git hooks and configuration asks the owner through the gate.
 * bypass:     no sandbox and no path restrictions ("bypass", in an owner conversation).
 */
export type SandboxVariant = "normal" | "restricted" | "open" | "open-restricted" | "bypass";
export const isOpen = (v: SandboxVariant | boolean): v is "open" | "open-restricted" | "bypass" => v === "open" || v === "open-restricted" || v === "bypass";
/** The two variants a sandbox is made for. `true` is "restricted", `false` "normal". */
export type Boxed = "normal" | "restricted" | boolean;

/** pine's own program files. Never writable by an agent outside bypass mode. */
const PINE_CODE = realish(PINE_ROOT);

/** Why a file tool may not touch `target`, or undefined when it may. */
/**
 * "~" in a path a model gave a file tool: the owner's home folder, in every scope. pi's read,
 * write and edit take it that way, so the check and the other file tools must as well, or a
 * path would be judged as one file and opened as another. (An agent in the workspace scope
 * reaches its own private home by its full path.)
 */
export function tilde(target: string): string {
	return target === "~" ? os.homedir() : target.startsWith("~/") ? path.join(os.homedir(), target.slice(2)) : target;
}

/**
 * How a file gets from one agent to another, said wherever an agent meets another agent's folders:
 * a model that is only told "closed" asks for a path, or for the files to be copied into its
 * workspace, and neither can be done. (The copying is src/handover.ts.)
 */
export const BETWEEN_AGENTS =
	'Agents never open each other\'s files. To get files from that agent, hand it a task with delegate that says which files you need: it gives you copies with give_files, and the answer says where they are. To give it files of yours, name them in "files" of delegate.';

export function checkPath(roots: Roots, kind: "read" | "write", given: string, cwd: string, variant: SandboxVariant | boolean): string | undefined {
	if (variant === "bypass") return undefined;
	const target = tilde(given);
	const p = realish(path.isAbsolute(target) ? target : path.join(cwd, target));
	// The file tools take a relative path from where they start (`roots.cwd`), whatever `cwd` says.
	const used = path.isAbsolute(target) ? p : realish(path.join(roots.cwd, target));
	const restricted = variant === true || variant === "restricted" || variant === "open-restricted";
	const checkOne = (resolved: string): string | undefined => {
		if (kind === "write" && fixedPath(roots, resolved)) return worktreeRefusal(roots, target, resolved);
		// What a source received for this agent is read, wherever it lies. It is not written: pine keeps and deletes it.
		const fromSource = roots.sources.some((s) => isInside(s, resolved));
		if (fromSource && kind === "read") return undefined;
		// What this agent's browser downloaded lies in pine's data folder: read-only, never written.
		const fromDownload = Boolean(roots.downloads && isInside(roots.downloads, resolved));
		if (fromDownload) return kind === "read" ? undefined : `${target} is a file the browser downloaded. You can read it, not change it: copy it into your workspace (${roots.workspace}) and work on the copy`;
		if (roots.secrets.some((s) => isInside(s, resolved))) return fromSource ? `${target} is a file an event source received. You can read it, not change it: copy it into your workspace (${roots.workspace}) and work on the copy` : `${target} is not accessible to agents`;
		// Spilled tool outputs of the conversation's ACP session (e.g. Antigravity's .system_generated): read-only, never written.
		const fromAcp = (roots.acpRead ?? []).some((s) => isInside(s, resolved));
		if (fromAcp) return kind === "read" ? undefined : `${target} is an ACP session output folder. You can read it, not change it: copy it into your workspace (${roots.workspace}) and work on the copy`;
		if (isOpen(variant)) {
			// Said as what it is: a model that reads "pine's own configuration" does not think of the tools that are for this.
			if (roots.others.some((o) => isInside(o, resolved))) return `${target} is in another agent's workspace, which is closed to you. ${BETWEEN_AGENTS} What that agent is told is read with the agents tool (id) and changed with update_agent (instructions, soul), by the main agent`;
			if (isInside(roots.home, resolved) && !(kind === "read" ? roots.ownedRead : roots.ownedWrite).some((r) => isInside(r, resolved))) return `${target} is part of pine's own configuration, which stays closed in every mode`;
			if (kind === "write" && isInside(PINE_CODE, resolved)) return `${target} is part of pine's own code, which agents cannot change`;
			return undefined;
		}
		if (roots.others.some((o) => isInside(o, resolved))) return `${target} belongs to another agent, whose workspace is closed to you. ${BETWEEN_AGENTS}`;
		// Inside pine's home only the agent's own folders count, even if a shared temp root would cover the path.
		const inHome = isInside(roots.home, resolved);
		const allowed = kind === "read" ? (inHome ? roots.ownedRead : roots.read) : inHome ? roots.ownedWrite : roots.write;
		if (!allowed.some((r) => isInside(r, resolved))) return `${target} is outside the paths this agent may ${kind} (workspace: ${roots.workspace}). If you need it, call request_access with the path and the reason; your owner decides.`;
		return kind === "write" && restricted ? ownRules(roots, target, resolved) : undefined;
	};
	return checkOne(used) ?? (!samePath(p, used) ? checkOne(p) : undefined);
}

/** Where pine keeps the worktrees of a repository, from its top: what a run in the folder above never writes. */
const WORKTREES_RX = /(^|\/)\.pine\/worktrees(\/|$)/;

/** Whether a path is one this run never writes: see `Roots.fixed`. */
export function fixedPath(roots: Roots, p: string): boolean {
	if ((roots.fixed ?? []).some((f) => isInside(f, p))) return true;
	return roots.folder !== undefined && isInside(roots.folder, p) && !samePath(p, roots.folder) && WORKTREES_RX.test(folded(path.relative(roots.folder, p).split(path.sep).join("/")));
}

function worktreeRefusal(roots: Roots, target: string, p: string): string {
	if ((roots.fixed ?? []).some((f) => isInside(f, p))) return `${target} tells git where this worktree's repository is, and stays as pine made it. Work with git as usual; it finds the repository by itself`;
	return `${target} is in a worktree of another conversation, which works there on a separate branch. Leave the files there to that conversation; what it did comes into this folder when your owner merges it`;
}

/** Whether the owner can give a conversation this path at all: not pine's own files, not another agent's. What `request_access` refuses. */
export function grantable(roots: Roots, kind: "read" | "write", p: string): boolean {
	const about = (root: string) => isInside(root, p) || isInside(p, root);
	if (roots.secrets.some(about) || about(roots.home)) return false;
	if (kind === "write" && (about(PINE_CODE) || fixedPath(roots, p))) return false;
	return !roots.others.some(about);
}

/**
 * The path a file tool is refused only because it lies outside what the agent was given: the
 * owner can be asked for exactly that. Undefined when the path is fine, or closed for another reason.
 */
export function outsidePath(roots: Roots, kind: "read" | "write", given: string, cwd: string, variant: SandboxVariant | boolean): string | undefined {
	if (isOpen(variant)) return undefined;
	const target = tilde(given);
	const p = realish(path.isAbsolute(target) ? target : path.join(cwd, target));
	if (!grantable(roots, kind, p)) return undefined;
	return (kind === "read" ? roots.read : roots.write).some((r) => isInside(r, p)) ? undefined : p;
}

/**
 * Whether the sandbox of an agent that works in its own folders refuses its shell this path: it
 * reads everything except the owner's home, and writes only what it was given. (The file tools
 * are judged by `checkPath`, which is stricter about reading.)
 */
export function shellRefuses(roots: Roots, kind: "read" | "write", p: string): boolean {
	if (kind === "write") return !roots.write.some((r) => isInside(r, p));
	return isInside(realish(os.homedir()), p) && ![...roots.read, ...roots.sources, ...(roots.acpRead ?? []), ...(roots.downloads ? [roots.downloads] : [])].some((r) => isInside(r, p));
}

/**
 * What to ask the owner for when a command needs `p`. On Linux a path that does not exist yet
 * cannot be mounted, so a file that is still to be made is asked for as the folder it goes into.
 */
export function grantPath(p: string): string {
	if (sandboxKind() !== "linux") return p;
	let cur = p;
	while (!present(cur) && path.dirname(cur) !== cur) cur = path.dirname(cur);
	return cur;
}

const present = (p: string) => {
	try {
		fs.lstatSync(p);
		return true;
	} catch {
		return false;
	}
};

/**
 * The skill folders an agent keeps itself: every folder listed under `skills` (the agent's, or the
 * one for all agents) that lies where this agent writes. Where a folder lies decides it, not who
 * listed it: skills in pine's home are written by pine and stay as they are, skills in the
 * workspace are files the agent edits.
 */
export function skillFolders(cfg: Pick<PineConfig, "skills">, agent: Pick<AgentConfig, "workspace" | "skills" | "sandbox">): string[] {
	const writes = [agent.workspace, ...agent.sandbox.write].map(realish);
	return [...new Set([...agent.skills, ...cfg.skills].map(realish))].filter((d) => writes.some((w) => isInside(w, d)));
}

/** What a run that has handled outside content may not write in the agent's own folders, however far it reaches otherwise. */
function ownRules(roots: Roots, target: string, p: string): string | undefined {
	// Its own files, when the owner has said so for this conversation.
	if (roots.ownOpen && ownFiles(roots).some((f) => samePath(f, p))) return undefined;
	const mine = [roots.workspace, ...(roots.folder !== undefined ? [roots.folder] : [])];
	if (mine.some((r) => isGitRunPath(r, p))) return `${target} is part of a repository's hooks or configuration, which make git run programs, and cannot be changed in a run that has handled outside content`;
	if (mine.some((r) => isInstructionPath(r, p)) || isOwnFile(roots, p)) return `${target} holds agent instructions and cannot be changed in a run that has handled outside content`;
	// Its own skills, and the folders on the way to them: with a folder above moved aside, another could be put in its place.
	if (!roots.ownOpen && (roots.ownDirs.some((d) => isInside(d, p)) || pinned(roots).some((d) => samePath(d, p)))) return `${target} is part of your skills, which are read as instructions, and cannot be changed in a run that has handled outside content`;
	return undefined;
}

/** The folders between a folder the agent writes and one of its skill folders. They stay where they are while the skill folder is closed. */
const pinned = (roots: Roots): string[] => [...new Set(roots.ownDirs.flatMap((d) => above(roots.ownedWrite.find((w) => isInside(w, d)) ?? d, d)))];

/**
 * A name as the file system tells names apart. macOS and Windows ignore case by default, so
 * `claude.md` written where there is no CLAUDE.md yet is read by the next coding agent as CLAUDE.md.
 * realish() gives a file that exists the case it has on disk; a file that is still to be made
 * keeps the case it was given, and only a comparison that folds case knows it for what it is.
 * (These names only refuse: folding them on a volume that tells case apart refuses a little more.)
 */
const folded = (name: string) => (process.platform === "darwin" || process.platform === "win32" ? name.toLowerCase() : name);
const samePath = (a: string, b: string) => folded(path.resolve(a)) === folded(path.resolve(b));
const named = (list: string[], name: string) => list.some((n) => folded(n) === folded(name));

export function isInstructionPath(workspace: string, p: string): boolean {
	if (!isInside(workspace, p)) return false;
	// "/" between the parts, as INSTRUCTION_DIRS writes them (".git/hooks"), also on Windows.
	const rel = folded(path.relative(workspace, p).split(path.sep).join("/"));
	return named(INSTRUCTION_FILES, path.basename(p)) || INSTRUCTION_DIRS.map(folded).some((d) => rel === d || rel.startsWith(`${d}/`));
}

/** Whether a path is one of the files that are read into the agent's prompt from its workspace, or one of those for all agents in pine's home. */
export function isOwnFile(roots: Roots, p: string): boolean {
	return roots.shared.some((s) => samePath(s, p)) || (samePath(path.dirname(p), roots.workspace) && named(WORKSPACE_FILES, path.basename(p)));
}

/** The files an agent keeps itself: its memory and instructions at the top of its workspace, and for the main agent what holds for all agents. */
export function ownFiles(roots: Roots): string[] {
	return [...WORKSPACE_FILES.map((f) => path.join(roots.workspace, f)), ...roots.shared.filter((f) => roots.ownedWrite.some((w) => samePath(w, f)))];
}

/**
 * Whether a path is the agent's own to keep: one of its own files, or something in one of its
 * skill folders. (Not what stays closed there in any case: an instruction file of a coding agent,
 * a repository's hooks.)
 */
export function isOwn(roots: Roots, p: string): boolean {
	if (ownFiles(roots).includes(p)) return true;
	return roots.ownDirs.some((d) => isInside(d, p) && !isInstructionPath(d, p) && !isGitRunPath(d, p));
}

/** The own file a path given to a file tool means, if it means one. */
export function ownFileOf(roots: Roots, given: string, cwd: string): string | undefined {
	const target = tilde(given);
	const p = realish(path.isAbsolute(target) ? target : path.join(cwd, target));
	return isOwn(roots, p) ? p : undefined;
}

/** What an own file is, in words for the owner and the agent: its memory, its instructions, or a skill of its own. */
export function ownKind(roots: Roots, p: string): "memory" | "instructions" | "skills" {
	if (roots.ownDirs.some((d) => isInside(d, p))) return "skills";
	return folded(path.basename(p)) === folded("MEMORY.md") ? "memory" : "instructions";
}

/** Whether a path in one of the agent's folders is a repository's hooks or configuration, or the repository's own folder. */
export function isGitRunPath(root: string, p: string): boolean {
	// With "/" between the parts on every system: on Windows path.relative() gives .git\config.
	return isInside(root, p) && GIT_RUNS.test(folded(`/${path.relative(root, p).split(path.sep).join("/")}`));
}

/**
 * The parts of a repository that make git run programs: its hooks and its configuration (which
 * can name a hooks folder, a pager, a file system monitor, an ssh command), also of submodules
 * and of repositories further down. What is put there runs with the owner's rights the next
 * time they use git, so a run that has handled outside content cannot change them, nor move
 * the repository's folder aside to put another in its place.
 */
const GIT_RUNS = /\/(\.git(\/(modules\/.+\/)?(hooks(\/.*)?|config))?|\.husky(\/.*)?)$/;
const GIT_RUNS_PROFILE = String.raw`(.*/)?(\.git(/(modules/.+/)?(hooks(/.*)?|config))?|\.husky(/.*)?)$`;

const q = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const rx = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&").replace(/"/g, "\\x22");
const subpaths = (list: string[]) => list.map((p) => `(subpath ${q(p)})`).join(" ");
/** The folders that lie between `root` and `p`, neither of the two among them. */
const above = (root: string, p: string) => {
	const out: string[] = [];
	for (let d = path.dirname(p); d !== root && isInside(root, d); d = path.dirname(d)) out.push(d);
	return out;
};

/**
 * macOS sandbox profile for everything an agent does on the file system: its shell commands and
 * its file tools. Nothing is allowed unless a rule here allows it; for file rules the last match wins.
 *
 * Allowed: running programs, reading outside the user's home, writing in the agent's own folders
 * and temp. Not allowed: the user's home, pine's home (secrets, configuration, other agents),
 * other processes (signals, their arguments and environment), launching apps, AppleScript,
 * the keychain, the clipboard, and the network unless the agent's configuration turns it on.
 */
export function sandboxProfile(_cfg: PineConfig, agent: AgentConfig, roots: Roots, variant: Boxed, network = false, tag?: string): string {
	const userHome = realish(os.homedir());
	// The system reports every refusal in its log, with this text: how pine finds out what a
	// command was refused (src/access.ts). It changes nothing about what is refused.
	const said = tag ? ` (with message ${q(tag)})` : "";
	const restricted = variant === true || variant === "restricted";
	// What is read into the prompt cannot be rewritten by a run that outside content may steer.
	const frozen = () => {
		// Its skill folders too, until the owner said yes, and the folders on the way to them, so that
		// none is moved aside and another put in its place. Before the rules below, which hold inside
		// a skill folder also after the yes.
		const skills = roots.ownOpen ? "" : ` ${subpaths(roots.ownDirs)} ${pinned(roots).map((d) => `(literal ${q(d)})`).join(" ")}`.trimEnd();
		const out = [
			`(deny file-write* ${[...roots.shared, ...WORKSPACE_FILES.map((f) => path.join(roots.workspace, f))].map((f) => `(literal ${q(f)})`).join(" ")}${skills}${said})`,
			// Deny writing instruction files and git/husky hooks globally across all writable roots (including sandboxHome
			// and shared temp) so a tainted run cannot stage them in another writable folder and rename the parent dir in.
			`(deny file-write* (regex #"^(.*/)?(${INSTRUCTION_FILES.map(rx).join("|")})$") (regex #"^${GIT_RUNS_PROFILE}")${said})`,
		];
		for (const dir of [roots.workspace, ...(roots.folder ? [roots.folder] : [])]) {
			out.push(`(deny file-write* ${subpaths(INSTRUCTION_DIRS.map((d) => path.join(dir, d)))}${said})`);
		}
		// The owner let this conversation keep its own files: exactly those, by name, and nothing
		// that was not the agent's to write before. The last rule that matches a file decides.
		if (roots.ownOpen) out.push(`(allow file-write* ${ownFiles(roots).map((f) => `(literal ${q(f)})`).join(" ")})`);
		return out;
	};
	const lines = [
		"(version 1)",
		`(deny default${said})`,
		"(allow process-exec)",
		"(allow process-fork)",
		"(allow signal (target same-sandbox))",
		"(allow process-info* (target same-sandbox))",
		"(allow sysctl-read)",
		"(allow ipc-posix-shm-read*)",
		"(allow ipc-posix-sem)",
		"(allow pseudo-tty)",
		'(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.DirectoryService.libinfo.v1") (global-name "com.apple.system.opendirectoryd.membership") (global-name "com.apple.system.notification_center") (global-name "com.apple.system.logger") (global-name "com.apple.logd") (global-name "com.apple.bsd.dirhelper"))',
		// Computing on the graphics chip and the neural engine: what the system's own recognition of
		// text and pictures runs on. Devices that compute, and the service that loads a model for
		// them, which is handed the model's files from the agent's own folders. Neither reaches a
		// file, an address or another program. (Found by leaving each out: without one of them,
		// reading the text of a scanned page fails with an error that names nothing.)
		'(allow iokit-open (iokit-user-client-class "IOSurfaceRootUserClient") (iokit-user-client-class "IOSurfaceAcceleratorClient") (iokit-user-client-class "AGXDeviceUserClient") (iokit-user-client-class "H1xANELoadBalancerDirectPathClient"))',
		'(allow mach-lookup (global-name "com.apple.appleneuralengine"))',
		`(allow file-issue-extension ${subpaths(roots.ownedWrite)})`,
		'(allow file-ioctl (regex #"^/dev/tty") (literal "/dev/null"))',
		"(allow file-read*)",
		`(allow file-write* ${subpaths(roots.write)} (literal "/dev/null") (literal "/dev/zero") (literal "/dev/dtracehelper") (regex #"^/dev/tty") (regex #"^/dev/fd/"))`,
		`(deny file-read* (subpath ${q(userHome)})${said})`,
		`(allow file-read-metadata (subpath ${q(userHome)}))`,
		`(allow file-read* ${subpaths(roots.read)})`,
		// pine's home is closed wherever it lies, except for this agent's own folders.
		`(deny file-read* file-write* (subpath ${q(roots.home)})${said})`,
		`(allow file-read-metadata (subpath ${q(roots.home)}))`,
		`(allow file-read* ${subpaths(roots.ownedRead)})`,
		`(allow file-write* ${subpaths(roots.ownedWrite)})`,
		`(deny file-read* file-write* ${subpaths([...roots.secrets, ...roots.others])}${said})`,
		// What no run writes, in any variant (`Roots.fixed`): a worktree's pointers to its git folder,
		// and the worktrees of other conversations that lie in the folder.
		...(roots.fixed?.length || roots.folder ? [`(deny file-write* ${subpaths(roots.fixed ?? [])}${roots.folder ? ` (regex #"^${rx(roots.folder)}/(.*/)?\\.pine/worktrees(/|$)")` : ""}${said})`] : []),
		// What its event sources received, browser downloads, and read-only ACP session output folders: read, and nothing more.
		// The folders on the way there can be seen to exist, which a program that resolves a path needs, and not listed.
		...(() => {
			const ro = [...roots.sources, ...(roots.acpRead ?? []), ...(roots.downloads && present(roots.downloads) ? [roots.downloads] : [])];
			return ro.length
				? [
						`(allow file-read* ${subpaths(ro)})`,
						...[...new Set(ro.flatMap((s) => above(roots.home, s)))].map((d) => `(allow file-read-metadata (literal ${q(d)}))`),
					]
				: [];
		})(),
	];
	if (restricted) lines.push(...frozen());
	if (agent.sandbox.network || network) {
		// The network is addresses. A socket file is another program on this machine (a terminal
		// multiplexer, an ssh agent, an editor's helper: some run commands for whoever connects),
		// and stays closed. Two exceptions: the system's name lookup, and socket files in the
		// agent's own folders, which are its own programs talking to each other. Shared temp is
		// not one of those folders: that is where the other programs' sockets lie.
		const temp = [realish(os.tmpdir()), "/private/tmp"];
		lines.push(
			'(allow network-outbound (remote ip "*:*"))',
			'(allow network-inbound (local ip "*:*"))',
			'(allow network-bind (local ip "*:*"))',
			'(allow network-outbound (literal "/private/var/run/mDNSResponder"))',
			`(allow network* ${subpaths(roots.write.filter((w) => !temp.includes(w)))})`,
			"(allow system-socket)",
			'(allow mach-lookup (global-name "com.apple.trustd.agent") (global-name "com.apple.trustd") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.SystemConfiguration.DNSConfiguration") (global-name "com.apple.dnssd.service") (global-name "com.apple.networkd") (global-name "com.apple.symptomsd"))',
		);
	}
	return `${lines.join("\n")}\n`;
}

/** Where a system program lies on this machine: the same few folders on macOS and Linux, never the agent's PATH. */
export function bin(name: string): string {
	if (process.platform === "win32") return winBin(name);
	return ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"].map((d) => path.join(d, name)).find((f) => fs.existsSync(f)) ?? name;
}

let gitFolder: string | null | undefined;

/**
 * Where Git for Windows is installed, or undefined. On Windows the shell pine gives an agent is
 * its bash, and the programs pine's own tools run (cat, head, find, grep, sh) are the ones that
 * come with it, in usr\bin: the same programs as on Linux. Looked for where its installer puts
 * it, and beside a git.exe on the PATH the daemon was started with.
 */
export function gitForWindows(): string | undefined {
	if (gitFolder !== undefined) return gitFolder ?? undefined;
	const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs")].filter((d): d is string => !!d).map((d) => path.join(d, "Git"));
	for (const dir of (process.env.PATH ?? process.env.Path ?? "").split(path.delimiter)) {
		if (path.isAbsolute(dir) && fs.existsSync(path.join(dir, "git.exe"))) roots.push(path.dirname(dir), path.dirname(path.dirname(dir)));
	}
	gitFolder = roots.find((r) => fs.existsSync(path.join(r, "usr", "bin", "bash.exe"))) ?? null;
	return gitFolder ?? undefined;
}

function winBin(name: string): string {
	const git = gitForWindows();
	const exe = name.endsWith(".exe") ? name : `${name}.exe`;
	if (name === "git" && git && fs.existsSync(path.join(git, "cmd", "git.exe"))) return path.join(git, "cmd", "git.exe");
	if (git && fs.existsSync(path.join(git, "usr", "bin", exe))) return path.join(git, "usr", "bin", exe);
	const system = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", exe);
	return fs.existsSync(system) ? system : name;
}

export type SandboxKind = "macos" | "linux";
let kind: SandboxKind | null | undefined;
let bwrap = "";
let whyNot = "";
let bwrapSaid = "";
let userNamespacesRestricted = false;

/**
 * The rights a container has to be started with for a sandbox to work inside it: to create
 * namespaces, to give a sandbox without network its loopback interface, and past Docker's own
 * system call filter and AppArmor profile, which forbid the mounts. An ordinary user in the
 * container needs one more, to mount the sandbox's own /proc. (Each was tried by leaving it out.)
 */
export const containerFlags = (root = process.getuid?.() === 0) =>
	`--cap-add SYS_ADMIN --cap-add NET_ADMIN --security-opt seccomp=unconfined --security-opt apparmor=unconfined${root ? "" : " --security-opt systempaths=unconfined"}`;

/** Whether pine runs inside a container (Docker, Podman, Kubernetes). */
export function inContainer(): boolean {
	const reads = (file: string) => {
		try {
			return fs.readFileSync(file, "utf8");
		} catch {
			return "";
		}
	};
	return fs.existsSync("/.dockerenv") || fs.existsSync("/run/.containerenv") || /docker|containerd|kubepods|lxc/.test(reads("/proc/1/cgroup"));
}

/**
 * Which sandbox this machine has: Apple's sandbox-exec on macOS, bubblewrap on Linux. On Linux
 * it is tried once, because bubblewrap can be installed and still not be allowed to work (a
 * system that has switched off user namespaces for ordinary users, some containers).
 */
export function sandboxKind(): SandboxKind | undefined {
	if (kind !== undefined) return kind ?? undefined;
	kind = null;
	if (process.platform === "darwin") {
		if (fs.existsSync("/usr/bin/sandbox-exec")) kind = "macos";
		else whyNot = "sandbox-exec is missing";
	} else if (process.platform === "linux") {
		bwrap = [...(process.env.PATH ?? "").split(":").filter((d) => path.isAbsolute(d)), "/usr/bin", "/bin", "/usr/local/bin"].map((d) => path.join(d, "bwrap")).find((f) => fs.existsSync(f)) ?? "";
		if (!bwrap) whyNot = 'bubblewrap is not installed (the program is bwrap). Run "pine init": it installs it';
		else {
			try {
				const probe = jailed(bwrap, [...helperArgs([]), bin("true")], false);
				execFileSync(probe[0], probe.slice(1), { stdio: ["ignore", "ignore", "pipe"], timeout: 10_000 });
				kind = "linux";
			} catch (e) {
				// What bubblewrap itself said, not the command line it was given.
				const said = String((e as { stderr?: unknown }).stderr ?? "").trim().split("\n")[0] || (e instanceof Error ? e.message.split("\n")[0].slice(0, 120) : String(e));
				let apparmor = false;
				try {
					apparmor = fs.readFileSync("/proc/sys/kernel/apparmor_restrict_unprivileged_userns", "utf8").trim() === "1";
				} catch {}
				bwrapSaid = said;
				userNamespacesRestricted = apparmor;
				const why = inContainer()
					? `This is a container that was started without the rights for one. To have safe mode in it, start it with: docker run ${containerFlags()} ...`
					: apparmor
						? 'AppArmor keeps it from creating user namespaces. Run "pine init": it adds the rule that allows it'
						: "Ordinary users may not create user namespaces here (a system that has switched them off)";
				whyNot = `bubblewrap is installed (${bwrap}) but cannot make a sandbox here ("${said}"). ${why}`;
			}
		}
	} else if (process.platform === "win32") {
		// What an AppContainer cannot run (Git's bash, git itself: docs/adr/0004-three-systems.md). On
		// Windows the sandbox is pine in WSL, which the Pine app sets up.
		whyNot = "pine has no sandbox on Windows itself. For safe mode use pine in WSL: the Pine app sets it up (Settings > Environments)";
	} else whyNot = `no sandbox is implemented for ${process.platform}`;
	return kind ?? undefined;
}

/**
 * What the try on Linux found, for setting the sandbox up (src/sandbox-setup.ts): where bwrap
 * is, whether it could make a sandbox, what it said when not, and whether AppArmor is why.
 */
export function sandboxFound(): { bwrap: string; works: boolean; said: string; apparmor: boolean } {
	const works = sandboxKind() === "linux";
	return { bwrap, works, said: bwrapSaid, apparmor: userNamespacesRestricted };
}

/** Look again: something that was missing may have been installed since. */
export function sandboxRecheck(): void {
	kind = undefined;
	bwrap = whyNot = bwrapSaid = "";
	userNamespacesRestricted = false;
}

export const sandboxAvailable = () => sandboxKind() !== undefined;

/**
 * The level an agent works at. "safe" needs a sandbox. On a machine that has none (a container,
 * usually, which is then the wall around all of pine), an agent whose mode nobody chose works
 * in "auto" instead. One that was set to "safe" stays there and gets no shell: what somebody
 * asked for is not widened silently.
 */
export function levelOf(agent: AgentConfig): Level {
	return agent.level === "safe" && !agent.modeSet && !sandboxAvailable() ? "auto" : agent.level;
}
/** Why this machine has no sandbox, in words for the owner. */
export const sandboxMissing = () => (sandboxKind() ? "" : whyNot);

/** What a run that has handled outside content must not change, as the Linux sandbox needs it said. */
const protectedOf = (roots: Roots): Protected => ({
	roots: [roots.workspace, ...(roots.folder ? [roots.folder] : [])],
	files: [
		...roots.shared,
		...WORKSPACE_FILES.map((f) => path.join(roots.workspace, f)),
		...roots.ownDirs,
		...[roots.workspace, ...(roots.folder ? [roots.folder] : [])].map((r) => path.join(r, ".claude", "skills")),
	],
	names: INSTRUCTION_FILES,
	dirs: INSTRUCTION_DIRS.filter((d) => !d.includes("/")),
	open: roots.ownOpen ? [...ownFiles(roots), ...roots.ownDirs] : [],
	pinned: roots.ownOpen ? [] : pinned(roots),
	anchorRoots: [...roots.ownedWrite, ...roots.write],
	skip: roots.folder ? [path.join(roots.folder, ".pine", "worktrees")] : [],
});

/**
 * What to put in front of a command so that it runs with an agent's limits: the same rules on
 * both systems, said to Apple's sandbox as a profile and to bubblewrap as mounts. Made anew for
 * every command, because on Linux what exists at that moment is part of it.
 */
export function sandboxArgv(cfg: PineConfig, agent: AgentConfig, roots: Roots, variant: Boxed, network = false, tag?: string): string[] {
	const k = sandboxKind();
	if (k === "macos" || k === undefined) return ["/usr/bin/sandbox-exec", "-p", sandboxProfile(cfg, agent, roots, variant, network, tag)];
	const v = variant === true ? "restricted" : variant === false ? "normal" : variant;
	const net = agent.sandbox.network || network;
	const uid = typeof process.getuid === "function" ? process.getuid() : undefined;
	const tmuxDir = uid !== undefined ? [`/tmp/tmux-${uid}`] : [];
	// Sockets between programs go with the network, as on macOS.
	return jailed(
		bwrap,
		bwrapArgs({
			userHome: realish(os.homedir()),
			pineHome: roots.home,
			pineCode: PINE_CODE,
			// A folder that is gone cannot be mounted, and one missing mount would fail every command.
			read: roots.read.filter(present),
			write: roots.write.filter(present),
			ownedRead: roots.ownedRead,
			ownedWrite: roots.ownedWrite,
			closed: [...roots.secrets, ...roots.others, ...SESSIONS, ...tmuxDir],
			// A mount cannot say "at any depth": the worktrees at the top of the folder, which is where pine makes them.
			fixed: [...(roots.fixed ?? []), ...(roots.folder ? [path.join(roots.folder, ".pine", "worktrees")] : [])].filter(present),
			sources: roots.sources.filter(present),
			acpRead: (roots.acpRead ?? []).filter(present),
			downloads: roots.downloads && present(roots.downloads) ? roots.downloads : undefined,
			network: net,
			sharedTmp: agent.sandbox.sharedTmp,
			variant: v,
			frozen: v === "restricted" ? protectedNow(protectedOf(roots)) : undefined,
		}),
		net,
	);
}

/**
 * How pine reads what the macOS sandbox refused (src/access.ts): the system's log, for reports
 * that carry a text of pine's, and a refusal pine makes itself to know that it has read up to
 * now. Linux reports nothing of the kind.
 */
export function denialTools(): DenialTools {
	const mac = () => sandboxKind() === "macos" && fs.existsSync("/usr/bin/log");
	return {
		stream: (needle) => (mac() ? ["/usr/bin/log", "stream", "--style", "ndjson", "--predicate", `eventMessage CONTAINS "${needle.replace(/[^\w:-]/g, "")}"`] : undefined),
		mark: (tag) => (mac() ? ["/usr/bin/sandbox-exec", "-p", `(version 1)(allow default)(deny file-read-data (literal "/private/etc/hosts") (with message ${q(tag)}))`, "/bin/cat", "/private/etc/hosts"] : undefined),
	};
}

/**
 * On Linux, mounts cannot forbid making a file of a protected name. Take this before a command
 * in the restricted variant and call `restore` after it: what the command made although it may
 * not is removed again. On macOS the profile forbids it outright and there is nothing to do.
 */
export function sandboxGuard(roots: Roots, variant: SandboxVariant | boolean): Guard | undefined {
	const k = sandboxKind();
	return k === "linux" && (variant === true || variant === "restricted") ? new Guard(protectedOf(roots)) : undefined;
}

let toolsFound: Promise<void> | undefined;

/**
 * macOS: `/usr/bin/git` (and make, cc, python3) is not the program but a shim that asks `xcrun`
 * where the program is, and xcrun keeps the answer in a file in the account's temp folder. A
 * process in a sandbox cannot write that file. So where it is missing (a new account, after a
 * restart, a computer whose owner never opens a terminal) every sandboxed call looked the
 * program up again: more than a second each, for every git call of pine's (one per message, for
 * undo) and of an agent's. Looked up once here, outside any sandbox, which writes the file.
 * Resolved when git has been looked up; the others follow by themselves. Never where no
 * developer tools are installed: there the shim would ask the owner to install them.
 */
export function findTools(): Promise<void> {
	if (process.platform !== "darwin") return Promise.resolve();
	toolsFound ??= new Promise((resolve) => {
		const find = (tool: string, then: () => void) => {
			try {
				execFile("/usr/bin/xcrun", ["--find", tool], { timeout: 20_000 }, then);
			} catch {
				then();
			}
		};
		try {
			execFile("/usr/bin/xcode-select", ["-p"], { timeout: 5000 }, (none) => {
				if (none) return resolve();
				find("git", () => {
					resolve();
					find("python3", () => find("make", () => find("cc", () => {})));
				});
			});
		} catch {
			resolve();
		}
	});
	return toolsFound;
}

/**
 * What to put in front of a helper that works on things from anywhere (git looking at a folder,
 * a picture converter): it may read, write only in `write`, and has no network unless `opts.network`
 * is explicitly set (used only for owner-initiated remote-base `git fetch`). Undefined where there
 * is no sandbox.
 */
export function helperArgv(write: string[] = [], opts: { network?: boolean } = {}): string[] | undefined {
	const k = sandboxKind();
	const net = Boolean(opts.network);
	if (k === "linux") return jailed(bwrap, helperArgs(write, undefined, undefined, net), net);
	if (k === "macos") return ["/usr/bin/sandbox-exec", "-p", `(version 1)(allow default)${net ? "" : "(deny network*)"}(deny file-write*)(allow file-write* ${subpaths(write)} (literal "/dev/null"))`];
	return undefined;
}

/** The PATH a helper of pine's runs with: the system's own folders, and on Windows Git's (its sh and coreutils). */
export function helperPath(): string {
	if (process.platform !== "win32") return "/usr/bin:/bin";
	const git = gitForWindows();
	const system = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
	return [...(git ? [path.join(git, "usr", "bin"), path.join(git, "cmd")] : []), system].join(";");
}

/** What else a program needs on Windows to start at all. Nothing elsewhere. */
export const helperBase = (): NodeJS.ProcessEnv => (process.platform === "win32" ? { SystemRoot: process.env.SystemRoot, TEMP: os.tmpdir(), TMP: os.tmpdir() } : {});

/** Names of environment variables that look like they hold a credential. The ssh agent's socket is an address, not one. */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH/i;
const secretName = (k: string) => SECRET_NAME.test(k) && k !== "SSH_AUTH_SOCK";

/**
 * Environment for an agent's shell: nothing from the daemon except what a shell needs, and a
 * home of its own. With the whole account (`wide`) it is the owner's own home and environment,
 * so that git, ssh, npm and the owner's toolchains behave as in their terminal; what looks like
 * a credential by its name is still left out, and so is what belongs to the daemon.
 */
export function shellEnv(agent: AgentConfig, roots: Roots, sessionEnv: NodeJS.ProcessEnv, wide = false): NodeJS.ProcessEnv {
	const keep = ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "USER", "LOGNAME", "SHELL", ...(process.platform === "win32" ? ["SystemRoot", "windir", "PATHEXT", "ComSpec", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS", "USERNAME"] : [])];
	const env: NodeJS.ProcessEnv = {};
	if (wide) {
		for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !secretName(k) && !/^(PI|PINE)_/.test(k)) env[k] = v;
		for (const [k, v] of Object.entries(sessionEnv)) if (k.startsWith("PI_") && !secretName(k)) env[k] = v;
		env.HOME = os.homedir();
		env.PINE_AGENT = agent.id;
		return { ...env, ...agent.sandbox.env };
	}
	for (const k of keep) if (process.env[k] !== undefined) env[k] = process.env[k];
	for (const [k, v] of Object.entries(sessionEnv)) if (k.startsWith("PI_") && !secretName(k)) env[k] = v;
	env.HOME = roots.sandboxHome;
	env.TMPDIR = path.join(roots.sandboxHome, "tmp");
	env.GIT_CONFIG_GLOBAL = path.join(roots.sandboxHome, ".gitconfig");
	if (process.platform === "win32") {
		// Windows' own programs and Git's bash look for temp here, not in TMPDIR.
		env.TMP = env.TEMP = env.TMPDIR;
		env.USERPROFILE = roots.sandboxHome;
	}
	if (process.platform === "darwin") {
		// Apple's libraries ask the system for the user's home, not the environment. Told this, they
		// take the agent's, and their caches and settings land where it may write.
		env.CFFIXED_USER_HOME = roots.sandboxHome;
		// The compilers keep built modules in a folder of the owner's, which the agent reads and
		// cannot write: a program that needs a module nobody has built yet would not compile.
		env.CLANG_MODULE_CACHE_PATH = path.join(roots.sandboxHome, ".cache", "clang", "ModuleCache");
	}
	env.PINE_AGENT = agent.id;
	return { ...env, ...agent.sandbox.env };
}

export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export { globMatch };

/** "tool" or "tool:argument-glob". The argument is the command, topic, agent or path the call is about. */
export function matchesToolPattern(patterns: readonly string[], tool: string, subject: string): boolean {
	return patterns.some((pat) => {
		const i = pat.indexOf(":");
		return i < 0 ? globMatch(pat, tool) : globMatch(pat.slice(0, i), tool) && globMatch(pat.slice(i + 1), subject);
	});
}

/** The part of a tool call a person needs to see to judge it. */
export function toolSubject(tool: string, input: any): string {
	if (!input || typeof input !== "object") return "";
	if (Array.isArray(input.paths) && input.paths.length && (tool.endsWith("__browser_file_upload") || tool.endsWith("__browser_drop") || tool === "browser_file_upload" || tool === "browser_drop")) {
		return input.paths.filter((p: unknown): p is string => typeof p === "string").join(", ");
	}
	const v = tool === "download" ? input.url : tool === "send" ? input.source : (input.command ?? input.topic ?? input.agent ?? input.path ?? input.url ?? input.key ?? input.query ?? input.app);
	return typeof v === "string" ? v : "";
}

/** One labeled fact shown in an approval dialog (e.g. URL, interval, scope, path). */
export interface ApprovalFact {
	label: string;
	value: string;
	/** Monospace value (URL, command, path, pattern, identifier). */
	mono?: boolean;
}

/**
 * Structured view of an approval request so UIs can render a short headline, compact facts, an
 * optional code/command snippet, and a collapsible section for long secondary payloads (wake-up
 * notes, skill instructions, schedule tasks, raw tool arguments) instead of one wall of text.
 */
export interface ApprovalDetails {
	/** Short, plain one-line description of what is being approved. */
	headline: string;
	/** What the agent itself says the call is for. A UI shows it as the agent's words: nobody checked it. */
	said?: string;
	/** What pine sees that a command does, in a few plain words (`commandDoes`). */
	does?: string;
	/** Key facts the owner needs to decide. */
	facts?: ApprovalFact[];
	/** Exact command or short code snippet shown inline in a code block. */
	code?: string;
	/** Longer secondary text (note, instructions, task, raw arguments), folded by default. */
	more?: { label: string; text: string; mono?: boolean };
}

/** Bounds every string in an `ApprovalDetails` object before it is published or stored. */
function clipDetails(d?: ApprovalDetails): ApprovalDetails | undefined {
	if (!d) return undefined;
	const headline = truncate(String(d.headline ?? "").replace(/\s+/g, " ").trim(), 300);
	const said = d.said ? truncate(String(d.said).replace(/\s+/g, " ").trim(), 240) : undefined;
	const facts = d.facts
		?.map((f) => ({ label: truncate(String(f.label ?? "").trim(), 48), value: truncate(String(f.value ?? "").trim(), 400), ...(f.mono ? { mono: true as const } : {}) }))
		.filter((f) => f.label && f.value)
		.slice(0, 12);
	const code = d.code?.trim() ? truncate(d.code, 6000) : undefined;
	const moreText = d.more?.text?.trim();
	const more = moreText ? { label: truncate(String(d.more?.label ?? "Details").trim() || "Details", 48), text: truncate(moreText, 4000), ...(d.more?.mono ? { mono: true as const } : {}) } : undefined;
	if (!headline && !facts?.length && !code && !more) return undefined;
	return { headline, ...(said ? { said } : {}), ...(d.does ? { does: truncate(d.does, 300) } : {}), ...(facts?.length ? { facts } : {}), ...(code ? { code } : {}), ...(more ? { more } : {}) };
}

const SHORT_FACT_MAX = 140;

/** Put short single-line text into `facts`, or fold longer/multiline text into `more`. */
export function attachLongText(
	facts: ApprovalFact[],
	label: string,
	text: string | undefined,
	moreLabel = label,
	mono = false,
): ApprovalDetails["more"] | undefined {
	const clean = text?.trim();
	if (!clean) return undefined;
	if (!clean.includes("\n") && clean.length <= SHORT_FACT_MAX) {
		facts.push({ label, value: clean, ...(mono ? { mono: true } : {}) });
		return undefined;
	}
	return { label: moreLabel, text: clean, ...(mono ? { mono: true } : {}) };
}

/**
 * Builds structured `ApprovalDetails` for a gated tool call (bash, file writes/edits, send,
 * delegate, MCP tools, etc.) so dialogs show readable facts instead of raw `JSON.stringify(input)`.
 */
export function toolApprovalDetails(tool: string, input: any, subject?: string): ApprovalDetails {
	const args = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
	if (tool === "bash") {
		const cmd = String(args.command ?? subject ?? "");
		const facts: ApprovalFact[] = [];
		if (args.background === true) facts.push({ label: "Mode", value: "Background process" });
		if (typeof args.timeout === "number") facts.push({ label: "Timeout", value: `${args.timeout}s` });
		return { headline: "Run shell command", ...(facts.length ? { facts } : {}), ...(cmd ? { code: cmd } : {}) };
	}
	if (tool === "write" || tool === "edit" || tool === "read") {
		const target = String(args.path ?? subject ?? "");
		const verb = tool === "write" ? "Write" : tool === "edit" ? "Edit" : "Read";
		const facts: ApprovalFact[] = target ? [{ label: "Path", value: target, mono: true }] : [];
		let more: ApprovalDetails["more"];
		if (tool === "write" && typeof args.content === "string" && args.content.trim()) {
			more = { label: "Content", text: truncate(args.content, 2000), mono: true };
		} else if (tool === "edit" && (args.edits !== undefined || args.oldText !== undefined)) {
			more = { label: "Edits", text: truncate(JSON.stringify(args.edits ?? { oldText: args.oldText, newText: args.newText }, null, 2), 2000), mono: true };
		}
		return { headline: target ? `${verb} ${path.basename(target)}` : `${verb} file`, ...(facts.length ? { facts } : {}), ...(more ? { more } : {}) };
	}
	if (tool === "send") {
		const src = String(args.source ?? subject ?? "");
		const facts: ApprovalFact[] = src ? [{ label: "Source", value: src, mono: true }] : [];
		if (typeof args.file === "string" && args.file.trim()) facts.push({ label: "File", value: args.file.trim(), mono: true });
		let more = typeof args.text === "string" ? attachLongText(facts, "Message", args.text, "Message") : undefined;
		if (typeof args.data === "string" && args.data.trim()) {
			const dataMore = attachLongText(facts, "Data", args.data, "Payload", true);
			if (dataMore && !more) more = dataMore;
		}
		return { headline: src ? `Send via "${src}"` : "Send through source", ...(facts.length ? { facts } : {}), ...(more ? { more } : {}) };
	}
	if (tool === "delegate") {
		const who = String(args.agent ?? subject ?? "agent");
		const facts: ApprovalFact[] = [{ label: "Agent", value: who, mono: true }];
		if (typeof args.thread === "string" && args.thread.trim()) facts.push({ label: "Thread", value: args.thread.trim(), mono: true });
		if (Array.isArray(args.files) && args.files.length) facts.push({ label: "Files", value: args.files.map(String).join(", "), mono: true });
		const more = typeof args.task === "string" ? attachLongText(facts, "Task", args.task, "Task") : undefined;
		return { headline: `Delegate task to ${who}`, facts, ...(more ? { more } : {}) };
	}
	if (tool === "ask_conversation") {
		const name = String(args.name ?? subject ?? "");
		const facts: ApprovalFact[] = [];
		if (typeof args.agent === "string" && args.agent.trim()) facts.push({ label: "Agent", value: args.agent.trim(), mono: true });
		if (name) facts.push({ label: "Conversation", value: name, mono: true });
		if (Array.isArray(args.files) && args.files.length) facts.push({ label: "Files", value: args.files.map(String).join(", "), mono: true });
		const more = typeof args.message === "string" ? attachLongText(facts, "Message", args.message, "Message") : undefined;
		return { headline: name ? `Message conversation "${name}"` : "Message another conversation", ...(facts.length ? { facts } : {}), ...(more ? { more } : {}) };
	}
	if (tool === "download") {
		const url = String(args.url ?? subject ?? "");
		const facts: ApprovalFact[] = [];
		if (url) facts.push({ label: "URL", value: url, mono: true });
		if (typeof args.path === "string" && args.path.trim()) facts.push({ label: "Save to", value: args.path.trim(), mono: true });
		return { headline: "Download file from web", ...(facts.length ? { facts } : {}) };
	}
	const facts: ApprovalFact[] = [];
	const longEntries: Array<[string, unknown]> = [];
	for (const [k, v] of Object.entries(args)) {
		if (v === undefined || v === null || v === "") continue;
		if (typeof v === "string") {
			if (!v.includes("\n") && v.length <= SHORT_FACT_MAX && facts.length < 6) {
				facts.push({ label: k, value: v, ...(/(url|path|file|cmd|command|id|key|topic|channel|host|port|source|target)/i.test(k) ? { mono: true } : {}) });
			} else {
				longEntries.push([k, v]);
			}
		} else if (typeof v === "number" || typeof v === "boolean") {
			if (facts.length < 6) facts.push({ label: k, value: String(v), mono: true });
		} else {
			longEntries.push([k, v]);
		}
	}
	let more: ApprovalDetails["more"];
	if (longEntries.length === 1 && typeof longEntries[0][1] === "string") {
		const [k, v] = longEntries[0];
		more = { label: k.charAt(0).toUpperCase() + k.slice(1), text: truncate(v, 2000) };
	} else if (longEntries.length > 0) {
		more = { label: "Arguments", text: truncate(JSON.stringify(Object.fromEntries(longEntries), null, 2), 2000), mono: true };
	}
	const headline = subject ? `${tool}: ${truncate(subject.replace(/\s+/g, " "), 100)}` : `Run ${tool}`;
	return { headline, ...(facts.length ? { facts } : {}), ...(more ? { more } : {}) };
}

export interface ApprovalRequest {
	id: string;
	agent: string;
	/** For a question an event source asks itself (`agent` names the source): the agent that source belongs to, if it is one agent's. */
	of?: string;
	task: number;
	/** The task at the top of the delegation tree this request belongs to. */
	root?: number;
	/** Provenance resolved by the daemon from the owning conversation (so multi-agent UIs can show and group requests). */
	session?: string;
	folder?: string;
	branch?: string;
	title?: string;
	tool: string;
	summary: string;
	/** Structured breakdown of `summary` for readable dialogs, cards, TUI, and notifications. */
	details?: ApprovalDetails;
	why: string;
	/** When an unanswered request counts as no. */
	expires: number;
	/** What "always" would cover for the rest of the conversation, e.g. "all home-link tools". Absent: the question is asked every time. */
	remember?: string;
	/** A persistent rule that "Always allow" saves to config so this never asks again across conversations or restarts. */
	persist?: PersistOffer;
	/** What a plain yes already covers, when that is more than this one call ("this conversation"): the dialog then says so, and not "once". */
	holds?: string;
	/**
	 * What `why` warns of, said once more as values: a UI that shows several requests folded up marks
	 * each with these, so that a warning is not something the owner has to unfold a request to see.
	 */
	critical?: boolean;
	tainted?: boolean;
	/**
	 * Values only the owner has and that must not pass through a model: a password, a token. The
	 * owner types them where the question is shown. A yes without them is not a yes.
	 */
	inputs?: Array<{ name: string; label: string; secret?: boolean; optional?: boolean }>;
	/** A choice of a sign-in's (`sign_in`) rather than a permission: the one picked comes back as the input `answer`. */
	choices?: string[];
}

/** One answer an agent offers to its question. */
export interface QuestionOption {
	label: string;
	description?: string;
	/** Local image, video, or audio path inside the agent's workspace, designs, or conversation folder (never a URL). */
	media?: string;
}

export interface ApprovalDecision {
	allow: boolean;
	by: string;
	/** Allowed, and not to be asked again in this conversation. */
	always?: boolean;
	/** Allowed, and saved as a persistent allow rule across all conversations and restarts. */
	persist?: boolean;
	/** What the owner typed for the request's `inputs`. Never published as an event. */
	values?: Record<string, string>;
}

/** Provenance fields attached to an approval request from its owning conversation. */
export type ApprovalContext = Partial<Pick<ApprovalRequest, "session" | "folder" | "branch" | "title">>;

/** Human-in-the-loop gate. Requests are events; anything that can reach the owner may answer them. */
export class Approvals {
	private bus: Bus;
	private log: Logger;
	private timeoutMs: number;
	private open = new Map<string, { req: ApprovalRequest; resolve: (r: ApprovalDecision) => void; timer?: NodeJS.Timeout; refresh: () => void }>();
	private contextFor?: (req: ApprovalRequest) => ApprovalContext | undefined;

	constructor(bus: Bus, log: Logger, timeoutMs: number) {
		this.bus = bus;
		this.log = log;
		this.timeoutMs = timeoutMs;
	}

	/** Supplies conversation provenance (session, folder, branch, title) for every incoming request. */
	setContext(fn: (req: ApprovalRequest) => ApprovalContext | undefined): void {
		this.contextFor = fn;
	}

	/**
	 * Puts a request to the owner. It counts as no after the approval timeout, which protects an
	 * action nobody looked at (pass `timeoutMs: 0` for prompts that stay open until answered or aborted).
	 */
	request(r: Omit<ApprovalRequest, "id" | "expires">, signal?: AbortSignal, opts?: { timeoutMs?: number }): Promise<ApprovalDecision> {
		if (signal?.aborted) return Promise.resolve({ allow: false, by: "aborted", always: false });
		let id: string;
		do id = crypto.randomBytes(4).toString("hex"); while (this.open.has(id));
		const waitMs = opts?.timeoutMs ?? this.timeoutMs;
		const req: ApprovalRequest = { ...r, summary: truncate(r.summary, 1500), details: clipDetails(r.details), id, expires: waitMs > 0 ? Date.now() + waitMs : 0 };
		const ctx = this.contextFor?.(req);
		if (ctx) {
			if (ctx.session && !req.session) req.session = ctx.session;
			if (ctx.folder && !req.folder) req.folder = ctx.folder;
			if (ctx.branch && !req.branch) req.branch = ctx.branch;
			if (ctx.title && !req.title) req.title = ctx.title;
		}
		return new Promise((resolve, reject) => {
			const onAbort = () => finish(false, "aborted");
			const close = () => {
				if (entry.timer) clearTimeout(entry.timer);
				signal?.removeEventListener("abort", onAbort);
				this.open.delete(id);
			};
			const finish = (allow: boolean, by: string, always = false, values?: Record<string, string>, persist = false) => {
				if (this.open.get(id) !== entry) return;
				close();
				const persisted = allow && persist && req.persist !== undefined;
				const remembered = allow && (always || persisted) && req.remember !== undefined;
				// What the owner typed goes to whoever asked, and nowhere else: not into this event.
				try {
					this.bus.publish("approval/decided", { id, allow, by, agent: req.agent, tool: req.tool, always: remembered || undefined, remember: remembered ? req.remember : undefined, persist: persisted ? req.persist : undefined }, { source: "approvals" });
					resolve({ allow, by, always: remembered, ...(persisted ? { persist: true } : {}), values: allow ? values : undefined });
				} catch (error) {
					reject(error);
				}
			};
			const arm = () => {
				if (waitMs <= 0) return undefined;
				const timer = setTimeout(() => finish(false, "timeout"), waitMs);
				timer.unref?.();
				return timer;
			};
			const entry = {
				req,
				resolve: ({ allow, by, always, values, persist }: ApprovalDecision) => finish(allow, by, always, values, persist),
				timer: arm(),
				refresh: () => {
					if (waitMs <= 0) return;
					if (entry.timer) clearTimeout(entry.timer);
					req.expires = Date.now() + waitMs;
					entry.timer = arm();
				},
			};
			this.open.set(id, entry);
			signal?.addEventListener("abort", onAbort, { once: true });
			try {
				this.log.info(`approval ${id} requested: ${req.agent} wants ${req.tool} (${req.why})`);
				this.bus.publish("approval/requested", req, { source: "approvals" });
			} catch (error) {
				close();
				reject(error);
			}
		});
	}

	/** The fields of an open request that a yes has to come with and that `values` does not have. */
	missing(id: string, values?: Record<string, string>): string[] {
		return (this.open.get(id)?.req.inputs ?? []).filter((i) => !i.optional && !String(values?.[i.name] ?? "").trim()).map((i) => i.name);
	}

	/** Returns false when the id is unknown or already answered, or when a yes lacks what the request asks the owner to type. */
	decide(id: string, allow: boolean, by: string, always = false, values?: Record<string, string>, persist = false): boolean {
		const entry = this.open.get(id);
		if (!entry) return false;
		if (allow && this.missing(id, values).length) return false;
		const wanted = new Set((entry.req.inputs ?? []).map((i) => i.name));
		const req = entry.req;
		entry.resolve({ allow, by, always, persist, values: values ? Object.fromEntries(Object.entries(values).filter(([k]) => wanted.has(k)).map(([k, v]) => [k, String(v).trim()])) : undefined });
		// Answering one request gives the owner a fresh window for sibling requests queued behind it
		// (for instance while filling in a secret-input modal).
		if (by !== "timeout" && by !== "aborted" && by !== "shutdown") {
			for (const other of this.open.values()) {
				if (req.root !== undefined ? other.req.root === req.root : other.req.agent === req.agent) other.refresh();
			}
		}
		return true;
	}

	pending(): ApprovalRequest[] {
		return [...this.open.values()].map((e) => e.req);
	}

	denyAll(by: string): void {
		for (const entry of [...this.open.values()]) entry.resolve({ allow: false, by });
	}
}

/** Replaces known secret values in text that leaves the daemon. */
export class Redactor {
	private secrets: string[] = [];
	add(values: Iterable<string | undefined>): void {
		for (const v of values) if (v && v.length >= 8 && !this.secrets.includes(v)) this.secrets.push(v);
		this.secrets.sort((a, b) => b.length - a.length);
	}
	text(s: string): string {
		for (const secret of this.secrets) if (s.includes(secret)) s = s.split(secret).join("[redacted]");
		return s;
	}
	deep<T>(v: T): T {
		if (!this.secrets.length) return v;
		if (typeof v === "string") return this.text(v) as T;
		if (Array.isArray(v)) return v.map((x) => this.deep(x)) as T;
		if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.deep(x)])) as T;
		return v;
	}
}

export const timingSafeEqual = (a: string, b: string) => {
	const ha = crypto.createHash("sha256").update(a).digest();
	const hb = crypto.createHash("sha256").update(b).digest();
	return crypto.timingSafeEqual(ha, hb);
};

/**
 * Windows has no mode bits: who else a file is open to is in its permissions. Undefined when it
 * is the owner's alone (with the system's and the administrators', as everything in a profile is).
 */
function openTo(p: string): string | undefined {
	if (!fs.existsSync(p)) return undefined;
	try {
		const acl = execFileSync(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe"), [p], { encoding: "utf8", timeout: 10_000, windowsHide: true });
		return /\b(Everyone|BUILTIN\\Users|Authenticated Users|NT AUTHORITY\\INTERACTIVE)\b/i.exec(acl)?.[1];
	} catch {
		return undefined;
	}
}

/** Things about a configuration that weaken its defences. Shown by `pine check` and at startup. */
export function audit(cfg: PineConfig): string[] {
	const out: string[] = [];
	const mode = (p: string) => {
		try {
			return fs.statSync(p).mode & 0o777;
		} catch {
			return undefined;
		}
	};
	for (const f of [".env", "auth.json", "models.json", "pine.json"]) {
		if (process.platform === "win32") {
			const who = openTo(path.join(cfg.home, f));
			if (who) out.push(`${f} is readable by ${who}; run: icacls "${path.join(cfg.home, f)}" /inheritance:r /grant:r "%USERNAME%:F"`);
			continue;
		}
		const m = mode(path.join(cfg.home, f));
		if (m !== undefined && m & 0o077) out.push(`${f} is readable by other users (mode ${m.toString(8)}); run: chmod 600 ${path.join(cfg.home, f)}`);
	}
	if (!sandboxAvailable()) out.push(`no sandbox on this machine: ${sandboxMissing()}. An agent in auto or bypass mode works as everywhere, with your rights. An agent set to safe mode gets no shell, runs that events from outside start get none either, and command sources do not run`);
	const homeOpen = process.platform === "win32" ? openTo(cfg.home) : undefined;
	if (homeOpen) out.push(`pine's home is open to ${homeOpen}; move it into your user folder, or run: icacls "${cfg.home}" /inheritance:r /grant:r "%USERNAME%:(OI)(CI)F"`);
	const homeMode = process.platform === "win32" ? undefined : mode(cfg.home);
	if (homeMode !== undefined && homeMode & 0o077) out.push(`pine's home is open to other users (mode ${homeMode.toString(8)}); run: chmod 700 ${cfg.home}`);
	for (const a of Object.values(cfg.agents)) {
		const tools = a.tools ?? ["read", "bash", "edit", "write"];
		const level = levelOf(a);
		if (level !== a.level) out.push(`agent ${a.id}: works in auto mode, with your rights and no sandbox, because this machine has no sandbox and nobody chose a mode for the agent. Set the agent's mode to say what you want`);
		if (!unsandboxed(level) && a.sandbox.network && tools.includes("bash")) out.push(`agent ${a.id}: shell has network access; turn network off or use manual mode if this agent handles untrusted data`);
		if (level === "bypass") out.push(`agent ${a.id}: bypass mode. It never asks, and the agent's shell reaches your whole account and the network`);
		if (a.trustWorkspace) out.push(`agent ${a.id}: trustWorkspace is on; code in ${path.join(a.workspace, ".pi", "extensions")} runs inside the daemon`);
		if (isInside(realish(a.workspace), realish(cfg.home))) out.push(`agent ${a.id}: the workspace contains pine's home directory`);
		if (a.untrusted && a.untrusted.tools.some((t) => ["bash", "write", "edit"].includes(t))) out.push(`agent ${a.id}: runs triggered by untrusted events may use ${a.untrusted.tools.filter((t) => ["bash", "write", "edit"].includes(t)).join(", ")}`);
	}
	for (const x of installedSources(cfg)) out.push(`extension ${x.source} (${x.agent ? `agent ${x.agent}` : "all agents"}): its code runs inside the daemon, with your rights and outside any sandbox`);
	if (cfg.http && !["127.0.0.1", "localhost", "::1"].includes(cfg.http.host)) out.push(`http listens on ${cfg.http.host}; anyone who can reach it and knows the token controls every agent. Prefer loopback plus a tunnel.`);
	for (const [name, h] of Object.entries(cfg.http?.hooks ?? {})) if (!h.secret) out.push(`http hook "${name}" has no secret; anyone who can reach the port can publish ${h.topic}`);
	// A source whose events count as the owner's words: fine for a paired Telegram account, a risk for anything others can feed.
	for (const [where, sources] of [["pine.json", cfg.sources] as const, ...Object.values(cfg.agents).map((a) => [`agent ${a.id}`, a.sources] as const)]) {
		for (const [name, s] of Object.entries(sources)) if (s.trust === "owner" && s.type !== "telegram") out.push(`${where}: what the source "${name}" (${s.type ?? "custom"}) reports is treated as coming from you; whoever can feed it gets an agent's full tool set`);
	}
	// A source type is a program inside the daemon, whoever wrote it. So is a module a single source names with "use".
	for (const [name, file] of Object.entries(cfg.sourceTypes)) out.push(`source type "${name}": ${file} runs inside pine with your rights, outside any sandbox`);
	for (const [where, sources] of [["pine.json", cfg.sources] as const, ...Object.values(cfg.agents).map((a) => [`agent ${a.id}`, a.sources] as const)]) {
		for (const [name, s] of Object.entries(sources)) {
			if (s.use) out.push(`${where}: the source "${name}" runs the module ${s.use} inside pine with your rights, outside any sandbox`);
			if (s.type === "webhook" && s.options.open === true) out.push(`${where}: the webhook source "${name}" has no secret; anyone who can reach the port can make it report`);
			// syslog has no login: without a list of senders, whoever reaches the port writes lines an agent reads.
			if (s.type === "syslog" && !(Array.isArray(s.options.allow) && s.options.allow.length)) out.push(`${where}: the syslog source "${name}" has no list of senders ("allow"); anyone who can reach the port can make it report`);
		}
	}
	for (const r of cfg.routes) if (r.trust === "owner") out.push(`route "${r.name}" treats events on ${r.on.join(", ")} as coming from you; whoever can publish there gets the agent's full tool set`);
	for (const r of cfg.routes) if (r.ask && !cfg.decisions[r.ask.model]) out.push(`route "${r.name}" asks "${r.ask.model}", which is no decision model: it fails on every event until there is one (add_decision_model, or Settings > Models)`);
	for (const [name, d] of Object.entries(cfg.decisions)) if (d.server === "typesafe" && !d.key) out.push(`the decision model "${name}" is at TypeSafe, and pine is not signed in there: it fails until it is (Settings > Models, or: pine login typesafe)`);
	return out;
}
