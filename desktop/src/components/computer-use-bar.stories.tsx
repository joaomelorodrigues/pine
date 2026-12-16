import type { Meta, StoryObj } from "@storybook/react-vite";
import { ComputerUseBarView } from "./computer-use-bar.tsx";

const meta = {
	component: ComputerUseBarView,
	decorators: [
		(Story) => (
			<div className="mx-auto w-[calc(100vw-2rem)] max-w-md overflow-hidden rounded-xl border bg-background">
				<div className="h-24 p-4 text-xs text-muted-foreground">Conversation above the computer-use bar</div>
				<Story />
			</div>
		),
	],
	args: {
		onStop: () => {},
		onToggleFloat: () => {},
	},
} satisfies Meta<typeof ComputerUseBarView>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Floating compact HUD active while steering Blender. */
export const FloatingCompact: Story = {
	args: {
		app: "Blender",
		floating: true,
		canFloat: true,
	},
};

/** Full window restored while computer-use continues. */
export const RestoredWindow: Story = {
	args: {
		app: "Safari",
		floating: false,
		canFloat: true,
	},
};

/** Web/mobile or non-floating environment with a long app name. */
export const WithoutFloatToggle: Story = {
	args: {
		app: "Visual Studio Code — Insiders",
		floating: false,
		canFloat: false,
	},
};
