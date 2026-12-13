// The text editor of the side panel's Files view, of a skill, and of an agent's instruction files (AgentFiles.tsx):
// CodeMirror in pine's colors. A file of its own so that the panel and what the panel shows can both use it.
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { yaml } from "@codemirror/lang-yaml";
import { bracketMatching, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { useEffect, useRef } from "react";
import { lineBreakOf, textWith } from "./line-breaks.ts";

// The editor says what a token is and what it looks like. The colors are tokens of index.css
// (`--code-*`), so light and dark differ there and nowhere else.
const colors = HighlightStyle.define([
	{ tag: [t.comment], color: "var(--code-comment)", fontStyle: "italic" },
	{ tag: [t.meta], color: "var(--code-meta)", fontStyle: "var(--code-meta-style)" },
	{ tag: [t.keyword], color: "var(--code-keyword)" },
	{ tag: [t.definitionKeyword], color: "var(--code-definition)" },
	{ tag: [t.controlKeyword], color: "var(--code-control)" },
	{ tag: [t.moduleKeyword, t.modifier, t.operatorKeyword, t.self], color: "var(--code-modifier)" },
	{ tag: [t.string, t.special(t.string)], color: "var(--code-string)" },
	{ tag: [t.regexp, t.escape], color: "var(--code-regexp)" },
	{ tag: [t.number, t.atom, t.url, t.bool], color: "var(--code-literal)" },
	{ tag: [t.null], color: "var(--code-null)" },
	{ tag: [t.variableName, t.propertyName], color: "var(--code-name)" },
	{ tag: [t.attributeName], color: "var(--code-attribute)", fontStyle: "var(--code-attribute-style)" },
	{ tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--code-call)" },
	{ tag: [t.function(t.definition(t.variableName)), t.definition(t.function(t.propertyName)), t.className, t.definition(t.className)], color: "var(--code-function)" },
	{ tag: [t.typeName], color: "var(--code-type)" },
	{ tag: [t.namespace], color: "var(--code-namespace)" },
	{ tag: [t.tagName], color: "var(--code-tag)" },
	{ tag: [t.heading], color: "var(--code-heading)", fontWeight: "var(--font-weight-semibold)" },
	{ tag: [t.emphasis], color: "var(--code-emphasis)", fontStyle: "italic" },
	{ tag: [t.strong], color: "var(--code-emphasis)", fontWeight: "var(--font-weight-semibold)" },
	{ tag: [t.link], color: "var(--code-link)", textDecoration: "underline" },
	{ tag: [t.inserted], color: "var(--code-inserted)" },
	{ tag: [t.deleted, t.invalid], color: "var(--code-deleted)" },
	{ tag: [t.punctuation, t.bracket], color: "var(--code-punctuation)" },
	{ tag: [t.operator], color: "var(--code-operator)" },
]);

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

// Closing Find removes its buttons before Escape can reach the surrounding sheet or dialog.
// Keep the handled key here so it doesn't also dismiss the file.
const findKeys = searchKeymap.map((binding) => binding.key === "Escape" ? { ...binding, stopPropagation: true } : binding);

function language(file: string): Extension {
	const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
	if (["ts", "mts", "cts"].includes(ext)) return javascript({ typescript: true });
	if (ext === "tsx") return javascript({ typescript: true, jsx: true });
	if (["js", "mjs", "cjs", "jsx"].includes(ext)) return javascript({ jsx: true });
	if (["json", "jsonc"].includes(ext)) return json();
	if (["md", "markdown", "mdx"].includes(ext)) return markdown();
	if (["css", "scss"].includes(ext)) return css();
	if (["html", "htm", "vue", "svelte", "xml", "svg"].includes(ext)) return html();
	if (ext === "py") return python();
	if (ext === "rs") return rust();
	if (["yml", "yaml"].includes(ext)) return yaml();
	return [];
}

/** A text editor. `text` is what is on disk; what is typed is told with `onChange`, and ⌘S asks to save. */
export function Editor({ file, text, readOnly, scrollTop, onScroll, onChange, onSave }: { file: string; text: string; readOnly?: boolean; scrollTop?: number; onScroll?: (top: number) => void; onChange?: (text: string) => void; onSave?: () => void }) {
	const host = useRef<HTMLDivElement>(null);
	const view = useRef<EditorView>(undefined);
	const lock = useRef(new Compartment());
	const live = useRef({ onChange, onSave, onScroll });
	live.current = { onChange, onSave, onScroll };
	// The line break the file uses, which what is typed keeps (line-breaks.ts); and whether the text in the editor
	// is being replaced by the one it was handed, which is no edit of the owner's and is not told as one.
	const lineBreak = useRef<string>("\n");
	const loading = useRef(false);
	const shown = useRef(text);
	const pendingScroll = useRef(0);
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
		const v = new EditorView({
			parent: host.current!,
			state: EditorState.create({
				doc: text,
				extensions: [
					lineNumbers(),
					highlightActiveLineGutter(),
					highlightActiveLine(),
					history(),
					drawSelection(),
					indentOnInput(),
					bracketMatching(),
					highlightSelectionMatches(),
					search({ top: true }),
					look,
					syntaxHighlighting(colors),
					language(file),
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
		};
		// A new file is a new editor; what it shows of the old one is replaced below.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [file]);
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
	useEffect(() => {
		view.current?.dispatch({ effects: lock.current.reconfigure([EditorState.readOnly.of(Boolean(readOnly)), EditorView.editable.of(!readOnly)]) });
	}, [readOnly]);
	return <div className="flex min-h-0 flex-1 overflow-hidden" ref={host} />;
}
