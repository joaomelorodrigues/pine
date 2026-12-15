// Dev-only MCP server (`pine-driver`) that lets one Pine instance (or any MCP client)
// spawn, drive, and inspect an isolated target Pine instance ("Pine B") over its Control API
// and SSE event stream, without touching ~/.pine or widening the production daemon surface.
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { startMock, textOf as rawTextOf } from "../../baseline/tests/mock.mjs";
import { type McpTool, onLines, serve } from "../../mcp/lib.ts";
import { PINE_ROOT } from "../config.ts";
import { sandboxAvailable } from "../security.ts";
import { matchesAny } from "../util.ts";

const NOTE = /<pine-note>[\s\S]*?<\/pine-note>\s*/g;
const MAX_EVENTS = 2_000;
const MAX_STDERR_LINES = 200;
const STARTUP_TIMEOUT_MS = 25_000;
const DEFAULT_WAIT_MS = 0;
const MAX_WAIT_MS = 30_000;

interface BufferedEvent {
	seq: number;
	id: number;
	topic: string;
	ts?: number;
	source?: string;
	trust?: string;
	payload: unknown;
}

interface EventWaiter {
	topic: string;
	after: number;
	resolve: (ev: BufferedEvent | undefined) => void;
	timer: ReturnType<typeof setTimeout>;
}

interface Target {
	base: string;
	token: string;
	home: string;
	mode: string;
	version?: string;
	started: boolean;
	throwaway: boolean;
	cwd: string;
	child?: ChildProcess;
	mock?: Awaited<ReturnType<typeof startMock>>;
	sseReq?: http.ClientRequest;
	sseReconnect?: ReturnType<typeof setTimeout>;
	closing: boolean;
	seq: number;
	events: BufferedEvent[];
	waiters: Set<EventWaiter>;
	stderr: string[];
}

interface AgentSeed {
	persona?: string;
	mode?: string;
	approve?: string[];
	model?: string;
	tools?: string[];
	delegates?: string[];
	color?: string;
	files?: Record<string, string>;
}

let active: Target | undefined;

const writeFile = (file: string, content: string): void => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
};

const jsonText = (v: unknown): string => JSON.stringify(v, null, 2);

function requireActive(): Target {
	if (!active) throw new Error("No target Pine instance is running. Call start first.");
	return active;
}

function assertNotProdHome(home: string): string {
	const resolved = path.resolve(home.replace(/^~(?=$|\/|\\)/, os.homedir()));
	const prod = path.resolve(os.homedir(), ".pine");
	if (resolved === prod) {
		throw new Error("Refusing to drive ~/.pine. Omit home for a throwaway instance, or pass a dedicated test home.");
	}
	return resolved;
}

function createThrowawayHome(mockBaseUrl: string, agentsArg?: Record<string, AgentSeed>, pineOverrides?: Record<string, unknown>): string {
	const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-driver-")));
	writeFile(
		path.join(home, "models.json"),
		JSON.stringify({
			providers: {
				mock: {
					name: "Mock",
					baseUrl: mockBaseUrl,
					api: "openai-completions",
					apiKey: "sk-mock",
					models: [
						{
							id: "m",
							name: "Mock",
							contextWindow: 128000,
							maxTokens: 4096,
							input: ["text", "image"],
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						},
					],
				},
			},
		}, null, 2),
	);

	const defaultMode = process.platform === "win32" && !sandboxAvailable() ? "auto" : "safe";
	const defaults = {
		model: "mock/m",
		mode: defaultMode,
		introduce: false,
		thinking: "off",
		...((pineOverrides?.defaults as Record<string, unknown> | undefined) ?? {}),
	};
	const security = {
		askAccess: false,
		...((pineOverrides?.security as Record<string, unknown> | undefined) ?? {}),
	};
	const peers = {
		enabled: false,
		...((pineOverrides?.peers as Record<string, unknown> | undefined) ?? {}),
	};
	const httpCfg = {
		host: "127.0.0.1",
		port: 0,
		...((pineOverrides?.http as Record<string, unknown> | undefined) ?? {}),
	};

	const pineJson: Record<string, unknown> = {
		main: "main",
		logLevel: "debug",
		...(pineOverrides ?? {}),
		http: httpCfg,
		defaults,
		security,
		peers,
	};
	writeFile(path.join(home, "pine.json"), JSON.stringify(pineJson, null, 2));

	const seeds: Record<string, AgentSeed> = agentsArg && Object.keys(agentsArg).length > 0
		? agentsArg
		: { main: { persona: "You are main, the target Pine test agent.\n" } };

	const ids = Object.keys(seeds);
	for (const [id, seed] of Object.entries(seeds)) {
		const dir = path.join(home, "agents", id);
		const agentCfg: Record<string, unknown> = {};
		if (seed.mode) agentCfg.mode = seed.mode;
		if (seed.approve) agentCfg.approve = seed.approve;
		if (seed.model) agentCfg.model = seed.model;
		if (seed.tools) agentCfg.tools = seed.tools;
		if (seed.color) agentCfg.color = seed.color;
		if (seed.delegates) agentCfg.delegates = seed.delegates;
		else if (id === "main" && ids.length > 1) agentCfg.delegates = ids.filter((other) => other !== "main");
		writeFile(path.join(dir, "agent.json"), JSON.stringify(agentCfg, null, 2));
		writeFile(path.join(dir, "AGENTS.md"), seed.persona ?? `You are ${id}.\n`);
		const ws = path.join(dir, "workspace");
		fs.mkdirSync(ws, { recursive: true });
		for (const [rel, content] of Object.entries(seed.files ?? {})) {
			writeFile(path.join(ws, rel), content);
		}
	}
	return home;
}

interface ServiceReply {
	base?: string;
	token?: string;
	mode?: string;
	started?: boolean;
	home?: string;
	version?: string;
	error?: string;
}

function spawnService(cwd: string, home: string, stderrBuf: string[], envExtra?: Record<string, string>): Promise<{ child: ChildProcess; info: Required<Pick<ServiceReply, "base" | "token" | "mode" | "started" | "home">> & { version?: string } }> {
	const cli = path.join(cwd, "src", "cli.ts");
	if (!fs.existsSync(cli)) throw new Error(`No Pine CLI found at ${cli}`);

	return new Promise((resolve, reject) => {
		const env: NodeJS.ProcessEnv = {
			...process.env,
			PINE_CHROME_ACCOUNT: path.join(os.tmpdir(), "pine-driver-no-browsers"),
			PINE_STANDARD_SKILLS_DIR: path.join(os.tmpdir(), "pine-driver-no-standard-skills"),
			...(envExtra ?? {}),
		};
		delete env.PINE_HOME;

		const child = spawn(process.execPath, [cli, "--home", home, "service"], {
			cwd,
			env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});

		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			try {
				child.kill("SIGKILL");
			} catch {
				// already dead
			}
			reject(new Error(`Timed out waiting for Pine service to start (${STARTUP_TIMEOUT_MS}ms). Stderr:\n${stderrBuf.slice(-20).join("\n")}`));
		}, STARTUP_TIMEOUT_MS);

		const fail = (err: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			reject(err);
		};

		onLines(child.stderr!, (line) => {
			stderrBuf.push(line);
			if (stderrBuf.length > MAX_STDERR_LINES) stderrBuf.splice(0, stderrBuf.length - MAX_STDERR_LINES);
		});

		onLines(child.stdout!, (line) => {
			if (settled || !line.trim()) return;
			let parsed: ServiceReply;
			try {
				parsed = JSON.parse(line) as ServiceReply;
			} catch {
				return;
			}
			if (parsed.error) {
				return fail(new Error(`Pine service error: ${parsed.error}`));
			}
			if (typeof parsed.base === "string" && typeof parsed.token === "string") {
				settled = true;
				clearTimeout(timer);
				resolve({
					child,
					info: {
						base: parsed.base,
						token: parsed.token,
						mode: parsed.mode ?? "embedded daemon",
						started: parsed.started === true,
						home: parsed.home ?? home,
						version: parsed.version,
					},
				});
			}
		});

		child.once("error", (err) => fail(new Error(`Failed to spawn Pine service: ${err.message}`)));
		child.once("exit", (code, signal) => {
			if (!settled) {
				fail(new Error(`Pine service exited before ready (code=${code}, signal=${signal}). Stderr:\n${stderrBuf.slice(-20).join("\n")}`));
			}
		});
	});
}

function recordEvent(t: Target, raw: Record<string, unknown>): void {
	const ev: BufferedEvent = {
		seq: ++t.seq,
		id: typeof raw.id === "number" ? raw.id : 0,
		topic: typeof raw.topic === "string" ? raw.topic : "",
		ts: typeof raw.ts === "number" ? raw.ts : undefined,
		source: typeof raw.source === "string" ? raw.source : undefined,
		trust: typeof raw.trust === "string" ? raw.trust : undefined,
		payload: raw.payload,
	};
	t.events.push(ev);
	if (t.events.length > MAX_EVENTS) t.events.splice(0, t.events.length - MAX_EVENTS);
	for (const w of [...t.waiters]) {
		if (ev.seq > w.after && matchesAny([w.topic], ev.topic)) {
			clearTimeout(w.timer);
			t.waiters.delete(w);
			w.resolve(ev);
		}
	}
}

function connectSse(t: Target): void {
	if (t.closing) return;
	const url = new URL("/events/stream?ids=1", t.base);
	const req = http.request(
		{
			hostname: url.hostname,
			port: url.port,
			path: `${url.pathname}${url.search}`,
			method: "GET",
			headers: {
				authorization: `Bearer ${t.token}`,
				accept: "text/event-stream",
			},
		},
		(res) => {
			if (res.statusCode !== 200) {
				res.resume();
				scheduleSseReconnect(t);
				return;
			}
			let dataLines: string[] = [];
			onLines(
				res,
				(line) => {
					if (line === "") {
						if (dataLines.length > 0) {
							const raw = dataLines.join("\n");
							dataLines = [];
							try {
								const parsed = JSON.parse(raw);
								if (parsed && typeof parsed === "object") recordEvent(t, parsed as Record<string, unknown>);
							} catch {
								// ignore non-JSON frame
							}
						}
						return;
					}
					if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
				},
				() => scheduleSseReconnect(t),
			);
		},
	);
	req.on("error", () => scheduleSseReconnect(t));
	req.end();
	t.sseReq = req;
}

function scheduleSseReconnect(t: Target): void {
	if (t.closing || t.sseReconnect) return;
	t.sseReconnect = setTimeout(() => {
		t.sseReconnect = undefined;
		connectSse(t);
	}, 250);
	t.sseReconnect.unref();
}

async function apiCall(t: Target, method: "GET" | "POST", apiPath: string, body?: unknown): Promise<{ status: number; ok: boolean; body: unknown }> {
	if (!apiPath.startsWith("/")) throw new Error(`path must start with "/", got ${JSON.stringify(apiPath)}`);
	const headers: Record<string, string> = { authorization: `Bearer ${t.token}` };
	let serialized: string | undefined;
	if (method === "POST") {
		headers["content-type"] = "application/json";
		serialized = JSON.stringify(body ?? {});
	}
	const res = await fetch(`${t.base}${apiPath}`, { method, headers, body: serialized });
	const ct = res.headers.get("content-type") ?? "";
	const parsed = ct.includes("application/json") ? await res.json().catch(() => null) : await res.text();
	return { status: res.status, ok: res.ok, body: parsed };
}

async function stopActive(): Promise<{ stopped: boolean; home?: string; removedTempHome?: boolean }> {
	const t = active;
	if (!t) return { stopped: false };
	active = undefined;
	t.closing = true;

	if (t.sseReconnect) clearTimeout(t.sseReconnect);
	try {
		t.sseReq?.destroy();
	} catch {
		// ignore
	}
	for (const w of t.waiters) {
		clearTimeout(w.timer);
		w.resolve(undefined);
	}
	t.waiters.clear();

	if (t.child && t.started && t.child.exitCode === null && !t.child.killed) {
		await new Promise<void>((resolve) => {
			let done = false;
			const finish = () => {
				if (done) return;
				done = true;
				clearTimeout(killTimer);
				resolve();
			};
			const killTimer = setTimeout(() => {
				try {
					t.child?.kill("SIGKILL");
				} catch {
					// already dead
				}
				finish();
			}, 4_000);
			t.child!.once("exit", finish);
			try {
				// Closing stdin triggers pine service's clean shutdown path; SIGTERM as backup.
				t.child!.stdin?.end();
				t.child!.kill("SIGTERM");
			} catch {
				finish();
			}
		});
	}

	if (t.mock) {
		await t.mock.close().catch(() => {});
	}

	let removedTempHome = false;
	if (t.throwaway) {
		try {
			fs.rmSync(t.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
			removedTempHome = true;
		} catch {
			// best effort
		}
	}
	return { stopped: true, home: t.home, removedTempHome };
}

// Synchronous best-effort cleanup if stdin closes and mcp/lib calls process.exit(0).
process.on("exit", () => {
	const t = active;
	if (!t) return;
	t.closing = true;
	try {
		t.sseReq?.destroy();
	} catch {
		// ignore
	}
	if (t.child && t.started && t.child.exitCode === null) {
		try {
			t.child.kill("SIGKILL");
		} catch {
			// ignore
		}
	}
	if (t.throwaway) {
		try {
			fs.rmSync(t.home, { recursive: true, force: true });
		} catch {
			// ignore
		}
	}
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
	process.on(sig, () => {
		void stopActive().finally(() => process.exit(0));
	});
}

function readLogTail(t: Target, lines: number): { logFile: string[]; stderr: string[] } {
	const logPath = path.join(t.home, "data", "pine.log");
	let logFile: string[] = [];
	try {
		const raw = fs.readFileSync(logPath, "utf8");
		logFile = raw.split(/\r?\n/).filter(Boolean).slice(-lines);
	} catch {
		// log file may not exist yet
	}
	return { logFile, stderr: t.stderr.slice(-lines) };
}

function summarizeMockRequest(req: any): Record<string, unknown> {
	const messages = Array.isArray(req?.body?.messages) ? req.body.messages : [];
	const toolNames = Array.isArray(req?.body?.tools)
		? req.body.tools.map((x: any) => x?.function?.name ?? x?.name).filter(Boolean)
		: [];
	return {
		model: req?.body?.model,
		toolCount: toolNames.length,
		tools: toolNames,
		messages: messages.map((m: any) => ({
			role: m.role,
			text: rawTextOf(m.content).replace(NOTE, "").slice(0, 600),
			...(m.tool_calls ? { tool_calls: m.tool_calls.map((c: any) => ({ name: c?.function?.name, arguments: c?.function?.arguments })) } : {}),
		})),
	};
}

const tools: McpTool[] = [
	{
		name: "start",
		description: "Start an isolated target Pine instance (throwaway temp home with scripted mock model by default, or an explicit non-~/.pine home) and attach to its Control API + SSE event stream.",
		inputSchema: {
			type: "object",
			properties: {
				home: { type: "string", description: "Existing dedicated test Pine home directory to start/attach to (refuses ~/.pine). Omit to create a fresh throwaway home." },
				cwd: { type: "string", description: "Pine checkout directory whose src/cli.ts to run (default: this checkout)." },
				agents: {
					type: "object",
					description: "For throwaway homes: map of agent id -> { persona?, mode?, approve?, model?, tools?, delegates?, color?, files? }. Default: { main }.",
				},
				pine: {
					type: "object",
					description: "For throwaway homes: extra pine.json overrides (defaults, security, routes, peers, etc.).",
				},
				restart: { type: "boolean", description: "If true and a target is already running, stop it first and start a fresh one." },
			},
		},
		handler: async (args) => {
			if (active) {
				if (args.restart === true) await stopActive();
				else throw new Error(`A target Pine is already running at ${active.base} (${active.home}). Call stop first or pass restart: true.`);
			}

			const cwd = typeof args.cwd === "string" && args.cwd.trim() ? path.resolve(args.cwd) : PINE_ROOT;
			const throwaway = !(typeof args.home === "string" && args.home.trim());
			let home: string;
			let mock: Awaited<ReturnType<typeof startMock>> | undefined;

			if (throwaway) {
				mock = await startMock({ strip: NOTE });
				try {
					home = createThrowawayHome(mock.baseUrl, args.agents as Record<string, AgentSeed> | undefined, args.pine as Record<string, unknown> | undefined);
				} catch (e) {
					await mock.close().catch(() => {});
					throw e;
				}
			} else {
				home = assertNotProdHome(args.home);
			}

			const stderr: string[] = [];
			try {
				const { child, info } = await spawnService(cwd, home, stderr);
				const target: Target = {
					base: info.base,
					token: info.token,
					home: info.home,
					mode: info.mode,
					version: info.version,
					started: info.started,
					throwaway,
					cwd,
					child: info.started ? child : undefined,
					mock,
					closing: false,
					seq: 0,
					events: [],
					waiters: new Set(),
					stderr,
				};
				active = target;
				connectSse(target);
				const st = await apiCall(target, "GET", "/status");
				return jsonText({
					base: target.base,
					home: target.home,
					mode: target.mode,
					version: target.version,
					started: target.started,
					throwaway: target.throwaway,
					...(mock ? { mockBaseUrl: mock.baseUrl } : {}),
					status: st.body,
				});
			} catch (e) {
				if (mock) await mock.close().catch(() => {});
				if (throwaway) fs.rmSync(home, { recursive: true, force: true });
				throw e;
			}
		},
	},
	{
		name: "stop",
		description: "Stop the target Pine instance, close its SSE stream and mock model server, and delete its throwaway temp home.",
		inputSchema: { type: "object", properties: {} },
		handler: async () => jsonText(await stopActive()),
	},
	{
		name: "status",
		description: "Inspect the target Pine instance: connection info, daemon /status, pending approvals, open questions, and event buffer cursor.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		handler: async () => {
			if (!active) return jsonText({ running: false });
			const t = active;
			const [st, approvals, questions] = await Promise.all([
				apiCall(t, "GET", "/status"),
				apiCall(t, "GET", "/approvals"),
				apiCall(t, "GET", "/questions"),
			]);
			return jsonText({
				running: true,
				base: t.base,
				home: t.home,
				mode: t.mode,
				version: t.version,
				started: t.started,
				throwaway: t.throwaway,
				eventCursor: t.seq,
				bufferedEvents: t.events.length,
				daemon: st.body,
				pendingApprovals: approvals.body,
				openQuestions: questions.body,
			});
		},
	},
	{
		name: "send",
		description: "Send a prompt to an agent on the target Pine (POST /agents/<agent>/prompt). Use wait: false when expecting an approval or question mid-turn.",
		inputSchema: {
			type: "object",
			required: ["prompt"],
			properties: {
				prompt: { type: "string", description: "Message text (may include <<MOCK {\"steps\":[...]}>> when using the mock model)." },
				agent: { type: "string", description: "Agent id (default: \"main\")." },
				session: { type: "string", description: "Conversation name (default: \"main\")." },
				wait: { type: "boolean", description: "Wait for the turn to complete (default: true). Set false to return immediately with the task id." },
				whenBusy: { type: "string", enum: ["steer"], description: "Pass \"steer\" to inject into an active turn." },
				via: { type: "string", enum: ["app"], description: "Optional client origin tag." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			const agent = typeof args.agent === "string" && args.agent.trim() ? args.agent.trim() : "main";
			const body: Record<string, unknown> = {
				prompt: String(args.prompt ?? ""),
				session: typeof args.session === "string" && args.session.trim() ? args.session.trim() : "main",
				wait: args.wait !== false,
			};
			if (args.whenBusy === "steer") body.whenBusy = "steer";
			if (args.via === "app") body.via = "app";
			const res = await apiCall(t, "POST", `/agents/${encodeURIComponent(agent)}/prompt`, body);
			return jsonText(res);
		},
	},
	{
		name: "events",
		description: "Read or wait for SSE events emitted by the target Pine (/events/stream). Supports MQTT topic wildcards (+ and #), monotonic seq cursor, and waitMs timeout.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				topic: { type: "string", description: "Topic filter pattern, e.g. \"#\", \"agent/+/done\", \"agent/+/tool\", \"approval/#\", \"question/#\" (default: \"#\")." },
				after: { type: "number", description: "Only return events with seq > after (default: 0)." },
				waitMs: { type: "number", description: "If no matching event exists after cursor yet, wait up to waitMs ms (0–30000, default: 0)." },
				limit: { type: "number", description: "Max events to return (default: 50, max: 200)." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			const topic = typeof args.topic === "string" && args.topic.trim() ? args.topic.trim() : "#";
			const after = typeof args.after === "number" && Number.isFinite(args.after) ? args.after : 0;
			const waitMs = Math.max(0, Math.min(MAX_WAIT_MS, typeof args.waitMs === "number" && Number.isFinite(args.waitMs) ? args.waitMs : DEFAULT_WAIT_MS));
			const limit = Math.max(1, Math.min(200, typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.floor(args.limit) : 50));

			let matching = t.events.filter((e) => e.seq > after && matchesAny([topic], e.topic));
			if (matching.length === 0 && waitMs > 0) {
				const arrived = await new Promise<BufferedEvent | undefined>((resolve) => {
					const timer = setTimeout(() => {
						t.waiters.delete(waiter);
						resolve(undefined);
					}, waitMs);
					const waiter: EventWaiter = { topic, after, resolve, timer };
					t.waiters.add(waiter);
				});
				if (arrived) matching = t.events.filter((e) => e.seq > after && matchesAny([topic], e.topic));
			}

			return jsonText({
				cursor: t.seq,
				count: matching.length,
				events: matching.slice(-limit),
			});
		},
	},
	{
		name: "approve",
		description: "List pending approvals on the target Pine (when id is omitted) or decide one (POST /approvals/<id>).",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string", description: "Approval id to decide. Omit to list pending approvals." },
				allow: { type: "boolean", description: "Allow (true, default) or deny (false)." },
				always: { type: "boolean", description: "Remember for the rest of the conversation." },
				persist: { type: "boolean", description: "Save as a persistent permission rule." },
				values: { type: "object", description: "Secret/input values required by the approval prompt." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			if (typeof args.id !== "string" || !args.id.trim()) {
				return jsonText(await apiCall(t, "GET", "/approvals"));
			}
			const body: Record<string, unknown> = {
				allow: args.allow !== false,
				always: args.always === true,
				persist: args.persist === true,
			};
			if (args.values && typeof args.values === "object" && !Array.isArray(args.values)) body.values = args.values;
			return jsonText(await apiCall(t, "POST", `/approvals/${encodeURIComponent(args.id.trim())}`, body));
		},
	},
	{
		name: "answer",
		description: "List open questions on the target Pine (when id is omitted), or answer/cancel one.",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "number", description: "Question id to settle. Omit to list open questions." },
				answer: { type: "string", description: "Answer text (or option number)." },
				cancel: { type: "boolean", description: "Cancel the question instead of answering." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			if (typeof args.id !== "number" || !Number.isInteger(args.id)) {
				return jsonText(await apiCall(t, "GET", "/questions"));
			}
			if (args.cancel === true) {
				return jsonText(await apiCall(t, "POST", `/questions/${args.id}/cancel`, {}));
			}
			if (typeof args.answer !== "string" || !args.answer.trim()) {
				throw new Error("answer text is required unless cancel: true");
			}
			return jsonText(await apiCall(t, "POST", `/questions/${args.id}/answer`, { answer: args.answer }));
		},
	},
	{
		name: "call",
		description: "Make an authenticated GET or POST request to any Control API endpoint on the target Pine (e.g. /agents, /tasks, /worktrees, /state, /agents/main/mode, /agents/main/undo).",
		inputSchema: {
			type: "object",
			required: ["path"],
			properties: {
				method: { type: "string", enum: ["GET", "POST"], description: "HTTP method (default: GET)." },
				path: { type: "string", description: "Endpoint path starting with / (may include query string)." },
				body: { type: "object", description: "JSON object body for POST requests." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			const method = args.method === "POST" ? "POST" : "GET";
			return jsonText(await apiCall(t, method, String(args.path ?? ""), args.body));
		},
	},
	{
		name: "mock_requests",
		description: "Inspect requests sent by the target Pine to the scripted mock model server (only available for throwaway mock instances).",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				last: { type: "number", description: "Number of most recent requests to return (default: 5)." },
				reset: { type: "boolean", description: "Clear recorded mock requests after reading." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			if (!t.mock) throw new Error("Target Pine is not using the driver's mock model server.");
			const last = Math.max(1, Math.min(50, typeof args.last === "number" && Number.isFinite(args.last) ? Math.floor(args.last) : 5));
			const all = t.mock.state.requests as any[];
			const out = {
				total: all.length,
				requests: all.slice(-last).map(summarizeMockRequest),
			};
			if (args.reset === true) all.length = 0;
			return jsonText(out);
		},
	},
	{
		name: "logs",
		description: "Read recent lines from the target Pine's data/pine.log and process stderr.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				lines: { type: "number", description: "Number of trailing lines to return (default: 60)." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			const lines = Math.max(1, Math.min(500, typeof args.lines === "number" && Number.isFinite(args.lines) ? Math.floor(args.lines) : 60));
			return jsonText(readLogTail(t, lines));
		},
	},
];

serve(
	{
		name: "pine-driver",
		version: "0.1.0",
		instructions: "Drives an isolated target Pine instance (Pine B) over its Control API and SSE event stream for self-testing. Call start first, then send/events/approve/answer/call/status/mock_requests/logs, and stop when done.",
	},
	tools,
);
