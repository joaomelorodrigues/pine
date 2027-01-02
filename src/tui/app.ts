import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	CombinedAutocompleteProvider,
	type Component,
	Container,
	Editor,
	isKeyRelease,
	isKeyRepeat,
	matchesKey,
	type OverlayHandle,
	fuzzyFilter,
	getCapabilities,
	HStack,
	hyperlink,
	ScrollView,
	setCapabilities,
	sliceByColumn,
	type AutocompleteItem,
	type AutocompleteProvider,
	type SelectItem,
	SelectList,
	type SlashCommand,
	Spacer,
	stripTerminalSequences,
	type Terminal,
	Text,
	truncateToWidth,
	TuiAltScreen,
	visibleWidth,
	VStack,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { TranscriptEntry } from "../types.ts";
import type { AskedQuestion, CostUse, PineEvent, Task } from "../types.ts";
import { TOOL_CALLS, type ToolCalls } from "../config.ts";
import { activeSkillsFor, isSkillInvocation, isSkillSubmenu, searchSkillsForSlash, skillCommandEntry, type SkillEntry, slashTokenAt, suggestSkills } from "../skill-suggest.ts";
import { silent } from "../silent.ts";
import { aggregateSpeed, conversationTitle, errText, expandHome, formatCost, openInSystem, promptTopic, safeName, type Speed, speedOf, speedText, unfolded } from "../util.ts";
import { Listening, type VoiceTools, voiceTools } from "./voice.ts";
import type { AgentInfo, Client, Conversation, GoalInfo, SwarmInfo } from "./client.ts";
import { CodePane, PANE_VIEWS, type PaneView } from "./code-pane.ts";
import { redoText, undoText } from "./undo.ts";
import { formatLateScheduleNotification, lateSchedule } from "../notifications.ts";
import { isAudioFile, isImageFile, isVideoFile, mimeOf, Picture, picturesAsText, picturesIn, prepare, prepareSound, prepareVideo, Slot, Sound, type SoundPlayer, soundPlayer, stopSounds, stopVideos, Video } from "./picture.ts";
import { asText } from "./text.ts";
import { Answer, c, editorTheme, selectTheme, SPINNER, tilde } from "./theme.ts";
import { welcome } from "./welcome.ts";

interface Tab {
	id: number;
	/** "task" shows the work of one sub-agent or delegated task; it takes no messages. */
	kind: "chat" | "events" | "task";
	agent: string;
	session: string;
	/** The folder of the owner's that this conversation works in, if one was opened for it. */
	folder?: string;
	/** The model chosen for this conversation alone, if any (otherwise the agent's default). */
	model?: string;
	/** The reasoning level chosen for this conversation alone, if any (otherwise the agent's default). */
	reasoning?: string;
	/** The mode chosen for this conversation alone, if any (otherwise the agent's default). */
	mode?: AgentInfo["mode"];
	/** The worktree it works in, if it has one: its branch and what it was made from. */
	worktree?: { branch: string; base: string };
	/** The goal set for this conversation with /goal, as the daemon last reported it. */
	goal?: GoalInfo;
	/** The swarm started in this conversation with /swarm, as the daemon last reported it. */
	swarm?: SwarmInfo;
	/** For a task tab: the task it shows, and how deep that task sits under its conversation. */
	task?: number;
	baseDepth: number;
	/** Only live children need call IDs. The agent picker also shows the last eight rows. */
	children: Map<number, { row: ChildRow; calls: Set<string>; parent?: number; speed?: Speed }>;
	recentChildren: ChildRow[];
	doc: Doc;
	scroll: ScrollView;
	layout: VStack;
	/** Top-level tasks shown in this tab, and the ones still running. */
	roots: Set<number>;
	running: Set<number>;
	/** Tasks of this tab waiting in a daemon limiter queue for a free model slot, by task id. */
	queued: Map<number, { task: number; position: number; waiting: number; active: number; max: number; model?: string; since: number }>;
	/** Prompts sent from here whose task has not reported in yet. */
	awaiting: string[];
	/** The assistant message currently being streamed, per task. */
	blocks: Map<number, { md: Answer; text: string }>;
	/** In-flight `/btw` side questions currently streaming in this tab, by btw id. */
	btws: Map<string, { md: Answer; text: string }>;
	/** What a task's model is thinking right now, per task. */
	thoughts: Map<number, Thought>;
	/** The thought that has just ended, by task: the model call it is part of says how fast it went when the call ends. */
	thought?: { task: number; block: Thought };
	/** How fast the last model call of this conversation went. */
	speed?: Speed;
	tools: Map<string, { line: Text; label: string; part?: WorkPart }>;
	/** What the agent does in the turn that is going on: the block that its next tool call or thought is added to. */
	work?: Work;
	/** What a task wrote last. If it goes on working after it, that was not its answer. */
	said?: { task: number; block: { md: Answer; text: string } };
	/** Text of the message a task streamed last, so a finished task's answer is not shown twice. */
	streamed: Map<number, string>;
	approvals: Map<string, { card: Text; req: any }>;
	/**
	 * The questions of the conversation's latest turn, while the owner has written nothing since it
	 * began: the turn, and each question with its block in the conversation. What a digit sends goes by it.
	 */
	asks?: { task: number; questions: Array<{ q: AskedQuestion; n: number; block: Text }> };
	unread: boolean;
	startedAt: number;
	toolCalls: number;
	tokens: { input: number; output: number; cached: number };
	thinking: boolean;
	lines: string[];
	log?: Text;
	/** How full the conversation's context window is, in percent, once known. */
	context?: number;
	/** Reported session cost, when the model or ACP program supplies one. */
	cost?: CostUse;
	/** Share of the last task's input that came from the model server's prompt cache, in percent. */
	cacheShare?: number;
	/** Files waiting to go out with the next message. */
	attachments: Array<{ path: string; name: string; size: number }>;
	/** The "bypass is paused here" note was shown already. */
	pauseNoted: boolean;
	/** The agent's last answer as it wrote it, for /copy. */
	lastAnswer?: string;
	/** The agent's list of steps as it is shown: the block, the task that wrote it, and the steps. */
	todo?: { block: Text; task: number; items: Array<{ text: string; status: string }> };
	/** What the conversation's commands left running, as the daemon last said, and when it said so. */
	left?: { at: number; list: Array<{ command: string; seconds: number; background?: boolean }> };
	/** Keep polling for a few seconds after a turn ends, in case a leftover process finishes starting or its shell finishes exiting. */
	programsWatchUntil?: number;
	pollingPrograms?: boolean;
	/** Files of the conversation's folder that the "@" list offered here: what a mention in a message is checked against. */
	files: Set<string>;
	/** When esc last stopped something here, how many typed messages were waiting then, and the tasks they became. */
	stopped?: { at: number; waiting: number; spared: Set<number> };
}

/** Below this many columns the code pane takes the whole width instead of half of it. */
const SIDE_BY_SIDE = 100;

const RULE = Array.from({ length: 400 }, () => c.gray("│"));

/** What a tab keeps of a conversation's worktree. */
const brief = (w: { branch: string; base: string } | null | undefined) => (w ? { branch: w.branch, base: w.base } : undefined);
/** "--worktree" (or "-w") among a command's words, and the rest. */
const worktreeFlag = (args: string) => {
	const words = args.trim().split(/\s+/).filter(Boolean);
	const flag = words.some((w) => w === "--worktree" || w === "-w");
	return { flag, rest: words.filter((w) => w !== "--worktree" && w !== "-w").join(" ") };
};

/** The library's name for "this component lays out children". */
const LAYOUT = Symbol.for("@earendil-works/pi-tui/layout-node");

/**
 * A conversation with the code pane beside it. The pane gets half the width (the library's own
 * sharing of free room is not an even split), or all of it where two halves would be too narrow.
 */
class Split extends HStack {
	private side: Component;
	private columns: () => number;
	constructor(main: Component, rule: Component, side: Component, open: () => boolean, columns: () => number) {
		super([
			{ component: main, basis: 0, grow: 1, shrink: 1, minSize: 1, visible: (v) => !(open() && v.width < SIDE_BY_SIDE) },
			{ component: rule, basis: 1, grow: 0, shrink: 0, visible: (v) => open() && v.width >= SIDE_BY_SIDE },
			{ component: side, basis: 0, grow: 1, shrink: 1, minSize: 1, visible: () => open() },
		]);
		this.side = side;
		this.columns = columns;
	}
	[LAYOUT](): any {
		const node = (HStack.prototype as any)[LAYOUT].call(this);
		const width = this.columns();
		if (width < SIDE_BY_SIDE) return node;
		const side = Math.max(44, Math.min(96, Math.floor(width / 2)));
		return { ...node, entries: node.entries.map((e: any) => (e.component === this.side ? { ...e, basis: side, grow: 0, shrink: 0 } : e)) };
	}
}

/**
 * What a conversation shows. A real picture can only be drawn at the left edge of a full line;
 * with a pane beside the conversation it would lie across that pane, so pictures are drawn as
 * text for as long as the pane is there.
 */
class Doc extends Container {
	asText: () => boolean = () => false;
	/** The width it was last drawn at, for working out where something lies in it. */
	width = 80;
	override clear(): void {
		for (const child of this.children) if (child instanceof Slot) child.close();
		super.clear();
	}
	override render(width: number): readonly string[] {
		this.width = width;
		const lines = super.render(width);
		return this.asText() ? picturesAsText(lines, () => true) : lines;
	}
}

/** A stretch of one screen line that reacts to a click. Columns are zero-based, `to` is exclusive. */
interface Hit {
	from: number;
	to: number;
	run(): void;
}

/** A one-line (or few-line) piece of chrome whose first line has clickable stretches. */
function clickable(render: (width: number) => string[], hits: () => Hit[], row = 0): Component {
	return {
		invalidate() {},
		render,
		handleMouse(e) {
			if (e.y !== row || e.button !== "left" || (e.type !== "press" && e.type !== "click" && e.type !== "release")) return undefined;
			const hit = hits().find((h) => e.x >= h.from && e.x < h.to);
			if (!hit) return undefined; // leave everything else to text selection
			if (e.type === "click") hit.run();
			return { handled: true, render: true };
		},
	};
}

/** Builds a line from pieces and remembers where the clickable ones ended up. */
class Line {
	text = "";
	width = 0;
	hits: Hit[] = [];
	add(styled: string, run?: () => void): this {
		const w = visibleWidth(styled);
		if (run) this.hits.push({ from: this.width, to: this.width + w, run });
		this.text += styled;
		this.width += w;
		return this;
	}
}

const MAX_ATTACHMENT = 20 * 1024 * 1024;
/** The ending a sound file gets when its name has none: a player tells the kind by it. */
const SOUND_EXT: Record<string, string> = { "audio/wav": ".wav", "audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/ogg": ".ogg", "audio/flac": ".flac", "audio/aiff": ".aiff" };

const URL_CHARS = /[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]/;

export interface LinkSpan {
	line: number;
	from: number;
	to: number;
	url: string;
}

/**
 * Web addresses in a block of plain screen lines, with the cells each one covers. A long address
 * is wrapped over several lines; a line that runs to the right edge is read together with the next,
 * and every piece of the address points to the whole of it.
 */
export function findLinks(lines: string[], width: number): LinkSpan[] {
	const out: LinkSpan[] = [];
	for (let first = 0; first < lines.length; ) {
		// One logical run: `first` and the lines it wraps into.
		const parts: Array<{ line: number; start: number; pad: number; text: string }> = [];
		let text = "";
		let i = first;
		for (; i < lines.length; i++) {
			const line = lines[i].trimEnd();
			const pad = i === first ? 0 : line.length - line.replace(/^ +/, "").length;
			parts.push({ line: i, start: text.length, pad, text: line.slice(pad) });
			text += line.slice(pad);
			if (visibleWidth(line) < width - 2) break;
		}
		let firstPart = 0;
		for (const m of text.matchAll(/https?:\/\/[^\s<>"`]+/g)) {
			let url = m[0];
			let extraClosing: number | undefined;
			while (url.length && (!URL_CHARS.test(url.at(-1)!) || /[.,;:!?'")\]]/.test(url.at(-1)!))) {
				// Closing punctuation belongs to the sentence, unless the address itself opened the bracket.
				if (url.at(-1) === ")") {
					extraClosing ??= url.split(")").length - url.split("(").length;
					if (extraClosing-- <= 0) break;
				}
				url = url.slice(0, -1);
			}
			if (url.length < 10) continue;
			const end = m.index + url.length;
			while (firstPart + 1 < parts.length && parts[firstPart + 1].start <= m.index) firstPart++;
			for (let j = firstPart; j < parts.length && parts[j].start < end; j++) {
				const part = parts[j];
				const a = Math.max(m.index, part.start);
				const z = Math.min(end, part.start + part.text.length);
				if (a >= z) continue;
				const from = part.pad + visibleWidth(part.text.slice(0, a - part.start));
				out.push({ line: part.line, from, to: from + visibleWidth(part.text.slice(a - part.start, z - part.start)), url });
			}
		}
		first = Math.min(i, lines.length - 1) + 1;
	}
	return out;
}

/** The address under a cell, if any. */
export function urlAt(lines: string[], y: number, x: number, width: number): string | undefined {
	return findLinks(lines, width).find((l) => l.line === y && x >= l.from && x < l.to)?.url;
}

/**
 * Makes the web addresses in a component clickable. The text is not changed: an address is
 * always shown in full, and what is shown is what a click opens.
 */
class Linked implements Component {
	inner: Component;
	private cache?: { width: number; source: readonly string[]; lines: readonly string[] };
	constructor(inner: Component) {
		this.inner = inner;
	}
	invalidate(): void {
		this.cache = undefined;
		this.inner.invalidate();
	}
	handleMouse(e: any) {
		return this.inner.handleMouse?.(e);
	}
	render(width: number): readonly string[] {
		const source = this.inner.render(width);
		// Text and Markdown reuse their line arrays until they change. Don't scan the entire
		// conversation for links again on every spinner frame or streamed token.
		if (this.cache?.source === source && this.cache.width === width) return this.cache.lines;
		const lines = this.link(source, width);
		this.cache = { width, source, lines };
		return lines;
	}
	private link(lines: readonly string[], width: number): readonly string[] {
		const spans = findLinks(lines.map((l) => stripTerminalSequences(l)), width);
		if (!spans.length) return lines;
		const out = [...lines];
		// Right to left, so earlier columns stay valid while a line is being rebuilt.
		for (const sp of spans.sort((p, q) => q.line - p.line || q.from - p.from)) {
			const line = out[sp.line];
			const total = visibleWidth(line);
			out[sp.line] = `${sliceByColumn(line, 0, sp.from)}${hyperlink(sliceByColumn(line, sp.from, sp.to - sp.from), sp.url)}${sliceByColumn(line, sp.to, Math.max(0, total - sp.to))}`;
		}
		return out;
	}
}

/**
 * Text that a terminal pastes when files are dropped on it: one or more paths, with spaces
 * escaped or the path in quotes, sometimes as file:// URLs. Returns the files (with `folders`: the folders) only when every
 * piece of the text is an existing one; otherwise the text is ordinary input.
 */
export function droppedFiles(text: string, folders = false): string[] | null {
	const tokens: string[] = [];
	let cur = "";
	let quote = "";
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (quote) {
			if (ch === quote) quote = "";
			else cur += ch;
		} else if (ch === "'" || ch === '"') quote = ch;
		// (On Windows a backslash is the path's own separator, and a terminal quotes a path with spaces instead.)
		else if (ch === "\\" && i + 1 < text.length && process.platform !== "win32") cur += text[++i];
		else if (/\s/.test(ch)) {
			if (cur) tokens.push(cur);
			cur = "";
		} else cur += ch;
	}
	if (cur) tokens.push(cur);
	if (!tokens.length) return null;
	const files: string[] = [];
	for (const t of tokens) {
		let file = t;
		try {
			if (t.startsWith("file://")) file = fileURLToPath(t);
		} catch {
			return null;
		}
		file = expandHome(file);
		try {
			const stat = path.isAbsolute(file) ? fs.statSync(file) : undefined;
			if (!stat || !(folders ? stat.isDirectory() : stat.isFile())) return null;
		} catch {
			return null;
		}
		files.push(file);
	}
	return files;
}

/**
 * Entries that match what was typed: every word must occur somewhere in the name or description,
 * in any position ("dee" finds opencode-go/deepseek-v4.1-flash). If nothing matches that way,
 * fall back to loose matching so a typo still finds something.
 */
export function searchItems(items: SelectItem[], query: string): SelectItem[] {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (!words.length) return items;
	const text = (x: SelectItem) => `${x.label} ${x.description ?? ""}`.toLowerCase();
	// Three buckets preserve the original order within a rank without sorting or rebuilding the pattern.
	const afterSeparator = new RegExp(`[/._ -]${words[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`);
	const ranked: SelectItem[][] = [[], [], []];
	for (const item of items) {
		const haystack = text(item);
		if (!words.every((w) => haystack.includes(w))) continue;
		const label = item.label.toLowerCase();
		ranked[label.startsWith(words[0]) ? 0 : afterSeparator.test(label) ? 1 : 2].push(item);
	}
	const hits = ranked.flat();
	return hits.length ? hits : fuzzyFilter(items, query, (x) => x.label);
}

/** A line of the conversation that does something when it is clicked. */
class Button implements Component {
	private text: Text;
	private run: () => void;
	constructor(text: Text, run: () => void) {
		this.text = text;
		this.run = run;
	}
	setText(text: string): void {
		this.text.setText(text);
	}
	invalidate(): void {
		this.text.invalidate();
	}
	render(width: number): readonly string[] {
		return this.text.render(width);
	}
	handleMouse(e: any) {
		if (e.button !== "left" || (e.type !== "press" && e.type !== "click" && e.type !== "release")) return undefined;
		if (e.type === "click") this.run();
		return { handled: true, render: true };
	}
}

/** One sub-agent or delegated task in its caller's thread, updating in place as it runs. */
class ChildRow implements Component {
	readonly task: number;
	readonly agent: string;
	readonly kind: string;
	readonly label: string;
	readonly depth: number;
	readonly startedAt: number;
	running = true;
	tools = 0;
	failed = 0;
	status: "run" | "done" | "failed" | "cancelled" = "run";
	how?: string;
	private readonly open: () => void;
	private readonly line = new Text("", 1, 0);
	private last = "";

	constructor(task: number, agent: string, kind: string, label: string, depth: number, open: () => void) {
		this.task = task;
		this.agent = agent;
		this.kind = kind;
		this.label = label;
		this.depth = depth;
		this.startedAt = Date.now();
		this.open = open;
	}

	finish(status: "done" | "failed" | "cancelled", how: string, tools?: number): void {
		this.running = false;
		this.status = status;
		this.how = how;
		if (tools !== undefined) this.tools = tools;
	}

	private text(): string {
		const indent = "  ".repeat(Math.max(0, this.depth));
		const open = c.accent("▸ open");
		const what = `${childKind(this.kind)} #${this.task}${this.label ? `: ${this.label}` : ""}`;
		if (this.running) {
			const secs = Math.max(0, Math.round((Date.now() - this.startedAt) / 1000));
			const took = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
			const calls = this.tools ? ` · ${this.tools} tool call${this.tools === 1 ? "" : "s"}` : "";
			const bad = this.failed ? `${c.gray(" · ")}${c.red(`${this.failed} failed`)}` : "";
			return `${indent}${c.magenta("↳")} ${c.bold(asText(this.agent))} ${c.gray(`${what} · running · ${took}${calls}`)}${bad} ${open}`;
		}
		const mark = this.status === "done" ? c.green("✓") : c.red("✗");
		return `${indent}${mark} ${c.bold(asText(this.agent))} ${c.gray(`${what} · ${this.how ?? this.status}`)} ${open}`;
	}

	invalidate(): void {
		this.last = "";
		this.line.invalidate();
	}

	render(width: number): readonly string[] {
		const next = this.text();
		if (next !== this.last) {
			this.last = next;
			this.line.setText(next);
		}
		return this.line.render(width);
	}

	handleMouse(e: any) {
		if (e.button !== "left" || (e.type !== "press" && e.type !== "click" && e.type !== "release")) return undefined;
		if (e.type === "click") this.open();
		return { handled: true, render: true };
	}
}

/**
 * "@" in the input offers the files of the folder the conversation works in, found by a few
 * letters of their name; everything else is the library's own completion (commands and their
 * arguments). The files are the daemon's to list: the UI is only a client.
 */
class Mentions implements AutocompleteProvider {
	triggerCharacters = ["@", ":"];
	private inner: AutocompleteProvider;
	private find: (query: string) => Promise<string[]>;
	private skills: () => Promise<SkillEntry[]>;
	constructor(inner: AutocompleteProvider, find: (query: string) => Promise<string[]>, skills: () => Promise<SkillEntry[]>) {
		this.inner = inner;
		this.find = find;
		this.skills = skills;
	}
	/** What was typed after an "@" that begins a word, up to the cursor. */
	private typed(lines: string[], line: number, col: number): string | undefined {
		return (lines[line] ?? "").slice(0, col).match(/(?:^|\s)@([^\s@#]*)$/)?.[1];
	}
	/** Text from the start of the input up to the cursor. */
	private beforeCursor(lines: string[], line: number, col: number): string {
		const head = (lines[line] ?? "").slice(0, col);
		return line === 0 ? head : `${lines.slice(0, line).join("\n")}\n${head}`;
	}
	async getSuggestions(lines: string[], line: number, col: number, options: { signal: AbortSignal; force?: boolean }) {
		const before = this.beforeCursor(lines, line, col);
		const tok = slashTokenAt(before);
		if (tok) {
			if (/^\/skill:/i.test(tok.token)) {
				const list = await this.skills().catch(() => [] as SkillEntry[]);
				if (options.signal.aborted) return null;
				const found = suggestSkills(list, before);
				if (!found?.length) return null;
				return { items: found.map((s) => ({ value: `/${s.value}`, label: s.label, description: s.about })), prefix: tok.token };
			}
			const word = tok.token.slice(1).toLowerCase();
			if (tok.atStart) {
				if (!word) return this.inner.getSuggestions(lines, line, col, options);
				const base = await this.inner.getSuggestions(lines, line, col, options);
				const list = await this.skills().catch(() => [] as SkillEntry[]);
				if (options.signal.aborted) return null;
				const matched = searchSkillsForSlash(list, word).map((s) => ({ value: `/${s.value}`, label: s.label, description: s.about }));
				const items = [...(base?.items ?? []), ...matched];
				return items.length ? { items, prefix: base?.prefix ?? tok.token } : null;
			}
			// Mid-prompt: skills only (never built-in UI commands).
			const list = await this.skills().catch(() => [] as SkillEntry[]);
			if (options.signal.aborted || !list.length) return null;
			const found = !word
				? (suggestSkills(list, "/skill:") ?? [])
				: [...("skill:".startsWith(word) ? [skillCommandEntry(list.length)] : []), ...searchSkillsForSlash(list, word)];
			if (!found.length) return null;
			return { items: found.map((s) => ({ value: `/${s.value}`, label: s.label, description: s.about })), prefix: tok.token };
		}
		const typed = this.typed(lines, line, col);
		if (typed === undefined) return this.inner.getSuggestions(lines, line, col, options);
		const files = await this.find(typed).catch(() => [] as string[]);
		if (options.signal.aborted || !files.length) return null;
		return { items: files.map((f) => ({ value: `@${f}`, label: f.slice(f.lastIndexOf("/") + 1), description: f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : undefined })), prefix: `@${typed}` };
	}
	applyCompletion(lines: string[], line: number, col: number, item: AutocompleteItem, prefix: string) {
		const text = lines[line] ?? "";
		if (item.value === "skill:" || item.value === "/skill:") {
			const start = Math.max(0, col - prefix.length);
			const next = [...lines];
			next[line] = `${text.slice(0, start)}/skill:${text.slice(col)}`;
			return { lines: next, cursorLine: line, cursorCol: start + 7 };
		}
		if (item.value.startsWith("/skill:") && slashTokenAt(this.beforeCursor(lines, line, col)) !== undefined) {
			const start = Math.max(0, col - prefix.length);
			const next = [...lines];
			if (item.value.endsWith(":")) {
				next[line] = `${text.slice(0, start)}${item.value}${text.slice(col)}`;
				return { lines: next, cursorLine: line, cursorCol: start + item.value.length };
			}
			next[line] = `${text.slice(0, start)}${item.value} ${text.slice(col).replace(/^ /, "")}`;
			return { lines: next, cursorLine: line, cursorCol: start + item.value.length + 1 };
		}
		if (!item.value.startsWith("@") || this.typed(lines, line, col) === undefined) return this.inner.applyCompletion(lines, line, col, item, prefix);
		const start = col - prefix.length;
		const next = [...lines];
		next[line] = `${text.slice(0, start)}${item.value} ${text.slice(col).replace(/^ /, "")}`;
		return { lines: next, cursorLine: line, cursorCol: start + item.value.length + 1 };
	}
	shouldTriggerFileCompletion(lines: string[], line: number, col: number): boolean {
		const tok = slashTokenAt(this.beforeCursor(lines, line, col));
		const inlineSlash = tok !== undefined && (!tok.atStart || /^\/skill:/i.test(tok.token));
		return inlineSlash || this.typed(lines, line, col) !== undefined || (this.inner.shouldTriggerFileCompletion?.(lines, line, col) ?? false);
	}
}

/** The files a message points at: every "@path" in it, with the lines after a "#" if any ("src/a.ts#20-45"). */
export function mentionsIn(text: string): string[] {
	return [...new Set([...text.matchAll(/(?:^|\s)@([^\s@#]+(?:#\d+(?:-\d+)?)?)/g)].map((m) => m[1].replace(/[.,;:!?)]+$/, "")))];
}

/** For this long after esc stopped something, esc does not stop what started since. */
const STOP_GRACE = 3000;
/** A round of a goal: pine calling the agent again (src/goals.ts). Only pine makes a task of this kind. */
/**
 * What the owner wrote, as it is shown: the prompt (quotes included, as markdown), except where pine put
 * a frame of its own around the owner's words (the first message of a goal or a swarm), which `body` holds.
 */
const ownerWords = (prompt: unknown, x?: { quotes?: unknown; body?: unknown }) => String((Array.isArray(x?.quotes) && x.quotes.length) || typeof x?.body !== "string" ? (prompt ?? "") : x.body);
const isGoalRound = (kind: unknown, label: unknown) => kind === "notify" && typeof label === "string" && (label.startsWith("goal: ") || label.startsWith("swarm: "));
const isRestartContinue = (kind: unknown, label: unknown) => kind === "notify" && label === "continued after restart";

/** Mirrors daemon `ANSWERED_BY_MESSAGE` (`src/store.ts`): only an untainted owner `prompt`, reply-bearing `event` or message from a peer (`peerDirect`) closes open questions. */
const isOwnerQuestionReply = (t: {
	parent?: number | null;
	kind?: string;
	reply?: unknown;
	trust?: string;
	tainted?: unknown;
	answers?: unknown;
	peerDirect?: boolean;
	meta?: { trust?: string; tainted?: unknown; answers?: unknown; peerDirect?: boolean };
}): boolean => {
	if (t.parent !== undefined && t.parent !== null) return false;
	const trust = t.trust ?? t.meta?.trust;
	if (trust !== undefined && trust !== "owner") return false;
	if ((t.tainted ?? t.meta?.tainted) != null) return false;
	if ((t.answers ?? t.meta?.answers) != null) return false;
	return t.kind === "prompt" || (t.kind === "event" && t.reply != null) || (t.kind === "delegate" && (t.peerDirect ?? t.meta?.peerDirect) === true);
};

/** The microphone and the room around it, in cells. */
const MIC = " 🎤 ";
const MIC_WIDTH = 4;

/**
 * The input with a microphone at the right end of its first line, where this system can listen.
 * A click on it starts dictating, and ends it. Where it cannot listen there is no microphone,
 * and the input is as wide as it always was.
 */
class WithMicrophone implements Component {
	private inner: Component;
	private shown: () => boolean;
	private listening: () => boolean;
	private click: () => void;
	private focus: () => void;
	/** Where the microphone begins in the line, when it is drawn. */
	private at = 0;

	constructor(inner: Component, shown: () => boolean, listening: () => boolean, click: () => void, focus: () => void) {
		this.inner = inner;
		this.shown = shown;
		this.listening = listening;
		this.click = click;
		this.focus = focus;
	}

	invalidate(): void {
		this.inner.invalidate();
	}

	render(width: number): readonly string[] {
		if (!this.shown() || width < 24) {
			this.at = 0;
			return this.inner.render(width);
		}
		this.at = width - MIC_WIDTH;
		return this.inner.render(this.at).map((line, i) => {
			// The lines above and below the text run on under the microphone.
			if (/^─+$/.test(stripTerminalSequences(line))) return line + c.gray("─".repeat(MIC_WIDTH));
			const padded = line + " ".repeat(Math.max(0, this.at - visibleWidth(line)));
			return padded + (i === 1 ? (this.listening() ? c.bgAccent(MIC) : MIC) : " ".repeat(MIC_WIDTH));
		});
	}

	handleMouse(e: any) {
		if (this.at && e.y === 1 && e.x >= this.at) {
			if (e.button !== "left" || (e.type !== "press" && e.type !== "click" && e.type !== "release")) return undefined;
			if (e.type === "click") this.click();
			return { handled: true, render: true };
		}
		const result = this.inner.handleMouse?.(e) as { focus?: boolean } | undefined;
		if (!result?.focus) return result;
		// A click into the input asks for the keys. The library would give them to whatever handed
		// the click on, which is this, and this takes none: the input would seem frozen until
		// something else gave it the keys back. So the input gets them here, by name.
		this.focus();
		return { ...result, focus: false, handled: true, render: true };
	}
}

/** How many lines of a thought are shown while it is being thought. */
const PEEK = 4;

/**
 * What a model thought before it answered. While it thinks, its last few lines are shown. A click
 * opens all of it, and a click anywhere on it closes it again, so there is nothing small to find
 * after scrolling. A thought that was not opened becomes one line when the thinking ends.
 */
class Thought implements Component {
	open = false;
	done = false;
	private text = "";
	private started = Date.now();
	private ms?: number;
	/** How fast the model call it belongs to went, once that call has ended ("↑ 1.4k t/s ↓ 42 t/s"). */
	speed = "";
	private toggled: (thought: Thought) => void;
	private wrapped?: { width: number; lines: string[] };

	constructor(toggled: (thought: Thought) => void) {
		this.toggled = toggled;
	}

	append(text: string): void {
		this.text += text;
		this.wrapped = undefined;
	}

	/** The thinking is over. `ms` is how long it took; `null` when nobody knows (a thought read back from a session). */
	finish(ms?: number | null): void {
		if (this.done) return;
		this.done = true;
		this.ms = ms === null ? undefined : (ms ?? Date.now() - this.started);
	}

	invalidate(): void {
		this.wrapped = undefined;
	}

	private lines(width: number): string[] {
		if (this.wrapped?.width !== width) {
			// A model's text, shown as it is: nothing in it may move the cursor or color the screen.
			const clean = asText(this.text).replace(/\n{3,}/g, "\n\n").trim();
			this.wrapped = { width, lines: clean ? wrapTextWithAnsi(clean, Math.max(10, width - 4)) : [] };
		}
		return this.wrapped.lines;
	}

	render(width: number): readonly string[] {
		const all = this.lines(width);
		const secs = Math.max(1, Math.round((this.done ? (this.ms ?? 0) : Date.now() - this.started) / 1000));
		const took = secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`;
		const what = `${this.done ? (this.ms === undefined ? "thought" : `thought for ${took}`) : `thinking ${took}`}${this.speed ? ` · ${this.speed}` : ""}`;
		const body = (lines: string[]) => lines.map((l) => ` ${c.gray(`│ ${l}`)}`);
		if (this.open) return [` ${c.gray(`▾ ${what} · click anywhere on it to close`)}`, ...body(all), ...(all.length > PEEK ? [` ${c.gray("▴ close")}`] : [])];
		const head = ` ${c.gray(`▸ ${what}${all.length ? " · click to read" : ""}`)}`;
		return this.done ? [head] : [head, ...body(all.slice(-PEEK))];
	}

	handleMouse(e: any) {
		if (e.button !== "left" || (e.type !== "press" && e.type !== "click" && e.type !== "release")) return undefined;
		if (e.type === "click") {
			this.open = !this.open;
			this.toggled(this);
		}
		return { handled: true, render: true };
	}
}

/** How many lines of a turn's work are shown while the agent is at it. */
const TAIL = 6;
/** How many tools the first line of a turn's work names. */
const KINDS = 3;

/** One thing an agent did on the way to its answer, as the conversation shows it. */
interface WorkPart {
	component: Component;
	/** For a tool call: the tool, which the first line counts it under. */
	tool?: string;
	/** The call did not work. */
	failed?: boolean;
	/** For a sub-agent or delegated task row. */
	child?: boolean;
	/** For a thought: the thought, which can be open by itself. */
	thought?: Thought;
	/** Words the agent wrote before it went on working: one line of them stands for all while the work is not open. */
	brief?: string;
}

/** What a line of a turn's work is: a line of one part of it, a line that opens and closes all of it, or nothing. */
type WorkRow = { part: WorkPart; y: number; height: number } | "toggle" | undefined;

/**
 * What an agent did between a message and its answer: tool calls, thoughts, words in between,
 * what its sub-tasks report. While it works, the last few lines are shown under one line that says
 * what there is so far. When the turn is over that one line is left, and a click on it opens all
 * of it, as it was. A single call or thought is shown as it is: one line standing for one line
 * helps nobody.
 */
class Work implements Component {
	open = false;
	done = false;
	private closed = false;
	private parts: WorkPart[] = [];
	private started = Date.now();
	private ms = 0;
	private toggled: (work: Work, auto: boolean) => void;
	private mode: () => ToolCalls;
	private rows: WorkRow[] = [];

	constructor(toggled: (work: Work, auto: boolean) => void, mode: () => ToolCalls) {
		this.toggled = toggled;
		this.mode = mode;
	}

	add(part: WorkPart): WorkPart {
		this.parts.push(part);
		return part;
	}

	/** The turn is over, or something else came after this work. */
	finish(): void {
		if (this.done) return;
		const shown = this.shown();
		this.done = true;
		this.ms = Date.now() - this.started;
		if (shown && !this.shown()) this.toggled(this, true);
	}

	invalidate(): void {
		for (const p of this.parts) p.component.invalidate();
	}

	/** All of it is shown: somebody opened it, or opened a thought in it, which a few last lines would cut off. */
	private shown(): boolean {
		return this.open || this.parts.some((p) => p.thought?.open) || (!this.done && !this.closed && this.mode() === "extended");
	}

	/** Open it, or close it and with it what was opened inside. */
	private toggle(): void {
		this.open = !this.shown();
		this.closed = !this.open;
		if (!this.open) for (const p of this.parts) if (p.thought) p.thought.open = false;
		this.toggled(this, false);
	}

	/** The first line: how many tool calls, of which tools, how many thoughts, what failed, how long it took. */
	private head(shown: boolean): string {
		const calls = this.parts.filter((p) => p.tool);
		const tools = new Map<string, number>();
		for (const p of calls) tools.set(p.tool!, (tools.get(p.tool!) ?? 0) + 1);
		const sorted = [...tools].sort((a, b) => b[1] - a[1]);
		const thoughts = this.parts.filter((p) => p.thought).length;
		const subs = this.parts.filter((p) => p.child).length;
		const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
		const what = [
			...(calls.length ? [count(calls.length, "tool call"), ...sorted.slice(0, KINDS).map(([tool, n]) => (n > 1 ? `${tool} ×${n}` : tool))] : []),
			...(sorted.length > KINDS ? [`+${sorted.length - KINDS} more`] : []),
			...(subs ? [count(subs, "sub-task")] : []),
			...(thoughts ? [count(thoughts, "thought")] : []),
		];
		if (!this.done) what[0] = `${what[0] ?? "working"} so far`;
		const failed = calls.filter((p) => p.failed).length;
		const secs = Math.max(1, Math.round(this.ms / 1000));
		const took = this.done ? ` · ${secs < 60 ? `${secs}s` : `${Math.floor(secs / 60)}m ${secs % 60}s`}` : "";
		const click = shown ? "click here to close" : this.done ? "click to open" : "click to see all";
		return ` ${c.gray(`${shown ? "▾" : "▸"} ${what.join(" · ")}`)}${failed ? `${c.gray(" · ")}${c.red(`${failed} failed`)}` : ""}${c.gray(`${took} · ${click}`)}`;
	}

	render(width: number): readonly string[] {
		const out: string[] = [];
		const rows: WorkRow[] = [];
		const put = (line: string, row: WorkRow) => (out.push(line), rows.push(row));
		const all = (part: WorkPart): Array<{ line: string; row: WorkRow }> => part.component.render(width).map((line, y, lines) => ({ line, row: { part, y, height: lines.length } }));
		this.rows = rows;
		if (this.parts.length < 2 && (this.done || !this.parts.length || this.mode() === "standard")) {
			for (const l of this.parts.flatMap(all)) put(l.line, l.row);
			return out;
		}
		const shown = this.shown();
		put(truncateToWidth(this.head(shown), width), "toggle");
		if (shown) {
			this.parts.forEach((part, i) => {
				// Words are set apart from the lines around them, as they are in the conversation.
				if (i && (part.brief !== undefined || this.parts[i - 1].brief !== undefined)) put("", undefined);
				for (const l of all(part)) put(l.line, l.row);
			});
			if (out.length > TAIL + 1) put(` ${c.gray("▴ close")}`, "toggle");
		} else if (!this.done && this.mode() === "standard") {
			// Walk backwards only as far as the visible tail, not through every earlier tool and thought.
			const tail: ReturnType<typeof all> = [];
			for (let i = this.parts.length - 1; i >= 0 && tail.length < TAIL; i--) {
				const part = this.parts[i];
				if (part.brief !== undefined) tail.unshift({ line: truncateToWidth(` ${c.gray(part.brief)}`, width), row: "toggle" });
				else tail.unshift(...all(part).slice(tail.length - TAIL));
			}
			// Not from the middle of something: a failed call's error without the call says little.
			const whole = tail.findIndex((l) => l.row === "toggle" || !l.row || l.row.y === 0);
			for (const l of tail.slice(Math.max(0, whole))) put(l.line, l.row);
		}
		return out;
	}

	/** The line at which something inside begins, as it is drawn at this width; nothing if it is not in view. */
	rowOf(inner: object, width: number): number | undefined {
		this.render(width);
		const at = this.rows.findIndex((r) => r && r !== "toggle" && (r.part.component === inner || (r.part.component instanceof Linked && r.part.component.inner === inner)));
		if (at >= 0) return at;
		// A folded block in words the agent wrote on the way.
		for (let y = 0; y < this.rows.length; y++) {
			const r = this.rows[y];
			if (!r || r === "toggle" || r.y !== 0) continue;
			const words = r.part.component instanceof Linked ? r.part.component.inner : r.part.component;
			const within = words instanceof Answer ? words.rowOf(inner, width) : undefined;
			if (within !== undefined) return y + within;
		}
		return undefined;
	}

	handleMouse(e: any) {
		const row = this.rows[e.y];
		if (!row) return undefined; // an empty line: left to text selection
		if (row !== "toggle") return row.part.component.handleMouse?.({ ...e, y: row.y, height: row.height });
		if (e.button !== "left" || (e.type !== "press" && e.type !== "click" && e.type !== "release")) return undefined;
		if (e.type === "click") this.toggle();
		return { handled: true, render: true };
	}
}

const SCOPES = ["local", "agent", "global"];
const SCOPE_HELP: Record<string, string> = { local: "only this conversation, until it is closed", agent: "the agent, in the main conversation", global: "all agents" };

const PANE_HELP: Record<string, string> = { changes: "what git says changed in the folder, with the diff of each file", files: "the files of the folder", output: "what the agent's tool calls printed", running: "servers and other programs the agent left running, each with a way to stop it", board: "the conversation's boards: the tasks a job is split into, who has each, what came of it", turn: "what your last message changed in the folder (what /undo would restore)", off: "close the pane" };

const childKind = (kind: string) => (kind === "subagent" ? "sub-agent" : kind === "delegate" ? "delegated task" : kind === "thread" ? "conversation" : kind);
const isConversationTurn = (t: { depth?: number; kind?: string; session?: string }) =>
	(t.depth ?? 0) === 0 || (t.kind === "thread" && !String(t.session ?? "").startsWith("_t"));
const threadFrom = (from: { agent: string; session: string; label?: string } | undefined, targetAgent: string): string => {
	if (!from) return "conversation";
	const name = from.label || from.session;
	return from.agent === targetAgent ? `from ${name}` : `from ${from.agent} (${name})`;
};

/** A list to choose from, opened over the conversation. Type to narrow it down. */
class Picker implements Component {
	private title: string;
	private items: SelectItem[];
	private list!: SelectList;
	private filter = "";
	private done: (value: string | undefined) => void;

	constructor(title: string, items: SelectItem[], done: (value: string | undefined) => void, current?: string) {
		this.title = title;
		this.items = items;
		this.done = done;
		this.build(current);
	}

	/** The list component only matches from the start of a value, so the narrowing is done here. */
	private build(current?: string): void {
		const shown = searchItems(this.items, this.filter);
		// Give the names the room they need, so descriptions are not cut short by an empty column.
		const primary = Math.min(44, Math.max(10, ...this.items.map((x) => visibleWidth(x.label))) + 2);
		this.list = new SelectList(shown, 12, selectTheme, { minPrimaryColumnWidth: primary, maxPrimaryColumnWidth: primary });
		const i = shown.findIndex((x) => x.value === current);
		if (i >= 0) this.list.setSelectedIndex(i);
		this.list.onSelect = (item) => this.done(item.value);
		this.list.onCancel = () => this.done(undefined);
	}

	invalidate(): void {
		this.list.invalidate();
	}

	handleInput(data: string): void {
		if (matchesKey(data, "escape")) return this.done(undefined);
		if (matchesKey(data, "backspace")) this.filter = this.filter.slice(0, -1);
		else if (data.length === 1 && data >= " " && data !== "\x7f") this.filter += data;
		else return this.list.handleInput(data);
		this.build();
	}

	handleMouse(e: any) {
		// The list starts below the top border, the title and the filter line, one column in.
		const r = this.list.handleMouse({ ...e, x: e.x - 2, y: e.y - 3 });
		return r ?? { handled: true };
	}

	render(width: number): readonly string[] {
		const inner = Math.max(20, width - 4);
		const pad = (l: string) => `${c.gray("│")} ${truncateToWidth(l, inner)}${" ".repeat(Math.max(0, inner - visibleWidth(truncateToWidth(l, inner))))} ${c.gray("│")}`;
		return [
			c.gray(`╭${"─".repeat(inner + 2)}╮`),
			pad(c.bold(this.title)),
			pad(`${c.accent(">")} ${this.filter}${c.gray(this.filter ? "" : "type to search · enter picks · esc closes")}`),
			...this.list.render(inner).map(pad),
			c.gray(`╰${"─".repeat(inner + 2)}╯`),
		];
	}
}

/** How long something has been going on, from seconds: "40 s", "3 min", "2 h 5 min". */
const elapsed = (secs: number) => (secs < 60 ? `${secs} s` : secs < 3600 ? `${Math.floor(secs / 60)} min` : `${Math.floor(secs / 3600)} h ${Math.floor((secs % 3600) / 60)} min`);
const since = (ms: number) => {
	const min = Math.max(0, Math.round((Date.now() - ms) / 60_000));
	return min < 1 ? "just now" : min < 60 ? `${min} min ago` : min < 48 * 60 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} days ago`;
};
const until = (ms: number) => {
	const hours = Math.round((ms - Date.now()) / 3_600_000);
	return hours < 1 ? "goes soon" : hours < 48 ? `goes in ${hours} h` : `goes in ${Math.round(hours / 24)} days`;
};

interface ConversationActions {
	open(session: string): void;
	fresh(): void;
	/** Set or take off the pin; resolves with what it is now. */
	pin(conv: Conversation): Promise<boolean>;
	/** Remove for good; resolves with whether it is gone. */
	remove(conv: Conversation): Promise<boolean>;
	close(): void;
	redraw(): void;
}

/**
 * An agent's conversations, opened over the screen: open one, pin it so that it stays, or remove
 * it with the × at its end (asked twice, because it cannot be undone). Type to narrow the list.
 */
class ConversationList implements Component {
	private title: string;
	private items: Conversation[];
	private act: ConversationActions;
	private filter = "";
	/** 0 is "+ new conversation", the conversations follow. */
	private selected = 0;
	private top = 0;
	/** The conversation whose × was clicked once. */
	private asked?: string;
	/** Where the words "pin" and "×" of each row on screen are: columns from, to (inclusive). */
	private hits = new Map<number, { pin: [number, number]; x: [number, number] }>();
	private static ROWS = 12;

	constructor(title: string, items: Conversation[], current: string, act: ConversationActions) {
		this.title = title;
		this.items = items;
		this.act = act;
		this.selected = Math.max(0, items.findIndex((x) => x.session === current) + 1);
	}

	invalidate(): void {}

	private labelOf(conv: Conversation): string {
		return conversationTitle(conv, (s) => this.items.find((x) => x.session === s));
	}

	private shown(): Conversation[] {
		const f = this.filter.toLowerCase();
		return f ? this.items.filter((x) => x.session.toLowerCase().includes(f) || (x.name ?? "").toLowerCase().includes(f) || (x.topic ?? "").toLowerCase().includes(f) || this.labelOf(x).toLowerCase().includes(f)) : this.items;
	}

	private get conv(): Conversation | undefined {
		return this.shown()[this.selected - 1];
	}

	private async pin(conv: Conversation): Promise<void> {
		conv.pinned = await this.act.pin(conv);
		this.act.redraw();
	}

	private async remove(conv: Conversation): Promise<void> {
		if (this.asked !== conv.session) {
			this.asked = conv.session;
			return this.act.redraw();
		}
		this.asked = undefined;
		if (await this.act.remove(conv)) {
			this.items = this.items.filter((x) => x !== conv);
			this.selected = Math.min(this.selected, this.shown().length);
		}
		this.act.redraw();
	}

	handleInput(data: string): void {
		const count = this.shown().length + 1;
		if (matchesKey(data, "escape")) return this.act.close();
		if (matchesKey(data, "up")) this.selected = (this.selected - 1 + count) % count;
		else if (matchesKey(data, "down")) this.selected = (this.selected + 1) % count;
		else if (matchesKey(data, "enter")) return this.selected === 0 ? this.act.fresh() : this.conv && this.act.open(this.conv.session);
		else if (matchesKey(data, "ctrl+p")) return void (this.conv && this.pin(this.conv));
		else if (matchesKey(data, "ctrl+x")) return void (this.conv && this.remove(this.conv));
		else if (matchesKey(data, "backspace")) (this.filter = this.filter.slice(0, -1)), (this.selected = 0);
		else if (data.length === 1 && data >= " " && data !== "\x7f") (this.filter += data), (this.selected = this.shown().length ? 1 : 0);
		else return;
		this.asked = undefined;
		this.act.redraw();
	}

	handleMouse(e: any) {
		const count = this.shown().length + 1;
		if (e.type === "wheel" && e.wheelDelta) {
			this.selected = Math.max(0, Math.min(count - 1, this.selected + (e.wheelDelta < 0 ? -1 : 1)));
			return { handled: true, render: true };
		}
		if (e.button !== "left" || e.type !== "click") return { handled: true };
		// Rows start below the border, the title and the filter line; their text starts two columns in.
		const index = this.top + e.y - 3;
		if (e.y < 3 || index < 0 || index >= count || e.y - 3 >= ConversationList.ROWS) return { handled: true };
		this.selected = index;
		const conv = this.conv;
		const hit = this.hits.get(index);
		const within = (zone?: [number, number]) => zone !== undefined && e.x >= zone[0] && e.x <= zone[1];
		if (!conv) this.act.fresh();
		else if (within(hit?.x)) void this.remove(conv);
		else if (within(hit?.pin)) void this.pin(conv);
		else this.act.open(conv.session);
		return { handled: true, render: true };
	}

	render(width: number): readonly string[] {
		const inner = Math.max(20, width - 4);
		this.hits.clear();
		const pad = (l: string) => `${c.gray("│")} ${truncateToWidth(l, inner)}${" ".repeat(Math.max(0, inner - visibleWidth(truncateToWidth(l, inner))))} ${c.gray("│")}`;
		const shown = this.shown();
		const rows = ConversationList.ROWS;
		this.top = Math.max(0, Math.min(this.selected - Math.floor(rows / 2), shown.length + 1 - rows));
		const name = Math.min(28, Math.max(10, ...shown.map((x) => visibleWidth(this.labelOf(x))))) + 1;
		const lines: string[] = [];
		for (let i = this.top; i < Math.min(shown.length + 1, this.top + rows); i++) {
			const on = i === this.selected;
			if (i === 0) {
				lines.push(pad(on ? c.accent("  + new conversation") : "  + new conversation"));
				continue;
			}
			const conv = shown[i - 1];
			const state = conv.pinned ? "pinned" : conv.open ? "open in a tab" : conv.expires ? until(conv.expires) : "kept";
			const mark = conv.pinned ? c.accent("★") : " ";
			const label = short(this.labelOf(conv), name - 1);
			const padded = label + " ".repeat(Math.max(0, name - visibleWidth(label)));
			const tree = conv.worktree ? ` · ⎇ ${conv.worktree.branch}` : "";
			const left = `${mark} ${on ? c.accent(padded) : padded} ${c.gray(`${conv.tasks} message${conv.tasks === 1 ? "" : "s"} · ${since(conv.last)} · ${state}${tree}`)}`;
			// At the end of the row, the two things that can be done to it, as words to click.
			const pin = conv.pinned ? "unpin" : "pin";
			const x = this.asked === conv.session ? "remove? ×" : "×";
			const right = `${c.accent(pin)}   ${this.asked === conv.session ? c.red(x) : c.gray(x)}`;
			const room = inner - visibleWidth(right) - 2;
			const cut = truncateToWidth(left, room);
			lines.push(pad(`${cut}${" ".repeat(Math.max(0, room - visibleWidth(cut)))}  ${right}`));
			// Columns as a click reports them: the border and a space come first. A click just beside a word counts too.
			const end = 2 + inner - 1;
			this.hits.set(i, { x: [end - x.length, end], pin: [end - x.length - 3 - pin.length, end - x.length - 2] });
		}
		return [
			c.gray(`╭${"─".repeat(inner + 2)}╮`),
			pad(c.bold(this.title)),
			pad(`${c.accent(">")} ${this.filter}${c.gray(this.filter ? "" : "type to search · enter opens · ctrl+p pins · ctrl+x removes · esc closes")}`),
			...lines,
			pad(c.gray(`pin keeps a conversation for good · × removes it now${shown.length + 1 > rows ? ` · ${shown.length} in all` : ""}`)),
			c.gray(`╰${"─".repeat(inner + 2)}╯`),
		];
	}
}

interface Command extends SlashCommand {
	run(args: string): void | Promise<void>;
}

const REASONING_ITEMS: SelectItem[] = [
	{ value: "off", label: "off", description: "answer straight away" },
	{ value: "minimal", label: "minimal" },
	{ value: "low", label: "low" },
	{ value: "medium", label: "medium" },
	{ value: "high", label: "high", description: "think longer before answering" },
	{ value: "xhigh", label: "xhigh" },
	{ value: "max", label: "max", description: "as much as the model allows" },
];

const MODE_ITEMS: SelectItem[] = [
	{ value: "auto", label: "auto", description: "no sandbox: your whole account and the network; critical actions are checked" },
	{ value: "safe", label: "safe", description: "works inside a sandbox, asks for the rest" },
	{ value: "manual", label: "manual", description: "inside a sandbox, and asks before each action" },
	{ value: "bypass", label: "bypass", description: "no sandbox, and never asks" },
	{ value: "plan", label: "plan", description: "looks, reads and asks, changes nothing: you get a plan first" },
];

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

type ApprovalAnswer = "allow" | "always" | "persist" | "deny" | "later";

/** Modal question for one approval request. */
class ApprovalDialog implements Component {
	private req: any;
	private done: (answer: ApprovalAnswer, values?: Record<string, string>) => void;
	private choice = 0;
	private options: Array<{ answer: ApprovalAnswer; label: string }>;
	private buttons: Array<{ row: number; from: number; to: number; answer: ApprovalAnswer }> = [];
	/**
	 * Values the request needs from the owner and that no model may see: a password, a token. They
	 * are typed here without being shown, and go from this dialog straight to the daemon.
	 */
	private fields: Array<{ name: string; label: string; value: string; secret: boolean; optional: boolean }>;
	private field = 0;
	/** The rows each value's block takes in the dialog, for a click on one. */
	private areas: Array<{ from: number; to: number; field: number }> = [];

	constructor(req: any, done: (answer: ApprovalAnswer, values?: Record<string, string>) => void) {
		this.req = req;
		this.done = done;
		this.fields = (Array.isArray(req.inputs) ? req.inputs : []).map((i: any) => ({ name: String(i.name), label: String(i.label ?? i.name), value: "", secret: i.secret !== false, optional: Boolean(i.optional) }));
		this.options = this.fields.length
			? [
					{ answer: "allow", label: "Save and allow (enter)" },
					{ answer: "deny", label: "Deny" },
					{ answer: "later", label: "Later (esc)" },
				]
			: [
					// A yes that already holds for more than this call is not called "once".
					{ answer: "allow", label: req.holds ? "Allow (a)" : "Allow once (a)" },
					// Only where the daemon offers it: not for actions that are configured to ask every time.
					...(req.remember ? [{ answer: "always" as const, label: "Always here (s)" }] : []),
					...(req.persist ? [{ answer: "persist" as const, label: "Always allow (p)" }] : []),
					{ answer: "deny", label: "Deny (d)" },
					{ answer: "later", label: "Later (esc)" },
				];
	}

	private answer(answer: ApprovalAnswer): void {
		if (answer !== "allow" || !this.fields.length) return this.done(answer);
		// A yes needs every value: go to the first one that is still empty.
		const empty = this.fields.findIndex((f) => !f.optional && !f.value.trim());
		if (empty >= 0) return void (this.field = empty);
		this.done("allow", Object.fromEntries(this.fields.map((f) => [f.name, f.value.trim()]).filter(([, v]) => v)));
	}

	invalidate(): void {}

	handleMouse(e: any) {
		const b = this.buttons.find((x) => e.y === x.row && e.x >= x.from && e.x < x.to);
		if (b && e.type === "click" && e.button === "left") this.answer(b.answer);
		// A click on a value's block is where the typing goes next.
		const area = this.areas.find((x) => e.y >= x.from && e.y < x.to);
		if (area && e.type === "click" && e.button === "left") this.field = area.field;
		return { handled: true, render: true };
	}

	handleInput(data: string): void {
		if (this.fields.length) return this.typed(data);
		const n = this.options.length;
		if (data === "a" || data === "y") return this.done("allow");
		if (data === "s" && this.req.remember) return this.done("always");
		if (data === "p" && this.req.persist) return this.done("persist");
		if (data === "d" || data === "n") return this.done("deny");
		if (matchesKey(data, "escape")) return this.done("later");
		if (matchesKey(data, "left") || matchesKey(data, "up") || matchesKey(data, "shift+tab")) this.choice = (this.choice + n - 1) % n;
		else if (matchesKey(data, "right") || matchesKey(data, "down") || matchesKey(data, "tab")) this.choice = (this.choice + 1) % n;
		else if (matchesKey(data, "enter")) return this.done(this.options[this.choice].answer);
	}

	/** Keys while a value is being typed: every printable key is part of the value, so there are no letter shortcuts. */
	private typed(data: string): void {
		const f = this.fields[this.field];
		const paste = data.match(/\x1b\[200~([\s\S]*?)\x1b\[201~/);
		if (paste) return void (f.value += paste[1].replace(/[\r\n\t]/g, "").trim());
		if (matchesKey(data, "escape")) return this.done("later");
		if (matchesKey(data, "enter")) return this.answer("allow");
		if (matchesKey(data, "tab") || matchesKey(data, "down")) this.field = (this.field + 1) % this.fields.length;
		else if (matchesKey(data, "shift+tab") || matchesKey(data, "up")) this.field = (this.field + this.fields.length - 1) % this.fields.length;
		else if (matchesKey(data, "backspace")) f.value = f.value.slice(0, -1);
		else if (matchesKey(data, "ctrl+u")) f.value = "";
		else if (data.length === 1 && data >= " " && data !== "\x7f") f.value += data;
	}

	render(width: number): readonly string[] {
		const inner = Math.max(20, width - 4);
		// What the request says is the tool's and the agent's: it is drawn as text, never obeyed.
		const body = [
			c.bold(c.yellow(this.fields.length ? "Approval needed, and something only you have" : "Approval needed")),
			"",
			`${c.gray("agent ")} ${asText(this.req.agent)}${this.req.task ? ` ${c.gray(`(task #${this.req.task})`)}` : ""}`,
			`${c.gray("action")} ${c.bold(asText(this.req.tool))}`,
			...tuiApprovalLines(this.req, inner, 12),
			"",
			...wrapTextWithAnsi(c.gray(`Why you are asked: ${asText(this.req.why)}`), inner),
			...(this.req.holds ? wrapTextWithAnsi(c.gray(`"Allow" holds for ${asText(this.req.holds)}: you are not asked about it again there.`), inner) : []),
			...(this.req.remember ? wrapTextWithAnsi(c.gray(`"Always here" stops asking about ${asText(this.req.remember)} in this conversation.`), inner) : []),
			...(!this.req.remember && !this.req.holds && !this.fields.length ? wrapTextWithAnsi(c.gray("You are asked about this each time: there is no \"always\" for it."), inner) : []),
		];
		// Each value is a block of its own: its name, what it is, and a bar to type into, with an empty
		// line before it. Run together, two tokens read as one paragraph.
		const bar = inner - 2;
		this.areas = [];
		this.fields.forEach((f, i) => {
			const active = i === this.field;
			// A label that reads "name: what it is" or "NAME (what it is)" is its name and, under it, the rest.
			const label = asText(f.label);
			const [, name, about] = label.match(/^([\w.-]+): ([\s\S]+)$/) ?? label.match(/^([\w.-]+) \(([\s\S]+)\)$/) ?? [null, label, ""];
			const count = this.fields.length > 1 ? `${i + 1} of ${this.fields.length}` : "";
			// A secret is never shown: a dot for each character, so that you see it arrive.
			const shown = f.secret ? "•".repeat(Math.min(f.value.length, bar - 2)) : f.value.slice(-(bar - 2));
			const typed = shown || active ? `${c.yellow(shown)}${active ? c.inverse(" ") : ""}` : c.gray("empty");
			body.push("");
			const from = 1 + body.length;
			body.push(
				...wrapTextWithAnsi(active ? c.bold(c.accent(name)) : c.bold(name), inner - count.length - 2).map((l, n) => (n || !count ? l : `${l}${" ".repeat(Math.max(2, inner - visibleWidth(l) - count.length))}${c.gray(count)}`)),
				...(about ? wrapTextWithAnsi(about, inner) : []),
				`${active ? c.accent(">") : " "} ${c.bgPanel(`${typed}${" ".repeat(Math.max(0, bar - visibleWidth(typed)))}`)}`,
			);
			this.areas.push({ from, to: 1 + body.length, field: i });
		});
		if (this.fields.length) {
			const hint = !this.fields.some((f) => f.secret)
				? "Type it here and press enter. Without it, this cannot be allowed."
				: this.fields.length > 1
					? "Type or paste each one; tab goes to the next field. They are not shown, go into pine's .env file, and never reach the agent or the model."
					: "Type or paste it here. It is not shown, goes into pine's .env file, and never reaches the agent or the model.";
			body.push("", ...wrapTextWithAnsi(c.gray(hint), inner));
		}
		body.push("");
		// The buttons, wrapped onto a second line in a narrow window. Their places are kept for clicks:
		// two columns of border and padding, then the labels.
		const rows: string[] = [""];
		this.buttons = [];
		let col = 0;
		this.options.forEach((o, i) => {
			const w = o.label.length + 2;
			if (col > 0 && col + w > inner) {
				rows.push("");
				col = 0;
			}
			rows[rows.length - 1] += `${i === this.choice ? c.bgAccent(` ${o.label} `) : ` ${o.label} `}  `;
			this.buttons.push({ row: 1 + body.length + rows.length - 1, from: 2 + col, to: 2 + col + w, answer: o.answer });
			col += w + 2;
		});
		body.push(...rows);
		const pad = (l: string) => `${c.yellow("│")} ${l}${" ".repeat(Math.max(0, inner - visibleWidth(l)))} ${c.yellow("│")}`;
		return [c.yellow(`╭${"─".repeat(inner + 2)}╮`), ...body.map((l) => pad(truncateToWidth(l, inner))), c.yellow(`╰${"─".repeat(inner + 2)}╯`)];
	}
}

/** One-line summary of an approval for closed batch rows and inline notices. */
function tuiApprovalOneLine(req: any): string {
	const d = req?.details;
	if (!d?.headline) return oneLine(asText(req?.summary));
	if (req.tool === "bash" && d.code) return `bash: ${oneLine(asText(d.code))}`;
	return oneLine(asText(d.headline));
}

/** Structured approval lines for TUI dialogs (falls back to raw summary lines when no details). */
function tuiApprovalLines(req: any, width: number, maxLines = 12, indent = "  "): string[] {
	const d = req?.details;
	if (!d) return asText(req?.summary).split("\n").slice(0, 8).flatMap((l) => wrapTextWithAnsi(`${indent}${l}`, width)).slice(0, maxLines);
	const out: string[] = [];
	if (d.headline) out.push(...wrapTextWithAnsi(`${indent}${c.bold(asText(d.headline))}`, width));
	if (d.said) out.push(...wrapTextWithAnsi(`${indent}${c.gray(`${asText(req.agent)} says:`)} ${asText(d.said)}`, width));
	if (d.does) out.push(...wrapTextWithAnsi(`${indent}${c.gray(`pine sees: ${asText(d.does)}`)}`, width));
	if (Array.isArray(d.facts)) {
		for (const f of d.facts) out.push(...wrapTextWithAnsi(`${indent}${c.gray(`${asText(f.label)}:`)} ${asText(f.value)}`, width));
	}
	if (d.code) {
		for (const l of asText(d.code).split("\n").slice(0, 4)) out.push(...wrapTextWithAnsi(`${indent}  ${l}`, width));
	}
	if (d.more?.text) {
		const text = asText(d.more.text);
		const meta = text.includes("\n") ? `${text.split("\n").length} lines` : `${text.length} chars`;
		out.push(...wrapTextWithAnsi(`${indent}${c.gray(`${asText(d.more.label)} (${meta}):`)} ${c.gray(short(oneLine(text), 100))}`, width));
	}
	return out.slice(0, maxLines);
}

/** A request that a yes or a no answers, with nothing to type, pick or open first: several of these that wait are asked as one list. */
const isPlain = (req: any): boolean => !req.inputs?.length && !req.choices?.length && req.tool !== "sign_in";

/** How long after something new has joined a list its yes to all is not heard: a key meant for what was there must not allow what has just come. */
const SETTLE_MS = 500;

type ListAnswer = { later: true } | { ids: string[]; answer: "allow" | "always" | "deny" };

/**
 * Several requests that wait at once, asked as one: a row for each, closed until it is opened, with
 * what it warns of on the row. All are answered together, or the marked one by itself.
 */
class ApprovalsDialog implements Component {
	private items: () => any[];
	private done: (answer: ListAnswer) => void;
	/** The rows of the terminal: the list shows as much as fits, around the marked row. */
	private height: () => number;
	private marked = "";
	private opened = new Set<string>();
	private newest = "";
	private grewAt = 0;
	private buttons: Array<{ row: number; from: number; to: number; press: () => void }> = [];
	private headers: Array<{ row: number; id: string }> = [];

	constructor(items: () => any[], done: (answer: ListAnswer) => void, height: () => number) {
		this.items = items;
		this.done = done;
		this.height = height;
		this.look();
	}

	/** The requests as they are now, with the mark on one of them and the time of the latest arrival noted. */
	private look(): any[] {
		const reqs = this.items();
		const last = reqs.at(-1)?.id ?? "";
		if (last !== this.newest) [this.newest, this.grewAt] = [last, Date.now()];
		if (!reqs.some((r) => r.id === this.marked)) this.marked = reqs[0]?.id ?? "";
		return reqs;
	}

	private all(allow: boolean): void {
		const reqs = this.look();
		if (allow && Date.now() - this.grewAt < SETTLE_MS) return;
		this.done({ ids: reqs.map((r) => r.id), answer: allow ? "allow" : "deny" });
	}

	private one(answer: "allow" | "always" | "deny"): void {
		const req = this.look().find((r) => r.id === this.marked);
		if (req && (answer !== "always" || req.remember)) this.done({ ids: [req.id], answer });
	}

	private move(by: number): void {
		const reqs = this.look();
		const at = reqs.findIndex((r) => r.id === this.marked);
		this.marked = reqs[Math.max(0, Math.min(reqs.length - 1, at + by))]?.id ?? "";
	}

	private toggle(id: string, open = !this.opened.has(id)): void {
		if (open) this.opened.add(id);
		else this.opened.delete(id);
	}

	invalidate(): void {}

	handleMouse(e: any) {
		if (e.type === "wheel") this.move(e.direction === "up" || e.deltaY < 0 ? -1 : 1);
		if (e.type === "click" && e.button === "left") {
			this.buttons.find((x) => e.y === x.row && e.x >= x.from && e.x < x.to)?.press();
			const header = this.headers.find((x) => x.row === e.y);
			if (header) {
				this.marked = header.id;
				this.toggle(header.id);
			}
		}
		return { handled: true, render: true };
	}

	handleInput(data: string): void {
		if (matchesKey(data, "escape")) return this.done({ later: true });
		if (matchesKey(data, "up") || matchesKey(data, "shift+tab")) return this.move(-1);
		if (matchesKey(data, "down") || matchesKey(data, "tab")) return this.move(1);
		if (matchesKey(data, "enter") || data === " ") return this.toggle(this.marked);
		if (matchesKey(data, "right")) return this.toggle(this.marked, true);
		if (matchesKey(data, "left")) return this.toggle(this.marked, false);
		// A key held down answers once.
		if (isKeyRepeat(data)) return;
		if (data === "a") return this.all(true);
		if (data === "d") return this.all(false);
		if (data === "y") return this.one("allow");
		if (data === "n") return this.one("deny");
		if (data === "s") return this.one("always");
	}

	render(width: number): readonly string[] {
		const inner = Math.max(20, width - 4);
		const reqs = this.look();
		const agents = new Set(reqs.map((r) => r.agent)).size > 1;
		// What does not belong to the list: border, title, footer, and air around the dialog.
		const room = Math.max(6, this.height() - 11);
		// Each line of the list, and which request's header it is.
		const list: Array<{ text: string; header?: string }> = [];
		let from = 0;
		let to = 0;
		for (const req of reqs) {
			const marked = req.id === this.marked;
			const open = this.opened.has(req.id);
			if (marked) from = list.length;
			const marks = [req.critical ? c.red("[critical]") : "", req.tainted ? c.red("[after outside content]") : "", req.holds ? c.yellow(`[for ${asText(req.holds)}]`) : ""].filter(Boolean).join(" ");
			list.push({ text: `${marked ? c.accent("›") : " "} ${open ? "▾" : "▸"} ${c.bold(asText(req.tool))}${agents ? ` ${c.gray(asText(req.agent))}` : ""} ${marks}`, header: req.id });
			// Short headline so a closed row is immediately scannable.
			const about = wrapTextWithAnsi(tuiApprovalOneLine(req), inner - 4);
			if (!open) list.push(...about.slice(0, 2).map((l, i) => ({ text: `    ${c.gray(i === 1 && about.length > 2 ? `${truncateToWidth(l, inner - 6)} …` : l)}`, header: req.id })));
			else {
				const why = [
					...wrapTextWithAnsi(c.gray(`Why you are asked: ${asText(req.why)}`), inner - 4),
					...(req.holds ? wrapTextWithAnsi(c.gray(`"Allow" holds for ${asText(req.holds)}: you are not asked about it again there.`), inner - 4) : []),
					...(req.remember ? wrapTextWithAnsi(c.gray(`"Always here" stops asking about ${asText(req.remember)} in this conversation.`), inner - 4) : []),
				];
				const full = req.details ? tuiApprovalLines(req, inner - 4, 24, "") : asText(req.summary).split("\n").flatMap((l) => wrapTextWithAnsi(l, inner - 4));
				const shown = Math.max(3, Math.min(12, room - why.length - 3));
				list.push(...[...full.slice(0, shown), ...(full.length > shown ? [c.gray(`… ${full.length - shown} more lines`)] : []), "", ...why, c.accent(`y allow · ${req.remember ? "s always here · " : ""}n deny`), ""].map((l) => ({ text: `    ${l}` })));
			}
			if (marked) to = list.length;
		}
		// The part that is shown holds the marked request, from its header on.
		// Scrolled no further than the marked request's last line needs, and never past its header.
		const start = Math.max(0, Math.min(from, to - room));
		const part = list.slice(start, start + room);
		const body = [c.bold(c.yellow(reqs.length === 1 ? "Approval needed" : `${reqs.length} approvals needed`)), c.gray("enter opens the marked one · ↑↓ move · y / n answer it alone"), ""];
		if (start > 0) body.push(c.gray("  ↑ more"));
		this.headers = [];
		for (const line of part) {
			// One line of border above the body.
			if (line.header) this.headers.push({ row: 1 + body.length, id: line.header });
			body.push(line.text);
		}
		if (start + room < list.length) body.push(c.gray("  ↓ more"));
		body.push("");
		this.buttons = [];
		const options = [
			{ label: "Allow all (a)", press: () => this.all(true) },
			{ label: "Deny all (d)", press: () => this.all(false) },
			{ label: "Later (esc)", press: () => this.done({ later: true }) },
		];
		let row = "";
		let col = 0;
		for (const o of options) {
			const w = o.label.length + 2;
			if (col > 0 && col + w > inner) {
				body.push(row);
				[row, col] = ["", 0];
			}
			row += ` ${o.label}   `;
			this.buttons.push({ row: 1 + body.length, from: 2 + col, to: 2 + col + w, press: o.press });
			col += w + 2;
		}
		body.push(row);
		const pad = (l: string) => `${c.yellow("│")} ${l}${" ".repeat(Math.max(0, inner - visibleWidth(l)))} ${c.yellow("│")}`;
		return [c.yellow(`╭${"─".repeat(inner + 2)}╮`), ...body.map((l) => pad(truncateToWidth(l, inner))), c.yellow(`╰${"─".repeat(inner + 2)}╯`)];
	}
}

/**
 * An agent's question (its `question` tool) as the conversation shows it: the header, the text, and
 * the answers it offers one to a line with their numbers, what each means under it. The owner
 * answers by a message like any other. `hint` says how, and is given only while the question is
 * open: what a digit does depends on that.
 */
function questionText(q: AskedQuestion, n: number, hint?: string): string {
	const header = String(q.header ?? "").trim();
	const lines = [`${c.accent("?")} ${c.accent(`Q${n}`)} ${header ? `${c.inverse(` ${asText(header)} `)} ` : ""}${c.bold(asText(q.question))}`];
	if (q.media?.length) lines.push(c.gray(`   Media: ${q.media.map((m) => `[${asText(m)}]`).join(" ")}`));
	(q.options ?? []).forEach((option, i) => {
		const mediaRef = option.media;
		lines.push(`   ${i + 1}  ${asText(option.label)}${mediaRef ? c.gray(` [${asText(mediaRef)}]`) : ""}`);
		if (option.description) lines.push(c.gray(`      ${asText(option.description)}`));
	});
	if (hint) lines.push(c.gray(`  ${hint}`));
	return lines.join("\n");
}

/**
 * The screen, with one addition: while a menu or question is open, a click next to it goes to the
 * app (which closes the menu) instead of to whatever lies underneath.
 */
class Screen extends TuiAltScreen {
	onOutside?: (e: any) => boolean;
	/** The terminal said that its window came to the front, or went from it. */
	onFocus?: (focused: boolean) => void;

	constructor(...args: ConstructorParameters<typeof TuiAltScreen>) {
		super(...args);
		// The library takes these two reports for itself before anything else sees them; it is asked first here.
		const own = (this as any).handleViewportInput;
		if (typeof own === "function") {
			(this as any).handleViewportInput = (data: string) => {
				if (data === "\x1b[I" || data === "\x1b[O") this.onFocus?.(data === "\x1b[I");
				return own.call(this, data);
			};
		}
	}

	protected override dispatchMouseToOverlay(event: any): any {
		const r = super.dispatchMouseToOverlay(event);
		return !r.hit && this.onOutside?.(event) ? { hit: true } : r;
	}

	/**
	 * A real picture is drawn above all text, so it would lie across a menu opened over it. Pictures
	 * that a menu or dialog covers are drawn as text for as long as it is there.
	 */
	protected override compositeOverlays(lines: string[], width: number, height: number): string[] {
		const out = super.compositeOverlays(lines, width, height);
		const boxes: Array<{ row: number; col: number; width: number; height: number }> = (this as any).renderedOverlayLayouts ?? [];
		if (!boxes.length) return out;
		// Overlays are placed from the top of the visible screen; `lines` may be longer than that.
		const top = Math.max(0, out.length - height);
		const asText = picturesAsText(lines, (row, col, w, h) => boxes.some((b) => row < top + b.row + b.height && top + b.row < row + h && col < b.col + b.width && b.col < col + w));
		return asText === lines ? out : super.compositeOverlays([...asText], width, height);
	}
}

export interface TuiOptions {
	client: Client;
	terminal: Terminal;
	/** Called once when the user quits. */
	onQuit?: () => void | Promise<void>;
	/** Shown in the footer, for example "embedded daemon". */
	mode?: string;
	/** Hands a video or sound file to a player when "open in player" is clicked. Default: the system's player. */
	openFile?: (file: string) => void;
	/** What plays a sound in the conversation. Default: what the system has (see soundPlayer). */
	soundPlayer?: SoundPlayer;
	/** What listens when the owner dictates a message. Default: what the system has (see voiceTools). */
	voice?: VoiceTools;
	/** Opens a web address when it is clicked. Default: the system's browser. */
	openUrl?: (url: string) => void;
	/** Saves the picture that is on the clipboard as a file and resolves with its path, or with nothing when there is none. Default: the system's clipboard. */
	clipboardImage?: () => Promise<string | undefined>;
	/** Puts text on the clipboard; resolves with true, or with what went wrong. Default: the system's clipboard program. */
	copy?: (text: string) => Promise<true | string>;
	/** Lets the user pick a folder; resolves with nothing when they do not. Default: the system's folder chooser (macOS). */
	chooseFolder?: () => Promise<string | undefined>;
	/** The folder pine was started in, offered in the folder menu. Default: the process's. */
	cwd?: string;
	/**
	 * The short name of another machine whose pine this UI shows (`pine --ssh`). Its folders are
	 * paths there: they are passed on as typed, never looked up or picked on this computer.
	 */
	remote?: string;
	/** Called after consecutive SSE failures so a remote SSH tunnel can reconnect. */
	onStreamLost?: (times: number) => void;
	/** Lets the remote SSH supervisor report transient reconnect or fatal failures to the status bar. */
	bindRemoteStatus?: (fn: (state: { kind: "reconnecting" | "fatal"; message?: string } | undefined) => void) => void;
	/** MCP server administration that needs this machine: connection states and browser sign-in. */
	mcp?: {
		/** The configured servers. `states` also asks each one whether it connects, which takes a moment. */
		list(states?: boolean): Promise<Array<{ name: string; scope: string; session?: string; agents: string[]; target: string; state?: string }>>;
		login(name: string, onOutput: (text: string) => void): Promise<number>;
	};
}

/** The terminal UI: one tab per conversation, a live event tab, slash commands, approval prompts. */
export class PineTui {
	client: Client;
	tui: Screen;
	private editor: Editor;
	private header: Component;
	private status: Component;
	private footer: Component;
	private dock: VStack;
	private tabs: Tab[] = [];
	private active!: Tab;
	private nextTabId = 1;
	private agents: AgentInfo[] = [];
	private commands: Command[] = [];
	private connected = false;
	private connBanner: "hidden" | "reconnecting" | "restored" | "fatal" = "hidden";
	private connGraceTimer?: NodeJS.Timeout;
	private connRestoredTimer?: NodeJS.Timeout;
	private hadConnection = false;
	private notice = "";
	private noticeTimer?: NodeJS.Timeout;
	/** Dictating a message: what listens, what stood in the input before, and how far it is. */
	private voice?: { listening?: Listening; before: string; state: "starting" | "listening" | "finishing"; fetching?: boolean };
	private voiceTools?: VoiceTools;
	/** The language to listen for, when the owner named one (/voice de-DE). Default: the system's. */
	private voiceLanguage?: string;
	private spinner?: NodeJS.Timeout;
	private watching?: NodeJS.Timeout;
	private frame = 0;
	private unsubscribe?: () => void;
	/** `waits`: a question to the owner that is still open on the daemon's side. A click beside it does not close it. */
	/** `of`: the tab whose plain requests the dialog asks about, which others of that tab join; `list`: it is a list of them. */
	private dialog?: { id: string; handle: OverlayHandle; dismiss(): void; waits?: boolean; of?: Tab; list?: boolean };
	/** When a menu or question last closed. A key that closed it is not also a key for what lies under it. */
	private dialogClosedAt = 0;
	/** The requests whose dialog was opened once. One that arrived while another dialog was open is not among them, and is asked when that one is gone. */
	private asked = new Set<string>();
	/** Videos fetched from the daemon, as files for ffmpeg and the player. Removed when the UI closes. */
	private mediaDir?: string;
	private mediaCount = 0;
	private headerHits: Hit[] = [];
	private footerHits: Hit[] = [];
	private attachHits: Hit[] = [];
	private attach: Component;
	private sessionModes = new Map<string, string>();
	private lastCtrlC = 0;
	private taints = new Map<string, string>();
	/** The pinned conversations of the agents that have a tab ("agent:session"): a tab of one shows the mark of a kept conversation. */
	private pins = new Set<string>();
	private names = new Map<string, string>();
	private topics = new Map<string, string>();
	private convs = new Map<string, Conversation[]>();
	private bypassWhenTainted = false;
	private opts: TuiOptions;
	private stopped = false;
	private terminalStarted = false;
	/** While the tabs of last time are being opened again. */
	private restoring = false;
	/** The pane beside a conversation: changes, files, tool output. */
	private code: CodePane;
	private codeOpen = false;
	private codeRule: Component = { invalidate() {}, render: () => RULE };
	/** Whether the terminal's window is in front (terminals that do not say are taken to be). */
	private focused = true;
	/** Whether to call for attention when something ends or waits while the window is not in front. */
	private notify = true;
	private toolCalls: ToolCalls = "standard";
	private skillsCache = new Map<string, SkillEntry[]>();
	private skillsEpoch = 0;

	constructor(opts: TuiOptions) {
		this.opts = opts;
		this.client = opts.client;
		this.tui = new Screen(opts.terminal, false, undefined, {
			mouse: true,
			openUrl: (url) => this.open(url),
			// With the mouse in use by the UI, selecting text is the UI's job too: what you drag over is copied.
			copyOnSelect: true,
			copySelection: (text) => this.copyText(text),
		});
		this.editor = new Editor(this.tui, editorTheme, { paddingX: 1, autocompleteMaxVisible: 8 });
		this.editor.onSubmit = (text) => void this.submit(text);
		this.editor.onChange = (text) => {
			const cur = (this.editor as any).getCursor?.() as { line: number; col: number } | undefined;
			const lines = (this.editor as any).getLines?.() as string[] | undefined;
			const before = cur && lines ? [...lines.slice(0, cur.line), (lines[cur.line] ?? "").slice(0, cur.col)].join("\n") : text;
			const tok = slashTokenAt(before);
			const submenu = isSkillSubmenu(text) || Boolean(tok && isSkillSubmenu(tok.token));
			if (submenu && !this.editor.isShowingAutocomplete()) queueMicrotask(() => (this.editor as any).tryTriggerAutocomplete?.());
		};
		this.header = clickable((w) => this.renderHeader(w), () => this.headerHits);
		this.status = { invalidate: () => {}, render: (w) => this.renderStatus(w) };
		this.attach = clickable((w) => this.renderAttachments(w), () => this.attachHits);
		this.footer = clickable((w) => this.renderFooter(w), () => this.footerHits);
		this.dock = new VStack([
			{ component: this.status, shrink: 1, minSize: 0 },
			{ component: this.attach, shrink: 1, minSize: 0 },
			{ component: new WithMicrophone(this.editor, () => this.active?.kind === "chat" && this.canListen(), () => this.voice !== undefined, () => void this.dictate(), () => this.tui.setFocus(this.editor)), shrink: 1, minSize: 3 },
			{ component: this.footer, shrink: 1, minSize: 0 },
		]);
		this.code = new CodePane({
			client: this.client,
			redraw: () => this.tui.requestRender(),
			close: () => this.showCode(false),
			target: () => (this.codeOpen && !this.stopped && this.active?.kind === "chat" ? { agent: this.active.agent, session: this.active.session } : undefined),
			steps: () => (this.active?.kind === "chat" ? this.active.todo?.items : undefined),
		});
		this.defineCommands();
		this.editor.setAutocompleteProvider(
			new Mentions(
				new CombinedAutocompleteProvider(this.commands, process.cwd(), null),
				async (query) => {
					const t = this.active;
					if (t?.kind !== "chat") return [];
					const files = (await this.client.find(t.agent, t.session, query)).files;
					for (const f of files) t.files.add(f);
					return files;
				},
				async () => {
					const t = this.active;
					if (t?.kind !== "chat") return [];
					const list = this.skillsCache.get(this.skillKey(t)) ?? (await this.refreshSkills(t));
					return activeSkillsFor(list, t.agent, t.session);
				},
			),
		);
		this.tui.addInputListener((data) => (this.onKey(data) ? { consume: true } : undefined));
		// A menu or question is modal: a click beside it does not reach the tabs and the bar
		// underneath. It closes a menu. It does not close a question that waits for the owner's
		// answer: a click into the window must not make it vanish, and an unanswered question
		// counts as a no when its time is up. The wheel still scrolls.
		this.tui.onFocus = (focused) => void (this.focused = focused);
		this.tui.onOutside = (e) => {
			if (!this.dialog || e.type === "wheel") return false;
			if (e.type === "click" && e.button === "left" && !this.dialog.waits) this.dialog.dismiss();
			return true;
		};
		// Addresses are always printed in full, so what is clicked is what is opened; a link whose text
		// hides its target would be an easy trick for a web page to play through an agent's answer.
		setCapabilities({ ...getCapabilities(), hyperlinks: false });

	}

	private skillKey(tab: Pick<Tab, "agent" | "session" | "folder">): string {
		return `${tab.agent}\0${tab.session}\0${tab.folder ?? ""}`;
	}

	private invalidateSkills(): void {
		this.skillsEpoch++;
		this.skillsCache.clear();
	}

	private async refreshSkills(tab: Tab | undefined = this.active): Promise<SkillEntry[]> {
		if (tab?.kind !== "chat") return [];
		const key = this.skillKey(tab);
		const epoch = this.skillsEpoch;
		const list = await this.client.skills(tab.agent, tab.session).catch(() => undefined);
		if (!list || epoch !== this.skillsEpoch) return this.skillsCache.get(key) ?? [];
		if (this.skillsCache.size >= 50 && !this.skillsCache.has(key)) {
			const oldest = this.skillsCache.keys().next().value;
			if (oldest !== undefined) this.skillsCache.delete(oldest);
		}
		this.skillsCache.set(key, list);
		return list;
	}

	async start(): Promise<void> {
		this.agents = await this.client.agents();
		if (this.stopped) return;
		if (!this.agents.length) throw new Error("the daemon has no agents");
		const first = this.agents.find((a) => a.main) ?? this.agents[0];
		// Don't start accepting keys or events until a tab can take them.
		const saved = await this.client.tabs().catch(() => ({ tabs: [] as Array<{ agent: string; session: string }>, active: 0, code: false, notify: true }));
		if (this.stopped) return;
		this.opts.bindRemoteStatus?.((st) => {
			if (this.stopped) return;
			if (st?.kind === "fatal") {
				clearTimeout(this.connGraceTimer);
				clearTimeout(this.connRestoredTimer);
				this.connBanner = "fatal";
				if (st.message) this.flash(st.message, 8000);
				this.tui.requestRender();
			} else if (st?.kind === "reconnecting" && this.hadConnection && this.connBanner === "hidden") {
				clearTimeout(this.connRestoredTimer);
				clearTimeout(this.connGraceTimer);
				this.connGraceTimer = setTimeout(() => {
					if (!this.stopped && !this.connected && this.connBanner === "hidden") {
						this.connBanner = "reconnecting";
						this.tui.requestRender();
					}
				}, 1500);
			}
		});
		this.unsubscribe = this.client.subscribe(
			(e) => this.onEvent(e),
			(up) => {
				const back = up && !this.connected;
				this.connected = up;
				if (up) {
					this.hadConnection = true;
					clearTimeout(this.connGraceTimer);
					this.connGraceTimer = undefined;
					const wasShown = this.connBanner === "reconnecting" || this.connBanner === "fatal";
					// What was asked while the line was down, or by a daemon that has since been restarted,
					// is no longer open: a question nobody can answer must not stay on screen.
					if (back) {
						void this.dropAnswered().finally(() => {
							if (this.stopped || !this.connected || !wasShown) return;
							this.connBanner = "restored";
							this.tui.requestRender();
							clearTimeout(this.connRestoredTimer);
							this.connRestoredTimer = setTimeout(() => {
								if (!this.stopped && this.connBanner === "restored") {
									this.connBanner = "hidden";
									this.tui.requestRender();
								}
							}, 2500);
						});
					} else if (wasShown) {
						this.connBanner = "hidden";
					}
				} else if (this.hadConnection && this.connBanner !== "fatal") {
					clearTimeout(this.connRestoredTimer);
					this.connRestoredTimer = undefined;
					if (this.connBanner === "restored") this.connBanner = "hidden";
					if (!this.connGraceTimer && this.connBanner === "hidden") {
						this.connGraceTimer = setTimeout(() => {
							this.connGraceTimer = undefined;
							if (!this.stopped && !this.connected && this.connBanner === "hidden") {
								this.connBanner = "reconnecting";
								this.tui.requestRender();
							}
						}, 1500);
					}
				}
				this.tui.requestRender();
			},
			(times) => this.opts.onStreamLost?.(times),
		);
		this.terminalStarted = true;
		this.tui.start();
		let lastQueuedSec = 0;
		this.spinner = setInterval(() => {
			if (this.tabs.some((t) => t.running.size || t.children.size)) {
				this.frame++;
				this.tui.requestRender();
				return;
			}
			if (this.tabs.some((t) => t.queued.size)) {
				const sec = Math.floor(Date.now() / 1000);
				if (sec !== lastQueuedSec) {
					lastQueuedSec = sec;
					this.tui.requestRender();
				}
			}
		}, 120);
		this.spinner.unref?.();
		// What a conversation's commands left running is not an event: it is asked for on the timer
		// only while something is running, right after a turn, or while the Running pane is open.
		this.watching = setInterval(() => this.tickPrograms(), 3000);
		this.watching.unref?.();
		// The same tabs as last time, in the same order.
		this.notify = saved.notify !== false;
		const again = saved.tabs.filter((t) => this.agents.some((a) => a.id === t.agent));
		this.restoring = true;
		try {
			if (!again.length) await this.openTab(first.id, "main");
			for (const t of again) {
				if (this.stopped) return;
				await this.openTab(t.agent, t.session);
			}
			if (this.stopped) return;
			const chats = this.tabs.filter((t) => t.kind === "chat");
			if (again.length && chats[saved.active]) this.activate(chats[saved.active]);
		} finally {
			this.restoring = false;
		}
		if (saved.code) this.showCode(true);
		this.saveTabs();
		void this.refreshTaints();
		void this.refreshPins();
		void this.refreshToolCalls();
		// Waited for: it is said before the owner writes, so that it never lands in the middle of a turn's work.
		await this.tellNotices();
	}

	/**
	 * What pine has to tell or ask at a start (src/notices.ts), said in the conversation in front in a terminal's
	 * words: pine's own text, and the command that does it. What pine needs is said at every start until it is
	 * there. An offer is said once, and saying it is its answer. What only the Pine app shows (a view) is left to it.
	 */
	private async tellNotices(): Promise<void> {
		const got = await this.client.notices().catch(() => undefined);
		for (const n of got?.notices ?? []) {
			if ((n.here && this.opts.remote) || n.action?.do === "views") continue;
			this.say(this.active, `${c.yellow(c.bold(n.title))}\n${n.text}${n.terminal ? `\n${c.gray("In a terminal:")} ${c.cyan(n.terminal)}` : ""}`);
			if (n.kind !== "needed") void this.client.answerNotice(n.id, n.kind === "news" ? "seen" : "later").catch(() => {});
		}
		this.tui.requestRender();
	}

	private async refreshToolCalls(): Promise<void> {
		const now = (await this.client.settings().catch(() => [])).find((s) => s.key === "ui.toolCalls")?.now;
		const mode = TOOL_CALLS.find((m) => m === now) ?? "standard";
		if (mode === this.toolCalls) return;
		this.toolCalls = mode;
		this.tui.requestRender();
	}

	/** Remember which conversations are open, so that the next start opens the same tabs. */
	private saveTabs(): void {
		if (this.restoring || this.stopped) return;
		const chats = this.tabs.filter((t) => t.kind === "chat");
		void this.client.saveTabs(chats.map((t) => ({ agent: t.agent, session: t.session })), Math.max(0, chats.indexOf(this.active)), this.codeOpen, this.notify).catch(() => {});
	}

	async stop(): Promise<void> {
		if (this.stopped) return;
		this.stopped = true;
		clearInterval(this.spinner);
		clearInterval(this.watching);
		clearTimeout(this.noticeTimer);
		clearTimeout(this.connGraceTimer);
		clearTimeout(this.connRestoredTimer);
		// Leaving keeps every conversation as it is: the same tabs open again next time.
		try {
			this.unsubscribe?.();
			this.code.stop();
			stopVideos();
			stopSounds();
			this.endDictating();
		} finally {
			// A locked temporary file must never strand the terminal in raw mode or keep the daemon alive.
			try {
				if (this.terminalStarted) this.tui.stop();
			} finally {
				if (this.mediaDir) await fs.promises.rm(this.mediaDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
				await this.opts.onQuit?.();
			}
		}
	}

	/**
	 * Where the UI stands, as values: its tabs in their order, which one is in front, which kind of dialog is
	 * open (a question that waits for the owner, a menu, the list of conversations), whether the pane beside
	 * the conversation is, and how far dictating a message is. For tests, which go by this and not by where on
	 * the screen something is drawn.
	 */
	state(): { tabs: Array<{ kind: Tab["kind"]; agent: string; session: string }>; front: number; dialog?: "asks" | "menu" | "conversations"; pane: boolean; voice?: "starting" | "listening" | "finishing"; connected: boolean } {
		const dialog = !this.dialog ? undefined : this.dialog.waits ? "asks" : this.dialog.id === "conversations" ? "conversations" : "menu";
		return { tabs: this.tabs.map(({ kind, agent, session }) => ({ kind, agent, session })), front: this.tabs.indexOf(this.active), dialog, pane: this.codeOpen, voice: this.voice?.state, connected: this.connected };
	}

	/** What is on screen, without colors. For tests and debugging. */
	screen(): string[] {
		this.tui.renderNow(true);
		return this.tui.getScreenLines().map((l) => stripTerminalSequences(l).replace(/\s+$/, ""));
	}

	// ---- tabs ------------------------------------------------------------------------------------

	private newTab(kind: Tab["kind"], agent: string, session: string): Tab {
		const doc = new Doc();
		const scroll = new ScrollView(doc, { follow: "end", primary: true, overscroll: "chain", scrollbar: "auto" });
		// A conversation can have the code pane beside it: half the width each, or the pane alone where that is too narrow.
		const beside = kind === "chat";
		doc.asText = () => beside && this.codeOpen;
		const body = beside ? new Split(scroll, this.codeRule, this.code.component, () => this.codeOpen, () => this.opts.terminal.columns) : scroll;
		const tab: Tab = {
			id: this.nextTabId++, kind, agent, session, doc, scroll,
			layout: new VStack([
				{ component: this.header, basis: "auto", grow: 0, shrink: 0 },
				{ component: body, basis: 0, grow: 1, shrink: 1, minSize: 1 },
				{ component: this.dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
			]),
			roots: new Set(), running: new Set(), queued: new Map(), awaiting: [], blocks: new Map(), btws: new Map(), thoughts: new Map(), tools: new Map(), streamed: new Map(), approvals: new Map(), baseDepth: 0, children: new Map(), recentChildren: [],
			unread: false, startedAt: 0, toolCalls: 0, tokens: { input: 0, output: 0, cached: 0 }, thinking: false, lines: [], attachments: [], pauseNoted: false, files: new Set(),
		};
		this.tabs.push(tab);
		return tab;
	}

	/** `front: false` opens it behind the tab the owner is in, marked as having something new. */
	async openTab(agent: string, session: string, front = true): Promise<void> {
		if (!this.agents.some((a) => a.id === agent)) this.agents = await this.client.agents().catch(() => this.agents);
		if (this.stopped) return;
		const existing = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
		if (existing) return front ? this.activate(existing) : undefined;
		if (!this.agents.some((a) => a.id === agent)) return this.flash(`there is no agent called ${agent}`);
		const tab = this.newTab("chat", agent, session);
		if (front) this.activate(tab);
		else {
			tab.unread = true;
			this.saveTabs();
		}
		if (!this.restoring) void this.refreshPins();
		const info = this.agents.find((a) => a.id === agent);
		const [folder, model, reasoning, mode, worktree, goal, swarm] = await Promise.all([
			this.client.folder(agent, session).catch(() => undefined),
			this.client.sessionModel(agent, session).catch(() => undefined),
			this.client.sessionThinking(agent, session).catch(() => undefined),
			this.client.sessionMode(agent, session).catch(() => undefined),
			this.client.worktree(agent, session).catch(() => undefined),
			this.client.goal(agent, session).catch(() => undefined),
			this.client.swarm(agent, session).catch(() => undefined),
		]);
		if (this.stopped || !this.tabs.includes(tab)) return;
		if (tab.folder === undefined) tab.folder = folder?.folder;
		if (tab === this.active) void this.refreshSkills(tab);
		if (tab.model === undefined) tab.model = model?.override;
		if (tab.reasoning === undefined) tab.reasoning = reasoning?.override;
		if (tab.mode === undefined) tab.mode = mode?.override;
		tab.worktree = brief(worktree?.worktree);
		tab.goal = goal?.goal;
		tab.swarm = swarm?.swarm;
		this.say(tab, c.gray(`${c.bold(agent)}${info?.description ? ` · ${info.description}` : ""}\nsession ${session} · model ${this.modelOf(tab) ?? "?"}${tab.folder ? ` · works in ${tilde(tab.folder)}` : ""}${tab.worktree ? ` (worktree ${tab.worktree.branch} of ${tab.worktree.base})` : ""} · type a message, / for commands, or click the bar below`));
		try {
			const history = (await this.client.history(agent, session)).filter((t) => isConversationTurn(t)).reverse();
			if (this.stopped || !this.tabs.includes(tab)) return;
			// The main agent's main conversation begins with pine's welcome while nothing was said in it: in a terminal it
			// would stand between the line above and what was said, every time. pine's home is where the main agent's
			// folder lies (agents/main/workspace).
			if (!history.length && info?.main && session === "main") this.say(tab, welcome(info.id, info.modelProblem, tilde(path.dirname(path.dirname(path.dirname(info.workspace))))));
			if (history.length) this.say(tab, c.gray(`── earlier in this session (${history.length}) ──`));
			this.renderHistory(tab, history);
			this.takeStats(tab, history.at(-1)?.meta?.stats);
			// What the agent listed for itself and has not finished is still its plan.
			const steps = await this.client.todos(agent, session).catch(() => []);
			if (steps.some((t) => t.status !== "done")) this.showSteps(tab, -1, steps);
			if (history.length) this.say(tab, c.gray("── now ──"));
			if (tab.goal) this.say(tab, this.goalLine(tab.goal, true));
			if (tab.swarm && tab.swarm.status !== "done") this.say(tab, this.swarmLine(tab.swarm, true));
		} catch (e) {
			this.say(tab, c.red(`could not load history: ${errText(e)}`));
		}
		this.tui.requestRender();
	}

	/**
	 * Open a tab on one task, typically a sub-agent: what it was given, what it thought and wrote,
	 * every tool call with the start of its result. A running task is followed live.
	 */
	async openTask(id: number): Promise<void> {
		const existing = this.tabs.find((t) => t.kind === "task" && t.task === id);
		if (existing) return this.activate(existing);
		let data: Awaited<ReturnType<Client["transcript"]>>;
		try {
			data = await this.client.transcript(id);
		} catch (e) {
			return this.flash(`task #${id}: ${errText(e)}`);
		}
		if (this.stopped) return;
		const opened = this.tabs.find((t) => t.kind === "task" && t.task === id);
		if (opened) return this.activate(opened);
		const { task, entries } = data;
		const tab = this.newTab("task", task.agent, task.session);
		tab.task = id;
		tab.baseDepth = task.depth;
		tab.roots.add(id);
		this.activate(tab);
		const who = task.kind === "subagent" ? `sub-agent of ${task.agent}` : task.kind === "delegate" ? `${task.agent}, on a task from ${task.meta.chain?.at(-1) ?? "another agent"}` : task.kind === "thread" ? `${task.agent} (${task.session}), ${threadFrom(task.meta.from, task.agent)}` : task.agent;
		const model = data.model ?? task.meta.used?.model ?? task.meta.model;
		const thinking = data.thinking ?? task.meta.used?.thinking ?? task.meta.thinking;
		const spec = [model, thinking ? `reasoning ${thinking}` : ""].filter(Boolean).join(" · ");
		const live = task.status === "running" || task.status === "pending";
		this.say(tab, c.gray(`${c.bold(who)} · task #${id}${task.parent !== undefined ? ` · started by task #${task.parent}` : ""} · ${task.status}${spec ? ` · ${spec}` : ""}\nsession ${task.session} · this tab shows the work and takes no messages${live ? " · esc stops this task" : ""}`));
		if (entries.length) for (const e of entries) this.renderEntry(tab, e);
		else {
			// No session file (not started yet, or cleared): what the task list knows.
			this.user(tab, task.prompt, "task");
			if (task.result && !silent(task.result)) this.add(tab, new Answer(task.result));
		}
		if (live) {
			tab.running.add(id);
			tab.startedAt = task.started ?? Date.now();
		} else this.say(tab, c.gray(this.taskSummary(task.status, task.meta.stats, task.error)));
		tab.scroll.scrollToEnd();
		this.tui.requestRender();
	}

	private taskSummary(status: string, stats: Task["meta"]["stats"], error?: string): string {
		const parts = [status, ...(stats ? [`${Math.round(stats.ms / 100) / 10} s`, `${stats.tools.length} tool call${stats.tools.length === 1 ? "" : "s"}`, `${stats.input + (stats.cached ?? 0)}↑ ${stats.output}↓`, ...(speedText(speedOf(stats.timing)) ? [speedText(speedOf(stats.timing))] : [])] : []), ...(error ? [error] : [])];
		return `── ${parts.join(" · ")} ──`;
	}

	private renderEntry(tab: Tab, e: TranscriptEntry): void {
		if (e.kind === "user") return this.user(tab, e.text ?? "", "task");
		if (e.kind === "text") {
			this.add(tab, new Answer(e.text ?? ""));
			return this.answerPictures(tab, tab.agent, e.text, false);
		}
		if (e.kind === "thinking") {
			const thought = this.thought(tab);
			thought.append(e.text ?? "");
			return thought.finish(null);
		}
		const mark = e.ok === undefined ? c.yellow("●") : e.ok ? c.green("✓") : c.red("✗");
		const took = e.ms !== undefined ? c.gray(` ${e.ms < 1000 ? `${Math.round(e.ms)} ms` : `${(e.ms / 1000).toFixed(1)} s`}`) : "";
		const result = e.result ? `\n  ${(e.ok === false ? c.red : c.gray)(short(oneLine(e.result), 240))}` : "";
		this.say(tab, `${mark} ${c.bold(e.tool ?? "")}${e.subject ? ` ${c.gray(short(oneLine(e.subject), 100))}` : ""}${took}${result}`, false);
		for (const id of e.images ?? []) this.picture(tab, `from ${e.tool}`, () => this.client.toolImage(id));
	}

	private openEvents(): void {
		let tab = this.tabs.find((t) => t.kind === "events");
		if (!tab) {
			tab = this.newTab("events", "events", "");
			tab.log = new Text(c.gray("Live events. Agent text deltas are left out."), 1, 0);
			tab.doc.addChild(tab.log);
		}
		this.activate(tab);
	}

	private activate(tab: Tab): void {
		this.active = tab;
		tab.unread = false;
		this.tui.setLayoutRoot(tab.layout);
		this.tui.setFocus(this.editor);
		tab.scroll.scrollToEnd();
		if (this.codeOpen) this.code.show();
		this.tui.requestRender();
		this.saveTabs();
		if (tab.kind === "chat") void this.refreshSkills(tab);
		const waiting = [...tab.approvals.values()][0];
		if (waiting && !this.dialog) this.ask(tab, waiting.req);
	}

	private cycle(by: number): void {
		const i = this.tabs.indexOf(this.active);
		this.activate(this.tabs[(i + by + this.tabs.length) % this.tabs.length]);
	}

	/**
	 * The tab of a conversation other than an agent's main one is closed: what it was subscribed to
	 * on its own ends, the conversation itself stays in the agent's list. (The main conversation is
	 * the agent; its subscriptions stay.)
	 */
	private async endLocal(tab: Tab, say = true): Promise<void> {
		if (tab.kind !== "chat" || tab.session === "main" || this.tabs.some((t) => t !== tab && t.kind === "chat" && t.agent === tab.agent && t.session === tab.session)) return;
		const ended = (await this.client.closeSession(tab.agent, tab.session).catch(() => ({ unsubscribed: [] as string[] }))).unsubscribed;
		if (ended.length && say) this.flash(`closed ${tab.agent}·${tab.session}: the subscription${ended.length === 1 ? "" : "s"} to ${ended.join(", ")} ended with it`, 6000);
	}

	private dropTab(tab: Tab): void {
		const i = this.tabs.indexOf(tab);
		if (i < 0) return;
		this.tabs.splice(i, 1);
		tab.doc.clear();
		if (tab.kind === "chat") this.code.forget(tab, true);
	}

	private closeTab(tab: Tab): void {
		if (this.tabs.length === 1) return this.flash("the last tab stays open; /quit leaves");
		const i = this.tabs.indexOf(tab);
		if (i < 0) return;
		this.dropTab(tab);
		void this.endLocal(tab);
		if (this.active === tab) this.activate(this.tabs[Math.max(0, i - 1)]);
		else {
			this.tui.requestRender();
			this.saveTabs();
		}
	}

	// ---- the code pane and the folder of a conversation -------------------------------------------

	/** Open or close the pane beside the conversation, optionally on one of its views. */
	private showCode(open: boolean, view?: PaneView | "turn" | { file: string }): void {
		this.codeOpen = open;
		if (!open) this.code.stop();
		else if (view === "turn") this.code.showTurn();
		else if (typeof view === "object") this.code.showFile(view.file);
		else this.code.show(view);
		// Pictures change between real ones and text with the pane; what was drawn is drawn anew.
		for (const t of this.tabs) t.doc.invalidate();
		this.tui.requestRender(true);
		this.saveTabs();
	}

	/** Give a conversation a folder to work in, or with `null` take it back to the agent's own workspace. */
	private async setFolder(tab: Tab, folder: string | null): Promise<void> {
		if (tab.kind !== "chat") return;
		let now: string | undefined;
		try {
			// On another machine a path is that machine's, and its pine makes it whole (~ is the home there).
			now = (await this.client.setFolder(tab.agent, tab.session, folder ? (this.opts.remote ? folder : path.resolve(expandHome(folder))) : null)).folder;
		} catch (e) {
			return void this.say(tab, c.red(`the folder was not changed: ${errText(e)}`));
		}
		for (const t of this.tabs) if (t.kind === "chat" && t.agent === tab.agent && t.session === tab.session) t.folder = now;
		void this.refreshSkills(tab);
		this.say(tab, now
			? `${c.gray("this conversation now works in")} ${c.bold(tilde(now))}${c.gray(`: ${tab.agent}'s tools start there and may read and change what is in it, from your next message on.`)}`
			: c.gray(`this conversation works in ${tab.agent}'s own workspace again; the folder is closed to it from your next message on.`));
		this.code.forget({ agent: tab.agent, session: tab.session });
		this.tui.requestRender();
	}

	private async pickFolder(): Promise<void> {
		const t = this.active;
		if (t.kind !== "chat") return;
		const remote = this.opts.remote;
		const here = path.resolve(this.opts.cwd ?? process.cwd());
		const used = await this.client.folders(t.agent).catch(() => [] as Array<{ session: string; folder: string }>);
		const items: SelectItem[] = [{ value: "none", label: "No folder", description: `${t.agent}'s own workspace` }];
		if (t.folder) items.push({ value: t.folder, label: tilde(t.folder), description: "this conversation's folder" });
		// A home folder holds pine's own files and is refused anyway, so it is not offered.
		// Where pine was started is a folder of this computer, which another machine's pine does not have.
		if (!remote && here !== t.folder && here !== os.homedir() && here !== "/") items.push({ value: here, label: tilde(here), description: "where pine was started" });
		for (const u of used) if (!items.some((i) => i.value === u.folder) && items.length < 9) items.push({ value: u.folder, label: tilde(u.folder), description: `also open in ${u.session}` });
		items.push({ value: "pick", label: "Pick a folder …", description: remote ? `type /folder <path on ${remote}>` : "choose one, or type /folder <path>" });
		const chosen = await this.pick(`Folder for ${t.agent}·${t.session}`, items, t.folder ?? "none");
		if (!chosen || chosen === (t.folder ?? "none")) return;
		if (chosen !== "pick") return this.setFolder(t, chosen === "none" ? null : chosen);
		if (remote) return this.flash(`type /folder <path on ${remote}>`, 6000);
		const picked = await (this.opts.chooseFolder ?? chooseFolder)();
		// The window of the chooser took the keyboard; the screen is drawn anew when it is back.
		this.tui.requestRender(true);
		if (picked) await this.setFolder(t, picked);
		else if (process.platform !== "darwin" && !this.opts.chooseFolder) this.flash("type /folder <path> to open a folder", 6000);
	}

	/** What a conversation's tabs show of its folder and worktree, as the daemon says now. */
	private async followWorktree(tab: Tab): Promise<void> {
		const folder = (await this.client.folder(tab.agent, tab.session).catch(() => undefined))?.folder;
		const worktree = brief((await this.client.worktree(tab.agent, tab.session).catch(() => undefined))?.worktree);
		for (const t of this.tabs) if (t.kind === "chat" && t.agent === tab.agent && t.session === tab.session) Object.assign(t, { folder, worktree });
		void this.refreshSkills(tab);
		this.code.forget({ agent: tab.agent, session: tab.session });
		this.tui.requestRender();
	}

	private worktreeMade(made: { branch: string; path: string; base?: string; copied: string[] }): string {
		return `${c.gray("this conversation now works in the worktree")} ${c.bold(made.branch)} ${c.gray(`at ${tilde(made.path)}${made.base ? `, made from ${made.base}` : ""}: a separate checkout, so other conversations' files are not touched. What is not committed in the folder stayed there.${made.copied.length ? ` Copied from .worktreeinclude: ${made.copied.join(", ")}.` : ""} /worktree merges it back.`)}`;
	}

	/** What can be done with a conversation's worktree: merge it, bring its base in, discard it. */
	private async worktreeMenu(t: Tab): Promise<void> {
		const w = (await this.client.worktree(t.agent, t.session).catch(() => undefined))?.worktree;
		if (!w) return this.flash("this conversation does not work in a worktree; /worktree makes one");
		const stand = `${w.ahead} commit${w.ahead === 1 ? "" : "s"} ahead of ${w.base}${w.behind ? `, ${w.behind} behind` : ""}${w.dirty ? `, ${w.dirty} file${w.dirty === 1 ? "" : "s"} not committed` : ""}`;
		const items: SelectItem[] = [];
		if (w.mergeable && w.ahead) items.push({ value: "merge", label: `Merge into ${w.base}`, description: stand }, { value: "squash", label: `Squash into ${w.base}`, description: "all of it as one commit" });
		if (w.behind || (!w.mergeable && w.base.includes("/"))) items.push({ value: "update", label: `Update from ${w.base}`, description: w.behind ? `bring the ${w.behind} new commit${w.behind === 1 ? "" : "s"} of ${w.base} into the worktree` : `fetch and merge any new commits of ${w.base}` });
		if (w.dirty) items.push({ value: "commit", label: "Ask the agent to commit", description: "a merge takes what is committed" });
		items.push({ value: "discard", label: "Discard the worktree…", description: w.merged && !w.dirty ? "everything in it is merged" : "the worktree's changes and branch are deleted" });
		items.push({ value: "keep", label: "Discard, keep the branch", description: `the folder goes, ${w.branch} stays for git` });
		const chosen = await this.pick(`${w.branch} · ${stand}`, items, items[0].value);
		if (!chosen) return;
		try {
			if (chosen === "merge" || chosen === "squash") {
				const r = await this.client.mergeWorktree(t.agent, t.session, chosen);
				this.say(t, c.gray(`${r.commits} commit${r.commits === 1 ? "" : "s"} of ${w.branch} ${r.how === "squash" ? "squashed into" : "merged into"} ${c.bold(w.base)}${r.how === "ff" ? " (a fast-forward)" : ""}${r.updated ? `; the files in ${tilde(r.updated)} are up to date` : ""}.`));
			} else if (chosen === "update") {
				const r = await this.client.updateWorktree(t.agent, t.session);
				this.say(t, "conflicts" in r ? c.yellow(`${w.base} and the worktree both changed ${r.conflicts.join(", ")}; nothing was changed. Ask the agent to merge ${w.base} and settle it.`) : r.merged === 0 ? c.gray(`the worktree is already up to date with ${w.base}.`) : c.gray(`the worktree has the ${r.merged} new commit${r.merged === 1 ? "" : "s"} of ${w.base} now.`));
			} else if (chosen === "commit") {
				await this.submit("Commit what you changed in this worktree that is meant to stay, with a message that says what it does.", "queue");
			} else {
				if (chosen === "discard" && !(w.merged && !w.dirty)) {
					const sure = await this.pick(`Delete ${w.branch} and what is in it?`, [{ value: "no", label: "No" }, { value: "yes", label: "Yes, delete it", description: `${w.ahead} commit${w.ahead === 1 ? "" : "s"} not merged${w.dirty ? `, ${w.dirty} changed files` : ""}` }], "no");
					if (sure !== "yes") return;
				}
				const r = await this.client.discardWorktree(t.agent, t.session, chosen === "keep");
				await this.followWorktree(t);
				this.say(t, c.gray(`the worktree is gone${chosen === "keep" ? `; the branch ${w.branch} stays` : ""}. This conversation works in ${r.folder ? tilde(r.folder) : "the agent's workspace"} again.`));
			}
		} catch (e) {
			this.say(t, c.red(errText(e)));
		}
		await this.followWorktree(t);
	}

	/**
	 * `pine <folder>`: a tab on the conversation that works in that folder. The one that already
	 * does is opened again; otherwise the main agent gets a new conversation named after the folder.
	 */
	async openFolder(dir: string, worktree?: string | true): Promise<void> {
		if (this.stopped) return;
		const agent = (this.agents.find((a) => a.main) ?? this.agents[0]).id;
		// A folder of another machine is that machine's to find: it is passed on as it was written.
		let full = this.opts.remote ? dir.replace(/(.)\/+$/, "$1") : path.resolve(expandHome(dir));
		if (!this.opts.remote) {
			try {
				full = fs.realpathSync(full);
			} catch {
				return void this.say(this.active, c.red(`${dir} is not a folder`));
			}
		}
		const used = await this.client.folders(agent).catch(() => [] as Array<{ session: string; folder: string }>);
		if (this.stopped) return;
		const have = used.find((u) => u.folder === full);
		// In a worktree it is always a new conversation: one of its own, beside the others in that folder.
		if (have && !worktree) return this.openTab(agent, have.session);
		const taken = new Set(["main", ...used.map((u) => u.session), ...(await this.client.sessions(agent).catch(() => [] as Conversation[])).map((x) => x.session)]);
		if (this.stopped) return;
		let tick = Date.now();
		let name = `s${tick.toString(36)}`;
		while (taken.has(name)) name = `s${(++tick).toString(36)}`;
		let made: Awaited<ReturnType<Client["makeWorktree"]>> | undefined;
		try {
			await this.client.setFolder(agent, name, full);
			if (worktree && !this.stopped) made = await this.client.makeWorktree(agent, name, typeof worktree === "string" ? worktree : undefined);
		} catch (e) {
			return void this.say(this.active, c.red(`${tilde(full)} was not opened${worktree ? " in a worktree" : ""}: ${errText(e)}`));
		}
		await this.openTab(agent, name);
		if (made) this.say(this.active, this.worktreeMade(made));
	}

	// ---- transcript ------------------------------------------------------------------------------

	private add(tab: Tab, component: Component, gap = true): void {
		if (gap && tab.doc.children.length) tab.doc.addChild(new Spacer(1));
		// A block of the answer that a click opens or closes stays in the window, like the work of a turn.
		if (component instanceof Answer) component.toggled = (block, open) => this.keepInView(tab, block, open);
		tab.doc.addChild(new Linked(component));
		if (tab !== this.active) tab.unread = true;
		this.tui.requestRender();
	}

	private say(tab: Tab, text: string, gap = true): Text {
		// Whatever was said here may be somebody else's words: a tool's, a model's, another machine's.
		const t = new Text(asText(text, true), 1, 0);
		this.add(tab, t, gap);
		return t;
	}

	/** A place for what a model thinks. In a conversation it is part of the turn's work. */
	private thought(tab: Tab): Thought {
		const thought = new Thought((t) => this.keepInView(tab, t, t.open));
		this.did(tab, thought, { thought }, true);
		return thought;
	}

	/** Something in the conversation was opened or closed with a click: it stays in the window. */
	private keepInView(tab: Tab, what: object, open: boolean, auto = false): void {
		const scroll = tab.scroll;
		if (open) {
			// It grows downwards from its first line. A window that follows the end would run after
			// the end and take that line out of sight, so it stays where it is.
			if (scroll.isFollowingEnd && this.rowOf(tab) - scroll.viewportHeight > this.rowOf(tab, what)) scroll.scrollTo(scroll.scrollTop, { disableFollow: true });
		} else if (!auto || !scroll.isFollowingEnd) {
			// Closed from far down in it: the one line that is left must not end up above the window.
			const top = this.rowOf(tab, what);
			if (top < scroll.scrollTop) scroll.scrollTo(top);
		}
		this.tui.requestRender();
	}

	/** The row of the conversation at which a component begins; without one, how many rows there are. */
	private rowOf(tab: Tab, inner?: object): number {
		const width = tab.doc.width;
		let row = 0;
		for (const child of tab.doc.children) {
			if (inner) {
				if (child === inner || (child instanceof Linked && child.inner === inner)) return row;
				const at = child instanceof Work ? child.rowOf(inner, width) : child instanceof Linked && child.inner instanceof Answer ? child.inner.rowOf(inner, width) : undefined;
				if (at !== undefined) return row + at;
			}
			row += child.render(width).length;
		}
		return row;
	}

	/**
	 * The work of the turn that is going on in a conversation. It is one block for as long as
	 * nothing else comes in between; after a question to the owner, a message, a picture, what
	 * follows is a block of its own, so that everything stays in the order it happened.
	 */
	private work(tab: Tab): Work {
		if (tab.work && tab.doc.children.at(-1) === tab.work) return tab.work;
		tab.work?.finish();
		tab.work = new Work((w, auto) => this.keepInView(tab, w, w.open, auto), () => this.toolCalls);
		if (tab.doc.children.length) tab.doc.addChild(new Spacer(1));
		tab.doc.addChild(tab.work);
		if (tab !== this.active) tab.unread = true;
		return tab.work;
	}

	/**
	 * Show something an agent did on the way to its answer. In a conversation it joins the turn's
	 * work; a tab on one task is there to show that task's work, and shows each thing by itself.
	 */
	private did(tab: Tab, component: Component, part: Omit<WorkPart, "component"> = {}, gap = false): WorkPart | undefined {
		if (tab.kind !== "chat") return void this.add(tab, component, gap);
		return this.work(tab).add({ component: new Linked(component), ...part });
	}

	/** A task goes on working after it wrote something: those words were not its answer, and join the work. */
	private foldWords(tab: Tab, task: number): void {
		const said = tab.said;
		if (tab.kind !== "chat" || said?.task !== task) return;
		tab.said = undefined;
		const shown = tab.doc.children;
		const last = shown.at(-1);
		// Only where nothing came after them: a picture they point at stays with them, in view.
		if (!(last instanceof Linked) || last.inner !== said.block.md) return;
		shown.pop();
		if (shown.at(-1) instanceof Spacer) shown.pop();
		// A model's text on one line: nothing in it may move the cursor or color the screen.
		this.work(tab).add({ component: last, brief: short(oneLine(stripTerminalSequences(unfolded(said.block.text)).replace(/[\x00-\x1f\x7f\x80-\x9f]/g, " ")), 160) });
	}

	/** The turn is over: its work becomes one line, unless somebody opened it. */
	private endWork(tab: Tab): void {
		tab.work?.finish();
		tab.work = undefined;
		tab.said = undefined;
	}

	/** A task's message is whole: it is drawn as it was written, with nothing held back for a tag that might still come. */
	private endBlock(tab: Tab, task: number): void {
		const block = tab.blocks.get(task);
		if (block) block.md.setText(block.text);
		tab.blocks.delete(task);
	}

	/** A task's model stopped thinking: what it thought is closed, or stays open if somebody opened it. */
	private endThought(tab: Tab, task: number, ms?: number): void {
		const block = tab.thoughts.get(task);
		if (!block) return;
		block.finish(ms);
		tab.thought = { task, block };
		tab.thoughts.delete(task);
	}

	private tickPrograms(): void {
		const t = this.active;
		if (this.stopped || !t || t.kind !== "chat") return;
		if (!t.left || t.left.list.length || t.running.size || Date.now() < (t.programsWatchUntil ?? 0) || (this.codeOpen && this.code.view === "running")) void this.pollPrograms();
	}

	/** Ask what the commands of the conversation in front left running. Quietly: a daemon that does not answer changes nothing. */
	private async pollPrograms(): Promise<void> {
		const t = this.active;
		if (this.stopped || !t || t.kind !== "chat" || t.pollingPrograms) return;
		t.pollingPrograms = true;
		const list = await this.client.programs(t.agent, t.session).catch(() => undefined);
		t.pollingPrograms = false;
		if (!list || this.stopped) return;
		const had = t.left?.list.length ?? 0;
		t.left = { at: Date.now(), list };
		if (t === this.active && this.codeOpen) this.code.programs(list);
		if (list.length || had) this.tui.requestRender();
	}

	/** The agent's list of steps (its `todo` tool), drawn: done, in work, still to do. */
	private stepsText(items: Array<{ text: string; status: string }>): string {
		const done = items.filter((t) => t.status === "done").length;
		const lines = items.map((t) => (t.status === "done" ? `${c.green("✓")} ${c.gray(asText(t.text))}` : t.status === "in_progress" ? `${c.yellow("◐")} ${c.bold(asText(t.text))}` : `${c.gray("☐")} ${asText(t.text)}`));
		return [c.gray(`steps · ${done} of ${items.length} done`), ...lines].join("\n");
	}

	/** Show the list where the conversation is: the same block while one task keeps changing it, a new one for the next task. */
	private showSteps(tab: Tab, task: number, items: Array<{ text: string; status: string }>): void {
		if (!items.length) return void (tab.todo = undefined);
		if (tab.todo?.task === task) tab.todo.block.setText(this.stepsText(items));
		else tab.todo = { block: this.say(tab, this.stepsText(items)), task, items };
		tab.todo.items = items;
	}

	/** A line that opens something on a click. */
	private button(tab: Tab, text: string, run: () => void, gap = false): Button {
		const b = new Button(new Text(asText(text, true), 1, 0), run);
		this.add(tab, b, gap);
		return b;
	}

	/**
	 * Reserve a place for a picture and fill it once the picture is fetched and prepared, so it lands
	 * where it belongs however long that takes. Display only: nothing here reaches a model.
	 */
	private picture(tab: Tab, name: string, load: () => Promise<{ mime: string; bytes: Buffer } | undefined>, missing?: string, live = true): Slot {
		const slot = new Slot();
		// Not through add(): picture lines are not text, and are not searched for web addresses.
		tab.doc.addChild(slot);
		// A video that arrives while you are looking starts by itself; one from earlier in the conversation waits for a click.
		void this.fill(slot, name, load, missing, () => live && this.active === tab);
		return slot;
	}

	private async fill(slot: Slot, name: string, load: () => Promise<{ mime: string; bytes: Buffer } | undefined>, missing?: string, autoplay: () => boolean = () => true): Promise<void> {
		try {
			const got = await load();
			if (this.stopped || slot.closed) return;
			if (got?.mime.startsWith("video/")) {
				const video = await this.video(this.keepVideo(got.bytes, got.mime, name), name);
				if (this.stopped || slot.closed) return;
				slot.inner = video;
				if (autoplay()) video.play();
			} else if (got?.mime.startsWith("audio/")) {
				// A sound that arrives while you are looking is played, like a video; one from earlier waits for a click.
				const sound = new Sound(await prepareSound(this.keepVideo(got.bytes, got.mime, name), name), this.opts.soundPlayer ?? soundPlayer(), () => this.tui.requestRender(), (f) => (this.opts.openFile ?? openInSystem)(f));
				if (this.stopped || slot.closed) return;
				slot.inner = sound;
				if (autoplay()) sound.play();
			}
			else if (got) slot.inner = new Picture(await prepare(got.bytes, got.mime, name));
			else slot.inner = missing ? new Text(c.gray(missing), 1, 0) : undefined;
		} catch (e) {
			slot.inner = new Text(c.gray(`(picture ${asText(name)}: ${asText(errText(e))})`), 1, 0);
		}
		this.tui.requestRender();
	}

	/** A video or sound that came over the API needs to be a file for ffmpeg and for the player. Kept until the UI closes. */
	private keepVideo(bytes: Buffer, mime: string, name: string): string {
		this.mediaDir ??= fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "pine-media-"));
		const ext = SOUND_EXT[mime] ?? (mime === "video/webm" ? ".webm" : mime === "video/quicktime" ? ".mov" : ".mp4");
		const safe = name.replace(/[^A-Za-z0-9._-]+/g, "_").slice(-60) || "video";
		const file = path.join(this.mediaDir, `${this.mediaCount++}-${safe.toLowerCase().endsWith(ext) ? safe : `${safe}${ext}`}`);
		fs.writeFileSync(file, bytes, { mode: 0o600 });
		return file;
	}

	private async video(file: string, name: string): Promise<Video> {
		return new Video(await prepareVideo(file, name), () => this.tui.requestRender(), (f) => (this.opts.openFile ?? openInSystem)(f));
	}

	/**
	 * The pictures an answer points at with ![caption](target). A file in the agent's workspace is
	 * shown at once. A web address is not fetched until it is clicked: an address can carry
	 * information out, and an answer may repeat what a web page told the agent to write.
	 */
	private answerPictures(tab: Tab, agent: string, text: string | undefined, live = true): void {
		for (const ref of picturesIn(text ?? "")) {
			const name = ref.caption || path.basename(ref.target.split("?")[0]) || "picture";
			if (!ref.remote) {
				this.picture(tab, name, () => this.client.workspaceImage(agent, ref.target, tab.kind === "chat" ? tab.session : undefined), `(no ${isAudioFile(ref.target) ? "sound file" : "picture"} at ${ref.target} in the ${tab.folder ? "folder or the " : ""}workspace)`, live);
				continue;
			}
			let slot: Slot | undefined;
			const sound = isAudioFile(ref.target.split("?")[0]);
			this.button(tab, `${c.accent(sound ? "▸ load sound" : "▸ load picture")} ${c.gray(ref.target)}`, () => {
				if (!slot) return;
				slot.inner = new Text(c.gray("loading …"), 1, 0);
				this.tui.requestRender();
				void this.fill(slot, name, () => this.client.fetchImage(ref.target), sound ? "(that address is not a sound file)" : "(that address is not a picture)");
			});
			slot = new Slot();
			tab.doc.addChild(slot);
		}
	}

	/** An event that woke the agent, shown as what it is and not as something you typed: the source, and the start of what it reported. */
	private eventLine(tab: Tab, label: string, prompt: string): void {
		const body = prompt.replace(/^\[(?:You are subscribed to|Your owner wrote|Somebody wrote|It is time for your schedule)[\s\S]*?\]\n\n/, "").replace(/^\[event on [^\n]*\]\n/, "").replace(/^Event [^\n]*:\n/, "");
		// Paths under the user's home are shown the short way, as one would type them.
		this.say(tab, `${c.yellow("⚡")} ${c.bold(label)}\n${c.gray(`  ${short(oneLine(body).replaceAll(os.homedir(), "~"), 300)}`)}`);
	}

	/**
	 * A note pine gave the agent (`notify`: a background command or a command run with a Run button has
	 * ended, a delegated task was answered): its line and what it reports, never shown as the owner's message.
	 */
	private pineLine(tab: Tab, label: unknown, body: unknown): void {
		const said = typeof body === "string" ? oneLine(body).replaceAll(os.homedir(), "~") : "";
		this.say(tab, `${c.gray("·")} ${c.bold(typeof label === "string" && label ? label : "pine")}${said ? `\n${c.gray(`  ${short(said, 300)}`)}` : ""}`);
	}

	private user(tab: Tab, text: string, from?: string): void {
		this.add(tab, new Text(`${from ? c.gray(`[${asText(from)}] `) : ""}${asText(text)}`, 1, 0, c.bgUser));
	}

	/** Context and cache figures of a finished task, for the bottom bar. */
	private takeStats(tab: Tab, stats: Task["meta"]["stats"]): void {
		if (!stats) return;
		if (stats.context?.percent !== undefined) tab.context = stats.context.percent;
		if (stats.cost) tab.cost = stats.cost;
		const total = stats.input + (stats.cached ?? 0);
		// Shown once the server has reported cached input at least once; many servers report nothing,
		// and a permanent "0%" would say something that is not known.
		if (total > 0 && (stats.cached || tab.cacheShare !== undefined)) tab.cacheShare = Math.round((100 * (stats.cached ?? 0)) / total);
		// The task as a whole, over all its calls. A task that was too short to time leaves the last figures.
		const speed = speedOf(stats.timing);
		if (speed.read || speed.write) tab.speed = speed;
	}

	/** Nothing from the discarded history should answer a key, show as running, or be copied. */
	private clearHistory(tab: Tab): void {
		tab.doc.clear();
		for (const live of [tab.roots, tab.running, tab.queued, tab.blocks, tab.thoughts, tab.tools, tab.streamed, tab.children]) live.clear();
		tab.recentChildren = [];
		tab.awaiting = [];
		tab.thinking = false;
		tab.thought = undefined;
		tab.asks = undefined;
		tab.todo = undefined;
		tab.lastAnswer = undefined;
		tab.speed = undefined;
		this.endWork(tab);
	}

	/**
	 * /undo and /redo. The daemon does it; here the conversation is shown anew, since the lines on
	 * screen are not its history any more, with what happened said below it. After an undo the
	 * message's text is in the input again, to be changed and sent.
	 */
	private async undo(redo: boolean): Promise<void> {
		const tab = this.active;
		if (tab.kind !== "chat") return this.flash("switch to a conversation tab first");
		const r = redo ? await this.client.redo(tab.agent, tab.session) : await this.client.undo(tab.agent, tab.session);
		this.clearHistory(tab);
		const history = (await this.client.history(tab.agent, tab.session).catch(() => [] as Task[])).filter((t) => isConversationTurn(t)).reverse();
		if (history.length) this.say(tab, c.gray(`── earlier in this session (${history.length}) ──`));
		this.renderHistory(tab, history);
		this.takeStats(tab, history.at(-1)?.meta?.stats);
		this.say(tab, redo ? redoText(r) : undoText(r));
		if (!redo && tab === this.active) this.editor.setText(r.prompt);
		tab.scroll.scrollToEnd();
		if (this.codeOpen && tab === this.active) this.code.touch();
		void this.refreshTaints();
		this.tui.requestRender();
	}

	/** A question the agent asked in its turn `task`, shown in the conversation and open until the owner writes or a new turn begins. */
	private showAsked(tab: Tab, task: number, asked: AskedQuestion & { at?: number }): void {
		if (tab.asks?.task !== task) {
			this.closeAsks(tab);
			tab.asks = { task, questions: [] };
		}
		const { at, ...q } = asked;
		// Numbered in its turn, in call order (`at`), as the agent was told and as the Pine app shows it.
		const n = (at ?? tab.asks.questions.length) + 1;
		tab.asks.questions.push({ q, n, block: this.say(tab, questionText(q, n)) });
		this.hintAsks(tab);
		this.attention(`pine: ${tab.agent} has a question for you`, tab.agent);
	}

	/** What the open questions say about answering them: a number only where one question with answers is open. */
	private hintAsks(tab: Tab): void {
		const open = tab.asks?.questions ?? [];
		for (const { q, n, block } of open) {
			const hint = open.length > 1 ? `answer in a message of your own, naming it Q${n}` : q.options?.length ? "type a number to answer, or answer in your own words" : "answer in a message of your own";
			block.setText(asText(questionText(q, n, hint), true));
		}
		this.tui.requestRender();
	}

	/** The questions are no longer open: their blocks stay, without the hint. */
	private closeAsks(tab: Tab): void {
		for (const { q, n, block } of tab.asks?.questions ?? []) block.setText(asText(questionText(q, n), true));
		tab.asks = undefined;
	}

	/** What the owner's message sends: a bare digit of the one open question with answers is that answer's label. */
	private answerOf(tab: Tab, text: string): string {
		const open = tab.asks?.questions ?? [];
		const options = open.length === 1 ? (open[0].q.options ?? []) : [];
		const n = /^[1-9]\d*$/.test(text) ? Number(text) : 0;
		return n && n <= options.length ? options[n - 1].label : text;
	}

	/** Each question a past turn asked, shown as it was asked. */
	private pastAsked(tab: Tab, t: Task): void {
		const questions = (t.meta?.asked ?? []).map((q, i) => ({ q, n: i + 1, block: this.say(tab, questionText(q, i + 1)) }));
		if (questions.length) tab.asks = { task: t.id, questions };
	}

	/**
	 * The history: the last turn's questions are open, but for those a message of the owner's steered
	 * into that turn came after (one steered in before a question does not answer it).
	 */
	private renderHistory(tab: Tab, history: Task[]): void {
		const byId = new Map<number, Task>();
		for (const t of history) byId.set(t.id, t);
		const lastReadSteer = new Map<number, number>();
		for (const t of history) {
			const into = t.meta?.steered;
			if (into !== undefined && t.meta?.read !== undefined && byId.has(into) && byId.get(into)!.status !== "running") lastReadSteer.set(into, t.id);
		}
		for (const t of history) this.renderPast(tab, t, byId, lastReadSteer);
		if (tab.asks) {
			const askedTask = byId.get(tab.asks.task);
			const answered = history.some((t) => t.id > tab.asks!.task && t.meta?.steered === undefined && isOwnerQuestionReply(t));
			if (!answered) {
				const steered = history.filter((t) => t.id > tab.asks!.task && t.meta?.steered !== undefined && isOwnerQuestionReply(t)).map((t) => t.created);
				const told = steered.length ? Math.max(...steered) : undefined;
				if (told !== undefined) tab.asks.questions = tab.asks.questions.filter(({ q }) => (q.when ?? askedTask?.started ?? askedTask?.created ?? 0) > told);
				if (tab.asks.questions.length) return this.hintAsks(tab);
			}
		}
		tab.asks = undefined;
	}

	private renderCompact(tab: Tab, id: number, text: string, hasSummary: boolean): void {
		if (hasSummary) this.button(tab, `${c.gray(`⟲ ${text}`)} ${c.accent("▸ view summary")}`, () => void this.openTask(id));
		else this.say(tab, c.gray(`⟲ ${text}`));
	}

	private renderPastOutcome(tab: Tab, t: Task): void {
		if (t.status === "done") {
			// NO_REPLY: the agent had nothing to say, which is shown as nothing.
			if (silent(t.result)) return;
			if (t.result) tab.lastAnswer = t.result;
			this.add(tab, new Answer(t.result || "(no answer)"));
			this.answerPictures(tab, t.agent, t.result, false);
		}
		else if (t.status === "failed" && t.meta?.interrupted?.resumed !== undefined) {
			// Auto-continued right below as "↻ continued after restart".
		}
		else if (t.status === "failed" && t.meta?.interrupted?.needsMode) {
			this.say(tab, c.yellow(`↻ interrupted by restart — /mode ${t.meta.interrupted.needsMode} to continue`));
		}
		else if (t.status === "failed" || t.status === "cancelled") this.say(tab, c.red(`✗ ${t.status}${t.error ? `: ${t.error}` : ""}`));
		else this.say(tab, c.gray(`… ${t.status}`));
	}

	private renderPast(tab: Tab, t: Task, byId?: Map<number, Task>, lastReadSteer?: Map<number, number>): void {
		if (t.meta?.compact) {
			const text = t.status === "done" ? (t.result || "The earlier part of the conversation was summarised.") : `shortening the conversation: ${t.status}${t.error ? ` (${t.error})` : ""}`;
			const hasSummary = t.status === "done" && (Boolean(t.meta.compaction?.summary) || /about\s+\d+\s+tokens before/i.test(t.result ?? ""));
			return this.renderCompact(tab, t.id, text, hasSummary);
		}
		const steeredInto = t.meta?.steered;
		if (steeredInto !== undefined && t.meta?.read !== undefined && t.meta.before && !silent(t.meta.before)) {
			tab.lastAnswer = t.meta.before;
			this.add(tab, new Answer(t.meta.before));
			this.answerPictures(tab, t.agent, t.meta.before, false);
		}
		if (t.kind === "join" && t.meta?.joinEvent) {
			const p = t.meta.joinEvent;
			const label = p.kind === "remote-agent" ? "share: agent joined" : "share: peer joined";
			const body = p.kind === "remote-agent"
				? `${p.name}${p.hostName ? ` (${p.hostName}'s agent)` : ""} · sandboxed`
				: `${p.name} · ${p.role === "viewer" ? "view only" : p.role === "collaborator" ? "collaborator" : "can chat"}`;
			this.pineLine(tab, label, body);
			return;
		}
		if (t.kind === "notice") {
			this.pineLine(tab, t.meta?.label, [t.meta?.body, ...(t.meta?.noticeMeta ?? [])].filter(Boolean).join(" · "));
			return;
		}
		if (t.kind === "event" && t.meta?.label) this.eventLine(tab, t.meta.label, t.prompt);
		else if (isGoalRound(t.kind, t.meta?.label)) this.say(tab, c.gray(`↻ ${t.meta.label}`));
		else if (isRestartContinue(t.kind, t.meta?.label)) this.say(tab, c.gray("↻ continued after restart"));
		else if (t.kind === "notify") this.pineLine(tab, t.meta?.label, t.meta?.body);
		else this.user(tab, ownerWords(t.prompt, t.meta), t.kind === "prompt" ? undefined : t.kind === "thread" ? threadFrom(t.meta?.from, t.agent) : t.kind);
		(t.meta?.images ?? []).forEach((_, i) => this.picture(tab, `attached picture ${i + 1}`, () => this.client.taskImage(t.id, i)));
		// It was read by work that was already running; the answer is that work's (placed below its last read steered message).
		if (steeredInto !== undefined) {
			if (lastReadSteer?.get(steeredInto) === t.id) {
				const parent = byId?.get(steeredInto);
				if (parent) this.renderPastOutcome(tab, parent);
			}
			return;
		}
		this.pastAsked(tab, t);
		if (!lastReadSteer?.has(t.id)) this.renderPastOutcome(tab, t);
	}

	private flash(text: string, ms = 4000): void {
		this.notice = text;
		clearTimeout(this.noticeTimer);
		this.noticeTimer = setTimeout(() => {
			this.notice = "";
			this.tui.requestRender();
		}, ms);
		this.noticeTimer.unref?.();
		this.tui.requestRender();
	}

	// ---- input -----------------------------------------------------------------------------------

	/** Whether this system has voice input. Where it has none, nothing offers it. */
	private canListen(): boolean {
		return (this.opts.voice ?? (this.voiceTools ??= voiceTools())).unavailable === undefined;
	}

	/**
	 * Dictate the message, or end dictating. What is heard is put into the input, after what was
	 * typed there, as it is heard. It is text like typed text: the owner reads it, changes it, and
	 * sends it with enter. Nothing that was heard is ever sent by itself.
	 */
	private async dictate(language?: string): Promise<void> {
		if (this.voice) {
			if (this.voice.state === "listening") {
				this.voice.state = "finishing";
				this.voice.listening?.stop();
				this.tui.requestRender();
			} else if (this.voice.state === "starting") {
				// Not listening yet, and asked to end: there is nothing to wait for. Without this a
				// helper that never gets ready would take every enter from then on.
				this.endDictating();
			}
			return;
		}
		const tools = this.opts.voice ?? (this.voiceTools ??= voiceTools());
		// Not on this system: said in a sentence, and nothing is started.
		if (tools.unavailable) return this.flash(tools.unavailable, 9000);
		if (language) this.voiceLanguage = language;
		const before = this.editor.getText();
		const lead = before && !/\s$/.test(before) ? `${before} ` : before;
		const mine: { listening?: Listening; before: string; state: "starting" | "listening" | "finishing"; fetching?: boolean } = { before, state: "starting" };
		this.voice = mine;
		this.tui.requestRender();
		let command: string[];
		try {
			command = await tools.program(this.voiceLanguage);
		} catch (e) {
			if (this.voice !== mine) return;
			this.voice = undefined;
			return this.flash(errText(e), 15_000);
		}
		// Given up (esc) while the helper was being built.
		if (this.voice !== mine) return;
		// A helper that never says it listens (the system waits for an answer about the microphone,
		// say) must not hold the input for good.
		const patience = setTimeout(() => {
			if (this.voice !== mine || mine.state !== "starting") return;
			if (mine.fetching) return void patience.refresh();
			this.endDictating();
			this.flash("voice input did not start. If the system asked whether this terminal may use the microphone or speech recognition, answer that and try again (System Settings › Privacy & Security)", 15_000);
		}, 20_000);
		patience.unref?.();
		mine.listening = new Listening(command, this.voiceLanguage, {
			ready: () => {
				clearTimeout(patience);
				if (mine.state === "starting") mine.state = "listening";
				mine.fetching = false;
				this.tui.requestRender();
			},
			model: (state) => {
				mine.fetching = state === "downloading";
				this.tui.requestRender();
			},
			partial: (text) => {
				if (this.voice !== mine) return;
				this.editor.setText(lead + text);
				this.tui.requestRender();
			},
			done: (text, error) => {
				clearTimeout(patience);
				if (this.voice !== mine) return;
				this.voice = undefined;
				this.editor.setText(text ? lead + text : before);
				if (error) this.flash(error, 15_000);
				this.tui.requestRender();
			},
		});
	}

	/** End dictating where it stands: what is in the input stays, nothing more is put into it. */
	private endDictating(): void {
		const v = this.voice;
		if (!v) return;
		this.voice = undefined;
		v.listening?.cancel();
		this.tui.requestRender();
	}

	/** Keys the app handles before the editor sees them. Returns true when the key is used up. */
	private onKey(data: string): boolean {
		if (this.dialog) return false;
		// While dictating: enter says "that was all" and leaves the text to be read, esc throws it away. Neither sends.
		if (this.voice && !isKeyRelease(data)) {
			if (matchesKey(data, "escape")) {
				const v = this.voice;
				this.voice = undefined;
				v.listening?.cancel();
				this.editor.setText(v.before);
				this.tui.requestRender();
				return true;
			}
			if (matchesKey(data, "enter") || matchesKey(data, "ctrl+r")) return void this.dictate(), true;
			// A key that types: the owner has gone on by hand. What is heard would overwrite it with
			// every word, and the input would seem frozen. Dictating ends, and the key is typed.
			if ((data.length === 1 && data >= " ") || matchesKey(data, "backspace") || data.startsWith("\x1b[200~")) this.endDictating();
		}
		if (matchesKey(data, "ctrl+r") && this.active.kind === "chat" && !isKeyRelease(data)) return void this.dictate(), true;
		// Terminals that report key releases send one for the key that just closed a menu, and repeats
		// while it is held. Neither is a new key press: esc that closes a menu must not also stop the task.
		if (isKeyRelease(data)) return false;
		if (matchesKey(data, "escape") && (isKeyRepeat(data) || Date.now() - this.dialogClosedAt < 250)) return true;
		// Files dropped on the terminal arrive as pasted paths. Take them as attachments.
		const paste = data.match(/\x1b\[200~([\s\S]*?)\x1b\[201~/);
		if (paste && this.active.kind === "chat") {
			// One folder dropped on the terminal: that is the folder this conversation is to work in.
			const folder = droppedFiles(paste[1], true);
			if (folder?.length === 1) return void (this.opts.remote ? this.flash(`that folder is on this computer; type /folder <path on ${this.opts.remote}>`, 6000) : this.setFolder(this.active, folder[0])), true;
			const files = droppedFiles(paste[1]);
			if (files) return files.forEach((f) => this.attachFile(f)), true;
		}
		const empty = this.editor.getText().length === 0;
		// An approval that was put off ("Later") is still waiting, and counts as a no when its time
		// is up: enter on an empty line opens it again.
		if (matchesKey(data, "enter") && empty && !isKeyRepeat(data)) {
			const waiting = [...this.active.approvals.values()][0];
			if (waiting) return void this.ask(this.active, waiting.req), true;
		}
		// A terminal pastes text only. Where it passes ctrl+v on, a picture on the clipboard is attached; text is pasted as ever.
		if (matchesKey(data, "ctrl+v") && this.active.kind === "chat") void this.clipboardImage().then((file) => file && this.attachFile(file));
		// Enter gives a message to the work that is running; alt+enter makes it wait until that work is done.
		if (matchesKey(data, "alt+enter") && !empty && !this.editor.isShowingAutocomplete()) return void this.submit(this.editor.getText(), "queue"), true;
		if (matchesKey(data, "ctrl+c")) {
			if (!empty) {
				this.editor.setText("");
				this.tui.requestRender();
				return true;
			}
			if (Date.now() - this.lastCtrlC < 1500) return void this.stop(), true;
			this.lastCtrlC = Date.now();
			this.flash("press ctrl+c again to quit", 1500);
			return true;
		}
		if (matchesKey(data, "ctrl+d") && empty) return void this.stop(), true;
		if (this.editor.isShowingAutocomplete()) {
			// A command typed in full and without arguments runs on enter, even if the suggestion list
			// has not caught up with fast typing. With arguments, enter belongs to the list: it picks
			// the highlighted suggestion.
			const text = this.editor.getText();
			if (matchesKey(data, "enter") && /^\/\S+$/.test(text) && this.commands.some((x) => x.name === text.slice(1))) return void this.submit(text), true;
			// Picking an argument (a model, an agent, a session) also runs the command: one enter, not two.
			if (matchesKey(data, "enter") && /^\/\S+\s/.test(text)) {
				setImmediate(() => {
					const picked = this.editor.getText();
					// If the editor already sent the line, it is empty by now and nothing happens here.
					if (!this.editor.isShowingAutocomplete() && picked.startsWith("/")) void this.submit(picked);
				});
			}
			return false;
		}
		if (matchesKey(data, "escape") && (this.active.running.size || this.active.queued.size)) return void this.stopRunning(this.active), true;
		// Between two rounds of a goal nothing runs, but the next round is about to start: esc holds it back.
		if (matchesKey(data, "escape") && this.active.goal?.status === "active") return void this.loopCmd("goal", "pause").catch((e) => this.flash(errText(e))), true;
		if (matchesKey(data, "escape") && this.active.swarm?.status === "active") return void this.loopCmd("swarm", "pause").catch((e) => this.flash(errText(e))), true;
		if (matchesKey(data, "tab") && empty) return this.cycle(1), true;
		// As in Claude Code and opencode: shift+tab steps through the modes.
		if (matchesKey(data, "shift+tab") && empty && this.active.kind === "chat") {
			const order = ["auto", "plan", "safe", "manual", "bypass"];
			return void this.setMode(this.active, order[(order.indexOf(this.modeOf(this.active)) + 1) % order.length]).catch((e) => this.flash(errText(e))), true;
		}
		if (matchesKey(data, "ctrl+t")) return void this.run("new"), true;
		if (matchesKey(data, "ctrl+g")) return this.showCode(!this.codeOpen), true;
		if (matchesKey(data, "ctrl+w")) return this.closeTab(this.active), true;
		for (let n = 1; n <= 9; n++) {
			if (matchesKey(data, `alt+${n}` as any) && this.tabs[n - 1]) return this.activate(this.tabs[n - 1]), true;
		}
		if (matchesKey(data, "pageUp")) return void this.active.scroll.scrollBy(-Math.max(1, this.active.scroll.viewportHeight - 2)), this.tui.requestRender(), true;
		if (matchesKey(data, "pageDown")) return void this.active.scroll.scrollBy(Math.max(1, this.active.scroll.viewportHeight - 2)), this.tui.requestRender(), true;
		return false;
	}

	/** A click on a web address. Only the web: nothing an answer contains may launch a program or open a file. */
	private open(url: string): void {
		if (!/^https?:\/\//i.test(url)) return;
		(this.opts.openUrl ?? openInSystem)(url);
		this.flash(`opened ${short(url, 90)}`, 2500);
	}

	/**
	 * Send what was typed. While the agent works, a message goes into that work at its next step
	 * ("steer"), so a correction lands without stopping anything; "queue" keeps it for afterwards.
	 */
	private async submit(raw: string, whenBusy: "steer" | "queue" = "steer"): Promise<void> {
		const typed = raw.trim();
		if (!typed) return;
		this.editor.addToHistory(typed);
		this.editor.setText("");
		if (isSkillSubmenu(typed)) {
			this.editor.setText(typed);
			queueMicrotask(() => (this.editor as any).tryTriggerAutocomplete?.());
			return;
		}
		if (typed.startsWith("/") && !isSkillInvocation(typed) && this.findCommand(typed.slice(1))) return this.run(typed.slice(1));
		const tab = this.active;
		if (tab.kind !== "chat") return this.flash(tab.kind === "task" ? "this tab shows one task's work and takes no messages; write in the conversation tab" : "this tab only shows events; switch to a conversation tab to write");
		// The owner's message answers what was asked, whatever it says: after it nothing is open.
		const text = this.answerOf(tab, typed);
		this.closeAsks(tab);
		const files = tab.attachments.splice(0);
		this.user(tab, files.length ? `${text}\n${c.gray(`attached: ${files.map((f) => f.name).join(", ")}`)}` : text);
		for (const f of files.filter((x) => isImageFile(x.name))) this.picture(tab, f.name, async () => ({ mime: mimeOf(f.name), bytes: await fs.promises.readFile(f.path) }));
		for (const f of files.filter((x) => isVideoFile(x.name))) {
			// Played from where it lies; nothing is copied.
			const slot = new Slot();
			tab.doc.addChild(slot);
			void this.video(f.path, f.name).then((v) => {
				if (this.stopped || slot.closed) return;
				slot.inner = v;
				if (this.active === tab) v.play();
				this.tui.requestRender();
			}).catch(() => {});
		}
		tab.awaiting.push(text);
		const titleKey = `${tab.agent}:${tab.session}`;
		const topic = promptTopic(text);
		let setTopic = false;
		if (topic && !this.names.has(titleKey) && !this.topics.has(titleKey)) {
			this.topics.set(titleKey, topic);
			setTopic = true;
			this.tui.requestRender();
		}
		tab.scroll.scrollToEnd();
		try {
			const attachments = files.map((f) => ({ name: f.name, data: fs.readFileSync(f.path).toString("base64") }));
			const busy = tab.running.size > 0;
			// Only what the list offered counts as a file: "@somebody" in a sentence is not one.
			const mentions = mentionsIn(text).filter((m) => tab.files.has(m.split("#")[0]));
			const { task, steered } = await this.client.prompt(tab.agent, text, tab.session, attachments.length ? attachments : undefined, whenBusy, mentions.length ? mentions : undefined);
			this.adopt(tab, task);
			if (steered !== undefined) {
				tab.awaiting = tab.awaiting.filter((p) => p !== text);
				this.flash("given to the agent while it works (alt+enter makes a message wait until the agent is done instead)", 2500);
			} else if (busy) this.flash("queued: it is answered when the agent is done with the current work", 2500);
		} catch (e) {
			if (setTopic) this.topics.delete(titleKey);
			tab.awaiting = tab.awaiting.filter((p) => p !== text);
			tab.attachments.unshift(...files);
			this.say(tab, c.red(`✗ not sent: ${errText(e)}`));
		}
	}

	private attachFile(file: string): void {
		const tab = this.active;
		if (tab.kind !== "chat") return this.flash("switch to a conversation tab to attach files");
		try {
			const full = path.resolve(expandHome(file));
			const stat = fs.statSync(full);
			if (!stat.isFile()) return this.flash(`${file} is not a file`);
			if (stat.size > MAX_ATTACHMENT) return this.flash(`${path.basename(full)} is larger than 20 MB`);
			if (tab.attachments.length >= 10) return this.flash("at most 10 files per message");
			if (!tab.attachments.some((a) => a.path === full)) tab.attachments.push({ path: full, name: path.basename(full), size: stat.size });
			this.tui.requestRender();
		} catch {
			this.flash(`cannot read ${file}`);
		}
	}

	/** Open a list over the conversation and resolve with what was chosen. */
	private pick(title: string, items: SelectItem[], current?: string): Promise<string | undefined> {
		if (this.dialog) return Promise.resolve(undefined);
		return new Promise((resolve) => {
			const picker = new Picker(title, items, (value) => {
				this.closeDialog();
				resolve(value);
			}, current);
			const handle = this.tui.showOverlay(picker, { anchor: "center", width: "64%", minWidth: 44, maxHeight: "80%" });
			handle.focus();
			this.dialog = { id: `pick:${title}`, handle, dismiss: () => (this.closeDialog(), resolve(undefined)) };
			this.tui.requestRender();
		});
	}

	private async pickAgent(): Promise<void> {
		// Below the agents: what this conversation has started, so a sub-agent can be found and looked at.
		const helpers = this.active.recentChildren.map((x) => ({ value: `task:${x.task}`, label: `↳ #${x.task} ${childKind(x.kind)}`, description: `${x.running ? "running" : "finished"} · ${x.agent} · ${short(x.label, 60)}` }));
		// Asked anew each time: the main agent can create agents while pine runs.
		this.agents = await this.client.agents().catch(() => this.agents);
		const id = await this.pick("Agent", [...this.agents.map((a) => ({ value: a.id, label: a.name ? `${a.name} (${a.id})` : a.id, description: a.description || a.model })), ...helpers], this.active.agent);
		if (id?.startsWith("task:")) await this.openTask(Number(id.slice(5)));
		else if (id) await this.openTab(id, "main");
	}

	/** What a tab shows after its conversation was reset: nothing of what was said. */
	private freshen(t: Tab): void {
		this.clearHistory(t);
		t.files.clear();
		this.code.forget(t);
		t.context = undefined;
		t.cost = undefined;
		t.cacheShare = undefined;
		const key = `${t.agent}:${t.session}`;
		this.taints.delete(key);
		this.topics.delete(key);
		const conv = this.convs.get(t.agent)?.find((x) => x.session === t.session);
		if (conv) conv.topic = undefined;
		this.say(t, c.gray("fresh conversation"));
	}

	private async pickSession(): Promise<void> {
		const t = this.active;
		if (t.kind !== "chat") return;
		if (this.dialog) return;
		const agent = t.agent;
		const isOpen = (session: string) => this.tabs.some((x) => x.kind === "chat" && x.agent === agent && x.session === session);
		const found = await this.client.sessions(agent).catch(() => [] as Conversation[]);
		const rows = found.length ? found : [{ session: "main", tasks: 0, last: 0, pinned: false, open: isOpen("main") }];
		const list = rows.map((s) => ({ ...s, open: isOpen(s.session) })).sort((x, y) => Number(y.pinned) - Number(x.pinned) || y.last - x.last);
		const close = () => this.closeDialog();
		const view = new ConversationList(`Conversations of ${agent}`, list, t.session, {
			open: (session) => (close(), void this.openTab(agent, session)),
			fresh: () => (close(), void this.run("new")),
			pin: async (conv) => {
				try {
					const pinned = (await this.client.pinSession(agent, conv.session, !conv.pinned)).pinned;
					if (pinned) this.pins.add(`${agent}:${conv.session}`);
					else this.pins.delete(`${agent}:${conv.session}`);
					return pinned;
				} catch (e) {
					this.flash(errText(e));
					return conv.pinned;
				}
			},
			remove: async (conv) => {
				let gone: { unsubscribed: string[]; sources: string[]; servers: string[] };
				const title = this.titleOf(agent, conv.session);
				const inFront = this.active.kind === "chat" && this.active.agent === agent && this.active.session === conv.session;
				try {
					gone = await this.client.removeSession(agent, conv.session);
				} catch (e) {
					this.flash(errText(e), 6000);
					return false;
				}
				const key = `${agent}:${conv.session}`;
				this.topics.delete(key);
				this.pins.delete(key);
				const cached = this.convs.get(agent);
				if (cached) this.convs.set(agent, cached.filter((x) => x.session !== conv.session));
				// A tab that showed it has nothing left to show. (pine says so to every UI, this one too: the tabs
				// may have followed that already.)
				const showing = this.tabs.filter((x) => x.kind === "chat" && x.agent === agent && x.session === conv.session);
				for (const tab of showing) this.dropTab(tab);
				if (inFront) {
					close();
					const moved = this.tabs.includes(this.active);
					if (!moved && this.tabs.length) this.activate(this.tabs[0]);
					else if (!moved) await this.openTab(agent, "main");
				}
				this.saveTabs();
				// What was set up for it alone went with it; say so, since it is gone for good.
				const with_ = [...(gone.sources.length ? [`event source${gone.sources.length === 1 ? "" : "s"} ${gone.sources.join(", ")}`] : gone.unsubscribed.length ? [`subscription${gone.unsubscribed.length === 1 ? "" : "s"} to ${gone.unsubscribed.join(", ")}`] : []), ...(gone.servers.length ? [`MCP server${gone.servers.length === 1 ? "" : "s"} ${gone.servers.join(", ")}`] : [])];
				this.flash(`removed the conversation ${title} of ${agent}${with_.length ? `, with ${with_.join(" and ")}` : ""}`, with_.length ? 7000 : 4000);
				return true;
			},
			close,
			redraw: () => this.tui.requestRender(),
		});
		const handle = this.tui.showOverlay(view, { anchor: "center", width: "72%", minWidth: 50, maxHeight: "80%" });
		handle.focus();
		this.dialog = { id: "conversations", handle, dismiss: close };
		this.tui.requestRender();
	}

	private modelOf(t: Tab): string | undefined {
		return t.model ?? this.agents.find((a) => a.id === t.agent)?.model;
	}

	private thinkingOf(t: Tab): string {
		return t.reasoning ?? this.agents.find((a) => a.id === t.agent)?.thinking ?? "medium";
	}

	private modeOf(t: Tab): AgentInfo["mode"] {
		return t.mode ?? this.agents.find((a) => a.id === t.agent)?.mode ?? "auto";
	}

	private async pickSetting(
		title: string,
		override: string | undefined,
		def: string | undefined,
		options: SelectItem[],
		current: string | undefined,
		apply: (t: Tab, picked: string) => Promise<void>,
	): Promise<void> {
		const t = this.active;
		if (t.kind !== "chat") return;
		const items: SelectItem[] = [
			...(override && def ? [{ value: "default", label: "default", description: `${t.agent}'s default (${def})` }] : []),
			...options.map((o) => ({
				...o,
				description: o.value === def ? (o.description ? `${o.description} (${t.agent}'s default)` : `${t.agent}'s default`) : o.description,
			})),
		];
		const picked = await this.pick(`${title} for ${t.agent} · ${t.session}`, items, current);
		if (picked) await apply(t, picked);
	}

	private async pickModel(): Promise<void> {
		const t = this.active;
		if (t.kind !== "chat") return;
		const info = this.agents.find((a) => a.id === t.agent)!;
		const available = await this.client.models();
		const current = this.modelOf(t);
		const models = [
			...(current && !available.includes(current) ? [{ value: current, label: current, description: !t.model && info.modelProblem ? info.modelProblem : "hidden or unavailable" }] : []),
			...available.map((m) => ({ value: m, label: m })),
		];
		await this.pickSetting("Model", t.model, info.model, models, current, async (_t, model) => this.run(`model ${model}`));
	}

	private async pickReasoning(): Promise<void> {
		const t = this.active;
		if (t.kind !== "chat") return;
		const info = this.agents.find((a) => a.id === t.agent)!;
		await this.pickSetting("Reasoning", t.reasoning, info.thinking, REASONING_ITEMS, this.thinkingOf(t), async (_t, level) => this.run(`reasoning ${level}`));
	}

	private async pickMode(): Promise<void> {
		const t = this.active;
		if (t.kind !== "chat") return;
		const info = this.agents.find((a) => a.id === t.agent)!;
		await this.pickSetting("Mode", t.mode, info.mode, MODE_ITEMS, this.modeOf(t), (tab, mode) => this.setMode(tab, mode));
	}

	private isTainted(t: Tab): boolean {
		return this.taints.has(`${t.agent}:${t.session}`);
	}

	private async setMode(t: Tab, mode: string): Promise<void> {
		const info = this.agents.find((a) => a.id === t.agent)!;
		const reset = mode === "default";
		if (!reset && !MODE_ITEMS.some((m) => m.value === mode)) return this.flash("modes: auto, plan, safe, manual, bypass, or default");
		const res = await this.client.setMode(t.agent, reset ? null : mode, t.session, false);
		t.mode = res.override;
		t.pauseNoted = false;
		const effective = res.mode;
		const note = effective === "bypass" ? c.yellow(" Nothing waits for approval now, and the agent's shell and file tools reach your whole account and the network.") : effective === "plan" ? c.gray(" It looks, reads and asks, and changes nothing: ask for what you want, read the plan, then switch the mode back to have it carried out.") : effective === "auto" ? c.gray(" The agent's shell and file tools work without a sandbox: your whole account and the network. What is critical is still checked.") : effective === "safe" ? c.gray(" The agent's shell and file tools work inside a sandbox: the agent's own folders, and what you allow.") : "";
		this.say(
			t,
			res.override
				? `${c.gray("this conversation is now in")} ${c.bold(effective)} ${c.gray(effective === "bypass" || effective === "plan" ? `mode (until pine restarts; other conversations of ${t.agent} keep their own modes).` : `mode (saved; other conversations of ${t.agent} keep their own modes).`)}${note}`
				: `${c.gray(`this conversation uses ${t.agent}'s default mode (`)}${c.bold(effective)}${c.gray(") again.")}${note}`,
		);
		await this.refreshTaints();
	}

	private adopt(tab: Tab, task: number): void {
		if (tab.roots.has(task)) return;
		tab.roots.add(task);
	}

	/**
	 * Call for the owner's attention while they are looking at something else: the terminal's bell
	 * and a notification through the terminal (OSC 9, which Ghostty, iTerm and others show as a
	 * system notification). The text is pine's own; nothing an agent or a page wrote goes into it.
	 */
	private attention(text: string, agent?: string): void {
		if (!this.notify || this.focused || this.stopped) return;
		if (agent && this.agents.find((a) => a.id === agent)?.notify === false) return;
		this.opts.terminal.write(`\x07\x1b]9;${text.replace(/[\x00-\x1f\x7f\x80-\x9f]/g, " ").slice(0, 120)}\x1b\\`);
	}

	/**
	 * The picture on the clipboard (a screenshot, say), saved as a file to attach. A terminal pastes
	 * text only, so the clipboard is asked directly, on the machine the UI runs on.
	 */
	private clipboardImage(): Promise<string | undefined> {
		if (this.opts.clipboardImage) return this.opts.clipboardImage();
		this.mediaDir ??= fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "pine-media-"));
		const file = path.join(this.mediaDir, `paste-${this.mediaCount++}-${Date.now().toString(36)}.png`);
		const kept = () => {
			try {
				return fs.statSync(file).size > 0 ? file : (fs.rmSync(file, { force: true }), undefined);
			} catch {
				return undefined;
			}
		};
		return new Promise((resolve) => {
			if (process.platform === "darwin") {
				// The path is pine's own, made above; nothing typed or received goes into the script.
				const script = ["set png to (the clipboard as «class PNGf»)", `set f to open for access POSIX file "${file}" with write permission`, "write png to f", "close access f"];
				const child = spawn("/usr/bin/osascript", script.flatMap((line) => ["-e", line]), { stdio: "ignore" });
				child.on("error", () => resolve(undefined));
				child.on("close", () => resolve(kept()));
				return;
			}
			const [cmd, ...args] = process.env.WAYLAND_DISPLAY ? ["wl-paste", "-t", "image/png"] : ["xclip", "-selection", "clipboard", "-t", "image/png", "-o"];
			let fd: number | undefined;
			try {
				fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
				const child = spawn(cmd, args, { stdio: ["ignore", fd, "ignore"] });
				child.on("error", () => resolve(kept()));
				child.on("close", () => resolve(kept()));
			} catch {
				resolve(undefined);
			} finally {
				if (fd !== undefined) {
					try {
						fs.closeSync(fd);
					} catch {}
				}
			}
		});
	}

	private copyText(text: string): Promise<true | string> {
		if (this.opts.copy) return this.opts.copy(text);
		return new Promise((resolve) => {
			const [copy, ...args] = process.platform === "darwin" ? ["pbcopy"] : process.env.WAYLAND_DISPLAY ? ["wl-copy"] : ["xclip", "-selection", "clipboard"];
			const child = spawn(copy, args, { stdio: ["pipe", "ignore", "ignore"] });
			child.on("error", (e) => resolve(e.message));
			child.stdin.on("error", (e) => resolve(e.message));
			child.on("close", (code) => resolve(code === 0 ? true : `copy failed (${code})`));
			child.stdin.end(text);
		});
	}

	/**
	 * The conversation as Markdown: what was said, in order. With `full`, also what the agent thought
	 * and which tools it called, read from each task's record.
	 */
	private async markdownOf(tab: Tab, full: boolean): Promise<string> {
		const tasks = (await this.client.history(tab.agent, tab.session, 500)).filter((t) => isConversationTurn(t)).reverse();
		const out = [`# ${tab.agent} · ${tab.session}`, "", `Exported from pine on ${new Date().toLocaleString("sv-SE")}.`];
		for (const t of tasks) {
			if (t.meta?.compact) {
				out.push("", "---", "", `*${t.result || "The earlier part of the conversation was summarised here."}*`);
				if (full && t.status === "done") {
					const summary = t.meta.compaction?.summary || (await this.client.transcript(t.id).catch(() => undefined))?.entries.find((e) => e.kind === "text" && e.text?.trim())?.text;
					if (summary?.trim()) out.push("", "<details><summary>Summary</summary>", "", summary.trim(), "", "</details>");
				}
				continue;
			}
			out.push("", t.kind === "prompt" ? (t.meta?.steered !== undefined ? "## You, while the agent worked" : "## You") : `## ${t.kind === "event" ? `Event${t.meta?.label ? `: ${t.meta.label}` : ""}` : t.kind === "notify" && t.meta?.label ? `pine: ${t.meta.label}` : `pine (${t.kind})`}`, "", ownerWords(t.prompt, t.meta).trim());
			if (t.meta?.steered !== undefined) continue;
			if (full) {
				const steps = (await this.client.transcript(t.id).catch(() => undefined))?.entries ?? [];
				for (const e of steps) {
					if (e.kind === "thinking" && e.text?.trim()) out.push("", "<details><summary>Thinking</summary>", "", e.text.trim(), "", "</details>");
					else if (e.kind === "tool") out.push("", `- ${e.ok === false ? "✗" : "✓"} \`${e.tool}\`${e.subject ? ` ${oneLine(e.subject)}` : ""}${e.ok === false && e.result ? `: ${short(oneLine(e.result), 300)}` : ""}`);
				}
			}
			out.push("", `## ${t.agent}`, "", t.status === "done" ? t.result?.trim() || "(no answer)" : `*${t.status}${t.error && t.error !== t.status ? `: ${t.error}` : ""}*`);
		}
		return `${out.join("\n")}\n`;
	}

	/**
	 * esc stops what is running. A message typed while the agent worked starts the moment that
	 * work stops, and the status line says "working" again: a second esc, pressed because nothing
	 * seemed to happen, would stop that message too. So for a few seconds after a stop, esc leaves
	 * alone a message that was waiting when it was pressed.
	 */
	private async stopRunning(tab: Tab): Promise<void> {
		if (!tab.running.size) {
			if (!tab.queued.size) return;
			for (const id of [...tab.queued.keys()]) await this.client.cancel(id).catch(() => {});
			this.flash("cancelling…", 1500);
			return;
		}
		const recent = tab.stopped && Date.now() - tab.stopped.at < STOP_GRACE ? tab.stopped : undefined;
		const ids = [...tab.running].filter((id) => !recent?.spared.has(id));
		if (!ids.length) return this.flash("stopped. This is your next message being answered; esc again in a moment stops it too", 4000);
		tab.stopped = { at: Date.now(), waiting: tab.awaiting.length, spared: recent?.spared ?? new Set() };
		for (const id of ids) await this.client.cancel(id).catch(() => {});
		if (tab.queued.size && !tab.awaiting.length) {
			for (const id of [...tab.queued.keys()]) await this.client.cancel(id).catch(() => {});
		}
		this.flash("stopping…", 1500);
	}

	// ---- commands --------------------------------------------------------------------------------

	private defineCommands(): void {
		const agentIds = (prefix: string) => this.agents.filter((a) => a.id.startsWith(prefix)).map((a) => ({ value: a.id, label: a.id, description: a.description }));
		const chat = (): Tab | undefined => (this.active.kind === "chat" ? this.active : (this.flash("switch to a conversation tab first"), undefined));
		this.commands = [
			{ name: "help", description: "Commands and keys", run: () => this.help() },
			{ name: "skill:", description: "Run a skill by name (/skill:<name> or /skill:<pack>:<name>)", run: () => this.flash("name a skill after /skill:, for example /skill:tdd", 3000) },
			{
				name: "new", description: "New conversation with this agent in a new tab; --worktree: in a worktree of this conversation's folder", argumentHint: "[--worktree] [name]",
				run: async (args) => {
					const { flag, rest } = worktreeFlag(args);
					const agent = this.active.kind === "chat" ? this.active.agent : this.agents[0].id;
					const name = rest || `s${Date.now().toString(36)}`;
					if (!flag) return this.openTab(agent, name);
					const from = chat();
					if (!from) return;
					if (!from.folder) return this.flash("this conversation has no folder to make a worktree of: open one first with /folder");
					try {
						await this.client.setFolder(agent, name, from.folder);
						const made = await this.client.makeWorktree(agent, name);
						await this.openTab(agent, name);
						this.say(this.active, this.worktreeMade(made));
					} catch (e) {
						this.say(from, c.red(`no worktree was made: ${errText(e)}`));
					}
				},
			},
			{
				name: "agent", description: "Open a tab with another agent", argumentHint: "<id> [session]", getArgumentCompletions: agentIds,
				run: (args) => {
					const [id, session] = args.trim().split(/\s+/);
					if (!id) return this.pickAgent();
					if (!this.agents.some((a) => a.id === id)) return this.flash(`no agent "${id}"`);
					return this.openTab(id, session || "main");
				},
			},
			{
				name: "sessions", description: "List this agent's conversations, or open one", argumentHint: "[name]",
				getArgumentCompletions: async (prefix) => {
					const t = this.active;
					if (t.kind !== "chat") return null;
					const list = await this.client.sessions(t.agent).catch(() => [] as Conversation[]);
					const lookup = (s: string) => list.find((c) => c.session === s);
					const q = prefix.toLowerCase();
					return list
						.filter((s) => s.session.toLowerCase().startsWith(q) || (s.name ?? "").toLowerCase().startsWith(q) || conversationTitle(s, lookup).toLowerCase().startsWith(q))
						.map((s) => {
							const label = conversationTitle(s, lookup);
							return { value: s.name ?? s.session, label, description: `${s.tasks} messages` };
						});
				},
				run: async (args) => {
					const t = chat();
					if (!t) return;
					const wanted = args.trim();
					if (!wanted) return this.pickSession();
					// A conversation is found by its name or title as well as by its key.
					const list = await this.client.sessions(t.agent).catch(() => [] as Conversation[]);
					const lookup = (s: string) => list.find((c) => c.session === s);
					const found = list.find((s) => s.session === wanted) ?? list.find((s) => s.name === wanted) ?? list.find((s) => conversationTitle(s, lookup) === wanted);
					return this.openTab(t.agent, found?.session ?? wanted);
				},
			},
			{ name: "tab", description: "Go to tab number", argumentHint: "<n>", run: (args) => (this.tabs[Number(args) - 1] ? this.activate(this.tabs[Number(args) - 1]) : this.flash("no such tab")) },
			{ name: "close", description: "Close this tab (the conversation stays in the list)", run: () => this.closeTab(this.active) },
			{
				name: "rename", description: "Give this conversation a new name", argumentHint: "<name>",
				run: async (args) => {
					const t = chat();
					if (!t) return;
					if (!args.trim()) return this.flash("usage: /rename <name>");
					const was = t.session;
					const done = await this.client.renameSession(t.agent, was, args.trim());
					const now = done.session;
					for (const tab of this.tabs) if (tab.kind === "chat" && tab.agent === t.agent && tab.session === was) tab.session = now;
					this.saveTabs();
					await this.refreshTaints();
					await this.refreshPins();
					this.say(t, c.gray(`this conversation is now called ${c.bold(done.name ?? now)}`));
				},
			},
			{
				name: "pin", description: "Keep this conversation however long it is not used; /unpin takes that back",
				run: async () => {
					const t = chat();
					if (!t) return;
					await this.client.pinSession(t.agent, t.session, true);
					this.pins.add(`${t.agent}:${t.session}`);
					this.tui.requestRender();
					this.say(t, c.gray("pinned: this conversation stays until you remove it"));
				},
			},
			{
				name: "unpin", description: "Let this conversation go when it has not been used for a while",
				run: async () => {
					const t = chat();
					if (!t) return;
					await this.client.pinSession(t.agent, t.session, false);
					this.pins.delete(`${t.agent}:${t.session}`);
					this.say(t, c.gray("not pinned any more: it is removed by itself once it is neither open nor used for some days"));
				},
			},
			{
				name: "reset", description: "Forget this conversation and start fresh",
				run: async () => {
					const t = chat();
					if (!t) return;
					await this.client.reset(t.agent, t.session);
					this.freshen(t);
				},
			},
			{
				name: "untaint", description: "Clear this conversation's outside-content mark without resetting it",
				run: async () => {
					const t = chat();
					if (!t) return;
					const { untainted } = await this.client.untaint(t.agent, t.session);
					t.pauseNoted = false;
					await this.refreshTaints();
					this.say(t, untainted ? c.gray("outside-content mark cleared for this conversation.") : c.gray("this conversation has no outside-content mark."));
				},
			},
			{
				name: "branch", description: "Go on in a new conversation from one of your messages, or from all of this one; this one stays as it is. --worktree: the new one works in a separate worktree", argumentHint: "[--worktree] [name]",
				run: async (raw) => {
					const t = chat();
					if (!t) return;
					const { flag: inWorktree, rest: args } = worktreeFlag(raw);
					// With a name: all of it. Without: which message to go on from, the latest first.
					let at: number | undefined;
					if (!args) {
						const mine = (await this.client.history(t.agent, t.session, 200).catch(() => [] as Task[])).filter((x) => x.kind === "prompt" && x.parent === undefined && x.meta?.trust === "owner" && x.meta?.steered === undefined && x.status !== "pending" && x.status !== "running");
						if (!mine.length) return this.flash("nothing of yours was said in this conversation yet");
						const items = [{ value: "all", label: "all of it", description: "everything said so far" }, ...mine.map((x) => ({ value: String(x.id), label: short(oneLine(x.prompt.replace(/[\x00-\x1f\x7f]/g, " ")), 70), description: `after this message and its answer · ${new Date(x.created).toLocaleString()}` }))];
						const chosen = await this.pick(`Branch ${t.session} from`, items, "all");
						if (!chosen) return;
						at = chosen === "all" ? undefined : Number(chosen);
					}
					let r: Awaited<ReturnType<Client["branch"]>>;
					try {
						r = await this.client.branch(t.agent, t.session, at, args || undefined, inWorktree);
					} catch (e) {
						return void this.say(t, c.red(`not branched: ${errText(e)}`));
					}
					await this.openTab(t.agent, r.session);
					await this.refreshTaints();
					this.say(this.active, c.gray(`a branch of ${c.bold(t.session)}${at !== undefined ? ", from the message you picked" : ""}: what was said there up to it is here too, what you say here stays here${r.outside ? ". It holds outside content, as that conversation did" : ""}`));
					if (r.worktree) this.say(this.active, this.worktreeMade({ ...r.worktree, base: t.worktree?.branch ?? "" }));
				},
			},
			{ name: "undo", description: "Undo your last message: files the agent changed for it go back to how they were, and what you wrote goes back into the message box", run: () => this.undo(false) },
			{ name: "redo", description: "Bring back what the last /undo took, until you send a new message", run: () => this.undo(true) },
			{
				name: "folder", description: "The folder this conversation works in: open one, or none", argumentHint: "[path|none]",
				run: async (args) => {
					const t = chat();
					if (!t) return;
					const wanted = args.trim();
					if (!wanted) return this.pickFolder();
					return this.setFolder(t, /^(none|off|-)$/i.test(wanted) ? null : this.opts.remote ? wanted : (droppedFiles(wanted, true)?.[0] ?? wanted));
				},
			},
			{
				name: "worktree", description: "Work in a separate checkout of the folder's repository (a worktree); in one: merge it, update it, or discard it", argumentHint: "[name]",
				run: async (args) => {
					const t = chat();
					if (!t) return;
					if (t.worktree) return this.worktreeMenu(t);
					try {
						const made = await this.client.makeWorktree(t.agent, t.session, args.trim() || undefined);
						await this.followWorktree(t);
						this.say(t, this.worktreeMade(made));
					} catch (e) {
						this.say(t, c.red(`no worktree was made: ${errText(e)}`));
					}
				},
			},
			{
				name: "code", description: "The pane beside the conversation: changes (git), files, tool output, what runs, the board", argumentHint: "[changes|files|output|running|board|turn|off]",
				getArgumentCompletions: (prefix) => [...PANE_VIEWS, "turn", "off"].filter((v) => v.startsWith(prefix.trim())).map((v) => ({ value: v, label: v, description: PANE_HELP[v] })),
				run: (args) => {
					const word = args.trim().toLowerCase();
					if (word && word !== "off" && word !== "turn" && !PANE_VIEWS.includes(word as PaneView)) return this.flash("usage: /code [changes|turn|files|output|running|board|off]");
					if (this.active.kind !== "chat") return this.flash("switch to a conversation tab first");
					// What the last message changed: the changes view, counted from before that message.
					if (word === "turn") return this.showCode(true, "turn");
					// Without a word it opens and closes, like the button and ctrl+g.
					this.showCode(word ? word !== "off" : !this.codeOpen, word && word !== "off" ? (word as PaneView) : undefined);
				},
			},
			{
				name: "board", description: "The conversation's boards in the pane beside it: the tasks a job is split into, who has each, what came of it",
				run: () => {
					if (this.active.kind !== "chat") return this.flash("switch to a conversation tab first");
					this.showCode(true, "board");
				},
			},
			{
				name: "goal", description: "Keep the agent working until something is reached; /goal alone shows where it stands", argumentHint: "[objective|pause|resume|clear]",
				getArgumentCompletions: (prefix) => this.loopCompletions("goal", prefix),
				run: (args) => this.loopCmd("goal", args.trim()),
			},
			{
				name: "btw", description: "Ask a quick side question without pausing a goal, steering, or adding to the conversation", argumentHint: "<question>",
				run: (args) => this.btwCmd(args.trim()),
			},
			{
				name: "swarm", description: "Have the agent lead a job: sub-agents work it through on the board, and the answer is checked; /swarm alone shows where it stands", argumentHint: "[what is to be done|pause|resume|clear]",
				getArgumentCompletions: (prefix) => this.loopCompletions("swarm", prefix),
				run: (args) => this.loopCmd("swarm", args.trim()),
			},
			{ name: "stop", description: "Stop what the agent is doing (also: esc)", run: () => (this.active.running.size || this.active.queued.size ? this.stopRunning(this.active) : this.flash("nothing is running")) },
			{
				name: "model", description: "Show or switch this conversation's model", argumentHint: "[provider/id|default]",
				getArgumentCompletions: async (prefix) => {
					const items = (await this.client.models().catch(() => [])).filter((m) => m.includes(prefix)).slice(0, 50).map((m) => ({ value: m, label: m }));
					const t = this.active;
					if (t.kind === "chat" && t.model && "default".startsWith(prefix.trim().toLowerCase())) items.unshift({ value: "default", label: "default" });
					return items;
				},
				run: async (args) => {
					const t = chat();
					if (!t) return;
					const info = this.agents.find((a) => a.id === t.agent)!;
					const wanted = args.trim();
					if (!wanted) return this.pickModel();
					const res = await this.client.setModel(t.agent, wanted === "default" ? null : wanted, t.session);
					t.model = res.override;
					this.say(t, res.override ? c.gray(`this conversation now uses ${c.bold(res.override)} (saved; other conversations of ${t.agent} keep their own models)`) : c.gray(`this conversation uses ${t.agent}'s default model (${c.bold(res.model ?? info.model ?? "?")}) again`));
				},
			},
			{
				name: "voice", description: "Dictate the message instead of typing it (ctrl+r does the same)", argumentHint: "[language, for example de-DE]",
				run: async (args) => {
					if (!chat()) return;
					await this.dictate(args.trim() || undefined);
				},
			},
			{
				name: "reasoning", description: "How much this conversation's model thinks before it answers", argumentHint: "[off|minimal|low|medium|high|xhigh|max|default]",
				getArgumentCompletions: (prefix) => [...REASONING_ITEMS, { value: "default", label: "default", description: "use the agent's default reasoning level" }].filter((x) => x.value.startsWith(prefix.trim())),
				run: async (args) => {
					const t = chat();
					if (!t) return;
					const info = this.agents.find((a) => a.id === t.agent)!;
					const level = args.trim();
					if (!level) return this.pickReasoning();
					const res = await this.client.setThinking(t.agent, level === "default" ? null : level, t.session);
					t.reasoning = res.override;
					this.say(t, res.override ? c.gray(`this conversation now reasons at level ${c.bold(res.override)} (saved; other conversations of ${t.agent} keep their own levels)`) : c.gray(`this conversation uses ${t.agent}'s default reasoning (${c.bold(res.thinking ?? info.thinking)}) again`));
				},
			},
			{
				name: "mode", description: "How much this conversation may do without asking", argumentHint: "[auto|safe|manual|bypass|plan|default]",
				getArgumentCompletions: (prefix) => [...MODE_ITEMS, { value: "default", label: "default", description: "use the agent's default mode" }].filter((m) => m.value.startsWith(prefix.trim())),
				run: async (args) => {
					const t = chat();
					if (!t) return;
					return args.trim() ? this.setMode(t, args.trim()) : this.pickMode();
				},
			},
			{
				name: "attach", description: "Attach a file to your next message (or drop it on the terminal)", argumentHint: "<path>",
				run: (args) => (args.trim() ? (droppedFiles(args.trim()) ?? [args.trim()]).forEach((f) => this.attachFile(f)) : this.flash("usage: /attach <path>, or drag a file onto the terminal")),
			},
			{
				name: "detach", description: "Remove attached files", argumentHint: "[n]",
				run: (args) => {
					const t = this.active;
					if (args.trim()) t.attachments.splice(Number(args) - 1, 1);
					else t.attachments = [];
					this.tui.requestRender();
				},
			},
			{
				name: "status", description: "Running tasks and live sessions",
				run: async () => {
					const s = await this.client.status();
					const lines = [
						`${c.gray("model slots")} ${s.limiter.active}/${s.limiter.max} busy, ${s.limiter.waiting} waiting`,
						...s.running.map((r: any) => `${c.yellow("●")} task #${r.task} ${r.agent}/${r.session} ${c.gray(r.kind)}`),
						...(s.queued ?? []).map((q: any) => `${c.yellow("◷")} task #${q.task} ${q.agent}/${q.session} ${c.gray(`${q.kind} · ${q.waiting > 1 ? `#${q.position} of ${q.waiting}` : `#${q.position}`} in line${q.model ? ` (${q.model})` : ""}`)}`),
						...s.sessions.map((x: any) => `${c.gray("session")} ${x.agent}/${x.session}${x.busy ? c.yellow(" busy") : ""}${x.tainted ? c.yellow(` tainted: ${x.tainted}`) : ""}`),
					];
					this.say(this.active, lines.join("\n"));
				},
			},
			{
				name: "sources", description: "Event sources: what can wake an agent, and who is subscribed",
				run: async () => {
					const list = await this.client.sources();
					const t = this.active;
					if (!list.length) return void this.say(t, c.gray(`no event sources configured. They go into "sources" in pine.json (for all agents) or an agent.json; docs/references/source-types.md has the types.`));
					this.say(t, list.map((x) => `${c.bold(x.name)}${x.scope === "global" ? "" : c.gray(` (of ${x.scope})`)} ${c.gray(x.type)} ${x.error ? c.red(`not running: ${x.error}`) : x.running ? c.green("running") : c.gray("idle")}${x.description ? c.gray(` · ${x.description}`) : ""}${x.status ? `\n  ${x.status}` : ""}\n${c.gray(`  subscribers: ${x.subscribers.join(", ") || "none"} · ${x.last ? `last event ${new Date(x.last.ts).toLocaleTimeString("sv-SE")}, ${x.events} since start` : "no events since start"}`)}`).join("\n"));
					this.say(t, c.gray("/subscribe <source> [what to do] wakes this tab's agent on the source's events · /unsubscribe <source> stops that"), false);
				},
			},
			{
				name: "subscribe", description: "Wake on an event source: this conversation (local), the agent, or all agents (global)", argumentHint: "[local|agent|global] <source> [what to do]",
				getArgumentCompletions: async (prefix) => {
					const words = prefix.split(/\s+/);
					const scoped = SCOPES.includes(words[0]);
					if (words.length > (scoped ? 2 : 1)) return null;
					const typed = scoped ? (words[1] ?? "") : words[0];
					const lead = scoped ? `${words[0]} ` : "";
					const sources = (await this.client.sources().catch(() => [])).filter((x) => String(x.name).startsWith(typed)).map((x) => ({ value: `${lead}${x.name} `, label: x.name, description: `${x.type}${x.description ? ` · ${x.description}` : ""}` }));
					return scoped ? sources : [...SCOPES.filter((x) => x.startsWith(typed)).map((x) => ({ value: `${x} `, label: x, description: SCOPE_HELP[x] })), ...sources];
				},
				run: async (args) => {
					const t = chat();
					if (!t) return;
					const words = args.trim().split(/\s+/).filter(Boolean);
					// Said without a scope, it means here: this conversation. In an agent's main conversation that is the agent.
					const scope = SCOPES.includes(words[0]) ? words.shift()! : "local";
					const [source, ...note] = words;
					if (!source) return this.flash("usage: /subscribe [local|agent|global] <source> [what the agent should do]  (see /sources)");
					const details = { note: note.join(" ") || undefined };
					if (scope === "global") {
						const info = await this.client.subscribeAll(source, details);
						return void this.say(t, `${c.green("✓")} ${c.gray(`all agents are subscribed to ${source} (${info.running ? "running" : "not running"}). Each event wakes ${info.agents.join(", ") || "nobody yet"}, each in their main conversation.`)}`);
					}
					const local = scope === "local" && t.session !== "main";
					const info = await this.client.subscribeTo(t.agent, source, { ...details, session: local ? t.session : "main" });
					this.say(t, `${c.green("✓")} ${c.bold(t.agent)} ${c.gray(`is subscribed to ${source} (${info.running ? "running" : "not running"}). ${local ? "Each event arrives here, in this conversation, and wakes it. Closing this conversation ends the subscription." : `Each event arrives in the agent's main conversation${t.session === "main" ? ", here," : ""} and wakes it.`}`)}`);
				},
			},
			{
				name: "unsubscribe", description: "End a subscription of this conversation, the agent, or all agents", argumentHint: "[local|agent|global] <source>",
				getArgumentCompletions: async (prefix) => (prefix.trim().includes(" ") ? null : (await this.client.sources().catch(() => [])).filter((x) => String(x.name).startsWith(prefix.trim()) && x.subscribers.length).map((x) => ({ value: x.name, label: x.name, description: `${x.type} · subscribed: ${x.subscribers.join(", ")}` }))),
				run: async (args) => {
					const t = chat();
					if (!t) return;
					const words = args.trim().split(/\s+/).filter(Boolean);
					const scope = SCOPES.includes(words[0]) ? words.shift()! : t.session === "main" ? "agent" : "local";
					const source = words[0];
					if (!source) return this.flash("usage: /unsubscribe [local|agent|global] <source>");
					if (scope === "global") return void this.say(t, c.gray((await this.client.unsubscribeAll(source)).unsubscribed ? `all agents: no longer subscribed to ${source}` : `there was no subscription of all agents to ${source}`));
					const session = scope === "agent" ? "main" : t.session;
					const r = await this.client.unsubscribeFrom(t.agent, source, session);
					const what = session === "main" ? t.agent : "this conversation";
					this.say(t, c.gray(r.unsubscribed ? `${what} is no longer subscribed to ${source}` : `${what} was not subscribed to ${source} directly (see /sources for who is)`));
				},
			},
			{
				name: "mcp", description: "MCP servers: list them, or sign in to one", argumentHint: "[login [name]]",
				getArgumentCompletions: async (prefix) => {
					if (!prefix.startsWith("login ")) return [{ value: "login ", label: "login", description: "sign in to a remote server through the browser" }].filter((x) => x.value.startsWith(prefix));
					// Only the names here: asking every server for its state would take seconds.
					const servers = (await this.opts.mcp?.list(false).catch(() => [])) ?? [];
					const typed = prefix.slice(6).trim();
					return servers.filter((sv) => /^https?:/.test(sv.target) && sv.name.includes(typed)).map((sv) => ({ value: `login ${sv.name}`, label: sv.name, description: sv.target }));
				},
				run: async (args) => {
					const t = this.active;
					const mcp = this.opts.mcp;
					if (!mcp) return this.flash("not available in this UI; use pine mcp in a shell");
					const [sub, given] = args.trim().split(/\s+/);
					const table = (servers: Awaited<ReturnType<typeof mcp.list>>, checking: boolean) =>
						servers.length
							? servers.map((sv) => `${c.bold(sv.name.padEnd(14))} ${(/^connected/.test(sv.state ?? "") ? c.green : /sign-in/.test(sv.state ?? "") ? c.yellow : c.gray)((sv.state ?? (checking ? "checking…" : "")).padEnd(16))} ${c.gray(sv.scope === "global" ? `all agents: ${sv.agents.join(", ") || "nobody"}` : !sv.session ? `only ${sv.scope}` : sv.scope === t.agent && sv.session === t.session ? "only this conversation" : `only the conversation ${sv.session} of ${sv.scope}, not this one`)}\n${" ".repeat(15)}${c.gray(sv.target)}`).join("\n")
							: c.gray("no MCP servers configured");
					if (!sub) {
						// Show what is configured at once; whether each server connects arrives a moment later.
						const line = this.say(t, table(await mcp.list(false), true));
						void mcp.list(true).then((servers) => (line.setText(asText(table(servers, false), true)), this.tui.requestRender())).catch(() => {});
						return;
					}
					if (sub !== "login") return this.flash("usage: /mcp, or /mcp login [name]");
					let name: string | undefined = given;
					if (!name) {
						const remote = (await mcp.list(false)).filter((sv) => /^https?:/.test(sv.target));
						if (!remote.length) return this.flash("no remote MCP server is configured");
						name = remote.length === 1 ? remote[0].name : await this.pick("Sign in to which server?", remote.map((sv) => ({ value: sv.name, label: sv.name, description: sv.target })));
						if (!name) return;
					}
					const line = this.say(t, c.gray(`signing in to ${name}… your browser opens the sign-in page`));
					let shown = "";
					const code = await mcp.login(name, (text) => {
						shown += text;
						line.setText(c.gray(asText(shown.trim())));
						this.tui.requestRender();
					});
					if (code !== 0) return void this.say(t, c.red(`sign-in to ${name} did not complete`), false);
					await this.client.post("/mcp/refresh").catch(() => {});
					this.say(t, `${c.green("✓")} signed in to ${c.bold(name)}${c.gray(". The server's tools are available from your next message.")}`, false);
				},
			},
			{ name: "events", description: "Open the live event log", run: () => this.openEvents() },
			{
				name: "tasks", description: "Recent tasks of this agent",
				run: async () => {
					const t = this.active;
					const tasks = await this.client.get<Task[]>(`/tasks?limit=15${t.kind === "chat" ? `&agent=${t.agent}` : ""}`);
					this.say(t, tasks.reverse().map((x) => `${c.gray(`#${String(x.id).padEnd(4)}`)} ${(x.status === "done" ? c.green : x.status === "failed" ? c.red : c.yellow)(x.status.padEnd(9))} ${`${x.agent}/${x.session}`.padEnd(20)} ${c.gray(short(oneLine(x.meta?.label ?? x.prompt), 60))}`).join("\n") || c.gray("no tasks"));
					this.say(t, c.gray("/task <id> opens one and shows what it did"), false);
				},
			},
			{
				name: "task", description: "Show what one task did, step by step (a sub-agent, for example)", argumentHint: "<id>",
				getArgumentCompletions: async (prefix) => {
					const tasks = await this.client.get<Task[]>("/tasks?limit=40").catch(() => []);
					return tasks.filter((x) => String(x.id).startsWith(prefix.trim())).map((x) => ({ value: String(x.id), label: `#${x.id}`, description: `${x.depth > 0 ? childKind(x.kind) : x.kind} · ${x.agent} · ${x.status} · ${short(oneLine(x.meta?.label ?? x.prompt), 50)}` }));
				},
				run: (args) => (/^\d+$/.test(args.trim()) ? this.openTask(Number(args.trim())) : this.flash("usage: /task <id>  (the ids are in /tasks)")),
			},
			{ name: "approve", description: "Allow the action that waits for approval", argumentHint: "[id] [always]", run: (args) => this.answer(args.trim(), true) },
			{ name: "deny", description: "Refuse the action that waits for approval", argumentHint: "[id]", run: (args) => this.answer(args.trim(), false) },
			{
				name: "state", description: "Shared state", argumentHint: "[key pattern]",
				run: async (args) => {
					const rows = await this.client.state(args.trim() || "#");
					this.say(this.active, rows.map((r) => `${c.bold(r.key)} = ${JSON.stringify(r.value)}`).join("\n") || c.gray("nothing stored"));
				},
			},
			{
				name: "emit", description: "Publish an event as yourself", argumentHint: "<topic> [json]",
				run: async (args) => {
					const m = args.trim().match(/^(\S+)\s*([\s\S]*)$/);
					if (!m) return this.flash("usage: /emit <topic> [json]");
					const r = await this.client.emit(m[1], m[2] ? JSON.parse(m[2]) : null);
					this.flash(`event #${r.id} published on ${m[1]}`);
				},
			},
			{
				name: "paste", description: "Attach the picture that is on the clipboard (a screenshot, for example) to your next message",
				run: async () => {
					if (!chat()) return;
					const file = await this.clipboardImage();
					if (file) this.attachFile(file);
					else this.flash("there is no picture on the clipboard (text is pasted with your terminal's own paste)");
				},
			},
			{
				name: "notify", description: "Bell and notification when the agent is done or needs you while the terminal is not in front", argumentHint: "[on|off]",
				getArgumentCompletions: (prefix) => ["on", "off"].filter((x) => x.startsWith(prefix.trim())).map((x) => ({ value: x, label: x })),
				run: (args) => {
					const want = args.trim();
					if (want && want !== "on" && want !== "off") return this.flash("usage: /notify [on|off]");
					if (want) {
						this.notify = want === "on";
						this.saveTabs();
					}
					this.flash(this.notify ? "notifications are on: a bell and a notification when the agent is done, fails or needs your approval while this window is not in front" : "notifications are off");
				},
			},
			{
				name: "compact", description: "Shorten this conversation: the earlier part becomes a summary, which frees the model's context",
				run: async () => {
					const t = chat();
					if (t) this.adopt(t, (await this.client.compact(t.agent, t.session)).task);
				},
			},
			{
				name: "copy", description: "Copy the agent's last answer to the clipboard",
				run: async () => {
					const t = chat();
					if (!t) return;
					if (!t.lastAnswer) return this.flash("there is no answer to copy yet");
					const done = await this.copyText(t.lastAnswer);
					this.flash(done === true ? `copied the last answer (${t.lastAnswer.length} characters)` : `not copied: ${done}`);
				},
			},
			{
				name: "export", description: "Save this conversation as Markdown, or copy it", argumentHint: "[copy] [full]",
				getArgumentCompletions: (prefix) => [{ value: "copy", label: "copy", description: "to the clipboard instead of a file" }, { value: "full", label: "full", description: "with thinking and tool calls" }].filter((x) => x.value.startsWith(prefix.trim().split(/\s+/).at(-1) ?? "")),
				run: async (args) => {
					const t = chat();
					if (!t) return;
					const words = args.trim().split(/\s+/).filter(Boolean);
					const unknown = words.find((w) => w !== "copy" && w !== "full");
					if (unknown) return this.flash(`usage: /export [copy] [full] (not "${unknown}")`);
					const text = await this.markdownOf(t, words.includes("full"));
					if (words.includes("copy")) {
						const done = await this.copyText(text);
						return this.flash(done === true ? `copied the conversation as Markdown (${text.length} characters)` : `not copied: ${done}`);
					}
					const stamp = new Date().toLocaleString("sv-SE").replace(/[-:]/g, "").replace(" ", "-").slice(0, 13);
					const file = path.join(this.opts.cwd ?? process.cwd(), `pine-${`${t.agent}-${t.session}`.replace(/[^A-Za-z0-9._-]+/g, "_")}-${stamp}.md`);
					await fs.promises.writeFile(file, text, { flag: "wx" }).catch(async () => fs.promises.writeFile(file.replace(/\.md$/, `-${Date.now() % 1000}.md`), text));
					this.say(t, c.gray(`saved this conversation as ${tilde(file)}`));
				},
			},
			{ name: "clear", description: "Clear this tab's view (the conversation is kept)", run: () => (this.active.doc.clear(), this.tui.requestRender()) },
			{ name: "quit", description: "Leave", run: () => this.stop() },
			{ name: "exit", description: "Leave", run: () => this.stop() },
		];
	}

	private findCommand(input: string): { cmd: Command; args: string } | undefined {
		const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(input);
		if (!m) return undefined;
		const cmd = this.commands.find((x) => x.name === m[1] && x.name !== "skill:");
		return cmd ? { cmd, args: m[2] ?? "" } : undefined;
	}

	private async run(input: string): Promise<void> {
		const match = this.findCommand(input);
		if (!match) return;
		try {
			await match.cmd.run(match.args);
		} catch (e) {
			this.say(this.active, c.red(`/${match.cmd.name}: ${errText(e)}`));
		}
	}

	private help(): void {
		const cmds = this.commands.filter((x) => x.name !== "exit").map((x) => `  ${c.accent(`/${x.name}`)}${x.argumentHint ? c.gray(` ${x.argumentHint}`) : ""}${" ".repeat(Math.max(1, 24 - x.name.length - (x.argumentHint?.length ?? -1) - 2))}${x.description}`);
		const keys = [
			["enter", "send; while the agent works, the message goes into that work at the agent's next step"], ["alt+enter", "send, but let it wait until the agent is done with what it is doing"], ["shift+enter", "new line"], ["esc", "stop the agent"], ["tab", "next tab (when the input is empty)"], ["shift+tab", "next mode: auto, plan, safe, manual, bypass (when the input is empty)"],
			["alt+1..9", "go to tab"], ["ctrl+t", "new conversation"], ["ctrl+w", "close tab"], ["ctrl+g", "open or close the code pane (changes, files, tool output)"], ["ctrl+r", "dictate the message instead of typing it; enter ends it"], ["pgup / pgdn", "scroll"], ["mouse", "click a tab, its ×, +, ▤ code, a web address, a thought (to open it, and anywhere on it to close it), or agent / conversation / folder / model / reasoning / mode in the bottom bar; drop files to attach"], ["ctrl+c twice, ctrl+d", "quit"],
		].map(([k, d]) => `  ${c.accent(k.padEnd(22))} ${d}`);
		this.say(this.active, [c.bold("Commands"), ...cmds, "", c.bold("Keys"), ...keys].join("\n"));
	}

	// ---- approvals -------------------------------------------------------------------------------

	private plain(tab: Tab): any[] {
		return [...tab.approvals.values()].map((a) => a.req).filter(isPlain);
	}

	private ask(tab: Tab, req: any): void {
		if (tab !== this.active) return;
		if (this.dialog) {
			// One more plain request joins the dialog that asks about its tab's: one alone becomes a list.
			if (!isPlain(req) || this.dialog.of !== tab || this.dialog.id === req.id) return;
			this.asked.add(req.id);
			if (this.dialog.list) return void this.tui.requestRender();
			this.closeDialog();
		}
		if (isPlain(req) && this.plain(tab).length > 1) return this.askList(tab);
		const dialog = new ApprovalDialog(req, (answer, values) => {
			this.closeDialog();
			if (answer === "later") return; // the status line keeps saying that an approval is open
			void this.client.decide(req.id, answer !== "deny", answer === "always", values, answer === "persist").catch((e) => this.flash(errText(e)));
		});
		const handle = this.tui.showOverlay(dialog, { anchor: "center", width: "76%", minWidth: 40 });
		handle.focus();
		this.dialog = { id: req.id, handle, dismiss: () => this.closeDialog(), waits: true, ...(isPlain(req) ? { of: tab } : {}) };
		this.asked.add(req.id);
		this.tui.requestRender();
	}

	/** Every plain request a tab holds, asked as one list. */
	private askList(tab: Tab): void {
		const listed = () => this.plain(tab);
		const dialog = new ApprovalsDialog(
			listed,
			(a) => {
				if ("later" in a) return this.closeDialog();
				// One answered by itself leaves the list open with the rest: the event that says so redraws it.
				for (const id of a.ids) void this.client.decide(id, a.answer !== "deny", a.answer === "always").catch((e) => this.flash(errText(e)));
			},
			() => this.tui.terminal.rows,
		);
		const handle = this.tui.showOverlay(dialog, { anchor: "center", width: "76%", minWidth: 40 });
		handle.focus();
		this.dialog = { id: `list:${listed()[0].id}`, handle, dismiss: () => this.closeDialog(), waits: true, of: tab, list: true };
		for (const r of listed()) this.asked.add(r.id);
		this.tui.requestRender();
	}

	/** A request is gone: the dialog for it closes, and a list closes with its last row. */
	private gone(id: string): void {
		if (this.dialog?.list) {
			if (!this.plain(this.dialog.of!).length) this.closeDialog();
		} else if (this.dialog?.id === id) this.closeDialog();
	}

	/**
	 * Requests can be open side by side: a tool that asks from inside itself (remove_source) does so
	 * while its neighbours of the same step run, and one can arrive while a menu is open. Only one
	 * dialog fits, so the others have just their line in the conversation. Each of them gets its
	 * dialog when the one before it is gone. One that was put off is not asked again by itself.
	 */
	private askNext(): void {
		if (this.dialog || this.stopped) return;
		const next = [...this.active.approvals.values()].find((a) => !this.asked.has(a.req.id));
		if (next) this.ask(this.active, next.req);
	}

	/** Forget the questions the daemon no longer has open: their cards say so, and a dialog for one closes. */
	private async dropAnswered(): Promise<void> {
		const pending = await this.client.approvals().catch(() => undefined);
		if (!pending) return;
		const open = new Set(pending.map((p) => p.id));
		for (const tab of this.tabs) {
			for (const [id, a] of tab.approvals) {
				if (open.has(id)) continue;
				a.card.setText(`${c.gray("– no longer open:")} ${c.bold(asText(a.req.tool))} ${c.gray("(pine was restarted, or the request ran out of time)")}`);
				tab.approvals.delete(id);
				this.asked.delete(id);
				this.gone(id);
			}
		}
		this.tui.requestRender();
	}

	private closeDialog(): void {
		this.dialog?.handle.hide();
		this.dialog = undefined;
		this.dialogClosedAt = Date.now();
		this.tui.setFocus(this.editor);
		this.tui.requestRender();
		// After what closed this one has run to its end: a menu that leads to another menu opens that one first.
		setImmediate(() => this.askNext());
	}

	private async answer(args: string, allow: boolean): Promise<void> {
		const words = args.split(/\s+/).filter(Boolean);
		const always = allow && words.includes("always");
		const id = words.find((w) => w !== "always") ?? "";
		const pending = await this.client.approvals();
		const target = id || (pending.length === 1 ? pending[0].id : "");
		if (!target) return this.flash(pending.length ? `several requests wait: ${pending.map((p) => p.id).join(", ")}` : "nothing waits for approval");
		// One that needs a value from you is answered in its dialog, where the value is typed without being shown.
		const req = pending.find((p) => p.id === target);
		if (allow && req?.inputs?.length) return this.ask(this.active, req);
		const r = await this.client.decide(target, allow, always);
		if (!r.decided) this.flash("that request was already answered");
	}

	// ---- events ----------------------------------------------------------------------------------

	private tabFor(p: any): Tab | undefined {
		if (p?.root !== undefined) {
			const byRoot = this.tabs.find((t) => t.kind === "chat" && t.roots.has(p.root));
			if (byRoot) return byRoot;
		}
		return undefined;
	}

	private onEvent(e: PineEvent): void {
		const p = (e.payload ?? {}) as any;
		const [ns, , kind] = e.topic.split("/");
		this.logEvent(e);
		if (e.topic === "pine/skills" || e.topic === "pine/automations") {
			this.invalidateSkills();
			void this.refreshSkills();
		}

		if (ns === "approval") {
			if (e.topic === "approval/requested") {
				const tab = this.tabFor(p) ?? this.active;
				const card = this.say(tab, `${c.yellow("⚠ approval needed")} ${c.bold(asText(p.tool))} ${c.gray(short(tuiApprovalOneLine(p), 120))}\n${c.gray(`  ${asText(p.why)} · ${p.inputs?.length ? "it needs something only you have: /approve opens the dialog to enter it" : `/approve${p.remember ? ", /approve always" : ""}`} or /deny`)}`);
				tab.approvals.set(p.id, { card, req: p });
				this.attention(`pine: ${tab.agent} needs your approval`, typeof p.agent === "string" ? p.agent : tab.agent);
				this.ask(tab, p);
			} else if (e.topic === "approval/decided") {
				for (const tab of this.tabs) {
					const a = tab.approvals.get(p.id);
					if (!a) continue;
					a.card.setText(`${p.allow ? c.green("✓ allowed") : c.red("✗ denied")} ${c.bold(asText(a.req.tool))} ${c.gray(`(${p.by})${p.always ? ` · ${p.remember} will not ask again in this conversation` : ""}`)}`);
					tab.approvals.delete(p.id);
				}
				this.asked.delete(p.id);
				this.gone(p.id);
				this.tui.requestRender();
			}
			return;
		}
		if (e.source === "timer") {
			const late = lateSchedule(p);
			if (!late || (late.agent && this.agents.find((a) => a.id === late.agent)?.notify === false)) return;
			const n = formatLateScheduleNotification(late);
			const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === late.agent && t.session === late.session) ?? this.active;
			if (tab) this.say(tab, `${c.yellow(n.title)} ${c.gray(n.body)}`);
			return this.attention(`pine: ${n.title}`, late.agent);
		}
		if (e.topic === "pine/conversation") return void this.followed(p);
		if (e.topic === "pine/settings") {
			if (p.key === "ui.toolCalls") void this.refreshToolCalls();
			else if (p.key === "defaults.chatTitles") void this.refreshPins();
			else if (p.key === "defaults.standardSkills") {
				this.invalidateSkills();
				void this.refreshSkills();
			}
			return;
		}
		if (e.topic === "pine/agents") {
			this.invalidateSkills();
			void this.refreshSkills();
			void this.client.agents().then((a) => (this.agents = a)).catch(() => {});
			return;
		}
		// Something changed on a board: the pane reads it again while it shows the boards.
		if (e.topic === "pine/board") return void (this.codeOpen && this.code.view === "board" && this.code.touch());
		// Agent opened a file in the side pane (`open_file` tool).
		if (e.topic === "pine/file") {
			if (typeof p.file === "string" && p.file && this.active?.kind === "chat" && this.active.agent === p.agent && this.active.session === p.session) {
				this.showCode(true, { file: p.file });
			}
			return;
		}
		if (ns !== "agent") return;
		if (kind === "goal" || kind === "swarm") return this.loopEvent(kind, p);
		if (kind === "btw") return this.btwEvent(p);

		// A tab on one task follows that task and whatever it starts itself.
		for (const t of this.tabs) {
			if (t.kind !== "task") continue;
			if (kind === "started" && p.parent !== undefined && t.roots.has(p.parent)) t.roots.add(p.task);
			if (t.roots.has(p.task)) this.live(t, kind, p, (p.depth ?? 0) - t.baseDepth);
		}

		if (kind === "queued" && typeof p.task === "number") {
			const q = {
				task: p.task,
				position: Number(p.position) || 1,
				waiting: Number(p.waiting) || 1,
				active: Number(p.active) || 0,
				max: Number(p.max) || 1,
				...(typeof p.model === "string" ? { model: p.model } : {}),
				since: typeof p.since === "number" ? p.since : Date.now(),
			};
			let changed = false;
			if (isConversationTurn(p)) {
				const own = this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session);
				if (own && !own.running.has(q.task)) {
					own.queued.set(q.task, q);
					own.roots.add(q.task);
					changed = true;
				}
			}
			for (const t of this.tabs) {
				if (t.kind === "task" && t.task === q.task && !t.running.has(q.task)) {
					t.queued.set(q.task, q);
					changed = true;
				}
			}
			if (changed) this.tui.requestRender();
			return;
		}

		if (kind === "withdrawn" && typeof p.task === "number") {
			let changed = false;
			for (const t of this.tabs) {
				if (t.queued.delete(p.task)) changed = true;
			}
			if (changed) this.tui.requestRender();
			return;
		}

		if (kind === "started" || kind === "done" || kind === "failed") {
			if (typeof p.task === "number") {
				for (const t of this.tabs) t.queued.delete(p.task);
			}
		}

		if (kind === "steered") {
			// A message that went into running work: ours is on screen already, somebody else's is shown.
			const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session);
			if (!tab || tab.roots.has(p.by)) return;
			tab.roots.add(p.by);
			const i = tab.awaiting.findIndex((a) => String(p.prompt ?? "").startsWith(a));
			if (i >= 0) tab.awaiting.splice(i, 1);
			else {
				this.user(tab, ownerWords(p.prompt, p), p.kind === "prompt" ? "elsewhere" : p.kind);
				// Only an owner reply steered after the questions answers them (`ANSWERED_BY_MESSAGE`).
				if (tab.asks && isOwnerQuestionReply(p) && Number(p.by) > tab.asks.task) this.closeAsks(tab);
			}
			this.tui.requestRender();
			return;
		}

		if (kind === "started" && isConversationTurn(p)) {
			if (p.kind === "prompt" && !p.compact && typeof p.agent === "string" && typeof p.session === "string") {
				const titleKey = `${p.agent}:${p.session}`;
				const topic = promptTopic(typeof p.body === "string" && p.body.trim() ? p.body : String(p.prompt ?? ""));
				if (topic && !this.names.has(titleKey) && !this.topics.has(titleKey)) this.topics.set(titleKey, topic);
			}
			// A top-level task (or a message sent from another conversation into this one): shown in its own tab.
			const own = p.depth === 0 ? (this.tabFor(p) ?? this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session)) : this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session);
			const caller = (p.depth ?? 0) > 0 ? this.tabFor(p) : undefined;
			if (!own) {
				if (p.depth === 0) {
					// An event woke the agent in a conversation nobody is looking at: say so where that agent is on screen.
					const home = p.kind === "event" ? this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent) : undefined;
					if (home) this.button(home, `${c.yellow("⚡")} ${c.gray(`an event woke ${p.agent} in the conversation`)} ${c.bold(String(p.session))} ${c.accent("▸ open")}`, () => void this.openTab(p.agent, String(p.session)), true);
				}
			} else {
				const i = own.awaiting.findIndex((a) => String(p.prompt ?? "").startsWith(a));
				if (i >= 0) {
					own.awaiting.splice(i, 1);
					// It waited behind work that esc just stopped: the next esc is not meant for it.
					if (own.stopped && own.stopped.waiting > 0 && Date.now() - own.stopped.at < STOP_GRACE) {
						own.stopped.waiting--;
						own.stopped.spared.add(p.task);
					}
				} else if (p.compact) {
					this.say(own, c.gray("⟲ shortening the conversation: the earlier part becomes a summary…"));
				} else if (p.requeued) {
					// A message that was given to work which ended, or was stopped, before reading it. It is on
					// screen already and is answered now; an esc pressed for the old work is not meant for it.
					if (p.kind === "prompt" && own.stopped && Date.now() - own.stopped.at < STOP_GRACE) own.stopped.spared.add(p.task);
				} else if (!own.roots.has(p.task)) {
					if (p.kind === "event" && p.label) this.eventLine(own, String(p.label), String(p.prompt ?? ""));
					// A round of a goal was announced by the goal's own line; its text is the same every round.
					else if (p.kind === "notify") {
						if (isRestartContinue(p.kind, p.label)) this.say(own, c.gray("↻ continued after restart"));
						else if (!isGoalRound(p.kind, p.label)) this.pineLine(own, p.label, p.body);
					} else this.user(own, ownerWords(p.prompt, p), p.kind === "prompt" ? "elsewhere" : p.kind === "thread" ? threadFrom(p.from, p.agent) : p.kind);
					// What came with it and was not typed here: a photo sent on Telegram, a picture a camera saved.
					for (let n = 0; n < Number(p.images ?? 0); n++) this.picture(own, `picture ${n + 1}`, () => this.client.taskImage(p.task, n));
				}
				own.roots.add(p.task);
				if (own.asks && own.asks.task !== p.task && isOwnerQuestionReply(p)) this.closeAsks(own);
				own.running.add(p.task);
				if (own.running.size === 1) {
					own.startedAt = Date.now();
					own.toolCalls = 0;
					own.tokens = { input: 0, output: 0, cached: 0 };
				}
				this.tui.requestRender();
			}
			if (caller && caller !== own) this.live(caller, kind, p, p.depth ?? 0);
			return;
		}
		const own = this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session && t.roots.has(p.task));
		if (own) this.live(own, kind, p, 0);
		const caller = this.tabFor(p);
		if (caller && caller !== own) this.live(caller, kind, p, p.depth ?? 0);
	}

	// ---- goal mode ---------------------------------------------------------------------------------
	// The daemon keeps the goal and decides everything about it; here it is asked for, and shown.

	/** One line on where a goal stands, with the judge's reason under it; `full` adds the objective. */
	private goalLine(g: GoalInfo, full = false): string {
		const mark = g.status === "met" ? c.green("✓") : g.status === "active" ? c.accent("◎") : c.yellow("‖");
		const more = [...(g.reason ? [short(oneLine(g.reason), 200)] : []), ...(full ? [`the goal: ${short(oneLine(g.objective), 300)}`] : [])];
		return `${mark} ${c.bold("goal")} ${c.gray(g.note)}${more.map((m) => `\n${c.gray(`  ${m}`)}`).join("")}`;
	}

	/** The daemon reports on a goal: it was set, a round was judged, it stopped or was cleared. */
	/**
	 * A conversation was changed by another hand than this UI's: the main agent opened or closed a
	 * tab, gave a conversation another name, removed one or pinned it, or the owner gave it another
	 * folder or a worktree in another UI. The tabs follow. A tab that is opened this way never takes
	 * the place of the one the owner is in.
	 */
	private async followed(p: any): Promise<void> {
		const agent = String(p.agent ?? "");
		const key = (s: string) => safeName(s).replace(/^_+/, "") || "main";
		const showing = this.tabs.filter((t) => t.kind === "chat" && t.agent === agent && key(t.session) === key(String(p.session ?? "")));
		if (p.change === "open") {
			if (!showing.length) await this.openTab(agent, String(p.session ?? "main"), false);
		} else if (p.change === "close") {
			for (const t of showing) if (this.tabs.length > 1) this.closeTab(t);
		} else if (p.change === "rename" && typeof p.to === "string") {
			for (const t of showing) t.session = p.to;
			if (showing.length) this.saveTabs();
			void this.refreshPins();
		} else if (p.change === "remove") {
			// A tab that showed it has nothing left to show.
			for (const t of showing) this.dropTab(t);
			if (!this.tabs.length) await this.openTab(agent, "main");
			else if (showing.includes(this.active)) this.activate(this.tabs[0]);
			if (showing.length) this.saveTabs();
		} else if (p.change === "pin" || p.change === "title") void this.refreshPins();
		// Its folder was changed, or a worktree made or discarded, in another UI: the bar says where it works now.
		else if (p.change === "folder" && showing.length) await this.followWorktree(showing[0]);
		else if (p.change === "model" && showing.length) {
			const res = await this.client.sessionModel(agent, showing[0].session).catch(() => undefined);
			if (res) for (const t of showing) t.model = res.override;
		} else if (p.change === "thinking" && showing.length) {
			const res = await this.client.sessionThinking(agent, showing[0].session).catch(() => undefined);
			if (res) for (const t of showing) t.reasoning = res.override;
		} else if (p.change === "mode" && showing.length) {
			const res = await this.client.sessionMode(agent, showing[0].session).catch(() => undefined);
			if (res) for (const t of showing) ((t.mode = res.override), (t.pauseNoted = false));
			await this.refreshTaints();
		} else if (p.change === "taint") await this.refreshTaints();
		this.tui.requestRender();
	}

	private loopCompletions(kind: "goal" | "swarm", prefix: string): AutocompleteItem[] {
		const p = prefix.trim().toLowerCase();
		if (!p) return [];
		return [
			{ value: "pause", label: "pause", description: `no further rounds until /${kind} resume` },
			{ value: "resume", label: "resume", description: `go on with a ${kind} that stopped` },
			{ value: "clear", label: "clear", description: kind === "swarm" ? "take the swarm off this conversation; its board stays" : "take the goal off this conversation" },
		].filter((w) => w.value.startsWith(p));
	}

	/** One line on where a swarm stands; `full` adds the job. */
	private swarmLine(s: SwarmInfo, full = false): string {
		const mark = s.status === "done" ? c.green("✓") : s.status === "active" ? c.accent("◎") : c.yellow("‖");
		return `${mark} ${c.bold("swarm")} ${c.gray(s.note)}${full ? `\n${c.gray(`  the job: ${short(oneLine(s.objective), 300)}`)}` : ""}`;
	}

	private loopEvent(kind: "goal" | "swarm", p: any): void {
		for (const tab of this.tabs) {
			if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session) continue;
			if (kind === "goal") {
				tab.goal = p.event === "cleared" ? undefined : (p as GoalInfo);
				this.say(tab, this.goalLine(p as GoalInfo));
			} else {
				tab.swarm = p.event === "cleared" ? undefined : (p as SwarmInfo);
				this.say(tab, this.swarmLine(p as SwarmInfo));
			}
			if (tab !== this.active) tab.unread = true;
		}
		this.tui.requestRender();
	}

	/** /goal and /swarm: show it, start one, or pause, resume or clear it. All of it is the daemon's doing. */
	private async loopCmd(kind: "goal" | "swarm", arg: string): Promise<void> {
		const t = this.active;
		if (t.kind !== "chat") return this.flash("switch to a conversation tab first");
		const word = arg.toLowerCase();
		if (!arg) {
			if (kind === "goal") {
				t.goal = (await this.client.goal(t.agent, t.session)).goal;
				return void this.say(t, t.goal ? this.goalLine(t.goal, true) : c.gray("this conversation has no goal · /goal <what should be reached> sets one, and the agent works until it is met"));
			}
			t.swarm = (await this.client.swarm(t.agent, t.session)).swarm;
			return void this.say(t, t.swarm ? this.swarmLine(t.swarm, true) : c.gray("this conversation has no swarm · /swarm <what is to be done> starts one: the agent hands the job out to sub-agents on the board, and the result is checked before it tells you it is done"));
		}
		const set = (body: { objective: string } | { action: "pause" | "resume" | "clear" }) =>
			kind === "goal" ? this.client.setGoal(t.agent, t.session, body) : this.client.setSwarm(t.agent, t.session, body);
		if (word === "pause" || word === "resume" || word === "clear") {
			const done = await set({ action: word });
			if (word === "clear" && !done.cleared) this.flash(`this conversation has no ${kind}`);
			return;
		}
		// The first round is the objective itself, sent as a message of yours.
		this.user(t, arg);
		t.awaiting.push(arg);
		t.scroll.scrollToEnd();
		try {
			await set({ objective: arg });
		} catch (e) {
			t.awaiting = t.awaiting.filter((a) => a !== arg);
			this.say(t, c.red(kind === "goal" ? `✗ no goal set: ${errText(e)}` : `✗ no swarm started: ${errText(e)}`));
		}
	}

	/** /btw: ask a side question against the live conversation snapshot without steering or pausing a goal. */
	private async btwCmd(question: string): Promise<void> {
		const t = this.active;
		if (t.kind !== "chat") return this.flash("switch to a conversation tab first");
		if (!question) return this.flash("usage: /btw <question> (asks without steering or pausing a goal)");
		try {
			await this.client.btw(t.agent, t.session, question);
		} catch (e) {
			this.say(t, c.red(`✗ /btw failed: ${errText(e)}`));
		}
	}

	private btwEvent(p: any): void {
		const id = typeof p?.id === "string" ? p.id : "";
		if (!id) return;
		const phase = String(p.phase ?? "");
		for (const tab of this.tabs) {
			if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session) continue;
			if (phase === "start") {
				if (tab.btws.has(id)) continue;
				const q = oneLine(String(p.question ?? ""));
				this.say(tab, `${c.accent("btw")} ${c.bold(q)}`);
				const md = new Answer(c.gray("thinking…"));
				this.add(tab, md, false);
				tab.btws.set(id, { md, text: "" });
				if (tab === this.active) tab.scroll.scrollToEnd();
			} else if (phase === "delta") {
				const block = tab.btws.get(id);
				if (!block || typeof p.text !== "string") continue;
				block.text += p.text;
				block.md.setText(block.text, true);
			} else if (phase === "done") {
				const block = tab.btws.get(id);
				const final = typeof p.text === "string" && p.text ? p.text : block?.text ?? "";
				if (block) {
					block.md.setText(final || "(no answer)", false);
					tab.btws.delete(id);
				} else if (final) {
					const q = oneLine(String(p.question ?? ""));
					if (q) this.say(tab, `${c.accent("btw")} ${c.bold(q)}`);
					const md = new Answer(final);
					this.add(tab, md, false);
				}
				this.say(tab, c.gray("aside · not saved to the conversation"), false);
			} else if (phase === "error") {
				const block = tab.btws.get(id);
				const msg = p.aborted ? "cancelled" : String(p.error ?? "could not answer");
				if (block) {
					block.md.setText(c.red(`✗ ${msg}`), false);
					tab.btws.delete(id);
				} else {
					this.say(tab, c.red(`✗ /btw: ${msg}`));
				}
			}
		}
		this.tui.requestRender();
	}

	/** Show one live event of a task in a tab. `depth` is counted from what the tab shows: 0 is its own task. */
	private live(tab: Tab, kind: string, p: any, depth: number): void {
		const indent = "  ".repeat(Math.max(0, depth));

		switch (kind) {
			case "started": {
				if (depth <= 0) {
					// Only a new owner reply turn closes earlier open questions (`ANSWERED_BY_MESSAGE`).
					if (tab.asks && tab.asks.task !== p.task && isOwnerQuestionReply(p)) this.closeAsks(tab);
					tab.running.add(p.task);
					tab.startedAt = Date.now();
					break;
				}
				const label = short(oneLine(asText(p.label ?? p.prompt ?? "")), 80);
				const id = p.task;
				const row = new ChildRow(id, asText(p.agent), p.kind, label, depth, () => void this.openTask(id));
				tab.children.set(id, { row, calls: new Set(), parent: typeof p.parent === "number" ? p.parent : undefined });
				tab.recentChildren.unshift(row);
				if (tab.recentChildren.length > 8) tab.recentChildren.pop();
				this.did(tab, row, { child: true });
				break;
			}
			case "thinking": {
				if (depth > 0) break; // a child's thoughts stay with the child, like its prose
				if (p.phase === "end") {
					tab.thinking = false;
					this.endThought(tab, p.task, p.ms);
					break;
				}
				tab.thinking = true;
				if (!p.text) break;
				let thought = tab.thoughts.get(p.task);
				if (!thought) {
					this.foldWords(tab, p.task);
					tab.thoughts.set(p.task, (thought = this.thought(tab)));
				}
				thought.append(p.text);
				break;
			}
			case "todos":
				if (depth > 0) break;
				this.showSteps(tab, p.task, Array.isArray(p.items) ? p.items : []);
				break;
			case "delta": {
				if (depth > 0) break; // a child's prose stays with the child (its own tab shows it); its answer reaches the parent as a tool result
				tab.thinking = false;
				this.endThought(tab, p.task);
				let block = tab.blocks.get(p.task);
				if (!block) {
					block = { md: new Answer(""), text: "" };
					tab.blocks.set(p.task, block);
					this.add(tab, block.md);
					tab.said = { task: p.task, block };
				}
				block.text += p.text;
				block.md.setText(block.text, true);
				break;
			}
			case "speed": {
				const s = p.speed as Speed | undefined;
				if (!s || (!s.read && !s.write)) break;
				if (depth > 0) {
					const child = tab.children.get(p.task);
					if (child) child.speed = { ...child.speed, ...(s.read ? { read: s.read } : {}), ...(s.write ? { write: s.write } : {}) };
				} else {
					tab.speed = { ...tab.speed, ...(s.read ? { read: s.read } : {}), ...(s.write ? { write: s.write } : {}) };
				}
				break;
			}
			case "message":
				if (depth > 0) {
					const child = tab.children.get(p.task);
					if (child && p.speed && (p.speed.read || p.speed.write)) {
						child.speed = {
							...(p.speed.read ? { read: p.speed.read } : child.speed?.read ? { read: child.speed.read } : {}),
							...(p.speed.write ? { write: p.speed.write } : child.speed?.write ? { write: child.speed.write } : {}),
						};
					}
					break;
				}
				this.endThought(tab, p.task);
				if (tab.blocks.has(p.task)) {
					tab.lastAnswer = tab.blocks.get(p.task)!.text;
					tab.streamed.set(p.task, tab.blocks.get(p.task)!.text);
					this.answerPictures(tab, p.agent, tab.blocks.get(p.task)!.text);
				}
				this.endBlock(tab, p.task);
				if (typeof p.stopReason === "string" && p.stopReason !== "toolUse") this.endWork(tab);
				tab.tokens = { input: p.input ?? 0, output: p.output ?? 0, cached: p.cached ?? 0 };
				if (p.context?.percent !== undefined) tab.context = p.context.percent;
				if (p.cost) tab.cost = p.cost;
				// How fast this call went: beside what the model thought in it, and in the line at the bottom.
				if (p.speed && (p.speed.read || p.speed.write)) tab.speed = p.speed;
				const ended = tab.thought;
				if (ended && ended.task === p.task) {
					ended.block.speed = speedText(p.speed);
					tab.thought = undefined;
				}
				break;
			case "tool": {
				if (depth > 0) {
					// A child's tool calls stay in its own task tab; here they only count on its row.
					const child = tab.children.get(p.task);
					if (child) {
						const call = String(p.call ?? "");
						if (p.phase === "start") {
							if (!call || !child.calls.has(call)) {
								if (call) child.calls.add(call);
								child.row.tools++;
							}
						} else {
							if (call && !child.calls.has(call)) {
								child.calls.add(call);
								child.row.tools++;
							}
							if (!p.ok) child.row.failed++;
						}
					}
					break;
				}
				tab.thinking = false;
				this.endThought(tab, p.task);
				this.endBlock(tab, p.task);
				tab.streamed.delete(p.task);
				const key = `${p.task}:${p.call}`;
				const label = `${c.bold(asText(p.tool))}${p.subject ? ` ${c.gray(short(oneLine(asText(p.subject)), 100))}` : ""}`;
				if (p.phase === "start") {
					tab.toolCalls++;
					if (depth === 0) this.foldWords(tab, p.task);
					const line = new Text(`${indent}${c.yellow("●")} ${label}`, 1, 0);
					tab.tools.set(key, { line, label, part: this.did(tab, line, { tool: p.tool }, depth === 0 && !tab.tools.size) });
					// A question is something the agent says to the owner: it stands in the conversation, not in the folded work.
					if (p.tool === "question" && p.asked && depth === 0 && tab.kind === "chat") this.showAsked(tab, p.task, p.asked);
				} else {
					const t = tab.tools.get(key);
					const took = p.ms !== undefined ? c.gray(` ${p.ms < 1000 ? `${Math.round(p.ms)} ms` : `${(p.ms / 1000).toFixed(1)} s`}`) : "";
					const failed = p.ok ? "" : `\n${indent}  ${c.red(short(oneLine(asText(p.preview)), 160))}`;
					const text = `${indent}${p.ok ? c.green("✓") : c.red("✗")} ${t?.label ?? label}${took}${failed}`;
					// A call that began before this tab was opened has no line of its own yet.
					if (t) t.line.setText(text);
					else this.did(tab, new Text(text, 1, 0), { tool: p.tool, failed: !p.ok });
					if (t?.part) t.part.failed = !p.ok;
					tab.tools.delete(key);
					for (const id of (p.images ?? []) as string[]) this.picture(tab, `from ${p.tool}`, () => this.client.toolImage(id));
				}
				break;
			}
			case "done":
			case "failed": {
				if (depth > 0) {
					const child = tab.children.get(p.task);
					const n = p.stats?.tools?.length ?? child?.row.tools ?? 0;
					const how = p.status === "done"
						? `answered (${Math.round((p.stats?.ms ?? 0) / 100) / 10} s${n ? `, ${n} tool call${n === 1 ? "" : "s"}` : ""})`
						: asText(`${p.status}${p.error && p.error !== p.status ? `: ${p.error}` : ""}`);
					const status = p.status === "done" ? "done" : p.status === "cancelled" ? "cancelled" : "failed";
					if (child) {
						tab.children.delete(p.task);
						child.row.finish(status, how, n);
					} else {
						const row = new ChildRow(p.task, asText(p.agent), p.kind ?? "task", "", depth, () => void this.openTask(p.task));
						row.finish(status, how, n);
						this.did(tab, row, { child: true });
					}
					if (!tab.running.size && !tab.children.size) this.endWork(tab);
					break;
				}
				const block = tab.blocks.get(p.task);
				this.endBlock(tab, p.task);
				this.endThought(tab, p.task);
				tab.running.delete(p.task);
				tab.thinking = false;
				if (!tab.running.size) this.endWork(tab);
				this.takeStats(tab, p.stats);
				// What the turn left running is said at once, not at the next look.
				tab.programsWatchUntil = Date.now() + 6000;
				if (tab === this.active) void this.pollPrograms();
				if (p.status !== "cancelled" && !tab.running.size) this.attention(`pine: ${tab.agent} ${p.status === "done" ? "is done" : "stopped with an error"}`, tab.agent);
				if (p.compact) {
					if (p.status === "done") this.renderCompact(tab, p.task, p.text || "The earlier part of the conversation was summarised.", Boolean(p.compaction?.summary));
					else if (p.status === "cancelled") this.say(tab, c.gray("■ stopped"));
					else this.say(tab, c.red(asText(`✗ shortening the conversation: ${p.status}${p.error && p.error !== p.status ? `: ${p.error}` : ""}`)));
				} else if (p.status === "done") {
					// Streaming normally showed the answer already; this covers a missed stream.
					if (p.text && !silent(p.text)) tab.lastAnswer = p.text;
					if (!block && !tab.streamed.get(p.task) && p.text && !silent(p.text)) {
						this.add(tab, new Answer(p.text));
						this.answerPictures(tab, p.agent, p.text);
					}
				} else if (p.status === "cancelled") this.say(tab, c.gray("■ stopped"));
				else this.say(tab, c.red(asText(`✗ ${p.status}${p.error && p.error !== p.status ? `: ${p.error}` : ""}`)));
				tab.streamed.delete(p.task);
				if (tab.kind === "task") this.say(tab, c.gray(this.taskSummary(p.status, p.stats)));
				else void this.refreshTaints();
				break;
			}
		}
		// A tool that finished may have changed files, and a finished task has new output to show.
		if (this.codeOpen && tab === this.active && ((kind === "tool" && p.phase !== "start") || kind === "done" || kind === "failed")) this.code.touch();
		if (tab !== this.active) tab.unread = true;
		this.tui.requestRender();
	}

	private logEvent(e: PineEvent): void {
		const tab = this.tabs.find((t) => t.kind === "events");
		if (!tab?.log || /\/(delta|thinking|message)$/.test(e.topic)) return;
		const time = new Date(e.ts).toLocaleTimeString("sv-SE");
		tab.lines.push(`${c.gray(time)} ${(e.trust === "owner" ? c.green : c.gray)(e.trust === "owner" ? "owner" : "other")} ${c.bold(asText(e.topic))} ${c.gray(short(asText(JSON.stringify(e.payload ?? null)), 160))}`);
		if (tab.lines.length > 400) tab.lines.splice(0, tab.lines.length - 400);
		tab.log.setText(tab.lines.join("\n"));
		if (tab === this.active) this.tui.requestRender();
	}

	private titleOf(agent: string, session: string): string {
		const list = this.convs.get(agent);
		const key = `${agent}:${session}`;
		const conv = list?.find((x) => x.session === session);
		const entry = {
			session,
			name: conv?.name ?? this.names.get(key),
			topic: conv?.topic ?? this.topics.get(key),
			branch: conv?.branch,
		};
		return conversationTitle(entry, (s) => {
			const c = list?.find((x) => x.session === s);
			const k = `${agent}:${s}`;
			return c || this.names.has(k) || this.topics.has(k) ? { session: s, name: c?.name ?? this.names.get(k), topic: c?.topic ?? this.topics.get(k), branch: c?.branch } : undefined;
		});
	}

	private hasTitle(agent: string, session: string): boolean {
		if (session !== "main") return true;
		const key = `${agent}:main`;
		const conv = this.convs.get(agent)?.find((x) => x.session === "main");
		return Boolean(conv?.name || this.names.get(key) || conv?.topic || this.topics.get(key));
	}

	/** Ask again which conversations of the agents on screen are pinned and what they are called. */
	private async refreshPins(): Promise<void> {
		const agents = [...new Set(this.tabs.filter((t) => t.kind === "chat").map((t) => t.agent))];
		const all = await Promise.all(agents.map((a) => this.client.sessions(a).catch(() => undefined)));
		const lists = all.map((l, i) => l?.filter((x) => x.pinned).map((x) => `${agents[i]}:${x.session}`));
		// An agent that could not be asked keeps the marks it had.
		const next = new Set([...this.pins].filter((k) => lists.some((l, i) => l === undefined && k.startsWith(`${agents[i]}:`))));
		for (const l of lists) for (const k of l ?? []) next.add(k);
		this.pins = next;
		const names = new Map([...this.names].filter(([k]) => all.some((l, i) => l === undefined && k.startsWith(`${agents[i]}:`))));
		const topics = new Map([...this.topics].filter(([k]) => all.some((l, i) => l === undefined && k.startsWith(`${agents[i]}:`))));
		all.forEach((l, i) => {
			if (!l) return;
			this.convs.set(agents[i], l);
			for (const x of l) {
				const k = `${agents[i]}:${x.session}`;
				if (x.name) names.set(k, x.name);
				if (x.topic) topics.set(k, x.topic);
			}
		});
		this.names = names;
		this.topics = topics;
		this.tui.requestRender();
	}

	private async refreshTaints(): Promise<void> {
		try {
			const s = await this.client.status();
			this.taints.clear();
			this.sessionModes.clear();
			this.bypassWhenTainted = s.bypassWhenTainted === true;
			for (const x of s.sessions) {
				const open = this.tabs.find((t) => t.kind === "chat" && t.agent === x.agent && t.session === x.session);
				if (open && x.context?.percent !== undefined) open.context = x.context.percent;
				if (open && x.cost) open.cost = { ...open.cost, ...x.cost };
				if (x.tainted) this.taints.set(`${x.agent}:${x.session}`, x.tainted);
				this.sessionModes.set(`${x.agent}:${x.session}`, x.mode);
			}
			for (const [id, mode] of Object.entries<string>(s.modes ?? {})) {
				const info = this.agents.find((a) => a.id === id);
				if (info) info.mode = mode as any;
			}
			for (const t of this.tabs) {
				t.queued.clear();
				for (const q of s.queued ?? []) {
					if ((t.kind === "chat" && t.agent === q.agent && t.session === q.session && isConversationTurn({ depth: q.parent === undefined ? 0 : 1, kind: q.kind, session: q.session })) || (t.kind === "task" && t.task === q.task)) {
						if (!t.running.has(q.task)) t.queued.set(q.task, q);
					}
				}
			}
			// Bypass that stopped applying must not go unnoticed.
			for (const t of this.tabs) {
				if (t.kind !== "chat" || t.pauseNoted || !this.bypassPaused(t)) continue;
				t.pauseNoted = true;
				this.say(t, c.yellow(`bypass is paused in this conversation: it has read outside content (${this.taints.get(`${t.agent}:${t.session}`)}).\n`) + c.gray("The agent works as in auto mode: it asks before a critical action and before it sends something out. /untaint clears the mark; /mode bypass offers a clean conversation or bypass here anyway; /reset starts over."));
			}
			this.tui.requestRender();
		} catch {
			// The footer just keeps its last state.
		}
	}

	private bypassPaused(_t: Tab): boolean {
		return false;
	}

	// ---- chrome ----------------------------------------------------------------------------------

	private renderHeader(width: number): string[] {
		const line = new Line().add(c.bold(c.accent(" pine ")));
		this.tabs.forEach((t, i) => {
			const name = t.kind === "events" ? "events" : t.kind === "task" ? `${asText(t.agent)}↳#${t.task}` : !this.hasTitle(t.agent, t.session) ? asText(t.agent) : `${asText(t.agent)}·${asText(this.titleOf(t.agent, t.session))}`;
			// A question that waits comes first: its task is still running, and a spinner would hide that it waits for the owner.
			const mark = t.approvals.size ? c.yellow("!") : t.running.size ? c.yellow(SPINNER[this.frame % SPINNER.length]) : t.queued.size ? c.yellow("◷") : t.unread ? c.accent("•") : " ";
			const star = t.kind === "chat" && this.pins.has(`${t.agent}:${t.session}`) ? "★ " : "";
			const label = ` ${i + 1} ${star}${short(name, 22)} `;
			line.add(t === this.active ? c.bgAccent(label) : c.gray(label), () => this.activate(t));
			line.add(t === this.active ? c.bgAccent("×") : c.gray("×"), () => this.closeTab(t));
			line.add(`${mark} `);
		});
		line.add(c.gray(" + "), () => void this.run("new"));
		// At the right edge, and always in view however many tabs there are: the button of the code pane.
		const statusBadge =
			this.connBanner === "fatal"
				? c.red(" ssh failed ")
				: this.connBanner === "reconnecting"
					? c.yellow(" reconnecting… ")
					: this.connBanner === "restored"
						? c.green(" reconnected ")
						: "";
		const right = new Line().add(statusBadge);
		if (this.active.kind === "chat") right.add(this.codeOpen ? c.bgAccent(" ▤ code ") : c.gray(" ▤ code "), () => this.showCode(!this.codeOpen));
		const room = Math.max(0, width - right.width);
		const at = Math.max(0, width - right.width);
		this.headerHits = [...line.hits.filter((h) => h.from < room).map((h) => ({ ...h, to: Math.min(h.to, room) })), ...right.hits.map((h) => ({ ...h, from: h.from + at, to: h.to + at }))];
		const left = truncateToWidth(line.text, room);
		return [truncateToWidth(left + " ".repeat(Math.max(0, room - visibleWidth(left))) + right.text, width), c.gray("─".repeat(width))];
	}

	private renderAttachments(width: number): string[] {
		const t = this.active;
		if (!t.attachments.length) return (this.attachHits = []), [];
		const kb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
		const line = new Line().add(c.gray(" attached: "));
		t.attachments.forEach((a, i) => {
			line.add(`${c.bold(short(a.name, 28))} ${c.gray(kb(a.size))} `);
			line.add(c.gray("× "), () => {
				t.attachments.splice(i, 1);
				this.tui.requestRender();
			});
			line.add(" ");
		});
		this.attachHits = line.hits;
		return [truncateToWidth(line.text, width)];
	}

	private renderStatus(width: number): string[] {
		const t = this.active;
		let line = "";
		if (this.notice) line = c.yellow(asText(this.notice));
		else if (this.voice) {
			const v = this.voice;
			line = v.fetching
				? c.yellow("● macOS is downloading the speech model for this language (once) …")
				: v.state === "starting"
					? c.gray("● getting ready to listen …")
					: v.state === "finishing"
						? c.gray("● finishing what was heard …")
						: `${c.red("●")} ${c.gray("listening · speak · enter when you are done · esc to throw it away")}`;
		}
		else if (t.approvals.size) line = c.yellow("waiting for your approval · enter opens the question · /approve or /deny");
		// A question in a tab that is not in front has no dialog here. Unanswered it counts as a no, so every tab says where it waits.
		else if (this.tabs.some((x) => x.approvals.size)) {
			const n = this.tabs.findIndex((x) => x.approvals.size);
			line = c.yellow(`tab ${n + 1} (${this.tabs[n].agent}${this.tabs[n].kind === "chat" && this.tabs[n].session !== "main" ? `·${this.tabs[n].session}` : ""}) is waiting for your approval · alt+${n + 1} goes there`);
		}
		else if (t.running.size) {
			const secs = Math.max(0, Math.round((Date.now() - t.startedAt) / 1000));
			const helpers = t.children.size;
			const speed = speedText(aggregateSpeed(t.speed, [...t.children.entries()].map(([task, c]) => ({ task, parent: c.parent, running: true, speed: c.speed }))));
			const steps = t.todo?.items.length ? [`step ${Math.min(t.todo.items.length, t.todo.items.filter((x) => x.status === "done").length + 1)} of ${t.todo.items.length}`] : [];
			const parts = [t.thinking ? "thinking" : "working", `${secs}s`, ...steps, ...(t.toolCalls ? [`${t.toolCalls} tool call${t.toolCalls === 1 ? "" : "s"}`] : []), ...(helpers ? [`${helpers} sub-task${helpers === 1 ? "" : "s"} running`] : []), ...(t.tokens.output ? [`${t.tokens.input + t.tokens.cached}↑${t.tokens.cached ? ` (${Math.round((100 * t.tokens.cached) / (t.tokens.input + t.tokens.cached))}% cached)` : ""} ${t.tokens.output}↓`] : []), ...(speed ? [speed] : []), "esc to stop"];
			// A goal: which round this is, so that work that goes on by itself is seen to.
			if (t.goal?.status === "active") parts.unshift(`goal · round ${t.goal.round} of ${t.goal.until}`);
			if (t.swarm?.status === "active") parts.unshift(`swarm · round ${t.swarm.round} of ${t.swarm.until}`);
			line = `${c.yellow(SPINNER[this.frame % SPINNER.length])} ${c.gray(parts.join(" · "))}`;
		} else if (t.queued.size) {
			const q = [...t.queued.values()].sort((a, b) => a.position - b.position || a.since - b.since)[0];
			const secs = Math.max(0, Math.round((Date.now() - q.since) / 1000));
			const place = q.waiting > 1 ? `#${q.position} of ${q.waiting} in line` : `#${q.position} in line`;
			const slots = q.model ? `${q.model} (${q.active}/${q.max} busy)` : `${q.active}/${q.max} busy`;
			const parts = ["queued", place, slots, `${secs}s`, "esc to stop"];
			if (t.goal?.status === "active") parts.unshift(`goal · round ${t.goal.round} of ${t.goal.until}`);
			if (t.swarm?.status === "active") parts.unshift(`swarm · round ${t.swarm.round} of ${t.swarm.until}`);
			line = `${c.yellow("◷")} ${c.gray(parts.join(" · "))}`;
		} else if (t.goal?.status === "active") line = c.gray(`◎ goal · round ${t.goal.round} of ${t.goal.until} · checking whether it is met · esc to pause`);
		else if (t.goal?.status === "waiting") line = c.gray(`‖ goal · round ${t.goal.round} of ${t.goal.until} · ${short(oneLine(t.goal.note), 80)}`);
		// A swarm between two turns of its lead: pine looks at the board, or has the answer checked.
		else if (t.swarm?.status === "active") line = c.gray(`◎ swarm · round ${t.swarm.round} of ${t.swarm.until} · ${t.swarm.checking ? "checking the answer" : "looking at the board"} · esc to pause`);
		else if (t.children.size) {
			const helpers = t.children.size;
			const speed = speedText(aggregateSpeed(undefined, [...t.children.entries()].map(([task, c]) => ({ task, parent: c.parent, running: true, speed: c.speed }))));
			line = `${c.yellow(SPINNER[this.frame % SPINNER.length])} ${c.gray([`${helpers} sub-task${helpers === 1 ? "" : "s"} running`, speed].filter(Boolean).join(" · "))}`;
		}
		// The agent's turn is over, and a command of its goes on: without a word that looks like a hang.
		else if (t.left?.list.length) {
			const background = t.left.list.filter((p) => p.background);
			const one = background[0] ?? t.left.list[0];
			const secs = one.seconds + Math.round((Date.now() - t.left.at) / 1000);
			const what = short(oneLine(asText(one.command)), 46);
			line = background.length
				? `${c.yellow("●")} ${c.gray(`${background.length === 1 ? "a command runs" : `${background.length} commands run`} in the background: ${what} · ${elapsed(secs)} · ${t.agent} is told when it ends`)}`
				: `${c.yellow("●")} ${c.gray(`${t.left.list.length === 1 ? "a program is" : `${t.left.list.length} programs are`} still running: ${what} · ${elapsed(secs)} · /code running lists ${t.left.list.length === 1 ? "it" : "them"}`)}`;
		}
		return [truncateToWidth(` ${line}`, width)];
	}

	private renderFooter(width: number): string[] {
		const t = this.active;
		if (t.kind !== "chat") return (this.footerHits = []), [truncateToWidth(c.gray(t.kind === "task" ? ` task #${t.task} of ${t.agent} · read-only · ctrl+w closes this tab` : " live events"), width)];
		const info = this.agents.find((a) => a.id === t.agent);
		const taint = this.taints.get(`${t.agent}:${t.session}`);
		const mode = this.modeOf(t);
		const modeText = `${mode}${this.bypassPaused(t) ? " (paused)" : ""}`;
		const sep = c.gray(" · ");
		// Each part opens its list on a click: agent, conversation, folder, model, reasoning, and the mode after them.
		const line = new Line()
			.add(" ")
			.add(c.bold(asText(t.agent)), () => void this.pickAgent())
			.add(sep)
			.add(c.gray(short(asText(this.titleOf(t.agent, t.session)), 32)), () => void this.pickSession())
			.add(sep)
			.add(t.worktree ? c.cyan(`⎇ ${short(asText(t.worktree.branch), 30)}`) : t.folder ? c.cyan(short(asText(tilde(t.folder)), 34)) : c.gray("no folder"), () => void (t.worktree ? this.worktreeMenu(t) : this.pickFolder()))
			.add(sep)
			.add(c.gray(this.modelOf(t) ?? ""), () => void this.pickModel())
			.add(sep)
			.add(c.gray(`reasoning ${this.thinkingOf(t)}`), () => void this.pickReasoning());
		const modeShown = mode === "bypass" ? c.red(modeText) : mode === "manual" ? c.cyan(modeText) : mode === "plan" ? c.magenta(modeText) : mode === "safe" ? c.green(modeText) : c.gray(modeText);
		const figures: string[] = [];
		// How full the context window is. pi compacts the conversation by itself when it gets close to full.
		if (t.context !== undefined) figures.push((t.context >= 85 ? c.red : t.context >= 65 ? c.yellow : c.gray)(`context ${t.context}%`));
		if (t.cost) figures.push(c.gray(formatCost(t.cost.total, t.cost.currency)));
		// How much of the last request the model server took from its cache. Low figures on a local model mean slow turns.
		if (t.cacheShare !== undefined) figures.push((t.cacheShare < 50 ? c.yellow : c.gray)(`cache ${t.cacheShare}%`));
		// How fast the model read and wrote in the last task: what stays to be seen when the work is done.
		if (speedText(t.speed)) figures.push(c.gray(speedText(t.speed)));
		const mark = taint ? c.yellow(" · outside content") : "";
		// The mode and the mark say what the agent may do here, so they are the last to go when the bar has no
		// room for all of it: the figures go first, from the last one, and then the end of the names before the mode.
		const kept = visibleWidth(sep) + visibleWidth(modeShown) + visibleWidth(mark);
		while (figures.length && line.width + kept + figures.reduce((w, f) => w + visibleWidth(sep) + visibleWidth(f), 0) > width) figures.pop();
		const room = Math.max(0, width - kept);
		if (line.width > room) {
			line.text = truncateToWidth(line.text, room);
			line.width = visibleWidth(line.text);
			line.hits = line.hits.filter((h) => h.from < line.width).map((h) => ({ ...h, to: Math.min(h.to, line.width) }));
		}
		line.add(sep).add(modeShown, () => void this.pickMode());
		for (const figure of figures) line.add(sep).add(figure);
		line.add(mark);
		this.footerHits = line.hits;
		// The hint is the first to go: whole, since a cut hint would take the end of the mark with it.
		const right = c.gray("/help ");
		const gap = width - line.width - visibleWidth(right);
		return [truncateToWidth(gap >= 1 ? line.text + " ".repeat(gap) + right : line.text, width)];
	}
}

/** The system's own window for choosing a folder. Resolves with nothing when it is closed without a choice, or where there is none. */
function chooseFolder(): Promise<string | undefined> {
	if (process.platform !== "darwin") return Promise.resolve(undefined);
	return new Promise((resolve) => {
		const child = spawn("/usr/bin/osascript", ["-e", 'POSIX path of (choose folder with prompt "A folder for this conversation")'], { stdio: ["ignore", "pipe", "ignore"] });
		let out = "";
		child.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
		child.on("error", () => resolve(undefined));
		child.on("close", (code) => resolve(code === 0 && out.trim() ? out.trim() : undefined));
	});
}
