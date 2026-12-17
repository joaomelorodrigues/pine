#!/usr/bin/env node
// Derives a declined Pine (`pmndre`) Dark & Light CSS token palette for a release or reel
// using `abernier/material-theme-builder` and Google Material Color Utilities (MCU)
// `QuantizerCelebi` + `Score.score` + `Hct` + `Blend.harmonize`, aligned with `pmndre/pine`'s
// historical MTB configuration (commits `4a63623` & `5d55393~1`: `tonalSpot`, `colorMatch: false`,
// explicit `neutral` + `neutralVariant`, and `blend: false` custom semantic colors `warn`/`info`/`plan`).
//
// Usage:
//   node .agents/skills/pr-reel/scripts/derive-palette.mjs --palette sage-mineral [--format css|json]
//   node .agents/skills/pr-reel/scripts/derive-palette.mjs --seed "#a9865e" --neutral "#8c7254" --neutral-variant "#7d7468"
//   node .agents/skills/pr-reel/scripts/derive-palette.mjs --from-media clip1.mp4 --from-media clip2.mp4 [--format json]
//   node .agents/skills/pr-reel/scripts/derive-palette.mjs --release v0.97.0 --history reel-performance.json --out tokens.css

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { CANONICAL_PALETTES, inferPalette, loadHistory } from "./check-variety.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const VALID_SCHEMES = [
	"tonalSpot",
	"content",
	"neutral",
	"fidelity",
	"monochrome",
	"vibrant",
	"expressive",
];

export const VALID_BRAND_MODES = ["harmonized", "locked"];

export const VALID_HARMONIES = [
	"auto",
	"aligned",
	"analogous",
	"expressive",
	"split-complementary",
	"complementary",
	"complementary-full",
	"triadic",
];

export const VALID_THEMES = ["auto", "dark", "light"];

/**
 * Perceptual sRGB luminance threshold (`0..255`) dividing dark vs mid-light studio looks.
 * Measured across real Pine reels: dark studios (`slate-atelier`, `nocturne-desk`) fall in
 * `Y ~ 30–95` (`< 128`), whereas mid-light architectural studios (`v0.90.0+`, limewash/plaster)
 * fall in `Y ~ 140–205` (`>= 128`).
 *
 * Polarity-contrast / double-inversion rule (matching `device-reel` studio/UI contrast):
 * - Bright architectural studio (`Y >= 128`) pairs with **Dark** app UI (75–90% of frame)
 *   -> **Dark** title cards (contrasts the bright studio wall AND matches the dark app UI,
 *   eliminating bright flashes across transitions).
 * - Dark/moody studio (`Y < 128`) pairs with **Light** app UI
 *   -> **Light** title cards (contrasts the dark studio wall AND matches the light app UI).
 * - Static `pmndre` baseline (no studio backdrop) stays canonical **Dark**.
 */
export const THEME_LUMINANCE_THRESHOLD = 128;

const DARK_LOOK_HINT_RE = /\b(nocturne|slate|obsidian|midnight|noir|charcoal|dark|night)\b/i;

/**
 * Exact historical `material-theme-builder` configuration from `pmndre/pine`
 * (`5d55393~1:desktop/src/theme.ts` & `4a63623`):
 * - `colorMatch: false` on purpose: with `colorMatch: true`, MTB switches to M3 `content`
 *   which divides a neutral's chroma by 8 and turns tinted surfaces into flat grey.
 * - `scheme: "tonalSpot"` keeps neutral (`C=6`) and neutralVariant (`C=8`) tints intact.
 * - `customColors` (`warn`, `info`, `plan`) keep `blend: false` so semantic hues stay true
 *   while their tone automatically adapts between Dark and Light.
 * - Video cards default to `contrast: 0.25` (pass `--contrast 0` for desktop-app parity).
 */
export const PINE_MTB_DEFAULTS = {
	source: "#5de4c7",
	neutral: "#1b1e28",
	neutralVariant: "#767c9d",
	colorMatch: false,
	scheme: "tonalSpot",
	contrast: 0.25,
	customColors: [
		{ name: "warn", hex: "#c48814", blend: false },
		{ name: "info", hex: "#2a6fc0", blend: false },
		{ name: "plan", hex: "#7c4fd0", blend: false },
	],
};

/**
 * Curated studio seeds (`seed`, `neutral`, `neutralVariant`, `backdropLuminance`) per canonical
 * release palette family (aligned with `check-variety.mjs`).
 *
 * Invariant: `neutral` MUST stay within the same hue family as `seed` (<= 12° HCT delta) —
 * never pair a contrasting desk material (e.g. warm travertine or sandstone) as `neutral`
 * against a cool wall `seed`, or `material-theme-builder` will tint Dark/Light surfaces into a
 * muddy clashing ground. `tonalSpot` keeps neutral surfaces restrained (`C=6`) and muted/outline
 * text softly tinted (`C=8`) while yielding a cohesive primary (`C=36`). `cool-concrete` uses
 * `neutral` to stay quasi-achromatic.
 */
export const PALETTE_PRESETS = {
	"warm-ochre": {
		seed: "#a9865e",
		neutral: "#8c7254",
		neutralVariant: "#7e7266",
		scheme: "tonalSpot",
		backdropLuminance: 175,
		description: "Warm ochre limewash plaster & honed maple",
	},
	"nordic-blue": {
		seed: "#5e84a3",
		neutral: "#4c5d70",
		neutralVariant: "#6c798c",
		scheme: "tonalSpot",
		backdropLuminance: 170,
		description: "Nordic fjord mineral plaster & basalt slate",
	},
	"sage-mineral": {
		seed: "#638273",
		neutral: "#6d7c74",
		neutralVariant: "#6c7a74",
		scheme: "tonalSpot",
		backdropLuminance: 178,
		description: "Sage mineral limewash & honed stone",
	},
	"dusty-rose": {
		seed: "#9e6e79",
		neutral: "#8e797c",
		neutralVariant: "#806e74",
		scheme: "tonalSpot",
		backdropLuminance: 172,
		description: "Dusty rose clay plaster & powdered stone",
	},
	"teal-ceramic": {
		seed: "#48827f",
		neutral: "#6f807f",
		neutralVariant: "#647a7c",
		scheme: "tonalSpot",
		backdropLuminance: 172,
		description: "Celadon ceramic limewash & limestone",
	},
	"lavender-stone": {
		seed: "#6b6090",
		neutral: "#89829c",
		neutralVariant: "#76718a",
		scheme: "tonalSpot",
		backdropLuminance: 174,
		description: "Amethyst mineral limewash & alabaster",
	},
	"olive-brass": {
		seed: "#6d7650",
		neutral: "#787d68",
		neutralVariant: "#7a7864",
		scheme: "tonalSpot",
		backdropLuminance: 172,
		description: "Olive limewash plaster & mineral stone",
	},
	"cool-concrete": {
		seed: "#6b747e",
		neutral: "#8a9096",
		neutralVariant: "#767c85",
		scheme: "neutral",
		backdropLuminance: 176,
		description: "Architectural cool concrete & pewter",
	},
};

export const LOOK_PRESETS = {
	"nocturne-desk": {
		palette: "nocturne-desk",
		seed: "#5b7394",
		neutral: "#252b38",
		neutralVariant: "#6e7891",
		tertiary: "#c88a4b",
		scheme: "tonalSpot",
		backdropLuminance: 42,
		description: "Midnight plaster & warm 3000K amber rim",
	},
	understated: {
		palette: "pmndre",
		seed: null,
		scheme: null,
		backdropLuminance: 29,
		description: "Official canonical pmndre baseline",
	},
};

/** Official `pmndre/brand` baseline tokens (no M3 declination). */
export const PMNDRE_BASELINE = {
	dark: {
		bg: "#1b1e28",
		sunk: "#171922",
		surface: "#1e212c",
		raised: "#232633",
		text: "#d4e0ec",
		dim: "#9ca2c2",
		faint: "#707695",
		line: "#2b2e3c",
		guide: "rgba(212, 224, 236, 0.045)",
		hatchLine: "rgba(212, 224, 236, 0.12)",
		brand: "#5de4c7",
		onBrand: "#171922",
		info: "#add7ff",
		plan: "#89ddff",
		warn: "#fffac2",
		bad: "#d0679d",
		merged: "#b794f4",
	},
	light: {
		bg: "#ededeb",
		sunk: "#e2e2df",
		surface: "#e2e2df",
		raised: "#d7d7d3",
		text: "#171922",
		dim: "#50566b",
		faint: "#707695",
		line: "rgba(23, 25, 34, 0.14)",
		guide: "rgba(23, 25, 34, 0.055)",
		hatchLine: "rgba(23, 25, 34, 0.12)",
		brand: "#14967c",
		onBrand: "#ededeb",
		info: "#2d6ea3",
		plan: "#1b7ea8",
		warn: "#8c7300",
		bad: "#b24279",
		merged: "#6e4bc2",
	},
};

const mtbCache = new Map();
let cachedMtbMod = undefined;
let cachedMcuMod = undefined;

export function normalizeHex(hex) {
	if (!hex) return null;
	const clean = String(hex).trim().replace(/^#/, "");
	if (/^[0-9a-f]{3}$/i.test(clean)) {
		return `#${clean
			.split("")
			.map((c) => c + c)
			.join("")
			.toLowerCase()}`;
	}
	if (/^[0-9a-f]{6}$/i.test(clean)) {
		return `#${clean.toLowerCase()}`;
	}
	throw new Error(`Invalid hex color "${hex}" (expected #rrggbb)`);
}

function hexToRgb(hex) {
	const clean = normalizeHex(hex).slice(1);
	return [
		parseInt(clean.slice(0, 2), 16),
		parseInt(clean.slice(2, 4), 16),
		parseInt(clean.slice(4, 6), 16),
	];
}

function rgbToHex(r, g, b) {
	const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
	return `#${[r, g, b].map((v) => clamp(v).toString(16).padStart(2, "0")).join("")}`;
}

function hexToRgba(hex, alpha) {
	const [r, g, b] = hexToRgb(hex);
	return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function hueDistanceDeg(a, b) {
	const diff = Math.abs(a - b) % 360;
	return diff > 180 ? 360 - diff : diff;
}

/**
 * Rotates a `#rrggbb` color's hue by `deltaDeg` in perceptually uniform Google MCU HCT space
 * (preserving perceived chroma & tone; falls back to HSL rotation if MCU is unavailable).
 */
export async function rotateHueHct(hex, deltaDeg) {
	const norm = normalizeHex(hex);
	if (!norm || !deltaDeg) return norm;
	const mcu = await loadMcuModule();
	if (mcu?.Hct && mcu?.argbFromHex && mcu?.hexFromArgb) {
		const hct = mcu.Hct.fromInt(mcu.argbFromHex(norm));
		const nextHue = (((hct.hue + deltaDeg) % 360) + 360) % 360;
		const rotated = mcu.Hct.from(nextHue, hct.chroma, hct.tone);
		return mcu.hexFromArgb(rotated.toInt()).toLowerCase();
	}
	// Pure-JS HSL fallback
	const [r, g, b] = hexToRgb(norm).map((v) => v / 255);
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const l = (max + min) / 2;
	const d = max - min;
	if (d === 0) return norm;
	const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
	let h = 0;
	if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) * 60;
	else if (max === g) h = ((b - r) / d + 2) * 60;
	else h = ((r - g) / d + 4) * 60;
	h = (((h + deltaDeg) % 360) + 360) % 360;
	const hue2rgb = (p, q, t) => {
		let tt = t;
		if (tt < 0) tt += 1;
		if (tt > 1) tt -= 1;
		if (tt < 1 / 6) return p + (q - p) * 6 * tt;
		if (tt < 1 / 2) return q;
		if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
		return p;
	};
	const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
	const p = 2 * l - q;
	const hn = h / 360;
	return rgbToHex(hue2rgb(p, q, hn + 1 / 3) * 255, hue2rgb(p, q, hn) * 255, hue2rgb(p, q, hn - 1 / 3) * 255);
}

/**
 * Applies a SOTA perceptual HCT color-harmony mode (`aligned`, `analogous`, `expressive`,
 * `split-complementary`, `complementary` [60-30-10 accent], `complementary-full`, or `triadic`)
 * to a resolved studio seed spec before invoking `material-theme-builder`.
 *
 * Autonomous SOTA arbitration in `"auto"` mode (based on studio seed HCT chroma `C`):
 * - `C < 10` (achromatic concrete/limestone, `neutral`, `pmndre-mtb`, or explicit `--scheme`)
 *   -> `"aligned"`: preserves architectural restraint without inventing artificial colour.
 * - `10 <= C < 42` (mineral/limewash plaster studios — where ton-sur-ton feels muted/washed-out)
 *   -> `"expressive"`: keeps the 60% ground anchored to the studio wall while M3 `SchemeExpressive`
 *   deploys a triadic/detached counterpoint accent (`H+240°`, `C=40`).
 * - `C >= 42` (already vivid/high-chroma studios — where distant opposites visually vibrate)
 *   -> `"analogous"`: cohesive `+30°` shift that enriches without clashing.
 */
export async function applyHarmonyTransform(spec, { harmony = "auto", explicitScheme = false } = {}) {
	const req = String(harmony || "auto").trim().toLowerCase();
	if (!VALID_HARMONIES.includes(req)) {
		throw new Error(`Unsupported --harmony "${harmony}". Expected one of: ${VALID_HARMONIES.join(", ")}`);
	}
	if (!spec.seed || spec.source === "baseline") {
		return { ...spec, harmonyMode: req, harmony: "aligned", studioSeed: spec.seed || null };
	}

	let resolved = req;
	if (req === "auto") {
		if (explicitScheme || spec.palette === "pmndre-mtb" || spec.scheme === "neutral") {
			resolved = "aligned";
		} else {
			const mcu = await loadMcuModule();
			let seedChroma = 25;
			if (mcu?.Hct && mcu?.argbFromHex) {
				seedChroma = mcu.Hct.fromInt(mcu.argbFromHex(spec.seed)).chroma;
			}
			if (seedChroma < 10) resolved = "aligned";
			else if (seedChroma >= 42) resolved = "analogous";
			else resolved = "expressive";
		}
	}

	const studioSeed = spec.seed;
	const studioNeutral = spec.neutral || studioSeed;

	if (resolved === "aligned") {
		return { ...spec, harmonyMode: req, harmony: "aligned", studioSeed };
	}
	if (resolved === "expressive") {
		return {
			...spec,
			harmonyMode: req,
			harmony: "expressive",
			studioSeed,
			neutral: studioNeutral,
			scheme: explicitScheme ? spec.scheme : "expressive",
		};
	}
	if (resolved === "analogous") {
		return {
			...spec,
			harmonyMode: req,
			harmony: "analogous",
			studioSeed,
			seed: await rotateHueHct(studioSeed, 30),
			neutral: studioNeutral,
			neutralVariant: spec.neutralVariant || (await rotateHueHct(studioSeed, -30)),
			tertiary: spec.tertiary || (await rotateHueHct(studioSeed, -30)),
		};
	}
	if (resolved === "split-complementary") {
		return {
			...spec,
			harmonyMode: req,
			harmony: "split-complementary",
			studioSeed,
			seed: await rotateHueHct(studioSeed, 150),
			neutral: studioNeutral,
			tertiary: spec.tertiary || (await rotateHueHct(studioSeed, 210)),
		};
	}
	if (resolved === "complementary") {
		// 60-30-10 rule: keep the 60% ground anchored to the studio wall, rotate the 10% accent +180°
		return {
			...spec,
			harmonyMode: req,
			harmony: "complementary",
			studioSeed,
			seed: await rotateHueHct(studioSeed, 180),
			neutral: studioNeutral,
		};
	}
	if (resolved === "complementary-full") {
		return {
			...spec,
			harmonyMode: req,
			harmony: "complementary-full",
			studioSeed,
			seed: await rotateHueHct(studioSeed, 180),
			neutral: await rotateHueHct(studioNeutral, 180),
			neutralVariant: spec.neutralVariant ? await rotateHueHct(spec.neutralVariant, 180) : null,
		};
	}
	// triadic (0° / +120° / +240°)
	return {
		...spec,
		harmonyMode: req,
		harmony: "triadic",
		studioSeed,
		seed: await rotateHueHct(studioSeed, 120),
		neutral: studioNeutral,
		tertiary: spec.tertiary || (await rotateHueHct(studioSeed, 240)),
	};
}

/** Perceptual sRGB luminance `Y` in `[0, 255]` for a `#rrggbb` color. */
export function srgbLuminance(hex) {
	if (!hex) return null;
	const [r, g, b] = hexToRgb(hex);
	return Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
}

/**
 * Recommends `"dark"` or `"light"` card polarity by polarity contrast / double inversion against
 * the chosen studio look's backdrop luminance:
 * - Static `pmndre` baseline (`isBaseline: true`) -> canonical `"dark"`.
 * - Bright studio (`Y >= 128`, dark app UI on screen) -> `"dark"` (contrasts the studio wall
 *   and matches the dominant dark app UI with zero brightness flash across fades).
 * - Dark/moody studio (`Y < 128`, light app UI on screen) -> `"light"` (contrasts the dark
 *   studio wall and matches the dominant light app UI).
 */
export function resolveRecommendedTheme({
	backdropLuminance = null,
	look = null,
	seed = null,
	neutral = null,
	isBaseline = false,
} = {}) {
	if (isBaseline) return "dark";
	if (typeof backdropLuminance === "number" && Number.isFinite(backdropLuminance)) {
		return backdropLuminance >= THEME_LUMINANCE_THRESHOLD ? "dark" : "light";
	}
	if (look && DARK_LOOK_HINT_RE.test(String(look))) {
		return "light";
	}
	const refHex = neutral || seed;
	if (refHex) {
		const lum = srgbLuminance(refHex);
		if (lum !== null) return lum >= THEME_LUMINANCE_THRESHOLD ? "dark" : "light";
	}
	return "dark";
}

/** WCAG 2.1 contrast ratio between two `#rrggbb` colors. */
export function contrastRatio(hexA, hexB) {
	const lum = (hex) => {
		const [r, g, b] = hexToRgb(hex).map((c) => {
			const s = c / 255;
			return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
		});
		return 0.2126 * r + 0.7152 * g + 0.0722 * b;
	};
	const l1 = lum(hexA);
	const l2 = lum(hexB);
	return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/**
 * Resolves a package ESM module from local node_modules or the `~/.npm/_npx` cache populated
 * by `material-theme-builder` (zero extra `package.json` dependency required).
 */
async function resolveCachedEsm(pkgName, entryRelPath) {
	try {
		return await import(pkgName);
	} catch {
		// Fall through to npx cache scan
	}
	const npxRoot = path.join(os.homedir(), ".npm", "_npx");
	if (fs.existsSync(npxRoot)) {
		for (const dir of fs.readdirSync(npxRoot)) {
			const candidate = path.join(npxRoot, dir, "node_modules", ...pkgName.split("/"), entryRelPath);
			if (fs.existsSync(candidate)) {
				try {
					return await import(pathToFileURL(candidate).href);
				} catch {
					// keep searching
				}
			}
		}
	}
	return null;
}

async function loadMcuModule() {
	if (cachedMcuMod !== undefined) return cachedMcuMod;
	let mod = await resolveCachedEsm("@material/material-color-utilities", "index.js");
	if (!mod) {
		// Warm the npx cache once via material-theme-builder (which pulls @material/material-color-utilities)
		try {
			execFileSync("npx", ["-y", "material-theme-builder", "--version"], {
				stdio: ["ignore", "pipe", "pipe"],
				timeout: 60_000,
			});
			mod = await resolveCachedEsm("@material/material-color-utilities", "index.js");
		} catch {
			// Fall back to pure-JS extraction
		}
	}
	cachedMcuMod = mod && typeof mod.QuantizerCelebi?.quantize === "function" ? mod : null;
	return cachedMcuMod;
}

async function loadMtbModule() {
	if (cachedMtbMod !== undefined) return cachedMtbMod;
	const mod = await resolveCachedEsm("material-theme-builder", "dist/index.js");
	cachedMtbMod = mod && typeof mod.builder === "function" ? mod : null;
	return cachedMtbMod;
}

function probeDurationQuick(mediaPath) {
	try {
		const out = execFileSync(
			"ffprobe",
			["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", mediaPath],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 10_000 },
		).trim();
		const d = Number(out);
		return Number.isFinite(d) && d > 0 ? d : 0;
	} catch {
		return 0;
	}
}

function decodeScaledFrameRgb(mediaPath, seekSec = 0, targetW = 160) {
	const args = ["-v", "error"];
	if (seekSec > 0) args.push("-ss", seekSec.toFixed(3));
	args.push(
		"-i",
		mediaPath,
		"-frames:v",
		"1",
		"-vf",
		`scale=${targetW}:-2:flags=area`,
		"-f",
		"rawvideo",
		"-pix_fmt",
		"rgb24",
		"pipe:1",
	);
	try {
		const raw = execFileSync("ffmpeg", args, {
			stdio: ["ignore", "pipe", "pipe"],
			maxBuffer: 4 * 1024 * 1024,
			timeout: 15_000,
		});
		if (!raw || raw.length < targetW * 3) return null;
		const h = Math.floor(raw.length / (targetW * 3));
		if (h < 4) return null;
		return { raw, w: targetW, h };
	} catch {
		return null;
	}
}

function collectPeripheralPixels(frames, { borderFrac = 0.12, minLuma = 110, maxLuma = 235, maxPerClip = 5000 } = {}) {
	const out = [];
	const stride = Math.max(1, Math.floor((frames.length * 160 * 40) / Math.max(1, maxPerClip)));
	let seen = 0;
	for (const frame of frames) {
		const { raw, w, h } = frame;
		const marginX = Math.max(2, Math.floor(w * borderFrac));
		const marginY = Math.max(2, Math.floor(h * borderFrac));
		for (let y = 0; y < h; y++) {
			const inBorderY = y < marginY || y >= h - marginY;
			for (let x = 0; x < w; x++) {
				const inBorderX = x < marginX || x >= w - marginX;
				if (!inBorderX && !inBorderY) continue;
				const off = (y * w + x) * 3;
				const r = raw[off];
				const g = raw[off + 1];
				const b = raw[off + 2];
				const yLuma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
				if (yLuma < minLuma || yLuma > maxLuma) continue;
				if (seen++ % stride !== 0) continue;
				out.push([r, g, b]);
			}
		}
	}
	return out;
}

function fallbackHueBinSeed(rgbPixels) {
	const hueBins = Array.from({ length: 24 }, () => ({ wSum: 0, r: 0, g: 0, b: 0 }));
	const neutralBin = { wSum: 0, r: 0, g: 0, b: 0 };
	for (const [r, g, b] of rgbPixels) {
		const max = Math.max(r, g, b);
		const min = Math.min(r, g, b);
		const delta = max - min;
		const sat = max === 0 ? 0 : delta / max;
		if (delta < 12 || sat < 0.06) {
			neutralBin.wSum += 1;
			neutralBin.r += r;
			neutralBin.g += g;
			neutralBin.b += b;
			continue;
		}
		let hue = 0;
		if (max === r) hue = ((g - b) / delta) % 6;
		else if (max === g) hue = (b - r) / delta + 2;
		else hue = (r - g) / delta + 4;
		hue = (hue * 60 + 360) % 360;
		const bin = hueBins[Math.floor(hue / 15) % 24];
		const w = 0.5 + sat * 1.5;
		bin.wSum += w;
		bin.r += r * w;
		bin.g += g * w;
		bin.b += b * w;
	}
	let best = hueBins.reduce((a, b) => (b.wSum > a.wSum ? b : a), hueBins[0]);
	if (best.wSum < 15 && neutralBin.wSum > 0) best = neutralBin;
	if (best.wSum <= 0) return null;
	const hex = rgbToHex(best.r / best.wSum, best.g / best.wSum, best.b / best.wSum);
	const isNearNeutral = best === neutralBin;
	return {
		seed: hex,
		neutral: hex,
		neutralVariant: PINE_MTB_DEFAULTS.neutralVariant,
		scheme: isNearNeutral ? "neutral" : "tonalSpot",
		ranked: [hex],
		method: "fallback-hue-bins",
	};
}

/**
 * SOTA Google Material Design 3 / Material Color Utilities seed extraction from one or
 * multiple images/video clips (equalized per-clip voting):
 * 1. Decodes 1 frame per image or up to 3 keyframes (`15%`, `50%`, `85%`) per video clip.
 * 2. Applies a dual backdrop mask: outer 12% peripheral ring + studio tone gate
 *    (`Y ∈ [110, 235]`, relaxing to `[30, 235]` for dark studios like `nocturne-desk`) to
 *    exclude dark 75–90% IDE UI, black device bezels, and blown-out specular glare.
 * 3. Runs `QuantizerCelebi.quantize(pooledArgb, 128)` (Wu + WSMeans) + two-pass `Score.score`
 *    (retrying with `filter: false` when low-chroma architectural plaster `C < 5` would
 *    otherwise fall back to Google Blue `#4285f4`).
 * 4. Maps results onto `pmndre/pine`'s `tonalSpot` (`colorMatch: false`) inputs:
 *    - `seed`: `ranked[0]` when `HCT chroma >= 10`, else `Blend.harmonize(#5de4c7, ranked[0])`
 *    - `neutral`: highest-population quantized backdrop cluster (`tone ∈ [45, 92]`)
 *    - `neutralVariant`: distinct secondary seed (`>= 25°` hue gap, `chroma >= 8`) or
 *      `Blend.harmonize(#767c9d, seed)` preserving `4a63623` muted-text chromatic separation.
 */
function computePeripheralBackdropLuminance(frames, { borderFrac = 0.12, maxLuma = 245 } = {}) {
	const lumas = [];
	const allLumas = [];
	for (const frame of frames) {
		const { raw, w, h } = frame;
		const marginX = Math.max(2, Math.floor(w * borderFrac));
		const marginY = Math.max(2, Math.floor(h * borderFrac));
		for (let y = 0; y < h; y++) {
			const inBorderY = y < marginY || y >= h - marginY;
			for (let x = 0; x < w; x++) {
				const inBorderX = x < marginX || x >= w - marginX;
				if (!inBorderX && !inBorderY) continue;
				const off = (y * w + x) * 3;
				const yLuma = 0.2126 * raw[off] + 0.7152 * raw[off + 1] + 0.0722 * raw[off + 2];
				allLumas.push(yLuma);
				if (yLuma <= maxLuma) lumas.push(yLuma);
			}
		}
	}
	const sample = lumas.length > 0 ? lumas : allLumas;
	if (sample.length === 0) return null;
	sample.sort((a, b) => a - b);
	// Q75 of peripheral border isolates the studio backdrop wall even when a macro-framed dark
	// device bezel occupies up to ~60% of the outer border ring.
	const q75 = sample[Math.min(sample.length - 1, Math.floor(sample.length * 0.75))];
	return Math.round(q75);
}

function decodeSampleFrames(mediaPaths) {
	const paths = (Array.isArray(mediaPaths) ? mediaPaths : [mediaPaths]).filter(
		(p) => typeof p === "string" && p.length > 0 && fs.existsSync(p),
	);
	const allFrames = [];
	for (const mediaPath of paths) {
		const isImage = /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(mediaPath);
		const frames = [];
		if (isImage) {
			const f = decodeScaledFrameRgb(mediaPath, 0);
			if (f) frames.push(f);
		} else {
			const dur = probeDurationQuick(mediaPath);
			const times = dur > 0.6 ? [dur * 0.15, dur * 0.5, dur * 0.85] : [0];
			for (const t of times) {
				const f = decodeScaledFrameRgb(mediaPath, t);
				if (f) frames.push(f);
			}
			if (frames.length === 0) {
				const f0 = decodeScaledFrameRgb(mediaPath, 0);
				if (f0) frames.push(f0);
			}
		}
		if (frames.length > 0) allFrames.push({ mediaPath, frames });
	}
	return allFrames;
}

/**
 * Measures the studio backdrop luminance (`Y` in `0..255`) from one or more images/video clips
 * using the 75th percentile of the outer 12% peripheral border (excluding specular glare > 245).
 */
export function measureBackdropLuminance(mediaPaths, { borderFrac = 0.12 } = {}) {
	const decoded = decodeSampleFrames(mediaPaths);
	const flat = decoded.flatMap((d) => d.frames);
	if (flat.length === 0) return null;
	return computePeripheralBackdropLuminance(flat, { borderFrac });
}

export async function extractSeedsFromMedia(mediaPaths, { borderFrac = 0.12, maxPerClip = 5000 } = {}) {
	const decoded = decodeSampleFrames(mediaPaths);
	if (decoded.length === 0) return null;

	const pooledRgb = [];
	const flatFrames = [];
	for (const { frames } of decoded) {
		for (const f of frames) flatFrames.push(f);
		// Primary studio backdrop gate (Y in [110, 235]); relax for dark-plaster studios if sparse
		let clipPixels = collectPeripheralPixels(frames, { borderFrac, minLuma: 110, maxLuma: 235, maxPerClip });
		if (clipPixels.length < 120) {
			clipPixels = collectPeripheralPixels(frames, { borderFrac, minLuma: 30, maxLuma: 235, maxPerClip });
		}
		for (const px of clipPixels) pooledRgb.push(px);
	}

	const backdropLuminance = computePeripheralBackdropLuminance(flatFrames, { borderFrac });
	if (pooledRgb.length === 0) return null;

	const mcu = await loadMcuModule();
	if (!mcu) {
		const fb = fallbackHueBinSeed(pooledRgb);
		return fb ? { ...fb, backdropLuminance } : null;
	}

	const { QuantizerCelebi, Score, Hct, Blend, argbFromRgb, hexFromArgb } = mcu;
	const argbPixels = new Array(pooledRgb.length);
	for (let i = 0; i < pooledRgb.length; i++) {
		const [r, g, b] = pooledRgb[i];
		argbPixels[i] = argbFromRgb(r, g, b);
	}

	const quantized = QuantizerCelebi.quantize(argbPixels, 128);
	if (!quantized || quantized.size === 0) {
		const fb = fallbackHueBinSeed(pooledRgb);
		return fb ? { ...fb, backdropLuminance } : null;
	}

	// Sentinel guards against MCU 0.3.0's default Google Blue (#4285f4) fallback when pale
	// architectural plaster/limestone has HCT chroma < 5.0.
	const SENTINEL = 0xff010203;
	let rankedArgb = Score.score(quantized, { desired: 4, filter: true, fallbackColorARGB: SENTINEL });
	const fellBackToSentinel = rankedArgb.length === 1 && rankedArgb[0] === SENTINEL;
	if (fellBackToSentinel || rankedArgb.length === 0) {
		rankedArgb = Score.score(quantized, { desired: 4, filter: false, fallbackColorARGB: SENTINEL });
	}
	rankedArgb = rankedArgb.filter((c) => c !== SENTINEL);
	if (rankedArgb.length === 0) {
		// Pick highest-population cluster directly
		let bestArgb = 0xff6b747e;
		let bestPop = -1;
		for (const [argb, pop] of quantized.entries()) {
			if (pop > bestPop) {
				bestPop = pop;
				bestArgb = argb;
			}
		}
		rankedArgb = [bestArgb];
	}

	const primaryArgb = rankedArgb[0];
	const primaryHct = Hct.fromInt(primaryArgb);
	const isAchromatic = primaryHct.chroma < 10;

	// When the studio is chromatic (C >= 10), use the studio-native seed directly;
	// when quasi-achromatic (cool concrete / pale limestone), harmonize Pine mint (#5de4c7)
	// subtly (<= 15°) toward the wall hue and select the `neutral` M3 scheme.
	const PINE_MINT_ARGB = 0xff5de4c7;
	const PINE_NV_ARGB = 0xff767c9d;
	const seedArgb = isAchromatic ? Blend.harmonize(PINE_MINT_ARGB, primaryArgb) : primaryArgb;

	const seedHct = Hct.fromInt(seedArgb);

	// Neutral surface anchor: highest-population quantized cluster in architectural studio tone
	// [45, 92] that stays harmonious with `seed` (hue delta <= 25° or low-chroma C < 10) so a
	// contrasting warm desk surface never turns cool studio surfaces muddy.
	let neutralArgb = primaryArgb;
	let neutralPop = -1;
	for (const [argb, pop] of quantized.entries()) {
		const hct = Hct.fromInt(argb);
		const isHarmonious = hct.chroma < 10 || hueDistanceDeg(hct.hue, seedHct.hue) <= 25;
		if (hct.tone >= 45 && hct.tone <= 92 && isHarmonious && pop > neutralPop) {
			neutralPop = pop;
			neutralArgb = argb;
		}
	}
	const neutralHct = Hct.fromInt(neutralArgb);

	// NeutralVariant anchor: distinct secondary ranked seed (>= 25° hue separation, C >= 8)
	// or Pine's historical #767c9d harmonized toward the chosen seed.
	let neutralVariantArgb = Blend.harmonize(PINE_NV_ARGB, seedArgb);
	for (let i = 1; i < rankedArgb.length; i++) {
		const candHct = Hct.fromInt(rankedArgb[i]);
		if (candHct.chroma >= 8 && hueDistanceDeg(candHct.hue, neutralHct.hue) >= 25) {
			neutralVariantArgb = rankedArgb[i];
			break;
		}
	}

	return {
		seed: hexFromArgb(seedArgb).toLowerCase(),
		neutral: hexFromArgb(neutralArgb).toLowerCase(),
		neutralVariant: hexFromArgb(neutralVariantArgb).toLowerCase(),
		scheme: isAchromatic ? "neutral" : "tonalSpot",
		backdropLuminance,
		ranked: rankedArgb.map((c) => hexFromArgb(c).toLowerCase()),
		method: "mcu-celebi-score",
	};
}

/** Backward-compatible single-media alias for `extractSeedsFromMedia`. */
export async function extractPeripheralSeedFromMedia(mediaPath) {
	return extractSeedsFromMedia(mediaPath);
}

/**
 * Deterministic 7-level seed inference priority chain:
 * 1. Explicit `--seed`
 * 2. Explicit `--palette` (`pmndre` -> baseline, or one of 8 canonical studio families)
 * 3. Explicit `--look` (exact `LOOK_PRESETS` -> `inferPalette({ look })`)
 * 4. Explicit `--from-media` (one or more images/clips via Google MCU Celebi + Score)
 * 5. `--release` + `--history` (reads active non-retired entries via `check-variety.mjs`)
 * 6. Implicit fallback media (`fallbackMediaPaths`, all clips in auto mode via MCU Celebi + Score)
 * 7. Canonical `pmndre` baseline
 */
export async function inferSeedSpec({
	seed = null,
	secondary = null,
	neutral = null,
	neutralVariant = null,
	tertiary = null,
	palette = "auto",
	look = null,
	release = null,
	historyPaths = [],
	mediaPath = null,
	mediaPaths = [],
	fallbackMediaPath = null,
	fallbackMediaPaths = [],
	scheme = null,
	contrast = PINE_MTB_DEFAULTS.contrast,
	colorMatch = PINE_MTB_DEFAULTS.colorMatch,
	brandMode = "harmonized",
} = {}) {
	if (scheme && !VALID_SCHEMES.includes(scheme)) {
		throw new Error(`Unsupported --scheme "${scheme}". Expected one of: ${VALID_SCHEMES.join(", ")}`);
	}
	if (!VALID_BRAND_MODES.includes(brandMode)) {
		throw new Error(`Unsupported --brand-mode "${brandMode}". Expected one of: ${VALID_BRAND_MODES.join(", ")}`);
	}
	const resolvedContrast = Number(contrast);
	if (!Number.isFinite(resolvedContrast) || resolvedContrast < -1 || resolvedContrast > 1) {
		throw new Error(`Invalid --contrast "${contrast}" (expected number in [-1, 1])`);
	}

	const finalize = (spec) => {
		const resolvedNeutral = normalizeHex(neutral) ?? spec.neutral ?? null;
		const resolvedNeutralVariant = normalizeHex(neutralVariant) ?? spec.neutralVariant ?? null;
		const resolvedBackdropLuminance =
			typeof spec.backdropLuminance === "number" && Number.isFinite(spec.backdropLuminance)
				? spec.backdropLuminance
				: null;
		const isBaseline = spec.source === "baseline" || spec.palette === "pmndre" || spec.palette === "pmndre-mtb";
		const recommendedTheme = resolveRecommendedTheme({
			backdropLuminance: resolvedBackdropLuminance,
			look: spec.look || look || null,
			seed: spec.seed,
			neutral: resolvedNeutral,
			isBaseline,
		});
		return {
			...spec,
			secondary: normalizeHex(secondary) ?? spec.secondary ?? null,
			neutral: resolvedNeutral,
			neutralVariant: resolvedNeutralVariant,
			tertiary: normalizeHex(tertiary) ?? spec.tertiary ?? null,
			scheme: scheme ?? spec.scheme ?? PINE_MTB_DEFAULTS.scheme,
			contrast: resolvedContrast,
			colorMatch: Boolean(colorMatch),
			brandMode,
			backdropLuminance: resolvedBackdropLuminance,
			recommendedTheme,
		};
	};

	// 1. Explicit --seed
	if (seed) {
		return finalize({
			source: "seed",
			palette: palette && palette !== "auto" ? palette : "custom",
			look: look || null,
			seed: normalizeHex(seed),
			scheme: scheme || PINE_MTB_DEFAULTS.scheme,
		});
	}

	// 2. Explicit --palette
	const palKey = palette ? String(palette).trim().toLowerCase() : "auto";
	if (palKey === "pmndre" || palKey === "default" || palKey === "none") {
		return finalize({
			source: "baseline",
			palette: "pmndre",
			look: look || null,
			seed: null,
			scheme: null,
			backdropLuminance: 29,
		});
	}
	if (palKey === "pmndre-mtb") {
		// Exact historical pmndre/pine MTB configuration (`4a63623` / `5d55393~1`)
		return finalize({
			source: "palette",
			palette: "pmndre-mtb",
			look: look || null,
			seed: PINE_MTB_DEFAULTS.source,
			neutral: PINE_MTB_DEFAULTS.neutral,
			neutralVariant: PINE_MTB_DEFAULTS.neutralVariant,
			scheme: PINE_MTB_DEFAULTS.scheme,
			backdropLuminance: 29,
		});
	}
	if (palKey !== "auto") {
		if (PALETTE_PRESETS[palKey]) {
			const p = PALETTE_PRESETS[palKey];
			return finalize({
				source: "palette",
				palette: palKey,
				look: look || null,
				seed: p.seed,
				neutral: p.neutral || null,
				neutralVariant: p.neutralVariant || null,
				scheme: p.scheme,
				backdropLuminance: p.backdropLuminance ?? null,
			});
		}
		if (LOOK_PRESETS[palKey]) {
			const l = LOOK_PRESETS[palKey];
			return finalize({
				source: "look",
				palette: l.palette,
				look: palKey,
				seed: l.seed,
				neutral: l.neutral || null,
				neutralVariant: l.neutralVariant || null,
				tertiary: l.tertiary || null,
				scheme: l.scheme,
				backdropLuminance: l.backdropLuminance ?? null,
			});
		}
		throw new Error(
			`Unsupported --palette "${palette}". Use "auto", "pmndre", "pmndre-mtb", or one of: ${CANONICAL_PALETTES.join(", ")}`,
		);
	}

	// 3. Explicit --look
	if (look) {
		const lookKey = String(look).trim().toLowerCase();
		if (LOOK_PRESETS[lookKey]) {
			const l = LOOK_PRESETS[lookKey];
			return finalize({
				source: "look",
				palette: l.palette,
				look: lookKey,
				seed: l.seed,
				neutral: l.neutral || null,
				neutralVariant: l.neutralVariant || null,
				tertiary: l.tertiary || null,
				scheme: l.scheme,
				backdropLuminance: l.backdropLuminance ?? null,
			});
		}
		const inferred = inferPalette({ look: lookKey });
		if (inferred && PALETTE_PRESETS[inferred]) {
			const p = PALETTE_PRESETS[inferred];
			return finalize({
				source: "look",
				palette: inferred,
				look: lookKey,
				seed: p.seed,
				neutral: p.neutral || null,
				neutralVariant: p.neutralVariant || null,
				scheme: p.scheme,
				backdropLuminance: DARK_LOOK_HINT_RE.test(lookKey) ? 42 : (p.backdropLuminance ?? null),
			});
		}
	}

	// 4. Explicit --from-media (one or multiple images/clips via MCU QuantizerCelebi + Score)
	const explicitMedia = [
		...(Array.isArray(mediaPaths) ? mediaPaths : []),
		...(Array.isArray(mediaPath) ? mediaPath : mediaPath ? [mediaPath] : []),
	].filter(Boolean);
	if (explicitMedia.length > 0) {
		const sampled = await extractSeedsFromMedia(explicitMedia);
		if (sampled) {
			return finalize({
				source: "media",
				palette: "sampled",
				look: look || null,
				seed: sampled.seed,
				neutral: sampled.neutral,
				neutralVariant: sampled.neutralVariant,
				scheme: sampled.scheme,
				backdropLuminance: sampled.backdropLuminance ?? null,
				extractionMethod: sampled.method,
				rankedSeeds: sampled.ranked,
			});
		}
	}

	// 5. --release + --history
	if (release && Array.isArray(historyPaths) && historyPaths.length > 0) {
		const existing = historyPaths.filter((p) => p && fs.existsSync(p));
		if (existing.length > 0) {
			const entries = loadHistory(existing).filter((e) => (e._release || e.release) === release);
			for (let i = entries.length - 1; i >= 0; i--) {
				const entry = entries[i];
				const pal = entry.palette || inferPalette(entry);
				if (pal && PALETTE_PRESETS[pal]) {
					const p = PALETTE_PRESETS[pal];
					return finalize({
						source: "history",
						palette: pal,
						look: entry.look || null,
						seed: p.seed,
						neutral: p.neutral || null,
						neutralVariant: p.neutralVariant || null,
						scheme: p.scheme,
						backdropLuminance:
							entry.look && DARK_LOOK_HINT_RE.test(entry.look) ? 42 : (p.backdropLuminance ?? null),
					});
				}
				if (entry.look && LOOK_PRESETS[entry.look.toLowerCase()]) {
					const l = LOOK_PRESETS[entry.look.toLowerCase()];
					return finalize({
						source: "history",
						palette: l.palette,
						look: entry.look,
						seed: l.seed,
						neutral: l.neutral || null,
						neutralVariant: l.neutralVariant || null,
						tertiary: l.tertiary || null,
						scheme: l.scheme,
						backdropLuminance: l.backdropLuminance ?? null,
					});
				}
			}
		}
	}

	// 6. Implicit fallback media (all release clips in auto mode via MCU QuantizerCelebi + Score)
	const fallbackMedia = [
		...(Array.isArray(fallbackMediaPaths) ? fallbackMediaPaths : []),
		...(Array.isArray(fallbackMediaPath) ? fallbackMediaPath : fallbackMediaPath ? [fallbackMediaPath] : []),
	].filter(Boolean);
	if (fallbackMedia.length > 0) {
		const sampled = await extractSeedsFromMedia(fallbackMedia);
		if (sampled) {
			return finalize({
				source: "media-auto",
				palette: "sampled",
				look: look || null,
				seed: sampled.seed,
				neutral: sampled.neutral,
				neutralVariant: sampled.neutralVariant,
				scheme: sampled.scheme,
				backdropLuminance: sampled.backdropLuminance ?? null,
				extractionMethod: sampled.method,
				rankedSeeds: sampled.ranked,
			});
		}
	}

	// 7. Canonical pmndre baseline
	return finalize({
		source: "baseline",
		palette: "pmndre",
		look: null,
		seed: null,
		scheme: null,
		backdropLuminance: 29,
	});
}

/**
 * Parses `material-theme-builder --format css` output (`:root { ... }` Light + `.dark { ... }` Dark)
 * and resolves every `var(--md-ref-palette-*)` reference to `#rrggbb`.
 */
export function parseMtbCss(cssText) {
	const extractBlock = (selectorRe) => {
		const m = selectorRe.exec(cssText);
		if (!m) return {};
		const body = m[1];
		const raw = {};
		const varRe = /--([a-z0-9-]+)\s*:\s*([^;]+);/gi;
		let vm;
		while ((vm = varRe.exec(body)) !== null) {
			raw[vm[1].toLowerCase()] = vm[2].trim();
		}
		const resolved = {};
		for (const [k, v] of Object.entries(raw)) {
			if (!k.startsWith("md-sys-color-")) continue;
			const role = k.slice("md-sys-color-".length);
			let val = v;
			const refMatch = /^var\(--([a-z0-9-]+)\)$/i.exec(val);
			if (refMatch) {
				val = raw[refMatch[1].toLowerCase()] || val;
			}
			if (/^#[0-9a-f]{6}$/i.test(val)) {
				resolved[role] = val.toLowerCase();
			}
		}
		return resolved;
	};

	const light = extractBlock(/:root\s*\{([^}]*)\}/i);
	const dark = extractBlock(/\.dark\s*\{([^}]*)\}/i);
	if (!light["on-surface"] || !dark["on-surface"]) {
		throw new Error("material-theme-builder returned unexpected CSS output (missing M3 surface roles)");
	}
	return { light, dark };
}

/**
 * Invokes `abernier/material-theme-builder` (direct ESM import from node_modules or npx cache,
 * falling back to `npx -y material-theme-builder`) with Pine's historical `customColors`
 * (`warn`, `info`, `plan`, `blend: false`), `neutral`, `neutralVariant`, and `colorMatch: false`.
 */
export async function runMaterialThemeBuilder({
	seed,
	scheme = PINE_MTB_DEFAULTS.scheme,
	contrast = PINE_MTB_DEFAULTS.contrast,
	colorMatch = PINE_MTB_DEFAULTS.colorMatch,
	secondary = null,
	neutral = null,
	neutralVariant = null,
	tertiary = null,
	customColors = PINE_MTB_DEFAULTS.customColors,
}) {
	const normSeed = normalizeHex(seed);
	const cacheKey = JSON.stringify({
		normSeed,
		scheme,
		contrast,
		colorMatch: Boolean(colorMatch),
		secondary,
		neutral,
		neutralVariant,
		tertiary,
		customColors,
	});
	if (mtbCache.has(cacheKey)) return mtbCache.get(cacheKey);

	let cssText = null;
	const mtbMod = await loadMtbModule();
	if (mtbMod) {
		const opts = {
			scheme,
			contrast,
			colorMatch: Boolean(colorMatch),
			customColors,
		};
		if (secondary) opts.secondary = normalizeHex(secondary);
		if (neutral) opts.neutral = normalizeHex(neutral);
		if (neutralVariant) opts.neutralVariant = normalizeHex(neutralVariant);
		if (tertiary) opts.tertiary = normalizeHex(tertiary);
		cssText = mtbMod.builder(normSeed, opts).toCss();
	}

	if (!cssText) {
		const cliArgs = [
			"-y",
			"material-theme-builder",
			normSeed,
			"--scheme",
			scheme,
			"--contrast",
			String(contrast),
			"--custom-colors",
			JSON.stringify(customColors),
			"--format",
			"css",
		];
		if (colorMatch) cliArgs.push("--color-match");
		if (secondary) cliArgs.push("--secondary", normalizeHex(secondary));
		if (neutral) cliArgs.push("--neutral", normalizeHex(neutral));
		if (neutralVariant) cliArgs.push("--neutral-variant", normalizeHex(neutralVariant));
		if (tertiary) cliArgs.push("--tertiary", normalizeHex(tertiary));

		cssText = execFileSync("npx", cliArgs, {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "pipe"],
			timeout: 60_000,
			maxBuffer: 10 * 1024 * 1024,
		});
	}

	const parsed = parseMtbCss(cssText);
	mtbCache.set(cacheKey, parsed);
	return parsed;
}

/**
 * Maps `material-theme-builder` M3 scheme roles onto official Pine (`pmndre`) CSS tokens,
 * following `pmndre/pine` commit `4a63623`:
 * - Dark: 1-step surface elevation (`--sunk = surface`, `--bg = surface-container-low`,
 *   `--surface = surface-container`, `--raised = surface-container-high`,
 *   `--line = surface-container-high`, `--dim = on-surface-variant`, `--faint = outline`).
 * - Light: low-glare editorial paper (`--bg = surface-container`, `--surface = surface-container-high`,
 *   `--sunk = surface-container-highest`, `--raised = surface-dim`,
 *   `--line = surface-container-highest` rather than `outline-variant` which is too dark for a hairline).
 * - Semantic colors (`--warn`, `--info`, `--plan`) come directly from MTB `customColors` (`blend: false`).
 */
export function mapM3ToPineTokens({ light, dark }, { brandMode = "harmonized" } = {}) {
	const isLocked = brandMode === "locked";

	const darkSunk = dark["surface"] || "#171922";
	const darkBg = dark["surface-container-low"] || dark["surface"] || "#1b1e28";
	const darkText = dark["on-surface"] || "#d4e0ec";

	const lightBg = light["surface-container"] || light["surface"] || "#ededeb";
	const lightText = light["on-surface"] || "#171922";

	return {
		dark: {
			sunk: darkSunk,
			bg: darkBg,
			surface: dark["surface-container"] || darkBg,
			raised: dark["surface-container-high"] || darkBg,
			text: darkText,
			dim: dark["on-surface-variant"] || "#9ca2c2",
			faint: dark["outline"] || "#707695",
			line: dark["surface-container-high"] || dark["surface-container-highest"] || "#2b2e3c",
			guide: hexToRgba(darkText, 0.045),
			hatchLine: hexToRgba(darkText, 0.12),
			brand: isLocked ? "#5de4c7" : dark["primary"] || "#5de4c7",
			onBrand: isLocked ? darkSunk : dark["on-primary"] || darkSunk,
			info: dark["info"] || dark["secondary"] || "#add7ff",
			plan: dark["plan"] || dark["tertiary"] || "#89ddff",
			warn: dark["warn"] || "#fffac2",
			bad: dark["error"] || "#d0679d",
			merged: dark["tertiary"] || "#b794f4",
		},
		light: {
			bg: lightBg,
			surface: light["surface-container-high"] || lightBg,
			sunk: light["surface-container-highest"] || lightBg,
			raised: light["surface-dim"] || light["surface-container-highest"] || "#d7d7d3",
			text: lightText,
			dim: light["on-surface-variant"] || "#50566b",
			faint: light["outline"] || "#707695",
			line: light["surface-container-highest"] || hexToRgba(lightText, 0.14),
			guide: hexToRgba(lightText, 0.055),
			hatchLine: hexToRgba(lightText, 0.12),
			// In locked mode on Light, use AA-safe pmndre mint (#00765e, ~5.0:1 on T94 paper)
			brand: isLocked ? "#00765e" : light["primary"] || "#00765e",
			onBrand: isLocked ? lightBg : light["on-primary"] || lightBg,
			info: light["info"] || light["secondary"] || "#2d6ea3",
			plan: light["plan"] || light["tertiary"] || "#1b7ea8",
			warn: light["warn"] || "#8c7300",
			bad: light["error"] || "#b24279",
			merged: light["tertiary"] || "#6e4bc2",
		},
	};
}

/**
 * Formats derived Dark & Light tokens as a drop-in Pine `tokens.css`
 * compatible with `card-base.css` and Pine Design's live `:root` Tokens inspector.
 */
export function formatPineTokensCss(tokens, meta = {}, { fontsPrefix = "./fonts" } = {}) {
	const header = [
		`/* Pine Brand Tokens — Declined via abernier/material-theme-builder`,
		` * Palette: ${meta.palette || "pmndre"} | Harmony: ${meta.harmony || "aligned"} | StudioSeed: ${meta.studioSeed || meta.seed || "baseline"} | Seed: ${meta.seed || "baseline"}`,
		` * Neutral: ${meta.neutral || "-"} | NeutralVariant: ${meta.neutralVariant || "-"} | Scheme: ${meta.scheme || "baseline"} | Contrast: ${meta.contrast ?? PINE_MTB_DEFAULTS.contrast} | Brand mode: ${meta.brandMode || "harmonized"}`,
		` * Recommended polarity: ${meta.recommendedTheme || "dark"} (backdrop luminance Y=${meta.backdropLuminance ?? "-"})`,
		` * Zero gradients · pmndre tonal architecture (4a63623) · Archivo + JetBrains Mono`,
		` */`,
	].join("\n");

	const renderVars = (t) =>
		[
			`  --bg: ${t.bg};`,
			`  --sunk: ${t.sunk};`,
			`  --surface: ${t.surface};`,
			`  --raised: ${t.raised};`,
			`  --text: ${t.text};`,
			`  --dim: ${t.dim};`,
			`  --faint: ${t.faint};`,
			`  --line: ${t.line};`,
			`  --guide: ${t.guide};`,
			`  --hatch-line: ${t.hatchLine};`,
			`  --brand: ${t.brand};`,
			`  --on-brand: ${t.onBrand};`,
			`  --info: ${t.info};`,
			`  --plan: ${t.plan};`,
			`  --warn: ${t.warn};`,
			`  --bad: ${t.bad};`,
			`  --merged: ${t.merged};`,
		].join("\n");

	return `${header}

@font-face {
  font-family: "Archivo";
  src: url("${fontsPrefix}/archivo.woff2") format("woff2");
  font-weight: 100 900;
  font-stretch: 62% 125%;
  font-style: normal;
  font-display: swap;
}

@font-face {
  font-family: "JetBrains Mono";
  src: url("${fontsPrefix}/jetbrains-mono.woff2") format("woff2");
  font-weight: 100 800;
  font-style: normal;
  font-display: swap;
}

:root,
[data-theme="dark"] {
  color-scheme: dark;
  --sans: "Archivo", ui-sans-serif, system-ui, -apple-system, sans-serif;
  --mono: "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace;

${renderVars(tokens.dark)}
}

[data-theme="light"] {
  color-scheme: light;

${renderVars(tokens.light)}
}
`;
}

/**
 * Full pipeline: infers the seed(s) from options / history / multi-media (Google MCU),
 * invokes `material-theme-builder` (with Pine's historical `tonalSpot` + `colorMatch: false` +
 * `neutral` + `neutralVariant` + `customColors`), maps to `pmndre` Dark & Light tokens,
 * and returns `{ ...spec, tokens, css }`.
 */
export async function deriveReleasePalette(opts = {}) {
	const rawSpec = await inferSeedSpec(opts);
	const spec = await applyHarmonyTransform(rawSpec, {
		harmony: opts.harmony ?? "auto",
		explicitScheme: Boolean(opts.scheme),
	});
	if (!spec.seed || spec.source === "baseline") {
		const css = formatPineTokensCss(PMNDRE_BASELINE, spec, { fontsPrefix: opts.fontsPrefix || "./fonts" });
		return {
			...spec,
			tokens: PMNDRE_BASELINE,
			css,
		};
	}

	const m3 = await runMaterialThemeBuilder({
		seed: spec.seed,
		scheme: spec.scheme,
		contrast: spec.contrast,
		colorMatch: spec.colorMatch,
		secondary: spec.secondary,
		neutral: spec.neutral,
		neutralVariant: spec.neutralVariant,
		tertiary: spec.tertiary,
	});
	const tokens = mapM3ToPineTokens(m3, { brandMode: spec.brandMode });
	const css = formatPineTokensCss(tokens, spec, { fontsPrefix: opts.fontsPrefix || "./fonts" });
	return {
		...spec,
		tokens,
		css,
	};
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

async function main() {
	const args = process.argv.slice(2);
	if (args.includes("--help") || args.includes("-h")) {
		console.log(
			"Usage: node .agents/skills/pr-reel/scripts/derive-palette.mjs [options]\n" +
				"  --palette <auto|pmndre|pmndre-mtb|warm-ochre|nordic-blue|sage-mineral|dusty-rose|teal-ceramic|lavender-stone|olive-brass|cool-concrete>\n" +
				"  --seed <#rrggbb>             Explicit dominant studio seed hex\n" +
				"  --secondary <#rrggbb>        Optional M3 secondary hex override\n" +
				"  --neutral <#rrggbb>          Optional M3 neutral surface hex override\n" +
				"  --neutral-variant <#rrggbb>  Optional M3 neutralVariant hex override (muted text & hairlines)\n" +
				"  --tertiary <#rrggbb>         Optional M3 tertiary hex override\n" +
				"  --look <slug>                Studio look slug (e.g. terracotta-atelier, nocturne-desk)\n" +
				"  --release <vX.Y.Z>           Release tag to resolve from --history\n" +
				"  --history <path>             reel-performance.json path (repeatable)\n" +
				"  --from-media <path>          Image or MP4 path (repeatable; pooled MCU QuantizerCelebi + Score)\n" +
				"  --harmony <mode>             auto (default: expressive for chromatic studios) | aligned | analogous | expressive | split-complementary | complementary | complementary-full | triadic\n" +
				"  --scheme <name>              tonalSpot|neutral|fidelity|content|monochrome|vibrant|expressive\n" +
				"  --contrast <num>             M3 contrast [-1..1] (default 0.25; 0 for desktop-app parity)\n" +
				"  --color-match                Enable M3 content colorMatch (default off, per pmndre/pine 4a63623)\n" +
				"  --brand-mode <mode>          harmonized (default) | locked\n" +
				"  --format <css|json>          Output format (default css)\n" +
				"  --out <file>                 Write output to file instead of stdout",
		);
		return;
	}

	const result = await deriveReleasePalette({
		palette: argValue(args, "--palette") || "auto",
		seed: argValue(args, "--seed"),
		secondary: argValue(args, "--secondary"),
		neutral: argValue(args, "--neutral"),
		neutralVariant: argValue(args, "--neutral-variant"),
		tertiary: argValue(args, "--tertiary"),
		look: argValue(args, "--look"),
		release: argValue(args, "--release"),
		historyPaths: argValues(args, "--history"),
		mediaPaths: argValues(args, "--from-media"),
		harmony: argValue(args, "--harmony") || "auto",
		scheme: argValue(args, "--scheme"),
		contrast: argValue(args, "--contrast") != null ? Number(argValue(args, "--contrast")) : PINE_MTB_DEFAULTS.contrast,
		colorMatch: args.includes("--color-match"),
		brandMode: argValue(args, "--brand-mode") || "harmonized",
	});

	const format = (argValue(args, "--format") || "css").toLowerCase();
	const output =
		format === "json"
			? JSON.stringify(
					{
						source: result.source,
						palette: result.palette,
						look: result.look,
						harmonyMode: result.harmonyMode,
						harmony: result.harmony,
						studioSeed: result.studioSeed,
						seed: result.seed,
						secondary: result.secondary,
						neutral: result.neutral,
						neutralVariant: result.neutralVariant,
						tertiary: result.tertiary,
						scheme: result.scheme,
						contrast: result.contrast,
						colorMatch: result.colorMatch,
						brandMode: result.brandMode,
						backdropLuminance: result.backdropLuminance,
						recommendedTheme: result.recommendedTheme,
						extractionMethod: result.extractionMethod || null,
						rankedSeeds: result.rankedSeeds || null,
						tokens: result.tokens,
					},
					null,
					2,
				) + "\n"
			: result.css;

	const outPath = argValue(args, "--out");
	if (outPath) {
		fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
		fs.writeFileSync(outPath, output, "utf8");
	} else {
		process.stdout.write(output);
	}
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
	main().catch((err) => {
		console.error(err?.message || err);
		process.exit(1);
	});
}
