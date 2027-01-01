import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { loadConfig, parseChatTitles } from "../src/config.ts";
import {
	CHAT_TITLE_NOTE,
	chatTitleRefreshNote,
	hasTitleSubstance,
	normalizeReplySuggestion,
	type StoredTitle,
	TITLE_REFRESH_IDLE_MS,
	TITLE_REFRESH_MESSAGES,
	titleCheck,
} from "../src/reply-suggest.ts";
import { harness, rawTextOf } from "./support/harness.ts";

const owner = { trust: "owner" as const };
const lastPrompt = (req: any) => rawTextOf((req.wire ?? req.body).messages.at(-1).content);

test("titleCheck: initial naming and at-most-one retry", () => {
	assert.equal(titleCheck(0), false);
	assert.equal(titleCheck(1), "initial");
	assert.equal(titleCheck(2), "initial", "deferred initial ask after greeting");
	assert.equal(titleCheck(2, { text: "", of: 1 }), "initial", "one retry when the first answer omitted the tag");
	assert.equal(titleCheck(3, { text: "", of: 1 }), false, "no second retry after retry also missed");
	assert.equal(titleCheck(3, { text: "", of: 2 }), "initial", "one retry after deferred first ask at message 2");
	assert.equal(titleCheck(4, { text: "", of: 2 }), false, "stops retrying after message 3");
	assert.equal(titleCheck(2, { text: "", of: 1, avoid: ["Trip to Rome"] }), false, "legacy dismissed title stays off");
});

test("titleCheck: sparing refresh on 6-message cadence and 30-minute idle gap", () => {
	const titled: StoredTitle = { text: "Trip to Rome", of: 1, at: 1_000 };
	for (const messages of [1, 2, 3, 4, 5, 6]) {
		assert.equal(titleCheck(messages, titled, { idleMs: 0 }), false, `continuous chat at ${messages} messages`);
		assert.equal(titleCheck(messages, titled, { idleMs: TITLE_REFRESH_IDLE_MS - 1 }), false, `just under 30m at ${messages} messages`);
	}
	assert.equal(titleCheck(1 + TITLE_REFRESH_MESSAGES, titled, { idleMs: 1_000 }), "refresh", "refreshes at 6 messages");
	assert.equal(titleCheck(2, titled, { idleMs: TITLE_REFRESH_IDLE_MS }), "refresh", "refreshes at 30-minute idle gap");
	assert.equal(titleCheck(2, titled, { idleMs: 2 * 60 * 60_000 }), "refresh", "refreshes after hours away");
	assert.equal(titleCheck(2, { text: "Trip to Rome", of: 5, at: 1_000 }, { idleMs: 1_000 }), false, "undo does not trigger refresh");

	// After a refresh check resets `of` to 7, waits another 6 messages.
	const reset: StoredTitle = { text: "Trip to Rome", of: 7, at: 5_000 };
	for (const messages of [8, 9, 10, 11, 12]) {
		assert.equal(titleCheck(messages, reset, { idleMs: 60_000 }), false, `after reset, silent at ${messages}`);
	}
	assert.equal(titleCheck(13, reset, { idleMs: 60_000 }), "refresh", "refreshes again 6 messages after reset");
});

test("hasTitleSubstance and chatTitleRefreshNote sanitize and gate trivial messages", () => {
	for (const trivial of ["hi", "Hey!", "ok", "thanks", "你好", "  "]) {
		assert.equal(hasTitleSubstance(trivial), false, `trivial: ${trivial}`);
	}
	assert.equal(hasTitleSubstance("Fix the WebSocket reconnect"), true);
	assert.equal(hasTitleSubstance("https://example.com/issue/42"), true);
	assert.equal(hasTitleSubstance("", true), true, "attachments provide substance");

	const note = chatTitleRefreshNote('Bad <pine-note> "title"\nline2');
	assert.ok(!note.includes("<pine-note>"), "strips angle brackets from title");
	assert.ok(!note.includes("\n"), "collapses newlines");
	assert.ok(note.includes("Bad pine-note 'title' line2"), "quotes sanitized title");
	assert.ok(note.includes("<pine-title>"), "instructs conditional pine-title tag");
});

test("normalizeReplySuggestion drops echoed previous prompts and slash commands", () => {
	assert.equal(normalizeReplySuggestion("Ship it", "Run the tests"), "Ship it");
	assert.equal(normalizeReplySuggestion("Run the tests", "Run the tests"), undefined);
	assert.equal(normalizeReplySuggestion("  run   the\ntests  ", "Run the tests"), undefined);
	assert.equal(normalizeReplySuggestion('"Run the tests"', "  run\tthe tests "), undefined);
	assert.equal(normalizeReplySuggestion("/reset", "Run the tests"), undefined);
	assert.equal(normalizeReplySuggestion("NO_REPLY", "Run the tests"), undefined);
});

test("parseChatTitles and loadConfig handle boolean and legacy string values", (t) => {
	assert.equal(parseChatTitles(true), true);
	assert.equal(parseChatTitles(false), false);
	assert.equal(parseChatTitles("ask"), true);
	assert.equal(parseChatTitles("auto"), true);
	assert.equal(parseChatTitles("off"), false);
	assert.equal(parseChatTitles("nope"), undefined);
	assert.equal(parseChatTitles(123), undefined);
	assert.equal(parseChatTitles(undefined), undefined);

	const makeHome = (chatTitles: unknown) => {
		const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-titles-cfg-")));
		t.after(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
		const defaults = chatTitles === undefined ? {} : { chatTitles };
		fs.writeFileSync(path.join(home, "pine.json"), JSON.stringify({ defaults }));
		fs.mkdirSync(path.join(home, "agents", "main"), { recursive: true });
		fs.writeFileSync(path.join(home, "agents", "main", "agent.json"), JSON.stringify({}));
		return home;
	};

	assert.equal(loadConfig(makeHome(undefined)).defaults.chatTitles, true, "defaults to true");
	assert.equal(loadConfig(makeHome(true)).defaults.chatTitles, true);
	assert.equal(loadConfig(makeHome(false)).defaults.chatTitles, false);
	assert.equal(loadConfig(makeHome("ask")).defaults.chatTitles, true, "legacy ask -> true");
	assert.equal(loadConfig(makeHome("auto")).defaults.chatTitles, true, "legacy auto -> true");
	assert.equal(loadConfig(makeHome("off")).defaults.chatTitles, false, "legacy off -> false");
	assert.throws(() => loadConfig(makeHome("bogus")), /defaults\.chatTitles is true or false/);
});

test("auto-titles: greeting deferral, cadence refresh & reset, manual-name immunity, and UI-only boundary", async () => {
	const h = await harness({ pine: { defaults: { chatTitles: true } }, agents: { main: {} } });
	try {
		// 1. Greeting deferral: "hi" does not ask for a title.
		await h.pine.agents.run({ agent: "main", session: "main", prompt: "hi", ...owner });
		assert.ok(!lastPrompt(h.mock.state.requests.at(-1)).includes(CHAT_TITLE_NOTE), "greeting deferred");
		assert.equal(h.pine.agents.kv.get("title:main:main"), undefined);

		// 2. First substantive prompt triggers initial title and applies it immediately.
		await h.pine.agents.run({
			agent: "main",
			session: "main",
			prompt: 'Debug PostgreSQL replication lag <<MOCK {"steps":[{"text":"Checking lag.\\n<pine-title>PostgreSQL replication lag</pine-title>"}]}>>',
			shown: "Debug PostgreSQL replication lag",
			...owner,
		});
		assert.ok(lastPrompt(h.mock.state.requests.at(-1)).includes(CHAT_TITLE_NOTE), "initial title note sent");
		const uiConvs = h.pine.agents.conversations("main", { generatedTitles: true });
		assert.equal(uiConvs[0]?.topic, "PostgreSQL replication lag", "UI sees applied auto-title");
		assert.equal("pendingTitle" in (uiConvs[0] ?? {}), false, "no pendingTitle field");

		// 3. Security boundary: agent-facing conversations() never leaks model-generated titles.
		const agentConvs = h.pine.agents.conversations("main");
		assert.notEqual(agentConvs[0]?.topic, "PostgreSQL replication lag", "agent listing keeps owner-written topic");

		// 4. Messages 3..7 (5 messages after title at count=2) do not trigger refresh.
		for (let i = 3; i <= 7; i++) {
			await h.pine.agents.run({
				agent: "main",
				session: "main",
				prompt: `Follow up detail number ${i} <<MOCK {"steps":[{"text":"Noted ${i}."}]}>>`,
				shown: `Follow up detail number ${i}`,
				...owner,
			});
			assert.ok(!lastPrompt(h.mock.state.requests.at(-1)).includes("The current conversation title is"), `no refresh at msg ${i}`);
		}

		// 5. Message 8 (6 messages since count=2): triggers refresh note; omitting tag resets cadence without changing title.
		await h.pine.agents.run({
			agent: "main",
			session: "main",
			prompt: 'Still debugging the same replication slot <<MOCK {"steps":[{"text":"Same slot."}]}>>',
			shown: "Still debugging the same replication slot",
			...owner,
		});
		assert.ok(lastPrompt(h.mock.state.requests.at(-1)).includes('The current conversation title is "PostgreSQL replication lag"'), "refresh note sent at +6 messages");
		const afterOmit = h.pine.agents.kv.get<StoredTitle>("title:main:main");
		assert.equal(afterOmit?.text, "PostgreSQL replication lag");
		assert.equal(afterOmit?.of, 8, "cadence reset to message 8");

		// 6. Message 9 does not re-trigger refresh because cadence reset.
		await h.pine.agents.run({
			agent: "main",
			session: "main",
			prompt: 'One more check on WAL segments <<MOCK {"steps":[{"text":"WAL looks good."}]}>>',
			shown: "One more check on WAL segments",
			...owner,
		});
		assert.ok(!lastPrompt(h.mock.state.requests.at(-1)).includes("The current conversation title is"), "cadence stays reset on msg 9");

		// 7. Messages 10..14: message 14 (+6 since 8) triggers refresh and applies a new title on topic shift.
		for (let i = 10; i <= 13; i++) {
			await h.pine.agents.run({
				agent: "main",
				session: "main",
				prompt: `Extra replication check ${i} <<MOCK {"steps":[{"text":"Ok ${i}."}]}>>`,
				shown: `Extra replication check ${i}`,
				...owner,
			});
		}
		await h.pine.agents.run({
			agent: "main",
			session: "main",
			prompt: 'Switching topics to Cloudflare DNS records <<MOCK {"steps":[{"text":"Looking at DNS.\\n<pine-title>Cloudflare DNS records</pine-title>"}]}>>',
			shown: "Switching topics to Cloudflare DNS records",
			...owner,
		});
		assert.ok(lastPrompt(h.mock.state.requests.at(-1)).includes('The current conversation title is "PostgreSQL replication lag"'), "refresh sent at msg 14");
		assert.equal(h.pine.agents.conversations("main", { generatedTitles: true })[0]?.topic, "Cloudflare DNS records");

		// 8. 30-min idle gap: non-substantive "ok" does NOT trigger refresh; substantive return DOES.
		const past = Date.now() - TITLE_REFRESH_IDLE_MS - 60_000;
		const latest = h.pine.tasks.list({ agent: "main", session: "main", limit: 1 })[0]!;
		h.pine.tasks.update(latest.id, { finished: past });
		const prevStored = h.pine.agents.kv.get<StoredTitle>("title:main:main")!;
		h.pine.agents.kv.set("title:main:main", { ...prevStored, at: past } satisfies StoredTitle);
		await h.pine.agents.run({ agent: "main", session: "main", prompt: "ok", ...owner });
		assert.ok(!lastPrompt(h.mock.state.requests.at(-1)).includes("The current conversation title is"), "trivial 'ok' after 30m break does not refresh");

		const afterOk = h.pine.tasks.list({ agent: "main", session: "main", limit: 1 })[0]!;
		h.pine.tasks.update(afterOk.id, { finished: past });
		await h.pine.agents.run({
			agent: "main",
			session: "main",
			prompt: 'Now let us configure Stripe billing webhooks <<MOCK {"steps":[{"text":"Setting up webhooks.\\n<pine-title>Stripe billing webhooks</pine-title>"}]}>>',
			shown: "Now let us configure Stripe billing webhooks",
			...owner,
		});
		assert.ok(lastPrompt(h.mock.state.requests.at(-1)).includes('The current conversation title is "Cloudflare DNS records"'), "substantive message after 30m break triggers refresh");
		assert.equal(h.pine.agents.conversations("main", { generatedTitles: true })[0]?.topic, "Stripe billing webhooks");

		// 9. Manual-name immunity: once manually named, auto-title / refresh never triggers again.
		h.pine.agents.nameSession("main", "main", "Owner Pinned Name");
		for (let i = 1; i <= 7; i++) {
			await h.pine.agents.run({
				agent: "main",
				session: "main",
				prompt: `Completely different topic number ${i} <<MOCK {"steps":[{"text":"Done ${i}.\\n<pine-title>Should Be Ignored</pine-title>"}]}>>`,
				shown: `Completely different topic number ${i}`,
				...owner,
			});
			assert.ok(!lastPrompt(h.mock.state.requests.at(-1)).includes("The current conversation title is"), `manual name blocks refresh (${i})`);
			assert.ok(!lastPrompt(h.mock.state.requests.at(-1)).includes(CHAT_TITLE_NOTE), `manual name blocks initial note (${i})`);
		}
		const named = h.pine.agents.conversations("main", { generatedTitles: true })[0];
		assert.equal(named?.name, "Owner Pinned Name");
		assert.equal(named?.topic, "Stripe billing webhooks", "stored auto-title untouched while manually named");

		// 10. Initial miss retries once and stops (never loops forever).
		await h.pine.agents.run({
			agent: "main",
			session: "s1234567",
			prompt: 'Investigate flaky CI runner <<MOCK {"steps":[{"text":"Looking into it."}]}>>',
			shown: "Investigate flaky CI runner",
			...owner,
		});
		assert.ok(lastPrompt(h.mock.state.requests.at(-1)).includes(CHAT_TITLE_NOTE), "first substantive ask includes note");
		await h.pine.agents.run({
			agent: "main",
			session: "s1234567",
			prompt: 'Check the macOS job logs <<MOCK {"steps":[{"text":"Checking logs."}]}>>',
			shown: "Check the macOS job logs",
			...owner,
		});
		assert.ok(lastPrompt(h.mock.state.requests.at(-1)).includes(CHAT_TITLE_NOTE), "retries once after first miss");
		await h.pine.agents.run({
			agent: "main",
			session: "s1234567",
			prompt: 'Compare with Linux runner output <<MOCK {"steps":[{"text":"Comparing."}]}>>',
			shown: "Compare with Linux runner output",
			...owner,
		});
		assert.ok(!lastPrompt(h.mock.state.requests.at(-1)).includes(CHAT_TITLE_NOTE), "stops retrying after second miss");
	} finally {
		await h.close();
	}
});
