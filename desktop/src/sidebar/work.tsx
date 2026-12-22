import { ClipboardListIcon, ListChecksIcon, SearchIcon, TargetIcon, UsersIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { SidebarGroup, SidebarMenu } from "@/components/ui/sidebar";
import { contextMenu, type MenuEntry } from "@/components/page-menu";
import { api, type BoardBrief, type GoalInfo, type SwarmInfo, type TodoEntry, type WorkLists } from "../api.ts";
import { boardLabel } from "../Board.tsx";
import { EVERY, mostStanding, WORK_KIND_LABEL, type WorkItem, workKey, type WorkSection, workSections, workStanding } from "../lenses.ts";
import { store, useModel, WORK } from "../model.ts";
import { EMPTY_TILE_STATUS, type TileStatus } from "../standing.ts";
import { oneLine, plural } from "../text.ts";
import { useLoad } from "../use-load.ts";
import { AddButton, AddMenu } from "./add-menu.tsx";
import { ConversationsSkeleton, LensEmpty, LensRow, type MenuPoint } from "./rows.tsx";
import { AgentLabel, LensSection } from "./section.tsx";

/** Last loaded work snapshot per host, so switching lenses back renders immediately while refreshing. */
let cached: { host: string; data: WorkLists } | undefined;

let mounts = 0;

const currentWork = () => (cached?.host === (store.service.host ?? "") ? cached.data : undefined);

/** How many work items each filter keeps, from what the list last loaded (the filter menu opens over a loaded list). */
export const workCounts = () => store.filterCounts("work", currentWork());

/** Whether the Work lens has nothing to filter or group in the toolbar. */
export function workEmpty() {
	const lists = currentWork();
	if (!lists) return { empty: true, unfilteredEmpty: true };
	const view = store.lensView("work");
	const order = store.scopedAgents().map((a) => a.id);
	const empty = store.workSections(lists).length === 0;
	const unfilteredEmpty = view.filters.length === 0 && !store.isSearching() ? empty : workSections("none", lists, { scope: store.scope, order, filters: [] }).length === 0;
	return { empty, unfilteredEmpty };
}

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

const NewWorkButton = () => <AddButton action="new-work" label="New work"><WorkItems /></AddButton>;

export function WorkNew() {
	return (
		<AddMenu label="New work" disabled={store.loadingWorkspace}>
			<WorkItems />
		</AddMenu>
	);
}

export function boardCountsSummary(b: BoardBrief): string {
	const c = b.counts;
	const parts = [c.taken ? `${c.taken} in progress` : "", c.open ? `${c.open} open` : "", c.blocked ? `${c.blocked} waiting` : "", c.failed ? `${c.failed} failed` : "", c.done ? `${c.done} done` : ""].filter(Boolean);
	return parts.join(" · ") || (c.notes ? plural(c.notes, "note") : "empty");
}

function boardTrail(b: BoardBrief): string | undefined {
	const c = b.counts;
	const total = c.open + c.taken + c.done + c.failed + c.blocked;
	if (total > 0) return `${c.done}/${total}`;
	return c.notes > 0 ? plural(c.notes, "note") : undefined;
}

function todosPreview(t: TodoEntry): string {
	return t.items.map((i) => `${i.status === "done" ? "✓" : i.status === "in_progress" ? "▸" : "○"} ${i.text}`).join("\n");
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
		const sure = await s.pick({ title: `Clear ${kind} for ${item.agent}?`, items: [{ value: "yes", label: `Clear ${kind}`, tone: "bad" }, { value: "no", label: "Cancel" }] });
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

export function WorkBody() {
	const s = useModel(store);
	if (s.waitingForDaemon) return <SidebarGroup className="gap-1 pt-0"><ConversationsSkeleton /></SidebarGroup>;
	return <WorkBodyLoaded />;
}

function WorkBodyLoaded() {
	const s = store;
	useModel(WORK);
	const host = s.service.host ?? "";
	const [mount] = useState(() => ++mounts);
	const loaded = useLoad(async () => {
		const data = await api.work();
		cached = { host, data };
		s.touch();
		return data;
	}, [host, WORK.v, mount]);
	const data = loaded.data ?? (cached?.host === host ? cached.data : undefined);
	if (!data && loaded.loading) return <SidebarGroup className="gap-1 pt-0"><ConversationsSkeleton /></SidebarGroup>;
	if (!data && loaded.error) {
		return (
			<div data-slot="lens-list" data-lens="work" className="flex flex-col">
				<LensEmpty icon={ClipboardListIcon} title="Could not load work" actions={<Button variant="outline" size="sm" onClick={loaded.reload}>Retry</Button>}>
					{loaded.error}
				</LensEmpty>
			</div>
		);
	}
	const lists: WorkLists = data ?? { boards: [], todos: [], goals: [], swarms: [] };
	const sections = s.workSections(lists);
	const sole = s.soleAgent();
	const byAgent = s.groupBys("work").includes("agent");
	const showOwner = !byAgent && !sole;

	const row = (w: WorkItem) => {
		const standing = workStanding(w);
		if (w.kind === "board") {
			const b = w.board;
			const title = b.name || (b.scope === "local" ? s.titleOf(b.agent, b.session) : b.scope === "global" ? EVERY : b.agent);
			const owner = b.scope === "global" ? EVERY : b.agent;
			const sub = showOwner && title !== owner ? owner : undefined;
			return (
				<LensRow
					key={workKey(w)}
					data-work="board"
					data-work-id={b.id}
					title={title}
					sub={sub}
					icon={ClipboardListIcon}
					about={`${boardLabel(b)} — ${boardCountsSummary(b)}`}
					trail={boardTrail(b)}
					standing={standing}
					onOpen={() => void s.openBoard(b)}
					onMenu={(where) => void menuForBoard(b, where)}
				/>
			);
		}
		if (w.kind === "todos") {
			const t = w.todos;
			const done = t.items.filter((i) => i.status === "done").length;
			const current = t.items.find((i) => i.status === "in_progress") ?? t.items.find((i) => i.status === "pending");
			const title = s.titleOf(t.agent, t.session);
			const stepText = current ? oneLine(current.text) : "all done";
			const sub = showOwner ? `${t.agent} · ${stepText}` : stepText;
			return (
				<LensRow
					key={workKey(w)}
					data-work="todos"
					data-work-id={`${t.agent}:${t.session}`}
					title={title}
					sub={sub}
					icon={ListChecksIcon}
					about={`${t.agent} · ${title}\n${todosPreview(t)}`}
					trail={`${done}/${t.items.length}`}
					standing={standing}
					onOpen={() => void s.openTab(t.agent, t.session, true, true, undefined, false, true)}
					onMenu={(where) => void menuForTodos(t, where)}
				/>
			);
		}
		if (w.kind === "goal") {
			const g = w.goal;
			const trail = g.status === "met" ? "met" : g.status === "paused" ? "paused" : `r${g.round}/${g.until}`;
			const extra = g.reason ? `\n${g.reason}` : g.note ? `\n${g.note}` : "";
			return (
				<LensRow
					key={workKey(w)}
					data-work="goal"
					data-work-id={`${g.agent}:${g.session}`}
					title={oneLine(g.objective)}
					sub={showOwner ? g.agent : undefined}
					icon={TargetIcon}
					about={`Goal (${g.status}, round ${g.round}/${g.until}) · ${g.agent} / ${s.titleOf(g.agent, g.session)}\n${g.objective}${extra}`}
					trail={trail}
					standing={standing}
					onOpen={() => void s.openTab(g.agent, g.session, true, true, undefined, false, true)}
					onMenu={(where) => void menuForLoop("goal", g, where)}
				/>
			);
		}
		const sw = w.swarm;
		const trail = sw.status === "done" ? "done" : sw.status === "paused" ? "paused" : `r${sw.round}/${sw.until}`;
		return (
			<LensRow
				key={workKey(w)}
				data-work="swarm"
				data-work-id={`${sw.agent}:${sw.session}`}
				title={oneLine(sw.objective)}
				sub={showOwner ? sw.agent : undefined}
				icon={UsersIcon}
				about={`Swarm (${sw.status}, round ${sw.round}/${sw.until}) · ${sw.agent} / ${s.titleOf(sw.agent, sw.session)}\n${sw.objective}${sw.note ? `\n${sw.note}` : ""}`}
				trail={trail}
				standing={standing}
				onOpen={() => void s.openTab(sw.agent, sw.session, true, true, undefined, false, true)}
				onMenu={(where) => void menuForLoop("swarm", sw, where)}
			/>
		);
	};

	const nothing = !lists.boards.length && !lists.todos.some((t) => t.items.length > 0) && !lists.goals.length && !lists.swarms.length;
	const view = s.lensView("work");
	const filtered = view.filters.length > 0;
	const q = s.searchQuery.trim();
	const searching = q.length > 0;
	const scoped = s.scope.length > 0;
	const sectionStatus = (section: WorkSection): TileStatus => {
		const out: TileStatus = { ...EMPTY_TILE_STATUS };
		for (const item of section.items) {
			const st = workStanding(item);
			if (st) out[st]++;
		}
		return out;
	};
	const renderSection = (section: WorkSection, depth = 0) => (
		<LensSection key={section.key} nested={depth > 0} name={section.key} agent={section.agent} label={section.kind ? WORK_KIND_LABEL[section.kind] : section.agent ? <AgentLabel id={section.agent} status={sectionStatus(section)} /> : undefined} standing={mostStanding(section.items.map(workStanding))}>
			{section.children?.length ? section.children.map((child) => renderSection(child, depth + 1)) : <SidebarMenu>{section.items.map((w) => row(w))}</SidebarMenu>}
		</LensSection>
	);

	return (
		<div data-slot="lens-list" data-lens="work" data-group-by={s.groupBys("work").join(",")} className="flex flex-col">
			{nothing ? (
				<LensEmpty icon={ClipboardListIcon} title="No ongoing work" actions={<NewWorkButton />}>
					Boards, step lists, goals and swarms appear here as agents work on multi-step jobs.
				</LensEmpty>
			) : sections.length ? null : (
				<LensEmpty
					icon={searching ? SearchIcon : ClipboardListIcon}
					title={searching ? "No matches" : "No work"}
					actions={
						searching ? (
							<>
								<Button variant="outline" size="sm" data-empty-action="clear-search" onClick={() => s.closeSearch()}>Clear search</Button>
								{filtered ? <Button variant="outline" size="sm" data-empty-action="clear-filters" onClick={() => s.clearLensFilters("work")}>Clear filters</Button> : null}
								{scoped ? <Button variant="outline" size="sm" data-empty-action="all-agents" onClick={() => s.setScope([])}>All agents</Button> : null}
							</>
						) : filtered ? (
							<>
								<Button variant="outline" size="sm" data-empty-action="clear-filters" onClick={() => s.clearLensFilters("work")}>Clear filters</Button>
								{scoped ? <Button variant="outline" size="sm" data-empty-action="all-agents" onClick={() => s.setScope([])}>All agents</Button> : null}
							</>
						) : (
							<>
								<NewWorkButton />
								{scoped ? <Button variant="outline" size="sm" data-empty-action="all-agents" onClick={() => s.setScope([])}>All agents</Button> : null}
							</>
						)
					}
				>
					{searching ? `No work matches “${q}”.` : filtered ? (view.filters.includes("needs") ? "Nothing needs your attention right now." : "No active work right now.") : sole ? `${sole.id} has no boards, step lists, goals or swarms yet.` : "None of the picked agents has boards, step lists, goals or swarms yet."}
				</LensEmpty>
			)}
			{sections.map((section) => renderSection(section))}
		</div>
	);
}
