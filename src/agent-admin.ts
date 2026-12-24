import fs from "node:fs";
import path from "node:path";
import { AGENT_TOOLS, checkAgentId, checkAgentName, checkAgentTools, checkColor, reloadAgent } from "./admin.ts";
import { type AgentConfig, PINE_ROOT, type PineConfig, purposeFrom, WORKSPACE_FILES } from "./config.ts";
import { errText } from "./util.ts";

export { AGENT_TOOLS };

export interface NewAgent {
	id: string;
	/** What it is called on screen, where that is not its id (`isAgentName`). */
	name?: string;
	/**
	 * Who it is and how it works: its AGENTS.md, in its workspace, which it can change itself from then on.
	 * Its first paragraph says what it is for: other agents read that when they decide whom to hand work to (`purposeOf`).
	 */
	instructions: string;
	model?: string;
	tools?: string[];
	/** Its color in the Pine app, `#rrggbb`; left out or "none" for no color. */
	color?: string;
	/** Whether UIs send unfocused/background notifications for this agent (default `true`). */
	notify?: boolean;
}

/** What is wrong with a proposed agent, as an error; nothing is written. Returns the cleaned-up values. */
export function checkNewAgent(cfg: PineConfig, spec: NewAgent): { purpose: string; tools: string[]; color?: string; name?: string } {
	checkAgentId(cfg, spec.id);
	const name = spec.name === undefined ? undefined : checkAgentName(cfg, spec.id, spec.name);
	if (!spec.instructions.trim()) throw new Error("an agent needs instructions: who it is and how it works");
	const purpose = purposeFrom(spec.instructions);
	if (!purpose) throw new Error("the instructions need a first paragraph that says what the agent is for, for example \"You are books. You keep the household's accounts.\": other agents read it when they decide whom to hand work to");
	const tools = spec.tools ?? AGENT_TOOLS;
	checkAgentTools(tools);
	const color = spec.color === undefined ? undefined : checkColor(spec.color);
	if (spec.notify !== undefined && typeof spec.notify !== "boolean") throw new Error("notify must be true or false");
	return { purpose, tools, color, ...(name && name !== spec.id ? { name } : {}) };
}

/**
 * The instructions of a new agent from what a command or an older client gives: what it is for
 * (`description`, as `pine agent add --description` and `POST /agents` take it) becomes their
 * first paragraph, which is where pine reads it from (`purposeOf`).
 */
export function instructionsWith(id: string, description: unknown, instructions: unknown): string {
	const what = typeof description === "string" ? description.replace(/\s+/g, " ").trim() : "";
	const how = typeof instructions === "string" ? instructions.trim() : "";
	if (!what) return how;
	return how ? `${what}\n\n${how}` : `You are ${id}. ${what.replace(/\.?$/, ".")}`;
}

/** Read the new agent back through the same loader used at startup. If it fails, remove its folder. */
export function createAgent(cfg: PineConfig, spec: NewAgent): AgentConfig {
	const { tools, color, name } = checkNewAgent(cfg, spec);
	const dir = path.join(cfg.home, "agents", spec.id);
	fs.mkdirSync(path.join(dir, "workspace"), { recursive: true, mode: 0o700 });
	try {
		fs.writeFileSync(path.join(dir, "agent.json"), `${JSON.stringify({ ...(name ? { name } : {}), ...(color ? { color } : {}), ...(spec.notify === false ? { notify: false } : {}), ...(spec.model ? { model: spec.model } : {}), tools }, null, 2)}\n`, { mode: 0o600 });
		fs.writeFileSync(path.join(dir, "workspace", "AGENTS.md"), `${spec.instructions.trim()}\n`, { mode: 0o600 });
		// The rest starts as in a new home: empty files, which the agent fills when it has something for them.
		for (const name of WORKSPACE_FILES.slice(1)) {
			const stub = path.join(PINE_ROOT, "examples", "home", "agents", "main", "workspace", name);
			if (fs.existsSync(stub)) fs.copyFileSync(stub, path.join(dir, "workspace", name)), fs.chmodSync(path.join(dir, "workspace", name), 0o600);
		}
		const made = reloadAgent(cfg, spec.id);
		cfg.agents[spec.id] = made;
		return made;
	} catch (e) {
		fs.rmSync(dir, { recursive: true, force: true });
		throw new Error(`the agent could not be created: ${errText(e)}`);
	}
}
