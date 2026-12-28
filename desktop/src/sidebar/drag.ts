import { type CSSProperties, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { store } from "../model.ts";
import { plural } from "../text.ts";

/** A conversation held in a drag: whose it is, whether it is pinned, its custom zone if any, whether it is archived, and which zone well the drag started from (if any). */
export interface Held {
	agent: string;
	session: string;
	pinned: boolean;
	zone?: string;
	archived?: boolean;
	fromZone?: "pinned" | "custom" | "archive";
}

/** Optional source descriptor when the drag represents a whole folder rather than individual conversation rows. */
export interface DragSource {
	kind: "folder";
	folder: string;
	name: string;
}

/** The conversations being dragged in the side bar: one, or the selection. One window, one drag: nothing of it rides on the event, which other pages could read. */
let dragging: Held[] | undefined;
/** Origin metadata for the active sidebar drag (set for folder drags; undefined for conversation row drags). */
let dragSource: DragSource | undefined;
/** The agent whose header is being dragged: only a composer takes it. */
let draggingAgent: string | undefined;
/** Innermost drop target currently hovered during a drag so nested targets (e.g. an AgentSection inside the main list) never highlight simultaneously. */
let activeTarget: symbol | undefined;

const dragListeners = new Set<() => void>();
const subscribeDrag = (listener: () => void) => {
	dragListeners.add(listener);
	return () => {
		dragListeners.delete(listener);
	};
};
const emitDrag = () => {
	for (const listener of dragListeners) listener();
};
const setActiveTarget = (next: symbol | undefined) => {
	if (activeTarget === next) return;
	activeTarget = next;
	emitDrag();
};

export const dragActive = () => Boolean(dragging);

/** Reactive flag: true while an in-window drag holds at least one unpinned conversation that can be dropped onto Pinned. */
export function usePinDragActive(): boolean {
	return useSyncExternalStore(subscribeDrag, () => Boolean(dragging?.some((h) => !h.pinned)), () => false);
}

/** Reactive flag: true while an in-window drag holds at least one unarchived conversation that can be dropped onto Archive. */
export function useArchiveDragActive(): boolean {
	return useSyncExternalStore(subscribeDrag, () => Boolean(dragging?.some((h) => !h.archived)), () => false);
}

/** Reactive flag: true while any conversations are being dragged in the side bar (reveals the "+ New zone" drop well). */
export function useAnyZoneDragActive(): boolean {
	return useSyncExternalStore(subscribeDrag, () => Boolean(dragging?.length), () => false);
}

/** Conversations currently held in an in-window sidebar drag (read-only view). */
export const heldDrag = (): readonly Held[] | undefined => dragging;

/** True while the active sidebar drag started from a folder header rather than individual conversation rows. */
export const isFolderDrag = (): boolean => dragSource?.kind === "folder";

/** Consume the held sidebar drag on drop outside the sidebar (e.g. onto the composer). */
export function takeDrag(): Held[] | undefined {
	const held = dragging;
	if (!held) return undefined;
	dragging = undefined;
	dragSource = undefined;
	activeTarget = undefined;
	emitDrag();
	store.clearSelection();
	return held;
}

/**
 * A drag of conversations starts: what is held is noted, and several are drawn as a count beside the pointer (with
 * `of`, the group they are dragged as: "Taxes · 3 conversations"). With nothing to hold (a group that is empty), no
 * drag starts.
 */
export function startDrag(e: ReactDragEvent, held: Held[], title: string, of?: string, fromZone?: "pinned" | "custom" | "archive", source?: DragSource): void {
	if (!held.length) return e.preventDefault();
	dragging = fromZone ? held.map((h) => ({ ...h, fromZone })) : held;
	dragSource = source;
	activeTarget = undefined;
	emitDrag();
	const said = of ? `${of} · ${plural(held.length, "conversation")}` : held.length > 1 ? plural(held.length, "conversation") : title;
	e.dataTransfer.effectAllowed = source ? "move" : "copyMove";
	e.dataTransfer.setData("text/plain", said);
	if (held.length < 2 && !of) return;
	const ghost = document.createElement("div");
	ghost.textContent = said;
	ghost.className = "pointer-events-none fixed -top-24 left-0 rounded-md bg-primary px-2 py-1 text-xs font-medium text-primary-foreground";
	document.body.append(ghost);
	e.dataTransfer.setDragImage(ghost, 12, 12);
	setTimeout(() => ghost.remove());
}

/** A drag of an agent's header starts: let go on a composer, it mentions the agent. */
export function startAgentDrag(e: ReactDragEvent, agent: string): void {
	draggingAgent = agent;
	e.dataTransfer.effectAllowed = "copy";
	e.dataTransfer.setData("text/plain", `@${agent}`);
}

export const heldAgent = (): string | undefined => draggingAgent;

export function endDrag(): void {
	draggingAgent = undefined;
	if (!dragging && !dragSource && !activeTarget) return;
	dragging = undefined;
	dragSource = undefined;
	activeTarget = undefined;
	emitDrag();
}

/** Pointer movement in pixels before a press on a zone header becomes a reorder drag rather than a click (matches ViewMenu). */
const DRAG_THRESHOLD = 4;

interface ZonePointerDrag {
	id: string;
	fromIndex: number;
	toIndex: number;
	dy: number;
	shift: number;
}

/** Move `fromId` before or after `toVisibleId` inside the daemon's unified `zoneOrder()`. */
function commitZoneReorder(fromId: string, toVisibleId: string, place: "before" | "after"): void {
	const order = store.zoneOrder();
	const fromIdx = order.indexOf(fromId);
	const toIdx = order.indexOf(toVisibleId);
	if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
	const raw = place === "after" ? toIdx + 1 : toIdx;
	const dest = fromIdx < raw ? raw - 1 : raw;
	if (dest !== fromIdx) void store.moveZone(fromId, dest);
}

export interface ZoneReorderItem {
	ref: (el: HTMLElement | null) => void;
	isDragging: boolean;
	isHolding: boolean;
	/** Non-null while any zone in the stack is actively dragging. */
	stackDragging: boolean;
	wellStyle?: CSSProperties;
	headerProps: {
		onPointerDown?: (e: ReactPointerEvent<HTMLElement>) => void;
		onDragStart?: (e: ReactDragEvent<HTMLElement>) => void;
		onClickCapture: (e: ReactMouseEvent<HTMLElement>) => void;
		onKeyDown?: (e: ReactKeyboardEvent<HTMLElement>) => void;
	};
}

/**
 * Pointer-based physical drag-to-reorder for a vertical stack (zones, favorites rail), matching
 * `ViewMenu`'s `OrderedCheckItems`: the dragged item tracks the pointer via `translate3d` while siblings
 * slide smoothly out of the way, with Escape to cancel and `Alt+↑/↓` keyboard reordering.
 */
export function usePointerReorderStack(
	ids: readonly string[],
	onCommit: (fromId: string, toId: string, edge: "before" | "after") => void,
): (id: string, opts?: { disabled?: boolean }) => ZoneReorderItem {
	const [holding, setHolding] = useState<string | undefined>();
	const [drag, setDrag] = useState<ZonePointerDrag | undefined>();
	const itemRefs = useRef(new Map<string, HTMLElement>());
	const suppressClick = useRef(false);
	const stopDrag = useRef<(() => void) | undefined>(undefined);
	const latest = useRef({ ids, onCommit });
	latest.current = { ids, onCommit };

	useEffect(() => () => stopDrag.current?.(), []);

	const canDrag = ids.length > 1;

	const startPointer = (id: string, e: ReactPointerEvent<HTMLElement>) => {
		if (!canDrag || e.button !== 0) return;
		// Ignore React synthetic events bubbling out of portaled menus/popovers mounted inside the header.
		if (!e.currentTarget.contains(e.target as Node)) return;
		if ((e.target as HTMLElement | null)?.closest("input,textarea,[data-action],[data-pinned-action],[data-zone-action],[data-archive-action]")) return;
		stopDrag.current?.();
		const targetEl = e.currentTarget;
		const { pointerId, clientX: startX, clientY: startY } = e;
		let active = false;
		let captured = false;
		let view: HTMLElement | null = null;
		let startScrollTop = 0;
		let lastClientY = startY;
		let scrollFrame = 0;
		let snapshot:
			| {
					order: string[];
					fromIndex: number;
					origTop: number;
					shift: number;
					targetTops: number[];
					minDy: number;
					maxDy: number;
			  }
			| undefined;
		let currentTo = -1;

		setHolding(id);
		document.body.style.cursor = "grabbing";

		const stopScroll = () => {
			if (scrollFrame) cancelAnimationFrame(scrollFrame);
			scrollFrame = 0;
		};

		const cleanup = () => {
			stopScroll();
			if (captured) {
				captured = false;
				try {
					targetEl.releasePointerCapture(pointerId);
				} catch {}
			}
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
			window.removeEventListener("keydown", onKey, true);
			window.removeEventListener("blur", onCancel);
			document.body.style.removeProperty("cursor");
			stopDrag.current = undefined;
			setHolding(undefined);
			setDrag(undefined);
		};

		const silenceNextClick = () => {
			suppressClick.current = true;
			setTimeout(() => {
				suppressClick.current = false;
			}, 0);
		};

		const updateAt = (clientY: number) => {
			if (!snapshot) return;
			const scrollDelta = (view?.scrollTop ?? 0) - startScrollTop;
			const dy = Math.max(snapshot.minDy, Math.min(snapshot.maxDy, clientY - startY + scrollDelta));
			const draggedTop = snapshot.origTop + dy;
			let toIndex = 0;
			let best = Math.abs(draggedTop - snapshot.targetTops[0]);
			for (let k = 1; k < snapshot.targetTops.length; k++) {
				const dist = Math.abs(draggedTop - snapshot.targetTops[k]);
				if (dist < best) {
					best = dist;
					toIndex = k;
				}
			}
			currentTo = toIndex;
			setDrag({ id, fromIndex: snapshot.fromIndex, toIndex, dy, shift: snapshot.shift });
		};

		const stepScroll = () => {
			scrollFrame = 0;
			if (!active || !view) return;
			const at = view.getBoundingClientRect();
			const up = at.top + EDGE - lastClientY;
			const down = lastClientY - (at.bottom - EDGE);
			const by = up > 0 ? -Math.ceil(Math.min(up, EDGE) / 4) : down > 0 ? Math.ceil(Math.min(down, EDGE) / 4) : 0;
			if (!by || (by < 0 ? view.scrollTop <= 0 : view.scrollTop + view.clientHeight >= view.scrollHeight)) return;
			view.scrollTop += by;
			updateAt(lastClientY);
			scrollFrame = requestAnimationFrame(stepScroll);
		};

		const onMove = (ev: PointerEvent) => {
			if (ev.pointerId !== pointerId) return;
			lastClientY = ev.clientY;
			if (!active) {
				if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD) return;
				const order = [...latest.current.ids];
				const fromIndex = order.indexOf(id);
				const rects = order.map((v) => itemRefs.current.get(v)?.getBoundingClientRect());
				if (fromIndex < 0 || rects.some((r) => !r) || rects.length < 2) return;
				const measured = rects as DOMRect[];
				const gap = Math.max(0, measured[1].top - measured[0].bottom);
				const shift = measured[fromIndex].height + gap;
				const others = measured.filter((_, i) => i !== fromIndex);
				const targetTops: number[] = [];
				let cursor = measured[0].top;
				for (let k = 0; k < order.length; k++) {
					targetTops.push(cursor);
					if (k < others.length) cursor += others[k].height + gap;
				}
				const origTop = measured[fromIndex].top;
				view = targetEl.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
				startScrollTop = view?.scrollTop ?? 0;
				snapshot = {
					order,
					fromIndex,
					origTop,
					shift,
					targetTops,
					minDy: targetTops[0] - origTop,
					maxDy: targetTops[targetTops.length - 1] - origTop,
				};
				currentTo = fromIndex;
				active = true;
				try {
					targetEl.setPointerCapture(pointerId);
					captured = true;
				} catch {}
			}
			if (!snapshot) return;
			ev.preventDefault();
			updateAt(ev.clientY);
			if (view && !scrollFrame) {
				const at = view.getBoundingClientRect();
				if (ev.clientY < at.top + EDGE || ev.clientY > at.bottom - EDGE) scrollFrame = requestAnimationFrame(stepScroll);
			}
		};

		const onUp = (ev: PointerEvent) => {
			if (ev.pointerId !== pointerId) return;
			const wasActive = active;
			const snap = snapshot;
			const target = currentTo;
			cleanup();
			if (!wasActive || !snap) return;
			silenceNextClick();
			if (target !== snap.fromIndex) {
				latest.current.onCommit(id, snap.order[target], target < snap.fromIndex ? "before" : "after");
			}
		};

		const onCancel = () => {
			const wasActive = active;
			cleanup();
			if (wasActive) silenceNextClick();
		};

		const onKey = (ev: KeyboardEvent) => {
			if (ev.key !== "Escape" || !active) return;
			ev.preventDefault();
			ev.stopPropagation();
			onCancel();
		};

		stopDrag.current = cleanup;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
		window.addEventListener("keydown", onKey, true);
		window.addEventListener("blur", onCancel);
	};

	return (id: string, opts?: { disabled?: boolean }): ZoneReorderItem => {
		const index = ids.indexOf(id);
		const enabled = canDrag && index >= 0 && !opts?.disabled;
		const isHolding = holding === id;
		const isDragging = drag?.id === id;
		let shiftY = 0;
		if (drag && index >= 0) {
			if (isDragging) shiftY = drag.dy;
			else if (drag.fromIndex < drag.toIndex && index > drag.fromIndex && index <= drag.toIndex) shiftY = -drag.shift;
			else if (drag.fromIndex > drag.toIndex && index >= drag.toIndex && index < drag.fromIndex) shiftY = drag.shift;
		}
		return {
			ref: (el: HTMLElement | null) => {
				if (el) itemRefs.current.set(id, el);
				else itemRefs.current.delete(id);
			},
			isDragging,
			isHolding,
			stackDragging: Boolean(drag),
			wellStyle: drag && index >= 0 ? { transform: `translate3d(0, ${shiftY}px, 0)` } : undefined,
			headerProps: {
				onPointerDown: enabled ? (e) => startPointer(id, e) : undefined,
				onDragStart: enabled
					? (e) => {
							if (!e.currentTarget.contains(e.target as Node)) return;
							e.preventDefault();
						}
					: undefined,
				onClickCapture: (e) => {
					if (!suppressClick.current || !e.currentTarget.contains(e.target as Node)) return;
					e.preventDefault();
					e.stopPropagation();
				},
				onKeyDown: enabled
					? (e) => {
							if (!e.currentTarget.contains(e.target as Node)) return;
							if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
							const targetIndex = e.key === "ArrowUp" ? index - 1 : index + 1;
							if (targetIndex < 0 || targetIndex >= ids.length) return;
							e.preventDefault();
							e.stopPropagation();
							latest.current.onCommit(id, ids[targetIndex], e.key === "ArrowUp" ? "before" : "after");
						}
					: undefined,
			},
		};
	};
}

/** Pointer-based physical drag-to-reorder for the zones stack (`Pinned`, custom zones, `Archive`). */
export function useZoneReorderStack(ids: readonly string[]): (id: string, opts?: { disabled?: boolean }) => ZoneReorderItem {
	return usePointerReorderStack(ids, commitZoneReorder);
}

/**
 * How a place that takes a drop shows it while what is held is over it: the row's own highlight and the stock focus
 * ring, inside it so that its neighbours do not cover it. Where nothing can be dropped the pointer says so itself.
 */
export const DROP_TARGET = "rounded-md data-[drop]:bg-sidebar-accent data-[drop]:ring-2 data-[drop]:ring-sidebar-ring data-[drop]:ring-inset";

/** A place a drag can be dropped on: `fits` says whether what is held can go there, `drop` puts it there. */
function useTarget(fits: (held: Held[], source: DragSource | undefined) => boolean, drop: (held: Held[], source: DragSource | undefined) => void) {
	const idRef = useRef<symbol | undefined>(undefined);
	if (!idRef.current) idRef.current = Symbol("drop-target");
	const id = idRef.current;
	const over = useSyncExternalStore(subscribeDrag, () => Boolean(dragging && activeTarget === id), () => false);
	const ok = () => Boolean(dragging && fits(dragging, dragSource));
	return {
		"data-drop": over ? "" : undefined,
		onDragOver: (e: ReactDragEvent) => {
			if (!ok()) return;
			e.preventDefault();
			e.stopPropagation();
			e.dataTransfer.dropEffect = "move";
			setActiveTarget(id);
		},
		onDragLeave: (e: ReactDragEvent) => {
			if (!e.currentTarget.contains(e.relatedTarget as Node | null) && activeTarget === id) setActiveTarget(undefined);
		},
		onDrop: (e: ReactDragEvent) => {
			if (activeTarget === id) activeTarget = undefined;
			if (!ok()) return;
			e.preventDefault();
			e.stopPropagation();
			const held = dragging!;
			const source = dragSource;
			dragging = undefined;
			dragSource = undefined;
			activeTarget = undefined;
			emitDrag();
			drop(held, source);
			// Dropped, the selection has done what it was made for.
			store.clearSelection();
		},
	};
}

/** Whether a held conversation is being dragged out of a custom zone, Archive, or Pinned and can return to the main list. */
const leavingZone = (h: Held) => Boolean((h.fromZone === "custom" && h.zone) || h.archived || (h.fromZone === "pinned" && h.pinned));

/**
 * An agent section drop target: another agent's conversations dropped here are handed to this agent (after the
 * owner's yes: `Store.moveToAgent`), and this agent's own zoned, archived, or Pinned-dragged conversations dropped
 * here return to its main list. Folder drags are ignored so dropping a folder out of a zone over an agent-grouped
 * main list bubbles to `useMainListDrop` instead of reassigning agent ownership.
 */
export function useDrop(agent: string) {
	const here = (h: Held) => h.agent === agent;
	const peerTarget = store.isPeerTarget(agent);
	return useTarget(
		(held, source) => {
			if (source?.kind === "folder") return false;
			if (peerTarget) {
				// A remote peer agent section only accepts dropping its own zoned, archived, or pinned conversations back.
				return held.every((h) => here(h)) && held.some(leavingZone);
			}
			if (held.some((h) => store.isPeerTarget(h.agent))) return false;
			return held.some((h) => !here(h) || leavingZone(h));
		},
		(held) => {
			const zoned = held.filter((h) => here(h) && h.fromZone === "custom" && h.zone).map(({ agent: a, session }) => ({ agent: a, session }));
			const archived = held.filter((h) => here(h) && h.archived).map(({ agent: a, session }) => ({ agent: a, session }));
			const unpin = held.filter((h) => here(h) && h.fromZone === "pinned" && h.pinned).map(({ agent: a, session }) => ({ agent: a, session }));
			if (zoned.length) void store.moveManyToZone(zoned, null);
			if (archived.length) void store.archiveMany(archived, false);
			if (unpin.length) void store.pinMany(unpin, false);
			if (peerTarget) return;
			const others = held.filter((h) => !here(h));
			if (others.length) void store.moveToAgent(others, agent);
		},
	);
}

/**
 * Main list drop target below ZonesStack: accepts conversations dragged out of a custom zone, Archive, or Pinned in
 * every grouping (Folder, Time, None, single-agent, or empty space in Agent grouping) and returns them to the main list.
 */
export function useMainListDrop() {
	return useTarget(
		(held) => held.some(leavingZone),
		(held) => {
			const zoned = held.filter((h) => h.fromZone === "custom" && h.zone).map(({ agent, session }) => ({ agent, session }));
			const archived = held.filter((h) => h.archived).map(({ agent, session }) => ({ agent, session }));
			const unpin = held.filter((h) => h.fromZone === "pinned" && h.pinned).map(({ agent, session }) => ({ agent, session }));
			if (zoned.length) void store.moveManyToZone(zoned, null);
			if (archived.length) void store.archiveMany(archived, false);
			if (unpin.length) void store.pinMany(unpin, false);
		},
	);
}

/** Pinned takes what is held, whoever's it is, when some of it is not pinned yet: dropped there, it is pinned. */
export function usePinDrop() {
	return useTarget(
		(held) => held.some((h) => !h.pinned),
		(held) => void store.pinMany(held.filter((h) => !h.pinned), true),
	);
}

/** Archive takes what is held, whoever's it is, when some of it is not archived yet: dropped there, it is archived. */
export function useArchiveDrop() {
	return useTarget(
		(held) => held.some((h) => !h.archived),
		(held) => void store.archiveMany(held.filter((h) => !h.archived).map(({ agent, session }) => ({ agent, session })), true),
	);
}

/** A custom zone takes any held conversations not already in it (from any agent, including pinned ones). */
export function useZoneDrop(zoneId: string) {
	return useTarget(
		(held) => held.some((h) => h.zone !== zoneId),
		(held) => void store.moveManyToZone(held.filter((h) => h.zone !== zoneId).map(({ agent, session }) => ({ agent, session })), zoneId),
	);
}

/** Pick a valid, unused zone name from a dragged folder's display name, falling back to daemon auto-naming (`Zone N`). */
function folderZoneName(name: string | undefined): string | undefined {
	const clean = name?.trim().replace(/\s+/g, " ").slice(0, 40).trim() ?? "";
	if (!clean || /\p{Cc}/u.test(clean)) return undefined;
	const low = clean.toLowerCase();
	if (low === "pinned" || low === "archive") return undefined;
	if (store.zones.some((z) => z.name.toLowerCase() === low)) return undefined;
	return clean;
}

/** The ephemeral "+ New zone" drop slot creates a new zone immediately with whatever was dropped onto it (named after the folder when dragging a folder and that name is free, else auto-named `Zone N`). */
export function useNewZoneDrop() {
	return useTarget(
		(held) => held.length > 0,
		(held, source) =>
			void store.createZoneWith(
				held.map(({ agent, session }) => ({ agent, session })),
				source?.kind === "folder" ? folderZoneName(source.name) : undefined,
			),
	);
}

/** How near an edge of the list the pointer has to be for the list to move, in pixels. */
const EDGE = 56;

/**
 * While conversations are dragged, the list moves with them: with the pointer near its top or its bottom edge (or
 * past it, over what is above or below the list in the side bar) it scrolls that way, the faster the nearer. It
 * stops where the pointer leaves the side bar, and when the drag ends.
 */
export function useDragScroll(list: RefObject<HTMLElement | null>): void {
	useEffect(() => {
		// The list may not be drawn yet when this starts (its conversations are still loading): it is looked up as the drag moves.
		const viewOf = () => list.current?.closest<HTMLElement>("[data-slot=scroll-area-viewport]") ?? undefined;
		const aroundOf = (view: HTMLElement) => view.closest<HTMLElement>("[data-slot=sidebar]") ?? view;
		let y: number | undefined;
		let frame = 0;
		const step = () => {
			frame = 0;
			const view = viewOf();
			if (!dragActive() || y === undefined || !view) return;
			const at = view.getBoundingClientRect();
			const up = at.top + EDGE - y;
			const down = y - (at.bottom - EDGE);
			const by = up > 0 ? -Math.ceil(Math.min(up, EDGE) / 4) : down > 0 ? Math.ceil(Math.min(down, EDGE) / 4) : 0;
			if (!by || (by < 0 ? view.scrollTop <= 0 : view.scrollTop + view.clientHeight >= view.scrollHeight)) return;
			view.scrollTop += by;
			frame = requestAnimationFrame(step);
		};
		const stop = () => {
			y = undefined;
			if (frame) cancelAnimationFrame(frame);
			frame = 0;
		};
		const over = (e: DragEvent) => {
			const view = viewOf();
			// Only while the pointer is over the side bar: past it, the list holds still.
			if (!dragActive() || !view || !aroundOf(view).contains(e.target as Node | null)) return stop();
			y = e.clientY;
			if (!frame) frame = requestAnimationFrame(step);
		};
		// A valid drop target stops propagation, so observe the pointer before it reaches a row.
		document.addEventListener("dragover", over, true);
		document.addEventListener("dragend", stop);
		document.addEventListener("drop", stop);
		return () => {
			stop();
			document.removeEventListener("dragover", over, true);
			document.removeEventListener("dragend", stop);
			document.removeEventListener("drop", stop);
		};
	}, [list]);
}
