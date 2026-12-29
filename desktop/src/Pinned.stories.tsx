import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { PinnedList } from "./Pinned.tsx";

// The Pinned tab at the width of the panel: an answer, the owner's own message, an excerpt, and one whose chat is gone.
const meta = {
	component: PinnedList,
	parameters: { layout: "fullscreen" },
	decorators: [(Story) => <div className="flex h-150 max-w-130 flex-col border-r"><Story /></div>],
	args: { agent: "main", titleOf: () => "Release checklist", onOpen: fn(), onUnpin: fn(), pins: [] },
} satisfies Meta<typeof PinnedList>;
export default meta;

type Story = StoryObj<typeof meta>;

export const Messages: Story = {
	args: {
		pins: [
			{ id: "3-answer", task: 3, part: "answer", at: 1000, pinned: 3000, session: "release", text: "Run `npm test`, then **tag** the release.\n\n- [the notes](https://example.com)\n- the changelog" },
			{ id: "2-prompt", task: 2, part: "prompt", at: 900, pinned: 2000, session: "release", text: "What do we check before a release?" },
			{ id: "3-answer-ab", task: 3, part: "answer", excerpt: true, at: 1000, pinned: 1500, session: "release", text: "tag the release" },
			{ id: "1-answer", task: 1, part: "answer", at: 800, pinned: 1000, text: Array.from({ length: 14 }, (_, i) => `${i + 1}. A step of a long answer whose chat was deleted.`).join("\n") },
		],
	},
};

export const None: Story = {};
