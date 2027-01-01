import { ChevronDownIcon, ChevronRightIcon, PlusIcon, RadioIcon } from "lucide-react";
import { type ComponentProps, type ReactNode, useContext, useRef } from "react";
import { cn } from "cn";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenuAction, SidebarMenuButton } from "@/components/ui/sidebar";
import { HoverTooltip } from "@/components/hover-tooltip";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { TileBadges } from "@/components/activity-row";
import { AgentAvatar } from "@/components/agent-avatar";
import { BotsIcon } from "@/components/bots-icon";
import { StatusMark } from "@/components/status-mark";
import type { Standing, TileStatus } from "@/standing";
import { EVERY, sectionStanding } from "../lenses.ts";
import { store } from "../model.ts";
import { useStatusIndicator } from "../status-visibility.tsx";
import { agentMenu } from "./agent-menu.ts";
import { type MenuPoint, PAIR_ROOM, ROW_ACTION, RowMore, WideSlot, ZoneId } from "./rows.tsx";

/** Search (or an empty group) drops the fold button without changing saved folds. The heading keeps its actions, not a dead trigger. */
export function FoldLine({ className, children, title, foldable = true, ...props }: Pick<ComponentProps<"div">, "className" | "children" | "title"> & { foldable?: boolean }) {
	return !foldable || store.isSearching() ? (
		<SidebarGroupLabel {...props} title={title} className={cn("w-full gap-2 overflow-hidden pr-8 text-sm font-normal text-sidebar-section [&_svg]:size-4 [&_svg]:shrink-0", className)}>{children}</SidebarGroupLabel>
	) : (
		<CollapsibleTrigger render={<SidebarMenuButton {...props} title={title} className={className} />}>{children}</CollapsibleTrigger>
	);
}

export function AgentLineActions({ id, folder, onMenu }: { id: string; folder?: string; onMenu: (where: MenuPoint) => void }) {
	const effectiveFolder = folder ?? store.folderFilter;
	const label = effectiveFolder ? `New conversation in ${store.projectName(effectiveFolder)}, with ${id}` : `New conversation with ${id}`;
	const zoneId = useContext(ZoneId);
	const draftZone = zoneId && zoneId !== "archive" ? zoneId : undefined;
	return (
		<>
			<RowMore paired data-agent-action="more" title={id} onMenu={onMenu} />
			<HoverTooltip>
				<TooltipTrigger render={<SidebarMenuAction className={ROW_ACTION} data-agent-action="new" aria-label={label} onClick={() => void store.openDraft({ agent: id, folder: effectiveFolder, ...(draftZone ? { zone: draftZone } : {}) })} />}><PlusIcon /></TooltipTrigger>
				<TooltipContent>{label}</TooltipContent>
			</HoverTooltip>
		</>
	);
}

type LensSectionProps = {
	/** Section key within the active lens (`store.sectionOpen`). */
	name: string;
	/** Header label; omit for a flat, uncollapsible section. */
	label?: ReactNode;
	agent?: string;
	folder?: string;
	/** What the section's rows call for; shown when folded, or when one waits. */
	standing?: Standing;
	/** Conversation sessions represented by this agent section header, for on-screen status visibility tracking. */
	statusSessions?: readonly string[];
	/** True when rendered inside another grouping section: drops outer `SidebarGroup` padding and indents body rows. */
	nested?: boolean;
	/** True when rendered at root depth inside a sidebar zone well: drops outer `SidebarGroup` padding while keeping body rows flush with the zone's inner edge. */
	inZone?: boolean;
	/** Section body rows. */
	children: ReactNode;
} & ComponentProps<"div">;

/**
 * A section under a title (a day, Pinned, a kind of automation), the same in every lens and grouping: the stock
 * side-bar group in a collapsible, its label the trigger. Its chevron sits inline after the label so section titles
 * and rows share one flush-left edge (`store.sectionOpen`, by the lens and `name`). Folded, its header shows what its
 * rows call for (`standing`); open, only that one waits, since its rows show the rest. Without a label (one list, one
 * agent's own) it is the group alone, which nothing folds.
 */
export function LensSection({ name, label, agent, folder, standing, statusSessions, nested = false, inZone = false, children, className, ...props }: LensSectionProps) {
	const s = store;
	const zoneId = useContext(ZoneId);
	const draftZone = zoneId && zoneId !== "archive" ? zoneId : undefined;
	const bare = nested || inZone;
	const headerRef = useRef<HTMLDivElement>(null);
	const a = agent && agent !== EVERY ? s.sidebarAgent(agent) : undefined;
	useStatusIndicator(headerRef, {
		agent: a?.id ?? "",
		sessions: statusSessions,
		enabled: Boolean(label && a && standing && statusSessions?.length),
	});
	if (!label) {
		if (bare) return <div data-slot="lens-section" data-section={name} className={cn("flex flex-col gap-1", className)} {...props}>{children}</div>;
		return <SidebarGroup data-slot="lens-section" data-section={name} className={cn("gap-1 pt-0", className)} {...props}>{children}</SidebarGroup>;
	}
	const searching = s.isSearching();
	const open = searching || s.sectionOpen(name);
	const mark = sectionStanding(standing, open);
	const heading = (
		<SidebarGroupLabel render={searching ? undefined : <CollapsibleTrigger />} className={cn("w-full gap-1.5 text-left text-sidebar-section", !searching && "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground", a && "group/tile overflow-visible pr-8", a && PAIR_ROOM)}>
			{label}
			{!searching && (open ? <ChevronDownIcon className="text-faint" /> : <ChevronRightIcon className="text-faint" />)}
			{!a && mark ? <StatusMark standing={mark} className="ml-auto" /> : null}
		</SidebarGroupLabel>
	);
	const container = bare
		? <div data-slot="lens-section" data-section={name} data-state={open ? "open" : "closed"} className={cn("flex flex-col py-0 data-[state=open]:pb-1", className)} {...props} />
		: <SidebarGroup data-slot="lens-section" data-section={name} data-state={open ? "open" : "closed"} className={cn("py-0 data-[state=open]:pb-3", className)} {...props} />;
	return (
		<Collapsible open={open} onOpenChange={() => !searching && s.toggleSection(name)} render={container}>
			{a ? (
				<div ref={headerRef} className="group/menu-item relative" onContextMenu={(e) => (e.preventDefault(), void agentMenu(a, undefined, folder, draftZone))}>
					{heading}
					<AgentLineActions id={a.id} folder={folder} onMenu={(at) => void agentMenu(a, at, folder, draftZone)} />
				</div>
			) : heading}
			<CollapsibleContent>
				<SidebarGroupContent className={nested ? "flex flex-col gap-0.5 pl-2" : "flex flex-col gap-1"}>
					{nested ? <WideSlot value={false}>{children}</WideSlot> : children}
				</SidebarGroupContent>
			</CollapsibleContent>
		</Collapsible>
	);
}

/** What a section of an agent's is labelled with: its avatar (with unified `TileBadges` when `status` is given) and id; for all agents, the bots and "All agents". */
export function AgentLabel({ id, status }: { id: string; status?: TileStatus }) {
	if (id === EVERY) return <><BotsIcon />All agents</>;
	const live = store.agentLiveCount(id) > 0;
	return (
		<>
			<AgentAvatar agent={store.sidebarAgent(id) ?? { id }} size="xs">
				{status ? <TileBadges status={status} size="xs" ringClass="ring-sidebar" /> : null}
			</AgentAvatar>
			<span className="truncate">{id}</span>
			{live ? <RadioIcon data-slot="agent-live" aria-label="Live shared conversation" className="size-3! shrink-0 text-info" /> : null}
		</>
	);
}
