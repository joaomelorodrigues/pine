import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { TRASH_DIR } from "./config.ts";
import { bin, helperArgv, helperBase, helperPath, isInside, realish } from "./security.ts";
import type { Task } from "./types.ts";
import { promptTopic } from "./util.ts";

// What pine removes by itself, and the hands it removes with. The policy (what goes after how
// long) is the owner's: `cleanup` in pine.json and in an agent's agent.json (src/config.ts). What
// decides here is where a file lies and how old it is, never what an agent says about it:
//
//   an agent's temp folder     files not written for `scratchDays`
//   an agent's caches          the ones written longest ago, once they hold more than `cacheMb`
//   folders of its workspace   only the ones the owner named (`folders`), by age
//   pine's trash               what was tidied out of each workspace (`trash/<agent>/...`), after `trashDays`
//   pine's log                 its oldest lines, once it holds more than `logMb`
//   staged artifacts           least-recently-used blobs, once they hold more than `artifactsMb`
//
// Nothing else in a workspace is removed by a rule: what an agent keeps there it may rely on, and
// only the agent knows. That is what the review is for (`listWorkspace`, `toTrash`; the tools
// release_files, workspace_files and clean_workspace in src/tools.ts): the agent says what it no
// longer needs, the main agent agrees, and pine takes what both named once nothing has used it for a while.
//
// All of these folders are ones an agent writes in, so a path there is not taken at its word:
// every deletion is done by a program of the system's in the sandbox that lets it write in that
// folder and nowhere else (`boxed`), as the owner's file tree is changed (src/workspace-view.ts).
// Whatever a path has become since it was looked at, nothing outside is removed. Where there is no
// sandbox (Windows, a Linux without bubblewrap) the same is done in this process without following
// a link: there every agent works with the owner's whole account already, and a race it won would
// give it nothing it does not have.

const DAY = 86_400_000;

export interface Size {
	bytes: number;
	files: number;
	/** When the newest file in it was last written; 0 for none. */
	newest: number;
	/** When the oldest was. */
	oldest: number;
	/**
	 * When a file in it was last read, as the system notes it (its access time); 0 for none. A hint and no
	 * more: Linux notes a read about once a day, macOS only the first one after a file was written, and a
	 * volume may be set up to note none. So it can show that a file was used, never that it was not.
	 */
	read: number;
}

const NOTHING: Size = { bytes: 0, files: 0, newest: 0, oldest: 0, read: 0 };

/**
 * How much a folder (or a file) holds. A link counts as itself and is never followed. Gives the
 * event loop time between folders, so a large tree does not hold up the daemon.
 */
export async function sizeOf(target: string, skip?: (full: string) => boolean, each?: (st: fs.Stats) => void): Promise<Size> {
	const out: Size = { ...NOTHING };
	const add = (st: fs.Stats) => {
		each?.(st);
		out.bytes += st.size;
		out.files++;
		if (st.mtimeMs > out.newest) out.newest = st.mtimeMs;
		if (!out.oldest || st.mtimeMs < out.oldest) out.oldest = st.mtimeMs;
		if (st.atimeMs > out.read) out.read = st.atimeMs;
	};
	let top: fs.Stats;
	try {
		top = await fs.promises.lstat(target);
	} catch {
		return out;
	}
	if (!top.isDirectory()) {
		add(top);
		return out;
	}
	const todo = [target];
	while (todo.length) {
		const dir = todo.pop()!;
		let entries: fs.Dirent[];
		try {
			entries = await fs.promises.readdir(dir, { withFileTypes: true });
		} catch {
			continue;
		}
		const files: string[] = [];
		for (const e of entries) {
			const full = path.join(dir, e.name);
			if (skip?.(full)) continue;
			if (e.isDirectory()) todo.push(full);
			else files.push(full);
		}
		for (let i = 0; i < files.length; i += 32) {
			const stats = await Promise.all(files.slice(i, i + 32).map((f) => fs.promises.lstat(f).catch(() => undefined)));
			for (const st of stats) if (st) add(st);
		}
	}
	return out;
}

/**
 * Run a program of the system's with fixed arguments in a sandbox that lets it write in `base`
 * (one folder or several) and nowhere else. Undefined where there is no sandbox. `lines` counts
 * what it printed.
 */
function boxed(base: string | string[], argv: string[], timeoutMs = 300_000): Promise<{ code: number; err: string; lines: number; deleteErrors: number }> | undefined {
	const jail = helperArgv(Array.isArray(base) ? base : [base]);
	if (!jail) return undefined;
	return new Promise((resolve) => {
		const child = spawn(jail[0], [...jail.slice(1), ...argv], { stdio: ["ignore", "pipe", "pipe"], env: { ...helperBase(), PATH: helperPath(), LC_ALL: "C" } });
		let err = "";
		let errTail = "";
		let deleteErrors = 0;
		let lines = 0;
		child.stdout!.on("data", (d: Buffer) => {
			for (const b of d) if (b === 0) lines++;
		});
		child.stderr!.on("data", (d: Buffer) => {
			const chunk = d.toString("utf8");
			if (err.length < 2000) err += chunk.slice(0, 2000 - err.length);
			// BSD find's -delete returns true even when unlink fails, logging "find: -delete: ..." per file.
			const parts = (errTail + chunk).split("\n");
			errTail = parts.pop()!;
			for (const line of parts) if (line.startsWith("find: -delete:")) deleteErrors++;
		});
		const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
		child.on("error", (e) => (clearTimeout(timer), resolve({ code: 127, err: e.message, lines, deleteErrors })));
		child.on("close", (code) => {
			clearTimeout(timer);
			if (errTail.startsWith("find: -delete:")) deleteErrors++;
			resolve({ code: code ?? 1, err, lines, deleteErrors });
		});
	});
}

/** A real folder (no link) that lies where its name says, inside `base` or `base` itself. */
function realFolder(base: string, dir: string): boolean {
	try {
		if (!fs.lstatSync(dir).isDirectory()) return false;
	} catch {
		return false;
	}
	const real = realish(dir);
	return real === realish(base) || isInside(realish(base), real);
}

/** A path as `find -path` takes it literally: its pattern characters escaped. */
const literal = (p: string) => p.replace(/[[\]*?\\]/g, "\\$&");

/**
 * Remove the files (and links) under `dir` that were not written for `days`, and the folders that
 * are empty then; `dir` itself stays. `base` is the folder the removal is held to (the agent's
 * temp folder, its workspace); `keep` names files and folders that stay whatever their age, with
 * everything in them. Returns how many files went.
 */
export async function removeOld(base: string, dir: string, days: number, keep: string[] = []): Promise<number> {
	if (!(days > 0) || !realFolder(base, dir)) return 0;
	const root = realish(dir);
	const kept = [...new Set(keep.map((k) => realish(k)))];
	// A folder inside a kept one is not looked at at all.
	if (kept.some((k) => k === root || isInside(k, root))) return 0;
	const minutes = Math.max(1, Math.ceil(days * 1440));
	// (Not -prune: -delete works from the deepest entry up, and -prune does nothing then.)
	const not = kept.flatMap((k) => ["!", "-path", literal(k), "!", "-path", `${literal(k)}/*`]);
	const run = boxed(realish(base), [bin("find"), root, "-mindepth", "1", ...not, "(", "-type", "f", "-o", "-type", "l", ")", "-mmin", `+${minutes}`, "-delete", "-print0"]);
	if (run) {
		const done = await run;
		// (-delete works from the deepest entry up; a folder that is in use stays, which is no error.)
		await boxed(realish(base), [bin("find"), root, "-mindepth", "1", ...not, "-depth", "-type", "d", "-empty", "-delete"]);
		return Math.max(0, done.lines - done.deleteErrors);
	}
	// No sandbox on this system: the same in this process, never through a link.
	let gone = 0;
	const before = Date.now() - days * DAY;
	const walk = (d: string): boolean => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(d, { withFileTypes: true });
		} catch {
			return false;
		}
		let left = 0;
		for (const e of entries) {
			const full = path.join(d, e.name);
			if (kept.some((k) => k === full || isInside(k, full))) {
				left++;
				continue;
			}
			if (e.isDirectory()) {
				if (walk(full)) {
					try {
						fs.rmdirSync(full);
					} catch {
						left++;
					}
				} else left++;
				continue;
			}
			try {
				if (fs.lstatSync(full).mtimeMs < before) {
					fs.unlinkSync(full);
					gone++;
				} else left++;
			} catch {
				left++;
			}
		}
		return left === 0;
	};
	walk(root);
	return gone;
}

/** Remove these files and folders, each with what is in it, all of them inside `base`. A link is removed itself, never what it points at. */
export async function removeAll(base: string, targets: string[]): Promise<void> {
	const real = realish(base);
	// Resolve symlinks on the parent chain so a symlinked `base` (e.g. /var -> /private/var) matches,
	// while keeping the final entry name untouched so a link is removed itself, never its target.
	const inside = targets
		.map((t) => {
			const abs = path.resolve(t);
			return path.join(realish(path.dirname(abs)), path.basename(abs));
		})
		.filter((t) => t !== real && isInside(real, t) && (realish(path.dirname(t)) === real || isInside(real, realish(path.dirname(t)))));
	if (!inside.length) return;
	if (helperArgv([real])) {
		for (let i = 0; i < inside.length; i += 400) {
			const done = await boxed(real, [bin("rm"), "-rf", "--", ...inside.slice(i, i + 400)])!;
			if (done.code !== 0) throw new Error(done.err.trim().split("\n")[0] || `rm ended with ${done.code}`);
		}
		return;
	}
	for (const t of inside) fs.rmSync(t, { recursive: true, force: true });
}

// ---- caches ----------------------------------------------------------------------------------------

/** Folders in an agent's private home that hold only what a program can fetch or build again. */
const CACHES = [
	".npm",
	".bun/install/cache",
	".cargo/registry",
	".gradle/caches",
	".m2/repository",
	".pnpm-store",
	".local/share/pnpm/store",
	"Library/pnpm/store",
	".yarn/cache",
	".nuget/packages",
	"go/pkg/mod/cache",
	"AppData/Local/npm-cache",
	"AppData/Local/pnpm/store",
	"AppData/Local/Yarn/Cache",
	"AppData/Local/pip/Cache",
	"AppData/Local/go-build",
];
/** Folders whose every entry is such a cache, one per program. */
const CACHE_FOLDERS = [".cache", "Library/Caches"];

/** The caches in an agent's private home, each with what it holds. */
export async function caches(home: string): Promise<Array<{ path: string } & Size>> {
	const found: string[] = [];
	for (const rel of CACHES) if (realFolder(home, path.join(home, rel))) found.push(path.join(home, rel));
	for (const rel of CACHE_FOLDERS) {
		const dir = path.join(home, rel);
		if (!realFolder(home, dir)) continue;
		let names: string[];
		try {
			names = fs.readdirSync(dir);
		} catch {
			continue;
		}
		for (const name of names) found.push(path.join(dir, name));
	}
	return Promise.all(found.map(async (p) => ({ path: p, ...(await sizeOf(p)) })));
}

/**
 * Keep an agent's caches under `capMb`: the ones written longest ago go first, each whole, until
 * what is left fits. Returns the bytes that went.
 */
export async function capCaches(home: string, capMb: number): Promise<number> {
	if (!(capMb > 0) || !fs.existsSync(home)) return 0;
	const all = (await caches(home)).sort((a, b) => a.newest - b.newest);
	let total = all.reduce((n, c) => n + c.bytes, 0);
	const cap = capMb * 1024 * 1024;
	const going: typeof all = [];
	for (const c of all) {
		if (total <= cap) break;
		going.push(c);
		total -= c.bytes;
	}
	if (!going.length) return 0;
	await removeAll(home, going.map((c) => c.path));
	return going.reduce((n, c) => n + c.bytes, 0);
}

/** Remove all of an agent's caches: the owner's own hand (the storage page's Clear). Returns the bytes that went. */
export async function clearCaches(home: string): Promise<number> {
	if (!fs.existsSync(home)) return 0;
	const all = await caches(home);
	await removeAll(home, all.map((c) => c.path));
	return all.reduce((n, c) => n + c.bytes, 0);
}

// ---- the log ---------------------------------------------------------------------------------------

const ROLL_CHUNK = 1024 * 1024;

/**
 * Keep pine's log under `capMb`: once it holds more, its newer half stays, from the start of a
 * line. The log is appended to by its path, so the next line goes into the new file.
 */
export function rollLog(file: string, capMb: number): boolean {
	if (!(capMb > 0)) return false;
	const cap = Math.floor(capMb * 1024 * 1024);
	let size = 0;
	try {
		size = fs.statSync(file).size;
	} catch {
		return false;
	}
	if (size <= cap) return false;
	const keep = Math.floor(cap / 2);
	const from = size - keep;
	const buf = Buffer.allocUnsafe(Math.max(1, Math.min(ROLL_CHUNK, keep)));
	const fresh = `${file}.rolling`;
	const rfd = fs.openSync(file, "r");
	try {
		let start = from;
		let pos = from;
		while (pos < size) {
			const n = fs.readSync(rfd, buf, 0, Math.min(buf.length, size - pos), pos);
			if (n <= 0) break;
			const cut = buf.subarray(0, n).indexOf(10);
			if (cut >= 0) {
				start = pos + cut + 1;
				break;
			}
			pos += n;
		}
		const wfd = fs.openSync(fresh, "w", 0o600);
		try {
			let cur = start;
			while (cur < size) {
				const n = fs.readSync(rfd, buf, 0, Math.min(buf.length, size - cur), cur);
				if (n <= 0) break;
				let off = 0;
				while (off < n) off += fs.writeSync(wfd, buf, off, n - off);
				cur += n;
			}
		} finally {
			fs.closeSync(wfd);
		}
	} catch (e) {
		try {
			fs.unlinkSync(fresh);
		} catch {}
		throw e;
	} finally {
		fs.closeSync(rfd);
	}
	try {
		fs.renameSync(fresh, file);
	} catch (e) {
		const code = (e as NodeJS.ErrnoException).code;
		if (code !== "EBUSY" && code !== "EPERM") {
			try {
				fs.unlinkSync(fresh);
			} catch {}
			throw e;
		}
		try {
			fs.copyFileSync(fresh, file);
		} finally {
			try {
				fs.unlinkSync(fresh);
			} catch {}
		}
	}
	return true;
}

// ---- pine's trash (trash/<agent>/...) ---------------------------------------------------------------

/** A file of a workspace as the review names it: from the top of the workspace, forward slashes. */
const relOf = (workspace: string, full: string) => path.relative(workspace, full).split(path.sep).join("/");

export type TrashKind = "workspace" | "session";
type TrashMetaEntry = { at: number; original: string; kind?: TrashKind; label?: string };
type TrashMeta = Record<string, TrashMetaEntry>;

const metaPath = (trashBase: string, metaFile?: string) => metaFile ?? path.join(trashBase, ".meta.json");

function readTrashMeta(file: string): TrashMeta {
	try {
		const raw = JSON.parse(fs.readFileSync(file, "utf8"));
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
		const out: TrashMeta = {};
		for (const [k, v] of Object.entries(raw)) {
			if (v && typeof v === "object" && typeof (v as any).at === "number" && typeof (v as any).original === "string") {
				const kind = (v as any).kind === "session" ? "session" : (v as any).kind === "workspace" ? "workspace" : undefined;
				const label = typeof (v as any).label === "string" && (v as any).label ? (v as any).label : undefined;
				out[k] = { at: (v as any).at, original: (v as any).original, ...(kind ? { kind } : {}), ...(label ? { label } : {}) };
			}
		}
		return out;
	} catch {
		return {};
	}
}

function writeTrashMeta(file: string, meta: TrashMeta): void {
	if (!Object.keys(meta).length) {
		try {
			fs.rmSync(file, { force: true });
		} catch {}
		return;
	}
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
	try {
		fs.writeFileSync(tmp, JSON.stringify(meta, null, 2) + "\n", { mode: 0o600 });
		fs.renameSync(tmp, file);
	} catch (e) {
		try {
			fs.unlinkSync(tmp);
		} catch {}
		throw e;
	}
}

/** Read after the move or deletion: another agent may have used the same manifest while we waited. */
function forgetTrash(file: string, agent: string, rels: string[]): void {
	const meta = readTrashMeta(file);
	const removed = new Set(rels.map((rel) => `${agent}/${rel}`));
	let changed = false;
	for (const key of Object.keys(meta)) {
		for (let p = key; p.includes("/"); p = p.slice(0, p.lastIndexOf("/"))) {
			if (!removed.has(p)) continue;
			delete meta[key];
			changed = true;
			break;
		}
	}
	if (changed) writeTrashMeta(file, meta);
}

/** Rename with cross-device fallback (when an agent's workspace is on another volume than pine's home). */
function moveSync(src: string, dst: string): void {
	fs.mkdirSync(path.dirname(dst), { recursive: true });
	try {
		fs.renameSync(src, dst);
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== "EXDEV") throw e;
		fs.cpSync(src, dst, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
		fs.rmSync(src, { recursive: true, force: true });
	}
}

/** Remove empty directories walking up from `dir` (inclusive) while inside `stopAt` (exclusive). */
function pruneEmptyUp(dir: string, stopAt: string): void {
	let cur = dir;
	const stop = realish(stopAt);
	while (cur !== stop && isInside(stop, cur)) {
		try {
			fs.rmdirSync(cur);
		} catch {
			break;
		}
		cur = path.dirname(cur);
	}
}

/** Remove `dir` itself when it is completely empty (so empty `trash/<agent>` folders vanish). */
function removeIfEmpty(dir: string): void {
	try {
		if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
	} catch {}
}

/** Split a filename into stem and extension for collision numbering (`nonsense.png` -> `nonsense 2.png`). */
function splitName(name: string, isDir: boolean): [string, string] {
	if (isDir) return [name, ""];
	const dot = name.lastIndexOf(".");
	if (dot <= 0) return [name, ""];
	return [name.slice(0, dot), name.slice(dot)];
}

/**
 * Pick a collision-free relative path inside `agentTrash` for `rel`: preserves `rel` verbatim when
 * nothing conflicts, or appends ` 2`, ` 3`, ... like macOS Trash. Never nests a newly trashed file
 * inside an already-tracked trashed folder.
 */
function uniqueTrashRel(agentTrash: string, rel: string, agentId: string, isDir: boolean, meta: TrashMeta, parents = trashParents(meta)): string {
	const parts = rel.split("/");
	// If any ancestor is already a tracked trashed item or exists as a non-directory, disambiguate that ancestor.
	for (let i = 0; i < parts.length - 1; i++) {
		const anc = parts.slice(0, i + 1).join("/");
		const ancKey = `${agentId}/${anc}`;
		let nonDir = false;
		try {
			nonDir = !fs.lstatSync(path.join(agentTrash, anc)).isDirectory();
		} catch {}
		if (ancKey in meta || nonDir) {
			const parent = parts.slice(0, i).join("/");
			const seg = parts[i];
			for (let n = 2; ; n++) {
				const candAnc = parent ? `${parent}/${seg} ${n}` : `${seg} ${n}`;
				if (`${agentId}/${candAnc}` in meta) continue;
				try {
					if (!fs.lstatSync(path.join(agentTrash, candAnc)).isDirectory()) continue;
				} catch {}
				parts[i] = `${seg} ${n}`;
				break;
			}
		}
	}
	const dir = parts.slice(0, -1).join("/");
	const baseName = parts[parts.length - 1];
	const [stem, ext] = splitName(baseName, isDir);
	const prefix = `${agentId}/`;
	const conflicts = (cand: string): boolean => {
		const key = `${prefix}${cand}`;
		if (key in meta || parents.has(key)) return true;
		try {
			fs.lstatSync(path.join(agentTrash, cand));
			return true;
		} catch {
			return false;
		}
	};
	let candidate = parts.join("/");
	if (!conflicts(candidate)) return candidate;
	for (let n = 2; ; n++) {
		const numbered = `${stem} ${n}${ext}`;
		candidate = dir ? `${dir}/${numbered}` : numbered;
		if (!conflicts(candidate)) return candidate;
	}
}

/** Index occupied parents once per batch instead of scanning the manifest for each candidate. */
function trashParents(meta: TrashMeta): Set<string> {
	const parents = new Set<string>();
	for (const key of Object.keys(meta)) addParents(parents, key);
	return parents;
}

function addParents(parents: Set<string>, key: string): void {
	for (let i = key.lastIndexOf("/"); i > 0; i = key.lastIndexOf("/", i - 1)) parents.add(key.slice(0, i));
}

/**
 * A name in a folder as it is acted on: the folder it lies in with links resolved (which has
 * to be inside), and its last part as it is, so that a link is moved itself. Throws for a name
 * that is none, leads out, or is not there.
 */
export function nameIn(workspace: string, rel: unknown): string {
	const base = realish(workspace);
	if (typeof rel !== "string" || !rel.trim() || rel.includes("\0")) throw new Error("a path from the top of the workspace, as workspace_files lists it");
	const named = path.resolve(base, rel.trim());
	if (named === base || !isInside(base, named)) throw new Error(`${rel} is not a name in the workspace`);
	const dir = realish(path.dirname(named));
	if (dir !== base && !isInside(base, dir)) throw new Error(`${rel} leads out of the workspace: a link on the way points elsewhere`);
	const full = path.join(dir, path.basename(named));
	try {
		fs.lstatSync(full);
	} catch {
		throw new Error(`there is no ${rel} in the workspace`);
	}
	return full;
}

/**
 * Move files and folders of an agent's workspace into pine's trash (`trash/<agent>/<rel>`), where
 * they wait until `emptyTrash` removes them. `targets` are names `nameIn` gave. Returns the
 * relative paths placed inside `trash/<agent>`.
 */
export async function toTrash(trashBase: string, agentId: string, workspace: string, targets: string[], opts: { now?: number; metaFile?: string } = {}): Promise<string[]> {
	const base = realish(workspace);
	const now = opts.now ?? Date.now();
	fs.mkdirSync(trashBase, { recursive: true, mode: 0o700 });
	const realTrash = realish(trashBase);
	const agentTrash = path.join(realTrash, agentId);
	fs.mkdirSync(agentTrash, { recursive: true, mode: 0o700 });
	if (!fs.lstatSync(agentTrash).isDirectory()) throw new Error(`${agentTrash} is not a folder; nothing was moved`);
	const mfile = metaPath(realTrash, opts.metaFile);
	const meta = readTrashMeta(mfile);
	const parents = trashParents(meta);
	const moved: Array<{ src: string; dst: string; rel: string; key: string }> = [];
	for (const t of targets) {
		const original = relOf(base, t);
		const isDir = fs.lstatSync(t).isDirectory();
		const rel = uniqueTrashRel(agentTrash, original, agentId, isDir, meta, parents);
		const key = `${agentId}/${rel}`;
		meta[key] = { at: now, original };
		addParents(parents, key);
		moved.push({ src: t, dst: path.join(agentTrash, rel), rel, key });
	}
	const pairs = moved.flatMap((m) => [m.src, m.dst]);
	const script = 'set -e; while [ $# -gt 1 ]; do mkdir -p -- "$(dirname -- "$2")"; mv -- "$1" "$2"; shift 2; done';
	let complete = false;
	try {
		if (helperArgv([base, agentTrash])) {
			// In batches: a released folder can be thousands of files, more than one command line holds.
			for (let i = 0; i < pairs.length; i += 400) {
				const done = await boxed([base, agentTrash], [bin("sh"), "-c", script, "sh", ...pairs.slice(i, i + 400)])!;
				if (done.code !== 0) throw new Error(done.err.trim().split("\n")[0] || `the helper ended with ${done.code}`);
			}
		} else {
			for (const m of moved) moveSync(m.src, m.dst);
		}
		complete = true;
	} finally {
		// Keep the original names even when a later move in the batch failed.
		const latest = readTrashMeta(mfile);
		for (const { key, dst } of moved) if (complete || fs.lstatSync(dst, { throwIfNoEntry: false })) latest[key] = meta[key];
		writeTrashMeta(mfile, latest);
	}
	return moved.map((m) => m.rel);
}

/** Format an ephemeral session's tasks as a readable Markdown summary stored alongside `tasks.json` in trash. */
function formatSessionMarkdown(agentId: string, session: string, rows: Task[]): string {
	const root = rows.find((r) => r.session === session) ?? rows[0];
	const lines: string[] = [`# ${session}`, ""];
	if (root) {
		const meta: string[] = [`Agent: \`${agentId}\``, `Kind: \`${root.kind}\``, `Status: \`${root.status}\``];
		if (root.created) meta.push(`Created: ${new Date(root.created).toISOString()}`);
		if (root.finished) meta.push(`Finished: ${new Date(root.finished).toISOString()}`);
		lines.push(meta.join(" · "), "");
	}
	for (const t of rows) {
		const isChild = t.session !== session;
		lines.push(isChild ? `## Child task #${t.id} (${t.agent} · ${t.kind} · ${t.status})` : `## Task #${t.id} (${t.kind} · ${t.status})`, "");
		const promptText = typeof t.meta?.body === "string" && t.meta.body.trim() ? t.meta.body : t.prompt;
		if (promptText?.trim()) {
			lines.push("### Prompt", "", promptText.trim(), "");
		}
		if (t.result?.trim()) {
			lines.push("### Result", "", t.result.trim(), "");
		}
		if (t.error?.trim()) {
			lines.push("### Error", "", t.error.trim(), "");
		}
	}
	return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * Move an ephemeral session (`_t<id>`) into pine's trash (`trash/<agent>/sessions/<session>`), saving
 * its serialized task rows, a readable `session.md` summary, and any on-disk `_tasks/<id>` transcript
 * folders so it can be inspected, restored, or auto-deleted after `trashDays`.
 */
export function trashSession(
	trashBase: string,
	agentId: string,
	session: string,
	rows: Task[],
	tasksDirFor: (agentId: string) => string,
	opts: { now?: number; metaFile?: string } = {},
): string {
	if (!session || /[/\\\0]/.test(session) || session === "." || session === "..") throw new Error(`invalid session name "${session}"`);
	const now = opts.now ?? Date.now();
	fs.mkdirSync(trashBase, { recursive: true, mode: 0o700 });
	const realTrash = realish(trashBase);
	const agentTrash = path.join(realTrash, agentId);
	fs.mkdirSync(agentTrash, { recursive: true, mode: 0o700 });
	if (!fs.lstatSync(agentTrash).isDirectory()) throw new Error(`${agentTrash} is not a folder; nothing was moved`);
	const mfile = metaPath(realTrash, opts.metaFile);
	const meta = readTrashMeta(mfile);
	const rel = uniqueTrashRel(agentTrash, `sessions/${session}`, agentId, true, meta);
	const dst = path.join(agentTrash, rel);
	const movedTranscripts: Array<{ from: string; to: string }> = [];
	try {
		fs.mkdirSync(dst, { recursive: true, mode: 0o700 });
		fs.writeFileSync(path.join(dst, "tasks.json"), `${JSON.stringify(rows, null, 2)}\n`, { mode: 0o600 });
		fs.writeFileSync(path.join(dst, "session.md"), formatSessionMarkdown(agentId, session, rows), { mode: 0o600 });
		for (const t of rows) {
			const srcDir = path.join(tasksDirFor(t.agent), String(t.id));
			let st: fs.Stats | undefined;
			try {
				st = fs.lstatSync(srcDir);
			} catch {}
			if (st?.isDirectory() && !st.isSymbolicLink()) {
				const target = path.join(dst, "transcript", String(t.id));
				moveSync(srcDir, target);
				movedTranscripts.push({ from: srcDir, to: target });
			}
		}
		const root = rows.find((r) => r.session === session) ?? rows[0];
		const rawLabel = root?.meta?.label || (typeof root?.meta?.body === "string" && root.meta.body.trim() ? root.meta.body : root?.prompt) || "";
		const label = promptTopic(rawLabel) || undefined;
		meta[`${agentId}/${rel}`] = { at: now, original: session, kind: "session", ...(label ? { label } : {}) };
		writeTrashMeta(mfile, meta);
		return rel;
	} catch (err) {
		for (const m of movedTranscripts) {
			try {
				if (fs.existsSync(m.to) && !fs.existsSync(m.from)) moveSync(m.to, m.from);
			} catch {}
		}
		try {
			fs.rmSync(dst, { recursive: true, force: true });
		} catch {}
		throw err;
	}
}

/** Whether a tracked item in pine's trash is a workspace file/folder or a trashed ephemeral session. */
export function trashKindOf(trashBase: string, agentId: string, rel: string, metaFile?: string): TrashKind {
	if (!fs.existsSync(trashBase)) return "workspace";
	const realTrash = realish(trashBase);
	const agentTrash = path.join(realTrash, agentId);
	if (!realFolder(realTrash, agentTrash)) return "workspace";
	const src = nameIn(agentTrash, rel.replace(/\/+$/, ""));
	const normRel = relOf(agentTrash, src);
	const meta = readTrashMeta(metaPath(realTrash, metaFile));
	return meta[`${agentId}/${normRel}`]?.kind ?? "workspace";
}

/** Put a trashed ephemeral session back: moves its transcript folders back and returns its serialized tasks. */
export async function restoreSessionFromTrash(
	trashBase: string,
	agentId: string,
	rel: string,
	tasksDirFor: (agentId: string) => string,
	metaFile?: string,
): Promise<{ restored: string; tasks: Task[] }> {
	const realTrash = realish(trashBase);
	const agentTrash = path.join(realTrash, agentId);
	if (!realFolder(realTrash, agentTrash)) throw new Error(`there is no trash for ${agentId}`);
	const src = nameIn(agentTrash, rel.replace(/\/+$/, ""));
	const normRel = relOf(agentTrash, src);
	const mfile = metaPath(realTrash, metaFile);
	const meta = readTrashMeta(mfile);
	const entry = meta[`${agentId}/${normRel}`];
	if (entry?.kind !== "session") throw new Error(`"${rel}" is not a trashed session`);
	let tasks: Task[];
	try {
		const raw = JSON.parse(fs.readFileSync(path.join(src, "tasks.json"), "utf8"));
		if (!Array.isArray(raw) || !raw.length) throw new Error("empty");
		tasks = raw as Task[];
	} catch {
		throw new Error(`cannot restore session "${entry.original}": saved task data is missing or unreadable`);
	}
	const agentByTask = new Map(tasks.map((t) => [String(t.id), t.agent]));
	const transcriptRoot = path.join(src, "transcript");
	if (fs.existsSync(transcriptRoot)) {
		for (const e of fs.readdirSync(transcriptRoot, { withFileTypes: true })) {
			if (!/^\d+$/.test(e.name) || !e.isDirectory() || e.isSymbolicLink()) continue;
			const target = path.join(tasksDirFor(agentByTask.get(e.name) ?? agentId), e.name);
			if (!fs.existsSync(target)) moveSync(path.join(transcriptRoot, e.name), target);
		}
	}
	await removeAll(agentTrash, [src]);
	forgetTrash(mfile, agentId, [normRel]);
	pruneEmptyUp(path.dirname(src), agentTrash);
	removeIfEmpty(agentTrash);
	return { restored: entry.original, tasks };
}

/** What waits in an agent's trash folder (`trash/<agent>`), with when it was put there and its original path. */
export function trashed(trashBase: string, agentId: string, metaFile?: string): Array<{ path: string; rel: string; original: string; at: number; kind?: TrashKind; label?: string }> {
	if (!fs.existsSync(trashBase)) return [];
	const realTrash = realish(trashBase);
	const agentTrash = path.join(realTrash, agentId);
	if (!realFolder(realTrash, agentTrash)) return [];
	const mfile = metaPath(realTrash, metaFile);
	const meta = readTrashMeta(mfile);
	const prefix = `${agentId}/`;
	const tracked = new Map<string, { path: string; rel: string; original: string; at: number; kind?: TrashKind; label?: string }>();
	let dirty = false;
	for (const [k, info] of Object.entries(meta)) {
		if (!k.startsWith(prefix)) continue;
		const rel = k.slice(prefix.length);
		const full = path.resolve(agentTrash, rel);
		if (!rel || !isInside(agentTrash, full)) {
			delete meta[k];
			dirty = true;
			continue;
		}
		try {
			fs.lstatSync(full);
			tracked.set(rel, { path: full, rel, original: info.original, at: info.at, ...(info.kind ? { kind: info.kind } : {}), ...(info.label ? { label: info.label } : {}) });
		} catch {
			delete meta[k];
			dirty = true;
		}
	}
	// Discover any untracked files placed directly in `trash/<agent>` outside our manifest.
	const untracked: Array<{ path: string; rel: string; original: string; at: number }> = [];
	const walk = (dir: string): void => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			const full = path.join(dir, e.name);
			const rel = relOf(agentTrash, full);
			if (tracked.has(rel)) continue;
			if (e.isDirectory()) {
				walk(full);
				continue;
			}
			try {
				const st = fs.lstatSync(full);
				untracked.push({ path: full, rel, original: rel, at: st.ctimeMs || st.mtimeMs });
			} catch {}
		}
	};
	walk(agentTrash);
	if (dirty) writeTrashMeta(mfile, meta);
	return [...tracked.values(), ...untracked];
}

export interface TrashEntry {
	agent: string;
	/** Path inside `trash/<agent>`, forward slashes (e.g. `nonsense.png` or `sessions/_t3161`). */
	path: string;
	/** Path from pine's home, for the read-only viewer (`trash/<agent>/...`). */
	homePath: string;
	/** Original path from the top of the agent's workspace, or session id (e.g. `_t3161`) for trashed sessions. */
	original: string;
	kind?: TrashKind;
	label?: string;
	folder: boolean;
	bytes: number;
	files: number;
	at: number;
	expires?: number;
	link?: boolean;
}

/** List every item waiting in pine's trash across all agents, newest first. */
export async function listTrash(trashBase: string, agents: Array<{ id: string; trashDays: number }>, metaFile?: string): Promise<TrashEntry[]> {
	if (!fs.existsSync(trashBase)) return [];
	const realTrash = realish(trashBase);
	const daysByAgent = new Map(agents.map((a) => [a.id, a.trashDays]));
	const ids = new Set<string>(agents.map((a) => a.id));
	try {
		for (const e of fs.readdirSync(realTrash, { withFileTypes: true })) {
			if (e.isDirectory() && !e.name.startsWith(".")) ids.add(e.name);
		}
	} catch {}
	const out: TrashEntry[] = [];
	for (const agent of ids) {
		const days = daysByAgent.get(agent) ?? 0;
		for (const item of trashed(realTrash, agent, metaFile)) {
			let st: fs.Stats;
			try {
				st = await fs.promises.lstat(item.path);
			} catch {
				continue;
			}
			const folder = st.isDirectory();
			const s = folder ? await sizeOf(item.path) : { bytes: st.size, files: 1 };
			out.push({
				agent,
				path: item.rel,
				homePath: `${TRASH_DIR}/${agent}/${item.rel}`,
				original: item.original,
				...(item.kind ? { kind: item.kind } : {}),
				...(item.label ? { label: item.label } : {}),
				folder,
				bytes: s.bytes,
				files: s.files,
				at: item.at,
				...(days > 0 ? { expires: item.at + days * DAY } : {}),
				...(st.isSymbolicLink() ? { link: true } : {}),
			});
		}
	}
	out.sort((a, b) => b.at - a.at || a.agent.localeCompare(b.agent) || a.path.localeCompare(b.path));
	return out;
}

/** Put one trashed item back in its agent's workspace at its original path. Refuses to overwrite an existing file. */
export async function restoreFromTrash(trashBase: string, agentId: string, rel: string, workspace: string, metaFile?: string): Promise<{ restored: string }> {
	const realTrash = realish(trashBase);
	const agentTrash = path.join(realTrash, agentId);
	if (!realFolder(realTrash, agentTrash)) throw new Error(`there is no trash for ${agentId}`);
	const src = nameIn(agentTrash, rel.replace(/\/+$/, ""));
	const normRel = relOf(agentTrash, src);
	const mfile = metaPath(realTrash, metaFile);
	const meta = readTrashMeta(mfile);
	const original = meta[`${agentId}/${normRel}`]?.original ?? normRel;
	const wsBase = realish(workspace);
	if (!original || original.includes("\0") || path.isAbsolute(original)) throw new Error(`cannot restore "${original}": invalid workspace path`);
	const dest = path.resolve(wsBase, original);
	if (dest === wsBase || !isInside(wsBase, dest)) throw new Error(`cannot restore "${original}": outside the workspace`);
	// Verify every existing ancestor of `dest` resolves inside `wsBase` (blocks symlink traversal).
	let anc = path.dirname(dest);
	while (anc !== wsBase && isInside(wsBase, anc)) {
		try {
			fs.lstatSync(anc);
			const realAnc = realish(anc);
			if (realAnc !== wsBase && !isInside(wsBase, realAnc)) throw new Error(`cannot restore "${original}": a link on the way points outside the workspace`);
			break;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
			anc = path.dirname(anc);
		}
	}
	if (fs.lstatSync(dest, { throwIfNoEntry: false })) throw new Error(`"${original}" already exists in ${agentId}'s workspace`);
	const script = 'set -e; if [ -e "$2" ] || [ -L "$2" ]; then exit 17; fi; mkdir -p -- "$(dirname -- "$2")"; mv -- "$1" "$2"';
	if (helperArgv([agentTrash, wsBase])) {
		const done = await boxed([agentTrash, wsBase], [bin("sh"), "-c", script, "sh", src, dest])!;
		if (done.code === 17) throw new Error(`"${original}" already exists in ${agentId}'s workspace`);
		if (done.code !== 0) throw new Error(done.err.trim().split("\n")[0] || `the helper ended with ${done.code}`);
	} else {
		moveSync(src, dest);
	}
	forgetTrash(mfile, agentId, [normRel]);
	pruneEmptyUp(path.dirname(src), agentTrash);
	removeIfEmpty(agentTrash);
	return { restored: original };
}

/** Permanently delete one item from an agent's trash. Returns bytes freed. */
export async function deleteFromTrash(trashBase: string, agentId: string, rel: string, metaFile?: string): Promise<{ freed: number }> {
	const realTrash = realish(trashBase);
	const agentTrash = path.join(realTrash, agentId);
	if (!realFolder(realTrash, agentTrash)) throw new Error(`there is no trash for ${agentId}`);
	const full = nameIn(agentTrash, rel.replace(/\/+$/, ""));
	const normRel = relOf(agentTrash, full);
	const freed = (await sizeOf(full)).bytes;
	await removeAll(agentTrash, [full]);
	forgetTrash(metaPath(realTrash, metaFile), agentId, [normRel]);
	pruneEmptyUp(path.dirname(full), agentTrash);
	removeIfEmpty(agentTrash);
	return { freed };
}

/** Delete what has waited in an agent's trash for `days`; all of it with `days` 0. Returns how many items went. */
export async function emptyTrash(trashBase: string, agentId: string, days: number, metaFile?: string): Promise<number> {
	if (!fs.existsSync(trashBase)) return 0;
	const realTrash = realish(trashBase);
	const agentTrash = path.join(realTrash, agentId);
	if (!realFolder(realTrash, agentTrash)) return 0;
	const all = trashed(realTrash, agentId, metaFile);
	const going = days <= 0 ? all : all.filter((t) => Date.now() - t.at >= days * DAY);
	if (!going.length) {
		removeIfEmpty(agentTrash);
		return 0;
	}
	await removeAll(agentTrash, going.map((t) => t.path));
	forgetTrash(metaPath(realTrash, metaFile), agentId, going.map((g) => g.rel));
	for (const dir of new Set(going.map((g) => path.dirname(g.path)))) pruneEmptyUp(dir, agentTrash);
	removeIfEmpty(agentTrash);
	return going.length;
}

/** Empty every agent's trash folder under `trashBase`. Returns total bytes freed and items removed. */
export async function emptyAllTrash(trashBase: string, metaFile?: string): Promise<{ freed: number; removed: number }> {
	if (!fs.existsSync(trashBase)) return { freed: 0, removed: 0 };
	const realTrash = realish(trashBase);
	let freed = 0;
	let removed = 0;
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(realTrash, { withFileTypes: true });
	} catch {
		return { freed: 0, removed: 0 };
	}
	for (const e of entries) {
		if (!e.isDirectory() || e.name.startsWith(".")) continue;
		const agentTrash = path.join(realTrash, e.name);
		freed += (await sizeOf(agentTrash)).bytes;
		removed += await emptyTrash(realTrash, e.name, 0, metaFile);
	}
	return { freed, removed };
}

/** Move an agent's trash folder and metadata when the agent is renamed. */
export function renameTrashAgent(trashBase: string, from: string, to: string, metaFile?: string): void {
	if (!fs.existsSync(trashBase)) return;
	const realTrash = realish(trashBase);
	const src = path.join(realTrash, from);
	const dst = path.join(realTrash, to);
	if (fs.existsSync(src)) {
		fs.rmSync(dst, { recursive: true, force: true });
		fs.renameSync(src, dst);
	}
	const mfile = metaPath(realTrash, metaFile);
	const meta = readTrashMeta(mfile);
	const prefix = `${from}/`;
	let changed = false;
	for (const k of Object.keys(meta)) {
		if (!k.startsWith(prefix)) continue;
		meta[`${to}/${k.slice(prefix.length)}`] = meta[k];
		delete meta[k];
		changed = true;
	}
	if (changed) writeTrashMeta(mfile, meta);
}

/** Remove an agent's trash folder and metadata when the agent is erased. */
export function removeTrashAgent(trashBase: string, id: string, metaFile?: string): void {
	if (!fs.existsSync(trashBase)) return;
	const realTrash = realish(trashBase);
	fs.rmSync(path.join(realTrash, id), { recursive: true, force: true });
	const mfile = metaPath(realTrash, metaFile);
	const meta = readTrashMeta(mfile);
	const prefix = `${id}/`;
	let changed = false;
	for (const k of Object.keys(meta)) {
		if (!k.startsWith(prefix)) continue;
		delete meta[k];
		changed = true;
	}
	if (changed) writeTrashMeta(mfile, meta);
}

/** A scan reads at least this many files of a workspace, and at least this share of them, within a few minutes. */
const SCAN_LEAST = 5;
const SCAN_SHARE = 0.4;

/**
 * The minutes in which most of a workspace's files were read at once. That is a program going through the
 * whole folder (a backup, a copy, a search, the system's index), not the agent using a file, so a read then
 * tells nothing about use. A minute counts with the minutes beside it, since such a pass can cross one.
 */
export async function scanMinutes(workspace: string): Promise<Set<number>> {
	const base = realish(workspace);
	const counts = new Map<number, number>();
	const s = await sizeOf(base, undefined, (st) => {
		const m = Math.floor(st.atimeMs / 60_000);
		counts.set(m, (counts.get(m) ?? 0) + 1);
	});
	const least = Math.max(SCAN_LEAST, Math.ceil(s.files * SCAN_SHARE));
	const out = new Set<number>();
	for (const m of counts.keys()) {
		if ((counts.get(m - 1) ?? 0) + counts.get(m)! + (counts.get(m + 1) ?? 0) >= least) {
			if (counts.has(m - 1)) out.add(m - 1);
			out.add(m);
			if (counts.has(m + 1)) out.add(m + 1);
		}
	}
	return out;
}

/** Whether a read fell in one of those minutes. */
export const scanned = (minutes: Set<number>, at: number) => minutes.has(Math.floor(at / 60_000));

// ---- a workspace, listed for its review ------------------------------------------------------------

export interface WorkspaceEntry {
	/** From the top of the workspace; a folder ends with "/". */
	path: string;
	folder: boolean;
	bytes: number;
	/** For a folder: the files in it, at any depth. */
	files: number;
	/** When it (for a folder: its newest file) was last written. */
	changed: number;
	/** For a folder: when its oldest file was last written. */
	oldest?: number;
	/** When it (for a folder: any file in it) was last read, as the system notes it (`Size.read`). */
	read: number;
	/** Why it stays whatever is asked: the agent's own file, a skill folder. */
	own?: string;
	/** A link: it is listed as itself, and what it points at is not looked at. */
	link?: boolean;
}

/**
 * What lies in one folder of a workspace (the top without `rel`), as names with sizes and ages:
 * a folder as one line with what it holds in all. Links are never followed, and a folder that
 * leads out of the workspace is not listed.
 */
export async function listWorkspace(workspace: string, rel = "", own: (full: string) => string | undefined = () => undefined): Promise<{ entries: WorkspaceEntry[]; total: Size } | undefined> {
	const base = realish(workspace);
	const dir = rel ? path.resolve(base, rel) : base;
	if (!realFolder(base, dir)) return undefined;
	const real = realish(dir);
	const entries: WorkspaceEntry[] = [];
	const total: Size = { ...NOTHING };
	for (const e of await fs.promises.readdir(real, { withFileTypes: true })) {
		const full = path.join(real, e.name);
		const why = own(full);
		if (e.isDirectory()) {
			const s = await sizeOf(full);
			entries.push({ path: `${relOf(base, full)}/`, folder: true, bytes: s.bytes, files: s.files, changed: s.newest, oldest: s.oldest || undefined, read: s.read, ...(why ? { own: why } : {}) });
			total.bytes += s.bytes;
			total.files += s.files;
			continue;
		}
		let st: fs.Stats;
		try {
			st = await fs.promises.lstat(full);
		} catch {
			continue;
		}
		entries.push({ path: relOf(base, full), folder: false, bytes: st.size, files: 1, changed: st.mtimeMs, read: st.atimeMs, ...(why ? { own: why } : {}), ...(st.isSymbolicLink() ? { link: true } : {}) });
		total.bytes += st.size;
		total.files++;
	}
	entries.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
	return { entries, total };
}

/** "3.2 MB", "410 KB", "12 bytes": a size for a person to read. */
export function sizeText(bytes: number): string {
	if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
	if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
	if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
	return `${bytes} byte${bytes === 1 ? "" : "s"}`;
}

/** "today", "yesterday", "12 days ago": how long ago something was written. */
export function agoText(at: number, now = Date.now()): string {
	const days = Math.floor((now - at) / DAY);
	return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}
