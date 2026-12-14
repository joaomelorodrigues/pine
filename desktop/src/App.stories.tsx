import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import { useEffect } from "react";
import { cn } from "cn";
import { SidebarFooter, SidebarMenu, SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import type { AgentInfo, Conversation } from "./api.ts";
import { freshLensViews, type Lens, type LensView, viewKey } from "./lenses.ts";
import { AgentConversations, App, ConversationRow, Machines, SIDE_MIN, Sidebar, TitleBar } from "./App.tsx";
import { store, Tab } from "./model.ts";
import { group } from "./dock.ts";

// The foot of the side bar, open on its list of machines, without a daemon: the store is set as
// the bridge's state would set it. `local` stands for what the bridge's `state()` says: false
// under a bridge with no "this computer" (the phone), where the list holds only the machines added.

function Foot({ local }: { local: boolean }) {
	store.local = local;
	store.prefs = { ...store.prefs, hosts: ["me@build-box", "studio"], use: "me@build-box" };
	store.service = { status: "ready", mode: "on build-box", started: false, home: "build-box:~/.pine", version: "0.23.0", from: "ssh me@build-box", host: "me@build-box", label: "build-box" };
	store.connected = true;
	return (
		<SidebarProvider className="min-h-0 w-64">
			<SidebarFooter className="w-full">
				<SidebarMenu>
					<Machines />
				</SidebarMenu>
			</SidebarFooter>
		</SidebarProvider>
	);
}

const meta = {
	component: Foot,
	parameters: { layout: "padded" },
	// What a story sets on the store is put back after it: the next story starts from the store as it was.
	beforeEach: () => {
		const { local, service, prefs, connected, agents, conversations, groups, busy, folded, titled, said, openHosts, sidebar, scope, lens, lensViews, lensPins, sectionColors, editingAgent, searchQuery, searchOpen, searchFocusSeq, tabs, active, dock, focus, stateRead, stayInGate, loadError } = store;
		store.navHistory.clear();
		return () => {
			store.navHistory.clear();
			Object.assign(store, { local, service, prefs, connected, agents, conversations, groups, busy, folded, titled, said, openHosts, sidebar, scope, lens, lensViews, lensPins, sectionColors, editingAgent, searchQuery, searchOpen, searchFocusSeq, tabs, active, dock, focus, stateRead, stayInGate, loadError });
		};
	},
	// Opened, so that the snapshot shows the list of machines.
	play: async ({ canvas, userEvent }) => await userEvent.click(canvas.getByRole("button", { name: /The pine this app uses/ })),
} satisfies Meta<typeof Foot>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The desktop app: this computer first, then the machines added in Settings > Environments, the one in use checked. */
export const MachinesWithThisComputer: Story = {
	args: { local: true },
	play: async (context) => {
		await meta.play(context);
		const items = await within(document.body).findAllByRole("menuitemradio");
		await expect(items.filter((item) => !item.hasAttribute("data-host"))).toHaveLength(1);
		// This computer is there to go back to: nothing to disconnect.
		await expect(within(document.body).queryByRole("menuitem", { name: "Disconnect" })).toBeNull();
	},
};

const disconnected = fn(async () => ({ ...store.prefs, use: undefined }));

/** A bridge with no local machine: only the machines added, no "This Mac" or "This computer" to pick, and Disconnect, back to the list (the web client's). */
export const MachinesWithoutLocal: Story = {
	args: { local: false },
	beforeEach: () => {
		disconnected.mockClear();
		window.pine.disconnect = disconnected;
		return () => void delete (window.pine as Partial<typeof window.pine>).disconnect;
	},
	play: async (context) => {
		await meta.play(context);
		// The menu is drawn outside the story's root.
		const items = await within(document.body).findAllByRole("menuitemradio");
		await expect(items.map((item) => item.getAttribute("data-host"))).toEqual(["me@build-box", "studio"]);
		await expect(within(document.body).queryAllByText(/This (Mac|computer)/)).toHaveLength(0);
		await context.userEvent.click(await within(document.body).findByRole("menuitem", { name: "Disconnect" }));
		await expect(disconnected).toHaveBeenCalledTimes(1);
		// Opened again for the snapshot.
		await meta.play(context);
	},
};

/** The side bar foot at three widths: version alone when very narrow, "pine <version>" in the middle, and the active machine beside it when wide. */
export const MachinesResponsive: Story = {
	args: { local: true },
	render: () => {
		store.local = true;
		store.prefs = { ...store.prefs, hosts: ["ph@Pauls-MacBook-Pro.local"], use: "ph@Pauls-MacBook-Pro.local" };
		store.service = { status: "ready", mode: "on Pauls-MacBook-Pro", started: false, home: "Pauls-MacBook-Pro:~/.pine", version: "0.23.0", from: "ssh ph@Pauls-MacBook-Pro.local", host: "ph@Pauls-MacBook-Pro.local", label: "Pauls-MacBook-Pro" };
		store.connected = true;
		return (
			<div className="flex flex-col gap-3">
				{[
					{ key: "narrow", width: "w-44" },
					{ key: "medium", width: "w-56" },
					{ key: "wide", width: "w-72" },
				].map(({ key, width }) => (
					<SidebarProvider key={key} data-size={key} className={`min-h-0 ${width} rounded-lg border bg-sidebar`}>
						<SidebarFooter className="w-full">
							<SidebarMenu>
								<Machines />
							</SidebarMenu>
						</SidebarFooter>
					</SidebarProvider>
				))}
			</div>
		);
	},
	play: async ({ canvasElement }) => {
		const text = (size: string) => canvasElement.querySelector<HTMLElement>(`[data-size=${size}] [data-slot=service-status]`)!.innerText.trim();
		await waitFor(() => expect(text("narrow")).toBe("0.23.0"));
		await expect(text("medium")).toBe("pine 0.23.0");
		await expect(text("wide")).toBe("pine 0.23.0 ph@Pauls-MacBook-Pro.local");
	},
};

/**
 * The page as it is drawn on a system: what the bridge's `state()` says (`store.platform`, and
 * `data-platform` on the root element, which the shortcuts are written by). Put back after the story.
 */
const onSystem = (platform: string) => () => {
	const was = { store: store.platform, root: document.documentElement.dataset.platform };
	store.platform = platform;
	document.documentElement.dataset.platform = platform;
	return () => {
		store.platform = was.store;
		if (was.root === undefined) delete document.documentElement.dataset.platform;
		else document.documentElement.dataset.platform = was.root;
	};
};

// Seed the dock too: activating an unplaced tab would move it ahead of all the others.
function setTabs(tabs: Tab[]) {
	store.tabs = tabs;
	store.active = tabs[0];
	store.dock = group(tabs.map((tab) => tab.item));
	store.focus = store.dock.id;
	const first = tabs[0];
	store.navHistory.reset(
		!first
			? undefined
			: first.kind === "chat"
				? { kind: "chat", agent: first.agent, session: first.session }
				: first.kind === "task" && first.task !== undefined
					? { kind: "task", task: first.task }
					: first.kind === "settings"
						? { kind: "settings", section: store.section, agent: store.settingsAgent }
						: first.kind === "events" || first.kind === "manual" || first.kind === "files"
							? { kind: first.kind }
							: undefined,
	);
}

/** The bar along the top, without tabs: its buttons, and the tooltip of the one that starts a conversation, with its key. */
const bar = (key: string): Story => ({
	args: { local: true },
	parameters: { layout: "fullscreen" },
	render: () => {
		setTabs([]);
		return (
			<SidebarProvider className="min-h-0 w-full" open={false}>
				<div className="flex w-full flex-col bg-muted">
					<TitleBar />
				</div>
			</SidebarProvider>
		);
	},
	// Reached with the keyboard, as a tooltip shows for a button the keyboard brought it to.
	play: async ({ canvas, userEvent }) => {
		// (In a phone-wide window the button that shows the side bar comes first.)
		const button = canvas.getByRole("button", { name: /^New conversation/ });
		for (let i = 0; i < 4 && document.activeElement !== button; i++) await userEvent.tab();
		await expect(document.activeElement).toBe(button);
		// A tooltip opens after a moment, the first one of a page later than the next, and fades in.
		const shown = await within(document.body).findByText(key, undefined, { timeout: 4000 });
		await waitFor(() => expect(shown).toBeVisible());
		// The window menu sits at the right end of the bar on every system; off a Mac it also includes the app's native menus.
		const menu = canvas.getByRole("button", { name: "Menu" });
		await expect(menu).toBeVisible();
		await userEvent.click(menu);
		const code = await within(document.body).findByRole("menuitemcheckbox", { name: /Code panel/ });
		await waitFor(() => expect(code).toBeVisible());
		await expect(within(document.body).getByRole("menuitem", { name: /Events/ })).toBeVisible();
		await expect(within(document.body).getByRole("menuitem", { name: /Files/ })).toBeVisible();
		await expect(within(document.body).getByRole("menuitem", { name: /Settings/ })).toBeVisible();
		await expect(within(document.body).getByRole("menuitem", { name: /Manual/ })).toBeVisible();
		if (key.startsWith("⌘")) await expect(within(document.body).queryByRole("menuitem", { name: "App menu…" })).toBeNull();
		else await expect(within(document.body).getByRole("menuitem", { name: "App menu…" })).toBeVisible();
	},
});

/** On a Mac: the keys as the Mac writes them, and the window menu without the native app menu entry. */
export const TitleBarOnMac: Story = { ...bar("⌘T"), beforeEach: onSystem("darwin") };

/**
 * Off a Mac (Windows here; Linux is drawn the same): the keys are Ctrl chords, the menu button (☰) also holds the
 * app's native menus (the window shows no menu bar there), and the bar keeps room at its right for
 * the system's window controls, which the window draws over it there (`pr-window-controls`; in an ordinary browser,
 * which has no such controls, the room is the bar's own).
 */
export const TitleBarOffMac: Story = { ...bar("Ctrl+T"), beforeEach: onSystem("win32") };

/** While connecting with the sidebar closed, the title bar names the machine and opens its menu. */
export const TitleBarWithRemoteEnvironment: Story = {
	args: { local: true },
	parameters: { layout: "fullscreen" },
	beforeEach: onSystem("darwin"),
	render: () => {
		store.local = true;
		setTabs([]);
		store.sidebar = false;
		store.stateRead = true;
		store.stayInGate = false;
		store.loadError = undefined;
		store.prefs = { ...store.prefs, hosts: ["me@build-box", "studio"], use: "me@build-box" };
		store.service = { status: "starting", host: "me@build-box" };
		store.connected = false;
		return (
			<SidebarProvider className="min-h-0 w-full" open={false}>
				<div className="flex w-full flex-col bg-muted">
					<TitleBar />
				</div>
			</SidebarProvider>
		);
	},
	play: async ({ canvas, userEvent }) => {
		const pill = canvas.getByRole("button", { name: /connecting to me@build-box/ });
		await expect(pill).toBeVisible();
		await userEvent.click(pill);
		const host = await within(document.body).findByRole("menuitemradio", { name: "me@build-box" });
		await waitFor(() => expect(host).toBeVisible());
	},
};

/** The bar with tabs: stock tabs, one stop for the keyboard, where the arrows go from tab to tab and Enter brings one to the front. */
export const TitleBarWithTabs: Story = {
	args: { local: true },
	parameters: { layout: "fullscreen" },
	beforeEach: onSystem("darwin"),
	render: () => {
		store.local = true;
		setTabs([new Tab("chat", "main", "main"), new Tab("events", "events", ""), new Tab("settings", "settings", "")]);
		return (
			<SidebarProvider className="min-h-0 w-full" open={false}>
				<div className="flex w-full flex-col bg-muted">
					<TitleBar />
				</div>
			</SidebarProvider>
		);
	},
	play: async ({ canvas, userEvent }) => {
		const tabs = canvas.getAllByRole("tab");
		await expect(tabs).toHaveLength(3);
		await expect(tabs[0]).toHaveAttribute("data-active");
		const back = canvas.getByRole("button", { name: "Back" });
		const forward = canvas.getByRole("button", { name: "Forward" });
		await expect(back).toBeDisabled();
		await expect(forward).toBeDisabled();
		tabs[0].focus();
		await userEvent.keyboard("{ArrowRight}{Enter}");
		await waitFor(() => expect(canvas.getAllByRole("tab")[1]).toHaveAttribute("data-active"));
		await expect(back).toBeEnabled();
		await expect(forward).toBeDisabled();
		await userEvent.click(back);
		await waitFor(() => expect(canvas.getAllByRole("tab")[0]).toHaveAttribute("data-active"));
		await expect(back).toBeDisabled();
		await expect(forward).toBeEnabled();
		await userEvent.click(forward);
		await waitFor(() => expect(canvas.getAllByRole("tab")[1]).toHaveAttribute("data-active"));
	},
};

/** When tabs overflow the bar and scroll, the drag spacer collapses cleanly instead of leaving an empty gap. */
export const TitleBarWithManyTabs: Story = {
	args: { local: true },
	parameters: { layout: "fullscreen" },
	beforeEach: onSystem("darwin"),
	render: () => {
		store.local = true;
		setTabs(Array.from({ length: 12 }, (_, i) => new Tab("chat", "main", `tab-${i + 1}`)));
		return (
			<SidebarProvider className="min-h-0 w-full" open={false}>
				<div className="flex w-full flex-col bg-muted">
					<TitleBar />
				</div>
			</SidebarProvider>
		);
	},
	play: async ({ canvasElement }) => {
		const drag = canvasElement.querySelector("[data-slot=drag-space]");
		await expect(drag).toBeTruthy();
		await expect(drag!.getBoundingClientRect().width).toBeLessThanOrEqual(4);
	},
};

// The side bar itself, with agents as the daemon would list them: a lens on the agents its picker names, in the
// sections its group-by makes.

const agent = (id: string, description: string, main = false): AgentInfo => ({ id, main, description, workspace: `/home/agents/${id}`, model: "claude-sonnet", mode: "safe", thinking: "medium", delegates: [] });
const AGENTS = [agent("main", "Administers pine and is the one to ask", true), agent("scout", "Looks things up on the web"), agent("books", "Keeps the books")];
const HOUR = 3_600_000;
const said = (session: string, hoursAgo: number, more: Partial<Conversation> = {}): Conversation => ({ session, tasks: 4, last: Date.now() - hoursAgo * HOUR, pinned: false, open: false, ...more });
const tree = (name: string, repo: string) => ({ branch: `pine/${name}`, base: "main", path: `${repo}/.pine/worktrees/${name}`, repo });

/** In a phone-wide window the side bar is a sheet, closed until it is asked for: opened here, so that the snapshot shows it. */
function Opened() {
	const { isMobile, setOpenMobile } = useSidebar();
	useEffect(() => void (isMobile && setOpenMobile(true)), [isMobile, setOpenMobile]);
	return null;
}

/** The side bar on a lens; `view` sets the side bar's scope (one agent, main, by default) and that lens's group-by and filters, `folded` its folded sections ("<lens>:<key>"). */
function Side({ conversations, groups, recent = [], working = [], lens = "all", view = { scope: ["main"], filters: [] }, folded = [], editing, width }: {
	conversations: Record<string, Conversation[]>;
	groups?: typeof store.groups;
	recent?: typeof store.said;
	working?: string[];
	lens?: Lens;
	view?: LensView & { scope: string[] };
	folded?: string[];
	editing?: typeof store.editingAgent;
	width?: number;
}) {
	const { scope, ...lensView } = view;
	store.local = true;
	store.service = { status: "ready", mode: "started here", started: true, home: "~/.pine", version: "0.23.0" } as typeof store.service;
	store.connected = true;
	store.agents = AGENTS;
	// Every agent's conversations are loaded, and what was said: no skeleton here.
	store.conversations = new Map(AGENTS.map((a) => [a.id, conversations[a.id] ?? []]));
	store.titled = true;
	store.groups = groups ?? new Map([["books", { order: "recent", groups: conversations.books?.some((c) => c.group) ? [{ name: "Taxes", conversations: 2 }] : [] }]]);
	store.busy = new Map(working.map((key) => [key, new Set([1])]));
	store.folded = new Set(folded.map((key) => `section:${key}`));
	store.scope = scope;
	store.lens = lens;
	store.lensViews = { ...freshLensViews(), [viewKey(lens, scope)]: lensView };
	store.lensPins = new Set();
	store.editingAgent = editing;
	store.searchQuery = "";
	store.searchOpen = false;
	store.searchFocusSeq = 0;
	store.said = recent;
	return (
		<SidebarProvider className={cn("h-140 min-h-0 rounded-lg border bg-sidebar", !width && "w-72")} style={width ? { width } : undefined}>
			<Opened />
			<Sidebar />
		</SidebarProvider>
	);
}

const side = { args: { local: true }, parameters: { layout: "centered" } } as const;

/** The main agent, with one conversation: the top bar integrates the picker with the active agent stack filling up to the collapse button while keeping drag space above the controls, and search sits in the toolbar below. */
export const OneAgentShown: Story = {
	...side,
	render: () => <Side conversations={{ main: [said("main", 2)], scout: [said("main", 0)] }} working={["scout:main"]} />,
	play: async () => {
		const topBar = document.querySelector<HTMLElement>("[data-slot=sidebar-header]")!;
		const toolbar = document.querySelector<HTMLElement>("[data-slot=lens-toolbar]")!;
		const picker = await waitFor(() => toolbar.querySelector<HTMLElement>("[data-slot=agent-picker]")!);
		const activity = await waitFor(() => topBar.querySelector<HTMLElement>("[data-slot=activity-row]")!);
		await expect(picker).toHaveAttribute("data-scope", "main");
		await expect(activity.querySelector("[data-activity=scout]")).toHaveAttribute("data-standing", "working");
		await expect(activity.getBoundingClientRect().top - topBar.getBoundingClientRect().top).toBeGreaterThanOrEqual(8);
		await expect(toolbar.querySelector("[data-slot=search-trigger]")).not.toBeNull();
		await expect(document.querySelectorAll("[data-slot=lens-list] [data-slot=sidebar-menu-item][data-session]")).toHaveLength(1);
	},
};

/** An agent with a group of conversations and others in none, one of them at work: only that agent's conversations are listed. */
export const AgentWithGroups: Story = {
	...side,
	render: () => (
		<Side
			view={{ scope: ["books"], group: ["agent"], filters: [] }}
			conversations={{
				main: [said("main", 2), said("release notes", 5), said("the okapi invoice", 30, { pinned: true })],
				scout: [said("main", 1)],
				books: [said("main", 50), said("vat 2026", 3, { group: "Taxes" }), said("receipts", 26, { group: "Taxes" }), said("payroll", 8)],
			}}
			working={["books:vat 2026"]}
		/>
	),
	play: async () => {
		await waitFor(() => expect(document.querySelector("[data-slot=agent-picker]")).toHaveAttribute("data-scope", "books"));
		await expect(document.querySelectorAll("[data-slot=conversation-group]")).toHaveLength(1);
		await expect(document.querySelectorAll("[data-slot=sidebar-menu-button][data-agent]:not([data-agent=books])")).toHaveLength(0);
	},
};

/** The picker open: All agents, then every agent with what it calls for, the shown one's actions, and New agent. */
export const PickerOpen: Story = {
	...side,
	render: () => <Side conversations={{ main: [said("main", 2)], scout: [said("main", 0)], books: [said("main", 50)] }} working={["scout:main"]} />,
	play: async ({ userEvent }) => {
		await userEvent.click(await within(document.body).findByRole("button", { name: /Pick others/ }));
		await waitFor(() => expect(document.querySelectorAll("[data-slot=agent-option]")).toHaveLength(4));
		await expect(document.querySelector("[data-slot=agent-option][data-agent=scout]")).toHaveAttribute("data-standing", "working");
		await expect(document.querySelector("[data-agent-action=rename]")).not.toBeNull();
		await expect(document.querySelector("[data-agent-action=group]")).not.toBeNull();
		await expect(document.querySelector("[data-agent-action=remove]")).toBeNull();
	},
};

const MANY = {
	main: [said("main", 2), said("release notes", 5, { folder: "/home/me/dev/pine", repo: true }), said("lens switcher", 1, { folder: "/home/me/dev/pine", worktree: tree("lens-proto", "/home/me/dev/pine") }), said("the okapi invoice", 30, { pinned: true })],
	scout: [said("main", 1), said("manifest v3 perms", 28, { folder: "/home/me/dev/zen-ext", worktree: tree("mv3-perms", "/home/me/dev/zen-ext") }), said("tauri spike", 400, { folder: "/home/me/dev/pine", worktree: tree("tauri-spike", "/home/me/dev/pine") })],
	books: [said("main", 50), said("vat 2026", 3, { group: "Taxes" }), said("receipts", 26, { group: "Taxes" }), said("payroll", 8, { folder: "/home/me/Documents/finance" })],
};

/** Pinned shows each conversation’s agent. Rows under an agent don’t repeat its avatar. */
export const LensAll: Story = {
	...side,
	render: () => <Side conversations={MANY} working={["books:vat 2026"]} view={{ scope: [], filters: [] }} />,
	play: async () => {
		await waitFor(() => expect([...document.querySelectorAll("[data-slot=agent-section]")].map((s) => s.getAttribute("data-agent"))).toEqual(["main", "books", "scout"]));
		await expect(document.querySelectorAll("[data-slot=agent-section] [data-agent-action=new]")).toHaveLength(3);
		await expect(document.querySelectorAll("[data-section=pinned] [data-slot=sidebar-menu-item][data-session]")).toHaveLength(1);
		await expect(document.querySelectorAll("[data-slot=conversation-group]")).toHaveLength(1);
		await expect(document.querySelectorAll("[data-slot=agent-section] [data-slot=sidebar-menu-badge] [data-agent]")).toHaveLength(0);
		await expect(document.querySelector("[data-slot=agent-picker]")).toHaveAttribute("data-scope", "");
	},
};

/** An agent's name turned into a field on its own line, from Rename… in its menu. */
export const AgentRenamed: Story = {
	...side,
	render: () => <Side conversations={MANY} view={{ scope: [], filters: [] }} editing={{ id: "books", what: "rename" }} />,
	play: async () => {
		await waitFor(() => expect(document.querySelector("[data-slot=agent-section][data-agent=books] [data-field=rename]")).not.toBeNull());
	},
};

/** An agent that has no line in the list (by time) is renamed at the picker. */
export const AgentRenamedAtPicker: Story = {
	...side,
	render: () => <Side conversations={MANY} view={{ scope: [], group: ["time"], filters: [] }} editing={{ id: "books", what: "rename" }} />,
	play: async () => {
		await waitFor(() => expect(document.querySelector("[data-slot=sidebar-header] [data-field=rename]")).not.toBeNull());
	},
};

export const LensAllWorking: Story = {
	...side,
	render: () => <Side conversations={MANY} working={["books:vat 2026"]} view={{ scope: [], filters: ["working"] }} />,
	play: async () => {
		await waitFor(() => expect(document.querySelectorAll("[data-slot=lens-list] [data-slot=sidebar-menu-item][data-session]")).toHaveLength(1));
		await expect(document.querySelectorAll("[data-slot=agent-section]")).toHaveLength(1);
	},
};

/** By time: Pinned, then each day, every row with its agent's avatar. */
export const LensAllByTime: Story = {
	...side,
	render: () => <Side conversations={MANY} working={["books:vat 2026"]} view={{ scope: [], group: ["time"], filters: [] }} />,
	play: async () => {
		await waitFor(() => expect(document.querySelector("[data-section=pinned]")).not.toBeNull());
		await expect(document.querySelectorAll("[data-slot=lens-list] [data-slot=sidebar-menu-item][data-session]")).toHaveLength(12);
	},
};

/** In one list, the newest first: no header but Pinned's, each row with its agent's avatar. */
export const LensAllOneList: Story = {
	...side,
	render: () => <Side conversations={MANY} view={{ scope: [], group: ["none"], filters: [] }} />,
	play: async () => {
		await waitFor(() => expect(document.querySelectorAll("[data-slot=lens-list] [data-slot=sidebar-menu-item][data-session]")).toHaveLength(12));
		await expect([...document.querySelectorAll("[data-slot=lens-list] [data-section][data-state]")].map((s) => s.getAttribute("data-section"))).toEqual(["pinned"]);
		await expect(document.querySelectorAll("[data-slot=lens-list] [data-slot=sidebar-menu-badge] [data-agent]")).toHaveLength(12);
	},
};

/** By time with Today folded: its rows are put away, the other days stay open. */
export const LensAllFolded: Story = {
	...side,
	render: () => <Side conversations={{ ...MANY, scout: [said("main", 0), ...MANY.scout.slice(1)] }} view={{ scope: [], group: ["time"], filters: [] }} folded={["all:today"]} />,
	play: async () => {
		await waitFor(() => expect(document.querySelector("[data-slot=lens-section][data-section=today]")).toHaveAttribute("data-state", "closed"));
		await expect(document.querySelector("[data-slot=lens-section][data-section=today] [data-session]")).toBeNull();
		await expect(document.querySelector("[data-section=pinned]")).toHaveAttribute("data-state", "open");
	},
};

/** By folder: each folder's line with its conversations (including worktree conversations directly under it), then what works in no folder. */
export const LensAllByFolder: Story = {
	...side,
	render: () => <Side conversations={MANY} view={{ scope: [], group: ["folder"], filters: [] }} />,
	play: async ({ userEvent }) => {
		await waitFor(() => expect(document.querySelectorAll("[data-slot=project]")).toHaveLength(3));
		await expect(document.querySelectorAll("[data-slot=project] [data-project-action=new]")).toHaveLength(3);
		await expect(document.querySelectorAll("[data-slot=project] [data-project-action=worktree]")).toHaveLength(0);
		await expect(document.querySelector("[data-section=pinned]")).not.toBeNull();
		await expect(document.querySelectorAll('[data-slot=project][data-folder="/home/me/dev/pine"] [data-worktree]')).toHaveLength(2);
		await expect(document.querySelector("[data-slot=lens-section][data-section=no-folder]")).not.toBeNull();
		// With several agents shown, opening + on a folder asks which agent to start with.
		const repoNew = document.querySelector('[data-slot=project][data-folder="/home/me/dev/pine"] [data-project-action=new]')!;
		await userEvent.click(repoNew);
		await waitFor(() => expect(document.querySelectorAll("[role=menuitem][data-agent]")).toHaveLength(3));
		await userEvent.keyboard("{Escape}{Tab}");
	},
};

/** Multi-level grouping: Folder › Time nests time buckets under each project and under No folder. */
export const LensAllByFolderThenTime: Story = {
	...side,
	render: () => <Side conversations={MANY} view={{ scope: [], group: ["folder", "time"], filters: [] }} />,
	play: async () => {
		await waitFor(() => expect(document.querySelectorAll("[data-slot=project]")).toHaveLength(3));
		await expect(document.querySelector('[data-slot=lens-list]')).toHaveAttribute("data-group-by", "folder,time");
	},
};

/** Multi-level grouping: Agent › Folder keeps each agent's own header line with its folders nested underneath. */
export const LensAllByAgentThenFolder: Story = {
	...side,
	render: () => <Side conversations={MANY} view={{ scope: [], group: ["agent", "folder"], filters: [] }} />,
	play: async () => {
		await waitFor(() => expect(document.querySelectorAll("[data-slot=agent-section]")).toHaveLength(3));
		await expect(document.querySelector('[data-slot=lens-list]')).toHaveAttribute("data-group-by", "agent,folder");
	},
};

// What the Automations lens loads, answered here as the daemon would.
const SOURCES = [
	{ name: "inbox", scope: "global", type: "mail", trust: "untrusted", running: true, subscribers: ["main", "books"], topic: "inbox", last: { ts: Date.now() - 20_000, topic: "inbox" }, events: 12 },
	{ name: "scans", scope: "books", type: "folder", trust: "untrusted", running: false, error: "the folder is gone", subscribers: ["books"], topic: "scans", events: 0 },
];
const SCHEDULES = [{ name: "morning", scope: "global", when: "0 7 * * *", cron: "0 7 * * *", task: "Read my mail", next: Date.now() + 5 * HOUR, topic: "morning" }];
const ROUTES = [{ name: "invoices", on: ["inbox"], agent: "books", of: "books" }];
const LISTED: Record<string, unknown> = { "/sources": SOURCES, "/schedules": SCHEDULES, "/routes": ROUTES };

const automations = (group: "kind" | "agent" | "none" | Array<"kind" | "agent" | "none">): Story => ({
	...side,
	beforeEach: () => {
		const call = window.pine.call;
		window.pine.call = async (_method, url) => (url in LISTED ? { ok: true, status: 200, data: LISTED[url] } : call(_method, url));
		return () => void (window.pine.call = call);
	},
	render: () => <Side lens="automations" conversations={MANY} view={{ scope: [], group: Array.isArray(group) ? group : [group], filters: [] }} />,
});

/** Automations by kind: sources, schedules, routes, then the conversations they woke. */
export const LensAutomations: Story = {
	...automations("kind"),
	play: async () => {
		await waitFor(() => expect([...document.querySelectorAll("[data-slot=lens-section]")].map((s) => s.getAttribute("data-section"))).toEqual(["source", "schedule", "route", "woke"]));
	},
};

/** Automations by kind then agent: nested agent sections inside each automation kind. */
export const LensAutomationsByKindThenAgent: Story = {
	...automations(["kind", "agent"]),
	play: async () => {
		await waitFor(() => expect(document.querySelector("[data-slot=lens-list]")).toHaveAttribute("data-group-by", "kind,agent"));
	},
};

/** Automations by agent: what is for all agents first, a source subscribed by two agents under each, "Recently woke" last. */
export const LensAutomationsByAgent: Story = {
	...automations("agent"),
	play: async () => {
		await waitFor(() => expect([...document.querySelectorAll("[data-slot=lens-section]")].map((s) => s.getAttribute("data-section"))).toEqual(["agent:all agents", "agent:main", "agent:books", "woke"]));
		await expect(document.querySelectorAll('[data-automation=source][data-name=inbox]')).toHaveLength(2);
	},
};

/** Automations in one list, without a header, "Recently woke" still last. */
export const LensAutomationsOneList: Story = {
	...automations("none"),
	play: async () => {
		await waitFor(() => expect([...document.querySelectorAll("[data-slot=lens-section]")].map((s) => s.getAttribute("data-section"))).toEqual(["all", "woke"]));
	},
};

/** Opens a lens's menu of what it starts. */
const openAdd = async (userEvent: { click: (e: Element) => Promise<void> }) => {
	await userEvent.click(await waitFor(() => document.querySelector("[data-actions=lens]")!));
};

/** Automations' menu of what it starts: a source, a schedule, a route, each asking for which agent. */
export const AddAutomations: Story = {
	...automations("kind"),
	play: async ({ userEvent }) => {
		await openAdd(userEvent);
		await waitFor(() => expect(document.querySelectorAll("[role=menu] [data-lens-action]")).toHaveLength(3));
	},
};

/** When nothing was said yet: icon, foreground title, description, direct actions, and the view menu disabled. */
export const LensAllEmpty: Story = {
	...side,
	// The saved Taxes group is empty, so books has no placeholder in the folder view.
	render: () => (
		<Side
			conversations={{}}
			groups={new Map([["books", { order: "recent", groups: [{ name: "Taxes", conversations: 0 }] }]])}
			view={{ scope: ["books"], filters: [] }}
		/>
	),
	play: async () => {
		await waitFor(() => expect(document.querySelector("[data-slot=lens-empty] [data-slot=empty-icon]")).not.toBeNull());
		await expect(document.querySelector("[data-slot=lens-empty] [data-empty-action=new-conversation]")).not.toBeNull();
		await expect(document.querySelector("[data-slot=lens-empty] [data-empty-action=open-agent]")).not.toBeNull();
		await expect(document.querySelector("[data-slot=view-menu]")).toBeDisabled();
	},
};

/** When active filters match nothing: the view menu stays enabled, and Clear filters resets them. */
export const LensAllFilteredEmpty: Story = {
	...side,
	render: () => <Side conversations={MANY} view={{ scope: ["scout"], filters: ["pinned"] }} />,
	play: async ({ userEvent }) => {
		const clear = await waitFor(() => document.querySelector("[data-slot=lens-empty] [data-empty-action=clear-filters]")!);
		await expect(document.querySelector("[data-slot=view-menu]")).toBeEnabled();
		await expect(document.querySelector("[data-slot=lens-empty] [data-empty-action=all-agents]")).not.toBeNull();
		await userEvent.click(clear);
		await waitFor(() => expect(store.lensView("all").filters).toEqual([]));
	},
};

/** Automations when nothing runs by itself yet: one New automation menu button, toolbar menus disabled. */
export const LensAutomationsEmpty: Story = {
	...side,
	beforeEach: () => {
		const call = window.pine.call;
		const empty: Record<string, unknown> = { "/sources": [], "/schedules": [], "/routes": [] };
		window.pine.call = async (_method, url) => (url in empty ? { ok: true, status: 200, data: empty[url] } : call(_method, url));
		return () => void (window.pine.call = call);
	},
	render: () => <Side lens="automations" conversations={{}} view={{ scope: [], filters: [] }} />,
	play: async ({ userEvent }) => {
		const btn = await waitFor(() => document.querySelector("[data-slot=lens-empty] [data-empty-action=new-automation]")!);
		await expect(document.querySelector("[data-slot=view-menu]")).toBeDisabled();
		await userEvent.click(btn);
		await waitFor(() => expect(document.querySelectorAll("[role=menu] [data-lens-action]")).toHaveLength(3));
	},
};

/** Automations when With errors finds no failing source: the view menu stays enabled, and Clear filters resets it. */
export const LensAutomationsFilteredEmpty: Story = {
	...side,
	beforeEach: () => {
		const call = window.pine.call;
		const okOnly: Record<string, unknown> = { "/sources": [SOURCES[0]], "/schedules": SCHEDULES, "/routes": ROUTES };
		window.pine.call = async (_method, url) => (url in okOnly ? { ok: true, status: 200, data: okOnly[url] } : call(_method, url));
		return () => void (window.pine.call = call);
	},
	render: () => <Side lens="automations" conversations={MANY} view={{ scope: [], filters: ["errors"] }} />,
	play: async () => {
		await waitFor(() => expect(document.querySelector("[data-slot=lens-empty] [data-empty-action=clear-filters]")).not.toBeNull());
		await expect(document.querySelector("[data-slot=view-menu]")).toBeEnabled();
	},
};

/** Folding sections or switching from a scrollable lens to an empty one hides the vertical scrollbar without breaking horizontal row truncation. */
export const SidebarScrollbarHidesOnShrink: Story = {
	...side,
	beforeEach: () => {
		const call = window.pine.call;
		const empty: Record<string, unknown> = { "/sources": [], "/schedules": [], "/routes": [] };
		window.pine.call = async (_method, url) => (url in empty ? { ok: true, status: 200, data: empty[url] } : call(_method, url));
		return () => void (window.pine.call = call);
	},
	render: () => (
		<Side
			conversations={{
				...MANY,
				main: [...MANY.main, said("a conversation whose title is far too long to fit inside the sidebar without truncating", 4)],
			}}
			view={{ scope: [], group: ["time"], filters: [] }}
		/>
	),
	play: async ({ userEvent }) => {
		const viewport = await waitFor(() => document.querySelector<HTMLElement>("[data-slot=sidebar-content] [data-slot=scroll-area-viewport]")!);
		const scrollbar = () => document.querySelector("[data-slot=sidebar-content] [data-slot=scroll-area-scrollbar][data-orientation=vertical]");
		await waitFor(() => expect(scrollbar()).not.toBeNull());
		await expect(viewport.scrollHeight).toBeGreaterThan(viewport.clientHeight);
		// A long title truncates inside the sidebar rather than widening the viewport.
		await expect(viewport.scrollWidth).toBeLessThanOrEqual(viewport.clientWidth);

		// Folding every section shrinks content below viewport height and hides the scrollbar.
		for (const trigger of [...document.querySelectorAll("[data-slot=lens-section][data-state=open] [aria-expanded]")]) {
			await userEvent.click(trigger);
		}
		await waitFor(() => expect(viewport.scrollHeight).toBeLessThanOrEqual(viewport.clientHeight));
		await waitFor(() => expect(scrollbar()).toBeNull());

		// Unfolding restores scrolling, and switching to empty Automations hides the scrollbar again.
		for (const trigger of [...document.querySelectorAll("[data-slot=lens-section][data-state=closed] [aria-expanded]")]) {
			await userEvent.click(trigger);
		}
		await waitFor(() => expect(scrollbar()).not.toBeNull());
		await userEvent.click(document.querySelector("[data-slot=lens-bar]")!);
		await userEvent.click(await waitFor(() => document.querySelector<HTMLElement>("[role=menuitemradio][data-lens=automations]")!));
		await waitFor(() => expect(document.querySelector("[data-slot=lens-empty]")).not.toBeNull());
		await waitFor(() => expect(viewport.scrollHeight).toBeLessThanOrEqual(viewport.clientHeight));
		await waitFor(() => expect(scrollbar()).toBeNull());
	},
};

/** Sidebar search field under the agent picker: narrows only what is in the sidebar (after scope, filters and grouping) by titles and contents. */
export const SidebarSearch: Story = {
	...side,
	beforeEach: () => {
		setTabs([]);
		window.pine.setShareTargets = async () => {};
		return () => void delete window.pine.setShareTargets;
	},
	render: () => (
		<Side
			view={{ scope: ["books", "scout"], filters: [] }}
			conversations={{
				main: [said("main", 2), said("vat overview", 5)],
				scout: [said("main", 1), said("pricing comparison", 6)],
				books: [said("main", 50), said("vat 2026", 3)],
			}}
			recent={[{ id: 1, agent: "scout", session: "pricing comparison", kind: "prompt", prompt: "Compare quarterly VAT rates", result: "Done", status: "done", created: Date.now() - HOUR, depth: 0, meta: {} }]}
		/>
	),
	play: async ({ userEvent }) => {
		await expect(document.querySelector("[data-slot=lens-toolbar] [data-slot=lens-bar]")).not.toBeNull();
		await expect(document.querySelector("[data-slot=search-header]")).toBeNull();
		const body = within(document.body);
		const trigger = body.getByRole("button", { name: "Search conversations" });
		await userEvent.click(trigger);
		const input = await body.findByRole("textbox", { name: "Search conversations" });
		await expect(document.querySelector("[data-slot=search-header]")).toBeVisible();
		await userEvent.type(input, "vat");
		// Matches books by title and scout by message content, while main (outside agent picker scope) stays hidden.
		await waitFor(() => expect(document.querySelector("[data-slot=lens-list] [data-agent=books][data-session='vat 2026']")).toBeVisible());
		await expect(document.querySelector("[data-slot=lens-list] [data-agent=scout][data-session='pricing comparison']")).toBeVisible();
		await expect(document.querySelector("[data-slot=lens-list] [data-agent=main]")).toBeNull();
		// Clicking a result keeps the inline search field visible with the term until explicitly closed.
		await userEvent.click(document.querySelector<HTMLElement>("[role=option][data-agent=books][data-session='vat 2026']")!);
		await expect(document.querySelector<HTMLInputElement>("[data-slot=sidebar-search]")!).toHaveValue("vat");
		// Clicking the close button clears the query and removes the inline search field.
		await userEvent.click(document.querySelector<HTMLButtonElement>("[data-slot=search-close]")!);
		await waitFor(() => expect(document.querySelector("[data-slot=search-header]")).toBeNull());
		await expect(store.searchQuery).toBe("");
		// Show both matches in the snapshot.
		await userEvent.click(trigger);
		await userEvent.type(await body.findByRole("textbox", { name: "Search conversations" }), "vat");
	},
};

/** At its minimum resizable width with multiple agents picked and a filter active, the picker's chevron and toolbar actions all remain visible without overlapping. */
export const SidebarAtMinWidth: Story = {
	...side,
	render: () => (
		<Side
			width={SIDE_MIN}
			view={{ scope: ["main", "scout", "books"], filters: ["pinned"] }}
			conversations={{
				main: [said("main", 2, { pinned: true })],
				scout: [said("main", 1, { pinned: true })],
				books: [said("main", 5, { pinned: true })],
			}}
		/>
	),
	play: async () => {
		const picker = await waitFor(() => document.querySelector<HTMLElement>("[data-slot=agent-picker]")!);
		const group = await waitFor(() => picker.querySelector<HTMLElement>("[data-slot=avatar-group]")!);
		const chevron = picker.querySelector<SVGElement>(":scope > svg:last-of-type")!;
		const toolbar = document.querySelector<HTMLElement>("[data-slot=lens-toolbar]")!;
		const viewMenu = toolbar.querySelector<HTMLElement>("[data-slot=view-menu]")!;
		const pickerRect = picker.getBoundingClientRect();
		const groupRect = group.getBoundingClientRect();
		const chevronRect = chevron.getBoundingClientRect();
		const toolbarRect = toolbar.getBoundingClientRect();
		const viewRect = viewMenu.getBoundingClientRect();
		await expect(chevronRect.width).toBeGreaterThan(0);
		await expect(chevronRect.left).toBeGreaterThanOrEqual(groupRect.right);
		await expect(chevronRect.right).toBeLessThanOrEqual(pickerRect.right);
		await expect(viewRect.right).toBeLessThanOrEqual(toolbarRect.right + 1);
	},
};

/** A conversation's row in the side bar while the conversations load. */
export const ConversationRowSkeleton: Story = {
	args: { local: true },
	play: async () => {},
	render: () => (
		<SidebarProvider className="min-h-0 w-64">
			<SidebarMenu>
				<ConversationRow skeleton />
			</SidebarMenu>
		</SidebarProvider>
	),
};

/** The shown agent's conversations in the side bar while they load. */
export const AgentConversationsSkeleton: Story = {
	args: { local: true },
	play: async () => {},
	render: () => (
		<SidebarProvider className="min-h-0 w-64">
			<AgentConversations skeleton />
		</SidebarProvider>
	),
};

const PAIRED_HOST = "paired:x8Qk2vJp1mZl3nRt5yWb7cDf9gHs0aEu4iOq6eTr2wA";

/** Reloading an already-paired client opens straight into the workspace shell (sidebar + conversation skeletons, footer showing "connecting to Studio Mac") rather than flashing Gate. */
export const PairedReloadWorkspaceShell: Story = {
	args: { local: false },
	parameters: { layout: "fullscreen" },
	beforeEach: () => {
		const { stateRead, stayInGate, opened, loadError, local, canPair, canAddHost, serviceHost, platform, connected, sidebar, lens, scope, agents, tabs, active, conversations, prefs: prevPrefs, service: prevService } = store;
		const prevBoot = store.boot;
		const prevPlatform = document.documentElement.dataset.platform;
		const prevTitle = document.title;
		const prefs = { ...store.prefs, hosts: [PAIRED_HOST], use: PAIRED_HOST, names: { [PAIRED_HOST]: "Studio Mac" } };
		const service = { status: "starting" as const, host: PAIRED_HOST };
		const appState = { state: service, connected: false, prefs, platform: "web", focused: true, updates: false, versions: { app: "0.23.0", electron: "none" }, local: false, canAddHost: true, canPair: true, serviceHost: "pine-main.drcmda.workers.dev" };
		disconnected.mockClear();
		window.pine.state = async () => appState;
		window.pine.disconnect = disconnected;
		store.boot = async () => {};
		Object.assign(store, { stateRead: true, stayInGate: false, opened: false, loadError: undefined, local: false, canPair: true, canAddHost: true, serviceHost: appState.serviceHost, platform: appState.platform, connected: false, sidebar: true, lens: "all" as const, scope: [], agents: [], tabs: [], active: undefined, conversations: new Map(), prefs, service });
		return () => {
			store.boot = prevBoot;
			delete (window.pine as Partial<typeof window.pine>).state;
			delete (window.pine as Partial<typeof window.pine>).disconnect;
			if (prevPlatform === undefined) delete document.documentElement.dataset.platform;
			else document.documentElement.dataset.platform = prevPlatform;
			document.title = prevTitle;
			Object.assign(store, { stateRead, stayInGate, opened, loadError, local, canPair, canAddHost, serviceHost, platform, connected, sidebar, lens, scope, agents, tabs, active, conversations, prefs: prevPrefs, service: prevService });
		};
	},
	render: () => (
		<div className="h-dvh w-full">
			<App />
		</div>
	),
	play: async ({ canvasElement, userEvent }) => {
		await expect(canvasElement.querySelector('[data-slot="gate-machines"]')).toBeNull();
		await expect(canvasElement.querySelector('[data-slot="gate-skeleton"]')).toBeNull();
		await expect(within(canvasElement).queryByText(/Pair this (browser|phone)/)).toBeNull();
		await waitFor(() => expect(canvasElement.querySelector('[data-slot="conversation-skeleton"]')).not.toBeNull());
		await expect(canvasElement.querySelector('[data-slot="agent-conversations-skeleton"]')).not.toBeNull();
		const statusBtn = await waitFor(() => {
			const el = canvasElement.querySelector<HTMLElement>('[data-slot="service-status"]');
			expect(el).not.toBeNull();
			return el!;
		});
		await expect(statusBtn).toHaveTextContent("connecting to Studio Mac");
		await userEvent.click(statusBtn);
		await waitFor(() => expect(within(document.body).getByRole("menuitem", { name: "Disconnect" })).toBeVisible());
		await userEvent.keyboard("{Escape}");
		await waitFor(() => expect(within(document.body).queryByRole("menuitem", { name: "Disconnect" })).toBeNull());
	},
};
