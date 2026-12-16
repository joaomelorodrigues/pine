import type { Meta, StoryObj } from "@storybook/react-vite";
import { PushPrimerBar } from "./push-primer.tsx";

const meta = {
	component: PushPrimerBar,
	decorators: [(Story) => <div className="mx-auto w-[calc(100vw-2rem)] max-w-3xl p-6"><Story /></div>],
	args: {
		onEnable: () => {},
		onDismiss: () => {},
	},
} satisfies Meta<typeof PushPrimerBar>;
export default meta;

type Story = StoryObj<typeof meta>;

/** Android contextual opt-in strip for E2E notifications and Live Updates. */
export const Android: Story = {
	args: {
		platform: "android",
	},
};

/** iOS contextual opt-in strip for E2E notifications and Live Activities. */
export const IOS: Story = {
	args: {
		platform: "ios",
	},
};

/** While awaiting the OS permission prompt and daemon registration. */
export const Enabling: Story = {
	args: {
		platform: "android",
		busy: true,
	},
};
