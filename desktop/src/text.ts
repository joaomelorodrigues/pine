// Small things said in many places: how a duration, a size, a speed and a path are written.
import { PATH_MENTION } from "../../src/attached.ts";
import type { Stats, UndoResult } from "./api.ts";

export const short = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);
export const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();
/** Normalize line endings, collapse excess blank lines, and trim outer whitespace from model thoughts. */
export const cleanThought = (text: string) => text.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

/**
 * Strips common Markdown syntax into plain flowing text for short previews (hover cards).
 * Preserves literal underscores inside identifiers (`foo_bar`) and JSX/generic angle brackets.
 */
export function stripMarkdown(text: string): string {
	// Previews clamp to a few lines; bound input so huge transcripts stay O(1).
	let s = (text.length > 2000 ? text.slice(0, 2000) : text).replace(/\r\n?/g, "\n");
	s = s
		.replace(/^[ \t]*(?:`{3,}|~{3,})[^\n]*$/gm, "")
		.replace(/<\/?(?:details|summary)\b[^>]*>/gi, " ")
		.replace(/!\[([^\]]*)\]\([^)\s]+(?:\s+"[^"]*")?\)/g, "$1")
		.replace(/\[([^\]]+)\]\([^)\s]+(?:\s+"[^"]*")?\)/g, "$1")
		.replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
		.replace(/^[ \t]*\[[^\]]+\]:[ \t]+\S+.*$/gm, "")
		.replace(/``([^`]+)``/g, "$1")
		.replace(/`([^`\n]+)`/g, "$1")
		.replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, "")
		.replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/gm, "")
		.replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, "$1")
		.replace(/[ \t]+\|[ \t]+/g, " ")
		.replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
		.replace(/^(?:[ \t]*>[ \t]?)+(?:\[![A-Z]+\][ \t]*)?/gm, "")
		.replace(/^[ \t]*(?:[-*+]|\d+\.)[ \t]+(?:\[[ xX]\][ \t]+)?/gm, "");
	for (let i = 0; i < 2; i++) {
		s = s
			.replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "$2")
			.replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "$1")
			.replace(/(?<!\*)\*(?=\S)([^*\n]+?)(?<=\S)\*(?!\*)/g, "$1")
			.replace(/(?<![\p{L}\p{N}_])_(?=\S)([^_\n]+?)(?<=\S)_(?![\p{L}\p{N}_])/gu, "$1");
	}
	return s.replace(/\\([\\`*_{}[\]()#+\-.!~|>$])/g, "$1").replace(/\s+/g, " ").trim();
}
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
/**
 * A line a program printed, added to the lines kept of it. A download's progress comes as a line for every
 * tenth, each with a bar eighty characters wide (Playwright's installer, where there is no terminal): the
 * bar is drawn twenty wide, so that the line fits a narrow window, and each such line takes the place of the
 * one before, so a download is one line that counts up.
 */
export function addPrinted(lines: string[], line: string, keep = 200): void {
	const m = /^\|[■ ]*\|\s*(\d+)% of (.+)$/.exec(line);
	const filled = m ? Math.min(20, Math.round(Number(m[1]) / 5)) : 0;
	const progress = m && `|${"■".repeat(filled)}${" ".repeat(20 - filled)}| ${m[1].padStart(3)}% of ${m[2]}`;
	if (progress && /^\|[■ ]{20}\| +\d+% of /.test(lines.at(-1) ?? "")) lines[lines.length - 1] = progress;
	else lines.push(progress ?? line);
	if (lines.length > keep) lines.shift();
}
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The system the page runs on, as the bridge said when the page started (`data-platform` on the
 * root element: darwin, win32, linux, or a phone's or the web client's). A page that was told
 * nothing (Storybook before a story sets it) is drawn as a Mac's.
 */
export const platform = (): string => (typeof document === "undefined" ? undefined : document.documentElement.dataset.platform) || "darwin";

/** Whether the app's keys are the Mac's (⌘ is the key of its shortcuts): a Mac, and an iPad with a keyboard. Elsewhere it is Ctrl. */
export const macKeys = (p = platform()) => p === "darwin" || p === "ios";

/** Whether Enter in a multiline input inserts a new line instead of sending: a phone/tablet app or a touch screen. */
export const enterInsertsNewline = (touch: boolean, p = platform()): boolean => touch || p === "ios" || p === "android";

/** Whether a keydown event submits a multiline input (Enter on desktop, Cmd/Ctrl+Enter on mobile/touch). */
export function submitsOnEnter(e: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }, newlineByDefault: boolean): boolean {
	if (e.key !== "Enter" || e.shiftKey) return false;
	return newlineByDefault ? e.metaKey || e.ctrlKey : true;
}

/** What a newer app is on the release's page for this system, and what to do with it. */
export function newApp(p = platform()): { what: string; how: string } {
	if (p === "win32") return { what: "an installer", how: "download it, quit Pine and run it" };
	if (p === "linux") return { what: "an AppImage and a .deb package", how: "download the kind you installed, quit Pine and replace this app with it" };
	return { what: "a disk image", how: "download it, quit Pine and replace this app with the new one" };
}

const HELD: Record<string, string> = { "⌃": "Ctrl", "⌘": "Ctrl", "⌥": "Alt", "⇧": "Shift" };
const NAMED: Record<string, string> = { "↩": "Enter", "⇥": "Tab", "⌫": "Backspace", "⌦": "Delete" };

/**
 * A shortcut as this system writes it. Shortcuts are written the Mac's way, "⇧⌘T" or "⌘1 … ⌘9"
 * (each word one shortcut), and a Mac shows them so; elsewhere they are "Ctrl+Shift+T", the
 * words of the keys joined with "+", Ctrl first, as the menus there say them.
 */
export function shortcut(keys: string, p = platform()): string {
	if (macKeys(p)) return keys;
	return keys
		.split(" ")
		.map((word) => {
			const m = /^([⌃⌥⇧⌘]+)(.+)$/.exec(word);
			if (!m) return NAMED[word] ?? word;
			const held = new Set([...m[1]].map((c) => HELD[c]));
			return [...["Ctrl", "Alt", "Shift"].filter((k) => held.has(k)), NAMED[m[2]] ?? m[2]].join("+");
		})
		.join(" ");
}

let home = "";
/** The owner's home folder, learned from a path the daemon names (an agent's workspace under ~/.pine, say). */
export function learnHome(p: string | undefined): void {
	const m = p && /^(\/Users\/[^/]+|\/home\/[^/]+)/.exec(p);
	if (m && !home) home = m[1];
}
export const tilde = (p: string) => (home && (p === home || p.startsWith(`${home}/`)) ? `~${p.slice(home.length)}` : p);
/** The last part of a path. A path of Windows (a drive letter, or a share's two backslashes) is cut at either separator: the page shows folders of whatever system its pine runs on. */
/** What was typed into a field that takes several things separated by commas: each once, in the order given, without the blanks. */
export const commaList = (text: string): string[] => [...new Set(text.split(",").map((x) => x.trim()).filter(Boolean))];
/** Whether two lists hold the same things in the same order. */
export const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export const baseName = (p: string) => {
	const cut = /^[A-Za-z]:[\\/]|^\\\\/.test(p) ? /[\\/]+/ : /\/+/;
	return p.split(cut).filter(Boolean).pop() || p;
};

export const took = (ms: number | undefined) => (ms === undefined ? "" : ms < 1000 ? `${Math.round(ms)} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);
export const clock = (secs: number) => (secs < 60 ? `${secs}s` : secs < 3600 ? `${Math.floor(secs / 60)}m ${String(secs % 60).padStart(2, "0")}s` : `${Math.floor(secs / 3600)}h ${String(Math.floor((secs % 3600) / 60)).padStart(2, "0")}m`);
export const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
export const count = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

export function ago(ts: number, now = Date.now()): string {
	const s = Math.max(0, Math.round((now - ts) / 1000));
	if (s < 60) return "just now";
	if (s < 3600) return `${Math.floor(s / 60)} min ago`;
	if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
	const d = Math.floor(s / 86_400);
	return d < 30 ? `${d} d ago` : new Date(ts).toLocaleDateString();
}

/** How long ago, in a side-bar row's narrow column: "now", "5m", "3h", "12d", "2mo", "1y". */
export function shortAgo(ts: number, now = Date.now()): string {
	const s = Math.max(0, Math.round((now - ts) / 1000));
	if (s < 60) return "now";
	if (s < 3600) return `${Math.floor(s / 60)}m`;
	if (s < 86_400) return `${Math.floor(s / 3600)}h`;
	const d = Math.floor(s / 86_400);
	if (d < 30) return `${d}d`;
	if (d < 365) return `${Math.floor(d / 30)}mo`;
	return `${Math.floor(d / 365)}y`;
}

/** Elapsed time of a running turn in a narrow side-bar row: "0:08", "1:24", "1h 02m", "2d 4h", then "30d". */
export function shortElapsed(started: number, now = Date.now()): string {
	const s = Math.max(0, Math.floor((now - started) / 1000));
	if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
	if (s < 86_400) return `${Math.floor(s / 3600)}h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`;
	const d = Math.floor(s / 86_400);
	if (d < 30) return `${d}d ${Math.floor((s % 86_400) / 3600)}h`;
	return `${d}d`;
}

/** A task's spot in the waiting line for a model slot: "#1 in line" or "#2 of 3 in line". */
export function queuePlace(q: { position: number; waiting: number }): string {
	return q.waiting > 1 ? `#${q.position} of ${q.waiting} in line` : `#${q.position} in line`;
}

/** When a usage window starts again, to the minute under a day and to the hour above: "in 2h 14m", "in 3d 4h". */
export function resetsIn(ts: number, now = Date.now()): string {
	const m = Math.round((ts - now) / 60_000);
	if (m <= 0) return "soon";
	if (m < 60) return `in ${m} min`;
	if (m < 1440) return `in ${Math.floor(m / 60)}h ${m % 60}m`;
	return `in ${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`;
}

export function until(ts: number, now = Date.now()): string {
	const s = Math.round((ts - now) / 1000);
	if (s <= 0) return "soon";
	if (s < 3600) return `in ${Math.max(1, Math.floor(s / 60))} min`;
	if (s < 86_400) return `in ${Math.floor(s / 3600)} h`;
	return `in ${Math.floor(s / 86_400)} d`;
}

export interface Speed {
	read?: number;
	write?: number;
}

export function speedOf(t: Stats["timing"]): Speed {
	if (!t) return {};
	return { ...(t.readMs ? { read: (t.readTokens * 1000) / t.readMs } : {}), ...(t.writeMs ? { write: (t.writeTokens * 1000) / t.writeMs } : {}) };
}

/**
 * Combined live throughput across currently running leaf sub-tasks, falling back to `own` when no
 * running sub-task has reported a call yet (or when none are running). Intermediate parents waiting
 * on their own running children are excluded so nested trees are not double-counted.
 */
export function aggregateSpeed(
	own: Speed | undefined,
	children: Iterable<{ task?: number; parent?: number; running: boolean; speed?: Speed }>,
): Speed | undefined {
	const running: Array<{ task?: number; parent?: number; speed?: Speed }> = [];
	for (const c of children) if (c.running) running.push(c);
	if (!running.length) return own;
	const waiting = new Set<number>();
	for (const c of running) if (c.parent !== undefined) waiting.add(c.parent);
	let read = 0;
	let write = 0;
	for (const c of running) {
		if (c.task !== undefined && waiting.has(c.task)) continue;
		if (c.speed?.read && c.speed.read > 0) read += c.speed.read;
		if (c.speed?.write && c.speed.write > 0) write += c.speed.write;
	}
	if (read || write) return { ...(read ? { read } : {}), ...(write ? { write } : {}) };
	return own;
}

const rate = (n: number) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : n >= 20 ? String(Math.round(n)) : n.toFixed(1));

/** "↑ 1.4k t/s ↓ 42 t/s": up is what the model read, down what it wrote. Empty when neither is known. */
export const speedText = (s: Speed | undefined) => (s ? [s.read ? `↑ ${rate(s.read)} t/s` : "", s.write ? `↓ ${rate(s.write)} t/s` : ""].filter(Boolean).join(" ") : "");

/** Compact time spent, token counts, and speed for a settled assistant answer footer. */
export function answerStatsText(stats: Stats | undefined): string {
	if (!stats) return "";
	const totalIn = stats.input + (stats.cached ?? 0);
	const tokens = [totalIn > 0 ? `${count(totalIn)}↑` : "", stats.output > 0 ? `${count(stats.output)}↓` : ""].filter(Boolean).join(" ");
	return [stats.ms > 0 ? took(stats.ms) : "", tokens, speedText(speedOf(stats.timing))].filter(Boolean).join(" · ");
}

/** Short money text for a reported model or ACP session cost: "$0.042", "$1.25", "€0.12", "JPY 12". */
export function formatCost(amount: number, currency = "USD"): string {
	const cur = (currency || "USD").toUpperCase();
	const prefix = cur === "USD" ? "$" : cur === "EUR" ? "€" : cur === "GBP" ? "£" : `${cur} `;
	const n = Math.max(0, amount);
	const decimals = n < 0.01 ? 4 : n < 0.1 ? 3 : 2;
	return `${prefix}${n.toFixed(decimals)}`;
}

export const childKind = (kind: string) => (kind === "subagent" ? "sub-agent" : kind === "delegate" ? "delegated task" : kind === "thread" ? "conversation" : kind);
export const isConversationTurn = (t: { depth?: number; kind?: string; session?: string }) =>
	(t.depth ?? 0) === 0 || (t.kind === "thread" && !String(t.session ?? "").startsWith("_t"));
export const threadFrom = (from: { agent: string; session: string; label?: string } | undefined, targetAgent: string): string => {
	if (!from) return "conversation";
	const name = from.label || from.session;
	return from.agent === targetAgent ? `from ${name}` : `from ${from.agent} (${name})`;
};
export const isGoalRound = (kind: unknown, label: unknown) => kind === "notify" && typeof label === "string" && (label.startsWith("goal: ") || label.startsWith("swarm: "));
export const isRestartContinue = (kind: unknown, label: unknown) => kind === "notify" && label === "continued after restart";

/** What an event that woke the agent reported, without the frame pine put around it for the model. */
export const eventBody = (prompt: string) =>
	prompt
		.replace(/^\[(?:You are subscribed to|Your owner wrote|Somebody wrote|It is time for your schedule)[\s\S]*?\]\n\n/, "")
		.replace(/^\[event on [^\n]*\]\n/, "")
		.replace(/^Event [^\n]*:\n/, "");

/** A usable label for an event task, recovering the source/topic from pine's prompt frame when missing or legacy `steered into #...`. */
export function eventLabel(label: unknown, prompt: string): string {
	if (typeof label === "string" && label.trim() && !/^steered into #\d+$/i.test(label.trim())) return label.trim();
	const sub = /^\[You are subscribed to the event source "([^"]+)"/.exec(prompt);
	const topic = /\[event on ([^\s\]]+)/.exec(prompt)?.[1] ?? /^Event ([^\s:]+):/m.exec(prompt)?.[1];
	if (sub && topic) return `${sub[1]}: ${topic}`;
	if (sub) return sub[1];
	if (topic) return topic;
	return typeof label === "string" && label.trim() ? label.trim() : "event";
}

/** Human-readable explanation of what created an ephemeral `_t...` session, from its first task. */
export function describeEphemeral(task: { kind?: string; prompt?: string; meta?: { label?: string; chain?: string[]; copyOf?: string; unattended?: boolean } }): string {
	const prompt = task.prompt ?? "";
	const rawLabel = typeof task.meta?.label === "string" ? task.meta.label.trim() : "";

	if (rawLabel.startsWith("schedule: ")) {
		const name = rawLabel.slice("schedule: ".length).trim();
		if (name) return `This session was created by the "${name}" schedule.`;
	}
	const schedPrompt = /^\[It is time for your schedule "([^"]+)"/.exec(prompt);
	if (schedPrompt) return `This session was created by the "${schedPrompt[1]}" schedule.`;

	const subSource = /^\[You are subscribed to the event source "([^"]+)"/.exec(prompt);
	if (subSource) return `This session was created by the "${subSource[1]}" event source (fresh session per event).`;

	const talkSource = /^\[(?:Your owner|Somebody) wrote this to you through "([^"]+)"/.exec(prompt);
	if (talkSource) {
		const src = talkSource[1];
		const prefix = `${src}: `;
		const sender = rawLabel.startsWith(prefix) ? rawLabel.slice(prefix.length).trim() : "";
		return sender ? `This session was created by a message from ${sender} via "${src}".` : `This session was created by a message via "${src}".`;
	}

	if (task.kind === "event") {
		const label = eventLabel(rawLabel, prompt);
		const subLabel = /^([^:]+):\s*source\/.+/.exec(label);
		if (subLabel) return `This session was created by the "${subLabel[1].trim()}" event source.`;
		const bareSource = /^source\/([^/@]+)(?:@[^/]+)?(?:\/(.+))?$/.exec(label);
		if (bareSource) return `This session was created by the "${bareSource[1]}" event source.`;
		if (label !== "event") return `This session was created by the "${label}" event.`;
		return "This session was created by an incoming event.";
	}

	if (task.kind === "delegate") {
		const from = task.meta?.chain?.at(-1);
		return from ? `This session was created by a one-off task from ${from}.` : "This session was created by a one-off delegated task.";
	}

	if (task.kind === "subagent") return "This session was created for a sub-agent run.";
	if (task.meta?.copyOf) return `This session was created for a background check of "${task.meta.copyOf}".`;
	if (task.meta?.unattended) return "This session was created for a background run.";
	return "Ephemeral session created for a one-off run.";
}

/** Full hover tooltip text for an ephemeral session chip in the sidebar. */
export function ephemeralTooltip(origin: string | undefined, pinned?: boolean): string {
	const base = origin || "Ephemeral session created for a one-off run.";
	const lifecycle = pinned ? "Pinned, so auto-cleanup skips it." : "Moves to Trash automatically under Settings > Storage.";
	return `${base} ${lifecycle}`;
}

export function taskSummary(status: string, stats: Stats | undefined, error?: string): string {
	return [status, ...(stats ? [took(stats.ms), plural(stats.tools.length, "tool call"), `${count(stats.input + (stats.cached ?? 0))}↑ ${count(stats.output)}↓`, speedText(speedOf(stats.timing))] : []), ...(error ? [error] : [])].filter(Boolean).join(" · ");
}

const quoted = (text: string) => `“${short(oneLine(text), 80)}”`;
const files = (n: number) => plural(n, "file");

/**
 * What is said after a message was taken back or brought back. One short line says that it was; what has to be
 * seen at once (a file left as it was, the daemon's note) is a warning of its own below it; the rest (which
 * message, how many, which files where, what an undo never takes back) is behind the line, said every time all
 * the same: an undo that is believed to have undone more than it did is worse than none. `what` names the
 * message, for the button that undoes or redoes it.
 */
export function undoLines(r: UndoResult, redo: boolean): { head: string; lines: Array<{ text: string; tone?: "good" | "warn" }>; more: string[]; what: string } {
	const what = quoted(r.prompt);
	// Later messages that had not started yet went too: what they said is kept aside as stashes, above the message box.
	const later = r.withdrawn?.length ? `${plural(r.withdrawn.length, "later message")} that had not started yet ${r.withdrawn.length === 1 ? "was" : "were"} withdrawn with it, and ${r.withdrawn.length === 1 ? "is" : "are"} stashed above the message box.` : undefined;
	if (!redo && r.waiting) return { head: "Withdrawn before the agent started on it", lines: [], more: [`Withdrawn: ${what}`, "Nothing had been done yet. Your message is back in the message box.", ...(later ? [later] : [])], what };
	const lines: Array<{ text: string; tone?: "good" | "warn" }> = [];
	const more: string[] = [];
	if (!redo && later) more.push(later);
	// A redo shows what it brought back in the conversation itself: details only for the files it changed.
	if (!redo) more.push(`Taken back: ${what}${r.taken && r.taken > 1 ? `, and ${plural(r.taken - 1, "later message")} with it` : ""}`);
	if (!redo && r.stopped) more.push(`Running work was stopped first (${plural(r.stopped, "task")}).`);
	const f = r.restored;
	if (f) {
		const n = f.changed + f.removed + f.back;
		const where = tilde(f.root);
		if (!n) {
			if (!redo) more.push(`No file had to be restored in ${where}.`);
		}
		else {
			const parts = [f.changed ? `${f.changed} changed back` : "", f.removed ? `${f.removed} removed` : "", f.back ? `${f.back} brought back` : ""].filter(Boolean).join(", ");
			more.push(`${files(n)} ${redo ? "redone" : "restored"} in ${where} (${parts}): ${f.files.join(", ")}${n > f.files.length ? `, and ${n - f.files.length} more` : ""}`);
		}
		if (f.left.length) lines.push({ tone: "warn", text: `Left unchanged, too large to track: ${f.left.slice(0, 8).join(", ")}` });
	}
	if (r.note) lines.push({ tone: "warn", text: r.note });
	if (!redo) more.push("Not undone: changes outside this folder, files git ignores or over 2 MB, anything sent out.");
	return { head: "Went back to here", lines, more, what };
}

/** Letters in order, with anything between them: "agts" finds "src/agents.ts". Lower is better; -1 does not fit. */
export function fuzzy(query: string, text: string): number {
	const q = query.toLowerCase();
	const t = text.toLowerCase();
	if (!q) return 0;
	const at = t.indexOf(q);
	if (at >= 0) return at === 0 ? 0 : 1 + at / 1000;
	let i = 0;
	for (const ch of t) if (ch === q[i] && ++i === q.length) return 5;
	return -1;
}

import { scoreText } from "./search.ts";

/**
 * What a picker lists for what was typed: ranks items across label, description (`about`), and hidden
 * keywords (`words`, e.g. "grok" -> xAI or "anthropic claude" -> anthropic/claude-sonnet), supporting
 * multi-word queries across fields and tight fuzzy abbreviations.
 */
export function narrow<T extends { label: string; about?: string; words?: string }>(query: string, items: T[]): T[] {
	if (!query.trim()) return items;
	return items
		.map((i) => ({ i, score: scoreText(query, i.label, i.about, i.words) }))
		.filter((x) => x.score > 0)
		.sort((a, b) => b.score - a.score)
		.map((x) => x.i);
}

export const MODES: Array<{ value: string; label: string; about: string }> = [
	{ value: "auto", label: "Auto", about: "Works freely with your files, apps, and the internet, with no sandbox (locked-down area). Still asks before risky actions." },
	{ value: "safe", label: "Safe", about: "Works inside a sandbox (a locked-down area with only the agent's own folders and no internet). Asks you before touching anything outside." },
	{ value: "plan", label: "Plan", about: "Read-only. The agent can look around and write a plan, but it can't change files or send anything. Resets when Pine restarts." },
	{ value: "manual", label: "Manual", about: "Works in a sandbox (a locked-down area) and asks for your OK before every command, file change, or message." },
	{ value: "bypass", label: "Bypass", about: "No sandbox and no approval prompts. The agent can use your whole computer and acts without asking first. Resets when Pine restarts." },
];

export const SUBAGENT_WAITS: Array<{ value: "agent" | "always" | "never"; label: string; about: string }> = [
	{ value: "agent", label: "Agent decides", about: "The agent picks for each job whether to wait for its helper sub-agents or keep working while they run." },
	{ value: "always", label: "Always wait", about: "The agent always pauses until its helper sub-agents finish and send back their answers." },
	{ value: "never", label: "Never wait", about: "The agent keeps going right away, and the sub-agents' answers arrive together in one message later. If a task has to wait for them, it still waits." },
];

export const REASONING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Where a conversation goes when you send a message (an agent's `scroll`), the default first. */
export const SCROLLS: Array<{ value: "follow" | "top"; label: string; about: string }> = [
	{ value: "top", label: "Message to the top", about: "Scrolls your message to the top of the conversation so the agent's reply appears right underneath it." },
	{ value: "follow", label: "Follow the answer", about: "Adds your message at the bottom and keeps scrolling down as the agent writes its reply." },
];

/**
 * The host and port of an address on this computer or the local network, as the daemon's
 * `localTarget` (src/net.ts) finds one: a name that says it is local, or an address in a private
 * range. Opened in a conversation's browser, such an address is allowed to the agent for the
 * conversation, so a link to one is not opened there by a plain click. Any address in the form of
 * IPv6 counts as local here: one too many sends a link to the owner's own browser, never one too few.
 */
export function localAddress(url: string): string | undefined {
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return undefined;
	}
	if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
	const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
	const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
	const named = host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal");
	const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host)?.slice(1).map(Number);
	const private4 = v4 ? (([a, b, c]) => a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19)) || a >= 224)(v4) : false;
	if (!named && !private4 && !host.includes(":")) return undefined;
	return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

/** Extract token counts from a compaction result line written before `meta.compaction` was stored. */
export function parseCompactionTokens(text?: string): { tokensBefore?: number; tokensAfter?: number } | undefined {
	if (!text) return undefined;
	const before = /about\s+(\d+)\s+tokens before/i.exec(text);
	if (!before) return undefined;
	const after = /about\s+(\d+)\s+after/i.exec(text);
	return { tokensBefore: Number(before[1]), ...(after ? { tokensAfter: Number(after[1]) } : {}) };
}

/** Short token reduction label for a compaction row (e.g. `646k → 62k tokens`). */
export function formatCompactionTokens(tokensBefore?: number, tokensAfter?: number): string {
	if (tokensBefore === undefined) return "";
	if (tokensAfter !== undefined) return `${count(tokensBefore)} → ${count(tokensAfter)} tokens`;
	return `${count(tokensBefore)} tokens before`;
}

const compactionFileSection = (heading: string, body: string): string => {
	const files = body
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter(Boolean);
	if (!files.length) return "";
	return `\n\n### ${heading}\n\n${files.map((f) => `- \`${f.replace(/`/g, "\\`")}\``).join("\n")}`;
};

/** Turn pi's XML `<read-files>` / `<modified-files>` compaction sections into plain Markdown lists. */
export function formatCompactionSummary(summary: string): string {
	return summary
		.replace(/\n*<read-files>\s*([\s\S]*?)\s*<\/read-files>/g, (_, body: string) => compactionFileSection("Read files", body))
		.replace(/\n*<modified-files>\s*([\s\S]*?)\s*<\/modified-files>/g, (_, body: string) => compactionFileSection("Modified files", body))
		.trim();
}

const WEB_URL = /https?:\/\/[^\s<>"`]+/gi;
const TRAILING_URL_PUNCT = /[.,;:!?'")\]}»”’…]/;
const MENTION = /(^|[\s([{"'`])(@([A-Za-z0-9][A-Za-z0-9._:-]{0,63}))/g;
const TRAILING_MENTION_PUNCT = /[.,!?;:]+$/;
const MENTION_CONTINUATION = /[A-Za-z0-9._:/\\#@-]/;

export interface LinkSegment {
	text: string;
	href?: string;
	mention?: boolean;
	/** The path this run names (`pathMention`); a folder's ends in a separator. */
	path?: string;
}

/**
 * A file or folder of this computer as it is written into a message: `@"/Users/me/My files/"`. Always in quotes, so
 * that what is typed after it never runs into the path. A folder ends in a separator. A name that holds a quote or
 * a line break is written as it is, and not drawn as a chip.
 */
export const pathMention = (path: string): string => (/["\n]/.test(path) ? path : `@"${path}"`);

/** A folder's path with the separator at its end that marks it as one. */
export const folderPath = (path: string): string => (isFolderPath(path) ? path : path + (/^[A-Za-z]:\\|^\\\\/.test(path) ? "\\" : "/"));
export const isFolderPath = (path = ""): boolean => /[\\/]$/.test(path);

/** Splits a draft into literal runs and the paths it names by their short names, `@My files` (`Tab.addPath`). */
export function splitNamed(text: string, named: Array<{ name: string; path?: string }>): LinkSegment[] {
	const paths = new Map(named.flatMap((n) => (n.path ? [[n.name, n.path] as const] : [])));
	if (!paths.size || !text.includes("@")) return [{ text }];
	// The longest first: `@site` is also how `@site old` begins.
	const names = [...paths.keys()].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
	const out: LinkSegment[] = [];
	let last = 0;
	for (const m of text.matchAll(new RegExp(`(?<=^|[\\s([{])@(${names.join("|")})(?![\\p{L}\\p{N}_/\\\\-]|\\.[\\p{L}\\p{N}])`, "gu"))) {
		if (m.index > last) out.push({ text: text.slice(last, m.index) });
		out.push({ text: m[0], path: paths.get(m[1]) });
		last = m.index + m[0].length;
	}
	if (last < text.length) out.push({ text: text.slice(last) });
	return out.length ? out : [{ text }];
}

/** A draft's text with its short names written out as the paths they stand for. */
export const withPaths = (text: string, named: Array<{ name: string; path?: string }>): string =>
	splitNamed(text, named).map((seg) => (seg.path ? pathMention(seg.path) : seg.text)).join("");

/** The same as it is sent and kept: the paths that the text does not name stand at its end. */
export function withAllPaths(text: string, attached: Array<{ name: string; path?: string }>): string {
	const named = new Set(splitNamed(text, attached).map((seg) => seg.path));
	const rest = attached.flatMap((a) => (a.path && !named.has(a.path) ? [pathMention(a.path)] : []));
	return rest.length ? [withPaths(text, attached), ...rest].filter((s) => s.trim()).join(" ") : withPaths(text, attached);
}

/** Splits a message into literal runs and the paths named in it (`pathMention`). */
export function splitPaths(text: string): LinkSegment[] {
	if (!text.includes('@"')) return [{ text }];
	const out: LinkSegment[] = [];
	let last = 0;
	for (const m of text.matchAll(PATH_MENTION)) {
		if (m.index > last) out.push({ text: text.slice(last, m.index) });
		out.push({ text: m[0], path: m[1] });
		last = m.index + m[0].length;
	}
	if (last < text.length) out.push({ text: text.slice(last) });
	return out.length ? out : [{ text }];
}

const countChar = (s: string, ch: string) => {
	let n = 0;
	for (let i = 0; i < s.length; i++) if (s[i] === ch) n++;
	return n;
};

function isValidWebUrl(url: string): boolean {
	if (!/^https?:\/\/[^\s/]/i.test(url)) return false;
	try {
		const u = new URL(url);
		return (u.protocol === "http:" || u.protocol === "https:") && u.hostname.length > 0;
	} catch {
		return false;
	}
}

/**
 * Splits plain text into literal runs and `http(s)://` web addresses without parsing Markdown.
 * Trailing sentence punctuation is left outside the link, while balanced closing brackets inside
 * the address itself (e.g. Wikipedia `(disambiguation)` or IPv6 `[::1]`) stay part of it.
 */
export function splitLinks(text: string): LinkSegment[] {
	if (!/https?:\/\//i.test(text)) return [{ text }];
	const out: LinkSegment[] = [];
	let last = 0;
	for (const m of text.matchAll(WEB_URL)) {
		if (m.index > 0 && /[A-Za-z0-9]/.test(text[m.index - 1])) continue;
		let url = m[0];
		while (url.length && TRAILING_URL_PUNCT.test(url.at(-1)!)) {
			const end = url.at(-1)!;
			if (end === ")" && countChar(url, "(") >= countChar(url, ")")) break;
			if (end === "]" && countChar(url, "[") >= countChar(url, "]")) break;
			if (end === "}" && countChar(url, "{") >= countChar(url, "}")) break;
			url = url.slice(0, -1);
		}
		if (!isValidWebUrl(url)) continue;
		if (m.index > last) out.push({ text: text.slice(last, m.index) });
		out.push({ text: url, href: url });
		last = m.index + url.length;
	}
	if (last < text.length) out.push({ text: text.slice(last) });
	return out.length ? out : [{ text }];
}

/**
 * Splits plain text into literal runs and `@handle` mentions (including qualified `@agent:owner`
 * handles), matching Pine's room mention syntax while skipping emails, file paths (`@src/a.ts`),
 * scoped packages (`@types/node`), and line references (`@app.ts#10`).
 */
export function splitMentions(text: string): LinkSegment[] {
	if (!text.includes("@")) return [{ text }];
	const out: LinkSegment[] = [];
	let last = 0;
	for (const m of text.matchAll(MENTION)) {
		const prefix = m[1];
		const rawToken = m[2];
		const rawHandle = m[3];
		const atStart = m.index + prefix.length;
		const rawEnd = atStart + rawToken.length;
		const next = text[rawEnd];
		if (next && MENTION_CONTINUATION.test(next)) continue;
		const cleaned = rawHandle.replace(TRAILING_MENTION_PUNCT, "");
		if (!cleaned) continue;
		const mentionEnd = atStart + 1 + cleaned.length;
		if (atStart > last) out.push({ text: text.slice(last, atStart) });
		out.push({ text: text.slice(atStart, mentionEnd), mention: true });
		last = mentionEnd;
	}
	if (last < text.length) out.push({ text: text.slice(last) });
	return out.length ? out : [{ text }];
}

/** Splits plain text into literal runs, paths, clickable `http(s)://` links, and `@handle` mentions. */
export function splitLinksAndMentions(text: string): LinkSegment[] {
	return splitPaths(text).flatMap((seg) => (seg.path ? [seg] : linksAndMentions(seg.text)));
}

function linksAndMentions(text: string): LinkSegment[] {
	const links = splitLinks(text);
	if (!text.includes("@")) return links;
	const out: LinkSegment[] = [];
	for (const seg of links) {
		if (seg.href) out.push(seg);
		else out.push(...splitMentions(seg.text));
	}
	return out;
}
