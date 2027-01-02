// Daemon-side Canvas store:
// - Lightweight metadata + live shared JSON `pine.state` live in SQLite (`Kv`) per conversation.
// - HTML (`index.html`), bounded HTML history (`.versions/v<N>.html`), and arbitrary relative
//   assets (images, video, audio, CSS, JS, fonts, JSON) live on disk under
//   `~/.pine/agents/<agent>/conversations/<session>/canvases/<id>/`.
// - Existing pre-disk SQLite rows with inline `html` migrate transparently on first read.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
	actorColorFor,
	applyCanvasHtmlEdits,
	applyCanvasOps,
	blankCanvasHtml,
	CANVAS_ID_RE,
	type CanvasActor,
	type CanvasAssetEntry,
	type CanvasDoc,
	type CanvasError,
	type CanvasHtmlEdit,
	type CanvasItem,
	type CanvasSessionState,
	type CanvasStateOp,
	type CanvasUpdateEvent,
	cleanCanvasId,
	cleanCanvasTitle,
	cleanCursorLabel,
	CURSOR_TTL_MS,
	type CursorSurface,
	MAX_CANVAS_ASSET_BYTES,
	MAX_CANVAS_ERROR_LEN,
	MAX_CANVAS_ERRORS,
	MAX_CANVAS_FOLDER_BYTES,
	MAX_CANVAS_FOLDER_FILES,
	MAX_CANVAS_HTML_BYTES,
	MAX_CANVAS_PRESENCE_BYTES,
	MAX_CANVAS_VERSIONS,
	MAX_CANVASES_PER_CONV,
	PRESENCE_TTL_MS,
	sanitizeStateObject,
	slugifyCanvasId,
	type SurfaceCursor,
	upgradeStarterCanvasHtml,
} from "./canvas.ts";
import { removeAll } from "./cleanup.ts";
import { SHARED_FILES, WORKSPACE_FILES } from "./config.ts";
import { cleanDesignFile, collectRelativeAssets, extractCssUrls, resolveRelativeAsset } from "./design.ts";
import { helperArgv, INSTRUCTION_FILES, isInside, realish } from "./security.ts";
import type { Bus, Kv } from "./store.ts";
import { expandHome } from "./util.ts";
import { putInto } from "./workspace-view.ts";

const VERSIONS_DIR = ".versions";
const INDEX_FILE = "index.html";
const SKIP_FOLDER_ENTRIES = new Set([".git", "node_modules", ".DS_Store", "Thumbs.db", ".pine", VERSIONS_DIR]);
/** Names that are read as instructions if copied between agents (Rule 15). */
const INSTRUCTION_NAMES = new Set([...INSTRUCTION_FILES, ...WORKSPACE_FILES, ...SHARED_FILES, "SKILL.md"].map((n) => n.toLowerCase()));

/** Supported relative asset MIME types inside a disk-backed canvas folder. */
export const CANVAS_ASSET_MIME: Record<string, string> = {
	// Images
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".svg": "image/svg+xml",
	".avif": "image/avif",
	".bmp": "image/bmp",
	".ico": "image/x-icon",
	// Video
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mov": "video/quicktime",
	".m4v": "video/x-m4v",
	".ogv": "video/ogg",
	// Audio
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".ogg": "audio/ogg",
	".m4a": "audio/mp4",
	".flac": "audio/flac",
	".aac": "audio/aac",
	".opus": "audio/opus",
	// Web & code
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".cjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".wasm": "application/wasm",
	".txt": "text/plain; charset=utf-8",
	".csv": "text/csv; charset=utf-8",
	".xml": "application/xml; charset=utf-8",
	".glsl": "text/plain; charset=utf-8",
	".vert": "text/plain; charset=utf-8",
	".frag": "text/plain; charset=utf-8",
	// Fonts
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".otf": "font/otf",
	// 3D & binary assets
	".glb": "model/gltf-binary",
	".gltf": "model/gltf+json",
	".obj": "text/plain; charset=utf-8",
	".mtl": "text/plain; charset=utf-8",
	".bin": "application/octet-stream",
};

interface StoredCanvasVersion {
	version: number;
	at: number;
	by: string;
	/** Only kept in memory/SQLite when no on-disk canvases directory is configured (legacy or unit tests). */
	html?: string;
}

interface StoredCanvasDoc {
	id: string;
	title: string;
	version: number;
	rev: number;
	updatedAt: number;
	updatedBy: CanvasActor;
	/** Only populated in SQLite for legacy pre-disk rows or when `resolveDir` is omitted. */
	html?: string;
	/** Last observed disk signature (`index.html` + assets) for change detection. */
	diskSig?: string;
	/** True when a shared-room guest wrote or edited this canvas; cleared when the owner trusts or overwrites it. */
	guestModified?: boolean;
	state: Record<string, unknown>;
	errors: CanvasError[];
	versions: StoredCanvasVersion[];
}

interface StoredCanvasIndex {
	open: boolean;
	activeId?: string;
	ids: string[];
}

interface PendingRun {
	runId: string;
	agent: string;
	session: string;
	canvasId: string;
	resolve: (res: { ok: boolean; value?: unknown; error?: string }) => void;
	timer: ReturnType<typeof setTimeout>;
}

const indexKey = (agent: string, session: string) => `canvas:${agent}:${session}:index`;
const docKey = (agent: string, session: string, id: string) => `canvas:${agent}:${session}:doc:${id}`;
const roomKey = (agent: string, session: string) => `${agent}:${session}`;

function readBoundedFile(filePath: string, maxBytes: number): Buffer {
	const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
	try {
		const st = fs.fstatSync(fd);
		if (!st.isFile()) throw new Error("not a regular file");
		if (st.size > maxBytes) throw new Error(`file exceeds maximum size (${maxBytes} bytes)`);
		const buf = Buffer.allocUnsafe(st.size);
		let got = 0;
		while (got < buf.length) {
			const n = fs.readSync(fd, buf, got, buf.length - got, got);
			if (n === 0) break;
			got += n;
		}
		if (got !== st.size) throw new Error(`file changed while reading ${path.basename(filePath)}`);
		return buf;
	} finally {
		fs.closeSync(fd);
	}
}

function assertNotSymlink(target: string): void {
	try {
		if (fs.lstatSync(target).isSymbolicLink()) {
			throw new Error(`refusing to follow symlink at ${path.basename(target)}`);
		}
	} catch (e) {
		if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return;
		throw e;
	}
}

function writeAtomicRegularFile(dir: string, rel: string, bytes: Buffer): void {
	const target = path.join(dir, rel);
	const parent = path.dirname(target);
	fs.mkdirSync(parent, { recursive: true });
	const realBase = realish(dir);
	const realParent = realish(parent);
	if (!isInside(realBase, realParent)) throw new Error("canvas file lies outside canvas folder");
	assertNotSymlink(target);
	const tmp = path.join(realParent, `.${path.basename(target)}.tmp.${crypto.randomBytes(6).toString("hex")}`);
	const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW ?? 0), 0o600);
	try {
		fs.writeFileSync(fd, bytes);
	} finally {
		fs.closeSync(fd);
	}
	try {
		assertNotSymlink(target);
		fs.renameSync(tmp, path.join(realParent, path.basename(target)));
	} catch (e) {
		try {
			fs.unlinkSync(tmp);
		} catch {}
		throw e;
	}
}

function ensureCanvasDir(root: string, id: string): string {
	fs.mkdirSync(root, { recursive: true });
	const base = realish(root);
	const dir = path.join(base, id);
	assertNotSymlink(dir);
	fs.mkdirSync(dir, { recursive: true });
	const real = realish(dir);
	if (!isInside(base, real) || real === base) throw new Error(`invalid canvas directory for "${id}"`);
	return real;
}

function resolveCanvasDir(root: string, id: string): string | undefined {
	const clean = cleanCanvasId(id);
	if (!clean || !fs.existsSync(root)) return undefined;
	const base = realish(root);
	const candidate = path.join(base, clean);
	try {
		const lst = fs.lstatSync(candidate);
		if (lst.isSymbolicLink() || !lst.isDirectory()) return undefined;
	} catch {
		return undefined;
	}
	const real = realish(candidate);
	return isInside(base, real) && real !== base ? real : undefined;
}

function cleanAssetRel(raw: string): string | undefined {
	const clean = cleanDesignFile(raw);
	if (!clean || clean === INDEX_FILE) return undefined;
	if (clean.split("/").some((seg) => seg.startsWith("."))) return undefined;
	return clean;
}

function statHash(st: fs.Stats): string {
	return `${Math.floor(st.mtimeMs).toString(36)}-${st.size.toString(36)}`;
}

function extractHtmlTitle(html: string): string | undefined {
	const m = /<title>([^<\n]{1,120})<\/title>/i.exec(html);
	return m ? m[1].trim() || undefined : undefined;
}

function humanizeCanvasId(id: string): string {
	return (
		id
			.replace(/[-_]+/g, " ")
			.replace(/\b\w/g, (c) => c.toUpperCase())
			.trim() || id
	);
}

/** Collects every supported regular asset file inside a canvas folder, flagging those directly referenced by HTML/CSS. */
function scanCanvasAssets(dir: string, html: string): { assets: CanvasAssetEntry[]; sig: string } {
	const referenced = new Set<string>(collectRelativeAssets(html, INDEX_FILE));
	// Expand transitive CSS url(...) references (1 level deep) so fonts/images in linked stylesheets are also marked referenced.
	for (const rel of [...referenced]) {
		if (!rel.toLowerCase().endsWith(".css")) continue;
		const clean = cleanAssetRel(rel);
		if (!clean) continue;
		const full = path.join(dir, clean);
		try {
			const real = realish(full);
			if (!isInside(dir, real)) continue;
			const css = readBoundedFile(real, MAX_CANVAS_HTML_BYTES).toString("utf8");
			for (const u of extractCssUrls(css)) {
				const resolved = resolveRelativeAsset(clean, u);
				if (resolved) referenced.add(resolved);
			}
		} catch {}
	}

	const assets: CanvasAssetEntry[] = [];
	const seenDirs = new Set<string>([dir]);
	const walk = (cur: string, relDir: string) => {
		let entries: fs.Dirent[];
		try {
			entries = fs.readdirSync(cur, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			if (SKIP_FOLDER_ENTRIES.has(e.name) || e.name.startsWith(".")) continue;
			if (assets.length >= MAX_CANVAS_FOLDER_FILES) return;
			const full = path.join(cur, e.name);
			let lst: fs.Stats;
			try {
				lst = fs.lstatSync(full);
			} catch {
				continue;
			}
			if (lst.isSymbolicLink()) continue;
			const real = realish(full);
			if (!isInside(dir, real)) continue;
			const rel = relDir ? `${relDir}/${e.name}` : e.name;
			if (lst.isDirectory()) {
				if (seenDirs.has(real)) continue;
				seenDirs.add(real);
				walk(full, rel);
			} else if (lst.isFile()) {
				if (rel === INDEX_FILE) continue;
				if (lst.size > MAX_CANVAS_ASSET_BYTES) continue;
				const mime = CANVAS_ASSET_MIME[path.extname(e.name).toLowerCase()];
				if (!mime) continue;
				assets.push({
					path: rel,
					mime,
					size: lst.size,
					hash: statHash(lst),
					...(referenced.has(rel) ? { referenced: true } : {}),
				});
			}
		}
	};
	walk(dir, "");
	assets.sort((a, b) => a.path.localeCompare(b.path));

	let indexSig = "";
	try {
		const st = fs.lstatSync(path.join(dir, INDEX_FILE));
		if (st.isFile()) indexSig = statHash(st);
	} catch {}
	const sig = `${indexSig}|${assets.map((a) => `${a.path}:${a.hash}`).join(",")}`;
	return { assets, sig };
}

/** Resolves a path strictly inside `canvasesRoot/<canvasId>/<rel>`, ignoring `.versions` and dotfiles. */
export function resolveCanvasFileTarget(
	canvasesRoot: string,
	rawPath: string,
	baseDir?: string,
): { id: string; rel: string; exists: boolean } | undefined {
	if (typeof rawPath !== "string" || !rawPath.trim() || rawPath.includes("\0")) return undefined;
	const base = realish(canvasesRoot);
	const expanded = expandHome(rawPath.trim());
	const candidate = path.isAbsolute(expanded)
		? expanded
		: baseDir
			? path.resolve(baseDir, expanded)
			: undefined;
	if (!candidate) return undefined;
	const resolved = realish(candidate);
	if (!isInside(base, resolved) || resolved === base) return undefined;
	const relFromRoot = path.relative(base, resolved).split(path.sep).join("/");
	const slash = relFromRoot.indexOf("/");
	if (slash <= 0) return undefined;
	const id = cleanCanvasId(relFromRoot.slice(0, slash));
	const rel = cleanDesignFile(relFromRoot.slice(slash + 1));
	if (!id || !rel) return undefined;
	if (rel.split("/").some((part) => part.startsWith("."))) return undefined;
	let exists = false;
	try {
		exists = fs.lstatSync(resolved).isFile();
	} catch {
		exists = false;
	}
	return { id, rel, exists };
}

function toItem(doc: StoredCanvasDoc): CanvasItem {
	return {
		id: doc.id,
		title: doc.title,
		version: doc.version,
		rev: doc.rev,
		updatedAt: doc.updatedAt,
		updatedBy: doc.updatedBy,
		errorCount: doc.errors.length,
		...(doc.guestModified ? { guestModified: true } : {}),
	};
}

export class CanvasStore {
	private kv: Kv;
	private bus: Bus;
	private now: () => number;
	private resolveDir?: (agent: string, session: string) => string | undefined;
	/** Live cursors & presence per room (`agent:session`) -> key (`surface:targetId:actorId`) -> SurfaceCursor. */
	private cursors = new Map<string, Map<string, SurfaceCursor>>();
	/** Pending agent `canvas.run` calls waiting for an open owner frame to answer. */
	private pendingRuns = new Map<string, PendingRun>();
	/** Optional hook called whenever a room's canvas changes (wired to ShareManager). */
	onChange?: (agent: string, session: string, ev: CanvasUpdateEvent) => void;
	/** Optional hook called whenever a cursor/presence updates (wired to ShareManager). */
	onCursor?: (agent: string, session: string, cursor: SurfaceCursor, excludeGrantId?: string) => void;

	constructor(
		kv: Kv,
		bus: Bus,
		opts?: (() => number) | { now?: () => number; resolveDir?: (agent: string, session: string) => string | undefined },
	) {
		this.kv = kv;
		this.bus = bus;
		if (typeof opts === "function") {
			this.now = opts;
		} else {
			this.now = opts?.now ?? Date.now;
			this.resolveDir = opts?.resolveDir;
		}
	}

	/** On-disk root folder holding `<canvas-id>/` directories for a conversation, if disk backing is enabled. */
	dirFor(agent: string, session: string, id?: string): string | undefined {
		const root = this.resolveDir?.(agent, session);
		if (!root) return undefined;
		if (!id) return root;
		const clean = cleanCanvasId(id);
		return clean ? path.join(root, clean) : undefined;
	}

	private readIndex(agent: string, session: string): StoredCanvasIndex {
		const raw = this.kv.get<StoredCanvasIndex>(indexKey(agent, session));
		if (!raw || typeof raw !== "object" || !Array.isArray(raw.ids)) {
			return { open: false, ids: [] };
		}
		const ids = raw.ids.filter((id): id is string => typeof id === "string" && CANVAS_ID_RE.test(id));
		const activeId = typeof raw.activeId === "string" && ids.includes(raw.activeId) ? raw.activeId : ids[0];
		return { open: Boolean(raw.open), activeId, ids };
	}

	private writeIndex(agent: string, session: string, idx: StoredCanvasIndex): void {
		this.kv.set(indexKey(agent, session), idx);
	}

	private writeDiskHtml(root: string, id: string, version: number, html: string, keepVersions: number[]): string {
		const dir = ensureCanvasDir(root, id);
		const bytes = Buffer.from(html, "utf8");
		writeAtomicRegularFile(dir, INDEX_FILE, bytes);
		writeAtomicRegularFile(dir, path.join(VERSIONS_DIR, `v${version}.html`), bytes);
		const keepSet = new Set(keepVersions.map((v) => `v${v}.html`));
		const vDir = path.join(dir, VERSIONS_DIR);
		try {
			for (const name of fs.readdirSync(vDir)) {
				if (!keepSet.has(name) && /^v\d+\.html$/.test(name)) {
					try {
						fs.unlinkSync(path.join(vDir, name));
					} catch {}
				}
			}
		} catch {}
		return dir;
	}

	private readDiskHtml(root: string, id: string, version?: number): string | undefined {
		const dir = resolveCanvasDir(root, id);
		if (!dir) return undefined;
		const rel = version !== undefined ? path.join(VERSIONS_DIR, `v${version}.html`) : INDEX_FILE;
		const full = path.join(dir, rel);
		try {
			assertNotSymlink(full);
			const real = realish(full);
			if (!isInside(dir, real)) return undefined;
			return readBoundedFile(real, MAX_CANVAS_HTML_BYTES).toString("utf8");
		} catch {
			return undefined;
		}
	}

	private writeDoc(agent: string, session: string, doc: StoredCanvasDoc): void {
		const root = this.resolveDir?.(agent, session);
		if (root) {
			// Persist lean metadata + shared state only in SQLite; HTML lives on disk.
			const lean: StoredCanvasDoc = {
				id: doc.id,
				title: doc.title,
				version: doc.version,
				rev: doc.rev,
				updatedAt: doc.updatedAt,
				updatedBy: doc.updatedBy,
				...(doc.diskSig ? { diskSig: doc.diskSig } : {}),
				...(doc.guestModified ? { guestModified: true } : {}),
				state: doc.state,
				errors: doc.errors,
				versions: doc.versions.map((v) => ({ version: v.version, at: v.at, by: v.by })),
			};
			this.kv.set(docKey(agent, session, doc.id), lean);
		} else {
			this.kv.set(docKey(agent, session, doc.id), doc);
		}
	}

	private readDoc(agent: string, session: string, id: string): { doc: StoredCanvasDoc; html: string; dir?: string; assets?: CanvasAssetEntry[] } | undefined {
		const clean = cleanCanvasId(id);
		if (!clean) return undefined;
		const raw = this.kv.get<StoredCanvasDoc>(docKey(agent, session, clean));
		if (!raw || typeof raw !== "object") return undefined;

		const root = this.resolveDir?.(agent, session);
		const versions: StoredCanvasVersion[] = Array.isArray(raw.versions)
			? raw.versions.map((v) => ({ version: v.version, at: v.at, by: v.by, ...(typeof v.html === "string" ? { html: v.html } : {}) }))
			: [{ version: raw.version || 1, at: raw.updatedAt || this.now(), by: raw.updatedBy?.name || "agent", ...(typeof raw.html === "string" ? { html: raw.html } : {}) }];

		let html: string | undefined;
		let dir: string | undefined;
		let needsSave = false;

		if (root) {
			if (typeof raw.html === "string") {
				// One-time transparent migration from legacy inline SQLite HTML to on-disk folder.
				const upgraded = raw.version === 1 ? upgradeStarterCanvasHtml(raw.html, raw.title) : null;
				html = upgraded ?? raw.html;
				const keep = versions.map((v) => v.version);
				dir = ensureCanvasDir(root, clean);
				for (const v of versions) {
					const vh = v.version === raw.version ? html : v.html;
					if (typeof vh === "string") {
						writeAtomicRegularFile(dir, path.join(VERSIONS_DIR, `v${v.version}.html`), Buffer.from(vh, "utf8"));
					}
				}
				this.writeDiskHtml(root, clean, raw.version || 1, html, keep);
				needsSave = true;
			} else {
				dir = resolveCanvasDir(root, clean);
				html = this.readDiskHtml(root, clean);
				if (html === undefined) return undefined;
				if (raw.version === 1) {
					const upgraded = upgradeStarterCanvasHtml(html, raw.title);
					if (upgraded) {
						html = upgraded;
						this.writeDiskHtml(root, clean, 1, html, versions.map((v) => v.version));
						needsSave = true;
					}
				}
			}
		} else {
			if (typeof raw.html !== "string") return undefined;
			const upgraded = raw.version === 1 ? upgradeStarterCanvasHtml(raw.html, raw.title) : null;
			html = upgraded ?? raw.html;
			if (upgraded) {
				for (const v of versions) if (v.version === 1) v.html = html;
				needsSave = true;
			}
		}

		let assets: CanvasAssetEntry[] | undefined;
		const diskSig = raw.diskSig;
		if (dir) {
			const scanned = scanCanvasAssets(dir, html);
			assets = scanned.assets;
		}

		const doc: StoredCanvasDoc = {
			...raw,
			...(root ? {} : { html }),
			...(diskSig ? { diskSig } : {}),
			state: raw.state && typeof raw.state === "object" && !Array.isArray(raw.state) ? raw.state : {},
			errors: Array.isArray(raw.errors) ? raw.errors : [],
			versions,
		};
		if (needsSave) this.writeDoc(agent, session, doc);
		return { doc, html, dir, assets };
	}

	private toPublicDoc(loaded: { doc: StoredCanvasDoc; html: string; dir?: string; assets?: CanvasAssetEntry[] }, overrideHtml?: string, overrideVersion?: number): CanvasDoc {
		return {
			...toItem(loaded.doc),
			version: overrideVersion ?? loaded.doc.version,
			html: overrideHtml ?? loaded.html,
			state: loaded.doc.state,
			errors: loaded.doc.errors,
			versions: loaded.doc.versions.map((v) => ({ version: v.version, at: v.at, by: v.by })),
			...(loaded.assets ? { assets: loaded.assets } : {}),
			...(loaded.dir ? { dir: loaded.dir } : {}),
		};
	}

	private emit(agent: string, session: string, ev: CanvasUpdateEvent, source = "pine"): void {
		this.bus.publish("pine/canvas", { agent, session, ...ev }, { persist: false, source });
		this.onChange?.(agent, session, ev);
	}

	/** Summary state for a conversation's Canvas tab. */
	sessionState(agent: string, session: string): CanvasSessionState {
		const idx = this.readIndex(agent, session);
		const items: CanvasItem[] = [];
		for (const id of idx.ids) {
			const loaded = this.readDoc(agent, session, id);
			if (loaded) items.push(toItem(loaded.doc));
		}
		items.sort((a, b) => b.updatedAt - a.updatedAt);
		const activeId = idx.activeId && items.some((i) => i.id === idx.activeId) ? idx.activeId : items[0]?.id;
		return { open: idx.open, ...(activeId ? { activeId } : {}), items };
	}

	/** All conversations that currently hold at least one Canvas document (used by `/work` surface summaries). */
	listActive(): Array<{ agent: string; session: string; count: number; open: boolean }> {
		const out: Array<{ agent: string; session: string; count: number; open: boolean }> = [];
		for (const key of this.kv.keys("canvas:")) {
			if (!key.endsWith(":index")) continue;
			const inner = key.slice("canvas:".length, -":index".length);
			const sep = inner.indexOf(":");
			if (sep <= 0) continue;
			const agent = inner.slice(0, sep);
			const session = inner.slice(sep + 1);
			if (!session) continue;
			const idx = this.readIndex(agent, session);
			if (idx.ids.length > 0) out.push({ agent, session, count: idx.ids.length, open: idx.open });
		}
		return out;
	}

	/** Read one full Canvas document (or a specific historical version's HTML). */
	get(agent: string, session: string, id: string, version?: number): CanvasDoc | undefined {
		const loaded = this.readDoc(agent, session, id);
		if (!loaded) return undefined;
		if (typeof version === "number" && Number.isInteger(version) && version !== loaded.doc.version) {
			const found = loaded.doc.versions.find((v) => v.version === version);
			if (!found) throw new Error(`canvas "${loaded.doc.id}" has no saved version ${version}`);
			const root = this.resolveDir?.(agent, session);
			const histHtml = root ? this.readDiskHtml(root, loaded.doc.id, version) : found.html;
			if (typeof histHtml !== "string") throw new Error(`canvas "${loaded.doc.id}" has no saved version ${version}`);
			return this.toPublicDoc(loaded, histHtml, found.version);
		}
		return this.toPublicDoc(loaded);
	}

	/** Read one relative binary/text asset file strictly inside a canvas's on-disk folder. */
	readAsset(agent: string, session: string, id: string, relPath: string): { path: string; mime: string; bytes: Buffer; hash: string } | undefined {
		const root = this.resolveDir?.(agent, session);
		if (!root) return undefined;
		const cleanId = cleanCanvasId(id);
		if (!cleanId) return undefined;
		const dir = resolveCanvasDir(root, cleanId);
		if (!dir) return undefined;
		const clean = cleanAssetRel(relPath);
		if (!clean) return undefined;
		const mime = CANVAS_ASSET_MIME[path.extname(clean).toLowerCase()];
		if (!mime) return undefined;
		const full = path.join(dir, clean);
		try {
			assertNotSymlink(full);
			const real = realish(full);
			if (!isInside(dir, real)) return undefined;
			const st = fs.lstatSync(real);
			if (!st.isFile() || st.size > MAX_CANVAS_ASSET_BYTES) return undefined;
			const bytes = readBoundedFile(real, MAX_CANVAS_ASSET_BYTES);
			return { path: clean, mime, bytes, hash: statHash(st) };
		} catch {
			return undefined;
		}
	}

	/** Create or overwrite a Canvas document with new HTML (and optional initial/replacement state). */
	write(
		agent: string,
		session: string,
		opts: {
			id?: string;
			title?: string;
			html?: string;
			state?: Record<string, unknown>;
			open?: boolean;
			actor: CanvasActor;
			source?: string;
		},
	): CanvasDoc {
		const idx = this.readIndex(agent, session);
		const title = cleanCanvasTitle(opts.title, opts.id ? opts.id : "Playground");
		let id = cleanCanvasId(opts.id);
		if (!id) {
			const base = slugifyCanvasId(title, "canvas");
			id = base;
			let n = 2;
			while (idx.ids.includes(id) && n < 100) id = `${base.slice(0, 58)}-${n++}`;
		}
		const existing = this.readDoc(agent, session, id);
		if (!existing && idx.ids.length >= MAX_CANVASES_PER_CONV) {
			throw new Error(`conversation already has ${MAX_CANVASES_PER_CONV} canvases; delete one first`);
		}
		const html = typeof opts.html === "string" && opts.html.length ? opts.html : existing ? existing.html : blankCanvasHtml(title);
		const htmlBytes = Buffer.byteLength(html, "utf8");
		if (htmlBytes > MAX_CANVAS_HTML_BYTES) {
			throw new Error(`canvas HTML exceeds ${MAX_CANVAS_HTML_BYTES} byte limit`);
		}
		const ts = this.now();
		const nextVersion = existing ? existing.doc.version + 1 : 1;
		const nextState = opts.state !== undefined ? sanitizeStateObject(opts.state) : existing ? existing.doc.state : {};
		const nextRev = existing ? (opts.state !== undefined ? existing.doc.rev + 1 : existing.doc.rev) : opts.state !== undefined ? 1 : 0;
		const root = this.resolveDir?.(agent, session);
		const versions: StoredCanvasVersion[] = existing ? [...existing.doc.versions] : [];
		versions.push({ version: nextVersion, at: ts, by: opts.actor.name, ...(root ? {} : { html }) });
		while (versions.length > MAX_CANVAS_VERSIONS) versions.shift();

		let dir: string | undefined;
		let assets: CanvasAssetEntry[] | undefined;
		let diskSig: string | undefined;
		if (root) {
			dir = this.writeDiskHtml(root, id, nextVersion, html, versions.map((v) => v.version));
			const scanned = scanCanvasAssets(dir, html);
			assets = scanned.assets;
			diskSig = scanned.sig;
		}

		const guestModified =
			opts.actor.kind === "guest" ? true : opts.actor.kind === "host" ? false : existing?.doc.guestModified === true;
		const doc: StoredCanvasDoc = {
			id,
			title: opts.title !== undefined ? cleanCanvasTitle(opts.title, existing?.doc.title ?? title) : existing?.doc.title ?? title,
			version: nextVersion,
			rev: nextRev,
			updatedAt: ts,
			updatedBy: opts.actor,
			...(root ? {} : { html }),
			...(diskSig ? { diskSig } : {}),
			...(guestModified ? { guestModified: true } : {}),
			state: nextState,
			errors: [], // Writing a new version clears errors from the previous version.
			versions,
		};
		this.writeDoc(agent, session, doc);

		if (!idx.ids.includes(id)) idx.ids.push(id);
		const shouldOpen = opts.open !== false;
		if (shouldOpen) {
			idx.open = true;
			idx.activeId = id;
		} else if (!idx.activeId) {
			idx.activeId = id;
		}
		this.writeIndex(agent, session, idx);

		const pub = this.toPublicDoc({ doc, html, dir, assets });
		const sessState = this.sessionState(agent, session);
		this.emit(agent, session, { kind: "doc", doc: pub, sessionState: sessState, open: shouldOpen }, opts.source);
		return pub;
	}

	/**
	 * Sync a disk-backed canvas folder (`index.html` + relative assets) into the store and broadcast
	 * a live update whenever files changed (used after direct agent file writes or manual refresh).
	 */
	syncFromDisk(
		agent: string,
		session: string,
		id: string,
		opts: { actor: CanvasActor; source?: string; open?: boolean; force?: boolean } ,
	): { doc: CanvasDoc; changed: boolean } | undefined {
		const root = this.resolveDir?.(agent, session);
		if (!root) return undefined;
		const clean = cleanCanvasId(id);
		if (!clean) return undefined;
		const dir = resolveCanvasDir(root, clean);
		if (!dir) return undefined;
		const html = this.readDiskHtml(root, clean);
		if (html === undefined) return undefined;

		const idx = this.readIndex(agent, session);
		const existing = this.readDoc(agent, session, clean);
		const scanned = scanCanvasAssets(dir, html);
		if (existing && !opts.force && existing.doc.diskSig === scanned.sig) {
			return { doc: this.toPublicDoc(existing), changed: false };
		}
		if (!existing && idx.ids.length >= MAX_CANVASES_PER_CONV) {
			throw new Error(`conversation already has ${MAX_CANVASES_PER_CONV} canvases; delete one first`);
		}

		const ts = this.now();
		const nextVersion = existing ? existing.doc.version + 1 : 1;
		const title = existing?.doc.title ?? cleanCanvasTitle(extractHtmlTitle(html), humanizeCanvasId(clean));
		const versions: StoredCanvasVersion[] = existing ? [...existing.doc.versions] : [];
		versions.push({ version: nextVersion, at: ts, by: opts.actor.name });
		while (versions.length > MAX_CANVAS_VERSIONS) versions.shift();
		this.writeDiskHtml(root, clean, nextVersion, html, versions.map((v) => v.version));
		const rescan = scanCanvasAssets(dir, html);

		const guestModified =
			opts.actor.kind === "guest" ? true : opts.actor.kind === "host" ? false : existing?.doc.guestModified === true;
		const doc: StoredCanvasDoc = {
			id: clean,
			title,
			version: nextVersion,
			rev: existing?.doc.rev ?? 0,
			updatedAt: ts,
			updatedBy: opts.actor,
			diskSig: rescan.sig,
			...(guestModified ? { guestModified: true } : {}),
			state: existing?.doc.state ?? {},
			errors: [],
			versions,
		};
		this.writeDoc(agent, session, doc);

		if (!idx.ids.includes(clean)) idx.ids.push(clean);
		const shouldOpen = opts.open !== false;
		if (shouldOpen) {
			idx.open = true;
			idx.activeId = clean;
		} else if (!idx.activeId) {
			idx.activeId = clean;
		}
		this.writeIndex(agent, session, idx);

		const pub = this.toPublicDoc({ doc, html, dir, assets: rescan.assets });
		const sessState = this.sessionState(agent, session);
		this.emit(agent, session, { kind: "doc", doc: pub, sessionState: sessState, open: shouldOpen }, opts.source);
		return { doc: pub, changed: true };
	}

	/**
	 * Copies an owner-chosen folder containing a root `index.html` into the conversation's canvases
	 * folder as a new interactive Canvas (max 500 files, 100 MB total, 25 MB per file).
	 */
	async importFolder(
		agent: string,
		session: string,
		opts: { sourceDir: string; title?: string; id?: string; actor: CanvasActor; source?: string; open?: boolean },
	): Promise<CanvasDoc> {
		const root = this.resolveDir?.(agent, session);
		if (!root) throw new Error("disk-backed canvases are not configured");
		const sourceDir = opts.sourceDir?.trim();
		if (!sourceDir || sourceDir.includes("\0")) throw new Error("A folder path is required.");
		const srcReal = realish(expandHome(sourceDir));
		let srcStat: fs.Stats;
		try {
			srcStat = fs.statSync(srcReal);
		} catch {
			throw new Error(`Folder not found: ${sourceDir}`);
		}
		if (!srcStat.isDirectory()) throw new Error(`"${path.basename(srcReal)}" is not a folder.`);

		const folderName = path.basename(srcReal) || "Canvas";
		const indexCandidate = path.join(srcReal, INDEX_FILE);
		let hasIndex = false;
		try {
			const lst = fs.lstatSync(indexCandidate);
			if (lst.isFile()) {
				hasIndex = true;
			} else if (lst.isSymbolicLink()) {
				const target = realish(indexCandidate);
				hasIndex = isInside(srcReal, target) && fs.statSync(target).isFile();
			}
		} catch {
			hasIndex = false;
		}
		if (!hasIndex) {
			throw new Error(`Cannot import "${folderName}": the folder must contain an index.html file at its root.`);
		}

		const idx = this.readIndex(agent, session);
		if (idx.ids.length >= MAX_CANVASES_PER_CONV) {
			throw new Error(`conversation already has ${MAX_CANVASES_PER_CONV} canvases; delete one first`);
		}

		const files: Array<{ rel: string; full: string; size: number }> = [];
		let totalBytes = 0;
		const seenDirs = new Set<string>([srcReal]);
		const walk = (dir: string, relDir: string) => {
			let entries: fs.Dirent[];
			try {
				entries = fs.readdirSync(dir, { withFileTypes: true });
			} catch {
				return;
			}
			for (const e of entries) {
				if (SKIP_FOLDER_ENTRIES.has(e.name) || (e.name.startsWith(".") && e.name !== ".well-known")) continue;
				const full = path.join(dir, e.name);
				let st: fs.Stats;
				let real: string;
				try {
					st = fs.statSync(full);
					real = realish(full);
				} catch {
					continue;
				}
				if (!isInside(srcReal, real)) continue;
				const rel = relDir ? `${relDir}/${e.name}` : e.name;
				if (st.isDirectory()) {
					if (seenDirs.has(real)) continue;
					seenDirs.add(real);
					walk(full, rel);
				} else if (st.isFile()) {
					if (INSTRUCTION_NAMES.has(e.name.toLowerCase())) continue;
					if (files.length >= MAX_CANVAS_FOLDER_FILES) {
						throw new Error(`Cannot import "${folderName}": folder has more than ${MAX_CANVAS_FOLDER_FILES} files.`);
					}
					if (st.size > MAX_CANVAS_ASSET_BYTES) {
						throw new Error(`Cannot import "${folderName}": "${rel}" exceeds the 25 MB file limit.`);
					}
					totalBytes += st.size;
					if (totalBytes > MAX_CANVAS_FOLDER_BYTES) {
						throw new Error(`Cannot import "${folderName}": folder exceeds the 100 MB import limit.`);
					}
					files.push({ rel, full: real, size: st.size });
				}
			}
		};
		walk(srcReal, "");

		const indexEntry = files.find((f) => f.rel === INDEX_FILE);
		if (!indexEntry) throw new Error(`Cannot import "${folderName}": index.html could not be read.`);
		if (indexEntry.size > MAX_CANVAS_HTML_BYTES) {
			throw new Error(`Cannot import "${folderName}": index.html exceeds the 2 MB HTML limit.`);
		}

		const title = cleanCanvasTitle(opts.title, folderName);
		let id = cleanCanvasId(opts.id);
		if (!id || idx.ids.includes(id)) {
			const base = slugifyCanvasId(id || title, "canvas");
			id = base;
			let n = 2;
			while ((idx.ids.includes(id) || fs.existsSync(path.join(root, id))) && n < 100) id = `${base.slice(0, 58)}-${n++}`;
		}

		const destDir = ensureCanvasDir(root, id);
		try {
			for (const f of files) {
				const bytes = readBoundedFile(f.full, f.rel === INDEX_FILE ? MAX_CANVAS_HTML_BYTES : MAX_CANVAS_ASSET_BYTES);
				const target = path.join(destDir, f.rel);
				const parent = path.dirname(target);
				if (!fs.existsSync(parent)) fs.mkdirSync(parent, { recursive: true });
				const realParent = realish(parent);
				if (!isInside(destDir, realParent)) throw new Error("imported file lies outside canvas folder");
				const safeTarget = path.join(realParent, path.basename(target));
				if (!isInside(destDir, safeTarget)) throw new Error("imported file lies outside canvas folder");
				if (helperArgv([destDir])) {
					const done = await putInto(destDir, safeTarget, bytes);
					if (done.code !== 0) throw new Error(done.err.trim().split("\n")[0] || `could not write ${f.rel}`);
				} else {
					writeAtomicRegularFile(destDir, f.rel, bytes);
				}
			}
			const synced = this.syncFromDisk(agent, session, id, {
				actor: opts.actor,
				source: opts.source,
				open: opts.open,
				force: true,
			});
			if (!synced) throw new Error("failed to register imported canvas");
			if (synced.doc.title !== title) {
				const loaded = this.readDoc(agent, session, id);
				if (loaded) {
					loaded.doc.title = title;
					this.writeDoc(agent, session, loaded.doc);
					const pub = this.toPublicDoc(loaded);
					const sessState = this.sessionState(agent, session);
					this.emit(agent, session, { kind: "doc", doc: pub, sessionState: sessState, open: opts.open !== false }, opts.source);
					return pub;
				}
			}
			return synced.doc;
		} catch (e) {
			await removeAll(root, [destDir]).catch(() => undefined);
			throw e;
		}
	}

	/** Apply exact search/replace edits to an existing canvas to create the next version. */
	edit(
		agent: string,
		session: string,
		opts: {
			id: string;
			edits: CanvasHtmlEdit[];
			title?: string;
			open?: boolean;
			actor: CanvasActor;
			source?: string;
		},
	): CanvasDoc {
		const existing = this.readDoc(agent, session, opts.id);
		if (!existing) throw new Error(`no such canvas "${opts.id}"`);
		const nextHtml = applyCanvasHtmlEdits(existing.html, opts.edits);
		return this.write(agent, session, {
			id: existing.doc.id,
			title: opts.title ?? existing.doc.title,
			html: nextHtml,
			open: opts.open,
			actor: opts.actor,
			source: opts.source,
		});
	}

	/** Atomically patch shared JSON `pine.state` and broadcast to all viewers + shared guests. */
	patchState(
		agent: string,
		session: string,
		opts: {
			id: string;
			ops: CanvasStateOp[];
			actor: CanvasActor;
			source?: string;
		},
	): { id: string; rev: number; state: Record<string, unknown> } {
		const existing = this.readDoc(agent, session, opts.id);
		if (!existing) throw new Error(`no such canvas "${opts.id}"`);
		const nextState = applyCanvasOps(existing.doc.state, opts.ops);
		existing.doc.state = nextState;
		existing.doc.rev += 1;
		existing.doc.updatedAt = this.now();
		existing.doc.updatedBy = opts.actor;
		this.writeDoc(agent, session, existing.doc);
		this.emit(
			agent,
			session,
			{ kind: "state", id: existing.doc.id, rev: existing.doc.rev, state: nextState, ops: opts.ops, by: opts.actor },
			opts.source,
		);
		return { id: existing.doc.id, rev: existing.doc.rev, state: nextState };
	}

	/** Open, focus, or close the Canvas tab for a conversation. */
	setOpen(agent: string, session: string, opts: { open?: boolean; activeId?: string; source?: string }): CanvasSessionState {
		const idx = this.readIndex(agent, session);
		if (opts.activeId !== undefined) {
			const clean = cleanCanvasId(opts.activeId);
			if (!clean || !idx.ids.includes(clean)) throw new Error(`no such canvas "${opts.activeId}"`);
			idx.activeId = clean;
		}
		if (typeof opts.open === "boolean") idx.open = opts.open;
		this.writeIndex(agent, session, idx);
		const state = this.sessionState(agent, session);
		this.emit(agent, session, { kind: "list", state }, opts.source);
		return state;
	}

	/** Owner explicitly clears `guestModified` on a canvas so host bridges may run for it. */
	trust(agent: string, session: string, id: string, source = "pine"): CanvasDoc {
		const existing = this.readDoc(agent, session, id);
		if (!existing) throw new Error(`no such canvas "${id}"`);
		if (existing.doc.guestModified) {
			delete existing.doc.guestModified;
			this.writeDoc(agent, session, existing.doc);
		}
		const pub = this.toPublicDoc(existing);
		const sessState = this.sessionState(agent, session);
		this.emit(agent, session, { kind: "doc", doc: pub, sessionState: sessState, open: false }, source);
		return pub;
	}

	/** Delete a canvas from the conversation (SQLite metadata/state + on-disk folder). */
	delete(agent: string, session: string, id: string, source = "pine"): CanvasSessionState {
		const clean = cleanCanvasId(id);
		if (!clean) throw new Error(`invalid canvas id "${id}"`);
		const idx = this.readIndex(agent, session);
		if (!idx.ids.includes(clean)) throw new Error(`no such canvas "${id}"`);
		this.kv.set(docKey(agent, session, clean), null);
		const root = this.resolveDir?.(agent, session);
		if (root) {
			const dir = resolveCanvasDir(root, clean);
			if (dir) {
				try {
					fs.rmSync(dir, { recursive: true, force: true });
				} catch {}
			}
		}
		idx.ids = idx.ids.filter((x) => x !== clean);
		if (idx.activeId === clean) idx.activeId = idx.ids[0];
		if (!idx.ids.length) idx.open = false;
		this.writeIndex(agent, session, idx);
		const state = this.sessionState(agent, session);
		this.emit(agent, session, { kind: "delete", id: clean, state }, source);
		return state;
	}

	/** Append deduplicated runtime errors reported from an open Canvas iframe. */
	reportErrors(
		agent: string,
		session: string,
		opts: {
			id: string;
			version: number;
			errors: Array<{ kind: "console" | "uncaught" | "blocked"; text: string }>;
			actor: CanvasActor;
		},
	): CanvasError[] {
		const existing = this.readDoc(agent, session, opts.id);
		if (!existing || existing.doc.version !== opts.version) return [];
		const ts = this.now();
		let changed = false;
		for (const raw of opts.errors.slice(0, 10)) {
			if (existing.doc.errors.length >= MAX_CANVAS_ERRORS) break;
			const kind = raw.kind === "console" || raw.kind === "blocked" ? raw.kind : "uncaught";
			const text = String(raw.text ?? "").trim().slice(0, MAX_CANVAS_ERROR_LEN);
			if (!text) continue;
			if (existing.doc.errors.some((e) => e.kind === kind && e.text === text)) continue;
			existing.doc.errors.push({ kind, text, at: ts, by: opts.actor.id, name: opts.actor.name });
			changed = true;
		}
		if (changed) {
			this.writeDoc(agent, session, existing.doc);
			this.emit(agent, session, { kind: "errors", id: existing.doc.id, version: existing.doc.version, errors: existing.doc.errors });
		}
		return existing.doc.errors;
	}

	/** Update ephemeral live cursor / presence for any human or agent viewing Canvas or Design. */
	updateCursor(
		agent: string,
		session: string,
		input: {
			surface: CursorSurface;
			targetId: string;
			actorId: string;
			name: string;
			actorKind: "host" | "guest" | "agent";
			color?: string;
			x?: number;
			y?: number;
			visible?: boolean;
			label?: string;
			data?: unknown;
		},
		excludeGrantId?: string,
	): SurfaceCursor {
		const rk = roomKey(agent, session);
		let map = this.cursors.get(rk);
		if (!map) {
			map = new Map();
			this.cursors.set(rk, map);
		}
		const targetId = String(input.targetId || "").slice(0, 160);
		const key = `${input.surface}:${targetId}:${input.actorId}`;
		const prev = map.get(key);
		let data = input.data !== undefined ? input.data : prev?.data;
		if (data !== undefined && data !== null) {
			const encoded = JSON.stringify(data);
			if (Buffer.byteLength(encoded, "utf8") > MAX_CANVAS_PRESENCE_BYTES) {
				throw new Error(`presence payload exceeds ${MAX_CANVAS_PRESENCE_BYTES} byte limit`);
			}
		}
		if (input.data === null) data = undefined;

		const cursor: SurfaceCursor = {
			surface: input.surface,
			targetId,
			actorId: input.actorId,
			name: input.name.slice(0, 64),
			actorKind: input.actorKind,
			color: actorColorFor(input.actorId, input.color),
			...(typeof input.x === "number" && Number.isFinite(input.x) ? { x: input.x } : prev?.x !== undefined && input.visible !== false ? { x: prev.x } : {}),
			...(typeof input.y === "number" && Number.isFinite(input.y) ? { y: input.y } : prev?.y !== undefined && input.visible !== false ? { y: prev.y } : {}),
			visible: input.visible !== false,
			...(input.label !== undefined ? { label: cleanCursorLabel(input.label) } : prev?.label && input.visible !== false ? { label: prev.label } : {}),
			...(data !== undefined ? { data } : {}),
			ts: this.now(),
		};
		if (cursor.visible === false && cursor.data === undefined) {
			map.delete(key);
		} else {
			map.set(key, cursor);
		}
		this.bus.publish("pine/canvas_cursor", { agent, session, cursor }, { persist: false, source: "pine" });
		this.onCursor?.(agent, session, cursor, excludeGrantId);
		return cursor;
	}

	/** List active (non-expired) cursors/presence entries for a room (optionally filtered by surface/targetId). */
	listCursors(agent: string, session: string, opts?: { surface?: CursorSurface; targetId?: string }): SurfaceCursor[] {
		const map = this.cursors.get(roomKey(agent, session));
		if (!map) return [];
		const now = this.now();
		const out: SurfaceCursor[] = [];
		for (const [k, entry] of map) {
			const ttl = entry.data !== undefined ? PRESENCE_TTL_MS : CURSOR_TTL_MS;
			if (now - entry.ts > ttl) {
				map.delete(k);
				continue;
			}
			if (opts?.surface && entry.surface !== opts.surface) continue;
			if (opts?.targetId !== undefined && entry.targetId !== opts.targetId) continue;
			out.push(entry);
		}
		return out;
	}

	/** Ask an open owner canvas frame to execute an async JS snippet and return its JSON result. */
	requestRun(
		agent: string,
		session: string,
		canvasId: string,
		code: string,
		waitMs = 10_000,
	): Promise<{ ok: boolean; value?: unknown; error?: string }> {
		const loaded = this.readDoc(agent, session, canvasId);
		if (!loaded) return Promise.resolve({ ok: false, error: `no such canvas "${canvasId}"` });
		const timeout = Math.max(500, Math.min(30_000, Math.floor(waitMs || 10_000)));
		const runId = crypto.randomUUID();
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				this.pendingRuns.delete(runId);
				resolve({ ok: false, error: "no open canvas frame answered in time" });
			}, timeout);
			this.pendingRuns.set(runId, { runId, agent, session, canvasId: loaded.doc.id, resolve, timer });
			this.bus.publish(
				"pine/canvas_run",
				{ agent, session, canvasId: loaded.doc.id, runId, code },
				{ persist: false, source: `agent:${agent}` },
			);
		});
	}

	/** Settle a pending `canvas.run` call from an open owner frame. */
	resolveRun(runId: string, result: { ok: boolean; value?: unknown; error?: string }): boolean {
		const pending = this.pendingRuns.get(runId);
		if (!pending) return false;
		clearTimeout(pending.timer);
		this.pendingRuns.delete(runId);
		pending.resolve(result);
		return true;
	}

	/** Remove all canvases (SQLite + on-disk folder) for a conversation. */
	dropConversation(agent: string, session: string): void {
		const idx = this.readIndex(agent, session);
		for (const id of idx.ids) this.kv.set(docKey(agent, session, id), null);
		this.kv.set(indexKey(agent, session), null);
		this.cursors.delete(roomKey(agent, session));
		const root = this.resolveDir?.(agent, session);
		if (root && fs.existsSync(root)) {
			try {
				fs.rmSync(root, { recursive: true, force: true });
			} catch {}
		}
	}

	/** Move all canvases (SQLite + on-disk folders, stripping instruction files across agents) on rename/move. */
	moveConversation(fromAgent: string, fromSession: string, toAgent: string, toSession: string): void {
		if (fromAgent === toAgent && fromSession === toSession) return;
		const idx = this.readIndex(fromAgent, fromSession);
		const fromRoot = this.resolveDir?.(fromAgent, fromSession);
		const toRoot = this.resolveDir?.(toAgent, toSession);
		if (!idx.ids.length && !idx.open && (!fromRoot || !fs.existsSync(fromRoot))) return;

		const crossAgent = fromAgent !== toAgent;
		const copyCanvasFolder = (srcDir: string, dstDir: string) => {
			fs.mkdirSync(dstDir, { recursive: true });
			const seen = new Set<string>([srcDir]);
			const walk = (cur: string, relDir: string) => {
				let entries: fs.Dirent[];
				try {
					entries = fs.readdirSync(cur, { withFileTypes: true });
				} catch {
					return;
				}
				for (const e of entries) {
					if (e.name === ".git" || e.name === "node_modules" || e.name === ".DS_Store") continue;
					const full = path.join(cur, e.name);
					let lst: fs.Stats;
					try {
						lst = fs.lstatSync(full);
					} catch {
						continue;
					}
					if (lst.isSymbolicLink()) continue;
					const real = realish(full);
					if (!isInside(srcDir, real)) continue;
					const rel = relDir ? `${relDir}/${e.name}` : e.name;
					if (lst.isDirectory()) {
						if (seen.has(real)) continue;
						seen.add(real);
						walk(full, rel);
					} else if (lst.isFile()) {
						if (crossAgent && INSTRUCTION_NAMES.has(e.name.toLowerCase())) continue;
						if (lst.size > MAX_CANVAS_ASSET_BYTES) continue;
						const bytes = readBoundedFile(real, MAX_CANVAS_ASSET_BYTES);
						writeAtomicRegularFile(dstDir, rel, bytes);
					}
				}
			};
			walk(srcDir, "");
		};

		for (const id of idx.ids) {
			const loaded = this.readDoc(fromAgent, fromSession, id);
			if (loaded) {
				if (fromRoot && toRoot) {
					const srcDir = resolveCanvasDir(fromRoot, id);
					if (srcDir) {
						const dstDir = ensureCanvasDir(toRoot, id);
						copyCanvasFolder(srcDir, dstDir);
					} else {
						this.writeDiskHtml(toRoot, id, loaded.doc.version, loaded.html, loaded.doc.versions.map((v) => v.version));
					}
				}
				this.writeDoc(toAgent, toSession, loaded.doc);
			}
			this.kv.set(docKey(fromAgent, fromSession, id), null);
		}
		if (fromRoot && fs.existsSync(fromRoot)) {
			try {
				fs.rmSync(fromRoot, { recursive: true, force: true });
			} catch {}
		}
		this.writeIndex(toAgent, toSession, idx);
		this.kv.set(indexKey(fromAgent, fromSession), null);
		this.cursors.delete(roomKey(fromAgent, fromSession));
	}
}
