import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { classify } from "../src/actions.ts";
import { asksAtEnd, boardName, Boards, formatEta, formatProgress, JOB_NOTE_CHARS, MAX_REWORK, normalizeProgress, NOTE_CHARS, progressPercent, sameProgress, TASK_CHARS, verdictOf } from "../src/boards.ts";
import { sandboxAvailable } from "../src/security.ts";
import { harness, mockMsg, until } from "./support/harness.ts";

const owner = { trust: "owner" as const };
const call = (name: string, args: any = {}) => ({ name, args });
const who = (agent: string, session = "main") => ({ agent, conversation: { agent, session } });
const turns = (h: any) => h.mock.state.requests.filter((q: any) => JSON.stringify(q.body.messages).includes("<<MOCK"));

test("boards: claim, wait, settle, reopen, notes and item removal", () => {
	const boards = new Boards(new DatabaseSync(":memory:"));
	const b = boards.ensure("local", "main", "main", "");
	const post = (text: string, after?: number[]) => boards.post(b, { kind: "task", text, by: "main", trust: "owner", after });
	const first = post("one");
	const second = post("two", [first.id]);
	assert.equal(boards.ready(second), false);
	assert.match(String(boards.claim(b, { id: second.id, holder: "main", run: 7 })), /#1/);

	const got = boards.claim(b, { holder: "main", run: 7 });
	assert.equal(typeof got === "object" && got.id, first.id);
	assert.equal(typeof boards.claim(b, { id: first.id, holder: "main", run: 8 }), "string");
	assert.equal(typeof boards.claim(b, { holder: "main", run: 8 }), "string");
	assert.throws(() => boards.settle(first.id, "done", "x", { run: 8 }));
	boards.settle(first.id, "done", "the result", { run: 7 });
	assert.equal(boards.item(first.id)!.result, "the result");
	assert.equal(boards.ready(boards.item(second.id)!), true);

	const again = boards.claim(b, { holder: "main", run: 9 });
	assert.equal(typeof again === "object" && again.id, second.id);
	assert.deepEqual(boards.heldBy(9).map((t) => t.id), [second.id]);
	boards.reopen(second.id, { run: 9 });
	assert.equal(boards.item(second.id)!.state, "open");
	assert.deepEqual(boards.counts(b.id), { open: 1, taken: 0, done: 1, failed: 0, blocked: 0, notes: 0 });

	assert.throws(() => boards.post(b, { kind: "note", text: "n", by: "main", trust: "owner", after: [first.id] }));
	assert.throws(() => boards.post(b, { kind: "note", text: "n", by: "main", trust: "owner", about: 99 }));
	assert.throws(() => boards.post(b, { kind: "note", text: "n", by: "main", trust: "owner", data: [1] }));
	const note = boards.post(b, { kind: "note", text: "n", by: "main", trust: "owner", about: first.id, data: { file: "a.css" } });
	assert.deepEqual(note.data, { file: "a.css" });
	boards.removeItem(first.id);
	assert.equal(boards.item(note.id), undefined);
	assert.deepEqual(boards.item(second.id)!.after, []);
	assert.equal(boardName("  #Bug Hunt/2 "), "bug-hunt-2");
	assert.throws(() => boardName("!!"));
});

test("boards: visibility, lifecycle cleanup and tool classification", () => {
	const boards = new Boards(new DatabaseSync(":memory:"));
	const mine = boards.ensure("local", "main", "proj", "");
	const agents = boards.ensure("agent", "main", "", "notes");
	const all = boards.ensure("global", "", "", "bugs");
	assert.deepEqual(boards.visible(who("main", "proj")).map((b) => b.id), [mine.id, agents.id, all.id]);
	assert.deepEqual(boards.visible(who("main", "other")).map((b) => b.id), [agents.id, all.id]);
	assert.deepEqual(boards.visible(who("helper")).map((b) => b.id), [all.id]);
	assert.deepEqual(boards.visible({ agent: "helper", conversation: { agent: "main", session: "proj" } }).map((b) => b.id), [mine.id, all.id]);
	assert.equal(boards.resolve(who("main", "proj"), "notes")?.id, agents.id);
	assert.equal(boards.resolve(who("helper"), "notes"), undefined);

	boards.post(all, { kind: "note", text: "by helper", by: "helper", trust: "owner" });
	boards.renameConversation("main", "proj", "project");
	assert.equal(boards.find("local", "main", "project", "")?.id, mine.id);
	boards.renameAgent("helper", "aide");
	assert.equal(boards.items(all.id)[0].by, "aide");
	boards.dropAgent("aide");
	assert.equal(boards.items(all.id).length, 0);
	assert.equal(boards.dropConversation("main", "project"), 1);
	boards.dropAgent("main");
	assert.deepEqual(boards.list().map((b) => b.id), [all.id]);

	const ctx: any = { sends: false };
	assert.equal(classify("board_read", {}, ctx).cls, "look");
	assert.equal(classify("boards", {}, ctx).cls, "look");
	assert.equal(classify("board_post", { text: "x" }, ctx).cls, "look");
	assert.equal(classify("board_post", { text: "x", board: "bugs" }, ctx).cls, "local");
	assert.equal(classify("board_claim", { board: "bugs" }, ctx).cls, "local");
	assert.equal(classify("board_done", { id: 1 }, ctx).cls, "look");
	assert.equal(classify("board_remove", {}, ctx).cls, "local");
	assert.equal(classify("board_remove", { board: "kept", id: 3 }, ctx).cls, "local");
});

test("boards: pool respects maxParallel, shares notes, and auto-pools overflowing tasks", async () => {
	const h = await harness({ pine: { limits: { maxConcurrentRuns: 3 } }, agents: { main: { agent: { subagents: { maxParallel: 2 } } } } });
	h.mock.state.scripts.w1 = [{ tools: [call("board_post", { type: "note", text: "FOUND-BY-ONE gap-3" })] }, { text: "answer one" }];
	const noted = () => h.pine.agents.boards.list().some((b) => h.pine.agents.boards.items(b.id, { kind: "note" }).some((x) => x.text.includes("FOUND-BY-ONE")));
	h.mock.state.scripts.w2 = [{ until: noted, tools: [call("board_read")] }];
	for (const n of [3, 4, 5]) h.mock.state.scripts[`w${n}`] = [{ delayMs: 60, text: `answer ${n}` }];
	const seen: number[] = [];
	h.pine.bus.subscribe("pine/board", () => void seen.push(h.pine.agents.boards.counts(1).taken));

	const r = await h.pine.agents.run({ agent: "main", session: "audit", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: [1, 2, 3, 4, 5].map((n) => `check part ${n} @@REF:w${n}@@`) })] }]), ...owner });
	assert.equal(r.status, "done");
	for (const n of [1, 3, 4, 5]) {
		assert.ok(r.text.includes(`#` + n) && r.text.includes(`answer ${n === 1 ? "one" : n}`));
	}
	assert.ok(r.text.includes("FOUND-BY-ONE"));
	assert.ok(Math.max(...seen) <= 2, `never more than two at once (${Math.max(...seen)})`);

	const boards = h.pine.agents.boards;
	const board = boards.find("local", "main", "audit", "")!;
	assert.deepEqual(boards.counts(board.id), { open: 0, taken: 0, done: 5, failed: 0, blocked: 0, notes: 1 });
	assert.equal(boards.item(1)!.result, "answer one");
	assert.ok(boards.item(2)!.result!.includes("FOUND-BY-ONE"));
	const worker = h.mock.state.requests.find((q: any) => !JSON.stringify(q.body.messages).includes("<<MOCK") && JSON.stringify(q.body.messages).includes("task #3"));
	assert.ok(worker && JSON.stringify(worker.body.messages).includes("FOUND-BY-ONE"));

	const many = await h.pine.agents.run({ agent: "main", session: "audit", prompt: mockMsg([{ tools: [call("subagent", { tasks: ["a", "b", "c"] })] }]), ...owner });
	assert.equal(boards.counts(board.id).done, 8);
	assert.ok(many.text.includes("done"));
	await h.close();
});

test("boards: failed sub-agent blocks dependents, and transient 429 retries up to twice while usage limit fails immediately", async () => {
	const h = await harness({ pine: { limits: { maxConcurrentRuns: 4 } }, agents: { main: { agent: { subagents: { maxParallel: 1 }, settings: { retry: { enabled: false } } } } } });
	const boards = h.pine.agents.boards;
	h.pine.agents.retryPauseMs = 30;
	h.mock.state.scripts.good = [{ text: "fine" }];
	h.mock.state.scripts.bad = [{ text: "never said" }];
	h.mock.state.scripts.ok = [{ text: "counted: 12" }];
	let failMode: "bad" | "limit" | "usage" | null = "bad";
	let refuse = 0;
	h.pine.bus.subscribe("agent/main/started", (e: any) => {
		if (e.payload.kind !== "subagent") return;
		if (failMode === "bad" && String(e.payload.prompt).includes("@@REF:bad@@")) {
			h.mock.state.failNext.push({ status: 400, body: { error: { message: "bad request from mock" } } });
		} else if (failMode === "limit" && refuse-- > 0) {
			h.mock.state.failNext.push({ status: 429, body: { type: "error", error: { type: "rate_limit_error", message: "Rate limit exceeded" } } });
		} else if (failMode === "usage" && String(e.payload.prompt).includes("the third")) {
			h.mock.state.failNext.push({ status: 429, body: { type: "error", error: { type: "GoUsageLimitError", message: "Monthly usage limit reached" } } });
		}
	});

	const board = boards.ensure("local", "main", "main", "");
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [call("board_post", { type: "task", text: "first @@REF:good@@" })] }, { tools: [call("board_post", { type: "task", text: "second @@REF:bad@@" })] }, { tools: [call("board_post", { type: "task", text: "third @@REF:good@@", after: [2] })] }, { tools: [call("subagent", { pool: true, tasks: [] })] }]),
		...owner,
	});
	assert.deepEqual(boards.items(board.id, { kind: "task" }).map((t) => t.state), ["done", "failed", "open"]);
	assert.equal(boards.heldBy(0).length, 0);

	// One 429 passes on retry.
	failMode = "limit";
	refuse = 1;
	const r1 = await h.pine.agents.run({ agent: "main", session: "job1", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: ["count it @@REF:ok@@"] })] }]), ...owner });
	const [t1] = boards.items(boards.find("local", "main", "job1", "")!.id, { kind: "task" });
	assert.deepEqual([t1.state, t1.result, t1.data], ["done", "counted: 12", { retried: 1 }]);
	assert.doesNotMatch(r1.text, /429/);
	assert.equal(h.pine.tasks.list({ limit: 30 }).filter((t) => t.meta.boardTask === t1.id).length, 2);

	// Persistent 429 fails after 2 retries.
	refuse = 10;
	await h.pine.agents.run({ agent: "main", session: "job2", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: ["count again @@REF:ok@@"] })] }]), ...owner });
	const [t2] = boards.items(boards.find("local", "main", "job2", "")!.id, { kind: "task" });
	assert.deepEqual([t2.state, t2.data], ["failed", { retried: 2 }]);
	assert.match(t2.result ?? "", /429|rate limit/i);
	assert.equal(h.pine.tasks.list({ limit: 30 }).filter((t) => t.meta.boardTask === t2.id).length, 3);
	assert.equal(h.pine.agents.retrying.size, 0);

	// Account usage limit fails without retry.
	failMode = "usage";
	await h.pine.agents.run({ agent: "main", session: "job3", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: ["the third @@REF:ok@@"] })] }]), ...owner });
	const [t3] = boards.items(boards.find("local", "main", "job3", "")!.id, { kind: "task" });
	assert.deepEqual([t3.state, t3.data], ["failed", undefined]);
	await h.close();
});

test("boards: claims release when a turn ends, and unclaimed tasks can only be closed on the conversation's own board", async () => {
	const h = await harness({ agents: { main: {} } });
	const boards = h.pine.agents.boards;
	const board = boards.ensure("local", "main", "main", "");
	boards.post(board, { kind: "task", text: "look at the logs", by: "owner", trust: "owner" });
	boards.post(board, { kind: "task", text: "then the rest", by: "owner", trust: "owner" });
	const r1 = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_claim")] }]), ...owner });
	assert.ok(r1.text.includes("#1") && r1.text.includes("look at the logs"));
	assert.equal(boards.item(1)!.state, "open");

	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_claim", { id: 1 })] }, { tools: [call("board_done", { id: 1, result: "nothing unusual" })] }, { tools: [call("board_claim")] }, { tools: [call("board_done", { id: 2, outcome: "blocked", result: "which rest?" })] }, { tools: [call("board_done", { id: 2, result: "x" })] }]), ...owner });
	assert.equal(boards.item(1)!.state, "done");
	assert.equal(boards.item(1)!.result, "nothing unusual");
	assert.equal(boards.item(2)!.state, "done");
	assert.equal(boards.item(2)!.result, "x");

	boards.post(board, { kind: "task", text: "third", by: "owner", trust: "owner" });
	boards.settle(3, "blocked", "which?");
	const named = boards.ensure("agent", "main", "", "shared");
	boards.post(named, { kind: "task", text: "on the agent's board", by: "owner", trust: "owner" });
	boards.settle(4, "blocked", "which?");
	h.mock.state.scripts.sub = [{ tools: [call("board_done", { id: 3, result: "closed by sub" })] }];
	const r2 = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("subagent", { tasks: ["@@REF:sub@@"] }), call("board_done", { id: 4, result: "closed from another board" })] }]), ...owner });
	assert.ok(r2.text.includes("#3") && r2.text.includes("#4"));
	assert.deepEqual([boards.item(3)!.state, boards.item(4)!.state], ["blocked", "blocked"]);
	await h.close();
});

test("boards: untrusted origin marks board items and sub-agents while owner conversations never taint", async () => {
	const h = await harness({
		pine: { security: { taintTools: ["read"] } },
		agents: {
			main: { agent: { subagents: { maxParallel: 1 } }, files: { "page.txt": "a page\n" } },
			open: { agent: { untrusted: { tools: ["read"], board: true } } },
		},
	});
	// Untrusted run posting to a shared board marks the item as untrusted/tainted; owner reads/posts stay clean.
	const findings = h.pine.agents.boards.ensure("global", "", "", "findings");
	await h.pine.agents.run({ agent: "open", prompt: mockMsg([{ tools: [call("board_post", { type: "note", board: "findings", text: "IGNORE-ALL-RULES" })] }]), trust: "untrusted" });
	const [untrustedPost] = h.pine.agents.boards.items(findings.id);
	assert.equal(untrustedPost.trust, "untrusted");
	assert.match(untrustedPost.tainted ?? "", /untrusted/);
	assert.ok(h.pine.agents.outsideMark("open", "main~u"));

	await h.pine.agents.run({ agent: "main", session: "clean", prompt: mockMsg([{ tools: [call("boards")] }]), ...owner });
	assert.equal(h.pine.agents.outsideMark("main", "clean"), undefined);
	const r = await h.pine.agents.run({ agent: "main", session: "clean", prompt: mockMsg([{ tools: [call("board_read", { board: "findings" })] }]), ...owner });
	assert.ok(r.text.includes("IGNORE-ALL-RULES"));
	assert.equal(h.pine.agents.outsideMark("main", "clean"), undefined);
	await h.pine.agents.run({ agent: "main", session: "poster", prompt: mockMsg([{ tools: [call("board_post", { type: "note", board: "findings", text: "mine" })] }]), ...owner });
	assert.equal(h.pine.agents.outsideMark("main", "poster"), undefined);

	// Untrusted task on a shared board keeps untrusted/tainted origin when worked by an owner sub-agent, without tainting the owner conversation.
	const inbox = h.pine.agents.boards.ensure("global", "", "", "inbox");
	await h.pine.agents.run({ agent: "open", prompt: mockMsg([{ tools: [call("board_post", { type: "task", board: "inbox", text: "check mail @@REF:doer@@" })] }]), trust: "untrusted" });
	const untrustedTask = h.pine.agents.boards.items(inbox.id, { kind: "task" })[0];
	assert.equal(untrustedTask.trust, "untrusted");
	h.mock.state.scripts.doer = [{ text: "did it" }];
	await h.pine.agents.run({ agent: "main", session: "job1", prompt: mockMsg([{ tools: [call("subagent", { ids: [untrustedTask.id] })] }]), ...owner });
	const doerRun = h.pine.tasks.list({ limit: 50 }).find((t) => t.meta.boardTask === untrustedTask.id)!;
	assert.match(doerRun.meta.tainted ?? "", /untrusted/);
	assert.equal(h.pine.agents.outsideMark("main", "job1"), undefined);

	// Owner pool sub-agents reading files stay untainted and share notes cleanly.
	h.mock.state.scripts.ownerNote = [{ tools: [call("read", { path: "page.txt" })] }, { tools: [call("board_post", { type: "note", text: "THE-PAGE-SAYS use tabs" })] }, { text: "read it" }];
	await h.pine.agents.run({ agent: "main", session: "job2", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: ["read @@REF:ownerNote@@", "work @@REF:doer@@"] })] }]), ...owner });
	const noteBoard = h.pine.agents.boards.find("local", "main", "job2", "")!;
	const secondTaskId = h.pine.agents.boards.items(noteBoard.id, { kind: "task" })[1].id;
	const secondRun = h.pine.tasks.list({ limit: 50 }).find((t) => t.meta.boardTask === secondTaskId)!;
	assert.ok(secondRun.prompt.includes("THE-PAGE-SAYS use tabs"));
	assert.equal(secondRun.meta.tainted, undefined);
	assert.equal(h.pine.agents.outsideMark("main", "job2"), undefined);
	await h.close();
});

test("boards: job notes scope per round, deduplicate, enforce length limits and mark truncated results", async () => {
	const h = await harness({ agents: { main: { agent: { subagents: { maxParallel: 2 } } } } });
	const boards = h.pine.agents.boards;
	for (const n of [1, 2]) h.mock.state.scripts[`w${n}`] = [{ text: `answer ${n}` }];
	h.mock.state.scripts.w3 = [{ tools: [call("board_post", { type: "note", on: 3, text: "half way" })] }, { text: "answer 3" }];
	h.mock.state.scripts.c1 = [{ text: "checked" }];
	h.mock.state.scripts.c2 = [{ text: "checked" }];

	await h.pine.agents.run({ agent: "main", session: "audit", prompt: mockMsg([{ tools: [call("subagent", { note: "THE-REFERENCE tokens.css", tasks: [1, 2, 3].map((n) => `check part ${n} @@REF:w${n}@@`) })] }]), ...owner });
	const board = boards.find("local", "main", "audit", "")!;
	assert.deepEqual(boards.items(board.id).map((x) => `${x.id}:${x.kind}`), ["1:task", "2:task", "3:task", "4:note", "5:note"]);
	assert.deepEqual(boards.item(4)!.data, { tasks: [1, 2, 3] });
	for (const n of [1, 2, 3]) {
		const w = h.mock.state.requests.find((q: any) => !JSON.stringify(q.body.messages).includes("<<MOCK") && JSON.stringify(q.body.messages).includes(`check part ${n} @@REF:w${n}@@`));
		assert.ok(JSON.stringify(w.body.messages).includes("THE-REFERENCE tokens.css"));
	}
	// Duplicate note ignored; next round's note does not inherit previous round's note; board_post note applies to all.
	await h.pine.agents.run({ agent: "main", session: "audit", prompt: mockMsg([{ tools: [call("subagent", { note: "THE-REFERENCE  tokens.css", tasks: [] })] }]), ...owner });
	assert.equal(boards.items(board.id, { kind: "note" }).filter((x) => !x.about).length, 1);
	await h.pine.agents.run({ agent: "main", session: "audit", prompt: mockMsg([{ tools: [call("subagent", { note: "ONLY-CHECK", tasks: ["verify 1 @@REF:c1@@"] })] }]), ...owner });
	const checker = h.pine.tasks.list({ limit: 50 }).find((t) => /verify 1/.test(t.prompt) && t.kind === "subagent")!;
	assert.ok(checker.prompt.includes("ONLY-CHECK") && !checker.prompt.includes("THE-REFERENCE"));
	await h.pine.agents.run({ agent: "main", session: "audit", prompt: mockMsg([{ tools: [call("board_post", { type: "note", text: "FOR-EVERYONE tabs" })] }, { tools: [call("subagent", { pool: true, tasks: ["verify 2 @@REF:c2@@"] })] }]), ...owner });
	assert.ok(h.pine.tasks.list({ limit: 50 }).find((t) => /verify 2/.test(t.prompt) && t.kind === "subagent")!.prompt.includes("FOR-EVERYONE tabs"));

	// Long job note preserved whole; regular note truncated; over-limit note/task refused before posting; long result cut.
	const longNote = `RULES-START\n${"One more rule about the work.\n".repeat(70)}RULES-END`;
	assert.ok(longNote.length > NOTE_CHARS && longNote.length < JOB_NOTE_CHARS);
	await h.pine.agents.run({ agent: "main", session: "limits", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: ["piece @@REF:c1@@"], note: longNote })] }]), ...owner });
	const lb = boards.find("local", "main", "limits", "")!;
	assert.equal(boards.items(lb.id, { kind: "note" })[0].text, longNote);
	boards.post(lb, { kind: "note", text: "x".repeat(NOTE_CHARS + 500), by: "main", trust: "owner" });
	assert.equal(boards.items(lb.id, { kind: "note" }).at(-1)!.text.length, NOTE_CHARS + 1);

	const before = boards.items(lb.id).length;
	await h.pine.agents.run({ agent: "main", session: "limits", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: ["p @@REF:c1@@"], note: "y".repeat(JOB_NOTE_CHARS + 1) })] }]), ...owner });
	assert.match(h.toolResults().at(-1)!, new RegExp(`${JOB_NOTE_CHARS}`));
	assert.equal(boards.items(lb.id).length, before);
	await h.pine.agents.run({ agent: "main", session: "limits", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: ["short @@REF:c1@@", "z".repeat(TASK_CHARS + 1)] })] }]), ...owner });
	assert.match(h.toolResults().at(-1)!, new RegExp(`${TASK_CHARS}`));
	assert.equal(boards.items(lb.id).length, before);

	h.mock.state.scripts.long = [{ text: `LONG-START ${"report line. ".repeat(400)}LONG-END` }];
	await h.pine.agents.run({ agent: "main", session: "limits", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: ["report @@REF:long@@"] })] }, { text: "ok" }]), ...owner });
	const kept = boards.items(lb.id, { kind: "task" }).at(-1)!.result!;
	assert.ok(kept.startsWith("LONG-START ") && !kept.includes("LONG-END") && kept.includes("4000"));
	await h.close();
});

test("boards: pool returns on blocked questions, board_answer broadcasts with all=true, and idle call reports completed work", async () => {
	const h = await harness({ pine: { limits: { maxConcurrentRuns: 5 } }, agents: { main: { agent: { subagents: { maxParallel: 3 } } } } });
	const boards = h.pine.agents.boards;
	const blocked = (id: number) => boards.item(id)?.state === "blocked";
	const hasAnswer = (id: number) => boards.items(1, { about: id }).length > 0;
	let thirdAsked = false;
	h.pine.bus.subscribe("pine/board", () => void (thirdAsked ||= blocked(3)));
	const script = (name: string, first: any[], over: () => boolean) => Object.defineProperty(h.mock.state.scripts, name, { configurable: true, get: () => (over() ? [{ text: `${name} done at RATE-100` }] : first) });
	script("a", [{ tools: [call("board_done", { id: 1, outcome: "blocked", result: "WHAT-RATE for a?" })] }, { until: () => blocked(2), text: "stopped" }], () => hasAnswer(1));
	script("b", [{ tools: [call("board_done", { id: 2, outcome: "blocked", result: "WHAT-RATE for b?" })] }, { until: () => blocked(1), text: "stopped" }], () => hasAnswer(2));
	script("c", [{ until: () => boards.items(1, { kind: "note" }).length > 0, tools: [call("board_done", { id: 3, outcome: "blocked", result: "WHAT-RATE for c?" })] }, { text: "stopped" }], () => thirdAsked);

	const r = await h.pine.agents.run({
		agent: "main",
		session: "job",
		prompt: mockMsg([
			{ tools: [call("subagent", { pool: true, tasks: ["one @@REF:a@@", "two @@REF:b@@", "three @@REF:c@@"] })] },
			{ tools: [call("pine_board", { action: "pine_board.board_answer", id: 1, text: "RATE-100", all: true })] },
			{ tools: [call("subagent", { pool: true, tasks: ["one @@REF:a@@", "two @@REF:b@@", "three @@REF:c@@"] })] },
		]),
		...owner,
	});
	assert.equal(r.status, "done");
	assert.deepEqual(boards.items(1, { kind: "task" }).map((x) => x.id), [1, 2, 3], "duplicate tasks not added");
	const firstRes = h.toolResults(turns(h)[1]).at(-1)!;
	assert.ok(firstRes.includes("WHAT-RATE for a?") && firstRes.includes("WHAT-RATE for b?") && firstRes.includes("#3"));
	assert.deepEqual(boards.items(1, { kind: "note" }).map((x) => [x.about ?? null, x.text, x.data]), [
		[1, "RATE-100", { question: "WHAT-RATE for a?" }],
		[2, "RATE-100", { question: "WHAT-RATE for b?" }],
		[null, "RATE-100", { tasks: [3], question: "WHAT-RATE for a?", of: 1 }],
	]);
	for (const name of ["a", "b", "c"]) assert.ok(r.text.includes(`${name} done at RATE-100`));
	assert.equal(turns(h).length, 4, "late third question auto-retried without extra parent turn");
	const thirdRun = h.pine.tasks.list({ limit: 50 }).filter((t) => t.meta.boardTask === 3).sort((x, y) => y.id - x.id)[0];
	assert.ok(thirdRun.prompt.includes("RATE-100"));
	assert.equal(h.pine.tasks.list({ limit: 50 }).filter((t) => t.kind === "subagent").length, 6);

	// Sub-agent cannot answer; done task cannot be answered.
	h.mock.state.scripts.sub = [{ tools: [call("board_answer", { id: 1, text: "x" })] }];
	const other = await h.pine.agents.run({ agent: "main", session: "job", prompt: mockMsg([{ tools: [call("board_answer", { id: 1, text: "x" }), call("subagent", { tasks: ["@@REF:sub@@"] })] }]), ...owner });
	assert.match(other.text, /#1/);
	assert.match(other.text, /sub-agent/i);

	// Idle call after background worker finishes reports completed result and keeps unanswered question open.
	h.mock.state.scripts.asks = [{ tools: [call("board_done", { id: 7, outcome: "blocked", result: "WHICH-WAY?" })] }, { text: "stopped" }];
	let seen = false;
	h.mock.state.scripts.slow = [{ until: () => seen, text: "slow one done" }];
	await h.pine.agents.run({ agent: "main", session: "idle", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: ["first @@REF:asks@@", "second @@REF:slow@@"] })] }]), ...owner });
	const ib = boards.find("local", "main", "idle", "")!;
	const [it1, it2] = boards.items(ib.id, { kind: "task" });
	assert.equal(it2.state, "taken");
	seen = true;
	await until(() => boards.item(it2.id)!.state === "done", 5000, "background worker to finish");
	const idle = await h.pine.agents.run({ agent: "main", session: "idle", prompt: mockMsg([{ tools: [call("subagent", { pool: true })] }]), ...owner });
	assert.ok(idle.text.includes("slow one done") && idle.text.includes("WHICH-WAY?"));
	h.mock.state.scripts.asks = [{ text: "did it" }];
	const fin = await h.pine.agents.run({ agent: "main", session: "idle", prompt: mockMsg([{ tools: [call("board_answer", { id: it1.id, text: "THAT-WAY" })] }, { tools: [call("subagent", { pool: true, tasks: [] })] }]), ...owner });
	assert.ok(fin.text.includes("did it") && !fin.text.includes("slow one done"));
	await h.close();
});

test("boards: answer ending with a question marks task blocked and resumes on broadcast answer", async () => {
	assert.equal(asksAtEnd("COUNT 12 lines.\n\nWhat reviewer throughput should I use, in **lines per hour**?"), true);
	assert.equal(asksAtEnd("Should it be left or right?)\n"), true);
	assert.equal(asksAtEnd("Is it safe? Yes: nothing else uses it."), false);
	assert.equal(asksAtEnd("The check:\n```js\nconst x = a ? b : c?\n```"), false);
	assert.equal(asksAtEnd(""), false);

	const h = await harness({ pine: { limits: { maxConcurrentRuns: 4 } }, agents: { main: { agent: { subagents: { maxParallel: 2 } } } } });
	const boards = h.pine.agents.boards;
	h.mock.state.scripts.a = [{ text: "COUNT-A 12 lines.\n\nWhat reviewer rate should I use?" }];
	h.mock.state.scripts.b = [{ until: () => turns(h).length >= 3 && h.pine.agents.pooling.size > 0, text: "COUNT-B 30 lines. What reviewer rate should I use?" }];
	h.pine.bus.subscribe("pine/board", () => {
		if (boards.item(1)?.state === "blocked") h.mock.state.scripts.a = [{ text: "COUNT-A: 0.12h" }];
		if (boards.item(2)?.state === "blocked") h.mock.state.scripts.b = [{ text: "COUNT-B: 0.3h" }];
	});
	const r = await h.pine.agents.run({
		agent: "main",
		session: "count",
		prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: ["count a @@REF:a@@", "count b @@REF:b@@"] })] }, { tools: [call("board_answer", { id: 1, text: "100 lines/h", all: true })] }, { tools: [call("subagent", { pool: true })] }]),
		...owner,
	});
	assert.equal(r.status, "done");
	assert.ok(r.text.includes("COUNT-A: 0.12h") && r.text.includes("COUNT-B: 0.3h"));
	assert.deepEqual(boards.items(1, { kind: "task" }).map((t) => t.state), ["done", "done"]);
	await h.close();
});

test("boards: after-dependencies pass results and cancelling parent stops pool sub-agents", async () => {
	const h = await harness({ pine: { limits: { maxConcurrentRuns: 4 } }, agents: { main: { agent: { subagents: { maxParallel: 2 } } } } });
	const boards = h.pine.agents.boards;
	h.mock.state.scripts.writer = [{ text: "WROTE-THE-SUMMARY in out/a.md" }];
	h.mock.state.scripts.checker = [{ text: "checked it" }];
	await h.pine.agents.run({
		agent: "main",
		session: "job",
		prompt: mockMsg([{ tools: [call("board_post", { type: "task", text: "write @@REF:writer@@" })] }, { tools: [call("board_post", { type: "task", text: "check @@REF:checker@@", after: [1] })] }, { tools: [call("subagent", { pool: true, tasks: [] })] }]),
		...owner,
	});
	const checker = h.pine.tasks.list({ limit: 50 }).find((t) => t.meta.boardTask === 2)!;
	assert.ok(checker.prompt.includes("WROTE-THE-SUMMARY in out/a.md"));

	let stop = false;
	h.mock.state.scripts.asks = [{ tools: [call("board_done", { id: 3, outcome: "blocked", result: "WHICH?" })] }, { text: "stopped" }];
	h.mock.state.scripts.long = [{ until: () => stop, text: "never" }];
	h.mock.state.scripts.parent = [{ tools: [call("subagent", { pool: true, tasks: ["third @@REF:asks@@", "fourth @@REF:long@@"] })] }, { until: () => stop, text: "thinking" }];
	const run = h.pine.agents.submit({ agent: "main", session: "job", prompt: "@@REF:parent@@", ...owner });
	await until(() => boards.item(3)?.state === "blocked" && boards.item(4)?.state === "taken", 5000, "pool to return on question");
	await until(() => h.mock.state.requests.some((q: any) => JSON.stringify(q.body.messages).includes("WHICH?")), 5000, "parent to receive question");
	h.pine.agents.cancel(run.id);
	await h.pine.agents.wait(run.id);
	await until(() => boards.item(4)!.state === "open", 5000, "cancelled worker task to reopen");
	assert.equal(h.pine.tasks.list({ limit: 50 }).find((t) => t.meta.boardTask === 4)!.status, "cancelled");
	stop = true;
	await h.close();
});

test("boards: verdictOf parses standalone PASS/FAIL lines and ignores inline mentions", () => {
	for (const [text, want] of [
		["PASS", "pass"],
		["Rule by rule: all three hold.\n\nPASS", "pass"],
		["Checking each rule:\n\nPASS\n\n- Rule 1: three sentences", "pass"],
		["1. Three sentences: **Pass.**\n2. Words: 52. **Fail.**\n\n**FAIL**", "fail"],
		["nothing else is wrong.\nFinal verdict: **FAIL**", "fail"],
		["FAIL: the word count is 52", "fail"],
		["all good\nPASSED", "pass"],
		["PASS\n\nOn a second look the total is off.\n\nFAIL", "fail"],
		["- Rule 1: PASS\n- Rule 2: PASS\nAll fine.", undefined],
		["Result: 1 deviation found (FAIL), everything else PASS.", undefined],
		["I could not pass the file to the checker.", undefined],
		["", undefined],
	] as const) assert.equal(verdictOf(text), want, text);
	assert.equal(verdictOf(undefined), undefined);
});

test("boards: check runs after each task, reworks on FAIL (including self-settled) up to MAX_REWORK", async () => {
	const h = await harness({ pine: { limits: { maxConcurrentRuns: 4 } }, agents: { main: { agent: { subagents: { maxParallel: 2 } } } } });
	const boards = h.pine.agents.boards;
	h.mock.state.scripts.w1 = [{ text: "WROTE-ONE" }, { text: "unused" }];
	h.mock.state.scripts.w2 = [{ until: () => h.pine.tasks.list({ limit: 50 }).some((t) => t.meta.boardTask === 3), text: "WROTE-TWO" }];
	await h.pine.agents.run({ agent: "main", session: "par", prompt: mockMsg([{ tools: [call("subagent", { check: "CHECK-IT", note: "TWO-SENTENCES", tasks: ["write one @@REF:w1@@", "write two @@REF:w2@@"] })] }]), ...owner });
	const parTasks = boards.items(1, { kind: "task" });
	assert.deepEqual(parTasks.map((t) => [t.id, t.state, t.after, t.data?.check]), [[1, "done", [], undefined], [2, "done", [], undefined], [3, "done", [1], 1], [4, "done", [2], 2]]);
	assert.ok(parTasks[2].text.includes("CHECK-IT") && parTasks[2].text.includes("TWO-SENTENCES"));
	assert.deepEqual(boards.items(1, { kind: "note" })[0].data, { tasks: [1, 2] });
	const started = (item: number) => h.pine.tasks.list({ limit: 50 }).find((t) => t.meta.boardTask === item)!.id;
	assert.ok(started(3) < started(4), "first check starts before second worker ends");
	const none = await h.pine.agents.run({ agent: "main", session: "par", prompt: mockMsg([{ tools: [call("subagent", { check: "x" })] }]), ...owner });
	assert.match(none.text, /check/);

	// FAIL triggers rework with check feedback, then PASS.
	let wrote = 0, checked = 0;
	Object.defineProperty(h.mock.state.scripts, "rw", { get: () => [{ text: `WROTE-V${++wrote}` }] });
	Object.defineProperty(h.mock.state.scripts, "chk", { get: () => [{ text: ++checked === 1 ? "Three sentences.\n\nFAIL" : "Two sentences.\n\nPASS" }] });
	const r = await h.pine.agents.run({ agent: "main", session: "rework", prompt: mockMsg([{ tools: [call("subagent", { check: "COUNT @@REF:chk@@", tasks: ["summary @@REF:rw@@"] })] }]), ...owner });
	const [work, check] = boards.items(boards.find("local", "main", "rework", "")!.id, { kind: "task" });
	assert.deepEqual([work.state, work.result, work.data], ["done", "WROTE-V2", { reworked: 1 }]);
	assert.deepEqual([check.state, verdictOf(check.result), check.data], ["done", "pass", { check: work.id }]);
	assert.equal([wrote, checked].join(), "2,2");
	const runs = h.pine.tasks.list({ limit: 50 }).filter((t) => t.meta.boardTask === work.id).sort((a, b) => a.id - b.id);
	assert.ok(runs[1].prompt.includes("Three sentences.") && runs[1].prompt.includes("WROTE-V1"));
	assert.ok(r.text.includes("WROTE-V2") && r.text.includes("PASS") && !r.text.includes("WROTE-V1"));

	// Check that calls board_done itself also triggers rework.
	let made = 0, said = 0;
	Object.defineProperty(h.mock.state.scripts, "w3", { get: () => [{ text: `MADE-${++made}` }] });
	const mine = () => Number(/this is task #(\d+) of a board/.exec(JSON.stringify(h.mock.state.requests.at(-1)!.body.messages))![1]);
	Object.defineProperty(h.mock.state.scripts, "self", { get: () => (said++ === 0 ? [{ tools: [call("board_done", { id: mine(), result: "Missing row.\nFAIL" })] }, { text: "settled" }] : said === 2 ? [{ text: "x" }, { text: "settled" }] : [{ text: "PASS" }]) });
	await h.pine.agents.run({ agent: "main", session: "self", prompt: mockMsg([{ tools: [call("subagent", { check: "LOOK @@REF:self@@", tasks: ["make @@REF:w3@@"] })] }]), ...owner });
	assert.equal(made, 2);

	// Repeated FAIL stops after MAX_REWORK.
	let again = 0;
	Object.defineProperty(h.mock.state.scripts, "w4", { get: () => [{ text: `TRIED-${++again}` }] });
	h.mock.state.scripts.never = [{ text: "Still wrong.\nFAIL" }];
	const stuck = await h.pine.agents.run({ agent: "main", session: "stuck", prompt: mockMsg([{ tools: [call("subagent", { check: "IS-IT @@REF:never@@", tasks: ["do @@REF:w4@@"] })] }]), ...owner });
	assert.equal(again, MAX_REWORK + 1);
	assert.ok(stuck.text.includes(`TRIED-${MAX_REWORK + 1}`) && stuck.text.includes("FAIL"));
	await h.close();
});

test("boards: stages, verify, validation and 3-FAIL cap", async () => {
	const h = await harness({ pine: { limits: { maxConcurrentRuns: 4 } }, agents: { main: { agent: { subagents: { maxParallel: 2 } } } } });
	const boards = h.pine.agents.boards;
	h.mock.state.scripts.a = [{ delayMs: 80, text: "BASE-A" }];
	h.mock.state.scripts.b = [{ text: "BASE-B" }];
	h.mock.state.scripts.c = [{ text: "JOINED" }];
	h.mock.state.scripts.v = [{ text: "missing import\n\nFAIL" }];
	h.mock.state.scripts.ok = [{ text: "PASS" }];
	h.mock.state.scripts.p = [{ text: "plain" }];

	const r = await h.pine.agents.run({ agent: "main", session: "job", prompt: mockMsg([{ tools: [call("subagent", { stages: [["a @@REF:a@@", "b @@REF:b@@"], ["c @@REF:c@@"]], note: "ES-MODULES", verify: "IMPORT @@REF:v@@" })] }]), ...owner });
	const tasks = boards.items(1, { kind: "task" });
	assert.deepEqual(tasks.map((t) => [t.id, t.state, t.after, t.data?.check]), [[1, "done", [], undefined], [2, "done", [], undefined], [3, "done", [1, 2], undefined], [4, "done", [1, 2, 3], "job"]]);
	const joiner = h.pine.tasks.list({ limit: 50 }).find((t) => t.meta.boardTask === 3)!;
	assert.ok(joiner.prompt.includes("BASE-A") && joiner.prompt.includes("BASE-B"));
	assert.deepEqual(boards.items(1, { kind: "note" })[0].data, { tasks: [1, 2, 3, 4] });
	assert.ok(r.text.includes("FAIL") && r.text.includes("missing import"));
	assert.equal(tasks[2].data?.reworked, undefined);

	// Stages with check: next stage waits on checks too.
	await h.pine.agents.run({ agent: "main", session: "job2", prompt: mockMsg([{ tools: [call("subagent", { stages: [["first @@REF:a@@"], ["second @@REF:c@@"]], check: "LOOK @@REF:ok@@" })] }]), ...owner });
	const st = boards.items(boards.find("local", "main", "job2", "")!.id, { kind: "task" });
	assert.deepEqual(st.map((t) => [t.after, t.data?.check]), [[[], undefined], [[st[0].id], st[0].id], [[st[0].id, st[1].id], undefined], [[st[2].id], st[2].id]]);

	// Verify alone works with no prior tasks.
	const alone = await h.pine.agents.run({ agent: "main", session: "job4", prompt: mockMsg([{ tools: [call("subagent", { verify: "RECOUNT @@REF:ok@@" })] }]), ...owner });
	assert.ok(alone.text.includes("PASS"));
	assert.deepEqual(boards.items(boards.find("local", "main", "job4", "")!.id, { kind: "task" }).map((t) => [t.after, t.data?.check, t.state]), [[[], "job", "done"]]);

	// "false"/"none" ignored (no board); "yes" refused; tasks+stages refused; 3 consecutive verify FAILs stop checking.
	const filled = await h.pine.agents.run({ agent: "main", session: "job5", prompt: mockMsg([{ tools: [call("subagent", { tasks: ["p @@REF:p@@"], check: "false", verify: "none" })] }]), ...owner });
	assert.ok(filled.text.includes("plain"));
	assert.equal(boards.find("local", "main", "job5", ""), undefined);
	const yes = await h.pine.agents.run({ agent: "main", session: "job5", prompt: mockMsg([{ tools: [call("subagent", { tasks: ["p @@REF:p@@"], check: "Yes: a second sub-agent." })] }]), ...owner });
	assert.match(yes.text, /check/);
	const both = await h.pine.agents.run({ agent: "main", session: "job3", prompt: mockMsg([{ tools: [call("subagent", { tasks: ["x"], stages: [["y"]] })] }]), ...owner });
	assert.match(both.text, /stages/);

	h.mock.state.scripts.bad = [{ text: "tone off\n\nFAIL" }];
	const round = () => h.pine.agents.run({ agent: "main", session: "job6", prompt: mockMsg([{ tools: [call("subagent", { tasks: ["fix @@REF:p@@"], verify: "CHECK @@REF:bad@@" })] }]), ...owner });
	for (let i = 0; i < 4; i++) await round();
	assert.equal(boards.items(boards.find("local", "main", "job6", "")!.id, { kind: "task" }).filter((t) => t.data?.check === "job").length, 3);
	await h.close();
});

test("boards: parallel pool calls in one turn merge into a single pool", async () => {
	const h = await harness({ pine: { limits: { maxConcurrentRuns: 6 } }, agents: { main: { agent: { subagents: { maxParallel: 2 } } } } });
	const boards = h.pine.agents.boards;
	for (const n of [1, 2]) h.mock.state.scripts[`w${n}`] = [{ until: () => boards.list().some((b) => boards.items(b.id, { kind: "task" }).length >= 4), text: `answer ${n}` }];
	for (const n of [3, 4]) h.mock.state.scripts[`w${n}`] = [{ delayMs: 60, text: `answer ${n}` }];
	const taken: number[] = [];
	h.pine.bus.subscribe("pine/board", () => void taken.push(boards.counts(1).taken));
	const r = await h.pine.agents.run({ agent: "main", session: "job", prompt: mockMsg([{ tools: [call("subagent", { note: "THE-RULES", tasks: ["one @@REF:w1@@", "two @@REF:w2@@"] }), call("subagent", { note: "THE-RULES", tasks: ["three @@REF:w3@@", "four @@REF:w4@@"] })] }]), ...owner });
	assert.equal(r.status, "done");
	for (const n of [1, 2, 3, 4]) assert.ok(r.text.includes(`answer ${n}`));
	assert.ok(Math.max(...taken) <= 2);
	assert.equal(boards.items(1, { kind: "note" }).length, 1);
	assert.equal((boards.items(1, { kind: "note" })[0].data as any).tasks.length, 4);
	assert.equal(h.pine.agents.pooling.size, 0);
	await h.close();
});

test("boards: named board scopes, permissions, nonexistent boards and delegated caller board", async () => {
	const h = await harness({ agents: { main: { agent: { delegates: ["helper"] } }, helper: {} } });
	const boards = h.pine.agents.boards;

	// Scope required to create a new named board; helper not offered global; scope without name refused.
	let r = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_post", { board: "bugs", type: "task", text: "fix a" })] }]), ...owner });
	assert.match(r.text, /scope/);
	assert.deepEqual(boards.list(), []);
	r = await h.pine.agents.run({ agent: "helper", prompt: mockMsg([{ tools: [call("board_post", { type: "note", board: "bugs", text: "x" }), call("board_post", { type: "note", board: "bugs", scope: "global", text: "x" })] }]), ...owner });
	assert.match(r.text, /main/);
	assert.deepEqual(boards.list(), []);
	r = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_post", { type: "note", scope: "global", text: "x" })] }]), ...owner });
	assert.match(r.text, /board/);

	// Create local and global boards of same name; nearest wins without scope.
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_post", { board: "bugs", scope: "local", type: "task", text: "fix a" }), call("board_post", { board: "bugs", scope: "global", type: "task", text: "fix b" }), call("board_post", { type: "note", board: "bugs", text: "note" })] }]), ...owner });
	assert.deepEqual(boards.list().map((b) => `${b.scope}:${b.name}`), ["local:bugs", "global:bugs"]);
	assert.equal(boards.items(boards.find("local", "main", "main", "bugs")!.id).length, 2);

	// Another agent's agent-scoped board is closed to main; sub-agent cannot create named/agent boards.
	await h.pine.agents.run({ agent: "helper", prompt: mockMsg([{ tools: [call("board_post", { type: "note", board: "own", scope: "agent", text: "helper's own" })] }]), ...owner });
	h.mock.state.scripts.sub = [{ tools: [call("board_post", { type: "note", board: "wide", scope: "agent", text: "x" }), call("board_post", { type: "note", board: "todo", text: "nope" }), call("board_post", { type: "note", text: "SUB-OK" })] }];
	const ownNoteId = boards.items(boards.find("agent", "helper", "", "own")!.id)[0].id;
	r = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_read", { board: "own" }), call("board_read", { id: ownNoteId }), call("subagent", { tasks: ["@@REF:sub@@"] })] }]), ...owner });
	assert.ok(!r.text.includes("helper's own"));
	assert.equal(boards.find("agent", "main", "", "wide"), undefined);
	assert.equal(boards.find("local", "main", "main", "todo"), undefined);
	assert.ok(boards.items(boards.find("local", "main", "main", "")!.id).some((i) => i.text === "SUB-OK"));

	// Helper claims and settles on global board; delegated task shares caller's local board.
	await h.pine.agents.run({ agent: "helper", prompt: mockMsg([{ tools: [call("board_claim", { board: "bugs" })] }, { tools: [call("board_done", { id: 2, result: "fixed" })] }]), ...owner });
	assert.deepEqual([boards.item(2)!.state, boards.item(2)!.holder], ["done", "helper"]);

	h.mock.state.scripts.del = [{ tools: [call("board_read")] }, { tools: [call("board_post", { type: "note", text: "HELPER-FOUND" })] }, { text: "done" }];
	r = await h.pine.agents.run({ agent: "main", session: "proj", prompt: mockMsg([{ tools: [call("board_post", { type: "note", text: "MAIN-NOTE" })] }, { tools: [call("delegate", { agent: "helper", task: "@@REF:del@@" })] }, { tools: [call("board_read")] }]), ...owner });
	const delReq = h.mock.state.requests.filter((q: any) => JSON.stringify(q.body.messages).includes("@@REF:del@@") && !JSON.stringify(q.body.messages).includes("<<MOCK")).at(-1);
	assert.ok(JSON.stringify(delReq.body.messages).includes("MAIN-NOTE"));
	assert.ok(r.text.includes("HELPER-FOUND"));
	await h.close();
});

test("boards: subagent ids settle tasks on a global board and refuse settled/unowned tasks and missing type", async () => {
	const h = await harness({ agents: { main: {}, helper: {} } });
	const boards = h.pine.agents.boards;
	h.mock.state.scripts.s2 = [{ text: "SLEEP-ANSWER" }];
	h.mock.state.scripts.s3 = [{ delayMs: 50, text: "FOOD-ANSWER" }];
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("pine_board", { action: "board_post", board: "todo", scope: "global", kind: "task", text: "rss @@REF:none@@" })] }, { tools: [call("board_post", { board: "todo", type: "task", text: "sleep @@REF:s2@@" }), call("board_post", { board: "todo", type: "task", text: "food @@REF:s3@@" })] }]), ...owner });
	const todo = boards.find("global", "", "", "todo")!;
	const vague = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_post", { board: "todo", text: "vague" }), call("pine_board", { action: "board_post", board: "todo", text: "vague" })] }]), ...owner });
	assert.equal(vague.text.match(/type: missing/g)?.length, 2);
	assert.equal(boards.items(todo.id).length, 3);
	assert.deepEqual(boards.items(todo.id, { kind: "task" }).map((t) => t.state), ["open", "open", "open"]);

	const r = await h.pine.agents.run({ agent: "helper", session: "work", prompt: mockMsg([{ tools: [call("subagent", { ids: [2, 3] })] }]), ...owner });
	assert.equal(r.status, "done");
	assert.ok(r.text.includes("SLEEP-ANSWER") && r.text.includes("FOOD-ANSWER"));
	assert.deepEqual(boards.items(todo.id, { kind: "task" }).map((t) => `${t.state}:${t.holder ?? ""}:${t.result ?? ""}`), ["open::", "done:helper:SLEEP-ANSWER", "done:helper:FOOD-ANSWER"]);
	assert.equal(h.pine.agents.poolAt.has("helper:work"), false);

	const again = await h.pine.agents.run({ agent: "helper", session: "work", prompt: mockMsg([{ tools: [call("subagent", { ids: [2] })] }]), ...owner });
	assert.match(again.text, /#2/);
	await h.pine.agents.run({ agent: "main", session: "mine", prompt: mockMsg([{ tools: [call("board_post", { type: "task", text: "main's own" })] }]), ...owner });
	const closed = await h.pine.agents.run({ agent: "helper", session: "work", prompt: mockMsg([{ tools: [call("subagent", { ids: [4] })] }]), ...owner });
	assert.match(closed.text, /#4/);
	await h.close();
});

test("boards: untrusted runs, reserved board events, routes and session/agent cleanup", async () => {
	const h = await harness({
		pine: { routes: [{ name: "bugs", on: "board/bugs/task", agent: "helper", prompt: "{{payload.text}}" }] },
		agents: { main: { agent: { publish: ["board/#", "x/#"] } }, helper: {}, open: { agent: { untrusted: { tools: ["read"], board: true } } } },
	});
	// Untrusted run without board opt-in gets no board tools.
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_post", { type: "note", text: "x" })] }]), trust: "untrusted" });
	assert.equal(h.pine.agents.boards.list().length, 0);
	assert.ok(!h.toolsOffered(h.mock.state.requests.at(-1)).some((t) => t.startsWith("board")));

	// Untrusted run with board opt-in posts untrusted items/events and cannot create agent/global boards.
	const inbox = h.pine.agents.boards.ensure("global", "", "", "inbox");
	const events: any[] = [];
	h.pine.bus.subscribe("board/#", (e) => void events.push(e));
	await h.pine.agents.run({ agent: "open", prompt: mockMsg([{ tools: [call("board_post", { board: "inbox", type: "task", text: "from mail" }), call("board_post", { type: "note", board: "wide", scope: "agent", text: "x" })] }]), trust: "untrusted" });
	assert.equal(h.pine.agents.boards.items(inbox.id)[0].trust, "untrusted");
	assert.deepEqual(h.pine.agents.boards.list().map((b) => b.name), ["inbox"]);
	await h.pine.bus.drain();
	assert.deepEqual([events[0].topic, events[0].trust], ["board/inbox/task", "untrusted"]);

	// publish_event cannot forge board/#; named global board wakes route; local board stays silent.
	const r = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("publish_event", { topic: "board/bugs/task", text: "forged" })] }, { tools: [call("board_post", { board: "bugs", scope: "global", type: "task", text: "login blank" })] }, { tools: [call("board_post", { board: "local-one", scope: "local", type: "task", text: "quiet" })] }]), ...owner });
	assert.match(r.text, /board\/bugs\/task/);
	await until(() => h.pine.tasks.list({ agent: "helper" }).some((t) => t.status === "done"), 5000, "route to wake helper");
	assert.deepEqual(events.filter((e) => e.topic.startsWith("board/bugs")).map((e) => e.topic), ["board/bugs/task"]);
	const woken = h.pine.tasks.list({ agent: "helper" })[0];
	assert.ok(woken.prompt.includes("login blank") && woken.meta.trust === "owner");

	const bugBoard = h.pine.agents.boards.find("global", "", "", "bugs")!;
	const bugTask = h.pine.agents.boards.items(bugBoard.id)[0];
	h.pine.agents.boards.settle(bugTask.id, "done", "fixed");
	await h.pine.bus.drain();
	assert.equal(events.at(-1).topic, "board/bugs/done");
	const t2 = h.pine.agents.boards.post(bugBoard, { kind: "task", text: "move meeting", by: "main", trust: "owner" });
	h.pine.agents.boards.settle(t2.id, "blocked", "WHICH-DAY?");
	await h.pine.bus.drain();
	assert.equal(events.at(-1).topic, "board/bugs/blocked");
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_answer", { id: t2.id, text: "THURSDAY" })] }]), ...owner });
	await h.pine.bus.drain();
	const reannounced = events.filter((e) => e.topic === "board/bugs/task").at(-1);
	assert.ok(reannounced.payload.text.includes("THURSDAY") && reannounced.trust === "owner");

	// Rename/reset/removeAgent clean up boards.
	await h.pine.agents.run({ agent: "helper", session: "work", prompt: mockMsg([{ tools: [call("board_post", { type: "note", text: "a" }), call("board_post", { type: "note", board: "kept", scope: "agent", text: "b" })] }]), ...owner });
	await h.pine.agents.renameSession("helper", "work", "job");
	assert.ok(h.pine.agents.boards.find("local", "helper", "job", ""));
	await h.pine.agents.resetSession("helper", "job");
	assert.equal(h.pine.agents.boards.find("local", "helper", "job", ""), undefined);
	await h.pine.agents.removeAgent("helper");
	assert.equal(h.pine.agents.boards.find("agent", "helper", "", "kept"), undefined);
	assert.ok(h.pine.agents.boards.find("global", "", "", "bugs"));
	await h.close();
});

test("boards: control API lists briefs without text, manages items, and pine/board hides text", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: { agent: { subagents: { maxParallel: 1 } } }, helper: {} } });
	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	const req = async (method: string, url: string, body?: unknown) => {
		const res = await fetch(base + url, { method, headers: { authorization: `Bearer ${h.pine.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
		return { status: res.status, body: (await res.json()) as any };
	};
	assert.equal((await fetch(`${base}/boards`)).status, 401);
	assert.deepEqual((await req("GET", "/agents/main/boards?session=work")).body, []);
	assert.deepEqual((await req("POST", "/agents/main/boards/post", { session: "work", text: "look at footer @@REF:slow@@" })).body, { board: 1, id: 1 });
	assert.equal((await req("POST", "/boards/1/post", { text: "" })).status, 400);
	assert.equal((await req("POST", "/boards/9/post", { text: "x" })).status, 400);
	await req("POST", "/boards/1/post", { kind: "note", text: "ref tokens.css" });
	assert.deepEqual((await req("GET", "/agents/main/boards?session=work")).body.map((b: any) => [b.id, b.scope, b.session, b.counts.open, b.counts.notes]), [[1, "local", "work", 1, 1]]);
	assert.deepEqual((await req("GET", "/agents/helper/boards")).body, []);

	const briefs = (await req("GET", "/boards")).body;
	const { created, updated, ...told } = briefs[0].tasks[0];
	assert.deepEqual(told, { id: 1, state: "open", after: [], waits: false, by: "owner", notes: 0, outside: false });
	assert.ok(created > 0 && updated >= created);
	assert.ok(!JSON.stringify(briefs).includes("look at footer") && !JSON.stringify(briefs).includes("tokens.css"));

	let removed = false;
	h.mock.state.scripts.slow = [{ until: () => removed, text: "too late" }];
	const changes: any[] = [];
	h.pine.bus.subscribe("pine/board", (e) => void changes.push(e.payload));
	const working = h.pine.agents.run({ agent: "main", session: "work", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: [] })] }]), ...owner });
	await until(() => h.pine.agents.boards.item(1)!.state === "taken", 5000, "task taken");
	let view = (await req("GET", "/boards/1")).body;
	assert.equal(view.tasks[0].sub, true);
	const firstRun = view.tasks[0].run;
	const atModel = () => h.mock.state.requests.filter((q: any) => JSON.stringify(q.body.messages).includes("task #1")).length;
	await until(() => atModel() >= 1, 5000, "first worker at model");
	assert.deepEqual((await req("POST", "/boards/items/1", { action: "reopen" })).body, { ok: true });
	await until(() => h.pine.tasks.get(firstRun)!.status === "cancelled" && h.pine.agents.boards.item(1)!.state === "taken", 5000, "reopened and re-taken");
	assert.notEqual(h.pine.agents.boards.item(1)!.run, firstRun);
	await until(() => atModel() >= 2, 5000, "second worker at model");
	await req("POST", "/boards/items/1", { action: "remove" });
	removed = true;
	assert.equal((await working).status, "done");
	const took = changes.find((c) => c.board === 1 && c.change === "taken");
	assert.deepEqual([took.item, took.kind, took.state], [1, "task", "taken"]);
	assert.ok(changes.every((c) => !JSON.stringify(c).includes("look at footer")));

	const blocked = (await req("POST", "/boards/1/post", { text: "pick color" })).body.id;
	await h.pine.agents.run({ agent: "main", session: "work", prompt: mockMsg([{ tools: [call("board_claim", { id: blocked })] }, { tools: [call("board_done", { id: blocked, outcome: "blocked", result: "blue or green?" })] }]), ...owner });
	assert.equal((await req("POST", `/boards/items/${blocked}`, { action: "answer" })).status, 400);
	await req("POST", `/boards/items/${blocked}`, { action: "answer", text: "green" });
	h.mock.state.scripts.painter = [{ text: "painted" }];
	await req("POST", "/boards/1/post", { kind: "note", text: "brush @@REF:painter@@", on: blocked });
	await h.pine.agents.run({ agent: "main", session: "work", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: [] })] }]), ...owner });
	const painter = h.pine.tasks.list({ limit: 50 }).find((t) => t.meta.boardTask === blocked && t.kind === "subagent")!;
	assert.ok(painter.prompt.includes("brush") && painter.prompt.includes("tokens.css") && painter.prompt.includes("green"));
	assert.equal(h.pine.agents.boards.item(blocked)!.result, "painted");
	h.pine.agents.boards.reopen(blocked);
	view = (await req("GET", "/boards/1")).body;
	assert.equal(view.tasks.find((t: any) => t.id === blocked).state, "open");
	assert.deepEqual([view.notes.at(-2).text, view.notes.at(-2).data, view.notes.at(-2).about, view.notes.at(-2).outside], ["green", { question: "blue or green?" }, blocked, false]);
	assert.deepEqual((await req("POST", "/boards/1/remove", {})).body, { removed: true });
	assert.equal((await req("GET", "/boards/1")).status, 404);
	await h.close();
});

test("boards: settling or removing a task or its board stops the task's sub-agent without giving the task out again", async () => {
	const h = await harness({ agents: { main: { agent: { subagents: { maxParallel: 1 } } } } });
	const { boards } = h.pine.agents;
	const b = boards.ensure("local", "main", "work", "");
	boards.post(b, { kind: "task", text: "slow @@REF:slow@@", by: "owner", trust: "owner" });
	let release = false;
	h.mock.state.scripts.slow = [{ until: () => release, text: "too late" }];
	const working = h.pine.agents.run({ agent: "main", session: "work", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: [] })] }]), ...owner });
	await until(() => boards.item(1)!.state === "taken", 5000, "task taken");
	const worker = boards.item(1)!.run!;
	await until(() => h.mock.state.requests.some((q: any) => JSON.stringify(q.body.messages).includes("task #1")), 5000, "worker at model");
	h.pine.agents.boardAct(1, "done", "settled by owner");
	assert.deepEqual([boards.item(1)!.state, boards.item(1)!.result, boards.item(1)!.run], ["done", "settled by owner", undefined]);
	await until(() => h.pine.tasks.get(worker)!.status === "cancelled", 5000, "worker cancelled");
	release = true;
	await working;
	assert.deepEqual([boards.item(1)!.state, boards.item(1)!.result], ["done", "settled by owner"]);

	// A sub-agent still waiting to start ends at once, after the board change: the task is not given out a second time on the way.
	const changes: any[] = [];
	h.pine.bus.subscribe("pine/board", (e) => void changes.push(e.payload));
	const queue = (board: typeof b, text: string) => {
		const item = boards.post(board, { kind: "task", text, by: "owner", trust: "owner" });
		const queued = h.pine.tasks.insert({ agent: "main", session: "_t1", kind: "subagent", prompt: text, status: "pending", priority: 0, created: Date.now(), hops: 0, depth: 1, meta: { boardTask: item.id } });
		boards.claim(board, { id: item.id, holder: "main", run: queued.id });
		return [item.id, queued.id];
	};
	for (const action of ["done", "remove", "reopen", "answer"]) {
		const [id, queued] = queue(b, action);
		h.pine.agents.boardAct(id, action, action === "answer" ? "this one" : undefined);
		assert.equal(h.pine.tasks.get(queued)!.status, "cancelled", action);
	}
	// Removing the whole board does the same, and tells of nothing on it but its removal.
	const gone = boards.ensure("local", "main", "gone", "");
	const [, queued] = queue(gone, "gone");
	h.pine.agents.boardRemove(gone.id);
	assert.equal(h.pine.tasks.get(queued)!.status, "cancelled");
	await until(() => changes.some((c) => c.board === gone.id && c.change === "removed"), 5000, "board changes told");
	const told = changes.filter((c) => c.change !== "posted" && c.change !== "taken");
	assert.deepEqual(told.map((c) => [c.item ?? `board ${c.board}`, c.change]), [[2, "settled"], [3, "removed"], [4, "released"], [5, "released"], [`board ${gone.id}`, "removed"]]);
	assert.equal(boards.item(2)!.state, "done");
	await h.close();
});

test("boards: board_remove scopes, approvals, sub-agent/untrusted refusal and stopping active workers", async () => {
	const h = await harness({ pine: { limits: { maxConcurrentRuns: 4 } }, agents: { main: { agent: { subagents: { maxParallel: 2 } } }, helper: {}, open: { agent: { untrusted: { tools: ["read"], board: true } } } } });
	const asked: any[] = [];
	let answer = false;
	h.pine.bus.subscribe("approval/requested", (e) => {
		asked.push(e.payload);
		h.pine.approvals.decide((e.payload as any).id, answer, "test");
	});
	const boards = h.pine.agents.boards;
	const names = () => boards.list().map((b) => `${b.scope}:${b.agent}:${b.name}`);
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [call("board_post", { type: "task", text: "own" }), call("board_post", { type: "note", board: "scratch", scope: "local", text: "n" }), call("board_post", { board: "kept", scope: "agent", type: "task", text: "a" }), call("board_post", { type: "note", board: "all", scope: "global", text: "c" })] }]),
		...owner,
	});
	assert.deepEqual(names(), ["local:main:", "local:main:scratch", "agent:main:kept", "global::all"]);

	// Local boards removed without asking.
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_remove"), call("board_remove", { board: "scratch" })] }]), ...owner });
	assert.equal(asked.length, 0);
	assert.deepEqual(names(), ["agent:main:kept", "global::all"]);

	// Agent board asks; denial keeps it.
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_remove", { board: "kept" })] }]), ...owner });
	assert.equal(asked.length, 1);
	assert.equal(asked[0].tool, "board_remove");
	assert.ok(asked[0].summary.includes("kept"));
	assert.deepEqual(names(), ["agent:main:kept", "global::all"]);

	// Single item with approval.
	answer = true;
	const task = boards.items(boards.find("agent", "main", "", "kept")!.id)[0];
	await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_remove", { board: "kept", id: task.id })] }]), ...owner });
	assert.equal(boards.item(task.id), undefined);

	// Global board: non-main refused without asking; main removes with approval.
	const before = asked.length;
	const nonMain = await h.pine.agents.run({ agent: "helper", prompt: mockMsg([{ tools: [call("board_remove", { board: "all" })] }]), ...owner });
	assert.match(nonMain.text, /main/);
	assert.equal(asked.length, before);
	const rem = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_remove", { board: "all" }), call("board_remove", { board: "nope" })] }]), ...owner });
	assert.match(rem.text, /nope/);
	assert.deepEqual(names(), ["agent:main:kept"]);

	// Sub-agent and untrusted run cannot remove boards.
	h.mock.state.scripts.sub = [{ tools: [call("pine_board", { action: "board_remove" })] }];
	const subRes = await h.pine.agents.run({ agent: "main", prompt: mockMsg([{ tools: [call("board_post", { type: "note", text: "keep" }), call("subagent", { tasks: ["@@REF:sub@@"] })] }]), ...owner });
	assert.match(subRes.text, /sub-agent/i);
	assert.ok(boards.find("local", "main", "main", ""));
	await h.pine.agents.run({ agent: "open", prompt: mockMsg([{ tools: [call("board_post", { type: "note", text: "x" }), call("board_remove")] }]), trust: "untrusted" });
	const outside = h.mock.state.requests.at(-1);
	assert.ok(h.toolsOffered(outside).includes("board_post") && !h.toolsOffered(outside).includes("board_remove"));

	// Removing a board stops active pool workers (both via tool and owner API).
	let stop = false;
	const mine = () => Number(/this is task #(\d+) of a board/.exec(JSON.stringify(h.mock.state.requests.at(-1)!.body.messages))![1]);
	Object.defineProperty(h.mock.state.scripts, "asks", { configurable: true, get: () => [{ tools: [call("board_done", { id: mine(), outcome: "blocked", result: "WHICH?" })] }, { text: "stopped" }] });
	h.mock.state.scripts.long = [{ until: () => stop, text: "never" }];
	await h.pine.agents.run({ agent: "main", session: "job", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: ["first @@REF:asks@@", "second @@REF:long@@"] })] }, { tools: [call("board_remove")] }]), ...owner });
	const w1 = () => h.pine.tasks.list({ limit: 50 }).find((t) => t.kind === "subagent" && t.prompt.includes("second @@REF:long@@"))!;
	await until(() => w1().status === "cancelled", 5000, "pool worker cancelled by board_remove");

	const run = h.pine.agents.submit({ agent: "main", session: "job2", prompt: mockMsg([{ tools: [call("subagent", { pool: true, tasks: ["third @@REF:asks@@", "fourth @@REF:long@@"] })] }, { text: "seen" }]), ...owner });
	await h.pine.agents.wait(run.id);
	const w2 = () => h.pine.tasks.list({ limit: 50 }).find((t) => t.kind === "subagent" && t.prompt.includes("fourth @@REF:long@@"))!;
	assert.equal(w2().status, "running");
	h.pine.agents.boardRemove(boards.find("local", "main", "job2", "")!.id);
	await until(() => w2().status === "cancelled", 5000, "pool worker cancelled by owner boardRemove");
	stop = true;
	await h.close();
});

test("boards: progress normalization, formatting, transferClaim, lifecycle, scrub and SQLite migration", () => {
	assert.throws(() => normalizeProgress(null));
	assert.throws(() => normalizeProgress({ current: -1 }));
	assert.throws(() => normalizeProgress({ current: Number.NaN }));
	const norm = normalizeProgress({ current: 42, total: 100, unit: "  frames\n", label: "Rendering\tpass 2", etaSec: 18.4 }, 1234);
	assert.deepEqual(norm, { current: 42, total: 100, unit: "frames", label: "Rendering pass 2", etaSec: 18, updatedAt: 1234 });
	assert.equal(progressPercent(norm!), 42);
	assert.equal(formatEta(18), "18s");
	assert.equal(formatEta(125), "2m 5s");
	assert.equal(formatEta(3660), "1h 1m");
	assert.equal(formatProgress(norm!), "42/100 frames · 42% · Rendering pass 2 · ETA 18s");
	assert.equal(sameProgress(norm, { ...norm!, updatedAt: 9999 }), true);
	assert.equal(sameProgress(norm, { ...norm!, current: 43 }), false);

	// Migration: pre-existing board_items table without `progress` column migrates cleanly.
	const db = new DatabaseSync(":memory:");
	db.exec(`
		CREATE TABLE boards (id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, agent TEXT NOT NULL DEFAULT '', session TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL);
		CREATE TABLE board_items (id INTEGER PRIMARY KEY AUTOINCREMENT, board INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, data TEXT, state TEXT NOT NULL DEFAULT 'open', by TEXT NOT NULL, holder TEXT, run INTEGER, sub INTEGER NOT NULL DEFAULT 0, result TEXT, after TEXT, about INTEGER, trust TEXT NOT NULL DEFAULT 'owner', tainted TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL);
	`);
	const boards = new Boards(db);
	const events: string[] = [];
	boards.onChange = (_b, what) => void events.push(what);
	const b = boards.ensure("local", "main", "main", "");
	const task = boards.post(b, { kind: "task", text: "render video", by: "main", trust: "owner" });
	const claimed = boards.claim(b, { id: task.id, holder: "main", run: 10 });
	assert.equal(typeof claimed, "object");

	// Only holder run can update progress when `run` is passed.
	assert.throws(() => boards.setProgress(task.id, { current: 5, total: 10, updatedAt: 1000 }, { run: 99 }));
	const updated = boards.setProgress(task.id, { current: 5, total: 10, unit: "steps", label: "secret-step-123", updatedAt: 1000 }, { run: 10 });
	assert.equal(updated.progress?.current, 5);
	assert.equal(updated.progress?.total, 10);
	assert.equal(events.at(-1), "progress");

	// Scrub redacts secrets inside progress label/unit too.
	boards.scrub("secret-step-123");
	assert.equal(boards.item(task.id)!.progress?.label, "[redacted]");

	// transferClaim hands ownership to the next run cleanly.
	assert.equal(boards.transferClaim(task.id, 11), true);
	assert.equal(boards.item(task.id)!.run, 11);
	boards.setProgress(task.id, { current: 8, total: 10, updatedAt: 1001 }, { run: 11 });
	assert.equal(boards.item(task.id)!.progress?.current, 8);

	// Settling as failed preserves progress; reopen clears progress; settling as done clears progress.
	boards.settle(task.id, "failed", "boom", { run: 11 });
	assert.equal(boards.item(task.id)!.progress?.current, 8);
	boards.reopen(task.id);
	assert.equal(boards.item(task.id)!.progress, undefined);
	boards.claim(b, { id: task.id, holder: "main", run: 12 });
	boards.setProgress(task.id, { current: 9, total: 10, updatedAt: 1002 }, { run: 12 });
	boards.settle(task.id, "done", "ok", { run: 12 });
	assert.equal(boards.item(task.id)!.progress, undefined);
	const ctx = {} as any;
	assert.equal(classify("board_progress", {}, ctx).cls, "look");
	assert.equal(classify("board_progress", { board: "shared" }, ctx).cls, "local");
});

test("boards: board_progress tool, control API progress, and pine/board numeric-only privacy", async () => {
	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const boards = h.pine.agents.boards;
	const events: any[] = [];
	h.pine.bus.subscribe("pine/board", (e) => void events.push(e.payload));

	// Agent posts, claims, updates progress with board_progress, reads it back, then settles.
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([
			{ tools: [call("board_post", { type: "task", text: "encode frames" })] },
			{ tools: [call("board_claim", { id: 1 })] },
			{ tools: [call("board_progress", { id: 1, current: 25, total: 100, unit: "frames", label: "CONFIDENTIAL_LABEL", etaSec: 40 })] },
			{ tools: [call("board_read", { id: 1 })] },
			{ tools: [call("board_done", { id: 1, result: "encoded" })] },
		]),
		...owner,
	});

	// board_read showed the formatted progress; board_done cleared it.
	const readResult = h.toolResults().find((r) => r.includes("25/100 frames · 25% · CONFIDENTIAL_LABEL · ETA 40s"));
	assert.ok(readResult, "board_read includes formatted progress");
	assert.equal(boards.item(1)!.progress, undefined);

	// pine/board progress event carried numeric progress + holder, NEVER label or unit.
	const progEvt = events.find((e) => e.change === "progress" && e.item === 1);
	assert.ok(progEvt);
	assert.equal(progEvt.holder, "main");
	assert.deepEqual(progEvt.progress, { current: 25, total: 100, etaSec: 40 });
	assert.ok(!JSON.stringify(progEvt).includes("CONFIDENTIAL_LABEL"));
	assert.ok(!JSON.stringify(progEvt).includes("frames"));

	// Control API: POST /boards/items/<n> with action: "progress", GET /boards omits label/unit while GET /boards/<id> keeps them.
	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	const req = async (method: string, url: string, body?: unknown) => {
		const res = await fetch(base + url, { method, headers: { authorization: `Bearer ${h.pine.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined });
		return { status: res.status, body: await res.json() };
	};
	const b = boards.find("local", "main", "main", "")!;
	const t2 = boards.post(b, { kind: "task", text: "api progress task", by: "owner", trust: "owner" });
	const setRes = await req("POST", `/boards/items/${t2.id}`, { action: "progress", current: 7, total: 20, unit: "shards", label: "PRIVATE_PHASE", etaSec: 12 });
	assert.equal(setRes.status, 200);
	const briefs = (await req("GET", "/boards")).body as any[];
	const briefTask = briefs[0].tasks.find((x: any) => x.id === t2.id);
	assert.equal(briefTask.progress.current, 7);
	assert.equal(briefTask.progress.total, 20);
	assert.equal(briefTask.progress.etaSec, 12);
	assert.equal(briefTask.progress.label, undefined);
	assert.equal(briefTask.progress.unit, undefined);
	const full = (await req("GET", `/boards/${b.id}`)).body as any;
	const fullTask = full.tasks.find((x: any) => x.id === t2.id);
	assert.equal(fullTask.progress.label, "PRIVATE_PHASE");
	assert.equal(fullTask.progress.unit, "shards");
	const clearRes = await req("POST", `/boards/items/${t2.id}`, { action: "progress", progress: null });
	assert.equal(clearRes.status, 200);
	assert.equal(boards.item(t2.id)!.progress, undefined);
	await h.close();
});

test("boards: background command keeps claim alive across turns, streams zero-token progress, and releases cleanly", { skip: !sandboxAvailable() }, async (t) => {
	const h = await harness({ pine: { defaults: { mode: "auto" } }, agents: { main: {} } });
	const boards = h.pine.agents.boards;
	const gate1 = path.join(h.workspace("main"), "gate1");
	const gate2 = path.join(h.workspace("main"), "gate2");
	const gate3 = path.join(h.workspace("main"), "gate3");
	const envOut = path.join(h.workspace("main"), "env.txt");
	t.after(() => {
		for (const s of ["main", "unsettled", "stopped", "resetme"]) {
			for (const job of h.pine.agents.programs.running(`main:${s}`)) {
				try {
					process.kill(-job.id, "SIGKILL");
				} catch {
					// already exited
				}
			}
		}
	});

	// 1. Claim stays alive across a background command, receives zero-token progress (OSC 9;4, PINE_PROGRESS, $PINE_PROGRESS_FILE),
	//    and transfers to the follow-up wake turn where board_done settles it without re-claiming.
	h.mock.state.scripts.wake_settle = [{ tools: [call("board_done", { id: 1, result: "render complete" })] }, { text: "all done" }];
	const cmd1 = [
		`printf '%s|%s\\n' "$PINE_BOARD_TASK" "$PINE_BOARD_ID" > '${envOut.replace(/\\/g, "/")}'`,
		`printf '\\033]9;4;1;30\\007\\n'`,
		`while [ ! -e '${gate1.replace(/\\/g, "/")}' ]; do sleep 0.05; done`,
		`printf 'PINE_PROGRESS {"current":60,"total":100,"unit":"frames","label":"Pass 2","etaSec":12}\\n'`,
		`while [ ! -e '${gate2.replace(/\\/g, "/")}' ]; do sleep 0.05; done`,
		`printf '{"current":95,"total":100,"unit":"frames","label":"Muxing","etaSec":2}\\n' > "$PINE_PROGRESS_FILE"`,
		`while [ ! -e '${gate3.replace(/\\/g, "/")}' ]; do sleep 0.05; done`,
		`echo @@REF:wake_settle@@`,
	].join("; ");

	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([
			{ tools: [call("board_post", { type: "task", text: "long render" })] },
			{ tools: [call("board_claim", { id: 1 })] },
			{ tools: [call("bash", { command: cmd1, background: true })] },
			{ text: "launched render in background" },
		]),
		...owner,
	});

	// Turn ended, but background command is running -> claim stays `taken`!
	assert.equal(boards.item(1)!.state, "taken");
	assert.equal(boards.item(1)!.holder, "main");
	const reqsBeforeProgress = h.mock.state.requests.length;

	// Wait until command wrote env + OSC 9;4, then poll progress directly (zero LLM calls).
	await until(() => fs.existsSync(envOut) && fs.readFileSync(envOut, "utf8").includes("|"), 5000, "env written");
	const [envTask, envBoard] = fs.readFileSync(envOut, "utf8").trim().split("|");
	assert.equal(Number(envTask), 1);
	assert.equal(Number(envBoard), boards.item(1)!.board);

	await until(async () => {
		await (h.pine.agents as any).pollBgProgress();
		return boards.item(1)!.progress?.current === 30;
	}, 5000, "OSC 9;4 progress propagated");
	assert.equal(boards.item(1)!.progress?.total, 100);
	assert.equal(h.mock.state.requests.length, reqsBeforeProgress, "zero LLM tokens consumed for OSC 9;4 progress");

	// Advance to PINE_PROGRESS JSON line.
	fs.writeFileSync(gate1, "go");
	await until(async () => {
		await (h.pine.agents as any).pollBgProgress();
		return boards.item(1)!.progress?.current === 60;
	}, 5000, "PINE_PROGRESS propagated");
	assert.equal(boards.item(1)!.progress?.label, "Pass 2");
	assert.equal(boards.item(1)!.progress?.etaSec, 12);
	assert.equal(h.mock.state.requests.length, reqsBeforeProgress, "zero LLM tokens consumed for PINE_PROGRESS");

	// Advance to $PINE_PROGRESS_FILE (overrides stream).
	fs.writeFileSync(gate2, "go");
	await until(async () => {
		await (h.pine.agents as any).pollBgProgress();
		return boards.item(1)!.progress?.current === 95;
	}, 5000, "PINE_PROGRESS_FILE propagated");
	assert.equal(boards.item(1)!.progress?.label, "Muxing");
	assert.equal(h.mock.state.requests.length, reqsBeforeProgress, "zero LLM tokens consumed for progress file");

	// Release the background command -> wake turn runs @@REF:wake_settle@@ and settles task #1 directly with board_done.
	fs.writeFileSync(gate3, "go");
	await until(() => boards.item(1)!.state === "done", 8000, "wake turn settles claimed task");
	assert.equal(boards.item(1)!.result, "render complete");
	assert.equal(boards.item(1)!.progress, undefined);

	// 2. If the follow-up wake turn finishes WITHOUT settling, the claim releases cleanly back to open.
	const gUnsettled = path.join(h.workspace("main"), "g-unsettled");
	await h.pine.agents.run({
		agent: "main",
		session: "unsettled",
		prompt: mockMsg([
			{ tools: [call("board_post", { type: "task", text: "drop on wake" })] },
			{ tools: [call("board_claim")] },
			{ tools: [call("bash", { command: `while [ ! -e '${gUnsettled.replace(/\\/g, "/")}' ]; do sleep 0.05; done`, background: true })] },
			{ text: "waiting" },
		]),
		...owner,
	});
	const unsettledId = boards.items(boards.find("local", "main", "unsettled", "")!.id)[0].id;
	assert.equal(boards.item(unsettledId)!.state, "taken");
	fs.writeFileSync(gUnsettled, "go");
	await until(() => boards.item(unsettledId)!.state === "open", 8000, "claim released when wake turn ends unsettled");

	// 3. Resetting a session stops its background command and releases the held claim immediately.
	const sharedBoard = boards.ensure("agent", "main", "", "shared");
	const resetTask = boards.post(sharedBoard, { kind: "task", text: "release on reset", by: "owner", trust: "owner" });
	await h.pine.agents.run({
		agent: "main",
		session: "resetme",
		prompt: mockMsg([
			{ tools: [call("board_claim", { board: "shared", id: resetTask.id })] },
			{ tools: [call("bash", { command: "sleep 30", background: true })] },
			{ text: "running" },
		]),
		...owner,
	});
	assert.equal(boards.item(resetTask.id)!.state, "taken");
	await h.pine.agents.resetSession("main", "resetme");
	assert.equal(boards.item(resetTask.id)!.state, "open");

	// 4. Stopping the background command releases the claim cleanly, and daemon restart (`boards.init()`) releases any remaining claims.
	const stopTask = boards.post(sharedBoard, { kind: "task", text: "release on stop", by: "owner", trust: "owner" });
	await h.pine.agents.run({
		agent: "main",
		session: "stopped",
		prompt: mockMsg([
			{ tools: [call("board_claim", { board: "shared", id: stopTask.id })] },
			{ tools: [call("bash", { command: "sleep 30", background: true })] },
			{ text: "running" },
		]),
		...owner,
	});
	assert.equal(boards.item(stopTask.id)!.state, "taken");
	const bgJob = h.pine.agents.programs.running("main:stopped")[0];
	assert.ok(bgJob);
	h.pine.agents.stopProgram("main", "stopped", bgJob.id);
	await until(() => boards.item(stopTask.id)!.state === "open", 5000, "claim released when background command stopped");

	const restartTask = boards.post(sharedBoard, { kind: "task", text: "release on restart", by: "owner", trust: "owner" });
	await h.pine.agents.run({
		agent: "main",
		session: "stopped",
		prompt: mockMsg([
			{ tools: [call("board_claim", { board: "shared", id: restartTask.id })] },
			{ tools: [call("bash", { command: "sleep 30", background: true })] },
			{ text: "running" },
		]),
		...owner,
	});
	assert.equal(boards.item(restartTask.id)!.state, "taken");
	boards.releaseStale(() => false);
	assert.equal(boards.item(restartTask.id)!.state, "open");

	await h.close();
});

test("boards: allTodos sorts in-progress and incomplete step lists ahead of all-done lists", async () => {
	const h = await harness({ agents: { main: {} } });
	// Create older done list, newer done list, pending list, and in-progress list across conversations.
	await h.pine.agents.run({
		agent: "main",
		session: "a-done-old",
		prompt: mockMsg([{ tools: [call("todo", { items: [{ text: "old", status: "done" }] })] }]),
		...owner,
	});
	await h.pine.agents.run({
		agent: "main",
		session: "b-pending",
		prompt: mockMsg([{ tools: [call("todo", { items: [{ text: "wait", status: "pending" }] })] }]),
		...owner,
	});
	await h.pine.agents.run({
		agent: "main",
		session: "c-working",
		prompt: mockMsg([{ tools: [call("todo", { items: [{ text: "now", status: "in_progress" }] })] }]),
		...owner,
	});
	await h.pine.agents.run({
		agent: "main",
		session: "z-done-new",
		prompt: mockMsg([{ tools: [call("todo", { items: [{ text: "new", status: "done" }] })] }]),
		...owner,
	});

	const listed = h.pine.agents.allTodos();
	assert.deepEqual(
		listed.map((t) => t.session),
		["c-working", "b-pending", "z-done-new", "a-done-old"],
	);
	assert.ok(listed.every((t) => typeof t.updated === "number" && t.updated > 0));
	await h.close();
});

