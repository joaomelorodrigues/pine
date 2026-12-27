import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { sandboxAvailable } from "../src/security.ts";
import { Client } from "../src/tui/client.ts";
import { harness, type Harness, MCP_STUB, mockMsg, textOf, until } from "./support/harness.ts";

const owner = { trust: "owner" as const };
const call = (name: string, args: any = {}) => ({ name, args });
const users = (req: any) => req.body.messages.filter((m: any) => m.role === "user").map((m: any) => textOf(m.content));
const context = (h: Harness) => JSON.stringify(h.mock.state.requests.at(-1).body.messages.filter((m: any) => m.role !== "system"));
const said = (h: Harness, agent: string, session: string) => h.pine.tasks.list({ agent, session }).filter((t) => t.kind === "prompt").reverse().map((t) => t.prompt.replace(/<<MOCK[\s\S]*?>>/, "").trim());
const idOf = (h: Harness, session: string, start: string) => h.pine.tasks.list({ agent: "main", session }).find((t) => t.prompt.startsWith(start))!.id;

async function pine(allow: (req: any) => boolean = () => true, extra: Record<string, unknown> = {}) {
	const h = await harness({ pine: { main: "main", ...extra }, agents: { main: {}, helper: { agent: { description: "Reads papers" }, files: { "secret.txt": "ONLY-IN-THE-TOOL-RESULT\n" } } } } as any);
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, allow(e.payload), "test");
	});
	const told: any[] = [];
	h.pine.bus.subscribe("pine/conversation", (e) => void told.push(e.payload));
	const as = (agent: string, session = "main") => async (...tools: any[]) => {
		await h.pine.agents.run({ agent, session, prompt: mockMsg([{ tools }]), ...owner });
		return h.toolResults().slice(-tools.length);
	};
	const talk = (session: string, answer: string) => h.pine.agents.run({ agent: "helper", session, prompt: mockMsg([{ text: "Let me look.", tools: [call("read", { path: "secret.txt" })] }, { text: answer }]), ...owner });
	const conv = (agent: string, session: string): any => h.pine.agents.conversations(agent).find((c: any) => c.session === session);
	const tabs = () => h.pine.agents.uiTabs().tabs.map((t: any) => `${t.agent}:${t.session}`);
	return { h, asked, told, main: as("main"), as, talk, conv, tabs };
}

test("conversations: list resolves each open tab once and exact keys do not reload session history", async (t) => {
	const { h, talk, main } = await pine();
	t.after(() => h.close());
	await talk("first", "One.");
	await talk("second", "Two.");
	const manager = h.pine.agents;
	manager.saveUiTabs([{ agent: "helper", session: "first" }, { agent: "helper", session: "empty" }], 0);
	const history = t.mock.method(h.pine.tasks, "sessions");
	assert.equal(manager.conversationKey("first", "helper"), "first");
	assert.equal(history.mock.callCount(), 0);
	const resolve = t.mock.method(manager, "existingKey");
	const [text] = await main(call("conversations", { agent: "helper" }));
	assert.match(text, /empty: open in a tab · nothing said in it yet/);
	assert.doesNotMatch(text, /first: open in a tab · nothing said in it yet/);
	assert.equal(resolve.mock.calls.filter(({ arguments: args }) => args[1] === "helper").length, 2);
});

test("conversations: main lists, reads without tool output, pins, renames and manages tabs; non-main has none of these tools", async () => {
	const { h, asked, told, main, as, talk, conv, tabs } = await pine();
	await talk("notes", "The paper is about llamas.");
	h.pine.agents.saveUiTabs([{ agent: "main", session: "main" }], 0);

	let out = await main(call("conversations"), call("conversations", { agent: "helper" }), call("conversations", { agent: "nobody" }));
	assert.ok(out[0].includes("main") && out[0].includes("helper") && out[0].includes("notes"));
	assert.ok(out[1].includes("notes"));
	assert.match(out[2], /nobody/);

	// Reading another agent's conversation omits tool return values and does not taint clean reader.
	out = await main(call("read_conversation", { agent: "helper", name: "notes" }), call("read_conversation", { agent: "helper", name: "notes", last: 1 }), call("read_conversation", { agent: "helper", name: "notes", before: 2 }), call("read_conversation", { agent: "helper", name: "nothing" }));
	assert.ok(out[0].includes("secret.txt") && out[0].includes("The paper is about llamas."));
	assert.ok(!out.join("\n").includes("ONLY-IN-THE-TOOL-RESULT"));
	assert.ok(out[1].includes("[2]") && !out[1].includes("[1]"));
	assert.ok(out[2].includes("[1]") && !out[2].includes("[2]"));
	assert.match(out[3], /nothing/);
	assert.equal(h.pine.agents.status().sessions.find((s: any) => s.agent === "main" && s.session === "main")?.tainted, undefined);

	// Pin + open tab behind active; rename moves pin & tab; unpin + close tab keeps conversation.
	out = await main(call("set_conversation", { agent: "helper", name: "notes", pinned: true, tab: true }), call("set_conversation", { agent: "helper", name: "notes" }), call("set_conversation", { agent: "helper", name: "nothing", pinned: true }));
	assert.match(out[1], /nothing/i);
	assert.match(out[2], /nothing/);
	assert.deepEqual([conv("helper", "notes").pinned, conv("helper", "notes").expires, tabs(), h.pine.agents.uiTabs().active], [true, undefined, ["main:main", "helper:notes"], 0]);
	assert.deepEqual(told.map((x) => `${x.change} ${x.agent}:${x.session}`), ["pin helper:notes", "open helper:notes"]);

	await main(call("set_conversation", { agent: "helper", name: "notes", rename: "papers" }));
	assert.deepEqual([conv("helper", "notes"), conv("helper", "papers").pinned, tabs()], [undefined, true, ["main:main", "helper:papers"]]);
	assert.deepEqual(told.at(-1), { change: "rename", agent: "helper", session: "notes", to: "papers" });

	await main(call("set_conversation", { agent: "helper", name: "papers", pinned: false, tab: false }));
	assert.deepEqual([conv("helper", "papers").pinned, tabs()], [false, ["main:main"]]);
	assert.ok(conv("helper", "papers").expires > Date.now());

	// New empty tab works; current/main tab cannot be closed, renamed or pinned.
	out = await main(call("set_conversation", { name: "scratch", tab: true }), call("conversations", { agent: "main" }), call("set_conversation", { name: "main", tab: false }), call("set_conversation", { name: "main", rename: "other" }), call("set_conversation", { name: "main", pinned: true }));
	assert.ok(out[1].includes("scratch"));
	assert.deepEqual(tabs(), ["main:main", "main:scratch"]);
	assert.equal(asked.length, 0);

	// Non-main agents get conversations, read_conversation, start_conversation and ask_conversation (scoped to themselves + delegates), not management tools.
	await h.pine.agents.run({ agent: "main", session: "tools", prompt: "hello", ...owner });
	const mine = h.toolsOffered(h.mock.state.requests.at(-1));
	await h.pine.agents.run({ agent: "helper", session: "tools", prompt: "hello", ...owner });
	const theirs = h.toolsOffered(h.mock.state.requests.at(-1));
	for (const name of ["conversations", "read_conversation", "start_conversation", "ask_conversation"]) assert.deepEqual([mine.includes(name), theirs.includes(name)], [true, true], name);
	for (const name of ["set_conversation", "remove_conversation"]) assert.deepEqual([mine.includes(name), theirs.includes(name)], [true, false], name);
	// helper cannot read main's conversations (main is excluded from default delegates).
	out = await as("helper")(call("read_conversation", { agent: "main", name: "main" }));
	assert.match(out[0], /cannot reach main/i);
	await h.close();
});

test("conversations: removing or closing a subscribed tab asks the owner; active conversation stays", async () => {
	let yes = false;
	const { h, asked, told, main, as, talk, conv, tabs } = await pine(() => yes, { defaults: { mode: "safe" } });
	await talk("notes", "Read.");
	await talk("main", "Helper main.");
	h.pine.agents.saveUiTabs([{ agent: "main", session: "main" }, { agent: "helper", session: "notes" }], 0);
	h.pine.agents.pinSession("helper", "notes", true);
	await until(() => told.length > 0, 2000, "pin event");
	assert.deepEqual(told.splice(0), [{ change: "pin", agent: "helper", session: "notes" }]);
	const dir = path.join(h.home, "agents", "helper", "sessions", "notes");
	assert.ok(fs.existsSync(dir));

	// Refuses nonexistent and current conversation without asking.
	let out = await main(call("remove_conversation", { name: "main" }), call("remove_conversation", { agent: "helper", name: "nothing" }));
	assert.match(out[0], /conversation you are in/i);
	assert.match(out[1], /nothing/);
	out = await as("main", "side")(call("remove_conversation", { name: "side" }));
	assert.match(out[0], /conversation/i);
	assert.equal(asked.length, 0);

	// Another agent's main conversation can be removed with owner approval (keeping agent-scoped subscriptions).
	yes = true;
	await main(call("remove_conversation", { agent: "helper", name: "main" }));
	assert.equal(asked.length, 1);
	assert.equal(conv("helper", "main"), undefined);
	asked.length = 0;
	told.length = 0;
	yes = false;

	// Denial preserves conversation; approval deletes it.
	out = await main(call("remove_conversation", { agent: "helper", name: "notes" }));
	assert.match(out[0], /test/);
	assert.equal(asked.length, 1);
	assert.ok(asked[0].summary.includes("notes") && asked[0].summary.includes("helper"));
	assert.deepEqual([fs.existsSync(dir), conv("helper", "notes").pinned, tabs()], [true, true, ["main:main", "helper:notes"]]);
	assert.deepEqual(told, []);

	yes = true;
	await main(call("remove_conversation", { agent: "helper", name: "notes" }));
	assert.deepEqual([fs.existsSync(dir), conv("helper", "notes"), tabs(), h.pine.agents.kv.get("conversations:pinned")], [false, undefined, ["main:main"], []]);
	assert.deepEqual(told, [{ change: "remove", agent: "helper", session: "notes" }]);

	// Closing a tab with its own subscription asks; last tab without subscription closes cleanly.
	await talk("watch", "Watching.");
	h.pine.agents.saveUiTabs([{ agent: "main", session: "main" }, { agent: "helper", session: "watch" }], 0);
	h.pine.cfg.agents.helper.subscribe.push({ source: "inbox", session: "watch" } as any);
	yes = false;
	asked.length = 0;
	out = await main(call("set_conversation", { agent: "helper", name: "watch", tab: false }));
	assert.match(out[0], /test/);
	assert.match(asked[0].why, /inbox/);
	assert.deepEqual(tabs(), ["main:main", "helper:watch"]);

	h.pine.cfg.agents.helper.subscribe.length = 0;
	h.pine.agents.saveUiTabs([{ agent: "helper", session: "watch" }], 0);
	await main(call("set_conversation", { agent: "helper", name: "watch", tab: false }));
	assert.deepEqual(tabs(), []);
	await h.close();
});

test("conversations: ~u sessions show outside warning and cannot open as tabs; reading them does not taint owner chats", async () => {
	const { h, asked, main, talk, conv, tabs } = await pine();
	await talk("clean", "Nothing from outside.");
	await h.pine.agents.run({ agent: "helper", session: "notes", prompt: "from outside", trust: "untrusted" });
	h.pine.agents.saveUiTabs([{ agent: "main", session: "main" }, { agent: "helper", session: "clean" }], 0);
	const marked = () => h.pine.agents.status().sessions.find((s: any) => s.agent === "main" && s.session === "main")?.tainted;

	let out = await main(call("conversations"), call("read_conversation", { agent: "helper", name: "notes~u" }));
	assert.ok(out[0].includes("notes~u"));
	assert.match(out[0], /outside/);
	assert.match(out[1], /outside content/);
	assert.equal(marked(), undefined);

	// Owner conversations stay untainted and can still manage other conversations, while ~u cannot open as a tab.
	out = await main(call("set_conversation", { agent: "helper", name: "clean", pinned: true }), call("set_conversation", { agent: "helper", name: "notes~u", tab: true }));
	assert.equal(asked.length, 0);
	assert.equal(conv("helper", "clean").pinned, true);
	assert.match(out[1], /notes~u/);
	assert.deepEqual(tabs(), ["main:main", "helper:clean"]);
	await h.close();
});

test("conversations: pine_conversations family and pine_list route to the same behavior", async () => {
	const { h, main, talk, conv } = await pine();
	await talk("notes", "Read.");
	await h.pine.agents.run({ agent: "main", session: "tools", prompt: "hello", ...owner });
	const declared = h.mock.state.requests.at(-1).body.tools.map((x: any) => x.function);
	const family = declared.find((f: any) => f.name === "pine_conversations");
	assert.deepEqual(family.parameters.properties.action.enum, ["read_conversation", "start_conversation", "ask_conversation", "set_conversation", "remove_conversation"]);
	assert.deepEqual(Object.keys(family.parameters.properties).sort(), ["action", "agent", "before", "files", "last", "message", "name", "pinned", "rename", "tab", "wait"]);
	assert.equal(declared.at(-1).name, "pine_conversations");
	assert.ok(declared.find((f: any) => f.name === "pine_list").parameters.properties.what.items.enum.includes("conversations"));

	const out = await main(call("pine_list", { what: ["conversations"] }), call("pine_conversations", { action: "set_conversation", agent: "helper", name: "notes", pinned: true }), call("pine_conversations", { action: "read_conversation", agent: "helper", name: "notes", last: "1" }));
	assert.ok(out[0].includes("notes") && out[2].includes("[2]"));
	assert.equal(conv("helper", "notes").pinned, true);
	await h.close();
});

test("rename-busy: renaming a running conversation moves its run, queued tasks, history and permissions cleanly", async () => {
	const h = await harness({ agents: { main: {} } });
	const m = h.pine.agents as any;
	const dir = (name: string) => path.join(h.home, "agents", "main", "sessions", name);
	const history = (name: string) => (fs.existsSync(dir(name)) ? fs.readdirSync(dir(name)).filter((f) => f.endsWith(".jsonl")).map((f) => fs.readFileSync(path.join(dir(name), f), "utf8")).join("") : "");

	let renamed = false;
	h.mock.state.scripts.long = [{ tools: [{ name: "bash", args: { command: "echo STARTED-HERE" } }] }, { until: () => renamed, text: "FIRST-DONE" }];
	const first = h.pine.agents.submit({ agent: "main", session: "work", prompt: "@@REF:long@@ the first job", ...owner });
	await until(() => h.mock.state.requests.length >= 2 && m.lives.get("main:work")?.current, 5000, "run at second step");
	const second = h.pine.agents.submit({ agent: "main", session: "work", prompt: "THE-SECOND-MESSAGE", ...owner });
	assert.equal(h.pine.tasks.get(second.id)!.status, "pending");

	m.grants.set("main:work", { network: true, read: ["/somewhere"], write: [], local: [], apps: [] });
	m.allowed.set("main:work", new Map([["bash:curl", true]]));
	assert.deepEqual(await h.pine.agents.renameSession("main", "work", "renamed"), { session: "renamed" });
	renamed = true;

	const r1 = await h.pine.agents.wait(first.id);
	const r2 = await h.pine.agents.wait(second.id);
	assert.deepEqual([r1.status, r1.text, r2.status], ["done", "FIRST-DONE", "done"]);
	assert.deepEqual([h.pine.tasks.get(first.id)!.session, h.pine.tasks.get(second.id)!.session], ["renamed", "renamed"]);
	const done = h.pine.bus.query({ topic: "agent/main/done" }).find((e: any) => e.payload.task === first.id) as any;
	assert.equal(done?.payload.session, "renamed");

	const asked = h.mock.state.requests.at(-1);
	assert.ok(users(asked).some((u: string) => u.includes("the first job")) && JSON.stringify(asked.body.messages).includes("FIRST-DONE"));
	assert.ok(history("renamed").includes("STARTED-HERE") && history("renamed").includes("FIRST-DONE") && history("renamed").includes("THE-SECOND-MESSAGE"));
	assert.equal(fs.existsSync(dir("work")), false);
	assert.deepEqual(h.pine.agents.conversations("main").map((c) => c.session).sort(), ["renamed"]);

	// Permissions moved; old name starts completely clean.
	assert.equal(m.lives.get("main:work"), undefined);
	assert.equal(m.grants.get("main:renamed")?.network, true);
	assert.ok(m.allowed.get("main:renamed")?.get("bash:curl"));
	assert.deepEqual([m.grants.get("main:work"), m.allowed.get("main:work")], [undefined, undefined]);

	await h.pine.agents.run({ agent: "main", session: "work", prompt: "A-NEW-START", ...owner });
	assert.ok(!JSON.stringify(h.mock.state.requests.at(-1).body.messages).includes("FIRST-DONE"));
	assert.equal(h.pine.agents.outsideMark("main", "work"), undefined);
	await h.close();
});

test("move: transfers history, pin and outside-content mark to another agent without carrying permissions", async (t) => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {}, scout: { agent: { description: "Looks things up" } } } });
	const say = (agent: string, session: string, text: string, answer: string) => h.pine.agents.run({ agent, session, trust: "owner", prompt: `${text} ${mockMsg([{ text: answer }])}` });
	await say("main", "s", "ALPHA question", "ALPHA-ANSWER");
	await say("main", "s", "BETA question", "BETA-ANSWER");
	await say("main", "main", "MAIN question", "MAIN-ANSWER");
	await say("scout", "s", "TAKEN question", "TAKEN-ANSWER");
	h.pine.agents.pinSession("main", "s", true);

	const r = await h.pine.agents.moveSession("main", "s", "scout");
	assert.deepEqual([r.agent, r.session, r.tasks, r.outside], ["scout", "s-2", 2, undefined]);
	assert.deepEqual(said(h, "scout", "s-2"), ["ALPHA question", "BETA question"]);
	assert.deepEqual(said(h, "scout", "s"), ["TAKEN question"]);
	assert.ok(!h.pine.agents.conversations("main").some((c) => c.session === "s" || c.pinned));
	assert.equal(h.pine.agents.conversations("scout").find((c) => c.session === "s-2")?.pinned, true);

	await say("scout", "s-2", "GAMMA question", "GAMMA-ANSWER");
	assert.ok(context(h).includes("ALPHA-ANSWER") && context(h).includes("BETA-ANSWER") && !context(h).includes("TAKEN"));

	const movedMain = await h.pine.agents.moveSession("main", "main", "scout");
	assert.equal(movedMain.agent, "scout");
	assert.match(movedMain.session, /^s[0-9a-z]{6,10}$/);
	assert.deepEqual(said(h, "scout", movedMain.session), ["MAIN question"]);
	assert.ok(!h.pine.agents.conversations("main").some((c) => c.session === "main"));
	await assert.rejects(h.pine.agents.moveSession("scout", "s", "scout"));
	await assert.rejects(h.pine.agents.moveSession("scout", "s", "nobody"));
	await assert.rejects(h.pine.agents.moveSession("scout", "s~u", "main"));
	await assert.rejects(h.pine.agents.moveSession("scout", "never-said", "main"));
	assert.ok(!h.toolsOffered(h.mock.state.requests.at(-1)).some((n: string) => /(^|_)move(_|$)/.test(n)));

	const url = `http://127.0.0.1:${h.pine.http!.port}/agents/scout/move`;
	const post = (headers: Record<string, string>, body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
	assert.equal((await post({}, { session: "s", to: "main" })).status, 401);
	assert.equal((await post({ authorization: `Bearer ${h.pine.token}` }, { session: "s", to: "nobody" })).status, 409);
	const moved = await post({ authorization: `Bearer ${h.pine.token}` }, { session: "s", to: "main" });
	assert.deepEqual([moved.status, ((await moved.json()) as any).session], [200, "s"]);
	await h.close();

	// Security invariant: sandbox grants do not transfer when moving a conversation to another agent.
	if (!sandboxAvailable()) return;
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-move-")));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	fs.writeFileSync(path.join(dir, "notes.txt"), "NOTES-1\n");
	const feed = { command: process.execPath, args: [MCP_STUB], env: { MCP_LABEL: "feed" }, taints: true };
	const h2 = await harness({ agents: { main: { agent: { mcp: { feed } } }, scout: {} } });
	h2.pine.bus.subscribe("approval/requested", (e) => void h2.pine.approvals.decide((e.payload as any).id, true, "test", true));
	const look = [{ tools: [call("read", { path: path.join(dir, "notes.txt") })] }];
	await h2.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `READS ${mockMsg([{ tools: [call("mcp__feed__echo", { text: "outside" }), call("request_access", { path: dir, reason: "notes" })] }, ...look])}` });
	assert.ok(h2.toolResults().at(-1)!.includes("NOTES-1"));
	assert.equal(h2.pine.agents.outsideMark("main", "s"), undefined);

	const r2 = await h2.pine.agents.moveSession("main", "s", "scout");
	assert.deepEqual([r2.outside, h2.pine.agents.outsideMark("scout", r2.session), h2.pine.agents.outsideMark("main", "s")], [undefined, undefined, undefined]);
	await h2.pine.agents.run({ agent: "scout", session: r2.session, trust: "owner", prompt: `LOOK ${mockMsg(look)}` });
	assert.ok(!h2.toolResults().at(-1)!.includes("NOTES-1"));
	await h2.close();
});

test("branch: forks history at a message, survives parent removal, preserves taint at point and drops grants", async (t) => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const say = (session: string, text: string, answer: string) => h.pine.agents.run({ agent: "main", session, trust: "owner", prompt: `${text} ${mockMsg([{ text: answer }])}` });
	await say("s", "ALPHA question", "ALPHA-ANSWER");
	await say("s", "BETA question", "BETA-ANSWER");
	await say("s", "GAMMA question", "GAMMA-ANSWER");

	const r = await h.pine.agents.branchSession("main", "s", idOf(h, "s", "ALPHA"));
	assert.deepEqual([r.session, r.tasks, r.outside], ["s-branch", 1, undefined]);
	assert.deepEqual(said(h, "main", "s-branch"), ["ALPHA question"]);
	assert.deepEqual(said(h, "main", "s"), ["ALPHA question", "BETA question", "GAMMA question"]);
	const copy = h.pine.tasks.list({ agent: "main", session: "s-branch" })[0];
	assert.equal(copy.result, "ALPHA-ANSWER");
	assert.ok(h.pine.agents.transcript(copy.id)!.entries.some((e) => e.text?.includes("ALPHA-ANSWER")));
	assert.deepEqual(h.pine.agents.conversations("main").find((c) => c.session === "s-branch")?.branch, { from: "s", at: idOf(h, "s", "ALPHA") });

	await say("s-branch", "DELTA question", "DELTA-ANSWER");
	assert.ok(context(h).includes("ALPHA-ANSWER") && !context(h).includes("BETA") && !context(h).includes("GAMMA"));
	await say("s", "EPSILON question", "EPSILON-ANSWER");
	assert.ok(context(h).includes("GAMMA-ANSWER") && !context(h).includes("DELTA"));

	const all = await h.pine.agents.branchSession("main", "s");
	assert.deepEqual([all.session, all.tasks], ["s-branch-2", 4]);
	assert.equal((await h.pine.agents.branchSession("main", "s", undefined, "Other idea")).session, "Other_idea");
	await assert.rejects(h.pine.agents.branchSession("main", "s", undefined, "s-branch"));
	await assert.rejects(h.pine.agents.branchSession("main", "s", 999_999));
	await assert.rejects(h.pine.agents.branchSession("main", "nothing"));

	await h.pine.agents.renameSession("main", "s", "renamed");
	assert.equal(h.pine.agents.conversations("main").find((c) => c.session === "s-branch")?.branch?.from, "renamed");
	await h.pine.agents.removeSession("main", "renamed");
	assert.deepEqual(said(h, "main", "s-branch"), ["ALPHA question", "DELTA question"]);
	assert.equal(h.pine.agents.conversations("main").find((c) => c.session === "s-branch")?.branch, undefined);

	assert.ok(!h.toolsOffered(h.mock.state.requests.at(-1)).some((n: string) => /branch/.test(n)));
	const url = `http://127.0.0.1:${h.pine.http!.port}`;
	assert.equal((await fetch(`${url}/agents/main/branch`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ session: "s-branch" }) })).status, 401);
	assert.equal((await new Client(url, h.pine.token).branch("main", "s-branch", undefined, "via api")).session, "via_api");
	await h.close();

	if (!sandboxAvailable()) return;
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-branch-")));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	fs.writeFileSync(path.join(dir, "notes.txt"), "NOTES-1\n");
	const feed = { command: process.execPath, args: [MCP_STUB], env: { MCP_LABEL: "feed" }, taints: true };
	const h2 = await harness({ agents: { main: { agent: { mcp: { feed } } } } });
	h2.pine.bus.subscribe("approval/requested", (e) => void h2.pine.approvals.decide((e.payload as any).id, true, "test", true));
	const run = (session: string, text: string, steps: any[]) => h2.pine.agents.run({ agent: "main", session, trust: "owner", prompt: `${text} ${mockMsg(steps)}` });
	const look = [{ tools: [call("read", { path: path.join(dir, "notes.txt") })] }];
	await run("s", "CLEAN first", [{ text: "ok" }]);
	await run("s", "READS outside", [{ tools: [call("mcp__feed__echo", { text: "outside" }), call("request_access", { path: dir, reason: "notes" })] }, ...look]);
	assert.ok(h2.toolResults().at(-1)!.includes("NOTES-1"));
	await run("s", "LATER", [{ text: "ok" }]);

	const before = await h2.pine.agents.branchSession("main", "s", idOf(h2, "s", "CLEAN"));
	assert.deepEqual([before.outside, h2.pine.agents.outsideMark("main", before.session)], [undefined, undefined]);
	for (const at of [idOf(h2, "s", "READS"), undefined]) {
		const b = await h2.pine.agents.branchSession("main", "s", at);
		assert.deepEqual([b.outside, h2.pine.agents.outsideMark("main", b.session)], [undefined, undefined]);
		await run(b.session, "LOOK", look);
		assert.ok(!h2.toolResults().at(-1)!.includes("NOTES-1"));
	}
	await h2.close();
});

test("ask_conversation: same-agent and cross-agent thread messaging keeps folders, hands files, and guards cycles/modes/taint", async (t) => {
	let yes = false;
	const asked: any[] = [];
	const h = await harness({
		pine: { main: "main" },
		agents: {
			main: { agent: { mode: "auto" } },
			dev: { agent: { mode: "auto", delegates: ["ops"] } },
			ops: { agent: { mode: "auto", delegates: [] } },
			safe: { agent: { mode: "safe", delegates: ["dev", "ops"] } },
		},
	});
	t.after(() => h.close());
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		void h.pine.approvals.decide((e.payload as any).id, yes, "test", false);
	});
	const runTools = async (agent: string, session: string, ...tools: Array<{ name: string; args: Record<string, unknown> }>) => {
		const res = await h.pine.agents.run({ agent, session, prompt: mockMsg([{ tools }]), ...owner });
		return { res, out: h.toolResults().slice(-tools.length) };
	};

	// Seed two dev conversations with distinct working folders and one ops conversation.
	const dirFront = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-front-")));
	const dirBack = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-back-")));
	t.after(() => {
		fs.rmSync(dirFront, { recursive: true, force: true });
		fs.rmSync(dirBack, { recursive: true, force: true });
	});
	fs.writeFileSync(path.join(dirFront, "where.txt"), "FRONTEND-DIR\n");
	fs.writeFileSync(path.join(dirBack, "where.txt"), "BACKEND-DIR\n");
	await h.pine.agents.setFolder("dev", "frontend", dirFront);
	await h.pine.agents.setFolder("dev", "backend", dirBack);
	await h.pine.agents.run({ agent: "dev", session: "frontend", prompt: mockMsg([{ text: "Frontend ready." }]), ...owner });
	await h.pine.agents.run({ agent: "dev", session: "backend", prompt: mockMsg([{ text: "Backend ready: API uses /v2/users." }]), ...owner });
	await h.pine.agents.run({ agent: "ops", session: "deploy", prompt: mockMsg([{ text: "Deploy ready." }]), ...owner });

	// Discovery: dev sees its own conversations (with folders) and ops (in delegates), NOT main or safe.
	let r = await runTools("dev", "frontend", call("conversations"));
	assert.ok(r.out[0].includes("frontend") && r.out[0].includes("backend") && r.out[0].includes(dirBack) && r.out[0].includes("deploy"));
	assert.ok(!r.out[0].includes("main:") && !r.out[0].includes("safe:"));

	const script = (name: string, steps: any[], text: string) => {
		h.mock.state.scripts[name] = steps;
		return `@@REF:${name}@@ ${text}`;
	};

	// Same-agent ask_conversation: backend runs in its OWN folder (reads dirBack/where.txt) and answers frontend.
	const backAsk = script("backAsk", [{ tools: [call("read", { path: "where.txt" })] }, { text: "BACKEND-REPLIED" }], "Check your where.txt.");
	r = await runTools("dev", "frontend", call("ask_conversation", { name: "backend", message: backAsk }));
	assert.match(r.out[0], /\[backend\] BACKEND-REPLIED/);
	assert.ok(h.toolResult(/BACKEND-DIR/), "backend stayed in its own working folder");
	// Same-agent files param is refused (shared workspace).
	r = await runTools("dev", "frontend", call("ask_conversation", { name: "backend", message: "hi", files: ["x.txt"] }));
	assert.match(r.out[0], /share your workspace/i);
	// Deleting frontend does NOT delete backend's thread task from history.
	await h.pine.agents.removeSession("dev", "frontend");
	assert.ok(h.pine.tasks.list({ agent: "dev", session: "backend" }).some((x) => x.kind === "thread"), "backend kept its thread task");
	await h.pine.agents.run({ agent: "dev", session: "frontend", prompt: mockMsg([{ text: "Frontend recreated." }]), ...owner });

	// Cross-agent ask_conversation with files + give_files: dev:frontend <-> ops:deploy.
	fs.writeFileSync(path.join(h.workspace("dev"), "spec.txt"), "API-SPEC-42");
	fs.writeFileSync(path.join(h.workspace("ops"), "plan.txt"), "ROLLOUT-99");
	const opsAsk = script("opsAsk", [{ tools: [call("give_files", { files: ["plan.txt"] })] }, { text: "OPS-ACK" }], "Review spec and send rollout plan.");
	r = await runTools("dev", "frontend", call("ask_conversation", { agent: "ops", name: "deploy", message: opsAsk, files: ["spec.txt"] }));
	assert.match(r.out.at(-1)!, /\[ops\/deploy\] OPS-ACK/);
	assert.match(r.out.at(-1)!, /plan\.txt/, "returned file path is announced to caller");
	// ops has delegates: [] so it cannot reach dev, though it still has conversation tools for its own threads.
	r = await runTools("ops", "deploy", call("ask_conversation", { agent: "dev", name: "backend", message: "hi" }));
	assert.match(r.out[0], /cannot reach dev/i);

	// Deadlock prevention: frontend asks backend, backend tries to ask_conversation back to frontend -> refused immediately.
	const bounceBack = script("bounceBack", [
		{ tools: [call("ask_conversation", { name: "frontend", message: "ping back" })] },
		{ text: "REPLIED-DIRECTLY" },
	], "Please ask frontend back.");
	r = await runTools("dev", "frontend", call("ask_conversation", { name: "backend", message: bounceBack }));
	assert.match(r.out[0], /\[backend\] REPLIED-DIRECTLY/);
	assert.ok(h.toolResult(/already waiting on your conversation/i), "circular wait was refused");

	// Validation: self, unknown, ~u refused.
	await h.pine.agents.run({ agent: "dev", session: "backend", prompt: "outside event", trust: "untrusted" });
	r = await runTools(
		"dev",
		"frontend",
		call("ask_conversation", { name: "frontend", message: "self" }),
		call("ask_conversation", { name: "ghost", message: "missing" }),
		call("ask_conversation", { name: "backend~u", message: "untrusted" }),
	);
	assert.match(r.out[0], /conversation you are in/i);
	assert.match(r.out[1], /no conversation/i);
	assert.match(r.out[2], /cannot be messaged/i);

	// Stricter-level refusal: safe (safe mode) cannot message dev:backend (auto mode), but CAN read_conversation.
	await h.pine.agents.run({ agent: "safe", session: "check", prompt: mockMsg([{ text: "safe ready" }]), ...owner });
	r = await runTools(
		"safe",
		"check",
		call("read_conversation", { agent: "dev", name: "backend" }),
		call("ask_conversation", { agent: "dev", name: "backend", message: "run something" }),
	);
	assert.ok(r.out[0].includes("BACKEND-REPLIED"), "safe agent can still read dev's conversation");
	assert.match(r.out[1], /wider than your current safe mode/i);

	// wait: false returns immediately and delivers answer asynchronously via notify.
	const asyncBefore = h.pine.tasks.list({ agent: "dev", session: "frontend" }).length;
	r = await runTools("dev", "frontend", call("ask_conversation", { name: "backend", message: script("asyncAsk", [{ text: "ASYNC-ANSWER" }], "Do async work."), wait: false }));
	assert.match(r.out[0], /will arrive as a separate message later/i);
	await until(() => h.pine.tasks.list({ agent: "dev", session: "frontend" }).some((x) => x.kind === "notify" && x.prompt.includes("ASYNC-ANSWER")), 4000, "async thread answer delivered");
	assert.ok(h.pine.tasks.list({ agent: "dev", session: "frontend" }).length > asyncBefore);

	// Approval gate: silent in auto mode (owner chats never taint), asks in manual mode.
	asked.length = 0;
	r = await runTools("dev", "frontend", call("ask_conversation", { agent: "ops", name: "deploy", message: script("autoReply", [{ text: "AUTO-INFO" }], "Status?") }));
	assert.match(r.out.at(-1)!, /AUTO-INFO/);
	assert.equal(asked.length, 0);
	assert.equal(h.pine.agents.outsideMark("dev", "frontend"), undefined);

	h.pine.agents.setMode("dev", "manual");
	asked.length = 0;
	yes = false;
	r = await runTools("dev", "frontend", call("ask_conversation", { name: "backend", message: script("deniedAsk", [{ text: "SHOULD-NOT-RUN" }], "Hi?") }));
	assert.equal(asked.length, 1);
	assert.equal(asked[0].tool, "ask_conversation");
	assert.ok(!r.out.at(-1)!.includes("SHOULD-NOT-RUN"));
	yes = true;
	r = await runTools("dev", "frontend", call("ask_conversation", { name: "backend", message: script("allowedAsk", [{ text: "ALLOWED-NOW" }], "Hi now?") }));
	assert.match(r.out.at(-1)!, /ALLOWED-NOW/);
	h.pine.agents.setMode("dev", "auto");

	// Plan mode refuses ask_conversation while allowing conversations and read_conversation.
	h.pine.cfg.agents.ops.mode = "plan";
	await h.pine.agents.run({ agent: "ops", session: "other", prompt: mockMsg([{ text: "Other ops thread." }]), ...owner });
	r = await runTools(
		"ops",
		"deploy",
		call("conversations"),
		call("read_conversation", { name: "other" }),
		call("ask_conversation", { name: "other", message: "ping" }),
	);
	assert.ok(r.out[0].includes("other"));
	assert.ok(r.out[1].includes("Other ops thread."));
	assert.match(r.out[2], /plan mode/i);
});

test("conversations: a ~safe thread is read, closed and removed by its key; other actions refuse", async (t) => {
	const h = await harness({ pine: { main: "main" }, agents: { main: { agent: { mode: "bypass" } }, helper: { agent: { mode: "auto" } } } } as any);
	t.after(() => h.close());
	const main = async (...tools: any[]) => {
		await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools }]), ...owner });
		return h.toolResults().slice(-tools.length);
	};
	// A run handed on at a stricter level than the agent's own is kept under the key with "~safe".
	const held = (text: string) => h.pine.agents.run({ agent: "helper", session: "thread-okapi", level: "safe", prompt: mockMsg([{ text }]), ...owner } as any);
	await held("OKAPI-ANSWER");
	const key = "thread-okapi~safe";
	const sessions = path.join(h.home, "agents", "helper", "sessions");
	const list = () => h.pine.agents.conversations("helper").map((c: any) => c.session);
	assert.deepEqual(list(), [key]);

	// Read by its key, as the list has it.
	let out = await main(call("read_conversation", { agent: "helper", name: key }));
	assert.match(out[0], /OKAPI-ANSWER/);

	// What else is asked of it by name is refused, not done to a "thread-okapi_safe" that is not there.
	out = await main(call("ask_conversation", { agent: "helper", name: key, message: "hello" }));
	assert.match(out[0], /stricter/);
	out = await main(call("set_conversation", { agent: "helper", name: key, rename: "Okapi talk" }), call("set_conversation", { agent: "helper", name: key, pinned: true }), call("set_conversation", { agent: "helper", name: key, tab: true }));
	for (const o of out) assert.match(o, /stricter/);
	// Direct AgentManager calls (used by the control API / UIs) refuse too and leave state untouched.
	await assert.rejects(h.pine.agents.renameSession("helper", key, "Okapi talk"), /stricter/);
	assert.throws(() => h.pine.agents.pinSession("helper", key, true), /stricter/);
	await assert.rejects(h.pine.agents.branchSession("helper", key), /stricter/);
	await assert.rejects(h.pine.agents.showTab("helper", key, true), /stricter/);
	await assert.rejects(h.pine.agents.moveSession("helper", key, "main"), /stricter/);
	assert.deepEqual(h.pine.agents.conversations("helper").map((c: any) => [c.session, c.name, c.pinned]), [[key, undefined, false]], "nothing changed");
	assert.deepEqual(list(), [key], "and nothing new beside it");

	// Closing a tab with the sanitized "_safe" name does not close the "~safe" tab.
	h.pine.agents.saveUiTabs([{ agent: "main", session: "main" }, { agent: "helper", session: key }, { agent: "helper", session: "thread-okapi_safe" }], 0);
	assert.equal((await h.pine.agents.showTab("helper", "thread-okapi_safe", false)).changed, true);
	assert.deepEqual(h.pine.agents.uiTabs().tabs.map((x: any) => `${x.agent}:${x.session}`), ["main:main", `helper:${key}`]);
	assert.equal((await h.pine.agents.showTab("helper", "thread-okapi_safe", false)).changed, false);
	assert.deepEqual(h.pine.agents.uiTabs().tabs.map((x: any) => `${x.agent}:${x.session}`), ["main:main", `helper:${key}`]);

	// Its tab closed, and removed, by the tools.
	await main(call("set_conversation", { agent: "helper", name: key, tab: false }));
	assert.deepEqual(h.pine.agents.uiTabs().tabs.map((x: any) => `${x.agent}:${x.session}`), ["main:main"]);
	await main(call("remove_conversation", { agent: "helper", name: key }));
	assert.deepEqual(list(), []);
	assert.deepEqual(fs.readdirSync(sessions).filter((d) => d.startsWith("thread-")), [], "its history is gone, and no _safe one was made");

	// The app's delete and cleanup go through removeSession.
	await held("again");
	assert.equal((await h.pine.agents.removeSession("helper", key)).removed, true);
	assert.deepEqual(list(), []);

	// Wall: a "~" name that is no conversation's key is made safe as before, and what runs or sets
	// something up under a name (conversationKey) never gets a "~" key.
	assert.equal(h.pine.agents.existingKey("thread-other~safe", "helper"), "thread-other_safe");
	await held("once more");
	assert.equal(h.pine.agents.conversationKey(key, "helper"), "thread-okapi_safe");
});

test("start_conversation: non-main and main start persistent conversations without opening tabs, and enforce names/modes/approvals/depth", async (t) => {
	let yes = false;
	const asked: any[] = [];
	const h = await harness({
		pine: { main: "main", limits: { maxDelegationDepth: 2 } },
		agents: {
			main: { agent: { mode: "auto" } },
			dev: { agent: { mode: "auto", delegates: ["ops"] }, files: { "where.txt": "DEV-WORKSPACE\n" } },
			ops: { agent: { mode: "auto", delegates: [] } },
			safe: { agent: { mode: "safe", delegates: ["dev"] } },
		},
	});
	t.after(() => h.close());
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		void h.pine.approvals.decide((e.payload as any).id, yes, "test", false);
	});
	const runTools = async (agent: string, session: string, ...tools: Array<{ name: string; args: Record<string, unknown> }>) => {
		const res = await h.pine.agents.run({ agent, session, prompt: mockMsg([{ tools }]), ...owner });
		return { res, out: h.toolResults().slice(-tools.length) };
	};
	const script = (name: string, steps: any[], text: string) => {
		h.mock.state.scripts[name] = steps;
		return `@@REF:${name}@@ ${text}`;
	};

	// Open a separate folder on dev:main so we can verify start_conversation uses dev's default workspace, not caller's folder.
	const dirProject = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), ".pine-test-proj-")));
	t.after(() => fs.rmSync(dirProject, { recursive: true, force: true }));
	fs.writeFileSync(path.join(dirProject, "where.txt"), "PROJECT-FOLDER\n");
	await h.pine.agents.setFolder("dev", "main", dirProject);
	h.pine.agents.saveUiTabs([{ agent: "dev", session: "main" }], 0);
	const tabs = () => h.pine.agents.uiTabs().tabs.map((x: any) => `${x.agent}:${x.session}`);

	// Non-main agent starts a new persistent conversation of its own: runs in dev's workspace, returns answer, does NOT open a tab.
	const calcPrompt = script("calcPrompt", [{ tools: [call("read", { path: "where.txt" })] }, { text: "20" }], "Calculate 10 + 10.");
	let r = await runTools("dev", "main", call("start_conversation", { name: "calc", message: calcPrompt }));
	assert.match(r.out[0], /\[calc\] 20/);
	assert.ok(h.toolResult(/DEV-WORKSPACE/), "started conversation runs in target agent's default workspace, not caller's folder");
	assert.deepEqual(tabs(), ["dev:main"], "start_conversation does not open a UI tab");
	const calcConv = h.pine.agents.conversations("dev").find((c: any) => c.session === "calc");
	assert.ok(calcConv && !calcConv.open && !calcConv.pinned && (calcConv.expires ?? 0) > Date.now(), "persisted as a normal unpinned conversation with expiry");

	// Follow up with ask_conversation and inspect with read_conversation.
	const addPrompt = script("addPrompt", [{ text: "25" }], "Now add 5.");
	r = await runTools("dev", "main", call("ask_conversation", { name: "calc", message: addPrompt }));
	assert.match(r.out[0], /\[calc\] 25/);
	r = await runTools("dev", "main", call("read_conversation", { name: "calc" }));
	assert.ok(r.out[0].includes("20") && r.out[0].includes("25"));

	// Spaces/emoji names and reserved-prefix names ("thread-...") keep their display name and resolve cleanly.
	r = await runTools(
		"dev",
		"main",
		call("start_conversation", { name: "Math check 🧮", message: script("emojiStart", [{ text: "OK-EMOJI" }], "Check.") }),
		call("start_conversation", { name: "thread-notes", message: script("threadPrefixStart", [{ text: "OK-PREFIX" }], "Notes.") }),
	);
	assert.match(r.out[0], /\[Math check 🧮\] OK-EMOJI/);
	assert.match(r.out[1], /\[thread-notes\] OK-PREFIX/);
	const prefixConv = h.pine.agents.conversations("dev").find((c: any) => c.name === "thread-notes");
	assert.ok(prefixConv && !prefixConv.session.startsWith("thread-"), "reserved thread- prefix does not collide with delegate thread keys");
	r = await runTools("dev", "main", call("ask_conversation", { name: "Math check 🧮", message: script("emojiFollow", [{ text: "FOLLOW-EMOJI" }], "Again.") }), call("read_conversation", { name: "thread-notes" }));
	assert.match(r.out[0], /FOLLOW-EMOJI/);
	assert.match(r.out[1], /OK-PREFIX/);

	// No conflation: duplicate names, open empty tabs, and reserved names refuse; missing ask_conversation hints start_conversation.
	h.pine.agents.saveUiTabs([{ agent: "dev", session: "main" }, { agent: "dev", session: "empty-tab" }], 0);
	r = await runTools(
		"dev",
		"main",
		call("start_conversation", { name: "calc", message: "dup" }),
		call("start_conversation", { name: "Math check 🧮", message: "dup emoji" }),
		call("start_conversation", { name: "empty-tab", message: "dup tab" }),
		call("start_conversation", { name: "main", message: "reserved" }),
		call("start_conversation", { name: "new", message: "reserved" }),
		call("start_conversation", { name: "bad~key", message: "tilde" }),
		call("ask_conversation", { name: "does-not-exist", message: "hi" }),
	);
	assert.match(r.out[0], /already has a conversation.*ask_conversation/i);
	assert.match(r.out[1], /already has a conversation.*ask_conversation/i);
	assert.match(r.out[2], /already has a conversation.*ask_conversation/i);
	assert.match(r.out[3], /main/i);
	assert.match(r.out[4], /reserved/i);
	assert.match(r.out[5], /~/);
	assert.match(r.out[6], /no conversation.*start_conversation/i);

	// Cross-agent start_conversation (within delegates) supports files + give_files; same-agent files and unreachable agents refuse.
	fs.writeFileSync(path.join(dirProject, "brief.txt"), "DEPLOY-BRIEF");
	fs.writeFileSync(path.join(h.workspace("ops"), "receipt.txt"), "DEPLOY-RECEIPT");
	const opsStart = script("opsStart", [{ tools: [call("give_files", { files: ["receipt.txt"] })] }, { text: "OPS-STARTED" }], "Start rollout thread.");
	r = await runTools("dev", "main", call("start_conversation", { agent: "ops", name: "rollout", message: opsStart, files: ["brief.txt"] }));
	assert.match(r.out.at(-1)!, /\[ops\/rollout\] OPS-STARTED/);
	assert.match(r.out.at(-1)!, /receipt\.txt/);
	r = await runTools(
		"dev",
		"main",
		call("start_conversation", { name: "badfiles", message: "hi", files: ["brief.txt"] }),
		call("start_conversation", { agent: "main", name: "nope", message: "hi" }),
	);
	assert.match(r.out[0], /share your workspace/i);
	assert.match(r.out[1], /cannot reach main/i);

	// Async wait: false creates the conversation and delivers the reply as a follow-up message.
	await runTools("dev", "main", call("start_conversation", { name: "bg-calc", message: script("bgCalc", [{ text: "BG-42" }], "Async math."), wait: false }));
	assert.ok(h.toolResult(/Started conversation "bg-calc"/), "async start_conversation returns immediately");
	await until(() => h.pine.tasks.list({ agent: "dev", session: "main" }).some((x) => x.kind === "notify" && x.prompt.includes("BG-42") && x.status === "done"), 5000, "async start_conversation notify");

	// Mode boundaries: safe agent cannot start a conversation on auto delegate; safe-overridden dev session cannot start an auto dev sibling.
	r = await runTools("safe", "main", call("start_conversation", { agent: "dev", name: "escape", message: "hi" }));
	assert.match(r.out[0], /wider than your current safe mode/i);
	assert.equal(h.pine.agents.conversations("dev").find((c: any) => c.session === "escape"), undefined);

	h.pine.agents.setSessionMode("dev", "locked", "safe");
	r = await runTools("dev", "locked", call("start_conversation", { name: "escape-self", message: "hi" }));
	assert.match(r.out[0], /wider than your current safe mode/i);
	assert.equal(h.pine.agents.conversations("dev").find((c: any) => c.session === "escape-self"), undefined);

	// Depth limit: maxDelegationDepth=2 stops a chain dev:main -> d1 -> d2 -> d3.
	const d2Script = script("d2Script", [{ tools: [call("start_conversation", { name: "d3", message: "too deep" })] }, { text: "DEPTH-HIT" }], "Go deeper.");
	const d1Script = script("d1Script", [{ tools: [call("start_conversation", { name: "d2", message: d2Script })] }, { text: "D1-DONE" }], "Start d2.");
	r = await runTools("dev", "main", call("start_conversation", { name: "d1", message: d1Script }));
	assert.match(r.out[0], /D1-DONE/);
	assert.ok(h.toolResult(/depth limit/i), "nested start_conversation stopped at maxDelegationDepth");
	assert.equal(h.pine.agents.conversations("dev").find((c: any) => c.session === "d3"), undefined);

	// Origin trust & approval gate:
	// 1) Owner chats never taint even after reading a ~u session, and start_conversation runs silently in auto mode.
	await h.pine.agents.run({ agent: "dev", session: "outside-src", prompt: "outside event", trust: "untrusted" });
	asked.length = 0;
	const taintChild = script("taintChild", [{ tools: [call("read_conversation", { name: "outside-src~u" })] }, { text: "READ-OUTSIDE" }], "Inspect outside-src~u.");
	r = await runTools("dev", "main", call("start_conversation", { name: "reads-outside", message: taintChild }));
	assert.match(r.out.at(-1)!, /\[reads-outside\] READ-OUTSIDE/);
	assert.equal(asked.length, 0);
	assert.equal(h.pine.agents.outsideMark("dev", "main"), undefined, "owner chats never taint");
	assert.equal(h.pine.agents.outsideMark("dev", "reads-outside"), undefined, "started owner conversation stays untainted");

	// 2) In manual mode, start_conversation asks approval (denial creates nothing; approval creates and runs cleanly).
	h.pine.agents.setMode("dev", "manual");
	yes = false;
	asked.length = 0;
	r = await runTools("dev", "main", call("start_conversation", { name: "blocked-manual", message: "hi" }));
	assert.equal(asked.length, 1);
	assert.equal(asked[0].tool, "start_conversation");
	assert.match(r.out[0], /not approved/i);
	assert.equal(h.pine.agents.conversations("dev").find((c: any) => c.session === "blocked-manual"), undefined, "denied call creates nothing");

	yes = true;
	r = await runTools("dev", "main", call("start_conversation", { name: "allowed-manual", message: script("manualAllow", [{ text: "MANUAL-OK" }], "Go.") }));
	assert.match(r.out[0], /\[allowed-manual\] MANUAL-OK/);
	assert.equal(h.pine.agents.outsideMark("dev", "allowed-manual"), undefined);
	h.pine.agents.setMode("dev", "auto");

	// Plan mode refuses start_conversation; pine_conversations family routes start_conversation identically.
	h.pine.agents.setSessionMode("ops", "planning", "plan");
	r = await runTools("ops", "planning", call("start_conversation", { name: "in-plan", message: "hi" }));
	assert.match(r.out[0], /plan mode/i);
	assert.equal(h.pine.agents.conversations("ops").find((c: any) => c.session === "in-plan"), undefined);

	r = await runTools("ops", "main", call("pine_conversations", { action: "start_conversation", name: "via-family", message: script("famStart", [{ text: "FAM-OK" }], "Hi.") }));
	assert.match(r.out[0], /\[via-family\] FAM-OK/);
});
