import fs from "node:fs";
import path from "node:path";
import { type AgentConfig, type PineConfig, SHARED_FILES, WORKSPACE_FILES } from "./config.ts";
import { sandboxExec, sandboxStreamIn } from "./sandbox-fs.ts";
import { helperPath, INSTRUCTION_FILES, isInside, realish, type Roots, rootsFor, sandboxArgv, sandboxAvailable } from "./security.ts";
import { safeName } from "./util.ts";

/**
 * Files that go from one agent to another.
 *
 * Agents cannot open each other's workspaces, in either direction, and no answer of the owner's
 * opens one. What crosses is a copy, and pine makes it: files that go along with a task
 * (`files` of delegate), and files that come back with its answer (give_files). Nothing else
 * moves a file between two agents, and nobody is given a path into another agent's folders.
 *
 * The one who gives is read as its own read tool reads (`Live.readFile` in src/agents.ts: what it
 * may read, through its sandbox). The one who gets is written here, inside its own sandbox in the
 * variant with the fewest rights, so that the operating system keeps the copy in its workspace
 * whatever a path there has become, and nothing that is read as instructions can be written.
 */

/** How many files one call hands over, how large one may be, and all of them together. */
export const HAND_FILES = 20;
export const HAND_BYTES = 20 * 1024 * 1024;
export const HAND_TOTAL = 60 * 1024 * 1024;

/**
 * Streamed artifact limits (disk-to-disk via sandbox pipe):
 * - Auto-allowed up to 256 MiB per file / 512 MiB per batch (covers HEVC 10-bit PR reels with 2x headroom).
 * - Above auto limits up to 2 GiB hard cap: requires explicit owner approval for P2P transfers.
 */
export const ARTIFACT_AUTO_BYTES = 256 * 1024 * 1024;
export const ARTIFACT_AUTO_TOTAL = 512 * 1024 * 1024;
export const ARTIFACT_HARD_BYTES = 2 * 1024 * 1024 * 1024;
export const ARTIFACT_HARD_TOTAL = 2 * 1024 * 1024 * 1024;

export interface HandedFile {
	/** As the giver named it: only its last part is kept. */
	from: string;
	data: Buffer;
}

export interface StagedHandedFile {
	/** Original filename (sanitized via `copyNames` before writing). */
	from: string;
	/** Staging file path on disk (streamed into the receiver's restricted sandbox). */
	diskPath: string;
	bytes: number;
}

/** Names that are read as instructions where they lie. A copy never has one of them. */
const TOLD = new Set([...INSTRUCTION_FILES, ...WORKSPACE_FILES, ...SHARED_FILES, "SKILL.md"].map((name) => name.toLowerCase()));

/**
 * The names the copies get: each file's own, made plain, and none twice. A file whose name would
 * be read as instructions where it lands (AGENTS.md, SKILL.md) is called "copy-of-…".
 */
export function copyNames(paths: string[]): string[] {
	const taken = new Set<string>();
	return paths.map((p) => {
		let name = path.basename(String(p).replace(/[\\/]+$/, "")).replace(/[^A-Za-z0-9._-]+/g, "_").slice(-120).replace(/^\.+/, "") || "file";
		if (TOLD.has(name.toLowerCase())) name = `copy-of-${name}`;
		const ext = path.extname(name);
		const stem = name.slice(0, name.length - ext.length);
		for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${stem}-${n}${ext}`;
		taken.add(name.toLowerCase());
		return name;
	});
}

/** The list a tool was given, as paths: checked before anything is read. */
export function handList(given: unknown): string[] {
	const list = Array.isArray(given) ? given : typeof given === "string" && given.trim() ? [given] : [];
	const paths = list.map((x) => (typeof x === "string" ? x.trim() : "")).filter(Boolean);
	if (!paths.length) throw new Error('"files" is empty: give the paths of the files, each one by itself (for example ["report.pdf", "pictures/roof.png"])');
	if (paths.length > HAND_FILES) throw new Error(`${paths.length} files are too many for one call (at most ${HAND_FILES}). Pack them into one archive first, or hand them over in several calls`);
	return paths;
}

/** An inbox link must not turn a copy into a write to shared temp or another receiver grant. */
export function deliveryRoots(roots: Roots): Roots {
	return { ...roots, write: [roots.workspace], ownedWrite: [roots.workspace] };
}

/**
 * Put copies into an agent's workspace, in a folder of their own: inbox/from-<who>-<stamp>/.
 * Returns where each lies, as a full path, in the order given.
 */
export async function placeFiles(cfg: PineConfig, agent: AgentConfig, from: string, files: HandedFile[], signal?: AbortSignal): Promise<{ dir: string; files: string[] }> {
	signal?.throwIfAborted();
	const roots = sandboxAvailable() ? deliveryRoots(rootsFor(cfg, agent)) : undefined;
	const workspace = roots?.workspace ?? realish(agent.workspace);
	const rel = path.join("inbox", `from-${safeName(from)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`);
	const names = copyNames(files.map((f) => f.from));
	if (roots) {
		const box = { cwd: workspace, prefix: () => sandboxArgv(cfg, agent, roots, "restricted"), env: () => ({ PATH: helperPath() }) };
		for (const [i, f] of files.entries()) {
			// (set -C: nothing that is there is written over.)
			const r = await sandboxExec(box, ["/bin/sh", "-c", 'set -C; mkdir -p "$1" && cat > "$1/$2"', "sh", rel, names[i]], { stdin: f.data, signal });
			if (r.code !== 0) throw new Error(`${names[i]} could not be put into ${agent.id}'s workspace (${r.stderr.trim().split("\n")[0] || "the copy failed"})`);
		}
	} else {
		// No sandbox on this machine: verify `inbox` is not a symlink escaping the workspace before mkdir.
		const inboxDir = path.join(workspace, "inbox");
		const inboxStat = fs.lstatSync(inboxDir, { throwIfNoEntry: false });
		if (inboxStat?.isSymbolicLink() || (inboxStat && !isInside(workspace, realish(inboxDir)))) throw new Error(`the inbox folder of ${agent.id}'s workspace points outside the workspace`);
		const dir = path.join(workspace, rel);
		fs.mkdirSync(dir, { recursive: true });
		if (!isInside(workspace, realish(dir))) throw new Error(`the inbox folder of ${agent.id}'s workspace points outside the workspace`);
		for (const [i, f] of files.entries()) fs.writeFileSync(path.join(dir, names[i]), f.data, { flag: "wx", mode: 0o644 });
	}
	return { dir: path.join(workspace, rel), files: names.map((n) => path.join(workspace, rel, n)) };
}

/**
 * Stream disk-staged copies into an agent's workspace (`inbox/from-<who>-<stamp>/`) through its
 * restricted sandbox without loading large files (e.g. 100+ MiB `.mp4` reels) into memory.
 */
export async function placeStagedFiles(
	cfg: PineConfig,
	agent: AgentConfig,
	from: string,
	files: StagedHandedFile[],
	signal?: AbortSignal,
): Promise<{ dir: string; files: string[] }> {
	signal?.throwIfAborted();
	const roots = sandboxAvailable() ? deliveryRoots(rootsFor(cfg, agent)) : undefined;
	const workspace = roots?.workspace ?? realish(agent.workspace);
	const inboxDir = path.join(workspace, "inbox");
	const inboxStat = fs.lstatSync(inboxDir, { throwIfNoEntry: false });
	if (inboxStat?.isSymbolicLink() || (inboxStat && !isInside(workspace, realish(inboxDir)))) {
		throw new Error(`the inbox folder of ${agent.id}'s workspace points outside the workspace`);
	}
	const rel = path.join("inbox", `from-${safeName(from)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`);
	const names = copyNames(files.map((f) => f.from));
	if (roots) {
		const box = { cwd: workspace, prefix: () => sandboxArgv(cfg, agent, roots, "restricted"), env: () => ({ PATH: helperPath() }) };
		for (const [i, f] of files.entries()) {
			const r = await sandboxStreamIn(box, ["/bin/sh", "-c", 'set -C; mkdir -p "$1" && cat > "$1/$2"', "sh", rel, names[i]], f.diskPath, { signal });
			if (r.code !== 0) throw new Error(`${names[i]} could not be put into ${agent.id}'s workspace (${r.stderr.trim().split("\n")[0] || "the copy failed"})`);
		}
	} else {
		const dir = path.join(workspace, rel);
		fs.mkdirSync(dir, { recursive: true });
		if (!isInside(workspace, realish(dir))) {
			throw new Error(`the inbox folder of ${agent.id}'s workspace points outside the workspace`);
		}
		for (const [i, f] of files.entries()) {
			const dest = path.join(dir, names[i]);
			fs.copyFileSync(f.diskPath, dest, fs.constants.COPYFILE_EXCL);
			fs.chmodSync(dest, 0o644);
		}
	}
	return { dir: path.join(workspace, rel), files: names.map((n) => path.join(workspace, rel, n)) };
}

/** What the one who got files is told about them: where the copies lie, and that they are copies. */
export function handedText(from: string, files: string[], what: "task" | "answer"): string {
	return `[Files from the agent ${from} that came with this ${what}. They are copies in your workspace, yours to read and change; ${from}'s own files are as they were:\n${files.map((f) => `- ${f}`).join("\n")}]`;
}
