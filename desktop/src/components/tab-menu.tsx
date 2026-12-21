import type { ReactElement } from "react";
import { shortcut } from "../text.ts";
import { ContextMenu, ContextMenuContent, ContextMenuGroup, ContextMenuItem, ContextMenuSeparator, ContextMenuShortcut, ContextMenuTrigger } from "@/components/ui/context-menu";

export type TabMenuAction = "close" | "others" | "right" | "all" | "keep-open" | "pin" | "unpin" | "move-to-window" | "split-right" | "split-down";

/**
 * The menu of a tab, opened with a right click on the tab, as in VS Code: the ways to close tabs, keeping a preview
 * tab open permanently, splitting its group (the tab goes into a new group beside it or under it), moving the tab to
 * a new window (on desktop), and pinning the conversation the tab shows. `closeMany` leaves out the ways to close
 * other tabs (a pane's tab); `preview` offers Keep Open for a temporary preview tab; `split` offers the splits (a
 * group with more than one tab, in a window wide enough for groups). `trigger` is the tab itself; it is drawn as it
 * is and opens the menu. `pin` says which of Pin and Unpin is offered: nothing for a tab that shows no conversation.
 */
export function TabMenu({ trigger, pin, preview = false, moveToWindow = false, others = true, right = true, closeMany = true, split = false, open, onAction }: { trigger: ReactElement; pin?: "pin" | "unpin"; preview?: boolean; moveToWindow?: boolean; others?: boolean; right?: boolean; closeMany?: boolean; split?: boolean; open?: boolean; onAction: (action: TabMenuAction) => void }) {
	return (
		<ContextMenu open={open}>
			<ContextMenuTrigger render={trigger} />
			<ContextMenuContent aria-label="Tab" className="min-w-48">
				<ContextMenuGroup>
					<ContextMenuItem data-action="close" onClick={() => onAction("close")}>
						Close<ContextMenuShortcut>{shortcut("⌘W")}</ContextMenuShortcut>
					</ContextMenuItem>
					{closeMany ? (
						<>
							<ContextMenuItem data-action="others" disabled={!others} onClick={() => onAction("others")}>Close Others</ContextMenuItem>
							<ContextMenuItem data-action="right" disabled={!right} onClick={() => onAction("right")}>Close to the Right</ContextMenuItem>
							<ContextMenuItem data-action="all" onClick={() => onAction("all")}>Close All</ContextMenuItem>
						</>
					) : null}
				</ContextMenuGroup>
				{preview ? (
					<>
						<ContextMenuSeparator />
						<ContextMenuGroup>
							<ContextMenuItem data-action="keep-open" onClick={() => onAction("keep-open")}>Keep Open</ContextMenuItem>
						</ContextMenuGroup>
					</>
				) : null}
				{split ? (
					<>
						<ContextMenuSeparator />
						<ContextMenuGroup>
							<ContextMenuItem data-action="split-right" onClick={() => onAction("split-right")}>Split Right</ContextMenuItem>
							<ContextMenuItem data-action="split-down" onClick={() => onAction("split-down")}>Split Down</ContextMenuItem>
						</ContextMenuGroup>
					</>
				) : null}
				{moveToWindow ? (
					<>
						<ContextMenuSeparator />
						<ContextMenuGroup>
							<ContextMenuItem data-action="move-to-window" onClick={() => onAction("move-to-window")}>Move to New Window</ContextMenuItem>
						</ContextMenuGroup>
					</>
				) : null}
				{pin ? (
					<>
						<ContextMenuSeparator />
						<ContextMenuGroup>
							<ContextMenuItem data-action={pin === "unpin" ? "unpin" : "pin"} onClick={() => onAction(pin === "unpin" ? "unpin" : "pin")}>
								{pin === "unpin" ? "Unpin" : "Pin"}
							</ContextMenuItem>
						</ContextMenuGroup>
					</>
				) : null}
			</ContextMenuContent>
		</ContextMenu>
	);
}
