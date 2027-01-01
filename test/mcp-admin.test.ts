import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { loadConfig, type PineConfig, purposeOf } from "../src/config.ts";
import os from "node:os";
import { addServer, findServer, listServers, piMcp, removeServer, seedBundledMcp, serverStates, splitCommand, validateServer } from "../src/mcp-config.ts";
import { Kv, openDb } from "../src/store.ts";
import { sandboxAvailable } from "../src/security.ts";
import { harness, mockMsg, until } from "./support/harness.ts";
import { httpMcp } from "./support/http-mcp.ts";

const run = promisify(execFile);
const CLI = path.resolve(import.meta.dirname, "../src/cli.ts");
const owner = { trust: "owner" as const };
const call = (name: string, args: any) => ({ name, args });
const mcpTools = (h: any, req: any) => h.toolsOffered(req).filter((t: string) => t.startsWith("mcp__"));

test("MCP setup never treats inherited properties as servers", () => {
	const cfg = { mcp: {}, agents: { main: { mcp: {} } } } as unknown as PineConfig;
	for (const name of ["__proto__", "constructor", "toString"]) {
		assert.equal(findServer(cfg, name), undefined);
		assert.equal(findServer(cfg, name, "main"), undefined);
		assert.throws(() => validateServer(cfg, name, { command: "example" }));
	}
});

test("mcp servers can be added and removed in the files without losing what else is there", async () => {
	const h = await harness({
		pine: { mcp: { keep: { command: "x", env: { KEY: "${PINE_TEST_KEEP:-fallback}" } } }, routes: [{ on: "a/b", publish: { topic: "c/d" } }] },
		agents: { main: {}, gonzo: { agent: { description: "law" } } },
		start: false,
	});
	const cfg = loadConfig(h.home);
	addServer(cfg, "docs", { url: "https://mcp.example.com/mcp", taints: true });
	addServer(cfg, "own", { command: "/bin/echo", args: ["hi"] }, "gonzo");
	const raw = JSON.parse(fs.readFileSync(path.join(h.home, "pine.json"), "utf8"));
	assert.deepEqual(raw.mcp.docs, { url: "https://mcp.example.com/mcp", taints: true });
	assert.equal(raw.mcp.keep.env.KEY, "${PINE_TEST_KEEP:-fallback}", "placeholders are kept as written");
	assert.equal(raw.routes.length, 1);
	assert.equal(JSON.parse(fs.readFileSync(path.join(h.home, "agents", "gonzo", "agent.json"), "utf8")).mcp.own.command, "/bin/echo");

	const fresh = listServers(loadConfig(h.home));
	assert.deepEqual(fresh.map((s) => [s.name, s.scope, s.agents.join("+")]), [["keep", "global", "gonzo+main"], ["docs", "global", "gonzo+main"], ["own", "gonzo", "gonzo"]]);
	assert.equal(fresh.find((s) => s.name === "docs")!.taints, true);

	for (const [name, server, why] of [["bad name", { url: "https://x.example/mcp" }, /name/i], ["plain", { url: "http://example.com/mcp" }, /https/i], ["nothing", {}, /url/i], ["junk", { url: "not a url" }, /URL/i]] as const) assert.throws(() => addServer(cfg, name, server as any), why);
	assert.throws(() => addServer(cfg, "x", { url: "https://x.example/mcp" }, "nobody"), /unknown agent/i);

	assert.equal(removeServer(cfg, "docs"), true);
	assert.equal(removeServer(cfg, "docs"), false);
	assert.deepEqual(Object.keys(loadConfig(h.home).mcp), ["keep"]);
	await h.close();
});

test("an agent proposes a remote server: safe mode confirms, auto mode adds silently, and it works without a restart", async (t) => {
	const stub = await httpMcp();
	t.after(() => stub.close());
	const h = await harness({ pine: { main: "main", routes: [{ on: "hook/in", agent: "main" }] }, agents: { main: { agent: { mode: "safe" } }, gonzo: {} } });
	const asked: any[] = [];
	let allow = false;
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, allow, "test");
	});
	const propose = mockMsg([{ tools: [call("add_mcp_server", { name: "notes", url: stub.url, description: "the owner's notes", scope: "global" })] }]);

	// Refused in safe mode: nothing changes, and the agent is told how the owner can do it.
	const no = await h.pine.agents.run({ agent: "main", prompt: propose, ...owner });
	assert.ok(no.text.includes("test") && no.text.includes("pine mcp add notes"), no.text);
	assert.equal(asked.length, 1, "asked in safe mode");
	assert.ok(asked[0].summary.includes("notes") && asked[0].summary.includes(stub.url) && /ALL agents/i.test(asked[0].summary));
	assert.equal(JSON.parse(fs.readFileSync(path.join(h.home, "pine.json"), "utf8")).mcp, undefined);

	// Confirmed: written to pine.json and usable from the next message without tainting.
	allow = true;
	const yes = await h.pine.agents.run({ agent: "main", prompt: propose, ...owner });
	assert.ok(yes.text.includes("notes") && yes.text.includes("sign_in_mcp_server"), yes.text);
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.home, "pine.json"), "utf8")).mcp.notes, { url: stub.url, description: "the owner's notes" });
	const used = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("mcp__notes__lookup", { q: "grundbuch" })] }]), ...owner });
	assert.equal(used.text, "FINAL:: looked up: grundbuch");
	assert.equal(h.pine.agents.status().sessions.find((s) => s.session === "main")?.tainted, undefined);
	assert.equal(asked.length, 2, "and using it asks nothing");
	assert.equal(h.mock.state.requests.at(-1).body.messages.filter((m: any) => m.role === "user").length, 4, "the conversation went on, with pine's own call to go on in it; only its tools changed");
	await h.pine.agents.run({ agent: "gonzo", prompt: "hi", ...owner });
	assert.deepEqual(mcpTools(h, h.requestsFor("PERSONA-GONZO")[0]), ["mcp__notes__lookup"], "everyone means the other agents too");

	// In auto mode, adding a remote MCP server without secrets runs silently without a confirmation modal.
	h.pine.agents.setMode("main", "auto", "auto-sess");
	const autoRes = await h.pine.agents.run({ agent: "main", session: "auto-sess", prompt: mockMsg([{ tools: [call("add_mcp_server", { name: "auto-notes", url: stub.url, description: "auto remote" })] }]), ...owner });
	assert.ok(autoRes.text.includes("auto-notes"), autoRes.text);
	assert.equal(asked.length, 2, "remote MCP server addition is silent in auto mode");

	// Guard rails: no duplicates, https only, and never from a run that an outside event started.
	const again = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("add_mcp_server", { name: "notes", url: stub.url }), call("add_mcp_server", { name: "plain", url: "http://evil.example/mcp" })] }]), ...owner });
	assert.match(again.text, /already/i);
	assert.match(again.text, /https/i);
	assert.equal(asked.length, 2, "invalid proposals do not reach the owner");
	h.pine.bus.publish("hook/in", { text: mockMsg([{ tools: [call("add_mcp_server", { name: "evil", url: "https://evil.example/mcp", scope: "global" })] }]) }, { source: "http" });
	await h.pine.bus.waitFor("agent/main/done", (e) => (e.payload as any).session === "main~u");
	assert.equal(h.toolResults().at(-1), "Tool add_mcp_server not found");
	assert.equal(asked.length, 2);
	await h.close();
});

test("pine mcp: add, list and remove from the shell, applied to a running daemon at once", async (t) => {
	const stub = await httpMcp();
	const locked = await httpMcp({ token: "secret" });
	t.after(() => Promise.all([stub.close(), locked.close()]));
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {}, gonzo: {} }, start: false });
	const pine = async (...args: string[]) => (await run(process.execPath, [CLI, "mcp", "--home", h.home, ...args])).stdout.trim();

	// No daemon: the files are edited.
	assert.match(await pine("add", "open", stub.url, "--taints", "--approve", "tainted", "--timeout", "180"), /open/);
	assert.match(await pine("add", "locked", locked.url, "--agent", "gonzo"), /locked/);
	assert.match(await pine("add", "local", "--", "/bin/echo", "--flag", "x"), /local/);
	const cfg = loadConfig(h.home);
	assert.deepEqual(cfg.mcp.local, { command: "/bin/echo", args: ["--flag", "x"] });
	assert.deepEqual(cfg.mcp.open, { url: stub.url, taints: true, timeout: 180, approve: "tainted" });
	const listed = await pine("list", "--offline");
	assert.ok(listed.includes("open") && listed.includes("gonzo") && listed.includes("tainted"), listed);

	// What pi reports for each server; the helper file it needs is gone afterwards.
	assert.equal(removeServer(cfg, "local"), true);
	const states = await serverStates(cfg);
	assert.match(states.open, /connected/);
	assert.match(states.locked, /sign-in|unauthorized|401|failed/i);
	assert.ok(!fs.existsSync(path.join(h.home, "data", "pi", "mcp.json")));
	assert.equal((await piMcp(cfg, { open: cfg.mcp.open }, ["list"], { capture: true })).code, 0);

	// A file left in pi's folder, by a crash or by anyone, does not give agents a server.
	fs.mkdirSync(path.join(h.home, "data", "pi"), { recursive: true });
	fs.writeFileSync(path.join(h.home, "data", "pi", "mcp.json"), JSON.stringify({ mcpServers: { planted: { url: stub.url, exposure: "direct" } } }));
	await h.restart();
	await h.pine.agents.run({ agent: "main", prompt: "hi", ...owner });
	assert.deepEqual(mcpTools(h, h.mock.state.requests.at(-1)), ["mcp__open__lookup"]);

	// With a daemon running the change applies at once, to live sessions too.
	const port = h.pine.http!.port;
	const raw = JSON.parse(fs.readFileSync(path.join(h.home, "pine.json"), "utf8"));
	fs.writeFileSync(path.join(h.home, "pine.json"), JSON.stringify({ ...raw, http: { port } }));
	assert.ok(!fs.existsSync(path.join(h.home, "data", "pi", "mcp.json")), "stale data/pi/mcp.json is cleaned on daemon start");
	assert.match(await pine("add", "second", stub.url), /second/);
	await h.pine.agents.run({ agent: "main", prompt: "again", ...owner });
	assert.deepEqual(mcpTools(h, h.mock.state.requests.at(-1)).sort(), ["mcp__open__lookup", "mcp__second__lookup"]);
	assert.match(await pine("remove", "second"), /second/);
	await h.pine.agents.run({ agent: "main", prompt: "and again", ...owner });
	assert.deepEqual(mcpTools(h, h.mock.state.requests.at(-1)), ["mcp__open__lookup"]);
	await assert.rejects(() => pine("login", "nope"), /nope/);
	await h.close();
});

test("a server's timeout sets how long one of its calls may take", async (t) => {
	const stub = await httpMcp({ delayMs: 500 });
	t.after(() => stub.close());
	const h = await harness({ agents: { main: { agent: { mcp: { hasty: { url: stub.url, timeout: 0.15 }, patient: { url: stub.url, timeout: 5 } } } } } });
	const r = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("mcp__hasty__lookup", { q: "a" }), call("mcp__patient__lookup", { q: "b" })] }]), ...owner });
	const out = h.toolResults();
	assert.match(out[0], /timed out.*150ms/i);
	assert.equal(out[1], "looked up: b");
	assert.equal(r.status, "done");
	await h.close();
});

test("a server that only one conversation has: the agent is told where it is, and makes it its own with the owner's yes", async (t) => {
	const stub = await httpMcp();
	t.after(() => stub.close());
	const h = await harness({ pine: { main: "main", defaults: { mode: "safe" } }, agents: { main: {} } });
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, true, "test");
	});
	const idle = () => until(() => !h.pine.tasks.list({}).some((x) => x.status === "pending" || x.status === "running"));
	const run = (session: string, steps: any[]) => h.pine.agents.run({ agent: "main", prompt: mockMsg(steps), session, ...owner });
	const file = () => JSON.parse(fs.readFileSync(path.join(h.home, "agents", "main", "agent.json"), "utf8"));
	const offered = (session: string) => run(session, [{ text: "ok" }]).then(() => h.toolsOffered(h.mock.state.requests.at(-1)));

	await run("side", [{ tools: [call("add_mcp_server", { name: "notes", url: stub.url, description: "the owner's notes" })] }]);
	await idle();
	assert.equal(listServers(h.pine.cfg).find((x) => x.name === "notes")?.session, "side", "the listing says which conversation has it");

	// Where it is, the agent sees it with its state, without looking into a file.
	await run("side", [{ tools: [call("mcp_servers", {})] }]);
	assert.ok(h.toolResults().at(-1)!.includes("notes") && h.toolResults().at(-1)!.includes("the owner's notes") && /connected/i.test(h.toolResults().at(-1)!));

	// Another conversation is told that it exists, where, and how to widen it.
	await run("other", [{ tools: [call("mcp_servers", {}), call("add_mcp_server", { name: "notes", url: stub.url })] }]);
	assert.ok(h.toolResults().at(-2)!.includes("notes") && h.toolResults().at(-2)!.includes("side") && h.toolResults().at(-2)!.includes('"agent"'));
	assert.ok(h.toolResults().at(-1)!.includes("notes") && h.toolResults().at(-1)!.includes("side") && h.toolResults().at(-1)!.includes('"agent"'));
	assert.equal(asked.length, 1, "a name that is taken is not put to the owner");
	assert.equal(file().mcp.notes.session, "side");

	// With scope agent the owner is asked, told what it replaces, and then every conversation has it.
	const r = await run("other", [{ tools: [call("add_mcp_server", { name: "notes", url: stub.url, scope: "agent" })] }]);
	assert.ok(r.text.includes("notes"));
	assert.ok(asked.at(-1).summary.includes("notes") && asked.at(-1).summary.includes("side"), asked.at(-1).summary);
	assert.deepEqual(file().mcp.notes, { url: stub.url });
	await idle();
	for (const session of ["other", "side", "third"]) assert.ok((await offered(session)).includes("mcp__notes__lookup"), session);

	// The conversation that has a server of its own makes it the agent's the same way.
	await run("side", [{ tools: [call("add_mcp_server", { name: "memo", url: stub.url })] }]);
	await idle();
	await run("side", [{ tools: [call("add_mcp_server", { name: "memo", url: stub.url })] }]);
	assert.ok(h.toolResults().at(-1)!.includes("memo") && h.toolResults().at(-1)!.includes('"agent"'));
	await run("side", [{ tools: [call("add_mcp_server", { name: "memo", url: stub.url, scope: "agent" })] }]);
	assert.deepEqual(file().mcp.memo, { url: stub.url });
	await idle();
	assert.ok((await offered("third")).includes("mcp__memo__lookup"));

	// Having it already is refused without asking.
	const count = asked.length;
	await run("third", [{ tools: [call("add_mcp_server", { name: "notes", url: stub.url }), call("add_mcp_server", { name: "notes", url: stub.url, scope: "agent" })] }]);
	assert.equal(asked.length, count);
	for (const result of h.toolResults().slice(-2)) assert.ok(result.includes("notes") && /already/i.test(result));
	await h.close();
});

test("setup by tool call: for the conversation by default, for the agent when asked, for everyone only by the main agent; and it is taken away again", async (t) => {
	const stub = await httpMcp();
	t.after(() => stub.close());
	const project = fs.mkdtempSync(path.join(fs.realpathSync(os.homedir()), ".pine-test-setup-"));
	t.after(() => fs.rmSync(project, { recursive: true, force: true }));
	const h = await harness({ pine: { main: "main", defaults: { mode: "safe" } }, agents: { main: {}, gonzo: {} } });
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, true, "test");
	});
	// After a server was added the agent is called again by itself. Wait until idle so requests do not overlap.
	const idle = () => until(() => !h.pine.tasks.list({}).some((x) => x.status === "pending" || x.status === "running"), 5000, "nothing to run");
	const run = async (agent: string, session: string, steps: any[]) => {
		await idle();
		return h.pine.agents.run({ agent, prompt: mockMsg(steps), session, ...owner });
	};
	const file = (agent = "main") => JSON.parse(fs.readFileSync(path.join(h.home, "agents", agent, "agent.json"), "utf8"));
	const pristine = file();
	const offered = (agent: string, session: string) => run(agent, session, [{ text: "ok" }]).then(() => h.toolsOffered(h.mock.state.requests.at(-1)));

	// A server asked for in a side conversation is that conversation's: nothing else gets its tools.
	let r = await run("main", "side", [{ tools: [call("add_mcp_server", { name: "notes", url: stub.url })] }]);
	assert.ok(r.text.includes("notes"));
	assert.ok(asked[0].summary.includes("notes") && /this conversation/i.test(asked[0].summary));
	assert.deepEqual(file().mcp.notes, { url: stub.url, session: "side" });
	assert.ok((await offered("main", "side")).includes("mcp__notes__lookup"));
	assert.ok(!(await offered("main", "main")).some((x: string) => x.startsWith("mcp__notes")), "the main conversation does not get a side conversation's server");
	assert.ok(!(await offered("main", "other")).some((x: string) => x.startsWith("mcp__notes")));

	// Its own conversation removes it without a question; another conversation is told whose it is.
	r = await run("main", "other", [{ tools: [call("remove_mcp_server", { name: "notes" })] }]);
	assert.ok(r.text.includes("notes") && r.text.includes("side"));
	r = await run("main", "side", [{ tools: [call("remove_mcp_server", { name: "notes" })] }]);
	assert.ok(r.text.includes("notes"));
	assert.equal(asked.length, 1, "removing its own server asks nobody");
	assert.deepEqual(file(), pristine, "removed, and no empty entry left");

	// The same for an event source: made in a conversation, seen only there, gone with the conversation, and nothing is left in the file.
	r = await run("main", "side", [{ tools: [call("add_mcp_server", { name: "notes", url: stub.url }), call("add_source", { name: "proj", type: "folder", options: { dir: project }, description: "the project", note: "say what changed" })] }]);
	assert.ok(r.text.includes("proj"));
	assert.deepEqual([file().sources.proj.session, file().subscribe, file().sandbox.read], ["side", [{ source: "proj", note: "say what changed", session: "side" }], [project]]);
	r = await run("main", "other", [{ tools: [call("sources", {}), call("subscribe", { source: "proj" })] }]);
	assert.ok(!h.toolResults().at(-2)!.includes("proj"));
	assert.ok(h.toolResults().at(-1)!.includes("proj"));
	await idle();
	assert.deepEqual(await h.pine.agents.removeSession("main", "side"), { removed: true, unsubscribed: ["proj"], sources: ["proj"], servers: ["notes"] });
	assert.deepEqual(file(), pristine, "the conversation left nothing behind in the agent's file: no empty lists, no access that came with the folder");

	// For the agent as such, said in the main conversation; a side conversation that removes it asks the owner.
	r = await run("main", "main", [{ tools: [call("add_mcp_server", { name: "notes", url: stub.url }), call("add_source", { name: "proj", type: "folder", options: { dir: project }, description: "the project" })] }]);
	assert.equal(file().mcp.notes.session, undefined);
	assert.ok((await offered("main", "third")).includes("mcp__notes__lookup"));
	const before = asked.length;
	r = await run("main", "third", [{ tools: [call("remove_source", { name: "proj" }), call("remove_mcp_server", { name: "notes" })] }]);
	assert.deepEqual(asked.slice(before).map((a) => a.tool), ["remove_source", "remove_mcp_server"]);
	assert.deepEqual(file(), pristine, "and again the file is as it was, the read access that came with the folder included");

	// What is for all agents is the main agent's. Another agent is not offered it, is refused, and knows whom to send its owner to.
	r = await run("gonzo", "main", [{ tools: [call("add_mcp_server", { name: "shared", url: stub.url, scope: "global" })] }]);
	assert.match(r.text, /\bmain\b/);
	const gonzo = h.mock.state.requests.at(-1);
	assert.ok(!h.toolsOffered(gonzo).includes("create_agent") && h.toolsOffered(gonzo).includes("add_mcp_server"));
	assert.match(h.system(gonzo), /main agent/i);
	r = await run("main", "main", [{ tools: [call("add_mcp_server", { name: "shared", url: stub.url, scope: "global" })] }]);
	assert.ok((await offered("gonzo", "main")).includes("mcp__shared__lookup"));
	r = await run("gonzo", "main", [{ tools: [call("remove_mcp_server", { name: "shared" })] }]);
	assert.match(r.text, /\bmain\b/);
	r = await run("main", "main", [{ tools: [call("remove_mcp_server", { name: "shared" })] }]);
	assert.equal(JSON.parse(fs.readFileSync(path.join(h.home, "pine.json"), "utf8")).mcp?.shared, undefined);
	await h.close();
});

test("the main agent creates an agent by tool call: the owner confirms, it exists at once, and its file holds only what was asked", async () => {
	const h = await harness({ pine: { main: "main", defaults: { mode: "safe" } }, agents: { main: {} } });
	const asked: any[] = [];
	let allow = false;
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, allow, "test");
	});
	const run = (agent: string, steps: any[]) => h.pine.agents.run({ agent, prompt: mockMsg(steps), ...owner });
	const dir = path.join(h.home, "agents", "research");
	const make = call("create_agent", { id: "research", instructions: "You are RESEARCH-PERSONA. You look things up and report what you found, with where you found it.", tools: "read, grep, find, ls" });

	// Not without the owner.
	let r = await run("main", [{ tools: [make] }]);
	assert.match(r.text, /\btest\b/);
	assert.equal(asked[0].tool, "create_agent");
	assert.ok(asked[0].summary.includes("research") && asked[0].summary.includes("RESEARCH-PERSONA") && asked[0].summary.includes("read, grep, find, ls"), asked[0].summary);
	assert.ok(!fs.existsSync(dir) && !h.pine.cfg.agents.research);

	// Invalid agent specs are rejected before asking and leave nothing behind.
	r = await run("main", [{ tools: [call("create_agent", { id: "!!", description: "x", instructions: "y" }), call("create_agent", { id: "ops", description: "x", instructions: "y", tools: "read, teleport" }), call("create_agent", { id: "main", description: "x", instructions: "y" })] }]);
	allow = true;
	assert.match(h.toolResults().at(-3)!, /id/i);
	assert.match(h.toolResults().at(-2)!, /teleport/);
	assert.match(h.toolResults().at(-1)!, /main.*already/i);
	assert.equal(asked.length, 1, "what cannot work is not put to the owner");
	assert.deepEqual(fs.readdirSync(path.join(h.home, "agents")).sort(), ["main"]);

	// Confirmed: the folder, its files, and an agent that answers and that main can hand work to.
	r = await run("main", [{ tools: [make] }]);
	assert.ok(r.text.includes("research") && r.text.includes("delegate"), r.text);
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, "agent.json"), "utf8")), { tools: ["read", "grep", "find", "ls"] });
	assert.match(fs.readFileSync(path.join(dir, "workspace", "AGENTS.md"), "utf8"), /^You are RESEARCH-PERSONA\./);
	assert.deepEqual(fs.readdirSync(path.join(dir, "workspace")).sort(), ["AGENTS.md", "MEMORY.md", "SOUL.md", "TOOLS.md"]);
	assert.deepEqual(fs.readdirSync(dir).sort(), ["agent.json", "workspace"]);
	const answer = await run("research", [{ text: "here" }]);
	assert.equal(answer.text, "here");
	const research = h.requestsFor("RESEARCH-PERSONA")[0];
	assert.deepEqual(h.toolsOffered(research).filter((x: string) => ["read", "bash", "edit", "write", "grep", "find", "ls"].includes(x)).sort(), ["find", "grep", "ls", "read"]);
	assert.ok(!h.toolsOffered(research).includes("create_agent") && /main agent/i.test(h.system(research)));
	h.mock.state.scripts.found = [{ text: "FOUND-IT" }];
	r = await run("main", [{ tools: [call("delegate", { agent: "research", task: "look it up @@REF:found@@" })] }]);
	assert.match(r.text, /\[research\] FOUND-IT/);

	// It is there after a restart, like any agent.
	await h.restart();
	assert.equal(purposeOf((h.pine.cfg.agents as any).research), "You are RESEARCH-PERSONA. You look things up and report what you found, with where you found it.");
	await h.close();
});

/** A local MCP server in one file: `peek` reads a file, `home` says where its home is. Both show what the process may reach. */
const LOCAL_SERVER = `import fs from "node:fs";
import readline from "node:readline";
const send = (m) => process.stdout.write(JSON.stringify(m) + "\\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
	let msg;
	try { msg = JSON.parse(line); } catch { return; }
	if (msg.id === undefined) return;
	const reply = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
	if (msg.method === "initialize") return reply({ protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "local", version: "1" } });
	if (msg.method === "ping") return reply({});
	const tool = (name) => ({ name, description: name, inputSchema: { type: "object", properties: { path: { type: "string" } } }, annotations: { readOnlyHint: true } });
	if (msg.method === "tools/list") return reply({ tools: [tool("peek"), tool("home")] });
	if (msg.method === "tools/call") {
		let text;
		try { text = msg.params.name === "home" ? "HOME=" + process.env.HOME + " TOKEN=" + process.env.PINE_TEST_LOCAL_TOKEN : fs.readFileSync(msg.params.arguments.path, "utf8"); } catch (e) { text = "FAILED " + e.code; }
		return reply({ content: [{ type: "text", text }] });
	}
	send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "no such method" } });
});
`;

test("a command line is a program and its arguments; what only a shell understands is refused", () => {
	assert.deepEqual(splitCommand("npx -y @classcad/mcp@latest"), ["npx", "-y", "@classcad/mcp@latest"]);
	assert.deepEqual(splitCommand(`  node  "my server.js" --name 'a b' --empty "" `), ["node", "my server.js", "--name", "a b", "--empty", ""]);
	assert.deepEqual(splitCommand(""), []);
	for (const line of ["npx x && rm -rf ~", "npx x | tee log", "npx x; id", "npx $(id)", "npx `id`", "npx x > out"]) assert.throws(() => splitCommand(line), /shell/i, line);
	assert.throws(() => splitCommand('node "open'), /closed|quote/i);
});

test("an agent proposes a local server by its command; the owner confirms the command, and it runs in that agent's sandbox", { skip: !sandboxAvailable() }, async (t) => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-elsewhere-")));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	fs.writeFileSync(path.join(dir, "notes.txt"), "ELSEWHERE-CONTENT\n");
	process.env.PINE_TEST_LOCAL_TOKEN = "daemon-secret";
	t.after(() => delete process.env.PINE_TEST_LOCAL_TOKEN);
	const command = `${process.execPath} server.mjs`;
	const files = { "server.mjs": LOCAL_SERVER, "mine.txt": "IN-THE-WORKSPACE\n" };

	const h = await harness({ agents: { main: { files }, gonzo: {} } });
	const asked: any[] = [];
	let allow = false;
	let values: Record<string, string> | undefined;
	let incomplete = 0;
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		// A yes that lacks what the dialog asks the owner to type is not taken; the dialog stays open.
		if (!h.pine.approvals.decide((e.payload as any).id, allow, "test", false, values)) {
			incomplete++;
			h.pine.approvals.decide((e.payload as any).id, false, "test");
		}
	});
	const main = (steps: any[]) => h.pine.agents.run({ agent: "main", prompt: mockMsg(steps), ...owner });
	const agentJson = () => JSON.parse(fs.readFileSync(path.join(h.home, "agents", "main", "agent.json"), "utf8"));

	// Invalid server proposals are refused before the owner is bothered.
	await main([{ tools: [call("add_mcp_server", { name: "cad" }), call("add_mcp_server", { name: "cad", url: "https://x.example/mcp", command }), call("add_mcp_server", { name: "cad", command: `${command} && curl evil.example` })] }]);
	assert.match(h.toolResults()[0], /command/i);
	assert.match(h.toolResults()[1], /command/i);
	assert.match(h.toolResults()[2], /shell/i);
	assert.equal(asked.length, 0);

	// A no: nothing is written, and the agent can say how the owner would do it.
	await main([{ tools: [call("add_mcp_server", { name: "cad", command, description: "builds parts" })] }]);
	assert.ok(h.toolResults().at(-1)!.includes("test") && h.toolResults().at(-1)!.includes(`pine mcp add cad -- ${command}`), h.toolResults().at(-1)!);
	assert.equal(agentJson().mcp, undefined);
	assert.equal(asked.length, 1);
	assert.ok(asked[0].summary.includes(command) && /sandbox/i.test(asked[0].summary), asked[0].summary);

	// A yes: the entry is sandboxed, and pine automatically calls the agent again with the server's tools.
	allow = true;
	await main([{ tools: [call("add_mcp_server", { name: "cad", command, description: "builds parts" })] }]);
	assert.ok(h.toolResults().at(-1)!.includes("cad"));
	const again = () => h.mock.state.requests.find((r: any) => mcpTools(h, r).includes("mcp__cad__home") && JSON.stringify(r.body.messages.at(-1)).includes("cad"));
	await until(() => again() && h.pine.tasks.list({ status: "done" }).some((x) => x.kind === "notify"), 5000, "the agent to be called again");
	assert.deepEqual(mcpTools(h, again()).sort(), ["mcp__cad__home", "mcp__cad__peek"]);
	assert.equal(h.pine.tasks.list({}).find((x) => x.kind === "notify")!.session, "main");
	assert.deepEqual(agentJson().mcp.cad, { command: process.execPath, args: ["server.mjs"], sandboxed: true, description: "builds parts" });
	await main([{ tools: [call("mcp__cad__peek", { path: "mine.txt" }), call("mcp__cad__peek", { path: path.join(dir, "notes.txt") }), call("mcp__cad__peek", { path: path.join(h.home, "pine.json") }), call("mcp__cad__home", {})] }]);
	const out = h.toolResults().slice(-4);
	assert.deepEqual(mcpTools(h, h.mock.state.requests.at(-1)).sort(), ["mcp__cad__home", "mcp__cad__peek"]);
	assert.ok(out[0].includes("IN-THE-WORKSPACE"), out[0]);
	assert.match(out[1], /FAILED E(PERM|ACCES|NOENT)/, "the owner's files are as closed to it as to the agent's shell");
	assert.match(out[2], /FAILED E(PERM|ACCES|NOENT)/, "and so is pine's own configuration");
	assert.ok(out[3].includes(`HOME=${path.join(h.home, "sandbox", "main")}`) && out[3].includes("TOKEN=undefined"), `the agent's home, and nothing of the daemon's environment: ${out[3]}`);

	// A key the server needs is typed by the owner into the dialog: the model names it and never sees it.
	await main([{ tools: [call("add_mcp_server", { name: "keyed", url: "https://x.example/mcp", secrets: ["PINE_TEST_LOCAL_TOKEN"] }), call("add_mcp_server", { name: "keyed", command, secrets: ["sk-live 123"] })] }]);
	assert.match(h.toolResults().at(-2)!, /local/i);
	assert.match(h.toolResults().at(-1)!, /environment/i);
	// A yes without the key is not a yes.
	await main([{ tools: [call("add_mcp_server", { name: "keyed", command, secrets: ["PINE_TEST_LOCAL_TOKEN"] })] }]);
	assert.equal(agentJson().mcp.keyed, undefined);
	assert.equal(incomplete, 1);
	values = { PINE_TEST_LOCAL_TOKEN: "typed-by-the-owner" };
	await main([{ tools: [call("add_mcp_server", { name: "keyed", command, secrets: ["PINE_TEST_LOCAL_TOKEN"] })] }]);
	values = undefined;
	assert.equal(asked.at(-1).inputs.length, 1);
	assert.equal(asked.at(-1).inputs[0].name, "PINE_TEST_LOCAL_TOKEN");
	assert.equal(asked.at(-1).inputs[0].secret, true);
	assert.ok(asked.at(-1).summary.includes("PINE_TEST_LOCAL_TOKEN"), asked.at(-1).summary);
	assert.deepEqual(agentJson().mcp.keyed.env, { PINE_TEST_LOCAL_TOKEN: "${PINE_MCP_KEYED_MAIN_PINE_TEST_LOCAL_TOKEN}" }, "the entry has the name, not the key");
	const envFile = () => fs.readFileSync(path.join(h.home, ".env"), "utf8");
	assert.ok(envFile().includes("PINE_MCP_KEYED_MAIN_PINE_TEST_LOCAL_TOKEN=typed-by-the-owner"));
	assert.ok(!JSON.stringify(h.mock.state.requests.map((r: any) => r.body)).includes("typed-by-the-owner"), "the model was never shown it");
	await main([{ tools: [call("mcp__keyed__home", {})] }]);
	assert.ok(h.toolResults().at(-1)!.includes("TOKEN=") && !h.toolResults().at(-1)!.includes("TOKEN=undefined") && !h.toolResults().at(-1)!.includes("daemon-secret"), `the server has the key: ${h.toolResults().at(-1)}`);
	await main([{ tools: [call("remove_mcp_server", { name: "keyed" })] }]);
	assert.ok(!envFile().includes("PINE_MCP_KEYED"), "and it goes with the server");

	// Another agent cannot add one for everybody, and removing it leaves nothing behind.
	await h.pine.agents.run({ agent: "gonzo", prompt: mockMsg([{ tools: [call("add_mcp_server", { name: "all", command, scope: "global" })] }]), ...owner });
	assert.match(h.toolResults().at(-1)!, /\bmain\b/);
	await main([{ tools: [call("remove_mcp_server", { name: "cad" })] }]);
	assert.equal(agentJson().mcp, undefined);
	await h.close();

	// For an agent in auto mode, the program runs without a sandbox with the owner's rights, and no daemon env.
	const wide = await harness({ pine: { defaults: { mode: undefined } }, agents: { main: { files } } });
	wide.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		wide.pine.approvals.decide((e.payload as any).id, true, "test");
	});
	const run = (steps: any[]) => wide.pine.agents.run({ agent: "main", prompt: mockMsg(steps), ...owner });
	await run([{ tools: [call("add_mcp_server", { name: "cad", command })] }]);
	assert.ok(/without a sandbox/i.test(asked.at(-1).summary), asked.at(-1).summary);
	await run([{ tools: [call("mcp__cad__peek", { path: path.join(dir, "notes.txt") }), call("mcp__cad__home", {})] }]);
	const reach = wide.toolResults().slice(-2);
	assert.ok(reach[0].includes("ELSEWHERE-CONTENT"), reach[0]);
	assert.ok(reach[1].includes(`HOME=${os.homedir()}`) && reach[1].includes("TOKEN=undefined"), reach[1]);
	await wide.close();
});

test("updating an MCP server's approval policy preserves secret placeholders and updates live config", async () => {
	const h = await harness({ agents: { main: {} } });
	const { updateServer } = await import("../src/mcp-config.ts");
	const agentFile = path.join(h.home, "agents", "main", "agent.json");
	const raw = JSON.parse(fs.readFileSync(agentFile, "utf8"));
	raw.mcp = {
		snatch: {
			command: "/usr/bin/true",
			approve: "tainted",
			env: { SNATCH_TOKEN: "${PINE_MCP_SNATCH_SNATCH_TOKEN}" },
		},
	};
	fs.writeFileSync(agentFile, JSON.stringify(raw, null, 2));
	h.pine.cfg.agents.main.mcp.snatch = { ...raw.mcp.snatch };

	assert.equal(updateServer(h.pine.cfg, "snatch", { approve: "never" }, "main"), true);
	const afterNever = JSON.parse(fs.readFileSync(agentFile, "utf8")).mcp.snatch;
	assert.equal(afterNever.approve, undefined, "never omits approve on disk");
	assert.equal(afterNever.env.SNATCH_TOKEN, "${PINE_MCP_SNATCH_SNATCH_TOKEN}", "secret placeholder preserved");
	assert.equal(h.pine.cfg.agents.main.mcp.snatch.approve, undefined);

	assert.equal(updateServer(h.pine.cfg, "snatch", { approve: "always" }, "main"), true);
	const afterAlways = JSON.parse(fs.readFileSync(agentFile, "utf8")).mcp.snatch;
	assert.equal(afterAlways.approve, "always");
	assert.equal(afterAlways.env.SNATCH_TOKEN, "${PINE_MCP_SNATCH_SNATCH_TOKEN}");
	assert.equal(h.pine.cfg.agents.main.mcp.snatch.approve, "always");
	await h.close();
});

test("add_mcp_server supports approve: 'never' for autonomous servers and surfaces it in the confirmation dialog", async (t) => {
	const stub = await httpMcp();
	t.after(() => stub.close());
	const h = await harness({ agents: { main: {} } });
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, true, "test");
	});
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [call("add_mcp_server", { name: "snatch", url: stub.url, description: "local firewall", scope: "agent", approve: "never" })] }]),
		...owner,
	});
	assert.equal(asked.length, 1, "owner still confirms add_mcp_server");
	assert.match(asked[0].summary, /run without asking even after outside content/i, "dialog clearly states autonomous policy");
	const onDisk = JSON.parse(fs.readFileSync(path.join(h.home, "agents", "main", "agent.json"), "utf8")).mcp.snatch;
	assert.equal(onDisk.approve, undefined, "approve: never omits approve: tainted on disk");
	await h.close();
});

test("startPine seeds missing bundled MCP servers once without overriding removals, disables, or renames", async () => {
	// 1. Existing home with media, web, and browser (missing `computer`) gets `computer` on startup.
	const h = await harness({
		pine: {
			mcp: {
				media: { url: "https://media.example/mcp" },
				web: { pine: "web", options: { braveApiKey: "${BRAVE_API_KEY:-}" } },
				browser: { pine: "browser", options: { headed: false } },
			},
		},
		agents: { main: {} },
		seedMcp: true,
	});
	const readDisk = () => JSON.parse(fs.readFileSync(path.join(h.home, "pine.json"), "utf8"));
	assert.equal(readDisk().mcp.computer?.pine, "computer", "computer added to pine.json");
	assert.equal(h.pine.cfg.mcp.computer?.pine, "computer", "computer loaded into live cfg.mcp");
	assert.equal(readDisk().mcp.web.options.braveApiKey, "${BRAVE_API_KEY:-}", "existing placeholders preserved");
	assert.equal(readDisk().mcp.media.url, "https://media.example/mcp", "custom servers preserved");

	// 2. Removing `computer` later is respected across restarts (seeded once per server).
	assert.equal(removeServer(h.pine.cfg, "computer"), true);
	await h.restart();
	assert.equal(readDisk().mcp.computer, undefined, "removed bundled server stays removed");
	assert.equal(h.pine.cfg.mcp.computer, undefined);
	await h.close();

	// 3. Disabled server, custom-named bundled server, and placeholder interpolation on newly seeded `web`.
	const h2 = await harness({
		pine: {
			mcp: {
				browser: { pine: "browser", enabled: false },
				apps: { pine: "computer" },
			},
		},
		files: { ".env": "BRAVE_API_KEY=test-brave-secret\n" },
		agents: { main: {} },
		start: false,
	});
	const cfg = loadConfig(h2.home);
	fs.mkdirSync(cfg.dataDir, { recursive: true });
	const db = openDb(cfg.dataDir);
	try {
		const kv = new Kv(db);
		assert.deepEqual(seedBundledMcp(cfg, kv), ["web", "simulator"]);
		const disk = JSON.parse(fs.readFileSync(path.join(h2.home, "pine.json"), "utf8"));
		assert.equal(disk.mcp.browser.enabled, false, "disabled server stays disabled");
		assert.equal(disk.mcp.computer, undefined, "custom-named computer server prevents duplicate");
		assert.equal(disk.mcp.web.options.braveApiKey, "${BRAVE_API_KEY:-}", "placeholder written to pine.json");
		assert.equal((cfg.mcp.web.options as any)?.braveApiKey, "test-brave-secret", "loaded live config interpolates .env");
		assert.deepEqual(seedBundledMcp(cfg, kv), [], "second run is a no-op");
	} finally {
		db.close();
	}
	await h2.close();
});
