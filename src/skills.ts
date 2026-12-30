import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadSkillsFromDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";
import { sizeText } from "./cleanup.ts";
import { type AgentConfig, agentSkillsDir, conversationsDir, globalSkillsDir, mainAgentId, PINE_ROOT, type PineConfig } from "./config.ts";
import { hasCatalogOrigin } from "./catalog-sync.ts";
import { listExtensions } from "./extensions.ts";
import { isInside, realish, skillFolders } from "./security.ts";
import { safeName, truncate } from "./util.ts";
import { git } from "./workspace-view.ts";
import { validateBaseRef } from "./worktrees.ts";

/**
 * Skills: what an agent knows how to do, written down. A skill is a folder with a SKILL.md (a
 * name, a line on when to use it, and the instructions) and whatever files those instructions
 * refer to. The agent sees name and line in its prompt and reads the rest when a task calls for it.
 *
 * Like event sources and MCP servers, a skill is for one conversation, for one agent or for all
 * agents. Unlike them it needs no entry in a configuration file: where the folder lies says whom
 * it is for.
 *
 *   <home>/skills/<name>/                                 all agents
 *   <home>/agents/<id>/skills/<name>/                     that agent, in all its conversations
 *   <home>/agents/<id>/conversations/<session>/skills/<name>/   that one conversation
 *
 * All three lie in pine's home, where an agent can read its own but write nothing: a skill is
 * part of an agent's instructions, and is written by pine when a tool asks for it. Such a skill
 * stays as it was written.
 *
 * The other kind is a skill folder: a folder in the agent's workspace, listed under `skills` in
 * its agent.json, whose skills the agent keeps itself as files (`add_skill` with a folder, or the
 * owner's own entry). Where a folder lies decides which kind it is (`skillFolders` in src/security.ts): in
 * the workspace the agent writes it, anywhere else it only reads it. What it writes itself is
 * guarded like its memory once a conversation has read outside content (`Roots.ownDirs`).
 */
export type SkillScope = "local" | "agent" | "global";

export interface SkillInfo {
	name: string;
	description: string;
	scope: SkillScope;
	dir: string;
	/** Put there by pine's tools, so the tools may also replace and remove it. The owner's own folders (`skills` in a configuration file) are not. */
	managed: boolean;
	/** In a skill folder of the agent's: it lies in the agent's workspace, and the agent changes it by editing its files. */
	own?: boolean;
	/** The skill folder it is in, when it is in one. */
	folder?: string;
	/** Resolved owning folder root (for symlink containment checks). */
	rootDir?: string;
	/** The installed extension that brought this skill, when it came from an extension package. */
	fromExtension?: string;
	/** Loaded from the standard cross-tool user directory (~/.agents/skills). */
	standard?: boolean;
	/** Loaded from an opened project folder (.agents/skills or .claude/skills). */
	project?: boolean;
	/** Built-in skill bundled with pine itself (read-only, e.g. catalog-sync). */
	bundled?: boolean;
	/** When a global skill applies only to a subset of agents (e.g. another agent disabled standardSkills). */
	agents?: string[];
	/** Optional argument hint from SKILL.md frontmatter (`argument-hint:`), shown in `/skill:` autocomplete. */
	argumentHint?: string;
	/** True when SKILL.md sets `disable-model-invocation: true` (invoked manually via `/skill:`). */
	disableModelInvocation?: boolean;
}

const MAX_TEXT = 40_000;
const MAX_FILES = 2000;
const MAX_BYTES = 256 * 1024 * 1024;
const COPY_CHUNK = 256 * 1024;

export const SKILL_LIMITS = { text: MAX_TEXT, files: MAX_FILES, bytes: MAX_BYTES } as const;

const limitText = (n: number) => (n >= 1024 * 1024 && n % (1024 * 1024) === 0 ? `${n / (1024 * 1024)} MB` : sizeText(n));

export const localSkillsDir = (agent: AgentConfig, session: string) => path.join(conversationsDir(agent), safeName(session), "skills");

/** Built-in skills shipped with pine itself (`<PINE_ROOT>/skills`). */
export const bundledSkillsDir = () => path.join(PINE_ROOT, "skills");

/** Bundled skill directories active for an agent (currently `catalog-sync` when the agent or any agent for main has an `origin.json`). */
export function bundledSkillDirsFor(cfg: PineConfig, agent: AgentConfig): string[] {
	const dir = bundledSkillsDir();
	if (!fs.existsSync(dir)) return [];
	if (hasCatalogOrigin(agent)) return [dir];
	if (agent.id === mainAgentId(cfg) && Object.values(cfg.agents).some(hasCatalogOrigin)) return [dir];
	return [];
}

/** Standard cross-tool user skill directory (`~/.agents/skills`), overridable via PINE_STANDARD_SKILLS_DIR for tests. */
export function standardUserSkillsDir(): string {
	const env = process.env.PINE_STANDARD_SKILLS_DIR;
	if (env !== undefined) return env;
	return path.join(os.homedir(), ".agents", "skills");
}

/** Standard project skill directories inside an opened folder (`.agents/skills`, `.claude/skills`), contained inside `folder`. */
export function projectSkillDirs(folder?: string): string[] {
	if (!folder || !fs.existsSync(folder)) return [];
	const root = realish(folder);
	return [path.join(folder, ".agents", "skills"), path.join(folder, ".claude", "skills")].filter((d) => fs.existsSync(d) && isInside(root, realish(d)));
}

/** Reject symlinked external skill targets that reach into pine's home, pine's code, or any agent's workspace. */
function safeStandardTarget(cfg: PineConfig, targetReal: string): boolean {
	if (isInside(realish(cfg.home), targetReal)) return false;
	if (isInside(realish(PINE_ROOT), targetReal)) return false;
	if (Object.values(cfg.agents).some((a) => isInside(realish(a.workspace), targetReal))) return false;
	return true;
}

/** The folders an agent's session reads skills from, beyond what its configuration names. */
export function skillDirs(cfg: PineConfig, agent: AgentConfig, session: string): string[] {
	return [globalSkillsDir(cfg), ...(session === "main" ? [] : [localSkillsDir(agent, session)])].filter((d) => fs.existsSync(d));
}

const MAX_ARGUMENT_HINT = 320;

/** Optional `argument-hint:` field from a SKILL.md YAML header, for `/skill:` autocomplete. */
function argumentHintFromText(text: string): string | undefined {
	const head = text.slice(0, 4000);
	const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(head)?.[1];
	if (!fm) return undefined;
	const line = /^argument-hint\s*:\s*(.+)$/m.exec(fm)?.[1]?.trim();
	if (!line) return undefined;
	const hint = line.replace(/^["']|["']$/g, "").trim();
	if (!hint) return undefined;
	if (hint.length <= MAX_ARGUMENT_HINT) return hint;
	// Avoid slicing mid-bracket (`[--flag <a|b>]`), which breaks structured option parsing.
	const cut = hint.slice(0, MAX_ARGUMENT_HINT);
	let depthSq = 0;
	let depthAn = 0;
	let lastSafe = -1;
	for (let i = 0; i < cut.length; i++) {
		const ch = cut[i];
		if (ch === "[") depthSq++;
		else if (ch === "]" && depthSq > 0) depthSq--;
		else if (ch === "<") depthAn++;
		else if (ch === ">" && depthAn > 0) depthAn--;
		else if (/\s/.test(ch) && depthSq === 0 && depthAn === 0) lastSafe = i;
	}
	if (depthSq === 0 && depthAn === 0 && /\s/.test(hint[MAX_ARGUMENT_HINT])) return cut.trim() || undefined;
	return (lastSafe > 0 ? cut.slice(0, lastSafe) : cut).trim() || undefined;
}

function argumentHintOf(filePath: string): string | undefined {
	try {
		return argumentHintFromText(fs.readFileSync(filePath, "utf8"));
	} catch {
		return undefined;
	}
}

const toSkillInfo = (s: { name: string; description: string; baseDir: string; filePath: string; disableModelInvocation?: boolean }, scope: SkillScope, managed: boolean, extra: Partial<SkillInfo> = {}): SkillInfo => {
	const argumentHint = argumentHintOf(s.filePath);
	return {
		name: s.name,
		description: s.description,
		scope,
		dir: extra.dir ?? s.baseDir,
		managed,
		...(extra.own ? { own: true, folder: extra.folder } : {}),
		...(extra.fromExtension ? { fromExtension: extra.fromExtension } : {}),
		...(extra.standard ? { standard: true } : {}),
		...(extra.project ? { project: true } : {}),
		...(extra.bundled ? { bundled: true } : {}),
		...(extra.agents ? { agents: extra.agents } : {}),
		...(argumentHint ? { argumentHint } : {}),
		...(s.disableModelInvocation ? { disableModelInvocation: true } : {}),
	};
};

const read = (dir: string, scope: SkillScope, managed: boolean, own = false): SkillInfo[] => {
	if (!fs.existsSync(dir)) return [];
	const root = realish(dir);
	return loadSkillsFromDir({ dir, source: scope })
		.skills.filter((s) => isInside(root, realish(s.filePath)))
		.map((s) => ({ ...toSkillInfo(s, scope, managed, own ? { own: true, folder: dir } : {}), rootDir: root }));
};

/** Read skills from `~/.agents/skills`, allowing owner-placed symlinks to safe external skill directories. */
function readStandardUser(cfg: PineConfig, dir: string, scope: SkillScope, extra: Partial<SkillInfo> = {}): SkillInfo[] {
	if (!dir || !fs.existsSync(dir)) return [];
	const dirReal = realish(dir);
	const dirSafe = safeStandardTarget(cfg, dirReal);
	const out: SkillInfo[] = [];
	for (const s of loadSkillsFromDir({ dir, source: scope }).skills) {
		const fileReal = realish(s.filePath);
		const baseReal = realish(s.baseDir);
		const rootDir = isInside(dirReal, fileReal) ? (dirSafe ? dirReal : undefined) : isInside(baseReal, fileReal) && safeStandardTarget(cfg, baseReal) ? baseReal : undefined;
		if (!rootDir) continue;
		out.push({ ...toSkillInfo(s, scope, false, { standard: true, ...extra }), rootDir });
	}
	return out;
}

/** Listing and sandbox setup must agree on which project skills stay inside their roots. */
function projectSkills(dir: string, projectRoot: string) {
	return loadSkillsFromDir({ dir, source: "local" }).skills.flatMap((skill) => {
		const file = realish(skill.filePath);
		const rootDir = realish(skill.baseDir);
		return isInside(projectRoot, file) && isInside(rootDir, file) ? [{ skill, rootDir }] : [];
	});
}

/** Standard skill scan directories and validated read roots for one agent session. */
export function standardSkillPaths(cfg: PineConfig, agent: AgentConfig, folder?: string): { userDir?: string; projectDirs: string[]; ownedRoots: string[]; sandboxReadRoots: string[] } {
	if (!agent.standardSkills) return { projectDirs: [], ownedRoots: [], sandboxReadRoots: [] };
	const userDir = standardUserSkillsDir();
	const userSafe = Boolean(userDir && fs.existsSync(userDir) && safeStandardTarget(cfg, realish(userDir)));
	const userSkills = userSafe ? readStandardUser(cfg, userDir, "global") : [];
	const userRoots = [...new Set([...(userSafe ? [realish(userDir)] : []), ...userSkills.map((s) => s.rootDir!).filter(Boolean)])];
	const projDirs = projectSkillDirs(folder);
	const projectRoot = folder && realish(folder);
	const projRoots = projectRoot ? projDirs.flatMap((dir) => projectSkills(dir, projectRoot).map((s) => s.rootDir)) : [];
	return {
		...(userSafe ? { userDir } : {}),
		projectDirs: projDirs,
		ownedRoots: [...new Set([...userRoots, ...projRoots])],
		sandboxReadRoots: userRoots,
	};
}

interface Folder {
	dir: string;
	scope: SkillScope;
	managed: boolean;
	/** A skill folder of the agent that is asked about: it writes there. */
	own?: boolean;
	/** Standard user dir (`~/.agents/skills`) where owner symlinks to safe external dirs are allowed. */
	standard?: boolean;
	/** Opened project root when `dir` is `.agents/skills` or `.claude/skills` inside a project folder. */
	projectRoot?: string;
	/** Built-in skill folder shipped with pine itself. */
	bundled?: boolean;
}

const globalFolders = (cfg: PineConfig): Folder[] => [
	{ dir: globalSkillsDir(cfg), scope: "global", managed: true },
	...cfg.skills.filter((d) => realish(d) !== realish(globalSkillsDir(cfg))).map((dir) => ({ dir, scope: "global" as const, managed: false })),
];

const agentFolders = (agent: AgentConfig): Folder[] => [{ dir: agentSkillsDir(agent), scope: "agent", managed: true }, ...agent.skills.map((dir) => ({ dir, scope: "agent" as const, managed: false }))];

/** The folders one conversation of an agent takes skills from, the nearest first. Which of them the agent writes itself is said with each. */
const foldersOf = (cfg: PineConfig, agent: AgentConfig, session: string, folder?: string): Folder[] => {
	const mine = skillFolders(cfg, agent);
	const userDir = agent.standardSkills ? standardUserSkillsDir() : "";
	const projRoot = agent.standardSkills && folder ? realish(folder) : undefined;
	const project: Folder[] = projRoot ? projectSkillDirs(folder).map((dir) => ({ dir, scope: "local" as const, managed: false, projectRoot: projRoot })) : [];
	const standard: Folder[] = userDir && fs.existsSync(userDir) ? [{ dir: userDir, scope: "global" as const, managed: false, standard: true }] : [];
	const bundled: Folder[] = bundledSkillDirsFor(cfg, agent).map((dir) => ({ dir, scope: "global" as const, managed: false, bundled: true }));
	return [
		...(session === "main" ? [] : [{ dir: localSkillsDir(agent, session), scope: "local" as const, managed: true }]),
		...project,
		...agentFolders(agent),
		...globalFolders(cfg),
		...standard,
		...bundled,
	].map((f) => (!f.managed && !f.standard && !f.projectRoot && !f.bundled && mine.includes(realish(f.dir)) ? { ...f, own: true } : f));
};

/** Earlier folders take precedence. Keep the first entry without scanning the list again for each skill. */
function firstBy<T>(items: T[], key: (item: T) => string): T[] {
	const seen = new Set<string>();
	return items.filter((item) => {
		const k = key(item);
		if (seen.has(k)) return false;
		seen.add(k);
		return true;
	});
}

const MAX_REF_SKILL_BYTES = 256 * 1024;
const MAX_REF_BATCH_BYTES = 1_500_000;

/** Parse `git cat-file --batch` stdout into a sha -> utf8 blob map. */
function parseBatchBlobs(raw: Buffer): Map<string, string> {
	const out = new Map<string, string>();
	let pos = 0;
	while (pos < raw.length) {
		const nl = raw.indexOf(0x0a, pos);
		if (nl === -1) break;
		const header = raw.subarray(pos, nl).toString("utf8");
		pos = nl + 1;
		const parts = header.split(" ");
		if (parts.length < 3 || parts[1] !== "blob") continue;
		const size = Number(parts[2]);
		if (!Number.isFinite(size) || size < 0 || pos + size > raw.length) break;
		out.set(parts[0], raw.subarray(pos, pos + size).toString("utf8"));
		pos += size + 1;
	}
	return out;
}

/**
 * Read project skills (`.agents/skills`, `.claude/skills`) from a git ref without creating a
 * worktree (used by unsent worktree drafts so autocomplete matches the chosen base ref instead of
 * a stale local checkout). Returns `undefined` when `folder` is not a git repo or `ref` cannot be
 * resolved so callers fall back to the working tree.
 */
async function projectSkillsAtRef(folder: string, ref: string): Promise<SkillInfo[] | undefined> {
	let wantedBase: string;
	try {
		wantedBase = validateBaseRef(ref);
	} catch {
		return undefined;
	}
	const f = realish(folder);
	const topRes = await git(f, ["rev-parse", "--path-format=absolute", "--show-toplevel"]);
	if (topRes.code !== 0 || !topRes.out.trim()) return undefined;
	const top = realish(topRes.out.trim());
	if (!isInside(top, f)) return undefined;
	let resolved = await git(top, ["rev-parse", "--verify", "--quiet", `refs/heads/${wantedBase}^{commit}`]);
	if (resolved.code !== 0) resolved = await git(top, ["rev-parse", "--verify", "--quiet", `refs/remotes/${wantedBase}^{commit}`]);
	if (resolved.code !== 0) resolved = await git(top, ["rev-parse", "--verify", "--quiet", `${wantedBase}^{commit}`]);
	const commit = resolved.out.trim();
	if (resolved.code !== 0 || !commit) return undefined;

	const sub = path.relative(top, f).split(path.sep).filter(Boolean).join("/");
	const roots = [".agents/skills", ".claude/skills"].map((rel) => (sub ? `${sub}/${rel}` : rel));
	const ls = await git(top, ["ls-tree", "-r", "-l", "-z", "--full-tree", commit, "--", ...roots]);
	if (ls.code !== 0) return undefined;
	if (!ls.out) return [];

	const allEntries: Array<{ repoPath: string; sha: string; size: number }> = [];
	for (const line of ls.out.split("\0")) {
		if (!line) continue;
		const tab = line.indexOf("\t");
		if (tab === -1) continue;
		const meta = line.slice(0, tab).trim().split(/\s+/);
		if (meta.length < 4) continue;
		const [mode, type, sha, sizeRaw] = meta;
		if (type !== "blob" || (mode !== "100644" && mode !== "100755")) continue;
		const size = Number(sizeRaw);
		if (!Number.isFinite(size) || size < 0) continue;
		allEntries.push({ repoPath: line.slice(tab + 1), sha, size });
	}
	if (!allEntries.length) return [];

	const candidates: Array<{ repoPath: string; sha: string; size: number }> = [];
	for (const root of roots) {
		const prefix = `${root}/`;
		const rootEntries: Array<{ rel: string; repoPath: string; sha: string; size: number }> = [];
		for (const e of allEntries) {
			if (!e.repoPath.startsWith(prefix)) continue;
			const rel = e.repoPath.slice(prefix.length);
			const segs = rel.split("/");
			if (segs.some((s) => !s || s.startsWith(".") || s === "node_modules")) continue;
			rootEntries.push({ rel, repoPath: e.repoPath, sha: e.sha, size: e.size });
		}
		if (!rootEntries.length) continue;
		const dirsWithSkillMd = new Set<string>();
		for (const e of rootEntries) {
			const segs = e.rel.split("/");
			if (segs.at(-1) === "SKILL.md") dirsWithSkillMd.add(segs.slice(0, -1).join("/"));
		}
		const hasAncestorSkillDir = (segs: string[]) => {
			if (dirsWithSkillMd.has("")) return true;
			for (let k = 1; k < segs.length - 1; k++) {
				if (dirsWithSkillMd.has(segs.slice(0, k).join("/"))) return true;
			}
			return false;
		};
		for (const e of rootEntries) {
			const segs = e.rel.split("/");
			const file = segs.at(-1)!;
			const dirKey = segs.slice(0, -1).join("/");
			if (dirsWithSkillMd.has("")) {
				if (dirKey !== "" || file !== "SKILL.md") continue;
			} else if (file === "SKILL.md") {
				if (hasAncestorSkillDir(segs)) continue;
			} else if (!(segs.length === 1 && file.endsWith(".md"))) {
				continue;
			}
			if (e.size > MAX_REF_SKILL_BYTES) continue;
			candidates.push({ repoPath: e.repoPath, sha: e.sha, size: e.size });
		}
	}
	if (!candidates.length) return [];

	const shas: string[] = [];
	const seenSha = new Set<string>();
	let batchBytes = 0;
	for (const c of candidates) {
		if (seenSha.has(c.sha)) continue;
		if (batchBytes + c.size > MAX_REF_BATCH_BYTES) continue;
		seenSha.add(c.sha);
		shas.push(c.sha);
		batchBytes += c.size;
	}
	if (!shas.length) return [];

	const cat = await git(top, ["cat-file", "--batch"], { stdin: `${shas.join("\n")}\n` });
	if (cat.code !== 0) return undefined;
	const blobs = parseBatchBlobs(cat.raw);

	const skills: SkillInfo[] = [];
	for (const c of candidates) {
		const raw = blobs.get(c.sha);
		if (raw === undefined) continue;
		let frontmatter: Record<string, unknown>;
		try {
			({ frontmatter } = parseFrontmatter<Record<string, unknown>>(raw));
		} catch {
			continue;
		}
		const description = frontmatter.description;
		if (typeof description !== "string" || description.trim() === "") continue;
		const dirPosix = path.posix.dirname(c.repoPath);
		const name = typeof frontmatter.name === "string" && frontmatter.name ? frontmatter.name : path.posix.basename(dirPosix);
		const argumentHint = argumentHintFromText(raw);
		const disableModelInvocation = frontmatter["disable-model-invocation"] === true;
		skills.push({
			name,
			description,
			scope: "local",
			dir: path.join(top, ...dirPosix.split("/")),
			managed: false,
			project: true,
			...(argumentHint ? { argumentHint } : {}),
			...(disableModelInvocation ? { disableModelInvocation: true } : {}),
		});
	}
	return skills;
}

function readSkillFolder(cfg: PineConfig, f: Folder): SkillInfo[] {
	if (f.standard) return readStandardUser(cfg, f.dir, f.scope);
	if (f.projectRoot) return projectSkills(f.dir, f.projectRoot).map(({ skill, rootDir }) => ({ ...toSkillInfo(skill, "local", false, { project: true }), rootDir }));
	if (f.bundled) return read(f.dir, f.scope, false).map((s) => ({ ...s, bundled: true }));
	return read(f.dir, f.scope, f.managed, f.own);
}

/** The skills one conversation of an agent has, the nearest first: its own, project, the agent's, global, standard. */
export function listSkills(cfg: PineConfig, agent: AgentConfig, session: string, folder?: string): SkillInfo[] {
	return firstBy(foldersOf(cfg, agent, session, folder).flatMap((f) => readSkillFolder(cfg, f)), (s) => s.name);
}

function listSkillsWithProject(cfg: PineConfig, agent: AgentConfig, session: string, project: SkillInfo[]): SkillInfo[] {
	const folders = foldersOf(cfg, agent, session);
	const local = session === "main" ? [] : folders.slice(0, 1).flatMap((f) => readSkillFolder(cfg, f));
	const rest = (session === "main" ? folders : folders.slice(1)).flatMap((f) => readSkillFolder(cfg, f));
	return firstBy([...local, ...project, ...rest], (s) => s.name);
}

/** A SKILL.md that pine leaves out, so that its skill is in nobody's list. */
export interface UnreadSkill {
	file: string;
	/** What is wrong with it, in words that say what to change. */
	why: string;
	scope: SkillScope;
	/** In one of pine's own skill folders: written again with add_skill. */
	managed: boolean;
	agent?: string;
	session?: string;
}

/**
 * Why a file was left out. Only the first line of what the parser said: the lines after it quote
 * the file. Its line numbers count from the line under the opening `---`, so one is added.
 */
function whyUnread(message: string): string {
	const said = message.split("\n")[0].replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/:\s*$/, "").trim();
	if (said === "description is required") return 'its header has no "description"';
	if (/^E[A-Z]+:/.test(said)) return `it cannot be opened (${said.split(":")[0]})`;
	return `its header is not valid YAML: ${truncate(said.replace(/at line (\d+)/, (_m, n) => `at line ${Number(n) + 1}`), 160)}`;
}

/** The skill files of one folder that are there and are left out. pi says why; nothing else would. */
function unreadIn(f: Folder, cfg?: PineConfig): UnreadSkill[] {
	if (!fs.existsSync(f.dir)) return [];
	const root = f.projectRoot ?? realish(f.dir);
	const allowed = (filePath: string) => {
		const fileReal = realish(filePath);
		if (f.standard && cfg) {
			if (isInside(root, fileReal)) return safeStandardTarget(cfg, root);
			const baseReal = realish(path.dirname(filePath));
			return isInside(baseReal, fileReal) && safeStandardTarget(cfg, baseReal);
		}
		return isInside(root, fileReal);
	};
	const { skills, diagnostics } = loadSkillsFromDir({ dir: f.dir, source: f.scope });
	if (!diagnostics.length) return [];
	const loaded = new Set(skills.filter((s) => allowed(s.filePath)).map((s) => s.filePath));
	const out = new Map<string, UnreadSkill>();
	for (const d of diagnostics) {
		if (!d.path || path.basename(d.path) !== "SKILL.md" || loaded.has(d.path) || out.has(d.path)) continue;
		if (!allowed(d.path)) continue;
		out.set(d.path, { file: d.path, why: whyUnread(d.message), scope: f.scope, managed: f.managed });
	}
	return [...out.values()];
}

const once = (list: UnreadSkill[]) => firstBy(list, (s) => `${s.agent ?? ""}\0${s.file}`).sort((a, b) => a.file.localeCompare(b.file));

/** The skill files one conversation should have and does not. */
export const unreadSkills = (cfg: PineConfig, agent: AgentConfig, session: string, folder?: string): UnreadSkill[] => once(foldersOf(cfg, agent, session, folder).flatMap((f) => unreadIn(f, cfg)));

/** Every skill file pine leaves out, with whom it was for: for the owner. */
export function allUnreadSkills(cfg: PineConfig): UnreadSkill[] {
	const userDir = standardUserSkillsDir();
	const userFolder: Folder | undefined = userDir && fs.existsSync(userDir) ? { dir: userDir, scope: "global", managed: false, standard: true } : undefined;
	const standardGlobal = cfg.defaults.standardSkills && userFolder ? unreadIn(userFolder, cfg) : [];
	const perAgent = Object.values(cfg.agents).flatMap((a) => [
		...agentFolders(a).flatMap((f) => unreadIn(f, cfg)).map((s) => ({ ...s, agent: a.id })),
		...(!cfg.defaults.standardSkills && a.standardSkills && userFolder ? unreadIn({ ...userFolder, scope: "agent" }, cfg).map((s) => ({ ...s, agent: a.id })) : []),
		...(fs.existsSync(conversationsDir(a)) ? fs.readdirSync(conversationsDir(a)) : []).flatMap((session) => unreadIn({ dir: localSkillsDir(a, session), scope: "local", managed: true }, cfg).map((s) => ({ ...s, agent: a.id, session }))),
	]);
	return once([...globalFolders(cfg).flatMap((f) => unreadIn(f, cfg)), ...standardGlobal, ...perAgent]);
}

/** How many unread files are named one by one to an agent; the rest are counted. */
const NAMED_UNREAD = 25;

/** What an agent is told about the skill files it does not get: which, why, and whose they are to fix. */
export function unreadText(list: UnreadSkill[], workspace: string): string {
	const mine = realish(workspace);
	const whose = (s: UnreadSkill) => (isInside(mine, realish(s.file)) ? "in your workspace: fix it" : s.managed ? "write it again with add_skill under the same name" : "not yours to write: tell your owner");
	const lines = list.slice(0, NAMED_UNREAD).map((s) => `- ${s.file}: ${s.why} (${whose(s)})`);
	if (list.length > NAMED_UNREAD) lines.push(`- and ${list.length - NAMED_UNREAD} more`);
	const many = list.length > 1;
	return `pine cannot load ${list.length} skill file${many ? "s" : ""}, so ${many ? "those skills are" : "that skill is"} missing from your skills. Tell your owner, and fix what you may:\n${lines.join("\n")}\nA SKILL.md starts with a line ---, then name: and description: (the description in double quotes), then ---. A fixed skill is in your list once this conversation's session starts again; until then read the file itself.`;
}

/**
 * Every skill that one of a scope would stand beside: for a conversation what it sees, for an
 * agent also what its other conversations have, for all agents everything there is. A name is
 * used once among those, so that no conversation ever has two skills of one name.
 */
export function skillsBeside(cfg: PineConfig, agent: AgentConfig, scope: SkillScope, session: string): SkillInfo[] {
	const locals = (a: AgentConfig) => (fs.existsSync(conversationsDir(a)) ? fs.readdirSync(conversationsDir(a)).flatMap((s) => read(path.join(conversationsDir(a), s, "skills"), "local", true)) : []);
	if (scope === "local") return listSkills(cfg, agent, session);
	if (scope === "agent") return [...locals(agent), ...listSkills(cfg, agent, "main")];
	return Object.values(cfg.agents).flatMap((a) => [...locals(a), ...listSkills(cfg, a, "main")]);
}

/** Every skill there is, with whom it is for: for whoever looks at the whole setup. */
export function allSkills(cfg: PineConfig): Array<SkillInfo & { agent?: string; session?: string }> {
	const userDir = standardUserSkillsDir();
	const agentList = Object.values(cfg.agents);
	const enabledIds = agentList.filter((a) => a.standardSkills).map((a) => a.id);
	const standardGlobal = cfg.defaults.standardSkills && enabledIds.length > 0 && userDir ? readStandardUser(cfg, userDir, "global", enabledIds.length < agentList.length ? { agents: enabledIds } : {}) : [];
	const bundledAgentIds = agentList.filter((a) => bundledSkillDirsFor(cfg, a).length > 0).map((a) => a.id);
	const bundledGlobal =
		bundledAgentIds.length > 0 && fs.existsSync(bundledSkillsDir())
			? read(bundledSkillsDir(), "global", false).map((s) => ({
					...s,
					bundled: true,
					...(bundledAgentIds.length < agentList.length ? { agents: bundledAgentIds } : {}),
				}))
			: [];
	const globalRaw = [...globalFolders(cfg).flatMap((f) => read(f.dir, f.scope, f.managed)), ...standardGlobal, ...bundledGlobal];
	const global = firstBy(globalRaw, (s) => s.name);
	const perAgent = agentList.flatMap((a) => {
		const mine = new Set(a.skills.length ? skillFolders(cfg, a) : []);
		const ownRaw = [
			...agentFolders(a).flatMap((f) => read(f.dir, f.scope, f.managed, !f.managed && mine.has(realish(f.dir)))),
			...(!cfg.defaults.standardSkills && a.standardSkills && userDir ? readStandardUser(cfg, userDir, "agent") : []),
		];
		const own = firstBy(ownRaw, (s) => s.name).map((s) => ({ ...s, agent: a.id }));
		const locals = (fs.existsSync(conversationsDir(a)) ? fs.readdirSync(conversationsDir(a)) : []).flatMap((session) => read(path.join(conversationsDir(a), session, "skills"), "local", true).map((s) => ({ ...s, agent: a.id, session })));
		return [...own, ...locals];
	});
	return [...global, ...perAgent];
}

/** Skills brought by installed extensions: for one agent, or for the whole setup when `agent` is omitted. */
export async function extensionSkills(cfg: PineConfig, agent?: AgentConfig): Promise<Array<SkillInfo & { agent?: string }>> {
	const exts = (await listExtensions(cfg, agent)).filter((x) => !x.problem && x.load.skills.length);
	// Agent-scoped extensions before global ones, matching local -> agent -> global precedence.
	exts.sort((a, b) => (a.scope === b.scope ? 0 : a.scope === "agent" ? -1 : 1));
	const out: Array<SkillInfo & { agent?: string }> = [];
	for (const x of exts) {
		for (const p of x.load.skills) {
			if (!fs.existsSync(p)) continue;
			const isFile = fs.statSync(p).isFile();
			const found = isFile
				? loadSkillsFromDir({ dir: path.dirname(p), source: x.scope }).skills.filter((s) => realish(s.filePath) === realish(p))
				: loadSkillsFromDir({ dir: p, source: x.scope }).skills;
			for (const s of found) {
				out.push({ ...toSkillInfo(s, x.scope, false, { dir: isFile ? s.filePath : s.baseDir, fromExtension: x.name }), ...(x.agent ? { agent: x.agent } : {}) });
			}
		}
	}
	return out;
}

/** The skills one conversation of an agent has, including those brought by installed extensions. */
export async function listAllSkills(cfg: PineConfig, agent: AgentConfig, session: string, folder?: string): Promise<SkillInfo[]> {
	const out = [...listSkills(cfg, agent, session, folder), ...(await extensionSkills(cfg, agent))];
	return firstBy(out, (s) => s.name);
}

/**
 * The skills active for one conversation for autocomplete: standalone skills in precedence order
 * (local -> project -> agent -> global -> standard), plus distinct installed extension packs under
 * their own namespaces.
 */
export async function conversationSkills(cfg: PineConfig, agent: AgentConfig, session: string, folder?: string, ref?: string): Promise<Array<SkillInfo & { agent?: string; session?: string }>> {
	const refProject = agent.standardSkills && folder && ref ? await projectSkillsAtRef(folder, ref) : undefined;
	const raw = refProject !== undefined ? listSkillsWithProject(cfg, agent, session, refProject) : listSkills(cfg, agent, session, folder);
	const base = raw.map((s) =>
		s.scope === "local" ? { ...s, agent: agent.id, session } : s.scope === "agent" ? { ...s, agent: agent.id } : s,
	);
	const ext = firstBy(await extensionSkills(cfg, agent), (s) => `${(s.fromExtension ?? "").toLowerCase()}\0${s.name}`);
	return [...base, ...ext];
}

/** Every skill there is, including those brought by installed extensions, with whom each is for. */
export async function allSkillsWithExtensions(cfg: PineConfig): Promise<Array<SkillInfo & { agent?: string; session?: string }>> {
	const base = allSkills(cfg);
	const ext = await extensionSkills(cfg);
	// Only extension skills carry fromExtension. Keep distinct packs even if they share a skill name.
	return [...base, ...firstBy(ext, (s) => JSON.stringify([s.name, s.scope, s.agent, s.fromExtension]))];
}

/**
 * Extract `/skill:<target>` invocations outside fenced code blocks and inline backtick spans,
 * in order of appearance. Skips unfinished namespaces ending in `:` and path-like tokens with `/`.
 */
function extractSkillTargets(text: string): string[] {
	const targets: string[] = [];
	let inFence = false;
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trimStart();
		if (trimmed.startsWith("```") && !trimmed.slice(3).includes("```")) {
			inFence = !inFence;
			continue;
		}
		if (inFence) continue;
		// Strip inline backtick spans on this line so code examples like `` `/skill:foo` `` are ignored.
		let plain = "";
		let i = 0;
		while (i < line.length) {
			if (line[i] === "`") {
				let n = 0;
				while (i + n < line.length && line[i + n] === "`") n++;
				const close = line.indexOf("`".repeat(n), i + n);
				if (close >= 0) {
					plain += " ";
					i = close + n;
					continue;
				}
				// Unclosed backtick: treat the rest of the line as code.
				break;
			}
			plain += line[i++];
		}
		for (const m of plain.matchAll(/(?:^|\s)\/skill:([^\s]+)/gi)) {
			const raw = m[1];
			if (raw.includes("/") || raw.endsWith(":")) continue;
			const clean = raw.replace(/[.,;!?)}\]]+$/, "");
			if (!clean || clean.endsWith(":")) continue;
			targets.push(clean);
		}
	}
	return targets;
}

/**
 * Expand one or more direct owner `/skill:<name>` or `/skill:<pack>:<name>` invocations (at the
 * start of the prompt or inline) into skill instruction blocks for the model. Returns `undefined`
 * when no known active skill is invoked (leaving the prompt unchanged). Rejects any symlink
 * escaping a skill's own directory.
 */
export async function expandSkillPrompt(cfg: PineConfig, agent: AgentConfig, session: string, text: string, folder?: string): Promise<string | undefined> {
	if (!/\/skill:/i.test(text)) return undefined;
	const targets = extractSkillTargets(text);
	if (!targets.length) return undefined;

	let exts: SkillInfo[] | undefined;
	let local: SkillInfo[] | undefined;
	const seenFiles = new Set<string>();
	const blocks: string[] = [];

	for (const target of targets) {
		const colon = target.indexOf(":");
		let found: SkillInfo | undefined;
		if (colon >= 0) {
			const extQ = target.slice(0, colon).toLowerCase();
			const nameQ = target.slice(colon + 1);
			if (!nameQ) continue;
			exts ??= await extensionSkills(cfg, agent);
			found = exts.find((s) => s.fromExtension?.toLowerCase() === extQ && s.name === nameQ);
			if (!found) {
				const prefixMatches = exts.filter((s) => s.fromExtension?.toLowerCase().startsWith(extQ) && s.name === nameQ);
				if (prefixMatches.length === 1) found = prefixMatches[0];
			}
		} else {
			local ??= listSkills(cfg, agent, session, folder);
			found = local.find((s) => s.name === target);
			if (!found) {
				exts ??= await extensionSkills(cfg, agent);
				found = exts.find((s) => s.name === target);
			}
		}
		if (!found) continue;

		const isFile = found.dir.endsWith(".md");
		const file = isFile ? found.dir : path.join(found.dir, "SKILL.md");
		const dirRoot = found.rootDir ?? (found.folder ? realish(found.folder) : realish(isFile ? path.dirname(found.dir) : found.dir));
		if (!fs.existsSync(file)) continue;
		const resolvedFile = realish(file);
		// Guard against both file and directory symlinks inside a skill folder escaping to arbitrary files.
		if (!isInside(dirRoot, resolvedFile)) continue;
		if (seenFiles.has(resolvedFile)) continue;
		let raw: string;
		try {
			const flags = fs.constants.O_RDONLY | (found.own ? (fs.constants.O_NOFOLLOW ?? 0) : 0);
			const fd = fs.openSync(file, flags);
			try {
				if (!fs.fstatSync(fd).isFile()) continue;
				raw = fs.readFileSync(fd, "utf8");
			} finally {
				fs.closeSync(fd);
			}
		} catch {
			continue;
		}
		seenFiles.add(resolvedFile);
		const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n*/, "").trim();
		const baseDir = isFile ? path.dirname(file) : found.dir;
		blocks.push(`<skill name="${found.name}" location="${file}">\nReferences are relative to ${baseDir}.\n\n${body}\n</skill>`);
	}

	if (!blocks.length) return undefined;

	const trimmed = text.trim();
	// Preserve legacy single-leading-skill formatting (`<skill>...</skill>\n\nargs`) when it is the only invocation.
	if (blocks.length === 1 && targets.length === 1) {
		const lead = /^\/skill:([^\s]+)(?:\s+([\s\S]*))?$/i.exec(trimmed);
		if (lead) {
			const args = lead[2]?.trim() ?? "";
			return args ? `${blocks[0]}\n\n${args}` : blocks[0];
		}
	}

	return `${blocks.join("\n\n")}\n\n${trimmed}`;
}

/** A folder that is to become a skill folder of an agent, checked: where it is, how it is written into agent.json, and what is in it now. */
export interface SkillFolder {
	dir: string;
	/** As it stands in the agent's `skills`: from the agent's folder when it lies in it, so that it follows a renamed agent. */
	entry: string;
	skills: SkillInfo[];
	unread: UnreadSkill[];
}

const inWorkspace = (agent: AgentConfig, given: string): string => {
	const text = String(given ?? "").trim();
	if (!text) throw new Error('"folder" is missing: the folder in your workspace that holds the skills, for example skills');
	return realish(path.resolve(agent.workspace, text));
};

/** An entry of `skills` in an agent.json, as the folder it means. */
const entryDir = (agent: AgentConfig, entry: string) => realish(path.resolve(agent.dir, entry));

/**
 * Check a folder that an agent wants as a skill folder, before anybody is asked. Only a folder in
 * the agent's own workspace: there it writes, which is the whole point of a skill folder. A folder
 * anywhere else is the owner's to list, and the agent would only read it.
 */
export function checkSkillFolder(cfg: PineConfig, agent: AgentConfig, given: string): SkillFolder {
	const workspace = realish(agent.workspace);
	const dir = inWorkspace(agent, given);
	if (!isInside(workspace, dir) || dir === workspace) throw new Error(`a skill folder is a folder inside your workspace (${workspace}), for example skills. ${dir} is not. A folder elsewhere is your owner's to set up, and you could only read its skills`);
	if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error(`${dir} is not a folder that exists. Make it first, with one folder per skill in it: ${path.join(dir, "<name>", "SKILL.md")}`);
	const parts = path.relative(workspace, dir).split(path.sep);
	if (parts.some((x) => x.startsWith(".") || x === "node_modules")) throw new Error(`${dir} is not a folder for skills (a hidden folder, or one of installed packages). Use an ordinary folder of your workspace, for example skills`);
	const have = skillFolders(cfg, agent);
	if (have.includes(dir)) throw new Error(`${dir} is a skill folder of yours already. To add a skill to it, write ${path.join(dir, "<name>", "SKILL.md")}`);
	const about = have.find((d) => isInside(d, dir) || isInside(dir, d));
	if (about) throw new Error(`${dir} and your skill folder ${about} lie inside one another. A skill folder is one folder; put the skills into ${about}`);
	const folder: Folder = { dir, scope: "agent", managed: false, own: true };
	const skills = read(dir, "agent", false, true);
	// One name, one skill: a skill of the folder that is called like one the agent has already would never be seen.
	const taken = skillsBeside(cfg, agent, "agent", "main").filter((x) => skills.some((s) => s.name === x.name));
	if (taken.length) throw new Error(`${taken.map((x) => `"${x.name}"`).join(", ")} ${taken.length === 1 ? "is the name of a skill" : "are names of skills"} you have already (${[...new Set(taken.map((x) => x.dir))].join(", ")}). Give the ${taken.length === 1 ? "skill" : "skills"} in ${dir} another name (the "name:" line of its SKILL.md), or remove the other first`);
	const base = realish(agent.dir);
	return { dir, entry: isInside(base, dir) ? path.relative(base, dir).split(path.sep).join("/") : dir, skills, unread: unreadIn(folder) };
}

/**
 * The skill folder of an agent that a name means, if it means one: the folder from the agent's
 * workspace ("kb"), its full path, or the entry as it stands in the agent.json ("workspace/kb").
 */
export function skillFolderNamed(cfg: PineConfig, agent: AgentConfig, given: unknown): string | undefined {
	const text = typeof given === "string" ? given.trim() : "";
	if (!text) return undefined;
	const have = skillFolders(cfg, agent);
	return [path.resolve(agent.workspace, text), path.resolve(agent.dir, text)].map(realish).find((d) => have.includes(d));
}

/** The skill folder of an agent that a path means, for taking it out of the agent's list again. */
export function findSkillFolder(cfg: PineConfig, agent: AgentConfig, given: string): { dir: string; skills: SkillInfo[] } {
	const dir = skillFolderNamed(cfg, agent, given) ?? inWorkspace(agent, given);
	const have = skillFolders(cfg, agent);
	if (!have.includes(dir)) {
		const owners = [...agent.skills, ...cfg.skills].map(realish).includes(dir);
		throw new Error(owners ? `${dir} is a folder of skills your owner set up, outside what you write: it is theirs to take away` : `${dir} is not a skill folder of yours. ${have.length ? `Your skill folders: ${have.join(", ")}` : "You have none"}`);
	}
	if (!agent.skills.some((x) => realish(x) === dir)) throw new Error(`${dir} is listed for all agents in pine.json, which your owner changes`);
	return { dir, skills: read(dir, "agent", false, true) };
}

/** The change to an agent.json that adds or takes away a skill folder: for `applyAgentChange`, which writes it and reads the configuration back. */
export const skillFolderChange = (agent: AgentConfig, dir: string, entry?: string) => (raw: any): void => {
	const list = (Array.isArray(raw.skills) ? raw.skills.map(String) : []).filter((x: string) => entryDir(agent, x) !== dir);
	if (entry) list.push(entry);
	if (list.length) raw.skills = list;
	else delete raw.skills;
};

/**
 * The two kinds of skills, in the words an agent decides by. Said by the tools that make one and by
 * the list, so that the difference is in front of the agent where it chooses.
 */
export const SKILL_KINDS =
	'There are two kinds of skills, and add_skill makes both. Given "name", "description" and "instructions", it writes a skill that pine keeps: it stays exactly as it was written, you cannot edit its files, and nothing you read can change it; the same name replaces it. That is right for most skills. Given "folder", it makes a folder in your workspace a skill folder, whose skills are files you edit yourself: right for knowledge that grows and is corrected all the time, and only as safe as your workspace is.';

/** How each kind is taken away again, said with the list. */
export const SKILL_REMOVAL = 'remove_skill with "name" takes away a skill that pine keeps; with "folder" it stops using a skill folder, whose files stay.';

export interface SkillSpec {
	name: string;
	description: string;
	instructions: string;
	/** A folder whose files go along with the skill: scripts, references, templates. */
	files?: string;
}

/** Check what a skill is to be before anybody is asked anything. Returns it tidied, with the files that would be copied. */
export function checkSkill(spec: SkillSpec, workspace: string, limits: { files?: number; bytes?: number } = {}): SkillSpec & { copy: Array<{ from: string; to: string }>; bytes: number; workspace: string } {
	const name = String(spec.name ?? "").trim();
	if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) throw new Error(`"${name}" is not a usable skill name: lowercase letters, digits and single hyphens, at most 64 characters (for example invoices, solar-yield)`);
	if (name === "pine") throw new Error('"pine" is the name of pine\'s own manual');
	const description = String(spec.description ?? "").replace(/\s+/g, " ").trim();
	if (!description) throw new Error(`a skill needs a "description": one or two sentences on what it is for and when to use it. You decide by that line alone whether to read the skill`);
	if (description.length > 1024) throw new Error(`the description is too long (${description.length} characters, at most 1024). It says when to use the skill; how to do it goes into "instructions"`);
	const instructions = String(spec.instructions ?? "").trim();
	if (!instructions) throw new Error(`a skill needs "instructions": what to do, step by step, written to yourself`);
	if (instructions.length > MAX_TEXT) throw new Error(`the instructions are too long (${instructions.length} characters, at most ${MAX_TEXT}). Put long material into files next to the skill ("files") and refer to them`);
	const copy: Array<{ from: string; to: string }> = [];
	let bytes = 0;
	if (spec.files) {
		const maxFiles = limits.files ?? MAX_FILES;
		const maxBytes = limits.bytes ?? MAX_BYTES;
		const root = realish(path.resolve(workspace, spec.files));
		if (!isInside(realish(workspace), root) || root === realish(workspace)) throw new Error(`"files" must be a folder inside your workspace`);
		if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) throw new Error(`${root} is not a folder that exists`);
		const walk = (dir: string) => {
			for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
				const from = path.join(dir, entry.name);
				// Only what is really there: a link could point at anything.
				if (entry.isSymbolicLink()) throw new Error(`${from} is a link; a skill carries files, not links`);
				if (entry.isDirectory()) {
					if (entry.name === ".git" || entry.name === "node_modules") continue;
					walk(from);
				} else if (entry.isFile()) {
					const to = path.relative(root, from);
					if (to === "SKILL.md") continue;
					bytes += fs.statSync(from).size;
					copy.push({ from, to });
					if (copy.length > maxFiles) throw new Error(`${root} has too many files for a copied skill (at most ${maxFiles} files). Leave out build or cache folders, or use add_skill with "folder" to keep the skill in your workspace without copying.`);
					if (bytes > maxBytes) throw new Error(`${root} is too large for a copied skill (at most ${limitText(maxBytes)}). Keep very large files in your workspace and refer to them, or use add_skill with "folder" to read the skill in place without copying.`);
				}
			}
		};
		walk(root);
	}
	return { name, description, instructions, copy, bytes, workspace: realish(workspace) };
}

/** Where a skill of a scope lies. */
export function skillDir(cfg: PineConfig, agent: AgentConfig, scope: SkillScope, session: string, name: string): string {
	return path.join(scope === "global" ? globalSkillsDir(cfg) : scope === "agent" ? agentSkillsDir(agent) : localSkillsDir(agent, session), name);
}

/** Write a skill, in place of one of the same name in the same place. */
export function writeSkill(dir: string, skill: ReturnType<typeof checkSkill>, maxBytes = MAX_BYTES): void {
	// Built beside it and swapped in, so that a half-written skill is never read.
	const fresh = `${dir}.new-${process.pid}`;
	fs.rmSync(fresh, { recursive: true, force: true });
	fs.mkdirSync(fresh, { recursive: true, mode: 0o700 });
	const buf = skill.copy.length ? Buffer.allocUnsafe(COPY_CHUNK) : undefined;
	let written = 0;
	for (const f of skill.copy) {
		fs.mkdirSync(path.dirname(path.join(fresh, f.to)), { recursive: true });
		// Between the check and now the owner may have been asked: what is copied is looked at again,
		// and a file that has since become a link, leads out of the workspace, or grew past the cap is not taken.
		let fd: number | undefined;
		let out: number | undefined;
		let failed: unknown;
		try {
			if (!isInside(skill.workspace, realish(f.from))) throw new Error("it leads out of your workspace");
			fd = fs.openSync(f.from, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
			const st = fs.fstatSync(fd);
			if (!st.isFile()) throw new Error("it is not a file");
			if (written + st.size > maxBytes) throw new Error(`files grew past the ${limitText(maxBytes)} limit`);
			out = fs.openSync(path.join(fresh, f.to), "w");
			for (;;) {
				const n = fs.readSync(fd, buf!, 0, buf!.length, null);
				if (!n) break;
				written += n;
				if (written > maxBytes) throw new Error(`files grew past the ${limitText(maxBytes)} limit`);
				for (let pos = 0; pos < n; ) pos += fs.writeSync(out, buf!, pos, n - pos);
			}
		} catch (e) {
			failed = e;
		} finally {
			if (out !== undefined) fs.closeSync(out);
			if (fd !== undefined) fs.closeSync(fd);
		}
		if (failed !== undefined) {
			fs.rmSync(fresh, { recursive: true, force: true });
			throw new Error(`${f.from} changed while the skill was being added and is not taken: ${failed instanceof Error ? failed.message : failed}`);
		}
	}
	// The description as a quoted string, which is the same in JSON and in YAML: a colon in it cannot break the header.
	fs.writeFileSync(path.join(fresh, "SKILL.md"), `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${skill.instructions}\n`);
	fs.rmSync(dir, { recursive: true, force: true });
	fs.renameSync(fresh, dir);
}

/** Delete a skill's folder, and the folders above it that it leaves empty, up to the agent's or pine's own. */
export function deleteSkill(dir: string, stop: string): void {
	fs.rmSync(dir, { recursive: true, force: true });
	for (let up = path.dirname(dir); isInside(stop, up) && up !== stop; up = path.dirname(up)) {
		if (!fs.existsSync(up) || fs.readdirSync(up).length) break;
		fs.rmdirSync(up);
	}
}

/** A conversation is removed: the skills that were its own go with it. */
export function dropConversationSkills(agent: AgentConfig, session: string): string[] {
	const dir = localSkillsDir(agent, session);
	const names = read(dir, "local", true).map((s) => s.name);
	fs.rmSync(path.dirname(dir), { recursive: true, force: true });
	if (fs.existsSync(conversationsDir(agent)) && !fs.readdirSync(conversationsDir(agent)).length) fs.rmdirSync(conversationsDir(agent));
	return names;
}

/** A conversation got another name: its skills follow it. */
export function renameConversationSkills(agent: AgentConfig, from: string, to: string): void {
	const a = path.dirname(localSkillsDir(agent, from));
	const b = path.dirname(localSkillsDir(agent, to));
	if (!fs.existsSync(a)) return;
	fs.rmSync(b, { recursive: true, force: true });
	fs.renameSync(a, b);
}
