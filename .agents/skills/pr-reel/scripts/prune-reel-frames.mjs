#!/usr/bin/env node
/**
 * Retention-aware pruner for raw Blender PNG frames and capture intermediates.
 *
 * Policy:
 * - Unreleased reels (still on `next` or whose release social posts are not yet
 *   published on X + LinkedIn) are NEVER pruned, so encoding/audio/card tweaks
 *   can re-encode from lossless 1080p60 PNGs in seconds instead of re-rendering.
 * - Published releases keep raw frames for `retentionDays` (default: 2 days)
 *   ONLY while free disk space stays at or above `minFreeGb` (default: 50 GiB).
 * - If free disk space drops below `minFreeGb`, already-published releases are
 *   pruned immediately (oldest published first) right after their posts are live.
 *
 * Usage:
 *   node .agents/skills/pr-reel/scripts/prune-reel-frames.mjs \
 *     --reel-root reel \
 *     --pr-state ~/.pine/agents/pine-social/workspace/pr-reels-state.json \
 *     --social-state ~/.pine/agents/pine-social/workspace/release-social-state.json \
 *     [--retention-days 2] [--min-free-gb 50] [--dry-run]
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_RETENTION_DAYS = 2;
export const DEFAULT_MIN_FREE_GB = 50;
const GIB = 1024 ** 3;
const DAY_MS = 86_400_000;

/**
 * Extracts PR number from a reel folder name like `pr-642-discard-worktrees` or `pr-642`.
 * @param {string} dirName
 * @returns {string | null}
 */
export function extractPrNumber(dirName) {
	const m = String(dirName || "").match(/^pr-(\d+)(?:-|$)/);
	return m ? m[1] : null;
}

function parseTimestampMs(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value !== "string" || !value.trim()) return null;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : null;
}

/**
 * Returns the release publication timestamp (ms) if and only if the release's social
 * posts are published (both X and LinkedIn present, or explicit `publishedAt`).
 * Returns `null` if the release is not yet published.
 * @param {Record<string, any> | null | undefined} releaseEntry
 * @returns {number | null}
 */
export function getReleasePublishedAtMs(releaseEntry) {
	if (!releaseEntry || typeof releaseEntry !== "object") return null;

	const explicitMs = parseTimestampMs(releaseEntry.publishedAt);
	if (explicitMs !== null) return explicitMs;

	const hasX = Boolean(
		releaseEntry.xRootTweetId ||
			(Array.isArray(releaseEntry.xUrls) && releaseEntry.xUrls.length > 0) ||
			(Array.isArray(releaseEntry.xPostedPrs) && releaseEntry.xPostedPrs.length > 0),
	);
	const hasLinkedin = Boolean(
		releaseEntry.linkedinPostUrn ||
			(Array.isArray(releaseEntry.linkedinPostUrns) && releaseEntry.linkedinPostUrns.length > 0) ||
			(Array.isArray(releaseEntry.linkedinUrls) && releaseEntry.linkedinUrls.length > 0) ||
			(Array.isArray(releaseEntry.linkedinPostedPrs) && releaseEntry.linkedinPostedPrs.length > 0),
	);
	if (!hasX || !hasLinkedin) return null;

	const timestamps = [
		parseTimestampMs(releaseEntry.xUpdatedAt),
		parseTimestampMs(releaseEntry.linkedinUpdatedAt),
		parseTimestampMs(releaseEntry.postedAt),
		parseTimestampMs(releaseEntry.at),
	].filter((ms) => ms !== null);

	if (timestamps.length === 0) return null;
	return Math.max(...timestamps);
}

/**
 * Recursively computes disk bytes of a file or directory.
 * @param {string} targetPath
 * @returns {number}
 */
export function getPathBytes(targetPath) {
	let stat;
	try {
		stat = fs.lstatSync(targetPath);
	} catch {
		return 0;
	}
	if (!stat.isDirectory()) return stat.size;
	let total = 0;
	for (const entry of fs.readdirSync(targetPath)) {
		total += getPathBytes(path.join(targetPath, entry));
	}
	return total;
}

/**
 * Finds prunable heavy intermediate paths inside one PR reel directory (`shots`,
 * `sequence`, `test-stills`, top-level `*.blend`), preserving delivered media
 * (`*.mp4`, `preview.gif`, `poster.png`, `sheet.jpg`), `brief.json`, and scripts.
 * @param {string} prDir
 * @returns {{ paths: string[], bytes: number }}
 */
export function findPrunableEntries(prDir) {
	if (!fs.existsSync(prDir)) return { paths: [], bytes: 0 };
	const paths = [];
	for (const name of fs.readdirSync(prDir)) {
		if (name === "shots" || name === "sequence" || name === "test-stills" || name.endsWith(".blend")) {
			paths.push(path.join(prDir, name));
		}
	}
	paths.sort();
	let bytes = 0;
	for (const p of paths) bytes += getPathBytes(p);
	return { paths, bytes };
}

/**
 * Measures available free bytes on the filesystem containing `targetDir`.
 * @param {string} targetDir
 * @returns {number}
 */
export function getFreeDiskBytes(targetDir) {
	const resolved = fs.existsSync(targetDir) ? targetDir : path.dirname(path.resolve(targetDir));
	const info = fs.statfsSync(resolved);
	return Number(info.bavail) * Number(info.bsize);
}

/**
 * Computes a retention plan without mutating disk.
 */
export function planReelFramePruning({
	reelRoot,
	prState = {},
	socialState = {},
	nowMs = Date.now(),
	retentionDays = DEFAULT_RETENTION_DAYS,
	minFreeGb = DEFAULT_MIN_FREE_GB,
	freeBytes = getFreeDiskBytes(reelRoot),
}) {
	const minFreeBytes = minFreeGb * GIB;
	const processedPrs = prState?.processedPrs || {};
	const releases = socialState?.releases || {};

	const items = [];
	if (fs.existsSync(reelRoot)) {
		for (const dirName of fs.readdirSync(reelRoot).sort()) {
			const prNumber = extractPrNumber(dirName);
			if (!prNumber) continue;
			const prDir = path.join(reelRoot, dirName);
			let stat;
			try {
				stat = fs.statSync(prDir);
			} catch {
				continue;
			}
			if (!stat.isDirectory()) continue;

			const { paths, bytes } = findPrunableEntries(prDir);
			if (paths.length === 0) continue;

			const prEntry = processedPrs[prNumber] || processedPrs[Number(prNumber)] || null;
			const releaseTag = typeof prEntry?.release === "string" ? prEntry.release : null;
			const publishedAtMs =
				releaseTag && releaseTag !== "next" ? getReleasePublishedAtMs(releases[releaseTag]) : null;

			items.push({
				prNumber: Number(prNumber),
				dirName,
				prDir,
				release: releaseTag,
				publishedAtMs,
				ageDays: publishedAtMs !== null ? (nowMs - publishedAtMs) / DAY_MS : null,
				paths,
				bytes,
			});
		}
	}

	const pruned = [];
	const kept = [];
	const recentPublished = [];

	let projectedFreeBytes = freeBytes;

	for (const item of items) {
		if (item.publishedAtMs === null) {
			kept.push({ ...item, reason: "unreleased" });
			continue;
		}
		if (item.ageDays >= retentionDays) {
			pruned.push({ ...item, reason: "published-past-retention" });
			projectedFreeBytes += item.bytes;
		} else {
			recentPublished.push(item);
		}
	}

	// Recent published releases (< retentionDays) stay ONLY while free space >= minFreeGb.
	// Under disk pressure, prune oldest-published first until projectedFreeBytes >= minFreeBytes.
	recentPublished.sort((a, b) => a.publishedAtMs - b.publishedAtMs || a.prNumber - b.prNumber);
	for (const item of recentPublished) {
		if (projectedFreeBytes < minFreeBytes) {
			pruned.push({ ...item, reason: "published-low-disk" });
			projectedFreeBytes += item.bytes;
		} else {
			kept.push({ ...item, reason: "within-retention" });
		}
	}

	const reclaimedBytes = pruned.reduce((sum, item) => sum + item.bytes, 0);
	return {
		retentionDays,
		minFreeGb,
		freeGbBefore: Number((freeBytes / GIB).toFixed(2)),
		freeGbProjectedAfter: Number((projectedFreeBytes / GIB).toFixed(2)),
		reclaimedBytes,
		lowDiskWarning: projectedFreeBytes < minFreeBytes,
		pruned,
		kept,
	};
}

/**
 * Plans and optionally executes pruning of intermediate Blender frames/captures.
 */
export function pruneReelFrames({
	reelRoot,
	prState = {},
	socialState = {},
	nowMs = Date.now(),
	retentionDays = DEFAULT_RETENTION_DAYS,
	minFreeGb = DEFAULT_MIN_FREE_GB,
	freeBytes = getFreeDiskBytes(reelRoot),
	dryRun = false,
}) {
	const plan = planReelFramePruning({
		reelRoot,
		prState,
		socialState,
		nowMs,
		retentionDays,
		minFreeGb,
		freeBytes,
	});

	if (!dryRun) {
		for (const item of plan.pruned) {
			for (const target of item.paths) {
				fs.rmSync(target, { recursive: true, force: true });
			}
		}
	}

	return {
		ok: true,
		dryRun,
		...plan,
	};
}

function readJsonIfExists(filePath) {
	if (!filePath || !fs.existsSync(filePath)) return {};
	return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function parseArgs(argv) {
	const opts = {
		reelRoot: path.resolve("reel"),
		prStatePath: "",
		socialStatePath: "",
		retentionDays: DEFAULT_RETENTION_DAYS,
		minFreeGb: DEFAULT_MIN_FREE_GB,
		dryRun: false,
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--reel-root") opts.reelRoot = path.resolve(argv[++i]);
		else if (arg === "--pr-state") opts.prStatePath = path.resolve(argv[++i]);
		else if (arg === "--social-state") opts.socialStatePath = path.resolve(argv[++i]);
		else if (arg === "--retention-days") opts.retentionDays = Number(argv[++i]);
		else if (arg === "--min-free-gb") opts.minFreeGb = Number(argv[++i]);
		else if (arg === "--dry-run") opts.dryRun = true;
		else if (arg === "--help" || arg === "-h") {
			console.log(
				"Usage: prune-reel-frames.mjs --reel-root <dir> --pr-state <json> --social-state <json> [--retention-days 2] [--min-free-gb 50] [--dry-run]",
			);
			process.exit(0);
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	if (!opts.prStatePath || !opts.socialStatePath) {
		throw new Error("Both --pr-state and --social-state are required.");
	}
	if (!Number.isFinite(opts.retentionDays) || opts.retentionDays < 0) {
		throw new Error("--retention-days must be a non-negative number.");
	}
	if (!Number.isFinite(opts.minFreeGb) || opts.minFreeGb < 0) {
		throw new Error("--min-free-gb must be a non-negative number.");
	}
	return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	try {
		const opts = parseArgs(process.argv.slice(2));
		const result = pruneReelFrames({
			reelRoot: opts.reelRoot,
			prState: readJsonIfExists(opts.prStatePath),
			socialState: readJsonIfExists(opts.socialStatePath),
			retentionDays: opts.retentionDays,
			minFreeGb: opts.minFreeGb,
			dryRun: opts.dryRun,
		});
		console.log(JSON.stringify(result, null, 2));
	} catch (err) {
		console.error(err instanceof Error ? err.message : String(err));
		process.exit(1);
	}
}
