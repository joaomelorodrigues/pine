import { ScrollArea as ScrollAreaPrimitive } from "@base-ui/react/scroll-area";
import { ArrowDownIcon } from "lucide-react";
import * as React from "react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { ScrollBar } from "@/components/ui/scroll-area";
import {
	ANCHOR_TOP_INSET,
	clampSpacerForFreeScroll,
	computeAnchorScrollTop,
	computeBottomGap,
	computeScrollEdges,
	computeSpacerHeight,
	computeTargetForMessage,
	easeOutCubic,
	GLIDE_DURATION_MS,
	SCROLL_EDGE_THRESHOLD,
	SCROLL_MEMORY_BOTTOM_THRESHOLD,
	type ScrollAlign,
	type ScrollMode,
	type ScrollState,
} from "@/lib/chat-scroll";
import { usesNativeMessageScrollbar } from "@/lib/message-scroll";
import { cn } from "@/lib/utils";

const NATIVE_SCROLLBAR = usesNativeMessageScrollbar();

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);

interface ScrollEdges {
	start: boolean;
	end: boolean;
}

const NO_EDGES: ScrollEdges = { start: false, end: false };

function prefersReducedMotion(): boolean {
	return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function mergeRefs<T>(...refs: Array<React.Ref<T> | undefined>): React.RefCallback<T> {
	return (node: T | null) => {
		for (const ref of refs) {
			if (!ref) continue;
			if (typeof ref === "function") ref(node);
			else (ref as React.MutableRefObject<T | null>).current = node;
		}
	};
}

export interface ScrollToOptions {
	behavior?: "auto" | "smooth";
}

export interface ScrollToMessageOptions extends ScrollToOptions {
	align?: ScrollAlign;
}

export interface ChatScrollHandle {
	scrollToEnd: (opts?: ScrollToOptions) => boolean;
	scrollToStart: (opts?: ScrollToOptions) => boolean;
	scrollToMessage: (messageId: string, opts?: ScrollToMessageOptions) => boolean;
	/** Leave follow/anchor mode before the browser reveals a search result or a bookmark. */
	yieldToFree: () => void;
	/** Called when the owner sends a message: anchors it to the top (`"top"`) or follows at the end (`"follow"`). */
	onOwnerSend: (messageId: string, mode: ScrollMode) => void;
	/** Re-syncs anchor/follow layout synchronously (e.g. when Checkpoint mounts/unmounts above the last turn). */
	reconcile: () => void;
}

interface InternalContext extends ChatScrollHandle {
	setRoot: (el: HTMLDivElement | null) => void;
	setViewport: (el: HTMLDivElement | null) => void;
	setContent: (el: HTMLDivElement | null) => void;
	setSpacer: (el: HTMLDivElement | null) => void;
	registerItem: (id: string, el: HTMLDivElement | null, prev: HTMLDivElement | null) => void;
	onScroll: () => void;
	onWheel: (e: React.WheelEvent<HTMLDivElement>) => void;
	onTouchStart: () => void;
	onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
	onScrollbarPointerDown: () => void;
	subscribeEdges: (listener: () => void) => () => void;
	getEdges: () => ScrollEdges;
	subscribePending: (listener: () => void) => () => void;
	getPending: () => boolean;
}

const ChatScrollContext = createContext<InternalContext | null>(null);

export function useChatScroll(): ChatScrollHandle {
	const ctx = useContext(ChatScrollContext);
	if (!ctx) throw new Error("useChatScroll must be used within ChatScrollProvider.");
	return useMemo(
		() => ({
			scrollToEnd: ctx.scrollToEnd,
			scrollToStart: ctx.scrollToStart,
			scrollToMessage: ctx.scrollToMessage,
			yieldToFree: ctx.yieldToFree,
			onOwnerSend: ctx.onOwnerSend,
			reconcile: ctx.reconcile,
		}),
		[ctx.scrollToEnd, ctx.scrollToStart, ctx.scrollToMessage, ctx.yieldToFree, ctx.onOwnerSend, ctx.reconcile],
	);
}

/**
 * O(1), zero-reflow scroll controller for chat transcripts and thinking streams.
 *
 * Unlike `@shadcn/react/message-scroller` (which runs O(N) `getBoundingClientRect()` +
 * `getComputedStyle()` loops on every scroll/resize tick and jumps to the bottom whenever a
 * top-anchored reply fills the viewport), this controller:
 * - uses O(1) `offsetTop` / `offsetHeight` / `scrollHeight` math,
 * - runs cancellable rAF cubic ease-out glides instead of CSS `scroll-behavior: smooth` (so
 *   streaming tokens never restart or fight smooth scroll animations),
 * - keeps `"top"` anchored turns rock-solid when the reply exceeds the viewport or when
 *   `Checkpoint` mounts/unmounts above the turn,
 * - releases the anchor spacer lazily on user scroll so leaving an anchored turn never snaps.
 */
export function ChatScrollProvider({
	autoScroll = true,
	defaultScrollPosition = "end",
	initialScrollTop = 0,
	topInset = ANCHOR_TOP_INSET,
	onScrollPosition,
	children,
}: {
	/** Whether scrolling to the live end follows subsequent streaming tokens. */
	autoScroll?: boolean;
	/** Initial position when `initialScrollTop === 0`. */
	defaultScrollPosition?: "start" | "end";
	/** Restored scroll offset (> 0 opens in `"free"` state at this exact offset with no flash). */
	initialScrollTop?: number;
	/** Visual top inset (px) above a `"top"`-anchored owner message. */
	topInset?: number;
	/** Called with `0` when resting near the real bottom, or rounded `scrollTop` (> 0) when scrolled up. */
	onScrollPosition?: (offset: number) => void;
	children: React.ReactNode;
}) {
	const rootRef = useRef<HTMLDivElement | null>(null);
	const viewportRef = useRef<HTMLDivElement | null>(null);
	const contentRef = useRef<HTMLDivElement | null>(null);
	const spacerRef = useRef<HTMLDivElement | null>(null);
	const itemsRef = useRef<Map<string, HTMLDivElement>>(new Map());

	const autoScrollRef = useRef(autoScroll);
	autoScrollRef.current = autoScroll;
	const topInsetRef = useRef(topInset);
	topInsetRef.current = topInset;
	const onScrollPositionRef = useRef(onScrollPosition);
	onScrollPositionRef.current = onScrollPosition;

	// Live controller state (refs so scroll ticks cause zero React renders).
	const stateRef = useRef<ScrollState>(initialScrollTop > 0 ? "free" : defaultScrollPosition === "end" && autoScroll ? "follow" : "free");
	const anchorIdRef = useRef<string | null>(null);
	const lastAnchorTopRef = useRef(0);
	const spacerHeightRef = useRef(0);
	const spacerGapRef = useRef(0);
	const paddingBottomRef = useRef(0);
	const pendingInitRef = useRef(initialScrollTop > 0 || defaultScrollPosition === "end");
	const initializedRef = useRef(false);
	const programmaticRef = useRef(false);
	const autoscrollingRef = useRef(false);
	const glideFrameRef = useRef<number | null>(null);
	const contentRoRef = useRef<ResizeObserver | null>(null);
	const viewportRoRef = useRef<ResizeObserver | null>(null);
	const edgeFrameRef = useRef<number | null>(null);
	const lastSavedOffsetRef = useRef<number | undefined>(undefined);

	// Tiny external stores for button visibility and initial pending-scroll hide.
	const edgesRef = useRef<ScrollEdges>(NO_EDGES);
	const edgeListenersRef = useRef(new Set<() => void>());
	const pendingListenersRef = useRef(new Set<() => void>());

	const subscribeEdges = useCallback((fn: () => void) => {
		edgeListenersRef.current.add(fn);
		return () => void edgeListenersRef.current.delete(fn);
	}, []);
	const getEdges = useCallback(() => edgesRef.current, []);

	const subscribePending = useCallback((fn: () => void) => {
		pendingListenersRef.current.add(fn);
		return () => void pendingListenersRef.current.delete(fn);
	}, []);
	const getPending = useCallback(() => pendingInitRef.current, []);

	const clearPending = useCallback(() => {
		if (!pendingInitRef.current) return;
		pendingInitRef.current = false;
		for (const fn of pendingListenersRef.current) fn();
	}, []);

	const syncDomAttributes = useCallback((edges: ScrollEdges, autoscrolling: boolean) => {
		const scrollable = [edges.start && "start", edges.end && "end"].filter(Boolean).join(" ");
		for (const el of [rootRef.current, viewportRef.current]) {
			if (!el) continue;
			if (scrollable) {
				if (el.getAttribute("data-scrollable") !== scrollable) el.setAttribute("data-scrollable", scrollable);
			} else if (el.hasAttribute("data-scrollable")) {
				el.removeAttribute("data-scrollable");
			}
			el.toggleAttribute("data-autoscrolling", autoscrolling);
		}
	}, []);

	const setAutoscrolling = useCallback(
		(active: boolean) => {
			if (autoscrollingRef.current === active) return;
			autoscrollingRef.current = active;
			syncDomAttributes(edgesRef.current, active);
		},
		[syncDomAttributes],
	);

	const setSpacer = useCallback((nextPx: number) => {
		const spacer = spacerRef.current;
		const px = Math.max(0, Math.ceil(nextPx));
		if (spacerHeightRef.current === px) return;
		spacerHeightRef.current = px;
		if (!spacer) return;
		spacer.hidden = px === 0;
		spacer.style.height = px > 0 ? `${px}px` : "";
		spacer.style.marginTop = px > 0 && spacerGapRef.current > 0 ? `${-spacerGapRef.current}px` : "";
	}, []);

	const cancelGlide = useCallback(() => {
		if (glideFrameRef.current !== null) {
			window.cancelAnimationFrame(glideFrameRef.current);
			glideFrameRef.current = null;
		}
		setAutoscrolling(false);
	}, [setAutoscrolling]);

	const commitEdges = useCallback(() => {
		const vp = viewportRef.current;
		if (!vp) return;
		const raw = computeScrollEdges({
			scrollHeight: vp.scrollHeight,
			spacerHeight: spacerHeightRef.current,
			clientHeight: vp.clientHeight,
			scrollTop: vp.scrollTop,
			threshold: SCROLL_EDGE_THRESHOLD,
		});
		const next: ScrollEdges = stateRef.current === "follow" ? { start: raw.start, end: false } : raw;
		syncDomAttributes(next, autoscrollingRef.current);
		if (edgesRef.current.start !== next.start || edgesRef.current.end !== next.end) {
			edgesRef.current = next;
			for (const fn of edgeListenersRef.current) fn();
		}
	}, [syncDomAttributes]);

	const scheduleEdges = useCallback(() => {
		if (edgeFrameRef.current !== null) return;
		edgeFrameRef.current = window.requestAnimationFrame(() => {
			edgeFrameRef.current = null;
			commitEdges();
		});
	}, [commitEdges]);

	const setScrollTopDirect = useCallback((vp: HTMLDivElement, top: number) => {
		const clamped = Math.max(0, top);
		if (Math.abs(vp.scrollTop - clamped) <= 0.5) return;
		programmaticRef.current = true;
		vp.scrollTop = clamped;
		// Clear after the synchronous/queued scroll event fires; avoids a fragile fixed-ms timeout.
		queueMicrotask(() => {
			programmaticRef.current = false;
		});
	}, []);

	/**
	 * Smoothly glides `viewport.scrollTop` to a live target function over `GLIDE_DURATION_MS`.
	 * Evaluating `getTarget()` on each animation frame ensures streaming deltas or spacer updates
	 * mid-glide land smoothly on the live destination without ever restarting the animation.
	 */
	const glideTo = useCallback(
		(getTarget: () => number, opts?: { smooth?: boolean; onDone?: () => void }) => {
			const vp = viewportRef.current;
			if (!vp) return;
			cancelGlide();
			const initialTarget = Math.max(0, getTarget());
			if (!opts?.smooth || prefersReducedMotion() || Math.abs(vp.scrollTop - initialTarget) <= 2) {
				setScrollTopDirect(vp, initialTarget);
				opts?.onDone?.();
				commitEdges();
				return;
			}
			const startTop = vp.scrollTop;
			const startTime = performance.now();
			setAutoscrolling(true);
			const step = (now: number) => {
				const curVp = viewportRef.current;
				if (!curVp) {
					glideFrameRef.current = null;
					setAutoscrolling(false);
					return;
				}
				const t = Math.min(1, (now - startTime) / GLIDE_DURATION_MS);
				const liveTarget = Math.max(0, getTarget());
				const nextTop = t >= 1 ? liveTarget : startTop + (liveTarget - startTop) * easeOutCubic(t);
				setScrollTopDirect(curVp, nextTop);
				if (t < 1) {
					glideFrameRef.current = window.requestAnimationFrame(step);
				} else {
					glideFrameRef.current = null;
					setAutoscrolling(false);
					opts?.onDone?.();
					commitEdges();
				}
			};
			glideFrameRef.current = window.requestAnimationFrame(step);
		},
		[cancelGlide, commitEdges, setAutoscrolling, setScrollTopDirect],
	);

	const realContentHeight = useCallback((): number => {
		const content = contentRef.current;
		if (!content) return 0;
		const spacer = spacerRef.current;
		let last = spacer ? (spacer.previousElementSibling as HTMLElement | null) : (content.lastElementChild as HTMLElement | null);
		while (last && last.hidden) last = last.previousElementSibling as HTMLElement | null;
		if (!last) return 0;
		// Measuring from the last real item bypasses `min-h-full` stretching on short conversations,
		// so `"top"` mode computes the exact spacer height even for the very first turn in a tab.
		return Math.max(0, last.offsetTop + last.offsetHeight + paddingBottomRef.current);
	}, []);

	const reportScrollMemory = useCallback((vp: HTMLDivElement) => {
		const cb = onScrollPositionRef.current;
		if (!cb || pendingInitRef.current) return;
		const realHeight = Math.max(0, vp.scrollHeight - spacerHeightRef.current);
		if (realHeight <= vp.clientHeight) {
			if (lastSavedOffsetRef.current !== 0) {
				lastSavedOffsetRef.current = 0;
				cb(0);
			}
			return;
		}
		const dist = realHeight - vp.clientHeight - vp.scrollTop;
		const saved = dist <= SCROLL_MEMORY_BOTTOM_THRESHOLD ? 0 : Math.max(1, Math.round(vp.scrollTop));
		if (saved !== lastSavedOffsetRef.current) {
			lastSavedOffsetRef.current = saved;
			cb(saved);
		}
	}, []);

	/** Synchronizes layout (spacer + scrollTop) for the current scroll state in O(1). */
	const reconcile = useCallback(() => {
		const vp = viewportRef.current;
		const content = contentRef.current;
		if (!vp || !content || !initializedRef.current) return;

		if (stateRef.current === "follow" && autoScrollRef.current) {
			if (spacerHeightRef.current > 0) setSpacer(0);
			if (glideFrameRef.current === null) {
				const max = Math.max(0, vp.scrollHeight - vp.clientHeight);
				if (Math.abs(vp.scrollTop - max) > 0.5) {
					setScrollTopDirect(vp, max);
				}
			}
			commitEdges();
			return;
		}

		if (stateRef.current === "anchored") {
			const id = anchorIdRef.current;
			const anchorEl = id ? itemsRef.current.get(id) : undefined;
			if (!anchorEl || !anchorEl.isConnected) {
				anchorIdRef.current = null;
				stateRef.current = "free";
				const nextSpacer = clampSpacerForFreeScroll({
					currentSpacer: spacerHeightRef.current,
					scrollTop: vp.scrollTop,
					viewportHeight: vp.clientHeight,
					contentHeight: realContentHeight(),
				});
				setSpacer(nextSpacer);
				commitEdges();
				return;
			}
			const anchorTop = anchorEl.offsetTop;
			const contentHeight = realContentHeight();
			const neededSpacer = computeSpacerHeight({
				anchorOffsetTop: anchorTop,
				topInset: topInsetRef.current,
				viewportHeight: vp.clientHeight,
				contentHeight,
			});
			setSpacer(neededSpacer);
			// Compensate immediately if something above the anchored message changed height (e.g. Checkpoint mount/unmount).
			if (anchorTop !== lastAnchorTopRef.current) {
				const delta = anchorTop - lastAnchorTopRef.current;
				lastAnchorTopRef.current = anchorTop;
				if (glideFrameRef.current === null) {
					setScrollTopDirect(vp, vp.scrollTop + delta);
				}
			}
			commitEdges();
			return;
		}

		// "free" state: gently shrink any leftover spacer as content fills it or user scrolls above it.
		if (spacerHeightRef.current > 0) {
			const nextSpacer = clampSpacerForFreeScroll({
				currentSpacer: spacerHeightRef.current,
				scrollTop: vp.scrollTop,
				viewportHeight: vp.clientHeight,
				contentHeight: realContentHeight(),
			});
			setSpacer(nextSpacer);
		}
		scheduleEdges();
	}, [commitEdges, realContentHeight, scheduleEdges, setScrollTopDirect, setSpacer]);

	const yieldToFree = useCallback(() => {
		cancelGlide();
		if (stateRef.current !== "free") {
			stateRef.current = "free";
			anchorIdRef.current = null;
			commitEdges();
		}
	}, [cancelGlide, commitEdges]);

	const onScroll = useCallback(() => {
		const vp = viewportRef.current;
		if (!vp) return;
		if (!programmaticRef.current && glideFrameRef.current === null) {
			// If user scrolled to the real bottom while free-scrolling, resume follow mode seamlessly.
			const gap = computeBottomGap({
				scrollHeight: vp.scrollHeight,
				spacerHeight: spacerHeightRef.current,
				clientHeight: vp.clientHeight,
				scrollTop: vp.scrollTop,
			});
			if (stateRef.current === "free") {
				if (spacerHeightRef.current > 0) {
					const nextSpacer = clampSpacerForFreeScroll({
						currentSpacer: spacerHeightRef.current,
						scrollTop: vp.scrollTop,
						viewportHeight: vp.clientHeight,
						contentHeight: realContentHeight(),
					});
					setSpacer(nextSpacer);
				}
				if (autoScrollRef.current && gap <= SCROLL_EDGE_THRESHOLD && spacerHeightRef.current === 0) {
					stateRef.current = "follow";
				}
			}
			reportScrollMemory(vp);
		}
		scheduleEdges();
	}, [realContentHeight, reportScrollMemory, scheduleEdges, setSpacer]);

	const onWheel = useCallback(
		(e: React.WheelEvent<HTMLDivElement>) => {
			if (stateRef.current === "anchored") {
				// Yield on scrolling up, or scrolling down once the reply has filled the viewport.
				if (e.deltaY < 0 || (e.deltaY > 0 && spacerHeightRef.current === 0)) yieldToFree();
				return;
			}
			if (stateRef.current === "follow" && e.deltaY < 0) {
				yieldToFree();
			} else if (glideFrameRef.current !== null && e.deltaY !== 0) {
				yieldToFree();
			}
		},
		[yieldToFree],
	);

	const onTouchStart = useCallback(() => {
		if (stateRef.current === "anchored" || glideFrameRef.current !== null) {
			yieldToFree();
		} else if (stateRef.current === "follow") {
			// Touch gestures can scroll upward; yield cleanly and onScroll re-engages follow if at bottom.
			yieldToFree();
		}
	}, [yieldToFree]);

	const onKeyDown = useCallback(
		(e: React.KeyboardEvent<HTMLDivElement>) => {
			if (!SCROLL_KEYS.has(e.key)) return;
			if (stateRef.current === "anchored" || glideFrameRef.current !== null) {
				yieldToFree();
			} else if (stateRef.current === "follow" && UP_KEYS.has(e.key)) {
				yieldToFree();
			}
		},
		[yieldToFree],
	);

	const onScrollbarPointerDown = useCallback(() => {
		yieldToFree();
	}, [yieldToFree]);

	const scrollToEnd = useCallback(
		(opts?: ScrollToOptions) => {
			const vp = viewportRef.current;
			if (!vp) return false;
			clearPending();
			initializedRef.current = true;
			anchorIdRef.current = null;
			setSpacer(0);
			stateRef.current = autoScrollRef.current ? "follow" : "free";
			const smooth = opts?.behavior === "smooth";
			glideTo(() => Math.max(0, (viewportRef.current?.scrollHeight ?? 0) - (viewportRef.current?.clientHeight ?? 0)), {
				smooth,
				onDone: () => {
					const cur = viewportRef.current;
					if (cur) reportScrollMemory(cur);
				},
			});
			return true;
		},
		[clearPending, glideTo, reportScrollMemory, setSpacer],
	);

	const scrollToStart = useCallback(
		(opts?: ScrollToOptions) => {
			const vp = viewportRef.current;
			if (!vp) return false;
			clearPending();
			initializedRef.current = true;
			anchorIdRef.current = null;
			setSpacer(0);
			stateRef.current = "free";
			glideTo(() => 0, {
				smooth: opts?.behavior === "smooth",
				onDone: () => {
					const cur = viewportRef.current;
					if (cur) reportScrollMemory(cur);
				},
			});
			return true;
		},
		[clearPending, glideTo, reportScrollMemory, setSpacer],
	);

	const scrollToMessage = useCallback(
		(messageId: string, opts?: ScrollToMessageOptions) => {
			const vp = viewportRef.current;
			const el = itemsRef.current.get(messageId);
			if (!vp || !el || !el.isConnected) return false;
			clearPending();
			initializedRef.current = true;
			anchorIdRef.current = null;
			setSpacer(0);
			stateRef.current = "free";
			const align = opts?.align ?? "start";
			const target = () => {
				const curVp = viewportRef.current;
				const curEl = itemsRef.current.get(messageId);
				if (!curVp || !curEl || !curEl.isConnected) return curVp?.scrollTop ?? 0;
				return computeTargetForMessage({
					offsetTop: curEl.offsetTop,
					height: curEl.offsetHeight,
					viewportHeight: curVp.clientHeight,
					scrollTop: curVp.scrollTop,
					align,
					topInset: topInsetRef.current,
				});
			};
			glideTo(target, {
				smooth: opts?.behavior === "smooth",
				onDone: () => {
					const cur = viewportRef.current;
					if (cur) reportScrollMemory(cur);
				},
			});
			return true;
		},
		[clearPending, glideTo, reportScrollMemory, setSpacer],
	);

	const onOwnerSend = useCallback(
		(messageId: string, mode: ScrollMode) => {
			const vp = viewportRef.current;
			if (!vp) return;
			clearPending();
			initializedRef.current = true;

			if (mode === "follow") {
				anchorIdRef.current = null;
				setSpacer(0);
				stateRef.current = "follow";
				const gap = computeBottomGap({
					scrollHeight: vp.scrollHeight,
					spacerHeight: 0,
					clientHeight: vp.clientHeight,
					scrollTop: vp.scrollTop,
				});
				glideTo(() => Math.max(0, (viewportRef.current?.scrollHeight ?? 0) - (viewportRef.current?.clientHeight ?? 0)), {
					smooth: gap > 4,
					onDone: () => {
						const cur = viewportRef.current;
						if (cur) reportScrollMemory(cur);
					},
				});
				return;
			}

			// "top" mode: pin the newly sent owner message near the top with a dynamic spacer below.
			const el = itemsRef.current.get(messageId);
			if (!el || !el.isConnected) return;
			const anchorTop = el.offsetTop;
			const contentHeight = realContentHeight();
			const neededSpacer = computeSpacerHeight({
				anchorOffsetTop: anchorTop,
				topInset: topInsetRef.current,
				viewportHeight: vp.clientHeight,
				contentHeight,
			});
			setSpacer(neededSpacer);
			stateRef.current = "anchored";
			anchorIdRef.current = messageId;
			lastAnchorTopRef.current = anchorTop;
			glideTo(
				() => {
					const curEl = itemsRef.current.get(messageId);
					if (!curEl || !curEl.isConnected) return viewportRef.current?.scrollTop ?? 0;
					lastAnchorTopRef.current = curEl.offsetTop;
					return computeAnchorScrollTop(curEl.offsetTop, topInsetRef.current);
				},
				{ smooth: true },
			);
		},
		[clearPending, glideTo, realContentHeight, reportScrollMemory, setSpacer],
	);

	// Observe content & viewport box resizes (O(1) reconcile, zero getBoundingClientRect loops).
	const attachObservers = useCallback(() => {
		contentRoRef.current?.disconnect();
		contentRoRef.current = null;
		viewportRoRef.current?.disconnect();
		viewportRoRef.current = null;
		if (typeof ResizeObserver === "undefined") return;
		if (contentRef.current) {
			const ro = new ResizeObserver(() => reconcile());
			ro.observe(contentRef.current);
			contentRoRef.current = ro;
		}
		if (viewportRef.current) {
			const ro = new ResizeObserver(() => reconcile());
			ro.observe(viewportRef.current);
			viewportRoRef.current = ro;
		}
	}, [reconcile]);

	const setRoot = useCallback(
		(el: HTMLDivElement | null) => {
			rootRef.current = el;
			if (el) syncDomAttributes(edgesRef.current, autoscrollingRef.current);
		},
		[syncDomAttributes],
	);

	const setViewport = useCallback(
		(el: HTMLDivElement | null) => {
			viewportRef.current = el;
			if (el) {
				syncDomAttributes(edgesRef.current, autoscrollingRef.current);
				attachObservers();
			}
		},
		[attachObservers, syncDomAttributes],
	);

	const setContent = useCallback(
		(el: HTMLDivElement | null) => {
			contentRef.current = el;
			if (el) {
				const style = window.getComputedStyle(el);
				const raw = style.rowGap && style.rowGap !== "normal" ? style.rowGap : style.gap;
				const parsed = Number.parseFloat(raw);
				spacerGapRef.current = Number.isFinite(parsed) ? parsed : 0;
				const pb = Number.parseFloat(style.paddingBottom);
				paddingBottomRef.current = Number.isFinite(pb) ? pb : 0;
				attachObservers();
			}
		},
		[attachObservers],
	);

	const setSpacerEl = useCallback((el: HTMLDivElement | null) => {
		spacerRef.current = el;
		if (el && spacerHeightRef.current > 0) {
			el.hidden = false;
			el.style.height = `${spacerHeightRef.current}px`;
			el.style.marginTop = spacerGapRef.current > 0 ? `${-spacerGapRef.current}px` : "";
		}
	}, []);

	const registerItem = useCallback((id: string, el: HTMLDivElement | null, prev: HTMLDivElement | null) => {
		if (el) {
			itemsRef.current.set(id, el);
		} else if (prev && itemsRef.current.get(id) === prev) {
			itemsRef.current.delete(id);
		}
	}, []);

	// Apply initial scroll position synchronously before first paint (zero flash).
	useLayoutEffect(() => {
		const vp = viewportRef.current;
		if (!vp || initializedRef.current) return;
		initializedRef.current = true;
		if (initialScrollTop > 0) {
			stateRef.current = "free";
			setScrollTopDirect(vp, initialScrollTop);
		} else if (defaultScrollPosition === "end") {
			stateRef.current = autoScrollRef.current ? "follow" : "free";
			setScrollTopDirect(vp, Math.max(0, vp.scrollHeight - vp.clientHeight));
		} else {
			stateRef.current = "free";
		}
		clearPending();
		commitEdges();
	}, [clearPending, commitEdges, defaultScrollPosition, initialScrollTop, setScrollTopDirect]);

	useEffect(() => {
		return () => {
			cancelGlide();
			if (edgeFrameRef.current !== null) {
				window.cancelAnimationFrame(edgeFrameRef.current);
				edgeFrameRef.current = null;
			}
			contentRoRef.current?.disconnect();
			viewportRoRef.current?.disconnect();
		};
	}, [cancelGlide]);

	const value = useMemo<InternalContext>(
		() => ({
			scrollToEnd,
			scrollToStart,
			scrollToMessage,
			yieldToFree,
			onOwnerSend,
			reconcile,
			setRoot,
			setViewport,
			setContent,
			setSpacer: setSpacerEl,
			registerItem,
			onScroll,
			onWheel,
			onTouchStart,
			onKeyDown,
			onScrollbarPointerDown,
			subscribeEdges,
			getEdges,
			subscribePending,
			getPending,
		}),
		[
			scrollToEnd,
			scrollToStart,
			scrollToMessage,
			yieldToFree,
			onOwnerSend,
			reconcile,
			setRoot,
			setViewport,
			setContent,
			setSpacerEl,
			registerItem,
			onScroll,
			onWheel,
			onTouchStart,
			onKeyDown,
			onScrollbarPointerDown,
			subscribeEdges,
			getEdges,
			subscribePending,
			getPending,
		],
	);

	return <ChatScrollContext.Provider value={value}>{children}</ChatScrollContext.Provider>;
}

function useInternal(): InternalContext {
	const ctx = useContext(ChatScrollContext);
	if (!ctx) throw new Error("ChatScroll components must be used inside ChatScrollProvider.");
	return ctx;
}

export function ChatScrollArea({ className, children, ...props }: React.ComponentProps<"div">) {
	const { setRoot, onScrollbarPointerDown, subscribePending, getPending } = useInternal();
	const pending = useSyncExternalStore(subscribePending, getPending, getPending);
	// A translated jump button extends past the frame. Only the viewport should scroll when
	// the browser brings a link or search result into view, never the frame as well.
	const rootNode = (
		<div
			ref={setRoot}
			data-slot="message-scroller"
			data-pending-scroll={pending ? "" : undefined}
			className={cn("group/message-scroller relative flex size-full min-h-0 flex-col overflow-clip", className)}
			{...props}
		/>
	);
	if (NATIVE_SCROLLBAR) {
		return React.cloneElement(rootNode, undefined, children);
	}
	return (
		<ScrollAreaPrimitive.Root render={rootNode}>
			{children}
			<ScrollBar data-message-scrollbar="" onPointerDown={onScrollbarPointerDown} />
		</ScrollAreaPrimitive.Root>
	);
}

export function ChatScrollViewport({
	className,
	style,
	ref,
	onScroll: userOnScroll,
	onWheel: userOnWheel,
	onTouchStart: userOnTouchStart,
	onKeyDown: userOnKeyDown,
	role = "region",
	"aria-label": ariaLabel = "Messages",
	tabIndex = 0,
	children,
	...props
}: React.ComponentProps<"div">) {
	const { setViewport, onScroll, onWheel, onTouchStart, onKeyDown, subscribePending, getPending } = useInternal();
	const pending = useSyncExternalStore(subscribePending, getPending, getPending);
	const mergedRef = useMemo(() => mergeRefs<HTMLDivElement>(setViewport, ref), [setViewport, ref]);

	const handleScroll = useCallback(
		(e: React.UIEvent<HTMLDivElement>) => {
			onScroll();
			userOnScroll?.(e);
		},
		[onScroll, userOnScroll],
	);
	const handleWheel = useCallback(
		(e: React.WheelEvent<HTMLDivElement>) => {
			onWheel(e);
			userOnWheel?.(e);
		},
		[onWheel, userOnWheel],
	);
	const handleTouchStart = useCallback(
		(e: React.TouchEvent<HTMLDivElement>) => {
			onTouchStart();
			userOnTouchStart?.(e);
		},
		[onTouchStart, userOnTouchStart],
	);
	const handleKeyDown = useCallback(
		(e: React.KeyboardEvent<HTMLDivElement>) => {
			onKeyDown(e);
			userOnKeyDown?.(e);
		},
		[onKeyDown, userOnKeyDown],
	);

	const viewportProps = {
		ref: mergedRef,
		role,
		"aria-label": ariaLabel,
		tabIndex,
		"data-slot": "message-scroller-viewport",
		"data-pending-scroll": pending ? "" : undefined,
		onScroll: handleScroll,
		onWheel: handleWheel,
		onTouchStart: handleTouchStart,
		onKeyDown: handleKeyDown,
		className: cn(
			"size-full min-h-0 min-w-0 scroll-fade-b scrollbar-thin scrollbar-gutter-stable overflow-y-auto overscroll-contain contain-content data-autoscrolling:scrollbar-thumb-transparent data-autoscrolling:scrollbar-track-transparent data-pending-scroll:invisible",
			className,
		),
		...props,
	};

	if (NATIVE_SCROLLBAR) {
		return (
			<div {...viewportProps} style={{ overflowX: "hidden", overflowY: "auto", ...style }}>
				{children}
			</div>
		);
	}
	return (
		<ScrollAreaPrimitive.Viewport
			style={{ overflow: undefined, overflowX: "hidden", overflowY: "auto", ...style }}
			render={<div {...viewportProps} />}
		>
			{children}
		</ScrollAreaPrimitive.Viewport>
	);
}

export function ChatScrollContent({
	className,
	role = "log",
	"aria-relevant": ariaRelevant = "additions",
	style,
	ref,
	children,
	...props
}: React.ComponentProps<"div">) {
	const { setContent, setSpacer } = useInternal();
	const mergedRef = useMemo(() => mergeRefs<HTMLDivElement>(setContent, ref), [setContent, ref]);
	const inner = (
		<>
			{children}
			<div ref={setSpacer} aria-hidden="true" data-chat-scroll-spacer="" hidden className="shrink-0" />
		</>
	);
	const contentProps = {
		ref: mergedRef,
		role,
		"aria-relevant": ariaRelevant,
		"data-slot": "message-scroller-content",
		className: cn("relative flex h-max min-h-full min-w-0 flex-col gap-6", className),
		...props,
	};

	if (NATIVE_SCROLLBAR) {
		return (
			<div {...contentProps} style={style}>
				{inner}
			</div>
		);
	}
	return (
		<ScrollAreaPrimitive.Content style={{ minWidth: undefined, ...style }} render={<div {...contentProps} />}>
			{inner}
		</ScrollAreaPrimitive.Content>
	);
}

export function ChatScrollItem({
	messageId,
	className,
	ref,
	...props
}: React.ComponentProps<"div"> & { messageId?: string }) {
	const { registerItem } = useInternal();
	const prevRef = useRef<HTMLDivElement | null>(null);
	const itemRef = useCallback(
		(el: HTMLDivElement | null) => {
			const prev = prevRef.current;
			prevRef.current = el;
			if (messageId) registerItem(messageId, el, prev);
			if (typeof ref === "function") ref(el);
			else if (ref) (ref as React.MutableRefObject<HTMLDivElement | null>).current = el;
		},
		[messageId, registerItem, ref],
	);
	return (
		<div
			ref={itemRef}
			data-slot="message-scroller-item"
			data-message-id={messageId}
			className={cn("min-w-0 shrink-0 [contain:layout_style] [contain-intrinsic-size:auto_10rem] [content-visibility:auto]", className)}
			{...props}
		/>
	);
}

export function ChatScrollButton({
	direction = "end",
	variant = "secondary",
	size = "icon-sm",
	className,
	children,
	onClick,
	...props
}: Omit<React.ComponentProps<typeof Button>, "children"> & {
	direction?: "start" | "end";
	children?: React.ReactNode;
}) {
	const { subscribeEdges, getEdges, scrollToEnd, scrollToStart } = useInternal();
	const active = useSyncExternalStore(
		subscribeEdges,
		() => (direction === "start" ? getEdges().start : getEdges().end),
		() => false,
	);
	const handleClick: NonNullable<React.ComponentProps<typeof Button>["onClick"]> = useCallback(
		(e) => {
			if (!active) return;
			onClick?.(e);
			if (e.defaultPrevented) return;
			e.currentTarget.blur();
			if (direction === "start") scrollToStart({ behavior: "smooth" });
			else scrollToEnd({ behavior: "smooth" });
		},
		[active, direction, onClick, scrollToEnd, scrollToStart],
	);
	return (
		<Button
			variant={variant}
			size={size}
			data-slot="message-scroller-button"
			data-direction={direction}
			data-active={active ? "true" : "false"}
			inert={!active || undefined}
			tabIndex={active ? props.tabIndex : -1}
			onClick={handleClick}
			className={cn(
				"absolute inset-s-1/2 -translate-x-1/2 border-border bg-background text-foreground transition-[translate,scale,opacity] duration-200 hover:bg-muted hover:text-foreground data-[active=false]:pointer-events-none data-[active=false]:scale-95 data-[active=false]:opacity-0 data-[active=false]:duration-400 data-[active=false]:ease-[cubic-bezier(0.7,0,0.84,0)] data-[active=true]:translate-y-0 data-[active=true]:scale-100 data-[active=true]:opacity-100 data-[active=true]:ease-[cubic-bezier(0.23,1,0.32,1)] data-[direction=end]:bottom-4 data-[direction=end]:data-[active=false]:translate-y-full data-[direction=start]:top-4 data-[direction=start]:data-[active=false]:-translate-y-full rtl:translate-x-1/2 data-[direction=start]:[&_svg]:rotate-180",
				className,
			)}
			{...props}
		>
			{children ?? (
				<>
					<ArrowDownIcon />
					<span className="sr-only">{direction === "end" ? "Scroll to end" : "Scroll to start"}</span>
				</>
			)}
		</Button>
	);
}
