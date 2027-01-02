import { createHash } from "node:crypto";

const MAX_HISTORY = 48;
const MAX_RESULT_SAMPLE = 4096;
const LONG_ARGS_MIN_CHARS = 120;

const EXACT_P1_NUDGE = 6;
const EXACT_P1_BLOCK = 10;
const EXACT_CYCLE_NUDGE = 4;
const EXACT_CYCLE_BLOCK = 7;
const NORM_P1_NUDGE = 8;
const NORM_P1_BLOCK = 14;
const NORM_CYCLE_NUDGE = 6;
const NORM_CYCLE_BLOCK = 10;
const MAX_CONSECUTIVE_BLOCKS = 3;
const MAX_TOTAL_BLOCKS = 6;

const HEX_ADDR_RE = /0x[0-9a-fA-F]{4,}/g;
const UUID_RE = /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g;
const ISO_TS_RE = /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g;
const CLOCK_TS_RE = /\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b/g;
const DURATION_RE = /\b\d+(?:\.\d+)?\s*(?:ms|µs|us|ns|s|sec|secs|seconds)\b/g;

interface StepRecord {
	tool: string;
	callKey: string;
	normCallKey: string;
	resultKey: string;
	volatileResultKey: string;
	normResultKey: string;
	longArgs: boolean;
}

export interface LoopBlockDecision {
	abort: boolean;
	reason: string;
}

function hash(s: string): string {
	return createHash("sha256").update(s).digest("hex").slice(0, 24);
}

/**
 * Strip volatile runtime tokens (memory addresses like `0x7f...`, UUIDs, timestamps,
 * elapsed durations) without erasing progress counters such as line numbers, pass counts,
 * or training metrics.
 */
function normalizeVolatile(s: string): string {
	return s
		.replace(UUID_RE, "<uuid>")
		.replace(ISO_TS_RE, "<ts>")
		.replace(CLOCK_TS_RE, "<ts>")
		.replace(HEX_ADDR_RE, "0x#")
		.replace(DURATION_RE, "<dur>");
}

function normalizeDigits(s: string): string {
	return s.replace(HEX_ADDR_RE, "0x#").replace(/\d+/g, "#");
}

function stableStringify(value: unknown, depth = 0): string {
	if (depth > 8) return '"[depth]"';
	if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
	if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v, depth + 1)).join(",")}]`;
	const keys = Object.keys(value as Record<string, unknown>).sort();
	return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k], depth + 1)}`).join(",")}}`;
}

function extractResultText(content: unknown): string {
	if (typeof content === "string") return content.slice(0, MAX_RESULT_SAMPLE);
	if (!Array.isArray(content)) return "";
	let out = "";
	for (const part of content) {
		if (part && typeof part === "object" && part.type === "text" && typeof part.text === "string") {
			out += part.text;
			if (out.length >= MAX_RESULT_SAMPLE) break;
		}
	}
	return out.slice(0, MAX_RESULT_SAMPLE);
}

function fingerprintCall(tool: string, input: unknown): { callKey: string; normCallKey: string; longArgs: boolean } {
	const argsJson = stableStringify(input ?? {});
	return {
		callKey: hash(`${tool}\0${argsJson}`),
		normCallKey: hash(`${tool}\0${normalizeDigits(argsJson)}`),
		longArgs: argsJson.length >= LONG_ARGS_MIN_CHARS,
	};
}

function fingerprintResult(isError: boolean, content: unknown): { resultKey: string; volatileResultKey: string; normResultKey: string } {
	const text = extractResultText(content);
	const prefix = isError ? "E\0" : "O\0";
	return {
		resultKey: hash(`${prefix}${text}`),
		volatileResultKey: hash(`${prefix}${normalizeVolatile(text)}`),
		normResultKey: hash(`${prefix}${normalizeDigits(text)}`),
	};
}

/**
 * Detects degenerate repeating tool-call loops within a single agent turn (identical single calls,
 * short exact cycles of length 2-4, and near-identical long commands/cycles that only increment
 * numbers) where both the calls and their results repeat without progress.
 */
export class ToolLoopGuard {
	private history: StepRecord[] = [];
	private blockedIds = new Set<string>();
	private consecutiveBlocks = 0;
	private totalBlocks = 0;

	reset(): void {
		this.history = [];
		this.blockedIds.clear();
		this.consecutiveBlocks = 0;
		this.totalBlocks = 0;
	}

	/** Trailing count of exact identical calls with identical (volatile-normalized) results. */
	private trailingExactP1(): number {
		const n = this.history.length;
		if (n === 0) return 0;
		const last = this.history[n - 1];
		let count = 1;
		for (let i = n - 2; i >= 0; i--) {
			const cur = this.history[i];
			if (cur.callKey === last.callKey && cur.volatileResultKey === last.volatileResultKey) count++;
			else break;
		}
		return count;
	}

	/** Trailing full-cycle count for exact repeating calls with volatile-normalized results of period 2..4. */
	private trailingExactCycle(): { period: number; cycles: number } | undefined {
		const n = this.history.length;
		for (let p = 2; p <= 4; p++) {
			if (n < p * 2) continue;
			let cycles = 1;
			while (n >= p * (cycles + 1)) {
				let match = true;
				for (let k = 0; k < p; k++) {
					const a = this.history[n - p + k];
					const b = this.history[n - p * (cycles + 1) + k];
					if (a.callKey !== b.callKey || a.volatileResultKey !== b.volatileResultKey) {
						match = false;
						break;
					}
				}
				if (!match) break;
				cycles++;
			}
			if (cycles >= 2) return { period: p, cycles };
		}
		return undefined;
	}

	/** Trailing count of digit-normalized identical long-argument calls with identical normalized results. */
	private trailingNormP1(): number {
		const n = this.history.length;
		if (n === 0) return 0;
		const last = this.history[n - 1];
		if (!last.longArgs) return 0;
		let count = 1;
		for (let i = n - 2; i >= 0; i--) {
			const cur = this.history[i];
			if (cur.longArgs && cur.tool === last.tool && cur.normCallKey === last.normCallKey && cur.normResultKey === last.normResultKey) count++;
			else break;
		}
		return count;
	}

	/** Trailing full-cycle count for digit-normalized repeating cycles of period 2..4 containing at least one long-argument call. */
	private trailingNormCycle(): { period: number; cycles: number } | undefined {
		const n = this.history.length;
		for (let p = 2; p <= 4; p++) {
			if (n < p * 2) continue;
			let hasLong = false;
			for (let k = 0; k < p; k++) {
				if (this.history[n - p + k].longArgs) {
					hasLong = true;
					break;
				}
			}
			if (!hasLong) continue;
			let cycles = 1;
			while (n >= p * (cycles + 1)) {
				let match = true;
				for (let k = 0; k < p; k++) {
					const a = this.history[n - p + k];
					const b = this.history[n - p * (cycles + 1) + k];
					if (a.tool !== b.tool || a.normCallKey !== b.normCallKey || a.normResultKey !== b.normResultKey) {
						match = false;
						break;
					}
				}
				if (!match) break;
				cycles++;
			}
			if (cycles >= 2) return { period: p, cycles };
		}
		return undefined;
	}

	/**
	 * Check whether an incoming tool call continues an already-stuck loop past the block threshold.
	 * Returns a block/abort decision, or undefined to let the call run.
	 */
	beforeCall(toolCallId: string | undefined, tool: string, input: unknown): LoopBlockDecision | undefined {
		const n = this.history.length;
		if (n === 0) {
			this.consecutiveBlocks = 0;
			return undefined;
		}
		const { callKey, normCallKey, longArgs } = fingerprintCall(tool, input);
		const last = this.history[n - 1];

		let loopReason: string | undefined;
		const exactP1 = this.trailingExactP1();
		if (exactP1 >= EXACT_P1_BLOCK && callKey === last.callKey) {
			loopReason = `Loop detected: you ran this exact ${tool} call ${exactP1} times in a row with the same result. Change your approach or give your final answer.`;
		} else {
			const cycle = this.trailingExactCycle();
			if (cycle && cycle.cycles >= EXACT_CYCLE_BLOCK && this.history.slice(n - cycle.period).some((s) => s.callKey === callKey)) {
				loopReason = `Loop detected: you repeated the same ${cycle.period}-step tool sequence ${cycle.cycles} times with identical results. Break the cycle, try a different approach, or give your final answer.`;
			} else if (longArgs) {
				const normP1 = this.trailingNormP1();
				if (normP1 >= NORM_P1_BLOCK && tool === last.tool && normCallKey === last.normCallKey) {
					loopReason = `Loop detected: you ran nearly the same ${tool} call ${normP1} times in a row with the same result. Change your approach or give your final answer.`;
				}
			}
			if (!loopReason) {
				const normCycle = this.trailingNormCycle();
				if (normCycle && normCycle.cycles >= NORM_CYCLE_BLOCK && this.history.slice(n - normCycle.period).some((s) => s.tool === tool && s.normCallKey === normCallKey)) {
					loopReason = `Loop detected: you repeated nearly the same ${normCycle.period}-step tool sequence ${normCycle.cycles} times with the same results. Break the cycle, try a different approach, or give your final answer.`;
				}
			}
		}

		if (!loopReason) {
			this.consecutiveBlocks = 0;
			return undefined;
		}
		if (toolCallId) this.blockedIds.add(toolCallId);
		this.consecutiveBlocks++;
		this.totalBlocks++;
		if (this.consecutiveBlocks >= MAX_CONSECUTIVE_BLOCKS || this.totalBlocks >= MAX_TOTAL_BLOCKS) {
			return {
				abort: true,
				reason: "Stopped: repeated the same tool-call loop despite warnings.",
			};
		}
		return { abort: false, reason: loopReason };
	}

	/**
	 * Record a completed tool execution and return a wake-up nudge to append to the tool result
	 * when the agent enters a repeating loop, or undefined otherwise.
	 */
	afterResult(toolCallId: string | undefined, tool: string, input: unknown, isError: boolean, content: unknown): string | undefined {
		if (toolCallId && this.blockedIds.delete(toolCallId)) return undefined;
		this.consecutiveBlocks = 0;
		const { callKey, normCallKey, longArgs } = fingerprintCall(tool, input);
		const { resultKey, volatileResultKey, normResultKey } = fingerprintResult(isError, content);
		this.history.push({ tool, callKey, normCallKey, resultKey, volatileResultKey, normResultKey, longArgs });
		if (this.history.length > MAX_HISTORY) this.history.splice(0, this.history.length - MAX_HISTORY);

		const exactP1 = this.trailingExactP1();
		if (exactP1 >= EXACT_P1_NUDGE) {
			return `[pine: you ran this exact ${tool} call ${exactP1} times in a row with the same result. Stop repeating it, try a different approach, or wrap up.]`;
		}
		const cycle = this.trailingExactCycle();
		if (cycle && cycle.cycles >= EXACT_CYCLE_NUDGE) {
			return `[pine: you repeated this same ${cycle.period}-step tool sequence ${cycle.cycles} times in a row with identical results. Break the cycle, try a different approach, or wrap up.]`;
		}
		const normP1 = this.trailingNormP1();
		if (normP1 >= NORM_P1_NUDGE) {
			return `[pine: you ran nearly the same ${tool} call ${normP1} times in a row with the same result. Stop repeating it, try a different approach, or wrap up.]`;
		}
		const normCycle = this.trailingNormCycle();
		if (normCycle && normCycle.cycles >= NORM_CYCLE_NUDGE) {
			return `[pine: you repeated nearly the same ${normCycle.period}-step tool sequence ${normCycle.cycles} times in a row with the same results. Break the cycle, try a different approach, or wrap up.]`;
		}
		return undefined;
	}
}
