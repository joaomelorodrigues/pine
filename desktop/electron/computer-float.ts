// Pure geometry helpers for Pine's floating compact computer-use window and pointer-collision dodging.
// Zero Electron or DOM runtime dependency so Electron main and tests can share it directly.

export type FloatCorner = "top-right" | "top-left" | "bottom-right" | "bottom-left";

export interface FloatRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface FloatPoint {
	x: number;
	y: number;
}

/** Compact floating HUD window dimensions (matches Electron minWidth 440 and PANE_MIN 420). */
export const COMPUTER_FLOAT_SIZE = { width: 440, height: 620 } as const;

/** Margin from the display's workArea edge, in screen points. */
export const COMPUTER_FLOAT_INSET = 16;

/** Safety padding around the floating window when checking whether a pointer action would collide. */
export const COMPUTER_FLOAT_DODGE_MARGIN = 48;

/**
 * Platforms where Pine's floating compact window won't leak into agent screenshots:
 * macOS excludes floating Pine windows per-capture via ScreenCaptureKit (keeping them visible to
 * screen recorders), and Windows uses `setContentProtection(true)` (`WDA_EXCLUDEFROMCAPTURE`).
 * Linux/X11 `import` captures topmost windows regardless, so auto-floating stays off there.
 */
export function supportsComputerFloat(platform: string): boolean {
	return platform === "darwin" || platform === "win32";
}

/** Compact floating window rectangle tucked into one corner of `workArea`. */
export function compactFloatBounds(workArea: FloatRect, corner: FloatCorner = "top-right"): FloatRect {
	const inset = COMPUTER_FLOAT_INSET;
	const width = Math.round(Math.min(COMPUTER_FLOAT_SIZE.width, Math.max(360, workArea.width - inset * 2)));
	const height = Math.round(Math.min(COMPUTER_FLOAT_SIZE.height, Math.max(480, workArea.height - inset * 2)));
	const left = workArea.x + inset;
	const right = Math.max(left, workArea.x + workArea.width - width - inset);
	const top = workArea.y + inset;
	const bottom = Math.max(top, workArea.y + workArea.height - height - inset);
	const x = corner === "top-left" || corner === "bottom-left" ? left : right;
	const y = corner === "bottom-left" || corner === "bottom-right" ? bottom : top;
	return { x: Math.round(x), y: Math.round(y), width, height };
}

/** Whether any point lies inside `rect` expanded by `margin` on all sides. */
export function rectsTouchPoints(rect: FloatRect, points: readonly FloatPoint[], margin = COMPUTER_FLOAT_DODGE_MARGIN): boolean {
	for (const p of points) {
		if (p.x >= rect.x - margin && p.x <= rect.x + rect.width + margin && p.y >= rect.y - margin && p.y <= rect.y + rect.height + margin) {
			return true;
		}
	}
	return false;
}

/** Distance from point `p` to the nearest edge of `rect` (0 if inside). */
function distanceToRect(p: FloatPoint, rect: FloatRect): number {
	const dx = p.x < rect.x ? rect.x - p.x : p.x > rect.x + rect.width ? p.x - (rect.x + rect.width) : 0;
	const dy = p.y < rect.y ? rect.y - p.y : p.y > rect.y + rect.height ? p.y - (rect.y + rect.height) : 0;
	return Math.hypot(dx, dy);
}

const DODGE_ORDER: Record<FloatCorner, readonly FloatCorner[]> = {
	"top-right": ["top-left", "bottom-left", "bottom-right"],
	"top-left": ["top-right", "bottom-right", "bottom-left"],
	"bottom-right": ["bottom-left", "top-left", "top-right"],
	"bottom-left": ["bottom-right", "top-right", "top-left"],
};

/**
 * If any target screen point falls within `margin` of the floating window, picks the unobstructed
 * corner of `workArea` furthest from `points` (preferring a horizontal flip first). Returns
 * `undefined` when the current position is already clear.
 */
export function pickDodgeCorner(
	current: FloatRect,
	workArea: FloatRect,
	points: readonly FloatPoint[],
	currentCorner: FloatCorner = "top-right",
	margin = COMPUTER_FLOAT_DODGE_MARGIN,
): FloatCorner | undefined {
	if (!points.length || !rectsTouchPoints(current, points, margin)) return undefined;
	let best: FloatCorner | undefined;
	let bestHits = Infinity;
	let bestDist = -1;
	for (const corner of DODGE_ORDER[currentCorner]) {
		const candidate = compactFloatBounds(workArea, corner);
		let hits = 0;
		let minDist = Infinity;
		for (const p of points) {
			if (p.x >= candidate.x - margin && p.x <= candidate.x + candidate.width + margin && p.y >= candidate.y - margin && p.y <= candidate.y + candidate.height + margin) hits++;
			const d = distanceToRect(p, candidate);
			if (d < minDist) minDist = d;
		}
		if (hits < bestHits || (hits === bestHits && minDist > bestDist)) {
			best = corner;
			bestHits = hits;
			bestDist = minDist;
		}
	}
	return best;
}
