import type { ShapeId } from "@meowsora/bloub-core";
import { BloubBot } from "@meowsora/bloub-react";
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { faceOf, type FaceMood } from "./agent-face.tsx";
import { drawnShape } from "./bloub-shapes.ts";
import { luminance } from "../theme.ts";

/** How an avatar can be drawn: Bloub's finishes. The daemon knows the same names. */
export const MATERIALS = ["flat", "plush", "sticker", "matrix"] as const;
export const EXPRESSIONS = ["natural", "focus", "curious", "unsure", "smile", "surprise", "concern", "firm", "drowsy"] as const;
/** Bloub's own shapes. */
export const BLOUB_SHAPES: ShapeId[] = ["circle", "triangle", "diamond", "squircle", "capsule", "hexagon", "pebble", "cloud", "droplet", "ghost", "spark", "pentagon", "octopus", "flower"];

/** What an agent is drawn as: what was chosen, else what it was before Bloub (`faceOf`), by its name. */
export function bloubShapeOf(id: string, main?: boolean, chosen?: string): string {
	if (chosen && ((BLOUB_SHAPES as string[]).includes(chosen) || drawnShape(chosen))) return chosen;
	return faceOf(id, main);
}

function subscribeDark(change: () => void) {
	const seen = new MutationObserver(change);
	seen.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
	return () => seen.disconnect();
}
const motion = matchMedia("(prefers-reduced-motion: reduce)");
function subscribeMotion(change: () => void) {
	motion.addEventListener("change", change);
	return () => motion.removeEventListener("change", change);
}

const STATE = { idle: "idle", working: "work", waiting: "listen", happy: "idle", asleep: "sleep" } as const;

export function AgentBloub({ id, main, shape, material, expression, color, mood = "idle", alive, moving, fallback }: { id: string; main?: boolean; shape?: string; material?: string; expression?: string; color?: string; mood?: FaceMood; alive?: boolean; moving?: boolean; fallback: ReactNode }) {
	const dark = useSyncExternalStore(subscribeDark, () => document.documentElement.classList.contains("dark"));
	const still = useSyncExternalStore(subscribeMotion, () => motion.matches);
	const [failed, setFailed] = useState(false);
	const [over, setOver] = useState(false);
	const finish = MATERIALS.find((m) => m === material) ?? "flat";
	// Where WebGL cannot draw it, the plain face.
	if (failed) return fallback;
	const drawn = bloubShapeOf(id, main, shape);
	// A color as light as a light page, or as dark as a dark one, would not be seen: ink turns with the theme.
	const lost = color !== undefined && (dark ? luminance(color) < 0.01 : luminance(color) > 0.8);
	// A moving avatar is drawn every frame, about half a core for a list of them: they hold still but for the one
	// under the pointer, one at work, and the one being picked.
	const animated = !still && (moving || (alive === true && (over || mood === "working")));
	return (
		<span className="contents" onPointerEnter={() => setOver(true)} onPointerLeave={() => setOver(false)}>
			<BloubBot
				shape={drawnShape(drawn) ?? (drawn as ShapeId)}
				// The main agent without a color of its own is in ink, any other in gray.
				color={lost ? "ink" : ((color as `#${string}` | undefined) ?? (main ? "ink" : "gray"))}
				theme={dark ? "dark" : "light"}
				material={finish}
				state={STATE[mood]}
				expression={mood === "happy" ? "smile" : (EXPRESSIONS.find((e) => e === expression) ?? "natural")}
				size={64}
				paused={!animated}
				follow={animated}
				onRenderStatus={(status) => setFailed(status === "unavailable" || status === "error")}
				className="size-full! shrink-0"
			/>
		</span>
	);
}
