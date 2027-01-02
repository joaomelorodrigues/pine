// Pure `@board` / `@board:<name>` / `@board:<name>#<id>` mention formatting and autocomplete matching.
// Zero Node imports so the daemon (`src/`) and renderers (`desktop/src/`, `web/`, `mobile/`) share it.

export interface BoardMentionCounts {
	open: number;
	taken: number;
	done: number;
	failed: number;
	blocked: number;
	notes: number;
}

export interface BoardMentionBoard {
	id: number;
	name: string;
	scope?: "local" | "agent" | "global";
	agent?: string;
	counts?: BoardMentionCounts;
}

export interface BoardMentionItem {
	id: number;
	boardId?: number;
	boardName: string;
	kind: "task" | "note";
	text: string;
	state?: "open" | "taken" | "done" | "failed" | "blocked";
	holder?: string;
}

export type ParsedBoardMentionQuery =
	| { mode: "all"; query: string }
	| { mode: "items"; boardQuery: string; itemQuery: string; explicitBoardPrefix: boolean };

/** Canonical token without leading `@` (`"board"`, `"board:renders"`, `"board#12"`, `"board:renders#12"`). */
export function boardMentionValue(boardName: string, itemId?: number): string {
	const base = boardName ? `board:${boardName}` : "board";
	return itemId !== undefined ? `${base}#${itemId}` : base;
}

/** Canonical inline `@` mention token (`"@board"`, `"@board:renders"`, `"@board#12"`, `"@board:renders#12"`). */
export function boardMentionToken(boardName: string, itemId?: number): string {
	return `@${boardMentionValue(boardName, itemId)}`;
}

/** Parse the text right after `@` into either a general mention query or an explicit `#` item drill-down query. */
export function parseBoardMentionQuery(afterAt: string): ParsedBoardMentionQuery {
	const hashIdx = afterAt.indexOf("#");
	if (hashIdx === -1) {
		return { mode: "all", query: afterAt.trim().toLowerCase() };
	}
	const rawBoard = afterAt.slice(0, hashIdx).trim().toLowerCase();
	const itemQuery = afterAt.slice(hashIdx + 1).trim().toLowerCase();
	const explicitBoardPrefix = rawBoard === "board" || rawBoard.startsWith("board:");
	const boardQuery = rawBoard.startsWith("board:") ? rawBoard.slice("board:".length) : rawBoard;
	return { mode: "items", boardQuery, itemQuery, explicitBoardPrefix };
}

/** Single-line counts summary for a board suggestion row. */
export function formatBoardMentionCounts(c?: BoardMentionCounts): string {
	if (!c) return "";
	const parts = [
		c.taken ? `${c.taken} in progress` : "",
		c.open ? `${c.open} open` : "",
		c.blocked ? `${c.blocked} blocked` : "",
		c.failed ? `${c.failed} failed` : "",
		c.done ? `${c.done} done` : "",
	].filter(Boolean);
	if (parts.length) return parts.join(" · ");
	return c.notes ? `${c.notes} note${c.notes === 1 ? "" : "s"}` : "empty";
}

/** Concise one-line label for a board suggestion (`"room board · 2 open"`, `"this conversation · 1 in progress"`, etc.). */
export function formatBoardMentionAbout(b: BoardMentionBoard, opts?: { remoteRoom?: boolean }): string {
	const place = opts?.remoteRoom
		? "room board"
		: b.scope === "global"
			? "all agents"
			: b.scope === "agent"
				? `${b.agent ?? "agent"} · all chats`
				: b.name
					? "this conversation"
					: "default board";
	const counts = formatBoardMentionCounts(b.counts);
	return counts ? `${place} · ${counts}` : place;
}

/** Truncated single-line summary for a board item suggestion (`"Render shot A · open"`, `"Audio note · note"`). */
export function formatBoardItemMentionAbout(item: BoardMentionItem, opts?: { includeBoard?: boolean }): string {
	const flat = item.text.replace(/\s+/g, " ").trim();
	const text = flat.length > 72 ? `${flat.slice(0, 71)}…` : flat;
	const state =
		item.kind === "note"
			? "note"
			: item.state === "taken"
				? item.holder
					? `taken by ${item.holder}`
					: "taken"
				: (item.state ?? "open");
	const parts = [text];
	if (opts?.includeBoard && item.boardName) parts.push(item.boardName);
	parts.push(state);
	return parts.filter(Boolean).join(" · ");
}

function boardSortRank(b: BoardMentionBoard): number {
	if (b.scope === "local" || b.scope === undefined) return b.name === "" ? 0 : 1;
	if (b.scope === "agent") return 2;
	return 3;
}

/** Match visible boards against a parsed `@` mention query. */
export function matchBoardsForMention<T extends BoardMentionBoard>(
	boards: readonly T[],
	parsed: ParsedBoardMentionQuery,
): T[] {
	if (!boards.length) return [];
	const sorted = [...boards].sort((a, b) => {
		const diff = boardSortRank(a) - boardSortRank(b);
		return diff !== 0 ? diff : a.name.localeCompare(b.name);
	});

	if (parsed.mode === "items") {
		const bq = parsed.boardQuery;
		// `@#...` searches items across all visible boards.
		if (!bq) return sorted;
		// `@board#...` targets the default unnamed board if present; otherwise falls back to all boards.
		if (bq === "board" && parsed.explicitBoardPrefix) {
			const def = sorted.filter((b) => b.name === "");
			return def.length ? def : sorted;
		}
		// Exact name match first, then prefix, then substring.
		const exact = sorted.filter((b) => b.name.toLowerCase() === bq);
		if (exact.length) return exact;
		const prefix = sorted.filter((b) => b.name.toLowerCase().startsWith(bq));
		if (prefix.length) return prefix;
		return sorted.filter((b) => b.name.toLowerCase().includes(bq));
	}

	const q = parsed.query;
	if (!q) return sorted;

	const stripped = q.startsWith("board:") ? q.slice("board:".length) : q;
	if (q === "board" || q === "board:" || "board".startsWith(q)) {
		return sorted;
	}
	return sorted.filter((b) => {
		const name = b.name.toLowerCase();
		if (q.startsWith("board:")) {
			return stripped === "" || name.includes(stripped);
		}
		const token = boardMentionValue(b.name).toLowerCase();
		return (
			(name && name.includes(q)) ||
			token.includes(q) ||
			(!name && ("default".includes(q) || "conversation".includes(q)))
		);
	});
}

function itemStateRank(item: BoardMentionItem): number {
	if (item.kind === "note") return 4;
	switch (item.state) {
		case "taken":
			return 0;
		case "open":
			return 1;
		case "blocked":
			return 2;
		case "failed":
			return 3;
		case "done":
			return 5;
		default:
			return 1;
	}
}

/** Match board items against a parsed `@` mention query (explicit `#` drill-down OR non-empty general search). */
export function matchBoardItemsForMention<T extends BoardMentionItem>(
	items: readonly T[],
	parsed: ParsedBoardMentionQuery,
	limit = 8,
): T[] {
	if (!items.length || limit <= 0) return [];
	const sorted = [...items].sort((a, b) => {
		const diff = itemStateRank(a) - itemStateRank(b);
		return diff !== 0 ? diff : a.id - b.id;
	});

	if (parsed.mode === "items") {
		const iq = parsed.itemQuery;
		if (!iq) return sorted.slice(0, limit);
		const numQ = iq.replace(/^#/, "");
		const exactId: T[] = [];
		const prefixId: T[] = [];
		const textMatch: T[] = [];
		for (const it of sorted) {
			const idStr = String(it.id);
			if (numQ && idStr === numQ) {
				exactId.push(it);
			} else if (numQ && idStr.startsWith(numQ)) {
				prefixId.push(it);
			} else if (
				it.text.toLowerCase().includes(iq) ||
				(it.holder && it.holder.toLowerCase().includes(iq)) ||
				(it.state && it.state.toLowerCase().includes(iq)) ||
				it.kind.includes(iq)
			) {
				textMatch.push(it);
			}
		}
		return [...exactId, ...prefixId, ...textMatch].slice(0, limit);
	}

	const q = parsed.query;
	// Avoid flooding bare `@` with every task; only surface items inline when the user narrows the query.
	if (!q) return [];
	const numQ = q.replace(/^#/, "");
	const isDigits = /^\d+$/.test(numQ);
	const out: T[] = [];
	for (const it of sorted) {
		const idStr = String(it.id);
		if (isDigits) {
			if (idStr === numQ || idStr.startsWith(numQ)) out.push(it);
		} else if (it.text.toLowerCase().includes(q)) {
			out.push(it);
		}
		if (out.length >= limit) break;
	}
	return out;
}
