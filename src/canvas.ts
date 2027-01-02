// Pure Canvas playground types, atomic JSON state patching, validation, starter HTML,
// and multi-user cursor / presence types. Zero Node imports so daemon (`src/`),
// desktop (`desktop/src/`), mobile, and web share this module directly.

export const CANVAS_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const MAX_CANVASES_PER_CONV = 30;
export const MAX_CANVAS_HTML_BYTES = 2 * 1024 * 1024;
export const MAX_CANVAS_STATE_BYTES = 1 * 1024 * 1024;
export const MAX_CANVAS_ASSET_BYTES = 25 * 1024 * 1024;
export const MAX_CANVAS_FOLDER_FILES = 500;
export const MAX_CANVAS_FOLDER_BYTES = 100 * 1024 * 1024;
export const MAX_CANVAS_PRESENCE_BYTES = 4 * 1024;
export const MAX_CANVAS_SEND_BYTES = 64 * 1024;
export const MAX_CANVAS_ERRORS = 20;
export const MAX_CANVAS_ERROR_LEN = 2_000;
export const MAX_CANVAS_EDITS = 100;
export const MAX_CANVAS_VERSIONS = 12;
export const MAX_CANVAS_OPS = 200;
export const MAX_CANVAS_PATH_DEPTH = 16;
export const MAX_CANVAS_TITLE_LEN = 120;
export const MAX_CANVAS_LABEL_LEN = 64;
export const CURSOR_TTL_MS = 8_000;
export const PRESENCE_TTL_MS = 30_000;

export type CanvasActorKind = "host" | "guest" | "agent";
export type CursorSurface = "canvas" | "design";

export interface CanvasActor {
	id: string;
	name: string;
	kind: CanvasActorKind;
	color?: string;
}

export interface CanvasError {
	kind: "console" | "uncaught" | "blocked";
	text: string;
	at: number;
	by: string;
	name: string;
}

export interface CanvasVersionSummary {
	version: number;
	at: number;
	by: string;
}

/** Compact summary of one canvas in a conversation's index. */
export interface CanvasItem {
	id: string;
	title: string;
	version: number;
	rev: number;
	updatedAt: number;
	updatedBy: CanvasActor;
	errorCount: number;
	/** True when a shared-room guest wrote or edited this canvas; disables host bridges until the owner trusts or overwrites it. */
	guestModified?: boolean;
}

/** Live host-bridge capabilities available to the currently viewing Canvas frame. */
export interface CanvasCapabilities {
	/** True only in an owner conversation when the active canvas version is not guest-modified. */
	host: boolean;
	mode: "bypass" | "auto" | "safe" | "manual" | "plan";
	net: boolean;
	exec: boolean;
	fs: boolean;
}

export const EMPTY_CANVAS_CAPABILITIES: CanvasCapabilities = {
	host: false,
	mode: "safe",
	net: false,
	exec: false,
	fs: false,
};

/** Sealed `.env` header spec injected server-side by the daemon without exposing raw secrets to Canvas JS. */
export interface CanvasSecretHeader {
	/** Environment variable name stored in Pine's `.env` file (e.g. "PROXMOX_TOKEN"). */
	secret: string;
	prefix?: string;
	suffix?: string;
}

export interface CanvasHostFetchRequest {
	id: string;
	url: string;
	method?: string;
	headers?: Record<string, string>;
	secretHeaders?: Record<string, CanvasSecretHeader>;
	body?: string;
	bodyBase64?: string;
	responseType?: "text" | "json" | "base64";
	timeoutMs?: number;
	/** Allow self-signed TLS on approved local/LAN targets only (e.g. Proxmox/Portainer). */
	insecureTls?: boolean;
}

export interface CanvasHostFetchResponse {
	ok: boolean;
	status: number;
	statusText: string;
	headers: Record<string, string>;
	text?: string;
	json?: unknown;
	base64?: string;
}

export interface CanvasHostExecRequest {
	id: string;
	command: string;
	cwd?: string;
	stdin?: string;
	timeoutMs?: number;
	env?: Record<string, string>;
}

export interface CanvasHostExecResponse {
	code: number | null;
	stdout: string;
	stderr: string;
	truncated: boolean;
	timedOut: boolean;
}

export interface CanvasHostFsEntry {
	name: string;
	kind: "file" | "dir" | "other";
	size: number;
	mtimeMs: number;
}

export type CanvasHostFsRequest =
	| { id: string; op: "read"; path: string; encoding?: "utf8" | "base64"; maxBytes?: number }
	| { id: string; op: "write"; path: string; content: string; encoding?: "utf8" | "base64" }
	| { id: string; op: "list"; path?: string }
	| { id: string; op: "stat"; path: string }
	| { id: string; op: "mkdir"; path: string }
	| { id: string; op: "remove"; path: string; recursive?: boolean };

export type CanvasHostFsResponse =
	| { op: "read"; content: string; encoding: "utf8" | "base64"; bytes: number }
	| { op: "write"; bytes: number }
	| { op: "list"; entries: CanvasHostFsEntry[] }
	| { op: "stat"; exists: boolean; kind?: "file" | "dir" | "other"; size?: number; mtimeMs?: number }
	| { op: "mkdir"; ok: true }
	| { op: "remove"; ok: true };

/** Relative asset file stored inside a disk-backed canvas folder. */
export interface CanvasAssetEntry {
	/** Relative POSIX path inside the canvas folder (e.g. "app.js", "assets/hero.png", "demo.mp4"). */
	path: string;
	mime: string;
	size: number;
	/** Stable cache tag that changes whenever the file's mtime or size changes. */
	hash: string;
	/** True when referenced directly by index.html or its stylesheets (eagerly pre-loaded into blob URLs). */
	referenced?: boolean;
}

/** Full canvas document including HTML source, shared JSON state, version list, and runtime errors. */
export interface CanvasDoc extends CanvasItem {
	html: string;
	state: Record<string, unknown>;
	errors: CanvasError[];
	versions: CanvasVersionSummary[];
	/** Relative assets stored in this canvas's folder on disk (images, video, audio, CSS, JS, fonts, JSON). */
	assets?: CanvasAssetEntry[];
	/** On-disk folder path for this canvas (host-only; stripped before sending to shared-room guests). */
	dir?: string;
}

/** Per-conversation Canvas panel state (open/active canvas + summaries). */
export interface CanvasSessionState {
	open: boolean;
	activeId?: string;
	items: CanvasItem[];
}

export const EMPTY_CANVAS_STATE: CanvasSessionState = { open: false, items: [] };

/** Exact search/replace edit on a canvas's HTML source. */
export interface CanvasHtmlEdit {
	old: string;
	new: string;
}

/** Atomic JSON state operation on `pine.state`. */
export type CanvasStateOp =
	| { op: "set"; path: string[]; value: unknown }
	| { op: "delete"; path: string[] }
	| { op: "merge"; path?: string[]; value: Record<string, unknown> }
	| { op: "push"; path: string[]; value: unknown; max?: number };

/** Live cursor / presence entry for a participant or agent on a Canvas or Design surface. */
export interface SurfaceCursor {
	surface: CursorSurface;
	targetId: string;
	actorId: string;
	name: string;
	actorKind: CanvasActorKind;
	color: string;
	/** Normalized 0..1 inside Canvas iframe, or world coordinates on Design pan/zoom canvas. */
	x?: number;
	y?: number;
	visible?: boolean;
	label?: string;
	/** Ephemeral `pine.presence.set(data)` JSON payload (≤ 4 KB). */
	data?: unknown;
	ts: number;
}

/** Live Canvas event broadcast to connected clients and shared rooms. */
export type CanvasUpdateEvent =
	| { kind: "list"; state: CanvasSessionState }
	| { kind: "doc"; doc: CanvasDoc; sessionState?: CanvasSessionState; open?: boolean }
	| { kind: "state"; id: string; rev: number; state: Record<string, unknown>; ops?: CanvasStateOp[]; by: CanvasActor }
	| { kind: "errors"; id: string; version: number; errors: CanvasError[] }
	| { kind: "delete"; id: string; state: CanvasSessionState };

/** Read-only Design snapshot projected to shared-room guests. */
export interface SharedDesignFrame {
	file: string;
	kind: "html" | "image";
	label?: string;
	x: number;
	y: number;
	width: number;
	height: number;
	html?: string;
	assets?: Record<string, { mime: string; data: string }>;
	imageDataUrl?: string;
}

export interface SharedDesignSnapshot {
	workspace: string;
	name: string;
	scope: "session" | "agent";
	activeFile?: string;
	frames: SharedDesignFrame[];
	updatedAt: number;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

/** Slugify a title or name into a valid canvas ID. */
export function slugifyCanvasId(raw: string, fallback = "canvas"): string {
	const cleaned = raw
		.toLowerCase()
		.trim()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^[^a-z0-9]+/, "")
		.replace(/[-._]+$/, "")
		.slice(0, 64);
	return cleaned && CANVAS_ID_RE.test(cleaned) ? cleaned : fallback;
}

export function cleanCanvasId(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const s = raw.trim().toLowerCase();
	return CANVAS_ID_RE.test(s) ? s : undefined;
}

export function cleanCanvasTitle(raw: unknown, fallback = "Untitled Canvas"): string {
	if (typeof raw !== "string") return fallback;
	const s = raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_CANVAS_TITLE_LEN);
	return s || fallback;
}

export function cleanCursorLabel(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const s = raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_CANVAS_LABEL_LEN);
	return s || undefined;
}

/** Deterministic pleasant participant color when no explicit agent color is available. */
const CURSOR_PALETTE = [
	"#3b82f6", // blue
	"#10b981", // emerald
	"#f59e0b", // amber
	"#8b5cf6", // violet
	"#ec4899", // pink
	"#06b6d4", // cyan
	"#f97316", // orange
	"#14b8a6", // teal
];

export function actorColorFor(seed: string, preferred?: string): string {
	if (preferred && /^#[0-9a-fA-F]{6}$/.test(preferred)) return preferred;
	let h = 2166136261;
	for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
	return CURSOR_PALETTE[(h >>> 0) % CURSOR_PALETTE.length];
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
	return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function sanitizeJsonValue(v: unknown, depth = 0): unknown {
	if (depth > MAX_CANVAS_PATH_DEPTH + 8) throw new Error("canvas state value exceeds maximum nesting depth");
	if (v === null || typeof v === "boolean" || typeof v === "string") return v;
	if (typeof v === "number") return Number.isFinite(v) ? v : null;
	if (Array.isArray(v)) return v.map((item) => sanitizeJsonValue(item, depth + 1));
	if (typeof v === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
			if (FORBIDDEN_KEYS.has(k) || val === undefined) continue;
			out[k] = sanitizeJsonValue(val, depth + 1);
		}
		return out;
	}
	return null;
}

export function sanitizeStateObject(raw: unknown): Record<string, unknown> {
	if (!isPlainObject(raw)) return {};
	const clean = sanitizeJsonValue(raw, 0) as Record<string, unknown>;
	const bytes = new TextEncoder().encode(JSON.stringify(clean)).byteLength;
	if (bytes > MAX_CANVAS_STATE_BYTES) {
		throw new Error(`canvas state exceeds ${MAX_CANVAS_STATE_BYTES} byte limit`);
	}
	return clean;
}

function validatePath(path: unknown, allowEmpty = false): string[] {
	if (!Array.isArray(path)) throw new Error("state op path must be an array of keys");
	if (!allowEmpty && path.length === 0) throw new Error("state op path must not be empty");
	if (path.length > MAX_CANVAS_PATH_DEPTH) throw new Error(`state op path exceeds depth ${MAX_CANVAS_PATH_DEPTH}`);
	const out: string[] = [];
	for (const seg of path) {
		if (typeof seg !== "string" || !seg.length || seg.length > 128) {
			throw new Error("state op path segments must be non-empty strings (max 128 chars)");
		}
		if (FORBIDDEN_KEYS.has(seg)) throw new Error(`forbidden state key "${seg}"`);
		out.push(seg);
	}
	return out;
}

export function validateCanvasOps(raw: unknown): CanvasStateOp[] {
	if (!Array.isArray(raw) || raw.length === 0) throw new Error("ops must be a non-empty array");
	if (raw.length > MAX_CANVAS_OPS) throw new Error(`at most ${MAX_CANVAS_OPS} ops per call`);
	const ops: CanvasStateOp[] = [];
	for (const item of raw) {
		if (!isPlainObject(item) || typeof item.op !== "string") throw new Error("invalid state op");
		if (item.op === "set") {
			ops.push({ op: "set", path: validatePath(item.path, false), value: sanitizeJsonValue(item.value) });
		} else if (item.op === "delete") {
			ops.push({ op: "delete", path: validatePath(item.path, false) });
		} else if (item.op === "merge") {
			const path = item.path === undefined ? [] : validatePath(item.path, true);
			if (!isPlainObject(item.value)) throw new Error("merge op value must be an object");
			ops.push({ op: "merge", path, value: sanitizeJsonValue(item.value) as Record<string, unknown> });
		} else if (item.op === "push") {
			const max = typeof item.max === "number" && Number.isFinite(item.max) && item.max >= 1 ? Math.min(10_000, Math.floor(item.max)) : undefined;
			ops.push({ op: "push", path: validatePath(item.path, false), value: sanitizeJsonValue(item.value), ...(max ? { max } : {}) });
		} else {
			throw new Error(`unsupported state op "${item.op}"`);
		}
	}
	return ops;
}

/** Pure, immutable application of validated `CanvasStateOp[]` onto a canvas JSON state object. */
export function applyCanvasOps(current: Record<string, unknown>, rawOps: unknown): Record<string, unknown> {
	const ops = validateCanvasOps(rawOps);
	const root: Record<string, unknown> = structuredClone(current ?? {});

	for (const op of ops) {
		if (op.op === "merge") {
			const path = op.path ?? [];
			let cursor: Record<string, unknown> = root;
			for (const key of path) {
				if (!isPlainObject(cursor[key])) cursor[key] = {};
				cursor = cursor[key] as Record<string, unknown>;
			}
			for (const [k, v] of Object.entries(op.value)) {
				if (FORBIDDEN_KEYS.has(k)) continue;
				cursor[k] = v;
			}
			continue;
		}
		if (op.op === "set") {
			let cursor: Record<string, unknown> = root;
			for (let i = 0; i < op.path.length - 1; i++) {
				const key = op.path[i];
				if (!isPlainObject(cursor[key])) cursor[key] = {};
				cursor = cursor[key] as Record<string, unknown>;
			}
			cursor[op.path[op.path.length - 1]] = op.value;
			continue;
		}
		if (op.op === "delete") {
			let cursor: Record<string, unknown> = root;
			let ok = true;
			for (let i = 0; i < op.path.length - 1; i++) {
				const next = cursor[op.path[i]];
				if (!isPlainObject(next)) {
					ok = false;
					break;
				}
				cursor = next;
			}
			if (ok) delete cursor[op.path[op.path.length - 1]];
			continue;
		}
		if (op.op === "push") {
			let cursor: Record<string, unknown> = root;
			for (let i = 0; i < op.path.length - 1; i++) {
				const key = op.path[i];
				if (!isPlainObject(cursor[key])) cursor[key] = {};
				cursor = cursor[key] as Record<string, unknown>;
			}
			const leaf = op.path[op.path.length - 1];
			const existing = Array.isArray(cursor[leaf]) ? (cursor[leaf] as unknown[]) : [];
			existing.push(op.value);
			cursor[leaf] = op.max && existing.length > op.max ? existing.slice(existing.length - op.max) : existing;
		}
	}

	const bytes = new TextEncoder().encode(JSON.stringify(root)).byteLength;
	if (bytes > MAX_CANVAS_STATE_BYTES) {
		throw new Error(`canvas state exceeds ${MAX_CANVAS_STATE_BYTES} byte limit`);
	}
	return root;
}

/** Apply exact unique search/replace edits sequentially to HTML source. */
export function applyCanvasHtmlEdits(source: string, edits: CanvasHtmlEdit[]): string {
	if (!Array.isArray(edits) || edits.length === 0) throw new Error("edits must be a non-empty array");
	if (edits.length > MAX_CANVAS_EDITS) throw new Error(`at most ${MAX_CANVAS_EDITS} edits per call`);
	let out = source;
	for (let i = 0; i < edits.length; i++) {
		const e = edits[i];
		if (!e || typeof e.old !== "string" || !e.old.length || typeof e.new !== "string") {
			throw new Error(`edit #${i + 1} must have non-empty "old" and string "new"`);
		}
		const first = out.indexOf(e.old);
		if (first < 0) throw new Error(`edit #${i + 1}: "old" text was not found in the current canvas HTML`);
		if (out.indexOf(e.old, first + e.old.length) >= 0) {
			throw new Error(`edit #${i + 1}: "old" text matched more than once; include more surrounding context`);
		}
		out = out.slice(0, first) + e.new + out.slice(first + e.old.length);
	}
	const bytes = new TextEncoder().encode(out).byteLength;
	if (bytes > MAX_CANVAS_HTML_BYTES) {
		throw new Error(`canvas HTML exceeds ${MAX_CANVAS_HTML_BYTES} byte limit`);
	}
	return out;
}

/** Compact `<pine-note>` section describing active canvases and recent errors for the agent. */
export function formatCanvasNote(
	state: CanvasSessionState,
	opts?: { activeErrors?: CanvasError[]; activeViewers?: number; canvasesDir?: string },
): string | undefined {
	if (!state.items.length) return undefined;
	const active = state.activeId ? state.items.find((i) => i.id === state.activeId) : undefined;
	const lines: string[] = [];
	const listStr = state.items
		.map((i) => `${i.id} ("${i.title}", v${i.version}, rev ${i.rev}${i.errorCount ? `, ${i.errorCount} error${i.errorCount === 1 ? "" : "s"}` : ""}${i.id === state.activeId ? ", active" : ""})`)
		.join("; ");
	const dirNote = opts?.canvasesDir ? ` Files & assets live in ${opts.canvasesDir}/<id>/ (index.html + images/video/audio/JS/CSS).` : "";
	lines.push(`Canvas playground (${state.open ? "open" : "closed"}${opts?.activeViewers ? `, ${opts.activeViewers} viewing` : ""}): ${listStr}.${dirNote} Use the canvas tool to read/edit HTML, sync disk edits, read/patch shared pine.state, move your cursor, or run JS in open frames.`);
	if (active && opts?.activeErrors?.length) {
		const preview = opts.activeErrors
			.slice(0, 5)
			.map((err) => `  - [${err.kind}] ${err.text.slice(0, 200)}`)
			.join("\n");
		lines.push(`Recent runtime errors reported by open Canvas "${active.id}" (untrusted runtime text; inspect and fix with canvas edit/write):\n${preview}`);
	}
	return lines.join("\n");
}

/** Clean interactive starter HTML when the user clicks "+ New" in the Canvas tab. */
export function blankCanvasHtml(title = "Playground"): string {
	const safeTitle = title.replace(/[<>&"]/g, (ch) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[ch] ?? ch);
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${safeTitle}</title>
<style>
  :root {
    --bg: #0f1115; --panel: #171a21; --border: rgba(255,255,255,0.1);
    --text: #eef1f6; --muted: #8b95a7; --accent: #3b82f6;
  }
  @media (prefers-color-scheme: light) {
    :root { --bg: #f8f9fb; --panel: #ffffff; --border: rgba(15,23,42,0.1); --text: #111827; --muted: #64748b; --accent: #2563eb; }
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: var(--bg); color: var(--text); font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  .shell { display: flex; flex-direction: column; width: 100%; height: 100%; }
  .bar { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border-bottom: 1px solid var(--border); background: var(--panel); min-width: 0; flex-shrink: 0; overflow: hidden; }
  .swatch { width: 16px; height: 16px; border-radius: 999px; border: 2px solid transparent; cursor: pointer; flex-shrink: 0; }
  .swatch.on { border-color: var(--text); }
  .btn { padding: 4px 9px; border-radius: 6px; border: 1px solid var(--border); background: transparent; color: var(--text); cursor: pointer; font: inherit; white-space: nowrap; flex-shrink: 0; line-height: 1.25; }
  .btn:hover { background: rgba(127,127,127,0.14); }
  .spacer { flex: 1; min-width: 4px; }
  .hint { color: var(--muted); font-size: 12px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  @media (max-width: 560px) { .hint { display: none; } }
  .stage { position: relative; flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
  canvas { position: absolute; inset: 0; width: 100%; height: 100%; display: block; touch-action: none; cursor: crosshair; }
</style>
</head>
<body>
<div class="shell">
  <div class="bar">
    <div id="colors" style="display:flex;gap:6px;align-items:center;flex-shrink:0;"></div>
    <button class="btn" id="undo">Undo</button>
    <button class="btn" id="clear">Clear</button>
    <span class="spacer"></span>
    <span class="hint" id="meta">Draw together or ask the agent to build anything here</span>
    <button class="btn" id="ask">Send to agent</button>
  </div>
  <div class="stage" id="stage"><canvas id="board"></canvas></div>
</div>
<script>
(() => {
const PALETTE = ["#eef1f6", "#3b82f6", "#10b981", "#f59e0b", "#ef4444", "#a855f7"];
const BASE = 1000;
let color = PALETTE[1];
const colorsEl = document.getElementById("colors");
for (const c of PALETTE) {
  const b = document.createElement("button");
  b.className = "swatch" + (c === color ? " on" : "");
  b.style.background = c;
  b.onclick = () => {
    color = c;
    for (const el of colorsEl.children) el.classList.toggle("on", el === b);
  };
  colorsEl.appendChild(b);
}
const stage = document.getElementById("stage");
const cv = document.getElementById("board");
const ctx = cv.getContext("2d");
let strokes = [];
let draft = null;
let vw = 1;
let vh = 1;

function metrics() {
  const scale = Math.max(1, Math.min(vw, vh)) / BASE;
  return { cx: vw / 2, cy: vh / 2, scale };
}
function isLegacyStroke(s) {
  if (s.space === "iso") return false;
  return s.pts.every((p) => Array.isArray(p) && p[0] >= 0 && p[0] <= 1 && p[1] >= 0 && p[1] <= 1);
}
function toBoard(e) {
  const r = stage.getBoundingClientRect();
  const m = metrics();
  const x = (e.clientX - r.left - m.cx) / m.scale + BASE / 2;
  const y = (e.clientY - r.top - m.cy) / m.scale + BASE / 2;
  return [+x.toFixed(2), +y.toFixed(2)];
}
function toScreen(pt, m, legacy) {
  const x = legacy ? pt[0] * BASE : pt[0];
  const y = legacy ? pt[1] * BASE : pt[1];
  return [m.cx + (x - BASE / 2) * m.scale, m.cy + (y - BASE / 2) * m.scale];
}
function resize() {
  const r = stage.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return;
  vw = r.width;
  vh = r.height;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.max(1, Math.round(vw * dpr));
  const h = Math.max(1, Math.round(vh * dpr));
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  draw();
}
function draw() {
  ctx.clearRect(0, 0, vw, vh);
  const m = metrics();
  const lwScale = Math.max(0.5, (m.scale * BASE) / 600);
  const all = draft ? [...strokes, draft] : strokes;
  for (const s of all) {
    if (!s || !Array.isArray(s.pts) || s.pts.length < 2) continue;
    const legacy = isLegacyStroke(s);
    ctx.strokeStyle = s.color || "#3b82f6";
    ctx.lineWidth = Math.max(1.25, (s.width || 2.5) * lwScale);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    const p0 = toScreen(s.pts[0], m, legacy);
    ctx.moveTo(p0[0], p0[1]);
    for (let i = 1; i < s.pts.length; i++) {
      const pi = toScreen(s.pts[i], m, legacy);
      ctx.lineTo(pi[0], pi[1]);
    }
    ctx.stroke();
  }
}
cv.onpointerdown = (e) => {
  cv.setPointerCapture(e.pointerId);
  draft = { color, width: 2.5, space: "iso", pts: [toBoard(e)] };
  draw();
};
cv.onpointermove = (e) => {
  if (!draft) return;
  draft.pts.push(toBoard(e));
  draw();
};
const finish = () => {
  if (!draft) return;
  const done = draft;
  draft = null;
  if (done.pts.length >= 2) {
    strokes = [...strokes, done];
    window.pine?.state.patch([{ op: "push", path: ["strokes"], value: done, max: 400 }]);
  }
  draw();
};
cv.onpointerup = finish;
cv.onpointercancel = finish;

document.getElementById("undo").onclick = () => {
  if (!strokes.length) return;
  const next = strokes.slice(0, -1);
  strokes = next;
  window.pine?.state.set("strokes", next);
  draw();
};
document.getElementById("clear").onclick = () => {
  strokes = [];
  window.pine?.state.set("strokes", []);
  draw();
};
document.getElementById("ask").onclick = () => {
  window.pine?.send({ text: "Look at my sketch on the canvas", data: { strokeCount: strokes.length } });
};

window.pine?.state.watch((st) => {
  strokes = Array.isArray(st?.strokes) ? st.strokes : [];
  draw();
});
if (typeof ResizeObserver === "function") new ResizeObserver(resize).observe(stage);
window.addEventListener("resize", resize);
resize();
})();
</script>
</body>
</html>`;
}

const STARTER_TITLE_RE = /<title>[^<\n]*<\/title>/;
const STARTER_PREFIX = '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8" />\n';

// Exact template shipped in #841 (stretched strokes + canvas height: 100% squishing .bar).
const LEGACY_STARTER_841 = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>__TITLE__</title>
<style>
  :root {
    --bg: #0f1115; --panel: #171a21; --border: rgba(255,255,255,0.1);
    --text: #eef1f6; --muted: #8b95a7; --accent: #3b82f6;
  }
  @media (prefers-color-scheme: light) {
    :root { --bg: #f8f9fb; --panel: #ffffff; --border: rgba(15,23,42,0.1); --text: #111827; --muted: #64748b; --accent: #2563eb; }
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: var(--bg); color: var(--text); font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  .shell { display: flex; flex-direction: column; width: 100%; height: 100%; }
  .bar { display: flex; align-items: center; gap: 6px; padding: 6px 10px; border-bottom: 1px solid var(--border); background: var(--panel); min-width: 0; overflow: hidden; }
  .swatch { width: 16px; height: 16px; border-radius: 999px; border: 2px solid transparent; cursor: pointer; flex-shrink: 0; }
  .swatch.on { border-color: var(--text); }
  .btn { padding: 4px 9px; border-radius: 6px; border: 1px solid var(--border); background: transparent; color: var(--text); cursor: pointer; font: inherit; white-space: nowrap; flex-shrink: 0; line-height: 1.25; }
  .btn:hover { background: rgba(127,127,127,0.14); }
  .spacer { flex: 1; min-width: 4px; }
  .hint { color: var(--muted); font-size: 12px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  @media (max-width: 560px) { .hint { display: none; } }
  canvas { flex: 1; width: 100%; height: 100%; display: block; touch-action: none; cursor: crosshair; }
</style>
</head>
<body>
<div class="shell">
  <div class="bar">
    <div id="colors" style="display:flex;gap:6px;align-items:center;"></div>
    <button class="btn" id="undo">Undo</button>
    <button class="btn" id="clear">Clear</button>
    <span class="spacer"></span>
    <span class="hint" id="meta">Draw together or ask the agent to build anything here</span>
    <button class="btn" id="ask">Send to agent</button>
  </div>
  <canvas id="board"></canvas>
</div>
<script>
const PALETTE = ["#eef1f6", "#3b82f6", "#10b981", "#f59e0b", "#ef4444", "#a855f7"];
let color = PALETTE[1];
const colorsEl = document.getElementById("colors");
for (const c of PALETTE) {
  const b = document.createElement("button");
  b.className = "swatch" + (c === color ? " on" : "");
  b.style.background = c;
  b.onclick = () => {
    color = c;
    for (const el of colorsEl.children) el.classList.toggle("on", el === b);
  };
  colorsEl.appendChild(b);
}
const cv = document.getElementById("board");
const ctx = cv.getContext("2d");
let strokes = [];
let draft = null;

function resize() {
  const r = cv.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.max(1, Math.floor(r.width * dpr));
  cv.height = Math.max(1, Math.floor(r.height * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  draw();
}
function draw() {
  const r = cv.getBoundingClientRect();
  ctx.clearRect(0, 0, r.width, r.height);
  const all = draft ? [...strokes, draft] : strokes;
  for (const s of all) {
    if (!s || !Array.isArray(s.pts) || s.pts.length < 2) continue;
    ctx.strokeStyle = s.color || "#3b82f6";
    ctx.lineWidth = s.width || 2.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(s.pts[0][0] * r.width, s.pts[0][1] * r.height);
    for (let i = 1; i < s.pts.length; i++) ctx.lineTo(s.pts[i][0] * r.width, s.pts[i][1] * r.height);
    ctx.stroke();
  }
}
function norm(e) {
  const r = cv.getBoundingClientRect();
  return [+(Math.max(0, Math.min(1, (e.clientX - r.left) / Math.max(1, r.width)))).toFixed(4), +(Math.max(0, Math.min(1, (e.clientY - r.top) / Math.max(1, r.height)))).toFixed(4)];
}
cv.onpointerdown = (e) => {
  cv.setPointerCapture(e.pointerId);
  draft = { color, width: 2.5, pts: [norm(e)] };
  draw();
};
cv.onpointermove = (e) => {
  if (!draft) return;
  draft.pts.push(norm(e));
  draw();
};
const finish = () => {
  if (!draft) return;
  const done = draft;
  draft = null;
  if (done.pts.length >= 2) {
    strokes = [...strokes, done];
    window.pine?.state.patch([{ op: "push", path: ["strokes"], value: done, max: 400 }]);
  }
  draw();
};
cv.onpointerup = finish;
cv.onpointercancel = finish;

document.getElementById("undo").onclick = () => {
  if (!strokes.length) return;
  const next = strokes.slice(0, -1);
  strokes = next;
  window.pine?.state.set("strokes", next);
  draw();
};
document.getElementById("clear").onclick = () => {
  strokes = [];
  window.pine?.state.set("strokes", []);
  draw();
};
document.getElementById("ask").onclick = () => {
  window.pine?.send({ text: "Look at my sketch on the canvas", data: { strokeCount: strokes.length } });
};

window.pine?.state.watch((st) => {
  strokes = Array.isArray(st?.strokes) ? st.strokes : [];
  draw();
});
window.addEventListener("resize", resize);
resize();
</script>
</body>
</html>`;

// Exact template shipped in #846 (missing flex-shrink: 0 on .bar and #colors).
const LEGACY_STARTER_846 = blankCanvasHtml("__TITLE__")
	.replace("min-width: 0; flex-shrink: 0; overflow: hidden;", "min-width: 0; overflow: hidden;")
	.replace("display:flex;gap:6px;align-items:center;flex-shrink:0;", "display:flex;gap:6px;align-items:center;");

/**
 * If `html` matches an untouched earlier version of `blankCanvasHtml()`, return the
 * current starter HTML for `title`; otherwise return `null` so edited canvases are untouched.
 */
export function upgradeStarterCanvasHtml(html: string, title = "Playground"): string | null {
	if (!html.startsWith(STARTER_PREFIX) || html.length > 6500) return null;
	const normalized = html.replace(STARTER_TITLE_RE, "<title>__TITLE__</title>");
	if (normalized === LEGACY_STARTER_841 || normalized === LEGACY_STARTER_846) {
		return blankCanvasHtml(title);
	}
	return null;
}
