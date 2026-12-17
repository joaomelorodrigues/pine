import type { Meta, StoryObj } from "@storybook/react-vite";
import { VoiceModelPrimerBar } from "./voice-model-primer.tsx";

const meta = {
	component: VoiceModelPrimerBar,
	decorators: [(Story) => <div className="mx-auto w-[calc(100vw-2rem)] max-w-3xl p-6"><Story /></div>],
	args: {
		onDownload: () => {},
		onCancel: () => {},
		onDismiss: () => {},
	},
} satisfies Meta<typeof VoiceModelPrimerBar>;
export default meta;

type Story = StoryObj<typeof meta>;

/** One-click contextual suggestion when Read Aloud starts on System TTS with no neural pack installed. */
export const Default: Story = {};

/** Live download progress while Supertonic 2 is fetched and verified in the background. */
export const Downloading: Story = {
	args: {
		downloading: true,
		progress: 0.42,
	},
};

/** Download failed (network or storage cap), allowing a direct retry or dismiss. */
export const Failed: Story = {
	args: {
		error: "Download failed (HTTP 503).",
	},
};
