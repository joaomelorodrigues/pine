// Builds the deterministic AoE2-style release timeline JSON from git history and
// docs/timeline-narrative.json. Uses Node built-ins only.
//
// Usage:
//   node scripts/timeline.mjs                 # print timeline JSON to stdout
//   node scripts/timeline.mjs --out <file>    # write timeline JSON to file
//   node scripts/timeline.mjs --summary       # print JSON delta since narrative.lastSha
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_ROOT = path.resolve(import.meta.dirname, "..");
const MAX_POINTS = 36;
const ROLLING_DAYS = 5;
const TOP_AUTHORS = 2;
const TOP_MODULES = 6;
const REFRESH_COMMIT_THRESHOLD = 50;
const STABLE_TAG_RE = /(?:^|,\s*)tag:\s*(v\d{1,5}\.\d{1,5}\.\d{1,5})(?=,|$)/g;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ADR_FILE_RE = /^\d+.*\.md$/;
const FEAT_SUBJECT_RE = /^feat(?:\([^)]+\))?!?:/i;

const EXCLUDED_PATH_RE = new RegExp(
	[
		// Lockfiles
		"(?:^|/)(?:package-lock\\.json|pnpm-lock\\.yaml|yarn\\.lock|bun\\.lockb?|Cargo\\.lock|Podfile\\.lock|Gemfile\\.lock|skills-lock\\.json)$",
		// Build / generated directories
		"(?:^|/)(?:dist|build|out|\\.next|node_modules)/",
		// Binary, media, font, archive, and map assets
		"\\.(?:png|jpe?g|gif|webp|ico|icns|svg|bmp|tiff?|avif|mp4|webm|mov|mkv|avi|mp3|wav|ogg|m4a|flac|aac|woff2?|ttf|otf|eot|pdf|zip|tar|gz|tgz|bz2|xz|7z|dmg|exe|dll|so|dylib|a|o|jar|apk|aab|ipa|wasm|bin|onnx|model|pb|dat|sqlite|db|map)$",
	].join("|"),
	"i",
);

const MODULE_NAMES = [
	"P2P, Share & A2A",
	"Mobile & Web",
	"Desktop UX/UI",
	"Security, Browser & CUA",
	"Daemon & Orchestration",
	"Tests & Docs",
	"Skills, CI & Reels",
];

function slugify(name) {
	const slug = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return slug || "series";
}

function normalizeNumstatPath(raw) {
	let p = raw.trim();
	if (p.includes(" => ")) {
		p = p.replace(/\{[^{}]* => ([^{}]*)\}/g, "$1");
		if (p.includes(" => ")) p = p.split(" => ").pop() ?? p;
		p = p.replace(/\/+/g, "/").replace(/^\/+/, "");
	}
	return p;
}

export function isExcludedTimelinePath(filePath) {
	return EXCLUDED_PATH_RE.test(filePath);
}

export function classifyTimelineModule(filePath) {
	const p = filePath.replace(/^\/+/, "");
	if (/^examples\/home\/views\//.test(p)) {
		return "Desktop UX/UI";
	}
	if (
		/^(?:\.github|\.agents|\.claude|skills|reel|scripts|packaging|Casks|forward|examples)\//.test(p) ||
		/^(?:branchstat\.json|\.mcp\.json|\.gitignore|\.worktreeinclude|package\.json|tsconfig.*\.json)$/.test(p)
	) {
		return "Skills, CI & Reels";
	}
	if (
		/^(?:test|baseline|docs|proposals)\//.test(p) ||
		/(?:^|\/)(?:test|__tests__)\//.test(p) ||
		/\.test\.[cm]?[jt]sx?$/.test(p) ||
		/\.md$/i.test(p) ||
		p === "LICENSE"
	) {
		return "Tests & Docs";
	}
	if (/^(?:mobile|web)\//.test(p) || /^src\/(?:remote|push|push-crypto)\.ts$/.test(p)) {
		return "Mobile & Web";
	}
	if (
		/^src\/(?:peers?|peer-pairing|peer-protocol|peer-transport|shares|remote-shares|live-links|a2a-sanitize|a2a-webrtc|p2p-catalog|agent-catalog|agent-bundle|ard-catalog|catalog-sync|webrtc|handover)\.ts$/.test(
			p,
		) ||
		/^desktop\/(?:electron\/(?:access\/peer|share)\.ts|src\/(?:A2ACards|CatalogsTab|LiveShareTab|PeerPairingToast|Peers|ShareDialog|components\/(?:participant-hovercard|participants-panel|share-popover))(?:\.stories)?\.tsx?)$/.test(
			p,
		)
	) {
		return "P2P, Share & A2A";
	}
	if (
		/^desktop\//.test(p) ||
		/^src\/(?:design(?:-[a-z]+)?|themes|theme-colors|views|view-kit|workspace-view|media-thumbs)\.ts$/.test(p) ||
		/^src\/tui\//.test(p) ||
		/^mcp\/design-export\.ts$/.test(p)
	) {
		return "Desktop UX/UI";
	}
	if (
		/^(?:extension|sandbox-bin)\//.test(p) ||
		/^mcp\/(?:browser|browser-input|browser-player|chrome|computer|computer-input|computer-linux|render|web|input-schema|lib|acp-bridge)(?:\.[a-z]+)?$/.test(
			p,
		) ||
		/^src\/(?:security|actions|permissions|sandbox-fs|sandbox-linux|sandbox-setup|access|browser-build|browser-input|browser-view|chrome|computer|computer-view|net|open-link|acp|acp-install)(?:\.[a-z]+|\/|$)/.test(
			p,
		)
	) {
		return "Security, Browser & CUA";
	}
	return "Daemon & Orchestration";
}

/**
 * Distribute counts into percentages summing exactly to 100 (or 100.0 for decimals=1)
 * using the largest-remainder (Hamilton) method with deterministic index tie-breaking.
 */
function toPercentShares(counts, decimals = 1) {
	const scale = 10 ** decimals;
	const target = 100 * scale;
	const total = counts.reduce((acc, n) => acc + n, 0);
	if (total <= 0) return null;
	const exact = counts.map((n, index) => {
		const scaled = (n / total) * target;
		const floor = Math.floor(scaled);
		return { index, floor, rem: scaled - floor };
	});
	let left = target - exact.reduce((acc, item) => acc + item.floor, 0);
	const order = [...exact].sort((a, b) => b.rem - a.rem || a.index - b.index);
	for (let i = 0; i < left; i++) {
		order[i % order.length].floor += 1;
	}
	return exact.map((item) => item.floor / scale);
}

function compareSemverTag(a, b) {
	const pa = a.slice(1).split(".").map(Number);
	const pb = b.slice(1).split(".").map(Number);
	for (let i = 0; i < 3; i++) {
		if (pa[i] !== pb[i]) return pa[i] - pb[i];
	}
	return 0;
}

function calendarDaysBetween(from, to) {
	const [fy, fm, fd] = from.split("-").map(Number);
	const [ty, tm, td] = to.split("-").map(Number);
	const cur = new Date(Date.UTC(fy, fm - 1, fd));
	const end = new Date(Date.UTC(ty, tm - 1, td));
	const out = [];
	while (cur <= end) {
		out.push(cur.toISOString().slice(0, 10));
		cur.setUTCDate(cur.getUTCDate() + 1);
	}
	return out;
}

function readNarrative(root) {
	const file = path.join(root, "docs", "timeline-narrative.json");
	try {
		const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
		if (parsed && typeof parsed === "object") return parsed;
	} catch {
		// Narrative file is optional; fallback to empty defaults.
	}
	return { v: 1, lastSha: "", ages: [], milestones: [], focus: {}, aliases: {} };
}

function countAdrs(root) {
	const dir = path.join(root, "docs", "adr");
	try {
		return fs.readdirSync(dir).filter((name) => ADR_FILE_RE.test(name)).length;
	} catch {
		return 0;
	}
}

function gitRun(root, args) {
	return execFileSync("git", args, {
		cwd: root,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		maxBuffer: 64 * 1024 * 1024,
	});
}

function parseGitLog(raw, aliases) {
	const commits = [];
	let current = null;
	for (const line of raw.split("\n")) {
		if (line.startsWith("COMMIT|")) {
			const parts = line.split("|");
			const sha = (parts[1] ?? "").trim();
			const date = (parts[2] ?? "").trim();
			const rawAuthor = (parts[3] ?? "").trim();
			const refs = (parts[4] ?? "").trim();
			const subject = parts.slice(5).join("|").trim();
			if (!sha || !ISO_DATE_RE.test(date)) {
				current = null;
				continue;
			}
			const author = aliases[rawAuthor] ?? (rawAuthor || "Unknown");
			const tags = [];
			STABLE_TAG_RE.lastIndex = 0;
			for (const m of refs.matchAll(STABLE_TAG_RE)) {
				if (m[1]) tags.push(m[1]);
			}
			current = { sha, date, author, tags, subject, files: [] };
			commits.push(current);
			continue;
		}
		if (!current || !line) continue;
		const tab1 = line.indexOf("\t");
		if (tab1 < 0) continue;
		const tab2 = line.indexOf("\t", tab1 + 1);
		if (tab2 < 0) continue;
		const addedRaw = line.slice(0, tab1);
		const deletedRaw = line.slice(tab1 + 1, tab2);
		if (addedRaw === "-" || deletedRaw === "-") continue;
		const added = Number(addedRaw);
		const deleted = Number(deletedRaw);
		if (!Number.isFinite(added) || !Number.isFinite(deleted)) continue;
		const filePath = normalizeNumstatPath(line.slice(tab2 + 1));
		if (!filePath || isExcludedTimelinePath(filePath)) continue;
		current.files.push({ path: filePath, added, deleted });
	}
	return commits;
}

/**
 * Compute the deterministic AoE2-style ReleaseTimeline from git history and docs/timeline-narrative.json.
 */
export function buildTimeline(root = DEFAULT_ROOT) {
	const narrative = readNarrative(root);
	const aliases = narrative.aliases && typeof narrative.aliases === "object" ? narrative.aliases : {};
	const focusMap = narrative.focus && typeof narrative.focus === "object" ? narrative.focus : {};

	const log = gitRun(root, [
		"log",
		"--first-parent",
		"--reverse",
		"--format=COMMIT|%H|%ad|%an|%D|%s",
		"--date=short",
		"--numstat",
	]);
	const commits = parseGitLog(log, aliases);
	if (commits.length === 0) return null;

	const headSha = commits[commits.length - 1].sha.slice(0, 7);

	// 1. Rank authors by commit count: top 2 + Community bucket for the rest.
	const authorStats = new Map();
	for (const c of commits) {
		let entry = authorStats.get(c.author);
		if (!entry) {
			entry = { name: c.author, commits: 0, added: 0, deleted: 0 };
			authorStats.set(c.author, entry);
		}
		entry.commits += 1;
		for (const f of c.files) {
			entry.added += f.added;
			entry.deleted += f.deleted;
		}
	}

	const ranked = [...authorStats.values()].sort(
		(a, b) => b.commits - a.commits || b.added - a.added || a.name.localeCompare(b.name),
	);
	const top = ranked.slice(0, TOP_AUTHORS);
	const rest = ranked.slice(TOP_AUTHORS);

	const seriesDefs = top.map((a) => ({
		id: slugify(a.name),
		name: a.name,
		commits: a.commits,
		added: a.added,
		deleted: a.deleted,
		...(typeof focusMap[a.name] === "string" && focusMap[a.name].trim() ? { focus: focusMap[a.name].trim() } : {}),
	}));
	if (rest.length > 0) {
		const commCommits = rest.reduce((s, a) => s + a.commits, 0);
		const commAdded = rest.reduce((s, a) => s + a.added, 0);
		const commDeleted = rest.reduce((s, a) => s + a.deleted, 0);
		seriesDefs.push({
			id: "community",
			name: "Community",
			commits: commCommits,
			added: commAdded,
			deleted: commDeleted,
			contributors: rest.length,
			...(typeof focusMap.Community === "string" && focusMap.Community.trim()
				? { focus: focusMap.Community.trim() }
				: {}),
		});
	}

	const overallShares = toPercentShares(
		seriesDefs.map((s) => s.commits),
		1,
	);
	const series = seriesDefs.map((s, idx) => ({
		...s,
		share: overallShares ? overallShares[idx] : 0,
	}));

	const seriesIndexByAuthor = new Map();
	for (let i = 0; i < top.length; i++) seriesIndexByAuthor.set(top[i].name, i);
	const communityIdx = rest.length > 0 ? top.length : -1;
	const seriesIndexOf = (author) => seriesIndexByAuthor.get(author) ?? communityIdx;

	// 2. Daily commit counts per series, releases, and module totals.
	const dayMap = new Map();
	const releaseMap = new Map();
	const moduleStats = new Map(
		MODULE_NAMES.map((name) => [name, { name, added: 0, bySeries: Array(series.length).fill(0) }]),
	);

	let totalAdded = 0;
	let totalDeleted = 0;
	let minDate = commits[0].date;
	let maxDate = commits[0].date;

	for (const c of commits) {
		if (c.date < minDate) minDate = c.date;
		if (c.date > maxDate) maxDate = c.date;

		const sIdx = seriesIndexOf(c.author);
		let dayCounts = dayMap.get(c.date);
		if (!dayCounts) {
			dayCounts = Array(series.length).fill(0);
			dayMap.set(c.date, dayCounts);
		}
		if (sIdx >= 0) dayCounts[sIdx] += 1;

		for (const tag of c.tags) {
			if (!releaseMap.has(tag)) releaseMap.set(tag, c.date);
		}

		for (const f of c.files) {
			totalAdded += f.added;
			totalDeleted += f.deleted;
			if (f.added > 0) {
				const modName = classifyTimelineModule(f.path);
				const mod = moduleStats.get(modName);
				if (mod) {
					mod.added += f.added;
					if (sIdx >= 0) mod.bySeries[sIdx] += f.added;
				}
			}
		}
	}

	// 3. 5-day rolling shares (summing to 100.0) & rolling commit velocity, sampled <= 36 points.
	const allDays = calendarDaysBetween(minDate, maxDate);
	const dailySeries = allDays.map((date) => dayMap.get(date) ?? Array(series.length).fill(0));
	const allPoints = [];
	let lastShares = overallShares ?? Array(series.length).fill(0);

	for (let i = 0; i < allDays.length; i++) {
		const start = Math.max(0, i - (ROLLING_DAYS - 1));
		const windowLen = i - start + 1;
		const windowCounts = Array(series.length).fill(0);
		let windowCommits = 0;
		for (let j = start; j <= i; j++) {
			const row = dailySeries[j];
			for (let s = 0; s < series.length; s++) {
				windowCounts[s] += row[s];
				windowCommits += row[s];
			}
		}
		const dayCommits = dailySeries[i].reduce((acc, n) => acc + n, 0);
		const shares = toPercentShares(windowCounts, 1) ?? lastShares;
		lastShares = shares;
		const velocity = Math.round((windowCommits / windowLen) * 10) / 10;
		allPoints.push({ date: allDays[i], shares, commits: dayCommits, velocity });
	}

	let points = allPoints;
	if (allPoints.length > MAX_POINTS) {
		points = [];
		for (let k = 0; k < MAX_POINTS; k++) {
			const idx = Math.round((k * (allPoints.length - 1)) / (MAX_POINTS - 1));
			points.push(allPoints[idx]);
		}
	}

	// 4. Releases sorted chronologically, then semver.
	const releases = [...releaseMap.entries()]
		.map(([tag, date]) => ({ tag, date }))
		.sort((a, b) => a.date.localeCompare(b.date) || compareSemverTag(a.tag, b.tag));

	// 5. Top 6 modules by added lines with integer shares summing to 100.
	const modules = [...moduleStats.values()]
		.filter((m) => m.added > 0)
		.sort((a, b) => b.added - a.added || a.name.localeCompare(b.name))
		.slice(0, TOP_MODULES)
		.map((m) => ({
			name: m.name,
			added: m.added,
			shares: toPercentShares(m.bySeries, 0) ?? Array(series.length).fill(0),
		}));

	// 6. Clean narrative ages & milestones.
	const ages = Array.isArray(narrative.ages)
		? narrative.ages
				.filter((a) => a && typeof a.id === "string" && typeof a.label === "string" && ISO_DATE_RE.test(a.from))
				.map((a) => ({
					id: a.id,
					label: a.label,
					from: a.from,
					...(typeof a.to === "string" && ISO_DATE_RE.test(a.to) ? { to: a.to } : {}),
				}))
		: [];

	const milestones = Array.isArray(narrative.milestones)
		? narrative.milestones
				.filter((m) => m && ISO_DATE_RE.test(m.date) && typeof m.label === "string")
				.map((m) => ({
					date: m.date,
					label: m.label,
					...(Number.isSafeInteger(m.pr) && m.pr > 0 ? { pr: m.pr } : {}),
					...(typeof m.author === "string" && m.author.trim() ? { author: m.author.trim() } : {}),
					...(m.featured === true ? { featured: true } : {}),
				}))
		: [];

	return {
		v: 1,
		headSha,
		from: minDate,
		to: maxDate,
		totals: {
			commits: commits.length,
			contributors: ranked.length,
			releases: releases.length,
			adrs: countAdrs(root),
			added: totalAdded,
			deleted: totalDeleted,
			days: allDays.length,
		},
		series,
		ages,
		points,
		milestones,
		releases,
		modules,
	};
}

/**
 * Compute the narrative freshness summary since docs/timeline-narrative.json's lastSha.
 */
export function buildTimelineSummary(root = DEFAULT_ROOT) {
	const narrative = readNarrative(root);
	const lastSha = typeof narrative.lastSha === "string" ? narrative.lastSha.trim() : "";
	const headSha = gitRun(root, ["rev-parse", "--short", "HEAD"]).trim();

	let range = "HEAD";
	if (lastSha) {
		try {
			gitRun(root, ["cat-file", "-e", `${lastSha}^{commit}`]);
			range = `${lastSha}..HEAD`;
		} catch {
			// Unknown lastSha (e.g. shallow clone); count all reachable first-parent commits.
		}
	}

	const raw = gitRun(root, ["log", "--first-parent", "--format=%s", range]).trim();
	const subjects = raw ? raw.split("\n").filter(Boolean) : [];
	const commitsSince = subjects.length;
	const feats = subjects.filter((s) => FEAT_SUBJECT_RE.test(s));

	return {
		lastSha,
		headSha,
		commitsSince,
		shouldRefresh: commitsSince >= REFRESH_COMMIT_THRESHOLD,
		feats,
	};
}

function runCli() {
	const args = process.argv.slice(2);
	if (args.includes("--summary")) {
		const summary = buildTimelineSummary(DEFAULT_ROOT);
		process.stdout.write(`${JSON.stringify(summary, null, "\t")}\n`);
		return;
	}

	const timeline = buildTimeline(DEFAULT_ROOT);
	if (!timeline) {
		console.error("Could not build timeline: no commits found.");
		process.exit(1);
	}
	const json = `${JSON.stringify(timeline, null, "\t")}\n`;
	const outIdx = args.indexOf("--out");
	if (outIdx >= 0) {
		const outPath = args[outIdx + 1];
		if (!outPath) {
			console.error("Missing file path after --out");
			process.exit(1);
		}
		const target = path.resolve(process.cwd(), outPath);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, json, "utf8");
		return;
	}
	process.stdout.write(json);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	runCli();
}
