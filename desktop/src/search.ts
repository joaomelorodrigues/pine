// Shared client-side search, ranking, and snippet utilities across Palette, Sidebar, Settings,
// PickDialog, Model Picker, Tab Search, History Search, Events, and Design Workspaces.

const WORD_BREAK = /[^a-z0-9]/;

/** Split a trimmed lower-case query into unique non-empty whitespace tokens. */
export function queryWords(query: string): string[] {
	const trimmed = query.trim().toLowerCase();
	if (!trimmed) return [];
	const out: string[] = [];
	for (const w of trimmed.split(/\s+/)) {
		if (w && !out.includes(w)) out.push(w);
	}
	return out;
}

/** First index where `needle` starts at index 0 or immediately after a non-alphanumeric boundary, or -1. */
export function wordBoundaryIndex(haystack: string, needle: string): number {
	if (!needle) return 0;
	let pos = haystack.indexOf(needle);
	while (pos >= 0) {
		if (pos === 0 || WORD_BREAK.test(haystack[pos - 1])) return pos;
		pos = haystack.indexOf(needle, pos + 1);
	}
	return -1;
}

/**
 * Tight subsequence score (0 = no match, positive = higher is better).
 * Rewards consecutive character runs and word-boundary hits, and rejects wildly scattered
 * matches on longer queries so 3+ letter queries don't produce noisy hits on long sentences.
 */
export function tightFuzzy(query: string, text: string): number {
	const q = query.trim().toLowerCase();
	const t = text.toLowerCase();
	if (!q) return 1;
	if (q.length > t.length) return 0;
	let qi = 0;
	let score = 0;
	let run = 0;
	let boundaries = 0;
	let first = -1;
	let last = -1;
	for (let ti = 0; ti < t.length && qi < q.length; ti++) {
		if (t[ti] === q[qi]) {
			if (first < 0) first = ti;
			last = ti;
			const atBoundary = ti === 0 || WORD_BREAK.test(t[ti - 1]);
			if (atBoundary) boundaries++;
			run++;
			score += 1 + (run > 1 ? run * 1.5 : 0) + (atBoundary ? 3 : 0);
			qi++;
		} else {
			run = 0;
		}
	}
	if (qi < q.length) return 0;
	const span = last - first + 1;
	// Reject scattered matches where the characters span far more text than the query without word-start anchors.
	if (q.length >= 3 && span > q.length * 4 && boundaries < Math.ceil(q.length * 0.5)) return 0;
	const compactness = q.length / span;
	return Math.min(20, Math.max(0.5, score * compactness * 0.8));
}

/**
 * Rank an item with a primary label and optional secondary fields (description, folder, provider, tags).
 * Returns 0 when nothing matches; higher scores are stronger matches:
 *   100 exact primary > 88 prefix > 78 word-start > 68 substring > 52–62 all words in primary
 *   > 28–48 all words across fields > 1–20 tight fuzzy on primary > 1–10 tight fuzzy on secondary.
 */
export function scoreText(query: string, primary: string, ...secondary: Array<string | undefined>): number {
	const q = query.trim().toLowerCase();
	if (!q) return 1;
	const p = primary.toLowerCase();
	if (p === q) return 100;
	if (p.startsWith(q)) return 88 - Math.min(4, (p.length - q.length) * 0.05);
	const wb = wordBoundaryIndex(p, q);
	if (wb >= 0) return 78 - Math.min(5, wb * 0.05);
	const sub = p.indexOf(q);
	if (sub >= 0) return 68 - Math.min(5, sub * 0.05);

	const words = queryWords(q);
	if (words.length > 1) {
		if (words.every((w) => wordBoundaryIndex(p, w) >= 0)) return 62;
		if (words.every((w) => p.includes(w))) return 52;
	}

	const rest = secondary.filter((s): s is string => Boolean(s)).map((s) => s.toLowerCase());
	if (rest.length) {
		const combined = [p, ...rest].join(" ");
		if (words.every((w) => combined.includes(w))) {
			const primaryHits = words.filter((w) => p.includes(w)).length;
			const allBoundaries = words.every((w) => wordBoundaryIndex(combined, w) >= 0);
			return (allBoundaries ? 40 : 28) + Math.min(10, primaryHits * 3);
		}
	}

	// Fuzzy subsequence fallback for abbreviations like "agts" -> "agents.ts" or "clsn" -> "claude-sonnet".
	if (words.length === 1 && q.length >= 2) {
		const fp = tightFuzzy(q, p);
		if (fp > 0) return fp;
		if (q.length >= 3) {
			for (const s of rest) {
				const fs = tightFuzzy(q, s);
				if (fs > 0) return Math.min(10, fs * 0.5);
			}
		}
	}
	return 0;
}

/** Case-insensitive multi-word match: every whitespace token in `query` appears somewhere in `fields`. */
export function matchesAllWords(query: string, ...fields: Array<string | undefined>): boolean {
	const words = queryWords(query);
	if (!words.length) return true;
	const haystack = fields.filter(Boolean).join(" ").toLowerCase();
	if (!haystack) return false;
	return words.every((w) => haystack.includes(w));
}

/** Drop-in Base UI Combobox `filter` supporting out-of-order multi-word search and tight fuzzy abbreviations. */
export function comboboxFilter<T>(item: T, query: string, itemToString?: (item: T) => string): boolean {
	const q = query.trim();
	if (!q) return true;
	const label = itemToString ? itemToString(item) : String(item ?? "");
	return scoreText(q, label) > 0;
}

/**
 * Build a short snippet centered tightly around the match so narrow, right-truncated rows never
 * push the matched text off-screen.
 */
export function snippetAround(rawText: string, query: string, maxLead = 14, maxLen = 100): { snippet: string; match: string } | undefined {
	const text = rawText.replace(/\s+/g, " ").trim();
	if (!text) return undefined;
	const lower = text.toLowerCase();
	const q = query.trim().toLowerCase();
	if (!q) return undefined;
	let start = lower.indexOf(q);
	let len = q.length;
	if (start < 0) {
		const words = queryWords(q);
		if (!words.length || !words.every((w) => lower.includes(w))) return undefined;
		let best = -1;
		let bestLen = 0;
		for (const w of words) {
			const at = lower.indexOf(w);
			if (at >= 0 && (best < 0 || at < best)) {
				best = at;
				bestLen = w.length;
			}
		}
		if (best < 0) return undefined;
		start = best;
		len = bestLen;
	}
	const match = text.slice(start, start + len);
	let from = Math.max(0, start - maxLead);
	if (from > 0) {
		const space = text.indexOf(" ", from);
		if (space > from && space < start) from = space + 1;
	}
	const to = Math.min(text.length, Math.max(start + len + 72, from + maxLen));
	return {
		snippet: `${from > 0 ? "…" : ""}${text.slice(from, to).trim()}${to < text.length ? "…" : ""}`,
		match,
	};
}

/** Split `text` into plain and matched runs for lightweight inline highlight rendering. */
export function highlightSegments(text: string, query: string): Array<{ text: string; hit: boolean }> {
	const q = query.trim();
	if (!q || !text) return [{ text, hit: false }];
	const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	// Prefer highlighting the exact phrase when present; otherwise highlight individual query tokens.
	const exactRe = new RegExp(escape(q), "giu");
	let pattern = exactRe;
	if (!exactRe.test(text)) {
		const words = queryWords(q).filter((w) => w.length >= 2).sort((a, b) => b.length - a.length);
		if (!words.length) return [{ text, hit: false }];
		pattern = new RegExp(words.map(escape).join("|"), "giu");
	}
	pattern.lastIndex = 0;
	const out: Array<{ text: string; hit: boolean }> = [];
	let pos = 0;
	for (const m of text.matchAll(pattern)) {
		const at = m.index ?? 0;
		if (at > pos) out.push({ text: text.slice(pos, at), hit: false });
		out.push({ text: m[0], hit: true });
		pos = at + m[0].length;
	}
	if (pos < text.length) out.push({ text: text.slice(pos), hit: false });
	return out.length ? out : [{ text, hit: false }];
}
