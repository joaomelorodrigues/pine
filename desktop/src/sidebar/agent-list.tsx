import { ArchiveIcon, ChevronDownIcon, ChevronRightIcon, ChevronsDownUpIcon, ChevronsUpDownIcon, MessageSquarePlusIcon, PlusIcon,  UserPlusIcon } from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarMenuSub, SidebarMenuSubButton, SidebarMenuSubItem, useSidebar } from "@/components/ui/sidebar";
import { TileBadges } from "@/components/tile-badges";
import { AgentAvatar } from "@/components/agent-avatar";
import type { FaceMood } from "@/components/agent-face";
import { AgentAvatarPicker, AgentNameInput } from "@/components/agent-identity";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { HoverTooltip } from "@/components/hover-tooltip";
import { contextMenu, type MenuEntry } from "@/components/page-menu";
import type { AgentInfo, Conversation } from "../api.ts";
import { PREVIEWS, store, useModel } from "../model.ts";
import { mostStanding, type TileStatus, tileStatusSummary } from "../standing.ts";
import { stripMarkdown } from "../text.ts";
import { agentItems, agentPicked } from "./agent-menu.ts";
import { AddMenu } from "./add-menu.tsx";
import { StatusMark } from "@/components/status-mark";
import { AgentsSkeleton, ChatRow, conversationItems, conversationPicked, Title } from "./rows.tsx";
import { carrying, useReorder } from "./reorder.ts";
import { SidebarSearchTrigger } from "./search.tsx";
import { remoteAgentInList } from "../peer-names.ts";
import { agentName } from "../agent-names.ts";

/** What the plus of the list starts. */
export function NewItems() {
	const s = store;
	return (
		<>
			<DropdownMenuItem onClick={() => void s.newConversation()}><MessageSquarePlusIcon />New conversation</DropdownMenuItem>
			<DropdownMenuItem onClick={() => ((s.newAgent = true), s.touch())}><UserPlusIcon />New agent…</DropdownMenuItem>
		</>
	);
}

/** Beside the window's buttons, over the agent list: search and what can be started, nothing that picks an agent. */
export function AgentListTools() {
	const s = useModel(store);
	const all = s.openChats.size ? "Collapse all chats" : "Expand all chats";
	return (
		<SidebarMenu className="[-webkit-app-region:no-drag] ml-auto w-auto">
			<SidebarMenuItem className="flex items-center gap-0.5">
				<HoverTooltip>
					<TooltipTrigger render={<Button variant="ghost" size="icon-sm" data-action="all-chats" aria-label={all} disabled={s.waitingForDaemon} onClick={() => s.toggleAllChats()} />}>
						{s.openChats.size ? <ChevronsDownUpIcon /> : <ChevronsUpDownIcon />}
					</TooltipTrigger>
					<TooltipContent side="bottom">{all}</TooltipContent>
				</HoverTooltip>
				<SidebarSearchTrigger />
				<AddMenu label="New" disabled={s.waitingForDaemon}>
					<NewItems />
				</AddMenu>
			</SidebarMenuItem>
		</SidebarMenu>
	);
}

/** The agent's menu, and where the list shows it. Its agent is marked meanwhile (`closed` ends that), so no entry names it. */
async function menu(a: AgentInfo, closed: () => void): Promise<void> {
	const s = store;
	const pin = s.resolvedFavorites().find((f) => f.kind === "agent" && f.agent === a.id);
	const at = s.agentSections.find((x) => x.agents.includes(a.id));
	const sections: MenuEntry[] = [
		...s.agentSections.map((x) => ({ id: `section:${x.name}`, label: x.name, checked: x === at })),
		...(at ? [{ id: "no-section", label: "No section" }] : []),
		{ id: "new-section", label: "New section…" },
	];
	const picked = await contextMenu(
		[
			{ id: "top", label: pin ? "Unpin from the top" : "Pin to the top" },
			{ id: "section", label: "Move to section", items: sections },
			...(s.hasChatOrder(a.id) ? [{ id: "newest", label: "Newest chats first" }] : []),
			{ id: "sep-list", label: "", separator: true },
			...agentItems(a, true).map((i) => (i.id === "remove" ? { ...i, label: "Remove…" } : i)),
		],
	);
	closed();
	if (picked === "top") return void (pin ? s.removeFavorite(pin.id) : s.pinAgent(a.id));
	if (picked === "newest") return s.forgetChatOrder(a.id);
	if (picked === "no-section") return s.moveToSection(a.id, undefined);
	if (picked?.startsWith("section:")) return s.moveToSection(a.id, picked.slice("section:".length));
	if (picked === "new-section") {
		const name = await s.pick({ title: `New section with ${agentName(a.id)}`, items: [], free: true, placeholder: "Section name" });
		if (name?.trim()) s.moveToSection(a.id, name.trim());
		return;
	}
	// A pinned agent has no line to type a name in.
	if (picked === "rename" && pin) {
		const name = agentName(a.id);
		const to = await s.pick({ title: `Rename ${name}`, items: [], free: true, rename: true, placeholder: "New name", initial: name, selected: name.length });
		if (to?.trim()) await s.nameAgent(a.id, to);
		return;
	}
	await agentPicked(a, picked);
}

/** What the second line says: what the agent needs, else the last thing said in its latest conversation. */
function lastLine(a: AgentInfo, c: Conversation | undefined): { text: string; tone?: string } {
	const standing = store.standing(a.id);
	if (standing === "waits") return { text: "Needs you", tone: "text-warn" };
	if (standing === "failed") return { text: "Failed", tone: "text-destructive" };
	const said = c && store.conversationPreview(a.id, c.session)?.messages.at(-1)?.text;
	if (!said) return { text: a.description || "No messages yet" };
	// Which computer a peer's agent is on stays in front: two of them can have the same name.
	const computer = remoteAgentInList(a.id)?.computer;
	return { text: computer ? `${computer} · ${stripMarkdown(said)}` : stripMarkdown(said) };
}

function useAgentLine(a: AgentInfo) {
	const s = useModel(store);
	useModel(PREVIEWS);
	const latest = s.agentConversations(a.id)[0];
	const peer = s.isPeerTarget(a.id);
	useEffect(() => {
		if (latest?.tasks && !peer) void s.loadConversationPreview(a.id, latest.session);
	}, [s, a.id, peer, latest?.session, latest?.last, latest?.tasks]);
	const front = s.active;
	const [marked, setMarked] = useState(false);
	return {
		latest,
		/** What the row or tile whose menu is open wears. */
		mark: marked ? "bg-sidebar-accent text-sidebar-accent-foreground ring-1 ring-sidebar-ring ring-inset" : undefined,
		onContextMenu: (e: MouseEvent) => {
			e.preventDefault();
			setMarked(true);
			void menu(a, () => setMarked(false));
		},
		on: front !== undefined && (front.kind === "settings" ? s.agentSettings()?.id === a.id : (front.kind === "chat" || front.kind === "peer-chat") && front.agent === a.id),
		status: s.agentTileStatus(a.id),
		open: () => {
			void s.openAgent(a.id);
		},
	};
}

/** After this long without a word an agent's eyes are shut, until the pointer comes near. */
const ASLEEP_MS = 3 * 24 * 60 * 60 * 1000;
function moodOf(status: TileStatus, last?: number): FaceMood {
	if (status.waits || status.failed) return "waiting";
	if (status.working) return "working";
	if (status.unread) return "happy";
	return last && Date.now() - last > ASLEEP_MS ? "asleep" : "idle";
}

function Face({ a, size, ring, last }: { a: AgentInfo; size: "lg" | "xl"; ring?: string; last?: number }) {
	const s = store;
	const status = s.agentTileStatus(a.id);
	const edit = s.editingAgent?.id === a.id && s.editingAgent.what === "color";
	return (
		<span className="group/tile relative flex shrink-0">
			<AgentAvatar agent={a} size="lg" alive mood={moodOf(status, last)} className={size === "xl" ? "size-14 rounded-xl text-xl after:rounded-xl *:rounded-xl *:text-xl max-md:size-20! max-md:rounded-2xl max-md:text-3xl max-md:after:rounded-2xl max-md:*:rounded-2xl max-md:*:text-3xl" : "max-md:size-12! max-md:rounded-xl max-md:text-lg max-md:after:rounded-xl max-md:*:rounded-xl max-md:*:text-lg"} />
			<TileBadges status={status} ringClass={ring} />
			{edit ? (
				<span onClick={(e) => e.stopPropagation()}><AgentAvatarPicker
					agent={a}
					open
					onOpenChange={(now) => now || s.doneEditingAgent()}
					onSave={(change) => void s.avatarAgent(a.id, change)}
					nativeButton={false}
					trigger={<span aria-hidden tabIndex={-1} className="pointer-events-none absolute inset-0" />}
				/></span>
			) : null}
		</span>
	);
}

/** Shows and hides an agent's conversations under it. */
function ChatsToggle({ a, className }: { a: AgentInfo; className?: string }) {
	const open = store.openChats.has(a.id);
	return (
		<Button
			variant="ghost"
			size="icon-sm"
			data-action="chats"
			aria-expanded={open}
			aria-label={`Conversations of ${agentName(a.id)}`}
			className={cn("absolute text-faint hover:text-foreground aria-expanded:bg-transparent max-md:rounded-full", className)}
			onClick={() => store.toggleChats(a.id)}
		>
			<ChevronRightIcon className={cn("transition-transform duration-150 motion-reduce:transition-none", open && "rotate-90")} />
		</Button>
	);
}

/** Starts a conversation with an agent, beside its `ChatsToggle`. */
function NewChat({ a, className }: { a: AgentInfo; className?: string }) {
	return (
		<Button variant="ghost" size="icon-sm" data-action="start-chat" title="New conversation" aria-label={`New conversation with ${agentName(a.id)}`} className={cn("absolute text-faint hover:text-foreground max-md:rounded-full", className)} onClick={() => void store.openDraft({ agent: a.id })}>
			<PlusIcon />
		</Button>
	);
}

/** How many of an agent's conversations show before the rest is asked for. */
const CHATS_SHOWN = 8;

/** An agent's conversations, under it: pinned first, then the newest or as the owner put them, and the archived ones when asked for. */
function AgentChats({ a }: { a: AgentInfo }) {
	const s = store;
	const [all, setAll] = useState(false);
	const [old, setOld] = useState(false);
	const sorted = s.orderedChats(a.id);
	const archived = s.agentConversations(a.id, true);
	const row = (c: Conversation) => <ChatRow key={c.session} agent={a.id} c={c} />;
	/** Rows change places among the pinned, or among the others. */
	const movable = (c: Conversation) => <MovableChat key={c.session} a={a} c={c} row={sorted.filter((x) => x.pinned === c.pinned)} />;
	const action = (label: ReactNode, icon: ReactNode, onClick: () => void, slot: string) => (
		<SidebarMenuSubItem>
			<SidebarMenuSubButton render={<button type="button" />} data-action={slot} className="w-full text-faint max-md:h-11 max-md:text-base [&>svg]:text-faint" onClick={onClick}>{icon}<span className="truncate">{label}</span></SidebarMenuSubButton>
		</SidebarMenuSubItem>
	);
	return (
		<SidebarMenuSub data-slot="agent-chats" className="mr-1 ml-7 pr-0 max-md:ml-8">
			{(all ? sorted : sorted.slice(0, CHATS_SHOWN)).map(movable)}
			{!all && sorted.length > CHATS_SHOWN ? action(`Show ${sorted.length - CHATS_SHOWN} more`, <ChevronDownIcon />, () => setAll(true), "more-chats") : null}
			{archived.length ? action(`Archived (${archived.length})`, <ArchiveIcon />, () => setOld(!old), "archived") : null}
			{old ? archived.map(row) : null}
		</SidebarMenuSub>
	);
}

function MovableChat({ a, c, row }: { a: AgentInfo; c: Conversation; row: Conversation[] }) {
	const s = store;
	const drag = useReorder({
		kind: `chat:${a.id}:${c.pinned}`,
		id: c.session,
		item: { agent: a.id, session: c.session },
		place: (session, after) => s.placeChat(a.id, session, c.session, after),
		step: (by) => {
			const next = row[row.findIndex((x) => x.session === c.session) + by];
			if (next) s.placeChat(a.id, c.session, next.session, by > 0);
		},
	});
	return <ChatRow agent={a.id} c={c} drag={drag} />;
}

/** An agent changes places with every other of this pine's: `row` is where the arrow keys take it. */
function useAgentReorder(a: AgentInfo, row: AgentInfo[], across?: boolean) {
	return useReorder({
		kind: "agent",
		id: a.id,
		item: { agent: a.id },
		across,
		place: (id, after) => store.placeAgent(id, a.id, after),
		step: (by) => {
			const next = row[row.findIndex((x) => x.id === a.id) + by];
			if (next) store.placeAgent(a.id, next.id, by > 0);
		},
	});
}

function PinnedAgent({ a, row }: { a: AgentInfo; row: AgentInfo[] }) {
	const drag = useAgentReorder(a, row, true);
	const { on, open, latest, status, mark, onContextMenu } = useAgentLine(a);
	const says = tileStatusSummary(status);
	return (
		<div {...drag}>
		<Button
			variant="ghost"
			data-slot="agent-pin"
			data-agent={a.id}
			aria-current={on || undefined}
			aria-label={says ? `${agentName(a.id)}, ${says}` : agentName(a.id)}
			className={cn("h-auto w-20 flex-col gap-1.5 px-1 pt-2 pb-9 font-normal max-md:w-32 max-md:gap-2.5 max-md:pb-11", on && "md:bg-sidebar-accent md:text-sidebar-accent-foreground", mark)}
			onClick={open}
			onContextMenu={onContextMenu}
		>
			<Face a={a} size="xl" last={latest?.last} />
			<span className="w-full truncate text-xs max-md:text-base">{agentName(a.id)}</span>
		</Button>
		<NewChat a={a} className="right-1/2 bottom-1 max-md:bottom-0.5 max-md:size-10" />
		<ChatsToggle a={a} className="bottom-1 left-1/2 max-md:bottom-0.5 max-md:size-10" />
		</div>
	);
}

function AgentLine({ a, row }: { a: AgentInfo; row: AgentInfo[] }) {
	const s = store;
	const { className, ...drag } = useAgentReorder(a, row);
	// A peer's agent has no place of its own to keep: they stand as their pines list them.
	const fixed = s.isPeerTarget(a.id);
	const { on, open, latest, status, mark, onContextMenu } = useAgentLine(a);
	const line = lastLine(a, latest);
	const chats = s.openChats.has(a.id);
	const says = tileStatusSummary(status);
	if (s.editingAgent?.id === a.id && s.editingAgent.what === "rename") {
		return (
			<SidebarMenuItem className="flex h-14 items-center gap-2.5 px-2">
				<Face a={a} size="lg" />
				<AgentNameInput id={a.id} agents={s.agents} className="h-8" onDone={(name) => (s.doneEditingAgent(), name !== undefined && void s.nameAgent(a.id, name))} />
			</SidebarMenuItem>
		);
	}
	return (
		<SidebarMenuItem>
			<div {...(fixed ? carrying({ agent: a.id }) : drag)} className={className}>
			<SidebarMenuButton
				data-slot="agent-row"
				data-agent={a.id}
				isActive={on && !(chats && s.active?.kind === "chat")}
				aria-description={says || undefined}
				className={cn("h-14 gap-2.5 pr-16 max-md:h-18.5 max-md:gap-3.5 max-md:px-3 max-md:pr-22 max-md:data-active:bg-transparent", mark)}
				onClick={open}
				onContextMenu={onContextMenu}
			>
				<Face a={a} size="lg" last={latest?.last} />
				<span className="flex min-w-0 flex-1 flex-col">
					<span className="truncate font-medium text-foreground max-md:text-[17px] max-md:leading-6">{remoteAgentInList(a.id)?.title ?? agentName(a.id)}</span>
					<span className={cn("truncate text-xs font-normal text-muted-foreground max-md:text-[15px] max-md:leading-5", line.tone)}>{line.text}</span>
				</span>
			</SidebarMenuButton>
			<NewChat a={a} className="top-3.5 right-8 max-md:top-4.25 max-md:right-11 max-md:size-10" />
			<ChatsToggle a={a} className="top-3.5 right-1 max-md:top-4.25 max-md:size-10" />
			</div>
			{chats ? <AgentChats a={a} /> : null}
		</SidebarMenuItem>
	);
}

function Section({ name, agents }: { name?: string; agents: AgentInfo[] }) {
	const s = store;
	if (!agents.length) return null;
	const folded = name !== undefined && s.sectionFolded(name);
	// Folded, it says for its agents what one of them calls for.
	const calls = folded ? mostStanding(agents.map((a) => s.standing(a.id))) : undefined;
	const sectionMenu = async () => {
		if (!name || !s.agentSections.some((x) => x.name === name)) return;
		const picked = await contextMenu([
			{ id: "rename", label: "Rename…" },
			{ id: "remove", label: "Remove section" },
		]);
		if (picked === "remove") s.renameSection(name, undefined);
		if (picked === "rename") {
			const to = await s.pick({ title: `Rename ${name}`, items: [], free: true, rename: true, placeholder: "Section name", initial: name, selected: name.length });
			if (to?.trim()) s.renameSection(name, to.trim());
		}
	};
	return (
		<SidebarGroup className="py-1">
			{name ? (
				<SidebarGroupLabel
					render={<button type="button" />}
					data-slot="agent-section"
					aria-expanded={!folded}
					className="gap-1.5 hover:text-foreground max-md:h-11 max-md:px-3 max-md:text-base"
					onClick={() => s.foldSection(name)}
					onContextMenu={(e) => (e.preventDefault(), void sectionMenu())}
				>
					<span className="truncate">{name}</span>
					<ChevronRightIcon className={cn("size-3.5! text-faint transition-transform duration-150 motion-reduce:transition-none", !folded && "rotate-90")} />
					{folded ? <span className="font-normal text-faint tabular-nums">{agents.length}</span> : null}
					{calls ? <StatusMark standing={calls} /> : null}
				</SidebarGroupLabel>
			) : null}
			{folded ? null : <SidebarMenu className="gap-0.5">{agents.map((a) => <AgentLine key={a.id} a={a} row={agents} />)}</SidebarMenu>}
		</SidebarGroup>
	);
}

/** Every agent once: the pinned ones large at the top, the rest under the owner's sections. */
export function AgentListBody() {
	const s = useModel(store);
	if (s.waitingForDaemon || (s.conversations.size === 0 && s.agents.length > 0)) return <AgentsSkeleton />;
	const pinned = s.resolvedFavorites().flatMap((f) => (f.kind === "agent" ? (s.sidebarAgent(f.agent) ?? []) : []));
	const top = new Set(pinned.map((a) => a.id));
	const rest = s.orderedAgents().filter((a) => !top.has(a.id));
	const placed = new Set(s.agentSections.flatMap((x) => x.agents));
	const peers = s.peerAgents.flatMap((p) => (top.has(p.target) ? [] : (s.sidebarAgent(p.target) ?? [])));
	return (
		<div data-slot="agent-list" className="flex flex-col pb-2">
			{pinned.length ? <div className="flex flex-wrap justify-center gap-1 px-2 pb-1">{pinned.map((a) => <PinnedAgent key={a.id} a={a} row={pinned} />)}</div> : null}
			{pinned.filter((a) => s.openChats.has(a.id)).map((a) => (
				<SidebarGroup key={a.id} className="py-1">
					{pinned.length > 1 ? <SidebarGroupLabel>{agentName(a.id)}</SidebarGroupLabel> : null}
					<SidebarMenu><SidebarMenuItem><AgentChats a={a} /></SidebarMenuItem></SidebarMenu>
				</SidebarGroup>
			))}
			{s.agentSections.map((x) => <Section key={x.name} name={x.name} agents={x.agents.flatMap((id) => rest.find((a) => a.id === id) ?? [])} />)}
			<Section name={s.agentSections.length ? "Other agents" : undefined} agents={rest.filter((a) => !placed.has(a.id))} />
			<Section name="Peers" agents={peers} />
		</div>
	);
}

/** The conversation in front, in the title bar: its agent and title. A click shows the agent's conversations in the side bar. */
export function ConversationTitle({ item, front, noDrag }: { item: string; front: boolean; noDrag?: boolean }) {
	const s = useModel(store);
	const { open, setOpen } = useSidebar();
	const tab = s.tabOf(item);
	const a = tab && s.sidebarAgent(tab.agent);
	if (!tab || !a) return null;
	const c = s.agentConversations(a.id).find((x) => x.session === tab.session);
	return (
		<Button
			variant="ghost"
			size="sm"
			data-slot="conversation-title"
			title="Show its conversations in the sidebar"
			className={cn("min-w-0 shrink rounded-full px-2.5", !front && "opacity-60", noDrag && "[-webkit-app-region:no-drag]")}
			onClick={() => {
				if (!front) return s.front(item);
				if (!open) setOpen(true);
				s.toggleChats(a.id, true);
			}}
			onContextMenu={(e) => (e.preventDefault(), c && void contextMenu(conversationItems(c, a.id)).then((picked) => conversationPicked(a.id, c, picked)))}
		>
			<AgentAvatar agent={a} size="xs" />
			<span className="max-w-1/2 shrink-0 truncate">{agentName(a.id)}</span>
			<span className="min-w-0 truncate font-normal text-muted-foreground"><Title agent={a.id} session={tab.session} /></span>
		</Button>
	);
}
