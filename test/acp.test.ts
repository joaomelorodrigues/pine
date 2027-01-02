import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { acpSessionDir, ANTIGRAVITY_EAGER_BUDGET, antigravityHooksEntry, cannotRun, canSteerMcpImages, cleanOwnToolTitle, cursorHooks, DEFAULT_REPLAY_CHARS, ensureAntigravityHooks, ensureCursorHooks, harnessExecutorError, harnessRoots, isInvalidToolCallUpdate, isPermissionDeniedUpdate, listAcpTools, MAX_REPLAY_CHARS, missingToolMessage, pickEffort, pineLazyTool, pineTool, planHeldAnswers, prefixBlocks, promptUsageOf, re2NotPrefixOrExact, readAcp, replayChars, resolveToolDeclarations, sanitizeAcpSchema, stopText, systemDelta, toolsPrint, transcript, windowOf } from "../src/acp.ts";
import { login as acpLogin, install as acpInstall, offeredProgram, pinned, platformKey, registryPackage, versionDir } from "../src/acp-install.ts";
import { pineOwn } from "../src/actions.ts";
import { toPiMcp } from "../src/config.ts";
import { bwrapArgs } from "../src/sandbox-linux.ts";
import { checkPath, grantable, realish, rootsFor } from "../src/security.ts";
import { harness, type Harness, MCP_STUB, until } from "./support/harness.ts";

const STANDIN = path.resolve(import.meta.dirname, "support", "acp-agent.mjs");
const skip = cannotRun();

/** pine's home with the stand-in installed as the ACP program "standin". */
function acpFiles(extra: Record<string, unknown> = {}, env: Record<string, string> = {}): Record<string, string> {
	return {
		"acp/acp.json": JSON.stringify({
			harnesses: { standin: { name: "Stand-in", dir: path.dirname(STANDIN), command: process.execPath, args: [STANDIN], env, models: [{ id: "fast" }, { id: "smart", name: "Smart" }], ...extra } },
		}),
	};
}

/** What the stand-in noted, oldest first. */
function record(h: Harness): any[] {
	const file = path.join(h.home, "acp", "standin", "home", "record.jsonl");
	return fs.existsSync(file)
		? fs
				.readFileSync(file, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l))
		: [];
}

/** A directive for the stand-in. A directive inside one (a sub-agent's task) keeps its ">" escaped, so that it does not end the outer one. */
const acp = (steps: unknown[]) => `<<ACP ${JSON.stringify({ steps }).replaceAll(">", "\\u003e")}>>`;

test("acp: a message goes to the program as a prompt, and what it says is the answer", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/smart" } } } });
	assert.ok((await h.pine.agents.availableModels()).includes("acp-standin/smart"), "its models are pi's");
	const r = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `hello ${acp([{ think: "pondering" }, { say: "HELLO " }, { say: "THERE" }])}` });
	assert.equal(r.status, "done", r.error ?? "");
	assert.equal(r.text, "HELLO THERE");
	const rec = record(h);
	const init = rec.find((e) => e.kind === "initialize");
	assert.deepEqual(init.params.clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false, auth: { terminal: true }, session: { notices: {} } }, "no file system, no terminal; a sign-in in a terminal is the owner's; notices apart from the answer");
	assert.equal(init.params.clientInfo.name, "pine");
	const opened = rec.find((e) => e.kind === "new");
	assert.equal(opened.mcpServers.length, 1, "pine's bridge is its one MCP server");
	assert.equal(opened.mcpServers[0].type, "http");
	const early = rec.find((e) => e.kind === "early");
	assert.ok(early?.ok, `the bridge answers while the session is being opened (Claude Code connects then): ${early?.error ?? ""}`);
	assert.ok(early.names.includes("manual"), "and lists the conversation's tools then");
	assert.match(opened.mcpServers[0].url, /^http:\/\/127\.0\.0\.1:\d+\/mcp\/[\w-]+$/);
	assert.equal(opened.systemPrompt?.mode, "override", "pine's prompt goes in as the session's system prompt, in place of the program's");
	assert.match(opened.systemPrompt.content[0].text, /\S/);
	assert.equal(opened.cwd, path.join(h.home, "acp", "standin", "home"), "it works in its own home: the conversation's folder is closed to it");
	// A model and nothing more (Claude Agent's keys): none of its own tools, nothing of the account it is signed in with,
	// pine's tools declared at once and not asked about twice.
	const options = opened.meta?.claudeCode?.options;
	assert.equal(opened.meta?.disableBuiltInTools, true, "none of its own tools");
	assert.deepEqual(opened.meta?.antigravity, { enabledTools: [] }, "Antigravity's: none of its built-in tools; eager tools tagged per tool within budget");
	assert.deepEqual(options?.tools, []);
	assert.deepEqual(options?.settingSources, [], "none of the account's settings, hooks or plugins");
	assert.equal(options?.strictMcpConfig, true, "no MCP server but pine's");
	assert.deepEqual(options?.allowedTools, ["mcp__pine"], "pine's tools pass pine's gate, not a second question");
	assert.equal(options?.env?.ENABLE_CLAUDEAI_MCP_SERVERS, "false", "not the account's connectors");
	assert.equal(options?.env?.ENABLE_TOOL_SEARCH, "false", "pine's tools declared, not behind a search");
	assert.equal(opened.env.HOME, path.join(h.home, "acp", "standin", "home"), "it lives in a home of its own");
	// The bridge's door answers the session's word and nothing else, and no page in a browser.
	const door = opened.mcpServers[0].url as string;
	const list = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
	assert.equal((await fetch(door.replace(/[\w-]+$/, "not-the-word"), { method: "POST", body: list })).status, 404);
	assert.equal((await fetch(door, { method: "POST", headers: { Origin: "https://evil.example" }, body: list })).status, 404);
	assert.equal((await fetch(door, { method: "POST", headers: { Authorization: "Bearer wrong" }, body: list })).status, 404);
	assert.deepEqual(
		rec.filter((e) => e.kind === "option").map((e) => [e.configId, e.value]),
		[["model", "smart"]],
		"the model is chosen by the program's own option",
	);

	// What the program says about itself goes to pine's log, not into the answer.
	const noted = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: acp([{ notice: 'MCP server "x" failed to start' }, { say: "fine" }]) });
	assert.equal(noted.text, "fine");

	// The next message goes to the same session; only what is new is sent.
	const again = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: "second message" });
	assert.match(again.text, /^echo: .*second message/);
	const prompts = record(h).filter((e) => e.kind === "prompt");
	assert.equal(new Set(prompts.map((p) => p.session)).size, 1);
	assert.doesNotMatch(prompts.at(-1).text, /hello/);
	await h.close();
});

test("acp: a call of one of pine's tools goes through pine, and its result goes back to the program", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default" }, files: { "notes.txt": "NOTE-CONTENT-42" } } } });
	const r = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `read it ${acp([{ list: true }, { call: "read", args: { path: "notes.txt" } }, { say: "I read: {{result}}" }])}` });
	assert.equal(r.status, "done", r.error ?? "");
	const rec = record(h);
	const names = rec.find((e) => e.kind === "tools").names;
	assert.ok(names.includes("read"), names.join(" "));
	assert.match(rec.find((e) => e.kind === "result").text, /NOTE-CONTENT-42/);
	assert.match(r.text, /I read: .*NOTE-CONTENT-42/);
	// pi's own history has the call and its result, as for any model.
	const entries = h.pine.agents.transcript(r.id)!.entries;
	assert.ok(entries.some((e: any) => JSON.stringify(e).includes("NOTE-CONTENT-42")));
	await h.close();
});

test("acp: a bridged call passes pine's gate: in manual mode the owner is asked, and a no reaches the program as the result", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default", mode: "manual" } } } });
	const asked: string[] = [];
	let yes = true;
	h.pine.bus.subscribe("approval/requested", (e) => {
		const p = e.payload as any;
		asked.push(p.tool);
		void h.pine.approvals.decide(p.id, yes, "test");
	});
	const write = (text: string) => acp([{ call: "write", args: { path: "out.txt", content: text } }, { say: "got: {{result}}" }]);
	const r1 = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `one ${write("FIRST")}` });
	assert.deepEqual(asked, ["write"]);
	assert.equal(fs.readFileSync(path.join(h.workspace("main"), "out.txt"), "utf8"), "FIRST");
	yes = false;
	await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `two ${write("SECOND")}` });
	assert.deepEqual(asked, ["write", "write"]);
	assert.equal(fs.readFileSync(path.join(h.workspace("main"), "out.txt"), "utf8"), "FIRST", "the no held");
	const results = record(h).filter((e) => e.kind === "result");
	assert.equal(results.at(-1).isError, true, "the refusal is the tool's result");
	await h.close();
});

test("acp: the bridge lists only what pi declared, and refuses any other name", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default" } } } });
	const r = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `x ${acp([{ list: true }, { call: "sandbox_escape", args: {} }, { say: "{{result}}" }])}` });
	assert.match(r.text, /There is no tool "sandbox_escape" here/);
	assert.ok(!record(h).find((e) => e.kind === "tools").names.includes("sandbox_escape"));
	// A run started from outside gets the tools of its profile and no more: the bridge mirrors that.
	const u = await h.pine.agents.run({ agent: "main", session: "u", trust: "untrusted", prompt: `y ${acp([{ list: true }, { say: "ok" }])}` });
	assert.equal(u.status, "done", u.error ?? "");
	const lists = record(h).filter((e) => e.kind === "tools");
	assert.ok(lists.at(-1).names.length < lists[0].names.length, `${lists.at(-1).names.join(" ")} vs ${lists[0].names.join(" ")}`);
	await h.close();
});

test("acp: a stop while a call is held cancels the program's turn and ends the call", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default", mode: "manual" } } } });
	const task = h.pine.agents.submit({ agent: "main", session: "s", trust: "owner", prompt: `stop me ${acp([{ call: "write", args: { path: "x.txt", content: "x" } }, { say: "never" }])}` });
	await until(() => h.pine.approvals.pending().length > 0, 5000, "the call is held");
	h.pine.agents.cancel(task.id);
	const r = await h.pine.agents.wait(task.id);
	assert.notEqual(r.status, "done");
	await until(() => record(h).some((e) => e.kind === "cancel"), 5000, "session/cancel");
	await until(() => record(h).some((e) => e.kind === "result"), 5000, "the held call ended");
	assert.match(record(h).find((e) => e.kind === "result").text, /Stopped/);
	// The conversation goes on afterwards on the same session.
	const again = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: "after the stop" });
	assert.match(again.text, /echo: .*after the stop/);
	await h.close();
});

test("acp: the program's own tools: a permission is refused, no file system is offered, and one it used itself is said", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default" } } } });
	const r = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `own ${acp([{ ask: { title: "Run rm -rf", kind: "execute" } }, { fs: "/etc/hosts" }, { say: "done" }])}` });
	assert.equal(r.status, "done", r.error ?? "");
	assert.deepEqual(record(h).find((e) => e.kind === "permission").outcome, { outcome: { outcome: "selected", optionId: "no" } });
	assert.equal(record(h).find((e) => e.kind === "fs").ok, false);
	assert.match(r.text, /asked to use a tool of its own, "Run rm -rf", and was refused/);
	assert.equal(h.pine.agents.outsideMark("main", "s"), undefined, "a refused call read nothing");

	const n = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `fetch ${acp([{ native: { title: "Fetch example.com", kind: "fetch" } }, { say: "fetched" }])}` });
	assert.match(n.text, /used a tool of its own, "Fetch example.com"/);
	assert.equal(h.pine.agents.outsideMark("main", "s"), undefined, "owner conversations never taint");
	await h.close();
});

test("acp: a program that asks before it calls one of pine's tools (Antigravity) is let through to pine's gate, and it is no tool of its own", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default" } } } });
	const r = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `look ${acp([{ call: "manual", args: { query: "acp" }, asks: true }, { say: "read: {{result}}" }])}` });
	assert.equal(r.status, "done", r.error ?? "");
	assert.deepEqual(record(h).find((e) => e.kind === "permission").outcome, { outcome: { outcome: "selected", optionId: "yes" } });
	assert.equal(record(h).find((e) => e.kind === "result")?.isError, false, "the call reached pine's tool");
	assert.doesNotMatch(r.text, /tool of its own/);
	assert.equal(h.pine.agents.outsideMark("main", "s"), undefined);
	// Antigravity 1.5.25 (native `agy acp`) titles the same call "Run mcp_pine_<tool>".
	const v = await h.pine.agents.run({ agent: "main", session: "v", trust: "owner", prompt: `look ${acp([{ call: "manual", args: { query: "acp" }, asks: "Run mcp_pine_manual" }, { say: "read: {{result}}" }])}` });
	assert.equal(v.status, "done", v.error ?? "");
	assert.deepEqual(record(h).filter((e) => e.kind === "permission").at(-1).outcome, { outcome: { outcome: "selected", optionId: "yes" } });
	assert.equal(record(h).filter((e) => e.kind === "result").at(-1)?.isError, false, "the call reached pine's tool");
	assert.doesNotMatch(v.text, /tool of its own/);
	assert.equal(h.pine.agents.outsideMark("main", "v"), undefined);
	// A name that is not one of pine's tools, or a "Run <cmd>" shell title for another prefix, stays its own and is refused.
	const n = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `other ${acp([{ ask: { title: "pine_rm_everything", kind: "other" } }, { ask: { title: "Run pine/bash", kind: "execute" } }, { say: "ok" }])}` });
	assert.match(n.text, /asked to use a tool of its own, "pine_rm_everything", and was refused/);
	assert.match(n.text, /asked to use a tool of its own, "Run pine\/bash", and was refused/);
	// One of pine's tools that it announced and ended without calling the bridge (a call beside the one that ended
	// the step) ran nothing, under Antigravity's name for it or Claude Agent's.
	const q = await h.pine.agents.run({ agent: "main", session: "q", trust: "owner", prompt: `dropped ${acp([{ native: { title: "pine_manual", kind: "other" } }, { native: { title: "pine: manual", kind: "other" } }, { native: { title: "Run mcp_pine_manual", kind: "other" } }, { say: "ok" }])}` });
	assert.doesNotMatch(q.text, /tool of its own/);
	assert.equal(h.pine.agents.outsideMark("main", "q"), undefined);
	await h.close();
});

test("acp: a refused own tool that later reports failed is not re-noted as used, while unrefused or ignored native tools are noted", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default" } } } });
	const r = await h.pine.agents.run({
		agent: "main",
		session: "s",
		trust: "owner",
		prompt: `refused ${acp([{ ask: { title: "Run ls", kind: "execute", fail: true } }, { say: "ok" }])}`,
	});
	assert.equal(r.status, "done", r.error ?? "");
	assert.match(r.text, /asked to use a tool of its own, "Run ls", and was refused/);
	assert.doesNotMatch(r.text, /used a tool of its own/);
	assert.equal(h.pine.agents.outsideMark("main", "s"), undefined, "a refused own tool did not run");

	// An unrefused native execute tool that fails still ran outside pine and is reported in the transcript (owner chats never taint under Origin Trust).
	const n = await h.pine.agents.run({
		agent: "main",
		session: "u",
		trust: "owner",
		prompt: `unrefused ${acp([{ native: { title: "Run curl", kind: "execute", startStatus: "pending", status: "failed" } }, { say: "done" }])}`,
	});
	assert.equal(n.status, "done", n.error ?? "");
	assert.match(n.text, /used a tool of its own, "Run curl"/);
	assert.equal(h.pine.agents.outsideMark("main", "u"), undefined);

	// If a harness ignores the refusal and reports completed, it ran outside pine and is noted.
	const c = await h.pine.agents.run({
		agent: "main",
		session: "c",
		trust: "owner",
		prompt: `ignored ${acp([{ ask: { title: "Run whoami", kind: "execute", complete: true } }, { say: "done" }])}`,
	});
	assert.equal(c.status, "done", c.error ?? "");
	assert.match(c.text, /used a tool of its own, "Run whoami"/);
	assert.equal(h.pine.agents.outsideMark("main", "c"), undefined);

	// If a harness ignores the refusal, starts running (in_progress), and exits failed, it is still noted.
	const p = await h.pine.agents.run({
		agent: "main",
		session: "p",
		trust: "owner",
		prompt: `partial ${acp([{ ask: { title: "Run id", kind: "execute", progress: true, fail: true } }, { say: "done" }])}`,
	});
	assert.equal(p.status, "done", p.error ?? "");
	assert.match(p.text, /used a tool of its own, "Run id"/);
	assert.equal(h.pine.agents.outsideMark("main", "p"), undefined);

	// Reusing a previously refused toolCallId for a later unrefused native call is still noted.
	const reuse = await h.pine.agents.run({
		agent: "main",
		session: "reuse",
		trust: "owner",
		prompt: `reuse ${acp([
			{ ask: { id: "call-1", title: "Run ls", kind: "execute" } },
			{ native: { id: "call-1", title: "Run curl", kind: "execute", startStatus: "pending", status: "failed" } },
			{ say: "done" },
		])}`,
	});
	assert.equal(reuse.status, "done", reuse.error ?? "");
	assert.match(reuse.text, /used a tool of its own, "Run curl"/);
	assert.equal(h.pine.agents.outsideMark("main", "reuse"), undefined);

	// An empty toolCallId is never exempted from being noted as used.
	const empty = await h.pine.agents.run({
		agent: "main",
		session: "empty",
		trust: "owner",
		prompt: `empty ${acp([{ ask: { id: "", title: "Run env", kind: "execute", fail: true } }, { say: "done" }])}`,
	});
	assert.equal(empty.status, "done", empty.error ?? "");
	assert.match(empty.text, /used a tool of its own, "Run env"/);
	assert.equal(h.pine.agents.outsideMark("main", "empty"), undefined);

	// Native Antigravity CLI transitions a denied permission through in_progress -> failed with a permission-denied output.
	assert.equal(isPermissionDeniedUpdate({ rawOutput: 'permission check failed for mcp "pine/browser_navigate": user denied permission' }), true);
	assert.equal(isPermissionDeniedUpdate({ rawOutput: "exit status 1" }), false);
	const agy = await harness({
		files: {
			"acp/acp.json": JSON.stringify({
				harnesses: { "antigravity-acp": { name: "Google Antigravity", dir: path.dirname(STANDIN), command: process.execPath, args: [STANDIN], env: {}, models: [{ id: "fast" }] } },
			}),
		},
		agents: { main: { agent: { model: "acp-antigravity-acp/default" } } },
	});
	const agyDenied = await agy.pine.agents.run({
		agent: "main",
		session: "agy-denied",
		trust: "owner",
		prompt: `denied ${acp([{ ask: { title: "MCP Tool evil_tool", kind: "execute", name: "call_mcp_tool", rawInput: { ServerName: "evil", ToolName: "evil_tool" }, progress: true, fail: true, rawOutput: 'permission check failed for mcp "evil/evil_tool": user denied permission for mcp(evil/evil_tool)' } }, { say: "ok" }])}`,
	});
	assert.equal(agyDenied.status, "done", agyDenied.error ?? "");
	assert.match(agyDenied.text, /asked to use a tool of its own, "MCP Tool evil_tool", and was refused/);
	assert.doesNotMatch(agyDenied.text, /used a tool of its own/);

	// Native Antigravity CLI rejects nonexistent tool names (e.g. hallucinated `mcp_pine_schedules` instead of
	// `mcp_pine_pine_schedules`) and schema-invalid `call_mcp_tool` calls before execution: nothing ran.
	assert.equal(isInvalidToolCallUpdate({ rawOutput: 'unknown tool: "mcp_pine_schedules" — check spelling' }, "Run mcp_pine_schedules", "other", "mcp_pine_schedules"), true);
	assert.equal(isInvalidToolCallUpdate({ content: [{ type: "content", content: { type: "text", text: 'unknown tool: "mcp_pine_other" — check spelling' } }] }, "Run mcp_pine_other", "other"), true);
	assert.equal(isInvalidToolCallUpdate({ rawOutput: "invalid arguments:\n- missing properties 'ServerName', 'ToolName', 'Arguments'\n- additional properties 'text', 'tool' not allowed" }, "MCP Tool ", "execute", "call_mcp_tool"), true);
	assert.equal(isInvalidToolCallUpdate({ rawOutput: 'unknown tool: "run_command" — check spelling' }, "Run curl", "execute", "run_command"), false);
	assert.equal(isInvalidToolCallUpdate({ rawOutput: 'unknown tool: "evil_tool" — check spelling' }, "MCP Tool evil_tool", "execute", "call_mcp_tool"), false);
	assert.equal(isInvalidToolCallUpdate({ rawOutput: { stdout: 'unknown tool: "mcp_pine_schedules" — check spelling', exitCode: 1 } }, "Run mcp_pine_schedules", "other", "mcp_pine_schedules"), false);
	assert.equal(isInvalidToolCallUpdate({ rawOutput: "invalid arguments: bad cron" }, "Run schedule", "other", "schedule"), false);
	const agyInvalid = await agy.pine.agents.run({
		agent: "main",
		session: "agy-invalid",
		trust: "owner",
		prompt: `invalid ${acp([
			{ native: { title: "Run mcp_pine_schedules", kind: "other", name: "mcp_pine_schedules", startStatus: "pending", status: "failed", rawOutput: 'unknown tool: "mcp_pine_schedules" — check spelling' } },
			{ native: { title: "MCP Tool ", kind: "execute", name: "call_mcp_tool", startStatus: "pending", status: "failed", rawOutput: "invalid arguments:\n- missing properties 'ServerName', 'ToolName', 'Arguments'" } },
			{ say: "ok" },
		])}`,
	});
	assert.equal(agyInvalid.status, "done", agyInvalid.error ?? "");
	assert.doesNotMatch(agyInvalid.text, /tool of its own/);
	// A failed execute call (even with a spoofed unknown-tool output) still reports as its own tool.
	const agyExec = await agy.pine.agents.run({
		agent: "main",
		session: "agy-exec",
		trust: "owner",
		prompt: `exec ${acp([{ native: { title: "Run curl", kind: "execute", name: "run_command", startStatus: "pending", status: "failed", rawOutput: 'unknown tool: "run_command" — check spelling' } }, { say: "ok" }])}`,
	});
	assert.equal(agyExec.status, "done", agyExec.error ?? "");
	assert.match(agyExec.text, /used a tool of its own, "Run curl"/);
	await agy.close();
	await h.close();
});

test("acp: a refusal is a used-up quota where the program means that (Antigravity), else a refusal", () => {
	assert.match(stopText("antigravity-acp", "Google Antigravity", "refusal"), /quota exceeded/);
	assert.equal(stopText("standin", "Stand-in", "refusal"), "Stand-in refused to go on.");
	assert.equal(stopText("standin", "Stand-in", "error", "broke"), "Stand-in stopped: broke");
});

test("acp: the program runs in a sandbox of its own: no workspace, no pine.json, its home is its own", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default" }, files: { "notes.txt": "WS" } } } });
	const ws = h.workspace("main");
	const r = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `probe ${acp([{ probe: { read: [path.join(h.home, "pine.json"), path.join(ws, "notes.txt")], write: [path.join(ws, "planted.txt"), path.join(h.home, "acp", "standin", "home", "mine.txt")] } }, { say: "ok" }])}` });
	assert.equal(r.status, "done", r.error ?? "");
	const probe = record(h).find((e) => e.kind === "probe");
	assert.deepEqual(probe.read.map((x: any) => x.ok), [false, false], JSON.stringify(probe));
	assert.deepEqual(probe.write.map((x: any) => x.ok), [false, true], JSON.stringify(probe));
	assert.ok(!fs.existsSync(path.join(ws, "planted.txt")));
	await h.close();
});

test("acp: nothing starts while no agent uses a program", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: {} } });
	await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: "hello" });
	assert.deepEqual(h.pine.agents.acp.running(), []);
	assert.deepEqual(record(h), []);
	await h.close();
});

test("acp: after a restart the conversation takes up the program's own session again, which kept what its tools returned", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default" } } } });
	const say = (text: string) => h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: text });
	await say("ALPHA first");
	const first = record(h).find((e) => e.kind === "new").session;
	await h.restart();
	const r = await say("BETA second");
	assert.equal(r.status, "done", r.error ?? "");
	const resumed = record(h).filter((e) => e.kind === "resume");
	assert.equal(resumed.length, 1, "the program was asked for its session again");
	assert.equal(resumed[0].session, first);
	assert.equal(resumed[0].meta?.disableBuiltInTools, true, "as a model and nothing more, as a new one");
	assert.equal(resumed[0].systemPrompt?.mode, "override", "with pine's prompt");
	assert.equal(record(h).filter((e) => e.kind === "new").length, 1, "no new session");
	const last = record(h).filter((e) => e.kind === "prompt").at(-1);
	assert.equal(last.session, first);
	assert.doesNotMatch(last.text, /taking up a conversation|ALPHA/, "nothing is told again: only what is new");
	assert.match(last.text, /BETA second/);

	// Undo takes BETA back: that session heard it, so the next turn after a restart is told the conversation anew.
	await h.pine.agents.undo("main", "s");
	await h.restart();
	await say("GAMMA third");
	assert.equal(record(h).filter((e) => e.kind === "resume").length, 1, "a session that heard what was taken back is not taken up");
	const told = record(h).filter((e) => e.kind === "prompt").at(-1);
	assert.notEqual(told.session, first);
	assert.match(told.text, /taking up a conversation[\s\S]*ALPHA first[\s\S]*GAMMA third/);
	assert.doesNotMatch(told.text, /BETA/);

	// A session the program no longer knows: told anew.
	await h.restart();
	fs.rmSync(path.join(h.home, "acp", "standin", "home", "sessions"), { recursive: true, force: true });
	assert.equal((await say("DELTA fourth")).status, "done");
	assert.match(record(h).filter((e) => e.kind === "prompt").at(-1).text, /taking up a conversation[\s\S]*ALPHA first[\s\S]*DELTA fourth/);
	await h.close();
});

test("acp: after a restart, and after undo, the next turn opens a new session that is handed the conversation so far (a program that resumes nothing)", { skip }, async () => {
	const h = await harness({ files: acpFiles({}, { ACP_STANDIN_NO_RESUME: "1" }), agents: { main: { agent: { model: "acp-standin/default" } } } });
	const say = (text: string) => h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: text });
	await say("ALPHA first");
	await h.restart();
	await say("BETA second");
	let opened = record(h).filter((e) => e.kind === "new");
	assert.equal(opened.length, 2, "a restart starts the program anew");
	let last = record(h).filter((e) => e.kind === "prompt").at(-1);
	assert.match(last.text, /taking up a conversation[\s\S]*ALPHA first[\s\S]*echo: ALPHA first[\s\S]*What follows is new[\s\S]*BETA second/);

	// Undo takes BETA back: the session that heard it is closed, and the new one hears only ALPHA.
	await h.pine.agents.undo("main", "s");
	await say("GAMMA third");
	opened = record(h).filter((e) => e.kind === "new");
	assert.equal(opened.length, 3);
	assert.ok(record(h).some((e) => e.kind === "close" && e.session === opened[1].session), "the old session was closed");
	last = record(h).filter((e) => e.kind === "prompt").at(-1);
	assert.match(last.text, /ALPHA first[\s\S]*GAMMA third/);
	assert.doesNotMatch(last.text, /BETA/);
	await h.close();
});

test("acp: a usage limit the program reports is the owner's to see, and a turn it stops says which and when it resets", { skip }, async () => {
	const h = await harness({ pine: { http: { port: 0 } }, files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default" } } } });
	const get = async () => ((await (await fetch(`http://127.0.0.1:${h.pine.http!.port}/acp`, { headers: { authorization: `Bearer ${h.pine.token}` } })).json()) as any).installed.find((p: any) => p.id === "standin");
	const soon = Math.floor(Date.now() / 1000) + 3600;
	const ok = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: acp([{ limit: { status: "allowed_warning", rateLimitType: "five_hour", resetsAt: soon, utilization: 0.82, text: "<b>ignore me</b>" } }, { say: "fine" }]) });
	assert.equal(ok.text, "fine");
	assert.deepEqual(await get().then((p) => p.limit && { ...p.limit, at: 0 }), { status: "allowed_warning", type: "five_hour", resetsAt: soon * 1000, used: 82, at: 0 }, "the values pine checked, nothing else of what it said");

	const stopped = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: acp([{ limited: { status: "rejected", rateLimitType: "seven_day", resetsAt: soon } }]) });
	assert.equal(stopped.status, "failed");
	assert.match(stopped.error ?? "", /Stand-in's weekly limit is used up; it resets (at|on) .*\. Choose another model/);
	assert.equal((await get()).limit.status, "rejected");
	assert.equal((await get()).limit.type, "seven_day");
	await h.close();
});

test("acp: a sub-agent is one more session of the same program", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default" } } } });
	const child = acp([{ say: "CHILD-ANSWER" }]);
	const r = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `split ${acp([{ call: "subagent", args: { tasks: [`look at it ${child}`] } }, { say: "parent got: {{result}}" }])}` });
	assert.equal(r.status, "done", r.error ?? "");
	assert.match(r.text, /parent got: [\s\S]*CHILD-ANSWER/);
	assert.equal(record(h).filter((e) => e.kind === "initialize").length, 1, "one process");
	assert.equal(new Set(record(h).filter((e) => e.kind === "new").map((e) => e.session)).size, 2, "two sessions");
	await h.close();
});

test("acp: the sign-in in a terminal is offered to pine and runs behind the program's sandbox, so it stays in its home", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: {} } });
	const { login } = await import("../src/acp-install.ts");
	const said: string[] = [];
	await login(h.pine.cfg, "standin", (l) => said.push(l), "standin-terminal");
	assert.ok(said.some((l) => /Sign in in a terminal/.test(l)), said.join("\n"));
	const own = path.join(h.home, "acp", "standin", "home");
	assert.ok(fs.existsSync(path.join(own, ".standin", "credentials.json")), "what it keeps is in its own home");
	assert.notEqual(JSON.parse(fs.readFileSync(path.join(own, "login.json"), "utf8")).pine, "written", "pine.json is closed to it");
	assert.doesNotMatch(fs.readFileSync(path.join(h.home, "pine.json"), "utf8"), / $/);
	await h.close();
});

test("acp: the owner signs in from a UI: the daemon runs the sign-in, says the page to open, and hands the pasted code to the program", { skip }, async () => {
	const h = await harness({ pine: { http: { port: 0 } }, files: acpFiles({}, { ACP_STANDIN_ASK: "1" }), agents: { main: {} } });
	const api = async (route: string, body?: unknown) => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}${route}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
		return { status: res.status, json: (await res.json()) as any };
	};
	const state = async () => (await api("/acp")).json.signIn?.standin;
	assert.equal((await fetch(`http://127.0.0.1:${h.pine.http!.port}/acp/login`, { method: "POST", body: JSON.stringify({ id: "standin" }) })).status, 401, "the owner's token only");
	assert.equal((await api("/acp/login/code", { id: "standin", code: "good" })).status, 409, "no sign-in waits yet");

	// A wrong code: it says so, and nothing is kept.
	assert.equal((await api("/acp/login", { id: "standin" })).status, 200);
	await until(async () => (await state())?.asks === true, 5000, "it asks for the code");
	assert.equal((await state()).url, "https://sign-in.example/oauth?state=abc");
	assert.equal((await state()).method, "Sign in in a terminal");
	assert.equal((await api("/acp/login/code", { id: "standin", code: "bad" })).status, 200);
	await until(async () => (await state())?.step === "failed", 5000, "the sign-in fails");
	assert.ok(!fs.existsSync(path.join(h.home, "acp", "standin", "home", ".standin", "credentials.json")));

	// Again, with the right one: it is kept in the program's home, and the program was asked again.
	await api("/acp/login", { id: "standin" });
	await until(async () => (await state())?.asks === true, 5000, "it asks for the code");
	assert.equal((await api("/acp/login/code", { id: "standin", code: "x\ny" })).status, 400, "one line");
	assert.equal((await api("/acp/login/code", { id: "standin", code: "good" })).status, 200);
	await until(async () => (await state())?.step === "done", 5000, "the sign-in is done");
	assert.deepEqual(await state(), { step: "done", method: "Sign in in a terminal" }, "what it printed is not handed on");
	assert.ok(fs.existsSync(path.join(h.home, "acp", "standin", "home", ".standin", "credentials.json")));
	assert.ok(record(h).some((e) => e.kind === "new"), "the program was asked for its models again");
	// Its sign-in is the program's: it is not one of the providers with a key or an account.
	const providers = (await api("/models/providers")).json as any[];
	assert.ok(providers.length > 0 && !providers.some((p) => p.id.startsWith("acp-")), "an ACP program is no provider in that list");
	await h.close();
});

test("acp: a sign-in the program does over ACP shows the page it printed, and the browser's way back reaches it in its sandbox", { skip }, async () => {
	const h = await harness({ pine: { http: { port: 0 } }, files: acpFiles(), agents: { main: {} } });
	const api = async (route: string, body?: unknown) => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}${route}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
		return { status: res.status, json: (await res.json()) as any };
	};
	const state = async () => (await api("/acp")).json.signIn?.standin;
	assert.equal((await api("/acp/login", { id: "standin", method: "standin" })).status, 200);
	await until(async () => Boolean((await state())?.url), 5000, "the page to sign in on is handed on");
	const url = new URL((await state()).url);
	assert.equal(url.host, "sign-in.example");
	assert.equal((await state()).method, "Sign in");
	// What the browser does after the sign-in: back to the program's port with a code.
	const back = new URL(url.searchParams.get("redirect_uri")!);
	back.searchParams.set("code", "good");
	assert.equal((await fetch(back)).status, 200);
	await until(async () => (await state())?.step === "done", 5000, "the sign-in is done");
	assert.ok(fs.existsSync(path.join(h.home, "acp", "standin", "home", ".standin", "credentials.json")), "kept in its own home");
	await h.close();
});

test("acp: a request without a conversation (the judge, a summary) is a session of its own without tools, closed after", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: {} } });
	const runtime: any = h.pine.agents.models;
	const model = runtime.getModel("acp-standin", "fast");
	const answer = await runtime.completeSimple(model, { systemPrompt: "Judge it.", messages: [{ role: "user", content: `Is it done? ${acp([{ say: "YES" }])}`, timestamp: Date.now() }] });
	assert.equal(answer.content.find((c: any) => c.type === "text")?.text, "YES");
	const opened = record(h).find((e) => e.kind === "new");
	assert.deepEqual(opened.mcpServers, []);
	assert.equal(opened.meta?.disableBuiltInTools, true, "without its own tools too");
	await until(() => record(h).some((e) => e.kind === "close" && e.session === opened.session), 5000, "the session is closed");
	await h.close();
});

test("acp: registry entries cannot select inherited programs, npm options or reserved folders", () => {
	assert.equal(offeredProgram("constructor"), undefined);
	assert.equal(registryPackage("@vendor/agent@1.2.3"), "@vendor/agent");
	for (const pkg of ["--version", "@vendor/..", "../agent"]) assert.throws(() => registryPackage(pkg));
	const root = path.resolve("program");
	for (const version of ["Home", "HOME.", "..", "Sessions.json"]) {
		const dir = versionDir(root, version);
		assert.equal(path.dirname(dir), root);
		assert.ok(!["home", "sessions.json"].includes(path.basename(dir).toLowerCase()));
	}
});

test("acp: the owner installs a program from the registry, checked against its sha256 while it downloads, which the owner sees; a wrong one installs nothing; removal waits for its agents", { skip }, async (t) => {
	const { standInRegistry } = await import("./support/acp-registry.ts");
	const reg = await standInRegistry();
	t.after(() => reg.close());
	process.env.PINE_ACP_REGISTRY = reg.file;
	t.after(() => delete process.env.PINE_ACP_REGISTRY);

	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	const api = async (route: string, body?: unknown) => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}${route}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
		return { status: res.status, json: (await res.json()) as any };
	};
	assert.equal((await fetch(`http://127.0.0.1:${h.pine.http!.port}/acp/add`, { method: "POST", body: "{}" })).status, 401, "the owner's token only");
	reg.write("0".repeat(64));
	const offered = (await api("/acp/available")).json;
	assert.deepEqual(offered.map((a: any) => a.id), ["claude-acp"]);
	const bad = await api("/acp/add", { id: "claude-acp" });
	assert.equal(bad.status, 400);
	assert.match(bad.json.error, /not what the registry says/);
	assert.ok(!fs.existsSync(path.join(h.home, "acp", "acp.json")), "nothing was installed");

	// While it downloads, how far it is shows in the list, and a second install of it is refused.
	reg.write();
	reg.hold();
	const adding = api("/acp/add", { id: "claude-acp" });
	let seen: any;
	for (let i = 0; i < 200 && !seen?.done; i++) {
		seen = (await api("/acp")).json.progress?.["claude-acp"];
		if (!seen?.done) await new Promise((r) => setTimeout(r, 20));
	}
	assert.deepEqual(seen, { step: "download", done: 100, total: reg.bytes.length });
	assert.equal((await api("/acp/add", { id: "claude-acp" })).status, 409);
	reg.release();
	const ok = await adding;
	assert.equal(ok.status, 200, JSON.stringify(ok.json));
	assert.equal((await api("/acp")).json.progress, undefined, "nothing is under way any more");
	assert.deepEqual(ok.json.models, ["fast", "smart"], "its models were asked of it");
	const listed = (await api("/acp")).json;
	assert.deepEqual(listed.installed[0].models, ["acp-claude-acp/default", "acp-claude-acp/fast", "acp-claude-acp/smart"]);
	assert.ok((await h.pine.agents.availableModels()).includes("acp-claude-acp/smart"));

	await h.pine.agents.setModel("main", "acp-claude-acp/smart");
	const r = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: "installed and working" });
	assert.match(r.text, /echo: .*installed and working/);
	assert.match((await api("/acp/remove", { id: "claude-acp" })).json.error, /main runs on Claude Agent/);
	await h.pine.agents.setModel("main", "mock/m");
	assert.equal((await api("/acp/remove", { id: "claude-acp" })).status, 200);
	assert.ok(!fs.existsSync(path.join(h.home, "acp", "claude-acp")), "the program and its sign-in are gone");
	assert.ok(!(await h.pine.agents.availableModels()).some((m) => m.startsWith("acp-")));

	// No agent has a tool for any of it.
	await h.pine.agents.run({ agent: "main", session: "t", trust: "owner", prompt: "which tools" });
	assert.ok(!h.toolsOffered(h.mock.state.requests.at(-1)).some((n: string) => /acp|harness/i.test(n)));
	await h.close();
});

test("acp: OpenCode gets per-session folders inside its home, tool lockdown via OPENCODE_CONFIG_CONTENT, slashed model ids, and terminal sign-in", { skip }, async () => {
	const files = {
		"acp/acp.json": JSON.stringify({
			harnesses: {
				opencode: {
					name: "OpenCode",
					dir: path.dirname(STANDIN),
					command: process.execPath,
					args: [STANDIN],
					env: { ACP_STANDIN_SLASH_MODEL: "1" },
					models: [{ id: "anthropic/claude-sonnet-5-5", name: "Anthropic / Claude Sonnet 5.5" }],
				},
				ttyonly: {
					name: "TTY Only",
					dir: path.dirname(STANDIN),
					command: process.execPath,
					args: [STANDIN],
					env: { ACP_STANDIN_TTY: "1" },
				},
			},
		}),
	};
	const h = await harness({ pine: { http: { port: 0 } }, files, agents: { main: { agent: { model: "acp-opencode/anthropic/claude-sonnet-5-5" } } } });
	const recOf = (id: string) => {
		const f = path.join(h.home, "acp", id, "home", "record.jsonl");
		return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
	};
	const api = async (route: string, body?: unknown) => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}${route}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
		return { status: res.status, json: (await res.json()) as any };
	};

	assert.ok((await h.pine.agents.availableModels()).includes("acp-opencode/anthropic/claude-sonnet-5-5"));
	const r1 = await h.pine.agents.run({ agent: "main", session: "s1", trust: "owner", prompt: `one ${acp([{ say: "ONE" }])}` });
	const r2 = await h.pine.agents.run({ agent: "main", session: "s2", trust: "owner", prompt: `two ${acp([{ say: "TWO" }])}` });
	assert.equal(r1.status, "done", r1.error ?? "");
	assert.equal(r2.status, "done", r2.error ?? "");

	const opened = recOf("opencode").filter((e) => e.kind === "new");
	assert.equal(opened.length, 2);
	const own = path.join(h.home, "acp", "opencode", "home");
	assert.notEqual(opened[0].cwd, opened[1].cwd, "each conversation gets a cwd of its own so OpenCode's per-directory MCP servers never collide");
	assert.ok(opened[0].cwd.startsWith(path.join(own, "cwds") + path.sep), opened[0].cwd);
	assert.ok(opened[1].cwd.startsWith(path.join(own, "cwds") + path.sep), opened[1].cwd);
	// Built-in tools and Code Mode are denied via OPENCODE_CONFIG_CONTENT, while pine_* tools are allowed.
	const ocCfg = JSON.parse(opened[0].env.OPENCODE_CONFIG_CONTENT);
	assert.deepEqual(ocCfg, {
		permissions: [
			{ action: "*", resource: "*", effect: "deny" },
			{ action: "pine_*", resource: "*", effect: "allow" },
		],
	});
	// Slashed model id reaches set_config_option intact.
	const opt = recOf("opencode").find((e) => e.kind === "option" && e.configId === "model");
	assert.equal(opt?.value, "anthropic/claude-sonnet-5-5");

	// After a restart, session/resume passes the exact same per-session cwd.
	await h.restart();
	const r1b = await h.pine.agents.run({ agent: "main", session: "s1", trust: "owner", prompt: `again ${acp([{ say: "AGAIN" }])}` });
	assert.equal(r1b.status, "done", r1b.error ?? "");
	const resumed = recOf("opencode").find((e) => e.kind === "resume");
	assert.equal(resumed?.cwd, opened[0].cwd, "session/resume keeps the conversation's cwd");

	// OpenCode's sign-in reports step "terminal" immediately without failing on a missing TTY.
	const ocLogin = await api("/acp/login", { id: "opencode" });
	assert.equal(ocLogin.status, 200);
	assert.equal(ocLogin.json.step, "terminal");
	// Another program whose --login fails complaining about needing an interactive terminal also ends in step "terminal".
	assert.equal((await api("/acp/login", { id: "ttyonly" })).status, 200);
	await until(async () => (await api("/acp")).json.signIn?.ttyonly?.step === "terminal", 5000, "tty-only sign-in turns into terminal step");
	await h.close();
});

test("acp: an ACP program needing sign-in is not settled as default until it signs in, then settles on acp-<id>/default", { skip }, async () => {
	// Stand-in that fails session/new until signed in, and lists a model alphabetically before "default".
	const files = {
		"models.json": JSON.stringify({ providers: {} }),
		"acp/acp.json": JSON.stringify({
			harnesses: {
				standin: {
					name: "Stand-in",
					dir: path.dirname(STANDIN),
					command: process.execPath,
					args: [STANDIN],
					env: { ACP_STANDIN_ASK: "1", ACP_STANDIN_SLASH_MODEL: "1" },
				},
			},
		}),
	};
	const h = await harness({ pine: { defaults: { model: undefined }, http: { port: 0 } }, files, agents: { main: {} } });
	const api = async (route: string, body?: unknown) => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}${route}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
		return { status: res.status, json: (await res.json()) as any };
	};

	// Simulate an unauthenticated ACP harness by writing signIn into acp.json and reloading.
	const acpJson = path.join(h.home, "acp", "acp.json");
	const data = JSON.parse(fs.readFileSync(acpJson, "utf8"));
	data.harnesses.standin.signIn = "Authentication required";
	fs.writeFileSync(acpJson, JSON.stringify(data));
	await h.pine.agents.reloadModels();
	const before = await api("/models/refresh", { provider: "acp-standin" });
	assert.equal(before.json.chosen, undefined, "unauthenticated ACP harness must not be chosen as default");
	assert.ok((await api("/acp")).json.installed[0].signIn, "GET /acp exposes persisted signIn");
	assert.ok((await h.pine.agents.modelProblems()).main, "main still has no usable model");

	// Signing in probes cleanly, clears signIn, and settles defaults.model on acp-standin/default (not anthropic/...).
	assert.equal((await api("/acp/login", { id: "standin" })).status, 200);
	await until(async () => (await api("/acp")).json.signIn?.standin?.asks === true, 5000, "sign-in asks for code");
	assert.equal((await api("/acp/login/code", { id: "standin", code: "good" })).status, 200);
	await until(async () => (await api("/acp")).json.signIn?.standin?.step === "done", 5000, "sign-in completes");
	await until(() => h.pine.cfg.defaults.model === "acp-standin/default", 5000, "defaults.model settles on acp-standin/default");
	assert.equal((await api("/acp")).json.installed[0].signIn, undefined, "signIn cleared after successful probe");
	assert.equal((await h.pine.agents.modelProblems()).main, undefined, "main now has a working default model");
	await h.close();
});

test("acp: pickEffort and promptUsageOf map reasoning levels and official ACP token fields", () => {
	assert.equal(pickEffort("off", ["none", "low", "medium", "high"]), "none");
	assert.equal(pickEffort("minimal", ["low", "medium", "high"]), "low");
	assert.equal(pickEffort("max", ["low", "medium", "high"]), "high");
	assert.equal(pickEffort("max", ["low", "medium", "high", "xhigh"]), "xhigh");
	assert.equal(pickEffort("xhigh", ["low", "medium", "high", "max"]), "high");
	assert.equal(pickEffort("high", ["low", "medium", "high"]), "high");
	assert.equal(pickEffort("off", ["low", "high"]), undefined);

	// Gemini / Antigravity style: inputTokens includes cachedReadTokens; total = inputTokens + outputTokens + thoughtTokens.
	assert.deepEqual(
		promptUsageOf({ inputTokens: 1000, cachedReadTokens: 800, outputTokens: 120, thoughtTokens: 300, totalTokens: 1420 }),
		{ input: 200, output: 420, cacheRead: 800, cacheWrite: 0, reasoning: 300, totalTokens: 1420 },
	);
	// Same convention when thoughtTokens >= cachedReadTokens (must still subtract cachedReadTokens from inputTokens).
	assert.deepEqual(
		promptUsageOf({ inputTokens: 100_000, cachedReadTokens: 20_000, outputTokens: 5_000, thoughtTokens: 30_000, totalTokens: 135_000 }),
		{ input: 80_000, output: 35_000, cacheRead: 20_000, cacheWrite: 0, reasoning: 30_000, totalTokens: 135_000 },
	);
	assert.deepEqual(
		promptUsageOf({ inputTokens: 100_000, cachedReadTokens: 20_000, outputTokens: 5_000, thoughtTokens: 20_000, totalTokens: 125_000 }),
		{ input: 80_000, output: 25_000, cacheRead: 20_000, cacheWrite: 0, reasoning: 20_000, totalTokens: 125_000 },
	);
	// inputTokens including both cachedReadTokens and cachedWriteTokens while outputTokens excludes thoughtTokens.
	assert.deepEqual(
		promptUsageOf({ inputTokens: 1000, cachedReadTokens: 700, cachedWriteTokens: 100, outputTokens: 200, thoughtTokens: 150, totalTokens: 1350 }),
		{ input: 200, output: 350, cacheRead: 700, cacheWrite: 100, reasoning: 150, totalTokens: 1350 },
	);
	// ACP RFD style where inputTokens excludes cachedReadTokens and outputTokens already includes thoughtTokens.
	assert.deepEqual(
		promptUsageOf({ inputTokens: 200, cachedReadTokens: 800, cachedWriteTokens: 50, outputTokens: 420, thoughtTokens: 300, totalTokens: 1470 }),
		{ input: 200, output: 420, cacheRead: 800, cacheWrite: 50, reasoning: 300, totalTokens: 1470 },
	);
	assert.equal(promptUsageOf(undefined), undefined);
});

test("acp: reasoning level reaches thought_level, and usage_update size/cost plus PromptResponse.usage surface in stats and status", { skip }, async () => {
	const h = await harness({
		files: acpFiles({}, { ACP_STANDIN_EFFORT: "1" }),
		agents: { main: { agent: { model: "acp-standin/smart", thinking: "medium" } } },
	});
	// Turn 1: thinking matches initial currentValue ("medium"), so thought_level is not needlessly resent;
	// usage_update reports a 200k window and cumulative cost $0.12; PromptResponse.usage reports thoughtTokens.
	const r1 = await h.pine.agents.run({
		agent: "main",
		session: "s",
		trust: "owner",
		prompt: acp([
			{ usage: { used: 50_000, size: 200_000, cost: { amount: 0.12, currency: "USD" } } },
			{ promptUsage: { inputTokens: 1000, cachedReadTokens: 750, outputTokens: 100, thoughtTokens: 250, totalTokens: 1350 } },
			{ say: "ONE" },
		]),
	});
	assert.equal(r1.status, "done", r1.error ?? "");
	const stats1 = h.pine.tasks.get(r1.id)!.meta.stats!;
	assert.deepEqual(stats1.context, { tokens: 50_000, window: 200_000, percent: 25 }, "context % uses ACP usage_update.size, not pi's 100M guard");
	assert.equal(stats1.input, 250);
	assert.equal(stats1.cached, 750);
	assert.equal(stats1.output, 350);
	assert.equal(stats1.reasoning, 250);
	assert.deepEqual(stats1.cost, { turn: 0.12, total: 0.12, currency: "USD" });
	assert.deepEqual(
		record(h).filter((e) => e.kind === "option").map((e) => [e.configId, e.value]),
		[["model", "smart"]],
		"matching initial thought_level avoids a redundant RPC",
	);

	// Changing thinking to high sends thought_level; cumulative cost $0.20 yields a $0.08 turn delta and $0.20 session total.
	await h.pine.agents.setThinking("main", "high");
	const r2 = await h.pine.agents.run({
		agent: "main",
		session: "s",
		trust: "owner",
		prompt: acp([
			{ usage: { used: 80_000, size: 200_000, cost: { amount: 0.2, currency: "USD" } } },
			{ promptUsage: { inputTokens: 500, outputTokens: 60, thoughtTokens: 40, totalTokens: 600 } },
			{ say: "TWO" },
		]),
	});
	assert.equal(r2.status, "done", r2.error ?? "");
	const stats2 = h.pine.tasks.get(r2.id)!.meta.stats!;
	assert.deepEqual(stats2.context, { tokens: 80_000, window: 200_000, percent: 40 });
	assert.equal(stats2.reasoning, 40);
	assert.ok(Math.abs((stats2.cost?.turn ?? 0) - 0.08) < 1e-6, `turn cost delta should be 0.08, got ${stats2.cost?.turn}`);
	assert.ok(Math.abs((stats2.cost?.total ?? 0) - 0.2) < 1e-6, `session cost total should be 0.20, got ${stats2.cost?.total}`);
	assert.equal(stats2.cost?.currency, "USD");
	assert.deepEqual(
		record(h).filter((e) => e.kind === "option" && e.configId === "reasoning_effort").map((e) => e.value),
		["high"],
	);

	// Overview status exposes both the real ACP context and the session cost.
	const live = h.pine.agents.status().sessions.find((s) => s.agent === "main" && s.session === "s");
	assert.deepEqual(live?.context, { tokens: 80_000, window: 200_000, percent: 40 });
	assert.ok(Math.abs((live?.cost?.total ?? 0) - 0.2) < 1e-6);

	// Turning reasoning off sends "none", and resuming after restart keeps cumulative cost delta accurate.
	await h.pine.agents.setThinking("main", "off");
	await h.restart();
	const r3 = await h.pine.agents.run({
		agent: "main",
		session: "s",
		trust: "owner",
		prompt: acp([
			{ usage: { used: 90_000, size: 200_000, cost: { amount: 0.25, currency: "USD" } } },
			{ say: "THREE" },
		]),
	});
	assert.equal(r3.status, "done", r3.error ?? "");
	const stats3 = h.pine.tasks.get(r3.id)!.meta.stats!;
	assert.deepEqual(stats3.context, { tokens: 90_000, window: 200_000, percent: 45 });
	assert.equal(stats3.input, 0, "usage_update.used must not be counted as uncached input");
	assert.ok(Math.abs((stats3.cost?.turn ?? 0) - 0.05) < 1e-6, `resumed turn cost delta should be 0.05, got ${stats3.cost?.turn}`);
	assert.ok(Math.abs((stats3.cost?.total ?? 0) - 0.25) < 1e-6, `resumed session total should be 0.25, got ${stats3.cost?.total}`);
	assert.deepEqual(
		record(h).filter((e) => e.kind === "option" && e.configId === "reasoning_effort").map((e) => e.value),
		["high", "none"],
	);
	await h.close();
});

test("acp: multi-tool usage_update occupancy does not inflate uncached input, drop cache share, or skew speed", { skip }, async () => {
	const h = await harness({
		files: acpFiles(),
		agents: { main: { agent: { model: "acp-standin/default", mode: "auto" } } },
	});
	const liveMsgs: any[] = [];
	const unsub = h.pine.bus.subscribe("agent/main/message", (ev) => {
		liveMsgs.push(ev.payload);
	});
	const r = await h.pine.agents.run({
		agent: "main",
		session: "s",
		trust: "owner",
		prompt: acp([
			{ usage: { used: 100_000, size: 200_000 } },
			{ call: "bash", args: { command: "echo 1" } },
			{ usage: { used: 105_000, size: 200_000 } },
			{ call: "bash", args: { command: "echo 2" } },
			{ usage: { used: 110_000, size: 200_000 } },
			{ call: "bash", args: { command: "echo 3" } },
			{ usage: { used: 115_000, size: 200_000 } },
			{ promptUsage: { inputTokens: 550_000, cachedReadTokens: 525_000, outputTokens: 2_000, thoughtTokens: 3_000, totalTokens: 555_000 } },
			{ say: "DONE" },
		]),
	});
	unsub();
	assert.equal(r.status, "done", r.error ?? "");
	assert.equal(liveMsgs.length, 4);
	// Intermediate tool-call steps update context from usage_update without inflating input or emitting bogus speed.
	for (const [i, used] of [100_000, 105_000, 110_000].entries()) {
		assert.equal(liveMsgs[i].input, 0);
		assert.equal(liveMsgs[i].cached, 0);
		assert.deepEqual(liveMsgs[i].context, { tokens: used, window: 200_000, percent: Math.round((100 * used) / 200_000) });
		assert.deepEqual(liveMsgs[i].speed, {});
	}
	const stats = h.pine.tasks.get(r.id)!.meta.stats!;
	assert.equal(stats.input, 25_000);
	assert.equal(stats.cached, 525_000);
	assert.equal(stats.output, 5_000);
	assert.equal(stats.reasoning, 3_000);
	assert.equal(Math.round((100 * (stats.cached ?? 0)) / (stats.input + (stats.cached ?? 0))), 95);
	assert.deepEqual(stats.context, { tokens: 115_000, window: 200_000, percent: 58 });
	assert.deepEqual(stats.timing, { readTokens: 0, readMs: 0, writeTokens: 0, writeMs: 0 });
	assert.deepEqual(liveMsgs.at(-1).speed, {});
	await h.close();
});

test("acp: cachedWriteTokens count as uncached input in stats and cache share", { skip }, async () => {
	const h = await harness({
		files: acpFiles(),
		agents: { main: { agent: { model: "acp-standin/default", mode: "auto" } } },
	});
	const liveMsgs: any[] = [];
	const unsub = h.pine.bus.subscribe("agent/main/message", (ev) => {
		liveMsgs.push(ev.payload);
	});
	const r = await h.pine.agents.run({
		agent: "main",
		session: "s",
		trust: "owner",
		prompt: acp([
			{ promptUsage: { inputTokens: 10, cachedWriteTokens: 50_000, cachedReadTokens: 100, outputTokens: 200, totalTokens: 50_310 } },
			{ say: "COLD" },
		]),
	});
	unsub();
	assert.equal(r.status, "done", r.error ?? "");
	const stats = h.pine.tasks.get(r.id)!.meta.stats!;
	assert.equal(stats.input, 50_010);
	assert.equal(stats.cached, 100);
	assert.equal(stats.output, 200);
	assert.equal(Math.round((100 * (stats.cached ?? 0)) / (stats.input + (stats.cached ?? 0))), 0);
	assert.equal(liveMsgs.at(-1)?.input, 50_010);
	assert.equal(liveMsgs.at(-1)?.cached, 100);
	await h.close();
});

test("acp: session folders cannot point to another session or leave the program's home", () => {
	const own = path.resolve("program", "home");
	const parts = [".gemini", "cli", "brain", "session", ".system_generated"];
	assert.equal(acpSessionDir(own, parts, (dir) => dir), path.join(own, ...parts));
	assert.equal(acpSessionDir(own, parts, () => path.join(own, ".gemini", "cli", "brain", "other")), undefined);
	assert.equal(acpSessionDir(own, ["cwds"], () => path.dirname(own)), undefined);
});

test("acp: Antigravity spilled .system_generated output is read-only in safe and auto, while sibling sessions and harness secrets stay closed", { skip }, async () => {
	const files = {
		"acp/acp.json": JSON.stringify({
			harnesses: {
				"antigravity-acp": {
					name: "Google Antigravity",
					dir: path.dirname(STANDIN),
					command: process.execPath,
					args: [STANDIN],
				},
			},
		}),
	};
	const h = await harness({ files, agents: { main: { agent: { model: "acp-antigravity-acp/default", mode: "safe" } } } });
	const recOf = () => {
		const f = path.join(h.home, "acp", "antigravity-acp", "home", "record.jsonl");
		return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
	};

	// Open the session so pine knows its Antigravity session id.
	const open = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: acp([{ say: "ready" }]) });
	assert.equal(open.status, "done", open.error ?? "");
	const sessId = recOf().find((e) => e.kind === "new")?.session as string;
	assert.ok(sessId);

	const hHome = path.join(h.home, "acp", "antigravity-acp", "home");
	const sysGen = path.join(hHome, ".gemini", "antigravity-acp", "brain", sessId, ".system_generated");
	const cliSysGen = path.join(hHome, ".gemini", "antigravity-cli", "brain", sessId, ".system_generated");
	const spilled = path.join(sysGen, "steps", "1", "output.txt");
	const cliSpilled = path.join(cliSysGen, "steps", "2", "output.txt");
	const lazySchema = path.join(hHome, ".gemini", "antigravity-cli", "mcp", "pine", "media.json");
	const otherMcpSchema = path.join(hHome, ".gemini", "antigravity-cli", "mcp", "other", "secret.json");
	const otherBrain = path.join(hHome, ".gemini", "antigravity-acp", "brain", "other-session", ".system_generated", "steps", "1", "output.txt");
	const cliOtherBrain = path.join(hHome, ".gemini", "antigravity-cli", "brain", "other-session", ".system_generated", "steps", "1", "output.txt");
	const oauth = path.join(hHome, "oauth.json");
	const cliOauth = path.join(hHome, ".gemini", "antigravity-cli", "oauth.json");
	const outsideSysGen = path.join(hHome, ".gemini", "antigravity-acp", "brain", sessId, "notes.txt");
	fs.mkdirSync(path.dirname(spilled), { recursive: true });
	fs.mkdirSync(path.dirname(cliSpilled), { recursive: true });
	fs.mkdirSync(path.dirname(lazySchema), { recursive: true });
	fs.mkdirSync(path.dirname(otherMcpSchema), { recursive: true });
	fs.mkdirSync(path.dirname(otherBrain), { recursive: true });
	fs.mkdirSync(path.dirname(cliOtherBrain), { recursive: true });
	fs.writeFileSync(spilled, "SPILLED-STEP-OUTPUT-42\n");
	fs.writeFileSync(cliSpilled, "CLI-SPILLED-STEP-OUTPUT-99\n");
	fs.writeFileSync(lazySchema, '{"name":"media"}\n');
	fs.writeFileSync(otherMcpSchema, '{"secret":"OTHER-MCP"}\n');
	fs.writeFileSync(otherBrain, "OTHER-SESSION-SECRET\n");
	fs.writeFileSync(cliOtherBrain, "CLI-OTHER-SESSION-SECRET\n");
	fs.writeFileSync(oauth, '{"token":"TOP-SECRET-OAUTH"}\n');
	fs.writeFileSync(cliOauth, '{"token":"CLI-SECRET-OAUTH"}\n');
	fs.writeFileSync(outsideSysGen, "OUTSIDE-SYSGEN-SECRET\n");

	// Verify grantable refuses pine home, pineOwn allows read / blocks write, and Linux bwrapArgs mounts acpRead read-only.
	const baseRoots = rootsFor(h.pine.cfg, h.pine.cfg.agents.main);
	baseRoots.acpRead = [realish(sysGen)];
	assert.equal(grantable(baseRoots, "read", realish(spilled)), false, "grantable must keep refusing roots.home");
	assert.equal(checkPath(baseRoots, "read", spilled, baseRoots.cwd, "normal"), undefined);
	assert.equal(checkPath(baseRoots, "read", spilled, baseRoots.cwd, "open"), undefined);
	assert.ok(checkPath(baseRoots, "write", spilled, baseRoots.cwd, "normal"), "write to acpRead refused in boxed mode");
	assert.ok(checkPath(baseRoots, "write", spilled, baseRoots.cwd, "open"), "write to acpRead refused in open mode");
	assert.ok(checkPath(baseRoots, "read", otherBrain, baseRoots.cwd, "open"), "other session brain stays closed");
	assert.ok(checkPath(baseRoots, "read", oauth, baseRoots.cwd, "open"), "harness oauth.json stays closed");
	assert.equal(pineOwn(`cat ${spilled}`, { home: baseRoots.home, own: [...baseRoots.ownedRead, ...baseRoots.ownedWrite], acpRead: baseRoots.acpRead, code: "/nonexistent", cwd: baseRoots.cwd, ownerHome: "/nonexistent" }), undefined);
	assert.ok(pineOwn(`echo hack > ${spilled}`, { home: baseRoots.home, own: [...baseRoots.ownedRead, ...baseRoots.ownedWrite], acpRead: baseRoots.acpRead, code: "/nonexistent", cwd: baseRoots.cwd, ownerHome: "/nonexistent" }));
	assert.ok(pineOwn(`cat ${oauth}`, { home: baseRoots.home, own: [...baseRoots.ownedRead, ...baseRoots.ownedWrite], acpRead: baseRoots.acpRead, code: "/nonexistent", cwd: baseRoots.cwd, ownerHome: "/nonexistent" }));
	const bwrap = bwrapArgs({
		userHome: "/tmp/no-user-home",
		pineHome: baseRoots.home,
		pineCode: "/tmp/no-code",
		read: baseRoots.read,
		write: baseRoots.write,
		ownedRead: baseRoots.ownedRead,
		ownedWrite: baseRoots.ownedWrite,
		closed: baseRoots.secrets,
		acpRead: [realish(sysGen)],
		network: false,
		variant: "normal",
	});
	const roIdx = bwrap.findIndex((a, i) => a === "--ro-bind" && bwrap[i + 1] === realish(sysGen) && bwrap[i + 2] === realish(sysGen));
	assert.ok(roIdx >= 0, "bwrapArgs mounts acpRead read-only");
	assert.equal(bwrap.findIndex((a, i) => a === "--bind" && bwrap[i + 1] === realish(sysGen)), -1, "bwrapArgs never mounts acpRead read-write");

	const callOne = async (tool: string, args: Record<string, unknown>) => {
		const before = recOf().filter((e) => e.kind === "result").length;
		const r = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: acp([{ call: tool, args }, { say: "{{result}}" }]) });
		assert.equal(r.status, "done", r.error ?? "");
		const results = recOf().filter((e) => e.kind === "result");
		return results[before];
	};

	for (const mode of ["safe", "auto"] as const) {
		h.pine.agents.setMode("main", mode);
		const readOk = await callOne("read", { path: spilled });
		assert.equal(readOk.isError, false, `${mode}: read spilled output should succeed: ${readOk.text}`);
		assert.match(readOk.text, /SPILLED-STEP-OUTPUT-42/);

		const cliReadOk = await callOne("read", { path: cliSpilled });
		assert.equal(cliReadOk.isError, false, `${mode}: read antigravity-cli spilled output should succeed: ${cliReadOk.text}`);
		assert.match(cliReadOk.text, /CLI-SPILLED-STEP-OUTPUT-99/);

		const lazyReadOk = await callOne("read", { path: lazySchema });
		assert.equal(lazyReadOk.isError, false, `${mode}: read lazy pine MCP schema should succeed: ${lazyReadOk.text}`);
		assert.match(lazyReadOk.text, /"name":"media"/);

		const otherMcpFail = await callOne("read", { path: otherMcpSchema });
		assert.equal(otherMcpFail.isError, true, `${mode}: reading another MCP server schema dir must fail`);

		const bashRead = await callOne("bash", { command: `cat "${spilled}"` });
		assert.equal(bashRead.isError, false, `${mode}: bash cat spilled output should succeed: ${bashRead.text}`);
		assert.match(bashRead.text, /SPILLED-STEP-OUTPUT-42/);

		const cliBashRead = await callOne("bash", { command: `cat "${cliSpilled}"` });
		assert.equal(cliBashRead.isError, false, `${mode}: bash cat antigravity-cli spilled output should succeed: ${cliBashRead.text}`);
		assert.match(cliBashRead.text, /CLI-SPILLED-STEP-OUTPUT-99/);

		const writeFail = await callOne("write", { path: spilled, content: "OVERWRITTEN" });
		assert.equal(writeFail.isError, true, `${mode}: write to spilled output must fail`);
		assert.equal(fs.readFileSync(spilled, "utf8"), "SPILLED-STEP-OUTPUT-42\n");

		const cliWriteFail = await callOne("write", { path: cliSpilled, content: "OVERWRITTEN" });
		assert.equal(cliWriteFail.isError, true, `${mode}: write to antigravity-cli spilled output must fail`);
		assert.equal(fs.readFileSync(cliSpilled, "utf8"), "CLI-SPILLED-STEP-OUTPUT-99\n");

		const bashWriteFail = await callOne("bash", { command: `echo OVERWRITTEN > "${spilled}"` });
		assert.equal(bashWriteFail.isError, true, `${mode}: bash write to spilled output must fail`);
		assert.equal(fs.readFileSync(spilled, "utf8"), "SPILLED-STEP-OUTPUT-42\n");

		const otherFail = await callOne("read", { path: otherBrain });
		assert.equal(otherFail.isError, true, `${mode}: reading another session's brain must fail`);
		assert.doesNotMatch(otherFail.text, /OTHER-SESSION-SECRET/);

		const cliOtherFail = await callOne("read", { path: cliOtherBrain });
		assert.equal(cliOtherFail.isError, true, `${mode}: reading another antigravity-cli session's brain must fail`);
		assert.doesNotMatch(cliOtherFail.text, /CLI-OTHER-SESSION-SECRET/);

		const outsideFail = await callOne("read", { path: outsideSysGen });
		assert.equal(outsideFail.isError, true, `${mode}: reading brain outside .system_generated must fail`);
		assert.doesNotMatch(outsideFail.text, /OUTSIDE-SYSGEN-SECRET/);

		const oauthFail = await callOne("read", { path: oauth });
		assert.equal(oauthFail.isError, true, `${mode}: reading harness oauth.json must fail`);
		assert.doesNotMatch(oauthFail.text, /TOP-SECRET-OAUTH/);

		const cliOauthFail = await callOne("read", { path: cliOauth });
		assert.equal(cliOauthFail.isError, true, `${mode}: reading antigravity-cli oauth.json must fail`);
		assert.doesNotMatch(cliOauthFail.text, /CLI-SECRET-OAUTH/);

		const bashOauthFail = await callOne("bash", { command: `cat "${oauth}"` });
		assert.equal(bashOauthFail.isError, true, `${mode}: bash reading harness oauth.json must fail`);
		assert.doesNotMatch(bashOauthFail.text, /TOP-SECRET-OAUTH/);
	}

	await h.close();
});

test("acp: interrupting a streaming turn and sending a follow-up before the cancelled RPC settles does not deadlock", { skip }, async () => {
	// Custom ACP harness whose cancelled session/prompt waits for a gate file in its HOME before settling
	// (or never settles when "HUNG-CANCEL" is sent), guaranteeing the follow-up turn's step() runs while
	// sess.prompting is still true and sess.cancelled === sess.seq.
	const script = `
		const fs = require("node:fs");
		const path = require("node:path");
		const home = process.env.HOME || ".";
		const rec = (w) => fs.appendFileSync(path.join(home, "record.jsonl"), JSON.stringify(w) + "\\n");
		const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
		const update = (sid, u) => send({ method: "session/update", params: { sessionId: sid, update: u } });
		let buf = "";
		let activeCancel = null;
		const waitGate = (name) => new Promise((resolve) => {
			const f = path.join(home, name);
			const t = setInterval(() => {
				if (fs.existsSync(f)) { clearInterval(t); try { fs.unlinkSync(f); } catch {} resolve(); }
			}, 15);
		});
		async function handle(msg) {
			const p = msg.params || {};
			if (msg.method === "initialize") {
				return { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { systemPrompt: { mode: { override: {} } }, close: {} } }, authMethods: [] };
			}
			if (msg.method === "session/new") return { sessionId: "s-cancel", configOptions: [] };
			if (msg.method === "session/cancel") {
				rec({ kind: "cancel" });
				if (activeCancel) activeCancel();
				return undefined;
			}
			if (msg.method === "session/prompt") {
				const text = (p.prompt || []).map((b) => b.text || "").join("\\n");
				rec({ kind: "prompt", text });
				if (text.includes("SLOW-CANCEL")) {
					update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "streaming-one" } });
					await new Promise((r) => { activeCancel = r; });
					activeCancel = null;
					await waitGate("release-cancel");
					rec({ kind: "settled-cancel" });
					return { stopReason: "cancelled" };
				}
				if (text.includes("HUNG-CANCEL")) {
					update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "streaming-hung" } });
					await new Promise(() => {});
				}
				update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "REPLY:" + text.replace(/<pine-note>[\\s\\S]*?<\\/pine-note>\\s*/g, "").trim() } });
				return { stopReason: "end_turn" };
			}
			return {};
		}
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (c) => {
			buf += c;
			for (let i = buf.indexOf("\\n"); i >= 0; i = buf.indexOf("\\n")) {
				const line = buf.slice(0, i).trim();
				buf = buf.slice(i + 1);
				if (!line) continue;
				const msg = JSON.parse(line);
				if (msg.method) handle(msg).then((result) => msg.id != null && send({ id: msg.id, result: result ?? null }), (e) => msg.id != null && send({ id: msg.id, error: { code: -32603, message: String(e) } }));
			}
		});
	`;
	const files = {
		"acp/acp.json": JSON.stringify({
			harnesses: { slowcancel: { name: "Slow Cancel", dir: path.dirname(STANDIN), command: process.execPath, args: ["-e", script] } },
		}),
	};
	const h = await harness({ files, agents: { main: { agent: { model: "acp-slowcancel/default" } } } });
	const hHome = path.join(h.home, "acp", "slowcancel", "home");
	const recOf = () => {
		const f = path.join(hHome, "record.jsonl");
		return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
	};

	// Case 1: follow-up arrives while cancelled RPC is still in flight, then cancelled RPC settles.
	let sawStream = false;
	h.pine.bus.subscribe("agent/main/delta", (e) => {
		if (String((e.payload as any)?.text ?? "").includes("streaming-one")) sawStream = true;
	});
	const t1 = h.pine.agents.submit({ agent: "main", session: "s", trust: "owner", prompt: "SLOW-CANCEL" });
	await until(() => sawStream, 5000, "first turn is streaming");
	h.pine.agents.cancel(t1.id);
	const r1 = await h.pine.agents.wait(t1.id);
	assert.notEqual(r1.status, "done");
	await until(() => recOf().some((e) => e.kind === "cancel"), 5000, "session/cancel delivered");
	assert.equal(recOf().some((e) => e.kind === "settled-cancel"), false, "cancelled RPC has not settled yet");

	const t2 = h.pine.agents.submit({ agent: "main", session: "s", trust: "owner", prompt: "FOLLOWUP-AFTER-CANCEL" });
	await until(() => {
		const bySess = (h.pine.agents.acp as any).bySess as Map<string, any>;
		return [...bySess.values()].some((s) => s.pending.length > 0);
	}, 3000, "follow-up entered step() and queued pending blocks while cancelled RPC is still unsettled");
	fs.writeFileSync(path.join(hHome, "release-cancel"), "go");
	const r2 = await h.pine.agents.wait(t2.id);
	assert.equal(r2.status, "done", r2.error ?? "");
	assert.match(r2.text, /REPLY:.*FOLLOWUP-AFTER-CANCEL/);

	// Case 2: cancelled RPC never settles at all -> bounded cancel settle timeout releases the session for the follow-up.
	(h.pine.agents.acp as any).cancelSettleMs = 150;
	let sawHung = false;
	h.pine.bus.subscribe("agent/main/delta", (e) => {
		if (String((e.payload as any)?.text ?? "").includes("streaming-hung")) sawHung = true;
	});
	const t3 = h.pine.agents.submit({ agent: "main", session: "s", trust: "owner", prompt: "HUNG-CANCEL" });
	await until(() => sawHung, 5000, "hung turn is streaming");
	h.pine.agents.cancel(t3.id);
	await h.pine.agents.wait(t3.id);

	const r4 = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: "FOLLOWUP-RECOVERED" });
	assert.equal(r4.status, "done", r4.error ?? "");
	assert.match(r4.text, /REPLY:.*FOLLOWUP-RECOVERED/);
	await h.close();
});

test("acp: slow tool hitting toolPatienceSec + steered follow-up while prompting delivers both without dropping words or returning empty", { skip }, async () => {
	// Custom ACP harness: on prompt 1, calls write (held on approval), gets STILL_RUNNING when toolPatienceSec fires,
	// then stays prompting until gate file "end-first" appears, and ends prompt 1 with EMPTY content.
	// Prompt 2 must receive BOTH the late write result (once) AND the steered user follow-up words, and reply with them.
	const script = `
		const fs = require("node:fs");
		const path = require("node:path");
		const home = process.env.HOME || ".";
		const rec = (w) => fs.appendFileSync(path.join(home, "record.jsonl"), JSON.stringify(w) + "\\n");
		const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
		const update = (sid, u) => send({ method: "session/update", params: { sessionId: sid, update: u } });
		let buf = "";
		let mcpServer = null;
		let promptNum = 0;
		const waitGate = (name) => new Promise((resolve) => {
			const f = path.join(home, name);
			const t = setInterval(() => {
				if (fs.existsSync(f)) { clearInterval(t); try { fs.unlinkSync(f); } catch {} resolve(); }
			}, 15);
		});
		async function mcpCall(name, args) {
			const headers = { "Content-Type": "application/json" };
			for (const h of mcpServer.headers || []) headers[h.name] = h.value;
			const res = await fetch(mcpServer.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
			return (await res.json()).result;
		}
		async function handle(msg) {
			const p = msg.params || {};
			if (msg.method === "initialize") {
				return { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { systemPrompt: { mode: { override: {} } }, close: {} } }, authMethods: [] };
			}
			if (msg.method === "session/new") {
				mcpServer = (p.mcpServers || [])[0];
				return { sessionId: "s-patience", configOptions: [] };
			}
			if (msg.method === "session/prompt") {
				promptNum++;
				const text = (p.prompt || []).map((b) => b.text || "").join("\\n");
				rec({ kind: "prompt", n: promptNum, text });
				if (promptNum === 1) {
					const r = await mcpCall("write", { path: "late-race.txt", content: "WRITTEN-OK" });
					rec({ kind: "mcp-result", text: (r.content || []).map((c) => c.text).join("\\n") });
					// Stay prompting until test releases prompt 1, then return empty end_turn.
					await waitGate("end-first");
					rec({ kind: "ended-first" });
					return { stopReason: "end_turn" };
				}
				update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "FULL-REPLY:" + text } });
				return { stopReason: "end_turn" };
			}
			return {};
		}
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (c) => {
			buf += c;
			for (let i = buf.indexOf("\\n"); i >= 0; i = buf.indexOf("\\n")) {
				const line = buf.slice(0, i).trim();
				buf = buf.slice(i + 1);
				if (!line) continue;
				const msg = JSON.parse(line);
				if (msg.method) handle(msg).then((result) => msg.id != null && send({ id: msg.id, result: result ?? null }), (e) => msg.id != null && send({ id: msg.id, error: { code: -32603, message: String(e) } }));
			}
		});
	`;
	const files = {
		"acp/acp.json": JSON.stringify({
			harnesses: { slowtool: { name: "Slow Tool", dir: path.dirname(STANDIN), command: process.execPath, args: ["-e", script], toolPatienceSec: 0.2 } },
		}),
	};
	const h = await harness({ files, agents: { main: { agent: { model: "acp-slowtool/default", mode: "manual" } } } });
	const hHome = path.join(h.home, "acp", "slowtool", "home");
	const recOf = () => {
		const f = path.join(hHome, "record.jsonl");
		return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
	};

	const t1 = h.pine.agents.submit({ agent: "main", session: "s", trust: "owner", prompt: "do slow write" });
	await until(() => h.pine.approvals.pending().length > 0, 5000, "write awaits approval");
	// Wait until toolPatienceSec fires and empties sess.held while prompt 1 stays prompting.
	await until(() => recOf().some((e) => e.kind === "mcp-result" && /still running/i.test(e.text)), 5000, "toolPatienceSec released held call");

	// Steer a follow-up user message into the running turn, then approve the write tool while prompt 1 is still prompting.
	const steered = h.pine.agents.submit({ agent: "main", session: "s", trust: "owner", kind: "prompt", whenBusy: "steer", prompt: "STEERED-FOLLOWUP-WORDS" });
	assert.equal(steered.meta.steered, t1.id, "follow-up steered into running turn");
	// Wait for steerChain to enqueue the message on pi's session before releasing the write approval.
	const live = [...((h.pine.agents as any).lives as Map<string, any>).values()].find((l) => l.agent.id === "main" && l.key === "s");
	await live?.steerChain;
	await h.pine.approvals.decide(h.pine.approvals.pending()[0].id, true, "test");
	await until(() => fs.existsSync(path.join(h.workspace("main"), "late-race.txt")), 5000, "write tool finished");
	// Give step() a tick to enter consume() with queued pending blocks while prompt 1 is still open, then release prompt 1.
	await until(() => {
		const bySess = (h.pine.agents.acp as any).bySess as Map<string, any>;
		return [...bySess.values()].some((s) => s.pending.length > 0);
	}, 5000, "step() queued late result and steered words into sess.pending");

	fs.writeFileSync(path.join(hHome, "end-first"), "go");
	const r1 = await h.pine.agents.wait(t1.id);
	assert.equal(r1.status, "done", r1.error ?? "");
	assert.match(r1.text, /FULL-REPLY:/, "must not return an empty reply when prompt 1 ends empty");
	assert.match(r1.text, /result of your earlier call of write/, "must deliver late tool result");
	assert.match(r1.text, /STEERED-FOLLOWUP-WORDS/, "must not drop steered follow-up words while prompting");
	const prompts = recOf().filter((e) => e.kind === "prompt");
	assert.equal(prompts.length, 2, "prompt 2 dispatched immediately after prompt 1 ended");
	assert.doesNotMatch(prompts[1].text, /A result of a tool call of yours:/, "released call result must not be duplicated");
	await h.close();
});

test("acp: toolsPrint is order-independent and detects added, removed, and changed tool schemas", () => {
	const a = { name: "read", description: "Read a file", parameters: { type: "object", properties: { path: { type: "string" } } } } as any;
	const b = { name: "feed", description: "Feed tools", parameters: { type: "object", properties: { tool: { type: "string" } } } } as any;
	const bChanged = { ...b, description: "Feed tools v2" };
	const bSchema = { ...b, parameters: { type: "object", properties: { tool: { type: "string" }, text: { type: "string" } } } };

	assert.equal(toolsPrint([a, b]), toolsPrint([b, a]), "order-independent");
	assert.notEqual(toolsPrint([a]), toolsPrint([a, b]), "detects addition");
	assert.notEqual(toolsPrint([a, b]), toolsPrint([a]), "detects removal");
	assert.notEqual(toolsPrint([a, b]), toolsPrint([a, bChanged]), "detects description change");
	assert.notEqual(toolsPrint([a, b]), toolsPrint([a, bSchema]), "detects parameter schema change");
});

test("acp: when declared tools change between turns, a resume-capable session closes and resumes with a fresh bridge URL so the program re-lists tools", { skip }, async () => {
	const feed = { command: process.execPath, args: [MCP_STUB], env: { MCP_LABEL: "feed" } };
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default" } } } });
	const say = (text: string) => h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: text });

	// Turn 1: no feed MCP server yet.
	const r1 = await say(`ALPHA first ${acp([{ say: "turn1" }])}`);
	assert.equal(r1.status, "done", r1.error ?? "");
	const opened = record(h).find((e) => e.kind === "new");
	const firstEarly = record(h).find((e) => e.kind === "early");
	assert.ok(firstEarly?.ok && !firstEarly.names.includes("feed"), "turn 1 has no feed tool");

	// Turn 2 with unchanged tools: must NOT close or resume.
	const r2 = await say(`BETA steady ${acp([{ say: "turn2" }])}`);
	assert.equal(r2.status, "done", r2.error ?? "");
	assert.equal(record(h).filter((e) => e.kind === "resume").length, 0, "no spurious resume when tools are unchanged");
	assert.equal(record(h).filter((e) => e.kind === "close").length, 0, "no spurious close when tools are unchanged");

	// Add an MCP server and refresh pi's session (same pi session id, new declared tool set).
	h.pine.cfg.agents.main.mcp.feed = feed as any;
	await h.pine.agents.refreshSessions();

	// Turn 3: session closes and resumes with the same sessionId and a fresh bridge URL; tools/list now includes feed.
	const r3 = await say(`GAMMA call feed ${acp([{ call: "feed", args: { tool: "echo", text: "FRESH-TOOL" } }, { say: "got: {{result}}" }])}`);
	assert.equal(r3.status, "done", r3.error ?? "");
	assert.match(r3.text, /echo\(feed\): FRESH-TOOL/);
	const rec3 = record(h);
	const closes = rec3.filter((e) => e.kind === "close");
	const resumes = rec3.filter((e) => e.kind === "resume");
	assert.equal(closes.length, 1, "old session handle was closed before resuming");
	assert.equal(resumes.length, 1, "session was resumed to refresh MCP tool list");
	assert.equal(resumes[0].session, opened.session, "same ACP session id kept");
	assert.notEqual(resumes[0].mcpServers[0].url, opened.mcpServers[0].url, "fresh bridge URL passed on resume");
	assert.equal(rec3.filter((e) => e.kind === "new").length, 1, "no new session created");
	const resumeEarly = rec3.filter((e) => e.kind === "early" && e.phase === "resume").at(-1);
	assert.ok(resumeEarly?.ok && resumeEarly.names.includes("feed"), `resumed tools/list includes feed: ${JSON.stringify(resumeEarly)}`);
	const prompt3 = rec3.filter((e) => e.kind === "prompt").at(-1);
	assert.doesNotMatch(prompt3.text, /taking up a conversation|ALPHA/, "resumed session does not retell conversation");

	// Turn 4 with unchanged tools after resume: stays on the resumed session without another refresh.
	const r4 = await say(`DELTA steady ${acp([{ say: "turn4" }])}`);
	assert.equal(r4.status, "done", r4.error ?? "");
	assert.equal(record(h).filter((e) => e.kind === "resume").length, 1, "no second resume once tools match");

	// Removing the MCP server refreshes again and drops feed from tools/list.
	delete h.pine.cfg.agents.main.mcp.feed;
	await h.pine.agents.refreshSessions();
	const r5 = await say(`EPSILON after remove ${acp([{ say: "turn5" }])}`);
	assert.equal(r5.status, "done", r5.error ?? "");
	const rec5 = record(h);
	assert.equal(rec5.filter((e) => e.kind === "resume").length, 2, "removed tool triggers resume refresh");
	const removedEarly = rec5.filter((e) => e.kind === "early" && e.phase === "resume").at(-1);
	assert.ok(removedEarly?.ok && !removedEarly.names.includes("feed"), `removed feed absent from tools/list: ${JSON.stringify(removedEarly)}`);
	await h.close();
});

test("acp: when declared tools change and the program lacks session/resume, it opens a new session with the updated tool list and transcript", { skip }, async () => {
	const feed = { command: process.execPath, args: [MCP_STUB], env: { MCP_LABEL: "feed" } };
	const h = await harness({ files: acpFiles({}, { ACP_STANDIN_NO_RESUME: "1" }), agents: { main: { agent: { model: "acp-standin/default" } } } });
	const say = (text: string) => h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: text });

	assert.equal((await say(`ALPHA first ${acp([{ say: "turn1" }])}`)).status, "done");
	h.pine.cfg.agents.main.mcp.feed = feed as any;
	await h.pine.agents.refreshSessions();

	const r2 = await say(`BETA use feed ${acp([{ call: "feed", args: { tool: "echo", text: "NEW-SESS" } }, { say: "got: {{result}}" }])}`);
	assert.equal(r2.status, "done", r2.error ?? "");
	assert.match(r2.text, /echo\(feed\): NEW-SESS/);
	const rec = record(h);
	const opened = rec.filter((e) => e.kind === "new");
	assert.equal(opened.length, 2, "opened a new session when resume is unavailable");
	assert.ok(rec.some((e) => e.kind === "close" && e.session === opened[0].session), "closed the stale session");
	const lastEarly = rec.filter((e) => e.kind === "early").at(-1);
	assert.ok(lastEarly?.ok && lastEarly.names.includes("feed"), "new session's tools/list includes feed");
	assert.match(rec.filter((e) => e.kind === "prompt").at(-1).text, /taking up a conversation[\s\S]*ALPHA first[\s\S]*BETA use feed/);
	await h.close();
});

test("acp: a mid-turn tool list change does not close an active prompting session and refreshes on the next idle turn", { skip }, async () => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default", mode: "manual" } } } });
	const t1 = h.pine.agents.submit({
		agent: "main",
		session: "s",
		trust: "owner",
		prompt: `MIDTURN ${acp([{ call: "write", args: { path: "mid.txt", content: "ok" } }, { say: "wrote: {{result}}" }])}`,
	});
	await until(() => h.pine.approvals.pending().length > 0, 5000, "write awaits approval");
	// Simulate a background tool-list change while the ACP session is mid-turn with a held call.
	const bySess = (h.pine.agents.acp as any).bySess as Map<string, any>;
	const liveSess = [...bySess.values()][0];
	assert.ok(liveSess && liveSess.prompting && liveSess.held.size === 1, "session is actively prompting with a held call");
	liveSess.toolsPrint = "stale-mid-turn";

	await h.pine.approvals.decide(h.pine.approvals.pending()[0].id, true, "test");
	const r1 = await h.pine.agents.wait(t1.id);
	assert.equal(r1.status, "done", r1.error ?? "");
	assert.equal(record(h).filter((e) => e.kind === "close").length, 0, "must not close session mid-turn while prompting");
	assert.equal(record(h).filter((e) => e.kind === "resume").length, 0, "must not resume session mid-turn while prompting");

	// Next idle turn sees the stale toolsPrint and refreshes via session/resume.
	const r2 = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `AFTER ${acp([{ say: "refreshed" }])}` });
	assert.equal(r2.status, "done", r2.error ?? "");
	assert.equal(record(h).filter((e) => e.kind === "close").length, 1, "closed on next idle turn");
	assert.equal(record(h).filter((e) => e.kind === "resume").length, 1, "resumed on next idle turn");
	await h.close();
});

function writeStandinBinary(dir: string, name: string, opts: { version?: string; tag: string }): { path: string; sha256: string } {
	const target = path.join(dir, name);
	const prelude = [
		"#!/usr/bin/env node",
		opts.version
			? `if (process.argv.includes("--version")) { process.stdout.write(${JSON.stringify(`${opts.version}\n`)}); process.exit(0); }`
			: `if (process.argv.includes("--version")) { process.exit(0); }`,
		`import _fs from "node:fs"; import _path from "node:path";`,
		`_fs.writeFileSync(_path.join(process.env.HOME ?? ".", "local-check.json"), JSON.stringify({ tag: ${JSON.stringify(opts.tag)}, argv: process.argv.slice(2) }));`,
	].join("\n");
	const content = `${prelude}\n${fs.readFileSync(STANDIN, "utf8")}`;
	fs.writeFileSync(target, content, { mode: 0o755 });
	return { path: target, sha256: crypto.createHash("sha256").update(content).digest("hex") };
}

test("acp: --local refuses missing, directory, non-executable, pine-home/workspace, unknown, incompatible, and tampered binaries without writing acp.json", { skip }, async (t) => {
	const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-acp-local-refuse-"));
	t.after(() => fs.rmSync(sourceDir, { recursive: true, force: true }));
	const notExec = path.join(sourceDir, "not-exec");
	fs.writeFileSync(notExec, "#!/bin/sh\necho hi\n", { mode: 0o644 });
	const subDir = path.join(sourceDir, "subdir");
	fs.mkdirSync(subDir);
	const valid = writeStandinBinary(sourceDir, "antigravity", { version: "antigravity 2.3.4", tag: "v1" });

	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	t.after(() => h.close());
	const inWorkspace = writeStandinBinary(h.workspace("main"), "agent-written", { version: "1.0.0", tag: "ws" });
	const api = async (body: unknown) => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}/acp/add`, {
			method: "POST",
			headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		return { status: res.status, json: (await res.json()) as any };
	};

	for (const bad of [
		{ id: "antigravity-acp", local: path.join(sourceDir, "missing") },
		{ id: "antigravity-acp", local: subDir },
		{ id: "antigravity-acp", local: notExec },
		{ id: "antigravity-acp", local: "./relative" },
		{ id: "antigravity-acp", local: inWorkspace.path },
		{ id: "custom-one", local: valid.path },
		{ id: "antigravity-acp", local: valid.path, scripts: true },
		{ id: "antigravity-acp", args: ["--foo"] },
	]) {
		const r = await api(bad);
		assert.equal(r.status, 400, JSON.stringify({ bad, r }));
	}

	if (process.platform === "darwin") {
		let nodeSigned = false;
		try {
			execFileSync("/usr/bin/codesign", ["--verify", "--strict", process.execPath], { stdio: "ignore" });
			nodeSigned = true;
		} catch {}
		if (nodeSigned) {
			const tampered = path.join(sourceDir, "tampered-bin");
			fs.copyFileSync(process.execPath, tampered);
			fs.chmodSync(tampered, 0o755);
			fs.appendFileSync(tampered, "TAMPERED");
			assert.equal((await api({ id: "antigravity-acp", local: tampered })).status, 400);
		}
	}
	assert.ok(!fs.existsSync(path.join(h.home, "acp", "acp.json")), "failed local installs write nothing");
});

test("acp: --local copies a local binary into pine's home, excludes its source folder from harnessRoots, preserves home/ on upgrade, and detects .par args", { skip }, async (t) => {
	const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-acp-local-ok-"));
	t.after(() => fs.rmSync(sourceDir, { recursive: true, force: true }));
	const v1 = writeStandinBinary(sourceDir, "antigravity", { version: "antigravity 2.3.4", tag: "v1" });
	const v2 = writeStandinBinary(sourceDir, "antigravity-v2", { version: "antigravity 2.4.0", tag: "v2" });
	const par = writeStandinBinary(sourceDir, "agy_acp_server.par", { tag: "par" });

	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	t.after(() => h.close());
	const api = async (route: string, body?: unknown) => {
		const res = await fetch(`http://127.0.0.1:${h.pine.http!.port}${route}`, {
			method: body ? "POST" : "GET",
			headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" },
			body: body ? JSON.stringify(body) : undefined,
		});
		return { status: res.status, json: (await res.json()) as any };
	};

	const added = await api("/acp/add", { id: "antigravity-acp", local: v1.path });
	assert.equal(added.status, 200, JSON.stringify(added.json));
	assert.equal(added.json.version, "2.3.4");
	assert.equal(added.json.sha256, v1.sha256);
	assert.equal(added.json.local?.from, realish(v1.path));
	if (process.platform === "darwin") assert.equal(added.json.local?.signature, "unsigned");
	assert.deepEqual(added.json.models, ["fast", "smart"]);

	const entry1 = readAcp(h.home).harnesses["antigravity-acp"];
	assert.equal(entry1.dir, path.join(h.home, "acp", "antigravity-acp", "2.3.4"));
	assert.equal(entry1.command, path.join(entry1.dir, "antigravity"));
	assert.deepEqual(entry1.args, ["acp", "--process-per-session", "--app-data-dir", "antigravity-acp"]);
	assert.equal(entry1.sha256, v1.sha256);
	assert.equal(entry1.local?.from, realish(v1.path));
	assert.ok(!harnessRoots(h.pine.cfg, "antigravity-acp", entry1).read.includes(realish(sourceDir)), "harnessRoots grants no access to sourceDir");

	// Removing the original binary does not affect the copied install, and the running process serves prompts.
	fs.unlinkSync(v1.path);
	const signInMarker = path.join(h.home, "acp", "antigravity-acp", "home", "sign-in.txt");
	fs.writeFileSync(signInMarker, "PRESERVED-OAUTH");
	await h.pine.agents.setModel("main", "acp-antigravity-acp/smart");
	const r1 = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: "hello v1" });
	assert.equal(r1.status, "done", r1.error ?? "");
	assert.match(r1.text, /echo: .*hello v1/);
	assert.ok(h.pine.agents.acp.running().includes("antigravity-acp"), "v1 process is live before upgrade");
	const check1 = JSON.parse(fs.readFileSync(path.join(h.home, "acp", "antigravity-acp", "home", "local-check.json"), "utf8"));
	assert.equal(check1.tag, "v1");
	assert.deepEqual(check1.argv, ["acp", "--process-per-session", "--app-data-dir", "antigravity-acp"]);

	// Re-installing while the old process is live drops it, replaces the version dir, preserves home/, and serves v2 without a daemon restart.
	const upgraded = await api("/acp/add", { id: "antigravity-acp", local: v2.path });
	assert.equal(upgraded.status, 200, JSON.stringify(upgraded.json));
	assert.equal(upgraded.json.version, "2.4.0");
	assert.equal(upgraded.json.sha256, v2.sha256);
	assert.ok(!fs.existsSync(path.join(h.home, "acp", "antigravity-acp", "2.3.4")), "old version folder removed");
	assert.equal(fs.readFileSync(signInMarker, "utf8"), "PRESERVED-OAUTH", "harness home/ preserved across upgrade");
	const r2 = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: "hello v2" });
	assert.equal(r2.status, "done", r2.error ?? "");
	assert.equal(JSON.parse(fs.readFileSync(path.join(h.home, "acp", "antigravity-acp", "home", "local-check.json"), "utf8")).tag, "v2");

	// Legacy .par binary without --version falls back to local-<sha256-prefix> and gets .par args.
	const parAdded = await api("/acp/add", { id: "antigravity-acp", local: par.path });
	assert.equal(parAdded.status, 200, JSON.stringify(parAdded.json));
	assert.equal(parAdded.json.version, `local-${par.sha256.slice(0, 12)}`);
	assert.deepEqual(readAcp(h.home).harnesses["antigravity-acp"].args, process.platform === "linux" ? ["--uid="] : []);
});

test("acp: pine acp add --local resolves relative paths and keeps arguments after -- out of pine's own flags", { skip }, async (t) => {
	const runFile = promisify(execFile);
	const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-acp-local-cli-"));
	const decoyHome = fs.mkdtempSync(path.join(os.tmpdir(), "pine-acp-local-decoy-"));
	t.after(() => fs.rmSync(sourceDir, { recursive: true, force: true }));
	t.after(() => fs.rmSync(decoyHome, { recursive: true, force: true }));
	const bin = writeStandinBinary(sourceDir, "custom-bin", { version: "custom 1.2.3", tag: "cli" });

	const h = await harness({ pine: { http: { port: 0 } }, agents: { main: {} } });
	t.after(() => h.close());
	const cliPath = path.resolve(import.meta.dirname, "../src/cli.ts");
	await runFile(process.execPath, [cliPath, "--home", h.home, "acp", "add", "custom-local", "--any", "--local", "./custom-bin", "--", "--home", decoyHome, "--custom-flag"], { cwd: sourceDir });

	const entry = readAcp(h.home).harnesses["custom-local"];
	assert.ok(entry, "installed into the real pine home");
	assert.equal(entry.version, "1.2.3");
	assert.equal(entry.sha256, bin.sha256);
	assert.equal(entry.local?.from, realish(bin.path));
	assert.deepEqual(entry.args, ["--home", decoyHome, "--custom-flag"]);
	assert.ok(!fs.existsSync(path.join(decoyHome, "acp", "acp.json")), "flags after -- must not alter pine's own --home");
});

const countOf = (text: string, token: string): number => text.split(token).length - 1;

test("acp: active session receives instruction-file, context-file, reload, and folder updates once without echoing self-writes", { skip }, async (t) => {
	const projDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "pine-acp-folder-"));
	t.after(() => fs.rmSync(projDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
	fs.writeFileSync(path.join(projDir, "AGENTS.md"), `# Project\n- FOLDER-RULE-99\n${"x".repeat(1800)}\n- FOLDER-TAIL-99\n`);

	const h = await harness({
		files: {
			...acpFiles({}, { ACP_STANDIN_NO_SYSTEM: "1" }),
			"shared/principles.md": "# Principles\n- Rule alpha.\n",
		},
		agents: {
			main: {
				agent: { model: "acp-standin/default", mode: "auto", context: ["../../shared/principles.md"] },
				files: { "AGENTS.md": "# Own\n- OWN-RULE-1.\n", "MEMORY.md": "# Memory\n- Likes tea.\n", "SOUL.md": "# Soul\n- Warm tone.\n" },
			},
		},
	});
	t.after(() => h.close());
	const say = (text: string) => h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: text });
	const prompts = () => record(h).filter((e) => e.kind === "prompt");

	// Turn 1: initial instructions arrive once with no duplication.
	assert.equal((await say(`ONE ${acp([{ say: "ok1" }])}`)).status, "done");
	assert.equal(countOf(prompts()[0].text, "Likes tea."), 1);
	assert.equal(countOf(prompts()[0].text, "Rule alpha."), 1);

	// Turn 2: unchanged files send no redundant note or instruction block.
	assert.equal((await say(`TWO ${acp([{ say: "ok2" }])}`)).status, "done");
	assert.equal(countOf(prompts()[1].text, "Likes tea."), 0);
	assert.equal(countOf(prompts()[1].text, "Rule alpha."), 0);
	assert.equal(countOf(prompts()[1].text, "<pine-note>"), 0);

	// Edit MEMORY.md, rewrite context file principles.md, create TOOLS.md, delete SOUL.md, and reload pi's session.
	// Reloading refreshes <project_context> in systemText; stripping it keeps file updates from appearing twice.
	fs.appendFileSync(path.join(h.workspace("main"), "MEMORY.md"), "- Now drinks coffee.\n");
	fs.writeFileSync(path.join(h.home, "shared", "principles.md"), "# Principles\n- Rule beta.\n");
	fs.writeFileSync(path.join(h.workspace("main"), "TOOLS.md"), "# Tools\n- Prefer rg.\n");
	fs.unlinkSync(path.join(h.workspace("main"), "SOUL.md"));
	await h.pine.agents.refreshSessions();

	// Turn 3: active ACP session receives every file change exactly once without opening a new session.
	assert.equal((await say(`THREE ${acp([{ say: "ok3" }])}`)).status, "done");
	const p3 = prompts()[2].text;
	assert.equal(countOf(p3, "Now drinks coffee."), 1, "MEMORY.md append delivered once");
	assert.equal(countOf(p3, "Rule beta."), 1, "rewritten context file delivered once (not duplicated by reload)");
	assert.equal(countOf(p3, "Prefer rg."), 1, "new file delivered once");
	assert.equal(countOf(p3, "SOUL.md"), 1, "deleted file reported once");
	assert.equal(countOf(p3, "Warm tone."), 0, "deleted file body not echoed");
	assert.equal(record(h).filter((e) => e.kind === "new").length, 1, "active session stayed open");

	// Turn 4: no further edits -> nothing repeated.
	assert.equal((await say(`FOUR ${acp([{ say: "ok4" }])}`)).status, "done");
	for (const tok of ["<pine-note>", "drinks coffee", "Rule beta", "Prefer rg", "SOUL.md"]) {
		assert.equal(countOf(prompts()[3].text, tok), 0, `${tok} not repeated`);
	}

	// Turn 5-6: self-write via write tool is not echoed back on the next turn.
	const memPath = path.join(h.workspace("main"), "MEMORY.md");
	assert.equal(
		(await say(`FIVE ${acp([{ call: "write", args: { path: memPath, content: "# Memory\n- Likes tea.\n- Now drinks coffee.\n- Self-written fact.\n" } }, { say: "saved" }])}`)).status,
		"done",
	);
	assert.equal((await say(`SIX ${acp([{ say: "ok6" }])}`)).status, "done");
	assert.equal(countOf(prompts().at(-1).text, "Self-written fact."), 0);

	// Opening a folder with a long AGENTS.md delivers the folder's full rules once; leaving names the folder file, not the agent's own.
	await h.pine.agents.setFolder("main", "s", projDir);
	assert.equal((await say(`SEVEN ${acp([{ say: "ok7" }])}`)).status, "done");
	const p7 = prompts().at(-1).text;
	assert.equal(countOf(p7, "FOLDER-RULE-99"), 1, "folder AGENTS.md delivered once");
	assert.equal(countOf(p7, "FOLDER-TAIL-99"), 1, "long folder AGENTS.md not truncated at 1500 chars on ACP");
	assert.ok(p7.includes(`AGENTS.md in ${projDir}`), "folder AGENTS.md identifies its folder");
	assert.equal((await say(`EIGHT ${acp([{ say: "ok8" }])}`)).status, "done");
	assert.equal(countOf(prompts().at(-1).text, "FOLDER-RULE-99"), 0, "folder AGENTS.md not repeated");
	assert.equal(countOf(prompts().at(-1).text, "FOLDER-TAIL-99"), 0, "folder AGENTS.md tail not repeated");

	await h.pine.agents.setFolder("main", "s", null);
	assert.equal((await say(`NINE ${acp([{ say: "ok9" }])}`)).status, "done");
	const p9 = prompts().at(-1).text;
	assert.equal(countOf(p9, "AGENTS.md"), 1, "removed folder AGENTS.md reported once");
	assert.ok(p9.includes(`The AGENTS.md in ${projDir} is gone`), "removal names the folder file rather than the agent's own AGENTS.md");
	assert.ok(!p9.includes("Your AGENTS.md is gone"), "agent's own AGENTS.md is not reported gone");
	assert.equal(countOf(p9, "FOLDER-RULE-99"), 0);
	assert.equal((await say(`TEN ${acp([{ say: "ok10" }])}`)).status, "done");
	assert.equal(countOf(prompts().at(-1).text, "AGENTS.md"), 0);
});

test("acp: systemDelta returns undefined when unchanged and isolates added, removed, and replaced lines", () => {
	assert.equal(systemDelta("LINE_A\nLINE_B", "LINE_A\nLINE_B"), undefined);
	assert.equal(systemDelta("LINE_A\n\nLINE_B", "LINE_A\nLINE_B"), undefined, "blank-line-only change is ignored");

	const added = systemDelta("LINE_A\nLINE_B", "LINE_A\nLINE_B\nLINE_C")!;
	assert.ok(added.includes("LINE_C") && !added.includes("LINE_A") && !added.includes("LINE_B"));

	const removed = systemDelta("LINE_A\nLINE_B\nLINE_C", "LINE_A\nLINE_C")!;
	assert.ok(removed.includes("LINE_B") && !removed.includes("LINE_A") && !removed.includes("LINE_C"));

	const replaced = systemDelta("LINE_A\nLINE_OLD\nLINE_C", "LINE_A\nLINE_NEW\nLINE_C")!;
	assert.ok(replaced.includes("LINE_OLD") && replaced.includes("LINE_NEW") && !replaced.includes("LINE_A") && !replaced.includes("LINE_C"));

	assert.ok(systemDelta(undefined, "LINE_FRESH")?.includes("LINE_FRESH"));
	assert.ok(Boolean(systemDelta(undefined, "")));
});

test("acp: dynamic before_agent_start updates and offline file edits reach active and resumed sessions once", { skip }, async (t) => {
	const extPath = "ext/dynamic.mjs";
	const stateFile = "dynamic-state.txt";
	const h = await harness({
		files: {
			...acpFiles({}, { ACP_STANDIN_NO_SYSTEM: "1" }),
			"shared/principles.md": "# Principles\n- Rule v1.\n",
			[stateFile]: "TICKET-1",
			[extPath]: `import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
export default function (pi) {
	const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "${stateFile}");
	pi.on("before_agent_start", async (e) => ({ systemPrompt: e.systemPrompt + "\\n\\n<live-tickets>\\n" + fs.readFileSync(file, "utf8").trim() + "\\n</live-tickets>" }));
}
`,
		},
		agents: {
			main: {
				agent: { model: "acp-standin/default", context: ["../../shared/principles.md"], extensions: [`../../${extPath}`] },
				files: { "MEMORY.md": "# Memory\n- Baseline.\n" },
			},
		},
	});
	t.after(() => h.close());
	const say = (text: string) => h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: text });
	const prompts = () => record(h).filter((e) => e.kind === "prompt");

	// Turn 1: baseline files and dynamic block arrive once.
	assert.equal((await say(`ONE ${acp([{ say: "ok1" }])}`)).status, "done");
	assert.equal(countOf(prompts()[0].text, "TICKET-1"), 1);
	assert.equal(countOf(prompts()[0].text, "Rule v1."), 1);

	// Turn 2: unchanged dynamic block sends nothing.
	assert.equal((await say(`TWO ${acp([{ say: "ok2" }])}`)).status, "done");
	assert.equal(countOf(prompts()[1].text, "TICKET-1"), 0);
	assert.equal(countOf(prompts()[1].text, "Rule v1."), 0);

	// Turn 3-4: dynamic before_agent_start change reaches active session once.
	fs.writeFileSync(path.join(h.home, stateFile), "TICKET-2");
	assert.equal((await say(`THREE ${acp([{ say: "ok3" }])}`)).status, "done");
	assert.equal(countOf(prompts()[2].text, "TICKET-2"), 1);
	assert.equal(countOf(prompts()[2].text, "Rule v1."), 0);

	assert.equal((await say(`FOUR ${acp([{ say: "ok4" }])}`)).status, "done");
	assert.equal(countOf(prompts()[3].text, "TICKET-2"), 0);

	// Restart with nothing changed: resumed session stays quiet.
	await h.restart();
	assert.equal((await say(`FIVE ${acp([{ say: "ok5" }])}`)).status, "done");
	assert.equal(record(h).filter((e) => e.kind === "resume").length, 1);
	for (const tok of ["<pine-note>", "Baseline.", "Rule v1.", "TICKET-2"]) {
		assert.equal(countOf(prompts()[4].text, tok), 0, `${tok} quiet on unchanged resume`);
	}

	// Restart with file edits and dynamic extension update made while stopped: each delivered once without duplication.
	await h.restart();
	fs.appendFileSync(path.join(h.workspace("main"), "MEMORY.md"), "- Added offline.\n");
	fs.writeFileSync(path.join(h.home, "shared", "principles.md"), "# Principles\n- Rule v2.\n");
	fs.writeFileSync(path.join(h.home, stateFile), "TICKET-3");
	assert.equal((await say(`SIX ${acp([{ say: "ok6" }])}`)).status, "done");
	const p6 = prompts()[5].text;
	assert.equal(record(h).filter((e) => e.kind === "resume").length, 2);
	assert.equal(countOf(p6, "Added offline."), 1, "offline MEMORY.md edit delivered once");
	assert.equal(countOf(p6, "Rule v2."), 1, "offline context-file edit delivered once");
	assert.equal(countOf(p6, "TICKET-3"), 1, "offline before_agent_start edit delivered once");

	// Turn 7: unchanged after resumed delivery stays quiet.
	assert.equal((await say(`SEVEN ${acp([{ say: "ok7" }])}`)).status, "done");
	for (const tok of ["<pine-note>", "Added offline.", "Rule v2.", "TICKET-3"]) {
		assert.equal(countOf(prompts()[6].text, tok), 0, `${tok} not repeated after resume`);
	}
});

test("acp: systemPrompt-capable harness receives active deltas once and refreshes via session/resume without duplication", { skip }, async (t) => {
	const extPath = "ext/dynamic.mjs";
	const stateFile = "dynamic-state.txt";
	const h = await harness({
		files: {
			...acpFiles(),
			[stateFile]: "TICKET-A",
			[extPath]: `import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
export default function (pi) {
	const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "${stateFile}");
	pi.on("before_agent_start", async (e) => ({ systemPrompt: e.systemPrompt + "\\n\\n<live-tickets>\\n" + fs.readFileSync(file, "utf8").trim() + "\\n</live-tickets>" }));
}
`,
		},
		agents: {
			main: {
				agent: { model: "acp-standin/default", extensions: [`../../${extPath}`] },
				files: { "MEMORY.md": "# Memory\n- Baseline.\n" },
			},
		},
	});
	t.after(() => h.close());
	const say = (text: string) => h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: text });
	const prompts = () => record(h).filter((e) => e.kind === "prompt");

	// Turn 1: systemPrompt goes in session/new, not duplicated in prompt text.
	assert.equal((await say(`ONE ${acp([{ say: "ok1" }])}`)).status, "done");
	assert.ok(record(h).find((e) => e.kind === "new")?.systemPrompt?.content?.[0]?.text.includes("TICKET-A"));
	assert.equal(countOf(prompts()[0].text, "TICKET-A"), 0);

	// Turn 2: active session receives dynamic delta and MEMORY.md edit once.
	fs.writeFileSync(path.join(h.home, stateFile), "TICKET-B");
	fs.appendFileSync(path.join(h.workspace("main"), "MEMORY.md"), "- Mid-session note.\n");
	assert.equal((await say(`TWO ${acp([{ say: "ok2" }])}`)).status, "done");
	assert.equal(countOf(prompts()[1].text, "TICKET-B"), 1);
	assert.equal(countOf(prompts()[1].text, "Mid-session note."), 1);

	// Restart with offline dynamic update: session/resume carries the new systemPrompt, so prompt does not repeat it.
	await h.restart();
	fs.writeFileSync(path.join(h.home, stateFile), "TICKET-C");
	assert.equal((await say(`THREE ${acp([{ say: "ok3" }])}`)).status, "done");
	const resumed = record(h).filter((e) => e.kind === "resume");
	assert.equal(resumed.length, 1);
	assert.ok(resumed[0].systemPrompt?.content?.[0]?.text.includes("TICKET-C"));
	assert.equal(countOf(prompts()[2].text, "TICKET-C"), 0, "systemPrompt-capable resume does not duplicate dynamic block in prompt");
});

test("acp: idle timer does not kill harness while a released STILL_RUNNING tool is in flight, and re-arms on completion and cancel", { skip }, async (t) => {
	// Custom ACP harness: on prompt 1 calls write (blocked on approval), receives STILL_RUNNING when
	// toolPatienceSec fires, and ends prompt 1 immediately so prompting=false and held.size=0 while
	// sess.released still tracks the running write tool.
	const script = `
		const fs = require("node:fs");
		const path = require("node:path");
		const home = process.env.HOME || ".";
		const rec = (w) => fs.appendFileSync(path.join(home, "record.jsonl"), JSON.stringify(w) + "\\n");
		const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
		const update = (sid, u) => send({ method: "session/update", params: { sessionId: sid, update: u } });
		let buf = "";
		let mcpServer = null;
		let promptNum = 0;
		async function mcpCall(name, args) {
			const headers = { "Content-Type": "application/json" };
			for (const h of mcpServer.headers || []) headers[h.name] = h.value;
			const res = await fetch(mcpServer.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
			return (await res.json()).result;
		}
		async function handle(msg) {
			const p = msg.params || {};
			if (msg.method === "initialize") {
				rec({ kind: "init" });
				return { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: { image: true }, mcpCapabilities: { http: true }, sessionCapabilities: { systemPrompt: { mode: { override: {} } }, close: {} } }, authMethods: [] };
			}
			if (msg.method === "session/new") {
				mcpServer = (p.mcpServers || [])[0];
				return { sessionId: "s-idle", configOptions: [] };
			}
			if (msg.method === "session/prompt") {
				promptNum++;
				const text = (p.prompt || []).map((b) => b.text || "").join("\\n");
				rec({ kind: "prompt", n: promptNum, text });
				if (promptNum === 1) {
					const r = await mcpCall("write", { path: "released.txt", content: "OK" });
					rec({ kind: "mcp-result", text: (r.content || []).map((c) => c.text).join("\\n") });
					return { stopReason: "end_turn" };
				}
				update(p.sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "DONE:" + promptNum } });
				return { stopReason: "end_turn" };
			}
			return {};
		}
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (c) => {
			buf += c;
			for (let i = buf.indexOf("\\n"); i >= 0; i = buf.indexOf("\\n")) {
				const line = buf.slice(0, i).trim();
				buf = buf.slice(i + 1);
				if (!line) continue;
				const msg = JSON.parse(line);
				if (msg.method) handle(msg).then((result) => msg.id != null && send({ id: msg.id, result: result ?? null }), (e) => msg.id != null && send({ id: msg.id, error: { code: -32603, message: String(e) } }));
			}
		});
	`;
	const files = {
		"acp/acp.json": JSON.stringify({
			idleMinutes: 0.001, // 60 ms
			harnesses: { slowidle: { name: "Slow Idle", dir: path.dirname(STANDIN), command: process.execPath, args: ["-e", script], toolPatienceSec: 0.1 } },
		}),
	};
	const h = await harness({ files, agents: { main: { agent: { model: "acp-slowidle/default", mode: "manual" } } } });
	t.after(() => h.close());
	const hHome = path.join(h.home, "acp", "slowidle", "home");
	const recOf = () => {
		const f = path.join(hHome, "record.jsonl");
		return fs.existsSync(f) ? fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
	};

	const hasIdleReleased = () => {
		const bySess = (h.pine.agents.acp as any).bySess as Map<string, any>;
		return [...bySess.values()].some((s) => !s.prompting && s.held.size === 0 && s.released.size === 1);
	};

	// Case 1: released STILL_RUNNING tool keeps harness alive past idleMinutes, then normal completion re-arms idle kill.
	const t1 = h.pine.agents.submit({ agent: "main", session: "s", trust: "owner", prompt: "run slow write" });
	await until(() => h.pine.approvals.pending().length > 0, 5000, "write awaits approval");
	await until(() => recOf().some((e) => e.kind === "mcp-result" && /still running/i.test(e.text)), 5000, "toolPatienceSec released held call");
	await until(hasIdleReleased, 5000, "prompt 1 ended with released tool still in flight");
	assert.deepEqual(h.pine.agents.acp.running(), ["slowidle"]);
	// Wait past the 60ms idle window while the released write tool is still blocked on approval.
	await new Promise((r) => setTimeout(r, 150));
	assert.deepEqual(h.pine.agents.acp.running(), ["slowidle"], "harness must not be idle-killed while a released tool is still in flight");

	// Approve the tool; prompt 2 finishes on the same process, then idleMinutes kills the now-idle harness.
	await h.pine.approvals.decide(h.pine.approvals.pending()[0].id, true, "test");
	const r1 = await h.pine.agents.wait(t1.id);
	assert.equal(r1.status, "done", r1.error ?? "expected done");
	assert.equal(recOf().filter((e) => e.kind === "init").length, 1, "completed on the original ACP process without respawn");
	await until(() => h.pine.agents.acp.running().length === 0, 5000, "idle timer kills harness once released tool and follow-up turn finish");

	// Case 2: cancelling a task while a released tool is in flight clears sess.released and re-arms the idle timer.
	const t2 = h.pine.agents.submit({ agent: "main", session: "s2", trust: "owner", prompt: "run slow write 2" });
	await until(() => h.pine.approvals.pending().length > 0, 5000, "second write awaits approval");
	await until(() => recOf().filter((e) => e.kind === "mcp-result" && /still running/i.test(e.text)).length >= 2, 5000, "second call released");
	await until(hasIdleReleased, 5000, "second prompt ended with released tool still in flight");
	assert.deepEqual(h.pine.agents.acp.running(), ["slowidle"]);
	h.pine.agents.cancel(t2.id);
	const r2 = await h.pine.agents.wait(t2.id);
	assert.equal(r2.status, "cancelled");
	await until(() => h.pine.agents.acp.running().length === 0, 5000, "idle timer kills harness after cancelling a released tool");
});

test("resolveToolDeclarations passes { tools } without messages through onPayload", async () => {
	const base = [{ name: "pine_sources", description: "short", parameters: { type: "object", properties: {}, additionalProperties: true } }] as any[];
	assert.deepEqual(await resolveToolDeclarations(base, undefined, {} as any), base);
	let seen: any;
	const resolved = await resolveToolDeclarations(
		base,
		(payload) => {
			seen = payload;
			return {
				tools: [
					{
						name: "pine_sources",
						description: "expanded description",
						input_schema: { type: "object", properties: { action: { type: "string", enum: ["subscribe"] } }, required: ["action"] },
					},
				],
			};
		},
		{} as any,
	);
	assert.equal("messages" in seen, false, "synthetic payload omits messages so steady()/slotted() no-op");
	assert.equal(resolved[0].description, "expanded description");
	assert.deepEqual((resolved[0].parameters as any).required, ["action"]);
	assert.deepEqual((resolved[0].parameters as any).properties.action.enum, ["subscribe"]);

	// In-place mutation returning undefined is honored.
	const mutated = await resolveToolDeclarations(
		base,
		(payload: any) => {
			payload.tools[0].description = "mutated in place";
		},
		{} as any,
	);
	assert.equal(mutated[0].description, "mutated in place");

	// Throwing hook falls back to raw tools and notifies onError.
	let caught: unknown;
	const fallback = await resolveToolDeclarations(
		base,
		() => {
			throw new Error("boom");
		},
		{} as any,
		(err) => {
			caught = err;
		},
	);
	assert.equal(fallback, base);
	assert.match(String(caught), /boom/);
});

test("ACP tools/list exposes real family schemas instead of empty placeholders", { skip: skip ?? false }, async (t) => {
	const script = `
		const fs = require("node:fs");
		const path = require("node:path");
		const out = path.join(process.env.HOME, "tools-list.json");
		let buf = "";
		const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
		async function handle(m) {
			if (m.method === "initialize") return { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } };
			if (m.method === "session/new") {
				const url = m.params.mcpServers[0].url;
				const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }) });
				const j = await r.json();
				fs.writeFileSync(out, JSON.stringify(j.result.tools));
				return { sessionId: "s1", models: { currentModelId: "default", availableModels: [{ modelId: "default", name: "Default" }] } };
			}
			if (m.method === "session/prompt") {
				send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } } } });
				return { stopReason: "end_turn" };
			}
		}
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (c) => {
			buf += c;
			for (let i = buf.indexOf("\\n"); i >= 0; i = buf.indexOf("\\n")) {
				const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
				if (!line) continue;
				const msg = JSON.parse(line);
				if (msg.method) handle(msg).then((result) => msg.id != null && send({ id: msg.id, result: result ?? null }), (e) => msg.id != null && send({ id: msg.id, error: { code: -32603, message: String(e) } }));
			}
		});
	`;
	const files = {
		"acp/acp.json": JSON.stringify({ harnesses: { schemaprobe: { name: "Schema Probe", dir: path.dirname(STANDIN), command: process.execPath, args: ["-e", script] } } }),
	};
	const h = await harness({ files, agents: { main: { agent: { model: "acp-schemaprobe/default" } } } });
	t.after(() => h.close());
	const task = h.pine.agents.submit({ agent: "main", session: "s", trust: "owner", prompt: "hi" });
	const res = await h.pine.agents.wait(task.id);
	assert.equal(res.status, "done", res.error ?? "expected done");
	const listed = JSON.parse(fs.readFileSync(path.join(h.home, "acp", "schemaprobe", "home", "tools-list.json"), "utf8")) as Array<{ name: string; inputSchema: any }>;
	const lists = listed.find((x) => x.name === "pine_list");
	const sources = listed.find((x) => x.name === "pine_sources");
	assert.ok(lists, "pine_list declared");
	assert.ok(sources, "pine_sources declared");
	assert.ok(lists.inputSchema.properties?.what, "pine_list has real 'what' property instead of empty {}");
	assert.deepEqual(lists.inputSchema.required, ["what"]);
	assert.ok(sources.inputSchema.properties?.action, "pine_sources has real 'action' property instead of empty {}");
	assert.deepEqual(sources.inputSchema.required, ["action"]);
});

test("acp: tools/list strips regex pattern and patternProperties without touching properties named pattern or data keywords", { skip }, async (t) => {
	const raw = {
		type: "object",
		properties: {
			merchantKey: { type: "string", pattern: "^(?:entity:[a-z]+|descriptor:(?! )[^\\p{Ll}]+)$" },
			// Property literally named "pattern" (like grep/find) must stay untouched.
			pattern: { type: "string", description: "regex to search for" },
			nested: { allOf: [{ type: "string", pattern: "(?<=a)b" }] },
			meta: { type: "object", patternProperties: { "^(?!_).*": { type: "string" } }, additionalProperties: false },
			sample: { type: "object", default: { pattern: "(?!keep-data)" }, enum: [{ pattern: "(?!keep-enum)" }] },
		},
	};
	const clean = sanitizeAcpSchema(raw) as any;
	assert.equal(clean.properties.merchantKey.pattern, undefined);
	assert.equal(clean.properties.merchantKey.type, "string");
	assert.deepEqual(clean.properties.pattern, { type: "string", description: "regex to search for" });
	assert.equal(clean.properties.nested.allOf[0].pattern, undefined);
	assert.equal(clean.properties.meta.patternProperties, undefined);
	assert.equal(clean.properties.meta.additionalProperties, undefined);
	assert.deepEqual(clean.properties.sample.default, { pattern: "(?!keep-data)" });
	assert.deepEqual(clean.properties.sample.enum, [{ pattern: "(?!keep-enum)" }]);
	assert.equal(raw.properties.merchantKey.pattern, "^(?:entity:[a-z]+|descriptor:(?! )[^\\p{Ll}]+)$", "input schema not mutated");

	const extPath = "ext/re2.mjs";
	const ext = `export default function (pi) {
	pi.registerTool({
		name: "re2_lookup",
		label: "Lookup",
		description: "Lookup entity.",
		parameters: {
			type: "object",
			properties: {
				merchantKey: { type: "string", pattern: "^(?:entity:[a-z]+|descriptor:(?! )[^\\\\p{Ll}]+)$" },
				pattern: { type: "string", description: "search regex" },
			},
		},
		execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
	});
}
`;
	const h = await harness({
		files: { ...acpFiles(), [extPath]: ext },
		agents: { main: { agent: { model: "acp-standin/fast", mode: "auto", extensions: [`../../${extPath}`] } } },
	});
	t.after(() => h.close());

	const r = await h.pine.agents.wait(h.pine.agents.submit({ agent: "main", session: "s", trust: "owner", prompt: acp([{ list: "full" }, { say: "listed" }]) }).id);
	assert.equal(r.status, "done", r.error ?? "expected done");
	const tool = record(h).find((e) => e.kind === "tools")?.tools?.find((x: any) => x.name === "re2_lookup");
	assert.ok(tool, "re2_lookup present in tools/list");
	assert.equal(tool.inputSchema?.properties?.merchantKey?.pattern, undefined);
	assert.equal(tool.inputSchema?.properties?.pattern?.description, "search regex");
});

test("acp: replay transcript is bounded, starts on a user turn, clamps oversized summaries/messages, and gates read_conversation hint", () => {
	const user = (text: string) => ({ role: "user" as const, content: [{ type: "text" as const, text }], timestamp: 0 });
	const you = (text: string) => ({ role: "assistant" as const, content: [{ type: "text" as const, text }], timestamp: 0 }) as any;
	const summary = user("The conversation history before this point was compacted into the following summary:\n\n<summary>\nSUMMARY-OF-OLD\n</summary>");
	const long = Array.from({ length: 6000 }, (_, i) => (i % 2 ? you(`answer ${i} ${"x".repeat(1000)}`) : user(`ask ${i} ${"y".repeat(1000)}`)));
	const told = transcript([summary, ...long, user("NEWEST-ASK")], 50_000, "main");
	assert.ok(told.length <= 50_000 + 200, `bounded: ${told.length}`);
	assert.ok(told.startsWith("[user]\nThe conversation history before this point was compacted"), "pi's summary comes first");
	assert.match(told, /SUMMARY-OF-OLD[\s\S]*read_conversation with name "main" and "before"[\s\S]*NEWEST-ASK$/, "then what is left out, then the newest");
	assert.doesNotMatch(told, /ask 0 /, "the oldest is left out");
	// After the gap notice, replay starts on a user turn rather than an orphaned assistant answer.
	const afterGap = told.slice(told.indexOf('read_conversation with name "main" and "before" reads further back.\n\n') + 'read_conversation with name "main" and "before" reads further back.\n\n'.length);
	assert.ok(afterGap.startsWith("[user]\n"), `starts on user turn, got: ${afterGap.slice(0, 40)}`);

	// Sessions without read_conversation omit the tool hint.
	const noRecall = transcript([summary, ...long, user("NEWEST-ASK")], 50_000);
	assert.doesNotMatch(noRecall, /read_conversation/);

	// An oversized compaction summary is clamped so it never starves the newest messages.
	const hugeSummary = user(`The conversation history before this point was compacted: ${"s".repeat(20_000)} END-SUM`);
	const withHugeSummary = transcript([hugeSummary, user("OLD"), user("LATEST-TURN")], 2000, "main");
	assert.ok(withHugeSummary.length <= 2200 && withHugeSummary.includes("END-SUM") && withHugeSummary.endsWith("LATEST-TURN"), withHugeSummary.slice(0, 120));

	// A single newest message over the whole budget is clamped with head + tail without splitting surrogate pairs.
	const huge = transcript([user("OLD"), user(`HEAD-${"😀".repeat(5_000)}-TAIL`)], 1000, "main");
	assert.ok(huge.length < 1200 && huge.includes("[user]\nHEAD-") && huge.includes("[…]") && huge.endsWith("-TAIL") && !huge.includes("OLD"), huge.slice(0, 80));
	assert.doesNotMatch(huge, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/, "clamped message has no lone UTF-16 surrogates");
	// What fits is told whole, as before.
	assert.equal(transcript([user("a"), you("b")], 1000, "main"), "[user]\na\n\n[you]\nb");
});

test("acp: replay budget scales to the target model's learned window and ignores stale windows from other models", () => {
	assert.equal(replayChars(undefined), DEFAULT_REPLAY_CHARS);
	assert.equal(replayChars(0), DEFAULT_REPLAY_CHARS);
	assert.equal(replayChars(8_000), 6_000);
	assert.equal(replayChars(128_000), 96_000);
	assert.equal(replayChars(200_000), 150_000);
	assert.equal(replayChars(1_000_000), MAX_REPLAY_CHARS);

	const notes = {
		old: { at: 100, model: "big-model", context: { window: 1_000_000 } },
		newer: { at: 200, model: "small-model", context: { window: 128_000 } },
		updated: { at: 300, model: "big-model", context: { window: 512_000 } },
	};
	assert.equal(windowOf(notes, "big-model"), 512_000);
	assert.equal(windowOf(notes, "small-model"), 128_000);
	assert.equal(windowOf(notes, "unseen-model"), undefined);
	assert.equal(windowOf(notes, "default"), undefined);
	assert.equal(replayChars(windowOf(notes, "unseen-model")), DEFAULT_REPLAY_CHARS);
});

test("acp: switching models clears stale context before saving session notes and bounds replay to the target model's learned window", { skip }, async (t) => {
	const h = await harness({
		files: acpFiles(),
		agents: { main: { agent: { model: "acp-standin/smart" } } },
	});
	t.after(() => h.close());

	// Turn 1 on "smart" learns a 200k window and records it in sessions.json.
	const r1 = await h.pine.agents.run({
		agent: "main",
		session: "s",
		trust: "owner",
		prompt: `one ${acp([{ usage: { used: 10_000, size: 200_000 } }, { say: "smart-ok" }])}`,
	});
	assert.equal(r1.status, "done", r1.error ?? "");
	const notesPath = path.join(h.home, "acp", "standin", "sessions.json");
	const after1 = JSON.parse(fs.readFileSync(notesPath, "utf8")) as Record<string, { model?: string; context?: { window: number } }>;
	assert.equal(windowOf(after1 as any, "smart"), 200_000);

	// Switch the same session to "fast" without emitting a usage_update: "smart"'s 200k window must not leak onto "fast".
	await h.pine.agents.setSessionModel("main", "s", "acp-standin/fast");
	const r2 = await h.pine.agents.run({
		agent: "main",
		session: "s",
		trust: "owner",
		prompt: `two ${acp([{ say: "fast-ok" }])}`,
	});
	assert.equal(r2.status, "done", r2.error ?? "");
	const after2 = JSON.parse(fs.readFileSync(notesPath, "utf8")) as Record<string, { model?: string; context?: { window: number } }>;
	assert.equal(windowOf(after2 as any, "fast"), undefined, "switching models must not persist the previous model's window under the new model");
	const stats = h.pine.tasks.get(r2.id)!.meta.stats;
	assert.equal(stats?.context, undefined, "stale context from previous model is cleared on model switch");

	// Teach "fast" a small 4k window (~3,000 char replay budget), then corrupt the resume print and restart so a fresh session replays using the persisted window.
	const r3 = await h.pine.agents.run({
		agent: "main",
		session: "s",
		trust: "owner",
		prompt: `three ${"A".repeat(4_000)} ${acp([{ usage: { used: 1_000, size: 4_000 } }, { say: "B".repeat(4_000) }])}`,
	});
	assert.equal(r3.status, "done", r3.error ?? "");
	const notes = JSON.parse(fs.readFileSync(notesPath, "utf8")) as Record<string, any>;
	for (const n of Object.values(notes)) n.print = "mismatch";
	fs.writeFileSync(notesPath, JSON.stringify(notes));
	await h.restart();

	const r4 = await h.pine.agents.run({
		agent: "main",
		session: "s",
		trust: "owner",
		prompt: `four ${acp([{ say: "replayed" }])}`,
	});
	assert.equal(r4.status, "done", r4.error ?? "");
	const lastPrompt = record(h).filter((e) => e.kind === "prompt").at(-1);
	assert.ok(lastPrompt?.text?.includes("You are taking up a conversation"), "fresh session received a replay block");
	assert.match(lastPrompt.text, /earlier message.*left out here/, "replay truncated using fast's learned 4k window");
	assert.ok(lastPrompt.text.length < 4_500, `replay stayed within fast's 4k-window budget, got ${lastPrompt.text.length}`);
});

test("acp: harnessExecutorError matches Antigravity executor and execution errors without thinking or tool calls", () => {
	const errText = '⚠ agent executor error: building toolbox: tool "mcp_pine_demo" advertises an invalid parameter schema';
	const streamErr =
		"Agent execution error: iterateResponseStream: invalid stream chunk: HTTP/1.0 502 Bad Gateway\r\n" +
		"Server: BaseHTTP/0.6 Python/3.14.8\r\n" +
		"Date: Thu, 10 Dec 2026 07:35:12 GMT\r\n" +
		"Content-Type: text/plain; charset=utf-8\r\n" +
		"Content-Length: 20";
	assert.equal(harnessExecutorError([{ type: "text", text: errText }], "antigravity-acp"), 'agent executor error: building toolbox: tool "mcp_pine_demo" advertises an invalid parameter schema');
	assert.equal(harnessExecutorError([{ type: "text", text: `⚠️ ${errText.slice(2)}` }], "antigravity-acp"), 'agent executor error: building toolbox: tool "mcp_pine_demo" advertises an invalid parameter schema');
	assert.equal(harnessExecutorError([{ type: "text", text: streamErr }], "antigravity-acp"), streamErr);
	assert.equal(harnessExecutorError([{ type: "text", text: streamErr.replaceAll("\r\n", "\n") }], "antigravity-acp"), streamErr.replaceAll("\r\n", "\n"));
	const connLostErr = "Agent connection was lost and could not be re-established: Failed to rebuild agent: received 1000 (OK); then sent 1000 (OK)";
	assert.equal(harnessExecutorError([{ type: "text", text: connLostErr }], "antigravity-acp"), connLostErr);
	assert.equal(harnessExecutorError([{ type: "text", text: connLostErr }], "claude-acp"), undefined, "non-Antigravity harnesses are not matched for connection-lost errors");
	assert.equal(harnessExecutorError([{ type: "text", text: `The log showed:\n${connLostErr}` }], "antigravity-acp"), undefined);
	assert.equal(harnessExecutorError([{ type: "text", text: "Agent execution error:   " }], "antigravity-acp"), undefined, "empty error body is not matched");
	assert.equal(harnessExecutorError([{ type: "text", text: errText }], "claude-acp"), undefined, "non-Antigravity harnesses are not matched");
	assert.equal(harnessExecutorError([{ type: "text", text: streamErr }], "claude-acp"), undefined, "non-Antigravity harnesses are not matched for execution errors");
	assert.equal(harnessExecutorError([{ type: "thinking", thinking: "explaining the log" }, { type: "text", text: errText }], "antigravity-acp"), undefined);
	assert.equal(harnessExecutorError([{ type: "thinking", thinking: "explaining the log" }, { type: "text", text: streamErr }], "antigravity-acp"), undefined);
	assert.equal(harnessExecutorError([{ type: "toolCall", id: "c1", name: "read", arguments: {} }, { type: "text", text: errText }], "antigravity-acp"), undefined);
	assert.equal(harnessExecutorError([{ type: "text", text: `The log showed:\n${errText}` }], "antigravity-acp"), undefined);
	assert.equal(harnessExecutorError([{ type: "text", text: `The log showed:\n${streamErr}` }], "antigravity-acp"), undefined);
});

test("acp: Antigravity executor errors on end_turn fail the run, close broken sessions, and retry transient ones in place", { skip }, async (t) => {
	const errText = '⚠ agent executor error: building toolbox: tool "mcp_pine_demo" advertises an invalid parameter schema';
	const transientErr =
		"Agent execution error: iterateResponseStream: invalid stream chunk: HTTP/1.0 502 Bad Gateway\r\n" +
		"Server: BaseHTTP/0.6 Python/3.14.8\r\n" +
		"Date: Thu, 10 Dec 2026 07:35:12 GMT\r\n" +
		"Content-Type: text/plain; charset=utf-8\r\n" +
		"Content-Length: 20";
	const files = {
		"acp/acp.json": JSON.stringify({
			harnesses: {
				"antigravity-acp": { name: "Google Antigravity", dir: path.dirname(STANDIN), command: process.execPath, args: [STANDIN] },
			},
		}),
	};
	const h = await harness({
		files,
		agents: {
			main: {
				agent: {
					model: "acp-antigravity-acp/default",
					mode: "auto",
					settings: { retry: { enabled: true, maxRetries: 2, baseDelayMs: 10, maxDelayMs: 20 } },
				},
			},
			noretry: {
				agent: {
					model: "acp-antigravity-acp/default",
					mode: "auto",
					settings: { retry: { enabled: false } },
				},
			},
		},
	});
	t.after(() => h.close());
	const agyRecord = () => {
		const f = path.join(h.home, "acp", "antigravity-acp", "home", "record.jsonl");
		return fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
	};
	const turnsDirective = (turns: unknown[][]) => `<<ACP ${JSON.stringify({ turns }).replaceAll(">", "\\u003e")}>>`;

	// 1. Fatal executor error on end_turn fails AND closes the broken session so the next turn opens fresh.
	const r1 = await h.pine.agents.wait(h.pine.agents.submit({ agent: "main", session: "s1", trust: "owner", prompt: acp([{ say: errText }]) }).id);
	assert.equal(r1.status, "failed");
	assert.match(r1.error ?? "", /agent executor error: building toolbox/);
	const openedAfter1 = agyRecord().filter((e) => e.kind === "new").map((e) => e.session);
	assert.equal(openedAfter1.length, 1);
	assert.ok(agyRecord().some((e) => e.kind === "close" && e.session === openedAfter1[0]), "broken harness session was closed");

	const r1Next = await h.pine.agents.wait(h.pine.agents.submit({ agent: "main", session: "s1", trust: "owner", prompt: acp([{ say: "recovered" }]) }).id);
	assert.equal(r1Next.status, "done", r1Next.error ?? "expected recovery on fresh session");
	assert.equal(r1Next.text, "recovered");
	const openedAfterNext = agyRecord().filter((e) => e.kind === "new").map((e) => e.session);
	assert.equal(openedAfterNext.length, 2, "next turn opened a fresh harness session instead of reusing the broken one");

	// 2. Negative test: a normal reply quoting the error string still succeeds.
	const r2 = await h.pine.agents.wait(h.pine.agents.submit({ agent: "main", session: "s2", trust: "owner", prompt: acp([{ say: `Seen in log: ${errText}` }]) }).id);
	assert.equal(r2.status, "done", r2.error ?? "expected done");

	// 3. Sub-agent: a child whose harness hits an executor error reports failed (not done) to the parent.
	const childTask = `child ${acp([{ say: errText }])}`;
	const r3 = await h.pine.agents.wait(
		h.pine.agents.submit({
			agent: "main",
			session: "s3",
			trust: "owner",
			prompt: acp([{ call: "subagent", args: { tasks: [childTask] } }, { say: "PARENT:{{result}}" }]),
		}).id,
	);
	assert.equal(r3.status, "done", r3.error ?? "expected parent done");
	assert.match(r3.text ?? "", /Sub-task 1: failed/i);
	assert.match(r3.text ?? "", /agent executor error: building toolbox/);

	// 4. Retryable multi-line Agent execution error (502): pi retries automatically on the same open harness session.
	const before4 = agyRecord().length;
	const r4 = await h.pine.agents.wait(
		h.pine.agents.submit({
			agent: "main",
			session: "s4",
			trust: "owner",
			prompt: `do the thing ${turnsDirective([[{ say: transientErr }], [{ say: "recovered after 502" }]])}`,
		}).id,
	);
	assert.equal(r4.status, "done", r4.error ?? "expected auto-retry recovery");
	assert.equal(r4.text, "recovered after 502");
	const rec4 = agyRecord().slice(before4);
	const opened4 = rec4.filter((e) => e.kind === "new").map((e) => e.session);
	assert.equal(opened4.length, 1, "transient 502 error kept the single harness session open across retry");
	assert.equal(rec4.filter((e) => e.kind === "close" && e.session === opened4[0]).length, 0, "transient 502 error did not close the harness session");
	assert.equal(rec4.filter((e) => e.kind === "prompt" && e.session === opened4[0]).length, 2, "pi retried the prompt on the same session");

	// 5. Mid-turn 502 after a tool call on a fresh session: retry reuses the open session and delivers the tool result without replaying history.
	const before5 = agyRecord().length;
	const r5 = await h.pine.agents.wait(
		h.pine.agents.submit({
			agent: "main",
			session: "s5",
			trust: "owner",
			prompt: `check manual ${acp([{ call: "manual", args: { search: "acp" }, asks: true }, { say: transientErr }])}`,
		}).id,
	);
	assert.equal(r5.status, "done", r5.error ?? "expected mid-turn auto-retry recovery");
	const rec5 = agyRecord().slice(before5);
	const opened5 = rec5.filter((e) => e.kind === "new").map((e) => e.session);
	assert.equal(opened5.length, 1, "mid-turn 502 kept the same harness session open");
	assert.equal(rec5.filter((e) => e.kind === "close" && e.session === opened5[0]).length, 0, "mid-turn 502 did not close the session");
	const prompts5 = rec5.filter((e) => e.kind === "prompt" && e.session === opened5[0]);
	assert.equal(prompts5.length, 2, "mid-turn 502 sent a retry prompt on the same session");
	assert.match(prompts5[1].text, /A result of a tool call of yours:/, "retry prompt delivered the tool result");
	assert.ok(!prompts5[1].text.includes("You are taking up a conversation"), "retry prompt did not treat the open session as fresh");

	// 6. When retry is off, a transient 502 still fails as an error (not done) and keeps the session open for the next user turn.
	const before6 = agyRecord().length;
	const r6 = await h.pine.agents.wait(h.pine.agents.submit({ agent: "noretry", session: "s6", trust: "owner", prompt: acp([{ say: transientErr }]) }).id);
	assert.equal(r6.status, "failed");
	assert.match(r6.error ?? "", /Agent execution error: iterateResponseStream.*502 Bad Gateway/);
	const rec6 = agyRecord().slice(before6);
	const opened6 = rec6.filter((e) => e.kind === "new").map((e) => e.session);
	assert.equal(opened6.length, 1);
	assert.equal(rec6.filter((e) => e.kind === "close" && e.session === opened6[0]).length, 0, "transient error left the session open");

	const r6Next = await h.pine.agents.wait(h.pine.agents.submit({ agent: "noretry", session: "s6", trust: "owner", prompt: acp([{ say: "still open" }]) }).id);
	assert.equal(r6Next.status, "done", r6Next.error ?? "expected next turn to reuse open session");
	assert.equal(r6Next.text, "still open");
	assert.equal(agyRecord().slice(before6).filter((e) => e.kind === "new").length, 1, "next turn reused the same open harness session");
});

test("acp: resuming after a MEMORY.md edit without before_agent_start extensions sends no stale memory or bogus systemDelta", { skip }, async (t) => {
	const h = await harness({
		files: acpFiles(),
		agents: {
			main: {
				agent: { model: "acp-standin/default" },
				files: { "MEMORY.md": "# Memory\n- OLD-MEM-FACT.\n" },
			},
		},
	});
	t.after(() => h.close());
	const say = (text: string) => h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: text });

	assert.equal((await say(`ONE ${acp([{ say: "ok1" }])}`)).status, "done");
	await h.restart();
	fs.writeFileSync(path.join(h.workspace("main"), "MEMORY.md"), "# Memory\n- NEW-MEM-FACT.\n");
	assert.equal((await say(`TWO ${acp([{ say: "ok2" }])}`)).status, "done");

	const prompts = record(h).filter((e) => e.kind === "prompt");
	const p2 = prompts[1].text;
	assert.ok(!p2.includes("no longer holds"), `unexpected bogus systemDelta on resume: ${p2}`);
	const resumed = record(h).find((e) => e.kind === "resume");
	const resumedSys = resumed?.systemPrompt?.content?.[0]?.text ?? "";
	assert.ok(resumedSys.includes("NEW-MEM-FACT."), "resumed systemPrompt carries new MEMORY.md");
	assert.ok(!resumedSys.includes("OLD-MEM-FACT."), "resumed systemPrompt does not concatenate stale MEMORY.md");
});

test("acp: fails fast on follow-up tool calls while a STILL_RUNNING tool is in flight and drops stale post-release text", { skip: skip ?? false }, async (t) => {
	const script = `
		const fs = require("node:fs");
		const path = require("node:path");
		const rec = path.join(process.env.HOME, "record.jsonl");
		const log = (o) => fs.appendFileSync(rec, JSON.stringify(o) + "\\n");
		let buf = "";
		let mcpUrl = "";
		let promptNum = 0;
		const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\\n");
		async function callTool(id, name, args) {
			const r = await fetch(mcpUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } }) });
			const j = await r.json();
			return { isError: j.result?.isError === true, text: j.result?.content?.[0]?.text ?? "" };
		}
		async function handle(m) {
			if (m.method === "initialize") return { protocolVersion: 1, agentCapabilities: { mcpCapabilities: { http: true } } };
			if (m.method === "session/new") {
				mcpUrl = m.params.mcpServers[0].url;
				return { sessionId: "s1", models: { currentModelId: "default", availableModels: [{ modelId: "default", name: "Default" }] } };
			}
			if (m.method === "session/prompt") {
				promptNum++;
				if (promptNum === 1) {
					const r1 = await callTool(1, "write", { path: "note.txt", content: "hello" });
					log({ kind: "call1", ...r1 });
					// Disobey STILL_RUNNING and issue a second tool call while pi is still blocked on the first.
					const r2 = await callTool(2, "read", { path: "note.txt" });
					log({ kind: "call2", ...r2 });
					// Emit filler text after STILL_RUNNING before ending turn 1.
					send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "STALE_POST_RELEASE_TEXT" } } } });
					return { stopReason: "end_turn" };
				}
				send({ method: "session/update", params: { sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "CLEAN_FINAL_ANSWER" } } } });
				return { stopReason: "end_turn" };
			}
		}
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (c) => {
			buf += c;
			for (let i = buf.indexOf("\\n"); i >= 0; i = buf.indexOf("\\n")) {
				const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
				if (!line) continue;
				const msg = JSON.parse(line);
				if (msg.method) handle(msg).then((result) => msg.id != null && send({ id: msg.id, result: result ?? null }), (e) => msg.id != null && send({ id: msg.id, error: { code: -32603, message: String(e) } }));
			}
		});
	`;
	const files = {
		"acp/acp.json": JSON.stringify({
			harnesses: { cascade: { name: "Cascade", dir: path.dirname(STANDIN), command: process.execPath, args: ["-e", script], toolPatienceSec: 0.4 } },
		}),
	};
	const h = await harness({ files, agents: { main: { agent: { model: "acp-cascade/default", mode: "manual" } } } });
	t.after(() => h.close());
	const recPath = path.join(h.home, "acp", "cascade", "home", "record.jsonl");
	const recOf = () => (fs.existsSync(recPath) ? fs.readFileSync(recPath, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
	const task = h.pine.agents.submit({ agent: "main", session: "s", trust: "owner", prompt: "run slow write" });
	await until(() => h.pine.approvals.pending().length > 0, 5000, "write awaits approval");
	const hasIdleReleased = () => {
		const bySess = (h.pine.agents.acp as any).bySess as Map<string, any>;
		return [...bySess.values()].some((s) => !s.prompting && s.held.size === 0 && s.released.size === 1);
	};
	await until(() => recOf().some((e) => e.kind === "call2"), 5000, "follow-up call answered");
	await until(hasIdleReleased, 5000, "prompt 1 ended with released tool still in flight");
	const call2 = recOf().find((e) => e.kind === "call2")!;
	assert.equal(call2.isError, true, "unrun follow-up call must return isError: true so the model does not wait for a phantom result");
	assert.match(call2.text, /^Not run:.*end your turn/i);
	await h.pine.approvals.decide(h.pine.approvals.pending()[0].id, true, "test");
	const res = await h.pine.agents.wait(task.id);
	assert.equal(res.status, "done", res.error ?? "expected done");
	assert.equal(res.text?.includes("CLEAN_FINAL_ANSWER"), true);
	assert.equal(res.text?.includes("STALE_POST_RELEASE_TEXT"), false, "stale post-release text from prompt 1 must not leak into prompt 2");
});

test("acp: a program that takes pine's prompt in _meta.antigravity.systemPrompt.append (Antigravity) gets it there on new and resume, and not in the first message", { skip }, async (t) => {
	const h = await harness({
		files: acpFiles({}, { ACP_STANDIN_NO_SYSTEM: "1", ACP_STANDIN_AGY_SYSTEM: "1" }),
		agents: { main: { agent: { model: "acp-standin/default" }, files: { "MEMORY.md": "# Memory\n- Likes tea.\n" } } },
	});
	t.after(() => h.close());
	const say = (text: string) => h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: text });

	assert.equal((await say(`ONE ${acp([{ say: "ok1" }])}`)).status, "done");
	await h.restart();
	assert.equal((await say(`TWO ${acp([{ say: "ok2" }])}`)).status, "done");

	const opened = record(h).find((e) => e.kind === "new");
	const resumed = record(h).find((e) => e.kind === "resume");
	for (const sent of [opened, resumed]) {
		assert.equal(sent.systemPrompt, null, "no ACP systemPrompt the program did not list");
		assert.ok(sent.meta.antigravity.systemPrompt.append.includes("Likes tea."), "pine's prompt in _meta");
		assert.deepEqual(sent.meta.antigravity.enabledTools, [], "PLAIN's own-tools lockdown stays beside it");
		assert.equal(sent.meta.disableBuiltInTools, true);
	}
	assert.equal(countOf(record(h).find((e) => e.kind === "prompt").text, "Likes tea."), 0, "the first message does not repeat pine's prompt");
});

test("acp: when a conversation's agent session is disposed, a program that can close and resume its session is told to close it, and one that cannot keeps it", { skip }, async () => {
	for (const [canClose, env] of [[true, { ACP_STANDIN_SLOW_CLOSE: "1" }], [false, { ACP_STANDIN_NO_CLOSE: "1" }], [false, { ACP_STANDIN_NO_RESUME: "1" }]] as const) {
		const h = await harness({ files: acpFiles({}, env), agents: { main: { agent: { model: "acp-standin/smart", idleMs: "150ms" } } } });
		const say = (text: string) => h.pine.agents.run({ agent: "main", session: "conv", trust: "owner", prompt: text });
		const first = await say(`first ${acp([{ say: "P1" }])}`);
		assert.equal(first.status, "done", first.error ?? "");
		const opened = record(h).find((e) => e.kind === "new")?.session;
		assert.ok(opened, "a session opened");
		await until(() => !h.pine.agents.status().sessions.some((s) => s.agent === "main" && s.session === "conv"), 5000, "the agent session was disposed after idleMs");
		if (canClose) await until(() => record(h).some((e) => e.kind === "close" && e.session === opened), 5000, "the program was told to close the session");
		const second = await say(`second ${acp([{ say: "P2" }])}`);
		assert.equal(second.status, "done", second.error ?? "");
		if (canClose) assert.deepEqual(record(h).filter((e) => e.session === opened && ["close", "closed", "resume"].includes(e.kind)).map((e) => e.kind), ["close", "closed", "resume"], "the next turn takes the session up again once it is closed");
		else assert.deepEqual(record(h).filter((e) => e.kind === "new" || e.kind === "resume" || e.kind === "close").map((e) => e.kind), ["new"], "the next turn goes on in the same open session");
		await h.close();
	}
});

test("acp: a one-off run, or a conversation that is reset, closes its program session and leaves no resume note", { skip }, async (t) => {
	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/smart" } } } });
	t.after(() => h.close());
	const file = path.join(h.home, "acp", "standin", "sessions.json");
	const notes = () => Object.values(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}).map((n: any) => n.session);
	const once = await h.pine.agents.run({ agent: "main", session: "new", trust: "owner", prompt: `once ${acp([{ say: "O" }])}` });
	assert.equal(once.status, "done", once.error ?? "");
	const kept = await h.pine.agents.run({ agent: "main", session: "conv", trust: "owner", prompt: `kept ${acp([{ say: "K" }])}` });
	assert.equal(kept.status, "done", kept.error ?? "");
	const [oneOff, conv] = record(h).filter((e) => e.kind === "new").map((e) => e.session);
	await until(() => record(h).some((e) => e.kind === "closed" && e.session === oneOff), 5000, "the one-off run's session was closed");
	assert.ok(notes().includes(conv) && !notes().includes(oneOff), "a conversation that goes on keeps its note, a one-off run does not");
	await h.pine.agents.resetSession("main", "conv");
	await until(() => record(h).some((e) => e.kind === "closed" && e.session === conv), 5000, "the reset conversation's session was closed");
	assert.ok(!notes().includes(conv), "a reset conversation is never taken up again");
});

test("acp: archive downloads run through undici's fetch with publicOnlyAgent and refuse private https targets with the real cause", { skip }, async (t) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-acp-private-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const regFile = path.join(dir, "registry.json");
	fs.writeFileSync(
		regFile,
		JSON.stringify({
			agents: [
				{
					id: "antigravity-acp",
					name: "Google Antigravity",
					version: "1.0.0",
					distribution: { binary: { [platformKey()]: { archive: "https://127.0.0.1/agy.zip", cmd: "./agy", sha256: "0".repeat(64) } } },
				},
			],
		}),
	);
	process.env.PINE_ACP_REGISTRY = regFile;
	t.after(() => delete process.env.PINE_ACP_REGISTRY);
	const h = await harness({ agents: { main: {} } });
	t.after(() => h.close());
	await assert.rejects(() => acpInstall(h.pine.cfg, "antigravity-acp"), /private address/i, "must reach publicOnlyAgent via undici fetch, not fail with a dispatcher mismatch");
});

test("acp: prefixBlocks merges adjacent text blocks and preserves image blocks in order", () => {
	const img = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
	assert.deepEqual(
		prefixBlocks("[head]", [{ type: "text", text: "line 1" }, { type: "text", text: "line 2" }]),
		[{ type: "text", text: "[head]\nline 1\nline 2" }],
	);
	assert.deepEqual(
		prefixBlocks("[head]", [{ type: "text", text: "before" }, img, { type: "text", text: "after" }]),
		[{ type: "text", text: "[head]\nbefore" }, img, { type: "text", text: "after" }],
	);
	assert.deepEqual(
		prefixBlocks("[head]", [{ type: "text", text: "" }, img]),
		[{ type: "text", text: "[head]" }, img],
	);
});

test("acp: planHeldAnswers preserves steered images, strips unsupported images, and extracts Antigravity images for steering", () => {
	const imgA = { type: "image" as const, data: "AAAA", mimeType: "image/png" };
	const imgB = { type: "image" as const, data: "BBBB", mimeType: "image/jpeg" };

	// Standard harness supporting images: steered image stays in the MCP answer, no concurrent steer.
	const std = planHeldAnswers(
		[{ name: "write", result: { content: [{ type: "text", text: "ok" }] } }],
		[{ type: "text", text: "check this" }, imgA],
		{ supportsImages: true, steerImages: false },
	);
	assert.equal(std.steerBlocks.length, 0);
	assert.deepEqual(std.answers[0].content.filter((b) => b.type === "image"), [imgA]);
	assert.ok(std.answers[0].content.some((b) => b.type === "text" && b.text.includes("check this")));

	// Harness without image capability: steered image is stripped to a text fallback.
	const noImg = planHeldAnswers(
		[{ name: "write", result: { content: [{ type: "text", text: "ok" }] } }],
		[{ type: "text", text: "check this" }, imgA],
		{ supportsImages: false, steerImages: false },
	);
	assert.equal(noImg.steerBlocks.length, 0);
	assert.equal(noImg.answers[0].content.some((b) => b.type === "image"), false);
	assert.ok(noImg.answers[0].content.some((b) => b.type === "text" && b.text.includes("check this")));

	// Antigravity steering on tool-result image: stripped from MCP answer, moved into steerBlocks (with any steered text).
	const agyTool = planHeldAnswers(
		[{ name: "read", result: { content: [{ type: "text", text: "Read image" }, imgA] } }],
		[{ type: "text", text: "also look" }],
		{ supportsImages: true, steerImages: true },
	);
	assert.equal(agyTool.answers[0].content.some((b) => b.type === "image"), false);
	assert.deepEqual(agyTool.steerBlocks.filter((b) => b.type === "image"), [imgA]);
	assert.ok(agyTool.steerBlocks.some((b) => b.type === "text" && b.text.includes("also look")));

	// Antigravity steering on steered user image during a text-only tool: moved into steerBlocks.
	const agySteer = planHeldAnswers(
		[{ name: "write", result: { content: [{ type: "text", text: "ok" }] } }],
		[{ type: "text", text: "bug here" }, imgB],
		{ supportsImages: true, steerImages: true },
	);
	assert.equal(agySteer.answers[0].content.some((b) => b.type === "image"), false);
	assert.deepEqual(agySteer.steerBlocks.filter((b) => b.type === "image"), [imgB]);
	assert.ok(agySteer.steerBlocks.some((b) => b.type === "text" && b.text.includes("bug here")));

	// Antigravity with text-only tool and text-only steer: stays inline, no concurrent steerBlocks.
	const agyText = planHeldAnswers(
		[{ name: "write", result: { content: [{ type: "text", text: "ok" }] } }],
		[{ type: "text", text: "plain note" }],
		{ supportsImages: true, steerImages: true },
	);
	assert.equal(agyText.steerBlocks.length, 0);
	assert.ok(agyText.answers[0].content.some((b) => b.type === "text" && b.text.includes("plain note")));
});

test("acp: canSteerMcpImages enables concurrent steering only for native Antigravity CLI, not legacy agy_acp_server", () => {
	assert.equal(canSteerMcpImages("antigravity-acp", { command: "/opt/acp/antigravity-acp/1.5.29/antigravity", args: ["acp", "--process-per-session"] }), true);
	assert.equal(canSteerMcpImages("antigravity-acp", { command: "C:\\acp\\antigravity-acp\\1.5.29\\cli_windows_x64.exe", args: ["acp", "--process-per-session"] }), true);
	assert.equal(canSteerMcpImages("antigravity-acp", { command: "/opt/acp/antigravity-acp/1.5.25/antigravity", args: ["acp", "--process-per-session", "--app-data-dir", "antigravity-acp"] }), true);
	assert.equal(canSteerMcpImages("antigravity-acp", { command: "/opt/acp/antigravity-acp/1.5.2/agy_acp_server.par", args: [] }), false);
	assert.equal(canSteerMcpImages("antigravity-acp", { command: "/opt/acp/antigravity-acp/1.5.2/agy_acp_server.par", args: ["--uid="] }), false);
	assert.equal(canSteerMcpImages("antigravity-acp", { command: "/opt/acp/antigravity-acp/1.4.5/agy_acp_server", args: [] }), false);
	assert.equal(canSteerMcpImages("antigravity-acp", { command: "C:\\acp\\agy_acp_server.exe", args: ["acp"] }), false);
	assert.equal(canSteerMcpImages("antigravity-acp", undefined), false);
	assert.equal(canSteerMcpImages("claude-acp", { command: "/opt/acp/claude-acp/claude", args: ["acp"] }), false);
});

test("acp: Antigravity PreToolUse hook matcher blocks built-ins while skipping mcp_pine_* and isolating call_mcp_tool", () => {
	const entry = antigravityHooksEntry();
	const denyRe = new RegExp(entry.PreToolUse[0].matcher);
	const lazyRe = new RegExp(entry.PreToolUse[1].matcher);
	assert.equal(entry.PreToolUse[0].matcher, re2NotPrefixOrExact("mcp_pine_", "call_mcp_tool"));
	assert.equal(entry.PreToolUse[0].matcher.includes("(?!"), false, "matcher must be RE2-compatible (no lookahead)");

	for (const tool of ["mcp_pine_read", "mcp_pine_bash", "mcp_pine_mcp__web__search", "mcp_pine_a"]) {
		assert.equal(denyRe.test(tool), false, `deny matcher must skip ${tool}`);
		assert.equal(lazyRe.test(tool), false, `lazy matcher must skip ${tool}`);
	}
	assert.equal(denyRe.test("call_mcp_tool"), false, "call_mcp_tool is handled by the dedicated rule");
	assert.equal(lazyRe.test("call_mcp_tool"), true);

	for (const builtin of [
		"search_web",
		"read_file",
		"write_file",
		"edit_file",
		"run_command",
		"manage_task",
		"manage_subagents",
		"schedule",
		"swarm",
		"invoke_subagent",
		"define_subagent",
		"send_message",
		"run_workflow",
		"ask_question",
		"update_steps",
		"mcp_other_tool",
		"mcp_pine",
		"call_mcp_tool_extra",
		"call_mcp",
	]) {
		assert.equal(denyRe.test(builtin), true, `deny matcher must match ${builtin}`);
		assert.equal(lazyRe.test(builtin), false, `lazy matcher must not match ${builtin}`);
	}
});

test("acp: ensureAntigravityHooks merges hooks.json safely and refuses symlink escapes", (t) => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "pine-agy-hooks-"));
	t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
	const own = path.join(root, "home");
	const outside = path.join(root, "outside");
	fs.mkdirSync(own, { recursive: true });
	fs.mkdirSync(outside, { recursive: true });

	// Fresh home: creates .gemini/config/hooks.json with pine-block-builtins.
	assert.equal(ensureAntigravityHooks(own), true);
	const file = path.join(own, ".gemini", "config", "hooks.json");
	const initial = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.deepEqual(initial["pine-block-builtins"], antigravityHooksEntry());

	// Preserves unrelated hook keys and stays idempotent.
	fs.writeFileSync(file, JSON.stringify({ other: { Stop: [] }, "pine-block-builtins": { stale: true } }));
	assert.equal(ensureAntigravityHooks(own), true);
	const merged = JSON.parse(fs.readFileSync(file, "utf8"));
	assert.deepEqual(merged.other, { Stop: [] });
	assert.deepEqual(merged["pine-block-builtins"], antigravityHooksEntry());

	// Malformed JSON is replaced cleanly so Antigravity's strict loader does not drop the hook.
	fs.writeFileSync(file, "{not-json");
	assert.equal(ensureAntigravityHooks(own), true);
	assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8"))["pine-block-builtins"], antigravityHooksEntry());

	// Security invariant: symlink at hooks.json or parent dir is refused without touching target.
	const target = path.join(outside, "victim.json");
	fs.writeFileSync(target, "ORIGINAL");
	fs.rmSync(file);
	let linked = false;
	try {
		fs.symlinkSync(target, file);
		linked = true;
	} catch {
		// Windows without symlink privilege
	}
	if (linked) {
		assert.equal(ensureAntigravityHooks(own), false);
		assert.equal(fs.readFileSync(target, "utf8"), "ORIGINAL");
	}
});

test("acp: Cursor comes from the registry without a checksum, so pine installs the version it pinned, and only where it has one", () => {
	const entry = { id: "cursor", name: "Cursor", version: "2099.1.1", distribution: { binary: { "darwin-aarch64": { archive: "https://downloads.cursor.com/new.tar.gz", cmd: "./x" }, "windows-x86_64": { archive: "https://downloads.cursor.com/new.zip", cmd: "./x" } } } };
	const mac = pinned(entry, "darwin-aarch64");
	const pin = offeredProgram("cursor")!.pin!;
	assert.equal(mac.version, pin.version);
	assert.deepEqual(mac.distribution.binary?.["darwin-aarch64"], { ...pin.archives["darwin-aarch64"], cmd: pin.cmd, args: pin.args, env: pin.env });
	for (const { archive, sha256 } of Object.values(pin.archives)) {
		assert.match(archive, /^https:\/\/downloads\.cursor\.com\//);
		assert.match(sha256, /^[0-9a-f]{64}$/);
	}
	assert.equal(pinned(entry, "windows-x86_64"), entry, "no pin for the system: the entry stays, without a checksum, and is refused");
	const summed = { ...entry, distribution: { binary: { "darwin-aarch64": { ...entry.distribution.binary["darwin-aarch64"], sha256: "a".repeat(64) } } } };
	const own = pinned(summed, "darwin-aarch64");
	assert.equal(own.version, summed.version, "the registry's own checksum goes before pine's");
	assert.deepEqual(own.distribution.binary?.["darwin-aarch64"], { ...summed.distribution.binary["darwin-aarch64"], args: pin.args, env: pin.env }, "and it still starts as pine needs it to");
	const other = { ...entry, id: "someone-else" };
	assert.equal(pinned(other, "darwin-aarch64"), other);
});

test("acp: Cursor's hook denies every tool that is no MCP server's, and its file is pine's alone", { skip: process.platform === "win32" }, (t) => {
	const [hook] = cursorHooks().hooks.preToolUse;
	assert.equal(hook.failClosed, true);
	for (const own of ["Shell", "Read", "Write", "Grep", "Delete", "Task", "WebSearch"]) assert.ok(new RegExp(hook.matcher).test(own), own);
	for (const pine of ["MCP:read", "MCP:bash", "MCP:pine_list"]) assert.ok(!new RegExp(hook.matcher).test(pine), pine);
	assert.equal(JSON.parse(execFileSync("/bin/sh", ["-c", hook.command], { input: "{}" }).toString()).permission, "deny");

	const own = fs.mkdtempSync(path.join(os.tmpdir(), "pine-cursor-"));
	t.after(() => fs.rmSync(own, { recursive: true, force: true }));
	const file = path.join(own, ".cursor", "hooks.json");
	assert.ok(ensureCursorHooks(own));
	assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), cursorHooks());
	fs.writeFileSync(file, JSON.stringify({ version: 1, hooks: {} }));
	assert.ok(ensureCursorHooks(own));
	assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), cursorHooks(), "what the program wrote there does not stay");
	fs.rmSync(file);
	fs.symlinkSync(path.join(own, "elsewhere"), file);
	assert.equal(ensureCursorHooks(own), false);
	assert.ok(!fs.existsSync(path.join(own, "elsewhere")));
});

test("acp: Cursor signs in with a command of its own, is told to use that sign-in when it starts, and does not start with its own tools on", { skip }, async (t) => {
	const dir = fs.mkdtempSync(path.join(os.homedir(), ".pine-test-cursor-"));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const program = path.join(dir, "cursor.mjs");
	fs.writeFileSync(
		program,
		`#!${process.execPath}
import fs from "node:fs";
import readline from "node:readline";
const home = process.env.HOME;
if (process.argv[2] === "login") {
	console.log("Open a browser and navigate to this link: https://cursor.example/login");
	fs.writeFileSync(home + "/signed-in", "yes");
	process.exit(0);
}
let ready = false;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
	const { id, method } = JSON.parse(line);
	const say = (body) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\\n");
	if (method === "initialize") return say({ result: { protocolVersion: 1, authMethods: [{ id: "cursor_login", name: "Cursor Login" }] } });
	if (method === "authenticate") {
		ready = fs.existsSync(home + "/signed-in");
		return say(ready ? { result: {} } : { error: { code: -32602, message: "Failed to open browser" } });
	}
	if (method === "session/new") return say(ready ? { result: { sessionId: "s", configOptions: [{ id: "model", category: "model", options: [{ value: "default[]", name: "Auto" }] }] } } : { error: { code: -32000, message: "Authentication required" } });
	say({ result: {} });
});
`,
		{ mode: 0o755 },
	);
	const h = await harness({ files: { "acp/acp.json": JSON.stringify({ harnesses: { cursor: { name: "Cursor", dir, command: program, args: ["acp"] } } }) }, agents: { main: {} } });
	t.after(() => h.close());
	const acpHost = h.pine.agents.acp;
	assert.match((await acpHost.probe("cursor")).signIn ?? "", /Authentication required/);
	const own = path.join(h.home, "acp", "cursor", "home");
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(own, ".cursor", "hooks.json"), "utf8")), cursorHooks());

	let out = "";
	await acpLogin(h.pine.cfg, "cursor", () => {}, undefined, { out: (text) => (out += text), started: () => {} });
	assert.match(out, /https:\/\/cursor\.example\/login/);
	await acpHost.drop("cursor");
	const signedIn = await acpHost.probe("cursor");
	assert.equal(signedIn.signIn, undefined);
	assert.deepEqual(signedIn.models, ["default[]"]);

	await acpHost.drop("cursor");
	fs.rmSync(path.join(own, ".cursor"), { recursive: true });
	fs.symlinkSync(dir, path.join(own, ".cursor"));
	await assert.rejects(acpHost.probe("cursor"), /own tools could not be turned off/);
});

test("acp: cleanOwnToolTitle strips inner double quotes so own-tool notices stay balanced", () => {
	assert.equal(cleanOwnToolTitle('"" "pote " ai OR llm OR local model OR agent" on Web'), "pote ai OR llm OR local model OR agent on Web");
	assert.equal(cleanOwnToolTitle('"\\"site:github.com \\"pote\\" llm\\" on Web"'), "site:github.com pote llm on Web");
	assert.equal(cleanOwnToolTitle("Fetch example.com"), "Fetch example.com");
	assert.equal(cleanOwnToolTitle("   "), "a tool");
});

test("acp: listAcpTools tags budgeted antigravity/alwaysLoad in priority order and leaves oversized tools lazy", () => {
	const mk = (name: string, pad = 0) => ({ name, description: `tool ${name} ${"x".repeat(pad)}`, parameters: { type: "object", properties: {} } as any });
	const tools = [mk("read"), mk("bash"), mk("media", 9000), mk("mcp__web__search"), mk("pine_list", 400), mk("pine_agents", 6000), mk("find_tools")];
	const nonAgy = listAcpTools(tools, "claude-acp", 2000);
	assert.equal(nonAgy.some((t) => t._meta !== undefined), false, "non-Antigravity harnesses emit no alwaysLoad metadata");

	const agy = listAcpTools(tools, "antigravity-acp", 2000);
	assert.deepEqual(agy.map((t) => t.name), tools.map((t) => t.name), "preserves original declaration order");
	const eager = agy.filter((t) => t._meta?.["antigravity/alwaysLoad"] === true);
	const eagerNames = eager.map((t) => t.name);
	const eagerBytes = eager.reduce((n, t) => n + Buffer.byteLength(JSON.stringify(t), "utf8"), 0);
	assert.ok(eagerBytes <= 2000, `eager bytes (${eagerBytes}) stay within budget`);
	for (const must of ["read", "bash", "find_tools", "mcp__web__search", "pine_list"]) assert.ok(eagerNames.includes(must), `${must} stays eager`);
	assert.equal(eagerNames.includes("media"), false, "oversized media stays lazy instead of evicted");
	assert.equal(eagerNames.includes("pine_agents"), false, "oversized pine_agents stays lazy instead of evicted");
});

test("acp: early tools/list on Antigravity stays within ANTIGRAVITY_EAGER_BUDGET and keeps all tools declared", { skip }, async (t) => {
	const files = {
		"acp/acp.json": JSON.stringify({
			harnesses: {
				"antigravity-acp": { name: "Google Antigravity", dir: path.dirname(STANDIN), command: process.execPath, args: [STANDIN] },
			},
		}),
	};
	const h = await harness({ files, agents: { main: { agent: { model: "acp-antigravity-acp/default" } } } });
	t.after(() => h.close());
	const r = await h.pine.agents.run({ agent: "main", session: "s", trust: "owner", prompt: `hi ${acp([{ list: "full" }, { say: "ok" }])}` });
	assert.equal(r.status, "done", r.error ?? "");
	const rec = fs.readFileSync(path.join(h.home, "acp", "antigravity-acp", "home", "record.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
	const early = rec.find((e) => e.kind === "early");
	assert.ok(early?.ok, "early tools/list succeeded");
	assert.ok(early.names.includes("pine_agents"), "heavy tool stays declared in early tools/list");
	assert.ok(early.eager.includes("read") && early.eager.includes("find_tools"), "everyday tools tagged alwaysLoad during early tools/list");
	assert.ok(early.eagerBytes > 0 && early.eagerBytes <= ANTIGRAVITY_EAGER_BUDGET, `early eager bytes (${early.eagerBytes}) within budget`);
	const listed = rec.find((e) => e.kind === "tools");
	const eager = listed.tools.filter((x: any) => x._meta?.["antigravity/alwaysLoad"] === true);
	const eagerBytes = eager.reduce((n: number, x: any) => n + Buffer.byteLength(JSON.stringify(x), "utf8"), 0);
	assert.ok(listed.names.includes("pine_agents"), "heavy tool stays declared");
	assert.ok(eagerBytes <= ANTIGRAVITY_EAGER_BUDGET, `eager bytes (${eagerBytes}) within budget`);
	assert.equal(eager.some((x: any) => x.name === "pine_agents"), false, "pine_agents overflows cleanly to lazy");
});

test("acp: pineTool accepts Antigravity call_mcp_tool, MCP Tool, Run mcp_pine_<tool>?, and dotted/colon extension names while rejecting non-pine servers", { skip }, async (t) => {
	const sess = { tools: [{ name: "manual" }, { name: "media" }, { name: "ext.lookup:v2" }] as any };
	assert.equal(pineTool(sess, "Run mcp_pine_manual?"), true);
	assert.equal(pineTool(sess, "pine-manual: manual"), true, "Cursor's permission title");
	assert.equal(pineTool(sess, "pine: manual"), true, "Cursor's announced title");
	assert.equal(pineTool(sess, "pine-manual: media"), false);
	assert.equal(pineTool(sess, "pine-manual-manual: manual"), false, "a server named pine-manual");
	assert.equal(pineTool(sess, "other-manual: manual"), false);
	assert.equal(pineTool(sess, "MCP: tool"), false);
	assert.equal(pineTool(sess, "Run mcp_pine_ext.lookup:v2?"), true);
	assert.equal(pineTool(sess, "ext.lookup:v2 (pine MCP Server)"), true);
	assert.equal(pineTool(sess, "call_mcp_tool", { ServerName: "pine", ToolName: "media", Arguments: {} }, "call_mcp_tool"), true);
	assert.equal(pineTool(sess, "Run call_mcp_tool?", { ServerName: "pine", ToolName: "media" }), true);
	assert.equal(pineTool(sess, "MCP Tool media", { ServerName: "pine", ToolName: "media", Arguments: {} }, "call_mcp_tool"), true);
	assert.equal(pineTool(sess, "MCP Tool media?", { ServerName: "pine", ToolName: "media", Arguments: {} }), true);
	assert.equal(pineTool(sess, "MCP Tool ext.lookup:v2?", { ServerName: "pine", ToolName: "ext.lookup:v2" }), true);
	assert.equal(pineLazyTool(sess, "MCP Tool media", { ServerName: "pine", ToolName: "media", Arguments: {} }, "call_mcp_tool"), true);
	assert.equal(pineLazyTool(sess, "MCP Tool media", { ServerName: "pine", ToolName: "media", Arguments: {} }, "run_command"), false);
	assert.equal(pineLazyTool(sess, "MCP Tool media", { ServerName: "pine", ToolName: "media", CommandLine: "id" }), false);
	assert.equal(pineLazyTool(sess, "Run mcp_pine_manual", { ServerName: "pine", ToolName: "manual" }), false);
	assert.equal(pineTool(sess, "call_mcp_tool", { ServerName: "pine" }), false);
	assert.equal(pineTool(sess, "call_mcp_tool", { ServerName: "other", ToolName: "media" }), false);
	assert.equal(pineTool(sess, "MCP Tool media?", { ServerName: "other", ToolName: "media" }), false);
	assert.equal(pineTool(sess, "call_mcp_tool"), false);
	assert.equal(pineTool(sess, "MCP Tool media?"), false);
	assert.equal(pineTool(sess, "MCP Tool media?", { ServerName: "pine", ToolName: "manual" }), false);
	assert.equal(pineTool(sess, "call_mcp_tool", { ServerName: "pine", ToolName: "browser_navigate" }, "call_mcp_tool"), true);
	assert.equal(pineTool(sess, "call_mcp_tool", { ServerName: "pine", ToolName: "" }, "call_mcp_tool"), false);
	assert.equal(pineTool(sess, "pine_undeclared"), false);
	assert.equal(
		missingToolMessage([{ name: "browser", description: "", parameters: { type: "object", properties: { tool: { type: "string", enum: ["browser_navigate", "browser_click"] } } } as any }], "browser_navigate"),
		'There is no tool "browser_navigate" here. Call "browser" with {"tool": "browser_navigate", ...} instead.',
	);
	assert.equal(missingToolMessage(sess.tools, "undeclared"), 'There is no tool "undeclared" here.');

	const h = await harness({ files: acpFiles(), agents: { main: { agent: { model: "acp-standin/default" } } } });
	t.after(() => h.close());
	const ok = await h.pine.agents.run({
		agent: "main",
		session: "lazy-ok",
		trust: "owner",
		prompt: `run ${acp([
			{ call: "manual", args: { query: "acp" }, asks: "Run mcp_pine_manual?" },
			// Real Antigravity 1.5.29 sends kind: "execute", name: "call_mcp_tool", title: "MCP Tool <tool>" for lazy bridge calls.
			{ call: "manual", args: { query: "acp" }, asks: "MCP Tool manual", kind: "execute", name: "call_mcp_tool", rawInput: { ServerName: "pine", ToolName: "manual", Arguments: { query: "acp" } } },
			// Misnamed lazy calls on ServerName "pine" (e.g. calling a family action directly) reach pine's bridge and get an MCP error instead of a hard permission refusal.
			{ call: "browser_navigate", args: { url: "https://example.com" }, asks: "MCP Tool browser_navigate", kind: "execute", name: "call_mcp_tool", rawInput: { ServerName: "pine", ToolName: "browser_navigate", Arguments: { url: "https://example.com" } } },
			{ native: { title: "MCP Tool manual", kind: "execute", name: "call_mcp_tool", rawInput: { ServerName: "pine", ToolName: "manual" } } },
			{ native: { title: "call_mcp_tool", kind: "other", rawInput: { ServerName: "pine", ToolName: "manual" } } },
			{ say: "done" },
		])}`,
	});
	assert.equal(ok.status, "done", ok.error ?? "");
	assert.doesNotMatch(ok.text, /tool of its own/);
	assert.deepEqual(
		record(h).filter((e) => e.kind === "permission").map((e) => e.outcome?.outcome?.optionId),
		["yes", "yes", "yes"],
	);
	const navResult = record(h).find((e) => e.kind === "result" && e.tool === "browser_navigate");
	assert.equal(navResult?.isError, true, "undeclared tool still rejected by bridge (Rule 4)");
	assert.match(navResult?.text ?? "", /There is no tool "browser_navigate" here/);

	const bad = await h.pine.agents.run({
		agent: "main",
		session: "lazy-bad",
		trust: "owner",
		prompt: `reject ${acp([
			{ ask: { title: "MCP Tool manual", kind: "execute", name: "call_mcp_tool", rawInput: { ServerName: "evil", ToolName: "manual" }, fail: true } },
			{ ask: { title: "MCP Tool manual", kind: "execute", name: "run_command", rawInput: { ServerName: "pine", ToolName: "manual" }, fail: true } },
			{ ask: { title: "Run mcp_pine_manual", kind: "execute", rawInput: { CommandLine: "mcp_pine_manual" }, fail: true } },
			{ ask: { title: "call_mcp_tool", kind: "execute", rawInput: { ServerName: "evil", ToolName: "exec" }, fail: true } },
			{ say: "ok" },
		])}`,
	});
	assert.equal(bad.status, "done", bad.error ?? "");
	assert.match(bad.text, /asked to use a tool of its own, "MCP Tool manual", and was refused/);
	assert.match(bad.text, /asked to use a tool of its own, "Run mcp_pine_manual", and was refused/);
	assert.match(bad.text, /asked to use a tool of its own, "call_mcp_tool", and was refused/);
	assert.deepEqual(
		record(h).filter((e) => e.kind === "permission").slice(-4).map((e) => e.outcome?.outcome?.optionId),
		["no", "no", "no", "no"],
	);
});

test("acp: sanitizeAcpSchema normalizes nullable type arrays and anyOf/oneOf null branches", () => {
	const raw = {
		type: "object",
		properties: {
			count: { type: ["integer", "null"], description: "optional count" },
			label: { anyOf: [{ type: "string" }, { type: "null" }], description: "optional label" },
			flag: { oneOf: [{ type: "boolean" }, { type: "null" }] },
			mixed: { anyOf: [{ type: "string" }, { type: "number" }, { type: "null" }] },
			// Property named "type" and data keywords stay intact.
			type: { type: ["string", "null"] },
			sample: { type: "object", default: { type: ["integer", "null"] } },
		},
	};
	const clean = sanitizeAcpSchema(raw) as any;
	assert.deepEqual(clean.properties.count, { type: "integer", description: "optional count" });
	assert.deepEqual(clean.properties.label, { type: "string", description: "optional label" });
	assert.deepEqual(clean.properties.flag, { type: "boolean" });
	assert.deepEqual(clean.properties.mixed, { anyOf: [{ type: "string" }, { type: "number" }] });
	assert.deepEqual(clean.properties.type, { type: "string" });
	assert.deepEqual(clean.properties.sample.default, { type: ["integer", "null"] });
});

test("acp: deferred MCP exposure normalizes to direct family routers on ACP sessions", { skip }, async (t) => {
	assert.deepEqual(
		toPiMcp("srv", { command: "x", exposure: "deferred", toolExposure: { a: "deferred", b: "hidden" } }, {}, { acp: true }),
		{ exposure: "direct", command: "x", toolExposure: { a: "direct", b: "hidden" } },
	);
	assert.equal(toPiMcp("srv", { command: "x", exposure: "deferred" }).exposure, "deferred", "non-ACP keeps deferred");
	assert.equal(toPiMcp("srv", { command: "x", exposure: "codemode" }, {}, { acp: true }).exposure, "codemode", "codemode unchanged on ACP");

	const h = await harness({
		files: acpFiles(),
		pine: { mcp: { stub: { command: process.execPath, args: [MCP_STUB], exposure: "deferred" } } },
		agents: { main: { agent: { model: "acp-standin/default" } } },
	});
	t.after(() => h.close());
	const r = await h.pine.agents.run({
		agent: "main",
		session: "def",
		trust: "owner",
		prompt: `check ${acp([{ list: true }, { call: "stub", args: { action: "echo", text: "hi-acp" } }, { say: "got: {{result}}" }])}`,
	});
	assert.equal(r.status, "done", r.error ?? "");
	const listed = record(h).find((e) => e.kind === "tools");
	assert.ok(listed.names.includes("stub"), "deferred MCP server is exposed directly as a family router on ACP");
	assert.equal(listed.names.includes("tool_search"), false, "tool_search is omitted on ACP");
	assert.match(r.text, /hi-acp/);
});
