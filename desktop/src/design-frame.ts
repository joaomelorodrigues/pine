// The sandboxed artboard frame (design.html). Loaded inside `<iframe sandbox="allow-scripts">`
// with an opaque origin and strict DESIGN_CSP (`script-src 'self' blob: 'unsafe-eval'`,
// `connect-src 'none'`). All communication with Design.tsx flows over a private MessageChannel
// port transferred on boot before any design script runs, so design JavaScript can never spoof
// host messages or trigger file writes.
import { type DesignTokenMode, resolveRelativeAsset, rewriteCssUrls } from "../../src/design.ts";
import { applyCanvasOps, type CanvasActor, type CanvasCapabilities, type CanvasStateOp, EMPTY_CANVAS_CAPABILITIES, type SurfaceCursor } from "../../src/canvas.ts";

type ToolMode = "select" | "annotate" | "preview";

type PatchDomMsg =
	| { type: "patch-dom"; op: "setStyle"; nodeId: string; styles: Record<string, string | null> }
	| { type: "patch-dom"; op: "setText"; nodeId: string; text: string }
	| { type: "patch-dom"; op: "setAttr"; nodeId: string; name: string; value: string | null }
	| { type: "patch-dom"; op: "setToken"; name: string; value: string; mode?: string }
	| { type: "patch-dom"; op: "setTokens"; tokens: Array<{ name: string; value: string }>; mode?: string };

type InMsg =
	| {
			type: "render";
			file: string;
			html: string;
			/** Omit when assets are unchanged from the previous render to reuse existing blob URLs with zero transfer. */
			assets?: Record<string, { mime: string; data: string }>;
			selectedId?: string;
			mode: ToolMode;
			pinNodeIds?: string[];
	  }
	| PatchDomMsg
	| {
			type: "set-mode";
			mode?: DesignTokenMode;
			allModes?: DesignTokenMode[];
			overrides?: Array<{ name: string; value: string }>;
	  }
	| { type: "select"; nodeId?: string; scroll?: boolean }
	| { type: "select-selector"; selector: string; scroll?: boolean }
	| { type: "mode"; mode: ToolMode }
	| { type: "hover"; x: number; y: number }
	| { type: "hover-clear" }
	| { type: "pick"; x: number; y: number; annotate?: boolean }
	| { type: "dblclick"; x: number; y: number }
	| { type: "live-text"; nodeId: string; text: string }
	| { type: "live-style"; nodeId: string; styles: Record<string, string | null> }
	| { type: "resize-preview"; nodeId: string; width?: string; height?: string; left?: string; top?: string }
	| { type: "resize-commit"; nodeId: string; width?: string; height?: string; left?: string; top?: string }
	| { type: "measure"; selectedId?: string; pinNodeIds?: string[] }
	| {
			type: "canvas-render";
			id: string;
			version: number;
			html: string;
			assets?: Record<string, { mime: string; data: string }>;
			state: Record<string, unknown>;
			rev: number;
			me: { id: string; name: string; color: string; kind: "host" | "guest" | "agent"; role: "owner" | "chat" | "viewer" };
			presence: SurfaceCursor[];
			readOnly: boolean;
			capabilities?: CanvasCapabilities;
			guestModified?: boolean;
	  }
	| { type: "canvas-capabilities"; id: string; capabilities: CanvasCapabilities; guestModified?: boolean }
	| { type: "canvas-state"; id: string; rev: number; state: Record<string, unknown>; by?: CanvasActor }
	| { type: "canvas-presence-update"; id: string; entries: SurfaceCursor[] }
	| { type: "canvas-send-result"; reqId: string; ok: boolean; error?: string }
	| { type: "canvas-asset-result"; reqId: string; ok: boolean; path?: string; mime?: string; data?: string; error?: string }
	| { type: "canvas-host-result"; reqId: string; ok: boolean; value?: unknown; error?: string }
	| { type: "canvas-run"; runId: string; code: string };

interface BoxRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface ElementInfo {
	nodeId: string;
	dynamic?: boolean;
	tag: string;
	id?: string;
	classes: string[];
	selector: string;
	label: string;
	text?: string;
	html?: string;
	attrs: Record<string, string>;
	styles: Record<string, string>;
	rect: BoxRect;
}

// Private MessageChannel port transferred from Design.tsx before any design script executes.
// Capture MessagePort.prototype.postMessage before any artboard script can override it.
const nativePortPostMessage = MessagePort.prototype.postMessage;
let sendToHost: ((msg: Record<string, unknown>) => void) | null = null;
const tell = (msg: Record<string, unknown>) => {
	if (sendToHost) sendToHost(msg);
};

let currentFile = "";
let mode: ToolMode = "select";
let selectedId: string | undefined;
let lastHoverId: string | undefined;
let editingEl: HTMLElement | undefined;
let editingOrigText = "";
let pinNodeIds: string[] = [];
let renderSeq = 0;
let hasRenderedOnce = false;
let lastHadScripts = false;

const THEME_ATTRS = ["data-theme", "data-mode", "data-color-scheme"] as const;
let baseHtmlClass = "";
const baseThemeAttrs = new Map<string, string>();
let currentMode: DesignTokenMode | undefined;
let knownModes: DesignTokenMode[] = [];
let currentOverrides: Array<{ name: string; value: string }> = [];
const modeAppliedVarNames = new Set<string>();

// Capture native DOM getters before any artboard script can tamper with prototypes.
const nativeGetAttribute = Element.prototype.getAttribute;
const nativeHasAttribute = Element.prototype.hasAttribute;
const nativeInnerTextGet = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "innerText")?.get;
const nativeTextContentGet = Object.getOwnPropertyDescriptor(Node.prototype, "textContent")?.get;
const nativeElementFromPoint = Document.prototype.elementFromPoint;

// Hover needs an id, not a reference back to every element a script has ever drawn.
let dynSeq = 0;
const dynByEl = new WeakMap<Element, string>();
const inspected = new Map<string, WeakRef<HTMLElement | SVGElement>>();

function idOf(el: Element): { id: string; dynamic: boolean } {
	const staticId = el.getAttribute("data-pine-id");
	if (staticId) return { id: staticId, dynamic: false };
	let dyn = dynByEl.get(el);
	if (!dyn) {
		dyn = `dyn${++dynSeq}`;
		dynByEl.set(el, dyn);
	}
	return { id: dyn, dynamic: true };
}

// Persistent asset blob cache keyed by relative path so edits that don't touch images/fonts/CSS
// keep the exact same blob URLs (zero image flicker, zero redundant base64 decoding).
const blobCache = new Map<string, { mime: string; data: string; url: string; rawData?: string; depsSig?: string }>();
let currentAssetMap: Record<string, string> = {};
const INLINE_HANDLER_RE = /\bon[a-z]+\s*=/i;

// ---- Element inspection helpers ----------------------------------------------------------------

function findEl(nodeId: string | undefined): HTMLElement | SVGElement | undefined {
	if (!nodeId) return undefined;
	const cached = inspected.get(nodeId)?.deref();
	const dynamic = nodeId.startsWith("dyn");
	if (cached?.isConnected && (dynamic || cached.getAttribute("data-pine-id") === nodeId)) return cached;
	inspected.delete(nodeId);
	if (dynamic) return undefined;
	const found = document.querySelector(`[data-pine-id="${CSS.escape(nodeId)}"]`);
	if (!(found instanceof HTMLElement || found instanceof SVGElement)) return undefined;
	inspected.set(nodeId, new WeakRef(found));
	return found;
}

function designTarget(raw: EventTarget | null): HTMLElement | SVGElement | undefined {
	let cur = raw instanceof Node ? raw : null;
	let fallback: HTMLElement | SVGElement | undefined;
	while (cur) {
		if (cur instanceof HTMLElement || cur instanceof SVGElement) {
			const tag = cur.tagName.toLowerCase();
			if (tag === "html" || tag === "body") break;
			if (!fallback) fallback = cur;
			if (nativeHasAttribute.call(cur, "data-pine-id")) {
				// Prefer the actual clicked JS-rendered descendant over an opaque `#root`/`#app` wrapper.
				if (fallback !== cur && (cur.id === "root" || cur.id === "app" || cur.children.length > 0)) {
					return fallback;
				}
				return cur;
			}
		}
		cur = cur.parentNode;
	}
	return fallback;
}

function elementAt(x: number, y: number): HTMLElement | SVGElement | undefined {
	const raw = nativeElementFromPoint.call(document, x, y);
	return designTarget(raw);
}

/** Viewport-relative rect matching the iframe's rendered box on the parent canvas. */
function rectOf(el: Element): BoxRect {
	const r = el.getBoundingClientRect();
	return { x: r.left, y: r.top, width: r.width, height: r.height };
}

function labelOf(el: Element, rect: BoxRect): string {
	const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean)[0] : "";
	return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : cls ? `.${cls}` : ""} · ${Math.round(rect.width)}×${Math.round(rect.height)}`;
}

function selectorFor(el: Element): string {
	const parts: string[] = [];
	let cur: Element | null = el;
	while (cur && parts.length < 4) {
		const tag = cur.tagName.toLowerCase();
		if (cur.id && /^[A-Za-z_][\w-]*$/.test(cur.id)) {
			parts.unshift(`#${cur.id}`);
			break;
		}
		const cls = typeof cur.className === "string"
			? cur.className.trim().split(/\s+/).filter((c) => /^[A-Za-z_][\w-]*$/.test(c)).slice(0, 2)
			: [];
		let part = cls.length ? `${tag}.${cls.join(".")}` : tag;
		if (!cls.length && cur.parentElement) {
			let sameCount = 0;
			let sameIdx = 0;
			for (const c of cur.parentElement.children) {
				if (c.tagName === cur.tagName) {
					sameCount++;
					if (c === cur) sameIdx = sameCount;
				}
			}
			if (sameCount > 1) part += `:nth-of-type(${sameIdx})`;
		}
		parts.unshift(part);
		if (tag === "body" || tag === "html") break;
		cur = cur.parentElement;
	}
	return parts.join(" > ");
}

function rgbToHex(color: string): string {
	const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(color);
	if (!m) return color;
	const hex = (n: string) => Number(n).toString(16).padStart(2, "0");
	return `#${hex(m[1])}${hex(m[2])}${hex(m[3])}`;
}

const INSPECTED_ATTRS = ["id", "class", "style", "href", "target", "src", "alt", "title", "placeholder", "type", "role"] as const;

function describeElement(el: HTMLElement | SVGElement): ElementInfo {
	const { id: nodeId, dynamic } = idOf(el);
	inspected.set(nodeId, new WeakRef(el));
	const tag = el.tagName.toLowerCase();
	const id = el.id ? el.id.slice(0, 120) : undefined;
	const classes = typeof el.className === "string" ? el.className.trim().split(/\s+/).filter(Boolean).slice(0, 30) : [];
	const rect = rectOf(el);
	const cs = getComputedStyle(el);
	const styles: Record<string, string> = {
		color: rgbToHex(cs.color),
		fontFamily: cs.fontFamily,
		fontSize: cs.fontSize,
		fontWeight: cs.fontWeight,
		fontStyle: cs.fontStyle,
		lineHeight: cs.lineHeight,
		letterSpacing: cs.letterSpacing,
		textAlign: cs.textAlign,
		textTransform: cs.textTransform,
		textDecoration: cs.textDecorationLine || "none",
		whiteSpace: cs.whiteSpace,
		backgroundColor: cs.backgroundColor === "rgba(0, 0, 0, 0)" ? "transparent" : rgbToHex(cs.backgroundColor),
		...(cs.backgroundImage && cs.backgroundImage !== "none" ? { backgroundImage: cs.backgroundImage } : {}),
		opacity: cs.opacity,
		mixBlendMode: cs.mixBlendMode,
		border: cs.borderWidth !== "0px" ? `${cs.borderWidth} ${cs.borderStyle} ${rgbToHex(cs.borderColor)}` : "none",
		borderWidth: cs.borderTopWidth,
		borderStyle: cs.borderTopStyle,
		borderColor: rgbToHex(cs.borderTopColor),
		borderRadius: cs.borderRadius,
		borderTopLeftRadius: cs.borderTopLeftRadius,
		borderTopRightRadius: cs.borderTopRightRadius,
		borderBottomRightRadius: cs.borderBottomRightRadius,
		borderBottomLeftRadius: cs.borderBottomLeftRadius,
		display: cs.display,
		flexDirection: cs.flexDirection,
		flexWrap: cs.flexWrap,
		justifyContent: cs.justifyContent,
		alignItems: cs.alignItems,
		...(cs.gridTemplateColumns && cs.gridTemplateColumns !== "none" ? { gridTemplateColumns: cs.gridTemplateColumns } : {}),
		...(cs.gridTemplateRows && cs.gridTemplateRows !== "none" ? { gridTemplateRows: cs.gridTemplateRows } : {}),
		gap: cs.gap,
		width: `${Math.round(rect.width)}px`,
		height: `${Math.round(rect.height)}px`,
		minWidth: cs.minWidth,
		maxWidth: cs.maxWidth,
		minHeight: cs.minHeight,
		maxHeight: cs.maxHeight,
		overflow: cs.overflow,
		aspectRatio: cs.aspectRatio,
		objectFit: cs.objectFit,
		padding: cs.padding,
		paddingTop: cs.paddingTop,
		paddingRight: cs.paddingRight,
		paddingBottom: cs.paddingBottom,
		paddingLeft: cs.paddingLeft,
		margin: cs.margin,
		marginTop: cs.marginTop,
		marginRight: cs.marginRight,
		marginBottom: cs.marginBottom,
		marginLeft: cs.marginLeft,
		...(cs.boxShadow && cs.boxShadow !== "none" ? { boxShadow: cs.boxShadow } : {}),
		...(cs.textShadow && cs.textShadow !== "none" ? { textShadow: cs.textShadow } : {}),
		...(cs.filter && cs.filter !== "none" ? { filter: cs.filter } : {}),
		...(cs.backdropFilter && cs.backdropFilter !== "none" ? { backdropFilter: cs.backdropFilter } : {}),
		...(cs.transform && cs.transform !== "none" ? { transform: cs.transform } : {}),
		position: cs.position,
		top: cs.top,
		right: cs.right,
		bottom: cs.bottom,
		left: cs.left,
		zIndex: cs.zIndex,
	};
	const attrs: Record<string, string> = {};
	for (const k of INSPECTED_ATTRS) {
		const v = el.getAttribute(k);
		if (v !== null) attrs[k] = v.slice(0, 300);
	}
	// Strip ephemeral data-pine-id attributes without deep-cloning large DOM subtrees.
	const html = el.outerHTML.slice(0, 4000).replace(/\sdata-pine-id="[^"]*"/g, "").slice(0, 1400);
	const text = (el instanceof HTMLElement ? el.innerText : el.textContent ?? "").trim().slice(0, 500);
	return {
		nodeId,
		...(dynamic ? { dynamic: true } : {}),
		tag,
		...(id ? { id } : {}),
		classes,
		selector: selectorFor(el),
		label: labelOf(el, rect),
		...(text ? { text } : {}),
		...(html ? { html } : {}),
		attrs,
		styles,
		rect: {
			x: Math.round(rect.x),
			y: Math.round(rect.y),
			width: Math.round(rect.width),
			height: Math.round(rect.height),
		},
	};
}

function measurePinRects(ids: string[]): Record<string, BoxRect> {
	const out: Record<string, BoxRect> = {};
	for (const id of ids) {
		const el = findEl(id);
		if (el) out[id] = rectOf(el);
	}
	return out;
}

function emitRects() {
	const selEl = findEl(selectedId);
	const selRect = selEl ? rectOf(selEl) : null;
	tell({
		type: "rects",
		selected: selEl && selRect ? { nodeId: selectedId, rect: selRect, label: labelOf(selEl, selRect), dynamic: selectedId?.startsWith("dyn") || false } : null,
		pinRects: measurePinRects(pinNodeIds),
	});
}

// ---- Inline text editing -----------------------------------------------------------------------

let editingNodeId = "";

function readInlineText(el: HTMLElement): string {
	const raw = nativeInnerTextGet ? nativeInnerTextGet.call(el) : nativeTextContentGet ? nativeTextContentGet.call(el) : el.innerText;
	return String(raw ?? "").replace(/\r/g, "");
}

function finishInlineEdit(commit: boolean) {
	if (!editingEl) return;
	const el = editingEl;
	const nodeId = editingNodeId;
	const nextText = readInlineText(el);
	el.contentEditable = "false";
	editingEl = undefined;
	editingNodeId = "";
	if (commit && nodeId && nextText !== editingOrigText) {
		tell({ type: "text-edit", nodeId, text: nextText });
	} else if (!commit) {
		el.textContent = editingOrigText;
	}
	tell({ type: "editing", active: false });
	emitRects();
}

function startInlineEdit(el: HTMLElement) {
	const nodeId = nativeGetAttribute.call(el, "data-pine-id") ?? "";
	if (!nodeId || el.children.length > 0) return;
	finishInlineEdit(true);
	editingEl = el;
	editingNodeId = nodeId;
	editingOrigText = readInlineText(el);
	el.contentEditable = "true";
	tell({ type: "editing", active: true, nodeId });
	el.focus();
	const sel = window.getSelection();
	if (sel) {
		const range = document.createRange();
		range.selectNodeContents(el);
		sel.removeAllRanges();
		sel.addRange(range);
	}
}

// ---- Document event listeners (active during inline text edit or preview mode) -----------------

document.addEventListener(
	"keydown",
	(e) => {
		if (editingEl) {
			if (!e.isTrusted) return;
			if (e.key === "Escape") {
				e.preventDefault();
				finishInlineEdit(false);
			} else if (e.key === "Enter" && !e.shiftKey) {
				e.preventDefault();
				finishInlineEdit(true);
			}
			return;
		}
		if (!canvasMode && e.code === "Space" && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
			const tag = (e.target instanceof Element ? e.target.tagName : "").toLowerCase();
			if (tag !== "input" && tag !== "textarea" && !(e.target instanceof HTMLElement && e.target.isContentEditable)) {
				e.preventDefault();
				tell({ type: "space", held: true });
			}
		}
	},
	true,
);

document.addEventListener(
	"keyup",
	(e) => {
		if (!canvasMode && e.code === "Space") tell({ type: "space", held: false });
	},
	true,
);

window.addEventListener("blur", (e) => {
	tell({ type: "space", held: false });
	if (editingEl && e.isTrusted) finishInlineEdit(true);
});

document.addEventListener(
	"focusout",
	(e) => {
		if (editingEl && e.isTrusted && e.target === editingEl) finishInlineEdit(true);
	},
	true,
);

let scrollRaf = 0;
window.addEventListener(
	"scroll",
	() => {
		if (scrollRaf || (!selectedId && !pinNodeIds.length)) return;
		scrollRaf = requestAnimationFrame(() => {
			scrollRaf = 0;
			emitRects();
		});
	},
	{ passive: true },
);

function canScrollElement(el: Element, dx: number, dy: number): boolean {
	const cs = window.getComputedStyle(el);
	const allowY = cs.overflowY === "auto" || cs.overflowY === "scroll" || cs.overflowY === "overlay";
	const allowX = cs.overflowX === "auto" || cs.overflowX === "scroll" || cs.overflowX === "overlay";
	const canY =
		allowY &&
		((dy > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) ||
			(dy < 0 && el.scrollTop > 1));
	const canX =
		allowX &&
		((dx > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) ||
			(dx < 0 && el.scrollLeft > 1));
	return canY || canX;
}

function canScrollInner(target: EventTarget | null, dx: number, dy: number): boolean {
	let node: Element | null = target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
	const root = document.scrollingElement ?? document.documentElement;
	while (node && node !== root && node !== document.body) {
		if (canScrollElement(node, dx, dy)) return true;
		node = node.parentElement;
	}
	if (!root) return false;
	const canY =
		(dy > 0 && root.scrollTop + root.clientHeight < root.scrollHeight - 1) ||
		(dy < 0 && root.scrollTop > 1);
	const canX =
		(dx > 0 && root.scrollLeft + root.clientWidth < root.scrollWidth - 1) ||
		(dx < 0 && root.scrollLeft > 1);
	return canY || canX;
}

window.addEventListener(
	"wheel",
	(e) => {
		if (canvasMode) return;
		const zoomGesture = e.ctrlKey || e.metaKey;
		if (!zoomGesture && mode === "preview" && canScrollInner(e.target, e.deltaX, e.deltaY)) return;
		e.preventDefault();
		tell({
			type: "wheel",
			deltaX: e.deltaX,
			deltaY: e.deltaY,
			deltaMode: e.deltaMode,
			ctrlKey: e.ctrlKey,
			metaKey: e.metaKey,
			shiftKey: e.shiftKey,
			clientX: e.clientX,
			clientY: e.clientY,
		});
	},
	{ passive: false, capture: true },
);

let lastGestureScale = 1;
window.addEventListener(
	"gesturestart",
	(e) => {
		if (canvasMode) return;
		e.preventDefault();
		const ge = e as Event & { scale?: number };
		lastGestureScale = typeof ge.scale === "number" && ge.scale > 0 ? ge.scale : 1;
	},
	{ passive: false, capture: true } as AddEventListenerOptions,
);
window.addEventListener(
	"gesturechange",
	(e) => {
		if (canvasMode) return;
		e.preventDefault();
		const ge = e as Event & { scale?: number; clientX?: number; clientY?: number };
		const scale = typeof ge.scale === "number" && ge.scale > 0 ? ge.scale : 1;
		const factor = scale / (lastGestureScale || 1);
		lastGestureScale = scale;
		if (Number.isFinite(factor) && factor > 0 && Math.abs(factor - 1) > 1e-4) {
			tell({
				type: "pinch",
				factor,
				clientX: typeof ge.clientX === "number" ? ge.clientX : window.innerWidth / 2,
				clientY: typeof ge.clientY === "number" ? ge.clientY : window.innerHeight / 2,
			});
		}
	},
	{ passive: false, capture: true } as AddEventListenerOptions,
);
window.addEventListener(
	"gestureend",
	(e) => {
		if (canvasMode) return;
		e.preventDefault();
		lastGestureScale = 1;
	},
	{ passive: false, capture: true } as AddEventListenerOptions,
);

// ---- Asset blob caching & in-place DOM reconciliation ------------------------------------------

function base64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
	const bin = atob(b64);
	const out = new Uint8Array(new ArrayBuffer(bin.length));
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function rewriteJsModuleImports(js: string, baseFile: string, assetMap: Record<string, string>): string {
	return js.replace(
		/((?:\bfrom\s*|\bimport\s*|\bimport\s*\(\s*))(['"])(\.{1,2}\/[^'"]+)\2/g,
		(full, prefix: string, q: string, spec: string) => {
			const resolved = resolveRelativeAsset(baseFile, spec);
			if (!resolved || !Object.hasOwn(assetMap, resolved)) return full;
			return `${prefix}${q}${assetMap[resolved]}${q}`;
		},
	);
}

function buildAssetUrls(assets: Record<string, { mime: string; data: string }>): Record<string, string> {
	for (const [rel, cached] of blobCache) {
		if (!(rel in assets)) {
			URL.revokeObjectURL(cached.url);
			blobCache.delete(rel);
		}
	}
	const map: Record<string, string> = {};
	const nonCssParts: string[] = [];
	const isJs = (rel: string) => /\.(?:m?js)$/i.test(rel);
	for (const [rel, info] of Object.entries(assets)) {
		if (rel.toLowerCase().endsWith(".css") || isJs(rel)) continue;
		const prev = blobCache.get(rel);
		if (prev && prev.data === info.data && prev.mime === info.mime) {
			map[rel] = prev.url;
			nonCssParts.push(`${rel}=${prev.url}`);
			continue;
		}
		if (prev) URL.revokeObjectURL(prev.url);
		const url = URL.createObjectURL(new Blob([base64ToBytes(info.data)], { type: info.mime }));
		blobCache.set(rel, { mime: info.mime, data: info.data, url });
		map[rel] = url;
		nonCssParts.push(`${rel}=${url}`);
	}
	const depsSig = nonCssParts.join("|");
	for (const [rel, info] of Object.entries(assets)) {
		if (!rel.toLowerCase().endsWith(".css")) continue;
		const prev = blobCache.get(rel);
		if (prev && prev.rawData === info.data && prev.depsSig === depsSig) {
			map[rel] = prev.url;
			continue;
		}
		const rawCss = new TextDecoder().decode(base64ToBytes(info.data));
		const rewritten = rewriteCssUrls(rawCss, rel, map);
		if (prev && prev.data === rewritten && prev.mime === "text/css; charset=utf-8") {
			prev.rawData = info.data;
			prev.depsSig = depsSig;
			map[rel] = prev.url;
			continue;
		}
		if (prev) URL.revokeObjectURL(prev.url);
		const url = URL.createObjectURL(new Blob([rewritten], { type: "text/css; charset=utf-8" }));
		blobCache.set(rel, { mime: "text/css; charset=utf-8", data: rewritten, url, rawData: info.data, depsSig });
		map[rel] = url;
	}
	// Two-pass JS/MJS blob URLs so static relative ES module imports resolve to sibling blob URLs.
	const jsEntries = Object.entries(assets).filter(([rel]) => isJs(rel));
	if (jsEntries.length) {
		const rawJs = new Map<string, string>();
		for (const [rel, info] of jsEntries) {
			const code = new TextDecoder().decode(base64ToBytes(info.data));
			rawJs.set(rel, code);
			const prev = blobCache.get(rel);
			if (prev) URL.revokeObjectURL(prev.url);
			const url = URL.createObjectURL(new Blob([code], { type: "text/javascript; charset=utf-8" }));
			blobCache.set(rel, { mime: "text/javascript; charset=utf-8", data: code, url, rawData: info.data });
			map[rel] = url;
		}
		for (const [rel, code] of rawJs) {
			const rewritten = rewriteJsModuleImports(code, rel, map);
			if (rewritten === code) continue;
			const prev = blobCache.get(rel);
			if (prev) URL.revokeObjectURL(prev.url);
			const url = URL.createObjectURL(new Blob([rewritten], { type: "text/javascript; charset=utf-8" }));
			blobCache.set(rel, { mime: "text/javascript; charset=utf-8", data: rewritten, url, rawData: assets[rel]?.data });
			map[rel] = url;
		}
	}
	return map;
}

function isExecutableScriptType(typeAttr: string | null): "classic" | "module" | "data" {
	const t = (typeAttr ?? "").trim().toLowerCase();
	if (!t || t === "text/javascript" || t === "application/javascript" || t === "application/ecmascript" || t === "text/ecmascript") {
		return "classic";
	}
	if (t === "module") return "module";
	return "data";
}

function waitForLoad(el: HTMLLinkElement | HTMLScriptElement, timeout: number): Promise<void> {
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			el.removeEventListener("load", done);
			el.removeEventListener("error", done);
			resolve();
		};
		const timer = window.setTimeout(done, timeout);
		el.addEventListener("load", done);
		el.addEventListener("error", done);
	});
}

function runBlobScript(
	src: string,
	isModule: boolean,
	opts?: { external?: boolean; crossOrigin?: string | null; integrity?: string | null; noModule?: boolean },
): Promise<void> {
	const el = document.createElement("script");
	el.setAttribute("data-pine-design-script", "1");
	if (isModule) el.type = "module";
	if (opts?.noModule) el.noModule = true;
	if (opts?.crossOrigin !== undefined && opts.crossOrigin !== null) el.crossOrigin = opts.crossOrigin;
	if (opts?.integrity) el.integrity = opts.integrity;
	if (opts?.external) el.referrerPolicy = "no-referrer";
	el.src = src;
	const loaded = waitForLoad(el, opts?.external ? 15_000 : 4_000);
	document.body.appendChild(el);
	return loaded;
}

function bindInlineEventHandlers(root: ParentNode): boolean {
	let bound = false;
	const check = (el: Element) => {
		for (const attr of [...el.attributes]) {
			const name = attr.name.toLowerCase();
			if (!name.startsWith("on") || name.length <= 2) continue;
			const code = attr.value;
			el.removeAttribute(attr.name);
			try {
				const fn = new Function("event", code) as (ev: Event) => unknown;
				bound = true;
				el.addEventListener(name.slice(2), (ev) => {
					try {
						fn.call(el, ev);
					} catch {
						// ignore design handler runtime error
					}
				});
			} catch {
				// ignore invalid handler syntax
			}
		}
	};
	if (root instanceof Element) check(root);
	for (const el of root.querySelectorAll("*")) check(el);
	return bound;
}

/** Syncs attributes from `src` onto `dst` without touching unchanged attributes (prevents <img> reload flashes). */
function syncAttrs(dst: Element, src: Element, skipPrefix?: string, skipName?: string) {
	for (let i = dst.attributes.length - 1; i >= 0; i--) {
		const name = dst.attributes[i].name;
		if (name === skipName) continue;
		if (!src.hasAttribute(name)) dst.removeAttribute(name);
	}
	for (let i = 0; i < src.attributes.length; i++) {
		const a = src.attributes[i];
		if (skipPrefix && a.name.toLowerCase().startsWith(skipPrefix)) continue;
		if (dst.getAttribute(a.name) !== a.value) dst.setAttribute(a.name, a.value);
	}
}

/** Reconciles `<head>` styles/links in place so editing a `<style>` never reloads unchanged `<link>` stylesheets. */
async function reconcileHead(nextHeadNodes: Element[], seq: number): Promise<boolean> {
	const existing = [...document.head.querySelectorAll("[data-pine-design-head]")];
	const reused = new Set<Element>();
	const linkWaits: Promise<void>[] = [];
	const desiredOrder: Element[] = [];

	for (const src of nextHeadNodes) {
		const tag = src.tagName;
		let match: Element | undefined;
		// 1. Prefer exact match (identical <link>, <style>, or data <script>) so nothing reloads.
		if (tag === "LINK") {
			const href = src.getAttribute("href");
			const rel = src.getAttribute("rel");
			match = existing.find((e) => !reused.has(e) && e.tagName === "LINK" && e.getAttribute("href") === href && e.getAttribute("rel") === rel);
		} else if (tag === "STYLE") {
			const text = src.textContent ?? "";
			match = existing.find((e) => !reused.has(e) && e.tagName === "STYLE" && (e.textContent ?? "") === text);
			if (!match) {
				// Update an unused existing <style> in place instead of tearing it down and flashing FOUC.
				match = existing.find((e) => !reused.has(e) && e.tagName === "STYLE");
				if (match) match.textContent = text;
			}
		} else {
			match = existing.find((e) => !reused.has(e) && e.tagName === tag && e.textContent === src.textContent && e.getAttribute("type") === src.getAttribute("type"));
		}

		if (match) {
			syncAttrs(match, src, undefined, "data-pine-design-head");
			reused.add(match);
			desiredOrder.push(match);
		} else {
			const adopted = document.importNode(src, true) as Element;
			adopted.setAttribute("data-pine-design-head", "1");
			if (adopted instanceof HTMLLinkElement && adopted.rel.toLowerCase().includes("stylesheet") && adopted.href.startsWith("blob:")) {
				linkWaits.push(waitForLoad(adopted, 450));
			}
			document.head.appendChild(adopted);
			desiredOrder.push(adopted);
		}
	}

	if (linkWaits.length) await Promise.all(linkWaits);
	if (seq !== renderSeq) return false;
	for (const old of existing) {
		if (!reused.has(old)) old.remove();
	}
	// Preserve cascade order only when order actually drifted.
	let prev: Element | null = null;
	for (const node of desiredOrder) {
		if (prev && prev.nextElementSibling !== node) {
			prev.after(node);
		}
		prev = node;
	}
	return true;
}

/** Morphs `dst`'s children in place against `src`'s children, preserving existing elements (`<img>`, animations, etc.). */
function morphChildren(dst: Element, src: Element) {
	const oldNodes = [...dst.childNodes];
	const oldByPineId = new Map<string, Element>();
	for (const n of oldNodes) {
		if (n instanceof Element) {
			const pid = n.getAttribute("data-pine-id");
			if (pid) oldByPineId.set(pid, n);
		}
	}
	const srcChildren = [...src.childNodes];
	let cursor: ChildNode | null = dst.firstChild;

	for (let i = 0; i < srcChildren.length; i++) {
		const s = srcChildren[i];
		if (s instanceof Element) {
			const pid = s.getAttribute("data-pine-id");
			let match: Element | undefined;
			if (pid) {
				const byId = oldByPineId.get(pid);
				if (byId && byId.tagName === s.tagName && byId.namespaceURI === s.namespaceURI) {
					match = byId;
					oldByPineId.delete(pid);
				}
			}
			if (!match && cursor instanceof Element && cursor.tagName === s.tagName && cursor.namespaceURI === s.namespaceURI && cursor.tagName !== "SCRIPT" && cursor.tagName !== "IFRAME") {
				const curPid = cursor.getAttribute("data-pine-id");
				if (!curPid || !pid || curPid === pid) match = cursor;
			}
			if (match) {
				if (match !== cursor) dst.insertBefore(match, cursor);
				else cursor = cursor.nextSibling;
				syncAttrs(match, s);
				if (match.tagName === "TEXTAREA" || match.tagName === "STYLE") {
					if (match.textContent !== s.textContent) match.textContent = s.textContent;
				} else {
					morphChildren(match, s);
				}
				continue;
			}
			const imported = document.importNode(s, true);
			dst.insertBefore(imported, cursor);
			continue;
		}
		if (cursor && cursor.nodeType === s.nodeType) {
			if (cursor.nodeValue !== s.nodeValue) cursor.nodeValue = s.nodeValue;
			cursor = cursor.nextSibling;
		} else {
			const imported = document.importNode(s, true);
			dst.insertBefore(imported, cursor);
		}
	}

	while (cursor) {
		const next = cursor.nextSibling;
		cursor.remove();
		cursor = next;
	}
}

async function renderDocument(msg: Extract<InMsg, { type: "render" }>) {
	const seq = ++renderSeq;
	finishInlineEdit(false);
	const sameFile = hasRenderedOnce && currentFile === msg.file;
	if (hasRenderedOnce && !sameFile) {
		currentMode = undefined;
		knownModes = [];
		currentOverrides = [];
	}
	currentFile = msg.file;
	mode = msg.mode;
	selectedId = msg.selectedId;
	pinNodeIds = msg.pinNodeIds ?? [];
	lastHoverId = undefined;
	inspected.clear();
	const scrollX = window.scrollX;
	const scrollY = window.scrollY;

	for (const old of document.querySelectorAll("[data-pine-design-script]")) old.remove();

	let html = msg.html;
	const map = msg.assets !== undefined ? (currentAssetMap = buildAssetUrls(msg.assets)) : currentAssetMap;
	for (const [rel, blobUrl] of Object.entries(map)) {
		if (html.includes(rel)) html = html.split(`pine-asset://${rel}`).join(blobUrl);
	}

	const parsed = new DOMParser().parseFromString(html, "text/html");
	for (const ns of parsed.querySelectorAll("noscript")) ns.remove();

	interface PendingScript {
		kind: "classic" | "module";
		src?: string;
		code?: string;
		external?: boolean;
		crossOrigin?: string | null;
		integrity?: string | null;
		noModule?: boolean;
	}
	const pendingScripts: PendingScript[] = [];
	const externalScripts: string[] = [];
	for (const s of [...parsed.querySelectorAll("script")]) {
		const kind = isExecutableScriptType(s.getAttribute("type"));
		if (kind === "data") continue;
		const srcAttr = s.getAttribute("src")?.trim();
		s.remove();
		if (srcAttr) {
			if (srcAttr.startsWith("blob:")) {
				pendingScripts.push({ kind, src: srcAttr });
			} else if (canvasMode && (/^https:\/\//i.test(srcAttr) || srcAttr.startsWith("//"))) {
				pendingScripts.push({
					kind,
					src: srcAttr.startsWith("//") ? `https:${srcAttr}` : srcAttr,
					external: true,
					crossOrigin: s.getAttribute("crossorigin"),
					integrity: s.getAttribute("integrity"),
					noModule: s.hasAttribute("nomodule"),
				});
			} else if (/^https?:\/\//i.test(srcAttr) || srcAttr.startsWith("//")) {
				externalScripts.push(srcAttr);
			}
		} else {
			const code = s.textContent ?? "";
			if (code.trim()) pendingScripts.push({ kind, code });
		}
	}

	baseHtmlClass = parsed.documentElement.getAttribute("class") ?? "";
	baseThemeAttrs.clear();
	for (const attr of THEME_ATTRS) {
		const val = parsed.documentElement.getAttribute(attr);
		if (val !== null) baseThemeAttrs.set(attr, val);
	}
	syncAttrs(document.documentElement, parsed.documentElement, "on", "lang");
	modeAppliedVarNames.clear();
	if (currentMode) applyModeToDocument(currentMode, knownModes, currentOverrides);

	const headNodes = [...parsed.head.children].filter((c) => {
		const tag = c.tagName.toLowerCase();
		return tag === "style" || tag === "link" || tag === "script";
	});
	if (!(await reconcileHead(headNodes, seq))) return;

	syncAttrs(document.body, parsed.body);
	const canMorph = sameFile && !pendingScripts.length && !lastHadScripts;
	if (canMorph) {
		morphChildren(document.body, parsed.body);
	} else {
		document.body.replaceChildren(...[...parsed.body.childNodes].map((n) => document.importNode(n, true)));
	}
	let inlineHandlersBound = INLINE_HANDLER_RE.test(html) ? bindInlineEventHandlers(document.body) : false;
	if (scrollX || scrollY) window.scrollTo(scrollX, scrollY);

	hasRenderedOnce = true;
	lastHadScripts = pendingScripts.length > 0 || inlineHandlersBound;

	if (pendingScripts.length) {
		for (const ps of pendingScripts) {
			if (seq !== renderSeq) return;
			if (ps.src) {
				await runBlobScript(ps.src, ps.kind === "module", {
					external: ps.external,
					crossOrigin: ps.crossOrigin,
					integrity: ps.integrity,
					noModule: ps.noModule,
				});
			} else if (ps.code) {
				// Isolate classic canvas scripts in a block scope so top-level `const`/`let` never collide across renders.
				const body = canvasMode && ps.kind === "classic" ? `{ ${ps.code}\n}` : ps.code;
				const url = URL.createObjectURL(new Blob([body], { type: "text/javascript; charset=utf-8" }));
				try {
					await runBlobScript(url, ps.kind === "module");
				} finally {
					URL.revokeObjectURL(url);
				}
			}
		}
		if (seq !== renderSeq) return;
		try {
			document.dispatchEvent(new Event("DOMContentLoaded", { bubbles: true }));
			window.dispatchEvent(new Event("load"));
		} catch {
			// ignore design lifecycle errors
		}
		await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
		if (seq !== renderSeq) return;
		// Re-bind any `on*` inline handlers inserted dynamically via innerHTML so they work cleanly under CSP.
		inlineHandlersBound = bindInlineEventHandlers(document.body) || inlineHandlersBound;
	}

	const selEl = findEl(selectedId);
	if (selEl) tell({ type: "selected", selection: describeElement(selEl), silent: true });
	const selRect = selEl ? rectOf(selEl) : null;
	tell({
		type: "rendered",
		file: currentFile,
		hasScripts: pendingScripts.length > 0 || inlineHandlersBound,
		externalScripts,
		scrollWidth: document.documentElement.scrollWidth,
		scrollHeight: document.documentElement.scrollHeight,
		selected: selEl && selRect ? { nodeId: selectedId, rect: selRect, label: labelOf(selEl, selRect), dynamic: selectedId?.startsWith("dyn") || false } : null,
		pinRects: measurePinRects(pinNodeIds),
	});
	if (document.fonts?.ready) {
		void document.fonts.ready.then(() => {
			if (seq === renderSeq && currentFile === msg.file) emitRects();
		});
	}
	if (pendingScripts.length) {
		const initialHeight = document.documentElement.scrollHeight;
		window.setTimeout(() => {
			if (seq !== renderSeq || currentFile !== msg.file) return;
			const nextHeight = document.documentElement.scrollHeight;
			if (Math.abs(nextHeight - initialHeight) > 16) {
				const curEl = findEl(selectedId);
				const curRect = curEl ? rectOf(curEl) : null;
				tell({
					type: "rendered",
					file: currentFile,
					hasScripts: true,
					externalScripts,
					scrollWidth: document.documentElement.scrollWidth,
					scrollHeight: nextHeight,
					selected: curEl && curRect ? { nodeId: selectedId, rect: curRect, label: labelOf(curEl, curRect), dynamic: selectedId?.startsWith("dyn") || false } : null,
					pinRects: measurePinRects(pinNodeIds),
				});
			}
		}, 250);
	}
}

function applyModeToDocument(
	nextMode?: DesignTokenMode,
	allModes?: DesignTokenMode[],
	overrides?: Array<{ name: string; value: string }>,
) {
	currentMode = nextMode;
	if (allModes !== undefined) knownModes = [...allModes];
	if (overrides !== undefined) currentOverrides = overrides.map((o) => ({ name: o.name, value: o.value }));

	const htmlEl = document.documentElement;

	// Restore base className and theme attributes, and clear previously applied inline vars.
	if (baseHtmlClass) htmlEl.setAttribute("class", baseHtmlClass);
	else htmlEl.removeAttribute("class");
	for (const attr of THEME_ATTRS) {
		const baseVal = baseThemeAttrs.get(attr);
		if (baseVal !== undefined) htmlEl.setAttribute(attr, baseVal);
		else htmlEl.removeAttribute(attr);
	}
	for (const name of modeAppliedVarNames) {
		htmlEl.style.removeProperty(name);
	}
	modeAppliedVarNames.clear();

	// Strip any class/attr belonging to known modes so switching back to "default" clears e.g. initial
	// `<html class="dark">` or `<html data-theme="dark">`.
	for (const km of knownModes) {
		if (km.apply.kind === "class") {
			htmlEl.classList.remove(km.apply.name);
		} else if (km.apply.kind === "attr") {
			if (htmlEl.getAttribute(km.apply.name) === km.apply.value) {
				htmlEl.removeAttribute(km.apply.name);
			}
		}
	}
	if (htmlEl.hasAttribute("class") && !htmlEl.getAttribute("class")?.trim()) {
		htmlEl.removeAttribute("class");
	}

	if (!nextMode || nextMode.apply.kind === "default") return;
	if (nextMode.apply.kind === "class") {
		htmlEl.classList.add(nextMode.apply.name);
	} else if (nextMode.apply.kind === "attr") {
		htmlEl.setAttribute(nextMode.apply.name, nextMode.apply.value);
	} else if (nextMode.apply.kind === "media") {
		for (const ov of currentOverrides) {
			if (!ov.name.startsWith("--")) continue;
			htmlEl.style.setProperty(ov.name, ov.value);
			modeAppliedVarNames.add(ov.name);
		}
	}
}

function applyTokenToDom(name: string, value: string, targetMode?: string) {
	const activeModeId = currentMode?.id ?? "default";
	if (!targetMode || targetMode === "default") {
		const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const re = new RegExp(`(${escaped}\\s*:\\s*)([^;{}]+)(;)`);
		for (const styleEl of document.head.querySelectorAll("style[data-pine-design-head]")) {
			const raw = styleEl.textContent ?? "";
			if (re.test(raw)) {
				styleEl.textContent = raw.replace(re, `$1${value}$3`);
				break;
			}
		}
	}
	if (!targetMode || targetMode === activeModeId) {
		document.documentElement.style.setProperty(name, value);
		modeAppliedVarNames.add(name);
		if (currentMode?.apply.kind === "media") {
			const idx = currentOverrides.findIndex((o) => o.name === name);
			if (idx >= 0) currentOverrides[idx] = { name, value };
			else currentOverrides.push({ name, value });
		}
	}
}

/** Applies a surgical direct edit in place (works on both static and scripted pages with zero flicker). */
function applyPatchDom(m: PatchDomMsg) {
	if (m.op === "setToken") {
		applyTokenToDom(m.name, m.value, m.mode);
		const selEl = findEl(selectedId);
		if (selEl) tell({ type: "selected", selection: describeElement(selEl), silent: true });
		emitRects();
		return;
	}
	if (m.op === "setTokens") {
		for (const tok of m.tokens) applyTokenToDom(tok.name, tok.value, m.mode);
		const selEl = findEl(selectedId);
		if (selEl) tell({ type: "selected", selection: describeElement(selEl), silent: true });
		emitRects();
		return;
	}
	const el = findEl(m.nodeId);
	if (!el) return;
	if (m.op === "setStyle") {
		for (const [k, v] of Object.entries(m.styles)) {
			if (v === null || v === "") el.style.removeProperty(k);
			else el.style.setProperty(k, v);
		}
	} else if (m.op === "setText") {
		el.textContent = m.text;
	} else if (m.op === "setAttr") {
		if (m.value === null || m.value === "") el.removeAttribute(m.name);
		else el.setAttribute(m.name, m.value);
	}
	if (m.nodeId === selectedId) {
		tell({ type: "selected", selection: describeElement(el), silent: true });
	}
	emitRects();
}

function handleMessage(m: InMsg) {
	if (!m || typeof m !== "object") return;
	if (m.type === "render") {
		void renderDocument(m);
		return;
	}
	if (m.type === "patch-dom") {
		applyPatchDom(m);
		return;
	}
	if (m.type === "set-mode") {
		applyModeToDocument(m.mode, m.allModes, m.overrides ?? []);
		const selEl = findEl(selectedId);
		if (selEl) tell({ type: "selected", selection: describeElement(selEl), silent: true });
		emitRects();
		return;
	}
	if (m.type === "select") {
		selectedId = m.nodeId;
		const el = findEl(selectedId);
		if (el && m.scroll) el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
		tell({ type: "selected", selection: el ? describeElement(el) : null, silent: true, pulse: Boolean(m.scroll) });
		return;
	}
	if (m.type === "select-selector") {
		const raw = typeof m.selector === "string" ? m.selector.trim() : "";
		const css = raw.startsWith("<") && raw.endsWith(">") ? raw.slice(1, -1).trim() : raw;
		let el: HTMLElement | SVGElement | undefined;
		if (css) {
			try {
				const found = document.querySelector(css);
				if (found instanceof HTMLElement || found instanceof SVGElement) el = found;
			} catch {
				// Invalid CSS selector; ignore cleanly.
			}
		}
		if (el) {
			const info = describeElement(el);
			selectedId = info.nodeId;
			if (m.scroll) el.scrollIntoView({ behavior: "smooth", block: "center", inline: "center" });
			tell({ type: "selected", selection: info, silent: true, pulse: Boolean(m.scroll) });
		} else {
			tell({ type: "selected", selection: null, silent: true, pulse: Boolean(m.scroll) });
		}
		return;
	}
	if (m.type === "mode") {
		mode = m.mode;
		if (mode !== "select") finishInlineEdit(true);
		return;
	}
	if (m.type === "hover") {
		if (mode === "preview" || editingEl) return;
		const el = elementAt(m.x, m.y);
		const info = el ? idOf(el) : undefined;
		const id = info?.id;
		if (id === lastHoverId) return;
		lastHoverId = id;
		if (!el || !id || id === selectedId) {
			tell({ type: "hovered", target: null });
			return;
		}
		const rect = rectOf(el);
		tell({ type: "hovered", target: rect.width > 0 || rect.height > 0 ? { nodeId: id, rect, label: labelOf(el, rect), dynamic: info?.dynamic } : null });
		return;
	}
	if (m.type === "hover-clear") {
		if (lastHoverId !== undefined) {
			lastHoverId = undefined;
			tell({ type: "hovered", target: null });
		}
		return;
	}
	if (m.type === "pick") {
		if (editingEl) finishInlineEdit(true);
		const el = elementAt(m.x, m.y);
		if (!el) {
			selectedId = undefined;
			tell({ type: "selected", selection: null });
			return;
		}
		const info = describeElement(el);
		selectedId = info.nodeId;
		lastHoverId = undefined;
		if (m.annotate) {
			tell({ type: "pin-at", x: Math.round(m.x), y: Math.round(m.y), selection: info });
		} else {
			tell({ type: "selected", selection: info });
		}
		return;
	}
	if (m.type === "dblclick") {
		if (mode !== "select") return;
		const el = elementAt(m.x, m.y);
		if (!(el instanceof HTMLElement)) return;
		const info = describeElement(el);
		selectedId = info.nodeId;
		tell({ type: "selected", selection: info, silent: true });
		if (!info.dynamic) startInlineEdit(el);
		return;
	}
	if (m.type === "live-text") {
		const el = findEl(m.nodeId);
		if (!el) return;
		el.textContent = m.text;
		const rect = rectOf(el);
		tell({ type: "selected-rect", nodeId: m.nodeId, rect, label: labelOf(el, rect), dynamic: m.nodeId.startsWith("dyn") });
		return;
	}
	if (m.type === "live-style") {
		const el = findEl(m.nodeId);
		if (!el) return;
		for (const [k, v] of Object.entries(m.styles)) {
			if (v === null || v === "") el.style.removeProperty(k);
			else el.style.setProperty(k, v);
		}
		const rect = rectOf(el);
		tell({ type: "selected-rect", nodeId: m.nodeId, rect, label: labelOf(el, rect), dynamic: m.nodeId.startsWith("dyn") });
		return;
	}
	if (m.type === "resize-preview") {
		const el = findEl(m.nodeId);
		if (!el) return;
		if (m.width !== undefined) el.style.width = m.width;
		if (m.height !== undefined) el.style.height = m.height;
		if (m.left !== undefined) el.style.left = m.left;
		if (m.top !== undefined) el.style.top = m.top;
		const rect = rectOf(el);
		tell({ type: "selected-rect", nodeId: m.nodeId, rect, label: labelOf(el, rect), dynamic: m.nodeId.startsWith("dyn") });
		return;
	}
	if (m.type === "resize-commit") {
		const el = findEl(m.nodeId);
		if (!el) return;
		const rect = rectOf(el);
		tell({
			type: "resize",
			nodeId: m.nodeId,
			...(m.width !== undefined ? { width: `${Math.round(rect.width)}px` } : {}),
			...(m.height !== undefined ? { height: `${Math.round(rect.height)}px` } : {}),
			...(m.left !== undefined ? { left: m.left } : {}),
			...(m.top !== undefined ? { top: m.top } : {}),
		});
		return;
	}
	if (m.type === "measure") {
		if (m.selectedId !== undefined) selectedId = m.selectedId;
		if (m.pinNodeIds) pinNodeIds = m.pinNodeIds;
		emitRects();
		return;
	}
	if (m.type === "canvas-render") {
		void renderCanvasDocument(m);
		return;
	}
	if (m.type === "canvas-capabilities") {
		if (m.id === canvasId) {
			canvasCapabilities = m.capabilities ?? EMPTY_CANVAS_CAPABILITIES;
			if (typeof m.guestModified === "boolean") canvasGuestModified = m.guestModified;
		}
		return;
	}
	if (m.type === "canvas-host-result") {
		const pending = canvasHostPending.get(m.reqId);
		if (pending) {
			canvasHostPending.delete(m.reqId);
			if (m.ok) pending.resolve(m.value);
			else pending.reject(new Error(m.error || "Host call failed"));
		}
		return;
	}
	if (m.type === "canvas-state") {
		if (m.id === canvasId) {
			canvasStateValue = m.state ?? {};
			canvasRev = m.rev;
			notifyCanvasState(m.by);
		}
		return;
	}
	if (m.type === "canvas-presence-update") {
		if (m.id === canvasId) {
			canvasPresenceList = Array.isArray(m.entries) ? m.entries : [];
			notifyCanvasPresence();
		}
		return;
	}
	if (m.type === "canvas-send-result") {
		const pending = canvasSendPending.get(m.reqId);
		if (pending) {
			canvasSendPending.delete(m.reqId);
			if (m.ok) pending.resolve({ ok: true });
			else pending.reject(new Error(m.error || "Send failed"));
		}
		return;
	}
	if (m.type === "canvas-asset-result") {
		const pending = canvasAssetPending.get(m.reqId);
		if (pending) {
			canvasAssetPending.delete(m.reqId);
			if (m.ok && typeof m.path === "string" && typeof m.mime === "string" && typeof m.data === "string") {
				const prev = blobCache.get(m.path);
				if (prev) URL.revokeObjectURL(prev.url);
				const url = URL.createObjectURL(new Blob([base64ToBytes(m.data)], { type: m.mime }));
				blobCache.set(m.path, { mime: m.mime, data: m.data, url });
				currentAssetMap[m.path] = url;
				pending.resolve(url);
			} else {
				pending.reject(new Error(m.error || "Failed to load canvas asset"));
			}
		}
		return;
	}
	if (m.type === "canvas-run") {
		void runCanvasScript(m.runId, m.code);
	}
}

// ---- Canvas Playground Runtime (`window.pine`) ---------------------------------------------------

let canvasMode = false;
let canvasId = "";
let canvasVersion = 0;
let canvasRev = 0;
let canvasReadOnly = false;
let canvasGuestModified = false;
let canvasCapabilities: CanvasCapabilities = { ...EMPTY_CANVAS_CAPABILITIES };
let canvasStateValue: Record<string, unknown> = {};
let canvasMe: { id: string; name: string; color: string; kind: "host" | "guest" | "agent"; role: "owner" | "chat" | "viewer" } = {
	id: "host",
	name: "You",
	color: "#3b82f6",
	kind: "host",
	role: "owner",
};
let canvasPresenceList: SurfaceCursor[] = [];
const canvasStateWatchers = new Set<(state: Record<string, unknown>, meta: { rev: number; by?: CanvasActor }) => void>();
const canvasPresenceWatchers = new Set<(entries: SurfaceCursor[]) => void>();
const canvasSendPending = new Map<string, { resolve: (v: { ok: true }) => void; reject: (e: Error) => void }>();
const canvasAssetPending = new Map<string, { resolve: (url: string) => void; reject: (e: Error) => void }>();
const canvasHostPending = new Map<string, { resolve: (value: unknown) => void; reject: (e: Error) => void }>();
let canvasErrorBuffer: Array<{ kind: "console" | "uncaught" | "blocked"; text: string }> = [];
let canvasErrorTimer: number | undefined;
let canvasHooksInstalled = false;
let lastCursorSentAt = 0;
let lastPresenceSentAt = 0;

function notifyCanvasState(by?: CanvasActor) {
	const snap = structuredClone(canvasStateValue);
	const meta = { rev: canvasRev, ...(by ? { by } : {}) };
	for (const fn of [...canvasStateWatchers]) {
		try {
			fn(snap, meta);
		} catch (e) {
			queueCanvasError("uncaught", e instanceof Error ? e.stack || e.message : String(e));
		}
	}
}

function notifyCanvasPresence() {
	const snap = structuredClone(canvasPresenceList);
	for (const fn of [...canvasPresenceWatchers]) {
		try {
			fn(snap);
		} catch (e) {
			queueCanvasError("uncaught", e instanceof Error ? e.stack || e.message : String(e));
		}
	}
}

function queueCanvasError(kind: "console" | "uncaught" | "blocked", text: string) {
	if (!canvasMode || !canvasId) return;
	const clean = String(text || "").trim().slice(0, 2000);
	if (!clean) return;
	if (canvasErrorBuffer.length < 20) canvasErrorBuffer.push({ kind, text: clean });
	if (canvasErrorTimer === undefined) {
		canvasErrorTimer = window.setTimeout(() => {
			canvasErrorTimer = undefined;
			if (!canvasErrorBuffer.length || !canvasId) return;
			const batch = canvasErrorBuffer;
			canvasErrorBuffer = [];
			tell({ type: "canvas-errors", id: canvasId, version: canvasVersion, errors: batch });
		}, 150);
	}
}

function installCanvasHooksOnce() {
	if (canvasHooksInstalled) return;
	canvasHooksInstalled = true;

	const origConsoleError = console.error.bind(console);
	console.error = (...args: unknown[]) => {
		origConsoleError(...args);
		if (!canvasMode) return;
		const msg = args
			.map((a) => {
				if (a instanceof Error) return a.stack || a.message;
				if (typeof a === "string") return a;
				try {
					return JSON.stringify(a);
				} catch {
					return String(a);
				}
			})
			.join(" ");
		queueCanvasError("console", msg);
	};

	window.addEventListener("error", (ev) => {
		if (!canvasMode) return;
		const msg = ev.error instanceof Error ? ev.error.stack || ev.error.message : ev.message || "Uncaught error";
		queueCanvasError("uncaught", msg);
	});
	window.addEventListener("unhandledrejection", (ev) => {
		if (!canvasMode) return;
		const r = ev.reason;
		queueCanvasError("uncaught", r instanceof Error ? r.stack || r.message : String(r));
	});
	document.addEventListener("securitypolicyviolation", (ev) => {
		if (!canvasMode) return;
		queueCanvasError("blocked", `CSP blocked ${ev.violatedDirective}: ${ev.blockedURI || "inline"}`);
	});

	window.addEventListener(
		"pointermove",
		(ev) => {
			if (!canvasMode || !canvasId) return;
			const now = performance.now();
			if (now - lastCursorSentAt < 45) return;
			lastCursorSentAt = now;
			const w = Math.max(1, window.innerWidth);
			const h = Math.max(1, window.innerHeight);
			const x = Math.max(0, Math.min(1, ev.clientX / w));
			const y = Math.max(0, Math.min(1, ev.clientY / h));
			tell({ type: "canvas-cursor", id: canvasId, x: +x.toFixed(4), y: +y.toFixed(4), visible: true });
		},
		{ passive: true },
	);
	window.addEventListener(
		"pointerleave",
		() => {
			if (!canvasMode || !canvasId) return;
			tell({ type: "canvas-cursor", id: canvasId, visible: false });
		},
		{ passive: true },
	);

	// The canvas iframe intentionally stays `sandbox="allow-scripts"` (no `allow-forms`, `form-action 'none'`),
	// which causes browsers to suppress native `<form>` submit events silently. Bridge submit-button clicks and
	// Enter presses in form inputs into a JS `submit` event so `<form onsubmit>` handlers work while real form
	// navigation remains impossible.
	const dispatchFormSubmit = (form: HTMLFormElement, submitter: HTMLElement | null) => {
		const skipValid = form.noValidate || (submitter as HTMLButtonElement | HTMLInputElement | null)?.formNoValidate === true;
		if (!skipValid && typeof form.checkValidity === "function" && !form.checkValidity()) {
			form.reportValidity?.();
			return;
		}
		const subEv =
			typeof SubmitEvent === "function"
				? new SubmitEvent("submit", { bubbles: true, cancelable: true, ...(submitter ? { submitter } : {}) })
				: new Event("submit", { bubbles: true, cancelable: true });
		form.dispatchEvent(subEv);
	};
	document.addEventListener("click", (ev) => {
		if (!canvasMode || ev.defaultPrevented) return;
		const target = ev.target as Element | null;
		const btn = target?.closest?.("button, input[type='submit'], input[type='image']") as HTMLButtonElement | HTMLInputElement | null;
		if (!btn || btn.disabled) return;
		if (btn.tagName === "BUTTON" && btn.type !== "submit") return;
		const form = btn.form ?? btn.closest("form");
		if (!form) return;
		ev.preventDefault();
		dispatchFormSubmit(form, btn);
	});
	document.addEventListener("keydown", (ev) => {
		if (!canvasMode || ev.defaultPrevented || ev.key !== "Enter" || ev.isComposing || ev.shiftKey || ev.ctrlKey || ev.metaKey || ev.altKey) return;
		const el = ev.target as HTMLInputElement | null;
		if (!el || el.tagName !== "INPUT") return;
		if (/^(?:button|submit|reset|image|checkbox|radio|file|color|range)$/i.test(el.type || "")) return;
		const form = el.form ?? el.closest("form");
		if (!form) return;
		ev.preventDefault();
		const submitter = form.querySelector<HTMLElement>("button:not([type]):not(:disabled), button[type='submit']:not(:disabled), input[type='submit']:not(:disabled)");
		dispatchFormSubmit(form, submitter);
	});
}

function installWindowPine() {
	const applyLocalPatch = (ops: CanvasStateOp[]) => {
		if (canvasReadOnly) {
			return Promise.reject(new Error("Read-only viewer cannot modify shared canvas state."));
		}
		try {
			canvasStateValue = applyCanvasOps(canvasStateValue, ops);
			canvasRev += 1;
			notifyCanvasState({ id: canvasMe.id, name: canvasMe.name, kind: canvasMe.kind, color: canvasMe.color });
			tell({ type: "canvas-patch", id: canvasId, ops });
			return Promise.resolve({ rev: canvasRev, state: structuredClone(canvasStateValue) });
		} catch (e) {
			return Promise.reject(e instanceof Error ? e : new Error(String(e)));
		}
	};

	const hostCall = (kind: "canvas-host-fetch" | "canvas-host-exec" | "canvas-host-fs", payload: Record<string, unknown>) => {
		if (!canvasCapabilities.host) {
			return Promise.reject(
				new Error(
					canvasGuestModified
						? "Host APIs are disabled because this canvas was edited by a guest. Ask the owner to trust this canvas first."
						: "Host APIs (pine.fetch / pine.exec / pine.fs) are only available on the owner's machine.",
				),
			);
		}
		const reqId = `h_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
		return new Promise<unknown>((resolve, reject) => {
			canvasHostPending.set(reqId, { resolve, reject });
			tell({ type: kind, id: canvasId, reqId, payload });
		});
	};

	const pineApi = {
		get meta() {
			return { id: canvasId, version: canvasVersion, readOnly: canvasReadOnly, guestModified: canvasGuestModified };
		},
		get capabilities(): CanvasCapabilities {
			return { ...canvasCapabilities };
		},
		state: {
			get value() {
				return structuredClone(canvasStateValue);
			},
			get rev() {
				return canvasRev;
			},
			get() {
				return Promise.resolve(structuredClone(canvasStateValue));
			},
			watch(fn: (state: Record<string, unknown>, meta: { rev: number; by?: CanvasActor }) => void) {
				if (typeof fn !== "function") return () => {};
				canvasStateWatchers.add(fn);
				try {
					fn(structuredClone(canvasStateValue), { rev: canvasRev });
				} catch (e) {
					queueCanvasError("uncaught", e instanceof Error ? e.stack || e.message : String(e));
				}
				return () => {
					canvasStateWatchers.delete(fn);
				};
			},
			subscribe(fn: (state: Record<string, unknown>, meta: { rev: number; by?: CanvasActor }) => void) {
				return pineApi.state.watch(fn);
			},
			patch(ops: CanvasStateOp[]) {
				return applyLocalPatch(ops);
			},
			set(keyOrPath: string | string[], value: unknown) {
				const path = Array.isArray(keyOrPath) ? keyOrPath.map(String) : [String(keyOrPath)];
				return applyLocalPatch([{ op: "set", path, value }]);
			},
			delete(keyOrPath: string | string[]) {
				const path = Array.isArray(keyOrPath) ? keyOrPath.map(String) : [String(keyOrPath)];
				return applyLocalPatch([{ op: "delete", path }]);
			},
			merge(value: Record<string, unknown>, path?: string[]) {
				return applyLocalPatch([{ op: "merge", ...(path ? { path } : {}), value }]);
			},
			push(keyOrPath: string | string[], value: unknown, max?: number) {
				const path = Array.isArray(keyOrPath) ? keyOrPath.map(String) : [String(keyOrPath)];
				return applyLocalPatch([{ op: "push", path, value, ...(max ? { max } : {}) }]);
			},
		},
		presence: {
			get me() {
				return { ...canvasMe };
			},
			list() {
				return structuredClone(canvasPresenceList);
			},
			watch(fn: (entries: SurfaceCursor[]) => void) {
				if (typeof fn !== "function") return () => {};
				canvasPresenceWatchers.add(fn);
				try {
					fn(structuredClone(canvasPresenceList));
				} catch (e) {
					queueCanvasError("uncaught", e instanceof Error ? e.stack || e.message : String(e));
				}
				return () => {
					canvasPresenceWatchers.delete(fn);
				};
			},
			subscribe(fn: (entries: SurfaceCursor[]) => void) {
				return pineApi.presence.watch(fn);
			},
			set(data: unknown) {
				if (canvasReadOnly) return;
				const now = performance.now();
				if (now - lastPresenceSentAt < 90) return;
				lastPresenceSentAt = now;
				tell({ type: "canvas-presence", id: canvasId, data });
			},
		},
		send(payloadOrText: string | { text?: string; data?: unknown; target?: string }, extraData?: unknown) {
			if (canvasReadOnly) {
				return Promise.reject(new Error("Read-only viewer cannot send to the agent."));
			}
			const ua = (navigator as Navigator & { userActivation?: { isActive?: boolean } }).userActivation;
			if (canvasGuestModified && ua && !ua.isActive) {
				return Promise.reject(new Error("Guest-modified canvas can only call pine.send() from a direct user click or key press."));
			}
			const reqId = `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
			const payload =
				typeof payloadOrText === "string"
					? { text: payloadOrText, ...(extraData !== undefined ? { data: extraData } : {}) }
					: payloadOrText && typeof payloadOrText === "object"
						? payloadOrText
						: { data: payloadOrText };
			return new Promise<{ ok: true }>((resolve, reject) => {
				canvasSendPending.set(reqId, { resolve, reject });
				tell({
					type: "canvas-send",
					id: canvasId,
					reqId,
					...(typeof payload.text === "string" ? { text: payload.text } : {}),
					...("data" in payload ? { data: payload.data } : {}),
					...(typeof payload.target === "string" ? { target: payload.target } : {}),
				});
			});
		},
		asset(relPath: string): string | undefined {
			const clean = resolveRelativeAsset("index.html", String(relPath || ""));
			if (!clean) return undefined;
			return currentAssetMap[clean];
		},
		loadAsset(relPath: string): Promise<string> {
			const clean = resolveRelativeAsset("index.html", String(relPath || ""));
			if (!clean) return Promise.reject(new Error("Invalid relative asset path."));
			if (currentAssetMap[clean]) return Promise.resolve(currentAssetMap[clean]);
			const reqId = `a_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
			return new Promise<string>((resolve, reject) => {
				canvasAssetPending.set(reqId, { resolve, reject });
				tell({ type: "canvas-load-asset", id: canvasId, reqId, path: clean });
			});
		},
		async download(blobOrText: Blob | string, filename = "canvas-export.txt"): Promise<boolean> {
			const blob = blobOrText instanceof Blob ? blobOrText : new Blob([String(blobOrText)], { type: "text/plain;charset=utf-8" });
			const buf = await blob.arrayBuffer();
			const bytes = new Uint8Array(buf);
			let bin = "";
			for (let i = 0; i < bytes.length; i += 0x8000) {
				bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
			}
			tell({ type: "canvas-download", id: canvasId, filename: String(filename || "download.bin").slice(0, 200), dataBase64: btoa(bin) });
			return true;
		},
		fetch(url: string, init?: Record<string, unknown>) {
			return hostCall("canvas-host-fetch", { ...(init && typeof init === "object" ? init : {}), url: String(url ?? "") });
		},
		exec(command: string, opts?: Record<string, unknown>) {
			return hostCall("canvas-host-exec", { ...(opts && typeof opts === "object" ? opts : {}), command: String(command ?? "") });
		},
		fs: {
			read(filePath: string, opts?: { encoding?: "utf8" | "base64"; maxBytes?: number }) {
				return hostCall("canvas-host-fs", { op: "read", path: String(filePath ?? ""), ...(opts ?? {}) });
			},
			write(filePath: string, content: string, opts?: { encoding?: "utf8" | "base64" }) {
				return hostCall("canvas-host-fs", { op: "write", path: String(filePath ?? ""), content: String(content ?? ""), ...(opts ?? {}) });
			},
			list(dirPath?: string) {
				return hostCall("canvas-host-fs", { op: "list", ...(dirPath !== undefined ? { path: String(dirPath) } : {}) });
			},
			stat(filePath: string) {
				return hostCall("canvas-host-fs", { op: "stat", path: String(filePath ?? "") });
			},
			mkdir(dirPath: string) {
				return hostCall("canvas-host-fs", { op: "mkdir", path: String(dirPath ?? "") });
			},
			remove(filePath: string, opts?: { recursive?: boolean }) {
				return hostCall("canvas-host-fs", { op: "remove", path: String(filePath ?? ""), ...(opts ?? {}) });
			},
		},
	};
	(window as any).pine = pineApi;
}

async function runCanvasScript(runId: string, code: string) {
	try {
		const AsyncFn = Object.getPrototypeOf(async function () {}).constructor as new (arg: string, body: string) => (pine: unknown) => Promise<unknown>;
		const fn = new AsyncFn("pine", code);
		const raw = await fn((window as any).pine);
		let value: unknown = null;
		if (raw !== undefined) {
			const encoded = JSON.stringify(raw);
			if (encoded && encoded.length > 1024 * 1024) throw new Error("return value exceeds 1 MiB limit");
			value = encoded !== undefined ? JSON.parse(encoded) : null;
		}
		tell({ type: "canvas-run-result", runId, ok: true, value });
	} catch (e) {
		tell({ type: "canvas-run-result", runId, ok: false, error: e instanceof Error ? e.stack || e.message : String(e) });
	}
}

async function renderCanvasDocument(msg: Extract<InMsg, { type: "canvas-render" }>) {
	const seq = ++renderSeq;
	canvasMode = true;
	canvasId = msg.id;
	canvasVersion = msg.version;
	canvasRev = msg.rev;
	canvasReadOnly = msg.readOnly;
	canvasGuestModified = Boolean(msg.guestModified);
	canvasCapabilities = msg.capabilities ? { ...msg.capabilities } : { ...EMPTY_CANVAS_CAPABILITIES };
	canvasMe = msg.me;
	canvasStateValue = msg.state ?? {};
	canvasPresenceList = Array.isArray(msg.presence) ? msg.presence : [];
	canvasStateWatchers.clear();
	canvasPresenceWatchers.clear();
	canvasErrorBuffer = [];

	installCanvasHooksOnce();
	installWindowPine();

	await renderDocument({
		type: "render",
		file: `canvas:${msg.id}@v${msg.version}`,
		html: msg.html,
		assets: msg.assets ?? {},
		mode: "preview",
	});
	if (seq === renderSeq) {
		tell({ type: "canvas-ready", id: msg.id, version: msg.version });
	}
}

// One-time bootstrap handshake: receive the private MessageChannel port before any design script runs.
const onBootstrap = (e: MessageEvent) => {
	if (e.source !== window.parent) return;
	const m = e.data;
	if (!m || typeof m !== "object") return;
	if (m.type === "init-port" && e.ports[0]) {
		window.removeEventListener("message", onBootstrap);
		const port = e.ports[0];
		sendToHost = nativePortPostMessage.bind(port);
		port.onmessage = (pe: MessageEvent<InMsg>) => handleMessage(pe.data);
		port.start();
		tell({ type: "port-ready" });
	}
};
window.addEventListener("message", onBootstrap);

window.parent.postMessage({ type: "booted" }, "*");
