import { ChevronRightIcon } from "lucide-react";
import { memo, type ReactNode, useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { type DiffGap, type DiffRow, fits, parseDiff, type ParsedDiff, sideBySide } from "@/lib/diff-rows";
import { highlightLines, type Piece } from "../code-highlight.ts";

/** How many unchanged lines a press shows, where there are more than `ALL` of them. */
const STEP = 50;
const ALL = 100;
/** So few unchanged lines are shown at once: the row that stands for them takes as much room. */
const FEW = 3;

export interface FileDiff {
	parsed: ParsedDiff;
	/** How many places of the file changed: what the arrows go through. */
	places: number;
	/** The file's lines as they are now, where they are at hand and are the ones the diff leads to. */
	lines?: string[];
	before: Map<number, Piece[]>;
	after: Map<number, Piece[]>;
}

/** A file's diff with its colors. `content` is the file as it is now: with it the unchanged lines can be shown too. */
export function useFileDiff(file: string, text?: string, content?: string): FileDiff | undefined {
	return useMemo(() => {
		if (text === undefined) return undefined;
		let parsed = parseDiff(text);
		let lines = content?.replace(/\r?\n$/, "").split("\n");
		if (lines && fits(parsed, lines)) parsed = parseDiff(text, lines);
		else lines = undefined;
		const rows = parsed.parts.flatMap((p) => (p.kind === "rows" ? p.rows : []));
		const colored = (side: "before" | "after") => {
			// The whole file where it is at hand, so that a comment opened far above is one here too; else the lines of the diff.
			const at: number[] = [];
			const code: string[] = [];
			for (const part of parsed.parts) {
				if (part.kind === "rows") {
					for (const r of part.rows) if (r[side] !== undefined) at.push(r[side]), code.push(r.text);
				} else if (lines) {
					for (let i = 0; i < part.count!; i++) at.push(part[side] + i), code.push(lines[part.after - 1 + i]);
				}
			}
			const pieces = highlightLines(file, code.join("\n"));
			return new Map(at.map((n, i) => [n, pieces[i] ?? []]));
		};
		const places = rows.filter((r, i) => r.kind !== "same" && (i === 0 || rows[i - 1].kind === "same" || startsPart(parsed, r))).length;
		return { parsed, places, lines, before: colored("before"), after: colored("after") };
	}, [file, text, content]);
}

const startsPart = (parsed: ParsedDiff, row: DiffRow) => parsed.parts.some((p) => p.kind === "rows" && p.rows[0] === row);

/** The pieces of a line with the words that changed set off. */
function paint(pieces: Piece[], marks: DiffRow["marks"], tone: string): ReactNode {
	const out: ReactNode[] = [];
	let at = 0;
	for (const { text, style } of pieces) {
		let from = 0;
		while (from < text.length) {
			const pos = at + from;
			const mark = marks?.find(([a, b]) => pos >= a && pos < b);
			const next = mark ? mark[1] : Math.min(...(marks ?? []).filter(([a]) => a > pos).map(([a]) => a), at + text.length);
			const to = Math.min(text.length, next - at);
			const part = text.slice(from, to);
			out.push(<span key={pos} style={style} className={mark && tone}>{part}</span>);
			from = to;
		}
		at += text.length;
	}
	return out.length ? out : "\n";
}

const SIGN = { same: "", added: "+", removed: "−" };
const NUMBER = "shrink-0 pr-2 text-right text-xs leading-[inherit] text-(--code-gutter) tabular-nums select-none";

const Line = memo(function Line({ row, pieces, digits, side, place }: { row?: DiffRow; pieces?: Piece[]; digits: number; /** Beside the other side of the diff: with one column of numbers. */ side?: "before" | "after"; place?: number }) {
	// The other side has a line here and this one none.
	if (!row) return <div className="bg-[repeating-linear-gradient(135deg,transparent_0_5px,var(--line-soft)_5px_6px)]" />;
	const indent = /^[\t ]*/.exec(row.text)![0];
	// A line too long for the pane goes on under its own indentation, two columns further in.
	const hang = [...indent].reduce((n, c) => (c === "\t" ? n - (n % 2) + 2 : n + 1), 0) + 2;
	const width = { width: `calc(${digits}ch + var(--spacing) * 5)` };
	return (
		<div data-slot="diff-line" data-kind={row.kind} data-place={place} className={cn("flex min-w-0", row.kind === "added" && "bg-add/12", row.kind === "removed" && "bg-del/12")}>
			{side ? <span className={NUMBER} style={width}>{row[side]}</span> : <><span className={cn(NUMBER, "hidden @md/diff:block")} style={width}>{row.before}</span><span className={NUMBER} style={width}>{row.after}</span></>}
			<span aria-hidden className={cn("w-5 shrink-0 text-center font-semibold select-none", row.kind === "added" ? "text-add" : "text-del")}>{SIGN[row.kind]}</span>
			{row.kind === "same" ? null : <span className="sr-only select-none">{row.kind}</span>}
			<code className="min-w-0 flex-1 pr-3 wrap-anywhere whitespace-pre-wrap select-text" style={{ paddingLeft: `${hang}ch`, textIndent: `-${hang}ch` }}>{paint(pieces ?? [{ text: row.text }], row.marks, row.kind === "removed" ? "rounded-xs bg-del/30" : "rounded-xs bg-add/30")}</code>
		</div>
	);
});

/** A file's changes, with line numbers, its language's colors and the changed words set off: one below the other, or `split` side by side. */
export function DiffView({ diff, split }: { diff: FileDiff; split?: boolean }) {
	const [shown, setShown] = useState<Record<number, { top: number; bottom: number }>>({});
	const { parsed, lines, before, after } = diff;
	const digits = String(Math.max(1, ...parsed.parts.map((p) => (p.kind === "rows" ? Math.max(p.rows.at(-1)?.before ?? 0, p.rows.at(-1)?.after ?? 0) : p.after + (p.count ?? 0))))).length;
	let place = 0;
	let changing = false;
	const draw = (rows: DiffRow[]) => {
		changing = false;
		const placeOf = (changed: boolean) => {
			const starts = changed && !changing;
			changing = changed;
			return starts ? ++place : undefined;
		};
		if (split)
			return sideBySide(rows).map(([a, b]) => {
				const at = placeOf((a ?? b)!.kind !== "same");
				return (
					<div key={`${a?.before}:${b?.after}`} className="grid grid-cols-2 divide-x divide-line-soft">
						<Line row={a} pieces={a && before.get(a.before!)} digits={digits} side="before" place={at} />
						<Line row={b} pieces={b && after.get(b.after!)} digits={digits} side="after" />
					</div>
				);
			});
		return rows.map((r) => <Line key={`${r.before}:${r.after}`} row={r} pieces={r.kind === "removed" ? before.get(r.before!) : after.get(r.after!)} digits={digits} place={placeOf(r.kind !== "same")} />);
	};
	const same = (gap: DiffGap, from: number, count: number): DiffRow[] => Array.from({ length: count }, (_, i) => ({ kind: "same", before: gap.before + from + i, after: gap.after + from + i, text: lines![gap.after - 1 + from + i] }));
	return (
		<div data-slot="diff-view" className="@container/diff py-1 font-mono text-sm leading-normal text-(--code-text) [tab-size:2]">
			{parsed.parts.map((part, i) => {
				if (part.kind === "rows") return <div key={i}>{draw(part.rows)}</div>;
				const count = part.count ?? 0;
				const { top, bottom } = shown[i] ?? { top: lines && count <= FEW ? count : 0, bottom: 0 };
				const left = count - top - bottom;
				const more = () => {
					const all = left <= ALL;
					// Towards the change it is next to: above the first one, below the last, from both sides between two.
					const add = all ? { top: left, bottom: 0 } : part.place === "start" ? { top: 0, bottom: STEP } : part.place === "end" ? { top: STEP, bottom: 0 } : { top: STEP / 2, bottom: STEP / 2 };
					setShown({ ...shown, [i]: { top: top + add.top, bottom: bottom + add.bottom } });
				};
				const label = `${left} unchanged ${left === 1 ? "line" : "lines"}`;
				return (
					<div key={i}>
						{top ? draw(same(part, 0, top)) : null}
						{left > 0 ? (
							lines ? (
								<button type="button" data-action="unfold" onClick={more} className="my-1 flex h-7 w-full items-center gap-1.5 bg-muted px-3 font-sans text-xs text-muted-foreground outline-none ring-inset hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring">
									<ChevronRightIcon className="size-3.5 shrink-0" />{label}
								</button>
							) : <div className="my-1 flex h-7 items-center bg-muted px-3 font-sans text-xs text-muted-foreground">{label}</div>
						) : null}
						{bottom ? draw(same(part, count - bottom, bottom)) : null}
					</div>
				);
			})}
		</div>
	);
}
