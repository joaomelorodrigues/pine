// Visual changelog builder for GitHub Releases and CHANGELOG.md.
//
// Reads merged PR numbers from git commit subjects, fetches each PR's `pr-reel` demo reels from
// its body (ignoring arbitrary static screenshots so the release gallery stays uniform), and
// formats a mobile-safe inline thumbnail strip (no <table>, so GitHub wraps images cleanly at
// narrow widths). Shared by scripts/release.mjs (for GitHub Release notes) and runnable directly
// via "npm run changelog" to preview or update CHANGELOG.md.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const IGNORE_URL = /(?:^|\/)(?:img\.shields\.io|shields\.io|codecov\.io|coveralls\.io|badge\.svg|avatars\.githubusercontent\.com|gravatar\.com)/i;
const VIDEO_EXT = /\.(?:mp4|mov|webm)(?:\?|$)/i;
const TESTFLIGHT_RE = /^https:\/\/testflight\.apple\.com\/join\/[A-Za-z0-9]+$/;
const PR_REEL_OPEN = /<!--\s*pr-reel\s*-->/i;
const PR_REEL_CLOSE = /<!--\s*\/pr-reel\s*-->/i;

// Human-facing gallery index linked from release notes only (never parsed by Pine's What's new).
// What's new (src/releases.ts) reads `### Visual highlights` thumbnails produced from `<!-- pr-reel -->`
// in PR bodies and resolves `.mp4` streams from each PR's individual media Gist — never this gallery Gist.
export const REELS_GALLERY_URL = "https://gist.github.com/abernier/eb6861675c84d555e8e55c18b2bd77dc";

function escapeAttr(value) {
	return String(value)
		.replace(/&/g, "&amp;")
		.replace(/"/g, "&quot;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

function classifyTitle(title) {
	const match = /^([a-z]+)(?:\([^)]+\))?!?:/i.exec(title.trim());
	return match ? match[1].toLowerCase() : "change";
}

function cleanTitle(title) {
	return title
		.trim()
		.replace(/^[a-z]+(?:\([^)]+\))?!?:\s*/i, "")
		.replace(/\s*\(#\d+\)\s*$/, "")
		.replace(/^./, (ch) => ch.toUpperCase());
}

/**
 * @typedef {{ url: string; videoUrl: string; alt: string; kind: "image"; role: "reel"; prNumber: number; prUrl: string; prTitle: string }} MediaItem
 * @typedef {{ number: number; title: string; url: string; author?: string; mergedAt?: string; media?: MediaItem[] }} PrEntry
 * @typedef {{ poster: string; video: string }} ReelSpec
 */

/**
 * Extracts unique PR numbers from git commit subjects (newest first), matching GitHub squash
 * merges (`feat: ... (#292)`) and standard merge commits (`Merge pull request #292 from ...`).
 * @param {string} subjects
 * @returns {number[]}
 */
export function prNumbersOf(subjects) {
	const seen = new Set();
	const out = [];
	for (const line of subjects.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const match = /\(#(\d+)\)\s*$/.exec(trimmed) ?? /^Merge pull request #(\d+)\b/i.exec(trimmed);
		if (!match) continue;
		const num = Number(match[1]);
		if (num > 0 && !seen.has(num)) {
			seen.add(num);
			out.push(num);
		}
	}
	return out;
}

/**
 * Extracts uniform `pr-reel` embeds from a PR body — only linked thumbnail->video embeds marked
 * with `<!-- pr-reel -->` (inline, on the immediately preceding line, or wrapped in
 * `<!-- pr-reel --> ... <!-- /pr-reel -->`). Plain screenshots without the marker are ignored so
 * release galleries stay visually uniform. Respects `<!-- changelog-ignore -->`,
 * `<!-- changelog-ignore-pr -->`, and `<!-- pr-reel-retired ... -->`.
 * @param {string | null | undefined} body
 * @param {{ number: number; title: string; url: string }} pr
 * @returns {MediaItem[]}
 */
export function extractMedia(body, pr) {
	const text = body ?? "";
	if (/<!--\s*(?:changelog-ignore-pr\s*|pr-reel-retired(?:\b[^>]*)?)-->/i.test(text)) return [];

	const seen = new Set();
	const items = [];
	const push = (rawThumb, rawAlt, rawVideo) => {
		const url = rawThumb.trim();
		const videoUrl = rawVideo.trim();
		if (!/^https:\/\//i.test(url) || !/^https:\/\//i.test(videoUrl)) return;
		if (VIDEO_EXT.test(url) || !VIDEO_EXT.test(videoUrl)) return;
		if (seen.has(url) || IGNORE_URL.test(url)) return;
		seen.add(url);
		items.push({
			url,
			videoUrl,
			alt: (rawAlt ?? "").trim() || pr.title,
			kind: "image",
			role: "reel",
			prNumber: pr.number,
			prUrl: pr.url,
			prTitle: pr.title,
		});
	};

	const lines = text.split("\n");
	let inBlock = false;
	let armed = false;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		const hasOpen = PR_REEL_OPEN.test(line);
		const hasClose = PR_REEL_CLOSE.test(line);
		if (/<!--\s*changelog-ignore\s*-->/i.test(line)) {
			if (hasClose) inBlock = false;
			armed = false;
			continue;
		}
		const active = hasOpen || inBlock || armed;

		if (active) {
			// Markdown linked thumbnail: [![alt](thumb "title")](video "title")
			for (const match of line.matchAll(/\[!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
				push(match[2], match[1], match[3]);
			}
			// HTML linked thumbnail: <a href="video"><img src="thumb" alt="alt" /></a>
			for (const match of line.matchAll(/<a\b[^>]*\bhref=(?:"([^"]+)"|'([^']+)')[^>]*>\s*<img\b((?:[^>"']|"[^"]*"|'[^']*')*)>\s*<\/a>/gi)) {
				const video = match[1] ?? match[2];
				const attrs = match[3] ?? "";
				const srcMatch = /\bsrc=(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
				const altMatch = /\balt=(?:"([^"]*)"|'([^']*)')/i.exec(attrs);
				const src = srcMatch?.[1] ?? srcMatch?.[2];
				const alt = altMatch?.[1] ?? altMatch?.[2] ?? "";
				if (src && video) push(src, alt, video);
			}
		}

		if (hasClose) {
			inBlock = false;
			armed = false;
		} else if (hasOpen && !inBlock) {
			// An inline marker applies only to this line. A standalone marker opens a block
			// only if its closing marker comes before the next opening marker.
			armed = !line.replace(PR_REEL_OPEN, "").trim();
			if (armed) {
				for (let j = i + 1; j < lines.length; j++) {
					if (PR_REEL_OPEN.test(lines[j])) break;
					if (PR_REEL_CLOSE.test(lines[j])) {
						inBlock = true;
						break;
					}
				}
			}
		} else if (line.trim()) {
			armed = false;
		}
	}

	return items;
}

/**
 * Selects gallery thumbnails across PRs with `pr-reel` demos. Picks round-robin across PRs (one
 * per PR first, then a second up to `maxTotal`) so every reel PR is represented before any PR
 * takes a second slot, then keeps each PR's thumbnails adjacent.
 * @param {PrEntry[]} prs
 * @param {{ maxPerPr?: number; maxTotal?: number }} [opts]
 * @returns {MediaItem[]}
 */
export function pickGalleryMedia(prs, { maxPerPr = 2, maxTotal = 12 } = {}) {
	if (maxPerPr <= 0 || maxTotal <= 0) return [];
	const buckets = [];
	for (const pr of prs) {
		const media = (pr.media ?? []).filter((m) => m.kind === "image");
		if (media.length === 0) continue;
		buckets.push({
			candidates: media.slice(0, maxPerPr),
			picked: /** @type {MediaItem[]} */ ([]),
		});
	}
	let total = 0;
	for (let round = 0; round < maxPerPr && total < maxTotal; round++) {
		for (const bucket of buckets) {
			if (total >= maxTotal) break;
			if (round < bucket.candidates.length) {
				bucket.picked.push(bucket.candidates[round]);
				total++;
			}
		}
	}
	return buckets.flatMap((b) => b.picked);
}

/**
 * Formats a mobile-safe inline image gallery using wrapped `<a href><img width="210" /></a>`
 * inside a `<p>` (no `<table>`, which forces horizontal scrolling or crushed columns on mobile).
 * @param {PrEntry[]} prs
 * @param {{ width?: number; maxPerPr?: number; maxTotal?: number }} [opts]
 * @returns {string}
 */
export function formatGallery(prs, { width = 210, maxPerPr = 2, maxTotal = 12 } = {}) {
	const items = pickGalleryMedia(prs, { maxPerPr, maxTotal });
	if (items.length === 0) return "";
	const tags = items.map((item) => {
		const title = escapeAttr(`#${item.prNumber} ${item.alt}`);
		const alt = escapeAttr(`${item.alt} (#${item.prNumber})`);
		const href = escapeAttr(item.prUrl);
		const src = escapeAttr(item.url);
		return `  <a href="${href}" title="${title}"><img src="${src}" width="${width}" alt="${alt}" /></a>`;
	});
	return `<p>\n${tags.join("\n")}\n</p>`;
}

/**
 * Formats the release-reel hero block when both poster and video URLs are supplied.
 * @param {ReelSpec | undefined} reel
 * @param {string | undefined} [version]
 * @returns {string}
 */
export function formatReel(reel, version) {
	if (!reel?.poster || !reel?.video) return "";
	if (!/^https:\/\//i.test(reel.poster) || !/^https:\/\//i.test(reel.video)) return "";
	const label = version ? `${version} release reel` : "Release reel";
	return `[![${label}](${reel.poster})](${reel.video})`;
}

/**
 * Builds the `--notes` prefix passed to `gh release create ... --generate-notes` in release.mjs.
 * Returns an empty string when there is no TestFlight link, no reel, and no PR media.
 * @param {{ version?: string; testflightLink?: string; reel?: ReelSpec; prs?: PrEntry[]; galleryUrl?: string }} [opts]
 * @returns {string}
 */
export function formatReleaseNotesPrefix({ version, testflightLink, reel, prs = [], galleryUrl = REELS_GALLERY_URL } = {}) {
	const blocks = [];
	const link = testflightLink?.trim();
	if (link && TESTFLIGHT_RE.test(link)) {
		blocks.push(`On iPhone and iPad, install Pine with TestFlight: ${link}`);
	}
	const reelMd = formatReel(reel, version);
	if (reelMd) blocks.push(reelMd);
	const gallery = formatGallery(prs);
	if (gallery) {
		const moreLink = galleryUrl && /^https:\/\//i.test(galleryUrl) ? `\n\nBrowse [all PR reels](${galleryUrl}).` : "";
		blocks.push(`### Visual highlights\n\n${gallery}${moreLink}`);
	}
	return blocks.length > 0 ? `${blocks.join("\n\n")}\n` : "";
}

/**
 * Formats a full `CHANGELOG.md` release entry combining optional reel, inline gallery, visual PR
 * list, and non-visual commits (folded into `<details>` beyond `visibleLimit`).
 * @param {{ version: string; date?: string; reel?: ReelSpec; prs?: PrEntry[]; commits?: string[]; visibleLimit?: number }} opts
 * @returns {string}
 */
export function formatChangelogEntry({ version, date, reel, prs = [], commits = [], visibleLimit = 8 }) {
	const heading = date ? `## ${version} — ${date}` : `## ${version}`;
	const lines = [heading, ""];

	const reelMd = formatReel(reel, version);
	if (reelMd) lines.push(reelMd, "");

	const visualPrs = prs.filter((p) => (p.media ?? []).length > 0);
	const gallery = formatGallery(visualPrs);
	if (gallery) lines.push(gallery, "");

	if (visualPrs.length > 0) {
		lines.push("### Visual highlights", "");
		for (const pr of visualPrs) {
			const n = pr.media.length;
			lines.push(`- **${cleanTitle(pr.title)}** ([#${pr.number}](${pr.url})) — ${n} reel${n > 1 ? "s" : ""}`);
		}
		lines.push("");
	}

	const visualNumbers = new Set(visualPrs.map((p) => p.number));
	const textItems = [];
	const seenPrs = new Set(visualNumbers);
	for (const pr of prs) {
		if (seenPrs.has(pr.number)) continue;
		seenPrs.add(pr.number);
		textItems.push(`- \`${classifyTitle(pr.title)}\` ${cleanTitle(pr.title)} ([#${pr.number}](${pr.url}))`);
	}
	for (const subject of commits) {
		const trimmed = subject.trim();
		if (!trimmed) continue;
		const prNum = prNumbersOf(trimmed)[0];
		if (prNum && seenPrs.has(prNum)) continue;
		textItems.push(`- \`${classifyTitle(trimmed)}\` ${cleanTitle(trimmed)}`);
	}

	if (textItems.length > 0) {
		lines.push("### Also in this release", "");
		const head = textItems.slice(0, visibleLimit);
		const tail = textItems.slice(visibleLimit);
		lines.push(...head);
		if (tail.length > 0) {
			lines.push("", `<details><summary>${tail.length} more change${tail.length === 1 ? "" : "s"}</summary>`, "", ...tail, "", "</details>");
		}
		lines.push("");
	}

	return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * Inserts or replaces a `## <version>` section at the top of `CHANGELOG.md` without disturbing
 * older releases.
 * @param {string | null | undefined} existing
 * @param {string} version
 * @param {string} section
 * @returns {string}
 */
export function upsertChangelog(existing, version, section) {
	const header = "# Changelog\n\n";
	const cleanSection = section.trim();
	const content = (existing ?? "").trim();
	if (!content) return `${header}${cleanSection}\n`;

	const escaped = version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	// Split on top-level `## ` headings so replacement stops cleanly at the next release.
	const body = content.replace(/^#\s+Changelog\s*\n+/i, "");
	const parts = body.split(/(?=^## )/m).map((p) => p.trim()).filter(Boolean);
	const matchRe = new RegExp(`^## ${escaped}(?:\\s|$)`);
	const idx = parts.findIndex((p) => matchRe.test(p));
	if (idx >= 0) parts[idx] = cleanSection;
	else parts.unshift(cleanSection);
	return `${header}${parts.join("\n\n")}\n`;
}

/**
 * Fetches PR metadata and extracted media for a list of PR numbers using `gh api`.
 * Retries transient API failures up to `attempts` times and never throws so release publishing
 * cannot be blocked.
 * @param {string | undefined} repo
 * @param {number[]} prNumbers
 * @param {{ cwd?: string; maxPrs?: number; attempts?: number; fetchOne?: (num: number) => string }} [opts]
 * @returns {PrEntry[]}
 */
export function fetchPrsMedia(repo, prNumbers, { cwd = process.cwd(), maxPrs = 60, attempts = 3, fetchOne } = {}) {
	if (!repo || prNumbers.length === 0) return [];
	const readPr =
		fetchOne ??
		((num) =>
			execFileSync("gh", ["api", `repos/${repo}/pulls/${num}`], {
				cwd,
				encoding: "utf8",
				stdio: ["ignore", "pipe", "pipe"],
				timeout: 30_000,
			}));
	const maxTries = Math.max(1, attempts);
	const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
	const out = [];
	for (const num of prNumbers.slice(0, maxPrs)) {
		for (let i = 0; i < maxTries; i++) {
			try {
				const raw = readPr(num);
				const data = JSON.parse(raw);
				const pr = {
					number: Number(data.number ?? num),
					title: String(data.title ?? ""),
					url: String(data.html_url ?? `https://github.com/${repo}/pull/${num}`),
					author: String(data.user?.login ?? ""),
					mergedAt: String(data.merged_at ?? ""),
				};
				out.push({ ...pr, media: extractMedia(data.body ?? "", pr) });
				break;
			} catch (e) {
				if (!fetchOne && e.code === "ENOENT") return out;
				// Retry transient network resets with a brief backoff; skip unreachable/non-PR numbers without failing the release.
				if (!fetchOne && i + 1 < maxTries) sleep(400 * (i + 1));
			}
		}
	}
	return out;
}

/**
 * Infers `owner/repo` from GITHUB_REPOSITORY, git origin, or package.json.
 * @param {string} root
 * @returns {string | undefined}
 */
export function repoSlugOf(root) {
	if (process.env.GITHUB_REPOSITORY) return process.env.GITHUB_REPOSITORY;
	const parse = (url) => {
		const m = /github\.com[:/]([^/]+\/[^/.]+?)(?:\.git)?$/i.exec(url ?? "");
		return m?.[1];
	};
	try {
		const remote = execFileSync("git", ["remote", "get-url", "origin"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
		const slug = parse(remote);
		if (slug) return slug;
	} catch {}
	try {
		const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
		const url = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
		return parse(url);
	} catch {
		return undefined;
	}
}

function runCli() {
	const root = path.resolve(import.meta.dirname, "..");
	const args = process.argv.slice(2);
	const flag = (name, fallback = "") => {
		const idx = args.indexOf(`--${name}`);
		return idx >= 0 && args[idx + 1] && !args[idx + 1].startsWith("--") ? args[idx + 1] : fallback;
	};
	const has = (name) => args.includes(`--${name}`);

	if (has("help") || has("h")) {
		console.log(
			[
				"Usage: node scripts/changelog.mjs [options]",
				"",
				"Options:",
				"  --since <ref>        Start tag/ref (default: latest stable vX.Y.Z tag)",
				"  --to <ref>           End ref (default: HEAD)",
				"  --version <label>    Section heading version (default: Unreleased)",
				"  --repo <owner/name>  GitHub repo (default: origin remote)",
				"  --reel-poster <url>  Optional release reel poster/webp URL",
				"  --reel-video <url>   Optional release reel MP4 URL",
				"  --write              Upsert into CHANGELOG.md instead of printing to stdout",
				"  --json <path>        Also write structured JSON data to <path>",
			].join("\n"),
		);
		return;
	}

	// Never replace a changelog section with an empty one because a ref was misspelled.
	const git = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();

	const to = flag("to", "HEAD");
	let since = flag("since");
	if (!since) {
		const stableTags = git(["tag", "--list", "v*", "--sort=-v:refname"])
			.split("\n")
			.filter((t) => /^v\d+\.\d+\.\d+$/.test(t));
		since = stableTags[0] ?? "";
	}

	const range = since ? `${since}..${to}` : to;
	const subjects = git(["log", "--first-parent", "--format=%s", range, "--"]);
	const commits = subjects.split("\n").filter(Boolean);
	const prNumbers = prNumbersOf(subjects);
	const repo = flag("repo") || repoSlugOf(root) || "pmndre/pine";
	const prs = fetchPrsMedia(repo, prNumbers, { cwd: root });

	const version = flag("version", "Unreleased");
	const date = new Date().toISOString().slice(0, 10);
	const reelPoster = flag("reel-poster");
	const reelVideo = flag("reel-video");
	const reel = reelPoster && reelVideo ? { poster: reelPoster, video: reelVideo } : undefined;

	const entry = formatChangelogEntry({ version, date, reel, prs, commits });

	const jsonPath = flag("json");
	if (jsonPath) {
		const target = path.resolve(root, jsonPath);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, `${JSON.stringify({ version, date, repo, since, to, reel: reel ?? null, prs, commits }, null, 2)}\n`, "utf8");
	}

	if (has("write")) {
		const file = path.join(root, "CHANGELOG.md");
		const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
		fs.writeFileSync(file, upsertChangelog(existing, version, entry), "utf8");
		console.log(`Updated CHANGELOG.md (${version}: ${prs.filter((p) => p.media.length > 0).length} reel PRs, ${commits.length} commits).`);
	} else {
		process.stdout.write(entry);
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	runCli();
}
