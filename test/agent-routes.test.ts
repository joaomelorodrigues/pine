import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { checkAgentChange, eraseAgent, renameAgent } from "../src/admin.ts";
import { ownListens } from "../src/config.ts";
import { patternWithin } from "../src/util.ts";
import { deciderAt, decisionServer } from "./support/decision-server.ts";
import { harness, mockMsg, until } from "./support/harness.ts";

/** A stand-in chat of the agent's own that can answer, as Telegram can: what is sent through it is noted. */
const TALKER = `export const type = {
	summary: "a stand-in chat that can answer",
	sends: 'a message: {"text": "..."}',
	options: { type: "object", properties: {}, additionalProperties: false },
};
export default function (source) {
	source.onSend((m) => {
		(globalThis.said ??= []).push(m.text);
		return "sent";
	});
}
`;

const EIGHT_BALL = { reply: { type: "choice", question: "Which answer of a Magic 8 Ball fits the question?", options: { "It is certain": "a clear yes", "Reply hazy, try again": "cannot tell", "My reply is no": "a clear no" } } };

test("agent routes: an agent wires its own chat to a decision model and answers through it, with no turn of its own and nobody else's routes", async (t) => {
	const server = await decisionServer(t);
	const d = deciderAt(server.url);
	const h = await harness({
		pine: { main: "main", defaults: { mode: "safe" }, decisions: d.decisions, sourceTypes: { talker: "./sources/talker.ts" }, routes: [{ name: "mains", on: "test/x", set: { "seen/x": "yes" } }] },
		files: { ".env": d.env, "sources/talker.ts": TALKER },
		agents: { main: {}, eightball: { agent: { sources: { ball: { type: "talker" } } } } },
	});
	(globalThis as any).said = [];
	const asked: any[] = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, true, "test");
	});
	const call = (name: string, args: Record<string, unknown>) => ({ name, args });
	const route = { name: "eightball", on: "source/ball@eightball/message", ask_model: "decider", ask_data: "{{payload.text}}", ask_questions: JSON.stringify(EIGHT_BALL), publish_topic: "out/source/ball@eightball", publish_payload: JSON.stringify({ text: "{{answers.reply.choice}}" }) };
	await h.pine.agents.run({
		agent: "eightball",
		prompt: mockMsg([
			{
				tools: [
					call("add_route", route),
					call("add_route", { ...route, name: "spy", on: "source/#" }),
					call("add_route", { ...route, name: "wake", publish_topic: undefined, publish_payload: undefined, agent: "main" }),
					call("add_route", { ...route, name: "trusted", trust: "owner" }),
					call("add_route", { ...route, name: "elsewhere", publish_topic: "out/source/telegram" }),
					call("add_route", { ...route, name: "state", publish_topic: undefined, publish_payload: undefined, set: JSON.stringify({ "house/mode": "{{answers.reply.choice}}" }) }),
					call("add_route", { name: "script", on: "source/ball@eightball/message", run_command: "true", run_agent: "main" }),
					call("remove_route", { name: "mains" }),
					call("add_route", { ...route, name: "mains" }),
					call("add_route", { ...route, name: "own-topic", publish_topic: "agent/eightball/said" }),
				],
			},
		]),
		trust: "owner",
	});
	const [made, spy, wake, trusted, elsewhere, state, script, removed, collide, ownTopic] = h.toolResults().slice(-10);
	assert.match(made, /^Your owner confirmed it\. The route "eightball" is added/);
	assert.match(spy, /"source\/#" is not for a route of yours\. A route of yours listens to: your sources \(source\/ball@eightball\/\.\.\.\)/);
	assert.match(wake, /wakes only you \(eightball\)/);
	assert.match(trusted, /takes no "trust"/);
	assert.match(elsewhere, /publishes only through your own sources/);
	assert.match(state, /"house\/mode" is not your shared state/);
	assert.match(script, /runs its command only in your own sandbox/);
	assert.match(removed, /there is no route called "mains"\. There are no routes\./, "a route of the main agent's is not the agent's to remove and is not listed");
	assert.match(collide, /the name "mains" is already in use; pick another name/, "colliding with a route that is not theirs does not suggest remove_route");
	assert.match(ownTopic, /publishes only through your own sources \(out\/source\/<name>@eightball[^)]*\)\. To keep what it found, write your shared state/, "agent/ is pine's own, also under the agent's own id");
	assert.equal(asked.length, 1, "you are asked about the one that is the agent's to make");
	assert.match(asked[0].summary, /add the route "eightball"\non source\/ball@eightball\/message\na route of eightball's\nask the decision model decider/);
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.home, "pine.json"), "utf8")).routes.find((r: any) => r.name === "eightball").of, "eightball");

	// A question in the chat: the decision model picks one of the answers, and it goes back through the chat.
	const before = h.mock.state.requests.length;
	h.pine.bus.publish("source/ball@eightball/message", { text: "Will it rain tomorrow?" }, { source: "source:ball@eightball" });
	// A route that listens to a source keeps it running, as a subscription does.
	await until(() => (globalThis as any).said.length === 1);
	assert.deepEqual((globalThis as any).said, ["It is certain"], "an option may be a phrase, and it is the answer as it is");
	assert.equal(server.asked[0].state, "Will it rain tomorrow?");
	assert.equal(h.mock.state.requests.length, before, "no agent's turn for it");

	// The agent sees its own routes, and they go with it.
	await h.pine.agents.run({ agent: "eightball", prompt: mockMsg([{ tools: [call("routes", {}), call("remove_route", { name: "mains" })] }]), trust: "owner" });
	const [listed, notMine] = h.toolResults().slice(-2);
	assert.match(listed, /^1 route of yours\.\n- eightball: on source\/ball@eightball\/message/);
	assert.match(notMine, /there is no route called "mains"\. Routes: eightball\./, "error lists only the agent's own routes");
	// It uses the decision models pine has; adding and removing one is the main agent's.
	const offered = h.toolsOffered(h.mock.state.requests.at(-1));
	assert.ok(offered.includes("add_route") && !offered.includes("add_decision_model") && !offered.includes("remove_decision_model"), offered.join(", "));
	const store = { kv: h.pine.agents.kv, tasks: h.pine.tasks };
	renameAgent(h.pine.cfg, store, "eightball", "oracle");
	const renamed = JSON.parse(fs.readFileSync(path.join(h.home, "pine.json"), "utf8")).routes.find((r: any) => r.name === "eightball");
	assert.deepEqual([renamed.of, renamed.on, renamed.publish.topic], ["oracle", "source/ball@oracle/message", "out/source/ball@oracle"]);
	eraseAgent(h.pine.cfg, store, "oracle");
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.home, "pine.json"), "utf8")).routes.map((r: any) => r.name), ["mains"], "a removed agent's routes go with it");
	await h.close();
});

/** A source that says nothing by itself: the test says what it reports. */
const SILENT = `export default function () {}\n`;

test("agent routes: one pattern lies within another when everything it matches the other matches too", () => {
	const within: Array<[string, string]> = [["house/door", "house/door"], ["house/door", "house/#"], ["house", "house/#"], ["house/door/open", "house/#"], ["house/door", "house/+"], ["house/+", "house/+"], ["house/+/open", "house/#"], ["house/door", "#"]];
	const not: Array<[string, string]> = [["house/#", "house/+"], ["house/#", "house/door"], ["house/+", "house/door"], ["garden/gate", "house/#"], ["house/door/open", "house/+"], ["house", "house/+"], ["#", "house/#"]];
	for (const [inner, outer] of within) assert.equal(patternWithin(inner, outer), true, `${inner} lies within ${outer}`);
	for (const [inner, outer] of not) assert.equal(patternWithin(inner, outer), false, `${inner} does not lie within ${outer}`);
});

test("agent routes: a route of an agent's own hears what is that agent's to hear, and nothing of another agent's or of what the owner is asked", async () => {
	const h = await harness({
		pine: { main: "main", sources: { bell: { use: "./sources/silent.ts", description: "rings" }, vault: { use: "./sources/silent.ts", description: "for main alone", agents: ["main"] } } },
		files: { "sources/silent.ts": SILENT },
		agents: { main: {}, other: {}, helper: { agent: { listen: ["house/#"], state: { read: ["house/#"] }, schedules: [{ name: "tick", every: "1h", task: "look" }] } } },
	});
	h.pine.bus.subscribe("approval/requested", (e) => void h.pine.approvals.decide((e.payload as any).id, true, "test"));
	const call = (name: string, args: Record<string, unknown>) => ({ name, args });
	const keep = (name: string, on: string, value = "{{payload.n}}") => call("add_route", { name, on, set: JSON.stringify({ [`agent/helper/${name}`]: value }) });
	const tools = async (agent: string, ...calls: any[]) => {
		await h.pine.agents.run({ agent, prompt: mockMsg([{ tools: calls }]), trust: "owner" });
		return h.toolResults().slice(-calls.length);
	};
	const state = (name: string) => h.pine.state.get(`agent/helper/${name}`);
	try {
		// What is its own to hear: a source for all agents, state it may read, its own tasks and schedules, pine's
		// start, a board, and what its owner listed for it.
		const mine: Array<[string, string]> = [["bell", "source/bell/rang"], ["mode", "state/house/mode"], ["ended", "agent/helper/done"], ["tick", "timer/tick@helper"], ["up", "pine/started"], ["bugs", "board/bugs/task"], ["door", "house/door"]];
		const made = await tools("helper", ...mine.map(([name, on]) => keep(name, on, name === "ended" ? "{{payload.status}}" : name === "bugs" ? "{{payload.id}}" : name === "mode" ? "{{payload.value}}" : "{{payload.n}}")));
		for (const [i, [name]] of mine.entries()) assert.match(made[i], new RegExp(`The route "${name}" is added`), name);

		// What is not: another agent's work, what the owner is asked, a source or a key that is not for it, the
		// events of pine's that are for the UIs, a topic nobody listed.
		const others = ["source/vault/x", "state/secret/key", "agent/other/done", "agent/helper/tool", "agent/+/done", "timer/tick@other", "timer/#", "approval/requested", "question/asked", "pine/conversation", "pine/automations", "pine/#", "board/#", "hook/door", "#"];
		const refused = await tools("helper", ...others.map((on, i) => keep(`no${i}`, on)));
		for (const [i, on] of others.entries()) assert.match(refused[i], /is not for a route of yours/, on);
		assert.ok(refused[0].includes("source/bell/...") && refused[0].includes("timer/tick@helper") && refused[0].includes("house/#"), "the refusal names what it may listen to, by its own names");
		// It is not woken by the end of its own task, nor by pine's start: the one would never end, the other is a schedule.
		const woken = await tools("helper", call("add_route", { name: "again", on: "agent/helper/done", agent: "helper", prompt: "go on" }), call("add_route", { name: "wake-up", on: "pine/started", agent: "helper", prompt: "check" }));
		assert.match(woken[0], /does not wake you/);
		assert.match(woken[1], /add_schedule with "start": true/);
		assert.deepEqual(h.pine.cfg.routes.map((r: any) => [r.name, r.of]), mine.map(([name]) => [name, "helper"]));

		// Each acts on its event. (The turns above ended, so the route on its own tasks has acted already.)
		await until(() => state("ended") === "done", 4000, "the route on the agent's own tasks");
		h.pine.bus.publish("source/bell/rang", { n: 1 }, { source: "source:bell" });
		h.pine.bus.publish("house/door", { n: 2 }, { source: "api", trust: "owner" });
		h.pine.state.set("house/mode", "away");
		h.pine.bus.publish("timer/tick@helper", { n: 4 }, { source: "timer", trust: "owner" });
		await until(() => state("bell") === 1 && state("door") === 2 && state("mode") === "away" && state("tick") === 4, 4000, "the routes to act");

		// A board for all agents and one of its own are heard; another agent's board of the same name is not.
		const post = (id: number, scope: string, owner?: string) => h.pine.bus.publish("board/bugs/task", { board: "bugs", scope, ...(owner ? { owner } : {}), id, text: "x" }, { source: "owner", trust: "owner" });
		post(1, "global");
		post(2, "agent", "other");
		post(3, "agent", "helper");
		await until(() => state("bugs") === 3, 4000, "the board's events");
		assert.deepEqual(h.pine.bus.query({ topic: "state/agent/helper/bugs" }).map((e: any) => e.payload.value).sort(), [1, 3], "the other agent's board was never heard");

		// What a route rested on can be taken away: from then on it hears nothing, without being removed.
		const main = h.pine.cfg.agents.main;
		const helper = h.pine.cfg.agents.helper;
		assert.throws(() => checkAgentChange(h.pine.cfg, helper, { listen: ["agent/other/done"] }, []), /topic of pine's own/);
		assert.throws(() => checkAgentChange(h.pine.cfg, helper, { listen: ["#"] }, []), /every topic/);
		const [changed] = await tools("main", call("update_agent", { id: "helper", listen: "garden/#" }));
		assert.match(changed, /topics its own routes may listen to: house\/# -> garden\/#/);
		assert.deepEqual([helper.listen, JSON.parse(fs.readFileSync(path.join(h.home, "agents", "helper", "agent.json"), "utf8")).listen, main.listen], [["garden/#"], ["garden/#"], []]);
		assert.equal(ownListens(h.pine.cfg, "helper", "house/door"), undefined);
		h.pine.bus.publish("house/door", { n: 20 }, { source: "api", trust: "owner" });
		h.pine.bus.publish("source/bell/rang", { n: 10 }, { source: "source:bell" });
		await until(() => state("bell") === 10, 4000, "a later event of a route that still hears");
		assert.equal(state("door"), 2, "the door's route heard nothing more");

		// Renamed, its routes hear the same things under the new name.
		const store = { kv: h.pine.agents.kv, tasks: h.pine.tasks };
		renameAgent(h.pine.cfg, store, "helper", "aide");
		const on = (name: string) => JSON.parse(fs.readFileSync(path.join(h.home, "pine.json"), "utf8")).routes.find((r: any) => r.name === name).on;
		assert.deepEqual([on("ended"), on("tick"), on("bell")], ["agent/aide/done", "timer/tick@aide", "source/bell/rang"]);
	} finally {
		await h.close();
	}
});

test("agent routes: route and subscription prompt templates respect agent state.read ACL", async () => {
	const h = await harness({
		pine: {
			main: "main",
			routes: [
				{
					name: "helper-wake",
					of: "helper",
					on: "house/ping",
					agent: "helper",
					prompt: "secret={{state.agent/main/secret}}|allowed={{state.house/mode}}|own={{state.agent/helper/ok}}",
				},
				{
					name: "sub:helper-sub",
					on: "house/sub",
					agent: "helper",
					prompt: "sub-secret={{state.agent/main/secret}}|sub-allowed={{state.house/mode}}|sub-own={{state.agent/helper/ok}}",
				},
			],
		},
		agents: { main: {}, helper: { agent: { listen: ["house/#"], state: { read: ["house/#"] } } } },
	});
	try {
		h.pine.state.set("agent/main/secret", "TOP-SECRET");
		h.pine.state.set("house/mode", "away");
		h.pine.state.set("agent/helper/ok", "ALLOWED");

		for (const [topic, prefix] of [["house/ping", ""], ["house/sub", "sub-"]] as const) {
			const before = h.mock.state.requests.length;
			h.pine.bus.publish(topic, { n: 1 }, { source: "api", trust: "owner" });
			await until(() => h.mock.state.requests.length > before, 4000, `helper turn triggered by ${topic}`);
			const req = JSON.stringify(h.mock.state.requests.at(-1));
			assert.ok(!req.includes("TOP-SECRET"), `${topic}: restricted main-agent state must not leak into helper route prompt`);
			assert.ok(req.includes(`${prefix}allowed=away`), `${topic}: state matching state.read remains readable in route prompt`);
			assert.ok(req.includes(`${prefix}own=ALLOWED`), `${topic}: agent's own state remains readable in route prompt`);
		}
	} finally {
		await h.close();
	}
});
