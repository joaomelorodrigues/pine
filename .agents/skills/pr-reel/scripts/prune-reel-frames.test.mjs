import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	extractPrNumber,
	getReleasePublishedAtMs,
	planReelFramePruning,
	pruneReelFrames,
} from "./prune-reel-frames.mjs";

const GIB = 1024 ** 3;
const DAY_MS = 86_400_000;

function makeReelFixture(root, dirName, { pngBytes = 1024 } = {}) {
	const dir = path.join(root, dirName);
	fs.mkdirSync(path.join(dir, "shots", "hero", "graded"), { recursive: true });
	fs.mkdirSync(path.join(dir, "test-stills"), { recursive: true });
	fs.writeFileSync(path.join(dir, "shots", "hero", "graded", "0001.png"), Buffer.alloc(pngBytes, 1));
	fs.writeFileSync(path.join(dir, "shots", "hero", "shot.blend"), Buffer.alloc(512, 2));
	fs.writeFileSync(path.join(dir, "test-stills", "still.png"), Buffer.alloc(256, 3));
	fs.writeFileSync(path.join(dir, `${dirName}.mp4`), Buffer.alloc(128, 4));
	fs.writeFileSync(path.join(dir, "brief.json"), '{"pr":1}\n');
	return dir;
}

describe("prune-reel-frames helpers", () => {
	it("extracts PR numbers from slugged and bare directories", () => {
		assert.equal(extractPrNumber("pr-642-discard-worktrees"), "642");
		assert.equal(extractPrNumber("pr-574"), "574");
		assert.equal(extractPrNumber("previews"), null);
	});

	it("requires both X and LinkedIn to mark a release published unless publishedAt is explicit", () => {
		assert.equal(getReleasePublishedAtMs(null), null);
		assert.equal(
			getReleasePublishedAtMs({ xRootTweetId: "123", xUpdatedAt: "2026-12-20T10:00:00Z" }),
			null,
		);
		assert.equal(
			getReleasePublishedAtMs({
				xRootTweetId: "123",
				xUpdatedAt: "2026-12-20T10:00:00Z",
				linkedinPostUrn: "urn:li:share:456",
				linkedinUpdatedAt: "2026-12-20T10:05:00Z",
			}),
			Date.parse("2026-12-20T10:05:00Z"),
		);
	});
});

describe("planReelFramePruning & pruneReelFrames", () => {
	it("keeps unreleased reels and < 2 day published reels when free disk >= 50 GiB, prunes >= 2 day published", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prune-reel-test-"));
		try {
			const nowMs = Date.parse("2026-12-21T12:00:00Z");
			makeReelFixture(tmp, "pr-580-old-published");
			makeReelFixture(tmp, "pr-590-recent-published");
			makeReelFixture(tmp, "pr-642-unreleased-next");
			makeReelFixture(tmp, "pr-644-partial-post");

			const prState = {
				processedPrs: {
					580: { release: "v0.97.0" },
					590: { release: "v0.98.0" },
					642: { release: "v0.99.0" },
					644: { release: "v0.98.1" },
				},
			};
			const socialState = {
				releases: {
					"v0.97.0": {
						xRootTweetId: "1",
						xUpdatedAt: new Date(nowMs - 3 * DAY_MS).toISOString(),
						linkedinPostUrn: "urn:li:share:1",
						linkedinUpdatedAt: new Date(nowMs - 3 * DAY_MS).toISOString(),
					},
					"v0.98.0": {
						xRootTweetId: "2",
						xUpdatedAt: new Date(nowMs - 1 * DAY_MS).toISOString(),
						linkedinPostUrn: "urn:li:share:2",
						linkedinUpdatedAt: new Date(nowMs - 1 * DAY_MS).toISOString(),
					},
					"v0.98.1": {
						// X posted, LinkedIn not yet posted -> treat as unreleased!
						xRootTweetId: "3",
						xUpdatedAt: new Date(nowMs - 4 * DAY_MS).toISOString(),
					},
				},
			};

			const res = pruneReelFrames({
				reelRoot: tmp,
				prState,
				socialState,
				nowMs,
				retentionDays: 2,
				minFreeGb: 50,
				freeBytes: 200 * GIB,
				dryRun: false,
			});

			assert.equal(res.lowDiskWarning, false);
			assert.deepEqual(
				res.pruned.map((i) => ({ pr: i.prNumber, reason: i.reason })),
				[{ pr: 580, reason: "published-past-retention" }],
			);
			assert.deepEqual(
				res.kept.map((i) => ({ pr: i.prNumber, reason: i.reason })),
				[
					{ pr: 642, reason: "unreleased" },
					{ pr: 644, reason: "unreleased" },
					{ pr: 590, reason: "within-retention" },
				],
			);

			// Old published intermediates removed, delivered mp4 + brief.json preserved
			assert.equal(fs.existsSync(path.join(tmp, "pr-580-old-published", "shots")), false);
			assert.equal(fs.existsSync(path.join(tmp, "pr-580-old-published", "test-stills")), false);
			assert.equal(
				fs.existsSync(path.join(tmp, "pr-580-old-published", "pr-580-old-published.mp4")),
				true,
			);
			assert.equal(fs.existsSync(path.join(tmp, "pr-580-old-published", "brief.json")), true);

			// Recent published (< 2d) and unreleased kept intact
			assert.equal(fs.existsSync(path.join(tmp, "pr-590-recent-published", "shots")), true);
			assert.equal(fs.existsSync(path.join(tmp, "pr-642-unreleased-next", "shots")), true);
			assert.equal(fs.existsSync(path.join(tmp, "pr-644-partial-post", "shots")), true);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("prunes < 2 day published reels immediately when free disk < minFreeGb, never touching unreleased reels", () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "prune-reel-lowdisk-"));
		try {
			const nowMs = Date.parse("2026-12-21T12:00:00Z");
			makeReelFixture(tmp, "pr-591-pub-18h", { pngBytes: 4096 });
			makeReelFixture(tmp, "pr-592-pub-2h", { pngBytes: 4096 });
			makeReelFixture(tmp, "pr-642-unreleased", { pngBytes: 4096 });

			const prState = {
				processedPrs: {
					591: { release: "v0.98.0" },
					592: { release: "v0.98.1" },
					642: { release: "v0.99.0" },
				},
			};
			const socialState = {
				releases: {
					"v0.98.0": {
						xRootTweetId: "1",
						xUpdatedAt: new Date(nowMs - 18 * 3600_000).toISOString(),
						linkedinPostUrn: "urn:li:share:1",
						linkedinUpdatedAt: new Date(nowMs - 18 * 3600_000).toISOString(),
					},
					"v0.98.1": {
						xRootTweetId: "2",
						xUpdatedAt: new Date(nowMs - 2 * 3600_000).toISOString(),
						linkedinPostUrn: "urn:li:share:2",
						linkedinUpdatedAt: new Date(nowMs - 2 * 3600_000).toISOString(),
					},
				},
			};

			const plan = planReelFramePruning({
				reelRoot: tmp,
				prState,
				socialState,
				nowMs,
				retentionDays: 2,
				minFreeGb: 50,
				freeBytes: 20 * GIB,
			});

			assert.equal(plan.lowDiskWarning, true);
			assert.deepEqual(
				plan.pruned.map((i) => ({ pr: i.prNumber, reason: i.reason })),
				[
					{ pr: 591, reason: "published-low-disk" },
					{ pr: 592, reason: "published-low-disk" },
				],
			);
			assert.deepEqual(
				plan.kept.map((i) => ({ pr: i.prNumber, reason: i.reason })),
				[{ pr: 642, reason: "unreleased" }],
			);
		} finally {
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
