import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import zlib from "node:zlib";

// Minimal ZIP archive writer on Node's built-in zlib, for downloading folders and multi-file
// selections over the control API without adding an archive dependency. Uses standard 32-bit ZIP
// headers with the UTF-8 filename flag (bit 11) and Unix mode bits so macOS Archive Utility,
// Windows Explorer, and `unzip` all extract Unicode names and empty directories cleanly.

export interface ZipEntry {
	/** Archive path using `/` separators; directories end with `/`. */
	name: string;
	dir?: boolean;
	/** File on disk to read when streaming this entry (for files). */
	filePath?: string;
	/** In-memory bytes when not backed by a file on disk. */
	data?: Buffer;
	mtime?: Date;
}

/** Extensions that are already compressed: storing them saves CPU over the tunnel with no size cost. */
const STORED_EXT = /\.(?:zip|gz|tgz|bz2|xz|zst|7z|rar|png|jpe?g|gif|webp|avif|heic|mp4|m4v|mov|mkv|webm|mp3|m4a|aac|ogg|opus|flac|pdf|woff2?)$/i;

const UTF8_FLAG = 0x0800;

/** Normalize and validate an archive entry name so nothing inside a zip can climb out on extraction. */
export function cleanZipName(raw: string, dir = false): string {
	const parts = raw.replace(/\\/g, "/").split("/").filter((p) => p && p !== ".");
	if (!parts.length || parts.some((p) => p === ".." || p.includes("\0")) || /^[A-Za-z]:/.test(parts[0])) throw new Error(`invalid archive entry name: ${raw}`);
	const joined = parts.join("/");
	return dir ? `${joined}/` : joined;
}

/** DOS time and date bit-fields clamped to ZIP's representable range (1980–2107). */
function dosDateTime(date?: Date): { time: number; dosDate: number } {
	const d = date && Number.isFinite(date.getTime()) ? date : new Date();
	const year = Math.min(2107, Math.max(1980, d.getFullYear()));
	const month = d.getMonth() + 1;
	const day = d.getDate();
	const hours = d.getHours();
	const minutes = d.getMinutes();
	const seconds = Math.floor(d.getSeconds() / 2);
	return {
		time: ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | (seconds & 0x1f),
		dosDate: (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f),
	};
}

function deflateRaw(raw: Buffer): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		zlib.deflateRaw(raw, { level: 6 }, (err, out) => (err ? reject(err) : resolve(out)));
	});
}

const MAX_ZIP_BYTES = 100 * 1024 * 1024;

async function readZipFile(filePath: string, remaining: number, signal?: AbortSignal): Promise<Buffer> {
	// The selection may have changed since it was listed. Don't block a worker opening a pipe.
	const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
	const fh = await fs.open(filePath, flags);
	try {
		const st = await fh.stat();
		if (!st.isFile()) throw new Error(`not a regular file: ${filePath}`);
		if (st.size > remaining) throw new Error("archive exceeds maximum download size");
		if (signal?.aborted) throw new Error("download aborted");
		const buf = Buffer.allocUnsafe(st.size);
		let read = 0;
		while (read < st.size) {
			const r = await fh.read(buf, read, Math.min(st.size - read, 1024 * 1024), read);
			if (signal?.aborted) throw new Error("download aborted");
			if (r.bytesRead === 0) throw new Error(`unexpected EOF during ZIP download: read ${read} of ${st.size} bytes`);
			read += r.bytesRead;
		}
		return buf;
	} finally {
		await fh.close();
	}
}

/**
 * Stream a ZIP archive of `entries`, emitting chunks via `emit` one file at a time so large
 * selections do not buffer the whole archive in memory. Stops early if `signal` aborts.
 */
export async function writeZip(entries: ZipEntry[], emit: (chunk: Buffer) => Promise<void> | void, signal?: AbortSignal, maxBytes = MAX_ZIP_BYTES): Promise<void> {
	if (entries.length > 0xffff) throw new Error("too many entries for a ZIP archive");
	const central: Buffer[] = [];
	let offset = 0;
	let totalRaw = 0;

	const push = async (chunk: Buffer) => {
		if (signal?.aborted) throw new Error("download aborted");
		await emit(chunk);
		offset += chunk.length;
	};

	for (const entry of entries) {
		if (signal?.aborted) throw new Error("download aborted");
		const dir = Boolean(entry.dir);
		const name = cleanZipName(entry.name, dir);
		const nameBuf = Buffer.from(name, "utf8");
		const { time, dosDate } = dosDateTime(entry.mtime);

		let raw: Buffer;
		if (dir) raw = Buffer.alloc(0);
		else if (entry.data !== undefined) {
			if (entry.data.length > maxBytes - totalRaw) throw new Error("archive exceeds maximum download size");
			raw = entry.data;
		} else if (entry.filePath !== undefined) raw = await readZipFile(entry.filePath, maxBytes - totalRaw, signal);
		else raw = Buffer.alloc(0);
		totalRaw += raw.length;

		const crc = raw.length ? zlib.crc32(raw) >>> 0 : 0;
		let method = 0;
		let body = raw;
		if (!dir && raw.length > 0 && !STORED_EXT.test(name)) {
			const deflated = await deflateRaw(raw);
			if (deflated.length < raw.length) {
				method = 8;
				body = deflated;
			}
		}

		const localOffset = offset;
		const local = Buffer.alloc(30 + nameBuf.length);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(UTF8_FLAG, 6);
		local.writeUInt16LE(method, 8);
		local.writeUInt16LE(time, 10);
		local.writeUInt16LE(dosDate, 12);
		local.writeUInt32LE(crc, 14);
		local.writeUInt32LE(body.length, 18);
		local.writeUInt32LE(raw.length, 22);
		local.writeUInt16LE(nameBuf.length, 26);
		local.writeUInt16LE(0, 28);
		nameBuf.copy(local, 30);

		await push(local);
		if (body.length) await push(body);

		const cd = Buffer.alloc(46 + nameBuf.length);
		cd.writeUInt32LE(0x02014b50, 0);
		cd.writeUInt16LE((3 << 8) | 20, 4); // Unix + ZIP 2.0
		cd.writeUInt16LE(20, 6);
		cd.writeUInt16LE(UTF8_FLAG, 8);
		cd.writeUInt16LE(method, 10);
		cd.writeUInt16LE(time, 12);
		cd.writeUInt16LE(dosDate, 14);
		cd.writeUInt32LE(crc, 16);
		cd.writeUInt32LE(body.length, 20);
		cd.writeUInt32LE(raw.length, 24);
		cd.writeUInt16LE(nameBuf.length, 28);
		cd.writeUInt16LE(0, 30);
		cd.writeUInt16LE(0, 32);
		cd.writeUInt16LE(0, 34);
		cd.writeUInt16LE(0, 36);
		// Unix permissions in high 16 bits + DOS directory attribute in low byte.
		cd.writeUInt32LE(dir ? ((0o040755 << 16) | 0x10) >>> 0 : (0o100644 << 16) >>> 0, 38);
		cd.writeUInt32LE(localOffset, 42);
		nameBuf.copy(cd, 46);
		central.push(cd);
	}

	const cdOffset = offset;
	let cdSize = 0;
	for (const rec of central) {
		await push(rec);
		cdSize += rec.length;
	}

	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(0, 4);
	eocd.writeUInt16LE(0, 6);
	eocd.writeUInt16LE(entries.length, 8);
	eocd.writeUInt16LE(entries.length, 10);
	eocd.writeUInt32LE(cdSize, 12);
	eocd.writeUInt32LE(cdOffset, 16);
	eocd.writeUInt16LE(0, 20);
	await push(eocd);
}

/** Build a ZIP archive in memory (handy for tests). */
export async function zipBuffer(entries: ZipEntry[]): Promise<Buffer> {
	const chunks: Buffer[] = [];
	await writeZip(entries, (c) => void chunks.push(c));
	return Buffer.concat(chunks);
}
