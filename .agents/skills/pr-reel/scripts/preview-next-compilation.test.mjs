import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadCompiledVideo } from "../../../../scripts/social-post.mjs";
import {
	canReusePreviewCompilation,
	cancelPreviewCompilation,
	cleanPrFeatureTitle,
	collectUnreleasedReels,
	computeFileFingerprint,
	evaluatePreviewCompilationStatus,
	formatCompilationPreviewMarkdown,
	normalizeReelQuality,
	predictNextReleaseTag,
	resolveCompilationTarget,
	resolvePendingReleasePriority,
	resolvePendingReleaseTargets,
	resolvePrCardCopy,
	upsertCompilationPreviewInNextMd,
} from "./preview-next-compilation.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(__dirname, "preview-next-compilation.mjs");

function mkClip(destPath, { color = "0x111827", sec = 1.2, width = 640, height = 360, fps = 30 } = {}) {
	execFileSync(
		"ffmpeg",
		[
			"-y",
			"-v",
			"error",
			"-f",
			"lavfi",
			"-i",
			`color=c=${color}:s=${width}x${height}:r=${fps}:d=${sec}`,
			"-f",
			"lavfi",
			"-i",
			`anullsrc=r=48000:cl=stereo:d=${sec}`,
			"-c:v",
			"libx264",
			"-pix_fmt",
			"yuv420p",
			"-c:a",
			"aac",
			"-shortest",
			destPath,
		],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
	return destPath;
}

test("predictNextReleaseTag prefers newer -next.* tag, falls back to minor bump", () => {
	assert.deepEqual(
		predictNextReleaseTag(["v0.99.0-next.1", "v0.98.1-next.1", "v0.98.0", "v0.97.0"]),
		{ latestStableTag: "v0.98.0", predictedTag: "v0.99.0", basis: "next-prerelease" },
	);
	assert.deepEqual(
		predictNextReleaseTag(["v0.98.0-next.15", "v0.98.0", "v0.97.0"]),
		{ latestStableTag: "v0.98.0", predictedTag: "v0.99.0", basis: "minor-bump" },
	);
	assert.deepEqual(
		predictNextReleaseTag(["v1.10.0-next.2", "v1.9.3", "v1.9.2"]),
		{ latestStableTag: "v1.9.3", predictedTag: "v1.10.0", basis: "next-prerelease" },
	);
	assert.deepEqual(predictNextReleaseTag([]), {
		latestStableTag: null,
		predictedTag: "v0.1.0",
		basis: "initial",
	});
});

test("cleanPrFeatureTitle strips prefixes and preserves acronyms", () => {
	assert.deepEqual(
		cleanPrFeatureTitle("feat(mobile): Add on-device Android & iOS wake word (#574)"),
		{ title: "add on-device Android & iOS wake word", surface: "mobile" },
	);
	assert.deepEqual(
		cleanPrFeatureTitle("feat(tui,desktop): TUI progress bar [skip release] (#600)"),
		{ title: "TUI progress bar", surface: "tui" },
	);
});

test("collectUnreleasedReels preserves commit order and infers release-locked metadata", () => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pine-preview-collect-"));
	try {
		const mp4A = path.join(tmp, "a.mp4");
		const mp4B = path.join(tmp, "b.mp4");
		fs.writeFileSync(mp4A, Buffer.alloc(2048, 1));
		fs.writeFileSync(mp4B, Buffer.alloc(2048, 2));

		const state = {
			processedPrs: {
				574: {
					status: "done",
					title: "feat(mobile): add wake word",
					localMp4: mp4A,
					direction: "swiss-flat",
					look: "basalt",
					palette: "pmndre",
				},
				573: { status: "skipped", title: "chore: internal" },
				571: {
					status: "done",
					title: "feat(voice): add desktop wake word",
					localMp4: mp4B,
					direction: "swiss-flat",
					look: "basalt",
				},
			},
		};
		const commits = [
			{ prNumber: 574, subject: "feat(mobile): add wake word (#574)" },
			{ prNumber: 573, subject: "chore: internal (#573)" },
			{ prNumber: 571, subject: "feat(voice): add desktop wake word (#571)" },
		];

		const res = collectUnreleasedReels({ state, commits });
		assert.deepEqual(res.clips.map((c) => c.prNumber), [574, 571]);
		assert.equal(res.direction, "swiss-flat");
		assert.equal(res.look, "basalt");
		assert.equal(res.palette, "pmndre");
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test("canReusePreviewCompilation validates tag, PR list, direction/look, and refilm fingerprints", () => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pine-preview-reuse-"));
	try {
		const outMp4 = path.join(tmp, "next-compilation.mp4");
		const clipMp4 = path.join(tmp, "pr-574.mp4");
		fs.writeFileSync(outMp4, Buffer.alloc(4096, 3));
		fs.writeFileSync(`${outMp4}.chapters.json`, JSON.stringify({ chapters: [], chaptersText: "" }));
		fs.writeFileSync(clipMp4, Buffer.alloc(4096, 7));
		const fp = computeFileFingerprint(clipMp4);

		const meta = {
			tag: "v0.99.0",
			prs: [574, 571],
			direction: "swiss-flat",
			look: "basalt",
			palette: "pmndre",
			format: "16:9-4k",
			fps: 60,
			outputPath: outMp4,
			clips: [{ prNumber: 574, localPath: clipMp4, fingerprint: fp.fingerprint, bytes: fp.bytes }],
		};
		const state = {
			processedPrs: {
				574: { status: "done", localMp4: clipMp4 },
			},
		};

		const ok = canReusePreviewCompilation(meta, {
			tag: "v0.99.0",
			prs: [574, 571],
			direction: "swiss-flat/basalt",
			palette: "pmndre",
			format: "16:9-4k",
			fps: 60,
			state,
		});
		assert.equal(ok.reusable, true);
		assert.deepEqual(ok.reasons, []);

		const wrongTag = canReusePreviewCompilation(meta, { tag: "v0.99.1", prs: [574, 571] });
		assert.equal(wrongTag.reusable, false);
		assert.match(wrongTag.reasons[0], /tag mismatch/);

		const wrongOrder = canReusePreviewCompilation(meta, { tag: "v0.99.0", prs: [571, 574] });
		assert.equal(wrongOrder.reusable, false);
		assert.match(wrongOrder.reasons[0], /PR list mismatch/);

		// Simulate a refilm overwriting clipMp4.
		fs.writeFileSync(clipMp4, Buffer.alloc(4096, 9));
		const refilmed = canReusePreviewCompilation(meta, { tag: "v0.99.0", prs: [574, 571], state });
		assert.equal(refilmed.reusable, false);
		assert.match(refilmed.reasons[0], /fingerprint changed/);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test("cancelPreviewCompilation preempts detached worker process group and cleans temp dir + lock", () => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pine-preview-cancel-"));
	const workerTmp = fs.mkdtempSync(path.join(os.tmpdir(), "pine-next-compile-test-"));
	const lockPath = path.join(tmp, "next-compilation.lock");
	try {
		const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
			detached: true,
			stdio: "ignore",
		});
		child.unref();

		fs.writeFileSync(
			lockPath,
			JSON.stringify({
				pid: process.pid, // current test process must NOT be killed
				workerPid: child.pid,
				workerPgid: child.pid,
				tmpDir: workerTmp,
				tag: "v0.99.0",
				prs: [574],
			}),
		);

		const res = cancelPreviewCompilation(lockPath);
		assert.equal(res.cancelled, true);
		assert.equal(res.reason, "preempted");
		assert.equal(res.cleanedTmp, true);
		assert.equal(fs.existsSync(lockPath), false);
		assert.equal(fs.existsSync(workerTmp), false);

		// Repeated cancel on absent lock is a safe no-op.
		const noop = cancelPreviewCompilation(lockPath);
		assert.equal(noop.cancelled, false);
		assert.equal(noop.reason, "no-lock");
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
		fs.rmSync(workerTmp, { recursive: true, force: true });
	}
});

test("formatCompilationPreviewMarkdown and upsertCompilationPreviewInNextMd upsert and clear cleanly", () => {
	const block = formatCompilationPreviewMarkdown({
		meta: {
			tag: "v0.99.0",
			prs: [574, 571],
			direction: "swiss-flat",
			look: "basalt",
			directionMode: "full",
			palette: "pmndre",
			width: 3840,
			height: 2160,
			fps: 60,
			durationSec: 28.4,
			chapters: [{ title: "pine v0.99.0" }, { title: "wake word" }],
			chaptersText: "0:00 pine v0.99.0\n0:02 wake word",
		},
		gifUrl: "https://gist.githubusercontent.com/abernier/abc/raw/rev/preview.gif",
		mp4Url: "https://gist.githubusercontent.com/abernier/abc/raw/rev/next-compilation.mp4",
		gistUrl: "https://gist.github.com/abernier/abc",
	});
	assert.match(block, /## Compilation preview \(draft `v0\.99\.0`\)/);
	assert.match(block, /`swiss-flat\/basalt`/);

	const initial = "# next (unreleased)\n\n## [PR #574](https://github.com/pmndre/pine/pull/574) — wake word\n";
	const inserted = upsertCompilationPreviewInNextMd(initial, block);
	assert.ok(inserted.startsWith("# next (unreleased)\n\n<!-- next-compilation-preview -->"));
	assert.match(inserted, /## \[PR #574\]/);

	// Upsert again replaces in place (no duplicate block).
	const replaced = upsertCompilationPreviewInNextMd(inserted, block.replace("v0.99.0", "v0.99.1"));
	assert.equal(replaced.match(/<!-- next-compilation-preview -->/g)?.length, 1);
	assert.match(replaced, /v0\.99\.1/);

	// Passing null removes the block cleanly.
	const cleared = upsertCompilationPreviewInNextMd(replaced, null);
	assert.equal(cleared.includes("next-compilation-preview"), false);
	assert.match(cleared, /^# next \(unreleased\)\n\n## \[PR #574\]/);
});

test("preview-next-compilation CLI builds atomic compilation + chapters sidecar reusable by social-post.mjs", () => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pine-preview-e2e-"));
	try {
		const repo = path.join(tmp, "repo");
		fs.mkdirSync(repo, { recursive: true });
		const git = (args) =>
			execFileSync("git", args, {
				cwd: repo,
				encoding: "utf8",
				env: {
					...process.env,
					GIT_AUTHOR_NAME: "Test",
					GIT_AUTHOR_EMAIL: "test@example.com",
					GIT_COMMITTER_NAME: "Test",
					GIT_COMMITTER_EMAIL: "test@example.com",
				},
			});
		git(["init", "-b", "next"]);
		fs.writeFileSync(path.join(repo, "a.txt"), "base\n");
		git(["add", "a.txt"]);
		git(["commit", "-m", "chore: base"]);
		git(["tag", "v0.98.0"]);

		fs.writeFileSync(path.join(repo, "b.txt"), "one\n");
		git(["add", "b.txt"]);
		git(["commit", "-m", "feat(voice): add desktop wake word (#571)"]);
		git(["tag", "v0.99.0-next.1"]);

		fs.writeFileSync(path.join(repo, "c.txt"), "two\n");
		git(["add", "c.txt"]);
		git(["commit", "-m", "feat(mobile): add Android wake word (#574)"]);

		const clip1 = mkClip(path.join(tmp, "pr-571.mp4"), { color: "0x1b263b" });
		const clip2 = mkClip(path.join(tmp, "pr-574.mp4"), { color: "0x264653" });
		const statePath = path.join(tmp, "pr-reels-state.json");
		fs.writeFileSync(
			statePath,
			JSON.stringify({
				processedPrs: {
					571: {
						status: "done",
						title: "feat(voice): add desktop wake word",
						localMp4: clip1,
						direction: "swiss-flat",
						look: "slate",
						palette: "pmndre",
					},
					574: {
						status: "done",
						title: "feat(mobile): add Android wake word",
						localMp4: clip2,
						direction: "swiss-flat",
						look: "slate",
						palette: "pmndre",
					},
				},
			}),
		);

		const outMp4 = path.join(tmp, "previews", "next-compilation.mp4");
		const lockPath = path.join(tmp, "next-compilation.lock");
		const raw = execFileSync(
			process.execPath,
			[
				CLI,
				"--state",
				statePath,
				"--repo-dir",
				repo,
				"--ref",
				"HEAD",
				"--out",
				outMp4,
				"--lock",
				lockPath,
				"--format",
				"640x360",
				"--fps",
				"30",
			],
			{ encoding: "utf8", timeout: 120_000 },
		);
		const result = JSON.parse(raw);
		assert.equal(result.compiled, true);
		assert.equal(result.tag, "v0.99.0");
		assert.deepEqual(result.prs, [574, 571]);
		assert.equal(fs.existsSync(outMp4), true);
		assert.equal(fs.existsSync(`${outMp4}.chapters.json`), true);
		assert.equal(fs.existsSync(result.gifPath), true);
		assert.ok(fs.statSync(result.gifPath).size < 4_800_000);
		assert.equal(fs.existsSync(lockPath), false);

		// Confirm social-post.mjs loadCompiledVideo reads our MP4 + chapters sidecar natively.
		const loaded = loadCompiledVideo(outMp4);
		assert.equal(loaded.path, outMp4);
		assert.ok(loaded.chapters.length >= 2);
		assert.match(loaded.chaptersText, /^0:00 add Android wake word/);

		// Confirm --check-reuse passes cleanly for matching release parameters.
		const checkRaw = execFileSync(
			process.execPath,
			[
				CLI,
				"--check-reuse",
				"--meta",
				`${outMp4}.meta.json`,
				"--tag",
				"v0.99.0",
				"--prs",
				"574,571",
				"--direction",
				"swiss-flat/slate",
				"--palette",
				"pmndre",
				"--format",
				"640x360",
				"--fps",
				"30",
				"--state",
				statePath,
			],
			{ encoding: "utf8" },
		);
		const checkRes = JSON.parse(checkRaw);
		assert.equal(checkRes.reusable, true);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test("preview-tier reels are listed by --list-pending-upgrades, defer P3 compile, and block release reuse", () => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pine-preview-quality-"));
	try {
		assert.equal(normalizeReelQuality({ status: "done" }), "max");
		assert.equal(normalizeReelQuality({ status: "done", quality: "preview" }), "preview");
		assert.equal(normalizeReelQuality({ status: "done", quality: "max" }), "max");

		const repo = path.join(tmp, "repo");
		fs.mkdirSync(repo, { recursive: true });
		const git = (args) =>
			execFileSync("git", args, {
				cwd: repo,
				encoding: "utf8",
				env: {
					...process.env,
					GIT_AUTHOR_NAME: "Test",
					GIT_AUTHOR_EMAIL: "test@example.com",
					GIT_COMMITTER_NAME: "Test",
					GIT_COMMITTER_EMAIL: "test@example.com",
				},
			});
		git(["init", "-b", "next"]);
		fs.writeFileSync(path.join(repo, "a.txt"), "base\n");
		git(["add", "a.txt"]);
		git(["commit", "-m", "chore: base"]);
		git(["tag", "v0.98.0"]);

		fs.writeFileSync(path.join(repo, "b.txt"), "one\n");
		git(["add", "b.txt"]);
		git(["commit", "-m", "feat(ui): fast preview item (#610)"]);

		fs.writeFileSync(path.join(repo, "c.txt"), "two\n");
		git(["add", "c.txt"]);
		git(["commit", "-m", "feat(ui): already max item (#611)"]);

		const clipPrev = path.join(tmp, "pr-610-preview.mp4");
		const clipMax = path.join(tmp, "pr-611-max.mp4");
		fs.writeFileSync(clipPrev, Buffer.alloc(4096, 1));
		fs.writeFileSync(clipMax, Buffer.alloc(4096, 2));

		const statePath = path.join(tmp, "pr-reels-state.json");
		const state = {
			processedPrs: {
				610: {
					status: "done",
					quality: "preview",
					title: "feat(ui): fast preview item",
					localMp4: clipPrev,
					direction: "swiss-flat",
					look: "slate",
				},
				611: {
					status: "done",
					quality: "max",
					title: "feat(ui): already max item",
					localMp4: clipMax,
					direction: "swiss-flat",
					look: "slate",
				},
			},
		};
		fs.writeFileSync(statePath, JSON.stringify(state));

		// --list-pending-upgrades surfaces only preview-tier unreleased reels.
		const listed = JSON.parse(
			execFileSync(
				process.execPath,
				[CLI, "--list-pending-upgrades", "--state", statePath, "--repo-dir", repo, "--ref", "HEAD"],
				{ encoding: "utf8" },
			),
		);
		assert.deepEqual(listed.pendingMaxUpgradePrs, [610]);
		assert.equal(listed.pending.length, 1);
		assert.equal(listed.pending[0].prNumber, 610);

		// Default compile mode defers cleanly until P2 finishes max upgrades.
		const outMp4 = path.join(tmp, "previews", "next-compilation.mp4");
		const deferred = JSON.parse(
			execFileSync(
				process.execPath,
				[CLI, "--state", statePath, "--repo-dir", repo, "--ref", "HEAD", "--out", outMp4],
				{ encoding: "utf8" },
			),
		);
		assert.equal(deferred.compiled, false);
		assert.equal(deferred.reason, "pending-max-upgrades");
		assert.deepEqual(deferred.pendingMaxUpgradePrs, [610]);
		assert.equal(fs.existsSync(outMp4), false);

		// canReusePreviewCompilation rejects both meta-level preview clips and state-level preview clips.
		fs.mkdirSync(path.dirname(outMp4), { recursive: true });
		fs.writeFileSync(outMp4, Buffer.alloc(4096, 5));
		fs.writeFileSync(`${outMp4}.chapters.json`, JSON.stringify({ chapters: [], chaptersText: "" }));
		const fp610 = computeFileFingerprint(clipPrev);
		const fp611 = computeFileFingerprint(clipMax);
		const previewMeta = {
			tag: "v0.99.0",
			prs: [611, 610],
			direction: "swiss-flat",
			look: "slate",
			palette: "pmndre",
			format: "16:9-4k",
			fps: 60,
			outputPath: outMp4,
			clips: [
				{ prNumber: 611, quality: "max", localPath: clipMax, fingerprint: fp611.fingerprint },
				{ prNumber: 610, quality: "preview", localPath: clipPrev, fingerprint: fp610.fingerprint },
			],
		};
		const reuseCheck = canReusePreviewCompilation(previewMeta, {
			tag: "v0.99.0",
			prs: [611, 610],
			state,
		});
		assert.equal(reuseCheck.reusable, false);
		assert.ok(reuseCheck.reasons.some((r) => /quality=preview/.test(r)));

		// Preview-first nextAction transitions via --list-pending-upgrades --meta:
		// 1) No meta yet + preview PRs pending -> compile-preview (P2a).
		const metaPath = `${outMp4}.meta.json`;
		const s1 = JSON.parse(
			execFileSync(
				process.execPath,
				[CLI, "--list-pending-upgrades", "--meta", metaPath, "--state", statePath, "--repo-dir", repo, "--ref", "HEAD"],
				{ encoding: "utf8" },
			),
		);
		assert.equal(s1.nextAction, "compile-preview");
		assert.equal(s1.previewCompilationCurrent, false);

		// 2) Preview meta written for [611 (max), 610 (preview)] -> upgrade-max (P2b).
		fs.writeFileSync(
			metaPath,
			JSON.stringify({
				...previewMeta,
				quality: "preview",
				pendingMaxUpgradePrs: [610],
				format: "16:9",
				fps: 30,
				width: 1280,
				height: 720,
			}),
		);
		const s2 = JSON.parse(
			execFileSync(
				process.execPath,
				[CLI, "--list-pending-upgrades", "--meta", metaPath, "--state", statePath, "--repo-dir", repo, "--ref", "HEAD"],
				{ encoding: "utf8" },
			),
		);
		assert.equal(s2.nextAction, "upgrade-max");
		assert.equal(s2.previewCompilationCurrent, true);
		assert.equal(s2.previewCompilationQuality, "preview");

		// 3) Refilming PR #610 while still preview invalidates previewCompilationCurrent -> compile-preview again.
		fs.writeFileSync(clipPrev, Buffer.alloc(4096, 9));
		const s3 = JSON.parse(
			execFileSync(
				process.execPath,
				[CLI, "--list-pending-upgrades", "--meta", metaPath, "--state", statePath, "--repo-dir", repo, "--ref", "HEAD"],
				{ encoding: "utf8" },
			),
		);
		assert.equal(s3.nextAction, "compile-preview");
		assert.equal(s3.previewCompilationCurrent, false);

		// 4) Once PR #610 finishes P2 max upgrade, nextAction becomes compile-final (P3).
		state.processedPrs[610].quality = "max";
		fs.writeFileSync(statePath, JSON.stringify(state));
		const s4 = JSON.parse(
			execFileSync(
				process.execPath,
				[CLI, "--list-pending-upgrades", "--meta", metaPath, "--state", statePath, "--repo-dir", repo, "--ref", "HEAD"],
				{ encoding: "utf8" },
			),
		);
		assert.equal(s4.nextAction, "compile-final");
		assert.equal(s4.finalCompilationCurrent, false);

		// 5) Once final max meta matches all max clips, nextAction becomes idle.
		const fp610Final = computeFileFingerprint(clipPrev);
		fs.writeFileSync(
			metaPath,
			JSON.stringify({
				...previewMeta,
				quality: "max",
				pendingMaxUpgradePrs: [],
				format: "16:9-hd",
				fps: 60,
				width: 1920,
				height: 1080,
				clips: [
					{ prNumber: 611, quality: "max", localPath: clipMax, fingerprint: fp611.fingerprint },
					{ prNumber: 610, quality: "max", localPath: clipPrev, fingerprint: fp610Final.fingerprint },
				],
			}),
		);
		const s5 = JSON.parse(
			execFileSync(
				process.execPath,
				[CLI, "--list-pending-upgrades", "--meta", metaPath, "--state", statePath, "--repo-dir", repo, "--ref", "HEAD"],
				{ encoding: "utf8" },
			),
		);
		assert.equal(s5.nextAction, "idle");
		assert.equal(s5.finalCompilationCurrent, true);
		assert.equal(s5.previewCompilationQuality, "max");

		// Markdown renders clear preview vs max badges and 720p30 label.
		const mdPreview = formatCompilationPreviewMarkdown({
			meta: {
				...previewMeta,
				quality: "preview",
				pendingMaxUpgradePrs: [610],
				width: 1280,
				height: 720,
				fps: 30,
				durationSec: 25.5,
			},
			gifUrl: "https://example.com/preview.gif",
			mp4Url: "https://example.com/next-compilation.mp4",
		});
		assert.match(mdPreview, /720p30 MP4/);
		assert.match(mdPreview, /`preview` \(1 P2 upgrade pending\)/);
		assert.match(mdPreview, /auto-rebuilds at max 1080p60/);

		const mdMax = formatCompilationPreviewMarkdown({
			meta: {
				...previewMeta,
				quality: "max",
				pendingMaxUpgradePrs: [],
				clips: [{ prNumber: 611, quality: "max" }, { prNumber: 610, quality: "max" }],
				width: 1920,
				height: 1080,
				fps: 60,
				durationSec: 25.5,
			},
			gifUrl: "https://example.com/preview.gif",
			mp4Url: "https://example.com/next-compilation.mp4",
		});
		assert.match(mdMax, /1080p60 MP4/);
		assert.match(mdMax, /`max` \(release-ready\)/);
		assert.equal(typeof evaluatePreviewCompilationStatus, "function");
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test("resolvePrCardCopy prefers explicit cardTitle/cardSubtitle and invalidates stale compilations on edit", () => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pine-preview-card-copy-"));
	try {
		const mp4 = path.join(tmp, "dtcg.mp4");
		fs.writeFileSync(mp4, Buffer.alloc(2048, 7));
		const outMp4 = path.join(tmp, "next-compilation.mp4");
		fs.writeFileSync(outMp4, Buffer.alloc(4096, 9));
		fs.writeFileSync(`${outMp4}.chapters.json`, JSON.stringify({ chapters: [], chaptersText: "" }));
		const fp = computeFileFingerprint(mp4);

		const entry = {
			status: "done",
			quality: "max",
			title: "feat(design): full W3C DTCG 2025.10 (Format, Color, Resolver), theme modes, and Style token binding",
			cardTitle: "dtcg tokens & theme modes",
			cardSubtitle: "w3c dtcg 2025.10 resolver and live style token binding",
			localMp4: mp4,
			direction: "swiss-flat",
			look: "paper",
			palette: "pmndre",
		};
		assert.deepEqual(resolvePrCardCopy(entry, null, "", 675), {
			title: "dtcg tokens & theme modes",
			subtitle: "w3c dtcg 2025.10 resolver and live style token binding",
			kicker: "design",
			surface: "design",
		});

		const collected = collectUnreleasedReels({
			state: { processedPrs: { 675: entry } },
			commits: [{ prNumber: 675, subject: `${entry.title} (#675)` }],
		});
		assert.equal(collected.clips.length, 1);
		assert.equal(collected.clips[0].title, "dtcg tokens & theme modes");
		assert.equal(collected.clips[0].subtitle, "w3c dtcg 2025.10 resolver and live style token binding");
		assert.equal(collected.clips[0].kicker, "design");

		const staleMeta = {
			tag: "v0.102.0",
			quality: "max",
			pendingMaxUpgradePrs: [],
			prs: [675],
			direction: "swiss-flat",
			look: "paper",
			palette: "pmndre",
			format: "16:9-hd",
			fps: 60,
			outputPath: outMp4,
			clips: [
				{
					prNumber: 675,
					title: "full W3C DTCG 2025.10 (Format, Color, Resolver), theme modes, and Style token binding",
					subtitle: "",
					quality: "max",
					localPath: mp4,
					fingerprint: fp.fingerprint,
				},
			],
		};

		const reuse = canReusePreviewCompilation(staleMeta, {
			tag: "v0.102.0",
			prs: [675],
			state: { processedPrs: { 675: entry } },
		});
		assert.equal(reuse.reusable, false);
		assert.ok(reuse.reasons.some((r) => /card title changed/i.test(r)));

		const evalStale = evaluatePreviewCompilationStatus(staleMeta, { tag: "v0.102.0", collected });
		assert.equal(evalStale.finalCompilationCurrent, false);
		assert.equal(evalStale.nextAction, "compile-final");
		assert.ok(evalStale.reasons.some((r) => /card copy changed/i.test(r)));

		const freshMeta = {
			...staleMeta,
			clips: [{ ...staleMeta.clips[0], title: entry.cardTitle, subtitle: entry.cardSubtitle }],
		};
		const evalFresh = evaluatePreviewCompilationStatus(freshMeta, { tag: "v0.102.0", collected });
		assert.equal(evalFresh.finalCompilationCurrent, true);
		assert.equal(evalFresh.nextAction, "idle");
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test("resolvePendingReleaseTargets orders queued stable releases oldest-first and pairs preceding tag", () => {
	assert.deepEqual(
		resolvePendingReleaseTargets(
			["v0.104.0", "v0.105.0", "v0.106.0", "v0.106.1-next.1"],
			{ pendingReleases: ["v0.106.0", "v0.105.0", "v0.107.0", "invalid"] },
		),
		[
			{ tag: "v0.105.0", prevStableTag: "v0.104.0", targetKind: "pending-release" },
			{ tag: "v0.106.0", prevStableTag: "v0.105.0", targetKind: "pending-release" },
		],
	);
	assert.deepEqual(resolvePendingReleaseTargets(["v0.105.0"], { pendingReleases: [] }), []);
});

test("--list-pending-upgrades --social-state prioritizes oldest pendingReleases tag even after newer releases are tagged", () => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pine-preview-pending-"));
	try {
		const repoDir = path.join(tmp, "repo");
		fs.mkdirSync(repoDir);
		const git = (...args) =>
			execFileSync("git", args, {
				cwd: repoDir,
				env: {
					...process.env,
					GIT_AUTHOR_NAME: "Test",
					GIT_AUTHOR_EMAIL: "test@example.com",
					GIT_COMMITTER_NAME: "Test",
					GIT_COMMITTER_EMAIL: "test@example.com",
				},
				stdio: ["ignore", "pipe", "pipe"],
			}).toString().trim();

		git("init", "-b", "next");
		fs.writeFileSync(path.join(repoDir, "a.txt"), "base\n");
		git("add", ".");
		git("commit", "-m", "chore: base");
		git("tag", "v0.104.0");

		fs.writeFileSync(path.join(repoDir, "a.txt"), "pr758\n");
		git("add", ".");
		git("commit", "-m", "feat(desktop): live inline design preview (#758)");
		git("tag", "v0.105.0");

		fs.writeFileSync(path.join(repoDir, "a.txt"), "pr787\n");
		git("add", ".");
		git("commit", "-m", "feat(desktop): unsent draft status (#787)");
		git("tag", "v0.106.0");

		const clip758 = path.join(tmp, "pr-758.mp4");
		const clip787 = path.join(tmp, "pr-787.mp4");
		fs.writeFileSync(clip758, Buffer.alloc(2048, 1));
		fs.writeFileSync(clip787, Buffer.alloc(2048, 2));

		const statePath = path.join(tmp, "pr-reels-state.json");
		fs.writeFileSync(
			statePath,
			JSON.stringify({
				processedPrs: {
					758: {
						status: "done",
						quality: "preview",
						title: "feat(desktop): live inline design preview",
						localMp4: clip758,
						direction: "swiss-flat",
						look: "alabaster",
					},
					787: {
						status: "done",
						quality: "preview",
						title: "feat(desktop): unsent draft status",
						localMp4: clip787,
						direction: "swiss-flat",
						look: "basalt",
					},
				},
			}),
		);

		const socialStatePath = path.join(tmp, "release-social-state.json");
		fs.writeFileSync(
			socialStatePath,
			JSON.stringify({ pendingReleases: ["v0.105.0", "v0.106.0"] }),
		);

		// Without --social-state, HEAD === v0.106.0 has 0 unreleased commits.
		const withoutSocial = JSON.parse(
			execFileSync(
				process.execPath,
				[CLI, "--list-pending-upgrades", "--state", statePath, "--repo-dir", repoDir, "--ref", "next"],
				{ encoding: "utf8" },
			),
		);
		assert.equal(withoutSocial.tag, "v0.107.0");
		assert.equal(withoutSocial.targetKind, "next-draft");
		assert.equal(withoutSocial.clipsCount, 0);

		// With --social-state, oldest pending release v0.105.0 is prioritized first.
		const withSocial = JSON.parse(
			execFileSync(
				process.execPath,
				[
					CLI,
					"--list-pending-upgrades",
					"--state",
					statePath,
					"--social-state",
					socialStatePath,
					"--repo-dir",
					repoDir,
					"--ref",
					"next",
				],
				{ encoding: "utf8" },
			),
		);
		assert.equal(withSocial.tag, "v0.105.0");
		assert.equal(withSocial.targetKind, "pending-release");
		assert.deepEqual(withSocial.pendingReleaseTags, ["v0.105.0", "v0.106.0"]);
		assert.deepEqual(withSocial.pendingMaxUpgradePrs, [758]);
		assert.equal(withSocial.nextAction, "compile-preview");

		// Once v0.105.0 is published and removed from pendingReleases, v0.106.0 becomes next.
		fs.writeFileSync(socialStatePath, JSON.stringify({ pendingReleases: ["v0.106.0"] }));
		const nextPending = resolveCompilationTarget({
			repoDir,
			tags: ["v0.104.0", "v0.105.0", "v0.106.0"],
			socialState: { pendingReleases: ["v0.106.0"] },
			state: JSON.parse(fs.readFileSync(statePath, "utf8")),
			ref: "next",
		});
		assert.equal(nextPending.tag, "v0.106.0");
		assert.equal(nextPending.targetKind, "pending-release");
		assert.deepEqual(nextPending.collected.pendingMaxUpgradePrs, [787]);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});

test("formatCompilationPreviewMarkdown labels pending-release compilations distinctly from drafts", () => {
	const md = formatCompilationPreviewMarkdown({
		meta: {
			tag: "v0.105.0",
			targetKind: "pending-release",
			quality: "preview",
			pendingMaxUpgradePrs: [758, 759],
			prs: [758, 759],
			direction: "swiss-flat",
			look: "alabaster",
			directionMode: "full",
			palette: "pmndre",
			width: 1920,
			height: 1080,
			fps: 30,
			durationSec: 22.5,
		},
		gifUrl: "https://example.com/preview.gif",
		mp4Url: "https://example.com/preview.mp4",
	});
	assert.match(md, /## Compilation preview \(pending release `v0\.105\.0`\)/);
	assert.match(md, /\| \*\*Pending release\*\* \| `v0\.105\.0` \|/);
	assert.match(md, /2 P2 upgrades pending/);
});

test("resolvePendingReleasePriority drains oldest pendingReleases tag before post-release next PRs", () => {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pine-preview-priority-"));
	try {
		const repoDir = path.join(tmp, "repo");
		fs.mkdirSync(repoDir);
		const git = (...args) =>
			execFileSync("git", args, {
				cwd: repoDir,
				env: {
					...process.env,
					GIT_AUTHOR_NAME: "Test",
					GIT_AUTHOR_EMAIL: "test@example.com",
					GIT_COMMITTER_NAME: "Test",
					GIT_COMMITTER_EMAIL: "test@example.com",
				},
				stdio: ["ignore", "pipe", "pipe"],
			})
				.toString()
				.trim();

		git("init", "-b", "next");
		fs.writeFileSync(path.join(repoDir, "a.txt"), "base\n");
		git("add", ".");
		git("commit", "-m", "chore: base");
		git("tag", "v0.109.0");

		fs.writeFileSync(path.join(repoDir, "a.txt"), "pr834\n");
		git("add", ".");
		git("commit", "-m", "feat(shares): room boards (#834)");
		const sha834 = git("rev-parse", "HEAD");

		fs.writeFileSync(path.join(repoDir, "a.txt"), "pr870\n");
		git("add", ".");
		git("commit", "-m", "feat(desktop): file artifacts (#870)");
		git("tag", "v0.110.0");
		const sha870 = git("rev-parse", "HEAD");

		fs.writeFileSync(path.join(repoDir, "a.txt"), "pr908\n");
		git("add", ".");
		git("commit", "-m", "feat(desktop): default browser setting (#908)");
		const sha908 = git("rev-parse", "HEAD");

		const tags = ["v0.109.0", "v0.110.0"];
		const socialState = { pendingReleases: ["v0.110.0"] };

		// 1. Empty pendingReleases -> none
		assert.deepEqual(
			resolvePendingReleasePriority({ repoDir, tags, socialState: { pendingReleases: [] }, state: { lastSha: sha908 } }),
			{ action: "none", tag: null, lastShaCoversTag: false, pendingMaxUpgradePrs: [], nextPr: null },
		);

		// 2. lastSha has not reached v0.110.0 yet -> drain-release-prs
		const stateBeforeTag = {
			lastSha: sha834,
			processedPrs: {
				834: { status: "done", quality: "preview", mp4Url: "https://r2/834.mp4" },
			},
		};
		assert.deepEqual(
			resolvePendingReleasePriority({ repoDir, tags, socialState, state: stateBeforeTag }),
			{ action: "drain-release-prs", tag: "v0.110.0", lastShaCoversTag: false, pendingMaxUpgradePrs: [834], nextPr: null },
		);

		// 3. lastSha covers v0.110.0 (even with newer post-release #908 on next) and preview reels remain -> upgrade-max (chronological order)
		const stateCoveredPreview = {
			lastSha: sha870,
			processedPrs: {
				834: { status: "done", quality: "preview", mp4Url: "https://r2/834.mp4" },
				870: { status: "done", quality: "preview", mp4Url: "https://r2/870.mp4" },
			},
		};
		assert.deepEqual(
			resolvePendingReleasePriority({ repoDir, tags, socialState, state: stateCoveredPreview }),
			{ action: "upgrade-max", tag: "v0.110.0", lastShaCoversTag: true, pendingMaxUpgradePrs: [834, 870], nextPr: 834 },
		);

		// CLI --list-pending-upgrades surfaces pendingReleasePriority too
		const statePath = path.join(tmp, "pr-reels-state.json");
		const socialStatePath = path.join(tmp, "release-social-state.json");
		fs.writeFileSync(statePath, JSON.stringify(stateCoveredPreview));
		fs.writeFileSync(socialStatePath, JSON.stringify(socialState));
		const cliOut = JSON.parse(
			execFileSync(
				process.execPath,
				[
					CLI,
					"--list-pending-upgrades",
					"--state",
					statePath,
					"--social-state",
					socialStatePath,
					"--repo-dir",
					repoDir,
					"--ref",
					"next",
				],
				{ encoding: "utf8" },
			),
		);
		assert.deepEqual(cliOut.pendingReleasePriority, {
			action: "upgrade-max",
			tag: "v0.110.0",
			lastShaCoversTag: true,
			pendingMaxUpgradePrs: [834, 870],
			nextPr: 834,
		});

		// 4. All reels in v0.110.0 upgraded to max -> publish-release
		const stateCoveredMax = {
			lastSha: sha908,
			processedPrs: {
				834: { status: "done", quality: "max", mp4Url: "https://r2/834.mp4" },
				870: { status: "done", quality: "max", mp4Url: "https://r2/870.mp4" },
			},
		};
		assert.deepEqual(
			resolvePendingReleasePriority({ repoDir, tags, socialState, state: stateCoveredMax }),
			{ action: "publish-release", tag: "v0.110.0", lastShaCoversTag: true, pendingMaxUpgradePrs: [], nextPr: null },
		);
	} finally {
		fs.rmSync(tmp, { recursive: true, force: true });
	}
});
