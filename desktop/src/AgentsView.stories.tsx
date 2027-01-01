import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect } from "storybook/test";
import { AgentsBoard } from "./AgentsView.tsx";
import type { AgentOpCard, AgentsStats, BoardOpCard, FleetResourceItem, TriggerScheduleItem, TriggerSourceItem } from "./agents-view.ts";

const NOW = 1_770_000_000_000;

const AGENTS: AgentOpCard[] = [
	{
		id: "pine_gh",
		main: false,
		color: "#e0805a",
		initials: "GH",
		description: "Watches pmndre/pine PRs, reviews diffs against CI, and queues merges for approval.",
		mode: "safe",
		modelLabel: "claude-sonnet-4",
		thinking: "medium",
		status: "asking",
		outside: true,
		activeWork: [
			{
				jobId: 101,
				session: "pr-748",
				conversationTitle: "PR #748 review",
				label: "Vet external PR #748: relay backoff jitter",
				origin: "source github",
				doingText: "Needs approval: gh pr merge 748 --squash",
				tone: "warn",
				elapsedMs: 171_000,
				startedAt: NOW - 171_000,
				ask: { id: "a1", tool: "bash", summary: "gh pr merge 748 --squash in pmndre/pine" },
				steps: { done: 3, total: 4, current: "Merge approved PR after CI check" },
				segments: ["done", "done", "done", "warn"],
				children: [],
				recentCalls: [
					{ tool: "bash", subject: "gh pr diff 748", ok: true, ms: 420 },
					{ tool: "bash", subject: "gh pr checks 748", ok: true, ms: 310 },
					{ tool: "bash", subject: "gh pr merge 748", running: true },
				],
			},
		],
		recentRuns: [],
		conversations: [{ session: "pr-748", title: "PR #748 review", busy: true, lastAt: NOW }],
		sources: ["github"],
		schedules: [],
		servers: ["web"],
		skills: [],
		boardIds: [],
		subagentCount: 0,
	},
	{
		id: "dev",
		main: false,
		color: "#5de4c7",
		initials: "D",
		description: "Coding agent working in isolated git worktrees with browser and design checks.",
		mode: "auto",
		modelLabel: "gemini-4-neon",
		thinking: "high",
		status: "swarm",
		outside: false,
		activeWork: [
			{
				jobId: 102,
				session: "smya9qxd0",
				conversationTitle: "Sessions & agents views",
				label: "Make overview & agents internal views with full content access",
				origin: "from you",
				doingText: "$ npm run desktop:test",
				tone: "info",
				elapsedMs: 255_000,
				startedAt: NOW - 255_000,
				worktreeBranch: "pine/smya9qxd0",
				steps: { done: 4, total: 6, current: "Verify dark and light Storybook renders" },
				segments: ["done", "done", "done", "done", "active", "empty"],
				swarm: { status: "active", round: 2, until: 6, checking: false, objective: "Ship internal views" },
				children: [
					{
						jobId: 103,
						agent: "dev",
						agentColor: "#5de4c7",
						kind: "subagent",
						label: "Audit view-state isolation rules",
						doingText: "Reading renderer-security.test.ts",
						status: "running",
						elapsedMs: 42_000,
						startedAt: NOW - 42_000,
					},
					{
						jobId: 104,
						agent: "design",
						agentColor: "#a05ad0",
						kind: "delegate",
						label: "Check light-theme contrast",
						doingText: "Browser: localhost:6006",
						status: "running",
						elapsedMs: 19_000,
						startedAt: NOW - 19_000,
					},
				],
				recentCalls: [
					{ tool: "edit", subject: "src/views.ts", ok: true, ms: 14 },
					{ tool: "write", subject: "AgentsView.tsx", ok: true, ms: 22 },
					{ tool: "bash", subject: "npm run desktop:test", running: true },
				],
			},
		],
		recentRuns: [],
		conversations: [
			{ session: "smya9qxd0", title: "Sessions & agents views", busy: true, worktreeBranch: "pine/smya9qxd0", lastAt: NOW },
			{ session: "refunds", title: "Tax refund rounding", busy: false, lastAt: NOW - 600_000 },
		],
		sources: [],
		schedules: [],
		servers: ["browser", "computer", "web"],
		skills: ["shadcn", "impeccable"],
		boardIds: [1],
		subagentCount: 2,
	},
	{
		id: "main",
		main: true,
		color: "#4a7fd9",
		initials: "M",
		description: "Primary assistant and Pine administrator.",
		mode: "auto",
		modelLabel: "claude-opus-4",
		status: "idle",
		outside: false,
		activeWork: [],
		recentRuns: [
			{
				jobId: 98,
				session: "main",
				label: "Summarize morning model releases",
				failed: false,
				elapsedMs: 38_000,
				finishedAt: NOW - 180_000,
			},
		],
		conversations: [{ session: "main", title: "Main", busy: false, lastAt: NOW - 180_000 }],
		sources: ["mail"],
		schedules: ["morning-brief"],
		servers: ["web", "media"],
		skills: [],
		boardIds: [],
		subagentCount: 0,
	},
];

const SOURCES: TriggerSourceItem[] = [
	{ id: "source:github", name: "github", type: "webhook", events: 18, lastAt: NOW - 180_000, failing: false, agents: ["pine_gh"] },
	{ id: "source:mail", name: "mail", type: "mail", events: 42, lastAt: NOW - 900_000, failing: false, agents: ["main"] },
];

const SCHEDULES: TriggerScheduleItem[] = [
	{ name: "morning-brief", agent: "main", when: "0 8 * * *", nextAt: NOW + 42 * 60_000 },
	{ name: "model-scan", agent: "dev", when: "every 6h", nextAt: NOW + 2 * 3600_000 },
];

const BOARDS: BoardOpCard[] = [
	{
		id: 1,
		label: "dev · Internal views rollout",
		scope: "local",
		agent: "dev",
		session: "smya9qxd0",
		counts: { open: 1, taken: 2, done: 4, failed: 0, blocked: 1, notes: 3 },
		segments: ["done", "done", "done", "done", "active", "active", "warn", "empty"],
		tasks: [
			{ id: 12, text: "Confirm legacy overview.ts retirement behavior", state: "blocked", holder: "dev" },
			{ id: 14, text: "Verify dark & light Storybook renders", state: "taken", holder: "design", progressLabel: "2/4" },
			{ id: 15, text: "Audit view-state isolation regression test", state: "taken", holder: "dev" },
			{ id: 16, text: "Open pull request on next", state: "open" },
		],
	},
];

const RESOURCES: FleetResourceItem[] = [
	{ kind: "mcp", name: "browser", agents: ["dev"], activeNow: true },
	{ kind: "mcp", name: "web", agents: ["dev", "main", "pine_gh"], activeNow: false },
	{ kind: "mcp", name: "computer", agents: ["dev"], activeNow: false },
	{ kind: "skill", name: "shadcn", agents: ["dev"], activeNow: false },
	{ kind: "skill", name: "impeccable", agents: ["dev"], activeNow: false },
];

const STATS: AgentsStats = {
	total: AGENTS.length,
	working: 1,
	attention: 1,
	idle: 1,
	subagents: 2,
	boards: BOARDS.length,
	triggers: SOURCES.length + SCHEDULES.length,
};

const meta = {
	title: "Views/AgentsView",
	component: AgentsBoard,
	parameters: { layout: "fullscreen" },
} satisfies Meta<typeof AgentsBoard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const OperationsBoard: Story = {
	args: {
		agents: AGENTS,
		sources: SOURCES,
		schedules: SCHEDULES,
		boards: BOARDS,
		resources: RESOURCES,
		stats: STATS,
		now: NOW,
		onSelectAgent: () => undefined,
		onSelectJob: () => undefined,
		onSelectBoard: () => undefined,
		onOpenConversation: () => undefined,
		onApprove: () => undefined,
	},
	render: (args) => {
		const [agentId, setAgentId] = useState<string | undefined>("dev");
		const [jobId, setJobId] = useState<number | undefined>();
		return (
			<div className="h-screen w-full">
				<AgentsBoard
					{...args}
					selectedAgentId={agentId}
					selectedJobId={jobId}
					onSelectAgent={(id) => (setAgentId(id), setJobId(undefined))}
					onSelectJob={(id) => setJobId(id)}
				/>
			</div>
		);
	},
	play: async ({ canvasElement }) => {
		await expect(canvasElement.querySelectorAll("[data-slot=agent-op-card]")).toHaveLength(AGENTS.length);
		await expect(canvasElement.querySelector("[data-slot=agents-boards]")).not.toBeNull();
	},
};
