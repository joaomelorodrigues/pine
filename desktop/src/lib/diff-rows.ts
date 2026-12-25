// What a unified diff says, as rows to draw: its lines with their numbers on both sides, the unchanged stretches
// between them, and which words of a changed line are the ones that changed. Pure, drawn by components/diff-view.tsx.

export interface DiffRow {
	kind: "same" | "added" | "removed";
	/** The line's number before and after, from 1; a line that is on one side only has one of them. */
	before?: number;
	after?: number;
	text: string;
	/** The stretches of a changed line that differ from the line it stands for. */
	marks?: Array<[from: number, to: number]>;
}

/** Unchanged lines the diff leaves out: `count` is unknown for the end of a file whose text is not at hand. */
export interface DiffGap {
	kind: "gap";
	before: number;
	after: number;
	count?: number;
	place: "start" | "middle" | "end";
}

export interface ParsedDiff {
	parts: Array<DiffGap | { kind: "rows"; rows: DiffRow[] }>;
	/** What git says instead of lines ("Binary files … differ", a mode change), without its technical head. */
	notes: string[];
}

export function parseDiff(text: string, lines?: string[]): ParsedDiff {
	const parts: ParsedDiff["parts"] = [];
	const notes: string[] = [];
	let rows: DiffRow[] | undefined;
	let before = 1;
	let after = 1;
	let left = { before: 0, after: 0 };
	for (const line of text.replace(/\n$/, "").split("\n")) {
		const inside = rows && (left.before > 0 || left.after > 0);
		if (inside && /^[ +-]/.test(line)) {
			const body = line.slice(1);
			if (line[0] === "+") rows!.push({ kind: "added", after: after++, text: body }), left.after--;
			else if (line[0] === "-") rows!.push({ kind: "removed", before: before++, text: body }), left.before--;
			else rows!.push({ kind: "same", before: before++, after: after++, text: body }), left.before--, left.after--;
			continue;
		}
		// git writes an empty unchanged line with no space where a tool trimmed it.
		if (inside && line === "") {
			rows!.push({ kind: "same", before: before++, after: after++, text: "" }), left.before--, left.after--;
			continue;
		}
		const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
		if (hunk) {
			const size = { before: Number(hunk[2] ?? 1), after: Number(hunk[4] ?? 1) };
			// A side without lines is numbered by the line before it.
			const at = { before: Number(hunk[1]) + (size.before ? 0 : 1), after: Number(hunk[3]) + (size.after ? 0 : 1) };
			if (at.after > after) parts.push({ kind: "gap", before, after, count: at.after - after, place: rows ? "middle" : "start" });
			({ before, after } = at);
			left = size;
			rows = [];
			parts.push({ kind: "rows", rows });
		} else if (/^(Binary files |old mode |new mode |rename from |rename to )/.test(line)) notes.push(line);
	}
	if (rows) {
		const rest = lines ? lines.length - after + 1 : undefined;
		// Without the file's text it is not known whether anything follows: nothing is claimed.
		if (rest && rest > 0) parts.push({ kind: "gap", before, after, count: rest, place: "end" });
	}
	for (const part of parts) if (part.kind === "rows") markWords(part.rows);
	return { parts, notes };
}

/** Whether the file at hand is the one the diff leads to: only then its lines can fill the gaps. */
export const fits = (diff: ParsedDiff, lines: string[]): boolean => diff.parts.every((p) => p.kind === "gap" || p.rows.every((r) => r.after === undefined || lines[r.after - 1] === r.text));

const WORDS = /[\p{L}\p{N}_$]+|\s+|[^\p{L}\p{N}_$\s]/gu;

/** The words of two lines that are not in the other, or nothing where the lines have too little in common to compare. */
export function changedWords(a: string, b: string): [Array<[number, number]>, Array<[number, number]>] | undefined {
	const x = a.match(WORDS) ?? [];
	const y = b.match(WORDS) ?? [];
	if (!x.length || !y.length || x.length * y.length > 40_000) return undefined;
	const w = y.length + 1;
	const len = new Uint16Array((x.length + 1) * w);
	for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) len[i * w + j] = x[i] === y[j] ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
	const out: [Array<[number, number]>, Array<[number, number]>] = [[], []];
	const mark = (side: 0 | 1, from: number, text: string) => {
		const last = out[side].at(-1);
		if (last && last[1] === from) last[1] = from + text.length;
		else out[side].push([from, from + text.length]);
	};
	let [i, j, p, q, shared] = [0, 0, 0, 0, 0];
	while (i < x.length || j < y.length) {
		if (i < x.length && j < y.length && x[i] === y[j]) {
			if (x[i].trim()) shared += x[i].length;
			(p += x[i++].length), (q += y[j++].length);
		} else if (j >= y.length || (i < x.length && len[(i + 1) * w + j] >= len[i * w + j + 1])) mark(0, p, x[i]), (p += x[i++].length);
		else mark(1, q, y[j]), (q += y[j++].length);
	}
	const longest = Math.max(a.replace(/\s/g, "").length, b.replace(/\s/g, "").length);
	if (shared * 2 < longest) return undefined;
	// One changed word between two spaces reads as one stretch, not as three.
	const join = (marks: Array<[number, number]>, line: string) => marks.reduce<Array<[number, number]>>((all, m) => {
		const last = all.at(-1);
		if (last && !line.slice(last[1], m[0]).trim()) last[1] = m[1];
		else all.push(m);
		return all;
	}, []);
	return [join(out[0], a), join(out[1], b)];
}

/** Lines removed and lines added in one place stand for each other in order. */
function markWords(rows: DiffRow[]): void {
	for (let i = 0; i < rows.length; ) {
		if (rows[i].kind === "same") {
			i++;
			continue;
		}
		const gone: DiffRow[] = [];
		const come: DiffRow[] = [];
		while (rows[i]?.kind === "removed") gone.push(rows[i++]);
		while (rows[i]?.kind === "added") come.push(rows[i++]);
		for (let k = 0; k < Math.min(gone.length, come.length); k++) {
			const words = changedWords(gone[k].text, come[k].text);
			if (words) [gone[k].marks, come[k].marks] = words;
		}
	}
}

/** The rows side by side: an unchanged line on both sides, removed lines beside the added ones in their place. */
export function sideBySide(rows: DiffRow[]): Array<[DiffRow | undefined, DiffRow | undefined]> {
	const out: Array<[DiffRow | undefined, DiffRow | undefined]> = [];
	for (let i = 0; i < rows.length; ) {
		if (rows[i].kind === "same") {
			out.push([rows[i], rows[i++]]);
			continue;
		}
		const gone: DiffRow[] = [];
		const come: DiffRow[] = [];
		while (rows[i]?.kind === "removed") gone.push(rows[i++]);
		while (rows[i]?.kind === "added") come.push(rows[i++]);
		for (let k = 0; k < Math.max(gone.length, come.length); k++) out.push([gone[k], come[k]]);
	}
	return out;
}

export interface LineMark {
	/** The line in the file as it is now, from 1. */
	line: number;
	/** `removed`: lines went away above this one. */
	kind: "added" | "changed" | "removed";
}

/** What an editor marks beside the lines of the file: new ones, changed ones, and where some went away. */
export function lineMarks(diff: ParsedDiff): LineMark[] {
	const out: LineMark[] = [];
	for (const part of diff.parts) {
		if (part.kind !== "rows") continue;
		const { rows } = part;
		for (let i = 0; i < rows.length; ) {
			if (rows[i].kind === "same") {
				i++;
				continue;
			}
			let gone = 0;
			const come: number[] = [];
			while (rows[i]?.kind === "removed") gone++, i++;
			while (rows[i]?.kind === "added") come.push(rows[i++].after!);
			// Lines taken away at the end of a file are marked at the last line that is left.
			if (come.length) come.forEach((line, k) => out.push({ line, kind: k < gone ? "changed" : "added" }));
			else out.push({ line: rows[i]?.after ?? Math.max(1, rows.findLast((r) => r.after !== undefined)?.after ?? 1), kind: "removed" });
		}
	}
	return out;
}
