import type { Meta, StoryObj } from "@storybook/react-vite";
import { WakeWordPrimerBar } from "./wake-word-primer.tsx";

const meta = {
	component: WakeWordPrimerBar,
	decorators: [(Story) => <div className="mx-auto w-[calc(100vw-2rem)] max-w-3xl p-6"><Story /></div>],
	args: {
		onEnable: () => {},
		onCancel: () => {},
		onDismiss: () => {},
	},
} satisfies Meta<typeof WakeWordPrimerBar>;
export default meta;

type Story = StoryObj<typeof meta>;

/** One-click contextual suggestion after using dictation while wake-word listening is off. */
export const Default: Story = {};

/** Brief state right after clicking Turn on while starting download or capture. */
export const Starting: Story = {
	args: {
		starting: true,
	},
};

/** Live download progress while the ~31 MB KWS model is fetched and verified in the background. */
export const Downloading: Story = {
	args: {
		downloading: true,
		progress: 0.42,
	},
};

/** Download or microphone error, allowing a direct retry or dismiss. */
export const Failed: Story = {
	args: {
		error: "Download failed (HTTP 503).",
	},
};
