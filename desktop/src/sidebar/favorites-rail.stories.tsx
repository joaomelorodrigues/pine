import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { AgentInfo } from "../api.ts";
import { store } from "../model.ts";
import type { SidebarFavorite } from "../../electron/window-layout.ts";
import { FavoritesRail } from "./favorites-rail.tsx";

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
			<div className="flex h-80 overflow-hidden rounded-lg border border-sidebar-border bg-sidebar pt-4 text-sm">
				<FavoritesRail {...args} />
				<div className="w-40 bg-sidebar" />
			</div>
		</SidebarProvider>
	),
} satisfies Meta<typeof FavoritesRail>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Adjacent tiles with both bottom-right working dots and top-right multi-failure (`×2`/`×3`) badges stay separated without overlapping, and failed badge text remains readable on active and inactive tiles. */
export const BadgesAndSpacing: Story = {
	play: async ({ canvasElement }) => {
		const tiles = [...canvasElement.querySelectorAll<HTMLElement>("[data-slot=favorite-tile]")];
		await expect(tiles).toHaveLength(4);
		const work0 = tiles[0].querySelector<HTMLElement>("[data-slot=tile-work]")!.getBoundingClientRect();
		const attn1 = tiles[1].querySelector<HTMLElement>("[data-slot=tile-attention]")!.getBoundingClientRect();
		const work1 = tiles[1].querySelector<HTMLElement>("[data-slot=tile-work]")!.getBoundingClientRect();
		const attn2 = tiles[2].querySelector<HTMLElement>("[data-slot=tile-attention]")!.getBoundingClientRect();
		// Account for 2px ring on each badge (4px total) so even the cutout rings stay separated.
		await expect(attn1.top - work0.bottom).toBeGreaterThanOrEqual(4);
		await expect(attn2.top - work1.bottom).toBeGreaterThanOrEqual(4);
	},
};
