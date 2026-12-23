import type { BoardBrief, Conversation, GoalInfo, SwarmInfo, TodoEntry } from "./api.ts";
import type { Standing } from "./standing.ts";

export interface Entry {
	agent: string;
	c: Conversation;
}

/** A conversation among several agents' conversations: a row's value in its list, a key in a set. */
export const conversationKey = (agent: string, session: string) => `${agent}:${session}`;

export const isEphemeral = (c: Conversation) => c.session.startsWith("_t");

export interface WorktreeGroup {
	path: string;
	branch: string;
	repo: string;
	entries: Entry[];
}

/** The worktrees conversations work in, each with its conversations: the newest first, in both. */
export function worktreeGroups(entries: Entry[]): WorktreeGroup[] {
	const byPath = new Map<string, WorktreeGroup>();
	for (const e of [...entries].sort((x, y) => y.c.last - x.c.last)) {
		const w = e.c.worktree;
		if (!w) continue;
		const group = byPath.get(w.path);
		if (group) group.entries.push(e);
		else byPath.set(w.path, { path: w.path, branch: w.branch, repo: w.repo, entries: [e] });
	}
	return [...byPath.values()];
}

/** What stands for every agent: a source's subscriber, a schedule's or a source's scope "global". */
export const EVERY = "all agents";

/** A line of a source's subscribers ("books", "books/side", "books (a fresh conversation …)") as the agent and conversation it is. */
export const subscriber = (who: string) => {
	const agent = who.split(/[/ ]/)[0];
	return { agent, session: who.includes("/") ? who.slice(agent.length + 1) : who.includes("(") ? "new" : "main" };
};

export type WorkItem =
	| { kind: "board"; board: BoardBrief & { runs?: number[] } }
	| { kind: "todos"; todos: TodoEntry }
	| { kind: "goal"; goal: GoalInfo }
	| { kind: "swarm"; swarm: SwarmInfo };

export const workKey = (w: WorkItem) =>
	w.kind === "board"
		? `board:${w.board.id}`
		: w.kind === "todos"
			? `todos:${w.todos.agent}:${w.todos.session}`
			: w.kind === "goal"
				? `goal:${w.goal.agent}:${w.goal.session}`
				: `swarm:${w.swarm.agent}:${w.swarm.session}`;

/** Whether a work item currently needs attention, is actively running, or hit an error/limit. */
export function workStanding(w: WorkItem): Standing | undefined {
	if (w.kind === "board") {
		const c = w.board.counts;
		if (c.blocked > 0) return "waits";
		if (c.taken > 0) return "working";
		if (c.failed > 0) return "failed";
		return undefined;
	}
	if (w.kind === "todos") return w.todos.items.some((i) => i.status === "in_progress") ? "working" : undefined;
	if (w.kind === "goal") {
		if (w.goal.status === "blocked") return "waits";
		if (w.goal.status === "active") return "working";
		if (w.goal.status === "limit") return "failed";
		return undefined;
	}
	if (w.swarm.status === "waiting") return "waits";
	if (w.swarm.status === "active") return "working";
	if (w.swarm.status === "limit") return "failed";
	return undefined;
}

/** Whom a work item belongs to: an agent id, or `EVERY` for a global board. */
export function workOwners(w: WorkItem): string[] {
	if (w.kind === "board") return [w.board.scope === "global" ? EVERY : w.board.agent];
	if (w.kind === "todos") return [w.todos.agent];
	if (w.kind === "goal") return [w.goal.agent];
	return [w.swarm.agent];
}
