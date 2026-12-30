// Security boundary tests for GitHub release notes parsing and media URL allowlisting (src/releases.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { isAllowedReleaseMediaUrl, isValidReleaseTag, parseRelease, parseReleases, parseTimeline } from "../src/releases.ts";

test("isAllowedReleaseMediaUrl allows only clean https URLs on GitHub and Pine R2 media hosts", () => {
	assert.equal(isAllowedReleaseMediaUrl("https://gist.githubusercontent.com/abernier/abc/raw/preview.gif"), true);
	assert.equal(isAllowedReleaseMediaUrl("https://raw.githubusercontent.com/pmndre/pine/main/img.png"), true);
	assert.equal(isAllowedReleaseMediaUrl("https://user-images.githubusercontent.com/1/2.gif"), true);
	assert.equal(isAllowedReleaseMediaUrl("https://objects.githubusercontent.com/asset/foo.png"), true);
	assert.equal(isAllowedReleaseMediaUrl("https://release-assets.githubusercontent.com/github-production-release-asset/1/timeline.json"), true);
	assert.equal(isAllowedReleaseMediaUrl("https://github.com/user-attachments/assets/123"), true);
	assert.equal(isAllowedReleaseMediaUrl("https://pub-d782ee841ac9486b80ecdb057ab918db.r2.dev/reels/pr-853/07e82abc/preview.gif"), true);

	for (const bad of [
		"",
		"http://gist.githubusercontent.com/a/b/raw/preview.gif",
		"http://pub-d782ee841ac9486b80ecdb057ab918db.r2.dev/reels/pr-853/07e82abc/preview.gif",
		"https://pub-00000000000000000000000000000000.r2.dev/reels/pr-853/07e82abc/preview.gif",
		"https://pub-d782ee841ac9486b80ecdb057ab918db.r2.dev.evil.example/preview.gif",
		"https://evil.example/preview.gif",
		"https://gist.githubusercontent.com.evil.example/preview.gif",
		"https://user:pass@gist.githubusercontent.com/a/b/raw/preview.gif",
		"https://gist.githubusercontent.com:8443/a/b/raw/preview.gif",
		"file:///etc/passwd",
		"javascript:alert(1)",
		"data:image/png;base64,AAAA",
	]) {
		assert.equal(isAllowedReleaseMediaUrl(bad), false, `must reject ${bad}`);
	}
});

test("parseRelease builds fixed GitHub links, rejects foreign media hosts, and parses highlights and changes", () => {
	assert.equal(parseRelease({ tag_name: "v0.87.0-next.1" }), undefined);
	assert.equal(parseRelease({ tag_name: "not-a-tag" }), undefined);

	const parsed = parseRelease({
		tag_name: "v0.87.0",
		name: "v0.87.0",
		published_at: "2026-12-10T10:00:00Z",
		html_url: "https://evil.example/phish",
		body: [
			"### Visual highlights",
			"<p>",
			'  <a href="https://github.com/pmndre/pine/pull/346" title="#346 Unified hovercards across tabs and sidebar rows — click to watch HD MP4"><img src="https://gist.githubusercontent.com/abernier/id1/raw/preview.gif" alt="Unified hovercards (#346)" /></a>',
			'  <a href="https://github.com/pmndre/pine/pull/853" title="#853 Disk-backed Canvas folder import — click to watch HD MP4"><img src="https://pub-d782ee841ac9486b80ecdb057ab918db.r2.dev/reels/pr-853/07e82abc/preview.gif" alt="Disk-backed Canvas folder import (#853)" /></a>',
			'  <a href="https://evil.example/pull/999" title="Spoofed"><img src="https://evil.example/tracker.gif" alt="Spoofed" /></a>',
			'  <a href="https://evil.example/redirect" title="#334 Inline /skill: autocomplete"><img src="https://gist.githubusercontent.com/abernier/id2/raw/preview.gif" alt="Inline /skill: autocomplete (#334)" /></a>',
			"</p>",
			"",
			"## What's Changed",
			"* feat(desktop): unified hovercards across tabs and sidebar rows by @abernier in https://github.com/pmndre/pine/pull/346",
			"* fix(security): persist always-here approvals across restarts by @drcmda in https://github.com/pmndre/pine/pull/325",
		].join("\n"),
	});

	assert.ok(parsed);
	assert.equal(parsed.version, "0.87.0");
	assert.equal(parsed.url, "https://github.com/pmndre/pine/releases/tag/v0.87.0", "release url must be built from tag, never html_url");
	assert.equal(parsed.highlights.length, 3, "foreign image host highlight must be dropped");
	assert.equal(parsed.highlights[0].prNumber, 346);
	assert.equal(parsed.highlights[0].prUrl, "https://github.com/pmndre/pine/pull/346");
	assert.equal(parsed.highlights[1].prNumber, 853);
	assert.equal(parsed.highlights[1].imageUrl, "https://pub-d782ee841ac9486b80ecdb057ab918db.r2.dev/reels/pr-853/07e82abc/preview.gif");
	assert.equal(parsed.highlights[2].prNumber, 334);
	assert.equal(parsed.highlights[2].prUrl, "https://github.com/pmndre/pine/pull/334", "spoofed href must be replaced by fixed PR template");
	assert.equal(parsed.changes.length, 2);
	assert.equal(parsed.changes[1].kind, "fix");
	assert.equal(parsed.changes[1].prNumber, 325);
});

test("parseReleases and isValidReleaseTag accept only clean stable non-empty releases", () => {
	assert.equal(isValidReleaseTag("v0.88.1"), true);
	for (const bad of ["", "v0.89.0-next.1", "0.88.1", "../v0.88.1", "v0.88.1?foo=1"]) {
		assert.equal(isValidReleaseTag(bad), false, `must reject tag ${bad}`);
	}

	const list = parseReleases([
		{ tag_name: "v0.89.0-next.1", prerelease: true, body: "* feat: preview" },
		{ tag_name: "v0.88.2", draft: true, body: "* fix: draft" },
		{ tag_name: "v0.88.1", prerelease: false, draft: false, body: "* fix: patch (#359)" },
		{ tag_name: "v0.88.1", prerelease: false, draft: false, body: "* fix: duplicate" },
		{ tag_name: "v0.88.0", prerelease: false, draft: false, body: "" },
		{ tag_name: "v0.87.0", prerelease: false, draft: false, body: "* feat: highlights (#346)" },
	]);
	assert.deepEqual(list.map((r) => r.tag), ["v0.88.1", "v0.87.0"]);
});

test("parseRelease allowlists timeline.json asset URL and rejects foreign or malformed URLs", () => {
	const allowed = parseRelease({
		tag_name: "v0.108.0",
		body: "* feat: timeline (#834)",
		assets: [
			{ name: "other.json", browser_download_url: "https://github.com/pmndre/pine/releases/download/v0.108.0/other.json" },
			{ name: "timeline.json", browser_download_url: "https://github.com/pmndre/pine/releases/download/v0.108.0/timeline.json" },
		],
	});
	assert.ok(allowed);
	assert.equal(allowed.timelineUrl, "https://github.com/pmndre/pine/releases/download/v0.108.0/timeline.json");

	for (const badUrl of [
		"https://evil.example/timeline.json",
		"http://github.com/pmndre/pine/releases/download/v0.108.0/timeline.json",
		"https://user:pass@github.com/pmndre/pine/releases/download/v0.108.0/timeline.json",
		"https://github.com:8443/pmndre/pine/releases/download/v0.108.0/timeline.json",
		"file:///etc/passwd",
		"javascript:alert(1)",
	]) {
		const rejected = parseRelease({
			tag_name: "v0.108.0",
			body: "* feat: timeline (#834)",
			assets: [{ name: "timeline.json", browser_download_url: badUrl }],
		});
		assert.ok(rejected);
		assert.equal(rejected.timelineUrl, undefined, `must reject timelineUrl ${badUrl}`);
	}
});

const validTimeline = () => ({
	v: 1,
	headSha: "3ff664c",
	from: "2026-11-11",
	to: "2026-12-29",
	totals: { commits: 120, contributors: 5, releases: 10, adrs: 16, added: 50000, deleted: 12000, days: 49 },
	series: [
		{ id: "paul", name: "Paul Henschel", commits: 70, added: 30000, deleted: 8000, share: 58.3, focus: "Local OS" },
		{ id: "community", name: "Community", commits: 50, added: 20000, deleted: 4000, share: 41.7, contributors: 4 },
	],
	ages: [
		{ id: "I", label: "Foundation", from: "2026-11-11", to: "2026-11-17" },
		{ id: "II", label: "P2P", from: "2026-11-18" },
	],
	points: [
		{ date: "2026-11-11", shares: [60, 40], commits: 12, velocity: 12 },
		{ date: "2026-12-29", shares: [50, 50], commits: 8, velocity: 10.4 },
	],
	milestones: [
		{ date: "2026-12-15", label: "Peers & Share", pr: 509, author: "Antoine Bernier", featured: true },
		{ date: "2026-11-22", label: "Swarm", author: "Paul Henschel" },
	],
	releases: [
		{ tag: "v0.1.0", date: "2026-11-11" },
		{ tag: "v0.108.0", date: "2026-12-29" },
	],
	modules: [
		{ name: "Desktop UX/UI", added: 25000, shares: [60, 40] },
	],
});

test("parseTimeline accepts a valid payload and strips extra properties", () => {
	const parsed = parseTimeline({ ...validTimeline(), injected: "<script>alert(1)</script>" });
	assert.ok(parsed);
	assert.equal(parsed.v, 1);
	assert.equal(parsed.headSha, "3ff664c");
	assert.equal(parsed.series.length, 2);
	assert.equal(parsed.ages[1].to, undefined);
	assert.equal(parsed.milestones[0].pr, 509);
	assert.equal("injected" in parsed, false);
});

test("parseTimeline strictly rejects invalid versions, dates, bounds, numbers, PRs, and mismatched series lengths", () => {
	const cases: Array<[string, (t: Record<string, unknown>) => unknown]> = [
		["null payload", () => null],
		["array payload", () => []],
		["wrong version", (t) => ({ ...t, v: 2 })],
		["invalid headSha", (t) => ({ ...t, headSha: "not-a-sha!" })],
		["malformed date", (t) => ({ ...t, from: "2026-1-1" })],
		["impossible calendar date", (t) => ({ ...t, to: "2026-02-30" })],
		["from after to", (t) => ({ ...t, from: "2026-12-30", to: "2026-12-29" })],
		["age from after to", (t) => ({ ...t, ages: [{ id: "I", label: "Bad", from: "2026-12-02", to: "2026-12-01" }] })],
		["overlong series name", (t) => ({ ...t, series: [{ ...(t.series as any[])[0], name: "x".repeat(81) }] })],
		["too many points", (t) => ({ ...t, points: Array.from({ length: 65 }, () => (t.points as any[])[0]) })],
		["NaN velocity", (t) => ({ ...t, points: [{ date: "2026-11-11", shares: [60, 40], commits: 1, velocity: Number.NaN }] })],
		["Infinity share", (t) => ({ ...t, points: [{ date: "2026-11-11", shares: [Number.POSITIVE_INFINITY, 0], commits: 1, velocity: 1 }] })],
		["negative commits", (t) => ({ ...t, totals: { ...(t.totals as any), commits: -1 } })],
		["share above 100", (t) => ({ ...t, points: [{ date: "2026-11-11", shares: [101, 0], commits: 1, velocity: 1 }] })],
		["zero PR number", (t) => ({ ...t, milestones: [{ date: "2026-12-15", label: "Bad", pr: 0 }] })],
		["negative PR number", (t) => ({ ...t, milestones: [{ date: "2026-12-15", label: "Bad", pr: -5 }] })],
		["float PR number", (t) => ({ ...t, milestones: [{ date: "2026-12-15", label: "Bad", pr: 47.5 }] })],
		["string PR number", (t) => ({ ...t, milestones: [{ date: "2026-12-15", label: "Bad", pr: "47" }] })],
		["point shares length mismatch", (t) => ({ ...t, points: [{ date: "2026-11-11", shares: [100], commits: 1, velocity: 1 }] })],
		["module shares length mismatch", (t) => ({ ...t, modules: [{ name: "Desktop UX/UI", added: 100, shares: [50, 30, 20] }] })],
		["prerelease tag in releases", (t) => ({ ...t, releases: [{ tag: "v0.108.0-next.1", date: "2026-12-29" }] })],
	];

	for (const [label, mutate] of cases) {
		assert.equal(parseTimeline(mutate(validTimeline())), undefined, `must reject: ${label}`);
	}
});
