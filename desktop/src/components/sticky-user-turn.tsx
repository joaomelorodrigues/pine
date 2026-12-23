import { cn } from "cn";
import { ClockIcon, MessageSquareIcon, PaperclipIcon, QuoteIcon, ReplyIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";
import { opening } from "@/components/quote-chip";
import { SCROLL_LIST_CLASS, ScrollContent } from "@/components/scroll-content";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { mediaSrcSet } from "../api.ts";
import { LinkedText, type Where } from "../markdown.tsx";
import type { OwnerImage, SentQuote, SentReference } from "../model.ts";
import { plural } from "../text.ts";

export type StickyUserStatus = "queued" | "steered" | "read";

export interface StickyUserTurnProps {
	/** Plain text body of the owner's last message (may be empty for attachment-only messages). */
	text: string;
	images?: readonly OwnerImage[];
	files?: readonly string[];
	references?: readonly SentReference[];
	quotes?: readonly SentQuote[];
	status?: StickyUserStatus;
	where?: Where;
	/** Full expanded content for messages with attachments/quotes/status (reuses `OwnerTurn` parts). */
	details?: ReactNode;
	/** Smoothly scrolls back to the full `OwnerTurn` in the transcript. */
	onJump: () => void;
	/** Forces the stuck view visible without scroll observation (Storybook). */
	alwaysVisible?: boolean;
	/** In the brand color, as the owner's bubbles are (`store.chatStyle`). */
	bubbles?: boolean;
	/** Another brand color for it: the agent's. */
	style?: CSSProperties;
	/** Starts expanded in-place (Storybook). */
	defaultExpanded?: boolean;
	className?: string;
}

const EXPANDED_SCROLL_CLASS = cn(
	SCROLL_LIST_CLASS,
	"flex max-h-[min(22rem,55cqh)] min-h-0 flex-col rounded-[inherit] *:data-[slot=scroll-area-scrollbar]:py-1.5",
);
const DOCK_OFFSET_PX = 59; // ceil(`top-4` 16px + resting 1-line BubbleContent outer height 42.375px) so 1-line bubbles dock right at `top-4`
const HOVER_OPEN_MS = 220;
const HOVER_CLOSE_MS = 180;
const HOVER_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const STATUS_LABEL: Record<StickyUserStatus, string> = { queued: "queued", steered: "next up", read: "read" };

function prefersReducedMotion(): boolean {
	return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function readClipInset(el: HTMLElement): { bottom: number; left: number } {
	const raw = window.getComputedStyle(el).clipPath;
	const match = /^inset\(([^)]+)\)/.exec(raw);
	if (!match) return { bottom: 0, left: 0 };
	const beforeRound = match[1].split(/\bround\b/i)[0].trim();
	const parts = beforeRound.split(/\s+/).map((v) => Number.parseFloat(v) || 0);
	if (parts.length === 1) return { bottom: parts[0], left: parts[0] };
	if (parts.length === 2) return { bottom: parts[0], left: parts[1] };
	if (parts.length === 3) return { bottom: parts[2], left: parts[1] };
	return { bottom: parts[2] ?? 0, left: parts[3] ?? 0 };
}

export function summarizeStickyTurn({
	text,
	images,
	files,
	references,
	quotes,
}: Pick<StickyUserTurnProps, "text" | "images" | "files" | "references" | "quotes">) {
	const lines = (text ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
	const firstLine = lines[0] ?? "";
	const imagesCount = images?.length ?? 0;
	const filesCount = files?.length ?? 0;
	const refsCount = references?.length ?? 0;
	const quotesCount = quotes?.length ?? 0;
	const firstReply = quotes?.find((q) => q.reply?.trim())?.reply?.trim() ?? "";
	const hasAttachments = imagesCount + filesCount + refsCount + quotesCount > 0;

	let displayText = firstLine || firstReply;
	let mutedText = false;
	if (!displayText) {
		mutedText = true;
		if (imagesCount === 1 && !filesCount && !refsCount && !quotesCount) displayText = images![0].name || "Image";
		else if (filesCount === 1 && !imagesCount && !refsCount && !quotesCount) displayText = files![0];
		else if (refsCount === 1 && !imagesCount && !filesCount && !quotesCount) displayText = references![0].title?.trim() || references![0].session;
		else if (quotesCount && !imagesCount && !filesCount && !refsCount) displayText = opening(quotes![0].text, 64);
		else {
			displayText = [
				imagesCount && plural(imagesCount, "image"),
				filesCount && plural(filesCount, "file"),
				refsCount && plural(refsCount, "conversation"),
				quotesCount && plural(quotesCount, "quote"),
			]
				.filter(Boolean)
				.join(" · ");
		}
	}

	return {
		lines,
		firstLine,
		displayText,
		mutedText,
		hasAttachments,
		expandable: hasAttachments || lines.length > 1 || firstLine.length > 48,
	};
}

/** Avoids duplicating Turn 1 right under `ConvHead` when `ConvHead` already displays that short prompt. */
export function shouldShowStickyUserTurn({
	text,
	images,
	files,
	references,
	quotes,
	status,
	isFirstPrompt,
	convHeadShowsPrompt,
}: Pick<StickyUserTurnProps, "text" | "images" | "files" | "references" | "quotes" | "status"> & {
	isFirstPrompt: boolean;
	convHeadShowsPrompt: boolean;
}): boolean {
	const summary = summarizeStickyTurn({ text, images, files, references, quotes });
	if (!summary.displayText && !summary.hasAttachments) return false;
	if (isFirstPrompt && convHeadShowsPrompt && !status && !summary.hasAttachments && summary.lines.length <= 1 && summary.firstLine.length <= 72) {
		return false;
	}
	return true;
}

/**
 * Sticky last owner message: mirrors the real `OwnerTurn` muted bubble to the pixel, docks/undocks
 * on top-exit via `IntersectionObserver` + GPU `opacity` cross-fade (zero scroll-tick layout work),
 * and expands smoothly in place on hover/focus/tap using compositor-only `clip-path`, `transform`,
 * and `opacity` animations (1 layout pass at t=0, zero per-frame reflow).
 */
export function StickyUserTurn({
	text,
	images,
	files,
	references,
	quotes,
	status,
	where,
	details,
	onJump,
	alwaysVisible = false,
	bubbles = false,
	style,
	defaultExpanded = false,
	className,
}: StickyUserTurnProps) {
	const rootRef = useRef<HTMLDivElement>(null);
	const controlRef = useRef<HTMLDivElement>(null);
	const bubbleRef = useRef<HTMLDivElement>(null);
	const tappedOpenRef = useRef(defaultExpanded);
	const setTappedOpenRef = useRef<((next: boolean, animate: boolean) => void) | null>(null);
	const collapseNowRef = useRef<(() => void) | null>(null);

	const safeText = text ?? "";
	const summary = summarizeStickyTurn({ text: safeText, images, files, references, quotes });
	const imagesList = images ?? [];
	const filesList = files ?? [];
	const refsList = references ?? [];
	const quotesList = quotes ?? [];
	const shownImages = imagesList.slice(0, 2);
	const hiddenImagesCount = Math.max(0, imagesList.length - shownImages.length);
	const isPlainTextOnly = !summary.hasAttachments && !status && !details;
	const canExpand = Boolean(details) || (summary.expandable && (isPlainTextOnly || Boolean(safeText.trim())));

	// Dock/undock purely via `IntersectionObserver` (zero per-scroll layout reads or React re-renders).
	useEffect(() => {
		const root = rootRef.current;
		if (!root || alwaysVisible) return;
		const scroller = root.closest<HTMLElement>('[data-slot="message-scroller"]');
		const viewport = scroller?.querySelector<HTMLElement>('[data-slot="message-scroller-viewport"]');
		if (!scroller || !viewport) return;

		let docked = false;
		let armed = false;
		let armRaf = 0;
		let unlockMove: (() => void) | null = null;
		let observedAnchor: HTMLElement | null = null;

		const clearScrollLock = () => {
			unlockMove?.();
			unlockMove = null;
			delete root.dataset.scrollLock;
		};

		const lockHoverUntilPointerMoves = () => {
			clearScrollLock();
			root.dataset.scrollLock = "";
			let startX: number | null = null;
			let startY: number | null = null;
			const onMove = (e: PointerEvent) => {
				if (startX === null || startY === null) {
					startX = e.clientX;
					startY = e.clientY;
					return;
				}
				if (Math.hypot(e.clientX - startX, e.clientY - startY) > 2) clearScrollLock();
			};
			window.addEventListener("pointermove", onMove, { passive: true });
			unlockMove = () => window.removeEventListener("pointermove", onMove);
		};

		const setDocked = (next: boolean) => {
			if (next === docked) return;
			docked = next;
			collapseNowRef.current?.();
			if (observedAnchor) observedAnchor.toggleAttribute("data-sticky-docked", next);
			if (next) {
				root.dataset.docked = "";
				root.removeAttribute("aria-hidden");
				if (armed) lockHoverUntilPointerMoves();
			} else {
				delete root.dataset.docked;
				root.setAttribute("aria-hidden", "true");
				clearScrollLock();
			}
			tappedOpenRef.current = false;
		};

		const armAfterFrame = () => {
			if (armRaf) window.cancelAnimationFrame(armRaf);
			armRaf = window.requestAnimationFrame(() => {
				armRaf = 0;
				if (!scroller.hasAttribute("data-pending-scroll")) {
					armed = true;
					root.dataset.armed = "";
				}
			});
		};

		const io = new IntersectionObserver(
			(entries) => {
				const entry = entries[entries.length - 1];
				if (!entry || scroller.hasAttribute("data-pending-scroll") || !entry.rootBounds) return;
				const aboveTop = !entry.isIntersecting && entry.boundingClientRect.bottom <= entry.rootBounds.top + 1;
				setDocked(aboveTop);
			},
			{ root: viewport, rootMargin: `-${DOCK_OFFSET_PX}px 0px 0px 0px`, threshold: 0 },
		);

		const observeAnchor = () => {
			const anchor = scroller.querySelector<HTMLElement>("[data-last-user-anchor]");
			if (anchor === observedAnchor) return;
			io.disconnect();
			if (observedAnchor) delete observedAnchor.dataset.stickyDocked;
			observedAnchor = anchor;
			if (!anchor) {
				setDocked(false);
				return;
			}
			const target =
				anchor.querySelector<HTMLElement>('[data-slot="bubble-content"]') ??
				anchor.querySelector<HTMLElement>('[data-slot="message-content"]') ??
				anchor;
			io.observe(target);
		};

		const mo = new MutationObserver(() => {
			if (scroller.hasAttribute("data-pending-scroll")) {
				armed = false;
				delete root.dataset.armed;
				setDocked(false);
			} else {
				observeAnchor();
				armAfterFrame();
			}
		});
		mo.observe(scroller, { attributes: true, attributeFilter: ["data-pending-scroll"] });

		observeAnchor();
		if (!scroller.hasAttribute("data-pending-scroll")) armAfterFrame();

		return () => {
			if (armRaf) window.cancelAnimationFrame(armRaf);
			clearScrollLock();
			io.disconnect();
			mo.disconnect();
			if (observedAnchor) delete observedAnchor.dataset.stickyDocked;
			delete root.dataset.docked;
			delete root.dataset.armed;
			root.setAttribute("aria-hidden", "true");
		};
	}, [alwaysVisible]);

	// Compositor-only hover/focus/tap morph: 1 layout at t=0, then GPU `clip-path` + `scale3d` / `translate3d` / `opacity`.
	useEffect(() => {
		const root = rootRef.current;
		const control = controlRef.current;
		const bubble = bubbleRef.current;
		if (!root || !control || !bubble) return;

		let expanded = tappedOpenRef.current && canExpand;
		let hovered = false;
		let focused = false;
		let hoverAnims: Animation[] = [];

		const layers = () => ({
			compact: bubble.querySelector<HTMLElement>('[data-slot="sticky-user-compact"]'),
			expanded: bubble.querySelector<HTMLElement>('[data-slot="sticky-user-expanded"]'),
		});

		const clearLayerBox = () => {
			const { compact } = layers();
			if (compact) {
				compact.style.width = "";
				compact.style.height = "";
			}
		};

		const cancelHover = () => {
			for (const a of hoverAnims) a.cancel();
			hoverAnims = [];
			delete control.dataset.animating;
			clearLayerBox();
		};

		const setExpandedDom = (next: boolean, animate: boolean) => {
			if (!canExpand) next = false;
			if (next === expanded && control.hasAttribute("data-expanded") === next && (animate || !control.hasAttribute("data-animating"))) {
				return;
			}
			const wasExpanded = expanded;
			expanded = next;

			const svp = bubble.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
			const scrollEl = bubble.querySelector<HTMLElement>("[data-sticky-scroll]");
			const chromeEl = control.querySelector<HTMLElement>('[data-slot="sticky-user-chrome"]');
			const { compact, expanded: expEl } = layers();
			const isRich = Boolean(compact && expEl);

			if (!next && svp && svp.scrollTop > 0) {
				svp.scrollTo({ top: 0, behavior: animate && !prefersReducedMotion() ? "smooth" : "auto" });
			}

			if (!animate || prefersReducedMotion()) {
				cancelHover();
				bubble.style.minWidth = "";
				control.toggleAttribute("data-expanded", next);
				if (!next && svp) svp.scrollTop = 0;
				return;
			}

			// Capture live visible box (accounting for in-flight clip-path) and layer opacities before cancelling.
			const wasAnimating = control.hasAttribute("data-animating");
			const curRect = bubble.getBoundingClientRect();
			const curInset = wasAnimating ? readClipInset(bubble) : { bottom: 0, left: 0 };
			const fromW = Math.max(0, curRect.width - curInset.left);
			const fromH = Math.max(0, curRect.height - curInset.bottom);
			const fromCompactOp = isRich
				? wasAnimating
					? Number.parseFloat(window.getComputedStyle(compact!).opacity) || 0
					: wasExpanded
						? 0
						: 1
				: 0;
			const fromExpandedOp = isRich
				? wasAnimating
					? Number.parseFloat(window.getComputedStyle(expEl!).opacity) || 0
					: wasExpanded
						? 1
						: 0
				: 0;

			cancelHover();

			// Measure compact rest state first, then full expanded state with `minWidth = restW`
			// so the expanded box always contains the compact box as a top-right sub-rectangle.
			delete control.dataset.expanded;
			bubble.style.minWidth = "";
			const restRect = bubble.getBoundingClientRect();
			const compactInnerRect = isRich ? compact!.getBoundingClientRect() : null;

			control.dataset.expanded = "";
			bubble.style.minWidth = `${restRect.width}px`;
			const fullRect = bubble.getBoundingClientRect();

			const restW = restRect.width;
			const restH = restRect.height;
			const fullW = fullRect.width;
			const fullH = fullRect.height;

			// Plain-text single-line message that already fits on 1 line: skip false expansion.
			if (!isRich && Math.abs(fullW - restW) < 1 && Math.abs(fullH - restH) < 1) {
				delete control.dataset.expanded;
				bubble.style.minWidth = "";
				expanded = false;
				return;
			}

			const toW = next ? fullW : restW;
			const toH = next ? fullH : restH;
			const fromLeft = Math.max(0, fullW - fromW);
			const fromBottom = Math.max(0, fullH - fromH);
			const toLeft = Math.max(0, fullW - toW);
			const toBottom = Math.max(0, fullH - toH);

			if (!isRich && Math.abs(toLeft - fromLeft) < 0.5 && Math.abs(toBottom - fromBottom) < 0.5) {
				control.toggleAttribute("data-expanded", next);
				if (!next) bubble.style.minWidth = "";
				return;
			}

			const duration = next ? HOVER_OPEN_MS : HOVER_CLOSE_MS;
			const radius = window.getComputedStyle(bubble).borderTopLeftRadius || "0.875rem";
			control.toggleAttribute("data-expanded", next);
			control.dataset.animating = next ? "opening" : "closing";

			if (isRich && compactInnerRect) {
				compact!.style.width = `${compactInnerRect.width}px`;
				compact!.style.height = `${compactInnerRect.height}px`;
			}

			const clipAnim = bubble.animate(
				[
					{ clipPath: `inset(0px 0px ${fromBottom}px ${fromLeft}px round ${radius})` },
					{ clipPath: `inset(0px 0px ${toBottom}px ${toLeft}px round ${radius})` },
				],
				{ duration, easing: HOVER_EASING, fill: "forwards" },
			);
			hoverAnims.push(clipAnim);

			if (chromeEl && fullW > 0 && fullH > 0) {
				hoverAnims.push(
					chromeEl.animate(
						[
							{ transform: `scale3d(${fromW / fullW}, ${fromH / fullH}, 1)` },
							{ transform: `scale3d(${toW / fullW}, ${toH / fullH}, 1)` },
						],
						{ duration, easing: HOVER_EASING, fill: "forwards" },
					),
				);
			}

			// When a multi-line plain-text message is wider expanded than its 1-line compact state,
			// slide the text layer in lockstep with the moving left clip edge so line 1 never jumps.
			if (!isRich && scrollEl && Math.max(fromLeft, toLeft) >= 0.5) {
				hoverAnims.push(
					scrollEl.animate(
						[
							{ transform: `translate3d(${fromLeft}px, 0, 0)` },
							{ transform: `translate3d(${toLeft}px, 0, 0)` },
						],
						{ duration, easing: HOVER_EASING, fill: "forwards" },
					),
				);
			}

			if (isRich) {
				const outEl = next ? compact! : expEl!;
				const inEl = next ? expEl! : compact!;
				const outFrom = next ? fromCompactOp : fromExpandedOp;
				const inFrom = next ? fromExpandedOp : fromCompactOp;
				hoverAnims.push(
					outEl.animate([{ opacity: outFrom }, { opacity: 0 }], {
						duration: Math.round(duration * 0.5),
						easing: "ease-out",
						fill: "forwards",
					}),
					inEl.animate([{ opacity: inFrom }, { opacity: 1 }], {
						duration: Math.round(duration * 0.8),
						easing: "ease-out",
						fill: "forwards",
					}),
				);
			}

			clipAnim.onfinish = () => {
				if (!hoverAnims.includes(clipAnim)) return;
				cancelHover();
				if (!next) {
					bubble.style.minWidth = "";
					if (svp) svp.scrollTop = 0;
				}
			};
		};

		const syncExpanded = (animate: boolean) => {
			setExpandedDom(tappedOpenRef.current || focused || (hovered && !root.hasAttribute("data-scroll-lock")), animate);
		};

		setTappedOpenRef.current = (next: boolean, animate: boolean) => {
			tappedOpenRef.current = next;
			syncExpanded(animate);
		};

		collapseNowRef.current = () => {
			hovered = false;
			focused = false;
			tappedOpenRef.current = false;
			setExpandedDom(false, false);
		};

		if (expanded) control.dataset.expanded = "";
		else delete control.dataset.expanded;

		const onEnter = () => {
			hovered = true;
			syncExpanded(true);
		};
		const onMove = () => {
			if (hovered && !expanded && !root.hasAttribute("data-scroll-lock")) syncExpanded(true);
		};
		const onLeave = () => {
			hovered = false;
			syncExpanded(true);
		};
		const onFocusIn = () => {
			focused = true;
			syncExpanded(true);
		};
		const onFocusOut = (e: FocusEvent) => {
			if (e.relatedTarget instanceof Node && bubble.contains(e.relatedTarget)) return;
			focused = false;
			syncExpanded(true);
		};

		// Listen on `bubble` (not `control`) so `clip-path` natively clips pointer hit-testing
		// during collapse and prevents ghost re-opens in the already-retracted region.
		bubble.addEventListener("pointerenter", onEnter);
		bubble.addEventListener("pointermove", onMove, { passive: true });
		bubble.addEventListener("pointerleave", onLeave);
		bubble.addEventListener("focusin", onFocusIn);
		bubble.addEventListener("focusout", onFocusOut);
		return () => {
			collapseNowRef.current = null;
			setTappedOpenRef.current = null;
			cancelHover();
			bubble.style.minWidth = "";
			bubble.removeEventListener("pointerenter", onEnter);
			bubble.removeEventListener("pointermove", onMove);
			bubble.removeEventListener("pointerleave", onLeave);
			bubble.removeEventListener("focusin", onFocusIn);
			bubble.removeEventListener("focusout", onFocusOut);
		};
	}, [canExpand]);

	const handleBubbleClick = (e: React.MouseEvent<HTMLDivElement>) => {
		const target = e.target as HTMLElement;
		if (target.closest("a, button, [role='button']")) return;
		if (window.getSelection()?.toString()) return;
		if (canExpand && window.matchMedia("(hover: none)").matches) {
			setTappedOpenRef.current?.(!tappedOpenRef.current, true);
			return;
		}
		setTappedOpenRef.current?.(false, false);
		onJump();
	};

	const statusBadge = status ? (
		<Badge variant="secondary" className="h-5 shrink-0 gap-1 bg-background/80 px-1.5 text-[10px] font-medium text-warn">
			<ClockIcon className="size-2.5" />
			{STATUS_LABEL[status]}
		</Badge>
	) : null;

	return (
		<div
			ref={rootRef}
			data-slot="sticky-user-turn"
			data-always-visible={alwaysVisible ? "" : undefined}
			aria-hidden={!alwaysVisible || undefined}
			className={cn("pointer-events-none absolute inset-x-0 top-0 z-10 pt-4", className)}
			style={style}
		>
			<div className="mx-auto flex w-full max-w-3xl justify-end px-7">
				<div
					ref={controlRef}
					data-slot="sticky-user-turn-control"
					className="group/sticky-control relative flex w-fit max-w-[80%] min-w-0 justify-end"
				>
					<span
						aria-hidden
						data-slot="sticky-user-chrome"
						className="pointer-events-none absolute inset-0 origin-top-right rounded-xl shadow-sm group-data-[expanded]/sticky-control:shadow-md"
					/>
					<div
						ref={bubbleRef}
						data-slot="sticky-user-bubble"
						onClick={handleBubbleClick}
						className={cn("relative flex w-fit max-w-full min-w-0 cursor-pointer flex-col overflow-hidden rounded-xl border border-transparent text-read leading-relaxed", bubbles ? "bg-primary text-primary-foreground [--muted-foreground:color-mix(in_srgb,var(--primary-foreground)_75%,transparent)] [&_a]:text-primary-foreground [&_a]:underline" : "bg-muted text-foreground")}
					>
						{isPlainTextOnly ? (
							<ScrollArea data-sticky-scroll={canExpand ? "" : undefined} className={EXPANDED_SCROLL_CLASS}>
								<ScrollContent className="px-3 py-2">
									<div
										data-slot="sticky-user-text"
										data-clamped={canExpand ? "" : undefined}
										className="min-w-0 wrap-break-word whitespace-pre-wrap select-text [&_a]:wrap-anywhere"
									>
										<LinkedText text={safeText} where={where} />
									</div>
								</ScrollContent>
							</ScrollArea>
						) : (
							<>
								<div data-slot="sticky-user-compact" className="flex min-w-0 items-center gap-1.5 px-3 py-2">
									{statusBadge}
									{shownImages.length > 0 ? (
										<span className="inline-flex shrink-0 items-center" aria-hidden>
											{shownImages.map((img, i) => {
												const thumbSrcSet = mediaSrcSet(img.url);
												return (
													<span key={`${img.url}:${i}`} className={cn("block size-5 shrink-0 overflow-hidden rounded-[5px] border border-border bg-background shadow-xs", i > 0 && "-ml-1.5")}>
														<img src={img.url} srcSet={thumbSrcSet} sizes={thumbSrcSet ? "auto, 24px" : undefined} loading="lazy" alt="" className="size-full object-cover" draggable={false} />
													</span>
												);
											})}
											{hiddenImagesCount > 0 ? (
												<Badge variant="secondary" className="ml-1 h-5 shrink-0 rounded-md bg-background/80 px-1 text-[10px] text-muted-foreground tabular-nums">
													+{hiddenImagesCount}
												</Badge>
											) : null}
										</span>
									) : null}
									{refsList.length > 0 ? (
										<Badge variant="secondary" className="h-5 shrink-0 gap-1 rounded-md border border-info/30 bg-info/15 px-1.5 text-[10px] text-info tabular-nums">
											<MessageSquareIcon className="size-2.5" />
											{refsList.length}
										</Badge>
									) : null}
									{filesList.length > 0 ? (
										<Badge variant="secondary" className="h-5 shrink-0 gap-1 rounded-md border border-border bg-background/80 px-1.5 text-[10px] text-muted-foreground tabular-nums">
											<PaperclipIcon className="size-2.5" />
											{filesList.length}
										</Badge>
									) : null}
									{quotesList.length > 0 ? (
										<Badge variant="secondary" className="h-5 shrink-0 gap-1 rounded-md border border-border bg-background/80 px-1.5 text-[10px] text-muted-foreground tabular-nums">
											{quotesList.some((q) => q.reply?.trim()) ? <ReplyIcon className="size-2.5" /> : <QuoteIcon className="size-2.5" />}
											{quotesList.length}
										</Badge>
									) : null}
									{summary.displayText ? (
										<span className={cn("min-w-0 flex-1 truncate", summary.mutedText ? "text-muted-foreground" : "text-foreground")}>
											{summary.displayText}
										</span>
									) : null}
								</div>
								<div data-slot="sticky-user-expanded" className="flex min-h-0 min-w-0 flex-col">
									<ScrollArea className={EXPANDED_SCROLL_CLASS}>
										<ScrollContent className="flex flex-col gap-2 px-3 py-2">
											{statusBadge ? <div className="flex items-center">{statusBadge}</div> : null}
											{details ?? (
												safeText.trim() ? (
													<div className="min-w-0 wrap-break-word whitespace-pre-wrap select-text [&_a]:wrap-anywhere">
														<LinkedText text={safeText} where={where} />
													</div>
												) : null
											)}
										</ScrollContent>
									</ScrollArea>
								</div>
							</>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
