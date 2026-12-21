import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
	awsUriEncode,
	buildPublicUrl,
	buildS3ObjectUrl,
	computeRevisionHash,
	deleteR2Prefix,
	inferContentType,
	loadR2S3Credentials,
	presignS3Url,
	signS3Request,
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

test("awsUriEncode and buildS3ObjectUrl encode RFC 3986 reserved chars while preserving slashes", () => {
	assert.equal(awsUriEncode("shot (1)!*'"), "shot%20%281%29%21%2A%27");
	assert.equal(
		buildS3ObjectUrl({ accountId: "acct123", bucket: "pine-reels", key: "/jobs/job-1/bundle (1).tar" }),
		"https://acct123.r2.cloudflarestorage.com/pine-reels/jobs/job-1/bundle%20%281%29.tar",
	);
});

test("presignS3Url builds deterministic AWS4 query-string URLs for GET and PUT", () => {
	const now = new Date("2026-12-21T14:00:00.000Z");
	const getRes = presignS3Url({
		method: "GET",
		key: "jobs/job-42/bundle.tar",
		accountId: "acct123",
		bucket: "pine-reels",
		expiresSec: 7200,
		accessKeyId: "AKIAEXAMPLE",
		secretAccessKey: "SECRETEXAMPLE",
		now,
	});
	assert.equal(getRes.method, "GET");
	assert.equal(getRes.key, "jobs/job-42/bundle.tar");
	assert.equal(getRes.expiresSec, 7200);
	assert.equal(getRes.expiresAt, "2026-12-21T16:00:00.000Z");

	const parsedGet = new URL(getRes.url);
	assert.equal(parsedGet.origin, "https://acct123.r2.cloudflarestorage.com");
	assert.equal(parsedGet.pathname, "/pine-reels/jobs/job-42/bundle.tar");
	assert.equal(parsedGet.searchParams.get("X-Amz-Algorithm"), "AWS4-HMAC-SHA256");
	assert.equal(parsedGet.searchParams.get("X-Amz-Credential"), "AKIAEXAMPLE/20261221/auto/s3/aws4_request");
	assert.equal(parsedGet.searchParams.get("X-Amz-Date"), "20261221T140000Z");
	assert.equal(parsedGet.searchParams.get("X-Amz-Expires"), "7200");
	assert.equal(parsedGet.searchParams.get("X-Amz-SignedHeaders"), "host");
	assert.match(parsedGet.searchParams.get("X-Amz-Signature") || "", /^[0-9a-f]{64}$/);

	const putRes = presignS3Url({
		method: "PUT",
		key: "jobs/job-42/output.mp4",
		accountId: "acct123",
		bucket: "pine-reels",
		expiresSec: 14400,
		contentType: "video/mp4",
		accessKeyId: "AKIAEXAMPLE",
		secretAccessKey: "SECRETEXAMPLE",
		now,
	});
	const parsedPut = new URL(putRes.url);
	assert.equal(parsedPut.searchParams.get("X-Amz-SignedHeaders"), "content-type;host");
	assert.notEqual(
		parsedPut.searchParams.get("X-Amz-Signature"),
		parsedGet.searchParams.get("X-Amz-Signature"),
	);

	assert.throws(
		() =>
			presignS3Url({
				method: "POST",
				key: "jobs/x",
				accessKeyId: "ak",
				secretAccessKey: "sk",
			}),
		/Unsupported presign method/,
	);
	assert.throws(
		() =>
			presignS3Url({
				method: "GET",
				key: "jobs/x",
				expiresSec: 9999999,
				accessKeyId: "ak",
				secretAccessKey: "sk",
			}),
		/expiresSec must be between/,
	);
});

test("deleteR2Prefix refuses empty or root prefixes", async () => {
	await assert.rejects(() => deleteR2Prefix({ prefix: "" }), /non-empty prefix/);
	await assert.rejects(() => deleteR2Prefix({ prefix: "/" }), /non-empty prefix/);
});
