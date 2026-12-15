// Pure helpers for the zoomable, annotatable image/diagram lightbox (no DOM/React imports).
import type { Point, Rect, Size } from "./pan-zoom.ts";

/** Discrete zoom steps expressed relative to fit-to-viewport (1 = 100% fit). */
export const ZOOM_STEPS = [0.5, 0.75, 1, 1.5, 2, 3, 4, 6] as const;

export const MIN_REL_ZOOM = ZOOM_STEPS[0];
export const MAX_REL_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1];
export const DOUBLE_TAP_ZOOM = 2.5;

export type AnnotationTool = "pan" | "rect" | "arrow" | "draw" | "text";
export type ResizeHandle = "nw" | "ne" | "sw" | "se" | "start" | "end";
export type TextWidthMeasurer = (line: string, fontSize: number) => number;

export const TEXT_LINE_HEIGHT = 1.25;
export const TEXT_FONT_FAMILY = "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";
export const TEXT_OUTLINE_COLOR = "rgba(0, 0, 0, 0.72)";

/** High-contrast annotation ink colors drawn onto image content (content is not chrome). */
export const ANNOTATION_COLORS = [
	{ id: "red", label: "Red", value: "#ef4444" },
	{ id: "amber", label: "Amber", value: "#f59e0b" },
	{ id: "emerald", label: "Green", value: "#10b981" },
	{ id: "sky", label: "Blue", value: "#38bdf8" },
	{ id: "white", label: "White", value: "#ffffff" },
] as const;

export type Annotation =
	| { kind: "rect"; color: string; strokeWidth: number; x: number; y: number; width: number; height: number }
	| { kind: "arrow"; color: string; strokeWidth: number; x1: number; y1: number; x2: number; y2: number }
	| { kind: "draw"; color: string; strokeWidth: number; points: Point[] }
	| { kind: "text"; color: string; fontSize: number; x: number; y: number; text: string };

/** Toggle between fit-to-viewport (1x) and zoomed-in on double-click / double-tap. */
export function toggleRelZoom(relZoom: number, target = DOUBLE_TAP_ZOOM): number {
	return relZoom > 1.05 ? 1 : Math.min(MAX_REL_ZOOM, Math.max(MIN_REL_ZOOM, target));
}

/**
 * Compute absolute camera zoom bounds for an image with a given `fitZoom`.
 * Allows zooming out to 50% of fit, and zooming in to at least 6× fit or 4× native pixels.
 */
export function lightboxZoomBounds(fitZoom: number): { min: number; max: number } {
	const safeFit = Number.isFinite(fitZoom) && fitZoom > 0 ? fitZoom : 1;
	return {
		min: safeFit * MIN_REL_ZOOM,
		max: Math.max(safeFit * MAX_REL_ZOOM, 4),
	};
}

/** Clamp a world-space point into the image pixel rectangle `[0..width] × [0..height]`. */
export function clampPointToImage(pt: Point, size: Size): Point {
	return {
		x: Math.min(size.width, Math.max(0, pt.x)),
		y: Math.min(size.height, Math.max(0, pt.y)),
	};
}

/** Normalize any two drag corners into a positive-dimension rectangle. */
export function normalizeRect(start: Point, end: Point): Rect {
	const x = Math.min(start.x, end.x);
	const y = Math.min(start.y, end.y);
	return { x, y, width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) };
}

/**
 * Choose a stroke width in image pixels that reads cleanly (~3px on screen at 100% fit)
 * regardless of whether the image is a 220px icon or a 4000px Retina screenshot.
 */
export function strokeWidthForImage(size: Size, fitZoom: number): number {
	const safeFit = Number.isFinite(fitZoom) && fitZoom > 0 ? fitZoom : 1;
	const screenTarget = 3;
	const fromFit = screenTarget / safeFit;
	const maxStroke = Math.max(4, Math.min(size.width, size.height) * 0.04);
	return Math.round(Math.min(maxStroke, Math.max(2, fromFit)) * 10) / 10;
}

/**
 * Choose a font size in image pixels that reads cleanly (~18px on screen at 100% fit)
 * regardless of whether the image is a 220px icon or a 4000px Retina screenshot.
 */
export function fontSizeForImage(size: Size, fitZoom: number): number {
	const safeFit = Number.isFinite(fitZoom) && fitZoom > 0 ? fitZoom : 1;
	const screenTarget = 18;
	const fromFit = screenTarget / safeFit;
	const maxFont = Math.max(24, Math.min(size.width, size.height) * 0.14);
	return Math.round(Math.min(maxFont, Math.max(14, fromFit)));
}

/** Outline width behind text annotations so every ink color stays legible on light and dark regions. */
export function textStrokeWidth(fontSize: number): number {
	return Math.max(2, Math.round(fontSize * 0.18));
}

/** Alphabetic baseline Y for line `lineIndex` of a text annotation anchored at top-left `(x, y)`. */
export function textLineBaselineY(y: number, fontSize: number, lineIndex: number): number {
	return y + lineIndex * fontSize * TEXT_LINE_HEIGHT + fontSize * 0.92;
}

/** Clamp a text anchor point inside the image with enough room to start typing cleanly. */
export function clampTextAnchor(pt: Point, size: Size, fontSize: number): Point {
	const maxX = Math.max(0, size.width - fontSize * 2);
	const maxY = Math.max(0, size.height - fontSize * TEXT_LINE_HEIGHT);
	return {
		x: Math.min(maxX, Math.max(0, pt.x)),
		y: Math.min(maxY, Math.max(0, pt.y)),
	};
}

function defaultMeasureText(line: string, fontSize: number): number {
	return line.length * fontSize * 0.6;
}

/** Axis-aligned bounding rectangle of an annotation in native image pixel coordinates. */
export function annotationBounds(ann: Annotation, measureText: TextWidthMeasurer = defaultMeasureText): Rect {
	if (ann.kind === "rect") {
		return { x: ann.x, y: ann.y, width: ann.width, height: ann.height };
	}
	if (ann.kind === "arrow") {
		return normalizeRect({ x: ann.x1, y: ann.y1 }, { x: ann.x2, y: ann.y2 });
	}
	if (ann.kind === "text") {
		const lines = ann.text.split("\n");
		let maxW = ann.fontSize;
		for (const line of lines) {
			const w = measureText(line, ann.fontSize);
			if (w > maxW) maxW = w;
		}
		return {
			x: ann.x,
			y: ann.y,
			width: maxW,
			height: Math.max(1, lines.length) * ann.fontSize * TEXT_LINE_HEIGHT,
		};
	}
	if (ann.points.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
	let minX = ann.points[0].x;
	let maxX = minX;
	let minY = ann.points[0].y;
	let maxY = minY;
	for (let i = 1; i < ann.points.length; i++) {
		const p = ann.points[i];
		if (p.x < minX) minX = p.x;
		if (p.x > maxX) maxX = p.x;
		if (p.y < minY) minY = p.y;
		if (p.y > maxY) maxY = p.y;
	}
	return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function pointToSegmentDist(pt: Point, a: Point, b: Point): number {
	const dx = b.x - a.x;
	const dy = b.y - a.y;
	const lenSq = dx * dx + dy * dy;
	if (lenSq <= 1e-6) return Math.hypot(pt.x - a.x, pt.y - a.y);
	const t = Math.min(1, Math.max(0, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / lenSq));
	return Math.hypot(pt.x - (a.x + t * dx), pt.y - (a.y + t * dy));
}

/** Return the top-most annotation index hit by `pt` (within `hitRadius` image pixels), or `-1`. */
export function hitTestAnnotation(
	pt: Point,
	annotations: readonly Annotation[],
	hitRadius: number,
	measureText: TextWidthMeasurer = defaultMeasureText,
): number {
	for (let i = annotations.length - 1; i >= 0; i--) {
		const ann = annotations[i];
		if (ann.kind === "text") {
			const b = annotationBounds(ann, measureText);
			if (pt.x >= b.x - hitRadius && pt.x <= b.x + b.width + hitRadius && pt.y >= b.y - hitRadius && pt.y <= b.y + b.height + hitRadius) {
				return i;
			}
		} else if (ann.kind === "rect") {
			const r = Math.max(hitRadius, ann.strokeWidth);
			const x2 = ann.x + ann.width;
			const y2 = ann.y + ann.height;
			const nearX = pt.x >= ann.x - r && pt.x <= x2 + r;
			const nearY = pt.y >= ann.y - r && pt.y <= y2 + r;
			const onEdge =
				(nearX && (Math.abs(pt.y - ann.y) <= r || Math.abs(pt.y - y2) <= r)) ||
				(nearY && (Math.abs(pt.x - ann.x) <= r || Math.abs(pt.x - x2) <= r));
			if (onEdge) return i;
		} else if (ann.kind === "arrow") {
			const r = Math.max(hitRadius, ann.strokeWidth * 1.5);
			if (pointToSegmentDist(pt, { x: ann.x1, y: ann.y1 }, { x: ann.x2, y: ann.y2 }) <= r) return i;
		} else {
			const r = Math.max(hitRadius, ann.strokeWidth * 1.5);
			for (let j = 1; j < ann.points.length; j++) {
				if (pointToSegmentDist(pt, ann.points[j - 1], ann.points[j]) <= r) return i;
			}
		}
	}
	return -1;
}

/** Translate an annotation by `(dx, dy)` in image pixels, clamped inside `[0..size]`. */
export function translateAnnotation(
	ann: Annotation,
	dx: number,
	dy: number,
	size: Size,
	measureText: TextWidthMeasurer = defaultMeasureText,
): Annotation {
	const b = annotationBounds(ann, measureText);
	const minDx = Math.min(-b.x, size.width - (b.x + b.width));
	const maxDx = Math.max(-b.x, size.width - (b.x + b.width));
	const minDy = Math.min(-b.y, size.height - (b.y + b.height));
	const maxDy = Math.max(-b.y, size.height - (b.y + b.height));
	const cdx = Math.min(maxDx, Math.max(minDx, dx));
	const cdy = Math.min(maxDy, Math.max(minDy, dy));
	if (ann.kind === "rect") return { ...ann, x: ann.x + cdx, y: ann.y + cdy };
	if (ann.kind === "arrow") return { ...ann, x1: ann.x1 + cdx, y1: ann.y1 + cdy, x2: ann.x2 + cdx, y2: ann.y2 + cdy };
	if (ann.kind === "text") return { ...ann, x: ann.x + cdx, y: ann.y + cdy };
	return { ...ann, points: ann.points.map((p) => ({ x: p.x + cdx, y: p.y + cdy })) };
}

/** Resize an annotation from one of its corner or endpoint handles while anchoring the opposite corner. */
export function resizeAnnotation(
	startAnn: Annotation,
	startBounds: Rect,
	handle: ResizeHandle,
	pt: Point,
	size: Size,
	measureText: TextWidthMeasurer = defaultMeasureText,
): Annotation {
	const c = clampPointToImage(pt, size);
	if (startAnn.kind === "arrow") {
		if (handle === "start") return { ...startAnn, x1: c.x, y1: c.y };
		if (handle === "end") return { ...startAnn, x2: c.x, y2: c.y };
		return startAnn;
	}
	if (handle === "start" || handle === "end") return startAnn;

	const isWest = handle === "nw" || handle === "sw";
	const isNorth = handle === "nw" || handle === "ne";
	const ax = isWest ? startBounds.x + startBounds.width : startBounds.x;
	const ay = isNorth ? startBounds.y + startBounds.height : startBounds.y;

	if (startAnn.kind === "rect") {
		const r = normalizeRect({ x: ax, y: ay }, c);
		return { ...startAnn, x: r.x, y: r.y, width: Math.max(4, r.width), height: Math.max(4, r.height) };
	}

	if (startAnn.kind === "text") {
		const cx = isWest ? startBounds.x : startBounds.x + startBounds.width;
		const cy = isNorth ? startBounds.y : startBounds.y + startBounds.height;
		const vx = cx - ax;
		const vy = cy - ay;
		const lenSq = vx * vx + vy * vy;
		const rawScale = lenSq > 1 ? ((c.x - ax) * vx + (c.y - ay) * vy) / lenSq : 1;
		const minFont = 10;
		const maxFont = Math.max(64, Math.min(size.width, size.height) * 0.45);
		const nextFont = Math.round(Math.min(maxFont, Math.max(minFont, startAnn.fontSize * Math.max(0.1, rawScale))));
		const nextBounds = annotationBounds({ ...startAnn, fontSize: nextFont }, measureText);
		const nx = Math.min(Math.max(0, size.width - nextBounds.width), Math.max(0, isWest ? ax - nextBounds.width : ax));
		const ny = Math.min(Math.max(0, size.height - nextBounds.height), Math.max(0, isNorth ? ay - nextBounds.height : ay));
		return { ...startAnn, fontSize: nextFont, x: nx, y: ny };
	}

	const r = normalizeRect({ x: ax, y: ay }, c);
	const nextW = Math.max(4, r.width);
	const nextH = Math.max(4, r.height);
	const points = startAnn.points.map((p) => ({
		x: startBounds.width > 0.5 ? r.x + ((p.x - startBounds.x) / startBounds.width) * nextW : r.x,
		y: startBounds.height > 0.5 ? r.y + ((p.y - startBounds.y) / startBounds.height) * nextH : r.y,
	}));
	return { ...startAnn, points };
}

/** Compute the two wing tip points for an arrowhead ending at `(x2, y2)`. */
export function arrowHeadPoints(x1: number, y1: number, x2: number, y2: number, strokeWidth: number): [Point, Point] {
	const angle = Math.atan2(y2 - y1, x2 - x1);
	const len = Math.max(12, strokeWidth * 4.5);
	const spread = Math.PI / 6;
	return [
		{ x: x2 - len * Math.cos(angle - spread), y: y2 - len * Math.sin(angle - spread) },
		{ x: x2 - len * Math.cos(angle + spread), y: y2 - len * Math.sin(angle + spread) },
	];
}

/** Filter out accidental micro-clicks that have no visible shape. */
export function isMeaningfulAnnotation(ann: Annotation, minPixels = 3): boolean {
	if (ann.kind === "rect") return ann.width >= minPixels || ann.height >= minPixels;
	if (ann.kind === "arrow") return Math.hypot(ann.x2 - ann.x1, ann.y2 - ann.y1) >= minPixels;
	if (ann.kind === "text") return ann.text.trim().length > 0;
	if (ann.points.length < 2) return false;
	let total = 0;
	for (let i = 1; i < ann.points.length; i++) {
		total += Math.hypot(ann.points[i].x - ann.points[i - 1].x, ann.points[i].y - ann.points[i - 1].y);
		if (total >= minPixels) return true;
	}
	return false;
}

/** Build a clean PNG filename for an annotated image attached to a message. */
export function annotatedFilename(alt?: string): string {
	const stem = (alt ?? "")
		.replace(/\.[a-z0-9]{1,5}$/i, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);
	return `${stem || "image"}-annotated.png`;
}

/** Deduplicate annotated filenames when batch-attaching several slides from a slideshow. */
export function uniqueAnnotatedFilename(alt: string | undefined, used: Set<string>): string {
	const base = annotatedFilename(alt);
	if (!used.has(base)) {
		used.add(base);
		return base;
	}
	const stem = base.replace(/\.png$/i, "");
	let n = 2;
	while (used.has(`${stem}-${n}.png`)) n++;
	const unique = `${stem}-${n}.png`;
	used.add(unique);
	return unique;
}

/** Deduplicate plain PNG filenames when batch-sharing unannotated slides from a slideshow. */
export function uniqueSlideFilename(alt: string | undefined, used: Set<string>): string {
	const stem = (alt ?? "")
		.replace(/\.[a-z0-9]{1,5}$/i, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 40);
	const base = `${stem || "image"}.png`;
	if (!used.has(base)) {
		used.add(base);
		return base;
	}
	const prefix = base.replace(/\.png$/i, "");
	let n = 2;
	while (used.has(`${prefix}-${n}.png`)) n++;
	const unique = `${prefix}-${n}.png`;
	used.add(unique);
	return unique;
}

/** Render vector annotations onto a 2D canvas context in native image pixel coordinates. */
export function drawAnnotationsToContext(ctx: CanvasRenderingContext2D, annotations: readonly Annotation[]): void {
	ctx.save();
	ctx.lineCap = "round";
	ctx.lineJoin = "round";
	ctx.miterLimit = 2;
	for (const ann of annotations) {
		if (ann.kind === "text") {
			const lines = ann.text.split("\n");
			ctx.font = `600 ${ann.fontSize}px ${TEXT_FONT_FAMILY}`;
			ctx.textAlign = "left";
			ctx.textBaseline = "alphabetic";
			ctx.strokeStyle = TEXT_OUTLINE_COLOR;
			ctx.lineWidth = textStrokeWidth(ann.fontSize);
			ctx.fillStyle = ann.color;
			for (let i = 0; i < lines.length; i++) {
				const line = lines[i];
				if (!line) continue;
				const y = textLineBaselineY(ann.y, ann.fontSize, i);
				ctx.strokeText(line, ann.x, y);
				ctx.fillText(line, ann.x, y);
			}
			continue;
		}
		ctx.strokeStyle = ann.color;
		ctx.lineWidth = ann.strokeWidth;
		if (ann.kind === "rect") {
			ctx.strokeRect(ann.x, ann.y, ann.width, ann.height);
		} else if (ann.kind === "arrow") {
			const [left, right] = arrowHeadPoints(ann.x1, ann.y1, ann.x2, ann.y2, ann.strokeWidth);
			ctx.beginPath();
			ctx.moveTo(ann.x1, ann.y1);
			ctx.lineTo(ann.x2, ann.y2);
			ctx.moveTo(left.x, left.y);
			ctx.lineTo(ann.x2, ann.y2);
			ctx.lineTo(right.x, right.y);
			ctx.stroke();
		} else if (ann.points.length >= 2) {
			ctx.beginPath();
			ctx.moveTo(ann.points[0].x, ann.points[0].y);
			for (let i = 1; i < ann.points.length; i++) {
				ctx.lineTo(ann.points[i].x, ann.points[i].y);
			}
			ctx.stroke();
		}
	}
	ctx.restore();
}

export interface LightboxSlide {
	/** Stable key within a gallery (used to preserve annotations across slides & match a clicked trigger). */
	key?: string;
	src: string;
	alt?: string;
	title?: string;
	/** Optional message/turn group id: consecutive slides from different groups show a Separator in the filmstrip. */
	groupId?: string;
	/** Draw a bordered background surface behind transparent diagrams (e.g. Mermaid SVGs). */
	surface?: boolean;
}

/** Clamp a slide index safely into `[0, count - 1]` (or `0` when empty). */
export function clampSlideIndex(index: number, count: number): number {
	if (!Number.isFinite(count) || count <= 0) return 0;
	const n = Math.trunc(Number.isFinite(index) ? index : 0);
	return Math.min(count - 1, Math.max(0, n));
}

/** Step one slide backward or forward, clamped at the ends of the gallery. */
export function stepSlideIndex(index: number, count: number, direction: "prev" | "next"): number {
	const cur = clampSlideIndex(index, count);
	return clampSlideIndex(direction === "prev" ? cur - 1 : cur + 1, count);
}

/** Indices `i > 0` where consecutive slides belong to different named message groups (filmstrip separators). */
export function slideGroupBreaks(slides: readonly Pick<LightboxSlide, "groupId">[]): Set<number> {
	const breaks = new Set<number>();
	for (let i = 1; i < slides.length; i++) {
		const prev = slides[i - 1].groupId;
		const cur = slides[i].groupId;
		if (prev && cur && prev !== cur) breaks.add(i);
	}
	return breaks;
}

/**
 * Resolve a touch swipe gesture into a slide navigation direction when horizontal motion clearly dominates.
 * Swiping right (`dx > 0`) moves to the previous slide; swiping left (`dx < 0`) moves to the next slide.
 */
export function resolveSwipeDirection(dx: number, dy: number, minDistance = 48): "prev" | "next" | null {
	if (!Number.isFinite(dx) || !Number.isFinite(dy)) return null;
	if (Math.abs(dx) < minDistance) return null;
	if (Math.abs(dx) <= Math.abs(dy) * 1.4) return null;
	return dx > 0 ? "prev" : "next";
}

