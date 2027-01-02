import { convertToLlm, serializeConversation } from "@earendil-works/pi-coding-agent";

/**
 * Once a prior compaction summary grows past this size, rewrite and consolidate
 * instead of letting pi's default update prompt append indefinitely across
 * repeated compactions.
 */
export const COMPACTION_CONSOLIDATE_CHARS = 8_000;

/**
 * Hard ceiling on the body of a consolidated compaction summary (excluding
 * `<read-files>` / `<modified-files>` tags) so even an uncooperative model
 * cannot starve the context window on long sessions.
 */
export const COMPACTION_SUMMARY_MAX_CHARS = 16_000;

/**
 * Maximum verbatim size of the opening user request pinned inside compaction
 * summaries so subtle specification requirements never erode across compactions.
 */
export const COMPACTION_INITIAL_REQUEST_MAX_CHARS = 6_000;

const COMPACT_SYSTEM_PROMPT = `You are a context summarization assistant. Summarize the conversation into a concise, self-contained checkpoint following the exact structure requested.

Do NOT continue the conversation. Do NOT answer questions in the conversation. ONLY output the summary.`;

const INITIAL_COMPACT_INSTRUCTIONS = `Summarize the conversation above into a structured context checkpoint that another model will use to continue the work.

Use this EXACT format:

## Goal
[User's core goal and requirements]

## Constraints & Preferences
- [Key constraints, preferences, or requirements mentioned by user]

## Progress
### Done
- [x] [Completed edits, commits, and verified milestones]

### In Progress
- [ ] [Current active work]

### Blocked
- [Active blockers, or "None"]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Concrete next action to move forward]

## Critical Context
- [Exact file paths, function names, test commands, or errors needed to continue]

Keep each section concise. Preserve exact file paths, function names, and error messages.`;

const UPDATE_COMPACT_INSTRUCTIONS = `Update the existing structured summary with the new messages above.

RULES:
- PRESERVE all still-relevant facts, file paths, function names, and decisions from the previous summary.
- ADD new progress, edits, test results, and context from the new messages.
- UPDATE Progress (move completed work from In Progress to Done) and Next Steps.
- Keep the same sections: Goal, Constraints & Preferences, Progress (Done / In Progress / Blocked), Key Decisions, Next Steps, Critical Context.`;

const CONSOLIDATE_SYSTEM_PROMPT = `You are a context summarization assistant. Consolidate the previous summary and new conversation messages into a single concise, self-contained checkpoint following the exact structure requested.

Do NOT continue the conversation. Do NOT answer questions in the conversation. ONLY output the consolidated summary.`;

const CONSOLIDATE_INSTRUCTIONS = `Consolidate the previous summary and the new messages above into ONE tight, self-contained checkpoint summary for another model continuing this work.

RULES:
- REWRITE AND CONSOLIDATE: do not append "- New:" or duplicate bullets onto the previous summary.
- STAY CONCISE: target roughly 800-1500 words (well under 10,000 characters).
- PRUNE STALE DETAILS: merge overlapping findings, collapse repeated file reads and exploration notes into brief conclusions, and drop superseded hypotheses, dead ends, and verbose excerpts.
- KEEP ACTIONABLE STATE: preserve the original goal, requirements, concrete edits or commits already made, verified file paths/symbols still needed for remaining work, active blockers, and immediate next steps.
- If a file or subsystem has already been understood, record only the concise takeaway so remaining work moves straight to implementation instead of re-reading it.

Use this EXACT format:

## Goal
[User's core goal and requirements]

## Constraints & Preferences
- [Key constraints or preferences still in force]

## Progress
### Done
- [x] [Completed edits, commits, and verified milestones]

### In Progress
- [ ] [Current active work]

### Blocked
- [Active blockers, or "None"]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Concrete next action to move forward]

## Critical Context
- [Concise verified facts, paths, symbols, or errors still needed]`;

const FILE_TAG_RE = /\n*\s*<(?:read-files|modified-files)>[\s\S]*?<\/(?:read-files|modified-files)>\s*/g;
const ORIGINAL_REQUEST_TAG_RE = /\n*\s*<original-request>[\s\S]*?<\/original-request>\s*/g;
const PINE_NOTE_RE = /<pine-note>[\s\S]*?<\/pine-note>/g;
const TRIM_MARKER = "\n\n[... earlier summary details trimmed to preserve context window ...]\n\n";
const REQUEST_TRIM_MARKER = "\n\n[... middle of original request omitted ...]\n\n";

export interface CompactionPreparationLike {
	firstKeptEntryId: string;
	messagesToSummarize: any[];
	turnPrefixMessages: any[];
	tokensBefore: number;
	previousSummary?: string;
	fileOps?: {
		read: Iterable<string>;
		written: Iterable<string>;
		edited: Iterable<string>;
	};
}

/**
 * Whether an automatic `"overflow"` compaction was triggered solely by a provider-side
 * output-token cap (`stopReason === "length"` with `usage.output > 0`) while the prompt is
 * still well below the model's context window (pi's `isRecoverableLength`). Compacting there
 * wipes the warm KV cache and exact working state unnecessarily; letting Pine's continuation
 * recovery nudge the model preserves both.
 */
export function isNonOverflowLengthCompaction(
	reason: unknown,
	branchEntries: any[],
	contextWindow: number | undefined,
): boolean {
	if (reason !== "overflow" || !Array.isArray(branchEntries) || !(contextWindow && contextWindow > 0)) return false;
	let lastAssistant: any;
	for (let i = branchEntries.length - 1; i >= 0; i--) {
		const entry = branchEntries[i];
		if (entry?.type === "compaction") break;
		if (entry?.type === "message" && entry.message?.role === "assistant") {
			lastAssistant = entry.message;
			break;
		}
	}
	if (!lastAssistant || lastAssistant.stopReason !== "length") return false;
	const usage = lastAssistant.usage;
	const output = Number(usage?.output ?? 0);
	if (!(output > 0)) return false;
	const promptTokens = Number(usage?.input ?? 0) + Number(usage?.cacheRead ?? 0);
	return promptTokens < contextWindow * 0.75;
}

/** Whether a compaction should consolidate an already-large previous summary instead of appending to it. */
export function shouldConsolidateCompaction(preparation: Pick<CompactionPreparationLike, "previousSummary">): boolean {
	const prev = stripCompactionMeta(preparation.previousSummary ?? "");
	return prev.length >= COMPACTION_CONSOLIDATE_CHARS;
}

/** Strip trailing `<read-files>` / `<modified-files>` tags before re-summarizing so they are not duplicated. */
export function stripCompactionFileTags(summary: string): string {
	return summary.replace(FILE_TAG_RE, "").trim();
}

/** Strip Pine-managed `<original-request>` and file list tags before re-summarizing or measuring summary size. */
export function stripCompactionMeta(summary: string): string {
	return summary.replace(ORIGINAL_REQUEST_TAG_RE, "\n\n").replace(FILE_TAG_RE, "").trim();
}

function userMessageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((c: any) => c?.type === "text" && typeof c.text === "string")
		.map((c: any) => c.text)
		.join("\n");
}

function clampOriginalRequest(text: string, maxChars: number): string {
	const trimmed = text.trim();
	if (trimmed.length <= maxChars) return trimmed;
	const budget = maxChars - REQUEST_TRIM_MARKER.length;
	if (budget <= 0) return trimmed.slice(0, maxChars);
	const headBudget = Math.floor(budget * 0.75);
	const tailBudget = budget - headBudget;
	let head = trimmed.slice(0, headBudget);
	const headNl = head.lastIndexOf("\n");
	if (headNl > Math.floor(headBudget * 0.6)) head = head.slice(0, headNl);
	let tail = trimmed.slice(trimmed.length - tailBudget);
	const tailNl = tail.indexOf("\n");
	if (tailNl >= 0 && tailNl < Math.floor(tailBudget * 0.4)) tail = tail.slice(tailNl + 1);
	return `${head.trimEnd()}${REQUEST_TRIM_MARKER}${tail.trimStart()}`;
}

/**
 * Extract the opening user task/request from the branch when it has been compacted out
 * of the kept window, stripping synthetic `<instructions>` and `<pine-note>` wrappers.
 */
export function extractInitialRequest(
	branchEntries: any[],
	firstKeptEntryId?: string,
	maxChars = COMPACTION_INITIAL_REQUEST_MAX_CHARS,
): string | undefined {
	if (!Array.isArray(branchEntries) || branchEntries.length === 0) return undefined;
	const keptIdx = firstKeptEntryId ? branchEntries.findIndex((e) => e?.id === firstKeptEntryId) : -1;
	for (let i = 0; i < branchEntries.length; i++) {
		if (keptIdx >= 0 && i >= keptIdx) return undefined;
		const entry = branchEntries[i];
		if (entry?.type !== "message" || entry.message?.role !== "user") continue;
		const raw = userMessageText(entry.message.content).trim();
		if (!raw || raw.startsWith("<instructions>")) continue;
		const cleaned = raw.replace(PINE_NOTE_RE, "").trim();
		if (!cleaned) continue;
		return clampOriginalRequest(cleaned, maxChars);
	}
	return undefined;
}

/**
 * Prepend the verbatim opening request to a compaction summary while keeping the
 * combined body within `maxChars` when clamping is enabled.
 */
export function pinOriginalRequest(
	summary: string,
	initialRequest?: string,
	opts: { clamp?: boolean; maxChars?: number } = {},
): string {
	const body = stripCompactionMeta(summary);
	const maxChars = opts.maxChars ?? COMPACTION_SUMMARY_MAX_CHARS;
	const req = initialRequest?.trim();
	if (!req) return opts.clamp ? clampCompactionSummary(body, maxChars) : body;
	const tag = `<original-request>\n${req}\n</original-request>`;
	if (!opts.clamp) return body ? `${tag}\n\n${body}` : tag;
	const bodyBudget = Math.max(4_000, maxChars - tag.length - 2);
	const clampedBody = clampCompactionSummary(body, bodyBudget);
	return clampedBody ? `${tag}\n\n${clampedBody}` : tag;
}

/**
 * Clamp an oversized consolidated summary body while keeping the opening goal/constraints
 * and the trailing progress/next steps intact.
 */
export function clampCompactionSummary(summary: string, maxChars = COMPACTION_SUMMARY_MAX_CHARS): string {
	const trimmed = summary.trim();
	if (trimmed.length <= maxChars) return trimmed;
	const budget = maxChars - TRIM_MARKER.length;
	if (budget <= 0) return trimmed.slice(0, maxChars);
	const headBudget = Math.floor(budget * 0.35);
	const tailBudget = budget - headBudget;
	let head = trimmed.slice(0, headBudget);
	const headNl = head.lastIndexOf("\n");
	if (headNl > Math.floor(headBudget * 0.5)) head = head.slice(0, headNl);
	let tail = trimmed.slice(trimmed.length - tailBudget);
	const tailNl = tail.indexOf("\n");
	if (tailNl >= 0 && tailNl < Math.floor(tailBudget * 0.5)) tail = tail.slice(tailNl + 1);
	return `${head.trimEnd()}${TRIM_MARKER}${tail.trimStart()}`;
}

/**
 * Collect read-only and modified file lists from both the current preparation and the
 * latest compaction entry on the branch (including hook-generated compactions, which
 * pi's default `extractFileOperations` skips).
 */
export function collectCompactionFiles(
	preparation: Pick<CompactionPreparationLike, "fileOps">,
	branchEntries: any[],
): { readFiles: string[]; modifiedFiles: string[] } {
	const read = new Set<string>();
	const modified = new Set<string>();

	for (let i = branchEntries.length - 1; i >= 0; i--) {
		const entry = branchEntries[i];
		if (entry?.type !== "compaction") continue;
		const details = entry.details;
		if (details && typeof details === "object") {
			if (Array.isArray(details.readFiles)) {
				for (const f of details.readFiles) if (typeof f === "string" && f) read.add(f);
			}
			if (Array.isArray(details.modifiedFiles)) {
				for (const f of details.modifiedFiles) if (typeof f === "string" && f) modified.add(f);
			}
		}
		break;
	}

	if (preparation.fileOps) {
		for (const f of preparation.fileOps.read) if (f) read.add(f);
		for (const f of preparation.fileOps.edited) if (f) modified.add(f);
		for (const f of preparation.fileOps.written) if (f) modified.add(f);
	}

	const readFiles = [...read].filter((f) => !modified.has(f)).sort();
	const modifiedFiles = [...modified].sort();
	return { readFiles, modifiedFiles };
}

export function formatCompactionFiles(readFiles: string[], modifiedFiles: string[]): string {
	const sections: string[] = [];
	if (readFiles.length > 0) sections.push(`<read-files>\n${readFiles.join("\n")}\n</read-files>`);
	if (modifiedFiles.length > 0) sections.push(`<modified-files>\n${modifiedFiles.join("\n")}\n</modified-files>`);
	return sections.length > 0 ? `\n\n${sections.join("\n\n")}` : "";
}

/** Build the system and user prompt for consolidating a growing compaction summary. */
export function buildConsolidationPrompt(
	preparation: Pick<CompactionPreparationLike, "messagesToSummarize" | "turnPrefixMessages" | "previousSummary">,
	customInstructions?: string,
): { systemPrompt: string; userPrompt: string } {
	const allMessages = [...(preparation.messagesToSummarize ?? []), ...(preparation.turnPrefixMessages ?? [])];
	const conversationText = serializeConversation(convertToLlm(allMessages));
	const prev = stripCompactionMeta(preparation.previousSummary ?? "");
	let instructions = CONSOLIDATE_INSTRUCTIONS;
	if (customInstructions?.trim()) {
		instructions = `${instructions}\n\nAdditional focus: ${customInstructions.trim()}`;
	}
	const userPrompt = `<conversation>\n${conversationText}\n</conversation>\n\n<previous-summary>\n${prev}\n</previous-summary>\n\n${instructions}`;
	return { systemPrompt: CONSOLIDATE_SYSTEM_PROMPT, userPrompt };
}

/** Build the system and user prompt for initial or short-summary compaction so the opening request can be pinned verbatim. */
export function buildCompactionPrompt(
	preparation: Pick<CompactionPreparationLike, "messagesToSummarize" | "turnPrefixMessages" | "previousSummary">,
	customInstructions?: string,
): { systemPrompt: string; userPrompt: string } {
	const allMessages = [...(preparation.messagesToSummarize ?? []), ...(preparation.turnPrefixMessages ?? [])];
	const conversationText = serializeConversation(convertToLlm(allMessages));
	const prev = stripCompactionMeta(preparation.previousSummary ?? "");
	let instructions = prev ? UPDATE_COMPACT_INSTRUCTIONS : INITIAL_COMPACT_INSTRUCTIONS;
	if (customInstructions?.trim()) {
		instructions = `${instructions}\n\nAdditional focus: ${customInstructions.trim()}`;
	}
	const prevBlock = prev ? `<previous-summary>\n${prev}\n</previous-summary>\n\n` : "";
	const userPrompt = `<conversation>\n${conversationText}\n</conversation>\n\n${prevBlock}${instructions}`;
	return { systemPrompt: COMPACT_SYSTEM_PROMPT, userPrompt };
}
