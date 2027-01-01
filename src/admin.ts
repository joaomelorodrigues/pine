// What the main agent administers besides what every agent sets up for itself: the agents
// themselves and pine's settings. Nothing here is free text into a file. A change is a few named
// values, each checked on its own; it is written, the whole configuration is read back through
// the normal loader, and what does not pass is undone. The tools that call this are in
// src/tools.ts, and each of them asks the owner first.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { agentNameTaken, isAgentName, MAX_AGENT_NAME, tidyAgentName } from "./agent-name.ts";
import { askProblem, type AskQuestions } from "./ask.ts";
import { relocateCatalogFilesOnRename } from "./agent-bundle.ts";
import { whereIs } from "./decisions.ts";
import { removeTrashAgent, renameTrashAgent } from "./cleanup.ts";
import { listenProblem, ownListens, publishProblem, replyProblem, type AgentConfig, AVATAR_EXPRESSIONS, AVATAR_MATERIALS, AVATAR_SHAPES, CLEANUP_KEYS, cleanupOf, DEFAULT_MODE, RUN_LIMITS, isProtected, sweepFolder, TIDY, type Tidy, delegatesText, isColor, isInitials, isScroll, loadConfig, mainAgentId, MAX_MODEL_RUNS, MODEL_KEY, modelLimit, type Mode, MODES, PINE_ROOT, SERVER_KEY, type PineConfig, RESERVED_TOPICS, type RouteConfig, SUBAGENT_WAITS, type SubagentWait, PHONE_ALERTS, TOOL_CALLS, trashDir, trashMetaFile, UNATTENDED_APPROVALS, unsandboxed } from "./config.ts";
import { renameEnv, secretName, unsetEnv } from "./env-file.ts";
import { introducedKey } from "./hatch.ts";
import { DEFAULT_THEME, listThemes } from "./themes.ts";
import { listViews, viewInForce } from "./views.ts";
import { editJson } from "./mcp-config.ts";
import { reminder, remindersKey } from "./reminders.ts";
import { isInside, realish, skillFolders } from "./security.ts";
import { SlotBook } from "./slots.ts";
import { placeOf } from "./snapshots.ts";
import type { Kv, TaskStore } from "./store.ts";
import type { Boards } from "./boards.ts";
import type { ReplyTarget } from "./types.ts";
import { errText, type Logger, matchesAny, onPath, parseDuration, resolvePath, validateWhen } from "./util.ts";
import { addedModels, addProviderModel, addServerModel, changeServerModel, checkContext, checkModelChange, checkServerModelRemoval, isModelId, isModelServer, listModelServers, lookAt, type ModelChange, piDefaults, type ProviderModel, removeServerModel, serverKey, serverModel, suggestModel } from "./models.ts";
import type { AgentManager } from "./agents.ts";
import { PEER_PREFIX } from "./peer-models.ts";

export const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

// ---- an agent's own settings ---------------------------------------------------------------------

export const AGENT_TOOLS = ["read", "bash", "edit", "write", "grep", "find", "ls"];

export function checkAgentTools(tools: string[]): void {
	if (!Array.isArray(tools)) throw new Error('Give a list of built-in tools, for example ["read", "grep"].');
	const unknown = tools.filter((t) => !AGENT_TOOLS.includes(t));
	if (unknown.length) throw new Error(`unknown tool${unknown.length === 1 ? "" : "s"} ${unknown.join(", ")}. An agent can have: ${AGENT_TOOLS.join(", ")}`);
}

/** What can be changed about an agent. Everything is optional; what is left out stays. */
export interface AgentChange {
	/** Its color in the Pine app, `#rrggbb`; "none" or empty takes it away. */
	color?: string;
	/** What it is called on screen in place of its id (`isAgentName`); "none" or empty takes it away. Its id stays. */
	name?: string;
	/** What its avatar shows in the Pine app in place of its initial: one or two characters, such as initials; "none" or empty takes it away. */
	initials?: string;
	/** The shape of its avatar in the Pine app (`AVATAR_SHAPES`); it wins over the initials. "none" or empty takes it away. */
	shape?: string;
	/** How its avatar is drawn (`AVATAR_MATERIALS`) and its resting face (`AVATAR_EXPRESSIONS`); "none" or empty is the default. */
	material?: string;
	expression?: string;
	/** Where its conversations go in the Pine app when the owner sends a message: top or follow (`SCROLLS`); "default" is top. */
	scroll?: string;
	/** Whether UIs notify the owner when this agent finishes, stops, or needs input while unfocused (default true). */
	notify?: boolean;
	/** The whole new text of its instruction file (AGENTS.md in its workspace), whose first paragraph says what it is for. */
	instructions?: string;
	/** The whole new text of its SOUL.md: who it is, its character and tone. */
	soul?: string;
	/** The whole new text of its TOOLS.md: its own defaults and preferences for its tools. Empty takes them back. */
	tooling?: string;
	/** The whole new text of its MEMORY.md: notes remembered across conversations. Empty clears it. */
	memory?: string;
	/** "default" goes back to pine's default model. */
	model?: string;
	thinking?: string;
	/** A mode, or "default" to inherit defaults.mode. */
	mode?: string;
	tools?: string[];
	/** Agents it may hand work to; "*" is every agent but the main one. */
	delegates?: string[];
	network?: boolean;
	/** Folders outside its workspace it may read from now on. */
	read?: string[];
	/** Folders outside its workspace it may read and change from now on. */
	write?: string[];
	/** Folders to take out of both lists again. */
	forget?: string[];
	/** The topics of events that are nobody's (the owner's own, a webhook's) its own routes may listen to: the whole new list. */
	listen?: string[];
	/** Topic patterns the agent's `publish_event` tool may publish on: the whole new list; an empty list takes them away. */
	publish?: string[];
	/** Persistent tainted-run allowlist for autonomous send / publish_event / MCP tools: the whole new list; an empty list clears it. */
	allowWhenTainted?: string[];
	/** What happens when an unattended background event run hits an unapproved gate: "deny", "ask", or "default". */
	unattendedApproval?: string;
	/** More instruction files read into its prompt (agent.json `context`): the whole new list, each from the root or from the agent's folder; an empty list takes them away. */
	context?: string[];
	/** Whether this agent loads standard skills from ~/.agents/skills and from an opened project folder (.agents/skills, .claude/skills); "default" or empty follows defaults.standardSkills. */
	standardSkills?: boolean | string;
	subagentWait?: string;
	/**
	 * What pine removes by itself for this agent, where that is to differ from pine's settings: any of
	 * `CLEANUP_KEYS` as a number, or "default" to take pine's again; and `folders`, the whole new list
	 * of workspace folders swept by age (a folder and its days; empty takes them all away); and `protect`, the
	 * whole new list of files and folders of the workspace that nothing pine does removes.
	 */
	cleanup?: Record<string, unknown>;
}

const scrollText = (s: string) => (s === "top" ? "your message moves to the top" : "the conversation follows the answer");

/**
 * An agent's color as a change gives it: `#rrggbb` in any case, kept in lower case; "none" (in any case) or
 * empty is no color (undefined). Throws on anything else, before the owner is asked.
 */
export function checkColor(given: unknown): string | undefined {
	const text = typeof given === "string" ? given.trim() : given;
	if (text === "" || (typeof text === "string" && text.toLowerCase() === "none")) return undefined;
	if (!isColor(text)) throw new Error(`a color is written #rrggbb, for example #e0805a (got ${JSON.stringify(given)}); "none" takes it away`);
	return text.toLowerCase();
}

/**
 * An agent's initials as a change gives it: one or two characters (`isInitials`), kept as written; "none" (in any
 * case) or the empty string is no initials (undefined), while blanks alone are refused. Throws on anything else, before the owner is asked.
 */
export function checkInitials(given: unknown): string | undefined {
	// Empty takes it away, but a space is no initials: it is refused, as the app marks it.
	if (given === "") return undefined;
	const text = typeof given === "string" ? given.trim() : given;
	if (typeof text === "string" && text.toLowerCase() === "none") return undefined;
	if (!isInitials(text)) throw new Error(`initials are one or two characters, for example "AB" or "7" (got ${JSON.stringify(given)}); "none" takes it away`);
	return text;
}

/**
 * What an agent is to be called on screen, as a change gives it: tidied (`tidyAgentName`); "none" (in any case) or
 * empty is no name (undefined). Throws on anything else, and on what another agent goes by, before the owner is asked.
 */
export function checkAgentName(cfg: PineConfig, id: string, given: unknown): string | undefined {
	const text = typeof given === "string" ? tidyAgentName(given) : given;
	if (text === "" || (typeof text === "string" && text.toLowerCase() === "none")) return undefined;
	if (!isAgentName(text)) throw new Error(`a name is up to ${MAX_AGENT_NAME} characters on one line, with a letter, a digit or an emoji and without < > " or \`, for example "Pine Bot" (got ${JSON.stringify(given)}); "none" takes it away`);
	const other = agentNameTaken(Object.values(cfg.agents), id, text);
	if (other) throw new Error(`the agent ${other} already goes by "${text}"`);
	return text;
}

const folder = (given: string) => {
	const text = given.trim();
	const full = text === "~" ? os.homedir() : text.startsWith("~/") ? path.join(os.homedir(), text.slice(2)) : text;
	if (!path.isAbsolute(full)) throw new Error(`"${given}" is not a full path. A folder is given from the root, for example ${path.join(os.homedir(), "Documents")}`);
	return realish(full);
};

/**
 * Check a change to an agent and say what it does, line by line, with what makes it wider.
 * Nothing is written. Throws with what is wrong and how it would be right.
 */
export function checkAgentChange(cfg: PineConfig, agent: AgentConfig, change: AgentChange, models: string[]): { lines: string[]; warnings: string[]; mode?: Mode; json: (raw: any) => void; instructions?: string; soul?: string; tooling?: string; memory?: string } {
	const lines: string[] = [];
	const warnings: string[] = [];
	const steps: Array<(raw: any) => void> = [];
	let mode: Mode | undefined;
	if (change.name !== undefined) {
		const name = checkAgentName(cfg, agent.id, change.name);
		lines.push(name ? `name on screen: ${name} (the agent's id stays ${agent.id})` : `name on screen: none, so its id ${agent.id} is shown`);
		steps.push((raw) => (name ? (raw.name = name) : delete raw.name));
	}
	if (change.color !== undefined) {
		const color = checkColor(change.color);
		lines.push(`color: ${color ?? "none"}`);
		steps.push((raw) => (color ? (raw.color = color) : delete raw.color));
	}
	if (change.initials !== undefined) {
		const initials = checkInitials(change.initials);
		lines.push(`initials: ${initials ?? "none"}`);
		steps.push((raw) => (initials ? (raw.initials = initials) : delete raw.initials));
	}
	if (change.shape !== undefined) {
		const given = String(change.shape).trim().toLowerCase();
		const shape = given && given !== "none" ? given : undefined;
		if (shape && !AVATAR_SHAPES.includes(shape)) throw new Error(`shape is one of ${AVATAR_SHAPES.join(", ")} (got ${JSON.stringify(change.shape)}); "none" takes it away`);
		lines.push(`shape: ${shape ?? "none"}`);
		steps.push((raw) => (shape ? (raw.shape = shape) : delete raw.shape));
	}
	for (const [key, all] of [["material", AVATAR_MATERIALS], ["expression", AVATAR_EXPRESSIONS]] as const) {
		if (change[key] === undefined) continue;
		const given = String(change[key]).trim().toLowerCase();
		const value = given && given !== "none" ? given : undefined;
		if (value && !all.includes(value)) throw new Error(`${key} is one of ${all.join(", ")} (got ${JSON.stringify(change[key])}); "none" takes it away`);
		lines.push(`${key}: ${value ?? "none"}`);
		steps.push((raw) => (value ? (raw[key] = value) : delete raw[key]));
	}
	if (change.scroll !== undefined) {
		const none = change.scroll === "default" || change.scroll === "";
		if (!none && !isScroll(change.scroll)) throw new Error(`"scroll" is top (your message moves to the top and the answer is written below it) or follow (your message stays at the end and the answer is followed as it is written), or default (top)`);
		const next = none ? "top" : change.scroll;
		lines.push(`when you send a message: ${scrollText(agent.scroll)} -> ${scrollText(next)}`);
		steps.push((raw) => (none || next === "top" ? delete raw.scroll : (raw.scroll = next)));
	}
	if (change.notify !== undefined) {
		if (typeof change.notify !== "boolean") throw new Error('"notify" must be true or false');
		lines.push(`notifications: ${agent.notify ? "on" : "off"} -> ${change.notify ? "on" : "off"}`);
		steps.push((raw) => (change.notify ? delete raw.notify : (raw.notify = false)));
	}
	if (change.model !== undefined) {
		const none = change.model === "default" || change.model === "";
		if (!none && !models.includes(change.model)) throw new Error(`there is no model "${change.model}". Models: ${models.slice(0, 40).join(", ")}`);
		lines.push(`model: ${agent.model ?? `${cfg.defaults.model ?? "none"} (the default)`} -> ${none ? `${cfg.defaults.model ?? "none"} (the default)` : change.model}`);
		steps.push((raw) => (none ? delete raw.model : (raw.model = change.model)));
	}
	if (change.thinking !== undefined) {
		if (!THINKING.includes(change.thinking)) throw new Error(`"thinking" is one of ${THINKING.join(", ")}`);
		lines.push(`reasoning: ${agent.thinking} -> ${change.thinking}`);
		steps.push((raw) => (raw.thinking = change.thinking));
	}
	if (change.mode !== undefined) {
		if (change.mode !== "default" && !MODES.includes(change.mode as Mode)) throw new Error(`"mode" is one of ${MODES.join(", ")}, or default`);
		mode = change.mode === "default" ? (cfg.defaults.mode ?? DEFAULT_MODE) : (change.mode as Mode);
		lines.push(`mode: ${agent.mode} -> ${mode}${change.mode === "default" ? " (the default)" : ""}`);
		if (mode === "bypass") warnings.push("in bypass mode it never asks, and the agent's shell reaches your whole account and the network");
		else if (mode === "auto" && !unsandboxed(agent.level)) warnings.push("in auto mode the agent's shell and file tools work without a sandbox: they reach your whole user account and the network in your own conversations");
		steps.push((raw) => {
			if (change.mode === "default") delete raw.mode;
			else raw.mode = change.mode;
			// What said this before the mode did. Left in place, it would decide again.
			if (raw.sandbox && typeof raw.sandbox === "object") delete raw.sandbox.scope;
		});
	}
	if (change.tools !== undefined) {
		checkAgentTools(change.tools);
		lines.push(`built-in tools: ${(agent.tools ?? AGENT_TOOLS).join(", ")} -> ${change.tools.join(", ") || "none"}`);
		steps.push((raw) => (raw.tools = change.tools));
	}
	if (change.delegates !== undefined) {
		const unknown = change.delegates.filter((d) => d !== "*" && (!cfg.agents[d] || d === agent.id));
		if (unknown.length) throw new Error(`"delegates" names ${unknown.join(", ")}, which ${unknown.length === 1 ? "is" : "are"} not another agent. Agents: ${Object.keys(cfg.agents).filter((id) => id !== agent.id).join(", ") || "none"}; "*" is every agent but the main one`);
		lines.push(`may hand work to: ${delegatesText(cfg, agent)} -> ${delegatesText(cfg, { ...agent, delegates: change.delegates })}`);
		steps.push((raw) => (raw.delegates = change.delegates));
	}
	if (change.listen !== undefined) {
		if (!Array.isArray(change.listen)) throw new Error('"listen" is a list of topics, for example ["house/#", "hook/door"]; an empty list takes them away');
		const topics = [...new Set(change.listen.map((t) => String(t).trim()).filter(Boolean))];
		for (const t of topics) {
			const wrong = listenProblem(t);
			if (wrong) throw new Error(wrong);
		}
		lines.push(`topics its own routes may listen to: ${agent.listen.join(", ") || "none"} -> ${topics.join(", ") || "none"}`);
		if (topics.length) warnings.push("a route of the agent's own can then act on these events by itself; an event keeps the trust it came with");
		steps.push((raw) => {
			if (topics.length) raw.listen = topics;
			else delete raw.listen;
		});
	}
	if (change.publish !== undefined) {
		if (!Array.isArray(change.publish)) throw new Error('"publish" is a list of topics, for example ["alerts/home", "out/#"]; an empty list takes them away');
		const topics: string[] = [];
		for (const item of change.publish) {
			if (typeof item !== "string") throw new Error('"publish" is a list of topic strings, for example ["alerts/home", "out/#"]');
			const t = item.trim();
			const wrong = publishProblem(t);
			if (wrong) throw new Error(wrong);
			// What the tool would never publish on, a new list does not name either.
			if (t.startsWith("#") || t.startsWith("+")) throw new Error(`"${t}" would match every topic. Name what is meant, for example alerts/#`);
			if (matchesAny(RESERVED_TOPICS, t)) throw new Error(`"${t}" is a topic only pine itself publishes on. Pick one of your own, for example alerts/home`);
			if (!topics.includes(t)) topics.push(t);
		}
		lines.push(`topics it may publish on: ${agent.publish.join(", ") || "none"} -> ${topics.join(", ") || "none"}`);
		if (topics.length) warnings.push("the agent gets the publish_event tool for these topics, which can trigger routes or send through matching sources");
		steps.push((raw) => {
			if (topics.length) raw.publish = topics;
			else delete raw.publish;
		});
	}
	if (change.context !== undefined) {
		if (!Array.isArray(change.context) || change.context.some((p) => typeof p !== "string" || !p.trim())) throw new Error('"context" is a list of instruction files, for example ["~/notes/house.md"]; an empty list takes them away');
		// Deduplicate by resolved path (keeping the first raw entry) and refuse anything the loader would skip before writing.
		const seen = new Set<string>();
		const files: string[] = [];
		const resolved: string[] = [];
		for (const entry of change.context) {
			const p = entry.trim();
			const file = resolvePath(p, agent.dir);
			const key = path.resolve(file);
			if (seen.has(key)) continue;
			let isFile = false;
			try {
				isFile = fs.statSync(file).isFile();
			} catch {}
			if (!isFile) throw new Error(`${file} is not a file. Give a file that is there`);
			seen.add(key);
			files.push(p);
			resolved.push(file);
		}
		lines.push(`more instruction files: ${agent.context.join(", ") || "none"} -> ${resolved.join(", ") || "none"}`);
		steps.push((raw) => {
			if (files.length) raw.context = files;
			else delete raw.context;
		});
	}
	if (change.subagentWait !== undefined) {
		const none = change.subagentWait === "default" || change.subagentWait === "";
		if (!none && !SUBAGENT_WAITS.includes(change.subagentWait as SubagentWait)) throw new Error(`"subagentWait" is one of ${SUBAGENT_WAITS.join(", ")} (agent: it decides for each call; always: it waits; never: it goes on at once and the answers come later), or default (the setting defaults.subagentWait, now ${cfg.defaults.subagentWait})`);
		const was = `${agent.subagents.wait}${agent.subagents.ownWait ? "" : " (the default)"}`;
		lines.push(`wait for sub-agents: ${was} -> ${none ? `${cfg.defaults.subagentWait} (the default)` : change.subagentWait}`);
		steps.push((raw) => {
			if (none) {
				if (raw.subagents && typeof raw.subagents === "object") {
					delete raw.subagents.wait;
					if (!Object.keys(raw.subagents).length) delete raw.subagents;
				}
				return;
			}
			raw.subagents = raw.subagents === false ? { enabled: false } : raw.subagents && typeof raw.subagents === "object" ? raw.subagents : {};
			raw.subagents.wait = change.subagentWait;
		});
	}
	if (change.standardSkills !== undefined) {
		const rawVal = typeof change.standardSkills === "string" ? change.standardSkills.trim().toLowerCase() : change.standardSkills;
		const none = rawVal === "default" || rawVal === "";
		const parsed = rawVal === true || rawVal === "true" || rawVal === "on" ? true : rawVal === false || rawVal === "false" || rawVal === "off" ? false : undefined;
		if (!none && parsed === undefined) throw new Error(`"standardSkills" is on (true), off (false), or default (the setting defaults.standardSkills, now ${cfg.defaults.standardSkills ? "on" : "off"})`);
		const was = `${agent.standardSkills ? "on" : "off"}${agent.ownStandardSkills !== undefined ? "" : " (the default)"}`;
		lines.push(`standard skills: ${was} -> ${none ? `${cfg.defaults.standardSkills ? "on" : "off"} (the default)` : parsed ? "on" : "off"}`);
		steps.push((raw) => {
			if (none) delete raw.standardSkills;
			else raw.standardSkills = parsed;
		});
	}
	if (change.allowWhenTainted !== undefined) {
		if (!Array.isArray(change.allowWhenTainted)) throw new Error('"allowWhenTainted" must be a list of tool patterns, for example ["send:telegram", "mcp__github__*"]');
		const next = [...new Set(change.allowWhenTainted.map((x) => String(x).trim()).filter(Boolean))];
		for (const pat of next) {
			if (pat === "*" || pat.startsWith("*:")) throw new Error(`"${pat}" is too broad for allowWhenTainted: name a specific tool or MCP prefix (for example "send:telegram", "publish_event:alerts/*", or "mcp__github__*")`);
		}
		lines.push(`allow when tainted: ${agent.allowWhenTainted.join(", ") || "none"} -> ${next.join(", ") || "none"}`);
		if (next.length) warnings.push("listed send, publish_event, and MCP tools will run without prompting even after reading untrusted content (critical actions, own files, and always-approve rules still ask)");
		steps.push((raw) => {
			if (next.length) raw.allowWhenTainted = next;
			else delete raw.allowWhenTainted;
		});
	}
	if (change.unattendedApproval !== undefined) {
		const v = String(change.unattendedApproval).trim().toLowerCase();
		const none = v === "default" || v === "";
		if (!none && !UNATTENDED_APPROVALS.includes(v as any)) throw new Error(`"unattendedApproval" must be ${UNATTENDED_APPROVALS.join(", ")}, or default (now ${cfg.security.unattendedApproval})`);
		const was = agent.unattendedApproval ?? `${cfg.security.unattendedApproval} (the default)`;
		lines.push(`unattended background approvals: ${was} -> ${none ? `${cfg.security.unattendedApproval} (the default)` : v}`);
		steps.push((raw) => {
			if (none) delete raw.unattendedApproval;
			else raw.unattendedApproval = v;
		});
	}
	if (change.network !== undefined) {
		lines.push(`network for shell commands: ${agent.sandbox.network ? "yes" : "no"} -> ${change.network ? "yes" : "no"}`);
		if (change.network && !agent.sandbox.network) warnings.push("with the network the agent's commands can send what it reads anywhere");
		steps.push((raw) => {
			raw.sandbox = typeof raw.sandbox === "object" && raw.sandbox ? raw.sandbox : {};
			if (change.network) raw.sandbox.network = true;
			else delete raw.sandbox.network;
		});
	}
	const closed = (p: string) => {
		const about = (root: string) => isInside(root, p) || isInside(p, root);
		const other = Object.values(cfg.agents).find((a) => a.id !== agent.id && isInside(realish(a.workspace), p));
		if (other) return `that is the workspace of the agent ${other.id}; agents exchange work with delegate, not through each other's files`;
		if (about(realish(cfg.home))) return "pine's own folder stays closed to every agent";
		if (about(realish(PINE_ROOT))) return "pine's own code is not given to an agent";
		return Object.values(cfg.agents).some((a) => a.id !== agent.id && about(realish(a.workspace))) ? "another agent's workspace lies in it" : undefined;
	};
	const adds = { read: (change.read ?? []).map(folder), write: (change.write ?? []).map(folder) };
	const drops = (change.forget ?? []).map(folder);
	for (const kind of ["read", "write"] as const) {
		for (const p of adds[kind]) {
			const no = closed(p);
			if (no) throw new Error(`${p} cannot be opened for ${agent.id}: ${no}`);
			if (!fs.existsSync(p)) throw new Error(`${p} does not exist. Give a folder that is there`);
			lines.push(`may ${kind === "write" ? "read and change" : "read"}: ${p}`);
		}
	}
	for (const p of drops) {
		if (![...agent.sandbox.read, ...agent.sandbox.write].some((x) => realish(x) === p)) throw new Error(`${agent.id} has no folder ${p} to forget. It has: ${[...new Set([...agent.sandbox.read, ...agent.sandbox.write])].join(", ") || "none"}`);
		lines.push(`no longer: ${p}`);
	}
	if (adds.read.length || adds.write.length || drops.length) {
		steps.push((raw) => {
			raw.sandbox = typeof raw.sandbox === "object" && raw.sandbox ? raw.sandbox : {};
			const next = (list: unknown, add: string[]) => [...new Set([...(Array.isArray(list) ? list.map(String) : []), ...add])].filter((x) => !drops.includes(realish(resolvePath(x, agent.dir))));
			const read = next(raw.sandbox.read, adds.read);
			const write = next(raw.sandbox.write, adds.write);
			if (read.length) raw.sandbox.read = read;
			else delete raw.sandbox.read;
			if (write.length) raw.sandbox.write = write;
			else delete raw.sandbox.write;
		});
	}
	if (change.cleanup !== undefined) {
		const given = change.cleanup;
		if (!given || typeof given !== "object" || Array.isArray(given) || !Object.keys(given).length) throw new Error(`"cleanup" names what changes, for example {"conversationDays": 3} or {"folders": {"audio": 2}}. There are: ${CLEANUP_KEYS.join(", ")}, tidy, folders, protect`);
		const now = cleanupOf(cfg, agent);
		// What holds after the change, for the check that a folder is not both emptied and protected.
		let nextFolders = now.folders;
		let nextProtect = now.protect;
		for (const [key, value] of Object.entries(given)) {
			if (key === "folders") {
				if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error('"folders" gives folders of the workspace a number of days, for example {"audio": 2}; {} takes them all away');
				const next: Record<string, number> = {};
				for (const [name, days] of Object.entries(value)) {
					const folder = sweepFolder(name);
					if (!folder) throw new Error(`"${name}" is not a folder of the workspace. Name it from the top of the workspace, for example "audio" or "out/sound"; the whole workspace cannot be swept`);
					if (!(typeof days === "number" && Number.isInteger(days) && days > 0 && days <= 3650)) throw new Error(`the folder "${name}" needs a whole number of days from 1 to 3650`);
					const full = path.join(realish(agent.workspace), folder);
					if (skillFolders(cfg, agent).some((sk) => sk === full || isInside(sk, full) || isInside(full, sk))) throw new Error(`"${name}" holds skills of the agent's: what lies there is read as instructions and is not swept by age`);
					next[folder] = days;
				}
				const text = (f: Record<string, number>) => Object.entries(f).map(([n, d]) => `${n} (${d} ${d === 1 ? "day" : "days"})`).join(", ") || "none";
				nextFolders = next;
				lines.push(`folders cleared by age: ${text(agent.cleanup.folders)} -> ${text(next)}`);
				if (Object.keys(next).length) warnings.push(`all files in ${Object.keys(next).join(", ")} are deleted permanently once they have not changed for that long, whatever they are`);
				steps.push((raw) => {
					raw.cleanup = typeof raw.cleanup === "object" && raw.cleanup ? raw.cleanup : {};
					if (Object.keys(next).length) raw.cleanup.folders = next;
					else delete raw.cleanup.folders;
					if (!Object.keys(raw.cleanup).length) delete raw.cleanup;
				});
				continue;
			}
			if (key === "protect") {
				const list = typeof value === "string" ? value.split(",").map((x) => x.trim()).filter(Boolean) : value;
				if (!Array.isArray(list)) throw new Error('"protect" lists files and folders of the workspace that are never removed, for example ["projects", "contacts.csv"]; [] takes them all away');
				const next: string[] = [];
				for (const name of list) {
					const p = sweepFolder(name);
					if (!p) throw new Error(`"${name}" is not a path in the workspace. Name it from the top of the workspace, for example "projects"`);
					if (!next.includes(p)) next.push(p);
				}
				nextProtect = next;
				lines.push(`protected: ${now.protect.join(", ") || "nothing"} -> ${next.join(", ") || "nothing"}`);
				steps.push((raw) => {
					raw.cleanup = typeof raw.cleanup === "object" && raw.cleanup ? raw.cleanup : {};
					if (next.length) raw.cleanup.protect = next;
					else delete raw.cleanup.protect;
					if (!Object.keys(raw.cleanup).length) delete raw.cleanup;
				});
				continue;
			}
			if (key === "tidy") {
				const none = value === "default" || value === "" || value === null;
				if (!none && !TIDY.includes(value as Tidy)) throw new Error(`"tidy" is one of ${TIDY.join(", ")}, or "default" for pine's setting (${cfg.cleanup.tidy})`);
				const next = none ? cfg.cleanup.tidy : (value as Tidy);
				lines.push(`workspace tidying: ${TIDY_TEXT[now.tidy]}${agent.cleanup.tidy === undefined ? " (default)" : ""} -> ${TIDY_TEXT[next]}${none ? " (default)" : ""}`);
				steps.push((raw) => {
					raw.cleanup = typeof raw.cleanup === "object" && raw.cleanup ? raw.cleanup : {};
					if (none) delete raw.cleanup.tidy;
					else raw.cleanup.tidy = next;
					if (!Object.keys(raw.cleanup).length) delete raw.cleanup;
				});
				continue;
			}
			if (!(CLEANUP_KEYS as readonly string[]).includes(key)) throw new Error(`there is no cleanup setting "${key}" for an agent. There are: ${CLEANUP_KEYS.join(", ")}, tidy, folders, protect`);
			const k = key as (typeof CLEANUP_KEYS)[number];
			const none = value === "default" || value === "" || value === null;
			const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
			if (!none && !(typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= CLEANUP_MOST[k])) throw new Error(`"${key}" is a whole number from 0 to ${CLEANUP_MOST[k]}, or "default" for pine's setting (${cfg.cleanup[k]})`);
			const said = (v: number) => cleanupValue(k, v);
			lines.push(`${CLEANUP_TITLES[k]}: ${said(now[k])}${agent.cleanup[k] === undefined ? " (default)" : ""} -> ${none ? `${said(cfg.cleanup[k])} (default)` : said(n as number)}`);
			steps.push((raw) => {
				raw.cleanup = typeof raw.cleanup === "object" && raw.cleanup ? raw.cleanup : {};
				if (none) delete raw.cleanup[k];
				else raw.cleanup[k] = n;
				if (!Object.keys(raw.cleanup).length) delete raw.cleanup;
			});
		}
		for (const folder of Object.keys(nextFolders)) {
			// (A protected path inside a folder emptied by age stays, and the rest of the folder goes by age.)
			const p = isProtected(nextProtect, folder);
			if (p) throw new Error(`"${folder}" would be emptied by age while "${p}" is protected: take one of them out`);
		}
	}
	const instructions = change.instructions?.trim();
	if (change.instructions !== undefined) {
		if (!instructions) throw new Error("instructions cannot be empty: they are who the agent is and how it works");
		lines.push(`instructions (the agent's AGENTS.md) replaced by:\n${instructions.length > 1200 ? `${instructions.slice(0, 1200)}...` : instructions}`);
	}
	const soul = change.soul?.trim();
	if (change.soul !== undefined) {
		if (!soul) throw new Error("soul cannot be empty: it is who the agent is, the agent's character and tone");
		lines.push(`character and tone (the agent's SOUL.md) replaced by:\n${soul.length > 1200 ? `${soul.slice(0, 1200)}...` : soul}`);
	}
	// Its own tooling can be empty: then only what holds for all agents holds for it.
	const tooling = change.tooling?.trim();
	if (tooling !== undefined) lines.push(tooling ? `the agent's own defaults and preferences for tools (the agent's TOOLS.md) replaced by:\n${tooling.length > 1200 ? `${tooling.slice(0, 1200)}...` : tooling}` : "the agent's own defaults and preferences for tools (the agent's TOOLS.md) taken back: the file is emptied");
	const memory = change.memory?.trim();
	if (change.memory !== undefined) lines.push(memory ? `memory (the agent's MEMORY.md) replaced by:\n${memory.length > 1200 ? `${memory.slice(0, 1200)}...` : memory}` : "memory (the agent's MEMORY.md) cleared: the file is emptied");
	if (!lines.length) throw new Error("nothing to change: give at least one of description, name, color, initials, shape, scroll, notify, instructions, soul, tooling, memory, model, thinking, mode, tools, delegates, network, read, write, forget, listen, context, standardSkills, subagentWait, cleanup");
	return { lines, warnings, mode, json: (raw) => steps.forEach((s) => s(raw)), instructions, soul, tooling, memory };
}

/** Keep restart-only timeouts, temporary modes and one-time reminders across unrelated edits. */
export function reloadAgent(cfg: PineConfig, id: string, current?: AgentConfig, mode?: Mode): AgentConfig {
	const fresh = loadConfig(cfg.home).agents[id];
	if (!fresh) throw new Error("the agent was not found after the change");
	if (mode !== undefined && fresh.mode !== mode) throw new Error("The default mode changed. Check the new mode before resetting this agent.");
	const { bashTimeoutSec, taskTimeoutSec } = current ?? cfg.defaults;
	Object.assign(fresh, { bashTimeoutSec, taskTimeoutSec });
	if (current && mode === undefined) Object.assign(fresh, { mode: current.mode, level: current.level, modeSet: current.modeSet });
	for (const s of current?.schedules ?? []) {
		if (s.runtime && !fresh.schedules.some((other) => other.name === s.name)) fresh.schedules.push(reminder(s, id));
	}
	return fresh;
}

/**
 * Write a checked change and take it over. The agent's file is read back through the loader
 * with everything else: if the configuration does not load, the file is as it was and nothing
 * has changed.
 */
export function applyAgentChange(cfg: PineConfig, agent: AgentConfig, checked: { json: (raw: any) => void; mode?: Mode; instructions?: string; soul?: string; tooling?: string; memory?: string }): void {
	const file = path.join(agent.dir, "agent.json");
	const before = fs.readFileSync(file, "utf8");
	try {
		editJson(file, checked.json);
		// The same object stays: sessions, sources and schedules hold on to it.
		Object.assign(agent, reloadAgent(cfg, agent.id, agent, checked.mode));
	} catch (e) {
		fs.writeFileSync(file, before);
		throw new Error(`not changed: ${errText(e)}`);
	}
	// The workspace is the agent's to write. A file of that name is taken away and a new one
	// made, never written through: what lies there could be a link to somewhere else.
	for (const [name, text] of [["AGENTS.md", checked.instructions], ["SOUL.md", checked.soul], ["TOOLS.md", checked.tooling], ["MEMORY.md", checked.memory]] as const) {
		if (text === undefined) continue;
		const target = path.join(agent.workspace, name);
		fs.rmSync(target, { force: true });
		fs.writeFileSync(target, text ? `${text}\n` : "", { mode: 0o600, flag: "wx" });
	}
}

/** The parts of the configuration that name an agent and stand in the way of removing it, or are corrected when it goes. */
export function namedBy(cfg: PineConfig, id: string): { routes: string[]; delegators: string[]; sources: string[]; servers: string[] } {
	return {
		routes: cfg.routes.filter((r) => r.agent === id || r.of === id || r.run?.agent === id).map((r) => r.name),
		delegators: Object.values(cfg.agents).filter((a) => a.id !== id && a.delegates.includes(id)).map((a) => a.id),
		sources: Object.entries(cfg.sources).filter(([, s]) => s.agents?.includes(id)).map(([name]) => name),
		servers: Object.entries(cfg.mcp).filter(([, s]) => s.agents?.includes(id)).map(([name]) => name),
	};
}

/** Take an agent's name out of the lists that name it: other agents' delegates, and the sources and servers of all agents that are only for some. */
export function unname(cfg: PineConfig, id: string): void {
	const named = namedBy(cfg, id);
	for (const other of named.delegators) {
		const a = cfg.agents[other];
		a.delegates = a.delegates.filter((d) => d !== id);
		editJson(path.join(a.dir, "agent.json"), (raw) => {
			if (Array.isArray(raw.delegates)) raw.delegates = raw.delegates.filter((d: unknown) => d !== id);
		});
	}
	if (named.sources.length || named.servers.length) {
		editJson(path.join(cfg.home, "pine.json"), (raw) => {
			for (const name of named.sources) if (Array.isArray(raw.sources?.[name]?.agents)) raw.sources[name].agents = raw.sources[name].agents.filter((a: unknown) => a !== id);
			for (const name of named.servers) if (Array.isArray(raw.mcp?.[name]?.agents)) raw.mcp[name].agents = raw.mcp[name].agents.filter((a: unknown) => a !== id);
		});
		for (const name of named.sources) cfg.sources[name].agents = cfg.sources[name].agents!.filter((a) => a !== id);
		for (const name of named.servers) cfg.mcp[name].agents = cfg.mcp[name].agents!.filter((a) => a !== id);
	}
}

/**
 * Take what is left of an agent out of pine's files and store, so that nothing of it remains:
 * the routes that wake it, its name in the lists of others, the secrets pine kept for its
 * sources and servers, what is stored under its name (marks, lists, turns, tasks, pins, open
 * tabs), the recorded states of its folders, its private home and its folder. This is the part
 * that needs no running daemon: `AgentManager.removeAgent` stops what runs and then calls it,
 * and `pine agent remove` calls it alone when no daemon runs.
 *
 * The folder is moved aside first and the configuration that is left is read back. If that
 * does not load, the folder stays in `removed/` and `problem` says why. With `keepFiles` it
 * stays there on purpose. A workspace outside pine's home is the owner's folder and is left.
 */
export function eraseAgent(cfg: PineConfig, store: { kv: Kv; tasks: TaskStore; boards?: Boards }, id: string, keepFiles = false): { routes: string[]; kept?: string; workspaceLeft?: string; problem?: string } {
	const agent = cfg.agents[id];
	if (!agent) throw new Error(`there is no agent "${id}"`);
	if (id === mainAgentId(cfg)) throw new Error("the main agent administers pine and cannot be removed");
	// The keys pine put into .env for its sources and servers. One the owner wrote there under a name of their own stays.
	let raw = "";
	try {
		raw = fs.readFileSync(path.join(agent.dir, "agent.json"), "utf8");
	} catch {
		// no file, no keys
	}
	unsetEnv(cfg.home, [...new Set([...raw.matchAll(/\$\{(PINE_(?:SOURCE|MCP)_[A-Z0-9_]+)\}/g)].map((m) => m[1]))]);
	// The routes that wake it, and those of its own (`of`) or that run a command as it.
	const routes = cfg.routes.filter((r) => r.agent === id || r.of === id || r.run?.agent === id).map((r) => r.name);
	for (const name of routes) dropRoute(cfg, name);
	unname(cfg, id);
	// A worktree of one of its conversations stays in the owner's repository, which is not pine's to
	// empty; `pine worktrees` (GET /worktrees) lists it as no conversation's.
	for (const prefix of BY_CONVERSATION) store.kv.forget(`${prefix}:${id}:`);
	for (const key of store.kv.keys("refgrant:")) {
		const list = store.kv.get<Array<{ agent: string; session: string }>>(key);
		if (!Array.isArray(list) || !list.some((r) => r.agent === id)) continue;
		const kept = list.filter((r) => r.agent !== id);
		store.kv.set(key, kept.length ? kept : null);
	}
	for (const key of store.kv.keys("task-worktree:")) {
		const tree = store.kv.get<{ path?: string; owner?: { agent: string; session: string } }>(key);
		if (tree?.owner?.agent !== id) continue;
		store.kv.set(key, null);
		if (tree.path && fs.existsSync(tree.path)) store.kv.set(`orphan:${key.slice("task-worktree:".length)}`, { tree, agent: id, session: tree.owner.session, left: Date.now() });
	}
	for (const key of AGENT_KEYS) store.kv.set(key(id), null);
	forgetSlots(store.kv, id);
	for (const key of store.kv.keys("timer:")) if (key.endsWith(`@${id}`)) store.kv.set(key, null);
	for (const key of store.kv.keys("source:")) if (key.slice("source:".length).split(":")[0].endsWith(`@${id}`)) store.kv.forget(key);
	const pinned = store.kv.get<string[]>("conversations:pinned");
	if (Array.isArray(pinned) && pinned.some((x) => x.startsWith(`${id}:`))) store.kv.set("conversations:pinned", pinned.filter((x) => !x.startsWith(`${id}:`)));
	const zones = store.kv.get<Array<{ id: string; name: string; onlyHere: boolean; members: string[] }>>("conversations:zones");
	if (Array.isArray(zones) && zones.some((z) => Array.isArray(z?.members) && z.members.some((x) => x.startsWith(`${id}:`)))) {
		store.kv.set("conversations:zones", zones.map((z) => (Array.isArray(z?.members) ? { ...z, members: z.members.filter((x) => !x.startsWith(`${id}:`)) } : z)));
	}
	const archived = store.kv.get<Record<string, number>>("conversations:archived");
	if (archived && typeof archived === "object" && Object.keys(archived).some((k) => k.startsWith(`${id}:`))) {
		const kept = Object.fromEntries(Object.entries(archived).filter(([k]) => !k.startsWith(`${id}:`)));
		store.kv.set("conversations:archived", Object.keys(kept).length ? kept : null);
	}
	const ui = store.kv.get<{ tabs?: Array<{ agent: string }> }>("ui:tabs");
	if (ui && Array.isArray(ui.tabs) && ui.tabs.some((t) => t.agent === id)) store.kv.set("ui:tabs", { ...ui, tabs: ui.tabs.filter((t) => t.agent !== id) });
	const sidebar = store.kv.get<{ colored?: Record<string, string>; grouped?: Record<string, string>; sorted?: Record<string, string>; agentOrder?: string[]; chatOrder?: Record<string, string[]> }>("ui:sidebar");
	if (sidebar && typeof sidebar === "object" && !Array.isArray(sidebar)) {
		let dirty = false;
		const next = { ...sidebar };
		if (next.colored) {
			const kept = Object.fromEntries(Object.entries(next.colored).filter(([k]) => k !== `agent:${id}` && !k.startsWith(`${id}:group:`)));
			if (Object.keys(kept).length !== Object.keys(next.colored).length) {
				if (Object.keys(kept).length) next.colored = kept;
				else delete next.colored;
				dirty = true;
			}
		}
		for (const field of ["grouped", "sorted"] as const) {
			const map = next[field];
			if (!map) continue;
			const kept = Object.fromEntries(
				Object.entries(map).filter(([k]) => {
					const colon = k.indexOf(":");
					if (colon <= 0) return true;
					const rest = k.slice(colon + 1);
					return rest !== id && !rest.startsWith(`${id}:folder:`);
				}),
			);
			if (Object.keys(kept).length !== Object.keys(map).length) {
				if (Object.keys(kept).length) next[field] = kept;
				else delete next[field];
				dirty = true;
			}
		}
		if (next.agentOrder?.includes(id)) {
			next.agentOrder = next.agentOrder.filter((x) => x !== id);
			dirty = true;
		}
		if (next.chatOrder && Object.hasOwn(next.chatOrder, id)) {
			next.chatOrder = Object.fromEntries(Object.entries(next.chatOrder).filter(([k]) => k !== id));
			dirty = true;
		}
		if (dirty) store.kv.set("ui:sidebar", next);
	}
	store.tasks.forgetAgent(id);
	// Its boards, and what it posted on a board for all agents.
	store.boards?.dropAgent(id);
	// What was recorded of its folders for undo.
	const workspace = realish(agent.workspace);
	const dir = realish(agent.dir);
	const snapshots = path.join(cfg.dataDir, "snapshots");
	for (const name of fs.existsSync(snapshots) ? fs.readdirSync(snapshots) : []) {
		let root = "";
		try {
			root = fs.readFileSync(path.join(snapshots, name, "pine-folder"), "utf8").trim();
		} catch {
			continue;
		}
		if (isInside(workspace, root) || isInside(dir, root)) fs.rmSync(path.join(snapshots, name), { recursive: true, force: true });
	}
	for (const base of [path.join(cfg.dataDir, "programs"), path.join(cfg.dataDir, "browser-local"), path.join(cfg.dataDir, "browser-view"), path.join(cfg.dataDir, "browser-login"), path.join(cfg.dataDir, "computer-views"), path.join(cfg.dataDir, "simulator-views")]) {
		for (const name of fs.existsSync(base) ? fs.readdirSync(base) : []) if (decodeURIComponent(name).startsWith(`${id}:`)) fs.rmSync(path.join(base, name), { recursive: true, force: true });
	}
	// What its event sources kept on disk ("name@agent"), and files its browser downloaded.
	const kept = path.join(cfg.dataDir, "sources");
	for (const name of fs.existsSync(kept) ? fs.readdirSync(kept) : []) if (name.endsWith(`@${id}`)) fs.rmSync(path.join(kept, name), { recursive: true, force: true });
	fs.rmSync(path.join(cfg.dataDir, "downloads", id), { recursive: true, force: true });
	const outside = !isInside(dir, workspace);
	const aside = path.join(cfg.home, "removed", `${id}-${new Date().toISOString().replace(/[:.]/g, "-")}`);
	fs.mkdirSync(path.dirname(aside), { recursive: true, mode: 0o700 });
	fs.renameSync(agent.dir, aside);
	delete cfg.agents[id];
	fs.rmSync(path.join(cfg.home, "sandbox", id), { recursive: true, force: true });
	removeTrashAgent(trashDir(cfg.home), id, trashMetaFile(cfg));
	let problem: string | undefined;
	try {
		loadConfig(cfg.home);
	} catch (e) {
		problem = errText(e);
	}
	const keep = keepFiles || problem !== undefined;
	if (!keep) {
		fs.rmSync(aside, { recursive: true, force: true });
		// The folder that held it for a moment, if nothing else is kept there.
		if (!fs.readdirSync(path.dirname(aside)).length) fs.rmdirSync(path.dirname(aside));
	}
	return { routes, kept: keep ? aside : undefined, workspaceLeft: outside ? agent.workspace : undefined, problem };
}

/** Whether an id can be given to an agent, a new one or one that is renamed (`from`). Throws with what would be right. */
export function checkAgentId(cfg: PineConfig, id: string, from?: string): void {
	if (!/^[a-z][a-z0-9_-]{1,30}$/.test(id)) throw new Error(`"${id}" is not a usable agent id: lowercase letters, digits, - and _, starting with a letter, at least two characters`);
	if (cfg.agents[id]) throw new Error(`an agent called ${id} exists already`);
	const named = agentNameTaken(Object.values(cfg.agents).filter((a) => a.name), from, id);
	if (named) throw new Error(`the agent ${named} already goes by "${cfg.agents[named].name}"`);
	if (fs.existsSync(path.join(cfg.home, "agents", id))) throw new Error(`the folder agents/${id} exists already`);
	if (fs.existsSync(path.join(cfg.home, "sandbox", id))) throw new Error(`the folder sandbox/${id} exists already`);
}

/** The prefixes of what pine stores per conversation as "<prefix>:<agent>:<conversation>", and of pinned messages, which are the agent's. */
const BY_CONVERSATION = ["taint", "keep", "allowed", "folder", "worktree", "nudge", "nudge-dismiss", "todos", "todos-at", "design", "turns", "undone", "prefix", "note", "timedOut", "branch", "visited", "goal", "swarm", "title", "name", "model", "thinking", "mode", "chrome", "refgrant", "pinned-messages"];
const AGENT_KEYS = [introducedKey, (id: string) => `verdict:${id}`, (id: string) => `background:${id}`, (id: string) => `background-picture:${id}`, remindersKey];

/** The offline CLI has no live slot book. Apply the same eviction rules to the saved one. */
function forgetSlots(kv: Kv, id: string): void {
	const slots = new SlotBook(kv.get("slots"), (all) => kv.set("slots", all), kv.get("slot-pages"), (all) => kv.set("slot-pages", all));
	slots.forgetAgent(id);
}

/** Pin the same administrator on disk and in memory when the implicit main agent changes name. */
export function mainAfterRename(cfg: PineConfig, from: string, to: string): string | undefined {
	const main = mainAgentId(cfg);
	if (main === from) return to;
	return cfg.main ?? (main === "main" ? undefined : main);
}

/**
 * Give an agent another id, and with it everything that carries its name, so that nothing is
 * left under the old one: its folder and private home, the routes that wake it and topics of its
 * own sources and schedules in them, its name in the lists of others, `main` in pine.json, the
 * names of the secrets pine kept for it in .env, what is stored under its name (marks, lists,
 * turns, goals, tasks, pins, open tabs, what its sources kept), the folders under `data/` named
 * after it and the recorded states of its folders. It is `eraseAgent` the other way round: what
 * one takes away, the other moves. The agent must not be at work: `AgentManager.renameAgent`
 * stops what runs under the old name first and starts it again under the new one.
 *
 * Its conversations keep their history: pi finds a session by the folder it was started in, so
 * where that was inside the agent's folder, the session file's header moves with it. What was
 * said in them is left as it was, old paths included.
 */
export function renameAgent(cfg: PineConfig, store: { kv: Kv; tasks: TaskStore; boards?: Boards }, from: string, wanted: string): { id: string; routes: string[]; addresses: string[]; problem?: string } {
	const agent = cfg.agents[from];
	if (!agent) throw new Error(`there is no agent "${from}"`);
	const to = wanted.trim();
	if (to === from) throw new Error(`the agent is called ${from} already`);
	checkAgentId(cfg, to, from);
	const keepMain = mainAfterRename(cfg, from, to);
	const before = agent.dir;
	const after = path.join(cfg.home, "agents", to);
	// A path inside its folder moves with it, written as it was given or as the system resolves it (/var and /private/var on a Mac).
	const bases = [...new Set([before, realish(before)])];
	const moved = (s: string) => {
		for (const b of bases) if (s === b || s.startsWith(`${b}${path.sep}`)) return path.join(path.dirname(b), to) + s.slice(b.length);
		return s;
	};
	const deep = (v: unknown): any => (typeof v === "string" ? moved(v) : Array.isArray(v) ? v.map(deep) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) : v);
	// The topics of its own sources and schedules: "source/papers@helper/..." and "timer/weekly@helper".
	const topic = (t: string) => t.split("/").map((seg) => (seg.endsWith(`@${from}`) ? `${seg.slice(0, -from.length)}${to}` : seg)).join("/");

	// Its own file: the secrets it refers to by the names pine gave them, and paths inside its folder.
	const secrets: Array<[string, string]> = [];
	const renamed = (value: unknown, a: string, b: string) => {
		if (value !== `\${${a}}`) return value;
		secrets.push([a, b]);
		return `\${${b}}`;
	};
	editJson(path.join(before, "agent.json"), (raw) => {
		for (const [name, entry] of Object.entries<any>(raw.sources ?? {})) if (entry && typeof entry === "object") for (const [k, v] of Object.entries(entry)) entry[k] = renamed(v, secretName("SOURCE", name, from, k), secretName("SOURCE", name, to, k));
		for (const [name, entry] of Object.entries<any>(raw.mcp ?? {})) if (entry?.env && typeof entry.env === "object") for (const [k, v] of Object.entries(entry.env)) entry.env[k] = renamed(v, secretName("MCP", name, from, k), secretName("MCP", name, to, k));
		for (const k of Object.keys(raw)) raw[k] = deep(raw[k]);
	});
	renameEnv(cfg.home, secrets);

	// pine.json: the routes that wake it or listen to its own sources and schedules, the lists of all agents' sources and servers, and which agent is the main one.
	const routes = cfg.routes.filter((r) => r.agent === from || r.of === from || r.run?.agent === from || r.on.some((t) => topic(t) !== t || t.startsWith(`state/agent/${from}/`) || t.startsWith(`agent/${from}/`))).map((r) => r.name);
	// A route of its own writes its state and publishes under its name: those follow too.
	const stateKey = (k: string) => (k.startsWith(`agent/${from}/`) ? `agent/${to}/${k.slice(`agent/${from}/`.length)}` : k);
	// (And what a route hears of the agent's own tasks: agent/<id>/done.)
	const onTopic = (t: string) => (t.startsWith(`state/agent/${from}/`) ? `state/${stateKey(t.slice("state/".length))}` : t.startsWith(`agent/${from}/`) ? stateKey(t) : topic(t));
	editJson(path.join(cfg.home, "pine.json"), (raw) => {
		for (const r of Array.isArray(raw.routes) ? raw.routes : []) {
			if (!r || typeof r !== "object") continue;
			if (r.agent === from) r.agent = to;
			if (r.of === from) r.of = to;
			if (r.run && typeof r.run === "object" && r.run.agent === from) r.run.agent = to;
			if (r.publish && typeof r.publish.topic === "string") r.publish.topic = stateKey(topic(r.publish.topic));
			if (r.reply && typeof r.reply === "object" && typeof r.reply.topic === "string") r.reply.topic = stateKey(topic(r.reply.topic));
			if (r.set && typeof r.set === "object") r.set = Object.fromEntries(Object.entries(r.set).map(([k, v]) => [stateKey(k), v]));
			if (typeof r.on === "string") r.on = onTopic(r.on);
			else if (Array.isArray(r.on)) r.on = r.on.map((x: unknown) => (typeof x === "string" ? onTopic(x) : x));
		}
		for (const key of ["sources", "mcp"]) for (const entry of Object.values<any>(raw[key] ?? {})) if (Array.isArray(entry?.agents)) entry.agents = entry.agents.map((a: unknown) => (a === from ? to : a));
		// Which agent is the main one does not change with a name: where it followed from the names alone, it is written down now.
		if (cfg.main === from || raw.main === undefined) raw.main = keepMain;
	});
	for (const r of cfg.routes) {
		if (r.agent === from) r.agent = to;
		if (r.of === from) r.of = to;
		if (r.run?.agent === from) r.run.agent = to;
		if (r.publish) r.publish.topic = stateKey(topic(r.publish.topic));
		if (r.reply && typeof r.reply === "object" && typeof r.reply.topic === "string") r.reply.topic = stateKey(topic(r.reply.topic));
		if (r.set) r.set = Object.fromEntries(Object.entries(r.set).map(([k, v]) => [stateKey(k), v]));
		r.on = r.on.map(onTopic);
	}
	for (const entry of [...Object.values(cfg.sources), ...Object.values(cfg.mcp)]) if (entry.agents?.includes(from)) entry.agents = entry.agents.map((a) => (a === from ? to : a));
	cfg.main = keepMain;
	// Whom the others may hand work to.
	for (const other of namedBy(cfg, from).delegators) {
		const a = cfg.agents[other];
		a.delegates = a.delegates.map((d) => (d === from ? to : d));
		editJson(path.join(a.dir, "agent.json"), (raw) => {
			if (Array.isArray(raw.delegates)) raw.delegates = raw.delegates.map((d: unknown) => (d === from ? to : d));
		});
	}

	// What is stored under its name.
	const kv = store.kv;
	const rekey = (a: string, b: string) => {
		const value = kv.get(a);
		if (value == null) return;
		kv.set(b, value);
		kv.set(a, null);
	};
	for (const prefix of BY_CONVERSATION) {
		const old = `${prefix}:${from}:`;
		for (const [key, raw] of kv.entries(old)) {
			if (raw == null) continue;
			const value = deep(raw);
			if ((prefix === "goal" || prefix === "swarm") && typeof value === "object") value.agent = to;
			kv.set(`${prefix}:${to}:${key.slice(old.length)}`, value);
		}
		kv.forget(old);
	}
	for (const key of kv.keys("refgrant:")) {
		const list = kv.get<Array<{ agent: string; session: string }>>(key);
		if (!Array.isArray(list) || !list.some((r) => r.agent === from)) continue;
		kv.set(key, list.map((r) => (r.agent === from ? { ...r, agent: to } : r)));
	}
	for (const key of kv.keys("task-worktree:")) {
		const tree = kv.get<{ owner?: { agent: string; session: string } }>(key);
		if (tree?.owner?.agent === from) kv.set(key, { ...tree, owner: { ...tree.owner, agent: to } });
	}
	for (const key of AGENT_KEYS) rekey(key(from), key(to));
	for (const key of kv.keys("timer:")) if (key.endsWith(`@${from}`)) rekey(key, `${key.slice(0, -from.length)}${to}`);
	for (const key of kv.keys("source:")) {
		const [name, ...rest] = key.slice("source:".length).split(":");
		if (name.endsWith(`@${from}`)) rekey(key, ["source", `${name.slice(0, -from.length)}${to}`, ...rest].join(":"));
	}
	forgetSlots(kv, from);
	const pinned = kv.get<string[]>("conversations:pinned");
	if (Array.isArray(pinned) && pinned.some((x) => x.startsWith(`${from}:`))) kv.set("conversations:pinned", pinned.map((x) => (x.startsWith(`${from}:`) ? `${to}${x.slice(from.length)}` : x)));
	const zones = kv.get<Array<{ id: string; name: string; onlyHere: boolean; members: string[] }>>("conversations:zones");
	if (Array.isArray(zones) && zones.some((z) => Array.isArray(z?.members) && z.members.some((x) => x.startsWith(`${from}:`)))) {
		kv.set("conversations:zones", zones.map((z) => (Array.isArray(z?.members) ? { ...z, members: z.members.map((x) => (x.startsWith(`${from}:`) ? `${to}${x.slice(from.length)}` : x)) } : z)));
	}
	const archived = kv.get<Record<string, number>>("conversations:archived");
	if (archived && typeof archived === "object" && Object.keys(archived).some((k) => k.startsWith(`${from}:`))) {
		kv.set("conversations:archived", Object.fromEntries(Object.entries(archived).map(([k, v]) => [k.startsWith(`${from}:`) ? `${to}${k.slice(from.length)}` : k, v])));
	}
	const ui = kv.get<{ tabs?: Array<{ agent: string }> }>("ui:tabs");
	if (ui && Array.isArray(ui.tabs) && ui.tabs.some((t) => t.agent === from)) kv.set("ui:tabs", { ...ui, tabs: ui.tabs.map((t) => (t.agent === from ? { ...t, agent: to } : t)) });
	const sidebar = kv.get<{ colored?: Record<string, string>; grouped?: Record<string, string>; sorted?: Record<string, string>; agentOrder?: string[]; chatOrder?: Record<string, string[]> }>("ui:sidebar");
	if (sidebar && typeof sidebar === "object" && !Array.isArray(sidebar)) {
		let dirty = false;
		const next = { ...sidebar };
		if (next.colored) {
			const renamed = Object.fromEntries(
				Object.entries(next.colored).map(([k, v]) => {
					const mapped = k === `agent:${from}` ? `agent:${to}` : k.startsWith(`${from}:group:`) ? `${to}${k.slice(from.length)}` : k;
					if (mapped !== k) dirty = true;
					return [mapped, v];
				}),
			);
			next.colored = renamed;
		}
		for (const field of ["grouped", "sorted"] as const) {
			const map = next[field];
			if (!map) continue;
			const renamed = Object.fromEntries(
				Object.entries(map).map(([k, v]) => {
					const colon = k.indexOf(":");
					if (colon > 0) {
						const lens = k.slice(0, colon);
						const rest = k.slice(colon + 1);
						if (rest === from) {
							dirty = true;
							return [`${lens}:${to}`, v];
						}
						if (rest.startsWith(`${from}:folder:`)) {
							dirty = true;
							return [`${lens}:${to}${rest.slice(from.length)}`, v];
						}
					}
					return [k, v];
				}),
			);
			next[field] = renamed;
		}
		if (next.agentOrder?.includes(from)) {
			next.agentOrder = next.agentOrder.map((x) => (x === from ? to : x));
			dirty = true;
		}
		if (next.chatOrder && Object.hasOwn(next.chatOrder, from)) {
			next.chatOrder = Object.fromEntries(Object.entries(next.chatOrder).map(([k, v]) => [k === from ? to : k, v]));
			dirty = true;
		}
		if (dirty) kv.set("ui:sidebar", next);
	}
	store.tasks.renameAgent(from, to);
	store.boards?.renameAgent(from, to);

	// The folders under data/ named after it, and the recorded states of its folders, which are found by the folder's path.
	for (const base of [path.join(cfg.dataDir, "programs"), path.join(cfg.dataDir, "browser-local"), path.join(cfg.dataDir, "browser-view"), path.join(cfg.dataDir, "browser-login"), path.join(cfg.dataDir, "computer-views"), path.join(cfg.dataDir, "simulator-views")]) {
		for (const name of fs.existsSync(base) ? fs.readdirSync(base) : []) {
			const plain = decodeURIComponent(name);
			if (plain.startsWith(`${from}:`)) fs.renameSync(path.join(base, name), path.join(base, encodeURIComponent(`${to}${plain.slice(from.length)}`)));
		}
	}
	const kept = path.join(cfg.dataDir, "sources");
	for (const name of fs.existsSync(kept) ? fs.readdirSync(kept) : []) if (name.endsWith(`@${from}`)) fs.renameSync(path.join(kept, name), path.join(kept, `${name.slice(0, -from.length)}${to}`));
	const oldDownloads = path.join(cfg.dataDir, "downloads", from);
	if (fs.existsSync(oldDownloads)) fs.renameSync(oldDownloads, path.join(cfg.dataDir, "downloads", to));
	renameTrashAgent(trashDir(cfg.home), from, to, trashMetaFile(cfg));
	const snapshots = path.join(cfg.dataDir, "snapshots");
	for (const name of fs.existsSync(snapshots) ? fs.readdirSync(snapshots) : []) {
		let root = "";
		try {
			root = fs.readFileSync(path.join(snapshots, name, "pine-folder"), "utf8").trim();
		} catch {
			continue;
		}
		const now = moved(root);
		if (now === root) continue;
		const place = placeOf(snapshots, now);
		fs.rmSync(place, { recursive: true, force: true });
		fs.renameSync(path.join(snapshots, name), place);
		fs.writeFileSync(path.join(place, "pine-folder"), now);
	}

	// pi's session files say where they were started, and pi resumes only a session started in the folder it is in.
	const sessions = path.join(before, "sessions");
	const files = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith(".jsonl") ? [path.join(dir, e.name)] : [])) : []);
	for (const file of files(sessions)) {
		const text = fs.readFileSync(file, "utf8");
		const end = text.indexOf("\n");
		const first = end < 0 ? text : text.slice(0, end);
		let header: any;
		try {
			header = JSON.parse(first);
		} catch {
			continue;
		}
		if (header?.type !== "session" || typeof header.cwd !== "string" || moved(header.cwd) === header.cwd) continue;
		header.cwd = moved(header.cwd);
		fs.writeFileSync(file, JSON.stringify(header) + (end < 0 ? "" : text.slice(end)), { mode: fs.statSync(file).mode & 0o777 });
	}

	// Its folder and its private home.
	const oldWorkspaces = [...new Set([agent.workspace, realish(agent.workspace)])];
	const newWorkspace = moved(agent.workspace);
	fs.renameSync(before, after);
	relocateCatalogFilesOnRename(after, oldWorkspaces, newWorkspace, from, to);
	if (fs.existsSync(path.join(cfg.home, "sandbox", from))) fs.renameSync(path.join(cfg.home, "sandbox", from), path.join(cfg.home, "sandbox", to));
	const addresses = Object.entries(agent.sources).filter(([, s]) => s.type === "webhook").map(([name]) => `/hook/${name}@${to}`);
	delete cfg.agents[from];
	let problem: string | undefined;
	try {
		cfg.agents[to] = reloadAgent(cfg, to, agent);
	} catch (e) {
		problem = errText(e);
		// pine goes on with the agent as it was, under its new name and in its new folder, until the configuration is corrected.
		cfg.agents[to] = { ...agent, id: to, dir: after, workspace: moved(agent.workspace), schedules: agent.schedules.map((s) => s.runtime ? reminder(s, to) : s) };
	}
	return { id: to, routes, addresses, problem };
}

// ---- routes --------------------------------------------------------------------------------------

/** A route as the main agent proposes it: a few named values, the same ones `pine.json` takes. */
export interface RouteInput {
	name: string;
	/** Topic patterns it listens to, separated by commas. */
	on: string;
	/** Only events that match, as JSON: {"payload.open": true}. */
	when?: string;
	throttle?: string;
	debounce?: string;
	/** Wake an agent with a prompt. */
	agent?: string;
	prompt?: string;
	session?: string;
	/** What happens when the conversation is already working: "steer" (default) or "queue". */
	whenBusy?: string;
	/** Where the agent's final answer goes: false (nowhere), or a reply target {"topic": "...", "payload"?: {...}}. */
	reply?: false | ReplyTarget | string;
	/** Write shared state, as JSON: {"house/mode": "{{payload.value}}"}. */
	set?: string;
	publish_topic?: string;
	publish_payload?: string;
	/** One model call without tools. */
	call_prompt?: string;
	call_system?: string;
	call_model?: string;
	/** Typed questions about each event, as JSON: {"urgent": {"type": "yesno", "question": "..."}}. */
	ask_questions?: string;
	ask_model?: string;
	/** A source of all agents whose type answers typed questions, instead of a model. */
	/** What the questions are about, as a template. Default: the event's payload. */
	ask_data?: string;
	/** A command run in an agent's sandbox, with no model, given the event as JSON on stdin. */
	run_command?: string;
	/** The agent in whose sandbox and workspace it runs. Default: the main agent. */
	run_agent?: string;
	trust?: string;
}

const object = (text: string | undefined, what: string): Record<string, unknown> | undefined => {
	if (text === undefined || text.trim() === "") return undefined;
	let v: unknown;
	try {
		v = JSON.parse(text);
	} catch {
		throw new Error(`"${what}" must be JSON, for example {"payload.open": true}`);
	}
	if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`"${what}" must be a JSON object, for example {"payload.open": true}`);
	return v as Record<string, unknown>;
};

/** What a route of an agent's own may listen to, as that agent is told it: with its own names in it. */
export function ownTopics(cfg: PineConfig, own: string): string {
	const agent = cfg.agents[own];
	const mine = Object.keys(agent?.sources ?? {}).map((n) => `source/${n}@${own}/...`);
	const shared = Object.entries(cfg.sources).filter(([, s]) => !s.agents || s.agents.includes("*") || s.agents.includes(own)).map(([n]) => `source/${n}/...`);
	const timers = (agent?.schedules ?? []).map((s) => `timer/${s.name}@${own}`);
	return [
		`your sources (${[...mine, ...shared].join(", ") || "you have none yet, add_source makes one"})`,
		`shared state you may read (state/<key>; your own is state/agent/${own}/...)`,
		`your own tasks (agent/${own}/started, /done, /failed, /goal, /swarm)`,
		`your schedules (${timers.join(", ") || `timer/<name>@${own}`})`,
		"pine's start (pine/started)",
		"boards for all agents and your own (board/<name>/task, /note, /done, /failed, /blocked)",
		...(agent?.listen.length ? [`what your owner listed for you (${agent.listen.join(", ")})`] : []),
	].join("; ");
}

/** Check a proposed route and say what it does, line by line. Nothing is written. */
export function checkRoute(cfg: PineConfig, input: RouteInput, models: string[], own?: string): { entry: Record<string, unknown>; lines: string[]; wider?: string } {
	const name = String(input.name ?? "").trim();
	if (!/^[a-z][a-z0-9_-]{0,39}$/.test(name)) throw new Error(`"${name}" is not a usable route name: lowercase letters, digits, - and _, starting with a letter`);
	const existing = cfg.routes.find((r) => r.name === name);
	if (existing) throw new Error(own && existing.of !== own ? `the name "${name}" is already in use; pick another name` : `a route called "${name}" exists already. remove_route takes it out; then add it again with what you want changed`);
	const on = String(input.on ?? "").split(",").map((x) => x.trim()).filter(Boolean);
	if (!on.length) throw new Error('"on" is the topic the route listens to, for example source/house/message. The sources tool shows a source\'s topic');
	const entry: Record<string, unknown> = { name, on: on.length === 1 ? on[0] : on };
	const lines = [`on ${on.join(", ")}`];
	// An agent other than the main one makes routes of its own: on what it can see by another road already
	// (`ownListens`), acting within itself. Everything else of a route is pine-wide, and the main agent's to make.
	const mine = own ? Object.keys(cfg.agents[own]?.sources ?? {}) : [];
	const ownSource = (t: string, prefix: string) => t.startsWith(prefix) && mine.some((n) => t.slice(prefix.length).split("/")[0] === `${n}@${own}`);
	if (own) {
		const kinds = on.map((t) => ownListens(cfg, own, t));
		const wrong = on.find((_t, i) => !kinds[i]);
		if (wrong) throw new Error(`"${wrong}" is not for a route of yours. A route of yours listens to: ${ownTopics(cfg, own)}. Other routes are the main agent's to make`);
		if (input.trust !== undefined && input.trust !== "") throw new Error('a route of yours takes no "trust": its events keep the trust they came with');
		if (input.agent && input.agent !== own) throw new Error(`a route of yours wakes only you (${own})`);
		// Woken by the end of its own task it would end another task, and so on: what it does there, it does without a turn.
		if (input.agent && kinds.includes("self")) throw new Error(`a route on your own tasks (agent/${own}/...) does not wake you: every turn it started would end and start the next. Have it act without a turn: "run_command" (a script in your sandbox), "set" (your shared state) or "publish_topic" through a source of yours`);
		// pine's start is not your owner's word, so a turn it started would have the few tools of a run from outside.
		if (input.agent && kinds.includes("start")) throw new Error('to be woken when pine starts, use add_schedule with "start": true: that runs with your own tools. A route on pine/started acts without a turn ("run_command", "set", "publish_topic")');
		if (kinds.includes("board")) lines.push("of boards, only those for all agents and your own");
		if (input.run_agent && input.run_agent !== own) throw new Error(`a route of yours runs its command only in your own sandbox (${own})`);
		const keys = Object.keys(object(input.set, "set") ?? {});
		const outside = keys.find((k) => !k.startsWith(`agent/${own}/`));
		if (outside) throw new Error(`"${outside}" is not your shared state: a route of yours writes keys under agent/${own}/`);
		const topic = input.publish_topic?.trim();
		if (topic && !ownSource(topic, "out/source/")) throw new Error(`a route of yours publishes only through your own sources (out/source/<name>@${own}, a source that can send). To keep what it found, write your shared state with "set" (keys under agent/${own}/)`);
		entry.of = own;
		lines.push(`a route of ${own}'s`);
	}
	const when = object(input.when, "when");
	if (when) {
		validateWhen(when);
		entry.when = when;
		lines.push(`only when ${JSON.stringify(when)}`);
	}
	for (const [key, given] of [["throttleMs", input.throttle], ["debounceMs", input.debounce]] as const) {
		if (given === undefined || given === "") continue;
		try {
			if (!(parseDuration(given) > 0)) throw new Error("not a time");
		} catch {
			throw new Error(`"${key === "throttleMs" ? "throttle" : "debounce"}" is a time such as 10s or 5m`);
		}
		entry[key] = given;
		lines.push(key === "throttleMs" ? `after one event, ignore the next for ${given}` : `wait until ${given} have passed without a new event, then handle the last one`);
	}
	const set = object(input.set, "set");
	if (set) {
		entry.set = set;
		lines.push(`set shared state: ${JSON.stringify(set)}`);
	}
	if (input.call_prompt) {
		if (input.call_model && !models.includes(input.call_model)) throw new Error(`there is no model "${input.call_model}". Models: ${models.slice(0, 40).join(", ")}`);
		entry.call = { ...(input.call_model ? { model: input.call_model } : {}), ...(input.call_system ? { system: input.call_system } : {}), prompt: input.call_prompt };
		lines.push(`one model call without tools${input.call_model ? ` (${input.call_model})` : ""}: ${input.call_prompt}`);
	} else if (input.call_system || input.call_model) throw new Error('a model call needs "call_prompt": what the model is asked');
	if (input.ask_questions) {
		if (entry.call) throw new Error("a route makes a model call or asks typed questions, not both");
		const ask: Record<string, unknown> = { questions: object(input.ask_questions, "ask_questions") };
		if (input.ask_model) ask.model = input.ask_model;
		if (input.ask_data !== undefined && input.ask_data !== "") {
			try {
				ask.data = JSON.parse(input.ask_data);
			} catch {
				ask.data = input.ask_data;
			}
		}
		const wrong = askProblem(ask);
		if (wrong) throw new Error(wrong);
		const decider = input.ask_model ? cfg.decisions[input.ask_model] : undefined;
		if (!decider) throw new Error(input.ask_model ? `there is no decision model "${input.ask_model}". ${Object.keys(cfg.decisions).join(", ") || "There is none: the main agent adds one with add_decision_model"}` : `typed questions need "ask_model": the decision model that answers, by its name. ${Object.keys(cfg.decisions).join(", ") || "There is none: the main agent adds one with add_decision_model"}`);
		if (!input.publish_topic && !input.set && !input.run_command) throw new Error('typed questions need "run_command" (a script acts on the answers, with no model), "publish_topic" (the answers go out as an event, and a second route filters on payload.answers.<name>) or "set" (the answers go into shared state: {"agent/main/answer": "{{answers}}"})');
		entry.ask = ask;
		const questions = ask.questions as AskQuestions;
		const shown = ask.data === undefined ? "the event's whole payload" : `${JSON.stringify(ask.data)}`;
		lines.push(`ask the decision model ${input.ask_model} about ${shown}: ${Object.entries(questions).map(([n, q]) => `${n} (${q.type}): ${q.question}`).join("; ")}`);
		lines.push(`what it is asked about goes to ${whereIs(decider)}`);
	} else if (input.ask_model || input.ask_data) throw new Error('typed questions need "ask_questions"');
	if (input.run_command) {
		const command = input.run_command.trim();
		if (/\{\{/.test(command)) throw new Error("run_command is fixed text: the command is given the event (and the answers, the model's result) as JSON on stdin, so leave {{...}} out of it");
		const runAgent = input.run_agent || own || mainAgentId(cfg);
		if (!cfg.agents[runAgent]) throw new Error(`there is no agent "${runAgent}". Agents: ${Object.keys(cfg.agents).join(", ")}`);
		entry.run = { command, ...(input.run_agent || own ? { agent: runAgent } : {}) };
		lines.push(`run in ${runAgent}'s sandbox and workspace, with no model: ${command}`);
		lines.push(`it is given the event${entry.ask ? ", the answers" : ""}${entry.call ? ", the model's answer" : ""} as JSON on stdin; what it prints is {{output}}`);
	} else if (input.run_agent) throw new Error('"run_agent" belongs to "run_command": what is run');
	if (input.publish_topic) {
		const topic = input.publish_topic.trim();
		if (matchesAny(RESERVED_TOPICS, topic)) throw new Error(`"${topic}" is a topic only pine itself publishes on. Pick one of your own, for example cam/classified`);
		let payload: unknown;
		if (input.publish_payload !== undefined && input.publish_payload !== "") {
			try {
				payload = JSON.parse(input.publish_payload);
			} catch {
				payload = input.publish_payload;
			}
		}
		entry.publish = { topic, ...(payload !== undefined ? { payload } : {}) };
		lines.push(`publish the event ${topic}${payload !== undefined ? ` with ${JSON.stringify(payload)}` : ""}${topic.startsWith("out/") ? " (this sends through a source)" : ""}`);
	} else if (input.publish_payload) throw new Error('publishing needs "publish_topic"');
	const hasWhenBusy = input.whenBusy !== undefined && input.whenBusy !== "";
	const hasReply = input.reply !== undefined && input.reply !== "";
	if (input.agent) {
		if (!cfg.agents[input.agent]) throw new Error(`there is no agent "${input.agent}". Agents: ${Object.keys(cfg.agents).join(", ")}`);
		if (entry.call) throw new Error("a route makes a model call or wakes an agent, not both. Let the call publish the result, and a second route wake the agent on that topic");
		entry.agent = input.agent;
		if (input.prompt) entry.prompt = input.prompt;
		if (input.session) entry.session = input.session;
		if (hasWhenBusy) {
			if (input.whenBusy !== "steer" && input.whenBusy !== "queue") throw new Error('"whenBusy" is "steer" or "queue"');
			entry.whenBusy = input.whenBusy;
		}
		if (hasReply) {
			// JSON as text, as every other field of a route; false and an object also as they are.
			const reply = typeof input.reply === "string" ? (input.reply.trim() === "false" ? false : object(input.reply, "reply")) : input.reply;
			const wrong = replyProblem(reply, own);
			if (wrong) throw new Error(wrong);
			const { topic, payload } = (reply || {}) as ReplyTarget;
			entry.reply = reply === false ? false : { topic, ...(payload !== undefined ? { payload } : {}) };
		}
		const notes = [
			input.session ? `conversation: ${input.session}` : "",
			entry.whenBusy ? `when busy: ${entry.whenBusy}` : "",
			entry.reply === false ? "no reply" : entry.reply ? `reply to ${(entry.reply as ReplyTarget).topic}` : "",
		].filter(Boolean);
		lines.push(`wake the agent ${input.agent}${notes.length ? ` (${notes.join(", ")})` : ""}${input.prompt ? ` with: ${input.prompt}` : " with the event"}`);
	} else if (input.prompt || input.session || hasWhenBusy || hasReply) throw new Error('"prompt", "session", "whenBusy" and "reply" belong to "agent": name the agent the route wakes');
	if (entry.ask && entry.agent) throw new Error("a route asks typed questions or wakes an agent, not both. Let it publish the answers, and a second route wake the agent when payload.answers.<name> is what you want");
	if (!entry.set && !entry.call && !entry.publish && !entry.agent && !entry.run) throw new Error("a route has to do something: give at least one of agent (wake an agent), run_command (run a script, no model), set (write shared state), publish_topic (publish another event), call_prompt (one model call)");
	let wider: string | undefined;
	if (input.trust !== undefined && input.trust !== "") {
		if (input.trust !== "owner" && input.trust !== "untrusted") throw new Error('"trust" is owner or untrusted. Leave it out: an event keeps the trust it came with');
		entry.trust = input.trust;
		if (input.trust === "owner") {
			lines.push("treat every event on it as your own words");
			wider = `events on ${on.join(", ")} are then treated as coming from you: whoever can make such an event gets the agent's full tool set`;
		}
	}
	return { entry, lines, wider };
}

/** Write a checked route into pine.json and take it over. If the configuration does not load with it, the file is as it was. */
export function addRoute(cfg: PineConfig, entry: Record<string, unknown>): RouteConfig {
	const file = path.join(cfg.home, "pine.json");
	const before = fs.readFileSync(file, "utf8");
	try {
		editJson(file, (raw) => {
			raw.routes = Array.isArray(raw.routes) ? raw.routes : [];
			raw.routes.push(entry);
		});
		const made = loadConfig(cfg.home).routes.find((r) => r.name === entry.name);
		if (!made) throw new Error("the route was not found after writing it");
		cfg.routes.push(made);
		return made;
	} catch (e) {
		fs.writeFileSync(file, before);
		throw new Error(`not added: ${errText(e)}`);
	}
}

/**
 * Put a changed route in the place of one by its name, in one write: the old one stays where it was
 * if the new one does not load. The routes that stay keep their names, as with dropRoute.
 */
export function replaceRoute(cfg: PineConfig, name: string, entry: Record<string, unknown>): RouteConfig {
	const file = path.join(cfg.home, "pine.json");
	const before = fs.readFileSync(file, "utf8");
	try {
		editJson(file, (raw) => {
			const named = (Array.isArray(raw.routes) ? raw.routes : []).map((r: any, i: number) => (r && typeof r === "object" && r.name === undefined ? { name: `route${i}`, ...r } : r));
			const at = named.findIndex((r: any) => r?.name === name);
			if (at < 0) throw new Error(`there is no route "${name}"`);
			named[at] = entry;
			raw.routes = named;
		});
		const made = loadConfig(cfg.home).routes.find((r) => r.name === entry.name);
		if (!made) throw new Error("the route was not found after writing it");
		cfg.routes.splice(cfg.routes.findIndex((r) => r.name === name), 1, made);
		return made;
	} catch (e) {
		fs.writeFileSync(file, before);
		throw new Error(`not changed: ${errText(e)}`);
	}
}

/** Take a route out of pine.json by its name. The routes that stay keep their names, also those that had none of their own. */
export function dropRoute(cfg: PineConfig, name: string): boolean {
	if (!cfg.routes.some((r) => r.name === name)) return false;
	editJson(path.join(cfg.home, "pine.json"), (raw) => {
		if (!Array.isArray(raw.routes)) return;
		const named = raw.routes.map((r: any, i: number) => (r && typeof r === "object" && r.name === undefined ? { name: `route${i}`, ...r } : r));
		raw.routes = named.filter((r: any) => r?.name !== name);
		if (!raw.routes.length) delete raw.routes;
	});
	cfg.routes.splice(0, cfg.routes.length, ...cfg.routes.filter((r) => r.name !== name));
	return true;
}

/** The routes as a list for the agent. */
export function routesText(cfg: PineConfig): string {
	const wake = (r: RouteConfig) => {
		const opts = [
			r.session ? `conversation: ${r.session}` : "",
			r.whenBusy ? `when busy: ${r.whenBusy}` : "",
			r.reply === false ? "no reply" : r.reply ? `reply to ${r.reply.topic}` : "",
		].filter(Boolean);
		return `wakes ${r.agent}${opts.length ? ` (${opts.join(", ")})` : ""}${r.prompt ? ` with: ${r.prompt}` : ""}`;
	};
	const does = (r: RouteConfig) =>
		[r.set ? `sets ${JSON.stringify(r.set)}` : "", r.call ? `asks a model: ${r.call.prompt}` : "", r.ask ? `asks the decision model ${r.ask.model}: ${Object.entries(r.ask.questions).map(([n, q]) => `${n} (${q.type})`).join(", ")}` : "", r.run ? `runs "${r.run.command}" in ${r.run.agent ?? mainAgentId(cfg)}'s sandbox` : "", r.publish ? `publishes ${r.publish.topic}` : "", r.agent ? wake(r) : ""].filter(Boolean).join("; ");
	return cfg.routes.map((r) => `- ${r.name}: on ${r.on.join(", ")}${r.when ? ` when ${JSON.stringify(r.when)}` : ""}${r.throttleMs ? ` · at most one per ${ms(r.throttleMs)}` : ""}${r.debounceMs ? ` · after ${ms(r.debounceMs)} of quiet` : ""}${r.trust === "owner" ? " · its events count as the owner's words" : ""}\n    ${does(r)}`).join("\n");
}

/** What an agent has, as its files say it: what goes with it when it is removed. */
export function holdingsOf(cfg: PineConfig, id: string): { conversations: string[]; sources: string[]; servers: string[]; schedules: string[]; skills: string[]; designs: string[]; routes: string[]; files: number; outside: boolean } {
	const agent = cfg.agents[id];
	if (!agent) throw new Error(`there is no agent "${id}"`);
	const names = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => !n.startsWith(".")) : []);
	return {
		conversations: names(path.join(agent.dir, "sessions")).filter((n) => !/\.reset-\d+$/.test(n) && !n.endsWith("~u") && !n.startsWith("_t")).sort((a, b) => Number(b === "main") - Number(a === "main") || a.localeCompare(b)),
		sources: Object.keys(agent.sources),
		servers: Object.keys(agent.mcp),
		schedules: agent.schedules.map((s) => s.name),
		skills: names(path.join(agent.dir, "skills")),
		designs: [
			...names(path.join(agent.dir, "designs")),
			...names(path.join(agent.dir, "conversations")).flatMap((s) => names(path.join(agent.dir, "conversations", s, "designs")).map((w) => `${s}/${w}`)),
		],
		routes: cfg.routes.filter((r) => r.agent === id || r.of === id || r.run?.agent === id).map((r) => r.name),
		files: countFiles(agent.workspace),
		outside: !isInside(realish(agent.dir), realish(agent.workspace)),
	};
}

/** How many files lie in a folder, without following links. Stops counting at a limit. */
export function countFiles(dir: string, limit = 5000): number {
	let n = 0;
	const walk = (d: string) => {
		let entries: fs.Dirent[] = [];
		try {
			entries = fs.readdirSync(d, { withFileTypes: true });
		} catch {
			return;
		}
		for (const e of entries) {
			if (n >= limit) return;
			if (e.isDirectory()) walk(path.join(d, e.name));
			else n++;
		}
	};
	walk(dir);
	return n;
}

// ---- pine's settings -----------------------------------------------------------------------------

interface Setting {
	/** A few words that name it, for a list an owner reads. */
	title: string;
	/** What it does, in a sentence or two that need no other page to be understood. One that takes one of a few words says each on a line of its own. */
	about: string;
	/** What a value has to be. */
	kind: "model" | "theme" | "view" | "boolean" | "duration" | "providers" | "models" | { one: string[] } | { from: number; to: number };
	labels?: Record<string, string>;
	/** What is in force now, in the words the setting is written in. */
	now(cfg: PineConfig): string;
	/** Whether a new value holds at once. Otherwise it is saved and holds from the next start of pine. */
	live: boolean;
	/** What a value gives up, if it gives something up: said to the owner with the question. */
	wider?(value: unknown): string | undefined;
}

/** What each of an agent's cleanup settings is called, in the settings list and in a change to an agent. */
export const CLEANUP_TITLES: Record<(typeof CLEANUP_KEYS)[number], string> = {
	conversationDays: "Delete unused conversations",
	archiveDays: "Delete archived conversations",
	ephemeralDays: "Trash ephemeral sessions after",
	runDays: "Keep sub-agent history",
	scratchDays: "Delete temp files",
	cacheMb: "Cache size limit",
	trashDays: "Empty trash after",
	idleDays: "Unused for at least",
	receivedDays: "Delete received files",
	designDays: "Delete unused designs",
};
/** How a value of each reads, with its unit, and what 0 means. */
export const cleanupValue = (k: (typeof CLEANUP_KEYS)[number], v: number): string =>
	v === 0
		? ({ conversationDays: "0 (keep forever)", archiveDays: "0 (keep forever)", ephemeralDays: "0 (never move to trash)", runDays: "0 (keep as long as the conversation)", scratchDays: "0 (keep forever)", cacheMb: "0 (no limit)", trashDays: "0 (delete immediately)", idleDays: "0 (no wait)", receivedDays: "0 (keep forever)", designDays: "0 (keep forever)" } as const)[k]
		: k === "cacheMb"
			? `${v} MB`
			: `${v} ${v === 1 ? "day" : "days"}`;
/** What each way of tidying a workspace means, in a few words. */
export const TIDY_TEXT: Record<Tidy, string> = { auto: "automatic (no confirmation; only files the agent released and nothing used for a while)", ask: "ask first (each list needs confirmation)", off: "off (workspace files are never removed)" };
/** The largest value each takes. */
export const CLEANUP_MOST: Record<(typeof CLEANUP_KEYS)[number], number> = { conversationDays: 3650, archiveDays: 3650, ephemeralDays: 3650, runDays: 3650, scratchDays: 3650, cacheMb: 1_000_000, trashDays: 365, idleDays: 3650, receivedDays: 3650, designDays: 3650 };

const ms = (n: number) => (n % 60_000 === 0 ? `${n / 60_000}m` : n % 1000 === 0 ? `${n / 1000}s` : `${n}ms`);

/**
 * The settings in pine.json that the main agent and the owner's settings page can change: what
 * an owner decides. Each has a few words that name it (`title`) and a sentence or two anybody
 * can read (`about`), addressed to nobody, since the agent and the owner both read them.
 *
 * Not here on purpose: the control API (address, port, token), secrets, the lists that have
 * tools of their own (sources, MCP servers, skills, schedules, source types, model servers,
 * agents), and what tunes pine to a model server or guards against a loop
 * (`limits.warmSlots`, `limits.slotPages`, `limits.maxDelegationDepth` and the other
 * limits that are not about how much works at once). `cleanup` is all here: what pine removes by
 * itself is the owner's to decide, for all agents here and for one agent in its own settings. Those have defaults that are right for nearly everybody, and are
 * changed in pine.json by hand (docs/references/configuration.md).
 */
export const SETTINGS: Record<string, Setting> = {
	"defaults.model": { title: "Model", about: "The default AI model for all agents, unless an agent picks its own.", kind: "model", now: (c) => String(c.defaults.model ?? "none"), live: true },
	"defaults.thinking": { title: "Reasoning", about: "How much time an AI model spends thinking before answering, unless an agent sets its own. Higher levels can give better answers but take longer. Models that don't support reasoning ignore this.", kind: { one: THINKING }, now: (c) => c.defaults.thinking, live: true },
	"defaults.mode": {
		title: "Mode",
		about: "How much freedom agents get by default when they don't have their own mode.\nauto: no sandbox (safety box), so agents can reach your whole computer account and the internet, asking only before risky actions.\nsafe: inside a sandbox, limited to the agent's own folders.\nmanual: inside a sandbox like safe, and asks for your approval before every action.\nbypass: no sandbox like auto, and never asks for approval.\nplan: read-only mode where the agent makes plans without changing anything.\nIf you leave this unset, all agents use auto in your conversations. Runs triggered by untrusted events always use safe.",
		kind: { one: [...MODES] },
		now: (c) => c.defaults.mode ?? `not set (${DEFAULT_MODE} for all agents)`,
		live: true,
		wider: (v) => (v === "bypass" ? "in bypass mode, agents never ask for approval and can reach your whole computer account and the internet" : v === "auto" ? "agents without their own mode will work without a sandbox, so their file and shell tools can reach your whole computer account and the internet" : undefined),
	},
	"defaults.judge": { title: "Judge of goal mode", about: "In goal mode (/goal), this AI model checks after each round whether the goal is finished. If not set, uses the agent's own model.", kind: "model", now: (c) => c.defaults.judge ?? "not set (the agent's own model)", live: true },
	"defaults.checker": { title: "Check of a swarm's answer", about: "In a swarm (/swarm), a fresh helper checks the final answer before finishing. Picking a different AI model here helps catch mistakes the main agent missed. If not set, uses the agent's own model.", kind: "model", now: (c) => c.defaults.checker ?? "not set (the agent's own model)", live: true },
	"defaults.introduce": { title: "Agents introduce themselves", about: "When on, each agent introduces itself once in its very first reply to you. When off, agents skip the introduction and answer directly.", kind: "boolean", now: (c) => String(c.defaults.introduce), live: true },
	"defaults.replySuggestions": { title: "Ghost reply suggestions", about: "When on (the default), agents suggest a short follow-up reply at the end of their answer with no extra turn, shown as Tab-acceptable ghost text in the composer.", kind: "boolean", now: (c) => String(c.defaults.replySuggestions), live: true },
	"defaults.chatTitles": { title: "Name chats by what they are about", about: "When on (the default), a chat you did not name gets a short title that sums up what it is about, instead of your first message. The chat's own AI model writes it from your messages, which is one small extra request per chat, and the title then stays. When off, your first message is the title.", kind: "boolean", now: (c) => String(c.defaults.chatTitles), live: true },
	"defaults.titleModel": { title: "Model for chat titles", about: "The AI model that writes chat titles. A small or local one is enough. If not set, uses the chat's own model.", kind: "model", now: (c) => c.defaults.titleModel ?? "not set (the chat's own model)", live: true },
	"defaults.browser": {
		title: "Browser",
		about: "Which web browser agents use in your conversations.\npine: Pine's built-in browser, separate from your personal logins and blocked from your local network.\nchrome: your own Chrome, Brave, or Edge browser when running with Pine's extension, using a tab group with your logins. Links you click in the app's conversations then open in your own browser too. You can also ask an agent to switch browsers mid-conversation.",
		kind: { one: ["pine", "chrome"] },
		now: (c) => c.defaults.browser ?? "pine",
		live: true,
		wider: (v) => (v === "chrome" ? "agents will browse in your own browser, logged in as you on your websites, and without the safety guard that keeps Pine's built-in browser off your local network" : undefined),
	},
	"defaults.closeBrowserTabs": { title: "Close tabs agents opened", about: "When on (the default), agents close the tabs they opened in your own Chrome, Brave, or Edge when a task is done, and Pine closes what is left 2 hours after the conversation went idle. When off, they stay until you close them. Your own tabs are never closed. Conversations already using your browser follow a change the next time they start it.", kind: "boolean", now: (c) => String(c.defaults.closeBrowserTabs), live: true },
	"defaults.search": {
		title: "Web search",
		about: "The default search engine agents use on the web (an agent can still pick another for a single search).\nbrave: Brave's full web index; needs an API key (add one in Settings or with sign_in brave).\nkeenable: built for AI agents and great for questions, allows up to 1,000 searches an hour without a key.\nduckduckgo: needs no key and returns short snippets.\nNot set: uses Brave if you added a key, otherwise Keenable if you added a key, otherwise DuckDuckGo.",
		kind: { one: ["brave", "keenable", "duckduckgo"] },
		now: (c) => c.defaults.search ?? `not set (${c.search.brave ? "brave" : c.search.keenable ? "keenable" : "duckduckgo"})`,
		live: true,
	},
	"defaults.standardSkills": {
		title: "Load standard skills",
		about: "When on, agents also load read-only skills from ~/.agents/skills (shared across coding tools) and from .agents/skills and .claude/skills inside an opened project folder. Off by default; each agent can override this.",
		kind: "boolean",
		now: (c) => String(c.defaults.standardSkills),
		live: true,
	},
	"defaults.subagentWait": {
		title: "Wait for sub-agents",
		about: "Whether an agent pauses to wait for helper sub-agents it starts, unless the agent sets its own rule.\nagent: the agent decides each time.\nalways: always waits until the helpers finish and return their answers.\nnever: keeps going right away and receives their answers together later as one message (still waits for task batches, git worktrees, swarms, and goals, where results are needed before moving on).",
		kind: { one: SUBAGENT_WAITS },
		labels: { agent: "Agent decides", always: "Always wait", never: "Never wait" },
		now: (c) => c.defaults.subagentWait,
		live: true,
	},
	"defaults.bashTimeoutSec": { title: "Longest shell command", about: "Maximum seconds a shell command can run before Pine stops it (900 seconds is 15 minutes). Background commands aren't affected by this limit.", kind: { from: 5, to: 86_400 }, now: (c) => String(c.defaults.bashTimeoutSec), live: false },
	"defaults.taskTimeoutSec": { title: "Idle task timeout", about: "Maximum seconds a task can sit with no activity (no streaming, tool calls, or turn progress) before Pine stops it (7200 seconds is 2 hours). Active tasks keep running as long as they make progress; waiting for sub-agents or approvals doesn't count. Set to 0 to turn off.", kind: { from: 0, to: 604_800 }, now: (c) => String(c.defaults.taskTimeoutSec), live: false },
	"limits.maxConcurrentRuns": { title: "Agents at work at once", about: "Maximum agents and sub-agents that can actively work at the same time across all conversations; extra ones wait in line. An agent paused while waiting for helpers, another agent, or your approval doesn't count. If you use a local AI model, match this to how many requests your server can handle at once, since higher numbers just slow everyone down.", kind: { from: 1, to: RUN_LIMITS.maxConcurrentRuns }, now: (c) => String(c.limits.maxConcurrentRuns), live: true },
	"limits.maxSubagents": { title: "Sub-agents at a time", about: "Maximum helper sub-agents one conversation can run at the same time, unless an agent sets its own limit. Extra tasks wait for a free slot, and active helpers also count toward the overall concurrent-agents limit.", kind: { from: 1, to: RUN_LIMITS.maxSubagents }, now: (c) => String(c.limits.maxSubagents), live: true },
	"limits.maxPoolTasks": { title: "Largest batch of sub-agent tasks", about: "Maximum tasks an agent can put into a single batch when splitting up a big job (like checking many files). Sub-agents work through the batch a few tasks at a time.", kind: { from: 1, to: RUN_LIMITS.maxPoolTasks }, now: (c) => String(c.limits.maxPoolTasks), live: true },
	"limits.maxDownloadMb": { title: "Largest download", about: "Maximum file size an agent is allowed to download, in megabytes.", kind: { from: 1, to: 100_000 }, now: (c) => String(c.limits.maxDownloadMb), live: true },
	"cleanup.conversationDays": { title: CLEANUP_TITLES.conversationDays, about: "How many days an inactive conversation stays before Pine deletes it. Main conversations, plus any that are pinned, in a zone, open in a tab, subscribed to a source, or scheduled, are never deleted automatically. Set to 0 to keep conversations forever. Each agent can override this.", kind: { from: 0, to: CLEANUP_MOST.conversationDays }, now: (c) => String(c.cleanup.conversationDays), live: true },
	"cleanup.archiveDays": { title: CLEANUP_TITLES.archiveDays, about: "How many days a conversation stays in the Archive zone before Pine deletes it automatically. Set to 0 to keep archived conversations forever. Each agent can override this.", kind: { from: 0, to: CLEANUP_MOST.archiveDays }, now: (c) => String(c.cleanup.archiveDays), live: true },
	"cleanup.ephemeralDays": { title: CLEANUP_TITLES.ephemeralDays, about: "How many days finished ephemeral sessions (_t... one-off runs from fresh event subscriptions, schedules, or routes) stay before moving to Pine's trash. They wait in trash until Empty trash after expires, and can be inspected or put back in Settings > Storage until then. Set to 0 to leave them until the event log expires. Each agent can override this.", kind: { from: 0, to: CLEANUP_MOST.ephemeralDays }, now: (c) => String(c.cleanup.ephemeralDays), live: true },
	"cleanup.runDays": { title: CLEANUP_TITLES.runDays, about: "How many days to keep the step-by-step log of a finished sub-agent or delegated task. The final answer always stays in your conversation. Set to 0 to keep the log for as long as the conversation exists. Each agent can override this.", kind: { from: 0, to: CLEANUP_MOST.runDays }, now: (c) => String(c.cleanup.runDays), live: true },
	"cleanup.scratchDays": { title: CLEANUP_TITLES.scratchDays, about: "How many days after a file in an agent's temporary folder was last changed before Pine deletes it. Output files from background commands that are still running are kept. Set to 0 to keep temporary files forever. Each agent can override this.", kind: { from: 0, to: CLEANUP_MOST.scratchDays }, now: (c) => String(c.cleanup.scratchDays), live: true },
	"cleanup.cacheMb": { title: CLEANUP_TITLES.cacheMb, about: "Maximum megabytes of downloaded package caches (saved downloads for tools like npm or pip) each agent can store. Once it passes this limit, Pine deletes the oldest cache files first, and tools will download them again if needed. Set to 0 for no limit. Each agent can override this.", kind: { from: 0, to: CLEANUP_MOST.cacheMb }, now: (c) => String(c.cleanup.cacheMb), live: true },
	"cleanup.trashDays": { title: CLEANUP_TITLES.trashDays, about: "How many days tidied workspace files and trashed ephemeral sessions sit in Pine's trash (~/.pine/trash/<agent>) before being permanently deleted. You can still inspect or put them back in Settings > Storage until then. Set to 0 to delete them right away without keeping them in trash. Each agent can override this.", kind: { from: 0, to: CLEANUP_MOST.trashDays }, now: (c) => String(c.cleanup.trashDays), live: true },
	"cleanup.tidy": {
		title: "Workspace tidying",
		about: "How Pine cleans up old files in an agent's workspace. Each agent can override this.\nauto: cleans up without asking, moving only files the agent marked as unneeded and nothing has used recently into the trash.\nask: asks for your approval before removing each list of files.\noff: never removes files from the workspace automatically.",
		kind: { one: TIDY },
		labels: { auto: "Automatic", ask: "Ask first", off: "Off" },
		now: (c) => c.cleanup.tidy,
		live: true,
	},
	"cleanup.idleDays": { title: CLEANUP_TITLES.idleDays, about: "With automatic tidying on, how many days a marked file must sit unused before Pine can remove it. A file counts as used when it changes, when a program opens it (if your computer tracks that), or when the agent mentions it. Set to 0 for no waiting period. Each agent can override this.", kind: { from: 0, to: CLEANUP_MOST.idleDays }, now: (c) => String(c.cleanup.idleDays), live: true },
	"cleanup.reviewDays": { title: "Workspace review interval", about: "How many days between automatic workspace cleanups, where the main agent checks each agent's workspace with that agent and clears out unneeded files. If Pine was off when a review was due, it runs on the next startup. Set to 0 to turn automatic reviews off (you can still ask the main agent to run one manually).", kind: { from: 0, to: 3650 }, now: (c) => String(c.cleanup.reviewDays), live: true },
	"cleanup.receivedDays": { title: CLEANUP_TITLES.receivedDays, about: "How many days to keep incoming files from event sources, like email attachments, Telegram photos, and uploads. Set to 0 to keep them forever. Each agent can override this.", kind: { from: 0, to: CLEANUP_MOST.receivedDays }, now: (c) => String(c.cleanup.receivedDays), live: true },
	"cleanup.designDays": { title: CLEANUP_TITLES.designDays, about: "How many days an untouched design workspace in an agent's designs folder (agents/<agent>/designs) stays before Pine removes it automatically. Set to 0 to keep designs forever. Each agent can override this.", kind: { from: 0, to: CLEANUP_MOST.designDays }, now: (c) => String(c.cleanup.designDays), live: true },
	"cleanup.worktreeDays": { title: "Clean up abandoned worktrees", about: "How many days to keep an abandoned git worktree (a separate working folder made for a conversation that was deleted while it still had unmerged changes). After this many days, Pine saves any uncommitted changes to its branch, keeps the branch, and removes the folder. Worktrees that are already merged are cleaned up on the next sweep anyway. Set to 0 to leave abandoned worktrees until you remove them manually.", kind: { from: 0, to: 3650 }, now: (c) => String(c.cleanup.worktreeDays), live: true },
	"cleanup.eventDays": { title: "Keep event log", about: "How many days of activity events to keep. Older events are deleted automatically, along with old pictures returned by tools and backup copies of reset conversations.", kind: { from: 1, to: 3650 }, now: (c) => String(c.cleanup.eventDays), live: true },
	"cleanup.logMb": { title: "Log file size limit", about: "Maximum size of Pine's log file, in megabytes. When the log gets bigger than this, Pine deletes the older half to make room.", kind: { from: 1, to: 10_000 }, now: (c) => String(c.cleanup.logMb), live: true },
	"cleanup.artifactsMb": { title: "Staged artifacts size limit", about: "Maximum megabytes of staged conversation, board, and remote-share artifacts Pine keeps on disk. When this limit is reached, Pine evicts the least-recently-used blobs first.", kind: { from: 1, to: 1_000_000 }, now: (c) => String(c.cleanup.artifactsMb), live: true },
	"security.askAccess": { title: "Ask when an agent needs more", about: "When on, if a sandboxed agent hits a blocked file, folder, or the internet, Pine automatically pops up a permission prompt so you can allow it for this conversation. When off, Pine blocks the action silently without popping up a prompt, so the agent has to ask you directly instead.", kind: "boolean", now: (c) => String(c.security.askAccess), live: true },
	"security.approvalTimeout": { title: "How long an approval waits", about: "How long an approval prompt waits for your answer (for example, 5m) before automatically saying no. Normal questions an agent asks you in chat don't time out; you answer those with a reply whenever you're ready.", kind: "duration", now: (c) => ms(c.security.approvalTimeoutMs), live: false },
	"security.unattendedApproval": {
		title: "Unattended background approvals",
		about: "What happens when a background event run hits an action that needs your approval.\ndeny: fail fast and log an approval/blocked event so the conversation never stalls waiting for a prompt.\nask: open a normal approval prompt and wait up to security.approvalTimeout.",
		kind: { one: [...UNATTENDED_APPROVALS] },
		now: (c) => c.security.unattendedApproval,
		live: true,
	},
	"ui.theme": {
		title: "Theme",
		about: "Color theme for the Pine app, using any VS Code theme file in Pine's themes folder (for example, one-dark-pro for one-dark-pro.json). Drop any VS Code theme file into that folder to use it.",
		kind: "theme",
		now: (c) => c.ui.theme ?? DEFAULT_THEME,
		live: true,
	},
	"ui.view": {
		title: "Views",
		about: "Which visual view opens in Pine's Views tab: overview (built-in grid of active and recent sessions with live previews and completion status), agents (built-in agent operations and topology view), or a custom script in Pine's views folder (for example, office or workshop). You can also switch views at the top of the tab. Set to off to hide Views. If not set, Pine uses overview.",
		kind: "view",
		now: (c) => c.ui.view ?? `not set (${viewInForce(undefined, listViews(c.home)) ?? "no view"})`,
		live: true,
	},
	"ui.toolCalls": {
		title: "Tool calls while an agent works",
		about: "How much tool activity you see while an agent is working (in the Pine app, terminal, and web client). Once the turn finishes, all tool calls fold into one summary line.\ncompact: shows only the single summary line.\nstandard: shows the summary line plus the last six tool calls.\nextended: shows the summary line plus every tool call.",
		kind: { one: TOOL_CALLS },
		now: (c) => c.ui.toolCalls,
		live: true,
	},
	"ui.messageTimes": {
		title: "Date and time on messages",
		about: "When on, the Pine app shows the date and time under every message in a conversation. When off (the default), they are in the message's menu.",
		kind: "boolean",
		now: (c) => String(c.ui.messageTimes),
		live: true,
	},
	"ui.phoneAlerts": {
		title: "Phone notifications",
		about: "What Pine sends to your phones as notifications.\nall: also finished answers and the progress of running work.\nimportant: only permission requests, questions, and errors.",
		kind: { one: PHONE_ALERTS },
		labels: { all: "Everything", important: "Only what needs you" },
		now: (c) => c.ui.phoneAlerts,
		live: true,
	},
	"providers.hidden": {
		title: "Hidden model providers",
		about: "Model providers kept out of model pickers, /model, pine model list, and the models tool, even when signed in or set via an environment variable. Comma-separated provider ids (for example openrouter), or none.",
		kind: "providers",
		now: (c) => (c.providers.hidden.length ? c.providers.hidden.join(", ") : "none"),
		live: true,
	},
	"providers.hiddenModels": {
		title: "Hidden models",
		about: "Individual models kept out of model pickers, /model, pine model list, and the models tool. Comma-separated provider/model ids (for example acp-cursor/gpt-5.4), or none. In-use models stay visible and flagged.",
		kind: "models",
		now: (c) => (c.providers.hiddenModels.length ? c.providers.hiddenModels.join(", ") : "none"),
		live: true,
	},
};

const kindText = (k: Setting["kind"]) => (k === "model" ? "a model, as provider/model" : k === "theme" ? "the name of a theme in the themes folder" : k === "view" ? "the name of a view in the views folder, or off" : k === "boolean" ? "true or false" : k === "duration" ? "a time such as 90s or 5m" : k === "providers" ? 'comma-separated provider ids (for example openrouter), or "none"' : k === "models" ? 'comma-separated models as provider/model (for example acp-cursor/gpt-5.4), or "none"' : "one" in k ? k.one.join(", ") : `a number from ${k.from} to ${k.to}`);

/** The settings as a list for the agent: name, what is in force, what it is. */
export function settingsText(cfg: PineConfig): string {
	return Object.entries(SETTINGS)
		.map(([key, s]) => `${key} = ${s.now(cfg)}\n    ${s.title}. ${s.about.replaceAll("\n", "\n    ")} Value: ${kindText(s.kind)}.${s.live ? "" : " A change holds from the next start of pine."}`)
		.join("\n");
}

/** Check a value for a setting. "default" (or nothing) means: take the entry out, so that pine's default holds. */
export function checkSetting(cfg: PineConfig, key: string, given: unknown, models: string[]): { key: string; setting: Setting; value: unknown; text: string; wider?: string } {
	const setting = Object.hasOwn(SETTINGS, key) ? SETTINGS[key] : undefined;
	if (!setting) throw new Error(`there is no setting "${key}" that you can change. The settings tool lists them: ${Object.keys(SETTINGS).join(", ")}. What an agent has (sources, MCP servers, skills, schedules) and the agents themselves are changed with their own tools.`);
	const raw = typeof given === "string" ? given.trim() : given;
	if (raw === undefined || raw === null || raw === "" || raw === "default") {
		// Removing an explicit sandbox or plan setting restores the unsandboxed default.
		const mode = key === "defaults.mode" ? cfg.defaults.mode : undefined;
		const wider = mode && (mode === "plan" || !unsandboxed(mode)) ? setting.wider?.(DEFAULT_MODE) : undefined;
		return { key, setting, value: undefined, text: "pine's default", wider };
	}
	const k = setting.kind;
	let value: unknown;
	if (k === "model") {
		if (!models.includes(String(raw))) throw new Error(`there is no model "${raw}". Models: ${models.slice(0, 40).join(", ")}`);
		value = String(raw);
	} else if (k === "theme") {
		const themes = listThemes(cfg.home);
		const t = themes.find((x) => x.id === String(raw));
		if (!t) throw new Error(`there is no theme "${raw}". Themes: ${themes.filter((x) => !("problem" in x)).map((x) => x.id).join(", ")}`);
		if ("problem" in t) throw new Error(`the theme "${raw}" cannot be drawn: ${t.problem}`);
		value = t.id;
	} else if (k === "view") {
		const views = listViews(cfg.home);
		if (String(raw) === "off") value = "off";
		else {
			const v = views.find((x) => x.id === String(raw));
			if (!v) throw new Error(`there is no view "${raw}". Views: ${[...views.filter((x) => !("problem" in x)).map((x) => x.id), "off"].join(", ")}`);
			if ("problem" in v) throw new Error(`the view "${raw}" cannot be used: ${v.problem}`);
			value = v.id;
		}
	} else if (k === "boolean") {
		if (raw !== true && raw !== false && raw !== "true" && raw !== "false") throw new Error(`${key} is true or false`);
		value = raw === true || raw === "true";
	} else if (k === "duration") {
		let n = Number.NaN;
		try {
			n = parseDuration(String(raw));
		} catch {
			// said below
		}
		if (!Number.isFinite(n) || n < 1000) throw new Error(`${key} is a time of at least a second, for example 90s or 5m`);
		value = String(raw);
	} else if (k === "providers") {
		const items = Array.isArray(raw)
			? raw.map((x) => String(x ?? "").trim()).filter(Boolean)
			: typeof raw === "string"
				? raw.split(",").map((x) => x.trim()).filter(Boolean)
				: null;
		if (!items) throw new Error(`${key} is a list of provider ids (for example "openrouter"), or "none"`);
		if (!items.length || (items.length === 1 && items[0].toLowerCase() === "none")) return { key, setting, value: undefined, text: "none" };
		for (const id of items) if (!SERVER_KEY.test(id)) throw new Error(`"${id}" is not a valid provider id (letters, digits, ., _ and -)`);
		const list = [...new Set(items)].sort();
		return { key, setting, value: list, text: list.join(", ") };
	} else if (k === "models") {
		const items = Array.isArray(raw)
			? raw.map((x) => String(x ?? "").trim()).filter(Boolean)
			: typeof raw === "string"
				? raw.split(",").map((x) => x.trim()).filter(Boolean)
				: null;
		if (!items) throw new Error(`${key} is a list of models as provider/model (for example "acp-cursor/gpt-5.4"), or "none"`);
		if (!items.length || (items.length === 1 && items[0].toLowerCase() === "none")) return { key, setting, value: undefined, text: "none" };
		for (const id of items) if (!MODEL_KEY.test(id)) throw new Error(`"${id}" is not a model as provider/model`);
		const list = [...new Set(items)].sort();
		return { key, setting, value: list, text: list.join(", ") };
	} else if ("one" in k) {
		if (!k.one.includes(String(raw))) throw new Error(`${key} is one of: ${k.one.join(", ")}`);
		value = String(raw);
	} else {
		const n = typeof raw === "string" ? Number(raw) : raw;
		if (typeof n !== "number" || !Number.isInteger(n) || n < k.from || n > k.to) throw new Error(`${key} is a whole number from ${k.from} to ${k.to}`);
		value = n;
	}
	return { key, setting, value, text: String(value), wider: setting.wider?.(value) };
}

/**
 * Write a checked setting into pine.json and take it over. The file is read back through the
 * loader; if the configuration does not load, the file is as it was.
 */
export function applySetting(cfg: PineConfig, checked: { key: string; setting: Setting; value: unknown }): void {
	const file = path.join(cfg.home, "pine.json");
	const before = fs.readFileSync(file, "utf8");
	const [section, name] = checked.key.split(".");
	let fresh: PineConfig;
	try {
		editJson(file, (raw) => {
			raw[section] = typeof raw[section] === "object" && raw[section] ? raw[section] : {};
			if (checked.value === undefined) {
				delete raw[section][name];
				if (!Object.keys(raw[section]).length) delete raw[section];
			} else raw[section][name] = checked.value;
		});
		fresh = loadConfig(cfg.home);
	} catch (e) {
		fs.writeFileSync(file, before);
		throw new Error(`not changed: ${errText(e)}`);
	}
	if (!checked.setting.live) return;
	// A live change must not pick up timeout changes saved for the next restart.
	const { mode, bashTimeoutSec, taskTimeoutSec } = cfg.defaults;
	Object.assign(cfg.defaults, fresh.defaults, { bashTimeoutSec, taskTimeoutSec, mode: checked.key === "defaults.mode" ? fresh.defaults.mode : mode });
	Object.assign(cfg.limits, fresh.limits);
	Object.assign(cfg.cleanup, fresh.cleanup);
	Object.assign(cfg.ui, fresh.ui);
	cfg.providers = fresh.providers;
	// What a question to the owner waits is read once at the start: it keeps its value until then.
	Object.assign(cfg.security, { ...fresh.security, approvalTimeoutMs: cfg.security.approvalTimeoutMs });
	// What an agent takes from the defaults when it does not say.
	if (checked.key === "defaults.thinking") for (const a of Object.values(cfg.agents)) a.thinking = fresh.agents[a.id]?.thinking ?? a.thinking;
	if (checked.key === "defaults.subagentWait") for (const a of Object.values(cfg.agents)) a.subagents.wait = fresh.agents[a.id]?.subagents.wait ?? a.subagents.wait;
	if (checked.key === "defaults.standardSkills") for (const a of Object.values(cfg.agents)) Object.assign(a, { standardSkills: fresh.agents[a.id]?.standardSkills ?? a.standardSkills, ownStandardSkills: fresh.agents[a.id]?.ownStandardSkills });
	if (checked.key === "limits.maxSubagents") for (const a of Object.values(cfg.agents)) a.subagents.maxParallel = fresh.agents[a.id]?.subagents.maxParallel ?? a.subagents.maxParallel;
	if (checked.key === "defaults.mode") for (const a of Object.values(cfg.agents)) {
		const next = fresh.agents[a.id];
		if (!next) continue;
		// A temporary mode set with `pine mode` lasts until restart.
		if ((a.mode === "plan" || a.mode === "bypass") && a.mode !== (next.ownMode ?? mode ?? DEFAULT_MODE)) continue;
		Object.assign(a, { mode: next.mode, level: next.level, modeSet: next.modeSet });
	}
}

/** Hide or unhide one model provider in `pine.json` (`providers.hidden`). Survives sign-out and re-sign-in. */
export function setProviderHidden(cfg: PineConfig, provider: string, hidden: boolean): string[] {
	const id = provider.trim();
	if (!SERVER_KEY.test(id)) throw new Error(`"${provider}" is not a valid provider id`);
	const next = hidden ? [...new Set([...cfg.providers.hidden, id])].sort() : cfg.providers.hidden.filter((x) => x !== id);
	applySetting(cfg, checkSetting(cfg, "providers.hidden", next, []));
	return cfg.providers.hidden;
}

/** Hide or unhide one model in `pine.json` (`providers.hiddenModels`). Survives sign-out and re-sign-in. */
export function setModelHidden(cfg: PineConfig, model: string, hidden: boolean): string[] {
	const id = model.trim();
	if (!MODEL_KEY.test(id)) throw new Error(`"${model}" is not a model as provider/model`);
	const next = hidden ? [...new Set([...cfg.providers.hiddenModels, id])].sort() : cfg.providers.hiddenModels.filter((x) => x !== id);
	applySetting(cfg, checkSetting(cfg, "providers.hiddenModels", next, []));
	return cfg.providers.hiddenModels;
}

/**
 * A model's own number of runs at a time (`limits.models`), checked: the server is one there is, by the name its
 * models carry before the "/", the model is one that server has, and the number is one that can be. No number takes
 * the limit off again, and the model is back in the queue for all.
 */
export function checkModelLimit(known: readonly string[], name: unknown, model: unknown, limit: unknown): { name: string; model: string; limit?: number } {
	const server = String(name ?? "").trim();
	if (!SERVER_KEY.test(server) || !known.some((m) => m === server || m.startsWith(`${server}/`))) throw new Error(`there is no model server or provider "${server}". The names are what stands before the "/" of a model: ${[...new Set(known.map((m) => m.split("/")[0]))].slice(0, 30).join(", ") || "none yet"}`);
	// By the id the server gives it, and only one the server has.
	const id = String(model ?? "").trim();
	if ((!MODEL_KEY.test(`${server}/${id}`) || !known.includes(`${server}/${id}`))) throw new Error(`"${server}" has no model "${id}". Its models: ${known.filter((m) => m.startsWith(`${server}/`)).map((m) => m.slice(server.length + 1)).slice(0, 30).join(", ") || "none"}`);
	const of = { name: server, model: id };
	if (limit === undefined || limit === null || limit === "") return of;
	const n = Number(limit);
	if (!modelLimit(n)) throw new Error(`the number of runs at a time is a whole number from 1 to ${MAX_MODEL_RUNS}, or nothing for pine's own limit (limits.maxConcurrentRuns)`);
	return { ...of, limit: n };
}

/** Write a model's checked limit into pine.json and take it over. If the configuration does not load, the file is as it was. */
export function applyModelLimit(cfg: PineConfig, checked: { name: string; model: string; limit?: number }): void {
	const file = path.join(cfg.home, "pine.json");
	const before = fs.readFileSync(file, "utf8");
	const key = `${checked.name}/${checked.model}`;
	let fresh: PineConfig;
	try {
		editJson(file, (raw) => {
			raw.limits = typeof raw.limits === "object" && raw.limits ? raw.limits : {};
			const all: Record<string, unknown> = typeof raw.limits.models === "object" && raw.limits.models && !Array.isArray(raw.limits.models) ? raw.limits.models : {};
			if (checked.limit === undefined) delete all[key];
			else all[key] = checked.limit;
			if (Object.keys(all).length) raw.limits.models = all;
			else delete raw.limits.models;
		});
		fresh = loadConfig(cfg.home);
	} catch (e) {
		fs.writeFileSync(file, before);
		throw new Error(`not changed: ${errText(e)}`);
	}
	cfg.limits.models = fresh.limits.models;
}

/**
 * When the default model can answer and the main agent still carries a broken per-agent override
 * of its own, clear that override so main inherits the working default instead of leaving model
 * notices and Onboarding stuck. A working per-agent override on main is preserved.
 */
export function clearBrokenMainModel(cfg: PineConfig, manager: AgentManager, known: Set<string>, claude = onPath("claude")): boolean {
	if (manager.modelProblem(cfg.defaults.model, known, claude)) return false;
	const main = cfg.agents[mainAgentId(cfg)];
	if (!main?.model || !manager.modelProblem(main.model, known, claude)) return false;
	applyAgentChange(cfg, main, checkAgentChange(cfg, main, { model: "default" }, []));
	return true;
}

/**
 * When the model the agents run on by default cannot answer and one can now, the default becomes
 * one that answers: pi's choice for the provider just signed in to (or the model server just
 * added), else for any. So a sign-in is all it takes to bring the agents to life. A default that
 * answers is the owner's choice and stays (while a broken per-agent override on main is cleared
 * so main inherits that working default). Returns the model chosen, if one was.
 */
export async function settleModel(cfg: PineConfig, manager: AgentManager, log: Logger, provider?: string): Promise<string | undefined> {
	try {
		const available = await manager.availableModels();
		const allAvailable = new Set(await manager.availableModels({ includeHidden: true }));
		const claude = onPath("claude");
		if (!manager.modelProblem(cfg.defaults.model, allAvailable, claude)) {
			if (!clearBrokenMainModel(cfg, manager, allAvailable, claude)) return undefined;
			await manager.refreshSessions();
			manager.settingChanged("defaults.model");
			log.info(`${mainAgentId(cfg)} now uses the default model (${cfg.defaults.model}): its own model could not answer`);
			return undefined;
		}
		// A model a paired computer shares sends the conversation to that computer: only the owner chooses one.
		const usable = available.filter((m) => !m.startsWith(PEER_PREFIX) && !manager.modelProblem(m, allAvailable, claude));
		const choices = await piDefaults();
		const chosen = suggestModel(usable, choices, provider) ?? suggestModel(usable, choices);
		if (!chosen) return undefined;
		applySetting(cfg, checkSetting(cfg, "defaults.model", chosen, available));
		clearBrokenMainModel(cfg, manager, allAvailable, claude);
		await manager.refreshSessions();
		manager.settingChanged("defaults.model");
		log.info(`agents now run on ${chosen} by default: the model before could not answer`);
		return chosen;
	} catch (e) {
		log.warn(`could not choose a model that answers: ${errText(e)}`);
		return undefined;
	}
}

// ---- models of the owner's own servers: added, set up, removed one by one ------------------------
// One road for the main agent's tools and the control API: a plan is checked and says in words what
// it does, before anybody is asked; `apply` writes it. models.json is pi's file: after a change pi
// reads it again, and a model that pi then does not have puts the file back as it was.

/** "server/id" as its two parts. */
export function splitModelRef(ref: unknown): { name: string; id: string } {
	const text = String(ref ?? "").trim();
	const at = text.indexOf("/");
	if (at < 1 || at === text.length - 1) throw new Error(`give the model as server/model, as the models list names it (for example studio/qwen3-coder), not "${text}"`);
	return { name: text.slice(0, at), id: text.slice(at + 1) };
}

async function rewriteModels(cfg: PineConfig, manager: AgentManager, write: () => void, expect?: string): Promise<void> {
	const file = path.join(cfg.home, "models.json");
	// A home that only signs in to providers may have no models.json until a model is added to one.
	const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
	write();
	await manager.reloadModels();
	if (expect && !(await manager.availableModels({ includeHidden: true })).includes(expect)) {
		if (before === undefined) fs.rmSync(file, { force: true });
		else fs.writeFileSync(file, before, { mode: 0o600 });
		await manager.reloadModels();
		throw new Error(`not changed: pine did not find ${expect} in models.json afterwards, so the file is as it was. pine check and pine's log say why`);
	}
}

export interface ModelPlan {
	/** The model, as "server/id". */
	ref: string;
	/** What happens, in words, for the owner's question. */
	lines: string[];
	apply: () => Promise<void>;
}

/**
 * A model that a server of the owner's own serves and pine does not have yet. The server is asked; nothing is written.
 * For a provider pine signs in to, a model it serves that came after pine's model list: `planProviderModelAdd`.
 */
export async function planModelAdd(cfg: PineConfig, manager: AgentManager, ref: unknown, context?: number, like?: unknown): Promise<ModelPlan> {
	await manager.ensureModelsFresh();
	const { name, id } = splitModelRef(ref);
	checkContext(context);
	if (!isModelServer(cfg.home, name) && manager.models.getProvider(name)) return planProviderModelAdd(cfg, manager, name, id, context, like);
	if (like !== undefined && like !== null && like !== "") throw new Error(`"like" is for a provider pine signs in to; "${name}" is a model server of your owner's own, which pine asks what its model is`);
	const key = serverKey(cfg.home, name);
	const server = listModelServers(cfg.home).find((s) => s.name === name)!;
	if (server.models.some((m) => m.id === id)) throw new Error(`"${name}/${id}" is there already. To change how it is set up: configure_model`);
	const look = await lookAt(server, key);
	if (look.locked) throw new Error(`the model server "${name}" did not accept the key pine has for it. Nothing was added. Your owner removes the server and adds it again with the right key`);
	const model = look.models.find((m) => m.id === id);
	if (!model) throw new Error(`"${name}" serves no model "${id}". It serves: ${look.models.map((m) => m.id).join(", ")}. A model the server does not list is set up on the server first (loaded, or given a name with --alias)`);
	const size = context ?? model.contextWindow;
	if (!size) throw new Error(`the server does not say how much context ${id} gets. Give it as "context": the number of tokens one request may use, as your owner says (what the server was started with); never a guess`);
	const full = `${name}/${id}`;
	return {
		ref: full,
		lines: [`add the model ${full} of the model server "${name}" at ${server.baseUrl}`, `${size} tokens of context, ${model.images ? "text and pictures" : "text only"}${model.reasoning ? ", reasons" : ""}`],
		apply: () => rewriteModels(cfg, manager, () => addServerModel(cfg.home, name, model, context), full),
	};
}

/**
 * A model that a provider pine signs in to serves and pine's model list (pi's, as pine came with it)
 * does not have yet. It uses the sign-in pine has for that provider, so nothing is signed in twice.
 * Where requests go and how they are written is copied from a model pi has for that provider (`like`,
 * else the one whose name is most like it): the provider's key goes nowhere pi does not send it
 * already. The context is the owner's word: the provider is not asked, since how its list says it
 * differs from provider to provider. Nothing is written.
 */
async function planProviderModelAdd(cfg: PineConfig, manager: AgentManager, name: string, id: string, context: number | undefined, like: unknown): Promise<ModelPlan> {
	const full = `${name}/${id}`;
	if (!isModelId(id)) throw new Error(`"${id}" is not a model's name: letters, digits and . _ : @ / + = , ( ) [ ] - only, as the provider writes it`);
	const added = new Set(addedModels(cfg.home, name));
	const all = manager.models.getModels(name);
	if (all.some((m) => m.id === id)) throw new Error(added.has(id) ? `"${full}" is there already. To change how it is set up: configure_model` : `"${full}" came with pine already: choose it with /model ${full} or update_agent`);
	const own = all.filter((m) => !added.has(m.id));
	if (!own.length) throw new Error(`pine has no model of "${name}" to set a new one up like, so it cannot add one there. A server that speaks OpenAI's API is added with add_model_server`);
	if (!(await manager.availableModels({ includeHidden: true })).some((r) => r.startsWith(`${name}/`))) throw new Error(`pine is not signed in to "${name}". Your owner signs in first (sign_in, Settings > Models, or pine login ${name}); then the model can be added with that sign-in`);
	if (context === undefined) throw new Error(`give "context": the tokens of context ${name} gives ${id}, as the provider's page for the model says or your owner tells you; never a guess`);
	let base = own[0];
	if (like !== undefined && like !== null && like !== "") {
		const l = splitModelRef(like);
		const found = l.name === name ? own.find((m) => m.id === l.id) : undefined;
		if (!found) throw new Error(`"like" is a model that came with pine for ${name}, as ${name}/<model>. Those are: ${own.map((m) => m.id).slice(0, 60).join(", ")}`);
		base = found;
	} else {
		// The one whose name begins most like the new one's: hy4-flash is set up like hy4-flash-free.
		const shared = (a: string) => {
			let n = 0;
			while (n < a.length && n < id.length && a[n] === id[n]) n++;
			return n;
		};
		for (const m of own) if (shared(m.id) > shared(base.id)) base = m;
	}
	const copy = (v: unknown) => (v && typeof v === "object" ? JSON.parse(JSON.stringify(v)) : undefined);
	const images = Array.isArray(base.input) && base.input.includes("image");
	const model: ProviderModel = {
		id,
		api: base.api,
		...(typeof base.baseUrl === "string" && base.baseUrl ? { baseUrl: base.baseUrl } : {}),
		contextWindow: context,
		maxTokens: Math.min(base.maxTokens > 0 ? base.maxTokens : 8192, Math.floor(context / 2)),
		input: images ? ["text", "image"] : ["text"],
		...(base.reasoning ? { reasoning: true } : {}),
		...(base.reasoning && copy(base.thinkingLevelMap) ? { thinkingLevelMap: copy(base.thinkingLevelMap) } : {}),
		...(copy(base.compat) ? { compat: copy(base.compat) } : {}),
		// pi's list has the price; a model added here has none, and pine counts no money.
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	return {
		ref: full,
		lines: [
			`add the model ${full} to ${name}, with the sign-in pine has for ${name}`,
			`set up like ${name}/${base.id}: sent to ${model.baseUrl ?? `${name}'s address`} (${model.api})`,
			`${context} tokens of context, ${images ? "text and pictures" : "text only"}${model.reasoning ? ", reasons" : ""}`,
		],
		apply: () => rewriteModels(cfg, manager, () => addProviderModel(cfg.home, name, model), full),
	};
}

/** What can be set for one model: its entry (only for a server of the owner's own), and how many runs it takes at a time (for any model). */
export interface ModelSetup extends ModelChange {
	/** Runs at a time on this model (`limits.models`); 0 gives it back to pine's own limit. */
	runs?: number;
}

/** A change to how one model is set up, checked. Nothing is written. */
export async function planModelChange(cfg: PineConfig, manager: AgentManager, ref: unknown, setup: ModelSetup): Promise<ModelPlan> {
	await manager.ensureModelsFresh();
	const { name, id } = splitModelRef(ref);
	const full = `${name}/${id}`;
	const { runs, ...change } = setup;
	const entry = Object.values(change).some((v) => v !== undefined);
	const lines: string[] = [];
	if (entry) {
		// Throws for a provider pine signs in to: its models are pi's, as they come.
		serverModel(cfg.home, name, id);
		lines.push(...checkModelChange(cfg.home, name, id, change));
	}
	let limit: ReturnType<typeof checkModelLimit> | undefined;
	if (runs !== undefined) {
		const known = [...new Set([...listModelServers(cfg.home).flatMap((x) => x.models.map((m) => `${x.name}/${m.id}`)), ...(await manager.availableModels({ includeHidden: true }))])];
		limit = checkModelLimit(known, name, id, runs === 0 ? undefined : runs);
		const was = cfg.limits.models[full];
		const pine = `pine's own limit (${cfg.limits.maxConcurrentRuns}, shared with every model without a number)`;
		if (was !== limit.limit) lines.push(`runs at a time: ${was ?? pine} -> ${limit.limit ?? pine}`);
	}
	if (!entry && runs === undefined) throw new Error("nothing to change: give at least one of context, max_output, pictures, reasoning, runs");
	if (!lines.length) throw new Error(`nothing changes: ${full} is set up that way already`);
	return {
		ref: full,
		lines: [`change the model ${full}`, ...lines],
		apply: async () => {
			if (entry && lines.some((l) => !l.startsWith("runs at a time"))) await rewriteModels(cfg, manager, () => changeServerModel(cfg.home, name, id, change), full);
			if (limit) applyModelLimit(cfg, limit);
		},
	};
}

/** One model taken out of a server of the owner's own, or one added to a provider, checked. Nothing is written. */
export function planModelRemove(cfg: PineConfig, manager: AgentManager, ref: unknown): ModelPlan {
	const { name, id } = splitModelRef(ref);
	checkServerModelRemoval(cfg, name, id);
	const full = `${name}/${id}`;
	return {
		ref: full,
		lines: [`remove the model ${full} from pine`, `${isModelServer(cfg.home, name) ? `The server "${name}" and its other models stay` : `${name} and the models that came with pine stay`}${cfg.limits.models[full] !== undefined ? "; its number of runs at a time goes with it" : ""}. Nothing uses it.`],
		apply: () => rewriteModels(cfg, manager, () => removeServerModel(cfg, name, id)),
	};
}
