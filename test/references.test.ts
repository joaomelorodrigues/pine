// Conversation references (src/references.ts): pointer-only cross-conversation references sent by the
// owner, granting caller- and target-scoped read_conversation access without widening ask_conversation,
// persisting across restarts, cleaning up on session/agent lifecycle changes, propagating taint, and
// round-tripping cleanly through withdraw and undo.
import assert from "node:assert/strict";
import { test } from "node:test";
import { eraseAgent, renameAgent } from "../src/admin.ts";
import {
	formatReferencesNote,
	isUntrustedSession,
	MAX_REFERENCES,
	parseReferenceUrl,
	parseReferenceUrls,
	readReferences,
	referenceUrl,
	type SentReference,
	stripReferencesNote,
} from "../src/references.ts";
import { sandboxAvailable } from "../src/security.ts";
import { harness, type Harness, mockMsg, rawTextOf, until } from "./support/harness.ts";

const owner = { trust: "owner" as const };
const call = (name: string, args: any = {}) => ({ name, args });
const undo = { skip: !sandboxAvailable() && "undo needs pine's sandbox, and this computer has none" };

/** Raw user message text (including <pine-note>) given to the model on the last request. */
const lastRawSaid = (h: Harness) => {
	const m = h.mock.state.requests.at(-1).body.messages.filter((x: any) => x.role === "user").at(-1);
	return rawTextOf(m.content);
};

test("references: pure validation, URL parsing, and pine-note formatting", () => {
	// readReferences accepts valid items, strips unknown properties, deduplicates (agent, session).
	const ok = readReferences([
		{ agent: "dev", session: "abc", title: "My chat", last: 1234, extra: "dropped" },
		{ agent: "dev", session: "abc", title: "Duplicate" },
		{ agent: "main", session: "main" },
	]);
	assert.deepEqual(ok, [
		{ agent: "dev", session: "abc", title: "My chat", last: 1234 },
		{ agent: "main", session: "main" },
	]);
	assert.equal(typeof readReferences("nope"), "string");
	assert.equal(typeof readReferences([null]), "string");
	assert.equal(typeof readReferences([{ agent: "", session: "s" }]), "string");
	assert.equal(typeof readReferences([{ agent: "dev", session: "" }]), "string");
	assert.equal(typeof readReferences([{ agent: "dev", session: "x".repeat(300) }]), "string");
	assert.equal(
		typeof readReferences(Array.from({ length: MAX_REFERENCES + 1 }, (_, i) => ({ agent: "dev", session: `s${i}` }))),
		"string",
	);

	// isUntrustedSession
	assert.equal(isUntrustedSession("chat~u"), true);
	assert.equal(isUntrustedSession("chat"), false);

	// URL round-trip including encoded characters and multi-URL paste parsing.
	const url1 = referenceUrl({ agent: "dev", session: "sprint/2026 notes" });
	assert.equal(url1, "pine://conversation/dev/sprint%2F2026%20notes");
	assert.deepEqual(parseReferenceUrl(url1), { agent: "dev", session: "sprint/2026 notes" });
	assert.equal(parseReferenceUrl("https://example.com/conversation/dev/a"), null);
	assert.equal(parseReferenceUrl("pine://conversation/dev/a/extra"), null);
	assert.equal(parseReferenceUrl("pine://conversation/dev/%E0%A4%A"), null);

	const url2 = referenceUrl({ agent: "finance", session: "main" });
	assert.deepEqual(parseReferenceUrls(`${url1}\n  ${url2}  `), [
		{ agent: "dev", session: "sprint/2026 notes" },
		{ agent: "finance", session: "main" },
	]);
	assert.equal(parseReferenceUrls(`check ${url1}`), null, "mixed prose is left alone");
	assert.equal(parseReferenceUrls(""), null);

	// Pine note format & strip round-trip.
	const note = formatReferencesNote([
		{ agent: "dev", session: "s1", title: "Fix auth" },
		{ agent: "finance", session: "main" },
	]);
	assert.match(note, /^\[your owner references 2 other conversations:/);
	assert.match(note, /read_conversation/);
	assert.match(note, /Fix auth/);
	assert.match(note, /name "s1", agent "dev"/);
	assert.match(note, /name "main", agent "finance"/);
	assert.equal(stripReferencesNote(`compare these\n\n${note}`), "compare these");
	assert.equal(stripReferencesNote(note), "");
	assert.equal(stripReferencesNote("plain message"), "plain message");
});

test("references: grants scoped read_conversation across unreachable agents without widening ask_conversation, survives restart, and cleans up", async (t) => {
	const h = await harness({
		pine: { http: { port: 0 }, main: "main" },
		agents: {
			main: {},
			alpha: { agent: { delegates: [] } },
			beta: { agent: { delegates: [] }, files: { "secret.txt": "ONLY-IN-TOOL-OUTPUT\n" } },
		},
	});
	t.after(() => h.close());

	const post = (route: string, body: unknown) =>
		fetch(`http://127.0.0.1:${h.pine.http!.port}${route}`, {
			method: "POST",
			headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	const send = async (agent: string, body: Record<string, unknown>) => {
		const res = await post(`/agents/${agent}/prompt`, { ...body, wait: false });
		assert.equal(res.status, 202, await res.clone().text());
		const { task } = (await res.json()) as { task: number };
		await until(() => ["done", "failed"].includes(h.pine.tasks.get(task)?.status ?? ""), 5000, "task to finish");
		return h.pine.tasks.get(task)!;
	};
	const runTools = async (agent: string, session: string, ...tools: any[]) => {
		await h.pine.agents.run({ agent, session, prompt: mockMsg([{ tools }]), ...owner });
		return h.toolResults().slice(-tools.length);
	};

	// Seed two conversations on beta.
	await h.pine.agents.run({
		agent: "beta",
		session: "target",
		prompt: mockMsg([{ text: "Checking file.", tools: [call("read", { path: "secret.txt" })] }, { text: "BETA-TARGET-ANSWER" }]),
		...owner,
	});
	await h.pine.agents.run({
		agent: "beta",
		session: "other",
		prompt: mockMsg([{ text: "BETA-OTHER-ANSWER" }]),
		...owner,
	});

	// Before any reference, alpha cannot read beta's conversations.
	let out = await runTools("alpha", "c1", call("read_conversation", { agent: "beta", name: "target" }));
	assert.match(out[0], /cannot reach beta/i);

	// Owner sends a message in alpha:c1 referencing beta:target.
	const refTask = await send("alpha", {
		session: "c1",
		prompt: `check this ${mockMsg([{ tools: [call("read_conversation", { agent: "beta", name: "target" })] }, { text: "done" }])}`,
		references: [{ agent: "beta", session: "target" }],
	});
	assert.equal(refTask.status, "done");
	assert.deepEqual(
		refTask.meta.references?.map((r) => ({ agent: r.agent, session: r.session })),
		[{ agent: "beta", session: "target" }],
	);
	assert.ok(refTask.meta.body?.startsWith("check this"), String(refTask.meta.body));
	assert.ok(!refTask.meta.body?.includes("your owner references"), "body stays clean without pine note");
	assert.ok(lastRawSaid(h).includes("your owner references another conversation"), "model prompt includes the reference pine note");

	// The read_conversation tool succeeded and omitted tool return output.
	const readOut = h.toolResult(/BETA-TARGET-ANSWER/);
	assert.ok(readOut, "alpha:c1 read beta:target via reference grant");
	assert.ok(!readOut.includes("ONLY-IN-TOOL-OUTPUT"), "tool return values stay hidden");

	// Strict target scoping: alpha:c1 still cannot read beta:other.
	out = await runTools("alpha", "c1", call("read_conversation", { agent: "beta", name: "other" }));
	assert.match(out[0], /cannot reach beta/i);

	// Strict caller scoping: alpha:c2 cannot read beta:target.
	out = await runTools("alpha", "c2", call("read_conversation", { agent: "beta", name: "target" }));
	assert.match(out[0], /cannot reach beta/i);

	// ask_conversation is never widened by a reference grant.
	out = await runTools("alpha", "c1", call("ask_conversation", { agent: "beta", name: "target", message: "wake up" }));
	assert.match(out[0], /cannot reach beta/i);

	// Grant survives a full daemon restart.
	await h.restart();
	out = await runTools("alpha", "c1", call("read_conversation", { agent: "beta", name: "target" }));
	assert.ok(out[0].includes("BETA-TARGET-ANSWER"), `grant survived restart: ${out[0]}`);

	// Renaming target moves the grant to the new target key; renaming caller moves the grant to the new caller key.
	await h.pine.agents.renameSession("beta", "target", "target2");
	out = await runTools("alpha", "c1", call("read_conversation", { agent: "beta", name: "target2" }));
	assert.ok(out[0].includes("BETA-TARGET-ANSWER"), `grant followed target rename: ${out[0]}`);
	assert.equal(h.pine.agents.hasReferenceGrant("alpha:c1", "beta", "target"), false);

	await h.pine.agents.renameSession("alpha", "c1", "c1b");
	out = await runTools("alpha", "c1b", call("read_conversation", { agent: "beta", name: "target2" }));
	assert.ok(out[0].includes("BETA-TARGET-ANSWER"), `grant followed caller rename: ${out[0]}`);
	assert.equal(h.pine.agents.hasReferenceGrant("alpha:c1", "beta", "target2"), false);

	// Removing caller revokes its grants; recreating the same session key does not inherit them.
	await h.pine.agents.removeSession("alpha", "c1b");
	assert.equal(h.pine.agents.hasReferenceGrant("alpha:c1b", "beta", "target2"), false);
	out = await runTools("alpha", "c1b", call("read_conversation", { agent: "beta", name: "target2" }));
	assert.match(out[0], /cannot reach beta/i);

	// Grant again, then remove target: grant is pruned from KV.
	await h.pine.agents.run({
		agent: "alpha",
		session: "c3",
		prompt: mockMsg([{ text: "ok" }]),
		references: [{ agent: "beta", session: "target2" }],
		...owner,
	});
	assert.equal(h.pine.agents.hasReferenceGrant("alpha:c3", "beta", "target2"), true);
	await h.pine.agents.removeSession("beta", "target2");
	assert.equal(h.pine.agents.hasReferenceGrant("alpha:c3", "beta", "target2"), false);
});

test("references: reading a referenced conversation returns its messages without tainting the owner conversation", async (t) => {
	const h = await harness({
		pine: { main: "main" },
		agents: {
			main: {},
			alpha: { agent: { delegates: [] } },
			beta: { agent: { delegates: [] } },
		},
	});
	t.after(() => h.close());

	await h.pine.agents.run({ agent: "beta", session: "dirty", prompt: mockMsg([{ text: "FROM-OUTSIDE-WORLD" }]), ...owner });
	h.pine.agents.kv.set("taint:beta:dirty", "a web page");
	assert.equal(h.pine.agents.status().sessions.find((s: any) => s.agent === "alpha" && s.session === "clean")?.tainted, undefined);

	// Reference beta:dirty from alpha:clean and read it.
	await h.pine.agents.run({
		agent: "alpha",
		session: "clean",
		prompt: mockMsg([{ tools: [call("read_conversation", { agent: "beta", name: "dirty" })] }, { text: "read it" }]),
		references: [{ agent: "beta", session: "dirty" }],
		...owner,
	});
	assert.ok(h.toolResult(/FROM-OUTSIDE-WORLD/));
	assert.equal(h.pine.agents.status().sessions.find((s: any) => s.agent === "alpha" && s.session === "clean")?.tainted, undefined, "owner conversations never taint under Origin Trust");
});

test("references: rejects ~u, self-reference, unknown targets, >10 refs, invalid payloads, and non-owner calls", async (t) => {
	const h = await harness({
		pine: { http: { port: 0 }, main: "main" },
		agents: {
			main: {},
			beta: {},
		},
	});
	t.after(() => h.close());

	const post = (route: string, body: unknown) =>
		fetch(`http://127.0.0.1:${h.pine.http!.port}${route}`, {
			method: "POST",
			headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		});

	// Create normal, untrusted (~u), and 11 conversations on beta.
	await h.pine.agents.run({ agent: "main", session: "here", prompt: mockMsg([{ text: "hi" }]), ...owner });
	await h.pine.agents.run({ agent: "beta", session: "incog", prompt: mockMsg([{ text: "outside" }]), trust: "untrusted" });
	for (let i = 0; i < MAX_REFERENCES + 1; i++) {
		await h.pine.agents.run({ agent: "beta", session: `s${i}`, prompt: mockMsg([{ text: `ok ${i}` }]), ...owner });
	}

	// ~u target rejected with 400.
	const rUntrusted = await post("/agents/main/prompt", { session: "here", prompt: "hi", references: [{ agent: "beta", session: "incog~u" }] });
	assert.equal(rUntrusted.status, 400);
	assert.match(await rUntrusted.text(), /incognito|untrusted|cannot be referenced/i);

	// Self-reference rejected with 400.
	const rSelf = await post("/agents/main/prompt", { session: "here", prompt: "hi", references: [{ agent: "main", session: "here" }] });
	assert.equal(rSelf.status, 400);
	assert.match(await rSelf.text(), /cannot reference itself/i);

	// Unknown agent rejected with 400.
	const rNoAgent = await post("/agents/main/prompt", { session: "here", prompt: "hi", references: [{ agent: "ghost", session: "main" }] });
	assert.equal(rNoAgent.status, 400);
	assert.match(await rNoAgent.text(), /unknown referenced agent/i);

	// Unknown conversation rejected with 400.
	const rNoSession = await post("/agents/main/prompt", { session: "here", prompt: "hi", references: [{ agent: "beta", session: "missing" }] });
	assert.equal(rNoSession.status, 400);
	assert.match(await rNoSession.text(), /no conversation/i);

	// > MAX_REFERENCES rejected with 400.
	const eleven = Array.from({ length: MAX_REFERENCES + 1 }, (_, i) => ({ agent: "beta", session: `s${i}` }));
	const rTooMany = await post("/agents/main/prompt", { session: "here", prompt: "hi", references: eleven });
	assert.equal(rTooMany.status, 400);
	assert.match(await rTooMany.text(), /at most 10/i);

	// Invalid payload shape rejected with 400.
	const rBad = await post("/agents/main/prompt", { session: "here", prompt: "hi", references: "not-an-array" });
	assert.equal(rBad.status, 400);

	// Non-owner submit with references is refused.
	await assert.rejects(
		() => h.pine.agents.run({ agent: "main", session: "here", prompt: "forged", trust: "untrusted", references: [{ agent: "beta", session: "s0" }] }),
		/only the owner/i,
	);
});

test("references: references-only message, withdraw, undo, and agent rename/erase keep state clean", async (t) => {
	const h = await harness({
		pine: { http: { port: 0 }, main: "main" },
		agents: {
			main: {},
			beta: {},
			gamma: {},
		},
	});
	t.after(() => h.close());

	const post = (route: string, body: unknown) =>
		fetch(`http://127.0.0.1:${h.pine.http!.port}${route}`, {
			method: "POST",
			headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		});
	const send = async (agent: string, body: Record<string, unknown>) => {
		const res = await post(`/agents/${agent}/prompt`, { ...body, wait: false });
		assert.equal(res.status, 202, await res.clone().text());
		const { task } = (await res.json()) as { task: number };
		await until(() => ["done", "failed"].includes(h.pine.tasks.get(task)?.status ?? ""), 5000, "task to end");
		return h.pine.tasks.get(task)!;
	};

	await h.pine.agents.run({ agent: "beta", session: "notes", prompt: mockMsg([{ text: "Beta note" }]), ...owner });
	await h.pine.agents.run({ agent: "gamma", session: "plan", prompt: mockMsg([{ text: "Gamma plan" }]), ...owner });

	// References-only message (empty prompt) is accepted and delivered with pine note.
	const alone = await send("main", { session: "s", prompt: "", references: [{ agent: "beta", session: "notes" }] });
	assert.equal(alone.status, "done");
	assert.equal(alone.meta.body, "");
	assert.equal(alone.meta.references?.length, 1);
	assert.equal(alone.meta.references?.[0].agent, "beta");
	assert.equal(alone.meta.references?.[0].session, "notes");
	assert.ok(lastRawSaid(h).includes("your owner references another conversation"));

	// Withdrawing a pending queued message returns clean body and references.
	const slow = h.pine.agents.submit({ agent: "main", session: "s", prompt: mockMsg([{ delayMs: 400, text: "slow" }]), ...owner });
	await until(() => h.pine.tasks.get(slow.id)?.status === "running", 2000, "slow task running");
	const queuedRes = await post("/agents/main/prompt", {
		session: "s",
		prompt: "follow up",
		references: [{ agent: "gamma", session: "plan" }],
		wait: false,
	});
	assert.equal(queuedRes.status, 202);
	const { task: queuedId } = (await queuedRes.json()) as { task: number };
	const withdrew = (await (await post(`/tasks/${queuedId}/withdraw`, {})).json()) as {
		withdrawn: boolean;
		body?: string;
		references?: SentReference[];
	};
	assert.equal(withdrew.withdrawn, true);
	assert.equal(withdrew.body, "follow up");
	assert.deepEqual(
		withdrew.references?.map((r) => ({ agent: r.agent, session: r.session })),
		[{ agent: "gamma", session: "plan" }],
	);
	await until(() => h.pine.tasks.get(slow.id)?.status === "done", 4000, "slow task done");

	// Agent rename rewrites target agent in refgrant:* KV entries; eraseAgent prunes them.
	renameAgent(h.pine.cfg, { kv: h.pine.agents.kv, tasks: h.pine.tasks }, "beta", "beta2");
	await h.restart();
	assert.equal(h.pine.agents.hasReferenceGrant("main:s", "beta2", "notes"), true);
	assert.equal(h.pine.agents.hasReferenceGrant("main:s", "beta", "notes"), false);
	eraseAgent(h.pine.cfg, { kv: h.pine.agents.kv, tasks: h.pine.tasks }, "beta2");
	assert.equal(h.pine.agents.hasReferenceGrant("main:s", "beta2", "notes"), false);
});

test("references: undo strips pine note and restores references", undo, async (t) => {
	const h = await harness({
		pine: { http: { port: 0 }, main: "main" },
		agents: { main: {}, beta: {} },
	});
	t.after(() => h.close());

	const post = (route: string, body: unknown) =>
		fetch(`http://127.0.0.1:${h.pine.http!.port}${route}`, {
			method: "POST",
			headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		});

	await h.pine.agents.run({ agent: "beta", session: "notes", prompt: mockMsg([{ text: "Beta note" }]), ...owner });
	await h.pine.agents.run({ agent: "main", session: "s", prompt: mockMsg([{ text: "first" }]), ...owner });

	const res = await post("/agents/main/prompt", {
		session: "s",
		prompt: `compare please ${mockMsg([{ text: "compared" }])}`,
		references: [{ agent: "beta", session: "notes" }],
		wait: false,
	});
	assert.equal(res.status, 202);
	const { task } = (await res.json()) as { task: number };
	await until(() => h.pine.tasks.get(task)?.status === "done", 5000, "task done");

	const back = (await (await post("/agents/main/undo", { session: "s" })).json()) as {
		body?: string;
		references?: SentReference[];
	};
	assert.ok(back.body?.startsWith("compare please"), String(back.body));
	assert.ok(!back.body?.includes("your owner references"), "undo body has no pine note");
	assert.deepEqual(
		back.references?.map((r) => ({ agent: r.agent, session: r.session })),
		[{ agent: "beta", session: "notes" }],
	);
});
