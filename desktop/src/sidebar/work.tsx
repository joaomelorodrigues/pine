import { ClipboardListIcon, TargetIcon, UsersIcon } from "lucide-react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { contextMenu, type MenuEntry } from "@/components/page-menu";
import { api, type BoardBrief, type GoalInfo, type SwarmInfo, type TodoEntry } from "../api.ts";
import { boardLabel } from "../Board.tsx";
import type { WorkItem } from "../entries.ts";
import { store, WORK } from "../model.ts";
import { plural } from "../text.ts";
import { agentName } from "../agent-names.ts";

type MenuPoint = { x: number; y: number };

export function WorkItems() {
	return (
		<>
			<DropdownMenuItem data-work-action="goal" onClick={() => void store.openGoalDraft()}>
				<TargetIcon />
				New goal
			</DropdownMenuItem>
			<DropdownMenuItem data-work-action="swarm" onClick={() => void store.openSwarmDraft()}>
				<UsersIcon />
				New swarm
			</DropdownMenuItem>
			<DropdownMenuItem data-work-action="board-task" onClick={() => void store.openBoardTaskDraft()}>
				<ClipboardListIcon />
				New board task
			</DropdownMenuItem>
		</>
	);
}

export function boardCountsSummary(b: BoardBrief): string {
	const c = b.counts;
	const parts = [c.taken ? `${c.taken} in progress` : "", c.open ? `${c.open} open` : "", c.blocked ? `${c.blocked} waiting` : "", c.failed ? `${c.failed} failed` : "", c.done ? `${c.done} done` : ""].filter(Boolean);
	return parts.join(" · ") || (c.notes ? plural(c.notes, "note") : "empty");
}

async function menuForBoard(b: BoardBrief, where?: MenuPoint) {
	const s = store;
	const items: MenuEntry[] = [
		{ id: "open", label: "Open Board" },
		{ id: "add", label: "Add Task…" },
		{ id: "sep", label: "", separator: true },
		{ id: "remove", label: "Remove Board…", danger: true },
	];
	const picked = await contextMenu(items, where);
	if (picked === "open") return void s.openBoard(b);
	if (picked === "add") {
		const text = await s.pick({ title: `Add a task to ${boardLabel(b)}`, items: [], free: true, placeholder: "Task description" });
		if (text?.trim() && (await s.attempt(() => api.boardPost(b.id, text.trim())))) WORK.touch();
		return;
	}
	if (picked === "remove") {
		const sure = await s.pick({ title: `Remove the board ${boardLabel(b)}?`, items: [{ value: "yes", label: "Remove", about: "This deletes the board's tasks, results and notes.", tone: "bad" }, { value: "no", label: "Cancel" }] });
		if (sure === "yes" && (await s.attempt(() => api.boardRemove(b.id)))) {
			s.flash("Removed the board.");
			WORK.touch();
		}
	}
}

async function menuForLoop(kind: "goal" | "swarm", item: GoalInfo | SwarmInfo, where?: MenuPoint) {
	const s = store;
	const title = kind === "goal" ? "Goal" : "Swarm";
	const act = (action: "pause" | "resume" | "clear") => (kind === "goal" ? api.setGoal(item.agent, item.session, { action }) : api.setSwarm(item.agent, item.session, { action }));
	const toggle = item.status === "active" ? { id: "pause", label: `Pause ${title}` } : { id: "resume", label: `Resume ${title}` };
	const picked = await contextMenu([
		{ id: "open", label: "Open Conversation" },
		toggle,
		{ id: "sep", label: "", separator: true },
		{ id: "clear", label: `Clear ${title}…`, danger: true },
	], where);
	if (picked === "open") return void s.openTab(item.agent, item.session);
	if (picked === "pause" || picked === "resume") {
		if (await s.attempt(() => act(picked))) WORK.touch();
		return;
	}
	if (picked === "clear") {
		const sure = await s.pick({ title: `Clear ${kind} for ${agentName(item.agent)}?`, items: [{ value: "yes", label: `Clear ${kind}`, tone: "bad" }, { value: "no", label: "Cancel" }] });
		if (sure === "yes" && (await s.attempt(() => act("clear")))) WORK.touch();
	}
}

async function menuForTodos(t: TodoEntry, where?: MenuPoint) {
	const s = store;
	const picked = await contextMenu([{ id: "open", label: "Open Conversation" }], where);
	if (picked === "open") void s.openTab(t.agent, t.session);
}

/** A work item's menu, the same in the side bar and on its agent's page in Settings. */
export const workMenu = (w: WorkItem, where?: MenuPoint): Promise<void> =>
	w.kind === "board" ? menuForBoard(w.board, where) : w.kind === "todos" ? menuForTodos(w.todos, where) : w.kind === "goal" ? menuForLoop("goal", w.goal, where) : menuForLoop("swarm", w.swarm, where);
