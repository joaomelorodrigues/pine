import { type ComponentProps, type ComponentType, type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { HoverTooltip } from "@/components/hover-tooltip";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

export type Selected = { text: string; rect: DOMRect; range?: Range };

/** What a press on the bar is: not one that ends the selection. */
const BAR = "[data-selection-toolbar]";

const FIELD = "input, textarea, [contenteditable=''], [contenteditable='true']";

function within(root: HTMLElement, node: Node | null): boolean {
	if (!node || !root.contains(node)) return false;
	const el = node instanceof Element ? node : node.parentElement;
	return !el?.closest(FIELD);
}

function read(root: HTMLElement | null): Selected | undefined {
	const sel = window.getSelection();
	if (!root || !sel || sel.isCollapsed || !sel.rangeCount) return undefined;
	if (!within(root, sel.anchorNode) || !within(root, sel.focusNode)) return undefined;
	const text = sel.toString();
	if (!text.trim()) return undefined;
	const range = sel.getRangeAt(0);
	const clone = range.cloneRange();
	const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
	const all = range.getBoundingClientRect();
	if (!rects.length) return { text, rect: all, range: clone };
	const top = Math.min(...rects.map((r) => r.top));
	const first = rects.filter((r) => r.top < top + r.height / 2);
	const left = Math.min(...first.map((r) => r.left));
	const right = Math.max(...first.map((r) => r.right));
	return { text, rect: new DOMRect(left, top, right - left, all.bottom - top), range: clone };
}

export function useTextSelection(
	root: RefObject<HTMLElement | null>,
	options?: { keepOnScroll?: boolean },
): [Selected | undefined, () => void] {
	const keepOnScroll = options?.keepOnScroll ?? false;
	const [selected, setSelected] = useState<Selected | undefined>();
	const shown = useRef(false);
	shown.current = Boolean(selected);
	const pressing = useRef(false);
	// Guard the bar across a tap/click on it so a mobile WebView that collapses the native
	// selection on touch-up cannot unmount the toolbar before the button's click handler runs.
	const acting = useRef(false);
	const actTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const hide = useCallback(() => {
		acting.current = false;
		clearTimeout(actTimer.current);
		actTimer.current = undefined;
		setSelected(undefined);
	}, []);
	useEffect(() => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const settle = (wait: number) => {
			clearTimeout(timer);
			timer = setTimeout(() => {
				if (!pressing.current && !acting.current) setSelected(read(root.current));
			}, wait);
		};
		const releaseAct = () => {
			if (!acting.current) return;
			clearTimeout(actTimer.current);
			actTimer.current = setTimeout(() => {
				acting.current = false;
				actTimer.current = undefined;
				if (shown.current && !read(root.current)) setSelected(undefined);
			}, 150);
		};
		const pointerDown = (e: PointerEvent) => {
			if (e.target instanceof Element && e.target.closest(BAR)) {
				clearTimeout(actTimer.current);
				actTimer.current = undefined;
				acting.current = true;
			}
		};
		const down = (e: MouseEvent) => {
			if (e.button !== 0) return;
			if (e.target instanceof Element && e.target.closest(BAR)) {
				clearTimeout(actTimer.current);
				actTimer.current = undefined;
				acting.current = true;
				return;
			}
			pressing.current = true;
			setSelected(undefined);
		};
		const up = () => {
			if (acting.current) releaseAct();
			if (!pressing.current) return;
			pressing.current = false;
			settle(0);
		};
		const changed = () => {
			if (pressing.current || acting.current) return;
			if (!read(root.current)) return setSelected(undefined);
			settle(150);
		};
		const key = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || !shown.current || (e.target instanceof Element && e.target.closest(FIELD))) return;
			e.stopPropagation();
			setSelected(undefined);
		};
		const scrolled = (e: Event) => {
			if (shown.current && e.target instanceof Node && root.current?.contains(e.target)) setSelected(undefined);
		};
		document.addEventListener("pointerdown", pointerDown, true);
		document.addEventListener("pointerup", releaseAct, true);
		document.addEventListener("pointercancel", releaseAct, true);
		document.addEventListener("mousedown", down, true);
		document.addEventListener("mouseup", up, true);
		document.addEventListener("selectionchange", changed);
		document.addEventListener("keydown", key, true);
		if (!keepOnScroll) {
			document.addEventListener("scroll", scrolled, { capture: true, passive: true });
			window.addEventListener("resize", hide);
		}
		return () => {
			clearTimeout(timer);
			clearTimeout(actTimer.current);
			actTimer.current = undefined;
			acting.current = false;
			document.removeEventListener("pointerdown", pointerDown, true);
			document.removeEventListener("pointerup", releaseAct, true);
			document.removeEventListener("pointercancel", releaseAct, true);
			document.removeEventListener("mousedown", down, true);
			document.removeEventListener("mouseup", up, true);
			document.removeEventListener("selectionchange", changed);
			document.removeEventListener("keydown", key, true);
			if (!keepOnScroll) {
				document.removeEventListener("scroll", scrolled, true);
				window.removeEventListener("resize", hide);
			}
		};
	}, [root, hide, keepOnScroll]);
	return [selected, hide];
}

export type SelectionToolbarProps = ComponentProps<"div"> &
	(
		| {
				/** Render as a docked strip above the composer (touch screens) instead of a floating popover. */
				docked: true;
				rect?: DOMRect;
		  }
		| {
				docked?: false;
				rect: DOMRect;
		  }
	);

/**
 * A bar of actions for the selected text.
 *
 * On fine pointers (default), renders the stock Popover anchored over the selection's first line in
 * the page's own layer (where a fixed box is where the selection is, whatever the conversation's
 * frame does); it opens above it, or below when there is no room, without taking focus.
 * When `docked` is true (coarse/touch pointers), renders an inline strip above the composer so
 * Android/iOS native floating selection menus and drag handles cannot cover it.
 */
export function SelectionToolbar({ docked, rect, className, children, onPointerDown, onMouseDown, ...props }: SelectionToolbarProps) {
	if (docked) {
		return (
			<div
				data-selection-toolbar=""
				data-docked=""
				role="toolbar"
				aria-orientation="horizontal"
				aria-label="Selected text"
				data-slot="selection-toolbar"
				className={cn(
					"flex w-full flex-wrap items-center gap-0.5 rounded-lg border bg-popover p-0.5 text-popover-foreground shadow-xs select-none",
					className,
				)}
				{...props}
				onPointerDown={(e) => {
					e.preventDefault();
					onPointerDown?.(e);
				}}
				onMouseDown={(e) => {
					e.preventDefault();
					onMouseDown?.(e);
				}}
			>
				{children}
			</div>
		);
	}
	return (
		<Popover open modal={false}>
			{createPortal(<PopoverTrigger nativeButton={false} tabIndex={-1} aria-hidden render={<span data-slot="selection-anchor" className="pointer-events-none invisible fixed" style={{ top: rect.top, left: rect.left, width: rect.width, height: rect.height }} />} />, document.body)}
			<PopoverContent
				data-selection-toolbar=""
				side="top"
				sideOffset={8}
				initialFocus={false}
				finalFocus={false}
				className="w-auto p-0.5 select-none"
				onPointerDown={(e) => e.preventDefault()}
				onMouseDown={(e) => e.preventDefault()}
			>
				<div
					role="toolbar"
					aria-orientation="horizontal"
					aria-label="Selected text"
					data-slot="selection-toolbar"
					className={cn("flex gap-0.5", className)}
					{...props}
					onPointerDown={onPointerDown}
					onMouseDown={onMouseDown}
				>
					{children}
				</div>
			</PopoverContent>
		</Popover>
	);
}

export function SelectionToolbarButton({
	icon: Icon,
	label,
	hint,
	onPointerDown,
	onMouseDown,
	...props
}: ComponentProps<typeof Button> & { icon: ComponentType; label: string; hint?: string }) {
	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<Button
						variant="ghost"
						size="sm"
						{...props}
						onPointerDown={(e) => {
							e.preventDefault();
							onPointerDown?.(e);
						}}
						onMouseDown={(e) => {
							e.preventDefault();
							onMouseDown?.(e);
						}}
					/>
				}
			>
				<Icon data-icon="inline-start" />
				{label}
			</TooltipTrigger>
			<TooltipContent>{hint ?? `${label} the selected text`}</TooltipContent>
		</HoverTooltip>
	);
}
