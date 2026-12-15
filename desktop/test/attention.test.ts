import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { harness, mockMsg, textOf, until } from "../../test/support/harness.ts";
import { callDaemon } from "../electron/daemon.ts";
import type { Approval, KeptQuestion } from "../src/api.ts";
import {
	approvalKind,
	type AttentionItem,
	folderLabelOf,
	isBulkSafeApproval,
	isYesNoApproval,
	matchesAttentionFilter,
	summarizeAttention,
} from "../src/attention.ts";

const call = (name: string, args: Record<string, unknown>) => ({ name, args });

const baseApproval = (over: Partial<Approval> = {}): Approval => ({
	id: "a1",
	agent: "dev",
	task: 1,
	tool: "bash",
	summary: "bash: npm test",
	why: "bash is on your approve list.",
	...over,
});

const makeApprovalItem = (req: Approval, created = 1000): AttentionItem => ({
	kind: approvalKind(req),
	key: `a:${req.id}`,
	agent: req.agent,
	avatarAgent: req.of ?? req.agent,
	session: req.session,
	sessionTitle: req.title,
	folder: req.folder,
	folderLabel: folderLabelOf(req.folder),
	branch: req.branch,
	bulkable: isYesNoApproval(req),
	guarded: Boolean(req.critical || req.tainted),
	created,
	req,
});

const makeQuestionItem = (q: Partial<KeptQuestion> = {}, extra: Partial<AttentionItem> = {}): AttentionItem => {
	const full: KeptQuestion = {
		id: 10,
		agent: "design",
		session: "copy",
		task: 5,
		at: 0,
		state: "open",
		created: 2000,
		question: "Which tone?",
		options: [{ label: "Plain" }, { label: "Formal" }],
		...q,
	};
	return {
		kind: "question",
		key: `q:${full.agent}:${full.session}:${full.task}`,
		agent: full.agent,
		avatarAgent: full.agent,
		session: full.session,
		bulkable: false,
		guarded: false,
		created: full.created,
		turn: { agent: full.agent, session: full.session, task: full.task, questions: [full] },
		...extra,
	};
};

test("approvalKind, isYesNoApproval, and isBulkSafeApproval separate plain permissions from flagged, token, and choice requests", () => {
	const plain = baseApproval({ id: "plain" });
	const critical = baseApproval({ id: "crit", critical: true });
	const tainted = baseApproval({ id: "taint", tainted: true });
	const token = baseApproval({ id: "tok", inputs: [{ name: "API_KEY", label: "API key" }] });
	const choice = baseApproval({ id: "pick", choices: ["Sign in with GitHub", "Use API key"] });

	assert.equal(approvalKind(plain), "perm");
	assert.equal(isYesNoApproval(plain), true);
	assert.equal(isBulkSafeApproval(plain), true);

	assert.equal(approvalKind(critical), "perm");
	assert.equal(isYesNoApproval(critical), true);
	assert.equal(isBulkSafeApproval(critical), false, "critical permissions stay out of default bulk Allow");

	assert.equal(approvalKind(tainted), "perm");
	assert.equal(isYesNoApproval(tainted), true);
	assert.equal(isBulkSafeApproval(tainted), false, "flagged permissions stay out of default bulk Allow");

	assert.equal(approvalKind(token), "token");
	assert.equal(isYesNoApproval(token), false);
	assert.equal(isBulkSafeApproval(token), false);

	assert.equal(approvalKind(choice), "choice");
	assert.equal(isYesNoApproval(choice), false);
	assert.equal(isBulkSafeApproval(choice), false);
});

test("folderLabelOf returns the basename of POSIX and Windows paths", () => {
	assert.equal(folderLabelOf(undefined), undefined);
	assert.equal(folderLabelOf("/Users/dev/dev/pine"), "pine");
	assert.equal(folderLabelOf("/Users/dev/dev/pine/"), "pine");
	assert.equal(folderLabelOf("C:\\Users\\dev\\pine"), "pine");
});

test("matchesAttentionFilter buckets choices with questions and isolates permissions and tokens", () => {
	const perm = makeApprovalItem(baseApproval({ id: "p" }));
	const token = makeApprovalItem(baseApproval({ id: "t", inputs: [{ name: "K", label: "K" }] }));
	const choice = makeApprovalItem(baseApproval({ id: "c", choices: ["Option 1"] }));
	const question = makeQuestionItem();

	assert.equal(matchesAttentionFilter(perm, "all"), true);
	assert.equal(matchesAttentionFilter(perm, "perm"), true);
	assert.equal(matchesAttentionFilter(perm, "token"), false);
	assert.equal(matchesAttentionFilter(perm, "question"), false);

	assert.equal(matchesAttentionFilter(token, "token"), true);
	assert.equal(matchesAttentionFilter(token, "perm"), false);

	assert.equal(matchesAttentionFilter(choice, "question"), true);
	assert.equal(matchesAttentionFilter(choice, "token"), false);

	assert.equal(matchesAttentionFilter(question, "question"), true);
	assert.equal(matchesAttentionFilter(question, "perm"), false);
});

test("summarizeAttention computes type counts, safe vs guarded permission ids, and per-agent provenance summaries", () => {
	const items: AttentionItem[] = [
		makeApprovalItem(baseApproval({ id: "a1", agent: "dev", folder: "/repo/pine", branch: "next" }), 100),
		makeApprovalItem(baseApproval({ id: "a2", agent: "dev", folder: "/repo/pine", branch: "next", critical: true }), 200),
		makeApprovalItem(baseApproval({ id: "a3", agent: "scout", folder: "/repo/ops", inputs: [{ name: "TOK", label: "TOK" }] }), 300),
		makeQuestionItem({ id: 7, agent: "design", session: "s1", created: 400 }, { folder: undefined }),
	];

	const summary = summarizeAttention(items);
	assert.equal(summary.total, 4);
	assert.equal(summary.permCount, 2);
	assert.equal(summary.tokenCount, 1);
	assert.equal(summary.questionCount, 1);
	assert.deepEqual(summary.safePermIds, ["a1"]);
	assert.deepEqual(summary.guardedPermIds, ["a2"]);
	assert.deepEqual(summary.allPermIds, ["a1", "a2"]);
	assert.deepEqual(summary.byAgent.map((a) => [a.agent, a.count]), [["dev", 2], ["scout", 1], ["design", 1]]);
	assert.deepEqual(summary.byAgent[0].folders, ["pine"]);
	assert.equal(summary.byAgent[0].sample.key, "a:a1");
});

test("multi-agent Attention daemon bridge: provenance, grouped yes/no bulk decisions, token guard, persist rule, and background questionnaires", async (t) => {
	const h = await harness({
		pine: { http: { port: 0 } },
		agents: {
			main: { agent: { mode: "auto", permissions: [{ action: "bash", target: "*", effect: "ask" }] } },
			dev: { agent: { mode: "auto", permissions: [{ action: "bash", target: "*", effect: "ask" }] } },
			scout: { agent: { mode: "auto" } },
			design: { agent: { mode: "auto" } },
		},
	});
	t.after(() => h.close());
	const daemon = { base: `http://127.0.0.1:${h.pine.http!.port}`, token: h.pine.token };

	const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-att-"));
	t.after(() => fs.rmSync(repoDir, { recursive: true, force: true }));
	const realRepo = fs.realpathSync(repoDir);

	// Seed named, foldered conversations for dev and design.
	await h.pine.agents.run({ agent: "dev", session: "bg-work", prompt: mockMsg([{ text: "ready" }]), trust: "owner" });
	await h.pine.agents.setFolder("dev", "bg-work", repoDir);
	h.pine.agents.nameSession("dev", "bg-work", "Build pipeline");

	await h.pine.agents.run({ agent: "design", session: "draft-q", prompt: mockMsg([{ text: "ready" }]), trust: "owner" });
	h.pine.agents.nameSession("design", "draft-q", "Button label");

	// Trigger concurrent approvals across 3 agents: 2 yes/no permissions + 1 secret token input.
	const mainRun = h.pine.agents.run({
		agent: "main",
		session: "main",
		prompt: mockMsg([{ tools: [call("bash", { command: "echo main-ok" })] }, { text: "main done" }]),
		trust: "owner",
	});
	const devRun = h.pine.agents.run({
		agent: "dev",
		session: "bg-work",
		prompt: mockMsg([{ tools: [call("bash", { command: "echo dev-ok" })] }, { text: "dev done" }]),
		trust: "owner",
	});
	const scoutRun = h.pine.agents.run({
		agent: "scout",
		session: "alerts",
		prompt: mockMsg([{ tools: [call("add_source", { name: "tg", type: "telegram", description: "alerts bot" })] }, { text: "scout done" }]),
		trust: "owner",
	});

	// And trigger a background questionnaire on design.
	await h.pine.agents.run({
		agent: "design",
		session: "draft-q",
		prompt: mockMsg([
			{ tools: [call("question", { header: "Copy", question: "Which label?", options: [{ label: "Attention" }, { label: "Inbox" }] })] },
			{ text: "waiting for choice" },
		]),
		trust: "owner",
	});

	await until(async () => {
		const res = await callDaemon(daemon, "GET", "/approvals");
		return res.ok && Array.isArray(res.data) && res.data.length === 3;
	}, 5000, "all 3 multi-agent approvals");

	const approvalsRes = await callDaemon(daemon, "GET", "/approvals");
	assert.equal(approvalsRes.ok, true);
	const approvals = approvalsRes.data as Approval[];

	const mainReq = approvals.find((r) => r.agent === "main")!;
	const devReq = approvals.find((r) => r.agent === "dev")!;
	const scoutReq = approvals.find((r) => r.agent === "scout")!;

	// Verify full provenance & persist offer on dev's background approval.
	assert.equal(devReq.session, "bg-work");
	assert.equal(devReq.folder, realRepo);
	assert.equal(devReq.title, "Build pipeline");
	assert.ok(devReq.persist, "bash approval carries persist rule offer");
	assert.equal(isBulkSafeApproval(devReq), true);
	assert.equal(isBulkSafeApproval(mainReq), true);
	assert.equal(isYesNoApproval(scoutReq), false, "token approval is excluded from yes/no bulk allow");
	assert.ok(scoutReq.inputs?.length, "token approval exposes secret input fields");

	// Attempting to bulk-allow the token approval without secret values is refused with 400.
	const badAllow = await callDaemon(daemon, "POST", `/approvals/${scoutReq.id}`, { allow: true });
	assert.equal(badAllow.ok, false);
	assert.equal(badAllow.status, 400);

	// Summarize across agents/folders and bulk-allow only safePermIds (main + dev).
	const items = approvals.map((r, i) => makeApprovalItem(r, i + 1));
	const { safePermIds } = summarizeAttention(items);
	assert.deepEqual(new Set(safePermIds), new Set([mainReq.id, devReq.id]));

	await Promise.all(safePermIds.map((id) => callDaemon(daemon, "POST", `/approvals/${id}`, { allow: true })));
	assert.equal((await mainRun).text, "main done");
	assert.equal((await devRun).text, "dev done");

	// Resolve scout's token approval individually by denying it.
	const denyTok = await callDaemon(daemon, "POST", `/approvals/${scoutReq.id}`, { allow: false });
	assert.equal(denyTok.ok, true);
	assert.equal((await scoutRun).text, "scout done");

	// Background questionnaire is listed via GET /questions?status=open and can be answered directly.
	const qListRes = await callDaemon(daemon, "GET", "/questions?status=open&limit=200");
	assert.equal(qListRes.ok, true);
	const openQs = qListRes.data as KeptQuestion[];
	const q1 = openQs.find((q) => q.agent === "design" && q.session === "draft-q");
	assert.ok(q1, "design's background questionnaire is listed globally");

	const ansRes = await callDaemon(daemon, "POST", `/questions/${q1.id}/answer`, { answer: "Attention" });
	assert.equal(ansRes.ok, true);
	await until(
		() => h.mock.state.requests.some((r: any) => r.body.messages.at(-1)?.role === "user" && textOf(r.body.messages.at(-1).content).includes("Attention")),
		5000,
		"design agent received the Attention answer",
	);

	// Ask a second question and cancel it without waking the agent.
	await h.pine.agents.run({
		agent: "design",
		session: "draft-q",
		prompt: mockMsg([
			{ tools: [call("question", { question: "Keep old copy?", options: [{ label: "Yes" }, { label: "No" }] })] },
			{ text: "asked second" },
		]),
		trust: "owner",
	});
	const q2Res = await callDaemon(daemon, "GET", "/questions?status=open&limit=200");
	const q2 = (q2Res.data as KeptQuestion[]).find((q) => q.agent === "design" && q.question === "Keep old copy?");
	assert.ok(q2, "second background question listed");
	const reqsBeforeCancel = h.mock.state.requests.length;

	const cancelRes = await callDaemon(daemon, "POST", `/questions/${q2.id}/cancel`, {});
	assert.equal(cancelRes.ok, true);
	const afterCancel = await callDaemon(daemon, "GET", "/questions?status=open&limit=200");
	assert.equal((afterCancel.data as KeptQuestion[]).length, 0);
	assert.equal(h.mock.state.requests.length, reqsBeforeCancel, "cancelling a question does not wake the agent");
});
