import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { matchRemoteDelegate, PEER_NAME_RE, REMOTE_AGENT_RE } from "./peer-name.ts";
import { isAgentName, MAX_AGENT_NAME } from "./agent-name.ts";
import { type AskConfig, askProblem } from "./ask.ts";
import { resolveMeetService } from "./peer-pairing.ts";
import { loadPermissions, type PermissionRule } from "./permissions.ts";
import type { ReplyTarget } from "./types.ts";
import { expandHome, matchesAny, parseDuration, patternWithin, resolvePath, safeName, validateWhen, type LogLevel } from "./util.ts";

/** One MCP server, in the shape of an `mcpServers` entry of pi's mcp.json, plus `agents` for global servers. */
export interface McpServerConfig {
	command?: string;
	args?: string[];
	env?: Record<string, string>;
	cwd?: string;
	url?: string;
	headers?: Record<string, string>;
	exposure?: "direct" | "codemode" | "deferred" | "hidden";
	toolExposure?: Record<string, string>;
	description?: string;
	enabled?: boolean;
	timeout?: number;
	/** Global servers only: which agents get it. Default ["*"]. */
	agents?: string[];
	/** Use a server that ships with pine ("web", "browser", "commands", "computer", "simulator") instead of command/url. */
	pine?: string;
	options?: Record<string, unknown>;
	/** Its results are outside content: a session that calls it counts as tainted. */
	taints?: boolean;
	/** When calls need the owner's approval. Default "never" ("tainted" for servers flagged sensitive by the docs). */
	approve?: "never" | "tainted" | "always";
	/** Tool names on this server that may run autonomously even when approve is "tainted" (never bypasses "always" or agent.approve). */
	allowTools?: string[];
	/**
	 * A local server (`command`) that runs inside the sandbox of the agent that uses it, so that it
	 * reaches what that agent's shell reaches and no more. Written by add_mcp_server: a program an
	 * agent proposed is never run with the daemon's own rights. One the owner adds runs as they do.
	 */
	sandboxed?: boolean;
	/** An agent's own servers only: the one conversation that gets it. Written by add_mcp_server for a server added for a conversation; it is removed with that conversation. */
	session?: string;
	[key: string]: unknown;
}

/**
 * A source of outside events: a watched folder, an MQTT broker, a webhook, an FTP drop, a web
 * address, or your own module. Like an MCP server it only is there; nothing happens until an agent
 * subscribes to it. The remaining keys are the options of its type.
 */
export interface SourceConfig {
	/** A built-in type (see SOURCE_TYPES) ... */
	type?: string;
	/** ... or the path of a module whose default export is `(source) => void`. */
	use?: string;
	/** Where relative paths in the entry are resolved from. */
	base: string;
	/** One line for agents and people: what this source reports. */
	description?: string;
	/** Global sources only: the agents that may subscribe. Default: all. */
	agents?: string[];
	/** An agent's own sources only: the one conversation it was set up for. Other conversations do not see it, and it is removed with that conversation. */
	session?: string;
	/** Who its events speak for. "untrusted" (default): outside content, the subscriber wakes with its reduced tool set. "owner": your own device or schedule. */
	trust: "owner" | "untrusted";
	/** "subscribed" (default): runs while an agent is subscribed or a route names it (`source/<name>/...`). "always": runs from start, for sending through it (`out/source/<name>`) or a route that matches it only by a wildcard. */
	start: "subscribed" | "always";
	enabled: boolean;
	options: Record<string, any>;
}

export const SOURCE_TYPES = ["folder", "mqtt", "webhook", "ftp", "telegram", "http", "command", "feed", "calendar", "stream", "mail", "slack", "matrix", "discord", "zulip", "smtp", "syslog", "system", "presence", "modbus", "serial", "onvif"];

/**
 * The types an agent is told about with all their options, in the description of its add_source
 * tool. The others are named there with what they are for: what each takes is in the manual
 * (a part per type, made from the type's own schema) and in the answer to a call that leaves a
 * needed option out. A description that carried every option of every type would be read with
 * every request.
 */
export const EVERYDAY_TYPES = ["folder", "mqtt", "webhook", "ftp", "telegram", "http", "command"];

/** Topics only the daemon itself publishes on: the publish_event tool and route definitions refuse them. */
export const RESERVED_TOPICS = ["approval/#", "agent/#", "pine/#", "state/#", "timer/#", "board/#", "remote-board/#", "question/#", "access/#"];

/**
 * What is wrong with an entry of an agent's `listen` list, if anything. The list is for events that are
 * nobody's: the owner's own topics and a webhook's. What pine speaks on, what a source reports and what
 * goes out through one have rules of their own (`ownListens`), and a list must not be a way around them.
 */
export function listenProblem(topic: string): string | undefined {
	const t = String(topic ?? "").trim();
	if (!t || /\s/.test(t)) return `"${topic}" is not a topic: parts separated by /, without spaces, for example house/door`;
	const first = t.split("/")[0];
	if (first === "#" || first === "+") return `"${t}" would be every topic. Name what is meant, for example house/#`;
	if (["approval", "agent", "pine", "state", "timer", "board", "remote-board", "question", "source", "out"].includes(first)) return `"${t}" is a topic of pine's own, which a list does not open. What an agent's own routes hear of those is fixed: its own events, schedules and sources, the state it may read, its boards, and pine's start`;
	return undefined;
}

/**
 * What is wrong with an entry of an agent's `publish` list, if anything: a topic pattern as `publish_event`
 * matches it, with + for one whole level and # only at the end. What the tool never publishes on (pine's own
 * topics, a topic with a wildcard) it refuses when it is called, whatever the list says.
 */
export function publishProblem(topic: string): string | undefined {
	const t = String(topic ?? "");
	const parts = t.split("/");
	if (!t || /\s/.test(t) || parts.some((p) => !p)) return `"${topic}" is not a topic: parts separated by /, without spaces or empty parts, for example alerts/home`;
	if (parts.some((p, i) => (p.includes("#") && (p !== "#" || i !== parts.length - 1)) || (p.includes("+") && p !== "+"))) return `"${t}" has a misplaced wildcard: + stands for one level and # only at the end, for example alerts/#`;
	return undefined;
}

/**
 * What is wrong with a route's `reply`, if anything: false (the answer goes nowhere) or `{ topic, payload? }`.
 * `own`: the agent whose own route it is, which answers only through a source of its own. Whether that source
 * is still there is not asked: an answer through one that was removed goes nowhere, and the route stays
 * as it can be loaded and saved.
 */
export function replyProblem(reply: unknown, own?: string): string | undefined {
	if (reply === false) return undefined;
	if (!reply || typeof reply !== "object" || Array.isArray(reply)) return '"reply" is false (the answer goes nowhere) or {"topic": "...", "payload": {...}}';
	const { topic, payload } = reply as Record<string, unknown>;
	if (typeof topic !== "string" || !topic || /\s/.test(topic.replace(/\{\{.*?\}\}/g, "")) || /[+#]/.test(topic) || topic.split("/").some((p) => !p)) return '"reply.topic" is one topic, without spaces, wildcards or empty parts, for example out/source/telegram';
	if (matchesAny(RESERVED_TOPICS, topic)) return `"${topic}" is a topic only pine itself publishes on. Pick one of your own, for example out/source/telegram`;
	const parts = topic.split("/");
	const [out, source, name] = parts;
	if (own && !(parts.length === 3 && out === "out" && source === "source" && name?.endsWith(`@${own}`) && name.length > own.length + 1 && !name.includes("{{"))) return `a route of yours replies only through your own sources (out/source/<name>@${own}, a source that can send), or with "reply": false`;
	if (payload !== undefined && (!payload || typeof payload !== "object" || Array.isArray(payload))) return '"reply.payload" is a JSON object';
	return undefined;
}

/** What an agent's own task says on the bus that a route of its own may act on. (The live ones, a tool call or a piece of text, are not kept and are not for routes.) */
export const OWN_EVENTS = ["started", "done", "failed", "goal", "swarm"];

/**
 * Whether a route of an agent's own (not the main agent's) may listen to a topic, and as what kind.
 * The rule: what the agent can see by another road already, and nothing of another agent's work
 * or of what the owner is asked and answers. `topic` is a pattern as a route names it, or the
 * topic of an event that arrived: the router asks again for each event, so a route goes quiet
 * when the owner takes away what it rested on (a source's `agents`, `state.read`, `listen`).
 *
 * - source: its own sources, and those for all agents that it may use
 * - state: its own shared state, and what its `state.read` lets it read
 * - self: the start and end of its own tasks, its goal and its swarm
 * - timer: its own schedules
 * - start: pine has started
 * - board: a named board (which of them are its to hear, the event says: `ownBoardEvent`)
 * - listed: what its `listen` list names
 */
export function ownListens(cfg: PineConfig, own: string, topic: string): "source" | "state" | "self" | "timer" | "start" | "board" | "listed" | undefined {
	const agent = Object.hasOwn(cfg.agents, own) ? cfg.agents[own] : undefined;
	if (!agent) return undefined;
	const parts = topic.split("/");
	const plain = (s: string | undefined) => Boolean(s) && !/[+#]/.test(s!);
	if (parts[0] === "source" && plain(parts[1])) {
		const [name, of] = parts[1].split("@");
		if (of !== undefined) return of === own && Object.hasOwn(agent.sources, name) ? "source" : undefined;
		const all = Object.hasOwn(cfg.sources, name) ? cfg.sources[name] : undefined;
		return all && (!all.agents || all.agents.includes("*") || all.agents.includes(own)) ? "source" : undefined;
	}
	if (parts[0] === "state" && parts.length > 1) {
		const key = parts.slice(1).join("/");
		return patternWithin(key, `agent/${own}/#`) || agent.state.read.some((p) => patternWithin(key, p)) ? "state" : undefined;
	}
	if (parts[0] === "agent") return parts.length === 3 && parts[1] === own && OWN_EVENTS.includes(parts[2]) ? "self" : undefined;
	if (parts[0] === "timer") return parts.length === 2 && plain(parts[1]) && parts[1].endsWith(`@${own}`) ? "timer" : undefined;
	if (topic === "pine/started") return "start";
	if (parts[0] === "board") return parts.length === 3 && plain(parts[1]) ? "board" : undefined;
	if (parts[0] === "remote-board") return parts.length === 4 && plain(parts[1]) && plain(parts[2]) ? "board" : undefined;
	return !listenProblem(topic) && agent.listen.some((p) => patternWithin(topic, p)) ? "listed" : undefined;
}

/** Whether an event of a board is one an agent's own route hears: of a board for all agents, or of one of its own. Never of another agent's board that has the same name. */
export const ownBoardEvent = (own: string, payload: unknown): boolean => {
	const p = (payload ?? {}) as { scope?: unknown; owner?: unknown };
	return p.scope === "global" || (p.scope === "agent" && p.owner === own);
};

/**
 * A subscription: one conversation of an agent listens to one source, and each event of the source
 * arrives there as a message and wakes the agent into a turn. Several conversations of the same
 * agent can listen to the same source, each with its own note.
 */
export interface SubscriptionConfig {
	source: string;
	/** What the agent wants to do when it is woken, in its own or your words. Given to it with every event. */
	note?: string;
	/** Only events that match (same filter as routes; keys such as "event" and "payload.x"). */
	when?: Record<string, unknown>;
	/** Wait for quiet, then handle the whole burst at once. */
	debounceMs?: number;
	/** Handle at most once in this long: the first event at once, what follows together when it is over. Default 10 s, so a chatty device cannot keep a model busy. */
	throttleMs: number;
	/** Whether that is the default, as opposed to something the subscription said. A source somebody writes through is not held back by the default: every message counts. */
	throttleDefault?: boolean;
	/** The conversation that listens: the one the agent subscribed in. "main" unless said otherwise ("on-<source>" with `separate`). */
	session: string;
	/**
	 * true: wake it in a conversation of its own ("on-<source>", or `session`) instead, and for a
	 * source that is not yours with the reduced tool set. For sources that carry strangers' text.
	 */
	separate: boolean;
	/** Replaces the standard text the agent is woken with. Templates as in routes. */
	prompt?: string;
}

/**
 * A model that answers typed questions over TypeSafe's API (POST /v1/systemone), by the name a route's
 * `ask.model` gives. On a model server pine has (`server`, its address and key), at TypeSafe itself
 * (`server: "typesafe"`, the key from signing in), or at an address of its own (`url`, `key`).
 */
export interface DecisionModel {
	server?: string;
	url?: string;
	/** For `url`: its key, from .env. For TypeSafe: the key pine was signed in with. */
	key?: string;
	/** For `url`: on the owner's network under a name that does not say so. */
	local?: boolean;
	/** The server's name for the model. */
	model: string;
	timeoutMs?: number;
}

export interface RouteConfig {
	name: string;
	on: string[];
	when?: Record<string, unknown>;
	/** Wait for this long without a new matching event, then handle all of them at once. */
	debounceMs?: number;
	/** Handle the first event at once, then at most once in this long, with what came meanwhile. */
	throttleMs?: number;
	/**
	 * Without a `prompt`: show the agent the whole event, also when it has a `text`. Otherwise an
	 * event with a text is that text and nothing else, which is right for somebody writing to the
	 * agent and wrong for a report about a message (who wrote it, where, is the rest of the event).
	 */
	whole?: boolean;
	/** Template for the debounce/throttle bucket. Default: the event topic. */
	key?: string;
	/** Write world state: key template -> value template. */
	set?: Record<string, unknown>;
	/** Publish another event. With `call`, `{{result}}` holds the model's answer. */
	publish?: { topic: string; payload?: unknown };
	/** One model call without tools or history. */
	call?: { model?: string; system?: string; prompt: string };
	/** Typed questions about the event, answered by a model or a source that decides (src/ask.ts). `{{answers.<name>}}` in `publish`. */
	ask?: AskConfig;
	/**
	 * A command run in the sandbox of `agent` (default: the main agent), in its workspace, with no model.
	 * It is handed what the route knows as JSON on stdin; what it prints is `{{output}}` (parsed when it is JSON).
	 * The command is fixed text: nothing of the event goes into it.
	 */
	run?: { command: string; agent?: string; timeoutMs?: number };
	/** The agent this route is of, when an agent other than the main one made it: it listens to that agent's own sources and acts within it (src/admin.ts, checkRoute). Goes with the agent. */
	of?: string;
	/** Full agent turn. */
	agent?: string;
	prompt?: string;
	session?: string;
	whenBusy?: "queue" | "steer";
	priority?: number;
	/** Where the agent's final answer goes. Default: the event's own reply target. false: nowhere. */
	reply?: ReplyTarget | false;
	/** Override the event's trust. "owner" gives events on this route the agent's full tool set. */
	trust?: "owner" | "untrusted";
	/** Text put in front of the event for the agent, outside the "this is data" frame. Set by subscriptions, not in pine.json. */
	preface?: string;
	/**
	 * Set by subscriptions: the event is delivered into the subscriber's own conversation, with its
	 * usual tools, as outside content. The conversation is marked with this reason, as it would be
	 * after reading a web page.
	 */
	taint?: string;
	/** Short line for listings and the UI. Template. */
	label?: string;
}

/**
 * Something that happens at a time: every so often, at set times, or once. With a `task` it wakes
 * an agent to do that task; without one it only publishes an event for a route to pick up.
 *
 * Like sources, servers and skills, a schedule is for all agents (pine.json), for one agent
 * (agent.json) or for one conversation of an agent (agent.json, with `session`).
 */
export interface ScheduleConfig {
	name: string;
	/** A one-time reminder kept in pine.db. Only the scheduler sets this, never a config file. */
	runtime?: true;
	/** Five-field cron expression in local time. */
	cron?: string;
	/** Fixed interval such as "15m", in milliseconds. */
	every?: number;
	/** Once, at this moment (milliseconds since 1970). The schedule is removed when it has fired. */
	at?: number;
	/** Each time pine has started. */
	start?: boolean;
	/** What the agent is to do when it fires, written to the agent. */
	task?: string;
	/** The conversation that is woken. Leaving it out is the agent as such: its main conversation. */
	session?: string;
	topic: string;
	payload?: unknown;
	/** Fire once at startup when a cron time passed while the daemon was down. */
	catchUp: boolean;
}

export interface HookConfig {
	topic: string;
	/** Shared secret: accepted as `Authorization: Bearer <secret>` or as an HMAC-SHA256 of the body in `X-Hub-Signature-256` / `X-Signature`. */
	secret?: string;
}

/**
 * How much an agent does without asking, and whether its shell and file tools run in a sandbox.
 * One setting says both.
 * bypass: no sandbox, and nothing asks.
 * auto:   no sandbox: the owner's whole user account and the network, like the owner at the
 *         terminal. Critical actions are checked, and after outside content what sends
 *         something out.
 * safe:   in the sandbox: its own folders, and what the owner grants. Critical actions are checked.
 * manual: in the sandbox where the machine has one; every action that changes or sends something
 *         waits for approval.
 * pine's own home and code are closed to an agent in every mode. A run that outside content
 * started is held to "safe" whatever the agent's mode.
 */
export type Level = "manual" | "safe" | "auto" | "bypass";
/**
 * "plan": the agent looks, reads and asks, and changes nothing; its answer is what it would do.
 * It lies on top of a level (`AgentConfig.level`), which says how far the looking reaches.
 */
export type Mode = Level | "plan";
export const DEFAULT_MODE = "auto";
export const LEVELS: Level[] = ["auto", "safe", "manual", "bypass"];
export const MODES: Mode[] = [...LEVELS, "plan"];
export type ToolCalls = "compact" | "standard" | "extended";
export const TOOL_CALLS: ToolCalls[] = ["compact", "standard", "extended"];
/** What a phone is told of: everything, or only what waits for the owner or went wrong. */
export type PhoneAlerts = "all" | "important";
export const PHONE_ALERTS: PhoneAlerts[] = ["all", "important"];
export type SubagentWait = "agent" | "always" | "never";
export const SUBAGENT_WAITS: SubagentWait[] = ["agent", "always", "never"];
/** Parse `defaults.chatTitles` (boolean, or legacy `"ask"`/`"auto"` -> true, `"off"` -> false). Returns undefined for invalid values. */
export function parseChatTitles(raw: unknown): boolean | undefined {
	if (typeof raw === "boolean") return raw;
	if (raw === "off") return false;
	if (raw === "ask" || raw === "auto") return true;
	return undefined;
}
/** Whether a level leaves the sandbox off: the owner's whole account and the network. */
export const unsandboxed = (level: Level) => level === "auto" || level === "bypass";
/** The levels from the one that asks most and reaches least to the one that asks nothing and reaches everything. */
const NARROW_TO_WIDE: Level[] = ["manual", "safe", "auto", "bypass"];
/** The stricter of an agent's level and a cap on it (a delegated run is held to its caller's level). No cap: the level. */
export const stricter = (level: Level, cap?: Level): Level => (cap && NARROW_TO_WIDE.indexOf(cap) < NARROW_TO_WIDE.indexOf(level) ? cap : level);

export interface SandboxConfig {
	/** Shell commands may open network connections. */
	network: boolean;
	/** Extra paths the agent may read / write, besides its workspace. */
	read: string[];
	write: string[];
	/** Allow the shared temp directories (/tmp and the user's temp dir). */
	sharedTmp: boolean;
	env: Record<string, string>;
}

/** What a run triggered by an untrusted event may use. */
export interface UntrustedProfile {
	tools: string[];
	mcp: string[];
	delegates: string[];
	publish: string[];
	stateWrite: boolean;
	subagents: boolean;
	/** Whether such a run has the board tools. What it posts is marked as coming from outside. */
	board: boolean;
}

/**
 * What pine removes by itself, and when (src/cleanup.ts). A number of days or megabytes; 0 is
 * "never" (for the trash: "at once"). pine.json has all of it under `cleanup`, for every agent; an
 * agent's own `cleanup` in its agent.json says what is different for it.
 */
export interface Cleanup {
	/** A conversation that is not pinned, not in a zone, not open in a tab, not subscribed to anything and without a schedule of its own is removed after this many days without a message. */
	conversationDays: number;
	/** A conversation placed in the Archive zone is removed after this many days. 0: keep archived conversations forever. */
	archiveDays: number;
	/** A finished ephemeral session (`_t<id>` from `fresh: true` subscriptions, `session: "new"` schedules/routes, etc.) moves to pine's trash after this many days, where it stays for `trashDays` before permanent deletion. 0: never move to trash automatically. */
	ephemeralDays: number;
	/** What a sub-agent or a task handed to another agent did, step by step (sessions/_tasks/<task>), is kept this many days after it ended. */
	runDays: number;
	/** A file in the agent's temp folder (its sandbox home's tmp) is removed this many days after it was last written. */
	scratchDays: number;
	/** The most megabytes the caches in the agent's private home may hold (npm, pip, a browser's): the ones written longest ago go first. */
	cacheMb: number;
	/** How many days a file that was tidied out of the agent's workspace waits in pine's trash before it is deleted. 0: it is deleted at once. */
	trashDays: number;
	/**
	 * How a file of the agent's workspace is tidied away when the main agent proposes it (`clean_workspace`).
	 * "auto": without a question, and only a file the agent itself said it no longer needs and that nothing
	 * wrote or used for `idleDays`. "ask": the owner confirms each list. "off": never.
	 */
	tidy: Tidy;
	/** With `tidy` "auto": a file goes only when nothing wrote or used it for this many days. */
	idleDays: number;
	/** A file an event source of the agent's received (a mail's attachment, a picture sent on Telegram) is kept this many days. A source's own `keepDays`, where it has one, comes first. */
	receivedDays: number;
	/** A design workspace in the agent's designs folder (`agents/<id>/designs`) is removed this many days after it was last changed. 0: keep forever. */
	designDays: number;
}
export type Tidy = "auto" | "ask" | "off";
export const TIDY: Tidy[] = ["auto", "ask", "off"];
/** The numbers among them: days and megabytes. */
export const CLEANUP_KEYS = ["conversationDays", "archiveDays", "ephemeralDays", "runDays", "scratchDays", "cacheMb", "trashDays", "idleDays", "receivedDays", "designDays"] as const;
export const CLEANUP_DEFAULTS: Cleanup = { conversationDays: 7, archiveDays: 7, ephemeralDays: 1, runDays: 7, scratchDays: 7, cacheMb: 1024, trashDays: 7, tidy: "auto", idleDays: 14, receivedDays: 7, designDays: 30 };
/** What is pine's own to say, for all agents at once. */
const CLEANUP_OWN = ["eventDays", "logMb", "artifactsMb", "worktreeDays", "reviewDays"] as const;
/** The folder in pine's home where tidied workspace files wait (`Cleanup.trashDays`), under `<agent>/...`. */
export const TRASH_DIR = "trash";
export const trashDir = (home: string, agentId?: string) => (agentId ? path.join(home, TRASH_DIR, agentId) : path.join(home, TRASH_DIR));
export const trashMetaFile = (cfg: Pick<PineConfig, "dataDir">) => path.join(cfg.dataDir, "trash.json");

/**
 * A folder of a workspace as `cleanup.folders` names it: a path from the top of the workspace, with
 * forward slashes, that cannot lead out of it. Undefined for anything else and the top itself.
 */
export function sweepFolder(name: unknown): string | undefined {
	if (typeof name !== "string" || name.length > 200 || name.includes("\0") || name.includes("\\") || path.isAbsolute(name)) return undefined;
	const parts = name.split("/").filter((p) => p !== "");
	if (!parts.length || parts.some((p) => p === "." || p === "..")) return undefined;
	return parts.join("/");
}

/** What holds for an agent: its own values, and pine's for what it does not say. */
export function cleanupOf(cfg: Pick<PineConfig, "cleanup">, agent: Pick<AgentConfig, "cleanup">): Cleanup & { folders: Record<string, number>; protect: string[] } {
	const said: AgentConfig["cleanup"] = agent.cleanup ?? { folders: {}, protect: [] };
	const own = Object.fromEntries(CLEANUP_KEYS.filter((k) => said[k] !== undefined).map((k) => [k, said[k]]));
	return { ...Object.fromEntries(CLEANUP_KEYS.map((k) => [k, cfg.cleanup[k]])), ...own, tidy: said.tidy ?? cfg.cleanup.tidy, folders: said.folders ?? {}, protect: said.protect ?? [] } as Cleanup & { folders: Record<string, number>; protect: string[] };
}

/** Whether a path of a workspace (from its top, forward slashes) is one of `protect`, or lies in one. */
export const isProtected = (protect: string[], rel: string): string | undefined => protect.find((p) => rel === p || rel.startsWith(`${p}/`));

/** One of `protect` that lies inside a path of a workspace, if any: a folder that holds something protected. */
export const holdsProtected = (protect: string[], rel: string): string | undefined => protect.find((p) => p.startsWith(`${rel}/`));

export type UnattendedApproval = "deny" | "ask";
export const UNATTENDED_APPROVALS: UnattendedApproval[] = ["deny", "ask"];

export interface AgentConfig {
	id: string;
	/** What its owner calls it (`isAgentName`), shown in place of its id. Nothing is found by it. Display only. */
	name?: string;
	/** pi agent dir of this agent: AGENTS.md, skills/, extensions/, settings.json, sessions/. */
	dir: string;
	description: string;
	/** Its own color in the Pine app (`#rrggbb`, lower case): the seed of its avatar's scheme. Display only. */
	color?: string;
	/** What its avatar shows in the Pine app in place of its initial: one or two characters, such as initials, as written. Display only. */
	initials?: string;
	/** The shape of its avatar in the Pine app, one of `AVATAR_SHAPES`. Display only. */
	shape?: string;
	/** How its avatar is drawn (`AVATAR_MATERIALS`) and its resting face (`AVATAR_EXPRESSIONS`). Display only. */
	material?: string;
	expression?: string;
	/** Where a conversation with it goes when the owner sends a message (`SCROLLS`). Display only. */
	scroll: Scroll;
	/** Whether UIs send notifications when this agent finishes, stops, or needs input while unfocused. Default true. */
	notify: boolean;
	workspace: string;
	model?: string;
	thinking: string;
	/** Allowlist of pi built-in tools. Undefined keeps pi's default set. */
	tools?: string[];
	mcp: Record<string, McpServerConfig>;
	/** Which global MCP servers this agent gets: all that list it (true), none (false), or these names. */
	globalMcp: boolean | string[];
	/** Event sources only this agent can subscribe to. */
	sources: Record<string, SourceConfig>;
	/** What this agent's conversations are subscribed to: its own sources or global ones. */
	subscribe: SubscriptionConfig[];
	/** True while the owner has paused this agent's event subscriptions: sources stay configured and routes pause until resumed. */
	subscriptionsPaused: boolean;
	/** What this agent does at set times: for the agent as such, or (with `session`) for one conversation. */
	schedules: ScheduleConfig[];
	extensions: string[];
	skills: string[];
	/** Load read-only standard skills from ~/.agents/skills and an opened folder's .agents/skills + .claude/skills. */
	standardSkills: boolean;
	/** Explicitly set in agent.json; undefined inherits defaults.standardSkills. */
	ownStandardSkills?: boolean;
	/** Extra instruction files loaded into the system prompt, besides AGENTS.md in the agent dir and the workspace. */
	context: string[];
	/** Agents this one may hand tasks to. "*" means every other agent. */
	delegates: string[];
	subagents: { enabled: boolean; maxParallel: number; tools?: string[]; mcp: boolean; wait: SubagentWait; ownWait?: SubagentWait };
	/** Topics the publish_event tool may publish to. */
	publish: string[];
	/** Topics of events that are nobody's (the owner's own, a webhook's) which a route of this agent's may listen to (`ownListens`). */
	listen: string[];
	state: { read: string[]; write: string[]; inject: string[] };
	trustWorkspace: boolean;
	mode: Mode;
	/** The mode in agent.json, before defaults and temporary overrides. */
	ownMode?: Mode;
	/** The mode beneath "plan": what the agent had before, and what decides its sandbox while it plans. The same as `mode` otherwise. */
	level: Level;
	/** Whether somebody chose the mode (agent.json, or defaults.mode). One that nobody chose follows what the machine can do: see `levelOf` in security.ts. */
	modeSet: boolean;
	sandbox: SandboxConfig;
	/** Tool calls that always need the owner's approval: "tool" or "tool:argument-glob". */
	approve: string[];
	/** Legacy field kept for config compatibility; owner chats no longer taint. */
	approveWhenTainted: string[];
	/**
	 * Persistent agent-level autonomous allowlist for tainted turns (`send`, `send:<source>`,
	 * `publish_event`, `publish_event:<topic>`, `mcp__<server>__*`). Survives restarts and `fresh: true`
	 * runs. Never bypasses `critical`, `ownAsks`, `agent.approve`, `mcp.approve: "always"`, `delegate`,
	 * `ask_conversation`, `subscribe`, or sandbox boundaries.
	 */
	allowWhenTainted: string[];
	/** What happens when an unattended background event run hits an unapproved gate. Undefined inherits security.unattendedApproval. */
	unattendedApproval?: UnattendedApproval;
	/** Ordered persistent permission rules ("allow" | "ask" | "deny"); last matching rule wins. */
	permissions: PermissionRule[];
	/** Profile for runs triggered by untrusted events; false refuses such runs. */
	untrusted: UntrustedProfile | false;
	bashTimeoutSec: number;
	bashDeny: string[];
	taskTimeoutSec: number;
	idleMs: number;
	settings: Record<string, unknown>;
	/**
	 * What is different for this agent in what pine removes by itself (`cleanupOf` has what holds),
	 * `folders`: folders of its workspace whose files are removed that many days after they were last
	 * written, for what the agent makes again and again and nobody needs for long (sound files, exports),
	 * and `protect`: files and folders of its workspace that nothing pine does ever removes.
	 */
	/** Opt-in A2A v1.0 over WebRTC P2P configuration for this agent (`agent.json`: `a2a`). */
	a2a?: A2AConfig;
	cleanup: Partial<Cleanup> & { folders: Record<string, number>; protect: string[] };
}

export const BUILTIN_TOOLS: readonly string[] = ["read", "bash", "edit", "write", "grep", "find", "ls"];

export interface A2AConfig {
	enabled: boolean;
	/** Optional machine or agent capability tags advertised on the P2P A2A v1.0 AgentCard. */
	capabilities: string[];
	/** Explicit opt-in allowlist of built-in tools for isolated `a2a-<taskId>~u` tasks (defaults to `[]`). */
	tools: string[];
	/** Explicit opt-in allowing trusted peers / shared rooms to clone this agent's secret-free #663 bundle over PeerChannel (`a2a.bundle`). Defaults to `false`. */
	exportable?: boolean;
}

export type CatalogFormat = "marketplace" | "ard";

export interface CatalogSourceConfig {
	id: string;
	name: string;
	source: string;
	format?: CatalogFormat;
	builtin?: boolean;
	enabled: boolean;
}

export const CATALOG_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const DEFAULT_CATALOGS: readonly CatalogSourceConfig[] = [
	{
		id: "pmndre",
		name: "Pine Official Agents",
		source: "https://github.com/pmndre/pine-agents.git",
		builtin: true,
		enabled: true,
	},
];

export interface PineConfig {
	home: string;
	dataDir: string;
	logLevel: LogLevel;
	main?: string;
	/** `mode`: for every agent that names none. Not set: auto (unattended untrusted runs always stay sandboxed in safe mode). */
	defaults: { model?: string; /** The model that judges whether a goal is met, as "provider/id". Not set: the agent's own. */ judge?: string; /** The model that checks a swarm's answer, as "provider/id". Not set: the agent's own. */ checker?: string; /** Agents introduce themselves in their answer to the first message their owner writes to them. */ introduce: boolean; /** Agents append a short predicted follow-up reply (`<pine-next>`) shown as ghost text in the composer. */ replySuggestions: boolean; /** Whether a conversation without a name gets a title that sums it up (src/titles.ts). */ chatTitles: boolean; /** The model that writes those titles, as "provider/id". Not set: the conversation's own. */ titleModel?: string; /** Tabs agents opened in the owner's own browser are closed when they are done with them. */ closeBrowserTabs: boolean; /** Load standard read-only skills from ~/.agents/skills and opened project folders (.agents/skills, .claude/skills). */ standardSkills: boolean; /** Which browser the agents use in the owner's conversations: pine's own, or the owner's own (Chrome, Brave, Edge) whenever it runs with pine's extension. Not set: pine's own. */ browser?: "chrome"; /** The engine web search uses when an agent names none (src/search.ts). Not set: Brave where pine has its key, else Keenable where it has its key, else DuckDuckGo. */ search?: "brave" | "keenable" | "duckduckgo"; subagentWait: SubagentWait; thinking: string; mode?: Mode; bashTimeoutSec: number; taskTimeoutSec: number; idleMs: number; settings: Record<string, unknown> };
	limits: {
		maxConcurrentRuns: number;
		/**
		 * Runs at a time on one model, by its whole name ("local/qwen3-coder"), where that is to be fewer or more than
		 * `maxConcurrentRuns`: a model on the owner's own computer serves one or two at once, a hosted one many, and
		 * one endpoint can serve models that are set up differently. Such a model has a queue of its own.
		 */
		models: Record<string, number>;
		/** Sub-agents one conversation runs at a time: the default of `subagents.maxParallel` for an agent that names none. */
		maxSubagents: number;
		/** The most tasks one call of `subagent` puts onto a board and starts (a pool). */
		maxPoolTasks: number;
		maxDelegationDepth: number;
		/** Largest file the download tool fetches. */
		maxDownloadMb: number;
		maxEventHops: number;
		modelHeadersTimeoutMs: number;
		modelStreamIdleMs: number;
		maxQueuedPerAgent: number;
		/** Maximum concurrent background event runs (e.g. fresh/new-session subscriptions) per agent. */
		maxBackgroundPerAgent: number;
		/** Maximum seconds a background event turn may hold a model slot (capped by agent.taskTimeoutSec when non-zero). */
		backgroundTimeoutSec: number;
		maxEventChars: number;
		/**
		 * Goal mode (src/goals.ts): how many rounds a goal gets before it stops and the owner has to
		 * say that it goes on. A round is a whole task with as many tool calls as it takes, and a
		 * small model that has not got there in twenty turns is more often stuck than nearly done.
		 */
		goalRounds: number;
		/** Goal mode: after this many rounds in a row that ended "not met" without a tool call, the goal is paused. 0: never. */
		goalIdleRounds: number;
		/** How long the judge of a goal may take before its silence counts as no verdict. */
		goalJudgeMs: number;
		/** A swarm (src/swarm.ts): how many turns its lead gets before it stops with work left and the owner has to say that it goes on. */
		swarmRounds: number;
		/**
		 * Whether pine has the idle slots of a llama.cpp server read what every conversation of an
		 * agent begins with (the tools and instructions), after the owner has used the model: the
		 * next conversation, or a sub-agent, then starts where the server has read already. It
		 * costs the server one reading of that beginning per slot, in the background.
		 */
		warmSlots: boolean;
		/** How long the model has to be left alone before an idle slot is filled. */
		warmAfterMs: number;
		/**
		 * How many conversations that had to leave their slot are kept in files of a llama.cpp
		 * server that has a folder for them (--slot-save-path), to be read back when they come
		 * again (src/slots.ts). 0: none.
		 */
		slotPages: number;
	};
	/**
	 * What pine removes by itself (src/cleanup.ts): what holds for every agent that says nothing else,
	 * and what is pine's own. `eventDays`: how far back the event log reaches, and with it the kept tool
	 * pictures and the copies of reset conversations. `logMb`: the most megabytes of data/pine.log; the
	 * oldest lines go. `artifactsMb`: the most megabytes of staged conversation, board, and remote-share
	 * artifacts on disk; least-recently-used blobs go first. `worktreeDays`: a worktree no conversation works in any more and whose work is not
	 * merged is folded after this many days (what is open is committed on its branch, the folder goes,
	 * the branch stays); 0: it stays until the owner removes it. `reviewDays`: every so many days pine has
	 * the main agent go through the agents' workspaces with them (`AgentManager.startReview`); 0: never
	 * by itself.
	 */
	cleanup: Cleanup & { eventDays: number; logMb: number; artifactsMb: number; worktreeDays: number; reviewDays: number };
	security: {
		approvalTimeoutMs: number;
		/** How long a session stays tainted after it saw outside content. */
		taint: "session" | "run" | "off";
		/** Tool name globs whose results are outside content, besides MCP servers marked `taints`. */
		taintTools: string[];
		/** Keep bypass mode in force after a session has seen outside content. Off: such a session asks again. */
		bypassWhenTainted: boolean;
		/**
		 * Whether pine asks the owner itself when a call of an agent in safe or manual mode needs a
		 * file or folder outside its sandbox, or the network (src/access.ts). Off: only the agent
		 * asks, with request_access.
		 */
		askAccess: boolean;
		/**
		 * What happens when an unattended background event run hits an unapproved gate.
		 * "deny" (default): fail fast immediately so the lane never stalls waiting for a modal.
		 * "ask": pause and request owner approval (e.g. for setups with Telegram approval buttons).
		 */
		unattendedApproval: UnattendedApproval;
	};
	/** Ordered global persistent permission rules ("allow" | "ask" | "deny"); agent rules run after these. */
	permissions: PermissionRule[];
	/** Pine-to-Pine peers (src/peers.ts): P2P WebRTC listener, LAN Bonjour visibility, and signaling service URL. */
	peers: { enabled: boolean; visible: boolean; service: string };
	/** How pine's UIs look: `theme` names a file in <home>/themes (src/themes.ts). Not set: pmndre. `view` names a
	 *  view in <home>/views for the Pine app's panel (src/views.ts), or "off"; not set: the first view there is. */
	ui: { theme?: string; view?: string; toolCalls: ToolCalls; phoneAlerts: PhoneAlerts; /** The date and time under every message of a conversation. */ messageTimes: boolean };
	/** Model provider display preferences: `hidden` lists provider ids kept out of pickers and model lists, even when signed in. `hiddenModels` lists individual `provider/model` ids kept out the same way. */
	providers: { hidden: string[]; hiddenModels: string[] };
	/** Values that must never leave the daemon in events or messages. */
	secrets: string[];
	/** The keys of the web search engines that take one (src/search.ts), from .env, where giving pine a key puts them. */
	search: { brave?: string; keenable?: string };
	/** GitHub personal access token for PR and CI status (src/github.ts), from .env only. */
	githubToken?: string;
	/** Decision models by name (src/decisions.ts): what a route's `ask.model` can name besides a chat model. */
	decisions: Record<string, DecisionModel>;
	mcp: Record<string, McpServerConfig>;
	/** Event sources every agent can subscribe to (or the agents an entry lists). */
	sources: Record<string, SourceConfig>;
	/** Source types of your own, besides the built-in ones: type name -> the module that implements it. */
	sourceTypes: Record<string, string>;
	/** Subscriptions for everyone: each agent that can use the source is woken in its main conversation. */
	subscribe: SubscriptionConfig[];
	extensions: string[];
	skills: string[];
	/** Decentralized Git/local agent & plugin catalogs (`pine.json`: `catalogs`). */
	catalogs: CatalogSourceConfig[];
	routes: RouteConfig[];
	schedules: ScheduleConfig[];
	http?: { host: string; port: number; token?: string; hooks: Record<string, HookConfig> };
	agents: Record<string, AgentConfig>;
	/** Bundled MCP servers listed in pine.json / agent.json that this version of pine does not carry (skipped at startup so older checkouts still boot). */
	unknownBundledMcp?: Array<{ where: string; name: string; pine: string }>;
}

export class ConfigError extends Error {
	problems: string[];
	constructor(problems: string[]) {
		super(`Invalid pine configuration:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
		this.problems = problems;
	}
}

/** The pine checkout: bundled MCP servers and source types live here. */
export const PINE_ROOT = path.resolve(import.meta.dirname, "..");
/**
 * How pine's own module files end: ".ts" in a checkout, where Node runs the sources as they are,
 * ".js" in the published package, which holds them compiled (Node does not run TypeScript from
 * inside node_modules). Used wherever pine names one of its own files at run time.
 */
export const EXT = import.meta.filename.endsWith(".ts") ? ".ts" : ".js";

export const defaultHome = () => path.resolve(expandHome(process.env.PINE_HOME ?? "~/.pine"));

const readJson = (file: string, problems: string[]): any => {
	try {
		const value = JSON.parse(fs.readFileSync(file, "utf8"));
		if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Use a JSON object for the configuration.");
		return value;
	} catch (e) {
		problems.push(`${file}: ${(e as Error).message}`);
		return {};
	}
};

/** Replace ${VAR} and ${VAR:-fallback} in every string of a JSON value. */
function interpolate(value: any, where: string, problems: string[], env: Record<string, string | undefined>): any {
	if (typeof value === "string") {
		return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_m, name, fallback) => {
			const v = Object.hasOwn(env, name) ? env[name] : fallback;
			if (v === undefined) problems.push(`${where}: environment variable ${name} is not set`);
			return v ?? "";
		});
	}
	if (Array.isArray(value)) return value.map((v, i) => interpolate(v, `${where}[${i}]`, problems, env));
	if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, `${where}.${k}`, problems, env)]));
	return value;
}

/**
 * pine had plugins once: modules listed under "plugins". What they did is done by event sources
 * now, which agents set up themselves. An empty list in an older file is ignored; one that still
 * names something is a problem to fix, with a pointer to what took its place.
 */
const noPlugins = (list: unknown, where: string, problems: string[]): void => {
	if (Array.isArray(list) && list.length) problems.push(`${where}: plugins are gone. Telegram, MQTT and watched folders are event sources now, which an agent sets up when you ask it to ("watch telegram", "watch ~/Scans"); see docs/references/sources.md. Take the "plugins" entry out`);
};

/**
 * Where a conversation goes in the Pine app when the owner sends a message: "top" moves the message to the top
 * of the window and writes the answer below it (the default); "follow" adds the message at the end and follows
 * the answer as it is written, as a terminal does.
 */
export const SCROLLS = ["top", "follow"] as const;
export type Scroll = (typeof SCROLLS)[number];
export const isScroll = (v: unknown): v is Scroll => SCROLLS.includes(v as Scroll);

/** An agent's color as agent.json keeps it: `#rrggbb`, in any case. */
export const isColor = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);

/** The shapes of an agent's avatar. The app draws them (`FACES` in desktop/src/components/agent-face.tsx). */
export const AVATAR_SHAPES = [
	"pine", "acorn", "mushroom", "leaf", "owl", "sprout", "log", "stone", "mountain", "cabin",
	"cat", "dog", "bunny", "bear", "mouse", "fox", "frog", "fish", "bird", "hedgehog",
	"circle", "triangle", "diamond", "squircle", "capsule", "hexagon", "pebble", "cloud", "droplet", "ghost", "spark", "pentagon", "octopus", "flower",
];
/** How an avatar is drawn: Bloub's finishes. */
export const AVATAR_MATERIALS = ["flat", "plush", "sticker", "matrix"];
/** The resting face of a Bloub avatar. */
export const AVATAR_EXPRESSIONS = ["natural", "focus", "curious", "unsure", "smile", "surprise", "concern", "firm", "drowsy"];

/**
 * An agent's initials, the text of its avatar: one or two graphemes, each a letter, a digit or an emoji (taken as text)
 * ("AB", "7", "🧑‍💻"), with no space or control character. Kept as written, in any case.
 */
export function isInitials(v: unknown): v is string {
	if (typeof v !== "string" || !v || v.length > 32 || /[\p{White_Space}\p{Cc}]/u.test(v)) return false;
	const parts = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(v)].map((g) => g.segment);
	return parts.length <= 2 && parts.every((g) => /^[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(g));
}

const strings = (v: unknown, fallback: string[]): string[] => (Array.isArray(v) ? v.map(String) : fallback);
const paths = (v: unknown, base: string): string[] => strings(v, []).map((p) => resolvePath(p, base));

const stringList = (v: unknown): v is string[] => Array.isArray(v) && v.every((item) => typeof item === "string");

function loadMcp(
	raw: unknown,
	where: string,
	problems: string[],
	unknownBundled?: Array<{ where: string; name: string; pine: string }>,
): Record<string, McpServerConfig> {
	if (raw == null) return {};
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		problems.push(`${where}: mcp must be an object of named servers`);
		return {};
	}
	const out: Record<string, McpServerConfig> = {};
	for (const [name, s] of Object.entries(raw)) {
		if (!/^[A-Za-z0-9_-]+$/.test(name)) problems.push(`${where}: invalid MCP server name "${name}"`);
		if (!s || typeof s !== "object" || Array.isArray(s)) {
			problems.push(`${where}: mcp.${name} must be an object`);
			continue;
		}
		if (s.pine && !Object.hasOwn(BUNDLED, s.pine)) {
			// Skip bundled servers from newer versions or feature branches instead of refusing to start.
			unknownBundled?.push({ where, name, pine: String(s.pine) });
			continue;
		}
		if (!s.pine && !s.command && !s.url) problems.push(`${where}: mcp.${name} needs "command", "url" or "pine"`);
		if (s.agents !== undefined && !stringList(s.agents)) problems.push(`${where}: mcp.${name}.agents must be a list of agent IDs`);
		out[name] = s as McpServerConfig;
	}
	return out;
}

function loadA2A(raw: unknown, where: string, problems: string[]): A2AConfig | undefined {
	if (raw === undefined || raw === false) return undefined;
	if (raw === true) return { enabled: true, capabilities: [], tools: [] };
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		problems.push(`${where}: a2a must be a boolean or an object`);
		return undefined;
	}
	const o = raw as Record<string, unknown>;
	if (o.enabled !== undefined && typeof o.enabled !== "boolean") problems.push(`${where}: a2a.enabled must be true or false`);
	if (o.exportable !== undefined && typeof o.exportable !== "boolean") problems.push(`${where}: a2a.exportable must be true or false`);
	if (o.capabilities !== undefined && !stringList(o.capabilities)) problems.push(`${where}: a2a.capabilities must be a list of strings`);
	let tools: string[] = [];
	if (o.tools !== undefined) {
		if (!stringList(o.tools)) {
			problems.push(`${where}: use a list of tool names for a2a.tools`);
		} else {
			const unknown = o.tools.filter((t) => !BUILTIN_TOOLS.includes(t));
			if (unknown.length) problems.push(`${where}: a2a.tools has unknown tool${unknown.length === 1 ? "" : "s"} ${unknown.join(", ")} (valid: ${BUILTIN_TOOLS.join(", ")})`);
			tools = [...new Set(o.tools.filter((t) => BUILTIN_TOOLS.includes(t)))];
		}
	}
	return {
		enabled: o.enabled === true,
		capabilities: strings(o.capabilities, []),
		tools,
		...(o.exportable === true ? { exportable: true } : {}),
	};
}

function loadAgent(id: string, dir: string, raw: any, cfg: PineConfig, problems: string[]): AgentConfig {
	const where = `agents/${id}/agent.json`;
	noPlugins(raw.plugins, `${where}: plugins`, problems);
	const workspace = raw.workspace ? resolvePath(raw.workspace, dir) : path.join(dir, "workspace");
	if (!raw.workspace) fs.mkdirSync(workspace, { recursive: true });
	else if (!fs.existsSync(workspace)) problems.push(`${where}: workspace ${workspace} does not exist`);
	// The mode is the one setting that says whether an agent works in a sandbox and how far it
	// reaches. What said it before is gone, and a file that still has it says what to write instead.
	if (raw.sandbox === false || raw.sandbox?.enabled === false) problems.push(`${where}: "sandbox": false is gone. The mode says whether an agent works in a sandbox: set "mode" to "auto" to work without one, and take the "sandbox" entry out`);
	if (raw.sandbox?.scope !== undefined) problems.push(`${where}: sandbox.scope is gone. The mode says how far an agent reaches: set "mode" to "auto" (your whole account, no sandbox) or "safe" (the agent's own folders, in the sandbox), and take the "scope" entry out`);
	const chosen: Mode | undefined = raw.mode ?? cfg.defaults.mode;
	let sub = raw.subagents === false ? { enabled: false } : raw.subagents === true || raw.subagents === undefined ? {} : raw.subagents;
	if (!sub || typeof sub !== "object" || Array.isArray(sub)) {
		problems.push(`${where}: subagents must be true, false or an object`);
		sub = {};
	}
	const maxParallel = runLimit(sub.maxParallel, cfg.limits.maxSubagents, `${where}: subagents.maxParallel`, problems);
	for (const key of ["enabled", "mcp"]) if (sub[key] !== undefined && typeof sub[key] !== "boolean") problems.push(`${where}: use true or false for subagents.${key}`);
	if (sub.tools !== undefined && !stringList(sub.tools)) problems.push(`${where}: use a list of tool names for subagents.tools`);
	const state = raw.state ?? {};
	if (raw.color !== undefined && !isColor(raw.color)) problems.push(`${where}: color must be written #rrggbb, for example #e0805a (got ${JSON.stringify(raw.color)})`);
	if (raw.shape !== undefined && !AVATAR_SHAPES.includes(raw.shape)) problems.push(`${where}: shape is one of ${AVATAR_SHAPES.join(", ")} (got ${JSON.stringify(raw.shape)})`);
	if (raw.material !== undefined && !AVATAR_MATERIALS.includes(raw.material)) problems.push(`${where}: material is one of ${AVATAR_MATERIALS.join(", ")} (got ${JSON.stringify(raw.material)})`);
	if (raw.expression !== undefined && !AVATAR_EXPRESSIONS.includes(raw.expression)) problems.push(`${where}: expression is one of ${AVATAR_EXPRESSIONS.join(", ")} (got ${JSON.stringify(raw.expression)})`);
	if (raw.name !== undefined && !isAgentName(raw.name)) problems.push(`${where}: name is what the agent is called on screen, up to ${MAX_AGENT_NAME} characters on one line, for example "Pine Bot" (got ${JSON.stringify(raw.name)})`);
	if (raw.initials !== undefined && !isInitials(raw.initials)) problems.push(`${where}: initials are one or two characters, for example "AB" or "7" (got ${JSON.stringify(raw.initials)})`);
	if (raw.scroll !== undefined && !isScroll(raw.scroll)) problems.push(`${where}: scroll is one of ${SCROLLS.join(", ")} (got ${JSON.stringify(raw.scroll)})`);
	if (raw.notify !== undefined && typeof raw.notify !== "boolean") problems.push(`${where}: notify must be true or false (got ${JSON.stringify(raw.notify)})`);
	if (raw.standardSkills !== undefined && typeof raw.standardSkills !== "boolean") problems.push(`${where}: standardSkills must be true or false (got ${JSON.stringify(raw.standardSkills)})`);
	if (sub.wait !== undefined && !SUBAGENT_WAITS.includes(sub.wait)) problems.push(`${where}: subagents.wait is one of ${SUBAGENT_WAITS.join(", ")} (got ${JSON.stringify(sub.wait)})`);
	return {
		id,
		dir,
		name: isAgentName(raw.name) ? raw.name : undefined,
		description: raw.description ?? "",
		// Always a key, also without a color: a change that takes it away is taken over with Object.assign.
		color: isColor(raw.color) ? raw.color.toLowerCase() : undefined,
		// The same for the initials.
		initials: isInitials(raw.initials) ? raw.initials : undefined,
		shape: AVATAR_SHAPES.includes(raw.shape) ? raw.shape : undefined,
		material: AVATAR_MATERIALS.includes(raw.material) ? raw.material : undefined,
		expression: AVATAR_EXPRESSIONS.includes(raw.expression) ? raw.expression : undefined,
		scroll: isScroll(raw.scroll) ? raw.scroll : "top",
		notify: raw.notify !== false,
		workspace,
		model: raw.model,
		thinking: raw.thinking ?? cfg.defaults.thinking,
		tools: Array.isArray(raw.tools) ? raw.tools.map(String) : undefined,
		mcp: loadMcp(raw.mcp, where, problems, cfg.unknownBundledMcp),
		globalMcp: raw.globalMcp ?? true,
		sources: loadSources(raw.sources, dir, `${where}: sources`, problems, Object.keys(cfg.sourceTypes)),
		subscribe: loadSubscriptions(raw.subscribe, `${where}: subscribe`, problems),
		subscriptionsPaused: raw.subscriptionsPaused === true,
		schedules: loadSchedules(raw.schedules, problems, where, id),
		extensions: paths(raw.extensions, dir),
		skills: paths(raw.skills, dir),
		standardSkills: typeof raw.standardSkills === "boolean" ? raw.standardSkills : cfg.defaults.standardSkills,
		ownStandardSkills: typeof raw.standardSkills === "boolean" ? raw.standardSkills : undefined,
		context: paths(raw.context, dir),
		delegates: strings(raw.delegates, ["*"]),
		subagents: { enabled: sub.enabled ?? true, maxParallel, tools: sub.tools, mcp: sub.mcp ?? true, wait: sub.wait ?? cfg.defaults.subagentWait, ...(sub.wait !== undefined ? { ownWait: sub.wait } : {}) },
		publish: strings(raw.publish, []).filter((t) => {
			const wrong = publishProblem(t);
			if (wrong) problems.push(`${where}: publish: ${wrong}`);
			return !wrong;
		}),
		listen: strings(raw.listen, []).filter((t) => {
			const wrong = listenProblem(t);
			if (wrong) problems.push(`${where}: listen: ${wrong}`);
			return !wrong;
		}),
		state: { read: strings(state.read, ["#"]), write: strings(state.write, [`agent/${id}/#`]), inject: strings(state.inject, []) },
		trustWorkspace: raw.trustWorkspace === true,
		mode: chosen ?? DEFAULT_MODE,
		ownMode: raw.mode,
		level: DEFAULT_MODE,
		modeSet: chosen !== undefined,
		sandbox: {
			network: raw.sandbox?.network === true,
			read: paths(raw.sandbox?.read, dir),
			write: paths(raw.sandbox?.write, dir),
			sharedTmp: raw.sandbox?.sharedTmp !== false,
			env: raw.sandbox?.env ?? {},
		},
		cleanup: agentCleanup(raw.cleanup, where, problems),
		approve: strings(raw.approve, []),
		approveWhenTainted: strings(raw.approveWhenTainted, []),
		allowWhenTainted: strings(raw.allowWhenTainted, []),
		unattendedApproval:
			raw.unattendedApproval !== undefined
				? UNATTENDED_APPROVALS.includes(raw.unattendedApproval)
					? (raw.unattendedApproval as UnattendedApproval)
					: (problems.push(`${where}: unattendedApproval must be one of ${UNATTENDED_APPROVALS.join(", ")}`), undefined)
				: undefined,
		permissions: loadPermissions(raw.permissions, `${where}: permissions`, problems),
		untrusted:
			raw.untrusted === false
				? false
				: {
						tools: strings(raw.untrusted?.tools, ["read", "grep", "find", "ls"]),
						mcp: strings(raw.untrusted?.mcp, []),
						delegates: strings(raw.untrusted?.delegates, []),
						publish: strings(raw.untrusted?.publish, []),
						stateWrite: raw.untrusted?.stateWrite === true,
						subagents: raw.untrusted?.subagents === true,
						board: raw.untrusted?.board === true,
					},
		bashTimeoutSec: raw.bashTimeoutSec ?? cfg.defaults.bashTimeoutSec,
		bashDeny: strings(raw.bashDeny, []),
		taskTimeoutSec: raw.taskTimeoutSec ?? cfg.defaults.taskTimeoutSec,
		idleMs: raw.idleMs !== undefined ? parseDuration(raw.idleMs) : cfg.defaults.idleMs,
		settings: { ...cfg.defaults.settings, ...(raw.settings ?? {}) },
		a2a: loadA2A(raw.a2a, where, problems),
	};
}

function loadRoutes(raw: unknown, problems: string[]): RouteConfig[] {
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) {
		problems.push("pine.json: routes must be an array");
		return [];
	}
	return raw.flatMap((r, i) => {
		const where = `pine.json: routes[${i}]`;
		const topics = Array.isArray(r?.on) ? r.on : [r?.on];
		if (!topics.length || topics.some((t: unknown) => typeof t !== "string" || !t.trim())) {
			problems.push(`${where}: use a topic or a nonempty list of topics for "on"`);
			return [];
		}
		if (!r.agent && !r.call && !r.ask && !r.publish && !r.set && !r.run) problems.push(`${where}: needs one of agent, call, ask, publish, set, run`);
		if (r.run !== undefined) {
			if (!r.run || typeof r.run.command !== "string" || !r.run.command.trim()) problems.push(`${where}: run needs "command": what is run, e.g. "python3 ui/answer.py"`);
			else if (/\{\{/.test(r.run.command)) problems.push(`${where}: run's command is fixed text: it is given the event as JSON on stdin, so leave {{...}} out of it`);
			if (r.run?.agent !== undefined && typeof r.run.agent !== "string") problems.push(`${where}: run's "agent" is the agent in whose sandbox it runs`);
		}
		if (r.agent && r.call) problems.push(`${where}: use either agent or call, not both`);
		if (r.ask !== undefined) {
			const wrong = askProblem(r.ask);
			if (wrong) problems.push(`${where}: ${wrong}`);
			if (r.agent || r.call) problems.push(`${where}: ask stands with run, publish or set, not with agent or call: a script acts on its answers, they go out as an event or into shared state, and a second route can wake an agent`);
			if (!r.publish && !r.set && !r.run) problems.push(`${where}: ask needs "run", "publish" or "set": a script acts on its answers, or they go out as an event, or into shared state ({{answers.<name>}})`);
		}
		if (r.call && typeof r.call.prompt !== "string") problems.push(`${where}: call needs "prompt"`);
		if (r.publish && typeof r.publish.topic !== "string") problems.push(`${where}: publish needs "topic"`);
		else if (r.publish && matchesAny(RESERVED_TOPICS, r.publish.topic.trim())) problems.push(`${where}: "${r.publish.topic}" is a topic only pine itself publishes on`);
		if (r.reply !== undefined) {
			const wrong = replyProblem(r.reply, r.of);
			if (wrong) problems.push(`${where}: ${wrong}`);
		}
		return [
			{
				...r,
				name: r.name ?? `route${i}`,
				on: topics,
				debounceMs: r.debounceMs !== undefined ? parseDuration(r.debounceMs) : undefined,
				throttleMs: r.throttleMs !== undefined ? parseDuration(r.throttleMs) : undefined,
				...(r.run && typeof r.run === "object" ? { run: { ...r.run, timeoutMs: r.run.timeout !== undefined ? parseDuration(r.run.timeout) : r.run.timeoutMs } } : {}),
			},
		];
	});
}

/** `file`: where the list stands. `agent`: the agent it belongs to, whose schedules need a task and are published under its name. */
export function loadSchedules(raw: unknown, problems: string[], file = "pine.json", agent?: string): ScheduleConfig[] {
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) {
		problems.push(`${file}: schedules must be an array`);
		return [];
	}
	return raw.flatMap((s, i) => {
		const where = `${file}: schedules[${i}]`;
		if (!s?.name) {
			problems.push(`${where}: needs "name"`);
			return [];
		}
		if (!/^[a-z][a-z0-9_-]{0,39}$/.test(s.name)) problems.push(`${where}: a schedule's name is lowercase letters, digits, - and _`);
		if (s.start !== undefined && s.start !== true) problems.push(`${where}: "start" is true (each time pine starts) or left out`);
		if ([s.cron, s.every, s.at, s.start === true ? true : undefined].filter((x) => x !== undefined).length !== 1) problems.push(`${where}: needs exactly one of cron, every, at, start`);
		const task = typeof s.task === "string" && s.task.trim() ? s.task.trim() : undefined;
		if (agent && !task) problems.push(`${where}: needs "task": what the agent is to do when it fires`);
		let every: number | undefined;
		let at: number | undefined;
		try {
			every = s.every !== undefined ? parseDuration(s.every) : undefined;
			if (s.at !== undefined) {
				at = typeof s.at === "number" ? s.at : Date.parse(String(s.at));
				if (!Number.isFinite(at)) throw new Error(`"${s.at}" is not a time. Write it as 2026-12-24T17:00`);
			}
		} catch (e) {
			problems.push(`${where}: ${(e as Error).message}`);
		}
		const key = agent ? `${s.name}@${agent}` : s.name;
		// A task that was due while pine was not running is still worth doing; an event for a route is not repeated unless asked.
		return [{ name: s.name, cron: s.cron, every, at, ...(s.start === true ? { start: true } : {}), task, session: typeof s.session === "string" && s.session ? s.session : undefined, topic: s.topic ?? `timer/${key}`, payload: s.payload, catchUp: s.catchUp === undefined ? Boolean(task) : s.catchUp === true }];
	});
}

/** Upper bounds for set_setting. A file can also specify larger counts or use ${NAME}. */
export const RUN_LIMITS = { maxConcurrentRuns: 64, maxSubagents: 32, maxPoolTasks: 1000 } as const;

function runLimit(raw: unknown, fallback: number, where: string, problems: string[]): number {
	if (raw == null) return fallback;
	const n = positiveAmount(typeof raw === "string" ? Number(raw) : raw);
	if (n === undefined) problems.push(`${where} must be a positive whole number`);
	return n ?? fallback;
}

/** The most runs at a time a model can be given. */
export const MAX_MODEL_RUNS = 64;
/** The name of a model server or provider, as it stands before the "/" of a model. */
export const SERVER_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/;
export const modelLimit = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= MAX_MODEL_RUNS;
/** A model's whole name: its server or provider, a "/", and its id as the server names it. */
export const MODEL_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}\/[A-Za-z0-9._:@/+=,()[\]-]{1,160}$/;
/** `limits.models` as it is used: only what is a model's name and a number that can be one. (What is wrong with the rest, `problems` says.) */
/** Whether a model provider id is hidden from model pickers and listings. */
export const isProviderHidden = (cfg: Pick<PineConfig, "providers">, provider: string): boolean => cfg.providers.hidden.includes(provider);
/** Whether a model is hidden from model pickers and listings: its provider is hidden, or the model itself is. */
export const isModelHidden = (cfg: Pick<PineConfig, "providers">, ref: string): boolean => {
	const provider = ref.slice(0, Math.max(0, ref.indexOf("/")));
	return Boolean(provider && cfg.providers.hidden.includes(provider)) || cfg.providers.hiddenModels.includes(ref);
};

const hiddenProviders = (raw: unknown, problems: string[]): string[] => {
	if (raw === undefined) return [];
	if (typeof raw !== "object" || !raw || Array.isArray(raw)) {
		problems.push('pine.json: providers is an object, for example { "hidden": ["openrouter"] }');
		return [];
	}
	const list = (raw as Record<string, unknown>).hidden;
	if (list === undefined) return [];
	if (!Array.isArray(list) || list.some((x) => typeof x !== "string" || !SERVER_KEY.test(x))) {
		problems.push('pine.json: providers.hidden is a list of provider ids, for example ["openrouter"]');
		return [];
	}
	return [...new Set(list)].sort();
};

const hiddenModels = (raw: unknown, problems: string[]): string[] => {
	if (raw === undefined) return [];
	if (typeof raw !== "object" || !raw || Array.isArray(raw)) return [];
	const list = (raw as Record<string, unknown>).hiddenModels;
	if (list === undefined) return [];
	if (!Array.isArray(list) || list.some((x) => typeof x !== "string" || !MODEL_KEY.test(x))) {
		problems.push('pine.json: providers.hiddenModels is a list of models, for example ["openrouter/openai/gpt-4o-mini"]');
		return [];
	}
	return [...new Set(list)].sort();
};

const modelLimits = (raw: unknown): Record<string, number> => Object.fromEntries(Object.entries(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}).filter(([name, n]) => MODEL_KEY.test(name) && modelLimit(n))) as Record<string, number>;

/** An agent's own `cleanup`: only what it says itself, and the folders of its workspace that are swept by age. */
function agentCleanup(raw: any, where: string, problems: string[]): AgentConfig["cleanup"] {
	const out: AgentConfig["cleanup"] = { folders: {}, protect: [] };
	if (raw === undefined) return out;
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		problems.push(`${where}: cleanup is an object, for example { "conversationDays": 3, "folders": { "audio": 2 } }`);
		return out;
	}
	for (const [k, v] of Object.entries(raw)) {
		if (k === "folders" || k === "protect") continue;
		if (k === "tidy") {
			if (TIDY.includes(v as Tidy)) out.tidy = v as Tidy;
			else problems.push(`${where}: cleanup.tidy is one of ${TIDY.join(", ")} (got ${JSON.stringify(v)})`);
		} else if (!(CLEANUP_KEYS as readonly string[]).includes(k)) problems.push(`${where}: cleanup.${k} is not a setting of an agent. There are: ${CLEANUP_KEYS.join(", ")}, tidy, folders, protect`);
		else if (amount(v) === undefined) problems.push(`${where}: cleanup.${k} is a whole number, 0 or more (got ${JSON.stringify(v)})`);
		else out[k as (typeof CLEANUP_KEYS)[number]] = v as number;
	}
	const folders = raw.folders;
	if (folders !== undefined && (!folders || typeof folders !== "object" || Array.isArray(folders))) problems.push(`${where}: cleanup.folders gives folders of the workspace a number of days, for example { "audio": 2 }`);
	else
		for (const [name, days] of Object.entries(folders ?? {})) {
			const folder = sweepFolder(name);
			if (!folder) problems.push(`${where}: cleanup.folders: "${name}" is not a folder of the workspace. Name it from the top of the workspace, for example "audio" or "out/sound"`);
			else if (!(typeof days === "number" && Number.isInteger(days) && days > 0 && days <= 3650)) problems.push(`${where}: cleanup.folders: "${name}" needs a whole number of days from 1 to 3650 (got ${JSON.stringify(days)})`);
			else out.folders[folder] = days;
		}
	const protect = raw.protect;
	if (protect !== undefined && !Array.isArray(protect)) problems.push(`${where}: cleanup.protect lists files and folders of the workspace that are never removed, for example ["projects", "contacts.csv"]`);
	else
		for (const name of protect ?? []) {
			const p = sweepFolder(name);
			if (!p) problems.push(`${where}: cleanup.protect: "${name}" is not a path in the workspace. Name it from the top of the workspace, for example "projects"`);
			else if (!out.protect.includes(p)) out.protect.push(p);
		}
	// (A protected path inside a folder emptied by age is fine: it stays, and the rest of the folder goes by age.)
	for (const folder of Object.keys(out.folders)) {
		const p = isProtected(out.protect, folder);
		if (p) problems.push(`${where}: cleanup: "${folder}" is emptied by age and "${p}" is protected; one of them has to go`);
	}
	return out;
}

/** A whole number of days or megabytes in a `cleanup` entry: 0 or more. Undefined for anything else, and for none. */
const amount = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined);
const positiveAmount = (v: unknown): number | undefined => {
	const n = amount(v);
	return n !== undefined && n > 0 ? n : undefined;
};

const loadCatalogs = (raw: unknown, problems: string[]): CatalogSourceConfig[] => {
	if (raw === undefined) return DEFAULT_CATALOGS.map((c) => ({ ...c }));
	if (!Array.isArray(raw)) {
		problems.push('pine.json: catalogs must be a list of catalog entries (e.g. [{ "id": "pmndre", "name": "Pine Official Agents", "source": "https://github.com/pmndre/pine-agents.git", "enabled": true }])');
		return [];
	}
	const seen = new Set<string>();
	const out: CatalogSourceConfig[] = [];
	for (let i = 0; i < raw.length; i++) {
		const entry = raw[i];
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
			problems.push(`pine.json: catalogs[${i}] must be an object`);
			continue;
		}
		const obj = entry as Record<string, unknown>;
		const id = typeof obj.id === "string" ? obj.id.trim() : "";
		if (!id || !CATALOG_ID_RE.test(id) || Object.hasOwn(Object.prototype, id)) {
			problems.push(`pine.json: catalogs[${i}].id must be lowercase letters, digits, "-" and "_" (got ${JSON.stringify(obj.id)})`);
			continue;
		}
		if (seen.has(id)) {
			problems.push(`pine.json: duplicate catalog id "${id}"`);
			continue;
		}
		const source = typeof obj.source === "string" ? obj.source.trim() : "";
		if (!source || source.startsWith("-") || /[\u0000-\u001f]/.test(source) || source.startsWith("ext::")) {
			problems.push(`pine.json: catalogs.${id}.source must be a valid local path or git URL`);
			continue;
		}
		if (obj.name !== undefined && (typeof obj.name !== "string" || !obj.name.trim())) {
			problems.push(`pine.json: catalogs.${id}.name must be a non-empty string`);
			continue;
		}
		if (obj.enabled !== undefined && typeof obj.enabled !== "boolean") {
			problems.push(`pine.json: catalogs.${id}.enabled must be true or false`);
			continue;
		}
		if (obj.builtin !== undefined && typeof obj.builtin !== "boolean") {
			problems.push(`pine.json: catalogs.${id}.builtin must be true or false`);
			continue;
		}
		if (obj.format !== undefined && obj.format !== "marketplace" && obj.format !== "ard") {
			problems.push(`pine.json: catalogs.${id}.format must be "marketplace" or "ard"`);
			continue;
		}
		seen.add(id);
		out.push({
			id,
			name: typeof obj.name === "string" && obj.name.trim() ? obj.name.trim() : id,
			source,
			...(obj.format === "marketplace" || obj.format === "ard" ? { format: obj.format } : {}),
			...(obj.builtin === true ? { builtin: true } : {}),
			enabled: obj.enabled !== false,
		});
	}
	return out;
};

/** Read `<home>/pine.json`, `<home>/.env` and every `<home>/agents/<id>/agent.json`. Throws ConfigError. */
export function loadConfig(home = defaultHome()): PineConfig {
	const problems: string[] = [];
	home = path.resolve(expandHome(home));
	const file = path.join(home, "pine.json");
	if (!fs.existsSync(file)) throw new ConfigError([`${file} not found. Run "pine init ${home}" to create a home directory.`]);

	// Secrets from .env are used to fill in the configuration only. They are not exported to the
	// process environment, so agent shells and MCP servers do not inherit them.
	const envFile = path.join(home, ".env");
	const fileEnv = fs.existsSync(envFile) ? (parseEnv(fs.readFileSync(envFile, "utf8")) as Record<string, string>) : {};
	const env = { ...process.env, PINE_HOME: home, PINE_ROOT, ...fileEnv };

	const raw = interpolate(readJson(file, problems), "pine.json", problems, env);
	noPlugins(raw?.plugins, "pine.json: plugins", problems);
	const d = raw.defaults ?? {};
	if (d.scope !== undefined) problems.push('pine.json: defaults.scope is gone. The mode says how far an agent reaches: set defaults.mode to "safe" to keep all agents in the sandbox or to "auto" to give all agents your whole account, and take the "scope" entry out');
	// Source types of the owner's own: a name and the module behind it.
	const sourceTypes: Record<string, string> = {};
	for (const [name, file] of Object.entries(raw.sourceTypes && typeof raw.sourceTypes === "object" ? raw.sourceTypes : {})) {
		if (!/^[a-z][a-z0-9_-]{0,39}$/.test(name) || SOURCE_TYPES.includes(name)) problems.push(`pine.json: sourceTypes.${name}: a type name is lowercase letters, digits, - and _, and not one of the built-in types`);
		else if (typeof file !== "string" || !file) problems.push(`pine.json: sourceTypes.${name} must be the path of a module`);
		else sourceTypes[name] = resolvePath(file, home);
	}
	const l = raw.limits ?? {};
	const c = raw.cleanup && typeof raw.cleanup === "object" && !Array.isArray(raw.cleanup) ? raw.cleanup : {};
	if (raw.cleanup !== undefined && c !== raw.cleanup) problems.push('pine.json: cleanup is an object, for example { "conversationDays": 7, "cacheMb": 1024 }');
	for (const [k, v] of Object.entries(c)) {
		if (k === "tidy") {
			if (!TIDY.includes(v as Tidy)) problems.push(`pine.json: cleanup.tidy is one of ${TIDY.join(", ")} (got ${JSON.stringify(v)})`);
		} else if (![...CLEANUP_KEYS, ...CLEANUP_OWN].includes(k as any)) problems.push(`pine.json: cleanup.${k} is not a setting. There are: ${[...CLEANUP_KEYS, "tidy", ...CLEANUP_OWN].join(", ")}`);
		else if (amount(v) === undefined) problems.push(`pine.json: cleanup.${k} is a whole number, 0 or more (got ${JSON.stringify(v)})`);
	}
	if (c.eventDays !== undefined && positiveAmount(c.eventDays) === undefined) problems.push("pine.json: cleanup.eventDays is a whole number above 0: the event log reaches back some time");
	if (c.eventDays === undefined && l.eventRetentionDays !== undefined && positiveAmount(l.eventRetentionDays) === undefined) problems.push("pine.json: limits.eventRetentionDays is a whole number above 0: the event log reaches back some time");
	if (c.logMb !== undefined && positiveAmount(c.logMb) === undefined) problems.push("pine.json: cleanup.logMb is a whole number above 0: the log keeps its latest lines");
	if (c.artifactsMb !== undefined && positiveAmount(c.artifactsMb) === undefined) problems.push("pine.json: cleanup.artifactsMb is a whole number above 0: staged artifacts stay within this limit");
	const cfg: PineConfig = {
		home,
		dataDir: resolvePath(raw.dataDir ?? "data", home),
		logLevel: raw.logLevel ?? "info",
		main: raw.main,
		defaults: {
			model: d.model,
			judge: typeof d.judge === "string" && d.judge ? d.judge : undefined,
			checker: typeof d.checker === "string" && d.checker ? d.checker : undefined,
			introduce: d.introduce !== false,
			replySuggestions: d.replySuggestions !== false,
			chatTitles: d.chatTitles !== false,
			titleModel: typeof d.titleModel === "string" && d.titleModel ? d.titleModel : undefined,
			closeBrowserTabs: d.closeBrowserTabs !== false,
			standardSkills: d.standardSkills === true,
			browser: d.browser === "chrome" ? "chrome" : undefined,
			search: ["brave", "keenable", "duckduckgo"].includes(d.search) ? d.search : undefined,
			subagentWait: SUBAGENT_WAITS.includes(d.subagentWait) ? d.subagentWait : "agent",
			thinking: d.thinking ?? "medium",
			mode: d.mode,
			bashTimeoutSec: d.bashTimeoutSec ?? 900,
			taskTimeoutSec: d.taskTimeoutSec ?? 7200,
			idleMs: parseDuration(d.idleMs ?? "15m"),
			settings: d.settings ?? {},
		},
		limits: {
			maxConcurrentRuns: runLimit(l.maxConcurrentRuns, 8, "pine.json: limits.maxConcurrentRuns", problems),
			models: modelLimits(l.models),
			maxSubagents: runLimit(l.maxSubagents, 4, "pine.json: limits.maxSubagents", problems),
			maxPoolTasks: runLimit(l.maxPoolTasks, 100, "pine.json: limits.maxPoolTasks", problems),
			maxDelegationDepth: l.maxDelegationDepth ?? 3,
			maxDownloadMb: l.maxDownloadMb ?? 200,
			warmSlots: l.warmSlots ?? true,
			warmAfterMs: l.warmAfterMs ?? 3000,
			slotPages: l.slotPages ?? 6,
			maxEventHops: l.maxEventHops ?? 8,
			modelHeadersTimeoutMs: parseDuration(l.modelHeadersTimeoutMs ?? "10m"),
			modelStreamIdleMs: parseDuration(l.modelStreamIdleMs ?? "5m"),
			maxQueuedPerAgent: l.maxQueuedPerAgent ?? 50,
			maxBackgroundPerAgent: Math.max(1, Math.floor(Number(l.maxBackgroundPerAgent ?? 2)) || 2),
			backgroundTimeoutSec: l.backgroundTimeoutSec !== undefined ? Math.max(1, Math.floor(Number(l.backgroundTimeoutSec)) || 600) : 600,
			maxEventChars: l.maxEventChars ?? 20_000,
			goalRounds: Math.max(1, Math.floor(Number(l.goalRounds ?? 20)) || 20),
			goalIdleRounds: Math.max(0, Math.floor(Number(l.goalIdleRounds ?? 3)) || 0),
			goalJudgeMs: parseDuration(l.goalJudgeTimeout ?? "90s"),
			swarmRounds: Math.max(1, Math.floor(Number(l.swarmRounds ?? 8)) || 8),
		},
		cleanup: {
			...(Object.fromEntries(CLEANUP_KEYS.map((k) => [k, amount(c[k]) ?? (k === "conversationDays" ? amount(l.conversationDays) : undefined) ?? CLEANUP_DEFAULTS[k]])) as unknown as Cleanup),
			tidy: TIDY.includes(c.tidy) ? c.tidy : CLEANUP_DEFAULTS.tidy,
			// (limits.eventRetentionDays and limits.conversationDays are these two under their old names, still read.)
			eventDays: positiveAmount(c.eventDays) ?? positiveAmount(l.eventRetentionDays) ?? 30,
			logMb: positiveAmount(c.logMb) ?? 10,
			artifactsMb: positiveAmount(c.artifactsMb) ?? 4096,
			worktreeDays: amount(c.worktreeDays) ?? 7,
			reviewDays: amount(c.reviewDays) ?? 7,
		},
		security: {
			approvalTimeoutMs: parseDuration(raw.security?.approvalTimeout ?? "5m"),
			taint: "off",
			taintTools: strings(raw.security?.taintTools, []),
			bypassWhenTainted: true,
			askAccess: raw.security?.askAccess !== false,
			unattendedApproval: UNATTENDED_APPROVALS.includes(raw.security?.unattendedApproval) ? (raw.security.unattendedApproval as UnattendedApproval) : "deny",
		},
		permissions: loadPermissions(raw.permissions, "pine.json: permissions", problems),
		peers: {
			enabled: raw.peers?.enabled !== false,
			visible: raw.peers?.visible !== false,
			service: resolveMeetService(raw.peers?.service, process.env.PINE_PEER_SERVICE),
		},
		ui: { theme: typeof raw.ui?.theme === "string" && raw.ui.theme ? raw.ui.theme : undefined, view: typeof raw.ui?.view === "string" && raw.ui.view ? raw.ui.view : undefined, toolCalls: TOOL_CALLS.includes(raw.ui?.toolCalls) ? raw.ui.toolCalls : "standard", phoneAlerts: PHONE_ALERTS.includes(raw.ui?.phoneAlerts) ? raw.ui.phoneAlerts : "all", messageTimes: raw.ui?.messageTimes === true },
		providers: { hidden: hiddenProviders(raw.providers, problems), hiddenModels: hiddenModels(raw.providers, problems) },
		secrets: Object.values(fileEnv).filter((v) => v.length >= 8),
		search: { ...(fileEnv.BRAVE_API_KEY ? { brave: fileEnv.BRAVE_API_KEY } : {}), ...(fileEnv.KEENABLE_API_KEY ? { keenable: fileEnv.KEENABLE_API_KEY } : {}) },
		...(fileEnv.GITHUB_TOKEN ? { githubToken: fileEnv.GITHUB_TOKEN } : {}),
		decisions: loadDecisions(raw.decisions, raw.sources, env, problems),
		mcp: {},
		unknownBundledMcp: [],
		sources: loadSources(raw.sources, home, "pine.json: sources", problems, Object.keys(sourceTypes)),
		sourceTypes,
		subscribe: loadSubscriptions(raw.subscribe, "pine.json: subscribe", problems),
		extensions: paths(raw.extensions, home),
		skills: paths(raw.skills, home),
		catalogs: loadCatalogs(raw.catalogs, problems),
		routes: loadRoutes(raw.routes, problems),
		schedules: loadSchedules(raw.schedules, problems),
		http: raw.http === false ? undefined : { host: raw.http?.host ?? "127.0.0.1", port: raw.http?.port ?? 7463, token: raw.http?.token, hooks: {} },
		// Many callers look up an agent by an ID from a request. Only loaded agents may match.
		agents: Object.create(null),
	};
	cfg.mcp = loadMcp(raw.mcp, "pine.json", problems, cfg.unknownBundledMcp);
	// The reviewer is gone: no model judges an action any more. What configured it says so.
	for (const key of ["review", "reviewer", "reviewTimeout", "rules"]) {
		if (raw.security?.[key] !== undefined) problems.push(`pine.json: security.${key} is gone: pine has no reviewer any more. In auto and safe mode you are asked about critical actions, and after outside content about what is sent out. Take the entry out${key === "reviewer" ? ' (the model that judges goals is "defaults.judge" now)' : ""}`);
	}
	if (raw.ui?.theme !== undefined && !(typeof raw.ui.theme === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(raw.ui.theme))) problems.push('pine.json: ui.theme names a theme by the file name in the themes folder, without .json, for example "pmndre"');
	if (raw.ui?.view !== undefined && !(typeof raw.ui.view === "string" && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(raw.ui.view))) problems.push('pine.json: ui.view names a view by the file name in the views folder, without .ts, for example "house", or is "off"');
	if (raw.ui?.phoneAlerts !== undefined && !PHONE_ALERTS.includes(raw.ui.phoneAlerts)) problems.push(`pine.json: ui.phoneAlerts is one of ${PHONE_ALERTS.join(", ")}`);
	if (raw.ui?.messageTimes !== undefined && typeof raw.ui.messageTimes !== "boolean") problems.push("pine.json: ui.messageTimes is true or false");
	if (raw.ui?.toolCalls !== undefined && !TOOL_CALLS.includes(raw.ui.toolCalls)) problems.push(`pine.json: ui.toolCalls is one of ${TOOL_CALLS.join(", ")}`);
	if (raw.security?.unattendedApproval !== undefined && !UNATTENDED_APPROVALS.includes(raw.security.unattendedApproval)) problems.push(`pine.json: security.unattendedApproval is one of ${UNATTENDED_APPROVALS.join(", ")}`);
	if (d.mode !== undefined && !MODES.includes(d.mode)) problems.push(`pine.json: defaults.mode must be one of ${MODES.join(", ")}`);
	if (d.subagentWait !== undefined && !SUBAGENT_WAITS.includes(d.subagentWait)) problems.push(`pine.json: defaults.subagentWait is one of ${SUBAGENT_WAITS.join(", ")}`);
	if (d.standardSkills !== undefined && typeof d.standardSkills !== "boolean") problems.push("pine.json: defaults.standardSkills is true or false");
	if (d.closeBrowserTabs !== undefined && typeof d.closeBrowserTabs !== "boolean") problems.push("pine.json: defaults.closeBrowserTabs is true or false");
	if (d.chatTitles !== undefined && typeof d.chatTitles !== "boolean") problems.push("pine.json: defaults.chatTitles is true or false");
	if (d.titleModel !== undefined && !/^[^/\s]+\/\S+$/.test(String(d.titleModel))) problems.push("pine.json: defaults.titleModel names a model as provider/model-id");
	if (d.replySuggestions !== undefined && typeof d.replySuggestions !== "boolean") problems.push("pine.json: defaults.replySuggestions is true or false");
	if (d.chatTitles !== undefined && parseChatTitles(d.chatTitles) === undefined) problems.push("pine.json: defaults.chatTitles is true or false");
	if (d.judge !== undefined && !/^[^/\s]+\/\S+$/.test(String(d.judge))) problems.push("pine.json: defaults.judge names a model as provider/model-id");
	if (l.models !== undefined && (typeof l.models !== "object" || !l.models || Array.isArray(l.models) || Object.entries(l.models).some(([name, n]) => !MODEL_KEY.test(name) || !modelLimit(n)))) problems.push(`pine.json: limits.models gives a model (as provider/model-id) the number of runs it takes at a time, a whole number from 1 to ${MAX_MODEL_RUNS}: { "local/qwen3-coder": 2 }`);
	if (d.checker !== undefined && !/^[^/\s]+\/\S+$/.test(String(d.checker))) problems.push("pine.json: defaults.checker names a model as provider/model-id");
	if (cfg.http) {
		for (const [name, h] of Object.entries<any>(raw.http?.hooks ?? {})) {
			if (!/^[A-Za-z0-9_-]+$/.test(name)) problems.push(`pine.json: invalid hook name "${name}"`);
			if (!h?.secret && h?.open !== true) problems.push(`pine.json: http.hooks.${name} needs a "secret" (or "open": true to accept anyone who can reach the port)`);
			cfg.http.hooks[name] = { topic: h?.topic ?? `hook/${name}`, secret: h?.secret || undefined };
		}
		if (cfg.http.token) cfg.secrets.push(cfg.http.token);
	}

	const agentsDir = path.join(home, "agents");
	for (const entry of fs.existsSync(agentsDir) ? fs.readdirSync(agentsDir, { withFileTypes: true }) : []) {
		const dir = path.join(agentsDir, entry.name);
		const agentFile = path.join(dir, "agent.json");
		if (!entry.isDirectory() || !fs.existsSync(agentFile)) continue;
		if (!/^[a-z0-9][a-z0-9_-]*$/.test(entry.name)) {
			problems.push(`agents/${entry.name}: agent ids are lowercase letters, digits, "-" and "_"`);
			continue;
		}
		const rawAgent = interpolate(readJson(agentFile, problems), `agents/${entry.name}/agent.json`, problems, env);
		cfg.agents[entry.name] = loadAgent(entry.name, dir, rawAgent, cfg, problems);
	}

	const ids = Object.keys(cfg.agents);
	if (ids.length === 0) problems.push(`no agents found in ${agentsDir} (each agent is a folder with an agent.json)`);
	if (cfg.main !== undefined && (typeof cfg.main !== "string" || !cfg.agents[cfg.main])) problems.push(`pine.json: main agent "${cfg.main}" does not exist`);
	for (const a of Object.values(cfg.agents)) {
		// The mode of an agent that names none, and the level beneath "plan".
		const plain: Level = cfg.defaults.mode && cfg.defaults.mode !== "plan" && MODES.includes(cfg.defaults.mode) ? cfg.defaults.mode : DEFAULT_MODE;
		if (!a.modeSet) a.mode = plain;
		a.level = a.mode === "plan" || !MODES.includes(a.mode) ? plain : a.mode;
		if (!MODES.includes(a.mode)) problems.push(`agents/${a.id}/agent.json: mode must be one of ${MODES.join(", ")} (got "${a.mode}")`);
		for (const t of a.delegates) if (t !== "*" && !cfg.agents[t] && !isRemoteDelegatePattern(t)) problems.push(`agents/${a.id}/agent.json: delegates names unknown agent "${t}"`);
		if (Array.isArray(a.globalMcp)) for (const n of a.globalMcp) if (!Object.hasOwn(cfg.mcp, n)) problems.push(`agents/${a.id}/agent.json: globalMcp names unknown server "${n}"`);
		for (const p of [...a.extensions, ...a.skills, ...a.context]) if (!fs.existsSync(p)) problems.push(`agents/${a.id}/agent.json: ${p} does not exist`);
		for (const sub of a.subscribe) if (!sourceFor(cfg, a.id, sub.source)) problems.push(`agents/${a.id}/agent.json: subscribe names "${sub.source}", which is not a source this agent can use`);
	}
	for (const sub of cfg.subscribe) if (!Object.hasOwn(cfg.sources, sub.source)) problems.push(`pine.json: subscribe names "${sub.source}", which is not a source in pine.json (a subscription for all agents needs a source all agents can use)`);
	for (const [name, src] of Object.entries(cfg.sources)) for (const a of src.agents ?? []) if (a !== "*" && !cfg.agents[a]) problems.push(`pine.json: sources.${name}.agents names unknown agent "${a}"`);
	for (const [name, s] of Object.entries(cfg.mcp)) {
		if (stringList(s?.agents)) for (const a of s.agents) if (a !== "*" && !cfg.agents[a]) problems.push(`pine.json: mcp.${name}.agents names unknown agent "${a}"`);
	}
	for (const p of [...cfg.extensions, ...cfg.skills]) if (!fs.existsSync(p)) problems.push(`pine.json: ${p} does not exist`);
	for (const r of cfg.routes) if (r.agent && !cfg.agents[r.agent]) problems.push(`pine.json: route "${r.name}" names unknown agent "${r.agent}"`);

	if (problems.length) throw new ConfigError(problems);
	return cfg;
}

/**
 * The files in an agent's workspace that are part of its prompt, in the order they enter it. They
 * are the agent's own: it reads them as its instructions and keeps them up to date itself.
 * AGENTS.md is how it works, SOUL.md who it is, TOOLS.md how it uses its tools (what is
 * different or more for it than the TOOLS.md for all agents says), MEMORY.md what should
 * outlive a conversation.
 */
export const WORKSPACE_FILES = ["AGENTS.md", "SOUL.md", "TOOLS.md", "MEMORY.md"];

/**
 * What is the same for all agents: three files in pine's home, in every agent's prompt, kept by
 * the main agent. AGENTS.md is traits and behaviour (how every agent is to be and to act),
 * TOOLS.md is tooling (defaults and preferences for tools of any kind: skills, MCP servers,
 * shell commands, schedules, event sources; technical and functional details), USER.md what is
 * known about the owner. An agent's own files say what is different for it.
 */
export const SHARED_FILES = ["AGENTS.md", "TOOLS.md", "USER.md"];

/**
 * What pine put into the files an agent keeps (and the files for all agents) before they started empty:
 * a line on what the file is for, which the prompt and the Settings page say anyway. A home made then
 * still has it wherever nobody wrote anything. It is read as an empty file: left out of the prompt
 * (`instructionFiles` in src/agents.ts) and shown empty to the owner (src/owner.ts).
 */
export const FORMER_TEMPLATES = new Set([
	"# All agents\n\nTraits and behaviour for every agent: how your owner wants agents to be and to act, whoever\ndoes the work. Nothing yet. The main agent writes it here.",
	"# Tools\n\nTooling for every agent: defaults and preferences for the tools (skills, MCP servers, shell\ncommands, schedules, event sources), and other technical or functional details of this setup.\nNothing yet. The main agent writes it here.",
	"# User\n\nWhat every agent knows about its owner: their name, what they do, how they like to be\nanswered. Nothing yet. The main agent adds to it as it learns.",
	"# Soul\n\nWho you are: your character and your tone. Nothing is set yet. Write it down as it takes\nshape, in your own words.",
	"# Tools\n\nHow you use your tools: your own defaults and preferences for them, and technical or\nfunctional details of your work. What holds for all agents is in the TOOLS.md of pine's home;\nthis file says what is different or more for you. Nothing yet.",
	"# Memory\n\nWhat matters beyond a single conversation: decisions, facts, preferences, open ends. Nothing\nyet. Add to it as you learn, and tidy it when it grows long.",
]);

/** A file's text as pine reads it: empty where it still says only what pine once put there. */
export const ownText = (text: string): string => (FORMER_TEMPLATES.has(text.trim()) ? "" : text);
export const sharedFiles = (cfg: PineConfig): string[] => SHARED_FILES.map((f) => path.join(cfg.home, f));

/**
 * Where skills lie that were set up by tool call. The place says whom a skill is for: all agents,
 * one agent, or one conversation of an agent. All of it is inside pine's home, which agents read
 * but do not write.
 */
export const globalSkillsDir = (cfg: Pick<PineConfig, "home">) => path.join(cfg.home, "skills");
/** The most of an agent's purpose that is shown: one line, for other agents' rosters and the owner's lists. */
const PURPOSE_MAX = 240;
const purposes = new Map<string, { stamp: string; text: string }>();

/**
 * What an agent is for, as other agents read it when they choose whom to hand work to, and as the
 * owner's lists show it: the first paragraph of its own AGENTS.md that is not a heading, as many of
 * its sentences as fit one line. The agent keeps that file itself, so the line is cleaned (no control
 * characters, no line breaks, at most PURPOSE_MAX characters), and the file is read only as the plain
 * file it is: a link, or a file with a second name elsewhere, could stand for a file of pine's, and
 * gives nothing. Without such a paragraph it is `description` in agent.json, where homes before this kept it.
 */
export function purposeOf(agent: Pick<AgentConfig, "workspace" | "description">): string {
	const file = path.join(agent.workspace, "AGENTS.md");
	let fd: number | undefined;
	try {
		fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
		const st = fs.fstatSync(fd);
		if (!st.isFile() || st.nlink !== 1) return agent.description;
		const stamp = `${st.ino}:${st.mtimeMs}:${st.size}`;
		const known = purposes.get(file);
		if (known?.stamp === stamp) return known.text || agent.description;
		const buf = Buffer.alloc(Math.min(st.size, 16_384));
		const purpose = purposeFrom(buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString("utf8"));
		purposes.set(file, { stamp, text: purpose });
		return purpose || agent.description;
	} catch {
		return agent.description;
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
	}
}

/** The purpose an instruction text states: its first paragraph that is not a heading, as one line of at most PURPOSE_MAX characters. */
export function purposeFrom(text: string): string {
	const paragraph = text
		.replace(/\r/g, "")
		.split(/\n\s*\n/)
		.map((p) => p.trim())
		.find((p) => p && !/^#/.test(p) && !/^<!--/.test(p));
	const line = (paragraph ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").replace(/^[>*-]\s+/, "").replace(/\s+/g, " ").trim();
	// A dot inside a name or version (Node.js, 8.0) does not end a sentence.
	const sentences = line.split(/(?<=[.!?])(?=\s)/);
	let purpose = "";
	for (const s of sentences) {
		if (purpose && purpose.length + s.length > PURPOSE_MAX) break;
		purpose += s;
	}
	purpose = purpose.trim();
	if (purpose.length > PURPOSE_MAX) purpose = `${purpose.slice(0, PURPOSE_MAX - 1).replace(/\s+\S*$/, "")}…`;
	return purpose;
}

export const agentSkillsDir = (agent: Pick<AgentConfig, "dir">) => path.join(agent.dir, "skills");
export const agentDesignsDir = (agent: Pick<AgentConfig, "dir">) => path.join(agent.dir, "designs");
export const conversationsDir = (agent: Pick<AgentConfig, "dir">) => path.join(agent.dir, "conversations");
export const sessionDesignsDir = (agent: Pick<AgentConfig, "dir">, session: string) => path.join(conversationsDir(agent), safeName(session.replace(/~u$/, "")), "designs");
export const sessionCanvasesDir = (agent: Pick<AgentConfig, "dir">, session: string) => path.join(conversationsDir(agent), safeName(session.replace(/~u$/, "")), "canvases");

/** The main agent: the one pine.json names; without that entry the one called "main", else the first one. */
export function mainAgentId(cfg: PineConfig): string {
	return cfg.main ?? (cfg.agents.main ? "main" : Object.keys(cfg.agents)[0]);
}

/**
 * The MCP servers an agent has. `session`: the conversation asked for, which also gets the servers
 * that were added for it alone; without it, every server the agent has in any conversation.
 */
export function effectiveMcp(cfg: PineConfig, agent: AgentConfig, session?: string): Record<string, McpServerConfig> {
	const entries: [string, McpServerConfig][] = [];
	for (const [name, server] of Object.entries(cfg.mcp)) {
		const scope = server.agents ?? ["*"];
		const listed = scope.includes("*") || scope.includes(agent.id);
		const wanted = agent.globalMcp === true ? listed : Array.isArray(agent.globalMcp) ? agent.globalMcp.includes(name) : false;
		if (wanted && server.enabled !== false) entries.push([name, server]);
	}
	for (const [name, server] of Object.entries(agent.mcp)) if (server.enabled !== false && (!server.session || session === undefined || server.session === session)) entries.push([name, server]);
	return Object.fromEntries(entries);
}

const BUNDLED: Record<string, { file: string; taints: boolean }> = {
	web: { file: `mcp/web${EXT}`, taints: false },
	browser: { file: `mcp/browser${EXT}`, taints: false },
	commands: { file: `mcp/commands${EXT}`, taints: false },
	computer: { file: `mcp/computer${EXT}`, taints: false },
	simulator: { file: `mcp/simulator${EXT}`, taints: false },
};

/**
 * On ACP sessions, pine's MCP bridge advertises `listChanged: false` and only refreshes `tools/list`
 * when idle, so mid-turn `tool_search` activation cannot expose `deferred` tools in the same turn.
 * Treat `deferred` exposure as `direct` so pi registers the tools into pine's family routers directly.
 */
function normalizeAcpMcpExposure<T extends Record<string, unknown>>(rest: T): T {
	const out: Record<string, unknown> = { ...rest };
	if (out.exposure === "deferred") out.exposure = "direct";
	if (out.toolExposure && typeof out.toolExposure === "object" && !Array.isArray(out.toolExposure)) {
		out.toolExposure = Object.fromEntries(
			Object.entries(out.toolExposure as Record<string, string>).map(([k, v]) => [k, v === "deferred" ? "direct" : v]),
		);
	}
	return out as T;
}

/** Turn a pine MCP entry into what pi's registerMcpServer() accepts. */
export function toPiMcp(
	name: string,
	server: McpServerConfig,
	extraOptions: Record<string, unknown> = {},
	opts?: { acp?: boolean },
): Record<string, unknown> {
	const { agents: _a, pine, options, taints: _t, approve: _ap, session: _s, sandboxed: _sb, ...raw } = server;
	const rest = opts?.acp ? normalizeAcpMcpExposure(raw) : raw;
	if (!pine) return { exposure: "direct", ...rest };
	const bundled = Object.hasOwn(BUNDLED, pine) ? BUNDLED[pine] : undefined;
	if (!bundled) throw new Error(`mcp.${name}: unknown bundled server "${pine}" (have: ${Object.keys(BUNDLED).join(", ")})`);
	return {
		exposure: "direct",
		...rest,
		command: process.execPath,
		args: [path.join(PINE_ROOT, bundled.file)],
		env: { ...(rest.env ?? {}), PINE_MCP_OPTIONS: JSON.stringify({ ...(options ?? {}), ...extraOptions }) },
	};
}

const SOURCE_KEYS = ["type", "use", "description", "agents", "trust", "start", "enabled", "session"];

/** The decision models in pine.json, and the sources of the old `typesafe` type (pine 0.63's previews), which are decision models now. */
function loadDecisions(raw: any, sources: any, env: Record<string, string | undefined>, problems: string[]): Record<string, DecisionModel> {
	const out: Record<string, DecisionModel> = {};
	const one = (name: string, v: any, where: string) => {
		if (!/^[a-z][a-z0-9_-]{0,39}$/.test(name)) return problems.push(`${where}: a decision model's name is lowercase letters, digits, - and _`);
		if (!v || typeof v !== "object") return problems.push(`${where} must be an object: {"server": "studio", "model": "decider"}`);
		if (!v.server === !v.url) return problems.push(`${where} needs "server" (a model server pine has, or "typesafe") or "url" (another server that speaks TypeSafe's API)`);
		const model = typeof v.model === "string" && v.model ? v.model : v.server === "typesafe" ? "jev-latest" : "";
		if (!model) return problems.push(`${where} needs "model": the server's name for the decision model`);
		const key = v.server === "typesafe" ? env.TYPESAFE_API_KEY || undefined : typeof v.key === "string" && v.key ? v.key : undefined;
		const timeout = v.timeout !== undefined ? parseDuration(v.timeout) : undefined;
		out[name] = { ...(v.server ? { server: String(v.server) } : { url: String(v.url).replace(/\/+$/, "").replace(/\/v1$/, "") }), model, ...(key ? { key } : {}), ...(v.local === true ? { local: true } : {}), ...(timeout ? { timeoutMs: timeout } : {}) };
	};
	if (raw !== undefined && (typeof raw !== "object" || Array.isArray(raw) || raw === null)) problems.push('pine.json: decisions is an object of named decision models: {"decider": {"server": "studio", "model": "decider"}}');
	else for (const [name, v] of Object.entries<any>(raw ?? {})) one(name, v, `pine.json: decisions.${name}`);
	// What was a source of the type typesafe for a while is a decision model now; loadSources leaves it out.
	for (const [name, v] of Object.entries<any>(sources && typeof sources === "object" ? sources : {})) {
		if (v?.type !== "typesafe" || out[name]) continue;
		one(name, v.server ? v : v.url ? v : { ...v, server: "typesafe" }, `pine.json: sources.${name}`);
	}
	return out;
}

function loadSources(raw: unknown, base: string, where: string, problems: string[], own: string[] = []): Record<string, SourceConfig> {
	const types = [...SOURCE_TYPES, ...own];
	const out: Record<string, SourceConfig> = {};
	if (raw === undefined || raw === null) return out;
	if (typeof raw !== "object" || Array.isArray(raw)) {
		problems.push(`${where} must be an object of named sources`);
		return out;
	}
	for (const [name, v] of Object.entries<any>(raw)) {
		// A decision model now (loadDecisions): no source.
		if (v?.type === "typesafe" && where === "pine.json: sources") continue;
		if (!/^[a-z][a-z0-9_-]{0,39}$/.test(name)) problems.push(`${where}.${name}: a source name is lowercase letters, digits, - and _`);
		if (!v || typeof v !== "object") {
			problems.push(`${where}.${name} must be an object`);
			continue;
		}
		if (!v.type === !v.use) problems.push(`${where}.${name} needs either "type" (${types.join(", ")}) or "use" (a module of your own)`);
		// Times are not a source any more: a schedule does what a timer source and a subscription did together.
		if (v.type === "timer") problems.push(`${where}.${name}: there is no "timer" source any more. Something that happens at a time is a schedule: ask the agent ("every morning at seven, ..."), or write { "name": "${name}", ${v.cron ? `"cron": "${v.cron}"` : `"every": "${v.every ?? "1h"}"`}, "task": "what to do" } under "schedules" and remove this source and its subscriptions`);
		else if (v.type && !types.includes(v.type)) problems.push(`${where}.${name}: unknown type "${v.type}" (have: ${types.join(", ")})`);
		if (v.agents !== undefined && !stringList(v.agents)) problems.push(`${where}.${name}.agents must be a list of agent IDs`);
		if (v.trust !== undefined && v.trust !== "owner" && v.trust !== "untrusted") problems.push(`${where}.${name}: trust is "owner" or "untrusted"`);
		if (v.start !== undefined && v.start !== "subscribed" && v.start !== "always") problems.push(`${where}.${name}: start is "subscribed" or "always"`);
		out[name] = {
			type: v.type,
			use: v.use,
			base,
			description: typeof v.description === "string" ? v.description : undefined,
			agents: Array.isArray(v.agents) ? v.agents.map(String) : undefined,
			session: typeof v.session === "string" && v.session ? v.session : undefined,
			// What a source reports was produced by someone or something else, unless the owner says it is theirs.
			trust: v.trust ?? "untrusted",
			start: v.start ?? "subscribed",
			enabled: v.enabled !== false,
			options: Object.fromEntries(Object.entries(v).filter(([k]) => !SOURCE_KEYS.includes(k))),
		};
	}
	return out;
}

/**
 * The forms "subscribe" may have in a file, as a plain list of entries:
 * `["camera", "printer"]`, `{ "camera": { "note": ... } }`, or the form pine itself writes,
 * `[{ "source": "camera", "session": "main", "note": ... }]`, which is the only one that can
 * say that two conversations listen to the same source.
 */
export function rawSubscriptions(raw: unknown): Array<Record<string, any>> {
	if (Array.isArray(raw)) return raw.map((item) => (typeof item === "string" ? { source: item } : item && typeof item === "object" ? { ...item } : { source: String(item) }));
	if (raw && typeof raw === "object") return Object.entries<any>(raw as object).map(([name, v]) => ({ ...(v && typeof v === "object" ? v : {}), source: name }));
	return [];
}

function loadSubscriptions(raw: unknown, where: string, problems: string[]): SubscriptionConfig[] {
	const out: SubscriptionConfig[] = [];
	if (raw === undefined || raw === null) return out;
	if (typeof raw !== "object") {
		problems.push(`${where} must be a list of source names, a list of entries, or an object`);
		return out;
	}
	for (const entry of rawSubscriptions(raw)) {
		try {
			const sub = subscriptionFrom(entry);
			if (out.some((x) => x.source === sub.source && x.session === sub.session)) problems.push(`${where}: "${sub.source}" is listed twice for the conversation "${sub.session}"`);
			else out.push(sub);
		} catch (e) {
			problems.push(`${where}.${entry.source ?? "?"}: ${(e as Error).message}`);
		}
	}
	return out;
}

export function subscriptionFrom(v: Record<string, any>): SubscriptionConfig {
	if (typeof v.source !== "string" || !v.source) throw new Error(`an entry needs "source": the name of the source`);
	if (v.when !== undefined && (typeof v.when !== "object" || v.when === null || Array.isArray(v.when))) throw new Error(`"when" must be an object of conditions`);
	validateWhen(v.when);
	const separate = v.separate === true;
	return {
		source: v.source,
		session: typeof v.session === "string" && v.session ? v.session : separate ? `on-${v.source}` : "main",
		note: typeof v.note === "string" && v.note.trim() ? v.note.trim().slice(0, 2000) : undefined,
		when: v.when,
		debounceMs: v.debounce !== undefined ? parseDuration(v.debounce) : undefined,
		throttleMs: parseDuration(v.throttle ?? "10s"),
		throttleDefault: v.throttle === undefined ? true : undefined,
		separate,
		prompt: typeof v.prompt === "string" ? v.prompt : undefined,
	};
}

/** The source an agent means by a name: its own first, then a global one it is allowed to use. */
export function sourceFor(cfg: PineConfig, agentId: string, name: string): { source: SourceConfig; key: string; scope: string } | undefined {
	const agent = Object.hasOwn(cfg.agents, agentId) ? cfg.agents[agentId] : undefined;
	if (agent && Object.hasOwn(agent.sources, name)) return { source: agent.sources[name], key: `${name}@${agentId}`, scope: agentId };
	const global = Object.hasOwn(cfg.sources, name) ? cfg.sources[name] : undefined;
	if (global && (!global.agents || global.agents.includes("*") || global.agents.includes(agentId))) return { source: global, key: name, scope: "global" };
	return undefined;
}

/** How many enabled event subscriptions apply to an agent (its own plus inherited global ones). */
export function subscriptionCountFor(cfg: PineConfig, agentId: string): number {
	const agent = Object.hasOwn(cfg.agents, agentId) ? cfg.agents[agentId] : undefined;
	if (!agent) return 0;
	const keys = new Set<string>();
	for (const sub of agent.subscribe) {
		const found = sourceFor(cfg, agentId, sub.source);
		if (found?.source.enabled) keys.add(`${found.key}:${sub.session}`);
	}
	for (const sub of cfg.subscribe) {
		const found = sourceFor(cfg, agentId, sub.source);
		if (found?.scope === "global" && found.source.enabled) keys.add(`${found.key}:${sub.session}`);
	}
	return keys.size;
}

/** How many schedules apply to an agent (its own plus global task schedules). */
export function scheduleCountFor(cfg: PineConfig, agentId: string): number {
	const agent = Object.hasOwn(cfg.agents, agentId) ? cfg.agents[agentId] : undefined;
	if (!agent) return 0;
	return agent.schedules.length + cfg.schedules.filter((s) => Boolean(s.task)).length;
}

export const mcpTaints = (server: McpServerConfig) => server.taints ?? (server.pine && Object.hasOwn(BUNDLED, server.pine) ? (BUNDLED[server.pine]?.taints ?? false) : false);

/** Whom an agent may hand work to, in words: "*" said as what it means. */
export function delegatesText(cfg: PineConfig, a: AgentConfig): string {
	const main = mainAgentId(cfg);
	const named = a.delegates.filter((d) => d !== "*");
	if (!a.delegates.includes("*")) return named.join(", ") || "nobody";
	const all = a.id === main ? "all other agents" : `all agents except the main one (${main})`;
	return `${all} ("*")${named.length ? `, and ${named.join(", ")}` : ""}`;
}

/**
 * Agents `from` may delegate to. "*" is every other agent but the main one: the administrator
 * takes work from the owner, and from another agent only where that agent's list names it.
 */
export function delegateTargets(cfg: PineConfig, from: AgentConfig): AgentConfig[] {
	const all = from.delegates.includes("*");
	const main = mainAgentId(cfg);
	return Object.values(cfg.agents).filter((a) => a.id !== from.id && (from.delegates.includes(a.id) || (all && a.id !== main)));
}

export function validPeerName(name: string): boolean {
	return typeof name === "string" && PEER_NAME_RE.test(name);
}

/** Parse a remote delegate target `"<agent>@<peer>"`, or undefined for local agent IDs or invalid syntax. */
export function parsePeerTarget(target: string): { agent: string; peer: string } | undefined {
	if (typeof target !== "string") return undefined;
	const at = target.indexOf("@");
	if (at <= 0 || at !== target.lastIndexOf("@")) return undefined;
	const agent = target.slice(0, at);
	const peer = target.slice(at + 1);
	if (!REMOTE_AGENT_RE.test(agent) || !PEER_NAME_RE.test(peer)) return undefined;
	return { agent, peer };
}

/** Whether a `delegates` entry is a valid remote pattern: `"<agent>@<peer>"`, `"*@<peer>"`, or `"*@*"`. */
export function isRemoteDelegatePattern(pattern: string): boolean {
	if (typeof pattern !== "string") return false;
	const at = pattern.indexOf("@");
	if (at <= 0 || at !== pattern.lastIndexOf("@")) return false;
	const left = pattern.slice(0, at);
	const right = pattern.slice(at + 1);
	const leftOk = left === "*" || REMOTE_AGENT_RE.test(left);
	const rightOk = right === "*" || PEER_NAME_RE.test(right);
	return leftOk && rightOk;
}

export { matchRemoteDelegate, PEER_NAME_RE };
