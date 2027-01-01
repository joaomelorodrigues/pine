import { createHash } from "node:crypto";

/**
 * A message the owner pinned, or a part of one. It is kept with the agent, text and all, not with its conversation:
 * it stays when the conversation is reset or removed, and goes when the agent does.
 */
export interface PinnedMessage {
	/** `<task>-<part>` for the whole message, with a mark of its text behind for an excerpt: the same one is pinned once. */
	id: string;
	task: number;
	part: "prompt" | "answer";
	text: string;
	/** The text the owner selected in the message, as it read there: plain, and not its Markdown. */
	excerpt?: true;
	/** When the message was written. */
	at: number;
	pinned: number;
	/** The conversation it is in; none once the message is gone from there. */
	session?: string;
}

export const MAX_PINS = 500;
export const MAX_PIN_CHARS = 100_000;

export const pinId = (task: number, part: PinnedMessage["part"], text: string, excerpt: boolean): string => `${task}-${part}${excerpt ? `-${createHash("sha256").update(text).digest("hex").slice(0, 16)}` : ""}`;

/** One that is pinned already takes no room of its own: pinning it again is fine however many there are. */
export function checkPinRoom(pins: readonly Pick<PinnedMessage, "id">[], id: string): void {
	if (pins.length >= MAX_PINS && !pins.some((p) => p.id === id)) throw new Error(`an agent has at most ${MAX_PINS} pinned messages; unpin one first`);
}
