import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { SidebarProvider } from "@/components/ui/sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AgentInfo, Conversation, GitBrief, GroupList } from "../api.ts";
import { freshLensViews, type GroupBy, type Lens } from "../lenses.ts";
import { store, useModel } from "../model.ts";
import { groupSectionKey, SECTION_COLORS } from "../section-colors.ts";
import { LensHeader } from "./header.tsx";
import { LENS_VIEW } from "./index.tsx";

const AGENTS: AgentInfo[] = [
	{ id: "main", main: true, color: "#6366f1", description: "General assistant", workspace: "/home/agents/main", model: "claude-sonnet", mode: "auto", thinking: "medium", delegates: [] },
	{ id: "dev", main: false, color: "#3b82f6", description: "Coding agent", workspace: "/home/agents/dev", model: "claude-opus", mode: "auto", thinking: "high", delegates: [] },
	{ id: "finance", main: false, color: "#10b981", description: "Financial advisor", workspace: "/home/agents/finance", model: "claude-sonnet", mode: "safe", thinking: "medium", delegates: [] },
];

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const said = (session: string, ago: number, more: Partial<Conversation> = {}): Conversation => ({
	session,
	tasks: 4,
	last: Date.now() - ago,
	pinned: false,
	open: false,
	...more,
});

const PINE = "/home/me/code/pine";
const COVRFLOW = "/home/me/Sites/covrflow";

const CONVERSATIONS = new Map<string, Conversation[]>([
	[
		"dev",
		[
			said("multi-level group by", 8 * MINUTE, { folder: PINE, repo: true, worktree: { branch: "pine/multi-group", base: "next", path: `${PINE}/.pine/worktrees/multi-group`, repo: PINE } }),
			said("curved rail polish", 2 * HOUR, { folder: PINE, repo: true, worktree: { branch: "pine/curved-rail", base: "next", path: `${PINE}/.pine/worktrees/curved-rail`, repo: PINE } }),
			said("release checklist", DAY + 2 * HOUR, { folder: PINE, repo: true }),
			said("storybook visual checks", 45 * MINUTE, { folder: COVRFLOW, repo: true, worktree: { branch: "pine/sb-checks", base: "main", path: `${COVRFLOW}/.pine/worktrees/sb-checks`, repo: COVRFLOW } }),
			said("vite 6 upgrade notes", 3 * DAY, { folder: COVRFLOW, repo: true }),
		],
	],
	[
		"main",
		[
			said("weekly summary", 25 * MINUTE, { folder: PINE, repo: true }),
			said("flight booking", 2 * HOUR),
			said("reading list", 2 * DAY),
		],
	],
	[
		"finance",
		[
			said("PEA rebalancing", 50 * MINUTE),
			said("tax declaration 2026", 4 * DAY),
		],
	],
]);

const FOLDERS: [string, GitBrief][] = [
	[PINE, { branch: "next", base: "origin/next", ahead: 0, behind: 2, dirty: 0 }],
	[COVRFLOW, { branch: "main", base: "origin/main", ahead: 1, behind: 0, dirty: 2, added: 32, removed: 8 }],
];

const WORKTREES: [string, GitBrief][] = [
	["dev:multi-level group by", { branch: "pine/multi-group", base: "next", ahead: 1, behind: 0, dirty: 0, added: 749, removed: 128 }],
	["dev:curved rail polish", { branch: "pine/curved-rail", base: "next", ahead: 0, behind: 0, dirty: 0, merged: true }],
	["dev:storybook visual checks", { branch: "pine/sb-checks", base: "main", ahead: 2, behind: 0, dirty: 1, added: 112, removed: 24 }],
];

function SidebarFrame({ lens = "all", group, width = 300 }: { lens?: Lens; group: GroupBy[]; width?: number }) {
	useModel(store);
	store.lens = lens;
	store.lensViews = { ...freshLensViews(), [lens]: { group, filters: [] } };
	const { Body } = LENS_VIEW[lens];
	return (
		<TooltipProvider>
			<SidebarProvider className="min-h-0 flex-col bg-sidebar text-sidebar-foreground rounded-xl border border-sidebar-border p-2 shadow-sm" style={{ width }}>
				<LensHeader />
				<div className="mt-1 flex flex-col">
					<Body />
				</div>
			</SidebarProvider>
		</TooltipProvider>
	);
}

const meta = {
	title: "Sidebar/MultiLevelGrouping",
	component: SidebarFrame,
	parameters: { layout: "padded" },
	beforeEach: () => {
		const { agents, conversations, groups, sectionColors, titled, scope, lens, lensViews, folded, lensPins, gitFolders, gitWorktrees, prefs, service, connected } = store;
		store.agents = AGENTS;
		store.conversations = CONVERSATIONS;
		store.groups = new Map();
		store.sectionColors = new Map();
		store.titled = true;
		store.scope = [];
		store.folded = new Set();
		store.lensPins = new Set();
		store.gitFolders = new Map(FOLDERS);
		store.gitWorktrees = new Map(WORKTREES);
		store.prefs = { ...prefs, sidebarLayout: "curved" };
		store.service = { status: "ready", mode: "started here", started: true, home: "~/.pine", from: "preview" };
		store.connected = true;
		return () => void Object.assign(store, { agents, conversations, groups, sectionColors, titled, scope, lens, lensViews, folded, lensPins, gitFolders, gitWorktrees, prefs, service, connected });
	},
} satisfies Meta<typeof SidebarFrame>;
export default meta;
type Story = StoryObj<typeof meta>;

export const FolderThenTime: Story = {
	args: { lens: "all", group: ["folder", "time"] },
};

export const AgentThenFolder: Story = {
	args: { lens: "all", group: ["agent", "folder"] },
};

export const FolderThenAgent: Story = {
	args: { lens: "all", group: ["folder", "agent"] },
};

export const AgentThenFolderThenTime: Story = {
	args: { lens: "all", group: ["agent", "folder", "time"] },
	play: async ({ canvasElement, userEvent }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=agent-section]")).toHaveLength(3));
		const calls: unknown[] = [];
		const orig = store.openDraft.bind(store);
		store.openDraft = (async (opts) => (calls.push(opts), undefined)) as typeof store.openDraft;
		try {
			const devPineNew = canvasElement.querySelector('[data-slot=agent-section][data-agent=dev] [data-slot=project][data-folder="/home/me/code/pine"] [data-project-action=new]')!;
			await userEvent.click(devPineNew);
			await expect(calls).toEqual([{ agent: "dev", folder: PINE }]);
		} finally {
			store.openDraft = orig;
		}
	},
};

/** Flush mode with All agents grouped by Agent: conversation icons center beneath each 24px avatar and titles share the agent name's left edge. */
export const FlushByAgent: Story = {
	args: { lens: "all", group: ["agent"] },
	beforeEach: () => {
		store.prefs = { ...store.prefs, sidebarLayout: "flush" };
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=agent-section]")).toHaveLength(3));
		await expect(canvasElement.querySelectorAll("[data-rail]")).toHaveLength(0);
		const section = canvasElement.querySelector<HTMLElement>("[data-slot=agent-section][data-agent=finance]")!;
		const avatar = section.querySelector<HTMLElement>("[data-slot=agent-line] [data-slot=avatar]")!.getBoundingClientRect();
		const name = section.querySelector<HTMLElement>("[data-slot=agent-name]")!.getBoundingClientRect();
		const icon = section.querySelector<HTMLElement>("[data-session] [data-slot=row-slot] svg")!.getBoundingClientRect();
		const title = section.querySelector<HTMLElement>("[data-session] [data-slot=row-title]")!.getBoundingClientRect();
		await expect(Math.round((icon.left + icon.right) / 2)).toBe(Math.round((avatar.left + avatar.right) / 2));
		await expect(Math.round(title.left)).toBe(Math.round(name.left));
	},
};

const EPHEMERAL_CONVERSATIONS = new Map<string, Conversation[]>([
	[
		"dev",
		[
			...CONVERSATIONS.get("dev")!,
			said("_t901", 12 * MINUTE, { name: "PR #436 triage" }),
			said("_t902", 5 * HOUR, { name: "nightly lint check" }),
		],
	],
	[
		"main",
		[
			...CONVERSATIONS.get("main")!,
			said("_t903", 30 * MINUTE, { name: "morning digest" }),
			said("_t904", 2 * DAY, { name: "weather alert" }),
		],
	],
	["finance", CONVERSATIONS.get("finance")!],
]);

/** Ephemeral sessions group last under each agent, collapsed by default. */
export const EphemeralByAgent: Story = {
	args: { lens: "all", group: ["agent"] },
	beforeEach: () => {
		store.conversations = EPHEMERAL_CONVERSATIONS;
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=ephemeral-group]")).toHaveLength(2));
		for (const group of canvasElement.querySelectorAll("[data-slot=ephemeral-group]")) {
			await expect(group.getAttribute("data-state")).toBe("closed");
		}
	},
};

/** In Group by Time, ephemeral sessions collect into one collapsed Ephemeral section last underneath Today/Yesterday/This week. */
export const EphemeralByTime: Story = {
	args: { lens: "all", group: ["time"] },
	beforeEach: () => {
		store.conversations = EPHEMERAL_CONVERSATIONS;
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelector('[data-section="ephemeral"]')).not.toBeNull());
		await expect(canvasElement.querySelector('[data-section="ephemeral"]')!.getAttribute("data-state")).toBe("closed");
	},
};

/** In Group by Folder, ephemeral sessions collect into one collapsed Ephemeral section underneath folders and No folder. */
export const EphemeralByFolder: Story = {
	args: { lens: "all", group: ["folder"] },
	beforeEach: () => {
		store.conversations = EPHEMERAL_CONVERSATIONS;
	},
};

const GROUPED_CONVERSATIONS = new Map<string, Conversation[]>([
	[
		"dev",
		[
			said("multi-level group by", 8 * MINUTE, { group: "active", folder: PINE, repo: true, worktree: { branch: "pine/multi-group", base: "next", path: `${PINE}/.pine/worktrees/multi-group`, repo: PINE } }),
			said("curved rail polish", 2 * HOUR, { group: "active", folder: PINE, repo: true, worktree: { branch: "pine/curved-rail", base: "next", path: `${PINE}/.pine/worktrees/curved-rail`, repo: PINE } }),
			said("release checklist", DAY + 2 * HOUR, { folder: PINE, repo: true }),
		],
	],
	["main", CONVERSATIONS.get("main")!],
	["finance", CONVERSATIONS.get("finance")!],
]);

const DEV_GROUPS = new Map<string, GroupList>([
	[
		"dev",
		{
			order: "recent",
			groups: [
				{ name: "active", conversations: 2 },
				{ name: "on_hold", conversations: 0 },
				{ name: "websites", conversations: 0 },
			],
		},
	],
]);

/** Conversation groups under Group by Agent: non-empty groups fold along a curved rail; empty groups show no disclosure or dangling rail stub. */
export const GroupsByAgent: Story = {
	args: { lens: "all", group: ["agent"] },
	beforeEach: () => {
		store.conversations = GROUPED_CONVERSATIONS;
		store.groups = DEV_GROUPS;
		store.sectionColors = new Map([
			[groupSectionKey("dev", "on_hold"), SECTION_COLORS[6].hex],
			[groupSectionKey("dev", "active"), SECTION_COLORS[0].hex],
		]);
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=conversation-group]")).toHaveLength(3));
		const active = canvasElement.querySelector<HTMLElement>('[data-slot=conversation-group][data-section="dev:group:active"]')!;
		const onHold = canvasElement.querySelector<HTMLElement>('[data-slot=conversation-group][data-section="dev:group:on_hold"]')!;
		await expect(active.querySelector("[data-slot=collapsible-trigger]")).toHaveAttribute("aria-expanded", "true");
		await expect(active.querySelector("[data-slot=collapsible-content]")).not.toBeNull();
		await expect(onHold).toHaveAttribute("data-empty", "");
		await expect(onHold.querySelector("[data-slot=collapsible-trigger]")).toBeNull();
		await expect(onHold.querySelector("[data-slot=collapsible-content]")).toBeNull();
		const activeLabel = active.querySelector<HTMLElement>("[data-slot=group-label]")!.getBoundingClientRect();
		const onHoldLabel = onHold.querySelector<HTMLElement>("[data-slot=group-label]")!.getBoundingClientRect();
		await expect(Math.round(onHoldLabel.left)).toBe(Math.round(activeLabel.left));
	},
};
