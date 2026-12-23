import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, waitFor, within } from "storybook/test";
import { useEffect } from "react";
import { SidebarFooter, SidebarMenu, SidebarProvider, useSidebar } from "@/components/ui/sidebar";
import type { AgentInfo, Conversation } from "./api.ts";
import { App, Machines, Sidebar, TitleBar } from "./App.tsx";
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
		const { local, service, prefs, connected, agents, conversations, busy, folded, titled, said, openHosts, sidebar, editingAgent, searchQuery, searchOpen, searchFocusSeq, tabs, active, dock, focus, stateRead, stayInGate, loadError } = store;
		store.navHistory.clear();
		return () => {
			store.navHistory.clear();
			Object.assign(store, { local, service, prefs, connected, agents, conversations, busy, folded, titled, said, openHosts, sidebar, editingAgent, searchQuery, searchOpen, searchFocusSeq, tabs, active, dock, focus, stateRead, stayInGate, loadError });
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

// The side bar itself, with agents as the daemon would list them.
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

/** The side bar with its list of agents, each with its conversations. */
function Side({ conversations }: { conversations: Record<string, Conversation[]> }) {
	store.local = true;
	store.service = { status: "ready", mode: "started here", started: true, home: "~/.pine", version: "0.23.0" } as typeof store.service;
	store.connected = true;
	store.agents = AGENTS;
	// Every agent's conversations are loaded, and what was said: no skeleton here.
	store.conversations = new Map(AGENTS.map((a) => [a.id, conversations[a.id] ?? []]));
	store.titled = true;
	store.busy = new Map([["scout:manifest v3 perms", new Set([1])]]);
	store.folded = new Set();
	store.editingAgent = undefined;
	store.searchQuery = "";
	store.searchOpen = false;
	store.searchFocusSeq = 0;
	store.said = [];
	return (
		<SidebarProvider className="h-140 min-h-0 w-72 rounded-lg border bg-sidebar">
			<Opened />
			<Sidebar />
		</SidebarProvider>
	);
}

const side = { args: { local: true }, parameters: { layout: "centered" } } as const;

const MANY = {
	main: [said("main", 2), said("release notes", 5, { folder: "/home/me/dev/pine", repo: true }), said("lens switcher", 1, { folder: "/home/me/dev/pine", worktree: tree("lens-proto", "/home/me/dev/pine") }), said("the okapi invoice", 30, { pinned: true })],
	scout: [said("main", 1), said("manifest v3 perms", 28, { folder: "/home/me/dev/zen-ext", worktree: tree("mv3-perms", "/home/me/dev/zen-ext") }), said("tauri spike", 400, { folder: "/home/me/dev/pine", worktree: tree("tauri-spike", "/home/me/dev/pine") })],
	books: [said("main", 50), said("vat 2026", 3), said("receipts", 26), said("payroll", 8, { folder: "/home/me/Documents/finance" })],
};

/** Every agent on a line of its own, its conversations folded until they are asked for. */
export const AgentsList: Story = { ...side, render: () => <Side conversations={MANY} /> };

const PAIRED_HOST = "paired:x8Qk2vJp1mZl3nRt5yWb7cDf9gHs0aEu4iOq6eTr2wA";

/** Reloading an already-paired client opens straight into the workspace shell (sidebar + conversation skeletons, footer showing "connecting to Studio Mac") rather than flashing Gate. */
export const PairedReloadWorkspaceShell: Story = {
	args: { local: false },
	parameters: { layout: "fullscreen" },
	beforeEach: () => {
		const { stateRead, stayInGate, opened, loadError, local, canPair, canAddHost, serviceHost, platform, connected, sidebar, agents, tabs, active, conversations, prefs: prevPrefs, service: prevService } = store;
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
			Object.assign(store, { stateRead, stayInGate, opened, loadError, local, canPair, canAddHost, serviceHost, platform, connected, sidebar, agents, tabs, active, conversations, prefs: prevPrefs, service: prevService });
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
