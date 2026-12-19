import assert from "node:assert/strict";
import { test } from "node:test";
import { parseThumbWidth, shouldResize, sniffImageHeader, THUMB_MIN_BYTES, THUMB_WIDTHS } from "../src/media-thumbs.ts";

function pngChunk(type: string, data: Uint8Array): Buffer {
	const buf = Buffer.alloc(12 + data.byteLength);
	buf.writeUInt32BE(data.byteLength, 0);
	buf.write(type, 4, 4, "ascii");
	buf.set(data, 8);
	return buf;
}

function makePng(width: number, height: number, colorType: number, extra: Buffer[] = [], padBytes = 0): Buffer {
	const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = colorType;
	const parts = [sig, pngChunk("IHDR", ihdr), ...extra, pngChunk("IDAT", Buffer.alloc(padBytes))];
	return Buffer.concat(parts);
}

function makeJpeg(width: number, height: number, sofMarker: 0xc0 | 0xc1 | 0xc2, padBytes = 0): Buffer {
	// SOI + APP0 (16 bytes) + SOFn + EOI (+ padding)
	const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x08, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
	const sof = Buffer.alloc(11);
	sof[0] = 0xff;
	sof[1] = sofMarker;
	sof.writeUInt16BE(9, 2);
	sof[4] = 8;
	sof.writeUInt16BE(height, 5);
	sof.writeUInt16BE(width, 7);
	sof[9] = 3;
	return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from([0xff, 0xd9]), Buffer.alloc(padBytes)]);
}

function makeWebpVp8(width: number, height: number, padBytes = 0): Buffer {
	const buf = Buffer.alloc(30 + padBytes);
	buf.write("RIFF", 0, "ascii");
	buf.write("WEBP", 8, "ascii");
	buf.write("VP8 ", 12, "ascii");
	buf[20] = 0x00; // keyframe
	buf[23] = 0x9d;
	buf[24] = 0x01;
	buf[25] = 0x2a;
	buf.writeUInt16LE(width & 0x3fff, 26);
	buf.writeUInt16LE(height & 0x3fff, 28);
	return buf;
}

function makeWebpVp8L(width: number, height: number, alpha: boolean): Buffer {
	const buf = Buffer.alloc(25);
	buf.write("RIFF", 0, "ascii");
	buf.write("WEBP", 8, "ascii");
	buf.write("VP8L", 12, "ascii");
	buf[20] = 0x2f;
	const bits = (((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14) | (alpha ? 1 << 28 : 0)) >>> 0;
	buf.writeUInt32LE(bits, 21);
	return buf;
}

function makeWebpVp8X(width: number, height: number, opts: { alpha?: boolean; animated?: boolean } = {}, padBytes = 0): Buffer {
	const buf = Buffer.alloc(30 + padBytes);
	buf.write("RIFF", 0, "ascii");
	buf.write("WEBP", 8, "ascii");
	buf.write("VP8X", 12, "ascii");
	buf[20] = (opts.animated ? 0x02 : 0) | (opts.alpha ? 0x10 : 0);
	const w = width - 1;
	const h = height - 1;
	buf[24] = w & 0xff;
	buf[25] = (w >> 8) & 0xff;
	buf[26] = (w >> 16) & 0xff;
	buf[27] = h & 0xff;
	buf[28] = (h >> 8) & 0xff;
	buf[29] = (h >> 16) & 0xff;
	return buf;
}

function makeGif(version: "GIF87a" | "GIF89a", width: number, height: number, frames: number, padBytes = 0): Buffer {
	const header = Buffer.alloc(13);
	header.write(version, 0, "ascii");
	header.writeUInt16LE(width, 6);
	header.writeUInt16LE(height, 8);
	const parts: Buffer[] = [header];
	for (let i = 0; i < frames; i++) {
		// Image descriptor (10 bytes) + LZW min code size (1 byte) + 0-length terminator
		parts.push(Buffer.from([0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0x02, 0x00]));
	}
	parts.push(Buffer.from([0x3b]), Buffer.alloc(padBytes));
	return Buffer.concat(parts);
}

test("parseThumbWidth accepts only the fixed bucket allowlist", () => {
	assert.deepEqual([...THUMB_WIDTHS], [320, 640, 960, 1280, 1920]);
	assert.equal(parseThumbWidth("320"), 320);
	assert.equal(parseThumbWidth("640"), 640);
	assert.equal(parseThumbWidth("960"), 960);
	assert.equal(parseThumbWidth("1280"), 1280);
	assert.equal(parseThumbWidth("1920"), 1920);
	for (const bad of [null, undefined, "", "0", "160", "321", "640.0", "2560", "-320", "320px", " 320", "NaN"]) {
		assert.equal(parseThumbWidth(bad), undefined, `reject ${JSON.stringify(bad)}`);
	}
});

test("sniffImageHeader parses PNG, JPEG, WebP, and GIF dimensions, alpha, and animation", () => {
	assert.deepEqual(sniffImageHeader(makePng(3840, 2160, 2)), { format: "png", width: 3840, height: 2160, alpha: false, animated: false });
	assert.deepEqual(sniffImageHeader(makePng(1920, 1080, 6)), { format: "png", width: 1920, height: 1080, alpha: true, animated: false });
	assert.deepEqual(sniffImageHeader(makePng(800, 600, 3, [pngChunk("tRNS", Buffer.from([0]))])), { format: "png", width: 800, height: 600, alpha: true, animated: false });
	assert.deepEqual(sniffImageHeader(makePng(800, 600, 6, [pngChunk("acTL", Buffer.alloc(8))])), { format: "png", width: 800, height: 600, alpha: true, animated: true });

	for (const marker of [0xc0, 0xc1, 0xc2] as const) {
		assert.deepEqual(sniffImageHeader(makeJpeg(4032, 3024, marker)), { format: "jpeg", width: 4032, height: 3024, alpha: false, animated: false });
	}

	assert.deepEqual(sniffImageHeader(makeWebpVp8(1600, 900)), { format: "webp", width: 1600, height: 900, alpha: false, animated: false });
	assert.deepEqual(sniffImageHeader(makeWebpVp8L(1200, 800, true)), { format: "webp", width: 1200, height: 800, alpha: true, animated: false });
	assert.deepEqual(sniffImageHeader(makeWebpVp8L(1200, 800, false)), { format: "webp", width: 1200, height: 800, alpha: false, animated: false });
	assert.deepEqual(sniffImageHeader(makeWebpVp8X(2048, 1024, { alpha: true, animated: true })), { format: "webp", width: 2048, height: 1024, alpha: true, animated: true });

	assert.deepEqual(sniffImageHeader(makeGif("GIF87a", 1024, 768, 1)), { format: "gif", width: 1024, height: 768, alpha: true, animated: false });
	assert.deepEqual(sniffImageHeader(makeGif("GIF89a", 1024, 768, 2)), { format: "gif", width: 1024, height: 768, alpha: true, animated: true });

	assert.equal(sniffImageHeader(Buffer.alloc(0)), undefined);
	assert.equal(sniffImageHeader(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")), undefined);
});

test("shouldResize skips non-raster, small, animated, and already-narrow images", () => {
	const bigWidePng = makePng(2000, 1200, 2, [], THUMB_MIN_BYTES + 1024);
	assert.equal(shouldResize("image/png", bigWidePng, 640).resize, true);
	assert.equal(shouldResize("video/mp4", bigWidePng, 640).resize, false);
	assert.equal(shouldResize("audio/wav", bigWidePng, 640).resize, false);
	assert.equal(shouldResize("image/svg+xml", bigWidePng, 640).resize, false);

	const smallWidePng = makePng(2000, 1200, 2, [], 100);
	assert.equal(shouldResize("image/png", smallWidePng, 640).resize, false);

	const narrowBigPng = makePng(640, 480, 2, [], THUMB_MIN_BYTES + 1024);
	assert.equal(shouldResize("image/png", narrowBigPng, 640).resize, false);
	assert.equal(shouldResize("image/png", narrowBigPng, 320).resize, true);

	const animGif = makeGif("GIF89a", 1200, 800, 2, THUMB_MIN_BYTES + 1024);
	assert.equal(shouldResize("image/gif", animGif, 320).resize, false);

	const animWebp = makeWebpVp8X(1200, 800, { animated: true }, THUMB_MIN_BYTES + 1024);
	assert.equal(shouldResize("image/webp", animWebp, 320).resize, false);
});
