/** Recorded `MEMORY.md` update attached to a top-level owner turn (Node-free, shared with UIs). */
export interface MemoryUpdate {
	/** Compact unified diff lines (`+`/`-`, separated by `@@ ... @@` when multi-hunk) for `DiffBlock`. */
	diff: string;
	/** Count of added lines. */
	added: number;
	/** Count of removed lines. */
	removed: number;
	/** Normalized `MEMORY.md` text before this turn modified it. */
	before: string;
	/** Normalized `MEMORY.md` text after this turn (or after an owner inline edit). */
	after: string;
	/** Original changed excerpt (empty on pure addition). */
	snippetBefore: string;
	/** Updated changed excerpt (empty on pure deletion). */
	snippetAfter: string;
	/** Up to two context lines immediately preceding a single hunk, used to anchor targeted edits/reverts. */
	anchorBefore?: string;
	/** True when changes span multiple hunks or created/replaced the entire file. */
	wholeFile?: true;
	/** Lifecycle state of this inline memory card. */
	state: "applied" | "reverted" | "edited";
	/** True once the owner has modified this update inline (preserved across undo/restore). */
	edited?: boolean;
	/** Timestamp (ms) of the last change. */
	at: number;
}

const MAX_LCS_CELLS = 160_000;

function normalize(text: string): string {
	return text.replace(/\r\n/g, "\n");
}

function splitLines(text: string): string[] {
	const norm = normalize(text);
	if (!norm) return [];
	const trimmed = norm.endsWith("\n") ? norm.slice(0, -1) : norm;
	return trimmed ? trimmed.split("\n") : [];
}

function joinFile(lines: string[]): string {
	return lines.length ? `${lines.join("\n")}\n` : "";
}

type Op = { kind: "eq" | "del" | "add"; line: string };

function diffLines(a: string[], b: string[]): Op[] {
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let endA = a.length;
	let endB = b.length;
	while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
		endA--;
		endB--;
	}

	const ops: Op[] = [];
	for (let i = 0; i < start; i++) ops.push({ kind: "eq", line: a[i] });

	const midA = a.slice(start, endA);
	const midB = b.slice(start, endB);
	if (midA.length === 0) {
		for (const line of midB) ops.push({ kind: "add", line });
	} else if (midB.length === 0) {
		for (const line of midA) ops.push({ kind: "del", line });
	} else if (midA.length * midB.length > MAX_LCS_CELLS) {
		for (const line of midA) ops.push({ kind: "del", line });
		for (const line of midB) ops.push({ kind: "add", line });
	} else {
		const m = midA.length;
		const n = midB.length;
		const stride = n + 1;
		const dp = new Uint32Array((m + 1) * stride);
		for (let i = m - 1; i >= 0; i--) {
			for (let j = n - 1; j >= 0; j--) {
				dp[i * stride + j] =
					midA[i] === midB[j]
						? dp[(i + 1) * stride + (j + 1)] + 1
						: Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
			}
		}
		let i = 0;
		let j = 0;
		while (i < m && j < n) {
			if (midA[i] === midB[j]) {
				ops.push({ kind: "eq", line: midA[i] });
				i++;
				j++;
			} else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
				ops.push({ kind: "del", line: midA[i] });
				i++;
			} else {
				ops.push({ kind: "add", line: midB[j] });
				j++;
			}
		}
		while (i < m) ops.push({ kind: "del", line: midA[i++] });
		while (j < n) ops.push({ kind: "add", line: midB[j++] });
	}

	for (let i = endA; i < a.length; i++) ops.push({ kind: "eq", line: a[i] });
	return ops;
}

interface Hunk {
	start: number;
	end: number;
	removed: string[];
	added: string[];
}

function extractHunks(ops: Op[]): Hunk[] {
	const hunks: Hunk[] = [];
	let i = 0;
	while (i < ops.length) {
		if (ops[i].kind === "eq") {
			i++;
			continue;
		}
		const start = i;
		const removed: string[] = [];
		const added: string[] = [];
		while (i < ops.length && ops[i].kind !== "eq") {
			if (ops[i].kind === "del") removed.push(ops[i].line);
			else added.push(ops[i].line);
			i++;
		}
		hunks.push({ start, end: i, removed, added });
	}
	return hunks;
}

/**
 * Compute a structured inline `MemoryUpdate` describing how `MEMORY.md` changed from `before` to `after`.
 * Returns `undefined` when the normalized contents are identical.
 */
export function buildMemoryUpdate(
	beforeRaw: string,
	afterRaw: string,
	opts: { state?: MemoryUpdate["state"]; at?: number } = {},
): MemoryUpdate | undefined {
	const before = normalize(beforeRaw);
	const after = normalize(afterRaw);
	if (before === after) return undefined;

	const a = splitLines(before);
	const b = splitLines(after);
	const ops = diffLines(a, b);
	const hunks = extractHunks(ops);
	if (!hunks.length) return undefined;

	let added = 0;
	let removed = 0;
	const diffParts: string[] = [];
	for (let hIdx = 0; hIdx < hunks.length; hIdx++) {
		const h = hunks[hIdx];
		if (hIdx > 0) diffParts.push("@@ ... @@");
		for (const line of h.removed) {
			diffParts.push(`-${line}`);
			removed++;
		}
		for (const line of h.added) {
			diffParts.push(`+${line}`);
			added++;
		}
	}

	const singleHunk = hunks.length === 1 && a.length > 0;
	let snippetBefore: string;
	let snippetAfter: string;
	let anchorBefore: string | undefined;
	let wholeFile = !singleHunk;

	if (singleHunk) {
		const h = hunks[0];
		snippetBefore = h.removed.join("\n");
		snippetAfter = h.added.join("\n");
		// Grab up to 2 non-empty context lines right before the hunk so targeted revert/restore stays anchored.
		const ctx: string[] = [];
		for (let k = h.start - 1; k >= 0 && ctx.length < 2; k--) {
			if (ops[k].kind === "eq") ctx.unshift(ops[k].line);
		}
		if (ctx.length) anchorBefore = ctx.join("\n");
	} else {
		snippetBefore = a.join("\n");
		snippetAfter = b.join("\n");
		wholeFile = true;
	}

	return {
		diff: diffParts.join("\n"),
		added,
		removed,
		before,
		after,
		snippetBefore,
		snippetAfter,
		...(anchorBefore ? { anchorBefore } : {}),
		...(wholeFile ? { wholeFile: true } : {}),
		state: opts.state ?? "applied",
		at: opts.at ?? Date.now(),
	};
}

/** Find a unique or anchor-guided line-aligned range `[idx, idx + needle.length)` inside `haystack`. */
function findLineSpan(haystack: string[], needle: string[], anchor?: string): number {
	if (!needle.length) return -1;
	const matches: number[] = [];
	for (let i = 0; i <= haystack.length - needle.length; i++) {
		let ok = true;
		for (let j = 0; j < needle.length; j++) {
			if (haystack[i + j] !== needle[j]) {
				ok = false;
				break;
			}
		}
		if (ok) matches.push(i);
	}
	if (matches.length === 1) return matches[0];
	if (matches.length > 1 && anchor) {
		const ctx = splitLines(anchor);
		for (const pos of matches) {
			if (pos >= ctx.length) {
				let ok = true;
				for (let j = 0; j < ctx.length; j++) {
					if (haystack[pos - ctx.length + j] !== ctx[j]) {
						ok = false;
						break;
					}
				}
				if (ok) return pos;
			}
		}
	}
	return -1;
}

function replaceLines(current: string, fromSnippet: string, toSnippet: string, anchor?: string): string | undefined {
	const curLines = splitLines(current);
	const fromLines = splitLines(fromSnippet);
	const toLines = splitLines(toSnippet);

	if (fromLines.length > 0) {
		const pos = findLineSpan(curLines, fromLines, anchor);
		if (pos < 0) return undefined;
		const next = [...curLines.slice(0, pos), ...toLines, ...curLines.slice(pos + fromLines.length)];
		return joinFile(next);
	}

	// Pure insertion: place right after anchor if present, else append at the end.
	if (anchor) {
		const ctx = splitLines(anchor);
		const pos = findLineSpan(curLines, ctx);
		if (pos >= 0) {
			const at = pos + ctx.length;
			const next = [...curLines.slice(0, at), ...toLines, ...curLines.slice(at)];
			return joinFile(next);
		}
	}
	return joinFile([...curLines, ...toLines]);
}

const CONFLICT = "MEMORY.md has changed since this update — open the full file to edit it.";

export type MemoryMutationResult =
	| { ok: true; nextText: string; nextUpdate: MemoryUpdate }
	| { ok: false; error: string };

/** Apply an inline owner edit to a memory update card against the current `MEMORY.md` on disk. */
export function applyMemoryEdit(currentRaw: string, update: MemoryUpdate, nextSnippetRaw: string, at = Date.now()): MemoryMutationResult {
	const current = normalize(currentRaw);
	const nextSnippet = normalize(nextSnippetRaw).replace(/\n+$/, "");

	let nextText: string | undefined;
	if (update.wholeFile) {
		nextText = nextSnippet ? `${nextSnippet}\n` : "";
	} else if (update.state === "reverted") {
		nextText = replaceLines(current, update.snippetBefore, nextSnippet, update.anchorBefore);
	} else if (current === update.after && update.snippetAfter === "") {
		nextText = replaceLines(current, "", nextSnippet, update.anchorBefore);
	} else {
		nextText = replaceLines(current, update.snippetAfter, nextSnippet, update.anchorBefore);
	}

	if (nextText === undefined) return { ok: false, error: CONFLICT };

	// If the owner edited the passage all the way back to the pre-turn state, treat it as reverted.
	if (nextText === update.before) {
		return {
			ok: true,
			nextText,
			nextUpdate: { ...update, state: "reverted", at },
		};
	}

	const rebuilt = buildMemoryUpdate(update.before, nextText, { state: "edited", at });
	if (!rebuilt) {
		return {
			ok: true,
			nextText,
			nextUpdate: { ...update, state: "reverted", at },
		};
	}
	// Preserve focused inline editing mode if the edit stayed localized on the original snippet.
	if (!update.wholeFile && !rebuilt.wholeFile) {
		return { ok: true, nextText, nextUpdate: { ...rebuilt, edited: true } };
	}
	return {
		ok: true,
		nextText,
		nextUpdate: {
			...rebuilt,
			edited: true,
			...(update.wholeFile ? { wholeFile: true } : { snippetBefore: update.snippetBefore, snippetAfter: nextSnippet, wholeFile: undefined }),
		},
	};
}

/** Undo a turn's memory update against the current `MEMORY.md` on disk. */
export function revertMemoryUpdate(currentRaw: string, update: MemoryUpdate, at = Date.now()): MemoryMutationResult {
	const current = normalize(currentRaw);
	if (update.state === "reverted") return { ok: true, nextText: current, nextUpdate: update };

	let nextText: string | undefined;
	if (current === update.after) {
		nextText = update.before;
	} else if (!update.wholeFile) {
		nextText = replaceLines(current, update.snippetAfter, update.snippetBefore, update.anchorBefore);
	}

	if (nextText === undefined) return { ok: false, error: CONFLICT };
	return {
		ok: true,
		nextText,
		nextUpdate: { ...update, state: "reverted", at },
	};
}

/** Re-apply a previously undone memory update against the current `MEMORY.md` on disk. */
export function restoreMemoryUpdate(currentRaw: string, update: MemoryUpdate, at = Date.now()): MemoryMutationResult {
	const current = normalize(currentRaw);
	if (update.state !== "reverted") return { ok: true, nextText: current, nextUpdate: update };

	let nextText: string | undefined;
	if (current === update.before) {
		nextText = update.after;
	} else if (!update.wholeFile) {
		nextText = replaceLines(current, update.snippetBefore, update.snippetAfter, update.anchorBefore);
	}

	if (nextText === undefined) return { ok: false, error: CONFLICT };
	return {
		ok: true,
		nextText,
		nextUpdate: { ...update, state: update.edited ? "edited" : "applied", at },
	};
}
