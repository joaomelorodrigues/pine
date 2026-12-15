// The app's way to a pine daemon: reuse the one that runs, or start one and stop it again.
//
// The app is a client of the control API and nothing else (rule 10 of pine's AGENTS.md), so it
// does not load pine's code into its own process. It asks the `pine service` command, which
// answers with one line of JSON: where the daemon listens and its token. When that command had to
// start the daemon it stays alive as the daemon, and this file keeps it as a child.
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { withoutFds } from "./fds.ts";
import { isPeerHost, LOCAL, type LocalDaemon, localHomeLabel, localHomeOf, PEER } from "../src/machines.ts";
import { connectRemote, connectWsl, RemoteError, sshHost, wslDistro } from "../../src/remote.ts";

export interface Service {
	base: string;
	token: string;
	/** "attached", "embedded daemon", "embedded daemon + claude -p": the words the terminal UI uses. */
	mode: string;
	/** This app started the daemon, and stops it when it quits. */
	started: boolean;
	home: string;
	version?: string;
	/** The ssh host of another machine whose pine this is, reached through a port forward (src/remote.ts). None for this computer's. */
	host?: string;
	/** A short name for that machine. */
	label?: string;
	/** Stops a daemon this app started (and ends the connection to another machine). `kept`: one that was to go on past the app is stopped too, as an update needs. */
	stop(kept?: boolean): Promise<void>;
	/** Resolves once when an underlying remote connection (SSH or WSL) ends by itself. */
	ended?: Promise<void>;
}

export class ServiceError extends Error {
	/** "no-home": there is no pine home yet. "no-node", "no-pine": something to install. "ssh": another machine is not reached. "failed": the daemon said why. */
	kind: "no-home" | "no-node" | "no-pine" | "ssh" | "failed";
	/** Whether the failure may pass on its own (network drop, host asleep) so the bridge retries automatically. */
	passing: boolean;
	constructor(kind: ServiceError["kind"], message: string, passing = false) {
		super(message);
		this.kind = kind;
		this.passing = passing;
	}
}

export interface Launch {
	/** The program and first arguments that run pine's command line. */
	argv: string[];
	env: NodeJS.ProcessEnv;
	/** Where it was found, in words for the settings page. */
	from: string;
}

/** A variable of an environment by its name, which Windows does not tell apart by case (Path, PATH). */
export const named = (env: NodeJS.ProcessEnv, name: string) => env[name] ?? Object.entries(env).find(([k]) => k.toUpperCase() === name)?.[1];

/**
 * How a program is started. A .cmd or .bat (npm's `pine` on Windows) runs only through cmd.exe,
 * which Node no longer does by itself: it is handed to the shell as one line, each word quoted.
 */
export function started(file: string, args: string[], platform: string = process.platform): { file: string; args: string[]; shell: boolean } {
	if (platform !== "win32" || !/\.(cmd|bat)$/i.test(file)) return { file, args, shell: false };
	// cmd.exe treats `"`, `%`, `!`, `\r`, `\n`, `\0` specially even inside double quotes; reject them instead of letting them break out.
	const quoted = (word: string) => {
		if (/[\r\n\0"%!]/.test(word)) throw new Error(`unsafe character in Windows command argument: ${word.slice(0, 80)}`);
		return `"${word}"`;
	};
	return { file: [file, ...args].map(quoted).join(" "), args: [], shell: true };
}

const MAX_RUN_BYTES = 4 * 1024 * 1024;
const ENV_MARKER_CMD = "printf '\\n__PINE_ENV__\\n'; env; printf '__PINE_END__\\n'";
const ENV_DONE = /__PINE_ENV__\r?\n[\s\S]*?__PINE_END__\r?\n/;

function killTree(child: ChildProcess, detached: boolean): void {
	// On POSIX, a detached child leads its own process group: killing -pid ends an interactive shell
	// (which ignores SIGTERM by POSIX rule) along with any subcommand it started.
	if (detached && child.pid) {
		try {
			process.kill(-child.pid, "SIGKILL");
			return;
		} catch {
			// Process group already gone; fall through to the child itself.
		}
	}
	try {
		child.kill("SIGKILL");
	} catch {
		// Already gone.
	}
}

const run = (
	file: string,
	args: string[],
	opts: { timeout?: number; env?: NodeJS.ProcessEnv; until?: RegExp; settleMs?: number } = {},
) =>
	new Promise<{ code: number; out: string }>((resolve) => {
		const how = started(file, args);
		const detached = process.platform !== "win32";
		let child: ChildProcess;
		try {
			child = spawn(how.file, how.args, {
				env: opts.env,
				// Close stdin (/dev/null) so profile prompts (oh-my-zsh, compinit, read) get EOF at once.
				// Detached on POSIX also drops any controlling tty (/dev/tty) and isolates the process group.
				stdio: ["ignore", "pipe", "ignore"],
				detached,
				shell: how.shell,
				windowsHide: true,
			});
		} catch {
			return resolve({ code: 1, out: "" });
		}
		let out = "";
		let bytes = 0;
		let settled = false;
		let grace: ReturnType<typeof setTimeout> | undefined;
		const finish = (code: number, detachPipes = false) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (grace) clearTimeout(grace);
			if (detachPipes) {
				child.stdout?.destroy();
				child.unref();
			}
			resolve({ code, out });
		};
		const timer = setTimeout(() => {
			killTree(child, detached);
			finish(1, true);
		}, opts.timeout ?? 8000);
		child.stdout?.on("error", () => {});
		child.stdout?.on("data", (d: Buffer) => {
			if (settled) return;
			if (bytes < MAX_RUN_BYTES) {
				const slice = bytes + d.length > MAX_RUN_BYTES ? d.subarray(0, MAX_RUN_BYTES - bytes) : d;
				out += slice.toString("utf8");
				bytes += slice.length;
			}
			if (!grace && opts.until?.test(out)) {
				// All expected output has arrived. Give the child a moment to exit cleanly, then resolve
				// anyway so a background helper (gitstatusd, ssh-agent) holding stdout open cannot stall boot.
				grace = setTimeout(() => finish(0, true), opts.settleMs ?? 150);
			}
		});
		child.on("error", () => finish(1));
		child.on("close", (code) => finish(code === 0 ? 0 : 1));
	});

/** The shell the owner logs in with: $SHELL, else the account's (Linux), else zsh, a Mac's own. */
function loginShell(env: NodeJS.ProcessEnv = process.env): string {
	if (env.SHELL && fs.existsSync(env.SHELL)) return env.SHELL;
	if (process.platform === "darwin") return "/bin/zsh";
	try {
		const own = os.userInfo().shell;
		if (own && fs.existsSync(own)) return own;
	} catch {
		// no entry for this user
	}
	return "/bin/sh";
}

function parseLoginEnv(out: string): NodeJS.ProcessEnv | undefined {
	const body = /__PINE_ENV__\r?\n([\s\S]*?)__PINE_END__/.exec(out)?.[1];
	if (!body) return undefined;
	const env: NodeJS.ProcessEnv = {};
	let last = "";
	for (const line of body.replace(/\r?\n$/, "").split(/\r?\n/)) {
		const at = line.indexOf("=");
		if (at > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(line.slice(0, at))) env[(last = line.slice(0, at))] = line.slice(at + 1);
		else if (last) env[last] += `\n${line}`; // a value of several lines
	}
	return env;
}

/**
 * Reads the owner's login shell environment without ever hanging on interactive prompts, ignored
 * SIGTERM, or background daemons that inherit stdout. Tries an interactive login shell first
 * (.zprofile + .zshrc / .bash_profile + .bashrc), then falls back to a non-interactive login
 * shell (-lc) if interactive startup times out or fails, and finally to `baseEnv`.
 */
export async function readLoginEnv(
	opts: { shell?: string; timeoutMs?: number; fallbackTimeoutMs?: number; baseEnv?: NodeJS.ProcessEnv } = {},
): Promise<NodeJS.ProcessEnv> {
	const base = opts.baseEnv ?? process.env;
	if (process.platform === "win32") return { ...base };
	const shell = opts.shell ?? loginShell(base);
	const probe = async (flag: "-ilc" | "-lc", timeout: number): Promise<NodeJS.ProcessEnv | undefined> => {
		// Between two marks, so that whatever a profile prints does not get in the way.
		// Without the app's open files (fds.ts): whatever the profile leaves running (ssh-agent) would hold them.
		const [file, ...args] = withoutFds([shell, flag, ENV_MARKER_CMD]);
		const { out } = await run(file, args, { timeout, env: base, until: ENV_DONE });
		return parseLoginEnv(out);
	};
	const env = (await probe("-ilc", opts.timeoutMs ?? 5000)) ?? (await probe("-lc", opts.fallbackTimeoutMs ?? 3000));
	return env ? { ...base, ...env } : { ...base };
}

let shellEnv: Promise<NodeJS.ProcessEnv> | undefined;

/**
 * The environment of the owner's login shell. An app started from the Finder has a PATH of four
 * system folders: no node from Homebrew or nvm, and none of the tools an agent's commands expect.
 * The daemon this app starts is to behave like one started in a terminal, so it gets the
 * environment a terminal would have.
 */
export function loginEnv(): Promise<NodeJS.ProcessEnv> {
	shellEnv ??= readLoginEnv();
	return shellEnv;
}

/**
 * A program on the PATH of `env`. On Windows a name without an extension is one of those PATHEXT
 * lists (`pine` is npm's pine.cmd there; the file without one beside it is for Git Bash, and
 * Windows does not run it).
 */
export function onPath(name: string, env: NodeJS.ProcessEnv, platform: string = process.platform): string | undefined {
	const exts = platform === "win32" && !path.extname(name) ? String(named(env, "PATHEXT") || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""];
	for (const dir of String(named(env, "PATH") ?? "").split(platform === "win32" ? ";" : ":")) {
		if (!dir) continue;
		for (const ext of exts) {
			const file = path.join(dir, name + ext.toLowerCase());
			try {
				if (platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
				if (fs.statSync(file).isFile()) return file;
			} catch {
				// not here
			}
		}
	}
	return undefined;
}

async function nodeVersion(file: string, env: NodeJS.ProcessEnv): Promise<number> {
	const { out } = await run(file, ["-p", "process.versions.node"], { env });
	return Number(out.trim().split(".")[0]) || 0;
}

/**
 * How to run pine's command line from here, in this order: what PINE_CLI names; the checkout this
 * app lies in (development); the copy that was packed into the app; the `pine` command of the
 * owner's shell. pine runs on Node, never on the app's own Electron: its children are started
 * with `process.execPath`, which has to be a plain Node. The pine the app carries runs on the
 * Node the app carries, so that it is the pair that was made and tried together; another pine
 * runs on the owner's Node, and on the app's only where there is no other.
 */
export async function findPine(appRoot: string, resources?: string): Promise<Launch> {
	const env = await loginEnv();
	const places = [
		...(process.env.PINE_CLI ? [{ file: process.env.PINE_CLI, from: "PINE_CLI" }] : []),
		{ file: path.join(appRoot, "..", "bin", "pine.js"), from: "this checkout" },
		...(resources ? [{ file: path.join(resources, "pine", "bin", "pine.js"), from: "the app" }] : []),
	];
	const script = places.find((p) => fs.existsSync(p.file) && (p.from !== "this checkout" || fs.existsSync(path.join(appRoot, "..", "src", "cli.ts"))));
	if (script) {
		// As nodejs.org hands it out for each system: bin/node, and node.exe at the top on Windows.
		const own = resources ? (process.platform === "win32" ? path.join(resources, "node", "node.exe") : path.join(resources, "node", "bin", "node")) : undefined;
		// The app's pine on the app's Node is taken without asking that Node its version: they were
		// packed and tried together. Asking is not harmless either. The first run of a Node that came
		// in a download waits for macOS to check it (seconds on a new, busy Mac), the question then
		// runs out of time, and the owner would be told to install a Node the app already has.
		if (script.from === "the app" && !process.env.PINE_NODE && own && fs.existsSync(own)) return { argv: [own, script.file], env, from: script.from };
		const theirs = [onPath("node", env), ...(process.platform === "win32" ? [] : ["/opt/homebrew/bin/node", "/usr/local/bin/node", path.join(os.homedir(), ".volta", "bin", "node")])];
		const candidates = [process.env.PINE_NODE, ...(script.from === "the app" ? [own, ...theirs] : [...theirs, own])].filter((x): x is string => Boolean(x && fs.existsSync(x)));
		for (const node of candidates) if ((await nodeVersion(node, env)) >= 24) return { argv: [node, script.file], env, from: script.from };
		throw new ServiceError("no-node", candidates.length ? `pine needs Node 24 or newer, and the node found on this computer (${candidates[0]}) is older. Install a current one from https://nodejs.org, then try again.` : "pine runs on Node, and no node was found on this computer. Install Node 24 or newer from https://nodejs.org, then try again.");
	}
	const pine = onPath("pine", env);
	if (pine) return { argv: [pine], env, from: pine };
	throw new ServiceError("no-pine", "pine is not installed on this computer. Install it by typing this into a terminal: npm install -g @pmndre/pine");
}

/**
 * The folder pine itself lies in, for what a UI uses of it beside the control API (the source of
 * the voice helper). Undefined when it cannot be told.
 */
export function pineRoot(launch: Launch): string | undefined {
	try {
		const script = fs.realpathSync(launch.argv[1] ?? launch.argv[0]);
		const root = path.resolve(path.dirname(script), "..");
		return fs.existsSync(path.join(root, "package.json")) ? root : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The version of the pine the app runs, as its package says: in a packed app the pine it carries,
 * whose version is the app's. Undefined when it cannot be told.
 */
export function pineVersion(launch: Launch): string | undefined {
	const root = pineRoot(launch);
	try {
		const version = root ? JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version : undefined;
		return typeof version === "string" ? version : undefined;
	} catch {
		return undefined;
	}
}

/** Run a pine command to its end and hand on what it prints, line by line. For `pine init` on a first start. */
export function runPine(launch: Launch, args: string[], onLine: (line: string) => void, extraEnv: NodeJS.ProcessEnv = {}): Promise<number> {
	return new Promise((resolve) => {
		const [file, ...rest] = withoutFds([...launch.argv, ...args]);
		const how = started(file, rest);
		const child = spawn(how.file, how.args, { env: { ...launch.env, ...extraEnv }, stdio: ["ignore", "pipe", "pipe"], shell: how.shell, windowsHide: true });
		// A partial line (or UTF-8 character) on stdout must not consume a line from stderr.
		for (const stream of [child.stdout!, child.stderr!]) {
			let buf = "";
			stream.setEncoding("utf8").on("data", (d: string) => {
				buf += d.replace(/\r/g, "\n");
				for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
					const line = buf.slice(0, i);
					buf = buf.slice(i + 1);
					if (line.trim()) onLine(line);
				}
			});
			stream.once("end", () => { if (buf.trim()) onLine(buf); });
		}
		child.on("error", (e) => (onLine(e.message), resolve(1)));
		child.on("close", (code) => resolve(code ?? 1));
	});
}

/**
 * Ask `pine service` for a daemon. It attaches to the one of this home if one runs; otherwise it
 * becomes one. `keep`: a daemon started here goes on when the app quits.
 */
export function connect(launch: Launch, opts: { home?: string; keep?: boolean; host?: string; label?: string } = {}): Promise<Service> {
	return new Promise((resolve, reject) => {
		const [file, ...args] = withoutFds([...launch.argv, "service", ...(opts.home ? ["--home", opts.home] : []), ...(opts.keep ? ["--keep"] : [])]);
		// Its stdin is the leash: when this app dies without a word, the pipe closes and the daemon stops.
		// (One that is kept gets no pipe it could still be writing into when this app is gone, but for its one line.)
		const how = started(file, args);
		const child: ChildProcess = spawn(how.file, how.args, { env: launch.env, stdio: opts.keep ? ["ignore", "pipe", "ignore"] : ["pipe", "pipe", "pipe"], detached: Boolean(opts.keep), shell: how.shell, windowsHide: true });
		let out = "";
		let err = "";
		let settled = false;
		child.stdin?.on("error", () => {});
		const fail = (e: ServiceError) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			// A broken service line leaves no Service whose stop() the app could call.
			if (child.pid && child.exitCode === null && child.signalCode === null) {
				child.stdin?.end();
				child.kill("SIGTERM");
				const hard = setTimeout(() => child.kill("SIGKILL"), 11_000).unref();
				child.once("close", () => clearTimeout(hard));
			}
			reject(e);
		};
		const timer = setTimeout(() => {
			fail(new ServiceError("failed", `pine did not start within a minute.${err.trim() ? ` It said: ${err.trim().slice(-400)}` : ""}`));
		}, 60_000);
		const invalid = () => fail(new ServiceError("failed", "Pine didn't return a valid service address and token."));
		child.stderr?.setEncoding("utf8").on("data", (d: string) => {
			if (!settled) err = (err + d).slice(-4000);
		});
		child.stdout!.setEncoding("utf8").on("data", (d: string) => {
			if (settled) return;
			const end = d.indexOf("\n");
			out += end < 0 ? d : d.slice(0, end);
			if (out.length > MAX_RUN_BYTES) return invalid();
			if (end < 0) return;
			let said: Record<string, unknown>;
			try {
				said = JSON.parse(out);
			} catch {
				return invalid();
			}
			if (typeof said?.error === "string") return fail(new ServiceError(/pine init|no pine home/i.test(said.error) ? "no-home" : "failed", said.error));
			if (typeof said?.base !== "string" || typeof said.token !== "string" || !said.token.trim()) return invalid();
			const base = URL.parse(said.base);
			if (!base || base.protocol !== "http:" || base.username || base.password || base.pathname !== "/" || base.search || base.hash) return invalid();
			settled = true;
			clearTimeout(timer);
			out = err = "";
			let gone = said.started !== true;
			const ended = new Promise<void>((done) => child.once("close", () => ((gone = true), done())));
			if (opts.keep) {
				// It goes on by itself from here: nothing of it is held any more.
				child.stdout?.destroy();
				child.unref();
			}
			resolve({
				base: said.base,
				token: said.token,
				mode: String(said.mode ?? "attached"),
				started: said.started === true,
				home: String(said.home ?? opts.home ?? ""),
				version: typeof said.version === "string" ? said.version : undefined,
				...(opts.host ? { host: opts.host } : {}),
				...(opts.label ? { label: opts.label } : {}),
				stop: async (kept?: boolean) => {
					if (gone || (opts.keep && !kept)) return;
					// Its input is the leash: closed, the daemon stops its agents and closes its database, and
					// ends within ten seconds. That works on every system: on Windows a signal is no request
					// but the end of the process, and the database would be left open. For a `--keep` daemon
					// (which has no stdin pipe), send SIGTERM right away instead of idling 11 seconds.
					let term: ReturnType<typeof setTimeout> | undefined;
					if (child.stdin) {
						child.stdin.end();
						term = setTimeout(() => child.kill("SIGTERM"), 11_000);
					} else {
						child.kill("SIGTERM");
					}
					const hard = setTimeout(() => child.kill("SIGKILL"), child.stdin ? 15_000 : 11_000);
					await ended;
					if (term) clearTimeout(term);
					clearTimeout(hard);
				},
			});
		});
		child.on("error", (e) => fail(new ServiceError("failed", `pine could not be started: ${e.message}`)));
		child.on("close", (code) => {
			if (!settled) fail(new ServiceError(/pine init|no pine home/i.test(err) ? "no-home" : "failed", err.trim().slice(-600) || `pine exited right away (exit ${code}) without giving a reason. An older pine has no "service" command, so update it with "pine update".`));
		});
	});
}

// ---- a pine on another machine ------------------------------------------------------------------

/**
 * The pine of another machine, over SSH (src/remote.ts). Its daemon answers on a port of this
 * computer that ssh forwards; a daemon `pine service` started there ends with the connection.
 * PINE_DESKTOP_SSH names a stand-in for ssh, for tests only.
 */
export async function connectSsh(host: string, env: NodeJS.ProcessEnv): Promise<Service> {
	try {
		// "wsl:<distribution>": the pine of a Linux distribution on this Windows computer (src/remote.ts).
		if (host.startsWith("wsl:")) {
			const w = await connectWsl(host.slice(4), { env, wsl: process.env.PINE_DESKTOP_WSL });
			return { base: w.base, token: w.token, mode: `in WSL (${w.label})`, started: w.started, home: `${w.label}:${w.home}`, version: w.version, host: w.host, label: w.label, stop: w.stop, ended: w.ended };
		}
		const r = await connectRemote(host, { env, ssh: process.env.PINE_DESKTOP_SSH });
		return { base: r.base, token: r.token, mode: `on ${r.label}`, started: r.started, home: `${r.label}:${r.home}`, version: r.version, host: r.host, label: r.label, stop: r.stop, ended: r.ended };
	} catch (e) {
		if (e instanceof RemoteError) throw new ServiceError(e.kind, e.message, e.passing);
		throw e;
	}
}

/** Expand a leading `~` to the account's home folder. */
export function expandHomePath(p: string): string {
	const v = p.trim();
	if (v === "~") return os.homedir();
	if (v.startsWith("~/") || v.startsWith("~\\")) return path.join(os.homedir(), v.slice(2));
	return v;
}

/** Whether two local folder paths name the same folder (case-insensitive on macOS and Windows). */
export const samePath = (a: string, b: string, platform: string = process.platform): boolean => {
	const ra = path.resolve(expandHomePath(a));
	const rb = path.resolve(expandHomePath(b));
	return platform === "darwin" || platform === "win32" ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
};

/** A local pine home folder as kept among environments (`local:<resolved-path>`), or undefined when not a valid path. */
export function localHomeHost(value: string): string | undefined {
	const raw = value.trim();
	if (!raw || /[\x00-\x1f\x7f]/.test(raw)) return undefined;
	const expanded = expandHomePath(raw);
	if (!path.isAbsolute(expanded)) return undefined;
	return `${LOCAL}${path.resolve(expanded)}`;
}

/**
 * Other pine daemons currently running on this computer, found via `pine list --json`.
 * Excludes the primary home (which is already "This Mac / computer") and daemons whose control API is not answering.
 */
export async function listLocalDaemons(launch: Launch, opts: { primaryHome?: string } = {}): Promise<LocalDaemon[]> {
	const [file, ...args] = withoutFds([...launch.argv, "list", "--json"]);
	const { code, out } = await run(file, args, { env: launch.env, timeout: 10_000 });
	if (code !== 0 || !out.trim()) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(out);
	} catch {
		return [];
	}
	if (!Array.isArray(parsed)) return [];
	const primary = opts.primaryHome ? path.resolve(expandHomePath(opts.primaryHome)) : undefined;
	const found: LocalDaemon[] = [];
	for (const item of parsed) {
		if (!item || typeof item !== "object") continue;
		const d = item as Record<string, unknown>;
		if (typeof d.home !== "string" || typeof d.pid !== "number" || !Number.isInteger(d.pid) || d.pid <= 0) continue;
		const base = typeof d.base === "string" && d.base ? d.base : undefined;
		if (d.portsKnown === true && !base) continue;
		const host = localHomeHost(d.home);
		if (!host) continue;
		const home = localHomeOf(host)!;
		if (primary && samePath(home, primary)) continue;
		const entry: LocalDaemon = {
			host,
			home,
			label: localHomeLabel(host),
			...(base ? { base } : {}),
			how: typeof d.how === "string" ? d.how : "start",
			pid: d.pid,
			age: typeof d.age === "number" && Number.isFinite(d.age) ? d.age : 0,
			app: d.app === true,
		};
		const existing = found.findIndex((x) => samePath(x.home, home));
		if (existing >= 0) {
			if (!found[existing].base && entry.base) found[existing] = entry;
		} else {
			found.push(entry);
		}
	}
	return found;
}

/** The machines the owner added (Settings > Environments), as prefs.json keeps them: each an SSH host, WSL distro, or local home, once. */
export function readHosts(raw: unknown): string[] {
	const out: string[] = [];
	if (!Array.isArray(raw)) return out;
	for (const value of raw) {
		try {
			const host = typeof value === "string" ? hostOf(value) : undefined;
			if (!host) continue;
			const dir = localHomeOf(host);
			const dup = dir ? out.some((h) => { const other = localHomeOf(h); return Boolean(other && samePath(other, dir)); }) : out.includes(host);
			if (!dup) out.push(host);
		} catch {
			// not a valid environment: not kept
		}
	}
	return out.slice(0, 20);
}

/** An environment as the app keeps it: a host for ssh, "wsl:<distribution>" for WSL, "peer:<name>" for a paired peer, or "local:<path>" for another local pine home. */
export function hostOf(value: string): string | undefined {
	const v = value.trim();
	if (v.toLowerCase().startsWith("wsl:")) {
		const d = wslDistro(v.slice(4))?.distro;
		return d ? `wsl:${d}` : undefined;
	}
	if (v.toLowerCase().startsWith(PEER)) {
		const norm = `${PEER}${v.slice(PEER.length).toLowerCase()}`;
		return isPeerHost(norm) ? norm : undefined;
	}
	if (v.toLowerCase().startsWith(LOCAL)) {
		return localHomeHost(v.slice(LOCAL.length));
	}
	return sshHost(v)?.host;
}

export { sshHost };
export type { LocalDaemon };
