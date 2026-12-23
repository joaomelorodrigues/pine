import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { withReaction, type Reaction } from "../../../src/reactions.ts";
import { ReactionMarks, ReactionTrigger } from "./reaction-bar.tsx";

function InteractiveBar({
	initial,
	selfBy,
	readOnly,
	align,
}: {
	initial: Reaction[];
	selfBy?: string;
	readOnly?: boolean;
	align?: "start" | "end";
}) {
	const [list, setList] = useState<Reaction[]>(initial);
	const mine = list.find((r) => r.task === 1 && r.part === "answer" && (selfBy ? r.by === selfBy : !r.by))?.emoji;
	const toggle = (emoji: string) => {
		const next = emoji === mine ? null : emoji;
		setList((prev) => withReaction(prev, 1, "answer", next, selfBy ? { by: selfBy, name: "Alice" } : undefined));
	};
	return (
		<div className="flex min-h-24 items-end gap-2 p-6">
			<ReactionMarks
				reactions={list}
				task={1}
				part="answer"
				selfBy={selfBy}
				hostLabel="Host"
				onToggle={readOnly ? undefined : toggle}
			/>
			{!readOnly ? <ReactionTrigger active={mine} onReact={toggle} align={align} /> : null}
		</div>
	);
}

const meta = {
	title: "Components/ReactionBar",
	component: InteractiveBar,
} satisfies Meta<typeof InteractiveBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {
	args: { initial: [] },
};

export const SingleOwnReaction: Story = {
	args: {
		initial: [{ task: 1, part: "answer", emoji: "👍" }],
	},
};

export const MultiParticipantRoom: Story = {
	args: {
		initial: [
			{ task: 1, part: "answer", emoji: "👍" },
			{ task: 1, part: "answer", emoji: "👍", by: "g1", name: "Alice" },
			{ task: 1, part: "answer", emoji: "🔥", by: "g2", name: "Bob" },
		],
	},
};

export const ReadOnlyViewer: Story = {
	args: {
		readOnly: true,
		selfBy: "g3",
		initial: [
			{ task: 1, part: "answer", emoji: "👍" },
			{ task: 1, part: "answer", emoji: "👍", by: "g1", name: "Alice" },
			{ task: 1, part: "answer", emoji: "🎉", by: "g2", name: "Bob" },
		],
	},
};
