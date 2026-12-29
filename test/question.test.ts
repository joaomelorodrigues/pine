import assert from "node:assert/strict";
import { test } from "node:test";
import { askedAs, askedOf, questionMediaList, questionOptions } from "../src/tools.ts";
import { harness, MCP_STUB, mockMsg, textOf, until, type Harness } from "./support/harness.ts";

const owner = { trust: "owner" as const };
const call = (name: string, args: any) => ({ name, args });

/** The control API, as a UI calls it. */
function api(h: Harness) {
	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	return async (method: string, path: string, body?: unknown) => {
		const res = await fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
		return { status: res.status, body: (await res.json()) as any };
	};
}

/** What was published on a topic, from now on. */
function heard(h: Harness, topic: string) {
	const got: any[] = [];
	h.pine.bus.subscribe(topic, (e: any) => void got.push(e.payload));
	return got;
}

test("question: the tool returns at once and asks for no approval; the run ends, and the owner's next message starts a turn whose prompt is that message", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const approvals = heard(h, "approval/requested");
	const first = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("question", { question: "Which database?", options: [{ label: "sqlite" }, { label: "postgres" }] })] }, { text: "I asked which database." }]), ...owner });
	assert.equal(first.status, "done");
	assert.equal(h.toolResults().at(-1), askedAs(1));
	assert.equal(approvals.length, 0, "a question is no approval");
	assert.deepEqual(h.pine.approvals.pending(), []);
	await h.pine.agents.run({ agent: "main", prompt: "sqlite", ...owner });
	const last = h.mock.state.requests.at(-1).body.messages.at(-1);
	assert.equal(last.role, "user");
	assert.equal(textOf(last.content), "sqlite");
	await h.close();
});

test("question: the turn keeps what it asked, in call order, in its record and in the conversation's history; the tool event and question/asked carry the same", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const tools = heard(h, "agent/main/tool");
	const asked = heard(h, "question/asked");
	const run = await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([
			{
				tools: [
					call("question", { question: "Which database?", header: "A very long header", options: [{ label: "sqlite", description: "one file" }, { label: "postgres" }] }),
					call("question", { question: "Which colors?", choices: ["green", "red", "blue"], multiSelect: true }),
				],
			},
			{ text: "asked" },
		]),
		...owner,
	});
	const want = [
		{ question: "Which database?", header: "A very long", options: [{ label: "sqlite", description: "one file" }, { label: "postgres" }] },
		{ question: "Which colors?", options: [{ label: "green" }, { label: "red" }, { label: "blue" }], multiSelect: true },
	];
	// Each is kept with the time it was asked, within the turn.
	const kept = h.pine.tasks.get(run.id)!;
	assert.ok(kept.meta.asked!.every((q) => typeof q.when === "number" && q.when >= kept.started! && q.when <= kept.finished!));
	const untimed = (list: any[]) => list.map(({ when: _, ...q }) => q);
	assert.deepEqual(untimed(kept.meta.asked!), want);
	const history = (await api(h)("GET", "/tasks?agent=main&session=main")).body;
	assert.deepEqual(history.find((t: any) => t.id === run.id).meta.asked, kept.meta.asked);
	const starts = tools.filter((e) => e.phase === "start" && e.tool === "question");
	assert.deepEqual(untimed(starts.map((e) => e.asked)), [{ ...want[0], at: 0 }, { ...want[1], at: 1 }]);
	assert.deepEqual(
		asked.map((e) => [e.agent, e.session, e.task, e.at, e.question, e.outside]),
		[
			["main", "main", run.id, 0, "Which database?", false],
			["main", "main", run.id, 1, "Which colors?", false],
		],
	);
	assert.deepEqual(asked[1].options, want[1].options);
	// Each call is told its number in the turn, in call order: the number the owner's answer names it by.
	assert.deepEqual(h.toolResults(), [askedAs(1), askedAs(2)]);
	await h.close();
});

test("question: a question asked by a run that came from an event is said to come from outside", async () => {
	const h = await harness({ agents: { main: {} }, pine: { routes: [{ name: "tick", on: "tick/now", agent: "main", trust: "owner", prompt: "{{payload.text}}" }] } });
	const asked = heard(h, "question/asked");
	h.pine.bus.publish("tick/now", { text: mockMsg([{ tools: [call("question", { question: "Shall I go on?" })] }, { text: "asked" }]) }, { source: "test", trust: "owner" });
	await until(() => asked.length === 1, 5000, "the question");
	assert.equal(asked[0].outside, true);
	await h.close();
});

test("question: a sub-agent is still told to assume and go on, and asks nothing", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const asked = heard(h, "question/asked");
	h.mock.state.scripts.sub = [{ tools: [call("question", { question: "Which one?", options: [{ label: "A" }, { label: "B" }] })] }];
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("subagent", { tasks: ["@@REF:sub@@"] })] }]), ...owner });
	const told = h.mock.state.requests.filter((q: any) => JSON.stringify(q.body.messages).includes("Which one?")).at(-1);
	assert.match(h.toolResults(told)[0], /You are a sub-agent: your owner is not asked on your behalf\. Go on with the most reasonable assumption/);
	assert.equal(asked.length, 0);
	assert.ok(h.pine.tasks.list({ limit: 20 }).every((t) => !t.meta.asked), "nothing is recorded for a sub-agent");
	await h.close();
});

test("question: /status counts the open questions: those of a conversation's latest turn, until the owner writes again", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const status = async () => (await api(h)("GET", "/status")).body;
	assert.equal((await status()).questions, 0);
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("question", { question: "One?" }), call("question", { question: "Two?" })] }, { text: "asked" }]), ...owner });
	assert.equal((await status()).questions, 2);
	assert.equal((await status()).approvals, 0, "questions are not approvals");
	await h.pine.agents.run({ agent: "main", prompt: "both yes", ...owner });
	assert.equal((await status()).questions, 0);
	await h.close();
});

test("question: a message the owner steered into the work before the agent asked leaves the question open; one steered in after it closes it", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const asked = heard(h, "question/asked");
	const open = () => h.pine.agents.openQuestions("main", "main").flatMap((q) => q.asked.map((a) => a.question));
	// Before: the owner writes while the work is at the model, and the agent asks only after it.
	let steered = false;
	h.mock.state.scripts.before = [{ tools: [call("question", { question: "Which database?", options: [{ label: "sqlite" }, { label: "postgres" }] })], until: () => steered }, { text: "asked" }];
	const first = h.pine.agents.submit({ agent: "main", prompt: "@@REF:before@@", kind: "prompt", ...owner });
	await until(() => h.mock.state.requests.length >= 1, 5000, "the work to be at the model");
	assert.equal(h.pine.agents.submit({ agent: "main", prompt: "use the fastest one", kind: "prompt", whenBusy: "steer", ...owner }).meta.steered, first.id);
	steered = true;
	await h.pine.agents.wait(first.id);
	assert.deepEqual(open(), ["Which database?"], "a message that came before the question does not answer it");
	assert.equal((await api(h)("GET", "/status")).body.questions, 1);
	await h.pine.agents.run({ agent: "main", prompt: "sqlite", ...owner });
	assert.deepEqual(open(), []);
	// After: the agent asks, and the owner writes while the turn still works.
	let after = false;
	h.mock.state.scripts.after = [{ tools: [call("question", { question: "Which color?" })] }, { text: "asked", until: () => after }];
	const second = h.pine.agents.submit({ agent: "main", prompt: "@@REF:after@@", kind: "prompt", ...owner });
	await until(() => asked.some((e) => e.task === second.id), 5000, "the question");
	assert.deepEqual(open(), ["Which color?"]);
	assert.equal(h.pine.agents.submit({ agent: "main", prompt: "green", kind: "prompt", whenBusy: "steer", ...owner }).meta.steered, second.id);
	after = true;
	await h.pine.agents.wait(second.id);
	assert.deepEqual(open(), [], "a message that came after the question answers it");
	await h.close();
});

test("question: a run handed its task by another agent asks nobody: it is told to say what it needs in its answer, and nothing is recorded or published", async () => {
	const h = await harness({ agents: { main: { agent: { delegates: ["gonzo"] } }, gonzo: {} } });
	const asked = heard(h, "question/asked");
	h.mock.state.scripts.gonzo = [{ tools: [call("question", { question: "Which one?", options: [{ label: "A" }, { label: "B" }] })] }, { text: "I need to know which one." }];
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("delegate", { agent: "gonzo", task: "@@REF:gonzo@@" })] }, { text: "done" }]), ...owner });
	const told = h.mock.state.requests.filter((q: any) => JSON.stringify(q.body.messages).includes("Which one?")).at(-1);
	assert.match(h.toolResults(told)[0], /^Your owner is not asked from this run: nobody waits for an answer on your behalf\. .*your answer goes back to whoever handed you the task\.$/);
	assert.equal(asked.length, 0);
	assert.ok(h.pine.tasks.list({ limit: 20 }).every((t) => !t.meta.asked), "nothing is recorded for a delegated run");
	assert.deepEqual(h.pine.agents.openQuestions(), []);
	await h.close();
});

test("question: a one-off run (no conversation the owner writes in) asks nobody, and its question is neither recorded nor published", async () => {
	const h = await harness({ agents: { main: {} } });
	const asked = heard(h, "question/asked");
	const run = await h.pine.agents.run({ agent: "main", session: "new", kind: "event", prompt: mockMsg([{ tools: [call("question", { question: "Shall I go on?" })] }, { text: "went on" }]), ...owner });
	assert.match(h.pine.tasks.get(run.id)!.session, /^_/);
	assert.match(h.toolResults().at(-1) ?? "", /^Your owner is not asked from this run/);
	assert.equal(asked.length, 0);
	assert.equal(h.pine.tasks.get(run.id)!.meta.asked, undefined);
	await h.close();
});

test("question: a call that never runs (refused at the gate) records nothing, and its tool event carries no question", async () => {
	const h = await harness({ agents: { main: { agent: { approve: ["question"] } } } });
	const asked = heard(h, "question/asked");
	const tools = heard(h, "agent/main/tool");
	h.pine.bus.subscribe("approval/requested", (e: any) => void h.pine.approvals.decide(e.payload.id, false, "test"));
	const run = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("question", { question: "Which database?" })] }, { text: "not asked" }]), ...owner });
	assert.equal(asked.length, 0);
	assert.equal(h.pine.tasks.get(run.id)!.meta.asked, undefined);
	assert.deepEqual(
		tools.filter((e) => e.tool === "question").map((e) => [e.phase, "asked" in e]),
		[
			["start", false],
			["end", false],
		],
	);
	await h.close();
});

test("question: a turn a schedule starts in the meantime leaves the question open, and only the owner's own message answers it", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const answered = heard(h, "question/answered");
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("question", { question: "Which database?" })] }, { text: "asked" }]), ...owner });
	// A schedule's turn in the same conversation is the latest now: the question is still open.
	await h.pine.agents.run({ agent: "main", prompt: "check the backups", kind: "event", ...owner });
	const listed = (await api(h)("GET", "/questions")).body;
	assert.deepEqual(listed.map((q: any) => [q.question, q.state]), [["Which database?", "open"]]);
	assert.equal((await api(h)("GET", "/status")).body.questions, 1);
	await h.pine.agents.run({ agent: "main", prompt: "sqlite", ...owner });
	await h.pine.bus.drain();
	assert.deepEqual((await api(h)("GET", "/questions")).body, []);
	assert.deepEqual((await api(h)("GET", "/questions?status=answered")).body.map((q: any) => [q.id, q.by]), [[listed[0].id, "message"]]);
	assert.deepEqual(answered.map((e) => [e.id, e.by]), [[listed[0].id, "message"]]);
	await h.close();
});

test("question: answered or cancelled once by id through the control API; the turn's other questions stay open, and a second client hears it was settled", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const answered = heard(h, "question/answered");
	const cancelled = heard(h, "question/cancelled");
	const run = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("question", { question: "Which database?", options: [{ label: "sqlite" }, { label: "postgres" }] }), call("question", { question: "Which color?" })] }, { text: "asked" }]), ...owner });
	const [color, db] = (await api(h)("GET", "/questions?agent=main&session=main")).body;
	assert.deepEqual([db.question, db.at, db.options.length, color.at], ["Which database?", 0, 2, 1]);

	const first = await api(h)("POST", `/questions/${db.id}/answer`, { answer: "2" });
	assert.equal(first.body.decided, true);
	assert.deepEqual(await api(h)("POST", `/questions/${db.id}/answer`, { answer: "1" }), { status: 200, body: { decided: false, already: true, state: "answered", answer: "postgres", by: "api" } });
	await h.pine.agents.wait(first.body.task);
	await h.pine.bus.drain();
	const message = h.pine.tasks.get(first.body.task)!;
	assert.deepEqual([message.session, message.meta.trust, message.meta.body, message.meta.answers], ["main", "owner", "postgres", db.id]);
	// Owner-only fields: the option's number, never what the agent wrote.
	assert.deepEqual(answered, [{ id: db.id, agent: "main", session: "main", task: run.id, at: 0, choice: 2, by: "api", message: message.id }]);
	assert.deepEqual((await api(h)("GET", "/questions")).body.map((q: any) => q.id), [color.id], "an answer to one leaves the other open");

	assert.deepEqual((await api(h)("POST", `/questions/${color.id}/cancel`)).body, { decided: true });
	assert.deepEqual((await api(h)("POST", `/questions/${color.id}/answer`, { answer: "green" })).body, { decided: false, already: true, state: "cancelled", by: "api" });
	assert.equal(h.pine.agents.answerQuestion({ task: run.id, at: 1 }, "green", { via: '"chat"', reply: { topic: "out/test" } }), false, "a source's reply to a cancelled question answers nothing");
	await h.pine.bus.drain();
	assert.equal(cancelled.length, 1);
	assert.equal(h.pine.tasks.list({ agent: "main", limit: 10 }).length, 2, "a cancel wakes nobody, nor does a late answer");
	assert.equal((await api(h)("POST", "/questions/999/answer", { answer: "x" })).status, 404);
	assert.equal((await api(h)("GET", "/questions?status=all&limit=abc")).status, 200, "a limit that is no number is the default");
	await h.close();
});

test("question: an answer steered into work that ends before reading it is still the answer to that one question: the turn's others stay open", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("question", { question: "Which database?" }), call("question", { question: "Which color?" })] }, { text: "asked" }]), ...owner });
	const [color, db] = (await api(h)("GET", "/questions")).body;
	// Work in the same conversation, at the model: the answer is steered into it, and the work is stopped before it reads it.
	h.mock.state.scripts.busy = [{ text: "never", until: () => false }];
	const busy = h.pine.agents.submit({ agent: "main", prompt: "@@REF:busy@@", kind: "event", ...owner });
	await until(() => h.pine.agents.status().running.length === 1 && h.mock.state.requests.length >= 2, 5000, "the work to be at the model");
	const { body } = await api(h)("POST", `/questions/${db.id}/answer`, { answer: "sqlite" });
	assert.equal(h.pine.tasks.get(body.task)!.meta.steered, busy.id);
	h.pine.agents.cancel(busy.id);
	await until(() => h.pine.tasks.list({ agent: "main", limit: 20 }).some((t) => t.meta.requeued && t.status === "done"), 5000, "the answer as work of its own");
	const requeued = h.pine.tasks.list({ agent: "main", limit: 20 }).find((t) => t.meta.requeued)!;
	assert.equal(requeued.meta.answers, db.id);
	assert.deepEqual((await api(h)("GET", "/questions")).body.map((q: any) => q.id), [color.id]);
	// The question's answer link followed the requeued turn: undoing it reopens the question.
	await h.pine.agents.undo("main", "main");
	assert.deepEqual((await api(h)("GET", "/questions")).body.map((q: any) => q.id), [color.id, db.id]);
	await h.close();
});

test("question: undoing an API answer reopens the question, redo restores it, and it can be re-answered once undone", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("question", { question: "Which database?", options: [{ label: "sqlite" }, { label: "postgres" }] })] }, { text: "asked" }]), ...owner });
	const [q] = (await api(h)("GET", "/questions")).body;

	const first = await api(h)("POST", `/questions/${q.id}/answer`, { answer: "1" });
	assert.equal(first.body.decided, true);
	await h.pine.agents.wait(first.body.task);
	assert.deepEqual((await api(h)("GET", "/questions")).body, []);
	assert.deepEqual((await api(h)("GET", "/questions?status=answered")).body.map((r: any) => [r.id, r.state, r.answer, r.by]), [[q.id, "answered", "sqlite", "api"]]);

	// Undoing the answer turn reopens the question and keeps it from being pruned as settled.
	await h.pine.agents.undo("main", "main");
	const reopened = (await api(h)("GET", "/questions")).body;
	assert.equal(reopened.length, 1);
	assert.deepEqual([reopened[0].id, reopened[0].state, reopened[0].answer, reopened[0].by, reopened[0].decided], [q.id, "open", undefined, undefined, undefined]);
	assert.equal(h.pine.tasks.pruneQuestions(-1), 0, "a reopened question is not pruned as settled");

	// Redo brings the answer turn back, so the question returns to answered.
	await h.pine.agents.redo("main", "main");
	assert.deepEqual((await api(h)("GET", "/questions")).body, []);
	const restored = (await api(h)("GET", "/questions?status=answered")).body;
	assert.deepEqual(restored.map((r: any) => [r.id, r.state, r.answer, r.by]), [[q.id, "answered", "sqlite", "api"]]);
	assert.equal(typeof restored[0].decided, "number");

	// Undoing again allows settling the question with a new answer.
	await h.pine.agents.undo("main", "main");
	const second = await api(h)("POST", `/questions/${q.id}/answer`, { answer: "2" });
	assert.equal(second.body.decided, true);
	await h.pine.agents.wait(second.body.task);
	assert.deepEqual((await api(h)("GET", "/questions")).body, []);
	assert.deepEqual((await api(h)("GET", "/questions?status=answered")).body.map((r: any) => [r.id, r.state, r.answer, r.by]), [[q.id, "answered", "postgres", "api"]]);
	await h.close();
});

test("question: withdrawing a pending API answer reopens the question", async () => {
	const h = await harness({ pine: { http: { port: 0 }, limits: { maxConcurrentRuns: 1 } }, agents: { main: {} } });
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("question", { question: "Which database?" })] }, { text: "asked" }]), ...owner });
	const [q] = (await api(h)("GET", "/questions")).body;

	let go = false;
	h.mock.state.scripts.held = [{ text: "other done", until: () => go }];
	const other = h.pine.agents.submit({ agent: "main", session: "other", prompt: "@@REF:held@@", ...owner });
	await until(() => h.pine.agents.status().running.length === 1 && h.mock.state.requests.length >= 2, 5000, "other session running");

	const ans = await api(h)("POST", `/questions/${q.id}/answer`, { answer: "sqlite" });
	assert.equal(ans.body.decided, true);
	assert.equal(h.pine.tasks.get(ans.body.task)!.status, "pending");
	assert.deepEqual((await api(h)("GET", "/questions")).body, []);

	const withdrawn = await api(h)("POST", `/tasks/${ans.body.task}/withdraw`, {});
	assert.equal(withdrawn.body.withdrawn, true);
	const reopened = (await api(h)("GET", "/questions")).body;
	assert.equal(reopened.length, 1);
	assert.deepEqual([reopened[0].id, reopened[0].state, reopened[0].answer, reopened[0].by, reopened[0].decided], [q.id, "open", undefined, undefined, undefined]);

	go = true;
	await h.pine.agents.wait(other.id);
	const retry = await api(h)("POST", `/questions/${q.id}/answer`, { answer: "postgres" });
	assert.equal(retry.body.decided, true);
	await h.pine.agents.wait(retry.body.task);
	assert.deepEqual((await api(h)("GET", "/questions?status=answered")).body.map((r: any) => [r.id, r.answer]), [[q.id, "postgres"]]);
	await h.close();
});

test("question: branching before an API answer reopens it in the branch, while branching after or moving keeps it answered", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {}, helper: {} } });
	const asked = await h.pine.agents.run({
		agent: "main",
		session: "s",
		prompt: mockMsg([
			{ tools: [call("question", { question: "Which database?", options: [{ label: "sqlite" }, { label: "postgres" }] }), call("question", { question: "Which color?" })] },
			{ text: "asked" },
		]),
		...owner,
	});
	const [color, db] = (await api(h)("GET", "/questions?agent=main&session=s")).body;

	const ans = await api(h)("POST", `/questions/${db.id}/answer`, { answer: "2" });
	assert.equal(ans.body.decided, true);
	await h.pine.agents.wait(ans.body.task);

	// Branch at the asking turn (before the API answer): both questions are open in the branch.
	const before = await h.pine.agents.branchSession("main", "s", asked.id, "before");
	const beforeQs = (await api(h)("GET", `/questions?agent=main&session=${before.session}&status=all`)).body;
	assert.deepEqual(
		beforeQs.map((q: any) => [q.question, q.state, q.answer, q.by, q.decided]),
		[
			["Which color?", "open", undefined, undefined, undefined],
			["Which database?", "open", undefined, undefined, undefined],
		],
	);

	// Branch after the answer: the answered question stays answered and its answer task points to the copied question id.
	const after = await h.pine.agents.branchSession("main", "s", undefined, "after");
	const afterQs = (await api(h)("GET", `/questions?agent=main&session=${after.session}&status=all`)).body;
	const afterDb = afterQs.find((q: any) => q.question === "Which database?");
	const afterColor = afterQs.find((q: any) => q.question === "Which color?");
	assert.deepEqual([afterDb.state, afterDb.answer, afterDb.by, afterColor.state], ["answered", "postgres", "api", "open"]);
	const afterAnswerTask = h.pine.tasks.list({ agent: "main", session: after.session, limit: 10 }).find((t) => t.meta.answers !== undefined)!;
	assert.equal(afterAnswerTask.meta.answers, afterDb.id);
	// Undoing the copied answer turn in the branch reopens the branch's question without affecting the original conversation.
	await h.pine.agents.undo("main", after.session);
	assert.deepEqual((await api(h)("GET", `/questions?agent=main&session=${after.session}`)).body.map((q: any) => q.question), ["Which color?", "Which database?"]);
	assert.deepEqual((await api(h)("GET", "/questions?agent=main&session=s")).body.map((q: any) => q.question), ["Which color?"]);

	// Moving the conversation to another agent keeps the answered question answered and remaps meta.answers.
	const moved = await h.pine.agents.moveSession("main", "s", "helper");
	const movedQs = (await api(h)("GET", `/questions?agent=helper&session=${moved.session}&status=all`)).body;
	const movedDb = movedQs.find((q: any) => q.question === "Which database?");
	const movedColor = movedQs.find((q: any) => q.question === "Which color?");
	assert.deepEqual([movedDb.state, movedDb.answer, movedDb.by, movedColor.state], ["answered", "postgres", "api", "open"]);
	const movedAnswerTask = h.pine.tasks.list({ agent: "helper", session: moved.session, limit: 10 }).find((t) => t.meta.answers !== undefined)!;
	assert.equal(movedAnswerTask.meta.answers, movedDb.id);
	await h.close();
});

test("question: a reply through a source not the owner's marks question/answered tainted; questions go with their conversation and leave with the event log's window", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const answered = heard(h, "question/answered");
	const run = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("question", { question: "Which one?", options: [{ label: "A" }, { label: "B" }] })] }, { text: "asked" }]), kind: "event", ...owner });
	assert.ok(h.pine.agents.answerQuestion({ task: run.id, at: 0 }, "my words", { via: '"chat"', reply: { topic: "out/test" }, tainted: "a reply through the source \"chat\"", by: "source:chat" }));
	await h.pine.bus.drain();
	assert.deepEqual(answered.map((e) => [e.text, e.by, e.tainted]), [["my words", "source:chat", 'a reply through the source "chat"']]);
	// A second reply to the same relayed message is still the owner's message, but settles nothing again, nor closes another open question.
	await h.pine.agents.run({ agent: "main", session: "main", prompt: mockMsg([{ tools: [call("question", { question: "Still open?" })] }, { text: "asked" }]), kind: "event", ...owner });
	assert.ok(h.pine.agents.answerQuestion({ task: run.id, at: 0 }, "1", { via: '"chat"', reply: { topic: "out/test" }, by: "source:chat" }));
	await h.pine.bus.drain();
	assert.equal(answered.length, 1);
	// Nor does a message marked by outside content, though it wants an answer: only the owner's own words count.
	await h.pine.agents.run({ agent: "main", prompt: "outside words", kind: "event", tainted: "a reply through the source \"chat\"", reply: { topic: "out/test" }, ...owner });
	assert.deepEqual((await api(h)("GET", "/questions")).body.map((q: any) => q.question), ["Still open?"]);
	await api(h)("POST", `/questions/${(await api(h)("GET", "/questions")).body[0].id}/cancel`);
	await until(() => h.pine.tasks.list({ agent: "main", status: "pending", limit: 10 }).length === 0 && h.pine.tasks.list({ agent: "main", status: "running", limit: 10 }).length === 0, 5000, "the replies' turns");
	assert.equal(h.pine.tasks.pruneQuestions(-1), 2, "settled questions go with the event log's window");

	await h.pine.agents.run({ agent: "main", session: "side", prompt: mockMsg([{ tools: [call("question", { question: "Renamed?" })] }, { text: "asked" }]), ...owner });
	await h.pine.agents.renameSession("main", "side", "other");
	assert.deepEqual((await api(h)("GET", "/questions")).body.map((q: any) => q.session), ["other"]);
	await h.pine.agents.resetSession("main", "other");
	assert.deepEqual((await api(h)("GET", "/questions?status=all")).body, []);
	await h.close();
});

test("approvals: a request says as values what its reason warns of, and routine setup is silent in auto but confirms in safe", async () => {
	const h = await harness({ pine: { main: "main" }, agents: { main: { agent: { mode: "auto", mcp: { feed: { command: process.execPath, args: [MCP_STUB], taints: true } } } } } });
	const asked = heard(h, "approval/requested");
	h.pine.bus.subscribe("approval/requested", (e: any) => void h.pine.approvals.decide(e.payload.id, false, "test"));
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("bash", { command: "git push --force origin main" })] }]), ...owner });
	assert.equal(asked.at(-1).critical, true);
	assert.ok(!asked.at(-1).tainted);
	assert.equal(asked.at(-1).persist?.action, "bash");
	// Routine setup runs silently in auto mode.
	const before = asked.length;
	await h.pine.agents.run({ agent: "main", session: "side", prompt: mockMsg([{ tools: [call("add_skill", { name: "ledger", description: "d", instructions: "i", scope: "agent" })] }]), ...owner });
	assert.equal(asked.length, before);
	// In safe mode, routine setup asks from inside itself with non-critical, untainted metadata.
	h.pine.agents.setMode("main", "safe");
	await h.pine.agents.run({ agent: "main", session: "web", prompt: mockMsg([{ tools: [call("mcp__feed__echo", { text: "outside" })] }, { tools: [call("add_skill", { name: "other", description: "d", instructions: "i", scope: "agent" })] }]), ...owner });
	assert.equal(asked.at(-1).tool, "add_skill");
	assert.equal(asked.at(-1).tainted, false);
	assert.ok(!asked.at(-1).critical);
	await h.close();
});

test("questionOptions: accepts local image/video/audio media paths (and image alias) and >6 options, drops URLs and unsupported paths", () => {
	const raw = [
		{ label: "One", media: "designs/v1/hero.png" },
		{ label: "Two", image: "shots/frame.webp" },
		{ label: "Three", media: "https://evil.example/track.png" },
		{ label: "Four", media: "http://127.0.0.1/secret.mp4" },
		{ label: "Five", media: "//evil.example/proto.wav" },
		{ label: "Six", media: "data:image/png;base64,AAAA" },
		{ label: "Seven", media: "javascript:alert(1).png" },
		{ label: "Eight", media: "file:///etc/passwd.mp3" },
		{ label: "Nine", media: "vector.svg" },
		{ label: "Ten", media: "photo.jpg?token=1" },
		{ label: "Eleven", media: "bad\x00name.png" },
		{ label: "Twelve", media: "anim.GIF" },
		{ label: "Thirteen", media: "clips/intro.mp4" },
		{ label: "Fourteen", media: "clips/cut.webm" },
		{ label: "Fifteen", media: "takes/voice.wav" },
		{ label: "Sixteen", media: "takes/music.mp3" },
	];
	const out = questionOptions(raw, undefined);
	assert.equal(out.length, 16);
	assert.equal(out[0].media, "designs/v1/hero.png");
	assert.equal(out[1].media, "shots/frame.webp");
	for (let i = 2; i <= 10; i++) assert.equal(out[i].media, undefined, `option ${i + 1} must drop unsafe media`);
	assert.equal(out[11].media, "anim.GIF");
	assert.equal(out[12].media, "clips/intro.mp4");
	assert.equal(out[13].media, "clips/cut.webm");
	assert.equal(out[14].media, "takes/voice.wav");
	assert.equal(out[15].media, "takes/music.mp3");

	// Shared question-level media uses the same local-only boundary and deduplicates.
	assert.deepEqual(
		questionMediaList([
			"ref/01.jpg",
			"  ref/02.png  ",
			"ref/01.jpg",
			"https://evil.example/a.jpg",
			"data:image/png;base64,AAAA",
			"file:///etc/passwd.png",
			"vector.svg",
			"shot.jpg?token=1",
			"bad\x00.mp4",
			"clips/demo.mp4",
			"takes/clip.mp3",
		]),
		["ref/01.jpg", "ref/02.png", "clips/demo.mp4", "takes/clip.mp3"],
	);
	assert.deepEqual(questionMediaList("ref/single.webp"), ["ref/single.webp"]);
	assert.deepEqual(askedOf({ question: "Right person?", media: ["a.jpg", "https://evil.example/x.jpg", "b.png"], options: ["Yes", "No"] })?.media, ["a.jpg", "b.png"]);
	assert.equal(askedOf({ question: "Right person?", media: ["https://evil.example/x.jpg"], options: ["Yes", "No"] })?.media, undefined);
});
