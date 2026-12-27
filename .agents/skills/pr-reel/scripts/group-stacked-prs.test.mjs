import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { groupStackedPrs } from "./group-stacked-prs.mjs";

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "group-stacked-prs.mjs");

describe("groupStackedPrs", () => {
	it("chains a 4-PR stack by baseRefName === prev.headRefName and aggregates files/authors on top PR", () => {
		const groups = groupStackedPrs([
			{
				number: 736,
				title: "native access/01 delta sync",
				baseRefName: "next",
				headRefName: "native-access/01-delta-sync",
				commitSha: "aaa111",
				author: { login: "abernier" },
				files: [{ path: "src/store.ts" }, { path: "web/src/tunnel.ts" }],
				body: "Part 1/4",
			},
			{
				number: 737,
				title: "feat(access): host protocol",
				baseRefName: "native-access/01-delta-sync",
				headRefName: "native-access/02-host-protocol",
				commitSha: "bbb222",
				author: { login: "abernier" },
				files: [{ path: "desktop/electron/access/host.ts" }],
				body: "Part 2/4",
			},
			{
				number: 738,
				title: "feat(access): native clients",
				baseRefName: "native-access/02-host-protocol",
				headRefName: "native-access/03-clients-native",
				commitSha: "ccc333",
				author: { login: "alice" },
				files: [{ path: "web/src/tunnel.ts" }, { path: "mobile/core/Peer.kt" }],
				body: "Part 3/4",
			},
			{
				number: 739,
				title: "feat: daemon host",
				baseRefName: "native-access/03-clients-native",
				headRefName: "native-access/04-daemon-host",
				commitSha: "ddd444",
				author: { login: "abernier" },
				files: [{ path: "src/webrtc.ts" }],
				body: "Part 4/4",
			},
		]);

		assert.equal(groups.length, 1);
		assert.equal(groups[0].stacked, true);
		assert.equal(groups[0].topPr.number, 739);
		assert.deepEqual(groups[0].combinedPrs, [736, 737, 738, 739]);
		assert.deepEqual(
			groups[0].lowerPrs.map((p) => p.number),
			[736, 737, 738],
		);
		assert.equal(groups[0].commitSha, "ddd444");
		assert.deepEqual(groups[0].files, [
			"src/store.ts",
			"web/src/tunnel.ts",
			"desktop/electron/access/host.ts",
			"mobile/core/Peer.kt",
			"src/webrtc.ts",
		]);
		assert.deepEqual(groups[0].authors, ["abernier", "alice"]);
		assert.equal(groups[0].skipReason, null);
	});

	it("handles non-adjacent stacked PRs interleaved with unrelated PRs and orders by top PR merge order", () => {
		const groups = groupStackedPrs([
			{ number: 571, baseRefName: "next", headRefName: "pine/wake-desktop", commitSha: "111", body: "<!-- pr-reel-skip -->" },
			{ number: 572, baseRefName: "next", headRefName: "fix/unrelated", commitSha: "222", body: "" },
			{ number: 574, baseRefName: "pine/wake-desktop", headRefName: "pine/wake-mobile", commitSha: "333", body: "" },
		]);

		assert.equal(groups.length, 2);
		assert.deepEqual(groups[0].combinedPrs, [572]);
		assert.equal(groups[0].stacked, false);
		assert.deepEqual(groups[1].combinedPrs, [571, 574]);
		assert.equal(groups[1].stacked, true);
		assert.equal(groups[1].topPr.number, 574);
		assert.equal(groups[1].skipReason, null);
		assert.equal(groups[1].markers.allExplicitlySkipped, false);
		assert.equal(groups[1].markers.topExplicitlySkipped, false);
	});

	it("respects <!-- pr-reel-standalone --> opt-out without breaking remaining stack links", () => {
		const groups = groupStackedPrs([
			{
				number: 801,
				baseRefName: "next",
				headRefName: "feat/part-1",
				body: "Standalone demo <!-- pr-reel-standalone -->",
			},
			{
				number: 802,
				baseRefName: "feat/part-1",
				headRefName: "feat/part-2",
				body: "Part 2",
			},
			{
				number: 803,
				baseRefName: "feat/part-2",
				headRefName: "feat/part-3",
				body: "Part 3",
			},
		]);

		assert.equal(groups.length, 2);
		assert.deepEqual(groups[0].combinedPrs, [801]);
		assert.equal(groups[0].standalone, true);
		assert.deepEqual(groups[1].combinedPrs, [802, 803]);
		assert.equal(groups[1].stacked, true);
	});

	it("supports forge-agnostic shapes (GitLab target_branch/source_branch and REST base.ref/head.ref)", () => {
		const groups = groupStackedPrs([
			{
				number: 10,
				target_branch: "main",
				source_branch: "stack/a",
				merge_commit_sha: "abc",
				user: { login: "dev1" },
				files: ["a.ts"],
			},
			{
				number: 11,
				base: { ref: "stack/a" },
				head: { ref: "stack/b" },
				mergeCommit: { oid: "def" },
				author: "dev2",
				files: ["b.ts"],
			},
		]);

		assert.equal(groups.length, 1);
		assert.deepEqual(groups[0].combinedPrs, [10, 11]);
		assert.equal(groups[0].commitSha, "def");
		assert.deepEqual(groups[0].authors, ["dev1", "dev2"]);
		assert.deepEqual(groups[0].files, ["a.ts", "b.ts"]);
	});

	it("marks skipReason when any PR already has a reel or every PR is explicitly skipped", () => {
		const alreadyFilmed = groupStackedPrs([
			{ number: 1, baseRefName: "next", headRefName: "s/1", body: "<!-- pr-reel -->" },
			{ number: 2, baseRefName: "s/1", headRefName: "s/2", body: "" },
		]);
		assert.equal(alreadyFilmed[0].skipReason, "already-has-reel");

		const allSkipped = groupStackedPrs([
			{ number: 3, baseRefName: "next", headRefName: "s/3", body: "<!-- pr-reel-skip -->" },
			{ number: 4, baseRefName: "s/3", headRefName: "s/4", body: "<!-- changelog-ignore-pr -->" },
		]);
		assert.equal(allSkipped[0].skipReason, "explicit-skip");
		assert.equal(allSkipped[0].markers.allExplicitlySkipped, true);
	});

	it("works as a pure stdin->stdout CLI without gh or network access", () => {
		const input = JSON.stringify([
			{ number: 100, baseRefName: "next", headRefName: "st/1" },
			{ number: 101, baseRefName: "st/1", headRefName: "st/2" },
		]);
		const out = execFileSync("node", [SCRIPT], { input, encoding: "utf8" });
		const parsed = JSON.parse(out);
		assert.equal(parsed.length, 1);
		assert.deepEqual(parsed[0].combinedPrs, [100, 101]);
	});
});
