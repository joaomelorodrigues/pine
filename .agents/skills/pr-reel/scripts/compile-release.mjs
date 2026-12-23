#!/usr/bin/env node
// Compiles one or more PR reel MP4s into a single release compilation MP4 with
// Pine brand intro, per-feature intertitles, outro, and pure cross-fade transitions.
// Supports every video format & resolution produced by pr-reel / device-reel
// (16:9, 9:16, 1:1, 4:5, 16:10, 4:3, 21:9, or arbitrary WxH) in Dark and Light modes.
//
// Usage:
//   node .agents/skills/pr-reel/scripts/compile-release.mjs \
//     --out compiled.mp4 --tag v0.97.0 --theme dark --format auto \
//     --manifest clips.json
//
//   node .agents/skills/pr-reel/scripts/compile-release.mjs \
//     --out compiled.mp4 --tag v0.97.0 clip1.mp4 clip2.mp4

import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadBrand, resolveBrandDir } from "./brand.mjs";
import {
	deriveReleasePalette,
	measureBackdropLuminance,
	resolveRecommendedTheme,
	VALID_THEMES,
} from "./derive-palette.mjs";

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const LOCAL_CARDS_DIR = path.resolve(__dirname, "../templates/cards");
const PINE_CARD_RENDERER = path.join(LOCAL_CARDS_DIR, "render-card.py");
const FORMATS_PATH = path.join(LOCAL_CARDS_DIR, "formats.json");
const FORMATS_SPEC = JSON.parse(fs.readFileSync(FORMATS_PATH, "utf8"));

export const PRESET_FORMATS = FORMATS_SPEC.presets;

export const DEFAULT_INTRO_SEC = 2.8;
export const DEFAULT_OUTRO_SEC = 2.8;
export const DEFAULT_CARD_SEC = "auto";

/**
 * Computes transition-compensated reading duration for a feature intertitle card.
 * Cross-fades eat `transitionSec` on both sides (`2 * transitionSec`), so a short fixed card
 * leaves < 1s of opaque text. Hold scales comfortably with word count (~3.5 words/sec + 0.7s
 * visual acquisition, clamped [1.9s, 3.6s]) plus fade overhead.
 * @param {string} title
 * @param {{ subtitle?: string; transitionSec?: number; minHoldSec?: number; maxHoldSec?: number; wordsPerSec?: number }} [opts]
 * @returns {number}
 */
export function computeCardDurationSec(
	title,
	{ subtitle = "", transitionSec = 0.42, minHoldSec = 1.9, maxHoldSec = 3.6, wordsPerSec = 3.5 } = {},
) {
	const text = [title, subtitle].filter(Boolean).join(" ").trim();
	const words = text ? text.split(/\s+/).filter(Boolean).length : 0;
	const rawHold = 0.7 + words / wordsPerSec;
	const holdSec = Math.min(maxHoldSec, Math.max(minHoldSec, rawHold));
	const fadeOverhead = 2 * Math.max(0, Number(transitionSec) || 0);
	return Number((holdSec + fadeOverhead).toFixed(2));
}

/**
 * Computes a safe ffmpeg encode timeout for multi-clip compilations.
 * 10-bit HEVC (`libx265 -preset slow -crf 8`) at 1080p60 on 10+ clips easily exceeds 5 minutes,
 * so the floor scales with codec, resolution, and segment count.
 * @param {{ isHighRes?: boolean; codec?: string; segmentCount?: number }} [opts]
 * @returns {number}
 */
export function computeEncodeTimeoutMs({ isHighRes = false, codec = "hevc", segmentCount = 1 } = {}) {
	const baseMs = isHighRes || codec === "hevc" ? 1_800_000 : 600_000;
	const perSegmentMs = isHighRes || codec === "hevc" ? 90_000 : 30_000;
	const count = Math.max(1, Number(segmentCount) || 1);
	return Math.max(baseMs, count * perSegmentMs);
}

/**
 * Brand-curated transitions aligned with `pmndre/brand` (zero gradients, strict right angles,
 * pixel-square geometry, quiet Swiss rigor).
 */
export const BRAND_TRANSITIONS = {
	fade: { xfade: "fade", defaultSec: 0.42, description: "Quiet optical cross-fade (default)" },
	dip: { xfadeDark: "fadeblack", xfadeLight: "fadewhite", defaultSec: 0.42, description: "Dip through dark/light ground (zero text-over-bezel ghosting)" },
	pixel: { xfade: "pixelize", defaultSec: 0.42, description: "Square-block pixel dissolve echoing Pine's 240x240 pixel wordmark" },
	wipe: { xfade: "wipeleft", defaultSec: 0.36, description: "Razor-straight horizontal Swiss rule wipe (zero blur)" },
	cover: { xfade: "coverleft", defaultSec: 0.36, description: "Flat editorial plate slide" },
	cut: { xfade: null, defaultSec: 0, description: "Dry brutalist hard cut (0s)" },
};

export function resolveTransition(name = "fade", theme = "dark") {
	const key = String(name || "fade").trim().toLowerCase();
	const spec = BRAND_TRANSITIONS[key];
	if (!spec) {
		throw new Error(
			`Unsupported --transition "${name}". Expected one of: ${Object.keys(BRAND_TRANSITIONS).join(", ")}`,
		);
	}
	const xfade = spec.xfade !== undefined ? spec.xfade : theme === "light" ? spec.xfadeLight : spec.xfadeDark;
	return { name: key, xfade, defaultSec: spec.defaultSec };
}

const THEME_BG = {
	dark: "#1b1e28",
	light: "#ededeb",
};

const MIME_TYPES = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".woff2": "font/woff2",
	".svg": "image/svg+xml",
	".json": "application/json; charset=utf-8",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".webp": "image/webp",
};

export const VALID_DA_MODES = ["full", "soft"];

function attachPineCardRenderer(da) {
	if (!da) return null;
	if (!da.rendererPath && da.studioModule && fs.existsSync(PINE_CARD_RENDERER)) {
		return {
			...da,
			renderer: "render-card.py",
			rendererPath: PINE_CARD_RENDERER,
		};
	}
	return da;
}

/**
 * Splits a combined `--direction` spec (`swiss-flat/paper`, `swiss-flat:paper`)
 * into `{ da, look }`.
 * Delegates canonical parsing to `@pmndre/brand`.
 */
export function parseDirectionAndLookSpec(daSpec, lookOverride = null, { brandDir = process.env.PINE_BRAND_DIR || null } = {}) {
	const brand = loadBrand(brandDir);
	const parsed = brand.parseDirectionAndLookSpec(daSpec, lookOverride);
	return { da: parsed.direction, look: parsed.look };
}

/**
 * Lists all canonical shared looks from `@pmndre/brand` (`looks/<slug>/`).
 */
export function listLooks({ brandDir = process.env.PINE_BRAND_DIR || null } = {}) {
	const brand = loadBrand(brandDir);
	return brand.listLooks({ rootDir: brand.brandDir });
}

/**
 * Resolves a canonical shared look (`looks/<slug>/`) from `@pmndre/brand` or a local directory path.
 */
export function resolveLook(lookSpec, { brandDir = process.env.PINE_BRAND_DIR || null, strict = false } = {}) {
	if (!lookSpec || !String(lookSpec).trim()) return null;
	const brand = loadBrand(brandDir);
	return brand.resolveLook(lookSpec, { rootDir: brand.brandDir, strict });
}

const BLENDER_CANDIDATES = [
	process.env.BLENDER_PATH,
	"/Applications/Blender.app/Contents/MacOS/Blender",
	"/opt/homebrew/bin/blender",
	"/usr/local/bin/blender",
	"/usr/bin/blender",
].filter(Boolean);

function findBlenderBinary() {
	for (const candidate of BLENDER_CANDIDATES) {
		if (fs.existsSync(candidate)) return candidate;
	}
	try {
		const found = execFileSync("which", ["blender"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
		if (found && fs.existsSync(found)) return found;
	} catch {
		// not on PATH
	}
	return null;
}

/**
 * Lists all canonical art directions from `@pmndre/brand` (`directions/<slug>/`),
 * attaching Pine's local Cycles card renderer (`templates/cards/render-card.py`)
 * to directions that provide a `studioModule`.
 */
export function listArtDirections({ brandDir = process.env.PINE_BRAND_DIR || null } = {}) {
	const brand = loadBrand(brandDir);
	return brand.listDirections({ rootDir: brand.brandDir }).map(attachPineCardRenderer);
}

/**
 * Resolves an art direction (`--direction <slug|slug/look|path>`) plus optional `--look <slug>`
 * from `@pmndre/brand` (or a local directory / `.css` file).
 * Returns `null` when `daSpec` is omitted.
 */
export function resolveArtDirection(daSpec, { brandDir = process.env.PINE_BRAND_DIR || null, look = null } = {}) {
	if (!daSpec || !String(daSpec).trim()) return null;
	const brand = loadBrand(brandDir);
	return attachPineCardRenderer(brand.resolveDirection(daSpec, { look, rootDir: brand.brandDir }));
}

const CHROME_CANDIDATES = [
	process.env.CHROME_PATH,
	"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
	"/Applications/Chromium.app/Contents/MacOS/Chromium",
	"/usr/bin/google-chrome",
	"/usr/bin/chromium",
	"/usr/bin/chromium-browser",
].filter(Boolean);

function toEven(n) {
	const v = Math.max(2, Math.round(n));
	return v % 2 === 0 ? v : v + 1;
}

/**
 * Parses a format preset name ("16:9", "9:16", "1:1", "4:5", "16:9-hd", ...)
 * or an explicit "WxH" string into `{ width, height, label }`.
 * Returns `null` for `"auto"`.
 */
export function parseFormat(format) {
	if (!format || format === "auto") return null;
	const key = String(format).trim().toLowerCase();
	if (PRESET_FORMATS[key]) {
		const p = PRESET_FORMATS[key];
		return { width: toEven(p.width), height: toEven(p.height), label: key };
	}
	const m = /^(\d{2,5})[x×](\d{2,5})$/i.exec(key);
	if (m) {
		const width = toEven(Number(m[1]));
		const height = toEven(Number(m[2]));
		return { width, height, label: `${width}x${height}` };
	}
	const known = Object.keys(PRESET_FORMATS).join(", ");
	throw new Error(`Unsupported --format "${format}". Use "auto", "WxH", or one of: ${known}`);
}

/**
 * Probes `{ width, height, durationSec, fps }` for a video file via ffprobe.
 */
export function probeVideo(videoPath) {
	const out = execFileSync(
		"ffprobe",
		[
			"-v",
			"error",
			"-show_entries",
			"stream=codec_type,width,height,r_frame_rate:format=duration",
			"-of",
			"json",
			videoPath,
		],
		{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
	);
	const data = JSON.parse(out);
	const streams = Array.isArray(data.streams) ? data.streams : [];
	const stream = streams.find((s) => s.codec_type === "video") ?? streams[0] ?? {};
	const hasAudio = streams.some((s) => s.codec_type === "audio");
	const width = Number(stream.width) || 1280;
	const height = Number(stream.height) || 720;
	const durationSec = Number(data.format?.duration) || 0;
	let fps = 30;
	if (typeof stream.r_frame_rate === "string" && stream.r_frame_rate.includes("/")) {
		const [num, den] = stream.r_frame_rate.split("/").map(Number);
		if (num > 0 && den > 0) fps = Math.round((num / den) * 100) / 100;
	}
	return { width: toEven(width), height: toEven(height), durationSec, fps, hasAudio };
}

/**
 * Resolves output `{ width, height, label }` from `--format` and probed input clips.
 */
export function resolveTargetDimensions(format, clipProbes = []) {
	const explicit = parseFormat(format);
	if (explicit) return explicit;
	const first = clipProbes.find((p) => p && p.width > 0 && p.height > 0);
	if (first) {
		return {
			width: toEven(first.width),
			height: toEven(first.height),
			label: `${toEven(first.width)}x${toEven(first.height)}`,
		};
	}
	return { width: 1280, height: 720, label: "16:9" };
}

/**
 * Formats seconds as a clickable X / YouTube chapter timestamp (`0:00`, `0:14`, `1:05`, `1:02:03`).
 */
export function formatTimestamp(sec) {
	const total = Math.max(0, Math.floor(Number(sec) || 0));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	if (h > 0) {
		return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
	}
	return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Builds an ordered list of video chapters from compilation segments and their exact xfade
 * start offsets (`segmentOffsets`). First chapter always starts at `0:00`.
 */
export function buildChapterList(segments, segmentOffsets, totalDurationSec) {
	const raw = [];
	for (let i = 0; i < segments.length; i++) {
		const seg = segments[i];
		if (!seg.chapterTitle) continue;
		const startSec = i === 0 ? 0 : Math.max(0, Number(segmentOffsets[i]) || 0);
		raw.push({
			startSec: Math.round(startSec * 1000) / 1000,
			title: String(seg.chapterTitle).trim(),
			...(seg.prNumber ? { prNumber: seg.prNumber } : {}),
		});
	}
	if (raw.length === 0) return [];
	if (raw[0].startSec > 0) raw[0].startSec = 0;
	const endTotal = Math.max(0, Math.round((Number(totalDurationSec) || 0) * 1000) / 1000);
	return raw.map((ch, idx) => {
		const nextStart = idx + 1 < raw.length ? raw[idx + 1].startSec : endTotal;
		const endSec = Math.max(ch.startSec, nextStart);
		return {
			...ch,
			endSec,
			time: formatTimestamp(ch.startSec),
		};
	});
}

/**
 * Formats chapters as a standard `;FFMETADATA1` document for embedding into MP4 via ffmpeg.
 */
export function formatFfmetadataChapters(chapters, { title = "" } = {}) {
	const escape = (val) => String(val ?? "").replace(/([=;#\\\n])/g, "\\$1");
	const lines = [";FFMETADATA1"];
	if (title) lines.push(`title=${escape(title)}`);
	for (const ch of chapters) {
		const startMs = Math.max(0, Math.round(ch.startSec * 1000));
		const endMs = Math.max(startMs + 1, Math.round(ch.endSec * 1000));
		lines.push("", "[CHAPTER]", "TIMEBASE=1/1000", `START=${startMs}`, `END=${endMs}`, `title=${escape(ch.title)}`);
	}
	return `${lines.join("\n")}\n`;
}

/**
 * Formats chapters as newline-separated clickable timestamps (`0:00 pine v0.97.0\n0:02 ...`)
 * compatible with X, YouTube, and LinkedIn descriptions.
 */
export function formatChapterTimestamps(chapters) {
	if (!Array.isArray(chapters) || chapters.length === 0) return "";
	return chapters.map((ch) => `${ch.time} ${ch.title}`).join("\n");
}

/**
 * Builds the ffmpeg filter_complex graph chaining normalized segments with a brand-curated
 * transition (`fade`, `dip`, `pixel`, `wipe`, `cover`, or `cut`).
 *
 * @param {Array<{ durationSec: number }>} segments
 * @param {{ width: number; height: number; fps: number; fadeSec?: number; transition?: string; transitionSec?: number | null; theme?: string; padColor: string; codec?: "hevc" | "h264" }} opts
 */
export function buildXfadeFilterGraph(
	segments,
	{ width, height, fps, fadeSec = 0.42, transition = "fade", transitionSec = null, theme = "dark", padColor, codec = "hevc" },
) {
	if (segments.length === 0) throw new Error("buildXfadeFilterGraph: at least one segment is required");

	const pixFmt = codec === "h264" ? "yuv420p" : "yuv420p10le";
	const includeAudio = segments.some((s) => Boolean(s.hasAudio));
	const normFilters = segments.map(
		(_, i) =>
			`[${i}:v]fps=${fps},scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,` +
			`pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=${padColor},` +
			`scale=out_color_matrix=bt709:out_range=tv:flags=spline+accurate_rnd+full_chroma_int,` +
			`setsar=1,format=${pixFmt},settb=AVTB,setpts=PTS-STARTPTS[v${i}]`,
	);
	const audioNormFilters = includeAudio
		? segments.map((s, i) => {
				const dur = Math.max(0.01, Number(s.durationSec) || 0.01).toFixed(3);
				return s.hasAudio
					? `[${i}:a]aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,asetpts=PTS-STARTPTS,apad,atrim=duration=${dur},asetpts=PTS-STARTPTS[a${i}]`
					: `anullsrc=r=48000:cl=stereo:d=${dur}[a${i}]`;
			})
		: [];

	if (segments.length === 1) {
		return {
			filterComplex: includeAudio ? `${normFilters[0]};${audioNormFilters[0]}` : normFilters[0],
			outputLabel: "[v0]",
			audioOutputLabel: includeAudio ? "[a0]" : null,
			totalDurationSec: segments[0].durationSec,
			segmentOffsets: [0],
		};
	}

	const tr = resolveTransition(transition, theme);
	const durSec = transitionSec !== null && transitionSec !== undefined ? Number(transitionSec) : fadeSec ?? tr.defaultSec;

	if (!tr.xfade || durSec <= 0) {
		const concatInputs = segments.map((_, i) => `[v${i}]`).join("");
		const segmentOffsets = [];
		let acc = 0;
		for (const s of segments) {
			segmentOffsets.push(acc);
			acc += s.durationSec;
		}
		const audioParts = includeAudio
			? `;${audioNormFilters.join(";")};${segments.map((_, i) => `[a${i}]`).join("")}concat=n=${segments.length}:v=0:a=1[aout]`
			: "";
		return {
			filterComplex: `${normFilters.join(";")};${concatInputs}concat=n=${segments.length}:v=1:a=0[vout]${audioParts}`,
			outputLabel: "[vout]",
			audioOutputLabel: includeAudio ? "[aout]" : null,
			totalDurationSec: acc,
			segmentOffsets,
			transition: tr.name,
			transitionSec: 0,
		};
	}

	const chain = [];
	const audioChain = [];
	const segmentOffsets = [0];
	let currentLabel = "[v0]";
	let currentAudioLabel = "[a0]";
	let runningDuration = segments[0].durationSec;

	for (let i = 1; i < segments.length; i++) {
		const nextDur = segments[i].durationSec;
		const safeDur = Math.max(0.05, Math.min(durSec, runningDuration * 0.45, nextDur * 0.45));
		const offset = Math.max(0, runningDuration - safeDur);
		segmentOffsets.push(offset);
		const outLabel = i === segments.length - 1 ? "[vout]" : `[xf${i}]`;
		chain.push(
			`${currentLabel}[v${i}]xfade=transition=${tr.xfade}:duration=${safeDur.toFixed(3)}:offset=${offset.toFixed(3)}${outLabel}`,
		);
		currentLabel = outLabel;
		if (includeAudio) {
			const aOutLabel = i === segments.length - 1 ? "[aout]" : `[axf${i}]`;
			audioChain.push(
				`${currentAudioLabel}[a${i}]acrossfade=d=${safeDur.toFixed(3)}:c1=tri:c2=tri${aOutLabel}`,
			);
			currentAudioLabel = aOutLabel;
		}
		runningDuration = offset + nextDur;
	}

	const audioGraph = includeAudio ? `;${audioNormFilters.join(";")};${audioChain.join(";")}` : "";
	return {
		filterComplex: `${normFilters.join(";")};${chain.join(";")}${audioGraph}`,
		outputLabel: currentLabel,
		audioOutputLabel: includeAudio ? currentAudioLabel : null,
		totalDurationSec: runningDuration,
		segmentOffsets,
		transition: tr.name,
		transitionSec: durSec,
	};
}

function resolveBrandAssetsRoot(brandDir) {
	const primary = resolveBrandDir(brandDir);
	if (fs.existsSync(path.join(primary, "tokens/pine.css"))) {
		return primary;
	}
	const fallback = resolveBrandDir(null);
	return fs.existsSync(path.join(fallback, "tokens/pine.css")) ? fallback : primary;
}

/**
 * Resolves the canonical HTML/CSS title-card templates directory from `@pmndre/brand/cards/`
 * (supporting explicit `--brand-dir` overrides with fallback to the canonical checkout).
 */
export function resolveBrandCardsDir(brandDir = null) {
	const primary = resolveBrandDir(brandDir);
	const primaryCards = path.join(primary, "cards");
	if (fs.existsSync(path.join(primaryCards, "intro.html"))) {
		return primaryCards;
	}
	const fallback = resolveBrandDir(null);
	const fallbackCards = path.join(fallback, "cards");
	if (fs.existsSync(path.join(fallbackCards, "intro.html"))) {
		return fallbackCards;
	}
	throw new Error(
		`Generic card templates (cards/intro.html) not found in @pmndre/brand (${primaryCards}). Update pmndre/brand to include cards/.`,
	);
}

/**
 * Dynamically injects canonical SVG marks from `@pmndre/brand/logos/` into any
 * `<svg ... data-brand-logo="<slug>" ...>...</svg>` placeholder (with optional
 * `?logo=<slug>` override) so brand logo updates in `pmndre/brand` apply
 * automatically without editing consumer repos.
 */
export function injectBrandLogos(html, brandDir, logoOverride = null) {
	if (!html || !brandDir) return html;
	const logosDir = path.join(brandDir, "logos");
	if (!fs.existsSync(logosDir)) return html;
	const safeOverride =
		typeof logoOverride === "string" && /^[a-z0-9-]+$/i.test(logoOverride.trim())
			? logoOverride.trim()
			: null;
	return html.replace(
		/<svg\b([^>]*\bdata-brand-logo="([a-z0-9-]+)"[^>]*)>[\s\S]*?<\/svg>/gi,
		(fullMatch, attrs, defaultSlug) => {
			const slug = safeOverride || defaultSlug;
			const candidates = [
				path.join(logosDir, `${slug}-dark.svg`),
				path.join(logosDir, `${slug}.svg`),
				path.join(logosDir, `${slug}-light.svg`),
			];
			const svgFile = candidates.find((p) => fs.existsSync(p));
			if (!svgFile) return fullMatch;
			const rawSvg = fs.readFileSync(svgFile, "utf8");
			const openMatch = /<svg\b([^>]*)>([\s\S]*?)<\/svg>/i.exec(rawSvg);
			if (!openMatch) return fullMatch;
			const [, srcAttrs, srcInner] = openMatch;
			const vbMatch = /\bviewBox="([^"]+)"/i.exec(srcAttrs);
			let nextAttrs = safeOverride
				? attrs.replace(/\bdata-brand-logo="[^"]*"/i, `data-brand-logo="${slug}"`)
				: attrs;
			if (vbMatch) {
				if (/\bviewBox="[^"]*"/i.test(nextAttrs)) {
					nextAttrs = nextAttrs.replace(/\bviewBox="[^"]*"/i, `viewBox="${vbMatch[1]}"`);
				} else {
					nextAttrs = `${nextAttrs} viewBox="${vbMatch[1]}"`;
				}
			}
			const themedInner = srcInner
				.trim()
				.replace(/\bfill="(?!none\b|currentColor\b)[^"]*"/gi, 'fill="currentColor"');
			return `<svg${nextAttrs}>\n          ${themedInner}\n        </svg>`;
		},
	);
}

/**
 * Starts a local read-only HTTP server serving `@pmndre/brand`'s generic card HTML/CSS
 * templates (`cards/`), canonical `tokens/pine.css`, `fonts/*`, `logos/*`, and the active
 * art direction stylesheet (served under `/da/*` and linked into card HTML).
 */
function startCardServer(brandDir, tokensCssOverride = null, direction = null) {
	const resolvedBrand = resolveBrandAssetsRoot(brandDir);
	const brandCardsDir = resolveBrandCardsDir(brandDir);

	const server = http.createServer((req, res) => {
		const urlObj = new URL(req.url || "/", "http://127.0.0.1");
		const pathname = decodeURIComponent(urlObj.pathname).replace(/^\/+/, "");
		if (!pathname || pathname.includes("..")) {
			res.writeHead(400).end("Bad Request");
			return;
		}

		if ((pathname === "tokens.css" || pathname === "tokens/pine.css") && tokensCssOverride) {
			res.writeHead(200, { "Content-Type": MIME_TYPES[".css"] });
			res.end(tokensCssOverride);
			return;
		}

		// Serve active art direction stylesheet and any relative assets under /da/*
		if (direction && pathname.startsWith("da/")) {
			const rel = pathname.slice(3);
			if (!rel || rel.includes("..")) {
				res.writeHead(400).end("Bad Request");
				return;
			}
			const daFile = path.resolve(direction.dir, rel);
			const dirPrefix = direction.dir.endsWith(path.sep) ? direction.dir : `${direction.dir}${path.sep}`;
			if (daFile !== direction.dir && !daFile.startsWith(dirPrefix)) {
				res.writeHead(403).end("Forbidden");
				return;
			}
			if (!fs.existsSync(daFile) || !fs.statSync(daFile).isFile()) {
				res.writeHead(404).end("Not Found");
				return;
			}
			const ext = path.extname(daFile).toLowerCase();
			res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
			fs.createReadStream(daFile).pipe(res);
			return;
		}

		// Serve canonical brand assets (tokens, fonts, logos) and generic card templates from @pmndre/brand
		let filePath = path.join(brandCardsDir, pathname);
		if (resolvedBrand) {
			if (pathname === "tokens.css" || pathname === "tokens/pine.css") {
				const brandCss = fs
					.readFileSync(path.join(resolvedBrand, "tokens/pine.css"), "utf8")
					.replaceAll("../fonts/", "./fonts/");
				res.writeHead(200, { "Content-Type": MIME_TYPES[".css"] });
				res.end(brandCss);
				return;
			}
			if (pathname.startsWith("fonts/") || pathname.startsWith("logos/")) {
				const candidate = path.join(resolvedBrand, pathname);
				if (fs.existsSync(candidate)) filePath = candidate;
			}
		}

		if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
			res.writeHead(404).end("Not Found");
			return;
		}
		const ext = path.extname(filePath).toLowerCase();
		if (pathname === "card-base.css") {
			const css = fs
				.readFileSync(filePath, "utf8")
				.replaceAll("../tokens/pine.css", "./tokens.css");
			res.writeHead(200, { "Content-Type": MIME_TYPES[".css"] });
			res.end(css);
			return;
		}
		if (ext === ".html") {
			const logoParam = urlObj.searchParams.get("logo");
			let html = injectBrandLogos(fs.readFileSync(filePath, "utf8"), resolvedBrand, logoParam);
			if (direction) {
				const safeSlug = String(direction.slug).replace(/[^a-zA-Z0-9_-]/g, "");
				const cssHref = `./da/${direction.stylesheet.split("/").map(encodeURIComponent).join("/")}`;
				html = html
					.replace(/<html\b([^>]*)>/i, `<html$1 data-da="${safeSlug}">`)
					.replace(/<\/head>/i, `  <link rel="stylesheet" href="${cssHref}" />\n</head>`);
			}
			res.writeHead(200, { "Content-Type": MIME_TYPES[".html"] });
			res.end(html);
			return;
		}
		res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
		fs.createReadStream(filePath).pipe(res);
	});

	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const addr = server.address();
			resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
		});
	});
}

function resolvePlaywright() {
	const require = createRequire(import.meta.url);
	const searchPaths = [
		__dirname,
		process.cwd(),
		path.resolve(__dirname, "../../../.."),
		path.resolve(__dirname, "../../../../desktop"),
	];
	for (const p of searchPaths) {
		try {
			return require(require.resolve("playwright", { paths: [p] }));
		} catch {
			// try next
		}
	}
	return null;
}

function findChromeBinary() {
	for (const candidate of CHROME_CANDIDATES) {
		if (fs.existsSync(candidate)) return candidate;
	}
	return null;
}

/**
 * Renders one or more title cards to exact `width x height` PNG files offline.
 * In `full` mode, invokes the art direction's dynamic Blender Cycles renderer (`cards.renderer`)
 * when available; otherwise renders HTML cards via Playwright Chromium / Google Chrome with `cards.css`.
 */
export async function renderCards(
	jobs,
	{
		width,
		height,
		brandDir = null,
		tokensCss = null,
		direction = null,
		daMode = "full",
		polarity = null,
		palette = null,
		samples = null,
	},
) {
	if (jobs.length === 0) return { rendererUsed: "none" };

	if (daMode === "full" && direction?.rendererPath) {
		const blender = findBlenderBinary();
		if (blender) {
			const tmpPayloadDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-da-render-"));
			try {
				const resolvedBrand = resolveBrandAssetsRoot(brandDir);
				const jobsFile = path.join(tmpPayloadDir, "jobs.json");
				fs.writeFileSync(
					jobsFile,
					JSON.stringify({
						width,
						height,
						brandDir: resolvedBrand,
						studioModule: direction.studioModule || null,
						polarity: polarity || null,
						look: direction.look || null,
						lookJson: direction.lookJsonPath || null,
						...(palette ? { palette } : {}),
						...(samples != null ? { samples: Number(samples) } : {}),
						jobs,
					}),
					"utf8",
				);
				await execFileAsync(
					blender,
					["-b", "--python-exit-code", "1", "--python", direction.rendererPath, "--", "--jobs", jobsFile],
					{
						timeout: 600_000,
						maxBuffer: 20 * 1024 * 1024,
						env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
					},
				);
				for (const job of jobs) {
					if (!fs.existsSync(job.outPath) || fs.statSync(job.outPath).size < 100) {
						throw new Error(`Card renderer "${direction.renderer}" did not produce ${job.outPath}`);
					}
				}
				return { rendererUsed: "blender" };
			} finally {
				fs.rmSync(tmpPayloadDir, { recursive: true, force: true });
			}
		}
	}

	const { server, baseUrl } = await startCardServer(brandDir, tokensCss, direction);
	try {
		const pw = resolvePlaywright();
		if (pw?.chromium) {
			const browser = await pw.chromium.launch({ headless: true });
			try {
				const context = await browser.newContext({
					viewport: { width, height },
					deviceScaleFactor: 1,
				});
				const page = await context.newPage();
				for (const job of jobs) {
					const qs = new URLSearchParams(job.params).toString();
					await page.goto(`${baseUrl}/${job.template}?${qs}`, { waitUntil: "networkidle" });
					await page.evaluate(() => window.__cardFitReady ?? document.fonts.ready);
					await page.screenshot({
						path: job.outPath,
						clip: { x: 0, y: 0, width, height },
					});
				}
			} finally {
				await browser.close();
			}
			return { rendererUsed: direction?.rendererPath && daMode === "full" ? "css-fallback" : "css" };
		}

		const chrome = findChromeBinary();
		if (!chrome) {
			throw new Error(
				"Neither Playwright Chromium nor a local Google Chrome / Chromium binary was found to render title cards.",
			);
		}
		const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-chrome-cards-"));
		try {
			for (const job of jobs) {
				const qs = new URLSearchParams(job.params).toString();
				const url = `${baseUrl}/${job.template}?${qs}`;
				try {
					await execFileAsync(
						chrome,
						[
							"--headless=new",
							`--user-data-dir=${profileDir}`,
							"--disable-gpu",
							"--disable-background-networking",
							"--disable-breakpad",
							"--disable-crash-reporter",
							"--disable-sync",
							"--hide-scrollbars",
							"--no-first-run",
							"--no-default-browser-check",
							"--force-device-scale-factor=1",
							`--window-size=${width},${height}`,
							"--virtual-time-budget=2000",
							`--screenshot=${job.outPath}`,
							url,
						],
						{ timeout: 30_000, maxBuffer: 10 * 1024 * 1024 },
					);
				} catch (err) {
					// macOS Chrome --headless=new occasionally hits its teardown watchdog after
					// flushing the complete PNG to disk. Accept only if a valid PNG was written.
					const hasValidPng =
						fs.existsSync(job.outPath) &&
						fs.statSync(job.outPath).size > 100 &&
						fs.readFileSync(job.outPath).subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
					if (!hasValidPng) throw err;
				}
			}
		} finally {
			fs.rmSync(profileDir, { recursive: true, force: true });
		}
		return { rendererUsed: direction?.rendererPath && daMode === "full" ? "css-fallback" : "css" };
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
}

function cleanPrTitle(title) {
	if (!title) return "";
	return String(title)
		.replace(/^(feat|fix|chore|refactor|perf|docs|style|test|build|ci)(\([^)]*\))?:\s*/i, "")
		.replace(/\s*\(#\d+\)\s*$/, "")
		.trim();
}

function defaultDateLabel() {
	const d = new Date();
	const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
	return `${months[d.getMonth()]} ${d.getFullYear()}`;
}

function inferDirectionAndLookFromHistory(historyPaths, releaseTag) {
	if (!releaseTag || !Array.isArray(historyPaths) || historyPaths.length === 0) {
		return { direction: null, look: null };
	}
	const normTag = String(releaseTag).trim().toLowerCase().replace(/^v/, "");
	for (const p of historyPaths) {
		if (!p || !fs.existsSync(p)) continue;
		let data;
		try {
			data = JSON.parse(fs.readFileSync(p, "utf8"));
		} catch {
			continue;
		}
		const records = Array.isArray(data)
			? data
			: Array.isArray(data?.reels)
				? data.reels
				: Array.isArray(data?.entries)
					? data.entries
					: Object.values(data?.prs || {});
		for (let i = records.length - 1; i >= 0; i--) {
			const rec = records[i];
			if (!rec || typeof rec !== "object") continue;
			if (rec.retired || String(rec.status || "").toLowerCase() === "retired") continue;
			const recRel = String(rec.release || rec.targetRelease || "").trim().toLowerCase().replace(/^v/, "");
			if (!recRel || recRel !== normTag) continue;
			const dir = rec.direction || rec.da || null;
			const recLook = rec.look || null;
			if (dir && String(dir).trim()) {
				return {
					direction: String(dir).trim(),
					look: recLook && String(recLook).trim() ? String(recLook).trim() : null,
				};
			}
		}
	}
	return { direction: null, look: null };
}

/**
 * Compiles a release compilation video with optional Pine brand Intro, Feature intertitles,
 * Outro, and pure cross-fade transitions across any supported video format.
 */
export async function compileReleaseVideo({
	clips,
	outputPath,
	tag = "",
	summary = "",
	date = defaultDateLabel(),
	surfaces = "mobile · tablet · desktop",
	theme = "auto",
	da = null,
	daMode = "full",
	daSamples = null,
	format = "auto",
	fps = 60,
	transition = null,
	transitionSec = null,
	fadeSec = 0.42,
	introSec = DEFAULT_INTRO_SEC,
	cardSec = DEFAULT_CARD_SEC,
	outroSec = DEFAULT_OUTRO_SEC,
	titles = true,
	palette = null,
	harmony = "auto",
	seed = null,
	secondary = null,
	neutral = null,
	neutralVariant = null,
	tertiary = null,
	look = null,
	history = null,
	historyPaths = [],
	fromMedia = null,
	scheme = null,
	contrast = 0.25,
	colorMatch = false,
	brandMode = null,
	brandDir = process.env.PINE_BRAND_DIR || null,
	keepCardsDir = null,
	codec = "hevc",
	crf = null,
}) {
	if (!Array.isArray(clips) || clips.length === 0) {
		throw new Error("compileReleaseVideo: at least one clip is required");
	}
	const themeMode = String(theme || "auto").trim().toLowerCase();
	if (!VALID_THEMES.includes(themeMode)) {
		throw new Error(`Unsupported --theme "${theme}". Expected one of: ${VALID_THEMES.join(", ")}`);
	}
	const resolvedDaMode = String(daMode || "full").trim().toLowerCase();
	if (!VALID_DA_MODES.includes(resolvedDaMode)) {
		throw new Error(`Unsupported --da-mode "${daMode}". Expected one of: ${VALID_DA_MODES.join(", ")}`);
	}
	const resolvedHistoryPaths = [
		...(Array.isArray(historyPaths) ? historyPaths : historyPaths ? [historyPaths] : []),
		...(Array.isArray(history) ? history : history ? [history] : []),
	].filter(Boolean);

	const historyDa = inferDirectionAndLookFromHistory(resolvedHistoryPaths, tag);
	const effectiveDaSpec = da || historyDa.direction;
	const effectiveLookArg = look || (!da ? historyDa.look : null);
	const resolvedDirection = resolveArtDirection(effectiveDaSpec, { brandDir, look: effectiveLookArg });
	const strictDa = Boolean(resolvedDirection && resolvedDaMode === "full");

	const normalizedClips = clips.map((c, idx) => {
		const obj = typeof c === "string" ? { path: c } : c;
		if (!obj?.path || !fs.existsSync(obj.path)) {
			throw new Error(`Clip #${idx + 1} not found: ${obj?.path}`);
		}
		const probe = probeVideo(obj.path);
		if (!(probe.durationSec > 0)) {
			throw new Error(`Could not probe duration for clip: ${obj.path}`);
		}
		const baseTitle =
			(obj.cardTitle && String(obj.cardTitle).trim()) ||
			obj.title ||
			cleanPrTitle(obj.prTitle) ||
			path.basename(obj.path, path.extname(obj.path));
		const subtitle = String(obj.cardSubtitle ?? obj.subtitle ?? "").trim();
		const kicker =
			(obj.cardKicker && String(obj.cardKicker).trim()) ||
			obj.kicker ||
			(obj.surface ? obj.surface : `feature ${String(idx + 1).padStart(2, "0")}`);
		return {
			...obj,
			title: baseTitle,
			subtitle,
			kicker,
			headerRight: obj.headerRight || (obj.prNumber ? `pr #${obj.prNumber}` : ""),
			meta2: obj.meta2 || obj.device || "",
			probe,
		};
	});

	const clipPaths = normalizedClips.map((c) => c.path);
	const explicitMediaPaths = Array.isArray(fromMedia) ? fromMedia : fromMedia ? [fromMedia] : [];
	const requestedPalette = palette ?? (seed || explicitMediaPaths.length > 0 ? "auto" : "pmndre");
	const effectivePalette =
		strictDa && requestedPalette === "auto" && !seed && resolvedDirection?.palette
			? resolvedDirection.palette
			: requestedPalette;
	const effectiveHarmony =
		strictDa && harmony === "auto" && resolvedDirection?.harmony && resolvedDirection.harmony !== "auto"
			? resolvedDirection.harmony
			: harmony;
	const effectiveLook = look || (strictDa ? resolvedDirection?.look : null) || null;
	const effectiveBrandMode = brandMode || (strictDa ? resolvedDirection?.brandMode : null) || "harmonized";

	const derivedPalette = await deriveReleasePalette({
		seed,
		secondary,
		neutral,
		neutralVariant,
		tertiary,
		palette: effectivePalette,
		harmony: effectiveHarmony,
		look: effectiveLook,
		release: tag || null,
		historyPaths: resolvedHistoryPaths,
		mediaPaths: explicitMediaPaths,
		fallbackMediaPaths: clipPaths,
		scheme,
		contrast,
		colorMatch,
		brandMode: effectiveBrandMode,
	});

	// In `auto` polarity mode, honor an explicit fixed-polarity art direction/look first
	// (e.g. `basalt` -> `dark`, `alabaster` -> `light`); otherwise choose
	// Dark vs Light by polarity contrast / double inversion against the measured studio
	// backdrop luminance of the release clips (`Y >= 128` -> `dark`, `Y < 128` -> `light`).
	let effectiveBackdropLuminance = derivedPalette.backdropLuminance ?? null;
	let resolvedTheme = themeMode;
	if (themeMode === "auto") {
		if (strictDa && (resolvedDirection.polarity === "dark" || resolvedDirection.polarity === "light")) {
			resolvedTheme = resolvedDirection.polarity;
		} else {
			const isBaseline =
				derivedPalette.source === "baseline" ||
				derivedPalette.palette === "pmndre" ||
				derivedPalette.palette === "pmndre-mtb";
			if (isBaseline || derivedPalette.source === "media" || derivedPalette.source === "media-auto") {
				resolvedTheme = derivedPalette.recommendedTheme || "dark";
			} else {
				const measuredLum = measureBackdropLuminance(clipPaths);
				if (measuredLum !== null) effectiveBackdropLuminance = measuredLum;
				resolvedTheme = resolveRecommendedTheme({
					backdropLuminance: effectiveBackdropLuminance,
					look: derivedPalette.look,
					seed: derivedPalette.studioSeed || derivedPalette.seed,
					neutral: derivedPalette.neutral,
					isBaseline,
				});
			}
		}
	}

	const effectiveTransitionName = transition || resolvedDirection?.defaultTransition || "fade";
	const tr = resolveTransition(effectiveTransitionName, resolvedTheme);
	const resolvedTransitionSec =
		transitionSec !== null && transitionSec !== undefined
			? Number(transitionSec)
			: effectiveTransitionName !== "fade" && fadeSec === 0.42
				? tr.defaultSec
				: Number(fadeSec ?? tr.defaultSec);
	const activeTokens = derivedPalette.tokens[resolvedTheme];
	const derivedCardPalette =
		derivedPalette.seed && derivedPalette.source !== "baseline" && activeTokens
			? {
					bg: activeTokens.bg,
					ink: activeTokens.text,
					dim: activeTokens.dim,
					accent: activeTokens.brand,
				}
			: null;
	const directionBg = resolvedTheme === "light" ? resolvedDirection?.bgLight : resolvedDirection?.bgDark;
	const padColor = (derivedCardPalette ? activeTokens?.bg : directionBg) || activeTokens?.bg || THEME_BG[resolvedTheme];

	const target = resolveTargetDimensions(
		format,
		normalizedClips.map((c) => c.probe),
	);
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-compile-"));

	try {
		const cardJobs = [];
		/** @type {Array<{ kind: "image" | "video"; path: string; durationSec: number }>} */
		const segments = [];

		if (titles && introSec > 0) {
			const introPng = path.join(tmpDir, "00-intro.png");
			const rawIntroKicker =
				summary ||
				`${normalizedClips.length} ${normalizedClips.length === 1 ? "feature" : "features"}`;
			const introKicker = /^pine\b/i.test(rawIntroKicker) ? rawIntroKicker : `pine · ${rawIntroKicker}`;
			cardJobs.push({
				template: "intro.html",
				outPath: introPng,
				params: {
					theme: resolvedTheme,
					logo: "pine-mark",
					tag: tag || "pine",
					kicker: introKicker,
					meta4: date,
				},
			});
			segments.push({
				kind: "image",
				path: introPng,
				durationSec: introSec,
			});
		}

		for (let i = 0; i < normalizedClips.length; i++) {
			const clip = normalizedClips[i];
			const isAutoCard = cardSec === "auto" || cardSec === null || cardSec === undefined;
			const resolvedCardSec = isAutoCard
				? computeCardDurationSec(clip.title, {
						subtitle: clip.subtitle,
						transitionSec: resolvedTransitionSec,
					})
				: Number(cardSec);
			const hasCard = Boolean(titles && resolvedCardSec > 0);
			if (hasCard) {
				const cardPng = path.join(tmpDir, `card-${String(i + 1).padStart(2, "0")}.png`);
				cardJobs.push({
					template: "feature.html",
					outPath: cardPng,
					params: {
						theme: resolvedTheme,
						tag: tag || "release",
						index: String(i + 1),
						total: String(normalizedClips.length),
						headerLeft: tag ? `pine · ${tag}` : "pine",
						headerRight: clip.headerRight,
						kicker: clip.kicker,
						title: clip.title,
						subtitle: clip.subtitle,
						meta1: "pine.pmnd.re",
						meta3: clip.meta2 || "release reel",
					},
				});
				segments.push({
					kind: "image",
					path: cardPng,
					durationSec: resolvedCardSec,
					chapterTitle: clip.title,
					prNumber: clip.prNumber,
				});
			}
			segments.push({
				kind: "video",
				path: clip.path,
				durationSec: clip.probe.durationSec,
				hasAudio: Boolean(clip.probe.hasAudio),
				...(hasCard ? {} : { chapterTitle: clip.title, prNumber: clip.prNumber }),
			});
		}

		if (titles && outroSec > 0) {
			const outroPng = path.join(tmpDir, "99-outro.png");
			cardJobs.push({
				template: "outro.html",
				outPath: outroPng,
				params: {
					theme: resolvedTheme,
					logo: "pine-mark",
					tag: tag || "release",
					headerLeft: tag ? `pine · ${tag}` : "pine",
					headerRight: "local agents",
					url: "pine.pmnd.re",
					meta1: "github.com/pmndre/pine",
					meta3: "pmndre",
				},
			});
			segments.push({ kind: "image", path: outroPng, durationSec: outroSec });
		}

		let cardRendererUsed = "none";
		if (cardJobs.length > 0) {
			const renderMeta = await renderCards(cardJobs, {
				width: target.width,
				height: target.height,
				brandDir,
				tokensCss: derivedPalette.seed ? derivedPalette.css : null,
				direction: resolvedDirection,
				daMode: resolvedDaMode,
				polarity: resolvedTheme,
				palette: derivedCardPalette,
				samples: daSamples,
			});
			cardRendererUsed = renderMeta?.rendererUsed || "css";
			if (keepCardsDir) {
				fs.mkdirSync(keepCardsDir, { recursive: true });
				for (const job of cardJobs) {
					fs.copyFileSync(job.outPath, path.join(keepCardsDir, path.basename(job.outPath)));
				}
				if (derivedPalette.seed) {
					fs.writeFileSync(path.join(keepCardsDir, "tokens.css"), derivedPalette.css);
				}
				if (resolvedDirection) {
					fs.copyFileSync(resolvedDirection.cssPath, path.join(keepCardsDir, `da-${resolvedDirection.slug}.css`));
				}
			}
		}

		const resolvedCodec = codec === "h264" ? "h264" : "hevc";
		const resolvedCrf = crf != null && String(crf).trim() !== "" ? String(crf) : resolvedCodec === "hevc" ? "8" : "14";

		const { filterComplex, outputLabel, audioOutputLabel, totalDurationSec, segmentOffsets } = buildXfadeFilterGraph(segments, {
			width: target.width,
			height: target.height,
			fps,
			transition: tr.name,
			transitionSec: resolvedTransitionSec,
			theme: resolvedTheme,
			padColor,
			codec: resolvedCodec,
		});

		const chapters = buildChapterList(segments, segmentOffsets, totalDurationSec);
		const chaptersText = formatChapterTimestamps(chapters);
		const youtubeChaptersEligible =
			chapters.length >= 3 && chapters.every((ch) => ch.endSec - ch.startSec >= 10);
		let ffmetaPath = null;
		if (chapters.length > 0) {
			ffmetaPath = path.join(tmpDir, "chapters.ffmeta");
			fs.writeFileSync(ffmetaPath, formatFfmetadataChapters(chapters, { title: tag ? `pine ${tag}` : "pine" }), "utf8");
		}

		const outResolved = path.resolve(outputPath);
		fs.mkdirSync(path.dirname(outResolved), { recursive: true });
		const partial = path.join(path.dirname(outResolved), `.partial-${process.pid}.mp4`);

		const ffmpegArgs = ["-y", "-loglevel", "error"];
		for (const seg of segments) {
			if (seg.kind === "image") {
				// Always pass -framerate BEFORE -loop 1 so ffmpeg matches target fps exactly
				ffmpegArgs.push("-framerate", String(fps), "-loop", "1", "-t", seg.durationSec.toFixed(3), "-i", seg.path);
			} else {
				ffmpegArgs.push("-i", seg.path);
			}
		}
		if (ffmetaPath) {
			ffmpegArgs.push("-f", "ffmetadata", "-i", ffmetaPath);
		}
		const isHighRes = target.width >= 2560 || target.height >= 2560;
		const codecArgs =
			resolvedCodec === "h264"
				? [
						"-c:v",
						"libx264",
						"-preset",
						isHighRes ? "medium" : "slow",
						"-tune",
						"grain",
						"-crf",
						resolvedCrf,
						"-pix_fmt",
						"yuv420p",
					]
				: [
						"-c:v",
						"libx265",
						"-tag:v",
						"hvc1",
						"-preset",
						isHighRes ? "medium" : "slow",
						"-tune",
						"grain",
						"-crf",
						resolvedCrf,
						"-pix_fmt",
						"yuv420p10le",
					];
		ffmpegArgs.push(
			"-filter_complex",
			filterComplex,
			"-map",
			outputLabel,
			...(ffmetaPath ? ["-map_metadata", String(segments.length), "-map_chapters", String(segments.length)] : []),
			...codecArgs,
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
			...(audioOutputLabel
				? ["-map", audioOutputLabel, "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2"]
				: ["-an"]),
			partial,
		);

		const encodeTimeoutMs = computeEncodeTimeoutMs({
			isHighRes,
			codec: resolvedCodec,
			segmentCount: segments.length,
		});
		try {
			execFileSync("ffmpeg", ffmpegArgs, {
				stdio: ["ignore", "pipe", "pipe"],
				timeout: encodeTimeoutMs,
			});
			fs.renameSync(partial, outResolved);
		} catch (err) {
			fs.rmSync(partial, { force: true });
			throw err;
		}

		const finalProbe = probeVideo(outResolved);
		return {
			outputPath: outResolved,
			width: finalProbe.width,
			height: finalProbe.height,
			fps,
			hasAudio: Boolean(finalProbe.hasAudio),
			durationSec: finalProbe.durationSec || totalDurationSec,
			themeMode,
			theme: resolvedTheme,
			da: resolvedDirection
				? {
						slug: resolvedDirection.slug,
						name: resolvedDirection.name,
						mode: resolvedDaMode,
						cardRenderer: cardRendererUsed,
						source: resolvedDirection.source,
						dir: resolvedDirection.dir,
						stylesheet: resolvedDirection.stylesheet,
						renderer: resolvedDirection.renderer,
						studioModule: resolvedDirection.studioModule,
						wallpaper: resolvedDirection.wallpaper,
						polarity: resolvedDirection.polarity,
						defaultTransition: resolvedDirection.defaultTransition,
						look: resolvedDirection.look,
						looks: resolvedDirection.looks,
						defaultLook: resolvedDirection.defaultLook,
						lookDir: resolvedDirection.lookDir,
						lookFile: resolvedDirection.lookFile,
						lookJsonPath: resolvedDirection.lookJsonPath,
						preferredLook: resolvedDirection.look,
						engine: resolvedDirection.engine,
						samples: resolvedDirection.samples,
						palette: resolvedDirection.palette,
						harmony: resolvedDirection.harmony,
						brandMode: resolvedDirection.brandMode,
						soundKit: resolvedDirection.soundKit,
					}
				: null,
			backdropLuminance: effectiveBackdropLuminance,
			format: target.label,
			transition: tr.name,
			transitionSec: resolvedTransitionSec,
			palette: {
				source: derivedPalette.source,
				name: derivedPalette.palette,
				look: derivedPalette.look,
				harmonyMode: derivedPalette.harmonyMode,
				harmony: derivedPalette.harmony,
				studioSeed: derivedPalette.studioSeed,
				seed: derivedPalette.seed,
				scheme: derivedPalette.scheme,
				contrast: derivedPalette.contrast,
				brandMode: derivedPalette.brandMode,
				bg: activeTokens.bg,
				brand: activeTokens.brand,
			},
			cardCount: cardJobs.length,
			clipCount: normalizedClips.length,
			chapters,
			chaptersText,
			youtubeChaptersEligible,
		};
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

function argValue(args, name) {
	const i = args.indexOf(name);
	return i !== -1 && i + 1 < args.length ? args[i + 1] : null;
}

function argValues(args, name) {
	const out = [];
	for (let i = 0; i < args.length; i++) {
		if (args[i] === name && i + 1 < args.length) out.push(args[++i]);
	}
	return out;
}

function collectPositional(args) {
	const flagsWithVal = new Set([
		"--out",
		"--manifest",
		"--tag",
		"--summary",
		"--date",
		"--surfaces",
		"--theme",
		"--da",
		"--direction",
		"--da-mode",
		"--direction-mode",
		"--da-samples",
		"--format",
		"--fps",
		"--transition",
		"--transition-sec",
		"--fade",
		"--intro-sec",
		"--card-sec",
		"--outro-sec",
		"--palette",
		"--harmony",
		"--seed",
		"--secondary",
		"--neutral",
		"--neutral-variant",
		"--tertiary",
		"--look",
		"--history",
		"--from-media",
		"--scheme",
		"--contrast",
		"--brand-mode",
		"--brand-dir",
		"--keep-cards",
	]);
	const out = [];
	for (let i = 0; i < args.length; i++) {
		if (flagsWithVal.has(args[i])) {
			i++;
			continue;
		}
		if (args[i].startsWith("--")) continue;
		out.push(args[i]);
	}
	return out;
}

const HELP = `Usage:
  compile-release.mjs --out <compiled.mp4> [options] [clip1.mp4 clip2.mp4 ...]

Compiles one or more PR reels into a release compilation MP4 with Pine brand intro,
feature intertitles, outro, release-declined pmndre palette (via abernier/material-theme-builder),
and brand-curated transitions (zero gradients, Dark & Light).

Options:
  --out <file.mp4>       Output MP4 path (required)
  --manifest <file>      JSON manifest: { tag?, summary?, date?, theme?, format?, palette?, seed?, look?, transition?, clips: [...] }
  --tag <vX.Y.Z>         Release tag shown on intro
  --summary <text>       Short intro kicker (default: "<N> features")
  --date <text>          Intro date label (e.g. "dec 2026")
  --theme <auto|dark|light> Card polarity (default: auto polarity contrast — bright studio Y >= 128 -> dark, dark studio Y < 128 -> light)
  --direction <slug|path> Art direction pack (e.g. swiss-flat, swiss-flat/basalt, or local dir / .css path; alias --da)
  --direction-mode <full|soft> full (default: use DA Cycles renderer if present + enforce DA polarity/palette/transition) | soft (fast CSS cards only, keep auto palette/polarity; alias --da-mode)
  --da-samples <n>       Override Cycles samples when the active direction provides a studio renderer (default: auto 32 for <=720p, else DA final)
  --list-directions      List available art directions from @pmndre/brand, then exit (alias --list-da)
  --list-looks           List available shared looks from @pmndre/brand, then exit
  --format <preset|WxH>  auto (match first clip), 16:9, 16:9-hd, 16:9-4k, 16:10, 4:3, 21:9, 1:1, 1:1-sd, 4:5, 9:16, 9:16-sd, or WxH
  --fps <n>              Output frame rate (default: 60)
  --transition <preset>  fade (default), dip, pixel, wipe, cover, cut
  --transition-sec <sec> Transition duration in seconds (default: preset's, e.g. 0.42; alias --fade)
  --intro-sec <sec>      Intro card duration (default: 2.8; 0 to skip)
  --card-sec <auto|sec>  Per-feature intertitle duration (default: auto reading time + 2x transition; 0 to skip)
  --outro-sec <sec>      Outro card duration (default: 2.8; 0 to skip)
  --no-titles            Skip all title cards (transitions between clips only)
  --palette <name>       pmndre (default: canonical brand colors), auto (infer from history/look/clips), pmndre-mtb, or opt-in studio palette slug
  --harmony <mode>       auto (default: expressive for chromatic studios) | aligned | analogous | expressive | split-complementary | complementary | complementary-full | triadic
  --seed <hex>           Explicit primary seed hex (#rrggbb) for material-theme-builder
  --secondary <hex>      Optional secondary seed hex
  --neutral <hex>        Optional neutral surface seed hex
  --neutral-variant <h>  Optional neutralVariant hex (muted text & hairlines, per pmndre/pine 4a63623)
  --tertiary <hex>       Optional tertiary seed hex
  --look <slug>          Studio look name to infer seed (e.g. sage-plaster-atelier, nocturne-desk)
  --history <path>       History JSON (reel-performance.json / pr-reels-state.json); repeatable
  --from-media <path>    Image or MP4 to sample via MCU QuantizerCelebi + Score; repeatable
  --scheme <name>        M3 scheme: tonalSpot | content | neutral | fidelity | monochrome | vibrant | expressive
  --contrast <num>       M3 contrast in [-1, 1] (default: 0.25; 0 for desktop-app parity)
  --color-match          Enable M3 content colorMatch (default off, per pmndre/pine 4a63623)
  --brand-mode <mode>    harmonized (default: release accent) | locked (pmndre mint)
  --brand-dir <dir>      Optional local pmndre/brand checkout to override fonts/baseline tokens
  --keep-cards <dir>     Save rendered card PNGs (+ declined tokens.css) to <dir> for QA inspection
  --codec <hevc|h264>    Video codec: hevc (default, 10-bit hvc1) or h264 (8-bit yuv420p)
  --crf <n>              Encoder quality factor (default: 8 for hevc, 14 for h264)`;

async function runCli() {
	const args = process.argv.slice(2);
	if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
		console.log(HELP);
		return;
	}

	const cliBrandDir = argValue(args, "--brand-dir") ?? process.env.PINE_BRAND_DIR ?? null;
	if (args.includes("--list-looks")) {
		const directions = listArtDirections({ brandDir: cliBrandDir });
		for (const item of listLooks({ brandDir: cliBrandDir })) {
			const owners = directions.filter((d) => d.looks.includes(item.slug)).map((d) => d.slug).join(",") || "-";
			console.log(
				`${item.slug}\t[${item.source}] polarity=${item.polarity} bg=${item.palette?.bg || "-"} directions=${owners}\t${item.summary}`,
			);
		}
		return;
	}
	if (args.includes("--list-da") || args.includes("--list-directions")) {
		const list = listArtDirections({ brandDir: cliBrandDir });
		for (const item of list) {
			const eng = item.engine ? `${item.engine.draft}/${item.engine.final}` : "-";
			const looksStr = item.looks?.length ? item.looks.join(",") : item.look || "-";
			console.log(
				`${item.slug}\t[${item.source}] polarity=${item.directionPolarity || item.polarity} engine=${eng} looks=${looksStr} default=${item.defaultLook || item.look || "-"} transition=${item.defaultTransition || "fade"}\t${item.summary}`,
			);
		}
		return;
	}

	const outputPath = argValue(args, "--out");
	if (!outputPath) throw new Error("--out <file.mp4> is required");

	const manifestPath = argValue(args, "--manifest");
	const manifest = manifestPath ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : {};
	const positional = collectPositional(args);
	const clips = Array.isArray(manifest.clips) && manifest.clips.length > 0 ? manifest.clips : positional;

	const numOr = (flag, fallback) => {
		const raw = argValue(args, flag);
		return raw !== null ? Number(raw) : fallback;
	};
	const cliHistory = argValues(args, "--history");
	const historyPaths =
		cliHistory.length > 0 ? cliHistory : Array.isArray(manifest.historyPaths) ? manifest.historyPaths : [];
	const cliFromMedia = argValues(args, "--from-media");
	const fromMedia =
		cliFromMedia.length > 0
			? cliFromMedia
			: Array.isArray(manifest.fromMedia)
				? manifest.fromMedia
				: manifest.fromMedia ?? null;

	const transitionSecArg = argValue(args, "--transition-sec") ?? argValue(args, "--fade");

	const result = await compileReleaseVideo({
		clips,
		outputPath,
		tag: argValue(args, "--tag") ?? manifest.tag ?? "",
		summary: argValue(args, "--summary") ?? manifest.summary ?? "",
		date: argValue(args, "--date") ?? manifest.date ?? defaultDateLabel(),
		surfaces: argValue(args, "--surfaces") ?? manifest.surfaces ?? "mobile · tablet · desktop",
		theme: argValue(args, "--theme") ?? manifest.theme ?? "auto",
		da: argValue(args, "--direction") ?? argValue(args, "--da") ?? manifest.direction ?? manifest.da ?? null,
		daMode:
			argValue(args, "--direction-mode") ??
			argValue(args, "--da-mode") ??
			manifest.directionMode ??
			manifest.daMode ??
			"full",
		daSamples: numOr("--da-samples", manifest.daSamples ?? null),
		format: argValue(args, "--format") ?? manifest.format ?? "auto",
		fps: numOr("--fps", manifest.fps ?? 60),
		transition: argValue(args, "--transition") ?? manifest.transition ?? null,
		transitionSec: transitionSecArg !== null ? Number(transitionSecArg) : manifest.transitionSec ?? manifest.fadeSec ?? null,
		introSec: numOr("--intro-sec", manifest.introSec ?? DEFAULT_INTRO_SEC),
		cardSec: (() => {
			const raw = argValue(args, "--card-sec");
			if (raw !== null) return raw.trim().toLowerCase() === "auto" ? "auto" : Number(raw);
			return manifest.cardSec ?? DEFAULT_CARD_SEC;
		})(),
		outroSec: numOr("--outro-sec", manifest.outroSec ?? DEFAULT_OUTRO_SEC),
		titles: !args.includes("--no-titles") && manifest.titles !== false,
		palette: argValue(args, "--palette") ?? manifest.palette ?? null,
		harmony: argValue(args, "--harmony") ?? manifest.harmony ?? "auto",
		seed: argValue(args, "--seed") ?? manifest.seed ?? null,
		secondary: argValue(args, "--secondary") ?? manifest.secondary ?? null,
		neutral: argValue(args, "--neutral") ?? manifest.neutral ?? null,
		neutralVariant: argValue(args, "--neutral-variant") ?? manifest.neutralVariant ?? null,
		tertiary: argValue(args, "--tertiary") ?? manifest.tertiary ?? null,
		look: argValue(args, "--look") ?? manifest.look ?? null,
		codec: argValue(args, "--codec") ?? manifest.codec ?? "hevc",
		crf: argValue(args, "--crf") ?? manifest.crf ?? null,
		historyPaths,
		fromMedia,
		scheme: argValue(args, "--scheme") ?? manifest.scheme ?? null,
		contrast: numOr("--contrast", manifest.contrast ?? 0.25),
		colorMatch: args.includes("--color-match") || Boolean(manifest.colorMatch),
		brandMode: argValue(args, "--brand-mode") ?? manifest.brandMode ?? null,
		brandDir: argValue(args, "--brand-dir") ?? manifest.brandDir ?? process.env.PINE_BRAND_DIR ?? null,
		keepCardsDir: argValue(args, "--keep-cards") ?? null,
	});

	console.log(JSON.stringify(result, null, 2));
}

const isDirectMain =
	process.argv[1] &&
	fs.existsSync(process.argv[1]) &&
	fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);

if (isDirectMain) {
	runCli().catch((err) => {
		console.error(err?.stack || err?.message || String(err));
		process.exit(1);
	});
}
