import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ManualHit } from "./api.ts";
import { Palette as Dialog } from "./Palette.tsx";
import { store } from "./model.ts";

const manual = new Map<string, ManualHit>([
	["branch", { id: "tui#commands/branch-worktree-w-name", chapter: "tui", section: "tui#commands", title: "/branch [--worktree\\|-w] [name]", where: "The terminal UI › Commands", line: "", row: true }],
	["add_source_type", { id: "sources#via-add-source-type", chapter: "sources", section: "sources#via-add-source-type", title: "Via add_source_type", where: "Event sources and subscriptions › Custom source types", line: "", row: false }],
]);

// No docs page: it would open every story's palette at once, one over the other.
const meta = {
	component: Dialog,
	tags: ["!autodocs"],
	parameters: { layout: "fullscreen" },
	beforeEach: () => {
		const { call } = window.pine;
		const { titled } = store;
		const tried = new Set<string>();
		window.pine.call = async (method, url, body) => {
			if (!url.startsWith("/manual/search?")) return call(method, url, body);
			const hit = manual.get(new URL(url, location.origin).searchParams.get("q") ?? "");
			if (hit && !tried.has(url)) {
				tried.add(url);
				return { ok: false, status: 503, data: { error: "Service unavailable" } };
			}
			return { ok: true, status: 200, data: hit ? [hit] : [] };
		};
		store.titled = true;
		return () => { window.pine.call = call; store.titled = titled; };
	},
} satisfies Meta<typeof Dialog>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Try “branch” with Settings matches or “add_source_type” without them. Both manual searches fail once. Choose Try again to see the result. */
export const Palette: Story = {};

/** Search for “station” to see a title, a matching message and its timestamp in one row. */
export const ConversationMatch: Story = {
	beforeEach: () => {
		const { agents, conversations, said } = store;
		const session = "Sort the station photos by date";
		const last = Date.now();
		store.agents = [{ id: "scout", main: true, description: "Archive maps", workspace: "/home/agents/scout", model: "mock", mode: "safe", thinking: "medium", delegates: [] }];
		store.conversations = new Map([["scout", [{ session, last, tasks: 1, open: false, pinned: false }]]]);
		store.said = [{ id: 1, agent: "scout", session, kind: "prompt", prompt: "Which station is closest to the archive?", status: "done", created: last, depth: 0, meta: {} }];
		return () => { Object.assign(store, { agents, conversations, said }); };
	},
};

/** While conversations load, an unmatched query shows placeholders instead of “No matches.” */
export const PaletteLoading: Story = {
	beforeEach: () => {
		store.titled = false;
	},
};
