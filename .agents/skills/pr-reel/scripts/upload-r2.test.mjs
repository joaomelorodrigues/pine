import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
	buildPublicUrl,
	buildUploadManifest,
	computeRevisionHash,
	inferContentType,
	loadR2S3Credentials,
	S3_PART_BYTES,
	signS3Request,
	uploadFileToR2,
} from "./upload-r2.mjs";

test("inferContentType maps common reel media extensions", () => {
	assert.equal(inferContentType("pr-616.mp4"), "video/mp4");
	assert.equal(inferContentType("preview.gif"), "image/gif");
	assert.equal(inferContentType("poster.png"), "image/png");
	assert.equal(inferContentType("sheet.jpg"), "image/jpeg");
	assert.equal(inferContentType("unknown.bin"), "application/octet-stream");
});

test("buildPublicUrl normalizes slashes and encodes path segments", () => {
	assert.equal(
		buildPublicUrl("/reels/pr-616/abc123/pr-616.mp4", "https://pub-demo.r2.dev/"),
		"https://pub-demo.r2.dev/reels/pr-616/abc123/pr-616.mp4",
	);
	assert.equal(
		buildPublicUrl("reels/my file.mp4", "https://pub-demo.r2.dev"),
		"https://pub-demo.r2.dev/reels/my%20file.mp4",
	);
});

test("computeRevisionHash produces deterministic 8-char hex hash", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r2-test-"));
	try {
		const f = path.join(dir, "sample.mp4");
		fs.writeFileSync(f, "demo-bytes");
		const h1 = computeRevisionHash([f]);
		const h2 = computeRevisionHash([f]);
		assert.match(h1, /^[0-9a-f]{8}$/);
		assert.equal(h1, h2);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("loadR2S3Credentials reads env vars and falls back to env file", () => {
	const fromEnv = loadR2S3Credentials({ R2_ACCESS_KEY_ID: "ak", R2_SECRET_ACCESS_KEY: "sk" });
	assert.deepEqual(fromEnv, { accessKeyId: "ak", secretAccessKey: "sk" });

	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r2-env-"));
	try {
		const envFile = path.join(dir, ".env");
		fs.writeFileSync(envFile, 'R2_ACCESS_KEY_ID="ak2"\nR2_SECRET_ACCESS_KEY=\'sk2\'\n');
		const fromFile = loadR2S3Credentials({ PINE_SOCIAL_ENV: envFile });
		assert.deepEqual(fromFile, { accessKeyId: "ak2", secretAccessKey: "sk2" });
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

test("signS3Request produces valid AWS4-HMAC-SHA256 authorization header for R2", () => {
	const headers = signS3Request({
		method: "PUT",
		url: "https://acct123.r2.cloudflarestorage.com/pine-reels/reels/pr-616.mp4?partNumber=1&uploadId=abc",
		headers: { "content-length": "1024" },
		payloadHash: "UNSIGNED-PAYLOAD",
		accessKeyId: "AKIAEXAMPLE",
		secretAccessKey: "SECRETEXAMPLE",
		now: new Date("2026-12-21T10:00:00.000Z"),
	});
	assert.equal(headers["x-amz-date"], "20261221T100000Z");
	assert.equal(headers["x-amz-content-sha256"], "UNSIGNED-PAYLOAD");
	assert.match(
		headers.Authorization,
		/^AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE\/20261221\/auto\/s3\/aws4_request, SignedHeaders=content-length;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/,
	);
});

test("buildUploadManifest exposes urls keyed by filename alongside uploaded entries", () => {
	const manifest = buildUploadManifest({
		bucket: "pine-reels",
		publicUrl: "https://pub-demo.r2.dev",
		prefix: "reels/pr-654/cd7ed6d2",
		rev: "cd7ed6d2",
		uploaded: [
			{
				file: "preview.gif",
				key: "reels/pr-654/cd7ed6d2/preview.gif",
				url: "https://pub-demo.r2.dev/reels/pr-654/cd7ed6d2/preview.gif",
				bytes: 1234,
				contentType: "image/gif",
				method: "wrangler",
			},
			{
				key: "reels/pr-654/cd7ed6d2/pr-654.mp4",
				url: "https://pub-demo.r2.dev/reels/pr-654/cd7ed6d2/pr-654.mp4",
				bytes: 5678,
				contentType: "video/mp4",
				method: "wrangler",
			},
		],
	});
	assert.deepEqual(manifest.urls, {
		"preview.gif": "https://pub-demo.r2.dev/reels/pr-654/cd7ed6d2/preview.gif",
		"pr-654.mp4": "https://pub-demo.r2.dev/reels/pr-654/cd7ed6d2/pr-654.mp4",
	});
	assert.equal(manifest.prefix, "reels/pr-654/cd7ed6d2");
	assert.equal(manifest.rev, "cd7ed6d2");
});

test("uploadFileToR2 S3 multipart defaults to 8 MiB parts and retries transient network and 5xx errors", async (t) => {
	assert.equal(S3_PART_BYTES, 8 * 1024 * 1024);

	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r2-s3-retry-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const samplePath = path.join(dir, "sample.mp4");
	fs.writeFileSync(samplePath, Buffer.alloc(25, 0x42));

	let initAttempts = 0;
	const partAttempts = new Map();
	let completeAttempts = 0;

	const originalFetch = globalThis.fetch;
	globalThis.fetch = async (url, init) => {
		const parsed = new URL(String(url));
		const method = init?.method || "GET";
		if (method === "POST" && parsed.searchParams.has("uploads")) {
			initAttempts++;
			return new Response("<InitiateMultipartUploadResult><UploadId>up-1</UploadId></InitiateMultipartUploadResult>", {
				status: 200,
			});
		}
		if (method === "PUT" && parsed.searchParams.has("partNumber")) {
			const partNum = Number(parsed.searchParams.get("partNumber"));
			const count = (partAttempts.get(partNum) || 0) + 1;
			partAttempts.set(partNum, count);
			if (partNum === 1 && count === 1) {
				throw new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) });
			}
			if (partNum === 2 && count === 1) {
				return new Response("upstream busy", { status: 503 });
			}
			return new Response(null, { status: 200, headers: { etag: `"etag-${partNum}"` } });
		}
		if (method === "POST" && parsed.searchParams.has("uploadId")) {
			completeAttempts++;
			if (completeAttempts === 1) {
				return new Response("try again", { status: 502 });
			}
			return new Response("<CompleteMultipartUploadResult></CompleteMultipartUploadResult>", { status: 200 });
		}
		throw new Error(`Unexpected request: ${method} ${url}`);
	};
	t.after(() => {
		globalThis.fetch = originalFetch;
	});

	const res = await uploadFileToR2({
		filePath: samplePath,
		key: "compilations/next/test/sample.mp4",
		accountId: "acct123",
		bucket: "pine-reels",
		publicUrl: "https://pub-demo.r2.dev",
		forceS3: true,
		partBytes: 10,
		retryDelayMs: 1,
		env: { R2_ACCESS_KEY_ID: "AK", R2_SECRET_ACCESS_KEY: "SK" },
	});

	assert.equal(res.method, "s3-multipart");
	assert.equal(res.url, "https://pub-demo.r2.dev/compilations/next/test/sample.mp4");
	assert.equal(initAttempts, 1);
	assert.equal(partAttempts.get(1), 2);
	assert.equal(partAttempts.get(2), 2);
	assert.equal(partAttempts.get(3), 1);
	assert.equal(completeAttempts, 2);
});
