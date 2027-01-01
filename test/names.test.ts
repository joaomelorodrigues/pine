// A conversation's name as the owner or an agent wrote it ("Login fix 🔐"), kept beside the key its
// folder and history are kept under: renamed, found, moved, and delegated threads by any text.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cleanName, hashedKey } from "../src/util.ts";
import { harness, mockMsg } from "./support/harness.ts";

const owner = { trust: "owner" as const };
const call = (name: string, args: any = {}) => ({ name, args });

test("names: whitespace and invisible characters go, emoji stay whole, at most 80 characters", () => {
	assert.equal(cleanName("  Login‮fix 🔐\n\tnow​ "), "Loginfix 🔐 now");
	assert.equal(cleanName("⁦⁩"), "");
	const family = "👨‍👩‍👧";
	assert.equal(cleanName(family.repeat(90)), family.repeat(80), "cut between whole characters");
	assert.equal(cleanName("修复登录"), "修复登录");
	assert.match(hashedKey("Login fix 🔐"), /^Login_fix-[0-9a-f]{8}$/);
	assert.match(hashedKey("🔐"), /^[0-9a-f]{8}$/);
});

test("names: a conversation is renamed to any text, keeps its key where it can, is found and moved by its name, and a name is not taken twice", async () => {
	const h = await harness({ pine: { main: "main" }, agents: { main: {}, helper: {} } });
	const told: any[] = [];
	h.pine.bus.subscribe("pine/conversation", (e) => void told.push(e.payload));
	const say = (session: string, prompt: string) => h.pine.agents.run({ agent: "main", session, prompt, ...owner });
	const conv = (agent: string, session: string) => h.pine.agents.conversations(agent).find((c) => c.session === session);
	await say("work", "the code word is OKAPI");
	await say("plan", "x");
	await say("other", "y");

	assert.deepEqual(await h.pine.agents.renameSession("main", "work", "Login fix 🔐"), { session: "Login_fix_", name: "Login fix 🔐" });
	assert.equal(conv("main", "Login_fix_")?.name, "Login fix 🔐");
	assert.ok(fs.existsSync(path.join(h.home, "agents", "main", "sessions", "Login_fix_")));
	assert.equal(h.pine.agents.conversationKey("Login fix 🔐", "main"), "Login_fix_", "found by its name");
	assert.equal(h.pine.agents.conversationKey("Login_fix_", "main"), "Login_fix_", "and by its key");

	// Another name that comes to the same key gets a key of its own; the same name is refused.
	const second = await h.pine.agents.renameSession("main", "plan", "Login fix!");
	assert.match(second.session, /^Login_fix_?-[0-9a-f]{8}$/);
	assert.equal(second.name, "Login fix!");
	assert.equal(h.pine.agents.conversationKey("Login fix!", "main"), second.session);
	await assert.rejects(h.pine.agents.renameSession("main", "other", "Login fix 🔐"), /already has a conversation called Login fix 🔐/);

	// Only the name changes: the key, the history and the folder stay, and every UI is told.
	told.length = 0;
	assert.deepEqual(await h.pine.agents.renameSession("main", "Login_fix_", "Login fix 🔓"), { session: "Login_fix_", name: "Login fix 🔓" });
	assert.deepEqual(told, [{ change: "rename", agent: "main", session: "Login_fix_", to: "Login_fix_" }]);
	await say("Login_fix_", "and now");
	assert.ok(JSON.stringify(h.mock.state.requests.at(-1).body.messages).includes("OKAPI"));
	// A name that is its key is no name of its own.
	assert.deepEqual(await h.pine.agents.renameSession("main", "other", "notes"), { session: "notes" });
	assert.equal(conv("main", "notes")?.name, undefined);

	// The main agent's list says the name and the key; it reads one by its name.
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("conversations"), call("read_conversation", { name: "Login fix 🔓" })] }]), ...owner });
	const [list, read] = h.toolResults().slice(-2);
	assert.match(list, /- Login fix 🔓 \(Login_fix_\): /);
	assert.match(read, /the code word is OKAPI/);

	// Moved to another agent: the name goes along.
	const moved = await h.pine.agents.moveSession("main", "Login_fix_", "helper");
	assert.equal(conv("helper", moved.session)?.name, "Login fix 🔓");
	assert.equal(h.pine.agents.nameOf("main", "Login_fix_"), undefined, "nothing of it is left with the first agent");

	// Removed: its name goes with it, and a new conversation of that key starts without one.
	await h.pine.agents.removeSession("main", second.session);
	assert.equal(h.pine.agents.nameOf("main", second.session), undefined);
	await h.close();
});

test("names: a delegated thread is named by any text, the same text reaches the same thread, and a conversation never takes a thread's key", async () => {
	const h = await harness({ pine: { main: "main" }, agents: { main: { agent: { delegates: ["helper"] } }, helper: {} } });
	h.mock.state.scripts.a = [{ text: "first answer" }];
	h.mock.state.scripts.b = [{ text: "second answer" }];
	h.mock.state.scripts.c = [{ text: "old answer" }];
	const thread = "[gen] Login fix 🔐";
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("delegate", { agent: "helper", task: "@@REF:a@@", thread })] }, { text: "ok" }]), ...owner });
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("delegate", { agent: "helper", task: "@@REF:b@@", thread })] }, { text: "ok" }]), ...owner });
	const sessions = [...new Set(h.pine.tasks.list({ agent: "helper" }).map((t) => t.session))];
	assert.deepEqual(sessions, ["thread-_gen_Login_fix_"], "both tasks went to one thread");
	assert.equal(h.pine.agents.conversations("helper").find((c) => c.session === sessions[0])?.name, thread);

	// A thread by a plain word is kept where it always was.
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("delegate", { agent: "helper", task: "@@REF:c@@", thread: "okapi" })] }, { text: "ok" }]), ...owner });
	assert.ok(h.pine.tasks.list({ agent: "helper", session: "thread-okapi" }).length > 0);

	// The owner calls one of the helper's conversations by the thread's text: it gets a key of its own.
	await h.pine.agents.run({ agent: "helper", session: "mine", prompt: "x", ...owner });
	const r = await h.pine.agents.renameSession("helper", "mine", thread);
	assert.deepEqual(r, { session: "gen_Login_fix_", name: thread });
	assert.equal(h.pine.agents.conversationKey(thread, "helper"), "gen_Login_fix_", "a conversation is found before a thread of the same name");
	assert.ok(h.pine.tasks.list({ agent: "helper", session: "thread-_gen_Login_fix_" }).length === 2, "the thread is as it was");
	await h.close();
});

test("names: a conversation without a message yet keeps its name, and that name is not taken twice", async () => {
	const h = await harness({ agents: { main: {} } });
	const { agents, bus } = h.pine;
	const listed = () => agents.conversations("main").map((c) => [c.session, c.name]).filter(([s]) => s !== "main");

	// Each UI that is told of a rename finds the conversation under its new key alone, with its name.
	const seen: any[] = [];
	bus.subscribe("pine/conversation", (e: any) => void (e.payload.change === "rename" && seen.push(listed())));
	assert.deepEqual(await agents.renameSession("main", "s1", "Saúde"), { session: "Sa_de", name: "Saúde" });
	assert.deepEqual(await agents.renameSession("main", "Sa_de", "Finanças"), { session: "Finan_as", name: "Finanças" });
	assert.deepEqual(seen, [[["Sa_de", "Saúde"]], [["Finan_as", "Finanças"]]]);

	// Another empty one cannot take its name, be that one its own key or not; nor can the main conversation.
	await agents.renameSession("main", "s2", "notes");
	await assert.rejects(agents.renameSession("main", "s3", "Finanças"), /already has/);
	await assert.rejects(agents.renameSession("main", "s3", "notes"), /already has/);
	await assert.rejects(agents.renameSession("main", "main", "notes"), /already has/);
	assert.deepEqual(listed().sort(), [["Finan_as", "Finanças"], ["notes", undefined]]);

	// Begun by a name: kept as written. One without a plain letter comes to "main", whose name stays.
	await agents.run({ agent: "main", session: "Saúde", prompt: "x", ...owner });
	assert.equal(agents.nameOf("main", "Sa_de"), "Saúde");
	for (const session of ["修复登录", "🔐"]) await agents.run({ agent: "main", session, prompt: "x", ...owner });
	assert.equal(agents.nameOf("main", "main"), undefined);
	await h.close();
});
