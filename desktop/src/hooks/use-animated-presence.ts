import { type TransitionEvent, useCallback, useEffect, useRef, useState } from "react";

const prefersReducedMotion = () =>
	typeof window !== "undefined" &&
	typeof window.matchMedia === "function" &&
	window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Keeps an animated panel mounted until its CSS close transition finishes, and starts
 * already-open panels settled on mount (so initial loads and Storybook snapshots never flash
 * an entrance animation). Reversing mid-transition smoothly picks up from the live frame.
 */
export function useAnimatedPresence(open: boolean, durationMs = 220, propertyName = "width", immediate = false) {
	const [mounted, setMounted] = useState(open);
	const [shown, setShown] = useState(open);
	const prevOpen = useRef(open);

	useEffect(() => {
		if (prevOpen.current === open) return;
		prevOpen.current = open;

		if (open) {
			setMounted(true);
			if (immediate || prefersReducedMotion()) {
				setShown(true);
				return;
			}
			// Wait two frames so the browser paints the initial closed state (`width: 0`, `opacity: 0`)
			// before flipping `data-state="open"` and starting the CSS transition.
			let raf2 = 0;
			const raf1 = requestAnimationFrame(() => {
				raf2 = requestAnimationFrame(() => setShown(true));
			});
			return () => {
				cancelAnimationFrame(raf1);
				cancelAnimationFrame(raf2);
			};
		}

		setShown(false);
		if (immediate || prefersReducedMotion()) {
			setMounted(false);
			return;
		}
		const timer = window.setTimeout(() => setMounted(false), durationMs + 60);
		return () => window.clearTimeout(timer);
	}, [open, durationMs, immediate]);

	const onTransitionEnd = useCallback((e: TransitionEvent) => {
		if (e.target !== e.currentTarget) return;
		if (e.propertyName !== propertyName) return;
		if (!prevOpen.current) setMounted(false);
	}, [propertyName]);

	return { mounted, shown, onTransitionEnd };
}
