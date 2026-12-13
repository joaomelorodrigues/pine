import { CheckIcon, ChevronDownIcon, ChevronRightIcon, MessageSquareIcon, MessageSquarePlusIcon, PlusIcon, SearchIcon, StarIcon } from "lucide-react";
import { type RefObject, useEffect, useRef } from "react";
import { Listbox } from "@ui-sdk/react/listbox";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenu, SidebarMenuButton } from "@/components/ui/sidebar";
import { Kbd } from "@/components/ui/kbd";
import { Toggle } from "@/components/ui/toggle";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { StatusMark } from "@/components/status-mark";
import { type ConversationNode, sectionStanding, threaded } from "../lenses.ts";
import { LISTBOX } from "../lists.tsx";
import { store } from "../model.ts";
import { shortcut } from "../text.ts";
import { oneAgent } from "./add-menu.tsx";
import { AgentSection, ConversationGroup, EphemeralGroup } from "./agents.tsx";
import { DROP_TARGET, useDragScroll, useDrop, usePinDragActive, usePinDrop } from "./drag.ts";
import { ProjectLine } from "./projects.tsx";
import { ConversationRow, ConversationsSkeleton, EntryRows, isLastAtDepth, LensEmpty, rowSlot, rowsPick, WideSlot } from "./rows.tsx";
import { AgentLabel, LensSection } from "./section.tsx";

/** Like the empty state, start a draft whose agent can still be changed before sending. */
export function AllNew() {
	const agent = oneAgent()?.id;
	return (
		<HoverTooltip>
			<TooltipTrigger render={<SidebarMenuButton data-lens-action="conversation" disabled={store.loadingWorkspace} className="w-8 flex-none" aria-label="New conversation" onClick={() => void store.newConversation(agent)} />}>
				<PlusIcon />
			</TooltipTrigger>
			<TooltipContent side="bottom">{agent ? `New conversation with ${agent}` : "New conversation"}<Kbd>{shortcut("⌘T")}</Kbd></TooltipContent>
		</HoverTooltip>
	);
}

/** The Agents lens: one unified recursive list for every single or combined grouping. */
export function AllBody() {
	const s = store;
	const list = useRef<HTMLDivElement>(null);
	useRevealed(list);
	useProjectReveal(list);
	useDragScroll(list);
	if (s.waitingForDaemon || (s.conversations.size === 0 && s.agents.length > 0)) return <SidebarGroup className="gap-1 pt-0"><ConversationsSkeleton /></SidebarGroup>;
	const groups = s.groupBys("all");
	const sole = s.soleAgent();
	const filtered = s.lensView("all").filters.length > 0;
	const q = s.searchQuery.trim();
	const searching = q.length > 0;
	const scoped = s.scope.length > 0;
	const openable = sole ?? s.agents.find((a) => a.main) ?? s.agents[0];
	const { empty } = s.lensEmpty();
	const nodes = empty ? [] : s.conversationTree();
	return (
		<div ref={list} data-slot="lens-list" data-lens="all" data-group-by={groups.join(",")} data-sidebar-layout={s.sidebarLayout} className="flex flex-col">
			{empty ? (
				<LensEmpty
					icon={searching ? SearchIcon : MessageSquareIcon}
					title={searching ? "No matches" : "No conversations"}
					actions={
						searching ? (
							<>
								<Button variant="outline" size="sm" data-empty-action="clear-search" onClick={() => s.closeSearch()}>Clear search</Button>
								{filtered ? <Button variant="outline" size="sm" data-empty-action="clear-filters" onClick={() => s.clearLensFilters("all")}>Clear filters</Button> : null}
								{scoped ? <Button variant="outline" size="sm" data-empty-action="all-agents" onClick={() => s.setScope([])}>All agents</Button> : null}
							</>
						) : filtered ? (
							<>
								<Button variant="outline" size="sm" data-empty-action="clear-filters" onClick={() => s.clearLensFilters("all")}>Clear filters</Button>
								{scoped ? <Button variant="outline" size="sm" data-empty-action="all-agents" onClick={() => s.setScope([])}>All agents</Button> : null}
							</>
						) : (
							<>
								<Button size="sm" data-empty-action="new-conversation" onClick={() => void s.newConversation(oneAgent()?.id)}><MessageSquarePlusIcon data-icon="inline-start" />New conversation</Button>
								{openable ? <Button variant="outline" size="sm" data-empty-action="open-agent" onClick={() => void s.openTab(openable.id, "main")}>Open {openable.id}</Button> : null}
								{scoped && !sole ? <Button variant="outline" size="sm" data-empty-action="all-agents" onClick={() => s.setScope([])}>All agents</Button> : null}
							</>
						)
					}
				>
					{searching ? `No conversations match “${q}”.` : filtered ? "None matches the filters." : sole ? `What you say to ${sole.id} shows here, the newest first.` : "What you say to an agent shows here, the newest first."}
				</LensEmpty>
			) : (
				<>
					<Pinned wide={nodes[0]?.kind === "agent"} />
					<ConversationNodes nodes={nodes} depth={0} />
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
			const rows = [...list.current.querySelectorAll<HTMLElement>(`[data-agent="${CSS.escape(asked.agent)}"][data-session="${CSS.escape(asked.session)}"]`)];
			const frame = view.getBoundingClientRect();
			const inSight = (row: HTMLElement) => {
				const at = row.getBoundingClientRect();
				return at.height > 0 && at.top >= frame.top && at.bottom <= frame.bottom;
			};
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

/** Flush animated dashed outline rendered on the Pinned well only while an eligible drag is active. */
function PinnedDash() {
	return (
		<svg data-slot="pinned-dash" aria-hidden="true">
			<rect x="0" y="0" width="100%" height="100%" rx="9.5" ry="9.5" />
		</svg>
	);
}

/**
 * What is pinned, above the list in every grouping: a recessed collapsible drop well holding the pinned conversations
 * of the agents shown. By default (`pinnedOnlyHere` off) they stay in the list below as well; toggling "Only here"
 * hides them from the list below. When nothing is pinned yet, the well stays hidden at rest and appears during a drag
 * of an unpinned conversation so it can be dropped straight in.
 */
function Pinned({ wide = false }: { wide?: boolean }) {
	const s = store;
	const entries = s.pinnedEntries();
	const drop = usePinDrop();
	const pinDrag = usePinDragActive();
	if (!entries.length) {
		if (!pinDrag) return null;
		return (
			<div
				data-slot="pinned-zone"
				data-section="pinned"
				data-pin-drag=""
				{...drop}
				className="mx-2 mt-0.5 mb-2 flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-medium text-muted-foreground data-[drop]:text-foreground"
			>
				<PinnedDash />
				<StarIcon className="size-3! shrink-0 fill-current stroke-none text-warn" />
				<span>Drop here to pin</span>
			</div>
		);
	}
	const searching = s.isSearching();
	const open = searching || s.sectionOpen("pinned");
	const showAgent = !s.soleAgent();
	const mark = sectionStanding(s.entriesStanding(entries), open);
	const container = (
		<SidebarGroup
			data-slot="pinned-zone"
			data-section="pinned"
			data-state={open ? "open" : "closed"}
			data-pin-drag={pinDrag ? "" : undefined}
			{...drop}
			className="mx-2 mt-0.5 mb-2 w-auto p-0.5"
		/>
	);
	return (
		<Collapsible open={open} onOpenChange={() => !searching && s.toggleSection("pinned")} render={container}>
			{pinDrag ? <PinnedDash /> : null}
			<div className="relative flex items-center">
				<SidebarGroupLabel
					render={searching ? undefined : <CollapsibleTrigger />}
					className={cn("w-full gap-2 px-1.5 text-left", !searching && "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground")}
				>
					<span data-slot="row-slot" className={rowSlot(wide)}><StarIcon className="size-3! fill-current stroke-none text-warn" /></span>
					<span className="flex min-w-0 items-center gap-1.5 [&_svg]:size-4 [&_svg]:shrink-0">
						<span data-slot="pinned-label">Pinned</span>
						{!searching && (open ? <ChevronDownIcon className="text-faint" /> : <ChevronRightIcon className="text-faint" />)}
					</span>
					{mark ? <StatusMark standing={mark} className={open ? "ml-1" : "ml-auto"} /> : null}
				</SidebarGroupLabel>
				{open ? (
					<HoverTooltip>
						<TooltipTrigger
							render={
								<Toggle
									size="sm"
									pressed={s.pinnedOnlyHere}
									onPressedChange={(pressed) => s.setPinnedOnlyHere(pressed)}
									aria-label="Show pinned conversations only in Pinned"
									data-pinned-action="only-here"
									className="absolute right-0.5 h-5.5 min-w-0 cursor-pointer gap-1 rounded-md border border-transparent px-1.5 text-xs font-medium text-faint hover:text-muted-foreground has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3"
								/>
							}
						>
							{s.pinnedOnlyHere ? <CheckIcon data-icon="inline-start" className="text-muted-foreground" /> : null}
							<span>Only here</span>
						</TooltipTrigger>
						<TooltipContent side="bottom">
							{s.pinnedOnlyHere
								? "Pinned conversations are hidden from the list below"
								: "Show pinned conversations only here (hide from the list below)"}
						</TooltipContent>
					</HoverTooltip>
				) : null}
			</div>
			<CollapsibleContent>
				<SidebarGroupContent className="flex flex-col gap-0.5 pt-0.5">
					<WideSlot value={wide}>
						<EntryRows label="Pinned conversations" entries={entries} showAgent={showAgent} inPinned />
					</WideSlot>
				</SidebarGroupContent>
			</CollapsibleContent>
		</Collapsible>
	);
}

/** Loose (ungrouped) conversations for single-agent `Groups` mode: drop target to remove a conversation from its group. */
function LooseGroupRows({ agent, entries }: { agent: string; entries: ConversationNode["entries"] }) {
	const drop = useDrop(agent, null);
	const rows = threaded(entries.map((e) => e.c));
	return (
		<div data-slot="loose-conversations" {...drop} className={DROP_TARGET}>
			<Listbox aria-label={`Conversations with ${agent}`} className="outline-none" {...LISTBOX} {...rowsPick()} render={<SidebarMenu />}>
				{rows.map(({ c, depth }, i) => <ConversationRow key={c.session} agent={agent} c={c} depth={depth} last={isLastAtDepth(rows, i)} hasChild={(rows[i + 1]?.depth ?? 0) > depth} />)}
			</Listbox>
		</div>
	);
}

interface NodeContext {
	agent?: string;
	folder?: string;
	group?: string;
}

/** Unified recursive renderer for every conversation grouping level (single or combined). */
function ConversationNodes({ nodes, depth, ctx = {} }: { nodes: ConversationNode[]; depth: number; ctx?: NodeContext }) {
	const s = store;
	const filtered = s.lensView("all").filters.length > 0;
	const searching = s.isSearching();
	const nested = depth > 0;
	const hasProjects = nodes.some((n) => n.kind === "folder" && Boolean(n.project));
	const hasNamedGroups = nodes.some((n) => n.kind === "group" && Boolean(n.group));
	const childNodes = (node: ConversationNode, next: NodeContext = ctx) =>
		node.children?.length ? <ConversationNodes nodes={node.children} depth={depth + 1} ctx={next} /> : undefined;
	const bodyOf = (node: ConversationNode, ariaLabel: string, next: NodeContext = ctx) =>
		childNodes(node, next) ?? <EntryRows label={ariaLabel} entries={node.entries} />;

	if (!nodes.length) return null;

	// Top-level agent, folder, and single-agent group lists share stock SidebarGroup containers.
	if (!nested && nodes[0].kind === "agent") {
		return (
			<SidebarGroup className="gap-2 pt-0">
				{nodes.map((node) => {
					if (node.kind !== "agent") return null;
					const a = s.agent(node.agent);
					if (!a) return null;
					return (
						<AgentSection key={node.key} a={a} sessions={filtered || searching ? node.entries.map((e) => e.c.session) : undefined}>
							{childNodes(node, { ...ctx, agent: node.agent })}
						</AgentSection>
					);
				})}
			</SidebarGroup>
		);
	}
	if (!nested && nodes[0].kind === "folder") {
		const projects = nodes.filter((n): n is Extract<ConversationNode, { kind: "folder" }> => n.kind === "folder" && Boolean(n.project));
		const loose = nodes.find((n): n is Extract<ConversationNode, { kind: "folder" }> => n.kind === "folder" && !n.project);
		const ephemeral = nodes.find((n): n is Extract<ConversationNode, { kind: "ephemeral" }> => n.kind === "ephemeral");
		return (
			<div className="flex flex-col">
				{projects.length ? (
					<SidebarGroup data-slot="lens-section" data-section="folders" className="gap-2 pt-0">
						{projects.map((node) => (
							<ProjectLine key={node.key} project={node.project!} sectionKey={node.key} agent={ctx.agent} group={ctx.group}>
								{childNodes(node, { ...ctx, folder: node.project!.folder })}
							</ProjectLine>
						))}
					</SidebarGroup>
				) : null}
				{loose ? (
					<LensSection name={loose.key} label={projects.length ? "No folder" : undefined} standing={s.entriesStanding(loose.entries)}>
						{bodyOf(loose, projects.length ? "Conversations that work in no folder" : "Conversations")}
					</LensSection>
				) : null}
				{ephemeral ? (
					<LensSection name={ephemeral.key} label="Ephemeral" standing={s.entriesStanding(ephemeral.entries)}>
						<EntryRows label="Ephemeral conversations" entries={ephemeral.entries} showAgent={!s.soleAgent() && !ctx.agent} />
					</LensSection>
				) : null}
			</div>
		);
	}
	if (!nested && nodes[0].kind === "group") {
		return (
			<LensSection name={`agent:${nodes[0].agent}`}>
				{nodes.map((node) => {
					if (node.kind === "ephemeral") {
						return <EphemeralGroup key={node.key} agent={node.agent!} rows={threaded(node.entries.map((e) => e.c))} sectionKey={node.key} />;
					}
					if (node.kind !== "group") return null;
					if (node.group) {
						return (
							<ConversationGroup key={node.key} agent={node.agent} name={node.group} folder={ctx.folder} rows={threaded(node.entries.map((e) => e.c))}>
								{childNodes(node, { ...ctx, agent: node.agent, group: node.group })}
							</ConversationGroup>
						);
					}
					return node.children?.length ? (
						<LensSection key={node.key} nested name={node.key} label={hasNamedGroups ? "Ungrouped" : undefined} standing={s.entriesStanding(node.entries)}>
							{childNodes(node, { ...ctx, agent: node.agent })}
						</LensSection>
					) : (
						<LooseGroupRows key={node.key} agent={node.agent} entries={node.entries} />
					);
				})}
			</LensSection>
		);
	}

	return (
		<div className={nested ? "flex flex-col gap-1" : "flex flex-col"}>
			{nodes.map((node) => {
				if (node.kind === "none") {
					return (
						<LensSection key={node.key} name={node.key}>
							<EntryRows label="Conversations" entries={node.entries} />
						</LensSection>
					);
				}
				if (node.kind === "ephemeral") {
					return (
						<LensSection key={node.key} nested={nested} name={node.key} label="Ephemeral" standing={s.entriesStanding(node.entries)}>
							<EntryRows label="Ephemeral conversations" entries={node.entries} showAgent={!s.soleAgent() && !ctx.agent} />
						</LensSection>
					);
				}
				if (node.kind === "folder") {
					if (node.project) {
						return (
							<ProjectLine key={node.key} project={node.project} sectionKey={node.key} agent={ctx.agent} group={ctx.group}>
								{childNodes(node, { ...ctx, folder: node.project.folder })}
							</ProjectLine>
						);
					}
					return (
						<LensSection key={node.key} nested={nested} name={node.key} label={hasProjects ? "No folder" : undefined} standing={s.entriesStanding(node.entries)}>
							{bodyOf(node, hasProjects ? "Conversations that work in no folder" : "Conversations")}
						</LensSection>
					);
				}
				if (node.kind === "agent") {
					return (
						<LensSection key={node.key} nested={nested} name={node.key} agent={node.agent} folder={ctx.folder} label={<AgentLabel id={node.agent} />} standing={s.entriesStanding(node.entries)}>
							{bodyOf(node, `Conversations with ${node.agent}`, { ...ctx, agent: node.agent })}
						</LensSection>
					);
				}
				if (node.kind === "group") {
					if (node.group) {
						return (
							<ConversationGroup key={node.key} agent={node.agent} name={node.group} folder={ctx.folder} rows={threaded(node.entries.map((e) => e.c))} sectionKey={node.key}>
								{childNodes(node, { ...ctx, agent: node.agent, group: node.group })}
							</ConversationGroup>
						);
					}
					return (
						<LensSection key={node.key} nested={nested} name={node.key} label={hasNamedGroups ? "Ungrouped" : undefined} standing={s.entriesStanding(node.entries)}>
							{bodyOf(node, "Conversations", { ...ctx, agent: node.agent })}
						</LensSection>
					);
				}
				return (
					<LensSection key={node.key} nested={nested} name={node.key} label={node.label} standing={s.entriesStanding(node.entries)}>
						{bodyOf(node, `Conversations, ${node.label.toLowerCase()}`)}
					</LensSection>
				);
			})}
		</div>
	);
}
