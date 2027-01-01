import { Listbox, ListboxItem } from "@ui-sdk/react/listbox";
import { EllipsisIcon, GitBranchIcon, Link2Icon, type LucideIcon, MessageSquareIcon, PencilIcon, RadioIcon, StarIcon, TimerIcon, Volume2Icon, VolumeXIcon } from "lucide-react";
import { type ComponentProps, createContext, type CSSProperties, memo, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { SidebarMenu, SidebarMenuAction, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AgentAvatar } from "@/components/agent-avatar";
import { HoverTooltip, useCanHover } from "@/components/hover-tooltip";
import { ModelIcon } from "@/components/model-icon";
import { contextMenu, type MenuEntry } from "@/components/page-menu";
import { StatusMark } from "@/components/status-mark";
import type { Conversation as Conv } from "../api.ts";
import { bridge, type SidebarLayout } from "../bridge.ts";
import { SHOW_IN } from "../FileActions.tsx";
import { conversationKey, type Entry, isEphemeral, type SessionDetail } from "../lenses.ts";
import { EFFORT_SHORT } from "../model-effort.ts";
import { canShareText, shareConversation } from "../share.ts";
import { LISTBOX, onPick } from "../lists.tsx";
import { type ActiveSubtask, BROWSER_AUDIO, type LoadedWorktree, store, useModel } from "../model.ts";
import type { Standing } from "../standing.ts";
import { useStatusIndicator } from "../status-visibility.tsx";
import { childKind, ephemeralTooltip, macKeys, plural, queuePlace, shortAgo, shortElapsed, until } from "../text.ts";
import { parseWorktreeAction, worktreeMenuEntries } from "../worktree-actions.ts";
import { useTick } from "../use-load.ts";
import { endDrag, startDrag } from "./drag.ts";
import { isUntrustedSession } from "../../../src/references.ts";
import { GitCounts, gitTitle, hasGitCounts } from "./git.tsx";
import { nest } from "./rails.ts";

export { AGENT_RAIL, AGENT_RAIL_CURVED, AGENT_RAIL_CURVED_SM, agentRail, isLastAtDepth, nest, TREE_RAIL, TREE_RAIL_CURVED, treeRail } from "./rails.ts";

/** Guards async context menus against overlapping clicks while worktree statuses load. */
let menuSeq = 0;

/**
 * True inside a flush-mode `AgentSection` (whose header leads with a 24px `AgentAvatar size="sm"`): direct flush
 * child rows widen their leading icon slot to 24px so 16px icons center beneath the avatar and titles align with the
 * agent's name, while nested rails (`depth > 0`) shift by +4px to drop from that same center.
 */
export const WideSlot = createContext(false);

/** Set inside a sidebar zone well so nested rows inherit Archive's subdued style and Pinned's star suppression. */
export const ZoneAppearance = createContext<"pinned" | "custom" | "archive" | false>(false);

/** Optional per-zone layout override (`curved` / `tree` / `flush`), falling back to the global sidebar layout. */
export const ZoneLayout = createContext<SidebarLayout | undefined>(undefined);

/** Active zone id (`"pinned"`, `"archive"`, or custom zone id) when rendering inside a zone well, so `+` keeps new drafts in that zone. */
export const ZoneId = createContext<string | undefined>(undefined);

/** Active sidebar layout for the current subtree (zone override when set, else global sidebar layout). */
export const useSidebarLayout = (): SidebarLayout => useContext(ZoneLayout) ?? store.sidebarLayout;

/** A row's leading 16px icon slot, so 8px status dots center on the same axis as 16px lucide icons. */
export const ROW_SLOT = "grid size-4 flex-none place-items-center";

/** A row's leading icon slot: 24px wide when flush under a 24px `AgentAvatar size="sm"`, 16px otherwise. */
export const rowSlot = (wide = false) => (wide ? "grid h-4 w-6 flex-none place-items-center" : ROW_SLOT);

/**
 * Leading 16px icon slot for sidebar rows and folders. When `pinned` is true, keeps the underlying
 * icon or `StatusMark` intact and adds a bottom-right corner star over a true alpha cutout so the
 * mark stays legible on every row surface without replacing the primary icon.
 */
export function PinnedSlot({ pinned, wide = false, children }: { pinned?: boolean; wide?: boolean; children: ReactNode }) {
	if (!pinned) return <span data-slot="row-slot" className={rowSlot(wide)}>{children}</span>;
	return (
		<span data-slot="row-slot" className={rowSlot(wide)}>
			<span data-slot="pin-host" className="relative grid size-4 place-items-center">
				<span data-slot="pin-cutout" className="grid size-4 place-items-center">{children}</span>
				<StarIcon data-slot="pin-badge" aria-hidden="true" className="pointer-events-none absolute -right-[3px] -bottom-[2.5px] size-[9px]! fill-current stroke-none text-warn" />
			</span>
		</span>
	);
}

/** Hides what a row's hover/focus action button takes the place of, keeping its room so that nothing beside it moves. */
export const UNDER_ACTIONS = "group-hover/menu-item:invisible group-focus-within/menu-item:invisible max-md:invisible [@media(hover:none)]:invisible";

// Actions share a 24px pitch, inset 4px from the list edge so every row, agent, and zone shares one right-side axis. The stock touch extension would reach into the next action.
export const ROW_ACTION = "top-1 right-1 size-6 peer-data-[size=default]/menu-button:top-1 after:hidden";
export const REVEAL_ACTION = "md:pointer-events-none group-hover/menu-item:pointer-events-auto group-focus-within/menu-item:pointer-events-auto [@media(hover:none)]:pointer-events-auto! [@media(hover:none)]:opacity-100!";
export const PAIR_ROOM = "group-hover/menu-item:pr-14! group-focus-within/menu-item:pr-14! max-md:pr-14! [@media(hover:none)]:pr-14!";

export type MenuPoint = { x: number; y: number };

export function RowMore({ title, tip, paired, onMenu, className, ...props }: { title: string; tip?: string; paired?: boolean; onMenu: (where: MenuPoint) => void } & ComponentProps<"button">) {
	const label = `More for ${title}`;
	return (
		<HoverTooltip>
			<TooltipTrigger render={
				<SidebarMenuAction
					{...props}
					showOnHover
					className={cn(ROW_ACTION, REVEAL_ACTION, paired && "right-7", className)}
					aria-haspopup="menu"
					aria-label={label}
					onKeyDown={(e) => e.stopPropagation()}
					onPointerDown={(e) => e.stopPropagation()}
					onClick={(e) => {
						const at = e.currentTarget.getBoundingClientRect();
						onMenu({ x: at.left, y: at.bottom });
					}}
				/>
			}><EllipsisIcon /></TooltipTrigger>
			<TooltipContent>{tip ?? label}</TooltipContent>
		</HoverTooltip>
	);
}

/** The title takes priority over an optional owner or step. Progress and status use their actual widths. */
export function LensRow({ icon: Icon, title, sub, about, trail, standing, onOpen, onMenu, ...props }: {
	icon: LucideIcon; title: string; sub?: string; about: string; trail?: string; standing?: Standing;
	onOpen: () => void; onMenu?: (where?: MenuPoint) => void;
} & ComponentProps<"li">) {
	return (
		<SidebarMenuItem {...props} onContextMenu={onMenu ? (e) => (e.preventDefault(), onMenu()) : undefined}>
			<SidebarMenuButton title={about} onClick={onOpen}>
				<Icon className="text-faint" />
				<span className="flex min-w-0 flex-1 items-center">
					<span className="truncate">{title}</span>
					{sub ? <span className="@container/sub min-w-0 flex-1"><span className="hidden truncate pl-2 text-muted-foreground @[48px]/sub:block">{sub}</span></span> : null}
				</span>
				{trail || standing ? (
					<span className="flex shrink-0 items-center gap-1.5 text-xs font-medium tabular-nums">
						{trail}
						{standing ? <StatusMark standing={standing} /> : null}
					</span>
				) : null}
			</SidebarMenuButton>
			{onMenu ? <RowMore title={title} data-action="more" onMenu={onMenu} /> : null}
		</SidebarMenuItem>
	);
}

/** The key held with a click that adds a row to the selection or takes it out: ⌘ on a Mac, Ctrl elsewhere. */
const held = (e: { metaKey: boolean; ctrlKey: boolean }) => (macKeys() ? e.metaKey : e.ctrlKey);

/**
 * The rows a range of the selection runs over, in the order they are shown ("agent:session"). A pinned conversation
 * has two rows, one under Pinned and one where it belongs: a range stays on the side its click was on, within Pinned
 * or within the list below it, so that every conversation is there once and "from here to there" means what it shows.
 */
function shownOrder(row: Element): string[] {
	const ROWS = "[data-slot=sidebar-menu-item][data-agent][data-session]";
	const zone = row.closest("[data-slot=pinned-zone]");
	const rows = zone ? [...zone.querySelectorAll(ROWS)] : [...(row.closest("[data-slot=lens-list]")?.querySelectorAll(ROWS) ?? [])].filter((r) => !r.closest("[data-slot=pinned-zone]"));
	return rows.map((r) => conversationKey(r.getAttribute("data-agent") ?? "", r.getAttribute("data-session") ?? ""));
}

/**
 * Where conversations can go in the zones stack, as the entries of a menu's submenu: Pinned (unless all selected
 * are already pinned), custom zones (excluding the one all selected are already in), a new zone, and out of the
 * custom zone they are in. Works across agents.
 */
function zoneEntries(currentZoneId?: string, allPinned = false, allArchived = false): MenuEntry[] {
	const others = store.zones.filter((z) => z.id !== currentZoneId);
	const current = currentZoneId ? store.zones.find((z) => z.id === currentZoneId) : undefined;
	const zoneLabel = (z: { name: string; icon?: string }) => (z.icon ? `${z.icon} ${z.name}` : z.name);
	const custom: MenuEntry[] = others.map((z) => ({ id: `zone:in:${z.id}`, label: zoneLabel(z) }));
	const builtin: MenuEntry[] = [
		...(!allPinned ? [{ id: "zone:pin", label: "Pinned", warn: true }] : []),
		...(!allArchived ? [{ id: "zone:archive", label: "Archive", positive: true }] : []),
	];
	return [
		...custom,
		...(custom.length && builtin.length ? [{ id: "sep-builtin-zones", label: "", separator: true }] : []),
		...builtin,
		...(custom.length || builtin.length ? [{ id: "sep-zones", label: "", separator: true }] : []),
		{ id: "zone:new", label: "New Zone…" },
		...(current ? [{ id: "zone:out", label: `Out of ${zoneLabel(current)}` }] : []),
		...(allArchived ? [{ id: "zone:unarchive", label: "Out of Archive" }] : []),
	];
}

/** Moves conversations where the zone submenu's pick says (`zoneEntries`); a new zone asks its name via PickDialog. */
async function zonePicked(items: Array<{ agent: string; session: string }>, picked: string): Promise<void> {
	const s = store;
	if (picked === "zone:pin") return s.pinMany(items, true);
	if (picked === "zone:archive") return s.archiveMany(items, true);
	if (picked === "zone:unarchive") return s.archiveMany(items, false);
	if (picked === "zone:out") return s.moveManyToZone(items, null);
	if (picked === "zone:new") {
		const name = await s.pick({ title: "A new zone", items: [], free: true, placeholder: "Zone name" });
		if (name?.trim()) await s.createZoneWith(items, name.trim());
		return;
	}
	if (picked.startsWith("zone:in:")) await s.moveManyToZone(items, picked.slice("zone:in:".length));
}

/** The agents a conversation can be handed to, as the entries of a menu's submenu: every agent but the one it is with (`but`). */
const otherAgents = (but?: string): MenuEntry[] => store.agents.filter((a) => a.id !== but).map((a) => ({ id: `agent:${a.id}`, label: a.id }));

/**
 * What the right click (and More) of a row offers while it is one of several selected: the row's own menu in the same
 * order, for all of them. What is done to one conversation at a time (open it, branch it, rename it) is greyed out.
 * When every selected conversation is in a worktree and their live statuses are loaded, `<N> Worktrees` opens a
 * submenu with only the common actions of their chips. Remove removes them all, after one yes.
 */
export function selectionItems(loaded?: LoadedWorktree[] | null): MenuEntry[] {
	const entries = store.selectedEntries();
	const n = entries.length;
	const agents = new Set(entries.map((e) => e.agent));
	const agent = agents.size === 1 ? [...agents][0] : undefined;
	const allWorktrees = n > 0 && entries.every((e) => Boolean(e.c.worktree));
	const anyWorktree = entries.some((e) => Boolean(e.c.worktree));
	const worktreeEntry: MenuEntry[] = allWorktrees
		? loaded?.length
			? [{ id: "worktree", label: `${n} Worktrees`, items: worktreeMenuEntries(loaded.map((x) => x.w)) }]
			: loaded === null
				? [{ id: "worktree", label: "Worktrees", enabled: false }]
				: [{ id: "worktree", label: `${n} Worktrees…` }]
		: anyWorktree
			? [{ id: "worktree", label: "Worktrees", enabled: false }]
			: [];
	const activeChat = store.active?.kind === "chat" ? store.active : undefined;
	const shareable = activeChat
		? entries.filter((e) => !isUntrustedSession(e.c.session) && !(e.agent === activeChat.agent && e.c.session === activeChat.session))
		: [];
	const allPinned = n > 0 && entries.every((e) => e.c.pinned);
	const allArchived = n > 0 && entries.every((e) => store.isArchived(e.agent, e.c.session));
	const firstZone = n > 0 ? store.zoneOf(entries[0].agent, entries[0].c.session) : undefined;
	const sameZone = firstZone && entries.every((e) => store.zoneOf(e.agent, e.c.session) === firstZone) ? firstZone : undefined;
	return [
		{ id: "open", label: "Open", enabled: false },
		...(typeof bridge.newWindow === "function" ? [{ id: "open-in-new-window", label: "Open in New Window", enabled: false }] : []),
		{ id: "branch", label: "Branch", enabled: false },
		...worktreeEntry,
		...(shareable.length ? [{ id: "reference-here", label: `Reference ${shareable.length} Here` }] : []),
		{ id: "rename", label: "Rename…", enabled: false },
		{ id: "zone", label: `Move ${n} to Zone`, items: zoneEntries(sameZone, allPinned, allArchived) },
		// Handed to another agent: every agent but the one all of them are with.
		otherAgents(agent).length && entries.some((e) => !e.c.session.endsWith("~u")) ? { id: "to-agent", label: `Move ${n} to Agent`, items: otherAgents(agent) } : { id: "to-agent", label: `Move ${n} to Agent`, enabled: false },
		{ id: "clear", label: "Clear Selection" },
		{ id: "sep", label: "", separator: true },
		{ id: "pin", label: allPinned ? `Unpin ${n} Conversations` : `Pin ${n} Conversations`, warn: !allPinned },
		{ id: "archive", label: allArchived ? `Unarchive ${n} Conversations` : `Archive ${n} Conversations`, positive: !allArchived },
		{ id: "remove", label: `Remove ${n} Conversations…`, danger: true },
	];
}

export async function selectionPicked(picked: string | undefined | null, loaded?: LoadedWorktree[]): Promise<void> {
	const s = store;
	const action = parseWorktreeAction(picked);
	if (action) await s.runSelectedWorktreeAction(action, loaded);
	if (picked === "worktree") await s.worktreeSelected();
	if (picked === "reference-here") {
		const activeChat = s.active?.kind === "chat" ? s.active : undefined;
		if (activeChat) {
			const shareable = s
				.selectedEntries()
				.filter((e) => !isUntrustedSession(e.c.session) && !(e.agent === activeChat.agent && e.c.session === activeChat.session))
				.map((e) => ({ agent: e.agent, session: e.c.session }));
			s.referenceHere(shareable);
			s.clearSelection();
		}
	}
	if (picked === "pin") await s.pinSelected();
	if (picked?.startsWith("zone:")) {
		await zonePicked(s.selectedEntries().map((e) => ({ agent: e.agent, session: e.c.session })), picked);
		s.clearSelection();
	}
	if (picked?.startsWith("agent:")) await s.moveToAgent(s.selectedEntries().map((e) => ({ agent: e.agent, session: e.c.session })), picked.slice("agent:".length));
	if (picked === "clear") s.clearSelection();
	if (picked === "archive") {
		const entries = s.selectedEntries();
		const allArchived = entries.length > 0 && entries.every((e) => s.isArchived(e.agent, e.c.session));
		await s.archiveMany(entries.map((e) => ({ agent: e.agent, session: e.c.session })), !allArchived);
		s.clearSelection();
	}
	if (picked === "remove") await s.removeSelected();
}

/** Opens the common-denominator worktree dropdown menu at `where` (used by the selection bar's worktree button). */
export async function openSelectedWorktreeMenu(where: { x: number; y: number }): Promise<void> {
	const s = store;
	const seq = ++menuSeq;
	const loaded = await s.loadSelectedWorktrees();
	if (seq !== menuSeq) return;
	if (loaded === null) return;
	if (!loaded?.length) return s.worktreeSelected();
	const picked = await contextMenu(worktreeMenuEntries(loaded.map((x) => x.w)), where);
	const action = parseWorktreeAction(picked);
	if (action) await s.runSelectedWorktreeAction(action, loaded);
}

/** What a conversation's right click offers. */
export function conversationItems(c: Conv, agent?: string): MenuEntry[] {
	const zoneId = agent ? store.zoneOf(agent, c.session) : c.zone;
	const archived = agent ? store.isArchived(agent, c.session) : c.archived !== undefined;
	if (agent && store.isPeerTarget(agent)) {
		return [
			{ id: "open", label: "Open" },
			{ id: "sep-manage", label: "", separator: true },
			{ id: "zone", label: "Move to Zone", items: zoneEntries(zoneId, c.pinned, archived) },
			...(store.selectable(c.session) ? [{ id: "select", label: "Select" }] : []),
			{ id: "sep", label: "", separator: true },
			{ id: "pin", label: c.pinned ? "Unpin" : "Pin", warn: !c.pinned },
			{ id: "archive", label: archived ? "Unarchive" : "Archive", positive: !archived },
			{ id: "remove", label: "Remove…", danger: true },
		];
	}
	const dir = c.worktree?.path ?? c.folder;
	const branch = c.worktree?.branch ?? (c.folder ? store.folderGit(c.folder)?.branch : undefined);
	const showIn = SHOW_IN[store.platform] ?? SHOW_IN.darwin;
	const shareable = Boolean(agent && !isUntrustedSession(c.session));
	const activeChat = store.active?.kind === "chat" ? store.active : undefined;
	const canRefHere = Boolean(shareable && activeChat && !(activeChat.agent === agent && activeChat.session === c.session));
	const canShare = Boolean(agent && c.tasks && canShareText());
	const hasDraft = Boolean(agent && store.hasDraft(agent, c.session));
	const hasCopySection = Boolean(dir || branch || shareable || canShare);
	return [
		{ id: "open", label: "Open" },
		...(typeof bridge.newWindow === "function" ? [{ id: "open-in-new-window", label: "Open in New Window" }] : []),
		...(c.tasks ? [{ id: "branch", label: "Branch" }] : []),
		...(c.tasks && (c.repo || c.worktree) ? [{ id: "branch-worktree", label: "Branch into a Worktree" }] : []),
		...(c.worktree ? [{ id: "worktree", label: "Worktree…" }] : !c.session.endsWith("~u") && c.folder && c.repo ? [{ id: "make-worktree", label: "Move into a Worktree" }] : []),
		...(hasCopySection ? [{ id: "sep-location", label: "", separator: true }] : []),
		...(branch ? [{ id: "copy-branch", label: "Copy Branch" }] : []),
		...(dir ? [{ id: "copy-path", label: "Copy Path" }] : []),
		...(shareable ? [{ id: "copy-reference", label: "Copy Reference" }] : []),
		...(canRefHere ? [{ id: "reference-here", label: "Reference Here" }] : []),
		...(canShare ? [{ id: "share", label: "Share as Markdown…" }] : []),
		...(!store.remote && dir ? [{ id: "reveal", label: showIn }] : []),
		...(hasCopySection ? [{ id: "sep-manage", label: "", separator: true }] : []),
		{ id: "rename", label: "Rename…" },
		...(c.tasks && !c.session.endsWith("~u") && !c.session.startsWith("_t") ? [{ id: "regenerate-title", label: "Regenerate Title" }] : []),
		...(agent ? [{ id: "zone", label: "Move to Zone", items: zoneEntries(zoneId, c.pinned, archived) }] : []),
		...(agent && !c.session.endsWith("~u") && otherAgents(agent).length ? [{ id: "to-agent", label: "Move to Agent", items: otherAgents(agent) }] : []),
		...(store.selectable(c.session) ? [{ id: "select", label: "Select" }] : []),
		{ id: "sep", label: "", separator: true },
		{ id: "pin", label: c.pinned ? "Unpin" : "Pin", warn: !c.pinned },
		...(agent ? [{ id: "archive", label: archived ? "Unarchive" : "Archive", positive: !archived }] : []),
		...(hasDraft ? [{ id: "discard-draft", label: "Discard Draft", danger: true }] : []),
		{ id: "remove", label: "Remove…", danger: true },
	];
}

/** Does what was picked from a conversation's menu. */
export async function conversationPicked(agent: string, c: Conv, picked: string | undefined | null): Promise<void> {
	const s = store;
	const dir = c.worktree?.path ?? c.folder;
	const branch = c.worktree?.branch ?? (c.folder ? s.folderGit(c.folder)?.branch : undefined);
	if (picked === "open") await s.openTab(agent, c.session);
	if (picked === "open-in-new-window") await s.openConversationInNewWindow(agent, c.session);
	if (picked === "copy-branch" && branch) await s.copyText(branch, `Copied ${branch}.`);
	if (picked === "copy-path" && dir) await s.copyText(dir, "Copied the path.");
	if (picked === "copy-reference") await s.copyReference(agent, c.session);
	if (picked === "reference-here") s.referenceHere([{ agent, session: c.session }]);
	if (picked === "share") await shareConversation(agent, c.session, false);
	if (picked === "reveal" && dir) void bridge.reveal(dir);
	if (picked?.startsWith("zone:")) await zonePicked([{ agent, session: c.session }], picked);
	if (picked?.startsWith("agent:")) await s.moveToAgent([{ agent, session: c.session }], picked.slice("agent:".length));
	if (picked === "branch" || picked === "branch-worktree") await s.branch(agent, c.session, undefined, picked === "branch-worktree");
	if (picked === "worktree") {
		await s.openTab(agent, c.session);
		if (s.active?.kind === "chat") await s.worktreeMenu(s.active);
	}
	if (picked === "make-worktree") {
		await s.openTab(agent, c.session);
		if (s.active?.kind === "chat") await s.makeWorktree(s.active);
	}
	if (picked === "pin") await s.pin({ agent, session: c.session }, !c.pinned);
	if (picked === "select") s.toggleSelected(agent, c.session);
	if (picked === "rename") {
		const to = await s.pick({ title: `Rename ${s.titleOf(agent, c.session)}`, items: [], free: true, placeholder: "New name" });
		if (to?.trim()) await s.rename(agent, c.session, to.trim());
	}
	if (picked === "regenerate-title") await s.regenerateConversationTitle(agent, c.session);
	if (picked === "archive") await s.archiveMany([{ agent, session: c.session }], !s.isArchived(agent, c.session));
	if (picked === "discard-draft") s.discardDraft(agent, c.session);
	if (picked === "remove") {
		const sure = await s.pick({ title: `Remove the conversation ${s.titleOf(agent, c.session)} with ${agent}?`, items: [{ value: "yes", label: "Remove permanently", about: "This deletes the messages, the permissions you gave the agent here, the conversation's subscriptions, and anything set up only for this conversation.", tone: "bad" }, { value: "no", label: "Cancel" }] });
		if (sure === "yes") await s.removeConversation(agent, c.session);
	}
}

/** A title that is not known yet (what was said is not loaded): a bar of a title's size in its place. */
export function Title({ agent, session }: { agent: string; session: string }) {
	const s = store;
	return s.titleKnown(agent, session) ? <>{s.titleOf(agent, session)}</> : <Skeleton data-slot="title-skeleton" className="inline-block h-3 w-24 align-middle" />;
}

/**
 * A side-bar row's shape while it loads: an icon and a label, as the stock menu skeleton draws them, but with a set
 * width (the stock one picks it at random, which a visual snapshot would see change at every run).
 */
export function RowSkeleton({ width, className }: { width: string; className?: string }) {
	return (
		<div data-slot="row-skeleton" className={cn("flex h-8 items-center gap-2 rounded-md px-2", className)}>
			<Skeleton className="size-4 rounded-md" />
			<Skeleton className="h-4 max-w-(--skeleton-width) flex-1" style={{ "--skeleton-width": width } as CSSProperties} />
		</div>
	);
}

export function ConversationsSkeleton() {
	return (
		<SidebarMenu data-slot="agent-conversations-skeleton">
			<ConversationRow skeleton />
			<ConversationRow skeleton depth={1} />
			<ConversationRow skeleton />
		</SidebarMenu>
	);
}

export type ConversationRowProps =
	| { skeleton?: false; agent: string; c: Conv; depth?: number; last?: boolean; hasChild?: boolean; showAgent?: boolean; inPinned?: boolean }
	| { skeleton: true; agent?: string; c?: Conv; depth?: number; last?: boolean; hasChild?: boolean; showAgent?: boolean; inPinned?: boolean };

/** Key for a running sub-task row inside a sidebar Listbox (`#` cannot start an agent id, so it never collides with `conversationKey`). */
export const subtaskKey = (task: number) => `#task:${task}`;

/** A running sub-task (sub-agent or one-off delegated run) nested beneath its parent conversation; disappears when it finishes. */
export function SubtaskRow({ sub, depth = 0, last = true, layout }: { sub: ActiveSubtask; depth?: number; last?: boolean; layout?: SidebarLayout }) {
	const s = store;
	const resolvedLayout = useSidebarLayout();
	const effectiveLayout = layout ?? resolvedLayout;
	const wide = useContext(WideSlot);
	const { setOpenMobile } = useSidebar();
	const on = s.active?.kind === "task" && s.active.task === sub.task;
	const elapsed = useElapsed(sub.started);
	const other = sub.agent !== sub.origin.agent;
	const label = sub.label || `${childKind(sub.kind)} #${sub.task}`;
	const title = other ? `${sub.agent} · ${label}` : label;
	const spec = [sub.model, sub.thinking ? `reasoning ${sub.thinking}` : ""].filter(Boolean).join(" · ");
	const tip = [`${sub.agent} · ${childKind(sub.kind)} #${sub.task}${sub.label ? `: ${sub.label}` : ""}`, spec].filter(Boolean).join("\n");
	return (
		<SidebarMenuItem role="none" className={nest(depth, effectiveLayout, last, true, wide)} data-subtask={sub.task} data-origin-agent={sub.origin.agent} data-origin-session={sub.origin.session}>
			<SidebarMenuButton
				size="sm"
				isActive={on}
				data-subtask={sub.task}
				onClick={() => setOpenMobile(false)}
				className={cn("relative", elapsed && elapsed.length > 5 ? "pr-18" : "pr-14")}
				render={<ListboxItem value={subtaskKey(sub.task)} label={title} title={tip} />}
			>
				<span data-slot="row-slot" className={rowSlot(wide && depth === 0)}><StatusMark standing="working" /></span>
				<span data-slot="row-title" className="min-w-0 flex-1 truncate">{title}</span>
			</SidebarMenuButton>
			{elapsed ? (
				<SidebarMenuBadge>
					<span data-slot="row-time" data-running="" className="font-mono whitespace-nowrap text-add tabular-nums">{elapsed}</span>
				</SidebarMenuBadge>
			) : null}
		</SidebarMenuItem>
	);
}

/** A conversation's row in the side bar; with `skeleton`, a row of its shape while the conversations load. */
export function ConversationRow(props: ConversationRowProps) {
	const layout = useSidebarLayout();
	useModel(BROWSER_AUDIO);
	if (props.skeleton) return <SidebarMenuItem role="none" className={nest(props.depth ?? 0, layout, props.last ?? true)}><RowSkeleton width={(props.depth ?? 0) % 2 ? "60%" : "75%"} /></SidebarMenuItem>;
	const shareLive = store.sessionLiveCount(props.agent, props.c.session);
	const shareActive = store.sessionHasShared(props.agent, props.c.session);
	const browserAudio = store.browserAudioOf(props.agent, props.c.session);
	const agentInfo = store.sidebarAgent(props.agent);
	return (
		<Row
			{...props}
			layout={layout}
			shareLive={shareLive}
			shareActive={shareActive}
			browserAudioAudible={Boolean(browserAudio?.audible)}
			browserAudioMuted={Boolean(browserAudio?.muted)}
			sessionDetails={store.sessionDetails}
			agentModel={agentInfo?.model}
			agentMode={agentInfo?.mode}
			agentThinking={agentInfo?.thinking}
		/>
	);
}

/** Live elapsed timer for a running turn: shares one app-wide 1s interval only while active. */
function useElapsed(started: number | undefined): string | undefined {
	useTick(1000, started !== undefined);
	return started === undefined ? undefined : shortElapsed(started, Date.now());
}

let focusAfterRename: { agent: string; session: string } | undefined;

function focusRow(list: Element | null | undefined, agent: string, session: string): void {
	const rows = [...(list ?? document).querySelectorAll<HTMLElement>("[data-slot=sidebar-menu-item][data-agent][data-session]")];
	const option = rows.find((r) => r.dataset.agent === agent && r.dataset.session === session)?.querySelector<HTMLElement>("[role=option]");
	if (!option) return void (focusAfterRename = { agent, session });
	focusAfterRename = undefined;
	option.focus();
}

function ConversationNameInput({ title, onDone }: { title: string; onDone: (to: string | undefined, byKey: boolean) => void }) {
	const [value, setValue] = useState(title);
	const ended = useRef(false);
	const finish = (keep: boolean, byKey: boolean) => {
		if (ended.current) return;
		ended.current = true;
		const to = value.trim();
		onDone(keep && to && to !== title ? to : undefined, byKey);
	};
	return (
		<Input
			autoFocus
			data-field="rename-conversation"
			aria-label={`New name for ${title}`}
			className="-ml-[7px] h-7 min-w-0 flex-1 px-1.5"
			value={value}
			onFocus={(e) => e.currentTarget.select()}
			onChange={(e) => setValue(e.target.value)}
			onKeyDown={(e) => {
				e.stopPropagation();
				if (e.nativeEvent.isComposing) return;
				if (e.key === "Enter") (e.preventDefault(), finish(true, true));
				if (e.key === "Escape") (e.preventDefault(), finish(false, true));
			}}
			onBlur={() => finish(true, false)}
		/>
	);
}

const Row = memo(function Row({ agent, c, depth = 0, last = false, hasChild = false, showAgent = false, inPinned = false, layout, shareLive = 0, shareActive = false, browserAudioAudible = false, browserAudioMuted = false, sessionDetails, agentModel, agentMode, agentThinking }: { agent: string; c: Conv; depth?: number; last?: boolean; hasChild?: boolean; showAgent?: boolean; inPinned?: boolean; layout: SidebarLayout; shareLive?: number; shareActive?: boolean; browserAudioAudible?: boolean; browserAudioMuted?: boolean; sessionDetails: readonly SessionDetail[]; agentModel?: string; agentMode?: Conv["mode"]; agentThinking?: string }) {
	const s = store;
	const wide = useContext(WideSlot);
	const canHover = useCanHover();
	// A conversation is moved with its branches: a branch shown under its original is not moved by itself.
	const movable = depth === 0 && !c.session.endsWith("~u");
	const tab = s.tabs.find((t) => (t.kind === "chat" || t.kind === "peer-chat") && t.agent === agent && t.session === c.session);
	const { setOpenMobile } = useSidebar();
	const key = conversationKey(agent, c.session);
	const title = s.titleOf(agent, c.session);
	const picked = s.selected.has(key);
	const [renaming, setRenaming] = useState(false);
	const item = useRef<HTMLLIElement>(null);
	useEffect(() => {
		const wanted = focusAfterRename;
		if (renaming || !wanted || wanted.agent !== agent || wanted.session !== c.session) return;
		focusAfterRename = undefined;
		item.current?.querySelector<HTMLElement>("[role=option]")?.focus();
	}, [renaming, agent, c.session]);
	// The menu of a row among several selected is the selection's. A row that is not selected has its own, and takes the selection's place.
	const menu = async (where?: { x: number; y: number }) => {
		const seq = ++menuSeq;
		if (picked && s.selected.size > 1) {
			const entries = s.selectedEntries();
			const loaded = entries.length > 1 && entries.every((e) => Boolean(e.c.worktree)) ? await s.loadSelectedWorktrees() : undefined;
			if (seq !== menuSeq) return;
			return selectionPicked(await contextMenu(selectionItems(loaded), where), loaded ?? undefined);
		}
		if (!picked) s.clearSelection();
		await conversationPicked(agent, c, await contextMenu(conversationItems(c, agent), where));
	};
	// A click with ⌘ (Ctrl elsewhere) adds the row to the selection or takes it out, one with Shift selects up to it;
	// neither opens it. Caught on the way down, before the list takes the click for a pick.
	const selects = (e: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; target: EventTarget }) => s.selectable(c.session) && (held(e) || e.shiftKey) && !(e.target as Element).closest?.("[data-action]");
	const zoneKind = useContext(ZoneAppearance);
	const inPinnedZone = inPinned || zoneKind === "pinned";
	const inArchive = zoneKind === "archive" || c.archived !== undefined;
	const ephemeral = isEphemeral(c);
	const kept = c.archived !== undefined ? (c.expires ? `archived · removed ${until(c.expires)}` : "archived") : c.pinned ? "pinned" : ephemeral ? "ephemeral session" : c.open ? "open in a tab" : c.expires ? `removed ${until(c.expires)}` : "kept";
	const standing = s.standing(agent, [c.session]);
	const hasDraft = s.hasDraft(agent, c.session);
	useStatusIndicator(item, { agent, sessions: [c.session], enabled: Boolean(standing) });
	const on = Boolean(tab && tab === s.active);
	const mutedRow = (ephemeral || inArchive) && !on;
	const iconTone = mutedRow ? "text-faint/45 group-hover/menu-button:text-faint" : "text-faint";
	const queued = standing === "queued" ? s.queuedOf(agent, c.session) : undefined;
	const elapsed = useElapsed(
		standing === "working"
			? s.workingSince(agent, c.session)
			: standing === "background"
				? s.backgroundSince(agent, c.session)
				: undefined,
	);
	const isRunningTurn = standing === "working" && Boolean(elapsed);
	const isRunningBg = standing === "background" && Boolean(elapsed);
	const time = elapsed ?? (queued ? `#${queued.position}` : c.tasks ? shortAgo(c.last) : undefined);
	const git = c.worktree ? s.worktreeGit(agent, c.session) : undefined;
	const showGit = sessionDetails.includes("git") && hasGitCounts(git);
	const gitSummary = git ? gitTitle(git, "worktree") : "";
	const effectiveModel = c.model ?? agentModel;
	const isModelOverride = Boolean(c.model && agentModel && c.model !== agentModel);
	const effectiveMode = c.mode ?? agentMode;
	const effectiveThinking = c.thinking ?? agentThinking;
	const folderLabel = c.folder ? s.projectName(c.folder) : undefined;
	const hasBrowserAudio = browserAudioAudible || browserAudioMuted;
	const pad = hasBrowserAudio
		? elapsed
			? elapsed.length > 5
				? showAgent
					? "pr-30 group-has-data-[sidebar=menu-action]/menu-item:pr-30"
					: "pr-24 group-has-data-[sidebar=menu-action]/menu-item:pr-24"
				: showAgent
					? "pr-26 group-has-data-[sidebar=menu-action]/menu-item:pr-26"
					: "pr-20 group-has-data-[sidebar=menu-action]/menu-item:pr-20"
			: time
				? showAgent
					? "pr-22 group-has-data-[sidebar=menu-action]/menu-item:pr-22"
					: "pr-16 group-has-data-[sidebar=menu-action]/menu-item:pr-16"
				: showAgent
					? "pr-14 group-has-data-[sidebar=menu-action]/menu-item:pr-14"
					: PAIR_ROOM
		: elapsed
			? elapsed.length > 5
				? showAgent
					? "pr-24 group-has-data-[sidebar=menu-action]/menu-item:pr-24"
					: "pr-18 group-has-data-[sidebar=menu-action]/menu-item:pr-18"
				: showAgent
					? "pr-20 group-has-data-[sidebar=menu-action]/menu-item:pr-20"
					: "pr-14 group-has-data-[sidebar=menu-action]/menu-item:pr-14"
			: time
				? showAgent
					? "pr-16 group-has-data-[sidebar=menu-action]/menu-item:pr-16"
					: "pr-10 group-has-data-[sidebar=menu-action]/menu-item:pr-10"
				: showAgent
					? "pr-8"
					: undefined;
	const subs = s.subtasksOf(agent, c.session);
	const icon = standing ? <StatusMark standing={standing} /> : depth || c.worktree ? <GitBranchIcon className={iconTone} /> : <MessageSquareIcon className={iconTone} />;
	const mark = <PinnedSlot pinned={c.pinned && !inPinnedZone} wide={wide && depth === 0}>{icon}</PinnedSlot>;
	const subRows = subs.map((sub, i) => <SubtaskRow key={sub.task} sub={sub} depth={depth + 1} last={i === subs.length - 1 && !hasChild} layout={layout} />);
	if (renaming)
		return (
			<>
				<SidebarMenuItem ref={item} role="none" className={nest(depth, layout, last, false, wide)} data-agent={agent} data-session={c.session} data-renaming="">
					<div className="flex h-8 items-center gap-2 px-2 text-sm [&_svg]:size-4 [&_svg]:shrink-0">
						{mark}
						<ConversationNameInput title={title} onDone={(to, byKey) => {
							const from = c.session;
							const list = item.current?.closest("[role=listbox]");
							focusAfterRename = byKey && !to ? { agent, session: from } : undefined;
							setRenaming(false);
							if (to) void s.rename(agent, from, to).then((session) => byKey && focusRow(list, agent, session ?? from));
						}} />
					</div>
				</SidebarMenuItem>
				{subRows}
			</>
		);
	return (
		<>
			{/* The row is the stock menu button drawn as the list's option, so the list keeps its one tab stop and its arrows. */}
			<SidebarMenuItem
				role="none"
				ref={item}
				className={cn("@container/row", nest(depth, layout, last, false, wide))}
				data-agent={agent}
				data-session={c.session}
				data-ephemeral={ephemeral || undefined}
				data-branch-of={c.branch?.from}
				data-worktree={c.worktree?.branch}
				onContextMenu={(e) => (e.preventDefault(), void menu())}
				onPointerDownCapture={(e) => selects(e) && e.stopPropagation()}
				onMouseDownCapture={(e) => selects(e) && e.stopPropagation()}
				onClickCapture={(e) => {
					if (!selects(e)) return;
					e.preventDefault();
					e.stopPropagation();
					if (e.shiftKey) s.selectTo(agent, c.session, shownOrder(e.currentTarget));
					else s.toggleSelected(agent, c.session);
				}}
				onDoubleClick={(e) => {
					if (s.isPeerTarget(agent) || held(e) || e.shiftKey || !s.titleKnown(agent, c.session)) return;
					if (e.target instanceof Element && e.target.closest("[data-action]")) return;
					focusAfterRename = undefined;
					setRenaming(true);
				}}
				draggable={movable}
				// A drag takes the row, or the whole selection when the row is part of it.
				onDragStart={movable ? (e) => startDrag(e, s.dragged(agent, c.session), title, undefined, zoneKind || undefined) : undefined}
				onDragEnd={endDrag}
			>
				{/* The badge is drawn over the button, so the button keeps its room (stock pr-8 fits an action or avatar alone; the same selector as stock, so a wider pad takes the place of its pr-8). */}
				<SidebarMenuButton isActive={on} aria-description={gitSummary || undefined} data-preview-trigger="sidebar" data-agent={agent} data-session={c.session} data-ephemeral={ephemeral || undefined} data-pinned={c.pinned || undefined} data-picked={picked || undefined} data-draft={hasDraft || undefined} onClick={() => (setOpenMobile(false), s.clearSelection({ agent, session: c.session }))} className={cn("relative", pad, "data-[picked]:bg-select")} render={<ListboxItem value={conversationKey(agent, c.session)} label={title} title={canHover && s.hoverPreviews ? undefined : `${agent} · ${title} · ${kept}${hasDraft ? " · unsent draft" : ""}${queued ? ` · queued (${queuePlace(queued)})` : ""}${c.branch ? ` · a branch of ${c.branch.from}` : ""}${c.worktree ? ` · in the worktree ${c.worktree.branch} of ${c.worktree.repo}${gitSummary ? ` (${gitSummary})` : ""}` : c.folder ? ` · works in ${c.folder}` : ""}`} />}>
					{mark}
					{showAgent ? <AgentAvatar agent={s.sidebarAgent(agent) ?? { id: agent }} size="xs" className="hidden max-md:flex [@media(hover:none)]:flex" aria-label={agent} /> : null}
					<span className="@container/details flex min-w-0 flex-1 items-center gap-2">
						<span data-slot="row-title" className={cn("min-w-0 flex-1 truncate", mutedRow ? "text-faint/60 group-hover/menu-button:text-sidebar-accent-foreground" : hasDraft && "text-sidebar-accent-foreground")}><Title agent={agent} session={c.session} /></span>
						{hasDraft ? (
							<Badge
								variant="secondary"
								data-slot="row-draft"
								aria-label="Unsent draft"
								className="h-4 shrink-0 gap-0.5 rounded-[4px] bg-info/12 px-1.5 text-[10.5px] leading-4 font-medium text-info"
							>
								{standing !== "draft" ? <PencilIcon className="size-2.5! shrink-0" aria-hidden="true" /> : null}
								<span>Draft</span>
							</Badge>
						) : null}
						{shareLive > 0 ? (
							<HoverTooltip>
								<TooltipTrigger
									render={
										<span
											data-slot="row-shared"
											data-live=""
											aria-label={`Live shared conversation (${plural(shareLive, "participant")} online)`}
											className="inline-flex shrink-0 items-center gap-1"
										/>
									}
								>
									<span className="size-1.5 rounded-full bg-info" aria-hidden="true" />
									<RadioIcon className="size-3! shrink-0 text-info" aria-hidden="true" />
								</TooltipTrigger>
								<TooltipContent>{`Live · ${plural(shareLive, "participant")} connected`}</TooltipContent>
							</HoverTooltip>
						) : shareActive ? (
							<HoverTooltip>
								<TooltipTrigger
									render={
										<span
											data-slot="row-shared"
											aria-label="Shared conversation"
											className="inline-flex shrink-0 items-center"
										/>
									}
								>
									<Link2Icon className={cn("size-3! shrink-0", iconTone)} aria-hidden="true" />
								</TooltipTrigger>
								<TooltipContent>Shared · no one online</TooltipContent>
							</HoverTooltip>
						) : null}
						{ephemeral ? (
							<HoverTooltip onOpenChange={(open) => open && s.loadEphemeralOrigin(agent, c.session)}>
								<TooltipTrigger
									render={<span data-slot="row-ephemeral" title="" className="inline-flex shrink-0" />}
									onPointerEnter={() => s.loadEphemeralOrigin(agent, c.session)}
									onFocus={() => s.loadEphemeralOrigin(agent, c.session)}
								>
									<TimerIcon aria-label="Ephemeral session" className={cn(iconTone, !showGit && "@[160px]/details:hidden")} />
									{!showGit ? (
										<Badge variant="outline" className={cn("hidden @[160px]/details:inline-flex font-normal", !on && "opacity-75 group-hover/menu-button:opacity-100")}>
											<span className="text-faint">ephemeral</span>
										</Badge>
									) : null}
								</TooltipTrigger>
								<TooltipContent>{ephemeralTooltip(s.ephemeralOriginOf(agent, c.session), c.pinned)}</TooltipContent>
							</HoverTooltip>
						) : null}
						{sessionDetails.map((detail) => {
							if (detail === "git") {
								return showGit && git ? (
									<GitCounts
										key="git"
										git={git}
										showTitle={!(canHover && s.hoverPreviews)}
										onOpenPr={(url) => void bridge.open(url)}
										onOpenChanges={() => (setOpenMobile(false), s.clearSelection({ agent, session: c.session }), void s.openChangesFromSidebar(agent, c.session))}
									/>
								) : null;
							}
							if (detail === "model") {
								if (!effectiveModel) return null;
								const tip = isModelOverride ? `${effectiveModel} (override)` : effectiveModel;
								return (
									<HoverTooltip key="model">
										<TooltipTrigger
											render={
												<span
													data-slot="row-model"
													data-model={effectiveModel}
													data-override={isModelOverride ? "" : undefined}
													className={cn(
														"inline-flex shrink-0 items-center",
														mutedRow
															? "opacity-55 group-hover/menu-button:opacity-100"
															: isModelOverride
																? "opacity-100"
																: "opacity-80 group-hover/menu-button:opacity-100",
													)}
												/>
											}
										>
											<ModelIcon model={effectiveModel} className="size-3!" />
										</TooltipTrigger>
										<TooltipContent>{tip}</TooltipContent>
									</HoverTooltip>
								);
							}
							if (detail === "folder") {
								if (!folderLabel) return null;
								return (
									<span
										key="folder"
										data-slot="row-folder"
										title={c.folder}
										className="hidden max-w-20 shrink-0 truncate rounded bg-sidebar-accent/70 px-1 text-[10.5px] leading-4 text-muted-foreground @[130px]/details:inline"
									>
										{folderLabel}
									</span>
								);
							}
							if (detail === "mode") {
								if (!effectiveMode) return null;
								return (
									<span
										key="mode"
										data-slot="row-mode"
										className={cn(
											"hidden shrink-0 rounded px-1 text-[10.5px] leading-4 font-medium @[130px]/details:inline",
											effectiveMode === "bypass"
												? "bg-del/14 text-del"
												: effectiveMode === "plan"
													? "bg-plan/14 text-plan"
													: "bg-sidebar-accent/70 text-muted-foreground",
										)}
									>
										{effectiveMode}
									</span>
								);
							}
							if (detail === "reasoning") {
								if (!effectiveThinking) return null;
								return (
									<span
										key="reasoning"
										data-slot="row-reasoning"
										className="hidden shrink-0 font-mono text-[10.5px] leading-4 text-faint @[130px]/details:inline"
									>
										{EFFORT_SHORT[effectiveThinking] ?? effectiveThinking}
									</span>
								);
							}
							return null;
						})}
					</span>
				</SidebarMenuButton>
				{/* More and the trailing avatar share one centre across both zones and the main list (16px from list/zone edge). */}
				{time || showAgent ? (
					<SidebarMenuBadge className={cn("gap-2", hasBrowserAudio && "right-7")}>
						{time ? <span data-slot="row-time" data-running={isRunningTurn ? "" : undefined} data-background={isRunningBg ? "" : undefined} data-queued={queued ? "" : undefined} className={cn("whitespace-nowrap tabular-nums", isRunningTurn && "font-mono text-add", (isRunningBg || queued) && "font-mono text-muted-foreground", !elapsed && !queued && mutedRow && "text-faint/60 group-hover/menu-item:text-sidebar-accent-foreground", !showAgent && UNDER_ACTIONS)}>{time}</span> : null}
						{showAgent ? <AgentAvatar agent={s.sidebarAgent(agent) ?? { id: agent }} size="xs" className={UNDER_ACTIONS} aria-label={agent} /> : null}
					</SidebarMenuBadge>
				) : null}
				{/* The row's menu as a button: a stop of its own after the row (Tab from the list), shown with the pointer or the keyboard on the row; its keys are not the list's. */}
				<RowMore title={title} tip="Pin, rename, branch, remove and more" paired={hasBrowserAudio} data-action="more" onMenu={menu} />
				{hasBrowserAudio ? (
					<HoverTooltip>
						<TooltipTrigger
							render={
								<SidebarMenuAction
									className={cn(ROW_ACTION, browserAudioAudible ? "text-info hover:text-info peer-hover/menu-button:text-info peer-data-active/menu-button:text-info" : "text-muted-foreground")}
									data-action="mute-browser"
									data-muted={!browserAudioAudible || undefined}
									aria-label={browserAudioAudible ? `Mute browser audio for ${title}` : `Unmute browser audio for ${title}`}
									aria-pressed={!browserAudioAudible}
									onKeyDown={(e) => e.stopPropagation()}
									onPointerDown={(e) => e.stopPropagation()}
									onMouseDown={(e) => e.stopPropagation()}
									onClick={(e) => {
										e.stopPropagation();
										s.toggleConversationBrowserMute(agent, c.session);
									}}
								/>
							}
						>
							{browserAudioAudible ? <Volume2Icon /> : <VolumeXIcon />}
						</TooltipTrigger>
						<TooltipContent>{browserAudioAudible ? "Mute browser audio" : "Unmute browser audio"}</TooltipContent>
					</HoverTooltip>
				) : null}
			</SidebarMenuItem>
			{subRows}
		</>
	);
});

/** What a list of rows has picked (the conversation or running sub-task in front) and does with a pick (opens it): the same for every list. */
export function rowsPick() {
	const s = store;
	return {
		value: s.active?.kind === "chat" || s.active?.kind === "peer-chat" ? conversationKey(s.active.agent, s.active.session) : s.active?.kind === "task" && s.active.task !== undefined ? subtaskKey(s.active.task) : null,
		onValueChange: onPick((key) => {
			if (key.startsWith("#task:")) return void s.openTask(Number(key.slice(6)), true);
			const at = key.indexOf(":");
			void s.openFromSidebar(key.slice(0, at), key.slice(at + 1));
		}),
	};
}

/** A cross-agent list of conversation rows with arrow-key navigation, each with its agent's avatar where the list shows several agents without an agent grouping (`showAgent` overrides when a parent already scoped the agent). */
export function EntryRows({ label, entries, showAgent, inPinned = false }: { label: string; entries: Entry[]; showAgent?: boolean; inPinned?: boolean }) {
	const zoneId = useContext(ZoneId);
	const resolvedShowAgent = showAgent ?? store.rowShowsAgent(undefined, zoneId);
	return (
		<Listbox aria-label={label} className="outline-none" {...LISTBOX} {...rowsPick()} render={<SidebarMenu />}>
			{entries.map((e) => <ConversationRow key={conversationKey(e.agent, e.c.session)} agent={e.agent} c={e.c} showAgent={resolvedShowAgent} inPinned={inPinned} />)}
		</Listbox>
	);
}

/** What a lens draws when it has no rows: stock `Empty`, with its icon, a foreground title, its description, and direct actions. */
export function LensEmpty({ icon: Icon, title, actions, children }: { icon: LucideIcon; title: string; actions?: ReactNode; children: ReactNode }) {
	return (
		<Empty data-slot="lens-empty">
			<EmptyHeader>
				<EmptyMedia variant="icon"><Icon /></EmptyMedia>
				<EmptyTitle className="text-foreground">{title}</EmptyTitle>
				<EmptyDescription>{children}</EmptyDescription>
			</EmptyHeader>
			{actions ? <EmptyContent className="flex-row flex-wrap justify-center">{actions}</EmptyContent> : null}
		</Empty>
	);
}
