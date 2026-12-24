import type { ReactNode } from "react";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

/** What in a sheet takes Escape for itself: the editor (its search), a field, the page in the browser, fullscreen Design. */
export const ESCAPE_KEEPERS = ".cm-editor, input, textarea, [contenteditable], [data-slot=browser] canvas, [data-slot=design-panel][data-fullscreen]";

/** The sides of a bar across a phone's screen: 12, or past the window's own buttons where the app runs in a window that narrow. */
export const PHONE_INSET = "max-md:pl-[max(var(--spacing-window-buttons),--spacing(3))] max-md:pr-[max(var(--spacing-window-controls),--spacing(3))]";

/** The Close of a sheet's bar: round, on a surface of its own. On a phone, where the sheet is the whole screen, it is as large as the button it was opened from, and in its place. */
export const SHEET_CLOSE = "size-8 shrink-0 rounded-full bg-secondary text-foreground hover:bg-accent [-webkit-app-region:no-drag] max-md:size-11 [&_svg]:size-4! max-md:[&_svg]:size-5!";

/**
 * A pane of the window (the side panel, the view): a bar on top and a body under it. Where the window has room it is
 * a card in a group of the layout, which says where it lies and how large it is; where it has none (`sheet`) it is a
 * stock sheet over the tab in front, from the right, and putting the sheet away is `onClose`.
 */
export function SideSheet({ slot, title, sheet, open = true, bar, barClassName, onClose, children }: {
	/** The frame's `data-slot`. */
	slot: string;
	/** Its name, said to a screen reader when it is a sheet. */
	title: string;
	sheet: boolean;
	/** Whether the sheet is open (allows Base UI's exit transition to finish before unmounting). */
	open?: boolean;
	/** What the bar on top holds; without it there is no bar. */
	bar?: ReactNode;
	barClassName?: string;
	onClose: () => void;
	children: ReactNode;
}) {
	const frame = (
		<div data-slot={slot} className={cn("flex min-w-0 flex-1 flex-col overflow-hidden bg-background", !sheet && "rounded-xl border")}>
			{/* Once the sheet reaches max-w-xl, subtract the uncovered part of the window from the Mac inset.
			    The sheet always reaches the controls on the right on Windows and Linux. */}
			{bar === undefined ? null : <div className={cn(
				"flex h-10 flex-none items-center gap-1.5 border-b border-line-soft px-2",
				sheet && "h-12",
				barClassName,
				sheet && (document.documentElement.dataset.platform === "darwin"
					? "sm:pl-[max(var(--bar-edge,--spacing(2)),env(titlebar-area-x,0px)+var(--container-xl)-100vw)]"
					: "pr-window-controls"),
				slot === "view-aside" && "[--bar-edge:--spacing(3)]",
				sheet && PHONE_INSET,
				sheet && "max-md:h-16 max-md:gap-2.5 max-md:border-b-0 max-md:text-base",
			)}>{bar}</div>}
			{children}
		</div>
	);
	if (sheet)
		return (
			<Sheet open={open} onOpenChange={(next, details) => {
				if (next) return;
				// Base UI closes on any Escape, even one the editor's search, an address field or the page in the browser
				// took for itself: that Escape is theirs. Escape anywhere else in the sheet still closes it.
				if (details.reason === "escape-key" && details.event.target instanceof Element && details.event.target.closest(ESCAPE_KEEPERS)) return details.cancel();
				onClose();
			}}>
				{/* The sheet lies over the title bar's drag region; it takes its own clicks by the rule index.css has for
				    everything Base UI puts in a portal. */}
				<SheetContent side="right" showCloseButton={false} className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
					<SheetTitle className="sr-only">{title}</SheetTitle>
					{frame}
				</SheetContent>
			</Sheet>
		);
	return frame;
}
