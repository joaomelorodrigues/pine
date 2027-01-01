// Shared pan/zoom camera math and multi-platform gesture listeners (wheel, macOS Safari WebKit
// trackpad gesture*, mobile two-finger pinch+pan, and double-tap). Used by both the infinite
// Design canvas (Design.tsx) and the bounded image/diagram lightbox (image-lightbox.tsx).
//
// All camera math is pure (no DOM/React imports) so unit tests run directly under plain Node.

export interface Camera {
	x: number;
	y: number;
	zoom: number;
}

export interface ZoomBounds {
	min: number;
	max: number;
}

export interface Point {
	x: number;
	y: number;
}

export interface Size {
	width: number;
	height: number;
}

export interface Rect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface WheelInput {
	deltaX: number;
	deltaY: number;
	deltaMode: number;
	ctrlKey: boolean;
	metaKey: boolean;
	shiftKey?: boolean;
	x: number;
	y: number;
	space: "viewport" | "world";
}

export interface FitCameraOptions {
	padLeft?: number;
	padRight?: number;
	padTop?: number;
	padBottom?: number;
	minZoom?: number;
	maxZoom?: number;
	/** Round fitted zoom to 2 decimal places (used by Design canvas readout). */
	roundZoom?: boolean;
}

export function clampZoom(zoom: number, bounds: ZoomBounds): number {
	if (!Number.isFinite(zoom)) return Math.min(bounds.max, Math.max(bounds.min, 1));
	return Math.min(bounds.max, Math.max(bounds.min, zoom));
}

export function normalizeWheel(delta: number, deltaMode: number): number {
	return deltaMode === 1 ? delta * 16 : deltaMode === 2 ? delta * 100 : delta;
}

export function wheelZoomFactor(deltaY: number, deltaMode: number): number {
	const clamped = Math.max(-35, Math.min(35, normalizeWheel(deltaY, deltaMode)));
	return Math.exp(-clamped * 0.01);
}

export function panCamera(camera: Camera, dx: number, dy: number): Camera {
	return { x: camera.x + dx, y: camera.y + dy, zoom: camera.zoom };
}

/**
 * Zoom a camera by `factor` while keeping `focal` stationary in screen space.
 * `focal.space === "viewport"` takes coordinates relative to the viewport's top-left;
 * `focal.space === "world"` takes coordinates in world/content space.
 */
export function zoomCameraAt(
	camera: Camera,
	factor: number,
	focal: { x: number; y: number; space: "viewport" | "world" },
	bounds: ZoomBounds,
): Camera {
	if (!Number.isFinite(factor) || factor <= 0) return camera;
	const nextZ = clampZoom(camera.zoom * factor, bounds);
	if (Math.abs(nextZ - camera.zoom) < 1e-5) return camera;
	const nextPan =
		focal.space === "world"
			? { x: camera.x + focal.x * (camera.zoom - nextZ), y: camera.y + focal.y * (camera.zoom - nextZ) }
			: { x: focal.x - (focal.x - camera.x) * (nextZ / camera.zoom), y: focal.y - (focal.y - camera.y) * (nextZ / camera.zoom) };
	return { x: nextPan.x, y: nextPan.y, zoom: nextZ };
}

/** Convert a point in viewport coordinates into world/content coordinates. */
export function viewportToWorld(camera: Camera, pt: Point): Point {
	return { x: (pt.x - camera.x) / camera.zoom, y: (pt.y - camera.y) / camera.zoom };
}

/** Convert a point in world/content coordinates into viewport coordinates. */
export function worldToViewport(camera: Camera, pt: Point): Point {
	return { x: camera.x + pt.x * camera.zoom, y: camera.y + pt.y * camera.zoom };
}

/** Fit and center a content rectangle inside a viewport with optional padding and zoom bounds. */
export function fitCameraToRect(viewport: Size, content: Rect, opts: FitCameraOptions = {}): Camera {
	const padLeft = opts.padLeft ?? 0;
	const padRight = opts.padRight ?? padLeft;
	const padTop = opts.padTop ?? padLeft;
	const padBottom = opts.padBottom ?? padTop;
	const minZoom = opts.minZoom ?? 0.05;
	const maxZoom = opts.maxZoom ?? 1;

	const availW = Math.max(1, viewport.width - padLeft - padRight);
	const availH = Math.max(1, viewport.height - padTop - padBottom);
	const contentW = Math.max(1, content.width);
	const contentH = Math.max(1, content.height);

	const raw = Math.min(availW / contentW, availH / contentH, maxZoom);
	const scaled = opts.roundZoom ? Math.round(raw * 100) / 100 : raw;
	const zoom = clampZoom(scaled, { min: minZoom, max: maxZoom });

	const x = padLeft + (availW - contentW * zoom) / 2 - content.x * zoom;
	const y = padTop + (availH - contentH * zoom) / 2 - content.y * zoom;
	return { x, y, zoom };
}

/**
 * Clamp a bounded viewer's camera so the content stays centered when smaller than the viewport
 * and cannot be panned off-screen when larger than the viewport.
 */
export function clampCameraToBounds(camera: Camera, viewport: Size, content: Size, pad = 0): Camera {
	const scaledW = content.width * camera.zoom;
	const scaledH = content.height * camera.zoom;
	const availW = Math.max(0, viewport.width - pad * 2);
	const availH = Math.max(0, viewport.height - pad * 2);

	const x =
		scaledW <= availW
			? (viewport.width - scaledW) / 2
			: Math.min(pad, Math.max(viewport.width - pad - scaledW, camera.x));
	const y =
		scaledH <= availH
			? (viewport.height - scaledH) / 2
			: Math.min(pad, Math.max(viewport.height - pad - scaledH, camera.y));

	return { x, y, zoom: camera.zoom };
}

/** Move to the next discrete zoom step up or down from a possibly continuous zoom value. */
export function stepZoom(zoom: number, steps: readonly number[], direction: "in" | "out"): number {
	const eps = 0.01;
	if (direction === "in") return steps.find((s) => s > zoom + eps) ?? steps[steps.length - 1];
	for (let i = steps.length - 1; i >= 0; i--) {
		if (steps[i] < zoom - eps) return steps[i];
	}
	return steps[0];
}

/**
 * Move to the next discrete zoom step within `bounds`, falling back to a smooth multiplicative
 * nudge when `zoom` sits outside the preset stop range so buttons never stall before the bound.
 */
export function stepZoomInBounds(zoom: number, steps: readonly number[], bounds: ZoomBounds, direction: "in" | "out"): number {
	const eps = Math.max(0.005, zoom * 0.01);
	if (direction === "in") {
		const hit = steps.find((s) => s > zoom + eps && s <= bounds.max + 1e-4);
		if (hit !== undefined) return clampZoom(hit, bounds);
		return clampZoom(zoom * 1.25, bounds);
	}
	for (let i = steps.length - 1; i >= 0; i--) {
		if (steps[i] < zoom - eps && steps[i] >= bounds.min - 1e-4) return clampZoom(steps[i], bounds);
	}
	return clampZoom(zoom * 0.8, bounds);
}

/** Resolve a normalized wheel event into either a focal zoom or a 2D pan action. */
export function resolveWheelGesture(
	w: WheelInput,
): { kind: "zoom"; factor: number; focal: { x: number; y: number; space: "viewport" | "world" } } | { kind: "pan"; dx: number; dy: number } {
	const dx = normalizeWheel(w.deltaX, w.deltaMode);
	const dy = normalizeWheel(w.deltaY, w.deltaMode);
	if (w.ctrlKey || w.metaKey) {
		return { kind: "zoom", factor: wheelZoomFactor(w.deltaY, w.deltaMode), focal: { x: w.x, y: w.y, space: w.space } };
	}
	if (w.shiftKey && dx === 0 && dy !== 0) return { kind: "pan", dx: -dy, dy: 0 };
	return { kind: "pan", dx: -dx, dy: -dy };
}

export interface PanZoomGestureHandlers {
	/** Wheel event (trackpad 2-finger pan, Shift+wheel horizontal pan, Ctrl/Meta+wheel pinch zoom). */
	onWheel: (input: WheelInput) => void;
	/**
	 * Optional predicate deciding whether a wheel event should be intercepted (`preventDefault` + `onWheel`).
	 * Returning `false` lets native scrolling/2D trackpad pan proceed (used by scrollable document viewers like PDF).
	 */
	shouldHandleWheel?: (e: WheelEvent) => boolean;
	/** Multiplicative zoom around a viewport-relative focal point (Safari trackpad gesture* & mobile 2-finger pinch). */
	onZoom: (factor: number, focal: Point) => void;
	/** Incremental viewport-space pan delta (mobile 2-finger pan during pinch). */
	onPan?: (dx: number, dy: number) => void;
	/** Optional single-finger double-tap handler (viewport-relative point). */
	onDoubleTap?: (focal: Point) => void;
}

function touchDistance(a: Touch, b: Touch): number {
	return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
}

/**
 * Attach non-passive wheel, WebKit trackpad `gesture*`, and mobile two-finger touch pinch/pan
 * listeners to a canvas/stage element. Guards against double-zoom on iOS Safari where two-finger
 * touch fires both `touchmove` and `gesturechange`.
 */
export function attachPanZoomGestures(el: HTMLElement, handlers: PanZoomGestureHandlers): () => void {
	let lastGestureScale = 1;
	let activeTouches = 0;
	let pinch: { dist: number; midX: number; midY: number } | null = null;
	let tapStart: { x: number; y: number; moved: boolean } | null = null;
	let lastTap: { x: number; y: number; at: number } | null = null;

	const onWheel = (e: WheelEvent) => {
		if (handlers.shouldHandleWheel && !handlers.shouldHandleWheel(e)) return;
		e.preventDefault();
		const rect = el.getBoundingClientRect();
		handlers.onWheel({
			deltaX: e.deltaX,
			deltaY: e.deltaY,
			deltaMode: e.deltaMode,
			ctrlKey: e.ctrlKey,
			metaKey: e.metaKey,
			shiftKey: e.shiftKey,
			x: e.clientX - rect.left,
			y: e.clientY - rect.top,
			space: "viewport",
		});
	};

	const onGestureStart = (e: Event) => {
		e.preventDefault();
		const ge = e as Event & { scale?: number };
		lastGestureScale = typeof ge.scale === "number" && ge.scale > 0 ? ge.scale : 1;
	};

	const onGestureChange = (e: Event) => {
		e.preventDefault();
		// When a real 2-finger touch pinch is active (iOS Safari/WKWebView), touchmove handles both
		// zoom and pan cleanly around the live finger midpoint; skip gesturechange to avoid double-zoom.
		if (activeTouches >= 2) return;
		const ge = e as Event & { scale?: number; clientX?: number; clientY?: number };
		const scale = typeof ge.scale === "number" && ge.scale > 0 ? ge.scale : 1;
		const factor = scale / (lastGestureScale || 1);
		lastGestureScale = scale;
		if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) <= 1e-4) return;
		const rect = el.getBoundingClientRect();
		const x = typeof ge.clientX === "number" ? ge.clientX - rect.left : rect.width / 2;
		const y = typeof ge.clientY === "number" ? ge.clientY - rect.top : rect.height / 2;
		handlers.onZoom(factor, { x, y });
	};

	const onGestureEnd = (e: Event) => {
		e.preventDefault();
		lastGestureScale = 1;
	};

	const onTouchStart = (e: TouchEvent) => {
		activeTouches = e.touches.length;
		if (e.touches.length === 2) {
			const dist = touchDistance(e.touches[0], e.touches[1]);
			const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
			const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
			pinch = dist > 0 ? { dist, midX, midY } : null;
			tapStart = null;
			lastTap = null;
		} else if (e.touches.length === 1 && handlers.onDoubleTap) {
			tapStart = { x: e.touches[0].clientX, y: e.touches[0].clientY, moved: false };
		} else {
			pinch = null;
			tapStart = null;
		}
	};

	const onTouchMove = (e: TouchEvent) => {
		activeTouches = e.touches.length;
		if (e.touches.length === 2 && pinch) {
			e.preventDefault();
			const dist = touchDistance(e.touches[0], e.touches[1]);
			const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
			const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
			const rect = el.getBoundingClientRect();
			const dx = midX - pinch.midX;
			const dy = midY - pinch.midY;
			if (handlers.onPan && (dx !== 0 || dy !== 0)) handlers.onPan(dx, dy);
			if (dist > 0 && pinch.dist > 0) {
				const factor = dist / pinch.dist;
				if (Math.abs(factor - 1) > 1e-4) {
					handlers.onZoom(factor, { x: midX - rect.left, y: midY - rect.top });
				}
			}
			pinch = { dist, midX, midY };
		} else if (e.touches.length === 1 && tapStart && !tapStart.moved) {
			if (Math.hypot(e.touches[0].clientX - tapStart.x, e.touches[0].clientY - tapStart.y) > 10) {
				tapStart.moved = true;
			}
		}
	};

	const onTouchEnd = (e: TouchEvent) => {
		activeTouches = e.touches.length;
		if (e.touches.length < 2) pinch = null;
		if (handlers.onDoubleTap && e.touches.length === 0 && tapStart && !tapStart.moved && e.changedTouches.length === 1) {
			const t = e.changedTouches[0];
			const now = Date.now();
			if (lastTap && now - lastTap.at < 300 && Math.hypot(t.clientX - lastTap.x, t.clientY - lastTap.y) < 36) {
				e.preventDefault();
				lastTap = null;
				const rect = el.getBoundingClientRect();
				handlers.onDoubleTap({ x: t.clientX - rect.left, y: t.clientY - rect.top });
			} else {
				lastTap = { x: t.clientX, y: t.clientY, at: now };
			}
			tapStart = null;
		}
	};

	const onTouchCancel = () => {
		activeTouches = 0;
		pinch = null;
		tapStart = null;
	};

	el.addEventListener("wheel", onWheel, { passive: false });
	el.addEventListener("gesturestart", onGestureStart, { passive: false } as AddEventListenerOptions);
	el.addEventListener("gesturechange", onGestureChange, { passive: false } as AddEventListenerOptions);
	el.addEventListener("gestureend", onGestureEnd, { passive: false } as AddEventListenerOptions);
	el.addEventListener("touchstart", onTouchStart, { passive: true });
	el.addEventListener("touchmove", onTouchMove, { passive: false });
	el.addEventListener("touchend", onTouchEnd, { passive: false });
	el.addEventListener("touchcancel", onTouchCancel, { passive: true });

	return () => {
		el.removeEventListener("wheel", onWheel);
		el.removeEventListener("gesturestart", onGestureStart);
		el.removeEventListener("gesturechange", onGestureChange);
		el.removeEventListener("gestureend", onGestureEnd);
		el.removeEventListener("touchstart", onTouchStart);
		el.removeEventListener("touchmove", onTouchMove);
		el.removeEventListener("touchend", onTouchEnd);
		el.removeEventListener("touchcancel", onTouchCancel);
	};
}
