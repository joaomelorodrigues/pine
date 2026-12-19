import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { helperArgv, helperBase, helperPath } from "./security.ts";

/** Allowed responsive thumbnail width buckets (pixels). Any other `w` query value is ignored. */
export const THUMB_WIDTHS = [320, 640, 960, 1280, 1920] as const;
export type ThumbWidth = (typeof THUMB_WIDTHS)[number];

/** Images at or below this size are already cheap enough to send verbatim without spawning a converter. */
export const THUMB_MIN_BYTES = 64 * 1024;

/** Disk cache bounds under `<dataDir>/media/thumbs/`. */
export const THUMB_CACHE_MAX_BYTES = 128 * 1024 * 1024;
export const THUMB_CACHE_MAX_AGE_MS = 14 * 86_400_000;

/** Sandboxed converter limits. */
export const THUMB_CONVERT_TIMEOUT_MS = 15_000;
export const THUMB_MAX_CONCURRENCY = 3;

const TOUCH_INTERVAL_MS = 3_600_000;
const PRUNE_EVERY_WRITES = 64;

export interface Picture {
	mime: string;
	bytes: Buffer;
}

export interface ImageHeader {
	format: "png" | "jpeg" | "webp" | "gif";
	width: number;
	height: number;
	alpha: boolean;
	animated: boolean;
}

/** Validate a `?w=` query parameter against the fixed bucket allowlist. */
export function parseThumbWidth(raw: string | null | undefined): ThumbWidth | undefined {
	if (!raw || !/^\d+$/.test(raw)) return undefined;
	const n = Number(raw);
	return (THUMB_WIDTHS as readonly number[]).includes(n) ? (n as ThumbWidth) : undefined;
}

const readU16BE = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const readU16LE = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const readU32BE = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const readU32LE = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const ascii4 = (b: Uint8Array, o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

function sniffPng(b: Uint8Array): ImageHeader | undefined {
	if (b.byteLength < 26) return undefined;
	if (b[0] !== 0x89 || b[1] !== 0x50 || b[2] !== 0x4e || b[3] !== 0x47 || b[4] !== 0x0d || b[5] !== 0x0a || b[6] !== 0x1a || b[7] !== 0x0a) return undefined;
	if (readU32BE(b, 8) < 13 || ascii4(b, 12) !== "IHDR") return undefined;
	const width = readU32BE(b, 16);
	const height = readU32BE(b, 20);
	if (width <= 0 || height <= 0) return undefined;
	const colorType = b[25];
	let alpha = colorType === 4 || colorType === 6;
	let animated = false;
	const limit = Math.min(b.byteLength, 256 * 1024);
	let offset = 8 + 12 + readU32BE(b, 8);
	for (let chunks = 0; chunks < 256 && offset + 8 <= limit; chunks++) {
		const chunkLen = readU32BE(b, offset);
		const type = ascii4(b, offset + 4);
		if (type === "tRNS") alpha = true;
		else if (type === "acTL") animated = true;
		else if (type === "IDAT" || type === "IEND") break;
		const next = offset + 12 + chunkLen;
		if (next <= offset || next > b.byteLength) break;
		offset = next;
	}
	return { format: "png", width, height, alpha, animated };
}

function sniffJpeg(b: Uint8Array): ImageHeader | undefined {
	if (b.byteLength < 4 || b[0] !== 0xff || b[1] !== 0xd8) return undefined;
	let pos = 2;
	while (pos + 1 < b.byteLength) {
		if (b[pos] !== 0xff) return undefined;
		while (pos < b.byteLength && b[pos] === 0xff) pos++;
		if (pos >= b.byteLength) return undefined;
		const marker = b[pos++];
		if (marker === 0xd9 || marker === 0xda) return undefined;
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
		if (pos + 2 > b.byteLength) return undefined;
		const segLen = readU16BE(b, pos);
		if (segLen < 2 || pos + segLen > b.byteLength) return undefined;
		if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
			if (segLen < 7) return undefined;
			const height = readU16BE(b, pos + 3);
			const width = readU16BE(b, pos + 5);
			if (width <= 0 || height <= 0) return undefined;
			return { format: "jpeg", width, height, alpha: false, animated: false };
		}
		pos += segLen;
	}
	return undefined;
}

function sniffWebp(b: Uint8Array): ImageHeader | undefined {
	if (b.byteLength < 25) return undefined;
	if (ascii4(b, 0) !== "RIFF" || ascii4(b, 8) !== "WEBP") return undefined;
	const chunk = ascii4(b, 12);
	if (chunk === "VP8 ") {
		if (b.byteLength < 30) return undefined;
		if ((b[20] & 1) !== 0 || b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a) return undefined;
		const width = readU16LE(b, 26) & 0x3fff;
		const height = readU16LE(b, 28) & 0x3fff;
		if (width <= 0 || height <= 0) return undefined;
		return { format: "webp", width, height, alpha: false, animated: false };
	}
	if (chunk === "VP8L") {
		if (b[20] !== 0x2f) return undefined;
		const bits = readU32LE(b, 21);
		const width = (bits & 0x3fff) + 1;
		const height = ((bits >>> 14) & 0x3fff) + 1;
		const alpha = Boolean((bits >>> 28) & 1);
		return { format: "webp", width, height, alpha, animated: false };
	}
	if (chunk === "VP8X") {
		if (b.byteLength < 30) return undefined;
		const flags = b[20];
		const animated = Boolean(flags & 0x02);
		const alpha = Boolean(flags & 0x10);
		const width = (b[24] | (b[25] << 8) | (b[26] << 16)) + 1;
		const height = (b[27] | (b[28] << 8) | (b[29] << 16)) + 1;
		return { format: "webp", width, height, alpha, animated };
	}
	return undefined;
}

function sniffGif(b: Uint8Array): ImageHeader | undefined {
	if (b.byteLength < 13) return undefined;
	const sig = String.fromCharCode(b[0], b[1], b[2], b[3], b[4], b[5]);
	if (sig !== "GIF87a" && sig !== "GIF89a") return undefined;
	const width = readU16LE(b, 6);
	const height = readU16LE(b, 8);
	if (width <= 0 || height <= 0) return undefined;
	let pos = 13;
	if (b[10] & 0x80) pos += 3 * (1 << ((b[10] & 0x07) + 1));
	const skipSubBlocks = () => {
		while (pos < b.byteLength) {
			const n = b[pos++];
			if (n === 0) break;
			pos += n;
		}
	};
	let frames = 0;
	for (let steps = 0; steps < 4096 && pos < b.byteLength && frames < 2; steps++) {
		const tag = b[pos++];
		if (tag === 0x3b) break;
		if (tag === 0x2c) {
			frames++;
			if (frames > 1 || pos + 9 > b.byteLength) break;
			const packed = b[pos + 8];
			pos += 9;
			if (packed & 0x80) pos += 3 * (1 << ((packed & 0x07) + 1));
			if (pos >= b.byteLength) break;
			pos++;
			skipSubBlocks();
		} else if (tag === 0x21) {
			if (pos >= b.byteLength) break;
			pos++;
			skipSubBlocks();
		} else {
			break;
		}
	}
	return { format: "gif", width, height, alpha: true, animated: frames > 1 };
}

/** Pure-Node header sniffer for PNG, JPEG, WebP, and GIF (dimensions, alpha, animation). */
export function sniffImageHeader(buf: Uint8Array): ImageHeader | undefined {
	return sniffPng(buf) ?? sniffJpeg(buf) ?? sniffWebp(buf) ?? sniffGif(buf);
}

/** Decide synchronously whether an image should be transcoded to `width`, or served verbatim. */
export function shouldResize(mime: string, bytes: Uint8Array, width: ThumbWidth): { resize: false } | { resize: true; header: ImageHeader } {
	const base = mime.split(";")[0].trim().toLowerCase();
	if (!base.startsWith("image/") || base.startsWith("image/svg")) return { resize: false };
	if (bytes.byteLength <= THUMB_MIN_BYTES) return { resize: false };
	const header = sniffImageHeader(bytes);
	if (!header || header.animated || header.width <= width) return { resize: false };
	return { resize: true, header };
}

export const thumbCacheDir = (dataDir: string) => path.join(dataDir, "media", "thumbs");

// ---- sandboxed converter helpers -------------------------------------------------------------------

function isFile(p: string): boolean {
	try {
		return fs.statSync(p).isFile();
	} catch {
		return false;
	}
}

function findTool(name: string): string | undefined {
	const bin = process.platform === "win32" ? `${name}.exe` : name;
	return [...(process.env.PATH ?? process.env.Path ?? "").split(path.delimiter), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]
		.filter(Boolean)
		.map((dir) => path.join(dir, bin))
		.find((p) => isFile(p));
}

const SIPS = "/usr/bin/sips";
let toolsChecked = false;
let cwebpBin: string | undefined;
let ffmpegBin: string | undefined;
let sipsBin: string | undefined;
let ffmpegLacksWebp = false;

function converters() {
	if (!toolsChecked) {
		toolsChecked = true;
		cwebpBin = findTool("cwebp");
		ffmpegBin = findTool("ffmpeg");
		sipsBin = process.platform === "darwin" && isFile(SIPS) ? SIPS : undefined;
	}
	return { cwebp: cwebpBin, ffmpeg: ffmpegLacksWebp ? undefined : ffmpegBin, sips: sipsBin };
}

/** Run an image converter behind `helperArgv([tmpDir])` (no network, write limited to `tmpDir`). */
function runConfined(command: string, args: string[], tmpDir: string, timeoutMs = THUMB_CONVERT_TIMEOUT_MS): Promise<{ ok: boolean; stderr: string }> {
	const jail = helperArgv([tmpDir]);
	const env = { ...helperBase(), PATH: helperPath(), TMPDIR: tmpDir, LC_ALL: "C" };
	const child = jail
		? spawn(jail[0], [...jail.slice(1), command, ...args], { cwd: tmpDir, env, stdio: ["ignore", "ignore", "pipe"] })
		: spawn(command, args, { cwd: tmpDir, env, stdio: ["ignore", "ignore", "pipe"] });
	return new Promise((resolve) => {
		let stderr = "";
		child.stderr?.on("data", (d: Buffer) => {
			if (stderr.length < 512) stderr += d.toString("utf8").slice(0, 512 - stderr.length);
		});
		const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
		child.on("error", (e) => {
			clearTimeout(timer);
			resolve({ ok: false, stderr: e.message });
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ ok: code === 0, stderr });
		});
	});
}

const INPUT_EXT: Record<ImageHeader["format"], string> = { png: "png", jpeg: "jpg", webp: "webp", gif: "gif" };
const OUTPUT_MIME: Record<"webp" | "jpg" | "png", string> = { webp: "image/webp", jpg: "image/jpeg", png: "image/png" };

async function convertImage(bytes: Buffer, header: ImageHeader, width: ThumbWidth): Promise<{ ext: "webp" | "jpg" | "png"; mime: string; bytes: Buffer } | undefined> {
	const tools = converters();
	if (!tools.cwebp && !tools.ffmpeg && !tools.sips) return undefined;

	const rawDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pine-thumb-"));
	const tmpDir = fs.realpathSync(rawDir);
	try {
		const input = path.join(tmpDir, `in.${INPUT_EXT[header.format]}`);
		await fs.promises.writeFile(input, bytes, { mode: 0o600 });

		const readOut = async (file: string, ext: "webp" | "jpg" | "png") => {
			try {
				const out = await fs.promises.readFile(file);
				if (out.byteLength > 0) return { ext, mime: OUTPUT_MIME[ext], bytes: out };
			} catch {
				// missing or unreadable
			}
			return undefined;
		};

		// 1. Prefer cwebp -> WebP (fast, handles opaque + alpha, preserves ICC & EXIF orientation).
		if (tools.cwebp && header.format !== "gif") {
			const outWebp = path.join(tmpDir, "out.webp");
			const res = await runConfined(tools.cwebp, ["-quiet", "-q", "82", "-metadata", "icc,exif", "-resize", String(width), "0", input, "-o", outWebp], tmpDir);
			if (res.ok) {
				const got = await readOut(outWebp, "webp");
				if (got) return got;
			}
		}

		// 2. Next prefer ffmpeg (libwebp) -> WebP (also handles static GIFs).
		if (tools.ffmpeg) {
			const outWebp = path.join(tmpDir, "out-ff.webp");
			const res = await runConfined(tools.ffmpeg, ["-loglevel", "error", "-y", "-i", input, "-frames:v", "1", "-vf", `scale=${width}:-1`, "-c:v", "libwebp", "-quality", "82", outWebp], tmpDir);
			if (res.ok) {
				const got = await readOut(outWebp, "webp");
				if (got) return got;
			} else if (/unknown encoder|libwebp/i.test(res.stderr)) {
				ffmpegLacksWebp = true;
			}
		}

		// 3. macOS fallback: /usr/bin/sips -> JPEG q82 if opaque, PNG if alpha.
		if (tools.sips) {
			const ext: "jpg" | "png" = header.alpha ? "png" : "jpg";
			const outFile = path.join(tmpDir, `out.${ext}`);
			const args = header.alpha
				? ["--resampleWidth", String(width), "-s", "format", "png", input, "--out", outFile]
				: ["--resampleWidth", String(width), "-s", "format", "jpeg", "-s", "formatOptions", "82", input, "--out", outFile];
			const res = await runConfined(tools.sips, args, tmpDir);
			if (res.ok) {
				const got = await readOut(outFile, ext);
				if (got) return got;
			}
		}
		return undefined;
	} finally {
		await fs.promises.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
	}
}

// ---- bounded disk cache & pruning ------------------------------------------------------------------

/**
 * Enforce age and total-byte caps on `<dataDir>/media/thumbs/`.
 * Evicts stale temp files, expired entries (`mtimeMs < now - maxAgeMs`), and oldest entries
 * first until total bytes fit within `maxBytes`. Never follows symlinks.
 */
export async function pruneThumbCache(
	dataDir: string,
	opts: { maxBytes?: number; maxAgeMs?: number; now?: number } = {},
): Promise<{ removed: number; bytes: number }> {
	const dir = thumbCacheDir(dataDir);
	const maxBytes = opts.maxBytes ?? THUMB_CACHE_MAX_BYTES;
	const maxAgeMs = opts.maxAgeMs ?? THUMB_CACHE_MAX_AGE_MS;
	const now = opts.now ?? Date.now();
	let names: string[];
	try {
		names = await fs.promises.readdir(dir);
	} catch {
		return { removed: 0, bytes: 0 };
	}

	let removed = 0;
	let removedBytes = 0;
	const kept: Array<{ file: string; size: number; mtimeMs: number }> = [];

	const unlink = async (file: string, size: number) => {
		try {
			await fs.promises.unlink(file);
			removed++;
			removedBytes += size;
		} catch {
			// gone meanwhile
		}
	};

	for (const name of names) {
		const file = path.join(dir, name);
		let st: fs.Stats;
		try {
			st = await fs.promises.lstat(file);
		} catch {
			continue;
		}
		if (!st.isFile()) {
			if (st.isSymbolicLink()) await unlink(file, 0);
			continue;
		}
		if (name.endsWith(".tmp")) {
			if (now - st.mtimeMs > TOUCH_INTERVAL_MS) await unlink(file, st.size);
			continue;
		}
		if (maxAgeMs > 0 && now - st.mtimeMs > maxAgeMs) {
			await unlink(file, st.size);
			continue;
		}
		kept.push({ file, size: st.size, mtimeMs: st.mtimeMs });
	}

	let total = kept.reduce((sum, e) => sum + e.size, 0);
	if (maxBytes >= 0 && total > maxBytes) {
		kept.sort((a, b) => a.mtimeMs - b.mtimeMs);
		for (const entry of kept) {
			if (total <= maxBytes) break;
			await unlink(entry.file, entry.size);
			total -= entry.size;
		}
	}

	return { removed, bytes: removedBytes };
}

let tempCounter = 0;

/**
 * Bounded, content-addressed thumbnail cache with in-flight deduplication and concurrency limit.
 * Never throws on transcode or cache errors: falls back to the original bytes gracefully.
 */
export class MediaThumbs {
	private readonly dataDir: string;
	private readonly maxConcurrency: number;
	private readonly inFlight = new Map<string, Promise<Picture>>();
	private readonly waiters: Array<() => void> = [];
	private active = 0;
	private writesSincePrune = 0;
	private pruning = false;

	constructor(dataDir: string, opts: { maxConcurrency?: number } = {}) {
		this.dataDir = dataDir;
		this.maxConcurrency = Math.max(1, opts.maxConcurrency ?? THUMB_MAX_CONCURRENCY);
	}

	/** Return a resized variant for `width`, or `pic` unchanged when resizing is skipped or fails. */
	async variant(pic: Picture, width: ThumbWidth): Promise<Picture> {
		const check = shouldResize(pic.mime, pic.bytes, width);
		if (!check.resize) return pic;

		const hash = crypto.createHash("sha256").update(pic.bytes).digest("hex");
		const key = `${hash}:${width}`;
		const running = this.inFlight.get(key);
		if (running) return running;

		const job = this.resolveVariant(pic, check.header, hash, width).finally(() => {
			if (this.inFlight.get(key) === job) this.inFlight.delete(key);
		});
		this.inFlight.set(key, job);
		return job;
	}

	private async resolveVariant(pic: Picture, header: ImageHeader, hash: string, width: ThumbWidth): Promise<Picture> {
		const dir = thumbCacheDir(this.dataDir);
		const exts: ReadonlyArray<"webp" | "jpg" | "png"> = header.alpha ? ["webp", "png", "jpg"] : ["webp", "jpg", "png"];

		for (const ext of exts) {
			const cachedPath = path.join(dir, `${hash}-${width}.${ext}`);
			try {
				const st = await fs.promises.lstat(cachedPath);
				if (!st.isFile()) continue;
				const bytes = await fs.promises.readFile(cachedPath);
				if (bytes.byteLength > 0 && bytes.byteLength < pic.bytes.byteLength) {
					if (Date.now() - st.mtimeMs > TOUCH_INTERVAL_MS) {
						const now = new Date();
						void fs.promises.utimes(cachedPath, now, now).catch(() => {});
					}
					return { mime: OUTPUT_MIME[ext], bytes };
				}
			} catch {
				// cache miss
			}
		}

		await this.acquire();
		try {
			const made = await convertImage(pic.bytes, header, width);
			if (!made || made.bytes.byteLength >= pic.bytes.byteLength) return pic;
			await this.storeCache(dir, `${hash}-${width}.${made.ext}`, made.bytes);
			return { mime: made.mime, bytes: made.bytes };
		} catch {
			return pic;
		} finally {
			this.release();
		}
	}

	private async storeCache(dir: string, filename: string, bytes: Buffer): Promise<void> {
		try {
			await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
			const dest = path.join(dir, filename);
			const tmp = path.join(dir, `${filename}.${process.pid}.${++tempCounter}.tmp`);
			await fs.promises.writeFile(tmp, bytes, { mode: 0o600 });
			await fs.promises.rename(tmp, dest).catch(async () => {
				await fs.promises.unlink(tmp).catch(() => {});
			});
			this.writesSincePrune++;
			if (this.writesSincePrune >= PRUNE_EVERY_WRITES && !this.pruning) {
				this.writesSincePrune = 0;
				this.pruning = true;
				void pruneThumbCache(this.dataDir)
					.catch(() => {})
					.finally(() => {
						this.pruning = false;
					});
			}
		} catch {
			// cache write failure is non-fatal
		}
	}

	private acquire(): Promise<void> {
		if (this.active < this.maxConcurrency) {
			this.active++;
			return Promise.resolve();
		}
		return new Promise((resolve) => {
			this.waiters.push(() => {
				this.active++;
				resolve();
			});
		});
	}

	private release(): void {
		this.active = Math.max(0, this.active - 1);
		const next = this.waiters.shift();
		if (next) next();
	}
}
