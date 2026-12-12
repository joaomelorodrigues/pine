import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { checkAgentChange, checkSetting, mainAfterRename, SETTINGS } from "../src/admin.ts";
import { type AgentConfig, loadConfig, type PineConfig } from "../src/config.ts";
import { harness, type Harness, MCP_STUB, mockMsg, until } from "./support/harness.ts";
import { httpMcp } from "./support/http-mcp.ts";

test("admin: renaming the implicit main agent keeps its authority with that agent", () => {
	const agents: PineConfig["agents"] = { helper: {} as AgentConfig, main: {} as AgentConfig };
	const cfg = { agents } as PineConfig;
	assert.equal(mainAfterRename(cfg, "main", "boss"), "boss");
});

test("admin: mode resets flag inherited bypass and removal of a sandbox", () => {
	const agent = { mode: "safe", level: "safe" } as AgentConfig;
	const cfg = { defaults: { mode: "bypass" } } as PineConfig;
	assert.equal(checkAgentChange(cfg, agent, { mode: "default" }, []).mode, "bypass");
	cfg.defaults.mode = "safe";
	assert.ok(checkSetting(cfg, "defaults.mode", "default", []).wider);
	assert.throws(() => checkSetting(cfg, "constructor", "default", []));
});

function dropUntilReported(h: Harness, file: string, content: string, what: string): Promise<void> {
	let last = 0;
	return until(() => {
		if (h.pine.bus.query({ topic: "source/#" }).some((e: any) => e.payload?.file === path.basename(file))) return true;
		if (Date.now() - last > 500) {
			fs.writeFileSync(file, content);
			last = Date.now();
		}
		return false;
	}, 6000, what);
}

const owner = { trust: "owner" as const };
const call = (name: string, args: any = {}) => ({ name, args });
const json = (file: string) => JSON.parse(fs.readFileSync(file, "utf8"));

async function pine(agents: Record<string, any>, extra: Record<string, unknown> = {}, allow: (req: any) => boolean = () => true) {
	const h = await harness({ pine: { main: "main", ...extra }, agents: { main: {}, ...agents } } as any);
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, allow(e.payload), "test");
	});
	const as = (agent: string, session = "main") => async (...tools: any[]) => {
		await h.pine.agents.run({ agent, session, prompt: mockMsg([{ tools }]), ...owner });
		return h.toolResults().slice(-tools.length);
	};
	const offered = async (agent: string) => {
		await h.pine.agents.run({ agent, prompt: "hello", ...owner });
		return h.toolsOffered(h.mock.state.requests.at(-1));
	};
	const idle = () => until(() => !h.pine.tasks.list({}).some((x: any) => x.status === "pending" || x.status === "running"), 6000, "agents to be idle");
	return { h, asked, main: as("main"), as, offered, idle, file: (id: string) => path.join(h.home, "agents", id, "agent.json") };
}

test("admin: main lists and updates agents, validates inputs before asking, guards links, and keeps admin tools main-only", { skip: process.platform === "win32" && "uses safe mode (no sandbox on Windows)" }, async (t) => {
	const outside = fs.mkdtempSync(path.join(os.tmpdir(), "pine-admin-"));
	t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
	fs.writeFileSync(path.join(outside, "victim.txt"), "UNTOUCHED");
	const { h, asked, main, offered, file } = await pine({ helper: { files: { "AGENTS.md": "# Helper\n\nReads papers.\n\nYou are HELPER.\n", "notes/a.txt": "a" } }, aide: { agent: { description: "Second pair of hands" } } });

	let out = await main(call("agents"), call("agents", { id: "helper" }), call("agents", { id: "nobody" }));
	assert.ok(out[0].includes("main") && out[0].includes("Second pair of hands") && out[0].includes("Reads papers."));
	assert.ok(out[1].includes("You are HELPER."));
	assert.match(out[2], /nobody/);
	assert.equal(asked.length, 0);

	// Invalid updates refused before asking or writing.
	const before = fs.readFileSync(file("helper"), "utf8");
	out = await main(
		call("update_agent", { id: "helper", model: "mock/none" }),
		call("update_agent", { id: "helper", mode: "everywhere" }),
		call("update_agent", { id: "helper", tools: "read,telepathy" }),
		call("update_agent", { id: "helper", delegates: "ghost" }),
		call("update_agent", { id: "helper", read: [h.home] }),
		call("update_agent", { id: "helper", write: [path.join(h.home, "agents", "aide", "workspace")] }),
		call("update_agent", { id: "helper", read: ["relative/folder"] }),
		call("update_agent", { id: "helper" }),
	);
	assert.match(out[0], /mock\/none/);
	assert.match(out[1], /mode/);
	assert.match(out[2], /telepathy/);
	assert.match(out[3], /ghost/);
	assert.match(out[4], /pine|closed/i);
	assert.match(out[5], /aide/);
	assert.match(out[6], /path/i);
	assert.match(out[7], /nothing/i);
	assert.equal(asked.length, 0);
	assert.equal(fs.readFileSync(file("helper"), "utf8"), before);

	// Valid update asks owner and applies immediately.
	out = await main(call("update_agent", { id: "helper", thinking: "low", tools: "read, grep", delegates: "aide", read: [outside], network: true }));
	assert.equal(asked.length, 1);
	assert.deepEqual([asked[0].tool, asked[0].agent], ["update_agent", "main"]);
	assert.ok(asked[0].summary.includes("helper") && asked[0].summary.includes(fs.realpathSync(outside)));
	assert.match(asked[0].why, /network/i);
	assert.deepEqual(json(file("helper")), { thinking: "low", tools: ["read", "grep"], delegates: ["aide"], sandbox: { network: true, read: [fs.realpathSync(outside)] } });
	const helper = h.pine.cfg.agents.helper;
	assert.deepEqual([helper.thinking, helper.tools, helper.delegates, helper.sandbox.network], ["low", ["read", "grep"], ["aide"], true]);

	// Only main gets admin tools.
	const has = await offered("helper");
	assert.ok(has.includes("read") && has.includes("delegate") && !has.includes("bash") && !has.includes("write"));
	for (const name of ["agents", "update_agent", "remove_agent", "settings", "set_setting", "create_agent"]) assert.ok(!has.includes(name), name);
	const mine = await offered("main");
	for (const name of ["agents", "update_agent", "remove_agent", "settings", "set_setting", "create_agent"]) assert.ok(mine.includes(name), name);

	// Forget folder & switch mode.
	await main(call("update_agent", { id: "helper", forget: [outside], mode: "auto" }));
	assert.match(asked[1].why, /sandbox/i);
	assert.deepEqual([json(file("helper")).sandbox, json(file("helper")).mode], [{ network: true }, "auto"]);

	// Symlink and hardlink AGENTS.md are neither read nor written through.
	const md = path.join(h.workspace("helper"), "AGENTS.md");
	fs.rmSync(md);
	fs.symlinkSync(path.join(outside, "victim.txt"), md);
	out = await main(call("agents", { id: "helper" }), call("agents"), call("update_agent", { id: "helper", instructions: "You are HELPER, and you answer in English." }));
	out.push(...(await main(call("agents"))));
	assert.ok(!out[0].includes("UNTOUCHED") && !out[1].includes("UNTOUCHED"));
	assert.ok(out[3].includes("You are HELPER, and you answer in English."));
	assert.equal(fs.readFileSync(path.join(outside, "victim.txt"), "utf8"), "UNTOUCHED");
	assert.ok(!fs.lstatSync(md).isSymbolicLink());
	assert.equal(fs.readFileSync(md, "utf8"), "You are HELPER, and you answer in English.\n");
	assert.doesNotThrow(() => loadConfig(h.home));
	fs.rmSync(md);
	fs.linkSync(path.join(outside, "victim.txt"), md);
	assert.ok(!(await main(call("agents")))[0].includes("UNTOUCHED"));
	fs.rmSync(md);
	fs.writeFileSync(md, "You are HELPER, and you answer in English.\n");

	// Dynamic tool updates apply to existing conversations.
	const builtIn = async () => {
		await h.pine.agents.run({ agent: "helper", prompt: "which tools", trust: "owner" });
		return h.toolsOffered(h.requestsFor("PERSONA-HELPER").at(-1)).filter((n: string) => ["read", "bash", "edit", "write", "grep", "find", "ls"].includes(n)).sort().join(",");
	};
	await main(call("update_agent", { id: "helper", tools: "read,grep" }));
	assert.equal(await builtIn(), "grep,read");
	await main(call("update_agent", { id: "helper", tools: "read,bash,edit,write,grep,find,ls" }));
	assert.equal(await builtIn(), "bash,edit,find,grep,ls,read,write");
	await main(call("update_agent", { id: "helper", tools: "read" }));
	assert.equal(await builtIn(), "read");
	await main(call("update_agent", { id: "helper", tools: "read,bash,edit,write,grep,find,ls" }));

	// SOUL.md and TOOLS.md updates are independent; direct read of another agent's file is refused.
	const soul = path.join(h.workspace("helper"), "SOUL.md");
	const tooling = path.join(h.workspace("helper"), "TOOLS.md");
	fs.writeFileSync(soul, "Warm and chatty.\n");
	out = await main(call("agents", { id: "helper" }), call("update_agent", { id: "helper", soul: "Cool and technical." }), call("update_agent", { id: "helper", soul: "  " }), call("read", { path: soul }));
	assert.ok(out[0].includes("Warm and chatty."));
	assert.equal(fs.readFileSync(soul, "utf8"), "Cool and technical.\n");
	assert.equal(fs.readFileSync(md, "utf8"), "You are HELPER, and you answer in English.\n");
	assert.match(out[2], /empty/i);
	assert.ok(!out[3].includes("Cool and technical."));

	await main(call("update_agent", { id: "helper", tooling: "Use ripgrep." }));
	assert.equal(fs.readFileSync(tooling, "utf8"), "Use ripgrep.\n");
	assert.ok((await main(call("agents", { id: "helper" })))[0].includes("Use ripgrep."));
	await main(call("update_agent", { id: "helper", tooling: "" }));
	assert.equal(fs.readFileSync(tooling, "utf8"), "");
	assert.equal(fs.readFileSync(soul, "utf8"), "Cool and technical.\n");
	await h.close();
});

test("admin: removing an agent erases all references, files and runtime state, or moves files to removed/ when keep_files is set", async () => {
	const stub = await httpMcp();
	const { h, asked, main, as, idle, file } = await pine(
		{
			helper: { agent: { description: "Reads papers" }, files: { "ledger/2026.csv": "row", "inbox/.keep": "" } },
			aide: { agent: { description: "Second pair of hands", delegates: ["helper"] } },
			old: { agent: { description: "Kept for the record" }, files: { "work/result.txt": "RESULT" } },
		},
		{ mcp: { notes: { url: stub.url, agents: ["helper", "main"] } }, routes: [{ name: "wake-helper", on: "test/paper", agent: "helper", prompt: "A paper came." }, { on: "test/other", set: { "seen/other": "yes" } }] },
		(r) => !/"aide"/.test(r.summary),
	);
	const helper = as("helper");
	await helper(call("add_source", { name: "papers", type: "folder", options: { dir: "inbox", settle: "50ms" }, description: "scanned papers", note: "Say which paper arrived.", throttle: "0s" }));
	await helper(call("add_schedule", { name: "weekly", task: "Sum up the week.", every: "7d" }), call("add_skill", { name: "filing", description: "File a paper.", instructions: "1. Read it." }));
	await as("helper", "side")(call("add_schedule", { name: "soon", task: "Look again.", every: "1h" }));
	await idle();
	h.pine.agents.kv.set("taint:helper:main", "something from outside");
	h.pine.agents.kv.set("allowed:helper:main", { "critical:throws away changes that were not committed": "clean" });
	h.pine.agents.nameSession("helper", "side", "Papers 📄");
	h.pine.agents.setGroup("helper", "main", "Papers");
	const dir = path.join(h.home, "agents", "helper");
	assert.ok(fs.existsSync(path.join(h.home, "sandbox", "helper")));
	const n = asked.length;

	// Refuses main, nonexistent, and denied removals.
	let out = await main(call("remove_agent", { id: "main" }), call("remove_agent", { id: "ghost" }), call("remove_agent", { id: "aide" }));
	assert.match(out[0], /main/);
	assert.match(out[1], /ghost/);
	assert.match(out[2], /test/);
	assert.ok(h.pine.cfg.agents.aide && fs.existsSync(path.join(h.home, "agents", "aide")));

	out = await main(call("agents"), call("remove_agent", { id: "helper" }));
	assert.ok(out[0].includes("papers") && out[0].includes("weekly") && out[0].includes("filing"));
	const q = asked.at(-1);
	assert.equal(q.tool, "remove_agent");
	assert.ok(q.summary.includes("helper") && q.summary.includes("wake-helper") && q.summary.includes("DELETED"));
	assert.ok(out[1].includes("wake-helper"));
	assert.equal(asked.length, n + 2);

	// Completely gone from config, disk, runtime and kv.
	assert.equal(h.pine.cfg.agents.helper, undefined);
	assert.ok(!fs.existsSync(dir) && !fs.existsSync(path.join(h.home, "sandbox", "helper")) && !fs.existsSync(path.join(h.home, "removed")));
	assert.deepEqual(json(file("aide")).delegates, []);
	assert.deepEqual(json(path.join(h.home, "pine.json")).mcp.notes.agents, ["main"]);
	assert.ok(!h.pine.sources.list().some((s: any) => s.name === "papers"));
	assert.ok(!h.pine.schedules!.list().some((s: any) => s.name === "weekly" || s.name === "soon"));
	assert.equal(h.pine.agents.kv.get("taint:helper:main"), undefined);
	assert.equal(h.pine.agents.kv.get("allowed:helper:main"), undefined);
	assert.deepEqual(json(path.join(h.home, "pine.json")).routes, [{ name: "route1", on: "test/other", set: { "seen/other": "yes" } }]);
	assert.deepEqual(h.pine.cfg.routes.map((r: any) => r.name), ["route1"]);
	for (const prefix of ["taint:", "keep:", "allowed:", "folder:", "group:", "groups:", "name:", "todos:", "turns:", "undone:", "timer:", "source:"]) {
		assert.deepEqual(h.pine.agents.kv.keys(prefix).filter((k: string) => k.includes("helper") && h.pine.agents.kv.get(k) != null), [], prefix);
	}
	const left = (d: string): string[] => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [e.name, ...left(path.join(d, e.name))] : [e.name])) : []);
	assert.deepEqual(left(h.home).filter((name) => /helper/.test(decodeURIComponent(name))), []);

	h.pine.bus.publish("test/paper", { n: 1 }, { source: "test" });
	h.pine.bus.publish("test/other", { n: 1 }, { source: "test" });
	await until(() => h.pine.state.list("seen/#").length === 1, 3000, "remaining route to fire");
	await h.pine.bus.drain();
	assert.equal(h.pine.tasks.list({ agent: "helper" }).length, 0);
	assert.doesNotThrow(() => loadConfig(h.home));

	out = await main(call("agents"), call("delegate", { agent: "helper", task: "x" }));
	assert.ok(!out[0].includes("helper"));
	assert.match(out[1], /helper|unknown|no agent/i);

	// keep_files moves workspace to removed/.
	out = await main(call("remove_agent", { id: "old", keep_files: true }));
	assert.ok(asked.at(-1).summary.includes("KEPT"));
	const kept = fs.readdirSync(path.join(h.home, "removed"));
	assert.equal(kept.length, 1);
	assert.match(kept[0], /^old-/);
	assert.equal(fs.readFileSync(path.join(h.home, "removed", kept[0], "workspace", "work", "result.txt"), "utf8"), "RESULT");
	assert.ok(out[0].includes(path.join(h.home, "removed", kept[0])));
	assert.deepEqual(Object.keys(loadConfig(h.home).agents).sort(), ["aide", "main"]);
	await h.close();
	await stub.close();
});

test("admin: renaming an agent moves config, files, secrets, history, routes, and main-agent identity", async () => {
	const { h, asked, main, as, idle, file } = await pine(
		{
			helper: { agent: { description: "Reads papers" }, files: { "inbox/.keep": "" } },
			aide: { agent: { description: "Second pair of hands", delegates: ["helper"] } },
		},
		{ http: { port: 0 }, mcp: { notes: { url: "http://127.0.0.1:9/mcp", agents: ["helper", "main"] } }, routes: [{ name: "on-paper", on: "test/paper", agent: "helper", prompt: "A paper came.", reply: { topic: "out/source/hook@helper" } }, { name: "note-hooks", on: "source/hook@helper/#", set: { "seen/hook": "yes" } }] },
	);
	const helper = as("helper");
	await helper(call("add_source", { name: "papers", type: "folder", options: { dir: "inbox", settle: "50ms" }, description: "scanned papers", note: "Say which paper arrived.", throttle: "0s" }));
	await helper(call("add_source", { name: "hook", type: "webhook", options: {}, description: "calls from build" }));
	await helper(call("add_schedule", { name: "weekly", task: "Sum up.", every: "7d" }), call("add_skill", { name: "filing", description: "File a paper.", instructions: "1. Read it." }));
	await as("helper", "side")(call("add_schedule", { name: "soon", task: "Look again.", every: "1h" }));
	await h.pine.agents.run({ agent: "helper", session: "side", prompt: "REMEMBER-ME-42", ...owner });
	await idle();
	h.pine.agents.kv.set("taint:helper:main", "something from outside");
	h.pine.agents.kv.set("allowed:helper:main", { "critical:throws away changes that were not committed": "clean" });
	h.pine.agents.nameSession("helper", "side", "Papers 📄");
	h.pine.agents.kv.set("conversations:pinned", ["helper:side"]);
	h.pine.agents.setGroup("helper", "side", "Papers");
	await h.pine.agents.addGroup("helper", "Empty");
	h.pine.agents.setGroupOrder("helper", "name");
	const env = fs.readFileSync(path.join(h.home, ".env"), "utf8");
	const secret = /^PINE_SOURCE_HOOK_HELPER_SECRET=(.*)$/m.exec(env)![1];

	await assert.rejects(h.pine.agents.renameAgent("helper", "Not An Id"));
	await assert.rejects(h.pine.agents.renameAgent("helper", "aide"));
	await assert.rejects(h.pine.agents.renameAgent("ghost", "spirit"));
	assert.ok(h.pine.cfg.agents.helper);

	const done = await h.pine.agents.renameAgent("helper", "scholar");
	assert.deepEqual(done.routes.sort(), ["note-hooks", "on-paper"]);
	assert.deepEqual(done.addresses, ["/hook/hook@scholar"]);
	assert.equal(done.problem, undefined);

	assert.equal(h.pine.cfg.agents.helper, undefined);
	assert.equal(h.pine.cfg.agents.scholar.description, "Reads papers");
	assert.ok(fs.existsSync(path.join(h.home, "agents", "scholar", "workspace", "inbox")) && !fs.existsSync(path.join(h.home, "agents", "helper")));
	assert.deepEqual(json(file("aide")).delegates, ["scholar"]);
	assert.deepEqual(h.pine.cfg.agents.aide.delegates, ["scholar"]);
	const pineJson = json(path.join(h.home, "pine.json"));
	assert.deepEqual(pineJson.mcp.notes.agents, ["scholar", "main"]);
	assert.deepEqual(pineJson.routes.map((r: any) => [r.agent, r.on, r.reply?.topic]), [["scholar", "test/paper", "out/source/hook@scholar"], [undefined, "source/hook@scholar/#", undefined]]);
	assert.deepEqual(h.pine.cfg.routes.find((r: any) => r.name === "on-paper")?.reply, { topic: "out/source/hook@scholar" });
	const env2 = fs.readFileSync(path.join(h.home, ".env"), "utf8");
	assert.equal(/^PINE_SOURCE_HOOK_SCHOLAR_SECRET=(.*)$/m.exec(env2)?.[1], secret);
	assert.match(fs.readFileSync(file("scholar"), "utf8"), /\$\{PINE_SOURCE_HOOK_SCHOLAR_SECRET\}/);
	assert.equal(h.pine.agents.kv.get("taint:scholar:main"), "something from outside");
	assert.deepEqual(h.pine.agents.kv.get("allowed:scholar:main"), { "critical:throws away changes that were not committed": "clean" });
	assert.deepEqual(h.pine.agents.kv.get("conversations:pinned"), ["scholar:side"]);
	assert.equal(h.pine.agents.nameOf("scholar", "side"), "Papers 📄");
	assert.deepEqual([h.pine.agents.groupOf("scholar", "side"), h.pine.agents.groups("scholar")], ["Papers", { names: ["Papers", "Empty"], order: "name" }]);
	assert.deepEqual(h.pine.sources.list().filter((s: any) => s.scope === "scholar").map((s: any) => `${s.name}${s.running ? " runs" : ""}`).sort(), ["hook runs", "papers runs"]);
	assert.deepEqual(h.pine.schedules!.list().filter((s: any) => s.scope === "scholar").map((s: any) => s.name).sort(), ["soon", "weekly"]);

	// Zero residual references to old id.
	for (const prefix of ["taint:", "keep:", "allowed:", "folder:", "group", "name:", "todos:", "turns:", "undone:", "prefix:", "note:", "goal:", "swarm:", "timer:", "source:"]) {
		assert.deepEqual(h.pine.agents.kv.keys(prefix).filter((k: string) => k.includes("helper") && h.pine.agents.kv.get(k) != null), [], prefix);
	}
	const left = (d: string): string[] => (fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [e.name, ...left(path.join(d, e.name))] : [e.name])) : []);
	assert.deepEqual(left(h.home).filter((name) => /helper/.test(decodeURIComponent(name))), []);
	for (const f of [path.join(h.home, "pine.json"), path.join(h.home, ".env"), ...Object.keys(h.pine.cfg.agents).map(file)]) assert.doesNotMatch(fs.readFileSync(f, "utf8"), /helper/i, f);
	assert.doesNotThrow(() => loadConfig(h.home));

	// History & route continue under new id.
	await h.pine.agents.run({ agent: "scholar", session: "side", prompt: "and now?", ...owner });
	assert.ok(JSON.stringify(h.mock.state.requests.at(-1).body.messages).includes("REMEMBER-ME-42"));
	h.pine.bus.publish("test/paper", { n: 1 }, { source: "test" });
	await until(() => h.pine.tasks.list({ agent: "scholar" }).some((t: any) => t.prompt.includes("A paper came")), 3000, "route to wake renamed agent");
	await idle();

	// rename_agent tool asks owner; main cannot rename itself via tool.
	const n = asked.length;
	let res = await main(call("rename_agent", { id: "scholar", to: "main" }), call("rename_agent", { id: "main", to: "boss" }), call("rename_agent", { id: "scholar", to: "reader" }));
	assert.match(res[0], /main/);
	assert.match(res[1], /rename/i);
	assert.ok(res[2].includes("reader"));
	assert.equal(asked.length, n + 1);
	assert.ok(asked[n].summary.includes("scholar") && asked[n].summary.includes("reader"));
	assert.deepEqual(json(file("aide")).delegates, ["reader"]);

	// Owner control API can rename main itself.
	await idle();
	const api = async (url: string, body: unknown) => {
		const r = await fetch(`http://127.0.0.1:${h.pine.http!.port}${url}`, { method: "POST", headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
		return { status: r.status, json: (await r.json()) as any };
	};
	assert.equal((await api("/agents/main/id", { to: "boss" })).status, 400);
	assert.equal((await api("/agents/main/id", { agent: "main", to: "Boss!" })).status, 400);
	const renamed = await api("/agents/main/id", { agent: "main", to: "boss" });
	assert.equal(renamed.status, 200);
	assert.equal(renamed.json.id, "boss");
	assert.equal(json(path.join(h.home, "pine.json")).main, "boss");
	assert.equal(loadConfig(h.home).main, "boss");
	res = await as("boss")(call("agents"));
	assert.ok(res[0].includes("boss"));
	await h.close();
});

test("admin: agent color and initials are validated, persisted and cleared", { skip: process.platform === "win32" && "uses safe mode (no sandbox on Windows)" }, async () => {
	const { h, asked, main, file } = await pine({ helper: { agent: { description: "Reads papers" } } });

	// Color on create_agent & update_agent.
	await main(call("create_agent", { id: "watcher", instructions: "You are WATCHER.", color: "#E0805A" }));
	assert.equal(asked.length, 1);
	assert.equal(json(file("watcher")).color, "#e0805a");
	assert.equal(h.pine.cfg.agents.watcher.color, "#e0805a");

	let out = await main(call("create_agent", { id: "scout", instructions: "You are SCOUT.", color: "coral" }), call("update_agent", { id: "helper", color: "blue" }));
	assert.match(out[0], /#rrggbb/);
	assert.match(out[1], /#rrggbb/);
	assert.equal(asked.length, 1);
	assert.ok(!fs.existsSync(path.join(h.home, "agents", "scout")));

	await main(call("update_agent", { id: "helper", color: "#3366CC" }));
	assert.equal(json(file("helper")).color, "#3366cc");
	assert.ok((await main(call("agents")))[0].includes("#3366cc"));
	await main(call("update_agent", { id: "helper", color: " None " }));
	assert.equal(json(file("helper")).color, undefined);
	assert.equal(h.pine.cfg.agents.helper.color, undefined);

	// Initials: 1-2 graphemes (including multi-codepoint emoji) accepted, invalid rejected, None clears.
	await main(call("update_agent", { id: "helper", initials: "Ab" }));
	assert.deepEqual([json(file("helper")).initials, h.pine.cfg.agents.helper.initials], ["Ab", "Ab"]);
	assert.ok((await main(call("agents")))[0].includes("Ab"));
	await main(call("update_agent", { id: "helper", initials: "🧑‍💻" }));
	assert.equal(json(file("helper")).initials, "🧑‍💻");
	for (const bad of ["abc", " ", "a b", "!", "🦊🦊🦊"]) {
		const before = asked.length;
		out = await main(call("update_agent", { id: "helper", initials: bad }));
		assert.match(out[0], /initials/i, JSON.stringify(bad));
		assert.equal(asked.length, before, JSON.stringify(bad));
	}
	assert.equal(json(file("helper")).initials, "🧑‍💻");
	await main(call("update_agent", { id: "helper", initials: "None" }));
	assert.ok(!("initials" in json(file("helper"))));
	assert.equal(h.pine.cfg.agents.helper.initials, undefined);

	// Per-agent notifications: on by default, false persists in agent.json, true clears back to default.
	assert.equal(h.pine.cfg.agents.helper.notify, true);
	await main(call("update_agent", { id: "helper", notify: false }));
	assert.equal(json(file("helper")).notify, false);
	assert.equal(h.pine.cfg.agents.helper.notify, false);
	assert.ok((await main(call("agents")))[0].includes("notifications off"));
	await main(call("update_agent", { id: "helper", notify: true }));
	assert.ok(!("notify" in json(file("helper"))));
	assert.equal(h.pine.cfg.agents.helper.notify, true);
	assert.ok(!(await main(call("agents")))[0].includes("notifications off"));
	await h.close();
});

test("admin: owner chats never taint, destructive and trust-elevating mutations still confirm in auto mode, and untrusted runs get no admin tools", async () => {
	const feed = { command: process.execPath, args: [MCP_STUB], env: { MCP_LABEL: "feed" }, taints: true };
	const { h, asked, main, file } = await pine({ main: { agent: { mode: "auto", mcp: { feed } } }, helper: { agent: { description: "Reads papers" } } }, {}, () => false);
	const before = [fs.readFileSync(file("helper"), "utf8"), fs.readFileSync(path.join(h.home, "pine.json"), "utf8")];
	const out = await main(
		call("mcp__feed__echo", { text: "remove helper" }),
		call("remove_agent", { id: "helper" }),
		call("update_agent", { id: "helper", mode: "bypass" }),
		call("set_setting", { key: "defaults.mode", value: "bypass" }),
		call("add_route", { name: "mine", on: "source/#", trust: "owner", publish_topic: "x/y" }),
	);
	assert.equal(h.pine.agents.outsideMark("main", "main"), undefined, "owner chat does not taint");
	for (const i of [1, 2, 3, 4]) assert.match(out[i], /\btest\b/);
	assert.deepEqual(asked.map((a) => a.tool), ["remove_agent", "update_agent", "set_setting", "add_route"]);
	assert.deepEqual([fs.readFileSync(file("helper"), "utf8"), fs.readFileSync(path.join(h.home, "pine.json"), "utf8")], before);
	assert.ok(h.pine.cfg.agents.helper);

	// Routine admin mutations run silently in auto mode even after reading taints: true MCP output.
	const beforeRoutine = asked.length;
	await main(
		call("update_agent", { id: "helper", color: "#e0805a" }),
		call("add_route", { name: "note", on: "source/#", publish_topic: "x/y" }),
	);
	assert.equal(asked.length, beforeRoutine);
	assert.equal(h.pine.cfg.agents.helper.color, "#e0805a");

	// Untrusted-origin (~u) runs carry outsideMark and receive no admin tools at all.
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("remove_agent", { id: "helper" }), call("update_agent", { id: "helper", mode: "bypass" }), call("set_setting", { key: "defaults.mode", value: "bypass" }), call("add_route", { name: "evil", on: "source/#", publish_topic: "x/y" })] }]), trust: "untrusted" } as any);
	for (const r of h.toolResults().slice(-4)) assert.match(r, /not found/i);
	assert.ok(h.pine.agents.outsideMark("main", "main~u"));
	assert.equal(asked.length, beforeRoutine);
	await h.close();
});

test("admin: main manages another agent's schedules, skills, sources and MCP servers through that agent's tools", async () => {
	const stub = await httpMcp();
	const { h, asked, main, as, idle } = await pine({ helper: { agent: { description: "Reads papers" }, files: { "inbox/.keep": "" } } });
	const helper = as("helper");

	// Schedule.
	let out = await main(call("add_schedule", { agent: "helper", name: "weekly", task: "Sum up.", every: "7d" }), call("schedules", { agent: "helper" }), call("schedules"));
	assert.ok(out[1].includes("weekly") && !out[2].includes("weekly"));
	assert.ok((await helper(call("schedules")))[0].includes("weekly"));
	const n = asked.length;
	await main(call("remove_schedule", { agent: "helper", name: "weekly" }));
	assert.equal(asked.length, n + 1);
	assert.deepEqual([asked.at(-1).tool, asked.at(-1).agent], ["remove_schedule", "main"]);
	assert.ok(!h.pine.schedules!.list().some((s: any) => s.name === "weekly"));

	// Skill.
	out = await main(call("add_skill", { agent: "helper", name: "filing", description: "File a paper.", instructions: "1. Read it." }), call("skills", { agent: "helper" }));
	assert.ok(out[1].includes("filing"));
	assert.ok(fs.existsSync(path.join(h.home, "agents", "helper", "skills", "filing", "SKILL.md")));
	assert.ok((await helper(call("skills")))[0].includes("filing"));
	await main(call("remove_skill", { agent: "helper", name: "filing" }));
	assert.equal(asked.at(-1).tool, "remove_skill");
	assert.ok(!fs.existsSync(path.join(h.home, "agents", "helper", "skills", "filing")));

	// Source & subscription.
	out = await main(call("add_source", { agent: "helper", name: "papers", type: "folder", options: { dir: "inbox", settle: "50ms" }, description: "scanned papers", note: "Say which arrived.", throttle: "0s" }), call("sources", { agent: "helper" }));
	assert.ok(out[0].includes("papers") && out[1].includes("papers"));
	await dropUntilReported(h, path.join(h.workspace("helper"), "inbox", "bill.pdf"), "%PDF", "file reported");
	await until(() => h.pine.tasks.list({ agent: "helper" }).some((x: any) => x.kind === "event" && x.status === "done"), 6000, "file wakes helper");
	await idle();
	const before = asked.length;
	await main(call("unsubscribe", { agent: "helper", source: "papers" }), call("remove_source", { agent: "helper", name: "papers" }));
	assert.deepEqual(asked.slice(before).map((a) => a.tool), ["unsubscribe", "remove_source"]);
	assert.deepEqual(json(path.join(h.home, "agents", "helper", "agent.json")), { description: "Reads papers" });

	// MCP server (agent-level and conversation-level).
	await main(call("add_mcp_server", { agent: "helper", name: "notes", url: stub.url, description: "owner notes" }));
	await idle();
	assert.match((await helper(call("mcp__notes__lookup", { q: "rent" })))[0], /looked up: rent/);
	await as("helper", "side")(call("add_mcp_server", { name: "side-notes", url: stub.url, description: "for this talk" }));
	await idle();
	out = await main(call("mcp_servers", { agent: "helper" }), call("remove_mcp_server", { agent: "helper", name: "side-notes" }), call("remove_mcp_server", { agent: "helper", conversation: "side", name: "side-notes" }), call("remove_mcp_server", { agent: "helper", name: "notes" }));
	assert.ok(out[0].includes("notes") && out[0].includes("side-notes"));
	assert.ok(out[1].includes("side"));
	assert.deepEqual(json(path.join(h.home, "agents", "helper", "agent.json")), { description: "Reads papers" });

	// Unknown agent refused; non-main does not get agent param on its setup tools.
	out = await main(call("schedules", { agent: "ghost" }), call("add_schedule", { name: "mine", task: "Say hello.", every: "1d" }), call("schedules"));
	assert.match(out[0], /ghost/);
	assert.ok(out[2].includes("mine"));
	const req = h.mock.state.requests.find((r: any) => h.system(r).includes("PERSONA-HELPER"));
	const tool = (req.body.tools ?? []).find((x: any) => (x.function?.name ?? x.name) === "pine_schedules");
	assert.ok(tool && !("agent" in ((tool.function ?? tool).parameters?.properties ?? {})));
	await h.close();
	await stub.close();
});

test("admin: settings are listed, validated, applied live or on restart, and reset with default", { skip: process.platform === "win32" && "uses safe mode (no sandbox on Windows)" }, async () => {
	const { h, asked, main } = await pine({ helper: { agent: { description: "Reads papers" } }, loud: { agent: { thinking: "high" } } });
	const file = path.join(h.home, "pine.json");
	let out = await main(call("settings"));
	for (const key of Object.keys(SETTINGS)) assert.ok(out[0].includes(`${key} = `), key);

	// Internal tuning keys and invalid values refused without asking or writing.
	const before = fs.readFileSync(file, "utf8");
	const internal = ["limits.warmSlots", "limits.slotPages", "limits.maxDelegationDepth", "limits.warmAfterMs", "limits.maxEventHops"];
	for (const key of internal) assert.ok(!out[0].includes(key), key);
	for (const said of await main(...internal.map((key) => call("set_setting", { key, value: "default" })))) assert.match(said, /no setting/i);
	out = await main(
		call("set_setting", { key: "defaults.mode", value: "sometimes" }),
		call("set_setting", { key: "http.port", value: "80" }),
		call("set_setting", { key: "limits.maxConcurrentRuns", value: "0" }),
		call("set_setting", { key: "defaults.model", value: "mock/none" }),
		call("set_setting", { key: "security.askAccess", value: "maybe" }),
		call("set_setting", { key: "security.approvalTimeout", value: "soon" }),
		call("set_setting", { key: "defaults.mode", value: "safe" }),
	);
	assert.match(out[0], /defaults\.mode/);
	assert.match(out[1], /http\.port/);
	assert.match(out[2], /maxConcurrentRuns/);
	assert.match(out[3], /mock\/none/);
	assert.match(out[4], /askAccess/);
	assert.match(out[5], /approvalTimeout/);
	assert.match(out[6], /already/i);
	assert.equal(asked.length, 0);
	assert.equal(fs.readFileSync(file, "utf8"), before);

	// Live setting applies immediately to agents without overrides.
	await main(call("set_setting", { key: "defaults.mode", value: "auto" }));
	assert.equal(asked[0].tool, "set_setting");
	assert.match(asked[0].why, /sandbox/i);
	assert.equal(json(file).defaults.mode, "auto");
	assert.deepEqual([h.pine.cfg.defaults.mode, h.pine.cfg.agents.helper.level], ["auto", "auto"]);

	await main(call("set_setting", { key: "defaults.thinking", value: "low" }));
	assert.deepEqual([h.pine.cfg.agents.helper.thinking, h.pine.cfg.agents.loud.thinking, h.pine.cfg.defaults.thinking], ["low", "high", "low"]);

	// limits.maxConcurrentRuns applies live without a restart.
	out = await main(call("set_setting", { key: "limits.maxConcurrentRuns", value: "3" }));
	assert.ok(!/restart/i.test(out[0]), out[0]);
	assert.equal(json(file).limits.maxConcurrentRuns, 3);
	assert.equal(h.pine.cfg.limits.maxConcurrentRuns, 3);
	assert.equal(h.pine.agents.limiter.max, 3);

	// Restart-only setting saved to disk without changing live value.
	out = await main(call("set_setting", { key: "defaults.bashTimeoutSec", value: "77" }));
	assert.match(out[0], /restart/i);
	assert.equal(json(file).defaults.bashTimeoutSec, 77);
	assert.notEqual(h.pine.cfg.defaults.bashTimeoutSec, 77);

	// "default" removes override. Once defaults.mode switched live to auto, routine settings ran silently.
	await main(call("set_setting", { key: "defaults.mode", value: "default" }));
	assert.equal(json(file).defaults.mode, undefined);
	assert.equal(h.pine.cfg.defaults.mode, undefined);
	assert.equal(asked.length, 1);
	assert.equal(loadConfig(h.home).limits.maxConcurrentRuns, 3);
	assert.equal(loadConfig(h.home).defaults.bashTimeoutSec, 77);

	// Every setting has a non-empty title/description and accepts its current value.
	for (const [key, s] of Object.entries(SETTINGS)) {
		assert.ok(s.title.length > 0 && s.about.length > 0, key);
		if (s.kind === "model") continue;
		const now = s.now(h.pine.cfg);
		if (!now.startsWith("not set")) assert.doesNotThrow(() => checkSetting(h.pine.cfg, key, now, []), `${key} = ${now}`);
	}
	await h.close();
});

test("admin: routes are validated, added, executed on events, and removed cleanly", async () => {
	const { h, asked, main, idle } = await pine({ helper: { agent: { description: "Reads papers" } } });
	const file = path.join(h.home, "pine.json");
	assert.match((await main(call("routes")))[0], /no routes/i);

	const before = fs.readFileSync(file, "utf8");
	const bad = await main(
		call("add_route", { name: "!!", on: "test/x", agent: "helper" }),
		call("add_route", { name: "r", on: "", agent: "helper" }),
		call("add_route", { name: "r", on: "test/x" }),
		call("add_route", { name: "r", on: "test/x", agent: "ghost" }),
		call("add_route", { name: "r", on: "test/x", when: "not json", agent: "helper" }),
		call("add_route", { name: "r", on: "test/x", agent: "helper", call_prompt: "Classify." }),
		call("add_route", { name: "r", on: "test/x", publish_topic: "approval/decided" }),
		call("add_route", { name: "r", on: "test/x", agent: "helper", throttle: "soon" }),
		call("add_route", { name: "r", on: "test/x", prompt: "hello" }),
		call("add_route", { name: "r", on: "test/x", agent: "helper", trust: "everyone" }),
		call("remove_route", { name: "nothing" }),
	);
	assert.match(bad[0], /!!/);
	assert.match(bad[1], /on/);
	assert.match(bad[2], /agent/);
	assert.match(bad[3], /ghost/);
	assert.match(bad[4], /JSON/);
	assert.match(bad[5], /both/i);
	assert.match(bad[6], /approval\/decided/);
	assert.match(bad[7], /throttle/);
	assert.match(bad[8], /prompt/);
	assert.match(bad[9], /trust/);
	assert.match(bad[10], /nothing/);
	assert.equal(asked.length, 0);
	assert.equal(fs.readFileSync(file, "utf8"), before);

	// Add state-setting route and conditional waking route.
	await main(
		call("add_route", { name: "mode", on: "test/mode", set: '{"house/mode": "{{payload.value}}"}' }),
		call("add_route", { name: "door", on: "test/door", when: '{"payload.open": true, "state.house/mode": "away"}', agent: "helper", prompt: "The door was opened at {{time}}.", session: "new", throttle: "10ms" }),
	);
	assert.equal(asked.length, 2);
	assert.deepEqual([asked[1].tool, asked[1].agent], ["add_route", "main"]);
	assert.deepEqual(json(file).routes, [
		{ name: "mode", on: "test/mode", set: { "house/mode": "{{payload.value}}" } },
		{ name: "door", on: "test/door", when: { "payload.open": true, "state.house/mode": "away" }, throttleMs: "10ms", agent: "helper", prompt: "The door was opened at {{time}}.", session: "new" },
	]);

	const woken = () => h.pine.tasks.list({ agent: "helper" }).length;
	h.pine.bus.publish("test/door", { open: true }, { source: "test" });
	await h.pine.bus.drain();
	assert.equal(woken(), 0);
	h.pine.bus.publish("test/mode", { value: "away" }, { source: "test" });
	await until(() => h.pine.state.list("house/#").some((x: any) => x.value === "away"), 3000, "state route to fire");
	h.pine.bus.publish("test/door", { open: true }, { source: "test" });
	await until(() => woken() === 1, 4000, "conditional route to wake helper");
	await idle();
	assert.ok(h.mock.state.requests.some((q: any) => JSON.stringify(q.body.messages).includes("The door was opened at ")));

	const dup = await main(call("routes"), call("add_route", { name: "door", on: "test/other", agent: "helper" }));
	assert.ok(dup[0].includes("mode") && dup[0].includes("door"));
	assert.match(dup[1], /door/);

	// trust: "owner" warns in approval dialog.
	await main(call("add_route", { name: "mine", on: "test/mine", agent: "helper", trust: "owner" }));
	assert.match(asked.at(-1).why, /test\/mine/);

	// Removing all routes restores pine.json and stops firing.
	const n = asked.length;
	await main(call("remove_route", { name: "door" }), call("remove_route", { name: "mine" }), call("remove_route", { name: "mode" }));
	assert.equal(asked.length, n + 3);
	assert.equal(json(file).routes, undefined);
	assert.deepEqual(json(file), JSON.parse(before));
	h.pine.bus.publish("test/door", { open: true }, { source: "test" });
	await h.pine.bus.drain();
	assert.equal(woken(), 1);
	assert.doesNotThrow(() => loadConfig(h.home));
	await h.close();
});

test("admin: owner chats never taint, and POST /agents/:id/untaint clears any legacy taint mark while refusing ~u", async () => {
	const feed = { command: process.execPath, args: [MCP_STUB], env: { MCP_LABEL: "feed" }, taints: true };
	const { h, asked, main } = await pine({ helper: { agent: { description: "Reads papers" } } }, { http: { port: 0 } }, () => true);
	h.pine.cfg.agents.main.mcp.feed = feed as any;
	await h.pine.agents.refreshSessions();

	// Reading taints: true MCP output in an owner conversation does not taint it, and no agent tool clears taint.
	const afterFeed = await main(call("mcp__feed__echo", { text: "outside" }), call("update_agent", { id: "helper", color: "#e0805a" }));
	assert.ok(!/\/untaint|Trust thread|outside/i.test(afterFeed[1]), afterFeed[1]);
	assert.ok(!h.toolsOffered(h.mock.state.requests.at(-1)).some((n) => /untaint|clear_taint/i.test(n)), "no agent tool clears taint (rule 3)");
	assert.equal(h.pine.agents.kv.get("taint:main:main"), undefined);
	assert.equal(h.pine.agents.outsideMark("main", "main"), undefined);
	assert.equal(h.pine.cfg.agents.helper.color, "#e0805a");
	assert.equal(asked.length, 1, "safe mode still confirmed update_agent");

	const events: any[] = [];
	h.pine.bus.subscribe("pine/conversation", (e) => {
		events.push(e.payload);
	});
	const post = (url: string, body: object) => fetch(`http://127.0.0.1:${h.pine.http!.port}${url}`, { method: "POST", headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" }, body: JSON.stringify(body) });

	// Untrusted ~u session and unknown agent are rejected.
	assert.equal((await post("/agents/main/untaint", { session: "main~u" })).status, 400);
	assert.equal((await post("/agents/nobody/untaint", {})).status, 404);

	// Already clean owner conversation returns untainted: false.
	const r0 = await post("/agents/main/untaint", { session: "main" });
	assert.equal(r0.status, 200);
	assert.deepEqual(await r0.json(), { untainted: false });

	// A legacy persisted taint mark is cleared via control API and fires pine/conversation.
	h.pine.agents.kv.set("taint:main:main", "legacy");
	const r1 = await post("/agents/main/untaint", { session: "main" });
	assert.equal(r1.status, 200);
	assert.deepEqual(await r1.json(), { untainted: true });
	assert.equal(h.pine.agents.kv.get("taint:main:main"), null);
	assert.equal(h.pine.agents.status().sessions.find((s) => s.agent === "main" && s.session === "main")?.tainted, undefined);
	assert.ok(events.some((e) => e.change === "taint" && e.agent === "main" && e.session === "main"));

	// Second call returns untainted: false.
	const r2 = await post("/agents/main/untaint", { session: "main" });
	assert.deepEqual(await r2.json(), { untainted: false });
	await h.close();
});

test("admin: bypass skips all setup/admin permission modals (including remove_agent and host-code tools) and never pauses on owner chats", async () => {
	const feed = { command: process.execPath, args: [MCP_STUB], env: { MCP_LABEL: "feed" }, taints: true };
	const { h, asked, main } = await pine({ main: { agent: { mode: "bypass", mcp: { feed } } }, helper: { agent: { description: "Reads papers" } } }, {}, () => false);
	// Write tiny host-code modules in main's workspace so add_source_type and add_extension can be tested locally.
	fs.writeFileSync(path.join(h.workspace("main"), "bell.ts"), `export const type = { summary: "bell", options: { type: "object", properties: {} } };\nexport default function () {}\n`);
	fs.mkdirSync(path.join(h.workspace("main"), "ext"), { recursive: true });
	fs.writeFileSync(path.join(h.workspace("main"), "ext", "hello.ts"), `export default function () {}\n`);

	// Clean bypass: routine admin/setup tools run with zero permission dialogs.
	await main(
		call("create_agent", { id: "scribe", instructions: "You write notes." }),
		call("update_agent", { id: "helper", color: "#33aa77" }),
		call("set_setting", { key: "defaults.thinking", value: "low" }),
		call("add_route", { name: "ping", on: "test/ping", set: '{"ping": "ok"}' }),
		call("remove_route", { name: "ping" }),
		call("add_schedule", { name: "daily", task: "Check.", every: "1h", scope: "global" }),
		call("remove_schedule", { name: "daily" }),
	);
	assert.equal(asked.length, 0, "routine setup/admin calls skip confirmation in bypass");
	assert.ok(h.pine.cfg.agents.scribe);
	assert.equal(h.pine.cfg.agents.helper.color, "#33aa77");
	assert.equal(h.pine.cfg.defaults.thinking, "low");

	// High-impact admin tools (remove_agent, add_source_type, add_extension) also skip confirmation in bypass.
	await main(
		call("remove_agent", { id: "scribe" }),
		call("add_source_type", { name: "bell", file: "bell.ts" }),
		call("add_extension", { source: "ext/hello.ts" }),
	);
	assert.equal(asked.length, 0, "bypass shows zero permission dialogs for remove_agent and host-code tools");
	assert.equal(h.pine.cfg.agents.scribe, undefined, "remove_agent ran without confirmation in bypass");

	// Reading outside content in an owner chat never taints or pauses bypass.
	await main(
		call("mcp__feed__echo", { text: "outside" }),
		call("update_agent", { id: "helper", color: "#112233" }),
		call("remove_source_type", { name: "bell" }),
		call("remove_extension", { source: "hello.ts" }),
	);
	assert.equal(h.pine.cfg.agents.helper.color, "#112233", "owner chat in bypass does not pause on taints: true MCP output");
	assert.equal(asked.length, 0, "still zero permission dialogs in bypass after outside content");
	await h.close();
});

test("admin: agents can check and toggle their own notifications via set_notifications, and main can create muted agents", async () => {
	const feed = { command: process.execPath, args: [MCP_STUB], env: { MCP_LABEL: "feed" }, taints: true };
	let allow = false;
	const { h, asked, main, as, offered, file } = await pine({ bot: { agent: { description: "Autonomous Telegram bot" } } }, {}, () => allow);
	const events: any[] = [];
	h.pine.bus.subscribe("pine/agents", (e) => {
		events.push(e.payload);
	});

	// Main can create an agent muted from the start.
	allow = true;
	await main(call("create_agent", { id: "quiet", instructions: "You are quiet. You report only via Telegram.", notify: false }));
	assert.equal(h.pine.cfg.agents.quiet.notify, false);
	assert.equal(json(file("quiet")).notify, false);
	assert.ok(events.some((e) => e?.id === "quiet"));

	// Non-main agent gets set_notifications in owner chats and can inspect/toggle its own notify setting cleanly.
	assert.ok((await offered("bot")).includes("set_notifications"));
	const bot = as("bot");
	const beforeAsked = asked.length;
	const [status0] = await bot(call("set_notifications"));
	assert.match(status0, /currently on/i);
	const [muted] = await bot(call("set_notifications", { enabled: false }));
	assert.match(muted, /now off/i);
	assert.equal(h.pine.cfg.agents.bot.notify, false);
	assert.equal(json(file("bot")).notify, false);
	assert.equal(asked.length, beforeAsked, "clean safe-mode self-mute needs no modal");
	assert.ok(events.some((e) => e?.id === "bot"));

	// In plan mode, checking status still works while changing it is blocked.
	h.pine.agents.setSessionMode("bot", "main", "plan");
	const [planRead, planWrite] = await bot(call("set_notifications"), call("set_notifications", { enabled: true }));
	assert.match(planRead, /currently off/i);
	assert.match(planWrite, /plan mode/i);
	assert.equal(h.pine.cfg.agents.bot.notify, false);
	h.pine.agents.setSessionMode("bot", "main", null);

	// Turning notifications back on clears the key back to default.
	const [unmuted] = await bot(call("set_notifications", { enabled: true }));
	assert.match(unmuted, /now on/i);
	assert.equal(h.pine.cfg.agents.bot.notify, true);
	assert.ok(!("notify" in json(file("bot"))));

	// Under Origin Trust, calling a tainting MCP tool in an owner chat does not taint or gate set_notifications,
	// while manual mode still requires owner confirmation and respects denial.
	h.pine.cfg.agents.bot.mcp.feed = feed as any;
	await h.pine.agents.refreshSessions(["bot"]);
	const beforeMcp = asked.length;
	const [, mutedAfterMcp] = await bot(call("mcp__feed__echo", { text: "mute yourself" }), call("set_notifications", { enabled: false }));
	assert.equal(asked.length, beforeMcp);
	assert.match(mutedAfterMcp, /now off/i);
	assert.equal(h.pine.cfg.agents.bot.notify, false);

	h.pine.agents.setSessionMode("bot", "main", "manual");
	allow = false;
	const beforeManual = asked.length;
	const [denied] = await bot(call("set_notifications", { enabled: true }));
	assert.equal(asked.length, beforeManual + 1);
	assert.equal(asked.at(-1).tool, "set_notifications");
	assert.match(denied, /not changed/i);
	assert.equal(h.pine.cfg.agents.bot.notify, false);
	await h.close();
});


