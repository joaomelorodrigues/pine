import { SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";
import type { Lens } from "../lenses.ts";
import { store, useModel } from "../model.ts";

const PLACEHOLDER: Record<Lens, string> = {
	all: "Search conversations…",
	work: "Search work…",
	automations: "Search automations…",
};

const LABEL: Record<Lens, string> = {
	all: "Search conversations",
	work: "Search work",
	automations: "Search automations",
};

/**
 * Toolbar button that opens (or re-focuses) the inline sidebar search field below the toolbar.
 * When the field is open and empty, clicking again closes it; when a query is active, clicking focuses the field
 * so an active filter is never hidden out of sight.
 */
export function SidebarSearchTrigger() {
	const s = useModel(store);
	const waiting = s.waitingForDaemon;
	const visible = s.searchVisible();
	const active = s.isSearching();

	const onClick = () => {
		if (visible && !s.searchQuery) s.closeSearch();
		else s.openSearch();
	};

	return (
		<HoverTooltip>
			<TooltipTrigger
				render={
					<SidebarMenuButton
						data-slot="search-trigger"
						isActive={visible}
						aria-expanded={visible}
						disabled={waiting}
						className="w-8 flex-none"
						aria-label={active ? `${LABEL[s.lens]}: ${s.searchQuery}` : visible ? "Close search" : LABEL[s.lens]}
						onClick={onClick}
					/>
				}
			>
				<SearchIcon />
			</TooltipTrigger>
			<TooltipContent side="bottom">{active ? `Searching “${s.searchQuery}”` : visible ? "Close search" : LABEL[s.lens]}</TooltipContent>
		</HoverTooltip>
	);
}

/**
 * Inline search field shown below the sidebar toolbar whenever search is opened or a query is active,
 * keeping the current term editable and removable via its close (`×`) button.
 */
export function SidebarSearchField() {
	const s = useModel(store);
	const input = useRef<HTMLInputElement>(null);
	const waiting = s.waitingForDaemon;
	const focusSeq = s.searchFocusSeq;

	useEffect(() => {
		if (focusSeq > 0) input.current?.focus();
	}, [focusSeq]);

	const close = () => {
		input.current?.closest("[data-sidebar=header]")?.querySelector<HTMLElement>("[data-slot=search-trigger], [data-selection-action=clear]")?.focus();
		s.closeSearch();
	};

	const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "ArrowDown") {
			const first = document.querySelector<HTMLElement>("[data-slot=lens-list] [data-slot=sidebar-menu-button], [data-slot=lens-list] [role=option]");
			if (first) {
				e.preventDefault();
				first.focus();
			}
		} else if (e.key === "Escape") {
			e.preventDefault();
			e.stopPropagation();
			if (s.searchQuery) s.setSearchQuery("");
			else close();
		}
	};

	const closeLabel = s.searchQuery ? "Clear and close search" : "Close search";

	return (
		<InputGroup data-slot="search-header" className="min-w-0">
			<InputGroupAddon>
				<SearchIcon />
			</InputGroupAddon>
			<InputGroupInput
				ref={input}
				data-slot="sidebar-search"
				type="text"
				disabled={waiting}
				aria-label={LABEL[s.lens]}
				placeholder={PLACEHOLDER[s.lens]}
				value={s.searchQuery}
				onFocus={() => void s.refreshSaid()}
				onChange={(e) => s.setSearchQuery(e.target.value)}
				onKeyDown={onKeyDown}
			/>
			{!waiting ? (
				<InputGroupAddon align="inline-end">
					<HoverTooltip>
						<TooltipTrigger
							render={
								<InputGroupButton
									size="icon-xs"
									data-slot="search-close"
									aria-label={closeLabel}
									onClick={close}
								/>
							}
						>
							<XIcon />
						</TooltipTrigger>
						<TooltipContent side="bottom">{closeLabel}</TooltipContent>
					</HoverTooltip>
				</InputGroupAddon>
			) : null}
		</InputGroup>
	);
}
