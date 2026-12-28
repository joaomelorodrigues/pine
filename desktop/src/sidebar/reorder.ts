// Changing the order of the side bar by hand: a row is dragged onto another of its kind and goes before or after it,
// or is moved a place with Alt+↑ and Alt+↓. The order itself is the store's (`placeAgent`, `placeChat`).
import { type DragEvent, type KeyboardEvent, useState } from "react";
import { cn } from "cn";

/** An agent of the side bar, or one of its conversations: what a row can be let go on a chat as. */
export interface Carried {
	agent: string;
	session?: string;
}

/** What is being dragged, for what it passes over: a drag's data can only be read where it is let go. */
let held: { kind: string; id: string; item: Carried } | undefined;

/** A MIME type of the side bar's own, so that nothing else in the window takes a row for a tab or a file. */
const TYPE = "application/x-pine-row";

/** The row a drag of this window brings, if it is one of the side bar's. */
export const carried = (e: DragEvent): Carried | undefined => (e.dataTransfer.types.includes(TYPE) ? held?.item : undefined);

function pickUp(e: DragEvent, what: NonNullable<typeof held>): void {
	e.stopPropagation();
	held = what;
	e.dataTransfer.setData(TYPE, what.id);
	// It moves among the rows, and a chat takes a copy.
	e.dataTransfer.effectAllowed = "copyMove";
}

// A finger held on a row opens its menu, so there it drags nothing.
const canDrag = () => !matchMedia("(pointer: coarse)").matches;

/** What a row that has no place of its own to change needs to be let go on a chat. */
export const carrying = (item: Carried) => ({
	draggable: canDrag(),
	onDragStart: (e: DragEvent) => pickUp(e, { kind: "", id: item.session ?? item.agent, item }),
	onDragEnd: () => void (held = undefined),
});

/**
 * What a row needs to be put elsewhere. Rows of one `kind` take each other: `place` puts `id` before or after this one.
 * `across` is a row of tiles, which go side by side. The mark is a line where it would land.
 */
export function useReorder({ kind, id, item, across, place, step }: { kind: string; id: string; item: Carried; across?: boolean; place: (id: string, after: boolean) => void; step: (by: -1 | 1) => void }) {
	const [over, setOver] = useState<"before" | "after">();
	const sideOf = (e: DragEvent) => {
		const r = e.currentTarget.getBoundingClientRect();
		return (across ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2) ? "before" : "after";
	};
	const takes = () => held !== undefined && held.kind === kind && held.id !== id;
	return {
		className: cn(
			"relative",
			over && "before:pointer-events-none before:absolute before:z-20 before:rounded-full before:bg-primary",
			over && (across ? "before:inset-y-1 before:w-0.5" : "before:inset-x-1 before:h-0.5"),
			over === "before" && (across ? "before:-left-0.5" : "before:-top-px"),
			over === "after" && (across ? "before:-right-0.5" : "before:-bottom-px"),
		),
		draggable: canDrag(),
		onDragStart: (e: DragEvent) => pickUp(e, { kind, id, item }),
		onDragEnd: () => void (held = undefined),
		onDragOver: (e: DragEvent) => {
			if (!takes()) return;
			e.preventDefault();
			e.stopPropagation();
			e.dataTransfer.dropEffect = "move";
			setOver(sideOf(e));
		},
		onDragLeave: (e: DragEvent) => {
			if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(undefined);
		},
		onDrop: (e: DragEvent) => {
			setOver(undefined);
			if (!takes()) return;
			e.preventDefault();
			e.stopPropagation();
			const from = held!.id;
			held = undefined;
			place(from, sideOf(e) === "after");
		},
		onKeyDown: (e: KeyboardEvent) => {
			if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
			e.preventDefault();
			e.stopPropagation();
			step(e.key === "ArrowUp" ? -1 : 1);
		},
	};
}
