import { PlusIcon } from "lucide-react";
import { type ReactNode } from "react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup,    DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";

/** What a list starts, where there are several kinds of it: an icon button, and a menu of the kinds. */
export function AddMenu({ label, disabled, children }: { label: string; disabled?: boolean; children: ReactNode }) {
	return (
		<DropdownMenu>
			<HoverTooltip>
				<TooltipTrigger render={<DropdownMenuTrigger render={<SidebarMenuButton data-actions="add" disabled={disabled} className="w-8 flex-none" aria-label={label} />} />}>
					<PlusIcon />
				</TooltipTrigger>
				<TooltipContent side="bottom">{label}</TooltipContent>
			</HoverTooltip>
			<DropdownMenuContent align="end" className="w-fit min-w-56">
				<DropdownMenuGroup>{children}</DropdownMenuGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
