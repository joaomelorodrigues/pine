// Agent Client Protocol: another vendor's agent program (Google's Antigravity, Claude Code, Gemini
// CLI, Codex, OpenCode) as the model of a pine agent, signed in with the owner's own plan.
//
// pine starts the vendor's program, unchanged, and speaks ACP with it (JSON-RPC 2.0, one message a
// line, over its stdin and stdout). To pi it is a provider like any other (`registerProvider` with a
// `streamSimple` of pine's), so a conversation on it keeps its session file, the gate, the sandbox,
// events, boards, delegation, swarms and every UI. The program runs its own loop; pine's tools reach
// it as an MCP server of pine's (the bridge, below), and each call it makes to one of them goes back
// through pi and pine's gate: the step ends at the call, pi runs the tool, the result answers it.
//
// The program's own tools are off. It is offered no file system and no terminal, every permission
// it asks for is refused, and it runs in a sandbox of its own whatever the agent's mode: its install
// folder read, its home written, nothing of pine's home, no agent's workspace (`harnessRoots`). A tool
// call of its own that pine did not cause is noted in the answer and, where it may have read
// something from outside, marks the conversation.
//
// What is installed is `<home>/acp/acp.json`, written only by the owner's hand (`pine acp`, the
// control API: src/acp-install.ts). Nothing an agent writes starts, configures or installs one.

import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pineVersion } from "./service.ts";
import { type AssistantMessage, type AssistantMessageEventStream, createAssistantMessageEventStream, getCurrentSystemMessage, getCurrentTools, getSystemMessageText, isRetryableAssistantError, type Message, type Model, type SimpleStreamOptions, type Tool, type TranscriptContext } from "@earendil-works/pi-ai";
import type { AgentConfig, PineConfig } from "./config.ts";
import { isInside, realish, type Roots, SANDBOX_BIN, sandboxArgv, sandboxKind } from "./security.ts";
import { errText, type Logger } from "./util.ts";

/** The api name pi knows pine's provider by. */
export const ACP_API = "pine-acp";
/** A provider of pi's for an ACP program is named after it: `acp-<id>`. */
export const ACP_PREFIX = "acp-";
/** The model that leaves the choice to the program. Every program has it. */
export const DEFAULT_MODEL = "default";

/** One program the owner installed, as `<home>/acp/acp.json` lists it. */
export interface AcpEntry {
	/** What the owner calls it ("Google Antigravity"). */
	name: string;
	version?: string;
	/** Where it was installed: read, never written, by its process. */
	dir: string;
	/** The program and its arguments. An absolute path. */
	command: string;
	args?: string[];
	/** Fixed values of the registry's entry, never a secret. */
	env?: Record<string, string>;
	/** SHA-256 hex digest of a locally copied binary (`pine acp add <id> --local <path>`). */
	sha256?: string;
	/** Source details for a locally copied binary (`pine acp add <id> --local <path>`). */
	local?: {
		/** Canonical path the owner copied it from. */
		from: string;
		/** macOS code signature status observed when copied (signer label, "ad-hoc", "unsigned", or "unchecked"). */
		signature?: string;
	};
	/** Its models, as it named them when it was asked last (`pine acp models`), besides `default`. */
	models?: Array<{ id: string; name?: string }>;
	/** Seconds the program waits for an MCP tool call before it gives up on it. pine answers a little before. */
	toolPatienceSec?: number;
	/** How it signs in (its `authMethods`), as it said when it was installed. */
	auth?: Array<{ id: string; name?: string; description?: string; type?: string }>;
	/** Set when the last probe could not open a session without a sign-in; cleared once one succeeds. */
	signIn?: string;
}

export interface AcpFile {
	harnesses: Record<string, AcpEntry>;
	/** Minutes without a turn after which a program is stopped. */
	idleMinutes?: number;
}

export const acpDir = (home: string) => path.join(home, "acp");
export const acpFile = (home: string) => path.join(acpDir(home), "acp.json");
/** Where a program keeps its sign-in and its own state: pine's home, outside `data/`, never read by pine. */
export const harnessHome = (home: string, id: string) => path.join(acpDir(home), id, "home");

/** What is installed. A file that does not load counts as nothing installed, and says why. */
export function readAcp(home: string, warn: (problem: string) => void = () => {}): AcpFile {
	const file = acpFile(home);
	if (!fs.existsSync(file)) return { harnesses: Object.create(null) };
	try {
		const json = JSON.parse(fs.readFileSync(file, "utf8"));
		const harnesses: Record<string, AcpEntry> = Object.create(null);
		for (const [id, e] of Object.entries<any>(json?.harnesses ?? {})) {
			const problem = entryProblem(id, e);
			if (problem) warn(`${file}: ${problem}`);
			else harnesses[id] = e;
		}
		return { harnesses, idleMinutes: typeof json.idleMinutes === "number" ? json.idleMinutes : undefined };
	} catch (e) {
		warn(`${file} does not load: ${errText(e)}`);
		return { harnesses: Object.create(null) };
	}
}

export const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;

function entryProblem(id: string, e: any): string | undefined {
	if (!ID.test(id)) return `"${id}" is not a name for an ACP program (lowercase letters, digits and dashes)`;
	if (!e || typeof e !== "object") return `"${id}" has no settings`;
	if (typeof e.command !== "string" || !path.isAbsolute(e.command)) return `"${id}": "command" has to be an absolute path`;
	if (typeof e.dir !== "string" || !path.isAbsolute(e.dir)) return `"${id}": "dir" has to be an absolute path`;
	if (e.args !== undefined && (!Array.isArray(e.args) || e.args.some((a: unknown) => typeof a !== "string"))) return `"${id}": "args" has to be a list of words`;
	return undefined;
}

export function writeAcp(home: string, file: AcpFile): void {
	fs.mkdirSync(acpDir(home), { recursive: true });
	const tmp = `${acpFile(home)}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
	fs.renameSync(tmp, acpFile(home));
}

/** The models of a program as pi lists them: `default` first, then what it named. */
export function modelsOf(entry: AcpEntry): Array<{ id: string; name: string }> {
	const seen = new Set<string>([DEFAULT_MODEL]);
	const out = [{ id: DEFAULT_MODEL, name: `${entry.name} (its own choice)` }];
	for (const m of entry.models ?? []) {
		if (typeof m?.id !== "string" || !m.id || seen.has(m.id)) continue;
		seen.add(m.id);
		out.push({ id: m.id, name: `${entry.name}: ${m.name ?? m.id}` });
	}
	return out;
}

// --- JSON-RPC over a line each -------------------------------------------------------------

/** JSON-RPC 2.0, one message a line, both ways: what ACP is on stdio. */
export class Rpc {
	private next = 1;
	private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
	private buf = "";
	closed?: Error;
	private out: NodeJS.WritableStream;
	private detach: () => void;
	private handle: (method: string, params: any) => Promise<unknown> | unknown;
	private log?: Logger;
	constructor(out: NodeJS.WritableStream, input: NodeJS.ReadableStream, handle: (method: string, params: any) => Promise<unknown> | unknown, log?: Logger) {
		this.out = out;
		this.handle = handle;
		this.log = log;
		input.setEncoding?.("utf8");
		const onData = (chunk: string) => {
			this.buf += chunk;
			for (let i = this.buf.indexOf("\n"); i >= 0; i = this.buf.indexOf("\n")) {
				const line = this.buf.slice(0, i).trim();
				this.buf = this.buf.slice(i + 1);
				if (line) this.take(line);
			}
			// A line without an end that grows without bound is no message of ACP's.
			if (this.buf.length > 64 * 1024 * 1024) this.buf = "";
		};
		this.detach = () => input.off("data", onData);
		input.on("data", onData);
	}

	private take(line: string): void {
		let msg: any;
		try {
			msg = JSON.parse(line);
		} catch {
			this.log?.debug("ACP: a line that is no JSON", line.slice(0, 200));
			return;
		}
		if (msg && typeof msg === "object" && "id" in msg && !("method" in msg)) {
			const w = this.waiting.get(msg.id);
			if (!w) return;
			this.waiting.delete(msg.id);
			if (msg.error) w.reject(Object.assign(new Error(String(msg.error.message ?? "the program refused")), { code: msg.error.code, data: msg.error.data }));
			else w.resolve(msg.result);
			return;
		}
		if (typeof msg?.method !== "string") return;
		const reply = (body: object) => {
			if (msg.id !== undefined && msg.id !== null) this.write({ jsonrpc: "2.0", id: msg.id, ...body });
		};
		Promise.resolve()
			.then(() => this.handle(msg.method, msg.params ?? {}))
			.then(
				(result) => reply({ result: result ?? null }),
				(e) => reply({ error: { code: typeof e?.code === "number" ? e.code : -32603, message: errText(e) } }),
			);
	}

	private write(msg: object): void {
		if (this.closed) return;
		this.out.write(`${JSON.stringify(msg)}\n`);
	}

	async request<T = any>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
		if (this.closed) throw this.closed;
		signal?.throwIfAborted();
		const id = this.next++;
		const { promise, resolve, reject } = Promise.withResolvers<T>();
		const abort = () => reject(signal?.reason);
		this.waiting.set(id, { resolve, reject });
		signal?.addEventListener("abort", abort, { once: true });
		try {
			this.write({ jsonrpc: "2.0", id, method, params });
			return await promise;
		} finally {
			this.waiting.delete(id);
			signal?.removeEventListener("abort", abort);
		}
	}

	notify(method: string, params: unknown): void {
		this.write({ jsonrpc: "2.0", method, params });
	}

	close(why: Error): void {
		if (this.closed) return;
		this.closed = why;
		this.detach();
		this.buf = "";
		for (const w of this.waiting.values()) w.reject(why);
		this.waiting.clear();
	}
}

/** An error ACP's way: a method the client does not have. */
const notOffered = (what: string) => Object.assign(new Error(`pine offers no ${what}`), { code: -32601 });

// --- The sandbox of a program ---------------------------------------------------------------

/**
 * What a program's process may touch: its install folder and pine's `open` read, its home written,
 * pine's home closed otherwise (configuration, secrets, data, every agent's workspace), and the
 * owner's own home closed as for any agent. The network is on: it talks to its vendor.
 */
export function harnessRoots(cfg: PineConfig, id: string, entry: AcpEntry, opts?: { ownDir?: string }): Roots {
	const own = realish(opts?.ownDir ?? harnessHome(cfg.home, id));
	const dir = realish(entry.dir);
	const home = realish(cfg.home);
	const userHome = realish(os.homedir());
	// Node itself, where it lies in a dedicated subdirectory (nvm, fnm, homebrew): a program of npm's runs on it.
	// Never expose the user's home dir, filesystem root, or pine's home if node lives in ~/bin/node or /bin/node.
	const node = realish(path.dirname(path.dirname(process.execPath)));
	const safeNode = node !== userHome && node !== home && !isInside(node, userHome) && !isInside(node, home) ? node : undefined;
	const ownedRead = [...new Set([dir, own, SANDBOX_BIN, ...(safeNode && isInside(home, safeNode) ? [safeNode] : [])])];
	const read = [...new Set([...ownedRead, ...(safeNode ? [safeNode] : [])])];
	return {
		workspace: own,
		sandboxHome: own,
		home,
		cwd: own,
		read,
		write: [own],
		ownedRead,
		ownedWrite: [own],
		shared: [],
		ownDirs: [],
		secrets: [path.join(home, ".env"), path.join(home, "auth.json"), path.join(home, "models.json"), path.join(home, "pine.json"), realish(cfg.dataDir)],
		others: Object.values(cfg.agents).map((a) => realish(a.workspace)),
		sources: [],
	};
}

/** A link inside the program's home could point to a different session or to its sign-in files. */
export function acpSessionDir(own: string, parts: string[], resolve = realish): string | undefined {
	const dir = path.join(own, ...parts);
	return dir !== own && isInside(own, dir) && resolve(dir) === dir ? dir : undefined;
}

/** Whether an ACP RPC error says the program needs a sign-in (ACP's auth_required, -32000, or matching text). */
function isAuthError(e: unknown): boolean {
	const text = errText(e);
	return (e as { code?: unknown })?.code === -32000 || /\b(auth(entication)? required|not logged in|log ?in|sign ?in)\b/i.test(text);
}

/** What a program's refusal says, and where it wants a sign-in (ACP's auth_required, -32000), the command that does it. */
function signInHint(id: string, e: unknown): string {
	const text = errText(e);
	return isAuthError(e) ? `${text}. Sign in to it in Settings > Models > Agent Client Protocol, or in a terminal: pine acp login ${id}` : text;
}

/** The mode of a system prompt the program takes for a session, as ACP's capabilities list it. */
function acpPromptMode(proc: Proc): "override" | "append" | undefined {
	const modes = proc.caps?.agentCapabilities?.sessionCapabilities?.systemPrompt?.mode;
	return modes?.override ? "override" : modes?.append ? "append" : undefined;
}

/** Whether the program takes pine's prompt after its own in `_meta.antigravity.systemPrompt.append` (Antigravity's, not ACP's). */
function antigravityPromptAppend(proc: Proc): boolean {
	return proc.caps?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true;
}

/**
 * How a program takes pine's prompt for a session: in place of its own (`override`), else after it
 * (`append`), as its capabilities list them (Antigravity's `_meta` too). Nothing where it takes none:
 * pine's prompt is then the first words of the first prompt.
 */
function promptMode(proc: Proc): "override" | "append" | undefined {
	return acpPromptMode(proc) ?? (antigravityPromptAppend(proc) ? "append" : undefined);
}

/** What a program's command is put behind: its sandbox (`harnessRoots`), with the network. Its sign-in runs behind it too. */
export function harnessArgv(cfg: PineConfig, id: string, entry: AcpEntry, opts?: { network?: boolean; ownDir?: string }): string[] {
	const network = opts?.network ?? true;
	return sandboxArgv(cfg, harnessAgent(cfg, network), harnessRoots(cfg, id, entry, { ownDir: opts?.ownDir }), "normal", network);
}

/** The agent settings the sandbox reads, for a process that is no agent's. */
function harnessAgent(cfg: PineConfig, network = true): AgentConfig {
	const any = Object.values(cfg.agents)[0];
	return { ...(any as AgentConfig), id: "_acp", sandbox: { ...(any?.sandbox as AgentConfig["sandbox"]), network, read: [], write: [], env: {}, sharedTmp: false } };
}

/** Why a program cannot run on this computer, or nothing. */
export function cannotRun(): string | undefined {
	return sandboxKind() === undefined ? "this computer has no sandbox for it (pine runs ACP programs only in one)" : undefined;
}

// --- The bridge: pine's tools as an MCP server, one address per session ----------------------

interface Held {
	id: string;
	name: string;
	args: Record<string, unknown>;
	answer(result: McpResult): void;
	timer?: NodeJS.Timeout;
	/** Answered already: with its result, with "stopped", or before its result was there (the program's patience). */
	done?: boolean;
}

type AcpBlock = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

interface McpResult {
	content: AcpBlock[];
	isError?: boolean;
}

/** Reasoning levels pi may pass through to ACP programs (`thought_level`). */
const THINKING_LEVELS: Record<string, string> = { off: "off", minimal: "minimal", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };
const EFFORT_LADDER = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** Match a reasoning level of pi's to one the program's `thought_level` option offers. */
export function pickEffort(want: string, values: string[] | undefined): string | undefined {
	if (!values?.length) return undefined;
	if (want === "off") return values.includes("off") ? "off" : values.includes("none") ? "none" : undefined;
	if (values.includes(want)) return want;
	const idx = EFFORT_LADDER.indexOf(want as (typeof EFFORT_LADDER)[number]);
	if (idx < 0) return undefined;
	if (want === "minimal") {
		for (let i = idx + 1; i < EFFORT_LADDER.length; i++) if (values.includes(EFFORT_LADDER[i])) return EFFORT_LADDER[i];
		return undefined;
	}
	for (let i = idx - 1; i >= 0; i--) if (values.includes(EFFORT_LADDER[i])) return EFFORT_LADDER[i];
	for (let i = idx + 1; i < EFFORT_LADDER.length; i++) if (values.includes(EFFORT_LADDER[i])) return EFFORT_LADDER[i];
	return undefined;
}

/** A cumulative session cost as ACP `usage_update` reports it. */
export interface AcpCost {
	amount: number;
	currency: string;
}

/** End-turn token usage from `PromptResponse.usage` (standard ACP end-turn token usage). */
export interface AcpPromptUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	reasoning?: number;
	totalTokens: number;
}

const nonNeg = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);

function costOf(raw: unknown): AcpCost | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const r = raw as Record<string, unknown>;
	const amount = nonNeg(r.amount);
	const currency = typeof r.currency === "string" && /^[A-Z]{3}$/.test(r.currency.trim().toUpperCase()) ? r.currency.trim().toUpperCase() : undefined;
	return amount !== undefined && currency ? { amount, currency } : undefined;
}

/** Parse standard ACP `PromptResponse.usage` into pi's token breakdown. */
export function promptUsageOf(raw: unknown): AcpPromptUsage | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const r = raw as Record<string, unknown>;
	const rawIn = nonNeg(r.inputTokens) ?? nonNeg(r.input_tokens);
	const rawOut = nonNeg(r.outputTokens) ?? nonNeg(r.output_tokens);
	const rawTotal = nonNeg(r.totalTokens) ?? nonNeg(r.total_tokens);
	const cacheRead = nonNeg(r.cachedReadTokens) ?? nonNeg(r.cached_read_tokens) ?? 0;
	const cacheWrite = nonNeg(r.cachedWriteTokens) ?? nonNeg(r.cached_write_tokens) ?? 0;
	const thought = nonNeg(r.thoughtTokens) ?? nonNeg(r.thought_tokens);
	if (rawIn === undefined && rawOut === undefined && rawTotal === undefined) return undefined;
	const inVal = rawIn ?? 0;
	const outVal = rawOut ?? 0;
	const t = thought ?? 0;
	// Reconcile provider conventions against totalTokens jointly: some (Gemini) include cachedReadTokens (or
	// cachedWriteTokens) inside inputTokens and exclude thoughtTokens from outputTokens, while others (Anthropic /
	// ACP RFD) report them separately and include thoughtTokens inside outputTokens.
	const outCanIncludeThought = thought === undefined || thought <= outVal;
	const canSubRead = cacheRead > 0 && cacheRead <= inVal;
	const canSubBoth = cacheWrite > 0 && cacheRead + cacheWrite <= inVal;
	let input = inVal;
	let output = thought !== undefined && thought > outVal ? outVal + t : outVal;
	if (rawTotal !== undefined) {
		if (outCanIncludeThought && inVal + cacheRead + cacheWrite + outVal === rawTotal) {
			input = inVal;
			output = outVal;
		} else if (thought !== undefined && inVal + cacheRead + cacheWrite + outVal + t === rawTotal) {
			input = inVal;
			output = outVal + t;
		} else if (outCanIncludeThought && canSubRead && inVal + cacheWrite + outVal === rawTotal) {
			input = inVal - cacheRead;
			output = outVal;
		} else if (canSubRead && thought !== undefined && inVal + cacheWrite + outVal + t === rawTotal) {
			input = inVal - cacheRead;
			output = outVal + t;
		} else if (outCanIncludeThought && canSubBoth && inVal + outVal === rawTotal) {
			input = inVal - cacheRead - cacheWrite;
			output = outVal;
		} else if (canSubBoth && thought !== undefined && inVal + outVal + t === rawTotal) {
			input = inVal - cacheRead - cacheWrite;
			output = outVal + t;
		} else if (canSubRead && inVal + output + cacheRead + cacheWrite > rawTotal) {
			input = inVal - cacheRead;
		}
	}
	const totalTokens = rawTotal ?? input + output + cacheRead + cacheWrite;
	return { input, output, cacheRead, cacheWrite, ...(thought !== undefined ? { reasoning: thought } : {}), totalTokens };
}

type Ev =
	| { t: "text"; seq: number; s: string; own?: "used" | "refused" }
	| { t: "thought"; seq: number; s: string }
	| { t: "call"; held: Held }
	| { t: "usage"; used?: number; size?: number; cost?: AcpCost | null }
	| { t: "end"; seq: number; reason: string; error?: string; usage?: AcpPromptUsage };

/** One conversation's session with a program. */
interface Sess {
	harness: string;
	proc: Proc;
	/** The program's id for it. */
	id: string;
	/** pi's id of the conversation's session. */
	pi: string;
	/** The word in its bridge's address. */
	word: string;
	/** The tools of the last request: what the bridge lists. */
	tools: Tool[];
	/** Fingerprint of the tools advertised when this session opened: a change while idle reopens the session so the program re-lists them. */
	toolsPrint: string;
	/** How many messages of the conversation the program has been given, and their roles and times. */
	seen: number;
	print: string;
	/** Normalized system prompt text last delivered to this session, or `undefined` if resumed with a stale persisted hash. */
	systemText?: string;
	/** SHA-256 fingerprint of `systemText`, persisted in `SessionNote` across restarts/idle kills. */
	systemPrint?: string;
	/** What it had been given before the prompt that runs now: a prompt that fails is sent again on pi's retry. */
	undo?: { seen: number; print: string; systemText?: string; systemPrint?: string };
	queue: Ev[];
	wake?: () => void;
	/** Calls of pine's tools the program waits for, by the id the step gave them. */
	held: Map<string, Held>;
	/** Calls answered before their result was there (the program's patience): their results go in a message. */
	released: Map<string, string>;
	/** What goes with the next prompt: results that came late, what the owner wrote while a call ran. */
	late: AcpBlock[];
	/** Prompt blocks queued while a previous prompt was still settling (cancelled or finishing after a patience release). */
	pending: AcpBlock[];
	/** Snapshot to restore if the next queued prompt fails before being heard. */
	pendingUndo?: { seen: number; print: string; systemText?: string; systemPrint?: string };
	/** The number of the last prompt sent, and whether it still runs. */
	seq: number;
	prompting: boolean;
	/** Keep watching pi's run between steps while it executes our tools. */
	unwatch?: () => void;
	/** Stop waiting for replies if the program ignores session/cancel or the session closes. */
	prompts?: AbortController;
	/** Completion promise of the active `session/prompt` RPC, used to await steering handoffs. */
	promptDone?: Promise<void>;
	/** Earlier prompt sequences superseded by a concurrent steering prompt (so their usage is still counted). */
	superseded: Set<number>;
	/** The number of a prompt a stop was sent for: what the program still says of it is dropped. */
	cancelled: number;
	/** Bounded wait for a cancelled `session/prompt` RPC to settle so a hung harness cannot deadlock the next turn. */
	cancelTimer?: NodeJS.Timeout;
	/** Tool calls of the program's own it announced, with how many of pine's had been made by then. */
	own: Map<string, { title: string; kind?: string; name?: string; bridged: number; refused?: boolean; progressedAfterRefusal?: boolean; rawInput?: unknown }>;
	bridged: number;
	model?: string;
	effort?: string;
	/** Its options (`configOptions`), by category. */
	options: Record<string, { id: string; values: string[]; current?: string }>;
	/** Context occupancy and window size as the program last reported them (`usage_update`). */
	context?: { tokens: number; window: number };
	/** Cumulative session cost as the program last reported it (`usage_update.cost`), for step deltas. */
	cost?: AcpCost;
	/** Consecutive pre-stream NOT_FOUND errors on this session; a repeat closes the session so the next retry opens fresh. */
	notFoundRetries?: number;
	/** What the conversation is, for notes and marks. */
	conv: Conversation;
}

/** A conversation as the bridge needs to know it: found by pi's session id. */
export interface Conversation {
	agent: string;
	/** "agent:session" */
	key: string;
	/** The folder its tools start in. Not the program's folder: the program cannot read it. */
	cwd: string;
	/** Whether AgentManager already delivers instruction-file updates in <pine-note>, so <project_context> is excluded from system-prompt deltas. */
	noteFiles?: boolean;
	/** Mark the conversation as having read outside content. */
	taint(reason: string): void;
}

/** One running program. Its sessions are conversations of any agent; it is stopped when idle. */
interface Proc {
	id: string;
	child: ChildProcess;
	rpc: Rpc;
	caps: any;
	sessions: Map<string, Sess>;
	idle?: NodeJS.Timeout;
	gone?: string;
}

/** A usage limit of the account a program is signed in with, as it last reported it (Claude Agent: `_claude/rateLimit`). */
export interface AcpLimit {
	/** "allowed", "allowed_warning" (close to it), "rejected" (used up). */
	status: string;
	/** Which window: "five_hour", "seven_day", "seven_day_opus" … */
	type?: string;
	/** When it resets, in milliseconds. */
	resetsAt?: number;
	/** How much of it is used, in percent. */
	used?: number;
	/** When pine heard it. */
	at: number;
}

/** What a program says about a limit, taken apart into values pine checked: never its text. */
export function limitOf(raw: unknown, now = Date.now()): AcpLimit | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const r = raw as Record<string, unknown>;
	const word = (v: unknown) => (typeof v === "string" && /^[a-z][a-z0-9_]{0,39}$/.test(v) ? v : undefined);
	const status = word(r.status);
	if (!status) return undefined;
	const resets = typeof r.resetsAt === "number" && Number.isFinite(r.resetsAt) && r.resetsAt > 0 ? (r.resetsAt < 1e12 ? r.resetsAt * 1000 : r.resetsAt) : undefined;
	const u = typeof r.utilization === "number" && Number.isFinite(r.utilization) && r.utilization >= 0 ? (r.utilization <= 1 ? r.utilization * 100 : r.utilization) : undefined;
	return { status, ...(word(r.rateLimitType) ? { type: word(r.rateLimitType) } : {}), ...(resets ? { resetsAt: resets } : {}), ...(u !== undefined ? { used: Math.min(100, Math.round(u)) } : {}), at: now };
}

/** A limit's window in words. */
export function limitName(type: string | undefined): string {
	const names: Record<string, string> = { five_hour: "5-hour limit", seven_day: "weekly limit", seven_day_opus: "weekly Opus limit", seven_day_sonnet: "weekly Sonnet limit", overage: "extra usage" };
	return type ? (names[type] ?? `${type.replace(/_/g, " ")} limit`) : "usage limit";
}

/** When a limit resets, in this computer's time: "at 23:00", "on Friday at 09:00". */
export function resetWhen(ms: number, now = Date.now()): string {
	const at = new Date(ms);
	const time = at.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
	if (at.toDateString() === new Date(now).toDateString()) return `at ${time}`;
	return `on ${at.toLocaleDateString("en-US", { weekday: "long" })}${ms - now > 6 * 86400_000 ? ` ${at.toLocaleDateString("sv-SE")}` : ""} at ${time}`;
}

/** A limit as one line for the owner: "5-hour limit: 72% used, resets at 23:00". */
export function limitLine(limit: AcpLimit, now = Date.now()): string {
	const state = limit.status === "rejected" ? "used up" : limit.used !== undefined ? `${limit.used}% used` : limit.status === "allowed_warning" ? "nearly used up" : "not reached";
	return `${limitName(limit.type)}: ${state}${limit.resetsAt ? `, resets ${resetWhen(limit.resetsAt, now)}` : ""}`;
}

/** Why a turn stopped at a limit, for the conversation. */
export function limitText(name: string, limit: AcpLimit): string {
	return `${name}'s ${limitName(limit.type)} is used up${limit.resetsAt ? `; it resets ${resetWhen(limit.resetsAt)}` : ""}. Choose another model for this agent until then, or wait.`;
}

/** Which session of a program a conversation had: taken up again after a restart where the conversation is still what it heard. */
interface SessionNote {
	session: string;
	seen: number;
	print: string;
	at: number;
	systemPrint?: string;
	model?: string;
	context?: { tokens: number; window: number };
	cost?: AcpCost;
}

/** How many conversations' notes a program keeps: the oldest go first. */
const NOTES_KEPT = 200;

const notesFile = (home: string, id: string) => path.join(acpDir(home), id, "sessions.json");

function readNotes(home: string, id: string): Record<string, SessionNote> {
	try {
		const raw = JSON.parse(fs.readFileSync(notesFile(home, id), "utf8"));
		return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
	} catch {
		return {};
	}
}

const STILL_RUNNING = "This tool is still running, and pine will not run another tool until it finishes. End your turn now without calling more tools; its result will arrive in a later message from pine.";
const BUSY_WITH_RELEASED = "Not run: another tool of yours is still running. End your turn now, and call this again after its result arrives.";

/**
 * The provider side of ACP: the programs the owner installed, as providers of pi's, their
 * processes, and the bridge that hands their calls of pine's tools to pi.
 */
export class AcpHost {
	private procs = new Map<string, Promise<Proc>>();
	private spawning = new Map<string, ChildProcess>();
	private bySess = new Map<string, Sess>();
	private byWord = new Map<string, Sess>();
	/** The tools (and harness id) of a session that is being opened, by its word: what the bridge lists before the session is there. */
	private early = new Map<string, { harness: string; tools: Sess["tools"] }>();
	/** The last usage limit each program reported, by its id. */
	private limits = new Map<string, AcpLimit>();
	/** Learned context windows by `harness:model` (`null` caches a miss), from `usage_update.size` and persisted session notes. */
	private windows = new Map<string, number | null>();
	/** Whether the last completed `end_turn` step of a pi session had only pine own-tool notice(s) and no model text. */
	private noticeOnly = new Map<string, { harness: string; name: string; afterRefusal: boolean }>();
	/** Sessions that forget is closing, by conversation: its next turn waits for the close before it takes the session up again. */
	private closing = new Map<string, Promise<void>>();
	private door?: http.Server;
	private doorPort = 0;
	private file: AcpFile = { harnesses: Object.create(null) };
	/** How long to wait for a cancelled `session/prompt` RPC to settle before releasing the session for the next prompt. */
	private cancelSettleMs = 2_000;

	private cfg: PineConfig;
	private log: Logger;
	/** The conversation of a pi session id, if it is one of pine's. */
	private find: (piSession: string) => Conversation | undefined;

	constructor(cfg: PineConfig, log: Logger, find: (piSession: string) => Conversation | undefined) {
		this.cfg = cfg;
		this.log = log;
		this.find = find;
	}

	get installed(): AcpFile {
		return this.file;
	}

	/** Read what is installed and register each program on pi's model runtime. */
	register(runtime: { registerProvider(id: string, config: any): void; unregisterProvider?(id: string): void }): void {
		const before = Object.keys(this.file.harnesses);
		this.file = readAcp(this.cfg.home, (p) => this.log.warn(p));
		for (const id of before) if (!this.file.harnesses[id]) runtime.unregisterProvider?.(ACP_PREFIX + id);
		for (const [id, entry] of Object.entries(this.file.harnesses)) {
			runtime.registerProvider(ACP_PREFIX + id, {
				name: entry.name,
				api: ACP_API,
				// Nobody's key: the program signs in itself. pi wants something here for a provider to count as ready.
				apiKey: "acp",
				baseUrl: "acp:",
				streamSimple: (model: Model<any>, context: TranscriptContext, options?: SimpleStreamOptions) => this.stream(id, model, context, options),
				models: modelsOf(entry).map((m) => ({
					id: m.id,
					name: m.name,
					api: ACP_API,
					reasoning: true,
					thinkingLevelMap: THINKING_LEVELS,
					input: ["text", "image"],
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
					// Far above any conversation: pi never compacts one. The program keeps its own context.
					contextWindow: 100_000_000,
					maxTokens: 1_000_000,
				})),
			});
		}
	}

	/** Stop every program, close the bridge. */
	async stop(): Promise<void> {
		for (const child of this.spawning.values()) this.killChild(child);
		this.spawning.clear();
		for (const p of this.procs.values()) p.then((proc) => this.kill(proc, "pine stopped")).catch(() => {});
		this.procs.clear();
		this.door?.close();
		this.door?.closeAllConnections();
		this.door = undefined;
		this.doorReady = undefined;
		this.doorPort = 0;
		this.noticeOnly.clear();
	}

	/**
	 * Forget a conversation's session: a program that can close it closes it now, keeping its resume note unless a one-off.
	 * Keep a continuing session open if the program cannot close and resume it. One-offs never need the bridge again.
	 */
	forget(piSession: string, keepNote = true): void {
		this.noticeOnly.delete(piSession);
		const s = this.bySess.get(piSession);
		const can = s?.proc.caps?.agentCapabilities?.sessionCapabilities;
		if (!s || (keepNote && (!can?.close || !can.resume))) return;
		if (keepNote) this.note(s);
		else this.unnote(s);
		const closed = this.close(s);
		this.closing.set(piSession, closed);
		void closed.finally(() => this.closing.get(piSession) === closed && this.closing.delete(piSession));
	}

	/**
	 * Ask a program what it is: how it signs in, and its models (the values of its option of category
	 * model). Both are kept in acp.json, so that pi lists the models without starting it.
	 */
	async probe(id: string): Promise<{ models: string[]; auth: string[]; signIn?: string }> {
		this.file = readAcp(this.cfg.home, (p) => this.log.warn(p));
		const proc = await this.proc(id);
		const auth = (Array.isArray(proc.caps?.authMethods) ? proc.caps.authMethods : []).filter((m: any) => typeof m?.id === "string").map((m: any) => ({ id: String(m.id), ...(typeof m.name === "string" ? { name: m.name } : {}), ...(typeof m.description === "string" ? { description: m.description.slice(0, 300) } : {}), ...(typeof m.type === "string" ? { type: m.type } : {}) }));
		let models: Array<{ id: string; name?: string }> | undefined;
		let signIn: string | undefined;
		try {
			const created: any = await proc.rpc.request("session/new", { cwd: realish(harnessHome(this.cfg.home, id)), mcpServers: [], ...PLAIN });
			const option = (Array.isArray(created?.configOptions) ? created.configOptions : []).find((o: any) => o?.category === "model");
			models = (Array.isArray(option?.options) ? option.options : []).flatMap((v: any) => (Array.isArray(v?.options) ? v.options : [v])).filter((v: any) => typeof v?.value === "string").map((v: any) => ({ id: String(v.value), ...(typeof v.name === "string" ? { name: v.name.slice(0, 80) } : {}) }));
			if (typeof created?.sessionId === "string") await this.closeRemote(proc, created.sessionId);
		} catch (e) {
			signIn = errText(e);
		} finally {
			this.idleLater(proc);
		}
		const file = readAcp(this.cfg.home);
		const entry = file.harnesses[id];
		if (entry) {
			entry.auth = auth;
			if (models) entry.models = models;
			if (signIn) entry.signIn = signIn;
			else delete entry.signIn;
			writeAcp(this.cfg.home, file);
			this.file = file;
		}
		return { models: (models ?? entry?.models ?? []).map((m) => m.id), auth: auth.map((a: any) => a.name ?? a.id), ...(signIn ? { signIn } : {}) };
	}

	/** Stop a program now: it was removed, updated or signed in again. Its sessions are gone; conversations take up again on their next turn. */
	async drop(id: string): Promise<void> {
		const starting = this.spawning.get(id);
		if (starting) {
			this.spawning.delete(id);
			this.killChild(starting);
		}
		const p = this.procs.get(id);
		this.procs.delete(id);
		const proc = await p?.catch(() => undefined);
		if (proc) this.kill(proc, "stopped by the owner");
	}

	/** The usage limit a program last reported, for the owner's list (`GET /acp`). */
	limit(id: string): AcpLimit | undefined {
		return this.limits.get(id);
	}

	/** Context occupancy and window size as the conversation's ACP session last reported them (`usage_update`). */
	context(piSession: string): { tokens: number; window: number } | undefined {
		return this.bySess.get(piSession)?.context;
	}

	/** Currency of the conversation's ACP session cost, when the program reported one (`usage_update.cost`). */
	currency(piSession: string): string | undefined {
		return this.bySess.get(piSession)?.cost?.currency;
	}

	/** Which programs run now, for the owner's overview. */
	running(): string[] {
		return [...this.procs.keys()];
	}

	/** Read-only folders inside an ACP program's home that this conversation may read (e.g. Antigravity's spilled large tool outputs and lazy pine MCP schemas). */
	readableDirs(piSessionId: string): string[] {
		const sess = this.bySess.get(piSessionId);
		if (!sess) return [];
		if (!/^[A-Za-z0-9._-]+$/.test(sess.id) || sess.id === "." || sess.id === "..") return [];
		if (sess.harness.startsWith("antigravity")) {
			const own = realish(harnessHome(this.cfg.home, sess.harness));
			// Native Antigravity CLI defaults its app-data dir to `.gemini/antigravity-cli/` when `--app-data-dir` is omitted.
			return [...new Set([sess.harness, "antigravity-cli"])]
				.flatMap((dir) => [
					acpSessionDir(own, [".gemini", dir, "brain", sess.id, ".system_generated"]),
					acpSessionDir(own, [".gemini", dir, "mcp", "pine"]),
				])
				.filter((dir) => dir !== undefined);
		}
		return [];
	}

	// --- A step of pi's loop ---

	private stream(id: string, model: Model<any>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream {
		const out = createAssistantMessageEventStream();
		const msg: AssistantMessage = {
			role: "assistant",
			content: [],
			api: ACP_API,
			provider: model.provider,
			model: model.id,
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "stop",
			timestamp: Date.now(),
		} as AssistantMessage;
		const fail = (reason: "error" | "aborted", text: string) => {
			this.log.debug(`ACP ${id}: the step ended (${reason}): ${text}`);
			msg.stopReason = reason;
			msg.errorMessage = text;
			out.push({ type: "error", reason, error: { ...msg } });
			out.end({ ...msg });
		};
		(async () => {
			options?.signal?.throwIfAborted();
			const why = cannotRun();
			if (why) return fail("error", `${this.nameOf(id)} cannot run: ${why}.`);
			const conv = options?.sessionId ? this.find(options.sessionId) : undefined;
			if (!conv || !options?.sessionId) return await this.once(id, model, context, options, msg, out);
			const msgs = nonSystem(context.messages);
			const sess = await this.sessionFor(id, conv, options.sessionId, model, context, msgs, options);
			try {
				await this.step(sess, context, msgs, options, msg, out);
			} finally {
				if (msg.stopReason !== "toolUse") sess.unwatch?.();
			}
		})().catch((e) => {
			if (!options?.signal?.aborted && isAuthError(e)) this.recordSignIn(id, errText(e));
			fail(options?.signal?.aborted ? "aborted" : "error", `${this.nameOf(id)}: ${signInHint(id, e)}`);
		});
		return out;
	}

	/** Keep `acp.json`'s persisted `signIn` state in step with live session outcomes without writing when unchanged. */
	private recordSignIn(id: string, reason: string | undefined): void {
		if (this.file.harnesses[id]?.signIn === reason) return;
		const file = readAcp(this.cfg.home);
		const entry = file.harnesses[id];
		if (!entry) return;
		if (reason) entry.signIn = reason;
		else delete entry.signIn;
		writeAcp(this.cfg.home, file);
		this.file = file;
	}

	private nameOf(id: string): string {
		return this.file.harnesses[id]?.name ?? id;
	}

	/** A request without a conversation (a summary, the judge of a goal): a session of its own, no tools, one prompt, closed after. */
	private async once(id: string, model: Model<any>, context: TranscriptContext, options: SimpleStreamOptions | undefined, msg: AssistantMessage, out: AssistantMessageEventStream): Promise<void> {
		const proc = await this.proc(id);
		const created = await proc.rpc.request("session/new", { cwd: realish(harnessHome(this.cfg.home, id)), mcpServers: [], ...this.openParams(proc, context, false) }, options?.signal);
		const sess = this.newSess(id, proc, created, "", { agent: "", key: "", cwd: "", taint: () => {} });
		try {
			await this.choose(sess, model, options);
			options?.signal?.throwIfAborted();
			const blocks = this.blocks(proc, [...this.systemFallback(proc, context, true, false), { type: "text", text: transcript(nonSystem(context.messages)) }]);
			this.prompt(sess, blocks);
			await this.consume(sess, options, msg, out);
		} finally {
			this.close(sess);
		}
	}

	/** The conversation's session: the one it has, or a new one that is handed the conversation so far. */
	private async sessionFor(id: string, conv: Conversation, pi: string, model: Model<any>, context: TranscriptContext, msgs: Message[], options?: SimpleStreamOptions): Promise<Sess> {
		const tools = await resolveToolDeclarations(getCurrentTools(context.messages), options?.onPayload, model, (err) =>
			this.log.warn(`ACP ${id}: onPayload failed while resolving tool schemas for ${conv.key}: ${err instanceof Error ? err.message : String(err)}`),
		);
		const toolsKey = toolsPrint(tools);
		let sess = this.bySess.get(pi);
		let resumeNote: SessionNote | undefined;
		let carryReleased: Map<string, string> | undefined;
		let carrySystemText: string | undefined;
		if (sess) {
			const rewound = sess.harness !== id || sess.proc.gone || printOf(msgs.slice(0, sess.seen)) !== sess.print;
			const settled = !sess.prompting && !sess.held.size && !sess.pending.length && !sess.late.length;
			const toolsChanged = !rewound && settled && sess.toolsPrint !== toolsKey;
			if (toolsChanged) {
				// The declared tool set changed (e.g. a slow MCP server finished connecting or a server was added/removed).
				// The bridge is POST-only with listChanged: false, so the program only re-reads tools/list when a session opens or resumes.
				this.log.info(`ACP ${id}: tool list changed for ${conv.key}; reopening session so the program re-lists tools`);
				this.note(sess);
				resumeNote = {
					session: sess.id,
					seen: sess.seen,
					print: sess.print,
					at: Date.now(),
					model: this.modelOf(sess),
					...(sess.systemPrint ? { systemPrint: sess.systemPrint } : {}),
					...(sess.context ? { context: sess.context } : {}),
					...(sess.cost ? { cost: sess.cost } : {}),
				};
				if (sess.released.size) carryReleased = new Map(sess.released);
				carrySystemText = sess.systemText;
				await this.close(sess);
				sess = undefined;
			} else if (rewound && (!sess.prompting || sess.cancelled === sess.seq || sess.harness !== id || sess.proc.gone)) {
				// Another program, or a conversation that was taken back or branched since (undo, a branch, a move): a session that knew something else is closed.
				await this.close(sess);
				sess = undefined;
			}
		}
		let resumed: SessionNote | undefined;
		if (!sess) {
			// A program may answer a resume before an earlier close of the same session (it handles requests side by side).
			await this.closing.get(pi);
			options?.signal?.throwIfAborted();
			const proc = await this.proc(id);
			options?.signal?.throwIfAborted();
			const word = crypto.randomBytes(18).toString("base64url");
			// A program may connect to the bridge while it opens the session (Claude Code does, and lists the tools then):
			// the door knows the word and the tools before session/new returns.
			this.early.set(word, { harness: id, tools });
			// Its own home, not the conversation's folder: its sandbox closes that, and a program that checks its folder (Claude Code)
			// refuses one it cannot read. pine's tools work in the conversation's folder, and the note before each message names it.
			let created: any;
			try {
				const open = { cwd: this.sessionCwd(id, pi), mcpServers: [await this.bridgeFor(proc, word)], ...this.openParams(proc, context) };
				// The session it had before a restart (or before the program was stopped when idle, or reopened for a tool-list change),
				// where the conversation is still what that session heard: the program keeps what its tools returned, which a retelling leaves out.
				const note = resumeNote ?? readNotes(this.cfg.home, id)[pi];
				if (note && proc.caps?.agentCapabilities?.sessionCapabilities?.resume && note.seen <= msgs.length && printOf(msgs.slice(0, note.seen)) === note.print) {
					try {
						created = { ...(await proc.rpc.request("session/resume", { sessionId: note.session, ...open }, options?.signal)), sessionId: note.session };
						resumed = note;
					} catch (e) {
						options?.signal?.throwIfAborted();
						this.log.info(`ACP ${id}: could not take up the session of ${conv.key} again (${errText(e)}); it is told the conversation anew`);
					}
				}
				created ??= await proc.rpc.request("session/new", open, options?.signal);
			} finally {
				this.early.delete(word);
			}
			sess = this.newSess(id, proc, created, pi, conv);
			const sysNow = systemKey(systemText(context.messages), Boolean(conv.noteFiles));
			const sysPrintNow = hashText(sysNow);
			if (resumed && !promptMode(proc)) {
				if (carrySystemText !== undefined) {
					sess.systemText = carrySystemText;
					sess.systemPrint = hashText(carrySystemText);
				} else if (resumed.systemPrint !== undefined && resumed.systemPrint !== sysPrintNow) {
					sess.systemText = undefined;
					sess.systemPrint = resumed.systemPrint;
				} else {
					sess.systemText = sysNow;
					sess.systemPrint = sysPrintNow;
				}
			} else {
				sess.systemText = sysNow;
				sess.systemPrint = sysPrintNow;
			}
			if (resumed) {
				sess.seen = resumed.seen;
				sess.print = resumed.print;
				if (resumed.cost) sess.cost = resumed.cost;
				if (carryReleased) for (const [k, v] of carryReleased) sess.released.set(k, v);
			}
			sess.word = word;
			sess.toolsPrint = toolsKey;
			this.byWord.set(word, sess);
			this.bySess.set(pi, sess);
		}
		sess.conv = conv;
		sess.tools = tools;
		await this.choose(sess, model, options);
		// Only restore a resumed session's context window when it belongs to the active target model.
		if (resumed?.context && (model.id === DEFAULT_MODEL || resumed.model === model.id)) sess.context = resumed.context;
		return sess;
	}

	private newSess(harness: string, proc: Proc, created: any, pi: string, conv: Conversation): Sess {
		this.recordSignIn(harness, undefined);
		if (typeof created?.sessionId !== "string") throw new Error("the program opened no session");
		const sess: Sess = { harness, proc, id: created.sessionId, pi, word: "", tools: [], toolsPrint: "", seen: 0, print: printOf([]), systemText: "", queue: [], held: new Map(), released: new Map(), late: [], pending: [], seq: 0, prompting: false, superseded: new Set(), cancelled: 0, own: new Map(), bridged: 0, options: {}, conv };
		this.takeOptions(sess, created?.configOptions);
		proc.sessions.set(sess.id, sess);
		clearTimeout(proc.idle);
		return sess;
	}

	private takeOptions(sess: Sess, options: unknown): void {
		if (!Array.isArray(options) || !options.length) return;
		const next: Sess["options"] = {};
		for (const o of options) {
			if (typeof o?.id !== "string") continue;
			const category = typeof o?.category === "string" ? o.category : o.id === "thought_level" || o.id === "thinking_level" || o.id === "reasoning_effort" ? "thought_level" : undefined;
			if (!category) continue;
			const values = (Array.isArray(o.options) ? o.options : []).flatMap((v: any) => (typeof v?.value === "string" ? [v.value] : Array.isArray(v?.options) ? v.options.map((w: any) => w?.value).filter((w: unknown) => typeof w === "string") : []));
			next[category] = { id: o.id, values, ...(typeof o.currentValue === "string" ? { current: o.currentValue } : {}) };
		}
		if (Object.keys(next).length) sess.options = next;
	}

	/** The model, and the reasoning level where the program has one, as its options name them. */
	private async choose(sess: Sess, model: Model<any>, options?: SimpleStreamOptions): Promise<void> {
		const set = async (category: string, value: string) => {
			const o = sess.options[category];
			if (!o || !o.values.includes(value)) return false;
			try {
				const r = await sess.proc.rpc.request("session/set_config_option", { sessionId: sess.id, configId: o.id, value }, options?.signal);
				this.takeOptions(sess, r?.configOptions);
				return true;
			} catch (e) {
				if (!options?.signal?.aborted) this.log.warn(`ACP ${sess.harness}: could not set ${category} to ${value}`, errText(e));
				return false;
			}
		};
		const prev = this.modelOf(sess);
		if (model.id !== DEFAULT_MODEL && sess.model !== model.id && (await set("model", model.id))) {
			sess.model = model.id;
			sess.effort = undefined;
			if (prev !== model.id) sess.context = undefined;
		}
		const want = options?.reasoning ?? "off";
		const opt = sess.options.thought_level;
		const picked = pickEffort(want, opt?.values);
		if (picked && sess.effort !== picked) {
			if (sess.effort === undefined && opt?.current === picked) sess.effort = picked;
			else if (await set("thought_level", picked)) sess.effort = picked;
		}
	}

	/** What opens a session: `PLAIN`, and pine's prompt where the program takes one (ACP's `systemPrompt` first, else Antigravity's `_meta`). */
	private openParams(proc: Proc, context: TranscriptContext, hasTools = true): { systemPrompt?: { mode: string; content: Array<{ type: "text"; text: string }> }; _meta: Record<string, unknown> } {
		const text = systemText(context.messages);
		const mode = promptMode(proc);
		if (!text || !mode) return { ...PLAIN };
		if (acpPromptMode(proc)) return { systemPrompt: { mode, content: [{ type: "text", text }] }, ...PLAIN };
		// Native Antigravity CLI ignores `_meta.antigravity.enabledTools: []` and keeps its own built-in tools
		// declared alongside `mcp_pine_*`. Tell the model directly to use only pine's tools (or none in toolless
		// helper runs) so it does not waste turns calling built-ins blocked by our PreToolUse hook.
		const suffix = hasTools ? ANTIGRAVITY_TOOLS_ONLY : NO_TOOLS;
		// A deep merge: a plain spread would drop PLAIN's own-tools lockdown beside the prompt.
		return { _meta: { ...PLAIN._meta, antigravity: { ...PLAIN._meta.antigravity, systemPrompt: { append: `${text}\n\n${suffix}` } } } };
	}

	/** pine's prompt as the first words of the first prompt, where the program takes none for a session. */
	private systemFallback(proc: Proc, context: TranscriptContext, first: boolean, hasTools = true): AcpBlock[] {
		if (!first || promptMode(proc)) return [];
		const text = systemText(context.messages);
		if (!text) return [];
		const only = isNativeAntigravityCli(proc.id, this.file.harnesses[proc.id]) ? ANTIGRAVITY_TOOLS_ONLY : proc.id === "cursor" ? CURSOR_TOOLS_ONLY : undefined;
		const extra = only ? `\n\n${hasTools ? only : NO_TOOLS}` : "";
		return [{ type: "text", text: `<instructions from the owner of this session>\n${text}${extra}\n</instructions from the owner of this session>` }];
	}

	/** Consume whether the last completed step of a pi session contained only pine's own-tool notice(s) and no model text. */
	takeNoticeOnly(piSession: string | undefined): { harness: string; name: string; afterRefusal: boolean } | undefined {
		if (!piSession) return undefined;
		const v = this.noticeOnly.get(piSession);
		if (v) this.noticeOnly.delete(piSession);
		return v;
	}

	/** One step: hand the program what is new since the last one, and pass on what it says until it calls a tool or ends its turn. */
	private async step(sess: Sess, context: TranscriptContext, msgs: Message[], options: SimpleStreamOptions | undefined, msg: AssistantMessage, out: AssistantMessageEventStream): Promise<void> {
		if (sess.pi) this.noticeOnly.delete(sess.pi);
		const signal = options?.signal;
		if (signal?.aborted) {
			this.cancel(sess);
			msg.stopReason = "aborted";
			msg.errorMessage = "Request was aborted";
			out.push({ type: "error", reason: "aborted", error: { ...msg } });
			out.end({ ...msg });
			return;
		}
		// pi's stop also holds between steps while it runs a tool. Never let an old run cancel a later one.
		sess.unwatch?.();
		if (signal) {
			const stop = () => this.cancel(sess);
			signal.addEventListener("abort", stop, { once: true });
			sess.unwatch = () => {
				signal.removeEventListener("abort", stop);
				sess.unwatch = undefined;
			};
		}
		const first = sess.seen === 0;
		const fresh = freshSlice(msgs, sess.seen);
		const results = new Map<string, McpResult>();
		const words: AcpBlock[] = [];
		for (const m of fresh) {
			if (m.role === "toolResult") results.set(m.toolCallId, resultOf(m));
			else if (m.role === "user") words.push(...userBlocks(m));
		}
		// The results the program waits for answer its calls. What else came is said along with them.
		const hadHeld = sess.held.size > 0;
		if (hadHeld) {
			const held = [...sess.held.values()];
			const planned = planHeldAnswers(
				held.map((h) => {
					const result = results.get(h.id) ?? { content: [{ type: "text" as const, text: "This call got no result." }], isError: true };
					results.delete(h.id);
					return { name: h.name, result };
				}),
				words,
				{ supportsImages: sess.proc.caps?.agentCapabilities?.promptCapabilities?.image === true, steerImages: this.shouldSteerMcpImages(sess) },
			);
			words.length = 0;
			if (planned.steerBlocks.length) {
				// Antigravity offloads MCP tool-result images to `.system_generated/steps/<N>/media_%d.<ext>` where
				// its disabled built-in `view_file` cannot read them, while images in `session/prompt` pass straight
				// to the model. Send a concurrent steering prompt BEFORE releasing the held MCP call(s) and wait
				// briefly for the previous prompt to hand off its lease so the images are queued before inference.
				const prevSeq = sess.seq;
				const prevDone = sess.promptDone;
				sess.superseded.add(prevSeq);
				this.prompt(sess, this.blocks(sess.proc, planned.steerBlocks));
				if (prevDone) await waitBrief(prevDone, 250, options?.signal);
			}
			if (!options?.signal?.aborted) {
				held.forEach((h, i) => this.answer(sess, h, planned.answers[i]));
			}
		}
		// Results of calls that were answered already (the program's patience) go in a message of pine's.
		for (const [callId, r] of results) {
			const name = sess.released.get(callId);
			if (!name) continue;
			sess.released.delete(callId);
			results.delete(callId);
			sess.late.push(...prefixBlocks(`[pine] The result of your earlier call of ${name} (${r.isError ? "it failed" : "it is done"}):`, r.content));
		}
		this.log.debug(`ACP ${sess.harness}: a step of ${sess.conv.key}: ${fresh.map((m) => m.role).join(", ") || "nothing new"}; ${sess.held.size} held, ${sess.prompting ? "prompting" : "idle"}`);
		const before = first ? msgs.slice(0, Math.max(0, msgs.length - fresh.length)) : [];
		const undo = { seen: sess.seen, print: sess.print, systemText: sess.systemText, systemPrint: sess.systemPrint };
		const sysNow = systemKey(systemText(context.messages), Boolean(sess.conv.noteFiles));
		const sysUpdate = !first && !sess.held.size ? systemDelta(sess.systemText, sysNow) : undefined;
		if (!sess.held.size) {
			sess.systemText = sysNow;
			sess.systemPrint = hashText(sysNow);
		}
		// Learn the target model's window from sessions.json before this.note(sess) overwrites this session's entry.
		const budget = before.length ? replayChars(this.knownWindow(sess.harness, this.modelOf(sess))) : undefined;
		sess.seen = msgs.length;
		sess.print = printOf(msgs);
		this.note(sess);
		const extraBlocks = (): AcpBlock[] => {
			const blocks: AcpBlock[] = [...this.systemFallback(sess.proc, context, first)];
			if (sysUpdate) blocks.push({ type: "text", text: sysUpdate });
			if (before.length) {
				const canRecall = sess.tools.some((t) => t.name === "read_conversation" || t.name === "pine_conversations");
				const sep = sess.conv.key.indexOf(":");
				const recall = canRecall && sep >= 0 ? sess.conv.key.slice(sep + 1) : undefined;
				blocks.push({ type: "text", text: `[pine] You are taking up a conversation that began before this session. What was said, and which tools were called (their results are not repeated; call one again if you need what it returned):\n\n${transcript(before, budget, recall)}\n\n[pine] What follows is new.` });
			}
			for (const [, r] of results) blocks.push(...prefixBlocks("[pine] A result of a tool call of yours:", r.content));
			blocks.push(...sess.late, ...words);
			sess.late = [];
			return blocks;
		};
		if (!sess.prompting && !sess.held.size) {
			const blocks = [...sess.pending, ...extraBlocks()];
			sess.pending = [];
			const effectiveUndo = sess.pendingUndo ?? undo;
			sess.pendingUndo = undefined;
			if (!blocks.length) {
				this.idleLater(sess.proc);
				throw new Error("there was nothing new to tell it");
			}
			sess.undo = effectiveUndo;
			this.prompt(sess, this.blocks(sess.proc, blocks));
		} else if (!sess.held.size) {
			// A previous prompt is still settling (cancelled or finishing after a patience release):
			// queue any new blocks so `consume()` dispatches them as soon as it ends, instead of dropping them.
			const blocks = extraBlocks();
			if (blocks.length) {
				sess.pending.push(...blocks);
				sess.pendingUndo ??= undo;
			} else if (hadHeld) {
				// Held tool calls were just answered on an active prompt; advance undo past the prompt that
				// issued them so a mid-turn retry does not rewind to seen === 0 and replay the conversation.
				sess.undo = undo;
			}
		}
		await this.consume(sess, options, msg, out, hadHeld);
	}

	/** Start the next prompt from queued pending blocks / late tool results, if any. */
	private dispatchPending(sess: Sess): boolean {
		const blocks = [...sess.pending, ...sess.late];
		if (!blocks.length) return false;
		sess.pending = [];
		sess.late = [];
		if (sess.pendingUndo) {
			sess.undo = sess.pendingUndo;
			sess.pendingUndo = undefined;
		}
		this.prompt(sess, this.blocks(sess.proc, blocks));
		return true;
	}

	/** Pictures only where the program reads them. */
	private blocks(proc: Proc, blocks: AcpBlock[]): AcpBlock[] {
		return filterImageBlocks(blocks, proc.caps?.agentCapabilities?.promptCapabilities?.image === true);
	}

	/**
	 * Whether MCP tool-result and mid-tool steered images should be delivered via a concurrent `session/prompt`
	 * instead of inside the MCP `tools/call` response (Antigravity's native Go CLI offloads external MCP images
	 * to disk and supports concurrent prompt takeover; legacy `agy_acp_server` rejects concurrent prompts).
	 */
	private shouldSteerMcpImages(sess: Sess): boolean {
		return canSteerMcpImages(sess.harness, this.file.harnesses[sess.harness]) && sess.proc.caps?.agentCapabilities?.promptCapabilities?.image === true && sess.prompting && sess.cancelled !== sess.seq;
	}

	private prompt(sess: Sess, prompt: any[]): void {
		const seq = ++sess.seq;
		sess.prompting = true;
		if (!sess.prompts || sess.prompts.signal.aborted) sess.prompts = new AbortController();
		sess.promptDone = sess.proc.rpc
			.request("session/prompt", { sessionId: sess.id, prompt }, sess.prompts.signal)
			.then(
				(r: any) => this.push(sess, { t: "end", seq, reason: String(r?.stopReason ?? "end_turn"), usage: promptUsageOf(r?.usage) }),
				(e) => {
					// A turn stopped at a usage limit: said with the window and when it resets, as the program reported them.
					const data = (e as { data?: any })?.data;
					const limit = data?.errorKind === "rate_limit" ? (limitOf(data.rateLimit) ?? { status: "rejected", at: Date.now() }) : undefined;
					if (limit) this.limits.set(sess.harness, { ...limit, status: "rejected" });
					else if (!sess.prompts?.signal.aborted && isAuthError(e)) this.recordSignIn(sess.harness, errText(e));
					this.push(sess, { t: "end", seq, reason: "error", error: limit ? limitText(this.nameOf(sess.harness), limit) : signInHint(sess.harness, e) });
				},
			)
			.finally(() => {
				if (sess.seq !== seq) return;
				clearTimeout(sess.cancelTimer);
				sess.cancelTimer = undefined;
				sess.prompting = false;
				this.idleLater(sess.proc);
			});
	}

	private push(sess: Sess, ev: Ev): void {
		const stopped = sess.cancelled === sess.seq && sess.prompting;
		if (stopped && ev.t === "call") return this.release(sess, ev.held, { content: [{ type: "text", text: "Stopped by the owner." }], isError: true });
		if (stopped && ev.t !== "end") return;
		sess.queue.push(ev);
		sess.wake?.();
	}

	/** After a tool call, give other calls from the same turn a moment to join the step. */
	private waitForEvent(sess: Sess, signal: AbortSignal | undefined, settling: boolean): Promise<void> {
		return new Promise((resolve) => {
			const done = () => {
				clearTimeout(timer);
				sess.wake = undefined;
				signal?.removeEventListener("abort", done);
				resolve();
			};
			const timer = settling ? setTimeout(done, 40) : undefined;
			sess.wake = done;
			signal?.addEventListener("abort", done, { once: true });
		});
	}

	/** Pass on what the program says until the step ends: at a call of pine's tools (`toolUse`), or with its turn. */
	private async consume(sess: Sess, options: SimpleStreamOptions | undefined, msg: AssistantMessage, out: AssistantMessageEventStream, hadHeld = false): Promise<void> {
		const signal = options?.signal;
		const content = msg.content as any[];
		out.push({ type: "start", partial: { ...msg } });
		let open: { kind: "text" | "thinking"; index: number } | undefined;
		const close = () => {
			if (!open) return;
			const block = content[open.index];
			if (open.kind === "text") out.push({ type: "text_end", contentIndex: open.index, content: block.text, partial: { ...msg } });
			else out.push({ type: "thinking_end", contentIndex: open.index, content: block.thinking, partial: { ...msg } });
			open = undefined;
		};
		const add = (kind: "text" | "thinking", s: string) => {
			if (open?.kind !== kind) {
				close();
				content.push(kind === "text" ? { type: "text", text: "" } : { type: "thinking", thinking: "" });
				open = { kind, index: content.length - 1 };
				out.push({ type: kind === "text" ? "text_start" : "thinking_start", contentIndex: open.index, partial: { ...msg } });
			}
			const block = content[open.index];
			if (kind === "text") block.text += s;
			else block.thinking += s;
			out.push({ type: kind === "text" ? "text_delta" : "thinking_delta", contentIndex: open.index, delta: s, partial: { ...msg } });
		};
		let hadModelText = false;
		let hadOwnNotice = false;
		let afterRefusal = false;
		const finish = (reason: "stop" | "length" | "toolUse") => {
			sess.notFoundRetries = 0;
			close();
			msg.stopReason = reason;
			out.push({ type: "done", reason, message: { ...msg } });
			out.end({ ...msg });
		};
		const abort = () => {
			close();
			const stopped = { content: [{ type: "text" as const, text: "Stopped by the owner." }], isError: true };
			for (const h of calls) this.release(sess, h, stopped);
			// If this prompt was aborted before the harness produced any output or tool calls (for example,
			// `sendNow` interrupting right as a steered user message entered the session), roll `sess.seen`
			// back so the follow-up turn still delivers the interrupted user message instead of dropping it.
			const restore = !hadModelText && !calls.length && !hadHeld ? (sess.pendingUndo ?? sess.undo) : undefined;
			this.cancel(sess);
			if (restore) {
				Object.assign(sess, restore);
				this.note(sess);
			}
			msg.stopReason = "aborted";
			msg.errorMessage = "Request was aborted";
			out.push({ type: "error", reason: "aborted", error: { ...msg } });
			out.end({ ...msg });
		};
		const calls: Held[] = [];
		let gotPromptUsage = false;
		const applyPromptUsage = (u: AcpPromptUsage | undefined) => {
			if (!u) return;
			if (!gotPromptUsage) {
				gotPromptUsage = true;
				msg.usage = {
					...msg.usage,
					input: u.input,
					output: u.output,
					cacheRead: u.cacheRead,
					cacheWrite: u.cacheWrite,
					...(u.reasoning !== undefined ? { reasoning: u.reasoning } : {}),
					totalTokens: u.totalTokens,
				};
			} else {
				msg.usage = {
					...msg.usage,
					input: msg.usage.input + u.input,
					output: msg.usage.output + u.output,
					cacheRead: msg.usage.cacheRead + u.cacheRead,
					cacheWrite: msg.usage.cacheWrite + u.cacheWrite,
					...(u.reasoning !== undefined || msg.usage.reasoning !== undefined ? { reasoning: (msg.usage.reasoning ?? 0) + (u.reasoning ?? 0) } : {}),
					totalTokens: msg.usage.totalTokens + u.totalTokens,
				};
			}
		};
		for (;;) {
			if (!sess.queue.length && !signal?.aborted) await this.waitForEvent(sess, signal, calls.length > 0);
			if (signal?.aborted) return abort();
			const ev = sess.queue.shift();
			if (!ev) {
				if (calls.length) break;
				continue;
			}
			if ((ev.t === "text" || ev.t === "thought" || ev.t === "end") && ev.seq !== sess.seq) {
				if (ev.t === "end" && sess.superseded.delete(ev.seq)) applyPromptUsage(ev.usage);
				continue;
			}
			if (ev.t === "text") {
				if (ev.own) {
					hadOwnNotice = true;
					if (ev.own === "refused") afterRefusal = true;
				} else if (ev.s.trim()) {
					hadModelText = true;
					afterRefusal = false;
				}
				add("text", ev.s);
			}
			else if (ev.t === "thought") add("thinking", ev.s);
			else if (ev.t === "usage") {
				if (ev.size !== undefined && ev.size > 0) {
					const m = this.modelOf(sess);
					if (m !== DEFAULT_MODEL) this.windows.set(`${sess.harness}:${m}`, ev.size);
				}
				// usage_update.used is context-window occupancy (no cache breakdown or output), not uncached turn
				// consumption: feed sess.context only so multi-step turns do not count occupancy as uncached input.
				if (ev.used !== undefined && ev.size !== undefined) sess.context = { tokens: ev.used, window: ev.size };
				else if (ev.used !== undefined && sess.context?.window) sess.context = { tokens: ev.used, window: sess.context.window };
				if (ev.cost === null) sess.cost = undefined;
				else if (ev.cost) {
					const prev = sess.cost;
					const delta = prev && prev.currency === ev.cost.currency && ev.cost.amount >= prev.amount ? ev.cost.amount - prev.amount : ev.cost.amount;
					sess.cost = ev.cost;
					if (delta > 0) msg.usage = { ...msg.usage, cost: { ...msg.usage.cost, total: msg.usage.cost.total + delta, totalFromProvider: true } };
				}
			} else if (ev.t === "call") {
				afterRefusal = false;
				calls.push(ev.held);
			} else if (ev.t === "end") {
				// The end of a prompt that was stopped: if the next turn queued blocks while it settled, start it now.
				if (ev.seq === sess.cancelled) {
					clearTimeout(sess.cancelTimer);
					sess.cancelTimer = undefined;
					if (this.dispatchPending(sess)) continue;
					sess.prompting = false;
					continue;
				}
				// Queued user words, follow-up results, or results that came after the program stopped waiting for them:
				// its turn goes on with them.
				const execError = ev.reason === "end_turn" && !calls.length ? harnessExecutorError(content, sess.harness) : undefined;
				if (!execError && (sess.pending.length || sess.late.length) && (ev.reason === "end_turn" || ev.reason === "max_turn_requests") && !calls.length) {
					applyPromptUsage(ev.usage);
					this.dispatchPending(sess);
					continue;
				}
				if (calls.length) {
					sess.queue.unshift(ev);
					break;
				}
				sess.prompting = false;
				applyPromptUsage(ev.usage);
				if (sess.cost || sess.context) this.note(sess);
				if (ev.reason === "end_turn" && !execError) {
					if (sess.pi && !hadModelText && hadOwnNotice) {
						this.noticeOnly.set(sess.pi, { harness: sess.harness, name: this.nameOf(sess.harness), afterRefusal });
					}
					return finish("stop");
				}
				if (ev.reason === "max_tokens" || ev.reason === "max_turn_requests") return finish("length");
				if (ev.reason === "cancelled") return abort();
				close();
				// A prompt that failed was not heard: pi's retry sends it again.
				const restore = sess.pendingUndo ?? sess.undo;
				sess.pending = [];
				sess.late = [];
				sess.pendingUndo = undefined;
				const execInfo = execError ? normalizeHarnessError(execError) : undefined;
				msg.stopReason = "error";
				msg.errorMessage = stopText(sess.harness, this.nameOf(sess.harness), execInfo ? "error" : ev.reason, execInfo ? execInfo.text : ev.error);
				const retryable = Boolean(execInfo && isRetryableAssistantError(msg));
				const repeatNotFound = Boolean(execInfo?.notFound && (sess.notFoundRetries = (sess.notFoundRetries ?? 0) + 1) >= 2);
				if (execInfo && (repeatNotFound || (!retryable && !execInfo.keepSession))) {
					// A fatal executor error (or a repeat NOT_FOUND after retrying the same session) leaves the harness session broken:
					// close it and drop its resume pointer so the next turn/retry opens fresh.
					if (repeatNotFound) this.log.info(`ACP ${sess.harness}: closing ${sess.conv.key} after repeated NOT_FOUND so the next retry opens fresh`);
					this.unnote(sess);
					await this.close(sess);
				} else if ((ev.reason === "error" || retryable || execInfo?.keepSession) && restore) {
					Object.assign(sess, restore);
					this.note(sess);
				}
				out.push({ type: "error", reason: "error", error: { ...msg } });
				out.end({ ...msg });
				return;
			}
		}
		// The calls it made together end the step together: pi runs them through the gate.
		close();
		for (const h of calls) {
			// One the program stopped waiting for meanwhile still runs: its result goes in a message.
			if (!h.done) sess.held.set(h.id, h);
			content.push({ type: "toolCall", id: h.id, name: h.name, arguments: h.args as any });
			const index = content.length - 1;
			out.push({ type: "toolcall_start", contentIndex: index, partial: { ...msg } });
			out.push({ type: "toolcall_end", contentIndex: index, toolCall: { type: "toolCall", id: h.id, name: h.name, arguments: h.args as any }, partial: { ...msg } });
		}
		finish("toolUse");
	}

	private answer(sess: Sess, h: Held, r: McpResult): void {
		sess.held.delete(h.id);
		this.release(sess, h, r);
	}

	/** Answer a call once, whichever comes first. */
	private release(sess: Sess, h: Held, r: McpResult): void {
		clearTimeout(h.timer);
		if (h.done) return;
		h.done = true;
		h.answer(r);
	}

	private cancel(sess: Sess): void {
		sess.unwatch?.();
		const stopped = { content: [{ type: "text" as const, text: "Stopped by the owner." }], isError: true };
		for (const h of [...sess.held.values()]) this.answer(sess, h, stopped);
		for (const e of sess.queue) if (e.t === "call") this.release(sess, e.held, stopped);
		sess.queue = [];
		sess.released.clear();
		sess.superseded.clear();
		sess.late = [];
		sess.pending = [];
		sess.pendingUndo = undefined;
		if (sess.prompting && sess.cancelled !== sess.seq) {
			const cancelledSeq = sess.seq;
			sess.cancelled = cancelledSeq;
			sess.proc.rpc.notify("session/cancel", { sessionId: sess.id });
			clearTimeout(sess.cancelTimer);
			sess.cancelTimer = setTimeout(() => {
				sess.cancelTimer = undefined;
				// End the actual RPC wait, not just the step: the program may never reply.
				if (sess.seq === cancelledSeq && sess.prompting) sess.prompts?.abort();
			}, this.cancelSettleMs);
			sess.cancelTimer.unref();
		} else if (!sess.prompting) {
			this.idleLater(sess.proc);
		}
	}

	private modelOf(sess: Sess): string {
		return sess.model ?? sess.options.model?.current ?? DEFAULT_MODEL;
	}

	/** Learned context window for a harness and concrete model, from live `usage_update` or persisted session notes. */
	private knownWindow(harness: string, model: string): number | undefined {
		if (!model || model === DEFAULT_MODEL) return undefined;
		const key = `${harness}:${model}`;
		if (this.windows.has(key)) return this.windows.get(key) ?? undefined;
		const found = windowOf(readNotes(this.cfg.home, harness), model);
		this.windows.set(key, found ?? null);
		return found;
	}

	/** Remove a broken session's resume pointer from `sessions.json` so the next turn opens a fresh session. */
	private unnote(sess: Sess): void {
		if (!sess.pi) return;
		try {
			const notes = readNotes(this.cfg.home, sess.harness);
			if (!(sess.pi in notes)) return;
			delete notes[sess.pi];
			const file = notesFile(this.cfg.home, sess.harness);
			const tmp = `${file}.${process.pid}.tmp`;
			fs.writeFileSync(tmp, JSON.stringify(notes), { mode: 0o600 });
			fs.renameSync(tmp, file);
		} catch (e) {
			this.log.debug(`ACP ${sess.harness}: could not drop broken session note`, errText(e));
		}
	}

	/** Note which session the conversation has and what it heard, in the program's folder in pine's home (not the program's own). */
	private note(sess: Sess): void {
		if (!sess.pi || !sess.proc.caps?.agentCapabilities?.sessionCapabilities?.resume) return;
		try {
			const notes = readNotes(this.cfg.home, sess.harness);
			const model = this.modelOf(sess);
			notes[sess.pi] = { session: sess.id, seen: sess.seen, print: sess.print, at: Date.now(), model, ...(sess.systemPrint ? { systemPrint: sess.systemPrint } : {}), ...(sess.context ? { context: sess.context } : {}), ...(sess.cost ? { cost: sess.cost } : {}) };
			const kept = Object.entries(notes)
				.sort((a, b) => b[1].at - a[1].at)
				.slice(0, NOTES_KEPT);
			const file = notesFile(this.cfg.home, sess.harness);
			const tmp = `${file}.${process.pid}.tmp`;
			fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(kept)), { mode: 0o600 });
			fs.renameSync(tmp, file);
			if (PER_SESSION_CWD.has(sess.harness)) this.pruneCwds(sess.harness, kept.map(([k]) => k), sess.proc);
		} catch (e) {
			this.log.debug(`ACP ${sess.harness}: could not note its session`, errText(e));
		}
	}

	/**
	 * The folder a conversation's session starts in: the program's home, or a folder of its own inside
	 * it for programs that keep MCP servers per folder (OpenCode), so two conversations never replace
	 * each other's bridge. Deterministic from `pi` so `session/resume` passes the same folder.
	 */
	private sessionCwd(id: string, pi: string): string {
		const own = realish(harnessHome(this.cfg.home, id));
		if (!PER_SESSION_CWD.has(id)) return own;
		const dir = acpSessionDir(own, ["cwds", cwdKey(pi)]);
		if (!dir) throw new Error(`Remove the link from the program's session folder under ${own} and try again.`);
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		return dir;
	}

	/** Remove empty per-session folders that no kept note and no live session names any more. */
	private pruneCwds(id: string, keptPi: string[], proc: Proc): void {
		const root = acpSessionDir(realish(harnessHome(this.cfg.home, id)), ["cwds"]);
		if (!root || !fs.existsSync(root)) return;
		const keep = new Set([...keptPi.map(cwdKey), ...[...proc.sessions.values()].map((s) => cwdKey(s.pi))]);
		for (const d of fs.readdirSync(root, { withFileTypes: true })) {
			if (keep.has(d.name) || !/^[a-f0-9]{24}$/.test(d.name) || !d.isDirectory()) continue;
			try {
				fs.rmdirSync(path.join(root, d.name));
			} catch {
				// Non-empty or already gone: leave it alone.
			}
		}
	}

	private close(sess: Sess): Promise<void> {
		this.cancel(sess);
		clearTimeout(sess.cancelTimer);
		sess.cancelTimer = undefined;
		sess.prompts?.abort();
		sess.proc.sessions.delete(sess.id);
		if (this.bySess.get(sess.pi) === sess) this.bySess.delete(sess.pi);
		if (sess.word) this.byWord.delete(sess.word);
		this.idleLater(sess.proc);
		return this.closeRemote(sess.proc, sess.id);
	}

	private async closeRemote(proc: Proc, sessionId: string): Promise<void> {
		if (proc.caps?.agentCapabilities?.sessionCapabilities?.close) {
			await proc.rpc.request("session/close", { sessionId }, AbortSignal.timeout(5_000)).catch(() => {});
		}
	}

	// --- Processes ---

	private proc(id: string): Promise<Proc> {
		let p = this.procs.get(id);
		if (!p) {
			p = this.start(id);
			this.procs.set(id, p);
			p.catch(() => {
				if (this.procs.get(id) === p) this.procs.delete(id);
			});
		}
		return p.then((proc) => {
			if (!proc.gone) return proc;
			if (this.procs.get(id) === p) this.procs.delete(id);
			return this.proc(id);
		});
	}

	private async start(id: string): Promise<Proc> {
		const entry = this.file.harnesses[id];
		if (!entry) throw new Error(`no ACP program "${id}" is installed`);
		const own = harnessHome(this.cfg.home, id);
		fs.mkdirSync(path.join(own, "tmp"), { recursive: true, mode: 0o700 });
		const log = this.log.child(`acp:${id}`);
		if (isNativeAntigravityCli(id, entry)) ensureAntigravityHooks(own, log);
		// Without the hooks its own tools would be on: then it does not start.
		if (id === "cursor" && !ensureCursorHooks(own, log)) throw new Error(`${entry.name}'s own tools could not be turned off (see pine's log)`);
		const argv = [...harnessArgv(this.cfg, id, entry), entry.command, ...(entry.args ?? [])];
		const child = spawn(argv[0], argv.slice(1), { cwd: own, env: { ...harnessEnv(own, entry), ...plainEnv(id) }, stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
		this.spawning.set(id, child);
		let err = "";
		child.stderr?.setEncoding("utf8");
		child.stderr?.on("data", (s: string) => {
			err = (err + s).slice(-4000);
			for (const line of s.split("\n")) if (line.trim()) log.debug(line.slice(0, 400));
		});
		const proc = { id, child, sessions: new Map() } as unknown as Proc;
		proc.rpc = new Rpc(child.stdin!, child.stdout!, (method, params) => this.handle(proc, method, params), log);
		const gone = (why: string) => {
			if (proc.gone) return;
			proc.gone = why;
			clearTimeout(proc.idle);
			proc.rpc.close(new Error(`${entry.name} ended: ${why}`));
			const ended: McpResult = { content: [{ type: "text", text: "The program ended." }], isError: true };
			for (const s of proc.sessions.values()) {
				s.unwatch?.();
				clearTimeout(s.cancelTimer);
				s.cancelTimer = undefined;
				for (const h of s.held.values()) this.answer(s, h, ended);
				for (const ev of s.queue) if (ev.t === "call") this.release(s, ev.held, ended);
				s.queue = s.queue.filter((ev) => ev.t !== "call");
				if (s.prompting) this.push(s, { t: "end", seq: s.seq, reason: "error", error: `the program ended (${why})${err ? `: ${err.trim().split("\n").at(-1)?.slice(0, 300)}` : ""}` });
				if (this.bySess.get(s.pi) === s) this.bySess.delete(s.pi);
				if (s.word) this.byWord.delete(s.word);
			}
			this.forgetProc(proc);
			log.info(`stopped: ${why}`);
		};
		child.on("exit", (code, sig) => gone(sig ? `signal ${sig}` : `exit code ${code}`));
		child.on("error", (e) => gone(errText(e)));
		child.stdin?.on("error", (e) => {
			if (!proc.gone) this.killChild(child);
			gone(errText(e));
		});
		let initTimer: NodeJS.Timeout | undefined;
		try {
			proc.caps = await Promise.race([
				proc.rpc.request("initialize", {
					protocolVersion: 1,
					// No file system and no terminal: the program acts only through pine's tools.
					// A sign-in in a terminal is one pine runs, by the owner's hand (`pine acp login`): so its methods are listed.
					// Its notices (a server that did not start, another model it fell back to) come apart from its answer, into pine's log.
					clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal: true }, session: { notices: {} } },
					clientInfo: { name: "pine", title: "pine", version: pineVersion() },
				}),
				new Promise<never>((_, reject) => {
					initTimer = setTimeout(() => reject(new Error(`${entry.name} did not answer initialize within 30s`)), 30_000);
					initTimer.unref();
				}),
			]);
			// Cursor uses the sign-in in its home only once it is told to. Without one it says so, and so does session/new, whose answer the owner sees.
			if (id === "cursor") await proc.rpc.request("authenticate", { methodId: "cursor_login" }, AbortSignal.timeout(20_000)).catch((e) => log.debug(`authenticate: ${errText(e).replace(/https:\S+/g, "(address)")}`));
		} catch (e) {
			this.kill(proc, "initialize failed");
			throw e;
		} finally {
			clearTimeout(initTimer);
			if (this.spawning.get(id) === child) this.spawning.delete(id);
		}
		log.info(`started ${entry.name}${entry.version ? ` ${entry.version}` : ""}`);
		// A cancelled or failed session/new may never reach the first prompt.
		this.idleLater(proc);
		return proc;
	}

	private killChild(child: ChildProcess): void {
		if (!child.pid) return;
		try {
			process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGKILL");
		} catch {
			try {
				child.kill("SIGKILL");
			} catch {
				// already gone
			}
		}
	}

	/** Forget a process, if it is still the one of its program. */
	private forgetProc(proc: Proc): void {
		const p = this.procs.get(proc.id);
		void p?.then(
			(cur) => {
				if (cur === proc && this.procs.get(proc.id) === p) this.procs.delete(proc.id);
			},
			() => {},
		);
	}

	private kill(proc: Proc, why: string): void {
		if (proc.gone) return;
		try {
			if (process.platform !== "win32" && proc.child.pid) process.kill(-proc.child.pid, "SIGTERM");
			else proc.child.kill("SIGTERM");
		} catch {
			proc.child.kill("SIGTERM");
		}
		proc.rpc.close(new Error(why));
		// A program that ignores SIGTERM must not outlive its entry in the process table.
		const force = setTimeout(() => this.killChild(proc.child), 2_000);
		force.unref();
		proc.child.once("exit", () => clearTimeout(force));
	}

	private busy(proc: Proc): boolean {
		for (const s of proc.sessions.values()) if (s.prompting || s.held.size || s.released.size) return true;
		return false;
	}

	private idleLater(proc: Proc): void {
		clearTimeout(proc.idle);
		if (proc.gone || this.busy(proc)) return;
		const minutes = this.file.idleMinutes ?? 15;
		proc.idle = setTimeout(() => {
			if (this.busy(proc)) return;
			this.forgetProc(proc);
			this.kill(proc, "idle");
		}, minutes * 60_000);
		proc.idle.unref();
	}

	/** What the program asks of pine. */
	private async handle(proc: Proc, method: string, params: any): Promise<unknown> {
		const sess = typeof params?.sessionId === "string" ? proc.sessions.get(params.sessionId) : undefined;
		if (method === "session/update") {
			if (sess) this.update(sess, params.update ?? {});
			return undefined;
		}
		if (method === "session/request_permission") {
			const options: any[] = Array.isArray(params?.options) ? params.options : [];
			const kind = String(params?.toolCall?.kind ?? "");
			const id = params?.toolCall?.toolCallId;
			const announced = sess && typeof id === "string" && id ? sess.own.get(id) : undefined;
			const rawInput = params?.toolCall?.rawInput ?? announced?.rawInput;
			const callName = (typeof params?.toolCall?.name === "string" && params.toolCall.name ? params.toolCall.name : undefined) ?? announced?.name;
			if (announced) {
				if (announced.rawInput === undefined && params?.toolCall?.rawInput !== undefined) announced.rawInput = params.toolCall.rawInput;
				if (announced.name === undefined && callName !== undefined) announced.name = callName;
			}
			// A program that asks before it calls a tool of an MCP server (Antigravity: "pine_manual", "Run mcp_pine_manual?",
			// or lazy "call_mcp_tool" / "MCP Tool <tool>" with ServerName: "pine", which Antigravity sends with kind "execute")
			// is let through when the tool is one of pine's and not a built-in exec/fetch/edit kind: the call comes to the bridge,
			// and pine's gate decides it there. Never select `allow_always` — always grant one-shot `allow_once` only.
			const lazyPine = Boolean(sess && kind === "execute" && pineLazyTool(sess, params?.toolCall?.title, rawInput, callName));
			const blockedBuiltin = !lazyPine && ["execute", "fetch", "edit", "delete", "move"].includes(kind);
			if (sess && !blockedBuiltin && pineTool(sess, params?.toolCall?.title, rawInput, callName)) {
				const yes = options.find((o) => o?.kind === "allow_once");
				return { outcome: yes ? { outcome: "selected", optionId: yes.optionId } : { outcome: "cancelled" } };
			}
			// Its own tools are off: whatever it asks to do itself, the answer is no.
			const no = options.find((o) => o?.kind === "reject_once") ?? options.find((o) => o?.kind === "reject_always");
			if (sess) {
				if (announced) announced.refused = true;
				this.noteOwn(sess, String(params?.toolCall?.title ?? "a tool of its own"), params?.toolCall?.kind, true);
			}
			return { outcome: no ? { outcome: "selected", optionId: no.optionId } : { outcome: "cancelled" } };
		}
		if (method.startsWith("fs/")) throw notOffered("file system");
		if (method.startsWith("terminal/")) throw notOffered("terminal");
		throw notOffered(method);
	}

	private update(sess: Sess, u: any): void {
		const text = (c: any): string => (Array.isArray(c) ? c.map(text).join("") : c?.type === "text" && typeof c.text === "string" ? c.text : "");
		switch (u.sessionUpdate) {
			case "agent_message_chunk":
			case "agent_message":
			case "agent_thought_chunk":
			case "agent_thought": {
				const s = text(u.content);
				if (s) this.push(sess, { t: u.sessionUpdate.startsWith("agent_thought") ? "thought" : "text", seq: sess.seq, s });
				break;
			}
			case "usage_update": {
				const used = nonNeg(u.used);
				const size = typeof u.size === "number" && Number.isFinite(u.size) && u.size > 0 ? u.size : undefined;
				const cost = u.cost === null ? null : costOf(u.cost);
				if (used !== undefined || size !== undefined || cost !== undefined) this.push(sess, { t: "usage", used, size, cost });
				const limit = limitOf(u._meta?.["_claude/rateLimit"]);
				if (limit) this.limits.set(sess.harness, limit);
				break;
			}
			case "config_option_update":
				this.takeOptions(sess, u.configOptions);
				break;
			case "tool_call":
				if (typeof u.toolCallId === "string")
					sess.own.set(u.toolCallId, {
						title: String(u.title ?? "a tool"),
						kind: u.kind,
						bridged: sess.bridged,
						...(typeof u.name === "string" && u.name ? { name: u.name } : {}),
						...(u.rawInput !== undefined ? { rawInput: u.rawInput } : {}),
					});
				if (u.status === "completed" || u.status === "failed") this.toolDone(sess, u.toolCallId, u.status, u);
				break;
			case "tool_call_update":
				if (typeof u.toolCallId === "string") {
					const announced = sess.own.get(u.toolCallId);
					if (announced) {
						if (sess.harness === "cursor" && announced.title === CURSOR_UNNAMED && typeof u.title === "string" && u.title) {
							announced.title = u.title;
							if (u.rawInput !== undefined) announced.rawInput = u.rawInput;
						}
						if (announced.name === undefined && typeof u.name === "string" && u.name) announced.name = u.name;
						if (announced.rawInput === undefined && u.rawInput !== undefined) announced.rawInput = u.rawInput;
						if (u.status === "in_progress" && announced.refused) announced.progressedAfterRefusal = true;
					}
				}
				if (u.status === "completed" || u.status === "failed") this.toolDone(sess, u.toolCallId, u.status, u);
				break;
			case "notice": {
				// What the program says about itself, not to the owner: the log has it, the answer does not.
				const say = [u.title, u.description].filter((t) => typeof t === "string" && t.trim()).join(": ").replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 500);
				if (say) this.log[u.severity === "warning" || u.severity === "error" ? "warn" : "info"](`ACP ${sess.harness} in ${sess.conv.key || "a request of pine's"}: ${say}`);
				break;
			}
		}
	}

	/** A tool call it announced has ended: one during which no call of pine's tools came was its own. */
	private toolDone(sess: Sess, toolCallId: unknown, status?: string, update?: unknown): void {
		if (typeof toolCallId !== "string") return;
		const t = sess.own.get(toolCallId);
		if (!t) return;
		sess.own.delete(toolCallId);
		// Only a refused call that actually failed without running ran nothing; if a harness ignored the refusal and ran it, still note and taint.
		// Native Antigravity CLI transitions a denied permission through `in_progress` -> `failed` with a "user denied permission" error without executing it.
		if (t.refused && status === "failed" && (!t.progressedAfterRefusal || (sess.harness.startsWith("antigravity") && isPermissionDeniedUpdate(update)))) return;
		// Native Antigravity CLI rejects nonexistent tool names (e.g. a hallucinated `mcp_pine_schedules` instead of
		// `mcp_pine_pine_schedules`) and schema-invalid `call_mcp_tool` / non-exec calls before execution
		// (`status: "failed"` with `"unknown tool: ..."` or `"invalid arguments:\n- ..."`): nothing ran, so it is no tool of its own.
		if (!t.refused && status === "failed" && sess.harness.startsWith("antigravity") && isInvalidToolCallUpdate(update, t.title, t.kind, t.name)) return;
		// One of pine's tools that never reached the bridge (the step ended at another call, the program failed it on
		// its side) ran nothing: it is no tool of its own. Built-in exec/fetch kinds cannot bypass tainting by title
		// (Antigravity's lazy `call_mcp_tool` to `ServerName: "pine"` reports kind "execute" and is matched structurally).
		const lazyPine = String(t.kind) === "execute" && pineLazyTool(sess, t.title, t.rawInput, t.name);
		const riskyKind = !lazyPine && ["execute", "fetch"].includes(String(t.kind));
		if (sess.bridged === t.bridged && (riskyKind || !pineTool(sess, t.title, t.rawInput, t.name))) this.noteOwn(sess, t.title, t.kind, false);
	}

	/**
	 * The program used, or asked to use, a tool of its own. It is said in the answer, in pine's words.
	 * One that may have read something pine cannot see (the web, a command, anything unnamed) marks the
	 * conversation as having read outside content.
	 */
	private noteOwn(sess: Sess, title: string, kind: unknown, refused: boolean): void {
		const plain = cleanOwnToolTitle(title);
		this.log.info(`ACP ${sess.harness}: ${refused ? "refused" : "used"} a tool of its own in ${sess.conv.key || "a request of pine's"}: ${plain} (${String(kind ?? "unnamed")})`);
		this.push(sess, { t: "text", seq: sess.seq, s: `\n\n[pine: ${this.nameOf(sess.harness)} ${refused ? "asked to use" : "used"} a tool of its own, "${plain}"${refused ? ", and was refused" : ""}.]\n\n`, own: refused ? "refused" : "used" });
		if (!refused && !["read", "think", "edit", "delete", "move", "switch_mode"].includes(String(kind))) sess.conv.taint(`${this.nameOf(sess.harness)} used a tool of its own ("${plain}")`);
	}

	// --- The bridge's door ---

	private async bridgeFor(proc: Proc, word: string): Promise<any> {
		const port = await this.openDoor();
		const url = `http://127.0.0.1:${port}/mcp/${word}`;
		if (proc.caps?.agentCapabilities?.mcpCapabilities?.http) return { type: "http", name: "pine", url, headers: [{ name: "Authorization", value: `Bearer ${word}` }] };
		// A program that starts its MCP servers itself: pine's small relay, which connects to the same door and decides nothing.
		return { name: "pine", command: process.execPath, args: [path.join(import.meta.dirname, "..", "mcp", `acp-bridge${path.extname(import.meta.filename)}`)], env: [{ name: "PINE_ACP_BRIDGE", value: url }] };
	}

	private doorReady?: Promise<number>;

	private openDoor(): Promise<number> {
		if (this.doorReady) return this.doorReady;
		const server = http.createServer((req, res) => this.serve(req, res));
		this.door = server;
		this.doorReady = new Promise<number>((resolve, reject) => {
			server.once("error", (err) => {
				if (this.door === server) {
					this.door = undefined;
					this.doorReady = undefined;
					this.doorPort = 0;
				}
				reject(err);
			});
			server.listen(0, "127.0.0.1", () => {
				this.doorPort = (server.address() as any).port;
				server.unref();
				resolve(this.doorPort);
			});
		});
		return this.doorReady;
	}

	private serve(req: http.IncomingMessage, res: http.ServerResponse): void {
		const m = /^\/mcp\/([\w-]+)$/.exec(req.url ?? "");
		const early = m ? this.early.get(m[1]) : undefined;
		const sess: Sess | undefined = m ? (this.byWord.get(m[1]) ?? (early ? ({ harness: early.harness, tools: early.tools } as Sess) : undefined)) : undefined;
		const word = m?.[1];
		const auth = String(req.headers.authorization ?? "");
		// A page in a browser names its origin; the program does not. Its word is in the address, and in the header where it sends one.
		if (!sess || req.headers.origin || (auth && auth !== `Bearer ${word}`)) {
			res.writeHead(404).end();
			return;
		}
		if (req.method !== "POST") {
			res.writeHead(405, { Allow: "POST" }).end();
			return;
		}
		let body = "";
		req.setEncoding("utf8");
		req.on("data", (s: string) => {
			body += s;
			if (body.length > 16 * 1024 * 1024) req.destroy();
		});
		req.on("end", async () => {
			let msg: any;
			try {
				msg = JSON.parse(body);
			} catch {
				res.writeHead(400).end();
				return;
			}
			const one = async (m: any) => {
				const result = await this.mcp(sess, m, req, res).catch((e) => ({ error: { code: -32603, message: errText(e) } }));
				return m?.id === undefined || m?.id === null ? undefined : { jsonrpc: "2.0", id: m.id, ...result };
			};
			const replies = Array.isArray(msg) ? (await Promise.all(msg.map(one))).filter(Boolean) : await one(msg);
			if (res.writableEnded) return;
			if (!replies || (Array.isArray(replies) && !replies.length)) {
				res.writeHead(202).end();
				return;
			}
			res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(replies));
		});
	}

	/** MCP, as much of it as the bridge needs: the tools pi declared, and calls that go back through pi. */
	private async mcp(sess: Sess, m: any, req: http.IncomingMessage, res: http.ServerResponse): Promise<{ result?: unknown; error?: unknown }> {
		switch (m?.method) {
			case "initialize":
				return { result: { protocolVersion: typeof m.params?.protocolVersion === "string" ? m.params.protocolVersion : "2025-06-18", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "pine", version: pineVersion() } } };
			case "ping":
				return { result: {} };
			case "tools/list":
				return { result: { tools: listAcpTools(sess.tools, sess.harness) } };
			case "tools/call": {
				const name = String(m.params?.name ?? "");
				// Only what pi declared for this conversation: a session's tools are its registration (rule 4).
				if (!sess.tools.some((t) => t.name === name)) return { result: { content: [{ type: "text", text: missingToolMessage(sess.tools, name) }], isError: true } };
				// Listed while its session was being opened: a call waits for the session's turn.
				if (!sess.proc) return { result: { content: [{ type: "text", text: "The session is not open yet. Call the tool again in your turn." }], isError: true } };
				// A released tool is still running inside pi: new tool calls cannot be consumed until it finishes, so refuse immediately instead of stacking another patience timeout.
				if (sess.released.size > 0) return { result: { content: [{ type: "text", text: BUSY_WITH_RELEASED }], isError: true } };
				const args = m.params?.arguments && typeof m.params.arguments === "object" && !Array.isArray(m.params.arguments) ? m.params.arguments : {};
				sess.bridged++;
				const result = await new Promise<McpResult>((resolve) => {
					const held: Held = { id: `acp_${crypto.randomBytes(9).toString("base64url")}`, name, args, answer: resolve };
					// Answered a little before the program would give up on it; the result follows in a message.
					const lateBy = () => {
						if (held.done) return;
						sess.held.delete(held.id);
						sess.released.set(held.id, name);
						this.release(sess, held, { content: [{ type: "text", text: STILL_RUNNING }] });
					};
					held.timer = setTimeout(lateBy, patienceOf(this.file.harnesses[sess.harness]) * 1000);
					held.timer.unref();
					// The program gave up on the call (its connection closed): the same.
					res.once("close", () => {
						if (!res.writableFinished) lateBy();
					});
					this.push(sess, { t: "call", held });
				});
				return { result };
			}
			default:
				if (typeof m?.method === "string" && m.method.startsWith("notifications/")) return {};
				return { error: { code: -32601, message: `pine's bridge has no ${m?.method}` } };
		}
	}
}

// --- Helpers ---

/**
 * What a session is opened with so that the program is a model and nothing more: none of its own tools, none of the
 * settings, servers, skills and instructions of the account it is signed in with, and pine's tools declared at once
 * rather than behind a search of its own. `_meta` is the protocol's room for a program's extensions, and a program that
 * does not know a key ignores it. These are Claude Agent's (`@agentclientprotocol/claude-agent-acp`): `disableBuiltInTools`,
 * and `claudeCode.options`, which it hands to Claude Code. `allowedTools` lets pine's tools through without Claude Code
 * asking pine about them: pine's gate decides each call when it runs it. `antigravity` is Google Antigravity's:
 * `enabledTools: []` turns every built-in tool of its own off on legacy `.par` builds. Eager loading on
 * Antigravity is managed per tool via `_meta["antigravity/alwaysLoad"]: true` in `listAcpTools()` within
 * `ANTIGRAVITY_EAGER_BUDGET` instead of server-wide `eagerMcpServers`, which overflows Antigravity's
 * customization budget and silently evicts the largest tools. docs/dev/acp.md, "What the real programs expect".
 */
const PLAIN = {
	_meta: {
		disableBuiltInTools: true,
		antigravity: { enabledTools: [] },
		claudeCode: {
			options: {
				tools: [],
				settingSources: [],
				strictMcpConfig: true,
				allowedTools: ["mcp__pine"],
				env: {
					ENABLE_TOOL_SEARCH: "false",
					ENABLE_CLAUDEAI_MCP_SERVERS: "false",
					CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
					CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
				},
			},
		},
	},
};

/**
 * Programs that attach client-supplied MCP servers to the session's `cwd` directory rather than to the
 * session itself (OpenCode): each conversation gets a directory of its own inside the program's home.
 */
const PER_SESSION_CWD = new Set(["opencode", "opencode-v2"]);

const cwdKey = (pi: string) => crypto.createHash("sha256").update(pi).digest("hex").slice(0, 24);

/**
 * Environment overrides that keep a program as a model and nothing more when it runs as an ACP server
 * (not during sign-in). OpenCode v2 defaults to allowing all built-in tools and wrapping MCP servers in
 * Code Mode (`execute`); denying `*` (which removes Code Mode too) and allowing `pine_*` turns its own
 * tools off and exposes pine's bridge tools directly without touching the owner's `opencode.json`.
 */
const OPENCODE_PLAIN_ENV: Record<string, string> = {
	OPENCODE_CONFIG_CONTENT: JSON.stringify({
		permissions: [
			{ action: "*", resource: "*", effect: "deny" },
			{ action: "pine_*", resource: "*", effect: "allow" },
		],
	}),
};

function plainEnv(id: string): Record<string, string> {
	return id === "opencode" || id === "opencode-v2" ? OPENCODE_PLAIN_ENV : {};
}

/** Seconds a call of pine's tools is held before it is answered as still running: a little less than the program waits. */
export function patienceOf(entry: AcpEntry | undefined): number {
	const waits = entry?.toolPatienceSec ?? 180;
	return Math.max(0.05, waits > 60 ? waits - 30 : waits * 0.8);
}

/** Loader, shell-startup, and sandbox-home variables a harness or registry entry may never override. */
const BLOCKED_HARNESS_ENV = /^(?:LD_|DYLD_|BASH_ENV$|ENV$|CDPATH$|GLOBIGNORE$|IFS$|GCONV_PATH$|LOCPATH$|HOSTALIASES$|RES_OPTIONS$|HOME$|TMPDIR$|CFFIXED_USER_HOME$|XDG_|PATH$|SHELL$|NODE_OPTIONS$|NODE_PATH$|PYTHONPATH$|PYTHONSTARTUP$|PERL5OPT$|RUBYOPT$)/;

/** Filter untrusted or registry env overrides so they cannot hijack the sandbox launcher or home paths. */
export function safeHarnessEnv(extra: unknown): Record<string, string> {
	const out: Record<string, string> = {};
	if (!extra || typeof extra !== "object") return out;
	for (const [k, v] of Object.entries(extra)) {
		if (/^[A-Z_][A-Z0-9_]*$/.test(k) && !BLOCKED_HARNESS_ENV.test(k) && typeof v === "string") out[k] = v;
	}
	return out;
}

/** The environment of a program: a short list of the owner's, its home as HOME, the registry's fixed values. */
export function harnessEnv(own: string, entry: AcpEntry): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {};
	for (const k of ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TZ", "USER", "LOGNAME", "SHELL"]) if (process.env[k] !== undefined) env[k] = process.env[k];
	env.PATH = [path.dirname(process.execPath), env.PATH].filter(Boolean).join(path.delimiter);
	env.HOME = own;
	env.TMPDIR = path.join(own, "tmp");
	if (process.platform === "darwin") env.CFFIXED_USER_HOME = own;
	if (process.platform === "linux") {
		env.XDG_CONFIG_HOME = path.join(own, ".config");
		env.XDG_DATA_HOME = path.join(own, ".local", "share");
		env.XDG_CACHE_HOME = path.join(own, ".cache");
	}
	Object.assign(env, safeHarnessEnv(entry.env));
	return env;
}

/**
 * Maximum JSON byte size of tools marked `_meta["antigravity/alwaysLoad"]: true` on Antigravity's
 * `tools/list`. Antigravity enforces a shared ~20k-token (~55–64 KB) customization budget and silently
 * evicts the largest eager tools when exceeded; keeping eager declarations within 30 KB leaves wide
 * headroom while exposing overflow/heavy tools (`media`, `pine_agents`, large custom MCPs) lazily via
 * `call_mcp_tool`.
 */
export const ANTIGRAVITY_EAGER_BUDGET = 30 * 1024;

/** Eager priority order for Antigravity: everyday workspace, web, and orchestration tools stay eager; heavy/rare tools overflow to lazy. */
const ANTIGRAVITY_EAGER_PRIORITY = [
	"read", "bash", "edit", "write", "grep", "find", "ls",
	"download", "manual", "question", "todo", "design", "open_file", "find_tools",
	"mcp__web__search", "mcp__web__fetch",
	"pine_list", "subagent", "delegate",
	"pine_schedules", "pine_board", "pine_skills", "pine_mcp", "pine_extensions",
	"pine_conversations", "pine_other", "pine_sources", "pine_settings", "pine_agents",
];

function antigravityEagerRank(name: string): number {
	const idx = ANTIGRAVITY_EAGER_PRIORITY.indexOf(name);
	if (idx >= 0) return idx;
	if (name.startsWith("mcp__web__")) return ANTIGRAVITY_EAGER_PRIORITY.indexOf("mcp__web__fetch") + 0.5;
	return ANTIGRAVITY_EAGER_PRIORITY.length + 1;
}

/** Format declared tools for ACP `tools/list`, attaching budgeted `antigravity/alwaysLoad` on Antigravity harnesses. */
export function listAcpTools(
	tools: readonly Tool[],
	harness: string | undefined,
	budget = ANTIGRAVITY_EAGER_BUDGET,
): Array<{ name: string; description: string; inputSchema: unknown; _meta?: { "antigravity/alwaysLoad": true } }> {
	const wire = tools.map((t) => ({
		name: t.name,
		description: t.description,
		inputSchema: sanitizeAcpSchema({ type: "object", ...(t.parameters as object) }),
	}));
	if (!harness?.startsWith("antigravity")) return wire;
	const order = wire.map((entry, index) => ({ entry, index, rank: antigravityEagerRank(entry.name) })).sort((a, b) => a.rank - b.rank || a.index - b.index);
	const eager = new Set<number>();
	let used = 0;
	for (const { entry, index } of order) {
		const size = Buffer.byteLength(JSON.stringify({ ...entry, _meta: { "antigravity/alwaysLoad": true } }), "utf8");
		if (used + size <= budget) {
			eager.add(index);
			used += size;
		}
	}
	return wire.map((entry, index) => (eager.has(index) ? { ...entry, _meta: { "antigravity/alwaysLoad": true as const } } : entry));
}

const PINE_TOOL_TITLE_RE = /^(?:mcp__pine__|(?:Run )?mcp_pine_|pine__|pine_|pine\.|pine\/|pine: ?)([A-Za-z0-9_.:-]+)\??$/;
/** Cursor asks about a tool of an MCP server as `<server>-<tool>: <tool>`. */
const CURSOR_PINE_TITLE_RE = /^pine-([A-Za-z0-9_.:-]+): \1$/;
/** What Cursor calls a tool of an MCP server until its arguments are there; an update then names it (`pine: read`). */
const CURSOR_UNNAMED = "MCP: tool";
const PINE_SERVER_TITLE_RE = /^([A-Za-z0-9_.:-]+) \(pine MCP Server\)$/;
const LAZY_CALL_RE = /^(?:Run )?call_mcp_tool\??$/;
const MCP_TOOL_TITLE_RE = /^MCP Tool ([A-Za-z0-9_.:-]+)\??$/;
const MCP_TOOL_NAME_RE = /^[A-Za-z0-9_.:-]+$/;

/**
 * Whether a tool call is Antigravity's lazy `call_mcp_tool` targeting pine's MCP bridge.
 * Antigravity emits `kind: "execute"` for `call_mcp_tool` (unlike eager `mcp_pine_*` tools,
 * which emit `kind: "other"`), so matching structurally on `ServerName: "pine"`, a valid
 * `ToolName`, and (when present) `name: "call_mcp_tool"` lets pine's bridge handle it while still
 * blocking other MCP servers and built-in `execute` tools such as `run_command`. Undeclared or
 * misnamed tools (such as calling a family action like `browser_navigate` directly instead of
 * `browser`) are still rejected by pine's bridge `mcp()` (rule 4) with a normal MCP error instead
 * of a hard permission denial that aborts the turn and flags a bogus "tool of its own" notice.
 */
export function pineLazyTool(_sess: Pick<Sess, "tools">, title: unknown, rawInput?: unknown, callName?: unknown): boolean {
	if (typeof title !== "string") return false;
	if (callName !== undefined && callName !== "call_mcp_tool") return false;
	const lazy = LAZY_CALL_RE.test(title);
	const mcpTitle = title.match(MCP_TOOL_TITLE_RE);
	if (!lazy && !mcpTitle) return false;
	if (!isRecord(rawInput) || rawInput.ServerName !== "pine") return false;
	if ("CommandLine" in rawInput || "command" in rawInput || "cmd" in rawInput) return false;
	if (mcpTitle && typeof rawInput.ToolName === "string" && rawInput.ToolName !== mcpTitle[1]) return false;
	const named = typeof rawInput.ToolName === "string" ? rawInput.ToolName : mcpTitle?.[1];
	return typeof named === "string" && MCP_TOOL_NAME_RE.test(named);
}

/**
 * Error message for an unknown tool on pine's MCP bridge: when `name` is an action of a declared
 * family tool (for example `browser_navigate` inside `browser`), point directly to that family tool
 * and its dispatch argument so the model recovers on the next step.
 */
export function missingToolMessage(tools: readonly Tool[], name: string): string {
	for (const t of tools) {
		const props = (t.parameters as any)?.properties;
		if (!isRecord(props)) continue;
		for (const key of ["action", "tool", "call", "which", "what"]) {
			const spec = props[key] as any;
			const choices = Array.isArray(spec?.enum) ? spec.enum : Array.isArray(spec?.items?.enum) ? spec.items.enum : undefined;
			if (choices?.includes(name)) {
				const arg = key === "what" ? `{"what": [${JSON.stringify(name)}]}` : `{"${key}": ${JSON.stringify(name)}, ...}`;
				return `There is no tool "${name}" here. Call "${t.name}" with ${arg} instead.`;
			}
		}
	}
	return `There is no tool "${name}" here.`;
}

/**
 * Whether a failed `tool_call_update` explicitly reports a permission denial (native Antigravity
 * CLI transitions a denied permission through `in_progress` -> `failed` with `"permission check
 * failed ...: user denied permission ..."` without executing the tool).
 */
export function isPermissionDeniedUpdate(u: unknown): boolean {
	if (!isRecord(u)) return false;
	const texts: string[] = [];
	const collect = (v: unknown, depth = 0) => {
		if (depth > 4) return;
		if (typeof v === "string") {
			texts.push(v);
		} else if (Array.isArray(v)) {
			for (const item of v) collect(item, depth + 1);
		} else if (isRecord(v)) {
			for (const k of ["text", "error", "message", "content"]) {
				if (k in v) collect(v[k], depth + 1);
			}
		}
	};
	collect(u.rawOutput);
	collect(u.content);
	return texts.some((s) => /\b(?:permission check failed|user denied permission)\b/i.test(s));
}

const ANTIGRAVITY_UNKNOWN_TOOL_RE = /^(?:Error invalid tool call:\s*)?unknown tool:?\s*"([^"\r\n]+)"(?:\s*(?:—|--|-)\s*check spelling)?$/;
const ANTIGRAVITY_INVALID_ARGS_RE = /^(?:Error invalid tool call:\s*)?invalid arguments:(?:(?:\r?\n- [^\r\n]+)+|[^\r\n]*; pass a JSON object matching the [^\r\n]+ schema)$/;
const ANTIGRAVITY_LAZY_TOOL_RE = /^(?:Run )?call_mcp_tool\??$|^MCP Tool(?:\s|$)/;

/**
 * Whether a failed `tool_call` / `tool_call_update` from native Antigravity CLI was rejected before
 * execution because the model named a nonexistent tool (e.g. `mcp_pine_schedules` instead of
 * `mcp_pine_pine_schedules`) or passed schema-invalid arguments to `call_mcp_tool` / a non-exec tool.
 * Requires a plain-string `rawOutput` (or text-only `content` when `rawOutput` is absent) so
 * structured command outputs or executed `execute`/`fetch` tools cannot bypass own-tool reporting.
 */
export function isInvalidToolCallUpdate(u: unknown, title?: unknown, kind?: unknown, callName?: unknown): boolean {
	if (!isRecord(u)) return false;
	if (u.rawOutput !== undefined && typeof u.rawOutput !== "string") return false;
	let text: string | undefined;
	if (typeof u.rawOutput === "string") {
		text = u.rawOutput.trim();
	} else if (Array.isArray(u.content)) {
		const texts: string[] = [];
		const collect = (v: unknown, depth = 0) => {
			if (depth > 4) return;
			if (typeof v === "string") texts.push(v);
			else if (Array.isArray(v)) for (const item of v) collect(item, depth + 1);
			else if (isRecord(v)) for (const k of ["text", "error", "message", "content"]) if (k in v) collect(v[k], depth + 1);
		};
		collect(u.content);
		const joined = texts.map((s) => s.trim()).filter(Boolean).join("\n");
		if (joined) text = joined;
	}
	if (!text) return false;
	const k = String(kind ?? "");
	const lazy = callName === "call_mcp_tool" || (typeof title === "string" && ANTIGRAVITY_LAZY_TOOL_RE.test(title));
	const risky = ["execute", "fetch"].includes(k);
	if (risky && !lazy) return false;
	const unknown = text.match(ANTIGRAVITY_UNKNOWN_TOOL_RE);
	if (unknown) {
		const named = unknown[1];
		if (risky) return named === "call_mcp_tool";
		if (typeof callName === "string" && callName) return callName === named;
		if (typeof title === "string" && title) return title === named || title === `Run ${named}` || title === `Run ${named}?`;
		return false;
	}
	return ANTIGRAVITY_INVALID_ARGS_RE.test(text);
}

/** Whether a tool call a program announced is one of pine's, by the names programs give an MCP server's tools. */
export function pineTool(sess: Pick<Sess, "tools">, title: unknown, rawInput?: unknown, callName?: unknown): boolean {
	if (typeof title !== "string") return false;
	const m = title.match(CURSOR_PINE_TITLE_RE) ?? title.match(PINE_TOOL_TITLE_RE) ?? title.match(PINE_SERVER_TITLE_RE);
	if (m) return sess.tools.some((t) => t.name === m[1]);
	return pineLazyTool(sess, title, rawInput, callName);
}

/**
 * What a program meant when it said "refusal", where that is not a refusal: Antigravity says it when the quota of
 * the account it is signed in with is used up (its QUOTA_EXHAUSTED), and for nothing else. Said with "quota
 * exceeded", which pi does not retry.
 */
const REFUSAL_MEANS: Record<string, string> = {
	"antigravity-acp": "quota exceeded. The usage limit of the Google account it is signed in with is used up: try again when it resets.",
};

/** The error of a turn the program ended without an answer. */
export function stopText(harness: string, name: string, reason: string, error?: string): string {
	if (reason === "refusal") return REFUSAL_MEANS[harness] ? `${name} stopped: ${REFUSAL_MEANS[harness]}` : `${name} refused to go on.`;
	return `${name} stopped: ${error ?? reason}`;
}

/** Known single-line Google RPC / Antigravity backend error messages that `agy_acp_server` forwards bare on `end_turn` (optionally followed by a Google action link). */
const ANTIGRAVITY_BARE_API_ERROR_RE =
	/^(?:Requested entity was not found\.?|No capacity available for model \S+(?: on the server)?\.?|User location is not supported for the API use\.?|Individual quota reached\.[^\r\n]*|Internal error encountered\.?|An internal error has occurred\. Please retry[^\r\n]*|The service is currently unavailable\.?|The model is (?:currently )?overloaded\.[^\r\n]*|Deadline expired before operation could complete\.?)(?:(?:\r?\n){2}[^\r\n]*https:\/\/(?:[^/\s]+\.)?google\.com\/\S+)?$/;

const ANTIGRAVITY_NOT_FOUND_RE =
	/^(?:(?:agent execut(?:or|ion) error:\s*)?(?:NOT_FOUND \(code 404\):\s*|Error 404,\s*Message:\s*))?Requested entity was not found\.?(?:,\s*Status:\s*NOT_FOUND[\s\S]*)?$/i;
const ANTIGRAVITY_RETRYABLE_BARE_RE =
	/^(?:No capacity available for model \S+(?: on the server)?\.?|The service is currently unavailable\.?|Deadline expired before operation could complete\.?)$/i;
const ANTIGRAVITY_QUOTA_RE = /\b(?:individual quota reached|quota exceeded|insufficient_quota)\b/i;
const ANTIGRAVITY_KEEP_SESSION_RE = /\buser location is not supported for the api use\b/i;

/**
 * Antigravity reports internal executor/execution errors (fatal toolbox-build or executor-setup failures like
 * `⚠ agent executor error: ...` or `⚠ failed to construct executor: ...`, dropped local-harness connections,
 * native CLI `⚠ <STATUS> (code <N>): ...` errors, and transient or account-level Google RPC errors forwarded
 * bare by `agy_acp_server`) as ordinary `agent_message_chunk` text followed by `stopReason: "end_turn"` instead
 * of a JSON-RPC error. Detect that turn-level error on `antigravity*` harnesses when no thinking or tool calls
 * occurred so Pine fails the run (and lets pi retry transient ones on the same session) instead of completing as `done`.
 */
export function harnessExecutorError(content: AssistantMessage["content"], harness?: string): string | undefined {
	if (harness !== undefined && !harness.startsWith("antigravity")) return undefined;
	let text = "";
	for (const block of content) {
		if (block.type === "toolCall") return undefined;
		if (block.type === "thinking" && block.thinking.trim()) return undefined;
		if (block.type === "text") text += block.text;
	}
	const trimmed = text.trim();
	const m =
		/^(?:⚠\uFE0F?\s*)?((?:agent execut(?:or|ion) error|agent connection was lost and could not be re-established):\s*\S[\s\S]*)$/i.exec(trimmed) ??
		/^⚠\uFE0F?\s*([A-Z][A-Z0-9_]+ \(code \d{3}\):\s*\S[\s\S]*)$/.exec(trimmed) ??
		/^⚠\uFE0F?\s*(failed to construct executor:\s*\S[\s\S]*)$/i.exec(trimmed) ??
		/^(?:⚠\uFE0F?\s*)?(Error \d{3},\s*Message:\s*\S[\s\S]*?,\s*Status:\s*[A-Z][A-Z0-9_]+(?:,\s*Details:\s*[\s\S]*)?)$/.exec(trimmed);
	if (m) return m[1].trim();
	if (ANTIGRAVITY_BARE_API_ERROR_RE.test(trimmed)) return trimmed;
	return undefined;
}

/**
 * Normalize an Antigravity `end_turn` error for `stopText()` and pi's retry classifier:
 * - Quota exhaustion is marked `"quota exceeded"` so pi never retries a 429 quota block, while keeping the session open.
 * - Pre-stream `NOT_FOUND` ("Requested entity was not found.") and bare transient Google RPC errors (capacity,
 *   unavailable, deadline) are framed with `"upstream request failed"` so pi retries them on the open session;
 *   `notFound` lets `consume()` close the session and reopen fresh if retrying the same session fails with `NOT_FOUND` again.
 * - Geo/account precondition errors fail without retrying while keeping the session open for later turns.
 */
export function normalizeHarnessError(err: string): { text: string; keepSession: boolean; notFound: boolean } {
	if (ANTIGRAVITY_QUOTA_RE.test(err)) {
		const text = /quota exceeded/i.test(err) ? err : `quota exceeded: ${err}`;
		return { text, keepSession: true, notFound: false };
	}
	if (ANTIGRAVITY_NOT_FOUND_RE.test(err)) {
		return { text: `upstream request failed (${err})`, keepSession: true, notFound: true };
	}
	if (ANTIGRAVITY_RETRYABLE_BARE_RE.test(err)) {
		return { text: `upstream request failed (${err})`, keepSession: true, notFound: false };
	}
	if (ANTIGRAVITY_KEEP_SESSION_RE.test(err)) {
		return { text: err, keepSession: true, notFound: false };
	}
	return { text: err, keepSession: false, notFound: false };
}

const SCHEMA_MAP_KEYS = new Set(["properties", "$defs", "definitions", "dependentSchemas"]);
const SCHEMA_DATA_KEYS = new Set(["enum", "const", "default", "examples"]);

/**
 * Sanitize a JSON Schema before advertising it over ACP `tools/list`:
 * - Strip regex `pattern` and `patternProperties` keywords (strict Go/RE2 validators such as
 *   Antigravity's toolbox builder reject the entire toolbox on ECMAScript-only regex constructs).
 * - Collapse JSON Schema 2020-12 nullable arrays (`type: ["<T>", "null"]` -> `type: "<T>"`) and
 *   strip `{ type: "null" }` branches from `anyOf`/`oneOf`.
 * pi still validates `tool.parameters` against the full original schema when a tool is called.
 */
export function sanitizeAcpSchema(schema: unknown): unknown {
	if (Array.isArray(schema)) return schema.map(sanitizeAcpSchema);
	if (!schema || typeof schema !== "object") return schema;
	const src = schema as Record<string, unknown>;
	const out: Record<string, unknown> = {};
	let droppedPatternProp = false;
	const collapsed: Array<Record<string, unknown>> = [];
	for (const [k, v] of Object.entries(src)) {
		if (k === "pattern" && typeof v === "string") continue;
		if (k === "patternProperties" && v && typeof v === "object" && !Array.isArray(v)) {
			droppedPatternProp = true;
			continue;
		}
		if (k === "type" && Array.isArray(v)) {
			const nonNull = v.filter((t) => t !== "null");
			out.type = nonNull.length === 1 ? nonNull[0] : nonNull.length > 1 ? nonNull : "null";
			continue;
		}
		if ((k === "anyOf" || k === "oneOf") && Array.isArray(v)) {
			const branches = v.map(sanitizeAcpSchema);
			const nonNull = branches.filter((b) => !(isRecord(b) && b.type === "null"));
			if (nonNull.length < branches.length && nonNull.length === 1 && isRecord(nonNull[0])) {
				collapsed.push(nonNull[0]);
				continue;
			}
			// Collapse object-or-primitive shorthand unions (e.g. `question.options`: `{ label, description } | string`)
			// to the structured object branch so strict schema adapters keep its properties instead of dropping to `{}`.
			const objects = nonNull.filter((b) => isRecord(b) && b.type === "object" && isRecord(b.properties));
			const primitives = nonNull.filter((b) => isRecord(b) && typeof b.type === "string" && ["string", "number", "integer", "boolean"].includes(b.type));
			if (nonNull.length > 1 && objects.length === 1 && objects.length + primitives.length === nonNull.length) {
				collapsed.push(objects[0] as Record<string, unknown>);
				continue;
			}
			out[k] = nonNull.length > 0 ? nonNull : branches;
			continue;
		}
		if (SCHEMA_MAP_KEYS.has(k) && v && typeof v === "object" && !Array.isArray(v)) {
			const mapped: Record<string, unknown> = {};
			for (const [mk, mv] of Object.entries(v as Record<string, unknown>)) mapped[mk] = sanitizeAcpSchema(mv);
			out[k] = mapped;
			continue;
		}
		if (SCHEMA_DATA_KEYS.has(k)) {
			out[k] = v;
			continue;
		}
		out[k] = sanitizeAcpSchema(v);
	}
	for (const branch of collapsed) {
		for (const [bk, bv] of Object.entries(branch)) {
			if (!(bk in out)) out[bk] = bv;
		}
	}
	if (droppedPatternProp && out.additionalProperties === false) delete out.additionalProperties;
	return out;
}

const nonSystem = (messages: Message[]) => messages.filter((m) => m.role !== "system");

/**
 * Slice the messages not yet delivered to an ACP session:
 * - On a fresh session (`seen === 0`), everything after the last assistant message goes as live input while
 *   earlier messages are replayed via `transcript(before)`.
 * - On an active session (`seen > 0`), unseen `user` messages from `seen` onward are always kept even if an
 *   empty/aborted assistant turn (`lastAnswer`) sits after them (e.g. a steered message delivered right as
 *   `sendNow` aborts), while `toolResult` messages are only taken after `lastAnswer` so aborted tool results
 *   from an already-cancelled turn are never re-sent as live results.
 */
export function freshSlice(msgs: readonly Message[], seen: number): Message[] {
	const lastAnswer = msgs.findLastIndex((m) => m.role === "assistant");
	if (seen <= 0) return msgs.slice(lastAnswer + 1);
	const out: Message[] = [];
	for (let i = seen; i < msgs.length; i++) {
		const m = msgs[i];
		if (m.role === "user" || (m.role === "toolResult" && i > lastAnswer)) out.push(m);
	}
	return out;
}

/** The roles and times of messages: what changes when a conversation is taken back or branched, and nothing else. */
function printOf(msgs: Message[]): string {
	return crypto
		.createHash("sha256")
		.update(msgs.map((m) => `${m.role}:${(m as any).timestamp ?? ""}`).join("\n"))
		.digest("base64url");
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === "object" && !Array.isArray(v);
}

/**
 * Run declared tools through pi's `before_provider_request` hook (`options.onPayload`) using a
 * minimal `{ tools }` payload (no `messages`, so prompt-prefix/slot hooks are a no-op) so family
 * router schemas (`src/catalogue.ts`) and shortened declarations reach ACP's `tools/list`.
 */
export async function resolveToolDeclarations(
	tools: Tool[],
	onPayload: SimpleStreamOptions["onPayload"],
	model: Model<any>,
	onError?: (err: unknown) => void,
): Promise<Tool[]> {
	if (!onPayload || !tools.length) return tools;
	const payload = {
		tools: tools.map((t) => ({
			name: t.name,
			description: t.description ?? "",
			input_schema: { type: "object", ...(isRecord(t.parameters) ? t.parameters : {}) },
		})),
	};
	let transformed: unknown;
	try {
		transformed = await onPayload(payload, model);
	} catch (err) {
		onError?.(err);
		return tools;
	}
	const result = transformed === undefined ? payload : transformed;
	const next = isRecord(result) && Array.isArray(result.tools) ? result.tools : undefined;
	if (!next) return tools;
	const out: Tool[] = [];
	for (const d of next) {
		if (!isRecord(d) || typeof d.name !== "string") continue;
		const schema = isRecord(d.input_schema) ? d.input_schema : isRecord(d.parameters) ? d.parameters : undefined;
		out.push({
			name: d.name,
			description: typeof d.description === "string" ? d.description : "",
			parameters: (schema ?? { type: "object" }) as Tool["parameters"],
		});
	}
	return out.length ? out : tools;
}

/** Fingerprint of what the bridge declares in `tools/list`: order-independent, sensitive to added, removed, or changed tool declarations. */
export function toolsPrint(tools: Tool[]): string {
	return crypto
		.createHash("sha256")
		.update(
			JSON.stringify(
				[...tools]
					.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
					.map((t) => [t.name, t.description ?? "", t.parameters ?? null]),
			),
		)
		.digest("base64url");
}

function systemText(messages: Message[]): string {
	const head = getCurrentSystemMessage(messages);
	return head ? getSystemMessageText(head).trim() : "";
}

const hashText = (text: string): string => crypto.createHash("sha256").update(text).digest("base64url");

/** Normalized system-prompt text for change tracking; strips `<project_context>` when `<pine-note>` already tracks instruction files. */
function systemKey(text: string, stripProjectContext: boolean): string {
	if (!stripProjectContext) return text;
	return text.replace(/\n*<project_context>[\s\S]*<\/project_context>\n*/, "\n\n").trim();
}

/** Line-level delta between two system prompts for an active ACP session, or `undefined` when unchanged. */
export function systemDelta(was: string | undefined, now: string): string | undefined {
	if (was === now) return undefined;
	if (!now) return "[pine] Your earlier session instructions no longer hold.";
	if (!was) return `[pine] Updated session instructions:\n${now}`;
	const a = was.split(/\r?\n/);
	const b = now.split(/\r?\n/);
	let p = 0;
	while (p < a.length && p < b.length && a[p] === b[p]) p++;
	let s = 0;
	while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
	const removed = a.slice(p, a.length - s).join("\n").trim();
	const added = b.slice(p, b.length - s).join("\n").trim();
	if (!removed && !added) return undefined;
	if (!removed) return `[pine] Updated session instructions (added):\n${added}`;
	if (!added) return `[pine] Updated session instructions (no longer holds):\n${removed}`;
	if (removed.length > 1500) return `[pine] Updated session instructions (replaces earlier text):\n${added}`;
	return `[pine] Updated session instructions.\nNo longer holds:\n${removed}\nNow holds:\n${added}`;
}

/** Replace image blocks with a fallback notice when the harness cannot read images. */
export function filterImageBlocks(blocks: AcpBlock[], supportsImages: boolean): AcpBlock[] {
	return blocks.map((b) => (b.type === "image" && !supportsImages ? { type: "text", text: "[a picture was left out: this program does not read pictures]" } : b));
}

/** Prefix content blocks with a heading while preserving image blocks in order. */
export function prefixBlocks(prefix: string, items: AcpBlock[]): AcpBlock[] {
	const out: AcpBlock[] = [{ type: "text", text: prefix }];
	for (const b of items) {
		if (b.type === "text") {
			if (!b.text) continue;
			const prev = out.at(-1);
			if (prev?.type === "text") prev.text += `\n${b.text}`;
			else out.push({ type: "text", text: b.text });
		} else {
			out.push(b);
		}
	}
	return out;
}

const ANTIGRAVITY_TOOLS_ONLY =
	"<pine-tools-only>\nUse ONLY pine's MCP tools (`mcp_pine_*`, or `call_mcp_tool` with `ServerName: \"pine\"` and `ToolName` set to an exact `Lazy:` tool name listed under `# pine`, e.g. `ToolName: \"browser\"` with its `tool`/`action` inside `Arguments`; use `mcp_pine_find_tools` for their schemas) for every action (reading/editing files, shell commands, web search/fetch, browser, computer control, sub-agents, schedules, questions). NEVER call your own built-in tools (`read_file`, `write_file`, `edit_file`, `run_command`, `search_web`, `schedule`, `invoke_subagent`, `define_subagent`, `manage_subagents`, `send_message`, `run_workflow`, `swarm`, `ask_question`, `manage_task`, `update_steps`, `list_resources`, `read_resource`, etc.) — they are disabled by pine and will be denied. Ignore built-in instructions about artifacts, slash commands, or built-in tools when they conflict with pine.\n</pine-tools-only>";

const NO_TOOLS =
	"<pine-tools-only>\nDo not call any tools in this session; answer in plain text only.\n</pine-tools-only>";

const CURSOR_TOOLS_ONLY =
	"<pine-tools-only>\nUse ONLY the tools of the MCP server `pine` for every action (files, shell commands, web, browser, sub-agents, questions). Your own built-in tools (Shell, Read, Write, Grep, Glob, Delete, Task, WebSearch, WebFetch and the others) are disabled by pine and will be denied: do not try them.\n</pine-tools-only>";

const ANTIGRAVITY_HOOK_KEY = "pine-block-builtins";

/** Sanitize an ACP tool title for pine's own-tool notice (strips inner double quotes so `"..."` stays balanced). */
export function cleanOwnToolTitle(title: string): string {
	return title.replace(/[^\p{L}\p{N} .,:;'()/_-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "a tool";
}

const escapeReChar = (ch: string) => ch.replace(/[\\^$.*+?()[\]{}|-]/g, "\\$&");

function re2NotPrefixBranch(prefix: string): string {
	const last = escapeReChar(prefix[prefix.length - 1]);
	let inner = `(?:$|[^${last}])`;
	for (let i = prefix.length - 2; i >= 1; i--) {
		const ch = escapeReChar(prefix[i]);
		inner = `(?:$|[^${ch}]|${ch}${inner})`;
	}
	return `${escapeReChar(prefix[0])}${inner}`;
}

function re2NotExactBranch(exact: string): string {
	const last = escapeReChar(exact[exact.length - 1]);
	let inner = `(?:$|[^${last}]|${last}.+)`;
	for (let i = exact.length - 2; i >= 1; i--) {
		const ch = escapeReChar(exact[i]);
		inner = `(?:$|[^${ch}]|${ch}${inner})`;
	}
	return `${escapeReChar(exact[0])}${inner}`;
}

/**
 * RE2-safe regex (no lookahead) matching any non-empty tool name that neither starts with `prefix`
 * nor equals `exact`. Requires `prefix[0] !== exact[0]`.
 */
export function re2NotPrefixOrExact(prefix: string, exact: string): string {
	const p0 = escapeReChar(prefix[0]);
	const e0 = escapeReChar(exact[0]);
	return `^(?:[^${p0}${e0}]|${re2NotPrefixBranch(prefix)}|${re2NotExactBranch(exact)})`;
}

/**
 * Antigravity CLI `PreToolUse` hook entry that hard-blocks every built-in tool while leaving eager
 * `mcp_pine_*` tools untouched (zero hook spawn overhead) and allowing lazy `call_mcp_tool` only for
 * server `"pine"`. Uses pure POSIX `sh` builtins (`printf`, `read`, `case`) so it never depends on
 * Node or external binaries that might sit outside `harnessRoots`.
 */
export function antigravityHooksEntry(): { PreToolUse: Array<{ matcher: string; hooks: Array<{ type: "command"; command: string; timeout: number }> }> } {
	return {
		PreToolUse: [
			{
				matcher: re2NotPrefixOrExact("mcp_pine_", "call_mcp_tool"),
				hooks: [
					{
						type: "command",
						command: `printf '%s\\n' '{"decision":"deny","reason":"Built-in tools are disabled in pine. Use the mcp_pine_* tools instead."}'`,
						timeout: 5,
					},
				],
			},
			{
				matcher: "^call_mcp_tool$",
				hooks: [
					{
						type: "command",
						command: `s=""; while IFS= read -r l || [ -n "$l" ]; do s="$s$l"; done; case "$s" in *'"ServerName":"pine"'*|*'"ServerName": "pine"'*) printf '%s\\n' '{"decision":"allow"}' ;; *) printf '%s\\n' '{"decision":"deny","reason":"Only pine MCP tools are allowed."}' ;; esac`,
						timeout: 5,
					},
				],
			},
		],
	};
}

/**
 * Install/refresh pine's `PreToolUse` built-in blocker in `<harnessHome>/.gemini/config/hooks.json`
 * for native `agy acp` (which ignores `_meta.antigravity.enabledTools: []`).
 */
export function ensureAntigravityHooks(own: string, log?: Pick<Logger, "warn">): boolean {
	return ensureHooksFile(own, [".gemini", "config"], "Antigravity", (existing) => ({ ...existing, [ANTIGRAVITY_HOOK_KEY]: antigravityHooksEntry() }), log);
}

/**
 * Cursor's hooks (cursor.com/docs/reference/hooks): `preToolUse` runs before every tool, whose name is
 * `MCP:<tool>` for a tool of an MCP server and pine's bridge is the only server it has. Everything else is
 * its own and denied, also when the hook itself fails (`failClosed`).
 */
export function cursorHooks(): { version: 1; hooks: { preToolUse: Array<{ matcher: string; command: string; timeout: number; failClosed: true }> } } {
	return {
		version: 1,
		hooks: {
			preToolUse: [
				{
					matcher: "^(?!MCP:)",
					command: `printf '%s\\n' '{"permission":"deny","user_message":"Built-in tools are disabled in pine.","agent_message":"Built-in tools are disabled in pine. Use the tools of the MCP server pine instead."}'`,
					timeout: 5,
					failClosed: true,
				},
			],
		},
	};
}

/** Pine's hooks as the whole of `<harnessHome>/.cursor/hooks.json`: that home is Cursor's under pine and nobody else's. */
export function ensureCursorHooks(own: string, log?: Pick<Logger, "warn">): boolean {
	return ensureHooksFile(own, [".cursor"], "Cursor", () => cursorHooks(), log);
}

/**
 * Write `hooks.json` in a folder of a program's home. Never follows symlinks inside the
 * harness-writable home so a compromised harness cannot redirect the write outside `own`.
 */
function ensureHooksFile(own: string, folders: string[], name: string, next: (existing: Record<string, unknown>) => Record<string, unknown>, log?: Pick<Logger, "warn">): boolean {
	const realOwn = realish(own);
	const ensureRealDir = (dir: string): boolean => {
		try {
			const st = fs.lstatSync(dir);
			if (st.isSymbolicLink() || !st.isDirectory()) {
				log?.warn(`refusing to write ${name} hooks: ${dir} is not a real directory`);
				return false;
			}
		} catch (e: any) {
			if (e?.code !== "ENOENT") {
				log?.warn(`could not inspect ${dir}: ${errText(e)}`);
				return false;
			}
			fs.mkdirSync(dir, { mode: 0o700 });
		}
		return isInside(realOwn, realish(dir));
	};
	let configDir = realOwn;
	for (const folder of folders) {
		configDir = path.join(configDir, folder);
		if (!ensureRealDir(configDir)) return false;
	}
	const file = path.join(configDir, "hooks.json");
	let existing: Record<string, unknown> = {};
	let rawBefore: string | undefined;
	try {
		const st = fs.lstatSync(file);
		if (st.isSymbolicLink() || !st.isFile()) {
			log?.warn(`refusing to write ${name} hooks: ${file} is not a regular file`);
			return false;
		}
		if (!isInside(realOwn, realish(file))) {
			log?.warn(`refusing to write ${name} hooks outside harness home: ${file}`);
			return false;
		}
		rawBefore = fs.readFileSync(file, "utf8");
		const parsed = JSON.parse(rawBefore);
		if (isRecord(parsed)) existing = parsed;
		else log?.warn(`replacing malformed ${name} hooks file ${file}`);
	} catch (e: any) {
		if (e?.code !== "ENOENT") log?.warn(`replacing unreadable ${name} hooks file ${file}: ${errText(e)}`);
	}
	const text = `${JSON.stringify(next(existing), null, "\t")}\n`;
	if (rawBefore === text) return true;
	const tmp = path.join(configDir, `.hooks.json.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`);
	try {
		fs.writeFileSync(tmp, text, { mode: 0o600, flag: "wx" });
		fs.renameSync(tmp, file);
		return true;
	} catch (e) {
		try {
			fs.unlinkSync(tmp);
		} catch {
			// best effort
		}
		log?.warn(`could not write ${name} hooks ${file}: ${errText(e)}`);
		return false;
	}
}

/**
 * Whether an entry runs Google's native Go Antigravity CLI (`antigravity acp ...`) rather than the
 * legacy Python `agy_acp_server` (`.par` / standalone server without the `acp` subcommand).
 */
export function isNativeAntigravityCli(harness: string, entry: Pick<AcpEntry, "command" | "args"> | undefined): boolean {
	if (!harness.startsWith("antigravity") || !entry) return false;
	if (/\.par$/i.test(entry.command) || /(?:^|[/\\])agy[-_]acp[-_]server(?:\.[^/\\]+)?$/i.test(entry.command)) return false;
	return Array.isArray(entry.args) && entry.args.includes("acp");
}

/**
 * Whether an Antigravity harness supports concurrent `session/prompt` takeover for steering images out of
 * MCP tool results. Only the native Go CLI (`antigravity acp ...`) supports concurrent prompt handoff; the
 * legacy Python `agy_acp_server` (`.par` / standalone server without the `acp` subcommand) rejects overlapping
 * prompts with `Concurrent receive_steps() calls are not supported on this connection.`.
 */
export function canSteerMcpImages(harness: string, entry: Pick<AcpEntry, "command" | "args"> | undefined): boolean {
	return isNativeAntigravityCli(harness, entry);
}

/**
 * Prepare MCP responses for held tool calls and optional concurrent steering blocks.
 * When `steerImages` is true (Antigravity, which offloads external MCP images to disk),
 * image blocks from tool results and steered messages are moved into `steerBlocks` for
 * delivery via a concurrent `session/prompt`.
 */
export function planHeldAnswers(
	held: ReadonlyArray<{ name: string; result: McpResult }>,
	words: readonly AcpBlock[],
	opts: { supportsImages: boolean; steerImages: boolean },
): { answers: McpResult[]; steerBlocks: AcpBlock[] } {
	const answers = held.map(({ result }) => ({ ...result, content: [...result.content] }));
	const steerBlocks: AcpBlock[] = [];
	if (opts.steerImages) {
		held.forEach(({ name }, i) => {
			const r = answers[i];
			const imgs = r.content.filter((b) => b.type === "image");
			if (!imgs.length) return;
			const text = r.content.filter((b) => b.type !== "image");
			const note = `[pine] ${imgs.length === 1 ? "The image" : `${imgs.length} images`} returned by ${name} ${imgs.length === 1 ? "is" : "are"} attached in the concurrent message right after this tool result.`;
			r.content = [...text, { type: "text", text: note }];
			steerBlocks.push(...prefixBlocks(`[pine] Image${imgs.length === 1 ? "" : "s"} returned by ${name}:`, imgs));
		});
	}
	const steeredWords = filterImageBlocks([...words], opts.supportsImages);
	const hasSteeredImages = steeredWords.some((b) => b.type === "image");
	if (opts.steerImages && steeredWords.length && (hasSteeredImages || steerBlocks.length)) {
		steerBlocks.push(...prefixBlocks("[Written to you while this ran:]", steeredWords));
		answers.at(-1)?.content.push({ type: "text", text: "\n\n[Written to you while this ran: see the concurrent message right after this tool result.]" });
	} else if (steeredWords.length) {
		answers.at(-1)?.content.push(...prefixBlocks("\n\n[Written to you while this ran:]", steeredWords));
	}
	return { answers, steerBlocks };
}

/** Wait for a promise up to `ms` milliseconds (or until `signal` aborts), never rejecting. */
function waitBrief(done: Promise<void>, ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) return Promise.resolve();
	return new Promise<void>((resolve) => {
		const finish = () => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", finish);
			resolve();
		};
		const timer = setTimeout(finish, ms);
		timer.unref();
		signal?.addEventListener("abort", finish, { once: true });
		void done.then(finish, finish);
	});
}

function userBlocks(m: Message): AcpBlock[] {
	if (m.role !== "user") return [];
	if (typeof m.content === "string") return m.content ? [{ type: "text", text: m.content }] : [];
	return m.content.map((c: any) => (c.type === "image" ? { type: "image", data: String(c.data), mimeType: String(c.mimeType) } : { type: "text", text: String(c.text ?? "") }));
}

function resultOf(m: Message): McpResult {
	if (m.role !== "toolResult") return { content: [] };
	const content = m.content.map((c: any) => (c.type === "image" ? { type: "image" as const, data: String(c.data), mimeType: String(c.mimeType) } : { type: "text" as const, text: String(c.text ?? "") }));
	return { content: content.length ? content : [{ type: "text", text: "(no output)" }], isError: m.isError };
}

/** Default replay budget when the model's window is unknown (~32k tokens at 3 chars/token: 25% of a 128k window). */
export const DEFAULT_REPLAY_CHARS = 96_000;

/** Upper character ceiling for window-sized ACP conversation replay (~65k tokens: stays within harness per-prompt limits even when a harness reports a huge placeholder window). */
export const MAX_REPLAY_CHARS = 200_000;

/** How many characters of an earlier conversation a new ACP session is told: 25% of the model's window at 3 chars/token, capped at 200k. */
export function replayChars(contextWindow?: number): number {
	if (typeof contextWindow !== "number" || !Number.isFinite(contextWindow) || contextWindow <= 0) return DEFAULT_REPLAY_CHARS;
	return Math.min(MAX_REPLAY_CHARS, Math.max(1_024, Math.floor(contextWindow * 0.75)));
}

/** Most recent learned context window for `model` across persisted ACP session notes (ignoring other models and default). */
export function windowOf(notes: Record<string, { at: number; model?: string; context?: { window: number } }>, model: string): number | undefined {
	if (!model || model === DEFAULT_MODEL) return undefined;
	let best: { at: number; window: number } | undefined;
	for (const n of Object.values(notes)) {
		if (n.model !== model || !n.context?.window || !Number.isFinite(n.context.window) || n.context.window <= 0) continue;
		if (!best || n.at > best.at) best = { at: n.at, window: n.context.window };
	}
	return best?.window;
}

/** The words pi opens a conversation's summary with, once it was shortened (`COMPACTION_SUMMARY_PREFIX` of pi-coding-agent). */
const SUMMARY = "The conversation history before this point was compacted";

/** One message as text: what was said, and of each tool call its name, never what it returned. */
function said(m: Message): { role: "user" | "assistant"; text: string } | undefined {
	if (m.role === "user") return { role: "user", text: `[user]\n${userBlocks(m).map((b) => (b.type === "text" ? b.text : "[a picture]")).join("\n")}` };
	if (m.role !== "assistant") return undefined;
	const text = m.content.flatMap((c: any) => (c.type === "text" ? [c.text] : c.type === "toolCall" ? [`(called ${c.name})`] : [])).join("\n");
	return text.trim() ? { role: "assistant", text: `[you]\n${text}` } : undefined;
}

/** Clamp one oversized message to fit within `room` characters, preserving its opening and ending without splitting UTF-16 surrogate pairs. */
function clampPart(text: string, room: number): string {
	if (room <= 0) return "";
	if (text.length <= room) return text;
	const tailSlice = (n: number) => {
		let start = text.length - n;
		if (start > 0 && start < text.length && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) start++;
		return text.slice(start);
	};
	if (room < 60) return room <= 3 ? "[…]".slice(0, room) : `[…]${tailSlice(room - 3)}`;
	const marker = "\n[…]\n";
	let head = Math.floor((room - marker.length) * 0.4);
	if (head > 0 && head < text.length && text.charCodeAt(head - 1) >= 0xd800 && text.charCodeAt(head - 1) <= 0xdbff) head--;
	const tail = room - marker.length - head;
	return `${text.slice(0, head)}${marker}${tailSlice(tail)}`;
}

/**
 * A conversation as text, for a session that takes it up. At most about `max` characters: pi's summary of what came
 * before, if the conversation was shortened, and the newest messages that fit on a user-turn boundary; what is left out is named, with where to read it.
 */
export function transcript(msgs: Message[], max = Infinity, recall?: string): string {
	const parts = msgs.flatMap((m) => said(m) ?? []);
	const hasSummary = parts[0]?.role === "user" && parts[0].text.startsWith(`[user]\n${SUMMARY}`);
	const head = hasSummary ? [Number.isFinite(max) ? clampPart(parts[0].text, Math.floor(max * 0.5)) : parts[0].text] : [];
	let room = Math.max(0, max - (head[0] ? head[0].length + 2 : 0));
	let from = parts.length;
	while (from > head.length && parts[from - 1].text.length + 2 <= room) room -= parts[--from].text.length + 2;
	// Start on a user turn when truncating so replay does not begin mid-turn on an orphaned assistant answer.
	if (from > head.length && from < parts.length && parts[from].role === "assistant") {
		const nextUser = parts.findIndex((p, i) => i > from && p.role === "user");
		if (nextUser >= 0) from = nextUser;
	}
	// Not even the newest message fits: keep its head and tail so the session keeps both framing and the latest context.
	const cut = from === parts.length && from > head.length ? [clampPart(parts[--from].text, room)] : [];
	const skipped = from - head.length;
	const gap = skipped > 0 ? [`[pine] ${skipped} earlier message${skipped === 1 ? " is" : "s are"} left out here${recall ? `; read_conversation with name ${JSON.stringify(recall)} and "before" reads further back` : ""}.`] : [];
	return [...head, ...gap, ...cut, ...parts.slice(from + cut.length).map((p) => p.text)].join("\n\n");
}
