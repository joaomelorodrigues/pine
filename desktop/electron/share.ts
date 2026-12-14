// Shared types and pure validation/sanitization helpers for native outbound sharing.
// Pure TypeScript with no Electron, Node, or DOM runtime dependency so desktop main,
// preload, renderer, mobile, web, and unit tests can share one contract.
import { isDownloadPath } from "./daemon.ts";

export const MAX_SHARE_FILES = 10;
export const MAX_SHARE_FILE_BYTES = 50 * 1024 * 1024;
export const MAX_SHARE_TOTAL_BYTES = 50 * 1024 * 1024;
export const MAX_SHARE_TEXT_CHARS = 10 * 1024 * 1024;
export const MAX_SHARE_TITLE_CHARS = 500;
export const MAX_SHARE_URL_CHARS = 8192;

/** Native outbound share capabilities on this device; absent where no native share sheet exists. */
export interface ShareSupport {
	/** Whether the native share sheet accepts files (images, documents, media) in addition to text/URLs. */
	files: boolean;
}

/** Viewport rectangle of the triggering control, used to anchor popovers (macOS ShareMenu, iPad UIActivityViewController). */
export interface ShareAnchor {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** An in-memory file handed to the native share sheet. */
export interface OutgoingShareFile {
	name: string;
	mime: string;
	data: Uint8Array;
}

/** A remote file or archive streamed from an allowed daemon download endpoint into the native share sheet. */
export interface OutgoingShareDownload {
	url: string;
	body: unknown;
	name: string;
	mime?: string;
}

/** Payload handed to the device's native share sheet via `bridge.share`. */
export interface OutgoingShare {
	title?: string;
	text?: string;
	/** Checked `http(s)` URL only. */
	url?: string;
	/** In-memory files (e.g. exported Markdown, annotated PNG, fetched remote media). */
	files?: OutgoingShareFile[];
	/** Local absolute file paths on this computer (desktop zero-copy only). */
	filePaths?: string[];
	/** Remote file/archive fetched from an allowed daemon download endpoint. */
	download?: OutgoingShareDownload;
	/** Optional viewport rect to anchor native share popovers (macOS, iPadOS). */
	anchor?: ShareAnchor;
}

/** Outcome of presenting the native share sheet. `"dismissed"` is a clean user cancel, never an error. */
export type ShareOutcome = "shared" | "dismissed";

const MIME_BY_EXT: Record<string, string> = {
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".gif": "image/gif",
	".svg": "image/svg+xml",
	".avif": "image/avif",
	".bmp": "image/bmp",
	".ico": "image/x-icon",
	".mp4": "video/mp4",
	".webm": "video/webm",
	".mov": "video/quicktime",
	".m4v": "video/x-m4v",
	".mp3": "audio/mpeg",
	".wav": "audio/wav",
	".ogg": "audio/ogg",
	".m4a": "audio/mp4",
	".flac": "audio/flac",
	".aac": "audio/aac",
	".pdf": "application/pdf",
	".md": "text/markdown",
	".markdown": "text/markdown",
	".txt": "text/plain",
	".json": "application/json",
	".yaml": "application/yaml",
	".yml": "application/yaml",
	".csv": "text/csv",
	".html": "text/html",
	".htm": "text/html",
	".xml": "application/xml",
	".zip": "application/zip",
	".tar": "application/x-tar",
	".gz": "application/gzip",
	".ts": "text/plain",
	".tsx": "text/plain",
	".js": "text/javascript",
	".mjs": "text/javascript",
	".jsx": "text/plain",
	".css": "text/css",
	".py": "text/plain",
	".rs": "text/plain",
	".go": "text/plain",
	".sh": "text/plain",
	".sql": "text/plain",
};

const EXT_BY_MIME: Record<string, string> = {
	"image/png": ".png",
	"image/jpeg": ".jpg",
	"image/webp": ".webp",
	"image/gif": ".gif",
	"image/svg+xml": ".svg",
	"image/avif": ".avif",
	"video/mp4": ".mp4",
	"video/webm": ".webm",
	"video/quicktime": ".mov",
	"audio/mpeg": ".mp3",
	"audio/wav": ".wav",
	"audio/ogg": ".ogg",
	"audio/mp4": ".m4a",
	"audio/flac": ".flac",
	"application/pdf": ".pdf",
	"text/markdown": ".md",
	"text/plain": ".txt",
	"application/json": ".json",
	"text/csv": ".csv",
	"text/html": ".html",
	"application/zip": ".zip",
};

/** Only public/web `http:` and `https:` URLs may be handed to the OS share sheet as a URL item. */
export function isShareUrl(value: unknown): value is string {
	if (typeof value !== "string" || !value.length || value.length > MAX_SHARE_URL_CHARS) return false;
	if (/[\0-\x1f\x7f]/.test(value)) return false;
	try {
		const u = new URL(value);
		return u.protocol === "http:" || u.protocol === "https:";
	} catch {
		return false;
	}
}

/** Basename-only filename safe to write into a temporary share folder across macOS, Windows, iOS, and Android. */
export function cleanShareFileName(raw: unknown, fallback = "shared-file"): string {
	const cleaned = typeof raw === "string" ? raw.replace(/[\0-\x1f\x7f]/g, "").trim() : "";
	const last = cleaned.split(/[\\/]/).filter(Boolean).pop() ?? "";
	const safe = last.replace(/[<>:"|?*]/g, "_").replace(/^\.+$/, "").trim();
	if (!safe || safe === "." || safe === "..") return fallback;
	return safe.slice(0, 200);
}

/** Infer a MIME type from a filename's extension, defaulting to `application/octet-stream`. */
export function mimeFromFileName(name: string): string {
	const dot = name.lastIndexOf(".");
	if (dot < 0) return "application/octet-stream";
	return MIME_BY_EXT[name.slice(dot).toLowerCase()] ?? "application/octet-stream";
}

/** Infer a file extension (with leading dot) from a MIME type, or empty string if unknown. */
export function extensionForMime(mime: string): string {
	const base = mime.split(";")[0]?.trim().toLowerCase() ?? "";
	return EXT_BY_MIME[base] ?? "";
}

/** Validates an optional popover anchor rectangle. */
export function cleanShareAnchor(raw: unknown): ShareAnchor | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const { x, y, width, height } = raw as Record<string, unknown>;
	if (typeof x !== "number" || typeof y !== "number" || typeof width !== "number" || typeof height !== "number") return undefined;
	if (![x, y, width, height].every((n) => Number.isFinite(n))) return undefined;
	return { x, y, width: Math.max(0, width), height: Math.max(0, height) };
}

/** Validates a byte array carried across IPC / postMessage (accepts `Uint8Array` or `ArrayBuffer`). */
export function asShareBytes(raw: unknown): Uint8Array | undefined {
	if (raw instanceof Uint8Array) return raw;
	if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
	return undefined;
}

/**
 * Validates an outbound share payload against structure, size, scheme, and download-endpoint bounds.
 * Throws an Error with a clear message if invalid; returns the normalized payload otherwise.
 */
export function validateSharePayload(raw: unknown, opts: { allowFilePaths?: boolean } = {}): OutgoingShare {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Nothing to share.");
	const r = raw as Record<string, unknown>;
	const out: OutgoingShare = {};
	if (r.title !== undefined) {
		if (typeof r.title !== "string" || r.title.length > MAX_SHARE_TITLE_CHARS) throw new Error("Invalid share title.");
		const t = r.title.replace(/[\0-\x1f\x7f]/g, " ").trim();
		if (t) out.title = t;
	}
	if (r.text !== undefined) {
		if (typeof r.text !== "string" || r.text.length > MAX_SHARE_TEXT_CHARS) throw new Error("Text is too large to share.");
		if (r.text.length > 0) out.text = r.text;
	}
	if (r.url !== undefined) {
		if (!isShareUrl(r.url)) throw new Error("Only http or https addresses can be shared as a link.");
		out.url = r.url;
	}
	if (r.files !== undefined) {
		if (!Array.isArray(r.files) || r.files.length > MAX_SHARE_FILES) throw new Error(`At most ${MAX_SHARE_FILES} files can be shared at once.`);
		let total = 0;
		const files: OutgoingShareFile[] = [];
		for (const item of r.files) {
			if (!item || typeof item !== "object" || Array.isArray(item)) throw new Error("Invalid shared file.");
			const f = item as Record<string, unknown>;
			const bytes = asShareBytes(f.data);
			if (!bytes || bytes.byteLength > MAX_SHARE_FILE_BYTES) throw new Error("Shared file is invalid or exceeds the 50 MB limit.");
			total += bytes.byteLength;
			if (total > MAX_SHARE_TOTAL_BYTES) throw new Error("Shared files exceed the 50 MB total limit.");
			const mime = typeof f.mime === "string" && f.mime.trim() && f.mime.length <= 200 ? f.mime.trim() : mimeFromFileName(typeof f.name === "string" ? f.name : "");
			const ext = extensionForMime(mime);
			const name = cleanShareFileName(f.name, `shared-file${ext}`);
			files.push({ name, mime, data: bytes });
		}
		if (files.length) out.files = files;
	}
	if (r.filePaths !== undefined) {
		if (!opts.allowFilePaths) throw new Error("Local file paths cannot be shared on this client.");
		if (!Array.isArray(r.filePaths) || r.filePaths.length > MAX_SHARE_FILES) throw new Error(`At most ${MAX_SHARE_FILES} files can be shared at once.`);
		const paths: string[] = [];
		for (const p of r.filePaths) {
			if (typeof p !== "string" || !p || p.length > 4096 || p.includes("\0")) throw new Error("Invalid file path.");
			paths.push(p);
		}
		if (paths.length) out.filePaths = paths;
	}
	if (r.download !== undefined) {
		if (!r.download || typeof r.download !== "object" || Array.isArray(r.download)) throw new Error("Invalid download share.");
		const d = r.download as Record<string, unknown>;
		if (typeof d.url !== "string" || d.url.length > 4096 || !isDownloadPath(d.url)) throw new Error("Not an allowed download endpoint.");
		if (d.body !== undefined && (typeof d.body !== "object" || d.body === null || Array.isArray(d.body))) throw new Error("Invalid download request body.");
		const name = cleanShareFileName(d.name, "download");
		const mime = typeof d.mime === "string" && d.mime.trim() && d.mime.length <= 200 ? d.mime.trim() : mimeFromFileName(name);
		out.download = { url: d.url, body: d.body ?? {}, name, mime };
	}
	const anchor = cleanShareAnchor(r.anchor);
	if (anchor) out.anchor = anchor;
	if (!out.text && !out.url && !out.files?.length && !out.filePaths?.length && !out.download) {
		throw new Error("Nothing to share.");
	}
	return out;
}
