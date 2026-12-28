// The text editor of the side panel's Files view, of a skill, and of an agent's instruction files (AgentFiles.tsx):
// CodeMirror in pine's colors. A file of its own so that the panel and what the panel shows can both use it.
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Range, RangeSet, StateEffect, StateField } from "@codemirror/state";
import { drawSelection, EditorView, gutter, GutterMarker, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { colors, language, proseColors } from "./code-highlight.ts";
import type { LineMark } from "./lib/diff-rows.ts";
import { lineBreakOf, textWith } from "./line-breaks.ts";
import { type LiveHost, markdownLive } from "./markdown-live.tsx";

// CodeMirror's own look, in pine's tokens. A theme of CodeMirror's comes after its base theme, so it
// wins without `!important`; the focused selection repeats the base theme's longer selector.
const look = EditorView.theme({
	"&": { height: "100%", minWidth: "0", flex: "1", backgroundColor: "transparent", color: "var(--code-text)" },
	"&.cm-focused": { outline: "none" },
	// Lines one and a half times the text apart, as an editor sets code (VS Code's on a Mac); a diff and
	// what a program printed are set the same in the panel (CODE_LINES).
	".cm-scroller": { fontFamily: "var(--font-mono)", fontSize: "var(--text-sm)", lineHeight: "var(--leading-normal)" },
	".cm-scroller:has(.cm-content[aria-readonly=true]:focus-visible)": { outline: "1px solid var(--ring)", outlineOffset: "-1px" },
	".cm-gutters": { borderRight: "1px solid var(--line-soft)", backgroundColor: "var(--background)", color: "var(--code-gutter)" },
	// What differs from the last commit: a stripe between the numbers and the text, as an editor marks it.
	".cm-changes": { width: "0.375rem" },
	".cm-changes .cm-gutterElement": { marginLeft: "1px", width: "3px" },
	".cm-changes .cm-change-added": { backgroundColor: "var(--add)" },
	".cm-changes .cm-change-changed": { backgroundColor: "var(--info)" },
	".cm-changes .cm-change-removed": { boxShadow: "inset 0 2px 0 var(--del)" },
	".cm-activeLine": { backgroundColor: "var(--code-active-line)" },
	".cm-activeLineGutter": { backgroundColor: "var(--code-active-line)", color: "var(--code-gutter-active)" },
	".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": { background: "var(--select)" },
	".cm-cursor": { borderLeftColor: "var(--code-cursor)" },
	".cm-panels": { containerType: "inline-size", flexShrink: 0, maxHeight: "70%", overflowY: "auto", borderColor: "var(--border)", backgroundColor: "var(--secondary)", color: "var(--foreground)" },
	".cm-textfield, .cm-button": { height: "1.75rem", padding: "0 0.5rem", borderRadius: "calc(var(--radius) * 0.8)", borderColor: "var(--border)", backgroundColor: "var(--card)", backgroundImage: "none", fontFamily: "var(--font-sans)", fontSize: "var(--text-sm)", color: "var(--foreground)" },
	"@media (hover: hover)": { ".cm-panel.cm-search button:hover": { backgroundColor: "var(--control-hover)" } },
	".cm-panel.cm-search": {
		display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.25rem 0.375rem", padding: "0.375rem 2.375rem 0.375rem 0.5rem",
		"& br": { display: "none" },
		"& input, & button, & label, & input[type=checkbox]": { margin: 0 },
		"& label": { display: "inline-flex", alignItems: "center", gap: "0.25rem", minHeight: "1.5rem", fontSize: "var(--text-xs)", lineHeight: "var(--text-xs--line-height)" },
		"& input[type=checkbox]": { width: "1rem", height: "1rem", accentColor: "var(--primary)" },
		"& [name=close]": { top: "0.5rem", right: "0.5rem", width: "1.5rem", height: "1.5rem", borderRadius: "calc(var(--radius) * 0.8)" },
		"& button:active": { backgroundImage: "none", backgroundColor: "var(--control-press)" },
		"& :is(input, button):focus-visible": { outline: "1px solid var(--ring)", outlineOffset: "-1px" },
		// CodeMirror supplies flat siblings. Leave one row for each field and its actions, or put the actions below as a group.
		"& .cm-textfield": { flex: "1 0 100%", minWidth: 0 },
		"& .cm-textfield::placeholder": { color: "var(--muted-foreground)" },
	},
	"@container (min-width: 19rem)": { ".cm-panel.cm-search .cm-textfield": { flexBasis: "calc(100% - 11.5rem)" } },
	"@media (width < 48rem)": { ".cm-panel.cm-search .cm-textfield": { fontSize: "var(--text-base)", lineHeight: "var(--text-base--line-height)" } },
	".cm-searchMatch": { backgroundColor: "var(--code-match)", outline: "1px solid var(--code-match-line)" },
});

class ChangeMarker extends GutterMarker {
	constructor(kind: LineMark["kind"]) {
		super();
		this.elementClass = `cm-change-${kind}`;
	}
}
const MARKERS = { added: new ChangeMarker("added"), changed: new ChangeMarker("changed"), removed: new ChangeMarker("removed") };
const setMarks = StateEffect.define<LineMark[]>();
/** The marks beside the lines, which move with the text that is typed until the next ones are read. */
const markField = StateField.define<RangeSet<GutterMarker>>({
	create: () => RangeSet.empty,
	update(marks, tr) {
		let now = marks.map(tr.changes);
		for (const e of tr.effects) {
			if (!e.is(setMarks)) continue;
			const ranges: Range<GutterMarker>[] = [];
			for (const m of e.value) if (m.line >= 1 && m.line <= tr.state.doc.lines) ranges.push(MARKERS[m.kind].range(tr.state.doc.line(m.line).from));
			now = RangeSet.of(ranges, true);
		}
		return now;
	},
});

// Closing Find removes its buttons before Escape can reach the surrounding sheet or dialog.
// Keep the handled key here so it doesn't also dismiss the file.
const findKeys = searchKeymap.map((binding) => binding.key === "Escape" ? { ...binding, stopPropagation: true } : binding);

/** A text editor. `text` is what is on disk; what is typed is told with `onChange`, and ⌘S asks to save. */
export function Editor({ file, text, pretty, marks, readOnly, scrollTop, onScroll, onChange, onSave }: { file: string; text: string; /** Draws Markdown as it reads while it is typed in: how its tables and pictures are drawn, and where its links open. */ pretty?: Omit<LiveHost, "draw">; /** What differs from the last commit, for the text as it is on disk. */ marks?: LineMark[]; readOnly?: boolean; scrollTop?: number; onScroll?: (top: number) => void; onChange?: (text: string) => void; onSave?: () => void }) {
	const host = useRef<HTMLDivElement>(null);
	const view = useRef<EditorView>(undefined);
	const lock = useRef(new Compartment());
	const live = useRef({ onChange, onSave, onScroll });
	live.current = { onChange, onSave, onScroll };
	const page = useRef(pretty);
	page.current = pretty;
	/** What React draws inside the text, by the element CodeMirror made for it. */
	const [drawn, setDrawn] = useState<ReadonlyMap<HTMLElement, ReactNode>>(new Map());
	const drawnKeys = useRef(new WeakMap<HTMLElement, string>());
	const drawnCount = useRef(0);
	// The line break the file uses, which what is typed keeps (line-breaks.ts); and whether the text in the editor
	// is being replaced by the one it was handed, which is no edit of the owner's and is not told as one.
	const lineBreak = useRef<string>("\n");
	const loading = useRef(false);
	const shown = useRef(text);
	const pendingScroll = useRef(0);
	/** React is still committing while the editor is first made, so a block drawn then cannot be flushed. */
	const syncDraw = useRef(false);
	const restoreFrame = useRef<number>(undefined);
	const restoreScroll = (v: EditorView) => {
		if (!pendingScroll.current || restoreFrame.current !== undefined) return;
		restoreFrame.current = requestAnimationFrame(() => {
			restoreFrame.current = undefined;
			v.scrollDOM.scrollTop = pendingScroll.current;
			if (v.scrollDOM.scrollHeight > v.scrollDOM.clientHeight) pendingScroll.current = 0;
		});
	};
	useEffect(() => {
		shown.current = text;
		lineBreak.current = lineBreakOf(text) ?? "\n";
		pendingScroll.current = scrollTop && scrollTop > 0 ? scrollTop : 0;
		syncDraw.current = false;
		const v = new EditorView({
			parent: host.current!,
			state: EditorState.create({
				doc: text,
				extensions: [
					markField,
					pretty ? [] : [
						lineNumbers(),
						gutter({ class: "cm-changes", markers: (v) => v.state.field(markField) }),
						highlightActiveLineGutter(),
						highlightActiveLine(),
					],
					EditorState.tabSize.of(2),
					history(),
					drawSelection(),
					indentOnInput(),
					bracketMatching(),
					highlightSelectionMatches(),
					search({ top: true }),
					pretty
						? [
							markdownLive({
								draw: (at, what) => {
									if (!drawnKeys.current.has(at)) drawnKeys.current.set(at, String(drawnCount.current++));
									const apply = () => setDrawn((was) => {
										const now = new Map(was);
										if (what === undefined) now.delete(at);
										else now.set(at, what);
										return now;
									});
									// Draw before CodeMirror measures: an empty block is short, then grows, and the scroll jumps.
									// The first draw is inside React's commit, where flushSync cannot run.
									if (what === undefined || !syncDraw.current) apply();
									else flushSync(apply);
								},
								block: (text) => page.current?.block(text),
								open: (url, outside) => page.current?.open(url, outside),
							}),
							look,
							syntaxHighlighting(proseColors),
						]
						: [look, syntaxHighlighting(colors), language(file)],
					EditorView.lineWrapping,
					// A read-only document loses contenteditable. Keep it focusable for Find.
					EditorView.contentAttributes.of({ tabindex: "0" }),
					keymap.of([{ key: "Mod-s", run: () => (live.current.onSave?.(), true) }, ...defaultKeymap, ...historyKeymap, ...findKeys, indentWithTab]),
					lock.current.of([EditorState.readOnly.of(Boolean(readOnly)), EditorView.editable.of(!readOnly)]),
					EditorView.updateListener.of((u) => {
						if (!u.docChanged || loading.current || !live.current.onChange) return;
						shown.current = textWith(u.state.doc, lineBreak.current);
						live.current.onChange(shown.current);
					}),
				],
			}),
		});
		view.current = v;
		syncDraw.current = true;
		const onDomScroll = () => {
			if (restoreFrame.current !== undefined) return;
			pendingScroll.current = 0;
			live.current.onScroll?.(Math.round(v.scrollDOM.scrollTop));
		};
		v.scrollDOM.addEventListener("scroll", onDomScroll, { passive: true });
		if (pendingScroll.current > 0) {
			v.scrollDOM.scrollTop = pendingScroll.current;
			restoreScroll(v);
		}
		return () => {
			if (restoreFrame.current !== undefined) cancelAnimationFrame(restoreFrame.current);
			restoreFrame.current = undefined;
			v.scrollDOM.removeEventListener("scroll", onDomScroll);
			v.destroy();
			view.current = undefined;
			syncDraw.current = false;
		};
		// A new file is a new editor; what it shows of the old one is replaced below.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [file, Boolean(pretty)]);
	useEffect(() => {
		const v = view.current;
		// Don't rebuild a CodeMirror document on every keystroke just to compare it with itself.
		if (!v || text === shown.current) return;
		shown.current = text;
		lineBreak.current = lineBreakOf(text) ?? lineBreak.current;
		// The same lines with other line breaks are the same text: \r\n in a file is no change to put in.
		if (v.state.doc.eq(v.state.toText(text))) return;
		loading.current = true;
		try {
			v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
		} finally {
			loading.current = false;
		}
		restoreScroll(v);
	}, [text]);
	// After the text above is in place: the marks are for its lines.
	useEffect(() => {
		view.current?.dispatch({ effects: setMarks.of(marks ?? []) });
	}, [marks, file]);
	useEffect(() => {
		view.current?.dispatch({ effects: lock.current.reconfigure([EditorState.readOnly.of(Boolean(readOnly)), EditorView.editable.of(!readOnly)]) });
	}, [readOnly]);
	return (
		<>
			<div className="flex min-h-0 flex-1 overflow-hidden" data-pretty={pretty ? "" : undefined} ref={host} />
			{[...drawn].map(([at, what]) => createPortal(what, at, drawnKeys.current.get(at)))}
		</>
	);
}
