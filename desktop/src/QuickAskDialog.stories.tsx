import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import type { AgentInfo } from "./api.ts";
import { store } from "./model.ts";
import { QuickAskDialog } from "./QuickAskDialog.tsx";

const AGENTS: AgentInfo[] = [
	{ id: "main", main: true, description: "Primary assistant", workspace: "/home/agents/main", model: "claude-sonnet", mode: "auto", thinking: "medium", delegates: [] },
	{ id: "dev", main: false, color: "#d9534f", initials: "⚡", description: "Coding agent", workspace: "/home/agents/dev", model: "claude-sonnet", mode: "auto", thinking: "medium", delegates: [] },
];

const meta = {
	title: "Overlays/QuickAskDialog",
	component: QuickAskDialog,
	parameters: { layout: "fullscreen" },
	beforeEach: () => {
		const { agents, quickAsk } = store;
		store.agents = AGENTS;
		store.quickAsk = true;
		return () => void Object.assign(store, { agents, quickAsk });
	},
} satisfies Meta<typeof QuickAskDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Opens focused and ready to type; pressing Enter submits the question immediately. */
export const ReadyToAsk: Story = {
	args: {
		onSubmit: fn(() => true),
	},
	play: async ({ args }) => {
		const body = within(document.body);
		const input = await body.findByPlaceholderText("Ask main a question…");
		await expect(input).toHaveFocus();
		await userEvent.type(input, "What is the git flag to amend without editing?");
		await userEvent.keyboard("{Enter}");
		await expect(args.onSubmit).toHaveBeenCalledWith("What is the git flag to amend without editing?");
	},
};

/** Shift+Enter inserts a newline without submitting. */
export const MultilineDraft: Story = {
	args: {
		onSubmit: fn(() => true),
	},
	play: async ({ args }) => {
		const body = within(document.body);
		const input = await body.findByPlaceholderText("Ask main a question…");
		await userEvent.type(input, "Line one{Shift>}{Enter}{/Shift}Line two");
		await expect(input).toHaveValue("Line one\nLine two");
		await expect(args.onSubmit).not.toHaveBeenCalled();
	},
};
