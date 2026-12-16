// Zero-turn contextual reply suggestions for the composer ghost placeholder.
//
// An agent can end its final owner-facing answer with a single trailing line
// `<pine-next>...</pine-next>`. Pine strips that line from streamed deltas, stored
// task results, and UI transcripts while leaving the raw pi session untouched so
// the next turn keeps its full KV-cache prefix. Pure and Node-free.

import { silent } from "./silent.ts";

export const REPLY_TAG_OPEN = "<pine-next>";
export const REPLY_TAG_CLOSE = "</pine-next>";
export const VOICE_STOP_TAG = "<pine-voice-stop/>";
const VOICE_STOP_RE = /^<pine-voice-stop\s*\/?>$/i;

const MAX_SUGGESTION_CHARS = 160;
const MAX_OPEN_HOLD_CHARS = 260;

interface FenceState {
	char: "`" | "~" | "";
	len: number;
}

interface LineSpan {
	/** Byte/char offset where this line begins in the buffer. */
	start: number;
	/** Offset right before the line's `\n` (or end of buffer). */
	end: number;
	/** Line text without trailing `\r` or `\n`. */
	text: string;
	/** Whether the line ended with `\n`. */
	hasNewline: boolean;
	/** True when this span begins at column 0 of a real line (not mid-line after an earlier emission). */
	atLineStart: boolean;
}

function splitLines(text: string, initialAtLineStart: boolean): LineSpan[] {
	const spans: LineSpan[] = [];
	let pos = 0;
	let first = true;
	while (pos <= text.length) {
		const nl = text.indexOf("\n", pos);
		const end = nl >= 0 ? nl : text.length;
		const raw = text.slice(pos, end);
		const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
		spans.push({
			start: pos,
			end,
			text: line,
			hasNewline: nl >= 0,
			atLineStart: first ? initialAtLineStart : true,
		});
		first = false;
		if (nl < 0) break;
		pos = nl + 1;
	}
	return spans;
}

function advanceFence(fence: FenceState, line: string): void {
	if (!fence.char) {
		const bt = /^[ \t]{0,3}(`{3,})[^`]*$/.exec(line);
		if (bt) {
			fence.char = "`";
			fence.len = bt[1].length;
			return;
		}
		const ti = /^[ \t]{0,3}(~{3,})/.exec(line);
		if (ti) {
			fence.char = "~";
			fence.len = ti[1].length;
		}
		return;
	}
	const close = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
	if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
		fence.char = "";
		fence.len = 0;
	}
}

/**
 * Clean and validate a candidate pre-drafted reply before showing it in the composer.
 * Rejects slash commands so untrusted/tainted content can never steer Tab+Enter into a client command.
 */
export function normalizeReplySuggestion(raw: string | undefined): string | undefined {
	if (!raw) return undefined;
	let s = raw
		.replace(/[\x00-\x1f\x7f]/g, " ")
		.replace(/\s+/g, " ")
		.trim();
	// Strip matching outer quotes when a model wraps the reply in quotes.
	if (
		(s.length >= 2 && s.startsWith('"') && s.endsWith('"')) ||
		(s.length >= 2 && s.startsWith("'") && s.endsWith("'")) ||
		(s.length >= 2 && s.startsWith("«") && s.endsWith("»"))
	) {
		s = s.slice(1, -1).trim();
	}
	if (!s || s.length > MAX_SUGGESTION_CHARS) return undefined;
	if (s.startsWith("/") || silent(s)) return undefined;
	return s;
}

function splitAtFence(
	text: string,
	initialFence: FenceState,
	initialAtLineStart: boolean,
	initialPartialLine = "",
): { text: string; suggestion?: string; voiceStop?: boolean } {
	if (!text.includes(REPLY_TAG_OPEN) && !/<pine-voice-stop/i.test(text)) return { text };
	const fence: FenceState = { ...initialFence };
	const spans = splitLines(text, initialAtLineStart);
	for (let i = 0; i < spans.length; i++) {
		const span = spans[i];
		if (!span.atLineStart) {
			if (span.hasNewline) advanceFence(fence, initialPartialLine + span.text);
			continue;
		}
		if (!fence.char) {
			const trimmed = span.text.replace(/^[ \t]*/, "");
			if (trimmed.startsWith(REPLY_TAG_OPEN) || VOICE_STOP_RE.test(trimmed.trim())) {
				// Parse one or more trailing directive lines (`<pine-next>...</pine-next>` and/or `<pine-voice-stop/>`).
				let suggestion: string | undefined;
				let voiceStop = false;
				let ok = true;
				let j = i;
				while (j < spans.length) {
					const cur = spans[j].text.trim();
					if (!cur) {
						j++;
						continue;
					}
					if (VOICE_STOP_RE.test(cur)) {
						voiceStop = true;
						j++;
						continue;
					}
					if (cur.startsWith(REPLY_TAG_OPEN)) {
						const tagOffset = spans[j].start + (spans[j].text.length - spans[j].text.replace(/^[ \t]*/, "").length);
						const rest = text.slice(tagOffset);
						const closeIdx = rest.indexOf(REPLY_TAG_CLOSE, REPLY_TAG_OPEN.length);
						if (closeIdx >= 0) {
							const after = rest.slice(closeIdx + REPLY_TAG_CLOSE.length).trim();
							if (!after || VOICE_STOP_RE.test(after)) {
								suggestion = normalizeReplySuggestion(rest.slice(REPLY_TAG_OPEN.length, closeIdx));
								if (VOICE_STOP_RE.test(after)) voiceStop = true;
								j = spans.length;
								break;
							}
							ok = false;
							break;
						}
						if (rest.length <= MAX_OPEN_HOLD_CHARS) {
							j = spans.length;
							break;
						}
						ok = false;
						break;
					}
					ok = false;
					break;
				}
				if (ok && (suggestion !== undefined || voiceStop || trimmed.startsWith(REPLY_TAG_OPEN))) {
					const cleaned = text.slice(0, span.start).replace(/(?:\r?\n[ \t]*)+$/, "");
					return { text: cleaned, ...(suggestion ? { suggestion } : {}), ...(voiceStop ? { voiceStop: true } : {}) };
				}
			}
		}
		advanceFence(fence, span.text);
	}
	return { text };
}

/**
 * Strip trailing `<pine-next>...</pine-next>` and/or `<pine-voice-stop/>` directive lines outside
 * fenced code blocks and return the cleaned answer alongside the extracted metadata.
 */
export function splitReplySuggestion(text: string): { text: string; suggestion?: string; voiceStop?: boolean } {
	return splitAtFence(text, { char: "", len: 0 }, true);
}

/**
 * Zero-token fallback suggestion when the model did not emit `<pine-next>`:
 * if a single non-multiSelect `question` tool call offered options, suggest the first
 * (recommended) option in the model's own language so Tab + Enter accepts it from the keyboard.
 */
export function fallbackReplySuggestion(input: {
	asked?: readonly { options?: readonly { label: string }[]; multiSelect?: boolean }[];
}): string | undefined {
	const asked = input.asked;
	if (!asked || asked.length !== 1) return undefined;
	const q = asked[0];
	if (q.multiSelect || !q.options?.length) return undefined;
	return normalizeReplySuggestion(q.options[0]?.label);
}

export interface ReplyStreamFilter {
	push(delta: string): void;
	take(ended: boolean): { emit: string; suggestion?: string; voiceStop?: boolean };
	reset(): void;
}

/**
 * Incremental streaming filter that holds back only a potential trailing newline + `<pine-next>`
 * tag outside fenced code blocks, flushing normal prose immediately with zero flicker.
 */
export function createReplyStreamFilter(): ReplyStreamFilter {
	let buf = "";
	let fence: FenceState = { char: "", len: 0 };
	let atLineStart = true;
	/** Prefix of the currently open line (bounded) so split fence lines still toggle `fence` on `\n`. */
	let partialLine = "";

	const appendPartial = (part: string) => {
		if (partialLine.length < 128) partialLine += part.slice(0, 128 - partialLine.length);
	};

	const advanceOver = (chunk: string) => {
		if (!chunk) return;
		const spans = splitLines(chunk, atLineStart);
		for (const span of spans) {
			if (!span.atLineStart) {
				if (span.hasNewline) {
					advanceFence(fence, partialLine + span.text);
					partialLine = "";
				} else {
					appendPartial(span.text);
				}
			} else if (span.hasNewline) {
				advanceFence(fence, span.text);
				partialLine = "";
			} else {
				partialLine = span.text.slice(0, 128);
			}
		}
		atLineStart = chunk.endsWith("\n");
		if (atLineStart) partialLine = "";
	};

	const findHoldStart = (): number => {
		const curFence: FenceState = { ...fence };
		const spans = splitLines(buf, atLineStart);
		/** Start offset of a contiguous trailing run of newlines/blank lines before a candidate tag. */
		let holdCandidate: number | undefined;
		const newlineStartBefore = (spanStart: number): number => {
			if (spanStart <= 0) return 0;
			if (buf[spanStart - 1] === "\n") {
				return spanStart >= 2 && buf[spanStart - 2] === "\r" ? spanStart - 2 : spanStart - 1;
			}
			return spanStart;
		};

		for (let i = 0; i < spans.length; i++) {
			const span = spans[i];
			const isLast = i === spans.length - 1;

			if (!span.atLineStart) {
				// Continuation of text already emitted on the current line.
				if (span.hasNewline) advanceFence(curFence, partialLine + span.text);
				if (span.text === "" && span.hasNewline && !curFence.char) {
					// Leading `\n` separating earlier emitted text from the next line.
					holdCandidate = 0;
				} else {
					holdCandidate = undefined;
				}
				continue;
			}

			if (curFence.char) {
				holdCandidate = undefined;
				if (span.hasNewline) advanceFence(curFence, span.text);
				continue;
			}

			const trimmed = span.text.replace(/^[ \t]*/, "");
			if (trimmed === "") {
				// Blank line (or empty tail after `\n`): keep holding from the first newline in this run.
				holdCandidate ??= newlineStartBefore(span.start);
				continue;
			}

			if (VOICE_STOP_RE.test(trimmed.trim())) {
				holdCandidate ??= newlineStartBefore(span.start);
				continue;
			}

			if (trimmed.startsWith(REPLY_TAG_OPEN)) {
				const tagOffset = span.start + (span.text.length - trimmed.length);
				const rest = buf.slice(tagOffset);
				const closeIdx = rest.indexOf(REPLY_TAG_CLOSE, REPLY_TAG_OPEN.length);
				if (closeIdx >= 0) {
					const after = rest.slice(closeIdx + REPLY_TAG_CLOSE.length).trim();
					if (after === "" || VOICE_STOP_RE.test(after) || VOICE_STOP_TAG.startsWith(after.toLowerCase())) {
						return holdCandidate ?? newlineStartBefore(span.start);
					}
					// Non-whitespace followed the close tag: not a trailing sentinel.
					holdCandidate = undefined;
					if (span.hasNewline) advanceFence(curFence, span.text);
					continue;
				}
				if (rest.length <= MAX_OPEN_HOLD_CHARS) {
					return holdCandidate ?? newlineStartBefore(span.start);
				}
				holdCandidate = undefined;
				if (span.hasNewline) advanceFence(curFence, span.text);
				continue;
			}

			if (isLast && (REPLY_TAG_OPEN.startsWith(trimmed) || VOICE_STOP_TAG.startsWith(trimmed.toLowerCase()))) {
				return holdCandidate ?? newlineStartBefore(span.start);
			}

			// Normal non-blank line: cannot be preceded by a trailing tag run.
			holdCandidate = undefined;
			if (span.hasNewline) advanceFence(curFence, span.text);
		}

		// Hold any trailing blank lines / lone newline at the end of the buffer in case `<pine-next>` comes next.
		if (holdCandidate !== undefined) return holdCandidate;
		// Hold a lone trailing `\r` so CRLF before `<pine-next>` is never split across chunks.
		if (!curFence.char && buf.endsWith("\r")) return buf.length - 1;
		return buf.length;
	};

	return {
		push(delta: string) {
			if (delta) buf += delta;
		},
		take(ended: boolean) {
			if (!buf) {
				if (ended) {
					fence = { char: "", len: 0 };
					atLineStart = true;
					partialLine = "";
				}
				return { emit: "" };
			}
			if (ended) {
				const res = splitAtFence(buf, fence, atLineStart, partialLine);
				buf = "";
				fence = { char: "", len: 0 };
				atLineStart = true;
				partialLine = "";
				return { emit: res.text, ...(res.suggestion ? { suggestion: res.suggestion } : {}), ...(res.voiceStop ? { voiceStop: true } : {}) };
			}
			// Mid-line deltas cannot start a tag or change the fence until a newline arrives.
			if (!atLineStart && !buf.includes("\n") && !buf.endsWith("\r")) {
				const emit = buf;
				appendPartial(emit);
				buf = "";
				return { emit };
			}
			const holdAt = findHoldStart();
			if (holdAt <= 0) return { emit: "" };
			const emit = buf.slice(0, holdAt);
			advanceOver(emit);
			buf = buf.slice(holdAt);
			return { emit };
		},
		reset() {
			buf = "";
			fence = { char: "", len: 0 };
			atLineStart = true;
			partialLine = "";
		},
	};
}
