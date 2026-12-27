import { AsyncLocalStorage } from "node:async_hooks";
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { cleanupOf, EXT, loadConfig, mainAgentId, type PineConfig, rawSubscriptions, type RouteConfig, scheduleCountFor, type SourceConfig, sourceFor, SOURCE_TYPES, type SubscriptionConfig, subscriptionCountFor, subscriptionFrom } from "./config.ts";
import crypto from "node:crypto";
import os from "node:os";
import { Value } from "typebox/value";
import { parseEnv } from "node:util";
import { secretName, setEnv, unsetEnv } from "./env-file.ts";
import { editJson } from "./mcp-config.ts";
import { pruneFiles } from "./mime.ts";
import type { SourcePlan, SourceType } from "./source-types.ts";
import type { AgentManager } from "./agents.ts";
import { automationsChanged, type Router } from "./router.ts";
import { type ApprovalRequest, type Approvals, isInside, realish, type Redactor, bin, rootsFor, sandboxArgv, sandboxAvailable, sandboxGuard, sandboxKind, shellEnv } from "./security.ts";
import type { Bus, Kv } from "./store.ts";
import type { PineEvent, Trust } from "./types.ts";
import { errText, type Logger, parseDuration, resolvePath, runAt } from "./util.ts";

/**
 * Event sources and the subscriptions to them.
 *
 * A source is to events what an MCP server is to tools: a named thing in the configuration, global
 * (pine.json) or one agent's own (agent.json), that can report what happens somewhere else: a file
 * arrives, a device says something, a web service calls, a clock strikes. Being configured does
 * nothing. A source starts when the first conversation subscribes to it. A subscription belongs to
 * one conversation of one agent: each event arrives there as a message and wakes the agent into a
 * turn, and what it does with it is in its instructions and in the note it left when it subscribed.
 * Another conversation of the same agent is not subscribed until it subscribes itself. When the
 * last subscriber leaves, the source stops.
 *
 * Events are published as source/<name>/<event> (source/<name>@<agent>/<event> for an agent's own
 * source), so the event log, routes and the UI see them like any other event.
 */

/** What a source module gets. A source is a module whose default export is `(source) => void | Promise<void>`. */
export interface SourceApi {
	/** The name it has in the configuration. */
	name: string;
	/** What it is called in events and addresses: its name, or name@agent for an agent's own source. */
	key: string;
	/** The agent whose own source this is; absent for a source of all agents. */
	agent?: string;
	/** The owning agent's workspace path, when this source belongs to an agent. */
	workspace?: string;
	options: Record<string, any>;
	/** Folder that relative paths in the options are meant from. */
	base: string;
	/** The port of pine's own control API, if it has one. */
	controlPort?: number;
	/** A folder of its own for whatever it has to keep (received files, for example). */
	dataDir: string;
	/** Aborted as soon as a stop is requested, even during setup. */
	signal: AbortSignal;
	log: Logger;
	/**
	 * Report that something happened. `event` is a short word such as "added" or "message".
	 * With `reply`, the answer of an agent that is woken by this event comes back to `onSend`, with
	 * the fields given here (a chat to answer in, for example) next to its `text`.
	 */
	emit(event: string, payload?: Record<string, unknown>, opts?: { persist?: boolean; reply?: Record<string, unknown> }): PineEvent | undefined;
	/**
	 * For a source that can also send: called with an agent's answer to one of its events, and with
	 * what an agent sends through it on its own. Return a short line on what was done; throw to
	 * refuse. The source decides where things may go: it never sends anywhere it was not set up for.
	 */
	onSend(handler: (message: Record<string, any>) => void | string | Promise<void | string>): void;
	/**
	 * For a source that can also be asked: called with what an agent wants to look up through it
	 * (the earlier messages of a channel, for example), and returns it as text. Throw to refuse.
	 * The source decides what may be read, as it decides where it sends: never more than it was
	 * set up for. What it returns is outside content.
	 */
	onRead(handler: (query: Record<string, any>) => string | Promise<string>): void;
	/**
	 * Say in one line how things stand, for whoever lists the sources: who it is connected to,
	 * what it is waiting for. Call it again when that changes.
	 */
	status(line: string): void;
	/** Look at events of the system (read only): "agent/+/started", "approval/requested", ... */
	on(pattern: string | string[], handler: (e: PineEvent) => void | Promise<void>): void;
	/**
	 * Approval requests: put a question of its own to the owner, see the open ones, pass on the owner's answer.
	 * An agent's own source sees and answers that agent's requests and no other's.
	 */
	approvals: {
		/** Ask the owner in pine's UI. Resolves with their answer; no answer in time counts as no. */
		ask(summary: string, why: string): Promise<boolean>;
		/**
		 * The same, with fields the owner has to fill in (`secret: false` for one that may be shown
		 * while it is typed). `by` says who answered: "timeout" when nobody did.
		 */
		request(summary: string, why: string, inputs: Array<{ name: string; label: string; secret?: boolean }>): Promise<{ allow: boolean; by: string; values?: Record<string, string> }>;
		pending(): Array<{ id: string; agent: string; tool: string; summary: string; why: string; remember?: string; task: number; choices?: string[] }>;
		decide(id: string, allow: boolean, by: string, always?: boolean): boolean;
	};
	/**
	 * The owner's reply to an agent's question that this source relayed (`question/asked`): posted as
	 * the owner's message in the conversation that asked, found by the question's task, and answered
	 * through this source to `reply` as a message of theirs would be. A bare number picks that option.
	 * Only for a source that hears the owner alone, with the reply to that exact question; an agent's
	 * own source answers that agent's questions and no other's. False when there is no such question.
	 */
	answerQuestion(question: { task: number; at: number }, text: string, reply: Record<string, unknown>): boolean;
	/**
	 * Look at something again and again, for what cannot report by itself: a web address, a
	 * command, a mailbox. `look` runs once right away and then every `every` ("30s", "5m"), never
	 * twice at the same time, a little earlier or later each round so that sources do not all fire
	 * together. A look that throws is a failed look: the pause grows with each one in a row, and
	 * whoever lists the sources sees since when it fails and why. One poll per source; it stops
	 * with the source, and `signal` is aborted then.
	 *
	 * A look that finds nothing new does nothing at all: no event, nothing stored, nobody woken.
	 */
	poll(every: string | number, look: (signal: AbortSignal) => void | Promise<void>): void;
	/**
	 * Compare a value with what was there at the last look, and remember it. Returns what it was
	 * before when it differs. The first look returns nothing: it is the starting point, not a
	 * change. `slot` keeps several values apart.
	 */
	changed<T = unknown>(value: T, slot?: string): { previous: T } | undefined;
	/**
	 * Run a shell command with the rights of the agent this source belongs to (the main agent for
	 * a source of all agents): in that agent's sandbox, from its workspace, without its owner's
	 * environment. It can do nothing that agent's own shell could not. `output` is what it printed,
	 * errors included. Throws when it cannot be started or takes longer than `timeoutMs` (30 s).
	 */
	exec(command: string, opts?: { timeoutMs?: number; maxBytes?: number; signal?: AbortSignal }): Promise<{ code: number; output: string; truncated: boolean }>;
	/**
	 * Start a command that keeps running and get what it prints, line by line, as it comes: for
	 * `tail -F`, `log stream`, `docker events`. It runs with the same rights as `exec`. Resolves when
	 * the command has ended, with its exit code and the end of what it wrote as errors; rejects
	 * when it cannot be started. It is stopped with the source, or by `signal`.
	 *
	 * Not on Linux: what its sandbox cannot forbid there (making a file that is read as
	 * instructions) is taken away after a command, and a command that runs on has no "after".
	 */
	follow(command: string, onLine: (line: string) => void, opts?: { signal?: AbortSignal }): Promise<{ code: number; error: string }>;
	/** Private storage that survives restarts. Set a key to undefined to delete it. */
	kv: { get<T = unknown>(key: string): T | undefined; set(key: string, value: unknown): void };
	/** Keep this value out of events and messages. */
	secret(value: string | undefined): void;
	/** Image files in this folder may be shown to a model when an event names them in `images`. */
	media(dir: string): void;
	/**
	 * How long a file this source received is kept, in milliseconds: its own `keepDays` option where it has
	 * one, else what the owner's cleanup settings say for the agent it belongs to (`cleanup.receivedDays`).
	 * Asked each time old files are looked for, so a changed setting holds at once. Infinity: never deleted.
	 */
	keepMs(): number;
	/** Receive POST /hook/<name> on the control API's port. Throw `refuse(status, message)` to turn a request away. */
	http(handler: (req: { headers: Record<string, string | string[] | undefined>; body: Buffer }) => void | Promise<void>): void;
	onStop(fn: () => void | Promise<void>): void;
}

export type PineSource = (source: SourceApi) => void | Promise<void>;

/** What pine's .env holds, read when asked: an entry the owner just added counts at once. */
function envFile(home: string): Record<string, string> {
	try {
		return parseEnv(fs.readFileSync(path.join(home, ".env"), "utf8")) as Record<string, string>;
	} catch {
		return {};
	}
}

/** An error a webhook handler throws to answer with that HTTP status. */
export function refuse(status: number, message: string): Error {
	return Object.assign(new Error(message), { status });
}

export interface SourceInfo {
	name: string;
	/** "global", or the agent it belongs to. */
	scope: string;
	type: string;
	description?: string;
	trust: string;
	running: boolean;
	error?: string;
	/** What the source says about itself while it runs: who it is connected to, what it waits for. */
	status?: string;
	/** Who listens: "agent" for its main conversation, "agent/conversation" for another. */
	subscribers: string[];
	/** Topic prefix of its events. */
	topic: string;
	last?: { ts: number; topic: string };
	events: number;
}

interface Running {
	ended: AbortController;
	stopHook?: symbol;
	stops: Array<() => void | Promise<void>>;
	hook?: (req: { headers: Record<string, string | string[] | undefined>; body: Buffer }) => void | Promise<void>;
	send?: (message: Record<string, any>) => void | string | Promise<void | string>;
	read?: (query: Record<string, any>) => string | Promise<string>;
}

/** The settings every source has, whatever its type. A type's options cannot have these names. */
/**
 * The conversation name that stands for "a new one for every event": the agent is woken in a conversation of its
 * own, started empty and closed when it has answered, so that a source that reports all day does not pile up in one.
 */
export const FRESH = "new";
const RESERVED_OPTIONS = ["type", "use", "description", "agents", "trust", "start", "enabled", "session"];

/** How a source that polls is doing: when it last looked, and since when looks fail. */
interface Polling {
	ok?: number;
	fails: number;
	since?: number;
	error?: string;
}

/** The longest pause between two looks of a source whose looks keep failing (or its own interval, if that is longer). */
const POLL_BACKOFF_MAX = 15 * 60_000;

/** The longest line a followed command hands on. */
const FOLLOW_LINE = 4000;

const clock = (ts: number) => new Date(ts).toTimeString().slice(0, 8);

/** Where the answers to a source's events are published; the source host passes them to the source. */
const outTopic = (key: string) => `out/source/${key}`;

export class SourceHost {
	private cfg: PineConfig;
	private bus: Bus;
	private kv: Kv;
	private redactor: Redactor;
	private router: Router;
	private log: Logger;
	private httpEnabled: boolean;
	private running = new Map<string, Running>();
	private stopHook = new AsyncLocalStorage<symbol>();
	private transitions = new Map<string, { start: boolean; run: Running; job: Promise<void> }>();
	private stopped = false;
	private errors = new Map<string, string>();
	private statuses = new Map<string, string>();
	private polls = new Map<string, Polling>();
	private seen = new Map<string, { ts: number; topic: string; count: number }>();
	private off?: () => void;
	private offOut?: () => void;
	private approvals?: Approvals;
	/** Called after an agent's pause state changes, so the scheduler can pause or resume its schedules too. */
	onSubscriptionsPaused?: (agentId: string, paused: boolean) => void;
	/** Where the owner's reply to a relayed question goes: the conversation that asked. */
	private questions?: Pick<AgentManager, "answerQuestion">;
	private globalRoutes = new Map<string, { sub: SubscriptionConfig; source: SourceConfig; trust: Trust }>();
	/** Where each running source keeps the files it received (`media`), by the source's key. */
	private media = new Map<string, string[]>();
	/** Every source type there is: pine's own and the ones pine.json registers. `type` is what the module says about itself. */
	private types = new Map<string, { file: string; type?: SourceType }>();

	constructor(deps: { cfg: PineConfig; bus: Bus; kv: Kv; redactor: Redactor; router: Router; log: Logger; http: boolean; approvals?: Approvals; questions?: Pick<AgentManager, "answerQuestion"> }) {
		this.approvals = deps.approvals;
		this.questions = deps.questions;
		this.cfg = deps.cfg;
		this.bus = deps.bus;
		this.kv = deps.kv;
		this.redactor = deps.redactor;
		this.router = deps.router;
		this.log = deps.log;
		this.httpEnabled = deps.http;
	}

	/** Every configured source with its key: global ones by name, an agent's own as name@agent. */
	private all(): Array<{ key: string; name: string; scope: string; source: SourceConfig }> {
		return [
			...Object.entries(this.cfg.sources).map(([name, source]) => ({ key: name, name, scope: "global", source })),
			...Object.values(this.cfg.agents).flatMap((a) => Object.entries(a.sources).map(([name, source]) => ({ key: `${name}@${a.id}`, name, scope: a.id, source }))),
		];
	}

	private entry(key: string): { name: string; source: SourceConfig } | undefined {
		const at = key.indexOf("@");
		const name = at < 0 ? key : key.slice(0, at);
		const sources = at < 0 ? this.cfg.sources : this.cfg.agents[key.slice(at + 1)]?.sources;
		return sources && Object.hasOwn(sources, name) ? { name, source: sources[name] } : undefined;
	}

	/** Every folder a running source keeps received files in: where an event's picture may lie. */
	get mediaRoots(): string[] {
		return [...this.media.values()].flat();
	}

	/**
	 * The folders of received files that are an agent's to read: those of its own sources and of
	 * the sources one of its conversations, or a subscription for all agents, subscribes it to.
	 * Another agent's source is never among them: nobody else can be subscribed to it.
	 */
	filesFor(agentId: string): string[] {
		const agent = this.cfg.agents[agentId];
		if (!agent) return [];
		const keys = new Set(Object.keys(agent.sources).map((name) => `${name}@${agentId}`));
		for (const sub of [...agent.subscribe, ...this.cfg.subscribe]) {
			const found = sourceFor(this.cfg, agentId, sub.source);
			if (found) keys.add(found.key);
		}
		return [...keys].flatMap((key) => this.media.get(key) ?? []);
	}

	/** Whether a route listens to this source by its name (source/<key>/...): then it runs, as for a subscriber. */
	private routed(key: string): boolean {
		return this.cfg.routes.some((r) => r.on.some((p) => p.split("/")[0] === "source" && p.split("/")[1] === key));
	}

	/** Whether this source has a reason to run: configured as always, subscribed by an unpaused agent, or named by a route. */
	private shouldRun(key: string, source: SourceConfig): boolean {
		return source.enabled && (source.start === "always" || this.hasActiveSubscribers(key) || this.routed(key));
	}

	/** Whether at least one unpaused agent listens to this source (directly or through a global subscription). */
	private hasActiveSubscribers(key: string): boolean {
		if (Object.values(this.cfg.agents).some((a) => !a.subscriptionsPaused && a.subscribe.some((sub) => sourceFor(this.cfg, a.id, sub.source)?.key === key))) return true;
		return this.cfg.subscribe.some((sub) => sub.source === key && this.reached(sub).length > 0);
	}

	/** Routes came or went: a source a route now listens to is started, one nothing wants any more is stopped. */
	async routesChanged(): Promise<void> {
		for (const { key, source } of this.all()) {
			if (source.enabled && this.routed(key)) await this.ensure(key);
			else if (this.running.has(key) || this.transitions.has(key)) await this.settle(key);
		}
	}

	private subscribersOf(key: string): string[] {
		const own = Object.values(this.cfg.agents).flatMap((a) => a.subscribe.filter((sub) => sourceFor(this.cfg, a.id, sub.source)?.key === key).map((sub) => (sub.session === "main" ? a.id : sub.session === FRESH ? `${a.id} (a fresh conversation for every event)` : `${a.id}/${sub.session}`)));
		return this.cfg.subscribe.some((sub) => sub.source === key) ? ["all agents", ...own] : own;
	}

	/** The unpaused agents a subscription for everyone reaches: those that can use the source and have no entry of their own for their main conversation. */
	private reached(sub: SubscriptionConfig): string[] {
		return Object.values(this.cfg.agents)
			.filter((a) => !a.subscriptionsPaused && sourceFor(this.cfg, a.id, sub.source)?.scope === "global" && !a.subscribe.some((x) => x.source === sub.source && x.session === sub.session))
			.map((a) => a.id);
	}

	/** How many enabled event subscriptions apply to an agent (its own plus inherited global ones), and whether it is paused. */
	subscriptionSummary(agentId: string): { count: number; paused: boolean } {
		const agent = this.cfg.agents[agentId];
		if (!agent) return { count: 0, paused: false };
		return { count: subscriptionCountFor(this.cfg, agentId), paused: agent.subscriptionsPaused };
	}

	/** Clear `subscriptionsPaused` once an agent has no remaining subscriptions or schedules, so future ones start live. */
	private clearPausedIfEmpty(agentId: string): void {
		const agent = this.cfg.agents[agentId];
		if (!agent?.subscriptionsPaused || subscriptionCountFor(this.cfg, agentId) > 0 || scheduleCountFor(this.cfg, agentId) > 0) return;
		agent.subscriptionsPaused = false;
		editJson(path.join(agent.dir, "agent.json"), (json) => {
			delete json.subscriptionsPaused;
		});
	}

	/**
	 * Pause or resume an agent's event subscriptions and schedules without removing them or asking again.
	 * While paused, its subscription and schedule routes are taken off the router, sources with no other
	 * active listener stop, and its own schedules do not fire; on resume, everything starts back up.
	 */
	async setSubscriptionsPaused(agentId: string, paused: boolean): Promise<{ count: number; paused: boolean }> {
		const agent = this.cfg.agents[agentId];
		if (!agent) throw new Error(`unknown agent "${agentId}"`);
		if (agent.subscriptionsPaused === paused) return this.subscriptionSummary(agentId);
		editJson(path.join(agent.dir, "agent.json"), (json) => {
			if (paused) json.subscriptionsPaused = true;
			else delete json.subscriptionsPaused;
		});
		agent.subscriptionsPaused = paused;
		const affected = new Set<string>();
		for (const sub of agent.subscribe) {
			const found = sourceFor(this.cfg, agentId, sub.source);
			if (found) affected.add(found.key);
			if (paused) this.router.remove(this.routeName(agentId, sub));
			else if (found?.source.enabled) this.router.add(this.route(agentId, found.key, found.source, sub));
		}
		for (const sub of this.cfg.subscribe) {
			const found = sourceFor(this.cfg, agentId, sub.source);
			if (found?.scope === "global") affected.add(found.key);
		}
		this.wireGlobal();
		for (const key of affected) {
			if (paused) {
				await this.settle(key);
			} else {
				const entry = this.entry(key);
				if (entry && this.shouldRun(key, entry.source)) await this.ensure(key);
			}
		}
		this.onSubscriptionsPaused?.(agentId, paused);
		automationsChanged(this.bus);
		this.log.info(`${agentId} subscriptions and schedules ${paused ? "paused" : "resumed"}`);
		return this.subscriptionSummary(agentId);
	}

	/** (Re)build the routes of the subscriptions for everyone. Called whenever any subscription changes, since an agent's own entry takes the place of the general one. */
	private wireGlobal(): void {
		// Replacing an unrelated route would discard its pending debounce or throttle batch.
		const keep = new Set<string>();
		for (const sub of this.cfg.subscribe) {
			const source = this.cfg.sources[sub.source];
			if (!source?.enabled) continue;
			for (const agentId of this.reached(sub)) {
				const name = `sub:*:${agentId}:${sub.source}${sub.session === "main" ? "" : `:${sub.session}`}`;
				keep.add(name);
				const was = this.globalRoutes.get(name);
				if (was?.sub === sub && was.source === source && was.trust === source.trust) continue;
				this.router.add({ ...this.route(agentId, sub.source, source, sub), name });
				this.globalRoutes.set(name, { sub, source, trust: source.trust });
			}
		}
		for (const name of this.globalRoutes.keys()) {
			if (keep.has(name)) continue;
			this.router.remove(name);
			this.globalRoutes.delete(name);
		}
	}

	/** Read what each source type says about itself. A type whose module does not load is left out, with a line in the log. */
	private async loadTypes(): Promise<void> {
		const files: Record<string, string> = { ...Object.fromEntries(SOURCE_TYPES.map((t) => [t, path.join(import.meta.dirname, "sources", `${t}${EXT}`)])), ...this.cfg.sourceTypes };
		for (const [name, file] of Object.entries(files)) {
			try {
				const mod: any = await import(pathToFileURL(file).href);
				const type: SourceType | undefined = mod.type && typeof mod.type === "object" && mod.type.options ? mod.type : undefined;
				this.types.set(name, { file, type });
				if (!type && !SOURCE_TYPES.includes(name)) this.log.warn(`source type ${name}: ${file} exports no "type" with a schema of the options, so agents cannot set one up by tool call`);
			} catch (e) {
				this.log.error(`source type ${name} could not be loaded from ${file}: ${errText(e)}`);
			}
		}
	}

	/** The source types an agent can set up by tool call: name, what it is for, and the schema of its options. */
	typeList(): Array<{ name: string; summary: string; options: any }> {
		return [...this.types].flatMap(([name, t]) => (t.type ? [{ name, summary: t.type.summary, options: t.type.options }] : []));
	}

	/** Where the source types that were registered while pine ran are kept: in pine's home, which no agent can write. */
	private typeDir = () => path.join(this.cfg.home, "sources");

	/** The registered source types that are not pine's own, with what uses each. */
	ownTypes(): Array<{ name: string; file: string; summary?: string; usedBy: string[] }> {
		return Object.entries(this.cfg.sourceTypes).map(([name, file]) => ({ name, file, summary: this.types.get(name)?.type?.summary, usedBy: this.all().filter((s) => s.source.type === name).map((s) => s.key) }));
	}

	/**
	 * Register a new source type from the text of its module. The text is copied into pine's home
	 * first, and it is that copy that is loaded and runs from then on: what an agent wrote and the
	 * owner confirmed cannot be changed afterwards. A module that does not load or does not describe
	 * itself is not registered, and nothing of it stays.
	 *
	 * This runs the module inside the daemon. Whoever calls it has the owner's yes for exactly this text.
	 */
	async addType(name: string, code: string): Promise<{ name: string; summary: string; options: string; file: string }> {
		if (!/^[a-z][a-z0-9_-]{0,39}$/.test(name)) throw new Error(`"${name}" is not a usable type name: lowercase letters, digits, - and _, starting with a letter`);
		if (SOURCE_TYPES.includes(name)) throw new Error(`"${name}" is one of pine's own types`);
		if (this.cfg.sourceTypes[name]) throw new Error(`a source type "${name}" is registered already. Remove it first (remove_source_type) to put another in that place`);
		fs.mkdirSync(this.typeDir(), { recursive: true, mode: 0o700 });
		// The name carries what is in it: Node loads a file once, so a later version must be another file.
		const file = path.join(this.typeDir(), `${name}.${crypto.createHash("sha256").update(code).digest("hex").slice(0, 10)}.ts`);
		fs.writeFileSync(file, code, { mode: 0o600 });
		let type: SourceType;
		try {
			const mod: any = await import(pathToFileURL(file).href);
			if (typeof mod.default !== "function") throw new Error("it has no default export function, which is what starts a source");
			type = mod.type;
			if (!type || typeof type !== "object" || typeof type.summary !== "string" || !type.summary.trim()) throw new Error('it exports no "type" with a "summary": one line on what such a source reports');
			const schema: any = type.options;
			if (!schema || schema.type !== "object" || typeof schema.properties !== "object") throw new Error('the module\'s "type.options" must be a JSON schema of an object: { type: "object", properties: { ... } }');
			const taken = Object.keys(schema.properties).filter((k) => RESERVED_OPTIONS.includes(k));
			if (taken.length) throw new Error(`an option cannot be called ${taken.join(", ")}: every source has a setting of that name already`);
			if (type.plan !== undefined && typeof type.plan !== "function") throw new Error('"type.plan" must be a function');
			describeOptions(schema);
		} catch (e) {
			fs.rmSync(file, { force: true });
			throw new Error(`the module is not a source type: ${errText(e)}`);
		}
		editJson(path.join(this.cfg.home, "pine.json"), (json) => {
			json.sourceTypes = { ...(json.sourceTypes ?? {}), [name]: `./sources/${path.basename(file)}` };
		});
		this.cfg.sourceTypes[name] = file;
		this.types.set(name, { file, type });
		this.log.info(`source type ${name} registered (${file})`);
		return { name, summary: type.summary, options: describeOptions(type.options), file };
	}

	/** Take a registered source type out again. Not while a source of that type exists. */
	removeType(name: string): void {
		if (SOURCE_TYPES.includes(name)) throw new Error(`"${name}" is one of pine's own types and stays`);
		const file = this.cfg.sourceTypes[name];
		if (!file) throw new Error(`there is no registered source type "${name}". Registered: ${Object.keys(this.cfg.sourceTypes).join(", ") || "none"}`);
		const used = this.all().filter((s) => s.source.type === name).map((s) => s.name);
		if (used.length) throw new Error(`the source${used.length === 1 ? "" : "s"} ${used.join(", ")} ${used.length === 1 ? "is" : "are"} of that type. Remove ${used.length === 1 ? "it" : "them"} first`);
		editJson(path.join(this.cfg.home, "pine.json"), (json) => {
			delete json.sourceTypes?.[name];
			if (json.sourceTypes && !Object.keys(json.sourceTypes).length) delete json.sourceTypes;
		});
		// Only the copy pine made itself, which carries the text's hash in its name. A module the owner
		// registered by hand is theirs to delete, also when it lies in the same folder.
		if (path.dirname(file) === this.typeDir() && new RegExp(`^${name}\\.[0-9a-f]{10}\\.ts$`).test(path.basename(file))) fs.rmSync(file, { force: true });
		delete this.cfg.sourceTypes[name];
		this.types.delete(name);
		this.log.info(`source type ${name} removed`);
	}

	/** The name a secret option of a source gets in .env. */
	/** A value the owner typed into a dialog is a secret from here on: kept out of events and logs. */
	keepOut(values: string[]): void {
		this.redactor.add(values.filter(Boolean));
	}

	private envName(name: string, agentId: string | undefined, option: string): string {
		return secretName("SOURCE", name, agentId, option);
	}

	/**
	 * Work out what setting up a source of a type with these options would mean. The options are
	 * checked against the schema the type exposes, then the type itself says what it would do.
	 * Nothing is written.
	 */
	propose(agentId: string, name: string, typeName: string, raw: unknown, forAll = false, ask: string[] = []): SourcePlan & { secrets: string[]; needs: Array<{ name: string; label: string }> } {
		const agent = this.cfg.agents[agentId];
		if (!agent) throw new Error(`unknown agent "${agentId}"`);
		const known = this.typeList();
		const type = this.types.get(typeName)?.type;
		if (!type) throw new Error(`unknown type "${typeName}". Types: ${known.map((t) => t.name).join(", ")}`);
		let options: any = raw ?? {};
		if (typeof options === "string") {
			try {
				options = JSON.parse(options);
			} catch {
				throw new Error(`"options" must be an object, for example ${JSON.stringify(example(type.options))}`);
			}
		}
		if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error(`"options" must be an object, for example ${JSON.stringify(example(type.options))}`);
		// A secret is not the agent's to give: one that is required and missing, or that the agent
		// names in `ask`, the owner types into pine's own dialog. Until then it is simply not there.
		const props: Record<string, any> = (type.options as any).properties ?? {};
		const secretKeys = Object.keys(props).filter((k) => props[k]?.secret === true);
		const unknownAsk = ask.filter((k) => !secretKeys.includes(k));
		if (unknownAsk.length) throw new Error(`"ask" is for the secret options of a ${typeName} source (${secretKeys.join(", ") || "it has none"}), not for ${unknownAsk.join(", ")}`);
		options = { ...options };
		for (const k of secretKeys) if (options[k] === "" || options[k] === null) delete options[k];
		// (Required by the schema, named by the agent, or needed with these very options, which the type says.)
		const wanted = type.needs?.(options) ?? [];
		const needs = secretKeys.filter((k) => options[k] === undefined && (ask.includes(k) || ((type.options as any).required ?? []).includes(k) || wanted.includes(k))).map((k) => ({ name: k, label: `${k}: ${props[k].description ?? "a secret"}` }));
		// One that is in pine's .env already is given by name; its value is looked up here, for the type to check, and never shown.
		const refs: Record<string, string> = {};
		for (const k of secretKeys) {
			const m = typeof options[k] === "string" ? /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(options[k]) : null;
			if (!m) continue;
			const value = envFile(this.cfg.home)[m[1]];
			if (!value) throw new Error(`there is no ${m[1]} in pine's .env file. Your owner adds a line ${m[1]}=... to ${path.join(this.cfg.home, ".env")}, or you leave "${k}" out and pine asks them for it`);
			refs[k] = options[k];
			options[k] = value;
		}
		const wrong = [...Value.Errors(type.options, options)]
			.flatMap((e: any) => {
				if (e.keyword === "boolean") return [];
				if (e.keyword === "additionalProperties") return [`there is no option ${(e.params?.additionalProperties ?? []).join(", ")}`];
				if (e.keyword === "required") {
					const absent = ((e.params?.requiredProperties ?? []) as string[]).filter((k) => !needs.some((n) => n.name === k));
					return absent.length ? [`${absent.join(", ")} is missing`] : [];
				}
				return [`${String(e.instancePath ?? "").replace(/^\//, "") || "options"} ${e.message}`];
			})
			.slice(0, 6);
		if (wrong.length) throw new Error(`these options do not fit a ${typeName} source: ${wrong.join("; ")}. It takes: ${describeOptions(type.options)}`);
		const setup = {
			name,
			key: forAll ? name : `${name}@${agent.id}`,
			agent: agent.id,
			workspace: agent.workspace,
			home: this.cfg.home,
			controlPort: this.cfg.http?.port,
			resolve: (p: string) => realish(p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : path.isAbsolute(p) ? p : path.join(agent.workspace, p)),
			random: (bytes: number) => crypto.randomBytes(bytes).toString("base64url"),
			envName: (option: string) => this.envName(name, forAll ? undefined : agent.id, option),
		};
		const plan = type.plan ? type.plan(options, setup) : { options, does: [`start a ${typeName} source with ${JSON.stringify(redact(type.options, options))}`], opens: true };
		// What came from .env stays there: the entry keeps the name, not the value.
		plan.options = { ...plan.options, ...refs };
		const secrets = Object.entries<any>(props).filter(([key, schema]) => schema?.secret === true && typeof plan.options[key] === "string" && plan.options[key] && !refs[key]).map(([key]) => key);
		return { ...plan, secrets, needs };
	}

	async start(): Promise<void> {
		this.stopped = false;
		await this.loadTypes();
		if (this.stopped) return;
		this.off = this.bus.subscribe("source/#", (e) => {
			const key = e.topic.split("/")[1];
			if (!key || (!this.running.has(key) && !this.entry(key))) return;
			const s = this.seen.get(key);
			this.seen.set(key, { ts: e.ts, topic: e.topic, count: (s?.count ?? 0) + 1 });
		}, "sources");
		// An agent's answer to a source's event, on its way back out through that source.
		this.offOut = this.bus.subscribe("out/source/+", async (e) => {
			const key = e.topic.split("/")[2];
			const send = this.running.get(key)?.send;
			if (!send) return;
			try {
				await send((e.payload ?? {}) as Record<string, any>);
			} catch (err) {
				this.log.warn(`source ${key} could not send`, errText(err));
			}
		}, "sources-out");
		for (const agent of Object.values(this.cfg.agents)) {
			if (agent.subscriptionsPaused) continue;
			for (const sub of agent.subscribe) {
				const found = sourceFor(this.cfg, agent.id, sub.source);
				if (found?.source.enabled) this.router.add(this.route(agent.id, found.key, found.source, sub));
			}
		}
		this.wireGlobal();
		for (const { key, source } of this.all()) {
			if (this.shouldRun(key, source)) await this.ensure(key);
		}
	}

	async stop(): Promise<void> {
		this.stopped = true;
		this.off?.();
		this.offOut?.();
		this.globalRoutes.clear();
		const active = new Set([...this.transitions.keys(), ...this.running.keys()]);
		await Promise.all([...active].map((key) => this.halt(key)));
	}

	private routeName = (agentId: string, sub: Pick<SubscriptionConfig, "source" | "session">) => `sub:${agentId}:${sub.source}:${sub.session}`;

	/** What a subscription amounts to: this source's events become turns of that agent in that conversation. */
	private route(agentId: string, key: string, source: SourceConfig, sub: SubscriptionConfig): RouteConfig {
		const name = sub.source;
		const what = `${source.type ?? "custom"}${source.description ? `: ${source.description}` : ""}`;
		const type = source.type ? this.types.get(source.type)?.type : undefined;
		// Somebody writing to the agent through the source: their words are the message, not a report about one.
		const talk = type?.talks
			? {
					prompt: sub.prompt ?? "{{payload.text}}",
					label: `${name}: {{payload.name}}`,
					preface: `[${source.trust === "owner" ? "Your owner wrote" : "Somebody wrote"} this to you through "${name}" (${what}). Your answer is sent back there, so write it for that reader.${sub.note ? ` Your note for this subscription: ${sub.note}` : ""}]`,
				}
			: {};
		return {
			name: this.routeName(agentId, sub),
			on: [`source/${key}/#`],
			when: sub.when,
			debounceMs: sub.debounceMs,
			// A subscription that waits for quiet is not held back by the default as well: a burst that ended would
			// then wait out a pause too before it reached the agent.
			throttleMs: (type?.talks || sub.debounceMs) && sub.throttleDefault ? undefined : sub.throttleMs || undefined,
			// One bucket per subscription, whatever the event is called.
			key: "subscription",
			// Background subscriptions stay below interactive owner prompts (10) so event bursts cannot
			// starve direct chat; interactive talk sources (Telegram, etc.) stay responsive at 8.
			priority: type?.talks ? 8 : 0,
			agent: agentId,
			session: sub.session,
			prompt: sub.prompt,
			// A report about a message (a mail, a line in a channel) is shown whole: who wrote it and where is not in its text.
			whole: Boolean(type && !type.talks),
			preface: `[You are subscribed to the event source "${name}" (${what}), and what it has just reported is below.${sub.note ? ` Your note for this subscription: ${sub.note}` : " Act on it as your instructions say."} If nothing needs doing, say so in one line.]`,
			label: `${name}: {{topic}}`,
			...talk,
			// Where an answer goes is the event's to say: a source that can send asks for it, the others do not.
			// The agent subscribed in a conversation with its owner, and that is where it is woken, with
			// the tools it has there. What a source that is not the owner's reports is outside content
			// in that conversation, like a page the agent read. `separate` keeps such events out of it:
			// then the event's own trust decides, which means a conversation and a tool set apart.
			...(sub.separate ? {} : { trust: "owner" as const, taint: source.trust === "owner" ? undefined : `an event from the source "${name}"` }),
		};
	}

	/** Join an identical request; a restart must wait for the old instance to release its port and poll. */
	private transition(key: string, start: boolean, change: (run: Running) => Promise<void>): Promise<void> {
		const pending = this.transitions.get(key);
		if (pending?.start === start) return pending.job;
		if (!pending && this.running.has(key) === start) return Promise.resolve();
		const run = start ? { stops: [], ended: new AbortController() } : (pending?.run ?? this.running.get(key)!);
		const job = (pending?.job ?? Promise.resolve()).then(() => change(run)).finally(() => {
			if (this.transitions.get(key)?.job === job) this.transitions.delete(key);
		});
		this.transitions.set(key, { start, run, job });
		// Cleanup waits for setup to finish, but setup may be waiting for an approval. Cancel that wait now.
		if (!start) run.ended.abort();
		return job;
	}

	private ensure(key: string): Promise<void> {
		return this.transition(key, true, async (run) => {
			if (this.stopped || run.ended.signal.aborted) return;
			const entry = this.entry(key);
			if (!entry?.source.enabled) return;
			try {
				await this.launch(key, entry.name, entry.source, run);
				if (run.ended.signal.aborted) return;
				this.running.set(key, run);
				this.log.info(`source ${key} started`);
				if (this.errors.delete(key)) automationsChanged(this.bus);
			} catch (e) {
				if (run.ended.signal.aborted) return;
				// A source that cannot start must not take the daemon down: the rest keeps working, and the reason is shown.
				this.errors.set(key, errText(e));
				this.log.warn(`source ${key} could not start`, errText(e));
				automationsChanged(this.bus);
			} finally {
				if (!this.running.has(key)) await this.cleanup(key, run);
			}
		});
	}

	private async launch(key: string, name: string, source: SourceConfig, run: Running): Promise<void> {
		const known = source.type ? (this.types.get(source.type)?.file ?? (SOURCE_TYPES.includes(source.type) ? path.join(import.meta.dirname, "sources", `${source.type}${EXT}`) : this.cfg.sourceTypes[source.type])) : undefined;
		if (source.type && !known) throw new Error(`there is no source type "${source.type}"`);
		const file = known ?? resolvePath(String(source.use), source.base);
		const mod: any = await import(pathToFileURL(file).href);
		const { signal } = run.ended;
		signal.throwIfAborted();
		const setup: PineSource | undefined = typeof mod.default === "function" ? mod.default : undefined;
		if (!setup) throw new Error(`${file} has no default export function`);
		const dataDir = this.dataDirFor(key);
		fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
		const lifetime = (other?: AbortSignal) => other && other !== signal ? AbortSignal.any([other, signal]) : signal;
		const prefix = `source:${key}:`;
		// A stop hook may save a final checkpoint after an await. An approval settling at the same time must not write.
		const canStore = () => !signal.aborted || (run.stopHook !== undefined && this.stopHook.getStore() === run.stopHook);
		// An agent's own source is that agent's: another agent's questions are not shown there, nor answered from there.
		const owner = key.includes("@") ? key.slice(key.lastIndexOf("@") + 1) : undefined;
		const ownerWorkspace = owner && Object.hasOwn(this.cfg.agents, owner) ? this.cfg.agents[owner].workspace : undefined;
		const open = () => signal.aborted ? [] : (this.approvals?.pending() ?? []).filter((r) => owner === undefined || r.agent === owner || r.of === owner);
		const request = async (summary: string, why: string, inputs?: ApprovalRequest["inputs"]) => {
			if (!this.approvals) return { allow: false, by: "nobody" };
			const answer = await this.approvals.request({ agent: `${name} (event source)`, of: owner, task: 0, tool: source.type ?? name, summary, why, inputs }, signal);
			return signal.aborted ? { allow: false, by: "aborted" } : answer;
		};
		const api: SourceApi = {
			name,
			key,
			agent: owner,
			workspace: ownerWorkspace,
			options: source.options,
			base: source.base,
			controlPort: this.cfg.http?.port,
			dataDir,
			signal,
			log: this.log.child(key),
			emit: (event, payload, opts) => {
				if (signal.aborted) return;
				if (!/^[a-z][a-z0-9_-]{0,39}$/.test(event)) throw new Error(`source ${key}: "${event}" is not a usable event name`);
				return this.bus.publish(`source/${key}/${event}`, payload ?? {}, { source: `source:${key}`, trust: source.trust, persist: opts?.persist, reply: opts?.reply ? { topic: outTopic(key), payload: opts.reply } : undefined });
			},
			onSend: (handler) => void (run.send = handler),
			onRead: (handler) => void (run.read = handler),
			status: (line) => {
				if (!signal.aborted) this.statuses.set(key, String(line).slice(0, 300));
			},
			on: (pattern, handler) => {
				if (signal.aborted) return;
				const off = this.bus.subscribe(pattern, async (e) => {
					if (signal.aborted) return;
					try {
						await handler(e);
					} catch (err) {
						this.log.warn(`source ${key} failed on ${e.topic}`, errText(err));
					}
				}, `source:${key}`);
				run.stops.push(off);
			},
			approvals: {
				ask: async (summary, why) => (await request(summary, why)).allow,
				request,
				pending: open,
				decide: (id, allow, by, always) => open().some((r) => r.id === id) && (this.approvals?.decide(id, allow, by, always) ?? false),
			},
			answerQuestion: (question, text, reply) => {
				if (signal.aborted) return false;
				const what = `${source.type ?? "custom"}${source.description ? `: ${source.description}` : ""}`;
				// As a message through a subscription: in the owner's conversation, and what a source that is not the owner's says marks it.
				return (
					this.questions?.answerQuestion(question, String(text ?? ""), {
						of: owner,
						via: `"${name}" (${what})`,
						reply: { topic: outTopic(key), payload: reply },
						tainted: source.trust === "owner" ? undefined : `a reply through the source "${name}"`,
						by: `source:${name}`,
					}) ?? false
				);
			},
			poll: (every, look) => {
				if (signal.aborted) return;
				const ms = parseDuration(every);
				if (!Number.isFinite(ms) || ms <= 0) throw new Error(`source ${key}: "${every}" is not an interval to look at`);
				if (this.polls.has(key)) throw new Error(`source ${key}: a source polls one thing`);
				const state: Polling = { fails: 0 };
				this.polls.set(key, state);
				const round = async () => {
					try {
						await look(signal);
						if (signal.aborted) return;
						const wasFailing = state.fails > 0;
						if (wasFailing) api.log.info(`works again after ${state.fails} failed ${state.fails === 1 ? "look" : "looks"}`);
						Object.assign(state, { ok: Date.now(), fails: 0, since: undefined, error: undefined });
						if (wasFailing) automationsChanged(this.bus);
					} catch (e) {
						if (signal.aborted) return;
						// Said once, not at every round: the status line carries it from here.
						const firstFail = !state.fails;
						if (firstFail) api.log.warn("could not look", errText(e));
						Object.assign(state, { fails: state.fails + 1, since: state.since ?? Date.now(), error: errText(e).slice(0, 200) });
						if (firstFail) automationsChanged(this.bus);
					}
					const wait = state.fails ? Math.min(ms * 2 ** Math.min(state.fails, 12), Math.max(ms, POLL_BACKOFF_MAX)) : ms;
					cancel = runAt(Date.now() + wait * (0.9 + Math.random() * 0.2), round, true);
				};
				// Not awaited: a slow first look must not hold up the start of everything else.
				let cancel = runAt(Date.now(), round);
				signal.addEventListener("abort", () => {
					cancel();
					this.polls.delete(key);
				}, { once: true });
			},
			changed: (value, slot = "") => {
				if (!canStore()) return;
				const k = `${prefix}seen:${slot}`;
				const before = this.kv.get<{ value: any }>(k);
				if (before && JSON.stringify(before.value) === JSON.stringify(value)) return undefined;
				this.kv.set(k, { value });
				return before ? { previous: before.value } : undefined;
			},
			exec: (command, opts) => this.exec(key, command, { ...opts, signal: lifetime(opts?.signal) }),
			follow: (command, onLine, opts) => this.follow(key, command, onLine, lifetime(opts?.signal)),
			kv: {
				get: (k) => canStore() ? this.kv.get(prefix + k) : undefined,
				set: (k, v) => {
					if (!canStore()) return;
					if (v === undefined) this.kv.delete(prefix + k);
					else this.kv.set(prefix + k, v);
				},
			},
			secret: (value) => this.redactor.add([value]),
			media: (dir) => {
				if (signal.aborted) return;
				const real = realish(dir);
				const realData = realish(dataDir);
				const realHome = realish(this.cfg.home);
				const realWs = ownerWorkspace ? realish(ownerWorkspace) : undefined;
				// Never register pine's home itself, an ancestor of pine's home, pine's internal
				// directories (except this source's own dataDir or owning agent's workspace), or
				// another agent's workspace as a media root.
				const inOwnData = isInside(realData, real);
				const inOwnWs = Boolean(realWs && isInside(realWs, real));
				const inOtherAgent = Object.values(this.cfg.agents).some((a) => a.id !== owner && (isInside(realish(a.workspace), real) || isInside(real, realish(a.workspace))));
				const internalDirs = ["data", "agents", "sessions", "logs", "skills", "views", "acp", "themes"].map((d) => realish(path.join(realHome, d)));
				const inInternal = internalDirs.some((d) => isInside(d, real) || isInside(real, d));
				if (!inOwnData && (inOtherAgent || isInside(real, realHome) || (!inOwnWs && inInternal))) {
					throw new Error(`source ${key}: refusing to expose protected folder ${real}`);
				}
				this.media.set(key, [...new Set([...(this.media.get(key) ?? []), real])]);
			},
			keepMs: () => this.keepMsFor(source, owner),
			http: (handler) => {
				if (!this.httpEnabled) throw new Error("this source receives web requests, which needs the control API (\"http\" in pine.json) to be on");
				run.hook = handler;
			},
			onStop: (fn) => void run.stops.push(fn),
		};
		await setup(api);
	}

	/** A source's shell command, started the way the shell of the agent it belongs to would start it. Throws when it cannot be. */
	private shell(key: string, command: string, opts: { agent?: string; stdin?: boolean } = {}) {
		const agent = this.cfg.agents[opts.agent ?? (key.includes("@") ? key.slice(key.lastIndexOf("@") + 1) : mainAgentId(this.cfg))];
		if (!agent) throw new Error("the agent this source belongs to is gone");
		const roots = rootsFor(this.cfg, agent);
		// Where the agent's own shell is withheld because nothing could confine it, a source's command is not run either.
		if (!sandboxAvailable()) throw new Error("there is no sandbox on this platform to run the command in, so it is not run");
		// The variant of a run that has read outside content: what is read into the agent's prompt stays as it is.
		const argv = [...sandboxArgv(this.cfg, agent, roots, "restricted"), bin("bash"), "-c", command];
		// On Linux a protected file that did not exist cannot be forbidden, only taken away again.
		const guard = sandboxGuard(roots, "restricted");
		const child = spawn(argv[0], argv.slice(1), { cwd: roots.workspace, env: shellEnv(agent, roots, {}), stdio: [opts.stdin ? "pipe" : "ignore", "pipe", "pipe"], detached: true });
		// The whole group: a command that started others must not leave them behind.
		const kill = () => {
			try {
				process.kill(-child.pid!, "SIGKILL");
			} catch {
				child.kill("SIGKILL");
			}
		};
		return { child, guard, kill };
	}

	/** A source's shell command, run the way the shell of the agent it belongs to would run it. */
	private exec(key: string, command: string, opts: { timeoutMs?: number; maxBytes?: number; signal?: AbortSignal; agent?: string; input?: string; stdout?: boolean } = {}): Promise<{ code: number; output: string; truncated: boolean }> {
		const max = opts.maxBytes ?? 256 * 1024;
		const timeoutMs = opts.timeoutMs ?? 30_000;
		return new Promise((resolve, reject) => {
			if (opts.signal?.aborted) return reject(new Error("stopped"));
			let sh: ReturnType<SourceHost["shell"]>;
			try {
				sh = this.shell(key, command, { agent: opts.agent, stdin: opts.input !== undefined });
			} catch (e) {
				return reject(e);
			}
			const { child, guard } = sh;
			if (opts.input !== undefined) {
				// A command that does not read what it is given closes its end early: that is no failure.
				child.stdin!.on("error", () => {});
				child.stdin!.end(opts.input);
			}
			const errors: Buffer[] = [];
			const chunks: Buffer[] = [];
			let size = 0;
			let why = "";
			const kill = (reason: string) => {
				why ||= reason;
				sh.kill();
			};
			const take = (d: Buffer) => {
				if (size < max) chunks.push(d.subarray(0, max - size));
				size += d.length;
				if (size > max * 4) kill("");
			};
			child.stdout!.on("data", take);
			// With `stdout`, what the command prints is kept apart from what it complains about.
			child.stderr!.on("data", opts.stdout ? (d: Buffer) => void (errors.length < 64 && errors.push(d)) : take);
			const cancel = runAt(Date.now() + timeoutMs, () => kill(`it took longer than ${timeoutMs / 1000} s`));
			const stop = () => kill("stopped");
			opts.signal?.addEventListener("abort", stop, { once: true });
			const done = () => {
				cancel();
				opts.signal?.removeEventListener("abort", stop);
			};
			child.on("error", (e) => (done(), reject(new Error(`could not be started: ${errText(e)}`))));
			child.on("close", (code) => {
				done();
				guard?.restore();
				if (why) return reject(new Error(why));
				if (opts.stdout && code !== 0) return reject(new Error(`it ended with ${code ?? 1}${errors.length ? `: ${Buffer.concat(errors).toString("utf8").trim().slice(-300)}` : ""}`));
				resolve({ code: code ?? 1, output: Buffer.concat(chunks).toString("utf8"), truncated: size > max });
			});
		});
	}

	/**
	 * A route's `run`: the command in the sandbox of the agent it names, as that agent's sources run theirs
	 * (its workspace, nothing of pine's, nowhere without a sandbox). What the route knows is handed in on
	 * stdin; what it prints on stdout comes back. Throws when it fails, with the end of what it wrote on stderr.
	 */
	runCommand(agentId: string, command: string, input: string, timeoutMs: number, signal?: AbortSignal): Promise<string> {
		if (!this.cfg.agents[agentId]) return Promise.reject(new Error(`there is no agent "${agentId}" to run the command for`));
		return this.exec(`route@${agentId}`, command, { agent: agentId, input, timeoutMs, signal, maxBytes: 64 * 1024, stdout: true }).then((r) => r.output);
	}

	/** A source's command that keeps running: what it prints is handed on line by line until it ends or is stopped. */
	private follow(key: string, command: string, onLine: (line: string) => void, signal: AbortSignal): Promise<{ code: number; error: string }> {
		return new Promise((resolve, reject) => {
			// Rule of the house: where the sandbox only cleans up after a command, a command without an end is not started.
			if (sandboxKind() === "linux") return reject(new Error("a command cannot be followed on Linux: the sandbox there takes away what a command must not leave behind only after the command, and this one would not end. Run it again and again instead (without \"follow\")"));
			if (signal.aborted) return reject(new Error("stopped"));
			let sh: ReturnType<SourceHost["shell"]>;
			try {
				sh = this.shell(key, command);
			} catch (e) {
				return reject(e);
			}
			const { child, kill } = sh;
			const text = new StringDecoder("utf8");
			let rest = "";
			const hand = (line: string) => {
				// One line's trouble (a handler that throws) must not end the command.
				try {
					if (!signal.aborted && line.trim()) onLine(line.slice(0, FOLLOW_LINE));
				} catch (e) {
					this.log.warn(`source ${key} failed on a line`, errText(e));
				}
			};
			child.stdout!.on("data", (d: Buffer) => {
				rest += text.write(d);
				for (let at = rest.indexOf("\n"); at >= 0; at = rest.indexOf("\n")) {
					hand(rest.slice(0, at).replace(/\r$/, ""));
					rest = rest.slice(at + 1);
				}
				// A line that never ends is handed on in pieces, not kept.
				if (rest.length > FOLLOW_LINE * 4) {
					hand(rest);
					rest = "";
				}
			});
			let error = "";
			child.stderr!.on("data", (d: Buffer) => (error = (error + d.toString("utf8")).slice(-2000)));
			signal.addEventListener("abort", kill, { once: true });
			child.on("error", (e) => (signal.removeEventListener("abort", kill), reject(new Error(`could not be started: ${errText(e)}`))));
			child.on("close", (code) => {
				signal.removeEventListener("abort", kill);
				if (rest) hand(rest);
				if (signal.aborted) return reject(new Error("stopped"));
				resolve({ code: code ?? 1, error: error.trim() });
			});
		});
	}

	private halt(key: string): Promise<void> {
		return this.transition(key, false, async (run) => {
			if (!this.running.delete(key)) return;
			await this.cleanup(key, run);
			this.log.info(`source ${key} stopped`);
		});
	}

	private async cleanup(key: string, run: Running): Promise<void> {
		// A stop hook may itself be waiting for a poll or command to end.
		run.ended.abort();
		this.media.delete(key);
		for (const fn of run.stops.reverse()) {
			run.stopHook = Symbol();
			try {
				await this.stopHook.run(run.stopHook, fn);
			} catch (e) {
				this.log.warn(`source ${key} failed to stop`, errText(e));
			} finally {
				run.stopHook = undefined;
			}
		}
		this.statuses.delete(key);
	}

	/**
	 * The sources an agent can send through, with what sending does. A global one or its own;
	 * one that was set up for a single conversation only from there.
	 */
	senders(agentId: string, session = "main"): Array<{ name: string; type: string; sends: string; toOwner: boolean; files: boolean }> {
		return this.available(agentId, session).flatMap((s) => {
			const type = this.types.get(s.type)?.type;
			return type?.sends ? [{ name: s.name, type: s.type, sends: type.sends, toOwner: type.toOwner === true, files: type.files === true }] : [];
		});
	}

	/** The sources an agent can read through, with what each can be asked. The same sources it can subscribe to, where the type says it can be read. */
	readers(agentId: string, session = "main"): Array<{ name: string; type: string; reads: string }> {
		return this.available(agentId, session).flatMap((s) => {
			const type = this.types.get(s.type)?.type;
			return type?.reads ? [{ name: s.name, type: s.type, reads: type.reads }] : [];
		});
	}

	/** Ask a source for something, started if it is not running. Throws with the source's own reason if it refuses. */
	async read(agentId: string, name: string, query: Record<string, any>, session = "main"): Promise<string> {
		if (!this.readers(agentId, session).some((s) => s.name === name)) throw new Error(`"${name}" is not a source you can read through. ${this.readers(agentId, session).map((s) => `${s.name}: ${s.reads}`).join("; ") || "There is none: a source reports what happens, and only some can also be asked."}`);
		const found = sourceFor(this.cfg, agentId, name)!;
		await this.ensure(found.key);
		const read = this.running.get(found.key)?.read;
		if (!read) throw new Error(`${name} ${this.running.has(found.key) ? "cannot be read as it is set up" : `is not running${this.errors.get(found.key) ? `: ${this.errors.get(found.key)}` : ""}`}`);
		return String(await read(query));
	}

	/** Whether sending through this source reaches the owner and nobody else. The source's type says so, never the call. */
	tellsOwner(agentId: string, name: string, session = "main"): boolean {
		return this.senders(agentId, session).some((s) => s.name === name && s.toOwner);
	}

	/** Send something out through a source, started if it is not running. Throws with the source's own reason if it refuses. */
	async send(agentId: string, name: string, message: Record<string, any>, session = "main"): Promise<string> {
		if (!this.senders(agentId, session).some((s) => s.name === name)) throw new Error(`"${name}" is not a source you can send through. ${this.senders(agentId, session).map((s) => `${s.name}: ${s.sends}`).join("; ") || "There is none."}`);
		const found = sourceFor(this.cfg, agentId, name)!;
		await this.ensure(found.key);
		const send = this.running.get(found.key)?.send;
		if (!send) throw new Error(`${name} is not running${this.errors.get(found.key) ? `: ${this.errors.get(found.key)}` : ""}`);
		return String((await send(message)) ?? "sent");
	}

	/** The handler for POST /hook/<key>, if a running source takes web requests under that name. */
	hookFor(key: string) {
		return this.running.get(key)?.hook;
	}

	/** What a running source says about itself; for one that polls, with when it last looked or since when that fails. */
	private statusOf(key: string): string | undefined {
		const poll = this.polls.get(key);
		const looked = !poll ? "" : poll.fails ? `failing since ${clock(poll.since!)} (${poll.fails} ${poll.fails === 1 ? "look" : "looks"}): ${poll.error}` : poll.ok ? `last looked ${clock(poll.ok)}` : "looking for the first time";
		return [looked, this.statuses.get(key)].filter(Boolean).join(". ") || undefined;
	}

	list(): SourceInfo[] {
		return this.all().map(({ key, name, scope, source }) => {
			const seen = this.seen.get(key);
			return {
				name,
				scope,
				type: source.type ?? "custom",
				description: source.description,
				trust: source.trust,
				running: this.running.has(key),
				error: this.errors.get(key) ?? (source.enabled ? undefined : "disabled"),
				status: this.running.has(key) ? this.statusOf(key) : undefined,
				subscribers: this.subscribersOf(key),
				topic: `source/${key}`,
				last: seen ? { ts: seen.ts, topic: seen.topic } : undefined,
				events: seen?.count ?? 0,
			};
		});
	}

	/**
	 * The sources an agent can subscribe to, as seen from one of its conversations, with everything
	 * that would wake it: `local` this conversation, `agent` its main conversation, `global` a
	 * subscription for all agents, `elsewhere` its other conversations.
	 */
	available(agentId: string, session = "main"): Array<{ name: string; type: string; description?: string; local?: SubscriptionConfig; agent?: SubscriptionConfig; global?: SubscriptionConfig; elsewhere: string[] }> {
		const agent = this.cfg.agents[agentId];
		if (!agent) return [];
		const names = new Set([...Object.keys(agent.sources), ...Object.keys(this.cfg.sources)]);
		return [...names].flatMap((name) => {
			const found = sourceFor(this.cfg, agentId, name);
			if (!found || !found.source.enabled) return [];
			// A source set up for one conversation is that conversation's.
			if (found.source.session && found.source.session !== session) return [];
			const subs = agent.subscribe.filter((x) => x.source === name);
			return [
				{
					name,
					type: found.source.type ?? "custom",
					description: found.source.description,
					local: session === "main" ? undefined : subs.find((x) => x.session === session),
					// The agent as such listens in its main conversation, or (FRESH) in a new one for every event.
					agent: subs.find((x) => x.session === "main") ?? subs.find((x) => x.session === FRESH),
					global: found.scope === "global" ? this.cfg.subscribe.find((x) => x.source === name) : undefined,
					elsewhere: subs.filter((x) => x.session !== session && x.session !== "main" && x.session !== FRESH).map((x) => x.session),
				},
			];
		});
	}

	/**
	 * Add a source to the configuration while the daemon runs: to one agent's agent.json, or to
	 * pine.json for everyone. `entry` is what goes into the file. The file is written first and then
	 * read back through the normal loader, so a new source is checked exactly like one that was
	 * there at start; if it does not pass, the file is put back as it was.
	 * `read` also lets that agent read the folder (for a folder source outside its workspace).
	 */
	async add(agentId: string | undefined, name: string, entry: Record<string, unknown>, read?: string, secrets: string[] = []): Promise<SourceConfig> {
		const agent = agentId ? this.cfg.agents[agentId] : undefined;
		if (agentId && !agent) throw new Error(`unknown agent "${agentId}"`);
		if (!/^[a-z][a-z0-9_-]{0,39}$/.test(name)) throw new Error(`"${name}" is not a usable source name: lowercase letters, digits, - and _, starting with a letter`);
		const other = Object.values(this.cfg.agents).find((a) => a.id !== agentId && a.sources[name]);
		// Another agent's source cannot be subscribed to: saying so would send the caller down a road that ends at a refusal.
		if (other) throw new Error(`a source named "${name}" exists already, as a source of the agent ${other.id}, which only ${other.id} can be subscribed to. ${agentId ? `For ${agentId}` : "For this one"}: pick another name, or remove that one first (remove_source) if it was meant for ${agentId ?? "everyone"}`);
		if (this.cfg.sources[name] || agent?.sources[name]) throw new Error(`a source named "${name}" exists already; pick another name, or subscribe to that one`);
		const file = agent ? path.join(agent.dir, "agent.json") : path.join(this.cfg.home, "pine.json");
		const before = fs.readFileSync(file, "utf8");
		// Read access to a watched folder is an agent's: for a source of all agents, the main agent's, which set it up.
		const reader = read ? (agent ?? this.cfg.agents[mainAgentId(this.cfg)]) : undefined;
		const readerFile = reader ? path.join(reader.dir, "agent.json") : undefined;
		const readerBefore = readerFile && readerFile !== file ? fs.readFileSync(readerFile, "utf8") : undefined;
		const grant = (json: any) => {
			json.sandbox = { ...(json.sandbox ?? {}) };
			json.sandbox.read = [...new Set([...(json.sandbox.read ?? []), read])];
		};
		// A secret goes into .env; the configuration only refers to it by name.
		const kept: Record<string, string> = {};
		entry = { ...entry };
		for (const key of secrets) {
			const env = this.envName(name, agentId, key);
			kept[env] = String(entry[key]);
			entry[key] = `\${${env}}`;
			// From here on it is a secret: kept out of what follows, and taken out of what was stored when it was said.
			this.redactor.add([kept[env]]);
			this.bus.scrub(kept[env]);
		}
		setEnv(this.cfg.home, kept);
		editJson(file, (json) => {
			json.sources = { ...(json.sources ?? {}), [name]: entry };
			if (read && readerFile === file) grant(json);
		});
		if (readerFile && readerFile !== file) editJson(readerFile, grant);
		let fresh: PineConfig;
		try {
			fresh = loadConfig(this.cfg.home);
		} catch (e) {
			fs.writeFileSync(file, before);
			if (readerFile && readerBefore !== undefined) fs.writeFileSync(readerFile, readerBefore);
			unsetEnv(this.cfg.home, Object.keys(kept));
			throw new Error(errText(e).replace(/^[\s\S]*?sources/, "sources"));
		}
		const parsed = agent ? fresh.agents[agent.id].sources[name] : fresh.sources[name];
		if (agent) agent.sources[name] = parsed;
		else this.cfg.sources[name] = parsed;
		if (reader) reader.sandbox.read = fresh.agents[reader.id].sandbox.read;
		this.log.info(`source ${name} added ${agent ? `for ${agent.id}` : "for all agents"} (${parsed.type ?? "custom"})`);
		const key = agent ? `${name}@${agent.id}` : name;
		if (this.shouldRun(key, parsed)) await this.ensure(key);
		automationsChanged(this.bus);
		return parsed;
	}

	/**
	 * Change a source's trust level (`"owner"` or `"untrusted"`) at runtime and persist it.
	 * Updates active subscription routes immediately so subsequent events reflect the new trust
	 * without restarting the daemon or the source.
	 */
	setTrust(agentId: string | undefined, name: string, trust: Trust): { name: string; scope: string; trust: Trust } {
		if (trust !== "owner" && trust !== "untrusted") throw new Error('trust must be "owner" or "untrusted"');
		const agent = agentId ? this.cfg.agents[agentId] : undefined;
		if (agentId && !agent) throw new Error(`unknown agent "${agentId}"`);
		const source = agent ? agent.sources[name] : this.cfg.sources[name];
		if (!source) throw new Error(`there is no event source "${name}" ${agent ? `of ${agent.id}` : "for all agents"}`);
		const file = agent ? path.join(agent.dir, "agent.json") : path.join(this.cfg.home, "pine.json");
		const before = fs.readFileSync(file, "utf8");
		editJson(file, (json) => {
			const entry = json.sources?.[name];
			if (!entry || typeof entry !== "object") return;
			if (trust === "owner") entry.trust = "owner";
			else delete entry.trust;
		});
		try {
			loadConfig(this.cfg.home);
		} catch (e) {
			fs.writeFileSync(file, before);
			throw e;
		}
		source.trust = trust;
		const key = agent ? `${name}@${agent.id}` : name;
		if (!agent) this.wireGlobal();
		for (const a of agent ? [agent] : Object.values(this.cfg.agents)) {
			if (!source.enabled || a.subscriptionsPaused || sourceFor(this.cfg, a.id, name)?.key !== key) continue;
			for (const sub of a.subscribe) {
				if (sub.source === name) this.router.add(this.route(a.id, key, source, sub));
			}
		}
		automationsChanged(this.bus);
		this.log.info(`source ${key} trust changed to ${trust}`);
		return { name, scope: agent ? agent.id : "global", trust };
	}

	/**
	 * Take a source out of the configuration while the daemon runs: it stops, whoever was subscribed
	 * to it is unsubscribed, and its entry is deleted. For a watched folder outside the agent's
	 * workspace, the read access that came with it goes too, unless another source still needs it.
	 */
	async remove(agentId: string | undefined, name: string): Promise<{ removed: boolean; unsubscribed: string[] }> {
		const agent = agentId ? this.cfg.agents[agentId] : undefined;
		if (agentId && !agent) throw new Error(`unknown agent "${agentId}"`);
		const source = agent ? agent.sources[name] : this.cfg.sources[name];
		if (!source) return { removed: false, unsubscribed: [] };
		const key = agent ? `${name}@${agent.id}` : name;
		const unsubscribed = this.subscribersOf(key);
		if (agent) await this.unsubscribe(agent.id, name);
		else {
			await this.unsubscribeAll(name);
			for (const a of Object.values(this.cfg.agents)) if (sourceFor(this.cfg, a.id, name)?.key === key) await this.unsubscribe(a.id, name);
		}
		await this.halt(key);
		this.errors.delete(key);
		this.seen.delete(key);
		// What it kept for itself goes with it: a source of the same name set up later starts from nothing (nobody paired, no place in a queue).
		this.kv.forget(`source:${key}:`);
		fs.rmSync(this.dataDirFor(key), { recursive: true, force: true });
		const dir = source.type === "folder" && typeof source.options.dir === "string" ? resolvePath(source.options.dir, source.base) : undefined;
		// Whose read access came with it: the agent's own, or the main agent's for a source of all agents.
		const reader = agent ?? this.cfg.agents[mainAgentId(this.cfg)];
		const stillWatched = (a: typeof agent) => [...Object.entries(a?.sources ?? {}), ...Object.entries(this.cfg.sources)].some(([n, x]) => n !== name && x.type === "folder" && typeof x.options.dir === "string" && resolvePath(x.options.dir, x.base) === dir);
		const revoke = (json: any) => {
			if (!reader || !dir || stillWatched(reader) || !Array.isArray(json.sandbox?.read)) return;
			json.sandbox.read = json.sandbox.read.filter((x: string) => resolvePath(x, reader.dir) !== dir);
			if (!json.sandbox.read.length) delete json.sandbox.read;
			if (!Object.keys(json.sandbox).length) delete json.sandbox;
		};
		const names = new Set<string>();
		editJson(agent ? path.join(agent.dir, "agent.json") : path.join(this.cfg.home, "pine.json"), (json) => {
			// The secrets pine put into .env for it go too.
			for (const value of Object.values(json.sources?.[name] ?? {})) {
				const m = typeof value === "string" ? /^\$\{(PINE_SOURCE_[A-Z0-9_]+)\}$/.exec(value) : null;
				if (m) names.add(m[1]);
			}
			delete json.sources?.[name];
			if (json.sources && !Object.keys(json.sources).length) delete json.sources;
			if (agent) revoke(json);
		});
		if (!agent && reader && dir) editJson(path.join(reader.dir, "agent.json"), revoke);
		unsetEnv(this.cfg.home, [...names]);
		if (agent) {
			delete agent.sources[name];
			if (!Object.values(agent.sources).some((s) => !s.enabled)) this.clearPausedIfEmpty(agent.id);
		} else delete this.cfg.sources[name];
		if (reader && dir && !stillWatched(reader)) reader.sandbox.read = reader.sandbox.read.filter((x) => x !== dir);
		this.log.info(`source ${name} removed ${agent ? `from ${agent.id}` : "for all agents"}`);
		automationsChanged(this.bus);
		return { removed: true, unsubscribed };
	}

	/** The sources that were set up for one conversation of an agent. */
	boundTo(agentId: string, session: string): string[] {
		return Object.entries(this.cfg.agents[agentId]?.sources ?? {}).filter(([, s]) => s.session === session).map(([name]) => name);
	}

	private dataDirFor(key: string): string {
		return path.join(this.cfg.dataDir, "sources", key.replace(/[^A-Za-z0-9_@.-]/g, "_"));
	}

	private keepMsFor(source: SourceConfig, owner?: string): number {
		const own = Number((source.options as Record<string, unknown> | undefined)?.keepDays);
		const days = own > 0 ? own : cleanupOf(this.cfg, (owner && this.cfg.agents[owner]) || { cleanup: { folders: {}, protect: [] } }).receivedDays;
		return days > 0 ? days * 86_400_000 : Number.POSITIVE_INFINITY;
	}

	/**
	 * Prune received files for configured sources (running or stopped). When `agentId` is given, only
	 * that agent's own sources are pruned; otherwise all sources are pruned and orphaned `data/sources/*`
	 * folders whose source is no longer configured are removed once older than `cleanup.receivedDays`.
	 */
	pruneReceived(agentId?: string): number {
		let gone = 0;
		const configured = new Set<string>();
		const entries: Array<{ key: string; source: SourceConfig; owner?: string }> = [];
		for (const [name, source] of Object.entries(this.cfg.sources)) {
			configured.add(name.replace(/[^A-Za-z0-9_@.-]/g, "_"));
			if (!agentId) entries.push({ key: name, source });
		}
		for (const agent of Object.values(this.cfg.agents)) {
			for (const [name, source] of Object.entries(agent.sources)) {
				const key = `${name}@${agent.id}`;
				configured.add(key.replace(/[^A-Za-z0-9_@.-]/g, "_"));
				if (!agentId || agent.id === agentId) entries.push({ key, source, owner: agent.id });
			}
		}
		for (const { key, source, owner } of entries) {
			const keepMs = this.keepMsFor(source, owner);
			if (!Number.isFinite(keepMs)) continue;
			const dataDir = this.dataDirFor(key);
			const dirs = new Set<string>([path.join(dataDir, "files"), path.join(dataDir, "media")]);
			const realData = fs.existsSync(dataDir) ? realish(dataDir) : undefined;
			if (realData) {
				for (const m of this.media.get(key) ?? []) {
					if (m === realData || m.startsWith(`${realData}${path.sep}`)) dirs.add(m);
				}
			}
			for (const d of dirs) gone += pruneFiles(d, keepMs);
		}
		if (!agentId && this.cfg.cleanup.receivedDays > 0) {
			const root = path.join(this.cfg.dataDir, "sources");
			const cutoff = Date.now() - this.cfg.cleanup.receivedDays * 86_400_000;
			let names: string[] = [];
			try {
				names = fs.readdirSync(root);
			} catch {
				names = [];
			}
			for (const name of names) {
				if (configured.has(name)) continue;
				const dir = path.join(root, name);
				try {
					if (fs.lstatSync(dir).mtimeMs < cutoff) {
						fs.rmSync(dir, { recursive: true, force: true });
						gone++;
					}
				} catch {
					// gone already
				}
			}
		}
		return gone;
	}

	/**
	 * An agent is about to get another id: its own sources stop and its subscriptions are taken
	 * off the router, until `attach` starts them again under the new one. What they keep is moved
	 * meanwhile (`renameAgent` in src/admin.ts).
	 */
	async detach(agentId: string): Promise<void> {
		const agent = this.cfg.agents[agentId];
		if (!agent) return;
		for (const sub of agent.subscribe) this.router.remove(this.routeName(agentId, sub));
		const own = (key: string) => key.endsWith(`@${agentId}`);
		for (const key of new Set([...this.transitions.keys(), ...this.running.keys()])) if (own(key)) await this.halt(key);
		for (const map of [this.errors, this.statuses, this.seen] as Array<Map<string, unknown>>) for (const key of [...map.keys()].filter(own)) map.delete(key);
	}

	/** The agent that `detach` stopped, under its new id: its subscriptions are routed again, and what has to run runs. */
	async attach(agentId: string): Promise<void> {
		const agent = this.cfg.agents[agentId];
		if (!agent) return;
		if (!agent.subscriptionsPaused) {
			for (const sub of agent.subscribe) {
				const found = sourceFor(this.cfg, agentId, sub.source);
				if (found?.source.enabled) this.router.add(this.route(agentId, found.key, found.source, sub));
			}
		}
		this.wireGlobal();
		for (const { key, source } of this.all()) if (key.endsWith(`@${agentId}`) && this.shouldRun(key, source)) await this.ensure(key);
	}

	/** Agents were added or removed: who a subscription for everyone reaches has changed. */
	agentsChanged(): void {
		this.wireGlobal();
		for (const key of new Set(this.cfg.subscribe.map((sub) => sub.source))) {
			const source = this.cfg.sources[key];
			if (!source) continue;
			if (this.shouldRun(key, source)) void this.ensure(key);
			else void this.halt(key);
		}
	}

	/** The keys of a subscription that are written to a file. */
	private clean(name: string, raw: Record<string, unknown>): Record<string, unknown> {
		return { source: name, ...Object.fromEntries(Object.entries(raw).filter(([k, v]) => ["note", "when", "debounce", "throttle", "session", "separate", "prompt"].includes(k) && v !== undefined && v !== "" && v !== false && !(k === "session" && v === "main"))) };
	}

	private same(sub: Pick<SubscriptionConfig, "source" | "session">) {
		return (x: Record<string, any>) => {
			try {
				const other = subscriptionFrom(x);
				return other.source === sub.source && other.session === sub.session;
			} catch {
				return false;
			}
		};
	}

	/**
	 * Subscribe one conversation of an agent to a source and keep that in its agent.json, so it
	 * holds across restarts. `raw` is what goes into the file: session (default "main", which is the
	 * agent as such), note, when, debounce, throttle, separate, prompt. Subscribing the same
	 * conversation again replaces its entry.
	 */
	async subscribe(agentId: string, name: string, raw: Record<string, unknown> = {}): Promise<SourceInfo & { session: string; pauseMs?: number; quietMs?: number }> {
		const agent = this.cfg.agents[agentId];
		if (!agent) throw new Error(`unknown agent "${agentId}"`);
		const found = sourceFor(this.cfg, agentId, name);
		if (!found) {
			// A source set up for one agent, asked for on behalf of another: say whose it is and what to do instead.
			const whose = Object.values(this.cfg.agents).find((a) => a.id !== agentId && a.sources[name]);
			throw new Error(`"${name}" is not an event source ${agentId} can use. Available: ${this.available(agentId).map((s) => s.name).join(", ") || "none"}${whose ? `. "${name}" is a source of the agent ${whose.id}, and a source belongs to the agent it was set up for. For ${agentId} to be woken by it: remove it (remove_source) and set it up for ${agentId} (add_source with "agent": "${agentId}" and a note)` : ""}`);
		}
		if (!found.source.enabled) throw new Error(`the source "${name}" is disabled in the configuration`);
		const clean = this.clean(name, raw);
		const sub = subscriptionFrom(clean);
		if (found.source.session && found.source.session !== sub.session) throw new Error(`the source "${name}" was set up for the conversation "${found.source.session}" of ${agentId} alone`);
		editJson(path.join(agent.dir, "agent.json"), (json) => {
			json.subscribe = [...rawSubscriptions(json.subscribe).filter((x) => !this.same(sub)(x)), clean];
		});
		agent.subscribe = [...agent.subscribe.filter((x) => !(x.source === sub.source && x.session === sub.session)), sub];
		const route = this.route(agentId, found.key, found.source, sub);
		if (!agent.subscriptionsPaused) {
			this.router.add(route);
			this.wireGlobal();
			await this.ensure(found.key);
		} else {
			this.wireGlobal();
			automationsChanged(this.bus);
		}
		this.log.info(`${agentId} subscribed the conversation "${sub.session}" to ${found.key}${agent.subscriptionsPaused ? " (subscriptions paused)" : ""}`);
		// How long events are ignored after one that woke the agent (the subscription's throttle), or how long the source
		// has to be quiet before the agent is woken at all (its debounce), for the agent to be told.
		return { ...this.started(found.key), session: sub.session, pauseMs: route.throttleMs, quietMs: route.debounceMs || undefined };
	}

	/** Subscribe every agent that can use a source of pine.json: each is woken in its main conversation. Kept in pine.json. */
	async subscribeAll(name: string, raw: Record<string, unknown> = {}): Promise<SourceInfo & { agents: string[] }> {
		const source = this.cfg.sources[name];
		if (!source) throw new Error(`"${name}" is not a source in pine.json. A subscription for all agents needs a source that all agents can use`);
		if (!source.enabled) throw new Error(`the source "${name}" is disabled in the configuration`);
		const { session: _session, ...rest } = raw;
		const clean = this.clean(name, rest);
		const sub = subscriptionFrom(clean);
		editJson(path.join(this.cfg.home, "pine.json"), (json) => {
			json.subscribe = [...rawSubscriptions(json.subscribe).filter((x) => x.source !== name), clean];
		});
		this.cfg.subscribe = [...this.cfg.subscribe.filter((x) => x.source !== name), sub];
		this.wireGlobal();
		if (this.shouldRun(name, source)) await this.ensure(name);
		automationsChanged(this.bus);
		this.log.info(`all agents are subscribed to ${name}`);
		return { ...this.started(name), agents: this.reached(sub) };
	}

	private started(key: string): SourceInfo {
		const info = this.list().find((s) => s.topic === `source/${key}`)!;
		if (info.error) throw new Error(`subscribed, but the source could not start: ${info.error}`);
		return info;
	}

	/** End the subscription of one conversation, or with no `session` of all of that agent's conversations. Returns the conversations that were subscribed. */
	async unsubscribe(agentId: string, name: string, session?: string): Promise<string[]> {
		const agent = this.cfg.agents[agentId];
		if (!agent) return [];
		const gone = agent.subscribe.filter((x) => x.source === name && (session === undefined || x.session === session));
		if (!gone.length) return [];
		const found = sourceFor(this.cfg, agentId, name);
		editJson(path.join(agent.dir, "agent.json"), (json) => {
			json.subscribe = rawSubscriptions(json.subscribe).filter((x) => !gone.some((g) => this.same(g)(x)));
			if (!json.subscribe.length) delete json.subscribe;
		});
		agent.subscribe = agent.subscribe.filter((x) => !gone.includes(x));
		for (const g of gone) this.router.remove(this.routeName(agentId, g));
		this.clearPausedIfEmpty(agentId);
		this.wireGlobal();
		if (found) await this.settle(found.key);
		automationsChanged(this.bus);
		this.log.info(`${agentId} unsubscribed ${gone.map((g) => `"${g.session}"`).join(", ")} from ${found?.key ?? name}`);
		return gone.map((g) => g.session);
	}

	async unsubscribeAll(name: string): Promise<boolean> {
		if (!this.cfg.subscribe.some((x) => x.source === name)) return false;
		editJson(path.join(this.cfg.home, "pine.json"), (json) => {
			json.subscribe = rawSubscriptions(json.subscribe).filter((x) => x.source !== name);
			if (!json.subscribe.length) delete json.subscribe;
		});
		this.cfg.subscribe = this.cfg.subscribe.filter((x) => x.source !== name);
		for (const a of Object.values(this.cfg.agents)) this.clearPausedIfEmpty(a.id);
		this.wireGlobal();
		await this.settle(name);
		automationsChanged(this.bus);
		this.log.info(`the subscription of all agents to ${name} ended`);
		return true;
	}

	/**
	 * A conversation was closed or reset: what it was subscribed to on its own goes with it. An
	 * agent's main conversation is the agent as such and keeps its subscriptions.
	 */
	async closeSession(agentId: string, session: string): Promise<string[]> {
		const agent = this.cfg.agents[agentId];
		if (!agent || session === "main") return [];
		const names = [...new Set(agent.subscribe.filter((x) => x.session === session).map((x) => x.source))];
		for (const name of names) await this.unsubscribe(agentId, name, session);
		return names;
	}

	/** A conversation got another name: what it was subscribed to on its own follows it. */
	async renameSession(agentId: string, from: string, to: string): Promise<void> {
		const agent = this.cfg.agents[agentId];
		if (!agent) return;
		const bound = this.boundTo(agentId, from);
		const moved = agent.subscribe.filter((sub) => sub.session === from);
		if (from === to || (!bound.length && !moved.length)) return;
		// Renaming the last subscription must neither unpause it nor restart its source.
		const names = new Set(moved.map((sub) => sub.source));
		const replaced = (sub: SubscriptionConfig) => sub.session === to && names.has(sub.source);
		editJson(path.join(agent.dir, "agent.json"), (json) => {
			for (const name of bound) if (json.sources?.[name]) json.sources[name].session = to;
			if (!moved.length) return;
			json.subscribe = rawSubscriptions(json.subscribe).flatMap((raw) => {
				const sub = subscriptionFrom(raw);
				if (replaced(sub)) return [];
				return [sub.session === from ? { ...raw, session: to } : raw];
			});
		});
		for (const name of bound) agent.sources[name].session = to;
		agent.subscribe = agent.subscribe.filter((sub) => !replaced(sub));
		for (const sub of moved) {
			this.router.remove(this.routeName(agentId, sub));
			sub.session = to;
			const found = sourceFor(this.cfg, agentId, sub.source);
			if (!agent.subscriptionsPaused && found?.source.enabled) this.router.add(this.route(agentId, found.key, found.source, sub));
		}
		this.wireGlobal();
		automationsChanged(this.bus);
	}

	/** Stop a source that nobody listens to any more. */
	private async settle(key: string): Promise<void> {
		const source = this.entry(key)?.source;
		if (source && !this.shouldRun(key, source)) await this.halt(key);
	}
}

/** A type's options in one line, for a tool description or an error: name, whether it is needed, what it is. */
export function describeOptions(schema: any): string {
	const required: string[] = schema?.required ?? [];
	const props = Object.entries<any>(schema?.properties ?? {});
	if (!props.length) return "no options";
	// A secret is never the agent's to ask for or to pass on.
	return props.map(([key, p]) => (p.secret === true ? `${key} (a secret${required.includes(key) ? ", required: leave it out and pine asks your owner for it" : `: name it in "ask" if one is needed`}): ${p.description ?? "a secret"}` : `${key}${required.includes(key) ? " (required)" : ""}: ${p.description ?? p.type ?? "a value"}`)).join("; ");
}

/** The required options with placeholder values, to show what a call looks like. */
function example(schema: any): Record<string, unknown> {
	return Object.fromEntries((schema?.required ?? []).map((key: string) => [key, schema.properties?.[key]?.type === "number" ? 0 : "..."]));
}

/** The options without the values of secret ones, for a line a person reads. */
function redact(schema: any, options: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(options).map(([key, value]) => [key, schema?.properties?.[key]?.secret === true ? "***" : value]));
}
