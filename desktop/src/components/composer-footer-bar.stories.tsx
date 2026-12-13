import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { expect, fn } from "storybook/test";
import { type DraftLoop, store, Tab } from "../model.ts";
import { ComposerFooterBar, DraftLoopStripView } from "./composer-footer-bar.tsx";

const meta = {
	title: "Components/DraftLoopStrip",
	component: DraftLoopStripView,
	decorators: [(Story) => <div className="w-[42rem] max-w-[calc(100vw-2rem)] p-6"><Story /></div>],
	args: {
		loop: "goal" as DraftLoop,
		agent: "dev",
		onLoop: fn(),
		onDismiss: fn(),
	},
} satisfies Meta<typeof DraftLoopStripView>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Goal draft strip above the composer. */
export const Goal: Story = { args: { loop: "goal" } };

/** Swarm draft strip above the composer. */
export const Swarm: Story = { args: { loop: "swarm" } };

/** Board task draft strip above the composer. */
export const BoardTask: Story = { args: { loop: "board-task" } };

/** Interactive toggle between Goal, Swarm, and Board task, plus dismiss back to plain conversation. */
export const Interactive: Story = {
	render: (args) => {
		const [loop, setLoop] = useState<DraftLoop | undefined>(args.loop);
		if (!loop) return <div className="text-sm text-muted-foreground">Reverted to plain conversation.</div>;
		return (
			<DraftLoopStripView
				loop={loop}
				agent={args.agent}
				onLoop={(next) => (args.onLoop(next), setLoop(next))}
				onDismiss={() => (args.onDismiss(), setLoop(undefined))}
			/>
		);
	},
	play: async ({ canvas, userEvent, args }) => {
		await userEvent.click(canvas.getByRole("button", { name: "Swarm" }));
		await expect(args.onLoop).toHaveBeenCalledWith("swarm");
		await userEvent.click(canvas.getByRole("button", { name: "Board task" }));
		await expect(args.onLoop).toHaveBeenCalledWith("board-task");
		await userEvent.click(canvas.getByRole("button", { name: "Revert to plain conversation" }));
		await expect(args.onDismiss).toHaveBeenCalled();
	},
};

const FOOTER_WIDTHS = [240, 280, 320, 384, 448, 512, 576, 672, 766] as const;

/** Footer bar across container widths with long folder, worktree branch, model, and mode labels. */
export const FooterResponsive: Story = {
	render: () => {
		store.agents = [{ id: "dev", description: "Coding", model: "anthropic/claude-opus-5", mode: "auto", thinking: "high", main: false, workspace: "/tmp/dev", delegates: [] }];
		const tab = new Tab("chat", "dev", "story-footer-responsive");
		tab.folder = "/Users/dev/dev/_test/pine/.pine/worktrees/smxdwybbj";
		tab.repo = true;
		tab.worktree = { branch: "pine/smxdwybbj", base: "next", path: tab.folder, repo: "/Users/dev/dev/_test/pine" };
		return (
			<div className="flex flex-col gap-4">
				{FOOTER_WIDTHS.map((w) => (
					<div key={w} style={{ width: w }} className="flex flex-col gap-1 border-b border-dashed border-border pb-2">
						<span className="font-mono text-xs text-muted-foreground">{w}px</span>
						<ComposerFooterBar tab={tab} />
					</div>
				))}
			</div>
		);
	},
};

/** Active worktree footer bar with Folder (copy path, reveal, terminal) and Checkout (copy branch, copy repo path, worktree actions) menus. */
export const ActiveWorktreeMenus: Story = {
	render: () => {
		store.agents = [{ id: "dev", description: "Coding", model: "anthropic/claude-opus-5", mode: "auto", thinking: "high", main: false, workspace: "/tmp/dev", delegates: [] }];
		const tab = new Tab("chat", "dev", "story-footer-menus");
		tab.folder = "/Users/owner/code/pmndre/pine/.pine/worktrees/smxaiy8xb";
		tab.repo = true;
		tab.worktree = { branch: "pine/smxaiy8xb", base: "next", path: tab.folder, repo: "/Users/owner/code/pmndre/pine" };
		return (
			<div className="flex min-h-72 items-end">
				<ComposerFooterBar tab={tab} />
			</div>
		);
	},
};

export const BoardTaskFooter: Story = {
	render: () => {
		const tab = new Tab("chat", "station-survey", "story-board-task");
		tab.draftSetup = { loop: "board-task", branches: [], worktree: false };
		return <div className="w-72 max-w-full"><ComposerFooterBar tab={tab} /></div>;
	},
};

/** Draft loop strip at narrow and wide widths. */
export const LoopResponsive: Story = {
	render: (args) => (
		<div className="flex flex-col gap-4">
			{[280, 384, 512, 672].map((w) => (
				<div key={w} style={{ width: w }} className="flex flex-col gap-1">
					<span className="font-mono text-xs text-muted-foreground">{w}px</span>
					<DraftLoopStripView {...args} />
				</div>
			))}
		</div>
	),
};
