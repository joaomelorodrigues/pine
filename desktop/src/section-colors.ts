// Restrained, contrast-safe colors for sidebar collapsible sections (folders, zones,
// and agent sections). Any user-chosen hex is clamped in OKLCH so wild or extreme picks (neon green,
// pure black, pure white, electric yellow) are softened into calm tones whose tint, border, and
// header ink stay readable on every light and dark theme.
import type { CSSProperties } from "react";
import { isHex } from "./theme.ts";

/**
 * Curated, quiet presets for sidebar sections: distinct hues spaced around the wheel, all tuned
 * within the safe OKLCH lightness and chroma band so they never shout or fight the theme.
 */
export const SECTION_COLORS = [
	{ name: "Teal", hex: "#46b29d" },
	{ name: "Green", hex: "#5ea86b" },
	{ name: "Blue", hex: "#5c8dd6" },
	{ name: "Indigo", hex: "#7776cc" },
	{ name: "Violet", hex: "#9b79cf" },
	{ name: "Pink", hex: "#cd70a1" },
	{ name: "Coral", hex: "#d68265" },
	{ name: "Amber", hex: "#c79a42" },
	{ name: "Slate", hex: "#8a92a6" },
] as const;

const PRESETS = new Set<string>(SECTION_COLORS.map((c) => c.hex));

/** Key for an agent's section in the side bar (its fold key). */
export const agentSectionKey = (agent: string): string => `agent:${agent}`;
/** Key for a custom sidebar zone's section color (matches its fold key). */
export const zoneSectionKey = (id: string): string => `zone:${id}`;

const zoneGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
// A single emoji grapheme: default emoji presentation, a pictograph paired with VS16 /
// skin-tone modifier / ZWJ, a regional-indicator flag pair, or a keycap sequence.
const EMOJI_GRAPHEME = /^(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier}|\u200D)|\p{Regional_Indicator}{2}|[0-9#*]\uFE0F?\u20E3)/u;

/** Whether `v` is a valid custom zone icon: one single emoji grapheme, no spaces or control characters. */
export function isZoneIcon(v: string): boolean {
	if (!v || v.length > 32 || /[\p{White_Space}\p{Cc}]/u.test(v)) return false;
	const parts = [...zoneGraphemes.segment(v)].map((g) => g.segment);
	return parts.length === 1 && !parts[0].includes("\uFE0E") && EMOJI_GRAPHEME.test(parts[0]);
}

// OKLCH safety rails: caps saturation to avoid neon/garish tints, clamps lightness so pure black
// or white never vanishes or blinds, and fixes dark/light ink lightness for guaranteed AA contrast.
const NEUTRAL_CHROMA = 0.015;
const MAX_CHROMA = 0.135;
const INK_MAX_CHROMA = 0.13;
const TINT_L_MIN = 0.56;
const TINT_L_MAX = 0.72;
const INK_DARK_L = 0.78;
const INK_LIGHT_L = 0.45;

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toSrgb = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

/** Converts a `#rrggbb` hex string to perceptual OKLCH `[L, C, H]` (`L` in 0..1, `C >= 0`, `H` in 0..360). */
export function hexToOklch(hex: string): [number, number, number] {
	const r = parseInt(hex.slice(1, 3), 16) / 255;
	const g = parseInt(hex.slice(3, 5), 16) / 255;
	const b = parseInt(hex.slice(5, 7), 16) / 255;
	const lr = toLinear(r);
	const lg = toLinear(g);
	const lb = toLinear(b);
	const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
	const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
	const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
	const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
	const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
	const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
	const C = Math.hypot(A, B);
	const H = C < 1e-6 ? 0 : (Math.atan2(B, A) * 180) / Math.PI;
	return [L, C, H < 0 ? H + 360 : H];
}

function oklchToLinearRgb(L: number, C: number, H: number): [number, number, number] {
	const rad = (H * Math.PI) / 180;
	const A = C * Math.cos(rad);
	const B = C * Math.sin(rad);
	const l_ = L + 0.3963377774 * A + 0.2158037573 * B;
	const m_ = L - 0.1055613458 * A - 0.0638541728 * B;
	const s_ = L - 0.0894841775 * A - 1.2914855480 * B;
	const l = l_ * l_ * l_;
	const m = m_ * m_ * m_;
	const s = s_ * s_ * s_;
	return [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
	];
}

const inGamut = ([r, g, b]: [number, number, number]): boolean => r >= -1e-4 && r <= 1.0001 && g >= -1e-4 && g <= 1.0001 && b >= -1e-4 && b <= 1.0001;

/** Converts OKLCH back to `#rrggbb`, bisecting chroma downward when needed to preserve lightness and hue in sRGB. */
export function oklchToHex(L: number, C: number, H: number): string {
	let rgb = oklchToLinearRgb(L, C, H);
	if (!inGamut(rgb)) {
		let lo = 0;
		let hi = C;
		for (let i = 0; i < 16; i++) {
			const mid = (lo + hi) / 2;
			if (inGamut(oklchToLinearRgb(L, mid, H))) lo = mid;
			else hi = mid;
		}
		rgb = oklchToLinearRgb(L, lo, H);
	}
	const byte = (v: number) => Math.round(Math.min(1, Math.max(0, toSrgb(Math.min(1, Math.max(0, v))))) * 255).toString(16).padStart(2, "0");
	return `#${byte(rgb[0])}${byte(rgb[1])}${byte(rgb[2])}`;
}

/**
 * Normalizes any `#rrggbb` color into the safe sidebar section band (bounded chroma and mid-range
 * lightness). Curated presets pass through unchanged; invalid inputs return undefined.
 */
export function clampSectionColor(raw: unknown): string | undefined {
	if (!isHex(raw)) return undefined;
	const lower = raw.toLowerCase();
	if (PRESETS.has(lower)) return lower;
	const [L, C, H] = hexToOklch(lower);
	const safeC = C < NEUTRAL_CHROMA ? 0 : Math.min(C, MAX_CHROMA);
	const safeL = Math.min(TINT_L_MAX, Math.max(TINT_L_MIN, L));
	return oklchToHex(safeL, safeC, H);
}

/**
 * Resolves a section color into its three theme-safe hex values:
 * - `tint`: clamped mid-tone for the tree rail and subtle hover/active row accent
 * - `inkDark`: readable header icon/label ink for dark themes (OKLCH L = 0.78)
 * - `inkLight`: readable header icon/label ink for light themes (OKLCH L = 0.45)
 */
export function sectionTintColors(raw: unknown): { tint: string; inkDark: string; inkLight: string } | undefined {
	const tint = clampSectionColor(raw);
	if (!tint) return undefined;
	const [, C, H] = hexToOklch(tint);
	const inkC = C < NEUTRAL_CHROMA ? 0 : Math.min(C, INK_MAX_CHROMA);
	return {
		tint,
		inkDark: oklchToHex(INK_DARK_L, inkC, H),
		inkLight: oklchToHex(INK_LIGHT_L, inkC, H),
	};
}

/** Inline CSS custom properties for a `[data-section-tinted]` sidebar collapsible. */
export function sectionTintStyle(raw: unknown): CSSProperties | undefined {
	const resolved = sectionTintColors(raw);
	if (!resolved) return undefined;
	return {
		"--section-tint": resolved.tint,
		"--section-ink-dark": resolved.inkDark,
		"--section-ink-light": resolved.inkLight,
	} as CSSProperties;
}
