import { type CSSProperties, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import type { TileStatus } from "../standing.ts";

/**
 * The shapes an agent's avatar can have, on a 100×100 grid: the outline (its corners are rounded by a stroke of
 * the same color), where the eyes are, and how far apart. The daemon knows the same names (`AVATAR_SHAPES` in src/config.ts).
 */
export const FACES = {
	pine: { d: "M50 13 72 42H63L84 80H16L37 42H28Z", x: 50, y: 63, gap: 17 },
	acorn: { d: "M14 42C14 24 30 15 50 15S86 24 86 42ZM22 57H78C77 74 63 82 50 90 37 82 23 74 22 57Z", x: 50, y: 67, gap: 20 },
	mushroom: { d: "M12 52C12 28 30 14 50 14S88 28 88 52ZM36 52H64V86H36Z", x: 50, y: 38, gap: 22 },
	leaf: { d: "M18 82C12 42 40 16 84 16 88 58 60 88 18 82Z", x: 51, y: 49, gap: 20 },
	owl: { d: "M20 15 38 25H62L80 15V60C80 78 67 87 50 87S20 78 20 60Z", x: 50, y: 48, gap: 26 },
	sprout: { d: "M50 46A21 21 0 1 0 50 88 21 21 0 1 0 50 46ZM50 40C49 25 37 16 21 17 22 32 34 41 50 40ZM50 40C51 25 63 16 79 17 78 32 66 41 50 40Z", x: 50, y: 66, gap: 17 },
	log: { d: "M14 42H56V22H70V42H86V80H14Z", x: 48, y: 61, gap: 22 },
	stone: { d: "M24 80C10 76 10 52 24 37 40 21 66 21 79 39 92 58 88 80 73 81Z", x: 51, y: 56, gap: 22 },
	mountain: { d: "M12 80 38 27 55 56 66 42 88 80Z", x: 42, y: 64, gap: 17 },
	cabin: { d: "M50 16 85 47V84H15V47Z", x: 50, y: 61, gap: 22 },
} as const;
export type FaceShape = keyof typeof FACES;
export const FACE_SHAPES = Object.keys(FACES) as FaceShape[];

/** What of an agent says how its avatar looks, to hand on to `AgentAvatar`. */
export function lookOf(a?: { shape?: string; material?: string; expression?: string }): { shape?: string; material?: string; expression?: string } {
	return { shape: a?.shape, material: a?.material, expression: a?.expression };
}

/** The shape of an agent that has none of its own: the main agent's is the pine, any other's goes by its name and stays. */
export function faceOf(id: string, main?: boolean, shape?: string): FaceShape {
	if (shape && Object.hasOwn(FACES, shape)) return shape as FaceShape;
	if (main) return "pine";
	let n = 0;
	for (const c of id) n = (n * 31 + c.codePointAt(0)!) >>> 0;
	return FACE_SHAPES[1 + (n % (FACE_SHAPES.length - 1))]!;
}

/** What the eyes say: nothing in particular, at work, waiting for the owner, an answer nobody read, nothing to do for days. */
export type FaceMood = "idle" | "working" | "waiting" | "happy" | "asleep";

/** After this long without a word an agent's eyes are shut, until the pointer comes near. */
const ASLEEP_MS = 3 * 24 * 60 * 60 * 1000;
/** The mood of an agent whose conversations stand like this, the newest used at `last`. */
export function moodOf(status: TileStatus, last?: number): FaceMood {
	if (status.waits || status.failed) return "waiting";
	if (status.working) return "working";
	if (status.unread) return "happy";
	return last && Date.now() - last > ASLEEP_MS ? "asleep" : "idle";
}

// ---- the eyes that follow the pointer -----------------------------------------------------------------
// One listener and one timer for all faces, and neither while there is none, the window is hidden or motion is reduced.

const REACH = 5;
const TICK_MS = 800;
const faces = new Set<SVGSVGElement>();
let pointer: { x: number; y: number } | undefined;
let frame = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let beat = 0;
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function look(): void {
	frame = 0;
	if (!pointer || still()) return;
	const { x, y } = pointer;
	// All are measured before any is moved, so that the page is laid out once.
	const at = [...faces].map((el) => ({ el, box: el.getBoundingClientRect() }));
	for (const { el, box } of at) {
		const [dx, dy] = [x - box.x - box.width / 2, y - box.y - box.height / 2];
		const far = Math.hypot(dx, dy) || 1;
		const by = (Math.min(1, far / 90) * REACH) / far;
		if (el.dataset.mood === "asleep") el.toggleAttribute("data-awake", far < 90);
		if (el.dataset.mood === "working") continue;
		el.style.setProperty("--look-x", `${(dx * by).toFixed(1)}px`);
		el.style.setProperty("--look-y", `${(dy * by * 0.8).toFixed(1)}px`);
	}
}
const onPointer = (e: PointerEvent) => {
	pointer = { x: e.clientX, y: e.clientY };
	frame ||= requestAnimationFrame(look);
};
function tick(): void {
	if (document.hidden || still()) return;
	beat++;
	for (const el of faces) {
		if (el.dataset.mood === "working") {
			el.style.setProperty("--look-x", `${beat % 2 ? REACH : -REACH}px`);
			el.style.setProperty("--look-y", "2px");
		}
		if (Math.random() > 0.2) continue;
		el.setAttribute("data-blink", "");
		setTimeout(() => el.removeAttribute("data-blink"), 130);
	}
}
function follow(el: SVGSVGElement): () => void {
	if (!faces.size) {
		addEventListener("pointermove", onPointer, { passive: true });
		timer = setInterval(tick, TICK_MS);
	}
	faces.add(el);
	return () => {
		faces.delete(el);
		if (faces.size) return;
		removeEventListener("pointermove", onPointer);
		clearInterval(timer);
	};
}

/**
 * An agent's face: a shape in its color, with two eyes. `alive` ones follow the pointer and blink; the others look
 * straight ahead. Without `eyes` only the shape, where there is no room for them. Drawn in the text color, the eyes in `--face-eyes`.
 */
export function AgentFace({ shape, mood = "idle", alive, eyes = true, className, style }: { shape: FaceShape; mood?: FaceMood; alive?: boolean; eyes?: boolean; className?: string; style?: CSSProperties }) {
	const ref = useRef<SVGSVGElement>(null);
	useEffect(() => (alive && ref.current ? follow(ref.current) : undefined), [alive]);
	const { d, x, y, gap } = FACES[shape];
	const at = [x - gap / 2, x + gap / 2];
	return (
		<svg ref={ref} viewBox="0 0 100 100" aria-hidden="true" data-slot="agent-face" data-shape={shape} data-mood={mood} className={cn("group/face overflow-visible", className)} style={style}>
			<path d={d} fill="currentColor" stroke="currentColor" strokeWidth={10} strokeLinejoin="round" />
			{eyes ? (
				<g className="agent-face-eyes" stroke="var(--face-eyes)" strokeWidth={5} strokeLinecap="round" fill="none">
					{mood === "happy" ? at.map((c) => <path key={c} d={`M${c - 6} ${y + 3}Q${c} ${y - 8} ${c + 6} ${y + 3}`} />) : at.map((c) => <circle key={c} className="agent-face-open" cx={c} cy={y} r={6} fill="var(--face-eyes)" stroke="none" />)}
					{mood === "asleep" ? at.map((c) => <path key={c} className="agent-face-shut" d={`M${c - 6} ${y + 1}H${c + 6}`} />) : null}
				</g>
			) : null}
		</svg>
	);
}
