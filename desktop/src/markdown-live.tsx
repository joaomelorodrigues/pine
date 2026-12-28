// Markdown that is changed as it is read (Editor.tsx, `pretty`): CodeMirror goes on holding the file's own text, and
// what is here only draws over it. Nothing is turned into another format and back, so a save writes what was typed
// and no other line of the file changes.
//
// Marks (`**`, `#`, a link's address) are hidden until the cursor is in what they belong to. A table, a picture or a
// diagram stays drawn as markdown.tsx draws it: Source is the only place that shows the plain text. A table's cells
// are typed in as they are drawn.
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { LanguageSupport, syntaxTree } from "@codemirror/language";
import { getSearchQuery, searchPanelOpen } from "@codemirror/search";
import { EditorSelection, EditorState, type Extension, Facet, Prec, type Range, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import type { ReactNode } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { cellFromDom, parseTable, tableCells, writeTable } from "@/lib/markdown-table";
import { isMermaidLanguage } from "@/lib/mermaid-safe";
import { language } from "./code-highlight.ts";

/** What the page does for the editor: draws React in a place of the text, and opens a link. */
export interface LiveHost {
	draw: (at: HTMLElement, what: ReactNode | undefined) => void;
	block: (text: string) => ReactNode;
	open: (url: string, outside: boolean) => void;
}
const host = Facet.define<LiveHost, LiveHost | undefined>({ combine: (all) => all[0] });

type SyntaxNode = ReturnType<typeof syntaxTree>["topNode"];

const isWeb = (url: string) => /^https?:\/\//i.test(url);

// ---- where the marks show ----------------------------------------------------------------------

const setFocused = StateEffect.define<boolean>();
const setHeld = StateEffect.define<boolean>();
interface Reveal {
	focused: boolean;
	/** While the mouse is down the marks stay as they are: text that moves under it would be selected by a mere click. */
	held: boolean;
	at: ReadonlyArray<{ from: number; to: number }>;
}
const reveal = StateField.define<Reveal>({
	create: () => ({ focused: false, held: false, at: [] }),
	update(was, tr) {
		let { focused, held } = was;
		for (const e of tr.effects) {
			if (e.is(setFocused)) focused = e.value;
			if (e.is(setHeld)) held = e.value;
		}
		if (focused === was.focused && held === was.held && !tr.docChanged && !tr.selection) return was;
		const at = held
			? tr.docChanged ? was.at.map((r) => ({ from: tr.changes.mapPos(r.from, -1), to: tr.changes.mapPos(r.to, 1) })) : was.at
			: focused ? tr.state.selection.ranges.map(({ from, to }) => ({ from, to })) : [];
		return { focused, held, at };
	},
});
const touched = (state: EditorState, from: number, to: number) => state.field(reveal).at.some((r) => r.from <= to && r.to >= from);

const holding = ViewPlugin.define((view) => {
	const up = () => view.state.field(reveal).held && view.dispatch({ effects: setHeld.of(false) });
	const { defaultView } = view.dom.ownerDocument;
	defaultView?.addEventListener("mouseup", up);
	defaultView?.addEventListener("blur", up);
	return { destroy: () => (defaultView?.removeEventListener("mouseup", up), defaultView?.removeEventListener("blur", up)) };
}, {
	eventHandlers: {
		mousedown(e, view) {
			if (e.button === 0) view.dispatch({ effects: setHeld.of(true) });
			return false;
		},
	},
});

// ---- the settings at the top of a file -----------------------------------------------------------

/** Where the YAML between two `---` at the top ends, or 0. Markdown itself would take it for a line and a heading. */
function frontmatterEnd(state: EditorState): number {
	const { doc } = state;
	if (doc.line(1).text.trimEnd() !== "---") return 0;
	for (let n = 2; n <= Math.min(doc.lines, 200); n++) if (/^(?:---|\.\.\.)\s*$/.test(doc.line(n).text)) return doc.line(n).to;
	return 0;
}

// ---- what is drawn whole -------------------------------------------------------------------------

/** Last measured height of a drawn block, so a later visit is not estimated short and the scroll does not jump. */
const blockHeights = new Map<string, number>();
function rememberHeight(text: string, height: number) {
	if (height < 1) return;
	blockHeights.set(text, height);
	if (blockHeights.size > 400) blockHeights.delete(blockHeights.keys().next().value!);
}
function guessHeight(text: string): number {
	const known = blockHeights.get(text);
	if (known) return known;
	const lines = text.split("\n").length;
	if (/!\[[^\]]*\]\(|<img\b/i.test(text)) return 320;
	if (/^\s*\|/.test(text)) return Math.max(88, lines * 36);
	if (/^```\s*mermaid\b/im.test(text)) return 240;
	return Math.max(48, lines * 28);
}
/** Hold the guessed height only while the block is empty or a picture has not come; then the real height is kept. */
function holdHeight(dom: HTMLElement, text: string) {
	const waiting = !dom.childElementCount || [...dom.querySelectorAll("img")].some((img) => !img.complete);
	dom.style.minHeight = waiting ? `${guessHeight(text)}px` : "";
}
function noteHeight(dom: HTMLElement, text: string, view: EditorView) {
	holdHeight(dom, text);
	const height = dom.getBoundingClientRect().height;
	if (height < 1) return;
	const was = blockHeights.get(text);
	rememberHeight(text, height);
	if (was !== height) view.requestMeasure();
}

class Block extends WidgetType {
	readonly text: string;
	constructor(text: string) {
		super();
		this.text = text;
	}
	eq(other: Block) {
		return other.text === this.text;
	}
	get estimatedHeight() {
		return guessHeight(this.text);
	}
	toDOM(view: EditorView) {
		const dom = document.createElement("div");
		dom.className = "cm-md-block";
		// Its height is known only once React has drawn it, or a picture has come.
		holdHeight(dom, this.text);
		const sized = new ResizeObserver(() => noteHeight(dom, this.text, view));
		sized.observe(dom);
		dom.addEventListener("load", (e) => {
			if (e.target instanceof HTMLImageElement) noteHeight(dom, this.text, view);
		}, true);
		watched.set(dom, sized);
		const drawn = new MutationObserver(() => {
			const at = tableRange(view, dom);
			armBlock(dom, view, at ? view.state.sliceDoc(at.from, at.to) : this.text);
			noteHeight(dom, this.text, view);
		});
		drawn.observe(dom, { childList: true, subtree: true });
		observed.set(dom, drawn);
		dom.addEventListener("mousedown", (e) => {
			if (e.button !== 0 || (e.target instanceof Element && e.target.closest("a, button, summary, video, audio, [role=link], [role=button], [role=slider], th, td"))) return;
			e.preventDefault();
		});
		const page = view.state.facet(host);
		page?.draw(dom, page.block(this.text));
		holdHeight(dom, this.text);
		drawnBy.set(dom, page);
		armBlock(dom, view, this.text);
		return dom;
	}
	updateDOM(dom: HTMLElement, view: EditorView) {
		const page = view.state.facet(host);
		const editing = document.activeElement instanceof Element && dom.contains(document.activeElement) && document.activeElement.closest("th, td");
		if (!editing) page?.draw(dom, page.block(this.text));
		holdHeight(dom, this.text);
		drawnBy.set(dom, page);
		armBlock(dom, view, this.text);
		return true;
	}
	ignoreEvent() {
		return true;
	}
	destroy(dom: HTMLElement) {
		gone(dom);
	}
}
const watched = new WeakMap<HTMLElement, ResizeObserver>();
const observed = new WeakMap<HTMLElement, MutationObserver>();
const drawnBy = new WeakMap<HTMLElement, LiveHost | undefined>();
function gone(dom: HTMLElement) {
	watched.get(dom)?.disconnect();
	observed.get(dom)?.disconnect();
	drawnBy.get(dom)?.draw(dom, undefined);
}

function tableRange(view: EditorView, dom: HTMLElement): { from: number; to: number } | undefined {
	const pos = view.posAtDOM(dom);
	for (let node = syntaxTree(view.state).topNode.firstChild; node; node = node.nextSibling) {
		if (node.name !== "Table") continue;
		const from = view.state.doc.lineAt(node.from).from;
		const to = view.state.doc.lineAt(node.to).to;
		if (pos >= from && pos <= to) return { from, to };
	}
}

function writeCell(view: EditorView, dom: HTMLElement, index: number, cell: HTMLTableCellElement) {
	clearFind(dom);
	const at = tableRange(view, dom);
	if (!at) return;
	const parsed = parseTable(view.state.sliceDoc(at.from, at.to));
	if (!parsed) return;
	const width = parsed.rows[0].length;
	const row = Math.floor(index / width);
	const col = index % width;
	if (!parsed.rows[row]) return;
	const next = cellFromDom(cell).trim();
	if (parsed.rows[row][col] === next) return;
	parsed.rows[row][col] = next;
	const insert = writeTable(parsed);
	const hadNl = view.state.sliceDoc(at.from, at.to).endsWith("\n");
	view.dispatch({ changes: { from: at.from, to: at.to, insert: hadNl ? `${insert}\n` : insert }, userEvent: "input" });
}

function moveCell(table: HTMLTableElement, from: HTMLTableCellElement, dRow: number, dCol: number) {
	const cells = tableCells(table);
	const width = table.rows[0]?.cells.length ?? 1;
	const i = cells.indexOf(from);
	if (i < 0) return;
	const row = Math.floor(i / width) + dRow;
	const col = (i % width) + dCol;
	const next = cells[row * width + col];
	if (!next) return;
	next.focus();
	const sel = window.getSelection();
	const range = document.createRange();
	range.selectNodeContents(next);
	range.collapse(dCol < 0 || dRow < 0);
	sel?.removeAllRanges();
	sel?.addRange(range);
}

function armBlock(dom: HTMLElement, view: EditorView, text: string) {
	const table = dom.querySelector("table");
	if (!table || table.dataset.live === "1" || !parseTable(text)) return;
	table.dataset.live = "1";
	for (const [index, cell] of tableCells(table).entries()) {
		cell.contentEditable = view.state.readOnly ? "false" : "true";
		cell.spellcheck = false;
		cell.addEventListener("mousedown", (e) => e.stopPropagation());
		cell.addEventListener("keydown", (e) => {
			if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
				e.preventDefault();
				e.stopPropagation();
				const range = document.createRange();
				range.selectNodeContents(cell);
				const sel = window.getSelection();
				sel?.removeAllRanges();
				sel?.addRange(range);
				return;
			}
			if (e.metaKey || e.ctrlKey) return;
			e.stopPropagation();
			if (e.key === "Tab") {
				e.preventDefault();
				moveCell(table, cell, 0, e.shiftKey ? -1 : 1);
			} else if (e.key === "Enter") {
				e.preventDefault();
				moveCell(table, cell, e.shiftKey ? -1 : 1, 0);
			} else if (e.key === "Escape") {
				cell.blur();
				view.focus();
			}
		});
		cell.addEventListener("input", () => writeCell(view, dom, index, cell));
	}
}

function clearFind(dom: HTMLElement) {
	for (const mark of [...dom.querySelectorAll("mark.cm-searchMatch")]) {
		const parent = mark.parentNode;
		if (!parent) continue;
		while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
		parent.removeChild(mark);
		parent.normalize();
	}
}

function highlightBlock(dom: HTMLElement, view: EditorView) {
	if (document.activeElement instanceof Element && dom.contains(document.activeElement) && document.activeElement.closest("th, td")) return;
	clearFind(dom);
	if (!searchPanelOpen(view.state)) return;
	const query = getSearchQuery(view.state);
	if (!query.valid || !query.search) return;
	const needle = query.caseSensitive ? query.search : query.search.toLowerCase();
	const selected = view.state.selection.main;
	const range = tableRange(view, dom);
	const walk = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
	const nodes: Text[] = [];
	for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n instanceof Text && n.textContent) nodes.push(n);
	for (const node of nodes) {
		const text = node.textContent ?? "";
		const hay = query.caseSensitive ? text : text.toLowerCase();
		let at = 0;
		const hits: Array<{ from: number; to: number }> = [];
		while (at <= hay.length - needle.length) {
			const found = hay.indexOf(needle, at);
			if (found < 0) break;
			hits.push({ from: found, to: found + needle.length });
			at = found + Math.max(needle.length, 1);
		}
		if (!hits.length || !node.parentNode) continue;
		const frag = document.createDocumentFragment();
		let last = 0;
		for (const hit of hits) {
			if (hit.from > last) frag.append(text.slice(last, hit.from));
			const mark = document.createElement("mark");
			mark.className = "cm-searchMatch";
			if (range && selected.from >= range.from && selected.to <= range.to && selected.from !== selected.to) mark.classList.add("cm-searchMatch-selected");
			mark.textContent = text.slice(hit.from, hit.to);
			frag.append(mark);
			last = hit.to;
		}
		if (last < text.length) frag.append(text.slice(last));
		node.parentNode.replaceChild(frag, node);
	}
}

function highlightBlocks(view: EditorView) {
	for (const dom of view.dom.querySelectorAll<HTMLElement>(".cm-md-block")) highlightBlock(dom, view);
}

/** A paragraph of pictures alone (one, or a row of badges), each perhaps in a link. */
function onlyPictures(state: EditorState, node: SyntaxNode): boolean {
	let at = node.from;
	let some = false;
	for (let child = node.firstChild; child; child = child.nextSibling) {
		if (child.name !== "Image" && !(child.name === "Link" && child.getChild("Image"))) return false;
		if (state.sliceDoc(at, child.from).trim()) return false;
		some = true;
		at = child.to;
	}
	return some && !state.sliceDoc(at, node.to).trim();
}

/** HTML that is whole by itself. One tag of a pair would be drawn without what it holds. */
function wholeHtml(text: string): boolean {
	const tag = /^\s*<([a-z][\w-]*)/i.exec(text)?.[1];
	if (!tag) return false;
	if (/^(?:img|br|hr)$/i.test(tag)) return true;
	return (text.match(new RegExp(`<${tag}\\b`, "gi")) ?? []).length === (text.match(new RegExp(`</${tag}\\s*>`, "gi")) ?? []).length;
}

function drawnWhole(state: EditorState, node: SyntaxNode): boolean {
	if (node.name === "Table") return true;
	if (node.name === "Paragraph") return onlyPictures(state, node);
	if (node.name === "HTMLBlock") return wholeHtml(state.sliceDoc(node.from, node.to));
	if (node.name !== "FencedCode") return false;
	const info = node.getChild("CodeInfo");
	return Boolean(info && node.getChildren("CodeMark").length > 1 && isMermaidLanguage(state.sliceDoc(info.from, info.to).trim().split(/\s/)[0]));
}

function drawBlocks(state: EditorState): DecorationSet {
	const ranges: Range<Decoration>[] = [];
	const skip = frontmatterEnd(state);
	for (let node = syntaxTree(state).topNode.firstChild; node; node = node.nextSibling) {
		if (node.from < skip || !drawnWhole(state, node)) continue;
		const from = state.doc.lineAt(node.from).from;
		const to = state.doc.lineAt(node.to).to;
		ranges.push(Decoration.replace({ widget: new Block(state.sliceDoc(from, to)), block: true }).range(from, to));
	}
	return Decoration.set(ranges, true);
}
// A block of several lines may only be replaced from the state, not from a view plugin.
const blocks = StateField.define<DecorationSet>({
	create: drawBlocks,
	update: (was, tr) => (tr.docChanged || tr.state.field(reveal) !== tr.startState.field(reveal) || syntaxTree(tr.state) !== syntaxTree(tr.startState) ? drawBlocks(tr.state) : was),
	provide: (field) => EditorView.decorations.from(field),
});

/** The keys that go up and down step over what is drawn whole, or into a table's first or last cell. */
function into(view: EditorView, forward: boolean): boolean {
	const { main, ranges } = view.state.selection;
	if (ranges.length > 1 || !main.empty) return false;
	const next = view.moveVertically(main, forward).head;
	let at: { from: number; to: number } | undefined;
	view.state.field(blocks).between(Math.min(main.head, next), Math.max(main.head, next), (from, to) => {
		if (forward ? from > main.head : to < main.head) {
			if (!at || (forward ? from < at.from : to > at.to)) at = { from, to };
		}
	});
	if (!at) return false;
	const block = view.domAtPos(at.from).node;
	const host = block instanceof Element ? block.closest(".cm-md-block") ?? block.querySelector(".cm-md-block") : undefined;
	const table = host instanceof HTMLElement ? host.querySelector("table") : undefined;
	if (table) {
		const cells = tableCells(table);
		const cell = forward ? cells[0] : cells[cells.length - 1];
		cell?.focus();
		return true;
	}
	const after = forward ? at.to : Math.max(0, at.from - 1);
	view.dispatch({ selection: { anchor: after }, scrollIntoView: true, userEvent: "select" });
	return true;
}

// ---- before an item's words ----------------------------------------------------------------------

/** Where the words of a list item or a quote begin, after what is drawn as its bullet, number, box or bar. */
function wordsFrom(state: EditorState, at: number): number {
	const line = state.doc.lineAt(at);
	const lead = /^(?:\s*>)*\s*(?:(?:[-*+]|\d+[.)])[ \t](?:\[[ xX]\] )?)?/.exec(line.text)?.[0] ?? "";
	const mark = lead.search(/\S/);
	if (mark < 0 || !/^(?:ListMark|QuoteMark)$/.test(syntaxTree(state).resolveInner(line.from + mark, 1).name)) return line.from;
	return line.from + lead.length;
}
/** The cursor doesn't stand before a bullet: what is typed or deleted there would be the line's and not the item's. */
const afterMarkers = EditorState.transactionFilter.of((tr) => {
	if (!tr.selection || tr.docChanged || tr.selection.ranges.length > 1 || !tr.selection.main.empty) return tr;
	const { head } = tr.selection.main;
	const words = wordsFrom(tr.startState, head);
	if (head >= words) return tr;
	// To the left of the words is the end of the line above.
	const back = tr.startState.selection.main.empty && tr.startState.selection.main.head === words && tr.isUserEvent("select") && head > 0;
	return [tr, { selection: EditorSelection.cursor(back ? tr.startState.doc.lineAt(head).from - 1 : words), sequential: true }];
});

// ---- what is drawn in the line -------------------------------------------------------------------

class Bullet extends WidgetType {
	eq() {
		return true;
	}
	toDOM() {
		const dom = document.createElement("span");
		dom.className = "cm-md-marker cm-md-bullet";
		dom.textContent = "•";
		return dom;
	}
}

class Task extends WidgetType {
	readonly done: boolean;
	constructor(done: boolean) {
		super();
		this.done = done;
	}
	eq(other: Task) {
		return other.done === this.done;
	}
	toDOM(view: EditorView) {
		const dom = document.createElement("span");
		dom.className = "cm-md-marker cm-md-task";
		const toggle = () => {
			const line = view.state.doc.lineAt(view.posAtDOM(dom));
			const box = /\[[ xX]\]/.exec(line.text);
			if (box) view.dispatch({ changes: { from: line.from + box.index + 1, to: line.from + box.index + 2, insert: this.done ? " " : "x" }, userEvent: "input" });
		};
		const page = view.state.facet(host);
		page?.draw(dom, <Checkbox checked={this.done} aria-label={this.done ? "Done" : "To do"} onCheckedChange={toggle} />);
		drawnBy.set(dom, page);
		return dom;
	}
	destroy(dom: HTMLElement) {
		gone(dom);
	}
}

/** Opens a link: a click on its words puts the cursor there, as everywhere in the text. */
class OpenLink extends WidgetType {
	readonly url: string;
	constructor(url: string) {
		super();
		this.url = url;
	}
	eq(other: OpenLink) {
		return other.url === this.url;
	}
	toDOM(view: EditorView) {
		// Not a button element: a line may break beside one, and leave the full stop after a link alone on the next.
		const dom = document.createElement("span");
		dom.setAttribute("role", "button");
		dom.className = "cm-md-open";
		dom.textContent = "↗";
		dom.title = this.url;
		dom.setAttribute("aria-label", `Open ${this.url}`);
		dom.addEventListener("mousedown", (e) => e.preventDefault());
		dom.addEventListener("click", (e) => view.state.facet(host)?.open(this.url, e.metaKey || e.ctrlKey || e.altKey));
		return dom;
	}
}

class Label extends WidgetType {
	readonly text: string;
	constructor(text: string) {
		super();
		this.text = text;
	}
	eq(other: Label) {
		return other.text === this.text;
	}
	toDOM() {
		const dom = document.createElement("span");
		dom.className = "cm-md-label";
		dom.textContent = this.text;
		return dom;
	}
	ignoreEvent() {
		return false;
	}
}

const HIDE = Decoration.replace({});
const INLINE: Record<string, Decoration> = {
	InlineCode: Decoration.mark({ class: "cm-md-code" }),
	Strikethrough: Decoration.mark({ class: "cm-md-strike" }),
};
const NUMBER = Decoration.mark({ class: "cm-md-marker cm-md-number" });

interface LineLook {
	classes: Set<string>;
	/** How many lists deep the line is. */
	list: number;
	quote: number;
}

function drawLines(view: EditorView): { all: DecorationSet; atomic: DecorationSet } {
	const { state } = view;
	const { doc } = state;
	const ranges: Range<Decoration>[] = [];
	const atomic: Range<Decoration>[] = [];
	const lines = new Map<number, LineLook>();
	const look = (from: number) => {
		let line = lines.get(from);
		if (!line) lines.set(from, (line = { classes: new Set(), list: 0, quote: 0 }));
		return line;
	};
	const top = frontmatterEnd(state);
	const seen = new Set<string>();
	for (const part of view.visibleRanges) {
		const eachLine = (node: { from: number; to: number }, draw: (line: LineLook, from: number, to: number) => void) => {
			for (let at = Math.max(node.from, part.from); at <= Math.min(node.to, part.to); ) {
				const line = doc.lineAt(at);
				draw(look(line.from), line.from, line.to);
				at = line.to + 1;
			}
		};
		const hide = (from: number, to: number) => {
			if (to > from && doc.lineAt(from).to >= to) ranges.push(HIDE.range(from, to));
		};
		if (top && part.from <= top) {
			const open = touched(state, 0, top);
			eachLine({ from: 0, to: top }, (line, from, to) => {
				line.classes.add("cm-md-pre");
				if (from !== 0 && to !== top) return;
				line.classes.add(from === 0 ? "cm-md-pre-first" : "cm-md-pre-last");
				if (!open && !seen.has(`top@${from}`)) hide(from, to);
				seen.add(`top@${from}`);
			});
		}
		const enter = (ref: Pick<SyntaxNode, "name" | "from" | "to" | "node">): boolean | void => {
			const { name, from, to } = ref;
			if (name === "Document") return;
			if (to <= top) return false;
			// Two visible parts can hold the same node (a long line is split): it is drawn once, its lines for each part.
			const key = `${name}:${from}:${to}`;
			const first = !seen.has(key);
			seen.add(key);
			const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
			if (heading) {
				eachLine(ref, (line) => line.classes.add("cm-md-heading").add(`cm-md-h${heading[1]}`));
				if (!first || touched(state, from, to)) return;
				for (const mark of ref.node.getChildren("HeaderMark")) {
					if (mark.from === from) hide(from, Math.min(to, mark.to + (/^[ \t]*/.exec(state.sliceDoc(mark.to, to))?.[0].length ?? 0)));
					else hide(mark.from, mark.to);
				}
				return;
			}
			switch (name) {
				case "BulletList":
				case "OrderedList":
					// Of lines that are split between two parts only the first counts.
					eachLine(ref, (line, at) => {
						if (seen.has(`${key}@${at}`)) return;
						seen.add(`${key}@${at}`);
						line.list++;
					});
					return;
				case "Blockquote":
					eachLine(ref, (line, at) => {
						if (seen.has(`${key}@${at}`)) return;
						seen.add(`${key}@${at}`);
						line.quote++;
					});
					return;
			}
			if (name === "FencedCode" || name === "CodeBlock") {
				eachLine(ref, (line) => line.classes.add("cm-md-pre"));
				if (name === "CodeBlock" || !first) return;
				const open = touched(state, doc.lineAt(from).from, to);
				const marks = ref.node.getChildren("CodeMark");
				const start = doc.lineAt(from);
				look(start.from).classes.add("cm-md-pre-first");
				const end = marks.length > 1 ? doc.lineAt(marks[marks.length - 1].from) : undefined;
				if (end) look(end.from).classes.add("cm-md-pre-last");
				if (open) return;
				ranges.push(Decoration.replace({ widget: new Label(state.sliceDoc(marks[0]?.to ?? from, start.to).trim()) }).range(from, start.to));
				if (end) hide(marks[marks.length - 1].from, marks[marks.length - 1].to);
				return;
			}
			if (!first) return;
			switch (name) {
				case "ListMark": {
					const line = doc.lineAt(from);
					const after = state.sliceDoc(to, to + 1);
					// A lone "-" may be the start of anything.
					if (after !== " " && after !== "\t") return;
					look(line.from).classes.add("cm-md-item");
					const lead = /^\s*$/.test(state.sliceDoc(line.from, from)) ? line.from : from;
					const task = ref.node.nextSibling?.name === "Task" ? ref.node.nextSibling.getChild("TaskMarker") : undefined;
					const end = task ? Math.min(task.to + 1, line.to) : to + 1;
					if (task || ref.node.parent?.parent?.name === "BulletList") {
						const range = Decoration.replace({ widget: task ? new Task(/x/i.test(state.sliceDoc(task.from, task.to))) : new Bullet() }).range(lead, end);
						ranges.push(range);
						atomic.push(range);
					} else {
						hide(lead, from);
						ranges.push(NUMBER.range(from, end));
					}
					return;
				}
				case "QuoteMark": {
					const end = to + (state.sliceDoc(to, to + 1) === " " ? 1 : 0);
					ranges.push(HIDE.range(from, end));
					atomic.push(HIDE.range(from, end));
					return;
				}
				case "HorizontalRule":
					if (!touched(state, from, to)) {
						look(doc.lineAt(from).from).classes.add("cm-md-rule");
						hide(from, to);
					}
					return;
				case "Emphasis":
				case "StrongEmphasis":
				case "Strikethrough":
				case "InlineCode":
					if (INLINE[name]) ranges.push(INLINE[name].range(from, to));
					if (!touched(state, from, to)) for (const mark of [ref.node.firstChild, ref.node.lastChild]) if (mark?.name.endsWith("Mark")) hide(mark.from, mark.to);
					return;
				case "Escape":
					if (!touched(state, from, to)) hide(from, from + 1);
					return;
				case "Link": {
					const url = ref.node.getChild("URL");
					// `[words]` alone is a link only if the file says elsewhere where to.
					if (!url) return;
					const marks = ref.node.getChildren("LinkMark");
					const close = marks.find((mark) => mark.from > from && state.sliceDoc(mark.from, mark.to) === "]");
					if (!close) return;
					const address = state.sliceDoc(url.from, url.to).replace(/^<|>$/g, "");
					if (close.from > from + 1) ranges.push(Decoration.mark({ class: "cm-md-link", attributes: { title: address, ...(isWeb(address) ? { "data-address": address } : {}) } }).range(from + 1, close.from));
					if (!touched(state, from, to)) {
						hide(from, from + 1);
						hide(close.from, to);
					}
					if (isWeb(address)) ranges.push(Decoration.widget({ widget: new OpenLink(address), side: 1 }).range(to));
					return;
				}
				case "Autolink":
					if (!touched(state, from, to)) for (const mark of ref.node.getChildren("LinkMark")) hide(mark.from, mark.to);
					return;
				case "URL": {
					if (/^(?:Link|Image|LinkReference)$/.test(ref.node.parent?.name ?? "")) return;
					const address = state.sliceDoc(from, to);
					ranges.push(Decoration.mark({ class: "cm-md-link", attributes: isWeb(address) ? { "data-address": address } : {} }).range(from, to));
					if (isWeb(address)) ranges.push(Decoration.widget({ widget: new OpenLink(address), side: 1 }).range(to));
				}
			}
		};
		syntaxTree(state).iterate({ from: part.from, to: part.to, enter });
	}
	for (const [from, { classes, list, quote }] of lines) {
		// The space that puts a line under its item is drawn as the item's inset.
		if (list && !classes.has("cm-md-item") && !classes.has("cm-md-pre")) {
			const lead = /^\s+(?=\S)/.exec(doc.lineAt(from).text)?.[0].length ?? 0;
			if (lead) {
				ranges.push(HIDE.range(from, from + lead));
				atomic.push(HIDE.range(from, from + lead));
			}
		}
		if (quote) classes.add("cm-md-quote");
		const inset = (list + quote) * 1.5;
		ranges.push(Decoration.line({ class: [...classes].join(" "), attributes: inset ? { style: `--md-inset:${inset}rem` } : {} }).range(from));
	}
	return { all: Decoration.set(ranges, true), atomic: Decoration.set(atomic, true) };
}

const drawing = ViewPlugin.fromClass(
	class {
		drawn: ReturnType<typeof drawLines>;
		constructor(view: EditorView) {
			this.drawn = drawLines(view);
		}
		update(u: ViewUpdate) {
			if (u.docChanged || u.viewportChanged || u.state.field(reveal) !== u.startState.field(reveal) || syntaxTree(u.state) !== syntaxTree(u.startState)) this.drawn = drawLines(u.view);
			if (searchPanelOpen(u.state) && (u.docChanged || u.selectionSet || u.viewportChanged || !searchPanelOpen(u.startState) || getSearchQuery(u.state) !== getSearchQuery(u.startState))) highlightBlocks(u.view);
			else if (!searchPanelOpen(u.state) && searchPanelOpen(u.startState)) highlightBlocks(u.view);
		}
	},
	{
		decorations: (plugin) => plugin.drawn.all,
		provide: (plugin) => EditorView.atomicRanges.of((view) => view.plugin(plugin)?.drawn.atomic ?? Decoration.none),
	},
);

// ---- how it looks --------------------------------------------------------------------------------

// The measures of markdown.tsx, so that a file reads the same where it is changed as where it is only shown. A line
// has no margin in CodeMirror (it would be left out of its height): the room is padding. An empty line of the file is
// itself part of the room above a heading. What lies behind a line lets the selection, drawn under it, show through.
const mono = { fontFamily: "var(--font-mono)", fontSize: "var(--text-sm)", lineHeight: "1.625" };
const look = EditorView.theme({
	"&": { color: "var(--foreground)" },
	".cm-scroller": { fontFamily: "var(--font-sans)", fontSize: "var(--text-read)", lineHeight: "var(--text-read--line-height)" },
	".cm-content": { boxSizing: "border-box", maxWidth: "48rem", minWidth: "0", margin: "0 auto", padding: "1rem 1.25rem", overflowWrap: "anywhere" },
	".cm-line": { padding: "0 0 0 var(--md-inset, 0rem)" },
	".cm-line:not(.cm-md-pre, .cm-md-heading, .cm-md-rule)": { maxWidth: "calc(65ch + var(--md-inset, 0rem))" },
	".cm-md-heading": { fontWeight: "var(--font-weight-semibold)", letterSpacing: "var(--tracking-tight)" },
	".cm-md-h1": { paddingTop: "0.75rem", fontSize: "var(--text-2xl)", lineHeight: "1.25" },
	".cm-md-h2": { paddingTop: "0.75rem", paddingBottom: "0.5rem", borderBottom: "1px solid var(--border)", fontSize: "var(--text-xl)", lineHeight: "1.25" },
	".cm-md-h3": { paddingTop: "0.5rem", fontSize: "var(--text-lg)", lineHeight: "1.375" },
	".cm-md-h4, .cm-md-h5, .cm-md-h6": { letterSpacing: "normal" },
	".cm-md-h5, .cm-md-h6": { fontWeight: "var(--font-weight-medium)" },
	".cm-md-h6": { color: "var(--muted-foreground)" },
	".cm-line.cm-md-heading:first-child": { paddingTop: "0" },
	".cm-md-item": { paddingTop: "0.25rem" },
	".cm-md-marker": { display: "inline-block", boxSizing: "border-box", minWidth: "1.5rem", marginLeft: "-1.5rem", textIndent: "0" },
	".cm-md-bullet": { paddingLeft: "0.5rem" },
	".cm-md-task": { height: "1lh", verticalAlign: "top" },
	".cm-md-task > *": { marginTop: "calc((1lh - 1rem) / 2)" },
	".cm-md-quote": { color: "color-mix(in oklab, var(--foreground) 85%, transparent)", boxShadow: "inset 2px 0 0 var(--border)" },
	".cm-line.cm-md-pre": { ...mono, marginLeft: "var(--md-inset, 0rem)", padding: "0 0.75rem", backgroundColor: "color-mix(in oklab, var(--foreground) 5%, transparent)", color: "var(--code-text)" },
	".cm-md-pre-first": { borderRadius: "var(--radius) var(--radius) 0 0" },
	".cm-md-pre-last": { borderRadius: "0 0 var(--radius) var(--radius)" },
	".cm-md-label": { fontFamily: "var(--font-sans)", fontSize: "var(--text-xs)", color: "var(--muted-foreground)" },
	".cm-md-code": { padding: "0.1em 0.3em", border: "1px solid var(--border)", borderRadius: "0.3em", backgroundColor: "color-mix(in oklab, var(--foreground) 5%, transparent)", fontFamily: "var(--font-mono)", fontSize: "0.86em" },
	".cm-md-strike": { textDecoration: "line-through" },
	".cm-md-link": { color: "var(--primary)", textDecoration: "underline", textDecorationColor: "color-mix(in oklab, var(--primary) 40%, transparent)", textUnderlineOffset: "2px" },
	".cm-md-open": { padding: "0 0.25rem", borderRadius: "var(--radius-sm)", color: "var(--muted-foreground)", fontSize: "0.8em", cursor: "pointer" },
	".cm-md-open:hover": { color: "var(--foreground)" },
	".cm-md-rule": { backgroundImage: "linear-gradient(var(--border), var(--border))", backgroundSize: "100% 1px", backgroundPosition: "center", backgroundRepeat: "no-repeat" },
	".cm-md-block": { padding: "0.25rem 0", cursor: "text", whiteSpace: "normal" },
	".cm-md-block :is(th, td)": { outline: "none" },
	".cm-md-block :is(th, td):focus": { outline: "1px solid var(--ring)", outlineOffset: "-1px" },
	".cm-md-block mark.cm-searchMatch": { backgroundColor: "var(--code-match)", outline: "1px solid var(--code-match-line)", color: "inherit" },
});

const NAMES: Record<string, string> = { javascript: "js", typescript: "ts", python: "py", rust: "rs" };

/** The file's text drawn as Markdown, for a `.md` that is changed in the app. */
export function markdownLive(page: LiveHost): Extension {
	return [
		markdown({
			base: markdownLanguage,
			codeLanguages: (info) => {
				const name = info.trim().split(/\s/)[0].toLowerCase();
				const found = isMermaidLanguage(name) ? undefined : language(`x.${NAMES[name] ?? name}`);
				return found instanceof LanguageSupport ? found.language : null;
			},
		}),
		host.of(page),
		reveal,
		EditorView.focusChangeEffect.of((_, focused) => setFocused.of(focused)),
		holding,
		blocks,
		drawing,
		afterMarkers,
		Prec.high(keymap.of([{ key: "ArrowDown", run: (view) => into(view, true) }, { key: "ArrowUp", run: (view) => into(view, false) }])),
		look,
		EditorView.domEventHandlers({
			click(e, view) {
				if (!(e.metaKey || e.ctrlKey) || !(e.target instanceof Element)) return false;
				const url = e.target.closest<HTMLElement>("[data-address]")?.dataset.address;
				if (!url) return false;
				view.state.facet(host)?.open(url, false);
				return true;
			},
			keyup(_e, view) {
				highlightBlocks(view);
				return false;
			},
		}),
	];
}
