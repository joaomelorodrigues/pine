import type { Item, Part } from "./model.ts";

type EventItem = Extract<Item, { t: "event" }>;
type WorkItem = Extract<Item, { t: "work" }>;

/** One silent (NO_REPLY) or currently-running quiet execution of a recurring event. */
export interface SilentEventRun {
	event: EventItem;
	work?: WorkItem;
	running: boolean;
}

/** Two or more consecutive identical silent runs folded into a single collapsible Trace row. */
export interface SilentEventGroup {
	/** First event item's id: anchors the row in the transcript. */
	anchorId: number;
	/** Exact grouping key (`label\0body`). */
	key: string;
	/** Event label shared by every run in the group. */
	label: string;
	/** Event body shared by every run in the group. */
	body: string;
	runs: SilentEventRun[];
	/** True while the trailing run is still executing (no visible output yet). */
	running: boolean;
	/** Monotonic render signature covering run count, running state, and nested item versions. */
	sig: string;
}

/** Item kinds that start a new conversation turn rather than belonging to the preceding event's outcome. */
const TURN_BOUNDARY = new Set<Item["t"]>(["user", "guest", "join", "event"]);

const isDisqualifyingPart = (part: Part): boolean =>
	part.p === "words" ||
	(part.p === "tool" && part.status === "fail") ||
	(part.p === "child" && (part.status === "failed" || part.status === "cancelled"));

function groupableKey(item: Item): string | undefined {
	if (item.t !== "event") return undefined;
	if (item.pine || item.steered || item.waits) return undefined;
	const label = item.label.trim();
	if (!label || label.toLowerCase() === "event") return undefined;
	return `${label}\0${item.body.trim()}`;
}

interface ParsedRun {
	key: string;
	event: EventItem;
	work?: WorkItem;
	startIdx: number;
	endIdx: number;
	running: boolean;
}

function parseCandidateRun(
	items: readonly Item[],
	i: number,
	runningTasks?: ReadonlySet<number>,
): ParsedRun | undefined {
	const event = items[i];
	const key = groupableKey(event);
	if (!key || event.t !== "event") return undefined;

	let work: WorkItem | undefined;
	let nextIdx = i + 1;
	const after = items[nextIdx];
	if (after?.t === "work") {
		if (after.parts.some(isDisqualifyingPart)) return undefined;
		work = after;
		nextIdx = i + 2;
	}

	const running =
		(work !== undefined && !work.done) ||
		(event.task !== undefined && runningTasks?.has(event.task) === true);

	// Anything after `[event, work?]` that is not a new turn boundary (e.g. answer, note/error,
	// approval, questions, media, steps, model, compact, btw, divider) belongs to this turn's
	// visible outcome, so this run was NOT silent.
	if (nextIdx < items.length) {
		const follower = items[nextIdx];
		if (!TURN_BOUNDARY.has(follower.t)) return undefined;
		// A running turn cannot sit before a subsequent turn boundary in a silent group.
		if (running) return undefined;
	}

	return { key, event, work, startIdx: i, endIdx: nextIdx, running };
}

/**
 * Finds consecutive runs of identical silent (`NO_REPLY`) events so the conversation can fold them
 * into one collapsible `Trace` row without mutating `tab.items`.
 *
 * Strict rules:
 * - Only `event` items (`!pine`, `!steered`, `!waits`) with a non-empty, non-generic `label`.
 * - Runs merge only when both `label` and `body` match identically.
 * - Any answer, failure, tool error, spoken intermediate text, approval, question, or other turn
 *   breaks the streak.
 * - A currently running tick with the same key may trail a completed silent streak (shown live
 *   under the group header); if it later produces output or fails, it naturally breaks out.
 */
export function resolveSilentEventGroups(
	items: readonly Item[],
	runningTasks?: ReadonlySet<number>,
): {
	/** Map from anchor event `item.id` to its folded group. */
	groups: Map<number, SilentEventGroup>;
	/** Map from absorbed item index to the anchor event's index (mirrors `resolveQuestionAnswers`). */
	absorbedInto: Map<number, number>;
} {
	const groups = new Map<number, SilentEventGroup>();
	const absorbedInto = new Map<number, number>();

	let i = 0;
	while (i < items.length) {
		const first = parseCandidateRun(items, i, runningTasks);
		if (!first || first.running) {
			i++;
			continue;
		}

		const streak: ParsedRun[] = [first];
		let cursor = first.endIdx;
		while (cursor < items.length) {
			const next = parseCandidateRun(items, cursor, runningTasks);
			if (!next || next.key !== first.key) break;
			streak.push(next);
			cursor = next.endIdx;
			if (next.running) break;
		}

		if (streak.length >= 2) {
			const runs: SilentEventRun[] = streak.map((r) => ({
				event: r.event,
				work: r.work,
				running: r.running,
			}));
			const running = streak.at(-1)!.running;
			const sig = streak
				.map((r) => `${r.event.id}:${r.event.v}:${r.work ? `${r.work.id}:${r.work.v}` : ""}:${r.running ? 1 : 0}`)
				.join("|");
			groups.set(first.event.id, {
				anchorId: first.event.id,
				key: first.key,
				label: first.event.label,
				body: first.event.body,
				runs,
				running,
				sig,
			});
			for (let idx = first.startIdx + 1; idx < cursor; idx++) {
				absorbedInto.set(idx, first.startIdx);
			}
			i = cursor;
		} else {
			i = first.endIdx;
		}
	}

	return { groups, absorbedInto };
}

/**
 * Summarizes tools/thoughts/sub-tasks across every run in a silent group using the same grammar as
 * `workHead` ("read_conversation ×6" or "bash ×4 · read ×2 · +1 more"). Empty when no tools ran.
 */
export function silentGroupToolSummary(runs: readonly SilentEventRun[]): string {
	const byTool = new Map<string, number>();
	let thoughts = 0;
	let subs = 0;
	for (const run of runs) {
		for (const part of run.work?.parts ?? []) {
			if (part.p === "tool") byTool.set(part.tool, (byTool.get(part.tool) ?? 0) + 1);
			else if (part.p === "thought") thoughts++;
			else if (part.p === "child") subs++;
		}
	}
	const top = [...byTool].sort((a, b) => b[1] - a[1]);
	return [
		...top.slice(0, 3).map(([name, n]) => (n > 1 ? `${name} ×${n}` : name)),
		top.length > 3 ? `+${top.length - 3} more` : "",
		subs ? `${subs} ${subs === 1 ? "sub-task" : "sub-tasks"}` : "",
		thoughts ? `${thoughts} ${thoughts === 1 ? "thought" : "thoughts"}` : "",
	]
		.filter(Boolean)
		.join(" · ");
}

const hhmm = (ms: number): string => {
	const d = new Date(ms);
	if (Number.isNaN(d.getTime())) return "";
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** Compact time span for a completed group: "15:45–16:10", or "15:45" when all runs share a minute. */
export function silentGroupTimeSpan(runs: readonly SilentEventRun[]): string {
	let min = Infinity;
	let max = -Infinity;
	for (const run of runs) {
		const at = run.event.at;
		if (typeof at === "number" && Number.isFinite(at)) {
			if (at < min) min = at;
			if (at > max) max = at;
		}
	}
	if (!Number.isFinite(min) || !Number.isFinite(max)) return "";
	const a = hhmm(min);
	const b = hhmm(max);
	if (!a) return "";
	return b && b !== a ? `${a}–${b}` : a;
}
