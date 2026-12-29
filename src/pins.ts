import type { Reaction } from "./reactions.ts";

/**
 * A message the owner pinned. It is kept with the agent, text and all, not with its conversation:
 * it stays when the conversation is reset or removed, and goes when the agent does.
 */
export interface PinnedMessage {
	task: number;
	part: Reaction["part"];
	text: string;
	/** When the message was written. */
	at: number;
	pinned: number;
	/** The conversation it is in; none once the message is gone from there. */
	session?: string;
}

export const MAX_PINS = 500;
export const MAX_PIN_CHARS = 100_000;
