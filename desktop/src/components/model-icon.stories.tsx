import type { Meta, StoryObj } from "@storybook/react-vite";
import { ChevronDownIcon, ShieldIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ModelIcon as Icon } from "./model-icon.tsx";

const meta = { title: "Components/ModelIcon", component: Icon, args: { model: "acp-antigravity-acp/gemini-4-neon" } } satisfies Meta<typeof Icon>;
export default meta;
type Story = StoryObj<typeof meta>;

export const ModelIcon: Story = {};

const SAMPLES: Array<{ label: string; model?: string; provider?: string; local?: boolean }> = [
	{ label: "anthropic/claude-opus-4-6", model: "anthropic/claude-opus-4-6" },
	{ label: "acp-antigravity-acp/gemini-4-neon", model: "acp-antigravity-acp/gemini-4-neon" },
	{ label: "acp-antigravity-acp/default", model: "acp-antigravity-acp/default" },
	{ label: "openai-codex/gpt-5.4", model: "openai-codex/gpt-5.4" },
	{ label: "openrouter/deepseek/deepseek-r1", model: "openrouter/deepseek/deepseek-r1" },
	{ label: "openrouter/qwen/qwen3-coder-480b", model: "openrouter/qwen/qwen3-coder-480b" },
	{ label: "openrouter/meta-llama/llama-3.3-70b", model: "openrouter/meta-llama/llama-3.3-70b" },
	{ label: "openrouter/meta/muse-glimmer-1.5", model: "openrouter/meta/muse-glimmer-1.5" },
	{ label: "openrouter/thinkingmachines/inkling-2-mini", model: "openrouter/thinkingmachines/inkling-2-mini" },
	{ label: "openrouter/xiaomi/mimo-v2.6-pro", model: "openrouter/xiaomi/mimo-v2.6-pro" },
	{ label: "openrouter/sakana/fugu-max", model: "openrouter/sakana/fugu-max" },
	{ label: "openrouter/reflection/beam-1.0", model: "openrouter/reflection/beam-1.0" },
	{ label: "openrouter/mistralai/devstral-medium", model: "openrouter/mistralai/devstral-medium" },
	{ label: "xai/grok-4", model: "xai/grok-4" },
	{ label: "moonshotai/kimi-k2", model: "moonshotai/kimi-k2" },
	{ label: "zai/glm-4.5", model: "zai/glm-4.5" },
	{ label: "minimax/minimax-m1", model: "minimax/minimax-m1" },
	{ label: "openrouter/cohere/command-a", model: "openrouter/cohere/command-a" },
	{ label: "nvidia/nemotron-ultra", model: "nvidia/nemotron-ultra" },
	{ label: "openrouter/auto", model: "openrouter/auto" },
	{ label: "github-copilot/default", model: "github-copilot/default" },
	{ label: "amazon-bedrock/amazon.nova-pro", model: "amazon-bedrock/amazon.nova-pro" },
	{ label: "google-vertex/default", model: "google-vertex/default" },
	{ label: "groq/default", model: "groq/default" },
	{ label: "cerebras/default", model: "cerebras/default" },
	{ label: "fireworks/default", model: "fireworks/default" },
	{ label: "together/default", model: "together/default" },
	{ label: "cloudflare-workers-ai/default", model: "cloudflare-workers-ai/default" },
	{ label: "huggingface/default", model: "huggingface/default" },
	{ label: "ollama/custom-assistant", model: "ollama/custom-assistant" },
	{ label: "lmstudio/default", model: "lmstudio/default" },
	{ label: "llamacpp/default", model: "llamacpp/default" },
	{ label: "vllm/default", model: "vllm/default" },
	{ label: "pinecone/default", model: "pinecone/default" },
	{ label: "custom/my-finetune (fallback)", model: "custom/my-finetune" },
	{ label: "studio (unknown local)", provider: "studio", local: true },
];

/** All resolved model, provider, local server, and fallback marks. */
export const Brands: Story = {
	render: () => (
		<div className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
			{SAMPLES.map((s) => (
				<span key={s.label} className="flex h-6 items-center gap-2">
					<Icon model={s.model} provider={s.provider} local={s.local} className="size-4" />
					<span className="truncate">{s.label}</span>
				</span>
			))}
		</div>
	),
};

const FOOTER_SAMPLES = [
	{ model: "qwen/qwen4-35b-a3b", label: "qwen4-35b-a3b", thinking: "medium" },
	{ model: "anthropic/claude-opus-5", label: "claude-opus-5", thinking: "high" },
	{ model: "moonshotai/kimi-k2", label: "kimi-k2", thinking: "medium" },
	{ model: "openai-codex/gpt-5.4", label: "gpt-5.4", thinking: "high" },
	{ model: "acp-antigravity-acp/gemini-4-neon", label: "gemini-4-neon", thinking: "medium" },
	{ model: "pinecone/default", label: "default", thinking: "medium" },
	{ model: "vercel/v0-1.5-md", label: "v0-1.5-md", thinking: "medium" },
	{ model: "custom/local-model", label: "local-model", thinking: "medium" },
] as const;

/** Footer-sized xs triggers beside a Lucide ShieldIcon peer to check optical sizing and vertical centering. */
export const FooterAlignment: Story = {
	render: () => (
		<div className="flex flex-col gap-1">
			{FOOTER_SAMPLES.map((s) => (
				<div key={s.model} className="flex h-6 items-center gap-1 text-muted-foreground">
					<Button variant="ghost" size="xs" className="text-muted-foreground hover:text-foreground">
						<Icon model={s.model} data-icon="inline-start" />
						<span className="font-medium text-foreground">{s.label}</span>
						<span className="text-muted-foreground">{s.thinking}</span>
						<ChevronDownIcon data-icon="inline-end" />
					</Button>
					<Button variant="ghost" size="xs" className="text-muted-foreground hover:text-foreground">
						<ShieldIcon data-icon="inline-start" />
						<span>Auto</span>
						<ChevronDownIcon data-icon="inline-end" />
					</Button>
				</div>
			))}
		</div>
	),
};
