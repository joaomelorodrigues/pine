import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SubscriptionPill } from "./subscription-pill.tsx";

const meta = {
	title: "Components/SubscriptionPill",
	component: SubscriptionPill,
	decorators: [(Story) => <TooltipProvider><Story /></TooltipProvider>],
} satisfies Meta<typeof SubscriptionPill>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Active: Story = {
	args: { agent: "pine_gh", count: 2, paused: false, onToggle: () => {} },
};

export const Paused: Story = {
	args: { agent: "inbox", count: 1, paused: true, onToggle: () => {} },
};

export const Disabled: Story = {
	args: { agent: "inbox", count: 1, paused: true, disabled: true, onToggle: () => {} },
};

export const SchedulesOnly: Story = {
	args: { agent: "models", schedules: 2, paused: false, onToggle: () => {} },
};

export const Interactive: Story = {
	args: { agent: "pine_gh", count: 2, paused: false, onToggle: () => {} },
	render: (args) => {
		const [paused, setPaused] = useState(args.paused);
		return (
			<div className="flex items-center gap-2 text-sm">
				<span className="font-semibold">{args.agent}</span>
				<SubscriptionPill {...args} paused={paused} onToggle={() => setPaused((p) => !p)} />
			</div>
		);
	},
};
