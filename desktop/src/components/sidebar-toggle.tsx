import { PanelLeftIcon } from "lucide-react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { useSidebar } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { store, useModel } from "../model.ts";
import { shortcut } from "../text.ts";

/** Shows and hides the side bar, beside the window's buttons. In a narrow window the side bar is a sheet. */
export function SidebarToggle({ className, tooltipSide = "bottom", tooltipAlign = "start" }: { className?: string; tooltipSide?: "top" | "right" | "bottom" | "left"; tooltipAlign?: "start" | "center" | "end" }) {
	const s = useModel(store);
	const { isMobile, openMobile, setOpenMobile } = useSidebar();
	const open = isMobile ? openMobile : s.sidebar;
	const label = open ? "Hide sidebar" : "Show sidebar";
	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<Button
						data-sidebar="trigger"
						data-slot="sidebar-trigger"
						variant="ghost"
						size="icon-sm"
						className={cn("shrink-0", className)}
						aria-expanded={open}
						aria-label={label}
						onClick={() => (isMobile ? setOpenMobile(!openMobile) : s.toggleSidebar())}
					/>
				}
			>
				<PanelLeftIcon />
			</TooltipTrigger>
			<TooltipContent side={tooltipSide} align={tooltipAlign}>
				{label}
				<Kbd>{shortcut("⌘B")}</Kbd>
			</TooltipContent>
		</HoverTooltip>
	);
}
