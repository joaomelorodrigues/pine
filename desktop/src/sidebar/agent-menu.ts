import { type MenuEntry } from "@/components/page-menu";
import type { AgentInfo } from "../api.ts";
import { store } from "../model.ts";
import { agentName } from "../agent-names.ts";

/** Asks for a folder and opens the unified lazy draft pre-filled with that folder and agent. */
export async function pickFolder(agent?: string): Promise<void> {
	const dir = await store.chooseFolder(agent ? `Choose a folder for a conversation with ${agentName(agent)}` : "Choose a folder for a conversation");
	if (dir) await store.openDraft({ ...(agent ? { agent } : {}), folder: dir });
}

/**
 * The menu of an agent in the list of agents (right click, or its More button).
 */
export function agentItems(a: AgentInfo, inline = false): MenuEntry[] {
	if (store.isPeerTarget(a.id)) {
		return [
			{ id: "new", label: inline ? "New conversation" : `New Conversation with ${agentName(a.id)}` },
			{ id: "sep-own", label: "", separator: true },
			{ id: "peers", label: "Manage in Pair…" },
		];
	}
	const items: MenuEntry[] = [
		{ id: "new", label: inline ? "New conversation" : `New Conversation with ${agentName(a.id)}` },
		{ id: "folder", label: inline ? "Open a folder…" : `Open a Folder with ${agentName(a.id)}…` },
	];
	if (a.subscriptions || a.schedules) {
		const action = a.subscriptionsPaused ? "Resume" : "Pause";
		const what = a.subscriptions && a.schedules
			? (inline ? "subscriptions & schedules" : "Subscriptions & Schedules")
			: a.schedules
				? (inline ? "schedules" : "Schedules")
				: (inline ? "subscriptions" : "Event Subscriptions");
		items.push({ id: "subscriptions", enabled: !store.pausingSubscriptions.has(a.id), label: `${action} ${what}` });
	}
	const notify = a.notify === false ? (inline ? "Turn on notifications" : "Turn On Notifications") : (inline ? "Mute notifications" : "Mute Notifications");
	items.push(
		{ id: "sep-own", label: "", separator: true },
		{ id: "rename", label: "Rename…" },
		{ id: "color", label: "Avatar…" },
		{ id: "background", label: inline ? "Chat background…" : "Chat Background…" },
		{ id: "notify", label: notify },
		{ id: "settings", label: inline ? "Agent settings…" : "Agent Settings…" },
	);
	if (!a.main) items.push({ id: "sep-remove", label: "", separator: true }, { id: "remove", label: `Remove ${agentName(a.id)}…`, danger: true });
	return items;
}

export type AgentEdit = "rename" | "color";

/** Does what was picked from an agent's menu. Its name and avatar are changed where the side bar shows the agent (`store.editAgent`), unless `edit` says where. */
export async function agentPicked(a: AgentInfo, picked: string | undefined | null, edit: (what: AgentEdit) => void = (what) => store.editAgent(a.id, what)): Promise<void> {
	const s = store;
	if (picked === "new") await s.openDraft({ agent: a.id });
	if (picked === "folder") await pickFolder(a.id);
	if (picked === "subscriptions") await s.setSubscriptionsPaused(a.id, !a.subscriptionsPaused);
	if (picked === "rename" || picked === "color") edit(picked);
	if (picked === "background") s.chooseBackground(a.id);
	if (picked === "notify") await s.notifyAgent(a.id, a.notify === false);
	if (picked === "settings") s.openSettings("agents", a.id);
	if (picked === "peers") s.openSettings("pair");
	if (picked === "remove") await s.removeAgent(a.id);
}

