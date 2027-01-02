export type DiffLineKind = "file" | "meta" | "hunk" | "added" | "removed" | "context";

export interface DiffSpan {
	text: string;
	changed?: boolean;
}

export interface DiffLine {
	kind: DiffLineKind;
	text: string;
	/** True when a shared leading prefix was elided to keep a distant change visible. */
	clippedStart?: boolean;
	/** Intraline segments for paired `-`/`+` lines when a partial-line edit was detected. */
	spans?: DiffSpan[];
}

export interface ParseDiffOptions {
	/** Crop long shared prefixes on paired `-`/`+` lines so single-line previews show the edit. */
	focusChanges?: boolean;
}

// Unified diff headers carry a trailing space (`--- a/...`, `+++ b/...`), so code lines that
// happen to add `++x` or remove `--x` (`+++x` / `---x`) still classify as added/removed lines.
const FILE_PREFIXES = ["diff ", "--- ", "+++ "];
const META_PREFIXES = [
	"index ",
	"new file mode",
	"deleted file mode",
	"old mode",
	"new mode",
	"similarity index",
	"dissimilarity index",
	"rename from ",
	"rename to ",
	"copy from ",
	"copy to ",
	"Binary files ",
	"\\ ",
];

const TOKEN_RE = /[\p{L}\p{N}_$]+|\s+|[^\s\p{L}\p{N}_$]/gu;
const MAX_TOKEN_LCS_CELLS = 2500;
const MAX_BLOCK_PAIR_LINES = 16;
const MIN_LINE_FOR_CROP = 52;
const MIN_DIFF_OFFSET_FOR_CROP = 32;
const LEAD_CONTEXT_CHARS = 18;
const MIN_SAVED_CHARS = 12;

function tokenize(text: string): string[] {
	return text.match(TOKEN_RE) ?? [];
}

function nonWsLength(text: string): number {
	let n = 0;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		if (c !== 32 && c !== 9 && c !== 10 && c !== 13) n++;
	}
	return n;
}

function pushSpan(out: DiffSpan[], text: string, changed: boolean): void {
	if (!text) return;
	const prev = out[out.length - 1];
	if (prev && Boolean(prev.changed) === changed) {
		prev.text += text;
	} else {
		out.push(changed ? { text, changed: true } : { text });
	}
}

/** Merge 1–2 char unchanged islands between two changed spans so edits read as one clean highlight. */
function smoothSpans(spans: DiffSpan[]): DiffSpan[] {
	if (spans.length < 3) return spans;
	const out: DiffSpan[] = [];
	for (let i = 0; i < spans.length; i++) {
		const cur = spans[i];
		const prev = out[out.length - 1];
		const next = spans[i + 1];
		if (!cur.changed && prev?.changed && next?.changed && (cur.text.length <= 2 || (!cur.text.trim() && cur.text.length <= 3))) {
			prev.text += cur.text;
		} else {
			pushSpan(out, cur.text, Boolean(cur.changed));
		}
	}
	return out;
}

interface PairDiff {
	oldSpans: DiffSpan[];
	newSpans: DiffSpan[];
	oldTokens: string[];
	prefixTokens: number;
	firstDiffOffset: number;
	equalNonWs: number;
	prefixNonWs: number;
	maxNonWs: number;
}

function diffLinePair(oldText: string, newText: string): PairDiff | undefined {
	if (oldText === newText || !oldText || !newText) return undefined;
	const oldTokens = tokenize(oldText);
	const newTokens = tokenize(newText);

	let p = 0;
	while (p < oldTokens.length && p < newTokens.length && oldTokens[p] === newTokens[p]) p++;
	let s = 0;
	while (s < oldTokens.length - p && s < newTokens.length - p && oldTokens[oldTokens.length - 1 - s] === newTokens[newTokens.length - 1 - s]) s++;

	const midOld = oldTokens.slice(p, oldTokens.length - s);
	const midNew = newTokens.slice(p, newTokens.length - s);
	const prefixText = oldTokens.slice(0, p).join("");
	const suffixText = s > 0 ? oldTokens.slice(oldTokens.length - s).join("") : "";

	const rawOld: DiffSpan[] = [];
	const rawNew: DiffSpan[] = [];
	pushSpan(rawOld, prefixText, false);
	pushSpan(rawNew, prefixText, false);

	let equalNonWs = nonWsLength(prefixText) + nonWsLength(suffixText);
	const prefixNonWs = nonWsLength(prefixText);

	if (midOld.length === 0) {
		pushSpan(rawNew, midNew.join(""), true);
	} else if (midNew.length === 0) {
		pushSpan(rawOld, midOld.join(""), true);
	} else if (midOld.length * midNew.length > MAX_TOKEN_LCS_CELLS) {
		pushSpan(rawOld, midOld.join(""), true);
		pushSpan(rawNew, midNew.join(""), true);
	} else {
		const m = midOld.length;
		const n = midNew.length;
		const stride = n + 1;
		const dp = new Uint16Array((m + 1) * stride);
		for (let i = m - 1; i >= 0; i--) {
			for (let j = n - 1; j >= 0; j--) {
				dp[i * stride + j] =
					midOld[i] === midNew[j]
						? dp[(i + 1) * stride + (j + 1)] + 1
						: Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
			}
		}
		let i = 0;
		let j = 0;
		while (i < m && j < n) {
			if (midOld[i] === midNew[j]) {
				equalNonWs += nonWsLength(midOld[i]);
				pushSpan(rawOld, midOld[i], false);
				pushSpan(rawNew, midNew[j], false);
				i++;
				j++;
			} else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
				pushSpan(rawOld, midOld[i++], true);
			} else {
				pushSpan(rawNew, midNew[j++], true);
			}
		}
		while (i < m) pushSpan(rawOld, midOld[i++], true);
		while (j < n) pushSpan(rawNew, midNew[j++], true);
	}

	pushSpan(rawOld, suffixText, false);
	pushSpan(rawNew, suffixText, false);

	const oldNonWs = nonWsLength(oldText);
	const newNonWs = nonWsLength(newText);
	const maxNonWs = Math.max(oldNonWs, newNonWs);
	if (maxNonWs === 0) return undefined;
	const oldChangedNonWs = oldNonWs - equalNonWs;
	const newChangedNonWs = newNonWs - equalNonWs;
	// Require at least half the line to match so intraline highlights call out local edits rather
	// than lighting up most of a rewritten or wrapped line. Keep a long-shared-prefix fallback only
	// when both sides actually carry changed tokens (so a prefix-only wrapped line like `foo(` does
	// not pair against the whole single-line call it was split from).
	const similar =
		(equalNonWs >= 4 && equalNonWs / maxNonWs >= 0.5) ||
		(prefixNonWs >= 16 && oldChangedNonWs > 0 && newChangedNonWs > 0);
	if (!similar) return undefined;

	return {
		oldSpans: smoothSpans(rawOld),
		newSpans: smoothSpans(rawNew),
		oldTokens,
		prefixTokens: p,
		firstDiffOffset: prefixText.length,
		equalNonWs,
		prefixNonWs,
		maxNonWs,
	};
}

const WORD_START_RE = /^[\p{L}\p{N}_$]/u;

/** Pick a clean word boundary before `firstDiffOffset` so cropped lines start on a readable token. */
function pickCropOffset(pair: PairDiff, maxLineLength: number): number {
	if (maxLineLength <= MIN_LINE_FOR_CROP || pair.firstDiffOffset <= MIN_DIFF_OFFSET_FOR_CROP) return 0;
	const target = pair.firstDiffOffset - LEAD_CONTEXT_CHARS;
	const minOff = Math.max(0, target - 12);
	const maxOff = Math.max(0, pair.firstDiffOffset - 8);

	let bestWord = -1;
	let bestWordDist = Number.POSITIVE_INFINITY;
	let bestAny = -1;
	let bestAnyDist = Number.POSITIVE_INFINITY;
	let off = 0;
	for (let i = 0; i < pair.prefixTokens; i++) {
		const tok = pair.oldTokens[i];
		const prev = i > 0 ? pair.oldTokens[i - 1] : "";
		if (off >= minOff && off <= maxOff && tok.trim()) {
			const dist = Math.abs(off - target);
			if (WORD_START_RE.test(tok) && prev !== "." && prev !== "?.") {
				if (dist < bestWordDist) {
					bestWordDist = dist;
					bestWord = off;
				}
			} else if (dist < bestAnyDist) {
				bestAnyDist = dist;
				bestAny = off;
			}
		}
		off += tok.length;
	}
	const chosen = bestWord >= 0 ? bestWord : bestAny >= 0 ? bestAny : Math.max(0, target);
	return chosen >= MIN_SAVED_CHARS ? chosen : 0;
}

function sliceSpansFrom(spans: DiffSpan[], offset: number): DiffSpan[] {
	if (offset <= 0) return spans;
	const out: DiffSpan[] = [];
	let rem = offset;
	for (const span of spans) {
		if (rem >= span.text.length) {
			rem -= span.text.length;
			continue;
		}
		const text = rem > 0 ? span.text.slice(rem) : span.text;
		rem = 0;
		if (text) out.push(span.changed ? { text, changed: true } : { text });
	}
	return out;
}

function applyPair(removed: DiffLine, added: DiffLine, pair: PairDiff, focusChanges: boolean): void {
	const crop = focusChanges ? pickCropOffset(pair, Math.max(removed.text.length, added.text.length)) : 0;
	if (crop > 0) {
		removed.text = removed.text.slice(crop);
		added.text = added.text.slice(crop);
		removed.clippedStart = true;
		added.clippedStart = true;
	}
	const oldSpans = sliceSpansFrom(pair.oldSpans, crop);
	const newSpans = sliceSpansFrom(pair.newSpans, crop);
	if (oldSpans.some((sp) => sp.changed)) removed.spans = oldSpans;
	if (newSpans.some((sp) => sp.changed)) added.spans = newSpans;
}

const NON_WS_TOKEN_RE = /[\p{L}\p{N}_$]+|[^\s\p{L}\p{N}_$]/gu;

function tokenizeNonWs(text: string): string[] {
	return text.match(NON_WS_TOKEN_RE) ?? [];
}

/** Longest common subsequence measured in non-whitespace characters between two token lists. */
function sharedNonWs(a: string[], b: string[]): number {
	const m = a.length;
	const n = b.length;
	if (m === 0 || n === 0) return 0;
	if (m * n > MAX_TOKEN_LCS_CELLS) {
		const counts = new Map<string, number>();
		for (const tok of a) counts.set(tok, (counts.get(tok) ?? 0) + 1);
		let total = 0;
		for (const tok of b) {
			const c = counts.get(tok);
			if (c) {
				total += tok.length;
				if (c === 1) counts.delete(tok);
				else counts.set(tok, c - 1);
			}
		}
		return total;
	}
	const stride = n + 1;
	const dp = new Uint32Array((m + 1) * stride);
	for (let i = m - 1; i >= 0; i--) {
		for (let j = n - 1; j >= 0; j--) {
			dp[i * stride + j] =
				a[i] === b[j]
					? dp[(i + 1) * stride + (j + 1)] + a[i].length
					: Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
		}
	}
	return dp[0];
}

/**
 * True when a paired line's "changed" tokens actually live on unpaired lines of the opposite side
 * (e.g. a single line wrapped onto multiple lines, or multiple lines joined into one), so marking
 * those tokens as deleted/added intraline would mislead the reader.
 */
function movedToOtherLines(spans: DiffSpan[], otherLines: string[]): boolean {
	if (otherLines.length === 0) return false;
	const changedToks: string[] = [];
	let changedNonWs = 0;
	for (const span of spans) {
		if (!span.changed) continue;
		for (const tok of tokenizeNonWs(span.text)) {
			changedToks.push(tok);
			changedNonWs += tok.length;
		}
	}
	if (changedNonWs < 4) return false;

	let explained = 0;
	for (const line of otherLines) {
		const otherToks = tokenizeNonWs(line);
		let otherNonWs = 0;
		for (const tok of otherToks) otherNonWs += tok.length;
		if (otherNonWs < 4) continue;
		const overlap = sharedNonWs(changedToks, otherToks);
		if (overlap >= 4 && overlap / otherNonWs >= 0.45) {
			explained += overlap;
			if (explained / changedNonWs >= 0.35) return true;
		}
	}
	return false;
}

function annotateChangeBlock(lines: DiffLine[], remStart: number, remEnd: number, addStart: number, addEnd: number, focusChanges: boolean): void {
	const rCount = remEnd - remStart;
	const aCount = addEnd - addStart;
	if (rCount === 0 || aCount === 0) return;

	if (rCount === 1 && aCount === 1) {
		const pair = diffLinePair(lines[remStart].text, lines[addStart].text);
		if (pair) applyPair(lines[remStart], lines[addStart], pair, focusChanges);
		return;
	}

	if (rCount > MAX_BLOCK_PAIR_LINES || aCount > MAX_BLOCK_PAIR_LINES) {
		if (rCount === aCount) {
			for (let k = 0; k < rCount; k++) {
				const pair = diffLinePair(lines[remStart + k].text, lines[addStart + k].text);
				if (pair) applyPair(lines[remStart + k], lines[addStart + k], pair, focusChanges);
			}
		}
		return;
	}

	// Order-preserving best similarity pairing so an inserted line above an edit doesn't break pairing.
	const pairs: Array<Array<PairDiff | undefined>> = Array.from({ length: rCount }, () => Array(aCount));
	const scores: number[][] = Array.from({ length: rCount }, () => Array(aCount).fill(0));
	for (let i = 0; i < rCount; i++) {
		for (let j = 0; j < aCount; j++) {
			const pair = diffLinePair(lines[remStart + i].text, lines[addStart + j].text);
			if (pair) {
				pairs[i][j] = pair;
				scores[i][j] = pair.equalNonWs * 10 + (i === j ? 1 : 0);
			}
		}
	}

	const dp: number[][] = Array.from({ length: rCount + 1 }, () => Array(aCount + 1).fill(0));
	for (let i = rCount - 1; i >= 0; i--) {
		for (let j = aCount - 1; j >= 0; j--) {
			let best = Math.max(dp[i + 1][j], dp[i][j + 1]);
			if (scores[i][j] > 0) best = Math.max(best, scores[i][j] + dp[i + 1][j + 1]);
			dp[i][j] = best;
		}
	}

	const matched: Array<{ i: number; j: number; pair: PairDiff }> = [];
	const pairedRem = new Set<number>();
	const pairedAdd = new Set<number>();
	let i = 0;
	let j = 0;
	while (i < rCount && j < aCount) {
		if (scores[i][j] > 0 && dp[i][j] === scores[i][j] + dp[i + 1][j + 1]) {
			const pair = pairs[i][j];
			if (pair) {
				matched.push({ i, j, pair });
				pairedRem.add(i);
				pairedAdd.add(j);
			}
			i++;
			j++;
		} else if (dp[i + 1][j] >= dp[i][j + 1]) {
			i++;
		} else {
			j++;
		}
	}

	const unpairedRem: string[] = [];
	for (let r = 0; r < rCount; r++) {
		if (!pairedRem.has(r)) unpairedRem.push(lines[remStart + r].text);
	}
	const unpairedAdd: string[] = [];
	for (let a = 0; a < aCount; a++) {
		if (!pairedAdd.has(a)) unpairedAdd.push(lines[addStart + a].text);
	}

	for (const { i: r, j: a, pair } of matched) {
		if (movedToOtherLines(pair.oldSpans, unpairedAdd) || movedToOtherLines(pair.newSpans, unpairedRem)) continue;
		applyPair(lines[remStart + r], lines[addStart + a], pair, focusChanges);
	}
}

/** Splits a unified diff into classified lines with leading diff markers stripped on changes/context. */
export function parseDiffLines(text: string, opts?: ParseDiffOptions): DiffLine[] {
	const lines = text
		.replace(/\r?\n$/, "")
		.split(/\r?\n/)
		.map((line): DiffLine => {
			if (line.startsWith("@@")) return { kind: "hunk", text: line };
			if (FILE_PREFIXES.some((p) => line.startsWith(p))) return { kind: "file", text: line };
			if (META_PREFIXES.some((p) => line.startsWith(p))) return { kind: "meta", text: line };
			if (line.startsWith("+")) return { kind: "added", text: line.slice(1) };
			if (line.startsWith("-")) return { kind: "removed", text: line.slice(1) };
			return { kind: "context", text: line.startsWith(" ") ? line.slice(1) : line };
		});

	const focusChanges = Boolean(opts?.focusChanges);
	let idx = 0;
	while (idx < lines.length) {
		if (lines[idx].kind !== "removed") {
			idx++;
			continue;
		}
		const remStart = idx;
		while (idx < lines.length && lines[idx].kind === "removed") idx++;
		const remEnd = idx;
		const addStart = idx;
		while (idx < lines.length && lines[idx].kind === "added") idx++;
		const addEnd = idx;
		if (addEnd > addStart) annotateChangeBlock(lines, remStart, remEnd, addStart, addEnd, focusChanges);
	}

	return lines;
}

/**
 * Strips shared leading indentation within each hunk (expanding tabs to 2 spaces) so compact
 * inline diff previews show the actual code instead of blank leading columns.
 */
export function dedentDiffHunks(text: string): string {
	const rawLines = text.replace(/\r?\n$/, "").split(/\r?\n/);
	const out: string[] = [];
	let hunk: string[] = [];

	const flush = () => {
		if (!hunk.length) return;
		const expanded = hunk.map((line) => {
			const prefix = line[0];
			if (prefix === "+" || prefix === "-" || prefix === " ") {
				return { prefix, body: line.slice(1).replace(/\t/g, "  ") };
			}
			return { prefix: "", body: line };
		});
		let minIndent = Number.POSITIVE_INFINITY;
		for (const item of expanded) {
			if (!item.prefix || !item.body.trim()) continue;
			const m = item.body.match(/^ +/);
			const indent = m ? m[0].length : 0;
			if (indent < minIndent) minIndent = indent;
		}
		const trim = Number.isFinite(minIndent) ? minIndent : 0;
		for (const item of expanded) {
			if (!item.prefix) out.push(item.body);
			else out.push(`${item.prefix}${item.body.slice(Math.min(trim, item.body.length))}`);
		}
		hunk = [];
	};

	for (const line of rawLines) {
		if (line.startsWith("@@")) {
			flush();
			out.push(line);
		} else {
			hunk.push(line);
		}
	}
	flush();
	return out.join("\n");
}
