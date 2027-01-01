#!/usr/bin/env node
// Resolves an art direction (--da <slug|path>) into an end-to-end 3D + 2D reel
// configuration: device-reel brief fields (`engine`, `look`), `REEL_LOOKS` search
// path for `<look>.md`, render sample targets, compile-release defaults, and sound kit.
//
// Usage:
//   node .agents/skills/pr-reel/scripts/resolve-da.mjs --list [--brand-dir <dir>]
//   node .agents/skills/pr-reel/scripts/resolve-da.mjs --list-looks [--brand-dir <dir>]
//   node .agents/skills/pr-reel/scripts/resolve-da.mjs --direction swiss-flat [--look slate|paper|basalt|alabaster] [--brand-dir <dir>]
//   node .agents/skills/pr-reel/scripts/resolve-da.mjs --direction swiss-flat/basalt --apply-brief reel/pr-580/brief.json
//   node .agents/skills/pr-reel/scripts/resolve-da.mjs --direction swiss-flat --look basalt --render-wallpaper assets/wallpaper.png [--wallpaper-source auto|generate|system|library|solid] [--wallpaper-dir <dir>] [--width 2560 --height 1600 --samples 32]
//   eval "$(node .agents/skills/pr-reel/scripts/resolve-da.mjs --direction swiss-flat --look basalt --env)"

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveBrandDir } from "./brand.mjs";
import { listArtDirections, listLooks, resolveArtDirection } from "./compile-release.mjs";

const __filename = fileURLToPath(import.meta.url);

export const VALID_WALLPAPER_SOURCES = ["auto", "generate", "system", "library", "solid"];

const WALLPAPER_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".heic"]);
const SKIP_WALLPAPER_DIRS = new Set(["solid colors", "solid color", "thumbnails", "thumbnail"]);
const SKIP_WALLPAPER_FILE_RE = /(?:^|[\s._-])(?:thumbnail|calibrate)(?:$|[\s._@-])/i;
const DEFAULT_SYSTEM_WALLPAPER_DIRS = [
	"/System/Library/Desktop Pictures",
	"/System/Library/Desktop Pictures/.wallpapers",
	"/Library/Desktop Pictures",
	"/usr/share/backgrounds",
];

function shellQuote(value) {
	return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function buildReelLooksEnv(daDir, existing = process.env.REEL_LOOKS || "") {
	const parts = existing
		.split(path.delimiter)
		.map((s) => s.trim())
		.filter(Boolean)
		.filter((s) => path.resolve(s) !== path.resolve(daDir));
	return [daDir, ...parts].join(path.delimiter);
}

/**
 * Resolves an art direction (`--direction <slug|slug/look|path>`) + optional `--look <slug>`
 * into a complete 3D (`device-reel`) + 2D (`compile-release`) runtime bundle.
 */
export function resolveDaBundle(
	daSpec,
	{ look = null, brandDir = process.env.PINE_BRAND_DIR || null, existingReelLooks = process.env.REEL_LOOKS || "" } = {},
) {
	const da = resolveArtDirection(daSpec, { brandDir, look });
	if (!da) {
		throw new Error("--direction <slug|path> is required");
	}
	const reelLooksDir = da.lookDir || (da.lookFile ? path.dirname(da.lookFile) : null);
	const reelLooksEnv = reelLooksDir ? buildReelLooksEnv(reelLooksDir, existingReelLooks) : existingReelLooks;
	let storyboardCss = null;
	let storyboardMark = null;
	try {
		const resolvedBrandDir = resolveBrandDir(brandDir);
		const cssCandidate = path.join(resolvedBrandDir, "storyboard", "storyboard.css");
		if (fs.existsSync(cssCandidate)) storyboardCss = cssCandidate;
		const polarityKey = da.polarity === "light" ? "light" : "dark";
		const markCandidate = path.join(resolvedBrandDir, "logos", `pine-mark-${polarityKey}.svg`);
		if (fs.existsSync(markCandidate)) storyboardMark = markCandidate;
	} catch {
		// Brand assets are optional when resolving a standalone local direction directory.
	}
	return {
		slug: da.slug,
		name: da.name,
		summary: da.summary,
		source: da.source,
		dir: da.dir,
		polarity: da.polarity,
		directionPolarity: da.directionPolarity || da.polarity,
		looks: da.looks || (da.look ? [da.look] : []),
		defaultLook: da.defaultLook || da.look || null,
		stylesheet: da.cssPath,
		storyboardCss,
		storyboardMark,
		cardRenderer: da.rendererPath,
		look: da.look,
		lookDir: da.lookDir || null,
		lookFile: da.lookFile,
		lookJsonPath: da.lookJsonPath || null,
		studioModule: da.studioModule,
		wallpaper: da.wallpaper || null,
		reelLooksDir,
		reelLooksEnv,
		engine: da.engine,
		samples: da.samples,
		soundKit: da.soundKit,
		briefPatch: {
			...(da.engine ? { engine: { ...da.engine } } : {}),
			...(da.look ? { look: da.look } : {}),
		},
		compileDefaults: {
			da: da.slug,
			look: da.look,
			theme: da.polarity === "dark" || da.polarity === "light" ? da.polarity : "auto",
			palette: da.palette || "pmndre",
			harmony: da.harmony || "auto",
			brandMode: da.brandMode || "harmonized",
			transition: da.defaultTransition || "fade",
			bgDark: da.bgDark,
			bgLight: da.bgLight,
		},
	};
}

/**
 * Applies a resolved DA's `engine`, `look`, and desktop `wallpaper` onto an existing
 * `device-reel` `brief.json`. Full-screen mobile app shots (`"the app"`, `"full screen"`)
 * keep their wallpaper untouched.
 */
export function applyDaToBrief(briefPath, daSpec, opts = {}) {
	const bundle = resolveDaBundle(daSpec, opts);
	const resolvedBrief = path.resolve(briefPath);
	const brief = JSON.parse(fs.readFileSync(resolvedBrief, "utf8"));
	if (bundle.briefPatch.engine) {
		brief.engine = { ...bundle.briefPatch.engine };
	}
	if (bundle.briefPatch.look) {
		brief.look = bundle.briefPatch.look;
	}
	if (bundle.wallpaper?.description && Array.isArray(brief.devices)) {
		for (const dev of brief.devices) {
			if (!dev || typeof dev !== "object") continue;
			const cur = String(dev.wallpaper || "").trim();
			if (/(?:full[\s-]?screen|the app)/i.test(cur)) continue;
			dev.wallpaper = bundle.wallpaper.description;
		}
	}
	fs.writeFileSync(resolvedBrief, `${JSON.stringify(brief, null, 2)}\n`, "utf8");
	return { briefPath: resolvedBrief, brief, bundle };
}

function findBlenderBinary() {
	const candidates = [
		process.env.BLENDER_BIN,
		"/Applications/Blender.app/Contents/MacOS/Blender",
		"blender",
	].filter(Boolean);
	for (const candidate of candidates) {
		if (candidate.includes(path.sep)) {
			if (fs.existsSync(candidate)) return candidate;
			continue;
		}
		try {
			const resolved = execFileSync("which", [candidate], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
			if (resolved) return resolved;
		} catch {
			// not on PATH
		}
	}
	return null;
}

function parseHexRgb(hex) {
	const clean = String(hex || "").replace(/^#/, "");
	if (!/^[0-9a-fA-F]{6}$/.test(clean)) return [27, 30, 40];
	return [
		Number.parseInt(clean.slice(0, 2), 16),
		Number.parseInt(clean.slice(2, 4), 16),
		Number.parseInt(clean.slice(4, 6), 16),
	];
}

function rgbLuminance([r, g, b]) {
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function perceptualRgbDistance(a, b) {
	const rMean = (a[0] + b[0]) * 0.5;
	const dr = a[0] - b[0];
	const dg = a[1] - b[1];
	const db = a[2] - b[2];
	return Math.sqrt(
		(2 + rMean / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rMean) / 256) * db * db,
	);
}

export function listWallpaperCandidates(dirs, maxDepth = 2) {
	const found = [];
	const walk = (dir, depth) => {
		if (!dir || depth > maxDepth || !fs.existsSync(dir)) return;
		let entries;
		try {
			entries = fs.readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				if (SKIP_WALLPAPER_DIRS.has(entry.name.toLowerCase())) continue;
				walk(full, depth + 1);
			} else if (entry.isFile()) {
				const ext = path.extname(entry.name).toLowerCase();
				if (!WALLPAPER_IMAGE_EXTS.has(ext)) continue;
				const stem = path.basename(entry.name, ext);
				if (SKIP_WALLPAPER_FILE_RE.test(stem)) continue;
				found.push(full);
			}
		}
	};
	for (const d of dirs) walk(d, 0);
	return found.sort();
}

function sampleImageAverageRgb(filePath, tmpDir) {
	const ext = path.extname(filePath).toLowerCase();
	let inputPath = filePath;
	if (ext === ".heic") {
		if (process.platform !== "darwin") return null;
		const thumb = path.join(tmpDir, `${path.basename(filePath, ext)}-${Math.random().toString(36).slice(2, 8)}.png`);
		try {
			execFileSync("sips", ["-Z", "32", "-s", "format", "png", filePath, "--out", thumb], {
				stdio: ["ignore", "ignore", "ignore"],
				timeout: 10_000,
			});
			inputPath = thumb;
		} catch {
			return null;
		}
	}
	try {
		const raw = execFileSync(
			"ffmpeg",
			["-v", "error", "-i", inputPath, "-vf", "scale=8:8:flags=area", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
			{ maxBuffer: 1024 * 1024, timeout: 10_000 },
		);
		if (!raw || raw.length < 3) return null;
		let r = 0;
		let g = 0;
		let b = 0;
		const px = Math.floor(raw.length / 3);
		for (let i = 0; i < px * 3; i += 3) {
			r += raw[i];
			g += raw[i + 1];
			b += raw[i + 2];
		}
		return [r / px, g / px, b / px];
	} catch {
		return null;
	}
}

/**
 * Picks the wallpaper in `searchDirs` whose average RGB + luminance best matches
 * `targetHex` and `polarity`, returning `{ path, rgb, distance }` or `null`.
 */
export function pickMatchingWallpaper(targetHex, searchDirs, { polarity = "dark" } = {}) {
	const candidates = listWallpaperCandidates(searchDirs);
	if (candidates.length === 0) return null;
	const targetRgb = parseHexRgb(targetHex);
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-da-wp-pick-"));
	let best = null;
	try {
		for (const filePath of candidates) {
			const rgb = sampleImageAverageRgb(filePath, tmpDir);
			if (!rgb) continue;
			let score = perceptualRgbDistance(rgb, targetRgb);
			const lum = rgbLuminance(rgb);
			if (polarity === "dark" && lum > 128) score += 160;
			if (polarity === "light" && lum < 128) score += 160;
			if (!best || score < best.score) {
				best = { path: filePath, rgb: rgb.map((c) => Math.round(c)), score: Math.round(score * 10) / 10 };
			}
		}
	} finally {
		fs.rmSync(tmpDir, { recursive: true, force: true });
	}
	return best;
}

function exportScaledWallpaper(sourcePath, outPath, width, height) {
	const ext = path.extname(sourcePath).toLowerCase();
	const tmpDir = ext === ".heic" ? fs.mkdtempSync(path.join(os.tmpdir(), "pine-da-wp-conv-")) : null;
	try {
		let inputPath = sourcePath;
		if (ext === ".heic") {
			const converted = path.join(tmpDir, "converted.png");
			execFileSync("sips", ["-s", "format", "png", sourcePath, "--out", converted], {
				stdio: ["ignore", "ignore", "ignore"],
				timeout: 30_000,
			});
			inputPath = converted;
		}
		execFileSync(
			"ffmpeg",
			[
				"-y",
				"-loglevel",
				"error",
				"-i",
				inputPath,
				"-vf",
				`scale=${Number(width)}:${Number(height)}:force_original_aspect_ratio=increase:flags=lanczos,crop=${Number(width)}:${Number(height)}`,
				"-frames:v",
				"1",
				outPath,
			],
			{ stdio: ["ignore", "pipe", "pipe"] },
		);
	} finally {
		if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
	}
}

function renderSolidWallpaper(outPath, hex, width, height) {
	execFileSync(
		"ffmpeg",
		[
			"-y",
			"-loglevel",
			"error",
			"-f",
			"lavfi",
			"-i",
			`color=c=${hex}:s=${Number(width)}x${Number(height)}:d=1`,
			"-frames:v",
			"1",
			outPath,
		],
		{ stdio: ["ignore", "pipe", "pipe"] },
	);
}

/**
 * Renders or selects a DA-harmonized desktop wallpaper PNG (`outPath`).
 *
 * `source` strategy (defaults to `bundle.wallpaper.source` or `"auto"`):
 *   - `"generate"`: render dynamically via the direction's Cycles `studio.py` (`--jobs`), falling back to solid matte
 *   - `"library"`: pick the closest perceptual color/polarity match from `wallpaperDir`
 *   - `"system"`: pick the closest match from OS default wallpapers (`/System/Library/Desktop Pictures`, etc.), falling back to solid matte
 *   - `"solid"`: write a flat matte PNG matching `wallpaper.color`
 *   - `"auto"`: `library` (if `wallpaperDir` given) -> `generate` (if renderer + Blender) -> `system` -> `solid`
 */
export function renderDaWallpaper(
	outPath,
	daSpec,
	{
		look = null,
		width = 2560,
		height = 1600,
		samples = null,
		source = null,
		wallpaperDir = null,
		bg = null,
		palette = null,
		brandDir = process.env.PINE_BRAND_DIR || null,
	} = {},
) {
	const bundle = resolveDaBundle(daSpec, { look, brandDir });
	const resolvedSource = String(source || bundle.wallpaper?.source || "auto").trim().toLowerCase();
	if (!VALID_WALLPAPER_SOURCES.includes(resolvedSource)) {
		throw new Error(
			`Invalid wallpaper source "${resolvedSource}". Expected one of: ${VALID_WALLPAPER_SOURCES.join(", ")}`,
		);
	}
	const resolvedOut = path.resolve(outPath);
	fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
	const paletteOverride = palette ? { ...palette, ...(bg ? { bg } : {}) } : bg ? { bg } : null;
	const targetHex =
		paletteOverride?.bg ||
		bundle.wallpaper?.color ||
		(bundle.polarity === "light" ? bundle.compileDefaults.bgLight : bundle.compileDefaults.bgDark) ||
		"#1b1e28";
	const polarity = bundle.polarity === "light" ? "light" : "dark";
	const w = Number(width);
	const h = Number(height);

	const tryGenerate = () => {
		const rendererPath = bundle.wallpaper?.rendererPath || null;
		const blender = rendererPath ? findBlenderBinary() : null;
		if (!rendererPath || !blender) return null;
		const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-da-wallpaper-"));
		try {
			const jobsPath = path.join(tmpDir, "jobs.json");
			const payload = {
				width: w,
				height: h,
				brandDir: resolveBrandDir(brandDir),
				polarity,
				look: bundle.look || null,
				lookJson: bundle.lookJsonPath || null,
				...(paletteOverride ? { palette: paletteOverride } : {}),
				...(samples != null ? { samples: Number(samples) } : {}),
				jobs: [{ template: "wallpaper", params: {}, outPath: resolvedOut }],
			};
			fs.writeFileSync(jobsPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
			execFileSync(blender, ["-b", "--python-exit-code", "1", "--python", rendererPath, "--", "--jobs", jobsPath], {
				stdio: ["ignore", "pipe", "pipe"],
				env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
				timeout: 240_000,
			});
			if (fs.existsSync(resolvedOut)) {
				return { outPath: resolvedOut, source: resolvedSource, renderer: "blender", width: w, height: h, bundle };
			}
		} finally {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		}
		return null;
	};

	const tryPick = (dirs, kind) => {
		const picked = pickMatchingWallpaper(targetHex, dirs, { polarity });
		if (!picked) return null;
		exportScaledWallpaper(picked.path, resolvedOut, w, h);
		return {
			outPath: resolvedOut,
			source: resolvedSource,
			renderer: kind,
			pickedPath: picked.path,
			pickedRgb: picked.rgb,
			matchScore: picked.score,
			width: w,
			height: h,
			bundle,
		};
	};

	if (resolvedSource === "solid") {
		renderSolidWallpaper(resolvedOut, targetHex, w, h);
		return { outPath: resolvedOut, source: resolvedSource, renderer: "solid", color: targetHex, width: w, height: h, bundle };
	}

	if (resolvedSource === "library") {
		if (!wallpaperDir) {
			throw new Error('--wallpaper-dir <dir> is required when --wallpaper-source is "library"');
		}
		const res = tryPick([path.resolve(wallpaperDir)], "library");
		if (!res) {
			throw new Error(`No matching wallpaper images found in ${wallpaperDir}`);
		}
		return res;
	}

	if (resolvedSource === "system") {
		const dirs = wallpaperDir ? [path.resolve(wallpaperDir), ...DEFAULT_SYSTEM_WALLPAPER_DIRS] : DEFAULT_SYSTEM_WALLPAPER_DIRS;
		const res = tryPick(dirs, "system");
		if (res) return res;
		renderSolidWallpaper(resolvedOut, targetHex, w, h);
		return { outPath: resolvedOut, source: resolvedSource, renderer: "solid-fallback", color: targetHex, width: w, height: h, bundle };
	}

	if (resolvedSource === "generate") {
		const gen = tryGenerate();
		if (gen) return gen;
		renderSolidWallpaper(resolvedOut, targetHex, w, h);
		return { outPath: resolvedOut, source: resolvedSource, renderer: "solid-fallback", color: targetHex, width: w, height: h, bundle };
	}

	// "auto": explicit library dir -> Cycles generator -> OS system wallpapers -> solid matte
	if (wallpaperDir) {
		const lib = tryPick([path.resolve(wallpaperDir)], "library");
		if (lib) return lib;
	}
	const gen = tryGenerate();
	if (gen) return gen;
	const sys = tryPick(DEFAULT_SYSTEM_WALLPAPER_DIRS, "system");
	if (sys) return sys;
	renderSolidWallpaper(resolvedOut, targetHex, w, h);
	return { outPath: resolvedOut, source: resolvedSource, renderer: "solid-fallback", color: targetHex, width: w, height: h, bundle };
}

/**
 * Formats POSIX shell `export` lines wiring `REEL_LOOKS` and `PINE_DA*` for `device-reel` + `pr-reel`.
 */
export function formatDaEnv(bundle) {
	const lines = [
		`export PINE_DA=${shellQuote(bundle.slug)}`,
		`export PINE_DA_DIR=${shellQuote(bundle.dir)}`,
	];
	if (bundle.reelLooksDir) {
		lines.push(`export REEL_LOOKS=${shellQuote(bundle.reelLooksEnv)}`);
	}
	if (bundle.polarity) lines.push(`export PINE_DA_POLARITY=${shellQuote(bundle.polarity)}`);
	if (bundle.storyboardCss) lines.push(`export PINE_DA_STORYBOARD_CSS=${shellQuote(bundle.storyboardCss)}`);
	if (bundle.storyboardMark) lines.push(`export PINE_DA_STORYBOARD_MARK=${shellQuote(bundle.storyboardMark)}`);
	if (bundle.look) lines.push(`export PINE_DA_LOOK=${shellQuote(bundle.look)}`);
	if (bundle.lookDir) lines.push(`export PINE_DA_LOOK_DIR=${shellQuote(bundle.lookDir)}`);
	if (bundle.lookJsonPath) lines.push(`export PINE_DA_LOOK_JSON=${shellQuote(bundle.lookJsonPath)}`);
	if (bundle.lookFile) lines.push(`export PINE_DA_LOOK_FILE=${shellQuote(bundle.lookFile)}`);
	if (bundle.looks?.length) lines.push(`export PINE_DA_LOOKS=${shellQuote(bundle.looks.join(","))}`);
	if (bundle.studioModule) lines.push(`export PINE_DA_STUDIO_MODULE=${shellQuote(bundle.studioModule)}`);
	if (bundle.cardRenderer) lines.push(`export PINE_DA_CARD_RENDERER=${shellQuote(bundle.cardRenderer)}`);
	if (bundle.wallpaper?.description) lines.push(`export PINE_DA_WALLPAPER=${shellQuote(bundle.wallpaper.description)}`);
	if (bundle.wallpaper?.source) lines.push(`export PINE_DA_WALLPAPER_SOURCE=${shellQuote(bundle.wallpaper.source)}`);
	if (bundle.wallpaper?.color) lines.push(`export PINE_DA_WALLPAPER_COLOR=${shellQuote(bundle.wallpaper.color)}`);
	if (bundle.engine?.draft) lines.push(`export PINE_DA_ENGINE_DRAFT=${shellQuote(bundle.engine.draft)}`);
	if (bundle.engine?.final) lines.push(`export PINE_DA_ENGINE_FINAL=${shellQuote(bundle.engine.final)}`);
	if (bundle.samples?.draft) lines.push(`export PINE_DA_SAMPLES_DRAFT=${shellQuote(bundle.samples.draft)}`);
	if (bundle.samples?.test) lines.push(`export PINE_DA_SAMPLES_TEST=${shellQuote(bundle.samples.test)}`);
	if (bundle.samples?.final) lines.push(`export PINE_DA_SAMPLES_FINAL=${shellQuote(bundle.samples.final)}`);
	return `${lines.join("\n")}\n`;
}

function argValue(args, name) {
	const i = args.indexOf(name);
	return i !== -1 && i + 1 < args.length ? args[i + 1] : null;
}

const HELP = `Usage:
  resolve-da.mjs --list [--brand-dir <dir>]
  resolve-da.mjs --list-looks [--brand-dir <dir>]
  resolve-da.mjs --direction <slug|slug/look|path> [--look <slug>] [--brand-dir <dir>] [--apply-brief <brief.json>] [--env]
  resolve-da.mjs --direction <slug|slug/look|path> [--look <slug>] --render-wallpaper <out.png> [--wallpaper-source auto|generate|system|library|solid] [--wallpaper-dir <dir>] [--width 2560 --height 1600 --samples 32]

Resolves a Poimandre art direction + compatible shared look (N:M) into end-to-end 3D
(device-reel engine/look/samples/wallpaper/REEL_LOOKS) and 2D (compile-release) settings.`;

function runCli() {
	const args = process.argv.slice(2);
	if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
		console.log(HELP);
		return;
	}
	const brandDir = argValue(args, "--brand-dir") ?? process.env.PINE_BRAND_DIR ?? null;
	if (args.includes("--list-looks")) {
		const directions = listArtDirections({ brandDir });
		for (const item of listLooks({ brandDir })) {
			const owners = directions.filter((d) => d.looks.includes(item.slug)).map((d) => d.slug).join(",") || "-";
			console.log(
				`${item.slug}\t[${item.source}] polarity=${item.polarity} bg=${item.palette?.bg || "-"} directions=${owners}\t${item.summary}`,
			);
		}
		return;
	}
	if (args.includes("--list")) {
		for (const item of listArtDirections({ brandDir })) {
			const eng = item.engine ? `${item.engine.draft}/${item.engine.final}` : "-";
			const looksStr = item.looks?.length ? item.looks.join(",") : item.look || "-";
			console.log(
				`${item.slug}\t[${item.source}] polarity=${item.directionPolarity || item.polarity} engine=${eng} looks=${looksStr} default=${item.defaultLook || item.look || "-"} transition=${item.defaultTransition || "fade"}\t${item.summary}`,
			);
		}
		return;
	}
	const daSpec = argValue(args, "--direction") ?? argValue(args, "--da");
	const look = argValue(args, "--look");
	if (!daSpec) {
		throw new Error("--direction <slug|path> is required (or pass --list / --list-looks)");
	}
	const renderWallpaperPath = argValue(args, "--render-wallpaper");
	if (renderWallpaperPath) {
		const width = Number(argValue(args, "--width") || 2560);
		const height = Number(argValue(args, "--height") || 1600);
		const samplesRaw = argValue(args, "--samples");
		const samples = samplesRaw != null ? Number(samplesRaw) : null;
		const source = argValue(args, "--wallpaper-source") ?? argValue(args, "--wp-source");
		const wallpaperDir = argValue(args, "--wallpaper-dir") ?? argValue(args, "--wp-dir");
		const bg = argValue(args, "--bg");
		const res = renderDaWallpaper(renderWallpaperPath, daSpec, {
			look,
			width,
			height,
			samples,
			source,
			wallpaperDir,
			bg,
			brandDir,
		});
		console.log(
			JSON.stringify(
				{
					outPath: res.outPath,
					source: res.source,
					renderer: res.renderer,
					...(res.pickedPath ? { pickedPath: res.pickedPath, pickedRgb: res.pickedRgb, matchScore: res.matchScore } : {}),
					width: res.width,
					height: res.height,
					da: res.bundle.slug,
					look: res.bundle.look,
				},
				null,
				2,
			),
		);
		return;
	}

	const briefPath = argValue(args, "--apply-brief");
	const bundle = briefPath
		? applyDaToBrief(briefPath, daSpec, { look, brandDir }).bundle
		: resolveDaBundle(daSpec, { look, brandDir });

	if (args.includes("--env")) {
		process.stdout.write(formatDaEnv(bundle));
		return;
	}
	console.log(JSON.stringify(bundle, null, 2));
}

const isDirectMain =
	process.argv[1] &&
	fs.existsSync(process.argv[1]) &&
	fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);

if (isDirectMain) {
	try {
		runCli();
	} catch (err) {
		console.error(err?.message || String(err));
		process.exit(1);
	}
}
