import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CANONICAL_PALETTES } from "./check-variety.mjs";
import {
	applyHarmonyTransform,
	contrastRatio,
	deriveReleasePalette,
	extractPeripheralSeedFromMedia,
	extractSeedsFromMedia,
	inferSeedSpec,
	measureBackdropLuminance,
	PALETTE_PRESETS,
	PINE_MTB_DEFAULTS,
	PMNDRE_BASELINE,
	resolveRecommendedTheme,
	rotateHueHct,
	THEME_LUMINANCE_THRESHOLD,
	VALID_HARMONIES,
} from "./derive-palette.mjs";

test("PALETTE_PRESETS covers every canonical palette with hue-aligned neutral (<= 12 deg) and backdropLuminance", async () => {
	for (const pal of CANONICAL_PALETTES) {
		assert.ok(PALETTE_PRESETS[pal], `missing preset for ${pal}`);
		assert.match(PALETTE_PRESETS[pal].seed, /^#[0-9a-f]{6}$/);
		assert.match(PALETTE_PRESETS[pal].neutral, /^#[0-9a-f]{6}$/);
		assert.match(PALETTE_PRESETS[pal].neutralVariant, /^#[0-9a-f]{6}$/);
		assert.ok(
			typeof PALETTE_PRESETS[pal].backdropLuminance === "number" &&
				PALETTE_PRESETS[pal].backdropLuminance >= THEME_LUMINANCE_THRESHOLD,
			`${pal} should declare mid-light studio backdropLuminance >= ${THEME_LUMINANCE_THRESHOLD}`,
		);
	}
	// Verify sage-mineral and olive-brass neutrals no longer clash into muddy brown (#1f1c14)
	// and follow polarity contrast / double inversion (bright studio -> dark cards; dark studio -> light cards)
	const sage = await deriveReleasePalette({ palette: "sage-mineral", harmony: "aligned" });
	assert.notEqual(sage.tokens.dark.bg, "#1f1c14");
	assert.equal(sage.recommendedTheme, "dark");
	const olive = await deriveReleasePalette({ palette: "olive-brass", harmony: "aligned" });
	assert.notEqual(olive.tokens.dark.bg, "#1f1c14");
	assert.equal(olive.recommendedTheme, "dark");

	const nocturne = await deriveReleasePalette({ look: "nocturne-desk" });
	assert.equal(nocturne.recommendedTheme, "light");

	assert.equal(PINE_MTB_DEFAULTS.source, "#5de4c7");
	assert.equal(PINE_MTB_DEFAULTS.neutral, "#1b1e28");
	assert.equal(PINE_MTB_DEFAULTS.neutralVariant, "#767c9d");
	assert.equal(PINE_MTB_DEFAULTS.colorMatch, false);
	assert.equal(PINE_MTB_DEFAULTS.scheme, "tonalSpot");
});

test("inferSeedSpec follows exact deterministic priority cascade", async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-palette-hist-"));
	try {
		const histFile = path.join(tmpDir, "reel-performance.json");
		fs.writeFileSync(
			histFile,
			JSON.stringify({
				reels: [
					{ pr: 500, release: "v0.97.0", palette: "sage-mineral", look: "sage-plaster-atelier" },
					{ pr: 501, release: "v0.97.0", palette: "warm-ochre", status: "retired" },
				],
			}),
		);

		// 1. --seed overrides everything
		const s1 = await inferSeedSpec({ seed: "#A9865E", palette: "nordic-blue", release: "v0.97.0", historyPaths: [histFile] });
		assert.equal(s1.source, "seed");
		assert.equal(s1.seed, "#a9865e");

		// 2. --palette overrides look & history (including historical pmndre-mtb)
		const s2 = await inferSeedSpec({ palette: "dusty-rose", look: "fjord-mineral-atelier", release: "v0.97.0", historyPaths: [histFile] });
		assert.equal(s2.source, "palette");
		assert.equal(s2.palette, "dusty-rose");
		assert.equal(s2.neutralVariant, PALETTE_PRESETS["dusty-rose"].neutralVariant);

		const sHistMtb = await inferSeedSpec({ palette: "pmndre-mtb" });
		assert.equal(sHistMtb.seed, "#5de4c7");
		assert.equal(sHistMtb.neutral, "#1b1e28");
		assert.equal(sHistMtb.neutralVariant, "#767c9d");
		assert.equal(sHistMtb.colorMatch, false);

		// 3. --look resolves special looks and infers canonical palettes
		const s3 = await inferSeedSpec({ look: "nocturne-desk" });
		assert.equal(s3.source, "look");
		assert.equal(s3.palette, "nocturne-desk");
		assert.equal(s3.tertiary, "#c88a4b");

		const s3b = await inferSeedSpec({ look: "celadon-tile-atelier" });
		assert.equal(s3b.source, "look");
		assert.equal(s3b.palette, "teal-ceramic");

		// 4. --release + --history ignores retired entries
		const s5 = await inferSeedSpec({ release: "v0.97.0", historyPaths: [histFile] });
		assert.equal(s5.source, "history");
		assert.equal(s5.palette, "sage-mineral");

		// 5. explicit pmndre baseline
		const sBase = await inferSeedSpec({ palette: "pmndre" });
		assert.equal(sBase.source, "baseline");
		assert.equal(sBase.seed, null);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("extractSeedsFromMedia runs Google MCU QuantizerCelebi + Score across multiple frames and guards pale plaster C < 5", async () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-palette-media-"));
	try {
		const frame1 = path.join(tmpDir, "ochre-frame-1.png");
		const frame2 = path.join(tmpDir, "ochre-frame-2.png");
		const paleFrame = path.join(tmpDir, "pale-limestone.png");

		// Warm ochre studio wall (#c49a6c) around edges with dark IDE (#12141a) covering 76% center
		for (const f of [frame1, frame2]) {
			execFileSync(
				"ffmpeg",
				[
					"-y",
					"-loglevel",
					"error",
					"-f",
					"lavfi",
					"-i",
					"color=c=0xc49a6c:s=320x180:d=0.1",
					"-vf",
					"drawbox=x=40:y=24:w=240:h=132:color=0x12141a:t=fill",
					"-frames:v",
					"1",
					f,
				],
				{ stdio: ["ignore", "pipe", "pipe"] },
			);
		}
		const sampled = await extractSeedsFromMedia([frame1, frame2]);
		assert.ok(sampled, "expected a sampled seed");
		assert.equal(sampled.method, "mcu-celebi-score");
		assert.match(sampled.neutral, /^#[0-9a-f]{6}$/);
		assert.match(sampled.neutralVariant, /^#[0-9a-f]{6}$/);
		assert.ok(sampled.backdropLuminance >= THEME_LUMINANCE_THRESHOLD, `expected light backdrop Y >= 128, got ${sampled.backdropLuminance}`);
		assert.equal(resolveRecommendedTheme({ backdropLuminance: sampled.backdropLuminance }), "dark");
		assert.equal(measureBackdropLuminance(frame1), sampled.backdropLuminance);
		const r = parseInt(sampled.seed.slice(1, 3), 16);
		const b = parseInt(sampled.seed.slice(5, 7), 16);
		assert.ok(r > 150 && r - b > 40, `expected warm ochre border seed, got ${sampled.seed}`);

		// Dark nocturnal studio frame (#242b38 border) resolves to light polarity (polarity contrast)
		const darkFrame = path.join(tmpDir, "nocturne.png");
		execFileSync(
			"ffmpeg",
			[
				"-y",
				"-loglevel",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=c=0x242b38:s=320x180:d=0.1",
				"-frames:v",
				"1",
				darkFrame,
			],
			{ stdio: ["ignore", "pipe", "pipe"] },
		);
		const darkLum = measureBackdropLuminance(darkFrame);
		assert.ok(darkLum < THEME_LUMINANCE_THRESHOLD, `expected dark backdrop Y < 128, got ${darkLum}`);
		assert.equal(resolveRecommendedTheme({ backdropLuminance: darkLum }), "light");

		// Backward-compatible single-path alias
		const single = await extractPeripheralSeedFromMedia(frame1);
		assert.equal(single.seed, sampled.seed);

		// Pale low-chroma limestone (#c9c7c3, C < 5): MUST NOT fall back to Google Blue (#4285f4)
		execFileSync(
			"ffmpeg",
			[
				"-y",
				"-loglevel",
				"error",
				"-f",
				"lavfi",
				"-i",
				"color=c=0xc9c7c3:s=320x180:d=0.1",
				"-vf",
				"drawbox=x=40:y=24:w=240:h=132:color=0x12141a:t=fill",
				"-frames:v",
				"1",
				paleFrame,
			],
			{ stdio: ["ignore", "pipe", "pipe"] },
		);
		const pale = await extractSeedsFromMedia(paleFrame);
		assert.ok(pale, "expected seed from pale limestone");
		assert.notEqual(pale.seed, "#4285f4", "must never leak MCU Google Blue fallback");
		assert.equal(pale.scheme, "neutral");
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("deriveReleasePalette via material-theme-builder guarantees WCAG AA/AAA contrast and historical customColors", async () => {
	for (const pal of ["warm-ochre", "nordic-blue", "sage-mineral", "dusty-rose", "cool-concrete", "pmndre-mtb"]) {
		const res = await deriveReleasePalette({ palette: pal });
		assert.equal(res.palette, pal);
		assert.match(res.css, /:root,\s*\[data-theme="dark"\]/);
		assert.match(res.css, /\[data-theme="light"\]/);

		for (const mode of ["dark", "light"]) {
			const t = res.tokens[mode];
			const crText = contrastRatio(t.text, t.bg);
			const crDim = contrastRatio(t.dim, t.bg);
			const crFaint = contrastRatio(t.faint, t.bg);
			const crBrand = contrastRatio(t.brand, t.bg);
			assert.ok(crText >= 10, `${pal}/${mode} text CR ${crText.toFixed(2)} < 10`);
			assert.ok(crDim >= 5.5, `${pal}/${mode} dim CR ${crDim.toFixed(2)} < 5.5`);
			assert.ok(crFaint >= 4.2, `${pal}/${mode} faint CR ${crFaint.toFixed(2)} < 4.2`);
			assert.ok(crBrand >= 4.5, `${pal}/${mode} brand CR ${crBrand.toFixed(2)} < 4.5`);
			// Semantic customColors (warn/info/plan, blend: false) are populated from MTB
			assert.match(t.warn, /^#[0-9a-f]{6}$/);
			assert.match(t.info, /^#[0-9a-f]{6}$/);
			assert.match(t.plan, /^#[0-9a-f]{6}$/);
		}
		// Dark vs Light customColors adapt tone (warn is lighter in dark than light)
		assert.notEqual(res.tokens.dark.warn, res.tokens.light.warn);
	}

	// Locked brand mode preserves Pine mint in Dark and AA-safe mint in Light
	const locked = await deriveReleasePalette({ palette: "warm-ochre", brandMode: "locked" });
	assert.equal(locked.tokens.dark.brand, "#5de4c7");
	assert.equal(locked.tokens.light.brand, "#00765e");
	assert.ok(contrastRatio(locked.tokens.light.brand, locked.tokens.light.bg) >= 4.5);

	// Baseline returns canonical pmndre without running MTB
	const base = await deriveReleasePalette({ palette: "pmndre" });
	assert.deepEqual(base.tokens, PMNDRE_BASELINE);
	assert.equal(base.recommendedTheme, "dark");
	assert.equal(base.harmony, "aligned");
});

test("SOTA perceptual HCT harmony modes and autonomous chroma arbitration maintain WCAG contrast", async () => {
	// Auto arbitration across all 3 HCT chroma regimes:
	// 1. Achromatic studio (cool-concrete / neutral) -> aligned
	const autoConcrete = await deriveReleasePalette({ palette: "cool-concrete" });
	assert.equal(autoConcrete.harmony, "aligned");

	// 2. Mineral/plaster studio (10 <= C < 42, sage-mineral) -> expressive (M3 H+240° counterpoint)
	const autoSage = await deriveReleasePalette({ palette: "sage-mineral" });
	assert.equal(autoSage.harmony, "expressive");
	assert.equal(autoSage.scheme, "expressive");
	assert.equal(autoSage.studioSeed, PALETTE_PRESETS["sage-mineral"].seed);

	// 3. Vivid high-chroma studio (C >= 42) -> analogous (+30° cohesive shift)
	const autoVivid = await deriveReleasePalette({ seed: "#e63946" });
	assert.equal(autoVivid.harmony, "analogous");
	assert.notEqual(autoVivid.seed, "#e63946");

	// Explicit harmony modes all produce valid WCAG AA/AAA palettes
	for (const h of VALID_HARMONIES.filter((x) => x !== "auto")) {
		const res = await deriveReleasePalette({ palette: "sage-mineral", harmony: h });
		assert.equal(res.harmony, h);
		for (const mode of ["dark", "light"]) {
			const t = res.tokens[mode];
			assert.ok(contrastRatio(t.text, t.bg) >= 10, `${h}/${mode} text CR < 10`);
			assert.ok(contrastRatio(t.brand, t.bg) >= 4.5, `${h}/${mode} brand CR < 4.5`);
		}
	}

	// 60-30-10 rule: complementary rotates accent +180° while keeping studio neutral; complementary-full rotates both
	const comp = await deriveReleasePalette({ palette: "sage-mineral", harmony: "complementary" });
	const compFull = await deriveReleasePalette({ palette: "sage-mineral", harmony: "complementary-full" });
	const aligned = await deriveReleasePalette({ palette: "sage-mineral", harmony: "aligned" });
	assert.equal(comp.neutral, aligned.neutral);
	assert.notEqual(compFull.neutral, aligned.neutral);
	assert.equal(comp.seed, await rotateHueHct(PALETTE_PRESETS["sage-mineral"].seed, 180));

	// Invalid harmony throws cleanly
	await assert.rejects(() => applyHarmonyTransform({ seed: "#638273" }, { harmony: "rainbow-unicorn" }), /Unsupported --harmony/);
});
