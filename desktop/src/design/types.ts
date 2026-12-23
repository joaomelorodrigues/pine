import type { Camera } from "@/lib/pan-zoom";
import {
	DESIGN_PRESETS,
	type DesignFrameLayout,
	type DesignSelection,
	type DesignToken,
	type DesignTokenMode,
	type DesignWorkspaceInfo,
	detectInitialHtmlMode,
	extractCssModes,
	extractHtmlModes,
	instrumentHtml,
	type ParsedHtml,
} from "../../../src/design.ts";
import { bytesOf } from "../api.ts";

export type ToolMode = "select" | "annotate" | "preview";
export type InspectorTab = "style" | "layers" | "tokens" | "notes";
export type ResizeDir = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export const IMAGE_NODE_ID = "__frame__";
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
export const ZOOM_BOUNDS = { min: MIN_ZOOM, max: MAX_ZOOM } as const;

export const INSPECTOR_WIDE_AT = 640;
export const INSPECTOR_W_DEFAULT = 288;
export const INSPECTOR_W_MIN = 220;
export const INSPECTOR_H_DEFAULT = 260;
export const INSPECTOR_H_MIN = 140;
export const INSPECTOR_W_KEY = "pine.design.inspectorW";
export const INSPECTOR_H_KEY = "pine.design.inspectorH";

export interface BoxRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface OverlayBox {
	file: string;
	nodeId: string;
	rect: BoxRect;
	label: string;
	dynamic?: boolean;
}

export interface PendingPin {
	file: string;
	x: number;
	y: number;
	selection: DesignSelection;
}

export interface FrameBundle {
	file: string;
	html: string;
	assets: Record<string, { mime: string; data: string }>;
	etag?: string;
}

export interface FrameAnalysis {
	parsed: ParsedHtml;
	tokens: DesignToken[];
	modes: DesignTokenMode[];
	tokensByMode: Record<string, DesignToken[]>;
	initialMode: string;
	instrumentedHtml: string;
}

export const DISPLAY_ITEMS = [
	{ label: "Default", value: "" },
	{ label: "Block", value: "block" },
	{ label: "Flex", value: "flex" },
	{ label: "Inline Flex", value: "inline-flex" },
	{ label: "Grid", value: "grid" },
	{ label: "Inline Grid", value: "inline-grid" },
	{ label: "Inline Block", value: "inline-block" },
	{ label: "Inline", value: "inline" },
	{ label: "None", value: "none" },
] as const;

export const OVERFLOW_ITEMS = [
	{ label: "Default", value: "" },
	{ label: "Visible", value: "visible" },
	{ label: "Hidden", value: "hidden" },
	{ label: "Auto", value: "auto" },
	{ label: "Scroll", value: "scroll" },
	{ label: "Clip", value: "clip" },
] as const;

export const FLEX_WRAP_ITEMS = [
	{ label: "Default", value: "" },
	{ label: "No Wrap", value: "nowrap" },
	{ label: "Wrap", value: "wrap" },
	{ label: "Reverse", value: "wrap-reverse" },
] as const;

export const JUSTIFY_ITEMS = [
	{ label: "Default", value: "" },
	{ label: "Start", value: "flex-start" },
	{ label: "Center", value: "center" },
	{ label: "End", value: "flex-end" },
	{ label: "Between", value: "space-between" },
	{ label: "Around", value: "space-around" },
	{ label: "Evenly", value: "space-evenly" },
] as const;

export const ALIGN_ITEMS = [
	{ label: "Default", value: "" },
	{ label: "Stretch", value: "stretch" },
	{ label: "Start", value: "flex-start" },
	{ label: "Center", value: "center" },
	{ label: "End", value: "flex-end" },
	{ label: "Baseline", value: "baseline" },
] as const;

export const WEIGHT_ITEMS = [
	{ label: "Default", value: "" },
	{ label: "100 Thin", value: "100" },
	{ label: "200 Extra Light", value: "200" },
	{ label: "300 Light", value: "300" },
	{ label: "400 Regular", value: "400" },
	{ label: "500 Medium", value: "500" },
	{ label: "600 Semibold", value: "600" },
	{ label: "700 Bold", value: "700" },
	{ label: "800 Extrabold", value: "800" },
	{ label: "900 Black", value: "900" },
] as const;

export const TEXT_TRANSFORM_ITEMS = [
	{ label: "None", value: "none" },
	{ label: "Uppercase", value: "uppercase" },
	{ label: "Lowercase", value: "lowercase" },
	{ label: "Capitalize", value: "capitalize" },
] as const;

export const WHITE_SPACE_ITEMS = [
	{ label: "Default", value: "" },
	{ label: "Normal", value: "normal" },
	{ label: "No Wrap", value: "nowrap" },
	{ label: "Pre Wrap", value: "pre-wrap" },
	{ label: "Pre Line", value: "pre-line" },
] as const;

export const BORDER_STYLE_ITEMS = [
	{ label: "None", value: "none" },
	{ label: "Solid", value: "solid" },
	{ label: "Dashed", value: "dashed" },
	{ label: "Dotted", value: "dotted" },
	{ label: "Double", value: "double" },
] as const;

export const BLEND_MODE_ITEMS = [
	{ label: "Normal", value: "normal" },
	{ label: "Multiply", value: "multiply" },
	{ label: "Screen", value: "screen" },
	{ label: "Overlay", value: "overlay" },
	{ label: "Darken", value: "darken" },
	{ label: "Lighten", value: "lighten" },
] as const;

export const POSITION_ITEMS = [
	{ label: "Static", value: "static" },
	{ label: "Relative", value: "relative" },
	{ label: "Absolute", value: "absolute" },
	{ label: "Fixed", value: "fixed" },
	{ label: "Sticky", value: "sticky" },
] as const;

export const OBJECT_FIT_ITEMS = [
	{ label: "Default", value: "" },
	{ label: "Cover", value: "cover" },
	{ label: "Contain", value: "contain" },
	{ label: "Fill", value: "fill" },
	{ label: "None", value: "none" },
	{ label: "Scale Down", value: "scale-down" },
] as const;

export const SHADOW_PRESETS: ReadonlyArray<{ label: string; value: string }> = [
	{ label: "None", value: "none" },
	{ label: "Sm", value: "0 1px 2px rgba(0,0,0,0.08)" },
	{ label: "Md", value: "0 6px 16px rgba(0,0,0,0.12)" },
	{ label: "Lg", value: "0 16px 36px rgba(0,0,0,0.18)" },
];

export const PRESET_ITEMS = DESIGN_PRESETS.map((p) => ({
	value: p.id,
	label: p.width && p.height ? `${p.label} (${p.width}×${p.height})` : p.label,
}));

export const RESIZE_HANDLES: ReadonlyArray<{ dir: ResizeDir; pos: string; cursor: string }> = [
	{ dir: "nw", pos: "-top-1 -left-1", cursor: "cursor-nwse-resize" },
	{ dir: "n", pos: "-top-1 left-1/2 -translate-x-1/2", cursor: "cursor-ns-resize" },
	{ dir: "ne", pos: "-top-1 -right-1", cursor: "cursor-nesw-resize" },
	{ dir: "e", pos: "top-1/2 -right-1 -translate-y-1/2", cursor: "cursor-ew-resize" },
	{ dir: "se", pos: "-right-1 -bottom-1", cursor: "cursor-nwse-resize" },
	{ dir: "s", pos: "-bottom-1 left-1/2 -translate-x-1/2", cursor: "cursor-ns-resize" },
	{ dir: "sw", pos: "-bottom-1 -left-1", cursor: "cursor-nesw-resize" },
	{ dir: "w", pos: "top-1/2 -left-1 -translate-y-1/2", cursor: "cursor-ew-resize" },
];

export const readStoredPx = (key: string, min: number, fallback: number): number => {
	try {
		const n = Number(localStorage.getItem(key));
		return Number.isFinite(n) && n >= min ? Math.round(n) : fallback;
	} catch {
		return fallback;
	}
};

export const writeStoredPx = (key: string, px: number) => {
	try {
		localStorage.setItem(key, String(Math.round(px)));
	} catch {
		// ignore storage errors in private contexts
	}
};

export const isHexColor = (v: string | undefined): boolean => Boolean(v && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(v.trim()));

export function normalizeHex(v: string | undefined): string {
	const s = (v ?? "").trim();
	if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
	if (/^#[0-9a-f]{3}$/i.test(s)) return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
	return "#000000";
}

export const basenameOf = (p?: string) => (p ? p.slice(p.lastIndexOf("/") + 1) : "");

export function sameAssets(
	a: Record<string, { mime: string; data: string }>,
	b: Record<string, { mime: string; data: string }>,
): boolean {
	if (a === b) return true;
	const ka = Object.keys(a);
	const kb = Object.keys(b);
	if (ka.length !== kb.length) return false;
	for (const k of ka) {
		const va = a[k];
		const vb = b[k];
		if (!vb || va.mime !== vb.mime || va.data !== vb.data) return false;
	}
	return true;
}

export function sameStrings(a: string[], b: string[]): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
	return true;
}

export function sameFrames(a: DesignFrameLayout[], b: DesignFrameLayout[]): boolean {
	if (a === b) return true;
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		const fa = a[i];
		const fb = b[i];
		if (
			fa.file !== fb.file ||
			fa.kind !== fb.kind ||
			fa.label !== fb.label ||
			fa.x !== fb.x ||
			fa.y !== fb.y ||
			fa.width !== fb.width ||
			fa.height !== fb.height ||
			fa.preset !== fb.preset
		) {
			return false;
		}
	}
	return true;
}

export function sameMtimes(a?: Record<string, number>, b?: Record<string, number>): boolean {
	if (a === b) return true;
	if (!a || !b) return !a && !b;
	const ka = Object.keys(a);
	const kb = Object.keys(b);
	if (ka.length !== kb.length) return false;
	for (const k of ka) if (a[k] !== b[k]) return false;
	return true;
}

export function sameWorkspace(a: DesignWorkspaceInfo | undefined, b: DesignWorkspaceInfo | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.slug === b.slug &&
		a.name === b.name &&
		a.updatedAt === b.updatedAt &&
		sameFrames(a.frames, b.frames) &&
		sameMtimes(a.frameMtimes, b.frameMtimes)
	);
}

export function arrayBufferToBase64(buf: ArrayBuffer): string {
	const bytes = new Uint8Array(buf);
	let binary = "";
	const chunk = 0x8000;
	for (let i = 0; i < bytes.length; i += chunk) {
		binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
	}
	return btoa(binary);
}

const utf8Decoder = new TextDecoder();

/** Decodes a base64-encoded UTF-8 string (e.g. a bundled CSS asset). */
export function decodeBase64Text(b64: string): string {
	return utf8Decoder.decode(bytesOf(b64));
}

/** Maps every bundled asset path to its `pine-asset://` placeholder for HTML instrumentation. */
export function assetPlaceholderMap(assets: FrameBundle["assets"]): Record<string, string> {
	const map: Record<string, string> = {};
	for (const rel of Object.keys(assets)) map[rel] = `pine-asset://${rel}`;
	return map;
}

/** Triggers a browser download for a Blob and revokes the temporary object URL. */
export function downloadBlob(blob: Blob, name: string): void {
	const url = URL.createObjectURL(blob);
	try {
		const a = document.createElement("a");
		a.href = url;
		a.download = name;
		a.click();
	} finally {
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
}

const DEFAULT_TOKEN_MODE: DesignTokenMode = {
	id: "default",
	label: "Default",
	apply: { kind: "default" },
	selector: ":root",
};

// Single-pass per-bundle analysis cache: guarantees each HTML frame is parsed and instrumented
// at most ONCE per content change, shared by renderer, Layers tab, Tokens tab, and Style inspector.
const analysisCache = new WeakMap<FrameBundle, FrameAnalysis>();

export function analyzeBundle(b: FrameBundle): FrameAnalysis {
	const hit = analysisCache.get(b);
	if (hit) return hit;
	const inst = instrumentHtml(b.html, { baseFile: b.file, assetMap: assetPlaceholderMap(b.assets), stripScripts: false });

	const modeMap = new Map<string, { mode: DesignTokenMode; tokens: DesignToken[]; seen: Set<string> }>();
	modeMap.set("default", { mode: DEFAULT_TOKEN_MODE, tokens: [], seen: new Set() });

	const mergeResult = (res: { modes: DesignTokenMode[]; tokensByMode: Record<string, DesignToken[]> }) => {
		for (const m of res.modes) {
			const list = res.tokensByMode[m.id] ?? [];
			if (m.id === "default") {
				const def = modeMap.get("default")!;
				for (const tok of list) {
					if (def.seen.has(tok.name)) continue;
					def.seen.add(tok.name);
					def.tokens.push(tok);
				}
				continue;
			}
			if (!list.length) continue;
			let entry = modeMap.get(m.id);
			if (!entry) {
				entry = { mode: m, tokens: [], seen: new Set() };
				modeMap.set(m.id, entry);
			} else if (entry.mode.apply.kind === "media" && m.apply.kind !== "media") {
				entry.mode = m;
			}
			for (const tok of list) {
				if (entry.seen.has(tok.name)) continue;
				entry.seen.add(tok.name);
				entry.tokens.push(tok);
			}
		}
	};

	mergeResult(extractHtmlModes(b.html, inst.parsed));
	for (const [rel, asset] of Object.entries(b.assets)) {
		if (!asset.mime.startsWith("text/css") && !rel.toLowerCase().endsWith(".css")) continue;
		try {
			mergeResult(extractCssModes(decodeBase64Text(asset.data), rel));
		} catch {
			// Skip unreadable asset base64 cleanly.
		}
	}

	const modes: DesignTokenMode[] = [];
	const tokensByMode: Record<string, DesignToken[]> = {};
	for (const entry of modeMap.values()) {
		modes.push(entry.mode);
		tokensByMode[entry.mode.id] = entry.tokens;
	}
	const tokens = tokensByMode.default ?? [];
	const initialMode = detectInitialHtmlMode(b.html, modes);

	const out: FrameAnalysis = {
		parsed: inst.parsed,
		tokens,
		modes,
		tokensByMode,
		initialMode,
		instrumentedHtml: inst.html,
	};
	analysisCache.set(b, out);
	return out;
}

/** Resolves the effective merged token list and overridden names for a given theme mode id. */
export function effectiveTokensForMode(
	analysis: FrameAnalysis,
	modeId: string,
): { tokens: DesignToken[]; overriddenNames: Set<string>; mode: DesignTokenMode } {
	const defaultMode = analysis.modes.find((m) => m.id === "default") ?? DEFAULT_TOKEN_MODE;
	const mode = analysis.modes.find((m) => m.id === modeId) ?? defaultMode;
	const baseTokens = analysis.tokensByMode.default ?? analysis.tokens;
	if (mode.id === "default") {
		return { tokens: baseTokens, overriddenNames: new Set(), mode };
	}
	const modeTokens = analysis.tokensByMode[mode.id] ?? [];
	const byName = new Map<string, DesignToken>();
	const overriddenNames = new Set<string>();
	for (const tok of modeTokens) {
		if (!byName.has(tok.name)) byName.set(tok.name, tok);
		overriddenNames.add(tok.name);
	}
	const tokens: DesignToken[] = [];
	const seen = new Set<string>();
	for (const base of baseTokens) {
		tokens.push(byName.get(base.name) ?? base);
		seen.add(base.name);
	}
	for (const extra of modeTokens) {
		if (seen.has(extra.name)) continue;
		seen.add(extra.name);
		tokens.push(extra);
	}
	return { tokens, overriddenNames, mode };
}

// Bounded in-memory LRU cache so switching tabs or conversations restores workspace data and
// camera position synchronously on first render with zero skeleton flash or viewport jump.
interface CachedWorkspaceView {
	workspace?: DesignWorkspaceInfo;
	bundles?: Record<string, FrameBundle>;
	camera?: Camera;
}

const CACHE_MAX = 8;
const workspaceCache = new Map<string, CachedWorkspaceView>();

export const cacheKeyOf = (agent: string, slug: string) => `${agent}\0${slug}`;

export function getCachedWorkspaceView(agent: string, slug: string): CachedWorkspaceView | undefined {
	const k = cacheKeyOf(agent, slug);
	const hit = workspaceCache.get(k);
	if (!hit) return undefined;
	workspaceCache.delete(k);
	workspaceCache.set(k, hit);
	return hit;
}

export function setCachedWorkspaceView(agent: string, slug: string, patch: Partial<CachedWorkspaceView>) {
	const k = cacheKeyOf(agent, slug);
	const cur = workspaceCache.get(k) ?? {};
	workspaceCache.delete(k);
	workspaceCache.set(k, { ...cur, ...patch });
	if (workspaceCache.size > CACHE_MAX) {
		const oldest = workspaceCache.keys().next().value;
		if (oldest !== undefined) workspaceCache.delete(oldest);
	}
}

export function clearCachedWorkspaceView(agent: string, slug: string) {
	workspaceCache.delete(cacheKeyOf(agent, slug));
}
