import assert from "node:assert/strict";
import { test } from "node:test";
import { continuationPrompt } from "../src/agents.ts";
import {
	buildConsolidationPrompt,
	clampCompactionSummary,
	collectCompactionFiles,
	COMPACTION_CONSOLIDATE_CHARS,
	COMPACTION_SUMMARY_MAX_CHARS,
	isNonOverflowLengthCompaction,
	shouldConsolidateCompaction,
	stripCompactionFileTags,
} from "../src/compaction.ts";
import { harness, mockMsg, until } from "./support/harness.ts";

const owner = { trust: "owner" as const };
const big = (tag: string) => `${tag} ${"word ".repeat(12_000)}`;

test("compact stores the summary on the task, emits it on done, and serves it via transcript (including older tasks)", async (t) => {
	const h = await harness({ agents: { main: {} } });
	t.after(() => h.close());

	// Seed enough conversation history to cross pi's keepRecentTokens threshold (~20k tokens).
	await h.pine.agents.run({ agent: "main", session: "work", prompt: mockMsg([{ text: big("first-reply") }], big("first-turn")), ...owner });
	await h.pine.agents.run({ agent: "main", session: "work", prompt: mockMsg([{ text: big("second-reply") }], big("second-turn")), ...owner });

	const events: any[] = [];
	h.pine.bus.subscribe("agent/main/done", (e) => void events.push(e.payload));
	const contexts: any[] = [];
	h.pine.bus.subscribe("agent/main/message", (e) => void contexts.push((e.payload as any).context));

	const task = h.pine.agents.compact("main", "work");
	await until(() => h.pine.tasks.get(task.id)?.status === "done", 5000, "compaction task finishes");

	const stored = h.pine.tasks.get(task.id)!;
	assert.equal(stored.meta.compact, true);
	assert.ok(stored.meta.compaction?.summary.includes("SUMMARY-OK"), "summary stored on task.meta.compaction");
	assert.ok((stored.meta.compaction?.tokensBefore ?? 0) > 0, "tokensBefore recorded");

	const doneEv = events.find((e) => e.task === task.id);
	assert.ok(doneEv, "done event published");
	assert.equal(doneEv.compact, true);
	assert.equal(doneEv.compaction?.summary, stored.meta.compaction?.summary);

	// How full the conversation is now is known at once, not only after the next answer.
	const after = stored.meta.compaction?.tokensAfter;
	assert.ok(after, "tokensAfter recorded");
	assert.equal(contexts.at(-1)?.tokens, after);
	assert.equal(contexts.at(-1)?.percent, Math.round((100 * after) / contexts.at(-1).window));
	assert.deepEqual(doneEv.stats?.context, contexts.at(-1));
	assert.deepEqual(h.pine.agents.status().sessions.find((s: any) => s.session === "work")?.context, contexts.at(-1));

	const tr = h.pine.agents.transcript(task.id);
	assert.ok(tr, "transcript exists for compact task");
	assert.deepEqual(tr.entries, [{ kind: "text", text: stored.meta.compaction?.summary }]);

	// Simulate an older compaction saved before `meta.compaction` existed: transcript falls back to the session JSONL.
	const { compaction: _dropped, ...oldMeta } = stored.meta;
	h.pine.tasks.update(task.id, { meta: oldMeta });
	const fallback = h.pine.agents.transcript(task.id);
	assert.ok(fallback?.entries[0]?.text?.includes("SUMMARY-OK"), "older compaction recovers summary from session file");

	// Compacting a tiny session produces no summary and does not accidentally return another session's entry.
	const small = h.pine.agents.compact("main", "tiny");
	await until(() => h.pine.tasks.get(small.id)?.status === "done", 5000, "tiny compaction finishes");
	const smallTask = h.pine.tasks.get(small.id)!;
	assert.equal(smallTask.meta.compaction, undefined);
	assert.deepEqual(h.pine.agents.transcript(small.id)?.entries, []);
});

test("compaction consolidation helpers bound summary size and preserve file lists across hook compactions", () => {
	assert.equal(shouldConsolidateCompaction({ previousSummary: undefined }), false);
	assert.equal(shouldConsolidateCompaction({ previousSummary: "short summary" }), false);
	assert.equal(shouldConsolidateCompaction({ previousSummary: "x".repeat(COMPACTION_CONSOLIDATE_CHARS) }), true);

	const stripped = stripCompactionFileTags("## Goal\nShip it\n\n<read-files>\na.ts\n</read-files>\n\n<modified-files>\nb.ts\n</modified-files>");
	assert.equal(stripped, "## Goal\nShip it");

	const huge = `## Goal\nKeep this goal.\n${"line of stale exploration\n".repeat(1200)}## Next Steps\n1. Write the fix.`;
	const clamped = clampCompactionSummary(huge);
	assert.ok(clamped.length <= COMPACTION_SUMMARY_MAX_CHARS, `clamped length ${clamped.length} <= ${COMPACTION_SUMMARY_MAX_CHARS}`);
	assert.ok(clamped.includes("Keep this goal."), "keeps opening goal");
	assert.ok(clamped.includes("Write the fix."), "keeps trailing next steps");
	assert.ok(clamped.includes("trimmed to preserve context window"), "includes trim marker");

	const files = collectCompactionFiles(
		{ fileOps: { read: new Set(["c.ts", "b.ts"]), edited: new Set(["b.ts"]), written: new Set(["d.ts"]) } },
		[
			{ type: "compaction", fromHook: true, details: { readFiles: ["a.ts", "b.ts"], modifiedFiles: ["m.ts"] } },
		],
	);
	assert.deepEqual(files.readFiles, ["a.ts", "c.ts"]);
	assert.deepEqual(files.modifiedFiles, ["b.ts", "d.ts", "m.ts"]);

	const { systemPrompt, userPrompt } = buildConsolidationPrompt(
		{
			messagesToSummarize: [],
			turnPrefixMessages: [],
			previousSummary: "## Goal\nOld\n\n<read-files>\nfoo.ts\n</read-files>",
		},
		"focus on tests",
	);
	assert.ok(systemPrompt.includes("Consolidate"));
	assert.ok(userPrompt.includes("REWRITE AND CONSOLIDATE"));
	assert.ok(userPrompt.includes("Additional focus: focus on tests"));
	assert.ok(!userPrompt.includes("<read-files>"), "strips old file tags from previous summary");
});

test("repeated compaction consolidates and clamps growing summaries via session_before_compact", async (t) => {
	let summaryCall = 0;
	const seenPrompts: string[] = [];
	const h = await harness({
		agents: { main: {} },
		mockOptions: {
			withoutTools: ({ user }: { user: string }) => {
				if (!user.includes("<conversation>")) return "SUMMARY-OK";
				summaryCall++;
				seenPrompts.push(user);
				if (summaryCall === 1) {
					// First compaction produces a large summary that crosses COMPACTION_CONSOLIDATE_CHARS.
					return `## Goal\nBuild widget\n\n## Critical Context\n${"detail ".repeat(1400)}`;
				}
				// Second compaction simulates an uncooperative model returning an oversized summary.
				return `## Goal\nBuild widget\n\n## Critical Context\n${"verbose ".repeat(3500)}\n\n## Next Steps\n1. Finish widget.`;
			},
		},
	});
	t.after(() => h.close());

	await h.pine.agents.run({ agent: "main", session: "long", prompt: mockMsg([{ text: big("r1") }], big("u1")), ...owner });
	await h.pine.agents.run({ agent: "main", session: "long", prompt: mockMsg([{ text: big("r2") }], big("u2")), ...owner });

	const first = h.pine.agents.compact("main", "long");
	await until(() => h.pine.tasks.get(first.id)?.status === "done", 5000, "first compaction finishes");
	const firstSummary = h.pine.tasks.get(first.id)?.meta.compaction?.summary ?? "";
	assert.ok(firstSummary.length >= COMPACTION_CONSOLIDATE_CHARS, "first compaction crossed consolidation threshold");
	assert.ok(!seenPrompts[0].includes("REWRITE AND CONSOLIDATE"), "first compaction used pi default prompt");

	// Add enough new turns to cross keepRecentTokens (~20k) without triggering auto-compaction before manual compact.
	const med = (tag: string) => `${tag} ${"word ".repeat(6_000)}`;
	await h.pine.agents.run({ agent: "main", session: "long", prompt: mockMsg([{ text: med("r3") }], med("u3")), ...owner });
	await h.pine.agents.run({ agent: "main", session: "long", prompt: mockMsg([{ text: med("r4") }], med("u4")), ...owner });

	const second = h.pine.agents.compact("main", "long");
	await until(() => h.pine.tasks.get(second.id)?.status === "done", 5000, "second compaction finishes");
	const secondSummary = h.pine.tasks.get(second.id)?.meta.compaction?.summary ?? "";
	assert.ok(seenPrompts[1]?.includes("REWRITE AND CONSOLIDATE"), "second compaction used Pine consolidating prompt");
	assert.ok(secondSummary.length <= COMPACTION_SUMMARY_MAX_CHARS, `second summary clamped (${secondSummary.length} <= ${COMPACTION_SUMMARY_MAX_CHARS})`);
	assert.ok(secondSummary.includes("Build widget"), "preserved goal");
	assert.ok(secondSummary.includes("Finish widget."), "preserved next steps");
});

test("when pi shortens the conversation by itself after an answer, the turn says how full it is now, not how full it was", async (t) => {
	const WINDOW = 100_000;
	const full = (body: any): number => (JSON.stringify(body.messages?.at(-1) ?? "").includes("fill it up") ? 95_000 : 1000);
	const h = await harness({ agents: { main: {} }, model: { contextWindow: WINDOW }, mockOptions: { promptTokens: full } });
	t.after(() => h.close());
	await h.pine.agents.run({ agent: "main", session: "auto", prompt: mockMsg([{ text: big("first-reply") }], big("first-turn")), ...owner });
	await h.pine.agents.run({ agent: "main", session: "auto", prompt: mockMsg([{ text: big("second-reply") }], big("second-turn")), ...owner });
	const task = await h.pine.agents.run({ agent: "main", session: "auto", prompt: mockMsg([{ text: "full" }], "fill it up"), ...owner });
	const context = h.pine.tasks.get(task.id)?.meta.stats?.context;
	// The model server counted 95,000; the first turn is a summary now, the second and the instructions are still there.
	assert.ok(context?.tokens && context.tokens < 90_000, `what is left after the compaction, not ${context?.tokens}`);
	assert.equal(context.percent, Math.round((100 * context.tokens) / WINDOW));
});

test("isNonOverflowLengthCompaction distinguishes provider output-cap length stops from true context overflows", () => {
	const WINDOW = 1_048_576;
	const lengthEntry = (input: number, cacheRead: number, output: number) => [
		{ type: "message", id: "m1", message: { role: "assistant", stopReason: "length", usage: { input, cacheRead, output } } },
		{ type: "context_edit", id: "e1", targetId: "m1", replacement: null },
	];

	// 15% full, hit 64k provider output cap -> NOT a context overflow, must cancel compaction.
	assert.equal(isNonOverflowLengthCompaction("overflow", lengthEntry(15_000, 140_000, 65_536), WINDOW), true);
	// Same entry under threshold or manual compaction -> allow compaction.
	assert.equal(isNonOverflowLengthCompaction("threshold", lengthEntry(15_000, 140_000, 65_536), WINDOW), false);
	assert.equal(isNonOverflowLengthCompaction("manual", lengthEntry(15_000, 140_000, 65_536), WINDOW), false);
	// Output=0 length stop (silent context overflow) -> allow compaction.
	assert.equal(isNonOverflowLengthCompaction("overflow", lengthEntry(15_000, 140_000, 0), WINDOW), false);
	// Context actually >=75% full -> allow compaction.
	assert.equal(isNonOverflowLengthCompaction("overflow", lengthEntry(200_000, 600_000, 65_536), WINDOW), false);
	// Error overflow -> allow compaction.
	assert.equal(
		isNonOverflowLengthCompaction(
			"overflow",
			[{ type: "message", id: "m2", message: { role: "assistant", stopReason: "error", errorMessage: "context length exceeded", usage: { input: 50_000, cacheRead: 0, output: 0 } } }],
			WINDOW,
		),
		false,
	);
});

test("continuationPrompt produces a follow-up for length stops whether kept or omitted", () => {
	const thinkingOnly = { role: "assistant", stopReason: "length", content: [{ type: "thinking", thinking: "hmm..." }] };
	const partialText = { role: "assistant", stopReason: "length", content: [{ type: "text", text: "partial reply" }] };
	const withToolCall = { role: "assistant", stopReason: "length", content: [{ type: "toolCall", id: "c1", name: "bash", arguments: {} }] };

	assert.ok(continuationPrompt(thinkingOnly, { omitted: true }));
	const kept = continuationPrompt(partialText);
	const omitted = continuationPrompt(partialText, { omitted: true });
	assert.ok(kept && omitted && kept !== omitted);
	assert.equal(continuationPrompt(withToolCall, { omitted: true }), undefined);
});

