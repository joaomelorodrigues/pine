import type { Meta, StoryObj } from "@storybook/react-vite";
import { useState } from "react";
import { fn } from "storybook/test";
import { ModelEffortPicker, type ModelEffortPickerProps } from "./model-effort-picker.tsx";

const MODELS = [
	"anthropic/claude-opus-4-6",
	"anthropic/claude-sonnet-4-6",
	"acp-antigravity-acp/default",
	"openai-codex/gpt-5.4",
	"openai-codex/gpt-5.4-mini",
];

const ALL_MODELS = [
	...MODELS,
	"openrouter/anthropic/claude-3.5-sonnet",
	"openrouter/google/gemini-2.5-pro",
	"openai/gpt-5",
];

const PROVIDERS = [
	{ id: "anthropic", signedIn: true, hidden: false },
	{ id: "openai-codex", signedIn: true, hidden: false },
	{ id: "openrouter", signedIn: true, hidden: true },
	{ id: "openai", signedIn: false, hidden: false },
];

function Held(args: ModelEffortPickerProps) {
	const [model, setModel] = useState<string | undefined>(args.model);
	const [thinking, setThinking] = useState<string>(args.thinking);
	const modelOverride = Boolean(model && args.defaultModel && model !== args.defaultModel);
	const thinkingOverride = Boolean(args.defaultThinking && thinking !== args.defaultThinking);
	return (
		<div className="flex h-112 max-h-[calc(100dvh-2rem)] w-120 max-w-[calc(100vw-2rem)] items-end justify-end">
			<ModelEffortPicker
				{...args}
				model={model}
				modelOverride={args.modelOverride ?? modelOverride}
				thinking={thinking}
				thinkingOverride={args.thinkingOverride ?? thinkingOverride}
				onPickModel={(next) => {
					args.onPickModel(next);
					setModel(next ?? args.defaultModel);
				}}
				onPickThinking={(next) => {
					args.onPickThinking(next);
					setThinking(next ?? args.defaultThinking ?? "medium");
				}}
			/>
		</div>
	);
}

const meta = {
	title: "Components/ModelEffortPicker",
	component: ModelEffortPicker,
	parameters: { layout: "centered" },
	args: {
		agent: "dev",
		model: "acp-antigravity-acp/default",
		defaultModel: "acp-antigravity-acp/default",
		thinking: "medium",
		defaultThinking: "medium",
		models: MODELS,
		pineDefault: "acp-antigravity-acp/default",
		onPickModel: fn(),
		onPickThinking: fn(),
		onMakeDefault: fn(),
		onConnectModel: fn(),
	},
	render: (args) => <Held {...args} />,
} satisfies Meta<typeof ModelEffortPicker>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Open: Story = {
	args: { open: true },
};

export const Overridden: Story = {
	args: {
		open: true,
		model: "anthropic/claude-opus-4-6",
		thinking: "xhigh",
	},
};

export const MakeDefault: Story = {
	args: {
		open: true,
		model: "anthropic/claude-opus-4-6",
		pineDefault: "acp-antigravity-acp/default",
	},
};

export const LongNames: Story = {
	args: {
		open: true,
		models: [...MODELS, ...Array.from({ length: 16 }, (_, i) => `local/${"station-survey-".repeat(4)}${i}`)],
		allModels: ALL_MODELS,
		providers: PROVIDERS,
		thinking: "high",
	},
};

export const Empty: Story = {
	args: {
		open: true,
		model: undefined,
		defaultModel: undefined,
		models: [],
	},
};

export const FlaggedHidden: Story = {
	args: {
		open: true,
		model: "openrouter/anthropic/claude-3.5-sonnet",
		defaultModel: "openrouter/anthropic/claude-3.5-sonnet",
		modelProblem: "openrouter/anthropic/claude-3.5-sonnet belongs to openrouter, which is hidden. Unhide openrouter in Settings > Models or choose another model.",
		allModels: ALL_MODELS,
		providers: PROVIDERS,
		onManageProvider: fn(),
	},
};

export const BrowseAllProviders: Story = {
	args: {
		open: true,
		allModels: ALL_MODELS,
		providers: PROVIDERS,
		onManageProvider: fn(),
	},
};
