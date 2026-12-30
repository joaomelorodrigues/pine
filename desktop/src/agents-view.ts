// Pure data shaping for the built-in "agents" internal View: full-content agent operations,
// live delegation & sub-agent trees, triggers (event sources & schedules), live boards with real
// task text, and MCP/skill fleet wiring. No React, no DOM.
import { agentName } from "./agent-names.ts";
import type { AgentInfo, BoardView, Conversation, GoalInfo, SwarmInfo, Todo } from "./api.ts";
import type { Tab } from "./model.ts";
import { deriveSegments, type SessionSegmentTone } from "./sessions-view.ts";
import { baseName, oneLine, short } from "./text.ts";
import type { Holdings } from "./view-state.ts";
import { ENDED, type Job, type World } from "./view-world.ts";

export type AgentsFilter = "all" | "working" | "attention" | "idle";
export type AgentOpStatus = "asking" | "working" | "swarm" | "error" | "idle";

export interface AgentChildWork {
	jobId: number;
	agent: string;
	agentColor: string;
	kind: "subagent" | "delegate";
	label: string;
	doingText: string;
	status: "running" | "asking" | "done" | "failed";
	elapsedMs: number;
	startedAt?: number;
}

export interface AgentToolChip {
	tool: string;
	subject?: string;
	ok?: boolean;
	ms?: number;
	running?: boolean;
}

export interface AgentWorkItem {
	jobId?: number;
	session: string;
	conversationTitle: string;
	label: string;
	origin: string;
	doingText: string;
	tone: "default" | "info" | "warn" | "bad";
	elapsedMs: number;
	startedAt?: number;
	worktreeBranch?: string;
	ask?: { id: string; summary: string; tool: string };
	error?: string;
	steps?: { done: number; total: number; current?: string };
	segments: SessionSegmentTone[];
	swarm?: { status: string; round: number; until: number; checking: boolean; objective?: string };
	goal?: { status: string; round: number; until: number; objective?: string };
	children: AgentChildWork[];
	recentCalls: AgentToolChip[];
}

export interface AgentRecentRun {
	jobId: number;
	session: string;
	label: string;
	failed: boolean;
	error?: string;
	elapsedMs: number;
	finishedAt: number;
}

export interface AgentConvPill {
	session: string;
	title: string;
	busy: boolean;
	worktreeBranch?: string;
	lastAt: number;
}

export interface AgentOpCard {
	id: string;
	main: boolean;
	color: string;
	initials?: string;
	description: string;
	mode: string;
	heldMode?: string;
	modelLabel?: string;
	thinking?: string;
	status: AgentOpStatus;
	outside: boolean;
	activeWork: AgentWorkItem[];
	recentRuns: AgentRecentRun[];
	conversations: AgentConvPill[];
	sources: string[];
	schedules: string[];
	servers: string[];
	skills: string[];
	boardIds: number[];
	subagentCount: number;
}

export interface TriggerSourceItem {
	id: string;
	name: string;
	type?: string;
	events: number;
	lastAt?: number;
	failing: boolean;
	agents: string[];
}

export interface TriggerScheduleItem {
	name: string;
	agent?: string;
	when?: string;
	nextAt?: number;
	lastAt?: number;
}

export interface BoardTaskPreview {
	id: number;
	text: string;
	state: "open" | "taken" | "blocked" | "done" | "failed" | "";
	holder?: string;
	progressLabel?: string;
}

export interface BoardOpCard {
	id: number;
	label: string;
	scope: "local" | "agent" | "global";
	agent: string;
	session: string;
	counts: { open: number; taken: number; done: number; failed: number; blocked: number; notes: number };
	segments: SessionSegmentTone[];
	tasks: BoardTaskPreview[];
}

export interface FleetResourceItem {
	kind: "mcp" | "skill";
	name: string;
	agents: string[];
	activeNow: boolean;
}

export interface AgentsStats {
	total: number;
	working: number;
	attention: number;
	idle: number;
	subagents: number;
	boards: number;
	triggers: number;
}

const NARROW_TO_WIDE = ["manual", "plan", "safe", "auto", "bypass"];
const stricter = (a: string, b: string) => {
	const ia = NARROW_TO_WIDE.indexOf(a);
	const ib = NARROW_TO_WIDE.indexOf(b);
	return ia >= 0 && ib >= 0 && ia < ib;
};

function shortModel(model?: string): string | undefined {
	if (!model) return undefined;
	const parts = model.split("/");
	return parts.at(-1)?.trim() || model;
}

function describeJob(j: Job, world: World): { text: string; tone: "default" | "info" | "warn" | "bad" } {
	if (j.ask) return { text: `Needs approval: ${short(j.ask.summary || j.ask.tool, 54)}`, tone: "warn" };
	if (j.doing === "asking") return { text: "Needs your answer", tone: "warn" };
	if (j.doing === "failed") return { text: j.error ? short(oneLine(j.error), 64) : "Failed", tone: "bad" };
	if (j.doing === "done") return { text: "Finished", tone: "default" };
	if (j.doing === "cancelled") return { text: "Stopped", tone: "default" };
	if (j.doing === "writing") return { text: "Writing reply", tone: "info" };
	if (j.doing === "waiting") {
		const live = j.waitingOn.map((id) => world.jobs.get(id)).filter((x): x is Job => Boolean(x && !ENDED.includes(x.doing)));
		const subs = live.filter((x) => x.kind === "subagent").length;
		const peers = [...new Set(live.filter((x) => x.kind !== "subagent").map((x) => agentName(x.agent)))];
		const parts = [...peers, ...(subs ? [`${subs} ${subs === 1 ? "sub-agent" : "sub-agents"}`] : [])];
		return { text: parts.length ? `Waiting on ${parts.join(", ")}` : "Waiting", tone: "info" };
	}
	if (j.doing === "tool" && j.tool) {
		if (j.skill) return { text: `Reading skill: ${j.skill}`, tone: "info" };
		if (j.tool === "bash" || j.tool === "mcp_pine_bash") {
			return { text: j.subject ? `$ ${short(oneLine(j.subject), 54)}` : "Running command", tone: "default" };
		}
		if (j.tool === "edit" || j.tool === "write" || j.tool === "mcp_pine_edit" || j.tool === "mcp_pine_write") {
			return { text: j.subject ? `Editing ${baseName(j.subject)}` : "Editing file", tone: "default" };
		}
		if (j.tool === "read" || j.tool === "mcp_pine_read") {
			return { text: j.subject ? `Reading ${baseName(j.subject)}` : "Reading file", tone: "default" };
		}
		if (/(^|__|_)browser_/.test(j.tool)) {
			return { text: j.subject ? `Browser: ${short(oneLine(j.subject), 48)}` : `Using ${j.tool.replace(/^mcp__[^_]+__/, "")}`, tone: "info" };
		}
		const clean = j.tool.replace(/^mcp__[^_]+__/, "");
		return { text: j.subject ? `${clean} ${short(oneLine(j.subject), 44)}` : `Using ${clean}`, tone: "default" };
	}
	return { text: j.tools === 0 ? "Starting turn" : "Thinking", tone: "default" };
}

function originText(j: Job): string {
	switch (j.from.k) {
		case "you":
			return "from you";
		case "clock":
			return j.from.name ? `schedule ${j.from.name}` : "scheduled";
		case "source":
			return `source ${j.from.name}`;
		case "outside":
			return j.from.name;
		case "agent":
			return `from ${agentName(j.from.id)}`;
		case "copy":
			return `sub-agent of ${agentName(j.from.id)}`;
		case "pine":
			return "pine";
	}
}

export interface BuildAgentsInput {
	world: World;
	now: number;
	agents: ReadonlyArray<AgentInfo>;
	colorOf: (agent: string) => string;
	holdings: ReadonlyMap<string, Holdings>;
	conversations: ReadonlyMap<string, readonly Conversation[]>;
	titleOf: (agent: string, session: string) => string;
	tabs: ReadonlyArray<Tab>;
	todosByKey: ReadonlyMap<string, readonly Todo[]>;
	goalsByKey: ReadonlyMap<string, GoalInfo>;
	swarmsByKey: ReadonlyMap<string, SwarmInfo>;
	boardDetails: ReadonlyMap<number, BoardView>;
}

/** Builds the complete deep Agents operations view model from live Pine state. */
export function buildAgentsView(input: BuildAgentsInput): {
	agents: AgentOpCard[];
	sources: TriggerSourceItem[];
	schedules: TriggerScheduleItem[];
	boards: BoardOpCard[];
	resources: FleetResourceItem[];
	stats: AgentsStats;
} {
	const { world, now, agents, colorOf, holdings, conversations, titleOf, tabs, todosByKey, goalsByKey, swarmsByKey, boardDetails } = input;
	const tabMap = new Map<string, Tab>();
	for (const t of tabs) if (t.kind === "chat") tabMap.set(`${t.agent}:${t.session}`, t);

	const convByAgent = new Map<string, Map<string, Conversation>>();
	for (const [agentId, list] of conversations) {
		const m = new Map<string, Conversation>();
		for (const c of list) {
			if (!c.archived && !c.session.endsWith("~u") && !c.session.startsWith("_t")) m.set(c.session, c);
		}
		convByAgent.set(agentId, m);
	}

	// Group jobs by root so delegations & sub-agents attach cleanly beneath their parent work.
	const childrenByRoot = new Map<number, Job[]>();
	const activeByAgent = new Map<string, Job[]>();
	const recentByAgent = new Map<string, Job[]>();

	for (const j of world.jobs.values()) {
		const running = !ENDED.includes(j.doing);
		if (j.depth > 0) {
			if (running || (j.finished !== undefined && now - (j.finished - world.skew) < 90_000)) {
				(childrenByRoot.get(j.root) ?? childrenByRoot.set(j.root, []).get(j.root)!).push(j);
			}
			// Cross-agent delegations also count as active work on the target agent.
			if (j.kind !== "subagent" && running) {
				(activeByAgent.get(j.agent) ?? activeByAgent.set(j.agent, []).get(j.agent)!).push(j);
			}
			continue;
		}
		if (running || world.asksOpen(j)) {
			(activeByAgent.get(j.agent) ?? activeByAgent.set(j.agent, []).get(j.agent)!).push(j);
		} else if (j.finished !== undefined) {
			(recentByAgent.get(j.agent) ?? recentByAgent.set(j.agent, []).get(j.agent)!).push(j);
		}
	}

	// Active MCP servers and skills right now (for highlighting in the resource matrix).
	const activeMcp = new Set<string>();
	const activeSkills = new Set<string>();
	for (const j of world.jobs.values()) {
		if (ENDED.includes(j.doing)) continue;
		if (j.skill) activeSkills.add(j.skill);
		const m = /^mcp__([A-Za-z0-9_-]+?)__/.exec(j.tool ?? "");
		if (m) activeMcp.add(m[1]);
	}

	// Build Boards first so agents can link to their boards.
	const boardPriority = (s: BoardTaskPreview["state"]) => (s === "blocked" ? 0 : s === "failed" ? 1 : s === "taken" ? 2 : s === "open" ? 3 : 4);
	const boards: BoardOpCard[] = world.boards.map((b) => {
		const detail = boardDetails.get(b.id);
		const tasks: BoardTaskPreview[] = detail
			? [...detail.tasks]
					.sort((a, x) => boardPriority(a.state) - boardPriority(x.state) || x.updated - a.updated)
					.slice(0, 4)
					.map((t) => ({
						id: t.id,
						text: short(oneLine(t.text), 68),
						state: t.state,
						holder: t.holder,
						progressLabel: t.progress
							? [
									t.progress.total ? `${t.progress.current}/${t.progress.total}` : String(t.progress.current),
									t.progress.unit,
									t.progress.label,
								]
									.filter(Boolean)
									.join(" ")
							: undefined,
					}))
			: [];
		const label = b.name || (b.scope === "local" ? `${agentName(b.agent)} · ${titleOf(b.agent, b.session)}` : b.scope === "agent" ? `${agentName(b.agent)} board` : `Board #${b.id}`);
		return {
			id: b.id,
			label,
			scope: b.scope,
			agent: b.agent,
			session: b.session,
			counts: b.counts,
			segments: deriveSegments({
				board: b,
				running: b.counts.taken > 0,
				needsAttention: b.counts.blocked > 0,
				failed: b.counts.failed > 0,
			}),
			tasks,
		};
	});

	// Build Agent cards.
	let totalSubagents = 0;
	const agentCards: AgentOpCard[] = agents.map((a) => {
		const hold = holdings.get(a.id);
		const convMap = convByAgent.get(a.id);
		const activeJobs = (activeByAgent.get(a.id) ?? []).sort((x, y) => Number(Boolean(y.ask)) - Number(Boolean(x.ask)) || x.started - y.started);
		const recentJobs = (recentByAgent.get(a.id) ?? []).sort((x, y) => (y.finished ?? 0) - (x.finished ?? 0)).slice(0, 2);

		let outside = false;
		let heldMode: string | undefined;
		let agentSubagents = 0;
		const seenSession = new Set<string>();

		const activeWork: AgentWorkItem[] = activeJobs.map((j) => {
			seenSession.add(j.session);
			const key = `${j.agent}:${j.session}`;
			const room = world.rooms.get(key);
			if (room?.outside) outside = true;
			const modeNow = room?.mode;
			if (modeNow && stricter(modeNow, a.mode)) heldMode = modeNow;

			const tab = tabMap.get(key);
			const conv = convMap?.get(j.session);
			const todos = tab?.steps?.items?.length ? tab.steps.items : todosByKey.get(key);
			const swarmInfo = swarmsByKey.get(key);
			const worldSwarm = world.swarms.get(key);
			const swarm = swarmInfo
				? { status: swarmInfo.status, round: swarmInfo.round, until: swarmInfo.until, checking: swarmInfo.status === "active" && swarmInfo.checking !== undefined, objective: swarmInfo.objective }
				: worldSwarm
					? { status: worldSwarm.status, round: worldSwarm.round, until: worldSwarm.until, checking: worldSwarm.status === "active" && worldSwarm.checking !== undefined }
					: undefined;
			const goalInfo = goalsByKey.get(key);
			const goal = goalInfo ? { status: goalInfo.status, round: goalInfo.round, until: goalInfo.until, objective: goalInfo.objective } : undefined;
			const board = world.boards.find((b) => b.scope === "local" && b.agent === j.agent && b.session === j.session);

			const children: AgentChildWork[] = (childrenByRoot.get(j.id) ?? [])
				.sort((x, y) => x.started - y.started)
				.slice(0, 6)
				.map((c) => {
					const cRunning = !ENDED.includes(c.doing);
					if (cRunning) agentSubagents++;
					const cDesc = describeJob(c, world);
					return {
						jobId: c.id,
						agent: c.agent,
						agentColor: colorOf(c.agent),
						kind: c.kind === "subagent" ? "subagent" : "delegate",
						label: c.label || (c.kind === "subagent" ? "Sub-agent" : `${agentName(c.agent)} task`),
						doingText: cDesc.text,
						status: c.ask ? "asking" : cRunning ? "running" : c.doing === "failed" ? "failed" : "done",
						elapsedMs: Math.max(0, (c.finished ?? now + world.skew) - c.started),
						startedAt: cRunning ? c.started - world.skew : undefined,
					};
				});

			// Build recent tool trail (enrich from open tab parts when available).
			const liveToolParts = (tab?.work?.parts ?? []).filter((p): p is Extract<typeof p, { p: "tool" }> => p.p === "tool");
			const recentCalls: AgentToolChip[] = liveToolParts.length
				? liveToolParts.slice(-6).map((p) => ({
						tool: p.tool.replace(/^mcp__[^_]+__/, ""),
						subject: p.subject ? short(oneLine(p.subject), 28) : undefined,
						ok: p.status === "ok" ? true : p.status === "fail" ? false : undefined,
						ms: p.ms,
						running: p.status === "run",
					}))
				: j.calls.slice(-6).map((c, idx, arr) => ({
						tool: c.tool.replace(/^mcp__[^_]+__/, ""),
						subject: idx === arr.length - 1 && j.doing === "tool" && j.subject ? short(oneLine(j.subject), 28) : undefined,
						ok: c.ok,
						ms: c.ms,
						running: c.ms === undefined && j.doing === "tool" && idx === arr.length - 1,
					}));

			const desc = describeJob(j, world);
			const running = !ENDED.includes(j.doing);
			const currentStep = todos?.find((t) => t.status === "in_progress")?.text;
			const steps = todos?.length
				? { done: todos.filter((t) => t.status === "done").length, total: todos.length, current: currentStep }
				: j.steps
					? { done: j.steps.done, total: j.steps.total }
					: undefined;

			const rawTitle = titleOf(j.agent, j.session);
			const conversationTitle = rawTitle && rawTitle !== j.session ? rawTitle : j.session === "main" ? "Main" : j.session;

			return {
				jobId: j.id,
				session: j.session,
				conversationTitle,
				label: j.label || conversationTitle,
				origin: originText(j),
				doingText: desc.text,
				tone: desc.tone,
				elapsedMs: Math.max(0, (j.finished ?? now + world.skew) - j.started),
				startedAt: running ? j.started - world.skew : undefined,
				worktreeBranch: conv?.worktree?.branch,
				ask: j.ask,
				error: j.error,
				steps,
				segments: deriveSegments({
					board,
					todos,
					goal,
					swarm,
					job: j,
					running,
					needsAttention: Boolean(j.ask || world.asksOpen(j)),
					failed: j.doing === "failed",
				}),
				swarm,
				goal,
				children,
				recentCalls,
			};
		});

		// Include active/waiting swarms on this agent even between turns so swarm leads stay prominent.
		for (const [key, sw] of swarmsByKey) {
			if (sw.agent !== a.id || seenSession.has(sw.session)) continue;
			if (sw.status !== "active" && sw.status !== "waiting") continue;
			const board = world.boards.find((b) => b.scope === "local" && b.agent === a.id && b.session === sw.session);
			const conv = convMap?.get(sw.session);
			activeWork.push({
				session: sw.session,
				conversationTitle: titleOf(a.id, sw.session),
				label: short(oneLine(sw.objective || titleOf(a.id, sw.session)), 72),
				origin: "swarm",
				doingText: sw.status === "waiting" ? "Swarm waiting on your answer" : sw.checking !== undefined ? `Checking round ${sw.round}/${sw.until}` : `Swarm · round ${sw.round} of ${sw.until}`,
				tone: sw.status === "waiting" ? "warn" : "info",
				elapsedMs: 0,
				worktreeBranch: conv?.worktree?.branch,
				segments: deriveSegments({
					board,
					swarm: { status: sw.status, round: sw.round, until: sw.until, checking: sw.checking !== undefined },
					running: sw.status === "active",
					needsAttention: sw.status === "waiting",
					failed: false,
				}),
				swarm: { status: sw.status, round: sw.round, until: sw.until, checking: sw.checking !== undefined, objective: sw.objective },
				children: [],
				recentCalls: [],
			});
		}

		totalSubagents += agentSubagents;

		const hasAsk = activeWork.some((w) => w.ask || w.tone === "warn");
		const hasSwarm = activeWork.some((w) => w.swarm?.status === "active");
		const hasWorking = activeWork.length > 0;
		const recentFailed = !hasWorking && recentJobs[0]?.doing === "failed";
		const status: AgentOpStatus = hasAsk ? "asking" : hasSwarm ? "swarm" : hasWorking ? "working" : recentFailed ? "error" : "idle";

		const convPills: AgentConvPill[] = [...(convMap?.values() ?? [])]
			.sort((x, y) => Number(Boolean(world.rooms.get(`${a.id}:${y.session}`)?.busy)) - Number(Boolean(world.rooms.get(`${a.id}:${x.session}`)?.busy)) || y.last - x.last)
			.slice(0, 4)
			.map((c) => ({
				session: c.session,
				title: titleOf(a.id, c.session),
				busy: Boolean(world.rooms.get(`${a.id}:${c.session}`)?.busy),
				worktreeBranch: c.worktree?.branch,
				lastAt: c.last,
			}));

		const agentBoards = boards.filter((b) => b.agent === a.id).map((b) => b.id);

		return {
			id: a.id,
			main: a.main,
			color: colorOf(a.id),
			initials: a.initials,
			description: short(oneLine(a.description || ""), 110),
			mode: a.mode,
			heldMode,
			modelLabel: shortModel(a.model),
			thinking: a.thinking && a.thinking !== "off" ? a.thinking : undefined,
			status,
			outside,
			activeWork,
			recentRuns: recentJobs.map((j) => ({
				jobId: j.id,
				session: j.session,
				label: j.label || titleOf(j.agent, j.session),
				failed: j.doing === "failed",
				error: j.error,
				elapsedMs: Math.max(0, (j.finished ?? j.heard) - j.started),
				finishedAt: (j.finished ?? j.heard) - world.skew,
			})),
			conversations: convPills,
			sources: hold?.sources ?? [],
			schedules: hold?.schedules ?? [],
			servers: hold?.servers ?? [],
			skills: hold?.skills ?? [],
			boardIds: agentBoards,
			subagentCount: agentSubagents,
		};
	});

	// Sort agents: asking -> swarm/working -> recent error -> idle (main first among equals).
	const statusRank: Record<AgentOpStatus, number> = { asking: 0, swarm: 1, working: 2, error: 3, idle: 4 };
	agentCards.sort((a, b) => statusRank[a.status] - statusRank[b.status] || Number(b.main) - Number(a.main) || a.id.localeCompare(b.id));

	// Triggers: Event sources & Schedules.
	const sources: TriggerSourceItem[] = world
		.inputs()
		.filter((st) => st.kind !== "you" && st.kind !== "clock")
		.map((st) => {
			const info = world.sourceInfo.get(st.id);
			return {
				id: st.id,
				name: st.name,
				type: st.type,
				events: st.count,
				lastAt: st.last !== undefined ? st.last - world.skew : undefined,
				failing: Boolean(info?.failing),
				agents: info?.agents ?? [],
			};
		});

	const schedules: TriggerScheduleItem[] = [...world.schedules]
		.sort((a, b) => (a.next ?? Infinity) - (b.next ?? Infinity) || a.name.localeCompare(b.name))
		.map((sc) => ({
			name: sc.name,
			agent: world.places.has(sc.scope) ? sc.scope : undefined,
			when: sc.when,
			nextAt: sc.next !== undefined ? sc.next - world.skew : undefined,
			lastAt: sc.last !== undefined ? sc.last - world.skew : undefined,
		}));

	// Shared MCP servers & skills matrix.
	const mcpMap = new Map<string, string[]>();
	const skillMap = new Map<string, string[]>();
	for (const a of agentCards) {
		for (const s of a.servers) (mcpMap.get(s) ?? mcpMap.set(s, []).get(s)!).push(a.id);
		for (const sk of a.skills) (skillMap.get(sk) ?? skillMap.set(sk, []).get(sk)!).push(a.id);
	}
	const resources: FleetResourceItem[] = [
		...[...mcpMap.entries()]
			.sort((a, b) => Number(activeMcp.has(b[0])) - Number(activeMcp.has(a[0])) || b[1].length - a[1].length || a[0].localeCompare(b[0]))
			.map(([name, list]): FleetResourceItem => ({ kind: "mcp", name, agents: list, activeNow: activeMcp.has(name) })),
		...[...skillMap.entries()]
			.sort((a, b) => Number(activeSkills.has(b[0])) - Number(activeSkills.has(a[0])) || b[1].length - a[1].length || a[0].localeCompare(b[0]))
			.map(([name, list]): FleetResourceItem => ({ kind: "skill", name, agents: list, activeNow: activeSkills.has(name) })),
	];

	const stats: AgentsStats = {
		total: agentCards.length,
		working: agentCards.filter((a) => a.status === "working" || a.status === "swarm").length,
		attention: agentCards.filter((a) => a.status === "asking" || a.status === "error").length,
		idle: agentCards.filter((a) => a.status === "idle").length,
		subagents: totalSubagents,
		boards: boards.length,
		triggers: sources.length + schedules.length,
	};

	return { agents: agentCards, sources, schedules, boards, resources, stats };
}

/** Human-friendly relative countdown for schedules ("in 4m", "in 2h", "due"). */
export function inTime(targetMs: number, now: number): string {
	const d = targetMs - now;
	if (d <= 1000) return "now";
	if (d < 60_000) return `in ${Math.ceil(d / 1000)}s`;
	if (d < 3_600_000) return `in ${Math.round(d / 60_000)}m`;
	if (d < 86_400_000) return `in ${Math.round(d / 3_600_000)}h`;
	return `in ${Math.round(d / 86_400_000)}d`;
}
