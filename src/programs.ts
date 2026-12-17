// What an agent's commands left running: a development server, a watcher, a build that was put
// into the background. A command's shell is the leader of a process group of its own, and what it
// starts stays in that group. So the daemon notes the group of every command, per conversation,
// and a program that is still there after its command's shell has gone is one that was left
// running. Nothing here depends on what the agent says it started.
//
// A command can also be put into the background on purpose (the shell tool's `background`).
// Then the daemon starts it itself, in the sandbox of its conversation, keeps a record of it in
// pine's home and sees it end, so that its conversation can be told how. See `start`.
//
// Windows has no POSIX process groups, and Git's bash forks/execs through short-lived MSYS2
// wrappers (such as nohup) whose Windows parents exit before the child does. So on Windows a
// command's shell notes its own Windows process id and exports PINE_GROUP=<id>, and a small C#
// helper (src/programs.cs, built as /target:winexe so it never allocates a console or flashes a
// window from a detached daemon) reads processes, their PEB command lines and PINE_GROUP markers,
// listening TCP ports (GetExtendedTcpTable) and terminates trees directly through Win32 APIs.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { buildCsharp } from "./csharp.ts";
import { bin, shq } from "./security.ts";
import type { ReplyTarget } from "./types.ts";

export interface Program {
	/** The process group. What `stop` takes. */
	id: number;
	/** The command line of the program, as the system shows it. */
	command: string;
	/** How many processes belong to it. */
	processes: number;
	/** TCP ports it listens on. */
	ports: number[];
	/** How long it has been running. */
	seconds: number;
	/** A command started in the background that is still being run. Its conversation is told when it ends. */
	background?: boolean;
	/** For such a command: the file its output goes to, in the agent's own temp folder. */
	output?: string;
}

/** A command started in the background, from its start until its conversation has been told how it ended. */
export interface Background {
	/** Its process group: the id of the program, as for everything else here. */
	id: number;
	/** The name of its files: the record in pine's home and the output in the agent's folder. */
	token: string;
	/** The conversation that started it ("agent:session"), which is told when it ends. */
	conversation: string;
	agent: string;
	/** The command as the agent gave it. Shown, never run from here again. */
	command: string;
	/** Where its output goes. The agent's file: the daemon reads it only through the agent's sandbox. */
	output: string;
	/** Optional dedicated progress file path inside the agent's temp folder (`PINE_PROGRESS_FILE`). */
	progressFile?: string;
	/** Optional board task ID held by the conversation when this command started. */
	boardTask?: number;
	started: number;
	/** Where the answer of the task that started it goes. The answer about its end goes there too. */
	reply?: ReplyTarget;
	/** What the conversation had read from outside when it started the command, if anything. */
	tainted?: string;
	/** Who stopped it. The agent knows what it stopped itself, and a conversation that was reset is told nothing. */
	stopped?: "owner" | "agent" | "reset";
	/** Set when it has ended. With neither a code nor a signal, how it ended is not known (pine was not running). */
	ended?: { code?: number; signal?: string; seconds?: number };
}

/** How many commands one conversation may have in the background at a time. */
export const MAX_BACKGROUND = 8;
/** Commands that end within this time of each other are told in one message. */
const TELL_AFTER_MS = 300;
/** How often a command that an earlier daemon started is looked at. One that this daemon started says so itself. */
const LOOK_EVERY_MS = 2000;

/**
 * What starts a background command and waits for it, with the daemon's rights. It is fixed text:
 * whatever differs from one command to the next is an argument, and the agent's command is one
 * argument of the shell that runs inside the sandbox (`RUN`). When the command has ended, this
 * shell writes the exit code into pine's home, so that a daemon started later knows it too.
 * The daemon sends a blank line once both records are on disk. EOF before that cancels the launch.
 * A stop is a signal to the whole group. `trap :` lets this shell outlive it and note how the
 * command ended; for what it starts the signal has its usual meaning again.
 */
const WATCH = 'read -r || exit 1; trap : TERM; note=$1; shift; "$@" </dev/null; code=$?; echo "$code" > "$note"; exit "$code"';
/** Windows: export PINE_GROUP=<winpid> before running the command so everything it spawns stays in the group. */
const WATCH_WIN = `_pine_g=; read -r _pine_g < /proc/$$/winpid 2>/dev/null || :; export PINE_GROUP=\${_pine_g:-$$}; unset PINE_GROUP_LEADER _pine_g; ${WATCH}`;
/** Inside the sandbox, fixed as well: the output file is made there, so the system decides where it may lie. */
const RUN = 'mkdir -p "$1" && exec "$0" -c "$3" > "$1/$2" 2>&1';

/** The Windows helper source beside this file (src/programs.cs). */
export const WINDOWS_SOURCE = path.join(import.meta.dirname, "programs.cs");

/** The helper on Windows, built once from programs.cs as /target:winexe (or the one the Pine app carries). */
export function buildProgramsWindows(dir?: string, opts: { source?: string; compiler?: string } = {}): string {
	return buildCsharp(opts.source ?? WINDOWS_SOURCE, "pine-programs", "running programs", [], { dir, compiler: opts.compiler });
}

function isThere(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		// Not allowed to signal it: something is there, though it is not ours.
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

const WINDOWS = process.platform === "win32";

interface Row {
	pid: number;
	group: number;
	seconds: number;
	command: string;
	/** Windows only: the process that started it, which may have gone. */
	parent?: number;
}

/** "[[days-]hours:]minutes:seconds", as ps prints how long a process has run. */
export function elapsed(text: string): number {
	const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim());
	return m ? Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]) : 0;
}

interface Snapshot {
	rows: Row[];
	/** Windows: listening TCP ports gathered in the same helper call. */
	ports?: Map<number, number[]>;
}

/**
 * Unix: every process of this machine with its group. Undefined when ps cannot be asked.
 */
function unixProcesses(): Snapshot | undefined {
	let out = "";
	try {
		out = execFileSync(bin("ps"), ["-Ao", "pid=,pgid=,etime=,command="], { encoding: "utf8", timeout: 5000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
	} catch {
		return undefined;
	}
	const rows: Row[] = [];
	for (const line of out.split("\n")) {
		const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
		if (m) rows.push({ pid: Number(m[1]), group: Number(m[2]), seconds: elapsed(m[3]), command: m[4] });
	}
	return rows.length ? { rows } : undefined;
}

/** A path as Git's bash on Windows takes it: forward slashes. Elsewhere unchanged. */
const forShell = (p: string) => (WINDOWS ? p.replace(/\\/g, "/") : p);

/** One process reported by the Windows helper (src/programs.cs `list`). */
export interface WinRow {
	pid: number;
	parent: number;
	seconds: number;
	/** PINE_GROUP=<id> read from the process's PEB environment, or 0. */
	pineGroup: number;
	/** Whether the process's PEB environment carried PINE_GROUP_LEADER=1. */
	leader: boolean;
	command: string;
}

/** Parse the tab-separated output of `src/programs.cs list` into process rows and listening TCP ports. */
export function parseWindowsSnapshot(text: string): { rows: WinRow[]; ports: Map<number, number[]> } {
	const rows: WinRow[] = [];
	const ports = new Map<number, number[]>();
	for (const line of text.split(/\r?\n/)) {
		if (!line) continue;
		if (line.startsWith("P\t")) {
			const [, pid, parent, seconds, pineGroup, leader, ...command] = line.split("\t");
			if (/^\d+$/.test(pid ?? "")) {
				rows.push({
					pid: Number(pid),
					parent: Number(parent) || 0,
					seconds: Number(seconds) || 0,
					pineGroup: Number(pineGroup) || 0,
					leader: leader === "1",
					command: command.join("\t").trim(),
				});
			}
		} else if (line.startsWith("L\t")) {
			const [, pidStr, portStr] = line.split("\t");
			const pid = Number(pidStr);
			const port = Number(portStr);
			if (pid > 0 && port > 0) {
				const list = ports.get(pid) ?? [];
				if (!list.includes(port)) list.push(port);
				ports.set(pid, list);
			}
		}
	}
	return { rows, ports };
}

/**
 * Windows: the processes belonging to the noted groups `ids`. Matched by PINE_GROUP=<id> in their
 * PEB environment, by being a live noted leader shell (carrying PINE_GROUP_LEADER=1 or pine's shell
 * markers, so a later unrelated process reusing the PID is ignored), and by walking Windows parent
 * PIDs for descendants that cleared their environment.
 */
export function windowsGroups(procs: WinRow[], ids: Set<number>): Row[] {
	const rows: Row[] = [];
	const member = new Map<number, number>();
	for (const p of procs) {
		if (p.pineGroup > 0 && ids.has(p.pineGroup)) {
			member.set(p.pid, p.pineGroup);
			rows.push({ pid: p.pid, group: p.pineGroup, seconds: p.seconds, command: p.command, parent: p.parent });
		}
	}
	for (const p of procs) {
		if (member.has(p.pid) || !ids.has(p.pid)) continue;
		if (p.leader || p.command.includes("PINE_GROUP") || p.command.includes("pine-background")) {
			member.set(p.pid, p.pid);
			rows.push({ pid: p.pid, group: p.pid, seconds: p.seconds, command: p.command, parent: p.parent });
		}
	}
	// Descendants that cleared their environment (e.g. env -i): walk Windows parent PIDs up to a
	// matched member or a dead noted leader, guarding against PID reuse by process age.
	const byPid = new Map(procs.map((p) => [p.pid, p]));
	for (const p of procs) {
		if (member.has(p.pid)) continue;
		let at: WinRow = p;
		for (let i = 0; i < 64; i++) {
			const parentId = at.parent;
			if (!parentId || parentId === at.pid) break;
			const up = byPid.get(parentId);
			if (up && up.seconds < at.seconds) break;
			if (member.has(parentId)) {
				rows.push({ pid: p.pid, group: member.get(parentId)!, seconds: p.seconds, command: p.command, parent: p.parent });
				break;
			}
			if (!up && ids.has(parentId)) {
				rows.push({ pid: p.pid, group: parentId, seconds: p.seconds, command: p.command, parent: p.parent });
				break;
			}
			if (!up) break;
			at = up;
		}
	}
	return rows;
}

/** Give each row the nearest of `ids` it descends from. A parent younger than its child is not its parent. */
export function grouped(rows: Row[], ids: Set<number>): Row[] {
	const by = new Map(rows.map((r) => [r.pid, r]));
	for (const row of rows) {
		let at: Row = row;
		for (let i = 0; i < 64; i++) {
			if (ids.has(at.pid)) {
				row.group = at.pid;
				break;
			}
			const up = at.parent === undefined ? undefined : by.get(at.parent);
			if (!up || up.pid === at.pid || up.seconds < at.seconds) {
				if (at.parent !== undefined && ids.has(at.parent) && !(up && up.seconds < at.seconds)) row.group = at.parent;
				break;
			}
			at = up;
		}
	}
	return rows;
}

/** The TCP ports each of these processes listens on. lsof where there is one (macOS, most Linux systems), ss otherwise. (Windows gets ports from the helper in the same snapshot.) */
function listening(pids: number[]): Map<number, number[]> {
	const found = new Map<number, number[]>();
	const wanted = new Set(pids);
	const add = (pid: number, port: number) => {
		if (!wanted.has(pid) || !(port > 0)) return;
		const list = found.get(pid) ?? [];
		if (!list.includes(port)) list.push(port);
		found.set(pid, list);
	};
	if (!pids.length || WINDOWS) return found;
	const run = (program: string, args: string[]) => {
		try {
			return execFileSync(program, args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
		} catch (e) {
			// lsof ends with an error when one of the processes has nothing open; what it printed still counts.
			return String((e as { stdout?: unknown }).stdout ?? "");
		}
	};
	// Neither lies where commands usually do.
	const tool = (name: string) => ["/usr/sbin", "/usr/bin", "/sbin", "/bin", "/usr/local/bin"].map((d) => path.join(d, name)).find((f) => fs.existsSync(f));
	const lsof = tool("lsof");
	if (lsof) {
		let pid = 0;
		for (const line of run(lsof, ["-nP", "-iTCP", "-sTCP:LISTEN", "-a", "-p", pids.join(","), "-Fpn"]).split("\n")) {
			if (line.startsWith("p")) pid = Number(line.slice(1));
			else if (line.startsWith("n")) add(pid, Number(line.slice(line.lastIndexOf(":") + 1)));
		}
		return found;
	}
	const ss = tool("ss");
	for (const line of ss ? run(ss, ["-ltnpH"]).split("\n") : []) {
		// "LISTEN 0 511 *:5173 *:* users:(("node",pid=123,fd=20))": the fourth column is where it listens.
		const local = line.trim().split(/\s+/)[3] ?? "";
		const port = Number(local.slice(local.lastIndexOf(":") + 1));
		for (const m of line.matchAll(/pid=(\d+)/g)) add(Number(m[1]), port);
	}
	return found;
}

export class Programs {
	private dir: string;
	/** Background commands by token: those being run, and those that have ended and were not told yet. */
	private jobs = new Map<string, Background>();
	/** Last observed listening TCP ports for each background command, updated when `list` inspects processes. */
	private jobPorts = new Map<string, number[]>();
	/** Those of them that an earlier daemon started: this one is not their parent and has to look. */
	private adopted = new Set<string>();
	private telling = new Map<string, NodeJS.Timeout>();
	private probing = new Map<string, NodeJS.Timeout>();
	private looking?: NodeJS.Timeout;
	private closed = false;
	private count = 0;
	private helper?: string;
	private snapshotOverride?: (ids: Set<number>) => Snapshot | undefined;
	/** Called a moment after background commands of a conversation have ended: `ended` has them. */
	onEnded?: (conversation: string) => void;
	/** Called whenever a conversation's active background commands change (started, ended, stopped, or listening state changed). */
	onChange?: (conversation: string) => void;

	/** `dir` lies in pine's home, where no agent can write: an agent cannot put a group on a list. */
	constructor(dir: string, opts?: { snapshot?: (ids: Set<number>) => Snapshot | undefined }) {
		this.dir = dir;
		this.snapshotOverride = opts?.snapshot;
		// (A conversation's key has a colon in it, so no list is called "background" or "helper".)
		fs.mkdirSync(path.join(dir, "background"), { recursive: true });
	}

	private winHelper(): string | undefined {
		if (this.helper) return this.helper;
		try {
			this.helper = buildProgramsWindows(path.join(this.dir, "helper"));
			return this.helper;
		} catch {
			return undefined;
		}
	}

	private snapshot(ids: Set<number>): Snapshot | undefined {
		if (this.snapshotOverride) return this.snapshotOverride(ids);
		if (!WINDOWS) return unixProcesses();
		const helper = this.winHelper();
		if (!helper) return undefined;
		let out = "";
		try {
			out = execFileSync(helper, ["list"], { encoding: "utf8", timeout: 10_000, maxBuffer: 16 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
		} catch {
			return undefined;
		}
		const parsed = parseWindowsSnapshot(out);
		if (!parsed.rows.length) return undefined;
		return { rows: windowsGroups(parsed.rows, ids), ports: parsed.ports };
	}

	/** Environment additions for a command's shell: on Windows marks the leader shell in its PEB. */
	env(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
		return WINDOWS ? { ...base, PINE_GROUP_LEADER: "1" } : base;
	}

	private file(conversation: string): string {
		return path.join(this.dir, encodeURIComponent(conversation));
	}

	/** A background command's files in pine's home: what is known about it (json), and how it ended (exit). */
	private record(token: string, kind: "json" | "exit"): string {
		return path.join(this.dir, "background", `${token}.${kind}`);
	}

	private save(job: Background): void {
		fs.writeFileSync(this.record(job.token, "json"), JSON.stringify(job));
	}

	private drop(job: Background): void {
		this.jobs.delete(job.token);
		this.jobPorts.delete(job.token);
		this.adopted.delete(job.token);
		this.clearProbe(job.token);
		for (const kind of ["json", "exit"] as const) fs.rmSync(this.record(job.token, kind), { force: true });
	}

	private clearProbe(token: string): void {
		const timer = this.probing.get(token);
		if (!timer) return;
		clearTimeout(timer);
		this.probing.delete(token);
	}

	/** Populates `jobPorts` for running background jobs from a process snapshot so parked servers stay quiet without waiting for `list()`. */
	private inspectJobPorts(jobs: Background[], snap: Snapshot): void {
		const groups = jobs.map((job) => ({ job, rows: snap.rows.filter((r) => r.group === job.id) })).filter((g) => g.rows.length > 0);
		if (!groups.length) return;
		const ports = snap.ports ?? listening(groups.flatMap((g) => g.rows.map((r) => r.pid)));
		const changed = new Set<string>();
		for (const { job, rows } of groups) {
			const found = [...new Set(rows.flatMap((r) => ports.get(r.pid) ?? []))].sort((a, b) => a - b);
			const hadPorts = (this.jobPorts.get(job.token)?.length ?? 0) > 0;
			const hasPorts = found.length > 0;
			this.jobPorts.set(job.token, found);
			if (hasPorts) this.clearProbe(job.token);
			if (hadPorts !== hasPorts) changed.add(job.conversation);
		}
		for (const conversation of changed) this.onChange?.(conversation);
	}

	/** Briefly probes a newly started background command so a dev server that binds a port after startup goes quiet even when its tab is closed. */
	private schedulePortProbe(job: Background, delays = [2000, 6000]): void {
		this.clearProbe(job.token);
		if (this.closed || !delays.length) return;
		const [delay, ...rest] = delays;
		const timer = setTimeout(() => {
			this.probing.delete(job.token);
			if (this.closed || job.ended || job.stopped || this.jobs.get(job.token) !== job) return;
			if ((this.jobPorts.get(job.token)?.length ?? 0) > 0) return;
			const snap = this.snapshot(new Set([job.id]));
			if (snap) this.inspectJobPorts([job], snap);
			if (!(this.jobPorts.get(job.token)?.length ?? 0) && rest.length) this.schedulePortProbe(job, rest);
		}, delay);
		timer.unref?.();
		this.probing.set(job.token, timer);
	}

	/**
	 * Start a command in the background. `prefix` is the sandbox of its conversation ([] where
	 * there is none) and `dir` a folder of the agent's own for the output. The shell leads a
	 * group of its own, and the daemon notes that group itself, from what the system said when
	 * it started the shell. Returns at once.
	 */
	start(o: { conversation: string; agent: string; command: string; prefix: string[]; cwd: string; env: NodeJS.ProcessEnv; dir: string; reply?: ReplyTarget; tainted?: string; boardTask?: number }): Background {
		if (this.running(o.conversation).length >= MAX_BACKGROUND) throw new Error(`${MAX_BACKGROUND} commands of this conversation are running in the background already. Stop one with stop_program, or go on when one has ended.`);
		const token = `${Date.now().toString(36)}${(this.count++).toString(36)}`;
		const shell = bin("bash");
		const progressFile = path.join(o.dir, `${token}.progress`);
		const child = spawn(shell, ["-c", WINDOWS ? WATCH_WIN : WATCH, "pine-background", forShell(this.record(token, "exit")), ...o.prefix, shell, "-c", RUN, shell, forShell(o.dir), `${token}.log`, o.command], { cwd: o.cwd, env: { ...this.env(o.env), PINE_PROGRESS_FILE: progressFile }, detached: true, stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
		child.on("error", () => {});
		child.stdin.on("error", () => {});
		if (!child.pid) throw new Error(`the command could not be started in ${o.cwd}`);
		// The daemon does not wait for it, and it goes on when the daemon stops.
		child.unref();
		const job: Background = { id: child.pid, token, conversation: o.conversation, agent: o.agent, command: o.command, output: path.join(o.dir, `${token}.log`), progressFile, ...(o.boardTask !== undefined ? { boardTask: o.boardTask } : {}), started: Date.now(), reply: o.reply, tainted: o.tainted };
		try {
			this.save(job);
			fs.appendFileSync(this.file(o.conversation), `${child.pid} ${Math.floor(job.started / 1000)}\n`);
		} catch (e) {
			child.stdin.destroy();
			this.drop(job);
			throw e;
		}
		this.jobs.set(token, job);
		child.once("exit", (code, signal) => this.settle(job, { code: code ?? undefined, signal: signal ?? undefined, seconds: Math.round((Date.now() - job.started) / 1000) }));
		child.stdin.end("\n");
		this.onChange?.(o.conversation);
		this.schedulePortProbe(job);
		return job;
	}

	/** All background commands across all conversations that are still running and have not been stopped. */
	active(): Array<Background & { ports: number[] }> {
		return [...this.jobs.values()].filter((j) => !j.ended && !j.stopped).map((j) => ({ ...j, ports: this.jobPorts.get(j.token) ?? [] }));
	}

	/** The files that an agent's background commands which are still being run write their output or progress to. */
	outputs(agent: string): string[] {
		return [...this.jobs.values()]
			.filter((j) => j.agent === agent && !j.ended)
			.flatMap((j) => (j.progressFile ? [j.output, j.progressFile] : [j.output]));
	}

	/** The background commands of a conversation that are still being run. */
	running(conversation: string): Background[] {
		return [...this.jobs.values()].filter((j) => j.conversation === conversation && !j.ended);
	}

	/** Those that have ended and that the conversation has not been told about, in the order they were started. */
	ended(conversation: string): Background[] {
		return [...this.jobs.values()].filter((j) => j.conversation === conversation && j.ended);
	}

	/** The conversation has been told about these: they are forgotten. */
	told(jobs: Background[]): void {
		for (const job of jobs) this.drop(job);
	}

	private settle(job: Background, ended: NonNullable<Background["ended"]>): void {
		// A daemon that has stopped notes nothing more: the next one finds the exit code its shell wrote.
		if (this.closed || job.ended || this.jobs.get(job.token) !== job) return;
		this.adopted.delete(job.token);
		this.clearProbe(job.token);
		job.ended = ended;
		// What the agent stopped itself, the tool has told it. A conversation that was reset is told nothing.
		if (job.stopped === "agent" || job.stopped === "reset") {
			this.drop(job);
			this.onChange?.(job.conversation);
			return;
		}
		// Kept until the conversation has been told, also over a restart.
		this.save(job);
		fs.rmSync(this.record(job.token, "exit"), { force: true });
		this.onChange?.(job.conversation);
		this.remind(job.conversation);
	}

	/** The conversation has nothing to do any more: if commands of its own ended while it worked, it is told now. */
	nudge(conversation: string): void {
		if (this.jobs.size && this.ended(conversation).length) this.remind(conversation);
	}

	/** Tell the conversation in a moment: what else ends until then goes into the same message. */
	private remind(conversation: string): void {
		if (this.closed) return;
		clearTimeout(this.telling.get(conversation));
		const timer = setTimeout(() => {
			this.telling.delete(conversation);
			this.onEnded?.(conversation);
		}, TELL_AFTER_MS);
		timer.unref?.();
		this.telling.set(conversation, timer);
	}

	/**
	 * After a restart: take up the background commands that the daemon before this one knew. One
	 * that is still there is listed again and looked at until it ends. One that ended meanwhile
	 * is told now. A daemon calls this once, when `onEnded` is set.
	 */
	adopt(every = LOOK_EVERY_MS): void {
		let names: string[] = [];
		try {
			names = fs.readdirSync(path.join(this.dir, "background")).filter((n) => n.endsWith(".json"));
		} catch {
			// nothing was kept
		}
		const pending: Background[] = [];
		for (const name of names) {
			try {
				const job: Background = JSON.parse(fs.readFileSync(path.join(this.dir, "background", name), "utf8"));
				if (job?.token && `${job.token}.json` === name && !this.jobs.has(job.token)) pending.push(job);
			} catch {}
		}
		const ids = new Set(pending.filter((job) => !job.ended).map((job) => job.id));
		const snap = ids.size ? this.snapshot(ids) : undefined;
		const leaders = new Map(snap?.rows.map((r) => [r.pid, r]));
		for (const job of pending) {
			// The process list could not be read: whether it is still there cannot be said now. Its record stays for the next start.
			if (!job.ended && !snap) continue;
			this.jobs.set(job.token, job);
			if (job.ended) {
				this.remind(job.conversation);
				continue;
			}
			// Still the shell that was started for it: its command line names this record. A
			// process that merely has the same number is something else.
			const leader = leaders.get(job.id);
			if (leader?.group === job.id && leader.command.includes(job.token)) this.adopted.add(job.token);
			this.look(job);
		}
		if (snap && this.adopted.size) {
			const surviving = [...this.adopted].map((t) => this.jobs.get(t)).filter((j): j is Background => Boolean(j && !j.ended && !j.stopped));
			if (surviving.length) this.inspectJobPorts(surviving, snap);
		}
		if (this.adopted.size && !this.closed) {
			clearInterval(this.looking);
			this.looking = setInterval(() => {
				for (const token of [...this.adopted]) this.look(this.jobs.get(token)!);
				if (!this.adopted.size) clearInterval(this.looking);
			}, every);
			this.looking.unref?.();
		}
	}

	/** Has a command that an earlier daemon started ended? Its shell wrote the exit code before it went. */
	private look(job: Background): void {
		const there = this.adopted.has(job.token) && isThere(job.id);
		let code: number | undefined;
		let seconds: number | undefined;
		try {
			const note = this.record(job.token, "exit");
			const text = fs.readFileSync(note, "utf8").trim();
			if (/^\d+$/.test(text)) {
				code = Number(text);
				seconds = Math.max(0, Math.round((fs.statSync(note).mtimeMs - job.started) / 1000));
			}
		} catch {
			// no note: still being run, or ended by a signal that its shell did not outlive
		}
		if (code !== undefined || !there) this.settle(job, { code, seconds });
	}

	/** A conversation got another name: what it left running and what it has in the background go with it. */
	rename(from: string, to: string): void {
		try {
			fs.renameSync(this.file(from), this.file(to));
		} catch {
			// it had noted nothing
		}
		for (const job of this.jobs.values()) {
			if (job.conversation !== from) continue;
			job.conversation = to;
			this.save(job);
		}
		if (this.telling.has(from)) {
			clearTimeout(this.telling.get(from));
			this.telling.delete(from);
			this.remind(to);
		}
	}

	/** The daemon stops. What is in the background goes on, and what is known about it stays for the next start. */
	close(): void {
		this.closed = true;
		// Detached children can outlive a daemon. Their exit listeners must not retain its manager.
		this.onChange = undefined;
		this.onEnded = undefined;
		for (const timer of this.telling.values()) clearTimeout(timer);
		this.telling.clear();
		for (const timer of this.probing.values()) clearTimeout(timer);
		this.probing.clear();
		clearInterval(this.looking);
	}

	/**
	 * Shell text to put in front of a command of this conversation, before its sandbox: the
	 * shell notes its own process group and wall-clock epoch. It runs with the daemon's rights, so it is fixed text.
	 */
	note(conversation: string): string {
		if (WINDOWS) {
			// On Windows, read the shell's own Windows PID without spawning a subprocess, export
			// PINE_GROUP for its descendants, and drop PINE_GROUP_LEADER so only this shell keeps it in its PEB.
			return `_pine_g=; read -r _pine_g < /proc/$$/winpid 2>/dev/null || :; export PINE_GROUP=\${_pine_g:-$$}; unset PINE_GROUP_LEADER _pine_g; printf '%s %s\\n' "$PINE_GROUP" "$(date +%s 2>/dev/null || :)" >> ${shq(forShell(this.file(conversation)))}; `;
		}
		return `printf '%s %s\\n' "$$" "$(date +%s 2>/dev/null || :)" >> ${shq(forShell(this.file(conversation)))}; `;
	}

	private groupRecords(conversation: string): Array<{ id: number; notedAt?: number }> {
		try {
			const byId = new Map<number, number | undefined>();
			for (const line of fs.readFileSync(this.file(conversation), "utf8").split("\n")) {
				const parts = line.trim().split(/\s+/);
				const id = Number(parts[0]);
				if (!Number.isInteger(id) || id <= 1) continue;
				const ts = parts[1] ? Number(parts[1]) : undefined;
				const notedAt = ts !== undefined && Number.isInteger(ts) && ts > 0 ? ts : undefined;
				const prev = byId.get(id);
				byId.set(id, notedAt !== undefined && (prev === undefined || notedAt > prev) ? notedAt : prev);
			}
			return [...byId.entries()].map(([id, notedAt]) => ({ id, notedAt }));
		} catch {
			return [];
		}
	}

	/** What this conversation's commands left running. Groups with nothing left in them are forgotten on the way. */
	private leftRunning(conversation: string): { left: Array<{ id: number; rows: Row[]; job?: Background }>; ports?: Map<number, number[]> } {
		const groups = this.groupRecords(conversation);
		if (!groups.length) return { left: [] };
		const ids = new Set(groups.map((g) => g.id));
		const snap = this.snapshot(ids);
		// The process list could not be read: nothing can be said, and nothing is forgotten.
		if (!snap) return { left: [] };
		const byGroup = Map.groupBy(snap.rows.filter((r) => ids.has(r.group)), (r) => r.group);
		const nowSec = Math.floor(Date.now() / 1000);
		const dead = new Set<number>();
		const left: Array<{ id: number; rows: Row[]; job?: Background }> = [];
		const background = new Map(this.running(conversation).map((j) => [j.id, j]));
		for (const { id, notedAt } of groups) {
			const maxAge = notedAt !== undefined ? Math.max(15, nowSec - notedAt + 15) : undefined;
			const rows = (byGroup.get(id) ?? []).filter((r) => maxAge === undefined || r.seconds <= maxAge);
			if (!rows.length) {
				dead.add(id);
				continue;
			}
			// While the shell that leads the group is there, its command is still being run: that
			// is nothing left running, unless the command was put into the background.
			// That one is known by its shell, whose command line names the record pine keeps of it.
			const leader = rows.find((r) => r.pid === id);
			const job = background.get(id);
			if (!leader) left.push({ id, rows });
			else if (job && leader.command.includes(job.token)) left.push({ id, rows, job });
		}
		if (dead.size) {
			// Re-read before pruning so a group appended concurrently by a newly-started shell is never lost.
			const current = this.groupRecords(conversation).filter((g) => !dead.has(g.id));
			if (current.length) {
				fs.writeFileSync(this.file(conversation), `${current.map((g) => (g.notedAt !== undefined ? `${g.id} ${g.notedAt}` : `${g.id}`)).join("\n")}\n`);
			} else {
				fs.rmSync(this.file(conversation), { force: true });
			}
		}
		return { left, ports: snap.ports };
	}

	list(conversation: string): Program[] {
		const { left, ports: known } = this.leftRunning(conversation);
		const ports = known ?? listening(left.flatMap((p) => p.rows.map((r) => r.pid)));
		let portsChanged = false;
		const programs = left.map(({ id, rows, job }) => {
			// The program is what listens; failing that, what has been there longest.
			const oldest = rows.reduce((a, b) => (b.seconds > a.seconds || (b.seconds === a.seconds && b.pid < a.pid) ? b : a));
			const main = rows.find((r) => ports.get(r.pid)?.length) ?? oldest;
			const program = { id, command: main.command, processes: rows.length, ports: [...new Set(rows.flatMap((r) => ports.get(r.pid) ?? []))].sort((a, b) => a - b), seconds: oldest.seconds };
			if (job) {
				const previous = this.jobPorts.get(job.token) ?? [];
				this.jobPorts.set(job.token, program.ports);
				if (program.ports.length) this.clearProbe(job.token);
				if (previous.length !== program.ports.length || previous.some((port, i) => port !== program.ports[i])) portsChanged = true;
			}
			// A background command is named by what the agent ran, and the shell that waits for it is not counted.
			return job ? { ...program, command: job.command, processes: Math.max(1, rows.length - 1), background: true, output: job.output } : program;
		});
		if (portsChanged) this.onChange?.(conversation);
		return programs;
	}

	/**
	 * Stop one of this conversation's programs: asked first, and ended a moment later if it is still there.
	 * `by` says who stops a background command, which decides whether its conversation is told.
	 */
	stop(conversation: string, id: number, by: "owner" | "agent" | "reset" = "owner"): boolean {
		if (!this.leftRunning(conversation).left.some((p) => p.id === id)) return false;
		return this.stopGroup(conversation, id, by);
	}

	private stopGroup(conversation: string, id: number, by: "owner" | "agent" | "reset"): boolean {
		const job = this.running(conversation).find((j) => j.id === id);
		const signal = (name: NodeJS.Signals) => {
			if (WINDOWS) return this.endGroup(id);
			try {
				process.kill(-id, name);
				return true;
			} catch {
				return false;
			}
		};
		if (!signal("SIGTERM")) return false;
		if (job) {
			job.stopped = by;
			this.save(job);
			this.onChange?.(conversation);
		}
		setTimeout(() => {
			if (this.leftRunning(conversation).left.some((p) => p.id === id)) signal("SIGKILL");
		}, 2000).unref?.();
		return true;
	}

	/**
	 * Windows: end the trees of a group through the Win32 helper (no taskkill.exe console). Its
	 * leader stays where it is still there: that is the shell that waits for a background command,
	 * which notes how the command ended, as `trap :` lets it on the other systems.
	 */
	private endGroup(id: number): boolean {
		const snap = this.snapshot(new Set([id]));
		const rows = (snap?.rows ?? []).filter((r) => r.group === id);
		const pids = rows.filter((r) => r.pid !== id).map((r) => r.pid);
		if (!pids.length) return false;
		const helper = this.winHelper();
		if (!helper) return false;
		try {
			const out = execFileSync(helper, ["kill", ...pids.map(String)], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
			return out.trim() === "1";
		} catch {
			return false;
		}
	}

	/** Stop everything a conversation left running: it is being reset or removed. */
	stopAll(conversation: string): number {
		const { left: running } = this.leftRunning(conversation);
		for (const p of running) this.stopGroup(conversation, p.id, "reset");
		let changed = false;
		// Nothing is told to a conversation that is no longer what it was.
		for (const job of [...this.jobs.values()]) {
			if (job.conversation !== conversation) continue;
			if (job.ended) this.drop(job);
			else {
				if (!job.stopped) changed = true;
				job.stopped = "reset";
				this.save(job);
			}
		}
		if (changed) this.onChange?.(conversation);
		clearTimeout(this.telling.get(conversation));
		this.telling.delete(conversation);
		return running.length;
	}
}
