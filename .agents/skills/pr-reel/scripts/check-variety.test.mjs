import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CANONICAL_CAMERAS, evaluateVariety, extractParams } from "./check-variety.mjs";

const makeEntry = (fields) => extractParams(fields);

test("camera is release-scoped: locks within the same release and exposes availableCameras", () => {
	const history = [
		makeEntry({
			pr: 601,
			release: "v0.98.0",
			direction: "sculptural",
			palette: "cool-concrete",
			look: "basalt",
			surface: "monolithic-basalt",
			lighting: "grazing-ew",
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
			direction: "sculptural",
			palette: "cool-concrete",
			look: "basalt",
			surface: "monolithic-basalt",
			lighting: "grazing-ew",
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
			direction: "sculptural",
			palette: "cool-concrete",
			look: "basalt",
			surface: "monolithic-basalt",
			lighting: "grazing-ew",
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
			direction: "sculptural",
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
			direction: "sculptural",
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
			direction: "sculptural",
			palette: "nordic-blue",
			look: "fjord-atelier",
			surface: "slate-desk",
			lighting: "overcast-sky",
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
			direction: "sculptural",
			palette: "nordic-blue",
			look: "fjord-atelier",
			surface: "slate-desk",
			lighting: "overcast-sky",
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
			direction: "sculptural",
			palette: "nordic-blue",
			look: "fjord-atelier",
			surface: "slate-desk",
			lighting: "overcast-sky",
			backdrop: "fjord-wall",
			camera: "cooke-s4-vision3",
			device: "galaxy-s25-ultra",
			theme: "tokyo-night",
		}),
	];
	const omittedInLockedRelease = evaluateVariety(
		lockedHistory,
		makeEntry({
			direction: "sculptural",
			palette: "nordic-blue",
			look: "fjord-atelier",
			surface: "slate-desk",
			lighting: "overcast-sky",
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
