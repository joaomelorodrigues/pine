import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	compareSemverDesc,
	countPrEntries,
	ensureReleaseBacklink,
	extractTagFromFilename,
	formatGalleryReadme,
	gistFileAnchor,
	parseReadmeReleases,
	stripReleaseBacklink,
	upsertReleaseEntry,
} from "./gallery-gist.mjs";

const LEGACY_README = `# Pine PR Reels Gallery

YouTube: [Pine (@pine_pmndre)](https://www.youtube.com/@pine_pmndre)

All \`pmndre/pine\` PR demo reels, ordered reverse-chronologically.

## Releases

| File | Release | Direction | Reels | Date | Social |
| --- | --- | --- | ---: | --- | --- |
| [01-next.md](#file-01-next-md) | \`next\` (unreleased) | — | 2 | — | — |
| [02-v0.99.0.md](#file-02-v0-99-0-md) | [v0.99.0](https://github.com/pmndre/pine/releases/tag/v0.99.0) | \`swiss-flat/basalt\` | 12 | 2026-12-21 | [X](https://x.com/i/status/1) · [LinkedIn](https://linkedin.com/1) |
| [03-v0.98.0.md](#file-03-v0-98-0-md) | [v0.98.0](https://github.com/pmndre/pine/releases/tag/v0.98.0) | \`sculptural/alabaster\` | 2 | 2026-12-18 | [X](https://x.com/i/status/2) |
| [04-v0.86.0.md](#file-04-v0-86-0-md) | [v0.86.0](https://github.com/pmndre/pine/releases/tag/v0.86.0) | — | 3 | 2026-12-09 | [YouTube](https://youtu.be/abc) |
`;

describe("compareSemverDesc", () => {
	it("orders semver tags descending including 2-digit and 3-digit minors", () => {
		const tags = ["v0.86.0", "v0.100.0", "v0.99.0", "v1.0.0", "v0.99.1", "v0.9.0"];
		assert.deepEqual([...tags].sort(compareSemverDesc), [
			"v1.0.0",
			"v0.100.0",
			"v0.99.1",
			"v0.99.0",
			"v0.86.0",
			"v0.9.0",
		]);
	});
});

describe("extractTagFromFilename", () => {
	it("parses both legacy rank-prefixed and clean per-release filenames", () => {
		assert.equal(extractTagFromFilename("02-v0.99.0.md"), "v0.99.0");
		assert.equal(extractTagFromFilename("14-v0.86.0.md"), "v0.86.0");
		assert.equal(extractTagFromFilename("v0.100.0.md"), "v0.100.0");
		assert.equal(extractTagFromFilename("00-README.md"), null);
		assert.equal(extractTagFromFilename("01-next.md"), null);
	});
});

describe("ensureReleaseBacklink", () => {
	it("inserts the backlink once below the H1 and stays idempotent", () => {
		const url = "https://gist.github.com/abernier/eb6861675c84d555e8e55c18b2bd77dc";
		const input = "# [v0.99.0](https://github.com/pmndre/pine/releases/tag/v0.99.0) (2026-12-21)\n\n<details><summary>Table of contents (12 PRs)</summary>\n";
		const once = ensureReleaseBacklink(input, url);
		assert.equal(
			once,
			`# [v0.99.0](https://github.com/pmndre/pine/releases/tag/v0.99.0) (2026-12-21)\n\n[← All releases](${url})\n\n<details><summary>Table of contents (12 PRs)</summary>\n`,
		);
		assert.equal(ensureReleaseBacklink(once, url), once);
	});

	it("strips the backlink cleanly when mirroring inline", () => {
		const url = "https://gist.github.com/abernier/eb6861675c84d555e8e55c18b2bd77dc";
		const input = "# [v0.99.0](https://github.com/pmndre/pine/releases/tag/v0.99.0) (2026-12-21)\n\n<details><summary>Table of contents (12 PRs)</summary>\n";
		const withLink = ensureReleaseBacklink(input, url);
		assert.equal(stripReleaseBacklink(withLink), input);
		assert.equal(gistFileAnchor("02-v0.99.0.md"), "#file-02-v0-99-0-md");
	});
});

describe("parseReadmeReleases & formatGalleryReadme", () => {
	it("parses legacy README tables accurately", () => {
		const parsed = parseReadmeReleases(LEGACY_README);
		assert.equal(parsed.nextCount, 2);
		assert.equal(parsed.releases.length, 3);
		assert.deepEqual(parsed.releases[0], {
			tag: "v0.99.0",
			galleryUrl: null,
			fileName: "v0.99.0.md",
			direction: "swiss-flat/basalt",
			reels: 12,
			date: "2026-12-21",
			social: "[X](https://x.com/i/status/1) · [LinkedIn](https://linkedin.com/1)",
		});
		assert.equal(parsed.releases[2].direction, null);
		assert.equal(parsed.releases[2].reels, 3);
	});

	it("keeps latest 10 releases visible and collapses older releases into <details>, round-tripping cleanly", () => {
		const releases = [];
		for (let minor = 86; minor <= 99; minor++) {
			releases.push({
				tag: `v0.${minor}.0`,
				galleryUrl: `https://gist.github.com/abernier/gist${minor}`,
				direction: minor >= 98 ? "swiss-flat/basalt" : null,
				reels: minor - 85,
				date: `2026-12-${String(minor - 78).padStart(2, "0")}`,
				social: `[X](https://x.com/i/status/${minor})`,
			});
		}

		const md = formatGalleryReadme({ nextCount: 3, releases, recentLimit: 10 });
		assert.match(md, /\[`02-v0\.99\.0\.md`\]\(#file-02-v0-99-0-md\)/);
		assert.match(md, /\| \[01-next\.md\]\(#file-01-next-md\) \| `next` \(unreleased\) \| — \| 3 \| — \| — \|/);
		assert.match(md, /<details><summary>Older releases \(4\)<\/summary>\n\n\| Gallery \| Release \|/);
		assert.match(md, /\n\n<\/details>\n$/);

		// Top table has v0.99.0 .. v0.90.0 (10 releases); details has v0.89.0 .. v0.86.0 (4 releases).
		const [topPart, archivePart] = md.split("<details>");
		assert.ok(topPart.includes("[v0.99.0.md](https://gist.github.com/abernier/gist99)"));
		assert.ok(topPart.includes("[v0.90.0.md](https://gist.github.com/abernier/gist90)"));
		assert.ok(!topPart.includes("[v0.89.0.md]"));
		assert.ok(archivePart.includes("[v0.89.0.md](https://gist.github.com/abernier/gist89)"));
		assert.ok(archivePart.includes("[v0.86.0.md](https://gist.github.com/abernier/gist86)"));

		// Round-trip parse reads BOTH visible and collapsed tables without data loss.
		const reparsed = parseReadmeReleases(md);
		assert.equal(reparsed.nextCount, 3);
		assert.equal(reparsed.releases.length, 14);
		assert.equal(reparsed.releases[0].tag, "v0.99.0");
		assert.equal(reparsed.releases[0].galleryUrl, "https://gist.github.com/abernier/gist99");
		assert.equal(reparsed.releases[13].tag, "v0.86.0");
		assert.equal(reparsed.releases[13].galleryUrl, "https://gist.github.com/abernier/gist86");
	});

	it("omits <details> when total releases <= recentLimit", () => {
		const md = formatGalleryReadme({
			nextCount: 0,
			releases: [
				{
					tag: "v0.99.0",
					galleryUrl: "https://gist.github.com/abernier/abc",
					direction: "swiss-flat/basalt",
					reels: 12,
					date: "2026-12-21",
					social: null,
				},
			],
			recentLimit: 10,
		});
		assert.ok(!md.includes("<details>"));
	});

	it("upsertReleaseEntry preserves existing fields on partial updates", () => {
		const base = [
			{
				tag: "v0.99.0",
				galleryUrl: "https://gist.github.com/abernier/abc",
				fileName: "v0.99.0.md",
				direction: "swiss-flat/basalt",
				reels: 12,
				date: "2026-12-21",
				social: "[X](https://x.com/i/status/1)",
			},
		];
		const updated = upsertReleaseEntry(base, {
			tag: "v0.99.0",
			social: "[X](https://x.com/i/status/1) · [YouTube](https://youtu.be/xyz)",
		});
		assert.equal(updated.length, 1);
		assert.equal(updated[0].galleryUrl, "https://gist.github.com/abernier/abc");
		assert.equal(updated[0].direction, "swiss-flat/basalt");
		assert.equal(updated[0].reels, 12);
		assert.equal(updated[0].social, "[X](https://x.com/i/status/1) · [YouTube](https://youtu.be/xyz)");
	});

	it("counts PR entries cleanly", () => {
		const sample = "# next\n\n## [PR #642](https://github.com/pmndre/pine/pull/642) — foo\n\n## [PR #640](https://github.com/pmndre/pine/pull/640) — bar\n";
		assert.equal(countPrEntries(sample), 2);
	});
});
