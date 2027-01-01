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

/**
 * Next layout state reached on click / ⌘B.
 * Desktop cycles all four states (`0 → 1 → 2 → 3 → 0`).
 * On mobile the sidebar is a modal Sheet whose dismissal naturally lands in `0` or `3` (`rail only`),
 * so tapping the rail-only button reopens the sidebar (`3 → 2`) instead of collapsing to full width,
 * and tapping inside `sidebar + rail` hides both (`2 → 0`).
 */
export function nextSidebarCycleState(state: SidebarCycleState, mobile: boolean): SidebarCycleState {
	if (!mobile) return ((state + 1) % 4) as SidebarCycleState;
	if (state === 0) return 1;
	if (state === 1) return 2;
	if (state === 2) return 0;
	return 2;
}

/** Applies a target cycle state to the mobile Sheet and favorites rail. */
export function applyMobileSidebarState(
	next: SidebarCycleState,
	setFavoritesRail: (open: boolean) => void,
	setOpenMobile: (open: boolean) => void,
): void {
	setFavoritesRail(next === 2 || next === 3);
	setOpenMobile(next === 1 || next === 2);
}

const DESKTOP_NEXT_LABEL: Record<SidebarCycleState, string> = {
	0: "Show sidebar",
	1: "Show favorites rail",
	2: "Hide sidebar (keep rail)",
	3: "Hide favorites rail",
};

const MOBILE_NEXT_LABEL: Record<SidebarCycleState, string> = {
	0: "Show sidebar",
	1: "Show favorites rail",
	2: "Hide sidebar & rail",
	3: "Show sidebar",
};

/**
 * Predictive sidebar icon inside Lucide's 18×18 panel frame — draws the exact layout the NEXT click produces:
 * - next 1 (sidebar)        → one division (medium sidebar line at x=10)
 * - next 2 (sidebar + rail) → three divisions (rail x=7.5 + sidebar x=12.5)
 * - next 3 (rail only)      → one division (narrow rail line at x=7.5)
 * - next 0 (none)           → no division (empty frame)
 */
export function SidebarCycleIcon({ next, className }: { next: SidebarCycleState; className?: string }) {
	return (
		<svg viewBox="0 0 24 24" fill="none" className={cn("size-4 shrink-0", className)} aria-hidden="true">
			<rect x="3" y="3" width="18" height="18" rx="2.5" stroke="currentColor" strokeWidth="1.75" />
			{next === 1 ? (
				<line x1="10" y1="3.5" x2="10" y2="20.5" stroke="currentColor" strokeWidth="1.75" />
			) : next === 2 ? (
				<>
					<line x1="7.5" y1="3.5" x2="7.5" y2="20.5" stroke="currentColor" strokeWidth="1.65" />
					<line x1="12.5" y1="3.5" x2="12.5" y2="20.5" stroke="currentColor" strokeWidth="1.75" />
				</>
			) : next === 3 ? (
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
	const next = nextSidebarCycleState(state, isMobile);
	// In mobile rail-only mode the rail is already visible and tapping simply reopens the sidebar Sheet,
	// so show the single-division "Show sidebar" icon rather than the desktop three-panel icon.
	const iconNext: SidebarCycleState = isMobile && state === 3 ? 1 : next;
	const label = (isMobile ? MOBILE_NEXT_LABEL : DESKTOP_NEXT_LABEL)[state];

	const onClick = () => {
		if (!isMobile) {
			s.cycleSidebar();
			return;
		}
		applyMobileSidebarState(next, (open) => s.setFavoritesRail(open), setOpenMobile);
	};

	const onContextMenu = async (e: React.MouseEvent<HTMLButtonElement>) => {
		e.preventDefault();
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
			const target: SidebarCycleState = picked === "closed" ? 0 : picked === "sidebar" ? 1 : picked === "both" ? 2 : 3;
			applyMobileSidebarState(target, (open) => s.setFavoritesRail(open), setOpenMobile);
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
						data-sidebar-next={next}
						variant="ghost"
						size="icon-sm"
						className={cn("shrink-0", className)}
						aria-label={label}
						onClick={onClick}
						onContextMenu={(e) => void onContextMenu(e)}
					/>
				}
			>
				<SidebarCycleIcon next={iconNext} />
			</TooltipTrigger>
			<TooltipContent side={tooltipSide} align={tooltipAlign}>
				{label}
				<Kbd>{shortcut("⌘B")}</Kbd>
			</TooltipContent>
		</HoverTooltip>
	);
}
