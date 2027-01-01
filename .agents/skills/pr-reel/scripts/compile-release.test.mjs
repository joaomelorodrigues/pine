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
	computeCardDurationSec,
	computeEncodeTimeoutMs,
	DEFAULT_INTRO_SEC,
	DEFAULT_OUTRO_SEC,
	formatChapterTimestamps,
	formatFfmetadataChapters,
	formatTimestamp,
	injectBrandLogos,
	listArtDirections,
	listLooks,
	parseFormat,
	probeVideo,
	resolveArtDirection,
	resolveBrandCardsDir,
	resolveLook,
	resolveTargetDimensions,
	resolveTransition,
} from "./compile-release.mjs";
import {
	applyDaToBrief,
	formatDaEnv,
	listWallpaperCandidates,
	renderDaWallpaper,
	resolveDaBundle,
} from "./resolve-da.mjs";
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

test("resolveArtDirection and listArtDirections resolve N:M directions/looks from @pmndre/brand, live --brand-dir overrides, and local paths", () => {
	assert.equal(resolveArtDirection(null), null);
	assert.equal(resolveArtDirection(""), null);

	// Discover directions & looks dynamically from @pmndre/brand without hardcoding the full catalog
	const builtins = listArtDirections({ brandDir: null });
	const slugs = builtins.map((d) => d.slug);
	assert.ok(slugs.includes("swiss-flat"), `expected swiss-flat in @pmndre/brand directions, got ${slugs.join(", ")}`);

	const looks = listLooks({ brandDir: null });
	const lookSlugs = looks.map((l) => l.slug);
	for (const requiredLook of ["alabaster", "basalt", "paper", "slate"]) {
		assert.ok(lookSlugs.includes(requiredLook), `expected ${requiredLook} in @pmndre/brand looks`);
	}
	assert.equal(resolveLook("basalt", { brandDir: null }).palette.bg, "#14161b");

	// Canonical `swiss-flat` supports dual polarity and shared looks (`slate`, `paper`, `basalt`, `alabaster`)
	const swissDefault = resolveArtDirection("swiss-flat", { brandDir: null });
	assert.equal(swissDefault.slug, "swiss-flat");
	assert.equal(swissDefault.source, "brand");
	assert.equal(swissDefault.look, "slate");
	assert.equal(swissDefault.polarity, "dark");
	assert.equal(swissDefault.defaultTransition, "fade");
	assert.ok(swissDefault.lookFile && swissDefault.lookFile.endsWith("slate.md") && fs.existsSync(swissDefault.lookFile));
	assert.ok(swissDefault.lookJsonPath && swissDefault.lookJsonPath.endsWith("look.json") && fs.existsSync(swissDefault.lookJsonPath));

	// Explicit --look override and shorthand `direction/look`
	const swissBasalt = resolveArtDirection("swiss-flat", { brandDir: null, look: "basalt" });
	assert.equal(swissBasalt.slug, "swiss-flat");
	assert.equal(swissBasalt.look, "basalt");
	assert.equal(swissBasalt.polarity, "dark");
	assert.ok(swissBasalt.lookFile && swissBasalt.lookFile.endsWith("basalt.md") && fs.existsSync(swissBasalt.lookFile));

	const shorthand = resolveArtDirection("swiss-flat/alabaster", { brandDir: null });
	assert.equal(shorthand.slug, "swiss-flat");
	assert.equal(shorthand.look, "alabaster");
	assert.equal(shorthand.polarity, "light");
	assert.equal(shorthand.wallpaper.color, "#f4f4f2");

	assert.throws(() => resolveArtDirection("nonexistent-da", { brandDir: null }), /Unknown art direction/);

	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-da-resolve-"));
	try {
		// Live --brand-dir override with a custom studio direction tests Cycles studioModule attachment & look compatibility
		const liveBrand = path.join(tmpDir, "brand");
		const liveStudioDir = path.join(liveBrand, "directions", "custom-studio");
		fs.mkdirSync(liveStudioDir, { recursive: true });
		fs.writeFileSync(path.join(liveStudioDir, "cards.css"), "html { background: #101216; }\n");
		fs.writeFileSync(path.join(liveStudioDir, "studio.py"), "# mock studio module\n");
		fs.writeFileSync(
			path.join(liveStudioDir, "direction.json"),
			JSON.stringify({
				schemaVersion: 1,
				slug: "custom-studio",
				name: "Custom Studio",
				polarity: "dual",
				looks: ["basalt", "alabaster"],
				defaultLook: "basalt",
				cards: { stylesheet: "cards.css", defaultTheme: "dark", defaultTransition: "wipe" },
				reel: {
					studioModule: "studio.py",
					engine: { draft: "eevee", final: "cycles" },
					samples: { draft: 16, test: 32, final: 64 },
					wallpaper: { source: "system", renderer: "studio.py" },
				},
			}),
		);
		// Copy basalt & alabaster look metadata into fixture brand
		const canonicalBasalt = resolveLook("basalt", { brandDir: null });
		const canonicalAlabaster = resolveLook("alabaster", { brandDir: null });
		fs.cpSync(canonicalBasalt.dir, path.join(liveBrand, "looks", "basalt"), { recursive: true });
		fs.cpSync(canonicalAlabaster.dir, path.join(liveBrand, "looks", "alabaster"), { recursive: true });

		const fromBrand = resolveArtDirection("custom-studio", { brandDir: liveBrand });
		assert.equal(fromBrand.source, "brand");
		assert.equal(fromBrand.name, "Custom Studio");
		assert.equal(fromBrand.defaultTransition, "wipe");
		assert.equal(fromBrand.look, "basalt");
		assert.deepEqual(fromBrand.looks, ["basalt", "alabaster"]);
		assert.ok(fromBrand.rendererPath && fromBrand.rendererPath.endsWith(path.join("templates", "cards", "render-card.py")));
		assert.ok(fromBrand.studioModule && fromBrand.studioModule.endsWith(path.join("directions", "custom-studio", "studio.py")));
		assert.deepEqual(fromBrand.engine, { draft: "eevee", final: "cycles" });
		assert.deepEqual(fromBrand.samples, { draft: 16, test: 32, final: 64 });

		// Incompatible look rejected cleanly against the fixture direction
		assert.throws(
			() => resolveArtDirection("custom-studio", { brandDir: liveBrand, look: "slate" }),
			/not compatible with art direction "custom-studio"/,
		);

		// Local ad-hoc directory & single .css file
		const localDir = path.join(tmpDir, "my-experimental-da");
		fs.mkdirSync(localDir, { recursive: true });
		fs.writeFileSync(path.join(localDir, "cards.css"), "html, body { background: #112233; }\n");
		const fromLocalDir = resolveArtDirection(localDir);
		assert.equal(fromLocalDir.source, "local-dir");
		assert.equal(fromLocalDir.slug, "my-experimental-da");

		const standaloneCss = path.join(tmpDir, "quick-test.css");
		fs.writeFileSync(standaloneCss, "html, body { background: #221133; }\n");
		const fromLocalCss = resolveArtDirection(standaloneCss);
		assert.equal(fromLocalCss.source, "local-css");
		assert.equal(fromLocalCss.slug, "quick-test");
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("compileReleaseVideo applies --direction + --look (polarity, default transition, and card CSS)", async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-compile-da-"));
	try {
		const clip = path.join(tmpDir, "clip.mp4");
		makeSyntheticClip(clip, { width: 640, height: 360, durationSec: 1.4, color: "0x232633" });

		// 1. Canonical swiss-flat + basalt in full mode: keeps polarity -> dark and transition -> fade,
		// while letting /pr-reel (MTB) derive an opt-in release palette
		const outBasalt = path.join(tmpDir, "basalt.mp4");
		const cardsBasalt = path.join(tmpDir, "cards-basalt");
		const rBasalt = await compileReleaseVideo({
			clips: [{ path: clip, title: "swiss-flat basalt test" }],
			outputPath: outBasalt,
			tag: "v0.98.0",
			theme: "auto",
			da: "swiss-flat",
			look: "basalt",
			palette: "warm-ochre",
			daMode: "full",
			format: "640x360",
			fps: 30,
			introSec: 1.0,
			cardSec: 0,
			outroSec: 1.0,
			keepCardsDir: cardsBasalt,
		});
		assert.equal(rBasalt.theme, "dark");
		assert.equal(rBasalt.transition, "fade");
		assert.equal(rBasalt.da.slug, "swiss-flat");
		assert.equal(rBasalt.da.mode, "full");
		assert.equal(rBasalt.da.cardRenderer, "css");
		assert.equal(rBasalt.da.look, "basalt");
		assert.deepEqual(rBasalt.da.engine, { draft: "eevee", final: "eevee" });
		assert.equal(rBasalt.palette.name, "warm-ochre");
		assert.notEqual(rBasalt.palette.bg, "#14161b");
		assert.ok(fs.existsSync(path.join(cardsBasalt, "00-intro.png")));
		assert.ok(fs.existsSync(path.join(cardsBasalt, "tokens.css")));
		assert.ok(fs.existsSync(path.join(cardsBasalt, "da-swiss-flat.css")));

		// 1b. Soft mode with direction/look shorthand & explicit transition override
		const outSoft = path.join(tmpDir, "basalt-soft.mp4");
		const rSoft = await compileReleaseVideo({
			clips: [{ path: clip, title: "soft mode test" }],
			outputPath: outSoft,
			tag: "v0.98.0",
			theme: "auto",
			da: "swiss-flat/basalt",
			daMode: "soft",
			palette: "warm-ochre",
			transition: "cut",
			format: "640x360",
			fps: 30,
			introSec: 1.0,
			cardSec: 0,
			outroSec: 1.0,
		});
		assert.equal(rSoft.da.mode, "soft");
		assert.equal(rSoft.da.cardRenderer, "css");
		assert.equal(rSoft.palette.name, "warm-ochre");
		assert.equal(rSoft.transition, "cut");

		// 2. Explicit transition & local ad-hoc CSS override work cleanly
		const customCss = path.join(tmpDir, "vivid-test.css");
		fs.writeFileSync(customCss, "html, body { background: #101418 !important; }\n.guides { display: none; }\n");
		const outCustom = path.join(tmpDir, "custom.mp4");
		const rCustom = await compileReleaseVideo({
			clips: [{ path: clip, title: "custom css test" }],
			outputPath: outCustom,
			tag: "v0.98.0",
			theme: "dark",
			da: customCss,
			transition: "cut",
			format: "640x360",
			fps: 30,
			introSec: 1.0,
			cardSec: 0,
			outroSec: 1.0,
		});
		assert.equal(rCustom.transition, "cut");
		assert.equal(rCustom.da.slug, "vivid-test");
		assert.equal(rCustom.da.source, "local-css");
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("resolve-da applies 3D engine + N:M look onto brief.json and wires REEL_LOOKS for device-reel", () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-resolve-da-"));
	try {
		const briefPath = path.join(tmpDir, "brief.json");
		fs.writeFileSync(
			briefPath,
			JSON.stringify(
				{
					title: "Test DA reel",
					output: "test-da-reel",
					devices: [
						{ name: "laptop", model: "models/laptop.glb", colour: "silver", wallpaper: "macOS Sonoma purple" },
						{ name: "phone", model: "models/phone.glb", colour: "black", wallpaper: "the app, full screen" },
					],
					story: [{ beat: "show", action: "opens the feature", device: "laptop" }],
					duration_seconds: 8,
					engine: { draft: "eevee", final: "eevee" },
					look: "placeholder",
					fidelity: { real: ["the app"], reproduced: [], elide: [] },
					privacy: [],
					delivery: { resolution: [1920, 1080], fps: 60, sound: false, end_card: "brand outro" },
					credits: [{ asset: "laptop model" }],
				},
				null,
				2,
			),
		);

		const { brief, bundle } = applyDaToBrief(briefPath, "swiss-flat", { look: "basalt", brandDir: null });
		assert.deepEqual(brief.engine, { draft: "eevee", final: "eevee" });
		assert.equal(brief.look, "basalt");
		assert.match(brief.devices[0].wallpaper, /basalt mineral/i);
		assert.equal(brief.devices[1].wallpaper, "the app, full screen");
		assert.equal(bundle.samples.final, 32);
		assert.equal(bundle.wallpaper.color, "#14161b");
		assert.ok(bundle.lookFile.endsWith("basalt.md"));
		assert.ok(bundle.lookJsonPath.endsWith("look.json"));
		assert.ok(fs.existsSync(bundle.lookFile));

		const envText = formatDaEnv(bundle);
		assert.match(envText, /export PINE_DA='swiss-flat'/);
		assert.match(envText, /export PINE_DA_POLARITY='dark'/);
		assert.match(envText, /export PINE_DA_STORYBOARD_CSS='.*storyboard\/storyboard\.css'/);
		assert.match(envText, /export PINE_DA_STORYBOARD_MARK='.*logos\/pine-mark-dark\.svg'/);
		assert.match(envText, /export PINE_DA_LOOK='basalt'/);
		assert.match(envText, /export PINE_DA_LOOK_JSON='/);
		assert.match(envText, /export PINE_DA_LOOKS='slate,paper,basalt,alabaster'/);
		assert.match(envText, /export REEL_LOOKS='/);
		assert.match(envText, /export PINE_DA_ENGINE_FINAL='eevee'/);
		assert.match(envText, /export PINE_DA_SAMPLES_FINAL='32'/);
		assert.match(envText, /export PINE_DA_WALLPAPER='Monolithic matte dark basalt/);
		assert.match(envText, /export PINE_DA_WALLPAPER_SOURCE='auto'/);
		assert.match(envText, /export PINE_DA_WALLPAPER_COLOR='#14161b'/);

		// Verify persisted brief.json matches and default look is `slate`
		const persisted = JSON.parse(fs.readFileSync(briefPath, "utf8"));
		assert.equal(persisted.look, "basalt");
		const swissBundle = resolveDaBundle("swiss-flat", { brandDir: null });
		assert.deepEqual(swissBundle.engine, { draft: "eevee", final: "eevee" });
		assert.equal(swissBundle.look, "slate");
		assert.deepEqual(swissBundle.looks, ["slate", "paper", "basalt", "alabaster"]);

		// Verify configurable wallpaper sources: library picker (closest color/polarity match) & solid
		const wpLib = path.join(tmpDir, "wp-library");
		fs.mkdirSync(wpLib, { recursive: true });
		for (const [name, hex] of [
			["bright-yellow.png", "#ffe066"],
			["deep-basalt.png", "#16181e"],
			["soft-alabaster.png", "#f1f1ef"],
		]) {
			execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `color=c=${hex}:s=64x40:d=1`, "-frames:v", "1", path.join(wpLib, name)]);
		}

		// Verify Solid Colors, thumbnail, and calibration files are skipped by listWallpaperCandidates
		const solidDir = path.join(wpLib, "Solid Colors");
		const thumbDir = path.join(wpLib, ".thumbnails");
		fs.mkdirSync(solidDir, { recursive: true });
		fs.mkdirSync(thumbDir, { recursive: true });
		fs.writeFileSync(path.join(solidDir, "Silver.png"), "stub");
		fs.writeFileSync(path.join(thumbDir, "Sonoma.heic"), "stub");
		fs.writeFileSync(path.join(wpLib, "Sonoma Horizon Thumbnail@2x.png"), "stub");
		fs.writeFileSync(path.join(wpLib, "Calibrate 5120x2880.jpg"), "stub");
		const candidates = listWallpaperCandidates([wpLib]).map((p) => path.basename(p));
		assert.deepEqual(candidates, ["bright-yellow.png", "deep-basalt.png", "soft-alabaster.png"]);

		const basaltWp = path.join(tmpDir, "out-basalt-wp.png");
		const rLibDark = renderDaWallpaper(basaltWp, "swiss-flat", {
			look: "basalt",
			width: 160,
			height: 100,
			source: "library",
			wallpaperDir: wpLib,
			brandDir: null,
		});
		assert.equal(rLibDark.renderer, "library");
		assert.ok(rLibDark.pickedPath.endsWith("deep-basalt.png"));
		assert.ok(fs.existsSync(basaltWp));

		const alabasterWp = path.join(tmpDir, "out-alabaster-wp.png");
		const rLibLight = renderDaWallpaper(alabasterWp, "swiss-flat/alabaster", {
			width: 160,
			height: 100,
			source: "library",
			wallpaperDir: wpLib,
			brandDir: null,
		});
		assert.equal(rLibLight.renderer, "library");
		assert.ok(rLibLight.pickedPath.endsWith("soft-alabaster.png"));

		const solidWp = path.join(tmpDir, "out-solid-wp.png");
		const rSolid = renderDaWallpaper(solidWp, "swiss-flat", {
			width: 160,
			height: 100,
			source: "solid",
			brandDir: null,
		});
		assert.equal(rSolid.renderer, "solid");
		assert.equal(rSolid.color, "#1b1e28");
		assert.ok(fs.existsSync(solidWp));

		assert.throws(
			() => renderDaWallpaper(solidWp, "swiss-flat", { source: "invalid-source", brandDir: null }),
			/Invalid wallpaper source/,
		);

		// Verify release-wide direction lock in check-variety.mjs
		const histPath = path.join(tmpDir, "reel-performance.json");
		fs.writeFileSync(
			histPath,
			JSON.stringify(
				{
					reels: [
						{
							pr: 601,
							release: "v0.98.0",
							direction: "swiss-flat",
							palette: "cool-concrete",
							look: "basalt",
							surface: "monolithic-basalt",
							lighting: "architectural-chiaroscuro",
							backdrop: "basalt-monolith",
							device: "iphone-17-pro",
							theme: "github-dark",
							mode: "3d",
						},
					],
				},
				null,
				2,
			),
		);
		const checkVarietyScript = path.resolve(path.dirname(new URL(import.meta.url).pathname), "check-variety.mjs");
		const showOut = JSON.parse(
			execFileSync("node", [checkVarietyScript, "--history", histPath, "--release", "v0.98.0", "--show"], {
				encoding: "utf8",
			}),
		);
		assert.equal(showOut.lockedByRelease.direction, "swiss-flat");
		let rejected = false;
		try {
			execFileSync("node", [
				checkVarietyScript,
				"--history",
				histPath,
				"--release",
				"v0.98.0",
				"--candidate",
				JSON.stringify({
					direction: "custom-direction",
					palette: "cool-concrete",
					look: "basalt",
					surface: "monolithic-basalt",
					lighting: "architectural-chiaroscuro",
					backdrop: "basalt-monolith",
				}),
			]);
		} catch {
			rejected = true;
		}
		assert.equal(rejected, true, "check-variety must reject a mismatched direction within the same release");
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("resolveBrandCardsDir and injectBrandLogos consume generic card templates and live SVGs directly from @pmndre/brand", () => {
	const canonicalCardsDir = resolveBrandCardsDir(null);
	assert.ok(fs.existsSync(path.join(canonicalCardsDir, "card-base.css")));
	assert.ok(fs.existsSync(path.join(canonicalCardsDir, "intro.html")));
	assert.ok(fs.existsSync(path.join(canonicalCardsDir, "feature.html")));
	assert.ok(fs.existsSync(path.join(canonicalCardsDir, "outro.html")));

	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-brand-logo-"));
	try {
		const logosDir = path.join(tmpDir, "logos");
		fs.mkdirSync(logosDir, { recursive: true });
		fs.writeFileSync(
			path.join(logosDir, "pine-mark-dark.svg"),
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" fill="none"><path d="M10 10H790V790H10Z" fill="white"/></svg>\n',
		);
		fs.writeFileSync(
			path.join(logosDir, "pinecone-mark-dark.svg"),
			'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" fill="none"><path d="M0 280H240V560H520V800H0V280Z" fill="white"/></svg>\n',
		);
		for (const file of ["intro.html", "outro.html"]) {
			const raw = fs.readFileSync(path.join(canonicalCardsDir, file), "utf8");
			assert.match(raw, /data-brand-logo="pine-mark"/);
			assert.match(raw, /viewBox="0 0 800 800"/);
			const injected = injectBrandLogos(raw, tmpDir);
			assert.match(injected, /viewBox="0 0 800 800"/);
			assert.match(injected, /M10 10H790V790H10Z/);
			assert.match(injected, /fill="currentColor"/);
			assert.doesNotMatch(injected, /fill="white"/);

			// Product logo override (?logo=pinecone-mark) swaps in Pinecone's mark dynamically
			const pinecone = injectBrandLogos(raw, tmpDir, "pinecone-mark");
			assert.match(pinecone, /data-brand-logo="pinecone-mark"/);
			assert.match(pinecone, /M0 280H240V560H520V800H0V280Z/);
		}

		// Live --brand-dir override of cards/ takes precedence over canonical checkout
		const overrideCards = path.join(tmpDir, "cards");
		fs.mkdirSync(overrideCards, { recursive: true });
		fs.writeFileSync(path.join(overrideCards, "intro.html"), "<html><body>custom</body></html>\n");
		assert.equal(resolveBrandCardsDir(tmpDir), overrideCards);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("compileReleaseVideo defaults to canonical pmndre palette and renders chevron-only intro", async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-pmndre-default-"));
	try {
		const clipPath = path.join(tmpDir, "clip.mp4");
		makeSyntheticClip(clipPath, { width: 1280, height: 720, color: "0xa9865e", durationSec: 2.0 });

		const outMp4 = path.join(tmpDir, "out.mp4");
		const res = await compileReleaseVideo({
			clips: [{ path: clipPath, title: "sample feature" }],
			outputPath: outMp4,
			tag: "v0.99.0",
			date: "dec 2026",
			da: "swiss-flat",
			daMode: "soft",
			format: "16:9",
			introSec: 1.0,
			cardSec: 0.8,
			outroSec: 1.0,
		});
		assert.equal(res.palette.name, "pmndre");
		assert.equal(res.palette.source, "baseline");
		assert.equal(res.palette.bg, "#1b1e28");

		// Explicit opt-in --from-media still derives a palette when requested
		const outOptIn = path.join(tmpDir, "out-optin.mp4");
		const resOptIn = await compileReleaseVideo({
			clips: [{ path: clipPath, title: "sample feature" }],
			outputPath: outOptIn,
			tag: "v0.99.0",
			date: "dec 2026",
			da: "swiss-flat",
			daMode: "soft",
			format: "16:9",
			fromMedia: clipPath,
			introSec: 1.0,
			cardSec: 0.8,
			outroSec: 1.0,
		});
		assert.equal(resOptIn.palette.source, "media");

		// Intro card template from @pmndre/brand/cards uses canonical 800x800 chevron mark
		const introHtml = fs.readFileSync(path.join(resolveBrandCardsDir(null), "intro.html"), "utf8");
		assert.match(introHtml, /M560 0H280V240H560V520H800V0H560Z/);
		assert.doesNotMatch(introHtml, /3280 800/);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("computeCardDurationSec scales intertitle duration by word count plus cross-fade overhead", () => {
	assert.equal(DEFAULT_INTRO_SEC, 2.8);
	assert.equal(DEFAULT_OUTRO_SEC, 2.8);

	// Short 2-word title hits minimum 1.9s opaque hold + 2 * 0.42s fade = 2.74s
	assert.equal(computeCardDurationSec("wake word", { transitionSec: 0.42 }), 2.74);

	// Medium 8-word title gets ~3.0s opaque hold + 0.84s fade = ~3.83s
	const med = computeCardDurationSec("pause and resume agent schedules alongside event subscriptions", {
		transitionSec: 0.42,
	});
	assert.ok(med >= 3.7 && med <= 4.0, `expected medium 8-word card in [3.7, 4.0], got ${med}`);

	// Long 13-word title caps at 3.6s opaque hold + 0.84s fade = 4.44s
	assert.equal(
		computeCardDurationSec("show active Read Aloud tab indicator and jump button across tabs and windows", {
			transitionSec: 0.42,
		}),
		4.44,
	);

	// Hard cut (transitionSec = 0) adds zero fade overhead
	assert.equal(computeCardDurationSec("wake word", { transitionSec: 0 }), 1.9);
});

test("computeEncodeTimeoutMs scales with HEVC, resolution, and segment count", () => {
	assert.equal(computeEncodeTimeoutMs({ isHighRes: false, codec: "h264", segmentCount: 3 }), 600_000);
	assert.equal(computeEncodeTimeoutMs({ isHighRes: false, codec: "hevc", segmentCount: 3 }), 1_800_000);
	assert.equal(computeEncodeTimeoutMs({ isHighRes: false, codec: "hevc", segmentCount: 26 }), 2_340_000);
	assert.equal(computeEncodeTimeoutMs({ isHighRes: true, codec: "h264", segmentCount: 26 }), 2_340_000);
});

