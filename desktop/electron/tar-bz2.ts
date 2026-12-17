// Pure-TypeScript streaming BZip2 decoder and POSIX/PAX/GNU tar extractor for Node.js (ADR 0012).
//
// Avoids shelling out to OS `tar` binaries (Windows 10 `tar.exe` lacks libbz2, and subprocess
// listing cannot guard against hardlinks/symlinks/globs). Only extracts regular files whose
// stripped relative path is explicitly allow-listed, enforces an unpacked byte cap in streaming,
// and rejects path traversal, symlinks, hardlinks, and truncated or corrupted streams.
import fs from "node:fs";
import path from "node:path";

const CRC32_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let i = 0; i < 256; i++) {
		let c = i << 24;
		for (let k = 0; k < 8; k++) {
			c = c & 0x80000000 ? ((c << 1) ^ 0x04c11db7) >>> 0 : (c << 1) >>> 0;
		}
		table[i] = c >>> 0;
	}
	return table;
})();

const MAX_GROUPS = 6;
const MAX_ALPHA_SIZE = 258;
const MAX_CODE_LEN = 20;
const RUNA = 0;
const RUNB = 1;
const GROUP_SIZE = 50;
const MAX_SELECTORS = 2 + Math.floor(900_000 / GROUP_SIZE);

class BitReader {
	private readonly buf: Uint8Array;
	private pos = 0;
	private bitBuf = 0;
	private bitCount = 0;

	constructor(buf: Uint8Array) {
		this.buf = buf;
	}

	get bytePos(): number {
		return this.pos;
	}

	get length(): number {
		return this.buf.length;
	}

	hasMoreBytes(): boolean {
		return this.pos < this.buf.length || this.bitCount >= 8;
	}

	alignToByte(): void {
		const discard = this.bitCount & 7;
		if (discard > 0) {
			this.bitCount -= discard;
		}
	}

	readBits(n: number): number {
		while (this.bitCount < n) {
			if (this.pos >= this.buf.length) {
				throw new Error("Unexpected end of bzip2 stream.");
			}
			this.bitBuf = ((this.bitBuf << 8) | this.buf[this.pos++]) >>> 0;
			this.bitCount += 8;
		}
		this.bitCount -= n;
		return (this.bitBuf >>> this.bitCount) & ((1 << n) - 1);
	}

	readBit(): number {
		if (this.bitCount === 0) {
			if (this.pos >= this.buf.length) {
				throw new Error("Unexpected end of bzip2 stream.");
			}
			this.bitBuf = this.buf[this.pos++];
			this.bitCount = 8;
		}
		this.bitCount -= 1;
		return (this.bitBuf >>> this.bitCount) & 1;
	}

	readUInt32(): number {
		const hi = this.readBits(16);
		const lo = this.readBits(16);
		return ((hi << 16) | lo) >>> 0;
	}
}

/**
 * Decode a single- or multi-stream BZip2 buffer, invoking `onChunk` with decoded slices.
 * Verifies every block CRC and combined stream CRC. Yields to the event loop between blocks
 * when `yieldFn` is provided so Electron's main process remains responsive and cancellable.
 */
export async function decodeBzip2(
	compressed: Uint8Array,
	onChunk: (chunk: Uint8Array) => void,
	shouldCancel?: () => boolean,
	yieldBetweenBlocks = false,
): Promise<void> {
	const reader = new BitReader(compressed);
	let decodedAnyStream = false;

	while (reader.hasMoreBytes()) {
		if (shouldCancel?.()) throw new Error("cancelled");
		const b0 = reader.readBits(8);
		const b1 = reader.readBits(8);
		const b2 = reader.readBits(8);
		const b3 = reader.readBits(8);
		if (b0 !== 0x42 || b1 !== 0x5a || b2 !== 0x68 || b3 < 0x31 || b3 > 0x39) {
			throw new Error("Invalid bzip2 stream header.");
		}
		decodedAnyStream = true;
		const blockSize100k = b3 - 0x30;
		const maxBlockSize = blockSize100k * 100_000;
		const tt = new Int32Array(maxBlockSize);
		const outBuf = new Uint8Array(65_536);
		let combinedCrc = 0;

		while (true) {
			if (shouldCancel?.()) throw new Error("cancelled");
			if (yieldBetweenBlocks) {
				await new Promise<void>((resolve) => setImmediate(resolve));
				if (shouldCancel?.()) throw new Error("cancelled");
			}
			const mHi = reader.readBits(24);
			const mLo = reader.readBits(24);

			// End-of-stream magic: 0x177245385090
			if (mHi === 0x177245 && mLo === 0x385090) {
				const storedCombinedCrc = reader.readUInt32();
				if (storedCombinedCrc !== (combinedCrc >>> 0)) {
					throw new Error("BZip2 stream CRC mismatch.");
				}
				reader.alignToByte();
				break;
			}

			// Block header magic: 0x314159265359
			if (mHi !== 0x314159 || mLo !== 0x265359) {
				throw new Error("Invalid bzip2 block header.");
			}

			const storedBlockCrc = reader.readUInt32();
			const randomised = reader.readBit();
			if (randomised !== 0) {
				throw new Error("Unsupported randomised bzip2 block.");
			}
			const origPtr = reader.readBits(24);

			// Symbol map (16x16 bitmap -> seqToUnseq).
			const inUse16 = reader.readBits(16);
			const seqToUnseq = new Uint8Array(256);
			let nInUse = 0;
			for (let i = 0; i < 16; i++) {
				if ((inUse16 & (1 << (15 - i))) !== 0) {
					const bits = reader.readBits(16);
					for (let j = 0; j < 16; j++) {
						if ((bits & (1 << (15 - j))) !== 0) {
							seqToUnseq[nInUse++] = i * 16 + j;
						}
					}
				}
			}
			if (nInUse === 0) throw new Error("Corrupt bzip2 symbol table.");
			const alphaSize = nInUse + 2;
			const eob = nInUse + 1;

			// Huffman groups and selectors.
			const nGroups = reader.readBits(3);
			if (nGroups < 2 || nGroups > MAX_GROUPS) throw new Error("Invalid bzip2 Huffman group count.");
			const nSelectors = reader.readBits(15);
			if (nSelectors < 1 || nSelectors > MAX_SELECTORS) throw new Error("Invalid bzip2 selector count.");

			const selectorMtf = new Uint8Array(nSelectors);
			for (let i = 0; i < nSelectors; i++) {
				let j = 0;
				while (reader.readBit() === 1) {
					j++;
					if (j >= nGroups) throw new Error("Invalid bzip2 selector MTF value.");
				}
				selectorMtf[i] = j;
			}

			const posMtf = new Uint8Array(nGroups);
			for (let i = 0; i < nGroups; i++) posMtf[i] = i;
			const selector = new Uint8Array(nSelectors);
			for (let i = 0; i < nSelectors; i++) {
				const v = selectorMtf[i];
				const tmp = posMtf[v];
				for (let k = v; k > 0; k--) posMtf[k] = posMtf[k - 1];
				posMtf[0] = tmp;
				selector[i] = tmp;
			}

			// Canonical Huffman tables per group.
			const limit: Int32Array[] = [];
			const base: Int32Array[] = [];
			const perm: Int32Array[] = [];
			const minLens = new Int32Array(nGroups);

			for (let t = 0; t < nGroups; t++) {
				const lens = new Int32Array(alphaSize);
				let curr = reader.readBits(5);
				for (let i = 0; i < alphaSize; i++) {
					while (reader.readBit() === 1) {
						curr += reader.readBit() === 0 ? 1 : -1;
						if (curr < 1 || curr > MAX_CODE_LEN) {
							throw new Error("Invalid bzip2 Huffman code length.");
						}
					}
					lens[i] = curr;
				}
				let minLen = MAX_CODE_LEN + 1;
				let maxLen = 0;
				for (let i = 0; i < alphaSize; i++) {
					if (lens[i] < minLen) minLen = lens[i];
					if (lens[i] > maxLen) maxLen = lens[i];
				}
				minLens[t] = minLen;

				const lim = new Int32Array(MAX_CODE_LEN + 2);
				const bas = new Int32Array(MAX_CODE_LEN + 2);
				const prm = new Int32Array(MAX_ALPHA_SIZE);

				let pp = 0;
				for (let len = minLen; len <= maxLen; len++) {
					for (let i = 0; i < alphaSize; i++) {
						if (lens[i] === len) prm[pp++] = i;
					}
				}
				for (let i = 0; i < alphaSize; i++) bas[lens[i] + 1]++;
				for (let i = 1; i <= MAX_CODE_LEN + 1; i++) bas[i] += bas[i - 1];

				let vec = 0;
				for (let len = minLen; len <= maxLen; len++) {
					vec += bas[len + 1] - bas[len];
					lim[len] = vec - 1;
					vec <<= 1;
				}
				for (let len = minLen + 1; len <= maxLen; len++) {
					bas[len] = ((lim[len - 1] + 1) << 1) - bas[len];
				}
				limit.push(lim);
				base.push(bas);
				perm.push(prm);
			}

			// Decode MTF + RLE1 stream into BWT array `tt`.
			const unzftab = new Int32Array(256);
			const mtf = new Uint8Array(256);
			for (let i = 0; i < nInUse; i++) mtf[i] = seqToUnseq[i];

			let groupNo = -1;
			let groupPos = 0;
			let gSel = 0;
			let gMinLen = 0;
			let gLimit = limit[0];
			let gBase = base[0];
			let gPerm = perm[0];

			const nextSym = (): number => {
				if (groupPos === 0) {
					groupNo++;
					if (groupNo >= nSelectors) throw new Error("BZip2 selector table overflow.");
					groupPos = GROUP_SIZE;
					gSel = selector[groupNo];
					gMinLen = minLens[gSel];
					gLimit = limit[gSel];
					gBase = base[gSel];
					gPerm = perm[gSel];
				}
				groupPos--;
				let zn = gMinLen;
				let zvec = reader.readBits(zn);
				while (zvec > gLimit[zn]) {
					zn++;
					if (zn > MAX_CODE_LEN) throw new Error("Invalid bzip2 Huffman code.");
					zvec = (zvec << 1) | reader.readBit();
				}
				const idx = zvec - gBase[zn];
				if (idx < 0 || idx >= MAX_ALPHA_SIZE) throw new Error("Invalid bzip2 Huffman index.");
				return gPerm[idx];
			};

			let nblock = 0;
			let sym = nextSym();
			while (sym !== eob) {
				if (sym === RUNA || sym === RUNB) {
					let run = 0;
					let shift = 0;
					do {
						if (shift > 24) throw new Error("BZip2 RLE overflow.");
						run += (sym === RUNA ? 1 : 2) << shift;
						shift++;
						sym = nextSym();
					} while (sym === RUNA || sym === RUNB);

					const ch = mtf[0];
					unzftab[ch] += run;
					if (nblock + run > maxBlockSize) throw new Error("BZip2 block overflow.");
					for (let k = 0; k < run; k++) tt[nblock++] = ch;
				} else {
					const idx = sym - 1;
					if (idx >= nInUse) throw new Error("Invalid bzip2 MTF index.");
					const ch = mtf[idx];
					for (let k = idx; k > 0; k--) mtf[k] = mtf[k - 1];
					mtf[0] = ch;
					unzftab[ch]++;
					if (nblock >= maxBlockSize) throw new Error("BZip2 block overflow.");
					tt[nblock++] = ch;
					sym = nextSym();
				}
			}

			if (origPtr < 0 || origPtr >= nblock) {
				throw new Error("Invalid bzip2 BWT origin pointer.");
			}

			// Inverse Burrows-Wheeler Transform.
			const cftab = new Int32Array(257);
			for (let i = 1; i <= 256; i++) cftab[i] = cftab[i - 1] + unzftab[i - 1];
			for (let i = 0; i < nblock; i++) {
				const ch = tt[i] & 0xff;
				tt[cftab[ch]] |= i << 8;
				cftab[ch]++;
			}

			// Walk BWT + undo RLE2 (4 identical bytes followed by repeat count) while updating CRC32.
			let tPos = tt[origPtr] >>> 8;
			let blockCrc = 0xffffffff;
			let outLen = 0;
			let lastByte = -1;
			let runLen = 0;
			let remaining = nblock;

			const emitByte = (b: number) => {
				blockCrc = ((blockCrc << 8) ^ CRC32_TABLE[((blockCrc >>> 24) ^ b) & 0xff]) >>> 0;
				outBuf[outLen++] = b;
				if (outLen === outBuf.length) {
					onChunk(outBuf.subarray(0, outLen));
					outLen = 0;
				}
			};

			while (remaining > 0) {
				const entry = tt[tPos];
				const b = entry & 0xff;
				tPos = entry >>> 8;
				remaining--;

				if (runLen === 4) {
					for (let r = 0; r < b; r++) emitByte(lastByte);
					runLen = 0;
					lastByte = -1;
					continue;
				}
				emitByte(b);
				if (b === lastByte) {
					runLen++;
				} else {
					lastByte = b;
					runLen = 1;
				}
			}

			if (outLen > 0) {
				onChunk(outBuf.subarray(0, outLen));
			}

			const computedBlockCrc = (~blockCrc) >>> 0;
			if (computedBlockCrc !== storedBlockCrc) {
				throw new Error("BZip2 block CRC mismatch.");
			}
			combinedCrc = ((((combinedCrc << 1) | (combinedCrc >>> 31)) >>> 0) ^ computedBlockCrc) >>> 0;
		}
	}

	if (!decodedAnyStream) {
		throw new Error("Empty bzip2 archive.");
	}
}

export interface SafeTarExtractOptions {
	destDir: string;
	allowedFiles: readonly string[];
	maxUnpackedBytes: number;
	shouldCancel?: () => boolean;
}

/** Validate and normalize a tar member path (strips single top-level directory and rejects unsafe paths). */
export function normalizeTarMemberPath(raw: string): string | undefined {
	const normalized = raw.replace(/\\/g, "/").trim();
	if (!normalized) return undefined;
	if (normalized.startsWith("/") || /^[A-Za-z]:/.test(normalized)) {
		throw new Error(`Unsafe archive path: ${raw}`);
	}
	const isDir = normalized.endsWith("/");
	const clean = normalized.replace(/\/+$/, "");
	if (!clean) return undefined;
	const segments = clean.split("/");
	if (segments.some((seg) => seg === ".." || seg === ".")) {
		throw new Error(`Unsafe archive path: ${raw}`);
	}
	const slash = clean.indexOf("/");
	if (slash < 0) return isDir ? undefined : clean;
	const stripped = clean.slice(slash + 1);
	if (!stripped) return undefined;
	return stripped;
}

function parseCString(buf: Uint8Array, start: number, len: number): string {
	let end = start;
	const max = start + len;
	while (end < max && buf[end] !== 0) end++;
	return Buffer.from(buf.buffer, buf.byteOffset + start, end - start).toString("utf8");
}

function parseTarSize(buf: Uint8Array, start: number, len: number): number {
	// GNU base-256 binary size extension (high bit set on first byte).
	if ((buf[start] & 0x80) !== 0) {
		let val = 0;
		for (let i = start + 1; i < start + len; i++) {
			val = val * 256 + buf[i];
		}
		if (!Number.isSafeInteger(val) || val < 0) throw new Error("Invalid tar member size.");
		return val;
	}
	const raw = parseCString(buf, start, len).trim();
	if (!raw) return 0;
	if (!/^[0-7]+$/.test(raw)) throw new Error(`Invalid tar octal size: ${raw}`);
	const val = Number.parseInt(raw, 8);
	if (!Number.isSafeInteger(val) || val < 0) throw new Error("Invalid tar member size.");
	return val;
}

function parsePaxRecords(data: Buffer): { path?: string; size?: number } {
	let pos = 0;
	let paxPath: string | undefined;
	let paxSize: number | undefined;
	while (pos < data.length) {
		const sp = data.indexOf(0x20, pos);
		if (sp < 0) break;
		const len = Number.parseInt(data.subarray(pos, sp).toString("ascii"), 10);
		if (!Number.isFinite(len) || len <= 0 || pos + len > data.length) break;
		const record = data.subarray(sp + 1, pos + len).toString("utf8").replace(/\n$/, "");
		const eq = record.indexOf("=");
		if (eq > 0) {
			const key = record.slice(0, eq);
			const value = record.slice(eq + 1);
			if (key === "path") paxPath = value;
			else if (key === "size") {
				const parsed = Number.parseInt(value, 10);
				if (Number.isSafeInteger(parsed) && parsed >= 0) paxSize = parsed;
			}
		}
		pos += len;
	}
	return { path: paxPath, size: paxSize };
}

/**
 * Streaming POSIX/PAX/GNU tar extractor that accepts only regular files in `allowedFiles`.
 * Rejects symlinks, hardlinks, path traversal, and payloads exceeding `maxUnpackedBytes`.
 */
export class SafeTarExtractor {
	private readonly destReal: string;
	private readonly destPrefix: string;
	private readonly allowed: Set<string>;
	private readonly maxUnpackedBytes: number;
	private readonly shouldCancel?: () => boolean;

	private headerBuf = Buffer.alloc(512);
	private headerLen = 0;
	private mode: "header" | "data" | "pad" | "eof" = "header";
	private remainingData = 0;
	private remainingPad = 0;
	private zeroBlocks = 0;

	private currentFd: number | undefined;
	private metaChunks: Buffer[] | undefined;
	private metaKind: "L" | "x" | undefined;
	private pendingLongName: string | undefined;
	private pendingPaxPath: string | undefined;
	private pendingPaxSize: number | undefined;
	private extractedBytes = 0;

	constructor(options: SafeTarExtractOptions) {
		fs.mkdirSync(options.destDir, { recursive: true });
		this.destReal = fs.realpathSync(options.destDir);
		this.destPrefix = this.destReal.endsWith(path.sep) ? this.destReal : this.destReal + path.sep;
		this.allowed = new Set(options.allowedFiles);
		this.maxUnpackedBytes = options.maxUnpackedBytes;
		this.shouldCancel = options.shouldCancel;
	}

	write(chunk: Uint8Array): void {
		let offset = 0;
		const len = chunk.length;
		while (offset < len) {
			if (this.shouldCancel?.()) throw new Error("cancelled");
			if (this.mode === "eof") return;

			if (this.mode === "header") {
				const take = Math.min(512 - this.headerLen, len - offset);
				this.headerBuf.set(chunk.subarray(offset, offset + take), this.headerLen);
				this.headerLen += take;
				offset += take;
				if (this.headerLen === 512) {
					this.headerLen = 0;
					this.handleHeader(this.headerBuf);
				}
				continue;
			}

			if (this.mode === "data") {
				const take = Math.min(this.remainingData, len - offset);
				const slice = chunk.subarray(offset, offset + take);
				if (this.currentFd !== undefined) {
					this.extractedBytes += take;
					if (this.extractedBytes > this.maxUnpackedBytes) {
						throw new Error("Voice pack exceeded maximum unpacked size.");
					}
					fs.writeSync(this.currentFd, slice);
				} else if (this.metaChunks) {
					this.metaChunks.push(Buffer.from(slice));
				}
				this.remainingData -= take;
				offset += take;
				if (this.remainingData === 0) {
					this.finishData();
					this.mode = this.remainingPad > 0 ? "pad" : "header";
				}
				continue;
			}

			if (this.mode === "pad") {
				const take = Math.min(this.remainingPad, len - offset);
				this.remainingPad -= take;
				offset += take;
				if (this.remainingPad === 0) {
					this.mode = "header";
				}
			}
		}
	}

	finish(): number {
		this.closeCurrentFd();
		if (this.mode === "data" || this.mode === "pad" || this.headerLen !== 0) {
			throw new Error("Unexpected end of voice archive.");
		}
		return this.extractedBytes;
	}

	close(): void {
		this.closeCurrentFd();
	}

	private closeCurrentFd(): void {
		if (this.currentFd !== undefined) {
			try {
				fs.closeSync(this.currentFd);
			} catch {
				// Best-effort close.
			}
			this.currentFd = undefined;
		}
	}

	private finishData(): void {
		this.closeCurrentFd();
		if (this.metaChunks && this.metaKind) {
			const merged = Buffer.concat(this.metaChunks);
			if (this.metaKind === "L") {
				this.pendingLongName = merged.toString("utf8").replace(/\0+$/, "");
			} else if (this.metaKind === "x") {
				const pax = parsePaxRecords(merged);
				if (pax.path !== undefined) this.pendingPaxPath = pax.path;
				if (pax.size !== undefined) this.pendingPaxSize = pax.size;
			}
			this.metaChunks = undefined;
			this.metaKind = undefined;
		}
	}

	private handleHeader(h: Buffer): void {
		let allZero = true;
		for (let i = 0; i < 512; i++) {
			if (h[i] !== 0) {
				allZero = false;
				break;
			}
		}
		if (allZero) {
			this.zeroBlocks++;
			if (this.zeroBlocks >= 2) this.mode = "eof";
			return;
		}
		this.zeroBlocks = 0;

		const typeFlag = h[156];
		const headerSize = parseTarSize(h, 124, 12);
		const size = this.pendingPaxSize ?? headerSize;
		const pad = (512 - (size % 512)) % 512;

		// GNU longname ('L') or PAX extended header ('x') apply to the next entry.
		if (typeFlag === 0x4c /* 'L' */ || typeFlag === 0x78 /* 'x' */) {
			if (size > 1024 * 1024) throw new Error("Oversized tar metadata header.");
			this.metaKind = typeFlag === 0x4c ? "L" : "x";
			this.metaChunks = [];
			this.remainingData = size;
			this.remainingPad = pad;
			this.mode = size > 0 ? "data" : pad > 0 ? "pad" : "header";
			return;
		}

		// PAX global header ('g') — skip payload.
		if (typeFlag === 0x67 /* 'g' */) {
			this.remainingData = size;
			this.remainingPad = pad;
			this.mode = size > 0 ? "data" : pad > 0 ? "pad" : "header";
			return;
		}

		const name = parseCString(h, 0, 100);
		const prefix = parseCString(h, 345, 155);
		const rawName = this.pendingPaxPath ?? this.pendingLongName ?? (prefix ? `${prefix}/${name}` : name);
		this.pendingLongName = undefined;
		this.pendingPaxPath = undefined;
		this.pendingPaxSize = undefined;

		const stripped = normalizeTarMemberPath(rawName);
		const isSkippedEspeak = stripped === "espeak-ng-data" || (stripped?.startsWith("espeak-ng-data/") ?? false);

		// Reject symlinks ('2') and hardlinks ('1') outside skipped espeak-ng-data.
		if (!isSkippedEspeak && (typeFlag === 0x31 /* '1' */ || typeFlag === 0x32 /* '2' */)) {
			throw new Error("Voice archive contained a symbolic or hard link.");
		}

		const isRegularFile = typeFlag === 0 || typeFlag === 0x30 /* '0' */;
		if (isRegularFile && stripped && !isSkippedEspeak && this.allowed.has(stripped)) {
			const outPath = path.resolve(this.destReal, stripped);
			if (!outPath.startsWith(this.destPrefix)) {
				throw new Error("Archive path escaped destination directory.");
			}
			fs.mkdirSync(path.dirname(outPath), { recursive: true });
			this.currentFd = fs.openSync(outPath, "w", 0o600);
		}

		this.remainingData = size;
		this.remainingPad = pad;
		if (size > 0) {
			this.mode = "data";
		} else {
			this.closeCurrentFd();
			this.mode = pad > 0 ? "pad" : "header";
		}
	}
}

/**
 * Extract only `options.allowedFiles` from a SHA-256-verified `.tar.bz2` archive in-process.
 * Returns total unpacked bytes written.
 */
export async function extractTarBz2SafelyInProcess(archivePath: string, options: SafeTarExtractOptions): Promise<number> {
	const compressed = await fs.promises.readFile(archivePath);
	const extractor = new SafeTarExtractor(options);
	try {
		await decodeBzip2(compressed, (chunk) => extractor.write(chunk), options.shouldCancel, true);
		return extractor.finish();
	} finally {
		extractor.close();
	}
}
