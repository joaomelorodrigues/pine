import type { Meta, StoryObj } from "@storybook/react-vite";
import { ModelNotice } from "./model-notice.tsx";

const meta = {
	component: ModelNotice,
	decorators: [(Story) => <div className="mx-auto w-[calc(100vw-2rem)] max-w-xl p-7"><Story /></div>],
	args: { agent: "main", problem: "No model yet.", onSetup: () => {} },
} satisfies Meta<typeof ModelNotice>;
export default meta;

type Story = StoryObj<typeof meta>;

/** A new home: nothing connected yet. */
export const NoModelYet: Story = {};

export const ModelSettings: Story = { args: { actionLabel: "Model settings…" } };

/** A model is set, but nobody is signed in to its provider. */
export const CannotAnswer: Story = {
	args: { agent: "books", model: "opencode/big-pickle", problem: "opencode/big-pickle needs a sign-in to opencode or a key for it, and there is none." },
};

const model = `local/${"northboundStationSurvey".repeat(4)}`;
export const LongModelName: Story = {
	args: { model, problem: `The provider has no model named ${model}.`, actionLabel: "Use default model" },
};

/** After a message that was not answered for it. */
export const AfterAMessage: Story = {
	args: { retry: true },
};

/** In Settings > Models, where the way there is not needed. */
export const InSettings: Story = {
	args: { agent: "books", model: "opencode/big-pickle", problem: "opencode/big-pickle needs a sign-in to opencode or a key for it, and there is none.", onSetup: undefined },
};

/** In Settings > Models when an agent has its own broken override while the default model works. */
export const OwnOverrideWithDefault: Story = {
	args: { agent: "main", model: "anthropic/claude-opus-5-5", problem: "anthropic/claude-opus-5-5 needs a sign-in to anthropic or a key for it, and there is none.", actionLabel: "Use default model" },
};
