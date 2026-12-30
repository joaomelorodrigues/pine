import { BellIcon, BellOffIcon, FolderIcon, FolderOpenIcon, GitBranchIcon, type LucideIcon, MessageSquarePlusIcon, PaletteIcon, PauseIcon, PencilLineIcon, PlayIcon, SettingsIcon, StarIcon, StarOffIcon, Trash2Icon, XIcon } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { useResizeObserver } from "usehooks-ts";
import { cn } from "cn";
import { ButtonGroup } from "@/components/ui/button-group";
import { CommandGroup, CommandItem } from "@/components/ui/command";
import { Kbd } from "@/components/ui/kbd";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ActivityRow, type CallingAgent } from "@/components/activity-row";
import { AgentAvatar } from "@/components/agent-avatar";
import { AgentAvatarPicker, AgentNameInput } from "@/components/agent-identity";
import { AgentPicker } from "@/components/agent-picker";
import { HoverTooltip } from "@/components/hover-tooltip";
import { LensBar } from "@/components/lens-bar";
import { contextMenu } from "@/components/page-menu";
import { SubscriptionPill } from "@/components/subscription-pill";
import { ViewMenu } from "@/components/view-menu";
import type { AgentInfo } from "../api.ts";
import type { SidebarLayout } from "../bridge.ts";
import { FILTER_LABEL, FILTERS, type GroupBy, groupByOptions, SESSION_DETAIL_LABEL, SESSION_DETAILS, SORT_BY, SORT_LABEL } from "../lenses.ts";
import { store } from "../model.ts";
import { type AgentEdit, agentItems, agentMenu, agentPicked } from "./agent-menu.ts";
import { LENS_VIEW } from "./index.tsx";
import { type MenuPoint, openSelectedWorktreeMenu } from "./rows.tsx";
import { SidebarSearchField, SidebarSearchTrigger } from "./search.tsx";

export const SIDEBAR_LAYOUTS: Array<{ value: SidebarLayout; label: string }> = [
	{ value: "curved", label: "Curved rail" },
	{ value: "tree", label: "Straight rail" },
	{ value: "flush", label: "Flush" },
];

/** Until when the picker takes the keyboard back after an agent's name was edited (a rename draws it anew). */
let focusPickerUntil = 0;

/**
 * The sidebar top bar's active-agent monitor. Sits alone in the drag bar between the window buttons and the sidebar
 * collapse button, measuring the full space available so icons stay unstacked while there is room, stack when tighter,
 * and open the Activity grid popover when overflowing (`+N`).
 */
export function SidebarActivity({
	calling,
	onOpenCalling,
	onClearUnread,
	hintRight,
	noDrag,
}: {
	calling: CallingAgent[];
	onOpenCalling: (id: string) => void;
	onClearUnread?: () => void;
	hintRight?: boolean;
	noDrag?: boolean;
}) {
	const s = store;
	const box = useRef<HTMLDivElement>(null);
	const { width } = useResizeObserver({ ref: box as RefObject<HTMLDivElement> });
	const waiting = s.waitingForDaemon;
	return (
		<div ref={box} className={cn("flex min-w-0 flex-1 items-center justify-end", waiting && "pointer-events-none opacity-50")} inert={waiting || undefined}>
			<ActivityRow sidebarHint={hintRight ? "outside" : "below"} calling={calling} onOpen={onOpenCalling} onClearUnread={onClearUnread} availableWidth={width} noDrag={noDrag} />
		</div>
	);
}

/**
 * What every lens has at its top: one compact toolbar row (`[lens | agent picker]`, search trigger, `+`, view menu),
 * the inline search field whenever search is open or active, and the selection bar when rows are picked.
 */
export function LensHeader() {
	const s = store;
	const folder = s.folderFilter;
	return (
		<>
			{s.selected.size && !s.editingAgent ? <SelectionBar /> : <LensToolbar />}
			{folder ? (
				<div data-slot="folder-filter-chip" className="flex items-center gap-1.5 rounded-md bg-sidebar-accent/60 px-2 py-1 text-xs text-sidebar-foreground">
					<FolderIcon className="size-3.5 shrink-0 text-selection-mark" />
					<span className="min-w-0 flex-1 truncate font-medium">{s.projectName(folder)}</span>
					<button
						type="button"
						aria-label="Clear folder filter"
						className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
						onClick={() => s.setFolderFilter(undefined)}
					>
						<XIcon className="size-3" />
					</button>
				</div>
			) : null}
			{s.searchVisible() ? <SidebarSearchField /> : null}
		</>
	);
}

/**
 * The sidebar's unified single-row toolbar: lens dropdown joined with the agent picker (`ButtonGroup`), followed by
 * the search trigger, the lens's `+` action, and the view menu. While the picker shows one agent alone it is that
 * agent's line: right-click opens its menu, and an agent with no line in the list below is renamed inline here.
 */
function LensToolbar() {
	const s = store;
	const { setOpenMobile } = useSidebar();
	const [picking, setPicking] = useState(false);
	const box = useRef<HTMLDivElement>(null);
	const sole = s.soleAgent();
	const edit = s.editingAgent && !s.agentLineShown(s.editingAgent.id) ? s.editingAgent : undefined;
	const edited = edit ? s.agent(edit.id) : undefined;
	const renaming = edited && edit?.what === "rename";
	// What was picked from the open picker waits until the picker is gone, so that the focus it gives back does not take the field's.
	const [next, setNext] = useState<{ id: string; what: AgentEdit }>();
	const open = useRef(picking);
	open.current = picking;
	useEffect(() => {
		if (renaming || Date.now() > focusPickerUntil) return;
		if (document.activeElement && document.activeElement !== document.body) return;
		box.current?.querySelector<HTMLElement>("[data-slot=agent-picker]")?.focus();
	});
	const closed = () => {
		if (next) s.editAgent(next.id, next.what);
		setNext(undefined);
	};
	const later = (id: string, what: AgentEdit) => {
		// The picker may be gone already (a menu drawn by the page closes it): then there is nothing to wait for.
		if (!open.current) return s.editAgent(id, what);
		setNext({ id, what });
		setPicking(false);
	};
	const rowMenu = async (id: string, where?: MenuPoint) => {
		const a = s.sidebarAgent(id);
		if (!a) return;
		const picked = await contextMenu(agentItems(a), where);
		if (!picked) return;
		if (picked === "rename" || picked === "color") return later(id, picked);
		setPicking(false);
		await agentPicked(a, picked);
	};
	const pick = (scope: string[]) => {
		setOpenMobile(false);
		s.setScope(scope);
	};
	const lens = s.lens;
	const view = s.lensView(lens);
	const { New, counts, state } = LENS_VIEW[lens];
	const { empty, unfilteredEmpty } = state();
	const atDefault = s.viewAtDefault(lens);
	const sort = s.sort();
	const onlyInZones = lens === "all" ? s.onlyShowInZonesState() : undefined;
	const waiting = s.waitingForDaemon;
	return (
		<SidebarMenu>
			<SidebarMenuItem data-slot="lens-toolbar" className={cn("flex items-center gap-0.5", waiting && "pointer-events-none opacity-50")} inert={waiting || undefined}>
				<div ref={box} className="@container/scope relative flex min-w-0 flex-1 items-center">
					{edited && edit?.what === "color" ? <AgentAvatarPicker agent={edited} open onOpenChange={(now) => now || s.doneEditingAgent()} onChange={(c) => void s.colorAgent(edited.id, c)} onInitials={(i) => void s.initialsAgent(edited.id, i)} nativeButton={false} trigger={<span aria-hidden tabIndex={-1} className="pointer-events-none absolute top-1 left-12 size-6" />} /> : null}
					{edited && renaming ? (
						<div className="flex h-8 min-w-0 flex-1 items-center gap-1.5">
							<AgentAvatar agent={edited} size="sm" />
							<AgentNameInput id={edited.id} className="h-8" onDone={(to) => ((focusPickerUntil = Date.now() + 3000), s.doneEditingAgent(), to && void s.renameAgent(edited.id, to))} />
						</div>
					) : (
						<ButtonGroup className="w-full min-w-20 flex-1">
							<LensBar lens={lens} onChange={(next) => s.setLens(next)} />
							<AgentPicker
								variant="outline"
								agents={s.agents}
								peerAgents={s.peerAgents}
								scope={s.scope}
								standing={(id) => s.standing(id)}
								tileStatus={(id) => s.agentTileStatus(id)}
								onPick={pick}
								onToggle={(id) => s.toggleScope(id)}
								onMenu={rowMenu}
								onNewAgent={() => ((s.newAgent = true), s.touch())}
								onAddPeer={() => s.openSettings("pair")}
								onContextMenu={sole ? (e) => (e.preventDefault(), void agentMenu(sole)) : undefined}
								onClosed={closed}
								returnFocus={!next}
								open={picking}
								onOpenChange={setPicking}
							>
								{sole ? (close) => <AgentActions a={sole} close={close} onEdit={(what) => later(sole.id, what)} /> : undefined}
							</AgentPicker>
						</ButtonGroup>
					)}
					{(sole?.subscriptions || sole?.schedules) && !renaming ? (
						<SubscriptionPill
							agent={sole.id}
							count={sole.subscriptions ?? 0}
							schedules={sole.schedules ?? 0}
							paused={Boolean(sole.subscriptionsPaused)}
							disabled={s.pausingSubscriptions.has(sole.id)}
							onToggle={() => void s.setSubscriptionsPaused(sole.id, !sole.subscriptionsPaused)}
							className={cn("mr-0.5 ml-1", sole.subscriptionsPaused ? "@max-[180px]/scope:hidden" : "@max-[148px]/scope:hidden")}
						/>
					) : null}
				</div>
				<SidebarSearchTrigger />
				<New />
				<ViewMenu
					groups={groupByOptions(lens, s.scope)}
					group={s.groupBys(lens).filter((g): g is Exclude<GroupBy, "none"> => g !== "none")}
					onToggleGroup={(g) => s.toggleGroupBy(g)}
					onReorderGroup={(next) => s.setGroupBy(next)}
					// One order for the conversations, in every grouping; the automations have their own.
					sort={
						lens === "all"
							? {
									options: SORT_BY.map((by) => ({ value: by, label: SORT_LABEL[by] })),
									by: sort.by,
									up: sort.up,
									onToggleBy: (by) => s.toggleSortBy(by),
									onReorderBy: (by) => s.setSort({ by }),
									onUp: (up) => s.setSort({ up }),
								}
							: undefined
					}
					filters={FILTERS[lens].map((f) => ({ value: f, label: FILTER_LABEL[f] }))}
					active={view.filters}
					count={counts}
					onToggle={(f) => s.toggleLensFilter(f)}
					hide={
						lens === "all"
							? {
									archive: { hidden: !s.showArchive, count: () => s.archiveEntries().length, onChange: (hidden) => s.setShowArchive(!hidden) },
									ephemeral: { hidden: !s.showEphemeral, count: () => s.ephemeralCount(), onChange: (hidden) => s.setShowEphemeral(!hidden) },
									activePatterns: s.hideRules.filter((r) => r.enabled).map((r) => r.pattern),
									rules: () => {
										const countsByPattern = s.hideRuleCounts();
										return s.hideRules.map((r) => ({ pattern: r.pattern, enabled: r.enabled, count: countsByPattern.get(r.pattern) ?? 0 }));
									},
									onToggleRule: (pattern) => s.toggleHideRule(pattern),
									onAddRule: (pattern) => s.addHideRule(pattern),
									onRemoveRule: (pattern) => s.removeHideRule(pattern),
									preview: (raw) => s.previewHidePattern(raw),
								}
							: undefined
					}
					sessions={
						lens === "all"
							? {
									options: SESSION_DETAILS.map((d) => ({ value: d, label: SESSION_DETAIL_LABEL[d] })),
									active: s.sessionDetails,
									onToggle: (d) => s.toggleSessionDetail(d),
									onReorder: (order) => s.setSessionDetails(order),
								}
							: undefined
					}
					layout={lens === "all" ? { options: SIDEBAR_LAYOUTS, value: s.sidebarLayout, onChange: (next) => void s.setSidebarLayout(next) } : undefined}
					onlyHere={
						onlyInZones
							? {
									label: "Only show in zones",
									checked: onlyInZones === "all" ? true : onlyInZones === "none" ? false : "mixed",
									onChange: (next) => void s.setAllZonesOnlyHere(next),
								}
							: undefined
					}
					atDefault={atDefault}
					onReset={() => s.resetView()}
					disabled={empty && unfilteredEmpty && atDefault}
				/>
			</SidebarMenuItem>
		</SidebarMenu>
	);
}

/** The one agent shown, in the picker's list: what its menu has that the toolbar does not. */
function AgentActions({ a, close, onEdit }: { a: AgentInfo; close: () => void; onEdit: (what: AgentEdit) => void }) {
	const icons: Record<string, LucideIcon> = {
		new: MessageSquarePlusIcon, folder: FolderOpenIcon,
		subscriptions: a.subscriptionsPaused ? PlayIcon : PauseIcon,
		rename: PencilLineIcon, color: PaletteIcon, notify: a.notify === false ? BellIcon : BellOffIcon,
		settings: SettingsIcon, peers: SettingsIcon, remove: Trash2Icon,
	};
	const run = (id: string) => {
		if (id !== "rename" && id !== "color") close();
		void agentPicked(a, id, onEdit);
	};
	return (
		<CommandGroup forceMount heading={a.id} className="wrap-anywhere">
			{agentItems(a, true).map(({ id, label, separator, danger, enabled }) => {
				if (separator) return null;
				const Icon = icons[id];
				return (
					<CommandItem key={id} forceMount value={`action:${id}`} disabled={enabled === false} data-agent-action={id} data-variant={danger ? "destructive" : undefined} onSelect={() => run(id)}>
						<Icon /><span className="min-w-0">{label}</span>
					</CommandItem>
				);
			})}
		</CommandGroup>
	);
}

/**
 * While conversations are selected (a click with ⌘ or Shift, or Select in a row's menu), the toolbar's place says how
 * many and has what is done to all of them: pin, remove, and the way out (also Escape). Moving them is a drag, or
 * Move to Zone in the menu of any selected row.
 */
function SelectionBar() {
	const s = store;
	const entries = s.selectedEntries();
	const unpin = entries.length > 0 && entries.every((e) => e.c.pinned);
	const allWorktrees = entries.length > 0 && entries.every((e) => Boolean(e.c.worktree));
	useEffect(() => {
		const key = (e: KeyboardEvent) => {
			// Escape belongs to whatever is open over the page first: a menu, a dialog, a field being typed in.
			if (e.key !== "Escape" || e.defaultPrevented || document.querySelector("[role=menu][data-open],[role=dialog][data-open],[role=alertdialog][data-open]")) return;
			if ((e.target as Element | null)?.closest?.("input,textarea,[contenteditable=true]")) return;
			s.clearSelection();
		};
		document.addEventListener("keydown", key);
		return () => document.removeEventListener("keydown", key);
	}, [s]);
	return (
		<SidebarMenu>
			<SidebarMenuItem data-slot="selection-bar" className="flex items-center gap-0.5">
				<span data-slot="selection-count" className={cn("min-w-0 flex-1 pl-1 font-medium whitespace-nowrap tabular-nums", allWorktrees && entries.length > 99 ? "text-xs" : "text-sm")}>{`${entries.length} selected`}</span>
				{allWorktrees ? (
					<HoverTooltip>
						<TooltipTrigger render={<SidebarMenuButton data-selection-action="worktree" className="w-8 flex-none" aria-haspopup="menu" aria-label={entries.length === 1 ? "Worktree options" : `Worktree options for ${entries.length} worktrees`} onClick={(e) => { const at = e.currentTarget.getBoundingClientRect(); void openSelectedWorktreeMenu({ x: at.left, y: at.bottom }); }} />}><GitBranchIcon /></TooltipTrigger>
						<TooltipContent side="bottom">{entries.length === 1 ? "Worktree" : `${entries.length} worktrees`}</TooltipContent>
					</HoverTooltip>
				) : null}
				<HoverTooltip>
					<TooltipTrigger render={<SidebarMenuButton data-selection-action="pin" className="w-8 flex-none" aria-label={unpin ? "Unpin the selected conversations" : "Pin the selected conversations"} onClick={() => void s.pinSelected()} />}>{unpin ? <StarOffIcon /> : <StarIcon />}</TooltipTrigger>
					<TooltipContent side="bottom">{unpin ? "Unpin them" : "Pin them"}</TooltipContent>
				</HoverTooltip>
				<HoverTooltip>
					<TooltipTrigger render={<SidebarMenuButton data-selection-action="remove" className="w-8 flex-none" aria-label="Remove the selected conversations permanently" onClick={() => void s.removeSelected()} />}><Trash2Icon /></TooltipTrigger>
					<TooltipContent side="bottom">Remove them permanently…</TooltipContent>
				</HoverTooltip>
				<HoverTooltip>
					<TooltipTrigger render={<SidebarMenuButton data-selection-action="clear" className="w-8 flex-none" aria-label="Clear the selection" onClick={() => s.clearSelection()} />}><XIcon /></TooltipTrigger>
					<TooltipContent side="bottom">Clear the selection<Kbd>esc</Kbd></TooltipContent>
				</HoverTooltip>
			</SidebarMenuItem>
		</SidebarMenu>
	);
}
