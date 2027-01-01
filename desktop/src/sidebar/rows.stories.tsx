import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { AgentInfo, Conversation } from "../api.ts";
import { DEFAULT_SESSION_DETAILS, type Entry, freshLensViews } from "../lenses.ts";
import { store, Tab, useModel } from "../model.ts";
import { EntryRows } from "./rows.tsx";

// Conversation rows as a lens lists them: what each calls for or is (status, branch, conversation — badged with a
// corner star when pinned outside the Pinned well), its title on one line, and at the end how long ago it was used and
// its agent's avatar, flush with the right edge.

const agent = (id: string, color?: string): AgentInfo => ({ id, color, main: id === "main", description: "", workspace: `/home/agents/${id}`, model: "claude-sonnet", mode: "safe", thinking: "medium", delegates: [] });
const AGENTS = [agent("main"), agent("scout", "#e0805a"), agent("books", "#3aa675")];
const MINUTE = 60_000;
const DAY = 86_400_000;
const said = (session: string, ago: number, more: Partial<Conversation> = {}): Conversation => ({ session, tasks: 4, last: Date.now() - ago, pinned: false, open: false, ...more });

const ENTRIES: Entry[] = [
	{ agent: "scout", c: said("just asked", 20_000) },
	{ agent: "books", c: said("vat 2026", 7 * MINUTE) },
	{ agent: "main", c: said("a conversation whose title is far too long to fit on one line", 46 * MINUTE, { pinned: true, folder: "/home/me/dev/zen-ext", worktree: { branch: "pine/long-title", base: "main", path: "/home/me/dev/zen-ext/.pine/worktrees/long-title", repo: "/home/me/dev/zen-ext" } }) },
	{ agent: "scout", c: said("manifest v3 perms", 3 * DAY, { folder: "/home/me/dev/zen-ext", worktree: { branch: "pine/mv3-perms", base: "main", path: "/home/me/dev/zen-ext/.pine/worktrees/mv3-perms", repo: "/home/me/dev/zen-ext" } }) },
	{ agent: "books", c: said("the okapi invoice", 400 * DAY) },
	{ agent: "main", c: { session: "not said yet", tasks: 0, last: Date.now(), pinned: false, open: true } },
	{ agent: "main", c: { session: "main", tasks: 0, last: 0, pinned: false, open: false } },
];

function Rows({ width }: { width?: number }) {
	useModel(store);
	return (
		<SidebarProvider className={width ? "min-h-0 flex-col p-2" : "min-h-0 w-64 flex-col p-2"} style={width ? { width } : undefined}>
			<EntryRows label="Conversations" entries={ENTRIES} />
		</SidebarProvider>
	);
}

const meta = {
	title: "Sidebar/Rows",
	component: Rows,
	parameters: { layout: "centered" },
	beforeEach: () => {
		const { agents, titled, scope, lens, lensViews, busy, busySince, subtasks, gitFolders, gitWorktrees, sessionDetails } = store;
		store.agents = AGENTS;
		store.titled = true;
		store.scope = [];
		store.lens = "all";
		store.lensViews = { ...freshLensViews(), all: { group: ["time"], filters: [] } };
		store.busy = new Map([["books:vat 2026", new Set([1])]]);
		store.busySince = new Map();
		store.subtasks = new Map();
		store.gitFolders = new Map();
		store.gitWorktrees = new Map();
		store.sessionDetails = [...DEFAULT_SESSION_DETAILS];
		return () => void Object.assign(store, { agents, titled, scope, lens, lensViews, busy, busySince, subtasks, gitFolders, gitWorktrees, sessionDetails });
	},
} satisfies Meta<typeof Rows>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Several agents in one list: each row ends with its time ("now", minutes, hours, days, an old day) and its agent's avatar flush with the right edge; unused rows carry no time slot. */
export const WithAgents: Story = {
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=sidebar-menu-badge] [data-agent]")).toHaveLength(ENTRIES.length));
		const items = [...canvasElement.querySelectorAll("[data-slot=sidebar-menu-item]")];
		const avatars = [...canvasElement.querySelectorAll("[data-slot=sidebar-menu-badge] [data-agent]")];
		const times = [...canvasElement.querySelectorAll("[data-slot=row-time]")];
		await expect(times).toHaveLength(ENTRIES.filter((e) => e.c.tasks > 0).length);
		// Every avatar stands in one column flush against the row's right edge, centered on the More button's icon, with any time immediately to its left.
		const avatarRights = avatars.map((a) => Math.round(a.getBoundingClientRect().right));
		await expect(new Set(avatarRights).size).toBe(1);
		const rowRight = Math.round(items[0]!.getBoundingClientRect().right);
		await expect(rowRight - avatarRights[0]!).toBeLessThanOrEqual(12);
		for (const item of items) {
			const titleRect = item.querySelector("[data-sidebar=menu-button] > span:last-child")!.getBoundingClientRect();
			const avatarRect = item.querySelector("[data-slot=sidebar-menu-badge] [data-agent]")!.getBoundingClientRect();
			const actionEl = item.querySelector("[data-sidebar=menu-action]");
			if (actionEl) {
				const actionRect = actionEl.getBoundingClientRect();
				await expect(Math.round((avatarRect.left + avatarRect.right) / 2)).toBe(Math.round((actionRect.left + actionRect.right) / 2));
				await expect(Math.round((avatarRect.top + avatarRect.bottom) / 2)).toBe(Math.round((actionRect.top + actionRect.bottom) / 2));
			}
			const timeEl = item.querySelector("[data-slot=row-time]");
			if (timeEl) {
				const timeRect = timeEl.getBoundingClientRect();
				await expect(titleRect.right).toBeLessThanOrEqual(timeRect.left);
				await expect(timeRect.right).toBeLessThanOrEqual(avatarRect.left);
			} else {
				await expect(titleRect.right).toBeLessThanOrEqual(avatarRect.left);
			}
		}
	},
};

/** One agent in scope: the rows do not repeat it, and the times stand flush with the right edge. */
export const OneAgent: Story = {
	beforeEach: () => {
		store.scope = ["main"];
		store.lensViews = { ...freshLensViews(), all: { group: ["time"], filters: [] } };
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=row-time]")).toHaveLength(ENTRIES.filter((e) => e.c.tasks > 0).length));
		await expect(canvasElement.querySelectorAll("[data-slot=sidebar-menu-badge] [data-agent]")).toHaveLength(0);
		const times = [...canvasElement.querySelectorAll("[data-slot=row-time]")];
		const timeRights = times.map((t) => Math.round(t.getBoundingClientRect().right));
		await expect(new Set(timeRights).size).toBe(1);
		const rowRight = Math.round(canvasElement.querySelector("[data-slot=sidebar-menu-item]")!.getBoundingClientRect().right);
		await expect(rowRight - timeRights[0]!).toBeLessThanOrEqual(12);
	},
};

/** Worktree rows with inline ahead/behind and +added/−removed git status plus a live turn elapsed timer, with room for both timestamps without colliding. */
export const WithGitStatus: Story = {
	beforeEach: () => {
		store.scope = ["scout"];
		store.lensViews = { ...freshLensViews(), all: { group: ["folder"], filters: [] } };
		store.busy = new Map([["scout:manifest v3 perms", new Set([7])]]);
		store.busySince = new Map([["scout:manifest v3 perms", Date.now() - 21 * MINUTE - 20_000]]);
		store.gitWorktrees = new Map([
			["main:a conversation whose title is far too long to fit on one line", { branch: "pine/long-title", base: "main", ahead: 0, behind: 0, dirty: 0, merged: true }],
			["scout:manifest v3 perms", { branch: "pine/mv3-perms", base: "main", ahead: 3, behind: 1, dirty: 45, added: 214, removed: 1820 }],
		]);
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=row-git]")).toHaveLength(2));
		const gitEls = [...canvasElement.querySelectorAll("[data-slot=row-git]")];
		await expect(gitEls.some((el) => el.textContent?.includes("+214") && el.textContent?.includes("−1.8k"))).toBe(true);
		for (const gitEl of gitEls) {
			const row = gitEl.closest("[data-slot=sidebar-menu-item]")!;
			const titleRect = row.querySelector("[data-slot=row-title]")!.getBoundingClientRect();
			const gitRect = gitEl.getBoundingClientRect();
			const timeRect = row.querySelector("[data-slot=row-time]")!.getBoundingClientRect();
			await expect(titleRect.right).toBeLessThanOrEqual(gitRect.left);
			await expect(gitRect.right).toBeLessThanOrEqual(timeRect.left);
		}
	},
};

/** Worktree rows with PR `#number`, CI dot, stack `index/size`, and merged PR replacement beside the time column at 320px. */
export const WithPrAndStack: Story = {
	args: { width: 320 },
	beforeEach: () => {
		store.scope = ["scout"];
		store.lensViews = { ...freshLensViews(), all: { group: ["folder"], filters: [] } };
		store.busy = new Map([["scout:manifest v3 perms", new Set([7])]]);
		store.busySince = new Map([["scout:manifest v3 perms", Date.now() - 84_000]]);
		store.gitWorktrees = new Map([
			["main:a conversation whose title is far too long to fit on one line", { branch: "pine/long-title", base: "main", ahead: 0, behind: 4, dirty: 0, merged: true, pr: { number: 19, state: "merged", url: "https://github.com/org/zen-ext/pull/19", ci: "pass" } }],
			["scout:manifest v3 perms", { branch: "pine/mv3-perms", base: "pine/mv3-base", ahead: 3, behind: 1, dirty: 0, added: 214, removed: 1820, pr: { number: 24, state: "open", url: "https://github.com/org/zen-ext/pull/24", ci: "fail" }, stack: { index: 2, size: 3, root: "main", parent: "pine/mv3-base" } }],
		]);
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=row-git]")).toHaveLength(2));
		const gitEls = [...canvasElement.querySelectorAll("[data-slot=row-git]")];
		const mergedEl = gitEls[0]!;
		await expect(mergedEl.textContent).toContain("#19");
		await expect(mergedEl.textContent).not.toContain("merged");
		await expect(mergedEl.textContent).not.toContain("↓4");
		await expect(mergedEl.querySelector("[data-slot=git-ci]")).not.toBeNull();
		const activeEl = gitEls[1]!;
		await expect(activeEl.textContent).toContain("#24");
		await expect(activeEl.textContent).toContain("2/3");
		await expect(activeEl.textContent).toContain("↓1");
		await expect(getComputedStyle(activeEl.querySelector("[data-slot=git-diff]")!).display).toBe("none");
		await expect(activeEl.querySelector("[data-slot=git-ci]")).not.toBeNull();
		for (const gitEl of gitEls) {
			const row = gitEl.closest("[data-slot=sidebar-menu-item]")!;
			const gitRect = gitEl.getBoundingClientRect();
			const timeRect = row.querySelector("[data-slot=row-time]")!.getBoundingClientRect();
			await expect(gitRect.right).toBeLessThanOrEqual(timeRect.left);
		}
	},
};

/** A long timer and a second agent leave room for a CI dot rather than the full pull request. */
export const CompactRunningWorktree: Story = {
	args: { width: 240 },
	beforeEach: () => {
		const key = "scout:manifest v3 perms";
		store.busy = new Map([[key, new Set([7])]]);
		store.busySince = new Map([[key, Date.now() - 609 * MINUTE]]);
		store.gitWorktrees = new Map([[key, {
			branch: "pine/mv3-perms", base: "main", ahead: 2, behind: 11, dirty: 1, added: 1214, removed: 2350,
			pr: { number: 12345, state: "open", ci: "pass", url: "https://github.com/org/zen-ext/pull/12345" },
			stack: { index: 2, size: 3, root: "main", parent: "pine/mv3-base" },
		}]]);
	},
};

/** With a short time and no agent avatar, the PR and stack still fit beside the title at 256px. */
export const WithPrAndStackDeferredDiff: Story = {
	beforeEach: () => {
		store.scope = ["scout"];
		store.lensViews = { ...freshLensViews(), all: { group: ["folder"], filters: [] } };
		store.gitWorktrees = new Map([
			["scout:manifest v3 perms", { branch: "pine/mv3-perms", base: "pine/mv3-base", ahead: 2, behind: 0, dirty: 0, added: 214, removed: 1820, pr: { number: 24, state: "open", url: "https://github.com/org/zen-ext/pull/24", ci: "pending" }, stack: { index: 2, size: 3, root: "main", parent: "pine/mv3-base" } }],
		]);
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=row-git]")).toHaveLength(1));
		const gitEl = canvasElement.querySelector("[data-slot=row-git]")!;
		await expect(getComputedStyle(gitEl.querySelector("[data-slot=git-diff]")!).display).toBe("none");
		await expect(getComputedStyle(gitEl.querySelector("[data-slot=git-stack]")!).display).not.toBe("none");
		await expect(getComputedStyle(gitEl.querySelector("[data-slot=git-pr]")!).display).not.toBe("none");
	},
};

/** Running sub-agents and one-off delegated tasks appear indented directly beneath their parent conversation while active. */
export const WithSubtasks: Story = {
	beforeEach: () => {
		store.scope = ["books"];
		store.lensViews = { ...freshLensViews(), all: { group: ["time"], filters: [] } };
		store.busy = new Map([["books:vat 2026", new Set([1])]]);
		store.busySince = new Map([["books:vat 2026", Date.now() - 42_000]]);
		store.subtasks = new Map([
			[10, { task: 10, agent: "books", kind: "subagent", label: "reconcile Q1 receipts", model: "anthropic/claude-opus-4-6", thinking: "high", started: Date.now() - 18_000, origin: { agent: "books", session: "vat 2026" } }],
			[11, { task: 11, agent: "scout", kind: "delegate", label: "check VAT filing deadline", model: "openai/gpt-5-mini", thinking: "low", started: Date.now() - 9_000, origin: { agent: "books", session: "vat 2026" } }],
		]);
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-subtask][data-slot=sidebar-menu-item]")).toHaveLength(2));
		const parent = canvasElement.querySelector<HTMLElement>('[data-slot=sidebar-menu-item][data-agent="books"][data-session="vat 2026"]')!;
		const sub1 = canvasElement.querySelector<HTMLElement>('[data-slot=sidebar-menu-item][data-subtask="10"]')!;
		const sub2 = canvasElement.querySelector<HTMLElement>('[data-slot=sidebar-menu-item][data-subtask="11"]')!;
		await expect(parent.nextElementSibling).toBe(sub1);
		await expect(sub1.nextElementSibling).toBe(sub2);
		await expect(sub2.textContent).toContain("scout · check VAT filing deadline");
		await expect(sub1.querySelector<HTMLElement>("[role=option]")?.title).toContain("anthropic/claude-opus-4-6 · reasoning high");
		await expect(sub2.querySelector<HTMLElement>("[role=option]")?.title).toContain("openai/gpt-5-mini · reasoning low");
		// First subtask keeps a straight vertical rail; last subtask closes with the compact curved tail.
		await expect(sub1.className).toContain("border-l");
		await expect(sub1.className).not.toContain("before:rounded-bl-");
		await expect(sub2.className).toContain("before:rounded-bl-");
		await expect(sub2.className).toContain("before:bottom-3.5");
	},
};

/** Unsent drafts on both an idle conversation (leading sky-blue pencil + `Draft` pill) and a running conversation (keeps the live pulse while showing the inline pencil `Draft` pill). */
export const WithDrafts: Story = {
	beforeEach: () => {
		const { tabs } = store;
		const idleDraft = new Tab("chat", "scout", "manifest v3 perms");
		idleDraft.draft = "Check whether host_permissions needs activeTab fallback";
		idleDraft.syncDraftState();
		const busyDraft = new Tab("chat", "books", "vat 2026");
		busyDraft.draft = "Also verify Q1 reverse-charge totals";
		busyDraft.syncDraftState();
		store.tabs = [...tabs, idleDraft, busyDraft];
		store.touch();
		return () => {
			store.tabs = tabs;
			store.touch();
		};
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=row-draft]")).toHaveLength(2));
		const idleRow = canvasElement.querySelector<HTMLElement>('[data-slot=sidebar-menu-item][data-session="manifest v3 perms"]')!;
		const busyRow = canvasElement.querySelector<HTMLElement>('[data-slot=sidebar-menu-item][data-session="vat 2026"]')!;
		await expect(idleRow.querySelector("[data-slot=status-mark]")).toHaveAttribute("data-standing", "draft");
		await expect(busyRow.querySelector("[data-slot=status-mark]")).toHaveAttribute("data-standing", "working");
	},
};

/** Background commands show the mint terminal icon + muted elapsed time when idle, while all other status marks (working, unread, draft, etc.) take preference. */
export const WithBackgroundCommands: Story = {
	beforeEach: () => {
		const prevBg = new Map(store.backgrounds);
		const started = Date.now() - 46_000;
		store.backgrounds = new Map(prevBg);
		// Idle conversation with only a background command -> terminal icon + muted mono elapsed time.
		store.backgrounds.set("scout:manifest v3 perms", [{ id: 101, agent: "scout", session: "manifest v3 perms", command: "npm run watch", started, ports: [], stepsInProgress: false }]);
		// Working conversation with a background command -> keeps the working pulse + green timer.
		store.backgrounds.set("books:vat 2026", [{ id: 102, agent: "books", session: "vat 2026", command: "npm test", started, ports: [], stepsInProgress: false }]);
		store.touch();
		return () => {
			store.backgrounds = prevBg;
			store.touch();
		};
	},
	play: async ({ canvasElement }) => {
		const bgRow = canvasElement.querySelector<HTMLElement>('[data-slot=sidebar-menu-item][data-session="manifest v3 perms"]')!;
		const busyRow = canvasElement.querySelector<HTMLElement>('[data-slot=sidebar-menu-item][data-session="vat 2026"]')!;
		await waitFor(() => expect(bgRow.querySelector("[data-slot=status-mark]")).toHaveAttribute("data-standing", "background"));
		await expect(bgRow.querySelector("[data-slot=row-time]")).toHaveAttribute("data-background");
		await expect(busyRow.querySelector("[data-slot=status-mark]")).toHaveAttribute("data-standing", "working");
		await expect(busyRow.querySelector("[data-slot=row-time]")).toHaveAttribute("data-running");
	},
};

export const RenamedInPlace: Story = {
	beforeEach: () => {
		const { tabs, active, dock, focus, conversations } = store;
		store.tabs = [];
		store.active = undefined;
		store.conversations = new Map(AGENTS.map(({ id }) => [id, ENTRIES.filter((e) => e.agent === id).map((e) => e.c)]));
		window.pine.setShareTargets = async () => {};
		return () => {
			delete window.pine.setShareTargets;
			Object.assign(store, { tabs, active, dock, focus, conversations });
		};
	},
	play: async ({ canvasElement, userEvent }) => {
		const row = () => waitFor(() => {
			const found = canvasElement.querySelector<HTMLElement>('[data-sidebar=menu-button][data-session="the okapi invoice"]');
			if (!found) throw new Error("the row is not drawn yet");
			return found;
		});
		await userEvent.dblClick(await row());
		const field = await waitFor(() => {
			const found = canvasElement.querySelector<HTMLInputElement>("[data-field=rename-conversation]");
			if (!found) throw new Error("the name is not editable yet");
			return found;
		});
		await expect(field).toHaveFocus();
		await expect(field.value).toBe("the okapi invoice");
		await expect(field.selectionEnd).toBe(field.value.length);
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(canvasElement.querySelector("[data-field=rename-conversation]")).toBeNull());
		await expect(canvasElement.querySelector('[data-sidebar=menu-button][data-session="the okapi invoice"]')).not.toBeNull();
		// Reopen the field for the snapshot.
		await userEvent.dblClick(await row());
	},
};

/** Pinned conversations keep their underlying icon (chat, worktree branch, or active StatusMark including SquareTerminal for background commands) with a bottom-right corner star badge over an alpha cutout. */
export const PinnedStates: Story = {
	beforeEach: () => {
		const { tabs, backgrounds } = store;
		const draftTab = new Tab("chat", "scout", "just asked");
		draftTab.draft = "Follow up on pinned icon cutout";
		draftTab.syncDraftState();
		store.tabs = [...tabs, draftTab];
		store.backgrounds = new Map(backgrounds);
		store.backgrounds.set("scout:manifest v3 perms", [{ id: 201, agent: "scout", session: "manifest v3 perms", command: "npm run dev", started: Date.now() - 95_000, ports: [], stepsInProgress: false }]);
		store.touch();
		return () => {
			store.tabs = tabs;
			store.backgrounds = backgrounds;
			store.touch();
		};
	},
	render: () => {
		useModel(store);
		const pinnedEntries = ENTRIES.slice(0, 5).map((e) => ({ ...e, c: { ...e.c, pinned: true } }));
		return (
			<SidebarProvider className="min-h-0 w-72 flex-col p-2">
				<EntryRows label="Pinned conversations" entries={pinnedEntries} />
			</SidebarProvider>
		);
	},
	play: async ({ canvasElement }) => {
		await waitFor(() => expect(canvasElement.querySelectorAll("[data-slot=pin-badge]")).toHaveLength(5));
		const bgRow = canvasElement.querySelector<HTMLElement>('[data-slot=sidebar-menu-item][data-session="manifest v3 perms"]')!;
		await expect(bgRow.querySelector("[data-slot=status-mark]")).toHaveAttribute("data-standing", "background");
		await expect(bgRow.querySelector("[data-slot=pin-badge]")).not.toBeNull();
	},
};
