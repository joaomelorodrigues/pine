#!/usr/bin/env node
// Derives a declined Pine (`pmndre`) Dark & Light CSS token palette for a release or reel
// using `abernier/material-theme-builder` (Material Color Utilities / HCT tonal palettes),
// with deterministic seed inference from the release's studio look, canonical palette family,
// history files, or peripheral video/image studio framing.
//
// Usage:
//   node .agents/skills/pr-reel/scripts/derive-palette.mjs --palette sage-mineral [--format css|json]
//   node .agents/skills/pr-reel/scripts/derive-palette.mjs --seed "#A9865E" --scheme tonalSpot --contrast 0.25 --brand-mode harmonized
//   node .agents/skills/pr-reel/scripts/derive-palette.mjs --release v0.97.0 --history reel-performance.json --out tokens.css

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

/**
 * Curated studio seeds per canonical release palette family (aligned with `check-variety.mjs`).
 * `tonalSpot` keeps neutral surfaces restrained (`HCT C = 6`, matching `pmndre` architectural slate/paper)
 * while yielding a legible, cohesive accent (`C = 36`) even from desaturated mineral/plaster walls.
 * `cool-concrete` uses `neutral` to stay quasi-achromatic.
 */
export const PALETTE_PRESETS = {
	"warm-ochre": {
		seed: "#a9865e",
		neutral: "#8c7254",
		scheme: "tonalSpot",
		description: "Warm ochre limewash plaster & honed maple",
	},
	"nordic-blue": {
		seed: "#5e84a3",
		neutral: "#4c5d70",
		scheme: "tonalSpot",
		description: "Nordic fjord mineral plaster & basalt slate",
	},
	"sage-mineral": {
		seed: "#638273",
		neutral: "#8a867e",
		scheme: "tonalSpot",
		description: "Sage mineral limewash & honed travertine",
	},
	"dusty-rose": {
		seed: "#9e6e79",
		neutral: "#8e797c",
		scheme: "tonalSpot",
		description: "Dusty rose clay plaster & powdered stone",
	},
	"teal-ceramic": {
		seed: "#48827f",
		neutral: "#6f807f",
		scheme: "tonalSpot",
		description: "Celadon ceramic limewash & limestone",
	},
	"lavender-stone": {
		seed: "#6b6090",
		neutral: "#89829c",
		scheme: "tonalSpot",
		description: "Amethyst mineral limewash & alabaster",
	},
	"olive-brass": {
		seed: "#6d7650",
		neutral: "#8e8568",
		scheme: "tonalSpot",
		description: "Olive limewash plaster & brass-toned sandstone",
	},
	"cool-concrete": {
		seed: "#6b747e",
		neutral: "#8a9096",
		scheme: "neutral",
		description: "Architectural cool concrete & pewter",
	},
};

export const LOOK_PRESETS = {
	"nocturne-desk": {
		palette: "nocturne-desk",
		seed: "#5b7394",
		tertiary: "#c88a4b",
		scheme: "tonalSpot",
		description: "Midnight plaster & warm 3000K amber rim",
	},
	understated: {
		palette: "pmndre",
		seed: null,
		scheme: null,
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
 * Extracts a deterministic studio seed `#rrggbb` from an image or video file by sampling
 * only the outer 12% peripheral frame border (where the architectural studio backdrop lives
 * in `pr-reel` framing, avoiding dark 75–90% IDE UI contamination) and excluding clipped
 * darks (`Y < 25`) and specular whites (`Y > 235`).
 */
export function extractPeripheralSeedFromMedia(mediaPath) {
	if (!mediaPath || !fs.existsSync(mediaPath)) return null;
	const w = 160;
	const h = 90;
	const isImage = /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(mediaPath);
	const captureFrame = (seekSec) => {
		const args = ["-v", "error"];
		if (seekSec > 0) args.push("-ss", String(seekSec));
		args.push(
			"-i",
			mediaPath,
			"-frames:v",
			"1",
			"-vf",
			`scale=${w}:${h}:flags=area`,
			"-f",
			"rawvideo",
			"-pix_fmt",
			"rgb24",
			"pipe:1",
		);
		return execFileSync("ffmpeg", args, {
			stdio: ["ignore", "pipe", "pipe"],
			maxBuffer: 2 * 1024 * 1024,
			timeout: 15_000,
		});
	};
	let raw = null;
	try {
		raw = captureFrame(isImage ? 0 : 0.2);
		if (!isImage && (!raw || raw.length < w * h * 3)) {
			raw = captureFrame(0);
		}
	} catch {
		return null;
	}
	if (!raw || raw.length < w * h * 3) return null;

	const marginX = Math.max(2, Math.floor(w * 0.12));
	const marginY = Math.max(2, Math.floor(h * 0.12));

	// Bin peripheral pixels by 15° hue wedges (24 bins) + one neutral bin so the dominant
	// studio plaster/wall hue wins cleanly over any bezel edge.
	const hueBins = Array.from({ length: 24 }, () => ({ wSum: 0, r: 0, g: 0, b: 0 }));
	const neutralBin = { wSum: 0, r: 0, g: 0, b: 0 };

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
			if (yLuma < 25 || yLuma > 235) continue;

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
			const binIdx = Math.floor(hue / 15) % 24;
			const weight = 0.5 + sat * 1.5;
			hueBins[binIdx].wSum += weight;
			hueBins[binIdx].r += r * weight;
			hueBins[binIdx].g += g * weight;
			hueBins[binIdx].b += b * weight;
		}
	}

	let best = hueBins.reduce((a, b) => (b.wSum > a.wSum ? b : a), hueBins[0]);
	if (best.wSum < 15 && neutralBin.wSum > 0) {
		best = neutralBin;
	}
	if (best.wSum <= 0) return null;
	const hex = rgbToHex(best.r / best.wSum, best.g / best.wSum, best.b / best.wSum);
	const isNearNeutral = best === neutralBin;
	return { seed: hex, scheme: isNearNeutral ? "neutral" : "tonalSpot" };
}

/**
 * Deterministic 7-level seed inference priority chain:
 * 1. Explicit `--seed`
 * 2. Explicit `--palette` (`pmndre` -> baseline, or one of 8 canonical studio families)
 * 3. Explicit `--look` (exact `LOOK_PRESETS` -> `inferPalette({ look })`)
 * 4. Explicit `--from-media` (peripheral border sampling)
 * 5. `--release` + `--history` (reads active non-retired entries via `check-variety.mjs`)
 * 6. Implicit fallback media (`fallbackMediaPath`, peripheral border sampling) when `palette === "auto"`
 * 7. Canonical `pmndre` baseline
 */
export function inferSeedSpec({
	seed = null,
	secondary = null,
	neutral = null,
	tertiary = null,
	palette = "auto",
	look = null,
	release = null,
	historyPaths = [],
	mediaPath = null,
	fallbackMediaPath = null,
	scheme = null,
	contrast = 0.25,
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

	const finalize = (spec) => ({
		...spec,
		secondary: normalizeHex(secondary) ?? spec.secondary ?? null,
		neutral: normalizeHex(neutral) ?? spec.neutral ?? null,
		tertiary: normalizeHex(tertiary) ?? spec.tertiary ?? null,
		scheme: scheme ?? spec.scheme ?? "tonalSpot",
		contrast: resolvedContrast,
		brandMode,
	});

	// 1. Explicit --seed
	if (seed) {
		return finalize({
			source: "seed",
			palette: palette && palette !== "auto" ? palette : "custom",
			look: look || null,
			seed: normalizeHex(seed),
			scheme: scheme || "tonalSpot",
		});
	}

	// 2. Explicit --palette
	const palKey = palette ? String(palette).trim().toLowerCase() : "auto";
	if (palKey === "pmndre" || palKey === "default" || palKey === "none") {
		return finalize({ source: "baseline", palette: "pmndre", look: look || null, seed: null, scheme: null });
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
				scheme: p.scheme,
			});
		}
		if (LOOK_PRESETS[palKey]) {
			const l = LOOK_PRESETS[palKey];
			return finalize({
				source: "look",
				palette: l.palette,
				look: palKey,
				seed: l.seed,
				tertiary: l.tertiary || null,
				scheme: l.scheme,
			});
		}
		throw new Error(
			`Unsupported --palette "${palette}". Use "auto", "pmndre", or one of: ${CANONICAL_PALETTES.join(", ")}`,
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
				tertiary: l.tertiary || null,
				scheme: l.scheme,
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
				scheme: p.scheme,
			});
		}
	}

	// 4. Explicit --from-media
	if (mediaPath) {
		const sampled = extractPeripheralSeedFromMedia(mediaPath);
		if (sampled) {
			return finalize({
				source: "media",
				palette: "sampled",
				look: look || null,
				seed: sampled.seed,
				scheme: sampled.scheme,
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
						scheme: p.scheme,
					});
				}
				if (entry.look && LOOK_PRESETS[entry.look.toLowerCase()]) {
					const l = LOOK_PRESETS[entry.look.toLowerCase()];
					return finalize({
						source: "history",
						palette: l.palette,
						look: entry.look,
						seed: l.seed,
						tertiary: l.tertiary || null,
						scheme: l.scheme,
					});
				}
			}
		}
	}

	// 6. Implicit fallback media (first clip in auto mode)
	if (fallbackMediaPath) {
		const sampled = extractPeripheralSeedFromMedia(fallbackMediaPath);
		if (sampled) {
			return finalize({
				source: "media-auto",
				palette: "sampled",
				look: look || null,
				seed: sampled.seed,
				scheme: sampled.scheme,
			});
		}
	}

	// 7. Canonical pmndre baseline
	return finalize({ source: "baseline", palette: "pmndre", look: null, seed: null, scheme: null });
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
 * Invokes `abernier/material-theme-builder` (programmatic import if installed locally,
 * otherwise `npx -y material-theme-builder`) and returns resolved `{ light, dark }` M3 role hex maps.
 */
export async function runMaterialThemeBuilder({
	seed,
	scheme = "tonalSpot",
	contrast = 0.25,
	secondary = null,
	neutral = null,
	tertiary = null,
}) {
	const normSeed = normalizeHex(seed);
	const cacheKey = JSON.stringify({ normSeed, scheme, contrast, secondary, neutral, tertiary });
	if (mtbCache.has(cacheKey)) return mtbCache.get(cacheKey);

	let cssText = null;
	// Prefer direct programmatic import when installed locally (zero process spawn overhead)
	try {
		const mod = await import("material-theme-builder");
		if (typeof mod?.builder === "function") {
			const opts = { scheme, contrast };
			if (secondary) opts.secondary = normalizeHex(secondary);
			if (neutral) opts.neutral = normalizeHex(neutral);
			if (tertiary) opts.tertiary = normalizeHex(tertiary);
			cssText = mod.builder(normSeed, opts).toCss();
		}
	} catch {
		// Fall back to npx CLI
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
			"--format",
			"css",
		];
		if (secondary) cliArgs.push("--secondary", normalizeHex(secondary));
		if (neutral) cliArgs.push("--neutral", normalizeHex(neutral));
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
 * Maps `material-theme-builder` M3 scheme roles onto official Pine (`pmndre`) CSS tokens
 * using the 1-step `surfaceContainer` elevation shift so Dark (`T6/T10/T12/T17`) and Light
 * (`T94/T92/T90/T87` paper) preserve `pmndre`'s exact architectural tonal signature while
 * adapting cohesively to each release studio seed.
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
			line: dark["surface-container-highest"] || dark["outline-variant"] || "#2b2e3c",
			guide: hexToRgba(darkText, 0.045),
			hatchLine: hexToRgba(darkText, 0.12),
			brand: isLocked ? "#5de4c7" : dark["primary"] || "#5de4c7",
			onBrand: isLocked ? darkSunk : dark["on-primary"] || darkSunk,
			info: dark["secondary"] || "#add7ff",
			plan: dark["primary"] || "#89ddff",
			warn: "#fffac2",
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
			line: light["outline-variant"] || hexToRgba(lightText, 0.14),
			guide: hexToRgba(lightText, 0.055),
			hatchLine: hexToRgba(lightText, 0.12),
			// In locked mode on Light, use AA-safe pmndre mint (#00765e, ~5.0:1 on T94 paper)
			brand: isLocked ? "#00765e" : light["primary"] || "#00765e",
			onBrand: isLocked ? lightBg : light["on-primary"] || lightBg,
			info: light["secondary"] || "#2d6ea3",
			plan: light["primary"] || "#1b7ea8",
			warn: "#8c7300",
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
		` * Palette: ${meta.palette || "pmndre"} | Seed: ${meta.seed || "baseline"} | Scheme: ${meta.scheme || "baseline"} | Contrast: ${meta.contrast ?? 0.25} | Brand mode: ${meta.brandMode || "harmonized"}`,
		` * Zero gradients · pmndre tonal architecture · Archivo + JetBrains Mono`,
		` */`,
	].join("\n");

	const block = (t) =>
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
  src: url("${fontsPrefix}/archivo.woff2") format("woff2-variations");
  font-weight: 100 900;
  font-stretch: 62% 125%;
  font-display: swap;
}

@font-face {
  font-family: "JetBrains Mono";
  src: url("${fontsPrefix}/jetbrains-mono.woff2") format("woff2-variations");
  font-weight: 100 800;
  font-display: swap;
}

:root,
[data-theme="dark"] {
  --u: 8px;
  --p: 32px;
  --g: 24px;
  --cols: 12;
${block(tokens.dark)}
  --sans: "Archivo", "Helvetica Neue", Arial, sans-serif;
  --mono: "JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace;
  --motion-fade: 0.42s;
}

[data-theme="light"] {
${block(tokens.light)}
}
`;
}

/**
 * End-to-end derivation: infers seed spec, runs `abernier/material-theme-builder`
 * (or returns canonical `pmndre` baseline), maps to Pine tokens, and generates CSS.
 */
export async function deriveReleasePalette(options = {}) {
	const spec = inferSeedSpec(options);
	if (!spec.seed) {
		return {
			...spec,
			tokens: PMNDRE_BASELINE,
			css: formatPineTokensCss(PMNDRE_BASELINE, spec, { fontsPrefix: options.fontsPrefix || "./fonts" }),
		};
	}

	const m3 = await runMaterialThemeBuilder({
		seed: spec.seed,
		scheme: spec.scheme,
		contrast: spec.contrast,
		secondary: spec.secondary,
		neutral: spec.neutral,
		tertiary: spec.tertiary,
	});
	const tokens = mapM3ToPineTokens(m3, { brandMode: spec.brandMode });
	const css = formatPineTokensCss(tokens, spec, { fontsPrefix: options.fontsPrefix || "./fonts" });
	return { ...spec, tokens, css };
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

const HELP = `Usage:
  derive-palette.mjs [options]

Derives a declined Pine (pmndre) Dark & Light CSS token palette via abernier/material-theme-builder.

Options:
  --palette <name>       auto (default), pmndre, or one of: ${CANONICAL_PALETTES.join(", ")}
  --seed <hex>           Explicit primary seed color (#rrggbb)
  --secondary <hex>      Optional secondary seed color
  --neutral <hex>        Optional neutral surface seed color
  --tertiary <hex>       Optional tertiary seed color
  --look <slug>          Studio look name (e.g. sage-plaster-atelier, nocturne-desk)
  --release <vX.Y.Z>     Release tag to infer studio palette from --history
  --history <path>       History JSON (reel-performance.json / pr-reels-state.json); repeatable
  --from-media <path>    Image or MP4 to sample peripheral studio border seed
  --scheme <name>        M3 scheme: ${VALID_SCHEMES.join(" | ")} (default: preset's curated scheme)
  --contrast <num>       M3 contrast in [-1, 1] (default: 0.25 for WCAG AA+ on Light & Dark)
  --brand-mode <mode>    harmonized (default: release accent) | locked (pmndre mint)
  --format <css|json>    Output format (default: json)
  --out <path>           Write output to file instead of stdout`;

async function runCli() {
	const args = process.argv.slice(2);
	if (args.includes("--help") || args.includes("-h")) {
		console.log(HELP);
		return;
	}
	const result = await deriveReleasePalette({
		seed: argValue(args, "--seed"),
		secondary: argValue(args, "--secondary"),
		neutral: argValue(args, "--neutral"),
		tertiary: argValue(args, "--tertiary"),
		palette: argValue(args, "--palette") ?? "auto",
		look: argValue(args, "--look"),
		release: argValue(args, "--release"),
		historyPaths: argValues(args, "--history"),
		mediaPath: argValue(args, "--from-media"),
		scheme: argValue(args, "--scheme"),
		contrast: argValue(args, "--contrast") !== null ? Number(argValue(args, "--contrast")) : 0.25,
		brandMode: argValue(args, "--brand-mode") ?? "harmonized",
	});

	const fmt = (argValue(args, "--format") || "json").toLowerCase();
	const outPath = argValue(args, "--out");
	const payload = fmt === "css" ? result.css : `${JSON.stringify(result, null, 2)}\n`;
	if (outPath) {
		fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
		fs.writeFileSync(outPath, payload);
	} else {
		process.stdout.write(payload);
	}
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
