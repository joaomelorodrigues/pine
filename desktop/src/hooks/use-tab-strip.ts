import { useLayoutEffect, useRef, useState } from "react";

/** Attach the ref to the scrolling strip, or to the tab list inside a fading ScrollArea. */
export function useTabStrip(value: string | number | undefined, faded = false) {
	const [root, setRoot] = useState<HTMLElement | null>(null);
	const revealSelection = useRef<() => void>(null);
	useLayoutEffect(() => {
		if (!root) return;
		const view = faded ? root.closest<HTMLElement>("[data-slot=scroll-area-viewport]") : root;
		const list = root.matches("[role=tablist]") ? root : root.querySelector<HTMLElement>("[role=tablist]");
		if (!view || !list) return;
		let lastScroll = view.scrollLeft;
		let keyboard: Element | undefined;
		let pressed: number | undefined;
		let pending = false;
		let frame: number | undefined;
		const reveal = () => {
			// Code and instruction tabs activate on pointer focus. Wait for release so
			// the click lands on the same tab, even at the edge of the fade.
			pending = pressed !== undefined;
			if (pending) return;
			const target = keyboard?.matches(":focus-visible") ? keyboard : list.querySelector('[role=tab][aria-selected="true"]');
			// Measure the whole item: in Browser the trigger and Close are siblings.
			const item = target?.closest("[role=tablist] > *");
			if (!item) return;
			const box = view.getBoundingClientRect();
			const { left, right } = item.getBoundingClientRect();
			const inset = faded ? Math.min(40, box.width * 0.12) : 3;
			if (left < box.left + inset) view.scrollLeft -= Math.ceil(box.left + inset - left);
			else if (right > box.right - inset) view.scrollLeft += Math.ceil(right - box.right + inset);
			lastScroll = view.scrollLeft;
		};
		// A shortcut can select another tab without moving keyboard focus.
		const selected = () => {
			keyboard = undefined;
			reveal();
		};
		const release = (event: PointerEvent | FocusEvent) => {
			if (pressed === undefined || ("pointerId" in event && event.pointerId !== pressed)) return;
			pressed = undefined;
			if (pending) frame = requestAnimationFrame(reveal);
		};
		const events = new AbortController();
		const { signal } = events;
		list.addEventListener("pointerdown", (event) => { pressed = event.pointerId; }, { signal });
		document.addEventListener("pointerup", release, { capture: true, signal });
		document.addEventListener("pointercancel", release, { capture: true, signal });
		window.addEventListener("blur", release, { signal });
		list.addEventListener("focusin", ({ target }) => {
			if (pressed !== undefined || !(target instanceof Element) || !target.matches(":focus-visible")) return;
			keyboard = target;
			reveal();
		}, { signal });
		const schedule = () => {
			if (frame !== undefined) return;
			frame = requestAnimationFrame(() => {
				frame = undefined;
				reveal();
			});
		};
		revealSelection.current = selected;
		const resize = new ResizeObserver((entries) => {
			if (entries.some((entry) => entry.target === view)) {
				keyboard = undefined;
				schedule();
			} else if (view.scrollLeft === lastScroll) {
				// If a badge grows, keep the current target in sight unless the user scrolled away.
				schedule();
			}
		});
		resize.observe(view);
		if (list !== view) resize.observe(list);
		return () => {
			revealSelection.current = null;
			resize.disconnect();
			events.abort();
			if (frame !== undefined) cancelAnimationFrame(frame);
		};
	}, [root, faded]);
	useLayoutEffect(() => revealSelection.current?.(), [root, faded, value]);
	return setRoot;
}
