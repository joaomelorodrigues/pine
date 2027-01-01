import type { TranscriptEntry } from "./api.ts";
import type { Part } from "./model.ts";
import { oneLine, short } from "./text.ts";

/** A run of a turn's work: one thing said, or the steps taken between two things said. `at` is a part's place in the whole turn. */
export type Run = { key: string; words: Part; at: number; steps?: undefined } | { key: string; words?: undefined; steps: Array<{ part: Part; at: number }> };

/**
 * The turn's `parts` from `from` on, cut into runs of steps at what was said between them.
 * A run of words is keyed by its place in the turn (`w<at>`); a run of steps by the place of the
 * words before it, searched in the whole turn (`s<said>`, -1 when nothing was said before it).
 * Only words end a run of steps, so two runs never share that place, and a run keeps its key while
 * the window of a folded turn slides over its first steps: what it holds (an open thought, a
 * thought's scroll) is not drawn anew.
 */
export function runs(parts: Part[], from: number): Run[] {
	const out: Run[] = [];
	for (let at = from; at < parts.length; at++) {
		const part = parts[at];
		const last = out.at(-1);
		if (part.p === "words") {
			if (part.text.trim()) out.push({ key: `w${at}`, at, words: part });
		} else if (last?.steps) last.steps.push({ part, at });
		else out.push({ key: `s${saidBefore(parts, at)}`, steps: [{ part, at }] });
	}
	return out;
}

/** How a conversation shows a running turn's tool calls (`ui.toolCalls`). */
export type ToolCallsMode = "compact" | "standard" | "extended";

/**
 * What a turn's work shows under its line. Opened or folded by hand, that holds whatever the mode
 * (`open` is the turn's own, kept on its item). Otherwise, while the turn runs, `extended` shows all
 * of it, `standard` the last six steps and `compact` none; once it is over, none.
 */
export function workShown(work: { parts: Part[]; done: boolean; open?: boolean }, mode: ToolCallsMode): { open: boolean; shown: Part[] } {
	const open = work.open ?? (!work.done && mode === "extended");
	const shown = open ? work.parts : work.done || mode !== "standard" ? [] : work.parts.slice(-6);
	return { open, shown };
}

/** Where the last words before `at` stand in the turn, -1 when there are none. */
function saidBefore(parts: Part[], at: number): number {
	for (let i = at - 1; i >= 0; i--) {
		const part = parts[i];
		if (part.p === "words" && part.text.trim()) return i;
	}
	return -1;
}

export type TranscriptItem =
	| { t: "user"; text: string; from: "task" }
	| { t: "work"; parts: Part[]; done: boolean; startedAt: number; ms?: number }
	| { t: "answer"; task: number; agent: string; text: string; live: false; at?: number };

/**
 * Group a task's raw `TranscriptEntry` list into the same `user` / `work` / `answer` items a normal
 * conversation uses, so sub-agent, ephemeral, and task transcripts share the same compact `Work` rail
 * and collapse rules while preserving per-call tool outputs and images.
 */
export function transcriptItems(
	entries: readonly TranscriptEntry[],
	opts: { taskId: number; agent: string; live: boolean; startedAt: number; finishedAt?: number; ms?: number },
): TranscriptItem[] {
	const out: TranscriptItem[] = [];
	const segments: Array<{ user?: TranscriptEntry; steps: Array<{ entry: TranscriptEntry; at: number }> }> = [];
	for (let at = 0; at < entries.length; at++) {
		const entry = entries[at];
		if (entry.kind === "user") {
			segments.push({ user: entry, steps: [] });
		} else {
			if (!segments.length) segments.push({ steps: [] });
			segments.at(-1)!.steps.push({ entry, at });
		}
	}
	let workCount = 0;
	let onlyWork: Extract<TranscriptItem, { t: "work" }> | undefined;
	for (let s = 0; s < segments.length; s++) {
		const seg = segments[s];
		const isLast = s === segments.length - 1;
		if (seg.user) out.push({ t: "user", text: seg.user.text ?? "", from: "task" });
		let lastWork = -1;
		for (let i = seg.steps.length - 1; i >= 0; i--) {
			const kind = seg.steps[i].entry.kind;
			if (kind === "thinking" || kind === "tool") {
				lastWork = i;
				break;
			}
		}
		if (lastWork >= 0) {
			const parts: Part[] = [];
			for (let i = 0; i <= lastWork; i++) {
				const { entry, at } = seg.steps[i];
				if (entry.kind === "thinking") {
					parts.push({ p: "thought", text: entry.text ?? "", done: true, startedAt: opts.startedAt });
				} else if (entry.kind === "tool") {
					const status = entry.ok === undefined ? (isLast && opts.live ? "run" : "fail") : entry.ok ? "ok" : "fail";
					const result = entry.result ? short(entry.result, 4000) : undefined;
					parts.push({
						p: "tool",
						key: `entry:${at}`,
						tool: entry.tool ?? "",
						subject: entry.subject ? oneLine(entry.subject) : undefined,
						status,
						ms: entry.ms,
						...(result ? { output: result } : {}),
						...(entry.images?.length ? { images: entry.images } : {}),
						...(entry.diff ? { diff: entry.diff } : {}),
						depth: 0,
					});
				} else if (entry.kind === "text" && entry.text?.trim()) {
					parts.push({ p: "words", text: entry.text });
				}
			}
			if (parts.length) {
				const work: Extract<TranscriptItem, { t: "work" }> = {
					t: "work",
					parts,
					done: !(isLast && opts.live),
					startedAt: opts.startedAt,
				};
				out.push(work);
				workCount++;
				onlyWork = work;
			}
		}
		for (let i = lastWork + 1; i < seg.steps.length; i++) {
			const { entry } = seg.steps[i];
			if (entry.kind === "text" && entry.text?.trim()) {
				out.push({
					t: "answer",
					task: opts.taskId,
					agent: opts.agent,
					text: entry.text,
					live: false,
					at: isLast ? (opts.finishedAt ?? opts.startedAt) : undefined,
				});
			}
		}
	}
	if (!opts.live && workCount === 1 && onlyWork && opts.ms !== undefined) onlyWork.ms = opts.ms;
	return out;
}
