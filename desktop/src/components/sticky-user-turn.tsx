import { cn } from "cn";
import { ClockIcon, MessageSquareIcon, PaperclipIcon, QuoteIcon, ReplyIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { opening } from "@/components/quote-chip";
import { SCROLL_LIST_CLASS, ScrollContent } from "@/components/scroll-content";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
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
	/** Starts expanded in-place (Storybook). */
	defaultExpanded?: boolean;
	className?: string;
}

const EXPANDED_SCROLL_CLASS = cn(
	SCROLL_LIST_CLASS,
	"flex max-h-[min(22rem,55cqh)] min-h-0 flex-col rounded-[inherit] *:data-[slot=scroll-area-scrollbar]:py-1.5",
);
const DOCK_OFFSET_PX = 56; // `top-4` (16px) + resting 1-line bubble height (40px)
const HOVER_OPEN_MS = 300;
const HOVER_CLOSE_MS = 240;
const HOVER_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const STATUS_LABEL: Record<StickyUserStatus, string> = { queued: "queued", steered: "next up", read: "read" };

function prefersReducedMotion(): boolean {
	return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function visibleHeightOf(el: HTMLElement): number {
	const r = el.getBoundingClientRect();
	const cp = window.getComputedStyle(el).clipPath;
	if (!cp.startsWith("inset(")) return r.height;
	const parts = cp
		.slice(6, cp.indexOf(" round") > 0 ? cp.indexOf(" round") : cp.lastIndexOf(")"))
		.trim()
		.split(/\s+/)
		.map((p) => Number.parseFloat(p) || 0);
	return Math.max(0, r.height - (parts[0] ?? 0) - (parts[2] ?? parts[0] ?? 0));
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
 * Sticky last owner message: mirrors the real `OwnerTurn` muted bubble, docks/undocks on top-exit
 * via `IntersectionObserver` + GPU CSS `opacity`/`translate3d` (zero scroll-tick layout work), and
 * expands smoothly in place on hover/focus via GPU `clip-path` + `scaleY`.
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
	defaultExpanded = false,
	className,
}: StickyUserTurnProps) {
	const [tappedOpen, setTappedOpen] = useState(defaultExpanded);
	const rootRef = useRef<HTMLDivElement>(null);
	const controlRef = useRef<HTMLDivElement>(null);
	const bubbleRef = useRef<HTMLDivElement>(null);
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
			setTappedOpen(false);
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

	// Compositor-only hover/focus/tap expansion: 1 layout at t=0, then GPU `clip-path` + `scaleY`.
	useEffect(() => {
		const root = rootRef.current;
		const control = controlRef.current;
		const bubble = bubbleRef.current;
		if (!root || !control || !bubble) return;

		let expanded = tappedOpen;
		let hovered = false;
		let focused = false;
		let hoverAnims: Animation[] = [];

		const cancelHover = () => {
			for (const a of hoverAnims) a.cancel();
			hoverAnims = [];
		};

		const setExpandedDom = (next: boolean, animate: boolean) => {
			if (!canExpand) next = false;
			if (next === expanded && control.hasAttribute("data-expanded") === next) return;
			expanded = next;

			const svp = bubble.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
			const chromeEl = control.querySelector<HTMLElement>('[data-slot="sticky-user-chrome"]');
			if (!next && svp && svp.scrollTop > 0) {
				svp.scrollTo({ top: 0, behavior: animate && !prefersReducedMotion() ? "smooth" : "auto" });
			}

			if (!animate || prefersReducedMotion()) {
				cancelHover();
				control.toggleAttribute("data-expanded", next);
				return;
			}

			const fromH = visibleHeightOf(bubble);
			cancelHover();

			if (next) {
				control.dataset.expanded = "";
				const fullH = bubble.getBoundingClientRect().height;
				const clipStart = Math.max(0, fullH - fromH);
				if (clipStart < 1 || fullH <= 0) return;

				const clipAnim = bubble.animate(
					[
						{ clipPath: `inset(0px 0px ${clipStart}px 0px round 0.75rem)` },
						{ clipPath: "inset(0px 0px 0px 0px round 0.75rem)" },
					],
					{ duration: HOVER_OPEN_MS, easing: HOVER_EASING },
				);
				hoverAnims.push(clipAnim);
				if (chromeEl) {
					hoverAnims.push(
						chromeEl.animate([{ transform: `scaleY(${fromH / fullH})` }, { transform: "scaleY(1)" }], {
							duration: HOVER_OPEN_MS,
							easing: HOVER_EASING,
						}),
					);
				}
				clipAnim.onfinish = () => {
					if (hoverAnims.includes(clipAnim)) hoverAnims = [];
				};
			} else {
				delete control.dataset.expanded;
				const restH = bubble.getBoundingClientRect().height;
				control.dataset.expanded = "";
				const fullH = bubble.getBoundingClientRect().height;
				const clipStart = Math.max(0, fullH - fromH);
				const clipEnd = Math.max(0, fullH - restH);
				if (Math.abs(clipEnd - clipStart) < 1 || fullH <= 0) {
					delete control.dataset.expanded;
					return;
				}

				const clipAnim = bubble.animate(
					[
						{ clipPath: `inset(0px 0px ${clipStart}px 0px round 0.75rem)` },
						{ clipPath: `inset(0px 0px ${clipEnd}px 0px round 0.75rem)` },
					],
					{ duration: HOVER_CLOSE_MS, easing: HOVER_EASING, fill: "forwards" },
				);
				hoverAnims.push(clipAnim);
				if (chromeEl) {
					hoverAnims.push(
						chromeEl.animate(
							[{ transform: `scaleY(${fromH / fullH})` }, { transform: `scaleY(${restH / fullH})` }],
							{ duration: HOVER_CLOSE_MS, easing: HOVER_EASING, fill: "forwards" },
						),
					);
				}
				clipAnim.onfinish = () => {
					if (!hoverAnims.includes(clipAnim)) return;
					delete control.dataset.expanded;
					cancelHover();
				};
			}
		};

		const syncExpanded = (animate: boolean) => {
			setExpandedDom(tappedOpen || focused || (hovered && !root.hasAttribute("data-scroll-lock")), animate);
		};

		collapseNowRef.current = () => {
			hovered = false;
			focused = false;
			setExpandedDom(false, false);
		};

		if (tappedOpen && canExpand) control.dataset.expanded = "";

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
			if (e.relatedTarget instanceof Node && control.contains(e.relatedTarget)) return;
			focused = false;
			syncExpanded(true);
		};

		control.addEventListener("pointerenter", onEnter);
		control.addEventListener("pointermove", onMove, { passive: true });
		control.addEventListener("pointerleave", onLeave);
		control.addEventListener("focusin", onFocusIn);
		control.addEventListener("focusout", onFocusOut);
		return () => {
			collapseNowRef.current = null;
			cancelHover();
			control.removeEventListener("pointerenter", onEnter);
			control.removeEventListener("pointermove", onMove);
			control.removeEventListener("pointerleave", onLeave);
			control.removeEventListener("focusin", onFocusIn);
			control.removeEventListener("focusout", onFocusOut);
		};
	}, [canExpand, tappedOpen]);

	const handleBubbleClick = (e: React.MouseEvent<HTMLDivElement>) => {
		const target = e.target as HTMLElement;
		if (target.closest("a, button, [role='button']")) return;
		if (window.getSelection()?.toString()) return;
		if (canExpand && window.matchMedia("(hover: none)").matches) {
			setTappedOpen((v) => !v);
			return;
		}
		setTappedOpen(false);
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
		>
			<div className="mx-auto flex w-full max-w-3xl justify-end px-7">
				<div
					ref={controlRef}
					data-slot="sticky-user-turn-control"
					data-expanded={tappedOpen && canExpand ? "" : undefined}
					className="group/sticky-control relative flex w-fit max-w-[80%] min-w-0 justify-end"
				>
					<span
						aria-hidden
						data-slot="sticky-user-chrome"
						className="pointer-events-none absolute inset-0 origin-top rounded-xl shadow-sm group-data-[expanded]/sticky-control:shadow-md"
					/>
					<div
						ref={bubbleRef}
						data-slot="sticky-user-bubble"
						onClick={handleBubbleClick}
						className="relative flex w-fit max-w-full min-w-0 cursor-pointer flex-col rounded-xl bg-muted text-read leading-relaxed text-foreground"
					>
						{isPlainTextOnly ? (
							<ScrollArea data-sticky-scroll={canExpand ? "" : undefined} className={EXPANDED_SCROLL_CLASS}>
								<ScrollContent className="px-3 py-2 in-data-has-overflow-y:pe-4">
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
								<div data-slot="sticky-user-compact" className="flex min-w-0 items-center gap-1.5 px-3 py-2 group-data-[expanded]/sticky-control:hidden">
									{statusBadge}
									{shownImages.length > 0 ? (
										<span className="inline-flex shrink-0 items-center" aria-hidden>
											{shownImages.map((img, i) => (
												<span key={`${img.url}:${i}`} className={cn("block size-5 shrink-0 overflow-hidden rounded-[5px] border border-border bg-background shadow-xs", i > 0 && "-ml-1.5")}>
													<img src={img.url} alt="" className="size-full object-cover" draggable={false} />
												</span>
											))}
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
								<ScrollArea className={cn(EXPANDED_SCROLL_CLASS, "hidden group-data-[expanded]/sticky-control:flex")}>
									<ScrollContent className="flex flex-col gap-2 px-3 py-2 in-data-has-overflow-y:pe-4">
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
							</>
						)}
					</div>
				</div>
			</div>
		</div>
	);
}
