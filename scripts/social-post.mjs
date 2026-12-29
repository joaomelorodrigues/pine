#!/usr/bin/env node
// Automated X (threaded reels), LinkedIn (single compiled HD video), and YouTube (resumable 4K/HD upload with chapters) publisher for Pine releases.
//
// Zero external dependencies (Node built-ins + gh + ffmpeg). Credentials are loaded from
// ~/.config/pine-social/.env (or PINE_SOCIAL_ENV).
//
// Usage:
//   node scripts/social-post.mjs --extract --tag v0.87.0 [--repo pmndre/pine]
//   node scripts/social-post.mjs --contributors --tag v0.87.0 [--repo pmndre/pine] [--state state.json] [--contributors-csv contributors.csv] [--exclude login1,login2]
//   node scripts/social-post.mjs --plan plan.json [--platform x|linkedin|youtube|all] [--state state.json] [--fps 60] [--dry-run] [--allow-text-only] [--compiled-video precompiled.mp4] [--keep-compiled out.mp4] [--keep-youtube out-yt.mp4] [--compile-titles] [--compile-theme auto|dark|light] [--compile-da <slug|path>] [--compile-format auto|16:9|16:9-hd|16:9-4k|9:16|1:1|4:5|WxH] [--compile-palette auto|pmndre|<slug>] [--compile-harmony auto|aligned|analogous|expressive|split-complementary|complementary|complementary-full|triadic] [--compile-seed #rrggbb] [--compile-look <slug>] [--compile-scheme tonalSpot|neutral|...] [--compile-contrast 0.25] [--compile-brand-mode harmonized|locked] [--compile-transition fade|dip|pixel|wipe|cover|cut] [--compile-transition-sec 0.42] [--compile-history reel-performance.json]
//   node scripts/social-post.mjs --edit-linkedin <postUrn> (--text <text> | --text-file <path>) [--dry-run]
//   node scripts/social-post.mjs --comment-linkedin <postUrn> (--text <text> | --text-file <path>) [--author <urn>] [--dry-run]
//   node scripts/social-post.mjs --reply-x <tweetId> (--text <text> | --text-file <path>) [--dry-run]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { fetchPrsMedia, repoSlugOf } from "./changelog.mjs";
import {
	DEFAULT_LINKEDIN_VERSION,
	DEFAULT_UPLOAD_TIMEOUT_MS,
	linkedinFetch,
	loadSocialEnv,
	resolveLinkedinAuthorUrn,
	xFetch,
	youtubeFetch,
} from "./social-auth.mjs";
import {
	buildChapterList,
	compileReleaseVideo,
	formatChapterTimestamps,
} from "../.agents/skills/pr-reel/scripts/compile-release.mjs";

const X_CHUNK_BYTES = 4 * 1024 * 1024;
const X_TCO_URL_LEN = 23;
const X_MAX_CHARS = 280;
const MIN_VIDEO_BYTES = 1024;
const STABLE_TAG_RE = /^v\d+\.\d+\.\d+$/;

function loadState(statePath) {
	if (!statePath || !fs.existsSync(statePath)) return { version: 1, releases: {} };
	const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
	if (!parsed.releases || typeof parsed.releases !== "object") parsed.releases = {};
	return parsed;
}

function saveState(statePath, state) {
	if (!statePath) return;
	fs.mkdirSync(path.dirname(path.resolve(statePath)), { recursive: true });
	const tmp = `${statePath}.tmp`;
	fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`);
	fs.renameSync(tmp, statePath);
}

/**
 * Collects every PR number ever posted on a given platform across ALL releases in state.
 * Prevents reposting a PR even if it changes later or reappears in another release.
 * @param {{ releases?: Record<string, Record<string, unknown>> }} state
 * @param {"x" | "linkedin" | "youtube"} platform
 * @returns {Map<number, string>} map of prNumber -> releaseTag where it was posted
 */
function globalPostedPrs(state, platform) {
	const field =
		platform === "x"
			? "xPostedPrs"
			: platform === "linkedin"
				? "linkedinPostedPrs"
				: "youtubePostedPrs";
	/** @type {Map<number, string>} */
	const seen = new Map();
	for (const [relTag, entry] of Object.entries(state.releases || {})) {
		const list = Array.isArray(entry?.[field]) ? entry[field] : [];
		for (const n of list) {
			const num = Number(n);
			if (num > 0 && !seen.has(num)) seen.set(num, relTag);
		}
	}
	return seen;
}

function ghJsonWithRetry(args, { attempts = 4 } = {}) {
	let lastErr;
	for (let i = 0; i < attempts; i++) {
		try {
			const out = execFileSync("gh", args, {
				encoding: "utf8",
				stdio: ["ignore", "pipe", "pipe"],
				timeout: 30_000,
			});
			return JSON.parse(out);
		} catch (err) {
			lastErr = err;
			if (i + 1 < attempts) {
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200 * (i + 1));
			}
		}
	}
	throw lastErr;
}

/**
 * Computes approximate X character count (URLs count as 23 chars via t.co).
 * @param {string} text
 */
export function xWeightedLength(text) {
	const withoutUrls = text.replace(/https?:\/\/\S+/g, "x".repeat(X_TCO_URL_LEN));
	return [...withoutUrls].length;
}

/**
 * Extracts ordered PR numbers from a GitHub Release body (Visual highlights first, then body refs).
 * @param {string} body
 * @returns {number[]}
 */
export function releasePrNumbers(body) {
	const seen = new Set();
	const out = [];
	const push = (n) => {
		const num = Number(n);
		if (num > 0 && !seen.has(num)) {
			seen.add(num);
			out.push(num);
		}
	};
	for (const m of body.matchAll(/\/pull\/(\d+)\b/g)) push(m[1]);
	for (const m of body.matchAll(/\(#(\d+)\)/g)) push(m[1]);
	return out;
}

/**
 * Extracts release metadata and all `pr-reel` videos for a GitHub release tag.
 * @param {string} tag
 * @param {{ repo?: string; cwd?: string }} [opts]
 */
export function extractReleaseReels(tag, { repo, cwd = process.cwd() } = {}) {
	const slug = repo || repoSlugOf(cwd) || "pmndre/pine";
	const rel = ghJsonWithRetry([
		"release",
		"view",
		tag,
		"-R",
		slug,
		"--json",
		"tagName,name,url,body,publishedAt,isPrerelease,isDraft",
	]);
	const prNumbers = releasePrNumbers(rel.body || "");
	const prs = fetchPrsMedia(slug, prNumbers, { cwd, maxPrs: 100, attempts: 4 });

	/** @type {Array<{ prNumber: number; prTitle: string; prUrl: string; videoUrl: string; thumbUrl: string; alt: string }>} */
	const reels = [];
	for (const pr of prs) {
		for (const item of pr.media || []) {
			reels.push({
				prNumber: pr.number,
				prTitle: pr.title,
				prUrl: pr.url,
				videoUrl: item.videoUrl,
				thumbUrl: item.url,
				alt: item.alt,
			});
		}
	}

	return {
		repo: slug,
		tag: rel.tagName,
		name: rel.name,
		url: rel.url,
		publishedAt: rel.publishedAt,
		isPrerelease: Boolean(rel.isPrerelease),
		isDraft: Boolean(rel.isDraft),
		prNumbers,
		reels,
	};
}

/**
 * Downloads a remote file to disk with retry.
 * @param {string} url
 * @param {string} destPath
 * @param {{ attempts?: number }} [opts]
 */
async function downloadFile(url, destPath, { attempts = 4 } = {}) {
	let lastErr;
	for (let i = 0; i < attempts; i++) {
		try {
			const res = await fetch(url, { signal: AbortSignal.timeout(DEFAULT_UPLOAD_TIMEOUT_MS) });
			if (!res.ok || !res.body) {
				await res.body?.cancel();
				throw new Error(`HTTP ${res.status} downloading ${url}`);
			}
			const file = fs.createWriteStream(destPath);
			await pipeline(res.body, file);
			if (file.bytesWritten < MIN_VIDEO_BYTES) {
				throw new Error(`Downloaded file too small (${file.bytesWritten} bytes): ${url}`);
			}
			return destPath;
		} catch (err) {
			lastErr = err;
			if (i + 1 < attempts) await sleep(1500 * (i + 1));
		}
	}
	throw lastErr;
}

/**
 * Returns the companion chapters JSON path for a compiled video (`<videoPath>.chapters.json`).
 * @param {string} videoPath
 */
export function chaptersSidecarPath(videoPath) {
	return `${path.resolve(videoPath)}.chapters.json`;
}

/**
 * Writes a companion `<videoPath>.chapters.json` file when chapters exist.
 * @param {string} videoPath
 * @param {{ chapters?: Array<Record<string, unknown>>; chaptersText?: string }} [meta]
 * @returns {string | null}
 */
export function writeChaptersSidecar(videoPath, { chapters = [], chaptersText = "" } = {}) {
	const list = Array.isArray(chapters) ? chapters : [];
	const text = typeof chaptersText === "string" ? chaptersText : "";
	if (list.length === 0 && !text) return null;
	const sidecar = chaptersSidecarPath(videoPath);
	fs.mkdirSync(path.dirname(sidecar), { recursive: true });
	const tmp = `${sidecar}.tmp.${process.pid}`;
	fs.writeFileSync(tmp, `${JSON.stringify({ chapters: list, chaptersText: text }, null, 2)}\n`, "utf8");
	fs.renameSync(tmp, sidecar);
	return sidecar;
}

/**
 * Loads companion chapters metadata from `<videoPath>.chapters.json` if it exists.
 * @param {string} videoPath
 * @returns {{ chapters: Array<{ index: number; startSec: number; endSec: number; timestamp: string; title: string; prNumber: number | null }>; chaptersText: string }}
 */
export function readChaptersSidecar(videoPath) {
	const sidecar = chaptersSidecarPath(videoPath);
	if (!fs.existsSync(sidecar)) return { chapters: [], chaptersText: "" };
	let parsed;
	try {
		parsed = JSON.parse(fs.readFileSync(sidecar, "utf8"));
	} catch (err) {
		throw new Error(`Failed to parse chapters sidecar ${sidecar}: ${err instanceof Error ? err.message : String(err)}`);
	}
	const chapters = Array.isArray(parsed?.chapters) ? parsed.chapters : [];
	let chaptersText = typeof parsed?.chaptersText === "string" ? parsed.chaptersText : "";
	if (!chaptersText && chapters.length > 0) {
		chaptersText = formatChapterTimestamps(chapters);
	}
	return { chapters, chaptersText };
}

function saveKeepCompiled(srcPath, destPath, { chapters = [], chaptersText = "" } = {}) {
	const resolvedSrc = path.resolve(srcPath);
	const resolvedDest = path.resolve(destPath);
	fs.mkdirSync(path.dirname(resolvedDest), { recursive: true });
	if (resolvedSrc !== resolvedDest) {
		fs.copyFileSync(resolvedSrc, resolvedDest);
	}
	writeChaptersSidecar(resolvedDest, { chapters, chaptersText });
}

function isRemoteHttpUrl(source) {
	return /^https?:\/\//i.test(String(source));
}

function resolveLocalVideoPath(source) {
	const raw = String(source || "").trim();
	if (!raw) throw new Error("Local video path is empty");
	const localPath = raw.startsWith("file://") ? fileURLToPath(raw) : path.resolve(raw);
	if (!fs.existsSync(localPath)) {
		throw new Error(`Local video file not found: ${localPath}`);
	}
	const stat = fs.statSync(localPath);
	if (!stat.isFile()) {
		throw new Error(`Local video path is not a file: ${localPath}`);
	}
	if (stat.size < MIN_VIDEO_BYTES) {
		throw new Error(`Local video file too small (${stat.size} bytes, minimum ${MIN_VIDEO_BYTES}): ${localPath}`);
	}
	return localPath;
}

/**
 * Resolves either a local file path / `file://` URL directly (validating existence and size >= 1024 bytes)
 * or downloads an `http(s)://` video to `destPath`.
 * @param {string} source
 * @param {string} [destPath]
 * @returns {Promise<string>}
 */
export async function resolveLocalOrRemoteVideo(source, destPath) {
	const raw = String(source || "").trim();
	if (!raw) throw new Error("Video source is empty");
	if (!isRemoteHttpUrl(raw)) {
		return resolveLocalVideoPath(raw);
	}
	if (!destPath) {
		throw new Error(`Destination path is required to download remote video: ${raw}`);
	}
	return downloadFile(raw, destPath);
}

/**
 * Validates a precompiled local video file and loads its companion `<path>.chapters.json` if present.
 * @param {string} source
 */
export function loadCompiledVideo(source) {
	const resolvedPath = resolveLocalVideoPath(source);
	const { chapters, chaptersText } = readChaptersSidecar(resolvedPath);
	return { path: resolvedPath, chapters, chaptersText };
}

/**
 * Probes video duration in seconds via ffprobe.
 * @param {string} videoPath
 */
function probeDurationSec(videoPath) {
	try {
		const out = execFileSync(
			"ffprobe",
			["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", videoPath],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		).trim();
		const n = Number(out);
		return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
	} catch {
		return null;
	}
}

/**
 * Probes the first video stream's codec and pixel format via ffprobe.
 * @param {string} videoPath
 * @returns {{ codecName: string; pixFmt: string } | null}
 */
export function probeVideoCodec(videoPath) {
	try {
		const out = execFileSync(
			"ffprobe",
			[
				"-v",
				"error",
				"-select_streams",
				"v:0",
				"-show_entries",
				"stream=codec_name,pix_fmt",
				"-of",
				"csv=p=0",
				videoPath,
			],
			{ encoding: "utf8", timeout: 15_000 },
		).trim();
		const [codecName = "", pixFmt = ""] = out.split(",");
		return codecName ? { codecName: codecName.trim().toLowerCase(), pixFmt: pixFmt.trim().toLowerCase() } : null;
	} catch {
		return null;
	}
}

/**
 * Ensures a video file is 8-bit H.264 (`yuv420p`, BT.709) for platforms whose upload APIs
 * require H.264 (X and LinkedIn). Returns the original path unchanged when already H.264 8-bit;
 * otherwise transcodes from the clean master (e.g. 10-bit HEVC `crf 8`) once into `tmpDir`.
 *
 * @param {string} videoPath
 * @param {{ tmpDir?: string | null; maxBitrateMbps?: number }} [opts]
 * @returns {{ path: string; transcoded: boolean; cleanupDir: string | null }}
 */
export function ensureH264UploadCopy(videoPath, { tmpDir = null, maxBitrateMbps = 20 } = {}) {
	const info = probeVideoCodec(videoPath);
	if (info && info.codecName === "h264" && info.pixFmt === "yuv420p") {
		return { path: videoPath, transcoded: false, cleanupDir: null };
	}
	const ownedDir = tmpDir ? null : fs.mkdtempSync(path.join(os.tmpdir(), "pine-social-h264-"));
	const dir = tmpDir || ownedDir;
	fs.mkdirSync(dir, { recursive: true });
	const base = path.basename(videoPath, path.extname(videoPath));
	const outPath = path.join(dir, `${base}.h264.mp4`);
	const maxRate = `${Math.max(4, Math.round(maxBitrateMbps))}M`;
	const bufSize = `${Math.max(8, Math.round(maxBitrateMbps * 2))}M`;
	execFileSync(
		"ffmpeg",
		[
			"-y",
			"-loglevel",
			"error",
			"-i",
			videoPath,
			"-vf",
			"scale=out_color_matrix=bt709:out_range=tv:flags=spline+accurate_rnd+full_chroma_int,format=yuv420p",
			"-c:v",
			"libx264",
			"-preset",
			"slow",
			"-tune",
			"grain",
			"-crf",
			"14",
			"-maxrate",
			maxRate,
			"-bufsize",
			bufSize,
			"-pix_fmt",
			"yuv420p",
			"-colorspace",
			"bt709",
			"-color_primaries",
			"bt709",
			"-color_trc",
			"bt709",
			"-color_range",
			"tv",
			"-c:a",
			"aac",
			"-b:a",
			"192k",
			"-ar",
			"48000",
			"-ac",
			"2",
			"-movflags",
			"+faststart+write_colr",
			outPath,
		],
		{ stdio: ["ignore", "pipe", "pipe"], timeout: 600_000 },
	);
	return { path: outPath, transcoded: true, cleanupDir: ownedDir };
}

/**
 * Compiles one or more MP4 reels into a single 1080p H.264 BT.709 MP4 (default 60 fps).
 * Used as fallback when titled compilation (`compileReleaseVideo`) is disabled.
 * @param {string[]} inputPaths
 * @param {string} outputPath
 * @param {{ fps?: number }} [opts]
 */
export function compileVideos(inputPaths, outputPath, { fps = 60 } = {}) {
	if (inputPaths.length === 0) throw new Error("compileVideos: no inputs");
	const targetFps = Number(fps);
	if (!Number.isFinite(targetFps) || targetFps <= 0) {
		throw new Error(`compileVideos: invalid fps "${fps}"`);
	}
	if (inputPaths.length === 1) {
		fs.copyFileSync(inputPaths[0], outputPath);
		return outputPath;
	}
	const args = ["-y", "-loglevel", "error"];
	for (const p of inputPaths) args.push("-i", p);
	const filters = inputPaths.map(
		(_, i) =>
			`[${i}:v]fps=${targetFps},scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,` +
			`pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=#0b0c0f,` +
			`scale=out_color_matrix=bt709:out_range=tv:flags=spline+accurate_rnd+full_chroma_int,` +
			`setsar=1,format=yuv420p[v${i}]`,
	);
	const concatInputs = inputPaths.map((_, i) => `[v${i}]`).join("");
	const filterComplex = `${filters.join(";")};${concatInputs}concat=n=${inputPaths.length}:v=1:a=0[vout]`;
	args.push(
		"-filter_complex",
		filterComplex,
		"-map",
		"[vout]",
		"-an",
		"-c:v",
		"libx264",
		"-preset",
		"slow",
		"-tune",
		"grain",
		"-crf",
		"14",
		"-pix_fmt",
		"yuv420p",
		"-colorspace",
		"bt709",
		"-color_primaries",
		"bt709",
		"-color_trc",
		"bt709",
		"-color_range",
		"tv",
		"-movflags",
		"+faststart+write_colr",
		outputPath,
	);
	execFileSync("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"], timeout: 300_000 });
	return outputPath;
}

/**
 * Expands an optional `{{CHAPTERS}}` placeholder in post copy using compiled chapter timestamps.
 * When `maxChars` is provided (e.g. X's 280 weighted-char limit) and the expanded text would
 * exceed the limit, strips the placeholder cleanly instead of failing length validation.
 *
 * @param {string} text
 * @param {string} chaptersText
 * @param {{ maxChars?: number | null; lengthFn?: ((s: string) => number) | null }} [opts]
 * @returns {string}
 */
export function expandChaptersPlaceholder(text, chaptersText, { maxChars = null, lengthFn = null } = {}) {
	if (!text || !text.includes("{{CHAPTERS}}")) return text;
	const strip = (s) =>
		s
			.replace(/\n?[ \t]*\{\{CHAPTERS\}\}[ \t]*\n?/g, (match) => (match.startsWith("\n") && match.endsWith("\n") ? "\n" : ""))
			.replace(/\n{3,}/g, "\n\n")
			.trim();
	const trimmedChapters = String(chaptersText || "").trim();
	if (!trimmedChapters) return strip(text);
	const expanded = text.replace(/\{\{CHAPTERS\}\}/g, trimmedChapters);
	if (maxChars != null) {
		const len = lengthFn ? lengthFn(expanded) : [...expanded].length;
		if (len > maxChars) return strip(text);
	}
	return expanded;
}

/**
 * Downloads (deduplicated per URL) and compiles one or more MP4 URLs into a single MP4 path,
 * reusing already-compiled files when X and LinkedIn share the exact same reel sequence.
 * When `isCompilation` and `compileOpts?.titles` are enabled, renders Pine brand intro,
 * per-feature intertitles, outro, pure cross-fade transitions, and embedded MP4 chapters.
 *
 * @param {string[]} urls
 * @param {{ tmpDir: string; urlCache: Map<string, string>; compiledCache: Map<string, { path: string; chapters: Array<{ index: number; startSec: number; endSec: number; timestamp: string; title: string; prNumber: number | null }>; chaptersText: string }>; fps?: number; isCompilation?: boolean; compileOpts?: { titles?: boolean; theme?: string; format?: string; tag?: string; summary?: string; date?: string; surfaces?: string; transition?: string; transitionSec?: number | null; fadeSec?: number; introSec?: number; cardSec?: number; outroSec?: number; palette?: string; harmony?: string; seed?: string | null; secondary?: string | null; neutral?: string | null; neutralVariant?: string | null; tertiary?: string | null; look?: string | null; history?: string | null; fromMedia?: string | null; scheme?: string | null; contrast?: number; colorMatch?: boolean; brandMode?: string; brandDir?: string | null; items?: Array<{ videoUrl?: string; title?: string; subtitle?: string; kicker?: string; prNumber?: number; device?: string; surface?: string }> } | null }} ctx
 * @returns {Promise<{ path: string; chapters: Array<{ index: number; startSec: number; endSec: number; timestamp: string; title: string; prNumber: number | null }>; chaptersText: string }>}
 */
async function resolveVideoMedia(
	urls,
	{ tmpDir, urlCache, compiledCache, fps = 60, isCompilation = false, compileOpts = null, compiledVideo = null },
) {
	const clean = urls.filter(Boolean);
	if (clean.length === 0) return { path: "", chapters: [], chaptersText: "" };
	if (isCompilation && compiledVideo?.path) {
		return {
			path: compiledVideo.path,
			chapters: compiledVideo.chapters || [],
			chaptersText: compiledVideo.chaptersText || "",
		};
	}
	/** @type {string[]} */
	const clipPaths = [];
	for (const source of clean) {
		let localPath = urlCache.get(source);
		if (!localPath) {
			const destPath = path.join(tmpDir, `clip-${urlCache.size + 1}.mp4`);
			localPath = await resolveLocalOrRemoteVideo(source, destPath);
			urlCache.set(source, localPath);
		}
		clipPaths.push(localPath);
	}
	const useTitles = Boolean(isCompilation && compileOpts?.titles);
	if (!useTitles && clipPaths.length === 1) {
		const sidecar = readChaptersSidecar(clipPaths[0]);
		return { path: clipPaths[0], chapters: sidecar.chapters, chaptersText: sidecar.chaptersText };
	}
	const cacheSig = useTitles
		? [
				"titled",
				compileOpts.theme || "auto",
				compileOpts.format || "auto",
				compileOpts.palette || (compileOpts.seed || compileOpts.fromMedia ? "auto" : "pmndre"),
				compileOpts.harmony || "auto",
				compileOpts.seed || "",
				compileOpts.look || "",
				compileOpts.scheme || "",
				compileOpts.contrast ?? 0.25,
				compileOpts.brandMode || "harmonized",
				compileOpts.transition || "fade",
				compileOpts.transitionSec ?? compileOpts.fadeSec ?? "",
			].join(":")
		: "raw";
	const cacheKey = `${fps}\n${cacheSig}\n${clean.join("\n")}`;
	let entry = compiledCache.get(cacheKey);
	if (!entry) {
		const compiled = path.join(tmpDir, `compiled-${compiledCache.size + 1}.mp4`);
		let chapters = [];
		let chaptersText = "";
		if (useTitles) {
			const itemsByUrl = new Map(
				(compileOpts.items || []).filter((it) => it?.videoUrl).map((it) => [it.videoUrl, it]),
			);
			const clips = clean.map((url, idx) => {
				const meta = itemsByUrl.get(url) || compileOpts.items?.[idx] || {};
				return {
					path: clipPaths[idx],
					title: meta.cardTitle || meta.title || meta.prTitle || `feature ${idx + 1}`,
					subtitle: meta.cardSubtitle ?? meta.subtitle ?? "",
					kicker: meta.cardKicker || meta.kicker || meta.surface || "",
					prNumber: meta.prNumber,
					device: meta.device || "",
					surface: meta.surface || "",
				};
			});
			const compiledMeta = await compileReleaseVideo({
				clips,
				outputPath: compiled,
				tag: compileOpts.tag || "",
				summary: compileOpts.summary || "",
				date: compileOpts.date,
				surfaces: compileOpts.surfaces,
				theme: compileOpts.theme || "auto",
				da: compileOpts.direction || compileOpts.da || null,
				daMode: compileOpts.directionMode || compileOpts.daMode || "full",
				format: compileOpts.format || "auto",
				fps,
				transition: compileOpts.transition || null,
				transitionSec: compileOpts.transitionSec ?? null,
				fadeSec: compileOpts.fadeSec ?? 0.42,
				introSec: compileOpts.introSec,
				cardSec: compileOpts.cardSec ?? "auto",
				outroSec: compileOpts.outroSec,
				palette: compileOpts.palette ?? null,
				harmony: compileOpts.harmony || "auto",
				seed: compileOpts.seed || null,
				secondary: compileOpts.secondary || null,
				neutral: compileOpts.neutral || null,
				neutralVariant: compileOpts.neutralVariant || null,
				tertiary: compileOpts.tertiary || null,
				look: compileOpts.look || null,
				historyPaths: compileOpts.history
					? (Array.isArray(compileOpts.history) ? compileOpts.history : [compileOpts.history])
					: [],
				fromMedia: compileOpts.fromMedia || null,
				scheme: compileOpts.scheme || null,
				contrast: compileOpts.contrast ?? 0.25,
				colorMatch: Boolean(compileOpts.colorMatch),
				brandMode: compileOpts.brandMode || null,
				titles: true,
				brandDir: compileOpts.brandDir || process.env.PINE_BRAND_DIR || null,
			});
			chapters = compiledMeta.chapters || [];
			chaptersText = compiledMeta.chaptersText || "";
		} else {
			compileVideos(clipPaths, compiled, { fps });
			if (compileOpts?.items?.length) {
				const itemsByUrl = new Map(
					compileOpts.items.filter((it) => it?.videoUrl).map((it) => [it.videoUrl, it]),
				);
				const segs = [];
				const offsets = [];
				let cursor = 0;
				for (let idx = 0; idx < clipPaths.length; idx++) {
					const dur = probeDurationSec(clipPaths[idx]) ?? 0;
					const meta = itemsByUrl.get(clean[idx]) || compileOpts.items[idx] || {};
					offsets.push(cursor);
					segs.push({
						durationSec: dur,
						chapterTitle: meta.cardTitle || meta.title || meta.prTitle || `feature ${idx + 1}`,
						prNumber: meta.prNumber ?? null,
					});
					cursor += dur;
				}
				chapters = buildChapterList(segs, offsets, cursor);
				chaptersText = formatChapterTimestamps(chapters);
			}
		}
		entry = { path: compiled, chapters, chaptersText };
		compiledCache.set(cacheKey, entry);
	}
	return entry;
}

const X_RETRY_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

/**
 * Formats an error including nested `cause` code/message (e.g. undici `fetch failed` -> `ECONNRESET`).
 * @param {unknown} err
 */
export function formatErrorWithCause(err) {
	if (!(err instanceof Error)) return String(err);
	const parts = [err.message || err.name];
	let cur = /** @type {any} */ (err).cause;
	let depth = 0;
	while (cur && depth < 3) {
		depth++;
		const code = typeof cur === "object" && "code" in cur && cur.code ? String(cur.code) : "";
		const msg = cur instanceof Error ? cur.message : typeof cur === "object" && "message" in cur && cur.message ? String(cur.message) : typeof cur === "string" ? cur : "";
		const detail = [code, msg && msg !== code ? msg : ""].filter(Boolean).join(": ");
		if (detail && !parts.includes(detail)) parts.push(detail);
		cur = typeof cur === "object" && "cause" in cur ? cur.cause : null;
	}
	return parts.length > 1 ? `${parts[0]} (${parts.slice(1).join(" -> ")})` : parts[0];
}

/**
 * Retries idempotent X API requests (media upload/status only — never POST /2/tweets) on
 * transient network errors or retryable HTTP statuses (408/429/5xx).
 * `makeInit` is called per attempt so FormData bodies and OAuth nonces are always fresh.
 * @param {string} url
 * @param {() => Record<string, any>} makeInit
 * @param {{ attempts?: number; baseDelayMs?: number; label?: string }} [opts]
 */
async function xFetchWithRetry(url, makeInit, { attempts = 4, baseDelayMs = 1500, label = "X request" } = {}) {
	for (let attempt = 0; attempt < attempts; attempt++) {
		try {
			const res = await xFetch(url, makeInit());
			if (X_RETRY_STATUSES.has(res.status) && attempt + 1 < attempts) {
				const retryAfter = Number(res.headers?.get?.("retry-after"));
				const delayMs =
					Number.isFinite(retryAfter) && retryAfter > 0
						? Math.min(30_000, retryAfter * 1000)
						: baseDelayMs * 2 ** attempt;
				await res.body?.cancel();
				if (delayMs > 0) await sleep(delayMs);
				continue;
			}
			return res;
		} catch (err) {
			if (attempt + 1 < attempts) {
				const delayMs = baseDelayMs * 2 ** attempt;
				if (delayMs > 0) await sleep(delayMs);
				continue;
			}
			throw new Error(`${label} failed after ${attempts} attempts: ${formatErrorWithCause(err)}`, {
				cause: err,
			});
		}
	}
	throw new Error(`${label} failed after ${attempts} attempts`);
}

async function appendXVideo(data, mediaId, env, legacyUrl, { retryBaseDelayMs = 1500 } = {}) {
	const url = legacyUrl ?? `https://api.x.com/2/media/upload/${encodeURIComponent(mediaId)}/append`;
	const version = legacyUrl ? "v1.1" : "v2";
	for (let offset = 0, index = 0; offset < data.size; offset += X_CHUNK_BYTES, index++) {
		const chunkBytes = new Uint8Array(await data.slice(offset, offset + X_CHUNK_BYTES).arrayBuffer());
		const res = await xFetchWithRetry(
			url,
			() => {
				const form = new FormData();
				if (legacyUrl) {
					form.append("command", "APPEND");
					form.append("media_id", mediaId);
				}
				form.append("segment_index", String(index));
				form.append("media", new Blob([chunkBytes], { type: "video/mp4" }), `chunk-${index}.mp4`);
				return { env, method: "POST", body: form, timeoutMs: DEFAULT_UPLOAD_TIMEOUT_MS };
			},
			{
				attempts: 4,
				baseDelayMs: retryBaseDelayMs,
				label: `X ${version} media append segment ${index}`,
			},
		);
		if (!res.ok) throw new Error(`X ${version} media append segment ${index} failed (${res.status}): ${await res.text()}`);
		await res.body?.cancel();
	}
}

async function waitForXVideo(mediaId, info, env, legacyUrl, { retryBaseDelayMs = 1500 } = {}) {
	const url = legacyUrl ?? "https://api.x.com/2/media/upload";
	const version = legacyUrl ? "v1.1" : "v2";
	for (let i = 0; info?.state === "pending" || info?.state === "in_progress"; i++) {
		if (i >= 60) throw new Error("Timed out waiting for X to process the video.");
		const waitSec = Math.max(2, Math.min(20, Number(info.check_after_secs) || 3));
		await sleep(waitSec * 1000);
		const res = await xFetchWithRetry(
			`${url}?command=STATUS&media_id=${encodeURIComponent(mediaId)}`,
			() => ({ env }),
			{ attempts: 3, baseDelayMs: retryBaseDelayMs, label: `X ${version} media status` },
		);
		const json = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(`X ${version} media status failed (${res.status}): ${JSON.stringify(json)}`);
		info = json?.data?.processing_info ?? json?.processing_info;
	}
	if (info?.state === "failed") throw new Error(`X ${version} media processing failed: ${JSON.stringify(info)}`);
	return mediaId;
}

/**
 * Uploads an MP4 video to X using v2 chunked media upload, falling back to v1.1 if needed.
 * @param {string} videoPath
 * @param {Record<string, string>} env
 * @param {{ retryBaseDelayMs?: number }} [opts]
 * @returns {Promise<string>} media_id_string
 */
async function uploadVideoToX(videoPath, env, { retryBaseDelayMs = 1500 } = {}) {
	const prepared = ensureH264UploadCopy(videoPath, { maxBitrateMbps: 20 });
	try {
		const data = await fs.openAsBlob(prepared.path);
		const totalBytes = data.size;

		// Attempt 1: X API v2 chunked media upload
		const initRes = await xFetchWithRetry(
			"https://api.x.com/2/media/upload/initialize",
			() => ({
				env,
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					media_type: "video/mp4",
					total_bytes: totalBytes,
					media_category: "tweet_video",
				}),
			}),
			{ attempts: 3, baseDelayMs: retryBaseDelayMs, label: "X v2 media initialize" },
		);

		if (initRes.ok) {
			const initJson = await initRes.json();
			const mediaId = String(initJson?.data?.id || initJson?.media_id_string || "");
			if (!mediaId) throw new Error(`X v2 media initialize returned no id: ${JSON.stringify(initJson)}`);

			await appendXVideo(data, mediaId, env, undefined, { retryBaseDelayMs });

			const finRes = await xFetchWithRetry(
				`https://api.x.com/2/media/upload/${encodeURIComponent(mediaId)}/finalize`,
				() => ({
					env,
					method: "POST",
					timeoutMs: DEFAULT_UPLOAD_TIMEOUT_MS,
				}),
				{ attempts: 3, baseDelayMs: retryBaseDelayMs, label: "X v2 media finalize" },
			);
			const finJson = await finRes.json().catch(() => ({}));
			if (!finRes.ok) {
				throw new Error(`X v2 media finalize failed (${finRes.status}): ${JSON.stringify(finJson)}`);
			}

			return await waitForXVideo(mediaId, finJson?.data?.processing_info ?? finJson?.processing_info, env, undefined, {
				retryBaseDelayMs,
			});
		}

		// Only fall back to v1.1 on 404/405/410; surface auth/billing errors immediately.
		if (![404, 405, 410].includes(initRes.status)) {
			const errText = await initRes.text();
			throw new Error(`X media initialize failed (${initRes.status}): ${errText}`);
		}

		await initRes.body?.cancel();
		// Attempt 2: legacy v1.1 chunked upload
		const v1Url = "https://upload.twitter.com/1.1/media/upload.json";
		const initParams = {
			command: "INIT",
			total_bytes: String(totalBytes),
			media_type: "video/mp4",
			media_category: "tweet_video",
		};
		const v1InitRes = await xFetchWithRetry(
			v1Url,
			() => ({
				env,
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				formParams: initParams,
				body: new URLSearchParams(initParams),
			}),
			{ attempts: 3, baseDelayMs: retryBaseDelayMs, label: "X v1.1 INIT" },
		);
		const v1InitJson = await v1InitRes.json().catch(() => ({}));
		if (!v1InitRes.ok || !v1InitJson.media_id_string) {
			throw new Error(`X v1.1 INIT failed (${v1InitRes.status}): ${JSON.stringify(v1InitJson)}`);
		}
		const mediaId = String(v1InitJson.media_id_string);

		await appendXVideo(data, mediaId, env, v1Url, { retryBaseDelayMs });

		const finParams = { command: "FINALIZE", media_id: mediaId };
		const v1FinRes = await xFetchWithRetry(
			v1Url,
			() => ({
				env,
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				formParams: finParams,
				body: new URLSearchParams(finParams),
				timeoutMs: DEFAULT_UPLOAD_TIMEOUT_MS,
			}),
			{ attempts: 3, baseDelayMs: retryBaseDelayMs, label: "X v1.1 FINALIZE" },
		);
		const v1FinJson = await v1FinRes.json().catch(() => ({}));
		if (!v1FinRes.ok) {
			throw new Error(`X v1.1 FINALIZE failed (${v1FinRes.status}): ${JSON.stringify(v1FinJson)}`);
		}

		return await waitForXVideo(mediaId, v1FinJson.processing_info, env, v1Url, { retryBaseDelayMs });
	} finally {
		if (prepared.cleanupDir) {
			fs.rmSync(prepared.cleanupDir, { recursive: true, force: true });
		}
	}
}

/**
 * Records a single published X tweet into `relState` incrementally so an interruption mid-thread
 * never loses already-published tweets or creates duplicates on retry.
 * @param {Record<string, any> | null} relState
 * @param {{ tweetId: string; url: string; prNumber: number | null; index: number; isRoot: boolean }} event
 * @param {{ replyToId?: string | null }} [opts]
 */
export function recordXPostedTweet(relState, { tweetId, url, prNumber, isRoot }, { replyToId = null } = {}) {
	if (!relState) return;
	if (!relState.xRootTweetId) {
		relState.xRootTweetId = isRoot ? tweetId : replyToId || tweetId;
	}
	relState.xLastTweetId = tweetId;
	relState.xUrls = [...new Set([...(relState.xUrls || []), url])];
	if (prNumber) {
		relState.xPostedPrs = [...new Set([...(relState.xPostedPrs || []), prNumber])];
	}
	relState.xUpdatedAt = new Date().toISOString();
}

/**
 * Posts a thread (or appends to an existing thread via replyToId) on X.
 * Supports `videoPath` (local video), single `videoUrl` (per-PR reply), or `videoUrls` (compiled multi-reel lead video).
 * @param {{ replyToId?: string | null; posts: Array<{ text: string; videoPath?: string; videoUrl?: string; videoUrls?: string[]; prNumber?: number }> }} xPlan
 * @param {{ env: Record<string, string>; tmpDir: string; dryRun: boolean; keepCompiled?: string | null; urlCache?: Map<string, string>; compiledCache?: Map<string, any>; fps?: number; compileOpts?: any; compiledVideo?: { path: string; chapters: any[]; chaptersText: string } | null; onTweetPosted?: ((event: { tweetId: string; url: string; prNumber: number | null; index: number; isRoot: boolean }) => void | Promise<void>) | null; tweetDelayMs?: number; uploadRetryDelayMs?: number }} opts
 */
async function postToX(
	xPlan,
	{
		env,
		tmpDir,
		dryRun,
		keepCompiled = null,
		urlCache = new Map(),
		compiledCache = new Map(),
		fps = 60,
		compileOpts = null,
		compiledVideo = null,
		onTweetPosted = null,
		tweetDelayMs = 1500,
		uploadRetryDelayMs = 1500,
	},
) {
	const posts = xPlan?.posts || [];
	if (posts.length === 0) return { skipped: true, reason: "no x posts in plan" };

	/** @type {string[]} */
	const downloadedPaths = [];
	/** @type {number[]} */
	const clipCounts = [];
	/** @type {Array<{ chapters: Array<Record<string, unknown>>; chaptersText: string }>} */
	const mediaChapters = [];
	for (let i = 0; i < posts.length; i++) {
		const hasVideoPath = Boolean(posts[i].videoPath);
		const isCompilation = !hasVideoPath && Array.isArray(posts[i].videoUrls) && posts[i].videoUrls.length > 0;
		const sources = hasVideoPath
			? [posts[i].videoPath]
			: isCompilation
				? posts[i].videoUrls
				: posts[i].videoUrl
					? [posts[i].videoUrl]
					: [];
		clipCounts.push(sources.length);
		if (sources.length === 0) {
			downloadedPaths.push("");
			mediaChapters.push({ chapters: [], chaptersText: "" });
			continue;
		}
		const resolved = await resolveVideoMedia(sources, {
			tmpDir,
			urlCache,
			compiledCache,
			fps,
			isCompilation,
			compileOpts,
			compiledVideo,
		});
		if (isCompilation && keepCompiled && resolved.path) {
			saveKeepCompiled(resolved.path, keepCompiled, resolved);
		}
		downloadedPaths.push(resolved.path);
		mediaChapters.push({ chapters: resolved.chapters, chaptersText: resolved.chaptersText });
	}

	const resolvedTexts = posts.map((p, i) =>
		expandChaptersPlaceholder(p.text, mediaChapters[i].chaptersText, {
			maxChars: X_MAX_CHARS,
			lengthFn: xWeightedLength,
		}),
	);

	for (let i = 0; i < resolvedTexts.length; i++) {
		const len = xWeightedLength(resolvedTexts[i]);
		if (len > X_MAX_CHARS) {
			throw new Error(`X post #${i + 1} exceeds ${X_MAX_CHARS} weighted chars (${len}): ${resolvedTexts[i]}`);
		}
	}

	if (dryRun) {
		return {
			dryRun: true,
			replyToId: xPlan.replyToId || null,
			posts: posts.map((p, i) => ({
				index: i + 1,
				prNumber: p.prNumber ?? null,
				chars: xWeightedLength(resolvedTexts[i]),
				text: resolvedTexts[i],
				clipCount: clipCounts[i],
				videoPath: downloadedPaths[i] || null,
				videoBytes: downloadedPaths[i] ? fs.statSync(downloadedPaths[i]).size : 0,
				durationSec: downloadedPaths[i] ? probeDurationSec(downloadedPaths[i]) : null,
				...(mediaChapters[i].chapters.length > 0
					? { chapters: mediaChapters[i].chapters, chaptersText: mediaChapters[i].chaptersText }
					: {}),
			})),
		};
	}

	/** @type {string[]} */
	const tweetIds = [];
	/** @type {string[]} */
	const urls = [];
	/** @type {number[]} */
	const postedPrs = [];
	let prevId = xPlan.replyToId || null;

	try {
		for (let i = 0; i < posts.length; i++) {
			const post = posts[i];
			let mediaId = null;
			if (downloadedPaths[i]) {
				mediaId = await uploadVideoToX(downloadedPaths[i], env, { retryBaseDelayMs: uploadRetryDelayMs });
			}
			/** @type {Record<string, unknown>} */
			const body = { text: resolvedTexts[i] };
			if (mediaId) body.media = { media_ids: [mediaId] };
			if (prevId) body.reply = { in_reply_to_tweet_id: String(prevId) };

			const res = await xFetch("https://api.x.com/2/tweets", {
				env,
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			const json = await res.json().catch(() => ({}));
			if (!res.ok || !json?.data?.id) {
				throw new Error(`X POST /2/tweets failed on item ${i + 1} (${res.status}): ${JSON.stringify(json)}`);
			}
			const id = String(json.data.id);
			const url = `https://x.com/i/status/${id}`;
			const isRoot = !xPlan.replyToId && i === 0;
			tweetIds.push(id);
			urls.push(url);
			if (post.prNumber) postedPrs.push(post.prNumber);
			prevId = id;
			if (typeof onTweetPosted === "function") {
				await onTweetPosted({
					tweetId: id,
					url,
					prNumber: post.prNumber ?? null,
					index: i,
					isRoot,
				});
			}
			if (i + 1 < posts.length && tweetDelayMs > 0) await sleep(tweetDelayMs);
		}
		return {
			ok: true,
			rootTweetId: xPlan.replyToId || tweetIds[0] || null,
			lastTweetId: tweetIds[tweetIds.length - 1] || null,
			tweetIds,
			urls,
			postedPrs,
		};
	} catch (err) {
		return {
			ok: false,
			rootTweetId: xPlan.replyToId || tweetIds[0] || null,
			lastTweetId: tweetIds[tweetIds.length - 1] || null,
			tweetIds,
			urls,
			postedPrs,
			error: formatErrorWithCause(err),
		};
	}
}

/**
 * Generates candidate LinkedIn YYYYMM API versions (configured first, then recent active months).
 * @param {Record<string, string>} env
 */
function candidateLinkedinVersions(env) {
	const set = new Set();
	if (env.LINKEDIN_API_VERSION) set.add(env.LINKEDIN_API_VERSION);
	// Generate YYYYMM going back from current date in 1-month steps (up to 11 months)
	const now = new Date();
	for (let back = 1; back <= 11; back++) {
		const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
		const ym = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
		set.add(ym);
	}
	set.add(DEFAULT_LINKEDIN_VERSION);
	return [...set];
}

/**
 * Calls a LinkedIn REST endpoint, auto-negotiating the active Linkedin-Version header if needed.
 * @param {string} url
 * @param {RequestInit} init
 * @param {{ env: Record<string, string>; versionBox: { version?: string } }} ctx
 */
async function linkedinRest(url, init, ctx) {
	const versions = ctx.versionBox.version ? [ctx.versionBox.version] : candidateLinkedinVersions(ctx.env);
	let lastRes = null;
	let lastText = "";
	for (const ver of versions) {
		const res = await linkedinFetch(url, { ...init, env: ctx.env, rest: true, linkedinVersion: ver });
		if (res.status === 426 || res.status === 400) {
			const txt = await res.clone().text();
			if (txt.includes("NONEXISTENT_VERSION") || txt.includes("INVALID_VERSION") || txt.includes("Version")) {
				lastRes = res;
				lastText = txt;
				continue;
			}
		}
		ctx.versionBox.version = ver;
		return res;
	}
	throw new Error(`LinkedIn REST version negotiation failed (${lastRes?.status}): ${lastText}`);
}

/**
 * Retries an idempotent fetch operation on transient network errors or retryable HTTP statuses
 * (408/429/5xx). Never use for non-idempotent post creation endpoints.
 * @param {() => Promise<Response>} run
 * @param {{ attempts?: number; baseDelayMs?: number; label?: string }} [opts]
 * @returns {Promise<Response>}
 */
async function retryTransientResponse(run, { attempts = 4, baseDelayMs = 1500, label = "HTTP request" } = {}) {
	for (let attempt = 0; attempt < attempts; attempt++) {
		try {
			const res = await run();
			if (X_RETRY_STATUSES.has(res.status) && attempt + 1 < attempts) {
				const retryAfter = Number(res.headers?.get?.("retry-after"));
				const delayMs =
					Number.isFinite(retryAfter) && retryAfter > 0
						? Math.min(30_000, retryAfter * 1000)
						: baseDelayMs * 2 ** attempt;
				await res.body?.cancel();
				if (delayMs > 0) await sleep(delayMs);
				continue;
			}
			return res;
		} catch (err) {
			if (attempt + 1 < attempts) {
				const delayMs = baseDelayMs * 2 ** attempt;
				if (delayMs > 0) await sleep(delayMs);
				continue;
			}
			throw new Error(`${label} failed after ${attempts} attempts: ${formatErrorWithCause(err)}`, {
				cause: err,
			});
		}
	}
	throw new Error(`${label} failed after ${attempts} attempts`);
}

/**
 * Uploads an MP4 video to LinkedIn via /rest/videos and waits until AVAILABLE.
 * @param {string} videoPath
 * @param {string} personUrn
 * @param {{ env: Record<string, string>; versionBox: { version?: string } }} ctx
 * @param {{ retryBaseDelayMs?: number; statusPollDelayMs?: number }} [opts]
 */
async function uploadVideoToLinkedin(
	videoPath,
	personUrn,
	ctx,
	{ retryBaseDelayMs = 1500, statusPollDelayMs = 3000 } = {},
) {
	const prepared = ensureH264UploadCopy(videoPath, { maxBitrateMbps: 16 });
	try {
		const data = await fs.openAsBlob(prepared.path);
		const initRes = await retryTransientResponse(
			() =>
				linkedinRest(
					"https://api.linkedin.com/rest/videos?action=initializeUpload",
					{
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							initializeUploadRequest: {
								owner: personUrn,
								fileSizeBytes: data.size,
								uploadCaptions: false,
								uploadThumbnail: false,
							},
						}),
					},
					ctx,
				),
			{ attempts: 3, baseDelayMs: retryBaseDelayMs, label: "LinkedIn initializeUpload" },
		);
		const initJson = await initRes.json().catch(() => ({}));
		if (!initRes.ok || !initJson?.value?.video) {
			throw new Error(`LinkedIn initializeUpload failed (${initRes.status}): ${JSON.stringify(initJson)}`);
		}
		const { video, uploadToken = "", uploadInstructions = [] } = initJson.value;
		if (uploadInstructions.length === 0) {
			throw new Error(`LinkedIn initializeUpload returned no uploadInstructions: ${JSON.stringify(initJson)}`);
		}

		/** @type {string[]} */
		const uploadedPartIds = [];
		for (let idx = 0; idx < uploadInstructions.length; idx++) {
			const part = uploadInstructions[idx];
			const partBytes = new Uint8Array(
				await data.slice(Number(part.firstByte), Number(part.lastByte) + 1).arrayBuffer(),
			);
			const putRes = await retryTransientResponse(
				() =>
					fetch(part.uploadUrl, {
						method: "PUT",
						headers: { "Content-Type": "application/octet-stream" },
						body: partBytes,
						signal: AbortSignal.timeout(DEFAULT_UPLOAD_TIMEOUT_MS),
					}),
				{
					attempts: 5,
					baseDelayMs: retryBaseDelayMs,
					label: `LinkedIn video part ${idx + 1}/${uploadInstructions.length} PUT`,
				},
			);
			if (!putRes.ok) {
				const errText = await putRes.text();
				throw new Error(
					`LinkedIn video part ${idx + 1}/${uploadInstructions.length} PUT failed (${putRes.status}): ${errText}`,
				);
			}
			await putRes.body?.cancel();
			const etag = putRes.headers.get("etag");
			if (!etag) throw new Error("LinkedIn video part PUT returned no ETag header");
			uploadedPartIds.push(etag);
		}

		const finRes = await retryTransientResponse(
			() =>
				linkedinRest(
					"https://api.linkedin.com/rest/videos?action=finalizeUpload",
					{
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							finalizeUploadRequest: {
								video,
								uploadToken,
								uploadedPartIds,
							},
						}),
						timeoutMs: DEFAULT_UPLOAD_TIMEOUT_MS,
					},
					ctx,
				),
			{ attempts: 3, baseDelayMs: retryBaseDelayMs, label: "LinkedIn finalizeUpload" },
		);
		if (!finRes.ok) {
			const errText = await finRes.text();
			throw new Error(`LinkedIn finalizeUpload failed (${finRes.status}): ${errText}`);
		}

		await finRes.body?.cancel();
		// Poll video status until AVAILABLE
		for (let i = 0; i < 60; i++) {
			if (statusPollDelayMs > 0) await sleep(statusPollDelayMs);
			const stRes = await retryTransientResponse(
				() =>
					linkedinRest(
						`https://api.linkedin.com/rest/videos/${encodeURIComponent(video)}`,
						{ method: "GET" },
						ctx,
					),
				{ attempts: 3, baseDelayMs: retryBaseDelayMs, label: "LinkedIn video status" },
			);
			const stJson = await stRes.json().catch(() => ({}));
			if (!stRes.ok) {
				throw new Error(`LinkedIn video status failed (${stRes.status}): ${JSON.stringify(stJson)}`);
			}
			if (stJson.status === "AVAILABLE") return video;
			if (stJson.status === "PROCESSING_FAILED") {
				throw new Error(`LinkedIn video processing failed: ${JSON.stringify(stJson)}`);
			}
		}
		throw new Error(`Timed out waiting for LinkedIn video ${video} to become AVAILABLE`);
	} finally {
		if (prepared.cleanupDir) {
			fs.rmSync(prepared.cleanupDir, { recursive: true, force: true });
		}
	}
}

/**
 * Posts a single compiled-video update on LinkedIn.
 * @param {{ text: string; title?: string; videoPath?: string; videoUrl?: string; videoUrls?: string[]; prNumbers?: number[]; authorUrn?: string }} liPlan
 * @param {{ env: Record<string, string>; tmpDir: string; dryRun: boolean; keepCompiled?: string | null; urlCache?: Map<string, string>; compiledCache?: Map<string, any>; fps?: number; compileOpts?: any; compiledVideo?: { path: string; chapters: any[]; chaptersText: string } | null; uploadRetryDelayMs?: number; statusPollDelayMs?: number }} opts
 */
async function postToLinkedin(
	liPlan,
	{
		env,
		tmpDir,
		dryRun,
		keepCompiled,
		urlCache = new Map(),
		compiledCache = new Map(),
		fps = 60,
		compileOpts = null,
		compiledVideo = null,
		uploadRetryDelayMs = 1500,
		statusPollDelayMs = 3000,
	},
) {
	if (!liPlan || !liPlan.text) return { skipped: true, reason: "no linkedin post in plan" };
	const videoUrls = Array.isArray(liPlan.videoUrls)
		? liPlan.videoUrls.filter(Boolean)
		: liPlan.videoUrl
			? [liPlan.videoUrl]
			: [];
	let finalVideoPath = null;
	let chapters = [];
	let chaptersText = "";
	let clipCount = 0;
	if (liPlan.videoPath) {
		finalVideoPath = resolveLocalVideoPath(liPlan.videoPath);
		const sidecar = readChaptersSidecar(finalVideoPath);
		chapters = sidecar.chapters;
		chaptersText = sidecar.chaptersText;
		clipCount = 1;
	} else if (videoUrls.length > 0) {
		const resolved = await resolveVideoMedia(videoUrls, {
			tmpDir,
			urlCache,
			compiledCache,
			fps,
			isCompilation: true,
			compileOpts,
			compiledVideo,
		});
		finalVideoPath = resolved.path;
		chapters = resolved.chapters;
		chaptersText = resolved.chaptersText;
		clipCount = videoUrls.length;
	}
	if (finalVideoPath && keepCompiled) {
		saveKeepCompiled(finalVideoPath, keepCompiled, { chapters, chaptersText });
	}

	const finalText = expandChaptersPlaceholder(liPlan.text, chaptersText);
	const authorUrn = resolveLinkedinAuthorUrn(env, liPlan.authorUrn || null);
	if (dryRun) {
		return {
			dryRun: true,
			authorUrn,
			chars: [...finalText].length,
			text: finalText,
			title: liPlan.title || null,
			clipCount,
			videoPath: finalVideoPath || null,
			videoBytes: finalVideoPath ? fs.statSync(finalVideoPath).size : 0,
			durationSec: finalVideoPath ? probeDurationSec(finalVideoPath) : null,
			compiledPath: keepCompiled || null,
			...(chapters.length > 0 ? { chapters, chaptersText } : {}),
		};
	}

	if (!authorUrn) throw new Error("Missing LINKEDIN_AUTHOR_URN / LINKEDIN_PERSON_URN — run: node scripts/social-auth.mjs linkedin");

	const ctx = { env, versionBox: {} };
	let videoUrn = null;
	if (finalVideoPath) {
		videoUrn = await uploadVideoToLinkedin(finalVideoPath, authorUrn, ctx, {
			retryBaseDelayMs: uploadRetryDelayMs,
			statusPollDelayMs,
		});
	}

	/** @type {Record<string, unknown>} */
	const payload = {
		author: authorUrn,
		commentary: finalText,
		visibility: "PUBLIC",
		distribution: {
			feedDistribution: "MAIN_FEED",
			targetEntities: [],
			thirdPartyDistributionChannels: [],
		},
		lifecycleState: "PUBLISHED",
		isReshareDisabledByAuthor: false,
	};
	if (videoUrn) {
		payload.content = {
			media: {
				title: liPlan.title || "Pine release",
				id: videoUrn,
			},
		};
	}

	const res = await linkedinRest(
		"https://api.linkedin.com/rest/posts",
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payload),
		},
		ctx,
	);
	if (!res.ok) {
		const errText = await res.text();
		return {
			ok: false,
			videoUrn,
			apiVersion: ctx.versionBox.version,
			error: `LinkedIn POST /rest/posts failed (${res.status}): ${errText}`,
		};
	}
	const postUrn = res.headers.get("x-restli-id") || "";
	return {
		ok: true,
		postUrn,
		videoUrn,
		apiVersion: ctx.versionBox.version,
		url: postUrn ? `https://www.linkedin.com/feed/update/${postUrn}/` : null,
		postedPrs: liPlan.prNumbers || [],
	};
}

/**
 * Sanitizes characters forbidden by YouTube metadata validation (`<` and `>`).
 * @param {string} text
 */
function sanitizeYoutubeText(text) {
	return String(text || "")
		.replaceAll("<", "‹")
		.replaceAll(">", "›");
}

/**
 * Builds the YouTube Data API v3 `videos.insert` request body with expanded chapters and length validation.
 * @param {{ title: string; description?: string; tags?: string[]; categoryId?: string; defaultLanguage?: string; privacyStatus?: string; madeForKids?: boolean }} ytPlan
 * @param {string} [chaptersText]
 */
export function buildYoutubeMetadata(ytPlan, chaptersText = "") {
	const title = sanitizeYoutubeText(ytPlan?.title).trim();
	if (!title) throw new Error("YouTube plan requires a non-empty title");
	if ([...title].length > 100) {
		throw new Error(`YouTube title exceeds 100 characters (${[...title].length}): "${title}"`);
	}
	const description = sanitizeYoutubeText(
		expandChaptersPlaceholder(String(ytPlan?.description || ""), chaptersText),
	).trim();
	if ([...description].length > 5000) {
		throw new Error(`YouTube description exceeds 5000 characters (${[...description].length})`);
	}
	const privacyStatus = String(ytPlan?.privacyStatus || "public").toLowerCase();
	if (!["public", "unlisted", "private"].includes(privacyStatus)) {
		throw new Error(`Invalid YouTube privacyStatus "${privacyStatus}" (expected public, unlisted, or private)`);
	}
	const tags = Array.isArray(ytPlan?.tags) ? ytPlan.tags.map((t) => String(t).trim()).filter(Boolean) : [];
	return {
		snippet: {
			title,
			description,
			categoryId: String(ytPlan?.categoryId || "28"),
			defaultLanguage: String(ytPlan?.defaultLanguage || "en"),
			...(tags.length > 0 ? { tags } : {}),
		},
		status: {
			privacyStatus,
			selfDeclaredMadeForKids: Boolean(ytPlan?.madeForKids),
		},
	};
}

/**
 * Uploads an MP4 video to YouTube via Data API v3 resumable upload.
 * @param {string} videoPath
 * @param {ReturnType<typeof buildYoutubeMetadata>} metadata
 * @param {{ env: Record<string, string> }} ctx
 */
async function uploadVideoToYoutube(videoPath, metadata, { env }) {
	const data = await fs.openAsBlob(videoPath, { type: "video/mp4" });
	const initRes = await youtubeFetch(
		"https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
		{
			env,
			method: "POST",
			headers: {
				"Content-Type": "application/json; charset=UTF-8",
				"X-Upload-Content-Length": String(data.size),
				"X-Upload-Content-Type": "video/mp4",
			},
			body: JSON.stringify(metadata),
			timeoutMs: DEFAULT_UPLOAD_TIMEOUT_MS,
		},
	);
	if (!initRes.ok) {
		const errText = await initRes.text();
		throw new Error(`YouTube resumable init failed (${initRes.status}): ${errText}`);
	}
	const uploadUrl = initRes.headers.get("location");
	await initRes.body?.cancel();
	if (!uploadUrl) {
		throw new Error("YouTube resumable init response missing Location header");
	}

	const putRes = await fetch(uploadUrl, {
		method: "PUT",
		headers: {
			"Content-Type": "video/mp4",
			"Content-Length": String(data.size),
		},
		body: data,
		signal: AbortSignal.timeout(DEFAULT_UPLOAD_TIMEOUT_MS),
	});
	const putJson = await putRes.json().catch(() => ({}));
	if (!putRes.ok || !putJson?.id) {
		throw new Error(`YouTube video upload failed (${putRes.status}): ${JSON.stringify(putJson)}`);
	}
	const videoId = String(putJson.id);
	return {
		videoId,
		url: `https://youtu.be/${videoId}`,
		studioUrl: `https://studio.youtube.com/video/${videoId}/edit`,
		privacyStatus: putJson.status?.privacyStatus || metadata.status.privacyStatus,
		title: putJson.snippet?.title || metadata.snippet.title,
	};
}

/**
 * Compiles (or reuses) a release video and uploads it to YouTube with embedded MP4 chapters and description timestamps.
 * @param {{ title: string; description?: string; videoUrls?: string[]; videoUrl?: string; videoPath?: string; prNumbers?: number[]; format?: string; privacyStatus?: string; categoryId?: string; defaultLanguage?: string; tags?: string[]; madeForKids?: boolean }} ytPlan
 * @param {{ env: Record<string, string>; tmpDir: string; dryRun: boolean; keepYoutube?: string | null; urlCache?: Map<string, string>; compiledCache?: Map<string, any>; fps?: number; compileOpts?: any }} opts
 */
async function postToYoutube(
	ytPlan,
	{
		env,
		tmpDir,
		dryRun,
		keepYoutube = null,
		urlCache = new Map(),
		compiledCache = new Map(),
		fps = 60,
		compileOpts = null,
		compiledVideo = null,
	},
) {
	if (!ytPlan || !ytPlan.title) return { skipped: true, reason: "no youtube video in plan" };
	const videoUrls = Array.isArray(ytPlan.videoUrls)
		? ytPlan.videoUrls.filter(Boolean)
		: ytPlan.videoUrl
			? [ytPlan.videoUrl]
			: [];
	let finalVideoPath = null;
	let chapters = [];
	let chaptersText = "";
	if (ytPlan.videoPath) {
		finalVideoPath = resolveLocalVideoPath(ytPlan.videoPath);
		const sidecar = readChaptersSidecar(finalVideoPath);
		chapters = sidecar.chapters;
		chaptersText = sidecar.chaptersText;
	} else if (videoUrls.length > 0) {
		const ytCompileOpts = compileOpts
			? { ...compileOpts, ...(ytPlan.format ? { format: ytPlan.format } : {}) }
			: null;
		const resolved = await resolveVideoMedia(videoUrls, {
			tmpDir,
			urlCache,
			compiledCache,
			fps,
			isCompilation: true,
			compileOpts: ytCompileOpts,
			compiledVideo,
		});
		finalVideoPath = resolved.path;
		chapters = resolved.chapters;
		chaptersText = resolved.chaptersText;
	}
	if (!finalVideoPath || !fs.existsSync(finalVideoPath)) {
		throw new Error("YouTube plan requires at least one video URL or existing videoPath");
	}
	if (keepYoutube) {
		saveKeepCompiled(finalVideoPath, keepYoutube, { chapters, chaptersText });
	}

	const metadata = buildYoutubeMetadata(ytPlan, chaptersText);
	if (dryRun) {
		return {
			dryRun: true,
			title: metadata.snippet.title,
			description: metadata.snippet.description,
			descriptionChars: [...metadata.snippet.description].length,
			privacyStatus: metadata.status.privacyStatus,
			categoryId: metadata.snippet.categoryId,
			clipCount: videoUrls.length || 1,
			videoPath: finalVideoPath,
			videoBytes: fs.statSync(finalVideoPath).size,
			durationSec: probeDurationSec(finalVideoPath),
			compiledPath: keepYoutube || null,
			...(chapters.length > 0 ? { chapters, chaptersText } : {}),
		};
	}

	try {
		const uploaded = await uploadVideoToYoutube(finalVideoPath, metadata, { env });
		return {
			ok: true,
			...uploaded,
			postedPrs: ytPlan.prNumbers || [],
			...(chapters.length > 0 ? { chapters, chaptersText } : {}),
		};
	} catch (err) {
		return {
			ok: false,
			error: formatErrorWithCause(err),
		};
	}
}

/**
 * Edits the text commentary of an existing LinkedIn post in place (LinkedIn does not allow editing
 * attached media/video, only commentary). Never creates a duplicate post.
 * @param {string} postUrn
 * @param {string} commentary
 * @param {{ env: Record<string, string>; dryRun: boolean }} opts
 */
async function editLinkedinPostText(postUrn, commentary, { env, dryRun }) {
	if (!postUrn || !commentary) throw new Error("--edit-linkedin requires a post URN and non-empty text");
	if (dryRun) {
		return { dryRun: true, postUrn, chars: [...commentary].length, text: commentary };
	}
	const ctx = { env, versionBox: {} };
	const res = await linkedinRest(
		`https://api.linkedin.com/rest/posts/${encodeURIComponent(postUrn)}`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"X-Restli-Method": "PARTIAL_UPDATE",
			},
			body: JSON.stringify({
				patch: {
					$set: { commentary },
				},
			}),
		},
		ctx,
	);
	if (!res.ok) {
		const errText = await res.text();
		return {
			ok: false,
			postUrn,
			apiVersion: ctx.versionBox.version,
			error: `LinkedIn PARTIAL_UPDATE failed (${res.status}): ${errText}`,
		};
	}
	return {
		ok: true,
		edited: true,
		postUrn,
		apiVersion: ctx.versionBox.version,
		url: `https://www.linkedin.com/feed/update/${postUrn}/`,
	};
}

/**
 * Posts a comment on an existing LinkedIn post (e.g. for async contributor thanks after publish).
 * @param {string} postUrn
 * @param {string} text
 * @param {{ env: Record<string, string>; authorUrn?: string | null; dryRun: boolean }} opts
 */
async function commentOnLinkedinPost(postUrn, text, { env, authorUrn: authorOverride = null, dryRun }) {
	if (!postUrn || !text) throw new Error("--comment-linkedin requires a post URN and non-empty text");
	const authorUrn = resolveLinkedinAuthorUrn(env, authorOverride);
	if (dryRun) {
		return { dryRun: true, postUrn, actor: authorUrn, chars: [...text].length, text };
	}
	if (!authorUrn) throw new Error("Missing LINKEDIN_AUTHOR_URN / LINKEDIN_PERSON_URN");
	const ctx = { env, versionBox: {} };
	const res = await linkedinRest(
		`https://api.linkedin.com/rest/socialActions/${encodeURIComponent(postUrn)}/comments`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				actor: authorUrn,
				object: postUrn,
				message: { text },
			}),
		},
		ctx,
	);
	if (!res.ok) {
		const errText = await res.text();
		return {
			ok: false,
			postUrn,
			actor: authorUrn,
			apiVersion: ctx.versionBox.version,
			error: `LinkedIn comment failed (${res.status}): ${errText}`,
		};
	}
	const commentId = res.headers.get("x-restli-id") || "";
	return {
		ok: true,
		postUrn,
		actor: authorUrn,
		commentId,
		apiVersion: ctx.versionBox.version,
		url: `https://www.linkedin.com/feed/update/${postUrn}/`,
	};
}

/**
 * Posts a standalone reply tweet on X (e.g. for async contributor thanks after a thread went live).
 * @param {string} replyToId
 * @param {string} text
 * @param {{ env: Record<string, string>; dryRun: boolean }} opts
 */
async function replyOnX(replyToId, text, { env, dryRun }) {
	if (!replyToId || !text) throw new Error("--reply-x requires a tweet ID and non-empty text");
	const weighted = xWeightedLength(text);
	if (weighted > X_MAX_CHARS) {
		throw new Error(`X reply exceeds ${X_MAX_CHARS} weighted chars (${weighted})`);
	}
	if (dryRun) {
		return { dryRun: true, replyToId, weightedChars: weighted, text };
	}
	const res = await xFetch("https://api.x.com/2/tweets", {
		env,
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			text,
			reply: { in_reply_to_tweet_id: String(replyToId) },
		}),
	});
	const json = await res.json().catch(() => ({}));
	if (!res.ok || !json.data?.id) {
		return { ok: false, replyToId, error: `X reply failed (${res.status}): ${JSON.stringify(json)}` };
	}
	const id = String(json.data.id);
	return { ok: true, id, replyToId, url: `https://x.com/i/status/${id}` };
}

const DEFAULT_CONTRIBUTOR_CSV_HEADERS = ["github", "name", "x", "linkedin", "first_seen_release", "notes"];
const NO_ACCOUNT_SENTINELS = new Set(["-", "none", "n/a", "na"]);

function isNoAccount(value) {
	return typeof value === "string" && NO_ACCOUNT_SENTINELS.has(value.trim().toLowerCase());
}

function normalizeXHandle(value) {
	const trimmed = String(value ?? "").trim();
	if (!trimmed) return null;
	if (isNoAccount(trimmed)) return "-";
	return `@${trimmed.replace(/^@+/, "")}`;
}

function parseCsvLine(line) {
	const fields = [];
	let cur = "";
	let inQuotes = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (inQuotes) {
			if (ch === '"' && line[i + 1] === '"') {
				cur += '"';
				i++;
			} else if (ch === '"') {
				inQuotes = false;
			} else {
				cur += ch;
			}
		} else if (ch === '"') {
			inQuotes = true;
		} else if (ch === ",") {
			fields.push(cur);
			cur = "";
		} else {
			cur += ch;
		}
	}
	fields.push(cur);
	return fields;
}

function formatCsvCell(value) {
	const s = String(value ?? "");
	return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function loadContributorsCsv(csvPath) {
	if (!csvPath || !fs.existsSync(csvPath)) {
		return { headers: [...DEFAULT_CONTRIBUTOR_CSV_HEADERS], rows: [] };
	}
	const raw = fs.readFileSync(csvPath, "utf8");
	const lines = raw.split(/\r?\n/).filter((l) => l.length > 0);
	if (lines.length === 0) {
		return { headers: [...DEFAULT_CONTRIBUTOR_CSV_HEADERS], rows: [] };
	}
	const headers = parseCsvLine(lines[0]).map((h) => h.trim());
	for (const req of DEFAULT_CONTRIBUTOR_CSV_HEADERS) {
		if (!headers.includes(req)) headers.push(req);
	}
	const rows = [];
	for (const line of lines.slice(1)) {
		const cells = parseCsvLine(line);
		const row = {};
		for (let i = 0; i < headers.length; i++) {
			row[headers[i]] = (cells[i] ?? "").trim();
		}
		if (row.github) rows.push(row);
	}
	return { headers, rows };
}

function saveContributorsCsv(csvPath, data) {
	fs.mkdirSync(path.dirname(path.resolve(csvPath)), { recursive: true });
	const lines = [
		data.headers.map(formatCsvCell).join(","),
		...data.rows.map((row) => data.headers.map((h) => formatCsvCell(row[h] ?? "")).join(",")),
	];
	const tmp = `${csvPath}.tmp.${process.pid}`;
	fs.writeFileSync(tmp, `${lines.join("\n")}\n`, "utf8");
	fs.renameSync(tmp, csvPath);
}

/**
 * Resolves unique release contributors from a release's changelog (`by @login in .../pull/N`),
 * deduplicating multi-PR authors into `mentionIn: "first-post"` vs `"pr-reply"`, and merging
 * human-maintained `contributors.csv` overrides (priority), `state.contributors` cache, and
 * GitHub user profiles + social_accounts.
 * Marks contributors with no resolved X handle (and not explicitly marked `-`/`none`) in
 * `unresolvedX` for non-blocking post-publish reporting (callers fall back to display name or
 * plain GitHub login without `@` instead of pausing release publication).
 * @param {string} tag
 * @param {{ repo?: string; statePath?: string | null; csvPath?: string | null; exclude?: string[] }} [opts]
 */
function resolveReleaseContributors(
	tag,
	{ repo: repoArg, statePath = null, csvPath = null, exclude = [] } = {},
) {
	const repo = repoArg || repoSlugOf();
	const raw = execFileSync(
		"gh",
		["release", "view", tag, "-R", repo, "--json", "tagName,body,url"],
		{ encoding: "utf8" },
	);
	const rel = JSON.parse(raw);
	const body = rel.body || "";
	const excluded = new Set(exclude.map((s) => s.toLowerCase()));

	/** @type {Map<string, number[]>} */
	const byAuthor = new Map();
	const lineRe = /\bby @([A-Za-z0-9-]+)\s+in\s+https:\/\/github\.com\/[^\s]+\/pull\/(\d+)/g;
	for (const m of body.matchAll(lineRe)) {
		const login = m[1];
		const pr = Number(m[2]);
		if (excluded.has(login.toLowerCase()) || login.endsWith("[bot]")) continue;
		const list = byAuthor.get(login) || [];
		if (!list.includes(pr)) list.push(pr);
		byAuthor.set(login, list);
	}

	const state = loadState(statePath);
	if (!state.contributors || typeof state.contributors !== "object") state.contributors = {};
	let stateDirty = false;

	const csvData = csvPath ? loadContributorsCsv(csvPath) : null;
	let csvDirty = false;
	const csvByLogin = new Map();
	if (csvData) {
		for (const row of csvData.rows) {
			csvByLogin.set(row.github.toLowerCase(), row);
		}
	}

	const contributors = [];
	const unresolved = [];
	const unresolvedX = [];
	for (const [login, prNumbers] of byAuthor.entries()) {
		let csvRow = csvByLogin.get(login.toLowerCase()) || null;
		let cached = state.contributors[login] || null;
		if (!cached) {
			let xHandle = null;
			let linkedin = null;
			let name = null;
			try {
				const u = JSON.parse(execFileSync("gh", ["api", `/users/${login}`], { encoding: "utf8" }));
				if (u.name && u.name !== "—") name = u.name;
				if (u.twitter_username) xHandle = normalizeXHandle(u.twitter_username);
				if (typeof u.blog === "string" && /linkedin\.com\/in\//i.test(u.blog)) linkedin = u.blog;
			} catch {
				// Ignore GitHub lookup failure
			}
			try {
				const socials = JSON.parse(
					execFileSync("gh", ["api", `/users/${login}/social_accounts`], { encoding: "utf8" }),
				);
				if (Array.isArray(socials)) {
					for (const s of socials) {
						if (!xHandle && s.provider === "twitter" && s.url) {
							const handle = String(s.url).replace(/\/+$/, "").split("/").pop();
							if (handle) xHandle = normalizeXHandle(handle);
						}
						if (!linkedin && s.provider === "linkedin" && s.url) {
							linkedin = String(s.url);
						}
					}
				}
			} catch {
				// Ignore GitHub social_accounts lookup failure
			}
			cached = { x: xHandle, linkedin, name };
			state.contributors[login] = cached;
			stateDirty = true;
		}

		// Merge priority: contributors.csv (manual truth) > state.contributors > GitHub discovery.
		const csvX = csvRow ? normalizeXHandle(csvRow.x) : null;
		const csvLinkedin = csvRow && csvRow.linkedin ? (isNoAccount(csvRow.linkedin) ? "-" : csvRow.linkedin) : null;
		const csvName = csvRow && csvRow.name ? csvRow.name : null;

		const mergedRawX = csvX ?? (cached.x ? normalizeXHandle(cached.x) : null);
		const mergedRawLinkedin = csvLinkedin ?? (cached.linkedin ? (isNoAccount(cached.linkedin) ? "-" : cached.linkedin) : null);
		const mergedName = csvName ?? cached.name ?? null;

		if (
			cached.x !== mergedRawX ||
			cached.linkedin !== mergedRawLinkedin ||
			cached.name !== mergedName
		) {
			state.contributors[login] = { x: mergedRawX, linkedin: mergedRawLinkedin, name: mergedName };
			stateDirty = true;
		}

		if (csvData) {
			if (!csvRow) {
				csvRow = {
					github: login,
					name: mergedName || "",
					x: mergedRawX || "",
					linkedin: mergedRawLinkedin || "",
					first_seen_release: rel.tagName,
					notes: "",
				};
				csvData.rows.push(csvRow);
				csvByLogin.set(login.toLowerCase(), csvRow);
				csvDirty = true;
			} else {
				// Never overwrite non-empty human-maintained cells in contributors.csv.
				if (!csvRow.name && mergedName) {
					csvRow.name = mergedName;
					csvDirty = true;
				}
				if (!csvRow.x && mergedRawX) {
					csvRow.x = mergedRawX;
					csvDirty = true;
				}
				if (!csvRow.linkedin && mergedRawLinkedin) {
					csvRow.linkedin = mergedRawLinkedin;
					csvDirty = true;
				}
				if (!csvRow.first_seen_release) {
					csvRow.first_seen_release = rel.tagName;
					csvDirty = true;
				}
			}
		}

		const xStatus = mergedRawX === "-" ? "none" : mergedRawX ? "resolved" : "unknown";
		const linkedinStatus = mergedRawLinkedin === "-" ? "none" : mergedRawLinkedin ? "resolved" : "unknown";
		const entry = {
			github: login,
			prNumbers,
			prCount: prNumbers.length,
			mentionIn: prNumbers.length > 1 ? "first-post" : "pr-reply",
			x: xStatus === "resolved" ? mergedRawX : null,
			xStatus,
			linkedin: linkedinStatus === "resolved" ? mergedRawLinkedin : null,
			linkedinStatus,
			name: mergedName,
		};
		contributors.push(entry);
		if (xStatus === "unknown" || linkedinStatus === "unknown") {
			unresolved.push({
				github: login,
				missingX: xStatus === "unknown",
				missingLinkedin: linkedinStatus === "unknown",
			});
		}
		if (xStatus === "unknown") {
			unresolvedX.push({
				github: login,
				name: mergedName,
				prNumbers,
				prCount: prNumbers.length,
			});
		}
	}

	if (stateDirty && statePath) saveState(statePath, state);
	if (csvDirty && csvPath && csvData) saveContributorsCsv(csvPath, csvData);
	return { releaseTag: rel.tagName, releaseUrl: rel.url, contributors, unresolved, unresolvedX };
}

/**
 * Guardrail 2: refuses text-only plans with zero reels unless `allowTextOnly` is set.
 * Accepts `videoPath`, `videoUrl`, or non-empty `videoUrls` across X, LinkedIn, and YouTube.
 * @param {Record<string, any>} plan
 * @param {{ platform?: string; allowTextOnly?: boolean; tag?: string | null }} [opts]
 */
export function validatePlanMedia(plan, { platform = "all", allowTextOnly = false, tag = null } = {}) {
	if (allowTextOnly) return;
	if ((platform === "x" || platform === "all") && plan.x?.posts?.length) {
		const hasXReel = plan.x.posts.some(
			(p) =>
				Boolean(p.videoPath) ||
				Boolean(p.videoUrl) ||
				(Array.isArray(p.videoUrls) && p.videoUrls.some(Boolean)),
		);
		if (!hasXReel) {
			throw new Error(
				`Refusing text-only X plan${tag ? ` for ${tag}` : ""}: no reel videos included (pass --allow-text-only to override)`,
			);
		}
	}
	if ((platform === "linkedin" || platform === "all") && plan.linkedin?.text) {
		const hasLiReel =
			Boolean(plan.linkedin.videoPath) ||
			Boolean(plan.linkedin.videoUrl) ||
			(Array.isArray(plan.linkedin.videoUrls) && plan.linkedin.videoUrls.some(Boolean));
		if (!hasLiReel) {
			throw new Error(
				`Refusing text-only LinkedIn plan${tag ? ` for ${tag}` : ""}: no reel videos included (pass --allow-text-only to override)`,
			);
		}
	}
	if ((platform === "youtube" || platform === "all") && plan.youtube?.title) {
		const hasYtReel =
			Boolean(plan.youtube.videoPath) ||
			Boolean(plan.youtube.videoUrl) ||
			(Array.isArray(plan.youtube.videoUrls) && plan.youtube.videoUrls.some(Boolean));
		if (!hasYtReel) {
			throw new Error(
				`Refusing video-less YouTube plan${tag ? ` for ${tag}` : ""}: no reel videos included`,
			);
		}
	}
}

function argValue(args, flag) {
	const idx = args.indexOf(flag);
	return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : null;
}

async function main() {
	const args = process.argv.slice(2);
	if (args.includes("--extract")) {
		const tag = argValue(args, "--tag");
		if (!tag) throw new Error("--extract requires --tag <vX.Y.Z>");
		const repo = argValue(args, "--repo") || undefined;
		const info = extractReleaseReels(tag, { repo });
		console.log(JSON.stringify(info, null, 2));
		return;
	}

	if (args.includes("--contributors")) {
		const tag = argValue(args, "--tag");
		if (!tag) throw new Error("--contributors requires --tag <vX.Y.Z>");
		const repo = argValue(args, "--repo") || undefined;
		const statePath = argValue(args, "--state");
		const csvPath = argValue(args, "--contributors-csv");
		const excludeArg = argValue(args, "--exclude");
		const exclude = excludeArg ? excludeArg.split(",").map((s) => s.trim()).filter(Boolean) : [];
		const info = resolveReleaseContributors(tag, { repo, statePath, csvPath, exclude });
		console.log(JSON.stringify(info, null, 2));
		return;
	}

	const editLiUrn = argValue(args, "--edit-linkedin");
	if (editLiUrn) {
		const textArg = argValue(args, "--text");
		const textFile = argValue(args, "--text-file");
		const text = textFile ? fs.readFileSync(textFile, "utf8").trim() : textArg;
		if (!text) throw new Error("--edit-linkedin requires --text <text> or --text-file <path>");
		const dryRun = args.includes("--dry-run");
		const env = loadSocialEnv();
		const res = await editLinkedinPostText(editLiUrn, text, { env, dryRun });
		console.log(JSON.stringify(res, null, 2));
		if (res.ok === false) process.exitCode = 1;
		return;
	}

	const commentLiUrn = argValue(args, "--comment-linkedin");
	if (commentLiUrn) {
		const textArg = argValue(args, "--text");
		const textFile = argValue(args, "--text-file");
		const text = textFile ? fs.readFileSync(textFile, "utf8").trim() : textArg;
		if (!text) throw new Error("--comment-linkedin requires --text <text> or --text-file <path>");
		const authorUrn = argValue(args, "--author");
		const dryRun = args.includes("--dry-run");
		const env = loadSocialEnv();
		const res = await commentOnLinkedinPost(commentLiUrn, text, { env, authorUrn, dryRun });
		console.log(JSON.stringify(res, null, 2));
		if (res.ok === false) process.exitCode = 1;
		return;
	}

	const replyXTweetId = argValue(args, "--reply-x");
	if (replyXTweetId) {
		const textArg = argValue(args, "--text");
		const textFile = argValue(args, "--text-file");
		const text = textFile ? fs.readFileSync(textFile, "utf8").trim() : textArg;
		if (!text) throw new Error("--reply-x requires --text <text> or --text-file <path>");
		const dryRun = args.includes("--dry-run");
		const env = loadSocialEnv();
		const res = await replyOnX(replyXTweetId, text, { env, dryRun });
		console.log(JSON.stringify(res, null, 2));
		if (res.ok === false) process.exitCode = 1;
		return;
	}

	const planPath = argValue(args, "--plan");
	if (!planPath) {
		console.error(
			"Usage:\n" +
				"  node scripts/social-post.mjs --extract --tag v0.87.0 [--repo pmndre/pine]\n" +
				"  node scripts/social-post.mjs --contributors --tag v0.87.0 [--repo pmndre/pine] [--state state.json] [--contributors-csv contributors.csv]\n" +
				"  node scripts/social-post.mjs --plan plan.json [--platform x|linkedin|youtube|all] [--state state.json] [--fps 60] [--dry-run] [--allow-text-only] [--compiled-video precompiled.mp4] [--keep-compiled out.mp4] [--keep-youtube out-yt.mp4] [--compile-titles] [--compile-theme auto|dark|light] [--compile-da <slug|path>] [--compile-format auto|16:9|16:9-hd|16:9-4k|9:16|1:1|4:5|WxH] [--compile-palette auto|pmndre|<slug>] [--compile-harmony auto|aligned|analogous|expressive|split-complementary|complementary|complementary-full|triadic] [--compile-seed #rrggbb] [--compile-look <slug>] [--compile-scheme tonalSpot|neutral|...] [--compile-contrast 0.25] [--compile-brand-mode harmonized|locked] [--compile-transition fade|dip|pixel|wipe|cover|cut] [--compile-transition-sec 0.42] [--compile-history reel-performance.json]\n" +
				"  node scripts/social-post.mjs --edit-linkedin <postUrn> (--text <text> | --text-file <path>) [--dry-run]\n" +
				"  node scripts/social-post.mjs --comment-linkedin <postUrn> (--text <text> | --text-file <path>) [--author <urn>] [--dry-run]\n" +
				"  node scripts/social-post.mjs --reply-x <tweetId> (--text <text> | --text-file <path>) [--dry-run]",
		);
		process.exit(2);
	}

	const platform = (argValue(args, "--platform") || "all").toLowerCase();
	if (!["x", "linkedin", "youtube", "all"].includes(platform)) {
		throw new Error(`Invalid --platform "${platform}" (expected x, linkedin, youtube, or all)`);
	}
	const dryRun = args.includes("--dry-run");
	const force = args.includes("--force");
	const allowPrerelease = args.includes("--allow-prerelease");
	const allowTextOnly = args.includes("--allow-text-only");
	const compiledVideoArg = argValue(args, "--compiled-video");
	const keepCompiled = argValue(args, "--keep-compiled");
	const keepYoutube = argValue(args, "--keep-youtube");
	const compileTitlesFlag = args.includes("--compile-titles");
	const compileThemeFlag = argValue(args, "--compile-theme");
	const compileDaFlag = argValue(args, "--compile-direction") ?? argValue(args, "--compile-da");
	const compileDaModeFlag = argValue(args, "--compile-direction-mode") ?? argValue(args, "--compile-da-mode");
	const compileFormatFlag = argValue(args, "--compile-format");
	const compilePaletteFlag = argValue(args, "--compile-palette");
	const compileHarmonyFlag = argValue(args, "--compile-harmony");
	const compileSeedFlag = argValue(args, "--compile-seed");
	const compileSecondaryFlag = argValue(args, "--compile-secondary");
	const compileNeutralFlag = argValue(args, "--compile-neutral");
	const compileNeutralVariantFlag = argValue(args, "--compile-neutral-variant");
	const compileTertiaryFlag = argValue(args, "--compile-tertiary");
	const compileLookFlag = argValue(args, "--compile-look");
	const compileSchemeFlag = argValue(args, "--compile-scheme");
	const compileContrastFlag = argValue(args, "--compile-contrast");
	const compileColorMatchFlag = args.includes("--compile-color-match");
	const compileBrandModeFlag = argValue(args, "--compile-brand-mode");
	const compileTransitionFlag = argValue(args, "--compile-transition");
	const compileTransitionSecFlag = argValue(args, "--compile-transition-sec");
	const compileHistoryFlag = argValue(args, "--compile-history");
	const statePath = argValue(args, "--state");
	const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
	const fpsArg = argValue(args, "--fps");
	const fps = fpsArg ? Number(fpsArg) : Number(plan.fps ?? 60);
	if (!Number.isFinite(fps) || fps <= 0) {
		throw new Error(`Invalid --fps "${fpsArg ?? plan.fps}" (expected a positive number)`);
	}
	const tag = plan.releaseTag || null;
	const compileOpts =
		compileTitlesFlag || plan.compile?.titles
			? {
					...(plan.compile || {}),
					titles: true,
					tag: plan.compile?.tag || tag || "",
					theme: compileThemeFlag || plan.compile?.theme || "auto",
					da: compileDaFlag || plan.compile?.direction || plan.compile?.da || null,
					daMode: compileDaModeFlag || plan.compile?.directionMode || plan.compile?.daMode || "full",
					format: compileFormatFlag || plan.compile?.format || "auto",
					palette: compilePaletteFlag || plan.compile?.palette || null,
					harmony: compileHarmonyFlag || plan.compile?.harmony || "auto",
					seed: compileSeedFlag || plan.compile?.seed || null,
					secondary: compileSecondaryFlag || plan.compile?.secondary || null,
					neutral: compileNeutralFlag || plan.compile?.neutral || null,
					neutralVariant: compileNeutralVariantFlag || plan.compile?.neutralVariant || null,
					tertiary: compileTertiaryFlag || plan.compile?.tertiary || null,
					look: compileLookFlag || plan.compile?.look || null,
					scheme: compileSchemeFlag || plan.compile?.scheme || null,
					contrast: compileContrastFlag != null ? Number(compileContrastFlag) : (plan.compile?.contrast ?? 0.25),
					colorMatch: compileColorMatchFlag || Boolean(plan.compile?.colorMatch),
					brandMode: compileBrandModeFlag || plan.compile?.brandMode || null,
					transition: compileTransitionFlag || plan.compile?.transition || null,
					transitionSec:
						compileTransitionSecFlag != null
							? Number(compileTransitionSecFlag)
							: (plan.compile?.transitionSec ?? null),
					history: compileHistoryFlag || plan.compile?.history || null,
				}
			: null;

	// Guardrail 1: refuse prereleases/non-stable tags unless explicitly overridden.
	if (tag && !allowPrerelease && !STABLE_TAG_RE.test(tag)) {
		throw new Error(`Refusing non-stable releaseTag "${tag}" (pass --allow-prerelease to override)`);
	}

	// Guardrail 2: refuse text-only plans with zero reels (reels map to features; skip
	// fix/chore-only releases instead of publishing without video unless explicitly overridden).
	validatePlanMedia(plan, { platform, allowTextOnly, tag });

	const compiledVideo = compiledVideoArg ? loadCompiledVideo(compiledVideoArg) : null;

	const state = loadState(statePath);
	const relState = tag ? (state.releases[tag] ||= {}) : null;

	// Guardrail 3: block duplicate PR posts GLOBALLY across all releases (never repost the same PR
	// even if the PR or its release changed; only in-place edits are allowed where supported), and
	// auto-chain X thread replies from state.
	if (statePath && !force) {
		if ((platform === "x" || platform === "all") && plan.x?.posts?.length) {
			const postedGlobal = globalPostedPrs(state, "x");
			const dupes = plan.x.posts
				.map((p) => p.prNumber)
				.filter((n) => n && postedGlobal.has(Number(n)))
				.map((n) => `#${n} (${postedGlobal.get(Number(n))})`);
			if (dupes.length > 0) {
				throw new Error(
					`Refusing duplicate X post(s): PR(s) ${dupes.join(", ")} already posted (never repost the same PR)`,
				);
			}
			if (relState && !plan.x.replyToId && relState.xLastTweetId) {
				plan.x.replyToId = relState.xLastTweetId;
			}
		}
		if ((platform === "linkedin" || platform === "all") && plan.linkedin?.text) {
			const postedGlobal = globalPostedPrs(state, "linkedin");
			const reqPrs = plan.linkedin.prNumbers || [];
			const dupes = reqPrs
				.filter((n) => postedGlobal.has(Number(n)))
				.map((n) => `#${n} (${postedGlobal.get(Number(n))})`);
			if (dupes.length > 0) {
				throw new Error(
					`Refusing duplicate LinkedIn post: PR(s) ${dupes.join(", ")} already posted (use --edit-linkedin for text-only edits, never repost)`,
				);
			}
			if (relState && reqPrs.length === 0 && relState.linkedinPostUrn) {
				throw new Error(`Refusing duplicate LinkedIn post for ${tag}: already posted (${relState.linkedinPostUrn})`);
			}
		}
		if ((platform === "youtube" || platform === "all") && plan.youtube?.title) {
			const postedGlobal = globalPostedPrs(state, "youtube");
			const reqPrs = plan.youtube.prNumbers || [];
			const dupes = reqPrs
				.filter((n) => postedGlobal.has(Number(n)))
				.map((n) => `#${n} (${postedGlobal.get(Number(n))})`);
			if (dupes.length > 0) {
				throw new Error(
					`Refusing duplicate YouTube upload: PR(s) ${dupes.join(", ")} already uploaded (never repost the same PR)`,
				);
			}
			if (relState && relState.youtubeVideoId) {
				throw new Error(`Refusing duplicate YouTube upload for ${tag}: already uploaded (${relState.youtubeVideoId})`);
			}
		}
	}

	const env = loadSocialEnv();
	let linkedinTokenWarning = null;
	if ((platform === "linkedin" || platform === "all") && env.LINKEDIN_EXPIRES_AT) {
		const daysLeft = Math.floor((Date.parse(env.LINKEDIN_EXPIRES_AT) - Date.now()) / 86_400_000);
		if (!dryRun && daysLeft < 0) {
			throw new Error(`LinkedIn access token expired on ${env.LINKEDIN_EXPIRES_AT} — run: node scripts/social-auth.mjs linkedin`);
		}
		if (daysLeft <= 7) {
			linkedinTokenWarning = `LinkedIn token expires in ${daysLeft} day(s) (${env.LINKEDIN_EXPIRES_AT})`;
		}
	}

	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-social-"));
	const urlCache = new Map();
	const compiledCache = new Map();

	try {
		/** @type {Record<string, unknown>} */
		const out = {
			releaseTag: tag,
			dryRun,
			...(linkedinTokenWarning ? { linkedinTokenWarning } : {}),
		};
		// Save the X thread incrementally per tweet and after completion before attempting LinkedIn.
		if (platform === "x" || platform === "all") {
			const xReplyToId = plan.x?.replyToId || null;
			out.x = await postToX(plan.x, {
				env,
				tmpDir,
				dryRun,
				keepCompiled,
				urlCache,
				compiledCache,
				fps,
				compileOpts,
				compiledVideo,
				onTweetPosted:
					!dryRun && statePath && relState
						? (event) => {
								recordXPostedTweet(relState, event, { replyToId: xReplyToId });
								saveState(statePath, state);
							}
						: null,
			});
			if (!dryRun && statePath && relState && !out.x.skipped) {
				if (out.x.rootTweetId && !relState.xRootTweetId) relState.xRootTweetId = out.x.rootTweetId;
				if (out.x.lastTweetId) relState.xLastTweetId = out.x.lastTweetId;
				relState.xUrls = [...new Set([...(relState.xUrls || []), ...(out.x.urls || [])])];
				relState.xPostedPrs = [...new Set([...(relState.xPostedPrs || []), ...(out.x.postedPrs || [])])];
				relState.xUpdatedAt = new Date().toISOString();
				if (out.x.error) relState.xLastError = out.x.error;
				else delete relState.xLastError;
				saveState(statePath, state);
			}
		}
		if (platform === "linkedin" || platform === "all") {
			out.linkedin = await postToLinkedin(plan.linkedin, {
				env,
				tmpDir,
				dryRun,
				keepCompiled,
				urlCache,
				compiledCache,
				fps,
				compileOpts,
				compiledVideo,
			});
			if (!dryRun && statePath && relState && !out.linkedin.skipped) {
				if (out.linkedin.ok) {
					if (!relState.linkedinPostUrn) relState.linkedinPostUrn = out.linkedin.postUrn;
					relState.linkedinPostUrns = [
						...new Set([...(relState.linkedinPostUrns || []), out.linkedin.postUrn].filter(Boolean)),
					];
					relState.linkedinUrls = [
						...new Set([...(relState.linkedinUrls || []), out.linkedin.url].filter(Boolean)),
					];
					relState.linkedinPostedPrs = [
						...new Set([...(relState.linkedinPostedPrs || []), ...(out.linkedin.postedPrs || [])]),
					];
					relState.linkedinUpdatedAt = new Date().toISOString();
					delete relState.linkedinLastError;
				} else if (out.linkedin.error) {
					relState.linkedinLastError = out.linkedin.error;
				}
				saveState(statePath, state);
			}
		}
		if ((platform === "youtube" || platform === "all") && plan.youtube?.title) {
			out.youtube = await postToYoutube(plan.youtube, {
				env,
				tmpDir,
				dryRun,
				keepYoutube,
				urlCache,
				compiledCache,
				fps,
				compileOpts,
				compiledVideo,
			});
			if (!dryRun && statePath && relState && !out.youtube.skipped) {
				if (out.youtube.ok) {
					if (!relState.youtubeVideoId) relState.youtubeVideoId = out.youtube.videoId;
					relState.youtubeUrl = out.youtube.url;
					relState.youtubePrivacyStatus = out.youtube.privacyStatus;
					relState.youtubePostedPrs = [
						...new Set([...(relState.youtubePostedPrs || []), ...(out.youtube.postedPrs || [])]),
					];
					relState.youtubeUpdatedAt = new Date().toISOString();
					delete relState.youtubeLastError;
				} else if (out.youtube.error) {
					relState.youtubeLastError = out.youtube.error;
				}
				saveState(statePath, state);
			}
		}

		console.log(JSON.stringify(out, null, 2));
		if (
			(out.x && out.x.ok === false) ||
			(out.linkedin && out.linkedin.ok === false) ||
			(out.youtube && out.youtube.ok === false)
		) {
			process.exitCode = 1;
		}
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

export {
	loadContributorsCsv,
	loadState,
	postToLinkedin,
	postToX,
	postToYoutube,
	resolveReleaseContributors,
	resolveVideoMedia,
	saveContributorsCsv,
	saveState,
};

const isEntry =
	Boolean(process.argv[1]) &&
	pathToFileURL(fs.realpathSync(path.resolve(process.argv[1]))).href === import.meta.url;
if (isEntry) {
	main().catch((err) => {
		console.error(err instanceof Error ? err.message : String(err));
		process.exit(1);
	});
}
