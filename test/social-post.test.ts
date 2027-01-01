import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
// @ts-ignore: plain script without .d.ts
import { linkedinFetch, xFetch, youtubeFetch } from "../scripts/social-auth.mjs";
import {
	chaptersSidecarPath,
	ensureH264UploadCopy,
	formatErrorWithCause,
	loadState,
	postToLinkedin,
	postToX,
	probeVideoCodec,
	recordXPostedTweet,
	resolveLocalOrRemoteVideo,
	saveState,
	validatePlanMedia,
	writeChaptersSidecar,
// @ts-ignore: plain script without .d.ts
} from "../scripts/social-post.mjs";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

function makeTempDir(t: test.TestContext): string {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-social-test-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function writeFakeVideo(filePath: string, bytes = 2048): string {
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, Buffer.alloc(bytes, 0x42));
	return filePath;
}

test("social-post: resolveLocalOrRemoteVideo resolves local paths and file:// URLs without fetch and validates size", async (t) => {
	const dir = makeTempDir(t);
	const validVideo = writeFakeVideo(path.join(dir, "clip.mp4"), 2048);
	const tinyVideo = writeFakeVideo(path.join(dir, "tiny.mp4"), 512);
	const missingVideo = path.join(dir, "missing.mp4");

	const originalFetch = globalThis.fetch;
	let fetchCalls = 0;
	globalThis.fetch = (async () => {
		fetchCalls++;
		throw new Error("fetch must not be called for local files");
	}) as typeof fetch;
	t.after(() => {
		globalThis.fetch = originalFetch;
	});

	assert.equal(await resolveLocalOrRemoteVideo(validVideo), validVideo);
	assert.equal(await resolveLocalOrRemoteVideo(pathToFileURL(validVideo).href), validVideo);
	assert.equal(fetchCalls, 0);

	await assert.rejects(() => resolveLocalOrRemoteVideo(missingVideo), /Local video file not found/);
	await assert.rejects(() => resolveLocalOrRemoteVideo(tinyVideo), /Local video file too small \(512 bytes/);
	await assert.rejects(
		() => resolveLocalOrRemoteVideo(pathToFileURL(tinyVideo).href),
		/Local video file too small \(512 bytes/,
	);
	assert.equal(fetchCalls, 0);
});

test("social-post: --compiled-video reuses precompiled video and chapters sidecar in --dry-run without downloading or recompiling", (t) => {
	const dir = makeTempDir(t);
	const compiledPath = writeFakeVideo(path.join(dir, "release-compiled.mp4"), 4096);
	const replyClipPath = writeFakeVideo(path.join(dir, "reply-pr-102.mp4"), 2048);
	const keepCompiledPath = path.join(dir, "kept", "out.mp4");

	const chapters = [
		{ index: 1, startSec: 2.2, endSec: 12.0, timestamp: "0:02", title: "Fast local reels", prNumber: 101 },
		{ index: 2, startSec: 12.0, endSec: 24.5, timestamp: "0:12", title: "Incremental thread state", prNumber: 102 },
	];
	const chaptersText = "0:02 Fast local reels (#101)\n0:12 Incremental thread state (#102)";
	const sidecar = writeChaptersSidecar(compiledPath, { chapters, chaptersText });
	assert.equal(sidecar, chaptersSidecarPath(compiledPath));

	const planPath = path.join(dir, "plan.json");
	const plan = {
		releaseTag: "v0.99.0",
		compile: { titles: true, theme: "dark" },
		x: {
			posts: [
				{
					text: "Pine v0.99.0 is out.\n\n{{CHAPTERS}}",
					videoUrls: [
						"https://example.invalid/clip-101.mp4",
						"https://example.invalid/clip-102.mp4",
					],
					prNumber: 101,
				},
				{
					text: "Details on PR #102",
					videoPath: replyClipPath,
					prNumber: 102,
				},
			],
		},
		linkedin: {
			title: "Pine v0.99.0",
			text: "Pine v0.99.0 highlights:\n\n{{CHAPTERS}}",
			videoUrls: [
				"https://example.invalid/clip-101.mp4",
				"https://example.invalid/clip-102.mp4",
			],
			prNumbers: [101, 102],
		},
	};
	fs.writeFileSync(planPath, JSON.stringify(plan, null, 2));

	const stdout = execFileSync(
		process.execPath,
		[
			path.join(REPO_ROOT, "scripts", "social-post.mjs"),
			"--plan",
			planPath,
			"--compiled-video",
			compiledPath,
			"--keep-compiled",
			keepCompiledPath,
			"--dry-run",
		],
		{
			encoding: "utf8",
			cwd: REPO_ROOT,
			env: { ...process.env, PINE_SOCIAL_ENV: path.join(dir, "empty.env") },
		},
	);

	const result = JSON.parse(stdout);
	assert.equal(result.dryRun, true);
	assert.equal(result.x.dryRun, true);
	assert.equal(result.x.posts.length, 2);
	assert.equal(result.x.posts[0].videoPath, compiledPath);
	assert.equal(result.x.posts[0].videoBytes, 4096);
	assert.match(result.x.posts[0].text, /0:02 Fast local reels \(#101\)/);
	assert.match(result.x.posts[0].text, /0:12 Incremental thread state \(#102\)/);
	assert.doesNotMatch(result.x.posts[0].text, /\{\{CHAPTERS\}\}/);
	// Per-PR reply with explicit videoPath must keep its own file, not the compiled video.
	assert.equal(result.x.posts[1].videoPath, replyClipPath);
	assert.equal(result.x.posts[1].videoBytes, 2048);

	assert.equal(result.linkedin.dryRun, true);
	assert.equal(result.linkedin.videoPath, compiledPath);
	assert.equal(result.linkedin.videoBytes, 4096);
	assert.match(result.linkedin.text, /0:02 Fast local reels \(#101\)/);
	assert.match(result.linkedin.text, /0:12 Incremental thread state \(#102\)/);
	assert.doesNotMatch(result.linkedin.text, /\{\{CHAPTERS\}\}/);

	// --keep-compiled must copy the video and write its companion chapters sidecar.
	assert.equal(fs.statSync(keepCompiledPath).size, 4096);
	const keptSidecar = JSON.parse(fs.readFileSync(chaptersSidecarPath(keepCompiledPath), "utf8"));
	assert.deepEqual(keptSidecar.chapters, chapters);
	assert.equal(keptSidecar.chaptersText, chaptersText);
});

test("social-post: Guardrail 2 accepts videoPath on X and LinkedIn and rejects text-only plans", () => {
	assert.doesNotThrow(() =>
		validatePlanMedia(
			{
				x: { posts: [{ text: "hello", videoPath: "/tmp/clip.mp4" }] },
				linkedin: { text: "hello", videoPath: "/tmp/compiled.mp4" },
			},
			{ platform: "all", tag: "v0.99.0" },
		),
	);

	assert.throws(
		() =>
			validatePlanMedia(
				{ x: { posts: [{ text: "text only" }] } },
				{ platform: "x", tag: "v0.99.0" },
			),
		/Refusing text-only X plan/,
	);

	assert.throws(
		() =>
			validatePlanMedia(
				{ linkedin: { text: "text only" } },
				{ platform: "linkedin", tag: "v0.99.0" },
			),
		/Refusing text-only LinkedIn plan/,
	);

	assert.doesNotThrow(() =>
		validatePlanMedia(
			{
				x: { posts: [{ text: "text only" }] },
				linkedin: { text: "text only" },
			},
			{ platform: "all", allowTextOnly: true, tag: "v0.99.0" },
		),
	);
});

test("social-post: postToX persists each published tweet incrementally via onTweetPosted before attempting the next tweet", async (t) => {
	const dir = makeTempDir(t);
	const statePath = path.join(dir, "state.json");
	const state: { version: number; releases: Record<string, Record<string, unknown>> } = {
		version: 1,
		releases: { "v0.99.0": {} },
	};
	const relState = state.releases["v0.99.0"];

	const env = {
		X_API_KEY: "key",
		X_API_SECRET: "secret",
		X_ACCESS_TOKEN: "token",
		X_ACCESS_TOKEN_SECRET: "token-secret",
	};

	const originalFetch = globalThis.fetch;
	let tweetCall = 0;
	const observed: { beforeSecondTweet: Record<string, unknown> | null } = { beforeSecondTweet: null };
	globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
		const href = String(url);
		assert.equal(href, "https://api.x.com/2/tweets");
		assert.ok(init?.signal instanceof AbortSignal, "xFetch must pass an AbortSignal timeout");
		tweetCall++;
		if (tweetCall === 1) {
			return new Response(JSON.stringify({ data: { id: "1001" } }), {
				status: 201,
				headers: { "Content-Type": "application/json" },
			});
		}
		// Inspect state.json on disk BEFORE failing tweet #2 to prove tweet #1 was already persisted.
		observed.beforeSecondTweet = loadState(statePath).releases["v0.99.0"] ?? null;
		throw new Error("simulated TCP reset on tweet 2");
	}) as typeof fetch;
	t.after(() => {
		globalThis.fetch = originalFetch;
	});

	const events: Array<Record<string, unknown>> = [];
	const res = await postToX(
		{
			posts: [
				{ text: "Root tweet for v0.99.0", prNumber: 101 },
				{ text: "Reply tweet for PR #102", prNumber: 102 },
			],
		},
		{
			env,
			tmpDir: dir,
			dryRun: false,
			tweetDelayMs: 0,
			onTweetPosted: (event: any) => {
				events.push(event);
				recordXPostedTweet(relState, event, { replyToId: null });
				saveState(statePath, state);
			},
		},
	);

	assert.equal(res.ok, false);
	assert.match(String(res.error), /simulated TCP reset on tweet 2/);
	assert.deepEqual(events, [
		{
			tweetId: "1001",
			url: "https://x.com/i/status/1001",
			prNumber: 101,
			index: 0,
			isRoot: true,
		},
	]);
	const persisted = observed.beforeSecondTweet;
	assert.ok(persisted, "tweet 1 must already be written to state.json before tweet 2 starts");
	assert.equal(persisted.xRootTweetId, "1001");
	assert.equal(persisted.xLastTweetId, "1001");
	assert.deepEqual(persisted.xUrls, ["https://x.com/i/status/1001"]);
	assert.deepEqual(persisted.xPostedPrs, [101]);
	assert.equal(typeof persisted.xUpdatedAt, "string");
});

test("social-auth: xFetch, linkedinFetch, and youtubeFetch attach a default AbortSignal timeout and preserve caller signals", async (t) => {
	const originalFetch = globalThis.fetch;
	const seenSignals: Array<AbortSignal | null | undefined> = [];
	globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
		seenSignals.push(init?.signal);
		return new Response(JSON.stringify({ ok: true }), {
			status: 200,
			headers: { "Content-Type": "application/json" },
		});
	}) as typeof fetch;
	t.after(() => {
		globalThis.fetch = originalFetch;
	});

	const env = {
		X_API_KEY: "k",
		X_API_SECRET: "s",
		X_ACCESS_TOKEN: "t",
		X_ACCESS_TOKEN_SECRET: "ts",
		LINKEDIN_ACCESS_TOKEN: "li-tok",
		YOUTUBE_ACCESS_TOKEN: "yt-tok",
		YOUTUBE_EXPIRES_AT: new Date(Date.now() + 3_600_000).toISOString(),
	};

	await xFetch("https://api.x.com/2/users/me", { env });
	await linkedinFetch("https://api.linkedin.com/rest/posts", { env });
	await youtubeFetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", { env });

	const customController = new AbortController();
	await xFetch("https://api.x.com/2/users/me", { env, signal: customController.signal });

	assert.equal(seenSignals.length, 4);
	assert.ok(seenSignals[0] instanceof AbortSignal);
	assert.ok(seenSignals[1] instanceof AbortSignal);
	assert.ok(seenSignals[2] instanceof AbortSignal);
	assert.equal(seenSignals[3], customController.signal);
});

const hasFfmpeg = (() => {
	try {
		const encoders = execFileSync("ffmpeg", ["-hide_banner", "-encoders"], { encoding: "utf8", timeout: 5000 });
		execFileSync("ffprobe", ["-version"], { stdio: "ignore", timeout: 5000 });
		return encoders.includes("libx265") && encoders.includes("libx264");
	} catch {
		return false;
	}
})();

test(
	"social-post: ensureH264UploadCopy transcodes 10-bit HEVC to 8-bit H.264 and passes through H.264",
	{ skip: !hasFfmpeg && "needs ffmpeg (libx265/libx264) and ffprobe on PATH" },
	(t) => {
	const dir = makeTempDir(t);
	const hevcPath = path.join(dir, "master.mp4");
	execFileSync(
		"ffmpeg",
		[
			"-y",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			"color=c=#1c1e24:s=320x180:d=0.2:r=30",
			"-c:v",
			"libx265",
			"-tag:v",
			"hvc1",
			"-preset",
			"ultrafast",
			"-crf",
			"14",
			"-pix_fmt",
			"yuv420p10le",
			hevcPath,
		],
		{ stdio: "ignore" },
	);
	assert.deepEqual(probeVideoCodec(hevcPath), { codecName: "hevc", pixFmt: "yuv420p10le" });

	const first = ensureH264UploadCopy(hevcPath, { tmpDir: dir });
	assert.equal(first.transcoded, true);
	assert.deepEqual(probeVideoCodec(first.path), { codecName: "h264", pixFmt: "yuv420p" });

	const second = ensureH264UploadCopy(first.path, { tmpDir: dir });
	assert.equal(second.transcoded, false);
	assert.equal(second.path, first.path);
});

test("social-post: formatErrorWithCause unwraps nested network cause details", () => {
	const root = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
	const wrapped = new TypeError("fetch failed", { cause: root });
	assert.equal(formatErrorWithCause(wrapped), "fetch failed (ECONNRESET: socket hang up)");
	assert.equal(formatErrorWithCause(new Error("plain error")), "plain error");
});

test(
	"social-post: postToX retries transient network errors and 503 during X v2 chunked video upload",
	{ skip: !hasFfmpeg && "needs ffmpeg (libx264) and ffprobe on PATH" },
	async (t) => {
		const dir = makeTempDir(t);
		const h264Path = path.join(dir, "clip.mp4");
		execFileSync(
			"ffmpeg",
			[
				"-y",
				"-loglevel",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=c=#1c1e24:s=320x180:d=0.2:r=30",
				"-c:v",
				"libx264",
				"-preset",
				"ultrafast",
				"-pix_fmt",
				"yuv420p",
				h264Path,
			],
			{ stdio: "ignore" },
		);

		const env = {
			X_API_KEY: "key",
			X_API_SECRET: "secret",
			X_ACCESS_TOKEN: "token",
			X_ACCESS_TOKEN_SECRET: "token-secret",
		};

		const originalFetch = globalThis.fetch;
		let appendAttempts = 0;
		let finalizeAttempts = 0;
		let tweetAttempts = 0;
		globalThis.fetch = (async (url: string | URL | Request, _init?: RequestInit) => {
			const href = String(url);
			if (href.endsWith("/2/media/upload/initialize")) {
				return new Response(JSON.stringify({ data: { id: "999001" } }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (href.endsWith("/2/media/upload/999001/append")) {
				appendAttempts++;
				if (appendAttempts === 1) {
					const cause = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
					throw new TypeError("fetch failed", { cause });
				}
				if (appendAttempts === 2) {
					return new Response("upstream unavailable", { status: 503 });
				}
				return new Response(null, { status: 204 });
			}
			if (href.endsWith("/2/media/upload/999001/finalize")) {
				finalizeAttempts++;
				if (finalizeAttempts === 1) {
					const cause = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
					throw new TypeError("fetch failed", { cause });
				}
				return new Response(JSON.stringify({ data: { id: "999001", processing_info: { state: "succeeded" } } }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (href.endsWith("/2/tweets")) {
				tweetAttempts++;
				return new Response(JSON.stringify({ data: { id: "555001" } }), {
					status: 201,
					headers: { "Content-Type": "application/json" },
				});
			}
			throw new Error(`Unexpected fetch URL: ${href}`);
		}) as typeof fetch;
		t.after(() => {
			globalThis.fetch = originalFetch;
		});

		const res = await postToX(
			{
				posts: [{ text: "video upload retry test", videoPath: h264Path, prNumber: 731 }],
			},
			{
				env,
				tmpDir: dir,
				dryRun: false,
				tweetDelayMs: 0,
				uploadRetryDelayMs: 1,
			},
		);

		assert.equal(res.ok, true, `expected ok=true, got error: ${res.error}`);
		assert.equal(appendAttempts, 3, "append should retry transient socket error + 503 then succeed");
		assert.equal(finalizeAttempts, 2, "finalize should retry transient ECONNRESET then succeed");
		assert.equal(tweetAttempts, 1, "POST /2/tweets should run once");
		assert.deepEqual(res.tweetIds, ["555001"]);
	},
);

test(
	"social-post: postToLinkedin retries transient network and 5xx errors on video part PUT and finalize without duplicating posts",
	{ skip: !hasFfmpeg && "needs ffmpeg (libx264) and ffprobe on PATH" },
	async (t) => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-social-li-retry-"));
		t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

		const h264Path = path.join(dir, "clip.h264.mp4");
		execFileSync(
			"ffmpeg",
			[
				"-y",
				"-loglevel",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=c=0x111111:s=64x64:d=0.2:r=30",
				"-c:v",
				"libx264",
				"-pix_fmt",
				"yuv420p",
				h264Path,
			],
			{ stdio: "ignore" },
		);
		const fileSize = fs.statSync(h264Path).size;

		let partAttempts = 0;
		let finalizeAttempts = 0;
		let postAttempts = 0;
		const originalFetch = globalThis.fetch;
		globalThis.fetch = (async (url) => {
			const href = String(url);
			if (href.includes("/rest/videos?action=initializeUpload")) {
				return new Response(
					JSON.stringify({
						value: {
							video: "urn:li:video:12345",
							uploadToken: "tok-1",
							uploadInstructions: [
								{
									uploadUrl: "https://upload.linkedin.test/part-1",
									firstByte: 0,
									lastByte: fileSize - 1,
								},
							],
						},
					}),
					{ status: 200, headers: { "Content-Type": "application/json" } },
				);
			}
			if (href === "https://upload.linkedin.test/part-1") {
				partAttempts++;
				if (partAttempts === 1) {
					const cause = Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
					throw new TypeError("fetch failed", { cause });
				}
				if (partAttempts === 2) {
					return new Response("upstream unavailable", { status: 503 });
				}
				return new Response(null, { status: 200, headers: { etag: '"etag-part-1"' } });
			}
			if (href.includes("/rest/videos?action=finalizeUpload")) {
				finalizeAttempts++;
				if (finalizeAttempts === 1) {
					const cause = Object.assign(new Error("connection reset"), { code: "ECONNRESET" });
					throw new TypeError("fetch failed", { cause });
				}
				return new Response(null, { status: 200 });
			}
			if (href.includes("/rest/videos/urn%3Ali%3Avideo%3A12345")) {
				return new Response(JSON.stringify({ status: "AVAILABLE" }), {
					status: 200,
					headers: { "Content-Type": "application/json" },
				});
			}
			if (href.endsWith("/rest/posts")) {
				postAttempts++;
				return new Response(null, {
					status: 201,
					headers: { "x-restli-id": "urn:li:ugcPost:999888" },
				});
			}
			throw new Error(`Unexpected fetch URL: ${href}`);
		}) as typeof fetch;
		t.after(() => {
			globalThis.fetch = originalFetch;
		});

		const res = await postToLinkedin(
			{
				text: "linkedin retry test",
				title: "Pine test",
				authorUrn: "urn:li:organization:145572156",
				videoPath: h264Path,
				prNumbers: [774],
			},
			{
				env: {
					LINKEDIN_ACCESS_TOKEN: "test-token",
					LINKEDIN_API_VERSION: "202604",
				},
				tmpDir: dir,
				dryRun: false,
				uploadRetryDelayMs: 1,
				statusPollDelayMs: 0,
			},
		);

		assert.equal(res.ok, true);
		assert.equal(partAttempts, 3, "part PUT should retry transient socket error + 503 then succeed");
		assert.equal(finalizeAttempts, 2, "finalizeUpload should retry transient ECONNRESET then succeed");
		assert.equal(postAttempts, 1, "POST /rest/posts should run once");
		assert.equal(res.postUrn, "urn:li:ugcPost:999888");
	},
);
