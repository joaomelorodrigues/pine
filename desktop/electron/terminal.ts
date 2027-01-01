// The owner's terminal beside a conversation: a shell of their own, on a pseudo-terminal, in the
// conversation's folder. It is the owner's hand, as a terminal app of theirs would be: no
// sandbox, the owner's login shell and environment. Nothing an agent says reaches it by itself;
// what is typed comes from the page's keyboard, and a code block of an answer only by the owner's
// click on its Run button (src/runnable.ts says what such a block may hold).
//
// One shell for each conversation, kept here while the app runs, so that the panel can be closed
// and opened again, or the page drawn again, without losing what the shell printed: the end of it
// is kept (`KEEP`) and handed back when the page opens the terminal again.
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { IPty } from "node-pty";
import { withoutFds } from "./fds.ts";
import { named, onPath } from "./service.ts";
import { type Mark, MarkReader, type ShellKind, withHooks } from "./shell-hooks.ts";
import { runnable } from "../src/runnable.ts";

/** How much of what a shell printed is kept for a page that opens it again. */
const KEEP = 256 * 1024;
/** A terminal's name: the conversation's key (agent:session), as the page knows it. */
const ID = /^[A-Za-z0-9._~:-]{1,200}$/;
/** A command that runs this long without ending is said to be running, once, with what it printed so far. */
const STILL_RUNNING_MS = 10_000;
/** After a command ends, this long without another starting: the block is over (a block of several lines without bracketed paste is a command per line). */
const SETTLE_MS = 300;
/** A block typed into a shell that does not start a command within this long is not followed any more. */
const NEVER_STARTED_MS = 30_000;
/** How long a block waits for a shell that has not shown its first prompt yet. */
const FIRST_PROMPT_MS = 15_000;
/** Fallback after 133;A when a shell that normally emits 133;B (zsh/PowerShell) does not send one. */
const PROMPT_B_MS = 150;
/** Fallback after zsh's 133;B when bracketed paste mode (\x1b[?2004h) is disabled in the user's config. */
const BRACKET_MS = 30;
/** How much of what a block printed is kept for the report. */
const RUN_KEEP = 64 * 1024;
/** Bracketed paste mode enable/disable escape sequences. */
const BRACKET_ON = "\x1b[?2004h";
const BRACKET_OFF = "\x1b[?2004l";
/** Zsh's PROMPT_SP partial-line marker printed right before precmd (133;D), erased by \r \r when output ended with a newline. */
const ZSH_PROMPT_SP = /\x1b\[1m\x1b\[7m[%#]\x1b\[27m\x1b\[1m\x1b\[0m +\r \r$/;

/** Variables of the app's own process that a shell of the owner's has no business with. */
const NOT_THEIRS = /^(ELECTRON_|PINE_DESKTOP_|CHROME_|NODE_OPTIONS$|__CF|XPC_SERVICE_NAME$)/;
/** Terminal replies to OSC 10/11/12 color queries, DSR cursor-position reports, and DA queries. */
const QUERY_REPLY = /\x1b\]1[012];[^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[\d+;\d+R|\x1b\[[?>]?\d+(?:;\d+)*c/g;
const CPR_REPLY = /^\x1b\[\d+;\d+R$/;

/** What a block run with a Run button did, as the conversation is told. */
export interface RunReport {
	command: string;
	state: "running" | "ended";
	code?: number;
	seconds: number;
	output: string;
}

export interface TerminalEvents {
	data: (id: string, data: string, windowId: string) => void;
	exit: (id: string, code: number, windowId: string) => void;
	/** A block run with a Run button is still running (once), or has ended. */
	run?: (id: string, report: RunReport, windowId: string) => void;
}

/** A block that was run with a Run button, followed from when it was typed until it has ended. */
interface Run {
	command: string;
	started?: number;
	out: string;
	code?: number;
	saidRunning: boolean;
	/** Until it starts; until it is said to be still running; from an end until it is over (`SETTLE_MS`). */
	timers: { never?: NodeJS.Timeout; still?: NodeJS.Timeout; settle?: NodeJS.Timeout };
}

interface Shell {
	windowId: string;
	pty: IPty;
	/** The end of what it printed. */
	kept: string;
	cwd: string;
	/** Whether it reports when a command ends (shell-hooks.ts). */
	marks: boolean;
	shellKind: ShellKind;
	reader: MarkReader;
	/** At an idle prompt (133;A seen, no command running): late query replies are stripped. */
	atPrompt: boolean;
	/** Prompt drawn and line editor ready to accept a Run-button command. */
	ready: boolean;
	/** 133;B seen for the current prompt; on zsh, the next \x1b[?2004h completes readiness. */
	sawB: boolean;
	promptTimer?: NodeJS.Timeout;
	/** A command runs right now (started, not ended). */
	busy: boolean;
	/** Bracketed paste is on: a block of several lines arrives as one command. */
	bracketed: boolean;
	/** Last 7 bytes seen by follow(), so \x1b[?2004h / \x1b[?2004l split across chunks are still caught. */
	modeTail: string;
	/** Unanswered DSR cursor-position queries (`\x1b[6n`) sent by the shell while at its prompt (e.g. PSReadLine). */
	pendingCpr: number;
	run?: Run;
	waiting: Set<() => void>;
}

type Pty = typeof import("node-pty");
let loaded: Pty | Error | undefined;

/**
 * node-pty, loaded when the first terminal opens: a system without its prebuilt binary gets a
 * sentence, not a crash of the app. Its helper (`spawn-helper`) has to be executable, which
 * npm leaves undone when install scripts are not allowed to run: done here where it was missed.
 */
function ptyModule(): Pty {
	if (loaded instanceof Error) throw loaded;
	if (loaded) return loaded;
	try {
		const require = createRequire(import.meta.url);
		loaded = require("node-pty") as Pty;
		const helper = path.join(path.dirname(require.resolve("node-pty/package.json")), "prebuilds", `${process.platform}-${process.arch}`, "spawn-helper").replace("app.asar", "app.asar.unpacked");
		try {
			if (fs.existsSync(helper) && !(fs.statSync(helper).mode & 0o111)) fs.chmodSync(helper, 0o755);
		} catch {
			// a packed app has it executable already
		}
		return loaded;
	} catch (e) {
		loaded = new Error(`The terminal cannot start on this system: ${e instanceof Error ? e.message : e}`);
		throw loaded;
	}
}

/** Where a shell starts: the folder the page names if it is one, else the owner's home folder. */
export function startIn(cwd: unknown): string {
	if (typeof cwd === "string" && path.isAbsolute(cwd)) {
		try {
			if (fs.statSync(cwd).isDirectory()) return cwd;
		} catch {
			// gone since
		}
	}
	return os.homedir();
}

/** The environment of the owner's shell: their login environment, without the app's own variables. */
export function shellEnv(base: NodeJS.ProcessEnv): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(base)) if (v !== undefined && !NOT_THEIRS.test(k)) env[k] = v;
	env.TERM = "xterm-256color";
	env.COLORTERM = "truecolor";
	env.TERM_PROGRAM = "Pine";
	env.LANG ||= "en_US.UTF-8";
	return env;
}

/**
 * The owner's own shell and its arguments, as a terminal app of theirs would start it: $SHELL as a
 * login shell; where there is none, the account's shell (Linux), zsh (a Mac), and on Windows
 * PowerShell, the newer one where it is installed.
 */
export function ownShell(env: NodeJS.ProcessEnv, platform: string = process.platform): string[] {
	const exists = (f: string | undefined): f is string => Boolean(f && path.isAbsolute(f) && fs.existsSync(f));
	const shell = named(env, "SHELL");
	if (platform === "win32") return [exists(shell) ? shell : (onPath("pwsh.exe", env, platform) ?? "powershell.exe")];
	let account: string | undefined;
	try {
		account = os.userInfo().shell ?? undefined;
	} catch {
		// no entry for this user
	}
	return [exists(shell) ? shell : platform === "darwin" ? "/bin/zsh" : exists(account) ? account : "/bin/bash", "-l"];
}

/**
 * Whether a key pressed while the terminal has the keyboard is the shell's and not a shortcut of the
 * app's menu. Off a Mac the app's shortcuts are Ctrl chords, and so are the shell's own keys (Ctrl-W
 * deletes a word, Ctrl-K the rest of the line, Ctrl-R searches): Ctrl and a letter, or one of the
 * few other keys a terminal sends as a control character, is the shell's, and so are Ctrl+Shift+C
 * and Ctrl+Shift+V, which copy and paste in a terminal there. Ctrl+Shift and a letter, Ctrl and a
 * digit, Ctrl+Tab, Ctrl+, and Ctrl+` stay the app's. On a Mac the app's key is ⌘: nothing changes.
 */
export function shellKeeps(input: { control?: boolean; shift?: boolean; alt?: boolean; meta?: boolean; code?: string }, platform: string = process.platform): boolean {
	if (platform === "darwin" || !input.control || input.alt || input.meta) return false;
	const code = String(input.code ?? "");
	if (input.shift) return code === "KeyC" || code === "KeyV";
	return /^Key[A-Z]$/.test(code) || ["BracketLeft", "BracketRight", "Backslash", "Space", "Slash"].includes(code);
}

const size = (n: unknown, least: number, most: number) => Math.max(least, Math.min(most, Math.floor(Number(n)) || least));

export interface TerminalOptions {
	/** The environment shells start with (the owner's login environment). */
	env: () => Promise<NodeJS.ProcessEnv>;
	/** Where the files of the shell hooks are written (the app's own data). */
	hooks: string;
	/** The shell to run; the owner's own (`ownShell`) when not given. A shell named here (tests) reads none of the owner's startup files. */
	shell?: string[];
	/** After how long a block that runs on is said to be running (tests make it short). */
	stillRunningMs?: number;
}

/** Whether a terminal `id` is `key` itself or one of `key`'s numbered tabs (`key:<n>`). */
const matchesPrefix = (id: string, key: string) => id === key || id.startsWith(`${key}:`);

export class Terminals {
	private shells = new Map<string, Map<string, Shell>>();
	private opening = new Set<{ windowId: string; id: string }>();
	private events: TerminalEvents;
	private opts: TerminalOptions;
	constructor(events: TerminalEvents, opts: TerminalOptions) {
		this.events = events;
		this.opts = opts;
	}

	private getShell(windowId: string, id: string): Shell | undefined {
		return this.shells.get(windowId)?.get(id);
	}

	private setShell(windowId: string, id: string, shell: Shell): void {
		let bucket = this.shells.get(windowId);
		if (!bucket) this.shells.set(windowId, (bucket = new Map()));
		bucket.set(id, shell);
	}

	private deleteShell(windowId: string, id: string): void {
		const bucket = this.shells.get(windowId);
		if (!bucket) return;
		bucket.delete(id);
		if (bucket.size === 0) this.shells.delete(windowId);
	}

	/**
	 * The terminal of a conversation in a window: the one that runs, or a new one in `cwd`. What it printed so far
	 * comes back, for the page to draw before what follows.
	 */
	async open(id: string, cwd: unknown, cols: unknown, rows: unknown, windowId = ""): Promise<{ kept: string; cwd: string; fresh: boolean }> {
		if (!ID.test(id)) throw new Error("not a terminal's name");
		const have = this.getShell(windowId, id);
		if (have) {
			this.resize(id, cols, rows, windowId);
			return { kept: have.kept, cwd: have.cwd, fresh: false };
		}
		// A window or tab can close while its login shell is still returning the environment.
		const pending = { windowId, id };
		this.opening.add(pending);
		let env: Record<string, string>;
		try {
			env = shellEnv(await this.opts.env());
			if (!this.opening.has(pending)) throw new Error("The terminal closed before it could start.");
		} finally {
			this.opening.delete(pending);
		}
		const raced = this.getShell(windowId, id);
		if (raced) return { kept: raced.kept, cwd: raced.cwd, fresh: false };
		const pty = ptyModule();
		const [file, ...args] = this.opts.shell ?? ownShell(env);
		const launch = withHooks(file, args, env, this.opts.hooks, Boolean(this.opts.shell));
		const dir = startIn(cwd);
		// Without the app's open files (fds.ts): node-pty's fork on Linux keeps them, and so would whatever the owner starts in it.
		const [program, ...argv] = withoutFds([launch.file, ...launch.args]);
		const proc = pty.spawn(program, argv, { name: "xterm-256color", cols: size(cols, 2, 1000), rows: size(rows, 1, 500), cwd: dir, env: launch.env });
		const shell: Shell = { windowId, pty: proc, kept: "", cwd: dir, marks: launch.marks, shellKind: launch.shell, reader: new MarkReader(), atPrompt: false, ready: false, sawB: false, busy: false, bracketed: false, modeTail: "", pendingCpr: 0, waiting: new Set() };
		this.setShell(windowId, id, shell);
		proc.onData((data) => {
			if (this.getShell(shell.windowId, id) !== shell) return;
			shell.kept = (shell.kept + data).slice(-KEEP);
			if (shell.marks) this.follow(id, shell, data);
			this.events.data(id, data, shell.windowId);
		});
		// Said only of a shell that ended by itself: one that was closed has a successor, or nobody, to tell.
		proc.onExit(({ exitCode }) => {
			if (this.getShell(shell.windowId, id) !== shell) return;
			this.deleteShell(shell.windowId, id);
			if (shell.run?.started) this.ended(id, shell, exitCode);
			this.clearPromptTimer(shell);
			this.forget(shell);
			this.events.exit(id, exitCode, shell.windowId);
		});
		return { kept: "", cwd: dir, fresh: true };
	}

	/**
	 * A code block of an answer, run with its button: typed into the shell as a paste and then
	 * Enter, and followed until it has ended. `reports` says whether the conversation will hear how
	 * it went (a shell without the hooks says nothing). A shell busy with another command gets
	 * nothing: what was typed would go to that command.
	 */
	async run(id: string, code: unknown, windowId = ""): Promise<{ reports: boolean }> {
		const shell = this.getShell(windowId, id);
		if (!shell) throw new Error("This conversation's terminal is not open.");
		if (typeof code !== "string") throw new Error("There is nothing to run.");
		const checked = runnable(code);
		if (!checked.ok) throw new Error(checked.why);
		if (shell.marks && (shell.busy || shell.run)) throw new Error("The terminal is busy with another command. Wait for it, or stop it with Ctrl-C, and run the block again.");
		if (shell.marks && !shell.ready) {
			await new Promise<void>((resolve) => {
				const wake = () => {
					clearTimeout(timer);
					shell.waiting.delete(wake);
					resolve();
				};
				const timer = setTimeout(wake, FIRST_PROMPT_MS);
				shell.waiting.add(wake);
			});
		}
		if (this.getShell(shell.windowId, id) !== shell) throw new Error("The terminal ended before the block could run.");
		if (shell.marks && (shell.busy || shell.run)) throw new Error("The terminal is busy with another command. Wait for it, or stop it with Ctrl-C, and run the block again.");
		const text = checked.text;
		if (shell.marks) {
			const run: Run = { command: text, out: "", saidRunning: false, timers: {} };
			shell.run = run;
			run.timers.never = setTimeout(() => !run.started && shell.run === run && this.forget(shell), NEVER_STARTED_MS);
		}
		// Ctrl-U on zsh/bash cancels any pending escape/prefix key (so \x1b[200~ isn't split into literal [200~...~) and clears partial line input.
		const clear = shell.shellKind === "zsh" || shell.shellKind === "bash" ? "\x15" : "";
		shell.pty.write(clear + (shell.bracketed ? `\x1b[200~${text}\x1b[201~\r` : `${text.replace(/\n/g, "\r")}\r`));
		return { reports: shell.marks };
	}

	private clearPromptTimer(shell: Shell): void {
		if (!shell.promptTimer) return;
		clearTimeout(shell.promptTimer);
		shell.promptTimer = undefined;
	}

	private markReady(shell: Shell): void {
		this.clearPromptTimer(shell);
		shell.ready = true;
		for (const wake of shell.waiting) wake();
	}

	private forget(shell: Shell): void {
		for (const t of Object.values(shell.run?.timers ?? {})) clearTimeout(t);
		shell.run = undefined;
		for (const wake of shell.waiting) wake();
	}

	/** What the shell printed, read for its marks: prompts, commands that start and end, and the output of a block that runs. */
	private follow(id: string, shell: Shell, data: string): void {
		const scan = shell.modeTail + data;
		shell.modeTail = scan.slice(-(BRACKET_ON.length - 1));
		const onAt = scan.lastIndexOf(BRACKET_ON);
		const offAt = scan.lastIndexOf(BRACKET_OFF);
		if (onAt > offAt) shell.bracketed = true;
		else if (offAt > onAt) shell.bracketed = false;
		for (const piece of shell.reader.read(data)) {
			if (typeof piece === "string") {
				if (shell.atPrompt && !shell.busy && piece.includes("\x1b[6n")) shell.pendingCpr += piece.split("\x1b[6n").length - 1;
				if (shell.run?.started && shell.busy) shell.run.out = (shell.run.out + piece).slice(-RUN_KEEP);
				continue;
			}
			this.mark(id, shell, piece);
		}
		if (onAt > offAt && shell.sawB && !shell.busy && !shell.ready) this.markReady(shell);
	}

	private mark(id: string, shell: Shell, mark: Mark): void {
		const run = shell.run;
		if (mark.kind === "A") {
			shell.atPrompt = true;
			shell.pendingCpr = 0;
			if (shell.shellKind === "zsh" || shell.shellKind === "powershell") {
				if (!shell.ready && !shell.busy) {
					this.clearPromptTimer(shell);
					shell.promptTimer = setTimeout(() => !shell.busy && !shell.ready && this.markReady(shell), PROMPT_B_MS);
				}
			} else {
				this.markReady(shell);
			}
			return;
		}
		if (mark.kind === "B") {
			shell.atPrompt = true;
			shell.sawB = true;
			if (shell.shellKind === "zsh" && !shell.bracketed && !shell.busy) {
				this.clearPromptTimer(shell);
				shell.promptTimer = setTimeout(() => !shell.busy && !shell.ready && this.markReady(shell), BRACKET_MS);
			} else if (!shell.busy) {
				this.markReady(shell);
			}
			return;
		}
		if (mark.kind === "C") {
			shell.busy = true;
			shell.atPrompt = false;
			shell.ready = false;
			shell.sawB = false;
			shell.pendingCpr = 0;
			this.clearPromptTimer(shell);
			if (!run) return;
			// A further line of the same block (no bracketed paste): it goes on.
			clearTimeout(run.timers.settle);
			clearTimeout(run.timers.never);
			if (!run.started) {
				run.started = Date.now();
				run.timers.still = setTimeout(() => {
					if (shell.run !== run || run.saidRunning) return;
					run.saidRunning = true;
					this.events.run?.(id, { command: run.command, state: "running", seconds: (Date.now() - run.started!) / 1000, output: run.out }, shell.windowId);
				}, this.opts.stillRunningMs ?? STILL_RUNNING_MS);
			}
			return;
		}
		// D: a command has ended.
		shell.busy = false;
		shell.atPrompt = false;
		shell.ready = false;
		shell.sawB = false;
		shell.pendingCpr = 0;
		this.clearPromptTimer(shell);
		if (!run?.started) return;
		if (shell.shellKind === "zsh") run.out = run.out.replace(ZSH_PROMPT_SP, "");
		// Another integration may mark after pine's hooks, and one that says no code (a bare D) does not wipe the one known.
		if (mark.code !== undefined || run.code === undefined) run.code = mark.code;
		clearTimeout(run.timers.settle);
		run.timers.settle = setTimeout(() => shell.run === run && this.ended(id, shell, run.code), SETTLE_MS);
	}

	private ended(id: string, shell: Shell, code: number | undefined): void {
		const run = shell.run;
		if (!run?.started) return;
		this.forget(shell);
		this.events.run?.(id, { command: run.command, state: "ended", code, seconds: (Date.now() - run.started) / 1000, output: run.out }, shell.windowId);
	}

	/** What was typed, or pasted, into a terminal. */
	write(id: string, data: unknown, windowId = ""): void {
		if (typeof data !== "string" || !data) return;
		const shell = this.getShell(windowId, id);
		if (!shell) return;
		// At an idle prompt, late terminal query replies (OSC 10/11/12, CPR, DA) from precmd hooks or
		// replay would be typed into zle/readline. Leave busy shells untouched so interactive TUIs get
		// them, and let a CPR reply through when the shell itself asked `\x1b[6n` (e.g. PSReadLine).
		const text =
			shell.marks && shell.atPrompt && !shell.busy
				? data.replace(QUERY_REPLY, (m) => {
						if (shell.pendingCpr > 0 && CPR_REPLY.test(m)) {
							shell.pendingCpr--;
							return m;
						}
						return "";
					})
				: data;
		if (text) shell.pty.write(text);
	}

	resize(id: string, cols: unknown, rows: unknown, windowId = ""): void {
		const shell = this.getShell(windowId, id);
		if (!shell) return;
		try {
			shell.pty.resize(size(cols, 2, 1000), size(rows, 1, 500));
		} catch {
			// it ended a moment ago
		}
	}

	/** Running terminals in `windowId` matching `prefix` (`agent:session` or its numbered tabs). */
	list(prefix: string, windowId = ""): Array<{ id: string; cwd: string }> {
		if (!ID.test(prefix)) return [];
		const bucket = this.shells.get(windowId);
		if (!bucket) return [];
		const out: Array<{ id: string; cwd: string }> = [];
		for (const [id, shell] of bucket) if (matchesPrefix(id, prefix)) out.push({ id, cwd: shell.cwd });
		return out;
	}

	has(id: string, windowId = ""): boolean {
		const bucket = this.shells.get(windowId);
		if (!bucket) return false;
		if (bucket.has(id)) return true;
		for (const shellId of bucket.keys()) if (matchesPrefix(shellId, id)) return true;
		return false;
	}

	/** Moves running shell(s) matching `id` from one window to another without ending them (Move to New Window). */
	transfer(fromWindowId: string, toWindowId: string, id: string): boolean {
		if (fromWindowId === toWindowId) return this.has(id, fromWindowId);
		const bucket = this.shells.get(fromWindowId);
		if (!bucket) return false;
		const ids = [...bucket.keys()].filter((shellId) => matchesPrefix(shellId, id));
		if (!ids.length) return false;
		this.close(id, toWindowId);
		for (const shellId of ids) {
			const shell = this.getShell(fromWindowId, shellId);
			if (!shell) continue;
			this.deleteShell(fromWindowId, shellId);
			shell.windowId = toWindowId;
			this.setShell(toWindowId, shellId, shell);
		}
		return true;
	}

	/** Ends `id` (and any numbered tabs under `id:`), along with what they started in the foreground. */
	close(id: string, windowId = ""): void {
		for (const pending of this.opening) if (pending.windowId === windowId && matchesPrefix(pending.id, id)) this.opening.delete(pending);
		const bucket = this.shells.get(windowId);
		if (!bucket) return;
		const ids = [...bucket.keys()].filter((shellId) => matchesPrefix(shellId, id));
		for (const shellId of ids) {
			const shell = this.getShell(windowId, shellId);
			if (!shell) continue;
			this.deleteShell(windowId, shellId);
			this.clearPromptTimer(shell);
			this.forget(shell);
			try {
				shell.pty.kill();
			} catch {
				// already gone
			}
		}
	}

	/** Ends every shell owned by `windowId` without affecting any other window. */
	closeWindow(windowId: string): void {
		for (const pending of this.opening) if (pending.windowId === windowId) this.opening.delete(pending);
		const bucket = this.shells.get(windowId);
		if (!bucket) return;
		for (const id of [...bucket.keys()]) this.close(id, windowId);
	}

	closeAll(): void {
		this.opening.clear();
		for (const windowId of [...this.shells.keys()]) this.closeWindow(windowId);
	}
}
