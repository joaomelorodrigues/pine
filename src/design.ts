// Design mode: pure shared types, source-mapped HTML parser/instrumenter/patcher, and prompt
// formatters used by both the daemon (tools, contextNote, HTTP API) and the UI (Design pane,
// sandboxed artboard frame, Composer chips). No Node imports so the renderer can import it directly.

export type DesignPreset = "auto" | "desktop" | "tablet" | "mobile" | "flyer-a4" | "flyer-letter" | "square" | "story" | "slide";

export type DesignScope = "session" | "agent";
export const isDesignScope = (v: unknown): v is DesignScope => v === "session" || v === "agent";

export interface DesignPresetInfo {
	id: DesignPreset;
	label: string;
	width?: number;
	height?: number;
}

export const DESIGN_PRESETS: DesignPresetInfo[] = [
	{ id: "auto", label: "Auto" },
	{ id: "desktop", label: "Desktop", width: 1440, height: 900 },
	{ id: "tablet", label: "Tablet", width: 768, height: 1024 },
	{ id: "mobile", label: "Mobile", width: 390, height: 844 },
	{ id: "flyer-a4", label: "A4 Flyer", width: 794, height: 1123 },
	{ id: "flyer-letter", label: "US Letter", width: 816, height: 1056 },
	{ id: "square", label: "Square Post", width: 1080, height: 1080 },
	{ id: "story", label: "Story 9:16", width: 1080, height: 1920 },
	{ id: "slide", label: "Slide 16:9", width: 1280, height: 720 },
];

export const isDesignPreset = (v: unknown): v is DesignPreset => DESIGN_PRESETS.some((p) => p.id === v);

export interface DesignRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface DesignSelection {
	/** Relative POSIX path in the conversation folder, or page URL for browser inspect. */
	file: string;
	/** Transient node id assigned by parseHtmlSource/instrumentHtml (e.g. "n12"). */
	nodeId?: string;
	tag: string;
	id?: string;
	classes: string[];
	selector: string;
	lines?: { start: number; end: number };
	text?: string;
	html?: string;
	attrs?: Record<string, string>;
	styles?: Record<string, string>;
	rect?: DesignRect;
	/** "canvas" for HTML design files, "browser" for live Browser tab inspection. */
	source?: "canvas" | "browser";
}

export interface DesignPin {
	id: string;
	/** Relative POSIX path in the conversation folder, or page URL for browser inspect. */
	file: string;
	nodeId?: string;
	tag: string;
	selector: string;
	lines?: { start: number; end: number };
	text?: string;
	html?: string;
	styles?: Record<string, string>;
	note: string;
	/** Pin coordinates in the artboard / viewport coordinate space. */
	x: number;
	y: number;
	rect?: DesignRect;
	source?: "canvas" | "browser";
	/** Optional external guest author label when dropped via P2P Design share. */
	author?: string;
	/** Optional hex badge color for a guest pin author. */
	authorColor?: string;
	at: number;
}

export type DesignFrameKind = "html" | "image";

export const DESIGN_IMAGE_RE = /\.(?:png|jpe?g|webp|gif|svg|avif|bmp|ico)$/i;
export const DESIGN_HTML_RE = /\.html?$/i;

export const isDesignImageFile = (file: string): boolean => DESIGN_IMAGE_RE.test(file);
export const isDesignHtmlFile = (file: string): boolean => DESIGN_HTML_RE.test(file);
export const designFrameKind = (file: string): DesignFrameKind | undefined =>
	isDesignHtmlFile(file) ? "html" : isDesignImageFile(file) ? "image" : undefined;

/** A single frame (HTML artboard or reference image) positioned on a workspace's infinite canvas. */
export interface DesignFrameLayout {
	/** Relative POSIX path inside the workspace folder (e.g. "index.html", "landscape.html", "ref.png"). */
	file: string;
	kind: DesignFrameKind;
	label?: string;
	x: number;
	y: number;
	width: number;
	height: number;
	preset?: DesignPreset;
}

/** Manifest saved as `workspace.json` inside `agents/<agent>/designs/<slug>/`. */
export interface DesignWorkspaceManifest {
	name: string;
	createdAt: number;
	updatedAt: number;
	/** True when created by importing a folder indexed through `index.html` (don't auto-pull sibling files as frames). */
	indexed?: boolean;
	frames: DesignFrameLayout[];
}

/** Workspace summary returned to the UI and agent. */
export interface DesignWorkspaceInfo {
	slug: string;
	name: string;
	scope?: DesignScope;
	createdAt: number;
	updatedAt: number;
	indexed?: boolean;
	frames: DesignFrameLayout[];
	/** Per-frame file modification timestamps (ms) for zero-flash image cache busting. */
	frameMtimes?: Record<string, number>;
}

export type DesignTouchKind = "created" | "updated" | "exported" | "shared";

/** A Design workspace frame, zone, shared asset, or export touched by the agent during a turn. */
export interface DesignTouch {
	workspace: string;
	scope?: DesignScope;
	workspaceName?: string;
	/** Relative POSIX path inside the workspace (e.g. "hero.html", "exports/hero.png", "tokens.css"). */
	file?: string;
	/** Human display name (artboard label, filename, or workspace name). */
	label?: string;
	frameKind?: DesignFrameKind;
	kind: DesignTouchKind;
	/** Readable target selector for an HTML edit (e.g. "#hero-cta", ".pricing-grid"). */
	selector?: string;
	lines?: { start: number; end: number };
	nodeId?: string;
	/** Optional compact qualifier (e.g. "2×", "PDF", "2 frames"). */
	detail?: string;
	at: number;
}

export type SentDesignChipKind = "selection" | "pin" | "frame";

/** A Design reference, selection, or pinned annotation attached to an owner's message and persisted on the task. */
export interface SentDesignChip {
	kind: SentDesignChipKind;
	workspace?: string;
	scope?: DesignScope;
	workspaceName?: string;
	file: string;
	label?: string;
	frameKind?: DesignFrameKind;
	selector?: string;
	tag?: string;
	lines?: { start: number; end: number };
	nodeId?: string;
	pinId?: string;
	note?: string;
	source?: "canvas" | "browser";
}

export const MAX_DESIGN_CHIPS = 10;
export const MAX_DESIGN_TOUCHES = 20;

export interface DesignState {
	open: boolean;
	/** Active workspace slug inside the conversation's or agent's designs folder. */
	workspace?: string;
	/** Scope of the active workspace ("session" = this conversation, "agent" = shared across the agent). */
	scope?: DesignScope;
	files: string[];
	activeFile?: string;
	preset?: DesignPreset;
	selection?: DesignSelection;
	pins: DesignPin[];
	updatedAt: number;
}

export type DesignModeApply =
	| { kind: "default" }
	| { kind: "class"; name: string }
	| { kind: "attr"; name: string; value: string }
	| { kind: "media"; scheme: "dark" | "light" };

export interface DesignTokenMode {
	id: string;
	label: string;
	apply: DesignModeApply;
	selector: string;
}

export interface DesignToken {
	name: string;
	value: string;
	valueStart: number;
	valueEnd: number;
	line: number;
	/** Relative path of the linked CSS stylesheet when the token comes from an external `.css` file. */
	file?: string;
	/** Theme mode id when extracted from a mode override rule (or `"default"` for `:root`). */
	mode?: string;
}

export interface DesignModesResult {
	modes: DesignTokenMode[];
	tokensByMode: Record<string, DesignToken[]>;
}

export interface DesignArtboardMeta {
	width?: number;
	height?: number;
	label?: string;
}

export interface HtmlAttr {
	name: string;
	value: string;
	/** Full attribute span including name and value. */
	start: number;
	end: number;
	nameStart: number;
	nameEnd: number;
	valStart?: number;
	valEnd?: number;
	quote?: '"' | "'";
}

export interface HtmlNode {
	nodeId: string;
	tag: string;
	parentId?: string;
	start: number;
	end: number;
	openStart: number;
	openEnd: number;
	/** Index right before `>` or `/>` in the opening tag (for inserting attributes). */
	openInsert: number;
	selfClosing: boolean;
	void: boolean;
	closeStart?: number;
	closeEnd?: number;
	lineStart: number;
	lineEnd: number;
	attrs: HtmlAttr[];
	children: HtmlNode[];
	/** Trimmed text snippet directly inside this node (for layer tree & summaries). */
	textPreview: string;
}

export type DesignPatchOp =
	| { op: "setText"; nodeId: string; text: string }
	| { op: "setStyle"; nodeId: string; styles: Record<string, string | null> }
	| { op: "setAttr"; nodeId: string; name: string; value: string | null }
	| { op: "setToken"; name: string; value: string; file?: string; mode?: string; modeSelector?: string }
	| { op: "delete"; nodeId: string }
	| { op: "duplicate"; nodeId: string }
	| { op: "move"; nodeId: string; direction: "up" | "down" };

export const EMPTY_DESIGN: DesignState = { open: false, files: [], pins: [], updatedAt: 0 };

const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const RAW_TAGS = new Set(["script", "style", "textarea", "title"]);
const MAX_FILES = 30;
const MAX_PINS = 50;

const cleanLine = (v: unknown, max: number): string =>
	typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").trim().slice(0, max) : "";

const cleanBlock = (v: unknown, max: number): string =>
	typeof v === "string" ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]+/g, "").trim().slice(0, max) : "";

const cleanNum = (v: unknown, min = -100_000, max = 100_000): number | undefined =>
	typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v * 100) / 100)) : undefined;

const cleanRect = (raw: unknown): DesignRect | undefined => {
	if (!raw || typeof raw !== "object") return undefined;
	const r = raw as Record<string, unknown>;
	const x = cleanNum(r.x);
	const y = cleanNum(r.y);
	const width = cleanNum(r.width, 0);
	const height = cleanNum(r.height, 0);
	if (x === undefined || y === undefined || width === undefined || height === undefined) return undefined;
	return { x, y, width, height };
};

function cleanList<T>(items: unknown[], clean: (item: unknown) => T | undefined, max: number, unique = false): T[] {
	const out: T[] = [];
	for (const item of items) {
		const value = clean(item);
		if (value === undefined || (unique && out.includes(value))) continue;
		out.push(value);
		if (out.length === max) break;
	}
	return out;
}

const cleanRecord = (raw: unknown, maxEntries: number, maxVal: number): Record<string, string> | undefined => {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, string> = {};
	let count = 0;
	for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
		if (count >= maxEntries) break;
		const key = cleanLine(k, 80);
		const val = cleanLine(v, maxVal);
		if (!key || !val) continue;
		out[key] = val;
		count++;
	}
	return count ? out : undefined;
};

const cleanLines = (raw: unknown): { start: number; end: number } | undefined => {
	if (!raw || typeof raw !== "object") return undefined;
	const r = raw as Record<string, unknown>;
	const start = typeof r.start === "number" && Number.isInteger(r.start) && r.start > 0 ? r.start : undefined;
	const end = typeof r.end === "number" && Number.isInteger(r.end) && r.end >= (start ?? 1) ? r.end : start;
	return start !== undefined ? { start, end: end! } : undefined;
};

/** Normalizes a relative POSIX file path for a design artboard; rejects traversal and absolute paths. */
export function cleanDesignFile(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const norm = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+/g, "/");
	if (!norm || norm.length > 400 || norm.startsWith("/") || /^[A-Za-z]:/.test(norm)) return undefined;
	const parts = norm.split("/");
	if (parts.some((p) => !p || p === "." || p === ".." || /[\u0000-\u001f\u007f]/.test(p))) return undefined;
	return norm;
}

const cleanTarget = (raw: unknown, source?: "canvas" | "browser"): string | undefined => {
	if (source === "browser") {
		const url = cleanLine(raw, 2000);
		return /^https?:\/\//i.test(url) ? url : undefined;
	}
	return cleanDesignFile(raw) ?? (/^https?:\/\//i.test(cleanLine(raw, 2000)) ? cleanLine(raw, 2000) : undefined);
};

export function sanitizeSelection(raw: unknown): DesignSelection | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const r = raw as Record<string, unknown>;
	const source = r.source === "browser" ? "browser" : "canvas";
	const file = cleanTarget(r.file, source);
	const tag = cleanLine(r.tag, 40).toLowerCase();
	const selector = cleanLine(r.selector, 300);
	if (!file || !tag || !selector) return undefined;
	const nodeId = typeof r.nodeId === "string" && /^(?:n|dyn)\d{1,6}$/.test(r.nodeId) ? r.nodeId : undefined;
	const id = cleanLine(r.id, 120) || undefined;
	const classes = Array.isArray(r.classes) ? cleanList(r.classes, (c) => cleanLine(c, 80) || undefined, 30) : [];
	const lines = cleanLines(r.lines);
	const text = cleanBlock(r.text, 600) || undefined;
	const html = cleanBlock(r.html, 1600) || undefined;
	const attrs = cleanRecord(r.attrs, 24, 300);
	const styles = cleanRecord(r.styles, 80, 300);
	const rect = cleanRect(r.rect);
	return { file, ...(nodeId ? { nodeId } : {}), tag, ...(id ? { id } : {}), classes, selector, ...(lines ? { lines } : {}), ...(text ? { text } : {}), ...(html ? { html } : {}), ...(attrs ? { attrs } : {}), ...(styles ? { styles } : {}), ...(rect ? { rect } : {}), source };
}

export function sanitizePin(raw: unknown): DesignPin | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const r = raw as Record<string, unknown>;
	const source = r.source === "browser" ? "browser" : "canvas";
	const id = cleanLine(r.id, 64);
	const file = cleanTarget(r.file, source);
	const tag = cleanLine(r.tag, 40).toLowerCase();
	const selector = cleanLine(r.selector, 300);
	const note = cleanBlock(r.note, 2000);
	if (!id || !file || !tag || !selector || !note) return undefined;
	const nodeId = typeof r.nodeId === "string" && /^(?:n|dyn)\d{1,6}$/.test(r.nodeId) ? r.nodeId : undefined;
	const lines = cleanLines(r.lines);
	const text = cleanBlock(r.text, 400) || undefined;
	const html = cleanBlock(r.html, 1200) || undefined;
	const styles = cleanRecord(r.styles, 24, 160);
	const x = cleanNum(r.x, -10_000, 50_000) ?? 0;
	const y = cleanNum(r.y, -10_000, 50_000) ?? 0;
	const rect = cleanRect(r.rect);
	const author = cleanLine(r.author, 80) || undefined;
	const authorColor = typeof r.authorColor === "string" && /^#[0-9a-fA-F]{6}$/.test(r.authorColor) ? r.authorColor : undefined;
	const at = typeof r.at === "number" && Number.isFinite(r.at) && r.at > 0 ? Math.round(r.at) : Date.now();
	return {
		id,
		file,
		...(nodeId ? { nodeId } : {}),
		tag,
		selector,
		...(lines ? { lines } : {}),
		...(text ? { text } : {}),
		...(html ? { html } : {}),
		...(styles ? { styles } : {}),
		note,
		x,
		y,
		...(rect ? { rect } : {}),
		source,
		...(author ? { author } : {}),
		...(authorColor ? { authorColor } : {}),
		at,
	};
}

/** Validates a workspace folder slug under `agents/<agent>/designs/`. No slashes, dots-only, or leading dot. */
export function cleanWorkspaceSlug(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const s = raw.trim();
	if (!s || s.length > 80 || s.startsWith(".") || s.includes("/") || s.includes("\\") || s.includes("..") || /[\u0000-\u001f\u007f]/.test(s)) return undefined;
	return s;
}

/** Turns a human workspace title into a clean directory slug. */
export function slugifyWorkspaceName(raw: string, fallback = "design"): string {
	const cleaned = raw
		.trim()
		.toLowerCase()
		.replace(/\.html?$/i, "")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64);
	return cleaned || fallback;
}

/** Places a new frame neatly to the right of existing frames on the canvas. */
export function nextFramePosition(frames: ReadonlyArray<Pick<DesignFrameLayout, "x" | "y" | "width" | "height">>, gap = 80): { x: number; y: number } {
	if (!frames.length) return { x: 0, y: 0 };
	let right = -Infinity;
	let top = 0;
	for (const f of frames) {
		const edge = f.x + f.width;
		if (edge > right) {
			right = edge;
			top = f.y;
		}
	}
	return { x: Math.round(right + gap), y: Math.round(top) };
}

export function sanitizeFrameLayout(raw: unknown): DesignFrameLayout | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const r = raw as Record<string, unknown>;
	const file = cleanDesignFile(r.file);
	if (!file) return undefined;
	const detected = designFrameKind(file);
	const kind: DesignFrameKind | undefined = r.kind === "html" || r.kind === "image" ? r.kind : detected;
	if (!kind) return undefined;
	const x = cleanNum(r.x, -50_000, 50_000) ?? 0;
	const y = cleanNum(r.y, -50_000, 50_000) ?? 0;
	const width = Math.max(80, Math.min(8000, cleanNum(r.width, 80, 8000) ?? (kind === "image" ? 640 : 1280)));
	const height = Math.max(80, Math.min(8000, cleanNum(r.height, 80, 8000) ?? (kind === "image" ? 480 : 900)));
	const label = cleanLine(r.label, 120) || undefined;
	const preset = isDesignPreset(r.preset) ? r.preset : undefined;
	return { file, kind, ...(label ? { label } : {}), x, y, width, height, ...(preset ? { preset } : {}) };
}

export function sanitizeWorkspaceManifest(raw: unknown, fallbackName: string): DesignWorkspaceManifest {
	const now = Date.now();
	const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const name = cleanLine(r.name, 120) || fallbackName;
	const createdAt = typeof r.createdAt === "number" && Number.isFinite(r.createdAt) && r.createdAt > 0 ? Math.round(r.createdAt) : now;
	const updatedAt = typeof r.updatedAt === "number" && Number.isFinite(r.updatedAt) && r.updatedAt > 0 ? Math.round(r.updatedAt) : now;
	const indexed = r.indexed === true ? true : undefined;
	const seen = new Set<string>();
	const frames: DesignFrameLayout[] = [];
	if (Array.isArray(r.frames)) {
		for (const item of r.frames) {
			const f = sanitizeFrameLayout(item);
			if (!f || seen.has(f.file)) continue;
			seen.add(f.file);
			frames.push(f);
			if (frames.length >= MAX_FILES) break;
		}
	}
	return { name, createdAt, updatedAt, ...(indexed ? { indexed } : {}), frames };
}

export function sanitizeDesignState(raw: unknown, base: DesignState = EMPTY_DESIGN): DesignState {
	if (!raw || typeof raw !== "object") return { ...base };
	const r = raw as Record<string, unknown>;
	const workspace = r.workspace === null ? undefined : r.workspace !== undefined ? cleanWorkspaceSlug(r.workspace) : base.workspace;
	const scope =
		r.workspace === null || r.scope === null
			? undefined
			: isDesignScope(r.scope)
				? r.scope
				: workspace
					? (base.scope ?? "agent")
					: undefined;
	const files = Array.isArray(r.files) ? cleanList(r.files, cleanDesignFile, MAX_FILES, true) : base.files.slice(0, MAX_FILES);
	let activeFile = r.activeFile === null ? undefined : r.activeFile !== undefined ? cleanDesignFile(r.activeFile) : base.activeFile;
	if (activeFile && !files.includes(activeFile)) {
		if (files.length === MAX_FILES) files.pop();
		files.unshift(activeFile);
	}
	if (r.activeFile !== null && !activeFile && files.length) activeFile = files[0];
	const preset = r.preset === null ? undefined : isDesignPreset(r.preset) ? r.preset : base.preset;
	const selection = r.selection === null ? undefined : r.selection !== undefined ? sanitizeSelection(r.selection) : base.selection;
	const pins = Array.isArray(r.pins) ? cleanList(r.pins, sanitizePin, MAX_PINS) : base.pins.slice(0, MAX_PINS);
	const open = typeof r.open === "boolean" ? r.open : base.open;
	return { open, ...(workspace ? { workspace } : {}), ...(scope ? { scope } : {}), files, ...(activeFile ? { activeFile } : {}), ...(preset ? { preset } : {}), ...(selection ? { selection } : {}), pins, updatedAt: Date.now() };
}

// ---- Source-mapped HTML parser -----------------------------------------------------------------

function buildLineIndex(src: string): number[] {
	const starts = [0];
	for (let i = 0; i < src.length; i++) if (src.charCodeAt(i) === 10) starts.push(i + 1);
	return starts;
}

function lineAt(starts: number[], offset: number): number {
	let lo = 0;
	let hi = starts.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (starts[mid] <= offset) lo = mid + 1;
		else hi = mid - 1;
	}
	return Math.max(1, hi + 1);
}

export function decodeHtmlEntities(text: string): string {
	if (!text.includes("&")) return text;
	return text
		.replace(/&#x([0-9a-f]+);?/gi, (_, hex) => {
			const cp = Number.parseInt(hex, 16);
			return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
		})
		.replace(/&#([0-9]+);?/g, (_, dec) => {
			const cp = Number.parseInt(dec, 10);
			return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
		})
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&apos;/gi, "'");
}

export function escapeHtmlText(text: string): string {
	return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function escapeHtmlAttr(text: string): string {
	return escapeHtmlText(text).replace(/"/g, "&quot;");
}

export interface ParsedHtml {
	roots: HtmlNode[];
	nodes: HtmlNode[];
	byId: Map<string, HtmlNode>;
	/** Character offsets of each 1-indexed line start (reused by token extraction). */
	lineStarts?: number[];
}

const isWsCode = (c: number) => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
const isAsciiAlpha = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isTagNameCode = (c: number) =>
	(c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 48 && c <= 57) || c === 58 || c === 95 || c === 45;
const isAttrNameEnd = (c: number) => isWsCode(c) || c === 61 || c === 47 || c === 62 || c === 34 || c === 39;

/** Appends normalized plain text from a raw text span (no nested elements) up to `limit` chars. */
function appendSpanText(html: string, start: number, end: number, acc: string, limit: number): string {
	let out = acc;
	let i = start;
	while (i < end && out.length < limit) {
		const c = html.charCodeAt(i);
		// Skip HTML comments embedded inside text spans.
		if (c === 60 && html.startsWith("<!--", i)) {
			const close = html.indexOf("-->", i + 4);
			i = close < 0 || close + 3 > end ? end : close + 3;
			continue;
		}
		if (isWsCode(c)) {
			if (out.length > 0 && out.charCodeAt(out.length - 1) !== 32) out += " ";
			i++;
			while (i < end && isWsCode(html.charCodeAt(i))) i++;
			continue;
		}
		// Scan a contiguous non-whitespace, non-comment run.
		const runStart = i;
		i++;
		while (i < end) {
			const ch = html.charCodeAt(i);
			if (isWsCode(ch) || (ch === 60 && html.startsWith("<!--", i))) break;
			i++;
		}
		const remaining = limit - out.length;
		const run = html.slice(runStart, Math.min(i, runStart + remaining + 32));
		out += run.includes("&") ? decodeHtmlEntities(run) : run;
	}
	return out;
}

/**
 * Parses HTML with exact UTF-16 character offsets and 1-indexed line numbers for every element and
 * attribute. Pure JS with zero dependencies; handles comments, doctypes, raw-text elements
 * (<style>/<script>/<textarea>/<title>), void elements, and self-closing SVG tags.
 */
export function parseHtmlSource(html: string): ParsedHtml {
	const lineStarts = buildLineIndex(html);
	const roots: HtmlNode[] = [];
	const nodes: HtmlNode[] = [];
	const byId = new Map<string, HtmlNode>();
	const stack: HtmlNode[] = [];
	// An unmatched end tag must not search the whole stack on every occurrence.
	const open = new Map<string, number>();
	let i = 0;
	const n = html.length;

	const skipWs = () => {
		while (i < n && isWsCode(html.charCodeAt(i))) i++;
	};

	const closeNode = (node: HtmlNode, closeStart?: number, closeEnd?: number) => {
		if (closeStart !== undefined && closeEnd !== undefined) {
			node.closeStart = closeStart;
			node.closeEnd = closeEnd;
			node.end = closeEnd;
		} else {
			node.end = node.children.length ? node.children[node.children.length - 1].end : node.openEnd;
		}
		node.lineEnd = lineAt(lineStarts, Math.max(node.start, node.end - 1));
		if (!RAW_TAGS.has(node.tag) && !node.void && !node.selfClosing) {
			// O(1)-bounded bottom-up text preview: reuse children's textPreview so ancestors never re-scan subtrees.
			const innerEnd = node.closeStart ?? node.end;
			const LIMIT = 124;
			let acc = "";
			let cursor = node.openEnd;
			for (let ci = 0; ci < node.children.length && acc.length < LIMIT; ci++) {
				const child = node.children[ci];
				if (child.start > cursor) acc = appendSpanText(html, cursor, child.start, acc, LIMIT);
				if (child.textPreview && acc.length < LIMIT) {
					if (acc.length > 0 && acc.charCodeAt(acc.length - 1) !== 32) acc += " ";
					acc += child.textPreview;
				}
				cursor = Math.max(cursor, child.end);
			}
			if (cursor < innerEnd && acc.length < LIMIT) {
				acc = appendSpanText(html, cursor, innerEnd, acc, LIMIT);
			}
			node.textPreview = acc.trim().slice(0, 120);
		}
	};

	while (i < n) {
		const lt = html.indexOf("<", i);
		if (lt < 0) break;
		i = lt;

		const next = i + 1 < n ? html.charCodeAt(i + 1) : 0;

		// HTML comment <!-- ... --> (including HTML5 abrupt empty comments <!--> and <!--->)
		if (next === 33 && html.startsWith("<!--", i)) {
			if (html.startsWith("<!-->", i)) {
				i += 5;
				continue;
			}
			if (html.startsWith("<!--->", i)) {
				i += 6;
				continue;
			}
			const end = html.indexOf("-->", i + 4);
			i = end < 0 ? n : end + 3;
			continue;
		}

		// DOCTYPE / declaration <! ... > or processing instruction <? ... ?>
		if (next === 33 || next === 63) {
			const end = html.indexOf(">", i + 2);
			i = end < 0 ? n : end + 1;
			continue;
		}

		// Closing tag </tag>
		if (next === 47) {
			const closeStart = i;
			i += 2;
			const nameStart = i;
			while (i < n && isTagNameCode(html.charCodeAt(i))) i++;
			const tag = html.slice(nameStart, i).toLowerCase();
			const gt = html.indexOf(">", i);
			const closeEnd = gt < 0 ? n : gt + 1;
			i = closeEnd;
			if (!open.has(tag)) continue;
			while (stack.length) {
				const node = stack.pop()!;
				const count = open.get(node.tag)!;
				if (count === 1) open.delete(node.tag);
				else open.set(node.tag, count - 1);
				if (node.tag === tag) {
					closeNode(node, closeStart, closeEnd);
					break;
				}
				closeNode(node);
			}
			continue;
		}

		// Opening tag <tag ...>
		if (!isAsciiAlpha(next)) {
			i++;
			continue;
		}

		const openStart = i;
		i++;
		const nameStart = i;
		while (i < n && isTagNameCode(html.charCodeAt(i))) i++;
		const tag = html.slice(nameStart, i).toLowerCase();
		const attrs: HtmlAttr[] = [];
		let selfClosing = false;
		let openInsert = i;

		while (i < n) {
			skipWs();
			if (i >= n) break;
			const c = html.charCodeAt(i);
			if (c === 62) {
				openInsert = i;
				i++;
				break;
			}
			if (c === 47 && html.charCodeAt(i + 1) === 62) {
				selfClosing = true;
				openInsert = i;
				i += 2;
				break;
			}
			const aStart = i;
			while (i < n && !isAttrNameEnd(html.charCodeAt(i))) i++;
			const aNameEnd = i;
			const aName = html.slice(aStart, aNameEnd);
			if (!aName) {
				i++;
				continue;
			}
			skipWs();
			let aValue = "";
			let valStart: number | undefined;
			let valEnd: number | undefined;
			let quote: '"' | "'" | undefined;
			if (i < n && html.charCodeAt(i) === 61) {
				i++;
				skipWs();
				const q = i < n ? html.charCodeAt(i) : 0;
				if (q === 34 || q === 39) {
					quote = q === 34 ? '"' : "'";
					i++;
					valStart = i;
					const closeQ = html.indexOf(quote, i);
					valEnd = closeQ < 0 ? n : closeQ;
					aValue = html.slice(valStart, valEnd);
					i = closeQ < 0 ? n : closeQ + 1;
				} else {
					valStart = i;
					while (i < n) {
						const vc = html.charCodeAt(i);
						if (isWsCode(vc) || vc === 62) break;
						i++;
					}
					valEnd = i;
					aValue = html.slice(valStart, valEnd);
				}
			}
			// A valueless attribute ends before the whitespace separating it from the next attribute.
			attrs.push({ name: aName.toLowerCase(), value: decodeHtmlEntities(aValue), start: aStart, end: valStart === undefined ? aNameEnd : i, nameStart: aStart, nameEnd: aNameEnd, valStart, valEnd, quote });
		}

		const openEnd = i;
		const isVoid = VOID_TAGS.has(tag);
		const parent = stack[stack.length - 1];
		const nodeId = `n${nodes.length}`;
		const node: HtmlNode = {
			nodeId,
			tag,
			...(parent ? { parentId: parent.nodeId } : {}),
			start: openStart,
			end: openEnd,
			openStart,
			openEnd,
			openInsert,
			selfClosing,
			void: isVoid,
			lineStart: lineAt(lineStarts, openStart),
			lineEnd: lineAt(lineStarts, Math.max(openStart, openEnd - 1)),
			attrs,
			children: [],
			textPreview: "",
		};
		nodes.push(node);
		byId.set(nodeId, node);
		if (parent) parent.children.push(node);
		else roots.push(node);

		if (isVoid || selfClosing) continue;

		// Raw-text elements (<script>, <style>, <textarea>, <title>): jump straight to matching closing tag.
		// HTML5 closes a raw-text element on `</tag` followed by whitespace, `/`, or `>`.
		if (RAW_TAGS.has(tag)) {
			const re = new RegExp(`</${tag}(?=[\\s/>]|$)`, "gi");
			re.lastIndex = i;
			const m = re.exec(html);
			if (m) {
				const gt = html.indexOf(">", m.index + m[0].length);
				const closeEnd = gt < 0 ? n : gt + 1;
				closeNode(node, m.index, closeEnd);
				i = closeEnd;
			} else {
				closeNode(node, n, n);
				i = n;
			}
			continue;
		}

		stack.push(node);
		open.set(tag, (open.get(tag) ?? 0) + 1);
	}

	while (stack.length) closeNode(stack.pop()!);
	return { roots, nodes, byId, lineStarts };
}

/** Builds a readable CSS selector for a parsed node (e.g. `header > h1.hero` or `#cta`). */
export function selectorOf(node: HtmlNode, byId: Map<string, HtmlNode>): string {
	const parts: string[] = [];
	let cur: HtmlNode | undefined = node;
	while (cur && parts.length < 4) {
		const idAttr = cur.attrs.find((a) => a.name === "id")?.value.trim();
		if (idAttr && /^[A-Za-z_][\w-]*$/.test(idAttr)) {
			parts.unshift(`#${idAttr}`);
			break;
		}
		const cls = (cur.attrs.find((a) => a.name === "class")?.value ?? "")
			.trim()
			.split(/\s+/)
			.filter((c) => /^[A-Za-z_][\w-]*$/.test(c))
			.slice(0, 2);
		let part = cls.length ? `${cur.tag}.${cls.join(".")}` : cur.tag;
		const parent = cur.parentId ? byId.get(cur.parentId) : undefined;
		if (parent) {
			const sameTag = parent.children.filter((c) => c.tag === cur!.tag);
			if (sameTag.length > 1 && !cls.length) part += `:nth-of-type(${sameTag.indexOf(cur) + 1})`;
		}
		parts.unshift(part);
		if (cur.tag === "body" || cur.tag === "html") break;
		cur = parent;
	}
	return parts.join(" > ");
}

export interface CssTokenUpdate {
	name: string;
	value: string;
}

export interface PatchCssTokensResult {
	css: string;
	changed: boolean;
	updated: number;
	added: number;
}

export interface PatchHtmlTokensResult {
	html: string;
	changed: boolean;
	updated: number;
	added: number;
}

interface CssRootBlock {
	openBrace: number;
	closeBrace: number;
}

interface CssRuleBlock extends CssRootBlock {
	selector: string;
}

function skipCssComment(css: string, i: number): number {
	const close = css.indexOf("*/", i + 2);
	return close < 0 ? css.length : close + 2;
}

function skipCssString(css: string, i: number): number {
	const quote = css.charCodeAt(i);
	let j = i + 1;
	while (j < css.length) {
		const ch = css.charCodeAt(j);
		if (ch === 92) {
			j += 2;
			continue;
		}
		if (ch === quote) return j + 1;
		j++;
	}
	return css.length;
}

function stripCssComments(text: string): string {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const ch = text.charCodeAt(i);
		if (ch === 92 && i + 1 < text.length) {
			out += text.slice(i, i + 2);
			i += 2;
			continue;
		}
		if (ch === 47 && text.charCodeAt(i + 1) === 42) {
			i = skipCssComment(text, i);
			continue;
		}
		if (ch === 34 || ch === 39) {
			const end = skipCssString(text, i);
			out += text.slice(i, end);
			i = end;
			continue;
		}
		out += text[i++];
	}
	return out;
}

function splitSelectorList(selector: string): string[] {
	const parts: string[] = [];
	let start = 0;
	let parens = 0;
	let brackets = 0;
	let i = 0;
	while (i < selector.length) {
		const ch = selector.charCodeAt(i);
		if (ch === 92) {
			i += 2;
			continue;
		}
		if (ch === 34 || ch === 39) {
			i = skipCssString(selector, i);
			continue;
		}
		if (ch === 40) parens++;
		else if (ch === 41 && parens > 0) parens--;
		else if (ch === 91) brackets++;
		else if (ch === 93 && brackets > 0) brackets--;
		else if (ch === 44 && parens === 0 && brackets === 0) {
			parts.push(selector.slice(start, i).trim());
			start = i + 1;
		}
		i++;
	}
	parts.push(selector.slice(start).trim());
	return parts;
}

const isBareRootSelector = (sel: string): boolean => /^(?::root|html)$/i.test(sel.trim());

/** Finds all top-level CSS rule blocks (including `@` blocks like `@media`). */
function findTopLevelRules(css: string): CssRuleBlock[] {
	const rules: CssRuleBlock[] = [];
	const n = css.length;
	let i = 0;
	let ruleStart = 0;
	while (i < n) {
		const ch = css.charCodeAt(i);
		if (ch === 92) {
			i += 2;
			continue;
		}
		if (ch === 47 && css.charCodeAt(i + 1) === 42) {
			i = skipCssComment(css, i);
			continue;
		}
		if (ch === 34 || ch === 39) {
			i = skipCssString(css, i);
			continue;
		}
		if (ch === 59) {
			ruleStart = i + 1;
			i++;
			continue;
		}
		if (ch === 123) {
			const openBrace = i;
			const selector = stripCssComments(css.slice(ruleStart, openBrace)).trim();
			let depth = 1;
			i++;
			while (i < n && depth > 0) {
				const c = css.charCodeAt(i);
				if (c === 92) {
					i += 2;
					continue;
				}
				if (c === 47 && css.charCodeAt(i + 1) === 42) {
					i = skipCssComment(css, i);
					continue;
				}
				if (c === 34 || c === 39) {
					i = skipCssString(css, i);
					continue;
				}
				if (c === 123) depth++;
				else if (c === 125) depth--;
				if (depth > 0) i++;
			}
			const closeBrace = i;
			if (depth === 0) {
				if (selector) rules.push({ selector, openBrace, closeBrace });
				i++;
				ruleStart = i;
			}
			continue;
		}
		i++;
	}
	return rules;
}

/** Finds top-level CSS rule blocks whose selector list includes `:root` or `html`. */
function findRootBlocks(css: string): CssRootBlock[] {
	const blocks: CssRootBlock[] = [];
	for (const rule of findTopLevelRules(css)) {
		if (rule.selector.startsWith("@")) continue;
		if (splitSelectorList(rule.selector).some(isBareRootSelector)) {
			blocks.push({ openBrace: rule.openBrace, closeBrace: rule.closeBrace });
		}
	}
	return blocks;
}

function extractBlockTokens(
	css: string,
	blocks: ReadonlyArray<CssRootBlock>,
	lineStarts: number[],
	file?: string,
	mode?: string,
): DesignToken[] {
	const tokens: DesignToken[] = [];
	const seen = new Set<string>();
	for (const block of blocks) {
		let i = block.openBrace + 1;
		while (i < block.closeBrace) {
			const ch = css.charCodeAt(i);
			if (isWsCode(ch) || ch === 59) {
				i++;
				continue;
			}
			if (ch === 47 && css.charCodeAt(i + 1) === 42) {
				i = skipCssComment(css, i);
				continue;
			}
			const declStart = i;
			let colonAt = -1;
			let parens = 0;
			let nested = false;
			while (i < block.closeBrace) {
				const c = css.charCodeAt(i);
				if (c === 92) {
					i += 2;
					continue;
				}
				if (c === 47 && css.charCodeAt(i + 1) === 42) {
					i = skipCssComment(css, i);
					continue;
				}
				if (c === 34 || c === 39) {
					i = skipCssString(css, i);
					continue;
				}
				if (c === 123) {
					const maybeProp = colonAt >= 0 ? stripCssComments(css.slice(declStart, colonAt)).trim() : "";
					if (colonAt < 0 || !/^--[A-Za-z0-9_-]+$/.test(maybeProp)) {
						// Skip nested CSS rule / at-rule block inside this rule.
						let depth = 1;
						i++;
						while (i < block.closeBrace && depth > 0) {
							const nc = css.charCodeAt(i);
							if (nc === 92) {
								i += 2;
								continue;
							}
							if (nc === 47 && css.charCodeAt(i + 1) === 42) {
								i = skipCssComment(css, i);
								continue;
							}
							if (nc === 34 || nc === 39) {
								i = skipCssString(css, i);
								continue;
							}
							if (nc === 123) depth++;
							else if (nc === 125) depth--;
							i++;
						}
						nested = true;
						break;
					}
				}
				if (c === 40) parens++;
				else if (c === 41 && parens > 0) parens--;
				else if (c === 58 && colonAt < 0 && parens === 0) colonAt = i;
				else if (c === 59 && parens === 0) break;
				i++;
			}
			if (nested) continue;
			const declEnd = i;
			if (i < block.closeBrace && css.charCodeAt(i) === 59) i++;
			if (colonAt < 0) continue;
			const name = stripCssComments(css.slice(declStart, colonAt)).trim();
			if (!/^--[A-Za-z0-9_-]+$/.test(name) || seen.has(name)) continue;
			// Find exact value span (excluding leading/trailing whitespace and trailing CSS comments).
			let vs = colonAt + 1;
			while (vs < declEnd) {
				if (isWsCode(css.charCodeAt(vs))) {
					vs++;
					continue;
				}
				if (css.charCodeAt(vs) === 47 && css.charCodeAt(vs + 1) === 42) {
					vs = skipCssComment(css, vs);
					continue;
				}
				break;
			}
			let ve = declEnd;
			while (ve > vs) {
				if (isWsCode(css.charCodeAt(ve - 1))) {
					ve--;
					continue;
				}
				if (ve - 2 >= vs && css.charCodeAt(ve - 2) === 42 && css.charCodeAt(ve - 1) === 47) {
					const open = css.lastIndexOf("/*", ve - 2);
					if (open >= vs) {
						ve = open;
						continue;
					}
				}
				break;
			}
			const value = css.slice(vs, ve).trim();
			if (!value) continue;
			seen.add(name);
			tokens.push({
				name,
				value,
				valueStart: vs,
				valueEnd: ve,
				line: lineAt(lineStarts, vs),
				...(file ? { file } : {}),
				...(mode ? { mode } : {}),
			});
		}
	}
	return tokens;
}

/** Extracts `:root` / `html` CSS custom properties (`--name: value;`) from a CSS stylesheet string. */
export function extractCssTokens(css: string, file?: string): DesignToken[] {
	return extractBlockTokens(css, findRootBlocks(css), buildLineIndex(css), file);
}

const DEFAULT_TOKEN_MODE: DesignTokenMode = {
	id: "default",
	label: "Default",
	apply: { kind: "default" },
	selector: ":root",
};

const ATTR_MODE_RE =
	/^(?:(?::root|html))?\[\s*(data-theme|data-mode|data-color-scheme)\s*=\s*(?:"([^"\]\r\n{}]+)"|'([^'\]\r\n{}]+)'|([A-Za-z0-9_-]+))(?:\s+[is])?\s*\]$/i;
const CLASS_MODE_RE = /^(?:(?::root|html))?\.(dark|light)$/i;
const MEDIA_SCHEME_RE = /^@media(?:\s+(?:all|screen)\s+and)?\s*\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)$/i;

function slugifyModeId(raw: string): string {
	return raw
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

function formatModeLabel(id: string): string {
	if (id === "default") return "Default";
	return id
		.split(/[-_\s]+/)
		.filter(Boolean)
		.map((w) => w[0].toUpperCase() + w.slice(1))
		.join(" ");
}

function parseModeSelectorItem(raw: string): DesignTokenMode | null {
	const sel = raw.trim();
	const attrMatch = ATTR_MODE_RE.exec(sel);
	if (attrMatch) {
		const attrName = attrMatch[1].toLowerCase();
		const value = (attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? "").trim();
		const id = slugifyModeId(value);
		if (!value || !id) return null;
		return {
			id,
			label: formatModeLabel(id),
			apply: { kind: "attr", name: attrName, value },
			selector: `[${attrName}="${value}"]`,
		};
	}
	const classMatch = CLASS_MODE_RE.exec(sel);
	if (classMatch) {
		const cls = classMatch[1];
		if (cls !== "dark" && cls !== "light") return null;
		return {
			id: cls,
			label: formatModeLabel(cls),
			apply: { kind: "class", name: cls },
			selector: `.${cls}`,
		};
	}
	return null;
}

function parseMediaColorScheme(raw: string): "dark" | "light" | null {
	const m = MEDIA_SCHEME_RE.exec(raw.trim());
	if (!m) return null;
	return m[1].toLowerCase() === "light" ? "light" : "dark";
}

interface ModeAccumulatorEntry {
	mode: DesignTokenMode;
	tokens: DesignToken[];
	seen: Set<string>;
}

function createModeMap(): Map<string, ModeAccumulatorEntry> {
	const map = new Map<string, ModeAccumulatorEntry>();
	map.set("default", { mode: DEFAULT_TOKEN_MODE, tokens: [], seen: new Set() });
	return map;
}

function mergeModeEntry(
	map: Map<string, ModeAccumulatorEntry>,
	mode: DesignTokenMode,
	tokens: ReadonlyArray<DesignToken>,
): void {
	if (mode.id === "default") {
		const def = map.get("default")!;
		for (const t of tokens) {
			if (def.seen.has(t.name)) continue;
			def.seen.add(t.name);
			def.tokens.push(t.mode === "default" ? t : { ...t, mode: "default" });
		}
		return;
	}
	if (!tokens.length) return;
	const incomingExplicit = mode.apply.kind !== "media";
	const existing = map.get(mode.id);
	if (!existing) {
		const seen = new Set<string>();
		const list: DesignToken[] = [];
		for (const t of tokens) {
			if (seen.has(t.name)) continue;
			seen.add(t.name);
			list.push(t.mode === mode.id ? t : { ...t, mode: mode.id });
		}
		map.set(mode.id, { mode, tokens: list, seen });
		return;
	}
	const existingExplicit = existing.mode.apply.kind !== "media";
	if (incomingExplicit && !existingExplicit) {
		// Explicit class/attr selector supersedes `@media` as primary while preserving missing `@media` tokens.
		existing.mode = mode;
		const seen = new Set<string>();
		const merged: DesignToken[] = [];
		for (const t of tokens) {
			if (seen.has(t.name)) continue;
			seen.add(t.name);
			merged.push(t.mode === mode.id ? t : { ...t, mode: mode.id });
		}
		for (const t of existing.tokens) {
			if (seen.has(t.name)) continue;
			seen.add(t.name);
			merged.push(t.mode === mode.id ? t : { ...t, mode: mode.id });
		}
		existing.tokens = merged;
		existing.seen = seen;
		return;
	}
	// Keep existing primary selector (explicit beats media, earlier explicit beats later explicit) and merge missing tokens.
	for (const t of tokens) {
		if (existing.seen.has(t.name)) continue;
		existing.seen.add(t.name);
		existing.tokens.push(t.mode === mode.id ? t : { ...t, mode: mode.id });
	}
}

function finalizeModeMap(map: Map<string, ModeAccumulatorEntry>): DesignModesResult {
	const modes: DesignTokenMode[] = [];
	const tokensByMode: Record<string, DesignToken[]> = {};
	for (const entry of map.values()) {
		modes.push(entry.mode);
		tokensByMode[entry.mode.id] = entry.tokens;
	}
	return { modes, tokensByMode };
}

/**
 * Extracts `:root` (`"default"`) and top-level theme mode override custom properties (`[data-theme]`,
 * `[data-mode]`, `[data-color-scheme]`, `.dark`/`.light`, `@media (prefers-color-scheme: ...)`)
 * from a CSS stylesheet string.
 */
export function extractCssModes(css: string, file?: string): DesignModesResult {
	const lineStarts = buildLineIndex(css);
	const rules = findTopLevelRules(css);
	const modeMap = createModeMap();

	for (const rule of rules) {
		if (rule.selector.startsWith("@")) {
			const scheme = parseMediaColorScheme(rule.selector);
			if (!scheme) continue;
			const innerOffset = rule.openBrace + 1;
			const innerCss = css.slice(innerOffset, rule.closeBrace);
			const innerRoots = findRootBlocks(innerCss).map((b) => ({
				openBrace: innerOffset + b.openBrace,
				closeBrace: innerOffset + b.closeBrace,
			}));
			if (!innerRoots.length) continue;
			const tokens = extractBlockTokens(css, innerRoots, lineStarts, file, scheme);
			if (!tokens.length) continue;
			mergeModeEntry(
				modeMap,
				{
					id: scheme,
					label: formatModeLabel(scheme),
					apply: { kind: "media", scheme },
					selector: `@media (prefers-color-scheme: ${scheme})`,
				},
				tokens,
			);
			continue;
		}

		const items = splitSelectorList(rule.selector);
		if (items.some(isBareRootSelector)) {
			const tokens = extractBlockTokens(css, [{ openBrace: rule.openBrace, closeBrace: rule.closeBrace }], lineStarts, file, "default");
			mergeModeEntry(modeMap, DEFAULT_TOKEN_MODE, tokens);
			continue;
		}

		const matchedById = new Map<string, DesignTokenMode>();
		for (const item of items) {
			const parsedMode = parseModeSelectorItem(item);
			if (parsedMode && !matchedById.has(parsedMode.id)) matchedById.set(parsedMode.id, parsedMode);
		}
		if (!matchedById.size) continue;

		const rawTokens = extractBlockTokens(css, [{ openBrace: rule.openBrace, closeBrace: rule.closeBrace }], lineStarts, file);
		if (!rawTokens.length) continue;
		for (const mode of matchedById.values()) {
			mergeModeEntry(
				modeMap,
				mode,
				rawTokens.map((t) => ({ ...t, mode: mode.id })),
			);
		}
	}

	return finalizeModeMap(modeMap);
}

/**
 * Extracts `:root` (`"default"`) and top-level theme mode override custom properties across all
 * `<style>` blocks in an HTML document.
 */
export function extractHtmlModes(html: string, preParsed?: ParsedHtml): DesignModesResult {
	const parsed = preParsed ?? parseHtmlSource(html);
	const lineStarts = parsed.lineStarts ?? buildLineIndex(html);
	const modeMap = createModeMap();
	for (const node of parsed.nodes) {
		if (node.tag !== "style" || node.closeStart === undefined) continue;
		const cssStart = node.openEnd;
		const css = html.slice(cssStart, node.closeStart);
		const extracted = extractCssModes(css);
		for (const mode of extracted.modes) {
			const shifted = (extracted.tokensByMode[mode.id] ?? []).map((tok) => {
				const valueStart = cssStart + tok.valueStart;
				const valueEnd = cssStart + tok.valueEnd;
				return { ...tok, valueStart, valueEnd, line: lineAt(lineStarts, valueStart) };
			});
			mergeModeEntry(modeMap, mode, shifted);
		}
	}
	return finalizeModeMap(modeMap);
}

/**
 * Inspects `<html class="...">` and `<html data-theme/data-mode/data-color-scheme="...">` to detect
 * which extracted theme mode is active by default (falling back to `"default"`).
 */
export function detectInitialHtmlMode(html: string, modes: ReadonlyArray<DesignTokenMode>): string {
	const parsed = parseHtmlSource(html);
	const htmlNode = parsed.nodes.find((n) => n.tag === "html");
	if (!htmlNode) return "default";
	const attrValues = new Map<string, string>();
	for (const attr of htmlNode.attrs) {
		if (attr.name === "data-theme" || attr.name === "data-mode" || attr.name === "data-color-scheme") {
			attrValues.set(attr.name, attr.value.trim());
		}
	}
	for (const mode of modes) {
		if (mode.apply.kind === "attr" && attrValues.get(mode.apply.name) === mode.apply.value) {
			return mode.id;
		}
	}
	const classList = new Set(
		(htmlNode.attrs.find((a) => a.name === "class")?.value ?? "")
			.trim()
			.split(/\s+/)
			.filter(Boolean),
	);
	for (const mode of modes) {
		if (mode.apply.kind === "class" && classList.has(mode.apply.name)) {
			return mode.id;
		}
	}
	return "default";
}

function cleanTokenUpdates(updates: ReadonlyArray<CssTokenUpdate>): Array<[string, string]> {
	const map = new Map<string, string>();
	for (const u of updates) {
		const name = u.name.trim();
		if (!/^--[A-Za-z0-9_-]+$/.test(name)) continue;
		const cleanVal = u.value.replace(/[;{}<>]/g, "").trim();
		if (!cleanVal) continue;
		map.set(name, cleanVal);
	}
	return [...map.entries()];
}

function applyTextEdits(source: string, edits: Array<{ start: number; end: number; text: string }>): string {
	if (!edits.length) return source;
	const sorted = edits.slice().sort((a, b) => b.start - a.start || b.end - a.end);
	let out = source;
	for (const e of sorted) out = out.slice(0, e.start) + e.text + out.slice(e.end);
	return out;
}

function formatRootBlockAppend(css: string, block: CssRootBlock, added: Array<[string, string]>): { start: number; end: number; text: string } {
	const body = css.slice(block.openBrace + 1, block.closeBrace);
	const multiline = body.includes("\n") || body.trim().length === 0;
	const declIndent = /\n([ \t]+)--[A-Za-z0-9_-]/.exec(body)?.[1] ?? "  ";
	const lastNl = body.lastIndexOf("\n");
	const closeIndent = lastNl >= 0 && /^[ \t]*$/.test(body.slice(lastNl + 1)) ? body.slice(lastNl + 1) : "";
	// Check whether the last meaningful character before `}` is missing a semicolon.
	const trimmedRight = stripCssComments(body).trimEnd();
	const needsSemi = trimmedRight.length > 0 && !trimmedRight.endsWith(";");

	if (!multiline) {
		const prefix = needsSemi ? "; " : body.endsWith(" ") ? "" : " ";
		const lines = added.map(([n, v]) => `${n}: ${v};`).join(" ");
		return { start: block.closeBrace, end: block.closeBrace, text: `${prefix}${lines} ` };
	}

	// Trim trailing whitespace right before `}` so inserted lines align cleanly.
	let insertAt = block.closeBrace;
	while (insertAt > block.openBrace + 1 && isWsCode(css.charCodeAt(insertAt - 1))) insertAt--;
	const hasContent = insertAt > block.openBrace + 1;
	const semi = hasContent && needsSemi ? ";" : "";
	const lines = added.map(([n, v]) => `${declIndent}${n}: ${v};`).join("\n");
	const text = `${semi}\n${lines}\n${closeIndent}`;
	return { start: insertAt, end: block.closeBrace, text };
}

function formatNewRootBlock(added: Array<[string, string]>, indent = "  "): string {
	const lines = added.map(([n, v]) => `${indent}${n}: ${v};`).join("\n");
	return `:root {\n${lines}\n}`;
}

function formatNewModeBlock(modeSelector: string, added: Array<[string, string]>, indent = "  "): string {
	if (/^@media\b/i.test(modeSelector)) {
		const lines = added.map(([n, v]) => `${indent}${indent}${n}: ${v};`).join("\n");
		return `${modeSelector} {\n${indent}:root {\n${lines}\n${indent}}\n}`;
	}
	const lines = added.map(([n, v]) => `${indent}${n}: ${v};`).join("\n");
	return `${modeSelector} {\n${lines}\n}`;
}

function normalizeSelectorText(sel: string): string {
	return sel.trim().replace(/\s+/g, " ");
}

function isValidModeSelector(sel: string): boolean {
	return Boolean(sel) && !/[{};<>\r\n]/.test(sel);
}

/** Finds top-level CSS blocks (or inner `:root`/`html` blocks for `@media`) matching `modeSelector`. */
function findModeBlocks(css: string, modeSelector: string): CssRootBlock[] {
	const sel = modeSelector.trim();
	const targetMedia = parseMediaColorScheme(sel);
	const targetMode = targetMedia ? null : parseModeSelectorItem(sel);
	const normalizedTarget = normalizeSelectorText(sel);
	const isMediaTarget = targetMedia !== null || /^@media\b/i.test(sel);
	const blocks: CssRootBlock[] = [];

	for (const rule of findTopLevelRules(css)) {
		if (isMediaTarget) {
			if (!/^@media\b/i.test(rule.selector)) continue;
			const matched = targetMedia
				? parseMediaColorScheme(rule.selector) === targetMedia
				: normalizeSelectorText(rule.selector).toLowerCase() === normalizedTarget.toLowerCase();
			if (!matched) continue;
			const innerOffset = rule.openBrace + 1;
			const innerCss = css.slice(innerOffset, rule.closeBrace);
			for (const b of findRootBlocks(innerCss)) {
				blocks.push({ openBrace: innerOffset + b.openBrace, closeBrace: innerOffset + b.closeBrace });
			}
			continue;
		}
		if (rule.selector.startsWith("@")) continue;
		const items = splitSelectorList(rule.selector);
		if (items.some(isBareRootSelector)) continue;
		const matched = targetMode
			? items.some((item) => parseModeSelectorItem(item)?.selector === targetMode.selector)
			: items.some((item) => normalizeSelectorText(item) === normalizedTarget);
		if (matched) blocks.push({ openBrace: rule.openBrace, closeBrace: rule.closeBrace });
	}

	return blocks;
}

function findCssRuleInsertOffset(css: string): number {
	// Place new `:root` after leading `@charset` / `@import` statements so CSS stays valid.
	let i = 0;
	let afterAt = 0;
	while (i < css.length) {
		while (i < css.length && isWsCode(css.charCodeAt(i))) i++;
		if (css.charCodeAt(i) === 47 && css.charCodeAt(i + 1) === 42) {
			i = skipCssComment(css, i);
			continue;
		}
		if (/^@(?:charset|import)\b/i.test(css.slice(i))) {
			while (i < css.length) {
				const c = css.charCodeAt(i);
				if (c === 34 || c === 39) {
					i = skipCssString(css, i);
					continue;
				}
				i++;
				if (c === 59) break;
			}
			afterAt = i;
			continue;
		}
		break;
	}
	return afterAt;
}

function replaceTokenValue(
	source: string,
	tokens: ReadonlyArray<DesignToken>,
	name: string,
	value: string,
): { text: string; changed: boolean } {
	if (!/^--[A-Za-z0-9_-]+$/.test(name)) return { text: source, changed: false };
	const cleanVal = value.replace(/[;{}<>]/g, "").trim();
	if (!cleanVal) return { text: source, changed: false };
	const token = tokens.find((t) => t.name === name);
	if (!token || token.value === cleanVal) return { text: source, changed: false };
	return { text: source.slice(0, token.valueStart) + cleanVal + source.slice(token.valueEnd), changed: true };
}

/** Surgically updates a single `:root` / `html` custom property inside a standalone CSS stylesheet. */
export function patchCssToken(css: string, name: string, value: string): { css: string; changed: boolean } {
	const res = replaceTokenValue(css, extractCssTokens(css), name, value);
	return { css: res.text, changed: res.changed };
}

/**
 * Atomically updates existing `:root` / `html` custom properties and adds missing ones inside a
 * standalone CSS stylesheet, creating a `:root` block when none exists.
 */
export function patchCssTokens(css: string, updates: ReadonlyArray<CssTokenUpdate>): PatchCssTokensResult {
	const clean = cleanTokenUpdates(updates);
	if (!clean.length) return { css, changed: false, updated: 0, added: 0 };
	const existing = new Map(extractCssTokens(css).map((t) => [t.name, t]));
	const edits: Array<{ start: number; end: number; text: string }> = [];
	const toAdd: Array<[string, string]> = [];
	let updated = 0;

	for (const [name, value] of clean) {
		const hit = existing.get(name);
		if (hit) {
			if (hit.value !== value) {
				edits.push({ start: hit.valueStart, end: hit.valueEnd, text: value });
				updated++;
			}
		} else {
			toAdd.push([name, value]);
		}
	}

	if (toAdd.length) {
		const rootBlocks = findRootBlocks(css);
		if (rootBlocks.length) {
			edits.push(formatRootBlockAppend(css, rootBlocks[0], toAdd));
		} else {
			const at = findCssRuleInsertOffset(css);
			const block = formatNewRootBlock(toAdd);
			const before = at > 0 ? "\n\n" : "";
			const rest = css.slice(at);
			const after = rest.trim().length > 0 ? "\n\n" : "\n";
			let end = at;
			while (end < css.length && isWsCode(css.charCodeAt(end))) end++;
			edits.push({ start: at, end, text: `${before}${block}${after}` });
		}
	}

	if (!edits.length) return { css, changed: false, updated: 0, added: 0 };
	return { css: applyTextEdits(css, edits), changed: true, updated, added: toAdd.length };
}

/**
 * Atomically updates existing `:root` / `html` custom properties and adds missing ones inside an
 * HTML document's `<style>` block (creating `:root` or `<style>` inside `<head>` when missing).
 */
export function patchHtmlTokens(html: string, updates: ReadonlyArray<CssTokenUpdate>): PatchHtmlTokensResult {
	const clean = cleanTokenUpdates(updates);
	if (!clean.length) return { html, changed: false, updated: 0, added: 0 };
	const parsed = parseHtmlSource(html);
	const existing = new Map(extractTokens(html, parsed).map((t) => [t.name, t]));
	const edits: Array<{ start: number; end: number; text: string }> = [];
	const toAdd: Array<[string, string]> = [];
	let updated = 0;

	for (const [name, value] of clean) {
		const hit = existing.get(name);
		if (hit) {
			if (hit.value !== value) {
				edits.push({ start: hit.valueStart, end: hit.valueEnd, text: value });
				updated++;
			}
		} else {
			toAdd.push([name, value]);
		}
	}

	if (toAdd.length) {
		const styleNodes = parsed.nodes.filter((n) => n.tag === "style" && n.closeStart !== undefined);
		let appended = false;
		for (const styleNode of styleNodes) {
			const cssStart = styleNode.openEnd;
			const css = html.slice(cssStart, styleNode.closeStart!);
			const rootBlocks = findRootBlocks(css);
			if (rootBlocks.length) {
				const edit = formatRootBlockAppend(css, rootBlocks[0], toAdd);
				edits.push({ start: cssStart + edit.start, end: cssStart + edit.end, text: edit.text });
				appended = true;
				break;
			}
		}
		if (!appended && styleNodes.length) {
			const styleNode = styleNodes[0];
			const cssStart = styleNode.openEnd;
			const cssEnd = styleNode.closeStart!;
			const css = html.slice(cssStart, cssEnd);
			const block = formatNewRootBlock(toAdd);
			const lead = css.trim().length > 0 ? (css.endsWith("\n") ? "\n" : "\n\n") : "\n";
			edits.push({ start: cssEnd, end: cssEnd, text: `${lead}${block}\n` });
			appended = true;
		}
		if (!appended) {
			const styleTag = `<style>\n${formatNewRootBlock(toAdd)}\n</style>`;
			const headNode = parsed.nodes.find((n) => n.tag === "head" && n.closeStart !== undefined);
			if (headNode) {
				const beforeClose = html.slice(headNode.openEnd, headNode.closeStart!);
				const prefix = beforeClose.length > 0 && !beforeClose.endsWith("\n") ? "\n" : "";
				edits.push({ start: headNode.closeStart!, end: headNode.closeStart!, text: `${prefix}${styleTag}\n` });
			} else {
				const htmlNode = parsed.nodes.find((n) => n.tag === "html");
				if (htmlNode) {
					edits.push({ start: htmlNode.openEnd, end: htmlNode.openEnd, text: `\n<head>\n${styleTag}\n</head>` });
				} else {
					edits.push({ start: 0, end: 0, text: `${styleTag}\n` });
				}
			}
		}
	}

	if (!edits.length) return { html, changed: false, updated: 0, added: 0 };
	return { html: applyTextEdits(html, edits), changed: true, updated, added: toAdd.length };
}

/**
 * Surgically updates or inserts a single custom property inside a theme mode rule block in a
 * standalone CSS stylesheet (delegating `:root` / empty modeSelector to `patchCssToken`).
 */
export function patchCssModeToken(
	css: string,
	modeSelector: string | undefined,
	name: string,
	value: string,
): { css: string; changed: boolean } {
	const sel = modeSelector?.trim() ?? "";
	if (!sel || sel === ":root") return patchCssToken(css, name, value);
	const res = patchCssModeTokens(css, sel, [{ name, value }]);
	return { css: res.css, changed: res.changed };
}

/**
 * Atomically updates existing custom properties and appends missing ones inside a matching theme
 * mode rule block (including `@media (prefers-color-scheme: ...)` `:root` blocks), appending a
 * clean new rule block when none exists.
 */
export function patchCssModeTokens(
	css: string,
	modeSelector: string | undefined,
	updates: ReadonlyArray<CssTokenUpdate>,
): PatchCssTokensResult {
	const sel = modeSelector?.trim() ?? "";
	if (!sel || sel === ":root") return patchCssTokens(css, updates);
	if (!isValidModeSelector(sel)) return { css, changed: false, updated: 0, added: 0 };
	const clean = cleanTokenUpdates(updates);
	if (!clean.length) return { css, changed: false, updated: 0, added: 0 };

	const modeBlocks = findModeBlocks(css, sel);
	const existing = new Map(extractBlockTokens(css, modeBlocks, buildLineIndex(css)).map((t) => [t.name, t]));
	const edits: Array<{ start: number; end: number; text: string }> = [];
	const toAdd: Array<[string, string]> = [];
	let updated = 0;

	for (const [name, value] of clean) {
		const hit = existing.get(name);
		if (hit) {
			if (hit.value !== value) {
				edits.push({ start: hit.valueStart, end: hit.valueEnd, text: value });
				updated++;
			}
		} else {
			toAdd.push([name, value]);
		}
	}

	if (toAdd.length) {
		if (modeBlocks.length) {
			edits.push(formatRootBlockAppend(css, modeBlocks[0], toAdd));
		} else {
			const block = formatNewModeBlock(sel, toAdd);
			const trimmedEnd = css.trimEnd();
			const text = trimmedEnd.length === 0 ? `${block}\n` : `\n\n${block}\n`;
			edits.push({ start: trimmedEnd.length, end: css.length, text });
		}
	}

	if (!edits.length) return { css, changed: false, updated: 0, added: 0 };
	return { css: applyTextEdits(css, edits), changed: true, updated, added: toAdd.length };
}

/**
 * Atomically updates existing custom properties and appends missing ones inside a matching theme
 * mode rule block in an HTML document's `<style>` tags (creating the mode block or `<style>` in
 * `<head>` when missing).
 */
export function patchHtmlModeTokens(
	html: string,
	modeSelector: string | undefined,
	updates: ReadonlyArray<CssTokenUpdate>,
): PatchHtmlTokensResult {
	const sel = modeSelector?.trim() ?? "";
	if (!sel || sel === ":root") return patchHtmlTokens(html, updates);
	if (!isValidModeSelector(sel)) return { html, changed: false, updated: 0, added: 0 };
	const clean = cleanTokenUpdates(updates);
	if (!clean.length) return { html, changed: false, updated: 0, added: 0 };

	const parsed = parseHtmlSource(html);
	const lineStarts = parsed.lineStarts ?? buildLineIndex(html);
	const styleNodes = parsed.nodes.filter((n) => n.tag === "style" && n.closeStart !== undefined);
	const existing = new Map<string, DesignToken>();
	let firstMatch: { cssStart: number; css: string; block: CssRootBlock } | undefined;

	for (const styleNode of styleNodes) {
		const cssStart = styleNode.openEnd;
		const css = html.slice(cssStart, styleNode.closeStart!);
		const blocks = findModeBlocks(css, sel);
		if (!blocks.length) continue;
		if (!firstMatch) firstMatch = { cssStart, css, block: blocks[0] };
		for (const tok of extractBlockTokens(css, blocks, lineStarts)) {
			if (existing.has(tok.name)) continue;
			const valueStart = cssStart + tok.valueStart;
			const valueEnd = cssStart + tok.valueEnd;
			existing.set(tok.name, { ...tok, valueStart, valueEnd, line: lineAt(lineStarts, valueStart) });
		}
	}

	const edits: Array<{ start: number; end: number; text: string }> = [];
	const toAdd: Array<[string, string]> = [];
	let updated = 0;

	for (const [name, value] of clean) {
		const hit = existing.get(name);
		if (hit) {
			if (hit.value !== value) {
				edits.push({ start: hit.valueStart, end: hit.valueEnd, text: value });
				updated++;
			}
		} else {
			toAdd.push([name, value]);
		}
	}

	if (toAdd.length) {
		if (firstMatch) {
			const edit = formatRootBlockAppend(firstMatch.css, firstMatch.block, toAdd);
			edits.push({ start: firstMatch.cssStart + edit.start, end: firstMatch.cssStart + edit.end, text: edit.text });
		} else if (styleNodes.length) {
			const styleNode = styleNodes[styleNodes.length - 1];
			const cssStart = styleNode.openEnd;
			const cssEnd = styleNode.closeStart!;
			const css = html.slice(cssStart, cssEnd);
			const block = formatNewModeBlock(sel, toAdd);
			const lastNl = css.lastIndexOf("\n");
			const closeIndent = lastNl >= 0 && /^[ \t]*$/.test(css.slice(lastNl + 1)) ? css.slice(lastNl + 1) : "";
			if (css.trim().length > 0) {
				const trimmedLen = css.trimEnd().length;
				edits.push({ start: cssStart + trimmedLen, end: cssEnd, text: `\n\n${block}\n${closeIndent}` });
			} else {
				edits.push({ start: cssStart, end: cssEnd, text: `\n${block}\n${closeIndent}` });
			}
		} else {
			const styleTag = `<style>\n${formatNewModeBlock(sel, toAdd)}\n</style>`;
			const headNode = parsed.nodes.find((n) => n.tag === "head" && n.closeStart !== undefined);
			if (headNode) {
				const beforeClose = html.slice(headNode.openEnd, headNode.closeStart!);
				const prefix = beforeClose.length > 0 && !beforeClose.endsWith("\n") ? "\n" : "";
				edits.push({ start: headNode.closeStart!, end: headNode.closeStart!, text: `${prefix}${styleTag}\n` });
			} else {
				const htmlNode = parsed.nodes.find((n) => n.tag === "html");
				if (htmlNode) {
					edits.push({ start: htmlNode.openEnd, end: htmlNode.openEnd, text: `\n<head>\n${styleTag}\n</head>` });
				} else {
					edits.push({ start: 0, end: 0, text: `${styleTag}\n` });
				}
			}
		}
	}

	if (!edits.length) return { html, changed: false, updated: 0, added: 0 };
	return { html: applyTextEdits(html, edits), changed: true, updated, added: toAdd.length };
}

/** Extracts `:root` / `html` CSS custom properties (`--name: value;`) from `<style>` blocks. */
export function extractTokens(html: string, preParsed?: ParsedHtml): DesignToken[] {
	const parsed = preParsed ?? parseHtmlSource(html);
	const lineStarts = parsed.lineStarts ?? buildLineIndex(html);
	const tokens: DesignToken[] = [];
	const seen = new Set<string>();
	for (const node of parsed.nodes) {
		if (node.tag !== "style" || node.closeStart === undefined) continue;
		const cssStart = node.openEnd;
		const css = html.slice(cssStart, node.closeStart);
		for (const tok of extractCssTokens(css)) {
			if (seen.has(tok.name)) continue;
			seen.add(tok.name);
			const valueStart = cssStart + tok.valueStart;
			const valueEnd = cssStart + tok.valueEnd;
			tokens.push({ ...tok, valueStart, valueEnd, line: lineAt(lineStarts, valueStart) });
		}
	}
	return tokens;
}

/** Reads `<meta name="pine-artboard" content="1080x1350" data-label="Flyer">` if present. */
export function extractArtboardMeta(html: string, preParsed?: ParsedHtml): DesignArtboardMeta {
	const parsed = preParsed ?? parseHtmlSource(html);
	for (const node of parsed.nodes) {
		if (node.tag !== "meta") continue;
		const name = node.attrs.find((a) => a.name === "name")?.value.trim().toLowerCase();
		if (name !== "pine-artboard") continue;
		const content = node.attrs.find((a) => a.name === "content")?.value.trim() ?? "";
		const m = /^(\d{2,4})\s*[x×]\s*(\d{2,4})$/i.exec(content);
		const label = node.attrs.find((a) => a.name === "data-label" || a.name === "title")?.value.trim() || undefined;
		if (m) return { width: Math.min(4096, Math.max(200, Number(m[1]))), height: Math.min(4096, Math.max(200, Number(m[2]))), ...(label ? { label } : {}) };
		return label ? { label } : {};
	}
	return {};
}

// ---- Relative path resolution & instrumentation ------------------------------------------------

const URL_ATTRS = new Set(["src", "href", "poster", "xlink:href", "action", "formaction"]);
const DANGEROUS_TAGS = new Set(["script", "object", "embed", "applet", "base"]);

function isDangerousUrl(raw: string, tag: string, attrName: string): boolean {
	// Decode numeric/named entities and strip ASCII control chars & whitespace (HTML5 URL parsing ignores them).
	const normalized = decodeHtmlEntities(raw).replace(/[\u0000-\u0020\u007f]+/g, "").toLowerCase();
	if (/^(?:javascript|vbscript):/.test(normalized)) return true;
	if (/^data:(?:text\/html|application\/xhtml|image\/svg\+xml)/i.test(normalized)) {
		// Allow inline SVG data URIs only on <img> (where browsers forbid script execution); block on iframe/a/form/etc.
		if (tag === "img" && attrName === "src" && /^data:image\/svg\+xml/i.test(normalized)) return false;
		return true;
	}
	return false;
}

/** Resolves a relative URL against a design file's POSIX path (e.g. `designs/flyer.html` + `../img/a.png` -> `img/a.png`). */
export function resolveRelativeAsset(baseFile: string, ref: string): string | undefined {
	const trimmed = ref.trim();
	if (!trimmed || /^(?:https?:|data:|blob:|mailto:|tel:|#|javascript:|vbscript:|\/\/)/i.test(trimmed)) return undefined;
	const cleanRef = trimmed.split(/[?#]/)[0];
	if (!cleanRef || cleanRef.startsWith("/")) return undefined;
	const dirParts = baseFile.replace(/\\/g, "/").split("/").slice(0, -1);
	for (const seg of cleanRef.replace(/\\/g, "/").split("/")) {
		if (!seg || seg === ".") continue;
		if (seg === "..") {
			if (!dirParts.length) return undefined;
			dirParts.pop();
		} else {
			dirParts.push(seg);
		}
	}
	return cleanDesignFile(dirParts.join("/"));
}

/** Collects every relative asset path referenced by an HTML document (`src`, `<link rel="stylesheet" href>`, CSS `url(...)`). */
export function collectRelativeAssets(html: string, baseFile: string): string[] {
	const found = new Set<string>();
	const parsed = parseHtmlSource(html);
	for (const node of parsed.nodes) {
		for (const attr of node.attrs) {
			if (attr.name === "src" || attr.name === "poster" || attr.name === "xlink:href") {
				const p = resolveRelativeAsset(baseFile, attr.value);
				if (p) found.add(p);
			} else if (attr.name === "href" && node.tag === "link") {
				const rel = node.attrs.find((a) => a.name === "rel")?.value.toLowerCase() ?? "";
				if (!rel || rel.includes("stylesheet") || rel.includes("icon")) {
					const p = resolveRelativeAsset(baseFile, attr.value);
					if (p) found.add(p);
				}
			} else if (attr.name === "style" && attr.value.includes("url(")) {
				for (const u of extractCssUrls(attr.value)) {
					const p = resolveRelativeAsset(baseFile, u);
					if (p) found.add(p);
				}
			}
		}
		if (node.tag === "style" && node.closeStart !== undefined) {
			const css = html.slice(node.openEnd, node.closeStart);
			for (const u of extractCssUrls(css)) {
				const p = resolveRelativeAsset(baseFile, u);
				if (p) found.add(p);
			}
		}
	}
	return [...found];
}

export function extractCssUrls(css: string): string[] {
	const urls: string[] = [];
	const re = /url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi;
	let m: RegExpExecArray | null;
	while ((m = re.exec(css))) if (m[2]) urls.push(m[2].trim());
	return urls;
}

export function rewriteCssUrls(css: string, baseFile: string, assetMap: Record<string, string>): string {
	return css.replace(/url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi, (full, q: string, raw: string) => {
		const resolved = resolveRelativeAsset(baseFile, raw);
		if (!resolved || !Object.hasOwn(assetMap, resolved)) return full;
		return `url(${q || '"'}${assetMap[resolved]}${q || '"'})`;
	});
}

export interface InstrumentedHtml {
	html: string;
	parsed: ParsedHtml;
	tokens: DesignToken[];
	meta: DesignArtboardMeta;
}

interface TextEdit {
	start: number;
	end: number;
	replace: string;
}

function applyEdits(src: string, edits: TextEdit[]): string {
	if (!edits.length) return src;
	const sorted = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
	const parts: string[] = [];
	let cursor = 0;
	for (let i = 0; i < sorted.length; i++) {
		const e = sorted[i];
		if (e.start < cursor) continue;
		if (e.start > cursor) parts.push(src.slice(cursor, e.start));
		if (e.replace) parts.push(e.replace);
		cursor = e.end;
	}
	if (cursor < src.length) parts.push(src.slice(cursor));
	return parts.join("");
}

/**
 * Prepares an HTML design document for rendering inside the sandboxed artboard frame:
 * - Injects ephemeral `data-pine-id="nX"` on every element for round-trip selection & patching.
 * - Strips `<script>` blocks, `on*` inline handlers, and `javascript:` URLs so untrusted design
 *   HTML never runs script inside the frame or spoofs postMessage events.
 * - Rewrites relative local asset URLs to `blob:`/`data:` URLs supplied in `assetMap`.
 */
export function instrumentHtml(html: string, opts: { baseFile?: string; assetMap?: Record<string, string>; stripScripts?: boolean } = {}): InstrumentedHtml {
	const parsed = parseHtmlSource(html);
	const tokens = extractTokens(html, parsed);
	const meta = extractArtboardMeta(html, parsed);
	const stripScripts = opts.stripScripts !== false;
	const assetMap = opts.assetMap ?? {};
	const hasAssets = Object.keys(assetMap).length > 0;
	const baseFile = opts.baseFile ?? "index.html";
	const edits: TextEdit[] = [];

	for (const node of parsed.nodes) {
		if (stripScripts && DANGEROUS_TAGS.has(node.tag)) {
			edits.push({ start: node.start, end: node.end, replace: "" });
			continue;
		}
		if (stripScripts && node.tag === "meta" && node.attrs.some((a) => a.name === "http-equiv" && decodeHtmlEntities(a.value).trim().toLowerCase() === "refresh")) {
			edits.push({ start: node.start, end: node.end, replace: "" });
			continue;
		}
		// Rewrite CSS url(...) inside <style> blocks.
		if (node.tag === "style" && node.closeStart !== undefined && hasAssets) {
			const css = html.slice(node.openEnd, node.closeStart);
			const next = rewriteCssUrls(css, baseFile, assetMap);
			if (next !== css) edits.push({ start: node.openEnd, end: node.closeStart, replace: next });
		}
		// Inspect attributes on this element.
		let hasPineId = false;
		for (const attr of node.attrs) {
			if (attr.name === "data-pine-id") {
				hasPineId = true;
				edits.push({ start: attr.start, end: attr.end, replace: `data-pine-id="${node.nodeId}"` });
				continue;
			}
			if (stripScripts && (attr.name.startsWith("on") || attr.name === "srcdoc")) {
				edits.push({ start: attr.start, end: attr.end, replace: "" });
				continue;
			}
			if (URL_ATTRS.has(attr.name)) {
				const val = attr.value.trim();
				if (stripScripts && isDangerousUrl(val, node.tag, attr.name)) {
					edits.push({ start: attr.start, end: attr.end, replace: `${attr.name}="#"` });
					continue;
				}
				if (hasAssets) {
					const resolved = resolveRelativeAsset(baseFile, val);
					if (resolved && Object.hasOwn(assetMap, resolved)) {
						edits.push({ start: attr.start, end: attr.end, replace: `${attr.name}="${escapeHtmlAttr(assetMap[resolved])}"` });
					}
				}
			} else if (attr.name === "style" && hasAssets && attr.value.includes("url(")) {
				const next = rewriteCssUrls(attr.value, baseFile, assetMap);
				if (next !== attr.value) edits.push({ start: attr.start, end: attr.end, replace: `style="${escapeHtmlAttr(next)}"` });
			}
		}
		if (!hasPineId && node.tag !== "html" && node.tag !== "head" && node.tag !== "meta" && node.tag !== "title" && node.tag !== "link" && node.tag !== "style" && node.tag !== "script" && node.tag !== "noscript") {
			edits.push({ start: node.openInsert, end: node.openInsert, replace: ` data-pine-id="${node.nodeId}"` });
		}
	}

	return { html: applyEdits(html, edits), parsed, tokens, meta };
}

// ---- Surgical HTML Source Patcher --------------------------------------------------------------

/** Parses an inline CSS `style="..."` string into ordered `[prop, value]` pairs, preserving `url(...)` / `rgb(...)`. */
export function parseInlineStyle(raw: string): Array<[string, string]> {
	const out = new Map<string, string>();
	let start = 0;
	let quote: string | undefined;
	let parens = 0;
	const push = (decl: string) => {
		const colon = decl.indexOf(":");
		if (colon < 1) return;
		const k = decl.slice(0, colon).trim().toLowerCase();
		const v = decl.slice(colon + 1).trim();
		if (k && v) out.set(k, v);
	};
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (quote) {
			if (ch === quote && raw[i - 1] !== "\\") quote = undefined;
		} else if (ch === '"' || ch === "'") quote = ch;
		else if (ch === "(") parens++;
		else if (ch === ")" && parens > 0) parens--;
		else if (ch === ";" && parens === 0) {
			push(raw.slice(start, i));
			start = i + 1;
		}
	}
	if (start < raw.length) push(raw.slice(start));
	return [...out];
}

function serializeInlineStyle(entries: Array<[string, string]>): string {
	return entries.map(([k, v]) => `${k}: ${v}`).join("; ");
}

const SAFE_ATTR_NAME = /^(?:id|class|href|src|alt|title|placeholder|target|type|value|name|width|height|role|aria-[a-z0-9-]+|data-[a-z0-9-]+)$/i;
const SAFE_CSS_PROP = /^(?:--[A-Za-z0-9_-]+|[a-z]+(?:-[a-z0-9]+)*)$/;

/**
 * Applies a single surgical direct-edit operation to an HTML source document, touching only the
 * exact byte/character range of the affected element, attribute, or CSS token.
 */
export function patchHtml(html: string, op: DesignPatchOp): { html: string; changed: boolean } {
	if (op.op === "setToken") {
		const modeSel = op.modeSelector?.trim();
		if (modeSel && modeSel !== ":root") {
			const res = patchHtmlModeTokens(html, modeSel, [{ name: op.name, value: op.value }]);
			return { html: res.html, changed: res.changed };
		}
		const res = replaceTokenValue(html, extractTokens(html), op.name, op.value);
		return { html: res.text, changed: res.changed };
	}

	const parsed = parseHtmlSource(html);
	const node = parsed.byId.get(op.nodeId);
	if (!node) return { html, changed: false };

	if (op.op === "setText") {
		if (node.void || node.selfClosing || node.closeStart === undefined) return { html, changed: false };
		const escaped = escapeHtmlText(op.text);
		const cur = html.slice(node.openEnd, node.closeStart);
		// Preserve leading/trailing whitespace indentation if the element wrapped text on lines.
		const lead = /^\s*\n\s*/.exec(cur)?.[0] ?? "";
		const trail = /\n\s*$/.exec(cur)?.[0] ?? "";
		const next = lead || trail ? `${lead}${escaped}${trail}` : escaped;
		if (cur === next) return { html, changed: false };
		return { html: html.slice(0, node.openEnd) + next + html.slice(node.closeStart), changed: true };
	}

	if (op.op === "setStyle") {
		const styleAttr = node.attrs.find((a) => a.name === "style");
		const entries = styleAttr ? parseInlineStyle(styleAttr.value) : [];
		for (const [rawKey, rawVal] of Object.entries(op.styles)) {
			const key = rawKey.trim().toLowerCase();
			if (!SAFE_CSS_PROP.test(key)) continue;
			const at = entries.findIndex(([k]) => k === key);
			const val = rawVal === null ? "" : rawVal.replace(/[;<>]/g, "").trim();
			if (!val) {
				if (at >= 0) entries.splice(at, 1);
			} else if (at >= 0) {
				entries[at] = [key, val];
			} else {
				entries.push([key, val]);
			}
		}
		const serialized = serializeInlineStyle(entries);
		if (styleAttr) {
			if (!serialized) {
				const start = styleAttr.start > 0 && html[styleAttr.start - 1] === " " ? styleAttr.start - 1 : styleAttr.start;
				return { html: html.slice(0, start) + html.slice(styleAttr.end), changed: true };
			}
			const nextAttr = `style="${escapeHtmlAttr(serialized)}"`;
			if (html.slice(styleAttr.start, styleAttr.end) === nextAttr) return { html, changed: false };
			return { html: html.slice(0, styleAttr.start) + nextAttr + html.slice(styleAttr.end), changed: true };
		}
		if (!serialized) return { html, changed: false };
		const insert = ` style="${escapeHtmlAttr(serialized)}"`;
		return { html: html.slice(0, node.openInsert) + insert + html.slice(node.openInsert), changed: true };
	}

	if (op.op === "setAttr") {
		const name = op.name.trim().toLowerCase();
		if (!SAFE_ATTR_NAME.test(name) || name.startsWith("on") || name === "data-pine-id") return { html, changed: false };
		const existing = node.attrs.find((a) => a.name === name);
		const val = op.value === null ? null : op.value.trim();
		if (val && URL_ATTRS.has(name) && /^\s*(?:javascript|vbscript):/i.test(val)) return { html, changed: false };
		if (val === null || val === "") {
			if (!existing) return { html, changed: false };
			const start = existing.start > 0 && html[existing.start - 1] === " " ? existing.start - 1 : existing.start;
			return { html: html.slice(0, start) + html.slice(existing.end), changed: true };
		}
		const nextAttr = `${name}="${escapeHtmlAttr(val)}"`;
		if (existing) {
			if (html.slice(existing.start, existing.end) === nextAttr) return { html, changed: false };
			return { html: html.slice(0, existing.start) + nextAttr + html.slice(existing.end), changed: true };
		}
		return { html: html.slice(0, node.openInsert) + ` ${nextAttr}` + html.slice(node.openInsert), changed: true };
	}

	if (op.op === "delete") {
		if (node.tag === "html" || node.tag === "head" || node.tag === "body") return { html, changed: false };
		let start = node.start;
		let end = node.end;
		// Clean up the line if the deleted node stood alone on it.
		const lineStart = html.lastIndexOf("\n", start - 1) + 1;
		const before = html.slice(lineStart, start);
		const afterEnd = html[end] === "\r" && html[end + 1] === "\n" ? end + 2 : html[end] === "\n" ? end + 1 : end;
		if (/^[ \t]*$/.test(before) && afterEnd > end) {
			start = lineStart;
			end = afterEnd;
		}
		return { html: html.slice(0, start) + html.slice(end), changed: true };
	}

	if (op.op === "duplicate") {
		if (node.tag === "html" || node.tag === "head" || node.tag === "body") return { html, changed: false };
		const snippet = html.slice(node.start, node.end);
		const lineStart = html.lastIndexOf("\n", node.start - 1) + 1;
		const indent = /^[ \t]*/.exec(html.slice(lineStart, node.start))?.[0] ?? "";
		return { html: html.slice(0, node.end) + `\n${indent}${snippet}` + html.slice(node.end), changed: true };
	}

	if (op.op === "move") {
		const parent = node.parentId ? parsed.byId.get(node.parentId) : undefined;
		const siblings = parent ? parent.children : parsed.roots;
		const idx = siblings.findIndex((s) => s.nodeId === node.nodeId);
		const otherIdx = op.direction === "up" ? idx - 1 : idx + 1;
		if (idx < 0 || otherIdx < 0 || otherIdx >= siblings.length) return { html, changed: false };
		const a = idx < otherIdx ? siblings[idx] : siblings[otherIdx];
		const b = idx < otherIdx ? siblings[otherIdx] : siblings[idx];
		const aText = html.slice(a.start, a.end);
		const bText = html.slice(b.start, b.end);
		const between = html.slice(a.end, b.start);
		return { html: html.slice(0, a.start) + bText + between + aText + html.slice(b.end), changed: true };
	}

	return { html, changed: false };
}

// ---- Conversation Chips & Zone Detection -------------------------------------------------------

const UTILITY_CLASS_RE =
	/^(?:flex|inline-flex|grid|inline-grid|block|inline-block|inline|hidden|contents|table|relative|absolute|fixed|sticky|static|w-|h-|size-|min-|max-|p[xytrbl]?-|m[xytrbl]?-|gap-|space-|text-|font-|leading-|tracking-|bg-|from-|via-|to-|border|divide-|rounded|shadow|opacity-|z-|top-|right-|bottom-|left-|inset-|items-|justify-|content-|self-|place-|col-|row-|overflow-|cursor-|select-|transition|duration-|ease-|delay-|scale-|translate-|rotate-|ring-|outline-|fill-|stroke-|sr-only|truncate|antialiased|pointer-events-|shrink|grow|basis-|order-|aspect-|object-|backdrop-|blur-|whitespace-|break-|align-|appearance-|accent-|caret-|scroll-|snap-|touch-|will-change-)/;

const NON_VISUAL_TAGS = new Set(["html", "head", "body", "style", "script", "meta", "link", "title", "noscript", "template"]);
const INLINE_WEAK_TAGS = new Set(["span", "strong", "em", "b", "i", "u", "s", "small", "sub", "sup", "mark", "code", "br", "wbr", "svg", "path", "g", "circle", "rect", "line", "polyline", "polygon", "defs", "use"]);

const isSemanticClass = (cls: string): boolean =>
	Boolean(cls) && !/[:/[\]!]/.test(cls) && !UTILITY_CLASS_RE.test(cls);

/** Picks a short, readable selector for a Design chip (`#hero-cta`, `.pricing-grid`, or `<button>`). */
export function shortDesignSelector(selector?: string, tag?: string, id?: string, classes?: ReadonlyArray<string>): string {
	const cleanId = id?.trim().replace(/^#/, "");
	if (cleanId) return `#${cleanId}`;
	if (classes?.length) {
		const hit = classes.find((c) => isSemanticClass(c.trim()));
		if (hit) return `.${hit.trim()}`;
	}
	const raw = selector?.trim() ?? "";
	if (raw) {
		const last = raw.split(/\s*>\s*|\s+/).filter(Boolean).pop() ?? raw;
		const idMatch = last.match(/#([A-Za-z_][\w-]*)/);
		if (idMatch) return `#${idMatch[1]}`;
		const classMatches = [...last.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]);
		const hit = classMatches.find((c) => isSemanticClass(c));
		if (hit) return `.${hit}`;
		const tagMatch = last.match(/^([a-z][a-z0-9-]*)/i);
		if (tagMatch) return `<${tagMatch[1].toLowerCase()}>`;
		if (last.length <= 40) return last;
	}
	const cleanTag = tag?.trim().toLowerCase();
	return cleanTag ? `<${cleanTag}>` : "";
}

const nodeAttr = (node: HtmlNode, name: string): string | undefined =>
	node.attrs.find((a) => a.name.toLowerCase() === name)?.value;

const nodeClasses = (node: HtmlNode): string[] =>
	(nodeAttr(node, "class") ?? "").split(/\s+/).map((c) => c.trim()).filter(Boolean);

/**
 * Resolves the narrowest meaningful HTML element enclosing an edited text snippet so a Design chip
 * can deep-link straight to the updated zone (`selector`, `lines`, `nodeId`).
 * Also resolves CSS-rule edits inside `<style>` when the rule targets an element's `#id` or `.class`.
 */
export function findEditedHtmlZone(
	html: string,
	snippet: string,
): { selector?: string; lines?: { start: number; end: number }; nodeId?: string } | undefined {
	if (!html || !snippet) return undefined;
	const needle = snippet.trim();
	if (!needle) return undefined;
	let pos = html.indexOf(snippet);
	let len = snippet.length;
	if (pos < 0) {
		pos = html.indexOf(needle);
		len = needle.length;
	}
	if (pos < 0) {
		const firstLine = needle.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length >= 4);
		if (!firstLine) return undefined;
		pos = html.indexOf(firstLine);
		len = firstLine.length;
	}
	if (pos < 0) return undefined;
	const endPos = pos + len;
	const parsed = parseHtmlSource(html);
	if (!parsed.nodes.length) return undefined;

	// Check whether the edit landed inside a <style> block; if so, map the CSS rule selector to a matching DOM node.
	const inStyle = parsed.nodes.find((n) => n.tag === "style" && n.start <= pos && pos < n.end);
	if (inStyle) {
		const before = html.slice(inStyle.openEnd, pos);
		const lastOpenBrace = before.lastIndexOf("{");
		const lastCloseBrace = before.lastIndexOf("}");
		const ruleHeader = lastOpenBrace > lastCloseBrace
			? before.slice(lastCloseBrace + 1, lastOpenBrace)
			: snippet.split("{")[0] ?? "";
		const idHit = ruleHeader.match(/#([A-Za-z_][\w-]*)/)?.[1];
		if (idHit) {
			const match = parsed.nodes.find((n) => !NON_VISUAL_TAGS.has(n.tag) && nodeAttr(n, "id") === idHit);
			if (match) return { selector: `#${idHit}`, lines: { start: match.lineStart, end: match.lineEnd }, nodeId: match.nodeId };
		}
		const classHits = [...ruleHeader.matchAll(/\.([A-Za-z_][\w-]*)/g)].map((m) => m[1]).filter(isSemanticClass);
		for (const cls of classHits) {
			const match = parsed.nodes.find((n) => !NON_VISUAL_TAGS.has(n.tag) && nodeClasses(n).includes(cls));
			if (match) return { selector: `.${cls}`, lines: { start: match.lineStart, end: match.lineEnd }, nodeId: match.nodeId };
		}
		return undefined;
	}

	// Find deepest visual element containing the edit span (or its start offset if the edit spans siblings).
	let best: HtmlNode | undefined;
	for (const node of parsed.nodes) {
		if (NON_VISUAL_TAGS.has(node.tag)) continue;
		if (node.start <= pos && node.end >= endPos) {
			if (!best || (node.end - node.start) <= (best.end - best.start)) best = node;
		}
	}
	if (!best) {
		for (const node of parsed.nodes) {
			if (NON_VISUAL_TAGS.has(node.tag)) continue;
			if (node.start <= pos && pos < node.end) {
				if (!best || (node.end - node.start) <= (best.end - best.start)) best = node;
			}
		}
	}
	if (!best) return undefined;

	// Climb out of unlabelled inline/SVG leaves to the nearest semantic container.
	let target: HtmlNode = best;
	while (INLINE_WEAK_TAGS.has(target.tag)) {
		const hasIdentity = Boolean(nodeAttr(target, "id")) || nodeClasses(target).some(isSemanticClass);
		if (hasIdentity || !target.parentId) break;
		const parent = parsed.byId.get(target.parentId);
		if (!parent || NON_VISUAL_TAGS.has(parent.tag)) break;
		target = parent;
	}

	const id = nodeAttr(target, "id")?.trim();
	const classes = nodeClasses(target);
	const selector = shortDesignSelector(undefined, target.tag, id, classes);
	return {
		...(selector ? { selector } : {}),
		lines: { start: target.lineStart, end: target.lineEnd },
		nodeId: target.nodeId,
	};
}

/** Deduplicates a DesignTouch into a turn's touch list (preserving "created" over later "updated"). */
export function mergeDesignTouches(list: ReadonlyArray<DesignTouch>, incoming: DesignTouch): DesignTouch[] {
	const keyOf = (t: DesignTouch) => `${t.scope ?? "agent"}\0${t.workspace}\0${t.file ?? ""}\0${t.kind === "exported" ? "export" : "file"}`;
	const targetKey = keyOf(incoming);
	const idx = list.findIndex((t) => keyOf(t) === targetKey);
	if (idx < 0) {
		if (list.length >= MAX_DESIGN_TOUCHES) return [...list];
		return [...list, incoming];
	}
	const prev = list[idx];
	const nextKind: DesignTouchKind =
		prev.kind === "created" && incoming.kind === "updated" ? "created" : incoming.kind;
	const hasIncomingZone = Boolean(incoming.selector || incoming.lines || incoming.nodeId);
	const zone = hasIncomingZone
		? { selector: incoming.selector, lines: incoming.lines, nodeId: incoming.nodeId }
		: incoming.kind === "created"
			? { selector: undefined, lines: undefined, nodeId: undefined }
			: { selector: prev.selector, lines: prev.lines, nodeId: prev.nodeId };
	const scope = incoming.scope ?? prev.scope;
	const merged: DesignTouch = {
		workspace: incoming.workspace,
		...(scope ? { scope } : {}),
		workspaceName: incoming.workspaceName ?? prev.workspaceName,
		file: incoming.file ?? prev.file,
		label: incoming.label ?? prev.label,
		frameKind: incoming.frameKind ?? prev.frameKind,
		kind: nextKind,
		...zone,
		detail: incoming.detail ?? prev.detail,
		at: Math.max(prev.at, incoming.at),
	};
	const out = [...list];
	out[idx] = merged;
	return out;
}

/** Validates and normalizes `designChips` attached to an owner prompt request. */
export function readDesignChips(raw: unknown): SentDesignChip[] | string {
	if (!Array.isArray(raw)) return "designChips must be a list of design chip objects";
	if (raw.length > MAX_DESIGN_CHIPS) return `at most ${MAX_DESIGN_CHIPS} design chips`;
	const out: SentDesignChip[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (!item || typeof item !== "object") return "each design chip must be an object";
		const r = item as Record<string, unknown>;
		const kind = r.kind === "selection" || r.kind === "pin" || r.kind === "frame" ? r.kind : undefined;
		if (!kind) return 'each design chip needs kind "selection", "pin", or "frame"';
		const source = r.source === "browser" ? "browser" : "canvas";
		const workspace = r.workspace !== undefined ? cleanWorkspaceSlug(r.workspace) : undefined;
		if (r.workspace !== undefined && !workspace) return "each design chip workspace must be a valid slug";
		if (kind === "frame" && !workspace) return "frame design chips require a workspace";
		const scope = isDesignScope(r.scope) ? r.scope : undefined;
		const workspaceName = cleanLine(r.workspaceName, 120) || undefined;
		const rawFile = typeof r.file === "string" ? r.file.trim() : "";
		const file = rawFile ? cleanTarget(rawFile, source) : (kind === "frame" ? "" : undefined);
		if (file === undefined) return "each design chip needs a valid file path or workspace";
		const label = cleanLine(r.label, 120) || undefined;
		const frameKind: DesignFrameKind | undefined =
			r.frameKind === "html" || r.frameKind === "image" ? r.frameKind : (file ? designFrameKind(file) : undefined);
		const selector = cleanLine(r.selector, 300) || undefined;
		const tag = cleanLine(r.tag, 40).toLowerCase() || undefined;
		const lines = cleanLines(r.lines);
		const nodeId = typeof r.nodeId === "string" && /^(?:n|dyn)\d{1,6}$/.test(r.nodeId) ? r.nodeId : undefined;
		const pinId = cleanLine(r.pinId, 64) || undefined;
		const note = cleanBlock(r.note, 2000) || undefined;
		const key = `${kind}\0${scope ?? ""}\0${workspace ?? ""}\0${file}\0${pinId ?? ""}\0${selector ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({
			kind,
			...(workspace ? { workspace } : {}),
			...(scope ? { scope } : {}),
			...(workspaceName ? { workspaceName } : {}),
			file,
			...(label ? { label } : {}),
			...(frameKind ? { frameKind } : {}),
			...(selector ? { selector } : {}),
			...(tag ? { tag } : {}),
			...(lines ? { lines } : {}),
			...(nodeId ? { nodeId } : {}),
			...(pinId ? { pinId } : {}),
			...(note ? { note } : {}),
			...(source === "browser" ? { source } : {}),
		});
	}
	return out;
}

/** Formats Design chips (`frame` references and `pin` annotations) into a bracketed prompt suffix for the agent. */
export function formatDesignRefsNote(chips: ReadonlyArray<SentDesignChip>): string {
	const blocks: string[] = [];
	const pins = chips.filter((c) => c.kind === "pin");
	if (pins.length) {
		blocks.push(
			[
				"[Design annotations]",
				...pins.map((p, i) => {
					const loc = p.lines ? `:${p.lines.start}-${p.lines.end}` : "";
					const ws = p.workspace ? `${p.workspace}/` : "";
					const sel = p.selector ? ` \`${p.selector}\`` : "";
					const tag = p.tag ? ` (<${p.tag}>)` : "";
					return `${i + 1}. ${ws}${p.file}${loc}${sel}${tag}\n   Note: ${p.note ?? ""}`;
				}),
			].join("\n"),
		);
	}
	const frames = chips.filter((c) => c.kind === "frame" && c.workspace);
	if (frames.length) {
		const lineOf = (c: SentDesignChip) => {
			const name = c.label || c.file || c.workspaceName || c.workspace!;
			const scopeNote = c.scope === "session" ? "session " : c.scope === "agent" ? "agent " : "";
			const loc = c.file ? `${scopeNote}workspace "${c.workspace}", file "${c.file}"` : `${scopeNote}workspace "${c.workspace}"`;
			return `"${name}" (${loc})`;
		};
		if (frames.length === 1) {
			const c = frames[0];
			const scopeHint = c.scope ? ` (scope: "${c.scope}")` : "";
			blocks.push(`[your owner references a Design artboard: ${lineOf(c)}${scopeHint}. Inspect it with the design tool.]`);
		} else {
			const lines = frames.map((c) => `- ${lineOf(c)}`).join("\n");
			blocks.push(`[your owner references ${frames.length} Design artboards:\n${lines}\nInspect them in your designs folder or with the design tool.]`);
		}
	}
	return blocks.join("\n\n");
}

const DESIGN_PINS_NOTE_RE = /(?:\n\n)?\[Design annotations\]\n[\s\S]*$/;
const DESIGN_REFS_NOTE_RE = /(?:\n\n)?\[your owner references (?:a Design artboard|\d+ Design artboards):[\s\S]*?(?:with the design tool\.)\]$/;

/** Removes the Design references / annotations suffix appended to an owner's prompt. */
export function stripDesignRefsNote(text: string): string {
	return text.replace(DESIGN_REFS_NOTE_RE, "").replace(DESIGN_PINS_NOTE_RE, "");
}

// ---- Context & Prompt Formatters ---------------------------------------------------------------

/** Concise lines appended to `<pine-note>` (contextNote) when the Design pane is active or has selection/pins. */
export function formatDesignNote(state: DesignState | undefined, workspaceDir?: string): string | undefined {
	if (!state) return undefined;
	if (!state.open && !state.selection && !state.pins.length) return undefined;
	const lines: string[] = [];
	if (state.open) {
		const scopeLabel = state.scope === "session" ? "session " : state.scope === "agent" ? "agent-scoped " : "";
		const ws = state.workspace ? ` on ${scopeLabel}workspace "${state.workspace}"${workspaceDir ? ` (${workspaceDir})` : ""}` : "";
		const active = state.activeFile ? `, focused frame: ${state.activeFile}` : "";
		const others = state.files.filter((f) => f !== state.activeFile);
		const more = others.length ? ` (other frames on canvas: ${others.slice(0, 6).join(", ")}${others.length > 6 ? ` +${others.length - 6}` : ""})` : "";
		lines.push(`Design pane is open${ws}${active}${more}.`);
	}
	if (state.selection) {
		const s = state.selection;
		const loc = s.lines ? ` (lines ${s.lines.start}–${s.lines.end})` : "";
		const txt = s.text ? ` — "${s.text.replace(/\s+/g, " ").slice(0, 120)}"` : "";
		lines.push(`Selected element in design pane: <${s.tag}> \`${s.selector}\` in ${s.file}${loc}${txt}. Call design with action "status" for its full HTML and computed styles.`);
	}
	if (state.pins.length) {
		lines.push(`Design pane has ${state.pins.length} pinned annotation${state.pins.length === 1 ? "" : "s"} waiting. Call design with action "status" to read all pins, and action "clear_pins" after applying them.`);
	}
	return lines.join("\n");
}

/** Detailed structured summary returned by the agent's `design` tool (`action: "status"`). */
export function formatDesignStatus(state: DesignState, workspaceDir?: string): string {
	const out: string[] = [];
	out.push(`Design pane: ${state.open ? "open" : "closed"}`);
	if (state.workspace) {
		const scopeLabel = state.scope === "session" ? "session" : "agent";
		out.push(`Workspace: ${state.workspace} (scope: ${scopeLabel})${workspaceDir ? ` — ${workspaceDir}` : ""}`);
	}
	if (state.activeFile) out.push(`Focused frame: ${state.activeFile}`);
	if (state.preset) out.push(`Viewport preset: ${state.preset}`);
	if (state.files.length) out.push(`Frames on canvas: ${state.files.join(", ")}`);
	if (state.selection) {
		const s = state.selection;
		out.push("");
		out.push("## Selected element");
		out.push(`- File: ${s.file}${s.lines ? ` (lines ${s.lines.start}–${s.lines.end})` : ""}`);
		out.push(`- Selector: ${s.selector} (<${s.tag}>${s.id ? `#${s.id}` : ""}${s.classes.length ? `.${s.classes.join(".")}` : ""})`);
		if (s.rect) out.push(`- Box: ${Math.round(s.rect.width)}×${Math.round(s.rect.height)} at (${Math.round(s.rect.x)}, ${Math.round(s.rect.y)})`);
		if (s.text) out.push(`- Text: ${s.text}`);
		if (s.attrs && Object.keys(s.attrs).length) out.push(`- Attributes: ${Object.entries(s.attrs).map(([k, v]) => `${k}="${v}"`).join(" ")}`);
		if (s.styles && Object.keys(s.styles).length) out.push(`- Computed styles: ${Object.entries(s.styles).map(([k, v]) => `${k}: ${v}`).join("; ")}`);
		if (s.html) out.push(`- HTML:\n\`\`\`html\n${s.html}\n\`\`\``);
	} else {
		out.push("\nNo element currently selected.");
	}
	if (state.pins.length) {
		out.push("");
		out.push(`## Pinned annotations (${state.pins.length})`);
		state.pins.forEach((p, i) => {
			const loc = p.lines ? ` (lines ${p.lines.start}–${p.lines.end})` : "";
			out.push(`${i + 1}. [${p.id}] ${p.file}${loc} — \`${p.selector}\` (<${p.tag}>): ${p.note}`);
			if (p.text) out.push(`   Text: "${p.text.replace(/\s+/g, " ").slice(0, 140)}"`);
			if (p.html) out.push(`   HTML: ${p.html.replace(/\s+/g, " ").slice(0, 240)}`);
		});
	}
	return out.join("\n");
}

/** Formats pinned annotations (and an optional pointed-out selection) into a clean message prefix for the agent. */
export function formatDesignPinsForPrompt(pins: ReadonlyArray<DesignPin>, selection?: DesignSelection): string {
	const blocks: string[] = [];
	if (pins.length) {
		blocks.push(
			[
				"[Design annotations]",
				...pins.map((p, i) => {
					const loc = p.lines ? `:${p.lines.start}-${p.lines.end}` : "";
					const text = p.text ? ` | text: "${p.text.replace(/\s+/g, " ").slice(0, 100)}"` : "";
					return `${i + 1}. ${p.file}${loc} \`${p.selector}\` (<${p.tag}>)${text}\n   Note: ${p.note}`;
				}),
			].join("\n"),
		);
	} else if (selection) {
		const loc = selection.lines ? `:${selection.lines.start}-${selection.lines.end}` : "";
		const text = selection.text ? ` | text: "${selection.text.replace(/\s+/g, " ").slice(0, 120)}"` : "";
		blocks.push(`[Design selection] ${selection.file}${loc} \`${selection.selector}\` (<${selection.tag}>)${text}`);
	}
	return blocks.join("\n\n");
}

/** Clean starter HTML template when the owner creates a new blank artboard from the Design pane. */
export function blankDesignHtml(title = "Untitled Design", preset: DesignPreset = "desktop"): string {
	const info = DESIGN_PRESETS.find((p) => p.id === preset);
	const meta = info?.width && info?.height ? `\n\t<meta name="pine-artboard" content="${info.width}x${info.height}" data-label="${escapeHtmlAttr(title)}" />` : "";
	return `<!doctype html>
<html lang="en">
<head>
	<meta charset="utf-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1" />${meta}
	<title>${escapeHtmlText(title)}</title>
	<style>
		:root {
			--bg: #faf9f6;
			--surface: #ffffff;
			--ink: #18181b;
			--muted: #52525b;
			--accent: #0f766e;
			--border: #e4e4e7;
		}
		* { box-sizing: border-box; }
		body {
			margin: 0;
			min-height: 100vh;
			display: grid;
			place-items: center;
			padding: 48px;
			background: var(--bg);
			color: var(--ink);
			font-family: system-ui, -apple-system, sans-serif;
		}
		.card {
			max-width: 640px;
			width: 100%;
			padding: 48px;
			background: var(--surface);
			border: 1px solid var(--border);
			border-radius: 20px;
		}
		.eyebrow {
			margin: 0 0 12px;
			font-size: 13px;
			font-weight: 600;
			letter-spacing: 0.08em;
			text-transform: uppercase;
			color: var(--accent);
		}
		h1 {
			margin: 0 0 16px;
			font-size: 40px;
			line-height: 1.1;
			letter-spacing: -0.02em;
		}
		p {
			margin: 0;
			font-size: 18px;
			line-height: 1.6;
			color: var(--muted);
		}
	</style>
</head>
<body>
	<main class="card">
		<p class="eyebrow">Design Canvas</p>
		<h1>${escapeHtmlText(title)}</h1>
		<p>Click any element to inspect or edit it directly, drop a pin to annotate it, or ask the agent to redesign this page.</p>
	</main>
</body>
</html>
`;
}
