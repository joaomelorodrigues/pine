import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { useSidebar } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { contextMenu } from "@/components/page-menu";
import { store, useModel } from "../model.ts";
import { shortcut } from "../text.ts";

/** Four-step Gray-code layout state: 0=none, 1=sidebar, 2=sidebar+favorites rail, 3=favorites rail only. */
export type SidebarCycleState = 0 | 1 | 2 | 3;

const NEXT_LABEL: Record<SidebarCycleState, string> = {
	0: "Show sidebar",
	1: "Show favorites rail",
	2: "Hide sidebar (keep rail)",
	3: "Hide favorites rail",
};

/**
 * Predictive sidebar icon inside Lucide's 18×18 panel frame — shows the exact layout the NEXT click produces:
 * - State 0 (none)           → next is sidebar only:        one division (medium sidebar line at x=10)
 * - State 1 (sidebar)        → next is sidebar + rail:      three divisions (rail x=7.5 + sidebar x=12.5)
 * - State 2 (sidebar + rail) → next is rail only:           one division (narrow rail line at x=7.5)
 * - State 3 (rail only)      → next is none:                no division (empty frame)
 */
export function SidebarCycleIcon({ state, className }: { state: SidebarCycleState; className?: string }) {
	return (
		<svg viewBox="0 0 24 24" fill="none" className={cn("size-4 shrink-0", className)} aria-hidden="true">
			<rect x="3" y="3" width="18" height="18" rx="2.5" stroke="currentColor" strokeWidth="1.75" />
			{state === 0 ? (
				<line x1="10" y1="3.5" x2="10" y2="20.5" stroke="currentColor" strokeWidth="1.75" />
			) : state === 1 ? (
				<>
					<line x1="7.5" y1="3.5" x2="7.5" y2="20.5" stroke="currentColor" strokeWidth="1.65" />
					<line x1="12.5" y1="3.5" x2="12.5" y2="20.5" stroke="currentColor" strokeWidth="1.75" />
				</>
			) : state === 2 ? (
				<line x1="7.5" y1="3.5" x2="7.5" y2="20.5" stroke="currentColor" strokeWidth="1.75" />
			) : null}
		</svg>
	);
}

/**
 * Multi-functional sidebar toggle button anchored beside the window buttons so all four clicks
 * (`none → sidebar → sidebar + rail → rail only → none`) happen without moving the pointer.
 * Right-click jumps directly to any of the four layout states.
 */
export function SidebarCycleButton({
	className,
	tooltipSide = "bottom",
	tooltipAlign = "start",
	disabledTooltip,
}: {
	className?: string;
	tooltipSide?: "top" | "right" | "bottom" | "left";
	tooltipAlign?: "start" | "center" | "end";
	disabledTooltip?: boolean;
}) {
	const s = useModel(store);
	const { isMobile, openMobile, setOpenMobile } = useSidebar();
	const state = s.sidebarCycleState(isMobile ? openMobile : undefined);
	const agents = s.sidebarStyle === "agents";
	// The agents and pine's menu say who needs the owner; while they are out of sight this button does.
	const needs = agents && state === 0 ? s.attentionItems().length : 0;
	const label = agents && state === 1 ? "Hide sidebar" : NEXT_LABEL[state];

	const onClick = () => {
		if (!isMobile) {
			s.cycleSidebar();
			return;
		}
		if (agents) return setOpenMobile(state === 0);
		if (state === 0) {
			s.setFavoritesRail(false);
			setOpenMobile(true);
		} else if (state === 1) {
			s.setFavoritesRail(true);
		} else if (state === 2) {
			s.setFavoritesRail(true);
			setOpenMobile(false);
		} else {
			s.setFavoritesRail(false);
			setOpenMobile(false);
		}
	};

	const onContextMenu = async (e: React.MouseEvent<HTMLButtonElement>) => {
		e.preventDefault();
		if (agents) return;
		const picked = await contextMenu(
			[
				{ id: "closed", label: "Hide sidebar & rail", checked: state === 0 },
				{ id: "sidebar", label: "Sidebar only", checked: state === 1 },
				{ id: "both", label: "Sidebar & favorites rail", checked: state === 2 },
				{ id: "rail", label: "Favorites rail only", checked: state === 3 },
			],
			{ x: e.clientX, y: e.clientY },
		);
		if (!picked) return;
		if (isMobile) {
			if (picked === "closed") {
				s.setFavoritesRail(false);
				setOpenMobile(false);
			} else if (picked === "sidebar") {
				s.setFavoritesRail(false);
				setOpenMobile(true);
			} else if (picked === "both") {
				s.setFavoritesRail(true);
				setOpenMobile(true);
			} else if (picked === "rail") {
				s.setFavoritesRail(true);
				setOpenMobile(false);
			}
			return;
		}
		if (picked === "closed") s.setSidebarLayoutState(false, false);
		else if (picked === "sidebar") s.setSidebarLayoutState(true, false);
		else if (picked === "both") s.setSidebarLayoutState(true, true);
		else if (picked === "rail") s.setSidebarLayoutState(false, true);
	};

	return (
		<HoverTooltip disabled={disabledTooltip}>
			<TooltipTrigger
				render={
					<Button
						data-sidebar="trigger"
						data-slot="sidebar-trigger"
						data-sidebar-state={state}
						variant="ghost"
						size="icon-sm"
						className={cn("relative shrink-0", className)}
						aria-label={needs ? `${label}, ${needs} waiting for you` : label}
						onClick={onClick}
						onContextMenu={(e) => void onContextMenu(e)}
					/>
				}
			>
				<SidebarCycleIcon state={agents && state === 1 ? 3 : state} />
				{needs ? <span data-slot="sidebar-needs" className="absolute top-0.5 right-0.5 size-2 rounded-full bg-destructive" /> : null}
			</TooltipTrigger>
			<TooltipContent side={tooltipSide} align={tooltipAlign}>
				{label}
				<Kbd>{shortcut("⌘B")}</Kbd>
			</TooltipContent>
		</HoverTooltip>
	);
}
