import { once } from "node:events";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import zlib from "node:zlib";

// Minimal ZIP archive writer on Node's built-in zlib, for downloading folders and multi-file
// selections over the control API without adding an archive dependency. Uses UTF-8 filenames
// (bit 11), Unix mode bits, streaming data descriptors (bit 3) for large files, and automatic
// ZIP64 headers when entry counts, file sizes, or offsets exceed 32-bit limits.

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
const DATA_DESC_FLAG = 0x0008;
const STREAM_THRESHOLD = 1024 * 1024;
const STREAM_CHUNK = 256 * 1024;
const ZIP64_LIMIT = 0xffffffff;
const ZIP64_STREAM_THRESHOLD = 0xf0000000;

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

async function readSmallFile(fh: fs.FileHandle, size: number, signal?: AbortSignal): Promise<Buffer> {
	if (signal?.aborted) throw new Error("download aborted");
	const buf = Buffer.allocUnsafe(size);
	let read = 0;
	while (read < size) {
		const r = await fh.read(buf, read, Math.min(size - read, STREAM_CHUNK), read);
		if (signal?.aborted) throw new Error("download aborted");
		if (r.bytesRead === 0) throw new Error(`unexpected EOF during ZIP download: read ${read} of ${size} bytes`);
		read += r.bytesRead;
	}
	return buf;
}

function zip64Extra(uncomp?: number, comp?: number, localOffset?: number): Buffer {
	const values: number[] = [];
	if (uncomp !== undefined) values.push(uncomp);
	if (comp !== undefined) values.push(comp);
	if (localOffset !== undefined) values.push(localOffset);
	if (!values.length) return Buffer.alloc(0);
	const out = Buffer.alloc(4 + values.length * 8);
	out.writeUInt16LE(0x0001, 0);
	out.writeUInt16LE(values.length * 8, 2);
	for (let i = 0; i < values.length; i++) out.writeBigUInt64LE(BigInt(values[i]), 4 + i * 8);
	return out;
}

/**
 * Stream a ZIP archive of `entries`, emitting chunks via `emit` without buffering large files or
 * the full archive in memory. Stops early if `signal` aborts.
 */
export async function writeZip(entries: ZipEntry[], emit: (chunk: Buffer) => Promise<void> | void, signal?: AbortSignal, maxBytes = Number.POSITIVE_INFINITY): Promise<void> {
	const central: Buffer[] = [];
	let offset = 0;
	let totalRaw = 0;

	const push = async (chunk: Buffer) => {
		if (signal?.aborted) throw new Error("download aborted");
		await emit(chunk);
		offset += chunk.length;
	};

	const openFlags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);

	for (const entry of entries) {
		if (signal?.aborted) throw new Error("download aborted");
		const dir = Boolean(entry.dir);
		const name = cleanZipName(entry.name, dir);
		const nameBuf = Buffer.from(name, "utf8");
		const { time, dosDate } = dosDateTime(entry.mtime);
		const localOffset = offset;

		let flags = UTF8_FLAG;
		let method = 0;
		let crc = 0;
		let compSize = 0;
		let uncompSize = 0;
		let zip64Sizes = false;

		if (dir || entry.data !== undefined || entry.filePath === undefined) {
			const raw = dir ? Buffer.alloc(0) : (entry.data ?? Buffer.alloc(0));
			if (raw.length > maxBytes - totalRaw) throw new Error("archive exceeds maximum download size");
			totalRaw += raw.length;
			crc = raw.length ? zlib.crc32(raw) >>> 0 : 0;
			let body = raw;
			if (!dir && raw.length > 0 && !STORED_EXT.test(name)) {
				const deflated = await deflateRaw(raw);
				if (deflated.length < raw.length) {
					method = 8;
					body = deflated;
				}
			}
			compSize = body.length;
			uncompSize = raw.length;
			zip64Sizes = compSize >= ZIP64_LIMIT || uncompSize >= ZIP64_LIMIT;
			const extra = zip64Sizes ? zip64Extra(uncompSize, compSize) : Buffer.alloc(0);
			const local = Buffer.alloc(30 + nameBuf.length + extra.length);
			local.writeUInt32LE(0x04034b50, 0);
			local.writeUInt16LE(zip64Sizes ? 45 : 20, 4);
			local.writeUInt16LE(flags, 6);
			local.writeUInt16LE(method, 8);
			local.writeUInt16LE(time, 10);
			local.writeUInt16LE(dosDate, 12);
			local.writeUInt32LE(crc, 14);
			local.writeUInt32LE(zip64Sizes ? ZIP64_LIMIT : compSize, 18);
			local.writeUInt32LE(zip64Sizes ? ZIP64_LIMIT : uncompSize, 22);
			local.writeUInt16LE(nameBuf.length, 26);
			local.writeUInt16LE(extra.length, 28);
			nameBuf.copy(local, 30);
			if (extra.length) extra.copy(local, 30 + nameBuf.length);
			await push(local);
			if (body.length) await push(body);
		} else {
			// The selection may have changed since it was listed. Don't block a worker opening a pipe.
			const fh = await fs.open(entry.filePath, openFlags);
			try {
				const st = await fh.stat();
				if (!st.isFile()) throw new Error(`not a regular file: ${entry.filePath}`);
				if (st.size > maxBytes - totalRaw) throw new Error("archive exceeds maximum download size");
				if (st.size <= STREAM_THRESHOLD) {
					const raw = await readSmallFile(fh, st.size, signal);
					totalRaw += raw.length;
					crc = raw.length ? zlib.crc32(raw) >>> 0 : 0;
					let body = raw;
					if (raw.length > 0 && !STORED_EXT.test(name)) {
						const deflated = await deflateRaw(raw);
						if (deflated.length < raw.length) {
							method = 8;
							body = deflated;
						}
					}
					compSize = body.length;
					uncompSize = raw.length;
					const local = Buffer.alloc(30 + nameBuf.length);
					local.writeUInt32LE(0x04034b50, 0);
					local.writeUInt16LE(20, 4);
					local.writeUInt16LE(flags, 6);
					local.writeUInt16LE(method, 8);
					local.writeUInt16LE(time, 10);
					local.writeUInt16LE(dosDate, 12);
					local.writeUInt32LE(crc, 14);
					local.writeUInt32LE(compSize, 18);
					local.writeUInt32LE(uncompSize, 22);
					local.writeUInt16LE(nameBuf.length, 26);
					local.writeUInt16LE(0, 28);
					nameBuf.copy(local, 30);
					await push(local);
					if (body.length) await push(body);
				} else {
					flags = UTF8_FLAG | DATA_DESC_FLAG;
					method = STORED_EXT.test(name) ? 0 : 8;
					zip64Sizes = st.size >= ZIP64_STREAM_THRESHOLD;
					const localExtra = zip64Sizes ? zip64Extra(0, 0) : Buffer.alloc(0);
					const local = Buffer.alloc(30 + nameBuf.length + localExtra.length);
					local.writeUInt32LE(0x04034b50, 0);
					local.writeUInt16LE(zip64Sizes ? 45 : 20, 4);
					local.writeUInt16LE(flags, 6);
					local.writeUInt16LE(method, 8);
					local.writeUInt16LE(time, 10);
					local.writeUInt16LE(dosDate, 12);
					local.writeUInt32LE(0, 14);
					local.writeUInt32LE(0, 18);
					local.writeUInt32LE(0, 22);
					local.writeUInt16LE(nameBuf.length, 26);
					local.writeUInt16LE(localExtra.length, 28);
					nameBuf.copy(local, 30);
					if (localExtra.length) localExtra.copy(local, 30 + nameBuf.length);
					await push(local);

					if (method === 0) {
						const buf = Buffer.allocUnsafe(STREAM_CHUNK);
						let pos = 0;
						while (pos < st.size) {
							if (signal?.aborted) throw new Error("download aborted");
							const r = await fh.read(buf, 0, Math.min(STREAM_CHUNK, st.size - pos), pos);
							if (r.bytesRead === 0) throw new Error(`unexpected EOF during ZIP download: read ${pos} of ${st.size} bytes`);
							const slice = Buffer.from(buf.subarray(0, r.bytesRead));
							crc = zlib.crc32(slice, crc) >>> 0;
							uncompSize += slice.length;
							compSize += slice.length;
							pos += slice.length;
							await push(slice);
						}
					} else {
						const deflater = zlib.createDeflateRaw({ level: 6 });
						const feed = (async () => {
							try {
								const buf = Buffer.allocUnsafe(STREAM_CHUNK);
								let pos = 0;
								while (pos < st.size) {
									if (signal?.aborted || deflater.destroyed) throw new Error("download aborted");
									const r = await fh.read(buf, 0, Math.min(STREAM_CHUNK, st.size - pos), pos);
									if (r.bytesRead === 0) throw new Error(`unexpected EOF during ZIP download: read ${pos} of ${st.size} bytes`);
									const slice = Buffer.from(buf.subarray(0, r.bytesRead));
									crc = zlib.crc32(slice, crc) >>> 0;
									uncompSize += slice.length;
									pos += slice.length;
									if (!deflater.write(slice)) await once(deflater, "drain", signal ? { signal } : undefined);
								}
								deflater.end();
							} catch (err) {
								deflater.destroy(err instanceof Error ? err : new Error(String(err)));
								throw err;
							}
						})();
						feed.catch(() => {});
						try {
							for await (const out of deflater) {
								const chunk = out as Buffer;
								compSize += chunk.length;
								await push(chunk);
							}
						} finally {
							if (!deflater.destroyed) deflater.destroy();
						}
						await feed;
					}
					totalRaw += uncompSize;

					const desc = Buffer.alloc(zip64Sizes ? 24 : 16);
					desc.writeUInt32LE(0x08074b50, 0);
					desc.writeUInt32LE(crc, 4);
					if (zip64Sizes) {
						desc.writeBigUInt64LE(BigInt(compSize), 8);
						desc.writeBigUInt64LE(BigInt(uncompSize), 16);
					} else {
						desc.writeUInt32LE(compSize, 8);
						desc.writeUInt32LE(uncompSize, 12);
					}
					await push(desc);
				}
			} finally {
				await fh.close();
			}
		}

		const needUncomp64 = zip64Sizes || uncompSize >= ZIP64_LIMIT;
		const needComp64 = zip64Sizes || compSize >= ZIP64_LIMIT;
		const needOffset64 = localOffset >= ZIP64_LIMIT;
		const cdExtra = zip64Extra(needUncomp64 ? uncompSize : undefined, needComp64 ? compSize : undefined, needOffset64 ? localOffset : undefined);
		const versionNeeded = cdExtra.length ? 45 : 20;

		const cd = Buffer.alloc(46 + nameBuf.length + cdExtra.length);
		cd.writeUInt32LE(0x02014b50, 0);
		cd.writeUInt16LE((3 << 8) | versionNeeded, 4);
		cd.writeUInt16LE(versionNeeded, 6);
		cd.writeUInt16LE(flags, 8);
		cd.writeUInt16LE(method, 10);
		cd.writeUInt16LE(time, 12);
		cd.writeUInt16LE(dosDate, 14);
		cd.writeUInt32LE(crc, 16);
		cd.writeUInt32LE(needComp64 ? ZIP64_LIMIT : compSize, 20);
		cd.writeUInt32LE(needUncomp64 ? ZIP64_LIMIT : uncompSize, 24);
		cd.writeUInt16LE(nameBuf.length, 28);
		cd.writeUInt16LE(cdExtra.length, 30);
		cd.writeUInt16LE(0, 32);
		cd.writeUInt16LE(0, 34);
		cd.writeUInt16LE(0, 36);
		// Unix permissions in high 16 bits + DOS directory attribute in low byte.
		cd.writeUInt32LE(dir ? ((0o040755 << 16) | 0x10) >>> 0 : (0o100644 << 16) >>> 0, 38);
		cd.writeUInt32LE(needOffset64 ? ZIP64_LIMIT : localOffset, 42);
		nameBuf.copy(cd, 46);
		if (cdExtra.length) cdExtra.copy(cd, 46 + nameBuf.length);
		central.push(cd);
	}

	const cdOffset = offset;
	let cdSize = 0;
	for (const rec of central) {
		await push(rec);
		cdSize += rec.length;
	}

	if (entries.length >= 0xffff || cdSize >= ZIP64_LIMIT || cdOffset >= ZIP64_LIMIT) {
		const zip64EocdOffset = offset;
		const zip64Eocd = Buffer.alloc(56);
		zip64Eocd.writeUInt32LE(0x06064b50, 0);
		zip64Eocd.writeBigUInt64LE(44n, 4);
		zip64Eocd.writeUInt16LE((3 << 8) | 45, 12);
		zip64Eocd.writeUInt16LE(45, 14);
		zip64Eocd.writeUInt32LE(0, 16);
		zip64Eocd.writeUInt32LE(0, 20);
		zip64Eocd.writeBigUInt64LE(BigInt(entries.length), 24);
		zip64Eocd.writeBigUInt64LE(BigInt(entries.length), 32);
		zip64Eocd.writeBigUInt64LE(BigInt(cdSize), 40);
		zip64Eocd.writeBigUInt64LE(BigInt(cdOffset), 48);
		await push(zip64Eocd);

		const locator = Buffer.alloc(20);
		locator.writeUInt32LE(0x07064b50, 0);
		locator.writeUInt32LE(0, 4);
		locator.writeBigUInt64LE(BigInt(zip64EocdOffset), 8);
		locator.writeUInt32LE(1, 16);
		await push(locator);
	}

	const eocd = Buffer.alloc(22);
	eocd.writeUInt32LE(0x06054b50, 0);
	eocd.writeUInt16LE(0, 4);
	eocd.writeUInt16LE(0, 6);
	eocd.writeUInt16LE(Math.min(entries.length, 0xffff), 8);
	eocd.writeUInt16LE(Math.min(entries.length, 0xffff), 10);
	eocd.writeUInt32LE(Math.min(cdSize, ZIP64_LIMIT), 12);
	eocd.writeUInt32LE(Math.min(cdOffset, ZIP64_LIMIT), 16);
	eocd.writeUInt16LE(0, 20);
	await push(eocd);
}

/** Build a ZIP archive in memory (handy for tests). */
export async function zipBuffer(entries: ZipEntry[]): Promise<Buffer> {
	const chunks: Buffer[] = [];
	await writeZip(entries, (c) => void chunks.push(c));
	return Buffer.concat(chunks);
}
