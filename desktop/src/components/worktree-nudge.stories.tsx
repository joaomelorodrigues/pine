import type { Meta, StoryObj } from "@storybook/react-vite";
import { WorktreeNudgeBar } from "./worktree-nudge.tsx";

const meta = {
	component: WorktreeNudgeBar,
	decorators: [(Story) => <div className="mx-auto w-[calc(100vw-2rem)] max-w-3xl p-6"><Story /></div>],
	args: {
		onAttach: () => {},
		onDismiss: () => {},
		onOpenFolderMenu: () => {},
	},
} satisfies Meta<typeof WorktreeNudgeBar>;
export default meta;

type Story = StoryObj<typeof meta>;

/** One orphan linked worktree detected, with an open PR. */
export const SingleWorktreeWithPr: Story = {
	args: {
		candidates: [
			{
				kind: "worktree",
				path: "/Users/dev/code/pine/.pine/worktrees/fix-pr-chip",
				repo: "/Users/dev/code/pine",
				label: "pine",
				branch: "pine/fix-pr-chip",
				pr: { number: 418, state: "open" },
				at: 1,
			},
		],
	},
};

/** Multiple orphan linked worktrees touched in the same conversation. */
export const MultipleWorktrees: Story = {
	args: {
		candidates: [
			{
				kind: "worktree",
				path: "/Users/dev/code/pine/.pine/worktrees/fix-pr-chip",
				repo: "/Users/dev/code/pine",
				label: "pine",
				branch: "pine/fix-pr-chip",
				pr: { number: 418, state: "open" },
				at: 2,
			},
			{
				kind: "worktree",
				path: "/Users/dev/code/pine/.pine/worktrees/docs-nudge",
				repo: "/Users/dev/code/pine",
				label: "pine",
				branch: "pine/docs-nudge",
				at: 1,
			},
		],
	},
};

export const LongBranches: Story = {
	args: {
		candidates: MultipleWorktrees.args!.candidates!.map((item, i) => ({
			...item,
			branch: `pine/${"northboundStationSurvey".repeat(4)}-${i}`,
		})),
	},
};

/** Main repository checkout edited directly without a linked worktree. */
export const MainRepoInfoOnly: Story = {
	args: {
		candidates: [
			{
				kind: "repo",
				path: "/Users/dev/code/pine",
				repo: "/Users/dev/code/pine",
				label: "pine",
				at: 1,
			},
		],
	},
};

/** Main repository nudge while a turn is running — Choose folder is disabled. */
export const MainRepoBusy: Story = {
	args: {
		...MainRepoInfoOnly.args,
		busy: true,
	},
};
