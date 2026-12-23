import { Listbox } from "@ui-sdk/react/listbox";
import { type ReactNode, useContext, useRef } from "react";
import { ChevronDownIcon, ChevronRightIcon, RadioIcon } from "lucide-react";
import { cn } from "cn";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { TileBadges } from "@/components/activity-row";
import { AgentAvatar } from "@/components/agent-avatar";
import { moodOf } from "@/components/agent-face";
import { AgentAvatarPicker, AgentNameInput } from "@/components/agent-identity";
import { useCanHover } from "@/components/hover-tooltip";
import { contextMenu } from "@/components/page-menu";
import { StatusMark } from "@/components/status-mark";
import { SubscriptionPill } from "@/components/subscription-pill";
import { hasTileStatus, useStatusIndicator } from "../status-visibility.tsx";
import type { AgentInfo } from "../api.ts";
import { sectionStanding, type Threaded } from "../lenses.ts";
import { LISTBOX } from "../lists.tsx";
import { store } from "../model.ts";
import { agentSectionKey } from "../section-colors.ts";
import { plural, shortAgo } from "../text.ts";
import { AgentLineActions, FoldLine } from "./section.tsx";
import { agentItems, agentMenu, agentPicked } from "./agent-menu.ts";
import { DROP_TARGET, useDrop } from "./drag.ts";
import { agentRail, conversationItems, conversationPicked, ConversationRow, ConversationsSkeleton, isLastAtDepth, PAIR_ROOM, rowSlot, rowsPick, SubtaskRow, treeRail, useSidebarLayout, WideSlot, ZoneId } from "./rows.tsx";

/** An agent's ephemeral sessions (`_t...`), always placed last underneath its other conversations. */
export function EphemeralGroup({ agent, rows, sectionKey }: { agent: string; rows: Threaded[]; sectionKey?: string }) {
	const s = store;
	const layout = useSidebarLayout();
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
			<CollapsibleContent className={(wide ? agentRail : treeRail)(layout, true)}>
				<WideSlot value={false}>
					<Listbox aria-label={`Ephemeral conversations with ${agent}`} className="outline-none" {...LISTBOX} {...rowsPick()} render={<SidebarMenu />}>
						{rows.map(({ c, depth }, i) => <ConversationRow key={c.session} agent={agent} c={c} depth={depth} last={isLastAtDepth(rows, i)} hasChild={(rows[i + 1]?.depth ?? 0) > depth} />)}
					</Listbox>
				</WideSlot>
			</CollapsibleContent>
		</Collapsible>
	);
}

/** The conversations of the agent the side bar shows, then ephemeral; with `skeleton`, their shape while they load. */
export function AgentConversations(props: { skeleton?: false; a: AgentInfo } | { skeleton: true; a?: AgentInfo }) {
	if (props.skeleton) return <ConversationsSkeleton />;
	return <Conversations a={props.a} />;
}

function Conversations({ a }: { a: AgentInfo }) {
	const s = store;
	const { head, rest, ephemeral } = s.agentBody(a.id);
	const looseDrop = useDrop(a.id);
	const ownDrop = useDrop(a.id);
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
 * line and the avatar's colors open over the avatar.
 *
 * An agent that has only its own empty conversation is one line: the line is that conversation. A click opens it, it
 * shows what that conversation's row would (its mark, when it was last used), it has no chevron since nothing folds,
 * and its menu starts with that conversation's own items. Once it has a second conversation, it folds again.
 *
 * `sessions` are the conversations the filters (or zone) keep: the line's mark counts those alone.
 */
export function AgentSection({ a, sessions, sectionKey, inZone = false, children }: { a: AgentInfo; sessions?: string[]; sectionKey?: string; inZone?: boolean; children?: ReactNode }) {
	const s = store;
	const layout = useSidebarLayout();
	const { setOpenMobile } = useSidebar();
	const canHover = useCanHover();
	const key = sectionKey ?? agentSectionKey(a.id);
	const searching = s.isSearching();
	const only = children ? undefined : s.soleConversation(a.id);
	const open = searching || s.sectionOpen(key);
	const status = s.agentTileStatus(a.id, only ? [only.session] : sessions);
	const liveCount = s.agentLiveCount(a.id, sessions);
	const liveTitle = liveCount > 0 ? `\nLive · ${plural(liveCount, "participant")} connected` : "";
	const liveMark = liveCount > 0 ? <RadioIcon data-slot="agent-live" aria-label={`Live (${plural(liveCount, "participant")} connected)`} className="size-3.5! shrink-0 text-info" /> : null;
	const mood = a.shape ? moodOf(status, Math.max(0, ...(s.conversations.get(a.id) ?? []).map((c) => c.last ?? 0))) : undefined;
	const avatarBadges = <TileBadges status={status} size="sm" ringClass="ring-sidebar" />;
	const isPeer = s.isPeerTarget(a.id);
	const editing = !isPeer && s.editingAgent?.id === a.id ? s.editingAgent.what : undefined;
	const headerRef = useRef<HTMLLIElement>(null);
	useStatusIndicator(headerRef, {
		agent: a.id,
		full: !only && !sessions,
		sessions: only ? [only.session] : sessions,
		enabled: editing !== "rename" && hasTileStatus(status),
	});
	const drop = useDrop(a.id);
	const what = a.description || a.model;
	const count = sessions ? sessions.length : isPeer ? s.peerChats.filter((c) => c.target === a.id).length : (s.conversations.get(a.id) ?? []).length;
	const zoneId = useContext(ZoneId);
	const draftZone = zoneId && zoneId !== "archive" ? zoneId : undefined;
	const front = only && s.active?.kind === "chat" && s.active.agent === a.id && s.active.session === only.session;
	const menu = async (where?: { x: number; y: number }) => {
		if (!only) return agentMenu(a, where, undefined, draftZone);
		const own = conversationItems(only)
			.filter((i) => !("separator" in i && i.separator) && i.id !== "remove")
			.map((i) => ({ ...i, id: `conv:${i.id}`, label: i.id === "rename" ? "Rename Conversation…" : i.label }));
		const picked = await contextMenu([...own, { id: "sep-conversation", label: "", separator: true }, ...agentItems(a)], where);
		if (picked?.startsWith("conv:")) return conversationPicked(a.id, only, picked.slice("conv:".length));
		await agentPicked(a, picked, undefined, undefined, draftZone);
	};
	const hasSubs = Boolean(a.subscriptions || a.schedules);
	const pill = hasSubs ? (
		<SubscriptionPill
			agent={a.id}
			count={a.subscriptions ?? 0}
			schedules={a.schedules ?? 0}
			paused={Boolean(a.subscriptionsPaused)}
			disabled={s.pausingSubscriptions.has(a.id)}
			onToggle={() => void s.setSubscriptionsPaused(a.id, !a.subscriptionsPaused)}
			className="relative z-1"
		/>
	) : null;
	const label = (
		<span data-slot="agent-label" className="flex min-w-0 flex-1 items-center gap-1.5">
			<span data-slot="agent-name" className="min-w-0 flex-initial truncate font-semibold text-sidebar-section group-hover/menu-button:text-sidebar-accent-foreground group-data-active/menu-button:text-sidebar-accent-foreground">{a.id}</span>
			{liveMark}
			{!only && !searching ? (open ? <ChevronDownIcon className="text-faint" /> : <ChevronRightIcon className="text-faint" />) : null}
			{what ? <span className="min-w-0 flex-1 truncate text-xs text-sidebar-section/70">{what}</span> : null}
		</span>
	);
	const line = (
		<SidebarMenu>
			<SidebarMenuItem ref={headerRef} {...(inZone ? {} : drop)} className={inZone ? undefined : DROP_TARGET} onContextMenu={(e) => (e.preventDefault(), void menu())}>
				{!isPeer ? <AgentAvatarPicker agent={a} open={editing === "color"} onOpenChange={(now) => now || s.doneEditingAgent()} onChange={(c) => void s.colorAgent(a.id, c)} onInitials={(i) => void s.initialsAgent(a.id, i)} onShape={(f) => void s.shapeAgent(a.id, f)} nativeButton={false} trigger={<span aria-hidden tabIndex={-1} className="pointer-events-none absolute top-1 left-2 size-6" />} /> : null}
				{editing === "rename" ? (
					<div className="flex h-8 items-center gap-2 px-2">
						<AgentAvatar agent={a} size="sm" alive mood={mood} />
						<AgentNameInput id={a.id} className="h-7" onDone={(to) => (s.doneEditingAgent(), to && void s.renameAgent(a.id, to))} />
					</div>
				) : (
					<>
						{searching && !only ? (
							<div data-slot="agent-line" className={cn("group/tile flex h-8 items-center gap-2 pr-8 pl-2 text-sm", PAIR_ROOM)}>
								<AgentAvatar agent={a} size="sm" alive mood={mood}>{avatarBadges}</AgentAvatar>
								{label}
								{pill}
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
									"peer/menu-button group/menu-button group/tile relative flex h-8 w-full min-w-0 items-center gap-1.5 overflow-visible rounded-md p-2 text-left text-sm transition-[width,height,padding] group-has-data-[sidebar=menu-action]/menu-item:pr-8 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-active:bg-sidebar-accent data-active:font-medium data-active:text-sidebar-accent-foreground",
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
										title={canHover && s.hoverPreviews ? undefined : `${a.id}: ${a.description || "no description"}\n${a.model} · ${a.mode}${liveTitle}`}
										onClick={() => (setOpenMobile(false), void s.openFromSidebar(a.id, only.session))}
									>
										<AgentAvatar agent={a} size="sm" alive mood={mood}>{avatarBadges}</AgentAvatar>
										<span data-slot="agent-name" className={cn("min-w-0 truncate font-semibold text-sidebar-section group-hover/menu-button:text-sidebar-accent-foreground group-data-active/menu-button:text-sidebar-accent-foreground", a.subscriptionsPaused && "opacity-70")}>{a.id}</span>
										{liveMark}
									</button>
								) : (
									<CollapsibleTrigger
										render={
											<button
												type="button"
												data-slot="agent-line"
												className="flex min-w-0 shrink items-center gap-1.5 outline-hidden after:absolute after:inset-0 after:content-[''] [&_svg]:size-4 [&_svg]:shrink-0"
												title={`${a.id}: ${a.description || "no description"}\n${a.model} · ${a.mode}\n${plural(count, "conversation")}${liveTitle}`}
											/>
										}
									>
										<AgentAvatar agent={a} size="sm" alive mood={mood} className="mr-0.5">{avatarBadges}</AgentAvatar>
										<span data-slot="agent-name" className={cn("min-w-0 truncate font-semibold text-sidebar-section group-hover/menu-button:text-sidebar-accent-foreground group-data-active/menu-button:text-sidebar-accent-foreground", a.subscriptionsPaused && "opacity-70")}>{a.id}</span>
										{liveMark}
										{open ? <ChevronDownIcon className="text-faint" /> : <ChevronRightIcon className="text-faint" />}
									</CollapsibleTrigger>
								)}
								{pill}
								{what ? <span className="pointer-events-none min-w-0 flex-1 truncate text-xs text-sidebar-section/70">{what}</span> : <span className="flex-1" />}
								{only && only.tasks ? <span data-slot="row-time" className="pointer-events-none flex-none text-xs text-faint tabular-nums">{shortAgo(only.last)}</span> : null}
							</div>
						) : only ? (
							<SidebarMenuButton data-slot="agent-line" data-preview-trigger="sidebar" data-agent={a.id} data-session={only.session} isActive={Boolean(front)} className={cn("group/tile overflow-visible", PAIR_ROOM)} title={canHover && s.hoverPreviews ? undefined : `${a.id}: ${a.description || "no description"}\n${a.model} · ${a.mode}${liveTitle}`} onClick={() => (setOpenMobile(false), void s.openFromSidebar(a.id, only.session))}>
								<AgentAvatar agent={a} size="sm" alive mood={mood}>{avatarBadges}</AgentAvatar>
								{label}
								{only.tasks ? <span data-slot="row-time" className="flex-none text-xs text-faint tabular-nums">{shortAgo(only.last)}</span> : null}
							</SidebarMenuButton>
						) : (
							<CollapsibleTrigger render={<SidebarMenuButton data-slot="agent-line" className={cn("group/tile overflow-visible", PAIR_ROOM)} title={`${a.id}: ${a.description || "no description"}\n${a.model} · ${a.mode}\n${plural(count, "conversation")}${liveTitle}`} />}>
								<AgentAvatar agent={a} size="sm" alive mood={mood}>{avatarBadges}</AgentAvatar>
								{label}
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
					<div className={agentRail(layout, true, true)}>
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
			<CollapsibleContent data-rail={layout !== "flush" || undefined} className={cn("flex flex-col gap-1", agentRail(layout, false, false, true))}>
				<WideSlot value={layout === "flush"}>{children ?? <Conversations a={a} />}</WideSlot>
			</CollapsibleContent>
		</Collapsible>
	);
}
