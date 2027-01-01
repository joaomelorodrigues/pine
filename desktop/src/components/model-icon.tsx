import { createElement, type ReactNode, type SVGProps, useId } from "react";
import { CpuIcon, ServerIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { type BrandIconId, MODEL_GLYPHS, type ModelGlyph, type SvgNode } from "./model-icon-data.ts";

export type ModelIconId = BrandIconId | "cpu" | "server";

/**
 * Model family rules matched against the model id before falling back to the provider, so a model
 * served behind an aggregator (OpenRouter, Bedrock, Vertex, Fireworks) or local server (Ollama,
 * Pinecone, LM Studio) still displays its own lab mark.
 */
const MODEL_FAMILIES: ReadonlyArray<readonly [RegExp, BrandIconId]> = [
	[/claude/, "claude"],
	[/gemini/, "gemini"],
	[/gemma/, "gemma"],
	[/(?:^|[-_/.:])(?:gpt|chatgpt|codex|dall-e|whisper|openai|o[1345])(?:$|[-_/.:])/, "openai"],
	[/deepseek/, "deepseek"],
	[/(?:^|[-_/.:])(?:qwen|qwq|qvq)/, "qwen"],
	[/(?:^|[-_/.:])(?:meta(?:[-_.]models)?|meta-llama|llama|muse)(?:$|[-_/.:])/, "meta"],
	[/(?:^|[-_/.:])(?:thinkingmachines|inkling)(?:$|[-_/.:])/, "thinkingmachines"],
	[/(?:^|[-_/.:])(?:mistral|ministral|mixtral|devstral|codestral|magistral|pixtral|voxtral)/, "mistral"],
	[/(?:^|[-_/.:])grok(?:$|[-_/.:])/, "grok"],
	[/(?:^|[-_/.:])(?:kimi|moonshot|k[23](?:\.\d+)?)(?:$|[-_/.:])/, "kimi"],
	[/(?:^|[-_/.:])(?:chat)?glm|cogview|zhipu|z-ai/, "zhipu"],
	[/minimax|(?:^|[-_/.:])abab/, "minimax"],
	[/(?:^|[-_/.:])(?:xiaomi(?:mimo)?|mimo)(?:$|[-_/.:])/, "xiaomi"],
	[/(?:^|[-_/.:])(?:sakana|fugu)(?:$|[-_/.:])/, "sakana"],
	[/(?:^|[-_/.:])(?:reflection|beam[-_.]\d)/, "reflection"],
	[/(?:^|[-_/.:])(?:upstage|solar[-_.])/, "upstage"],
	[/(?:^|[-_/.:])(?:bytedance(?:[-_.]seed)?|doubao|seed[-_.]\d)/, "bytedance"],
	[/(?:^|[-_/.:])(?:baidu|ernie)(?:$|[-_/.:])/, "baidu"],
	[/(?:^|[-_/.:])reka(?:ai)?(?:$|[-_/.:])/, "reka"],
	[/(?:^|[-_/.:])intern(?:lm|vl)/, "internlm"],
	[/baichuan/, "baichuan"],
	[/sensenova|sensechat/, "sensenova"],
	[/(?:^|[-_/.:])(?:command|cohere|c4ai|aya)(?:$|[-_/.:])/, "cohere"],
	[/nemotron|nvidia/, "nvidia"],
	[/(?:^|[-_/.:])(?:sonar|perplexity)(?:$|[-_/.:])/, "perplexity"],
	[/(?:^|[-_/.:])(?:stepfun|step[-_.][1-9])/, "stepfun"],
	[/hunyuan|tencent|(?:^|[-_/.:])hy\d/, "hunyuan"],
	[/(?:^|[-_/.:])(?:ant-?ling|inclusionai|(?:ling|ring)[-_.]\d)/, "antgroup"],
	[/(?:^|[-_/.:])(?:phi[-_.]?[1-5]|mai-|microsoft)/, "microsoft"],
	[/(?:^|[-_/.:])(?:01-ai|yi[-_.])/, "yi"],
	[/(?:^|[-_/.:])(?:liquid(?:ai)?|lfm\d*)(?:$|[-_/.:])/, "liquid"],
	[/(?:^|[-_/.:])(?:jamba|ai21)(?:$|[-_/.:])/, "ai21"],
	[/(?:^|[-_/.:])(?:granite|ibm)(?:$|[-_/.:])/, "ibm"],
	[/(?:^|[-_/.:])(?:amazon|nova|titan)(?:$|[-_/.:])/, "bedrock"],
	[/(?:^|[-_/.:])fireworks(?:$|[-_/.:])/, "fireworks"],
	[/anthropic/, "claude"],
	[/(?:^|[-_/.:])google(?:$|[-_/.:])/, "google"],
	[/(?:^|[-_/.:])x-?ai(?:$|[-_/.:])/, "xai"],
];

/** Exact and prefix provider ids (pi built-ins, ACP harnesses, and detected local servers). */
function providerIconId(raw: string): ModelIconId | undefined {
	const id = raw.toLowerCase().replace(/^acp-/, "");
	if (!id) return undefined;
	if (id === "anthropic" || id === "claude-acp" || id === "claude") return "claude";
	if (id === "antigravity-acp" || id === "antigravity") return "antigravity";
	if (id === "gemini" || id === "google-ai-ultra") return "gemini";
	if (id === "google") return "google";
	if (id === "google-vertex" || id === "vertex") return "vertexai";
	if (id === "openai" || id === "openai-codex" || id === "codex-acp" || id === "codex") return "openai";
	if (id === "deepseek") return "deepseek";
	if (id === "xai") return "xai";
	if (id === "mistral") return "mistral";
	if (id === "meta") return "meta";
	if (id.startsWith("qwen")) return "qwen";
	if (id.startsWith("kimi") || id.startsWith("moonshot")) return "kimi";
	if (id === "zai" || id.startsWith("zai-") || id === "zhipu") return "zhipu";
	if (id === "minimax" || id.startsWith("minimax-")) return "minimax";
	if (id === "xiaomi" || id.startsWith("xiaomi-")) return "xiaomi";
	if (id === "thinkingmachines") return "thinkingmachines";
	if (id === "ant-ling" || id === "antgroup") return "antgroup";
	if (id === "amazon-bedrock" || id === "bedrock") return "bedrock";
	if (id === "azure" || id.startsWith("azure-")) return "azure";
	if (id === "github-copilot" || id === "copilot") return "githubcopilot";
	if (id === "openrouter") return "openrouter";
	if (id === "groq") return "groq";
	if (id === "cerebras") return "cerebras";
	if (id === "fireworks") return "fireworks";
	if (id === "together") return "together";
	if (id.startsWith("cloudflare")) return "cloudflare";
	if (id === "huggingface" || id === "hf") return "huggingface";
	if (id === "nvidia") return "nvidia";
	if (id === "cohere") return "cohere";
	if (id === "perplexity") return "perplexity";
	if (id === "vercel" || id.startsWith("vercel-")) return "vercel";
	if (id === "baseten") return "baseten";
	if (id === "opencode" || id === "opencode-go") return "opencode";
	if (id === "novita") return "novita";
	if (id === "sambanova") return "sambanova";
	if (id === "deepinfra") return "deepinfra";
	if (id === "replicate") return "replicate";
	if (id === "ollama") return "ollama";
	if (id === "lmstudio" || id === "lm-studio") return "lmstudio";
	if (id === "llamacpp" || id === "llama-cpp" || id === "llama.cpp" || id === "llama-server") return "llamacpp";
	if (id === "vllm") return "vllm";
	if (id === "pinecone" || id === "ping" || id === "pine") return "pinecone";
	if (id === "mlx" || id === "mlx-lm" || id === "apple") return "apple";
	if (id === "local" || id === "localhost") return "server";
	return undefined;
}

/** Resolve a `provider/model` ref (or bare model/provider id) to the icon to show for it. */
export function modelIconId(ref?: string, opts?: { provider?: string; local?: boolean }): ModelIconId {
	const text = ref?.trim().toLowerCase() ?? "";
	const slash = text.indexOf("/");
	const prov = (opts?.provider?.trim().toLowerCase() || (slash > 0 ? text.slice(0, slash) : ""));
	const modelPart = slash > 0 ? text.slice(slash + 1) : text;

	if (modelPart) {
		for (const [pattern, icon] of MODEL_FAMILIES) {
			if (pattern.test(modelPart)) return icon;
		}
	}
	if (prov) {
		const hit = providerIconId(prov);
		if (hit) return hit;
	}
	return opts?.local ? "server" : "cpu";
}

function renderNode(node: SvgNode, key: number, prefix?: string): ReactNode {
	const [tag, rawAttrs, children] = node;
	let attrs: Record<string, string | number> = rawAttrs;
	if (prefix) {
		let changed = false;
		const next: Record<string, string | number> = {};
		for (const [k, v] of Object.entries(rawAttrs)) {
			if (typeof v === "string") {
				if (k === "id" && v.startsWith("$")) {
					next[k] = `${prefix}${v.slice(1)}`;
					changed = true;
					continue;
				}
				if (v.includes("url(#$")) {
					next[k] = v.replaceAll("url(#$", `url(#${prefix}`);
					changed = true;
					continue;
				}
			}
			next[k] = v;
		}
		if (changed) attrs = next;
	}
	return createElement(
		tag,
		{ ...attrs, key },
		children ? children.map((c, i) => renderNode(c, i, prefix)) : undefined,
	);
}

export interface ModelIconProps extends Omit<SVGProps<SVGSVGElement>, "children" | "local"> {
	/** Full `provider/model` ref or bare model id. */
	model?: string;
	/** Explicit provider id (used for provider rows or when `model` has no `provider/` prefix). */
	provider?: string;
	/** Fall back to `ServerIcon` instead of `CpuIcon` for unrecognized local servers. */
	local?: boolean;
}

/**
 * Official brand mark for a model or provider, falling back to `CpuIcon` (or `ServerIcon` for
 * local servers). Renders a plain `<svg>` with no hardcoded dimensions so shadcn `Button`, `Badge`,
 * `CommandItem`, and `SelectItem` size it automatically via `[&_svg:not([class*='size-'])]`.
 */
export function ModelIcon({ model, provider, local, className, ...props }: ModelIconProps) {
	const uid = useId();
	const id = modelIconId(model, { provider, local });
	if (id === "cpu") return <CpuIcon data-slot="model-icon" data-model-icon="cpu" aria-hidden className={className} {...props} />;
	if (id === "server") return <ServerIcon data-slot="model-icon" data-model-icon="server" aria-hidden className={className} {...props} />;
	const glyph: ModelGlyph = MODEL_GLYPHS[id];
	const prefix = glyph.hasIds ? `mi-${uid.replace(/[^a-zA-Z0-9_-]/g, "")}-` : undefined;
	return (
		<svg
			data-slot="model-icon"
			data-model-icon={id}
			aria-hidden="true"
			viewBox={glyph.viewBox ?? "0 0 24 24"}
			fill={glyph.fill ?? "currentColor"}
			fillRule={glyph.fillRule}
			className={cn("shrink-0", className)}
			{...props}
		>
			{glyph.nodes.map((node, i) => renderNode(node, i, prefix))}
		</svg>
	);
}
