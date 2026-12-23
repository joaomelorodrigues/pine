// Bidirectional W3C Design Tokens Format Module 2025.10 + Color Module 2025.10 (with 2022 draft
// fallback) <-> CSS `:root` custom properties conversion, natively compatible with Figma Variables
// JSON import/export. Pure TypeScript with zero dependencies and no Node imports so both
// daemon/tests and the browser renderer can import it directly.

import type { DesignToken } from "./design.ts";
import {
	DTCG_COLOR_SPACES,
	type DtcgColorComponent,
	type DtcgColorSpace,
	type DtcgColorValue,
	type ParsedCssColor,
	formatCssColor,
	formatHexInOriginalSpace,
	isCssColor,
	parseCssColor,
	parseDtcgColorObject,
	toDtcgColorValue,
} from "./design-color.ts";

export {
	DTCG_COLOR_SPACES,
	formatCssColor,
	formatHexInOriginalSpace,
	isCssColor,
	parseCssColor,
	parseDtcgColorObject,
	toDtcgColorValue,
};
export type { DtcgColorComponent, DtcgColorSpace, DtcgColorValue, ParsedCssColor };

export interface DtcgDimensionValue {
	value: number;
	unit: "px" | "rem";
}

export interface DtcgDurationValue {
	value: number;
	unit: "ms" | "s";
}

export type DtcgFontFamilyValue = string | string[];
export type DtcgFontWeightValue = number | string;
export type DtcgCubicBezierValue = [number, number, number, number];

export type DtcgStrokeStyleKeyword =
	| "solid"
	| "dashed"
	| "dotted"
	| "double"
	| "groove"
	| "ridge"
	| "outset"
	| "inset";

export interface DtcgStrokeStyleObjectValue {
	dashArray: Array<DtcgDimensionValue | string>;
	lineCap: "round" | "butt" | "square";
}

export type DtcgStrokeStyleValue = DtcgStrokeStyleKeyword | DtcgStrokeStyleObjectValue;

export interface DtcgBorderValue {
	color: DtcgColorValue | string;
	width: DtcgDimensionValue | string;
	style: DtcgStrokeStyleValue | string;
}

export interface DtcgTransitionValue {
	duration: DtcgDurationValue | string;
	delay: DtcgDurationValue | string;
	timingFunction: DtcgCubicBezierValue | string;
}

export interface DtcgShadowItemValue {
	color: DtcgColorValue | string;
	offsetX: DtcgDimensionValue | string;
	offsetY: DtcgDimensionValue | string;
	blur: DtcgDimensionValue | string;
	spread: DtcgDimensionValue | string;
	inset?: boolean;
}

export type DtcgShadowValue = DtcgShadowItemValue | DtcgShadowItemValue[];

export interface DtcgGradientStopValue {
	color: DtcgColorValue | string;
	position: number;
}

export type DtcgGradientValue = DtcgGradientStopValue[];

export interface DtcgTypographyValue {
	fontFamily: DtcgFontFamilyValue;
	fontSize: DtcgDimensionValue | string;
	fontWeight: DtcgFontWeightValue;
	letterSpacing: DtcgDimensionValue | string;
	lineHeight: number | string;
}

export type DtcgTokenType =
	| "color"
	| "dimension"
	| "fontFamily"
	| "fontWeight"
	| "duration"
	| "cubicBezier"
	| "number"
	| "strokeStyle"
	| "border"
	| "transition"
	| "shadow"
	| "gradient"
	| "typography"
	| "string";

export type DtcgTokenValue =
	| DtcgColorValue
	| DtcgDimensionValue
	| DtcgDurationValue
	| DtcgFontFamilyValue
	| DtcgFontWeightValue
	| DtcgCubicBezierValue
	| DtcgStrokeStyleValue
	| DtcgBorderValue
	| DtcgTransitionValue
	| DtcgShadowValue
	| DtcgGradientValue
	| DtcgTypographyValue
	| number
	| string;

export interface DtcgCodeSyntaxExtension {
	"com.figma.codeSyntax": {
		WEB: string;
	};
}

export interface DtcgToken {
	$type: DtcgTokenType;
	$value: DtcgTokenValue;
	$description?: string;
	$deprecated?: boolean | string;
	$extensions?: DtcgCodeSyntaxExtension;
}

export interface DtcgGroup {
	$type?: DtcgTokenType;
	$description?: string;
	$deprecated?: boolean | string;
	$extends?: string;
	[key: string]: DtcgToken | DtcgGroup | string | boolean | undefined;
}

export interface DtcgDocument {
	$description?: string;
	[group: string]: DtcgGroup | DtcgToken | string | undefined;
}

export interface ResolvedCssToken {
	name: string;
	value: string;
	path: string;
	type: string;
	aliasOf?: string;
	description?: string;
	deprecated?: boolean | string;
}

export interface SkippedDtcgToken {
	path: string;
	reason: string;
}

export type ImportDtcgResult =
	| { ok: true; tokens: ResolvedCssToken[]; skipped: SkippedDtcgToken[] }
	| { ok: false; error: string; skipped?: SkippedDtcgToken[] };

export const DTCG_KEY_RE = /^[^${}.][^{}.]*$/;

// ---- Shared constants & helpers ----------------------------------------------------------------

const GENERIC_FONT_FAMILIES = new Set([
	"serif",
	"sans-serif",
	"monospace",
	"cursive",
	"fantasy",
	"system-ui",
	"ui-serif",
	"ui-sans-serif",
	"ui-monospace",
	"ui-rounded",
	"emoji",
	"math",
	"fangsong",
]);

const FONT_VAR_NAME_RE =
	/(?:^--(?:font(?:$|[-_](?:family|sans|serif|mono|display|body|heading|code|ui|text))|sans|serif|mono)$|[-_]font(?:[-_]family)?$)/i;

const FONT_WEIGHT_VAR_NAME_RE =
	/(?:^--(?:font[-_]?weight|weight|fw)(?:$|[-_0-9])|[-_](?:font[-_]?weight|weight)$)/i;

const FONT_WEIGHT_KEYWORDS: Record<string, number> = {
	thin: 100,
	hairline: 100,
	"extra-light": 200,
	"ultra-light": 200,
	light: 300,
	normal: 400,
	regular: 400,
	book: 400,
	medium: 500,
	"semi-bold": 600,
	"demi-bold": 600,
	bold: 700,
	"extra-bold": 800,
	"ultra-bold": 800,
	black: 900,
	heavy: 900,
	"extra-black": 950,
	"ultra-black": 950,
};

const STROKE_STYLE_KEYWORDS = new Set<string>([
	"solid",
	"dashed",
	"dotted",
	"double",
	"groove",
	"ridge",
	"outset",
	"inset",
]);

const LINE_CAP_KEYWORDS = new Set<string>(["round", "butt", "square"]);

const CSS_EASING_KEYWORDS: Record<string, DtcgCubicBezierValue> = {
	linear: [0, 0, 1, 1],
	ease: [0.25, 0.1, 0.25, 1],
	"ease-in": [0.42, 0, 1, 1],
	"ease-out": [0, 0, 0.58, 1],
	"ease-in-out": [0.42, 0, 0.58, 1],
};

function round6(n: number): number {
	const r = Math.round(n * 1e6) / 1e6;
	return r === 0 ? 0 : r;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

const hasOwn = (obj: object, key: string): boolean => Object.prototype.hasOwnProperty.call(obj, key);

function deepClone<T>(val: T): T {
	if (Array.isArray(val)) return val.map((item) => deepClone(item)) as unknown as T;
	if (isPlainObject(val)) {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(val)) out[k] = deepClone(v);
		return out as T;
	}
	return val;
}

// ---- CSS token splitting helpers ---------------------------------------------------------------

/** Splits a CSS value on whitespace outside parentheses and quotes. */
function splitCssSpaceTokens(raw: string): string[] | undefined {
	const parts: string[] = [];
	let cur = "";
	let depth = 0;
	let quote = "";
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (quote) {
			if (ch === "\\" && i + 1 < raw.length) {
				cur += ch + raw[++i];
				continue;
			}
			if (ch === quote) quote = "";
			cur += ch;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			cur += ch;
			continue;
		}
		if (ch === "(") {
			depth++;
			cur += ch;
			continue;
		}
		if (ch === ")") {
			depth--;
			if (depth < 0) return undefined;
			cur += ch;
			continue;
		}
		if (depth === 0 && /\s/.test(ch)) {
			if (cur) {
				parts.push(cur);
				cur = "";
			}
			continue;
		}
		cur += ch;
	}
	if (depth !== 0 || quote) return undefined;
	if (cur) parts.push(cur);
	return parts;
}

/** Splits a CSS value on commas outside parentheses and quotes. */
function splitCssCommaTokens(raw: string): string[] | undefined {
	const parts: string[] = [];
	let cur = "";
	let depth = 0;
	let quote = "";
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (quote) {
			if (ch === "\\" && i + 1 < raw.length) {
				cur += ch + raw[++i];
				continue;
			}
			if (ch === quote) quote = "";
			cur += ch;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			cur += ch;
			continue;
		}
		if (ch === "(") {
			depth++;
			cur += ch;
			continue;
		}
		if (ch === ")") {
			depth--;
			if (depth < 0) return undefined;
			cur += ch;
			continue;
		}
		if (depth === 0 && ch === ",") {
			const trimmed = cur.trim();
			if (!trimmed) return undefined;
			parts.push(trimmed);
			cur = "";
			continue;
		}
		cur += ch;
	}
	if (depth !== 0 || quote) return undefined;
	const tail = cur.trim();
	if (!tail) return undefined;
	parts.push(tail);
	return parts;
}

// ---- Font stack helpers ------------------------------------------------------------------------

function stripMatchingQuotes(raw: string): string {
	const s = raw.trim();
	if (s.length >= 2 && ((s[0] === '"' && s[s.length - 1] === '"') || (s[0] === "'" && s[s.length - 1] === "'"))) {
		return s.slice(1, -1).replace(/\\(["'])/g, "$1").trim();
	}
	return s;
}

function splitFontStack(raw: string): string[] {
	const items: string[] = [];
	let cur = "";
	let quote = "";
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (quote) {
			if (ch === "\\" && i + 1 < raw.length) {
				cur += ch + raw[++i];
				continue;
			}
			if (ch === quote) quote = "";
			cur += ch;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
			cur += ch;
			continue;
		}
		if (ch === ",") {
			const clean = stripMatchingQuotes(cur);
			if (clean) items.push(clean);
			cur = "";
			continue;
		}
		cur += ch;
	}
	const tail = stripMatchingQuotes(cur);
	if (tail) items.push(tail);
	return items;
}

function firstFontFamily(raw: string): string | undefined {
	return splitFontStack(raw)[0];
}

function formatCssFontFamilyEntry(name: string): string {
	const clean = stripMatchingQuotes(name).replace(/[;{}<>]/g, "").trim();
	if (!clean) return "";
	if (GENERIC_FONT_FAMILIES.has(clean.toLowerCase())) return clean.toLowerCase();
	if (/^[A-Za-z_-][A-Za-z0-9_-]*$/.test(clean)) return clean;
	return `"${clean.replace(/"/g, '\\"')}"`;
}

function looksLikeCssFontStack(name: string, value: string): boolean {
	if (/[()]/.test(value)) return false;
	const entries = splitFontStack(value);
	if (!entries.length) return false;
	if (entries.some((e) => GENERIC_FONT_FAMILIES.has(e.toLowerCase()))) return true;
	return FONT_VAR_NAME_RE.test(name);
}

// ---- CSS var reference & resolution helpers (for UI + export) ----------------------------------

function parseCssVarCall(raw: string): { name: string; fallback?: string } | undefined {
	const s = raw.trim();
	if (!s.startsWith("var(") || !s.endsWith(")")) return undefined;
	// Verify the opening `var(` matches the closing `)` at the end of the string.
	let depth = 0;
	for (let i = 3; i < s.length; i++) {
		if (s[i] === "(") depth++;
		else if (s[i] === ")") {
			depth--;
			if (depth === 0 && i < s.length - 1) return undefined;
			if (depth < 0) return undefined;
		}
	}
	if (depth !== 0) return undefined;
	const inner = s.slice(4, -1).trim();
	const m = /^(--[A-Za-z0-9_-]+)(?:\s*,([\s\S]*))?$/.exec(inner);
	if (!m) return undefined;
	const fallback = m[2] !== undefined ? m[2].trim() : undefined;
	return { name: m[1], fallback: fallback || undefined };
}

/**
 * Extracts the referenced CSS custom property name from a standalone `var(--name)` (or
 * `var(--name, fallback)`) expression. Returns `undefined` for non-var or compound values.
 */
export function extractCssVarRef(raw: string): string | undefined {
	return parseCssVarCall(raw)?.name;
}

/**
 * Follows CSS `var(--other)` chains against the active token set, safely stopping on cycles
 * or missing variables. Useful for rendering color swatches and previews on alias tokens.
 */
export function resolveCssTokenValue(
	tokens: ReadonlyArray<Pick<DesignToken, "name" | "value">> | ReadonlyMap<string, string>,
	rawValue: string,
): { value: string; resolvedFrom?: string } {
	const map = new Map<string, string>();
	if (tokens instanceof Map) {
		for (const [k, v] of tokens.entries()) {
			const name = k.trim();
			if (name && !map.has(name)) map.set(name, v.trim());
		}
	} else {
		for (const tok of tokens as ReadonlyArray<Pick<DesignToken, "name" | "value">>) {
			const name = tok.name.trim();
			if (name && !map.has(name)) map.set(name, tok.value.trim());
		}
	}

	const initial = rawValue.trim();
	let cur = initial;
	let resolvedFrom: string | undefined;
	const visited = new Set<string>();

	while (true) {
		const call = parseCssVarCall(cur);
		if (!call) break;
		if (visited.has(call.name)) {
			// Cycle detected — return the original unresolved value without a misleading target.
			return { value: initial };
		}
		visited.add(call.name);
		const next = map.get(call.name);
		if (next !== undefined) {
			resolvedFrom = call.name;
			cur = next;
			continue;
		}
		if (call.fallback !== undefined) {
			cur = call.fallback;
			continue;
		}
		break;
	}

	return resolvedFrom ? { value: cur, resolvedFrom } : { value: cur };
}

// ---- CSS -> DTCG parsing helpers (export) ------------------------------------------------------

function parseCssDimension(raw: string, allowBareZero = false): DtcgDimensionValue | undefined {
	const s = raw.trim();
	if (allowBareZero && s === "0") return { value: 0, unit: "px" };
	const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|rem)$/i.exec(s);
	if (!m) return undefined;
	const n = Number(m[1]);
	if (!Number.isFinite(n)) return undefined;
	return { value: round6(n), unit: m[2].toLowerCase() as "px" | "rem" };
}

function parseCssDuration(raw: string, allowBareZero = false): DtcgDurationValue | undefined {
	const s = raw.trim();
	if (allowBareZero && s === "0") return { value: 0, unit: "s" };
	const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(ms|s)$/i.exec(s);
	if (!m) return undefined;
	const n = Number(m[1]);
	if (!Number.isFinite(n)) return undefined;
	const unit = m[2].toLowerCase();
	const seconds = unit === "ms" ? n / 1000 : n;
	return { value: round6(seconds), unit: "s" };
}

function parseCssCubicBezier(raw: string): DtcgCubicBezierValue | undefined {
	const m = /^cubic-bezier\(\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([^,]+)\s*\)$/i.exec(raw.trim());
	if (!m) return undefined;
	const nums = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
	if (!nums.every((n) => Number.isFinite(n))) return undefined;
	if (nums[0] < 0 || nums[0] > 1 || nums[2] < 0 || nums[2] > 1) return undefined;
	return [round6(nums[0]), round6(nums[1]), round6(nums[2]), round6(nums[3])];
}

function parseCssTimingFunction(raw: string): DtcgCubicBezierValue | undefined {
	const s = raw.trim().toLowerCase();
	const kw = CSS_EASING_KEYWORDS[s];
	if (kw) return [...kw];
	return parseCssCubicBezier(raw);
}

function parseCssBorder(raw: string): DtcgBorderValue | undefined {
	const parts = splitCssSpaceTokens(raw);
	if (!parts || parts.length !== 3) return undefined;
	const width = parseCssDimension(parts[0], true);
	if (!width) return undefined;
	const style = parts[1].toLowerCase();
	if (!STROKE_STYLE_KEYWORDS.has(style)) return undefined;
	const color = parseCssColor(parts[2]);
	if (!color) return undefined;
	return {
		color: toDtcgColorValue(color),
		width,
		style: style as DtcgStrokeStyleKeyword,
	};
}

function parseCssShadowLayer(raw: string): DtcgShadowItemValue | undefined {
	const parts = splitCssSpaceTokens(raw);
	if (!parts || parts.length < 3 || parts.length > 6) return undefined;

	let inset = false;
	let color: ParsedCssColor | undefined;
	const lengths: DtcgDimensionValue[] = [];
	let seenLength = false;
	let endedLengths = false;

	for (const part of parts) {
		if (part.toLowerCase() === "inset") {
			if (inset) return undefined;
			if (seenLength) endedLengths = true;
			inset = true;
			continue;
		}
		const dim = parseCssDimension(part, true);
		if (dim) {
			if (endedLengths) return undefined;
			seenLength = true;
			lengths.push(dim);
			continue;
		}
		const parsedColor = parseCssColor(part);
		if (parsedColor) {
			if (color) return undefined;
			if (seenLength) endedLengths = true;
			color = parsedColor;
			continue;
		}
		return undefined;
	}

	if (!color || lengths.length < 2 || lengths.length > 4) return undefined;
	const offsetX = lengths[0];
	const offsetY = lengths[1];
	const blur = lengths[2] ?? { value: 0, unit: "px" };
	const spread = lengths[3] ?? { value: 0, unit: "px" };
	if (blur.value < 0) return undefined;

	const item: DtcgShadowItemValue = {
		color: toDtcgColorValue(color),
		offsetX,
		offsetY,
		blur,
		spread,
	};
	if (inset) item.inset = true;
	return item;
}

function parseCssShadow(raw: string): DtcgShadowValue | undefined {
	const layersRaw = splitCssCommaTokens(raw);
	if (!layersRaw || !layersRaw.length) return undefined;
	const layers: DtcgShadowItemValue[] = [];
	for (const layerStr of layersRaw) {
		const layer = parseCssShadowLayer(layerStr);
		if (!layer) return undefined;
		layers.push(layer);
	}
	return layers.length === 1 ? layers[0] : layers;
}

function parseCssTransition(raw: string): DtcgTransitionValue | undefined {
	const parts = splitCssSpaceTokens(raw);
	if (!parts || (parts.length !== 2 && parts.length !== 3)) return undefined;
	const duration = parseCssDuration(parts[0]);
	if (!duration) return undefined;

	if (parts.length === 2) {
		const timingFunction = parseCssTimingFunction(parts[1]);
		if (!timingFunction) return undefined;
		return {
			duration,
			delay: { value: 0, unit: "s" },
			timingFunction,
		};
	}

	// 3 parts: `<duration> <timingFunction> <delay>` or `<duration> <delay> <timingFunction>`.
	const tf1 = parseCssTimingFunction(parts[1]);
	const delay2 = parseCssDuration(parts[2], true);
	if (tf1 && delay2) {
		return { duration, delay: delay2, timingFunction: tf1 };
	}
	const delay1 = parseCssDuration(parts[1], true);
	const tf2 = parseCssTimingFunction(parts[2]);
	if (delay1 && tf2) {
		return { duration, delay: delay1, timingFunction: tf2 };
	}
	return undefined;
}

const GRADIENT_DIRECTION_RE =
	/^(?:(?:[+-]?(?:\d+\.?\d*|\.\d+)(?:deg|rad|grad|turn)|0)|to\s+(?:top|bottom|left|right)(?:\s+(?:top|bottom|left|right))?)(?:\s+in\s+[a-z0-9-]+(?:\s+(?:shorter|longer|increasing|decreasing)\s+hue)?)?$|^in\s+[a-z0-9-]+(?:\s+(?:shorter|longer|increasing|decreasing)\s+hue)?$/i;

function parsePercent01(raw: string): number | undefined {
	const s = raw.trim();
	if (s === "0") return 0;
	const m = /^([+-]?(?:\d+\.?\d*|\.\d+))%$/.exec(s);
	if (!m) return undefined;
	const n = Number(m[1]) / 100;
	if (!Number.isFinite(n) || n < 0 || n > 1) return undefined;
	return round6(n);
}

function parseCssGradient(raw: string): DtcgGradientValue | undefined {
	const s = raw.trim();
	if (!/^linear-gradient\(/i.test(s) || !s.endsWith(")")) return undefined;
	// Confirm the opening `linear-gradient(` closes at the very last character.
	const openIdx = s.indexOf("(");
	let depth = 0;
	for (let i = openIdx; i < s.length; i++) {
		if (s[i] === "(") depth++;
		else if (s[i] === ")") {
			depth--;
			if (depth === 0 && i < s.length - 1) return undefined;
			if (depth < 0) return undefined;
		}
	}
	if (depth !== 0) return undefined;

	const inner = s.slice(openIdx + 1, -1).trim();
	const args = splitCssCommaTokens(inner);
	if (!args || args.length < 2) return undefined;

	let startIdx = 0;
	if (GRADIENT_DIRECTION_RE.test(args[0].trim())) {
		startIdx = 1;
	}
	const stopArgs = args.slice(startIdx);
	if (stopArgs.length < 2) return undefined;

	const rawStops: Array<{ color: DtcgColorValue; position?: number }> = [];
	for (const stopStr of stopArgs) {
		const parts = splitCssSpaceTokens(stopStr);
		if (!parts || parts.length < 1 || parts.length > 3) return undefined;
		const parsedColor = parseCssColor(parts[0]);
		if (!parsedColor) return undefined;
		const color = toDtcgColorValue(parsedColor);
		if (parts.length === 1) {
			rawStops.push({ color });
		} else if (parts.length === 2) {
			const pos = parsePercent01(parts[1]);
			if (pos === undefined) return undefined;
			rawStops.push({ color, position: pos });
		} else {
			const pos1 = parsePercent01(parts[1]);
			const pos2 = parsePercent01(parts[2]);
			if (pos1 === undefined || pos2 === undefined) return undefined;
			rawStops.push({ color, position: pos1 }, { color, position: pos2 });
		}
	}

	if (rawStops.length < 2) return undefined;

	// Fill omitted stop positions using the CSS Images linear interpolation algorithm.
	if (rawStops[0].position === undefined) rawStops[0].position = 0;
	if (rawStops[rawStops.length - 1].position === undefined) rawStops[rawStops.length - 1].position = 1;

	let i = 0;
	while (i < rawStops.length) {
		if (rawStops[i].position !== undefined) {
			i++;
			continue;
		}
		const prevIdx = i - 1;
		let nextIdx = i + 1;
		while (nextIdx < rawStops.length && rawStops[nextIdx].position === undefined) nextIdx++;
		const p0 = rawStops[prevIdx].position!;
		const p1 = rawStops[nextIdx].position!;
		const span = nextIdx - prevIdx;
		for (let k = prevIdx + 1; k < nextIdx; k++) {
			rawStops[k].position = round6(p0 + ((p1 - p0) * (k - prevIdx)) / span);
		}
		i = nextIdx + 1;
	}

	return rawStops.map((st) => ({ color: st.color, position: st.position! }));
}

// ---- Export: CSS :root custom properties -> W3C DTCG 2025.10 JSON ------------------------------

const GROUP_FOR_TYPE: Record<DtcgTokenType, string> = {
	color: "color",
	dimension: "dimension",
	fontFamily: "font",
	fontWeight: "fontWeight",
	duration: "duration",
	cubicBezier: "cubicBezier",
	number: "number",
	strokeStyle: "strokeStyle",
	border: "border",
	transition: "transition",
	shadow: "shadow",
	gradient: "gradient",
	typography: "typography",
	string: "token",
};

function sanitizeDtcgKey(raw: string): string {
	let key = raw
		.trim()
		.replace(/^--+/, "")
		.replace(/[{}.$]+/g, "-")
		.replace(/^-+|-+$/g, "");
	if (!key || !DTCG_KEY_RE.test(key)) key = "token";
	return key;
}

function uniqueKeyIn(group: DtcgGroup, desired: string): string {
	if (!(desired in group)) return desired;
	let i = 2;
	while (`${desired}-${i}` in group) i++;
	return `${desired}-${i}`;
}

function inferConcreteToken(
	name: string,
	rawValue: string,
): { type: DtcgTokenType; value: DtcgTokenValue } {
	const val = rawValue.trim();

	// 1. Color (all 14 W3C DTCG 2025.10 color spaces)
	const color = parseCssColor(val);
	if (color) {
		return { type: "color", value: toDtcgColorValue(color) };
	}

	// 2. Dimension (px / rem)
	const dim = parseCssDimension(val);
	if (dim) {
		return { type: "dimension", value: dim };
	}

	// 3. Duration (ms / s -> s)
	const dur = parseCssDuration(val);
	if (dur) {
		return { type: "duration", value: dur };
	}

	// 4. Cubic Bezier
	const bezier = parseCssCubicBezier(val);
	if (bezier) {
		return { type: "cubicBezier", value: bezier };
	}

	// 5. Font weight (name-gated so generic numbers like `--ratio: 1.5` stay `number`)
	if (FONT_WEIGHT_VAR_NAME_RE.test(name)) {
		if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(val)) {
			const n = Number(val);
			if (Number.isFinite(n) && n >= 1 && n <= 1000) {
				return { type: "fontWeight", value: round6(n) };
			}
		}
		const lower = val.toLowerCase();
		if (hasOwn(FONT_WEIGHT_KEYWORDS, lower)) {
			return { type: "fontWeight", value: lower };
		}
	}

	// 6. Gradient (`linear-gradient(...)` with 2+ stops)
	if (/^linear-gradient\(/i.test(val)) {
		const grad = parseCssGradient(val);
		if (grad) return { type: "gradient", value: grad };
	}

	// 7. Border (`<width> <style> <color>`)
	const border = parseCssBorder(val);
	if (border) {
		return { type: "border", value: border };
	}

	// 8. Transition (`<duration> <timingFunction> [<delay>]`)
	const transition = parseCssTransition(val);
	if (transition) {
		return { type: "transition", value: transition };
	}

	// 9. Shadow (single/multi CSS box-shadow)
	const shadow = parseCssShadow(val);
	if (shadow) {
		return { type: "shadow", value: shadow };
	}

	// 10. Number
	if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(val)) {
		const n = Number(val);
		if (Number.isFinite(n)) return { type: "number", value: n };
	}

	// 11. Font family
	if (looksLikeCssFontStack(name, val)) {
		const primary = firstFontFamily(val);
		if (primary) return { type: "fontFamily", value: primary };
	}

	// 12. String fallback
	return { type: "string", value: val };
}

/**
 * Exports active CSS `:root` custom properties into a W3C DTCG 2025.10 document natively
 * compatible with Figma Variables JSON import/export.
 */
export function exportDtcgTokens(
	tokens: ReadonlyArray<Pick<DesignToken, "name" | "value">>,
	options?: { description?: string },
): DtcgDocument {
	const doc: DtcgDocument = {};
	if (options?.description) doc.$description = options.description;

	// Deduplicate by CSS variable name (first declaration wins, matching extractCssTokens).
	const unique: Array<{ name: string; value: string }> = [];
	const byVar = new Map<string, string>();
	for (const tok of tokens) {
		const name = tok.name.trim();
		const value = tok.value.trim();
		if (!/^--[A-Za-z0-9_-]+$/.test(name) || !value || byVar.has(name)) continue;
		byVar.set(name, value);
		unique.push({ name, value });
	}

	const aliasTargetOf = (val: string): string | undefined => {
		const m = /^var\(\s*(--[A-Za-z0-9_-]+)\s*\)$/.exec(val);
		return m?.[1];
	};

	// Pass 1: classify concrete tokens and resolve acyclic `var(--other)` chains to concrete types.
	const concreteType = new Map<string, DtcgTokenType>();
	const concreteVal = new Map<string, DtcgTokenValue>();
	for (const tok of unique) {
		const target = aliasTargetOf(tok.value);
		if (target && byVar.has(target)) continue;
		const inferred = inferConcreteToken(tok.name, tok.value);
		concreteType.set(tok.name, inferred.type);
		concreteVal.set(tok.name, inferred.value);
	}

	const resolveAliasType = (name: string): DtcgTokenType | undefined => {
		const visiting = new Set<string>([name]);
		let cur = aliasTargetOf(byVar.get(name) ?? "");
		while (cur && byVar.has(cur)) {
			if (visiting.has(cur)) return undefined;
			visiting.add(cur);
			const hit = concreteType.get(cur);
			if (hit) return hit;
			cur = aliasTargetOf(byVar.get(cur) ?? "");
		}
		return undefined;
	};

	const ensureGroup = (groupKey: string): DtcgGroup => {
		let group = doc[groupKey] as DtcgGroup | undefined;
		if (!group) {
			group = {};
			doc[groupKey] = group;
		}
		return group;
	};

	// Assign group + DTCG key to every token first so alias paths are known.
	const placement = new Map<string, { groupKey: string; key: string; type: DtcgTokenType; isAlias: boolean }>();
	for (const tok of unique) {
		const aliasTarget = aliasTargetOf(tok.value);
		const resolvedAliasType = aliasTarget && byVar.has(aliasTarget) ? resolveAliasType(tok.name) : undefined;
		const type = resolvedAliasType ?? concreteType.get(tok.name) ?? "string";
		const groupKey = GROUP_FOR_TYPE[type];
		const group = ensureGroup(groupKey);
		const key = uniqueKeyIn(group, sanitizeDtcgKey(tok.name));
		// Reserve key immediately to prevent collisions within the same group.
		group[key] = undefined;
		placement.set(tok.name, { groupKey, key, type, isAlias: Boolean(resolvedAliasType) });
	}

	for (const tok of unique) {
		const slot = placement.get(tok.name)!;
		const group = doc[slot.groupKey] as DtcgGroup;
		let value: DtcgTokenValue;
		if (slot.isAlias) {
			const target = placement.get(aliasTargetOf(tok.value)!)!;
			value = `{${target.groupKey}.${target.key}}`;
		} else {
			value = concreteVal.get(tok.name) ?? tok.value;
		}
		group[slot.key] = {
			$type: slot.type,
			$value: value,
			$extensions: {
				"com.figma.codeSyntax": {
					WEB: `var(${tok.name})`,
				},
			},
		};
	}

	return doc;
}

export function serializeDtcgTokens(
	tokens: ReadonlyArray<Pick<DesignToken, "name" | "value">>,
	options?: { description?: string },
): string {
	return `${JSON.stringify(exportDtcgTokens(tokens, options), null, 2)}\n`;
}

// ---- Import: JSON Pointer (RFC 6901) & Group `$extends` expansion ------------------------------

const ALIAS_RE = /^\{\s*([^{}]+?)\s*\}$/;

const isTokenObject = (v: unknown): v is Record<string, unknown> =>
	isPlainObject(v) && (hasOwn(v, "$value") || typeof v.$ref === "string");

const isGroupObject = (v: unknown): v is Record<string, unknown> =>
	isPlainObject(v) && !isTokenObject(v);

/** Parses an RFC 6901 JSON Pointer fragment (`"#"` or `"#/a/b~1c/0"`). */
function parseJsonPointer(ref: string): string[] | undefined {
	const s = ref.trim();
	if (s === "#") return [];
	if (!s.startsWith("#/")) return undefined;
	return s
		.slice(2)
		.split("/")
		.map((seg) => {
			let decoded = seg;
			if (decoded.includes("%")) {
				try {
					decoded = decodeURIComponent(decoded);
				} catch {
					// Keep raw segment if percent-encoding is malformed.
				}
			}
			// RFC 6901 unescape order: `~1` -> `/`, then `~0` -> `~`.
			return decoded.replace(/~1/g, "/").replace(/~0/g, "~");
		});
}

function resolveJsonPointerInDoc(root: Record<string, unknown>, segments: ReadonlyArray<string>): { found: true; value: unknown } | { found: false } {
	let cur: unknown = root;
	for (const seg of segments) {
		if (Array.isArray(cur)) {
			if (!/^(?:0|[1-9]\d*)$/.test(seg)) return { found: false };
			const idx = Number(seg);
			if (idx >= cur.length) return { found: false };
			cur = cur[idx];
		} else if (isPlainObject(cur)) {
			if (!hasOwn(cur, seg)) return { found: false };
			cur = cur[seg];
		} else {
			return { found: false };
		}
	}
	return { found: true, value: cur };
}

function parseExtendsTarget(raw: unknown): string[] | undefined {
	if (typeof raw !== "string") return undefined;
	const s = raw.trim();
	if (!s) return undefined;
	const aliasMatch = ALIAS_RE.exec(s);
	if (aliasMatch) {
		const parts = aliasMatch[1]
			.trim()
			.split(".")
			.map((p) => p.trim())
			.filter(Boolean);
		return parts.length ? parts : undefined;
	}
	if (s.startsWith("#")) return parseJsonPointer(s);
	return undefined;
}

function isPathPrefix(prefix: ReadonlyArray<string>, full: ReadonlyArray<string>): boolean {
	if (prefix.length > full.length) return false;
	for (let i = 0; i < prefix.length; i++) {
		if (prefix[i] !== full[i]) return false;
	}
	return true;
}

function mergeGroupObjects(
	base: Record<string, unknown>,
	override: Record<string, unknown>,
	isTopLevel = true,
): Record<string, unknown> {
	const result: Record<string, unknown> = deepClone(base);
	if (isTopLevel) delete result.$extends;

	for (const [key, val] of Object.entries(override)) {
		if (isTopLevel && key === "$extends") continue;
		const existing = hasOwn(result, key) ? result[key] : undefined;
		if (!key.startsWith("$") && isGroupObject(existing) && isGroupObject(val)) {
			// Deep-merge nested groups while preserving any nested `$extends` for later expansion.
			result[key] = mergeGroupObjects(existing, val, false);
		} else {
			// Full replacement for same-path token overrides, `$root` overrides, and metadata.
			result[key] = deepClone(val);
		}
	}

	return result;
}

/**
 * Expands W3C DTCG 2025.10 group `$extends` (`"{group.path}"` and `"#/group/path"`) across the
 * document before leaf collection. Records cycles, unresolved references, and non-group targets
 * into `skipped`.
 */
function expandGroupExtends(
	root: Record<string, unknown>,
	skipped: SkippedDtcgToken[],
): Record<string, unknown> {
	const ownCache = new Map<string, Record<string, unknown>>();
	const visitingOwn = new Set<string>();
	const recordedErrors = new Set<string>();

	const recordSkip = (path: ReadonlyArray<string>, reason: string) => {
		const key = `${path.join(".")}\0${reason}`;
		if (recordedErrors.has(key)) return;
		recordedErrors.add(key);
		skipped.push({ path: path.join(".") || "$root", reason });
	};

	const pathKeyOf = (path: ReadonlyArray<string>): string => path.join("\0");
	const MAX_DEPTH = 64;

	const lookupGroup = (
		targetPath: ReadonlyArray<string>,
		fromPath: ReadonlyArray<string>,
		depth: number,
	): { group: Record<string, unknown>; inheritedType?: string } | { error: string } => {
		if (isPathPrefix(targetPath, fromPath) || isPathPrefix(fromPath, targetPath)) {
			return { error: `Circular $extends "${targetPath.join(".")}"` };
		}
		let cur: Record<string, unknown> = root;
		let inheritedType = typeof root.$type === "string" ? root.$type : undefined;
		const walked: string[] = [];

		for (const seg of targetPath) {
			const expanded = expandOwn(cur, walked, depth);
			if (typeof expanded.$type === "string") inheritedType = expanded.$type;
			if (!hasOwn(expanded, seg)) {
				return { error: `Unresolved $extends target "${targetPath.join(".")}"` };
			}
			const next = expanded[seg];
			walked.push(seg);
			if (!isGroupObject(next)) {
				return { error: `Invalid $extends target "${targetPath.join(".")}" (not a group)` };
			}
			cur = next;
		}

		const targetKey = pathKeyOf(targetPath);
		if (visitingOwn.has(targetKey)) {
			return { error: `Circular $extends "${targetPath.join(".")}"` };
		}
		// Expand the target group's full subtree so nested `$extends` inside base groups
		// are resolved before the extending group merges overrides on top.
		const resolved = expandTree(cur, targetPath, depth + 1);
		if (typeof resolved.$type === "string") inheritedType = resolved.$type;
		return { group: resolved, inheritedType };
	};

	const expandOwn = (
		node: Record<string, unknown>,
		path: ReadonlyArray<string>,
		depth: number,
	): Record<string, unknown> => {
		const pk = pathKeyOf(path);
		const cached = ownCache.get(pk);
		if (cached) return cached;

		if (!hasOwn(node, "$extends")) {
			ownCache.set(pk, node);
			return node;
		}

		if (depth > MAX_DEPTH) {
			recordSkip(path, "Maximum $extends nesting depth exceeded");
			const stripped = deepClone(node);
			delete stripped.$extends;
			return stripped;
		}

		if (visitingOwn.has(pk)) {
			recordSkip(path, `Circular $extends "${String(node.$extends)}"`);
			const stripped = deepClone(node);
			delete stripped.$extends;
			return stripped;
		}

		const targetPath = parseExtendsTarget(node.$extends);
		if (!targetPath) {
			recordSkip(path, `Invalid $extends reference "${String(node.$extends)}"`);
			const stripped = deepClone(node);
			delete stripped.$extends;
			ownCache.set(pk, stripped);
			return stripped;
		}

		visitingOwn.add(pk);
		const target = lookupGroup(targetPath, path, depth);
		visitingOwn.delete(pk);

		if ("error" in target) {
			recordSkip(path, target.error);
			const stripped = deepClone(node);
			delete stripped.$extends;
			ownCache.set(pk, stripped);
			return stripped;
		}

		const baseWithType =
			!hasOwn(target.group, "$type") && target.inheritedType
				? { $type: target.inheritedType, ...target.group }
				: target.group;
		const merged = mergeGroupObjects(baseWithType, node, true);
		ownCache.set(pk, merged);
		return merged;
	};

	const expandTree = (
		node: Record<string, unknown>,
		path: ReadonlyArray<string>,
		depth: number,
	): Record<string, unknown> => {
		if (depth > MAX_DEPTH) {
			recordSkip(path, "Maximum $extends nesting depth exceeded");
			const stripped = deepClone(node);
			delete stripped.$extends;
			return stripped;
		}
		const own = expandOwn(node, path, depth);
		const out: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(own)) {
			if (key === "$extends") continue;
			if (!key.startsWith("$") && isGroupObject(val)) {
				out[key] = expandTree(val, [...path, key], depth + 1);
			} else {
				out[key] = deepClone(val);
			}
		}
		return out;
	};

	return expandTree(root, [], 0);
}

// ---- Import: Leaf collection & alias / `$ref` resolution ---------------------------------------

interface RawDtcgLeaf {
	path: string[];
	dotPath: string;
	type?: string;
	value: unknown;
	hasValue: boolean;
	ref?: string;
	description?: string;
	deprecated?: boolean | string;
	extensions?: Record<string, unknown>;
}

function readDeprecated(val: unknown): boolean | string | undefined {
	if (typeof val === "boolean" || typeof val === "string") return val;
	return undefined;
}

function collectDtcgLeaves(
	node: Record<string, unknown>,
	path: string[],
	inheritedType: string | undefined,
	inheritedDeprecated: boolean | string | undefined,
	out: RawDtcgLeaf[],
	byPath: Map<string, RawDtcgLeaf>,
): void {
	const groupType = typeof node.$type === "string" ? node.$type : inheritedType;
	const groupDeprecated =
		readDeprecated(node.$deprecated) !== undefined ? readDeprecated(node.$deprecated) : inheritedDeprecated;

	for (const [key, child] of Object.entries(node)) {
		if (!isPlainObject(child)) continue;

		if (key === "$root" && isTokenObject(child)) {
			const tokenPath = path.length ? path : ["root"];
			const childDep = readDeprecated(child.$deprecated);
			const leaf: RawDtcgLeaf = {
				path: tokenPath,
				dotPath: [...path, "$root"].join("."),
				type: typeof child.$type === "string" ? child.$type : groupType,
				value: child.$value,
				hasValue: hasOwn(child, "$value"),
				ref: typeof child.$ref === "string" ? child.$ref : undefined,
				description: typeof child.$description === "string" ? child.$description : undefined,
				deprecated: childDep !== undefined ? childDep : groupDeprecated,
				extensions: isPlainObject(child.$extensions) ? child.$extensions : undefined,
			};
			out.push(leaf);
			byPath.set(leaf.dotPath, leaf);
			if (path.length) byPath.set(path.join("."), leaf);
			continue;
		}

		if (key.startsWith("$")) continue;
		const nextPath = [...path, key];

		if (isTokenObject(child)) {
			const childDep = readDeprecated(child.$deprecated);
			const leaf: RawDtcgLeaf = {
				path: nextPath,
				dotPath: nextPath.join("."),
				type: typeof child.$type === "string" ? child.$type : groupType,
				value: child.$value,
				hasValue: hasOwn(child, "$value"),
				ref: typeof child.$ref === "string" ? child.$ref : undefined,
				description: typeof child.$description === "string" ? child.$description : undefined,
				deprecated: childDep !== undefined ? childDep : groupDeprecated,
				extensions: isPlainObject(child.$extensions) ? child.$extensions : undefined,
			};
			out.push(leaf);
			byPath.set(leaf.dotPath, leaf);
		} else {
			collectDtcgLeaves(child, nextPath, groupType, groupDeprecated, out, byPath);
		}
	}
}

/**
 * Checks whether a JSON Pointer points directly to a leaf token (e.g. `#/a/b`, `#/a/b/$root`,
 * or `#/a/b/$value`) and returns that leaf if so.
 */
function leafFromJsonPointer(
	segments: ReadonlyArray<string>,
	byPath: Map<string, RawDtcgLeaf>,
): RawDtcgLeaf | undefined {
	if (!segments.length) return undefined;
	const withoutValue = segments[segments.length - 1] === "$value" ? segments.slice(0, -1) : segments;
	if (!withoutValue.length) return undefined;
	const dot = withoutValue.join(".");
	return byPath.get(dot) ?? byPath.get(`${dot}.$root`);
}

function directAliasTargetOf(
	leaf: RawDtcgLeaf,
	byPath: Map<string, RawDtcgLeaf>,
): { kind: "alias"; target?: RawDtcgLeaf; raw: string } | { kind: "ref"; target?: RawDtcgLeaf; raw: string; segments?: string[] } | undefined {
	if (leaf.ref !== undefined) {
		const segments = parseJsonPointer(leaf.ref);
		return {
			kind: "ref",
			raw: leaf.ref,
			segments,
			target: segments ? leafFromJsonPointer(segments, byPath) : undefined,
		};
	}
	if (leaf.hasValue && typeof leaf.value === "string") {
		const m = ALIAS_RE.exec(leaf.value);
		if (m) {
			const targetPath = m[1].trim();
			return {
				kind: "alias",
				raw: `{${targetPath}}`,
				target: byPath.get(targetPath) ?? byPath.get(`${targetPath}.$root`),
			};
		}
	}
	if (leaf.hasValue && isPlainObject(leaf.value) && typeof leaf.value.$ref === "string" && !hasOwn(leaf.value, "$value")) {
		const ref = leaf.value.$ref;
		const segments = parseJsonPointer(ref);
		return {
			kind: "ref",
			raw: ref,
			segments,
			target: segments ? leafFromJsonPointer(segments, byPath) : undefined,
		};
	}
	return undefined;
}

function resolveRefValue(
	ref: string,
	expandedDoc: Record<string, unknown>,
	byPath: Map<string, RawDtcgLeaf>,
	seen: Set<string>,
): { value: unknown; type?: string } | { error: string } {
	const segments = parseJsonPointer(ref);
	if (!segments) {
		return { error: `Unsupported or invalid $ref "${ref}"` };
	}

	const ptrKey = `ptr:${segments.join("\0")}`;
	if (seen.has(ptrKey)) {
		return { error: `Circular $ref "${ref}"` };
	}

	// If the pointer targets a leaf token (either `#/a/b` or `#/a/b/$value`), resolve via the leaf
	// so inherited `$type` and token-level cycles are tracked uniformly.
	const targetLeaf = leafFromJsonPointer(segments, byPath);
	if (targetLeaf) {
		const nextSeen = new Set(seen);
		nextSeen.add(ptrKey);
		return resolveLeafConcrete(targetLeaf, expandedDoc, byPath, nextSeen);
	}

	const found = resolveJsonPointerInDoc(expandedDoc, segments);
	if (!found.found) {
		return { error: `Unresolved $ref "${ref}"` };
	}

	const nextSeen = new Set(seen);
	nextSeen.add(ptrKey);
	const resolved = resolveNestedValue(found.value, expandedDoc, byPath, nextSeen);
	if ("error" in resolved) return resolved;
	return { value: resolved.value };
}

function resolveNestedValue(
	val: unknown,
	expandedDoc: Record<string, unknown>,
	byPath: Map<string, RawDtcgLeaf>,
	seen: Set<string>,
): { value: unknown; type?: string } | { error: string } {
	if (typeof val === "string") {
		const m = ALIAS_RE.exec(val);
		if (!m) return { value: val };
		const targetPath = m[1].trim();
		const target = byPath.get(targetPath) ?? byPath.get(`${targetPath}.$root`);
		if (!target) return { error: `Unresolved alias "{${targetPath}}"` };
		return resolveLeafConcrete(target, expandedDoc, byPath, seen);
	}

	if (Array.isArray(val)) {
		const out: unknown[] = [];
		for (const item of val) {
			const res = resolveNestedValue(item, expandedDoc, byPath, seen);
			if ("error" in res) return res;
			out.push(res.value);
		}
		return { value: out };
	}

	if (isPlainObject(val)) {
		if (typeof val.$ref === "string" && !hasOwn(val, "$value")) {
			return resolveRefValue(val.$ref, expandedDoc, byPath, seen);
		}
		if (hasOwn(val, "$value") && (hasOwn(val, "$type") || Object.keys(val).every((k) => k.startsWith("$")))) {
			// Unwrap token object reached via JSON Pointer inside a composite.
			return resolveNestedValue(val.$value, expandedDoc, byPath, seen);
		}
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(val)) {
			const res = resolveNestedValue(v, expandedDoc, byPath, seen);
			if ("error" in res) return res;
			out[k] = res.value;
		}
		return { value: out };
	}

	return { value: val };
}

function resolveLeafConcrete(
	leaf: RawDtcgLeaf,
	expandedDoc: Record<string, unknown>,
	byPath: Map<string, RawDtcgLeaf>,
	seen: Set<string>,
): { value: unknown; type?: string } | { error: string } {
	const tokKey = `tok:${leaf.dotPath}`;
	if (seen.has(tokKey)) {
		return { error: `Circular reference at "${leaf.dotPath}"` };
	}
	const nextSeen = new Set(seen);
	nextSeen.add(tokKey);

	if (leaf.ref !== undefined) {
		const res = resolveRefValue(leaf.ref, expandedDoc, byPath, nextSeen);
		if ("error" in res) return res;
		return { value: res.value, type: leaf.type ?? res.type };
	}

	if (!leaf.hasValue) {
		return { error: `Token "${leaf.dotPath}" has no $value` };
	}

	const res = resolveNestedValue(leaf.value, expandedDoc, byPath, nextSeen);
	if ("error" in res) return res;
	return { value: res.value, type: leaf.type ?? res.type };
}

// ---- Import: CSS variable naming & DTCG -> CSS value converters --------------------------------

function readCodeSyntaxVar(extensions: Record<string, unknown> | undefined): string | undefined {
	if (!extensions) return undefined;
	const direct = isPlainObject(extensions["com.figma.codeSyntax"])
		? extensions["com.figma.codeSyntax"].WEB
		: undefined;
	const nestedFigma =
		isPlainObject(extensions["com.figma"]) && isPlainObject(extensions["com.figma"].codeSyntax)
			? extensions["com.figma"].codeSyntax.WEB
			: undefined;
	const raw = typeof direct === "string" ? direct : typeof nestedFigma === "string" ? nestedFigma : undefined;
	if (!raw) return undefined;
	const varMatch = /^\s*var\(\s*(--[A-Za-z0-9_-]+)(?:\s*,[^)]+)?\s*\)\s*$/.exec(raw);
	if (varMatch) return varMatch[1];
	const bareMatch = /^\s*(--[A-Za-z0-9_-]+)\s*$/.exec(raw);
	return bareMatch?.[1];
}

function toKebabSegment(raw: string): string {
	return raw
		.trim()
		.replace(/([a-z0-9])([A-Z])/g, "$1-$2")
		.replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
		.toLowerCase()
		.replace(/[^a-z0-9-]+/g, "-")
		.replace(/-+/g, "-")
		.replace(/^-+|-+$/g, "");
}

function toCssVarName(segments: ReadonlyArray<string>): string | undefined {
	const joined = segments.map(toKebabSegment).filter(Boolean).join("-");
	const clean = joined.replace(/-+/g, "-").replace(/^-+|-+$/g, "");
	return clean ? `--${clean}` : undefined;
}

function sanitizeCssValue(raw: string): string | undefined {
	const clean = raw.replace(/[;{}<>]/g, "").trim();
	return clean || undefined;
}

function convertColorValue(rawValue: unknown): { css: string } | { error: string } {
	if (isPlainObject(rawValue)) {
		const parsed = parseDtcgColorObject(rawValue);
		if (!parsed) return { error: "Unsupported color object" };
		return { css: formatCssColor(parsed) };
	}
	if (typeof rawValue === "string") {
		const parsed = parseCssColor(rawValue);
		if (!parsed) return { error: `Invalid color "${rawValue}"` };
		return { css: formatCssColor(parsed) };
	}
	return { error: "Invalid color value" };
}

function convertDimensionValue(rawValue: unknown): { css: string } | { error: string } {
	if (
		isPlainObject(rawValue) &&
		typeof rawValue.value === "number" &&
		Number.isFinite(rawValue.value) &&
		typeof rawValue.unit === "string"
	) {
		const unit = rawValue.unit.trim();
		if (!/^[a-z%]+$/i.test(unit)) return { error: `Invalid dimension unit "${unit}"` };
		return { css: `${round6(rawValue.value)}${unit}` };
	}
	if (typeof rawValue === "string") {
		const clean = sanitizeCssValue(rawValue);
		if (!clean) return { error: "Empty dimension" };
		return { css: clean };
	}
	return { error: "Invalid dimension value" };
}

function convertDurationValue(rawValue: unknown): { css: string; numericValue?: number } | { error: string } {
	if (
		isPlainObject(rawValue) &&
		typeof rawValue.value === "number" &&
		Number.isFinite(rawValue.value) &&
		typeof rawValue.unit === "string"
	) {
		const unit = rawValue.unit.trim().toLowerCase();
		if (unit !== "s" && unit !== "ms") return { error: `Invalid duration unit "${rawValue.unit}"` };
		return { css: `${round6(rawValue.value)}${unit}`, numericValue: rawValue.value };
	}
	if (typeof rawValue === "string") {
		const clean = sanitizeCssValue(rawValue);
		if (!clean) return { error: "Empty duration" };
		const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(ms|s)$/i.exec(clean);
		return { css: clean, numericValue: m ? Number(m[1]) : undefined };
	}
	return { error: "Invalid duration value" };
}

function convertFontFamilyValue(rawValue: unknown, existingValue: string | undefined): { css: string } | { error: string } {
	if (typeof rawValue === "string") {
		const entries = splitFontStack(rawValue);
		if (!entries.length) return { error: "Empty fontFamily" };
		if (entries.length === 1 && existingValue) {
			const existingPrimary = firstFontFamily(existingValue);
			if (existingPrimary && existingPrimary.toLowerCase() === entries[0].toLowerCase()) {
				return { css: existingValue };
			}
		}
		const formatted = entries.map(formatCssFontFamilyEntry).filter(Boolean).join(", ");
		return formatted ? { css: formatted } : { error: "Empty fontFamily" };
	}
	if (Array.isArray(rawValue)) {
		const entries = rawValue
			.filter((x): x is string => typeof x === "string")
			.map(stripMatchingQuotes)
			.filter(Boolean);
		if (!entries.length) return { error: "Empty fontFamily array" };
		if (entries.length === 1 && existingValue) {
			const existingPrimary = firstFontFamily(existingValue);
			if (existingPrimary && existingPrimary.toLowerCase() === entries[0].toLowerCase()) {
				return { css: existingValue };
			}
		}
		const formatted = entries.map(formatCssFontFamilyEntry).filter(Boolean).join(", ");
		return formatted ? { css: formatted } : { error: "Empty fontFamily array" };
	}
	return { error: "Invalid fontFamily value" };
}

function convertFontWeightValue(rawValue: unknown): { css: string } | { error: string } {
	if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
		if (rawValue < 1 || rawValue > 1000) return { error: `fontWeight out of range (1..1000): ${rawValue}` };
		return { css: String(round6(rawValue)) };
	}
	if (typeof rawValue === "string") {
		const s = rawValue.trim().toLowerCase();
		if (!s) return { error: "Empty fontWeight" };
		if (hasOwn(FONT_WEIGHT_KEYWORDS, s)) {
			return { css: String(FONT_WEIGHT_KEYWORDS[s]) };
		}
		if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) {
			const n = Number(s);
			if (Number.isFinite(n) && n >= 1 && n <= 1000) {
				return { css: String(round6(n)) };
			}
			return { error: `fontWeight out of range (1..1000): ${rawValue}` };
		}
		return { error: `Unknown fontWeight keyword "${rawValue}"` };
	}
	return { error: "Invalid fontWeight value" };
}

function convertCubicBezierValue(rawValue: unknown): { css: string } | { error: string } {
	if (Array.isArray(rawValue) && rawValue.length === 4) {
		const nums = rawValue.map((x) => (typeof x === "number" && Number.isFinite(x) ? x : Number.NaN));
		if (!nums.every((n) => Number.isFinite(n))) return { error: "Invalid cubicBezier coordinates" };
		if (nums[0] < 0 || nums[0] > 1 || nums[2] < 0 || nums[2] > 1) {
			return { error: "cubicBezier x1 and x2 must be in [0, 1]" };
		}
		return {
			css: `cubic-bezier(${round6(nums[0])}, ${round6(nums[1])}, ${round6(nums[2])}, ${round6(nums[3])})`,
		};
	}
	if (typeof rawValue === "string") {
		const parsed = parseCssCubicBezier(rawValue);
		if (parsed) {
			return { css: `cubic-bezier(${parsed[0]}, ${parsed[1]}, ${parsed[2]}, ${parsed[3]})` };
		}
	}
	return { error: "Invalid cubicBezier value" };
}

function convertStrokeStyleValue(rawValue: unknown): { css: string } | { error: string } {
	if (typeof rawValue === "string") {
		const s = rawValue.trim().toLowerCase();
		if (STROKE_STYLE_KEYWORDS.has(s)) return { css: s };
		return { error: `Invalid strokeStyle keyword "${rawValue}"` };
	}
	if (isPlainObject(rawValue)) {
		if (!Array.isArray(rawValue.dashArray) || !rawValue.dashArray.length) {
			return { error: "Invalid strokeStyle dashArray" };
		}
		for (const item of rawValue.dashArray) {
			const dim = convertDimensionValue(item);
			if ("error" in dim) return { error: `Invalid strokeStyle dashArray item: ${dim.error}` };
		}
		const cap = typeof rawValue.lineCap === "string" ? rawValue.lineCap.trim().toLowerCase() : "";
		if (!LINE_CAP_KEYWORDS.has(cap)) {
			return { error: `Invalid strokeStyle lineCap "${String(rawValue.lineCap)}"` };
		}
		return { css: "dashed" };
	}
	return { error: "Invalid strokeStyle value" };
}

function convertBorderValue(rawValue: unknown): { css: string } | { error: string } {
	if (!isPlainObject(rawValue)) return { error: "Invalid border value" };
	const width = convertDimensionValue(rawValue.width);
	if ("error" in width) return { error: `Invalid border.width: ${width.error}` };
	const style = convertStrokeStyleValue(rawValue.style);
	if ("error" in style) return { error: `Invalid border.style: ${style.error}` };
	const color = convertColorValue(rawValue.color);
	if ("error" in color) return { error: `Invalid border.color: ${color.error}` };
	return { css: `${width.css} ${style.css} ${color.css}` };
}

function convertShadowItem(rawItem: unknown): { css: string } | { error: string } {
	if (!isPlainObject(rawItem)) return { error: "Invalid shadow item" };
	const color = convertColorValue(rawItem.color);
	if ("error" in color) return { error: `Invalid shadow.color: ${color.error}` };
	const offsetX = convertDimensionValue(rawItem.offsetX);
	if ("error" in offsetX) return { error: `Invalid shadow.offsetX: ${offsetX.error}` };
	const offsetY = convertDimensionValue(rawItem.offsetY);
	if ("error" in offsetY) return { error: `Invalid shadow.offsetY: ${offsetY.error}` };
	const blur = rawItem.blur === undefined ? { css: "0px" } : convertDimensionValue(rawItem.blur);
	if ("error" in blur) return { error: `Invalid shadow.blur: ${blur.error}` };
	const spread = rawItem.spread === undefined ? { css: "0px" } : convertDimensionValue(rawItem.spread);
	if ("error" in spread) return { error: `Invalid shadow.spread: ${spread.error}` };
	if (rawItem.inset !== undefined && typeof rawItem.inset !== "boolean") {
		return { error: "Invalid shadow.inset (expected boolean)" };
	}
	const prefix = rawItem.inset ? "inset " : "";
	return { css: `${prefix}${offsetX.css} ${offsetY.css} ${blur.css} ${spread.css} ${color.css}` };
}

function convertShadowValue(rawValue: unknown): { css: string } | { error: string } {
	if (Array.isArray(rawValue)) {
		if (!rawValue.length) return { error: "Empty shadow array" };
		const layers: string[] = [];
		for (const item of rawValue) {
			const res = convertShadowItem(item);
			if ("error" in res) return res;
			layers.push(res.css);
		}
		return { css: layers.join(", ") };
	}
	return convertShadowItem(rawValue);
}

function convertTransitionValue(rawValue: unknown): { css: string } | { error: string } {
	if (!isPlainObject(rawValue)) return { error: "Invalid transition value" };
	const duration = convertDurationValue(rawValue.duration);
	if ("error" in duration) return { error: `Invalid transition.duration: ${duration.error}` };
	const timingFunction = convertCubicBezierValue(rawValue.timingFunction);
	if ("error" in timingFunction) return { error: `Invalid transition.timingFunction: ${timingFunction.error}` };

	if (rawValue.delay !== undefined) {
		const delay = convertDurationValue(rawValue.delay);
		if ("error" in delay) return { error: `Invalid transition.delay: ${delay.error}` };
		if (delay.numericValue !== 0) {
			return { css: `${duration.css} ${timingFunction.css} ${delay.css}` };
		}
	}
	return { css: `${duration.css} ${timingFunction.css}` };
}

function convertGradientValue(rawValue: unknown): { css: string } | { error: string } {
	if (!Array.isArray(rawValue) || rawValue.length < 2) {
		return { error: "Gradient requires an array of at least 2 stops" };
	}
	const stops: string[] = [];
	for (const stop of rawValue) {
		if (!isPlainObject(stop)) return { error: "Invalid gradient stop" };
		const color = convertColorValue(stop.color);
		if ("error" in color) return { error: `Invalid gradient stop color: ${color.error}` };
		if (typeof stop.position !== "number" || !Number.isFinite(stop.position) || stop.position < 0 || stop.position > 1) {
			return { error: "Invalid gradient stop position (expected number in [0, 1])" };
		}
		stops.push(`${color.css} ${round6(stop.position * 100)}%`);
	}
	return { css: `linear-gradient(90deg, ${stops.join(", ")})` };
}

interface TypographyFanOutEntry {
	suffix: string;
	field: string;
	value: string;
	type: string;
}

function convertTypographyValue(
	rawValue: unknown,
	cssPrefix: string,
	existingMap: ReadonlyMap<string, string>,
): { entries: TypographyFanOutEntry[] } | { error: string } {
	if (!isPlainObject(rawValue)) return { error: "Invalid typography value" };
	const entries: TypographyFanOutEntry[] = [];

	if (rawValue.fontFamily !== undefined) {
		const res = convertFontFamilyValue(rawValue.fontFamily, existingMap.get(`${cssPrefix}-font-family`));
		if ("error" in res) return { error: `Invalid typography.fontFamily: ${res.error}` };
		entries.push({ suffix: "font-family", field: "fontFamily", value: res.css, type: "fontFamily" });
	}
	if (rawValue.fontSize !== undefined) {
		const res = convertDimensionValue(rawValue.fontSize);
		if ("error" in res) return { error: `Invalid typography.fontSize: ${res.error}` };
		entries.push({ suffix: "font-size", field: "fontSize", value: res.css, type: "dimension" });
	}
	if (rawValue.fontWeight !== undefined) {
		const res = convertFontWeightValue(rawValue.fontWeight);
		if ("error" in res) return { error: `Invalid typography.fontWeight: ${res.error}` };
		entries.push({ suffix: "font-weight", field: "fontWeight", value: res.css, type: "fontWeight" });
	}
	if (rawValue.letterSpacing !== undefined) {
		const res = convertDimensionValue(rawValue.letterSpacing);
		if ("error" in res) return { error: `Invalid typography.letterSpacing: ${res.error}` };
		entries.push({ suffix: "letter-spacing", field: "letterSpacing", value: res.css, type: "dimension" });
	}
	if (rawValue.lineHeight !== undefined) {
		if (typeof rawValue.lineHeight === "number" && Number.isFinite(rawValue.lineHeight)) {
			entries.push({ suffix: "line-height", field: "lineHeight", value: String(round6(rawValue.lineHeight)), type: "number" });
		} else if (isPlainObject(rawValue.lineHeight)) {
			const res = convertDimensionValue(rawValue.lineHeight);
			if ("error" in res) return { error: `Invalid typography.lineHeight: ${res.error}` };
			entries.push({ suffix: "line-height", field: "lineHeight", value: res.css, type: "dimension" });
		} else if (typeof rawValue.lineHeight === "string") {
			const clean = sanitizeCssValue(rawValue.lineHeight);
			if (!clean) return { error: "Empty typography.lineHeight" };
			entries.push({ suffix: "line-height", field: "lineHeight", value: clean, type: "number" });
		} else {
			return { error: "Invalid typography.lineHeight" };
		}
	}

	if (!entries.length) return { error: "Empty typography object" };
	return { entries };
}

function convertDtcgValueToCss(
	rawValue: unknown,
	declaredType: string | undefined,
	existingValue: string | undefined,
): { css: string; type: string } | { error: string } {
	const type = declaredType?.trim();

	// 1. Color (DTCG 2025.10 14-space object or DTCG 2022 string)
	if (type === "color" || (!type && isPlainObject(rawValue) && "colorSpace" in rawValue)) {
		const res = convertColorValue(rawValue);
		return "error" in res ? res : { css: res.css, type: "color" };
	}

	// 2. Dimension
	if (type === "dimension") {
		const res = convertDimensionValue(rawValue);
		return "error" in res ? res : { css: res.css, type: "dimension" };
	}

	// 3. Duration
	if (type === "duration") {
		const res = convertDurationValue(rawValue);
		return "error" in res ? res : { css: res.css, type: "duration" };
	}

	// 4. Font family
	if (type === "fontFamily") {
		const res = convertFontFamilyValue(rawValue, existingValue);
		return "error" in res ? res : { css: res.css, type: "fontFamily" };
	}

	// 5. Font weight
	if (type === "fontWeight") {
		const res = convertFontWeightValue(rawValue);
		return "error" in res ? res : { css: res.css, type: "fontWeight" };
	}

	// 6. Cubic Bezier
	if (type === "cubicBezier") {
		const res = convertCubicBezierValue(rawValue);
		return "error" in res ? res : { css: res.css, type: "cubicBezier" };
	}

	// 7. Number
	if (type === "number") {
		if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
			return { css: String(rawValue), type: "number" };
		}
		if (typeof rawValue === "string") {
			const clean = sanitizeCssValue(rawValue);
			if (!clean) return { error: "Empty number" };
			return { css: clean, type: "number" };
		}
		return { error: "Invalid number value" };
	}

	// 8. Stroke style
	if (type === "strokeStyle") {
		const res = convertStrokeStyleValue(rawValue);
		return "error" in res ? res : { css: res.css, type: "strokeStyle" };
	}

	// 9. Border
	if (type === "border") {
		const res = convertBorderValue(rawValue);
		return "error" in res ? res : { css: res.css, type: "border" };
	}

	// 10. Shadow
	if (type === "shadow") {
		const res = convertShadowValue(rawValue);
		return "error" in res ? res : { css: res.css, type: "shadow" };
	}

	// 11. Transition
	if (type === "transition") {
		const res = convertTransitionValue(rawValue);
		return "error" in res ? res : { css: res.css, type: "transition" };
	}

	// 12. Gradient
	if (type === "gradient") {
		const res = convertGradientValue(rawValue);
		return "error" in res ? res : { css: res.css, type: "gradient" };
	}

	// 13. String
	if (type === "string") {
		if (typeof rawValue === "string") {
			const clean = sanitizeCssValue(rawValue);
			if (!clean) return { error: "Empty string" };
			return { css: clean, type: "string" };
		}
		if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
			return { css: String(rawValue), type: "string" };
		}
		return { error: "Invalid string value" };
	}

	// 14. Untyped fallback (DTCG 2022 draft tokens without explicit `$type`)
	if (!type) {
		if (
			isPlainObject(rawValue) &&
			typeof rawValue.value === "number" &&
			Number.isFinite(rawValue.value) &&
			typeof rawValue.unit === "string"
		) {
			const unit = rawValue.unit.trim();
			if (/^(?:ms|s)$/i.test(unit)) return { css: `${round6(rawValue.value)}${unit.toLowerCase()}`, type: "duration" };
			if (/^[a-z%]+$/i.test(unit)) return { css: `${round6(rawValue.value)}${unit}`, type: "dimension" };
		}
		if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
			return { css: String(rawValue), type: "number" };
		}
		if (typeof rawValue === "string") {
			const color = parseCssColor(rawValue);
			if (color) return { css: formatCssColor(color), type: "color" };
			const clean = sanitizeCssValue(rawValue);
			if (clean) return { css: clean, type: "string" };
			return { error: "Empty value" };
		}
		if (Array.isArray(rawValue) && rawValue.every((x) => typeof x === "string")) {
			return convertDtcgValueToCss(rawValue, "fontFamily", existingValue);
		}
	}

	return { error: `Unsupported token type "${type ?? typeof rawValue}"` };
}

function attachTokenMeta(
	base: ResolvedCssToken,
	leaf: RawDtcgLeaf,
	aliasOf?: string,
): ResolvedCssToken {
	if (aliasOf) base.aliasOf = aliasOf;
	if (leaf.description) base.description = leaf.description;
	if (leaf.deprecated !== undefined && leaf.deprecated !== false) base.deprecated = leaf.deprecated;
	return base;
}

/**
 * Parses a W3C DTCG 2025.10 / 2022 draft JSON document (or JSON string) and resolves each token
 * to one or more target CSS `:root` custom properties, supporting `$extends`, RFC 6901 `$ref`,
 * alias preservation (`var(--target)`), and all 13 W3C DTCG 2025.10 token types.
 */
export function importDtcgTokens(
	input: string | Record<string, unknown>,
	existingTokens: ReadonlyArray<Pick<DesignToken, "name" | "value">> = [],
): ImportDtcgResult {
	let parsed: unknown;
	if (typeof input === "string") {
		try {
			parsed = JSON.parse(input);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			return { ok: false, error: `Invalid JSON: ${msg}` };
		}
	} else {
		parsed = input;
	}

	if (!isPlainObject(parsed)) {
		return { ok: false, error: "Expected a JSON object at the root of the tokens file." };
	}

	const skipped: SkippedDtcgToken[] = [];
	const expandedDoc = expandGroupExtends(parsed, skipped);

	const leaves: RawDtcgLeaf[] = [];
	const byPath = new Map<string, RawDtcgLeaf>();
	collectDtcgLeaves(expandedDoc, [], undefined, undefined, leaves, byPath);

	if (!leaves.length) {
		return {
			ok: false,
			error: "No W3C DTCG tokens ($value) found in this file.",
			...(skipped.length ? { skipped } : {}),
		};
	}

	const existingMap = new Map<string, string>();
	for (const tok of existingTokens) {
		const name = tok.name.trim();
		if (name && !existingMap.has(name)) existingMap.set(name, tok.value.trim());
	}

	// Count leaf kebab names so Priority (2b) only maps `--<leaf>` when the leaf is unique.
	const leafCounts = new Map<string, number>();
	const claimedByCodeSyntax = new Set<string>();
	for (const leaf of leaves) {
		const codeVar = readCodeSyntaxVar(leaf.extensions);
		if (codeVar) claimedByCodeSyntax.add(codeVar);
		const leafVar = toCssVarName([leaf.path[leaf.path.length - 1]]);
		if (leafVar) leafCounts.set(leafVar, (leafCounts.get(leafVar) ?? 0) + 1);
	}

	// Precompute every leaf's target CSS custom property name so preserved aliases can emit
	// `var(--target-css-name)` regardless of declaration order.
	const cssNameByDotPath = new Map<string, string>();
	for (const leaf of leaves) {
		// Target CSS variable name priority:
		// (1) $extensions["com.figma.codeSyntax"]?.WEB or $extensions["com.figma"]?.codeSyntax?.WEB
		// (2) existing exact --<path-kebab> or unique existing --<leaf>
		// (3) new --<path-kebab>
		const fromCodeSyntax = readCodeSyntaxVar(leaf.extensions);
		const pathVar = toCssVarName(leaf.path);
		const leafVar = toCssVarName([leaf.path[leaf.path.length - 1]]);
		let cssName: string | undefined;
		if (fromCodeSyntax) {
			cssName = fromCodeSyntax;
		} else if (pathVar && existingMap.has(pathVar)) {
			cssName = pathVar;
		} else if (
			leafVar &&
			existingMap.has(leafVar) &&
			(leafCounts.get(leafVar) ?? 0) === 1 &&
			!claimedByCodeSyntax.has(leafVar)
		) {
			cssName = leafVar;
		} else {
			cssName = pathVar;
		}
		if (cssName) cssNameByDotPath.set(leaf.dotPath, cssName);
	}

	// Pass 1: resolve & validate every leaf so alias preservation only emits `var(--target)`
	// when the target itself actually produced a single valid CSS custom property.
	type EvaluatedLeaf =
		| { kind: "single"; leaf: RawDtcgLeaf; cssName: string; css: string; type: string; directTarget?: RawDtcgLeaf }
		| { kind: "typography"; leaf: RawDtcgLeaf; cssName: string; entries: TypographyFanOutEntry[]; directTarget?: RawDtcgLeaf };

	const evaluated: EvaluatedLeaf[] = [];
	const singleVarTargetCssName = new Map<string, string>();

	for (const leaf of leaves) {
		const cssName = cssNameByDotPath.get(leaf.dotPath);
		if (!cssName) {
			skipped.push({ path: leaf.dotPath, reason: "Could not derive a valid CSS custom property name" });
			continue;
		}

		const resolved = resolveLeafConcrete(leaf, expandedDoc, byPath, new Set());
		if ("error" in resolved) {
			skipped.push({ path: leaf.dotPath, reason: resolved.error });
			continue;
		}

		const resolvedType = resolved.type?.trim();
		const directTarget = directAliasTargetOf(leaf, byPath)?.target;

		if (resolvedType === "typography") {
			const fanOut = convertTypographyValue(resolved.value, cssName, existingMap);
			if ("error" in fanOut) {
				skipped.push({ path: leaf.dotPath, reason: fanOut.error });
				continue;
			}
			evaluated.push({ kind: "typography", leaf, cssName, entries: fanOut.entries, directTarget });
			continue;
		}

		const converted = convertDtcgValueToCss(resolved.value, resolvedType, existingMap.get(cssName));
		if ("error" in converted) {
			skipped.push({ path: leaf.dotPath, reason: converted.error });
			continue;
		}

		singleVarTargetCssName.set(leaf.dotPath, cssName);
		evaluated.push({
			kind: "single",
			leaf,
			cssName,
			css: converted.css,
			type: converted.type,
			directTarget,
		});
	}

	// Pass 2: emit tokens, preserving token-to-token aliases as `var(--target-css-name)`
	// whenever the target resolved to a valid single CSS custom property.
	const tokens: ResolvedCssToken[] = [];
	for (const item of evaluated) {
		if (item.kind === "typography") {
			for (const entry of item.entries) {
				tokens.push(
					attachTokenMeta(
						{
							name: `${item.cssName}-${entry.suffix}`,
							value: entry.value,
							path: `${item.leaf.dotPath}.${entry.field}`,
							type: entry.type,
						},
						item.leaf,
						item.directTarget?.dotPath,
					),
				);
			}
			continue;
		}

		const targetCssName = item.directTarget ? singleVarTargetCssName.get(item.directTarget.dotPath) : undefined;
		if (item.directTarget && targetCssName && targetCssName !== item.cssName) {
			tokens.push(
				attachTokenMeta(
					{
						name: item.cssName,
						value: `var(${targetCssName})`,
						path: item.leaf.dotPath,
						type: item.type,
					},
					item.leaf,
					item.directTarget.dotPath,
				),
			);
			continue;
		}

		tokens.push(
			attachTokenMeta(
				{
					name: item.cssName,
					value: item.css,
					path: item.leaf.dotPath,
					type: item.type,
				},
				item.leaf,
			),
		);
	}

	if (!tokens.length) {
		const detail = skipped.length ? ` (${skipped[0].path}: ${skipped[0].reason})` : "";
		return { ok: false, error: `No supported W3C DTCG tokens found in this file${detail}.`, skipped };
	}

	return { ok: true, tokens, skipped };
}
