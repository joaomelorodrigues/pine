import type { Task } from "./types.ts";

/**
 * The owner's reactions to messages of a conversation, one emoji a message. The UI shows them on the
 * message; the agent is told of new ones in the note of its next turn, never by a turn of their own.
 */
export interface Reaction {
	/** The message: the owner's own (`prompt`) or the answer (`answer`) of this task. */
	task: number;
	part: "prompt" | "answer";
	emoji: string;
	/** Whether the agent was told. */
	told?: boolean;
}

export const MAX_REACTIONS = 500;

// One emoji and nothing else: it goes into the note, which the agent takes as pine's own words.
const EMOJI = /^\p{RGI_Emoji}$/v;
export const isEmoji = (value: unknown): value is string => typeof value === "string" && value.length <= 32 && EMOJI.test(value);

const whole = (r: any): r is Reaction => Number.isSafeInteger(r?.task) && r.task > 0 && (r.part === "prompt" || r.part === "answer") && isEmoji(r.emoji);

/** A stored list, taken for nothing but what it has to be. */
export function reactionList(value: unknown): Reaction[] {
	return Array.isArray(value) ? value.filter(whole).slice(-MAX_REACTIONS).map((r) => ({ task: r.task, part: r.part, emoji: r.emoji, ...(r.told === true ? { told: true } : {}) })) : [];
}

/** The list with a message's reaction set, or taken off (`emoji` null). A changed one is told anew. */
export function withReaction(list: Reaction[], task: number, part: Reaction["part"], emoji: string | null): Reaction[] {
	const rest = list.filter((r) => r.task !== task || r.part !== part);
	return emoji === null ? rest : [...rest, { task, part, emoji }].slice(-MAX_REACTIONS);
}

/** Carries the reactions over to a copy of the conversation, whose tasks have other numbers. */
export function remapReactions(list: Reaction[], ids: Map<number, number>): Reaction[] {
	return list.flatMap((r) => {
		const task = ids.get(r.task);
		return task === undefined ? [] : [{ ...r, task }];
	});
}

/**
 * What the agent is told of the new ones, in words of pine's own: which message is said by its place
 * and time, never by its text, which may hold what an outsider wrote. `tasks`: the conversation's.
 */
export function reactionLines(list: Reaction[], tasks: Array<Pick<Task, "id" | "created" | "finished" | "result">>): string[] {
	const by = new Map(tasks.map((t) => [t.id, t]));
	return list.flatMap((r) => {
		const t = by.get(r.task);
		if (r.told || !t) return [];
		const time = new Date(r.part === "answer" ? (t.finished ?? t.created) : t.created).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
		if (r.part === "prompt") return [`Your owner put ${r.emoji} on their own message from ${time}.`];
		const since = tasks.filter((x) => x.id > r.task && x.result).length;
		return [`Your owner reacted with ${r.emoji} to your ${since ? `answer from ${time} (${since} ${since === 1 ? "answer" : "answers"} before your last one)` : "last answer"}.`];
	});
}
