import { cn } from "cn";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
	collapseDockManually,
	DOCK_MORPH_DENSE_HEIGHT_PX,
	type DockMorphState,
	expandDockAuto,
	expandDockManually,
	INITIAL_DOCK_MORPH,
	reopenDockOnWheelDown,
	stepDockMorphScroll,
} from "@/lib/dock-scroll-morph";

const CHROME_HEIGHT_PX = 20;
// Visual top protrusion above the 38px front bar after `transform-origin: bottom center` scaling:
// peek-1 (`-6px`, `scale(0.96)` -> `36.48px` tall) rises `~4.5px`; peek-2 (`-11px`, `scale(0.92)` -> `34.96px` tall) rises `~8px`.
const PEEK_1_HEIGHT_PX = 5;
const PEEK_2_HEIGHT_PX = 8;
/** Maximum back cards peeking behind the front bar when collapsed (3 visible layers total, matching Sonner). */
const MAX_PEEK_CARDS = 2;

export interface ComposerDockShellProps {
	/** Transcript scroll viewport driving automatic collapse on scroll-up / expand on scroll-down. */
	scroller?: RefObject<HTMLDivElement | null>;
	/** Resets manual fold/expand lock when the docked item identity changes (e.g. next question or approval). */
	resetKey?: string;
	/** Comma-joined pending item IDs; arriving new IDs smoothly re-open an auto-collapsed dock so new approvals stay visible. */
	itemKey?: string;
	/** Quiet status/title shown on the top-left chrome bar outside the dock card. */
	label?: ReactNode;
	/** Dense 1-line summary shown inside the 38px collapsed strip (clicking it expands in place). */
	summary: ReactNode;
	/** Accessible labels for the external collapse/expand toggle button. */
	toggleLabel?: { collapse: string; expand: string };
	/** Total number of docked items in this stack (`1` -> 0 peeks, `2` -> 1 peek, `3+` -> 2 peeks max). */
	stackCount?: number;
	/** Notifies the hosted dock whenever collapsed state changes (e.g. to pause keyboard shortcuts while dense). */
	onDenseChange?: (dense: boolean) => void;
	/** External folded flag from store (e.g. `tab.dockFolded`); keeps external toggles in sync. */
	externalFolded?: boolean;
	/** Notifies the store when the owner explicitly toggles the external fold button. */
	onManualToggle?: (collapsed: boolean) => void;
	/** Full interactive dockable card/div. */
	children: ReactNode;
}

/**
 * Generic 100% GPU compositor dock shell for any card/div floating above `Composer`.
 *
 * - Owns the external top-right collapse/expand toggle (`v` / `^`) and top-left caption so docked
 *   cards do not need per-card fold buttons or bespoke folded strips.
 * - Adapts Sonner-style stacked peek cards automatically to `stackCount` (`0`, `1`, or `2` max) and
 *   aligns the chrome caption/toggle horizontally with the topmost peeking card edge in GPU `translate3d`.
 * - Auto-collapses on transcript scroll-up and auto-expands on scroll-down unless manually toggled;
 *   manual collapse or expand locks out scroll overrides symmetrically until `resetKey` changes.
 */
export function ComposerDockShell({
	scroller,
	resetKey,
	itemKey,
	label,
	summary,
	toggleLabel = { collapse: "Collapse", expand: "Expand" },
	stackCount = 1,
	onDenseChange,
	externalFolded = false,
	onManualToggle,
	children,
}: ComposerDockShellProps) {
	const morphStateRef = useRef<DockMorphState>(INITIAL_DOCK_MORPH);
	const [dense, setDense] = useState(externalFolded);
	const [ready, setReady] = useState(false);
	const shellRef = useRef<HTMLDivElement>(null);
	const bodyRef = useRef<HTMLDivElement>(null);
	const openBodyHeightRef = useRef<number>(0);
	const shellWidthRef = useRef<number>(0);
	const denseRef = useRef(dense);
	denseRef.current = dense;
	const prevScrollTopRef = useRef<number>(0);
	const prevMaxScrollRef = useRef<number>(0);
	const prevClientHeightRef = useRef<number>(0);
	const prevClientWidthRef = useRef<number>(0);
	const resizeIgnoreUntilRef = useRef<number>(0);
	const onDenseChangeRef = useRef(onDenseChange);
	onDenseChangeRef.current = onDenseChange;

	const peekCount = Math.min(MAX_PEEK_CARDS, Math.max(0, Math.floor(stackCount) - 1));
	const peekH = peekCount >= 2 ? PEEK_2_HEIGHT_PX : peekCount === 1 ? PEEK_1_HEIGHT_PX : 0;
	// Each Sonner peek scales down by 4% (`0.96`, `0.92`), moving each side inward by 2% of shell width.
	const peekInsetFactor = peekCount * 0.02;
	const peekHRef = useRef(peekH);
	peekHRef.current = peekH;
	const peekInsetFactorRef = useRef(peekInsetFactor);
	peekInsetFactorRef.current = peekInsetFactor;

	const updateDense = (next: boolean) => {
		denseRef.current = next;
		setDense(next);
		onDenseChangeRef.current?.(next);
	};

	// Sync external folded toggles (e.g. store clearing `tab.dockFolded` on `store.ask()`).
	const prevExternalRef = useRef(externalFolded);
	useEffect(() => {
		if (externalFolded === prevExternalRef.current) return;
		prevExternalRef.current = externalFolded;
		const next = externalFolded ? collapseDockManually() : expandDockAuto();
		morphStateRef.current = next;
		updateDense(next.dense);
	}, [externalFolded]);

	// Re-open cleanly when a new pending item arrives while collapsed (e.g. a fresh permission during computer-use).
	const seenItemsRef = useRef<Set<string>>(new Set(itemKey ? itemKey.split(",").filter(Boolean) : []));
	useEffect(() => {
		const ids = itemKey ? itemKey.split(",").filter(Boolean) : [];
		const hasNew = ids.some((id) => !seenItemsRef.current.has(id));
		seenItemsRef.current = new Set(ids);
		if (hasNew && !externalFolded && denseRef.current) {
			const next = expandDockAuto();
			morphStateRef.current = next;
			updateDense(false);
		}
	}, [itemKey, externalFolded]);

	// Publish `--dock-open-h` synchronously in `useLayoutEffect` (before `ChatScrollProvider`'s parent
	// layout effect settles initial scroll) so `scrollHeight` already includes the dock clearance on
	// frame 0. Writes `--dock-visible-h` directly on the scroll-button leaf (never on the ancestor
	// scroller) so toggling dense mode never triggers inherited style recalc across the transcript.
	useLayoutEffect(() => {
		const area = scroller?.current?.closest<HTMLElement>('[data-slot="message-scroller"]') ?? null;
		const scrollBtnOffset = () => area?.querySelector<HTMLElement>('[data-slot="chat-scroll-button-offset"]') ?? null;
		const shell = shellRef.current;
		const node = bodyRef.current;
		if (!node) return;
		const syncSize = () => {
			const rect = node.getBoundingClientRect();
			const h = Math.ceil(rect.height);
			const w = rect.width;
			if (h <= 0) return;
			openBodyHeightRef.current = h;
			shellWidthRef.current = w;
			shell?.style.setProperty("--dock-body-h", `${h}px`);
			shell?.style.setProperty("--dock-peek-inset", `${Math.round(w * peekInsetFactorRef.current)}px`);
			if (area) {
				area.style.setProperty("--dock-open-h", `${h + CHROME_HEIGHT_PX}px`);
				const visibleH = (denseRef.current ? DOCK_MORPH_DENSE_HEIGHT_PX + peekHRef.current : h) + CHROME_HEIGHT_PX;
				scrollBtnOffset()?.style.setProperty("--dock-visible-h", `${visibleH}px`);
			}
		};
		syncSize();
		if (typeof ResizeObserver === "undefined") {
			return () => {
				area?.style.removeProperty("--dock-open-h");
				scrollBtnOffset()?.style.removeProperty("--dock-visible-h");
			};
		}
		const ro = new ResizeObserver(syncSize);
		ro.observe(node);
		return () => {
			ro.disconnect();
			area?.style.removeProperty("--dock-open-h");
			scrollBtnOffset()?.style.removeProperty("--dock-visible-h");
		};
	}, [scroller, resetKey]);

	// Keep `--dock-visible-h` (on the scroll-button leaf only) and `--dock-peek-inset` synced when
	// dense state or stack peek depth changes, without touching the ancestor message-scroller.
	useEffect(() => {
		const shell = shellRef.current;
		if (shell && shellWidthRef.current > 0) {
			shell.style.setProperty("--dock-peek-inset", `${Math.round(shellWidthRef.current * peekInsetFactor)}px`);
		}
		const area = scroller?.current?.closest<HTMLElement>('[data-slot="message-scroller"]');
		const btnOffset = area?.querySelector<HTMLElement>('[data-slot="chat-scroll-button-offset"]');
		if (!btnOffset) return;
		const visibleH = (dense ? DOCK_MORPH_DENSE_HEIGHT_PX + peekH : openBodyHeightRef.current) + CHROME_HEIGHT_PX;
		if (visibleH > CHROME_HEIGHT_PX) {
			btnOffset.style.setProperty("--dock-visible-h", `${visibleH}px`);
		}
	}, [scroller, dense, peekH, peekInsetFactor]);

	// Observe transcript scroll direction with zero React re-renders per scroll tick.
	// Wait for `ChatScrollViewport`'s initial `data-pending-scroll` positioning to settle before
	// computing initial dense state and arming transitions, so page load / tab switches never flash
	// collapsed -> expanded while the transcript jumps to the bottom.
	useEffect(() => {
		const el = scroller?.current;
		if (!el) {
			const initial = externalFolded ? collapseDockManually() : INITIAL_DOCK_MORPH;
			morphStateRef.current = initial;
			updateDense(initial.dense);
			setReady(true);
			return;
		}
		setReady(false);
		let armed = false;
		let raf1 = 0;
		let raf2 = 0;
		let pendingObserver: MutationObserver | null = null;

		const commit = (next: DockMorphState) => {
			const prevDense = morphStateRef.current.dense;
			morphStateRef.current = next;
			if (next.dense !== prevDense) updateDense(next.dense);
		};

		const arm = () => {
			if (armed) return;
			armed = true;
			pendingObserver?.disconnect();
			pendingObserver = null;
			const maxScroll0 = Math.max(0, el.scrollHeight - el.clientHeight);
			prevScrollTopRef.current = el.scrollTop;
			prevMaxScrollRef.current = maxScroll0;
			prevClientHeightRef.current = el.clientHeight;
			prevClientWidthRef.current = el.clientWidth;
			// Always start expanded unless explicitly folded (`externalFolded`), so a waiting
			// approval or question never opens hidden after a tab switch or window-layout remount
			// (such as entering computer-use compact float). Scrolling up still auto-collapses it.
			const initial = externalFolded ? collapseDockManually() : INITIAL_DOCK_MORPH;
			morphStateRef.current = initial;
			updateDense(initial.dense);
			// Enable transitions after the settled initial state has painted so mount never animates.
			raf1 = window.requestAnimationFrame(() => {
				raf1 = 0;
				raf2 = window.requestAnimationFrame(() => {
					raf2 = 0;
					setReady(true);
				});
			});
		};

		if (el.hasAttribute("data-pending-scroll") && typeof MutationObserver !== "undefined") {
			// Hold initial open/folded state without flashing while `ChatScrollProvider` positions `el`.
			const hold = externalFolded ? collapseDockManually() : INITIAL_DOCK_MORPH;
			morphStateRef.current = hold;
			updateDense(hold.dense);
			pendingObserver = new MutationObserver(() => {
				if (!el.hasAttribute("data-pending-scroll")) arm();
			});
			pendingObserver.observe(el, { attributes: true, attributeFilter: ["data-pending-scroll"] });
		} else {
			arm();
		}

		// Window resizes (such as entering computer-use compact float) change viewport dimensions and
		// line wrapping, shifting scrollTop/maxScroll over subsequent frames without user intent.
		// Re-baseline and ignore scroll events during the resize settle window instead of collapsing.
		const markResized = () => {
			resizeIgnoreUntilRef.current = performance.now() + 250;
			prevScrollTopRef.current = el.scrollTop;
			prevMaxScrollRef.current = Math.max(0, el.scrollHeight - el.clientHeight);
			prevClientHeightRef.current = el.clientHeight;
			prevClientWidthRef.current = el.clientWidth;
		};
		let viewportObserver: ResizeObserver | null = null;
		if (typeof ResizeObserver !== "undefined") {
			viewportObserver = new ResizeObserver(markResized);
			viewportObserver.observe(el);
		}
		window.addEventListener("resize", markResized, { passive: true });

		const onScroll = () => {
			if (!armed || el.hasAttribute("data-pending-scroll")) {
				prevScrollTopRef.current = el.scrollTop;
				prevMaxScrollRef.current = Math.max(0, el.scrollHeight - el.clientHeight);
				prevClientHeightRef.current = el.clientHeight;
				prevClientWidthRef.current = el.clientWidth;
				return;
			}
			const curTop = el.scrollTop;
			const prevTop = prevScrollTopRef.current;
			const prevMax = prevMaxScrollRef.current;
			const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
			const resized =
				performance.now() < resizeIgnoreUntilRef.current ||
				el.clientHeight !== prevClientHeightRef.current ||
				el.clientWidth !== prevClientWidthRef.current;
			prevScrollTopRef.current = curTop;
			prevMaxScrollRef.current = maxScroll;
			prevClientHeightRef.current = el.clientHeight;
			prevClientWidthRef.current = el.clientWidth;
			if (resized) return;
			// Ignore browser-driven scrollTop clamping when content/dock height shrinks (e.g. approving
			// one item in a multi-item stack) so shrinking never masquerades as an upward user scroll.
			if (maxScroll < prevMax && curTop < prevTop && prevTop - curTop <= prevMax - maxScroll + 2) {
				return;
			}
			const fromBottom = Math.max(0, maxScroll - curTop);
			commit(stepDockMorphScroll(morphStateRef.current, { scrollTop: curTop, maxScroll, fromBottom, prevScrollTop: prevTop }));
		};

		const onWheel = (e: WheelEvent) => {
			if (!armed || e.deltaY <= 4) return;
			const maxScroll = Math.max(0, el.scrollHeight - el.clientHeight);
			const fromBottom = Math.max(0, maxScroll - el.scrollTop);
			commit(reopenDockOnWheelDown(morphStateRef.current, fromBottom, e.deltaY));
		};

		el.addEventListener("scroll", onScroll, { passive: true });
		el.addEventListener("wheel", onWheel, { passive: true });
		return () => {
			pendingObserver?.disconnect();
			viewportObserver?.disconnect();
			window.removeEventListener("resize", markResized);
			if (raf1) window.cancelAnimationFrame(raf1);
			if (raf2) window.cancelAnimationFrame(raf2);
			el.removeEventListener("scroll", onScroll);
			el.removeEventListener("wheel", onWheel);
		};
	}, [scroller, resetKey]);

	// Never leave keyboard focus trapped inside the hidden card body when collapsed to dense.
	useEffect(() => {
		if (!dense) return;
		const active = document.activeElement;
		if (active instanceof HTMLElement && bodyRef.current?.contains(active)) {
			active.blur();
		}
	}, [dense]);

	const handleToggle = () => {
		const next = dense ? expandDockManually() : collapseDockManually();
		morphStateRef.current = next;
		prevExternalRef.current = next.dense;
		updateDense(next.dense);
		onManualToggle?.(next.dense);
	};

	// Clicking the dense bar or stacked peeks opens the dock and clears any manual lock so
	// scroll-driven collapse/expand resumes (unlike the chevron button, which locks manual mode).
	const handleExpandDense = () => {
		if (!dense) return;
		const next = expandDockAuto();
		morphStateRef.current = next;
		prevExternalRef.current = false;
		updateDense(false);
		onManualToggle?.(false);
	};

	const tipText = dense ? toggleLabel.expand : toggleLabel.collapse;
	const shellStyle = { "--dock-peek-h": `${peekH}px` } as CSSProperties;

	return (
		<div
			ref={shellRef}
			data-slot="composer-dock-morph"
			data-morph-ready={ready ? "" : undefined}
			data-morph-dense={dense ? "" : undefined}
			data-peek-count={peekCount}
			style={shellStyle}
			className="pointer-events-none relative flex flex-col"
		>
			{/* GPU-translated soft scrim behind the chrome & top peek edges (z-0, never over the cards). */}
			<div aria-hidden="true" data-slot="composer-dock-scrim" className="pointer-events-none absolute inset-x-0 top-0 z-0" />

			{/* External chrome row above the card: quiet caption on the left, circular toggle on the right. */}
			<div
				data-slot="composer-dock-chrome"
				className="pointer-events-none relative z-20 flex h-5 items-center justify-between gap-2 px-3 pb-0.5"
			>
				<div data-slot="composer-dock-label-wrap" className="relative z-10 min-w-0">
					{label ? (
						<span
							data-slot="composer-dock-label"
							className="block truncate text-[10px] leading-none font-normal tabular-nums text-muted-foreground/75"
						>
							{label}
						</span>
					) : null}
				</div>
				<div data-slot="composer-dock-toggle-wrap" className="relative z-10 shrink-0">
					<button
						type="button"
						data-slot="composer-dock-toggle"
						aria-expanded={!dense}
						aria-label={tipText}
						onClick={handleToggle}
						className="pointer-events-auto relative inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border/70 bg-card/85 text-muted-foreground shadow-xs transition-colors after:absolute after:-inset-1.5 after:content-[''] hover:bg-card/95 hover:text-foreground focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 supports-[backdrop-filter:blur(1px)]:backdrop-blur-md supports-[backdrop-filter:blur(1px)]:backdrop-saturate-140 dark:bg-card/78"
					>
						<ChevronDownIcon data-slot="composer-dock-toggle-icon" className="size-2.5" />
					</button>
				</div>
			</div>

			{/* Dockable stage: Sonner-style peeking stack cards (0..2) + full card body + 38px dense summary bar. */}
			<div data-slot="composer-dock-stage" className="pointer-events-none relative z-10">
				{peekCount >= 2 ? (
					<div
						aria-hidden="true"
						data-slot="composer-dock-peek"
						data-peek-index="2"
						onClick={dense ? handleExpandDense : undefined}
						className={cn(
							"absolute inset-x-0 bottom-0 h-[38px] rounded-lg border border-foreground/10 bg-card/90 dark:bg-card/85",
							dense ? "pointer-events-auto cursor-pointer" : "pointer-events-none",
						)}
					/>
				) : null}
				{peekCount >= 1 ? (
					<div
						aria-hidden="true"
						data-slot="composer-dock-peek"
						data-peek-index="1"
						onClick={dense ? handleExpandDense : undefined}
						className={cn(
							"absolute inset-x-0 bottom-0 h-[38px] rounded-lg border border-foreground/10 bg-card/90 dark:bg-card/85",
							dense ? "pointer-events-auto cursor-pointer" : "pointer-events-none",
						)}
					/>
				) : null}
				<div
					ref={bodyRef}
					data-slot="composer-dock-body"
					inert={dense || undefined}
					className="pointer-events-auto relative z-10 flex max-h-[calc(100cqh-1.5rem)] flex-col overflow-y-auto rounded-lg p-px"
				>
					{children}
				</div>
				<button
					type="button"
					data-slot="composer-dock-dense"
					aria-expanded={false}
					aria-label={toggleLabel.expand}
					aria-hidden={!dense || undefined}
					tabIndex={dense ? 0 : -1}
					onClick={dense ? handleExpandDense : undefined}
					className={cn(
						"absolute inset-x-0 bottom-0 z-20 flex h-[38px] w-full cursor-pointer items-center gap-2 rounded-lg border border-foreground/10 bg-card px-3 text-left text-xs text-foreground shadow-sm transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 supports-[backdrop-filter:blur(1px)]:bg-card/82 supports-[backdrop-filter:blur(1px)]:backdrop-blur-md supports-[backdrop-filter:blur(1px)]:backdrop-saturate-140 supports-[backdrop-filter:blur(1px)]:hover:bg-card/92 supports-[backdrop-filter:blur(1px)]:dark:bg-card/76 supports-[backdrop-filter:blur(1px)]:dark:hover:bg-card/88",
						dense ? "pointer-events-auto" : "pointer-events-none",
					)}
				>
					{summary}
					<ChevronUpIcon aria-hidden="true" className="ms-auto size-3.5 shrink-0 text-muted-foreground" />
				</button>
			</div>
		</div>
	);
}
