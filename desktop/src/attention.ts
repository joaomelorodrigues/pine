import type { Approval, KeptQuestion } from "./api.ts";

export type AttentionFilter = "all" | "perm" | "token" | "question";
export type AttentionKind = "perm" | "token" | "choice" | "question";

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
	/** Present for `perm`, `token`, and `choice`. */
	req?: Approval;
	/** Present for `question` (all open questions from one turn, in call order). */
	turn?: { agent: string; session: string; task: number; questions: KeptQuestion[] };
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
	/** Approval ids of plain, unguarded yes/no permissions (safe for Select All / bulk Allow). */
	safePermIds: string[];
	/** Approval ids of flagged (`critical` / `tainted`) permissions held out of Select All. */
	guardedPermIds: string[];
	/** Approval ids of all plain yes/no permissions in item order. */
	allPermIds: string[];
	/** Waiting counts and provenance grouped by agent (first-seen order) for the trigger hover overview. */
	byAgent: AttentionAgentSummary[];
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
	const safePermIds: string[] = [];
	const guardedPermIds: string[] = [];
	const allPermIds: string[] = [];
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
		else entry.questionCount++;
		if (item.folderLabel && !entry.folders.includes(item.folderLabel)) entry.folders.push(item.folderLabel);
	}

	return {
		total: items.length,
		permCount,
		tokenCount,
		questionCount,
		safePermIds,
		guardedPermIds,
		allPermIds,
		byAgent: [...agents.values()],
	};
}

/**
 * Picks the next waiting item to jump to (`⌥⌘N` / Next waiting):
 * cycles cleanly across waiting conversations when already viewing one.
 */
export function nextWaitingItem(
	items: readonly AttentionItem[],
	current?: { agent: string; session?: string },
): AttentionItem | undefined {
	if (!items.length) return undefined;
	if (!current) return items[0];
	const sameConv = (it: AttentionItem) =>
		it.avatarAgent === current.agent &&
		Boolean(current.session && it.session && it.session === current.session);
	const currentIdx = items.findIndex(sameConv);
	if (currentIdx < 0) return items[0];
	for (let offset = 1; offset < items.length; offset++) {
		const candidate = items[(currentIdx + offset) % items.length];
		if (!sameConv(candidate)) return candidate;
	}
	return items[0];
}
