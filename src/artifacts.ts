// Bounded, SHA-256-verified conversation file artifact store + safe MIME / HTTP helpers.
//
// Design:
// - Any conversation `(agent, session)` can stage immutable file artifacts on disk (`<dataDir>/artifacts`)
//   with O(64 KiB) RAM streaming via `sandboxStreamOut` / `sandboxStreamIn`.
// - Magic-byte MIME sniffing + strict HTTP headers (`X-Content-Type-Options: nosniff`,
//   `Content-Disposition: attachment` by default; `inline` strictly limited to raster images,
//   video, and audio — NEVER HTML, SVG, or JavaScript).
// - Enforces a bounded LRU disk quota (default 4 GiB / 4096 MiB), age-based TTL pruning, and immediate
//   cleanup on conversation removal, agent-board removal, or grant revocation.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
	ARTIFACT_AUTO_BYTES,
	ARTIFACT_AUTO_TOTAL,
	ARTIFACT_HARD_BYTES,
	ARTIFACT_HARD_TOTAL,
	HAND_FILES,
} from "./handover.ts";

/** Valid artifact identifier (opaque URL-safe token, 8-64 chars). */
export const ARTIFACT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Default LRU disk quota for the artifact staging directory (4 GiB / 4096 MiB). */
export const DEFAULT_ARTIFACT_QUOTA_BYTES = 4 * 1024 * 1024 * 1024;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export type ArtifactPreviewKind = "image" | "video" | "audio";

/** MIME types safe to preview inline in `<img>`, `<video>`, or `<audio>` (never SVG, HTML, or scripts). */
const SAFE_PREVIEW_MIMES = new Map<string, ArtifactPreviewKind>([
	["image/png", "image"],
	["image/jpeg", "image"],
	["image/webp", "image"],
	["image/gif", "image"],
	["image/avif", "image"],
	["image/bmp", "image"],
	["video/mp4", "video"],
	["video/webm", "video"],
	["video/quicktime", "video"],
	["video/ogg", "video"],
	["audio/mpeg", "audio"],
	["audio/mp4", "audio"],
	["audio/ogg", "audio"],
	["audio/wav", "audio"],
	["audio/webm", "audio"],
	["audio/flac", "audio"],
	["audio/aac", "audio"],
]);

/** Safe inline preview kind for a verified MIME type (`undefined` -> force download only). */
export function safePreviewKindForMime(mime: string | undefined): ArtifactPreviewKind | undefined {
	if (!mime) return undefined;
	const base = mime.split(";")[0]?.trim().toLowerCase();
	if (!base) return undefined;
	return SAFE_PREVIEW_MIMES.get(base);
}

/** Sanitize an artifact display/download filename: flat basename, no traversal, no control chars. */
export function safeArtifactFilename(raw: string | undefined, fallback = "artifact"): string {
	if (typeof raw !== "string") return fallback;
	const trimmed = raw.trim();
	if (!trimmed) return fallback;
	const normalized = trimmed.replaceAll("\\", "/");
	const base = normalized.split("/").filter(Boolean).pop() ?? "";
	const cleaned = base
		.replace(/[\u0000-\u001f\u007f]/g, "")
		.replace(/[<>:"/\\|?*]/g, "_")
		.replace(/^\.+/, "")
		.trim()
		.slice(0, 120);
	return cleaned || fallback;
}

/** Single file entry sampled from a local folder deliverable. */
export interface ArtifactFolderEntry {
	/** Relative POSIX path inside the folder (e.g. `"clip-01.mp4"` or `"sub/clip.mp4"`). */
	name: string;
	bytes: number;
	mediaType?: string;
}

export interface ConversationArtifactMeta {
	id: string;
	name: string;
	mediaType: string;
	bytes: number;
	/** SHA-256 hex for immutable staged blobs; omitted for zero-copy local disk references. */
	sha256?: string;
	fromAgent?: string;
	fromPeer?: string;
	taskId?: string;
	/** Host-only local path (NEVER sent to remote guests; stripped by `publicArtifactMeta`). */
	localPath?: string;
	/** `"folder"` for directory deliverables; omitted / `"file"` for regular files. */
	kind?: "file" | "folder";
	/** `"local"` for zero-copy local references on disk; omitted / `"staged"` for copied blobs in `<dataDir>/artifacts`. */
	storage?: "staged" | "local";
	/** Total number of regular files inside a folder deliverable. */
	fileCount?: number;
	/** Top sample entries (up to 12 files) for a folder deliverable. */
	entries?: ArtifactFolderEntry[];
	/** True when a local deliverable path no longer exists on disk at load time. */
	missing?: boolean;
}

export interface LocalArtifactRecord {
	id: string;
	name: string;
	kind: "file" | "folder";
	localPath: string;
	mediaType: string;
	bytes: number;
	fileCount?: number;
	entries?: ArtifactFolderEntry[];
	createdAt: number;
	lastAccessAt: number;
	agent: string;
	session: string;
	fromAgent?: string;
	turnTaskId?: number;
}

/** Max local reference metadata records kept in `index.json` (zero blob storage on disk). */
const MAX_LOCAL_REFS = 2000;

/**
 * Validate a relative POSIX entry path inside a local folder artifact (`?entry=...`).
 * Rejects absolute paths, backslashes, NUL bytes, empty segments, and `.` / `..` traversal.
 */
export function safeLocalArtifactEntryPath(raw: string | undefined): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 512) return undefined;
	if (trimmed.startsWith("/") || trimmed.includes("\\") || trimmed.includes("\0")) return undefined;
	const segments = trimmed.split("/");
	if (segments.some((s) => !s || s === "." || s === "..")) return undefined;
	return segments.join("/");
}

export type ArtifactScope =
	| { kind: "conversation"; agent: string; session: string; turnTaskId?: number; fromAgent?: string; fromPeer?: string }
	| { kind: "agent-board"; agent: string; board: string; fromAgent?: string; fromPeer?: string }
	| { kind: "a2a"; grantId: string; taskId: string }
	| { kind: "remote-cache"; shareId: string };

export interface StagedArtifactRecord {
	id: string;
	name: string;
	mediaType: string;
	bytes: number;
	sha256: string;
	createdAt: number;
	lastAccessAt: number;
	scope: ArtifactScope;
	/** Additional conversation bindings when an artifact is shared or promoted across conversations. */
	conversations?: Array<{ agent: string; session: string }>;
}

const SAFE_TEXT_EXTS = new Set([
	".txt",
	".md",
	".markdown",
	".csv",
	".tsv",
	".log",
	".ts",
	".tsx",
	".mts",
	".cts",
	".js",
	".jsx",
	".mjs",
	".cjs",
	".py",
	".rb",
	".go",
	".rs",
	".c",
	".h",
	".cpp",
	".hpp",
	".java",
	".kt",
	".swift",
	".sh",
	".zsh",
	".bash",
	".yml",
	".yaml",
	".toml",
	".ini",
	".conf",
	".patch",
	".diff",
	".sql",
	".css",
]);

/**
 * Determine a safe MIME type from magic bytes (and safe non-executable text extensions).
 * NEVER returns `text/html`, `image/svg+xml`, or `application/javascript` so browser previews cannot execute scripts.
 */
export function sniffArtifactMime(head: Buffer, filename?: string): string {
	if (head.length >= 8 && head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
		return "image/png";
	}
	if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
		return "image/jpeg";
	}
	if (head.length >= 6) {
		const s6 = head.subarray(0, 6).toString("latin1");
		if (s6 === "GIF87a" || s6 === "GIF89a") return "image/gif";
	}
	if (head.length >= 12 && head.subarray(0, 4).toString("latin1") === "RIFF") {
		const kind = head.subarray(8, 12).toString("latin1");
		if (kind === "WEBP") return "image/webp";
		if (kind === "WAVE") return "audio/wav";
	}
	if (head.length >= 2 && head[0] === 0x42 && head[1] === 0x4d) {
		return "image/bmp";
	}
	// ISO BMFF (MP4 / QuickTime / AVIF / M4A): bytes 4..8 === "ftyp"
	if (head.length >= 12 && head.subarray(4, 8).toString("latin1") === "ftyp") {
		const brand = head.subarray(8, 12).toString("latin1").toLowerCase();
		if (brand === "avif" || brand === "avis") return "image/avif";
		if (brand === "qt  ") return "video/quicktime";
		if (brand === "m4a ") return "audio/mp4";
		return "video/mp4";
	}
	// WebM / Matroska EBML header
	if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
		const lower = (filename ?? "").toLowerCase();
		if (lower.endsWith(".weba")) return "audio/webm";
		return "video/webm";
	}
	// Ogg container
	if (head.length >= 4 && head.subarray(0, 4).toString("latin1") === "OggS") {
		const lower = (filename ?? "").toLowerCase();
		return lower.endsWith(".ogv") ? "video/ogg" : "audio/ogg";
	}
	// FLAC
	if (head.length >= 4 && head.subarray(0, 4).toString("latin1") === "fLaC") {
		return "audio/flac";
	}
	// MP3 (ID3 or MPEG frame sync)
	if (
		(head.length >= 3 && head.subarray(0, 3).toString("latin1") === "ID3") ||
		(head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0)
	) {
		return "audio/mpeg";
	}
	// PDF
	if (head.length >= 5 && head.subarray(0, 5).toString("latin1") === "%PDF-") {
		return "application/pdf";
	}
	// ZIP
	if (head.length >= 4 && head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05)) {
		return "application/zip";
	}
	// GZIP
	if (head.length >= 2 && head[0] === 0x1f && head[1] === 0x8b) {
		return "application/gzip";
	}
	// Never trust HTML/SVG/XML/JS even when text-looking: force application/octet-stream.
	const ext = path.extname(filename ?? "").toLowerCase();
	if (ext === ".json") return "application/json";
	if (ext === ".md" || ext === ".markdown") return "text/markdown; charset=utf-8";
	if (ext === ".csv") return "text/csv; charset=utf-8";
	if (SAFE_TEXT_EXTS.has(ext)) return "text/plain; charset=utf-8";
	return "application/octet-stream";
}

/**
 * Build safe HTTP headers for serving an artifact.
 * - Always sets `X-Content-Type-Options: nosniff` and `Cache-Control: no-store`.
 * - Forces `Content-Disposition: attachment` and `application/octet-stream` unless `inline === true`
 *   AND `safePreviewKindForMime(mediaType)` allows raster image / video / audio preview.
 */
export function artifactHttpHeaders(
	rec: Pick<StagedArtifactRecord, "name" | "mediaType" | "bytes">,
	inline = false,
): Record<string, string> {
	const name = safeArtifactFilename(rec.name);
	const asciiName = name.replace(/[^\x20-\x7e]/g, "_").replaceAll('"', "_");
	const encodedName = encodeURIComponent(name);
	const previewable = Boolean(safePreviewKindForMime(rec.mediaType));
	const allowInline = inline && previewable;
	const disposition = allowInline
		? `inline; filename="${asciiName}"; filename*=UTF-8''${encodedName}`
		: `attachment; filename="${asciiName}"; filename*=UTF-8''${encodedName}`;
	const contentType = allowInline
		? rec.mediaType
		: /^(application\/(pdf|zip|gzip|json|octet-stream)|text\/(plain|markdown|csv)|image\/(png|jpeg|webp|gif|avif|bmp)|video\/|audio\/)/.test(
					rec.mediaType,
			  )
			? rec.mediaType
			: "application/octet-stream";
	return {
		"content-type": contentType,
		"content-disposition": disposition,
		"x-content-type-options": "nosniff",
		"cache-control": "no-store",
		"accept-ranges": "bytes",
	};
}

/** Strip host-local filesystem paths before sending artifact metadata to any remote peer or guest UI. */
export function publicArtifactMeta(meta: ConversationArtifactMeta): ConversationArtifactMeta {
	return {
		id: meta.id,
		name: safeArtifactFilename(meta.name),
		mediaType: meta.mediaType,
		bytes: meta.bytes,
		...(meta.sha256 ? { sha256: meta.sha256 } : {}),
		...(meta.fromAgent ? { fromAgent: meta.fromAgent } : {}),
		...(meta.fromPeer ? { fromPeer: meta.fromPeer } : {}),
		...(meta.taskId ? { taskId: meta.taskId } : {}),
	};
}

/** Validate and sanitize an untrusted array of staged artifact metadata entries (excludes host-local refs). */
export function sanitizeArtifactMetaList(raw: unknown): ConversationArtifactMeta[] {
	if (!Array.isArray(raw)) return [];
	const out: ConversationArtifactMeta[] = [];
	const seen = new Set<string>();
	for (const entry of raw) {
		if (!entry || typeof entry !== "object") continue;
		const e = entry as Record<string, unknown>;
		if (e.storage === "local") continue;
		if (typeof e.id !== "string" || !ARTIFACT_ID_RE.test(e.id) || seen.has(e.id)) continue;
		if (typeof e.bytes !== "number" || !Number.isFinite(e.bytes) || e.bytes < 0 || e.bytes > ARTIFACT_HARD_BYTES) continue;
		if (typeof e.sha256 !== "string" || !SHA256_HEX_RE.test(e.sha256.toLowerCase())) continue;
		const name = safeArtifactFilename(typeof e.name === "string" ? e.name : undefined);
		const mediaType =
			typeof e.mediaType === "string" && e.mediaType.trim() && !/html|svg|javascript|ecmascript/i.test(e.mediaType)
				? e.mediaType.trim().slice(0, 128)
				: "application/octet-stream";
		seen.add(e.id);
		out.push({
			id: e.id,
			name,
			mediaType,
			bytes: Math.floor(e.bytes),
			sha256: e.sha256.toLowerCase(),
			...(typeof e.fromAgent === "string" && e.fromAgent.trim() ? { fromAgent: e.fromAgent.trim().slice(0, 64) } : {}),
			...(typeof e.fromPeer === "string" && e.fromPeer.trim() ? { fromPeer: e.fromPeer.trim().slice(0, 64) } : {}),
			...(typeof e.taskId === "string" && e.taskId.trim() ? { taskId: e.taskId.trim().slice(0, 128) } : {}),
		});
		if (out.length >= HAND_FILES) break;
	}
	return out;
}

/** Check whether a batch of files exceeds the auto-transfer threshold or hard cap. */
export function requiresLargeArtifactApproval(files: ReadonlyArray<{ bytes: number }>): {
	exceedsHardCap: boolean;
	needsApproval: boolean;
	totalBytes: number;
	maxFileBytes: number;
	reason?: string;
} {
	let totalBytes = 0;
	let maxFileBytes = 0;
	for (const f of files) {
		const b = Math.max(0, Math.floor(f.bytes));
		totalBytes += b;
		if (b > maxFileBytes) maxFileBytes = b;
	}
	if (maxFileBytes > ARTIFACT_HARD_BYTES) {
		return {
			exceedsHardCap: true,
			needsApproval: false,
			totalBytes,
			maxFileBytes,
			reason: `file size (${formatMiB(maxFileBytes)}) exceeds hard limit (${formatMiB(ARTIFACT_HARD_BYTES)})`,
		};
	}
	if (totalBytes > ARTIFACT_HARD_TOTAL) {
		return {
			exceedsHardCap: true,
			needsApproval: false,
			totalBytes,
			maxFileBytes,
			reason: `total transfer (${formatMiB(totalBytes)}) exceeds hard limit (${formatMiB(ARTIFACT_HARD_TOTAL)})`,
		};
	}
	if (maxFileBytes > ARTIFACT_AUTO_BYTES || totalBytes > ARTIFACT_AUTO_TOTAL) {
		return {
			exceedsHardCap: false,
			needsApproval: true,
			totalBytes,
			maxFileBytes,
			reason: `transfer (${files.length} file${files.length === 1 ? "" : "s"}, ${formatMiB(totalBytes)}, largest ${formatMiB(maxFileBytes)}) exceeds auto limit (${formatMiB(ARTIFACT_AUTO_BYTES)}/file, ${formatMiB(ARTIFACT_AUTO_TOTAL)}/batch)`,
		};
	}
	return { exceedsHardCap: false, needsApproval: false, totalBytes, maxFileBytes };
}

function formatMiB(bytes: number): string {
	if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}

interface PersistedArtifactIndex {
	version: 1;
	records: StagedArtifactRecord[];
	localRefs?: LocalArtifactRecord[];
}

export interface ArtifactStoreOptions {
	dir: string;
	quotaBytes?: number | (() => number);
	now?: () => number;
}

/**
 * Disk-backed staged artifact store (`<dir>/<id>.bin` mode 0600 + `<dir>/index.json`).
 * Enforces strict ownership scoping, bounded LRU quota, TTL pruning, and immediate cleanup.
 * Also keeps a separate index of host-only zero-copy local deliverables (`localRefs`) that
 * are NEVER returned by `get()` / `canRead()` (so P2P shares and guests can never reach them).
 */
export class ArtifactStore {
	readonly dir: string;
	private quotaSource: number | (() => number);
	private readonly now: () => number;
	private readonly indexFile: string;
	private readonly records = new Map<string, StagedArtifactRecord>();
	private readonly localRefs = new Map<string, LocalArtifactRecord>();

	constructor(opts: ArtifactStoreOptions) {
		this.dir = opts.dir;
		this.quotaSource = opts.quotaBytes ?? DEFAULT_ARTIFACT_QUOTA_BYTES;
		this.now = opts.now ?? (() => Date.now());
		this.indexFile = path.join(this.dir, "index.json");
		this.load();
	}

	/** Current active LRU disk quota in bytes (reads live config getter when provided). */
	quotaBytes(): number {
		const raw = typeof this.quotaSource === "function" ? this.quotaSource() : this.quotaSource;
		return Math.max(1024, Math.floor(Number.isFinite(raw) ? raw : DEFAULT_ARTIFACT_QUOTA_BYTES));
	}

	/** Update the active LRU disk quota and immediately evict oldest blobs if over budget. */
	setQuotaBytes(bytes: number): number {
		this.quotaSource = Math.max(1024, Math.floor(bytes));
		const removed = this.enforceQuota();
		if (removed > 0) this.save();
		return removed;
	}

	private ensureDir(): void {
		fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
	}

	/** Allocate a private temp path inside the staging directory (same filesystem for atomic rename). */
	allocTempPath(): string {
		this.ensureDir();
		return path.join(this.dir, `.tmp-${crypto.randomBytes(12).toString("hex")}`);
	}

	/** Absolute path of a staged artifact blob on disk. */
	blobPath(id: string): string {
		if (!ARTIFACT_ID_RE.test(id)) throw new Error("invalid artifact id");
		return path.join(this.dir, `${id}.bin`);
	}

	private load(): void {
		try {
			const raw = fs.readFileSync(this.indexFile, "utf8");
			const parsed = JSON.parse(raw) as PersistedArtifactIndex;
			if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.records)) return;
			for (const rec of parsed.records) {
				if (!rec || typeof rec.id !== "string" || !ARTIFACT_ID_RE.test(rec.id)) continue;
				const full = path.join(this.dir, `${rec.id}.bin`);
				try {
					const stat = fs.statSync(full);
					if (!stat.isFile() || stat.size !== rec.bytes) continue;
					this.records.set(rec.id, rec);
				} catch {}
			}
			if (Array.isArray(parsed.localRefs)) {
				for (const ref of parsed.localRefs) {
					if (
						!ref ||
						typeof ref.id !== "string" ||
						!ARTIFACT_ID_RE.test(ref.id) ||
						typeof ref.localPath !== "string" ||
						!path.isAbsolute(ref.localPath) ||
						(ref.kind !== "file" && ref.kind !== "folder")
					) {
						continue;
					}
					this.localRefs.set(ref.id, ref);
				}
			}
		} catch {}
	}

	private save(): void {
		try {
			this.ensureDir();
			const payload: PersistedArtifactIndex = {
				version: 1,
				records: [...this.records.values()],
				...(this.localRefs.size ? { localRefs: [...this.localRefs.values()] } : {}),
			};
			const tmp = path.join(this.dir, `.index-${crypto.randomBytes(6).toString("hex")}.tmp`);
			fs.writeFileSync(tmp, JSON.stringify(payload), { mode: 0o600 });
			fs.renameSync(tmp, this.indexFile);
		} catch {}
	}

	/** Get metadata for an artifact id (verifying its blob still exists on disk). */
	get(id: string): StagedArtifactRecord | undefined {
		if (!ARTIFACT_ID_RE.test(id)) return undefined;
		const rec = this.records.get(id);
		if (!rec) return undefined;
		const full = path.join(this.dir, `${id}.bin`);
		try {
			const stat = fs.statSync(full);
			if (!stat.isFile() || stat.size !== rec.bytes) {
				this.records.delete(id);
				this.save();
				return undefined;
			}
			return rec;
		} catch {
			this.records.delete(id);
			this.save();
			return undefined;
		}
	}

	/** Register a host-only zero-copy local file or folder deliverable (never exposed to `get()` or `canRead()`). */
	registerLocal(opts: {
		id?: string;
		name: string;
		kind: "file" | "folder";
		localPath: string;
		mediaType: string;
		bytes: number;
		fileCount?: number;
		entries?: ArtifactFolderEntry[];
		agent: string;
		session: string;
		fromAgent?: string;
		turnTaskId?: number;
	}): LocalArtifactRecord {
		if (!path.isAbsolute(opts.localPath)) {
			throw new Error("local artifact path must be absolute");
		}
		const id = opts.id && ARTIFACT_ID_RE.test(opts.id) ? opts.id : crypto.randomBytes(12).toString("base64url");
		const t = this.now();
		const mediaType =
			opts.kind === "folder"
				? "inode/directory"
				: opts.mediaType && !/html|svg|javascript|ecmascript/i.test(opts.mediaType)
					? opts.mediaType
					: "application/octet-stream";
		const rec: LocalArtifactRecord = {
			id,
			name: safeArtifactFilename(opts.name),
			kind: opts.kind,
			localPath: opts.localPath,
			mediaType,
			bytes: Math.max(0, Math.floor(opts.bytes)),
			...(typeof opts.fileCount === "number" ? { fileCount: Math.max(0, Math.floor(opts.fileCount)) } : {}),
			...(opts.entries?.length ? { entries: opts.entries.slice(0, 12) } : {}),
			createdAt: t,
			lastAccessAt: t,
			agent: opts.agent,
			session: opts.session,
			...(opts.fromAgent ? { fromAgent: opts.fromAgent } : {}),
			...(typeof opts.turnTaskId === "number" ? { turnTaskId: opts.turnTaskId } : {}),
		};
		this.localRefs.set(id, rec);
		if (this.localRefs.size > MAX_LOCAL_REFS) {
			const oldest = [...this.localRefs.values()].sort((a, b) => a.lastAccessAt - b.lastAccessAt || a.createdAt - b.createdAt);
			for (const drop of oldest.slice(0, this.localRefs.size - MAX_LOCAL_REFS)) {
				if (drop.id !== id) this.localRefs.delete(drop.id);
			}
		}
		this.save();
		return rec;
	}

	/** Look up a host-only local deliverable record by id (for authenticated owner Control API only). */
	getLocal(id: string): LocalArtifactRecord | undefined {
		if (!ARTIFACT_ID_RE.test(id)) return undefined;
		return this.localRefs.get(id);
	}

	/** Update lastAccessAt on a local deliverable record. */
	touchLocal(id: string): void {
		const rec = this.localRefs.get(id);
		if (rec) rec.lastAccessAt = this.now();
	}

	/** List host-only local deliverable records belonging to `(agent, session)`. */
	listLocalConversation(agent: string, session: string): LocalArtifactRecord[] {
		const out: LocalArtifactRecord[] = [];
		for (const rec of this.localRefs.values()) {
			if (rec.agent === agent && rec.session === session) out.push(rec);
		}
		return out.sort((a, b) => a.createdAt - b.createdAt);
	}

	/** Update lastAccessAt for LRU accounting when an artifact is read. */
	touch(id: string): void {
		const rec = this.records.get(id);
		if (!rec) return;
		rec.lastAccessAt = this.now();
	}

	/** List all staged artifacts belonging to or attached to a conversation `(agent, session)`. */
	listConversation(agent: string, session: string): StagedArtifactRecord[] {
		const out: StagedArtifactRecord[] = [];
		for (const rec of this.records.values()) {
			const matchesPrimary = rec.scope.kind === "conversation" && rec.scope.agent === agent && rec.scope.session === session;
			const matchesExtra = Boolean(rec.conversations?.some((c) => c.agent === agent && c.session === session));
			if (!matchesPrimary && !matchesExtra) continue;
			if (this.get(rec.id)) out.push(rec);
		}
		return out.sort((a, b) => a.createdAt - b.createdAt);
	}

	/** Stage an already-written temp file (moving it atomically into `<dir>/<id>.bin` mode 0600). */
	stageFromTempFile(
		tmpPath: string,
		opts: {
			id?: string;
			name: string;
			mediaType?: string;
			head?: Buffer;
			bytes: number;
			sha256: string;
			scope: ArtifactScope;
		},
	): StagedArtifactRecord {
		if (opts.bytes < 0 || opts.bytes > ARTIFACT_HARD_BYTES) {
			try {
				fs.unlinkSync(tmpPath);
			} catch {}
			throw new Error(`artifact exceeds ${ARTIFACT_HARD_BYTES} byte limit`);
		}
		if (!SHA256_HEX_RE.test(opts.sha256)) {
			try {
				fs.unlinkSync(tmpPath);
			} catch {}
			throw new Error("invalid artifact sha256 digest");
		}
		const id = opts.id && ARTIFACT_ID_RE.test(opts.id) ? opts.id : crypto.randomBytes(12).toString("base64url");
		const dest = this.blobPath(id);
		this.ensureDir();
		const name = safeArtifactFilename(opts.name);
		let head = opts.head;
		if (!head) {
			const fd = fs.openSync(tmpPath, "r");
			try {
				const buf = Buffer.alloc(64);
				const n = fs.readSync(fd, buf, 0, 64, 0);
				head = buf.subarray(0, n);
			} finally {
				fs.closeSync(fd);
			}
		}
		const mediaType =
			opts.mediaType && !/html|svg|javascript|ecmascript/i.test(opts.mediaType)
				? opts.mediaType
				: sniffArtifactMime(head, name);
		fs.renameSync(tmpPath, dest);
		try {
			fs.chmodSync(dest, 0o600);
		} catch {}
		const t = this.now();
		const rec: StagedArtifactRecord = {
			id,
			name,
			mediaType,
			bytes: opts.bytes,
			sha256: opts.sha256,
			createdAt: t,
			lastAccessAt: t,
			scope: opts.scope,
		};
		this.records.set(id, rec);
		this.enforceQuota(id);
		this.save();
		return rec;
	}

	/** Stage an in-memory Buffer (for small inline files or tests). */
	stageFromBuffer(
		buf: Buffer,
		opts: { id?: string; name: string; mediaType?: string; scope: ArtifactScope },
	): StagedArtifactRecord {
		if (buf.length > ARTIFACT_HARD_BYTES) {
			throw new Error(`artifact exceeds ${ARTIFACT_HARD_BYTES} byte limit`);
		}
		const tmp = this.allocTempPath();
		fs.writeFileSync(tmp, buf, { mode: 0o600 });
		const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
		return this.stageFromTempFile(tmp, {
			id: opts.id,
			name: opts.name,
			mediaType: opts.mediaType,
			head: buf.subarray(0, 64),
			bytes: buf.length,
			sha256,
			scope: opts.scope,
		});
	}

	/** Bind an existing artifact to a conversation `(agent, session)`. */
	attachToConversation(id: string, agent: string, session: string): boolean {
		const rec = this.get(id);
		if (!rec) return false;
		if (rec.scope.kind === "conversation" && rec.scope.agent === agent && rec.scope.session === session) return true;
		const list = rec.conversations ?? [];
		if (!list.some((c) => c.agent === agent && c.session === session)) {
			rec.conversations = [...list, { agent, session }];
			this.save();
		}
		return true;
	}

	/** Check whether `access` is authorized to read artifact `id`. */
	canRead(
		id: string,
		access: {
			grantId?: string;
			conversation?: { agent: string; session: string };
			agentBoards?: ReadonlyArray<{ agent: string; board: string }>;
		},
	): boolean {
		const rec = this.get(id);
		if (!rec) return false;
		if (access.grantId && rec.scope.kind === "a2a" && rec.scope.grantId === access.grantId) {
			return true;
		}
		if (access.agentBoards?.length && rec.scope.kind === "agent-board") {
			const scope = rec.scope;
			if (access.agentBoards.some((b) => b.agent === scope.agent && b.board === scope.board)) {
				return true;
			}
		}
		if (access.conversation) {
			if (
				rec.scope.kind === "conversation" &&
				rec.scope.agent === access.conversation.agent &&
				rec.scope.session === access.conversation.session
			) {
				return true;
			}
			if (
				rec.conversations?.some(
					(c) => c.agent === access.conversation!.agent && c.session === access.conversation!.session,
				)
			) {
				return true;
			}
		}
		return false;
	}

	/** List all staged artifacts scoped to an agent board `(agent, board)`. */
	listAgentBoard(agent: string, board: string): StagedArtifactRecord[] {
		const out: StagedArtifactRecord[] = [];
		for (const rec of this.records.values()) {
			if (rec.scope.kind === "agent-board" && rec.scope.agent === agent && rec.scope.board === board) {
				const live = this.get(rec.id);
				if (live) out.push(live);
			}
		}
		out.sort((a, b) => a.createdAt - b.createdAt);
		return out;
	}

	/** Remove all staged artifacts owned by an agent-scoped board `(agent, board)`. */
	removeAgentBoard(agent: string, board: string): number {
		let removed = 0;
		for (const [id, rec] of [...this.records]) {
			if (rec.scope.kind === "agent-board" && rec.scope.agent === agent && rec.scope.board === board) {
				this.deleteRecord(id);
				removed++;
			}
		}
		if (removed > 0) this.save();
		return removed;
	}

	/** Remove a single artifact by id. */
	remove(id: string): boolean {
		if (!this.records.has(id)) return false;
		this.deleteRecord(id);
		this.save();
		return true;
	}

	/** Remove all artifacts owned by an A2A grant. */
	revokeGrant(grantId: string): number {
		let removed = 0;
		for (const [id, rec] of [...this.records]) {
			if (rec.scope.kind === "a2a" && rec.scope.grantId === grantId) {
				this.deleteRecord(id);
				removed++;
			}
		}
		if (removed > 0) this.save();
		return removed;
	}

	/** Remove all artifacts owned by a conversation `(agent, session)` and detach extra bindings. */
	removeConversation(agent: string, session: string): number {
		let removed = 0;
		let dirty = false;
		for (const [id, rec] of [...this.records]) {
			if (rec.scope.kind === "conversation" && rec.scope.agent === agent && rec.scope.session === session) {
				this.deleteRecord(id);
				removed++;
				dirty = true;
			} else if (rec.conversations?.some((c) => c.agent === agent && c.session === session)) {
				rec.conversations = rec.conversations.filter((c) => !(c.agent === agent && c.session === session));
				dirty = true;
			}
		}
		for (const [id, ref] of [...this.localRefs]) {
			if (ref.agent === agent && ref.session === session) {
				// Never delete the owner's local file on disk — only drop the metadata reference.
				this.localRefs.delete(id);
				removed++;
				dirty = true;
			}
		}
		if (dirty) this.save();
		return removed;
	}

	/** Remove all cached artifacts for a guest `remoteShareId`. */
	revokeRemoteShare(shareId: string): number {
		let removed = 0;
		for (const [id, rec] of [...this.records]) {
			if (rec.scope.kind === "remote-cache" && rec.scope.shareId === shareId) {
				this.deleteRecord(id);
				removed++;
			}
		}
		if (removed > 0) this.save();
		return removed;
	}

	/** Prune artifacts older than `maxAgeMs` and enforce LRU quota. Also sweeps stale `.tmp-*` files. */
	prune(opts: { maxAgeMs?: number; now?: number } = {}): number {
		const now = opts.now ?? this.now();
		let removed = 0;
		if (opts.maxAgeMs && opts.maxAgeMs > 0) {
			const cutoff = now - opts.maxAgeMs;
			for (const [id, rec] of [...this.records]) {
				if (rec.lastAccessAt < cutoff && rec.createdAt < cutoff) {
					this.deleteRecord(id);
					removed++;
				}
			}
			for (const [id, ref] of [...this.localRefs]) {
				if (ref.lastAccessAt < cutoff && ref.createdAt < cutoff) {
					// Never unlink the owner's local file on disk — only prune the metadata entry.
					this.localRefs.delete(id);
					removed++;
				}
			}
		}
		removed += this.enforceQuota();
		// Sweep orphaned temp files older than 1 hour.
		try {
			for (const entry of fs.readdirSync(this.dir)) {
				if (!entry.startsWith(".tmp-")) continue;
				const full = path.join(this.dir, entry);
				try {
					const stat = fs.statSync(full);
					if (now - stat.mtimeMs > 60 * 60 * 1000) fs.unlinkSync(full);
				} catch {}
			}
		} catch {}
		if (removed > 0) this.save();
		return removed;
	}

	totalBytes(): number {
		let total = 0;
		for (const rec of this.records.values()) total += rec.bytes;
		return total;
	}

	private enforceQuota(keepId?: string): number {
		const limit = this.quotaBytes();
		let total = this.totalBytes();
		if (total <= limit) return 0;
		const sorted = [...this.records.values()].sort((a, b) => a.lastAccessAt - b.lastAccessAt || a.createdAt - b.createdAt);
		let removed = 0;
		for (const rec of sorted) {
			if (total <= limit) break;
			if (rec.id === keepId) continue;
			this.deleteRecord(rec.id);
			total -= rec.bytes;
			removed++;
		}
		return removed;
	}

	private deleteRecord(id: string): void {
		this.records.delete(id);
		try {
			fs.unlinkSync(path.join(this.dir, `${id}.bin`));
		} catch {}
	}
}
