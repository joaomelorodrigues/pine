import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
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

/** Live terminal inside a code-panel frame: sub-bar path and xterm output share one edge. */
export const TerminalPanel: Story = {
	beforeEach: () => {
		const pine = window.pine as unknown as Record<string, unknown>;
		const prevOpen = pine.termOpen;
		const prevClose = pine.termClose;
		pine.termOpen = async () => ({ cwd: "/Users/me/.pine/agents/scout/workspace", kept: SAMPLE_OUTPUT });
		pine.termClose = async () => {};
		return () => {
			if (prevOpen === undefined) delete pine.termOpen;
			else pine.termOpen = prevOpen;
			if (prevClose === undefined) delete pine.termClose;
			else pine.termClose = prevClose;
		};
	},
	render: () => {
		const tab = new Tab("chat", "scout", "terminal-story");
		return (
			<div className="flex h-72 w-full max-w-md flex-col overflow-hidden rounded-xl border bg-background text-sm">
				<TerminalView tab={tab} />
			</div>
		);
	},
};
