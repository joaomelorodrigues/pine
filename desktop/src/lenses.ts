import type { BoardBrief, Conversation, GoalInfo, GroupList, Route, Schedule, SourceInfo, SwarmInfo, TodoEntry, WorkLists } from "./api.ts";
import { type Standing, STANDING_WEIGHT } from "./standing.ts";
import { DEFAULT_LENS, isLens, LENSES, type Lens } from "../electron/window-layout.ts";

export { DEFAULT_LENS, isLens, LENSES, type Lens };

export const LENS_LABEL: Record<Lens, string> = {
	all: "Conversations",
	work: "Work",
	automations: "Automations",
};

export const LENS_ABOUT: Record<Lens, string> = {
	all: "Conversations by agent, folder or time",
	work: "Boards, step lists, goals and swarms",
	automations: "Sources, schedules and routes, and the conversations they wake",
};

/** How each lens can cut its list into sections, the first being the default. */
export const GROUP_BY = {
	all: ["agent", "folder", "time", "none"],
	work: ["kind", "agent", "none"],
	automations: ["kind", "agent", "none"],
} as const satisfies Record<Lens, readonly string[]>;

export type GroupBy = (typeof GROUP_BY)[Lens][number];

const GROUP_BY_LABEL: Record<GroupBy, string> = { agent: "Agent", time: "Time", none: "None", folder: "Folder", kind: "Kind" };

/** What each lens can be filtered by. Several at once: the state ones (unread, working) widen each other, the others narrow. */
export const FILTERS = {
	all: ["unread", "working", "pinned"],
	work: ["active", "needs"],
	automations: ["errors"],
} as const satisfies Record<Lens, readonly string[]>;

export type Filter = (typeof FILTERS)[Lens][number];

export const FILTER_LABEL: Record<Filter, string> = { unread: "Unread", working: "Working", pinned: "Pinned", active: "Active", needs: "Needs you", errors: "With errors" };

/**
 * What each lens keeps of its own: the group-by the owner chose (none chosen means the default for the scope) and the
 * filters that are on. Which agents are shown (`scope`) is shared across every lens.
 */
export interface LensView {
	/** Ordered list of active group-by levels when the owner chose other than the scope's default. */
	group?: GroupBy[];
	/** How the conversations are ordered, where the owner chose (the Agents lens): one order for the whole list, in every grouping. */
	sort?: Sort;
	filters: Filter[];
}

/** What a list of conversations is ordered by (in tie-breaking priority order; empty means unsorted), and which way (`up` is ascending: oldest first, A before Z, idle before active). */
export interface Sort {
	by: SortBy[];
	up: boolean;
}

export const SORT_BY = ["last", "name", "active"] as const;

export type SortBy = (typeof SORT_BY)[number];

export const SORT_LABEL: Record<SortBy, string> = { last: "Last used", name: "Name", active: "Active" };

/** The order a list has while the owner chose none: the last used first. */
export const DEFAULT_SORT: Sort = { by: ["last"], up: false };

/** Normalizes a raw list of sort keys: keeps valid options and deduplicates in priority order. */
export function normalizeSortBy(raw: readonly SortBy[]): SortBy[] {
	const allowed = SORT_BY as readonly SortBy[];
	const out: SortBy[] = [];
	for (const s of raw) {
		if (allowed.includes(s) && !out.includes(s)) out.push(s);
	}
	return out;
}

/** Whether two sorts carry the exact same priority keys and direction. */
export function sameSort(a: Sort, b: Sort): boolean {
	return a.up === b.up && a.by.length === b.by.length && a.by.every((v, i) => v === b.by[i]);
}

/** Toggles a sort criterion on or off in priority order (unchecking the last leaves `[]`). */
export function toggleSortByIn(current: readonly SortBy[], picked: SortBy): SortBy[] {
	if (!(SORT_BY as readonly SortBy[]).includes(picked)) return [...current];
	const active = normalizeSortBy(current);
	return active.includes(picked) ? active.filter((s) => s !== picked) : [...active, picked];
}

/** Parses a persisted sort string ("name:up", "active,last:down", or "none:down") into a normalized `Sort`. */
export function parseSort(raw: string | undefined): Sort | undefined {
	if (!raw) return undefined;
	const [keys, way] = raw.split(":");
	if (way !== "up" && way !== "down") return undefined;
	if (keys === "none") return { by: [], up: way === "up" };
	const by = normalizeSortBy(keys.split(",") as SortBy[]);
	return by.length ? { by, up: way === "up" } : undefined;
}

/** Serializes a `Sort` for window-layout / localStorage persistence ("name:up", "active,last:down", "none:down"). */
export function formatSort(sort: Sort): string {
	return `${sort.by.length ? sort.by.join(",") : "none"}:${sort.up ? "up" : "down"}`;
}

export const isSort = (value: unknown): value is Sort => {
	if (!value || typeof value !== "object") return false;
	const v = value as { by?: unknown; up?: unknown };
	return Array.isArray(v.by) && v.by.every((s) => (SORT_BY as readonly unknown[]).includes(s)) && typeof v.up === "boolean";
};

/** Numeric priority for a conversation or section standing (0 when idle). */
export const standingWeight = (standing: Standing | undefined): number => (standing ? STANDING_WEIGHT[standing] : 0);

/** Compares two things by a multi-level sort: when last used, name, and/or active standing, in priority order. */
export function compareBy<T>(sort: Sort, last: (x: T) => number, name: (x: T) => string, active?: (x: T) => number): (x: T, y: T) => number {
	const way = sort.up ? 1 : -1;
	return (x, y) => {
		for (const by of sort.by) {
			let diff = 0;
			if (by === "name") diff = way * name(x).localeCompare(name(y));
			else if (by === "last") diff = way * (last(x) - last(y));
			else if (by === "active" && active) diff = way * (active(x) - active(y));
			if (diff !== 0) return diff;
		}
		return 0;
	};
}

/** An order of conversations across agents; without one, the last used first. */
export type EntryOrder = (x: Entry, y: Entry) => number;

export const freshLensViews = (): Record<string, LensView> => ({
	all: { filters: [] },
	work: { filters: [] },
	automations: { filters: [] },
});

/**
 * The key a lens's view (group-by, sort, filters) is kept under: the lens alone for All agents (or several), and
 * `<lens>:<agent>` for one agent alone, so each agent keeps its own view apart from All agents and from other agents.
 */
export const viewKey = (lens: Lens, scope: string[]): string => (scope.length === 1 ? `${lens}:${scope[0]}` : lens);

/** The lens a view key belongs to, or undefined when the key is neither a lens nor `<lens>:<agent>`. */
export function viewKeyLens(key: string): Lens | undefined {
	if (isLens(key)) return key;
	const colon = key.indexOf(":");
	if (colon <= 0 || colon === key.length - 1) return undefined;
	const lens = key.slice(0, colon);
	return isLens(lens) ? lens : undefined;
}

/** The agent id a per-agent view key belongs to, or undefined for an All-agents key. */
export function viewKeyAgent(key: string): string | undefined {
	const colon = key.indexOf(":");
	if (colon <= 0 || colon === key.length - 1) return undefined;
	return isLens(key.slice(0, colon)) ? key.slice(colon + 1) : undefined;
}

// ---- scope ----------------------------------------------------------------------------------------------

export const inScope = (scope: string[], agent: string) => scope.length === 0 || scope.includes(agent);

/** The scope with the agent added, or taken out when it was in. */
export const toggledIn = (scope: string[], agent: string) => (scope.includes(agent) ? scope.filter((id) => id !== agent) : [...scope, agent]);

/** The order in which agents get a section each: the scope's own order, else the main agent first and the others by name. */
export function agentOrder(agents: Array<{ id: string; main?: boolean }>, scope: string[]): string[] {
	if (scope.length) return scope.filter((id) => agents.some((a) => a.id === id));
	return [...agents].sort((x, y) => Number(Boolean(y.main)) - Number(Boolean(x.main)) || x.id.localeCompare(y.id)).map((a) => a.id);
}

// ---- group by -------------------------------------------------------------------------------------------

/** The group-by a lens has while the owner chose none: each agent with its conversations (or by folder for one agent alone), each kind of automation. */
export function defaultGroupBy(lens: Lens, scope: string[] = []): GroupBy {
	if (lens === "all" && scope.length === 1) return "folder";
	return GROUP_BY[lens][0];
}

/** Automations has no Agent sections for one agent alone: it draws by kind then, and keeps the choice for a wider scope. */
const agentOffered = (lens: Lens, scope: string[]) => lens === "all" || scope.length !== 1;

/** Whether two group-by lists carry the exact same levels in the same order. */
export function sameGroupBy(a: readonly GroupBy[], b: readonly GroupBy[]): boolean {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}

/** Normalizes a raw list of group-by levels for a lens: keeps only valid options, deduplicates in order, and keeps `none` exclusive. */
export function normalizeGroupBy(lens: Lens, raw: readonly GroupBy[]): GroupBy[] {
	const allowed = GROUP_BY[lens] as readonly GroupBy[];
	const out: GroupBy[] = [];
	for (const g of raw) {
		if (!allowed.includes(g)) continue;
		if (g === "none") return ["none"];
		if (!out.includes(g)) out.push(g);
	}
	return out;
}

/** Parses a persisted group-by string ("folder" or "folder,time") into normalized levels for `lens`. */
export function parseGroupBy(lens: Lens, raw: string | undefined): GroupBy[] | undefined {
	if (!raw) return undefined;
	const parsed = normalizeGroupBy(lens, raw.split(",") as GroupBy[]);
	return parsed.length ? parsed : undefined;
}

/** Serializes group-by levels for window-layout / localStorage persistence ("folder" or "folder,time"). */
export function formatGroupBy(groups: readonly GroupBy[]): string {
	return groups.join(",");
}

/** Toggles a group-by option: appends as a sub-level when checked, removes when unchecked (falling back to `none` when none remain), and keeps `none` exclusive. */
export function toggleGroupByIn(current: readonly GroupBy[], picked: GroupBy, allowed: readonly GroupBy[]): GroupBy[] {
	if (!allowed.includes(picked)) return [...current];
	if (picked === "none") return ["none"];
	const active = current.filter((g) => g !== "none" && allowed.includes(g));
	if (active.includes(picked)) {
		const rest = active.filter((g) => g !== picked);
		return rest.length ? rest : ["none"];
	}
	return [...active, picked];
}

/** Moves an active group-by level `from` before or after another active level `to`, keeping other levels' relative order. */
export function reorderGroupByIn<G extends string>(current: readonly G[], from: G, to: G, place: "before" | "after"): G[] {
	const active = current.filter((g) => g !== "none");
	if (from === to || !active.includes(from) || !active.includes(to)) return [...current];
	const next = active.filter((g) => g !== from);
	const target = next.indexOf(to);
	next.splice(place === "after" ? target + 1 : target, 0, from);
	return next;
}

/** The ordered group-by levels a lens draws with now. Always non-empty. */
export function groupBysOf(lens: Lens, scope: string[], group?: GroupBy | readonly GroupBy[]): GroupBy[] {
	const raw = Array.isArray(group) ? group : group ? [group] : [];
	const chosen = raw.length ? normalizeGroupBy(lens, raw) : [defaultGroupBy(lens, scope)];
	const filtered = chosen.filter((g) => g !== "agent" || agentOffered(lens, scope));
	return filtered.length ? filtered : [GROUP_BY[lens][0]];
}

/** The primary (outermost) group-by a lens draws with. */
export function groupByOf(lens: Lens, scope: string[], group?: GroupBy | readonly GroupBy[]): GroupBy {
	return groupBysOf(lens, scope, group)[0];
}

/**
 * The grouping levels the view menu offers as checkboxes (excluding `none`, since unchecking all levels shows an
 * ungrouped list), the default first. With one agent shown there are no agents to group by: by folder is then the
 * default, and the agent mode is that agent's own list in the groups it keeps its conversations in, called Groups.
 */
export function groupByOptions(lens: Lens, scope: string[]): Array<{ value: Exclude<GroupBy, "none">; label: string }> {
	const single = lens === "all" && scope.length === 1;
	const list = GROUP_BY[lens].filter((g): g is Exclude<GroupBy, "none"> => g !== "none" && (g !== "agent" || agentOffered(lens, scope)));
	const ordered = single ? ["folder" as const, ...list.filter((g) => g !== "folder")] : list;
	return ordered.map((g) => ({ value: g, label: g === "agent" && single ? "Groups" : GROUP_BY_LABEL[g] }));
}

// ---- activity -------------------------------------------------------------------------------------------

/** The weightiest standing in a list (`STANDING_WEIGHT`); `undefined` when nothing calls for anything. */
export function mostStanding(standings: Iterable<Standing | undefined>): Standing | undefined {
	let most: Standing | undefined;
	for (const s of standings) {
		if (s && (!most || STANDING_WEIGHT[s] > STANDING_WEIGHT[most])) most = s;
	}
	return most;
}

/**
 * What a collapsible section or group shows on its header: folded, whatever its rows call for; open, only that one
 * waits, since its rows show the rest.
 */
export function sectionStanding(standing: Standing | undefined, open: boolean): Standing | undefined {
	return !open || standing === "waits" ? standing : undefined;
}

/** An agent that calls for something: it needs the owner (a question or an approval waits), works, failed its last run, or has a new answer. */
export interface Calling {
	agent: string;
	standing: Standing;
}

/** The agents that call for something, the weightiest standing first (`STANDING_WEIGHT`), each kind in the order given; `leaveOut` is not listed. */
export function activity(agents: string[], standing: (agent: string) => Standing | undefined, leaveOut?: string): Calling[] {
	const calling = agents.flatMap((agent) => {
		const s = agent === leaveOut ? undefined : standing(agent);
		return s ? [{ agent, standing: s }] : [];
	});
	// The sort is stable: each kind keeps the order given.
	return calling.sort((x, y) => STANDING_WEIGHT[y.standing] - STANDING_WEIGHT[x.standing]);
}

/** The agents with those in the activity first, then the others in the order given. */
export function activityFirst(agents: string[], standing: (agent: string) => Standing | undefined): string[] {
	const first = activity(agents, standing).map((c) => c.agent);
	return [...first, ...agents.filter((id) => !first.includes(id))];
}

const ACTIVITY_PAD_X = 12; // px-1.5 (6px each side)
const ACTIVITY_AVATAR = 24; // size-6
const ACTIVITY_GAP = 4; // gap-1 when unstacked
const ACTIVITY_STEP = 18; // size-6 with -space-x-1.5 when stacked
const ACTIVITY_MAX_STACKED = 4;

export type ActivityLayout =
	| { mode: "unstacked"; visible: number; overflow: 0 }
	| { mode: "stacked"; visible: number; overflow: number };

/**
 * Picks how many active agent avatars fit in `availableWidth` and whether to space them out or stack them:
 * - Unstacked when all `count` fit side by side (`gap-1`): every icon is directly clickable, no popover.
 * - Stacked without `+N` when all `count` fit overlapped (up to 4, or a pair at any width since 2 avatars take the
 *   same width as 1 + `+1`): every icon stays directly clickable, no popover.
 * - Stacked with `+N` once even stacking overflows: clicking opens the Activity grid popover.
 */
export function activityLayout(count: number, availableWidth?: number): ActivityLayout {
	if (count <= 1) return { mode: "unstacked", visible: count, overflow: 0 };
	if (availableWidth === undefined) {
		const visible = Math.min(count, 2);
		return { mode: "stacked", visible, overflow: count - visible };
	}
	const unstackedNeed = ACTIVITY_PAD_X + count * ACTIVITY_AVATAR + (count - 1) * ACTIVITY_GAP;
	if (unstackedNeed <= availableWidth) {
		return { mode: "unstacked", visible: count, overflow: 0 };
	}
	const stackedAllNeed = ACTIVITY_PAD_X + ACTIVITY_AVATAR + (count - 1) * ACTIVITY_STEP;
	if (count <= 2 || (count <= ACTIVITY_MAX_STACKED && stackedAllNeed <= availableWidth)) {
		return { mode: "stacked", visible: count, overflow: 0 };
	}
	const maxSlots = Math.floor((availableWidth - ACTIVITY_PAD_X - ACTIVITY_AVATAR) / ACTIVITY_STEP);
	const visible = Math.max(1, Math.min(ACTIVITY_MAX_STACKED, count - 1, maxSlots));
	return { mode: "stacked", visible, overflow: count - visible };
}

// ---- conversations --------------------------------------------------------------------------------------

export const projectKey = (folder: string) => `project:${folder}`;

export interface Entry {
	agent: string;
	c: Conversation;
}

/** A conversation among several agents' conversations: a row's value in its list, a key in a set. */
export const conversationKey = (agent: string, session: string) => `${agent}:${session}`;

/** Whether a conversation is in the Pinned section: pinned by the owner. */
export const isPinned = (c: Conversation) => c.pinned;

export const isEphemeral = (c: Conversation) => c.session.startsWith("_t");

const newestFirst = (x: Entry, y: Entry) => y.c.last - x.c.last;

const newest = (entries: Entry[]) => entries.reduce((last, e) => Math.max(last, e.c.last), 0);

export type Day = "today" | "yesterday" | "week" | "earlier" | "never";

export const DAYS: readonly Day[] = ["today", "yesterday", "week", "earlier", "never"];

export const DAY_LABEL: Record<Day, string> = {
	today: "Today",
	yesterday: "Yesterday",
	week: "This week",
	earlier: "Earlier",
	never: "Not used yet",
};

/** Compute the boundaries once per list. Local days can be 23 or 25 hours long. */
function daysAt(now: number): (ts: number) => Day {
	const date = new Date(now);
	const start = (daysAgo: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysAgo).getTime();
	const today = start(0), yesterday = start(1), week = start(6);
	return (ts) => ts <= 0 ? "never" : ts >= today ? "today" : ts >= yesterday ? "yesterday" : ts >= week ? "week" : "earlier";
}

export function dayOf(ts: number, now: number): Day {
	return daysAt(now)(ts);
}

/**
 * Whether a conversation passes the filters. Unread and Working widen each other (a conversation that calls for
 * something other than work counts as unread); Pinned narrows. `pinned` is the row's own pin, or its project's.
 */
export function passes(filters: readonly Filter[], pinned: boolean, standing: Standing | undefined): boolean {
	if (filters.includes("pinned") && !pinned) return false;
	const unread = filters.includes("unread");
	const working = filters.includes("working");
	if (!unread && !working) return true;
	return standing === "working" || standing === "queued" ? working : standing !== undefined && unread;
}

/** A section of conversation rows across agents: Pinned, a day by time, or the one list. */
export interface EntrySection {
	key: string;
	label?: string;
	entries: Entry[];
}

/** By time: each day, from today back, in the order given in each (the newest first without one). Empty days are left out. (What is pinned is above every grouping: `Store.pinnedEntries`.) */
export function timeSections(entries: Entry[], now: number, order: EntryOrder = newestFirst): EntrySection[] {
	const dayOfEntry = daysAt(now);
	const buckets: Record<Day, Entry[]> = { today: [], yesterday: [], week: [], earlier: [], never: [] };
	for (const e of entries) buckets[dayOfEntry(e.c.last)].push(e);
	const out: EntrySection[] = [];
	for (const day of DAYS) if (buckets[day].length) out.push({ key: day, label: DAY_LABEL[day], entries: buckets[day].sort(order) });
	return out;
}

/** A conversation in an agent's list, and how many steps it stands under the one it was branched from. */
export interface Threaded {
	c: Conversation;
	depth: number;
}

/** The conversations in their order, with each branch right under the one it was made from, newest first. */
export function threaded(rows: Conversation[]): Threaded[] {
	const names = new Set(rows.map((c) => c.session));
	const kids = new Map<string, Conversation[]>();
	for (const c of rows) {
		if (!c.branch || !names.has(c.branch.from) || c.branch.from === c.session) continue;
		let list = kids.get(c.branch.from);
		if (!list) kids.set(c.branch.from, (list = []));
		list.push(c);
	}
	const out: Threaded[] = [];
	const seen = new Set<string>();
	const put = (c: Conversation, depth: number) => {
		if (seen.has(c.session)) return;
		seen.add(c.session);
		out.push({ c, depth });
		const children = kids.get(c.session);
		if (children) for (const k of [...children].sort((x, y) => y.last - x.last)) put(k, depth + 1);
	};
	for (const c of rows) if (!(c.branch && names.has(c.branch.from))) put(c, 0);
	for (const c of rows) put(c, 0);
	return out;
}

/**
 * One agent's list as its section draws it: its own conversation with that one's branches (`head`), its groups,
 * then the conversations in no group (`rest`). A conversation branched from the main one stays with it, in no group.
 */
export interface AgentBody {
	head: Threaded[];
	groups: Array<{ name: string; rows: Threaded[] }>;
	rest: Threaded[];
	ephemeral: Threaded[];
}

/**
 * An agent's body from all its conversations. Groups are listed even when empty, as they are kept so; with `keep`
 * (filters on) only the conversations it keeps are, and a group left empty is not. `sort` is the side bar's order,
 * for the conversations and for the groups; without it, the order the agent keeps (`grouping.order`).
 * Ephemeral sessions (`_t...`) are always separated into `ephemeral` so they group last underneath all other sessions.
 */
export function agentBody(
	rows: Conversation[],
	grouping: GroupList,
	titleOf: (session: string) => string,
	keep?: (c: Conversation) => boolean,
	sort: Sort = { by: [grouping.order === "name" ? "name" : "last"], up: grouping.order === "name" },
	standing?: (c: Conversation) => Standing | undefined,
): AgentBody {
	const names = grouping.groups.map((g) => g.name);
	const nameSet = new Set(names);
	const byGroup = new Map<string, Conversation[]>();
	const latestByGroup = new Map<string, number>();
	for (const name of names) {
		byGroup.set(name, []);
		latestByGroup.set(name, -1);
	}
	const looseRows: Conversation[] = [];
	const ephemeralRows: Conversation[] = [];
	for (const c of rows) {
		if (keep && !keep(c)) continue;
		if (isEphemeral(c)) {
			ephemeralRows.push(c);
		} else if (c.group && nameSet.has(c.group)) {
			byGroup.get(c.group)!.push(c);
			if (c.last > (latestByGroup.get(c.group) ?? -1)) latestByGroup.set(c.group, c.last);
		} else {
			looseRows.push(c);
		}
	}
	const inOrder = compareBy<Conversation>(sort, (c) => c.last, (c) => titleOf(c.session), standing ? (c) => standingWeight(standing(c)) : undefined);
	// In every list what is pinned first, then the order.
	const ordered = (cs: Conversation[]) => [...cs].sort((x, y) => Number(y.pinned) - Number(x.pinned) || inOrder(x, y));
	const order = [...names].sort(compareBy<string>(sort, (name) => latestByGroup.get(name) ?? -1, (name) => name, standing ? (name) => standingWeight(mostStanding(byGroup.get(name)!.map(standing))) : undefined));
	const groups = order.map((name) => ({ name, rows: threaded(ordered(byGroup.get(name)!)) })).filter((g) => !keep || g.rows.length);
	const loose = threaded(ordered(looseRows));
	const ephemeral = threaded(ordered(ephemeralRows));
	return { head: [], groups, rest: loose, ephemeral };
}

export const isEmptyBody = (body: AgentBody) => !body.head.length && !body.groups.length && !body.rest.length && !body.ephemeral.length;

/** A node in the unified conversation grouping tree (1, 2, or 3 levels, or flat `"none"`). */
export type ConversationNode =
	| { kind: "none"; key: string; entries: Entry[]; children?: ConversationNode[] }
	| { kind: "agent"; key: string; agent: string; entries: Entry[]; children?: ConversationNode[] }
	| { kind: "group"; key: string; agent: string; group?: string; entries: Entry[]; children?: ConversationNode[] }
	| { kind: "folder"; key: string; project?: Project; entries: Entry[]; children?: ConversationNode[] }
	| { kind: "time"; key: string; day: Day; label: string; entries: Entry[]; children?: ConversationNode[] }
	| { kind: "ephemeral"; key: string; agent?: string; entries: Entry[]; children?: ConversationNode[] };

const nestKey = (prefix: string, part: string) => (prefix ? `${prefix}/${part}` : part);

/**
 * Recursively partitions `entries` according to an ordered list of group-by levels (`agent`, `folder`, `time`, `none`).
 * One path for single-level and multi-level groupings alike. When `sole` is set (single-agent scope), `"agent"`
 * partitions by that agent's manual conversation groups (`Groups`). Ephemeral sessions (`_t...`) stay with their
 * agent when multi-agent grouping starts by agent, and otherwise collect into a trailing `"ephemeral"` section.
 */
export function conversationTree(
	levels: readonly GroupBy[],
	entries: Entry[],
	input: {
		now: number;
		order: string[];
		sole?: string;
		filtered?: boolean;
		groupsOf?: (agent: string) => GroupList;
		pins: ReadonlySet<string>;
		sort?: Sort;
		standing?: (e: Entry) => Standing | undefined;
		titleOf?: (e: Entry) => string;
		nameOf?: (folder: string) => string;
		entryOrder?: EntryOrder;
	},
): ConversationNode[] {
	const sort = input.sort ?? DEFAULT_SORT;
	const titleOf = input.titleOf ?? ((e: Entry) => e.c.session);
	const nameOf = input.nameOf ?? ((folder: string) => folder);
	const standing = input.standing;
	const entryOrder = input.entryOrder ?? compareBy<Entry>(sort, (e) => e.c.last, titleOf, standing ? (e) => standingWeight(standing(e)) : undefined);
	const split = (remaining: readonly GroupBy[], items: Entry[], prefix: string): ConversationNode[] => {
		const [head, ...rest] = remaining;
		if (!head) return [];
		if (head === "agent" && !input.sole) {
			const keepEmpty = !input.filtered && !rest.length && !prefix;
			const out: ConversationNode[] = [];
			const byAgent = new Map<string, Entry[]>();
			for (const e of items) {
				let bucket = byAgent.get(e.agent);
				if (!bucket) byAgent.set(e.agent, (bucket = []));
				bucket.push(e);
			}
			for (const agent of input.order) {
				const bucket = (byAgent.get(agent) ?? []).sort(entryOrder);
				if (!bucket.length && !(keepEmpty && (input.groupsOf?.(agent).groups.length ?? 0) > 0)) continue;
				const key = nestKey(prefix, `agent:${agent}`);
				out.push({ kind: "agent", key, agent, entries: bucket, ...(rest.length ? { children: split(rest, bucket, key) } : {}) });
			}
			return out;
		}
		const normal: Entry[] = [];
		const ephemeral: Entry[] = [];
		for (const e of items) (isEphemeral(e.c) ? ephemeral : normal).push(e);
		const appendEphemeral = (out: ConversationNode[]) => {
			if (ephemeral.length) {
				out.push({
					kind: "ephemeral",
					key: nestKey(prefix, "ephemeral"),
					...(input.sole ? { agent: input.sole } : {}),
					entries: [...ephemeral].sort(entryOrder),
				});
			}
			return out;
		};
		if (head === "none") {
			const out: ConversationNode[] = normal.length ? [{ kind: "none", key: prefix || "all", entries: [...normal].sort(entryOrder) }] : [];
			return appendEphemeral(out);
		}
		if (head === "agent") {
			const sole = input.sole!;
			const grouping = input.groupsOf?.(sole) ?? { order: "recent", groups: [] };
			const names = grouping.groups.map((g) => g.name);
			const nameSet = new Set(names);
			const byGroup = new Map<string, Entry[]>(names.map((n) => [n, []]));
			const latestByGroup = new Map<string, number>(names.map((n) => [n, -1]));
			const loose: Entry[] = [];
			for (const e of normal) {
				if (e.c.group && nameSet.has(e.c.group)) {
					byGroup.get(e.c.group)!.push(e);
					if (e.c.last > (latestByGroup.get(e.c.group) ?? -1)) latestByGroup.set(e.c.group, e.c.last);
				} else {
					loose.push(e);
				}
			}
			const orderedNames = [...names].sort(compareBy<string>(sort, (n) => latestByGroup.get(n) ?? -1, (n) => n, standing ? (n) => standingWeight(mostStanding(byGroup.get(n)!.map(standing))) : undefined));
			const keepEmpty = !input.filtered && !rest.length && !prefix;
			const out: ConversationNode[] = [];
			for (const name of orderedNames) {
				const bucket = [...byGroup.get(name)!].sort(entryOrder);
				if (!bucket.length && !keepEmpty) continue;
				const key = nestKey(prefix, `group:${name}`);
				out.push({ kind: "group", key, agent: sole, group: name, entries: bucket, ...(rest.length ? { children: split(rest, bucket, key) } : {}) });
			}
			if (loose.length) {
				const bucket = [...loose].sort(entryOrder);
				const key = nestKey(prefix, "ungrouped");
				out.push({ kind: "group", key, agent: sole, group: undefined, entries: bucket, ...(rest.length ? { children: split(rest, bucket, key) } : {}) });
			}
			return appendEphemeral(out);
		}
		if (!items.length) return [];
		if (head === "folder") {
			const fv = folderView(normal, { filters: [], standing: standing ?? (() => undefined), pins: input.pins, sort, titleOf, nameOf });
			const out: ConversationNode[] = [];
			for (const project of fv.projects) {
				const key = nestKey(prefix, projectKey(project.folder));
				out.push({ kind: "folder", key, project, entries: project.entries, ...(rest.length ? { children: split(rest, project.entries, key) } : {}) });
			}
			if (fv.loose.length) {
				const key = nestKey(prefix, "no-folder");
				out.push({ kind: "folder", key, project: undefined, entries: fv.loose, ...(rest.length ? { children: split(rest, fv.loose, key) } : {}) });
			}
			return appendEphemeral(out);
		}
		if (head === "time") {
			const out: ConversationNode[] = timeSections(normal, input.now, entryOrder).map((sec) => {
				const key = nestKey(prefix, sec.key);
				return { kind: "time" as const, key, day: sec.key as Day, label: sec.label ?? sec.key, entries: sec.entries, ...(rest.length ? { children: split(rest, sec.entries, key) } : {}) };
			});
			return appendEphemeral(out);
		}
		return [];
	};
	return split(levels, entries, "");
}

/** Section keys along a conversation's path in `conversationTree`, from outermost to innermost. */
export function revealSectionKeys(groups: readonly GroupBy[], agent: string, c: Conversation | undefined, sole: boolean, now: number): string[] {
	if (c && isEphemeral(c)) {
		if (!sole && groups[0] === "agent") {
			const agentKey = `agent:${agent}`;
			return [agentKey, nestKey(agentKey, "ephemeral")];
		}
		return ["ephemeral"];
	}
	const folder = c?.worktree?.repo ?? c?.folder;
	const keys: string[] = [];
	let prefix = "";
	for (const g of groups) {
		const part =
			g === "agent"
				? sole
					? c?.group
						? `group:${c.group}`
						: "ungrouped"
					: `agent:${agent}`
				: g === "folder"
					? folder
						? projectKey(folder)
						: "no-folder"
					: g === "time"
						? dayOf(c?.last ?? 0, now)
						: "";
		if (!part) continue;
		prefix = nestKey(prefix, part);
		keys.push(prefix);
	}
	return keys;
}

// ---- projects -------------------------------------------------------------------------------------------

export interface WorktreeGroup {
	path: string;
	branch: string;
	base: string;
	repo: string;
	entries: Entry[];
	last: number;
}

export function worktreeGroups(entries: Entry[]): WorktreeGroup[] {
	const byPath = new Map<string, WorktreeGroup>();
	for (const e of entries) {
		const w = e.c.worktree;
		if (!w) continue;
		const group = byPath.get(w.path) ?? { path: w.path, branch: w.branch, base: w.base, repo: w.repo, entries: [], last: 0 };
		group.entries.push(e);
		byPath.set(w.path, group);
	}
	return [...byPath.values()]
		.map((g) => ({ ...g, entries: [...g.entries].sort(newestFirst), last: newest(g.entries) }))
		.sort((x, y) => y.last - x.last);
}

export interface Project {
	folder: string;
	entries: Entry[];
	worktrees: WorktreeGroup[];
	count: number;
	last: number;
}

/** Every conversation in a project: those in the repository itself and those in its worktrees. */
export function projectEntries(project: Project): Entry[] {
	return project.entries;
}

export function projects(entries: Entry[]): Project[] {
	const byFolder = new Map<string, Entry[]>();
	for (const e of entries) {
		const folder = e.c.worktree?.repo ?? e.c.folder;
		if (!folder) continue;
		let list = byFolder.get(folder);
		if (!list) byFolder.set(folder, (list = []));
		list.push(e);
	}
	const out: Project[] = [];
	for (const [folder, members] of byFolder) {
		out.push({
			folder,
			entries: [...members].sort(newestFirst),
			worktrees: worktreeGroups(members),
			count: members.length,
			last: newest(members),
		});
	}
	return out.sort((x, y) => y.last - x.last);
}

/** Pinned first, the order kept otherwise. */
function pinnedFirst<T>(rows: T[], key: (row: T) => string, pins: ReadonlySet<string>): T[] {
	return [...rows].sort((x, y) => Number(pins.has(key(y))) - Number(pins.has(key(x))));
}

/**
 * The filters applied to a project's rows: a project stays while one of its rows passes.
 * Pinned keeps every row of a pinned project.
 */
export function filterProjects(list: Project[], filters: readonly Filter[], standing: (e: Entry) => Standing | undefined, pins: ReadonlySet<string>): Project[] {
	if (!filters.length) return list;
	const keep = (e: Entry, held: boolean) => passes(filters, e.c.pinned || held, standing(e));
	return list.flatMap((p) => {
		const held = pins.has(projectKey(p.folder));
		const entries = p.entries.filter((e) => keep(e, held));
		return entries.length ? [{ ...p, entries, worktrees: worktreeGroups(entries) }] : [];
	});
}

/** The Agents lens by folder: each project with its conversations (including worktrees), then those that work in no folder. */
export interface FolderView {
	projects: Project[];
	loose: Entry[];
}

/**
 * The entries in scope by folder: projects with their conversations (including worktree conversations directly under
 * their parent repository), pinned ones first, with the filters applied (`filterProjects`); then what works in no
 * folder and passes the filters, the newest first.
 */
export function folderView(entries: Entry[], input: { filters: readonly Filter[]; standing: (e: Entry) => Standing | undefined; pins: ReadonlySet<string>; sort?: Sort; titleOf?: (e: Entry) => string; nameOf?: (folder: string) => string }): FolderView {
	const { filters, standing, pins, sort = DEFAULT_SORT, titleOf = (e) => e.c.session, nameOf = (folder) => folder } = input;
	// The side bar's order, for the folders and the conversations in each; what is pinned still comes first.
	const rows = compareBy<Entry>(sort, (e) => e.c.last, titleOf, (e) => standingWeight(standing(e)));
	const folders = compareBy<Project>(sort, (p) => p.last, (p) => nameOf(p.folder), (p) => standingWeight(mostStanding(p.entries.map(standing))));
	const trees = compareBy<WorktreeGroup>(sort, (w) => w.last, (w) => w.branch, (w) => standingWeight(mostStanding(w.entries.map(standing))));
	const inOrder = filterProjects(projects(entries), filters, standing, pins)
		.map((p) => ({ ...p, entries: [...p.entries].sort(rows), worktrees: [...p.worktrees].sort(trees).map((w) => ({ ...w, entries: [...w.entries].sort(rows) })) }))
		.sort(folders);
	const loose = entries.filter((e) => !e.c.folder && !e.c.worktree && passes(filters, e.c.pinned, standing(e))).sort(rows);
	return { projects: pinnedFirst(inOrder, (p) => projectKey(p.folder), pins), loose };
}

// ---- automations ----------------------------------------------------------------------------------------

/** What stands for every agent: a source's subscriber, a schedule's or a source's scope "global". */
export const EVERY = "all agents";

/** A line of a source's subscribers ("books", "books/side", "books (a fresh conversation …)") as the agent and conversation it is. */
export const subscriber = (who: string) => {
	const agent = who.split(/[/ ]/)[0];
	return { agent, session: who.includes("/") ? who.slice(agent.length + 1) : who.includes("(") ? "new" : "main" };
};

export type Automation = { kind: "source"; source: SourceInfo } | { kind: "schedule"; schedule: Schedule } | { kind: "route"; route: Route };

type AutomationKind = Automation["kind"];

const AUTOMATION_KINDS: readonly AutomationKind[] = ["source", "schedule", "route"];

export const KIND_LABEL: Record<AutomationKind, string> = { source: "Sources", schedule: "Schedules", route: "Routes" };

export interface AutomationLists {
	sources: SourceInfo[];
	schedules: Schedule[];
	routes: Route[];
}

/** Whether a source is actually failing (start error or repeated poll failure), not merely disabled. */
export const sourceFailing = (x: SourceInfo): boolean => Boolean((x.error && x.error !== "disabled") || (x.running && x.status?.startsWith("failing since ")));

/**
 * Whom an automation is for: agent ids, or `EVERY`. A source is each of its subscribers' (else its scope's), a
 * schedule its scope's, a route its `of`, wake target, or run sandbox agent(s), or else the main agent's.
 */
export function ownersOf(a: Automation, main: string): string[] {
	if (a.kind === "schedule") return [a.schedule.scope === "global" ? EVERY : a.schedule.scope];
	if (a.kind === "route") {
		const who = [...new Set([a.route.of, a.route.agent, a.route.run?.agent].filter((x): x is string => Boolean(x)))];
		return who.length ? who : [main];
	}
	const subscribed = a.source.subscribers.map((who) => (who === EVERY ? EVERY : subscriber(who).agent));
	return subscribed.length ? [...new Set(subscribed)] : [a.source.scope === "global" ? EVERY : a.source.scope];
}

export const automationKey = (a: Automation) => (a.kind === "source" ? `source:${a.source.scope}:${a.source.name}` : a.kind === "schedule" ? `schedule:${a.schedule.scope}:${a.schedule.name}` : `route:${a.route.name}`);

/** A section of the Automations lens: a kind's, an agent's (`EVERY` for what is for all of them), or the one list (optionally nested via `children`). */
export interface AutomationSection {
	key: string;
	kind?: AutomationKind;
	agent?: string;
	items: Automation[];
	children?: AutomationSection[];
}

/** Whether an automation's title or contents match a lower-case sidebar search query. */
export function matchesAutomation(a: Automation, q: string): boolean {
	if (!q) return true;
	const has = (text?: string) => Boolean(text && text.toLowerCase().includes(q));
	if (a.kind === "source") {
		const s = a.source;
		return has(s.name) || has(s.description) || has(s.type) || has(s.topic) || has(s.error) || has(s.status);
	}
	if (a.kind === "schedule") {
		const s = a.schedule;
		return has(s.name) || has(s.task) || has(s.when);
	}
	const r = a.route;
	return (
		has(r.name) ||
		r.on.some((t) => has(t)) ||
		has(r.prompt) ||
		has(r.call?.prompt) ||
		has(r.call?.system) ||
		has(r.run?.command) ||
		has(r.publish?.topic) ||
		(r.ask ? Object.values(r.ask.questions).some((ask) => has(ask.question)) : false)
	);
}

/**
 * The Automations lens's sections for its group-by (single or nested). What is for every agent is in every scope; With errors keeps the
 * sources that fail. By agent, what is for all agents comes first, and a source subscribed by several agents is under
 * each. Empty sections are left out.
 */
export function automationSections(group: GroupBy | readonly GroupBy[], lists: AutomationLists, input: { scope: string[]; order: string[]; filters: readonly Filter[]; main: string; match?: (a: Automation) => boolean }): AutomationSection[] {
	const all: Automation[] = [...lists.sources.map((source) => ({ kind: "source" as const, source })), ...lists.schedules.map((schedule) => ({ kind: "schedule" as const, schedule })), ...lists.routes.map((route) => ({ kind: "route" as const, route }))];
	const errors = input.filters.includes("errors");
	const items = all.filter((a) => (!errors || (a.kind === "source" && sourceFailing(a.source))) && ownersOf(a, input.main).some((who) => who === EVERY || inScope(input.scope, who)) && (!input.match || input.match(a)));
	const levels = Array.isArray(group) ? group : [group];
	const split = (remaining: readonly GroupBy[], list: Automation[], prefix: string): AutomationSection[] => {
		const [head, ...rest] = remaining;
		if (!head || head === "none") return list.length ? [{ key: prefix || "all", items: list }] : [];
		const buckets: AutomationSection[] =
			head === "agent"
				? [EVERY, ...input.order].map((agent) => ({ key: nestKey(prefix, `agent:${agent}`), agent, items: list.filter((a) => ownersOf(a, input.main).includes(agent)) }))
				: AUTOMATION_KINDS.map((kind) => ({ key: nestKey(prefix, kind), kind, items: list.filter((a) => a.kind === kind) }));
		return buckets
			.filter((s) => s.items.length > 0)
			.map((s) => (rest.length ? { ...s, children: split(rest, s.items, s.key) } : s));
	};
	return split(levels, items, "");
}

export interface Target {
	agent: string;
	session: string;
}

/** The conversations the automations wake: a source's subscribers (expanding "all agents" to every agent's main conversation), every agent's main one for a global schedule, a route's agent. Synthetic "new" conversation targets are skipped. */
export function wokeTargets(lists: AutomationLists, agents: string[]): Target[] {
	return [
		...lists.sources.flatMap((x) =>
			x.subscribers.flatMap((who) => {
				if (who === EVERY) return agents.map((agent) => ({ agent, session: "main" }));
				const t = subscriber(who);
				return t.session === "new" ? [] : [t];
			}),
		),
		...lists.schedules.flatMap((x) => (x.scope === "global" ? agents.map((agent) => ({ agent, session: "main" })) : x.session === "new" ? [] : [{ agent: x.scope, session: x.session ?? "main" }])),
		...lists.routes.flatMap((r) => (r.agent && r.session !== "new" ? [{ agent: r.agent, session: r.session ?? "main" }] : [])),
	];
}

/** How many conversations "Recently woke" lists. */
export const WOKE_SHOWN = 5;

export function woken(targets: Target[], entries: Entry[]): Entry[] {
	const keys = new Set(targets.map((t) => conversationKey(t.agent, t.session)));
	return entries.filter((e) => keys.has(conversationKey(e.agent, e.c.session)) && e.c.tasks > 0).sort(newestFirst);
}

// ---- work -----------------------------------------------------------------------------------------------

export type { WorkLists };

export type WorkItem =
	| { kind: "board"; board: BoardBrief & { runs?: number[] } }
	| { kind: "todos"; todos: TodoEntry }
	| { kind: "goal"; goal: GoalInfo }
	| { kind: "swarm"; swarm: SwarmInfo };

export type WorkKind = WorkItem["kind"];

const WORK_KINDS: readonly WorkKind[] = ["board", "todos", "goal", "swarm"];

export const WORK_KIND_LABEL: Record<WorkKind, string> = {
	board: "Boards",
	todos: "Step lists",
	goal: "Goals",
	swarm: "Swarms",
};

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

/** Whether a work item is unfinished / unresolved. */
export function workActive(w: WorkItem): boolean {
	if (w.kind === "board") {
		const c = w.board.counts;
		return c.open > 0 || c.taken > 0 || c.blocked > 0 || c.failed > 0;
	}
	if (w.kind === "todos") return w.todos.items.some((i) => i.status !== "done");
	if (w.kind === "goal") return w.goal.status !== "met";
	return w.swarm.status !== "done";
}

/** Whether a work item needs the owner's input or hit a failure/limit. */
export function workNeeds(w: WorkItem): boolean {
	const s = workStanding(w);
	return s === "waits" || s === "failed";
}

/** Whom a work item belongs to: an agent id, or `EVERY` for a global board. */
export function workOwners(w: WorkItem): string[] {
	if (w.kind === "board") return [w.board.scope === "global" ? EVERY : w.board.agent];
	if (w.kind === "todos") return [w.todos.agent];
	if (w.kind === "goal") return [w.goal.agent];
	return [w.swarm.agent];
}

export interface WorkSection {
	key: string;
	kind?: WorkKind;
	agent?: string;
	items: WorkItem[];
	children?: WorkSection[];
}

/** Whether a work item's title or contents match a lower-case sidebar search query. */
export function matchesWorkItem(w: WorkItem, q: string, titleOf: (agent: string, session: string) => string): boolean {
	if (!q) return true;
	const has = (text?: string) => Boolean(text && text.toLowerCase().includes(q));
	if (w.kind === "board") {
		const b = w.board;
		const title = b.name || (b.scope === "local" ? titleOf(b.agent, b.session) : b.scope === "global" ? EVERY : b.agent);
		return has(b.name) || has(title) || (b.scope === "local" && has(titleOf(b.agent, b.session)));
	}
	if (w.kind === "todos") {
		return has(titleOf(w.todos.agent, w.todos.session)) || w.todos.items.some((i) => has(i.text));
	}
	if (w.kind === "goal") {
		return has(w.goal.objective) || has(w.goal.reason) || has(w.goal.note) || has(titleOf(w.goal.agent, w.goal.session));
	}
	return has(w.swarm.objective) || has(w.swarm.note) || has(titleOf(w.swarm.agent, w.swarm.session));
}

/**
 * The Work lens's sections for its group-by (single or nested): boards, step lists, goals and swarms.
 * Global boards appear in every scope. `active` and `needs` narrow the list when enabled.
 */
export function workSections(group: GroupBy | readonly GroupBy[], lists: WorkLists, input: { scope: string[]; order: string[]; filters: readonly Filter[]; match?: (w: WorkItem) => boolean }): WorkSection[] {
	const all: WorkItem[] = [
		...lists.boards.map((board) => ({ kind: "board" as const, board })),
		...lists.todos.filter((t) => t.items.length > 0).map((todos) => ({ kind: "todos" as const, todos })),
		...lists.goals.map((goal) => ({ kind: "goal" as const, goal })),
		...lists.swarms.map((swarm) => ({ kind: "swarm" as const, swarm })),
	];
	const active = input.filters.includes("active");
	const needs = input.filters.includes("needs");
	const items = all.filter((w) => {
		if (!workOwners(w).some((who) => who === EVERY || inScope(input.scope, who))) return false;
		if (active && !workActive(w)) return false;
		if (needs && !workNeeds(w)) return false;
		if (input.match && !input.match(w)) return false;
		return true;
	});
	const levels = Array.isArray(group) ? group : [group];
	const split = (remaining: readonly GroupBy[], list: WorkItem[], prefix: string): WorkSection[] => {
		const [head, ...rest] = remaining;
		if (!head || head === "none") return list.length ? [{ key: prefix || "all", items: list }] : [];
		const buckets: WorkSection[] =
			head === "agent"
				? [EVERY, ...input.order].map((agent) => ({ key: nestKey(prefix, `agent:${agent}`), agent, items: list.filter((w) => workOwners(w).includes(agent)) }))
				: WORK_KINDS.map((kind) => ({ key: nestKey(prefix, kind), kind, items: list.filter((w) => w.kind === kind) }));
		return buckets
			.filter((s) => s.items.length > 0)
			.map((s) => (rest.length ? { ...s, children: split(rest, s.items, s.key) } : s));
	};
	return split(levels, items, "");
}
