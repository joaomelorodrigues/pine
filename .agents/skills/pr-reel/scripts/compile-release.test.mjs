import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	buildXfadeFilterGraph,
	compileReleaseVideo,
	parseFormat,
	probeVideo,
	resolveTargetDimensions,
} from "./compile-release.mjs";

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

test("buildXfadeFilterGraph chains pure fade transitions with exact offsets", () => {
	const g = buildXfadeFilterGraph(
		[{ durationSec: 2.2 }, { durationSec: 1.7 }, { durationSec: 4.0 }, { durationSec: 2.4 }],
		{ width: 1280, height: 720, fps: 30, fadeSec: 0.42, padColor: "#1b1e28" },
	);
	assert.equal(g.outputLabel, "[vout]");
	assert.match(g.filterComplex, /xfade=transition=fade:duration=0\.420:offset=1\.780\[xf1\]/);
	assert.match(g.filterComplex, /xfade=transition=fade:duration=0\.420:offset=3\.060\[xf2\]/);
	assert.match(g.filterComplex, /xfade=transition=fade:duration=0\.420:offset=6\.640\[vout\]/);
	assert.ok(Math.abs(g.totalDurationSec - (2.2 + 1.7 + 4.0 + 2.4 - 3 * 0.42)) < 0.01);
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
		makeSyntheticClip(clip16x9, { width: 1280, height: 720, durationSec: 1.5, color: "0x232633" });
		makeSyntheticClip(clip9x16, { width: 720, height: 1280, durationSec: 1.5, color: "0x1e212c" });

		// 1. 16:9 Dark (auto-detected from clip)
		const out16x9 = path.join(tmpDir, "out-16x9-dark.mp4");
		const cards16x9 = path.join(tmpDir, "cards-16x9");
		const r1 = await compileReleaseVideo({
			clips: [{ path: clip16x9, title: "live updates", subtitle: "native ios notifications", prNumber: 542, surface: "mobile · ios 27" }],
			outputPath: out16x9,
			tag: "v0.97.0",
			theme: "dark",
			format: "auto",
			introSec: 1.2,
			cardSec: 1.0,
			outroSec: 1.2,
			fadeSec: 0.3,
			keepCardsDir: cards16x9,
		});
		assert.equal(r1.width, 1280);
		assert.equal(r1.height, 720);
		assert.equal(r1.cardCount, 3);
		const p1 = probeVideo(out16x9);
		assert.equal(p1.width, 1280);
		assert.equal(p1.height, 720);
		assert.ok(p1.durationSec > 3.5 && p1.durationSec < 4.5, `unexpected duration ${p1.durationSec}`);
		assert.ok(fs.existsSync(path.join(cards16x9, "00-intro.png")));
		assert.ok(fs.existsSync(path.join(cards16x9, "card-01.png")));
		assert.ok(fs.existsSync(path.join(cards16x9, "99-outro.png")));

		// 2. 9:16 Light (vertical portrait)
		const out9x16 = path.join(tmpDir, "out-9x16-light.mp4");
		const r2 = await compileReleaseVideo({
			clips: [{ path: clip9x16, title: "inline diff review", subtitle: "staged hunks on tablet", prNumber: 549, surface: "tablet · ipados 27" }],
			outputPath: out9x16,
			tag: "v0.97.0",
			theme: "light",
			format: "9:16-sd",
			introSec: 1.2,
			cardSec: 1.0,
			outroSec: 1.2,
			fadeSec: 0.3,
		});
		assert.equal(r2.width, 720);
		assert.equal(r2.height, 1280);
		assert.equal(r2.theme, "light");

		// 3. 1:1 Square Dark
		const out1x1 = path.join(tmpDir, "out-1x1-dark.mp4");
		const r3 = await compileReleaseVideo({
			clips: [{ path: clip16x9, title: "agent picker" }],
			outputPath: out1x1,
			tag: "v0.97.0",
			theme: "dark",
			format: "1:1-sd",
			introSec: 1.0,
			cardSec: 0,
			outroSec: 1.0,
			fadeSec: 0.25,
		});
		assert.equal(r3.width, 720);
		assert.equal(r3.height, 720);
		assert.equal(r3.cardCount, 2);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});
