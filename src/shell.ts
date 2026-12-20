// Foreground shell execution with file-backed output, carriage-return collapsing, middle
// truncation, and background-preserving timeout handling.
//
// Using a file (not a pipe) for stdout/stderr means a background job (`cmd &`, `nohup`, daemons)
// can inherit the descriptor without blocking the call on EOF or dying of SIGPIPE when the call
// returns. On timeout, only foreground processes in the process group are stopped so detached or
// backgrounded services keep running.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { bin } from "./security.ts";

/** Default foreground command timeout (seconds) when the caller omits `timeout`. */
export const BASH_DEFAULT_TIMEOUT_SEC = 300;

/** Character budget kept inline before middle-truncating and saving the full output to a file. */
export const BASH_MAX_OUTPUT_CHARS = 16_000;

/** Grace window (ms) after SIGINT before SIGKILLing remaining foreground processes. */
const KILL_GRACE_MS = 2_000;

/** Bit 1 of Linux `/proc/<pid>/status` `SigIgn` mask = signal 2 (`SIGINT`). */
const SIGINT_BIT = 1n << 1n;

let outputSeq = 0;

/** Keep what a terminal shows: text after the last carriage return on each line (progress bars). */
export function collapseCarriageReturns(text: string): string {
	if (!text.includes("\r")) return text;
	return text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((line) => {
			if (!line.includes("\r")) return line;
			const parts = line.split("\r");
			for (let i = parts.length - 1; i >= 0; i--) if (parts[i] !== "") return parts[i];
			return "";
		})
		.join("\n");
}

const countLines = (text: string): number => (text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0));

/**
 * Cut `text` to about `limit` characters, keeping 1/3 head and 2/3 tail on line boundaries,
 * with a middle marker pointing to `fullPath` when the full output is saved on disk.
 */
export function truncateMiddle(text: string, limit: number, fullPath?: string): { text: string; truncated: boolean } {
	if (text.length <= limit) return { text, truncated: false };
	const headBudget = Math.floor(limit / 3);
	const tailBudget = limit - headBudget;
	let headEnd = text.lastIndexOf("\n", headBudget);
	if (headEnd < headBudget / 2) headEnd = headBudget;
	else headEnd += 1;
	let tailStart = text.indexOf("\n", text.length - tailBudget);
	if (tailStart === -1 || tailStart - (text.length - tailBudget) > tailBudget / 2) tailStart = text.length - tailBudget;
	else tailStart += 1;
	const head = text.slice(0, headEnd);
	const tail = text.slice(tailStart);
	const totalLines = countLines(text);
	const firstOmitted = countLines(head) + (head.endsWith("\n") || head === "" ? 1 : 0);
	const lastOmitted = totalLines - countLines(tail) + (tail.startsWith("\n") ? 0 : text[tailStart - 1] === "\n" ? 0 : 1);
	const omittedChars = Math.max(0, tailStart - headEnd);
	const where = fullPath
		? ` Full output (${totalLines} lines): ${fullPath}. Search it with grep -n PATTERN ${fullPath}, or print a range with sed -n 'START,ENDp' ${fullPath}.`
		: "";
	const marker = `${head.endsWith("\n") ? "" : "\n"}[... ${omittedChars} chars omitted (lines ${firstOmitted}-${Math.max(firstOmitted, lastOmitted)} of ${totalLines}).${where} ...]\n`;
	return { text: head + marker + tail, truncated: true };
}

/** Human-readable elapsed duration for slow commands ("42.3s", "2m15s"). */
export function formatShellSeconds(seconds: number): string {
	return seconds < 60 ? `${seconds.toFixed(1)}s` : `${Math.floor(seconds / 60)}m${String(Math.round(seconds % 60)).padStart(2, "0")}s`;
}

function sendSignal(target: number, sig: NodeJS.Signals): boolean {
	try {
		process.kill(target, sig);
		return true;
	} catch {
		return false;
	}
}

/** PIDs in process group `pgid` (Linux: /proc; macOS/other POSIX: ps). */
function groupMembers(pgid: number): number[] {
	if (fs.existsSync("/proc/self/stat")) {
		const pids: number[] = [];
		try {
			for (const entry of fs.readdirSync("/proc")) {
				if (!/^\d+$/.test(entry)) continue;
				try {
					const stat = fs.readFileSync(`/proc/${entry}/stat`, "utf8");
					const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
					if (Number(fields[2]) === pgid) pids.push(Number(entry));
				} catch {}
			}
		} catch {}
		return pids;
	}
	const ps = spawnSync("ps", ["-A", "-o", "pid=,pgid="], { encoding: "utf8" });
	return (ps.stdout || "")
		.split("\n")
		.map((line) => line.trim().split(/\s+/).map(Number))
		.filter(([pid, group]) => group === pgid && pid > 0)
		.map(([pid]) => pid);
}

/**
 * True for processes started with `&` in a non-interactive shell: POSIX shells set `SIGINT` to
 * `SIG_IGN` on asynchronous commands, and ignored signals survive `exec`. (Linux `/proc` only.)
 */
function isBackgroundJob(pid: number): boolean {
	try {
		const status = fs.readFileSync(`/proc/${pid}/status`, "utf8");
		const mask = /SigIgn:\s*([0-9a-f]+)/i.exec(status)?.[1];
		return mask ? (BigInt(`0x${mask}`) & SIGINT_BIT) !== 0n : false;
	} catch {
		return false;
	}
}

async function waitForExit(isExited: () => boolean, ms: number): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (!isExited() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
	return isExited();
}

/**
 * Stop only the foreground command on timeout: `SIGINT` the process group (which `&` jobs ignore),
 * then `SIGKILL` any remaining non-background members and the shell itself.
 */
async function stopForeground(pgid: number, isExited: () => boolean): Promise<void> {
	sendSignal(-pgid, "SIGINT");
	if (await waitForExit(isExited, KILL_GRACE_MS)) return;
	for (const pid of groupMembers(pgid)) {
		if (pid !== pgid && !isBackgroundJob(pid)) sendSignal(pid, "SIGKILL");
	}
	if (!(await waitForExit(isExited, 300))) sendSignal(pgid, "SIGKILL");
}

function readBoundedFile(file: string): string {
	const size = fs.statSync(file).size;
	if (size <= 0) return "";
	const buf = Buffer.alloc(size);
	const fd = fs.openSync(file, "r");
	try {
		let offset = 0;
		while (offset < size) {
			const n = fs.readSync(fd, buf, offset, size - offset, offset);
			if (n <= 0) break;
			offset += n;
		}
	} finally {
		fs.closeSync(fd);
	}
	return buf.toString("utf8");
}

export interface ShellRunResult {
	exitCode: number | null;
	signal: NodeJS.Signals | null;
	timedOut: boolean;
	aborted: boolean;
	seconds: number;
	output: string;
	truncated: boolean;
	fullOutputPath?: string;
}

export interface ShellRunOptions {
	command: string;
	cwd: string;
	env: NodeJS.ProcessEnv;
	timeoutSec: number;
	outputDir: string;
	maxOutputChars?: number;
	signal?: AbortSignal;
}

/** Run a bash command on POSIX with file-backed stdout/stderr and foreground-only timeout stop. */
export async function runShellCommand(opts: ShellRunOptions): Promise<ShellRunResult> {
	if (opts.signal?.aborted) {
		return { exitCode: null, signal: null, timedOut: false, aborted: true, seconds: 0, output: "", truncated: false };
	}
	fs.mkdirSync(opts.outputDir, { recursive: true, mode: 0o700 });
	const outputFile = path.join(opts.outputDir, `cmd-${Date.now()}-${process.pid}-${++outputSeq}.log`);
	const fd = fs.openSync(outputFile, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR, 0o600);
	const started = Date.now();
	let child: ReturnType<typeof spawn>;
	try {
		child = spawn(bin("bash"), ["-c", opts.command], {
			cwd: opts.cwd,
			env: opts.env,
			detached: true,
			stdio: ["ignore", fd, fd],
		});
	} finally {
		fs.closeSync(fd);
	}
	let exited = false;
	let timedOut = false;
	let aborted = false;
	const done = new Promise<{ code: number | null; sig: NodeJS.Signals | null }>((resolve, reject) => {
		child.once("error", reject);
		child.once("exit", (code, sig) => {
			exited = true;
			resolve({ code, sig });
		});
	});
	const pgid = child.pid!;
	const timeoutMs = Math.max(1, Math.round(opts.timeoutSec * 1000));
	const timer = setTimeout(() => {
		timedOut = true;
		void stopForeground(pgid, () => exited);
	}, timeoutMs);
	const onAbort = () => {
		aborted = true;
		sendSignal(-pgid, "SIGKILL");
	};
	opts.signal?.addEventListener("abort", onAbort, { once: true });
	try {
		const { code, sig } = await done;
		const seconds = (Date.now() - started) / 1000;
		const raw = fs.existsSync(outputFile) ? readBoundedFile(outputFile) : "";
		const cleaned = collapseCarriageReturns(raw);
		const limit = opts.maxOutputChars ?? BASH_MAX_OUTPUT_CHARS;
		const shaped = truncateMiddle(cleaned, limit, outputFile);
		if (!shaped.truncated) {
			try {
				fs.unlinkSync(outputFile);
			} catch {}
		}
		return {
			exitCode: code,
			signal: sig,
			timedOut,
			aborted,
			seconds,
			output: shaped.text,
			truncated: shaped.truncated,
			fullOutputPath: shaped.truncated ? outputFile : undefined,
		};
	} finally {
		clearTimeout(timer);
		opts.signal?.removeEventListener("abort", onAbort);
	}
}
