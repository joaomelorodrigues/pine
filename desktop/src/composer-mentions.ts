// Pure caret-aware `@` mention lookup and replacement shared by local and live-share composers.
// Zero React or DOM imports so unit tests exercise it directly under Node.

export interface AtMentionMatch {
	/** Index of the `@` character inside the input string. */
	start: number;
	/** Caret index immediately after the typed query. */
	end: number;
	/** Substring after `@` up to the caret (e.g. `"dev"`, `"board:renders#12"`). */
	afterAt: string;
}

/** Find an active `@<query>` token ending at `cursor` (preceded by start-of-string or whitespace). An agent of a paired computer has a second `@` in it: `@dev@studio`. */
export function findAtMention(value: string, cursor = value.length): AtMentionMatch | null {
	const end = Math.max(0, Math.min(cursor, value.length));
	const before = value.slice(0, end);
	const match = /(?:^|\s)@([^\s@]*(?:@[a-z0-9_-]*)?)$/.exec(before);
	if (!match) return null;
	const afterAt = match[1];
	const start = end - afterAt.length - 1;
	return { start, end, afterAt };
}

/**
 * Replace the active `@<query>` ending at `cursor` with `token`, preserving text before and after
 * the caret. Passing `token = ""` removes the `@<query>` cleanly (e.g. when promoting to a chip).
 */
export function replaceAtMention(
	value: string,
	cursor: number,
	token: string,
	opts?: { trailingSpace?: boolean },
): { value: string; caret: number } {
	const end = Math.max(0, Math.min(cursor, value.length));
	const match = findAtMention(value, end);
	if (!match) return { value, caret: end };

	const lead = value.slice(0, match.start);
	const after = value.slice(match.end);
	if (!token) {
		return { value: lead + after, caret: lead.length };
	}

	const wantSpace = opts?.trailingSpace ?? true;
	if (!wantSpace) {
		const inserted = lead + token;
		return { value: inserted + after, caret: inserted.length };
	}

	if (after.startsWith(" ")) {
		return { value: lead + token + after, caret: lead.length + token.length + 1 };
	}
	if (/^\s/.test(after)) {
		return { value: lead + token + after, caret: lead.length + token.length };
	}
	const inserted = `${lead}${token} `;
	return { value: inserted + after, caret: inserted.length };
}
