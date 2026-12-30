import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { Tab } from "./model.ts";
import { TerminalSkeleton as Shape, TerminalView } from "./Terminal.tsx";

const SAMPLE_OUTPUT = [
	"\x1b[32m➜\x1b[0m  \x1b[36mworkspace\x1b[0m npm test",
	"Running 12 unit tests in workspace...",
	"PASS  src/layout.test.ts",
	"PASS  src/terminal.test.ts",
	"All checks passed in 0.42s.",
	"",
].join("\r\n");

const SECOND_OUTPUT = [
	"\x1b[32m➜\x1b[0m  \x1b[36mworkspace\x1b[0m npm run dev",
	"VITE v6.2.0  ready in 148 ms",
	"➜  Local:   http://localhost:5173/",
	"",
].join("\r\n");

// The terminal itself uses the main process's shell; TerminalView mocks termOpen with fixture output.
const meta = {
	component: Shape,
	parameters: { layout: "padded" },
	render: () => (
		<div className="flex h-64 w-full max-w-md flex-col">
			<Shape className="min-h-0 flex-1" />
		</div>
	),
} satisfies Meta<typeof Shape>;
export default meta;
type Story = StoryObj<typeof meta>;

/** While the shell starts: a few skeleton lines. */
export const TerminalSkeleton: Story = {
	play: async ({ canvasElement }) => {
		await expect(canvasElement.querySelectorAll("[data-slot=terminal-skeleton] [data-slot=skeleton]").length).toBeGreaterThan(0);
	},
};

function mockTerminalBridge() {
	const pine = window.pine as unknown as Record<string, unknown>;
	const prevOpen = pine.termOpen;
	const prevClose = pine.termClose;
	const prevList = pine.termList;
	pine.termOpen = async (id: string) => ({
		cwd: "/Users/me/.pine/agents/scout/workspace",
		kept: id.endsWith(":2") ? SECOND_OUTPUT : SAMPLE_OUTPUT,
		fresh: false,
	});
	pine.termClose = async () => {};
	pine.termList = async () => [];
	return () => {
		if (prevOpen === undefined) delete pine.termOpen;
		else pine.termOpen = prevOpen;
		if (prevClose === undefined) delete pine.termClose;
		else pine.termClose = prevClose;
		if (prevList === undefined) delete pine.termList;
		else pine.termList = prevList;
	};
}

/** Live terminal inside a code-panel frame: tab strip, sub-bar path and xterm output share one edge. */
export const TerminalPanel: Story = {
	beforeEach: mockTerminalBridge,
	render: () => {
		const tab = new Tab("chat", "scout", "terminal-story");
		return (
			<div className="flex h-72 w-full max-w-md flex-col overflow-hidden rounded-xl border bg-background text-sm">
				<TerminalView tab={tab} />
			</div>
		);
	},
	play: async ({ canvasElement }) => {
		const canvas = within(canvasElement);
		await expect(canvas.getByRole("tab", { name: "Terminal 1" })).toHaveAttribute("aria-selected", "true");
		await userEvent.click(canvas.getByRole("button", { name: "New terminal" }));
		await expect(canvas.getByRole("tab", { name: "Terminal 2" })).toHaveAttribute("aria-selected", "true");
		await userEvent.click(canvas.getByRole("button", { name: "Close terminal: Terminal 2" }));
		await expect(canvas.queryByRole("tab", { name: "Terminal 2" })).toBeNull();
		await expect(canvas.getByRole("tab", { name: "Terminal 1" })).toHaveAttribute("aria-selected", "true");
	},
};

/** Multiple terminal tabs open side by side, including a long shell title that truncates cleanly. */
export const TerminalTabs: Story = {
	beforeEach: mockTerminalBridge,
	render: () => {
		const tab = new Tab("chat", "scout", "terminal-tabs-story");
		tab.terminalTabs = [
			{ id: `${tab.key}:1`, num: 1, title: "npm test" },
			{ id: `${tab.key}:2`, num: 2, title: "vite dev server — localhost:5173" },
			{ id: `${tab.key}:3`, num: 3 },
		];
		tab.terminalActive = `${tab.key}:2`;
		tab.terminalNext = 4;
		return (
			<div className="flex h-72 w-full max-w-md flex-col overflow-hidden rounded-xl border bg-background text-sm">
				<TerminalView tab={tab} />
			</div>
		);
	},
};
