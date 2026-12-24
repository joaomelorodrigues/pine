import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { agentIdFrom, agentNameTaken, isAgentName } from "../src/agent-name.ts";
import { applyAgentChange, checkAgentChange, checkAgentId } from "../src/admin.ts";
import { loadConfig } from "../src/config.ts";
import { harness } from "./support/harness.ts";

test("agent names: what an owner writes is one, what hides or breaks out of its place is not", () => {
	for (const name of ["Pine Bot", "Estado da Lei", "João 🧑‍💻", "秘书", "7", "😀", "O'Neil & Co."]) assert.ok(isAgentName(name), name);
	for (const name of ["", " a", "a  b", "a\nb", "a\u202eb", "x\u200b", "\u200dA", "\ufeffA", "<b>", 'a"b', "a`b", "---", "A".repeat(41), 7, null]) assert.ok(!isAgentName(name), JSON.stringify(name));
	const agents = [{ id: "main", name: "Pine Bot" }, { id: "books" }];
	for (const name of ["pine-bot", "PINE  BOT", "Pine_Bot"]) assert.equal(agentNameTaken(agents, "books", name), "main", name);
	assert.equal(agentNameTaken(agents, "main", "Books"), "books", "another agent's id");
	assert.equal(agentNameTaken(agents, "main", "pine bot"), undefined, "its own");
	assert.deepEqual(["Estado da Lei", "João Pessoal", "7 Dwarfs", "秘书"].map(agentIdFrom), ["estado-da-lei", "joao-pessoal", "dwarfs", ""]);
});

test("agent names: a name is kept beside the id, which stays, and no other agent can take it", async (t) => {
	const h = await harness({ agents: { main: {}, helper: {} } });
	t.after(() => h.close());
	const cfg = h.pine.cfg;
	const set = (id: string, name: string) => applyAgentChange(cfg, cfg.agents[id], checkAgentChange(cfg, cfg.agents[id], { name }, []));
	set("main", "  Pine   Bot ");
	assert.equal(cfg.agents.main.name, "Pine Bot");
	assert.equal(cfg.agents.main.id, "main");
	assert.equal(loadConfig(cfg.home).agents.main.name, "Pine Bot", "after a restart");
	assert.throws(() => set("helper", "pine-bot"), /already goes by/);
	assert.throws(() => checkAgentId(cfg, "pine-bot"), /already goes by/);
	checkAgentId(cfg, "pine-bot", "main");
	assert.throws(() => set("helper", "a\u202eb"));
	set("main", "none");
	assert.equal(cfg.agents.main.name, undefined);
	assert.equal(JSON.parse(fs.readFileSync(path.join(cfg.home, "agents", "main", "agent.json"), "utf8")).name, undefined);
});
