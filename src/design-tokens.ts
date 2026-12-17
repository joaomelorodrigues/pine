// Bidirectional W3C Design Tokens Format Module (DTCG 2025.10 + 2022 draft) <-> CSS `:root`
// custom properties conversion, natively compatible with Figma Variables JSON import/export.
// Pure TypeScript with zero dependencies and no Node imports so both daemon/tests and the
// browser renderer can import it directly.

import type { DesignToken } from "./design.ts";

export interface DtcgColorValue {
	colorSpace: "srgb";
	components: [number, number, number];
	alpha: number;
	/** Strict 6-digit lowercase hex (`#rrggbb`) required by Figma Variables JSON. */
	hex: string;
}

export interface DtcgDimensionValue {
	value: number;
	unit: "px" | "rem";
}

export interface DtcgDurationValue {
	value: number;
	unit: "s";
}

export type DtcgTokenType = "color" | "dimension" | "duration" | "fontFamily" | "number" | "string";

export interface DtcgCodeSyntaxExtension {
	"com.figma.codeSyntax": {
		WEB: string;
	};
}

export interface DtcgToken {
	$type: DtcgTokenType;
	$value: DtcgColorValue | DtcgDimensionValue | DtcgDurationValue | number | string;
	$description?: string;
	$extensions?: DtcgCodeSyntaxExtension;
}

export interface DtcgGroup {
	$description?: string;
	[key: string]: DtcgToken | DtcgGroup | string | undefined;
}

export interface DtcgDocument {
	$description?: string;
	[group: string]: DtcgGroup | DtcgToken | string | undefined;
}

export interface ParsedCssColor {
	/** Normalized sRGB channels in `0..1`. */
	r: number;
	g: number;
	b: number;
	/** Alpha channel in `0..1`. */
	a: number;
	/** Strict 6-digit lowercase `#rrggbb`. */
	hex: string;
}

export interface ResolvedCssToken {
	name: string;
	value: string;
	path: string;
	type: string;
}

export interface SkippedDtcgToken {
	path: string;
	reason: string;
}

export type ImportDtcgResult =
	| { ok: true; tokens: ResolvedCssToken[]; skipped: SkippedDtcgToken[] }
	| { ok: false; error: string; skipped?: SkippedDtcgToken[] };

export const DTCG_KEY_RE = /^[^${}.][^{}.]*$/;

const NAMED_COLORS: Record<string, [number, number, number, number]> = {
	transparent: [0, 0, 0, 0],
	black: [0, 0, 0, 1],
	white: [255, 255, 255, 1],
	red: [255, 0, 0, 1],
	green: [0, 128, 0, 1],
	blue: [0, 0, 255, 1],
	yellow: [255, 255, 0, 1],
	cyan: [0, 255, 255, 1],
	aqua: [0, 255, 255, 1],
	magenta: [255, 0, 255, 1],
	fuchsia: [255, 0, 255, 1],
	gray: [128, 128, 128, 1],
	grey: [128, 128, 128, 1],
	silver: [192, 192, 192, 1],
	maroon: [128, 0, 0, 1],
	olive: [128, 128, 0, 1],
	lime: [0, 255, 0, 1],
	teal: [0, 128, 128, 1],
	navy: [0, 0, 128, 1],
	purple: [128, 0, 128, 1],
	orange: [255, 165, 0, 1],
	rebeccapurple: [102, 51, 153, 1],
};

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

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));
const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
const toHex2 = (n255: number): string => Math.min(255, Math.max(0, Math.round(n255))).toString(16).padStart(2, "0");

function makeParsedColor(r01: number, g01: number, b01: number, a01: number): ParsedCssColor {
	const r = clamp01(r01);
	const g = clamp01(g01);
	const b = clamp01(b01);
	const a = clamp01(a01);
	const hex = `#${toHex2(r * 255)}${toHex2(g * 255)}${toHex2(b * 255)}`;
	return { r: round6(r), g: round6(g), b: round6(b), a: round6(a), hex };
}

function parseAlphaToken(raw: string): number | undefined {
	const s = raw.trim();
	if (!s) return undefined;
	if (s.endsWith("%")) {
		const n = Number(s.slice(0, -1));
		return Number.isFinite(n) ? clamp01(n / 100) : undefined;
	}
	const n = Number(s);
	return Number.isFinite(n) ? clamp01(n) : undefined;
}

function parseRgbChannel(raw: string): number | undefined {
	const s = raw.trim();
	if (!s) return undefined;
	if (s.endsWith("%")) {
		const n = Number(s.slice(0, -1));
		return Number.isFinite(n) ? clamp01(n / 100) : undefined;
	}
	const n = Number(s);
	return Number.isFinite(n) ? clamp01(n / 255) : undefined;
}

function parseHueDeg(raw: string): number | undefined {
	const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/i.exec(raw.trim());
	if (!m) return undefined;
	const n = Number(m[1]);
	if (!Number.isFinite(n)) return undefined;
	const unit = (m[2] ?? "deg").toLowerCase();
	if (unit === "rad") return (n * 180) / Math.PI;
	if (unit === "grad") return n * 0.9;
	if (unit === "turn") return n * 360;
	return n;
}

function hslToSrgb(hDeg: number, sPct: number, lPct: number): [number, number, number] {
	const h = ((hDeg % 360) + 360) % 360;
	const s = clamp01(sPct / 100);
	const l = clamp01(lPct / 100);
	const c = (1 - Math.abs(2 * l - 1)) * s;
	const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
	const m = l - c / 2;
	let r = 0;
	let g = 0;
	let b = 0;
	if (h < 60) [r, g, b] = [c, x, 0];
	else if (h < 120) [r, g, b] = [x, c, 0];
	else if (h < 180) [r, g, b] = [0, c, x];
	else if (h < 240) [r, g, b] = [0, x, c];
	else if (h < 300) [r, g, b] = [x, 0, c];
	else [r, g, b] = [c, 0, x];
	return [clamp01(r + m), clamp01(g + m), clamp01(b + m)];
}

function parseFuncArgs(inner: string): { channels: string[]; alpha?: string } | undefined {
	const trimmed = inner.trim();
	if (!trimmed) return undefined;
	if (trimmed.includes(",")) {
		if (trimmed.includes("/")) return undefined;
		const parts = trimmed.split(",").map((p) => p.trim());
		if (parts.length !== 3 && parts.length !== 4) return undefined;
		return { channels: parts.slice(0, 3), alpha: parts[3] };
	}
	const slashParts = trimmed.split("/");
	if (slashParts.length > 2) return undefined;
	const channels = slashParts[0].trim().split(/\s+/).filter(Boolean);
	if (channels.length !== 3) return undefined;
	return { channels, alpha: slashParts[1]?.trim() };
}

/** Parses CSS hex (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`), `rgb()`/`rgba()`, `hsl()`/`hsla()`, and basic named colors. */
export function parseCssColor(raw: string | undefined): ParsedCssColor | undefined {
	if (!raw) return undefined;
	const s = raw.trim();
	if (!s) return undefined;

	if (s.startsWith("#")) {
		const hex = s.slice(1);
		if (/^[0-9a-f]{3}$/i.test(hex)) {
			const r = Number.parseInt(hex[0] + hex[0], 16) / 255;
			const g = Number.parseInt(hex[1] + hex[1], 16) / 255;
			const b = Number.parseInt(hex[2] + hex[2], 16) / 255;
			return makeParsedColor(r, g, b, 1);
		}
		if (/^[0-9a-f]{4}$/i.test(hex)) {
			const r = Number.parseInt(hex[0] + hex[0], 16) / 255;
			const g = Number.parseInt(hex[1] + hex[1], 16) / 255;
			const b = Number.parseInt(hex[2] + hex[2], 16) / 255;
			const a = Number.parseInt(hex[3] + hex[3], 16) / 255;
			return makeParsedColor(r, g, b, a);
		}
		if (/^[0-9a-f]{6}$/i.test(hex)) {
			const r = Number.parseInt(hex.slice(0, 2), 16) / 255;
			const g = Number.parseInt(hex.slice(2, 4), 16) / 255;
			const b = Number.parseInt(hex.slice(4, 6), 16) / 255;
			return makeParsedColor(r, g, b, 1);
		}
		if (/^[0-9a-f]{8}$/i.test(hex)) {
			const r = Number.parseInt(hex.slice(0, 2), 16) / 255;
			const g = Number.parseInt(hex.slice(2, 4), 16) / 255;
			const b = Number.parseInt(hex.slice(4, 6), 16) / 255;
			const a = Number.parseInt(hex.slice(6, 8), 16) / 255;
			return makeParsedColor(r, g, b, a);
		}
		return undefined;
	}

	const fnMatch = /^(rgba?|hsla?)\(([^()]+)\)$/i.exec(s);
	if (fnMatch) {
		const fn = fnMatch[1].toLowerCase();
		const args = parseFuncArgs(fnMatch[2]);
		if (!args) return undefined;
		const a = args.alpha !== undefined ? parseAlphaToken(args.alpha) : 1;
		if (a === undefined) return undefined;

		if (fn === "rgb" || fn === "rgba") {
			const r = parseRgbChannel(args.channels[0]);
			const g = parseRgbChannel(args.channels[1]);
			const b = parseRgbChannel(args.channels[2]);
			if (r === undefined || g === undefined || b === undefined) return undefined;
			return makeParsedColor(r, g, b, a);
		}

		const h = parseHueDeg(args.channels[0]);
		const sm = /^([+-]?(?:\d+\.?\d*|\.\d+))%$/.exec(args.channels[1]);
		const lm = /^([+-]?(?:\d+\.?\d*|\.\d+))%$/.exec(args.channels[2]);
		if (h === undefined || !sm || !lm) return undefined;
		const [r, g, b] = hslToSrgb(h, Number(sm[1]), Number(lm[1]));
		return makeParsedColor(r, g, b, a);
	}

	const named = NAMED_COLORS[s.toLowerCase()];
	if (named) return makeParsedColor(named[0] / 255, named[1] / 255, named[2] / 255, named[3]);
	return undefined;
}

export const isCssColor = (raw: string | undefined): boolean => Boolean(parseCssColor(raw));

/** Formats a parsed color as `#rrggbb` when opaque (`alpha === 1`) or `rgba(r, g, b, a)` when translucent. */
export function formatCssColor(color: ParsedCssColor): string {
	const a = round6(clamp01(color.a));
	if (a >= 1) return color.hex;
	const r255 = Math.round(clamp01(color.r) * 255);
	const g255 = Math.round(clamp01(color.g) * 255);
	const b255 = Math.round(clamp01(color.b) * 255);
	return `rgba(${r255}, ${g255}, ${b255}, ${a})`;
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

// ---- Export: CSS :root custom properties -> W3C DTCG 2025.10 JSON ------------------------------

const GROUP_FOR_TYPE: Record<DtcgTokenType, string> = {
	color: "color",
	dimension: "dimension",
	duration: "duration",
	fontFamily: "font",
	number: "number",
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
): { type: DtcgTokenType; value: DtcgToken["$value"] } {
	const val = rawValue.trim();

	const color = parseCssColor(val);
	if (color) {
		return {
			type: "color",
			value: {
				colorSpace: "srgb",
				components: [color.r, color.g, color.b],
				alpha: color.a,
				hex: color.hex,
			},
		};
	}

	const dimMatch = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|rem)$/i.exec(val);
	if (dimMatch) {
		const n = Number(dimMatch[1]);
		if (Number.isFinite(n)) {
			return {
				type: "dimension",
				value: { value: round6(n), unit: dimMatch[2].toLowerCase() as "px" | "rem" },
			};
		}
	}

	const durMatch = /^([+-]?(?:\d+\.?\d*|\.\d+))(ms|s)$/i.exec(val);
	if (durMatch) {
		const n = Number(durMatch[1]);
		if (Number.isFinite(n)) {
			const unit = durMatch[2].toLowerCase();
			const seconds = unit === "ms" ? n / 1000 : n;
			return {
				type: "duration",
				value: { value: round6(seconds), unit: "s" },
			};
		}
	}

	if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(val)) {
		const n = Number(val);
		if (Number.isFinite(n)) return { type: "number", value: n };
	}

	if (looksLikeCssFontStack(name, val)) {
		const primary = firstFontFamily(val);
		if (primary) return { type: "fontFamily", value: primary };
	}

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
	const concreteVal = new Map<string, DtcgToken["$value"]>();
	for (const tok of unique) {
		if (aliasTargetOf(tok.value) && byVar.has(aliasTargetOf(tok.value)!)) continue;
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
		let value: DtcgToken["$value"];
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

// ---- Import: W3C DTCG 2025.10 / 2022 draft JSON -> CSS :root custom properties -----------------

interface RawDtcgLeaf {
	path: string[];
	dotPath: string;
	type?: string;
	value: unknown;
	extensions?: Record<string, unknown>;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
	typeof v === "object" && v !== null && !Array.isArray(v);

function collectDtcgLeaves(
	node: Record<string, unknown>,
	path: string[],
	inheritedType: string | undefined,
	out: RawDtcgLeaf[],
	byPath: Map<string, RawDtcgLeaf>,
): void {
	const groupType = typeof node.$type === "string" ? node.$type : inheritedType;
	for (const [key, child] of Object.entries(node)) {
		if (!isPlainObject(child)) continue;
		if (key === "$root" && Object.prototype.hasOwnProperty.call(child, "$value")) {
			const tokenPath = path.length ? path : ["root"];
			const leaf: RawDtcgLeaf = {
				path: tokenPath,
				dotPath: [...path, "$root"].join("."),
				type: typeof child.$type === "string" ? child.$type : groupType,
				value: child.$value,
				extensions: isPlainObject(child.$extensions) ? child.$extensions : undefined,
			};
			out.push(leaf);
			byPath.set(leaf.dotPath, leaf);
			if (path.length) byPath.set(path.join("."), leaf);
			continue;
		}
		if (key.startsWith("$")) continue;
		const nextPath = [...path, key];
		if (Object.prototype.hasOwnProperty.call(child, "$value")) {
			const leaf: RawDtcgLeaf = {
				path: nextPath,
				dotPath: nextPath.join("."),
				type: typeof child.$type === "string" ? child.$type : groupType,
				value: child.$value,
				extensions: isPlainObject(child.$extensions) ? child.$extensions : undefined,
			};
			out.push(leaf);
			byPath.set(leaf.dotPath, leaf);
		} else {
			collectDtcgLeaves(child, nextPath, groupType, out, byPath);
		}
	}
}

const ALIAS_RE = /^\{\s*([^{}]+?)\s*\}$/;

function resolveLeafAlias(
	leaf: RawDtcgLeaf,
	byPath: Map<string, RawDtcgLeaf>,
): { value: unknown; type?: string } | { error: string } {
	let cur: RawDtcgLeaf = leaf;
	let type = leaf.type;
	const seen = new Set<string>([leaf.dotPath]);

	while (typeof cur.value === "string") {
		const m = ALIAS_RE.exec(cur.value);
		if (!m) break;
		const targetPath = m[1].trim();
		const target = byPath.get(targetPath) ?? byPath.get(`${targetPath}.$root`);
		if (!target) return { error: `Unresolved alias "{${targetPath}}"` };
		if (seen.has(target.dotPath)) return { error: `Circular alias "{${targetPath}}"` };
		seen.add(target.dotPath);
		cur = target;
		if (!type && cur.type) type = cur.type;
	}
	return { value: cur.value, type };
}

function readCodeSyntaxVar(extensions: Record<string, unknown> | undefined): string | undefined {
	if (!extensions) return undefined;
	const direct = isPlainObject(extensions["com.figma.codeSyntax"])
		? extensions["com.figma.codeSyntax"].WEB
		: undefined;
	const nestedFigma = isPlainObject(extensions["com.figma"]) && isPlainObject(extensions["com.figma"].codeSyntax)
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

function parseDtcgColorObject(obj: Record<string, unknown>): ParsedCssColor | undefined {
	const space = typeof obj.colorSpace === "string" ? obj.colorSpace.toLowerCase() : undefined;
	const rawAlpha = obj.alpha === undefined ? 1 : typeof obj.alpha === "number" && Number.isFinite(obj.alpha) ? clamp01(obj.alpha) : undefined;
	if (rawAlpha === undefined) return undefined;

	if (Array.isArray(obj.components) && obj.components.length >= 3) {
		const comps = obj.components.slice(0, 3).map((c) => {
			if (c === "none") return 0;
			return typeof c === "number" && Number.isFinite(c) ? c : Number.NaN;
		});
		if (comps.every((c) => Number.isFinite(c))) {
			if (space === "srgb") return makeParsedColor(comps[0], comps[1], comps[2], rawAlpha);
			if (space === "hsl") {
				const [r, g, b] = hslToSrgb(comps[0], comps[1], comps[2]);
				return makeParsedColor(r, g, b, rawAlpha);
			}
		}
	}

	if (typeof obj.hex === "string") {
		const fallback = parseCssColor(obj.hex);
		if (fallback) return makeParsedColor(fallback.r, fallback.g, fallback.b, rawAlpha < 1 ? rawAlpha : fallback.a);
	}
	return undefined;
}

function sanitizeCssValue(raw: string): string | undefined {
	const clean = raw.replace(/[;{}<>]/g, "").trim();
	return clean || undefined;
}

function convertDtcgValueToCss(
	rawValue: unknown,
	declaredType: string | undefined,
	existingValue: string | undefined,
): { css: string; type: string } | { error: string } {
	const type = declaredType?.trim();

	// 1. Color (DTCG 2025.10 structured object or DTCG 2022 string)
	if (type === "color" || (!type && isPlainObject(rawValue) && "colorSpace" in rawValue)) {
		if (isPlainObject(rawValue)) {
			const parsed = parseDtcgColorObject(rawValue);
			if (!parsed) return { error: "Unsupported color object" };
			return { css: formatCssColor(parsed), type: "color" };
		}
		if (typeof rawValue === "string") {
			const parsed = parseCssColor(rawValue);
			if (!parsed) return { error: `Invalid color "${rawValue}"` };
			return { css: formatCssColor(parsed), type: "color" };
		}
		return { error: "Invalid color value" };
	}

	// 2. Dimension (DTCG 2025.10 `{ value, unit }` or DTCG 2022 string)
	if (type === "dimension") {
		if (isPlainObject(rawValue) && typeof rawValue.value === "number" && Number.isFinite(rawValue.value) && typeof rawValue.unit === "string") {
			const unit = rawValue.unit.trim();
			if (!/^[a-z%]+$/i.test(unit)) return { error: `Invalid dimension unit "${unit}"` };
			return { css: `${round6(rawValue.value)}${unit}`, type: "dimension" };
		}
		if (typeof rawValue === "string") {
			const clean = sanitizeCssValue(rawValue);
			if (!clean) return { error: "Empty dimension" };
			return { css: clean, type: "dimension" };
		}
		return { error: "Invalid dimension value" };
	}

	// 3. Duration (DTCG 2025.10 `{ value, unit }` or DTCG 2022 string)
	if (type === "duration") {
		if (isPlainObject(rawValue) && typeof rawValue.value === "number" && Number.isFinite(rawValue.value) && typeof rawValue.unit === "string") {
			const unit = rawValue.unit.trim().toLowerCase();
			if (unit !== "s" && unit !== "ms") return { error: `Invalid duration unit "${rawValue.unit}"` };
			return { css: `${round6(rawValue.value)}${unit}`, type: "duration" };
		}
		if (typeof rawValue === "string") {
			const clean = sanitizeCssValue(rawValue);
			if (!clean) return { error: "Empty duration" };
			return { css: clean, type: "duration" };
		}
		return { error: "Invalid duration value" };
	}

	// 4. Font family (single string or string array)
	if (type === "fontFamily") {
		if (typeof rawValue === "string") {
			const entries = splitFontStack(rawValue);
			if (!entries.length) return { error: "Empty fontFamily" };
			if (entries.length === 1 && existingValue) {
				const existingPrimary = firstFontFamily(existingValue);
				if (existingPrimary && existingPrimary.toLowerCase() === entries[0].toLowerCase()) {
					return { css: existingValue, type: "fontFamily" };
				}
			}
			const formatted = entries.map(formatCssFontFamilyEntry).filter(Boolean).join(", ");
			return formatted ? { css: formatted, type: "fontFamily" } : { error: "Empty fontFamily" };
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
					return { css: existingValue, type: "fontFamily" };
				}
			}
			const formatted = entries.map(formatCssFontFamilyEntry).filter(Boolean).join(", ");
			return formatted ? { css: formatted, type: "fontFamily" } : { error: "Empty fontFamily array" };
		}
		return { error: "Invalid fontFamily value" };
	}

	// 5. Number / Font weight
	if (type === "number" || type === "fontWeight") {
		if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
			return { css: String(rawValue), type };
		}
		if (typeof rawValue === "string") {
			const clean = sanitizeCssValue(rawValue);
			if (!clean) return { error: `Empty ${type}` };
			return { css: clean, type };
		}
		return { error: `Invalid ${type} value` };
	}

	// 6. String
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

	// 7. Untyped fallback (DTCG 2022 draft tokens without explicit `$type`)
	if (!type) {
		if (isPlainObject(rawValue) && typeof rawValue.value === "number" && Number.isFinite(rawValue.value) && typeof rawValue.unit === "string") {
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

/**
 * Parses a W3C DTCG 2025.10 / 2022 draft JSON document (or JSON string) and resolves each token
 * to a target CSS `:root` custom property name and value.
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

	const leaves: RawDtcgLeaf[] = [];
	const byPath = new Map<string, RawDtcgLeaf>();
	collectDtcgLeaves(parsed, [], undefined, leaves, byPath);

	if (!leaves.length) {
		return { ok: false, error: "No W3C DTCG tokens ($value) found in this file." };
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

	const tokens: ResolvedCssToken[] = [];
	const skipped: SkippedDtcgToken[] = [];

	for (const leaf of leaves) {
		const resolved = resolveLeafAlias(leaf, byPath);
		if ("error" in resolved) {
			skipped.push({ path: leaf.dotPath, reason: resolved.error });
			continue;
		}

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

		if (!cssName) {
			skipped.push({ path: leaf.dotPath, reason: "Could not derive a valid CSS custom property name" });
			continue;
		}

		const converted = convertDtcgValueToCss(resolved.value, resolved.type, existingMap.get(cssName));
		if ("error" in converted) {
			skipped.push({ path: leaf.dotPath, reason: converted.error });
			continue;
		}

		tokens.push({ name: cssName, value: converted.css, path: leaf.dotPath, type: converted.type });
	}

	if (!tokens.length) {
		const detail = skipped.length ? ` (${skipped[0].path}: ${skipped[0].reason})` : "";
		return { ok: false, error: `No supported W3C DTCG tokens found in this file${detail}.`, skipped };
	}

	return { ok: true, tokens, skipped };
}
