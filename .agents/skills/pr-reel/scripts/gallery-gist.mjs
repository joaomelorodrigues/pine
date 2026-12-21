#!/usr/bin/env node
/**
 * Scalable manager for the Pine PR Reels Gallery Gist.
 *
 * Architecture:
 * - The main index Gist (`eb6861675c84d555e8e55c18b2bd77dc`) holds at most 3 files:
 *   1. `00-README.md` — `01-next.md` + the latest N shipped releases (default: 10)
 *      in a visible table, with all older releases collapsed inside
 *      `<details><summary>Older releases (K)</summary>`.
 *   2. `01-next.md` — Unreleased PR reels on `origin/next` (+ rolling compilation preview).
 *   3. `02-<latestTag>.md` — Inline mirror of the single latest shipped release so
 *      visitors see live reels immediately even when `01-next.md` is empty. Replaced
 *      atomically on the next release cut (never more than 3 files on the page).
 * - Every shipped release (including the latest) lives in its own permanent public Gist
 *   (`<tag>.md`, description `Pine PR Reels — <tag>`), so links never break and older
 *   releases are never renumbered (`02-` -> `03-`).
 *
 * Usage:
 *   node gallery-gist.mjs set-next-count --count <N> [--gallery-gist <id>] [--recent 10] [--dry-run]
 *   node gallery-gist.mjs publish-release --tag <vX.Y.Z> --file <release.md> --reels <N> --date <YYYY-MM-DD> \
 *     [--direction <dir>] [--social <md>] [--next-file <next.md>] [--next-count <N>] \
 *     [--release-gist <id>] [--gallery-gist <id>] [--state <release-social-state.json>] [--recent 10] [--dry-run]
 *   node gallery-gist.mjs update-release --tag <vX.Y.Z> [--social <md>] [--direction <dir>] [--reels <N>] [--date <YYYY-MM-DD>] \
 *     [--file <release.md>] [--gallery-gist <id>] [--state <release-social-state.json>] [--recent 10] [--dry-run]
 *   node gallery-gist.mjs sync-latest [--gallery-gist <id>] [--state <release-social-state.json>] [--recent 10] [--dry-run]
 *   node gallery-gist.mjs migrate-inline [--gallery-gist <id>] [--state <release-social-state.json>] [--recent 10] [--delay-ms 1200] [--dry-run]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

export const DEFAULT_GALLERY_GIST_ID = "eb6861675c84d555e8e55c18b2bd77dc";
export const DEFAULT_GALLERY_OWNER = "abernier";
export const DEFAULT_RECENT_LIMIT = 10;
export const DEFAULT_REPO = "pmndre/pine";
export const DEFAULT_YOUTUBE_LINE = "YouTube: [Pine (@pine_pmndre)](https://www.youtube.com/@pine_pmndre)";

/**
 * Parses a semver tag like `v0.99.0` or `v1.2.3-rc.1`.
 * @param {string} tag
 */
export function parseSemver(tag) {
	const m = String(tag || "")
		.trim()
		.match(/^v?(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/);
	if (!m) return null;
	return {
		major: Number(m[1]),
		minor: Number(m[2]),
		patch: Number(m[3]),
		prerelease: m[4] ?? null,
	};
}

/**
 * Descending semver comparator (`v1.0.0` > `v0.100.0` > `v0.99.0` > `v0.86.0`).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareSemverDesc(a, b) {
	const pa = parseSemver(a);
	const pb = parseSemver(b);
	if (pa && pb) {
		if (pa.major !== pb.major) return pb.major - pa.major;
		if (pa.minor !== pb.minor) return pb.minor - pa.minor;
		if (pa.patch !== pb.patch) return pb.patch - pa.patch;
		if (pa.prerelease === pb.prerelease) return 0;
		if (pa.prerelease === null) return -1;
		if (pb.prerelease === null) return 1;
		return pb.prerelease.localeCompare(pa.prerelease);
	}
	return String(b).localeCompare(String(a));
}

/**
 * Extracts a release tag from an inline gallery filename like `02-v0.99.0.md` or `v0.99.0.md`.
 * @param {string} fileName
 * @returns {string | null}
 */
export function extractTagFromFilename(fileName) {
	const m = String(fileName || "").match(/^(?:\d+-)?(v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.md$/);
	return m ? m[1] : null;
}

/**
 * Counts PR headings (`## [PR #N](...)`) inside a gallery Markdown file.
 * @param {string} markdown
 * @returns {number}
 */
export function countPrEntries(markdown) {
	const matches = String(markdown || "").match(/^##\s+\[PR\s+#\d+\]/gm);
	return matches ? matches.length : 0;
}

/**
 * Converts a Gist filename like `02-v0.99.0.md` into GitHub Gist's `#file-...` anchor.
 * @param {string} fileName
 * @returns {string}
 */
export function gistFileAnchor(fileName) {
	return `#file-${String(fileName || "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")}`;
}

/**
 * Strips the `[← All releases](...)` backlink when mirroring a release inline inside the main index Gist.
 * @param {string} markdown
 * @returns {string}
 */
export function stripReleaseBacklink(markdown) {
	return String(markdown || "")
		.replace(/\r\n/g, "\n")
		.replace(/\n*\[←\s*(?:All releases|Gallery index)\]\([^)]+\)\n*/g, "\n\n")
		.replace(/^\n+/, "");
}

/**
 * Ensures a dedicated per-release Gist Markdown starts with a single backlink
 * `[← All releases](<galleryUrl>)` immediately below the H1. Idempotent.
 * @param {string} markdown
 * @param {string} galleryUrl
 * @returns {string}
 */
export function ensureReleaseBacklink(markdown, galleryUrl) {
	const text = String(markdown || "").replace(/\r\n/g, "\n");
	const backlinkLine = `[← All releases](${galleryUrl})`;
	if (text.includes(backlinkLine) || /\[←\s*(?:All releases|Gallery index)\]\([^)]+\)/.test(text)) {
		return text.replace(/\[←\s*(?:All releases|Gallery index)\]\([^)]+\)/, backlinkLine);
	}
	const lines = text.split("\n");
	const h1Idx = lines.findIndex((line) => /^#\s+/.test(line));
	if (h1Idx === -1) {
		return `${backlinkLine}\n\n${text.trimStart()}`;
	}
	const before = lines.slice(0, h1Idx + 1);
	let restStart = h1Idx + 1;
	while (restStart < lines.length && lines[restStart].trim() === "") {
		restStart++;
	}
	const after = lines.slice(restStart);
	return [...before, "", backlinkLine, "", ...after].join("\n");
}

function splitTableRow(line) {
	const trimmed = line.trim();
	if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return null;
	const cells = trimmed
		.slice(1, -1)
		.split("|")
		.map((cell) => cell.trim());
	return cells;
}

function parseLinkCell(cell) {
	const m = String(cell || "").match(/^\[([^\]]+)\]\(([^)]+)\)$/);
	return m ? { label: m[1].trim(), url: m[2].trim() } : null;
}

function stripBackticks(value) {
	const trimmed = String(value || "").trim();
	if (trimmed === "—" || trimmed === "-" || trimmed === "") return null;
	return trimmed.replace(/^`(.+)`$/, "$1").trim() || null;
}

/**
 * Parses an existing `00-README.md` (either legacy `| File | ... |` or scalable
 * `| Gallery | ... |` with `<details><summary>Older releases (...)`) into structured rows.
 * @param {string} readmeContent
 * @returns {{ nextCount: number; releases: Array<{ tag: string; galleryUrl: string | null; fileName: string; direction: string | null; reels: number; date: string; social: string | null }> }}
 */
export function parseReadmeReleases(readmeContent) {
	const lines = String(readmeContent || "")
		.replace(/\r\n/g, "\n")
		.split("\n");
	let nextCount = 0;
	const byTag = new Map();

	for (const line of lines) {
		const cells = splitTableRow(line);
		if (!cells || cells.length < 6) continue;
		const [firstCell, releaseCell, directionCell, reelsCell, dateCell, socialCell] = cells;
		if (/^(?:File|Gallery)$/i.test(firstCell) || /^-+$/.test(firstCell.replace(/:/g, ""))) {
			continue;
		}

		if (firstCell.includes("01-next.md") || /`next`/i.test(releaseCell)) {
			const parsedCount = Number(reelsCell);
			if (Number.isFinite(parsedCount) && parsedCount >= 0) {
				nextCount = parsedCount;
			}
			continue;
		}

		const galleryLink = parseLinkCell(firstCell);
		const releaseLink = parseLinkCell(releaseCell);
		const tag = releaseLink?.label || extractTagFromFilename(galleryLink?.label || firstCell);
		if (!tag || !/^v\d+\.\d+\.\d+/.test(tag)) continue;

		const galleryUrl = galleryLink?.url && /^https?:\/\//i.test(galleryLink.url) ? galleryLink.url : null;
		const reels = Number.parseInt(reelsCell, 10);
		const date = dateCell === "—" || dateCell === "-" ? "" : dateCell;
		const social = socialCell === "—" || socialCell === "-" ? null : socialCell;

		byTag.set(tag, {
			tag,
			galleryUrl,
			fileName: `${tag}.md`,
			direction: stripBackticks(directionCell),
			reels: Number.isFinite(reels) ? reels : 0,
			date,
			social,
		});
	}

	const releases = [...byTag.values()].sort((a, b) => compareSemverDesc(a.tag, b.tag));
	return { nextCount, releases };
}

/**
 * Upserts a release row into a list and sorts descending by semver.
 * Undefined fields on `patch` preserve existing values.
 * @param {Array<Record<string, any>>} releases
 * @param {Record<string, any>} patch
 */
export function upsertReleaseEntry(releases, patch) {
	const map = new Map(releases.map((r) => [r.tag, { ...r }]));
	const existing = map.get(patch.tag) || {
		tag: patch.tag,
		galleryUrl: null,
		fileName: `${patch.tag}.md`,
		direction: null,
		reels: 0,
		date: "",
		social: null,
	};
	const merged = {
		tag: patch.tag,
		galleryUrl: patch.galleryUrl !== undefined ? patch.galleryUrl : existing.galleryUrl,
		fileName: `${patch.tag}.md`,
		direction: patch.direction !== undefined ? patch.direction : existing.direction,
		reels: patch.reels !== undefined ? Number(patch.reels) : existing.reels,
		date: patch.date !== undefined ? patch.date : existing.date,
		social: patch.social !== undefined ? patch.social : existing.social,
	};
	map.set(merged.tag, merged);
	return [...map.values()].sort((a, b) => compareSemverDesc(a.tag, b.tag));
}

function formatReleaseRow(entry, repo) {
	const galleryCell = entry.galleryUrl
		? `[${entry.tag}.md](${entry.galleryUrl})`
		: `\`${entry.tag}.md\``;
	const releaseCell = `[${entry.tag}](https://github.com/${repo}/releases/tag/${entry.tag})`;
	const directionCell = entry.direction ? `\`${entry.direction}\`` : "—";
	const reelsCell = String(entry.reels ?? 0);
	const dateCell = entry.date || "—";
	const socialCell = entry.social || "—";
	return `| ${galleryCell} | ${releaseCell} | ${directionCell} | ${reelsCell} | ${dateCell} | ${socialCell} |`;
}

/**
 * Formats the canonical `00-README.md` with `01-next.md` + latest `recentLimit`
 * shipped releases visible, and all older releases collapsed inside `<details>`.
 * @param {{
 *   nextCount: number;
 *   releases: Array<{ tag: string; galleryUrl: string | null; direction?: string | null; reels: number; date?: string; social?: string | null }>;
 *   recentLimit?: number;
 *   repo?: string;
 *   youtubeLine?: string;
 * }} opts
 * @returns {string}
 */
export function formatGalleryReadme({
	nextCount = 0,
	releases = [],
	recentLimit = DEFAULT_RECENT_LIMIT,
	repo = DEFAULT_REPO,
	youtubeLine = DEFAULT_YOUTUBE_LINE,
}) {
	const limit = Math.max(1, Number(recentLimit) || DEFAULT_RECENT_LIMIT);
	const sorted = [...releases].sort((a, b) => compareSemverDesc(a.tag, b.tag));
	const recent = sorted.slice(0, limit);
	const older = sorted.slice(limit);

	const headerRows = [
		"| Gallery | Release | Direction | Reels | Date | Social |",
		"| --- | --- | --- | ---: | --- | --- |",
	];

	const nextRow = `| [01-next.md](#file-01-next-md) | \`next\` (unreleased) | — | ${Number(nextCount) || 0} | — | — |`;
	const recentRows = recent.map((entry) => formatReleaseRow(entry, repo));
	const latestFile = sorted.length > 0 ? `02-${sorted[0].tag}.md` : null;
	const introLine = latestFile
		? `All \`${repo}\` PR demo reels: unreleased PRs live in [\`01-next.md\`](#file-01-next-md), the latest release is mirrored below in [\`${latestFile}\`](${gistFileAnchor(latestFile)}), and every shipped release has its own permanent Gist. Click any preview to watch the latest HD MP4.`
		: `All \`${repo}\` PR demo reels: unreleased PRs live in [\`01-next.md\`](#file-01-next-md) below, and every shipped release has its own permanent Gist. Click any preview to watch the latest HD MP4.`;

	const parts = [
		"# Pine PR Reels Gallery",
		"",
		youtubeLine,
		"",
		introLine,
		"",
		"## Releases",
		"",
		...headerRows,
		nextRow,
		...recentRows,
	];

	if (older.length > 0) {
		parts.push(
			"",
			`<details><summary>Older releases (${older.length})</summary>`,
			"",
			...headerRows,
			...older.map((entry) => formatReleaseRow(entry, repo)),
			"",
			"</details>",
		);
	}

	return `${parts.join("\n")}\n`;
}

// ---------------------------------------------------------------------------
// GitHub Gist API helpers (uses `gh api` with JSON via stdin)
// ---------------------------------------------------------------------------

function ghApiJson(endpoint, { method = "GET", body = null } = {}) {
	const args = ["api", endpoint];
	if (method !== "GET") {
		args.push("-X", method);
	}
	const opts = {
		encoding: "utf8",
		maxBuffer: 30 * 1024 * 1024,
	};
	if (body !== null) {
		args.push("--input", "-");
		opts.input = JSON.stringify(body);
	}
	const stdout = execFileSync("gh", args, opts);
	return JSON.parse(stdout);
}

function fetchGist(gistId) {
	return ghApiJson(`/gists/${gistId}`);
}

function createPublicGist({ description, fileName, content }) {
	return ghApiJson("/gists", {
		method: "POST",
		body: {
			description,
			public: true,
			files: {
				[fileName]: { content },
			},
		},
	});
}

function patchGist(gistId, payload) {
	return ghApiJson(`/gists/${gistId}`, {
		method: "PATCH",
		body: payload,
	});
}

function sleepSync(ms) {
	if (!ms || ms <= 0) return;
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function readJsonIfExists(filePath) {
	if (!filePath || !fs.existsSync(filePath)) return null;
	return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJsonAtomic(filePath, data) {
	const tmp = `${filePath}.tmp.${process.pid}`;
	fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
	fs.renameSync(tmp, filePath);
}

function persistReleaseGistInState(statePath, tag, gistId, gistUrl) {
	if (!statePath) return;
	const state = readJsonIfExists(statePath) || { version: 1, releases: {} };
	state.releases = state.releases || {};
	state.releases[tag] = state.releases[tag] || {};
	state.releases[tag].galleryGistId = gistId;
	state.releases[tag].galleryGistUrl = gistUrl;
	writeJsonAtomic(statePath, state);
}

// ---------------------------------------------------------------------------
// CLI argument parsing & commands
// ---------------------------------------------------------------------------

function argValue(args, flag) {
	const idx = args.indexOf(flag);
	if (idx === -1 || idx + 1 >= args.length) return null;
	return args[idx + 1];
}

function hasFlag(args, flag) {
	return args.includes(flag);
}

function staleInlineReleaseDeletions(indexGist, keepInlineFile) {
	const deletions = {};
	for (const name of Object.keys(indexGist.files || {})) {
		if (name === "00-README.md" || name === "01-next.md" || name === keepInlineFile) continue;
		if (extractTagFromFilename(name) !== null) {
			deletions[name] = null;
		}
	}
	return deletions;
}

function galleryUrlOf(gistId, owner = DEFAULT_GALLERY_OWNER) {
	return `https://gist.github.com/${owner}/${gistId}`;
}

function runSetNextCount(args) {
	const galleryGistId = argValue(args, "--gallery-gist") || DEFAULT_GALLERY_GIST_ID;
	const recentLimit = Number(argValue(args, "--recent") || DEFAULT_RECENT_LIMIT);
	const dryRun = hasFlag(args, "--dry-run");
	const countArg = argValue(args, "--count");
	const nextFileArg = argValue(args, "--next-file");

	const gist = fetchGist(galleryGistId);
	const currentReadme = gist.files?.["00-README.md"]?.content || "";
	const parsed = parseReadmeReleases(currentReadme);

	let nextContent = null;
	let nextCount = parsed.nextCount;
	if (nextFileArg) {
		nextContent = fs.readFileSync(nextFileArg, "utf8");
		nextCount = countArg !== null ? Number(countArg) : countPrEntries(nextContent);
	} else if (countArg !== null) {
		nextCount = Number(countArg);
	} else {
		nextCount = countPrEntries(gist.files?.["01-next.md"]?.content || "");
	}

	const newReadme = formatGalleryReadme({
		nextCount,
		releases: parsed.releases,
		recentLimit,
	});

	if (!dryRun) {
		const files = {
			"00-README.md": { content: newReadme },
		};
		if (nextContent !== null) {
			files["01-next.md"] = { content: nextContent };
		}
		patchGist(galleryGistId, { files });
	}

	console.log(
		JSON.stringify(
			{
				ok: true,
				dryRun,
				galleryGistId,
				nextCount,
				totalReleases: parsed.releases.length,
				recentShown: Math.min(parsed.releases.length, recentLimit),
				archivedCollapsed: Math.max(0, parsed.releases.length - recentLimit),
			},
			null,
			2,
		),
	);
}

function runPublishOrUpdateRelease(args, mode) {
	const tag = argValue(args, "--tag");
	if (!tag) {
		throw new Error("--tag <vX.Y.Z> is required");
	}
	const galleryGistId = argValue(args, "--gallery-gist") || DEFAULT_GALLERY_GIST_ID;
	const statePath = argValue(args, "--state");
	const recentLimit = Number(argValue(args, "--recent") || DEFAULT_RECENT_LIMIT);
	const dryRun = hasFlag(args, "--dry-run");
	const fileArg = argValue(args, "--file");
	const nextFileArg = argValue(args, "--next-file");
	const nextCountArg = argValue(args, "--next-count");
	const directionArg = argValue(args, "--direction");
	const reelsArg = argValue(args, "--reels");
	const dateArg = argValue(args, "--date");
	const socialArg = argValue(args, "--social");
	let releaseGistId = argValue(args, "--release-gist");

	if (mode === "publish" && !fileArg) {
		throw new Error("--file <release.md> is required for publish-release");
	}

	const state = readJsonIfExists(statePath);
	if (!releaseGistId && state?.releases?.[tag]?.galleryGistId) {
		releaseGistId = state.releases[tag].galleryGistId;
	}

	const indexGist = fetchGist(galleryGistId);
	const owner = indexGist.owner?.login || DEFAULT_GALLERY_OWNER;
	const indexUrl = indexGist.html_url || galleryUrlOf(galleryGistId, owner);
	const currentReadme = indexGist.files?.["00-README.md"]?.content || "";
	const parsed = parseReadmeReleases(currentReadme);
	const existingRow = parsed.releases.find((r) => r.tag === tag);
	if (!releaseGistId && existingRow?.galleryUrl) {
		const m = existingRow.galleryUrl.match(/\/([0-9a-f]{20,})$/i);
		if (m) releaseGistId = m[1];
	}

	let releaseMarkdown = fileArg ? fs.readFileSync(fileArg, "utf8") : null;
	if (releaseMarkdown !== null) {
		releaseMarkdown = ensureReleaseBacklink(releaseMarkdown, indexUrl);
	}

	let releaseGistUrl = existingRow?.galleryUrl || (releaseGistId ? galleryUrlOf(releaseGistId, owner) : null);
	const fileName = `${tag}.md`;
	const description = `Pine PR Reels — ${tag}`;

	if (releaseMarkdown !== null) {
		if (!dryRun) {
			if (releaseGistId) {
				const updated = patchGist(releaseGistId, {
					description,
					files: { [fileName]: { content: releaseMarkdown } },
				});
				releaseGistId = updated.id;
				releaseGistUrl = updated.html_url;
			} else {
				const created = createPublicGist({ description, fileName, content: releaseMarkdown });
				releaseGistId = created.id;
				releaseGistUrl = created.html_url;
			}
			persistReleaseGistInState(statePath, tag, releaseGistId, releaseGistUrl);
		} else if (!releaseGistUrl) {
			releaseGistUrl = `https://gist.github.com/${owner}/<new-${tag}-gist>`;
		}
	}

	const reels =
		reelsArg !== null
			? Number(reelsArg)
			: releaseMarkdown !== null
				? countPrEntries(releaseMarkdown)
				: undefined;

	const patch = {
		tag,
		...(releaseGistUrl ? { galleryUrl: releaseGistUrl } : {}),
		...(directionArg !== null ? { direction: stripBackticks(directionArg) } : {}),
		...(reels !== undefined ? { reels } : {}),
		...(dateArg !== null ? { date: dateArg } : {}),
		...(socialArg !== null ? { social: socialArg === "—" || socialArg === "" ? null : socialArg } : {}),
	};

	const updatedReleases = upsertReleaseEntry(parsed.releases, patch);
	let nextContent = null;
	let nextCount = parsed.nextCount;
	if (nextFileArg) {
		nextContent = fs.readFileSync(nextFileArg, "utf8");
		nextCount = nextCountArg !== null ? Number(nextCountArg) : countPrEntries(nextContent);
	} else if (nextCountArg !== null) {
		nextCount = Number(nextCountArg);
	}

	const newReadme = formatGalleryReadme({
		nextCount,
		releases: updatedReleases,
		recentLimit,
	});

	const isLatest = updatedReleases[0]?.tag === tag;
	const inlineLatestFile = isLatest && releaseMarkdown !== null ? `02-${tag}.md` : null;

	if (!dryRun) {
		const files = { "00-README.md": { content: newReadme } };
		if (nextContent !== null) {
			files["01-next.md"] = { content: nextContent };
		}
		if (inlineLatestFile) {
			Object.assign(files, staleInlineReleaseDeletions(indexGist, inlineLatestFile));
			files[inlineLatestFile] = { content: stripReleaseBacklink(releaseMarkdown) };
		}
		patchGist(galleryGistId, { files });
	}

	console.log(
		JSON.stringify(
			{
				ok: true,
				dryRun,
				mode,
				tag,
				releaseGistId,
				releaseGistUrl,
				inlineLatestFile,
				nextCount,
				totalReleases: updatedReleases.length,
				recentShown: Math.min(updatedReleases.length, recentLimit),
				archivedCollapsed: Math.max(0, updatedReleases.length - recentLimit),
			},
			null,
			2,
		),
	);
}

function runSyncLatest(args) {
	const galleryGistId = argValue(args, "--gallery-gist") || DEFAULT_GALLERY_GIST_ID;
	const statePath = argValue(args, "--state");
	const recentLimit = Number(argValue(args, "--recent") || DEFAULT_RECENT_LIMIT);
	const dryRun = hasFlag(args, "--dry-run");

	const indexGist = fetchGist(galleryGistId);
	const currentReadme = indexGist.files?.["00-README.md"]?.content || "";
	const parsed = parseReadmeReleases(currentReadme);
	const latest = parsed.releases[0];
	if (!latest) {
		throw new Error("No shipped releases found in 00-README.md");
	}

	const state = readJsonIfExists(statePath);
	let releaseGistId = state?.releases?.[latest.tag]?.galleryGistId || null;
	if (!releaseGistId && latest.galleryUrl) {
		const m = latest.galleryUrl.match(/\/([0-9a-f]{20,})$/i);
		if (m) releaseGistId = m[1];
	}
	if (!releaseGistId) {
		throw new Error(`Could not resolve dedicated Gist ID for latest release ${latest.tag}`);
	}

	const releaseGist = fetchGist(releaseGistId);
	const releaseFile = releaseGist.files?.[`${latest.tag}.md`] || Object.values(releaseGist.files || {})[0];
	if (!releaseFile?.content) {
		throw new Error(`Dedicated Gist ${releaseGistId} for ${latest.tag} has no markdown content`);
	}

	const inlineLatestFile = `02-${latest.tag}.md`;
	const inlineContent = stripReleaseBacklink(releaseFile.content);
	const newReadme = formatGalleryReadme({
		nextCount: parsed.nextCount,
		releases: parsed.releases,
		recentLimit,
	});

	if (!dryRun) {
		patchGist(galleryGistId, {
			files: {
				...staleInlineReleaseDeletions(indexGist, inlineLatestFile),
				"00-README.md": { content: newReadme },
				[inlineLatestFile]: { content: inlineContent },
			},
		});
	}

	console.log(
		JSON.stringify(
			{
				ok: true,
				dryRun,
				galleryGistId,
				latestTag: latest.tag,
				releaseGistId,
				inlineLatestFile,
				inlineBytes: Buffer.byteLength(inlineContent, "utf8"),
			},
			null,
			2,
		),
	);
}

function runMigrateInline(args) {
	const galleryGistId = argValue(args, "--gallery-gist") || DEFAULT_GALLERY_GIST_ID;
	const statePath = argValue(args, "--state");
	const recentLimit = Number(argValue(args, "--recent") || DEFAULT_RECENT_LIMIT);
	const delayMs = Number(argValue(args, "--delay-ms") ?? 1200);
	const dryRun = hasFlag(args, "--dry-run");

	const indexGist = fetchGist(galleryGistId);
	const owner = indexGist.owner?.login || DEFAULT_GALLERY_OWNER;
	const indexUrl = indexGist.html_url || galleryUrlOf(galleryGistId, owner);
	const currentReadme = indexGist.files?.["00-README.md"]?.content || "";
	const parsed = parseReadmeReleases(currentReadme);
	const state = readJsonIfExists(statePath);

	const inlineFiles = Object.entries(indexGist.files || {})
		.filter(([name]) => name !== "00-README.md" && name !== "01-next.md")
		.map(([name, fileObj]) => ({
			fileName: name,
			tag: extractTagFromFilename(name),
			content: fileObj.content || "",
		}))
		.filter((item) => item.tag !== null)
		// Create oldest first so GitHub's Gist timeline matches chronological order.
		.sort((a, b) => compareSemverDesc(b.tag, a.tag));

	let releases = [...parsed.releases];
	const migrated = [];
	const deletions = {};

	for (let i = 0; i < inlineFiles.length; i++) {
		const item = inlineFiles[i];
		const existingState = state?.releases?.[item.tag];
		const existingRow = releases.find((r) => r.tag === item.tag);
		const targetFileName = `${item.tag}.md`;
		const content = ensureReleaseBacklink(item.content, indexUrl);
		const description = `Pine PR Reels — ${item.tag}`;

		let gistId = existingState?.galleryGistId || null;
		let gistUrl = existingState?.galleryGistUrl || existingRow?.galleryUrl || null;

		if (!dryRun) {
			if (gistId) {
				const updated = patchGist(gistId, {
					description,
					files: { [targetFileName]: { content } },
				});
				gistId = updated.id;
				gistUrl = updated.html_url;
			} else {
				const created = createPublicGist({
					description,
					fileName: targetFileName,
					content,
				});
				gistId = created.id;
				gistUrl = created.html_url;
			}
			persistReleaseGistInState(statePath, item.tag, gistId, gistUrl);
			if (i + 1 < inlineFiles.length) {
				sleepSync(delayMs);
			}
		} else if (!gistUrl) {
			gistUrl = `https://gist.github.com/${owner}/<new-${item.tag}-gist>`;
		}

		releases = upsertReleaseEntry(releases, {
			tag: item.tag,
			galleryUrl: gistUrl,
			reels: existingRow?.reels ?? countPrEntries(content),
		});
		deletions[item.fileName] = null;
		migrated.push({ tag: item.tag, oldFile: item.fileName, gistId, gistUrl });
	}

	const newReadme = formatGalleryReadme({
		nextCount: parsed.nextCount,
		releases,
		recentLimit,
	});

	const latestTag = releases[0]?.tag || null;
	const latestItem = latestTag ? inlineFiles.find((item) => item.tag === latestTag) : null;
	const inlineLatestFile = latestItem ? `02-${latestItem.tag}.md` : null;
	if (inlineLatestFile) {
		delete deletions[inlineLatestFile];
	}

	if (!dryRun) {
		const files = {
			"00-README.md": { content: newReadme },
			...deletions,
		};
		if (inlineLatestFile && latestItem) {
			files[inlineLatestFile] = { content: stripReleaseBacklink(latestItem.content) };
		}
		patchGist(galleryGistId, { files });
	}

	console.log(
		JSON.stringify(
			{
				ok: true,
				dryRun,
				galleryGistId,
				migratedCount: migrated.length,
				totalReleases: releases.length,
				recentShown: Math.min(releases.length, recentLimit),
				archivedCollapsed: Math.max(0, releases.length - recentLimit),
				migrated,
				readmePreview: dryRun ? newReadme : undefined,
			},
			null,
			2,
		),
	);
}

function main() {
	const args = process.argv.slice(2);
	const command = args[0];
	const rest = args.slice(1);

	switch (command) {
		case "set-next-count":
			runSetNextCount(rest);
			return;
		case "publish-release":
			runPublishOrUpdateRelease(rest, "publish");
			return;
		case "update-release":
			runPublishOrUpdateRelease(rest, "update");
			return;
		case "sync-latest":
			runSyncLatest(rest);
			return;
		case "migrate-inline":
			runMigrateInline(rest);
			return;
		default:
			console.error(
				"Usage: gallery-gist.mjs <set-next-count|publish-release|update-release|sync-latest|migrate-inline> [options]",
			);
			process.exit(1);
	}
}

const isDirectRun =
	process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1]);
if (isDirectRun) {
	main();
}
