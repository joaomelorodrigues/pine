import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	BRAND_TRANSITIONS,
	buildChapterList,
	buildXfadeFilterGraph,
	compileReleaseVideo,
	formatChapterTimestamps,
	formatFfmetadataChapters,
	formatTimestamp,
	parseFormat,
	probeVideo,
	resolveTargetDimensions,
	resolveTransition,
} from "./compile-release.mjs";
import {
	buildYoutubeMetadata,
	expandChaptersPlaceholder,
	xWeightedLength,
} from "../../../../scripts/social-post.mjs";

test("parseFormat resolves all pr-reel/device-reel presets and custom WxH", () => {
	assert.equal(parseFormat("auto"), null);
	assert.deepEqual(parseFormat("16:9"), { width: 1280, height: 720, label: "16:9" });
	assert.deepEqual(parseFormat("16:9-hd"), { width: 1920, height: 1080, label: "16:9-hd" });
	assert.deepEqual(parseFormat("9:16"), { width: 1080, height: 1920, label: "9:16" });
	assert.deepEqual(parseFormat("1:1"), { width: 1080, height: 1080, label: "1:1" });
	assert.deepEqual(parseFormat("4:5"), { width: 1080, height: 1350, label: "4:5" });
	assert.deepEqual(parseFormat("16:10"), { width: 1440, height: 900, label: "16:10" });
	assert.deepEqual(parseFormat("4:3"), { width: 1440, height: 1080, label: "4:3" });
	assert.deepEqual(parseFormat("21:9"), { width: 1680, height: 720, label: "21:9" });
	// Odd custom dimensions are rounded to even for H.264 yuv420p
	assert.deepEqual(parseFormat("1001x751"), { width: 1002, height: 752, label: "1002x752" });
	assert.throws(() => parseFormat("invalid-format"), /Unsupported --format/);
});

test("resolveTargetDimensions matches first clip on auto", () => {
	assert.deepEqual(resolveTargetDimensions("auto", [{ width: 1080, height: 1920 }]), {
		width: 1080,
		height: 1920,
		label: "1080x1920",
	});
	assert.deepEqual(resolveTargetDimensions("4:5", [{ width: 1280, height: 720 }]), {
		width: 1080,
		height: 1350,
		label: "4:5",
	});
});

test("resolveTransition resolves all brand presets for dark and light themes", () => {
	assert.deepEqual(Object.keys(BRAND_TRANSITIONS).sort(), ["cover", "cut", "dip", "fade", "pixel", "wipe"]);
	assert.equal(resolveTransition("fade", "dark").xfade, "fade");
	assert.equal(resolveTransition("dip", "dark").xfade, "fadeblack");
	assert.equal(resolveTransition("dip", "light").xfade, "fadewhite");
	assert.equal(resolveTransition("pixel", "dark").xfade, "pixelize");
	assert.equal(resolveTransition("wipe", "dark").xfade, "wipeleft");
	assert.equal(resolveTransition("cover", "dark").xfade, "coverleft");
	assert.equal(resolveTransition("cut", "dark").xfade, null);
	assert.equal(resolveTransition("cut", "dark").defaultSec, 0);
	assert.throws(() => resolveTransition("starwipe"), /Unsupported --transition/);
});

test("buildXfadeFilterGraph chains brand transitions and hard cuts with exact offsets", () => {
	const g = buildXfadeFilterGraph(
		[{ durationSec: 2.2 }, { durationSec: 1.7 }, { durationSec: 4.0 }, { durationSec: 2.4 }],
		{ width: 1280, height: 720, fps: 30, fadeSec: 0.42, padColor: "#1b1e28" },
	);
	assert.equal(g.outputLabel, "[vout]");
	assert.equal(g.transition, "fade");
	assert.match(g.filterComplex, /xfade=transition=fade:duration=0\.420:offset=1\.780\[xf1\]/);
	assert.match(g.filterComplex, /xfade=transition=fade:duration=0\.420:offset=3\.060\[xf2\]/);
	assert.match(g.filterComplex, /xfade=transition=fade:duration=0\.420:offset=6\.640\[vout\]/);
	assert.ok(Math.abs(g.totalDurationSec - (2.2 + 1.7 + 4.0 + 2.4 - 3 * 0.42)) < 0.01);

	const gPixel = buildXfadeFilterGraph(
		[{ durationSec: 2.0 }, { durationSec: 3.0 }],
		{ width: 1280, height: 720, fps: 60, transition: "pixel", transitionSec: 0.4, padColor: "#1b1e28" },
	);
	assert.equal(gPixel.transition, "pixel");
	assert.match(gPixel.filterComplex, /xfade=transition=pixelize:duration=0\.400:offset=1\.600\[vout\]/);

	const gDipLight = buildXfadeFilterGraph(
		[{ durationSec: 2.0 }, { durationSec: 3.0 }],
		{ width: 1280, height: 720, fps: 60, transition: "dip", theme: "light", padColor: "#ededeb" },
	);
	assert.match(gDipLight.filterComplex, /xfade=transition=fadewhite:duration=0\.420:offset=1\.580\[vout\]/);

	const gCut = buildXfadeFilterGraph(
		[{ durationSec: 2.0 }, { durationSec: 3.0 }],
		{ width: 1280, height: 720, fps: 60, transition: "cut", padColor: "#1b1e28" },
	);
	assert.equal(gCut.transition, "cut");
	assert.equal(gCut.transitionSec, 0);
	assert.match(gCut.filterComplex, /concat=n=2:v=1:a=0\[vout\]/);
	assert.equal(gCut.totalDurationSec, 5.0);
	assert.deepEqual(gCut.segmentOffsets, [0, 2.0]);
});

test("chapter helpers format timestamps, ffmetadata, and social {{CHAPTERS}} placeholders", () => {
	assert.equal(formatTimestamp(0), "0:00");
	assert.equal(formatTimestamp(14.4), "0:14");
	assert.equal(formatTimestamp(65.6), "1:05");
	assert.equal(formatTimestamp(3661), "1:01:01");

	const chapters = buildChapterList(
		[
			{ durationSec: 2.2, chapterTitle: "pine v0.97.0" },
			{ durationSec: 1.7 },
			{ durationSec: 12.0, chapterTitle: "live updates", prNumber: 542 },
			{ durationSec: 1.7 },
			{ durationSec: 11.0, chapterTitle: "default assistant app", prNumber: 552 },
			{ durationSec: 2.4 },
		],
		[0, 1.78, 3.06, 14.64, 15.92, 26.5],
		28.9,
	);
	assert.equal(chapters.length, 3);
	assert.equal(chapters[0].time, "0:00");
	assert.equal(chapters[0].title, "pine v0.97.0");
	assert.equal(chapters[1].time, "0:03");
	assert.equal(chapters[1].title, "live updates");
	assert.equal(chapters[1].prNumber, 542);
	assert.equal(chapters[2].time, "0:15");
	assert.equal(chapters[2].title, "default assistant app");

	const text = formatChapterTimestamps(chapters);
	assert.equal(text, "0:00 pine v0.97.0\n0:03 live updates\n0:15 default assistant app");

	const ffmeta = formatFfmetadataChapters(chapters, { title: "pine v0.97.0" });
	assert.match(ffmeta, /^;FFMETADATA1\ntitle=pine v0\.97\.0\n/);
	assert.match(ffmeta, /\[CHAPTER\]\nTIMEBASE=1\/1000\nSTART=0\nEND=3060\ntitle=pine v0\.97\.0/);
	assert.match(ffmeta, /\[CHAPTER\]\nTIMEBASE=1\/1000\nSTART=3060\nEND=15920\ntitle=live updates/);

	const liExpanded = expandChaptersPlaceholder("pine v0.97.0 is out\n\n{{CHAPTERS}}\n\nfull notes", text);
	assert.equal(liExpanded, `pine v0.97.0 is out\n\n${text}\n\nfull notes`);

	// Over X 280-char budget -> strips {{CHAPTERS}} cleanly instead of failing
	const longPrefix = "a".repeat(250);
	const xStripped = expandChaptersPlaceholder(`${longPrefix}\n\n{{CHAPTERS}}`, text, {
		maxChars: 280,
		lengthFn: xWeightedLength,
	});
	assert.equal(xStripped, longPrefix);
});

function makeSyntheticClip(outPath, { width, height, durationSec = 1.5, color = "0x232633" }) {
	execFileSync(
		"ffmpeg",
		[
			"-y",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			`color=c=${color}:s=${width}x${height}:r=30:d=${durationSec}`,
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			"-an",
			outPath,
		],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
}

test("compileReleaseVideo renders multi-format Dark & Light titled compilations end-to-end", async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-compile-test-"));
	try {
		const clip16x9 = path.join(tmpDir, "clip-16x9.mp4");
		const clip9x16 = path.join(tmpDir, "clip-9x16.mp4");
		const clipLightStudio = path.join(tmpDir, "clip-light-studio.mp4");
		makeSyntheticClip(clip16x9, { width: 1280, height: 720, durationSec: 1.5, color: "0x232633" });
		makeSyntheticClip(clip9x16, { width: 720, height: 1280, durationSec: 1.5, color: "0x1e212c" });
		makeSyntheticClip(clipLightStudio, { width: 1280, height: 720, durationSec: 1.5, color: "0xb8c8be" });

		// 1. 16:9 Auto theme on dark studio clip (Y < 128 -> polarity contrast resolves to light, warm-ochre expressive + fade)
		const out16x9 = path.join(tmpDir, "out-16x9-dark.mp4");
		const cards16x9 = path.join(tmpDir, "cards-16x9");
		const r1 = await compileReleaseVideo({
			clips: [{ path: clip16x9, title: "live updates", subtitle: "native ios notifications", prNumber: 542, surface: "mobile · ios 27" }],
			outputPath: out16x9,
			tag: "v0.97.0",
			theme: "auto",
			format: "auto",
			palette: "warm-ochre",
			transition: "fade",
			introSec: 1.2,
			cardSec: 1.0,
			outroSec: 1.2,
			fadeSec: 0.3,
			keepCardsDir: cards16x9,
		});
		assert.equal(r1.width, 1280);
		assert.equal(r1.height, 720);
		assert.equal(r1.themeMode, "auto");
		assert.equal(r1.theme, "light");
		assert.equal(r1.cardCount, 3);
		assert.equal(r1.transition, "fade");
		assert.equal(r1.palette.name, "warm-ochre");
		assert.equal(r1.palette.harmony, "expressive");
		assert.equal(r1.palette.source, "palette");
		assert.notEqual(r1.palette.bg, "#1b1e28");
		assert.ok(fs.existsSync(path.join(cards16x9, "tokens.css")));
		const p1 = probeVideo(out16x9);
		assert.equal(p1.width, 1280);
		assert.equal(p1.height, 720);
		assert.ok(p1.durationSec > 3.5 && p1.durationSec < 4.5, `unexpected duration ${p1.durationSec}`);
		assert.ok(fs.existsSync(path.join(cards16x9, "00-intro.png")));
		assert.ok(fs.existsSync(path.join(cards16x9, "card-01.png")));
		assert.ok(fs.existsSync(path.join(cards16x9, "99-outro.png")));
		assert.equal(r1.chapters.length, 1);
		assert.equal(r1.chapters[0].time, "0:00");
		assert.equal(r1.chapters[0].title, "live updates");
		assert.equal(r1.chaptersText, "0:00 live updates");
		assert.equal(r1.youtubeChaptersEligible, false);
		const probedChapters = JSON.parse(
			execFileSync("ffprobe", ["-v", "error", "-show_chapters", "-of", "json", out16x9], { encoding: "utf8" }),
		).chapters;
		assert.equal(probedChapters.length, 1);
		assert.equal(probedChapters[0].tags.title, "live updates");

		// 1b. Auto theme on mid-light sage studio clip (Y ~ 192 >= 128 -> double inversion resolves to dark!)
		const outAutoDark = path.join(tmpDir, "out-auto-dark.mp4");
		const rAutoDark = await compileReleaseVideo({
			clips: [{ path: clipLightStudio, title: "default assistant app", prNumber: 552, surface: "mobile · android 17" }],
			outputPath: outAutoDark,
			tag: "v0.97.0",
			theme: "auto",
			palette: "sage-mineral",
			harmony: "auto",
			introSec: 1.0,
			cardSec: 0,
			outroSec: 1.0,
			fadeSec: 0.3,
		});
		assert.equal(rAutoDark.themeMode, "auto");
		assert.equal(rAutoDark.theme, "dark");
		assert.ok(rAutoDark.backdropLuminance >= 128);
		assert.equal(rAutoDark.palette.harmony, "expressive");

		// 2. 9:16 Light (vertical portrait, sage-mineral + brandMode locked + pixel transition)
		const out9x16 = path.join(tmpDir, "out-9x16-light.mp4");
		const r2 = await compileReleaseVideo({
			clips: [{ path: clip9x16, title: "inline diff review", subtitle: "staged hunks on tablet", prNumber: 549, surface: "tablet · ipados 27" }],
			outputPath: out9x16,
			tag: "v0.97.0",
			theme: "light",
			format: "9:16-sd",
			palette: "sage-mineral",
			brandMode: "locked",
			transition: "pixel",
			introSec: 1.2,
			cardSec: 1.0,
			outroSec: 1.2,
			transitionSec: 0.3,
		});
		assert.equal(r2.width, 720);
		assert.equal(r2.height, 1280);
		assert.equal(r2.theme, "light");
		assert.equal(r2.transition, "pixel");
		assert.equal(r2.palette.name, "sage-mineral");
		assert.equal(r2.palette.brand, "#00765e");

		// 3. 1:1 Square Dark (pmndre baseline + dry cut)
		const out1x1 = path.join(tmpDir, "out-1x1-dark.mp4");
		const r3 = await compileReleaseVideo({
			clips: [{ path: clip16x9, title: "agent picker" }],
			outputPath: out1x1,
			tag: "v0.97.0",
			theme: "dark",
			format: "1:1-sd",
			palette: "pmndre",
			transition: "cut",
			introSec: 1.0,
			cardSec: 0,
			outroSec: 1.0,
		});
		assert.equal(r3.width, 720);
		assert.equal(r3.height, 720);
		assert.equal(r3.cardCount, 2);
		assert.equal(r3.transition, "cut");
		assert.equal(r3.transitionSec, 0);
		assert.equal(r3.palette.name, "pmndre");
		assert.equal(r3.palette.bg, "#1b1e28");
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("buildYoutubeMetadata expands {{CHAPTERS}}, sanitizes angle brackets, enforces limits, and defaults safely", () => {
	const meta = buildYoutubeMetadata(
		{
			title: "pine v0.97.0 — supertonic tts, settings > pair & more",
			description: "what shipped in pine v0.97.0.\n\n{{CHAPTERS}}\n\nrelease notes: https://github.com/pmndre/pine/releases/tag/v0.97.0",
			tags: ["pine", "ai agents"],
		},
		"0:00 pine v0.97.0 — supertonic tts\n0:14 qr pairing in settings > pair <mobile>",
	);
	assert.equal(meta.snippet.title, "pine v0.97.0 — supertonic tts, settings › pair & more");
	assert.match(
		meta.snippet.description,
		/^what shipped in pine v0\.97\.0\.\n\n0:00 pine v0\.97\.0 — supertonic tts\n0:14 qr pairing in settings › pair ‹mobile›\n\nrelease notes:/,
	);
	assert.equal(meta.snippet.categoryId, "28");
	assert.equal(meta.snippet.defaultLanguage, "en");
	assert.deepEqual(meta.snippet.tags, ["pine", "ai agents"]);
	assert.equal(meta.status.privacyStatus, "public");
	assert.equal(meta.status.selfDeclaredMadeForKids, false);

	assert.throws(() => buildYoutubeMetadata({ title: "" }), /non-empty title/);
	assert.throws(() => buildYoutubeMetadata({ title: "a".repeat(101) }), /exceeds 100/);
	assert.throws(() => buildYoutubeMetadata({ title: "ok", privacyStatus: "secret" }), /Invalid YouTube privacyStatus/);
});

test("compileReleaseVideo preserves stereo audio tracks when any clip carries audio", async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-compile-audio-"));
	try {
		const audioClip = path.join(tmpDir, "clip-audio.mp4");
		const silentClip = path.join(tmpDir, "clip-silent.mp4");
		execFileSync("ffmpeg", [
			"-y", "-loglevel", "error",
			"-f", "lavfi", "-i", "color=c=#242938:s=640x360:r=30:d=1.6",
			"-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1.6",
			"-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ac", "2",
			audioClip,
		]);
		execFileSync("ffmpeg", [
			"-y", "-loglevel", "error",
			"-f", "lavfi", "-i", "color=c=#1b1e28:s=640x360:r=30:d=1.6",
			"-c:v", "libx264", "-pix_fmt", "yuv420p", "-an",
			silentClip,
		]);
		assert.equal(probeVideo(audioClip).hasAudio, true);
		assert.equal(probeVideo(silentClip).hasAudio, false);

		const outAudio = path.join(tmpDir, "compiled-with-audio.mp4");
		const res = await compileReleaseVideo({
			clips: [
				{ path: audioClip, title: "supertonic voice" },
				{ path: silentClip, title: "inline diff" },
			],
			outputPath: outAudio,
			tag: "v0.97.0",
			titles: false,
			format: "640x360",
			transition: "fade",
			transitionSec: 0.25,
			fps: 30,
		});
		assert.equal(res.hasAudio, true);
		assert.equal(probeVideo(outAudio).hasAudio, true);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});
