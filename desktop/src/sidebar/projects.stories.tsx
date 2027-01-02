import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { AgentInfo, Conversation, GitBrief } from "../api.ts";
import { type Entry, folderView, freshLensViews, projectKey } from "../lenses.ts";
import { store, useModel } from "../model.ts";
import { SECTION_COLORS } from "../section-colors.ts";
import { FolderSections } from "./projects.tsx";

const AGENTS: AgentInfo[] = [
	{ id: "dev", main: true, description: "", workspace: "/home/agents/dev", model: "claude-sonnet", mode: "auto", thinking: "medium", delegates: [] },
];
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const said = (session: string, ago: number, more: Partial<Conversation> = {}): Conversation => ({ session, tasks: 4, last: Date.now() - ago, pinned: false, open: false, ...more });

const PINE = "/home/me/code/pine";
const COVRFLOW = "/home/me/Sites/covrflow";
const LONG = "/home/me/code/very-long-monorepo-workspace-name";
const NOTES = "/home/me/Documents/notes";

const ENTRIES: Entry[] = [
	{ agent: "dev", c: said("Fix auth token refresh", 4 * MINUTE, { folder: PINE, repo: true, worktree: { branch: "pine/auth-refresh", base: "next", path: `${PINE}/.pine/worktrees/auth-refresh`, repo: PINE } }) },
	{ agent: "dev", c: said("Sidebar git chips refactor", 2 * HOUR, { folder: PINE, repo: true, worktree: { branch: "pine/git-chips", base: "next", path: `${PINE}/.pine/worktrees/git-chips`, repo: PINE } }) },
	{ agent: "dev", c: said("Release checklist", 12 * HOUR, { folder: PINE, repo: true }) },
	{ agent: "dev", c: said("Storybook layout polish", 18 * MINUTE, { folder: COVRFLOW, repo: true, worktree: { branch: "pine/sb-polish", base: "main", path: `${COVRFLOW}/.pine/worktrees/sb-polish`, repo: COVRFLOW } }) },
	{ agent: "dev", c: said("OAuth PKCE rotation", 35 * MINUTE, { folder: LONG, repo: true }) },
	{ agent: "dev", c: said("Architecture notes", 3 * HOUR, { folder: NOTES }) },
];

const FOLDERS: [string, GitBrief][] = [
	[PINE, { branch: "next", base: "origin/next", ahead: 0, behind: 0, dirty: 0 }],
	[COVRFLOW, { branch: "main", base: "origin/main", ahead: 0, behind: 71, dirty: 3, added: 48, removed: 12 }],
	[LONG, { branch: "feat/oauth2-pkce-refresh-token-rotation", base: "origin/main", ahead: 2, behind: 0, dirty: 0 }],
];

const WORKTREES: [string, GitBrief][] = [
	["dev:Fix auth token refresh", { branch: "pine/auth-refresh", base: "next", ahead: 1, behind: 0, dirty: 2, added: 48, removed: 12 }],
	["dev:Sidebar git chips refactor", { branch: "pine/git-chips", base: "next", ahead: 0, behind: 0, dirty: 0, merged: true }],
	["dev:Storybook layout polish", { branch: "pine/sb-polish", base: "main", ahead: 3, behind: 0, dirty: 0, added: 184, removed: 42 }],
];

const PR_FOLDERS: [string, GitBrief][] = [
	[PINE, { branch: "next", base: "origin/next", ahead: 0, behind: 0, dirty: 0 }],
	[COVRFLOW, { branch: "main", base: "origin/main", ahead: 0, behind: 71, dirty: 3, added: 48, removed: 12 }],
	[LONG, { branch: "feat/oauth2-pkce-refresh-token-rotation", base: "origin/main", ahead: 2, behind: 0, dirty: 0, pr: { number: 312, state: "open", url: "https://github.com/org/mono/pull/312", title: "OAuth PKCE rotation", base: "main", ci: "pass" } }],
];

const PR_WORKTREES: [string, GitBrief][] = [
	["dev:Fix auth token refresh", { branch: "pine/auth-refresh", base: "pine/auth-base", ahead: 1, behind: 0, dirty: 2, added: 48, removed: 12, pr: { number: 42, state: "open", url: "https://github.com/org/pine/pull/42", title: "Fix auth token refresh", base: "pine/auth-base", ci: "pass" }, stack: { index: 2, size: 3, root: "next", parent: "pine/auth-base" } }],
	["dev:Sidebar git chips refactor", { branch: "pine/git-chips", base: "next", ahead: 0, behind: 0, dirty: 0, merged: true, pr: { number: 38, state: "merged", url: "https://github.com/org/pine/pull/38", title: "Sidebar git chips refactor", base: "next", ci: "pass" } }],
	["dev:Storybook layout polish", { branch: "pine/sb-polish", base: "main", ahead: 3, behind: 0, dirty: 0, added: 184, removed: 42, pr: { number: 51, state: "draft", url: "https://github.com/org/covrflow/pull/51", title: "Storybook layout polish", base: "main", ci: "fail" }, stack: { index: 1, size: 2, root: "main", parent: "main" } }],
];

function Projects({ width = 320 }: { width?: number }) {
	useModel(store);
	const view = folderView(ENTRIES, { filters: [], standing: () => undefined, pins: store.lensPins });
	return (
		<SidebarProvider className="min-h-0 flex-col" style={{ width }}>
			<FolderSections view={view} />
		</SidebarProvider>
	);
}

const meta = {
	title: "Sidebar/Projects",
	component: Projects,
	parameters: { layout: "centered" },
	beforeEach: () => {
		const { agents, titled, scope, lens, lensViews, folded, lensPins, sectionColors, gitFolders, gitWorktrees, busy, busySince, prefs } = store;
		store.agents = AGENTS;
		store.titled = true;
		store.scope = ["dev"];
		store.lens = "all";
		store.lensViews = { ...freshLensViews(), all: { group: ["folder"], filters: [] } };
		store.folded = new Set();
		store.lensPins = new Set();
		store.sectionColors = new Map();
		store.gitFolders = new Map(FOLDERS);
		store.gitWorktrees = new Map(WORKTREES);
		store.busy = new Map();
		store.busySince = new Map();
		store.prefs = { ...prefs, sidebarLayout: "curved" };
		return () => void Object.assign(store, { agents, titled, scope, lens, lensViews, folded, lensPins, sectionColors, gitFolders, gitWorktrees, busy, busySince, prefs });
	},
} satisfies Meta<typeof Projects>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Standard 320px sidebar: unified calm folder chips (`branch + sync + dirty dot`) and worktree rows with total branch diff vs base. */
export const Standard: Story = {
	args: { width: 320 },
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=project-branch]")).toHaveLength(3));
		const covrflow = canvasElement.querySelector(`[data-folder="${CSS.escape(COVRFLOW)}"] [data-slot=project-branch]`)!;
		await expect(covrflow.textContent).toContain("main");
		await expect(covrflow.textContent).toContain("↓71");
		await expect(covrflow.textContent).not.toContain("+48");
		await expect(covrflow.querySelector("[data-slot=git-dirty]")).not.toBeNull();
		// A clean worktree shows the diff instead of the sync count when there's room.
		const polishRow = canvasElement.querySelector(`[data-session="Storybook layout polish"] [data-slot=row-git]`)!;
		await expect(getComputedStyle(polishRow.querySelector("[data-slot=git-sync]")!).display).toBe("none");
		await expect(getComputedStyle(polishRow.querySelector("[data-slot=git-diff]")!).display).not.toBe("none");
		await expect(polishRow.textContent).toContain("+184");
		await expect(polishRow.textContent).toContain("−42");
		await expect(polishRow.querySelector("[data-slot=git-dirty]")).toBeNull();
		// On narrow screens and touch devices the folder reserves an extra 16px for More next to New.
		const folderInset = matchMedia("(width < 48rem), (hover: none)").matches ? 16 : 0;
		const visibleChips = [...canvasElement.querySelectorAll<HTMLElement>("[data-slot=project-branch], [data-slot=row-git]")].filter((el) => getComputedStyle(el).display !== "none");
		const rights = new Set(visibleChips.map((el) => Math.round(el.getBoundingClientRect().right) + (el.dataset.slot === "project-branch" ? folderInset : 0)));
		await expect(rights.size).toBe(1);
	},
};

/** Mid-width 220px sidebar: worktree diff (`+−`) sheds first while sync (`↑↓`) and folder branch stay legible. */
export const Compact: Story = {
	args: { width: 220 },
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=project-branch]")).toHaveLength(3));
		const diff = canvasElement.querySelector(`[data-session="Fix auth token refresh"] [data-slot=git-diff]`)!;
		await expect(getComputedStyle(diff).display).toBe("none");
		const sync = canvasElement.querySelector(`[data-session="Fix auth token refresh"] [data-slot=git-sync]`)!;
		await expect(getComputedStyle(sync).display).not.toBe("none");
	},
};

/** Below the app minimum, folder chips keep the status dot and conversation titles keep the space. */
export const MinimumWidth: Story = {
	args: { width: 180 },
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=project-branch]")).toHaveLength(3));
		const branchText = canvasElement.querySelector(`[data-folder="${CSS.escape(COVRFLOW)}"] [data-slot=git-branch]`)!;
		await expect(getComputedStyle(branchText).display).toBe("none");
		const dirtyDot = canvasElement.querySelector(`[data-folder="${CSS.escape(COVRFLOW)}"] [data-slot=git-dirty]`)!;
		await expect(getComputedStyle(dirtyDot).display).not.toBe("none");
		const rowGit = canvasElement.querySelector(`[data-session="Fix auth token refresh"] [data-slot=row-git]`)!;
		await expect(getComputedStyle(rowGit).display).toBe("none");
	},
};

/** At 320px, the PR, CI and stack fit. A merged PR replaces the standalone merged badge. */
export const WithPrAndStack: Story = {
	args: { width: 320 },
	beforeEach: () => {
		store.gitFolders = new Map(PR_FOLDERS);
		store.gitWorktrees = new Map(PR_WORKTREES);
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=git-pr]")).toHaveLength(4));
		const longChip = canvasElement.querySelector(`[data-folder="${CSS.escape(LONG)}"] [data-slot=project-branch]`)!;
		await expect(longChip.textContent).toContain("#312");
		await expect(longChip.querySelector("[data-slot=git-ci]")).not.toBeNull();
		const authRow = canvasElement.querySelector(`[data-session="Fix auth token refresh"] [data-slot=row-git]`)!;
		await expect(authRow.textContent).toContain("#42");
		await expect(authRow.textContent).toContain("2/3");
		await expect(authRow.querySelector("[data-slot=git-ci]")).not.toBeNull();
		// Leave the diff for wider rows.
		await expect(getComputedStyle(authRow.querySelector("[data-slot=git-diff]")!).display).toBe("none");
		await expect(getComputedStyle(authRow.querySelector("[data-slot=git-stack]")!).display).not.toBe("none");
		await expect(getComputedStyle(authRow.querySelector("[data-slot=git-pr]")!).display).not.toBe("none");
		// Merged PR replaces standalone "merged" badge so both never show together.
		const mergedRow = canvasElement.querySelector(`[data-session="Sidebar git chips refactor"] [data-slot=row-git]`)!;
		await expect(mergedRow.textContent).toContain("#38");
		await expect(mergedRow.textContent).not.toContain("merged");
		// No chip may clip its own icons or counters, no visible branch label may collapse to 1 char, and all chips share one right edge.
		const chips = [...canvasElement.querySelectorAll<HTMLElement>("[data-slot=project-branch], [data-slot=row-git]")];
		for (const chip of chips) await expect(chip.scrollWidth).toBeLessThanOrEqual(chip.clientWidth + 1);
		for (const br of canvasElement.querySelectorAll<HTMLElement>("[data-slot=git-branch]")) {
			if (getComputedStyle(br).display !== "none" && br.scrollWidth > br.clientWidth + 1) await expect(br.clientWidth).toBeGreaterThanOrEqual(26);
		}
		const rights = new Set(chips.filter((el) => getComputedStyle(el).display !== "none").map((el) => Math.round(el.getBoundingClientRect().right)));
		await expect(rights.size).toBe(1);
	},
};

/** At 240px, the folder hides branch and sync, and the worktrees hide stack position. The PRs still line up. */
export const PrAndStackMidWidth: Story = {
	args: { width: 240 },
	beforeEach: () => {
		store.gitFolders = new Map(PR_FOLDERS);
		store.gitWorktrees = new Map(PR_WORKTREES);
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=git-pr]")).toHaveLength(4));
		const longChip = canvasElement.querySelector<HTMLElement>(`[data-folder="${CSS.escape(LONG)}"] [data-slot=project-branch]`)!;
		await expect(getComputedStyle(longChip.querySelector("[data-slot=git-branch]")!).display).toBe("none");
		await expect(getComputedStyle(longChip.querySelector("[data-slot=git-pr]")!).display).not.toBe("none");
		const authRow = canvasElement.querySelector(`[data-session="Fix auth token refresh"] [data-slot=row-git]`)!;
		await expect(getComputedStyle(authRow.querySelector("[data-slot=git-diff]")!).display).toBe("none");
		await expect(getComputedStyle(authRow.querySelector("[data-slot=git-stack]")!).display).toBe("none");
		await expect(getComputedStyle(authRow.querySelector("[data-slot=git-pr]")!).display).not.toBe("none");
		await expect(getComputedStyle(authRow.querySelector("[data-slot=git-ci-dot]")!).display).toBe("none");
		const chips = [...canvasElement.querySelectorAll<HTMLElement>("[data-slot=project-branch], [data-slot=row-git]")];
		for (const chip of chips) await expect(chip.scrollWidth).toBeLessThanOrEqual(chip.clientWidth + 1);
		for (const br of canvasElement.querySelectorAll<HTMLElement>("[data-slot=git-branch]")) {
			if (getComputedStyle(br).display !== "none" && br.scrollWidth > br.clientWidth + 1) await expect(br.clientWidth).toBeGreaterThanOrEqual(26);
		}
		const rights = new Set(chips.filter((el) => getComputedStyle(el).display !== "none").map((el) => Math.round(el.getBoundingClientRect().right)));
		await expect(rights.size).toBe(1);
	},
};

/** 220px sidebar (204px row): PR sheds below 212px and folds into its collapsed CI status dot (`[●]`) aligned to the same right rail without clipping. */
export const PrAndStackCompact: Story = {
	args: { width: 220 },
	beforeEach: () => {
		store.gitFolders = new Map(PR_FOLDERS);
		store.gitWorktrees = new Map(PR_WORKTREES);
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=git-pr]")).toHaveLength(4));
		const authRow = canvasElement.querySelector(`[data-session="Fix auth token refresh"] [data-slot=row-git]`)!;
		await expect(getComputedStyle(authRow.querySelector("[data-slot=git-pr]")!).display).toBe("none");
		await expect(getComputedStyle(authRow.querySelector("[data-slot=git-ci-dot]")!).display).not.toBe("none");
		const chips = [...canvasElement.querySelectorAll<HTMLElement>("[data-slot=project-branch], [data-slot=row-git]")];
		for (const chip of chips) await expect(chip.scrollWidth).toBeLessThanOrEqual(chip.clientWidth + 1);
		const rights = new Set(chips.filter((el) => getComputedStyle(el).display !== "none").map((el) => Math.round(el.getBoundingClientRect().right)));
		await expect(rights.size).toBe(1);
	},
};

/** 320px sidebar in Flush mode: conversations align flush-left with no vertical rail while git chips stay aligned on the right edge. */
export const Flush: Story = {
	args: { width: 320 },
	beforeEach: () => {
		store.prefs = { ...store.prefs, sidebarLayout: "flush" };
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-rail]")).toHaveLength(0));
		const chips = [...canvasElement.querySelectorAll<HTMLElement>("[data-slot=project-branch], [data-slot=row-git]")];
		const rights = new Set(chips.filter((el) => getComputedStyle(el).display !== "none").map((el) => Math.round(el.getBoundingClientRect().right)));
		await expect(rights.size).toBe(1);
	},
};

/** 180px sidebar (`SIDE_MIN`): row git hides and folder chip with PR collapses cleanly to branch icon + CI dot. */
export const PrAndStackMinimumWidth: Story = {
	args: { width: 180 },
	beforeEach: () => {
		store.gitFolders = new Map(PR_FOLDERS);
		store.gitWorktrees = new Map(PR_WORKTREES);
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=project-branch]")).toHaveLength(3));
		const longChip = canvasElement.querySelector(`[data-folder="${CSS.escape(LONG)}"] [data-slot=project-branch]`)!;
		await expect(getComputedStyle(longChip.querySelector("[data-slot=git-branch]")!).display).toBe("none");
		await expect(getComputedStyle(longChip.querySelector("[data-slot=git-pr]")!).display).toBe("none");
		await expect(getComputedStyle(longChip.querySelector("[data-slot=git-ci-dot]")!).display).not.toBe("none");
		const authRow = canvasElement.querySelector(`[data-session="Fix auth token refresh"] [data-slot=row-git]`)!;
		await expect(getComputedStyle(authRow).display).toBe("none");
		for (const chip of canvasElement.querySelectorAll<HTMLElement>("[data-slot=project-branch]")) {
			await expect(chip.scrollWidth).toBeLessThanOrEqual(chip.clientWidth + 1);
		}
	},
};

/** Colored folders alongside uncolored ones: no box or padding shift, tinting only the header icon/label, tree rail, and subtle active row accent while keeping running indicators semantic. */
export const Colored: Story = {
	args: { width: 320 },
	beforeEach: () => {
		store.sectionColors = new Map([
			[projectKey(PINE), SECTION_COLORS[0].hex],
			[projectKey(COVRFLOW), SECTION_COLORS[4].hex],
		]);
		store.busy = new Map([["dev:Fix auth token refresh", new Set([1])]]);
		store.busySince = new Map([["dev:Fix auth token refresh", Date.now() - 4 * MINUTE]]);
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-section-tinted]")).toHaveLength(2));
		const pine = canvasElement.querySelector<HTMLElement>(`[data-folder="${CSS.escape(PINE)}"]`)!;
		const style = getComputedStyle(pine);
		// Flush with uncolored folders: no box border or inset padding.
		await expect(style.borderTopWidth).toBe("0px");
		await expect(style.borderLeftWidth).toBe("0px");
		await expect(style.paddingLeft).toBe("0px");
		// Leading folder icon inherits the same tinted ink as the folder label (data-slot is overridden by CollapsibleTrigger/project-line).
		const nameColor = getComputedStyle(pine.querySelector("[data-slot=project-name]")!).color;
		const iconColor = getComputedStyle(pine.querySelector("[data-sidebar=menu-button] [data-slot=row-slot] > svg")!).color;
		await expect(iconColor).toBe(nameColor);
		const notes = canvasElement.querySelector<HTMLElement>(`[data-folder="${CSS.escape(NOTES)}"]`)!;
		await expect(notes.hasAttribute("data-section-tinted")).toBe(false);
	},
};

/** Pinned folders keep their FolderIcon (when open) or ChevronRightIcon (when folded) with a bottom-right corner star, including tinted folders. */
export const Pinned: Story = {
	args: { width: 320 },
	beforeEach: () => {
		store.lensPins = new Set([projectKey(PINE), projectKey(COVRFLOW)]);
		store.folded = new Set([projectKey(COVRFLOW)]);
		store.sectionColors = new Map([[projectKey(PINE), SECTION_COLORS[0].hex]]);
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=project][data-pinned]")).toHaveLength(2));
		const pine = canvasElement.querySelector<HTMLElement>(`[data-folder="${CSS.escape(PINE)}"]`)!;
		await expect(pine.querySelector("[data-slot=pin-badge]")).not.toBeNull();
		const nameColor = getComputedStyle(pine.querySelector("[data-slot=project-name]")!).color;
		const folderIconColor = getComputedStyle(pine.querySelector("[data-slot=pin-cutout] > svg")!).color;
		await expect(folderIconColor).toBe(nameColor);
	},
};
