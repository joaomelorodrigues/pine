import assert from "node:assert/strict";
import { test } from "node:test";
import { EFFORT_SHORT, groupModels, groupPickerModels, resolveModelPick, resolveThinkingPick } from "../src/model-effort.ts";
import { REASONING } from "../src/text.ts";

test("groupModels groups by provider preserving order, filters by provider or model id, and falls back when unprefixed", () => {
	const models = [
		"anthropic/claude-opus-4-6",
		"openai-codex/gpt-5.4",
		"anthropic/claude-sonnet-4-6",
		"acp-antigravity-acp/default",
		"local-custom",
	];

	const all = groupModels(models, "");
	assert.deepEqual(
		all.map((g) => [g.provider, g.items.map((i) => i.label)]),
		[
			["anthropic", ["claude-opus-4-6", "claude-sonnet-4-6"]],
			["openai-codex", ["gpt-5.4"]],
			["acp-antigravity-acp", ["default"]],
			["Models", ["local-custom"]],
		],
	);

	// Filtering matches provider names and model names alike.
	const byProvider = groupModels(models, "codex");
	assert.deepEqual(byProvider.map((g) => g.items.map((i) => i.value)), [["openai-codex/gpt-5.4"]]);

	const byModel = groupModels(models, "sonnet");
	assert.deepEqual(byModel.map((g) => g.items.map((i) => i.value)), [["anthropic/claude-sonnet-4-6"]]);

	assert.deepEqual(groupModels(models, "does-not-exist"), []);
});

test("resolveModelPick skips no-op picks and clears overrides when choosing the agent default", () => {
	assert.deepEqual(resolveModelPick("anthropic/opus", "anthropic/opus", "anthropic/opus", false), { changed: false, next: null });
	assert.deepEqual(resolveModelPick("openai/gpt-5.4", "anthropic/opus", "anthropic/opus", false), { changed: true, next: "openai/gpt-5.4" });
	// Returning to the agent's default clears the conversation override instead of pinning it.
	assert.deepEqual(resolveModelPick("anthropic/opus", "openai/gpt-5.4", "anthropic/opus", true), { changed: true, next: null });
});

test("resolveThinkingPick skips empty/same values, clears overrides on agent default, and EFFORT_SHORT covers all levels", () => {
	assert.deepEqual(resolveThinkingPick(undefined, "high", "medium", true), { changed: false, next: null });
	assert.deepEqual(resolveThinkingPick("high", "high", "medium", true), { changed: false, next: null });
	assert.deepEqual(resolveThinkingPick("xhigh", "high", "medium", true), { changed: true, next: "xhigh" });
	assert.deepEqual(resolveThinkingPick("medium", "high", "medium", true), { changed: true, next: null });

	for (const level of REASONING) {
		assert.ok(EFFORT_SHORT[level], `missing short label for reasoning level "${level}"`);
	}
});

test("groupPickerModels hides signed-out and hidden providers by default, flags active hidden models, and reveals all when showAll is on", () => {
	const usable = ["anthropic/claude-opus-4-6", "openai-codex/gpt-5.4"];
	const allModels = [
		...usable,
		"openrouter/anthropic/claude-3.5-sonnet",
		"openrouter/google/gemini-2.5-pro",
		"openai/gpt-5",
	];
	const providers = [
		{ id: "anthropic", signedIn: true, hidden: false },
		{ id: "openai-codex", signedIn: true, hidden: false },
		{ id: "openrouter", signedIn: true, hidden: true },
		{ id: "openai", signedIn: false, hidden: false },
	];

	// Default view: only usable models.
	const defaultGroups = groupPickerModels({ models: usable, allModels, providers, showAll: false, current: "anthropic/claude-opus-4-6", query: "" });
	assert.deepEqual(defaultGroups.map((g) => [g.provider, g.status]), [
		["anthropic", "usable"],
		["openai-codex", "usable"],
	]);

	// Agent left on a hidden provider's model: keep it visible at the top and flagged as hidden.
	const flaggedHidden = groupPickerModels({
		models: usable,
		allModels,
		providers,
		showAll: false,
		current: "openrouter/anthropic/claude-3.5-sonnet",
		modelProblem: "openrouter/anthropic/claude-3.5-sonnet belongs to openrouter, which is hidden.",
		query: "",
	});
	assert.equal(flaggedHidden[0].provider, "openrouter");
	assert.equal(flaggedHidden[0].status, "hidden");
	assert.deepEqual(flaggedHidden[0].items.map((i) => [i.value, i.status]), [
		["openrouter/anthropic/claude-3.5-sonnet", "hidden"],
	]);

	// Even before providers metadata is loaded, modelProblem still flags the active model as hidden.
	const flaggedFromProblem = groupPickerModels({
		models: usable,
		showAll: false,
		current: "openrouter/anthropic/claude-3.5-sonnet",
		modelProblem: "openrouter/anthropic/claude-3.5-sonnet belongs to openrouter, which is hidden.",
		query: "",
	});
	assert.equal(flaggedFromProblem[0].status, "hidden");

	// Show all providers: usable first, then hidden, then signed-out.
	const browsed = groupPickerModels({ models: usable, allModels, providers, showAll: true, current: "anthropic/claude-opus-4-6", query: "" });
	assert.deepEqual(browsed.map((g) => [g.provider, g.status]), [
		["anthropic", "usable"],
		["openai-codex", "usable"],
		["openrouter", "hidden"],
		["openai", "signed-out"],
	]);

	// Search works across revealed providers.
	const searched = groupPickerModels({ models: usable, allModels, providers, showAll: true, query: "openrouter" });
	assert.deepEqual(searched.map((g) => g.provider), ["openrouter"]);
	assert.equal(searched[0].items.length, 2);
});

test("groupPickerModels says hidden, not signed out, of a hidden model of a signed-in provider", () => {
	const groups = groupPickerModels({
		models: ["anthropic/opus"],
		allModels: ["anthropic/opus", "anthropic/haiku"],
		providers: [{ id: "anthropic", signedIn: true, hidden: false }],
		hiddenModels: ["anthropic/haiku"],
		showAll: true,
		query: "",
	});
	assert.deepEqual(groups.flatMap((g) => g.items.map((i) => [i.value, i.status])), [["anthropic/opus", "usable"], ["anthropic/haiku", "hidden"]]);
});
