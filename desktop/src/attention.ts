import type { Approval, KeptQuestion } from "./api.ts";

export type AttentionFilter = "all" | "perm" | "token" | "question";
export type AttentionKind = "perm" | "token" | "choice" | "question" | "failed" | "done";

export interface AttentionProvenance {
	agent: string;
	/** Agent id used for avatar/color lookup (for event-source approvals, falls back to `of`). */
	avatarAgent: string;
	folder?: string;
	folderLabel?: string;
	branch?: string;
	session?: string;
	sessionTitle?: string;
}

export interface AttentionItem extends AttentionProvenance {
	/** Stable identifier (`a:<approvalId>` or `q:<agent>:<session>:<task>`). */
	key: string;
	kind: AttentionKind;
	/** Plain yes/no permission eligible for bulk allow/deny. */
	bulkable: boolean;
	/** Flagged (`critical` or `tainted`): held out of default bulk selection so it cannot be rubber-stamped. */
	guarded: boolean;
	/** Arrival / creation timestamp (ms) for deterministic ordering. */
	created: number;
	/** Concise preview text for `done` and `failed` conversation notifications. */
	body?: string;
	/** Present for `perm`, `token`, and `choice`. */
	req?: Approval;
	/** Present for `question` (all open questions from one turn, in call order). */
	turn?: { agent: string; session: string; task: number; questions: KeptQuestion[] };
}

export interface AttentionGroup {
	agent: string;
	avatarAgent: string;
	items: AttentionItem[];
	/** Highest-priority (then newest) notification displayed on top of the stack. */
	lead: AttentionItem;
	urgentCount: number;
	readyCount: number;
	dismissibleKeys: string[];
}

export interface AttentionAgentSummary {
	agent: string;
	avatarAgent: string;
	count: number;
	permCount: number;
	tokenCount: number;
	questionCount: number;
	folders: string[];
	/** Oldest waiting item for this agent, used for hover preview and quick jump. */
	sample: AttentionItem;
}

export interface AttentionSummary {
	total: number;
	permCount: number;
	tokenCount: number;
	questionCount: number;
	failedCount: number;
	doneCount: number;
	/** Urgent notifications requiring attention (`perm`, `token`, `choice`, `question`, `failed`). */
	urgentCount: number;
	/** Non-blocking finished notifications (`done`). */
	readyCount: number;
	/** Approval ids of plain, unguarded yes/no permissions (safe for Select All / bulk Allow). */
	safePermIds: string[];
	/** Approval ids of flagged (`critical` / `tainted`) permissions held out of Select All. */
	guardedPermIds: string[];
	/** Approval ids of all plain yes/no permissions in item order. */
	allPermIds: string[];
	/** Keys of dismissible notifications (`done` and `failed`). */
	dismissibleKeys: string[];
	/** Waiting counts and provenance grouped by agent (first-seen order) for the trigger hover overview. */
	byAgent: AttentionAgentSummary[];
}

/** Whether a notification kind represents an urgent/blocking item vs a non-blocking `done` run. */
export function isUrgentKind(kind: AttentionKind): boolean {
	return kind !== "done";
}

/** Whether a notification can be cleared without an approval/question decision (`done` or `failed`). */
export function isDismissibleKind(kind: AttentionKind): boolean {
	return kind === "done" || kind === "failed";
}

/** Sorting weight: approvals/tokens/choices first, then questions, then failures, then ready runs. */
export function attentionPriority(kind: AttentionKind): number {
	switch (kind) {
		case "perm":
		case "token":
		case "choice":
			return 4;
		case "question":
			return 3;
		case "failed":
			return 2;
		case "done":
			return 1;
	}
}

/** Orders notifications by urgency first, then newest first, with a deterministic key tie-breaker. */
export function sortAttentionItems(items: readonly AttentionItem[]): AttentionItem[] {
	return [...items].sort((a, b) => {
		const diff = attentionPriority(b.kind) - attentionPriority(a.kind);
		if (diff !== 0) return diff;
		if (b.created !== a.created) return b.created - a.created;
		return a.key.localeCompare(b.key);
	});
}

/**
 * Groups notifications by agent (`avatarAgent`) like macOS notification stacks:
 * items inside each stack and stacks themselves follow urgency-first, newest-first ordering.
 */
export function groupAttentionByAgent(items: readonly AttentionItem[]): AttentionGroup[] {
	const sorted = sortAttentionItems(items);
	const byAgent = new Map<string, AttentionGroup>();
	for (const item of sorted) {
		const id = item.avatarAgent || item.agent;
		let group = byAgent.get(id);
		if (!group) {
			group = {
				agent: item.agent,
				avatarAgent: id,
				items: [],
				lead: item,
				urgentCount: 0,
				readyCount: 0,
				dismissibleKeys: [],
			};
			byAgent.set(id, group);
		}
		group.items.push(item);
		if (isUrgentKind(item.kind)) group.urgentCount++;
		else group.readyCount++;
		if (isDismissibleKind(item.kind)) group.dismissibleKeys.push(item.key);
	}
	return [...byAgent.values()];
}

/**
 * Picks the next waiting notification to jump to (`⌥⌘N` / Next waiting pill):
 * urgency first, newest first; cycles cleanly across waiting conversations when already viewing one.
 */
export function nextWaitingItem(
	items: readonly AttentionItem[],
	current?: { agent: string; session?: string },
): AttentionItem | undefined {
	const sorted = sortAttentionItems(items);
	if (!sorted.length) return undefined;
	if (!current) return sorted[0];
	const sameConv = (it: AttentionItem) =>
		it.avatarAgent === current.agent &&
		Boolean(current.session && it.session && it.session === current.session);
	const currentIdx = sorted.findIndex(sameConv);
	if (currentIdx < 0) return sorted[0];
	for (let offset = 1; offset < sorted.length; offset++) {
		const candidate = sorted[(currentIdx + offset) % sorted.length];
		if (!sameConv(candidate)) return candidate;
	}
	return sorted[0];
}

/** Whether an approval is a plain yes/no permission (no secret inputs and no sign-in choices). */
export function isYesNoApproval(req: Approval): boolean {
	return !req.inputs?.length && !req.choices?.length;
}

/** Whether an approval is a plain yes/no permission with no critical or outside-content flag. */
export function isBulkSafeApproval(req: Approval): boolean {
	return isYesNoApproval(req) && !req.critical && !req.tainted;
}

/** Classifies an approval request into its attention card kind. */
export function approvalKind(req: Approval): "perm" | "token" | "choice" {
	if (req.choices?.length) return "choice";
	if (req.inputs?.length) return "token";
	return "perm";
}

/** Short display label for a folder path (basename, keeping `~` or root readable). */
export function folderLabelOf(dir?: string): string | undefined {
	if (!dir) return undefined;
	const clean = dir.replace(/[\\/]+$/, "");
	if (!clean) return dir;
	const parts = clean.split(/[\\/]/);
	return parts[parts.length - 1] || clean;
}

/** Filter predicate matching AttentionFilter tabs (`choice` buckets with `question`). */
export function matchesAttentionFilter(item: AttentionItem, filter: AttentionFilter): boolean {
	if (filter === "all") return true;
	if (filter === "perm") return item.kind === "perm";
	if (filter === "token") return item.kind === "token";
	return item.kind === "question" || item.kind === "choice";
}

/**
 * Summarizes waiting attention items across counts, safe vs guarded permission ids, and per-agent
 * breakdown (preserving first-seen order).
 */
export function summarizeAttention(items: AttentionItem[]): AttentionSummary {
	let permCount = 0;
	let tokenCount = 0;
	let questionCount = 0;
	let failedCount = 0;
	let doneCount = 0;
	const safePermIds: string[] = [];
	const guardedPermIds: string[] = [];
	const allPermIds: string[] = [];
	const dismissibleKeys: string[] = [];
	const agents = new Map<string, AttentionAgentSummary>();

	for (const item of items) {
		if (item.kind === "perm") {
			permCount++;
			if (item.req) {
				allPermIds.push(item.req.id);
				if (item.guarded) guardedPermIds.push(item.req.id);
				else safePermIds.push(item.req.id);
			}
		} else if (item.kind === "token") {
			tokenCount++;
		} else if (item.kind === "failed") {
			failedCount++;
			dismissibleKeys.push(item.key);
		} else if (item.kind === "done") {
			doneCount++;
			dismissibleKeys.push(item.key);
		} else {
			questionCount++;
		}

		let entry = agents.get(item.agent);
		if (!entry) {
			entry = {
				agent: item.agent,
				avatarAgent: item.avatarAgent,
				count: 0,
				permCount: 0,
				tokenCount: 0,
				questionCount: 0,
				folders: [],
				sample: item,
			};
			agents.set(item.agent, entry);
		}
		entry.count++;
		if (item.kind === "perm") entry.permCount++;
		else if (item.kind === "token") entry.tokenCount++;
		else if (item.kind === "question" || item.kind === "choice") entry.questionCount++;
		if (item.folderLabel && !entry.folders.includes(item.folderLabel)) entry.folders.push(item.folderLabel);
	}

	return {
		total: items.length,
		permCount,
		tokenCount,
		questionCount,
		failedCount,
		doneCount,
		urgentCount: permCount + tokenCount + questionCount + failedCount,
		readyCount: doneCount,
		safePermIds,
		guardedPermIds,
		allPermIds,
		dismissibleKeys,
		byAgent: [...agents.values()],
	};
}
