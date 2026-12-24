import { SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { cn } from "cn";
import { SidebarMenuButton } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { store, useModel } from "../model.ts";
import { ChatRow } from "./rows.tsx";

const LABEL = "Search conversations";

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
						aria-label={active ? `${LABEL}: ${s.searchQuery}` : visible ? "Close search" : LABEL}
						onClick={onClick}
					/>
				}
			>
				<SearchIcon />
			</TooltipTrigger>
			<TooltipContent side="bottom">{active ? `Searching “${s.searchQuery}”` : visible ? "Close search" : LABEL}</TooltipContent>
		</HoverTooltip>
	);
}

/**
 * Inline search field shown below the sidebar toolbar whenever search is opened or a query is active,
 * keeping the current term editable and removable via its close (`×`) button.
 */
export function SidebarSearchField({ phone }: { /** On a phone, as large as the buttons over it. */ phone?: boolean }) {
	const s = useModel(store);
	const input = useRef<HTMLInputElement>(null);
	const waiting = s.waitingForDaemon;
	const focusSeq = s.searchFocusSeq;

	useEffect(() => {
		if (focusSeq > 0) input.current?.focus();
	}, [focusSeq]);

	const close = () => {
		input.current?.closest("[data-sidebar=header]")?.querySelector<HTMLElement>("[data-slot=search-trigger]")?.focus();
		s.closeSearch();
	};

	const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "ArrowDown") {
			const first = document.querySelector<HTMLElement>("[data-slot=search-results] button");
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
		<InputGroup data-slot="search-header" className={cn("min-w-0", phone && "h-11 rounded-full border-transparent bg-secondary px-1.5 dark:bg-secondary")}>
			<InputGroupAddon>
				<SearchIcon />
			</InputGroupAddon>
			<InputGroupInput
				ref={input}
				data-slot="sidebar-search"
				type="text"
				disabled={waiting}
				aria-label={LABEL}
				placeholder={`${LABEL}…`}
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
									size={phone ? "icon-sm" : "icon-xs"}
									className={cn(phone && "rounded-full")}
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

/** What fits the search, from every agent, the newest first: by its title, or by what was said in it. */
export function SearchResults() {
	const s = useModel(store);
	const found = s.searchHits();
	if (!found.length) return <p data-slot="search-empty" className="px-4 py-3 text-sm text-muted-foreground">No conversation has that in its title or its messages.</p>;
	return (
		<ul data-slot="search-results" aria-label="Conversations found" className="flex flex-col gap-0.5 p-2">
			{found.map((e) => <ChatRow key={`${e.agent}:${e.c.session}`} agent={e.agent} c={e.c} face />)}
		</ul>
	);
}
