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
		onTogglePreview: () => {},
	},
} satisfies Meta<typeof ComputerUseBarView>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Background single-app steering without floating the Pine window. */
export const BackgroundApp: Story = {
	args: {
		app: "Notes",
		mode: "background",
		previewHidden: false,
		canFloat: false,
	},
};

/** Background steering with the inline preview hidden. */
export const BackgroundPreviewHidden: Story = {
	args: {
		app: "Notes",
		mode: "background",
		previewHidden: true,
		canFloat: false,
	},
};

/** Floating compact HUD active while steering Blender on screen. */
export const FloatingCompact: Story = {
	args: {
		app: "Blender",
		mode: "foreground",
		floating: true,
		canFloat: true,
	},
};

/** Full window restored while foreground computer-use continues. */
export const RestoredWindow: Story = {
	args: {
		app: "Safari",
		mode: "foreground",
		floating: false,
		canFloat: true,
	},
};

/** Web/mobile or non-floating environment with a long app name. */
export const WithoutFloatToggle: Story = {
	args: {
		app: "Visual Studio Code — Insiders",
		mode: "foreground",
		floating: false,
		canFloat: false,
	},
};
