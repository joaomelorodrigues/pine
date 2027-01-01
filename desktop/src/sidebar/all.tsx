import { ChevronDownIcon, ChevronRightIcon, CircleCheckIcon, EllipsisIcon, LogOutIcon, MessageSquareIcon, MessageSquarePlusIcon, PlusIcon, RadioIcon, SearchIcon, SquareDashedIcon, StarIcon } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Listbox } from "@ui-sdk/react/listbox";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenu, SidebarMenuAction, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { SectionColorPicker } from "@/components/section-color-picker";
import { StatusMark } from "@/components/status-mark";
import { ViewMenuItems } from "@/components/view-menu";
import type { RemoteShareSummary, Zone } from "../api.ts";
import { type ConversationNode, type Entry, FILTER_LABEL, FILTERS, type GroupBy, groupByOptions, sectionStanding, SORT_BY, SORT_LABEL, threaded } from "../lenses.ts";
import { LISTBOX } from "../lists.tsx";
import { store } from "../model.ts";
import { sectionTintStyle, zoneSectionKey } from "../section-colors.ts";
import { shortAgo, shortcut } from "../text.ts";
import { oneAgent, StartWith } from "./add-menu.tsx";
import { AgentSection } from "./agents.tsx";
import { useAnyZoneDragActive, useArchiveDragActive, useArchiveDrop, useDragScroll, useMainListDrop, useNewZoneDrop, usePinDragActive, usePinDrop, useZoneDrop, useZoneReorderStack, type ZoneReorderItem } from "./drag.ts";
import { SIDEBAR_LAYOUTS } from "./header.tsx";
import { ProjectLine } from "./projects.tsx";
import { ConversationRow, ConversationsSkeleton, EntryRows, isLastAtDepth, LensEmpty, REVEAL_ACTION, ROW_ACTION, ROW_SLOT, rowsPick, UNDER_ACTIONS, WideSlot, ZoneAppearance, ZoneId, ZoneLayout } from "./rows.tsx";
import { AgentLabel, LensSection } from "./section.tsx";

/**
 * What the Agents lens starts from its toolbar: a new conversation draft. With one agent shown it is with that agent;
 * with several (or All agents) the button opens a menu of them first (`StartWith`), so no conversation starts with an
 * agent unseen.
 */
export function AllNew() {
	const s = store;
	const folder = s.folderFilter;
	const folderName = folder ? s.projectName(folder) : undefined;
	return (
		<StartWith
			includePeers={!folder}
			render={<SidebarMenuButton data-lens-action="conversation" disabled={s.loadingWorkspace} className="w-8 flex-none" aria-label={folderName ? `New conversation in ${folderName}` : "New conversation"} />}
			label={folderName ? `New conversation in ${folderName} with` : "New conversation with"}
			tooltip={(agent) =>
				folderName
					? (agent ? `New conversation in ${folderName}, with ${agent}` : `New conversation in ${folderName}: pick the agent`)
					: (agent ? `New conversation with ${agent}` : "New conversation: pick the agent")
			}
			kbd={shortcut("⌘T")}
			onPick={(agent) => void s.openDraft({ agent, ...(folder ? { folder } : {}) })}
		>
			<PlusIcon />
		</StartWith>
	);
}

/** The Agents lens: one unified recursive list for every single or combined grouping. */
export function AllBody() {
	const s = store;
	const list = useRef<HTMLDivElement>(null);
	useRevealed(list);
	useProjectReveal(list);
	useDragScroll(list);
	const mainDrop = useMainListDrop();
	if (s.waitingForDaemon || (s.conversations.size === 0 && s.agents.length > 0)) return <SidebarGroup className="gap-1 pt-0"><ConversationsSkeleton /></SidebarGroup>;
	const groups = s.groupBys("all");
	const sole = s.soleAgent();
	const filtered = s.lensView("all").filters.length > 0 || Boolean(s.folderFilter);
	const q = s.searchQuery.trim();
	const searching = q.length > 0;
	const scoped = s.scope.length > 0;
	const openable = sole ?? s.agents.find((a) => a.main) ?? s.agents[0];
	const { empty } = s.lensEmpty();
	const hiddenArchive = !s.folderFilter && !s.showArchive && s.archiveEntries().length > 0;
	const hiddenEphemeral = empty && s.hasHiddenEphemeral();
	const hiddenByRules = empty && s.hasHiddenByRules();
	const nodes = empty ? [] : s.conversationTree();
	const liveRooms = searching ? [] : s.liveRooms();
	return (
		<div ref={list} data-slot="lens-list" data-lens="all" data-group-by={groups.join(",")} data-sidebar-layout={s.sidebarLayout} className="flex min-h-full flex-col">
			{liveRooms.length > 0 ? <LiveRoomsSection rooms={liveRooms} /> : null}
			{empty ? (
				<LensEmpty
					icon={searching ? SearchIcon : MessageSquareIcon}
					title={searching ? "No matches" : "No conversations"}
					actions={
						searching ? (
							<>
								<Button variant="outline" size="sm" data-empty-action="clear-search" onClick={() => s.closeSearch()}>Clear search</Button>
								{filtered ? <Button variant="outline" size="sm" data-empty-action="clear-filters" onClick={() => (s.clearLensFilters("all"), s.setFolderFilter(undefined))}>Clear filters</Button> : null}
								{scoped ? <Button variant="outline" size="sm" data-empty-action="all-agents" onClick={() => s.setScope([])}>All agents</Button> : null}
								{hiddenArchive ? <Button variant="outline" size="sm" data-empty-action="show-archive" onClick={() => s.setShowArchive(true)}>Show Archive</Button> : null}
								{hiddenEphemeral ? <Button variant="outline" size="sm" data-empty-action="show-ephemeral" onClick={() => s.setShowEphemeral(true)}>Show Ephemeral</Button> : null}
								{hiddenByRules ? <Button variant="outline" size="sm" data-empty-action="show-hidden-rules" onClick={() => s.disableAllHideRules()}>Show hidden</Button> : null}
							</>
						) : filtered ? (
							<>
								<Button variant="outline" size="sm" data-empty-action="clear-filters" onClick={() => (s.clearLensFilters("all"), s.setFolderFilter(undefined))}>Clear filters</Button>
								{scoped ? <Button variant="outline" size="sm" data-empty-action="all-agents" onClick={() => s.setScope([])}>All agents</Button> : null}
								{hiddenArchive ? <Button variant="outline" size="sm" data-empty-action="show-archive" onClick={() => s.setShowArchive(true)}>Show Archive</Button> : null}
								{hiddenEphemeral ? <Button variant="outline" size="sm" data-empty-action="show-ephemeral" onClick={() => s.setShowEphemeral(true)}>Show Ephemeral</Button> : null}
								{hiddenByRules ? <Button variant="outline" size="sm" data-empty-action="show-hidden-rules" onClick={() => s.disableAllHideRules()}>Show hidden</Button> : null}
							</>
						) : (
							<>
								<Button size="sm" data-empty-action="new-conversation" onClick={() => void s.newConversation(oneAgent(true)?.id)}><MessageSquarePlusIcon data-icon="inline-start" />New conversation</Button>
								{openable && !s.isPeerTarget(openable.id) ? <Button variant="outline" size="sm" data-empty-action="open-agent" onClick={() => void s.openTab(openable.id, "main")}>Open {openable.id}</Button> : null}
								{scoped && !sole ? <Button variant="outline" size="sm" data-empty-action="all-agents" onClick={() => s.setScope([])}>All agents</Button> : null}
								{hiddenArchive ? <Button variant="outline" size="sm" data-empty-action="show-archive" onClick={() => s.setShowArchive(true)}>Show Archive</Button> : null}
								{hiddenEphemeral ? <Button variant="outline" size="sm" data-empty-action="show-ephemeral" onClick={() => s.setShowEphemeral(true)}>Show Ephemeral</Button> : null}
								{hiddenByRules ? <Button variant="outline" size="sm" data-empty-action="show-hidden-rules" onClick={() => s.disableAllHideRules()}>Show hidden</Button> : null}
							</>
						)
					}
				>
					{searching ? `No conversations match “${q}”.` : filtered ? "None matches the filters." : sole ? `What you say to ${sole.id} shows here, the newest first.` : "What you say to an agent shows here, the newest first."}
				</LensEmpty>
			) : (
				<>
					<ZonesStack />
					<div
						data-slot="main-list-drop"
						{...mainDrop}
						className="flex min-h-20 flex-1 flex-col rounded-lg transition-colors data-[drop]:bg-sidebar-accent/40 data-[drop]:ring-2 data-[drop]:ring-sidebar-ring data-[drop]:ring-inset"
					>
						<ConversationNodes nodes={nodes} depth={0} />
					</div>
				</>
			)}
		</div>
	);
}

/** Scrolls a revealed project into view whenever `showProject()` requested one. */
function useProjectReveal(list: RefObject<HTMLDivElement | null>) {
	const s = store;
	const reveal = s.pendingProjectReveal;
	useEffect(() => {
		if (!reveal) return;
		const folder = s.consumeProjectReveal();
		if (folder) list.current?.querySelector(`[data-folder="${CSS.escape(folder)}"]`)?.scrollIntoView({ block: "nearest" });
	}, [reveal, s]);
}

/**
 * The list scrolls to the conversation the store asked to show (`Store.revealed`: the tab that came to the front), but
 * only where no row of it is in sight: a list that moves when what was asked for is already there is one that jumps.
 * It goes to the row in the list itself where the conversation is also under Pinned.
 */
function useRevealed(list: RefObject<HTMLDivElement | null>) {
	const asked = store.revealed;
	const n = asked?.n;
	useEffect(() => {
		if (!asked) return;
		const show = () => {
			const view = list.current?.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
			if (!list.current || !view) return;
			const frame = view.getBoundingClientRect();
			const inSight = (row: HTMLElement) => {
				const at = row.getBoundingClientRect();
				return at.height > 0 && at.top >= frame.top && at.bottom <= frame.bottom;
			};
			if ("liveShareId" in asked) {
				const row = list.current.querySelector<HTMLElement>(`[data-live-share="${CSS.escape(asked.liveShareId)}"]`);
				if (!row) return;
				const section = row.closest<HTMLElement>("[data-slot=live-rooms-section]");
				if (!inSight(row)) {
					row.scrollIntoView({ block: "center" });
				} else if (section) {
					const secRect = section.getBoundingClientRect();
					if (secRect.top < frame.top && secRect.height <= frame.height) section.scrollIntoView({ block: "start" });
				}
				return;
			}
			const rows = [...list.current.querySelectorAll<HTMLElement>(`[data-agent="${CSS.escape(asked.agent)}"][data-session="${CSS.escape(asked.session)}"]`)];
			// To the middle of the list: at its edge the row would be under the fade.
			if (rows.length && !rows.some(inSight)) rows[rows.length - 1].scrollIntoView({ block: "center" });
		};
		// Once now, and once more when what was unfolded for it has opened to its height.
		const frame = requestAnimationFrame(show);
		const later = setTimeout(show, 300);
		return () => (cancelAnimationFrame(frame), clearTimeout(later));
		// Asked for again, the same conversation is shown again: the count says so.
	}, [n]);
}

/** Shared well class for Pinned, Archive, and custom zones during pointer-based reordering (matches ViewMenu). */
const zoneWellClass = (reorder: ZoneReorderItem) =>
	cn(
		"p-0.5",
		reorder.isDragging && "z-10 shadow-sm ring-1 ring-border",
		reorder.stackDragging && !reorder.isDragging && "pointer-events-none motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out",
	);

const zoneHeaderClass = (canReorder: boolean, reorder: ZoneReorderItem) =>
	cn(
		"group/menu-item relative flex items-center",
		canReorder && "cursor-grab touch-none",
		(reorder.isHolding || reorder.isDragging) && "cursor-grabbing",
	);

/** Zone `⋯` menu: combines per-zone Group by / Sort by / Show / Layout + Global defaults with the zone's own actions (including independent Only show in zone). */
function ZoneMoreMenu({
	zoneId,
	title,
	tip,
	open,
	onOpenChange,
	actionAttr,
	children,
}: {
	zoneId: string;
	title: string;
	tip: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	actionAttr: { "data-pinned-action"?: string; "data-archive-action"?: string; "data-zone-action"?: string };
	children: ReactNode;
}) {
	const s = store;
	const sort = s.zoneSort(zoneId);
	return (
		<DropdownMenu open={open} onOpenChange={onOpenChange}>
			<HoverTooltip>
				<TooltipTrigger
					render={
						<DropdownMenuTrigger
							render={
								<SidebarMenuAction
									{...actionAttr}
									showOnHover
									className={cn(ROW_ACTION, REVEAL_ACTION, open && "pointer-events-auto! opacity-100!")}
									aria-label={`More for ${title}`}
									onPointerDown={(e) => e.stopPropagation()}
									onKeyDown={(e) => e.stopPropagation()}
								/>
							}
						/>
					}
				>
					<EllipsisIcon />
				</TooltipTrigger>
				<TooltipContent>{tip}</TooltipContent>
			</HoverTooltip>
			<DropdownMenuContent align="end" className="w-fit min-w-56">
				<ViewMenuItems
					groups={groupByOptions("all", s.scope)}
					group={s.zoneGroupBys(zoneId).filter((g): g is Exclude<GroupBy, "none"> => g !== "none")}
					onToggleGroup={(g) => s.toggleZoneGroupBy(zoneId, g)}
					onReorderGroup={(next) => s.setZoneGroupBy(zoneId, next)}
					sort={{
						options: SORT_BY.map((by) => ({ value: by, label: SORT_LABEL[by] })),
						by: sort.by,
						up: sort.up,
						onToggleBy: (by) => s.toggleZoneSortBy(zoneId, by),
						onReorderBy: (next) => s.setZoneSortBy(zoneId, next),
						onUp: (up) => s.setZoneSortUp(zoneId, up),
					}}
					filters={FILTERS.all.map((f) => ({ value: f, label: FILTER_LABEL[f] }))}
					active={s.zoneFilters(zoneId)}
					count={() => s.zoneFilterCounts(zoneId)}
					onToggle={(f) => s.toggleZoneFilter(zoneId, f)}
					layout={{
						options: SIDEBAR_LAYOUTS,
						value: s.zoneLayout(zoneId),
						onChange: (next) => s.setZoneLayout(zoneId, next),
					}}
					globalDefaults={{
						checked: s.zoneUsesGlobal(zoneId),
						onChange: (checked) => s.setZoneGlobalDefaults(zoneId, checked),
					}}
				/>
				<DropdownMenuSeparator />
				{children}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Renders a zone's conversations using global sidebar view settings by default, or that zone's own settings when Global defaults is off. */
function ZoneBody({
	zoneId,
	sectionKey,
	kind,
	entries,
}: {
	zoneId: string;
	sectionKey: string;
	kind: "pinned" | "custom" | "archive";
	entries: Entry[];
}) {
	const s = store;
	const nodes = s.zoneTree(zoneId, sectionKey, entries);
	return (
		<ZoneAppearance.Provider value={kind}>
			<ZoneId.Provider value={zoneId}>
				<ZoneLayout.Provider value={s.zoneLayout(zoneId)}>
					<WideSlot value={false}>
						<ConversationNodes nodes={nodes} depth={0} inZone />
					</WideSlot>
				</ZoneLayout.Provider>
			</ZoneId.Provider>
		</ZoneAppearance.Provider>
	);
}

/**
 * Empty zone revealed while dragging conversations: same left-aligned recessed well as a collapsed zone,
 * softened by opacity alone via `[data-drag-reveal]` until dragged over.
 */
function EmptyZoneDropWell({
	section,
	zoneId,
	kind,
	color,
	icon,
	label,
	labelSlot,
	labelClassName,
	count = 0,
	drop,
}: {
	section: string;
	zoneId?: string;
	kind?: "archive";
	color?: string;
	icon: ReactNode;
	label: string;
	labelSlot: string;
	labelClassName?: string;
	count?: number;
	drop: ReturnType<typeof usePinDrop>;
}) {
	return (
		<SidebarGroup
			data-slot="pinned-zone"
			data-section={section}
			data-zone-id={zoneId}
			data-zone-kind={kind}
			data-section-tinted={color ? "" : undefined}
			data-empty={count === 0 ? "" : undefined}
			data-drag-reveal=""
			style={sectionTintStyle(color)}
			{...drop}
			className="p-0.5"
		>
			<div className="relative flex items-center">
				<SidebarGroupLabel className={cn("w-full gap-2 px-2 pr-8 text-left", labelClassName ?? "text-sidebar-section")}>
					<span data-slot="row-slot" className={ROW_SLOT}>{icon}</span>
					<span className="flex min-w-0 flex-1 items-center gap-1.5 [&_svg]:size-4 [&_svg]:shrink-0">
						<span data-slot={labelSlot} className="truncate">{label}</span>
					</span>
				</SidebarGroupLabel>
				<SidebarMenuBadge className="top-1.5 right-1.5 text-faint">{count}</SidebarMenuBadge>
			</div>
		</SidebarGroup>
	);
}

/**
 * What is pinned, above the list in every grouping: a recessed collapsible drop well holding the pinned conversations
 * of the agents shown. By default (`pinnedOnlyHere` off) they stay in the list below as well; toggling "Only show in
 * zone" in its menu hides them from the list below. When nothing is pinned yet, the well stays hidden at rest and
 * appears during a drag of an unpinned conversation so it can be dropped straight in.
 */
function Pinned({ canReorder = false, reorder, dragOnly = false }: { canReorder?: boolean; reorder: ZoneReorderItem; dragOnly?: boolean }) {
	const s = store;
	const entries = s.pinnedEntries();
	const searching = s.isSearching();
	const keepEmpty = !entries.length && !s.zoneUsesGlobal("pinned") && s.zoneFilters("pinned").length > 0 && !searching && s.zoneRawEntries("pinned").length > 0;
	const drop = usePinDrop();
	const pinDrag = usePinDragActive();
	const color = s.sectionColor("pinned");
	const [menuOpen, setMenuOpen] = useState(false);
	const [coloring, setColoring] = useState(false);
	if (dragOnly || (!entries.length && !keepEmpty)) {
		if (!pinDrag) return null;
		return (
			<EmptyZoneDropWell
				section="pinned"
				color={color}
				icon={<StarIcon className="size-3! fill-current stroke-none text-warn" />}
				label="Pinned"
				labelSlot="pinned-label"
				count={entries.length}
				drop={drop}
			/>
		);
	}
	const empty = entries.length === 0;
	const open = !empty && (searching || s.sectionOpen("pinned"));
	const mark = sectionStanding(s.entriesStanding(entries), open);
	const wellProps = {
		ref: reorder.ref,
		"data-slot": "pinned-zone",
		"data-section": "pinned",
		"data-zone-reorder": "pinned",
		"data-sidebar-layout": s.zoneLayout("pinned"),
		"data-section-tinted": color ? "" : undefined,
		"data-dragging": reorder.isDragging ? "" : undefined,
		style: { ...sectionTintStyle(color), ...reorder.wellStyle },
		...drop,
		className: zoneWellClass(reorder),
	};
	const header = (
		<div
			className={zoneHeaderClass(canReorder, reorder)}
			{...reorder.headerProps}
			onContextMenu={(e) => {
				if (!e.currentTarget.contains(e.target as Node)) return;
				e.preventDefault();
				setMenuOpen(true);
			}}
		>
			<SectionColorPicker
				label="Pinned"
				color={color}
				open={coloring}
				onOpenChange={setColoring}
				onChange={(next) => s.setSectionColor("pinned", next)}
				trigger={<span aria-hidden tabIndex={-1} className="pointer-events-none absolute top-1 left-2 size-6" />}
			/>
			<SidebarGroupLabel
				render={searching || empty ? undefined : <CollapsibleTrigger />}
				className={cn(
					"w-full gap-2 px-2 pr-8 text-left text-sidebar-section",
					!searching && !empty && "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
				)}
			>
				<span data-slot="row-slot" className={ROW_SLOT}><StarIcon className="size-3! fill-current stroke-none text-warn" /></span>
				<span className="flex min-w-0 flex-1 items-center gap-1.5 [&_svg]:size-4 [&_svg]:shrink-0">
					<span data-slot="pinned-label" className="truncate">Pinned</span>
					{!searching && !empty && (open ? <ChevronDownIcon className="text-faint" /> : <ChevronRightIcon className="text-faint" />)}
					{open && mark ? <StatusMark standing={mark} /> : null}
				</span>
			</SidebarGroupLabel>
			{!open ? (
				<SidebarMenuBadge className={cn("top-1.5 right-1.5 gap-1.5 text-faint", UNDER_ACTIONS, menuOpen && "invisible")}>
					{mark ? <StatusMark standing={mark} /> : null}
					<span>{entries.length}</span>
				</SidebarMenuBadge>
			) : null}
			<ZoneMoreMenu
				zoneId="pinned"
				title="Pinned"
				tip="Display options, only show in zone, or color Pinned"
				open={menuOpen}
				onOpenChange={setMenuOpen}
				actionAttr={{ "data-pinned-action": "more" }}
			>
				<DropdownMenuGroup>
					<DropdownMenuCheckboxItem
						closeOnClick={false}
						checked={s.pinnedOnlyHere}
						onCheckedChange={(checked) => s.setPinnedOnlyHere(Boolean(checked))}
						data-view-toggle="only-here"
					>
						Only show in zone
					</DropdownMenuCheckboxItem>
					<DropdownMenuItem onClick={() => (setMenuOpen(false), requestAnimationFrame(() => setColoring(true)))}>
						Color…
					</DropdownMenuItem>
				</DropdownMenuGroup>
			</ZoneMoreMenu>
		</div>
	);
	if (empty) {
		return (
			<SidebarGroup {...wellProps} data-empty="">
				{header}
			</SidebarGroup>
		);
	}
	const container = <SidebarGroup {...wellProps} data-state={open ? "open" : "closed"} />;
	return (
		<Collapsible open={open} onOpenChange={() => !searching && s.toggleSection("pinned")} render={container}>
			{header}
			<CollapsibleContent>
				<SidebarGroupContent className="flex flex-col gap-0.5 pt-0.5">
					<ZoneBody zoneId="pinned" sectionKey="pinned" kind="pinned" entries={entries} />
				</SidebarGroupContent>
			</CollapsibleContent>
		</Collapsible>
	);
}

/**
 * Built-in Archive zone: hidden at rest when empty or when `showArchive` is off, revealed as a translucent Archive drop
 * well (with a green check icon and green drag-over ring) during drags of unarchived conversations. When `showArchive`
 * is on and populated, sits as a calm subdued gray collapsible well with a green check icon; its conversations are hidden
 * from the main list and auto-cleaned after `cleanup.archiveDays` (default 7 days).
 */
function Archive({ canReorder = false, reorder, dragOnly = false }: { canReorder?: boolean; reorder: ZoneReorderItem; dragOnly?: boolean }) {
	const s = store;
	const entries = s.archiveEntries();
	const searching = s.isSearching();
	const keepEmpty = !entries.length && !s.zoneUsesGlobal("archive") && s.zoneFilters("archive").length > 0 && !searching && s.zoneRawEntries("archive").length > 0;
	const drop = useArchiveDrop();
	const archiveDrag = useArchiveDragActive();
	const color = s.sectionColor("archive");
	const [menuOpen, setMenuOpen] = useState(false);
	const [coloring, setColoring] = useState(false);
	if (dragOnly || !s.showArchive || (!entries.length && !keepEmpty)) {
		if (!archiveDrag) return null;
		return (
			<EmptyZoneDropWell
				section="archive"
				kind="archive"
				color={color}
				icon={<CircleCheckIcon data-slot="archive-icon" className="size-3.5!" />}
				label="Archive"
				labelSlot="archive-label"
				labelClassName="text-faint"
				count={entries.length}
				drop={drop}
			/>
		);
	}
	const empty = entries.length === 0;
	const open = !empty && (searching || s.sectionOpen("archive"));
	const mark = sectionStanding(s.entriesStanding(entries), open);
	const wellProps = {
		ref: reorder.ref,
		"data-slot": "pinned-zone",
		"data-zone-kind": "archive",
		"data-section": "archive",
		"data-zone-reorder": "archive",
		"data-sidebar-layout": s.zoneLayout("archive"),
		"data-section-tinted": color ? "" : undefined,
		"data-dragging": reorder.isDragging ? "" : undefined,
		style: { ...sectionTintStyle(color), ...reorder.wellStyle },
		...drop,
		className: zoneWellClass(reorder),
	};
	const header = (
		<div
			className={zoneHeaderClass(canReorder, reorder)}
			{...reorder.headerProps}
			onContextMenu={(e) => {
				if (!e.currentTarget.contains(e.target as Node)) return;
				e.preventDefault();
				setMenuOpen(true);
			}}
		>
			<SectionColorPicker
				label="Archive"
				color={color}
				open={coloring}
				onOpenChange={setColoring}
				onChange={(next) => s.setSectionColor("archive", next)}
				trigger={<span aria-hidden tabIndex={-1} className="pointer-events-none absolute top-1 left-2 size-6" />}
			/>
			<SidebarGroupLabel
				render={searching || empty ? undefined : <CollapsibleTrigger />}
				className={cn(
					"w-full gap-2 px-2 pr-8 text-left text-faint",
					!searching && !empty && "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
				)}
			>
				<span data-slot="row-slot" className={ROW_SLOT}><CircleCheckIcon data-slot="archive-icon" className="size-3.5!" /></span>
				<span className="flex min-w-0 flex-1 items-center gap-1.5 [&_svg]:size-4 [&_svg]:shrink-0">
					<span data-slot="archive-label" className="truncate">Archive</span>
					{!searching && !empty && (open ? <ChevronDownIcon className="text-faint" /> : <ChevronRightIcon className="text-faint" />)}
					{open && mark ? <StatusMark standing={mark} /> : null}
				</span>
			</SidebarGroupLabel>
			{!open ? (
				<SidebarMenuBadge className={cn("top-1.5 right-1.5 gap-1.5 text-faint", UNDER_ACTIONS, menuOpen && "invisible")}>
					{mark ? <StatusMark standing={mark} /> : null}
					<span>{entries.length}</span>
				</SidebarMenuBadge>
			) : null}
			<ZoneMoreMenu
				zoneId="archive"
				title="Archive"
				tip="Display options, color, or empty Archive"
				open={menuOpen}
				onOpenChange={setMenuOpen}
				actionAttr={{ "data-archive-action": "more" }}
			>
				<DropdownMenuGroup>
					<DropdownMenuItem onClick={() => (setMenuOpen(false), requestAnimationFrame(() => setColoring(true)))}>
						Color…
					</DropdownMenuItem>
				</DropdownMenuGroup>
				<DropdownMenuSeparator />
				<DropdownMenuGroup>
					<DropdownMenuItem variant="destructive" onClick={() => void s.emptyArchive()}>
						Empty Archive…
					</DropdownMenuItem>
				</DropdownMenuGroup>
			</ZoneMoreMenu>
		</div>
	);
	if (empty) {
		return (
			<SidebarGroup {...wellProps} data-empty="">
				{header}
			</SidebarGroup>
		);
	}
	const container = <SidebarGroup {...wellProps} data-state={open ? "open" : "closed"} />;
	return (
		<Collapsible open={open} onOpenChange={() => !searching && s.toggleSection("archive")} render={container}>
			{header}
			<CollapsibleContent>
				<SidebarGroupContent className="flex flex-col gap-0.5 pt-0.5">
					<ZoneBody zoneId="archive" sectionKey="archive" kind="archive" entries={entries} />
				</SidebarGroupContent>
			</CollapsibleContent>
		</Collapsible>
	);
}

/** Built-in Pinned and Archive wells, user-created custom zones (all pointer-reorderable together), and the ephemeral "+ New zone" drop target during drags. */
function ZonesStack() {
	const s = store;
	const stackRef = useRef<HTMLDivElement>(null);
	const prevHeight = useRef(0);
	const activeDrag = useAnyZoneDragActive();
	const pinDrag = usePinDragActive();
	const archiveDrag = useArchiveDragActive();
	const searching = s.isSearching();
	const folderScoped = Boolean(s.folderFilter);
	const pinnedVisible = !folderScoped && (s.pinnedEntries().length > 0 || (!s.zoneUsesGlobal("pinned") && s.zoneFilters("pinned").length > 0 && !searching && s.zoneRawEntries("pinned").length > 0));
	const archiveVisible = !folderScoped && s.showArchive && (s.archiveEntries().length > 0 || (!s.zoneUsesGlobal("archive") && s.zoneFilters("archive").length > 0 && !searching && s.zoneRawEntries("archive").length > 0));
	const visible = folderScoped ? [] : s.visibleZones();
	const byId = new Map(visible.map((z) => [z.id, z]));
	const allById = new Map(s.zones.map((z) => [z.id, z]));
	const order = s.zoneOrder();
	const shown = folderScoped
		? order.filter((id) => (id === "pinned" ? pinDrag : id === "archive" ? archiveDrag : false))
		: order.filter((id) => (id === "pinned" ? pinnedVisible || pinDrag : id === "archive" ? archiveVisible || archiveDrag : byId.has(id) || (activeDrag && allById.has(id))));
	const reorderableIds = folderScoped ? [] : order.filter((id) => (id === "pinned" ? pinnedVisible : id === "archive" ? archiveVisible : byId.has(id)));
	const reorderFor = useZoneReorderStack(reorderableIds);
	const canReorder = reorderableIds.length > 1;
	// Keep scrolled rows anchored in place when drag-only drop targets mount/unmount above them.
	useLayoutEffect(() => {
		const el = stackRef.current;
		if (!el) return;
		const next = el.offsetHeight;
		const prev = prevHeight.current;
		prevHeight.current = next;
		const delta = next - prev;
		if (!delta) return;
		const view = el.closest<HTMLElement>("[data-slot=scroll-area-viewport]");
		if (view && view.scrollTop > 0) view.scrollTop += delta;
	}, [activeDrag, pinDrag, archiveDrag, shown.length]);
	return (
		<div ref={stackRef} data-slot="zones-stack" className="flex flex-col gap-1.5 px-1.5 pt-0.5 pb-2 empty:hidden">
			{shown.map((id) =>
				id === "pinned" ? (
					<Pinned key="pinned" canReorder={canReorder} reorder={reorderFor("pinned")} dragOnly={folderScoped} />
				) : id === "archive" ? (
					<Archive key="archive" canReorder={canReorder} reorder={reorderFor("archive")} dragOnly={folderScoped} />
				) : (
					<CustomZone key={id} zone={allById.get(id)!} canReorder={canReorder} reorderFor={reorderFor} />
				),
			)}
			{folderScoped ? null : <NewZoneDropSlot />}
		</div>
	);
}

/** Custom zone leading mark: its explicit emoji icon, or the default dashed square. */
function ZoneIcon({ emoji }: { emoji?: string }) {
	return emoji
		? <span data-slot="zone-emoji" className="shrink-0 text-sm leading-none">{emoji}</span>
		: <SquareDashedIcon className="size-3.5! shrink-0 text-faint" />;
}

/** Inline input for renaming a custom zone in place (double-click on header or Rename… from its menu). */
function ZoneNameInput({ name, icon, onDone }: { name: string; icon?: string; onDone: (to: string | undefined) => void }) {
	const [value, setValue] = useState(name);
	const ended = useRef(false);
	const finish = (keep: boolean) => {
		if (ended.current) return;
		ended.current = true;
		const to = value.trim();
		onDone(keep && to && to !== name ? to : undefined);
	};
	return (
		<div className="flex h-8 w-full items-center gap-2 px-2">
			<span data-slot="row-slot" className={ROW_SLOT}><ZoneIcon emoji={icon} /></span>
			<Input
				autoFocus
				data-field="rename-zone"
				aria-label={`New name for ${name}`}
				className="h-6 min-w-0 flex-1 px-1.5 text-xs"
				value={value}
				onFocus={(e) => e.currentTarget.select()}
				onChange={(e) => setValue(e.target.value)}
				onClick={(e) => e.stopPropagation()}
				onDoubleClick={(e) => e.stopPropagation()}
				onPointerDown={(e) => e.stopPropagation()}
				onKeyDown={(e) => {
					e.stopPropagation();
					if (e.nativeEvent.isComposing) return;
					if (e.key === "Enter") (e.preventDefault(), finish(true));
					if (e.key === "Escape") (e.preventDefault(), finish(false));
				}}
				onBlur={() => finish(true)}
			/>
		</div>
	);
}

/**
 * A user-created cross-agent zone generalizing Pinned: same recessed drop well, defaulting to `onlyHere: true` so
 * folding it parks its conversations out of the main list below.
 */
function CustomZone({ zone, canReorder = false, reorderFor }: { zone: Zone; canReorder?: boolean; reorderFor: (id: string, opts?: { disabled?: boolean }) => ZoneReorderItem }) {
	const s = store;
	const entries = s.zoneEntries(zone.id);
	const empty = entries.length === 0;
	const searching = s.isSearching();
	const keepEmpty = empty && !s.zoneUsesGlobal(zone.id) && s.zoneFilters(zone.id).length > 0 && !searching && s.zoneRawEntries(zone.id).length > 0;
	const activeDrag = useAnyZoneDragActive();
	const open = !empty && (searching || s.sectionOpen(`zone:${zone.id}`));
	const colorKey = zoneSectionKey(zone.id);
	const color = s.sectionColor(colorKey);
	const [menuOpen, setMenuOpen] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [coloring, setColoring] = useState(false);
	const drop = useZoneDrop(zone.id);
	const mark = sectionStanding(s.entriesStanding(entries), open);
	const reorder = reorderFor(zone.id, { disabled: renaming });

	if (empty && !keepEmpty) {
		if (!activeDrag) return null;
		return (
			<EmptyZoneDropWell
				section={`zone:${zone.id}`}
				zoneId={zone.id}
				color={color}
				icon={<ZoneIcon emoji={zone.icon} />}
				label={zone.name}
				labelSlot="zone-label"
				drop={drop}
			/>
		);
	}

	const wellProps = {
		ref: reorder.ref,
		"data-slot": "pinned-zone",
		"data-section": `zone:${zone.id}`,
		"data-zone-id": zone.id,
		"data-zone-reorder": zone.id,
		"data-sidebar-layout": s.zoneLayout(zone.id),
		"data-section-tinted": color ? "" : undefined,
		"data-dragging": reorder.isDragging ? "" : undefined,
		style: { ...sectionTintStyle(color), ...reorder.wellStyle },
		...drop,
		className: zoneWellClass(reorder),
	};

	const header = (
		<div
			className={zoneHeaderClass(!renaming && canReorder, reorder)}
			{...reorder.headerProps}
			onContextMenu={(e) => {
				if (!e.currentTarget.contains(e.target as Node)) return;
				e.preventDefault();
				setMenuOpen(true);
			}}
		>
			<SectionColorPicker
				label={zone.name}
				color={color}
				icon={zone.icon}
				open={coloring}
				onOpenChange={setColoring}
				onChange={(next) => s.setSectionColor(colorKey, next)}
				onIcon={(next) => void s.setZoneIcon(zone.id, next)}
				trigger={<span aria-hidden tabIndex={-1} className="pointer-events-none absolute top-1 left-2 size-6" />}
			/>
			{renaming ? (
				<ZoneNameInput
					name={zone.name}
					icon={zone.icon}
					onDone={(to) => {
						setRenaming(false);
						if (to) void s.renameZone(zone.id, to);
					}}
				/>
			) : (
				<>
					<SidebarGroupLabel
						render={searching || empty ? undefined : <CollapsibleTrigger />}
						onDoubleClick={(e) => {
							e.stopPropagation();
							setRenaming(true);
						}}
						className={cn(
							"w-full gap-2 px-2 pr-8 text-left text-sidebar-section",
							!searching && !empty && "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
						)}
					>
						<span data-slot="row-slot" className={ROW_SLOT}><ZoneIcon emoji={zone.icon} /></span>
						<span className="flex min-w-0 flex-1 items-center gap-1.5 [&_svg]:size-4 [&_svg]:shrink-0">
							<span data-slot="zone-label" className="truncate">{zone.name}</span>
							{!searching && !empty && (open ? <ChevronDownIcon className="text-faint" /> : <ChevronRightIcon className="text-faint" />)}
							{open && mark ? <StatusMark standing={mark} /> : null}
						</span>
					</SidebarGroupLabel>
					{!open ? (
						<SidebarMenuBadge className={cn("top-1.5 right-1.5 gap-1.5 text-faint", UNDER_ACTIONS, menuOpen && "invisible")}>
							{mark ? <StatusMark standing={mark} /> : null}
							<span>{entries.length}</span>
						</SidebarMenuBadge>
					) : null}
					<ZoneMoreMenu
						zoneId={zone.id}
						title={zone.name}
						tip={`Display options, rename, style or remove ${zone.name}`}
						open={menuOpen}
						onOpenChange={setMenuOpen}
						actionAttr={{ "data-zone-action": "more" }}
					>
						<DropdownMenuGroup>
							<DropdownMenuCheckboxItem
								closeOnClick={false}
								checked={zone.onlyHere}
								onCheckedChange={(checked) => void s.setZoneOnlyHere(zone.id, Boolean(checked))}
								data-view-toggle="only-here"
							>
								Only show in zone
							</DropdownMenuCheckboxItem>
							<DropdownMenuItem onClick={() => (setMenuOpen(false), requestAnimationFrame(() => setRenaming(true)))}>
								Rename…
							</DropdownMenuItem>
							<DropdownMenuItem onClick={() => (setMenuOpen(false), requestAnimationFrame(() => setColoring(true)))}>
								Style…
							</DropdownMenuItem>
						</DropdownMenuGroup>
						<DropdownMenuSeparator />
						<DropdownMenuGroup>
							<DropdownMenuItem variant="destructive" onClick={() => void s.removeZone(zone.id)}>
								Remove Zone
							</DropdownMenuItem>
						</DropdownMenuGroup>
					</ZoneMoreMenu>
				</>
			)}
		</div>
	);

	if (empty) {
		return (
			<SidebarGroup {...wellProps} data-empty="">
				{header}
			</SidebarGroup>
		);
	}

	const container = <SidebarGroup {...wellProps} data-state={open ? "open" : "closed"} />;

	return (
		<Collapsible open={open} onOpenChange={() => !searching && s.toggleSection(`zone:${zone.id}`)} render={container}>
			{header}
			<CollapsibleContent>
				<SidebarGroupContent className="flex flex-col gap-0.5 pt-0.5">
					<ZoneBody zoneId={zone.id} sectionKey={`zone:${zone.id}`} kind="custom" entries={entries} />
				</SidebarGroupContent>
			</CollapsibleContent>
		</Collapsible>
	);
}

/** Ephemeral drop target shown below existing zones while dragging conversations: drops create an auto-named zone immediately. */
function NewZoneDropSlot() {
	const active = useAnyZoneDragActive();
	const drop = useNewZoneDrop();
	if (!active) return null;
	return (
		<div
			data-section="new-zone"
			{...drop}
			className="flex items-center justify-center gap-1.5 rounded-lg bg-muted px-3 py-2.5 text-xs font-medium text-muted-foreground transition-colors data-[drop]:bg-sidebar-accent data-[drop]:text-foreground data-[drop]:ring-2 data-[drop]:ring-sidebar-ring data-[drop]:ring-inset"
		>
			<PlusIcon className="size-3.5! shrink-0" />
			<span>New zone</span>
		</div>
	);
}

/** Threaded conversation rows for a single agent inside a zone's `AgentSection`. */
function AgentEntryRows({ agent, entries }: { agent: string; entries: Entry[] }) {
	const rows = threaded(entries.map((e) => e.c));
	return (
		<Listbox aria-label={`Conversations with ${agent}`} className="outline-none" {...LISTBOX} {...rowsPick()} render={<SidebarMenu />}>
			{rows.map(({ c, depth }, i) => <ConversationRow key={c.session} agent={agent} c={c} depth={depth} last={isLastAtDepth(rows, i)} hasChild={(rows[i + 1]?.depth ?? 0) > depth} />)}
		</Listbox>
	);
}

interface NodeContext {
	agent?: string;
	folder?: string;
}

/** Unified recursive renderer for every conversation grouping level (single or combined), shared verbatim by the main list and zones. */
function ConversationNodes({ nodes, depth, ctx = {}, inZone = false }: { nodes: ConversationNode[]; depth: number; ctx?: NodeContext; inZone?: boolean }) {
	const s = store;
	const filtered = s.lensView("all").filters.length > 0 || Boolean(s.folderFilter);
	const searching = s.isSearching();
	const nested = depth > 0;
	const zoneRoot = inZone && depth === 0;
	const hasProjects = nodes.some((n) => n.kind === "folder" && Boolean(n.project));
	const childNodes = (node: ConversationNode, next: NodeContext = ctx) =>
		node.children?.length ? <ConversationNodes nodes={node.children} depth={depth + 1} ctx={next} inZone={inZone} /> : undefined;
	const bodyOf = (node: ConversationNode, ariaLabel: string, next: NodeContext = ctx) =>
		childNodes(node, next) ?? <EntryRows label={ariaLabel} entries={node.entries} showAgent={!s.soleAgent() && !next.agent} />;

	if (!nodes.length) return null;

	// Top-level agent and folder lists reuse the exact same AgentSection and ProjectLine (with rails) in both the main list and zones.
	if (!nested && nodes[0].kind === "agent") {
		const content = nodes.map((node) => {
			if (node.kind !== "agent") return null;
			const a = s.sidebarAgent(node.agent);
			if (!a) return null;
			const children = childNodes(node, { ...ctx, agent: node.agent }) ?? (inZone ? <AgentEntryRows agent={node.agent} entries={node.entries} /> : undefined);
			return (
				<AgentSection key={node.key} sectionKey={inZone ? node.key : undefined} inZone={inZone} a={a} sessions={inZone || filtered || searching || !s.showEphemeral || s.hasActiveHideRules() ? node.entries.map((e) => e.c.session) : undefined}>
					{children}
				</AgentSection>
			);
		});
		return inZone ? <div className="flex flex-col gap-2">{content}</div> : <SidebarGroup className="gap-2 pt-0">{content}</SidebarGroup>;
	}
	if (!nested && nodes[0].kind === "folder") {
		const projects = nodes.filter((n): n is Extract<ConversationNode, { kind: "folder" }> => n.kind === "folder" && Boolean(n.project));
		const loose = nodes.find((n): n is Extract<ConversationNode, { kind: "folder" }> => n.kind === "folder" && !n.project);
		const ephemeral = nodes.find((n): n is Extract<ConversationNode, { kind: "ephemeral" }> => n.kind === "ephemeral");
		const projectItems = projects.map((node) => (
			<ProjectLine key={node.key} project={node.project!} sectionKey={node.key} agent={ctx.agent}>
				{childNodes(node, { ...ctx, folder: node.project!.folder })}
			</ProjectLine>
		));
		return (
			<div className="flex flex-col">
				{projects.length ? (
					inZone ? (
						<div data-slot="lens-section" data-section="folders" className="flex flex-col gap-2">{projectItems}</div>
					) : (
						<SidebarGroup data-slot="lens-section" data-section="folders" className="gap-2 pt-0">{projectItems}</SidebarGroup>
					)
				) : null}
				{loose ? (
					<LensSection inZone={zoneRoot} name={loose.key} label={projects.length ? "No folder" : undefined} standing={s.entriesStanding(loose.entries)}>
						{bodyOf(loose, projects.length ? "Conversations that work in no folder" : "Conversations")}
					</LensSection>
				) : null}
				{ephemeral ? (
					<LensSection inZone={zoneRoot} name={ephemeral.key} label="Ephemeral" standing={s.entriesStanding(ephemeral.entries)}>
						<EntryRows label="Ephemeral conversations" entries={ephemeral.entries} showAgent={!s.soleAgent() && !ctx.agent} />
					</LensSection>
				) : null}
			</div>
		);
	}

	return (
		<div className={nested ? "flex flex-col gap-1" : "flex flex-col"}>
			{nodes.map((node) => {
				if (node.kind === "none") {
					if (zoneRoot) return <EntryRows key={node.key} label="Conversations" entries={node.entries} showAgent={!s.soleAgent() && !ctx.agent} />;
					return (
						<LensSection key={node.key} name={node.key}>
							<EntryRows label="Conversations" entries={node.entries} showAgent={!s.soleAgent() && !ctx.agent} />
						</LensSection>
					);
				}
				if (node.kind === "ephemeral") {
					return (
						<LensSection key={node.key} nested={nested} inZone={zoneRoot} name={node.key} label="Ephemeral" standing={s.entriesStanding(node.entries)}>
							<EntryRows label="Ephemeral conversations" entries={node.entries} showAgent={!s.soleAgent() && !ctx.agent} />
						</LensSection>
					);
				}
				if (node.kind === "folder") {
					if (node.project) {
						return (
							<ProjectLine key={node.key} project={node.project} sectionKey={node.key} agent={ctx.agent}>
								{childNodes(node, { ...ctx, folder: node.project.folder })}
							</ProjectLine>
						);
					}
					if (zoneRoot && !hasProjects) {
						return <div key={node.key}>{bodyOf(node, "Conversations", ctx)}</div>;
					}
					return (
						<LensSection key={node.key} nested={nested} inZone={zoneRoot} name={node.key} label={hasProjects ? "No folder" : undefined} standing={s.entriesStanding(node.entries)}>
							{bodyOf(node, hasProjects ? "Conversations that work in no folder" : "Conversations")}
						</LensSection>
					);
				}
				if (node.kind === "agent") {
					return (
						<LensSection key={node.key} nested={nested} inZone={zoneRoot} name={node.key} agent={node.agent} folder={ctx.folder} label={<AgentLabel id={node.agent} status={s.entriesTileStatus(node.entries)} />} standing={s.entriesStanding(node.entries)} statusSessions={node.entries.map((e) => e.c.session)}>
							{bodyOf(node, `Conversations with ${node.agent}`, { ...ctx, agent: node.agent })}
						</LensSection>
					);
				}
				return (
					<LensSection key={node.key} nested={nested} inZone={zoneRoot} name={node.key} label={node.label} standing={s.entriesStanding(node.entries)}>
						{bodyOf(node, `Conversations, ${node.label.toLowerCase()}`)}
					</LensSection>
				);
			})}
		</div>
	);
}

/** Dedicated sidebar group for live P2P conversations shared with this Pine (completely separate from local agents). */
function LiveRoomsSection({ rooms }: { rooms: RemoteShareSummary[] }) {
	const s = store;
	const activeId = s.active?.kind === "live-share" ? (s.active.liveShareId ?? s.active.session) : undefined;
	const [leaving, setLeaving] = useState<RemoteShareSummary | undefined>(undefined);
	return (
		<SidebarGroup data-slot="live-rooms-section" className="pb-1">
			<SidebarGroupLabel className="gap-1.5 text-xs font-medium text-muted-foreground">
				<RadioIcon className="size-3.5 text-info" />
				<span>Live · Shared with you</span>
			</SidebarGroupLabel>
			<SidebarGroupContent>
				<SidebarMenu>
					{rooms.map((r) => {
						const active = activeId === r.id;
						const roleText = r.role === "collaborator" ? "Collab" : r.role === "chat" ? "Chat" : "Read";
						return (
							<SidebarMenuItem key={r.id} data-live-share={r.id}>
								<SidebarMenuButton
									isActive={active}
									className="h-auto py-1.5"
									onClick={() => void s.openLiveShareFromSidebar(r.id)}
								>
									<span
										className={cn(
											"size-2 shrink-0 rounded-full",
											r.revoked ? "bg-destructive/60" : r.online ? "bg-add" : "bg-muted-foreground/40",
										)}
										aria-hidden="true"
									/>
									<div className="flex min-w-0 flex-1 flex-col">
										<span className="truncate text-sm font-medium leading-tight">{r.title}</span>
										<span className="truncate text-[11px] leading-tight text-muted-foreground">
											{r.hostName} · {r.revoked ? "Revoked" : roleText}
										</span>
									</div>
								</SidebarMenuButton>
								<SidebarMenuBadge className={cn("top-1/2! -translate-y-1/2 font-normal text-faint", UNDER_ACTIONS)}>
									<span data-slot="row-time" className="whitespace-nowrap tabular-nums">{shortAgo(r.lastSeenAt)}</span>
								</SidebarMenuBadge>
								<HoverTooltip>
									<TooltipTrigger
										render={
											<SidebarMenuAction
												showOnHover
												className={cn("top-1/2! right-1 size-6 -translate-y-1/2 after:hidden", REVEAL_ACTION)}
												aria-label={`Leave ${r.title}`}
												onClick={(e) => {
													e.stopPropagation();
													if (r.revoked) void s.leaveLiveShare(r.id);
													else setLeaving(r);
												}}
											/>
										}
									>
										<LogOutIcon />
									</TooltipTrigger>
									<TooltipContent side="right">Leave</TooltipContent>
								</HoverTooltip>
							</SidebarMenuItem>
						);
					})}
				</SidebarMenu>
			</SidebarGroupContent>
			<ConfirmDialog
				open={Boolean(leaving)}
				onOpenChange={(open) => {
					if (!open) setLeaving(undefined);
				}}
				title={leaving ? `Leave ${leaving.title}?` : "Leave shared chat?"}
				description={
					leaving
						? `You'll disconnect from ${leaving.hostName}'s shared chat and remove it from your sidebar. You can rejoin with the same link unless ${leaving.hostName} revokes access.`
						: undefined
				}
				confirmLabel="Leave"
				confirmAction="leave-live-share"
				onConfirm={() => {
					const target = leaving;
					setLeaving(undefined);
					if (target) void s.leaveLiveShare(target.id);
				}}
			/>
		</SidebarGroup>
	);
}
