import { Listbox } from "@ui-sdk/react/listbox";
import { type ReactNode, useContext, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon, PlusIcon } from "lucide-react";
import { cn } from "cn";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SidebarMenu, SidebarMenuAction, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentAvatar } from "@/components/agent-avatar";
import { AgentAvatarPicker, AgentNameInput } from "@/components/agent-identity";
import { HoverTooltip, useCanHover } from "@/components/hover-tooltip";
import { contextMenu } from "@/components/page-menu";
import { SectionColorPicker } from "@/components/section-color-picker";
import { StatusMark } from "@/components/status-mark";
import { SubscriptionPill } from "@/components/subscription-pill";
import type { AgentInfo } from "../api.ts";
import { sectionStanding, type Threaded } from "../lenses.ts";
import { LISTBOX } from "../lists.tsx";
import { store } from "../model.ts";
import { agentSectionKey, groupSectionKey, sectionTintStyle } from "../section-colors.ts";
import { plural, shortAgo } from "../text.ts";
import { AgentLineActions, FoldLine } from "./section.tsx";
import { agentItems, agentMenu, agentPicked } from "./agent-menu.ts";
import { DROP_TARGET, endDrag, startDrag, useDrop } from "./drag.ts";
import { agentRail, conversationItems, conversationPicked, ConversationRow, ConversationsSkeleton, isLastAtDepth, PAIR_ROOM, REVEAL_ACTION, ROW_ACTION, RowMore, rowSlot, rowsPick, SubtaskRow, treeRail, UNDER_ACTIONS, WideSlot } from "./rows.tsx";

/**
 * A group of an agent's conversations: its line folds it, by the chevron at its start as every line does (Enter or
 * Space where the keyboard is on it), and is where conversations are dropped; under it its conversations sit along a
 * tree rail, each with its branches. When empty it keeps its row, count, drop target and actions, with no disclosure
 * or rail until a conversation is placed in it. Its right click and More are the group's menu. Folded, its line shows
 * what its conversations call for; open, only that one waits, since its rows show the rest.
 */
export function ConversationGroup({ agent, name, folder, rows, sectionKey, children }: { agent: string; name: string; folder?: string; rows: Threaded[]; sectionKey?: string; children?: ReactNode }) {
	const s = store;
	const wide = useContext(WideSlot);
	const colorKey = groupSectionKey(agent, name);
	const searching = s.isSearching();
	const count = rows.length;
	const empty = !children && count === 0;
	const folded = !empty && !searching && (sectionKey ? !s.sectionOpen(sectionKey) : s.folded.has(colorKey));
	const toggle = () => {
		if (empty || searching) return;
		if (sectionKey) s.toggleSection(sectionKey);
		else s.toggleGroupFold(agent, name);
	};
	const color = s.sectionColor(colorKey);
	const [coloring, setColoring] = useState(false);
	const drop = useDrop(agent, name);
	const standing = sectionStanding(s.standing(agent, rows.map((r) => r.c.session)), !folded);
	// What a drag of the group holds: its conversations, each with its branches (which go where it goes).
	const held = rows
		.filter((r) => r.depth === 0 && !r.c.session.endsWith("~u"))
		.map((r) => ({ agent, session: r.c.session, group: r.c.group, pinned: r.c.pinned, zone: s.zoneOf(agent, r.c.session) }));
	const menu = async (where?: { x: number; y: number }) => {
		const picked = await contextMenu(
			[
				{ id: "new", label: `New Conversation in ${name}` },
				{ id: "sep", label: "", separator: true },
				{ id: "rename", label: "Rename…" },
				{ id: "color", label: "Color…" },
				{ id: "remove", label: "Remove Group…", danger: true },
			],
			where,
		);
		if (picked === "new") await s.newConversationIn(agent, name, folder);
		if (picked === "rename") await s.renameGroup(agent, name);
		if (picked === "color") setColoring(true);
		if (picked === "remove") await s.removeGroup(agent, name);
	};
	const line = (
		<SidebarMenu>
			{/* The group is picked up by its line, and takes its conversations along: onto another group, out of any (the agent's line), onto Pinned. */}
			<SidebarMenuItem onContextMenu={(e) => (e.preventDefault(), void menu())} draggable={held.length > 0} onDragStart={(e) => startDrag(e, held, name, name)} onDragEnd={endDrag}>
				<SectionColorPicker label={name} color={color} open={coloring} onOpenChange={setColoring} onChange={(next) => s.setSectionColor(colorKey, next)} trigger={<span aria-hidden tabIndex={-1} className="pointer-events-none absolute top-1 left-2 size-6" />} />
				{/* Room for both buttons with the pointer or the keyboard on the line (see the agent's line). */}
				<FoldLine foldable={!empty} className={PAIR_ROOM} title={`${name}: ${count === 1 ? "1 conversation" : `${count} conversations`}, kept even when unused`}>
					{!searching && (
						<span data-slot="row-slot" className={rowSlot(wide)}>
							{empty ? null : folded ? <ChevronRightIcon className="text-faint" /> : <ChevronDownIcon className="text-faint" />}
						</span>
					)}
					<span data-slot="group-label" className="min-w-0 flex-1 truncate font-medium text-sidebar-section group-hover/menu-button:text-sidebar-accent-foreground">{name}</span>
					{standing ? <StatusMark standing={standing} /> : null}
				</FoldLine>
				<SidebarMenuBadge className={cn("top-1.5 right-1.5 text-faint", UNDER_ACTIONS)}>{count}</SidebarMenuBadge>
				<RowMore paired data-group-action="more" title={name} tip={`Rename, color or remove ${name}`} onMenu={menu} />
				<HoverTooltip><TooltipTrigger render={<SidebarMenuAction showOnHover className={cn(ROW_ACTION, REVEAL_ACTION)} data-group-action="new" onClick={() => void s.newConversationIn(agent, name, folder)} aria-label={`New conversation in ${name}`} />}><PlusIcon /></TooltipTrigger><TooltipContent>{`New conversation in ${name}`}</TooltipContent></HoverTooltip>
			</SidebarMenuItem>
		</SidebarMenu>
	);
	if (empty) {
		return (
			<div
				data-slot="conversation-group"
				data-section={sectionKey ?? colorKey}
				data-empty=""
				data-section-tinted={color ? "" : undefined}
				style={sectionTintStyle(color)}
				{...drop}
				className={cn("flex flex-col", DROP_TARGET)}
			>
				{line}
			</div>
		);
	}
	return (
		<Collapsible
			open={!folded}
			onOpenChange={toggle}
			render={
				<div
					data-slot="conversation-group"
					data-section={sectionKey ?? colorKey}
					data-state={folded ? "closed" : "open"}
					data-section-tinted={color ? "" : undefined}
					style={sectionTintStyle(color)}
					{...drop}
					className={cn("flex flex-col", DROP_TARGET)}
				/>
			}
		>
			{line}
			<CollapsibleContent className={wide ? agentRail(s.sidebarLayout, true, false, Boolean(children)) : treeRail(s.sidebarLayout, true, Boolean(children))}>
				<WideSlot value={false}>
					{children ?? (
						<Listbox aria-label={`Conversations in ${name}`} className="outline-none" {...LISTBOX} {...rowsPick()} render={<SidebarMenu />}>
							{rows.map(({ c, depth }, i) => <ConversationRow key={c.session} agent={agent} c={c} depth={depth} last={isLastAtDepth(rows, i)} hasChild={(rows[i + 1]?.depth ?? 0) > depth} />)}
						</Listbox>
					)}
				</WideSlot>
			</CollapsibleContent>
		</Collapsible>
	);
}

/** An agent's ephemeral sessions (`_t...`), always grouped last underneath its other groups and conversations. */
export function EphemeralGroup({ agent, rows, sectionKey }: { agent: string; rows: Threaded[]; sectionKey?: string }) {
	const s = store;
	const wide = useContext(WideSlot);
	const key = sectionKey ?? `agent:${agent}/ephemeral`;
	const searching = s.isSearching();
	const open = searching || s.sectionOpen(key);
	const standing = sectionStanding(s.standing(agent, rows.map((r) => r.c.session)), open);
	const count = rows.length;
	return (
		<Collapsible
			open={open}
			onOpenChange={() => !searching && s.toggleSection(key)}
			render={<div data-slot="ephemeral-group" data-section={key} data-state={open ? "open" : "closed"} className="flex flex-col" />}
		>
			<SidebarMenu>
				<SidebarMenuItem>
					<FoldLine className="pr-8" title={`Ephemeral: ${plural(count, "session")}`}>
						{!searching && <span data-slot="row-slot" className={rowSlot(wide)}>{open ? <ChevronDownIcon className="text-faint" /> : <ChevronRightIcon className="text-faint" />}</span>}
						<span data-slot="group-label" className="min-w-0 flex-1 truncate font-medium text-sidebar-section group-hover/menu-button:text-sidebar-accent-foreground">Ephemeral</span>
						{standing ? <StatusMark standing={standing} /> : null}
					</FoldLine>
					<SidebarMenuBadge className="top-1.5 right-1.5 text-faint">{count}</SidebarMenuBadge>
				</SidebarMenuItem>
			</SidebarMenu>
			<CollapsibleContent className={(wide ? agentRail : treeRail)(s.sidebarLayout, true)}>
				<WideSlot value={false}>
					<Listbox aria-label={`Ephemeral conversations with ${agent}`} className="outline-none" {...LISTBOX} {...rowsPick()} render={<SidebarMenu />}>
						{rows.map(({ c, depth }, i) => <ConversationRow key={c.session} agent={agent} c={c} depth={depth} last={isLastAtDepth(rows, i)} hasChild={(rows[i + 1]?.depth ?? 0) > depth} />)}
					</Listbox>
				</WideSlot>
			</CollapsibleContent>
		</Collapsible>
	);
}

/** The conversations of the agent the side bar shows: its groups, then the others, then ephemeral; with `skeleton`, their shape while they load. */
export function AgentConversations(props: { skeleton?: false; a: AgentInfo } | { skeleton: true; a?: AgentInfo }) {
	if (props.skeleton) return <ConversationsSkeleton />;
	return <Conversations a={props.a} />;
}

function Conversations({ a }: { a: AgentInfo }) {
	const s = store;
	const { head, groups, rest, ephemeral } = s.agentBody(a.id);
	const looseDrop = useDrop(a.id, null);
	const ownDrop = useDrop(a.id, null);
	const pick = rowsPick();
	return (
		<>
			{head.length ? (
				<div data-slot="own-conversation" {...ownDrop} className={DROP_TARGET}>
					<Listbox aria-label={`${a.id}'s own conversation`} className="outline-none" {...LISTBOX} {...pick} render={<SidebarMenu />}>
						{head.map(({ c, depth }, i) => <ConversationRow key={c.session} agent={a.id} c={c} depth={depth} last={isLastAtDepth(head, i)} hasChild={(head[i + 1]?.depth ?? 0) > depth} />)}
					</Listbox>
				</div>
			) : null}
			{groups.map((g) => <ConversationGroup key={g.name} agent={a.id} name={g.name} rows={g.rows} />)}
			{rest.length ? (
				<div data-slot="loose-conversations" {...looseDrop} className={DROP_TARGET}>
					<Listbox aria-label={`Conversations with ${a.id}`} className="outline-none" {...LISTBOX} {...pick} render={<SidebarMenu />}>
						{rest.map(({ c, depth }, i) => <ConversationRow key={c.session} agent={a.id} c={c} depth={depth} last={isLastAtDepth(rest, i)} hasChild={(rest[i + 1]?.depth ?? 0) > depth} />)}
					</Listbox>
				</div>
			) : null}
			{ephemeral.length ? <EphemeralGroup agent={a.id} rows={ephemeral} /> : null}
		</>
	);
}


/**
 * An agent in the list by agent: its line, then its conversations. The line folds them and is the agent itself: its
 * avatar, its name and what it is for, what its conversations call for, and its own buttons (a new conversation,
 * More). Its right click and More are the agent's menu (`agentItems`); from it the name turns into a field on the
 * line and the avatar's colors open over the avatar. A conversation dropped on the line leaves its group.
 *
 * An agent that has only its own conversation, and no group, is one line: the line is that conversation. A click
 * opens it, it shows what that conversation's row would (its mark, when it was last used), it has no chevron since
 * nothing folds, and its menu starts with that conversation's own items. Once it has a second conversation or a
 * group, it is a line that folds again.
 *
 * `sessions` are the conversations the filters keep, where a filter is on: the line's mark counts those alone.
 */
export function AgentSection({ a, sessions, children }: { a: AgentInfo; sessions?: string[]; children?: ReactNode }) {
	const s = store;
	const { setOpenMobile } = useSidebar();
	const canHover = useCanHover();
	const key = agentSectionKey(a.id);
	const searching = s.isSearching();
	const only = children ? undefined : s.soleConversation(a.id);
	const open = searching || s.sectionOpen(key);
	const standing = s.standing(a.id, sessions);
	const mark = only ? standing : sectionStanding(standing, open);
	const isPeer = s.isPeerTarget(a.id);
	const editing = !isPeer && s.editingAgent?.id === a.id ? s.editingAgent.what : undefined;
	const drop = useDrop(a.id, null);
	const what = a.description || a.model;
	const count = isPeer ? s.peerChats.filter((c) => c.target === a.id).length : (s.conversations.get(a.id) ?? []).length;
	const front = only && s.active?.kind === "chat" && s.active.agent === a.id && s.active.session === only.session;
	const menu = async (where?: { x: number; y: number }) => {
		if (!only) return agentMenu(a, where);
		const own = conversationItems(only, false)
			.filter((i) => !("separator" in i && i.separator) && i.id !== "remove")
			.map((i) => ({ ...i, id: `conv:${i.id}`, label: i.id === "rename" ? "Rename Conversation…" : i.label }));
		const picked = await contextMenu([...own, { id: "sep-conversation", label: "", separator: true }, ...agentItems(a)], where);
		if (picked?.startsWith("conv:")) return conversationPicked(a.id, only, picked.slice("conv:".length));
		await agentPicked(a, picked);
	};
	const hasSubs = Boolean(a.subscriptions);
	const pill = hasSubs ? (
		<SubscriptionPill
			agent={a.id}
			count={a.subscriptions!}
			paused={Boolean(a.subscriptionsPaused)}
			disabled={s.pausingSubscriptions.has(a.id)}
			onToggle={() => void s.setSubscriptionsPaused(a.id, !a.subscriptionsPaused)}
			className="relative z-1"
		/>
	) : null;
	const label = (
		<span data-slot="agent-label" className="flex min-w-0 flex-1 items-center gap-1.5">
			<span data-slot="agent-name" className="min-w-0 flex-initial truncate font-semibold text-sidebar-section group-hover/menu-button:text-sidebar-accent-foreground group-data-active/menu-button:text-sidebar-accent-foreground">{a.id}</span>
			{!only && !searching ? (open ? <ChevronDownIcon className="text-faint" /> : <ChevronRightIcon className="text-faint" />) : null}
			{what ? <span className="min-w-0 flex-1 truncate text-xs text-sidebar-section/70">{what}</span> : null}
		</span>
	);
	const line = (
		<SidebarMenu>
			<SidebarMenuItem {...drop} className={DROP_TARGET} onContextMenu={(e) => (e.preventDefault(), void menu())}>
				{!isPeer ? <AgentAvatarPicker agent={a} open={editing === "color"} onOpenChange={(now) => now || s.doneEditingAgent()} onChange={(c) => void s.colorAgent(a.id, c)} onInitials={(i) => void s.initialsAgent(a.id, i)} nativeButton={false} trigger={<span aria-hidden tabIndex={-1} className="pointer-events-none absolute top-1 left-2 size-6" />} /> : null}
				{editing === "rename" ? (
					<div className="flex h-8 items-center gap-2 px-2">
						<AgentAvatar agent={a} size="sm" />
						<AgentNameInput id={a.id} className="h-7" onDone={(to) => (s.doneEditingAgent(), to && void s.renameAgent(a.id, to))} />
					</div>
				) : (
					<>
						{searching && !only ? (
							<div data-slot="agent-line" className={cn("flex h-8 items-center gap-2 pr-8 pl-2 text-sm", PAIR_ROOM)}>
								<AgentAvatar agent={a} size="sm" />
								{label}
								{pill}
								{mark ? <StatusMark standing={mark} /> : null}
							</div>
						) : hasSubs ? (
							// A button cannot hold a button: the row button stretches across the line (`after:inset-0`) while
							// the subscription pill sits as a sibling (`relative z-1`) directly after the agent's name.
							<div
								data-active={front || undefined}
								data-preview-trigger={only ? "sidebar" : undefined}
								data-agent={only ? a.id : undefined}
								data-session={only ? only.session : undefined}
								className={cn(
									"peer/menu-button group/menu-button relative flex h-8 w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md p-2 text-left text-sm transition-[width,height,padding] group-has-data-[sidebar=menu-action]/menu-item:pr-8 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground",
									PAIR_ROOM,
								)}
							>
								{only ? (
									<button
										type="button"
										data-slot="agent-line"
										data-agent={a.id}
										data-session={only.session}
										className="flex min-w-0 shrink items-center gap-2 outline-hidden after:absolute after:inset-0 after:content-['']"
										title={canHover && s.hoverPreviews ? undefined : `${a.id}: ${a.description || "no description"}\n${a.model} · ${a.mode}`}
										onClick={() => (setOpenMobile(false), void s.openFromSidebar(a.id, only.session))}
									>
										<AgentAvatar agent={a} size="sm" />
										<span data-slot="agent-name" className={cn("min-w-0 truncate font-semibold text-sidebar-section group-hover/menu-button:text-sidebar-accent-foreground group-data-active/menu-button:text-sidebar-accent-foreground", a.subscriptionsPaused && "opacity-70")}>{a.id}</span>
									</button>
								) : (
									<CollapsibleTrigger
										render={
											<button
												type="button"
												data-slot="agent-line"
												className="flex min-w-0 shrink items-center gap-1.5 outline-hidden after:absolute after:inset-0 after:content-[''] [&_svg]:size-4 [&_svg]:shrink-0"
												title={`${a.id}: ${a.description || "no description"}\n${a.model} · ${a.mode}\n${plural(count, "conversation")}`}
											/>
										}
									>
										<AgentAvatar agent={a} size="sm" className="mr-0.5" />
										<span data-slot="agent-name" className={cn("min-w-0 truncate font-semibold text-sidebar-section group-hover/menu-button:text-sidebar-accent-foreground group-data-active/menu-button:text-sidebar-accent-foreground", a.subscriptionsPaused && "opacity-70")}>{a.id}</span>
										{open ? <ChevronDownIcon className="text-faint" /> : <ChevronRightIcon className="text-faint" />}
									</CollapsibleTrigger>
								)}
								{pill}
								{what ? <span className="pointer-events-none min-w-0 flex-1 truncate text-xs text-sidebar-section/70">{what}</span> : <span className="flex-1" />}
								{mark ? <StatusMark standing={mark} className="pointer-events-none" /> : only && only.tasks ? <span data-slot="row-time" className="pointer-events-none flex-none text-xs text-faint tabular-nums">{shortAgo(only.last)}</span> : null}
							</div>
						) : only ? (
							<SidebarMenuButton data-slot="agent-line" data-preview-trigger="sidebar" data-agent={a.id} data-session={only.session} isActive={Boolean(front)} className={PAIR_ROOM} title={canHover && s.hoverPreviews ? undefined : `${a.id}: ${a.description || "no description"}\n${a.model} · ${a.mode}`} onClick={() => (setOpenMobile(false), void s.openFromSidebar(a.id, only.session))}>
								<AgentAvatar agent={a} size="sm" />
								{label}
								{mark ? <StatusMark standing={mark} /> : only.tasks ? <span data-slot="row-time" className="flex-none text-xs text-faint tabular-nums">{shortAgo(only.last)}</span> : null}
							</SidebarMenuButton>
						) : (
							<CollapsibleTrigger render={<SidebarMenuButton data-slot="agent-line" className={PAIR_ROOM} title={`${a.id}: ${a.description || "no description"}\n${a.model} · ${a.mode}\n${plural(count, "conversation")}`} />}>
								<AgentAvatar agent={a} size="sm" />
								{label}
								{mark ? <StatusMark standing={mark} /> : null}
							</CollapsibleTrigger>
						)}
						<AgentLineActions id={a.id} onMenu={menu} />
					</>
				)}
			</SidebarMenuItem>
		</SidebarMenu>
	);
	if (only) {
		const subs = s.subtasksOf(a.id, only.session);
		return (
			<div data-slot="agent-section" data-section={key} data-agent={a.id} data-only="" className="flex flex-col">
				{line}
				{subs.length ? (
					<div className={agentRail(s.sidebarLayout, true, true)}>
						<Listbox aria-label={`Running sub-tasks of ${a.id}`} className="outline-none" {...LISTBOX} {...rowsPick()} render={<SidebarMenu />}>
							{subs.map((sub) => <SubtaskRow key={sub.task} sub={sub} />)}
						</Listbox>
					</div>
				) : null}
			</div>
		);
	}
	return (
		<Collapsible open={open} onOpenChange={() => !searching && s.toggleSection(key)} render={<div data-slot="agent-section" data-section={key} data-agent={a.id} data-state={open ? "open" : "closed"} className="flex flex-col" />}>
			{line}
			<CollapsibleContent data-rail={s.sidebarLayout !== "flush" || undefined} className={cn("flex flex-col gap-1", agentRail(s.sidebarLayout, false, false, true))}>
				<WideSlot value={s.sidebarLayout === "flush"}>{children ?? <Conversations a={a} />}</WideSlot>
			</CollapsibleContent>
		</Collapsible>
	);
}
