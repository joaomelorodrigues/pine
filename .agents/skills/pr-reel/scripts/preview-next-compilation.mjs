#!/usr/bin/env node
/**
 * Builds, cancels, and validates a rolling pre-release compilation preview for unreleased PR reels
 * on `origin/next`, allowing visual review before cutting a stable release — and direct reuse via
 * `scripts/social-post.mjs --compiled-video` at release time (zero double compilation).
 *
 * Priority rules:
 *   - Drain-first: callers only trigger this once `origin/next` has no queued/active PR reels.
 *   - Preemptible: runs the heavy Blender/ffmpeg worker in its own detached process group recorded
 *     in `--lock <path>` so `--cancel --lock <path>` terminates it cleanly in <1s when a new PR lands.
 */

import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	compileReleaseVideo,
	formatChapterTimestamps,
	parseDirectionAndLookSpec,
	probeVideo,
} from "./compile-release.mjs";

const __filename = fileURLToPath(import.meta.url);

const STABLE_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)$/;
const NEXT_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)-next\.\d+$/;
const MIN_VIDEO_BYTES = 1024;
const TMP_PREFIX = "pine-next-compile-";
const CAMO_MAX_GIF_BYTES = 4_800_000;

export const PREVIEW_BLOCK_OPEN = "<!-- next-compilation-preview -->";
export const PREVIEW_BLOCK_CLOSE = "<!-- /next-compilation-preview -->";

function compareSemver(a, b) {
	for (let i = 0; i < 3; i++) {
		if (a[i] !== b[i]) return a[i] - b[i];
	}
	return 0;
}

/**
 * Predicts the upcoming stable release tag from git tags.
 * Prefers the highest `vX.Y.Z-next.*` tag strictly newer than the latest stable `vA.B.C`,
 * falling back to a minor bump `vA.(B+1).0`.
 * @param {string[]} tags
 * @returns {{ latestStableTag: string | null; predictedTag: string; basis: "next-prerelease" | "minor-bump" | "initial" }}
 */
export function predictNextReleaseTag(tags = []) {
	let bestStable = null;
	let bestStableTag = null;
	let bestNext = null;
	let bestNextTag = null;

	for (const raw of tags) {
		const tag = String(raw || "").trim();
		const sm = tag.match(STABLE_TAG_RE);
		if (sm) {
			const v = [Number(sm[1]), Number(sm[2]), Number(sm[3])];
			if (!bestStable || compareSemver(v, bestStable) > 0) {
				bestStable = v;
				bestStableTag = tag;
			}
			continue;
		}
		const nm = tag.match(NEXT_TAG_RE);
		if (nm) {
			const v = [Number(nm[1]), Number(nm[2]), Number(nm[3])];
			if (!bestNext || compareSemver(v, bestNext) > 0) {
				bestNext = v;
				bestNextTag = `v${v[0]}.${v[1]}.${v[2]}`;
			}
		}
	}

	if (bestNext && (!bestStable || compareSemver(bestNext, bestStable) > 0)) {
		return { latestStableTag: bestStableTag, predictedTag: bestNextTag, basis: "next-prerelease" };
	}
	if (bestStable) {
		return {
			latestStableTag: bestStableTag,
			predictedTag: `v${bestStable[0]}.${bestStable[1] + 1}.0`,
			basis: "minor-bump",
		};
	}
	return { latestStableTag: null, predictedTag: "v0.1.0", basis: "initial" };
}

/**
 * Returns valid stable tags (`vX.Y.Z`) sorted ascending by semver (deduplicated).
 * @param {string[]} tags
 * @returns {string[]}
 */
export function sortStableTagsAscending(tags = []) {
	const seen = new Map();
	for (const raw of tags) {
		const tag = String(raw || "").trim();
		const m = tag.match(STABLE_TAG_RE);
		if (!m || seen.has(tag)) continue;
		seen.set(tag, [Number(m[1]), Number(m[2]), Number(m[3])]);
	}
	return [...seen.entries()]
		.sort((a, b) => compareSemver(a[1], b[1]))
		.map(([tag]) => tag);
}

/**
 * Resolves queued unposted stable releases from `release-social-state.json` (`pendingReleases`)
 * that already exist as git tags, ordered oldest-first by semver along with each tag's
 * immediately preceding stable tag.
 * @param {string[]} tags
 * @param {{ pendingReleases?: string[] } | null | undefined} socialState
 * @returns {Array<{ tag: string; prevStableTag: string | null; targetKind: "pending-release" }>}
 */
export function resolvePendingReleaseTargets(tags = [], socialState = null) {
	const rawPending = Array.isArray(socialState?.pendingReleases) ? socialState.pendingReleases : [];
	if (rawPending.length === 0) return [];
	const stableAsc = sortStableTagsAscending(tags);
	const stableIndex = new Map(stableAsc.map((t, idx) => [t, idx]));
	const pendingSet = new Set();
	for (const raw of rawPending) {
		const tag = String(raw || "").trim();
		if (stableIndex.has(tag)) pendingSet.add(tag);
	}
	return stableAsc
		.filter((tag) => pendingSet.has(tag))
		.map((tag) => {
			const idx = stableIndex.get(tag);
			return {
				tag,
				prevStableTag: idx > 0 ? stableAsc[idx - 1] : null,
				targetKind: /** @type {const} */ ("pending-release"),
			};
		});
}

/**
 * Selects which release range `--list-pending-upgrades` and compile mode should target.
 * Prioritizes the oldest tagged release still queued in `socialState.pendingReleases` that has
 * at least one done reel so `01-next.md` previews and P2b `1080p60` upgrades never stall or jump
 * ahead to a newer release while an earlier release is still waiting to publish.
 * @param {{
 *   repoDir: string;
 *   tags: string[];
 *   socialState?: { pendingReleases?: string[] } | null;
 *   state?: any;
 *   perfDb?: any;
 *   explicitTag?: string | null;
 *   ref?: string;
 * }} opts
 */
export function resolveCompilationTarget({
	repoDir,
	tags = [],
	socialState = null,
	state = {},
	perfDb = null,
	explicitTag = null,
	ref = "origin/next",
}) {
	const predicted = predictNextReleaseTag(tags);
	const stableAsc = sortStableTagsAscending(tags);
	const pendingTargets = resolvePendingReleaseTargets(tags, socialState);
	const pendingReleaseTags = pendingTargets.map((t) => t.tag);

	if (explicitTag) {
		const idx = stableAsc.indexOf(explicitTag);
		if (idx >= 0) {
			const prevStableTag = idx > 0 ? stableAsc[idx - 1] : null;
			const { refSha, commits } = listUnreleasedPrCommits(repoDir, prevStableTag, explicitTag);
			const collected = collectUnreleasedReels({ state, commits, perfDb });
			const isPending = pendingReleaseTags.includes(explicitTag);
			return {
				tag: explicitTag,
				targetKind: isPending ? "pending-release" : "tagged-release",
				rangeStartTag: prevStableTag,
				latestStableTag: predicted.latestStableTag,
				refSha,
				commits,
				collected,
				pendingReleaseTags,
			};
		}
	} else if (pendingTargets.length > 0) {
		for (const target of pendingTargets) {
			const { refSha, commits } = listUnreleasedPrCommits(repoDir, target.prevStableTag, target.tag);
			const collected = collectUnreleasedReels({ state, commits, perfDb });
			if (collected.clips.length > 0) {
				return {
					tag: target.tag,
					targetKind: "pending-release",
					rangeStartTag: target.prevStableTag,
					latestStableTag: predicted.latestStableTag,
					refSha,
					commits,
					collected,
					pendingReleaseTags,
				};
			}
		}
	}

	const tag = explicitTag || predicted.predictedTag;
	const { refSha, commits } = listUnreleasedPrCommits(repoDir, predicted.latestStableTag, ref);
	const collected = collectUnreleasedReels({ state, commits, perfDb });
	return {
		tag,
		targetKind: "next-draft",
		rangeStartTag: predicted.latestStableTag,
		latestStableTag: predicted.latestStableTag,
		refSha,
		commits,
		collected,
		pendingReleaseTags,
	};
}

/**
 * Checks whether `ancestorRef` is an ancestor of (or identical to) `descendantRef`.
 * @param {string} repoDir
 * @param {string} ancestorRef
 * @param {string} descendantRef
 */
export function isCommitAncestor(repoDir, ancestorRef, descendantRef) {
	if (!ancestorRef || !descendantRef) return false;
	try {
		execFileSync("git", ["merge-base", "--is-ancestor", ancestorRef, descendantRef], {
			cwd: repoDir,
			stdio: ["ignore", "pipe", "pipe"],
		});
		return true;
	} catch {
		return false;
	}
}

/**
 * Resolves anti-starvation priority for the oldest queued stable release in
 * `socialState.pendingReleases` so pending-release max upgrades and publication
 * always run ahead of post-release `origin/next` PRs.
 *
 * Returns `action`:
 * - `"none"`: no tagged release is waiting in `pendingReleases`
 * - `"drain-release-prs"`: `state.lastSha` has not reached the oldest pending tag yet
 * - `"upgrade-max"`: `state.lastSha` covers the oldest pending tag and `preview` reels remain
 * - `"publish-release"`: `state.lastSha` covers the oldest pending tag and all done reels are `max`
 *
 * @param {{
 *   repoDir: string;
 *   tags?: string[];
 *   socialState?: { pendingReleases?: string[] } | null;
 *   state?: any;
 *   perfDb?: any;
 * }} opts
 */
export function resolvePendingReleasePriority({
	repoDir,
	tags = [],
	socialState = null,
	state = {},
	perfDb = null,
}) {
	const pendingTargets = resolvePendingReleaseTargets(tags, socialState);
	if (pendingTargets.length === 0) {
		return {
			action: /** @type {const} */ ("none"),
			tag: null,
			lastShaCoversTag: false,
			pendingMaxUpgradePrs: [],
			nextPr: null,
		};
	}

	const oldest = pendingTargets[0];
	const lastSha = String(state?.lastSha || "").trim() || null;
	const lastShaCoversTag = Boolean(lastSha && isCommitAncestor(repoDir, oldest.tag, lastSha));
	const { commits } = listUnreleasedPrCommits(repoDir, oldest.prevStableTag, oldest.tag);
	const collected = collectUnreleasedReels({ state, commits, perfDb });
	// Chronological PR order (oldest merged PR first) matching board queue order.
	const chronologicalPending = [...collected.pendingMaxUpgradePrs].reverse();

	if (!lastShaCoversTag) {
		return {
			action: /** @type {const} */ ("drain-release-prs"),
			tag: oldest.tag,
			lastShaCoversTag: false,
			pendingMaxUpgradePrs: chronologicalPending,
			nextPr: null,
		};
	}

	if (chronologicalPending.length > 0) {
		return {
			action: /** @type {const} */ ("upgrade-max"),
			tag: oldest.tag,
			lastShaCoversTag: true,
			pendingMaxUpgradePrs: chronologicalPending,
			nextPr: chronologicalPending[0],
		};
	}

	return {
		action: /** @type {const} */ ("publish-release"),
		tag: oldest.tag,
		lastShaCoversTag: true,
		pendingMaxUpgradePrs: [],
		nextPr: null,
	};
}

const PRESERVE_UPPER_PREFIX_RE = /^(?:iOS|iPadOS|macOS|Android|Linux|Windows|TUI|MCP|API|CLI|SSH|PR|UI|UX|AI|TTS|PDF|PNG|GIF|MP4|JSON|HTTP|URL|USB|NFC|BLE|GPS|SMS|OTP|2FA|3D|4K|W3C|DTCG|OAuth|GitHub|Pine|YouTube|LinkedIn)\b/;

/**
 * Strips conventional-commit prefixes, `[skip release]`, and trailing `(#N)` from a PR title
 * for lowercase builder-to-builder intertitle display.
 * @param {string} rawTitle
 * @returns {{ title: string; surface: string }}
 */
export function cleanPrFeatureTitle(rawTitle) {
	let s = String(rawTitle || "").trim();
	let surface = "";
	const conv = s.match(/^[a-z]+(?:\(([^)]+)\))?!?:\s*(.+)$/i);
	if (conv) {
		surface = (conv[1] || "").split(",")[0].trim().toLowerCase();
		s = conv[2].trim();
	}
	s = s.replace(/\s*\[skip release\]\s*/gi, " ").replace(/\s*\(#\d+\)\s*$/g, "").trim();
	if (s.length > 0 && !PRESERVE_UPPER_PREFIX_RE.test(s)) {
		s = s[0].toLowerCase() + s.slice(1);
	}
	return { title: s || "feature update", surface };
}

/**
 * Resolves concise editorial intertitle copy for a PR reel, preferring explicit
 * `cardTitle` / `cardSubtitle` / `cardKicker` fields from `pr-reels-state.json` (or `perfDb`)
 * over the raw cleaned PR title.
 * @param {any} entry
 * @param {any} [perf]
 * @param {string} [fallbackSubject]
 * @param {number} [prNumber]
 * @returns {{ title: string; subtitle: string; kicker: string; surface: string }}
 */
export function resolvePrCardCopy(entry = {}, perf = null, fallbackSubject = "", prNumber = 0) {
	const cleaned = cleanPrFeatureTitle(entry?.title || fallbackSubject || (prNumber ? `PR #${prNumber}` : ""));
	const cardTitle = String(entry?.cardTitle || perf?.cardTitle || "").trim();
	const cardSubtitle = String(entry?.cardSubtitle ?? perf?.cardSubtitle ?? "").trim();
	const cardKicker = String(entry?.cardKicker || perf?.cardKicker || "").trim();
	return {
		title: cardTitle || cleaned.title,
		subtitle: cardSubtitle,
		kicker: cardKicker || cleaned.surface,
		surface: cleaned.surface,
	};
}

/**
 * Lists git tags in `repoDir`.
 * @param {string} repoDir
 */
export function listGitTags(repoDir) {
	const out = execFileSync("git", ["tag", "--sort=-v:refname"], {
		cwd: repoDir,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
	return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
}

/**
 * Lists unreleased first-parent PR commits in reverse-chronological order (newest first),
 * matching `scripts/changelog.mjs` and `scripts/social-post.mjs` ordering.
 * @param {string} repoDir
 * @param {string | null} latestStableTag
 * @param {string} [ref="origin/next"]
 * @returns {{ refSha: string; commits: Array<{ sha: string; subject: string; prNumber: number }> }}
 */
export function listUnreleasedPrCommits(repoDir, latestStableTag, ref = "origin/next") {
	const refSha = execFileSync("git", ["rev-parse", ref], {
		cwd: repoDir,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
	const range = latestStableTag ? `${latestStableTag}..${refSha}` : refSha;
	const out = execFileSync("git", ["log", "--first-parent", "--format=%H%x1f%s", range], {
		cwd: repoDir,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	});
	const seen = new Set();
	const commits = [];
	for (const line of out.split(/\r?\n/)) {
		if (!line.trim()) continue;
		const [sha, subject = ""] = line.split("\x1f");
		const m = subject.match(/\(#(\d+)\)\s*$/);
		if (!m) continue;
		const prNumber = Number(m[1]);
		if (!prNumber || seen.has(prNumber)) continue;
		seen.add(prNumber);
		commits.push({ sha: sha.trim(), subject: subject.trim(), prNumber });
	}
	return { refSha, commits };
}

/**
 * Fast content fingerprint for local MP4 files (size + SHA-256 of head 64KB + tail 64KB).
 * Catches any refilm/re-encode without reading an entire HD/4K MP4 file.
 * @param {string} filePath
 */
export function computeFileFingerprint(filePath) {
	const stat = fs.statSync(filePath);
	const size = stat.size;
	const chunk = Math.min(size, 65536);
	const fd = fs.openSync(filePath, "r");
	const h = crypto.createHash("sha256");
	try {
		h.update(String(size));
		if (chunk > 0) {
			const headBuf = Buffer.alloc(chunk);
			fs.readSync(fd, headBuf, 0, chunk, 0);
			h.update(headBuf);
			if (size > chunk) {
				const tailLen = Math.min(size - chunk, 65536);
				const tailBuf = Buffer.alloc(tailLen);
				fs.readSync(fd, tailBuf, 0, tailLen, size - tailLen);
				h.update(tailBuf);
			}
		}
	} finally {
		fs.closeSync(fd);
	}
	return {
		bytes: size,
		fingerprint: `sha256:${h.digest("hex").slice(0, 24)}`,
	};
}

function isUsableLocalVideo(p) {
	if (!p || typeof p !== "string") return false;
	try {
		const st = fs.statSync(p);
		return st.isFile() && st.size >= MIN_VIDEO_BYTES;
	} catch {
		return false;
	}
}

/**
 * Normalizes a reel's render quality tier (`"preview"` vs `"max"`).
 * Legacy entries without an explicit `quality` field are treated as `"max"`.
 * @param {any} entry
 * @param {any} [perf]
 * @returns {"preview" | "max"}
 */
export function normalizeReelQuality(entry, perf = null) {
	const raw = entry?.quality ?? perf?.quality;
	return raw === "preview" ? "preview" : "max";
}

/**
 * Collects ordered unreleased PR reels (`status === "done"`) and infers their release-locked
 * direction/look/palette from `pr-reels-state.json` (and optional `reel-performance.json`).
 * Also reports `pendingMaxUpgradePrs` for any unreleased reel still at `quality: "preview"`.
 * @param {{ state: any; commits: Array<{ prNumber: number; subject?: string }>; perfDb?: any }} opts
 */
export function collectUnreleasedReels({ state = {}, commits = [], perfDb = null }) {
	const processed = state?.processedPrs || {};
	const perfReels = Array.isArray(perfDb?.reels) ? perfDb.reels : [];
	const perfByPr = new Map();
	for (const r of perfReels) {
		const n = Number(r?.pr ?? r?.prNumber);
		if (n > 0) perfByPr.set(n, r);
	}

	const clips = [];
	const pendingMaxUpgradePrs = [];
	let direction = null;
	let look = null;
	let directionMode = null;
	let palette = null;

	for (const c of commits) {
		const n = Number(c.prNumber);
		const entry = processed[String(n)] || processed[n];
		if (!entry || entry.status !== "done") continue;

		const perf = perfByPr.get(n) || null;
		const quality = normalizeReelQuality(entry, perf);
		const localPath = entry.localMp4 || perf?.localMp4 || null;
		const remoteUrl = entry.mp4Url || perf?.mp4Url || null;
		const hasLocal = isUsableLocalVideo(localPath);
		const source = hasLocal ? path.resolve(localPath) : remoteUrl;
		if (!source) continue;

		if (quality === "preview") pendingMaxUpgradePrs.push(n);

		const copy = resolvePrCardCopy(entry, perf, c.subject || "", n);
		clips.push({
			prNumber: n,
			title: copy.title,
			subtitle: copy.subtitle,
			kicker: copy.kicker,
			surface: copy.surface,
			device: entry.device || perf?.device || "",
			quality,
			localPath: hasLocal ? path.resolve(localPath) : null,
			mp4Url: remoteUrl || null,
			source,
		});

		if (!direction && (entry.direction || perf?.direction)) {
			direction = entry.direction || perf.direction;
		}
		if (!look && (entry.look || perf?.look)) {
			look = entry.look || perf.look;
		}
		if (!directionMode && (entry.directionMode || perf?.directionMode)) {
			directionMode = entry.directionMode || perf.directionMode;
		}
		if (!palette && (entry.palette || perf?.palette)) {
			palette = entry.palette || perf.palette;
		}
	}

	return {
		clips,
		pendingMaxUpgradePrs,
		direction,
		look,
		directionMode: directionMode || "full",
		palette: palette || "pmndre",
	};
}

/**
 * Checks whether an existing pre-release compilation preview can be reused directly at release
 * time (via `social-post.mjs --compiled-video`) without recompiling.
 * @param {any} meta
 * @param {{
 *   tag?: string | null;
 *   prs?: number[] | null;
 *   direction?: string | null;
 *   look?: string | null;
 *   palette?: string | null;
 *   format?: string | null;
 *   fps?: number | null;
 *   videoPath?: string | null;
 *   state?: any;
 *   brandDir?: string | null;
 * }} expected
 */
export function canReusePreviewCompilation(meta, expected = {}) {
	const reasons = [];
	if (!meta || typeof meta !== "object") {
		return { reusable: false, reasons: ["metadata missing or invalid"], videoPath: null, chaptersPath: null };
	}
	const videoPath = expected.videoPath ? path.resolve(expected.videoPath) : (meta.outputPath ? path.resolve(meta.outputPath) : null);
	const chaptersPath = videoPath ? `${videoPath}.chapters.json` : null;

	if (!videoPath || !isUsableLocalVideo(videoPath)) {
		reasons.push(`compiled video missing or too small: ${videoPath || "(none)"}`);
	}
	if (chaptersPath && !fs.existsSync(chaptersPath)) {
		reasons.push(`chapters sidecar missing: ${chaptersPath}`);
	}
	if (expected.tag && meta.tag !== expected.tag) {
		reasons.push(`tag mismatch: preview=${meta.tag || "(none)"} vs release=${expected.tag}`);
	}
	if (Array.isArray(expected.prs)) {
		const expPrs = expected.prs.map(Number).filter((n) => n > 0);
		const gotPrs = Array.isArray(meta.prs) ? meta.prs.map(Number) : [];
		if (expPrs.length !== gotPrs.length || expPrs.some((n, i) => n !== gotPrs[i])) {
			reasons.push(`PR list mismatch: preview=[${gotPrs.join(",")}] vs release=[${expPrs.join(",")}]`);
		}
	}
	if (expected.direction || expected.look) {
		const expParsed = parseDirectionAndLookSpec(expected.direction || null, expected.look || null, {
			brandDir: expected.brandDir || null,
		});
		const gotParsed = parseDirectionAndLookSpec(meta.direction || null, meta.look || null, {
			brandDir: expected.brandDir || null,
		});
		if (expParsed.da && gotParsed.da !== expParsed.da) {
			reasons.push(`direction mismatch: preview=${gotParsed.da || "(none)"} vs release=${expParsed.da}`);
		}
		if (expParsed.look && gotParsed.look !== expParsed.look) {
			reasons.push(`look mismatch: preview=${gotParsed.look || "(none)"} vs release=${expParsed.look}`);
		}
	}
	if (expected.palette && meta.palette && meta.palette !== expected.palette) {
		reasons.push(`palette mismatch: preview=${meta.palette} vs release=${expected.palette}`);
	}
	if (expected.format && meta.format && meta.format !== expected.format) {
		reasons.push(`format mismatch: preview=${meta.format} vs release=${expected.format}`);
	}
	if (expected.fps != null && meta.fps != null && Number(meta.fps) !== Number(expected.fps)) {
		reasons.push(`fps mismatch: preview=${meta.fps} vs release=${expected.fps}`);
	}

	// Never reuse a compilation containing preview-tier clips at release time.
	if (meta.quality === "preview") {
		reasons.push("preview compilation was rendered at quality=preview (needs final max 1080p60 compilation)");
	}
	if (Array.isArray(meta.clips)) {
		for (const clip of meta.clips) {
			if (clip?.quality === "preview") {
				reasons.push(`PR #${clip.prNumber} in preview compilation was rendered at quality=preview (needs max 1080p60 upgrade)`);
			}
		}
	}

	// Verify clip quality & fingerprints against current state/disk so any refilm or pending upgrade invalidates reuse.
	if (expected.state && Array.isArray(meta.clips)) {
		const processed = expected.state?.processedPrs || {};
		for (const clip of meta.clips) {
			const cur = processed[String(clip.prNumber)] || processed[clip.prNumber];
			if (!cur || cur.status !== "done") {
				reasons.push(`PR #${clip.prNumber} is no longer status=done in state`);
				continue;
			}
			if (normalizeReelQuality(cur) !== "max") {
				reasons.push(`PR #${clip.prNumber} is still quality=preview in state (needs max 1080p60 upgrade)`);
				continue;
			}
			if (clip.mp4Url && cur.mp4Url && clip.mp4Url !== cur.mp4Url) {
				reasons.push(`PR #${clip.prNumber} mp4Url changed (refilmed)`);
				continue;
			}
			const curCopy = resolvePrCardCopy(cur, null, "", clip.prNumber);
			if (clip.title && curCopy.title && clip.title !== curCopy.title) {
				reasons.push(`PR #${clip.prNumber} card title changed`);
				continue;
			}
			if (String(clip.subtitle || "") !== String(curCopy.subtitle || "")) {
				reasons.push(`PR #${clip.prNumber} card subtitle changed`);
				continue;
			}
			const localPath = cur.localMp4 || clip.localPath;
			if (clip.fingerprint && localPath && isUsableLocalVideo(localPath)) {
				const fp = computeFileFingerprint(localPath);
				if (fp.fingerprint !== clip.fingerprint) {
					reasons.push(`PR #${clip.prNumber} local MP4 fingerprint changed (refilmed)`);
				}
			}
		}
	}

	return {
		reusable: reasons.length === 0,
		reasons,
		videoPath,
		chaptersPath,
	};
}

/**
 * Evaluates whether an existing rolling compilation preview is current for either P2a (fast preview
 * assembled while P2b max upgrades remain) or P3 (final max 1080p60 compilation), and returns the
 * deterministic next idle action (`compile-preview` | `upgrade-max` | `compile-final` | `idle`).
 * @param {any} meta
 * @param {{ tag: string; collected: ReturnType<typeof collectUnreleasedReels>; brandDir?: string | null }} opts
 */
export function evaluatePreviewCompilationStatus(meta, { tag, collected, brandDir = null }) {
	const clips = Array.isArray(collected?.clips) ? collected.clips : [];
	const pendingMaxUpgradePrs = Array.isArray(collected?.pendingMaxUpgradePrs)
		? collected.pendingMaxUpgradePrs
		: [];

	if (clips.length === 0) {
		return {
			previewCompilationQuality: null,
			previewCompilationCurrent: false,
			finalCompilationCurrent: false,
			nextAction: "idle",
			reasons: ["no unreleased reels"],
		};
	}

	const hasMeta = Boolean(meta && typeof meta === "object");
	const metaPending = hasMeta
		? (Array.isArray(meta.pendingMaxUpgradePrs)
			? meta.pendingMaxUpgradePrs
			: (Array.isArray(meta.clips)
				? meta.clips.filter((c) => c?.quality === "preview").map((c) => c.prNumber)
				: []))
		: [];
	const metaQuality = hasMeta
		? (meta.quality === "preview" || metaPending.length > 0 ? "preview" : "max")
		: null;

	const baseReasons = [];
	if (!hasMeta) {
		baseReasons.push("compilation metadata missing");
	} else {
		const videoPath = meta.outputPath ? path.resolve(meta.outputPath) : null;
		const chaptersPath = videoPath ? `${videoPath}.chapters.json` : null;
		if (!videoPath || !isUsableLocalVideo(videoPath)) {
			baseReasons.push("compiled video missing or too small");
		}
		if (chaptersPath && !fs.existsSync(chaptersPath)) {
			baseReasons.push("chapters sidecar missing");
		}
		if (tag && meta.tag !== tag) {
			baseReasons.push(`tag mismatch: ${meta.tag || "(none)"} vs ${tag}`);
		}
		const expPrs = clips.map((c) => Number(c.prNumber));
		const gotPrs = Array.isArray(meta.prs) ? meta.prs.map(Number) : [];
		if (expPrs.length !== gotPrs.length || expPrs.some((n, i) => n !== gotPrs[i])) {
			baseReasons.push(`PR list mismatch: [${gotPrs.join(",")}] vs [${expPrs.join(",")}]`);
		}
		if (collected?.direction || collected?.look) {
			const expParsed = parseDirectionAndLookSpec(collected.direction || null, collected.look || null, { brandDir });
			const gotParsed = parseDirectionAndLookSpec(meta.direction || null, meta.look || null, { brandDir });
			if (expParsed.da && gotParsed.da !== expParsed.da) {
				baseReasons.push(`direction mismatch: ${gotParsed.da || "(none)"} vs ${expParsed.da}`);
			}
			if (expParsed.look && gotParsed.look !== expParsed.look) {
				baseReasons.push(`look mismatch: ${gotParsed.look || "(none)"} vs ${expParsed.look}`);
			}
		}
		if (collected?.palette && meta.palette && meta.palette !== collected.palette) {
			baseReasons.push(`palette mismatch: ${meta.palette} vs ${collected.palette}`);
		}
	}

	const previewReasons = [...baseReasons];
	const finalReasons = [...baseReasons];
	if (pendingMaxUpgradePrs.length > 0) {
		finalReasons.push(`pending P2 max upgrades: [${pendingMaxUpgradePrs.join(",")}]`);
	}
	if (hasMeta && metaQuality !== "max") {
		finalReasons.push(`compilation quality is ${metaQuality}, not max`);
	}

	if (hasMeta && baseReasons.length === 0) {
		const metaByPr = new Map((Array.isArray(meta.clips) ? meta.clips : []).map((c) => [Number(c.prNumber), c]));
		for (const cur of clips) {
			const mc = metaByPr.get(Number(cur.prNumber));
			if (!mc) {
				previewReasons.push(`PR #${cur.prNumber} missing from compilation metadata`);
				finalReasons.push(`PR #${cur.prNumber} missing from compilation metadata`);
				continue;
			}
			const urlChanged = Boolean(mc.mp4Url && cur.mp4Url && mc.mp4Url !== cur.mp4Url);
			const copyChanged =
				(Boolean(mc.title) && Boolean(cur.title) && mc.title !== cur.title) ||
				String(mc.subtitle || "") !== String(cur.subtitle || "");
			let fpChanged = false;
			if (mc.fingerprint && cur.localPath && isUsableLocalVideo(cur.localPath)) {
				fpChanged = computeFileFingerprint(cur.localPath).fingerprint !== mc.fingerprint;
			}
			// For P2a preview freshness, ignore a preview -> max upgrade mid-P2b so we don't recompile
			// after every single P2b reel; DO invalidate on a P1 refilm, copy change, or max -> max refilm.
			const isMidQueueUpgrade = mc.quality === "preview" && cur.quality === "max";
			if (copyChanged) {
				previewReasons.push(`PR #${cur.prNumber} card copy changed`);
				finalReasons.push(`PR #${cur.prNumber} card copy changed`);
			}
			if (!isMidQueueUpgrade && (urlChanged || fpChanged)) {
				previewReasons.push(`PR #${cur.prNumber} clip changed (refilmed)`);
			}
			if (mc.quality !== "max" || cur.quality !== "max" || urlChanged || fpChanged) {
				finalReasons.push(`PR #${cur.prNumber} not current at quality=max`);
			}
		}
	}

	const previewCompilationCurrent = previewReasons.length === 0;
	const finalCompilationCurrent = finalReasons.length === 0;
	let nextAction = "idle";
	if (pendingMaxUpgradePrs.length > 0) {
		nextAction = previewCompilationCurrent ? "upgrade-max" : "compile-preview";
	} else {
		nextAction = finalCompilationCurrent ? "idle" : "compile-final";
	}

	return {
		previewCompilationQuality: metaQuality,
		previewCompilationCurrent,
		finalCompilationCurrent,
		nextAction,
		reasons: pendingMaxUpgradePrs.length > 0 ? previewReasons : finalReasons,
	};
}

function isPidAlive(pid) {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return err?.code === "EPERM";
	}
}

function safeRemoveTmpDir(tmpDir) {
	if (!tmpDir || typeof tmpDir !== "string") return false;
	const resolved = path.resolve(tmpDir);
	const tmpRoot = path.resolve(os.tmpdir());
	const base = path.basename(resolved);
	if (!resolved.startsWith(`${tmpRoot}${path.sep}`) || !base.startsWith(TMP_PREFIX)) {
		return false;
	}
	try {
		fs.rmSync(resolved, { recursive: true, force: true });
		return true;
	} catch {
		return false;
	}
}

function sleepSync(ms) {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Cleanly cancels an in-flight rolling compilation preview (preemption when a new PR lands).
 * Kills the detached worker process group first (terminating Blender/ffmpeg/Chromium descendants),
 * then the parent wrapper PID if still alive, removes its temp directory, and unlinks the lock.
 * @param {string} lockPath
 */
export function cancelPreviewCompilation(lockPath) {
	const resolvedLock = path.resolve(lockPath);
	if (!fs.existsSync(resolvedLock)) {
		return { cancelled: false, pid: null, workerPid: null, cleanedTmp: false, reason: "no-lock" };
	}
	let lock = null;
	try {
		lock = JSON.parse(fs.readFileSync(resolvedLock, "utf8"));
	} catch {
		try {
			fs.unlinkSync(resolvedLock);
		} catch {}
		return { cancelled: false, pid: null, workerPid: null, cleanedTmp: false, reason: "corrupt-lock-removed" };
	}

	const pid = Number(lock?.pid) || null;
	const workerPid = Number(lock?.workerPid) || null;
	const workerPgid = Number(lock?.workerPgid) || null;
	let signalled = false;

	const sendSignal = (sig) => {
		// Only signal a process group when workerPgid === workerPid (guaranteed detached leader).
		if (workerPgid && workerPid && workerPgid === workerPid && isPidAlive(workerPid)) {
			try {
				process.kill(-workerPgid, sig);
				signalled = true;
			} catch {
				try {
					process.kill(workerPid, sig);
					signalled = true;
				} catch {}
			}
		} else if (workerPid && isPidAlive(workerPid)) {
			try {
				process.kill(workerPid, sig);
				signalled = true;
			} catch {}
		}
		if (pid && pid !== process.pid && isPidAlive(pid)) {
			try {
				process.kill(pid, sig);
				signalled = true;
			} catch {}
		}
	};

	sendSignal("SIGTERM");
	if (signalled) {
		const deadline = Date.now() + 1500;
		while (Date.now() < deadline) {
			const wAlive = workerPid ? isPidAlive(workerPid) : false;
			const pAlive = pid && pid !== process.pid ? isPidAlive(pid) : false;
			if (!wAlive && !pAlive) break;
			sleepSync(80);
		}
		sendSignal("SIGKILL");
	}

	const cleanedTmp = safeRemoveTmpDir(lock?.tmpDir);
	try {
		fs.unlinkSync(resolvedLock);
	} catch {}

	return {
		cancelled: signalled,
		pid,
		workerPid,
		cleanedTmp,
		reason: signalled ? "preempted" : "stale-lock-removed",
	};
}

/**
 * Generates a `< 5 MB` GitHub Camo-safe preview GIF from a compiled MP4.
 * Samples evenly across the whole compilation so intro + every feature clip appear in ~10s.
 * @param {string} mp4Path
 * @param {string} gifPath
 * @param {{ maxBytes?: number; tmpDir: string }} opts
 */
export function renderPreviewGif(mp4Path, gifPath, { maxBytes = CAMO_MAX_GIF_BYTES, tmpDir }) {
	const info = probeVideo(mp4Path);
	const dur = Math.max(1, Number(info?.durationSec) || 10);
	// Speed up long compilations so the preview GIF stays crisp (~10-12s) and < 5 MB.
	const targetGifSec = Math.min(dur, 12);
	const speed = dur > targetGifSec ? dur / targetGifSec : 1;

	const attempts = [
		{ width: 640, fps: 10, colors: 128 },
		{ width: 540, fps: 8, colors: 96 },
		{ width: 480, fps: 6, colors: 64 },
	];

	const tmpGif = path.join(tmpDir, "preview.gif");
	for (const cfg of attempts) {
		const setpts = speed > 1.05 ? `setpts=PTS/${speed.toFixed(4)},` : "";
		const filter =
			`${setpts}fps=${cfg.fps},scale=${cfg.width}:-2:flags=lanczos,split[s0][s1];` +
			`[s0]palettegen=max_colors=${cfg.colors}:stats_mode=diff[p];` +
			`[s1][p]paletteuse=dither=bayer:bayer_scale=4`;
		execFileSync("ffmpeg", ["-y", "-v", "error", "-i", mp4Path, "-vf", filter, "-loop", "0", tmpGif], {
			stdio: ["ignore", "pipe", "pipe"],
		});
		const size = fs.statSync(tmpGif).size;
		if (size <= maxBytes || cfg === attempts[attempts.length - 1]) {
			fs.mkdirSync(path.dirname(path.resolve(gifPath)), { recursive: true });
			const staged = `${gifPath}.tmp.${process.pid}`;
			fs.copyFileSync(tmpGif, staged);
			fs.renameSync(staged, gifPath);
			return { path: path.resolve(gifPath), bytes: size, width: cfg.width, fps: cfg.fps };
		}
	}
	return null;
}

/**
 * Formats the canonical top-of-file Markdown block for `01-next.md` in the reels gallery Gist.
 * @param {{ meta: any; gifUrl: string; mp4Url: string; gistUrl?: string | null }} opts
 */
export function formatCompilationPreviewMarkdown({ meta, gifUrl, mp4Url, gistUrl = null }) {
	const tag = meta?.tag || "next";
	const prs = Array.isArray(meta?.prs) ? meta.prs : [];
	const dirLabel = meta?.direction
		? (meta?.look ? `\`${meta.direction}/${meta.look}\`` : `\`${meta.direction}\``)
		: "—";
	const palette = meta?.palette || "pmndre";
	const res = meta?.width && meta?.height ? `${meta.width}x${meta.height}` : (meta?.format || "16:9-hd");
	const fps = meta?.fps || 60;
	const resLabel =
		meta?.height
			? (meta.height >= 2160 ? `4K${fps}` : meta.height >= 1440 ? `1440p${fps}` : meta.height >= 1080 ? `1080p${fps}` : `720p${fps}`)
			: (meta?.format === "16:9-4k" ? `4K${fps}` : meta?.format === "16:9-hd" ? `1080p${fps}` : `720p${fps}`);
	const pendingPrs = Array.isArray(meta?.pendingMaxUpgradePrs)
		? meta.pendingMaxUpgradePrs
		: (Array.isArray(meta?.clips)
			? meta.clips.filter((c) => c?.quality === "preview").map((c) => c.prNumber)
			: []);
	const isPendingRelease = meta?.targetKind === "pending-release";
	const quality = meta?.quality === "preview" || pendingPrs.length > 0 ? "preview" : "max";
	const qualityNote =
		quality === "preview"
			? `\`preview\` (${pendingPrs.length} P2 upgrade${pendingPrs.length === 1 ? "" : "s"} pending)`
			: "`max` (release-ready)";
	const leadQuote =
		isPendingRelease
			? (quality === "preview"
				? `> pending release compilation preview — assembled from P1 preview clips while ${pendingPrs.length} P2 1080p60 ${pendingPrs.length === 1 ? "upgrade runs" : "upgrades run"} in idle; auto-rebuilds at max 1080p60 and publishes once all reels finish.`
				: "> pending release compilation preview — ready at max 1080p60 and reused automatically on release publish.")
			: (quality === "preview"
				? `> pre-release rolling compilation preview — assembled from P1 preview clips while ${pendingPrs.length} P2 1080p60 ${pendingPrs.length === 1 ? "upgrade runs" : "upgrades run"} in idle; auto-rebuilds at max 1080p60 once all reels finish.`
				: "> pre-release rolling compilation preview — rebuilt automatically when `origin/next` is idle and reused on release cut if unchanged.");
	const dur = meta?.durationSec != null ? `${Number(meta.durationSec).toFixed(2)}s` : "—";
	const prList = prs.map((n) => `[#${n}](https://github.com/pmndre/pine/pull/${n})`).join(" · ") || "—";
	const gistRow = gistUrl ? `| **Gist** | [${gistUrl.split("/").pop().slice(0, 7)}](${gistUrl}) |` : null;
	const chaptersBlock = meta?.chaptersText
		? `\n<details><summary>Chapters (${(meta.chapters || []).length})</summary>\n\n\`\`\`text\n${meta.chaptersText}\n\`\`\`\n\n</details>\n`
		: null;

	return [
		PREVIEW_BLOCK_OPEN,
		isPendingRelease
			? `## Compilation preview (pending release \`${tag}\`)`
			: `## Compilation preview (draft \`${tag}\`)`,
		"",
		isPendingRelease
			? `[![Pending ${tag} compilation preview — click to watch ${resLabel} MP4](${gifUrl})](${mp4Url})`
			: `[![Draft ${tag} compilation preview — click to watch ${resLabel} MP4](${gifUrl})](${mp4Url})`,
		"",
		leadQuote,
		"",
		"| Parameter | Value |",
		"| --- | --- |",
		isPendingRelease ? `| **Pending release** | \`${tag}\` |` : `| **Draft tag** | \`${tag}\` |`,
		`| **Included PRs** | ${prList} |`,
		...(gistRow ? [gistRow] : []),
		`| **Direction** | ${dirLabel} · \`${meta?.directionMode || "full"}\` |`,
		`| **Palette** | \`${palette}\` |`,
		`| **Output** | \`${res}\` · \`${fps} fps\` · \`${dur}\` · ${qualityNote} |`,
		...(chaptersBlock ? [chaptersBlock.trimEnd()] : []),
		PREVIEW_BLOCK_CLOSE,
	]
		.filter((line, idx, arr) => {
			if (line !== "") return true;
			return idx > 0 && arr[idx - 1] !== "";
		})
		.join("\n")
		.trimEnd();
}

/**
 * Upserts or removes the `<!-- next-compilation-preview -->` block right below the H1 of `01-next.md`.
 * @param {string} markdown
 * @param {string | null} previewBlock
 */
export function upsertCompilationPreviewInNextMd(markdown, previewBlock) {
	const existing = String(markdown || "");
	const blockRe = new RegExp(
		`\\n*${PREVIEW_BLOCK_OPEN.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${PREVIEW_BLOCK_CLOSE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\n*`,
		"g",
	);
	const stripped = existing.replace(blockRe, "\n\n").replace(/\n{3,}/g, "\n\n").trim();
	if (!previewBlock || !previewBlock.trim()) {
		return `${stripped}\n`;
	}
	const h1Match = stripped.match(/^(#[^\n]*)\n*([\s\S]*)$/);
	if (h1Match) {
		const h1 = h1Match[1].trimEnd();
		const rest = h1Match[2].trimStart();
		return rest ? `${h1}\n\n${previewBlock.trim()}\n\n${rest}\n` : `${h1}\n\n${previewBlock.trim()}\n`;
	}
	return `${previewBlock.trim()}\n\n${stripped}\n`;
}

async function downloadRemoteClip(url, destPath) {
	const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
	if (!res.ok) throw new Error(`HTTP ${res.status} downloading ${url}`);
	const buf = Buffer.from(await res.arrayBuffer());
	fs.writeFileSync(destPath, buf);
	return destPath;
}

function defaultMonthLabel(now = new Date()) {
	const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
	return `${months[now.getUTCMonth()]} ${now.getUTCFullYear()}`;
}

function writeAtomicJson(targetPath, payload) {
	const resolved = path.resolve(targetPath);
	fs.mkdirSync(path.dirname(resolved), { recursive: true });
	const tmp = `${resolved}.tmp.${process.pid}`;
	fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
	fs.renameSync(tmp, resolved);
}

/**
 * Executes the actual compilation inside the worker process and writes atomic outputs.
 * @param {any} spec
 */
export async function runWorkerCompile(spec) {
	const {
		outPath,
		gifPath,
		metaPath,
		tmpDir,
		tag,
		targetKind,
		latestStableTag,
		refSha,
		clips,
		direction,
		look,
		directionMode,
		palette,
		format,
		fps,
		transition,
		daSamples,
		historyPaths,
		brandDir,
		date,
	} = spec;

	const resolvedClips = [];
	for (let i = 0; i < clips.length; i++) {
		const c = clips[i];
		let localPath = c.localPath;
		if (!localPath || !isUsableLocalVideo(localPath)) {
			if (!c.mp4Url) throw new Error(`Clip for PR #${c.prNumber} has no readable localMp4 or mp4Url`);
			localPath = path.join(tmpDir, `pr-${c.prNumber}.mp4`);
			await downloadRemoteClip(c.mp4Url, localPath);
		}
		const fp = computeFileFingerprint(localPath);
		resolvedClips.push({
			...c,
			path: localPath,
			bytes: fp.bytes,
			fingerprint: fp.fingerprint,
		});
	}

	const tmpOut = path.join(tmpDir, "compiled.mp4");
	const summary = `${resolvedClips.length} feature${resolvedClips.length === 1 ? "" : "s"}`;
	const compiled = await compileReleaseVideo({
		clips: resolvedClips.map((c) => ({
			path: c.path,
			title: c.title,
			subtitle: c.subtitle || "",
			kicker: c.kicker || "",
			surface: c.surface || "",
			prNumber: c.prNumber,
			device: c.device || "",
		})),
		outputPath: tmpOut,
		tag,
		summary,
		date: date || defaultMonthLabel(),
		da: direction || null,
		daMode: directionMode || "full",
		look: look || null,
		palette: palette || "pmndre",
		format: format || "16:9-hd",
		fps: Number(fps || 60),
		transition: transition || null,
		daSamples: daSamples != null ? Number(daSamples) : null,
		historyPaths: historyPaths || [],
		titles: true,
		brandDir: brandDir || process.env.PINE_BRAND_DIR || null,
	});

	const chapters = compiled.chapters || [];
	const chaptersText = compiled.chaptersText || formatChapterTimestamps(chapters);
	const probed = probeVideo(tmpOut);

	// Atomic move of compiled MP4 + chapters sidecar.
	const finalOut = path.resolve(outPath);
	fs.mkdirSync(path.dirname(finalOut), { recursive: true });
	const stagedMp4 = `${finalOut}.tmp.${process.pid}`;
	fs.copyFileSync(tmpOut, stagedMp4);
	fs.renameSync(stagedMp4, finalOut);

	const chaptersPath = `${finalOut}.chapters.json`;
	writeAtomicJson(chaptersPath, { chapters, chaptersText });

	let gifInfo = null;
	if (gifPath) {
		gifInfo = renderPreviewGif(finalOut, gifPath, { tmpDir });
	}

	const dirParsed = parseDirectionAndLookSpec(direction || null, look || null, {
		brandDir: brandDir || process.env.PINE_BRAND_DIR || null,
	});

	const pendingMaxUpgradePrs = resolvedClips
		.filter((c) => (c.quality || "max") === "preview")
		.map((c) => c.prNumber);
	const quality = pendingMaxUpgradePrs.length > 0 ? "preview" : "max";

	const meta = {
		version: 1,
		tag,
		targetKind: targetKind || "next-draft",
		latestStableTag: latestStableTag || null,
		refSha: refSha || null,
		quality,
		pendingMaxUpgradePrs,
		prs: resolvedClips.map((c) => c.prNumber),
		clips: resolvedClips.map((c) => ({
			prNumber: c.prNumber,
			title: c.title,
			subtitle: c.subtitle || "",
			kicker: c.kicker || "",
			quality: c.quality || "max",
			localPath: c.localPath || null,
			mp4Url: c.mp4Url || null,
			bytes: c.bytes,
			fingerprint: c.fingerprint,
		})),
		direction: dirParsed.da || direction || null,
		look: dirParsed.look || look || null,
		directionMode: directionMode || "full",
		palette: palette || "pmndre",
		format: format || "16:9-hd",
		fps: Number(fps || 60),
		width: probed?.width || compiled.width || null,
		height: probed?.height || compiled.height || null,
		durationSec: probed?.durationSec ?? compiled.durationSec ?? null,
		outputPath: finalOut,
		chaptersPath,
		gifPath: gifInfo?.path || null,
		gifBytes: gifInfo?.bytes || null,
		chapters,
		chaptersText,
		generatedAt: new Date().toISOString(),
	};
	writeAtomicJson(metaPath, meta);
	return meta;
}

function argValue(args, flag) {
	const i = args.indexOf(flag);
	return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}

function usage() {
	return `Usage:
  preview-next-compilation.mjs --state <pr-reels-state.json> --out <preview.mp4> [options]
  preview-next-compilation.mjs --list-pending-upgrades --state <pr-reels-state.json> [options]
  preview-next-compilation.mjs --cancel --lock <next-compilation.lock>
  preview-next-compilation.mjs --check-reuse --meta <preview.mp4.meta.json> --tag <vX.Y.Z> --prs <n1,n2,...> [options]
  preview-next-compilation.mjs --markdown --meta <preview.mp4.meta.json> --gif-url <url> --mp4-url <url> [--gist-url <url>]

Options (compile mode):
  --repo-dir <dir>         Git worktree directory (default: cwd)
  --ref <git-ref>          Target git ref for unreleased PRs (default: origin/next)
  --tag <vX.Y.Z>           Override predicted next release tag
  --social-state <path>    Optional release-social-state.json; prioritizes oldest queued pendingReleases tag before next draft
  --perf-db <path>         Optional reel-performance.json for fallback metadata
  --allow-preview          Compile fast preview (default 16:9 720p30, 16 samples) while unreleased reels await P2 max upgrades
  --lock <path>            Lockfile path for preemption (e.g. next-compilation.lock)
  --gif <path>             Preview GIF output path (default: <out-base>-preview.gif; pass --no-gif to skip)
  --meta <path>            Metadata JSON path (default: <out>.meta.json; also accepted by --list-pending-upgrades for nextAction)
  --direction <slug>       Override release art direction (e.g. swiss-flat/basalt)
  --look <slug>            Override shared look slug
  --direction-mode <mode>  full (default) | soft
  --palette <name>         Palette (default: pmndre)
  --format <preset>        Output format (default: 16:9-hd)
  --fps <n>                Output fps (default: 60)
  --transition <preset>    Transition override
  --da-samples <n>         Override Cycles samples when active direction provides a studio renderer
  --history <path>         History JSON for compile-release.mjs
  --brand-dir <dir>        Local @pmndre/brand override
  --date <label>           Intro date label (default: current UTC "mon YYYY")
  --json                   Print JSON summary`;
}

async function main() {
	const args = process.argv.slice(2);
	if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
		console.log(usage());
		process.exit(0);
	}

	// Internal detached worker mode (keeps Blender/ffmpeg in an isolated process group).
	if (args.includes("--internal-worker")) {
		const specPath = argValue(args, "--spec");
		if (!specPath) throw new Error("--internal-worker requires --spec <file>");
		const spec = JSON.parse(fs.readFileSync(specPath, "utf8"));
		const meta = await runWorkerCompile(spec);
		process.stdout.write(`${JSON.stringify(meta)}\n`);
		return;
	}

	if (args.includes("--cancel")) {
		const lockPath = argValue(args, "--lock");
		if (!lockPath) throw new Error("--cancel requires --lock <path>");
		const res = cancelPreviewCompilation(lockPath);
		console.log(JSON.stringify(res, null, 2));
		return;
	}

	if (args.includes("--check-reuse")) {
		const metaPath = argValue(args, "--meta");
		if (!metaPath) throw new Error("--check-reuse requires --meta <path>");
		const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, "utf8")) : null;
		const prsRaw = argValue(args, "--prs");
		const prs = prsRaw ? prsRaw.split(",").map((s) => Number(s.trim())).filter((n) => n > 0) : null;
		const statePath = argValue(args, "--state");
		const state = statePath && fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : null;
		const res = canReusePreviewCompilation(meta, {
			tag: argValue(args, "--tag"),
			prs,
			direction: argValue(args, "--direction"),
			look: argValue(args, "--look"),
			palette: argValue(args, "--palette"),
			format: argValue(args, "--format"),
			fps: argValue(args, "--fps") ? Number(argValue(args, "--fps")) : null,
			videoPath: argValue(args, "--video"),
			state,
			brandDir: argValue(args, "--brand-dir"),
		});
		console.log(JSON.stringify({ ...res, meta: res.reusable ? meta : null }, null, 2));
		process.exit(res.reusable ? 0 : 1);
	}

	if (args.includes("--markdown")) {
		const metaPath = argValue(args, "--meta");
		const gifUrl = argValue(args, "--gif-url");
		const mp4Url = argValue(args, "--mp4-url");
		if (!metaPath || !gifUrl || !mp4Url) {
			throw new Error("--markdown requires --meta, --gif-url, and --mp4-url");
		}
		const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
		console.log(
			formatCompilationPreviewMarkdown({
				meta,
				gifUrl,
				mp4Url,
				gistUrl: argValue(args, "--gist-url"),
			}),
		);
		return;
	}

	if (args.includes("--list-pending-upgrades")) {
		const statePath = argValue(args, "--state");
		if (!statePath) throw new Error("--list-pending-upgrades requires --state <path>");
		const repoDir = path.resolve(argValue(args, "--repo-dir") || process.cwd());
		const ref = argValue(args, "--ref") || "origin/next";
		const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
		const socialStatePath = argValue(args, "--social-state");
		const socialState = socialStatePath && fs.existsSync(socialStatePath)
			? JSON.parse(fs.readFileSync(socialStatePath, "utf8"))
			: null;
		const perfDbPath = argValue(args, "--perf-db");
		const perfDb = perfDbPath && fs.existsSync(perfDbPath) ? JSON.parse(fs.readFileSync(perfDbPath, "utf8")) : null;
		const metaPath = argValue(args, "--meta");
		const meta = metaPath && fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, "utf8")) : null;
		const brandDir = argValue(args, "--brand-dir") || null;
		const tags = listGitTags(repoDir);
		const target = resolveCompilationTarget({
			repoDir,
			tags,
			socialState,
			state,
			perfDb,
			explicitTag: argValue(args, "--tag"),
			ref,
		});
		const { tag, targetKind, latestStableTag, refSha, collected, pendingReleaseTags } = target;
		const status = evaluatePreviewCompilationStatus(meta, { tag, collected, brandDir });
		const pendingReleasePriority = resolvePendingReleasePriority({
			repoDir,
			tags,
			socialState,
			state,
			perfDb,
		});
		const pending = collected.clips
			.filter((c) => c.quality === "preview")
			.map((c) => ({
				prNumber: c.prNumber,
				title: c.title,
				quality: c.quality,
				localPath: c.localPath,
				mp4Url: c.mp4Url,
			}));
		console.log(
			JSON.stringify(
				{
					tag,
					targetKind,
					pendingReleaseTags,
					pendingReleasePriority,
					latestStableTag,
					refSha,
					clipsCount: collected.clips.length,
					pendingMaxUpgradePrs: collected.pendingMaxUpgradePrs,
					pending,
					...status,
				},
				null,
				2,
			),
		);
		return;
	}

	const statePath = argValue(args, "--state");
	const outPath = argValue(args, "--out");
	if (!statePath || !outPath) {
		throw new Error("Compile mode requires --state <path> and --out <path>");
	}

	const repoDir = path.resolve(argValue(args, "--repo-dir") || process.cwd());
	const ref = argValue(args, "--ref") || "origin/next";
	const lockPath = argValue(args, "--lock") ? path.resolve(argValue(args, "--lock")) : null;
	const allowPreview = args.includes("--allow-preview");
	const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
	const socialStatePath = argValue(args, "--social-state");
	const socialState = socialStatePath && fs.existsSync(socialStatePath)
		? JSON.parse(fs.readFileSync(socialStatePath, "utf8"))
		: null;
	const perfDbPath = argValue(args, "--perf-db");
	const perfDb = perfDbPath && fs.existsSync(perfDbPath) ? JSON.parse(fs.readFileSync(perfDbPath, "utf8")) : null;

	const tags = listGitTags(repoDir);
	const target = resolveCompilationTarget({
		repoDir,
		tags,
		socialState,
		state,
		perfDb,
		explicitTag: argValue(args, "--tag"),
		ref,
	});
	const { tag, targetKind, latestStableTag, refSha, collected, pendingReleaseTags } = target;

	if (collected.clips.length === 0) {
		const emptyResult = {
			compiled: false,
			reason: "no-unreleased-reels",
			tag,
			targetKind,
			pendingReleaseTags,
			latestStableTag,
			refSha,
			prs: [],
		};
		console.log(JSON.stringify(emptyResult, null, 2));
		return;
	}

	if (!allowPreview && collected.pendingMaxUpgradePrs.length > 0) {
		const deferredResult = {
			compiled: false,
			reason: "pending-max-upgrades",
			tag,
			targetKind,
			pendingReleaseTags,
			latestStableTag,
			refSha,
			prs: collected.clips.map((c) => c.prNumber),
			pendingMaxUpgradePrs: collected.pendingMaxUpgradePrs,
		};
		console.log(JSON.stringify(deferredResult, null, 2));
		return;
	}

	// If a previous rolling preview is still running on the same lock, cancel it first.
	if (lockPath) {
		cancelPreviewCompilation(lockPath);
	}

	const resolvedOut = path.resolve(outPath);
	const noGif = args.includes("--no-gif");
	const gifPath = noGif
		? null
		: path.resolve(argValue(args, "--gif") || resolvedOut.replace(/\.mp4$/i, "") + "-preview.gif");
	const metaPath = path.resolve(argValue(args, "--meta") || `${resolvedOut}.meta.json`);

	const isPreviewTierCompile = allowPreview && collected.pendingMaxUpgradePrs.length > 0;
	const defaultFormat = "16:9-hd";
	const defaultFps = isPreviewTierCompile ? 30 : 60;
	const defaultDaSamples = isPreviewTierCompile ? 16 : null;

	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), TMP_PREFIX));
	const specPath = path.join(tmpDir, "spec.json");
	const spec = {
		outPath: resolvedOut,
		gifPath,
		metaPath,
		tmpDir,
		tag,
		targetKind,
		latestStableTag,
		refSha,
		clips: collected.clips,
		direction: argValue(args, "--direction") || collected.direction || null,
		look: argValue(args, "--look") || collected.look || null,
		directionMode: argValue(args, "--direction-mode") || collected.directionMode || "full",
		palette: argValue(args, "--palette") || collected.palette || "pmndre",
		format: argValue(args, "--format") || defaultFormat,
		fps: Number(argValue(args, "--fps") || defaultFps),
		transition: argValue(args, "--transition") || null,
		daSamples: argValue(args, "--da-samples") != null ? Number(argValue(args, "--da-samples")) : defaultDaSamples,
		historyPaths: argValue(args, "--history") ? [argValue(args, "--history")] : [],
		brandDir: argValue(args, "--brand-dir") || null,
		date: argValue(args, "--date") || defaultMonthLabel(),
	};
	fs.writeFileSync(specPath, JSON.stringify(spec, null, 2), "utf8");

	const worker = spawn(process.execPath, [__filename, "--internal-worker", "--spec", specPath], {
		cwd: repoDir,
		detached: true,
		stdio: ["ignore", "pipe", "inherit"],
	});

	if (lockPath) {
		writeAtomicJson(lockPath, {
			pid: process.pid,
			workerPid: worker.pid,
			workerPgid: worker.pid,
			tmpDir,
			tag,
			prs: collected.clips.map((c) => c.prNumber),
			startedAt: new Date().toISOString(),
		});
	}

	let cleaned = false;
	const cleanup = (killWorker = false) => {
		if (cleaned) return;
		cleaned = true;
		if (killWorker && worker.pid && isPidAlive(worker.pid)) {
			try {
				process.kill(-worker.pid, "SIGTERM");
			} catch {
				try {
					process.kill(worker.pid, "SIGTERM");
				} catch {}
			}
		}
		safeRemoveTmpDir(tmpDir);
		if (lockPath) {
			try {
				const cur = JSON.parse(fs.readFileSync(lockPath, "utf8"));
				if (Number(cur?.pid) === process.pid) fs.unlinkSync(lockPath);
			} catch {}
		}
	};

	const onSignal = (sig) => {
		cleanup(true);
		process.exit(sig === "SIGINT" ? 130 : 143);
	};
	process.on("SIGTERM", onSignal);
	process.on("SIGINT", onSignal);

	let stdout = "";
	worker.stdout.on("data", (d) => {
		stdout += d.toString();
	});

	const exitCode = await new Promise((resolve) => {
		worker.on("exit", (code, sig) => {
			if (sig) resolve(143);
			else resolve(code ?? 1);
		});
		worker.on("error", () => resolve(1));
	});

	cleanup(false);
	process.off("SIGTERM", onSignal);
	process.off("SIGINT", onSignal);

	if (exitCode !== 0) {
		process.exit(exitCode);
	}

	const meta = JSON.parse(stdout.trim());
	console.log(JSON.stringify({ compiled: true, ...meta }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
	main().catch((err) => {
		console.error(err instanceof Error ? err.message : String(err));
		process.exit(1);
	});
}
