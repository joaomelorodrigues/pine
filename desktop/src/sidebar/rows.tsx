import { PinIcon } from "lucide-react";
import { cn } from "cn";
import { SidebarMenuSubButton, SidebarMenuSubItem } from "@/components/ui/sidebar";
import { Skeleton } from "@/components/ui/skeleton";
import { AgentAvatar } from "@/components/agent-avatar";
import { contextMenu, type MenuEntry } from "@/components/page-menu";
import { StatusMark } from "@/components/status-mark";
import type { Conversation as Conv } from "../api.ts";
import { bridge } from "../bridge.ts";
import { SHOW_IN } from "../FileActions.tsx";
import { canShareText, shareConversation } from "../share.ts";
import { store } from "../model.ts";
import { isUntrustedSession } from "../../../src/references.ts";
import { carrying, type useReorder } from "./reorder.ts";
import { agentName } from "../agent-names.ts";

/** The agents a conversation can be handed to, as the entries of a menu's submenu: every agent but the one it is with (`but`). */
const otherAgents = (but?: string): MenuEntry[] => store.agents.filter((a) => a.id !== but).map((a) => ({ id: `agent:${a.id}`, label: agentName(a.id) }));

/** What a conversation's right click offers. */
export function conversationItems(c: Conv, agent?: string): MenuEntry[] {
	const archived = agent ? store.isArchived(agent, c.session) : c.archived !== undefined;
	const unread = agent && c.tasks ? [{ id: "unread", label: store.isUnread(agent, c.session) ? "Mark as Read" : "Mark as Unread" }] : [];
	if (agent && store.isPeerTarget(agent)) {
		return [
			{ id: "open", label: "Open" },
			{ id: "sep-manage", label: "", separator: true },
			{ id: "sep", label: "", separator: true },
			...unread,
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
		...(agent && !c.session.endsWith("~u") && otherAgents(agent).length ? [{ id: "to-agent", label: "Move to Agent", items: otherAgents(agent) }] : []),
		{ id: "sep", label: "", separator: true },
		...unread,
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
	if (picked === "unread") s.setUnread(agent, c.session, !s.isUnread(agent, c.session));
	if (picked === "pin") await s.pin({ agent, session: c.session }, !c.pinned);
	if (picked === "rename") {
		const name = s.titleOf(agent, c.session);
		const to = await s.pick({ title: `Rename ${name}`, items: [], free: true, rename: true, placeholder: "New name", initial: name, selected: name.length });
		if (to?.trim()) await s.rename(agent, c.session, to.trim());
	}
	if (picked === "archive") await s.archiveMany([{ agent, session: c.session }], !s.isArchived(agent, c.session));
	if (picked === "discard-draft") s.discardDraft(agent, c.session);
	if (picked === "remove") {
		const sure = await s.pick({ title: `Remove the conversation ${s.titleOf(agent, c.session)} with ${agentName(agent)}?`, items: [{ value: "yes", label: "Remove permanently", about: "This deletes the messages, the permissions you gave the agent here, the conversation's subscriptions, and anything set up only for this conversation.", tone: "bad" }, { value: "no", label: "Cancel" }] });
		if (sure === "yes") await s.removeConversation(agent, c.session);
	}
}

/** A title that is not known yet (what was said is not loaded): a bar of a title's size in its place. */
export function Title({ agent, session }: { agent: string; session: string }) {
	const s = store;
	return s.titleKnown(agent, session) ? <>{s.titleOf(agent, session)}</> : <Skeleton data-slot="title-skeleton" className="inline-block h-3 w-24 align-middle" />;
}

/** A conversation in the side bar: its title, a pin where it is pinned, and what it calls for. With `face`, whose it is. */
export function ChatRow({ agent, c, face, drag }: { agent: string; c: Conv; face?: boolean; /** What lets it change places (`useReorder`), where the list can be put in order. */ drag?: ReturnType<typeof useReorder> }) {
	const s = store;
	const standing = s.standing(agent, [c.session]);
	return (
		<SidebarMenuSubItem {...(drag ?? carrying({ agent, session: c.session }))}>
			<SidebarMenuSubButton
				render={<button type="button" />}
				data-slot="agent-chat"
				data-agent={agent}
				data-session={c.session}
				isActive={s.active?.kind === "chat" && s.active.agent === agent && s.active.session === c.session}
				className={cn("w-full text-muted-foreground data-active:text-foreground max-md:text-base max-md:data-active:bg-transparent", face ? "h-8 max-md:h-12 max-md:gap-3" : "max-md:h-11")}
				onClick={() => void s.openTab(agent, c.session, true, true, undefined, false, true)}
				onContextMenu={(e) => (e.preventDefault(), void contextMenu(conversationItems(c, agent)).then((picked) => conversationPicked(agent, c, picked)))}
			>
				{face ? <AgentAvatar agent={s.sidebarAgent(agent) ?? { id: agent }} size="xs" className="max-md:size-7!" aria-label={agentName(agent)} /> : null}
				{c.pinned ? <PinIcon aria-label="Pinned" className="size-3!" /> : null}
				<span className="min-w-0 flex-1 truncate text-left"><Title agent={agent} session={c.session} /></span>
				{standing ? <StatusMark standing={standing} /> : null}
			</SidebarMenuSubButton>
		</SidebarMenuSubItem>
	);
}

/** The list of agents while it loads: rows of its shape. */
export function AgentsSkeleton() {
	return (
		<div data-slot="agents-skeleton" className="flex flex-col gap-0.5 p-2">
			{["60%", "75%", "50%"].map((width) => (
				<div key={width} className="flex h-14 items-center gap-2.5 px-2">
					<Skeleton className="size-10 shrink-0 rounded-[10px]" />
					<div className="flex flex-1 flex-col gap-2"><Skeleton className="h-3.5" style={{ width }} /><Skeleton className="h-3 w-4/5" /></div>
				</div>
			))}
		</div>
	);
}
