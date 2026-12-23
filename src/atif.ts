import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** ATIF v1.6 types matching Harbor's strict Pydantic trajectory schema (`extra = "forbid"`). */
export interface AtifToolCall {
	tool_call_id: string;
	function_name: string;
	arguments: Record<string, unknown>;
}

export interface AtifObservationResult {
	source_call_id?: string;
	content?: string;
}

export interface AtifObservation {
	results: AtifObservationResult[];
}

export interface AtifMetrics {
	prompt_tokens?: number;
	completion_tokens?: number;
	cached_tokens?: number;
	cost_usd?: number;
}

export interface AtifStep {
	step_id: number;
	timestamp?: string;
	source: "system" | "user" | "agent";
	model_name?: string;
	reasoning_effort?: string;
	message: string;
	reasoning_content?: string;
	tool_calls?: AtifToolCall[];
	observation?: AtifObservation;
	metrics?: AtifMetrics;
}

export interface AtifFinalMetrics {
	total_prompt_tokens: number;
	total_completion_tokens: number;
	total_cached_tokens: number;
	total_cost_usd?: number;
	total_steps: number;
}

export interface AtifAgent {
	name: string;
	version: string;
	model_name?: string;
}

export interface AtifTrajectory {
	schema_version: "ATIF-v1.6";
	session_id: string;
	agent: AtifAgent;
	steps: AtifStep[];
	final_metrics: AtifFinalMetrics;
	extra?: Record<string, unknown>;
}

export interface AtifExportOptions {
	version: string;
	sessionId?: string;
	defaultModel?: string;
	reasoningEffort?: string;
	fallbackPrompt?: string;
}

function finiteInt(v: unknown): number | undefined {
	if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return undefined;
	return Math.round(v);
}

function finiteFloat(v: unknown): number | undefined {
	if (typeof v !== "number" || !Number.isFinite(v) || v < 0) return undefined;
	return v;
}

function isoTimestamp(raw: unknown): string | undefined {
	if (typeof raw === "string" && raw.trim()) {
		const ms = Date.parse(raw);
		if (Number.isFinite(ms)) return new Date(ms).toISOString();
	}
	if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
		return new Date(raw).toISOString();
	}
	return undefined;
}

function extractText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const b = block as Record<string, unknown>;
		if (b.type === "text" && typeof b.text === "string") parts.push(b.text);
		else if (b.type === "image") parts.push("[image]");
	}
	return parts.join("\n");
}

function extractThinking(content: unknown): string | undefined {
	if (!Array.isArray(content)) return undefined;
	const parts: string[] = [];
	for (const block of content) {
		if (!block || typeof block !== "object") continue;
		const b = block as Record<string, unknown>;
		if (b.type === "thinking" && typeof b.thinking === "string" && b.thinking.trim()) {
			parts.push(b.thinking);
		}
	}
	return parts.length ? parts.join("\n") : undefined;
}

function extractToolCalls(content: unknown): AtifToolCall[] {
	if (!Array.isArray(content)) return [];
	const calls: AtifToolCall[] = [];
	for (let i = 0; i < content.length; i++) {
		const block = content[i];
		if (!block || typeof block !== "object") continue;
		const b = block as Record<string, unknown>;
		if (b.type !== "toolCall") continue;
		const id = typeof b.id === "string" && b.id.trim() ? b.id : `call_${i + 1}`;
		const name = typeof b.name === "string" && b.name.trim() ? b.name : "unknown";
		const args = b.arguments && typeof b.arguments === "object" && !Array.isArray(b.arguments) ? (b.arguments as Record<string, unknown>) : {};
		calls.push({ tool_call_id: id, function_name: name, arguments: args });
	}
	return calls;
}

function extractUsage(usage: unknown): AtifMetrics | undefined {
	if (!usage || typeof usage !== "object") return undefined;
	const u = usage as Record<string, unknown>;
	const input = finiteInt(u.input) ?? 0;
	const cacheRead = finiteInt(u.cacheRead) ?? 0;
	const cacheWrite = finiteInt(u.cacheWrite) ?? 0;
	const output = finiteInt(u.output) ?? 0;
	const promptTokens = input + cacheRead + cacheWrite;
	const costObj = u.cost && typeof u.cost === "object" ? (u.cost as Record<string, unknown>) : undefined;
	const costUsd = finiteFloat(costObj?.total);
	if (promptTokens === 0 && output === 0 && cacheRead === 0 && costUsd === undefined) return undefined;
	const metrics: AtifMetrics = {
		prompt_tokens: promptTokens,
		completion_tokens: output,
		cached_tokens: cacheRead,
	};
	if (costUsd !== undefined && costUsd > 0) metrics.cost_usd = costUsd;
	return metrics;
}

/** Convert parsed pi session JSONL entries into a Harbor-valid ATIF-v1.6 trajectory. */
export function sessionEntriesToAtif(entries: unknown[], opts: AtifExportOptions): AtifTrajectory {
	let sessionId = opts.sessionId;
	let observedModel: string | undefined;
	const steps: AtifStep[] = [];
	const stepCallIds = new Map<AtifStep, Set<string>>();
	const effort = opts.reasoningEffort && opts.reasoningEffort !== "off" ? opts.reasoningEffort : undefined;

	let totalPrompt = 0;
	let totalCompletion = 0;
	let totalCached = 0;
	let totalCost = 0;

	for (const raw of entries) {
		if (!raw || typeof raw !== "object") continue;
		const entry = raw as Record<string, unknown>;
		if (entry.type === "session" && typeof entry.id === "string" && entry.id.trim() && !sessionId) {
			sessionId = entry.id.trim();
			continue;
		}
		if (entry.type !== "message" || !entry.message || typeof entry.message !== "object") continue;
		const msg = entry.message as Record<string, unknown>;
		const role = msg.role;
		const ts = isoTimestamp(entry.timestamp) ?? isoTimestamp(msg.timestamp);

		if (role === "user") {
			const text = extractText(msg.content);
			steps.push({
				step_id: steps.length + 1,
				...(ts ? { timestamp: ts } : {}),
				source: "user",
				message: text,
			});
			continue;
		}

		if (role === "assistant") {
			const msgModel = typeof msg.model === "string" && msg.model.trim() ? msg.model.trim() : undefined;
			if (msgModel && !observedModel) observedModel = msgModel;
			const model = msgModel ?? opts.defaultModel;
			const text = extractText(msg.content);
			const reasoning = extractThinking(msg.content);
			const toolCalls = extractToolCalls(msg.content);
			const metrics = extractUsage(msg.usage);
			if (metrics) {
				totalPrompt += metrics.prompt_tokens ?? 0;
				totalCompletion += metrics.completion_tokens ?? 0;
				totalCached += metrics.cached_tokens ?? 0;
				if (metrics.cost_usd) totalCost += metrics.cost_usd;
			}
			// Skip completely empty aborted/error stubs with no content, reasoning, or tool calls.
			if (!text.trim() && !reasoning && toolCalls.length === 0) continue;

			const step: AtifStep = {
				step_id: steps.length + 1,
				...(ts ? { timestamp: ts } : {}),
				source: "agent",
				...(model ? { model_name: model } : {}),
				...(effort ? { reasoning_effort: effort } : {}),
				message: text,
				...(reasoning ? { reasoning_content: reasoning } : {}),
				...(toolCalls.length ? { tool_calls: toolCalls } : {}),
				...(metrics ? { metrics } : {}),
			};
			steps.push(step);
			if (toolCalls.length) {
				stepCallIds.set(step, new Set(toolCalls.map((tc) => tc.tool_call_id)));
			}
			continue;
		}

		if (role === "toolResult") {
			const callId = typeof msg.toolCallId === "string" && msg.toolCallId.trim() ? msg.toolCallId.trim() : undefined;
			const content = extractText(msg.content);
			// Attach to the matching preceding agent step whose tool_calls contain callId.
			let target: AtifStep | undefined;
			if (callId) {
				for (let i = steps.length - 1; i >= 0; i--) {
					const candidate = steps[i];
					if (stepCallIds.get(candidate)?.has(callId)) {
						target = candidate;
						break;
					}
				}
			}
			if (target) {
				if (!target.observation) target.observation = { results: [] };
				target.observation.results.push({ source_call_id: callId, content });
			}
		}
	}

	if (steps.length === 0) {
		steps.push({
			step_id: 1,
			timestamp: new Date().toISOString(),
			source: "user",
			message: opts.fallbackPrompt ?? "",
		});
	}

	const finalMetrics: AtifFinalMetrics = {
		total_prompt_tokens: totalPrompt,
		total_completion_tokens: totalCompletion,
		total_cached_tokens: totalCached,
		total_steps: steps.length,
	};
	if (totalCost > 0) finalMetrics.total_cost_usd = Number(totalCost.toFixed(8));

	const agentModel = observedModel ?? opts.defaultModel;
	return {
		schema_version: "ATIF-v1.6",
		session_id: sessionId || crypto.randomUUID(),
		agent: {
			name: "pine",
			version: opts.version,
			...(agentModel ? { model_name: agentModel } : {}),
		},
		steps,
		final_metrics: finalMetrics,
		extra: { partial: false },
	};
}

/** Find the newest non-empty pi session JSONL file inside a conversation's session directory. */
export function latestSessionJsonl(sessionDir: string): string | undefined {
	try {
		const files = fs
			.readdirSync(sessionDir)
			.filter((f) => f.endsWith(".jsonl"))
			.map((name) => {
				const full = path.join(sessionDir, name);
				try {
					const st = fs.statSync(full);
					return st.size > 0 ? { full, name, mtime: st.mtimeMs } : undefined;
				} catch {
					return undefined;
				}
			})
			.filter((x): x is { full: string; name: string; mtime: number } => Boolean(x))
			.sort((a, b) => b.mtime - a.mtime || b.name.localeCompare(a.name));
		return files[0]?.full;
	} catch {
		return undefined;
	}
}

/** Parse a pi session JSONL file (tolerating an incomplete trailing line) and convert to ATIF-v1.6. */
export function sessionFileToAtif(filePath: string, opts: AtifExportOptions): AtifTrajectory {
	const entries: unknown[] = [];
	if (fs.existsSync(filePath)) {
		const raw = fs.readFileSync(filePath, "utf8");
		for (const line of raw.split("\n")) {
			const trimmed = line.trim();
			if (!trimmed) continue;
			try {
				entries.push(JSON.parse(trimmed));
			} catch {
				// Ignore truncated trailing lines if interrupted mid-write.
			}
		}
	}
	return sessionEntriesToAtif(entries, opts);
}

/** Atomically write an ATIF trajectory JSON file. */
export function writeAtifFile(outPath: string, trajectory: AtifTrajectory): void {
	const dir = path.dirname(outPath);
	fs.mkdirSync(dir, { recursive: true });
	const tmp = `${outPath}.tmp.${process.pid}.${Date.now()}`;
	fs.writeFileSync(tmp, `${JSON.stringify(trajectory, null, 2)}\n`, "utf8");
	fs.renameSync(tmp, outPath);
}
