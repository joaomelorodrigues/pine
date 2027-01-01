// Offline Android review workspace, activated only when the Play review link is pasted into the
// existing pairing link field (`mobile-bridge.ts`). Keeps zero UI chrome, never touches stored
// preferences or native hosts, and lets native on-device speech and Read Aloud run normally.
import type { AgentInfo, Conversation, OpenConversation, PineEvent, Status, Task } from "../../desktop/src/api.ts";
import type { ServiceState } from "../../desktop/src/bridge.ts";

type DemoCallResult = { ok: boolean; status: number; data: unknown };

/** Review link pasted into the Android pairing field to open the offline demo workspace. */
export const DEMO_LINK = "https://pine-main.drcmda.workers.dev/#demo";

/** Whether `text` is the Android review demo link (`https://pine-main.drcmda.workers.dev/#demo` or `pine://demo`). */
export function isDemoLink(text: string): boolean {
	const clean = text.trim().toLowerCase();
	return clean === DEMO_LINK || clean === "pine://demo";
}

type DemoSessionData = {
	conv: Conversation;
	tasks: Task[];
};

export interface DemoBackend {
	readonly serviceState: ServiceState;
	call(method: "GET" | "POST", url: string, body?: unknown): Promise<DemoCallResult>;
	stop(): void;
}

const ok = (data: unknown): DemoCallResult => ({ ok: true, status: 200, data });

function replyFor(agent: string, prompt: string): string {
	const q = prompt.trim();
	if (/read\s*aloud|speak|audio|voice|play/i.test(q)) {
		return "Read Aloud uses Android on-device speech synthesis with a media playback foreground service so listening keeps going when you switch apps or lock your screen. Tap Stop in the composer or in the Android media notification whenever you're done.";
	}
	if (agent === "dev") {
		return `Got it — looking at "${q}" in this offline demo workspace.\n\nWhen paired with a real computer running Pine, the dev agent can inspect repositories, run tests, and stream progress right back to your phone.`;
	}
	return `Thanks for trying Pine Remote! You asked: "${q}".\n\nThis offline demo workspace lets you browse agents, send messages, change themes in Settings, and test Read Aloud background audio playback without pairing a computer.`;
}

function splitChunks(text: string): string[] {
	const words = text.split(/(\s+)/);
	const out: string[] = [];
	let buf = "";
	for (const w of words) {
		buf += w;
		if (buf.length >= 28) {
			out.push(buf);
			buf = "";
		}
	}
	if (buf) out.push(buf);
	return out;
}

export function createDemoBackend(emit: (event: string, value: unknown) => void, version = "0.112.0"): DemoBackend {
	const now = Date.now();
	let nextEventId = 1;
	let nextTaskId = 10;
	const timers = new Set<ReturnType<typeof setTimeout>>();

	const serviceState: ServiceState = {
		status: "ready",
		mode: "auto",
		started: true,
		home: "~/.pine-demo",
		version,
		from: "demo",
		host: "demo",
		label: "Demo workspace",
	};

	const agents: AgentInfo[] = [
		{
			id: "main",
			main: true,
			description: "General assistant for everyday notes, summaries, and questions.",
			workspace: "~/.pine-demo/agents/main",
			model: "demo/assistant",
			onboarded: true,
			mode: "auto",
			thinking: "medium",
			delegates: ["dev"],
		},
		{
			id: "dev",
			main: false,
			description: "Coding assistant for reviewing code, checking diffs, and running tests.",
			color: "#4f86f7",
			initials: "DV",
			workspace: "~/.pine-demo/agents/dev",
			model: "demo/coder",
			mode: "auto",
			thinking: "high",
			delegates: [],
		},
	];

	const sessions = new Map<string, Map<string, DemoSessionData>>([
		[
			"main",
			new Map<string, DemoSessionData>([
				[
					"main",
					{
						conv: {
							session: "main",
							name: "Welcome to Pine Remote",
							topic: "Welcome to Pine Remote",
							tasks: 2,
							last: now - 120_000,
							pinned: true,
							open: true,
						},
						tasks: [
							{
								id: 1,
								agent: "main",
								session: "main",
								kind: "prompt",
								prompt: "Give me a quick overview of what I can test in this workspace.",
								status: "done",
								created: now - 300_000,
								started: now - 299_000,
								finished: now - 295_000,
								result:
									"Welcome to Pine Remote! Normally this app pairs over an encrypted connection with Pine running on your own computer.\n\nIn this offline demo workspace, you can switch agents in the sidebar, send messages below, check Settings, or try Read Aloud by tapping the speaker icon in the composer or under any reply.",
								depth: 0,
								meta: { model: "demo/assistant", thinking: "medium" },
							},
							{
								id: 2,
								agent: "main",
								session: "main",
								kind: "prompt",
								prompt: "How does Read Aloud work when I switch apps or lock my phone?",
								status: "done",
								created: now - 125_000,
								started: now - 124_000,
								finished: now - 120_000,
								result:
									"When you tap Read Aloud, Pine Remote speaks responses aloud using Android on-device text-to-speech. A media playback notification appears in the notification shade and on the lock screen so listening keeps going while you switch apps, and you can tap Stop at any time to end playback immediately.",
								depth: 0,
								meta: { model: "demo/assistant", thinking: "medium" },
							},
						],
					},
				],
				[
					"morning-notes",
					{
						conv: {
							session: "morning-notes",
							name: "Morning checklist",
							topic: "Morning checklist",
							tasks: 1,
							last: now - 3_600_000,
							pinned: false,
							open: true,
						},
						tasks: [
							{
								id: 3,
								agent: "main",
								session: "morning-notes",
								kind: "prompt",
								prompt: "Summarize today's short checklist.",
								status: "done",
								created: now - 3_605_000,
								started: now - 3_604_000,
								finished: now - 3_600_000,
								result:
									"Here is your checklist for today:\n\n- Review open pull requests before noon\n- Verify the Android release notes and store listing\n- Pick up coffee beans on the way home",
								depth: 0,
								meta: { model: "demo/assistant", thinking: "medium" },
							},
						],
					},
				],
			]),
		],
		[
			"dev",
			new Map<string, DemoSessionData>([
				[
					"main",
					{
						conv: {
							session: "main",
							name: "Release notes check",
							topic: "Release notes check",
							tasks: 1,
							last: now - 1_800_000,
							pinned: false,
							open: true,
						},
						tasks: [
							{
								id: 4,
								agent: "dev",
								session: "main",
								kind: "prompt",
								prompt: "Check the Android manifest permissions before we ship.",
								status: "done",
								created: now - 1_805_000,
								started: now - 1_804_000,
								finished: now - 1_800_000,
								result:
									"Checked `AndroidManifest.xml`:\n\n- `INTERNET` and `ACCESS_NETWORK_STATE` for encrypted peer connections\n- `RECORD_AUDIO` requested only when tapping dictation\n- `FOREGROUND_SERVICE_MEDIA_PLAYBACK` for user-initiated Read Aloud background audio\n\nEverything looks clean and minimal.",
								depth: 0,
								meta: { model: "demo/coder", thinking: "high" },
							},
						],
					},
				],
			]),
		],
	]);

	let tabsState: { tabs: Array<{ agent: string; session: string }>; active: number; code: boolean } = {
		tabs: [{ agent: "main", session: "main" }],
		active: 0,
		code: false,
	};
	let sidebarState: Record<string, unknown> | null = null;

	const pushEvent = (topic: string, payload: Record<string, unknown>) => {
		const ev: PineEvent = { id: nextEventId++, ts: Date.now(), topic, source: "demo", payload, trust: "owner" };
		emit("events", [ev]);
	};

	const ensureSession = (agentId: string, sessionId: string): DemoSessionData => {
		let map = sessions.get(agentId);
		if (!map) {
			map = new Map();
			sessions.set(agentId, map);
		}
		let entry = map.get(sessionId);
		if (!entry) {
			entry = {
				conv: { session: sessionId, tasks: 0, last: Date.now(), pinned: false, open: true },
				tasks: [],
			};
			map.set(sessionId, entry);
		}
		return entry;
	};

	const agentOf = (id: string) => agents.find((a) => a.id === id) ?? agents[0];

	const statusPayload = (): Status => ({
		limiter: {},
		running: [],
		queued: [],
		background: [],
		sessions: [...sessions.entries()].flatMap(([agent, map]) =>
			[...map.values()].map((s) => ({
				agent,
				session: s.conv.session,
				busy: false,
				trust: "owner",
				mode: "auto",
			})),
		),
		modes: Object.fromEntries(agents.map((a) => [a.id, a.mode])),
		agents: agents.map((a) => a.id),
		approvals: 0,
		questions: 0,
		bypassWhenTainted: false,
	});

	const schedule = (fn: () => void, ms: number) => {
		const t = setTimeout(() => {
			timers.delete(t);
			fn();
		}, ms);
		timers.add(t);
	};

	const call = async (method: "GET" | "POST", rawUrl: string, body?: unknown): Promise<DemoCallResult> => {
		const parsed = new URL(rawUrl, "https://demo.local");
		const pathname = parsed.pathname;
		const q = parsed.searchParams;
		const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;

		if (method === "GET") {
			if (pathname === "/agents") return ok(agents);
			if (pathname === "/status") return ok(statusPayload());
			if (pathname === "/ui/tabs") return ok(tabsState);
			if (pathname === "/ui/sidebar") return ok({ sidebar: sidebarState });
			if (pathname === "/zones") return ok({ zones: [], pinnedAt: 0, archived: {} });
			if (pathname === "/notices") return ok({ notices: [] });
			if (pathname === "/peers") {
				return ok({
					peerId: "",
					shortId: "",
					publicKey: "",
					enabled: false,
					visible: false,
					service: "",
					webrtcAvailable: false,
					hostOnline: false,
					peers: [],
					invites: [],
					nearby: [],
					lanPending: [],
					lanOutgoing: [],
					lanPausedUntil: 0,
					remoteAgents: [],
				});
			}
			if (pathname === "/peers/chats") return ok({ chats: [] });
			if (pathname === "/peers/nearby") return ok({ peers: [] });
			if (pathname === "/git/status") return ok({ folders: {}, worktrees: {} });
			if (pathname === "/shares") return ok({ shares: [], remote: [] });
			if (pathname === "/models") return ok(["demo/assistant", "demo/coder"]);
			if (pathname === "/models/providers") return ok([]);
			if (pathname === "/models/servers") return ok([]);
			if (pathname === "/models/local") return ok({ found: [] });
			if (pathname === "/skills" || pathname === "/skills/unread" || pathname === "/skills/folders") return ok([]);
			if (pathname === "/mcp") return ok([]);
			if (pathname === "/mcp/states") return ok({});
			if (pathname === "/sources" || pathname === "/sources/types") return ok([]);
			if (pathname === "/schedules" || pathname === "/routes" || pathname === "/boards" || pathname === "/programs" || pathname === "/events") return ok([]);
			if (pathname === "/work") return ok({ boards: [], todos: [], goals: [], swarms: [] });
			if (pathname === "/settings") return ok([]);
			if (pathname === "/manual") return ok([]);
			if (pathname === "/acp") return ok({ installed: [], active: [] });
			if (pathname === "/acp/available") return ok([]);
			if (pathname === "/chrome") return ok({ set: false, browsers: [], folder: "" });
			if (pathname === "/releases/latest") return ok({ release: null });
			if (pathname === "/releases/timeline") return ok({ timeline: null });
			if (pathname === "/ui/push/info") return ok({});
			if (pathname === "/overview") {
				return ok({
					version,
					home: "~/.pine-demo",
					main: "main",
					platform: "android",
					sandbox: true,
					warnings: [],
					modelNotes: [],
					log: "",
				});
			}
			if (pathname === "/tasks") {
				const agent = q.get("agent") ?? "main";
				const session = q.get("session");
				if (session) {
					const entry = sessions.get(agent)?.get(session);
					return ok(entry ? [...entry.tasks].reverse() : []);
				}
				const all: Task[] = [];
				for (const [aid, map] of sessions) {
					if (q.get("agent") && aid !== agent) continue;
					for (const entry of map.values()) all.push(...entry.tasks);
				}
				return ok(all.sort((a, b) => b.id - a.id));
			}
			const taskMatch = /^\/tasks\/(\d+)(?:\/(transcript))?$/.exec(pathname);
			if (taskMatch) {
				const id = Number(taskMatch[1]);
				let found: Task | undefined;
				for (const map of sessions.values()) {
					for (const entry of map.values()) {
						const t = entry.tasks.find((x) => x.id === id);
						if (t) found = t;
					}
				}
				if (!found) return { ok: false, status: 404, data: { error: "not found" } };
				if (taskMatch[2] === "transcript") {
					return ok({
						task: found,
						entries: [
							{ kind: "user", text: found.prompt },
							...(found.result ? [{ kind: "text", text: found.result }] : []),
						],
						model: found.meta.model,
						thinking: found.meta.thinking,
					});
				}
				return ok(found);
			}

			const agentMatch = /^\/agents\/([^/]+)\/(.+)$/.exec(pathname);
			if (agentMatch) {
				const agentId = decodeURIComponent(agentMatch[1]);
				const sub = agentMatch[2];
				const ag = agentOf(agentId);
				const sessionId = q.get("session") ?? "main";
				if (sub === "sessions") {
					const map = sessions.get(agentId);
					return ok(map ? [...map.values()].map((x) => x.conv) : []);
				}
				if (sub === "open") {
					const entry = ensureSession(agentId, sessionId);
					const openConv: OpenConversation = {
						title: entry.conv.name ?? entry.conv.topic,
						titled: Boolean(entry.conv.name),
						folder: { workspace: ag.workspace },
						model: { model: ag.model },
						thinking: { thinking: ag.thinking },
						mode: { mode: ag.mode, level: ag.mode },
						worktree: null,
						bookmarks: [],
						todos: [],
						programs: [],
						boards: [],
					};
					return ok(openConv);
				}
				if (sub === "folder") return ok({ workspace: ag.workspace });
				if (sub === "model") return ok({ model: ag.model });
				if (sub === "thinking") return ok({ thinking: ag.thinking });
				if (sub === "mode") return ok({ mode: ag.mode, level: ag.mode });
				if (sub === "worktree") return ok({ worktree: null });
				if (sub === "nudge") return ok({ nudge: null });
				if (sub === "goal" || sub === "swarm" || sub === "quota" || sub === "design" || sub === "canvas") return ok({});
				if (sub === "live") return ok({ events: [], running: [] });
				if (sub === "bookmarks" || sub === "todos" || sub === "boards" || sub === "sources" || sub === "folders" || sub === "shares" || sub === "artifacts" || sub === "files") return ok([]);
			}
			return ok({});
		}

		// POST routes
		if (pathname === "/ui/tabs") {
			if (Array.isArray(b.tabs)) {
				tabsState = {
					tabs: b.tabs as Array<{ agent: string; session: string }>,
					active: typeof b.active === "number" ? b.active : 0,
					code: Boolean(b.code),
				};
			}
			return ok({ ok: true });
		}
		if (pathname === "/ui/sidebar") {
			sidebarState = { ...(sidebarState ?? {}), ...b };
			return ok({ sidebar: sidebarState });
		}
		if (pathname === "/browser/embedded") return ok({ ok: true });

		const postAgent = /^\/agents\/([^/]+)\/(.+)$/.exec(pathname);
		if (postAgent) {
			const agentId = decodeURIComponent(postAgent[1]);
			const sub = postAgent[2];
			const ag = agentOf(agentId);
			const sessionId = typeof b.session === "string" && b.session ? b.session : "main";

			if (sub === "prompt") {
				const promptText = typeof b.prompt === "string" ? b.prompt.trim() : "";
				const entry = ensureSession(agentId, sessionId);
				const id = nextTaskId++;
				const started = Date.now();
				const fullReply = replyFor(agentId, promptText || "Hello");
				const task: Task = {
					id,
					agent: agentId,
					session: sessionId,
					kind: "prompt",
					prompt: promptText,
					status: "running",
					created: started,
					started,
					depth: 0,
					meta: { model: ag.model, thinking: ag.thinking },
				};
				entry.tasks.push(task);
				entry.conv.tasks = entry.tasks.length;
				entry.conv.last = started;
				if (!entry.conv.name && !entry.conv.topic && promptText) {
					entry.conv.topic = promptText.slice(0, 48);
				}

				const chunks = splitChunks(fullReply);
				schedule(() => {
					pushEvent(`agent/${agentId}/started`, {
						task: id,
						root: id,
						agent: agentId,
						session: sessionId,
						kind: "prompt",
						prompt: promptText,
						depth: 0,
						started,
					});
					chunks.forEach((chunk, idx) => {
						schedule(() => {
							pushEvent(`agent/${agentId}/delta`, {
								task: id,
								root: id,
								agent: agentId,
								session: sessionId,
								text: chunk,
								depth: 0,
							});
						}, (idx + 1) * 45);
					});
					schedule(() => {
						task.status = "done";
						task.finished = Date.now();
						task.result = fullReply;
						entry.conv.last = task.finished;
						pushEvent(`agent/${agentId}/message`, {
							task: id,
							root: id,
							agent: agentId,
							session: sessionId,
							stopReason: "stop",
							depth: 0,
						});
						pushEvent(`agent/${agentId}/done`, {
							task: id,
							root: id,
							agent: agentId,
							session: sessionId,
							text: fullReply,
							status: "done",
							depth: 0,
						});
					}, (chunks.length + 1) * 45 + 30);
				}, 20);

				return ok({ task: id });
			}
			if (sub === "pin") {
				const entry = ensureSession(agentId, sessionId);
				entry.conv.pinned = Boolean(b.pinned);
				return ok({ pinned: entry.conv.pinned });
			}
			if (sub === "rename") {
				const entry = ensureSession(agentId, sessionId);
				const to = typeof b.to === "string" ? b.to.trim() : "";
				if (to) entry.conv.name = to;
				return ok({ session: sessionId, name: entry.conv.name });
			}
			if (sub === "remove") {
				sessions.get(agentId)?.delete(sessionId);
				return ok({ removed: true, unsubscribed: [], sources: [], servers: [] });
			}
			if (sub === "reset") {
				const entry = sessions.get(agentId)?.get(sessionId);
				if (entry) {
					entry.tasks = [];
					entry.conv.tasks = 0;
				}
				return ok({ reset: true });
			}
		}

		return ok({ ok: true });
	};

	const stop = () => {
		for (const t of timers) clearTimeout(t);
		timers.clear();
	};

	return { serviceState, call, stop };
}
