#!/usr/bin/env node
/**
 * Cloudflare R2 media uploader for Pine PR reels and release compilations.
 *
 * Uses `wrangler r2 object put --remote` for objects below Wrangler's 300 MiB single-request
 * cap, and automatically switches to zero-dependency AWS SigV4 S3 Multipart Upload (8 MiB
 * parts with per-part retries, up to ~80 GiB) when uploading larger files, when `--s3` is
 * passed, or if `wrangler` fails on a slow/flaky uplink (requires `R2_ACCESS_KEY_ID` and
 * `R2_SECRET_ACCESS_KEY` in env or `~/.config/pine-social/.env`).
 *
 * Usage:
 *   node .agents/skills/pr-reel/scripts/upload-r2.mjs --file reel.mp4 --key reels/pr-616/abc1234/reel.mp4
 *   node .agents/skills/pr-reel/scripts/upload-r2.mjs --dir reel/pr-616 --prefix reels/pr-616/abc1234 \
 *     --files pr-616.mp4,preview.gif,poster.png,sheet.jpg
 */

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_R2_ACCOUNT_ID = "f1f62e2e13ad729f2ffaa4d0b54ee89a";
export const DEFAULT_R2_BUCKET = "pine-reels";
export const DEFAULT_R2_PUBLIC_URL = "https://pub-d782ee841ac9486b80ecdb057ab918db.r2.dev";
export const WRANGLER_MAX_BYTES = 290 * 1024 * 1024;
export const S3_MIN_PART_BYTES = 5 * 1024 * 1024;
export const S3_PART_BYTES = 8 * 1024 * 1024;

const MIME_BY_EXT = {
	".mp4": "video/mp4",
	".mov": "video/quicktime",
	".webm": "video/webm",
	".gif": "image/gif",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
	".json": "application/json",
	".md": "text/markdown; charset=utf-8",
};

/**
 * Infers HTTP Content-Type from a file path.
 * @param {string} filePath
 */
export function inferContentType(filePath) {
	return MIME_BY_EXT[path.extname(filePath).toLowerCase()] || "application/octet-stream";
}

/**
 * Builds the canonical public URL for an R2 key.
 * @param {string} key
 * @param {string} [publicUrl]
 */
export function buildPublicUrl(key, publicUrl = DEFAULT_R2_PUBLIC_URL) {
	const base = String(publicUrl || DEFAULT_R2_PUBLIC_URL).replace(/\/+$/, "");
	const encodedKey = String(key || "")
		.replace(/^\/+/, "")
		.split("/")
		.map((part) => encodeURIComponent(part))
		.join("/");
	return `${base}/${encodedKey}`;
}

/**
 * Computes a short content-addressed revision hash (8 hex chars) for cache-busting keys.
 * @param {string[]} filePaths
 */
export function computeRevisionHash(filePaths) {
	const hash = crypto.createHash("sha256");
	for (const filePath of filePaths) {
		const stat = fs.statSync(filePath);
		hash.update(`${path.basename(filePath)}:${stat.size}:${Math.floor(stat.mtimeMs)}\n`);
	}
	return hash.digest("hex").slice(0, 8);
}

/**
 * Reads R2 S3 credentials from env or `~/.config/pine-social/.env` without logging values.
 * @param {Record<string, string | undefined>} [env]
 */
export function loadR2S3Credentials(env = process.env) {
	let accessKeyId = env.R2_ACCESS_KEY_ID || "";
	let secretAccessKey = env.R2_SECRET_ACCESS_KEY || "";
	if (accessKeyId && secretAccessKey) return { accessKeyId, secretAccessKey };

	const envFile = env.PINE_SOCIAL_ENV || path.join(os.homedir(), ".config", "pine-social", ".env");
	if (fs.existsSync(envFile)) {
		const raw = fs.readFileSync(envFile, "utf8");
		for (const line of raw.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed || trimmed.startsWith("#")) continue;
			const eq = trimmed.indexOf("=");
			if (eq <= 0) continue;
			const k = trimmed.slice(0, eq).trim();
			let v = trimmed.slice(eq + 1).trim();
			if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
				v = v.slice(1, -1);
			}
			if (k === "R2_ACCESS_KEY_ID" && !accessKeyId) accessKeyId = v;
			if (k === "R2_SECRET_ACCESS_KEY" && !secretAccessKey) secretAccessKey = v;
		}
	}
	return accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : null;
}

function sha256Hex(data) {
	return crypto.createHash("sha256").update(data).digest("hex");
}

function hmac(key, data) {
	return crypto.createHmac("sha256", key).update(data).digest();
}

/**
 * Signs an AWS SigV4 request for Cloudflare R2 S3-compatible endpoint (`region = "auto"`).
 */
export function signS3Request({
	method,
	url,
	headers = {},
	payloadHash = "UNSIGNED-PAYLOAD",
	accessKeyId,
	secretAccessKey,
	now = new Date(),
}) {
	const parsed = new URL(url);
	const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
	const dateStamp = amzDate.slice(0, 8);
	const region = "auto";
	const service = "s3";

	const lowerHeaders = {};
	for (const [k, v] of Object.entries(headers)) {
		if (v !== undefined && v !== null) lowerHeaders[k.toLowerCase()] = String(v).trim();
	}
	lowerHeaders.host = parsed.host;
	lowerHeaders["x-amz-date"] = amzDate;
	lowerHeaders["x-amz-content-sha256"] = payloadHash;

	const sortedKeys = Object.keys(lowerHeaders).sort();
	const canonicalHeaders = sortedKeys.map((k) => `${k}:${lowerHeaders[k]}\n`).join("");
	const signedHeaders = sortedKeys.join(";");

	const queryEntries = [...parsed.searchParams.entries()].sort((a, b) =>
		a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0]),
	);
	const canonicalQuery = queryEntries
		.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
		.join("&");

	const canonicalRequest = [
		method.toUpperCase(),
		parsed.pathname,
		canonicalQuery,
		canonicalHeaders,
		signedHeaders,
		payloadHash,
	].join("\n");

	const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
	const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");

	const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
	const kRegion = hmac(kDate, region);
	const kService = hmac(kRegion, service);
	const kSigning = hmac(kService, "aws4_request");
	const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");

	return {
		...headers,
		"x-amz-date": amzDate,
		"x-amz-content-sha256": payloadHash,
		Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
	};
}

function isRetryableStatus(status) {
	return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

async function sleep(ms) {
	if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
}

async function s3FetchWithRetry({
	method,
	url,
	headers = {},
	payloadHash = "UNSIGNED-PAYLOAD",
	body = undefined,
	accessKeyId,
	secretAccessKey,
	timeoutMs = 180_000,
	maxAttempts = 5,
	retryDelayMs = 1500,
	label = "R2 S3 request",
}) {
	let lastErr = null;
	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		const signedHeaders = signS3Request({
			method,
			url,
			headers,
			payloadHash,
			accessKeyId,
			secretAccessKey,
			now: new Date(),
		});
		try {
			const res = await fetch(url, {
				method,
				headers: signedHeaders,
				...(body !== undefined ? { body } : {}),
				signal: AbortSignal.timeout(timeoutMs),
			});
			if (res.ok || !isRetryableStatus(res.status) || attempt === maxAttempts) {
				return res;
			}
			const errSnippet = (await res.text().catch(() => "")).slice(0, 200);
			lastErr = new Error(`${label} HTTP ${res.status}: ${errSnippet}`);
		} catch (err) {
			lastErr = err;
			if (attempt === maxAttempts) throw err;
		}
		const delay = Math.min(retryDelayMs * 2 ** (attempt - 1), 15_000);
		await sleep(delay);
	}
	throw lastErr || new Error(`${label} failed after ${maxAttempts} attempts`);
}

/**
 * Uploads an arbitrarily large file via R2's S3-compatible Multipart Upload API.
 * Uses small chunks (default 8 MiB) with per-part retries so slow/flaky uplinks succeed reliably.
 */
async function uploadViaS3Multipart({
	filePath,
	key,
	contentType,
	cacheControl,
	accountId,
	bucket,
	creds,
	partBytes = S3_PART_BYTES,
	retryDelayMs = 1500,
	partTimeoutMs = 180_000,
}) {
	const encodedKey = key
		.replace(/^\/+/, "")
		.split("/")
		.map((s) => encodeURIComponent(s))
		.join("/");
	const baseUrl = `https://${accountId}.r2.cloudflarestorage.com/${encodeURIComponent(bucket)}/${encodedKey}`;
	const stat = fs.statSync(filePath);
	const effectivePartBytes = Math.max(1, Number(partBytes) || S3_PART_BYTES);

	// Initiate multipart upload
	const initUrl = `${baseUrl}?uploads=`;
	const initRes = await s3FetchWithRetry({
		method: "POST",
		url: initUrl,
		headers: {
			"content-type": contentType,
			...(cacheControl ? { "cache-control": cacheControl } : {}),
		},
		payloadHash: sha256Hex(""),
		accessKeyId: creds.accessKeyId,
		secretAccessKey: creds.secretAccessKey,
		timeoutMs: 60_000,
		maxAttempts: 3,
		retryDelayMs,
		label: "R2 S3 initiate multipart",
	});
	const initXml = await initRes.text();
	if (!initRes.ok) {
		throw new Error(`R2 S3 initiate multipart failed (${initRes.status}): ${initXml.slice(0, 300)}`);
	}
	const uploadIdMatch = initXml.match(/<UploadId>([^<]+)<\/UploadId>/);
	if (!uploadIdMatch) throw new Error(`R2 S3 initiate multipart missing UploadId: ${initXml.slice(0, 300)}`);
	const uploadId = uploadIdMatch[1];

	const parts = [];
	const fd = fs.openSync(filePath, "r");
	try {
		const totalParts = Math.max(1, Math.ceil(stat.size / effectivePartBytes));
		for (let partNumber = 1; partNumber <= totalParts; partNumber++) {
			const offset = (partNumber - 1) * effectivePartBytes;
			const length = Math.min(effectivePartBytes, stat.size - offset);
			const buf = Buffer.allocUnsafe(length);
			let read = 0;
			while (read < length) {
				const n = fs.readSync(fd, buf, read, length - read, offset + read);
				if (n <= 0) break;
				read += n;
			}
			const chunk = read === length ? buf : buf.subarray(0, read);
			const partUrl = `${baseUrl}?partNumber=${partNumber}&uploadId=${encodeURIComponent(uploadId)}`;
			const partRes = await s3FetchWithRetry({
				method: "PUT",
				url: partUrl,
				headers: { "content-length": String(chunk.length) },
				payloadHash: "UNSIGNED-PAYLOAD",
				body: chunk,
				accessKeyId: creds.accessKeyId,
				secretAccessKey: creds.secretAccessKey,
				timeoutMs: partTimeoutMs,
				maxAttempts: 5,
				retryDelayMs,
				label: `R2 S3 part ${partNumber}/${totalParts}`,
			});
			if (!partRes.ok) {
				const errText = await partRes.text();
				throw new Error(`R2 S3 part ${partNumber}/${totalParts} failed (${partRes.status}): ${errText.slice(0, 300)}`);
			}
			const etag = partRes.headers.get("etag");
			await partRes.body?.cancel();
			if (!etag) throw new Error(`R2 S3 part ${partNumber} returned no ETag`);
			parts.push({ partNumber, etag });
		}
	} catch (err) {
		try {
			const abortUrl = `${baseUrl}?uploadId=${encodeURIComponent(uploadId)}`;
			const abortHeaders = signS3Request({
				method: "DELETE",
				url: abortUrl,
				payloadHash: sha256Hex(""),
				accessKeyId: creds.accessKeyId,
				secretAccessKey: creds.secretAccessKey,
			});
			await fetch(abortUrl, { method: "DELETE", headers: abortHeaders, signal: AbortSignal.timeout(30_000) });
		} catch {}
		throw err;
	} finally {
		fs.closeSync(fd);
	}

	const completeXml =
		`<CompleteMultipartUpload>` +
		parts.map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.etag}</ETag></Part>`).join("") +
		`</CompleteMultipartUpload>`;
	const completeUrl = `${baseUrl}?uploadId=${encodeURIComponent(uploadId)}`;
	const completeRes = await s3FetchWithRetry({
		method: "POST",
		url: completeUrl,
		headers: { "content-type": "application/xml" },
		payloadHash: sha256Hex(completeXml),
		body: completeXml,
		accessKeyId: creds.accessKeyId,
		secretAccessKey: creds.secretAccessKey,
		timeoutMs: 60_000,
		maxAttempts: 3,
		retryDelayMs,
		label: "R2 S3 complete multipart",
	});
	const completeBody = await completeRes.text();
	if (!completeRes.ok || completeBody.includes("<Error>")) {
		throw new Error(`R2 S3 complete multipart failed (${completeRes.status}): ${completeBody.slice(0, 300)}`);
	}
}

/**
 * Uploads a single file to Cloudflare R2 and returns its public URL and metadata.
 */
export async function uploadFileToR2({
	filePath,
	key,
	accountId = process.env.PINE_R2_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || DEFAULT_R2_ACCOUNT_ID,
	bucket = process.env.PINE_R2_BUCKET || DEFAULT_R2_BUCKET,
	publicUrl = process.env.PINE_R2_PUBLIC_URL || DEFAULT_R2_PUBLIC_URL,
	contentType = null,
	cacheControl = "public, max-age=31536000, immutable",
	forceS3 = false,
	partBytes = S3_PART_BYTES,
	retryDelayMs = 1500,
	partTimeoutMs = 180_000,
	env = process.env,
}) {
	const resolved = path.resolve(filePath);
	const stat = fs.statSync(resolved);
	const ct = contentType || inferContentType(resolved);
	const cleanKey = String(key).replace(/^\/+/, "");
	const needsMultipart = forceS3 || stat.size > WRANGLER_MAX_BYTES;

	if (needsMultipart) {
		const creds = loadR2S3Credentials(env);
		if (!creds) {
			throw new Error(
				`${path.basename(resolved)} is ${(stat.size / 1048576).toFixed(1)} MiB (> 290 MiB wrangler single-upload cap). ` +
					`Add R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY (scoped to bucket "${bucket}") to ~/.config/pine-social/.env for S3 multipart upload.`,
			);
		}
		await uploadViaS3Multipart({
			filePath: resolved,
			key: cleanKey,
			contentType: ct,
			cacheControl,
			accountId,
			bucket,
			creds,
			partBytes,
			retryDelayMs,
			partTimeoutMs,
		});
		return {
			file: path.basename(resolved),
			key: cleanKey,
			url: buildPublicUrl(cleanKey, publicUrl),
			bytes: stat.size,
			contentType: ct,
			method: "s3-multipart",
		};
	}

	const args = [
		"r2",
		"object",
		"put",
		`${bucket}/${cleanKey}`,
		"--file",
		resolved,
		"--content-type",
		ct,
		...(cacheControl ? ["--cache-control", cacheControl] : []),
		"--remote",
	];
	try {
		execFileSync("wrangler", args, {
			env: { ...env, CLOUDFLARE_ACCOUNT_ID: accountId },
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 300_000,
		});
		return {
			file: path.basename(resolved),
			key: cleanKey,
			url: buildPublicUrl(cleanKey, publicUrl),
			bytes: stat.size,
			contentType: ct,
			method: "wrangler",
		};
	} catch (wranglerErr) {
		const creds = loadR2S3Credentials(env);
		if (!creds) throw wranglerErr;
		await uploadViaS3Multipart({
			filePath: resolved,
			key: cleanKey,
			contentType: ct,
			cacheControl,
			accountId,
			bucket,
			creds,
			partBytes,
			retryDelayMs,
			partTimeoutMs,
		});
		return {
			file: path.basename(resolved),
			key: cleanKey,
			url: buildPublicUrl(cleanKey, publicUrl),
			bytes: stat.size,
			contentType: ct,
			method: "s3-multipart",
		};
	}
}

/**
 * Builds the JSON manifest printed by `upload-r2.mjs`, including a direct
 * `urls` map keyed by filename (`manifest.urls["preview.gif"]`) so callers
 * never interpolate `undefined` when reading back uploaded URLs.
 */
export function buildUploadManifest({ bucket, publicUrl, prefix = undefined, rev = undefined, uploaded }) {
	const urls = {};
	for (const item of uploaded) {
		const name = item.file || path.basename(String(item.key || ""));
		if (name && item.url) urls[name] = item.url;
	}
	return {
		bucket,
		publicUrl,
		...(prefix !== undefined ? { prefix } : {}),
		...(rev !== undefined ? { rev } : {}),
		urls,
		uploaded,
	};
}

function argValue(args, flag) {
	const i = args.indexOf(flag);
	return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}

async function runCli() {
	const args = process.argv.slice(2);
	if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
		console.log(`Usage:
  upload-r2.mjs --file <path> --key <r2/key> [--bucket ${DEFAULT_R2_BUCKET}] [--account-id <id>] [--public-url <url>] [--cache-control <cc>] [--s3]
  upload-r2.mjs --dir <folder> --prefix <r2/prefix> --files <a.mp4,b.gif,...> [--rev <hash|auto>] [--bucket ${DEFAULT_R2_BUCKET}]`);
		return;
	}

	const accountId = argValue(args, "--account-id") || process.env.PINE_R2_ACCOUNT_ID || DEFAULT_R2_ACCOUNT_ID;
	const bucket = argValue(args, "--bucket") || process.env.PINE_R2_BUCKET || DEFAULT_R2_BUCKET;
	const publicUrl = argValue(args, "--public-url") || process.env.PINE_R2_PUBLIC_URL || DEFAULT_R2_PUBLIC_URL;
	const cacheControl = argValue(args, "--cache-control") ?? "public, max-age=31536000, immutable";
	const forceS3 = args.includes("--s3");
	const partMbRaw = argValue(args, "--part-mb");
	const partBytes = partMbRaw ? Math.max(S3_MIN_PART_BYTES, Math.round(Number(partMbRaw) * 1024 * 1024)) : S3_PART_BYTES;

	const singleFile = argValue(args, "--file");
	const singleKey = argValue(args, "--key");
	if (singleFile) {
		if (!singleKey) throw new Error("--file requires --key");
		const res = await uploadFileToR2({
			filePath: singleFile,
			key: singleKey,
			accountId,
			bucket,
			publicUrl,
			cacheControl,
			forceS3,
			partBytes,
		});
		console.log(JSON.stringify(buildUploadManifest({ bucket, publicUrl, uploaded: [res] }), null, 2));
		return;
	}

	const dir = argValue(args, "--dir");
	const prefix = argValue(args, "--prefix");
	const filesRaw = argValue(args, "--files");
	if (!dir || !prefix || !filesRaw) {
		throw new Error("Provide either --file & --key, or --dir, --prefix & --files");
	}
	const fileNames = filesRaw
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	const filePaths = fileNames.map((name) => path.resolve(dir, name));
	for (const p of filePaths) {
		if (!fs.existsSync(p)) throw new Error(`File not found: ${p}`);
	}
	const revArg = argValue(args, "--rev");
	const rev = revArg === "auto" ? computeRevisionHash(filePaths) : revArg || "";
	const cleanPrefix = prefix.replace(/^\/+|\/+$/g, "");
	const basePrefix = rev ? `${cleanPrefix}/${rev}` : cleanPrefix;

	const uploaded = [];
	for (let i = 0; i < filePaths.length; i++) {
		const res = await uploadFileToR2({
			filePath: filePaths[i],
			key: `${basePrefix}/${path.basename(filePaths[i])}`,
			accountId,
			bucket,
			publicUrl,
			cacheControl,
			forceS3,
			partBytes,
		});
		uploaded.push(res);
	}
	console.log(
		JSON.stringify(buildUploadManifest({ bucket, publicUrl, prefix: basePrefix, rev: rev || null, uploaded }), null, 2),
	);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	runCli().catch((err) => {
		console.error(err?.message || err);
		process.exit(1);
	});
}
