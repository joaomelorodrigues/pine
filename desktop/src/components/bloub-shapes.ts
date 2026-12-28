import { defineShape, SHAPES, type CustomShape } from "@meowsora/bloub-core";

/**
 * Pine's own shapes and its animals, for Bloub. Each is drawn on a 100×100 grid as a union of polygons, circles
 * and ellipses; Bloub takes one radius per angle, so what is farthest from `at` in each direction is the outline.
 */
type Part = { points: ReadonlyArray<readonly [number, number]> } | { oval: readonly [x: number, y: number, rx: number, ry: number] };
type Drawing = { at: readonly [number, number]; eyes: number; parts: Part[] };

const poly = (...points: Array<readonly [number, number]>): Part => ({ points });
const oval = (x: number, y: number, rx: number, ry = rx): Part => ({ oval: [x, y, rx, ry] });

const PINE: Record<string, Drawing> = {
	pine: { at: [50, 62], eyes: 66, parts: [poly([50, 8], [74, 40], [65, 40], [88, 82], [12, 82], [35, 40], [26, 40])] },
	acorn: { at: [50, 52], eyes: 62, parts: [poly([14, 44], [16, 32], [26, 22], [38, 17], [50, 16], [62, 17], [74, 22], [84, 32], [86, 44], [80, 48], [20, 48]), poly([22, 46], [78, 46], [76, 62], [66, 77], [50, 90], [34, 77], [24, 62]), poly([45, 8], [55, 8], [55, 20], [45, 20])] },
	mushroom: { at: [50, 52], eyes: 42, parts: [poly([12, 52], [15, 36], [28, 21], [50, 13], [72, 21], [85, 36], [88, 52], [80, 58], [66, 58], [66, 82], [58, 88], [42, 88], [34, 82], [34, 58], [20, 58])] },
	leaf: { at: [50, 50], eyes: 50, parts: [poly([17, 85], [16, 60], [24, 40], [40, 26], [60, 18], [86, 14], [85, 40], [76, 62], [62, 76], [42, 84])] },
	owl: { at: [50, 52], eyes: 48, parts: [poly([20, 12], [38, 25], [62, 25], [80, 12], [80, 60], [73, 79], [50, 88], [27, 79], [20, 60])] },
	sprout: { at: [50, 58], eyes: 65, parts: [oval(50, 67, 23), poly([50, 46], [40, 24], [18, 16], [22, 33], [36, 44]), poly([50, 46], [60, 24], [82, 16], [78, 33], [64, 44])] },
	log: { at: [50, 58], eyes: 60, parts: [poly([14, 42], [54, 42], [54, 22], [72, 22], [72, 42], [86, 42], [86, 80], [14, 80])] },
	stone: { at: [50, 56], eyes: 55, parts: [poly([22, 79], [12, 65], [14, 48], [26, 34], [42, 26], [62, 25], [78, 38], [90, 58], [86, 76], [72, 81])] },
	mountain: { at: [46, 66], eyes: 69, parts: [poly([8, 82], [38, 22], [55, 52], [67, 36], [92, 82])] },
	cabin: { at: [50, 58], eyes: 60, parts: [poly([50, 16], [87, 47], [83, 47], [83, 84], [17, 84], [17, 47], [13, 47]), poly([68, 18], [79, 18], [79, 44], [68, 44])] },
};

const ANIMALS: Record<string, Drawing> = {
	cat: { at: [50, 54], eyes: 56, parts: [oval(50, 60, 35, 28), poly([17, 56], [18, 12], [48, 34]), poly([83, 56], [82, 12], [52, 34])] },
	dog: { at: [50, 52], eyes: 50, parts: [oval(50, 53, 28, 33), poly([40, 22], [24, 19], [11, 29], [4, 50], [7, 66], [17, 70], [26, 62], [30, 40]), poly([60, 22], [76, 19], [89, 29], [96, 50], [93, 66], [83, 70], [74, 62], [70, 40])] },
	bunny: { at: [50, 58], eyes: 64, parts: [oval(50, 67, 31, 23), oval(34, 31, 10, 26), oval(66, 31, 10, 26)] },
	bear: { at: [50, 54], eyes: 55, parts: [oval(50, 57, 33, 31), oval(23, 30, 13), oval(77, 30, 13)] },
	mouse: { at: [50, 54], eyes: 61, parts: [oval(50, 63, 27, 26), oval(22, 33, 19), oval(78, 33, 19)] },
	fox: { at: [50, 52], eyes: 53, parts: [poly([10, 10], [40, 30], [60, 30], [90, 10], [84, 48], [96, 62], [72, 70], [50, 90], [28, 70], [4, 62], [16, 48])] },
	frog: { at: [50, 56], eyes: 56, parts: [oval(50, 63, 40, 24), oval(29, 39, 15), oval(71, 39, 15)] },
	fish: { at: [46, 52], eyes: 48, parts: [oval(42, 52, 32, 25), poly([66, 52], [94, 28], [88, 52], [94, 76])] },
	bird: { at: [50, 56], eyes: 52, parts: [oval(50, 58, 30), poly([44, 32], [38, 10], [50, 22], [62, 8], [58, 32]), poly([24, 52], [6, 68], [28, 74]), poly([76, 52], [94, 68], [72, 74])] },
	hedgehog: { at: [50, 60], eyes: 63, parts: [poly([8, 80], [14, 66], [6, 56], [18, 50], [14, 36], [28, 36], [30, 20], [42, 28], [50, 14], [58, 28], [70, 20], [72, 36], [86, 36], [82, 50], [94, 56], [86, 66], [92, 80])] },
};

/** How far along a ray from `at` the outline of a part is last met; 0 where it is not. */
function reach(part: Part, [cx, cy]: readonly [number, number], dx: number, dy: number): number {
	if ("oval" in part) {
		const [x, y, rx, ry] = part.oval;
		const [px, py, ux, uy] = [(cx - x) / rx, (cy - y) / ry, dx / rx, dy / ry];
		const a = ux * ux + uy * uy;
		const b = px * ux + py * uy;
		const under = b * b - a * (px * px + py * py - 1);
		return under < 0 ? 0 : Math.max(0, (-b + Math.sqrt(under)) / a);
	}
	let far = 0;
	part.points.forEach(([ax, ay], i) => {
		const [bx, by] = part.points[(i + 1) % part.points.length]!;
		const [ex, ey] = [bx - ax, by - ay];
		const cross = dx * ey - dy * ex;
		if (Math.abs(cross) < 1e-9) return;
		const t = ((ax - cx) * ey - (ay - cy) * ex) / cross;
		const u = ((ax - cx) * dy - (ay - cy) * dx) / cross;
		if (t > 0 && u >= 0 && u <= 1) far = Math.max(far, t);
	});
	return far;
}

function make(name: string, { at, eyes, parts }: Drawing): CustomShape {
	const corners = parts.flatMap((p) => ("points" in p ? p.points : [[p.oval[0] - p.oval[2], p.oval[1] - p.oval[3]], [p.oval[0] + p.oval[2], p.oval[1] + p.oval[3]]] as const));
	const span = (i: 0 | 1) => [Math.min(...corners.map((c) => c[i])), Math.max(...corners.map((c) => c[i]))] as const;
	const [[left, right], [top, bottom]] = [span(0), span(1)];
	// The wider side is a little over the reference circle's diameter, as Bloub's own shapes are.
	const unit = Math.max(right - left, bottom - top) / 2.15;
	const exact = (angle: number) => Math.max(...parts.map((p) => reach(p, at, Math.cos(angle), Math.sin(angle)))) / unit;
	// Averaged over a few degrees, or sharp notches draw as dark ticks.
	const radius = (angle: number) => {
		let sum = 0;
		for (let i = -5; i <= 5; i++) sum += exact(angle + i * 0.012);
		return sum / 11;
	};
	return defineShape({
		name,
		faceY: (eyes - at[1]) / unit,
		shiftY: (at[1] - (top + bottom) / 2) / unit,
		travel: [0.55, 0.5],
		radius,
		// Bloub's own clearance for the eyes shrinks them to dots in narrow shapes: keep them just inside instead.
		safeRadii: Array.from({ length: 512 }, (_, i) => radius((i / 512) * Math.PI * 2) * 0.92),
	});
}

export const PINE_NAMES = Object.keys(PINE);
export const ANIMAL_NAMES = Object.keys(ANIMALS);
const DRAWINGS = { ...PINE, ...ANIMALS };
const made = new Map<string, CustomShape>();

/** The shape of one of these names, made when first drawn; undefined for Bloub's own. */
export function drawnShape(name: string): CustomShape | undefined {
	if (!Object.hasOwn(DRAWINGS, name)) return undefined;
	let shape = made.get(name);
	if (!shape) made.set(name, (shape = make(name, DRAWINGS[name]!)));
	return shape;
}

/** A shape's outline as the views draw it (`ViewAgent.face`): a path on a 100×100 grid, and where its eyes are. */
export function viewPath(name: string): { d: string; x: number; y: number; gap: number } | undefined {
	const shape = drawnShape(name) ?? SHAPES.find((s) => s.id === name);
	if (!shape) return undefined;
	const [scale, down] = [36, shape.shiftY];
	const points = shape.radii.filter((_, i) => i % 4 === 0).map((r, i, all) => {
		const angle = (i / all.length) * Math.PI * 2;
		return `${(50 + Math.cos(angle) * r * scale).toFixed(1)} ${(50 + (Math.sin(angle) * r + down) * scale).toFixed(1)}`;
	});
	return { d: `M${points.join("L")}Z`, x: 50, y: Math.round(50 + (down + shape.faceY) * scale), gap: 20 };
}
