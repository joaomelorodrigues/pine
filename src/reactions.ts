import type { Task } from "./types.ts";

export type ReactionPart = "prompt" | "answer";

/**
 * A reaction on a message in a conversation or shared room, one emoji per participant per message.
 * - Host/owner reactions omit `by`; `"chat"` room guest reactions carry `by: grantId` and `name`.
 * - Only the owner's reactions ever enter the agent's `<pine-note>` (never guest reactions or text).
 */
export interface Reaction {
	/** The task holding the message (`prompt` for the human/prompt side, `answer` for the agent reply). */
	task: number;
	part: ReactionPart;
	emoji: string;
	/** Omitted for the owner/host; `grantId` for a `"chat"` room guest. */
	by?: string;
	/** Display name for a guest reaction (sanitized, never enters `<pine-note>`). */
	name?: string;
	/** Whether this conversation's agent was told (owner reactions only). */
	told?: boolean;
}

export interface ReactionActor {
	by: string;
	name?: string;
}

export interface GroupedReaction {
	emoji: string;
	count: number;
	mine: boolean;
	/** Display names of everyone who reacted with this emoji ("You" for `selfBy`). */
	who: string[];
}

export const MAX_REACTIONS = 500;

// One emoji and nothing else: it goes into the note, which the agent takes as pine's own words.
const EMOJI = /^\p{RGI_Emoji}$/v;
const ACTOR_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const isEmoji = (value: unknown): value is string => typeof value === "string" && value.length <= 32 && EMOJI.test(value);

const cleanActorId = (value: unknown): string | undefined => (typeof value === "string" && ACTOR_ID.test(value) ? value : undefined);

const cleanActorName = (value: unknown): string | undefined => {
	if (typeof value !== "string") return undefined;
	const clean = value.replace(/[\r\n\t]+/g, " ").trim().slice(0, 60);
	return clean || undefined;
};

const whole = (r: any): r is Reaction =>
	Number.isSafeInteger(r?.task) &&
	r.task > 0 &&
	(r.part === "prompt" || r.part === "answer") &&
	isEmoji(r.emoji) &&
	(r.by === undefined || cleanActorId(r.by) !== undefined);

/** A stored or wire reaction list, sanitized to only valid fields. */
export function reactionList(value: unknown): Reaction[] {
	if (!Array.isArray(value)) return [];
	return value
		.filter(whole)
		.slice(-MAX_REACTIONS)
		.map((r) => {
			const by = cleanActorId(r.by);
			const name = by ? cleanActorName(r.name) : undefined;
			return {
				task: r.task,
				part: r.part,
				emoji: r.emoji,
				...(by ? { by, ...(name ? { name } : {}) } : {}),
				...(!by && r.told === true ? { told: true } : {}),
			};
		});
}

/** Strips internal daemon fields (`told`) before sending reactions to shared room guests. */
export function publicReactions(list: Reaction[]): Reaction[] {
	return list.map(({ task, part, emoji, by, name }) => ({
		task,
		part,
		emoji,
		...(by ? { by, ...(name ? { name } : {}) } : {}),
	}));
}

/**
 * Sets or removes (`emoji` null) a participant's reaction on `(task, part)`.
 * Each participant holds at most one reaction per message. A changed owner reaction is told anew.
 */
export function withReaction(list: Reaction[], task: number, part: ReactionPart, emoji: string | null, actor?: ReactionActor): Reaction[] {
	const actorBy = actor ? cleanActorId(actor.by) : undefined;
	const rest = list.filter((r) => !(r.task === task && r.part === part && (r.by ?? undefined) === actorBy));
	if (emoji === null) return rest;
	const name = actorBy ? cleanActorName(actor?.name) : undefined;
	return [...rest, { task, part, emoji, ...(actorBy ? { by: actorBy, ...(name ? { name } : {}) } : {}) }].slice(-MAX_REACTIONS);
}

/** Carries the reactions over to a copy of the conversation, whose tasks have other numbers. */
export function remapReactions(list: Reaction[], ids: Map<number, number>): Reaction[] {
	return list.flatMap((r) => {
		const task = ids.get(r.task);
		return task === undefined ? [] : [{ ...r, task }];
	});
}

type ReactionTask = Pick<Task, "id" | "created" | "finished" | "result">;

/**
 * What the agent is told of new owner reactions, in words of pine's own: which message is named by
 * its place and time, never by its text, and guest reactions (`r.by`) never enter the owner note.
 */
export function reactionLines(list: Reaction[], tasks: ReactionTask[], lookup?: (id: number) => ReactionTask | undefined): string[] {
	const by = new Map(tasks.map((t) => [t.id, t]));
	return list.flatMap((r) => {
		if (r.by || r.told) return [];
		const t = by.get(r.task) ?? lookup?.(r.task);
		if (!t) return [];
		const time = new Date(r.part === "answer" ? (t.finished ?? t.created) : t.created).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
		if (r.part === "prompt") return [`Your owner reacted with ${r.emoji} to their message from ${time}.`];
		const since = tasks.filter((x) => x.id > r.task && x.result).length;
		return [`Your owner reacted with ${r.emoji} to your ${since ? `answer from ${time} (${since} ${since === 1 ? "answer" : "answers"} before your last one)` : "last answer"}.`];
	});
}

/**
 * Groups reactions for a single message `(task, part)` by emoji in stable order for UI pills.
 * `selfBy`: `undefined` for the host/owner, or `grantId` for a shared room guest.
 */
export function groupReactions(
	list: readonly Reaction[] | undefined,
	task: number,
	part: ReactionPart,
	opts?: { selfBy?: string; hostLabel?: string },
): GroupedReaction[] {
	if (!list?.length) return [];
	const selfBy = opts?.selfBy;
	const hostLabel = opts?.hostLabel ?? "Host";
	const map = new Map<string, GroupedReaction>();
	for (const r of list) {
		if (r.task !== task || r.part !== part) continue;
		const isMine = (r.by ?? undefined) === selfBy;
		const label = isMine ? "You" : r.by ? (r.name || "Guest") : hostLabel;
		let entry = map.get(r.emoji);
		if (!entry) {
			entry = { emoji: r.emoji, count: 0, mine: false, who: [] };
			map.set(r.emoji, entry);
		}
		entry.count += 1;
		if (isMine) entry.mine = true;
		entry.who.push(label);
	}
	return [...map.values()];
}
