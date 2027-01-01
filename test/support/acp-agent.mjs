// A stand-in for an ACP program (src/acp.ts): speaks ACP on stdio and is scripted like the mock
// model server. A prompt that carries `<<ACP {"steps":[...]}>>` says what it does in that turn (the
// last such directive of the prompt counts); without one it answers "echo: <the prompt's text>".
//
// Steps:
//   {"say": "text"}                       a chunk of its answer; "{{result}}" is the text of the last tool result
//   {"think": "text"}                     a chunk of its thinking
//   {"call": "tool", "args": {...}}       a call of one of pine's tools over MCP; waits for the result
//   {"calls": [{"call": ..., "args": ...}, ...]}  several calls at once
//   "asks": true on a call                asks pine's permission first, under "pine_<tool>", as Antigravity does
//   {"list": true}                        asks the bridge which tools there are
//   {"native": {"title": ..., "kind": ...}}  a tool call of its own (announced and done)
//   {"ask": {"title": ..., "kind": ...}}  asks pine's permission for a tool of its own
//   {"fs": "/path"}                       asks pine to read a file (pine offers no file system)
//   {"wait": ms}                          waits, and stops waiting when the turn is cancelled
//   {"notice": "text"}                    a notice about itself, as Claude Agent sends one: apart from the answer where
//                                         the client takes notices (session.notices), else in the answer as a quote
//   {"end": "end_turn" | "refusal" | "max_tokens" | ...}   how the turn ends (default end_turn)
//   {"limit": {...}}                      a usage limit, as Claude Agent reports one (`_meta["_claude/rateLimit"]` of a usage_update)
//   {"limited": {...}}                    the turn fails at a usage limit, as Claude Agent's does (-32603, data.errorKind "rate_limit")
//
// `authenticate` (its method "standin") signs in as Antigravity does: the page on stderr, the browser back to a
// loopback port.
//
// It keeps a note of each session in its HOME, and takes one up again with session/resume (as Claude Agent does
// from its transcripts), unless ACP_STANDIN_NO_RESUME=1.
//
// What it was told and what came back is written, a JSON line each, to record.jsonl in its HOME,
// which is the program's home in pine's home: the test reads it there.

import fs from "node:fs";
import { createServer } from "node:http";
import path from "node:path";

// `--login`: what its sign-in in a terminal does, then exits: keeps "a sign-in" in its HOME, and tries to write
// pine.json of the pine home its HOME lies in (<home>/acp/<id>/home), which the sandbox refuses.
// With ACP_STANDIN_ASK=1 it does what Claude Code's does: prints the page to sign in on, then waits for the code
// that page shows, and takes only "good".
if (process.argv.includes("--login")) {
	const home = process.env.HOME ?? ".";
	if (process.env.ACP_STANDIN_TTY === "1") {
		process.stdout.write("Pass an integration ID or name when running without an interactive terminal\n");
		process.exit(1);
	}
	if (process.env.ACP_STANDIN_ASK === "1") {
		process.stdout.write("Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://sign-in.example/oauth?state=abc\nPaste code here if prompted > ");
		let typed = "";
		for await (const chunk of process.stdin) {
			typed += chunk;
			if (typed.includes("\n")) break;
		}
		if (typed.trim() !== "good") {
			process.stdout.write("\nThat code is not valid.\n");
			process.exit(1);
		}
		process.stdout.write("\nLogin successful.\n");
	}
	fs.mkdirSync(path.join(home, ".standin"), { recursive: true });
	fs.writeFileSync(path.join(home, ".standin", "credentials.json"), JSON.stringify({ token: "signed-in" }));
	let pine = "written";
	try {
		fs.appendFileSync(path.join(home, "..", "..", "..", "pine.json"), " ");
	} catch (e) {
		pine = e.code ?? e.message;
	}
	fs.writeFileSync(path.join(home, "login.json"), JSON.stringify({ pine }));
	process.exit(0);
}

const record = (what) => fs.appendFileSync(path.join(process.env.HOME ?? ".", "record.jsonl"), `${JSON.stringify({ at: Date.now(), ...what })}\n`);
const http = process.env.ACP_STANDIN_STDIO !== "1";

let next = 1;
let notices = false;
const waiting = new Map();
const sessions = new Map();
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);
const request = (method, params) =>
	new Promise((resolve, reject) => {
		const id = next++;
		waiting.set(id, { resolve, reject });
		send({ id, method, params });
	});
const update = (sessionId, u) => send({ method: "session/update", params: { sessionId, update: u } });

async function mcp(sess, method, params) {
	const server = sess.mcpServers[0];
	const headers = { "Content-Type": "application/json" };
	for (const h of server.headers ?? []) headers[h.name] = h.value;
	const res = await fetch(server.url, { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", id: next++, method, params }) });
	const body = await res.json();
	if (body.error) throw new Error(body.error.message);
	return body.result;
}

const textOf = (r) => (r?.content ?? []).map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");

async function turn(sess, params) {
	const text = (params.prompt ?? []).map((b) => (b.type === "text" ? b.text : `[${b.type}]`)).join("\n");
	record({ kind: "prompt", session: sess.id, text, blocks: params.prompt.map((b) => b.type) });
	const all = [...text.matchAll(/<<ACP (\{[\s\S]*?\})>>/g)];
	const script = all.length ? JSON.parse(all.at(-1)[1]) : { steps: [{ say: `echo: ${text.replace(/<pine-note>[\s\S]*?<\/pine-note>\s*/g, "").trim()}` }] };
	const turnIndex = sess.turns ?? 0;
	sess.turns = turnIndex + 1;
	const steps = Array.isArray(script.turns) ? (script.turns[Math.min(turnIndex, script.turns.length - 1)] ?? []) : (script.steps ?? []);
	let last = "";
	let end = "end_turn";
	let promptUsage;
	for (const step of steps) {
		if (sess.cancelled) break;
		if (step.say !== undefined) update(sess.id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: String(step.say).replaceAll("{{result}}", last) } });
		if (step.think !== undefined) update(sess.id, { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: step.think } });
		if (step.usage !== undefined) {
			const u = typeof step.usage === "number" ? { used: step.usage, size: 1000000 } : step.usage;
			update(sess.id, { sessionUpdate: "usage_update", ...u });
		}
		if (step.promptUsage !== undefined) promptUsage = step.promptUsage;
		if (step.list) {
			const r = await mcp(sess, "tools/list", {});
			record({ kind: "tools", names: r.tools.map((t) => t.name), ...(step.list === "full" ? { tools: r.tools } : {}) });
		}
		const calls = step.calls ?? (step.call ? [step] : []);
		if (calls.length) {
			const results = await Promise.all(
				calls.map(async (c, i) => {
					const callId = `own-${next++}-${i}`;
					// What Antigravity does before it calls a tool of an MCP server: asks, under "<server>_<tool>" (1.5.2) or the
					// title it gives (`asks: "Run mcp_pine_manual"`, 1.5.25).
					const named = typeof c.asks === "string" ? c.asks : `pine_${c.call}`;
					const kind = c.kind ?? "other";
					const extra = { ...(c.name ? { name: c.name } : {}), ...(c.rawInput !== undefined ? { rawInput: c.rawInput } : {}) };
					update(sess.id, { sessionUpdate: "tool_call", toolCallId: callId, title: c.asks ? named : `mcp ${c.call}`, kind, status: "pending", ...extra });
					if (c.asks) {
						const answer = await request("session/request_permission", { sessionId: sess.id, toolCall: { toolCallId: callId, title: named, kind, ...extra }, options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }] });
						record({ kind: "permission", outcome: answer });
						if (answer?.outcome?.optionId !== "yes") {
							update(sess.id, { sessionUpdate: "tool_call_update", toolCallId: callId, status: "failed" });
							return { content: [{ type: "text", text: "call refused" }], isError: true };
						}
					}
					try {
						const r = await mcp(sess, "tools/call", { name: c.call, arguments: c.args ?? {} });
						update(sess.id, { sessionUpdate: "tool_call_update", toolCallId: callId, status: "completed" });
						return r;
					} catch (e) {
						update(sess.id, { sessionUpdate: "tool_call_update", toolCallId: callId, status: "failed" });
						return { content: [{ type: "text", text: `call failed: ${e.message}` }], isError: true };
					}
				}),
			);
			for (const [i, r] of results.entries()) record({ kind: "result", tool: calls[i].call, text: textOf(r), isError: r?.isError === true });
			last = results.map(textOf).join("\n");
		}
		if (step.native) {
			const callId = step.native.id ?? `native-${next++}`;
			const extra = { ...(step.native.name ? { name: step.native.name } : {}), ...(step.native.rawInput !== undefined ? { rawInput: step.native.rawInput } : {}) };
			update(sess.id, { sessionUpdate: "tool_call", toolCallId: callId, title: step.native.title, kind: step.native.kind, status: step.native.startStatus ?? "in_progress", ...extra });
			update(sess.id, { sessionUpdate: "tool_call_update", toolCallId: callId, status: step.native.status ?? "completed", ...(step.native.rawOutput !== undefined ? { rawOutput: step.native.rawOutput } : {}) });
		}
		if (step.ask) {
			const callId = step.ask.id ?? `ask-${next++}`;
			const extra = { ...(step.ask.name ? { name: step.ask.name } : {}), ...(step.ask.rawInput !== undefined ? { rawInput: step.ask.rawInput } : {}) };
			if (step.ask.fail || step.ask.complete || step.ask.announce) update(sess.id, { sessionUpdate: "tool_call", toolCallId: callId, title: step.ask.title, kind: step.ask.kind, status: "pending", ...extra });
			const outcome = await request("session/request_permission", {
				sessionId: sess.id,
				toolCall: { toolCallId: callId, title: step.ask.title, kind: step.ask.kind, ...extra },
				options: [
					{ optionId: "yes", name: "Allow", kind: "allow_once" },
					{ optionId: "always", name: "Always", kind: "allow_always" },
					{ optionId: "no", name: "Reject", kind: "reject_once" },
				],
			});
			record({ kind: "permission", outcome });
			if (step.ask.progress) update(sess.id, { sessionUpdate: "tool_call_update", toolCallId: callId, status: "in_progress" });
			if (step.ask.fail) update(sess.id, { sessionUpdate: "tool_call_update", toolCallId: callId, status: "failed", ...(step.ask.rawOutput !== undefined ? { rawOutput: step.ask.rawOutput } : {}) });
			if (step.ask.complete) update(sess.id, { sessionUpdate: "tool_call_update", toolCallId: callId, status: "completed" });
		}
		if (step.fs) {
			try {
				await request("fs/read_text_file", { sessionId: sess.id, path: step.fs });
				record({ kind: "fs", ok: true });
			} catch (e) {
				record({ kind: "fs", ok: false, error: e.message });
			}
		}
		if (step.probe) {
			const tryIt = (f) => {
				try {
					f();
					return { ok: true };
				} catch (e) {
					return { ok: false, error: e.code ?? e.message };
				}
			};
			record({ kind: "probe", read: (step.probe.read ?? []).map((p) => tryIt(() => fs.readFileSync(p))), write: (step.probe.write ?? []).map((p) => tryIt(() => fs.writeFileSync(p, "x"))) });
		}
		if (step.limit) update(sess.id, { sessionUpdate: "usage_update", used: 10, size: 1000000, _meta: { "_claude/rateLimit": step.limit } });
		if (step.limited) throw Object.assign(new Error("Claude AI usage limit reached"), { code: -32603, data: { errorKind: "rate_limit", rateLimit: step.limited } });
		if (step.notice !== undefined) {
			if (notices) update(sess.id, { sessionUpdate: "notice", severity: "warning", title: step.notice, description: "Its tools are unavailable in this session." });
			else update(sess.id, { sessionUpdate: "agent_message_chunk", content: { type: "text", text: `\n\n> **${step.notice}:** Its tools are unavailable in this session.\n\n` } });
		}
		if (step.wait) await new Promise((r) => (sess.stopWaiting = r) && setTimeout(r, step.wait));
		if (step.end) end = step.end;
	}
	if (sess.cancelled) end = "cancelled";
	record({ kind: "end", session: sess.id, end });
	return { stopReason: end, ...(promptUsage ? { usage: promptUsage } : {}) };
}

async function handle(msg) {
	const p = msg.params ?? {};
	switch (msg.method) {
		case "initialize":
			record({ kind: "initialize", params: p });
			notices = typeof p.clientCapabilities?.session?.notices === "object";
			return {
				protocolVersion: 1,
				// As Claude Agent says it: the modes of a system prompt it takes. Its sign-in in a terminal only for a client that runs one.
				// With ACP_STANDIN_AGY_SYSTEM=1 as Antigravity says it too: it takes a prompt after its own in `_meta`.
				agentCapabilities: { loadSession: false, promptCapabilities: { image: true }, mcpCapabilities: { http }, sessionCapabilities: { ...(process.env.ACP_STANDIN_NO_SYSTEM === "1" ? {} : { systemPrompt: { mode: { override: {} } } }), ...(process.env.ACP_STANDIN_NO_RESUME === "1" ? {} : { resume: {} }), ...(process.env.ACP_STANDIN_NO_CLOSE === "1" ? {} : { close: {} }) }, ...(process.env.ACP_STANDIN_AGY_SYSTEM === "1" ? { _meta: { antigravity: { systemPrompt: { append: true } } } } : {}) },
				authMethods: [{ id: "standin", name: "Sign in", type: "agent" }, ...(p.clientCapabilities?.auth?.terminal ? [{ id: "standin-terminal", name: "Sign in in a terminal", type: "terminal", args: ["--login"] }] : [])],
			};
		case "session/new": {
			// What Claude Agent refuses: a system prompt that is not {mode, content}, and a folder it cannot read.
			const sp = p.systemPrompt;
			if (sp != null && (typeof sp !== "object" || sp.mode !== "override" || !Array.isArray(sp.content) || !sp.content.length || sp.content.some((b) => b?.type !== "text")))
				throw Object.assign(new Error("Invalid params"), { code: -32602 });
			try {
				fs.readdirSync(p.cwd);
			} catch (e) {
				throw Object.assign(new Error(`Invalid params: Can't read the current directory (${e.code})`), { code: -32602 });
			}
			// Ids that stay unique across its starts: a session is taken up again by its id after a restart.
			const id = `s${next++}-${process.pid}-${Date.now().toString(36)}`;
			fs.mkdirSync(path.join(process.env.HOME ?? ".", "sessions"), { recursive: true });
			fs.writeFileSync(path.join(process.env.HOME ?? ".", "sessions", `${id}.json`), "{}");
			sessions.set(id, { id, mcpServers: p.mcpServers ?? [], cancelled: false });
			// What Claude Code does: it connects to its MCP servers and lists their tools while it opens the session.
			if (http && p.mcpServers?.[0]?.url) {
				try {
					const r = await mcp(sessions.get(id), "tools/list", {});
					const eager = r.tools.filter((t) => t._meta?.["antigravity/alwaysLoad"] === true);
					record({ kind: "early", ok: true, names: r.tools.map((t) => t.name), eager: eager.map((t) => t.name), eagerBytes: eager.reduce((n, t) => n + Buffer.byteLength(JSON.stringify(t), "utf8"), 0) });
				} catch (e) {
					record({ kind: "early", ok: false, error: e.message });
				}
			}
			record({ kind: "new", session: id, cwd: p.cwd, mcpServers: p.mcpServers, systemPrompt: p.systemPrompt ?? null, meta: p._meta ?? null, env: { HOME: process.env.HOME, ...(process.env.OPENCODE_CONFIG_CONTENT ? { OPENCODE_CONFIG_CONTENT: process.env.OPENCODE_CONFIG_CONTENT } : {}) } });
			const extra = process.env.ACP_STANDIN_SLASH_MODEL === "1" ? [{ value: "anthropic/claude-sonnet-5-5", name: "Anthropic / Claude Sonnet 5.5" }] : [];
			const effort = process.env.ACP_STANDIN_EFFORT === "1"
				? [{ id: "reasoning_effort", name: "Reasoning Effort", category: "thought_level", type: "select", currentValue: "medium", options: [{ value: "none", name: "None" }, { value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }, { value: "xhigh", name: "Max" }] }]
				: [];
			return { sessionId: id, configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "fast", options: [{ value: "fast", name: "Fast" }, { value: "smart", name: "Smart" }, ...extra] }, ...effort] };
		}
		case "session/resume": {
			// What it knows of a session is in its HOME: one it never opened is refused.
			if (!fs.existsSync(path.join(process.env.HOME ?? ".", "sessions", `${p.sessionId}.json`))) throw Object.assign(new Error(`Resource not found: ${p.sessionId}`), { code: -32002 });
			sessions.set(p.sessionId, { id: p.sessionId, mcpServers: p.mcpServers ?? [], cancelled: false });
			if (http && p.mcpServers?.[0]?.url) {
				try {
					const r = await mcp(sessions.get(p.sessionId), "tools/list", {});
					const eager = r.tools.filter((t) => t._meta?.["antigravity/alwaysLoad"] === true);
					record({ kind: "early", phase: "resume", ok: true, names: r.tools.map((t) => t.name), eager: eager.map((t) => t.name), eagerBytes: eager.reduce((n, t) => n + Buffer.byteLength(JSON.stringify(t), "utf8"), 0) });
				} catch (e) {
					record({ kind: "early", phase: "resume", ok: false, error: e.message });
				}
			}
			record({ kind: "resume", session: p.sessionId, cwd: p.cwd, mcpServers: p.mcpServers, systemPrompt: p.systemPrompt ?? null, meta: p._meta ?? null });
			const extra = process.env.ACP_STANDIN_SLASH_MODEL === "1" ? [{ value: "anthropic/claude-sonnet-5-5", name: "Anthropic / Claude Sonnet 5.5" }] : [];
			const effort = process.env.ACP_STANDIN_EFFORT === "1"
				? [{ id: "reasoning_effort", name: "Reasoning Effort", category: "thought_level", type: "select", currentValue: "medium", options: [{ value: "none", name: "None" }, { value: "low", name: "Low" }, { value: "medium", name: "Medium" }, { value: "high", name: "High" }, { value: "xhigh", name: "Max" }] }]
				: [];
			return { configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "fast", options: [{ value: "fast", name: "Fast" }, { value: "smart", name: "Smart" }, ...extra] }, ...effort] };
		}
		case "session/set_config_option":
			record({ kind: "option", session: p.sessionId, configId: p.configId, value: p.value });
			return { configOptions: [] };
		case "session/prompt": {
			const sess = sessions.get(p.sessionId);
			if (!sess) throw Object.assign(new Error("no such session"), { code: -32602 });
			sess.cancelled = false;
			return await turn(sess, p);
		}
		case "session/cancel": {
			const sess = sessions.get(p.sessionId);
			record({ kind: "cancel", session: p.sessionId });
			if (sess) {
				sess.cancelled = true;
				sess.stopWaiting?.();
			}
			return undefined;
		}
		case "session/close":
			record({ kind: "close", session: p.sessionId });
			// A program that takes a while to close: requests that come meanwhile are handled side by side.
			if (process.env.ACP_STANDIN_SLOW_CLOSE === "1") await new Promise((r) => setTimeout(r, 150));
			sessions.delete(p.sessionId);
			record({ kind: "closed", session: p.sessionId });
			return {};
		case "authenticate": {
			// What Antigravity does: the page to sign in on goes to stderr (stdout is the protocol), and the browser comes
			// back to a port on the loopback that it listens on; it answers once that page sent "good".
			const home = process.env.HOME ?? ".";
			const server = createServer();
			await new Promise((r) => server.listen(0, "127.0.0.1", r));
			const back = `http://127.0.0.1:${server.address().port}/`;
			process.stderr.write(`I1203 credential_manager.py:561] Launching browser login flow...\nOpen the following link to authenticate the ACP server: https://sign-in.example/agent?redirect_uri=${encodeURIComponent(back)}\n`);
			const code = await new Promise((resolve) => server.on("request", (req, res) => {
				res.end("You can close this page.");
				resolve(new URL(req.url, back).searchParams.get("code"));
			}));
			server.close();
			if (code !== "good") throw Object.assign(new Error("Authentication failed"), { code: -32603 });
			fs.mkdirSync(path.join(home, ".standin"), { recursive: true });
			fs.writeFileSync(path.join(home, ".standin", "credentials.json"), JSON.stringify({ token: "signed-in" }));
			return {};
		}
		default:
			throw Object.assign(new Error(`no method ${msg.method}`), { code: -32601 });
	}
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buf += chunk;
	for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
		const line = buf.slice(0, i).trim();
		buf = buf.slice(i + 1);
		if (!line) continue;
		const msg = JSON.parse(line);
		if (msg.method === undefined) {
			const w = waiting.get(msg.id);
			waiting.delete(msg.id);
			if (msg.error) w?.reject(new Error(msg.error.message));
			else w?.resolve(msg.result);
			continue;
		}
		handle(msg).then(
			(result) => msg.id !== undefined && send({ id: msg.id, result: result ?? null }),
			(e) => msg.id !== undefined && send({ id: msg.id, error: { code: e.code ?? -32603, message: e.message, ...(e.data ? { data: e.data } : {}) } }),
		);
	}
});
process.stdin.on("end", () => process.exit(0));
