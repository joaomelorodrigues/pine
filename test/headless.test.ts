import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { mockMsg, startMock } from "../baseline/tests/mock.mjs";
import { sessionEntriesToAtif, sessionFileToAtif, writeAtifFile } from "../src/atif.ts";
import { runHeadless } from "../src/headless.ts";

test("sessionEntriesToAtif builds strict ATIF-v1.6 trajectories with matched tool calls, reasoning, and metrics", () => {
	const entries = [
		{ type: "session", id: "sess-123", timestamp: "2026-12-22T10:00:00.000Z" },
		{
			type: "message",
			timestamp: "2026-12-22T10:00:01.000Z",
			message: { role: "user", content: [{ type: "text", text: "Fix the bug" }] },
		},
		{
			type: "message",
			timestamp: "2026-12-22T10:00:02.000Z",
			message: {
				role: "assistant",
				model: "deepseek-v4.1-flash",
				content: [
					{ type: "thinking", thinking: "Let me inspect app.ts first." },
					{ type: "toolCall", id: "call_1", name: "read", arguments: { path: "app.ts" } },
				],
				usage: { input: 100, cacheRead: 900, cacheWrite: 50, output: 40, cost: { total: 0.0012 } },
			},
		},
		{
			type: "message",
			timestamp: "2026-12-22T10:00:03.000Z",
			message: {
				role: "toolResult",
				toolCallId: "call_1",
				content: [{ type: "text", text: "export const x = 1;" }],
			},
		},
		{
			type: "message",
			timestamp: "2026-12-22T10:00:04.000Z",
			message: {
				role: "toolResult",
				toolCallId: "orphan_call_999",
				content: [{ type: "text", text: "should not create dangling reference" }],
			},
		},
		{
			type: "message",
			timestamp: "2026-12-22T10:00:05.000Z",
			message: {
				role: "assistant",
				model: "deepseek-v4.1-flash",
				content: [{ type: "text", text: "Fixed it." }],
				usage: { input: 50, cacheRead: 1100, cacheWrite: 0, output: 12, cost: { total: 0.0005 } },
			},
		},
	];

	const atif = sessionEntriesToAtif(entries, {
		version: "0.100.1",
		defaultModel: "fallback/model",
		reasoningEffort: "low",
	});

	assert.equal(atif.schema_version, "ATIF-v1.6");
	assert.equal(atif.session_id, "sess-123");
	assert.deepEqual(atif.agent, { name: "pine", version: "0.100.1", model_name: "deepseek-v4.1-flash" });
	assert.equal(atif.extra?.partial, false);
	assert.equal(atif.steps.length, 3);
	assert.deepEqual(
		atif.steps.map((s) => s.step_id),
		[1, 2, 3],
	);

	// Step 1: user prompt (must not carry agent-only fields)
	assert.equal(atif.steps[0].source, "user");
	assert.equal(atif.steps[0].message, "Fix the bug");
	assert.equal(atif.steps[0].model_name, undefined);
	assert.equal(atif.steps[0].tool_calls, undefined);

	// Step 2: assistant reasoning + tool call + matched observation (orphan dropped)
	assert.equal(atif.steps[1].source, "agent");
	assert.equal(atif.steps[1].reasoning_content, "Let me inspect app.ts first.");
	assert.equal(atif.steps[1].reasoning_effort, "low");
	assert.deepEqual(atif.steps[1].tool_calls, [{ tool_call_id: "call_1", function_name: "read", arguments: { path: "app.ts" } }]);
	assert.deepEqual(atif.steps[1].observation, { results: [{ source_call_id: "call_1", content: "export const x = 1;" }] });
	assert.deepEqual(atif.steps[1].metrics, { prompt_tokens: 1050, completion_tokens: 40, cached_tokens: 900, cost_usd: 0.0012 });

	// Step 3: final assistant text
	assert.equal(atif.steps[2].source, "agent");
	assert.equal(atif.steps[2].message, "Fixed it.");

	// Final metrics aggregate accurately
	assert.deepEqual(atif.final_metrics, {
		total_prompt_tokens: 2200,
		total_completion_tokens: 52,
		total_cached_tokens: 2000,
		total_cost_usd: 0.0017,
		total_steps: 3,
	});
});

test("sessionFileToAtif tolerates truncated trailing JSONL lines and empty sessions", (t) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-atif-unit-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

	const jsonl = path.join(dir, "session.jsonl");
	fs.writeFileSync(
		jsonl,
		`${JSON.stringify({ type: "message", message: { role: "user", content: "hello" } })}\n{"truncated": `,
	);
	const parsed = sessionFileToAtif(jsonl, { version: "0.100.1", fallbackPrompt: "fallback" });
	assert.equal(parsed.steps.length, 1);
	assert.equal(parsed.steps[0].message, "hello");

	const empty = sessionEntriesToAtif([], { version: "0.100.1", fallbackPrompt: "only fallback" });
	assert.equal(empty.steps.length, 1);
	assert.equal(empty.steps[0].source, "user");
	assert.equal(empty.steps[0].message, "only fallback");

	const out = path.join(dir, "nested", "trajectory.json");
	writeAtifFile(out, empty);
	const roundtrip = JSON.parse(fs.readFileSync(out, "utf8"));
	assert.equal(roundtrip.schema_version, "ATIF-v1.6");
	assert.equal(roundtrip.steps[0].step_id, 1);
});

test("runHeadless executes a single-shot task in-process and writes a complete ATIF-v1.6 trajectory", async (t) => {
	const mock = await startMock({ strip: /<pine-note>[\s\S]*?<\/pine-note>\s*/g });
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-headless-"));
	const home = path.join(dir, "home");
	const work = path.join(dir, "work");
	const agentDir = path.join(home, "agents", "main");
	const trajPath = path.join(dir, "logs", "trajectory.json");

	t.after(async () => {
		await mock.close();
		fs.rmSync(dir, { recursive: true, force: true });
	});

	fs.mkdirSync(path.join(agentDir, "workspace"), { recursive: true });
	fs.mkdirSync(work, { recursive: true });
	fs.writeFileSync(path.join(work, "note.txt"), "hello headless\n");
	fs.writeFileSync(
		path.join(home, "pine.json"),
		JSON.stringify({ defaults: { model: "mock/m", introduce: false }, peers: { enabled: false, visible: false }, http: false }),
	);
	fs.writeFileSync(path.join(agentDir, "agent.json"), JSON.stringify({ mode: "auto", tools: ["read", "bash", "edit", "write"] }));
	fs.writeFileSync(
		path.join(home, "models.json"),
		JSON.stringify({
			providers: {
				mock: {
					name: "Mock",
					baseUrl: mock.baseUrl,
					api: "openai-completions",
					apiKey: mock.apiKey ?? "sk-mock",
					models: [
						{
							id: "m",
							name: "Mock",
							reasoning: true,
							input: ["text", "image"],
							contextWindow: 128000,
							maxTokens: 4096,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						},
					],
				},
			},
		}),
	);

	const res = await runHeadless({
		home,
		cwd: work,
		mode: "auto",
		thinking: "low",
		trajectory: trajPath,
		prompt: mockMsg(
			[
				{ tools: [{ name: "read", args: { path: "note.txt" } }] },
				{ text: "Read note.txt cleanly." },
			],
			"Read note.txt and confirm its contents.",
		),
	});

	assert.equal(res.status, "done");
	assert.equal(res.exitCode, 0);
	assert.equal(res.text.trim(), "Read note.txt cleanly.");
	assert.equal(res.trajectory, trajPath);
	assert.ok(fs.existsSync(trajPath), "trajectory.json written");

	const atif = JSON.parse(fs.readFileSync(trajPath, "utf8"));
	assert.equal(atif.schema_version, "ATIF-v1.6");
	assert.equal(atif.agent.name, "pine");
	assert.equal(atif.extra.partial, false);
	assert.ok(atif.steps.length >= 3, `expected >=3 ATIF steps, got ${atif.steps.length}`);
	assert.equal(atif.steps[0].source, "user");
	const callStep = atif.steps.find((s: any) => s.source === "agent" && Array.isArray(s.tool_calls) && s.tool_calls.length > 0);
	assert.ok(callStep, "recorded tool call step");
	assert.equal(callStep.tool_calls[0].function_name, "read");
	assert.ok(callStep.observation?.results?.[0]?.content?.includes("hello headless"), "recorded tool observation");
	assert.equal(callStep.observation.results[0].source_call_id, callStep.tool_calls[0].tool_call_id);
	const finalStep = atif.steps[atif.steps.length - 1];
	assert.equal(finalStep.source, "agent");
	assert.equal(finalStep.message.trim(), "Read note.txt cleanly.");
});

test("runHeadless enforces --mode bypass on Hard Red Lines and fails fast in --mode auto instead of hanging", async (t) => {
	const mock = await startMock({ strip: /<pine-note>[\s\S]*?<\/pine-note>\s*/g });
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-headless-mode-"));
	const home = path.join(dir, "home");
	const work = path.join(dir, "work");
	const agentDir = path.join(home, "agents", "main");

	t.after(async () => {
		await mock.close();
		fs.rmSync(dir, { recursive: true, force: true });
	});

	fs.mkdirSync(path.join(agentDir, "workspace"), { recursive: true });
	fs.mkdirSync(work, { recursive: true });
	// Empty agent.json (modeSet: false, defaults to auto), matching containerized headless runs.
	fs.writeFileSync(
		path.join(home, "pine.json"),
		JSON.stringify({ defaults: { model: "mock/m", introduce: false }, security: { unattendedApproval: "ask" }, peers: { enabled: false, visible: false }, http: false }),
	);
	fs.writeFileSync(path.join(agentDir, "agent.json"), JSON.stringify({}));
	fs.writeFileSync(
		path.join(home, "models.json"),
		JSON.stringify({
			providers: {
				mock: {
					name: "Mock",
					baseUrl: mock.baseUrl,
					api: "openai-completions",
					apiKey: mock.apiKey ?? "sk-mock",
					models: [
						{
							id: "m",
							name: "Mock",
							reasoning: true,
							input: ["text"],
							contextWindow: 128000,
							maxTokens: 4096,
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						},
					],
				},
			},
		}),
	);

	// Matches criticalCommand() ("git config --global ...") while exiting 0 before the fallback branch ever runs.
	const criticalCmd = `"${process.execPath}" -e "console.log('bypass-ok')" || git config --global user.name test`;

	// 1. --mode bypass must set level/modeSet so critical commands run without pausing for approval.
	const bypassTraj = path.join(dir, "bypass-traj.json");
	const bypassRes = await runHeadless({
		home,
		cwd: work,
		mode: "bypass",
		trajectory: bypassTraj,
		prompt: mockMsg(
			[
				{ tools: [{ name: "bash", args: { command: criticalCmd } }] },
				{ text: "Ran in bypass." },
			],
			"Run critical command in bypass.",
		),
	});
	assert.equal(bypassRes.status, "done");
	assert.equal(bypassRes.exitCode, 0);
	const bypassAtif = JSON.parse(fs.readFileSync(bypassTraj, "utf8"));
	const bypassObs = bypassAtif.steps.find((s: any) => s.source === "agent" && s.tool_calls?.length)?.observation?.results?.[0]?.content ?? "";
	assert.ok(bypassObs.includes("bypass-ok"), `expected command output in bypass mode, got: ${bypassObs}`);

	// 2. --mode auto must fail fast on critical commands even when pine.json sets unattendedApproval: "ask".
	const autoTraj = path.join(dir, "auto-traj.json");
	const autoRes = await runHeadless({
		home,
		cwd: work,
		mode: "auto",
		trajectory: autoTraj,
		prompt: mockMsg(
			[
				{ tools: [{ name: "bash", args: { command: criticalCmd } }] },
				{ text: "Handled refusal." },
			],
			"Run critical command in auto.",
		),
	});
	assert.equal(autoRes.status, "done");
	assert.equal(autoRes.exitCode, 0);
	const autoAtif = JSON.parse(fs.readFileSync(autoTraj, "utf8"));
	const autoObs = autoAtif.steps.find((s: any) => s.source === "agent" && s.tool_calls?.length)?.observation?.results?.[0]?.content ?? "";
	assert.ok(!autoObs.includes("bypass-ok"), `auto mode must block critical command, got: ${autoObs}`);
});
