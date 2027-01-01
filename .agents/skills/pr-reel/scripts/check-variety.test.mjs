import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
	CANONICAL_CAMERAS,
	CANONICAL_LIGHTING,
	evaluateVariety,
	extractParams,
	formatPrReelCommand,
	resolveAllowedLightingForLook,
} from "./check-variety.mjs";

const makeEntry = (fields) => extractParams(fields);

test("camera is release-scoped: locks within the same release and exposes availableCameras", () => {
	const history = [
		makeEntry({
			pr: 601,
			release: "v0.98.0",
			direction: "swiss-flat",
			palette: "cool-concrete",
			look: "basalt",
			surface: "monolithic-basalt",
			lighting: "architectural-chiaroscuro",
			backdrop: "basalt-monolith",
			camera: "alexa35-master-macro",
			cameraMove: "slow-orbit-right",
			device: "iphone-17-pro",
			theme: "tokyo-night",
			mode: "3d",
		}),
	];

	const show = evaluateVariety(history, null, { release: "v0.98.0" });
	assert.equal(show.lockedByRelease.camera, "alexa35-master-macro");
	assert.deepEqual(show.availableCameras, ["alexa35-master-macro"]);

	// Matching camera in the same release passes
	const matching = evaluateVariety(
		history,
		makeEntry({
			release: "v0.98.0",
			direction: "swiss-flat",
			palette: "cool-concrete",
			look: "basalt",
			surface: "monolithic-basalt",
			lighting: "architectural-chiaroscuro",
			backdrop: "basalt-monolith",
			camera: "alexa35-master-macro",
			cameraMove: "dolly-push-in",
			device: "galaxy-tab-s8-ultra",
			theme: "catppuccin-mocha",
			mode: "3d",
		}),
		{ release: "v0.98.0" },
	);
	assert.equal(matching.ok, true, `expected matching camera to pass, got: ${JSON.stringify(matching.violations)}`);

	// Mismatched camera in the same release is rejected
	const mismatched = evaluateVariety(
		history,
		makeEntry({
			release: "v0.98.0",
			direction: "swiss-flat",
			palette: "cool-concrete",
			look: "basalt",
			surface: "monolithic-basalt",
			lighting: "architectural-chiaroscuro",
			backdrop: "basalt-monolith",
			camera: "leica-apo-75",
			cameraMove: "dolly-push-in",
			device: "galaxy-tab-s8-ultra",
			theme: "catppuccin-mocha",
			mode: "3d",
		}),
		{ release: "v0.98.0" },
	);
	assert.equal(mismatched.ok, false);
	assert.equal(mismatched.violations.length, 1);
	assert.equal(mismatched.violations[0].param, "camera");
	assert.equal(mismatched.violations[0].required, "alexa35-master-macro");
	assert.match(mismatched.violations[0].rule, /locked for release v0\.98\.0/);
});

test("camera enforces 2-release cooldown across releases and rotates cleanly across the 4 iconic kits", () => {
	assert.deepEqual(CANONICAL_CAMERAS, [
		"alexa35-master-macro",
		"hasselblad-xcd-120-macro",
		"leica-apo-75",
		"cooke-s4-vision3",
	]);

	const history = [
		makeEntry({
			pr: 601,
			release: "v0.98.0",
			camera: "alexa35-master-macro",
		}),
		makeEntry({
			pr: 602,
			release: "v0.98.0",
			camera: "alexa35-master-macro",
		}),
		makeEntry({
			pr: 610,
			release: "v0.99.0",
			camera: "hasselblad-xcd-120-macro",
		}),
	];

	// v0.100.0: prior 2 releases used alexa35-master-macro and hasselblad-xcd-120-macro -> both on cooldown
	const show100 = evaluateVariety(history, null, { release: "v0.100.0" });
	assert.equal(show100.lockedByRelease.camera, undefined);
	assert.deepEqual(show100.blockedByReleaseParam.camera, {
		cooldownReleases: 2,
		values: ["alexa35-master-macro", "hasselblad-xcd-120-macro"],
	});
	assert.deepEqual(show100.availableCameras, ["leica-apo-75", "cooke-s4-vision3"]);

	// Reusing v0.98.0's camera on v0.100.0 (2 releases ago) is blocked
	const blocked = evaluateVariety(history, makeEntry({ camera: "alexa35-master-macro" }), {
		release: "v0.100.0",
	});
	assert.equal(blocked.ok, false);
	assert.equal(blocked.violations[0].param, "camera");
	assert.equal(blocked.violations[0].rule, "cooldown 2 release(s)");
	assert.equal(blocked.violations[0].releasesAgo, 2);

	// Picking an off-cooldown kit on v0.100.0 passes
	const allowed = evaluateVariety(history, makeEntry({ camera: "leica-apo-75" }), {
		release: "v0.100.0",
	});
	assert.equal(allowed.ok, true);

	// v0.101.0: after v0.100.0 used leica-apo-75, alexa35-master-macro (3 releases ago) unlocks again
	const historyWith100 = [...history, makeEntry({ pr: 620, release: "v0.100.0", camera: "leica-apo-75" })];
	const show101 = evaluateVariety(historyWith100, null, { release: "v0.101.0" });
	assert.deepEqual(show101.availableCameras, ["alexa35-master-macro", "cooke-s4-vision3"]);

	const unlocked = evaluateVariety(historyWith100, makeEntry({ camera: "alexa35-master-macro" }), {
		release: "v0.101.0",
	});
	assert.equal(unlocked.ok, true);
});

test("camera remains optional on historical entries and callers omitting camera", () => {
	const legacyHistory = [
		makeEntry({
			pr: 500,
			release: "v0.96.0",
			direction: "swiss-flat",
			palette: "warm-ochre",
			look: "limestone",
			surface: "travertine",
			lighting: "morning-sun",
			backdrop: "warm-studio",
			device: "iphone-17-pro",
			theme: "dracula",
		}),
		makeEntry({
			pr: 510,
			release: "v0.97.0",
			direction: "swiss-flat",
			palette: "sage-mineral",
			look: "sage-plaster",
			surface: "limewash",
			lighting: "soft-north",
			backdrop: "sage-wall",
			device: "macbook-pro-16",
			theme: "nord",
		}),
	];

	// Candidate omitting camera against legacy history passes without requiring camera
	const noCamera = evaluateVariety(
		legacyHistory,
		makeEntry({
			direction: "swiss-flat",
			palette: "nordic-blue",
			look: "fjord-atelier",
			surface: "slate-desk",
			lighting: "north-window-editorial",
			backdrop: "fjord-wall",
			device: "galaxy-s25-ultra",
			theme: "tokyo-night",
		}),
		{ release: "v0.98.0" },
	);
	assert.equal(noCamera.ok, true, `legacy caller without camera should pass: ${JSON.stringify(noCamera.violations)}`);
	assert.deepEqual(noCamera.availableCameras, CANONICAL_CAMERAS);

	// Candidate providing camera against legacy history without camera passes cleanly
	const withCamera = evaluateVariety(
		legacyHistory,
		makeEntry({
			direction: "swiss-flat",
			palette: "nordic-blue",
			look: "fjord-atelier",
			surface: "slate-desk",
			lighting: "north-window-editorial",
			backdrop: "fjord-wall",
			camera: "cooke-s4-vision3",
			device: "galaxy-s25-ultra",
			theme: "tokyo-night",
		}),
		{ release: "v0.98.0" },
	);
	assert.equal(withCamera.ok, true);

	// Caller omitting camera within a release that already locked camera still does not throw a missing-camera error
	const lockedHistory = [
		...legacyHistory,
		makeEntry({
			pr: 601,
			release: "v0.98.0",
			direction: "swiss-flat",
			palette: "nordic-blue",
			look: "fjord-atelier",
			surface: "slate-desk",
			lighting: "north-window-editorial",
			backdrop: "fjord-wall",
			camera: "cooke-s4-vision3",
			device: "galaxy-s25-ultra",
			theme: "tokyo-night",
		}),
	];
	const omittedInLockedRelease = evaluateVariety(
		lockedHistory,
		makeEntry({
			direction: "swiss-flat",
			palette: "nordic-blue",
			look: "fjord-atelier",
			surface: "slate-desk",
			lighting: "north-window-editorial",
			backdrop: "fjord-wall",
			device: "dell-xps-laptop",
			theme: "kanagawa",
		}),
		{ release: "v0.98.0" },
	);
	assert.equal(
		omittedInLockedRelease.ok,
		true,
		`expected omitted camera in locked release to pass: ${JSON.stringify(omittedInLockedRelease.violations)}`,
	);
});

test("cameraMove stays per-reel (not release-locked) while camera is release-locked", () => {
	const history = [
		makeEntry({
			pr: 601,
			release: "v0.98.0",
			camera: "hasselblad-xcd-120-macro",
			cameraMove: "slow-orbit-right",
		}),
	];

	// Changing cameraMove within the same release is allowed
	const freshMove = evaluateVariety(
		history,
		makeEntry({
			camera: "hasselblad-xcd-120-macro",
			cameraMove: "dolly-push-in",
		}),
		{ release: "v0.98.0" },
	);
	assert.equal(freshMove.ok, true);
	assert.equal(freshMove.lockedByRelease.cameraMove, undefined);
	assert.equal(freshMove.lockedByRelease.camera, "hasselblad-xcd-120-macro");

	// Repeating the exact same cameraMove on the next reel violates per-reel cooldown (default 3)
	const repeatedMove = evaluateVariety(
		history,
		makeEntry({
			camera: "hasselblad-xcd-120-macro",
			cameraMove: "slow-orbit-right",
		}),
		{ release: "v0.98.0" },
	);
	assert.equal(repeatedMove.ok, false);
	assert.equal(repeatedMove.violations.length, 1);
	assert.equal(repeatedMove.violations[0].param, "cameraMove");
	assert.equal(repeatedMove.violations[0].rule, "cooldown 3");
});

test("check-variety CLI exits 0 on valid release camera and 1 on camera violation", () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-variety-cam-"));
	try {
		const histPath = path.join(tmpDir, "reel-performance.json");
		fs.writeFileSync(
			histPath,
			JSON.stringify(
				{
					reels: [
						{
							pr: 601,
							release: "v0.98.0",
							camera: "alexa35-master-macro",
							cameraMove: "slow-orbit-right",
						},
					],
				},
				null,
				2,
			),
		);
		const script = path.resolve(path.dirname(new URL(import.meta.url).pathname), "check-variety.mjs");

		const showOut = JSON.parse(
			execFileSync("node", [script, "--history", histPath, "--release", "v0.98.0", "--show"], {
				encoding: "utf8",
			}),
		);
		assert.equal(showOut.lockedByRelease.camera, "alexa35-master-macro");
		assert.deepEqual(showOut.availableCameras, ["alexa35-master-macro"]);

		const okOut = JSON.parse(
			execFileSync(
				"node",
				[
					script,
					"--history",
					histPath,
					"--release",
					"v0.98.0",
					"--candidate",
					JSON.stringify({ camera: "alexa35-master-macro", cameraMove: "gentle-tilt-up" }),
				],
				{ encoding: "utf8" },
			),
		);
		assert.equal(okOut.ok, true);

		assert.throws(() => {
			execFileSync(
				"node",
				[
					script,
					"--history",
					histPath,
					"--release",
					"v0.98.0",
					"--candidate",
					JSON.stringify({ camera: "cooke-s4-vision3", cameraMove: "gentle-tilt-up" }),
				],
				{ encoding: "utf8", stdio: "pipe" },
			);
		});
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("lighting is release-scoped: locks within the same release and exposes availableLighting", () => {
	assert.deepEqual(CANONICAL_LIGHTING, [
		"layered-gradient-scrim",
		"darkfield-rim-hero",
		"swiss-industrial-tabletop",
		"architectural-chiaroscuro",
		"north-window-editorial",
	]);

	const history = [
		makeEntry({
			pr: 701,
			release: "v0.98.0",
			direction: "swiss-flat",
			palette: "cool-concrete",
			look: "basalt",
			surface: "monolithic-basalt",
			lighting: "darkfield-rim-hero",
			backdrop: "basalt-monolith",
			camera: "alexa35-master-macro",
			device: "iphone-17-pro",
			theme: "tokyo-night",
			mode: "3d",
		}),
	];

	const show = evaluateVariety(history, null, { release: "v0.98.0" });
	assert.equal(show.lockedByRelease.lighting, "darkfield-rim-hero");
	assert.deepEqual(show.availableLighting, ["darkfield-rim-hero"]);

	// Matching lighting in the same release passes
	const matching = evaluateVariety(
		history,
		makeEntry({
			release: "v0.98.0",
			direction: "swiss-flat",
			palette: "cool-concrete",
			look: "basalt",
			surface: "monolithic-basalt",
			lighting: "darkfield-rim-hero",
			backdrop: "basalt-monolith",
			camera: "alexa35-master-macro",
			device: "galaxy-tab-s8-ultra",
			theme: "catppuccin-mocha",
			mode: "3d",
		}),
		{ release: "v0.98.0" },
	);
	assert.equal(matching.ok, true, `expected matching lighting to pass, got: ${JSON.stringify(matching.violations)}`);

	// Mismatched lighting in the same release is rejected
	const mismatched = evaluateVariety(
		history,
		makeEntry({
			release: "v0.98.0",
			direction: "swiss-flat",
			palette: "cool-concrete",
			look: "basalt",
			surface: "monolithic-basalt",
			lighting: "architectural-chiaroscuro",
			backdrop: "basalt-monolith",
			camera: "alexa35-master-macro",
			device: "galaxy-tab-s8-ultra",
			theme: "catppuccin-mocha",
			mode: "3d",
		}),
		{ release: "v0.98.0" },
	);
	assert.equal(mismatched.ok, false);
	assert.equal(mismatched.violations.length, 1);
	assert.equal(mismatched.violations[0].param, "lighting");
	assert.equal(mismatched.violations[0].required, "darkfield-rim-hero");
	assert.match(mismatched.violations[0].rule, /locked for release v0\.98\.0/);
});

test("lighting enforces 2-release cooldown across releases and rotates cleanly", () => {
	const history = [
		makeEntry({
			pr: 701,
			release: "v0.98.0",
			lighting: "darkfield-rim-hero",
		}),
		makeEntry({
			pr: 702,
			release: "v0.98.0",
			lighting: "darkfield-rim-hero",
		}),
		makeEntry({
			pr: 710,
			release: "v0.99.0",
			lighting: "layered-gradient-scrim",
		}),
	];

	// v0.100.0: prior 2 releases used darkfield-rim-hero and layered-gradient-scrim -> both on cooldown
	const show100 = evaluateVariety(history, null, { release: "v0.100.0" });
	assert.equal(show100.lockedByRelease.lighting, undefined);
	assert.deepEqual(show100.blockedByReleaseParam.lighting, {
		cooldownReleases: 2,
		values: ["darkfield-rim-hero", "layered-gradient-scrim"],
	});
	assert.deepEqual(show100.availableLighting, [
		"swiss-industrial-tabletop",
		"architectural-chiaroscuro",
		"north-window-editorial",
	]);
	assert.deepEqual(show100.availableLightingByPolarity, {
		dark: ["architectural-chiaroscuro", "north-window-editorial"],
		light: ["swiss-industrial-tabletop", "architectural-chiaroscuro", "north-window-editorial"],
	});

	// Reusing v0.98.0's lighting on v0.100.0 (2 releases ago) is blocked
	const blocked = evaluateVariety(history, makeEntry({ lighting: "darkfield-rim-hero" }), {
		release: "v0.100.0",
	});
	assert.equal(blocked.ok, false);
	assert.equal(blocked.violations[0].param, "lighting");
	assert.equal(blocked.violations[0].rule, "cooldown 2 release(s)");
	assert.equal(blocked.violations[0].releasesAgo, 2);

	// Picking an off-cooldown profile on v0.100.0 passes
	const allowed = evaluateVariety(history, makeEntry({ lighting: "architectural-chiaroscuro" }), {
		release: "v0.100.0",
	});
	assert.equal(allowed.ok, true);

	// v0.101.0: after v0.100.0 used architectural-chiaroscuro, darkfield-rim-hero (3 releases ago) unlocks again
	const historyWith100 = [
		...history,
		makeEntry({ pr: 720, release: "v0.100.0", lighting: "architectural-chiaroscuro" }),
	];
	const show101 = evaluateVariety(historyWith100, null, { release: "v0.101.0" });
	assert.deepEqual(show101.availableLighting, [
		"darkfield-rim-hero",
		"swiss-industrial-tabletop",
		"north-window-editorial",
	]);

	const unlocked = evaluateVariety(historyWith100, makeEntry({ lighting: "darkfield-rim-hero" }), {
		release: "v0.101.0",
	});
	assert.equal(unlocked.ok, true);
});

test("lighting rejects unknown profile slugs", () => {
	const res = evaluateVariety([], makeEntry({ lighting: "neon-ring-light" }), {
		release: "v0.100.0",
	});
	assert.equal(res.ok, false);
	assert.equal(res.violations.length, 1);
	assert.equal(res.violations[0].param, "lighting");
	assert.equal(res.violations[0].rule, "canonical lighting profile");
	assert.deepEqual(res.violations[0].allowed, CANONICAL_LIGHTING);
	assert.match(res.violations[0].reason, /unknown lighting profile "neon-ring-light"/);
});

test("lighting enforces look polarity compatibility (alabaster rejects darkfield-rim-hero, basalt rejects swiss-industrial-tabletop)", () => {
	// Light look (alabaster) rejects darkfield-rim-hero even when UI theme is dark (tokyo-night)
	const darkfieldOnAlabaster = evaluateVariety(
		[],
		makeEntry({
			direction: "swiss-flat",
			palette: "warm-ochre",
			look: "alabaster",
			lighting: "darkfield-rim-hero",
			theme: "tokyo-night",
		}),
		{ release: "v0.100.0" },
	);
	assert.equal(darkfieldOnAlabaster.ok, false);
	assert.equal(darkfieldOnAlabaster.violations.length, 1);
	assert.equal(darkfieldOnAlabaster.violations[0].param, "lighting");
	assert.equal(darkfieldOnAlabaster.violations[0].rule, 'compatible with look "alabaster"');
	assert.equal(darkfieldOnAlabaster.violations[0].lookPolarity, "light");
	assert.equal(darkfieldOnAlabaster.violations[0].allowed.includes("darkfield-rim-hero"), false);

	// Light look (alabaster) allows swiss-industrial-tabletop
	const tabletopOnAlabaster = evaluateVariety(
		[],
		makeEntry({
			direction: "swiss-flat",
			palette: "warm-ochre",
			look: "alabaster",
			lighting: "swiss-industrial-tabletop",
			theme: "tokyo-night",
		}),
		{ release: "v0.100.0" },
	);
	assert.equal(tabletopOnAlabaster.ok, true);

	// Dark look (basalt) rejects swiss-industrial-tabletop
	const tabletopOnBasalt = evaluateVariety(
		[],
		makeEntry({
			direction: "swiss-flat",
			palette: "cool-concrete",
			look: "basalt",
			lighting: "swiss-industrial-tabletop",
			theme: "tokyo-night",
		}),
		{ release: "v0.100.0" },
	);
	assert.equal(tabletopOnBasalt.ok, false);
	assert.equal(tabletopOnBasalt.violations.length, 1);
	assert.equal(tabletopOnBasalt.violations[0].param, "lighting");
	assert.equal(tabletopOnBasalt.violations[0].rule, 'compatible with look "basalt"');
	assert.equal(tabletopOnBasalt.violations[0].lookPolarity, "dark");
	assert.equal(tabletopOnBasalt.violations[0].allowed.includes("swiss-industrial-tabletop"), false);

	// Dark look (basalt) allows darkfield-rim-hero
	const darkfieldOnBasalt = evaluateVariety(
		[],
		makeEntry({
			direction: "swiss-flat",
			palette: "cool-concrete",
			look: "basalt",
			lighting: "darkfield-rim-hero",
			theme: "tokyo-night",
		}),
		{ release: "v0.100.0" },
	);
	assert.equal(darkfieldOnBasalt.ok, true);

	// Paper (light) & alabaster (light) curate neutral rigs only; basalt & slate (dark) disallow swiss-industrial-tabletop
	assert.deepEqual(resolveAllowedLightingForLook("alabaster").allowedProfiles, [
		"layered-gradient-scrim",
		"swiss-industrial-tabletop",
	]);
	assert.deepEqual(resolveAllowedLightingForLook("paper").allowedProfiles, [
		"layered-gradient-scrim",
		"swiss-industrial-tabletop",
	]);
	assert.equal(resolveAllowedLightingForLook("slate").allowedProfiles.includes("swiss-industrial-tabletop"), false);
});

test("lighting reads explicit look.lighting.allowedProfiles from @pmndre/brand when present", () => {
	const tmpBrand = fs.mkdtempSync(path.join(os.tmpdir(), "pine-brand-lighting-"));
	try {
		const lookDir = path.join(tmpBrand, "looks", "obsidian");
		fs.mkdirSync(lookDir, { recursive: true });
		fs.writeFileSync(
			path.join(lookDir, "look.json"),
			JSON.stringify(
				{
					schemaVersion: 1,
					slug: "obsidian",
					name: "Obsidian",
					polarity: "dark",
					lighting: {
						allowedProfiles: ["darkfield-rim-hero", "architectural-chiaroscuro"],
					},
				},
				null,
				2,
			),
		);

		const rule = resolveAllowedLightingForLook("obsidian", { brandDir: tmpBrand });
		assert.equal(rule.source, "brand");
		assert.deepEqual(rule.allowedProfiles, ["darkfield-rim-hero", "architectural-chiaroscuro"]);

		// Profile not listed in look.lighting.allowedProfiles is rejected even though polarity is dark
		const rejected = evaluateVariety(
			[],
			makeEntry({
				palette: "cool-concrete",
				look: "obsidian",
				lighting: "north-window-editorial",
			}),
			{ release: "v0.100.0", brandDir: tmpBrand },
		);
		assert.equal(rejected.ok, false);
		assert.equal(rejected.violations[0].param, "lighting");
		assert.deepEqual(rejected.violations[0].allowed, ["darkfield-rim-hero", "architectural-chiaroscuro"]);

		// Listed profile passes
		const allowed = evaluateVariety(
			[],
			makeEntry({
				palette: "cool-concrete",
				look: "obsidian",
				lighting: "darkfield-rim-hero",
			}),
			{ release: "v0.100.0", brandDir: tmpBrand },
		);
		assert.equal(allowed.ok, true);
	} finally {
		fs.rmSync(tmpBrand, { recursive: true, force: true });
	}
});

test("check-variety CLI --show displays lighting options filtered by look polarity and rejects violations", () => {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-variety-lighting-"));
	try {
		const histPath = path.join(tmpDir, "pr-reels-state.json");
		fs.writeFileSync(
			histPath,
			JSON.stringify(
				{
					recentStyles: [
						{
							pr: 701,
							release: "v0.98.0",
							look: "basalt",
							lighting: "darkfield-rim-hero",
						},
						{
							pr: 710,
							release: "v0.99.0",
							look: "alabaster",
							lighting: "layered-gradient-scrim",
						},
					],
				},
				null,
				2,
			),
		);
		const script = path.resolve(path.dirname(new URL(import.meta.url).pathname), "check-variety.mjs");

		// --show without --look reports off-cooldown lighting + per-polarity breakdown
		const showAll = JSON.parse(
			execFileSync("node", [script, "--history", histPath, "--release", "v0.100.0", "--show"], {
				encoding: "utf8",
			}),
		);
		assert.deepEqual(showAll.availableLighting, [
			"swiss-industrial-tabletop",
			"architectural-chiaroscuro",
			"north-window-editorial",
		]);
		assert.deepEqual(showAll.availableLightingByPolarity, {
			dark: ["architectural-chiaroscuro", "north-window-editorial"],
			light: ["swiss-industrial-tabletop", "architectural-chiaroscuro", "north-window-editorial"],
		});

		// --show with --look basalt filters out swiss-industrial-tabletop
		const showBasalt = JSON.parse(
			execFileSync(
				"node",
				[script, "--history", histPath, "--release", "v0.100.0", "--look", "basalt", "--show"],
				{ encoding: "utf8" },
			),
		);
		assert.deepEqual(showBasalt.availableLighting, ["architectural-chiaroscuro", "north-window-editorial"]);
		assert.equal(showBasalt.lightingLookFilter.look, "basalt");
		assert.equal(showBasalt.lightingLookFilter.polarity, "dark");

		// --show on locked release v0.98.0 reports locked lighting
		const showLocked = JSON.parse(
			execFileSync("node", [script, "--history", histPath, "--release", "v0.98.0", "--show"], {
				encoding: "utf8",
			}),
		);
		assert.equal(showLocked.lockedByRelease.lighting, "darkfield-rim-hero");
		assert.deepEqual(showLocked.availableLighting, ["darkfield-rim-hero"]);

		// CLI exits 0 on valid look + lighting candidate (paper is off look cooldown and light-polarized)
		const okOut = JSON.parse(
			execFileSync(
				"node",
				[
					script,
					"--history",
					histPath,
					"--release",
					"v0.100.0",
					"--candidate",
					JSON.stringify({
						palette: "sage-mineral",
						look: "paper",
						lighting: "swiss-industrial-tabletop",
					}),
				],
				{ encoding: "utf8" },
			),
		);
		assert.equal(okOut.ok, true);

		// CLI exits 1 on incompatible lighting x look (darkfield-rim-hero on paper/light)
		assert.throws(
			() => {
				execFileSync(
					"node",
					[
						script,
						"--history",
						histPath,
						"--release",
						"v0.100.0",
						"--candidate",
						JSON.stringify({
							palette: "sage-mineral",
							look: "paper",
							lighting: "darkfield-rim-hero",
						}),
					],
					{ encoding: "utf8", stdio: "pipe" },
				);
			},
			(err) => {
				const parsed = JSON.parse(err.stdout);
				assert.equal(parsed.ok, false);
				assert.equal(parsed.violations.some((v) => v.param === "lighting" && /compatible with look/.test(v.rule)), true);
				return true;
			},
		);

		// CLI exits 1 on unknown lighting profile
		assert.throws(
			() => {
				execFileSync(
					"node",
					[
						script,
						"--history",
						histPath,
						"--release",
						"v0.100.0",
						"--candidate",
						JSON.stringify({
							palette: "sage-mineral",
							look: "slate",
							lighting: "unknown-rig",
						}),
					],
					{ encoding: "utf8", stdio: "pipe" },
				);
			},
			(err) => {
				const parsed = JSON.parse(err.stdout);
				assert.equal(parsed.ok, false);
				assert.equal(parsed.violations.length, 1);
				assert.equal(parsed.violations[0].param, "lighting");
				assert.equal(parsed.violations[0].rule, "canonical lighting profile");
				return true;
			},
		);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("canonical pmndre palette is exempt from cross-release cooldown while staying release-locked", () => {
	const history = [
		makeEntry({
			pr: 700,
			release: "v0.98.0",
			direction: "swiss-flat",
			palette: "pmndre",
			look: "alabaster",
			surface: "monolithic-alabaster",
			lighting: "layered-gradient-scrim",
			backdrop: "alabaster-monolith",
			camera: "alexa35-master-macro",
			device: "iphone-17-pro",
			theme: "dracula",
		}),
	];

	// Next release can reuse canonical "pmndre" with zero cooldown violation
	const nextRelease = evaluateVariety(
		history,
		makeEntry({
			direction: "swiss-flat",
			palette: "pmndre",
			look: "basalt",
			surface: "monolithic-basalt",
			lighting: "darkfield-rim-hero",
			backdrop: "basalt-monolith",
			camera: "leica-apo-75",
			device: "dell-xps-15",
			theme: "nord",
		}),
		{ release: "v0.99.0" },
	);
	assert.equal(nextRelease.ok, true, `pmndre should not trigger cooldown: ${JSON.stringify(nextRelease.violations)}`);
	assert.equal((nextRelease.blockedByParam.palette || []).includes("pmndre"), false);

	// Within the same release, mixing pmndre with a chromatic palette is still rejected
	const mixedSameRelease = evaluateVariety(
		history,
		makeEntry({
			direction: "swiss-flat",
			palette: "warm-ochre",
			look: "alabaster",
			surface: "monolithic-alabaster",
			lighting: "layered-gradient-scrim",
			backdrop: "alabaster-monolith",
			camera: "alexa35-master-macro",
			device: "macbook-pro-16",
			theme: "nord",
		}),
		{ release: "v0.98.0" },
	);
	assert.equal(mixedSameRelease.ok, false);
	assert.ok(mixedSameRelease.violations.some((v) => v.param === "palette" && v.rule.includes("locked")));
});

test("formatPrReelCommand emits only real SKILL.md flags and CLI returns command verbatim", () => {
	// Default values (palette=pmndre, wallpaperSource=auto on swiss-flat, 1920x1080, 60fps, audio=auto)
	// and pseudo-flags (release, brand, formFactor, polarity, surface, backdrop, engine, samples, cameraMove, duration)
	// are stripped cleanly.
	const clean = formatPrReelCommand({
		pr: 605,
		release: "v0.99.0",
		direction: "swiss-flat",
		look: "basalt",
		lighting: "darkfield-rim-hero",
		camera: "leica-apo-75",
		mode: "3d",
		device: "iphone-17-pro",
		brand: "Apple",
		formFactor: "phone",
		theme: "tokyo-night",
		polarity: "dark",
		palette: "pmndre",
		wallpaperSource: "auto",
		surface: "monolithic-basalt",
		backdrop: "basalt-monolith",
		engine: "CYCLES",
		samples: 24,
		cameraMove: "hero-arc",
		resolution: "1920x1080",
		fps: 60,
		duration: "12.0s",
		audio: "auto",
	});
	assert.equal(
		clean,
		"/pr-reel --pr 605 --direction swiss-flat/basalt --lighting darkfield-rim-hero --camera leica-apo-75 --mode 3d --device iphone-17-pro --theme tokyo-night",
	);

	// Non-default overrides are emitted; bogus descriptive audio strings are dropped.
	const custom = formatPrReelCommand({
		pr: "#583",
		direction: "swiss-flat/alabaster",
		lighting: "layered-gradient-scrim",
		camera: "alexa35-master-macro",
		mode: "3d",
		device: "lenovo-thinkpad-t14",
		theme: "gruvbox-dark",
		palette: "warm-ochre",
		wallpaperSource: "system",
		resolution: "3840x2160",
		fps: 30,
		audio: "sfx",
	});
	assert.equal(
		custom,
		"/pr-reel --pr 583 --direction swiss-flat/alabaster --lighting layered-gradient-scrim --camera alexa35-master-macro --mode 3d --device lenovo-thinkpad-t14 --theme gruvbox-dark --palette warm-ochre --wallpaper-source system --resolution 3840x2160 --fps 30 --audio sfx",
	);

	const badAudio = formatPrReelCommand({
		pr: 583,
		direction: "swiss-flat",
		look: "basalt",
		mode: "3d",
		audio: "aac-48khz-stereo-brand-felt-cues",
	});
	assert.equal(badAudio, "/pr-reel --pr 583 --direction swiss-flat/basalt --mode 3d");

	// CLI --candidate includes `command` in its JSON output
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-variety-cmd-"));
	try {
		const histPath = path.join(tmpDir, "history.json");
		fs.writeFileSync(histPath, JSON.stringify({ reels: [] }), "utf8");
		const script = path.resolve(path.dirname(new URL(import.meta.url).pathname), "check-variety.mjs");
		const out = JSON.parse(
			execFileSync(
				"node",
				[
					script,
					"--history",
					histPath,
					"--release",
					"v0.99.0",
					"--candidate",
					JSON.stringify({
						pr: 610,
						direction: "swiss-flat",
						look: "basalt",
						lighting: "darkfield-rim-hero",
						camera: "leica-apo-75",
						mode: "3d",
						device: "iphone-17-pro",
						theme: "nord",
						palette: "pmndre",
						brand: "Apple",
						cameraMove: "ignored-move",
					}),
				],
				{ encoding: "utf8" },
			),
		);
		assert.equal(out.ok, true);
		assert.equal(
			out.command,
			"/pr-reel --pr 610 --direction swiss-flat/basalt --lighting darkfield-rim-hero --camera leica-apo-75 --mode 3d --device iphone-17-pro --theme nord",
		);
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
});

test("look enforces 3-release cooldown and rotates cleanly across the 4 canonical @pmndre/brand looks", () => {
	const history = [
		makeEntry({ pr: 700, release: "v0.102.0", direction: "swiss-flat", palette: "pmndre", look: "paper", surface: "matte-warm-paper-slab", backdrop: "swiss-paper-studio-plane", lighting: "swiss-industrial-tabletop", camera: "cooke-s4-vision3", device: "google-pixel-9-pro", theme: "tokyo-night" }),
		makeEntry({ pr: 710, release: "v0.103.0", direction: "swiss-flat", palette: "pmndre", look: "slate", surface: "matte-dark-slate-slab", backdrop: "swiss-slate-studio-plane", lighting: "darkfield-rim-hero", camera: "leica-apo-75", device: "macbook-pro-16", theme: "nord" }),
		makeEntry({ pr: 720, release: "v0.105.0", direction: "swiss-flat", palette: "pmndre", look: "alabaster", surface: "matte-warm-alabaster-slab", backdrop: "swiss-alabaster-studio-plane", lighting: "layered-gradient-scrim", camera: "hasselblad-xcd-120-macro", device: "iphone-17-pro", theme: "dracula" }),
		makeEntry({ pr: 730, release: "v0.106.0", direction: "swiss-flat", palette: "pmndre", look: "basalt", surface: "matte-dark-basalt-slab", backdrop: "swiss-basalt-studio-plane", lighting: "architectural-chiaroscuro", camera: "alexa35-master-macro", device: "dell-xps-laptop", theme: "catppuccin-mocha" }),
	];

	// On v0.108.0, the 3 most recent releases used basalt, alabaster, and slate — all 3 are on cooldown,
	// while paper (used 4 releases ago on v0.102.0) is off cooldown and unblocked.
	const blockedSlate = evaluateVariety(
		history,
		makeEntry({
			release: "v0.108.0",
			direction: "swiss-flat",
			palette: "pmndre",
			look: "slate",
			surface: "matte-warm-paper-slab",
			backdrop: "swiss-paper-studio-plane",
			lighting: "darkfield-rim-hero",
			camera: "cooke-s4-vision3",
			device: "galaxy-s25-ultra",
			theme: "gruvbox-dark",
		}),
		{ release: "v0.108.0" },
	);
	assert.equal(blockedSlate.ok, false);
	assert.ok(blockedSlate.violations.some((v) => v.param === "look" && v.rule === "cooldown 3 release(s)"));

	const allowedPaper = evaluateVariety(
		history,
		makeEntry({
			release: "v0.108.0",
			direction: "swiss-flat",
			palette: "pmndre",
			look: "paper",
			surface: "matte-warm-paper-slab",
			backdrop: "swiss-paper-studio-plane",
			lighting: "swiss-industrial-tabletop",
			camera: "cooke-s4-vision3",
			device: "galaxy-s25-ultra",
			theme: "gruvbox-dark",
		}),
		{ release: "v0.108.0" },
	);
	assert.equal(allowedPaper.ok, true, `paper should rotate back cleanly on release 5: ${JSON.stringify(allowedPaper.violations)}`);
});

