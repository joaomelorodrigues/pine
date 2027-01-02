import { attachedFiles, attachmentName } from "../../src/attached.ts";
import { stripReferencesNote } from "../../src/references.ts";
import { isOwnerQuestionReply } from "./questions.ts";
import { silent } from "../../src/silent.ts";
import type { Approval, AskedQuestion, Conversation, GitBrief, GitPrBrief, PineEvent, Task, Todo } from "./api.ts";
import type { ActiveSubtask, Tab } from "./model.ts";
import { ago, baseName, childKind, isConversationTurn, oneLine, short } from "./text.ts";
import { agentName } from "./agent-names.ts";

/** Compact attachment chip shown above an owner bubble in a conversation preview. */
export interface PreviewAttachment {
	kind: "file" | "image" | "reference";
	label: string;
}

/** One owner or assistant message shown inside a conversation preview. */
export interface PreviewMessage {
	id: string;
	role: "owner" | "assistant";
	text: string;
	attachments?: PreviewAttachment[];
	/** Epoch ms when the message was sent (owner) or finished (assistant). */
	at?: number;
}

/** One item in the preview's bottom attention tray. */
export type PreviewAttentionItem =
	| { id: string; kind: "approval"; title: string; body: string; critical?: boolean }
	| { id: string; kind: "question"; title: string; body: string }
	| { id: string; kind: "failed"; title: string; error: string; taskId?: number }
	| { id: string; kind: "running"; title: string; started?: number }
	| { id: string; kind: "subtask"; title: string; taskId: number; started?: number };

/** Result of slicing a preview transcript to 1st message + separator + last 2 messages. */
export interface PreviewSlice {
	head?: PreviewMessage;
	hiddenCount: number;
	tail: PreviewMessage[];
	total: number;
}

/** Non-redundant footer metadata for a conversation preview. */
export interface PreviewMetadata {
	branch?: string;
	base?: string;
	added?: number;
	removed?: number;
	dirty?: number;
	merged?: boolean;
	pr?: Pick<GitPrBrief, "number" | "state" | "ci" | "title"> & { url?: string };
	model?: string;
	contextLabel?: string;
	messageCount?: number;
}

/** Unsent composer draft summary shown at the bottom of a conversation hover preview. */
export interface PreviewDraft {
	text: string;
	attachments?: number;
	quotes?: number;
	references?: number;
	designRefs?: number;
	stashes?: number;
}

/** Optional compact header shown when the preview is not anchored to a sidebar row or tab (inline ConversationChip). */
export interface PreviewHeader {
	title: string;
	meta?: string;
}

/** Cached or synthesized transcript snapshot for a conversation preview. */
export interface ConversationPreviewData {
	loading?: boolean;
	missing?: boolean;
	messages: PreviewMessage[];
	totalMessages: number;
	steps?: readonly Todo[];
	failed?: { taskId: number; error: string };
	openQuestions?: AskedQuestion[];
	runningStep?: string;
	last?: number;
}

const PREVIEW_MAX_MESSAGES = 3;

const ATTENTION_PRIORITY: Record<PreviewAttentionItem["kind"], number> = {
	approval: 0,
	question: 1,
	failed: 2,
	running: 3,
	subtask: 4,
};

/** Slices a transcript to 1st message + hidden count + last `maxVisible - 1` messages. */
export function slicePreviewMessages(messages: readonly PreviewMessage[], maxVisible = PREVIEW_MAX_MESSAGES, totalOverride?: number): PreviewSlice {
	const total = Math.max(messages.length, totalOverride ?? messages.length);
	if (messages.length <= maxVisible) {
		const hidden = Math.max(0, total - messages.length);
		return hidden > 0 && messages.length > 1
			? { head: messages[0], hiddenCount: hidden, tail: messages.slice(1), total }
			: { hiddenCount: 0, tail: [...messages], total };
	}
	const tail = messages.slice(-Math.max(1, maxVisible - 1));
	return { head: messages[0], hiddenCount: Math.max(1, total - 1 - tail.length), tail, total };
}

/**
 * Computes relative "x ago" labels for visible preview messages:
 * always shown on the first message and on owner messages,
 * skipping earlier messages in a consecutive run of owner messages (kept on the last one).
 */
export function previewTimestamps(slice: PreviewSlice, now = Date.now()): Map<string, string> {
	const blocks: PreviewMessage[][] = [];
	if (slice.head && slice.hiddenCount > 0) {
		blocks.push([slice.head]);
		blocks.push([...slice.tail]);
	} else {
		const all = slice.head ? [slice.head, ...slice.tail] : [...slice.tail];
		if (all.length) blocks.push(all);
	}

	const result = new Map<string, string>();
	for (let b = 0; b < blocks.length; b++) {
		const block = blocks[b];
		for (let i = 0; i < block.length; i++) {
			const msg = block[i];
			if (msg.at === undefined) continue;
			const isFirst = b === 0 && i === 0;
			if (msg.role === "owner") {
				const next = block[i + 1];
				if (next?.role === "owner" && next.at !== undefined) continue;
				result.set(msg.id, ago(msg.at, now));
			} else if (isFirst) {
				result.set(msg.id, ago(msg.at, now));
			}
		}
	}
	return result;
}

/** Orders attention items highest-priority first while preserving relative order within each kind. */
export function sortAttentionItems(items: readonly PreviewAttentionItem[]): PreviewAttentionItem[] {
	return items
		.map((item, index) => ({ item, index }))
		.sort((a, b) => ATTENTION_PRIORITY[a.item.kind] - ATTENTION_PRIORITY[b.item.kind] || a.index - b.index)
		.map((entry) => entry.item);
}

function cleanPreviewText(raw: string): string {
	return stripReferencesNote(raw)
		.replace(/\[(?:your owner points at|files attached by your owner,)[\s\S]*$/, "")
		.trim();
}

function cleanPreviewPrompt(t: Pick<Task, "prompt" | "meta">): string {
	const raw = t.meta?.quotes?.length ? t.prompt : (t.meta?.body ?? t.prompt ?? "");
	return cleanPreviewText(String(raw));
}

function liveStepFromEvents(events: readonly PineEvent[] | undefined): string | undefined {
	if (!events?.length) return undefined;
	for (let i = events.length - 1; i >= 0; i--) {
		const kind = events[i].topic.split("/")[2];
		const p = (events[i].payload ?? {}) as Record<string, unknown>;
		if (kind === "tool") {
			const tool = typeof p.tool === "string" ? p.tool : "";
			const subject = typeof p.subject === "string" ? oneLine(p.subject) : "";
			if (tool) return subject ? `${tool}: ${short(subject, 48)}` : p.phase === "start" ? `Running ${tool}…` : tool;
		}
		if (kind === "thinking") return "Thinking…";
		if (kind === "delta" || kind === "text") return "Writing response…";
	}
	return undefined;
}

/** Extracts preview messages, latest failed turn, unanswered questions, and live step from daemon history (newest-first). */
export function buildPreviewFromHistory(
	rawTasks: readonly Task[],
	conv?: Conversation,
	liveEvents?: readonly PineEvent[],
	todos?: readonly Todo[],
): ConversationPreviewData {
	const turns = rawTasks.filter((t) => isConversationTurn(t) && !t.meta?.compact).reverse();
	if (!conv && !turns.length) return { missing: true, messages: [], totalMessages: 0 };

	const messages: PreviewMessage[] = [];
	let last = conv?.last;

	for (const t of turns) {
		const attachments: PreviewAttachment[] = [];
		const seen = new Set<string>();
		if (Array.isArray(t.meta?.images)) {
			t.meta.images.forEach((img, idx) => {
				const rawPath = typeof img === "object" && img !== null && "path" in img && typeof (img as { path?: unknown }).path === "string" ? (img as { path: string }).path : "";
				const label = (rawPath && attachmentName(rawPath)) || `image-${idx + 1}`;
				seen.add(label);
				attachments.push({ kind: "image", label });
			});
		}
		for (const file of attachedFiles(String(t.prompt ?? ""))) {
			if (!seen.has(file)) {
				seen.add(file);
				attachments.push({ kind: "file", label: file });
			}
		}
		for (const ref of t.meta?.references ?? []) {
			attachments.push({ kind: "reference", label: `@ ${ref.title?.trim() || ref.session}` });
		}

		const userText = cleanPreviewPrompt(t);
		if (userText || attachments.length) {
			messages.push({ id: `u:${t.id}`, role: "owner", text: userText, ...(attachments.length ? { attachments } : {}), ...(t.created !== undefined ? { at: t.created } : {}) });
			if (userText) last = t.created ?? last;
		}

		if (t.meta?.steered !== undefined) continue;
		if (t.status === "done" && typeof t.result === "string" && t.result.trim() && !silent(t.result) && !t.result.startsWith("steered into task #")) {
			const finishedAt = t.finished ?? t.created;
			messages.push({ id: `a:${t.id}`, role: "assistant", text: t.result.trim(), ...(finishedAt !== undefined ? { at: finishedAt } : {}) });
			last = finishedAt ?? last;
		}
	}

	const latest = turns.findLast((t) => t.meta?.steered === undefined);
	const failed = latest?.status === "failed" ? { taskId: latest.id, error: latest.error?.trim() || "Turn failed" } : undefined;
	const askedTurn = turns.findLast((t) => t.meta?.steered === undefined && Boolean(t.meta?.asked?.length));
	let openQuestions: AskedQuestion[] | undefined;
	if (askedTurn?.meta?.asked?.length) {
		const answeredAfter = turns.some((t) => t.id > askedTurn.id && t.meta?.steered === undefined && isOwnerQuestionReply(t));
		if (!answeredAfter) {
			const latestSteeredAt = turns.reduce(
				(max, t) => (t.id > askedTurn.id && t.meta?.steered !== undefined && isOwnerQuestionReply(t) && t.created > max ? t.created : max),
				-Infinity,
			);
			const unanswered = askedTurn.meta.asked.filter((q) => Boolean(q) && (q.when ?? 0) > latestSteeredAt);
			if (unanswered.length) openQuestions = unanswered;
		}
	}
	const runningStep = latest?.status === "running" ? liveStepFromEvents(liveEvents) : undefined;

	return {
		messages,
		totalMessages: messages.length,
		...(todos?.length ? { steps: todos } : {}),
		...(failed ? { failed } : {}),
		...(openQuestions ? { openQuestions } : {}),
		...(runningStep ? { runningStep } : {}),
		...(last !== undefined ? { last } : {}),
	};
}

/** Synthesizes live preview data directly from an open, loaded chat tab (zero fetch latency, live streaming). */
export function buildPreviewFromTab(tab: Tab, openQuestions?: readonly AskedQuestion[], last?: number): ConversationPreviewData {
	const messages: PreviewMessage[] = [];
	let failed: ConversationPreviewData["failed"];
	let runningStep: string | undefined;

	for (const it of tab.items) {
		if (it.t === "user") {
			const attachments: PreviewAttachment[] = [
				...(it.images ?? []).map((img) => ({ kind: "image" as const, label: img.name })),
				...(it.files ?? []).map((f) => ({ kind: "file" as const, label: f })),
				...(it.references ?? []).map((ref) => ({ kind: "reference" as const, label: `@ ${ref.title?.trim() || ref.session}` })),
			];
			const text = cleanPreviewText(it.text);
			if (text || attachments.length) {
				messages.push({ id: `u:${it.id}`, role: "owner", text, ...(attachments.length ? { attachments } : {}), ...(it.at !== undefined ? { at: it.at } : {}) });
			}
			failed = undefined;
		} else if (it.t === "answer" && it.text.trim() && !silent(it.text)) {
			messages.push({ id: `a:${it.id}`, role: "assistant", text: it.text.trim(), ...(it.at !== undefined ? { at: it.at } : {}) });
			failed = undefined;
		} else if (it.t === "note" && it.tone === "bad" && it.text.startsWith("Failed")) {
			failed = { taskId: 0, error: it.text.replace(/^Failed(?::\s*)?/, "").trim() || "Turn failed" };
		} else if (it.t === "work" && !it.done) {
			const lastPart = it.parts.at(-1);
			if (lastPart?.p === "tool") runningStep = lastPart.subject ? `${lastPart.tool}: ${short(oneLine(lastPart.subject), 48)}` : `Running ${lastPart.tool}…`;
			else if (lastPart?.p === "thought") runningStep = "Thinking…";
		}
	}

	if (!runningStep && tab.busy) {
		runningStep = tab.items.some((it) => it.t === "answer" && it.live) ? "Writing response…" : "Working…";
	}

	return {
		messages,
		totalMessages: messages.length,
		...(tab.steps?.items.length ? { steps: tab.steps.items } : {}),
		...(failed ? { failed } : {}),
		...(openQuestions?.length ? { openQuestions: [...openQuestions] } : {}),
		...(runningStep ? { runningStep } : {}),
		...(last !== undefined ? { last } : {}),
	};
}

/** Collects and priority-sorts live/cached attention items (approvals, questions, failures, running work, sub-tasks). */
export function buildPreviewAttention({
	key,
	tab,
	approvals,
	preview,
	questions,
	endedFailed,
	busy,
	busySince,
	subtasks,
}: {
	key: string;
	tab?: Tab;
	approvals?: readonly Approval[];
	preview?: ConversationPreviewData;
	questions?: readonly AskedQuestion[];
	endedFailed: boolean;
	busy: boolean;
	busySince?: number;
	subtasks: readonly ActiveSubtask[];
}): PreviewAttentionItem[] {
	const items: PreviewAttentionItem[] = [];
	const reqs = approvals ?? (tab ? [...tab.approvals.values()].map((a) => a.req) : []);
	for (const req of reqs) {
		items.push({
			id: `approval:${req.id}`,
			kind: "approval",
			title: req.critical ? "Critical approval required" : "Approval required",
			body: req.summary || req.why || req.tool,
			...(req.critical ? { critical: true } : {}),
		});
	}
	for (let idx = 0; idx < (questions?.length ?? 0); idx++) {
		const q = questions![idx];
		items.push({
			id: `question:${idx}`,
			kind: "question",
			title: q.header?.trim() ? `Pending question · ${q.header.trim()}` : "Pending question",
			body: q.question,
		});
	}
	if (preview?.failed) {
		items.push({
			id: `failed:${preview.failed.taskId}`,
			kind: "failed",
			title: preview.failed.taskId ? `Turn #${preview.failed.taskId} failed` : "Last turn failed",
			error: preview.failed.error,
			...(preview.failed.taskId ? { taskId: preview.failed.taskId } : {}),
		});
	} else if (endedFailed) {
		items.push({ id: `failed:${key}`, kind: "failed", title: "Last turn failed", error: "The last turn ended with an error." });
	}
	if (busy) {
		items.push({ id: `running:${key}`, kind: "running", title: preview?.runningStep || "Working…", started: busySince });
	}
	for (const sub of subtasks) {
		const label = sub.label || childKind(sub.kind);
		const title = sub.agent !== sub.origin.agent ? `#${sub.task} · ${agentName(sub.agent)} · ${label}` : `#${sub.task} · ${label}`;
		items.push({ id: `subtask:${sub.task}`, kind: "subtask", title, taskId: sub.task, started: sub.started });
	}
	return sortAttentionItems(items);
}

function shortModelName(model?: string): string | undefined {
	const trimmed = model?.trim();
	if (!trimmed || trimmed.toLowerCase() === "default") return undefined;
	const parts = trimmed.split("/");
	const last = parts.at(-1)?.trim();
	if (!last) return trimmed;
	return last.toLowerCase() === "default" ? parts.slice(0, -1).join("/").trim() || undefined : last;
}

/** Builds non-redundant footer metadata from a conversation record, git brief, and message count. */
export function buildPreviewMetadata({
	conv,
	git,
	defaultModel,
	messageCount,
	hideContextLabel = false,
}: {
	conv?: Conversation;
	git?: GitBrief;
	defaultModel?: string;
	messageCount?: number;
	hideContextLabel?: boolean;
}): PreviewMetadata {
	const branch = conv?.worktree?.branch ?? git?.branch;
	const rawBase = git?.pr?.base ?? (conv?.worktree ? (git?.base ?? conv.worktree.base) : undefined);
	const normalizedBase = rawBase ? (/^[0-9a-f]{40,}$/i.test(rawBase) ? rawBase.slice(0, 7) : rawBase) : undefined;
	const base = normalizedBase && normalizedBase !== branch ? normalizedBase : undefined;
	const prActive = !git?.pr || git.pr.state === "open" || git.pr.state === "draft";
	const added = prActive && !git?.gone && (git?.added ?? 0) > 0 ? git!.added : undefined;
	const removed = prActive && !git?.gone && (git?.removed ?? 0) > 0 ? git!.removed : undefined;
	const dirty = prActive && !git?.gone && (git?.dirty ?? 0) > 0 ? git!.dirty : undefined;
	const merged = Boolean(git?.merged && !git.dirty && !git.gone && git.pr?.state !== "merged") || undefined;
	const pr = git?.pr
		? {
				number: git.pr.number,
				state: git.pr.state,
				...(git.pr.ci ? { ci: git.pr.ci } : {}),
				...(git.pr.title?.trim() ? { title: git.pr.title.trim() } : {}),
				...(git.pr.url ? { url: git.pr.url } : {}),
			}
		: undefined;
	const model = conv?.model && conv.model !== defaultModel ? shortModelName(conv.model) : undefined;
	const contextLabel = hideContextLabel || branch ? undefined : conv?.folder ? baseName(conv.folder) : undefined;
	return {
		...(branch ? { branch } : {}),
		...(base ? { base } : {}),
		...(added !== undefined ? { added } : {}),
		...(removed !== undefined ? { removed } : {}),
		...(dirty !== undefined ? { dirty } : {}),
		...(merged ? { merged } : {}),
		...(pr ? { pr } : {}),
		...(model ? { model } : {}),
		...(contextLabel ? { contextLabel } : {}),
		...(messageCount !== undefined ? { messageCount } : {}),
	};
}

/** Whether a metadata object has at least one visible field (avoids rendering empty footer wrappers). */
export function hasPreviewMetadata(meta?: PreviewMetadata): boolean {
	return Boolean(
		meta &&
			(meta.branch || meta.pr || meta.added || meta.removed || meta.merged || meta.model || meta.contextLabel || meta.messageCount !== undefined),
	);
}
