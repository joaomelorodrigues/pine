import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { SidebarHeader, SidebarProvider } from "@/components/ui/sidebar";
import type { AgentInfo } from "../api.ts";
import { store } from "../model.ts";
import type { SidebarFavorite } from "../../electron/window-layout.ts";
import { FAVORITES_RAIL_WIDTH, FavoritesRail } from "./favorites-rail.tsx";

const AGENTS: AgentInfo[] = [
	{ id: "main", main: true, description: "Primary assistant", workspace: "/home/agents/main", model: "claude-sonnet", mode: "auto", thinking: "medium", delegates: [] },
	{ id: "dev", main: false, color: "#d9534f", initials: "⚡", description: "Coding agent", workspace: "/home/agents/dev", model: "claude-sonnet", mode: "auto", thinking: "medium", delegates: [] },
	{ id: "md", main: false, color: "#e0805a", initials: "MD", description: "Docs agent", workspace: "/home/agents/md", model: "claude-sonnet", mode: "auto", thinking: "medium", delegates: [] },
	{ id: "scout", main: false, color: "#4a7fd9", description: "Research agent", workspace: "/home/agents/scout", model: "claude-sonnet", mode: "auto", thinking: "medium", delegates: [] },
];

const FAVORITES: SidebarFavorite[] = [
	{ id: "fav-main", kind: "agent", agent: "main" },
	{ id: "fav-dev", kind: "agent", agent: "dev" },
	{ id: "fav-md", kind: "agent", agent: "md" },
	{ id: "fav-scout", kind: "agent", agent: "scout" },
];

const meta = {
	title: "Sidebar/FavoritesRail",
	component: FavoritesRail,
	parameters: { layout: "centered" },
	beforeEach: () => {
		const { agents, favorites, scope, lens, busy, ended, conversations } = store;
		store.agents = AGENTS;
		store.favorites = FAVORITES;
		store.lens = "all";
		store.scope = ["dev"];
		store.busy = new Map([
			["main:s1", new Set([1])],
			["dev:s1", new Set([2])],
			["md:s1", new Set([3])],
		]);
		store.ended = new Map([
			["main:u1", "unread"],
			["dev:f1", "failed"],
			["dev:f2", "failed"],
			["md:f1", "failed"],
			["md:f2", "failed"],
			["md:f3", "failed"],
			["scout:u1", "unread"],
			["scout:u2", "unread"],
		]);
		store.conversations = new Map();
		return () => void Object.assign(store, { agents, favorites, scope, lens, busy, ended, conversations });
	},
	render: (args) => (
		<SidebarProvider className="min-h-0 w-auto">
			<div className="flex h-80 flex-col overflow-hidden rounded-lg border border-sidebar-border bg-sidebar text-sm">
				<div className="flex h-12 flex-none items-center gap-2 pl-4">
					<span className="size-3 rounded-full bg-destructive/75" />
					<span className="size-3 rounded-full bg-warn/75" />
					<span className="size-3 rounded-full bg-primary/75" />
				</div>
				<div className="flex min-h-0 flex-1">
					<div style={{ width: FAVORITES_RAIL_WIDTH }} className="flex min-h-0 flex-none overflow-x-clip">
						<FavoritesRail {...args} />
					</div>
					<div className="flex min-h-0 w-44 flex-col">
						<SidebarHeader className="pt-0">
							<div data-slot="mock-toolbar" className="h-8 rounded-lg border border-border bg-secondary/60" />
						</SidebarHeader>
					</div>
				</div>
			</div>
		</SidebarProvider>
	),
} satisfies Meta<typeof FavoritesRail>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Adjacent tiles with working dots and multi-failure (`×2`/`×3`) badges stay separated without overlapping, the first tile aligns flush with the 32px sidebar toolbar, and its top badge is unclipped. */
export const BadgesAndSpacing: Story = {
	play: async ({ canvasElement }) => {
		const tiles = [...canvasElement.querySelectorAll<HTMLElement>("[data-slot=favorite-tile]")];
		await expect(tiles).toHaveLength(4);
		const toolbar = canvasElement.querySelector<HTMLElement>("[data-slot=mock-toolbar]")!.getBoundingClientRect();
		const tile0 = tiles[0].querySelector<HTMLElement>("button")!.getBoundingClientRect();
		await expect(Math.abs(tile0.top - toolbar.top)).toBeLessThanOrEqual(0.5);
		await expect(Math.abs(tile0.bottom - toolbar.bottom)).toBeLessThanOrEqual(0.5);
		const work0 = tiles[0].querySelector<HTMLElement>("[data-slot=tile-work]")!.getBoundingClientRect();
		const attn1 = tiles[1].querySelector<HTMLElement>("[data-slot=tile-attention]")!.getBoundingClientRect();
		const work1 = tiles[1].querySelector<HTMLElement>("[data-slot=tile-work]")!.getBoundingClientRect();
		const attn2 = tiles[2].querySelector<HTMLElement>("[data-slot=tile-attention]")!.getBoundingClientRect();
		// Account for 2px ring on each badge (4px total) so even the cutout rings stay separated.
		await expect(attn1.top - work0.bottom).toBeGreaterThanOrEqual(4);
		await expect(attn2.top - work1.bottom).toBeGreaterThanOrEqual(4);
	},
};

/** First-run default rail: Quick ask sits at #1 above main, and clicking it opens the Quick Ask popup. */
export const DefaultWithQuickAsk: Story = {
	beforeEach: () => {
		const prev = store.favorites;
		const prevAsk = store.quickAsk;
		store.favorites = undefined;
		store.quickAsk = false;
		return () => {
			store.favorites = prev;
			store.quickAsk = prevAsk;
		};
	},
	play: async ({ canvasElement }) => {
		const tiles = [...canvasElement.querySelectorAll<HTMLElement>("[data-slot=favorite-tile]")];
		await expect(tiles).toHaveLength(2);
		await expect(tiles[0]).toHaveAttribute("data-favorite-kind", "ask");
		await expect(tiles[1]).toHaveAttribute("data-favorite-kind", "agent");
	},
};

/** Pinned app pages (Views, Events, Files, Settings, Manual) separated from agents by draggable dividers. */
export const PagesAndDividers: Story = {
	beforeEach: () => {
		const prev = store.favorites;
		const prevActive = store.active;
		store.favorites = [
			{ id: "fav-ask", kind: "ask" },
			{ id: "fav-main", kind: "agent", agent: "main" },
			{ id: "fav-div-1", kind: "divider" },
			{ id: "fav-view", kind: "tab", tab: "view" },
			{ id: "fav-events", kind: "tab", tab: "events" },
			{ id: "fav-files", kind: "tab", tab: "files" },
			{ id: "fav-div-2", kind: "divider" },
			{ id: "fav-settings", kind: "tab", tab: "settings" },
			{ id: "fav-manual", kind: "tab", tab: "manual" },
		];
		store.active = { kind: "settings" } as typeof store.active;
		return () => {
			store.favorites = prev;
			store.active = prevActive;
		};
	},
	play: async ({ canvasElement }) => {
		const tiles = [...canvasElement.querySelectorAll<HTMLElement>("[data-slot=favorite-tile]")];
		const dividers = [...canvasElement.querySelectorAll<HTMLElement>("[data-slot=favorite-divider]")];
		await expect(tiles).toHaveLength(7);
		await expect(dividers).toHaveLength(2);
		const settingsTile = canvasElement.querySelector<HTMLElement>("[data-favorite-tab=settings]");
		await expect(settingsTile).toHaveAttribute("data-active", "true");
	},
};
