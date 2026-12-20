// Per-agent Design workspaces under `agents/<id>/designs/<slug>/`.
// Each workspace is a folder holding HTML artboards, reference images, shared assets, and a
// `workspace.json` manifest recording frame positions and sizes on the infinite canvas.
// Scope sandboxed frame writes and deletes to one workspace. Only whole-workspace cleanup
// uses the designs folder as its boundary.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { removeAll, sizeOf } from "./cleanup.ts";
import { SHARED_FILES, WORKSPACE_FILES } from "./config.ts";
import {
	blankDesignHtml,
	cleanDesignFile,
	cleanWorkspaceSlug,
	DESIGN_PRESETS,
	type DesignFrameLayout,
	type DesignPreset,
	type DesignScope,
	type DesignWorkspaceInfo,
	type DesignWorkspaceManifest,
	designFrameKind,
	extractArtboardMeta,
	isDesignHtmlFile,
	isDesignImageFile,
	nextFramePosition,
	sanitizeFrameLayout,
	sanitizeWorkspaceManifest,
	slugifyWorkspaceName,
} from "./design.ts";
import { type DesignExportFormat, type DesignExportResult, exportFileName, renderDesignExport } from "./design-export.ts";
import { helperArgv, INSTRUCTION_FILES, isInside, realish } from "./security.ts";
import { expandHome } from "./util.ts";
import { bundleDesignFile, type DesignBundle, exportStandaloneHtml, inFolder, MAX_EDIT, putInto } from "./workspace-view.ts";

const MANIFEST_FILE = "workspace.json";
const MAX_IMPORT_FILE_BYTES = 25 * 1024 * 1024;
const MAX_IMPORT_FOLDER_FILES = 500;
const MAX_IMPORT_FOLDER_BYTES = 100 * 1024 * 1024;
const SKIP_FOLDER_ENTRIES = new Set([".git", "node_modules", ".DS_Store", "Thumbs.db", ".pine"]);
/** Names that are read as instructions if copied between agents (Rule 15). */
const INSTRUCTION_NAMES = new Set([...INSTRUCTION_FILES, ...WORKSPACE_FILES, ...SHARED_FILES, "SKILL.md"].map((n) => n.toLowerCase()));

const ASSET_MIME: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".svg": "image/svg+xml",
	".avif": "image/avif",
	".bmp": "image/bmp",
	".ico": "image/x-icon",
	".pdf": "application/pdf",
};

/** Check size and read on the same descriptor. Only metadata reads may return a prefix. */
function readBoundedFile(filePath: string, maxBytes: number, mode: "full" | "prefix" = "full"): Buffer {
	const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
	try {
		const st = fs.fstatSync(fd);
		if (!st.isFile()) throw new Error("not a regular file");
		if (mode === "full" && st.size > maxBytes) throw new Error(`file exceeds maximum size (${maxBytes} bytes)`);
		const buf = Buffer.allocUnsafe(Math.min(st.size, maxBytes));
		let got = 0;
		while (got < buf.length) {
			const n = fs.readSync(fd, buf, got, buf.length - got, got);
			if (n === 0) break;
			got += n;
		}
		if (mode === "full" && got !== st.size) throw new Error(`file changed while reading ${path.basename(filePath)}`);
		return buf.subarray(0, got);
	} finally {
		fs.closeSync(fd);
	}
}

/** Keep the entry itself, not its link target. Both its name and its resolved parent must be in this workspace. */
export function designEntryPath(dir: string, target: string, realParent: string): string {
	if (!isInside(dir, target) || !isInside(dir, realParent)) throw new Error("file lies outside the design workspace");
	const entry = path.join(realParent, path.basename(target));
	if (entry === dir || !isInside(dir, entry)) throw new Error("invalid design file path");
	return entry;
}

function resolveFrameEntry(dir: string, file: string): string {
	const target = path.join(dir, file);
	return designEntryPath(dir, target, realish(path.dirname(target)));
}

/** Never use recursive deletion for a frame, even if a folder takes its place during a rename. */
async function removeFrameEntry(dir: string, entry: string): Promise<void> {
	if (!helperArgv([dir])) return fs.rmSync(entry, { force: true });
	const done = await inFolder(dir, 'rm -f -- "$1"', [entry]);
	if (done.code !== 0) throw new Error(done.err.trim().split("\n")[0] || `could not remove ${path.basename(entry)}`);
}

/** The sandbox gets just this workspace, never its siblings. */
async function safeWriteFile(dir: string, file: string, bytes: Buffer): Promise<void> {
	const safeTarget = resolveFrameEntry(dir, file);
	// The helper's mv would move the temporary file *into* a directory instead of replacing it.
	if (fs.statSync(safeTarget, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`"${file}" is a folder`);
	if (helperArgv([dir])) {
		const done = await putInto(dir, safeTarget, bytes);
		if (done.code !== 0) throw new Error(done.err.trim().split("\n")[0] || `could not write ${path.basename(safeTarget)}`);
		return;
	}
	// No OS sandbox (e.g. Windows): check each parent and write atomically with O_EXCL ("wx").
	const parent = path.dirname(safeTarget);
	if (!fs.existsSync(parent)) {
		const relParts = path.relative(dir, parent).split(path.sep).filter(Boolean);
		let cur = dir;
		for (const part of relParts) {
			cur = path.join(cur, part);
			if (fs.existsSync(cur)) {
				const r = realish(cur);
				if (!isInside(dir, r)) throw new Error("symlink leads outside the design workspace");
			} else {
				fs.mkdirSync(cur, { mode: 0o755 });
			}
		}
	}
	const tmp = `${safeTarget}.pine-${crypto.randomBytes(9).toString("hex")}`;
	const fd = fs.openSync(tmp, "wx", 0o644);
	try {
		try {
			fs.writeFileSync(fd, bytes);
		} finally {
			fs.closeSync(fd);
		}
		fs.renameSync(tmp, safeTarget);
	} catch (e) {
		fs.rmSync(tmp, { force: true });
		throw e;
	}
}

/** Resolves a workspace directory strictly inside `designsRoot`, verifying it exists and is a real directory. */
export function resolveWorkspaceDir(designsRoot: string, slug: string): string | undefined {
	const clean = cleanWorkspaceSlug(slug);
	if (!clean || !fs.existsSync(designsRoot)) return undefined;
	const base = realish(designsRoot);
	const candidate = path.join(base, clean);
	try {
		const lstat = fs.lstatSync(candidate);
		if (!lstat.isDirectory()) return undefined;
	} catch {
		return undefined;
	}
	const real = realish(candidate);
	return isInside(base, real) && real !== base ? real : undefined;
}

/** Reads intrinsic pixel dimensions from PNG, GIF, JPEG, WebP, or SVG bytes without external deps. */
export function readImageDimensions(bytes: Buffer, ext: string): { width: number; height: number } | undefined {
	const lower = ext.toLowerCase();
	if (lower === ".png" && bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
		const width = bytes.readUInt32BE(16);
		const height = bytes.readUInt32BE(20);
		if (width > 0 && height > 0) return { width, height };
	}
	if (lower === ".gif" && bytes.length >= 10 && bytes.subarray(0, 3).toString("ascii") === "GIF") {
		const width = bytes.readUInt16LE(6);
		const height = bytes.readUInt16LE(8);
		if (width > 0 && height > 0) return { width, height };
	}
	if ((lower === ".jpg" || lower === ".jpeg") && bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
		let off = 2;
		while (off + 9 < bytes.length) {
			if (bytes[off] !== 0xff) {
				off++;
				continue;
			}
			const marker = bytes[off + 1];
			if (marker === 0xd9 || marker === 0xda) break;
			const len = bytes.readUInt16BE(off + 2);
			if (len < 2) break;
			if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
				const height = bytes.readUInt16BE(off + 5);
				const width = bytes.readUInt16BE(off + 7);
				if (width > 0 && height > 0) return { width, height };
			}
			off += 2 + len;
		}
	}
	if (lower === ".webp" && bytes.length >= 30 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") {
		const chunk = bytes.subarray(12, 16).toString("ascii");
		if (chunk === "VP8X" && bytes.length >= 30) {
			const width = 1 + bytes.readUIntLE(24, 3);
			const height = 1 + bytes.readUIntLE(27, 3);
			if (width > 0 && height > 0) return { width, height };
		} else if (chunk === "VP8 " && bytes.length >= 30) {
			const width = bytes.readUInt16LE(26) & 0x3fff;
			const height = bytes.readUInt16LE(28) & 0x3fff;
			if (width > 0 && height > 0) return { width, height };
		} else if (chunk === "VP8L" && bytes.length >= 25) {
			const b0 = bytes[21];
			const b1 = bytes[22];
			const b2 = bytes[23];
			const b3 = bytes[24];
			const width = 1 + (((b1 & 0x3f) << 8) | b0);
			const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
			if (width > 0 && height > 0) return { width, height };
		}
	}
	if (lower === ".svg") {
		const head = bytes.subarray(0, Math.min(bytes.length, 4096)).toString("utf8");
		const vb = /viewBox\s*=\s*["']\s*[\d.-]+\s+[\d.-]+\s+([\d.]+)\s+([\d.]+)\s*["']/i.exec(head);
		if (vb) {
			const width = Math.round(Number(vb[1]));
			const height = Math.round(Number(vb[2]));
			if (width > 0 && height > 0) return { width, height };
		}
		const w = /\bwidth\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(head);
		const h = /\bheight\s*=\s*["']([\d.]+)(?:px)?["']/i.exec(head);
		if (w && h) {
			const width = Math.round(Number(w[1]));
			const height = Math.round(Number(h[1]));
			if (width > 0 && height > 0) return { width, height };
		}
	}
	return undefined;
}

/** Scales natural image dimensions down to a comfortable canvas frame size while preserving aspect ratio. */
function canvasImageSize(natural?: { width: number; height: number }): { width: number; height: number } {
	if (!natural || natural.width <= 0 || natural.height <= 0) return { width: 560, height: 420 };
	const maxSide = 760;
	const scale = Math.min(1, maxSide / Math.max(natural.width, natural.height));
	return {
		width: Math.max(120, Math.round(natural.width * scale)),
		height: Math.max(120, Math.round(natural.height * scale)),
	};
}

function defaultFrameDimensions(file: string, source: string | Buffer, preset?: DesignPreset): { width: number; height: number; label?: string; preset?: DesignPreset } {
	const head = () => typeof source === "string" ? readBoundedFile(source, 64 * 1024, "prefix") : source.subarray(0, 64 * 1024);
	if (isDesignHtmlFile(file)) {
		const info = preset ? DESIGN_PRESETS.find((p) => p.id === preset) : undefined;
		try {
			const meta = extractArtboardMeta(head().toString("utf8"));
			if (meta.width && meta.height) {
				const matched = DESIGN_PRESETS.find((p) => p.width === meta.width && p.height === meta.height)?.id;
				return { width: meta.width, height: meta.height, label: meta.label, preset: matched ?? preset };
			}
			return { width: info?.width ?? 1280, height: info?.height ?? 900, label: meta.label, preset: info?.width ? preset : undefined };
		} catch {
			return { width: info?.width ?? 1280, height: info?.height ?? 900, preset };
		}
	}
	try {
		return canvasImageSize(readImageDimensions(head(), path.extname(file)));
	} catch {
		return canvasImageSize();
	}
}

function humanizeSlug(slug: string): string {
	return slug
		.replace(/[-_]+/g, " ")
		.replace(/\b\w/g, (c) => c.toUpperCase())
		.trim() || slug;
}

/** Reads a workspace manifest and reconciles it with top-level HTML & image files on disk. */
export function readDesignWorkspace(designsRoot: string, slug: string): DesignWorkspaceInfo | undefined {
	const clean = cleanWorkspaceSlug(slug);
	if (!clean) return undefined;
	const dir = resolveWorkspaceDir(designsRoot, clean);
	if (!dir) return undefined;

	let rawManifest: unknown;
	const manifestPath = path.join(dir, MANIFEST_FILE);
	try {
		if (fs.lstatSync(manifestPath).isFile()) {
			rawManifest = JSON.parse(readBoundedFile(manifestPath, MAX_EDIT).toString("utf8"));
		}
	} catch {
		// No manifest yet or unreadable — build from files on disk.
	}

	const manifest = sanitizeWorkspaceManifest(rawManifest, humanizeSlug(clean));
	const kept: DesignFrameLayout[] = [];
	const frameMtimes: Record<string, number> = {};
	const seen = new Set<string>();
	let newestMtime = manifest.updatedAt;

	// Keep existing manifest frames whose files still exist inside the workspace.
	for (const frame of manifest.frames) {
		const full = path.join(dir, frame.file);
		let real: string;
		let mtime = 0;
		try {
			const st = fs.statSync(full);
			if (!st.isFile()) continue;
			real = realish(full);
			if (!isInside(dir, real)) continue;
			mtime = Math.round(st.mtimeMs);
			if (mtime > newestMtime) newestMtime = mtime;
		} catch {
			continue;
		}
		seen.add(frame.file);
		frameMtimes[frame.file] = mtime;
		if (frame.kind === "html" && !frame.label) {
			const { label } = defaultFrameDimensions(frame.file, real);
			if (label) frame.label = label;
		}
		kept.push(frame);
	}

	// Auto-discover any new top-level HTML files added directly (e.g. by the agent via write).
	// Folder-imported workspaces (`indexed: true`) keep `index.html` as their entry unless frames are
	// explicitly added, and bare images are only shown as frames when explicitly added (so flyer/page
	// `<img src="...">` assets in the same folder don't duplicate onto the canvas).
	if (!manifest.indexed) {
		let entries: fs.Dirent[] = [];
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			entries = [];
		}
		entries.sort((a, b) => {
			if (a.name === "index.html") return -1;
			if (b.name === "index.html") return 1;
			return a.name.localeCompare(b.name);
		});
		let next = nextFramePosition(kept);
		for (const entry of entries) {
			if (entry.name.startsWith(".") || entry.name === MANIFEST_FILE || seen.has(entry.name)) continue;
			const full = path.join(dir, entry.name);
			let st: fs.Stats;
			let real: string;
			try {
				st = fs.statSync(full);
				real = realish(full);
			} catch {
				continue;
			}
			if (!isInside(dir, real)) continue;
			if (st.mtimeMs > newestMtime) newestMtime = Math.round(st.mtimeMs);
			if (!st.isFile() || !isDesignHtmlFile(entry.name)) continue;
			frameMtimes[entry.name] = Math.round(st.mtimeMs);
			const dims = defaultFrameDimensions(entry.name, real);
			kept.push({
				file: entry.name,
				kind: "html",
				...(dims.label ? { label: dims.label } : {}),
				...next,
				width: dims.width,
				height: dims.height,
				...(dims.preset ? { preset: dims.preset } : {}),
			});
			// Each new frame is the rightmost one. Don't scan the whole row again.
			next = nextFramePosition([kept[kept.length - 1]]);
		}
	}

	return {
		slug: clean,
		name: manifest.name,
		createdAt: manifest.createdAt,
		updatedAt: newestMtime,
		...(manifest.indexed ? { indexed: true } : {}),
		frames: kept,
		frameMtimes,
	};
}

/** Lists all design workspaces under a designs root folder, newest first. */
export function listDesignWorkspaces(designsRoot: string, scope?: DesignScope): DesignWorkspaceInfo[] {
	if (!fs.existsSync(designsRoot)) return [];
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(designsRoot, { withFileTypes: true });
	} catch {
		return [];
	}
	const out: DesignWorkspaceInfo[] = [];
	for (const e of entries) {
		if (e.name.startsWith(".")) continue;
		if (!e.isDirectory()) continue;
		const info = readDesignWorkspace(designsRoot, e.name);
		if (info) out.push(scope ? { ...info, scope } : info);
	}
	return out.sort((a, b) => b.updatedAt - a.updatedAt || a.slug.localeCompare(b.slug));
}

function uniqueSlug(designsRoot: string, wanted: string): string {
	const base = slugifyWorkspaceName(wanted);
	if (!fs.existsSync(path.join(designsRoot, base))) return base;
	for (let i = 2; i < 1000; i++) {
		const cand = `${base}-${i}`;
		if (!fs.existsSync(path.join(designsRoot, cand))) return cand;
	}
	return `${base}-${Date.now().toString(36)}`;
}

function uniqueFileName(wsDir: string, wanted: string): string {
	const clean = path.basename(wanted).replace(/[/\\:\0]/g, "-").trim() || "frame.html";
	if (!fs.existsSync(path.join(wsDir, clean))) return clean;
	const ext = path.extname(clean);
	const stem = clean.slice(0, clean.length - ext.length) || "frame";
	for (let i = 2; i < 1000; i++) {
		const cand = `${stem}-${i}${ext}`;
		if (!fs.existsSync(path.join(wsDir, cand))) return cand;
	}
	return `${stem}-${Date.now().toString(36)}${ext}`;
}

async function writeManifest(designsRoot: string, slug: string, manifest: DesignWorkspaceManifest): Promise<DesignWorkspaceInfo> {
	const dir = resolveWorkspaceDir(designsRoot, slug);
	if (!dir) throw new Error(`design workspace "${slug}" not found`);
	const clean = sanitizeWorkspaceManifest({ ...manifest, updatedAt: Date.now() }, humanizeSlug(slug));
	await safeWriteFile(dir, MANIFEST_FILE, Buffer.from(`${JSON.stringify(clean, null, 2)}\n`, "utf8"));
	return readDesignWorkspace(designsRoot, slug) ?? { slug, ...clean };
}

/** Creates a new design workspace folder under `designsRoot`, optionally with a starter blank HTML frame. */
export async function createDesignWorkspace(
	designsRoot: string,
	opts: { name?: string; slug?: string; preset?: DesignPreset; blank?: boolean } = {},
): Promise<DesignWorkspaceInfo> {
	fs.mkdirSync(designsRoot, { recursive: true });
	const preset: DesignPreset = opts.preset && opts.preset !== "auto" ? opts.preset : "flyer-a4";
	const defaultName =
		preset === "flyer-a4" || preset === "flyer-letter"
			? "Untitled Flyer"
			: preset === "slide"
				? "Untitled Slide"
				: preset === "square" || preset === "story"
					? "Untitled Post"
					: "Untitled Design";
	const name = (opts.name ?? "").trim().slice(0, 120) || defaultName;
	const cleanSlug = opts.slug ? cleanWorkspaceSlug(opts.slug) : undefined;
	const slug = cleanSlug && !fs.existsSync(path.join(designsRoot, cleanSlug))
		? cleanSlug
		: uniqueSlug(designsRoot, opts.slug || name);
	const dir = path.join(realish(designsRoot), slug);
	fs.mkdirSync(dir);

	const frames: DesignFrameLayout[] = [];
	if (opts.blank !== false) {
		const html = blankDesignHtml(name, preset);
		await safeWriteFile(dir, "index.html", Buffer.from(html, "utf8"));
		const info = DESIGN_PRESETS.find((p) => p.id === preset);
		frames.push({
			file: "index.html",
			kind: "html",
			label: name,
			x: 0,
			y: 0,
			width: info?.width ?? 1280,
			height: info?.height ?? 900,
			preset,
		});
	}
	const now = Date.now();
	return writeManifest(designsRoot, slug, { name, createdAt: now, updatedAt: now, frames });
}

/** Ensures a workspace folder exists for an agent tool call; opens existing or creates a fresh empty workspace. */
export async function ensureDesignWorkspace(designsRoot: string, rawName: string): Promise<DesignWorkspaceInfo> {
	const existingSlug = cleanWorkspaceSlug(rawName);
	if (existingSlug) {
		const found = readDesignWorkspace(designsRoot, existingSlug);
		if (found) return found;
	}
	const slug = slugifyWorkspaceName(rawName);
	const bySlug = slug !== existingSlug ? readDesignWorkspace(designsRoot, slug) : undefined;
	if (bySlug) return bySlug;
	return createDesignWorkspace(designsRoot, { name: rawName.trim() || humanizeSlug(slug), slug, blank: false });
}

/** Ensures named HTML or image files inside a workspace are registered as positioned frames in `workspace.json`. */
export async function syncWorkspaceFrames(
	designsRoot: string,
	slug: string,
	files: string[],
	preset?: DesignPreset,
): Promise<DesignWorkspaceInfo> {
	const cur = readDesignWorkspace(designsRoot, slug);
	if (!cur) throw new Error(`design workspace "${slug}" not found`);
	const dir = resolveWorkspaceDir(designsRoot, cur.slug)!;
	const frames = [...cur.frames];
	const byFile = new Map(frames.map((f) => [f.file, f]));
	let next: { x: number; y: number } | undefined;
	let changed = false;
	for (const raw of files) {
		const clean = cleanDesignFile(raw);
		if (!clean) continue;
		const kind = designFrameKind(clean);
		if (!kind) continue;
		const existing = byFile.get(clean);
		if (existing) {
			if (preset && preset !== "auto" && kind === "html") {
				const info = DESIGN_PRESETS.find((p) => p.id === preset);
				if (info?.width && info?.height && (existing.width !== info.width || existing.height !== info.height)) {
					existing.width = info.width;
					existing.height = info.height;
					existing.preset = preset;
					next = undefined;
					changed = true;
				}
			}
			continue;
		}
		const full = realish(path.join(dir, clean));
		if (!isInside(dir, full)) continue;
		try {
			if (!fs.statSync(full).isFile()) continue;
		} catch {
			continue;
		}
		const dims = defaultFrameDimensions(clean, full, preset);
		const frame: DesignFrameLayout = {
			file: clean,
			kind,
			...(dims.label ? { label: dims.label } : {}),
			...(next ?? nextFramePosition(frames)),
			width: dims.width,
			height: dims.height,
			...(dims.preset ? { preset: dims.preset } : {}),
		};
		frames.push(frame);
		byFile.set(clean, frame);
		next = nextFramePosition([frame]);
		changed = true;
	}
	if (!changed) return cur;
	return writeManifest(designsRoot, cur.slug, {
		name: cur.name,
		createdAt: cur.createdAt,
		updatedAt: Date.now(),
		...(cur.indexed ? { indexed: true } : {}),
		frames,
	});
}

/** Renames a workspace's display title inside `workspace.json`. */
export async function renameDesignWorkspace(designsRoot: string, slug: string, name: string): Promise<DesignWorkspaceInfo> {
	const cur = readDesignWorkspace(designsRoot, slug);
	if (!cur) throw new Error(`design workspace "${slug}" not found`);
	const trimmed = name.trim().slice(0, 120);
	if (!trimmed) throw new Error("workspace name cannot be empty");
	return writeManifest(designsRoot, cur.slug, { name: trimmed, createdAt: cur.createdAt, updatedAt: Date.now(), ...(cur.indexed ? { indexed: true } : {}), frames: cur.frames });
}

/** Permanently removes a design workspace folder under `designsRoot`. */
export async function deleteDesignWorkspace(designsRoot: string, slug: string): Promise<void> {
	const dir = resolveWorkspaceDir(designsRoot, slug);
	if (!dir) return;
	await removeAll(designsRoot, [dir]);
}

/** Persists updated frame coordinates, sizes, labels, or presets for a workspace. */
export async function updateWorkspaceLayout(designsRoot: string, slug: string, rawFrames: unknown): Promise<DesignWorkspaceInfo> {
	const cur = readDesignWorkspace(designsRoot, slug);
	if (!cur) throw new Error(`design workspace "${slug}" not found`);
	if (!Array.isArray(rawFrames)) throw new Error("frames array required");
	const byFile = new Map(cur.frames.map((f) => [f.file, f]));
	const next: DesignFrameLayout[] = [];
	const seen = new Set<string>();
	for (const raw of rawFrames) {
		const clean = sanitizeFrameLayout(raw);
		if (!clean || seen.has(clean.file)) continue;
		const existing = byFile.get(clean.file);
		if (!existing) continue;
		seen.add(clean.file);
		next.push({ ...existing, x: clean.x, y: clean.y, width: clean.width, height: clean.height, ...(clean.label ? { label: clean.label } : {}), ...(clean.preset ? { preset: clean.preset } : {}) });
	}
	for (const f of cur.frames) {
		if (!seen.has(f.file)) next.push(f);
	}
	return writeManifest(designsRoot, cur.slug, { name: cur.name, createdAt: cur.createdAt, updatedAt: Date.now(), ...(cur.indexed ? { indexed: true } : {}), frames: next });
}

/** Adds a new blank HTML frame inside an existing workspace, placed beside existing frames. */
export async function createDesignFrame(
	designsRoot: string,
	slug: string,
	opts: { title?: string; preset?: DesignPreset; file?: string } = {},
): Promise<{ workspace: DesignWorkspaceInfo; frame: DesignFrameLayout }> {
	const cur = readDesignWorkspace(designsRoot, slug);
	if (!cur) throw new Error(`design workspace "${slug}" not found`);
	const dir = resolveWorkspaceDir(designsRoot, cur.slug)!;
	const preset: DesignPreset = opts.preset && opts.preset !== "auto" ? opts.preset : "flyer-a4";
	const baseName =
		preset === "flyer-a4" || preset === "flyer-letter"
			? "flyer"
			: preset === "slide"
				? "slide"
				: preset === "square" || preset === "story"
					? "post"
					: "frame";
	const title =
		(opts.title ?? "").trim().slice(0, 120) ||
		(preset === "flyer-a4" || preset === "flyer-letter"
			? "Untitled Flyer"
			: preset === "slide"
				? "Untitled Slide"
				: preset === "square" || preset === "story"
					? "Untitled Post"
					: "Untitled Frame");
	const wanted = opts.file ? cleanDesignFile(opts.file) : undefined;
	const file = wanted && !wanted.includes("/") && isDesignHtmlFile(wanted) && !fs.existsSync(path.join(dir, wanted))
		? wanted
		: uniqueFileName(dir, `${baseName}.html`);
	const html = blankDesignHtml(title, preset);
	await safeWriteFile(dir, file, Buffer.from(html, "utf8"));
	const pos = nextFramePosition(cur.frames, 80);
	const info = DESIGN_PRESETS.find((p) => p.id === preset);
	const frame: DesignFrameLayout = {
		file,
		kind: "html",
		label: title,
		x: pos.x,
		y: pos.y,
		width: info?.width ?? 1280,
		height: info?.height ?? 900,
		preset,
	};
	const workspace = await writeManifest(designsRoot, cur.slug, {
		name: cur.name,
		createdAt: cur.createdAt,
		updatedAt: Date.now(),
		...(cur.indexed ? { indexed: true } : {}),
		frames: [...cur.frames, frame],
	});
	return { workspace, frame };
}

/** Writes edited HTML text back to a frame file inside a workspace. */
export async function writeDesignFrame(designsRoot: string, slug: string, file: string, text: string): Promise<{ size: number }> {
	const dir = resolveWorkspaceDir(designsRoot, slug);
	if (!dir) throw new Error(`design workspace "${slug}" not found`);
	const clean = cleanDesignFile(file);
	if (!clean) throw new Error(`invalid design frame path: ${file}`);
	const bytes = Buffer.from(text, "utf8");
	if (bytes.length > MAX_EDIT) throw new Error(`file is too large to edit (${bytes.length} bytes, max ${MAX_EDIT})`);
	await safeWriteFile(dir, clean, bytes);
	return { size: bytes.length };
}

/** Duplicates a frame (HTML or image) right next to the source frame inside the same workspace. */
export async function duplicateDesignFrame(
	designsRoot: string,
	slug: string,
	file: string,
): Promise<{ workspace: DesignWorkspaceInfo; frame: DesignFrameLayout }> {
	const cur = readDesignWorkspace(designsRoot, slug);
	if (!cur) throw new Error(`design workspace "${slug}" not found`);
	const dir = resolveWorkspaceDir(designsRoot, cur.slug)!;
	const clean = cleanDesignFile(file);
	if (!clean) throw new Error(`invalid frame path: ${file}`);
	const src = path.join(dir, clean);
	const realSrc = realish(src);
	if (!isInside(dir, realSrc) || !fs.existsSync(realSrc)) throw new Error(`frame "${clean}" not found`);
	const bytes = readBoundedFile(realSrc, MAX_IMPORT_FILE_BYTES);
	const relDir = path.posix.dirname(clean);
	const targetDir = relDir === "." ? dir : path.join(dir, relDir);
	const copyName = uniqueFileName(targetDir, path.posix.basename(clean));
	const copyRel = relDir === "." ? copyName : `${relDir}/${copyName}`;
	await safeWriteFile(dir, copyRel, bytes);
	const existing = cur.frames.find((f) => f.file === clean);
	const pos = existing ? { x: Math.round(existing.x + existing.width + 80), y: existing.y } : nextFramePosition(cur.frames, 80);
	const dims = existing ? { width: existing.width, height: existing.height, preset: existing.preset } : defaultFrameDimensions(copyRel, bytes);
	const frame: DesignFrameLayout = {
		file: copyRel,
		kind: existing?.kind ?? designFrameKind(copyRel) ?? "html",
		label: existing?.label ? `${existing.label} Copy` : undefined,
		x: pos.x,
		y: pos.y,
		width: dims.width,
		height: dims.height,
		...(dims.preset ? { preset: dims.preset } : {}),
	};
	const workspace = await writeManifest(designsRoot, cur.slug, {
		name: cur.name,
		createdAt: cur.createdAt,
		updatedAt: Date.now(),
		...(cur.indexed ? { indexed: true } : {}),
		frames: [...cur.frames, frame],
	});
	return { workspace, frame };
}

/** Renames a frame file within a workspace and updates `workspace.json`. */
export async function renameDesignFrame(
	designsRoot: string,
	slug: string,
	file: string,
	to: string,
): Promise<{ workspace: DesignWorkspaceInfo; file: string }> {
	const cur = readDesignWorkspace(designsRoot, slug);
	if (!cur) throw new Error(`design workspace "${slug}" not found`);
	const dir = resolveWorkspaceDir(designsRoot, cur.slug)!;
	const fromClean = cleanDesignFile(file);
	const toClean = cleanDesignFile(to);
	if (!fromClean || !toClean) throw new Error("invalid frame file name");
	if (fromClean === toClean) return { workspace: cur, file: toClean };
	const fromEntry = resolveFrameEntry(dir, fromClean);
	const fromReal = realish(fromEntry);
	const toFull = path.join(dir, toClean);
	if (!isInside(dir, fromReal) || !fs.existsSync(fromReal)) throw new Error(`frame "${fromClean}" not found`);
	if (fs.existsSync(toFull)) throw new Error(`"${toClean}" already exists in this workspace`);
	const bytes = readBoundedFile(fromReal, MAX_IMPORT_FILE_BYTES);
	await safeWriteFile(dir, toClean, bytes);
	await removeFrameEntry(dir, fromEntry);
	const frames = cur.frames.map((f) => (f.file === fromClean ? { ...f, file: toClean } : f));
	const workspace = await writeManifest(designsRoot, cur.slug, {
		name: cur.name,
		createdAt: cur.createdAt,
		updatedAt: Date.now(),
		...(cur.indexed ? { indexed: true } : {}),
		frames,
	});
	return { workspace, file: toClean };
}

/** Deletes a frame file from a workspace and removes it from `workspace.json`. */
export async function deleteDesignFrame(designsRoot: string, slug: string, file: string): Promise<DesignWorkspaceInfo> {
	const cur = readDesignWorkspace(designsRoot, slug);
	if (!cur) throw new Error(`design workspace "${slug}" not found`);
	const dir = resolveWorkspaceDir(designsRoot, cur.slug)!;
	const clean = cleanDesignFile(file);
	if (!clean) throw new Error(`invalid frame path: ${file}`);
	const entry = resolveFrameEntry(dir, clean);
	await removeFrameEntry(dir, entry);
	const frames = cur.frames.filter((f) => f.file !== clean);
	return writeManifest(designsRoot, cur.slug, {
		name: cur.name,
		createdAt: cur.createdAt,
		updatedAt: Date.now(),
		...(cur.indexed ? { indexed: true } : {}),
		frames,
	});
}

/**
 * Copies a single HTML or image file into `designsRoot`. If `workspace` is given and exists,
 * adds it as a frame in that workspace; otherwise creates a new workspace named after the file.
 */
export async function importDesignFile(
	designsRoot: string,
	opts: { workspace?: string; name: string; bytes: Buffer; width?: number; height?: number },
): Promise<{ workspace: DesignWorkspaceInfo; frame: DesignFrameLayout }> {
	const rawName = path.basename(opts.name).replace(/[/\\:\0]/g, "-").trim();
	const kind = designFrameKind(rawName);
	if (!kind) {
		throw new Error(`Cannot load "${rawName}": only HTML files (.html) and images (PNG, JPG, WebP, GIF, SVG, AVIF) are supported.`);
	}
	if (opts.bytes.length > MAX_IMPORT_FILE_BYTES) {
		throw new Error(`"${rawName}" is too large (${Math.round(opts.bytes.length / 1024 / 1024)} MB; max 25 MB).`);
	}
	fs.mkdirSync(designsRoot, { recursive: true });

	let cur = opts.workspace ? readDesignWorkspace(designsRoot, opts.workspace) : undefined;
	if (!cur) {
		const stem = rawName.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim() || "Imported Design";
		cur = await createDesignWorkspace(designsRoot, { name: stem, blank: false });
	}
	const dir = resolveWorkspaceDir(designsRoot, cur.slug)!;
	const file = uniqueFileName(dir, rawName);
	await safeWriteFile(dir, file, opts.bytes);

	const pos = nextFramePosition(cur.frames, 80);
	let dims: { width: number; height: number; label?: string; preset?: DesignPreset };
	if (kind === "image") {
		const nat = opts.width && opts.height ? { width: opts.width, height: opts.height } : readImageDimensions(opts.bytes, path.extname(file));
		dims = canvasImageSize(nat);
	} else {
		dims = defaultFrameDimensions(file, opts.bytes);
	}
	const frame: DesignFrameLayout = {
		file,
		kind,
		...(dims.label ? { label: dims.label } : {}),
		x: pos.x,
		y: pos.y,
		width: dims.width,
		height: dims.height,
		...(dims.preset ? { preset: dims.preset } : {}),
	};
	const workspace = await writeManifest(designsRoot, cur.slug, {
		name: cur.name,
		createdAt: cur.createdAt,
		updatedAt: Date.now(),
		...(cur.indexed ? { indexed: true } : {}),
		frames: [...cur.frames, frame],
	});
	return { workspace, frame };
}

/**
 * Copies an owner-chosen folder from disk into `designsRoot` as a new design workspace.
 * The folder MUST contain an `index.html` file at its root — otherwise it refuses with a clear error
 * and copies nothing.
 */
export async function importDesignFolder(
	designsRoot: string,
	sourceDir: string,
	customName?: string,
): Promise<DesignWorkspaceInfo> {
	if (!sourceDir || typeof sourceDir !== "string" || sourceDir.includes("\0")) {
		throw new Error("A folder path is required.");
	}
	const srcReal = realish(sourceDir);
	let srcStat: fs.Stats;
	try {
		srcStat = fs.statSync(srcReal);
	} catch {
		throw new Error(`Folder not found: ${sourceDir}`);
	}
	if (!srcStat.isDirectory()) {
		throw new Error(`"${path.basename(srcReal)}" is not a folder.`);
	}

	const folderName = path.basename(srcReal) || "Design";
	const indexCandidate = path.join(srcReal, "index.html");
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
		throw new Error(`Cannot load "${folderName}": the folder must contain an index.html file at its root.`);
	}

	// Collect files first so we validate caps before touching `designsRoot`.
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
				if (files.length >= MAX_IMPORT_FOLDER_FILES) {
					throw new Error(`Cannot load "${folderName}": folder has more than ${MAX_IMPORT_FOLDER_FILES} files.`);
				}
				totalBytes += st.size;
				if (totalBytes > MAX_IMPORT_FOLDER_BYTES) {
					throw new Error(`Cannot load "${folderName}": folder exceeds the 100 MB import limit.`);
				}
				files.push({ rel, full: real, size: st.size });
			}
		}
	};
	walk(srcReal, "");

	fs.mkdirSync(designsRoot, { recursive: true });
	const displayName = (customName ?? "").trim().slice(0, 120) || folderName;
	const slug = uniqueSlug(designsRoot, displayName);
	const destDir = path.join(realish(designsRoot), slug);
	fs.mkdirSync(destDir);

	try {
		for (const f of files) {
			if (f.rel === MANIFEST_FILE) continue;
			const bytes = readBoundedFile(f.full, f.size);
			await safeWriteFile(destDir, f.rel, bytes);
		}
		const dims = defaultFrameDimensions("index.html", path.join(destDir, "index.html"));
		const now = Date.now();
		const frame: DesignFrameLayout = {
			file: "index.html",
			kind: "html",
			label: dims.label ?? displayName,
			x: 0,
			y: 0,
			width: dims.width,
			height: dims.height,
			...(dims.preset ? { preset: dims.preset } : {}),
		};
		return await writeManifest(designsRoot, slug, {
			name: displayName,
			createdAt: now,
			updatedAt: now,
			indexed: true,
			frames: [frame],
		});
	} catch (e) {
		await removeAll(designsRoot, [destDir]).catch(() => undefined);
		throw e;
	}
}

/** Bundles an HTML frame and its relative assets inside a workspace. */
export function bundleWorkspaceFrame(designsRoot: string, slug: string, file: string): DesignBundle | undefined {
	const dir = resolveWorkspaceDir(designsRoot, slug);
	if (!dir) return undefined;
	return bundleDesignFile(dir, file);
}

/** Exports an HTML frame inside a workspace as standalone single-file HTML. */
export function exportWorkspaceFrame(designsRoot: string, slug: string, file: string): { name: string; html: string } | undefined {
	const dir = resolveWorkspaceDir(designsRoot, slug);
	if (!dir) return undefined;
	return exportStandaloneHtml(dir, file);
}

/** Renders an HTML frame inside a workspace to PDF or PNG bytes using its canvas/artboard dimensions. */
export async function exportWorkspaceFrameFile(
	designsRoot: string,
	slug: string,
	file: string,
	format: DesignExportFormat,
	opts: { width?: number; height?: number; scale?: number; tmpDir?: string; signal?: AbortSignal } = {},
): Promise<DesignExportResult | undefined> {
	const clean = cleanDesignFile(file);
	if (!clean || !isDesignHtmlFile(clean)) return undefined;
	return renderDesignExport({
		signal: opts.signal,
		prepare() {
			const exported = exportWorkspaceFrame(designsRoot, slug, clean);
			if (!exported) return undefined;
			let width = opts.width && Number.isFinite(opts.width) && opts.width > 0 ? opts.width : undefined;
			let height = opts.height && Number.isFinite(opts.height) && opts.height > 0 ? opts.height : undefined;
			if (!width || !height) {
				const ws = readDesignWorkspace(designsRoot, slug);
				const dims = ws?.frames.find((f) => f.file === clean) ?? extractArtboardMeta(exported.html.slice(0, 64 * 1024));
				width ??= dims.width ?? 1280;
				height ??= dims.height ?? 900;
			}
			return { html: exported.html, fileName: exported.name, format, width, height, scale: opts.scale, tmpDir: opts.tmpDir };
		},
	});
}

/** Writes an exported PDF or PNG safely into `<workspace>/exports/<name>` via sandboxed file helpers. */
export async function saveWorkspaceExport(
	designsRoot: string,
	slug: string,
	file: string,
	format: DesignExportFormat,
	bytes: Buffer,
): Promise<{ path: string; relativePath: string; name: string }> {
	const dir = resolveWorkspaceDir(designsRoot, slug);
	if (!dir) throw new Error("no such design workspace");
	const name = exportFileName(file, format);
	const relativePath = `exports/${name}`;
	await safeWriteFile(dir, relativePath, bytes);
	return { path: path.join(dir, relativePath), relativePath, name };
}

/** Resolves a path strictly inside `designsRoot/<workspace>/<rel>`, ignoring `workspace.json` and hidden files. */
export function resolveDesignFileTarget(
	designsRoot: string,
	rawPath: string,
	baseDir?: string,
): { workspace: string; rel: string; exists: boolean } | undefined {
	if (typeof rawPath !== "string" || !rawPath.trim() || rawPath.includes("\0")) return undefined;
	const base = realish(designsRoot);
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
	const workspace = cleanWorkspaceSlug(relFromRoot.slice(0, slash));
	const rel = cleanDesignFile(relFromRoot.slice(slash + 1));
	if (!workspace || !rel || rel === MANIFEST_FILE) return undefined;
	if (rel.split("/").some((part) => part.startsWith("."))) return undefined;
	let exists = false;
	try {
		exists = fs.lstatSync(resolved).isFile();
	} catch {
		exists = false;
	}
	return { workspace, rel, exists };
}

/** Reads a bounded UTF-8 file strictly inside a workspace directory (e.g. HTML source for zone detection). */
export function readWorkspaceTextFile(designsRoot: string, slug: string, file: string): string | undefined {
	const dir = resolveWorkspaceDir(designsRoot, slug);
	if (!dir) return undefined;
	const clean = cleanDesignFile(file);
	if (!clean) return undefined;
	const full = realish(path.join(dir, clean));
	if (!isInside(dir, full)) return undefined;
	try {
		return readBoundedFile(full, MAX_EDIT).toString("utf8");
	} catch {
		return undefined;
	}
}

/** Reads an image or exported PDF asset strictly inside a workspace directory. */
export function readWorkspaceAsset(designsRoot: string, slug: string, file: string): { mime: string; bytes: Buffer } | undefined {
	const dir = resolveWorkspaceDir(designsRoot, slug);
	if (!dir) return undefined;
	const clean = cleanDesignFile(file);
	if (!clean) return undefined;
	const mime = ASSET_MIME[path.extname(clean).toLowerCase()];
	if (!mime) return undefined;
	const full = realish(path.join(dir, clean));
	if (!isInside(dir, full)) return undefined;
	try {
		return { mime, bytes: readBoundedFile(full, MAX_IMPORT_FILE_BYTES) };
	} catch {
		return undefined;
	}
}

const DAY = 86_400_000;

/**
 * Auto-cleanup for `agents/<id>/designs/`: removes whole workspaces whose files have not been
 * modified for `days`, skipping any workspace currently open in an active conversation.
 */
export async function pruneOldDesigns(designsRoot: string, days: number, keepSlugs?: Set<string>): Promise<number> {
	if (!(days > 0) || !fs.existsSync(designsRoot)) return 0;
	const base = realish(designsRoot);
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(base, { withFileTypes: true });
	} catch {
		return 0;
	}
	// On case-insensitive volumes an open slug may not have the spelling readdir returns.
	const keep = new Set(keepSlugs);
	for (const slug of keepSlugs ?? []) {
		const open = resolveWorkspaceDir(base, slug);
		if (open) keep.add(path.basename(open));
	}
	const cutoff = Date.now() - days * DAY;
	const stale: string[] = [];
	for (const e of entries) {
		if (!e.isDirectory() || cleanWorkspaceSlug(e.name) !== e.name || keep.has(e.name)) continue;
		const full = path.join(base, e.name);
		let st: fs.Stats;
		try {
			st = fs.lstatSync(full);
		} catch {
			continue;
		}
		if (!st.isDirectory()) continue;
		const sz = await sizeOf(full);
		const newest = sz.newest || st.mtimeMs;
		if (newest < cutoff) stale.push(full);
	}
	if (!stale.length) return 0;
	await removeAll(base, stale);
	return stale.length;
}

/**
 * Safely copies a design workspace from `sourceRoot/<sourceSlug>` into `destRoot` as a new
 * workspace (preserving manifest/frame layout while enforcing regular-file, symlink, count, and
 * byte limits). When `stripInstructionFiles` is true (cross-agent handoff, Rule 15), instruction
 * filenames (`AGENTS.md`, `SKILL.md`, etc.) are omitted.
 */
export async function copyDesignWorkspace(
	sourceRoot: string,
	sourceSlug: string,
	destRoot: string,
	opts: { name?: string; slug?: string; stripInstructionFiles?: boolean; destScope?: DesignScope } = {},
): Promise<DesignWorkspaceInfo> {
	const srcInfo = readDesignWorkspace(sourceRoot, sourceSlug);
	const srcDir = srcInfo ? resolveWorkspaceDir(sourceRoot, srcInfo.slug) : undefined;
	if (!srcInfo || !srcDir) throw new Error(`design workspace "${sourceSlug}" not found`);

	const files: Array<{ rel: string; full: string; size: number }> = [];
	let totalBytes = 0;
	const seenDirs = new Set<string>([srcDir]);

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
			let lst: fs.Stats;
			try {
				lst = fs.lstatSync(full);
			} catch {
				continue;
			}
			// Never follow symlinks when copying a workspace across sessions or agents.
			if (lst.isSymbolicLink()) continue;
			const real = realish(full);
			if (!isInside(srcDir, real)) continue;
			const rel = relDir ? `${relDir}/${e.name}` : e.name;
			if (lst.isDirectory()) {
				if (seenDirs.has(real)) continue;
				seenDirs.add(real);
				walk(full, rel);
			} else if (lst.isFile()) {
				if (rel === MANIFEST_FILE) continue;
				if (opts.stripInstructionFiles && INSTRUCTION_NAMES.has(e.name.toLowerCase())) continue;
				if (files.length >= MAX_IMPORT_FOLDER_FILES) {
					throw new Error(`Cannot copy "${srcInfo.name}": workspace has more than ${MAX_IMPORT_FOLDER_FILES} files.`);
				}
				if (lst.size > MAX_IMPORT_FILE_BYTES) {
					throw new Error(`Cannot copy "${srcInfo.name}": "${rel}" exceeds the 25 MB file limit.`);
				}
				totalBytes += lst.size;
				if (totalBytes > MAX_IMPORT_FOLDER_BYTES) {
					throw new Error(`Cannot copy "${srcInfo.name}": workspace exceeds the 100 MB copy limit.`);
				}
				files.push({ rel, full: real, size: lst.size });
			}
		}
	};
	walk(srcDir, "");

	fs.mkdirSync(destRoot, { recursive: true });
	const displayName = (opts.name ?? "").trim().slice(0, 120) || srcInfo.name;
	const slug = uniqueSlug(destRoot, opts.slug ?? (opts.name ? displayName : srcInfo.slug));
	const destDir = path.join(realish(destRoot), slug);
	fs.mkdirSync(destDir);

	try {
		const copiedRel = new Set<string>();
		for (const f of files) {
			const bytes = readBoundedFile(f.full, f.size);
			await safeWriteFile(destDir, f.rel, bytes);
			copiedRel.add(f.rel);
		}
		const now = Date.now();
		const keptFrames = srcInfo.frames.filter((frame) => copiedRel.has(frame.file));
		const written = await writeManifest(destRoot, slug, {
			name: displayName,
			createdAt: now,
			updatedAt: now,
			...(srcInfo.indexed ? { indexed: true } : {}),
			frames: keptFrames,
		});
		return opts.destScope ? { ...written, scope: opts.destScope } : written;
	} catch (e) {
		await removeAll(destRoot, [destDir]).catch(() => undefined);
		throw e;
	}
}

/**
 * Moves a design workspace from `sourceRoot/<sourceSlug>` to `destRoot` via safe copy + delete.
 */
export async function moveDesignWorkspace(
	sourceRoot: string,
	sourceSlug: string,
	destRoot: string,
	opts: { name?: string; destScope?: DesignScope } = {},
): Promise<DesignWorkspaceInfo> {
	if (realish(sourceRoot) === realish(destRoot)) {
		const existing = readDesignWorkspace(sourceRoot, sourceSlug);
		if (!existing) throw new Error(`design workspace "${sourceSlug}" not found`);
		return opts.destScope ? { ...existing, scope: opts.destScope } : existing;
	}
	const copied = await copyDesignWorkspace(sourceRoot, sourceSlug, destRoot, {
		name: opts.name,
		slug: sourceSlug,
		destScope: opts.destScope,
	});
	await deleteDesignWorkspace(sourceRoot, sourceSlug);
	return copied;
}
