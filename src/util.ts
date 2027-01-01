import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { attachedFiles, pathNames } from "./attached.ts";
import { stripDesignRefsNote } from "./design.ts";
import { stripReferencesNote } from "./references.ts";

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Run once at a deadline and return a function that cancels the wait. */
export function runAt(at: number, fn: () => void, unref = false): () => void {
	let timer: NodeJS.Timeout;
	const arm = () => {
		// In pieces: on some systems a timeout stands still while the computer sleeps, so one long wait would end
		// hours late. (Node also takes a delay over about 24 days as 1 ms.)
		const wait = Math.min(30_000, Math.max(0, at - Date.now()));
		timer = setTimeout(() => Date.now() < at ? arm() : fn(), wait);
		if (unref) timer.unref();
	};
	arm();
	return () => clearTimeout(timer);
}

export function expandHome(p: string): string {
	return p === "~" || p.startsWith("~/") || (process.platform === "win32" && p.startsWith("~\\")) ? path.join(os.homedir(), p.slice(1)) : p;
}

/** Where a command lies on the PATH, as a shell would find it; nothing where there is none. */
export function onPath(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
	// Windows finds "npm" as npm.cmd: a program is named without the ending its PATHEXT lists.
	const endings = process.platform === "win32" && !path.extname(name) ? (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
	for (const dir of (env.PATH ?? env.Path ?? "").split(path.delimiter)) {
		if (!dir) continue;
		for (const ending of endings) {
			const file = path.join(dir, name + ending.toLowerCase());
			try {
				fs.accessSync(file, fs.constants.X_OK);
				if (fs.statSync(file).isFile()) return file;
			} catch {
				// Not in this folder.
			}
		}
	}
	return undefined;
}

/** Resolve a config path: `~` expands, relative paths are relative to `base`. */
export function resolvePath(p: string, base: string): string {
	const e = expandHome(p);
	return path.isAbsolute(e) ? e : path.resolve(base, e);
}

/** MQTT-style topic match: `+` is one level, a trailing `#` is the rest (including nothing). */
export function topicMatches(pattern: string, topic: string): boolean {
	if (pattern === "#" || pattern === topic) return true;
	if (!/[+#]/.test(pattern)) return false;
	const p = pattern.split("/");
	const t = topic.split("/");
	for (let i = 0; i < p.length; i++) {
		if (p[i] === "#") return i === p.length - 1;
		if (i >= t.length) return false;
		if (p[i] !== "+" && p[i] !== t[i]) return false;
	}
	return p.length === t.length;
}

export const matchesAny = (patterns: readonly string[], topic: string) => patterns.some((p) => topicMatches(p, topic));

/**
 * Whether everything one topic pattern matches is matched by another: `house/door/+` lies within
 * `house/#`, and `house/#` does not lie within `house/door/+`. A topic without wildcards is a pattern too.
 */
export function patternWithin(inner: string, outer: string): boolean {
	const a = inner.split("/");
	const b = outer.split("/");
	for (let i = 0; i < b.length; i++) {
		if (b[i] === "#") return i === b.length - 1;
		if (i >= a.length || a[i] === "#") return false;
		if (b[i] !== "+" && a[i] !== b[i]) return false;
	}
	return a.length === b.length;
}

export function getPath(obj: unknown, dotted: string): unknown {
	let cur: any = obj;
	for (const key of dotted.split(".")) {
		if (cur == null) return undefined;
		cur = cur[key];
	}
	return cur;
}

const asText = (v: unknown) => (v == null ? "" : typeof v === "string" ? v : JSON.stringify(v));

/** Replace `{{a.b}}` with values from `ctx`. Objects render as JSON, missing values as "". */
export function render(template: string, ctx: unknown): string {
	return template.replace(/\{\{\s*([\w.$/-]+)\s*\}\}/g, (_m, p) => asText(getPath(ctx, p)));
}

/** Render every string inside a JSON-like value. A string that is exactly one `{{path}}` keeps the value's type. */
export function renderDeep(value: unknown, ctx: unknown): unknown {
	if (typeof value === "string") {
		const whole = value.match(/^\{\{\s*([\w.$/-]+)\s*\}\}$/);
		return whole ? getPath(ctx, whole[1]) : render(value, ctx);
	}
	if (Array.isArray(value)) return value.map((v) => renderDeep(v, ctx));
	if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renderDeep(v, ctx)]));
	return value;
}

/** Detect simple nested-quantifier patterns that risk catastrophic backtracking in RegExp. */
const NESTED_QUANTIFIER = /\([^()]*[+*][^()]*\)[+*?]|\([^()]*\{[0-9,]+\}[^()]*\)[+*?]/;

/** Validate all `regex` clauses in a `when` filter at registration time. Throws on invalid or unsafe patterns. */
export function validateWhen(when: Record<string, unknown> | undefined): void {
	if (!when) return;
	for (const [key, cond] of Object.entries(when)) {
		if (!cond || typeof cond !== "object" || Array.isArray(cond)) continue;
		const c = cond as Record<string, unknown>;
		if ("regex" in c) {
			if (typeof c.regex !== "string" || !c.regex) throw new Error(`when.${key}.regex must be a non-empty string`);
			if (c.regex.length > 200) throw new Error(`when.${key}.regex is too long (max 200 chars)`);
			if (NESTED_QUANTIFIER.test(c.regex)) throw new Error(`when.${key}.regex contains nested quantifiers`);
			const flags = c.flags === undefined ? "" : String(c.flags);
			if (!/^[gimsuy]*$/.test(flags)) throw new Error(`when.${key}.flags "${flags}" is invalid`);
			try {
				new RegExp(c.regex, flags);
			} catch (e) {
				throw new Error(`when.${key}.regex is not a valid regular expression: ${errText(e)}`);
			}
		}
	}
}

function comparable(a: unknown, b: unknown): boolean {
	return (typeof a === "number" && typeof b === "number" && !Number.isNaN(a) && !Number.isNaN(b)) || (typeof a === "string" && typeof b === "string");
}

/**
 * Declarative filter. Keys are dotted paths into `ctx`; a plain value means equality, an object
 * may use eq, ne, in, gt, gte, lt, lte, exists, contains, regex. All keys must match.
 */
export function matchWhen(when: Record<string, unknown> | undefined, ctx: unknown): boolean {
	if (!when) return true;
	for (const [key, cond] of Object.entries(when)) {
		const v = getPath(ctx, key) as any;
		if (cond === null || typeof cond !== "object" || Array.isArray(cond)) {
			if (JSON.stringify(v) !== JSON.stringify(cond)) return false;
			continue;
		}
		const c = cond as Record<string, any>;
		if ("eq" in c && JSON.stringify(v) !== JSON.stringify(c.eq)) return false;
		if ("ne" in c && JSON.stringify(v) === JSON.stringify(c.ne)) return false;
		if ("in" in c && !(Array.isArray(c.in) && c.in.some((x: unknown) => JSON.stringify(x) === JSON.stringify(v)))) return false;
		if ("gt" in c && !(comparable(v, c.gt) && v > c.gt)) return false;
		if ("gte" in c && !(comparable(v, c.gte) && v >= c.gte)) return false;
		if ("lt" in c && !(comparable(v, c.lt) && v < c.lt)) return false;
		if ("lte" in c && !(comparable(v, c.lte) && v <= c.lte)) return false;
		if ("exists" in c && (v !== undefined && v !== null) !== Boolean(c.exists)) return false;
		if ("contains" in c && !(typeof v === "string" || Array.isArray(v) ? v.includes(c.contains) : false)) return false;
		if ("regex" in c) {
			if (typeof v !== "string" || typeof c.regex !== "string" || c.regex.length > 200 || NESTED_QUANTIFIER.test(c.regex)) return false;
			try {
				if (!new RegExp(c.regex, c.flags ?? "").test(v.slice(0, 64_000))) return false;
			} catch {
				return false;
			}
		}
	}
	return true;
}

/** "90s", "15m", "2h", "1d" or a number of milliseconds. */
export function parseDuration(v: string | number): number {
	if (typeof v === "number") return v;
	const m = v.trim().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)?$/);
	if (!m) throw new Error(`invalid duration: ${v}`);
	return Number(m[1]) * { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2] ?? "ms"]!;
}

/** A string that is safe as one path component: no dots, no separators, never empty. */
export const safeName = (s: string) => s.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 80) || "_";

/**
 * A conversation's name as it is kept and shown: on one line, without the invisible characters
 * that turn text around or hide it (a name may come from an agent), and at most 80 characters,
 * cut between whole characters so that an emoji stays whole.
 */
export function cleanName(s: string): string {
	const text = s.replace(/[\u061C\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, "").replace(/[\p{Cc}\s]+/gu, " ").trim();
	if (text.length <= 80) return text;
	let count = 0;
	for (const { index } of new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
		if (count++ === 80) return text.slice(0, index).trimEnd();
	}
	return text;
}

/** A key for a name whose plain key another name has: the name made safe, and a short hash of it. */
export function hashedKey(name: string): string {
	const text = cleanName(name);
	const hash = createHash("sha256").update(text).digest("hex").slice(0, 8);
	const base = safeName(text).replace(/^_+|_+$/g, "").slice(0, 71);
	return base ? `${base}-${hash}` : hash;
}

export const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}… [${s.length - n} more chars]` : s);

export type LogLevel = "debug" | "info" | "warn" | "error" | "silent";
const LEVELS: LogLevel[] = ["debug", "info", "warn", "error", "silent"];

export interface Logger {
	debug(msg: string, extra?: unknown): void;
	info(msg: string, extra?: unknown): void;
	warn(msg: string, extra?: unknown): void;
	error(msg: string, extra?: unknown): void;
	child(scope: string): Logger;
}

export function createLogger(level: LogLevel = "info", scope = "pine", sink: (line: string) => void = (l) => process.stderr.write(`${l}\n`)): Logger {
	const min = LEVELS.indexOf(level);
	const emit = (lvl: LogLevel) => (msg: string, extra?: unknown) => {
		if (LEVELS.indexOf(lvl) < min) return;
		const tail = extra === undefined ? "" : ` ${extra instanceof Error ? (extra.stack ?? extra.message) : typeof extra === "string" ? extra : JSON.stringify(extra)}`;
		sink(`${new Date().toISOString()} ${lvl.toUpperCase().padEnd(5)} [${scope}] ${msg}${tail}`);
	};
	return { debug: emit("debug"), info: emit("info"), warn: emit("warn"), error: emit("error"), child: (s) => createLogger(level, `${scope}:${s}`, sink) };
}

export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Hand a file or a web address to the system: the program the owner set for it opens it. Only ever on the owner's click. */
export function openInSystem(target: string): void {
	// On Windows explorer.exe, which takes the target as one argument: no shell reads it (cmd's start would).
	spawn(process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer.exe" : "xdg-open", [target], { stdio: "ignore", detached: true, windowsHide: true })
		.on("error", () => {})
		.unref();
}

/** "vite --port 5173" from "node /Users/x/project/node_modules/.bin/vite --port 5173": what a person would call it. */
export function programName(command: string, max = 60): string {
	// Windows writes the program by its path in quotes ("C:\\Program Files\\nodejs\\node.exe" x.js): that is one word.
	const quoted = /^"([^"]+)"(.*)$/.exec(command.trim());
	const words = quoted ? [quoted[1], ...quoted[2].trim().split(/\s+/).filter(Boolean)] : command.trim().split(/\s+/);
	const base = (w: string) => (w.split(/[\\/]/).pop() || w).replace(/\.exe$/i, "");
	// An interpreter in front of a script says less than the script.
	if (words.length > 1 && /^(node|bun|deno|python[\d.]*|ruby|sh|bash|zsh)$/.test(base(words[0])) && !words[1].startsWith("-")) words.shift();
	words[0] = base(words[0]);
	const text = words.join(" ");
	return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** "12 s", "5 min", "2 h 10 min": how long something has been running. */
export function since(seconds: number): string {
	if (seconds < 60) return `${seconds} s`;
	if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
	const h = Math.floor(seconds / 3600);
	const m = Math.floor((seconds % 3600) / 60);
	return m ? `${h} h ${m} min` : `${h} h`;
}

/**
 * How fast a model went, in tokens a second. `read` is how fast it took in the part of the
 * prompt it had not seen before (what a local server calls prompt processing), `write` how fast
 * it produced its answer, thinking included.
 */
export interface Speed {
	read?: number;
	write?: number;
}

/** What one model call took: tokens and milliseconds for each half, as far as they can be told apart. */
export interface CallTiming {
	readTokens: number;
	readMs: number;
	writeTokens: number;
	writeMs: number;
}

/**
 * Split a model call at its first token. Up to there the server read the prompt (`input` new
 * tokens: what it took from its cache costs next to nothing and is not counted); from there
 * to the end it wrote `output` tokens. A half that is too small to say anything is left out:
 * a handful of new tokens after a cache hit measures the round trip, not the model, and an
 * answer that arrived in one piece has no duration.
 */
export function callTiming(input: number, output: number, startedAt: number, firstTokenAt: number, endedAt: number): CallTiming {
	const first = firstTokenAt || endedAt;
	const readMs = startedAt ? Math.max(0, first - startedAt) : 0;
	const writeMs = Math.max(0, endedAt - first);
	const reads = input >= 200 && readMs >= 50;
	const writes = output >= 8 && writeMs >= 200;
	return { readTokens: reads ? input : 0, readMs: reads ? readMs : 0, writeTokens: writes ? output : 0, writeMs: writes ? writeMs : 0 };
}

export function speedOf(t: CallTiming | undefined): Speed {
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

/** "↑ 1.4k t/s ↓ 42 t/s": up is what the model read, down is what it wrote, as with the token counts. Empty when neither is known. */
export function speedText(s: Speed | undefined): string {
	if (!s) return "";
	return [s.read ? `↑ ${rate(s.read)} t/s` : "", s.write ? `↓ ${rate(s.write)} t/s` : ""].filter(Boolean).join(" ");
}

/** Short money text for a reported model or ACP session cost: "$0.042", "$1.25", "€0.12", "JPY 12". */
export function formatCost(amount: number, currency = "USD"): string {
	const cur = (currency || "USD").toUpperCase();
	const prefix = cur === "USD" ? "$" : cur === "EUR" ? "€" : cur === "GBP" ? "£" : `${cur} `;
	const n = Math.max(0, amount);
	const decimals = n < 0.01 ? 4 : n < 0.1 ? 3 : 2;
	return `${prefix}${n.toFixed(decimals)}`;
}

/** A part of an answer that its writer folded away: `<details><summary>what it is</summary> ... </details>`. */
export interface Fold {
	/** Where it lies in the text: from its opening tag to the end of its closing tag, or to the end of the text. */
	from: number;
	to: number;
	/** What stands for it while it is folded, as written. None when it has no `<summary>`. */
	summary?: string;
	/** `<details open>`: it starts open. */
	open: boolean;
	/** What it folds away, as written. Another block inside it is part of this text. */
	body: string;
	/** The text ends before its summary does: all that can be said of it yet is that it is there. */
	pending: boolean;
}

/**
 * The stretches of a markdown text that are code: fenced blocks and inline code. A tag written
 * there is text. `live`: the text is still being written, so code that is not closed yet runs to
 * the end of it.
 */
function codeIn(text: string, live: boolean): Array<[number, number]> {
	const out: Array<[number, number]> = [];
	const inline = (from: number, to: number) => {
		for (let i = from; i < to; ) {
			if (text[i] === "\\") i += 2;
			else if (text[i] !== "`") i++;
			else {
				let n = 1;
				while (text[i + n] === "`") n++;
				// Closed by as many backticks as opened it, in the same paragraph.
				let close = -1;
				for (let j = i + n; j < to && close < 0; ) {
					if (text[j] !== "`") {
						j++;
						continue;
					}
					let m = 1;
					while (text[j + m] === "`") m++;
					if (m === n) close = j;
					j += m;
				}
				if (close < 0 && live && to === text.length) close = to;
				if (close >= 0) out.push([i, close + n]);
				i = close < 0 ? i + n : close + n;
			}
		}
	};
	let fence: { mark: string; from: number } | undefined;
	let paragraph = -1;
	let at = 0;
	for (const line of text.split("\n")) {
		const end = at + line.length;
		const mark = /^[ \t>]*(`{3,}|~{3,})(.*)$/.exec(line);
		if (fence) {
			if (mark && mark[1][0] === fence.mark[0] && mark[1].length >= fence.mark.length && !mark[2].trim()) {
				out.push([fence.from, end]);
				fence = undefined;
			}
		} else if (mark && !(mark[1][0] === "`" && mark[2].includes("`"))) {
			if (paragraph >= 0) inline(paragraph, at);
			paragraph = -1;
			fence = { mark: mark[1], from: at };
		} else if (!line.trim()) {
			if (paragraph >= 0) inline(paragraph, at);
			paragraph = -1;
		} else if (paragraph < 0) paragraph = at;
		at = end + 1;
	}
	if (fence) out.push([fence.from, text.length]);
	else if (paragraph >= 0) inline(paragraph, text.length);
	return out;
}

/**
 * The folded blocks of a markdown text, the outermost ones: what is inside one, another block
 * too, is its body. Tags are read whatever their capitals and attributes; one inside code is not
 * a tag. A block whose closing tag is missing runs to the end of the text.
 */
export function foldsIn(markdown: string, live = false): Fold[] {
	if (!/<details/i.test(markdown)) return [];
	const code = codeIn(markdown, live);
	const out: Fold[] = [];
	const fold = (tag: RegExpExecArray, end: number, to: number) => {
		const closed = end < to;
		const inner = markdown.slice(tag.index + tag[0].length, end).trimStart();
		const opens = /^<summary(?:\s[^<>]*)?>/i.exec(inner);
		const closes = opens ? /<\/summary\s*>/i.exec(inner) : null;
		const line = inner.indexOf("\n") < 0 ? inner.length : inner.indexOf("\n");
		// A summary that was never closed is its first line: the rest is what the block holds.
		const summary = opens ? inner.slice(opens[0].length, closes ? closes.index : line) : undefined;
		const waits = !opens && !closed && (/^<summary\s[^<>]*$/i.test(inner) || "<summary".startsWith(inner.toLowerCase()));
		const body = waits ? "" : !opens ? inner : inner.slice(closes ? closes.index + closes[0].length : line);
		out.push({ from: tag.index, to, summary, open: /\sopen(?:[\s=]|$)/i.test(tag[2]), body, pending: waits || (!!opens && !closes && !closed) });
	};
	let depth = 0;
	let first: RegExpExecArray | undefined;
	let span = 0;
	for (const tag of markdown.matchAll(/<(\/?)details((?:\s[^<>]*)?)>/gi)) {
		while (span < code.length && code[span][1] <= tag.index) span++;
		if (span < code.length && code[span][0] <= tag.index) continue;
		if (!tag[1]) {
			if (depth++ === 0) first = tag;
		} else if (depth > 0 && --depth === 0) fold(first!, tag.index, tag.index + tag[0].length);
	}
	if (depth > 0) fold(first!, markdown.length, markdown.length);
	return out;
}

/** A block's summary on one line; "Details" for a block that has none, as a browser calls it. */
export const summaryOf = (fold: Fold) => (fold.summary ?? "").replace(/\s+/g, " ").trim() || "Details";

/**
 * A text with folded blocks for a place that folds nothing (a chat message): each block becomes
 * its summary on a line of its own with what it held under it, so that no tags are left to read.
 */
const MAX_FOLD_DEPTH = 16;

export function unfolded(markdown: string, depth = 0): string {
	if (depth >= MAX_FOLD_DEPTH) return markdown.replace(/<\/?(?:details|summary)\b[^>]*>/gi, "").trim();
	const folds = foldsIn(markdown);
	if (!folds.length) return markdown;
	const parts: string[] = [];
	let at = 0;
	for (const f of folds) {
		parts.push(markdown.slice(at, f.from).trim(), `▾ ${summaryOf(f)}\n${unfolded(f.body, depth + 1).trim()}`.trim());
		at = f.to;
	}
	parts.push(markdown.slice(at).trim());
	return parts.filter(Boolean).join("\n\n");
}

/** An auto-generated session key (from "+ new", folder open, or worktree), which auto-titles from its first prompt. */
export const AUTO_SESSION = /^s[0-9a-z]{6,10}$/;

/**
 * Strips the bracketed suffixes that submit() appends to an owner prompt (conversation references,
 * Design references/annotations, file-mention pointers, attached file notices) so undo, editing,
 * and auto-titling see only what the owner typed.
 */
export function stripPromptSuffixes(text: string): string {
	return stripReferencesNote(stripDesignRefsNote(text))
		.replace(/\n\n\[your owner points at [^\]]*\]$/, "")
		.replace(/(?:\n\n)?\[files attached by your owner, [^\]]*\]$/, "");
}

/**
 * Short one-line topic derived from a conversation's first owner prompt. Strips the attachment,
 * file-mention and conversation-reference annotations that submit() appends so only what the owner actually wrote becomes the title.
 */
export function promptTopic(text: string): string | undefined {
	// A message that is only files is called by them.
	const line = pathNames(stripPromptSuffixes(text)).replace(/\s+/g, " ").trim() || attachedFiles(text).join(", ");
	if (!line) return undefined;
	return line.length > 48 ? `${line.slice(0, 47)}…` : line;
}

export interface TitledConversation {
	session: string;
	name?: string;
	topic?: string;
	branch?: { from: string; at?: number };
}

/**
 * What a conversation is called, shared across daemon, Desktop and TUI:
 * 1. Explicit user-given name (`name`), always sticky.
 * 2. Auto-named branch of another conversation (`<parent title> · branch [N]`).
 * 3. For "main" and auto-generated sessions (`s<base36>`), its first owner prompt (`topic`),
 *    falling back to "main" (while untouched) or "new conversation".
 * 4. Otherwise the explicit session key itself (e.g. from `/new billing`).
 */
export function conversationTitle(
	c: TitledConversation,
	lookup?: (session: string) => TitledConversation | undefined,
	seen = new Set<string>(),
): string {
	if (c.name) return c.name;
	if (c.branch?.from && !seen.has(c.session)) {
		const suffix = c.session.startsWith(`${c.branch.from}-branch`) ? c.session.slice(`${c.branch.from}-branch`.length) : undefined;
		const num = suffix === "" ? "" : suffix && /^-(\d+)$/.test(suffix) ? ` ${suffix.slice(1)}` : undefined;
		if (num !== undefined) {
			seen.add(c.session);
			const parent = lookup?.(c.branch.from);
			const base = parent ? conversationTitle(parent, lookup, seen) : c.branch.from;
			return `${base} · branch${num}`;
		}
	}
	if (c.session === "main") return c.topic || "main";
	if (AUTO_SESSION.test(c.session)) return c.topic || "new conversation";
	return c.session;
}
