import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect } from "storybook/test";
import { SessionsGrid } from "./SessionsView.tsx";
import type { SessionCardData, SessionsStats } from "./sessions-view.ts";

const NOW = 1_770_000_000_000;

const AGENTS = [
	{ id: "dev", color: "#5de4c7" },
	{ id: "design", color: "#a05ad0", initials: "DS" },
	{ id: "pine_gh", color: "#e0805a", initials: "GH" },
	{ id: "main", color: "#4a7fd9", main: true },
];

const SAMPLE_CARDS: SessionCardData[] = [
	{
		key: "pine_gh:pr-748",
		agent: "pine_gh",
		session: "pr-748",
		title: "Merge PR #748",
		agentColor: "#e0805a",
		category: "needs",
		statusText: "Needs your approval",
		statusTone: "warn",
		elapsedMs: 171_000,
		startedAt: NOW - 171_000,
		lastAt: NOW,
		running: true,
		checking: false,
		needsApproval: true,
		needsQuestion: false,
		failed: false,
		outside: false,
		subagents: 0,
		segments: ["done", "done", "done", "done", "warn", "empty"],
		badge: { label: "Approval", tone: "warn" },
		surfaces: [{ kind: "terminal", label: "Terminal", title: "Running terminal commands", active: true }],
		preview: {
			kind: "terminal",
			command: "gh pr merge 748 --squash",
			lines: [
				{ tone: "ok", text: "✓ typecheck & rules (14s)" },
				{ tone: "ok", text: "✓ daemon suite (28s)" },
				{ tone: "warn", text: "Paused for your approval:" },
				{ tone: "plain", text: "gh pr merge 748 --squash" },
			],
		},
		ask: { id: "a1", summary: "gh pr merge 748 --squash" },
		hints: { wantsBrowser: false, wantsComputer: false },
	},
	{
		key: "dev:saved-views",
		agent: "dev",
		session: "saved-views",
		title: "Saved views filter",
		agentColor: "#5de4c7",
		category: "active",
		statusText: "Trying it in Chrome",
		statusTone: "default",
		elapsedMs: 255_000,
		startedAt: NOW - 255_000,
		lastAt: NOW,
		running: true,
		checking: true,
		needsApproval: false,
		needsQuestion: false,
		failed: false,
		outside: false,
		subagents: 0,
		segments: ["done", "done", "done", "done", "active", "empty"],
		surfaces: [
			{ kind: "share", label: "Live · 2", title: "Live share · 2 guests online", active: true, count: 2 },
			{ kind: "browser", label: "Chrome", title: "Connected to your browser (Chrome/Brave)", active: true },
			{ kind: "design", label: "Design", title: "Has Design workspace" },
		],
		preview: {
			kind: "browser",
			url: "http://localhost:5173/views",
			title: "Saved views · Pine",
			own: true,
			hostLabel: "localhost:5173",
		},
		hints: { wantsBrowser: true, wantsComputer: false },
	},
	{
		key: "dev:import-csv",
		agent: "dev",
		session: "import-csv",
		title: "Import contacts CSV",
		agentColor: "#5de4c7",
		category: "active",
		statusText: "Editing parse.ts",
		statusTone: "default",
		elapsedMs: 246_000,
		startedAt: NOW - 246_000,
		lastAt: NOW,
		running: true,
		checking: false,
		needsApproval: false,
		needsQuestion: false,
		failed: false,
		outside: false,
		subagents: 0,
		segments: ["done", "done", "done", "active", "empty", "empty"],
		surfaces: [
			{ kind: "canvas", label: "Canvas", title: "Canvas open", active: true },
			{ kind: "terminal", label: "Terminal · 1", title: "1 background program running", active: true, count: 1 },
		],
		preview: {
			kind: "diff",
			file: "import/parse.ts",
			added: 4,
			removed: 1,
			lines: [
				{ op: " ", text: "const rows = parse(file)" },
				{ op: "-", text: "return rows.map(clean)" },
				{ op: "+", text: "if (!rows.length) {" },
				{ op: "+", text: "  return empty('No rows')" },
				{ op: "+", text: "}" },
				{ op: "+", text: "return rows.map(clean)" },
			],
		},
		hints: { wantsBrowser: false, wantsComputer: false },
	},
	{
		key: "dev:late-invoices",
		agent: "dev",
		session: "late-invoices",
		title: "Late invoice emails",
		agentColor: "#5de4c7",
		category: "active",
		statusText: "23 of 34 tests",
		statusTone: "default",
		elapsedMs: 210_000,
		startedAt: NOW - 210_000,
		lastAt: NOW,
		running: true,
		checking: true,
		needsApproval: false,
		needsQuestion: false,
		failed: false,
		outside: false,
		subagents: 0,
		segments: ["done", "done", "done", "done", "active", "empty"],
		surfaces: [
			{ kind: "share", label: "Shared", title: "Session sharing enabled" },
			{ kind: "terminal", label: "Terminal", title: "Running terminal commands", active: true },
		],
		preview: {
			kind: "terminal",
			command: "npm test -- invoices",
			lines: [
				{ tone: "ok", text: "✓ sends at 9 local" },
				{ tone: "ok", text: "✓ skips paid ones" },
				{ tone: "ok", text: "✓ retries once in batch" },
				{ tone: "dim", text: "23 of 34 passing…" },
			],
		},
		hints: { wantsBrowser: false, wantsComputer: false },
	},
	{
		key: "dev:refund-tax",
		agent: "dev",
		session: "refund-tax",
		title: "Tax refund rounding",
		agentColor: "#5de4c7",
		category: "needs",
		statusText: "Found a failure",
		statusTone: "bad",
		elapsedMs: 156_000,
		lastAt: NOW - 5_000,
		running: false,
		checking: false,
		needsApproval: false,
		needsQuestion: false,
		failed: true,
		outside: false,
		subagents: 0,
		segments: ["done", "done", "done", "bad", "empty", "empty"],
		preview: {
			kind: "terminal",
			command: "pnpm test refunds",
			failed: true,
			lines: [
				{ tone: "ok", text: "✓ full refund" },
				{ tone: "fail", text: "✗ part refund, Quebec" },
				{ tone: "dim", text: "expected 14.98" },
				{ tone: "fail", text: "got 15.00" },
			],
		},
		hints: { wantsBrowser: false, wantsComputer: false },
	},
	{
		key: "main:relay-backoff",
		agent: "main",
		session: "relay-backoff",
		title: "Relay reconnect backoff",
		agentColor: "#4a7fd9",
		category: "done",
		statusText: "Ready to review",
		statusTone: "good",
		elapsedMs: 72_000,
		lastAt: NOW - 60_000,
		running: false,
		checking: false,
		needsApproval: false,
		needsQuestion: false,
		failed: false,
		outside: false,
		subagents: 0,
		segments: ["done", "done", "done", "done", "done", "done"],
		badge: { label: "Done", tone: "good" },
		preview: {
			kind: "chat",
			text: "Added jittered exponential backoff for relay reconnects and verified all 18 tests pass without flakiness.",
			footer: "bash · branch pine/relay-backoff",
		},
		hints: { wantsBrowser: false, wantsComputer: false },
	},
];

const SAMPLE_STATS: SessionsStats = {
	all: SAMPLE_CARDS.length,
	active: SAMPLE_CARDS.filter((c) => c.running).length,
	checking: SAMPLE_CARDS.filter((c) => c.checking).length,
	needs: SAMPLE_CARDS.filter((c) => c.category === "needs").length,
	done: SAMPLE_CARDS.filter((c) => c.category === "done").length,
	finishedToday: 14,
};

const meta = {
	title: "Views/SessionsView",
	component: SessionsGrid,
	parameters: { layout: "fullscreen" },
} satisfies Meta<typeof SessionsGrid>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ActiveGrid: Story = {
	args: {
		cards: SAMPLE_CARDS,
		stats: SAMPLE_STATS,
		agents: AGENTS,
		now: NOW,
		onSelect: () => undefined,
		onOpen: () => undefined,
	},
	render: (args) => {
		const [selected, setSelected] = useState<string | undefined>("dev:saved-views");
		return (
			<div className="h-screen w-full">
				<SessionsGrid {...args} selectedKey={selected} onSelect={(c) => setSelected(c.key)} />
			</div>
		);
	},
	play: async ({ canvasElement }) => {
		await expect(canvasElement.querySelectorAll("[data-slot=session-card]")).toHaveLength(SAMPLE_CARDS.length);
		await expect(canvasElement.querySelector("[data-slot=session-card][data-selected]")).not.toBeNull();
	},
};

export const EmptyState: Story = {
	args: {
		cards: [],
		stats: { all: 0, active: 0, checking: 0, needs: 0, done: 0, finishedToday: 0 },
		agents: AGENTS,
		now: NOW,
		onSelect: () => undefined,
		onOpen: () => undefined,
	},
	render: (args) => (
		<div className="h-[420px] w-full border border-border">
			<SessionsGrid {...args} />
		</div>
	),
};

export const LoadingSkeleton: Story = {
	args: {
		cards: [],
		stats: { all: 0, active: 0, checking: 0, needs: 0, done: 0, finishedToday: 0 },
		agents: AGENTS,
		loading: true,
		now: NOW,
		onSelect: () => undefined,
		onOpen: () => undefined,
	},
	render: (args) => (
		<div className="h-[520px] w-full border border-border">
			<SessionsGrid {...args} />
		</div>
	),
};
