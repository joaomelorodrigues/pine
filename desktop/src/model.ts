// What the page knows: the tabs, what each conversation shows, and how the daemon's live events
// become that. Nothing here is the truth about pine; the daemon is. This is what was asked of it
// and what it reported since, kept so that it can be drawn.
//
// The models are plain objects that are changed in place and then say that they changed
// (`touch`). A conversation gets a hundred events a second while a model writes; copying its
// list for each would be the slowest thing the app does.
import { type ToolCallsMode, transcriptItems } from "./work-runs.ts";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { toast } from "@/components/ui/toast";
import { type A2ATask, type A2ATaskArtifactUpdateEvent, type A2ATaskStatusUpdateEvent, type AgentDetail, type AgentInfo, api, ApiError, bytesOf, type BackgroundJob, type BrowserState, type CompactionMeta, type ConversationArtifactMeta, type ConversationShareSummary, type CreatedShareInvite, type DirectPeerChatSummary, type DirectPeerMessage, type InstructionScope, instructionUpdateKey, type KeptQuestion, type MemoryUpdate, normalizeInstructionUpdates, type Notice, type Approval, type AskedQuestion, type Conversation, type CostUse, type GitBrief, type GitPrBrief, type GitStackBrief, type GoalInfo, type PeerLanOutgoing, type PeerLanRequest, type PeersStatus, type RemoteShareSummary, type RemoteTargetEntry, type RepoBranches, type RestoredAttachment, type ShareRole, type SwarmInfo, type ToolEditDiff, type UiSidebar, type Zone, media, type WorktreeInfo, type WorktreeMade, type WorktreeNudge, type BoardBrief, type PineEvent, type Program, type QueuedTask, type Quota, type Skill, type Stats, type Task, type Todo } from "./api.ts";
import { isShareRole, shareRoleCanBoard, shareRoleCanChat } from "../../src/live-links.ts";
import { approvalKind, type AttentionFilter, type AttentionItem, type AttentionProvenance, folderLabelOf, isYesNoApproval, matchesAttentionFilter } from "./attention.ts";
import { bridge, orderShareAgents, type AppState, type BrowserAudioMap, type BrowserRoomAudio, type ChromeLayout, type GuestShareSnapshot, type GuestShareStreamEvent, type IncomingShare, type NotificationTap, type NotifyOptions, type OpenLinks, type Prefs, type PushStatus, type ServiceState, type ShareSupport, type ShareTarget, type SidebarLayout, type Update, type WindowAppearance, type WindowAppearanceSupport, type WindowDraft, type WindowLayout, type WindowTabRef, type WindowWidths } from "./bridge.ts";
import { applyGuestShareEvent } from "./guest-share-state.ts";
import {
	parseLiveShareLink,
	type ChatParticipantMeta,
	type PromptTarget,
	type ShareAgentWorkingState,
	type SharePresenceEvent,
	type ShareSeenState,
	type ShareTypingState,
} from "../../src/live-links.ts";
import { cleanText, formatApprovalNotification, formatDoneNotification, formatLateScheduleNotification, formatQuestionNotification, lateSchedule } from "../electron/notifications.ts";
import { cleanAppearance, isTranslucentMaterial } from "../electron/window-appearance.ts";
import { cleanEnvSidebar, cleanFavorites, cleanSessionDetails, isChangesRange, isCodeView, isNonChatTab, sidebarOf, type ActiveTabRef, type ChangesRangeName, type CodeTabName, type CodeViewName, type DockItem, type EnvSidebar, type NonChatTab, type SidebarFavorite, type SidebarFavoriteIcon, type ZoneViewSaved } from "../electron/window-layout.ts";
import { addPrinted, aggregateSpeed, baseName, childKind, describeEphemeral, errText, eventBody, eventLabel, isConversationTurn, isGoalRound, isRestartContinue, learnHome, localAddress, MODES, oneLine, parseCompactionTokens, plural, pathMention, pathNames, short, shortcut, splitNamed, splitPaths, type Speed, speedOf, speedText, taskSummary, threadFrom, tilde, took, undoLines } from "./text.ts";
import { matchesAllWords, snippetAround } from "./search.ts";
import { runnable } from "./runnable.ts";
import { attachedFiles } from "../../src/attached.ts";
import { safeLocalFilePath } from "./markdown-clean.ts";
import { type QuoteSource, type SentQuote, withQuotes } from "../../src/quotes.ts";
import { conversationLink, isUntrustedSession, MAX_REFERENCES, parseReferenceUrl, parseReferenceUrls, sameReference, type SentReference, stripReferencesNote } from "../../src/references.ts";
import { type DesignPin, type DesignScope, type DesignSelection, type DesignState, type DesignTouch, EMPTY_DESIGN, formatDesignPinsForPrompt, MAX_DESIGN_CHIPS, sanitizeDesignState, type SentDesignChip, stripDesignRefsNote } from "../../src/design.ts";
import { type CanvasSessionState, type CanvasUpdateEvent, CURSOR_TTL_MS, EMPTY_CANVAS_STATE, PRESENCE_TTL_MS, type SharedDesignSnapshot, type SurfaceCursor } from "../../src/canvas.ts";
import { silent } from "../../src/silent.ts";
import type { Bookmark, NewBookmark } from "../../src/bookmarks.ts";
import { computerWord, deviceWord, homeScreenKeeps, httpService, isConnecting, isLocalHome, isPaired, localHomeOf, machineName, machinesView, OFFICIAL_SERVICE, pairingEnded, readPairLink, type LocalDaemon, type MachinesViewName, type NearbyComputer, type PairLink } from "./machines.ts";
import { applyAppearance, applyLook, cleanLook, type ThemeEntry } from "./theme.ts";
import { agentSectionKey, clampSectionColor, zoneSectionKey } from "./section-colors.ts";
import * as dock from "./dock.ts";
import { codeTabOf, defaultCodeDock, focusCodeTab, mergeCodeGroup as mergeCodeDockGroup, moveCodeTab, resizeCodeDock, restoreCodeDock, saveCodeDock, splitCodeOuter as splitCodeDockOuter, splitCodeTab, unsplitCodeDock, visibleCodeTabs } from "./code-dock.ts";
import { EMPTY_TILE_STATUS, isWorkingBackground, STANDING_WEIGHT, type Standing, type TileStatus } from "./standing.ts";
import { cleanHideRules, compileHideRules, matchesHidePattern, MAX_HIDE_RULES, parseHidePattern, type HideRule } from "./hide-rules.ts";
import { buildPreviewAttention, buildPreviewFromHistory, buildPreviewFromTab, buildPreviewMetadata, type ConversationPreviewData, type PreviewAttentionItem, type PreviewDraft, type PreviewMetadata } from "./conversation-preview.ts";
import { activity, activityFirst, type AgentBody, agentBody, agentOrder, compareBy, DEFAULT_SESSION_DETAILS, DEFAULT_SORT, defaultGroupBy, formatGroupBy, formatSort, normalizeSortBy, parseSort, sameSessionDetails, sameSort, type SessionDetail, type Sort, type SortBy, standingWeight, toggleSessionDetailIn, toggleSortByIn, conversationKey, isEphemeral, isPinned, type AutomationLists, type AutomationSection, automationSections, type ConversationNode, conversationTree, DEFAULT_LENS, LENSES, type Entry, FILTERS, type Filter, type FolderView, folderView, freshLensViews, GROUP_BY, type GroupBy, groupByOf, groupBysOf, inScope, isLens, type Lens, type LensView, matchesAutomation, matchesWorkItem, mostStanding, normalizeGroupBy, parseGroupBy, passes, projectKey, revealSectionKeys, sameGroupBy, toggleGroupByIn, toggledIn, viewKey, viewKeyAgent, viewKeyLens, WOKE_SHOWN, wokeTargets, woken, type WorkLists, type WorkSection, workSections } from "./lenses.ts";
import { multiWorktreePicker, singleWorktreePicker, WORKTREE_COMMIT_PROMPT, type WorktreeAction, worktreeSafeToDiscard } from "./worktree-actions.ts";
import { composeQuestionReply, isOwnerQuestionReply, parseQuestionAnswer, questionAnswerSummary, questionLabel, questionNumbers } from "./questions.ts";
import { type NavEntry, NavHistory, type NavHistoryItem } from "./nav-history.ts";

let questionDraftIds = 0;

/** In-progress answers for a turn's open `QuestionsCard`, shared with the composer chip tray. */
export interface QuestionDraft {
	task: number;
	picked: number[][];
	typed: (string | undefined)[];
	item: number;
	focusCard?: boolean;
	/** Bumped only on external edits (undo, chip jump, chip remove) so `QuestionsCard` syncs without remounting on its own edits. */
	nonce: number;
}

/** One answered question chip displayed inside the composer tray. */
export interface QuestionAnswerChip {
	task: number;
	index: number;
	num: number;
	several: boolean;
	question: string;
	header?: string;
	title: string;
	answer: string;
}

/** A running child task (sub-agent or one-off delegated run) shown under its parent conversation in the side bar while it runs. */
export interface ActiveSubtask {
	task: number;
	agent: string;
	kind: string;
	label: string;
	model?: string;
	thinking?: string;
	started: number;
	origin: { agent: string; session: string };
}

/** One selected conversation's live worktree status as read from the daemon. */
export type LoadedWorktree = { agent: string; session: string; w: WorktreeInfo };

type WorktreeCache = { key: string; at: number; pending?: Promise<LoadedWorktree[] | null | undefined>; list?: LoadedWorktree[] | null };

/** The reasoning levels, each with what it means for the answer. */
export const REASONING_ABOUT: Record<string, string> = { off: "answers at once", minimal: "a moment of thought", low: "thinks briefly", medium: "thinks it through", high: "thinks long", xhigh: "thinks very long", max: "as long as the model can" };

export class Model {
	v = 0;
	private listeners = new Set<() => void>();
	subscribe = (fn: () => void) => {
		this.listeners.add(fn);
		return () => void this.listeners.delete(fn);
	};
	version = () => this.v;
	touch(): void {
		this.v++;
		for (const fn of this.listeners) fn();
	}
}

/**
 * Says that one of the lists changed (sources, schedules, routes, skills...), so that every list on screen asks
 * again: a page and its "Agents' own", the Automations lens. Touched by the page's own changes and by pine's word
 * that the automations changed by another hand (`pine/automations`).
 */
export const LISTS = new Model();

/** Says that ongoing work changed (boards, step lists, goals, swarms), so the Work lens asks again. */
export const WORK = new Model();

/** Says that a file on disk may have changed (a tool call ended, window focused, a file saved). */
export const DISK = new Model();

/** Narrow signal for cached conversation previews (hover cards, reference chips) so loading a preview never re-renders the whole app. */
export const PREVIEWS = new Model();

/** Narrow signal for embedded browser audio/mute state so audio transitions only re-render affected tabs and rows. */
export const BROWSER_AUDIO = new Model();

/** Draw again whenever the model says it changed. */
export function useModel<T extends Model>(model: T): T {
	useSyncExternalStore(model.subscribe, model.version);
	return model;
}

export function selectionToDesignChip(sel: DesignSelection, workspace?: string, scope?: DesignScope): SentDesignChip {
	return {
		kind: "selection",
		...(workspace ? { workspace } : {}),
		...(scope ? { scope } : {}),
		file: sel.file,
		selector: sel.selector,
		tag: sel.tag,
		...(sel.lines ? { lines: sel.lines } : {}),
		...(sel.nodeId ? { nodeId: sel.nodeId } : {}),
		...(sel.source === "browser" ? { source: "browser" } : {}),
	};
}

export function pinToDesignChip(pin: DesignPin, workspace?: string, scope?: DesignScope): SentDesignChip {
	return {
		kind: "pin",
		...(workspace ? { workspace } : {}),
		...(scope ? { scope } : {}),
		file: pin.file,
		selector: pin.selector,
		tag: pin.tag,
		...(pin.lines ? { lines: pin.lines } : {}),
		...(pin.nodeId ? { nodeId: pin.nodeId } : {}),
		pinId: pin.id,
		note: pin.note,
		...(pin.source === "browser" ? { source: "browser" } : {}),
	};
}

const frameRefsOf = (chips?: ReadonlyArray<SentDesignChip>): SentDesignChip[] =>
	(chips ?? []).filter((c) => c.kind === "frame").map((c) => ({ ...c }));

/** Structural comparison of DesignState ignoring `updatedAt`, to suppress redundant owner echo re-renders. */
function sameDesignContent(a: DesignState, b: DesignState): boolean {
	if (a === b) return true;
	if (a.open !== b.open || a.workspace !== b.workspace || a.scope !== b.scope || a.activeFile !== b.activeFile || a.preset !== b.preset) return false;
	if (a.files.length !== b.files.length || a.pins.length !== b.pins.length) return false;
	for (let i = 0; i < a.files.length; i++) if (a.files[i] !== b.files[i]) return false;
	for (let i = 0; i < a.pins.length; i++) {
		const pa = a.pins[i];
		const pb = b.pins[i];
		if (pa.id !== pb.id || pa.file !== pb.file || pa.nodeId !== pb.nodeId || pa.note !== pb.note || pa.x !== pb.x || pa.y !== pb.y) return false;
	}
	const sa = a.selection;
	const sb = b.selection;
	if (!sa && !sb) return true;
	if (!sa || !sb) return false;
	return (
		sa.file === sb.file &&
		sa.nodeId === sb.nodeId &&
		sa.tag === sb.tag &&
		sa.selector === sb.selector &&
		sa.text === sb.text &&
		sa.id === sb.id &&
		sa.source === sb.source &&
		sa.rect?.x === sb.rect?.x &&
		sa.rect?.y === sb.rect?.y &&
		sa.rect?.width === sb.rect?.width &&
		sa.rect?.height === sb.rect?.height
	);
}

let ids = 1;
const uid = () => ids++;

export type Tone = "muted" | "warn" | "bad" | "good" | "accent";

export type Part =
	| { p: "tool"; key: string; tool: string; subject?: string; status: "run" | "ok" | "fail"; ms?: number; preview?: string; output?: string; images?: string[]; diff?: ToolEditDiff; depth: number }
	| { p: "thought"; text: string; done: boolean; ms?: number; speed?: string; startedAt: number }
	| { p: "words"; text: string }
	| { p: "child"; task: number; agent: string; kind: string; label: string; model?: string; thinking?: string; status: "run" | "done" | "failed" | "cancelled"; how?: string; depth: number; startedAt?: number; tools?: number; failed?: number };

interface Base {
	id: number;
	/** Counts up when the item changes, so that only what changed is drawn again. */
	v: number;
	/**
	 * A message (and what was sent with it) that waits for the work going on to end: it stays below that work, which
	 * goes on above it, until its own turn starts. The task it waits as, or `true` until that task is known.
	 */
	waits?: number | true;
}

export interface OwnerImage {
	name: string;
	url: string;
}

export type Item = Base &
	(
		| { t: "user"; text: string; from?: string; files?: string[]; images?: OwnerImage[]; quotes?: SentQuote[]; references?: SentReference[]; designChips?: SentDesignChip[]; /** The owner's message as a task, to branch from and to go back to. */ task?: number; /** When it was sent. */ at?: number; /** It was given to work that was running (`into`), as task `task`: when that work read it. */ steer?: Steer; /** Owner message sent only to guests in a shared room without waking the local agent. */ roomOnly?: boolean }
		| { t: "guest"; task: number; text: string; name: string; grantId?: string; at?: number; images?: Array<{ name: string; url: string }> }
		| { t: "join"; task: number; participant: ChatParticipantMeta; at?: number }
		| { t: "answer"; task: number; agent: string; text: string; live: boolean; /** Participant metadata when an invited local or remote agent answered in this thread. */ responder?: ChatParticipantMeta; /** Tool-returned images forwarded from an invited local agent turn. */ images?: Array<{ name: string; url: string }>; /** File artifacts published or delivered during this turn. */ artifacts?: ConversationArtifactMeta[]; /** Design artboards/zones/exports touched by this turn. */ designTouches?: DesignTouch[]; /** Turn duration, token usage, and timing once settled. */ stats?: Stats; /** When it finished. */ at?: number; /** It arrived while the owner was looking at its conversation: its first sound plays by itself, once. */ arrived?: { heard: boolean } }
		| { t: "work"; parts: Part[]; done: boolean; open?: boolean; openGroups?: Record<string, boolean>; startedAt: number; ms?: number }
		| { t: "note"; tone: Tone; text: string; kind?: string; lines?: Array<{ text: string; tone?: Tone }>; /** What is behind the line, shown on a click (an undo's details). */ more?: string[]; action?: { label: string; /** What the button does, when its label alone does not say it. */ aria?: string; run: () => void } }
		| { t: "compact"; task: number; status: "running" | "done" | "failed" | "cancelled"; text: string; summary?: string; tokensBefore?: number; tokensAfter?: number; /** True when a summary can be expanded (inline or fetched lazily via `/tasks/:id/transcript` for older compactions). */ hasSummary?: boolean; /** Set when a lazy fetch found no stored summary on disk. */ missing?: boolean; error?: string }
		| { t: "event"; task?: number; label: string; body: string; /** Quiet trailing metadata tags (e.g. share access / expiry). */ meta?: string[]; /** A note of pine's to the agent (`notify`): what it reports, never the owner's words. */ pine?: boolean; /** Arrived while another turn was running and steered into it. */ steered?: boolean; /** When the event arrived (ms). */ at?: number }
		/** A message was not answered because the agent has no model that answers (`ModelNotice`). */
		| { t: "model"; agent: string }
		| { t: "approval"; req: Approval; state: "open" | "allowed" | "denied" | "gone"; by?: string; always?: boolean; /** What the owner answered a question with here, for the line it folds into. */ answer?: string }
		/** The questions a turn asked the owner (its `question` calls), by their place in the turn. */
		| { t: "questions"; task: number; agent: string; asked: AskedQuestion[] }
		| { t: "steps"; task: number; items: Todo[] }
		| { t: "media"; name: string; url: string; kind: "image" | "video" | "audio" }
		| { t: "goal"; goal: GoalInfo; full?: boolean }
		| { t: "swarm"; swarm: SwarmInfo; full?: boolean }
		| { t: "btw"; btwId: string; question: string; text: string; live: boolean; model?: string; error?: string; at: number }
		| { t: "memory"; task: number; agent: string; update: MemoryUpdate }
		| { t: "divider"; text: string }
	);

type Of<K extends Item["t"]> = Extract<Item, { t: K }>;

/** A message given to running work: its own task, the work's task, and when the work read it (ms). */
export interface Steer {
	task: number;
	into: number;
	read?: number;
	/** When it came (the daemon's clock, ms), where the history says: placed after a question, it may still have come before it. */
	at?: number;
}

export interface Attachment {
	name: string;
	size: number;
	/** base64 */
	data: string;
	/** For a picture: an address of the page's own to show it by. */
	preview?: string;
	/** A file or folder that goes with the message by its path and not as a copy (`data` is empty); a folder's ends in a separator. */
	path?: string;
}

/** How a draft names one of its attachments. */
export const mentionOf = (a: Attachment): string => (a.path ? `@${a.name}` : attachmentMention(a.name));

function attachmentsOf(list: RestoredAttachment[] | undefined): Attachment[] {
	if (!list?.length) return [];
	return list.map((f) => {
		const item: Attachment = { name: f.name, size: f.size, data: f.data };
		if (f.mimeType && /^image\/(png|jpeg|gif|webp)$/.test(f.mimeType) && typeof URL !== "undefined" && typeof Blob !== "undefined") {
			try {
				item.preview = URL.createObjectURL(new Blob([bytesOf(f.data)], { type: f.mimeType }));
			} catch {
				// Preview is optional; the base64 attachment still sends cleanly.
			}
		}
		return item;
	});
}

function revokeAttachments(list: Attachment[]): void {
	if (typeof URL === "undefined") return;
	for (const file of list) if (file.preview) URL.revokeObjectURL(file.preview);
}

/** How an attached file is named as a callout in a message: `@foo.png`, or quoted when the name holds whitespace. */
export const attachmentMention = (name: string): string => (/\s/.test(name) ? `@"${name}"` : `@${name}`);

export type { Bookmark, DesignTouch, InstructionScope, MemoryUpdate, QuoteSource, SentDesignChip, SentQuote, SentReference, ToolEditDiff };

export interface ReferenceCandidate {
	agent: string;
	session: string;
	title: string;
	last: number;
	untrusted: boolean;
}

/**
 * Whether an event's message is one this tab sent: events carry a message's first 2000 characters
 * (`truncate` in the daemon), so a long one, which quotes make common, is compared by its beginning.
 */
const ownMessage = (prompt: unknown, sent: string) => String(prompt ?? "").startsWith(sent.slice(0, 2000));

export interface Quote extends SentQuote {
	id: number;
	tab: string;
}

const said = (it: { text: string; quotes?: SentQuote[] }) => (it.quotes ? withQuotes(it.quotes, it.text) : it.text);

let quoteIds = 0;

/** A number for a quote in a composer, which its badge is keyed by. */
export const quoteId = () => ++quoteIds;

export interface Stash {
	id: number;
	at: number;
	draft: string;
	attachments: Attachment[];
	quotes: Quote[];
	references: SentReference[];
	designRefs?: SentDesignChip[];
}

let stashIds = 0;

const remoteSender = (p: { kind?: unknown; from?: { agent?: string; label?: string } }): string | undefined =>
	p.kind === "prompt" ? undefined : p.kind === "thread" ? p.from?.agent || p.from?.label || undefined : typeof p.kind === "string" ? p.kind : undefined;

/**
 * What the owner wrote, as it is shown: quotes apart from what was typed after them, and where pine put a
 * frame of its own around the owner's words (the first message of a goal or a swarm), those words alone.
 */
const ownerText = (p: { prompt?: unknown; quotes?: unknown; references?: unknown; designChips?: unknown; body?: unknown }): { text: string; quotes?: SentQuote[]; references?: SentReference[]; designChips?: SentDesignChip[] } => {
	const refs = Array.isArray(p.references) && p.references.length ? (p.references as SentReference[]) : undefined;
	const chips = Array.isArray(p.designChips) && p.designChips.length ? (p.designChips as SentDesignChip[]) : undefined;
	const clean = (s: string) => stripReferencesNote(stripDesignRefsNote(s));
	const base = Array.isArray(p.quotes) && p.quotes.length
		? { text: clean(String(p.body ?? "")), quotes: p.quotes as SentQuote[] }
		: { text: clean(String(typeof p.body === "string" ? p.body : (p.prompt ?? ""))) };
	return {
		...base,
		...(refs ? { references: refs } : {}),
		...(chips ? { designChips: chips } : {}),
	};
};

/** The name of a picture attached to a task, stripped of pine's inbox timestamp prefix where it came from inbox/. */
const imageName = (img: unknown, fallback: string): string => {
	const p = typeof img === "object" && img !== null && "path" in img && typeof (img as { path?: unknown }).path === "string" ? (img as { path: string }).path : "";
	if (!p) return fallback;
	const base = p.split(/[\\/]/).pop() ?? "";
	return (/(?:^|[\\/])inbox[\\/]/.test(p) ? base.replace(/^[0-9a-z]{7,}-/, "") : base) || fallback;
};

/**
 * A note pine gave the agent (`notify`: a background command or a command run with a Run button has
 * ended, a delegated task was answered): its line and what it reports, never shown as the owner's message.
 */
const pineNote = (label: unknown, body: unknown, meta?: unknown, task?: number): Omit<Of<"event">, "id" | "v"> & { t: "event" } => {
	const cleanMeta = Array.isArray(meta) ? meta.filter((m): m is string => typeof m === "string" && m.length > 0) : undefined;
	return {
		t: "event",
		...(typeof task === "number" ? { task } : {}),
		label: typeof label === "string" && label ? label : "pine",
		body: typeof body === "string" ? body : "",
		...(cleanMeta?.length ? { meta: cleanMeta } : {}),
		pine: true,
	};
};

/** The same as one text, quotes as markdown: for a title, a search, an export. */
const ownerSaid = (t: Task) => (t.meta?.quotes?.length ? t.prompt : (t.meta?.body ?? t.prompt));

export type CodeView = CodeViewName;

/** The ranges of the code panel's Changes view: from where a worktree's branch left its base, from HEAD, or the owner's last message. */
export type ChangesRange = ChangesRangeName;

/** The ranges a tab's Changes offers, from broadest to narrowest: "Since base" only for a conversation that works in a worktree, which has a base. */
export const changeRanges = (tab: Pick<Tab, "worktree">): ChangesRange[] => (tab.worktree ? ["base", "changes", "turn"] : ["changes", "turn"]);

/**
 * What a tab's Changes shows for the panel's view: the view itself when the tab offers it, and "Uncommitted" for
 * "Since base" on a tab without a worktree. The view is shared by every tab, so a worktree tab opened next still
 * shows Since base.
 */
export const changesRange = (view: CodeView, tab: Pick<Tab, "worktree">): ChangesRange | undefined =>
	view === "changes" || view === "turn" ? view : view === "base" ? (tab.worktree ? "base" : "changes") : undefined;

/** The two panes a window has besides its tabs: the side panel (code/browser/design) and the view of all of pine. */
export type Beside = "code" | "view";

/** The items of the layout (dock.ts) that are those panes; every other item is a tab's id. */
export const PANE: Record<Beside, string> = { code: "@code", view: "@view" };
export const paneOf = (item: string): Beside | undefined => (item === PANE.code ? "code" : item === PANE.view ? "view" : undefined);
export type { DockItem };

/** Collects any non-chat tabs ("settings", "files", "events", "manual") present in a saved dock tree or activeItem. */
function nonChatTabsIn(kept: unknown, activeItem?: ActiveTabRef): NonChatTab[] {
	const out: NonChatTab[] = [];
	const seen = new Set<NonChatTab>();
	const add = (item: unknown) => {
		if (isNonChatTab(item) && !seen.has(item)) (seen.add(item), out.push(item));
	};
	const walk = (node: unknown, depth = 0) => {
		if (!node || typeof node !== "object" || Array.isArray(node) || depth > 24) return;
		const r = node as Record<string, unknown>;
		if (r.kind === "group" && Array.isArray(r.items)) for (const item of r.items) add(item);
		else if (r.kind === "split" && Array.isArray(r.children)) for (const child of r.children) walk(child, depth + 1);
	};
	walk(kept);
	add(activeItem);
	return out;
}
/** The share of the window a pane takes when it opens at the right. */
const CODE_SHARE = 0.36;
/** Where a page without the desktop app's main process keeps its arrangement. */
const DOCK_KEY = "pine.dock";
const CODE_DOCK_KEY = "pine.codeDock";
const localDock = (): unknown => {
	try {
		const raw = localStorage.getItem(DOCK_KEY);
		return raw ? JSON.parse(raw) : undefined;
	} catch {
		return undefined;
	}
};
const localCodeDock = (): unknown => {
	try {
		const raw = localStorage.getItem(CODE_DOCK_KEY);
		return raw ? JSON.parse(raw) : undefined;
	} catch {
		return undefined;
	}
};

/** Tailwind's `lg`: below it there is no room for groups side by side. There the window shows one tab at a time, and
 *  the side panel (CodePanel.tsx) and the view are sheets over it, one at a time. */
export const ROOM = "(min-width: 64rem)";

const MEDIA_KIND = (name: string): "image" | "video" | "audio" | undefined => (/\.(png|jpe?g|gif|webp)$/i.test(name) ? "image" : /\.(mp4|mov|webm|m4v)$/i.test(name) ? "video" : /\.(wav|mp3|m4a|ogg|flac|aiff?)$/i.test(name) ? "audio" : undefined);
export const mediaKind = MEDIA_KIND;

/**
 * A request answered by picking one of its choices, on the question card above the composer: what a
 * sign-in's flow asks to choose. It opens no approval dialog. (An agent's question is no request: it
 * is a call of its turn, `openQuestions`.)
 */
export const isPick = (req: Approval): boolean => Boolean(req.choices?.length);

/** One waiting item docked in a tab's inline composer rail: an approval, a secret/token request, a sign-in choice, or open questions. */
export type ComposerDockItem =
	| { id: string; kind: "approval" | "token" | "choice"; item: Of<"approval"> }
	| { id: "questions"; kind: "questions"; item: Of<"questions"> };

/**
 * A request that a yes or a no answers, with nothing to type, pick or open first. Several of these
 * that wait in one tab are asked in one dialog, as a list; any other has a dialog of its own.
 */
export const isPlain = (req: Approval): boolean => !isPick(req) && !req.inputs?.length && req.tool !== "sign_in";

export type DraftLoop = "goal" | "swarm" | "board-task";

/** Purely in-memory setup for an unsent conversation draft; nothing is persisted to the daemon or Git until the first prompt. */
export interface DraftSetup {
	/** Selected folder (`undefined` = Agent workspace). */
	folder?: string;
	/** Whether `folder` is inside a Git repository (read-only probe). */
	repo?: boolean;
	/** Top-level Git repository path when `repo` is true. */
	repoRoot?: string;
	/** Currently checked-out branch of the repo, if not detached. */
	head?: string;
	/** True when the repo is in a detached HEAD state. */
	detached?: boolean;
	/** Available branches probed from the repo. */
	branches: string[];
	/** True while probing Git branches for `folder`. */
	probing?: boolean;
	/** Whether to create a Git worktree on first prompt (only meaningful when `repo` is true). */
	worktree: boolean;
	/** Selected base branch/ref to branch the worktree from (defaults to `head`). */
	base?: string;
	/** Optional Work mode (`"goal"`, `"swarm"`, or `"board-task"`), shown as an attached strip above the composer. */
	loop?: DraftLoop;
	/** Optional target zone (`"pinned"` or custom zone id) when opened from inside a zone so the draft stays in that zone and persists there on first prompt. */
	zone?: string;
	/** True once the owner opened a page in this draft's built-in browser before sending the first prompt. */
	browserUsed?: boolean;
}

export interface DraftOptions {
	agent?: string;
	folder?: string;
	worktree?: boolean;
	base?: string;
	loop?: DraftLoop;
	zone?: string;
	/** Reuse an identical untouched blank draft when true (default true). */
	reuse?: boolean;
	/** When true, fall back to the repo's HEAD/default branch if `base` no longer exists. */
	validateBase?: boolean;
	/** Optional initial text pre-filled in the composer (never auto-sent). */
	draft?: string;
}

function firstQueued(queue: Map<number, QueuedTask> | undefined): QueuedTask | undefined {
	if (!queue?.size) return undefined;
	let best: QueuedTask | undefined;
	for (const q of queue.values()) {
		if (!best || q.position < best.position || (q.position === best.position && q.since < best.since)) best = q;
	}
	return best;
}

/** The same queue position is shown on a task, its conversation and the side bar. */
function queuedTask(p: Partial<QueuedTask>, ts: number): QueuedTask {
	return {
		task: Number(p.task),
		agent: String(p.agent ?? ""),
		session: String(p.session ?? ""),
		kind: String(p.kind ?? "prompt"),
		position: Number(p.position) || 1,
		waiting: Number(p.waiting) || 1,
		active: Number(p.active) || 0,
		max: Number(p.max) || 1,
		...(typeof p.model === "string" ? { model: p.model } : {}),
		since: typeof p.since === "number" ? p.since : ts || Date.now(),
		...(typeof p.parent === "number" ? { parent: p.parent } : {}),
		...(typeof p.label === "string" ? { label: p.label } : {}),
		...(p.origin?.agent && p.origin?.session ? { origin: { agent: p.origin.agent, session: p.origin.session } } : {}),
	};
}

/** Tools of the bundled app-control ("computer") server that inspect or operate an app/screen (excluding passive `apps` listing). */
export const COMPUTER_USE_TOOL = /(^|__|_)app_(open|snapshot|screenshot|press|set_text|menu|move|click|drag|scroll|type|key|input)$/;
/** Tools that always require frontmost focus / global HID input rather than background AX steering. */
const COMPUTER_FOREGROUND_TOOL = /(^|__|_)app_(move|drag|scroll|key|input)$/;

/** Active computer-use state while a tab's turn is driving an app on the owner's computer. */
export interface ComputerUseState {
	app?: string;
	tool: string;
	since: number;
	mode: "background" | "foreground";
}

/** One tab: a conversation, the work of one task, or the event log. */
export class Tab extends Model {
	id = uid();
	readonly createdAt = Date.now();
	kind: "chat" | "peer-chat" | "live-share" | "task" | "events" | "settings" | "manual" | "files" | "view";
	agent: string;
	session: string;
	/** Remote live share id when `kind === "live-share"`. */
	liveShareId?: string;
	/** Explicit reply target chosen via the composer pill or `@`-mention (`undefined` = this tab's own agent). */
	replyTarget?: PromptTarget;
	/** Direct peer chat fields when `kind === "peer-chat"`. */
	peerName?: string;
	peerAgent?: string;
	peerRemoteSession?: string;
	peerCanceled?: boolean;
	peerPendingSend?: boolean;
	peerMessageIds = new Set<string>();

	/** Session key used by Code Panel views (maps direct peer chats to their remote session or `main`). */
	get viewSession(): string {
		return this.kind === "peer-chat" ? (this.peerRemoteSession ?? "main") : this.session;
	}
	/** The folder chosen for an unsent draft, sent with every request of the Code Panel: pine is told of it with the first message. */
	get viewFolder(): string | undefined {
		return this.draftSetup?.folder;
	}
	/** For a tab on one task. */
	task?: number;
	/** For a tab on one task: the task that started it, if one did. */
	parent?: number;
	baseDepth = 0;
	items: Item[] = [];
	loaded = false;
	/** Initial load failed (e.g. opened while offline): re-run `fill()` cleanly once reconnected. */
	loadFailed = false;
	/** Event stream dropped and resumed while this tab was inactive; catch up lazily on next `activate()`. */
	staleAfterReconnect = false;
	/** For a conversation that is still being read: what happened in it meanwhile, taken once its history stands (`Store.fill`). */
	held?: PineEvent[];

	roots = new Set<number>();
	/** Non-steered top-level owner reply tasks (`isOwnerQuestionReply`), matching daemon `ANSWERED_BY_MESSAGE`. */
	ownerTurns = new Set<number>();
	/** Steered owner reply tasks (`isOwnerQuestionReply`), by steered task id, with target turn and timestamp. */
	steeredOwnerReplies = new Map<number, { into: number; at: number }>();
	/** Individual questions explicitly answered or cancelled via API/Attention during this session, by turn task id -> `at` indices. */
	settledQuestions = new Map<number, Set<number>>();
	running = new Set<number>();
	/** Running ambient room turns whose Working indicator stays hidden until they actually stream text or call a tool. */
	silentRunning = new Set<number>();
	/** Present while this tab's active turn is operating or capturing an app on the owner's computer. */
	computerUse?: ComputerUseState;
	/** Remembers the last steered app after the turn finishes so the inline preview can settle on its final frame. */
	computerPreviewApp?: string;
	/** Owner toggled "Hide preview" for the inline app preview card in this tab. */
	computerPreviewHidden = false;
	/** Tasks of this tab waiting in a daemon limiter queue for a free model slot, by task id. */
	queued = new Map<number, QueuedTask>();
	awaiting: string[] = [];
	answers = new Map<number, Of<"answer">>();
	streamed = new Set<number>();
	said?: { task: number; item: Of<"answer"> };
	work?: Of<"work">;
	tools = new Map<string, Extract<Part, { p: "tool" }>>();
	thoughts = new Map<number, Extract<Part, { p: "thought" }>>();
	lastThought?: { task: number; part: Extract<Part, { p: "thought" }> };
	children = new Map<number, { agent: string; kind: string; label: string; running: boolean; parent?: number; speed?: Speed; part?: Extract<Part, { p: "child" }>; calls: Set<string> }>();
	approvals = new Map<string, Of<"approval">>();
	steps?: Of<"steps">;
	/** The turn whose questions' card the owner folded away (the chevron in the card's corner, `FoldButton`). The page's alone, not kept. */
	folded?: number;
	/** Which item is expanded in this tab's inline composer rail (`approval.id`, `"questions"`, or `""` when explicitly closed in multi-row mode). */
	dockOpen?: string;
	/** Whether this tab's inline composer rail is folded into its single-line summary bar. */
	dockFolded = false;
	/** Whether a rail with 4+ waiting items shows all rows instead of capping to 3. */
	dockShowAll = false;
	/** In-progress answers and active step for the turn's open `QuestionsCard` (shared with the composer chip tray). */
	questionDraft?: QuestionDraft;

	/** Temporary preview tab (italic title): replaced by the next preview open in its group until kept by any action. */
	preview = false;
	unread = false;
	startedAt = 0;
	toolCalls = 0;
	tokens = { input: 0, output: 0, cached: 0, reasoning: 0 };
	thinking = false;
	context?: number;
	contextTokens?: number;
	contextWindow?: number;
	/** Reported cost of the conversation (and last turn), when the model or ACP program supplies one. */
	cost?: CostUse;
	/** How much of the usage windows of its provider is used, where the provider has them (Claude, ChatGPT sign-ins). */
	quota?: Quota;
	cacheShare?: number;
	speed?: Speed;
	/** Live throughput for the status line: sums active leaf sub-tasks while running, otherwise this tab's own speed. */
	get liveSpeed(): Speed | undefined {
		if (!this.children.size) return this.speed;
		return aggregateSpeed(
			this.busy ? this.speed : undefined,
			[...this.children.entries()].map(([task, c]) => ({ task, parent: c.parent, running: c.running, speed: c.speed })),
		);
	}
	lastAnswer?: string;
	/** Pre-drafted follow-up reply suggested for the latest completed turn (shown as ghost text in the composer). */
	suggestedReply?: string;
	goal?: GoalInfo;
	/** The swarm started in this conversation with /swarm, as the daemon last reported it. */
	swarm?: SwarmInfo;
	folder?: string;
	/** Whether `folder` lies inside a git repository. */
	repo?: boolean;
	/** Protected-folder reason when `folder` requires bypass mode (e.g. pine's own code after a restart). */
	folderNeedsBypass?: string;
	workspace?: string;
	/** The model chosen for this conversation alone, if any (otherwise the agent's default). */
	model?: string;
	/** Why this conversation's own model cannot answer, when overridden. */
	modelProblem?: string;
	/** The reasoning level chosen for this conversation alone, if any (otherwise the agent's default). */
	reasoning?: string;
	/** The mode chosen for this conversation alone, if any (otherwise the agent's default). */
	mode?: AgentInfo["mode"];
	/** The worktree it works in, if it has one: its branch, base, checkout path, and parent repository. */
	worktree?: { branch: string; base: string; path: string; repo: string };
	/** Passive worktree/repo nudge detected while this conversation is still in the agent's workspace. */
	nudge?: WorktreeNudge;
	/** Present while this chat tab is an unsent lazy draft (agent, folder, worktree, base branch, group, goal/swarm are editable in memory). */
	draftSetup?: DraftSetup;
	/** In-flight read-only Git branch probe for `draftSetup.folder`, awaited before first-prompt materialization. */
	draftProbe?: Promise<void>;
	/** Monotonic counter so stale async folder probes never overwrite a newer selection. */
	draftProbeSeq = 0;
	/** True while a draft tab is materializing its folder/worktree/overrides on first submit. */
	starting = false;
	programs: Program[] = [];
	/** Whether `programs` has been read once, so an empty list is told apart from one not read yet. */
	programsRead = false;
	/** Keep polling for a few seconds after a turn ends, in case a leftover process finishes starting or its shell finishes exiting. */
	programsWatchUntil = 0;
	/** The boards this conversation can use, its own first, and a count that rises when one of them changed. */
	boards: BoardBrief[] = [];
	boardTick = 0;
	boardAsked = 0;
	/** Board id requested when opened directly from the Work lens. */
	boardPicked?: number;
	stopped?: { at: number; waiting: number; spared: Set<number> };
	pauseNoted = false;

	// the composer
	readonly draftModel = new Model();
	/** Touched on streaming delta/thinking tokens so only the active streaming row re-renders instead of the entire conversation. */
	readonly streamModel = new Model();
	draft = "";
	attachments: Attachment[] = [];
	quotes: Quote[] = [];
	references: SentReference[] = [];
	/** Explicit `@`-referenced Design artboards attached in this tab's composer. */
	designRefs: SentDesignChip[] = [];
	replying?: number;
	bookmarks: Bookmark[] = [];
	/** The conversation's live Design pane state (open artboards, selected element, pinned annotations). */
	design: DesignState = { ...EMPTY_DESIGN, files: [], pins: [] };
	canvas: CanvasSessionState = { ...EMPTY_CANVAS_STATE, items: [] };
	/** Incremented when the Design pane should jump to & pulse a specific workspace, frame, or element. */
	designFocus?: { workspace?: string; scope?: DesignScope; file?: string; kind?: DesignTouch["kind"]; nodeId?: string; selector?: string; lines?: { start: number; end: number }; seq: number };
	/** Live `DesignTouch[]` recorded per running task before its final answer settles. */
	designTouchesByTask = new Map<number, DesignTouch[]>();
	/** Live agent instruction-file updates recorded per running task before its final answer settles. */
	memoryUpdatesByTask = new Map<number, MemoryUpdate[]>();
	/** Incremented only when the agent itself updates design state (never on owner selection/pin clicks). */
	designAgentTick = 0;
	stashes: Stash[] = [];
	inputs: string[] = [];
	files = new Set<string>();
	private lastHasDraft = false;
	/** Notified when composer draft content changes; `flipped` is true only when `hasDraft` transitions false <-> true. */
	onDraftChange?: (tab: Tab, flipped: boolean) => void;

	syncDraftState(): void {
		this.lastHasDraft = this.hasDraft;
	}

	touchDraft(): void {
		if (this.preview) {
			this.preview = false;
			this.touch();
		}
		this.draftModel.touch();
		const now = this.hasDraft;
		const flipped = now !== this.lastHasDraft;
		this.lastHasDraft = now;
		if (flipped) this.touch();
		this.onDraftChange?.(this, flipped);
	}

	// the event log
	log: PineEvent[] = [];
	logFilter = "";
	/** Whether the log's first fetch is still out (Events draws skeleton lines), and why it failed when it did. */
	logLoading = false;
	logError?: string;

	// the panel beside it
	codeTick = 0;
	/** URL currently being opened by showInBrowser so BrowserView shows loading state and polls immediately. */
	browserOpening?: string;
	/** Monotonic counter guarding overlapping showInBrowser calls. */
	browserOpenSeq = 0;
	/** Latest BrowserState returned by showInBrowser so BrowserView applies it without an extra GET roundtrip. */
	browserState?: BrowserState;
	/** Code blocks the owner ran from an answer, waiting for the terminal to type them (Terminal.tsx). */
	runs: string[] = [];
	/** Open terminal tabs for this conversation (Terminal.tsx). */
	terminalTabs?: Array<{ id: string; num: number; title?: string }>;
	/** Active terminal tab id for this conversation. */
	terminalActive?: string;
	/** Next tab number to assign when opening a new terminal tab. */
	terminalNext = 1;

	constructor(kind: Tab["kind"], agent: string, session: string) {
		super();
		this.kind = kind;
		this.agent = agent;
		this.session = session;
	}

	/** What the tab is in the window's layout (dock.ts): an id that a rename does not change. */
	get item(): string {
		return `t${this.id}`;
	}

	get key(): string {
		return this.kind === "chat" || this.kind === "peer-chat" ? `${this.agent}:${this.session}` : this.kind === "live-share" ? `live:${this.liveShareId ?? this.session}` : this.kind === "task" ? `task:${this.task}` : this.kind;
	}

	get busy(): boolean {
		for (const id of this.running) if (!this.silentRunning.has(id)) return true;
		return false;
	}

	get isDraft(): boolean {
		return this.draftSetup !== undefined;
	}

	get isQueued(): boolean {
		return this.queued.size > 0;
	}

	/** The task of this tab closest to the front of its waiting line, if any. */
	get firstQueued(): QueuedTask | undefined {
		return firstQueued(this.queued);
	}

	get drafted(): boolean {
		return !!(this.draft.trim() || this.attachments.length || this.quotes.length || this.references.length || this.designRefs.length);
	}

	/** Whether this tab holds any unsent draft content (active composer input or stashed drafts). */
	get hasDraft(): boolean {
		return this.drafted || this.stashes.length > 0;
	}

	/** Add a referenced Design artboard chip to this tab's composer, rejecting duplicates and over-limit additions. */
	addDesignRef(ref: SentDesignChip): boolean {
		if (this.kind !== "chat") return false;
		const sc = ref.scope ?? "agent";
		if (this.designRefs.some((r) => r.workspace === ref.workspace && (r.scope ?? "agent") === sc && r.file === ref.file)) return false;
		if (this.designRefs.length >= MAX_DESIGN_CHIPS) return false;
		this.designRefs.push({ ...ref, kind: "frame" });
		this.touchDraft();
		return true;
	}

	removeDesignRef(workspace: string | undefined, file: string, scope?: DesignScope): void {
		const before = this.designRefs.length;
		this.designRefs = this.designRefs.filter((r) => !(r.workspace === workspace && r.file === file && (scope === undefined || (r.scope ?? "agent") === scope)));
		if (this.designRefs.length !== before) this.touchDraft();
	}

	/** Add a referenced conversation chip to this tab's composer, rejecting self, untrusted (`~u`), duplicates, and over-limit additions. */
	addReference(ref: SentReference): boolean {
		if (this.kind !== "chat") return false;
		if (ref.agent === this.agent && ref.session === this.session) return false;
		if (isUntrustedSession(ref.session)) return false;
		if (this.references.some((r) => sameReference(r, ref))) return false;
		if (this.references.length >= MAX_REFERENCES) return false;
		this.references.push({ ...ref });
		this.touchDraft();
		return true;
	}

	removeReference(agent: string, session: string): void {
		const before = this.references.length;
		this.references = this.references.filter((r) => !(r.agent === agent && r.session === session));
		if (this.references.length !== before) this.touchDraft();
	}

	stash(): boolean {
		if (!this.drafted) return false;
		this.stashes.unshift({ id: ++stashIds, at: Date.now(), draft: this.draft, attachments: this.attachments, quotes: this.quotes, references: this.references, designRefs: this.designRefs });
		this.draft = "";
		this.attachments = [];
		this.quotes = [];
		this.references = [];
		this.designRefs = [];
		this.replying = undefined;
		this.touchDraft();
		return true;
	}

	unstash(id: number): void {
		const i = this.stashes.findIndex((s) => s.id === id);
		if (i < 0) return;
		const [taken] = this.stashes.splice(i, 1);
		this.stash();
		this.draft = taken.draft;
		this.attachments = taken.attachments;
		this.quotes = taken.quotes;
		this.references = taken.references ?? [];
		this.designRefs = taken.designRefs ?? [];
		this.touchDraft();
	}

	dropStash(id: number): void {
		const at = this.stashes.findIndex((s) => s.id === id);
		if (at < 0) return;
		const [removed] = this.stashes.splice(at, 1);
		for (const file of removed.attachments) if (file.preview) URL.revokeObjectURL(file.preview);
		this.touchDraft();
	}

	/** Put a path beside the draft, under the shortest name that no other attachment has, and return how the text names it. */
	addPath(path: string): string {
		const had = this.attachments.find((a) => a.path === path);
		if (had) return mentionOf(had);
		const parts = path.split(/[\\/]+/).filter(Boolean);
		let name = path;
		for (let n = 1; n <= parts.length; n++) {
			const tail = parts.slice(-n).join("/");
			if (this.attachments.some((a) => a.name === tail)) continue;
			name = tail;
			break;
		}
		const item: Attachment = { name, size: 0, data: "", path };
		this.attachments.push(item);
		this.touchDraft();
		return mentionOf(item);
	}

	/** Take a path away again, and its name out of the text. */
	removePath(item: Attachment): void {
		const segs = splitNamed(this.draft, this.attachments);
		this.draft = segs.map((seg, i) => (seg.path === item.path ? "" : i && segs[i - 1].path === item.path ? seg.text.replace(/^ /, "") : seg.text)).join("");
		this.attachments = this.attachments.filter((a) => a !== item);
		this.touchDraft();
	}

	/** A text of this draft with its short names written out as the paths they stand for. */
	withPaths(text: string): string {
		return splitNamed(text, this.attachments).map((seg) => (seg.path ? pathMention(seg.path) : seg.text)).join("");
	}

	/** The text to send: paths written out, and those it does not name at its end. They are no attachments from here on. */
	takePaths(text: string): string {
		const named = new Set(splitNamed(text, this.attachments).flatMap((seg) => seg.path ?? []));
		const rest = this.attachments.flatMap((a) => (a.path && !named.has(a.path) ? [pathMention(a.path)] : []));
		const whole = [this.withPaths(text), rest.join(" ")].filter((s) => s.trim()).join(" ");
		this.attachments = this.attachments.filter((a) => !a.path);
		return whole;
	}

	/** Paths written out in the draft (a message taken back, an earlier input) become short names with their chips again. */
	foldPaths(): boolean {
		const segs = splitPaths(this.draft);
		if (!segs.some((seg) => seg.path)) return false;
		this.draft = segs.map((seg) => (seg.path ? this.addPath(seg.path) : seg.text)).join("");
		this.touchDraft();
		return true;
	}

	/** Insert an `@` reference (an attached file's, a path's) at the caret (or end) with single-space boundaries, returning the new caret position. */
	insertMention(token: string, start = this.draft.length, end = start): number {
		const from = Math.max(0, Math.min(start, this.draft.length));
		const to = Math.max(from, Math.min(end, this.draft.length));
		if (!token) return to;
		let before = this.draft.slice(0, from);
		const after = this.draft.slice(to);
		// Replacing a lone `@` just typed before clicking avoids `@ @foo.png`.
		if (/(?:^|\s)@$/.test(before)) before = before.slice(0, -1);
		const lead = before && !/\s$/.test(before) ? " " : "";
		const trail = after && /^\s/.test(after) ? "" : " ";
		this.draft = `${before}${lead}${token}${trail}${after}`;
		this.touchDraft();
		return before.length + lead.length + token.length + trail.length;
	}

	/** Insert an `@` reference to an attached file at the caret (or end) with single-space boundaries, returning the new caret position. */
	mentionAttachment(name: string, start = this.draft.length, end = start): number {
		return this.insertMention(attachmentMention(name), start, end);
	}

	add<T extends Item["t"]>(item: Omit<Of<T>, "id" | "v"> & { t: T }): Of<T> {
		const made = { ...item, id: uid(), v: 0 } as unknown as Of<T>;
		// What the work going on does comes in above the messages that wait for it; a message that waits goes last.
		let at = this.items.length;
		if (!made.waits) while (at > 0 && this.items[at - 1].waits) at--;
		this.items.splice(at, 0, made);
		return made;
	}

	/** The last item that does not wait (and is not an ephemeral `/btw` aside): where the work going on stands. */
	get tail(): Item | undefined {
		return this.items.findLast((it) => !it.waits && it.t !== "btw");
	}

	note(text: string, tone: Tone = "muted", more: Partial<Of<"note">> = {}): Of<"note"> {
		return this.add({ t: "note", tone, text, ...more });
	}

	remove(item: Item): void {
		const at = this.items.indexOf(item);
		if (at >= 0) this.items.splice(at, 1);
	}

	clear(): void {
		this.items = [];
		for (const live of [this.roots, this.ownerTurns, this.steeredOwnerReplies, this.settledQuestions, this.running, this.queued, this.answers, this.streamed, this.tools, this.thoughts, this.children, this.approvals, this.designTouchesByTask, this.memoryUpdatesByTask]) live.clear();
		this.awaiting = [];
		this.work = this.said = this.lastThought = this.steps = this.folded = this.questionDraft = this.suggestedReply = undefined;
		this.thinking = false;
	}
}

const STOP_GRACE = 3000;
/** What the gate says of a pine that answered with no agent at all, until one is made there. */
const NO_AGENTS = "This pine has no agents.";

/** The main agent's conversation that sets pine up ("Onboarding", src/setup/). */
export const SETUP = "setup";
/** Kept once the home-screen suggestion was made, so that it is never made again. */
const HOME_SCREEN_KEY = "pine.homeScreen";
let named = 0;
/** A name for a new conversation: when it was made, and never the same twice (two asked for in one millisecond are two). */
const sessionName = () => `s${(named = Math.max(Date.now(), named + 1)).toString(36)}`;
/** What a tab has not sent yet, to go with it into another window; nothing when it has nothing. */
const draftOf = (tab: Tab): WindowDraft | undefined =>
	tab.draft.trim() || tab.attachments.length || tab.quotes.length || tab.references.length
		? {
				draft: tab.draft,
				attachments: tab.attachments.map((a) => ({ name: a.name, size: a.size, data: a.data, ...(a.preview ? { preview: a.preview } : {}), ...(a.path ? { path: a.path } : {}) })),
				...(tab.quotes.length ? { quotes: tab.quotes.map((q) => ({ ...q })) } : {}),
				...(tab.references.length ? { references: tab.references.map((r) => ({ ...r })) } : {}),
			}
		: undefined;
/** What a conversation is told when it moves into a worktree. */
const worktreeNote = (made: WorktreeMade) =>
	`This conversation now works in the worktree ${made.branch} at ${tilde(made.path)}${made.base ? `, made from ${made.base}` : ""}. A worktree is a separate checkout, so the files of other conversations are not touched. Uncommitted changes stayed in the original folder.${made.copied.length ? ` Copied from .worktreeinclude: ${made.copied.join(", ")}.` : ""} To merge it back, use the folder chip.`;

/** Where the app's update of a newer release stands (`Store.updatePhase`), with what a view of it says. */
export type UpdatePhase = { phase: "waiting" | "ready" | "downloading" | "installing" | "link"; version: string; mine: string; url: string; reason?: string; interrupted?: boolean };

/** `loading`: the dialog is open while what it lists is still asked for, and draws skeleton lines. */
export type Picker = { title: string; loading?: boolean; items: Array<{ value: string; label: string; about?: string; tone?: Tone; /** Model ref (`provider/model`) to render its brand icon in the row. */ model?: string; /** Not shown: more it is found by in the search (`narrow`). */ words?: string }>; current?: string; done: (value: string | undefined) => void; placeholder?: string; free?: boolean; /** With `free`: the text it starts with, and how much of it is selected (a file's name without its extension). */ initial?: string; selected?: number };

const storedLens = (value: string | null | undefined): Lens => (isLens(value) ? value : DEFAULT_LENS);

/** A section's fold among the folded keys the window keeps. */
const sectionFold = (lens: Lens, key: string) => `section:${lens}:${key}`;

const ZONE_FOLD_PREFIX = "section:all:zone:";
/** Fold key in `Store.folded` for a top-level sidebar zone (`"pinned"`, `"archive"`, or a custom zone id). */
const zoneFoldKey = (id: string) => (id === "pinned" || id === "archive" ? sectionFold("all", id) : `${ZONE_FOLD_PREFIX}${id}`);
/** Zone id (`"pinned"`, `"archive"`, or custom zone id) when `key` is a top-level zone fold key, else `undefined`. */
const zoneIdFromFoldKey = (key: string): string | undefined => {
	if (key === "section:all:pinned") return "pinned";
	if (key === "section:all:archive") return "archive";
	if (key.startsWith(ZONE_FOLD_PREFIX)) {
		const id = key.slice(ZONE_FOLD_PREFIX.length);
		if (id && !id.includes("/")) return id;
	}
	return undefined;
};

/** Ephemeral sections (`"ephemeral"` or `".../ephemeral"`) start folded; `folded` records keys toggled away from their default. */
const isEphemeralSection = (key: string) => key === "ephemeral" || key.endsWith("/ephemeral");

/** How the side bar's list is shown, as it is kept with the window: each lens's group-by and filters, and the agents shown. */
interface SideView {
	grouped?: Record<string, string>;
	/** "last:down", "name:up" and the like. */
	sorted?: Record<string, string>;
	filtered?: Record<string, string[]>;
	shown?: string[];
}

/** The lens views a window starts with: for each lens (and each single agent's view of it) the group-by, sort and filters that were kept, where the lens has them. */
function storedLensViews(kept: SideView | undefined): Record<string, LensView> {
	const views = freshLensViews();
	const keys = new Set<string>([...LENSES, ...Object.keys(kept?.grouped ?? {}), ...Object.keys(kept?.sorted ?? {}), ...Object.keys(kept?.filtered ?? {})]);
	for (const key of keys) {
		const lens = viewKeyLens(key);
		if (!lens) continue;
		const group = parseGroupBy(lens, kept?.grouped?.[key]);
		const filters = (kept?.filtered?.[key] ?? []).filter((f): f is Filter => (FILTERS[lens] as readonly string[]).includes(f));
		const sort = parseSort(kept?.sorted?.[key]);
		const view: LensView = { ...(group ? { group } : {}), ...(sort ? { sort } : {}), filters };
		if (isLens(key) || view.group || view.sort || view.filters.length) views[key] = view;
	}
	return views;
}

/** Parse a JSON value from localStorage safely, falling back when missing or malformed. */
function localJson<T>(key: string, fallback: T, valid: (v: unknown) => v is T): T {
	try {
		const raw = localStorage.getItem(key);
		if (!raw) return fallback;
		const parsed: unknown = JSON.parse(raw);
		return valid(parsed) ? parsed : fallback;
	} catch {
		return fallback;
	}
}
const isPlainObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");
const isStringRecord = (v: unknown): v is Record<string, string> => isPlainObject(v) && Object.values(v).every((x) => typeof x === "string");

/** What a page outside the app (the web client, the phone) kept of the side bar's view. */
const storedSideView = (): SideView => localJson("pine.sideView", {} as SideView, (v): v is SideView => isPlainObject(v));

const ENV_SIDEBARS_KEY = "pine.envSidebars";
const MAX_ENV_SIDEBARS_BYTES = 12_000;
const ENV_DRAFTS_KEY = "pine.envDrafts";
const MAX_PERSISTED_DRAFTS_PER_ENV = 100;
const MAX_PERSISTED_DRAFT_CHARS = 16_384;

/** Per-environment sidebar configs kept in localStorage outside desktop Electron (`host ?? ""` -> `EnvSidebar`). */
const storedEnvSidebars = (): Record<string, unknown> => localJson(ENV_SIDEBARS_KEY, {} as Record<string, unknown>, isPlainObject);

type KeptDraft = { draft: string; attachments: Attachment[]; quotes: Quote[]; references?: SentReference[]; designRefs?: SentDesignChip[]; stashes?: Stash[]; at?: number };
type StoredStash = { at: number; draft: string; quotes?: Quote[]; references?: SentReference[]; designRefs?: SentDesignChip[] };
type StoredDraft = { draft: string; quotes?: Quote[]; references?: SentReference[]; designRefs?: SentDesignChip[]; stashes?: StoredStash[]; at: number };

function hasDraftContent(d?: { draft?: string; attachments?: readonly unknown[]; quotes?: readonly unknown[]; references?: readonly unknown[]; designRefs?: readonly unknown[]; stashes?: readonly unknown[] }): boolean {
	if (!d) return false;
	return Boolean(d.draft?.trim() || d.attachments?.length || d.quotes?.length || d.references?.length || d.designRefs?.length || d.stashes?.length);
}

function trimDraftText(text: string): string {
	return text.length > MAX_PERSISTED_DRAFT_CHARS ? text.slice(0, MAX_PERSISTED_DRAFT_CHARS) : text;
}

function serializeKeptDraft(d: KeptDraft, fallbackAt: number): StoredDraft | undefined {
	const draft = trimDraftText(d.draft ?? "");
	const quotes = d.quotes?.length ? d.quotes.map((q) => ({ ...q })) : undefined;
	const references = d.references?.length ? d.references.map((r) => ({ ...r })) : undefined;
	const designRefs = d.designRefs?.length ? d.designRefs.map((r) => ({ ...r })) : undefined;
	const stashes: StoredStash[] = [];
	for (const s of d.stashes ?? []) {
		const sDraft = trimDraftText(s.draft ?? "");
		const sQuotes = s.quotes?.length ? s.quotes.map((q) => ({ ...q })) : undefined;
		const sRefs = s.references?.length ? s.references.map((r) => ({ ...r })) : undefined;
		const sDesign = s.designRefs?.length ? s.designRefs.map((r) => ({ ...r })) : undefined;
		if (sDraft.trim() || sQuotes?.length || sRefs?.length || sDesign?.length) {
			stashes.push({
				at: typeof s.at === "number" ? s.at : fallbackAt,
				draft: sDraft,
				...(sQuotes ? { quotes: sQuotes } : {}),
				...(sRefs ? { references: sRefs } : {}),
				...(sDesign ? { designRefs: sDesign } : {}),
			});
		}
	}
	if (!draft.trim() && !quotes?.length && !references?.length && !designRefs?.length && !stashes.length) return undefined;
	return {
		draft,
		...(quotes ? { quotes } : {}),
		...(references ? { references } : {}),
		...(designRefs ? { designRefs } : {}),
		...(stashes.length ? { stashes } : {}),
		at: typeof d.at === "number" ? d.at : fallbackAt,
	};
}

function hydrateStoredDrafts(): Map<string, Map<string, KeptDraft>> {
	const out = new Map<string, Map<string, KeptDraft>>();
	if (typeof localStorage === "undefined") return out;
	const raw = localJson(ENV_DRAFTS_KEY, {} as Record<string, unknown>, isPlainObject);
	for (const [env, entries] of Object.entries(raw)) {
		if (!isPlainObject(entries)) continue;
		const map = new Map<string, KeptDraft>();
		for (const [key, value] of Object.entries(entries)) {
			if (!key.includes(":") || !isPlainObject(value)) continue;
			const draft = typeof value.draft === "string" ? value.draft : "";
			const quotes = Array.isArray(value.quotes) ? (value.quotes.filter((q) => isPlainObject(q) && typeof q.text === "string") as Quote[]) : [];
			const references = Array.isArray(value.references) ? (value.references.filter((r) => isPlainObject(r) && typeof r.agent === "string" && typeof r.session === "string") as SentReference[]) : [];
			const designRefs = Array.isArray(value.designRefs) ? (value.designRefs.filter((r) => isPlainObject(r) && typeof r.file === "string") as SentDesignChip[]) : [];
			const stashes: Stash[] = [];
			if (Array.isArray(value.stashes)) {
				for (const item of value.stashes) {
					if (!isPlainObject(item)) continue;
					const sDraft = typeof item.draft === "string" ? item.draft : "";
					const sQuotes = Array.isArray(item.quotes) ? (item.quotes.filter((q) => isPlainObject(q) && typeof q.text === "string") as Quote[]) : [];
					const sRefs = Array.isArray(item.references) ? (item.references.filter((r) => isPlainObject(r) && typeof r.agent === "string" && typeof r.session === "string") as SentReference[]) : [];
					const sDesign = Array.isArray(item.designRefs) ? (item.designRefs.filter((r) => isPlainObject(r) && typeof r.file === "string") as SentDesignChip[]) : [];
					if (sDraft.trim() || sQuotes.length || sRefs.length || sDesign.length) {
						stashes.push({
							id: ++stashIds,
							at: typeof item.at === "number" ? item.at : Date.now(),
							draft: sDraft,
							attachments: [],
							quotes: sQuotes,
							references: sRefs,
							designRefs: sDesign,
						});
					}
				}
			}
			const kept: KeptDraft = {
				draft,
				attachments: [],
				quotes,
				...(references.length ? { references } : {}),
				...(designRefs.length ? { designRefs } : {}),
				...(stashes.length ? { stashes } : {}),
				...(typeof value.at === "number" ? { at: value.at } : {}),
			};
			if (hasDraftContent(kept)) map.set(key, kept);
		}
		if (map.size) out.set(env, map);
	}
	return out;
}

/** The page of the web client and the mobile app, whose way to pine is often slow: it reads what is in front first, and the rest one after another. */
const SPARING = typeof bridge.windowLayout !== "function";

/** The app as a whole. */
export class Store extends Model {
	service: ServiceState = { status: "starting" };
	/**
	 * Whether the bridge has said what it is (`bridge.state()`): until then `service`, `local` and `canPair` are only
	 * defaults, and the first screen draws a skeleton rather than a screen it would leave a frame later.
	 */
	stateRead = false;
	/** Why the agents of the pine that answered could not be loaded, until they are asked again: the gate says it and offers to try again. */
	loadError?: string;
	/** Once the client has stopped on the Gate (offline error, no machine, or agent load error), stay in the Gate across retries instead of bouncing into the workspace shell. */
	stayInGate = false;
	/** Section shown in Settings while waiting for the first daemon load, without overwriting the owner's saved `section`. */
	private waitingSection?: string;
	connected = false;
	/** Whether the event stream dropped at least once after the workspace opened, so reconnect catches up missed turns and approvals. */
	private lostConnection = false;
	/** Non-blocking connection status phase with hysteresis (grace before showing, hidden cleanly on reconnect). */
	connectionBanner: "hidden" | "reconnecting" | "offline" = "hidden";
	private connGraceTimer?: ReturnType<typeof setTimeout>;
	private lastReadyLabel?: { host?: string; label?: string };
	/** Tabs whose connection dropped again while a catch-up was already in flight, so one more catch-up runs when it finishes. */
	private catchUpAgain = new Set<Tab>();
	/** Conversations still to be read, behind the one in front (`readRest`). */
	private toRead = new Map<Tab, () => Promise<unknown>>();
	private readingRest = false;
	prefs: Prefs = { keepRunning: false, hosts: [], notify: true, updates: true, worktreeByDefault: true, sidebarLayout: "curved", hoverPreviews: true, openLinks: "pine" };
	/** The themes in the themes folder of pine's home, and the one in force (`ui.theme`, pmndre when none is chosen). */
	themes: ThemeEntry[] = [];
	/** Whether `refreshThemes` has answered once, read or not: Settings draws skeletons until then. */
	themesRead = false;
	theme = "pmndre";
	/** How a running turn's tool calls show (`ui.toolCalls`, `workShown`). */
	toolCalls: ToolCallsMode = "standard";
	/** Whether ghost follow-up reply suggestions are enabled (`defaults.replySuggestions`). */
	replySuggestions = true;
	/** Whether unnamed owner conversations are auto-titled (`defaults.chatTitles`). */
	chatTitles = true;
	/** Embedded Electron browser audio/mute state per conversation (`"agent:session"`), local pine only. */
	browserAudio: BrowserAudioMap = {};
	platform = "darwin";
	/** Whether there is a "this computer" whose pine the app can use: not under a bridge that only reaches other machines (`AppState.local`). */
	local = true;
	/** Whether machines can be added as user@host: not where the bridge reaches only computers paired by their code (`AppState.canAddHost`). */
	canAddHost = true;
	/** Whether a computer can be paired with by its link: only where the bridge says so, the web client on a deployment with the meeting service (`AppState.canPair`). */
	canPair = false;
	/** Whether the page offers "Open Pine on this computer" (`AppState.canOpenApp`): the web client in a browser on a computer. */
	canOpenApp = false;
	/** The host of the service machines are reached through, named beside them (`AppState.serviceHost`): the web client's deployment only. */
	serviceHost?: string;
	/** The view of the machines the owner chose with the link to SSH or the back control (`machinesView`): for this visit only, never kept. */
	machinesChosen?: MachinesViewName;
	/** The last pairing with a computer ended without one: the first screen says so above the bridge's reason. */
	pairFailed = false;
	/** The suggestion to add the web client to the home screen, shown once after a first pairing where that keeps the browser's key. */
	homeScreen = false;
	/**
	 * A pairing link pasted by the owner or handed in by the app (`onPairLink`), waiting for the owner's
	 * yes in the page: nothing of it reaches the computer before that yes (`confirmPair`).
	 */
	pairAsk?: PairLink & { link: string };
	/**
	 * Content shared into Pine from another app on mobile (`onShare`), waiting for the owner to pick
	 * an agent or conversation (`applyShare`), or to land automatically when Direct Share named one.
	 */
	pendingShare?: IncomingShare;
	/** True while reading shared file bytes from the native cache into the destination composer. */
	applyingShare = false;
	private lastShareTargets = "";
	private shareFiles = new Map<string, Promise<string | undefined>>();
	/**
	 * The pairing the Add a device dialog shows (Browser access, `DevicePairing.tsx`): opened from
	 * Settings, the menu or the Dock, or by the main process for `pine://pair`. None: the dialog is closed.
	 */
	devicePairing?: { link: string; expires: string; asked?: boolean; seen?: boolean };
	/** Whether the bridge pairs from a link in the owner's hand (`pair`: the mobile app's), not from its address by itself (the web client's). */
	pairsFromHand = false;
	/** The owner ended the open pairing: how it ends is then no failure to say. */
	private pairCancelled = false;
	focused = true;
	versions = { app: "", electron: "" };
	/** Whether this app asks for a newer one at all: an app from a checkout is no release and does not. */
	updates = false;
	/** What GitHub said about a newer app, once it said something. */
	update?: Update;
	/** The dialog that says there is a newer app, after the owner asked. */
	updateAsk = false;
	updateLooking = false;
	/** Whether this app updates itself (`AppState.selfUpdate`): it then offers "Restart to update" once an update is ready. */
	selfUpdate = false;
	/** "Restart when they are done" was chosen: the update is installed once no conversation is at work. */
	updateWhenDone = false;
	/** The pine home the app was told to use, when it is not the usual one. */
	home?: string;

	agents: AgentInfo[] = [];
	/** Paired peers status & cached remote agents (`<agent>@<peer>`) for Settings > Peers and AgentPicker. */
	peersStatus?: PeersStatus;
	peerAgents: RemoteTargetEntry[] = [];
	peerChats: DirectPeerChatSummary[] = [];
	peerLanRequests: PeerLanRequest[] = [];
	peerLanOutgoing: PeerLanOutgoing[] = [];
	/** Active P2P live references keyed by `"agent:session"` (or `"agent:"` for agent-level shares). */
	shares = new Map<string, ConversationShareSummary>();
	/** Remote live references redeemed by this Pine (guest rooms and invited remote agents). */
	remoteShares: RemoteShareSummary[] = [];
	/** Local display name advertised to hosts when participating in a shared room or asking an invited remote agent. */
	guestDisplayName = "";
	/** Live snapshot per redeemed remote share id, updated from P2P stream events. */
	liveShareSnapshots = new Map<string, GuestShareSnapshot>();
	/** Live shared Design snapshot per redeemed remote share id. */
	liveShareDesigns = new Map<string, SharedDesignSnapshot | null>();
	/** Live synchronized room boards per redeemed owner-peer remote share id. */
	liveShareBoards = new Map<string, BoardBrief[]>();
	/** Monotonic tick bumped whenever a remote share's room board changes (live push or refresh). */
	liveShareBoardTick = new Map<string, number>();
	/** Latest pushed Canvas event per room key (`"agent:session"` or `"live:<id>"`). */
	canvasEvents = new Map<string, { seq: number; event: CanvasUpdateEvent }>();
	/** Latest agent `canvas.run` RPC request per owner conversation key (`"agent:session"`). */
	canvasRuns = new Map<string, { seq: number; canvasId: string; runId: string; code: string }>();
	private canvasEventSeq = 0;
	/** Live A2A v1.0 tasks observed or triggered per remote share id (newest first). */
	liveShareA2ATasks = new Map<string, A2ATask[]>();
	/** Remote share ids currently connecting over WebRTC. */
	liveShareConnecting = new Set<string>();
	/** Temporary tab ids currently redeeming a pasted live share link over WebRTC. */
	liveShareJoining = new Set<string>();
	private redeemingLiveLinks = new Map<string, Tab>();
	/** Last connection error per remote share id. */
	liveShareErrors = new Map<string, string>();
	/** Ephemeral shared-room presence (`typing`, `seen`, `working` room agents, and live `cursors`) keyed by `"agent:session"` or `"live:<id>"`. */
	roomPresence = new Map<
		string,
		{
			typing: Map<string, ShareTypingState>;
			seen: Map<string, ShareSeenState>;
			working: Map<string, ShareAgentWorkingState>;
			cursors: Map<string, SurfaceCursor>;
			cursorsList: SurfaceCursor[];
		}
	>();
	private readonly emptyCursors: SurfaceCursor[] = [];
	private presenceCleanTimer?: number;
	private typingSentAt = new Map<string, number>();
	private seenSentMax = new Map<string, number>();
	sharesEnabled = false;
	sharesWebrtc = false;
	/** Session-only cache of freshly created invite links (for re-copying from the popover; daemon stores hashes only). */
	lastCreatedInviteLinks = new Map<string, string>();
	/** All skills known to the daemon, kept fresh for `/skill:` composer autocomplete. */
	skills: Skill[] = [];
	skillsLoaded = false;
	/** Conversation-scoped skills (including `.agents/skills` and `.claude/skills` from an opened folder), keyed by `agent\0session\0folder`. */
	private tabSkills = new Map<string, Skill[]>();
	private skillsEpoch = 0;
	tabs: Tab[] = [];
	active?: Tab;
	conversations = new Map<string, Conversation[]>();
	taints = new Map<string, string>();
	sessionModes = new Map<string, string>();
	bypassWhenTainted = false;
	pins = new Set<string>();
	/** Cross-agent custom sidebar zones (generalizing Pinned), as kept by the daemon. */
	zones: Zone[] = [];
	pinnedAt = 0;
	zoneOrderRaw: string[] = [];
	/** Conversations placed in the built-in Archive zone ("agent:session" -> archivedAt ms). */
	archived = new Map<string, number>();

	/** The page the settings tab shows, and the agent whose page is open there. */
	section = "models";
	settingsAgent?: string;
	/** What the search of Settings (or the palette) picked on that page: the element to show, the tab inside the page, and the words for the page's own search. Taken once the page shows it. */
	settingsFind?: { find?: string; filter?: string; tab?: string };
	/** Where the Manual tab stands: a chapter, the section in it to show (its top without one), the row of a table in it; `n` rises with each move. */
	manualAt: { chapter: string; section?: string; row?: string; n: number } = { chapter: "pine", n: 0 };
	/** Whether the dialog that makes a new agent is open: over whatever is in front, from the side bar's agent picker and from Settings > Agents. */
	newAgent = false;
	lens: Lens = storedLens(localStorage.getItem("pine.lens"));
	/** The agents the side bar shows (none means all of them), shared across every lens, kept with the window. */
	scope: string[] = [...(storedSideView().shown ?? [])];
	/** Each lens's group-by and filters (`LensView`), kept with the window like the agents shown: the side bar comes back as it was left. */
	lensViews: Record<string, LensView> = storedLensViews(storedSideView());
	/** The agent whose name or avatar is being changed in the side bar: on its own line where it has one, else at the picker (`agentLineShown`). */
	editingAgent?: { id: string; what: "rename" | "color" };
	/** Pinned projects and worktrees, by folder ("project:<folder>", "worktree:<path>"). */
	lensPins = new Set<string>(localJson("pine.lensPins", [] as string[], isStringArray));
	/** Pinned conversations are shown only in the Pinned zone and hidden from the list below. */
	pinnedOnlyHere = localStorage.getItem("pine.pinnedOnlyHere") === "true";
	/** Global default for newly created custom zones' `onlyHere` flag (updated when toggling "Only show in zones"; default true). */
	onlyShowInZones = localStorage.getItem("pine.onlyShowInZones") !== "false";
	/** Whether the populated Archive zone is shown at rest in the sidebar (default true; the drag-reveal drop well stays active when false). */
	showArchive = localStorage.getItem("pine.showArchive") !== "false";
	/** Whether ephemeral `_t...` sessions are shown in the sidebar list (default true). */
	showEphemeral = localStorage.getItem("pine.showEphemeral") !== "false";
	/** Ordered inline details shown on sidebar session rows (default `["git", "model"]`). */
	sessionDetails: SessionDetail[] = cleanSessionDetails(localJson("pine.sessionDetails", undefined as unknown, Array.isArray)) ?? [...DEFAULT_SESSION_DETAILS];
	/** User-defined sidebar exclusion rules (plain substring or `/regex/flags`). */
	hideRules: HideRule[] = cleanHideRules(localJson("pine.hideRules", [] as unknown[], Array.isArray));
	/** Latest native mobile push status (Android/iOS only), used by the one-time contextual opt-in primer. */
	pushStatus?: PushStatus;
	/** True while the mobile notification primer is requesting OS permission and registering the device. */
	pushPrimerBusy = false;
	/** True once the owner dismissed or completed the one-time mobile notification primer on this device. */
	pushPrimerDismissed = localStorage.getItem("pine.push.primer.dismissed") === "1";
	/** True once the owner dismissed the one-time neural voice pack primer on this device. */
	voiceModelPrimerDismissed = localStorage.getItem("pine.voice.primer.dismissed") === "1";
	/** True once the owner dismissed or completed the one-time wake-word ("Hey Pine") primer on this device. */
	wakeWordPrimerDismissed = localStorage.getItem("pine.wakeword.primer.dismissed") === "1";
	/** Chat tab key where the owner used dictation in this session, making the wake-word primer eligible. */
	wakeWordPrimerTabKey?: string;
	/** Per-zone view overrides ("pinned", "archive", or custom zone ids); absent means Global defaults is on. */
	zoneViews = new Map<string, { group: GroupBy[]; sort: Sort; filters: Filter[]; layout: SidebarLayout }>(
		Object.entries(localJson("pine.zoneViews", {} as Record<string, ZoneViewSaved>, (v): v is Record<string, ZoneViewSaved> => Boolean(v && typeof v === "object" && !Array.isArray(v)))).flatMap(([id, raw]) => {
			if (!raw || typeof raw !== "object" || raw.global === true) return [];
			const group = parseGroupBy("all", raw.group) ?? (["none"] as GroupBy[]);
			const sort = parseSort(raw.sort) ?? DEFAULT_SORT;
			const allowed = FILTERS.all as readonly Filter[];
			const filters = Array.isArray(raw.filters) ? raw.filters.filter((f): f is Filter => typeof f === "string" && allowed.includes(f as Filter)) : [];
			const layout: SidebarLayout = raw.layout === "flush" || raw.layout === "tree" || raw.layout === "curved" ? raw.layout : "flush";
			return [[id, { group, sort, filters, layout }] as const];
		}),
	);
	/** The names the owner gave folders in the side bar, by folder; a folder without one goes by its own name (`projectName`). */
	projectNames = new Map<string, string>(Object.entries(localJson("pine.projectNames", {} as Record<string, string>, isStringRecord)));
	/** The colors the owner gave sidebar collapsible sections (folders and groups), by section key (`#rrggbb`, clamped for readability). */
	sectionColors = new Map<string, string>(
		Object.entries(localJson("pine.sectionColors", {} as Record<string, string>, isStringRecord))
			.map(([k, v]) => [k, clampSectionColor(v)] as const)
			.filter((entry): entry is [string, string] => Boolean(entry[1])),
	);
	/** Project folder waiting to be scrolled into view in the list by folder. */
	pendingProjectReveal?: string;
	/** True while the native folder picker is open. */
	choosingFolder = false;
	/** Conversations in which an agent is at work right now, whether a tab shows them or not: "agent:session". */
	busy = new Map<string, Set<number>>();
	/** When the current turn of each busy conversation started (ms since epoch): "agent:session". */
	busySince = new Map<string, number>();
	/** Conversations with a turn waiting for a model slot in a daemon limiter, whether a tab shows them or not: "agent:session". */
	queued = new Map<string, Map<number, QueuedTask>>();
	/** Running child tasks (sub-agents and one-off delegated runs) keyed by task id, shown under their parent conversation in the side bar. */
	subtasks = new Map<number, ActiveSubtask>();
	/** Running background commands (`bash` with `background: true`) per conversation ("agent:session"). */
	backgrounds = new Map<string, BackgroundJob[]>();
	private backgroundsV = 0;
	/** Git summary per repository folder path, for the side bar. */
	gitFolders = new Map<string, GitBrief>();
	/** Git summary per worktree conversation ("agent:session"), compared against its base branch. */
	gitWorktrees = new Map<string, GitBrief>();
	private gitAsked = 0;
	private gitPending?: Promise<void>;
	/**
	 * What a conversation's last run left that the owner has not looked at, open in a tab or not: an answer
	 * (`unread`) or an error (`failed`). "agent:session"; it goes when that conversation is brought to the front.
	 */
	ended = new Map<string, "unread" | "failed">();
	/** What was said lately, in every conversation: for finding one by its words, and for naming one that has no name of its own. */
	said: Task[] = [];
	titles = new Map<string, string>();
	/** Tabs whose title the daemon has already resolved (even when empty, so they never flash a skeleton). */
	private titledTabs = new Set<string>();
	/** Whether what was said has been loaded once, so that the titles drawn from it are known. */
	titled = false;
	private saidAt = 0;
	private saidLater?: number;
	/** A conversation that is to open with something looked for in it. */
	pendingFind?: { key: string; query: string };
	/** Groups of conversations folded away in the side bar ("agent:group:name"). */
	folded = new Set<string>(localJson("pine.folded", [] as string[], isStringArray));
	/** Whether the side bar shows as a column in a wide window. Kept like its width, so that it is after a restart as it was left. */
	sidebar = localStorage.getItem("pine.sidebar") !== "hidden";
	/** Whether the narrow favorites icon rail beside the sidebar (or standalone beside content) is open. */
	favoritesRail = localStorage.getItem("pine.favoritesRail") === "shown";
	/** Owner-pinned shortcuts on the favorites rail (`undefined` until customized, so starter defaults can be derived). */
	favorites?: SidebarFavorite[] = (() => {
		try {
			const raw = localStorage.getItem("pine.favorites");
			return raw ? cleanFavorites(JSON.parse(raw)) : undefined;
		} catch {
			return undefined;
		}
	})();
	/** Ephemeral folder scope filter set when activating a folder or folder-scoped view from the favorites rail. */
	folderFilter?: string;
	/** Ephemeral sidebar view override while a saved view (`kind: "view"`) favorite is active, kept apart from per-agent/folder/All-agents `lensViews`. */
	private activeViewOverride?: { favId: string; lens: Lens; scope: string[]; folder?: string; view: LensView };
	/** Which part of the side panel is in front (its files, the browser, the terminal...). */
	codeView: CodeView = "files";
	/** Sub-view of the Files tab ("files" for Workspace, "artifacts" for Shared data), kept independent when split. */
	filesView: "files" | "artifacts" = "files";
	/** Internal split layout of the Code pane's own tool tabs (dock.ts). Kept with the window. */
	codeDock: dock.Node = defaultCodeDock("files");
	/** Focused split group inside the Code pane. */
	codeFocus?: string;
	/** Whether the Design canvas fills the entire window (ephemeral, never persisted). */
	designFullscreen = false;
	/** Monotonic focus request so AgentView jumps straight to a specific instruction file tab (e.g. `MEMORY.md`). */
	agentFileFocus?: { key: "instructions" | "soul" | "tooling" | "memory" | "rules"; seq: number };
	/** Last selected Changes range, restored when returning to Changes; defaults to Since base (Uncommitted outside a worktree). */
	lastChangesRange: ChangesRange = "base";
	/** Open file path in the Files view per conversation key ("agent:session") or "home" for the Files tab. */
	codeFiles = new Map<string, string>();
	/** Saved scroll positions in CSS pixels ("sidebar", "chat:<agent>:<session>", "file:<at>:<path>"). */
	scrolls = new Map<string, number>();
	private layoutSoon?: ReturnType<typeof setTimeout>;
	/**
	 * How the window's tabs and panes are arranged in a wide window: groups of tabs side by side and one above another
	 * (dock.ts). Its items are tabs' ids and the panes (`PANE`). Kept with the window, for the next start.
	 */
	dock: dock.Node = dock.group();
	/** The group last clicked into or brought to the front: where a new tab goes. */
	focus?: string;
	/** The conversation the side panel showed last: it follows the conversation in front, and stays when a tab that is none comes to the front. */
	private chatLast?: Tab;
	/** Side-panel view an agent asked to open while that conversation wasn't `codeTab`, opened once the owner activates it. */
	private pendingCodeViews = new Map<string, CodeView>();
	/** Tabs in the order they were last brought to the front, the most recent last. */
	private recentTabs: Tab[] = [];
	/** Back/forward navigation stack for this window (tabs, closed conversations, and Settings sections). */
	navHistory = new NavHistory();
	/** Set while `navigate()` is stepping through `navHistory` so `activate()` does not push a duplicate entry. */
	private navigating = false;
	/** In a narrow window, which pane lies over the tab as a sheet, if one does: a matter of the moment, never kept. */
	sheet?: Beside;
	/** A tab is being dragged over this window (one of its own, or one of another window's): the app's own browser page,
	 *  laid over the window, steps aside while it lasts so that where a tab would land is seen (Browser.tsx). */
	dragging?: string;
	/** Whether this page can run a view at all (`AppState.views`): the desktop app's can, the others' cannot. */
	viewsHere = false;
	/** Desktop-only: backdrop translucency support for this window (`AppState.windowAppearance`). */
	windowAppearance?: WindowAppearanceSupport;
	/** Native outbound share capabilities on this device (`AppState.share`); absent where no OS share sheet exists. */
	shareSupport?: ShareSupport;
	/** The view pine has in force (`ui.view`), the ones in its folder, and the one pine.json names; no view in force: no panel, no button. */
	view: string | null = null;
	views: Array<{ id: string; native?: boolean; problem?: string }> = [];
	viewChosen: string | null = null;
	/** Who else reads the daemon's live events, batch by batch (the view's world). */
	readonly taps = new Set<(batch: PineEvent[]) => void>();
	/** Whether the window is too narrow for groups side by side: one tab at a time, and the panes as sheets over it. */
	get sheets(): boolean {
		return !window.matchMedia(ROOM).matches;
	}
	palette = false;
	/** Whether the Quick Ask popup (`⌘J`) is open. */
	quickAsk = false;
	picker?: Picker;
	confirmAsk?: { title: string; description: string; confirmLabel: string; confirmAction?: string; done: (ok: boolean) => void };
	/** The form that publishes an event as the owner, while it is open. */
	publishing = false;
	/** Whether the Attention drawer (multi-agent approvals, tokens, and questionnaires) is open. */
	attentionOpen = false;
	/** Key (`a:<id>` or `q:<agent>:<session>:<task>`) to expand and scroll into view inside the Attention drawer. */
	attentionFocus?: string;
	attentionFilter: AttentionFilter = "all";
	/** Every open approval across all agents and conversations, even ones without an open tab. */
	allApprovals = new Map<string, { req: Approval; at: number }>();
	/** Every open agent questionnaire across all agents and conversations (`GET /questions?status=open`). */
	allQuestions = new Map<number, KeptQuestion>();
	/** Active stock toasts for background-session attention items (`a:<id>` or `q:<agent>:<session>:<task>`). */
	private attentionToasts = new Map<string, { toastId: string; agent: string; session?: string }>();
	/** The sign-in choices the owner folded away: their card is not shown until they are opened again. */
	later = new Set<string>();
	/** What the app's icon last said, so that it is told only when that changes. */
	private badged = -1;
	/** The tabs of last time are open (there may be none): until then the window shows that pine is starting. */
	opened = false;
	/** Unsent composer drafts and stashes, kept per environment (`host ?? ""`) then conversation key (`agent:session`) and persisted across restarts. */
	private drafts = hydrateStoredDrafts();
	/** Incremented whenever the set of drafted sessions changes, so memoized sidebar selectors stay O(1) while typing. */
	private draftsV = 0;
	private draftPersistTimer?: ReturnType<typeof setTimeout>;
	private ephemeralMeta = new Map<string, { origin?: string; last: number; tasks: number }>();
	private ephemeralOriginPending = new Set<string>();
	/** Closed conversations cache history; open ones share a snapshot until the tab or its stream changes. */
	private conversationPreviews = new Map<string, ConversationPreviewData>();
	private tabPreviews = new WeakMap<Tab, { v: number; stream: number; data: ConversationPreviewData }>();
	/** Per-environment sidebar configurations (`host ?? ""` -> `EnvSidebar`), kept across environment switches. */
	private envSidebars = new Map<string, EnvSidebar>();
	/** The environment key (`host ?? ""`) currently loaded into this store, once initialized. */
	private activeEnv?: string;
	initLines: string[] = [];
	initRunning = false;
	/** pine init ended badly and the app asked for its pine all the same: the answer to that asking starts no second pine init. */
	private initFailed = false;
	/** Whether the browser build this pine drives is on this computer; nothing while it is not known. */
	browser?: boolean;
	/** Whether `checkBrowser` has answered once, read or not (at once for another machine's pine, which has nothing to check here). */
	browserChecked = false;
	browserFetching = false;
	/**
	 * What pine has to tell or ask at a start, as pine last said (src/notices.ts): something this version needs
	 * (the browser build), something it offers (its extension for the owner's browser), news (a new view). pine
	 * keeps the list and the answers, so every UI asks the same and an answer holds in all of them.
	 */
	notices: Notice[] = [];
	/** Something a menu asked for that only a part of the page can do (save the file in the editor, focus the input). */
	signal = new Model();
	/** The name of what was asked for last. Read with `useSignal`, which several parts can do for the same asking. */
	lastSignal = "";
	/** Session-only language override set via `/voice <lang>` (falls back to persisted `prefs.voiceLanguage`). */
	private sessionVoiceLanguage?: string;
	get voiceLanguage(): string | undefined {
		return this.sessionVoiceLanguage ?? this.prefs.voiceLanguage;
	}
	set voiceLanguage(lang: string | undefined) {
		this.sessionVoiceLanguage = lang;
	}
	/** Optional live hooks registered by Read Aloud (`read-aloud.ts`) to stream TTS on live events. */
	readAloudHooks?: {
		onDelta: (tab: Tab, task: number, text: string) => void;
		onMessageEnd: (tab: Tab, task: number, stopReason?: string) => void;
		onLocalSend: (tab: Tab, text: string) => void;
		onRemoteUserMessage: (tab: Tab, text: string, sender?: string) => void;
		onQuestions: (tab: Tab, asked: AskedQuestion[]) => void;
		onApproval: (tab: Tab) => void;
		onTabClosed: (tab: Tab) => void;
	};
	/** Desktop-only: unique identifier of this window. */
	windowId?: string;
	/** Desktop-only: true while this window is in compact floating computer-use mode. */
	computerFloating = false;
	/** Tab keys where the owner manually restored the full window during the current computer-use turn. */
	private computerFloatDismissed = new Set<string>();
	/** Any open chat tab in this window currently running a computer-use turn (preferring the active tab). */
	get computerUseTab(): Tab | undefined {
		if (this.active?.kind === "chat" && this.active.busy && this.active.computerUse) return this.active;
		return this.tabs.find((t) => t.kind === "chat" && t.busy && t.computerUse);
	}
	/** Keeps Electron's compact floating window state in sync with active local foreground computer-use turns. */
	syncComputerFloat(): void {
		if (typeof bridge.computerFloat !== "function") return;
		const want = !this.remote && this.tabs.some((t) => t.kind === "chat" && t.busy && t.computerUse?.mode === "foreground" && !this.computerFloatDismissed.has(t.key));
		if (want === this.computerFloating) return;
		void bridge.computerFloat(want).then((on) => {
			if (this.computerFloating !== on) {
				this.computerFloating = on;
				this.touch();
			}
		}).catch(() => {});
	}
	/** Updates the observed computer-use mode/app from the daemon's live preview state (e.g. when a background tool falls back to foreground). */
	syncComputerMode(tab: Tab, mode?: "background" | "foreground", app?: string): void {
		if (!tab.computerUse) return;
		let changed = false;
		if (mode && tab.computerUse.mode !== mode) {
			tab.computerUse = { ...tab.computerUse, mode };
			changed = true;
		}
		if (app && tab.computerUse.app !== app) {
			tab.computerUse = { ...tab.computerUse, app };
			tab.computerPreviewApp = app;
			changed = true;
		}
		if (changed) {
			tab.touch();
			this.touch();
			this.syncComputerFloat();
		}
	}
	/** Toggles visibility of the inline live app preview card in a conversation. */
	toggleComputerPreview(tab: Tab): void {
		tab.computerPreviewHidden = !tab.computerPreviewHidden;
		tab.touch();
		this.touch();
	}
	/** Lets the owner manually expand or re-float the window without stopping the running computer-use turn. */
	toggleComputerFloat(): void {
		if (typeof bridge.computerFloat !== "function" || this.remote) return;
		if (this.computerFloating) {
			for (const t of this.tabs) if (t.kind === "chat" && t.computerUse) this.computerFloatDismissed.add(t.key);
			void bridge.computerFloat(false).then((on) => {
				this.computerFloating = on;
				this.touch();
			}).catch(() => {});
		} else {
			this.computerFloatDismissed.clear();
			void bridge.computerFloat(true).then((on) => {
				this.computerFloating = on;
				this.touch();
			}).catch(() => {});
		}
	}
	/** Desktop-only: a tab of another window on this machine's pine is being dragged, and this window's tab row may take it. */
	tabDragIn = false;
	/** Desktop-only: remote hosts currently displayed in any open window. */
	openHosts: string[] = [];
	/** Desktop-only: other running local pine daemons discovered via `pine list --json`. */
	localDaemons: LocalDaemon[] = [];
	/** Per-window panel widths in pixels, synced with the main process on desktop. */
	widths: WindowWidths = {};

	private initialLayout?: WindowLayout;
	/** The view was open in the window this one's chrome comes from (a window opened again after the last one closed). */
	private chromeView = false;
	private startNoTab = false;
	private initialTab?: WindowTabRef;
	private initialDraft?: WindowDraft;
	private loadingHost?: string;
	private envHome?: string;
	private sentLook?: string;
	private restoring = false;
	private started = false;
	private timers: number[] = [];

	constructor() {
		super();
		// When the bridge already read AppState before the page mounted (the web and mobile install
		// scripts), hydrate it synchronously so frame 1 draws the real screen instead of a skeleton.
		// (Check typeof === "object": Storybook's stand-in answers unknown properties with a function.)
		const initial = typeof bridge?.initialState === "object" && bridge.initialState !== null ? bridge.initialState : undefined;
		if (initial) {
			this.applyAppState(initial);
			this.service = initial.state;
			if (initial.state.status === "ready") this.lastReadyLabel = { host: initial.state.host, label: initial.state.label };
			this.stateRead = true;
			if (initial.state.status === "error") this.stayInGate = true;
		}
		if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
			const flush = () => this.persistDraftsNow();
			window.addEventListener("pagehide", flush);
			window.addEventListener("beforeunload", flush);
			if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
				document.addEventListener("visibilitychange", () => {
					if (document.visibilityState === "hidden") flush();
				});
			}
		}
	}

	private applyAppState(first: AppState): void {
		// Whether the event stream is up: a page loaded anew is not told it by an event.
		this.connected = first.connected === true;
		this.prefs = first.prefs;
		// The theme the window had last, until pine says which one is in force.
		if (typeof document !== "undefined") applyLook(cleanLook(first.prefs.look));
		this.platform = first.platform;
		this.local = first.local !== false;
		this.canAddHost = first.canAddHost !== false;
		this.canPair = first.canPair === true;
		this.canOpenApp = first.canOpenApp === true;
		this.pairsFromHand = typeof bridge.pair === "function" && typeof bridge.stopPairing === "function";
		this.serviceHost = typeof first.serviceHost === "string" && first.serviceHost ? first.serviceHost : undefined;
		this.viewsHere = first.views === true;
		this.windowAppearance = first.windowAppearance;
		this.shareSupport = first.share;
		if (typeof document !== "undefined") applyAppearance(this.appearance, this.windowAppearance);
		this.focused = first.focused;
		this.versions = first.versions;
		this.updates = first.updates;
		this.selfUpdate = first.selfUpdate === true;
		this.home = first.home;
		this.envHome = first.prefs.home ? undefined : first.home;
		if (typeof document !== "undefined") document.documentElement.dataset.platform = this.platform;
	}

	/** Saved width in pixels for a panel in this window, if set. */
	widthOf(panel: keyof WindowWidths): number | undefined {
		return this.widths[panel];
	}

	private envKey(host: string | undefined = this.service.host): string {
		return host ?? "";
	}

	private envDrafts(env = this.activeEnv ?? this.envKey()): Map<string, KeptDraft> {
		let map = this.drafts.get(env);
		if (!map) this.drafts.set(env, (map = new Map()));
		return map;
	}

	private saveOpenDrafts(env = this.activeEnv ?? this.envKey()): void {
		const kept = this.envDrafts(env);
		for (const tab of this.tabs) {
			if (tab.kind !== "chat" || tab.draftSetup) continue;
			if (tab.hasDraft) kept.set(tab.key, { draft: tab.draft, attachments: tab.attachments, quotes: tab.quotes, references: tab.references, designRefs: tab.designRefs, stashes: tab.stashes, at: Date.now() });
			else kept.delete(tab.key);
		}
		this.draftsV++;
		this.persistDraftsNow();
	}

	private attachDraftHook(tab: Tab): void {
		tab.syncDraftState();
		tab.onDraftChange = (_t, flipped) => {
			this.schedulePersistDrafts();
			if (flipped) {
				this.draftsV++;
				this.touch();
			}
		};
	}

	private schedulePersistDrafts(): void {
		if (this.draftPersistTimer !== undefined) clearTimeout(this.draftPersistTimer);
		this.draftPersistTimer = setTimeout(() => {
			this.draftPersistTimer = undefined;
			this.persistDraftsNow();
		}, 350);
	}

	private persistDraftsNow(): void {
		if (this.draftPersistTimer !== undefined) {
			clearTimeout(this.draftPersistTimer);
			this.draftPersistTimer = undefined;
		}
		if (typeof localStorage === "undefined") return;
		const now = Date.now();
		const activeEnv = this.activeEnv ?? this.envKey();
		const out: Record<string, Record<string, StoredDraft>> = {};
		const envKeys = new Set<string>([...this.drafts.keys(), activeEnv]);
		for (const env of envKeys) {
			const merged = new Map<string, KeptDraft>(this.drafts.get(env) ?? []);
			if (env === activeEnv) {
				for (const tab of this.tabs) {
					if (tab.kind !== "chat" || tab.draftSetup) continue;
					if (tab.hasDraft) {
						merged.set(tab.key, {
							draft: tab.draft,
							attachments: tab.attachments,
							quotes: tab.quotes,
							references: tab.references,
							designRefs: tab.designRefs,
							stashes: tab.stashes,
							at: merged.get(tab.key)?.at ?? now,
						});
					} else {
						merged.delete(tab.key);
					}
				}
			}
			const list: Array<[string, StoredDraft]> = [];
			for (const [key, kept] of merged) {
				const serialized = serializeKeptDraft(kept, now);
				if (serialized) list.push([key, serialized]);
			}
			if (!list.length) continue;
			list.sort((a, b) => b[1].at - a[1].at);
			if (list.length > MAX_PERSISTED_DRAFTS_PER_ENV) list.length = MAX_PERSISTED_DRAFTS_PER_ENV;
			out[env] = Object.fromEntries(list);
		}
		try {
			if (Object.keys(out).length) localStorage.setItem(ENV_DRAFTS_KEY, JSON.stringify(out));
			else localStorage.removeItem(ENV_DRAFTS_KEY);
		} catch {
			// Quota exceeded or unavailable storage: keep drafts in memory for the current session.
		}
	}

	/** Permanently clears any unsent draft or stashed drafts for `(agent, session)` across open tabs and persisted storage. */
	discardDraft(agent: string, session: string): void {
		const key = `${agent}:${session}`;
		let changed = this.envDrafts().delete(key);
		for (const tab of this.tabs) {
			if (tab.kind !== "chat" || tab.agent !== agent || tab.session !== session) continue;
			if (!tab.hasDraft) continue;
			for (const file of tab.attachments) if (file.preview) URL.revokeObjectURL(file.preview);
			for (const stash of tab.stashes) for (const file of stash.attachments) if (file.preview) URL.revokeObjectURL(file.preview);
			tab.draft = "";
			tab.attachments = [];
			tab.quotes = [];
			tab.references = [];
			tab.designRefs = [];
			tab.stashes = [];
			tab.replying = undefined;
			tab.syncDraftState();
			tab.draftModel.touch();
			changed = true;
		}
		if (!changed) return;
		this.draftsV++;
		this.persistDraftsNow();
		PREVIEWS.touch();
		this.touch();
	}

	private savedZoneViews(): Record<string, ZoneViewSaved> | undefined {
		if (!this.zoneViews.size) return undefined;
		return Object.fromEntries(
			[...this.zoneViews.entries()].map(([id, v]) => [
				id,
				{
					global: false,
					group: formatGroupBy(v.group),
					sort: formatSort(v.sort),
					...(v.filters.length ? { filters: [...v.filters] } : {}),
					layout: v.layout,
				},
			]),
		);
	}

	private loadZoneViews(raw?: Record<string, ZoneViewSaved>): Map<string, { group: GroupBy[]; sort: Sort; filters: Filter[]; layout: SidebarLayout }> {
		const out = new Map<string, { group: GroupBy[]; sort: Sort; filters: Filter[]; layout: SidebarLayout }>();
		if (!raw) return out;
		const allowed = FILTERS.all as readonly Filter[];
		for (const [id, entry] of Object.entries(raw)) {
			if (!entry || typeof entry !== "object" || entry.global === true) continue;
			const group = parseGroupBy("all", entry.group) ?? (["none"] as GroupBy[]);
			const sort = parseSort(entry.sort) ?? DEFAULT_SORT;
			const filters = Array.isArray(entry.filters) ? entry.filters.filter((f): f is Filter => typeof f === "string" && allowed.includes(f as Filter)) : [];
			const layout: SidebarLayout = entry.layout === "flush" || entry.layout === "tree" || entry.layout === "curved" ? entry.layout : "flush";
			out.set(id, { group, sort, filters, layout });
		}
		return out;
	}

	private captureSidebar(): EnvSidebar {
		const zoneViews = this.savedZoneViews();
		return {
			lens: this.lens,
			folded: [...this.folded],
			...(this.lensPins.size ? { pinned: [...this.lensPins] } : {}),
			...(this.projectNames.size ? { named: Object.fromEntries(this.projectNames) } : {}),
			...(this.sectionColors.size ? { colored: Object.fromEntries(this.sectionColors) } : {}),
			...(this.pinnedOnlyHere ? { pinnedOnlyHere: true } : {}),
			...(this.onlyShowInZones ? {} : { onlyShowInZones: false }),
			...(this.showArchive ? {} : { showArchive: false }),
			...(this.showEphemeral ? {} : { showEphemeral: false }),
			...(sameSessionDetails(this.sessionDetails, DEFAULT_SESSION_DETAILS) ? {} : { sessionDetails: [...this.sessionDetails] }),
			...(this.hideRules.length ? { hideRules: this.hideRules.map((r) => ({ ...r })) } : {}),
			...(zoneViews ? { zoneViews } : {}),
			...(this.favorites !== undefined ? { favorites: this.favorites } : {}),
			...this.sideView(),
		};
	}

	private applySidebar(saved?: EnvSidebar): void {
		this.lens = saved?.lens ? storedLens(saved.lens) : DEFAULT_LENS;
		this.scope = [...(saved?.shown ?? [])];
		this.lensViews = storedLensViews(saved);
		this.folded = new Set(saved?.folded ?? []);
		this.lensPins = new Set(saved?.pinned ?? []);
		this.projectNames = new Map(Object.entries(saved?.named ?? {}));
		this.sectionColors = new Map(
			Object.entries(saved?.colored ?? {})
				.map(([k, v]) => [k, clampSectionColor(v)] as const)
				.filter((entry): entry is [string, string] => Boolean(entry[1])),
		);
		this.pinnedOnlyHere = saved?.pinnedOnlyHere === true;
		this.onlyShowInZones = saved?.onlyShowInZones !== false;
		this.showArchive = saved?.showArchive !== false;
		this.showEphemeral = saved?.showEphemeral !== false;
		this.sessionDetails = cleanSessionDetails(saved?.sessionDetails) ?? [...DEFAULT_SESSION_DETAILS];
		this.hideRules = cleanHideRules(saved?.hideRules);
		this.zoneViews = this.loadZoneViews(saved?.zoneViews);
		this.favorites = saved?.favorites !== undefined ? cleanFavorites(saved.favorites) : undefined;
		this.folderFilter = undefined;
		this.activeViewOverride = undefined;
	}

	private syncFlatSidebarStorage(): void {
		try {
			localStorage.setItem("pine.lens", this.lens);
			localStorage.setItem("pine.sideView", JSON.stringify(this.sideView()));
			localStorage.setItem("pine.folded", JSON.stringify([...this.folded]));
			localStorage.setItem("pine.lensPins", JSON.stringify([...this.lensPins]));
			localStorage.setItem("pine.projectNames", JSON.stringify(Object.fromEntries(this.projectNames)));
			localStorage.setItem("pine.sectionColors", JSON.stringify(Object.fromEntries(this.sectionColors)));
			localStorage.setItem("pine.pinnedOnlyHere", this.pinnedOnlyHere ? "true" : "false");
			localStorage.setItem("pine.onlyShowInZones", this.onlyShowInZones ? "true" : "false");
			localStorage.setItem("pine.showArchive", this.showArchive ? "true" : "false");
			localStorage.setItem("pine.showEphemeral", this.showEphemeral ? "true" : "false");
			if (sameSessionDetails(this.sessionDetails, DEFAULT_SESSION_DETAILS)) localStorage.removeItem("pine.sessionDetails");
			else localStorage.setItem("pine.sessionDetails", JSON.stringify(this.sessionDetails));
			localStorage.setItem("pine.hideRules", JSON.stringify(this.hideRules));
			localStorage.setItem("pine.zoneViews", JSON.stringify(this.savedZoneViews() ?? {}));
			if (this.favorites !== undefined) localStorage.setItem("pine.favorites", JSON.stringify(this.favorites));
			else localStorage.removeItem("pine.favorites");
		} catch {
			// No writable storage here (e.g. private browsing).
		}
	}

	private persistEnvSidebars(): void {
		try {
			const entries = [...this.envSidebars.entries()].slice(-20);
			while (entries.length > 0) {
				const raw = JSON.stringify(Object.fromEntries(entries));
				if (raw.length <= MAX_ENV_SIDEBARS_BYTES || entries.length === 1) {
					localStorage.setItem(ENV_SIDEBARS_KEY, raw);
					return;
				}
				entries.shift();
			}
			localStorage.removeItem(ENV_SIDEBARS_KEY);
		} catch {
			// No writable storage here.
		}
	}

	private sidebarSaveTimer?: ReturnType<typeof setTimeout>;
	private sidebarSaving = 0;
	private sidebarGen = 0;

	private savedFoldedZones(): string[] | undefined {
		const ids: string[] = [];
		for (const key of this.folded) {
			const id = zoneIdFromFoldKey(key);
			if (id) ids.push(id);
		}
		return ids.length ? ids.sort() : undefined;
	}

	private captureDaemonSidebar(): UiSidebar {
		const side = this.sideView();
		const zoneViews = this.savedZoneViews();
		const foldedZones = this.savedFoldedZones();
		return {
			...(this.sectionColors.size ? { colored: Object.fromEntries(this.sectionColors) } : {}),
			...(this.projectNames.size ? { named: Object.fromEntries(this.projectNames) } : {}),
			...(this.lensPins.size ? { pinned: [...this.lensPins] } : {}),
			...(this.pinnedOnlyHere ? { pinnedOnlyHere: true } : {}),
			...(this.onlyShowInZones ? {} : { onlyShowInZones: false }),
			...(this.showArchive ? {} : { showArchive: false }),
			...(this.showEphemeral ? {} : { showEphemeral: false }),
			...(sameSessionDetails(this.sessionDetails, DEFAULT_SESSION_DETAILS) ? {} : { sessionDetails: [...this.sessionDetails] }),
			...(this.hideRules.length ? { hideRules: this.hideRules.map((r) => ({ ...r })) } : {}),
			...(zoneViews ? { zoneViews } : {}),
			...(foldedZones ? { foldedZones } : {}),
			...(side.grouped ? { grouped: side.grouped } : {}),
			...(side.sorted ? { sorted: side.sorted } : {}),
			...(this.favorites !== undefined ? { favorites: this.favorites } : {}),
		};
	}

	private applyDaemonSidebar(remote: UiSidebar): void {
		const before = JSON.stringify(this.captureDaemonSidebar());
		this.sectionColors = new Map(
			Object.entries(remote.colored ?? {})
				.map(([k, v]) => [k, clampSectionColor(v)] as const)
				.filter((entry): entry is [string, string] => Boolean(entry[1])),
		);
		this.projectNames = new Map(Object.entries(remote.named ?? {}));
		this.lensPins = new Set(remote.pinned ?? []);
		this.pinnedOnlyHere = remote.pinnedOnlyHere === true;
		this.onlyShowInZones = remote.onlyShowInZones !== false;
		this.showArchive = remote.showArchive !== false;
		this.showEphemeral = remote.showEphemeral !== false;
		this.sessionDetails = cleanSessionDetails(remote.sessionDetails) ?? [...DEFAULT_SESSION_DETAILS];
		this.hideRules = cleanHideRules(remote.hideRules);
		this.zoneViews = this.loadZoneViews(remote.zoneViews);
		if (remote.favorites !== undefined) this.favorites = cleanFavorites(remote.favorites);
		// Sync top-level zone fold state while keeping local non-zone section folds intact.
		for (const key of [...this.folded]) {
			if (zoneIdFromFoldKey(key) !== undefined) this.folded.delete(key);
		}
		for (const id of remote.foldedZones ?? []) {
			if (typeof id === "string" && id && id.length <= 80 && !id.includes("\0") && !id.includes("/")) {
				this.folded.add(zoneFoldKey(id));
			}
		}
		const remoteLensViews = storedLensViews({ grouped: remote.grouped, sorted: remote.sorted });
		const keys = new Set([...Object.keys(this.lensViews), ...Object.keys(remoteLensViews)]);
		const nextLensViews: Record<string, LensView> = {};
		for (const key of keys) {
			const filters = this.lensViews[key]?.filters ?? [];
			const view = remoteLensViews[key];
			const next: LensView = {
				...(view?.group ? { group: view.group } : {}),
				...(view?.sort ? { sort: view.sort } : {}),
				filters,
			};
			if (next.group || next.sort || next.filters.length || isLens(key)) nextLensViews[key] = next;
		}
		this.lensViews = nextLensViews;
		if (JSON.stringify(this.captureDaemonSidebar()) !== before) {
			this.keepSidebar(true, false);
			this.touch();
		}
	}

	private flushSaveSidebar(): void {
		if (!this.sidebarSaveTimer) return;
		clearTimeout(this.sidebarSaveTimer);
		this.sidebarSaveTimer = undefined;
		if (!this.opened) return;
		const epoch = this.loadEpoch;
		const payload = this.captureDaemonSidebar();
		this.sidebarSaving++;
		void api.saveSidebar(payload)
			.catch(() => {})
			.finally(() => {
				if (epoch === this.loadEpoch && this.sidebarSaving > 0) this.sidebarSaving--;
			});
	}

	private scheduleSaveSidebar(): void {
		if (!this.opened) return;
		this.sidebarGen++;
		clearTimeout(this.sidebarSaveTimer);
		this.sidebarSaveTimer = setTimeout(() => this.flushSaveSidebar(), 150);
		(this.sidebarSaveTimer as { unref?: () => void }).unref?.();
	}

	async refreshSidebar(): Promise<void> {
		if (this.sidebarSaveTimer || this.sidebarSaving > 0) return;
		const epoch = this.loadEpoch;
		const gen = this.sidebarGen;
		const res = await api.sidebar().catch(() => undefined);
		if (epoch !== this.loadEpoch || gen !== this.sidebarGen || this.sidebarSaveTimer || this.sidebarSaving > 0 || !res) return;
		if (res.sidebar === null) {
			// One-time migration: push existing local sidebar settings once so other devices pick them up.
			const local = this.captureDaemonSidebar();
			if (Object.keys(local).length > 0) {
				this.sidebarSaving++;
				void api.saveSidebar(local)
					.catch(() => {})
					.finally(() => {
						if (epoch === this.loadEpoch && this.sidebarSaving > 0) this.sidebarSaving--;
					});
			}
			return;
		}
		this.applyDaemonSidebar(res.sidebar);
	}

	private keepSidebar(report = true, syncDaemon = false): void {
		const env = this.activeEnv ?? this.envKey();
		// Re-insert so the most recently touched environment stays newest if localStorage ever trims oldest entries.
		this.envSidebars.delete(env);
		this.envSidebars.set(env, this.captureSidebar());
		if (typeof bridge.windowLayout !== "function") {
			this.syncFlatSidebarStorage();
			this.persistEnvSidebars();
		}
		if (report) this.reportLayout();
		if (syncDaemon) this.scheduleSaveSidebar();
	}

	/** Updates a panel's width in pixels for this window and persists it. */
	setPanelWidth(panel: keyof WindowWidths, px: number): void {
		const rounded = Math.round(px);
		if (!Number.isFinite(rounded) || rounded < 120) return;
		this.widths = { ...this.widths, [panel]: rounded };
		this.reportLayout();
	}

	// ---- start -----------------------------------------------------------------------------------

	async boot(): Promise<void> {
		if (this.started) return;
		this.started = true;
		let liveService = false;
		bridge.onService((s: ServiceState) => {
			liveService = true;
			void this.onService(s);
		});
		bridge.onEvents((batch: PineEvent[]) => this.onEvents(batch));
		LISTS.subscribe(() => void this.skillsChanged());
		bridge.onConnection((up: boolean) => {
			const back = up && !this.connected;
			const resumed = back && this.lostConnection;
			if (!up && this.opened) this.lostConnection = true;
			if (up) this.lostConnection = false;
			this.connected = up;
			if (!up && this.opened) {
				if (this.connectionBanner === "hidden" && !this.connGraceTimer) {
					this.connGraceTimer = setTimeout(() => {
						this.connGraceTimer = undefined;
						if (!this.connected && this.opened && this.connectionBanner === "hidden") {
							this.connectionBanner = this.reconnectingInPlace ? "offline" : "reconnecting";
							this.touch();
						}
					}, 1500);
				}
			}
			const wasVisible = this.connectionBanner === "reconnecting" || this.connectionBanner === "offline";
			if (up) {
				this.clearGraceTimer();
			}
			const hideNotice = () => {
				if (!this.connected || !this.opened || this.connectionBanner === "hidden") return;
				this.connectionBanner = "hidden";
				this.touch();
			};
			if (back && this.agents.length) void this.dropAnswered(resumed && this.opened);
			if (resumed && this.opened) {
				this.clearPreviews();
				// Refresh lightweight metadata in the background without blocking the Reconnecting banner.
				void Promise.allSettled([this.refreshConversations(), this.refreshSidebar(), this.refreshTaints(), this.refreshPeers()]);
				// Catch up the active tab (and any tab with an in-flight turn) right away; defer idle
				// background tabs until activated so reconnect never floods slow mobile/VPN links.
				const foreground: Array<Promise<unknown>> = [];
				for (const tab of this.tabs) {
					const isActive = tab === this.active;
					if (tab.kind === "peer-chat" && tab.peerName && tab.peerAgent) {
						if (isActive) foreground.push(this.syncPeerChat(tab));
						else tab.staleAfterReconnect = true;
						continue;
					}
					if (tab.kind !== "chat" || this.toRead.has(tab)) continue;
					if (tab.loadFailed) {
						if (isActive) {
							tab.held = [];
							foreground.push(this.fill(tab));
						} else {
							tab.staleAfterReconnect = true;
						}
					} else if (tab.loaded) {
						if (isActive || tab.running.size > 0) {
							const p = this.catchUpTab(tab);
							if (isActive) foreground.push(p);
						} else {
							tab.staleAfterReconnect = true;
						}
					}
				}
				if (foreground.length) {
					const cap = setTimeout(hideNotice, 5000);
					void Promise.allSettled(foreground).then(() => {
						clearTimeout(cap);
						hideNotice();
					});
				} else {
					hideNotice();
				}
			} else if (up && wasVisible) {
				hideNotice();
			}
			// A pine that was started again may read other files than before.
			if (back) {
				void this.checkSkills();
				this.ask_("reconnected");
			}
			this.touch();
		});
		bridge.onMenu((command: string) => void this.command(command));
		// The app's own download of a newer release moves on (only the desktop app's bridge says so).
		bridge.onUpdate?.((said: Update | undefined) => {
			this.noteUpdate(said);
			this.touch();
		});
		// How a block run with a Run button went: the conversation it came from is told, and goes on.
		bridge.onTermRun((id: string, report: { command: string; state: "running" | "ended"; code?: number; seconds: number; output: string }) => {
			const parts = id.split(":");
			if (parts.length >= 2 && parts[0] && parts[1]) void this.attempt(() => api.terminalRun(parts[0], parts[1], report));
		});
		bridge.onFocus((f: boolean) => {
			this.focused = f;
			if (f && this.active) this.seen(this.active);
			if (f) void this.refreshAgents();
			if (f && this.connected) this.ask_("reconnected");
			// Said at once: the view draws seldom while the window is behind, and often again when it comes to the front.
			this.touch();
		});
		bridge.onInitLine((line: string) => {
			addPrinted(this.initLines, line);
			this.touch();
		});
		bridge.onOpenHosts?.((hosts: string[]) => {
			this.openHosts = Array.isArray(hosts) ? hosts : [];
			this.touch();
		});
		bridge.onTabDrag?.((on: boolean) => {
			this.tabDragIn = on === true;
			this.touch();
		});
		bridge.onTabGone?.((key: string) => this.tabGone(String(key)));
		bridge.onBrowserAudio?.((next: BrowserAudioMap) => this.applyBrowserAudio(next));
		bridge.onComputerFloat?.((active: boolean) => {
			const next = active === true;
			if (this.computerFloating !== next) {
				this.computerFloating = next;
				this.touch();
			}
		});
		bridge.onPrefs?.((next: Prefs) => {
			this.prefs = next;
			this.home = next.home ?? this.envHome;
			applyAppearance(this.appearance, this.windowAppearance);
			this.touch();
		});
		const first = await bridge.state();
		this.windowId = first.windowId;
		this.openHosts = Array.isArray(first.openHosts) ? first.openHosts : [];
		this.initialLayout = first.windowLayout;
		this.startNoTab = first.noTab === true;
		this.initialTab = first.initialTab;
		this.initialDraft = first.initialDraft;
		this.envSidebars.clear();
		if (first.envSidebars) {
			for (const [key, raw] of Object.entries(first.envSidebars)) {
				const cleaned = cleanEnvSidebar(raw);
				if (cleaned) this.envSidebars.set(key, cleaned);
			}
		} else if (typeof bridge.windowLayout !== "function") {
			for (const [key, raw] of Object.entries(storedEnvSidebars())) {
				const cleaned = cleanEnvSidebar(raw);
				if (cleaned) this.envSidebars.set(key, cleaned);
			}
		}
		const initialEnv = first.state.host ?? "";
		const chrome: ChromeLayout | undefined = first.windowLayout ?? first.chromeLayout;
		this.chromeView = chrome?.view === true;
		if (chrome) {
			this.sidebar = chrome.sidebar !== false;
			this.favoritesRail = chrome.favoritesRail === true;
			this.widths = { ...chrome.widths };
			this.applySidebar(first.windowLayout ? sidebarOf(first.windowLayout) : (this.envSidebars.get(initialEnv) ?? sidebarOf(chrome)));
			if (chrome.codeView && isCodeView(chrome.codeView)) this.codeView = chrome.codeView;
			if (this.codeView === "files" || this.codeView === "artifacts") this.filesView = this.codeView;
			if (chrome.changesRange && isChangesRange(chrome.changesRange)) this.lastChangesRange = chrome.changesRange;
			else if (isChangesRange(this.codeView)) this.lastChangesRange = this.codeView;
			this.applyCodeDock(chrome.codeDock);
		} else if (this.envSidebars.has(initialEnv)) {
			this.applySidebar(this.envSidebars.get(initialEnv));
		}
		this.envSidebars.set(initialEnv, this.captureSidebar());
		this.activeEnv = initialEnv;
		if (first.windowLayout) {
			if (first.windowLayout.codeFiles) this.codeFiles = new Map(Object.entries(first.windowLayout.codeFiles));
			if (first.windowLayout.scroll) this.scrolls = new Map(Object.entries(first.windowLayout.scroll));
			if (first.windowLayout.settings?.section) this.section = first.windowLayout.settings.section;
			if (first.windowLayout.settings?.agent) this.settingsAgent = first.windowLayout.settings.agent;
		}
		if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
			window.addEventListener("pagehide", () => {
				if (this.layoutSoon) this.saveTabs();
				if (this.sidebarSaveTimer) this.flushSaveSidebar();
			});
			window.addEventListener("focus", () => {
				this.diskChanged();
				if (this.active?.kind === "peer-chat" && !this.active.busy && !this.active.peerPendingSend) {
					void this.syncPeerChat(this.active);
				}
			});
		}
		this.applyAppState(first);
		// A link the app was opened with (mobile App Link or custom pine:// scheme): conversation links open directly, pairing links ask first.
		bridge.onPairLink?.((link: string) => {
			const conv = parseReferenceUrl(link);
			if (conv) return void this.openConversationLink(conv);
			if (!this.canPair) return;
			const why = this.askToPair(link);
			if (why) this.flash(why, "bad", 8000);
		});
		// Content shared from another app on mobile: staged into the composer after picking a target, never sent automatically.
		bridge.onShare?.((share) => this.receiveShare(share));
		// Tapping a delivered mobile push notification switches machine (if needed) and opens the conversation.
		bridge.onNotificationTap?.((tap) => this.handleNotificationTap(tap));
		// On-device wake word ("Hey Pine" / "Pine"): bring up a chat tab and start dictation (never auto-sent).
		bridge.onWakeWordTriggered?.(() => this.handleAssist());
		void this.lookForUpdate();
		if (this.local) void this.refreshLocalDaemons();
		bridge.ready();
		// Set with the service the bridge said, drawn in the same frame: onService draws before it awaits anything.
		// Skip if a live service event already arrived while booting so we never clobber newer state.
		this.stateRead = true;
		if (!liveService) await this.onService(first.state);
		else this.touch();
	}

	/**
	 * An address of the conversation's own (the port of a program it left running): opened in the
	 * browser beside the conversation, which the daemon starts for it where it is not up. Where the
	 * conversation has no browser at all, the address goes to the owner's own browser.
	 */
	async showInBrowser(tab: Tab, url: string): Promise<void> {
		const before = { open: this.isOpen("code"), view: this.codeView };
		const seq = ++tab.browserOpenSeq;
		const isDraft = Boolean(tab.draftSetup);
		if (tab.draftSetup) tab.draftSetup.browserUsed = true;
		tab.browserOpening = url;
		this.setCodeView("browser");
		this.open("code");
		tab.touch();
		this.touch();
		const state = await api.browserOpen(tab.agent, tab.session, url, isDraft).catch(() => undefined);
		if (tab.browserOpenSeq === seq) tab.browserOpening = undefined;
		if (state?.open) {
			if (state.error) this.flash(state.error, "warn", 6000);
			tab.browserState = state;
			tab.codeTick++;
			this.saveTabs();
			tab.touch();
			return this.touch();
		}
		// Put back as it was: the side panel closed if it was, and on the part it showed.
		if (tab.browserOpenSeq === seq) {
			this.setCodeView(before.view);
			if (!before.open) this.close("code");
		}
		this.flash("This conversation has no browser, so the address opened in your own browser.", "muted", 6000);
		tab.touch();
		this.touch();
		void bridge.open(url);
	}

	/**
	 * A link of an answer, clicked. A page on the web opens in the conversation's browser, beside
	 * it, where the agent sees the same page. An address on this computer or the local network goes
	 * to the owner's own browser: in the conversation's it would be allowed to the agent, and a
	 * link's words may come from a page the agent read. The link's menu opens it there on purpose
	 * (`inPine`). `outside` is the owner's own browser, asked for.
	 */
	openLink(agent: string, session: string | undefined, url: string, how: "click" | "inPine" | "outside" = "click"): void {
		const tab = this.answerTab(agent, session);
		if (how === "outside" || !tab || (how === "click" && localAddress(url))) return void bridge.open(url);
		if (this.active !== tab) this.activate(tab);
		void this.showInBrowser(tab, url);
	}

	/**
	 * Opens a validated workspace-relative file link from an owner chat answer in the
	 * conversation's side-panel Files view, bringing the conversation and CodePanel into view.
	 */
	openCodeFile(agent: string, session: string | undefined, file: string): void {
		const clean = safeLocalFilePath(file);
		const tab = clean ? this.answerTab(agent, session) : undefined;
		if (!tab || !clean) return;
		if (this.active !== tab) this.activate(tab);
		else if (this.designFullscreen) this.setDesignFullscreen(false);
		this.pendingCodeViews.delete(tab.key);
		this.setCodeFile(tab.key, clean);
		tab.codeTick++;
		tab.touch();
		this.setCodeView("files");
		if (!this.shown("code")) this.open("code");
		this.touch();
	}

	/** The open tab of an answer's conversation, if there is one. */
	answerTab(agent: string, session: string | undefined): Tab | undefined {
		return session === undefined ? undefined : this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
	}

	/**
	 * Remove an agent, after asking how: with everything it has, or with its folder kept. The
	 * settings page and the side bar's agent picker both come here. Says whether it is gone.
	 */
	async removeAgent(id: string): Promise<boolean> {
		const d = await this.attempt(() => api.agentDetail(id));
		if (!d) return false;
		if (d.main) return this.flash("The main agent administers pine and cannot be removed."), false;
		const how = await this.pick({
			title: `Remove the agent ${id}?`,
			items: [
				{
					value: "erase",
					label: "Remove the agent and everything it owns",
					about: `the agent's ${plural(d.holdings.conversations.length, "conversation")}, sources, schedules, servers, skills and folder. This cannot be undone`,
					tone: "bad",
				},
				{ value: "keep", label: "Remove the agent but keep the folder", about: "the folder is moved to removed/ in pine's home" },
				{ value: "no", label: "Cancel" },
			],
		});
		if (how !== "erase" && how !== "keep") return false;
		const gone = await this.attempt(() => api.eraseAgent(id, how === "keep"));
		if (!gone) return false;
		if (gone.problem) this.flash(`${id} was removed, but the remaining configuration does not load: ${gone.problem}`, "bad", 12_000);
		else this.flash(`Removed the agent ${id}.${gone.kept ? ` The agent's folder is kept at ${tilde(gone.kept)}.` : ""}`, "good");
		this.agents = await this.askAgents().catch(() => this.agents);
		this.tabs = this.tabs.filter((t) => t.agent !== id || t.kind === "events");
		if (this.chatLast?.agent === id) this.chatLast = undefined;
		this.recentTabs = this.recentTabs.filter((t) => this.tabs.includes(t));
		this.navHistory.removeAgent(id);
		if (this.active?.agent === id) this.active = this.tabs[0];
		if (this.settingsAgent === id) this.settingsAgent = undefined;
		for (const key of [...this.codeFiles.keys()]) if (key.startsWith(`${id}:`)) this.codeFiles.delete(key);
		for (const key of [...this.scrolls.keys()]) if (key.startsWith(`chat:${id}:`) || key.startsWith(`file:${id}:`)) this.scrolls.delete(key);
		const drafts = this.envDrafts();
		let draftRemoved = false;
		for (const key of [...drafts.keys()]) if (key.startsWith(`${id}:`)) ((drafts.delete(key)), (draftRemoved = true));
		if (draftRemoved) {
			this.draftsV++;
			this.persistDraftsNow();
		}
		this.sectionColors.delete(agentSectionKey(id));
		this.scope = this.scope.filter((x) => x !== id);
		this.dropAgentViews((agent) => agent === id);
		this.keepSidebar(false);
		this.saveTabs();
		if (!this.tabs.length && this.agents[0]) await this.openTab((this.agents.find((a) => a.main) ?? this.agents[0]).id, "main", false);
		this.forgetAgentLists(id);
		this.touch();
		return true;
	}

	/**
	 * Give an agent another id (its name on its settings page, or Rename in the side bar's agent picker).
	 * The daemon moves everything that carries its name; here its tabs, its folded group and what
	 * is known about its conversations follow it. Says whether it is renamed.
	 */
	async renameAgent(from: string, wanted: string): Promise<boolean> {
		const to = wanted.trim();
		if (!to || to === from) return false;
		const done = await this.attempt(() => api.renameAgent(from, to));
		if (!done) return false;
		const moved = (key: string) => (key === from ? to : key.startsWith(`${from}:`) ? `${to}${key.slice(from.length)}` : /^section:[a-z]+:agent:/.test(key) && key.endsWith(`:agent:${from}`) ? `${key.slice(0, -from.length)}${to}` : key);
		for (const t of this.tabs) if (t.kind === "chat" && t.agent === from) ((t.agent = to), t.touch());
		for (const map of [this.conversations, this.taints, this.sessionModes, this.busy, this.busySince, this.ended, this.titles, this.codeFiles, this.pendingCodeViews, this.envDrafts()] as Array<Map<string, unknown>>) {
			for (const [key, value] of [...map]) {
				if (moved(key) === key) continue;
				map.delete(key);
				map.set(moved(key), value);
			}
		}
		this.draftsV++;
		this.persistDraftsNow();
		for (const key of [...this.titledTabs]) {
			const nextKey = moved(key);
			if (nextKey === key) continue;
			this.titledTabs.delete(key);
			this.titledTabs.add(nextKey);
		}
		for (const [key, jobs] of [...this.backgrounds]) {
			const nextKey = moved(key);
			if (nextKey === key) continue;
			this.backgrounds.delete(key);
			this.backgrounds.set(nextKey, jobs.map((j) => ({ ...j, agent: to })));
			this.backgroundsV++;
		}
		for (const [key, value] of [...this.scrolls]) {
			const next = key.startsWith(`chat:${from}:`)
				? `chat:${to}${key.slice(5 + from.length)}`
				: key.startsWith(`file:${from}:`)
					? `file:${to}${key.slice(5 + from.length)}`
					: key;
			if (next === key) continue;
			this.scrolls.delete(key);
			this.scrolls.set(next, value);
		}
		for (const set of [this.pins, this.folded]) for (const key of [...set]) if (moved(key) !== key) set.delete(key), set.add(moved(key));
		for (const [key, value] of [...this.sectionColors]) {
			const next = key === agentSectionKey(from)
				? agentSectionKey(to)
				: key.startsWith(`${from}:group:`)
					? `${to}${key.slice(from.length)}`
					: key;
			if (next === key) continue;
			this.sectionColors.delete(key);
			this.sectionColors.set(next, value);
		}
		if (this.settingsAgent === from) this.settingsAgent = to;
		// Renamed here first, so that the side bar finds the agent it shows under its new name before the daemon's list comes.
		this.agents = this.agents.map((a) => (a.id === from ? { ...a, id: to } : a));
		this.scope = this.scope.map((x) => (x === from ? to : x));
		this.forgetAgentLists(from);
		this.navHistory.renameAgent(from, to);
		this.renameAgentViews(from, to);
		this.keepSidebar(false);
		this.saveTabs();
		this.agents = await this.askAgents().catch(() => this.agents);
		void this.refreshConversations(to);
		if (done.problem) this.flash(`${from} is now called ${to}, but the configuration does not load: ${done.problem}`, "bad", 12_000);
		else this.flash(`${from} is now called ${to}.${done.addresses.length ? ` The webhook address${done.addresses.length === 1 ? " is" : "es are"} now ${done.addresses.join(", ")}. Give ${done.addresses.length === 1 ? "it" : "them"} to whoever calls the webhook.` : ""}`, done.addresses.length ? "warn" : "good", done.addresses.length ? 12_000 : 3500);
		this.touch();
		return true;
	}

	/** Agents whose subscription pause/resume request is in flight, preventing racing double-clicks. */
	pausingSubscriptions = new Set<string>();

	/** Pause or resume an agent's event subscriptions and schedules without removing them or asking again. */
	async setSubscriptionsPaused(id: string, paused: boolean): Promise<void> {
		if (this.pausingSubscriptions.has(id)) return;
		const prev = this.agents.find((a) => a.id === id);
		if (!prev) return;
		this.pausingSubscriptions.add(id);
		this.agents = this.agents.map((a) => (a.id === id ? { ...a, subscriptionsPaused: paused || undefined } : a));
		this.touch();
		try {
			const res = await this.attempt(() => api.setSubscriptionsPaused(id, paused));
			if (!res) {
				this.agents = this.agents.map((a) => (a.id === id ? { ...a, subscriptions: prev.subscriptions, schedules: prev.schedules, subscriptionsPaused: prev.subscriptionsPaused } : a));
			} else {
				this.agents = this.agents.map((a) => (a.id === id ? { ...a, subscriptions: res.subscriptions || undefined, schedules: res.schedules || undefined, subscriptionsPaused: res.subscriptionsPaused || undefined } : a));
				LISTS.touch();
			}
		} finally {
			this.pausingSubscriptions.delete(id);
			this.touch();
		}
	}

	/** An agent's color, set at once: a preset, any other `#rrggbb`, or "none". */
	async colorAgent(id: string, color: string): Promise<void> {
		if (!(await this.attempt(() => api.updateAgent(id, { color })))) return;
		this.agents = await this.askAgents().catch(() => this.agents);
		this.touch();
	}

	/** An agent's initials, set at once: one or two characters, such as initials, or "none". */
	async initialsAgent(id: string, initials: string): Promise<void> {
		if (!(await this.attempt(() => api.updateAgent(id, { initials })))) return;
		this.agents = await this.askAgents().catch(() => this.agents);
		this.touch();
	}

	/** Whether desktop notifications are sent for an agent while the app is unfocused, set at once. */
	async notifyAgent(id: string, notify: boolean): Promise<void> {
		if (!(await this.attempt(() => api.updateAgent(id, { notify })))) return;
		this.agents = await this.askAgents().catch(() => this.agents);
		this.touch();
		this.flash(notify ? `Notifications on for ${id}.` : `Notifications off for ${id}.`);
	}

	/** The update the app downloaded, installed: the app quits and comes back on the new version, with the pine it started. */
	async installUpdate(): Promise<void> {
		this.updateAsk = false;
		this.updateWhenDone = false;
		this.touch();
		await this.attempt(() => bridge.installUpdate!());
	}

	/** How many conversations are at work, as the side bar shows them: sub-agents and delegated tasks are part of the work of their conversation. */
	get working(): number {
		const keys = new Set<string>();
		for (const [key, tasks] of this.busy) if (tasks.size) keys.add(key);
		for (const [key, tasks] of this.queued) if (tasks.size) keys.add(key);
		for (const s of this.subtasks.values()) keys.add(`${s.origin.agent}:${s.origin.session}`);
		return keys.size;
	}

	/**
	 * "Restart to update": at once when nothing is at work. Otherwise the owner is told how much
	 * would be cut off, and chooses to restart now, once the work is done, or not at all.
	 */
	async restartToUpdate(): Promise<void> {
		const n = this.working;
		if (!n) return this.installUpdate();
		this.updateAsk = false;
		const how = await this.pick({
			title: `Agents are working in ${plural(n, "conversation")}`,
			items: [
				{ value: "done", label: "Restart when they are done", about: "the update is installed once all work is finished" },
				{ value: "now", label: "Restart now", about: "interrupts the work in progress", tone: "bad" },
				{ value: "no", label: "Cancel" },
			],
		});
		if (how === "now") return this.installUpdate();
		if (how !== "done") return;
		this.updateWhenDone = true;
		this.touch();
		this.installWhenDone();
	}

	/** The wait for the end of the work called off: the update stays ready for a restart or a quit. */
	cancelUpdateWait(): void {
		this.updateWhenDone = false;
		this.touch();
	}

	/** Installs the update the owner said to install once the work is done, when nothing is at work any more and it is still ready. */
	private installWhenDone(): void {
		if (this.updatePhase?.phase === "waiting" && !this.working) void this.installUpdate();
	}

	/**
	 * What the app was told of a newer release. An update that is no longer ready (a new release
	 * being downloaded, a failure) ends a wait for the end of the work: there is nothing to install.
	 */
	private noteUpdate(said: Update | undefined): void {
		if (said && said.status !== "unknown") this.update = said;
		if (this.update?.status !== "newer" || this.update.updater?.state !== "ready") this.updateWhenDone = false;
	}

	/**
	 * Where the app's update of a newer release stands, the one place every view of it reads:
	 * `waiting` ready and installed once no conversation is at work, `ready` for a restart or a quit,
	 * `installing` while a background install from a previous quit finishes, `downloading`, or `link`
	 * to the release's page (the app does not update itself, or the download failed: `reason`). None:
	 * no newer release.
	 */
	get updatePhase(): UpdatePhase | undefined {
		const u = this.update;
		if (u?.status !== "newer") return undefined;
		const shown = { version: u.version, mine: u.mine, url: u.url };
		const state = u.updater?.state;
		if (state === "ready") return { phase: this.updateWhenDone ? "waiting" : "ready", ...shown, ...(u.updater?.state === "ready" && u.updater.interrupted ? { interrupted: true } : {}) };
		if (state === "installing") return { phase: "installing", ...shown };
		if (state === "downloading") return { phase: "downloading", ...shown };
		return { phase: "link", ...shown, reason: u.updater?.state === "failed" ? u.updater.reason : undefined };
	}

	/**
	 * Whether there is a newer app. At the start it is only noted (the side bar and Settings > General
	 * show it); when the owner asked (the menu, the settings), the answer is said too.
	 */
	async lookForUpdate(asked = false): Promise<void> {
		if (!this.updates) return asked ? this.flash("This Pine runs from a checkout, not a release. Update the checkout instead.") : undefined;
		if (this.updateLooking) return;
		this.updateLooking = asked;
		this.touch();
		const said: Update | undefined = await bridge.update(asked).catch(() => undefined);
		this.updateLooking = false;
		this.noteUpdate(said);
		this.touch();
		if (!asked) return;
		if (said?.status === "newer") this.updateAsk = true;
		else if (said?.status === "latest") this.flash(`Pine ${said.mine} is the latest version.`, "good");
		else this.flash("Could not ask GitHub for the latest version. You may be offline.", "warn", 6000);
		this.touch();
	}

	/**
	 * This computer has no pine home: `pine init` makes one, without a question, and the app asks for its pine again.
	 * What it prints is shown as it comes (the Gate in App.tsx).
	 */
	private async setUp(): Promise<void> {
		if (this.initRunning) return;
		this.initRunning = true;
		this.initLines = [];
		this.touch();
		const code = await bridge.init().catch(() => 1);
		this.initRunning = false;
		this.touch();
		// What needs an administrator (Linux) is printed on the screen, for a terminal: it stays in view until Try again.
		if (code === "administrator") this.flash("Part of the setup needs an administrator. Run the command shown above in a terminal, then press Try again.", "warn", 15000);
		else {
			// Ended badly: the home may be there all the same, so the app asks for its pine and says what came of it (onService).
			this.initFailed = code !== 0;
			await bridge.retry();
		}
	}

	private async onService(s: ServiceState): Promise<void> {
		const was = this.service.status;
		const nextEnv = s.host ?? "";
		const switched = this.activeEnv !== undefined && nextEnv !== this.activeEnv;
		// Another pine than before (another machine was picked): save its drafts and sidebar config aside, then switch to the next environment's.
		const moved = switched || s.host !== this.service.host || s.status !== was;
		if (switched) this.forgetPine(nextEnv);
		else if (this.activeEnv === undefined) this.activeEnv = nextEnv;
		// A new connection attempt (retry, switch, wake) starts fresh rather than keeping an earlier "Back to pairing" choice sticky.
		if (switched || (s.status === "starting" && s.host && was !== "starting")) this.machinesChosen = undefined;
		let ended = pairingEnded(this.service, s);
		// Ended by the owner's Cancel: neither a failure to say nor a pairing to welcome.
		if (ended && this.pairCancelled) {
			ended = undefined;
			this.pairCancelled = false;
			this.pairFailed = false;
		}
		if (ended) this.pairFailed = ended === "failed";
		else if (s.host || (s.status === "starting" && s.pairing)) this.pairFailed = false;
		const inPlacePassing = !switched && this.opened && this.agents.length > 0 && s.status === "error" && s.passing === true;
		const recoveredInPlace = !switched && this.opened && this.agents.length > 0 && s.status === "ready" && was === "error";
		this.service = s;
		if (s.status === "ready") this.lastReadyLabel = { host: s.host, label: s.label };
		else if (switched) this.lastReadyLabel = undefined;
		if (s.status === "error") {
			if (!inPlacePassing) this.stayInGate = true;
		} else if (ended === "paired") this.stayInGate = false;
		if (inPlacePassing) {
			this.lostConnection = true;
			this.connected = false;
			this.clearConnectionTimers();
			this.connectionBanner = "offline";
		}
		if (ended === "paired") void this.paired();
		if (moved && s.status !== "starting") {
			const failed = this.initFailed;
			this.initFailed = false;
			const noHome = s.status === "error" && s.kind === "no-home" && !s.host && this.local;
			// Each time this computer's pine is asked for and has no home, pine init makes one: but not again by itself after one that failed, only by Try again.
			if (noHome && !failed) void this.setUp();
			else if (noHome) this.flash("pine init did not finish. The output is shown above.", "bad");
			// A home was made and something else was not (the browser, when offline): the app goes on, and asks about the browser as at any start.
			else if (failed && s.status === "ready") this.flash("pine is set up, but pine init did not finish all of it. The browser of the web tools may be missing: see Settings > Tools & Web.", "warn", 10000);
		}
		const envKey = s.host ?? "";
		const again = s.status === "ready" && !recoveredInPlace && (was !== "ready" || (!this.agents.length && this.loadingHost !== envKey));
		// A reason the agents did not load is wiped only by a new attempt or another pine: never left in place of one, never wiped without one.
		if (again || moved) this.loadError = undefined;
		this.touch();
		if (s.status === "ready" && !s.host) this.refreshBrowserAudio();
		else if (s.host && Object.keys(this.browserAudio).length) {
			this.browserAudio = {};
			BROWSER_AUDIO.touch();
		}
		if (again) await this.load();
	}

	/** Embedded browser audio/mute summary for one conversation, or undefined when silent & unmuted (or remote). */
	browserAudioOf(agent: string, session: string): BrowserRoomAudio | undefined {
		if (this.service.host || !agent || !session) return undefined;
		return this.browserAudio[conversationKey(agent, session)];
	}

	/** Embedded browser audio/mute summary for a specific room key (e.g. `BrowserState.room`). */
	browserRoomAudio(room: string | undefined): BrowserRoomAudio | undefined {
		if (this.service.host || !room) return undefined;
		return this.browserAudio[room];
	}

	/** Mute or unmute a conversation's embedded browser (all tabs when `index` is omitted, or one tab). */
	async setBrowserMuted(room: string, muted: boolean, index?: number): Promise<void> {
		if (this.service.host || !room || typeof bridge.browserMute !== "function") return;
		const next = await bridge.browserMute(room, muted, index).catch(() => undefined);
		if (next) this.applyBrowserAudio(next);
	}

	/** Toggle mute for a conversation's embedded browser: mutes if any tab is audible, otherwise unmutes. */
	toggleConversationBrowserMute(agent: string, session: string): void {
		const audio = this.browserAudioOf(agent, session);
		if (!audio) return;
		void this.setBrowserMuted(conversationKey(agent, session), audio.audible);
	}

	private applyBrowserAudio(next: BrowserAudioMap): void {
		this.browserAudio = this.service.host ? {} : next;
		BROWSER_AUDIO.touch();
	}

	private refreshBrowserAudio(): void {
		if (this.service.host || typeof bridge.browserAudio !== "function") {
			if (Object.keys(this.browserAudio).length) {
				this.browserAudio = {};
				BROWSER_AUDIO.touch();
			}
			return;
		}
		void bridge.browserAudio().then((next) => {
			if (!this.service.host) this.applyBrowserAudio(next);
		}).catch(() => {});
	}

	/**
	 * A pairing link was paired with: the bridge kept the computer among the machines, under its name,
	 * which the page is told by reading the preferences again. The first time, where a web app on
	 * the home screen keeps this browser's key, the page suggests putting it there, once and for good.
	 */
	private async paired(): Promise<void> {
		const now = await bridge.state().catch(() => undefined);
		if (now) this.prefs = now.prefs;
		try {
			// Only the web client is a web app to put on the home screen: the mobile app is an app already.
			if (this.platform === "web" && homeScreenKeeps(navigator.userAgent, navigator.maxTouchPoints) && !localStorage.getItem(HOME_SCREEN_KEY)) {
				localStorage.setItem(HOME_SCREEN_KEY, "offered");
				this.homeScreen = true;
			}
		} catch {
			// No storage to remember it by: not offered, rather than offered at every pairing.
		}
		this.touch();
	}

	/** Whether the page can look for computers on this network and pair with one without a code (the mobile app's bridge). */
	get canFindNearby(): boolean {
		return this.canPair && typeof bridge.nearby === "function" && typeof bridge.pairNearby === "function";
	}

	/** A computer found on the network, tapped by the owner: the codeless request starts, and the first screen follows how it goes. */
	async pairNearby(computer: NearbyComputer): Promise<void> {
		if (!this.canFindNearby) return;
		await this.attempt(() => bridge.pairNearby!(computer.id, computer.service, computer.nonce));
	}

	/** Whether the owner can paste a pairing link: only under a bridge that can pair and takes one from the owner's hand (the mobile app's). */
	get canPasteLink(): boolean {
		return this.canPair && this.pairsFromHand;
	}

	/** What the page calls the device it runs on when it pairs ("phone", "browser"). */
	get device(): "phone" | "browser" {
		return deviceWord(this.platform);
	}

	/**
	 * A pairing link from the owner's paste or from the app: read, and put to the owner for a yes.
	 * Says why when it is not a pairing link (none: it waits for the yes); nothing starts here.
	 */
	askToPair(text: string): string | undefined {
		if (!this.canPasteLink) return undefined;
		const trimmed = text.trim();
		if (bridge.tryDemo?.(trimmed) === true) return undefined;
		if (/^pine:\/\/peer#/i.test(trimmed) || /#peer=/i.test(trimmed)) {
			return "That's a computer-to-computer invite link. For a phone or browser, open Pine on your computer and choose Pine > Add a device.";
		}
		const link = readPairLink(text);
		const http = link ? undefined : httpService(text);
		if (http) return `This pairing link reaches your computer through ${http} over http, but this ${this.device} pairs only over https, so the link was not used. Pair with a link from an https connection service, or connect over SSH instead.`;
		if (!link) return "That is not a pairing link. On your computer, choose Pine > Add a device, and copy the link shown there.";
		this.pairAsk = { ...link, link: trimmed };
		this.touch();
		return undefined;
	}

	/** The owner's yes to the pairing link the page showed: the bridge pairs, and the first screen follows how it goes. */
	async confirmPair(): Promise<void> {
		const asked = this.pairAsk;
		this.pairAsk = undefined;
		this.touch();
		if (asked) await this.attempt(() => bridge.pair!(asked.link));
	}

	/** The owner's no to the pairing link the page showed: nothing of it was used. */
	dropPair(): void {
		this.pairAsk = undefined;
		this.touch();
	}

	private pendingNotificationTap?: { tap: NotificationTap; host: string };
	private pendingConversationLink?: { agent: string; session: string };
	private pendingLiveShareLink?: string;
	private pendingAssistUntil = 0;

	/**
	 * Android Digital Assistant (`ACTION_ASSIST`) launch: dismiss overlays, focus a chat tab, and
	 * start on-device dictation once its composer is mounted (never auto-sent).
	 */
	handleAssist(): void {
		this.pendingAssistUntil = Date.now() + 15_000;
		if (this.sheet) this.sheet = undefined;
		if (this.attentionOpen) this.attentionOpen = false;
		if (this.palette) this.palette = false;
		if (this.quickAsk) this.quickAsk = false;
		if (this.active?.kind !== "chat") {
			const existing = this.tabs.find((t) => t.kind === "chat");
			if (existing) this.activate(existing);
		}
		this.touch();
		if (this.active?.kind === "chat") this.ask_("assist");
		else if (this.service.status === "ready") this.flushPendingAssist();
	}

	/** Consume a pending assistant dictation request if it has not expired. */
	takePendingAssist(): boolean {
		if (!this.pendingAssistUntil) return false;
		const fresh = Date.now() <= this.pendingAssistUntil;
		this.pendingAssistUntil = 0;
		return fresh;
	}

	private flushPendingAssist(): void {
		if (!this.pendingAssistUntil) return;
		if (Date.now() > this.pendingAssistUntil) {
			this.pendingAssistUntil = 0;
			return;
		}
		if (this.service.status !== "ready") return;
		if (this.active?.kind === "chat") {
			this.ask_("assist");
			return;
		}
		const existing = this.tabs.find((t) => t.kind === "chat");
		if (existing) {
			this.activate(existing);
			this.ask_("assist");
			return;
		}
		const agent = this.agents.find((a) => a.id === "main")?.id ?? this.agents[0]?.id;
		if (agent) void this.openTab(agent, "main", true);
	}

	/** A notification belongs to one machine even when another has an agent with the same name. */
	handleNotificationTap(tap: NotificationTap): void {
		if (!tap.machineId && !tap.agent) return;
		const hosts = this.prefs.hosts;
		const paired = tap.machineId && `paired:${tap.machineId}`;
		// Older daemons sent no id. Only a single saved machine is unambiguous.
		const host = paired ? (hosts.includes(paired) ? paired : tap.sshHost) : hosts.length === 1 ? hosts[0] : undefined;
		this.pendingNotificationTap = undefined;
		if (!host || !hosts.includes(host)) {
			this.flash("Couldn't identify the machine that sent this notification. Connect to it and try again.", "warn", 6000);
			return;
		}
		this.pendingNotificationTap = { tap, host };
		if (this.service.host !== host) void this.useMachine(host);
		else this.flushPendingNotificationTap();
	}

	/** Opens a conversation requested by a deep link (`pine://conversation/...` or `#conversation=...`). */
	async openConversationLink(ref: { agent: string; session: string }): Promise<void> {
		if (this.service.status !== "ready") {
			this.pendingConversationLink = ref;
			return;
		}
		if (!this.agent(ref.agent)) {
			const agents = await this.askAgents().catch(() => this.agents);
			this.agents = agents;
		}
		const where = this.remote ?? `this ${computerWord(this.platform)}`;
		if (!this.agent(ref.agent)) {
			this.flash(`There is no agent called ${ref.agent} on ${where}.`, "warn", 6000);
			return;
		}
		const hasNow = () =>
			ref.session === "main" ||
			Boolean(this.convOf(ref.agent, ref.session)) ||
			this.tabs.some((t) => t.kind === "chat" && t.agent === ref.agent && t.session === ref.session);
		if (!hasNow()) await this.refreshOneAgent(ref.agent);
		if (!hasNow()) {
			this.flash(`Conversation ${ref.agent}/${ref.session} was not found on ${where}.`, "warn", 6000);
			return;
		}
		await this.openTab(ref.agent, ref.session, true);
	}

	private flushPendingConversationLink(): void {
		const ref = this.pendingConversationLink;
		if (!ref || this.service.status !== "ready") return;
		this.pendingConversationLink = undefined;
		void this.openConversationLink(ref);
	}

	private flushPendingLiveShareLink(): void {
		const link = this.pendingLiveShareLink;
		if (!link || this.service.status !== "ready") return;
		this.pendingLiveShareLink = undefined;
		void this.redeemLiveShare(link);
	}

	private flushPendingNotificationTap(): void {
		const pending = this.pendingNotificationTap;
		if (!pending || this.service.status !== "ready" || this.service.host !== pending.host) return;
		this.pendingNotificationTap = undefined;
		if (this.prefs.hosts.includes(pending.host)) this.openNotificationTarget(pending.tap);
	}

	private openNotificationTarget(tap: NotificationTap): void {
		if (!tap.agent) return;
		const agent = tap.agent;
		const session = tap.session || "main";
		void this.openTab(agent, session, true).then(() => {
			const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
			if (!tab) return;
			if (tap.approvalId) {
				tab.dockOpen = tap.approvalId;
				tab.dockFolded = false;
				this.touch();
			} else if (tap.questionId !== undefined) {
				tab.dockOpen = "questions";
				tab.dockFolded = false;
				this.touch();
			}
		});
	}

	/**
	 * Content handed in by the OS share sheet on mobile. When the workspace is already open and
	 * Android Direct Share named a known target, stages it right away; otherwise waits for the owner
	 * to pick a destination in `ShareDialog` (or for the connection to finish).
	 */
	receiveShare(share: IncomingShare): void {
		const prev = this.pendingShare;
		if (prev?.id === share.id) return;
		if (!share.text?.trim() && !share.files?.length) {
			if (share.skipped?.length) this.flash(share.skipped[0], "bad", 6000);
			void bridge.clearShare?.(share.id).catch(() => {});
			return;
		}
		if (prev) void bridge.clearShare?.(prev.id).catch(() => {});
		this.shareFiles.clear();
		this.applyingShare = false;
		this.pendingShare = share;
		this.touch();
		this.tryDirectShare();
	}

	/** Read one staged file for the active pending share, caching bytes so preview + apply only cross the native bridge once. */
	async readSharedFile(shareId: string, fileId: string): Promise<string | undefined> {
		if (this.pendingShare?.id !== shareId || typeof bridge.readSharedFile !== "function") return undefined;
		const hit = this.shareFiles.get(fileId);
		if (hit) return hit;
		const read = bridge.readSharedFile(shareId, fileId).then((got) => got?.data, () => undefined);
		this.shareFiles.set(fileId, read);
		const data = await read;
		if (!data && this.shareFiles.get(fileId) === read) this.shareFiles.delete(fileId);
		return data;
	}

	/** If a pending share already names a known Direct Share target and the workspace is ready, apply it without prompting. */
	private tryDirectShare(): void {
		const share = this.pendingShare;
		if (!share?.target || this.applyingShare) return;
		if (this.service.status !== "ready" || !this.agents.length || !this.opened) return;
		if (!this.agent(share.target.agent)) return;
		void this.applyShare(share.target);
	}

	/** Stage the pending share into an existing conversation or a new draft for `dest.agent`. Never sends automatically. */
	async applyShare(dest: { agent: string; session?: string }): Promise<void> {
		const share = this.pendingShare;
		if (!share || this.applyingShare) return;
		const epoch = this.loadEpoch;
		this.applyingShare = true;
		this.touch();
		let tab: Tab | undefined;
		let overflow = false;
		let readErrors = 0;
		try {
			if (dest.session) {
				await this.openTab(dest.agent, dest.session, true);
				tab = this.tabs.find((t) => t.kind === "chat" && t.agent === dest.agent && t.session === dest.session);
			} else {
				tab = await this.openDraft({ agent: dest.agent, folder: "", reuse: true });
			}
			if (!tab || this.pendingShare !== share || this.loadEpoch !== epoch || !this.tabs.includes(tab)) return;
			// Read first. Cancelling or replacing a share must not leave half a message in the draft.
			const staged: Array<{ item: Attachment; mime: string }> = [];
			for (const f of share.files ?? []) {
				if (tab.attachments.length + staged.length >= 10) {
					overflow = true;
					break;
				}
				if (f.size > 20 * 1024 * 1024) continue;
				const duplicate = (a: Attachment) => a.name === f.name && a.size === f.size;
				if (tab.attachments.some(duplicate) || staged.some(({ item }) => duplicate(item))) continue;
				const data = await this.readSharedFile(share.id, f.id);
				if (this.pendingShare !== share || this.loadEpoch !== epoch || !this.tabs.includes(tab)) return;
				if (!data) readErrors++;
				else staged.push({ item: { name: f.name, size: f.size, data }, mime: f.mime });
			}
			const text = share.text?.trim();
			if (text) tab.draft = tab.draft.trim() ? `${tab.draft.trimEnd()}\n\n${text}` : text;
			for (const { item, mime } of staged) {
				if (tab.attachments.some((a) => a.name === item.name && a.size === item.size)) continue;
				if (tab.attachments.length >= 10) {
					overflow = true;
					break;
				}
				if (/^image\/(png|jpeg|gif|webp)$/.test(mime) && typeof URL !== "undefined" && typeof Blob !== "undefined") {
					try {
						item.preview = URL.createObjectURL(new Blob([bytesOf(item.data)], { type: mime }));
					} catch {
						// Preview is optional; the base64 attachment still sends cleanly.
					}
				}
				tab.attachments.push(item);
			}
			tab.touchDraft();
			this.dropShare();
			if (overflow) this.flash("At most 10 files per message — extra shared files were skipped.", "warn", 6000);
			else if (readErrors) this.flash("Some shared files could not be read.", "bad", 6000);
			else if (share.skipped?.length) this.flash(share.skipped[0], "warn", 6000);
		} finally {
			if (this.pendingShare === share) {
				this.applyingShare = false;
				this.touch();
			}
		}
	}

	/** Dismiss the pending share and discard any cached files on disk. */
	dropShare(): void {
		const share = this.pendingShare;
		this.pendingShare = undefined;
		this.shareFiles.clear();
		this.applyingShare = false;
		this.touch();
		if (share) void bridge.clearShare?.(share.id).catch(() => {});
	}

	/** Publish recent conversations and agents as Android Direct Share shortcuts when the list changes. */
	private syncShareTargets(): void {
		if (typeof bridge.setShareTargets !== "function" || !this.agents.length) return;
		const targets: ShareTarget[] = [];
		const recent: { agent: string; session: string; last: number; label: string }[] = [];
		for (const [agent, list] of this.conversations) {
			if (!this.agent(agent)) continue;
			for (const c of list) {
				if (c.session.endsWith("~u")) continue;
				recent.push({ agent, session: c.session, last: c.last ?? 0, label: this.titleOf(agent, c.session) });
			}
		}
		recent.sort((a, b) => b.last - a.last);
		for (const r of recent.slice(0, 4)) {
			targets.push({ id: `conv:${r.agent}:${r.session}`, label: r.label, subtitle: r.agent, agent: r.agent, session: r.session, rank: targets.length });
		}
		for (const a of orderShareAgents(this.agents, this.agentInFront()).slice(0, 4)) {
			targets.push({ id: `agent:${a.id}`, label: a.id, agent: a.id, rank: targets.length });
		}
		const sig = JSON.stringify(targets);
		if (sig === this.lastShareTargets) return;
		this.lastShareTargets = sig;
		void bridge.setShareTargets(targets).catch(() => {});
	}

	/** Whether the open pairing can be ended from the page: under a bridge that pairs from the owner's hand. */
	get canCancelPair(): boolean {
		return (this.pairsFromHand || this.canFindNearby) && this.service.status === "starting" && !!this.service.pairing;
	}

	/** End the open pairing, nothing kept: the bridge goes back to how it was before. */
	async cancelPair(): Promise<void> {
		if (!this.canCancelPair) return;
		this.pairCancelled = true;
		await this.attempt(() => bridge.stopPairing!());
	}

	/**
	 * Take a machine off the list. A paired computer is asked about first: forgetting it here leaves
	 * its access open, which only Remove in the Pine app on that computer closes.
	 */
	async forgetMachine(host: string, options?: { closeWindows?: boolean }): Promise<void> {
		if (isPaired(host)) {
			const name = this.nameOf(host);
			const sure = await this.pick({
				title: `Forget ${name}?`,
				items: [
					{ value: "forget", label: `Forget it on this ${this.device}`, about: `this ${this.device} stops listing it. The computer still accepts this ${this.device} until you remove it in the Pine app on ${name}, under Settings > Pair`, tone: "bad" },
					{ value: "no", label: "Cancel" },
				],
			});
			if (sure !== "forget") return;
		}
		const prefs = await this.attempt(() => (options ? bridge.forgetHost(host, options) : bridge.forgetHost(host)));
		if (prefs) {
			this.drafts.delete(host);
			this.draftsV++;
			this.persistDraftsNow();
			this.envSidebars.delete(host);
			if (typeof bridge.windowLayout !== "function") this.persistEnvSidebars();
			this.prefs = prefs;
			this.touch();
		}
	}

	/** Whether this bridge supports opening additional desktop windows. */
	get canOpenWindow(): boolean {
		return typeof bridge.newWindow === "function";
	}

	/** How many other open windows are currently viewing `host`. */
	otherWindowsOn(host: string): number {
		const total = this.openHosts.filter((h) => h === host).length;
		return Math.max(0, total - (this.service.host === host ? 1 : 0));
	}

	/** Open `host` (or this computer when omitted) in a new desktop window. */
	async openMachineWindow(host?: string): Promise<void> {
		if (!this.canOpenWindow) return;
		if (!host && !this.local) return;
		await this.attempt(() => bridge.newWindow!({ host: host ?? null }));
	}

	/** The name the owner sees for a machine of the list (machines.ts): a paired computer's name, never its id. */
	nameOf(host: string): string {
		return machineName(host, this.prefs.names);
	}

	/** Whether machines can be renamed: under a bridge that keeps their names (the web client's). */
	get canRename(): boolean {
		return typeof bridge.renameHost === "function";
	}

	/** Give a machine of the list another name, typed by the owner; the bridge cleans and cuts it. */
	async renameMachine(host: string): Promise<void> {
		if (!this.canRename) return;
		const typed = await this.pick({ title: `Rename ${this.nameOf(host)}`, items: [], free: true, placeholder: "The name this browser shows for it" });
		if (!typed?.trim()) return;
		const prefs = await this.attempt(() => bridge.renameHost!(host, typed));
		if (prefs) (this.prefs = prefs), this.touch();
	}

	/** Ask the pine that answered for its agents again, after loading them failed. */
	async reload(): Promise<void> {
		if (this.service.status !== "ready") return;
		this.loadError = undefined;
		this.touch();
		await this.load();
	}

	/** Monotonic epoch incremented on environment reset/load so stale async loads cannot overwrite a newer environment. */
	private loadEpoch = 0;

	/** A window-wide read may be overtaken by a later poll, a reload or a machine switch. */
	private refreshes = new Map<string, symbol>();
	private beginRefresh(name: string): () => boolean {
		const request = Symbol();
		this.refreshes.set(name, request);
		return () => this.refreshes.get(name) === request;
	}

	private resetReads(): void {
		this.loadEpoch++;
		this.refreshes.clear();
		this.convInFlight.clear();
		this.convAgain.clear();
		this.briefDetails.clear();
		this.ephemeralOriginPending.clear();
		this.clearPreviews();
		this.gitAsked++;
		this.gitPending = undefined;
		this.gitLastAt = 0;
		clearTimeout(this.gitDebounce);
		this.gitDebounce = undefined;
		clearTimeout(this.saidLater);
		this.saidLater = undefined;
		this.saidAt = 0;
		clearTimeout(this.diskTimer);
		this.diskTimer = undefined;
		clearTimeout(this.sidebarSaveTimer);
		this.sidebarSaveTimer = undefined;
		this.sidebarSaving = 0;
	}

	/** What the page knew of the pine it used, let go of when it uses another (keeping its drafts and sidebar config aside for when the owner returns). */
	private forgetPine(nextEnv: string): void {
		const prevEnv = this.activeEnv ?? this.envKey();
		this.saveOpenDrafts(prevEnv);
		if (this.opened || !this.envSidebars.has(prevEnv)) {
			this.envSidebars.delete(prevEnv);
			this.envSidebars.set(prevEnv, this.captureSidebar());
			if (typeof bridge.windowLayout !== "function") this.persistEnvSidebars();
		}
		this.activeEnv = nextEnv;
		this.resetReads();
		this.restoring = false;
		this.sideMemo = undefined;
		this.worktreeCache = undefined;
		this.selectedFrom = undefined;
		this.propGen.clear();
		this.ownFolderEvents.clear();
		this.ownRemoves.clear();
		this.skills = [];
		this.skillsLoaded = false;
		this.tabSkills.clear();
		this.skillsEpoch++;
		if (this.unread.id) toast.close(this.unread.id);
		this.unread = {};
		this.endNoModelNotice();
		this.later.clear();
		this.views = [];
		this.view = this.viewChosen = null;
		this.themes = [];
		this.loadingHost = undefined;
		this.opened = false;
		this.waitingSection = undefined;
		this.lostConnection = false;
		this.clearConnectionTimers();
		this.connectionBanner = "hidden";
		this.catchUpAgain.clear();
		this.toRead.clear();
		this.machinesChosen = undefined;
		if (Object.keys(this.browserAudio).length) {
			this.browserAudio = {};
			BROWSER_AUDIO.touch();
		}
		this.agents = [];
		this.peersStatus = undefined;
		this.peerAgents = [];
		this.peerChats = [];
		this.peerLanRequests = [];
		this.peerLanOutgoing = [];
		this.shares = new Map();
		this.remoteShares = [];
		this.guestDisplayName = "";
		this.liveShareSnapshots.clear();
		this.liveShareConnecting.clear();
		this.liveShareErrors.clear();
		this.roomPresence.clear();
		if (this.presenceCleanTimer !== undefined) {
			clearInterval(this.presenceCleanTimer);
			this.presenceCleanTimer = undefined;
		}
		this.typingSentAt.clear();
		this.seenSentMax.clear();
		this.sharesEnabled = false;
		this.sharesWebrtc = false;
		this.lastCreatedInviteLinks.clear();
		this.tabs = [];
		this.computerFloatDismissed.clear();
		this.syncComputerFloat();
		this.recentTabs = [];
		this.navHistory.clear();
		this.active = undefined;
		this.dock = dock.group();
		this.focus = undefined;
		this.chatLast = undefined;
		this.selected = new Set();
		this.searchQuery = "";
		this.searchOpen = false;
		this.clearRemoteSearch();
		this.applySidebar(this.envSidebars.get(nextEnv));
		if (typeof bridge.windowLayout !== "function") this.syncFlatSidebarStorage();
		this.pendingProjectReveal = undefined;
		this.conversations = new Map();
		this.taints = new Map();
		this.sessionModes = new Map();
		this.pins = new Set();
		this.zones = [];
		this.pinnedAt = 0;
		this.zoneOrderRaw = [];
		this.archived = new Map();
		this.busy = new Map();
		this.busySince = new Map();
		this.queued = new Map();
		this.subtasks = new Map();
		this.backgrounds = new Map();
		this.backgroundsV++;
		this.gitFolders = new Map();
		this.gitWorktrees = new Map();
		this.ended = new Map();
		// A wait for the end of the work was for that pine's work: the next one's would install in the middle of it.
		this.updateWhenDone = false;
		this.said = [];
		this.titles = new Map();
		this.titledTabs.clear();
		this.ephemeralMeta.clear();
		this.titled = false;
		this.themesRead = false;
		this.browserChecked = false;
		this.attentionOpen = false;
		this.attentionFocus = undefined;
		this.allApprovals.clear();
		this.allQuestions.clear();
		this.clearAttentionToasts();
		this.pendingFind = undefined;
		this.settingsAgent = undefined;
		this.codeFiles.clear();
		this.pendingCodeViews.clear();
		this.scrolls.clear();
		if (this.layoutSoon) ((clearTimeout(this.layoutSoon)), (this.layoutSoon = undefined));
		this.browser = undefined;
		this.notices = [];
		for (const t of this.timers) clearInterval(t);
		this.timers = [];
	}

	/** Refresh the list of other pine daemons currently running on this computer. */
	async refreshLocalDaemons(): Promise<void> {
		if (!this.local || typeof bridge.localDaemons !== "function") return;
		try {
			const list = await bridge.localDaemons();
			this.localDaemons = Array.isArray(list) ? list.filter((d): d is LocalDaemon => Boolean(d && typeof d.host === "string" && typeof d.home === "string")) : [];
			this.touch();
		} catch {
			// Best-effort discovery: keep the previous list on transient failures.
		}
	}

	/** Running local daemons whose home folder is not already saved in `prefs.hosts`. */
	get runningLocalDaemons(): LocalDaemon[] {
		const fold = this.platform === "darwin" || this.platform === "win32";
		const norm = (p: string) => (fold ? p.toLowerCase() : p);
		const saved = new Set(this.prefs.hosts.map(localHomeOf).filter((p): p is string => Boolean(p)).map(norm));
		return this.localDaemons.filter((d) => !saved.has(norm(d.home)));
	}

	/** Whether a saved `local:<path>` environment currently has a running daemon. */
	isLocalDaemonRunning(host: string): boolean {
		const dir = localHomeOf(host);
		if (!dir) return false;
		const fold = this.platform === "darwin" || this.platform === "win32";
		const norm = (p: string) => (fold ? p.toLowerCase() : p);
		return this.localDaemons.some((d) => norm(d.home) === norm(dir));
	}

	/** The machine whose pine the app uses, by its short name; none when it is on this computer (primary or another local home). */
	get remote(): string | undefined {
		const s = this.service;
		if (isLocalHome(s.host)) return undefined;
		return s.status === "ready" ? s.label : s.host && this.nameOf(s.host);
	}

	/**
	 * The host key the connection stopped at and nobody has trusted yet (never one that changed), when
	 * the bridge keeps host keys of its own (the mobile app's): the fingerprint the page shows and offers to trust.
	 */
	get keyToTrust(): { host: string; fingerprint: string } | undefined {
		const s = this.service;
		if (s.status !== "error" || !s.host || !s.fingerprint || s.changed !== false || typeof bridge.trustHostKey !== "function") return undefined;
		return { host: s.host, fingerprint: s.fingerprint };
	}

	/** The owner's yes to the host key the page showed: exactly that fingerprint, which the bridge then connects with. */
	async trustHostKey(key: { host: string; fingerprint: string }): Promise<void> {
		await this.attempt(() => bridge.trustHostKey!(key.host, key.fingerprint));
	}

	private clearGraceTimer(): void {
		if (this.connGraceTimer) {
			clearTimeout(this.connGraceTimer);
			this.connGraceTimer = undefined;
		}
	}

	private clearConnectionTimers(): void {
		this.clearGraceTimer();
	}

	/** Whether an already-open workspace is staying mounted across a transient (passing) remote outage. */
	get reconnectingInPlace(): boolean {
		return this.opened && this.agents.length > 0 && !this.stayInGate && this.service.status === "error" && this.service.passing === true;
	}

	/** Non-blocking connection status payload for MachineButton and the collapsed-sidebar trigger; undefined when connected or in grace period. */
	get connectionNotice(): { phase: "reconnecting" | "offline"; label?: string; detail?: string } | undefined {
		if (!this.opened || this.connectionBanner === "hidden") return undefined;
		const remembered = this.lastReadyLabel && this.lastReadyLabel.host === this.service.host ? this.lastReadyLabel.label : undefined;
		const label = remembered ?? this.remote ?? (isLocalHome(this.service.host) ? (this.service.status === "ready" ? this.service.label : this.nameOf(this.service.host!)) : undefined);
		let detail: string | undefined;
		if (this.connectionBanner === "offline" && this.service.status === "error") {
			const first = this.service.message.split(/\r?\n/)[0]?.trim() ?? "";
			const sentence = first.split(/\.\s+/)[0]?.trim() ?? first;
			if (sentence) detail = sentence.length > 96 ? `${sentence.slice(0, 95)}…` : sentence;
		}
		return { phase: this.connectionBanner, label, detail };
	}

	/** Reveal the non-blocking connection indicator immediately if the owner tries to act during the 1.5 s grace window. */
	revealReconnecting(): void {
		if (!this.connected && this.opened && this.connectionBanner === "hidden") {
			this.clearGraceTimer();
			this.connectionBanner = this.reconnectingInPlace ? "offline" : "reconnecting";
			this.touch();
		}
	}

	/** Immediately retry the current connection from the non-blocking workspace banner without leaving the workspace. */
	async retryConnection(): Promise<void> {
		if (this.connectionBanner === "offline") {
			this.connectionBanner = "reconnecting";
			this.touch();
		}
		await bridge.retry();
	}

	/** Whether the client is reconnecting into the workspace shell rather than waiting on the Gate. */
	get connecting(): boolean {
		return this.stateRead && !this.stayInGate && isConnecting(this.service, this.opened, this.loadError);
	}

	/** Whether the workspace shell is waiting for its first daemon load (no agents loaded yet), distinct from a mid-session reconnect. */
	get waitingForDaemon(): boolean {
		return this.connecting && !this.agents.length;
	}

	/** Whether the workspace shell is still completing its initial load (connecting and restoring tabs before `opened` becomes true). */
	get loadingWorkspace(): boolean {
		return this.connecting && !this.opened;
	}

	/** Active Settings section, defaulting to Pair while the workspace is still loading without overwriting the owner's saved `section`. */
	get settingsSection(): string {
		return this.loadingWorkspace ? (this.waitingSection ?? "pair") : this.section;
	}

	/** Which view of the machines is shown, and with which controls (`machinesView`): for the first screen and Settings > Environments alike. */
	get machinesShown(): ReturnType<typeof machinesView> {
		return machinesView({ canPair: this.canPair, canAddHost: this.canAddHost, hosts: this.prefs.hosts, chosen: this.machinesChosen, connecting: isConnecting(this.service, this.opened, this.loadError) });
	}

	/** The owner's choice of a view of the machines, by the link to SSH or the back control. */
	showMachines(view: MachinesViewName): void {
		this.machinesChosen = view;
		this.touch();
	}

	/**
	 * Whether the owner can let go of the machine in use and come back to the list: only under a bridge
	 * with no local machine that offers it (the web client's), and only while a machine is in use, being reached or
	 * not reached: the web bridge keeps trying one in error, and Forget would drop its host key.
	 */
	get canDisconnect(): boolean {
		const s = this.service;
		return !this.local && typeof bridge.disconnect === "function" && !!s.host;
	}

	/** Let go of the machine in use, which stays on the list with its host key: the bridge says the new state, and the page shows the machines. */
	async disconnect(): Promise<void> {
		if (!this.canDisconnect) return;
		const prefs = await this.attempt(() => bridge.disconnect!());
		if (!prefs) return;
		this.machinesChosen = undefined;
		this.prefs = prefs;
		this.touch();
	}

	/** Use the pine of a machine of the list, or with none this computer's: the window shows that pine's agents and its own tabs. */
	async useMachine(host?: string): Promise<void> {
		if (this.pendingNotificationTap?.host !== host) this.pendingNotificationTap = undefined;
		if (host === this.service.host && this.service.status === "ready") return;
		// No "this computer" to use: the bridge is never asked for it.
		if (!host && !this.local) return;
		this.machinesChosen = undefined;
		await this.attempt(() => bridge.use(host));
	}

	/**
	 * A folder for a conversation: chosen in the Finder for this computer's pine; for another
	 * machine's, its path there is typed, since the Finder shows this computer's folders.
	 */
	async chooseFolder(title: string): Promise<string | undefined> {
		const on = this.remote;
		if (!on) {
			this.choosingFolder = true;
			this.touch();
			try {
				return await bridge.pickFolder(title);
			} finally {
				this.choosingFolder = false;
				this.touch();
			}
		}
		const typed = await this.pick({ title: `${title} (on ${on})`, items: [], free: true, placeholder: `The folder's full path on ${on}, such as ~/projects/site` });
		return typed?.trim() || undefined;
	}

	/** Everything that is asked once the daemon answers: the agents, the tabs of last time, what waits for an answer. */
	private async load(): Promise<void> {
		const envKey = this.service.host ?? "";
		if (this.loadingHost === envKey) return;
		this.loadingHost = envKey;
		this.resetReads();
		const epoch = this.loadEpoch;
		try {
			await this.loadInner(epoch);
		} finally {
			if (this.loadingHost === envKey && this.loadEpoch === epoch) this.loadingHost = undefined;
		}
	}

	private async loadInner(epoch: number): Promise<void> {
		// Asked along with the agents, and not after them: over a phone's link every round trip is felt.
		const earlyTabs = SPARING ? api.tabs().catch(() => undefined) : undefined;
		try {
			const agents = await this.askAgents();
			if (epoch !== this.loadEpoch) return;
			this.agents = agents;
			this.scopeToAgents();
		} catch (e) {
			if (epoch !== this.loadEpoch) return;
			// Said in the gate, which would otherwise wait for agents that are not coming. Once the page is open
			// (the same pine started again) the gate is not shown, so it is said where the owner is too.
			this.loadError = errText(e);
			if (this.opened) this.flash(this.loadError, "bad");
			else this.stayInGate = true;
			return this.touch();
		}
		for (const a of this.agents) learnHome(a.workspace);
		void this.checkSkills();
		void this.skillsChanged();
		void this.refreshPeers();
		// The browser build is fetched onto this computer: another machine's pine is not asked about it here.
		if (!this.remote) void this.checkBrowser();
		else ((this.browserChecked = true), this.touch());
		void this.checkNotices();
		void this.checkLateSchedules();
		for (const t of this.timers) clearInterval(t);
		// The app shows an agent's browser itself, in its aside: the daemon is told so while the app runs, and the browser opens no window.
		const embedded = () => void api.browserEmbedded().catch(() => {});
		embedded();
		this.timers = [window.setInterval(() => this.tickPrograms(), 3000), window.setInterval(() => void this.refreshTaints(), 20_000), window.setInterval(() => void this.refreshAgents(), 8000), window.setInterval(embedded, 30_000)];
		const first = this.agents.find((a) => a.main) ?? this.agents[0];
		if (!first) {
			// The timers run on: refreshAgents loads the page once an agent is made there.
			this.loadError = NO_AGENTS;
			this.stayInGate = true;
			return this.touch();
		}
		const initialTab = this.initialTab;
		const initialDraft = this.initialDraft;
		const initialLayout = this.initialLayout;
		const startNoTab = this.startNoTab;
		this.initialTab = undefined;
		this.initialDraft = undefined;
		this.initialLayout = undefined;
		this.startNoTab = false;

		// A daemon that was started again: what the tabs showed is asked for anew. What was typed in them is not
		// the daemon's to give back, so it is kept as a closed tab keeps it (`shut`), and `openTab` takes it up again.
		// If the owner opened Settings while waiting for the daemon, keep that same Tab mounted across tab restore
		// so Settings does not flash away or lose typed form state while `/ui/tabs` is in flight.
		const waitingSettings = !this.opened ? this.tabs.find((t) => t.kind === "settings") : undefined;
		const isWaitingSettings = (t: Tab) => t.kind === "settings" && (t === waitingSettings || this.waitingSection !== undefined);
		let keepSettingsSection: string | undefined;
		let keepSettingsAgent: string | undefined;
		this.saveOpenDrafts();
		this.tabs = waitingSettings ? [waitingSettings] : [];
		this.recentTabs = [];
		this.navHistory.clear();
		this.active = waitingSettings;
		this.dock = waitingSettings ? dock.group([waitingSettings.item], waitingSettings.item) : dock.group();
		this.focus = waitingSettings ? this.dock.id : undefined;
		this.chatLast = undefined;
		this.opened = false;
		/** How the tabs were arranged, where that was kept; else which panes were open. */
		let kept: unknown;
		let panes = { code: false, view: this.chromeView };
		let restoredEvents: Tab | undefined;
		// The window shows once the agents and the tabs are known: the tabs are filled behind it, the one in front first.
		// Each fill reads its own conversation and writes its own tab only, so the others are filled side by side.
		this.restoring = true;
		try {
			if (initialTab) {
				if (this.agent(initialTab.agent)) {
					if (initialDraft) {
						this.envDrafts().set(`${initialTab.agent}:${initialTab.session}`, {
							draft: initialDraft.draft,
							attachments: initialDraft.attachments,
							quotes: initialDraft.quotes ?? [],
							references: initialDraft.references ?? [],
						});
					}
					await this.openTab(initialTab.agent, initialTab.session, false, false);
				} else {
					await this.openTab(first.id, "main", false, false);
				}
				if (epoch !== this.loadEpoch) return;
				this.activate(this.tabs.find((t) => !isWaitingSettings(t)) ?? this.tabs[0]);
				panes = { code: false, view: false };
			} else if (initialLayout) {
				if (initialLayout.codeView && isCodeView(initialLayout.codeView)) this.codeView = initialLayout.codeView;
				if (this.codeView === "files" || this.codeView === "artifacts") this.filesView = this.codeView;
				if (initialLayout.changesRange && isChangesRange(initialLayout.changesRange)) this.lastChangesRange = initialLayout.changesRange;
				else if (isChangesRange(this.codeView)) this.lastChangesRange = this.codeView;
				this.applyCodeDock(initialLayout.codeDock);
				if (initialLayout.codeFiles) this.codeFiles = new Map(Object.entries(initialLayout.codeFiles));
				if (initialLayout.scroll) this.scrolls = new Map(Object.entries(initialLayout.scroll));
				if (initialLayout.settings?.section) this.section = initialLayout.settings.section;
				if (!this.tabs.some((t) => isWaitingSettings(t))) {
					this.settingsAgent = initialLayout.settings?.agent && this.agents.some((a) => a.id === initialLayout.settings?.agent) ? initialLayout.settings.agent : undefined;
				}
				const again = initialLayout.tabs.filter((t) => this.agents.some((a) => a.id === t.agent));
				for (const t of again) {
					await this.openTab(t.agent, t.session, false, false);
					if (epoch !== this.loadEpoch) return;
				}
				for (const kind of nonChatTabsIn(initialLayout.dock, initialLayout.activeItem)) {
					if (this.tabs.some((t) => t.kind === kind)) continue;
					const tab = new Tab(kind, kind, "");
					tab.loaded = true;
					this.tabs.push(tab);
					if (kind === "events") restoredEvents = tab;
				}
				if (!this.tabs.some((t) => !isWaitingSettings(t)) && !initialLayout.noTab) {
					await this.openTab(first.id, "main", false, false);
					if (epoch !== this.loadEpoch) return;
				}
				if (this.tabs.length) {
					const chats = this.tabs.filter((t) => t.kind === "chat");
					const wanted = initialLayout.activeItem;
					const frontTab = wanted
						? isNonChatTab(wanted)
							? this.tabs.find((t) => t.kind === wanted)
							: this.tabs.find((t) => t.kind === "chat" && t.agent === wanted.agent && t.session === wanted.session)
						: undefined;
					this.activate(frontTab ?? chats[Math.min(initialLayout.active, Math.max(0, chats.length - 1))] ?? this.tabs[0]);
				}
				kept = initialLayout.dock;
				panes = { code: initialLayout.code === true, view: initialLayout.view === true };
			} else if (startNoTab) {
				// Generic New Window on an environment already viewed by another window starts on NoTab.
				panes = { code: false, view: false };
			} else {
				const saved = (await earlyTabs) ?? await api.tabs().catch(() => ({ tabs: [] as Array<{ agent: string; session: string; title?: string }>, active: 0, code: false, titled: false }));
				if (epoch !== this.loadEpoch) return;
				// The page of the web client and the mobile app keeps its arrangement itself: the daemon keeps the tabs.
				if (typeof bridge.windowLayout !== "function") {
					kept = localDock();
					this.applyCodeDock(localCodeDock());
				}
				const again = saved.tabs.filter((t) => this.agents.some((a) => a.id === t.agent));
				for (const t of again) {
					const key = `${t.agent}:${t.session}`;
					if (typeof t.title === "string" && t.title) this.titles.set(key, t.title);
					else if (saved.titled) this.titles.delete(key);
					if (saved.titled || t.title) this.titledTabs.add(key);
					await this.openTab(t.agent, t.session, false, false);
					if (epoch !== this.loadEpoch) return;
				}
				for (const kind of nonChatTabsIn(kept)) {
					if (this.tabs.some((t) => t.kind === kind)) continue;
					const tab = new Tab(kind, kind, "");
					tab.loaded = true;
					this.tabs.push(tab);
					if (kind === "events") restoredEvents = tab;
				}
				if (!this.tabs.some((t) => !isWaitingSettings(t))) await this.openTab(first.id, "main", false, false);
				if (epoch !== this.loadEpoch) return;
				const chats = this.tabs.filter((t) => t.kind === "chat");
				this.activate(chats[again.length ? Math.min(saved.active, chats.length - 1) : 0] ?? this.tabs[0]);
				panes.code = saved.code === true;
			}
		} finally {
			if (epoch === this.loadEpoch) {
				const openedWhileLoading = this.tabs.some((t) => isWaitingSettings(t));
				keepSettingsSection = openedWhileLoading ? (this.waitingSection ?? "pair") : undefined;
				keepSettingsAgent = openedWhileLoading ? this.settingsAgent : undefined;
				this.restoring = false;
				this.opened = true;
				this.stayInGate = false;
				this.waitingSection = undefined;
				this.machinesChosen = undefined;
			}
		}
		if (epoch !== this.loadEpoch) return;
		this.arrange(kept, panes);
		if (keepSettingsSection) this.openSettings(keepSettingsSection, keepSettingsAgent);
		this.saveTabs();
		if (restoredEvents) void this.fillEvents(restoredEvents);
		const front = this.active as Tab | undefined;
		const rest = this.tabs.filter((t) => t !== front && t.kind === "chat");
		void (async () => {
			if (SPARING) for (const t of rest) this.toRead.set(t, () => this.fill(t));
			if (front?.kind === "chat") await this.fill(front);
			if (epoch !== this.loadEpoch) return;
			await (SPARING ? this.readRest() : Promise.all(rest.map((t) => this.fill(t))));
		})();
		void this.refreshTaints();
		void this.refreshConversations();
		void this.refreshSidebar();
		if (this.palette || this.isSearching()) void this.refreshSaid(true);
		void this.pending();
		void this.refreshThemes();
		void this.refreshViews();
		void this.refreshToolCalls();
		this.touch();
		this.tryDirectShare();
		// A fresh pine whose agents cannot answer is set up first (a window opened for one conversation, or a pine past onboarding, is left as is).
		if (this.shouldAutoOpenSetup && !initialTab && !startNoTab) await this.openSetup();
	}

	/**
	 * Asks pine for its themes and draws the window in the one in force. The main process is handed
	 * it too, so that the window opens in it next time (and its frame and background follow it).
	 */
	async refreshThemes(): Promise<void> {
		const current = this.beginRefresh("themes");
		const got = await api.themes().catch(() => undefined);
		if (!current()) return;
		if (!got) return void ((this.themesRead = true), this.touch());
		this.themesRead = true;
		this.themes = got.themes;
		this.theme = got.theme;
		const look = cleanLook(got.themes.find((t) => t.id === got.theme));
		applyLook(look);
		const serialized = look ? JSON.stringify(look) : undefined;
		if (look && serialized !== this.sentLook) {
			this.sentLook = serialized;
			const prefs = await bridge.prefs({ look }).catch(() => undefined);
			if (prefs && current()) this.prefs = prefs;
		}
		this.touch();
	}

	async refreshToolCalls(): Promise<void> {
		const current = this.beginRefresh("toolCalls");
		const list = await api.settings().catch(() => []);
		if (!current()) return;
		const now = list.find((s) => s.key === "ui.toolCalls")?.now;
		const mode = now === "compact" || now === "extended" ? now : "standard";
		const replyNow = list.find((s) => s.key === "defaults.replySuggestions")?.now;
		const replySuggestions = replyNow !== "false";
		const titlesNow = list.find((s) => s.key === "defaults.chatTitles")?.now;
		const chatTitles = titlesNow !== "false" && titlesNow !== "off";
		if (mode === this.toolCalls && replySuggestions === this.replySuggestions && chatTitles === this.chatTitles) return;
		this.toolCalls = mode;
		this.replySuggestions = replySuggestions;
		this.chatTitles = chatTitles;
		this.touch();
	}

	/** Effective window backdrop material and surface opacity for this platform. */
	get appearance(): WindowAppearance {
		return cleanAppearance(this.prefs.appearance, this.platform);
	}

	/** Whether this window currently renders translucent surfaces over an OS backdrop. */
	get translucent(): boolean {
		if (!this.windowAppearance) return false;
		return this.windowAppearance.live ? isTranslucentMaterial(this.appearance.material) : this.windowAppearance.active;
	}

	/** On Linux, `transparent` is set at window creation: true when the saved material differs from this window's backing. */
	get appearanceNeedsReopen(): boolean {
		return Boolean(this.windowAppearance && !this.windowAppearance.live && isTranslucentMaterial(this.appearance.material) !== this.windowAppearance.active);
	}

	/** Live preview while dragging the opacity slider, without writing prefs.json on every pixel. */
	previewAppearance(patch: Partial<WindowAppearance>): void {
		const next = cleanAppearance({ ...this.appearance, ...patch }, this.platform, this.appearance);
		this.prefs = { ...this.prefs, appearance: next };
		applyAppearance(next, this.windowAppearance);
		this.touch();
	}

	/** Persists a change to window backdrop material or surface opacity and applies it live across desktop windows. */
	async setAppearance(patch: Partial<WindowAppearance>): Promise<void> {
		const next = cleanAppearance({ ...this.appearance, ...patch }, this.platform, this.appearance);
		this.prefs = { ...this.prefs, appearance: next };
		applyAppearance(next, this.windowAppearance);
		this.touch();
		this.prefs = await bridge.prefs({ appearance: next }).catch(() => this.prefs);
		applyAppearance(this.appearance, this.windowAppearance);
		this.touch();
	}

	/** Whether there is a view to show here: built-in internal views run everywhere; custom script frames run only where `viewsHere` is true. */
	get hasView(): boolean {
		return Boolean(this.view) && (this.viewsHere || this.view === "overview" || this.view === "agents");
	}

	/** Asks pine which views there are and which one is in force. */
	async refreshViews(): Promise<void> {
		const current = this.beginRefresh("views");
		const got = await api.views().catch(() => undefined);
		if (!got || !current()) return;
		const remembered = (() => {
			try {
				return localStorage.getItem("pine.views.current");
			} catch {
				return null;
			}
		})();
		if (this.viewsHere) {
			this.views = got.views;
			const fallback = !got.chosen && remembered ? got.views.find((v) => v.id === remembered && !v.problem)?.id : undefined;
			this.view = got.chosen === "off" ? null : (fallback ?? got.view);
		} else {
			// Outside the desktop app, only built-in internal views run (never sandboxed script iframes).
			const native = got.views.filter((v) => v.native || v.id === "overview" || v.id === "agents");
			this.views = native;
			const fallback = !got.chosen && remembered ? native.find((v) => v.id === remembered)?.id : undefined;
			this.view = got.chosen === "off" ? null : (fallback ?? native.find((v) => v.id === got.view)?.id ?? native[0]?.id ?? null);
		}
		this.viewChosen = got.chosen;
		if (got.chosen && got.chosen !== "off" && this.view) {
			try {
				localStorage.setItem("pine.views.current", this.view);
			} catch {
				// Private browsing or unavailable storage.
			}
		}
		if (!this.hasView) {
			const open = this.tabs.find((t) => t.kind === "view");
			if (open) this.closeTab(open);
		}
		this.touch();
	}

	/** The owner picks a view, or "off": `ui.view` in pine.json (and cached locally so switching is instant and retained). */
	async setView(id: string): Promise<void> {
		try {
			if (id === "off") localStorage.removeItem("pine.views.current");
			else localStorage.setItem("pine.views.current", id);
		} catch {
			// Private browsing or unavailable storage.
		}
		if (id === "off") {
			this.view = null;
			this.viewChosen = "off";
		} else if (this.views.some((v) => v.id === id && !v.problem)) {
			this.view = id;
			this.viewChosen = id;
		}
		this.touch();
		const done = await this.attempt(() => api.setSetting("ui.view", id));
		if (done) await this.refreshViews();
	}

	/** The owner picks a theme: `ui.theme` in pine.json, set through pine as any of its settings. */
	async setTheme(id: string): Promise<void> {
		const done = await this.attempt(() => api.setSetting("ui.theme", id));
		if (done) await this.refreshThemes();
	}

	/** The agents, the main one first: it is the one that administers the others. */
	async askAgents(): Promise<AgentInfo[]> {
		const epoch = this.loadEpoch;
		const list = await api.agents();
		return epoch === this.loadEpoch ? [...list].sort((a, b) => Number(b.main) - Number(a.main)) : this.agents;
	}

	private forgetAgentLists(id: string): void {
		this.conversations.delete(id);
		this.convAgain.delete(id);
		this.briefDetails.delete(id);
		this.clearPreviews(id);
	}

	/**
	 * Ask which agents there are now. Another hand can make, change or remove one at any time: the
	 * main agent when it is asked to, a `pine agent` command, the terminal UI. The daemon does not
	 * announce it, so it is asked: now and then, when the window comes to the front, and whenever
	 * something happened that may have been it.
	 */
	async refreshAgents(): Promise<void> {
		if (this.service.status !== "ready") return;
		const current = this.beginRefresh("agents");
		const list = await this.askAgents().catch(() => undefined);
		if (!list || !current() || JSON.stringify(this.agents) === JSON.stringify(list)) return;
		const before = new Set(this.agents.map((a) => a.id));
		const after = new Set(list.map((a) => a.id));
		const fresh = [...after].filter((id) => !before.has(id));
		const gone = [...before].filter((id) => !after.has(id));
		const had = this.hasModel;
		this.agents = list;
		// The model was lost while still in initial setup (signed out, a server removed): the setup conversation
		// comes again, behind Settings if Settings is in front. Once past onboarding or while other agents still
		// work, do not hijack the window back into Onboarding.
		if (had && this.shouldAutoOpenSetup && this.opened) void this.openSetup(this.active?.kind !== "settings");
		if (this.hasModel) this.endNoModelNotice();
		for (const a of list) learnHome(a.workspace);
		// The pine had no agents when the page was loaded and has one now: the page is loaded, not left on that screen.
		if (!this.opened && this.loadError === NO_AGENTS && list.length) {
			this.loadError = undefined;
			return this.load();
		}
		// An agent that is gone has no conversations to show.
		for (const id of gone) {
			this.forgetAgentLists(id);
			this.navHistory.removeAgent(id);
			this.shut(this.tabs.filter((x) => x.agent === id && (x.kind === "chat" || x.kind === "task")));
		}
		if (gone.length) this.scopeToAgents();
		this.touch();
		for (const id of fresh) void this.refreshConversations(id);
	}

	/** True when `id` is a remote peer agent target (`<agent>@<peer>`). */
	isPeerTarget(id: string): boolean {
		const at = id.indexOf("@");
		return at > 0 && at < id.length - 1;
	}

	/** Virtual read-only `AgentInfo` for a remote peer agent (`<agent>@<peer>`) so sidebar sections, rows, pickers, and composer footer treat it uniformly. */
	peerAgentInfo(target: string): AgentInfo | undefined {
		if (!this.isPeerTarget(target)) return undefined;
		const at = target.indexOf("@");
		const peerName = target.slice(at + 1);
		const remote = this.peerAgents.find((p) => p.target === target);
		const mode = (remote?.mode as AgentInfo["mode"] | undefined) ?? "auto";
		return {
			id: target,
			main: false,
			description: remote?.description || `Remote agent on ${peerName}`,
			workspace: `${peerName} workspace`,
			model: remote?.model || peerName,
			mode,
			thinking: remote?.thinking || "low",
			delegates: [],
		};
	}

	/** Remote catalog entry (`RemoteTargetEntry`) for a `<agent>@<peer>` target, if currently known. */
	peerAgentEntry(target: string): RemoteTargetEntry | undefined {
		return this.peerAgents.find((p) => p.target === target);
	}

	/** Paired computers always allow file attachments. */
	peerCanAttach(_tab: Tab): boolean {
		return true;
	}

	/** Convert persisted `DirectPeerMessage` turns into standard transcript `Item`s shared with `Conversation.tsx`. */
	private peerMessagesToItems(target: string, messages: DirectPeerMessage[]): Item[] {
		const out: Item[] = [];
		for (const m of messages) {
			if (m.role === "user") {
				out.push({ id: uid(), v: 1, t: "user", text: m.text, ...(m.files?.length ? { files: m.files } : {}), at: m.ts });
			} else if (m.role === "error") {
				out.push({ id: uid(), v: 1, t: "note", tone: "bad", text: m.text });
			} else {
				const text = m.files?.length ? `${m.text}\n\n${m.files.map((f) => `\`${f}\``).join(" · ")}` : m.text;
				out.push({ id: uid(), v: 1, t: "answer", task: 0, agent: target, text, live: false, at: m.ts });
			}
		}
		return out;
	}

	private async loadPeerFolder(tab: Tab): Promise<void> {
		if (tab.kind !== "peer-chat") return;
		const session = tab.viewSession;
		const [info, modelRes, thinkingRes, modeRes] = await Promise.all([
			api.folder(tab.agent, session).catch(() => undefined),
			tab.peerRemoteSession ? api.sessionModel(tab.agent, tab.peerRemoteSession).catch(() => undefined) : Promise.resolve(undefined),
			tab.peerRemoteSession ? api.sessionThinking(tab.agent, tab.peerRemoteSession).catch(() => undefined) : Promise.resolve(undefined),
			tab.peerRemoteSession ? api.sessionMode(tab.agent, tab.peerRemoteSession).catch(() => undefined) : Promise.resolve(undefined),
		]);
		if (!this.tabs.includes(tab)) return;
		let dirty = false;
		if (info && (tab.folder !== info.folder || tab.workspace !== info.workspace)) {
			tab.folder = info.folder;
			tab.workspace = info.workspace;
			tab.codeTick++;
			dirty = true;
		}
		if (modelRes && modelRes.override !== tab.model) {
			tab.model = modelRes.override;
			dirty = true;
		}
		if (thinkingRes && thinkingRes.override !== tab.reasoning) {
			tab.reasoning = thinkingRes.override;
			dirty = true;
		}
		if (modeRes && modeRes.override !== tab.mode) {
			tab.mode = modeRes.override;
			dirty = true;
		}
		if (dirty) {
			tab.touch();
			this.touch();
		}
	}

	private resetPeerTurnState(tab: Tab): void {
		tab.thinking = false;
		tab.toolCalls = 0;
		tab.tokens = { input: 0, output: 0, cached: 0, reasoning: 0 };
		tab.speed = undefined;
		tab.work = undefined;
		tab.said = undefined;
		tab.lastThought = undefined;
		tab.roots.clear();
		tab.thoughts.clear();
		tab.answers.clear();
		tab.tools.clear();
		tab.streamed.clear();
		tab.children.clear();
		tab.designTouchesByTask.clear();
	}

	private applyPeerLiveEvent(tab: Tab, ev: { topic?: unknown; payload?: unknown; ts?: unknown }, opts?: { replay?: boolean }): void {
		if (typeof ev?.topic !== "string") return;
		const parts = ev.topic.split("/");
		if (parts[0] !== "agent" || !parts[2]) return;
		const kind = parts[2];
		const ep = (ev.payload && typeof ev.payload === "object" ? ev.payload : {}) as Record<string, any>;
		const taskId = Number(ep.task);
		if (Number.isFinite(taskId) && kind === "started" && (ep.parent === undefined || ep.root === undefined || Number(ep.root) === taskId)) {
			tab.roots.add(taskId);
		}
		const own = Number.isFinite(taskId) && tab.roots.has(taskId);
		if (own && (kind === "done" || kind === "failed")) return;
		const depth = own ? 0 : Math.max(1, Number(ep.depth ?? 1));
		const ts = typeof ev.ts === "number" && ev.ts > 0 ? ev.ts : Date.now();
		const payload = depth === 0 ? { ...ep, agent: tab.agent } : ep;
		this.live(tab, kind, payload, depth, { replay: opts?.replay, ts });
	}

	private finishPeerTurn(tab: Tab, at: number): void {
		for (const id of [...tab.thoughts.keys()]) this.endThought(tab, id, undefined, at);
		for (const id of [...tab.answers.keys()]) this.endAnswer(tab, id, at);
		tab.thinking = false;
		tab.running.clear();
		this.endWork(tab, at);
		tab.tools.clear();
		tab.children.clear();
	}

	private deliverPeerReply(tab: Tab, reply: DirectPeerMessage): void {
		if (reply.role === "error") {
			tab.items.push({ id: uid(), v: 1, t: "note", tone: "bad", text: reply.text });
		} else {
			const replyText = reply.files?.length ? `${reply.text}\n\n${reply.files.map((f) => `\`${f}\``).join(" · ")}` : reply.text;
			const streamed = tab.said?.item;
			if (streamed && tab.items.includes(streamed)) {
				streamed.text = replyText;
				streamed.live = false;
				streamed.at = reply.ts;
				streamed.v++;
				this.readAloudHooks?.onMessageEnd(tab, streamed.task, "stop");
			} else {
				const touches = [...tab.designTouchesByTask.values()].at(-1);
				tab.items.push({ id: uid(), v: 1, t: "answer", task: 0, agent: tab.agent, text: replyText, live: false, ...(touches?.length ? { designTouches: touches } : {}), at: reply.ts });
				if (reply.text) {
					this.readAloudHooks?.onDelta(tab, 0, reply.text);
					this.readAloudHooks?.onMessageEnd(tab, 0, "stop");
				}
			}
		}
		tab.said = undefined;
		tab.roots.clear();
		tab.streamed.clear();
		tab.designTouchesByTask.clear();
	}

	private async syncPeerChat(tab: Tab): Promise<void> {
		if (tab.kind !== "peer-chat" || !tab.peerName || !tab.peerAgent) return;
		const wasIdle = !tab.busy && !tab.peerPendingSend;
		const data = await api.peersChat(tab.peerName, tab.peerAgent, tab.session).catch(() => undefined);
		if (!this.tabs.includes(tab) || tab.peerPendingSend || (wasIdle && tab.busy)) return;
		if (data) {
			const messages = data.messages ?? [];
			const unchanged =
				tab.loaded &&
				!data.running &&
				!tab.busy &&
				messages.length === tab.peerMessageIds.size &&
				messages.every((m) => Boolean(m.id) && tab.peerMessageIds.has(m.id));
			if (!unchanged) {
				tab.peerMessageIds.clear();
				for (const m of messages) if (m.id) tab.peerMessageIds.add(m.id);
				tab.items = this.peerMessagesToItems(tab.agent, messages);
			}
			if (data.meta?.remoteSession) tab.peerRemoteSession = data.meta.remoteSession;
			if (data.meta?.model) tab.model = data.meta.model;
			if (data.meta?.thinking) tab.reasoning = data.meta.thinking;
			if (data.meta?.mode && MODES.some((m) => m.value === data.meta?.mode)) tab.mode = data.meta.mode as Tab["mode"];
			const key = `${tab.agent}:${tab.session}`;
			if (data.running) {
				tab.peerCanceled = false;
				this.resetPeerTurnState(tab);
				tab.running.add(-1);
				const startedAt = typeof data.startedAt === "number" ? data.startedAt : tab.startedAt || this.busySince.get(key) || Date.now();
				tab.startedAt = startedAt;
				this.busySince.set(key, startedAt);
				if (typeof data.liveTask === "number") tab.roots.add(data.liveTask);
				if (Array.isArray(data.liveEvents)) {
					for (const ev of data.liveEvents) this.applyPeerLiveEvent(tab, ev, { replay: true });
				}
			} else if (!tab.peerPendingSend && !unchanged) {
				this.finishPeerTurn(tab, Date.now());
				this.busySince.delete(key);
			}
			if (unchanged) return;
		}
		tab.loaded = true;
		tab.touch();
		this.touch();
		void this.loadPeerFolder(tab);
	}

	/** Any agent shown in the sidebar: a local agent or a remote `<agent>@<peer>` target. */
	sidebarAgent(id: string): AgentInfo | undefined {
		return this.agent(id) ?? this.peerAgentInfo(id);
	}

	/** Remote peer agent targets that have direct chats, open tabs, or are explicitly scoped in the sidebar. */
	peerChatTargets(): string[] {
		const targets = new Set<string>();
		for (const c of this.peerChats) targets.add(c.target);
		for (const t of this.tabs) if (t.kind === "peer-chat") targets.add(t.agent);
		for (const id of this.scope) if (this.isPeerTarget(id)) targets.add(id);
		return [...targets].sort((a, b) => a.localeCompare(b));
	}

	/** Refresh paired peers status, cached remote agents, LAN pairing requests, direct peer chats, and conversation shares. */
	async refreshPeers(): Promise<void> {
		if (this.service.status !== "ready") return;
		const epoch = this.loadEpoch;
		let sharesMissing = false;
		const [status, chats, sharesRes] = await Promise.all([
			api.peers().catch(() => undefined),
			api.peersChats().catch(() => undefined),
			api.shares().catch((err) => {
				if (err instanceof ApiError && err.status === 404) sharesMissing = true;
				return undefined;
			}),
		]);
		if (epoch !== this.loadEpoch) return;
		if (status) {
			this.peersStatus = status;
			this.peerAgents = status.remoteAgents ?? [];
			this.peerLanRequests = status.lanPending ?? [];
			this.peerLanOutgoing = status.lanOutgoing ?? [];
		}
		if (chats) {
			this.peerChats = chats.chats ?? [];
			const runningKeys = new Set<string>();
			for (const key of [...this.pins]) {
				const sep = key.indexOf(":");
				if (sep > 0 && this.isPeerTarget(key.slice(0, sep))) this.pins.delete(key);
			}
			for (const c of this.peerChats) {
				const key = `${c.target}:${c.session}`;
				if (c.pinned) this.pins.add(key);
				if (c.running) {
					runningKeys.add(key);
					const startedAt = typeof c.startedAt === "number" ? c.startedAt : undefined;
					if (startedAt !== undefined && !this.busySince.has(key)) this.busySince.set(key, startedAt);
					const open = this.tabs.find((t) => t.kind === "peer-chat" && `${t.agent}:${t.session}` === key);
					if (open && !open.startedAt && startedAt !== undefined) open.startedAt = startedAt;
				}
			}
			for (const key of [...this.busySince.keys()]) {
				const sep = key.indexOf(":");
				if (sep > 0 && this.isPeerTarget(key.slice(0, sep)) && !runningKeys.has(key)) {
					const open = this.tabs.find((t) => t.kind === "peer-chat" && `${t.agent}:${t.session}` === key);
					if (!open?.busy) this.busySince.delete(key);
				}
			}
		}
		if (sharesRes) this.applyShares(sharesRes.enabled, sharesRes.webrtc, sharesRes.shares, sharesRes.remote, sharesRes.displayName);
		else if (sharesMissing) this.applyShares(false, false, [], [], "");
		if (status || chats || sharesRes || sharesMissing) this.touch();
	}

	private applyShares(enabled: boolean, webrtc: boolean, list: ConversationShareSummary[], remote?: RemoteShareSummary[], displayName?: string): void {
		this.sharesEnabled = enabled;
		this.sharesWebrtc = webrtc;
		const next = new Map<string, ConversationShareSummary>();
		const activeInviteIds = new Set<string>();
		for (const item of list) {
			if (item.invites.length || item.grants.length) {
				next.set(`${item.agent}:${item.session}`, item);
				for (const inv of item.invites) activeInviteIds.add(inv.id);
			}
		}
		for (const id of [...this.lastCreatedInviteLinks.keys()]) {
			if (!activeInviteIds.has(id)) this.lastCreatedInviteLinks.delete(id);
		}
		this.shares = next;
		const nextRemote = remote ?? [];
		this.remoteShares = nextRemote;
		const liveIds = new Set(nextRemote.map((r) => r.id));
		for (const r of nextRemote) {
			if (r.snapshot && !this.liveShareSnapshots.has(r.id)) {
				this.liveShareSnapshots.set(r.id, r.snapshot);
			}
			if (this.canLiveShareBoard(r) && Array.isArray(r.snapshot?.boards) && !this.liveShareBoards.has(r.id)) {
				this.seedLiveShareBoards(r.id, r.snapshot.boards);
			}
		}
		for (const id of [...this.liveShareSnapshots.keys()]) {
			if (!liveIds.has(id)) this.liveShareSnapshots.delete(id);
		}
		const boardShareIds = new Set(
			nextRemote.filter((r) => this.canLiveShareBoard(r)).map((r) => r.id),
		);
		for (const id of [...this.liveShareBoards.keys()]) {
			if (!boardShareIds.has(id)) {
				this.liveShareBoards.delete(id);
				this.liveShareBoardTick.set(id, (this.liveShareBoardTick.get(id) ?? 0) + 1);
			}
		}
		if (typeof displayName === "string") this.guestDisplayName = displayName;
	}

	async refreshShares(): Promise<void> {
		if (this.service.status !== "ready") return;
		const epoch = this.loadEpoch;
		let missing = false;
		const res = await api.shares().catch((err) => {
			if (err instanceof ApiError && err.status === 404) missing = true;
			return undefined;
		});
		if (epoch !== this.loadEpoch) return;
		if (res) {
			this.applyShares(res.enabled, res.webrtc, res.shares, res.remote, res.displayName);
			this.touch();
		} else if (missing) {
			this.applyShares(false, false, [], [], "");
			this.touch();
		}
	}

	shareOf(agent: string, session: string): ConversationShareSummary | undefined {
		return this.shares.get(`${agent}:${session}`);
	}

	isShared(agent: string, session: string): boolean {
		const s = this.shares.get(`${agent}:${session}`);
		return Boolean(s && (s.grants.length > 0 || s.invites.length > 0));
	}

	/** Live participants currently connected to `(agent, session)`. */
	sessionLiveCount(agent: string, session: string): number {
		return this.shares.get(`${agent}:${session}`)?.onlineCount ?? 0;
	}

	/** Whether `(agent, session)` has any active share or pending invite. */
	sessionHasShared(agent: string, session: string): boolean {
		return this.isShared(agent, session);
	}

	/** Live participants across an agent's sessions (optionally scoped to `sessions`). */
	agentLiveCount(agent: string, sessions?: string[]): number {
		const allowed = sessions ? new Set(sessions) : undefined;
		let total = 0;
		for (const share of this.shares.values()) {
			if (share.agent !== agent || !share.session) continue;
			if (allowed && !allowed.has(share.session)) continue;
			total += share.onlineCount;
		}
		return total;
	}

	hasChatGuests(agent: string, session: string): boolean {
		const s = this.shares.get(`${agent}:${session}`);
		if (!s) return false;
		return s.grants.some((g) => shareRoleCanChat(g.role));
	}

	/** Guest-brought remote agents participating in `(agent, session)` (symmetric room sharing). */
	roomGuestAgents(agent: string, session: string): import("./api.ts").RoomAgentInfo[] {
		const s = this.shares.get(`${agent}:${session}`);
		return (s?.roomAgents ?? []).filter((a) => a.owner === "guest");
	}

	liveRooms(): RemoteShareSummary[] {
		return this.remoteShares.filter((r) => isShareRole(r.role));
	}

	remoteShareOf(id: string): RemoteShareSummary | undefined {
		return this.remoteShares.find((r) => r.id === id);
	}

	liveShareBoardAccessOf(share: RemoteShareSummary | undefined): "owner" | "collaborator" | "none" {
		if (!share || share.revoked) return "none";
		if (share.boardAccess) return share.boardAccess;
		if ((share.ownerPeer || share.ownerRoom) && shareRoleCanChat(share.role)) return "owner";
		if (shareRoleCanBoard(share.role)) return "collaborator";
		return "none";
	}

	canLiveShareBoard(share: RemoteShareSummary | undefined): boolean {
		return this.liveShareBoardAccessOf(share) !== "none";
	}

	hasLiveShareBoards(id: string): boolean {
		return this.liveShareBoards.has(id);
	}

	liveShareBoardsOf(id: string): BoardBrief[] {
		return this.liveShareBoards.get(id) ?? [];
	}

	private seedLiveShareBoards(
		id: string,
		boards: NonNullable<GuestShareSnapshot["boards"]>,
	): void {
		this.liveShareBoards.set(
			id,
			boards.map((b) => ({
				id: b.id,
				scope: (b.scope === "agent" ? "agent" : "local") as "local" | "agent",
				agent: "",
				session: "",
				name: b.name,
				counts: b.counts,
			})),
		);
		this.liveShareBoardTick.set(id, (this.liveShareBoardTick.get(id) ?? 0) + 1);
	}

	liveShareBoardTickOf(id: string): number {
		return this.liveShareBoardTick.get(id) ?? 0;
	}

	async refreshLiveShareBoards(id: string): Promise<void> {
		const share = this.remoteShareOf(id);
		if (!this.canLiveShareBoard(share)) {
			if (this.liveShareBoards.delete(id)) {
				this.liveShareBoardTick.set(id, (this.liveShareBoardTick.get(id) ?? 0) + 1);
				const open = this.tabs.find((t) => t.kind === "live-share" && t.liveShareId === id);
				if (open) open.touch();
				this.touch();
			}
			return;
		}
		try {
			const res = await api.remoteShareBoards(id);
			const next: BoardBrief[] = Array.isArray(res?.boards)
				? res.boards.map((b) => ({
						id: b.id,
						scope: (b.scope === "agent" ? "agent" : "local") as "local" | "agent",
						agent: "",
						session: "",
						name: b.name,
						counts: b.counts,
					}))
				: [];
			this.liveShareBoards.set(id, next);
			this.liveShareBoardTick.set(id, (this.liveShareBoardTick.get(id) ?? 0) + 1);
			const open = this.tabs.find((t) => t.kind === "live-share" && t.liveShareId === id);
			if (open) open.touch();
			this.touch();
		} catch {
			// Best-effort: transient disconnect or downgrade leaves existing state clean.
		}
	}

	liveShareA2ATasksOf(id: string): A2ATask[] {
		return this.liveShareA2ATasks.get(id) ?? [];
	}

	upsertLiveShareA2ATask(shareId: string, task: A2ATask): void {
		const list = [...(this.liveShareA2ATasks.get(shareId) ?? [])];
		const idx = list.findIndex((t) => t.id === task.id);
		if (idx >= 0) {
			const prev = list[idx];
			list[idx] = {
				...prev,
				...task,
				artifacts: task.artifacts?.length ? task.artifacts : prev.artifacts,
				history: task.history?.length ? task.history : prev.history,
				metadata: { ...prev.metadata, ...task.metadata },
			};
		} else {
			list.unshift(task);
			if (list.length > 25) list.length = 25;
		}
		this.liveShareA2ATasks.set(shareId, list);
		const open = this.tabs.find((t) => t.kind === "live-share" && t.liveShareId === shareId);
		if (open) open.touch();
		this.touch();
	}

	private ensureRoomPresence(key: string) {
		let entry = this.roomPresence.get(key);
		if (!entry) {
			entry = { typing: new Map(), seen: new Map(), working: new Map(), cursors: new Map(), cursorsList: [] };
			this.roomPresence.set(key, entry);
		}
		return entry;
	}

	private seedLiveSharePresence(id: string, snap: GuestShareSnapshot): void {
		const entry = this.ensureRoomPresence(`live:${id}`);
		for (const s of snap.seen ?? []) {
			const k = s.grantId ?? "host";
			const prev = entry.seen.get(k);
			if (!prev || s.taskId > prev.taskId) entry.seen.set(k, s);
		}
		entry.working.clear();
		for (const w of snap.workingAgents ?? []) {
			if (w.active) entry.working.set(`${w.grantId ?? "host"}:${w.agent}`, w);
		}
		for (const c of snap.cursors ?? []) {
			entry.cursors.set(`${c.surface}:${c.targetId}:${c.actorId}`, c);
		}
		entry.cursorsList = [...entry.cursors.values()];
	}

	applyRoomPresence(key: string, ev: SharePresenceEvent): void {
		const entry = this.ensureRoomPresence(key);
		if (ev.kind === "typing") {
			const k = ev.grantId ?? "host";
			if (ev.active) {
				entry.typing.set(k, ev);
				this.schedulePresenceSweep();
			} else {
				entry.typing.delete(k);
			}
		} else if (ev.kind === "seen") {
			const k = ev.grantId ?? "host";
			const prev = entry.seen.get(k);
			if (!prev || ev.taskId >= prev.taskId) entry.seen.set(k, ev);
		} else if (ev.kind === "working") {
			const k = `${ev.grantId ?? "host"}:${ev.agent}`;
			if (ev.active) {
				entry.working.set(k, ev);
				this.schedulePresenceSweep();
			} else {
				entry.working.delete(k);
			}
		} else if (ev.kind === "cursor") {
			const k = `${ev.surface}:${ev.targetId}:${ev.actorId}`;
			if (ev.visible === false && ev.data === undefined) {
				entry.cursors.delete(k);
			} else {
				entry.cursors.set(k, {
					surface: ev.surface,
					targetId: ev.targetId,
					actorId: ev.actorId,
					name: ev.name,
					actorKind: ev.actorKind,
					color: ev.color,
					...(typeof ev.x === "number" ? { x: ev.x } : {}),
					...(typeof ev.y === "number" ? { y: ev.y } : {}),
					visible: ev.visible !== false,
					...(ev.label ? { label: ev.label } : {}),
					...(ev.data !== undefined ? { data: ev.data } : {}),
					ts: ev.ts,
				});
				this.schedulePresenceSweep();
			}
			entry.cursorsList = [...entry.cursors.values()];
		}
		const tab = this.tabs.find((t) => t.key === key || (t.kind === "live-share" && `live:${t.liveShareId}` === key));
		if (tab) this.dirty.add(tab);
		this.dirty.add(this);
	}

	roomCursorsOf(key: string): SurfaceCursor[] {
		const entry = this.roomPresence.get(key);
		return entry ? entry.cursorsList : this.emptyCursors;
	}

	canvasEventOf(key: string): { seq: number; event: CanvasUpdateEvent } | undefined {
		return this.canvasEvents.get(key);
	}

	canvasRunOf(key: string): { seq: number; canvasId: string; runId: string; code: string } | undefined {
		return this.canvasRuns.get(key);
	}

	liveShareSnapshotOf(id: string): GuestShareSnapshot | undefined {
		return this.liveShareSnapshots.get(id);
	}

	liveShareDesignOf(id: string): SharedDesignSnapshot | null | undefined {
		return this.liveShareDesigns.get(id);
	}

	get remoteShareDisplayName(): string {
		return this.guestDisplayName;
	}

	get hostDisplayName(): string {
		return this.guestDisplayName || "You";
	}

	private schedulePresenceSweep(): void {
		if (this.presenceCleanTimer !== undefined) return;
		this.presenceCleanTimer = window.setTimeout(() => {
			this.presenceCleanTimer = undefined;
			const now = Date.now();
			let hasActive = false;
			let changed = false;
			for (const [key, entry] of this.roomPresence) {
				for (const [k, v] of entry.typing) {
					if (now - v.ts > 6000) {
						entry.typing.delete(k);
						changed = true;
						const tab = this.tabs.find((t) => t.key === key);
						if (tab) tab.touch();
					} else hasActive = true;
				}
				for (const [k, v] of entry.working) {
					if (now - v.ts > 120_000) {
						entry.working.delete(k);
						changed = true;
						const tab = this.tabs.find((t) => t.key === key);
						if (tab) tab.touch();
					} else hasActive = true;
				}
				let cursorsChanged = false;
				for (const [k, v] of entry.cursors) {
					const ttl = v.data !== undefined ? PRESENCE_TTL_MS : CURSOR_TTL_MS;
					if (now - v.ts > ttl) {
						entry.cursors.delete(k);
						cursorsChanged = true;
						changed = true;
					} else hasActive = true;
				}
				if (cursorsChanged) {
					entry.cursorsList = [...entry.cursors.values()];
					const tab = this.tabs.find((t) => t.key === key || (t.kind === "live-share" && `live:${t.liveShareId}` === key));
					if (tab) tab.touch();
				}
			}
			if (changed) this.touch();
			if (hasActive) this.schedulePresenceSweep();
		}, 2000);
	}

	typingInRoom(key: string): ShareTypingState[] {
		const entry = this.roomPresence.get(key);
		if (!entry) return [];
		const now = Date.now();
		return [...entry.typing.values()].filter((v) => v.active && now - v.ts <= 6000);
	}

	seenInRoom(key: string): ShareSeenState[] {
		const entry = this.roomPresence.get(key);
		return entry ? [...entry.seen.values()] : [];
	}

	workingAgentsInRoom(key: string): ShareAgentWorkingState[] {
		const entry = this.roomPresence.get(key);
		if (!entry) return [];
		const now = Date.now();
		return [...entry.working.values()].filter((v) => v.active && now - v.ts <= 120_000);
	}

	sendHostTyping(agent: string, session: string, active: boolean): void {
		if (!this.hasChatGuests(agent, session)) return;
		const key = `host:${agent}:${session}`;
		const now = Date.now();
		if (active && now - (this.typingSentAt.get(key) ?? 0) < 2200) return;
		this.typingSentAt.set(key, active ? now : 0);
		void api.shareTyping(agent, session, active).catch(() => {});
	}

	sendHostSeen(agent: string, session: string, taskId: number): void {
		if (!this.hasChatGuests(agent, session) || !Number.isFinite(taskId) || taskId <= 0) return;
		const key = `host:${agent}:${session}`;
		if ((this.seenSentMax.get(key) ?? 0) >= taskId) return;
		this.seenSentMax.set(key, taskId);
		void api.shareSeen(agent, session, taskId).catch(() => {});
	}

	sendLiveShareTyping(id: string, active: boolean): void {
		const key = `live:${id}`;
		const now = Date.now();
		if (active && now - (this.typingSentAt.get(key) ?? 0) < 2200) return;
		this.typingSentAt.set(key, active ? now : 0);
		void api.remoteShareTyping(id, active).catch(() => {});
	}

	sendLiveShareSeen(id: string, taskId: number): void {
		if (!Number.isFinite(taskId) || taskId <= 0) return;
		const key = `live:${id}`;
		if ((this.seenSentMax.get(key) ?? 0) >= taskId) return;
		this.seenSentMax.set(key, taskId);
		void api.remoteShareSeen(id, taskId).catch(() => {});
	}

	async removeRoomAgent(agent: string, session: string, targetAgent: string, grantId?: string): Promise<void> {
		try {
			await api.shareRemoveAgent(agent, session, targetAgent, grantId);
			void this.refreshShares();
			this.flash(`Removed @${targetAgent} from this chat.`);
		} catch (err) {
			this.flash(errText(err), "warn");
		}
	}

	async createAndCopyShareLink(agent: string, session: string, role: ShareRole = "viewer", tab?: Tab): Promise<CreatedShareInvite | undefined> {
		try {
			const invite = await api.shareInvite(agent, session, role);
			if (tab?.isDraft) {
				tab.draftSetup = undefined;
				tab.draftProbe = undefined;
				this.saveTabs();
				tab.touch();
				void this.refreshSidebar();
			}
			this.lastCreatedInviteLinks.set(invite.id, invite.link);
			const copied = await navigator.clipboard.writeText(invite.link).then(
				() => true,
				() => false,
			);
			void this.refreshShares();
			if (shareRoleCanChat(role)) void this.followMode(agent, session);
			const title = this.titleOf(agent, session);
			const roleDesc =
				role === "collaborator"
					? "Reusable · chat, shared boards & artifacts · expires in 24 h"
					: role === "chat"
						? "Reusable · chat & @ agents in this room · expires in 24 h"
						: "Reusable · read-only · expires in 24 h";
			const canShare = Boolean(this.shareSupport && typeof bridge.share === "function");
			toast.add({
				title: copied
					? role === "collaborator"
						? "Collaborator link copied"
						: "Chat link copied"
					: role === "collaborator"
						? "Collaborator link created"
						: "Chat link created",
				description: roleDesc,
				type: "success",
				timeout: 6000,
				...(canShare
					? {
							actionProps: {
								children: "Share…",
								onClick: () => {
									void bridge.share?.({ title, url: invite.link }).catch(() => {});
								},
							},
						}
					: {}),
			});
			return invite;
		} catch (err) {
			const msg = errText(err);
			const needsPeers = /enable peer|peers\.enabled/i.test(msg);
			toast.add({
				title: "Could not create chat link",
				description: needsPeers ? "Turn on Allow remote connections in Settings > Pair > Advanced to share live chats." : msg,
				type: "warning",
				timeout: 6500,
				...(needsPeers
					? {
							actionProps: {
								children: "Pair settings…",
								onClick: () => this.openSettings("pair"),
							},
						}
					: {}),
			});
			return undefined;
		}
	}

	async redeemLiveShare(link: string): Promise<RemoteShareSummary | undefined> {
		const clean = link.trim();
		if (this.service.status !== "ready") {
			this.pendingLiveShareLink = clean;
			return undefined;
		}
		const inFlight = this.redeemingLiveLinks.get(clean);
		if (inFlight) {
			if (this.tabs.includes(inFlight)) this.activate(inFlight);
			return undefined;
		}
		const pendingId = `joining-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
		const pendingTab = new Tab("live-share", "Joining shared chat…", pendingId);
		pendingTab.liveShareId = pendingId;
		pendingTab.loaded = true;
		this.liveShareJoining.add(pendingId);
		this.redeemingLiveLinks.set(clean, pendingTab);
		this.tabs.push(pendingTab);
		this.activate(pendingTab, { reveal: false });
		const toastId = toast.add({
			title: "Joining shared chat…",
			description: "Connecting…",
			type: "loading",
			timeout: 0,
		});
		try {
			const redeemed = await api.remoteShareRedeem({
				link: clean,
				...(this.guestDisplayName ? { displayName: this.guestDisplayName } : {}),
			});
			toast.close(toastId);
			this.liveShareJoining.delete(pendingId);
			this.redeemingLiveLinks.delete(clean);
			if (redeemed.snapshot) {
				this.liveShareSnapshots.set(redeemed.id, redeemed.snapshot);
				this.seedLiveSharePresence(redeemed.id, redeemed.snapshot);
				if (this.canLiveShareBoard(redeemed) && Array.isArray(redeemed.snapshot.boards)) {
					this.seedLiveShareBoards(redeemed.id, redeemed.snapshot.boards);
				}
			}
			await this.refreshShares();
			const existing = this.tabs.find((t) => t !== pendingTab && t.kind === "live-share" && t.liveShareId === redeemed.id);
			if (existing) {
				if (this.tabs.includes(pendingTab)) this.closeTab(pendingTab);
				this.activate(existing);
			} else if (this.tabs.includes(pendingTab)) {
				pendingTab.agent = redeemed.hostName;
				pendingTab.session = redeemed.id;
				pendingTab.liveShareId = redeemed.id;
				pendingTab.touch();
				this.activate(pendingTab);
			} else {
				await this.openLiveShareTab(redeemed.id);
			}
			this.revealLiveShare(redeemed.id);
			toast.add({
				title: `Joined ${redeemed.hostName}'s chat`,
				description:
					redeemed.role === "collaborator"
						? "Collaborator · live chat, shared boards & artifacts"
						: shareRoleCanChat(redeemed.role)
							? "Live chat · type @ to ask or invite agents"
							: "Live read-only view",
				type: "success",
				timeout: 4500,
			});
			return redeemed;
		} catch (err) {
			toast.close(toastId);
			this.liveShareJoining.delete(pendingId);
			this.redeemingLiveLinks.delete(clean);
			if (this.tabs.includes(pendingTab)) this.closeTab(pendingTab);
			const raw = errText(err);
			const description =
				raw === "share_invalid"
					? "This share link is invalid, expired, or was already used by someone else."
					: raw === "share_revoked"
						? "Access to this shared chat was revoked by the host."
						: raw === "share_limit"
							? "This shared chat has reached its guest limit."
							: raw;
			toast.add({
				title: "Could not open chat link",
				description,
				type: "warning",
				timeout: 6000,
			});
			return undefined;
		}
	}

	async openLiveShareFromSidebar(id: string): Promise<void> {
		this.fromSidebar = true;
		try {
			await this.openLiveShareTab(id);
		} finally {
			this.fromSidebar = false;
		}
	}

	async openLiveShareTab(id: string): Promise<void> {
		const existing = this.tabs.find((t) => t.kind === "live-share" && t.liveShareId === id);
		if (existing) {
			this.activate(existing);
			const share = this.remoteShareOf(id);
			if (share && !share.online && !share.revoked && !this.liveShareConnecting.has(id)) {
				void this.connectLiveShare(id);
			}
			return;
		}
		const share = this.remoteShareOf(id);
		const tab = new Tab("live-share", share?.hostName ?? "live", id);
		tab.liveShareId = id;
		tab.loaded = true;
		this.tabs.push(tab);
		this.activate(tab);
		if (!this.liveShareSnapshots.has(id) || (share && !share.online && !share.revoked)) {
			void this.connectLiveShare(id);
		}
	}

	async connectLiveShare(id: string): Promise<void> {
		if (this.liveShareConnecting.has(id)) return;
		this.liveShareConnecting.add(id);
		this.liveShareErrors.delete(id);
		this.touch();
		try {
			const updated = await api.remoteShareConnect(id);
			if (updated.snapshot) {
				this.liveShareSnapshots.set(id, updated.snapshot);
				this.seedLiveSharePresence(id, updated.snapshot);
				if (this.canLiveShareBoard(updated) && Array.isArray(updated.snapshot.boards)) {
					this.seedLiveShareBoards(id, updated.snapshot.boards);
				}
			}
			await this.refreshShares();
		} catch (err) {
			this.liveShareErrors.set(id, errText(err));
		} finally {
			this.liveShareConnecting.delete(id);
			const tab = this.tabs.find((t) => t.kind === "live-share" && t.liveShareId === id);
			tab?.touch();
			this.touch();
		}
	}

	async uploadLiveShareMedia(id: string, dataBase64: string): Promise<{ file: string; ref: string; urlToken: string; mime: string } | undefined> {
		if (!dataBase64) return undefined;
		try {
			return await api.remoteShareUpload(id, dataBase64);
		} catch (err) {
			this.flash(`Could not attach media: ${errText(err)}`, "warn", 4500);
			return undefined;
		}
	}

	async sendLiveShareMessage(id: string, text: string, mediaRefs?: string[]): Promise<boolean> {
		const clean = text.trim();
		const cleanMedia = mediaRefs?.filter((m) => m.startsWith("share:")).slice(0, 4);
		if (!clean && !cleanMedia?.length) return false;
		try {
			await api.remoteShareSend(id, clean, cleanMedia);
			return true;
		} catch (err) {
			this.flash(`Could not send: ${errText(err)}`, "warn", 4500);
			return false;
		}
	}

	async askLiveRoomAgent(id: string, agent: string, text: string, grantId?: string): Promise<boolean> {
		const clean = text.trim();
		if (!clean) return false;
		try {
			await api.remoteShareAsk(id, agent, clean, grantId);
			return true;
		} catch (err) {
			this.flash(`Could not ask @${agent}: ${errText(err)}`, "warn", 5000);
			return false;
		}
	}

	async runLocalAgentInLiveShare(id: string, localAgent: string, text: string): Promise<boolean> {
		const clean = text.trim();
		if (!clean) return false;
		try {
			await api.remoteShareRunLocal(id, localAgent, clean);
			await this.refreshShares();
			return true;
		} catch (err) {
			this.flash(`Could not run @${localAgent}: ${errText(err)}`, "warn", 5000);
			return false;
		}
	}

	async leaveLiveShare(id: string): Promise<void> {
		await this.attempt(async () => {
			try {
				await api.remoteShareLeave(id);
			} catch (err) {
				// Older daemon without `/shares/remote/leave` or stale entry already removed: still drop it locally.
				if (!(err instanceof ApiError && err.status === 404)) throw err;
			}
			const open = this.tabs.find((t) => t.kind === "live-share" && t.liveShareId === id);
			if (open) this.closeTab(open);
			this.remoteShares = this.remoteShares.filter((r) => r.id !== id);
			this.liveShareSnapshots.delete(id);
			this.liveShareConnecting.delete(id);
			this.liveShareErrors.delete(id);
			this.touch();
			await this.refreshShares();
			this.flash("Left live share.");
		});
	}

	async setGuestDisplayName(name: string): Promise<void> {
		const clean = name.trim();
		if (!clean) return;
		await this.attempt(async () => {
			const res = await api.remoteShareProfile(clean);
			this.guestDisplayName = res.displayName;
			this.touch();
		});
	}

	askAgentAboutGuest(tab: Tab, _guestName: string, _text: string): void {
		tab.replyTarget = undefined;
		if (!tab.draft.trim()) {
			tab.draft = `@${tab.agent} `;
			tab.touchDraft();
		}
		tab.touch();
		this.ask_("focus-input");
	}

	async revokeShareInvite(id: string): Promise<void> {
		await this.attempt(async () => {
			await api.shareRevokeInvite(id);
			this.lastCreatedInviteLinks.delete(id);
			await this.refreshShares();
		});
	}

	async revokeShareGrant(id: string): Promise<void> {
		await this.attempt(async () => {
			await api.shareRevokeGrant(id);
			await this.refreshShares();
		});
	}

	async updateShareGrantRole(id: string, role: ShareRole): Promise<void> {
		await this.attempt(async () => {
			await api.shareUpdateGrant(id, role);
			await this.refreshShares();
		});
	}

	async setRoomExposedBoards(agent: string, session: string, boards: string[]): Promise<void> {
		await this.attempt(async () => {
			await api.shareSetRoomBoards(agent, session, boards);
			await this.refreshShares();
		});
	}

	async takeOverRemoteBoard(shareId: string, opts?: { board?: string; scope?: "local" | "agent"; agent?: string }): Promise<void> {
		await this.attempt(async () => {
			const res = await api.remoteShareBoardTakeOver(shareId, opts);
			const copiedLink = res.inviteLink
				? await navigator.clipboard.writeText(res.inviteLink).then(
						() => true,
						() => false,
					)
				: false;
			await this.refreshShares();
			await this.openTab(res.agent, res.session);
			const parts = [
				`${res.copiedTasks} task${res.copiedTasks === 1 ? "" : "s"}`,
				`${res.copiedNotes} note${res.copiedNotes === 1 ? "" : "s"}`,
				...(res.copiedArtifacts ? [`${res.copiedArtifacts} file${res.copiedArtifacts === 1 ? "" : "s"}`] : []),
				...(res.missingArtifacts ? [`${res.missingArtifacts} missing`] : []),
				...(copiedLink ? ["collaborator link copied"] : []),
			];
			toast.add({
				title: res.offline ? "Took over board from offline cache" : "Took over board as host",
				description: parts.join(" · "),
				type: res.missingArtifacts ? "warning" : "success",
				timeout: 6500,
			});
		});
	}

	async stopSharing(agent: string, session: string): Promise<void> {
		await this.attempt(async () => {
			await api.shareStop(agent, session);
			await this.refreshShares();
			this.flash("Stopped sharing this conversation.");
		});
	}

	/** Open an existing or fresh direct owner chat tab with a remote peer agent (`<agent>@<peer>`). */
	async openPeerChat(target: string, session?: string, preview = false): Promise<void> {
		const at = target.indexOf("@");
		if (at <= 0 || at === target.length - 1) return;
		const peerAgent = target.slice(0, at);
		const peerName = target.slice(at + 1);
		const sess = session || Math.random().toString(36).slice(2, 10);
		const existing = this.tabs.find((t) => t.kind === "peer-chat" && t.agent === target && t.session === sess);
		if (existing) {
			if (!preview) this.keepTab(existing);
			this.activate(existing);
			return;
		}
		const tab = new Tab("peer-chat", target, sess);
		tab.peerName = peerName;
		tab.peerAgent = peerAgent;
		tab.loaded = !session;
		tab.preview = Boolean(preview && session);
		const prev = tab.preview ? this.replaceablePreview() : undefined;
		if (prev) this.replacePreview(prev, tab);
		else this.tabs.push(tab);
		this.activate(tab, { skipLiveFetch: true });
		if (session) {
			await this.syncPeerChat(tab);
		} else {
			void this.loadPeerFolder(tab);
		}
	}

	/** Replace an unsent local draft tab with a fresh direct peer chat tab (`<agent>@<peer>`). */
	switchDraftToPeerChat(draftTab: Tab, entry: { target: string; agent: string; peer: string }): void {
		const wasActive = this.active === draftTab;
		this.closeTab(draftTab);
		if (wasActive || !this.active) void this.openPeerChat(entry.target);
	}

	/** Send a message in a direct peer chat tab (`POST /peers/chat`, zero local LLM) using standard transcript `Item`s. */
	async sendPeerChat(tab: Tab, raw: string): Promise<void> {
		if (tab.kind !== "peer-chat" || !tab.peerName || !tab.peerAgent || tab.busy) return;
		this.keepTab(tab);
		const typed = raw.trim();
		const quotes = tab.quotes.slice();
		const attachments = tab.attachments.slice();
		const text = quotes.length ? withQuotes(quotes, typed) : typed;
		if (!text && !attachments.length) return;
		if (typed) tab.inputs.push(typed);
		tab.draft = "";
		tab.quotes = [];
		tab.attachments = [];
		tab.touchDraft();
		const now = Date.now();
		const key = `${tab.agent}:${tab.session}`;
		const userItem: Item = {
			id: uid(),
			v: 1,
			t: "user",
			text: typed,
			...(quotes.length ? { quotes } : {}),
			...(attachments.length ? { files: attachments.map((f) => f.name) } : {}),
			at: now,
		};
		tab.items.push(userItem);
		if (typed) this.readAloudHooks?.onLocalSend(tab, typed);
		this.resetPeerTurnState(tab);
		tab.peerCanceled = false;
		tab.peerPendingSend = true;
		tab.running.add(-1);
		tab.startedAt = now;
		this.busySince.set(key, now);
		tab.touch();
		this.touch();
		try {
			const res = await api.peersSendChat({
				peer: tab.peerName,
				agent: tab.peerAgent,
				session: tab.session,
				text: text || attachments.map((f) => f.name).join(", "),
				attachments: attachments.length ? attachments.map((f) => ({ name: f.name, data: f.data })) : undefined,
				wait: false,
				...(tab.model ? { model: tab.model } : {}),
				...(tab.reasoning ? { thinking: tab.reasoning } : {}),
				...(tab.mode ? { mode: tab.mode } : {}),
			});
			if (res.user?.id) tab.peerMessageIds.add(res.user.id);
			// Legacy daemons without `wait: false` return the full reply synchronously.
			if (res.reply) {
				this.finishPeerTurn(tab, res.reply.ts ?? Date.now());
				this.busySince.delete(key);
				if (!tab.peerCanceled && (!res.reply.id || !tab.peerMessageIds.has(res.reply.id))) {
					if (res.reply.id) tab.peerMessageIds.add(res.reply.id);
					this.deliverPeerReply(tab, res.reply);
				}
			}
		} catch (e) {
			this.finishPeerTurn(tab, Date.now());
			this.busySince.delete(key);
			if (!tab.peerCanceled) {
				tab.items.push({ id: uid(), v: 1, t: "note", tone: "bad", text: errText(e) });
			}
		} finally {
			tab.peerPendingSend = false;
			tab.touch();
			this.touch();
			void this.refreshPeers();
		}
	}

	/** Delete a direct peer chat transcript and close its tab if open. */
	async deletePeerChat(peer: string, agent: string, session: string): Promise<void> {
		await api.peersDeleteChat(peer, agent, session).catch(() => {});
		const target = `${agent}@${peer}`;
		const key = `${target}:${session}`;
		this.pins.delete(key);
		this.selected.delete(conversationKey(target, session));
		if (this.zones.some((z) => z.members.includes(key)) || this.archived.has(key)) {
			this.zones = this.zones.map((z) => ({ ...z, members: z.members.filter((m) => m !== key) }));
			this.archived.delete(key);
			void this.refreshZones();
		}
		const open = this.tabs.find((t) => t.kind === "peer-chat" && t.agent === target && t.session === session);
		if (open) this.closeTab(open);
		await this.refreshPeers();
	}

	/**
	 * Ask for what was said lately (the last thousand tasks, which is what the daemon hands out
	 * at once). Not more often than every few seconds: it is asked after each answer.
	 */
	async refreshSaid(force = false): Promise<void> {
		if (this.service.status !== "ready") return;
		const wait = 4000 - (Date.now() - this.saidAt);
		if (!force && wait > 0) {
			// Asked for too soon: it is done once, when the time is up, so that the last answer is not missed.
			this.saidLater ??= window.setTimeout(() => ((this.saidLater = undefined), void this.refreshSaid(true)), wait);
			return;
		}
		clearTimeout(this.saidLater);
		this.saidLater = undefined;
		this.saidAt = Date.now();
		const current = this.beginRefresh("said");
		const list = await api.tasks(undefined, 1000).catch(() => undefined);
		if (!current()) return;
		// Not read: the titles that are not known stay "new conversation" rather than a skeleton forever.
		if (!list) return void ((this.titled = true), this.touch());
		this.said = list.filter((t) => isConversationTurn(t) && !t.session.startsWith("_t") && !t.meta?.compact);
		// A conversation is called by the first thing the owner said in it.
		const titles = new Map<string, string>();
		for (let i = this.said.length - 1; i >= 0; i--) {
			const t = this.said[i];
			const key = `${t.agent}:${t.session.replace(/~u$/, "")}`;
			if (!titles.has(key) && t.kind === "prompt" && ownerSaid(t).trim()) titles.set(key, short(oneLine(ownerSaid(t)), 48));
		}
		this.titles = titles;
		this.titled = true;
		this.touch();
	}

	/** O(1) index of conversations by session per agent, refreshed automatically when the underlying array changes. */
	private convIndex = new WeakMap<Conversation[], Map<string, Conversation>>();

	private convOf(agent: string, session: string): Conversation | undefined {
		const list = this.conversations.get(agent);
		if (!list) return undefined;
		let map = this.convIndex.get(list);
		if (!map || map.size !== list.length) {
			map = new Map();
			for (const c of list) map.set(c.session, c);
			this.convIndex.set(list, map);
		}
		return map.get(session);
	}

	/** Short-lived cache of brief agent details (without the synchronous 5000-file disk walk) for empty conversation cards. */
	private briefDetails = new Map<string, { at: number; value?: AgentDetail; pending?: Promise<AgentDetail | undefined> }>();

	agentBrief(agent: string): Promise<AgentDetail | undefined> {
		const now = Date.now();
		const cached = this.briefDetails.get(agent);
		if (cached?.pending) return cached.pending;
		if (cached?.value && now - cached.at < 30_000) return Promise.resolve(cached.value);
		const epoch = this.loadEpoch;
		const pending = api
			.agentDetail(agent, true)
			.then((value) => {
				if (epoch !== this.loadEpoch) return undefined;
				if (this.briefDetails.get(agent)?.pending === pending) this.briefDetails.set(agent, { at: Date.now(), value });
				return value;
			})
			.catch(() => {
				if (this.briefDetails.get(agent)?.pending === pending) this.briefDetails.delete(agent);
				return undefined;
			});
		this.briefDetails.set(agent, { at: now, pending });
		return pending;
	}

	/**
	 * What a conversation is called. One the owner named keeps its name; an unnamed conversation
	 * (whether `main`, a folder conversation, or a new `s…` conversation) is called by how it began.
	 */
	titleOf(agent: string, session: string, seen?: Set<string>): string {
		if (this.isPeerTarget(agent)) {
			const chat = this.peerChats.find((c) => c.target === agent && c.session === session);
			if (chat?.title) return chat.title;
			const open = this.tabs.find((t) => t.kind === "peer-chat" && t.agent === agent && t.session === session);
			const first = open?.items.find((it): it is Of<"user"> => it.t === "user")?.text.trim();
			return first ? short(oneLine(first), 48) : "New conversation";
		}
		const conv = this.convOf(agent, session);
		if (conv?.name) return conv.name;
		if (session === SETUP && this.agent(agent)?.main) return "Onboarding";
		if (!this.conversations.has(agent) && this.titledTabs.has(`${agent}:${session}`)) {
			const seeded = this.titles.get(`${agent}:${session}`);
			if (seeded) return seeded;
		}
		// A branch of a conversation that has no name of its own is called after that one's title.
		const from = conv?.branch?.from;
		if (from && from !== session && !seen?.has(session)) {
			const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			const m = new RegExp(`^${escaped}-branch(?:-(\\d+))?$`).exec(session);
			if (m) {
				const next = new Set(seen);
				next.add(session);
				return `${this.titleOf(agent, from, next)} · branch${m[1] ? ` ${m[1]}` : ""}`;
			}
		}
		const branch = /^(s[0-9a-z]{6,10})-branch(?:-(\d+))?$/.exec(session);
		if (branch && !seen?.has(session)) {
			const next = new Set(seen);
			next.add(session);
			return `${this.titleOf(agent, branch[1], next)} · branch${branch[2] ? ` ${branch[2]}` : ""}`;
		}
		if (session === "main") return conv?.topic || this.titles.get(`${agent}:main`) || "main";
		if (/^s[0-9a-z]{6,10}$/.test(session)) {
			const openDraft = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session && t.draftSetup?.loop);
			if (openDraft?.draftSetup?.loop === "goal") return "new goal";
			if (openDraft?.draftSetup?.loop === "swarm") return "new swarm";
			if (openDraft?.draftSetup?.loop === "board-task") return "new board task";
			return conv?.topic || this.titles.get(`${agent}:${session}`) || "new conversation";
		}
		return session;
	}

	/** Whether a conversation has a title of its own (explicit name or first-prompt topic): used for tab labels of `main`. */
	hasTitle(agent: string, session: string): boolean {
		if (session !== "main") return true;
		const conv = this.convOf(agent, "main");
		return Boolean(conv?.name || conv?.topic || this.titles.has(`${agent}:main`));
	}

	/** Whether a conversation's title is known: one called by how it began is not, until conversations or history are loaded. */
	titleKnown(agent: string, session: string): boolean {
		if (this.isPeerTarget(agent)) return true;
		if (this.titled || session === "main" || this.conversations.has(agent) || this.titles.has(`${agent}:${session}`) || this.titledTabs.has(`${agent}:${session}`)) return true;
		const branch = /^(s[0-9a-z]{6,10})-branch(?:-(\d+))?$/.exec(session);
		if (branch) return this.titleKnown(agent, branch[1]);
		return !/^s[0-9a-z]{6,10}$/.test(session);
	}

	/** Conversations in which something was said that holds these words, the latest first, each with the place. */
	searchSaid(query: string): Array<{ agent: string; session: string; snippet: string; match: string; who: string; ts: number }> {
		const q = query.trim();
		if (q.length < 2) return [];
		const seen = new Set<string>();
		const out: Array<{ agent: string; session: string; snippet: string; match: string; who: string; ts: number }> = [];
		// Include open tabs first so messages that arrived just now are found before `/tasks` or FTS refreshes.
		for (const tab of this.tabs) {
			if (tab.kind !== "chat" || !this.agent(tab.agent)) continue;
			const key = `${tab.agent}:${tab.session}`;
			if (seen.has(key)) continue;
			for (let i = tab.items.length - 1; i >= 0; i--) {
				const item = tab.items[i];
				const text = item.t === "user" || item.t === "answer" ? item.text : undefined;
				if (!text) continue;
				const hit = snippetAround(text, q);
				if (!hit) continue;
				seen.add(key);
				out.push({ agent: tab.agent, session: tab.session, who: item.t === "user" ? "you" : tab.agent, snippet: hit.snippet, match: hit.match, ts: this.convOf(tab.agent, tab.session)?.last ?? Date.now() });
				break;
			}
		}
		for (const t of this.said) {
			const session = t.session.replace(/~u$/, "");
			const key = `${t.agent}:${session}`;
			if (seen.has(key) || !this.agent(t.agent)) continue;
			const asked = snippetAround(ownerSaid(t), q);
			const answered = asked ? undefined : snippetAround(t.result ?? "", q);
			const hit = asked ?? answered;
			if (!hit) continue;
			seen.add(key);
			out.push({ agent: t.agent, session, who: asked ? (t.kind === "prompt" ? "you" : t.kind) : t.agent, snippet: hit.snippet, match: hit.match, ts: t.created });
			if (out.length >= 30) break;
		}
		return out;
	}

	/** Open a conversation at what was looked for: the words are marked in it. */
	async openFound(agent: string, session: string, query: string): Promise<void> {
		this.pendingFind = { key: `${agent}:${session}`, query };
		await this.openTab(agent, session);
		this.ask_("find");
	}

	toggleFold(key: string): void {
		if (this.folded.has(key)) this.folded.delete(key);
		else this.folded.add(key);
		this.keepSidebar(true, zoneIdFromFoldKey(key) !== undefined);
		this.touch();
	}

	/** Whether a lens's section is open (`key` as the lens's sections name it). Ephemeral sections start closed by default. */
	sectionOpen(key: string, lens: Lens = this.lens): boolean {
		const toggled = this.folded.has(sectionFold(lens, key));
		return isEphemeralSection(key) ? toggled : !toggled;
	}

	/** Fold or unfold a lens's section (an agent, a folder, a worktree, a day): kept with the window, like a folded group. */
	toggleSection(key: string, lens: Lens = this.lens): void {
		this.toggleFold(sectionFold(lens, key));
	}

	/** Show pinned conversations only in the Pinned zone (`true`) or keep them in the list below too (`false`, default). */
	setPinnedOnlyHere(onlyHere: boolean): void {
		if (this.pinnedOnlyHere === onlyHere) return;
		this.pinnedOnlyHere = onlyHere;
		this.keepSidebar(true, true);
		this.touch();
	}

	/** Show or hide the populated Archive zone at rest (the drag-reveal drop target always stays active). */
	setShowArchive(show: boolean): void {
		if (this.showArchive === show) return;
		this.showArchive = show;
		this.keepSidebar(true, true);
		this.touch();
	}

	/** Show or hide ephemeral `_t...` sessions in the sidebar list. */
	setShowEphemeral(show: boolean): void {
		if (this.showEphemeral === show) return;
		this.showEphemeral = show;
		this.keepSidebar(true, true);
		this.touch();
	}

	/** Set the ordered inline detail badges shown on sidebar session rows. */
	setSessionDetails(next: readonly SessionDetail[]): void {
		const cleaned = cleanSessionDetails(next) ?? [];
		if (sameSessionDetails(this.sessionDetails, cleaned)) return;
		this.sessionDetails = cleaned;
		this.keepSidebar(true, true);
		this.touch();
	}

	/** Toggle a single session-row detail badge on or off. */
	toggleSessionDetail(detail: SessionDetail): void {
		this.setSessionDetails(toggleSessionDetailIn(this.sessionDetails, detail));
	}

	/** Whether any custom hide rule is currently active. */
	hasActiveHideRules(): boolean {
		return this.hideRules.some((r) => r.enabled);
	}

	/** Adds and enables a hide rule (or re-enables an existing identical pattern). Returns false if invalid. */
	addHideRule(raw: string): boolean {
		const pattern = raw.trim();
		const parsed = parseHidePattern(pattern);
		if (!parsed.ok) return false;
		const existing = this.hideRules.find((r) => r.pattern === pattern);
		if (existing) {
			if (!existing.enabled) {
				this.hideRules = this.hideRules.map((r) => (r.pattern === pattern ? { ...r, enabled: true } : r));
				this.keepSidebar(true, true);
				this.touch();
			}
			return true;
		}
		if (this.hideRules.length >= MAX_HIDE_RULES) return false;
		this.hideRules = [{ pattern, enabled: true }, ...this.hideRules];
		this.keepSidebar(true, true);
		this.touch();
		return true;
	}

	/** Toggles one saved hide rule on or off without deleting it. */
	toggleHideRule(pattern: string): void {
		if (!this.hideRules.some((r) => r.pattern === pattern)) return;
		this.hideRules = this.hideRules.map((r) => (r.pattern === pattern ? { ...r, enabled: !r.enabled } : r));
		this.keepSidebar(true, true);
		this.touch();
	}

	/** Permanently removes one saved hide rule. */
	removeHideRule(pattern: string): void {
		const next = this.hideRules.filter((r) => r.pattern !== pattern);
		if (next.length === this.hideRules.length) return;
		this.hideRules = next;
		this.keepSidebar(true, true);
		this.touch();
	}

	/** Turns all saved hide rules off without deleting them. */
	disableAllHideRules(): void {
		if (!this.hasActiveHideRules()) return;
		this.hideRules = this.hideRules.map((r) => (r.enabled ? { ...r, enabled: false } : r));
		this.keepSidebar(true, true);
		this.touch();
	}

	/** Entries in scope eligible to be hidden by custom rules (excludes pinned, zoned, and archived conversations). */
	private hideEligibleEntries(m = this.sideState()): Entry[] {
		return this.scopedEntries().filter((e) => !isPinned(e.c) && !this.zoneOf(e.agent, e.c.session, m) && !this.isArchived(e.agent, e.c.session));
	}

	/** Validates a draft hide pattern and counts how many conversations in scope it would hide. */
	previewHidePattern(raw: string): { ok: true; count: number } | { ok: false; error: string } {
		const parsed = parseHidePattern(raw);
		if (!parsed.ok) return parsed;
		const m = this.sideState();
		let count = 0;
		for (const e of this.hideEligibleEntries(m)) {
			if (matchesHidePattern(parsed, e.c.session, this.titleOf(e.agent, e.c.session))) count++;
		}
		return { ok: true, count };
	}

	/** Match counts for each saved hide rule across eligible conversations in scope. */
	hideRuleCounts(): Map<string, number> {
		const m = this.sideState();
		const eligible = this.hideEligibleEntries(m);
		const out = new Map<string, number>();
		for (const rule of this.hideRules) {
			const parsed = parseHidePattern(rule.pattern);
			if (!parsed.ok) {
				out.set(rule.pattern, 0);
				continue;
			}
			let count = 0;
			for (const e of eligible) {
				if (matchesHidePattern(parsed, e.c.session, this.titleOf(e.agent, e.c.session))) count++;
			}
			out.set(rule.pattern, count);
		}
		return out;
	}

	/** Count of ephemeral conversations in scope eligible to be hidden by the Ephemeral toggle. */
	ephemeralCount(): number {
		const m = this.sideState();
		let count = 0;
		for (const e of this.hideEligibleEntries(m)) {
			if (isEphemeral(e.c)) count++;
		}
		return count;
	}

	/** Whether a conversation is hidden by any enabled custom hide rule (pinned, zoned, and archived conversations are exempt). */
	isHiddenByRule(agent: string, c: Conversation, m = this.sideState()): boolean {
		const compiled = (m.compiledHideRules ??= compileHideRules(this.hideRules));
		if (!compiled.length) return false;
		if (isPinned(c) || this.zoneOf(agent, c.session, m) || this.isArchived(agent, c.session)) return false;
		const title = this.titleOf(agent, c.session);
		return compiled.some((r) => matchesHidePattern(r, c.session, title));
	}

	/** Aggregate state of "Only show in zone" across populated toggleable zones (Pinned + custom zones); `undefined` when none exist. */
	onlyShowInZonesState(): "all" | "none" | "mixed" | undefined {
		const values: boolean[] = [];
		if (this.zoneRawEntries("pinned").length > 0) values.push(this.pinnedOnlyHere);
		for (const z of this.zones) {
			if (this.zoneRawEntries(z.id).length > 0) values.push(z.onlyHere);
		}
		if (!values.length) return undefined;
		const on = values.filter(Boolean).length;
		if (on === values.length) return "all";
		if (on === 0) return "none";
		return "mixed";
	}

	/** Master toggle: sets `onlyHere` on Pinned and every custom zone at once, and keeps the choice as the default for newly created zones. */
	async setAllZonesOnlyHere(onlyHere: boolean): Promise<void> {
		this.onlyShowInZones = onlyHere;
		this.pinnedOnlyHere = onlyHere;
		const changed = this.zones.filter((z) => z.onlyHere !== onlyHere);
		if (changed.length) {
			this.zones = this.zones.map((z) => (z.onlyHere === onlyHere ? z : { ...z, onlyHere }));
		}
		this.keepSidebar(true, true);
		this.touch();
		for (const z of changed) {
			const res = await this.attempt(() => api.setZoneOnlyHere(z.id, onlyHere));
			if (res) {
				this.zones = res.zones;
				this.touch();
			}
		}
	}

	/** Whether a zone hides its conversations from the main list below (Archive always does). */
	zoneOnlyHere(id: string): boolean {
		if (id === "archive") return true;
		if (id === "pinned") return this.pinnedOnlyHere;
		return this.zones.find((z) => z.id === id)?.onlyHere ?? true;
	}

	/** Whether a zone (`"pinned"`, `"archive"`, or a custom zone id) follows global sidebar view settings (default true). */
	zoneUsesGlobal(id: string): boolean {
		return !this.zoneViews.has(id);
	}

	/** Switch a zone between following global sidebar settings (`true`, default) and its own independent settings (`false`). */
	setZoneGlobalDefaults(id: string, useGlobal: boolean): void {
		if (useGlobal) {
			if (!this.zoneViews.has(id)) return;
			this.zoneViews.delete(id);
		} else {
			if (this.zoneViews.has(id)) return;
			const sort = this.sort();
			this.zoneViews.set(id, {
				group: [...this.groupBys("all")],
				sort: { by: [...sort.by], up: sort.up },
				filters: [...this.lensView("all").filters],
				layout: this.sidebarLayout,
			});
		}
		this.keepSidebar(true, true);
		this.touch();
	}

	private patchZoneView(id: string, patch: Partial<{ group: GroupBy[]; sort: Sort; filters: Filter[]; layout: SidebarLayout }>): void {
		const cur = this.zoneViews.get(id);
		if (!cur) return;
		this.zoneViews.set(id, { ...cur, ...patch });
		this.keepSidebar(true, true);
		this.touch();
	}

	/** Effective group-by levels for a zone (global when Global defaults is checked, else its own setting). */
	zoneGroupBys(id: string): GroupBy[] {
		const cur = this.zoneViews.get(id);
		if (!cur) return this.groupBys("all");
		return groupBysOf("all", this.scope, cur.group);
	}

	/** Effective sort for a zone (global when Global defaults is checked, else its own setting). */
	zoneSort(id: string): Sort {
		const cur = this.zoneViews.get(id);
		if (!cur) return this.sort();
		return cur.sort;
	}

	/** Effective filters for a zone (global when Global defaults is checked, else its own setting). */
	zoneFilters(id: string): Filter[] {
		const cur = this.zoneViews.get(id);
		if (!cur) return this.lensView("all").filters;
		return cur.filters;
	}

	/** Effective layout (`curved` / `tree` / `flush`) for a zone (global when Global defaults is checked, else its own setting). */
	zoneLayout(id: string): SidebarLayout {
		const cur = this.zoneViews.get(id);
		if (!cur) return this.sidebarLayout;
		return cur.layout;
	}

	toggleZoneGroupBy(id: string, g: GroupBy): void {
		const allowed = GROUP_BY.all.filter((x) => x !== "agent" || this.scope.length !== 1);
		this.patchZoneView(id, { group: toggleGroupByIn(this.zoneGroupBys(id), g, allowed) });
	}

	setZoneGroupBy(id: string, next: readonly GroupBy[]): void {
		const normalized = normalizeGroupBy("all", next);
		this.patchZoneView(id, { group: normalized.length ? normalized : ["none"] });
	}

	toggleZoneSortBy(id: string, by: SortBy): void {
		const cur = this.zoneSort(id);
		this.patchZoneView(id, { sort: { ...cur, by: toggleSortByIn(cur.by, by) } });
	}

	setZoneSortBy(id: string, next: readonly SortBy[]): void {
		const cur = this.zoneSort(id);
		this.patchZoneView(id, { sort: { ...cur, by: normalizeSortBy(next) } });
	}

	setZoneSortUp(id: string, up: boolean): void {
		const cur = this.zoneSort(id);
		this.patchZoneView(id, { sort: { ...cur, up } });
	}

	toggleZoneFilter(id: string, f: Filter): void {
		const cur = this.zoneFilters(id);
		this.patchZoneView(id, { filters: cur.includes(f) ? cur.filter((x) => x !== f) : [...cur, f] });
	}

	setZoneLayout(id: string, layout: SidebarLayout): void {
		this.patchZoneView(id, { layout });
	}

	/** Filter match counts scoped to the conversations inside a single zone (`"pinned"`, `"archive"`, or custom zone id). */
	zoneFilterCounts(id: string): Partial<Record<Filter, number>> {
		const standing = this.entryStandings();
		const hasDraft = this.entryDrafts();
		const q = this.searchQuery.trim().toLowerCase();
		const matches = this.conversationMatcher(q);
		const raw = this.zoneRawEntries(id).filter((e) => matches(e.agent, e.c));
		const byFolder = this.zoneGroupBys(id).includes("folder");
		const out: Partial<Record<Filter, number>> = {};
		for (const f of FILTERS.all) {
			out[f] = raw.filter((e) => {
				const folder = e.c.worktree?.repo ?? e.c.folder;
				const pinned = id === "pinned" || e.c.pinned || (byFolder && Boolean(folder && this.lensPins.has(projectKey(folder))));
				return passes([f], pinned, standing(e), hasDraft(e));
			}).length;
		}
		return out;
	}

	/** Raw scoped entries belonging to a zone before filters/search (used to keep customized zones accessible and count filters). */
	zoneRawEntries(id: string): Entry[] {
		if (id === "pinned") return this.scopedEntries().filter((e) => isPinned(e.c));
		if (id === "archive") return this.archived.size ? this.scopedEntries().filter((e) => this.archived.has(`${e.agent}:${e.c.session}`)) : [];
		const zone = this.zones.find((z) => z.id === id);
		if (!zone) return [];
		const m = this.sideState();
		return this.scopedEntries().filter((e) => this.zoneOf(e.agent, e.c.session, m) === id);
	}

	/** Whether a conversation is currently in the built-in Archive zone. */
	isArchived(agent: string, session: string): boolean {
		return this.archived.has(`${agent}:${session}`);
	}

	/**
	 * Every conversation of every agent: the same ones in every grouping of the side bar. An agent's own conversation
	 * is among them from the start, before anything was said in it, so that no agent is ever without one.
	 */
	/** Per-render cache for expensive sidebar selectors so multiple sidebar components share one computation. */
	private sideMemo?: {
		v: number;
		tabsLen: number;
		tabsV: number;
		agentsRef: AgentInfo[];
		zonesRef: Zone[];
		archivedRef: Map<string, number>;
		archivedSize: number;
		convsSize: number;
		convRefs: Array<[string, Conversation[], number]>;
		endedSize: number;
		busySize: number;
		queuedSize: number;
		subtasksSize: number;
		backgroundsV: number;
		draftsV: number;
		standingBySession?: Map<string, Standing>;
		standingByAgent?: Map<string, Standing>;
		draftSessions?: Set<string>;
		allEntries?: Entry[];
		scopedEntries?: Entry[];
		pinnedEntries?: Entry[];
		archiveEntries?: Entry[];
		zoneEntries?: Map<string, Entry[]>;
		zoneTrees?: Map<string, { minute: number; list: ConversationNode[] }>;
		zoneByKey?: Map<string, string>;
		hiddenInMain?: Set<string>;
		folderView?: FolderView;
		tree?: { minute: number; list: ConversationNode[] };
		agentBodies?: Map<string, AgentBody>;
		rows?: Map<string, Map<string, Conversation>>;
		lensEmpty?: { empty: boolean; unfilteredEmpty: boolean };
		allFilterCounts?: Partial<Record<Filter, number>>;
		searchHits?: { q: string; keys: Set<string> };
		compiledHideRules?: Array<{ pattern: string; test: (text: string) => boolean }>;
	};

	private sideState() {
		let tabsV = 0;
		for (const t of this.tabs) if (t.kind === "chat") tabsV += t.v + (t.unread ? 1 : 0);
		const m = this.sideMemo;
		if (
			m &&
			m.v === this.v &&
			m.tabsLen === this.tabs.length &&
			m.tabsV === tabsV &&
			m.agentsRef === this.agents &&
			m.zonesRef === this.zones &&
			m.archivedRef === this.archived &&
			m.archivedSize === this.archived.size &&
			m.convsSize === this.conversations.size &&
			m.endedSize === this.ended.size &&
			m.busySize === this.busy.size &&
			m.queuedSize === this.queued.size &&
			m.subtasksSize === this.subtasks.size &&
			m.backgroundsV === this.backgroundsV &&
			m.draftsV === this.draftsV &&
			m.convRefs.every(([id, ref, len]) => {
				const cur = this.conversations.get(id);
				return cur === ref && cur.length === len;
			})
		) {
			return m;
		}
		const convRefs: Array<[string, Conversation[], number]> = [];
		for (const [id, ref] of this.conversations) convRefs.push([id, ref, ref.length]);
		const next: NonNullable<Store["sideMemo"]> = {
			v: this.v,
			tabsLen: this.tabs.length,
			tabsV,
			agentsRef: this.agents,
			zonesRef: this.zones,
			archivedRef: this.archived,
			archivedSize: this.archived.size,
			convsSize: this.conversations.size,
			convRefs,
			endedSize: this.ended.size,
			busySize: this.busy.size,
			queuedSize: this.queued.size,
			subtasksSize: this.subtasks.size,
			backgroundsV: this.backgroundsV,
			draftsV: this.draftsV,
		};
		this.sideMemo = next;
		return next;
	}

	private standingMaps(m = this.sideState()): { bySession: Map<string, Standing>; byAgent: Map<string, Standing>; draftSessions: Set<string> } {
		if (m.standingBySession && m.standingByAgent && m.draftSessions) return { bySession: m.standingBySession, byAgent: m.standingByAgent, draftSessions: m.draftSessions };
		const bySession = new Map<string, Standing>();
		const byAgent = new Map<string, Standing>();
		const draftSessions = new Set<string>();
		// Within a single conversation, active work always supersedes an earlier unread or failed mark,
		// an unsent draft sits below live agent states while remaining independently tracked in `draftSessions`,
		// and a running background command sits lowest so every other status mark takes preference over it.
		const sessionWeight: Record<Standing, number> = { waits: 7, working: 6, queued: 5, failed: 4, unread: 3, draft: 2, background: 1 };
		const raiseSession = (key: string, s: Standing) => {
			const prev = bySession.get(key);
			if (!prev || sessionWeight[s] > sessionWeight[prev]) bySession.set(key, s);
		};
		const raiseAgent = (agent: string, s: Standing) => {
			const prev = byAgent.get(agent);
			if (!prev || STANDING_WEIGHT[s] > STANDING_WEIGHT[prev]) byAgent.set(agent, s);
		};
		for (const [key, tasks] of this.busy) {
			if (!tasks.size || !key.includes(":")) continue;
			raiseSession(key, "working");
		}
		for (const sub of this.subtasks.values()) {
			raiseSession(`${sub.origin.agent}:${sub.origin.session}`, "working");
		}
		for (const [key] of this.backgrounds) {
			const sep = key.indexOf(":");
			if (sep < 0) continue;
			const agent = key.slice(0, sep);
			const session = key.slice(sep + 1);
			if (!this.hasWorkingBackground(agent, session)) continue;
			raiseSession(key, "background");
		}
		for (const [key, tasks] of this.queued) {
			if (!tasks.size || !key.includes(":")) continue;
			raiseSession(key, "queued");
		}
		for (const [key, kind] of this.ended) {
			if (!key.includes(":")) continue;
			raiseSession(key, kind === "failed" ? "failed" : "unread");
		}
		for (const c of this.peerChats) {
			if (c.running) raiseSession(`${c.target}:${c.session}`, "working");
		}
		const openChatKeys = new Set<string>();
		for (const t of this.tabs) {
			if (t.kind === "peer-chat") {
				const key = `${t.agent}:${t.session}`;
				if (t.busy) raiseSession(key, "working");
				if (t.unread) raiseSession(key, "unread");
				continue;
			}
			if (t.kind !== "chat") continue;
			const key = `${t.agent}:${t.session}`;
			openChatKeys.add(key);
			if (this.openQuestions(t)) raiseSession(key, "waits");
			for (const item of t.approvals.values()) {
				const a = item.req.agent;
				if (a === t.agent) raiseSession(key, "waits");
				else raiseAgent(a, "waits");
			}
			if (t.busy) raiseSession(key, "working");
			if (t.isQueued) raiseSession(key, "queued");
			if (!t.busy && !t.isQueued && (t.goal?.status === "active" || t.swarm?.status === "active")) raiseSession(key, "working");
			if (t.unread) raiseSession(key, "unread");
			if (t.hasDraft) {
				draftSessions.add(key);
				raiseSession(key, "draft");
			}
		}
		for (const [key, kept] of this.envDrafts()) {
			if (openChatKeys.has(key) || !hasDraftContent(kept)) continue;
			const sep = key.indexOf(":");
			if (sep <= 0) continue;
			const agent = key.slice(0, sep);
			const session = key.slice(sep + 1);
			if (!this.agent(agent)) continue;
			const convs = this.conversations.get(agent);
			if (convs && session !== "main" && !convs.some((c) => c.session === session)) continue;
			draftSessions.add(key);
			raiseSession(key, "draft");
		}
		for (const [key, s] of bySession) {
			const sep = key.indexOf(":");
			if (sep > 0) raiseAgent(key.slice(0, sep), s);
		}
		m.standingBySession = bySession;
		m.standingByAgent = byAgent;
		m.draftSessions = draftSessions;
		return { bySession, byAgent, draftSessions };
	}

	allEntries(): Entry[] {
		const m = this.sideState();
		if (!m.allEntries) {
			const local = this.agents.flatMap((a) => Array.from(this.agentRows(a.id, m).values(), (c) => ({ agent: a.id, c })));
			const peer = this.peerChatTargets().flatMap((target) => Array.from(this.agentRows(target, m).values(), (c) => ({ agent: target, c })));
			m.allEntries = [...local, ...peer];
		}
		return m.allEntries;
	}

	/** The text currently typed in the sidebar's search field (in memory only, never persisted). */
	searchQuery = "";
	/** Whether the sidebar's inline search field is open (in memory only, never persisted). */
	searchOpen = false;
	/** Monotonic counter bumped whenever the inline search field should take focus. */
	searchFocusSeq = 0;

	/** Whether the sidebar search field currently has a non-empty query. */
	isSearching(): boolean {
		return this.searchQuery.trim().length > 0;
	}

	/** Whether the sidebar's inline search field is shown: explicitly opened, or whenever a query is active. */
	searchVisible(): boolean {
		return this.searchOpen || this.searchQuery.length > 0;
	}

	/** Opens the sidebar's inline search field and focuses it (or re-focuses it when already shown). */
	openSearch(): void {
		this.searchOpen = true;
		this.searchFocusSeq++;
		void this.refreshSaid();
		this.touch();
	}

	/** Clears any active sidebar search query and removes the inline search field. */
	closeSearch(): void {
		if (!this.searchOpen && !this.searchQuery) return;
		this.searchOpen = false;
		if (this.searchQuery) {
			this.searchQuery = "";
			this.clearRemoteSearch();
			if (this.selected.size) this.selected = new Set();
		}
		this.touch();
	}

	setLens(lens: Lens): void {
		if (lens === this.lens) return;
		this.activeViewOverride = undefined;
		this.lens = lens;
		this.selected = new Set();
		this.keepSidebar();
		this.touch();
	}

	/** Cached daemon FTS5 conversation hits for the active sidebar search query (searches all history, not just the last 1,000 turns). */
	private remoteSearch?: { q: string; keys: Set<string>; matches: Map<string, string> };
	private remoteSearchTimer?: number;
	private remoteSearchSeq = 0;

	private clearRemoteSearch(): void {
		clearTimeout(this.remoteSearchTimer);
		this.remoteSearchTimer = undefined;
		this.remoteSearchSeq++;
		this.remoteSearch = undefined;
	}

	private scheduleRemoteSearch(raw: string): void {
		clearTimeout(this.remoteSearchTimer);
		this.remoteSearchTimer = undefined;
		const q = raw.trim().toLowerCase();
		if (q.length < 2) {
			this.remoteSearchSeq++;
			this.remoteSearch = undefined;
			return;
		}
		if (this.remoteSearch?.q === q) return;
		const seq = ++this.remoteSearchSeq;
		const run = () => {
			this.remoteSearchTimer = undefined;
			if (this.service.status !== "ready") return;
			void api
				.searchTasks(raw.trim(), { limit: 100 })
				.then((hits) => {
					if (this.remoteSearchSeq !== seq || this.searchQuery.trim().toLowerCase() !== q) return;
					const keys = new Set<string>();
					const matches = new Map<string, string>();
					for (const h of hits) {
						const k = conversationKey(h.agent, h.session);
						keys.add(k);
						if (h.match) matches.set(k, h.match);
					}
					this.remoteSearch = { q, keys, matches };
					this.touch();
				})
				.catch(() => {});
		};
		this.remoteSearchTimer = window.setTimeout(run, 150);
	}

	setSearchQuery(query: string): void {
		if (query === this.searchQuery) return;
		const prev = this.searchQuery;
		this.searchQuery = query;
		if (this.selected.size) this.selected = new Set();
		if (query.trim() && (!prev.trim() || !this.titled)) void this.refreshSaid();
		this.scheduleRemoteSearch(query);
		this.touch();
	}

	/** Conversation keys (`agent:session`) whose message contents match lower-case query `q`. */
	private contentMatchKeys(q: string): Set<string> {
		const m = this.sideState();
		if (m.searchHits?.q === q) return m.searchHits.keys;
		const keys = new Set<string>();
		if (this.remoteSearch?.q === q) {
			for (const k of this.remoteSearch.keys) keys.add(k);
		}
		for (const t of this.said) {
			const exact = conversationKey(t.agent, t.session);
			const base = conversationKey(t.agent, t.session.replace(/~u$/, ""));
			if (keys.has(exact) && keys.has(base)) continue;
			if (matchesAllWords(q, ownerSaid(t)) || matchesAllWords(q, t.result)) {
				keys.add(exact);
				keys.add(base);
			}
		}
		for (const tab of this.tabs) {
			if (tab.kind !== "chat") continue;
			const key = conversationKey(tab.agent, tab.session);
			if (keys.has(key)) continue;
			for (const item of tab.items) {
				if ((item.t === "user" || item.t === "answer" || item.t === "note") && matchesAllWords(q, item.text)) {
					keys.add(key);
					break;
				}
				if (item.t === "event" && matchesAllWords(q, item.label, item.body)) {
					keys.add(key);
					break;
				}
				if (item.t === "compact" && matchesAllWords(q, item.summary)) {
					keys.add(key);
					break;
				}
			}
		}
		m.searchHits = { q, keys };
		return keys;
	}

	/** Whether a conversation's message contents match the active (or given lower-case) sidebar search query. */
	matchesConversationContent(agent: string, session: string, q = this.searchQuery.trim().toLowerCase()): boolean {
		if (!q) return false;
		return this.contentMatchKeys(q).has(conversationKey(agent, session));
	}

	/** Whether a conversation's title or contents match the active (or given lower-case) sidebar search query. */
	matchesConversation(agent: string, c: Conversation, q = this.searchQuery.trim().toLowerCase()): boolean {
		return this.conversationMatcher(q)(agent, c);
	}

	private conversationMatcher(q: string) {
		let hits: Set<string> | undefined;
		return (agent: string, c: Conversation) => {
			if (!q || matchesAllWords(q, agent, this.titleOf(agent, c.session), c.topic, c.folder, c.worktree?.branch)) return true;
			hits ??= this.contentMatchKeys(q);
			return hits.has(conversationKey(agent, c.session));
		};
	}

	private matchesOverride(lens: Lens, scope: string[], folder?: string): boolean {
		const ov = this.activeViewOverride;
		if (!ov) return false;
		return ov.lens === lens && ov.folder === folder && ov.scope.length === scope.length && ov.scope.every((id, i) => id === scope[i]);
	}

	/** The view (group-by, sort, filters) for a lens and scope: each single agent, pinned folder, and All agents keeps its own independently. */
	lensView(lens: Lens = this.lens, scope: string[] = this.scope, folder: string | undefined = this.folderFilter): LensView {
		if (this.matchesOverride(lens, scope, folder)) return this.activeViewOverride!.view;
		return this.lensViews[viewKey(lens, scope, folder)] ?? { filters: [] };
	}

	private patchLens(lens: Lens, patch: Partial<LensView>, scope: string[] = this.scope, folder: string | undefined = this.folderFilter): void {
		if (this.matchesOverride(lens, scope, folder)) {
			this.activeViewOverride = {
				...this.activeViewOverride!,
				view: { ...this.activeViewOverride!.view, ...patch },
			};
			if ("filters" in patch) this.selected = new Set();
			this.touch();
			return;
		}
		const key = viewKey(lens, scope, folder);
		const next: LensView = { ...(this.lensViews[key] ?? { filters: [] }), ...patch };
		const empty = !next.group && !next.sort && next.filters.length === 0;
		if (empty && !isLens(key)) {
			const { [key]: _, ...rest } = this.lensViews;
			this.lensViews = rest;
		} else {
			this.lensViews = { ...this.lensViews, [key]: next };
		}
		if ("filters" in patch) this.selected = new Set();
		this.keepSideView("group" in patch || "sort" in patch);
		this.touch();
	}

	/** The agents the side bar shows across every lens (all of them for an empty list): the picker's "All agents", or one agent alone for a click on its row. Each agent keeps its own view. */
	setScope(scope: string[]): void {
		this.activeViewOverride = undefined;
		this.scope = [...new Set(scope)];
		// Switching agent scope leaves any ephemeral folder-scoped favorite view behind.
		this.folderFilter = undefined;
		// What is selected is what the owner sees: a list that shows other things has nothing selected.
		this.selected = new Set();
		this.keepSideView();
		this.touch();
		this.autoSelectRecentInView();
	}

	/** The agent added to the side bar's scope, or taken out of it: the trailing button of a picker's row, or Cmd-click. */
	toggleScope(agent: string): void {
		this.setScope(toggledIn(this.scope, agent));
	}

	/** The owner's group-by (single or ordered levels) for a lens in the current scope (picking the current scope's default returns it to default). */
	setGroupBy(group: GroupBy | readonly GroupBy[], lens: Lens = this.lens): void {
		const raw = Array.isArray(group) ? group : [group];
		const next = normalizeGroupBy(lens, raw);
		if (!next.length) return;
		const def = [defaultGroupBy(lens, this.scope)];
		this.patchLens(lens, { group: sameGroupBy(next, def) ? undefined : next });
	}

	/** Adds or removes a group-by level, keeping the selection order (`toggleGroupByIn`). */
	toggleGroupBy(group: GroupBy, lens: Lens = this.lens): void {
		const allowed = GROUP_BY[lens].filter((g) => g !== "agent" || lens === "all" || this.scope.length !== 1);
		const next = toggleGroupByIn(this.groupBys(lens), group, allowed);
		this.setGroupBy(next, lens);
	}

	/** The order of the Agents lens's list: one for every grouping, the last used first until the owner chooses. */
	sort(): Sort {
		return this.lensView("all").sort ?? DEFAULT_SORT;
	}

	/** The owner's order for the list: what it is by (single or priority list), which way, or both. */
	setSort(to: { by?: SortBy | readonly SortBy[]; up?: boolean }): void {
		const cur = this.sort();
		const by = to.by === undefined ? cur.by : normalizeSortBy(Array.isArray(to.by) ? to.by : [to.by]);
		const next: Sort = { by, up: to.up ?? cur.up };
		this.patchLens("all", { sort: sameSort(next, DEFAULT_SORT) ? undefined : next });
	}

	/** Checks or unchecks a sort criterion in priority order (`toggleSortByIn`). */
	toggleSortBy(by: SortBy): void {
		this.setSort({ by: toggleSortByIn(this.sort().by, by) });
	}

	/** The list as a window first shows it: default grouping, order, filters, layout, and sidebar toggles. The agents shown stay. */
	resetView(lens: Lens = this.lens): void {
		const hadFolder = Boolean(this.folderFilter);
		this.patchLens(lens, { group: undefined, sort: undefined, filters: [] });
		let changed = false;
		if (hadFolder) {
			this.folderFilter = undefined;
			this.activeViewOverride = undefined;
			changed = true;
		}
		if (lens === "all") {
			if (this.sidebarLayout !== "curved") void this.setSidebarLayout("curved");
			if (!this.showArchive) {
				this.showArchive = true;
				changed = true;
			}
			if (!this.showEphemeral) {
				this.showEphemeral = true;
				changed = true;
			}
			if (!sameSessionDetails(this.sessionDetails, DEFAULT_SESSION_DETAILS)) {
				this.sessionDetails = [...DEFAULT_SESSION_DETAILS];
				changed = true;
			}
			if (this.hasActiveHideRules()) {
				this.hideRules = this.hideRules.map((r) => (r.enabled ? { ...r, enabled: false } : r));
				changed = true;
			}
			if (!this.onlyShowInZones || this.pinnedOnlyHere || this.zones.some((z) => !z.onlyHere)) {
				this.onlyShowInZones = true;
				this.pinnedOnlyHere = false;
				const changedZones = this.zones.filter((z) => !z.onlyHere);
				if (changedZones.length) {
					this.zones = this.zones.map((z) => (z.onlyHere ? z : { ...z, onlyHere: true }));
				}
				changed = true;
				for (const z of changedZones) {
					void this.attempt(() => api.setZoneOnlyHere(z.id, true)).then((res) => {
						if (res) {
							this.zones = res.zones;
							this.touch();
						}
					});
				}
			}
		}
		if (changed) {
			this.keepSidebar(true, true);
			this.touch();
		}
	}

	/** Whether a lens's list is grouped, ordered, filtered, and configured as a window first shows it. */
	viewAtDefault(lens: Lens = this.lens): boolean {
		const view = this.lensView(lens);
		const sort = view.sort ?? DEFAULT_SORT;
		if (this.folderFilter || !sameGroupBy(this.groupBys(lens), [defaultGroupBy(lens, this.scope)]) || view.filters.length !== 0 || !sameSort(sort, DEFAULT_SORT)) {
			return false;
		}
		if (lens !== "all") return true;
		const zonesAtDefault =
			(this.zoneRawEntries("pinned").length === 0 || !this.pinnedOnlyHere) &&
			this.zones.every((z) => this.zoneRawEntries(z.id).length === 0 || z.onlyHere);
		return this.sidebarLayout === "curved" && this.showArchive && this.showEphemeral && sameSessionDetails(this.sessionDetails, DEFAULT_SESSION_DETAILS) && !this.hasActiveHideRules() && zonesAtDefault;
	}

	/** The side bar's order for conversations across agents, by active standing, when each was last used, or title. */
	private entryOrder(standing: (e: Entry) => Standing | undefined, sort: Sort = this.sort()): (x: Entry, y: Entry) => number {
		return compareBy<Entry>(
			sort,
			(e) => e.c.last,
			(e) => this.titleOf(e.agent, e.c.session),
			(e) => standingWeight(standing(e)),
		);
	}

	/** How the side bar's list is shown, as it is kept with the window: what the owner chose, and nothing for what is at its default. */
	private sideView(): SideView {
		const entries = Object.entries(this.lensViews);
		const grouped = Object.fromEntries(entries.flatMap(([key, view]) => (view.group?.length ? [[key, formatGroupBy(view.group)]] : [])));
		const filtered = Object.fromEntries(entries.flatMap(([key, view]) => (view.filters.length ? [[key, [...view.filters]]] : [])));
		const sorted = Object.fromEntries(entries.flatMap(([key, view]) => (view.sort ? [[key, formatSort(view.sort)]] : [])));
		return { ...(Object.keys(grouped).length ? { grouped } : {}), ...(Object.keys(sorted).length ? { sorted } : {}), ...(Object.keys(filtered).length ? { filtered } : {}), ...(this.scope.length ? { shown: [...this.scope] } : {}) };
	}

	/** Keeps the side bar's view with the window, after a change to it. */
	private keepSideView(syncDaemon = false): void {
		this.keepSidebar(true, syncDaemon);
	}

	/** Drops per-agent lens views matching `gone`. Returns whether anything was removed. */
	private dropAgentViews(gone: (agent: string) => boolean): boolean {
		let changed = false;
		const next: Record<string, LensView> = {};
		for (const [key, view] of Object.entries(this.lensViews)) {
			const agent = viewKeyAgent(key);
			if (agent && gone(agent)) {
				changed = true;
				continue;
			}
			next[key] = view;
		}
		if (changed) this.lensViews = next;
		return changed;
	}

	/** Moves an agent's per-agent lens views when the agent is renamed. */
	private renameAgentViews(from: string, to: string): void {
		const next: Record<string, LensView> = {};
		for (const [key, view] of Object.entries(this.lensViews)) {
			const agent = viewKeyAgent(key);
			const lens = viewKeyLens(key);
			const renamed = agent === from && lens ? `${lens}:${to}${key.slice(`${lens}:${from}`.length)}` : key;
			next[renamed] = view;
		}
		this.lensViews = next;
	}

	/** An agent that is no more is not shown: after the agents were asked for, and at a start, where the window may have kept one. */
	private scopeToAgents(): void {
		const known = (id: string) => this.agents.some((a) => a.id === id) || this.isPeerTarget(id);
		const live = this.scope.filter(known);
		const prunedViews = this.agents.length > 0 && this.dropAgentViews((id) => !known(id));
		if (live.length === this.scope.length && !prunedViews) return;
		if (live.length !== this.scope.length) this.activeViewOverride = undefined;
		this.scope = live;
		this.keepSideView();
	}

	/** The ordered group-by levels a lens draws with now (`groupBysOf`). */
	groupBys(lens: Lens = this.lens): GroupBy[] {
		return groupBysOf(lens, this.scope, this.lensView(lens).group);
	}

	/** The primary (outermost) group-by a lens draws with now (`groupByOf`). */
	groupBy(lens: Lens = this.lens): GroupBy {
		return groupByOf(lens, this.scope, this.lensView(lens).group);
	}

	toggleLensFilter(filter: Filter, lens: Lens = this.lens): void {
		if (!(FILTERS[lens] as readonly Filter[]).includes(filter)) return;
		const on = this.lensView(lens).filters;
		this.patchLens(lens, { filters: on.includes(filter) ? on.filter((f) => f !== filter) : [...on, filter] });
	}

	clearLensFilters(lens: Lens = this.lens): void {
		this.patchLens(lens, { filters: [] });
	}

	/**
	 * How many rows each of a lens's filters keeps on its own, in the side bar's scope: conversations, work items, or
	 * automations (whose lists the Work and Automations lenses load themselves, and hand in).
	 */
	filterCounts(lens: Lens = this.lens, lists?: AutomationLists | WorkLists): Partial<Record<Filter, number>> {
		if (lens === "all") {
			const m = this.sideState();
			if (m.allFilterCounts) return m.allFilterCounts;
			const standing = this.entryStandings();
			const hasDraft = this.entryDrafts();
			const out = { unread: 0, working: 0, drafts: 0, pinned: 0 };
			const singles = FILTERS.all.map((f) => [f] as const);
			for (const e of this.scopedEntries()) {
				if (!this.showEphemeral && isEphemeral(e.c) && !isPinned(e.c) && !this.zoneOf(e.agent, e.c.session, m) && !this.isArchived(e.agent, e.c.session)) continue;
				if (!this.isSearching() && this.isHiddenByRule(e.agent, e.c, m)) continue;
				const state = standing(e);
				const drafted = hasDraft(e);
				for (const filter of singles) if (passes(filter, e.c.pinned, state, drafted)) out[filter[0]]++;
			}
			return (m.allFilterCounts = out);
		}
		const count = (filter: Filter): number => {
			if (lens === "automations") return lists && "sources" in lists ? (automationSections("none", lists, { scope: this.scope, order: [], filters: [filter], main: this.mainId() })[0]?.items.length ?? 0) : 0;
			return lists && "boards" in lists ? (workSections("none", lists, { scope: this.scope, order: [], filters: [filter] })[0]?.items.length ?? 0) : 0;
		};
		return Object.fromEntries(FILTERS[lens].map((f) => [f, count(f)]));
	}

	/** The agents the side bar shows, in section order (the scope's, else the main agent first and the others by name). */
	scopedAgents(): AgentInfo[] {
		return agentOrder(this.agents, this.scope).flatMap((id) => this.agent(id) ?? []);
	}

	/** The agent the side bar shows when it shows exactly one. */
	soleAgent(): AgentInfo | undefined {
		return this.scope.length === 1 ? this.sidebarAgent(this.scope[0]) : undefined;
	}

	/** Full status counts across every active conversation (or a filtered subset `sessions`) for one agent. */
	agentTileStatus(agent: string, sessions?: string[], m = this.sideState()): TileStatus {
		const { bySession, draftSessions } = this.standingMaps(m);
		const out: TileStatus = { ...EMPTY_TILE_STATUS };
		if (sessions) {
			for (const session of sessions) {
				const key = conversationKey(agent, session);
				const st = bySession.get(key);
				if (st && st !== "draft") out[st]++;
				if (draftSessions.has(key)) out.draft++;
			}
			return out;
		}
		for (const [key, st] of bySession) {
			const sep = key.indexOf(":");
			if (sep > 0 && key.slice(0, sep) === agent && st !== "draft") out[st]++;
		}
		for (const key of draftSessions) {
			const sep = key.indexOf(":");
			if (sep > 0 && key.slice(0, sep) === agent) out.draft++;
		}
		for (const t of this.tabs) {
			if (t.kind !== "chat" || t.agent === agent) continue;
			for (const item of t.approvals.values()) {
				if (item.req.agent === agent) out.waits++;
			}
		}
		return out;
	}

	/** Full status counts across a concrete list of sidebar entries (e.g. an agent group inside a folder or zone). */
	entriesTileStatus(entries: Entry[]): TileStatus {
		const { bySession, draftSessions } = this.standingMaps();
		const out: TileStatus = { ...EMPTY_TILE_STATUS };
		for (const e of entries) {
			const key = conversationKey(e.agent, e.c.session);
			const st = bySession.get(key);
			if (st && st !== "draft") out[st]++;
			if (draftSessions.has(key)) out.draft++;
		}
		return out;
	}

	/** Sessions currently giving `agent` an active standing, plus whether an approval waits on another agent's tab. */
	agentActiveSessions(agent: string, m = this.sideState()): { sessions: string[]; hasCrossTabWait: boolean } {
		const { bySession } = this.standingMaps(m);
		const prefix = `${agent}:`;
		const sessions: string[] = [];
		for (const key of bySession.keys()) {
			if (key.startsWith(prefix)) sessions.push(key.slice(prefix.length));
		}
		let hasCrossTabWait = false;
		for (const t of this.tabs) {
			if (t.kind !== "chat" || t.agent === agent) continue;
			for (const item of t.approvals.values()) {
				if (item.req.agent === agent) {
					hasCrossTabWait = true;
					break;
				}
			}
			if (hasCrossTabWait) break;
		}
		return { sessions, hasCrossTabWait };
	}

	/**
	 * The agents that call for something, the weightiest first (`waits` `!`, `failed`, `unread`, `working`, `queued`):
	 * what the integrated top-bar activity stack lists.
	 */
	activity(): Array<{ agent: AgentInfo; standing: Standing; status: TileStatus }> {
		const m = this.sideState();
		return activity(this.agents.map((a) => a.id), (id) => this.standing(id)).flatMap((c) => {
			const agent = this.agent(c.agent);
			return agent ? [{ agent, standing: c.standing, status: this.agentTileStatus(c.agent, undefined, m) }] : [];
		});
	}

	/** An activity row's click: the conversation that calls for the most comes to the front (`calling`), the agent's main one when none does. The scope does not change. */
	async openCalling(agent: string): Promise<void> {
		const at = this.calling(agent);
		await this.openTab(at?.agent ?? agent, at?.session ?? "main");
	}

	/** Clear every unread ("new answer") mark across open tabs and background runs; waits, failures, and running work stay. */
	clearUnread(): void {
		let changed = false;
		for (const [key, kind] of [...this.ended.entries()]) {
			if (kind === "unread") {
				this.ended.delete(key);
				changed = true;
			}
		}
		for (const t of this.tabs) {
			if (t.kind === "chat" && t.unread) {
				t.unread = false;
				changed = true;
			}
		}
		if (!changed) return;
		this.touch();
		this.badge();
	}

	/** The agents in scope with those in the activity first: what a "+" menu offers. */
	agentsActivityFirst(): AgentInfo[] {
		const ids = this.scopedAgents().map((a) => a.id);
		return activityFirst(ids, (id) => this.standing(id)).flatMap((id) => this.agent(id) ?? []);
	}

	/** Whether a row shows its agent's avatar: not when the side bar shows one agent, nor when grouped by agent at any level. */
	rowShowsAgent(lens: Lens = this.lens, zoneId?: string): boolean {
		const groups = zoneId ? this.zoneGroupBys(zoneId) : this.groupBys(lens);
		return !this.soleAgent() && !groups.includes("agent");
	}

	/** Check the sidebar snapshot once per list, not for each row and sort comparison. */
	private entryStandings(): (e: Entry) => Standing | undefined {
		const { bySession } = this.standingMaps();
		return (e) => bySession.get(conversationKey(e.agent, e.c.session));
	}

	/** Check the sidebar snapshot once per list for orthogonal unsent draft membership. */
	private entryDrafts(): (e: Entry) => boolean {
		const { draftSessions } = this.standingMaps();
		return (e) => draftSessions.has(conversationKey(e.agent, e.c.session));
	}

	/** Whether `(agent, session)` currently holds an unsent draft (open tab or persisted closed-tab draft). */
	hasDraft(agent: string, session: string, m = this.sideState()): boolean {
		return this.standingMaps(m).draftSessions.has(conversationKey(agent, session));
	}

	/** What a list of lens entries calls for: the weightiest standing among them. */
	entriesStanding(entries: Entry[]): Standing | undefined {
		return mostStanding(entries.map(this.entryStandings()));
	}

	/** The main agent's id, which a route without `of` belongs to. */
	private mainId(): string {
		return this.agents.find((a) => a.main)?.id ?? "main";
	}

	/** The conversations in scope (`allEntries`), optionally narrowed to `folderFilter`. */
	private scopedEntries(): Entry[] {
		const m = this.sideState();
		if (!m.scopedEntries) {
			const folder = this.folderFilter;
			m.scopedEntries = this.allEntries().filter((e) => {
				if (!inScope(this.scope, e.agent)) return false;
				if (folder) {
					const dir = e.c.worktree?.repo ?? e.c.folder;
					if (dir !== folder) return false;
				}
				return true;
			});
		}
		return m.scopedEntries;
	}

	/** Every conversation of an agent's: those it keeps, those only a tab shows yet, or an untouched placeholder when it has none. */
	private agentRows(id: string, memo = this.sideState()): Map<string, Conversation> {
		const cached = memo.rows?.get(id);
		if (cached) return cached;
		const rows = new Map<string, Conversation>();
		if (this.isPeerTarget(id)) {
			for (const c of this.peerChats) {
				if (c.target !== id) continue;
				const key = `${id}:${c.session}`;
				const zone = this.zoneOf(id, c.session, memo);
				const archivedAt = c.archived ?? this.archived.get(key);
				const open = this.tabs.some((t) => t.kind === "peer-chat" && t.agent === id && t.session === c.session);
				rows.set(c.session, {
					session: c.session,
					name: c.title,
					tasks: Math.max(1, c.count),
					last: c.updatedAt,
					pinned: Boolean(c.pinned) || this.pins.has(key),
					...(zone ? { zone } : {}),
					...(archivedAt !== undefined ? { archived: archivedAt } : {}),
					open,
				});
			}
			for (const t of this.tabs) {
				if (t.kind !== "peer-chat" || t.agent !== id || rows.has(t.session)) continue;
				const key = `${id}:${t.session}`;
				const zone = this.zoneOf(id, t.session, memo);
				const archivedAt = this.archived.get(key);
				const first = t.items.find((it): it is Of<"user"> => it.t === "user")?.text.trim();
				const lastItem = t.items[t.items.length - 1];
				const lastAt = lastItem && "at" in lastItem && typeof lastItem.at === "number" ? lastItem.at : t.createdAt;
				rows.set(t.session, {
					session: t.session,
					name: first ? short(oneLine(first), 48) : undefined,
					tasks: t.items.length,
					last: lastAt,
					pinned: this.pins.has(key),
					...(zone ? { zone } : {}),
					...(archivedAt !== undefined ? { archived: archivedAt } : {}),
					open: true,
				});
			}
			(memo.rows ??= new Map()).set(id, rows);
			return rows;
		}
		for (const c of this.conversations.get(id) ?? []) {
			const archivedAt = c.archived ?? this.archived.get(`${id}:${c.session}`);
			rows.set(c.session, archivedAt !== undefined && c.archived === undefined ? { ...c, archived: archivedAt } : c);
		}
		for (const t of this.tabs) {
			if (t.kind !== "chat" || t.agent !== id) continue;
			const c = rows.get(t.session);
			if (c?.tasks) continue;
			// An empty conversation is as new as its tab, even if the daemon hasn't listed it yet.
			const eph = !c && t.session.startsWith("_t") ? this.ephemeralMeta.get(t.key) : undefined;
			const archivedAt = c?.archived ?? this.archived.get(t.key);
			rows.set(t.session, {
				...(c ?? { session: t.session, tasks: eph?.tasks ?? 0 }),
				last: c?.last || (eph?.last ?? (t.session === "main" ? 0 : t.createdAt)),
				pinned: c?.pinned || this.pins.has(t.key) || t.draftSetup?.zone === "pinned",
				zone: this.zoneOf(id, t.session, memo),
				...(archivedAt !== undefined ? { archived: archivedAt } : {}),
				open: true,
				...(!c?.folder && t.folder ? { folder: t.folder } : {}),
				...(!c?.repo && t.repo ? { repo: true } : {}),
				...(!c?.worktree && t.worktree ? { worktree: t.worktree } : {}),
			});
		}
		// Any session with an active standing (working, queued, failed, unread, waits) not yet in the daemon list
		// or open tabs — e.g. a fresh: true ephemeral run in flight, or on an older daemon without ?ephemeral=1 —
		// gets a row so expanding the agent always reveals whatever raised the collapsed agent's badge.
		const prefix = `${id}:`;
		const { bySession } = this.standingMaps(memo);
		for (const [key, st] of bySession) {
			if (st === "draft" || !key.startsWith(prefix)) continue;
			const session = key.slice(prefix.length);
			if (rows.has(session)) continue;
			const eph = session.startsWith("_t") ? this.ephemeralMeta.get(key) : undefined;
			const last = eph?.last || this.busySince.get(key) || this.queuedOf(id, session)?.since || 0;
			const zone = this.zoneOf(id, session);
			const archivedAt = this.archived.get(key);
			rows.set(session, { session, tasks: eph?.tasks ?? (last ? 1 : 0), last, pinned: this.pins.has(key), ...(zone ? { zone } : {}), ...(archivedAt !== undefined ? { archived: archivedAt } : {}), open: false });
		}
		if (!rows.size) rows.set("main", { session: "main", tasks: 0, last: 0, pinned: false, open: false });
		(memo.rows ??= new Map()).set(id, rows);
		return rows;
	}

	/**
	 * The one conversation of an agent that has no other and no title/messages/pin/folder yet. In the list by agent
	 * such an agent is one line, which is that conversation, with nothing to fold. Once anything is said in it (or it
	 * is renamed, pinned, or given a folder), the conversation shows on its own row under the agent.
	 */
	soleConversation(id: string): Conversation | undefined {
		if (this.isPeerTarget(id)) return undefined;
		const rows = this.agentRows(id);
		const only = rows.get("main");
		const visibleCount = [...rows.values()].filter((c) => (this.showEphemeral || !isEphemeral(c)) && !this.isHiddenByRule(id, c)).length;
		return visibleCount === 1 && only && !only.tasks && !only.name && !only.topic && !only.folder && !only.pinned && !this.zoneOf(id, "main") && !this.isArchived(id, "main") && !this.titles.has(`${id}:main`) ? only : undefined;
	}

	/** The custom zone id a conversation (or unsent draft) belongs to, if any (O(1) via sidebar memo). */
	zoneOf(agent: string, session: string, m = this.sideState()): string | undefined {
		if (!m.zoneByKey) {
			const byKey = new Map<string, string>();
			for (const z of this.zones) for (const member of z.members) if (!byKey.has(member)) byKey.set(member, z.id);
			for (const t of this.tabs) {
				if (t.kind !== "chat" || !t.draftSetup?.zone || t.draftSetup.zone === "pinned") continue;
				const key = `${t.agent}:${t.session}`;
				if (!byKey.has(key) && this.zones.some((z) => z.id === t.draftSetup!.zone)) byKey.set(key, t.draftSetup.zone);
			}
			m.zoneByKey = byKey;
		}
		return m.zoneByKey.get(`${agent}:${session}`);
	}

	private hiddenByZoneKeys(m = this.sideState()): Set<string> {
		if (m.hiddenInMain) return m.hiddenInMain;
		const keys = new Set<string>();
		if (!this.folderFilter) {
			for (const z of this.zones) if (this.zoneOnlyHere(z.id)) for (const member of z.members) keys.add(member);
			for (const t of this.tabs) {
				if (t.kind !== "chat" || !t.draftSetup?.zone || t.draftSetup.zone === "pinned") continue;
				const z = this.zones.find((x) => x.id === t.draftSetup!.zone);
				if (z && this.zoneOnlyHere(z.id)) keys.add(`${t.agent}:${t.session}`);
			}
		}
		for (const key of this.archived.keys()) keys.add(key);
		return (m.hiddenInMain = keys);
	}

	/**
	 * One agent's list as an Agent section of Conversations draws it: its main conversation, every conversation it
	 * keeps and every one a tab shows, in its groups, with the lens's filters applied.
	 */
	agentBody(id: string): AgentBody {
		const m = this.sideState();
		if (!m.agentBodies) m.agentBodies = new Map();
		const cached = m.agentBodies.get(id);
		if (cached) return cached;
		const all = [...this.agentRows(id, m).values()];
		const hiddenZones = this.hiddenByZoneKeys(m);
		const pinnedOnly = !this.folderFilter && this.zoneOnlyHere("pinned");
		const folder = this.folderFilter;
		const q = this.searchQuery.trim().toLowerCase();
		const rows = all.filter((c) => {
			if (folder && (c.worktree?.repo ?? c.folder) !== folder) return false;
			if (!q && this.isHiddenByRule(id, c, m)) return false;
			return (this.showEphemeral || !isEphemeral(c)) && !(pinnedOnly && isPinned(c)) && !hiddenZones.has(`${id}:${c.session}`);
		});
		const filters = this.lensView("all").filters;
		const { bySession, draftSessions } = this.standingMaps(m);
		const standing = (c: Conversation) => bySession.get(conversationKey(id, c.session));
		const hasDraft = (c: Conversation) => draftSessions.has(conversationKey(id, c.session));
		const matches = this.conversationMatcher(q);
		const keep = filters.length || q ? (c: Conversation) => passes(filters, c.pinned, standing(c), hasDraft(c)) && matches(id, c) : undefined;
		const body = agentBody(rows, (session) => this.titleOf(id, session), keep, this.sort(), standing);
		m.agentBodies.set(id, body);
		return body;
	}

	/** The Agents lens's unified grouping tree for any single or multi-level `groupBys("all")`. */
	conversationTree(now?: number): ConversationNode[] {
		const build = (ts: number) => {
			const levels = this.groupBys("all");
			const filters = this.lensView("all").filters;
			const byFolder = levels.includes("folder");
			const standing = this.entryStandings();
			const hasDraft = this.entryDrafts();
			const q = this.searchQuery.trim().toLowerCase();
			const matches = this.conversationMatcher(q);
			const hiddenZones = this.hiddenByZoneKeys();
			const pinnedOnly = !this.folderFilter && this.zoneOnlyHere("pinned");
			const entries = this.scopedEntries().filter((e) => {
				if (!this.showEphemeral && isEphemeral(e.c)) return false;
				if (!q && this.isHiddenByRule(e.agent, e.c)) return false;
				if (pinnedOnly && isPinned(e.c)) return false;
				if (hiddenZones.has(`${e.agent}:${e.c.session}`)) return false;
				const folder = e.c.worktree?.repo ?? e.c.folder;
				const pinned = e.c.pinned || (byFolder && Boolean(folder && this.lensPins.has(projectKey(folder))));
				return (!filters.length || passes(filters, pinned, standing(e), hasDraft(e))) && matches(e.agent, e.c);
			});
			return conversationTree(levels, entries, {
				now: ts,
				order: [...this.scopedAgents().map((a) => a.id), ...this.peerChatTargets().filter((id) => inScope(this.scope, id))],
				sole: this.soleAgent()?.id,
				filtered: filters.length > 0 || Boolean(q),
				pins: this.lensPins,
				sort: this.sort(),
				standing,
				titleOf: (e) => this.titleOf(e.agent, e.c.session),
				nameOf: (folder) => this.projectName(folder),
				entryOrder: this.entryOrder(standing),
			});
		};
		if (now === undefined) {
			const m = this.sideState();
			const minute = Math.floor(Date.now() / 60_000);
			if (m.tree && m.tree.minute === minute) return m.tree.list;
			const list = build(Date.now());
			m.tree = { minute, list };
			return list;
		}
		return build(now);
	}

	/**
	 * The pinned conversations of the agents shown that pass the filters, the newest first: the Pinned section at the
	 * top of the Agents lens, the same in every grouping. It is a way to them, not where they are kept: the list below
	 * is complete, and a pinned conversation is still under its agent, in its folder, on its day. An agent's own
	 * conversation is always kept and is not one.
	 */
	pinnedEntries(): Entry[] {
		const m = this.sideState();
		if (m.pinnedEntries) return m.pinnedEntries;
		const filters = this.zoneFilters("pinned");
		const sort = this.zoneSort("pinned");
		const standing = this.entryStandings();
		const hasDraft = this.entryDrafts();
		const matches = this.conversationMatcher(this.searchQuery.trim().toLowerCase());
		m.pinnedEntries = this.scopedEntries().filter((e) => isPinned(e.c) && passes(filters, true, standing(e), hasDraft(e)) && matches(e.agent, e.c)).sort(this.entryOrder(standing, sort));
		return m.pinnedEntries;
	}

	/** The conversations belonging to a custom zone that are in scope and pass that zone's effective filters/search. */
	zoneEntries(zoneId: string): Entry[] {
		const m = this.sideState();
		if (!m.zoneEntries) m.zoneEntries = new Map();
		const cached = m.zoneEntries.get(zoneId);
		if (cached) return cached;
		const zone = this.zones.find((z) => z.id === zoneId);
		if (!zone) {
			m.zoneEntries.set(zoneId, []);
			return [];
		}
		const filters = this.zoneFilters(zoneId);
		const sort = this.zoneSort(zoneId);
		const byFolder = this.zoneGroupBys(zoneId).includes("folder");
		const standing = this.entryStandings();
		const hasDraft = this.entryDrafts();
		const matches = this.conversationMatcher(this.searchQuery.trim().toLowerCase());
		const list = this.scopedEntries()
			.filter((e) => {
				if (this.zoneOf(e.agent, e.c.session, m) !== zoneId) return false;
				const folder = e.c.worktree?.repo ?? e.c.folder;
				const pinned = e.c.pinned || (byFolder && Boolean(folder && this.lensPins.has(projectKey(folder))));
				return passes(filters, pinned, standing(e), hasDraft(e)) && matches(e.agent, e.c);
			})
			.sort(this.entryOrder(standing, sort));
		m.zoneEntries.set(zoneId, list);
		return list;
	}

	/** The archived conversations in scope that pass Archive's effective filters/search, ordered by Archive's sort. */
	archiveEntries(): Entry[] {
		const m = this.sideState();
		if (m.archiveEntries) return m.archiveEntries;
		if (!this.archived.size) return (m.archiveEntries = []);
		const filters = this.zoneFilters("archive");
		const sort = this.zoneSort("archive");
		const byFolder = this.zoneGroupBys("archive").includes("folder");
		const standing = this.entryStandings();
		const hasDraft = this.entryDrafts();
		const matches = this.conversationMatcher(this.searchQuery.trim().toLowerCase());
		m.archiveEntries = this.scopedEntries()
			.filter((e) => {
				if (!this.archived.has(`${e.agent}:${e.c.session}`)) return false;
				const folder = e.c.worktree?.repo ?? e.c.folder;
				const pinned = e.c.pinned || (byFolder && Boolean(folder && this.lensPins.has(projectKey(folder))));
				return passes(filters, pinned, standing(e), hasDraft(e)) && matches(e.agent, e.c);
			})
			.sort(this.entryOrder(standing, sort));
		return m.archiveEntries;
	}

	/** Grouped tree for a zone's entries following that zone's effective group-by and sort-by, with isolated fold keys. */
	zoneTree(zoneId: string, prefix: string, entries: Entry[], now?: number): ConversationNode[] {
		const build = (ts: number) => {
			if (!entries.length) return [];
			const levels = this.zoneGroupBys(zoneId);
			const sort = this.zoneSort(zoneId);
			const standing = this.entryStandings();
			return conversationTree(levels, entries, {
				now: ts,
				order: [...this.scopedAgents().map((a) => a.id), ...this.peerChatTargets().filter((id) => inScope(this.scope, id))],
				sole: this.soleAgent()?.id,
				filtered: true,
				keepEmpty: false,
				prefix,
				pins: this.lensPins,
				sort,
				standing,
				titleOf: (e) => this.titleOf(e.agent, e.c.session),
				nameOf: (folder) => this.projectName(folder),
				entryOrder: this.entryOrder(standing, sort),
			});
		};
		if (now === undefined) {
			const m = this.sideState();
			const minute = Math.floor(Date.now() / 60_000);
			const cached = m.zoneTrees?.get(prefix);
			if (cached && cached.minute === minute) return cached.list;
			const list = build(Date.now());
			(m.zoneTrees ??= new Map()).set(prefix, { minute, list });
			return list;
		}
		return build(now);
	}

	/** Custom zones shown at rest: only populated ones (or ones whose zone-local filter hides existing members so the filter stays reachable). Empty zones appear only while dragging. */
	visibleZones(): Zone[] {
		const searching = this.isSearching();
		return this.zones.filter((z) => {
			if (this.zoneEntries(z.id).length > 0) return true;
			if (!searching && !this.zoneUsesGlobal(z.id) && this.zoneFilters(z.id).length > 0 && this.zoneRawEntries(z.id).length > 0) return true;
			return false;
		});
	}

	/** What a folder is called in the side bar: the name the owner gave it, else its own. */
	projectName(folder: string): string {
		return this.projectNames.get(folder) ?? baseName(folder);
	}

	/** Give a folder a name of the owner's in the side bar, or with nothing (or its own name) take that name away. The folder itself is not touched. */
	nameProject(folder: string, name?: string): void {
		const to = name?.trim().slice(0, 60);
		if (to && to !== baseName(folder)) this.projectNames.set(folder, to);
		else this.projectNames.delete(folder);
		this.keepSidebar(true, true);
		this.touch();
	}

	/** Ask for a folder's name in the side bar (`nameProject`). */
	async renameProject(folder: string): Promise<void> {
		const to = await this.pick({ title: `Name ${tilde(folder)} in the side bar`, items: [], free: true, placeholder: "A name of your own. The folder itself keeps its name", initial: this.projectName(folder) });
		if (to?.trim()) this.nameProject(folder, to);
	}

	/** The color the owner gave a sidebar collapsible section (folder, group, or agent), if any. */
	sectionColor(key: string): string | undefined {
		return this.sectionColors.get(key);
	}

	/** Sets or clears a sidebar collapsible section's color (clamped to stay restrained and readable). */
	setSectionColor(key: string, color?: string): void {
		const safe = color && color !== "none" ? clampSectionColor(color) : undefined;
		if (safe) this.sectionColors.set(key, safe);
		else this.sectionColors.delete(key);
		this.keepSidebar(true, true);
		this.touch();
	}

	/** The Agents lens by folder, for the scope and its filters: projects with their worktrees, then what works in no folder. */
	folderView(): FolderView {
		const m = this.sideState();
		if (!m.folderView) {
			const q = this.searchQuery.trim().toLowerCase();
			const matches = this.conversationMatcher(q);
			const entries = q ? this.scopedEntries().filter((e) => matches(e.agent, e.c)) : this.scopedEntries();
			m.folderView = folderView(entries, { filters: this.lensView("all").filters, standing: this.entryStandings(), hasDraft: this.entryDrafts(), pins: this.lensPins, sort: this.sort(), titleOf: (e) => this.titleOf(e.agent, e.c.session), nameOf: (folder) => this.projectName(folder) });
		}
		return m.folderView;
	}

	/** Whether hidden ephemeral conversations exist that match the current scope/filters/search while `showEphemeral` is off. */
	hasHiddenEphemeral(): boolean {
		if (this.showEphemeral) return false;
		const filters = this.lensView("all").filters;
		const standing = this.entryStandings();
		const hasDraft = this.entryDrafts();
		const q = this.searchQuery.trim().toLowerCase();
		const matches = this.conversationMatcher(q);
		const hiddenZones = this.hiddenByZoneKeys();
		const pinnedOnly = !this.folderFilter && this.zoneOnlyHere("pinned");
		return this.scopedEntries().some((e) => {
			if (!isEphemeral(e.c)) return false;
			if (pinnedOnly && isPinned(e.c)) return false;
			if (hiddenZones.has(`${e.agent}:${e.c.session}`)) return false;
			return (!filters.length || passes(filters, e.c.pinned, standing(e), hasDraft(e))) && matches(e.agent, e.c);
		});
	}

	/** Whether conversations hidden by active custom hide rules exist in the current scope and filters. */
	hasHiddenByRules(): boolean {
		if (this.isSearching() || !this.hasActiveHideRules()) return false;
		const filters = this.lensView("all").filters;
		const standing = this.entryStandings();
		const hasDraft = this.entryDrafts();
		const m = this.sideState();
		return this.scopedEntries().some((e) => {
			if (!this.showEphemeral && isEphemeral(e.c)) return false;
			if (!this.isHiddenByRule(e.agent, e.c, m)) return false;
			return !filters.length || passes(filters, e.c.pinned, standing(e), hasDraft(e));
		});
	}

	/** Whether the Agents lens shows no rows (`empty`), and whether it also has nothing before filters (`unfilteredEmpty`). */
	lensEmpty(): { empty: boolean; unfilteredEmpty: boolean } {
		const m = this.sideState();
		if (m.lensEmpty) return m.lensEmpty;
		if (this.agents.length > 0 && this.conversations.size === 0) return (m.lensEmpty = { empty: true, unfilteredEmpty: true });
		const hideZones = Boolean(this.folderFilter);
		const hasZoneMatch = !hideZones && this.zones.some((z) => this.zoneEntries(z.id).length > 0);
		const hasVisiblePinned = !hideZones && this.pinnedEntries().length > 0;
		const hasVisibleArchive = !hideZones && this.showArchive && this.archiveEntries().length > 0;
		const empty = !hasVisiblePinned && !hasZoneMatch && !hasVisibleArchive && this.conversationTree().length === 0;
		const unfilteredEmpty = this.lensView("all").filters.length === 0 && !this.folderFilter && !this.isSearching() && this.showArchive && this.showEphemeral && !this.hasActiveHideRules() ? empty : this.allEntries().filter((e) => inScope(this.scope, e.agent)).length === 0;
		return (m.lensEmpty = { empty, unfilteredEmpty });
	}

	/**
	 * Whether an agent has a line of its own in the side bar's list: in the Agents lens with agent as the outermost
	 * grouping and more than one agent shown, while the filters leave it a section. Where it has none, its name and
	 * color are changed at the picker.
	 */
	agentLineShown(id: string): boolean {
		if (this.lens !== "all" || this.groupBy("all") !== "agent" || this.soleAgent()) return false;
		return this.conversationTree().some((node) => node.kind === "agent" && node.agent === id);
	}

	/** Start changing an agent's name or avatar where the side bar shows it (`editingAgent`). */
	editAgent(id: string, what: "rename" | "color"): void {
		this.editingAgent = { id, what };
		this.touch();
	}

	doneEditingAgent(): void {
		if (!this.editingAgent) return;
		this.editingAgent = undefined;
		this.touch();
	}

	/** The Automations lens's sections for the scope, its group-by and its filters, and the conversations they woke last (in scope). */
	automationSections(lists: AutomationLists): { sections: AutomationSection[]; woke: Entry[] } {
		const view = this.lensView("automations");
		const order = this.scopedAgents().map((a) => a.id);
		const main = this.mainId();
		const q = this.searchQuery.trim().toLowerCase();
		const sections = automationSections(this.groupBys("automations"), lists, {
			scope: this.scope,
			order,
			filters: view.filters,
			main,
			...(q ? { match: (a) => matchesAutomation(a, q) } : {}),
		});
		const filtered = view.filters.length
			? automationSections("none", lists, { scope: this.scope, order, filters: view.filters, main })
			: undefined;
		const shown = filtered
			? {
				sources: filtered.flatMap((s) => s.items.flatMap((a) => (a.kind === "source" ? [a.source] : []))),
				schedules: filtered.flatMap((s) => s.items.flatMap((a) => (a.kind === "schedule" ? [a.schedule] : []))),
				routes: filtered.flatMap((s) => s.items.flatMap((a) => (a.kind === "route" ? [a.route] : []))),
			}
			: lists;
		const matches = this.conversationMatcher(q);
		const woke = woken(wokeTargets(shown, this.agents.map((a) => a.id)), this.scopedEntries())
			.filter((e) => matches(e.agent, e.c))
			.slice(0, WOKE_SHOWN);
		return { sections, woke };
	}

	/** The Work lens's sections for the scope, its group-by and its filters. */
	workSections(lists: WorkLists): WorkSection[] {
		const view = this.lensView("work");
		const q = this.searchQuery.trim().toLowerCase();
		return workSections(this.groupBys("work"), lists, {
			scope: this.scope,
			order: this.scopedAgents().map((a) => a.id),
			filters: view.filters,
			...(q ? { match: (w) => matchesWorkItem(w, q, (a, s) => this.titleOf(a, s)) } : {}),
		});
	}

	toggleLensPin(key: string): void {
		if (this.lensPins.has(key)) this.lensPins.delete(key);
		else this.lensPins.add(key);
		this.keepSidebar(true, true);
		this.touch();
	}

	/** A project brought into view: the Agents lens by folder, every agent, no filter, its line unfolded and scrolled to. */
	showProject(folder: string): void {
		this.sidebar = true;
		this.activeViewOverride = undefined;
		this.folderFilter = undefined;
		this.scope = [];
		this.lensViews = { ...this.lensViews, all: { ...this.lensView("all", [], undefined), group: ["folder"], filters: [] } };
		this.folded.delete(sectionFold("all", projectKey(folder)));
		this.keepSideView(true);
		this.pendingProjectReveal = folder;
		if (this.lens === "all") {
			this.touch();
		} else {
			this.setLens("all");
		}
	}

	consumeProjectReveal(): string | undefined {
		const folder = this.pendingProjectReveal;
		this.pendingProjectReveal = undefined;
		return folder;
	}

	/**
	 * What an agent's conversations (all of them, or those named) call for, the weightiest first: one waits for the
	 * owner (`!`), one is at work, one's last run failed, one has something new. The one rule for a row, a group, the
	 * agent picker and the activity row.
	 */
	standing(agent: string, sessions?: string[]): Standing | undefined {
		const { bySession, byAgent } = this.standingMaps();
		if (!sessions) return byAgent.get(agent);
		if (sessions.length === 1) return bySession.get(`${agent}:${sessions[0]}`);
		let best: Standing | undefined;
		for (const session of sessions) {
			const s = bySession.get(`${agent}:${session}`);
			if (s && (!best || STANDING_WEIGHT[s] > STANDING_WEIGHT[best])) {
				best = s;
				if (best === "waits") return best;
			}
		}
		return best;
	}

	/** Whether a tab holds an approval that an agent asks for. */
	private approvalOf(tab: Tab, agent: string): boolean {
		for (const item of tab.approvals.values()) if (item.req.agent === agent) return true;
		return false;
	}

	/**
	 * The conversation of an agent that calls for the most (`standing`), and what it calls for; none when nothing does.
	 * An approval asked where the agent had no tab is answered where it was put: that tab's conversation, another agent's.
	 */
	calling(agent: string): { agent: string; session: string; standing: Standing } | undefined {
		const sessions = new Set<string>();
		for (const t of this.tabs) if (t.kind === "chat" && t.agent === agent) sessions.add(t.session);
		const { draftSessions } = this.standingMaps();
		for (const key of [...this.busy.keys(), ...this.backgrounds.keys(), ...this.queued.keys(), ...this.ended.keys(), ...draftSessions]) if (key.startsWith(`${agent}:`)) sessions.add(key.slice(agent.length + 1));
		for (const sub of this.subtasks.values()) if (sub.origin.agent === agent) sessions.add(sub.origin.session);
		let most: { agent: string; session: string; standing: Standing } | undefined;
		for (const session of sessions) {
			const standing = this.standing(agent, [session]);
			if (standing && (!most || STANDING_WEIGHT[standing] > STANDING_WEIGHT[most.standing])) most = { agent, session, standing };
		}
		const holder = most?.standing === "waits" ? undefined : this.tabs.find((t) => t.kind === "chat" && t.agent !== agent && this.approvalOf(t, agent));
		return holder ? { agent: holder.agent, session: holder.session, standing: "waits" } : most;
	}

	/** Running child tasks (sub-agents and one-off delegated runs) spawned from a conversation, oldest first. */
	subtasksOf(agent: string, session: string): ActiveSubtask[] {
		const out: ActiveSubtask[] = [];
		for (const s of this.subtasks.values()) {
			if (s.origin.agent === agent && s.origin.session === session) out.push(s);
		}
		if (out.length > 1) out.sort((a, b) => a.started - b.started || a.task - b.task);
		return out;
	}

	/** The task of a conversation closest to the front of its waiting line, if any. */
	queuedOf(agent: string, session: string): QueuedTask | undefined {
		return firstQueued(this.queued.get(`${agent}:${session}`));
	}

	/** Active background commands of a conversation that represent ongoing work (excluding parked servers with no open step). */
	workingBackgrounds(agent: string, session: string): BackgroundJob[] {
		const jobs = this.backgrounds.get(`${agent}:${session}`);
		if (!jobs?.length) return [];
		const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
		const hasStepInProgress = tab?.steps ? tab.steps.items.some((s) => s.status === "in_progress") : jobs.some((j) => j.stepsInProgress);
		return jobs.filter((j) => {
			const livePorts = tab?.programs.find((p) => p.id === j.id)?.ports;
			return isWorkingBackground({ ports: livePorts?.length ? livePorts : j.ports }, hasStepInProgress);
		});
	}

	hasWorkingBackground(agent: string, session: string): boolean {
		return this.workingBackgrounds(agent, session).length > 0;
	}

	/** Whether a tab has an active agent turn or running sub-task (background commands are signaled separately). */
	isWorking(tab: Tab): boolean {
		if (tab.busy) return true;
		if (tab.kind !== "chat") return false;
		return [...tab.children.values()].some((c) => c.running);
	}

	/** When the conversation's active turn started (for the live elapsed clock). */
	workingSince(agent: string, session: string): number | undefined {
		return this.busySince.get(`${agent}:${session}`);
	}

	/** When the conversation's earliest active background command started (for the muted elapsed clock). */
	backgroundSince(agent: string, session: string): number | undefined {
		const bg = this.workingBackgrounds(agent, session);
		return bg.length ? Math.min(...bg.map((j) => j.started)) : undefined;
	}

	/** Whether an agent is at work in a conversation, open in a tab or not. */
	isBusy(agent: string, session?: string): boolean {
		if (session !== undefined) {
			if ((this.busy.get(`${agent}:${session}`)?.size ?? 0) > 0) return true;
			if (this.hasWorkingBackground(agent, session)) return true;
			for (const s of this.subtasks.values()) if (s.origin.agent === agent && s.origin.session === session) return true;
			return false;
		}
		for (const [key, tasks] of this.busy) if (tasks.size && key.startsWith(`${agent}:`)) return true;
		for (const key of this.backgrounds.keys()) {
			if (!key.startsWith(`${agent}:`)) continue;
			if (this.hasWorkingBackground(agent, key.slice(agent.length + 1))) return true;
		}
		for (const s of this.subtasks.values()) if (s.origin.agent === agent) return true;
		return false;
	}

	/** The View tab: pine's live sessions overview, agents control room, or a custom view script. */
	openView(): void {
		if (!this.hasView) return;
		let tab = this.tabs.find((t) => t.kind === "view");
		if (!tab) {
			tab = new Tab("view", "view", "");
			tab.loaded = true;
			this.tabs.push(tab);
		}
		this.activate(tab);
		this.touch();
	}

	/** The Files tab: pine's home, read-only, a folder tree beside the file chosen in it (`HomeFiles.tsx`). */
	openFiles(): void {
		if (this.waitingForDaemon) return;
		let tab = this.tabs.find((t) => t.kind === "files");
		if (!tab) {
			tab = new Tab("files", "files", "");
			tab.loaded = true;
			this.tabs.push(tab);
		}
		this.activate(tab);
		this.touch();
	}

	/** The Manual tab, at a chapter or a section of it when one is named (a part's id: "sources#a-first-example"). */
	openManual(to?: { chapter: string; section?: string; row?: string }): void {
		if (this.waitingForDaemon) return;
		if (to) this.manualAt = { ...to, n: this.manualAt.n + 1 };
		let tab = this.tabs.find((t) => t.kind === "manual");
		if (!tab) {
			tab = new Tab("manual", "manual", "");
			tab.loaded = true;
			this.tabs.push(tab);
		}
		this.activate(tab);
		this.touch();
	}

	openSettings(section?: string, agent?: string): void {
		if (this.loadingWorkspace) this.waitingSection = section ?? this.waitingSection ?? "pair";
		else if (section) this.section = section;
		this.settingsAgent = agent;
		let tab = this.tabs.find((t) => t.kind === "settings");
		if (!tab) {
			tab = new Tab("settings", "settings", "");
			tab.loaded = true;
			this.tabs.push(tab);
		}
		this.activate(tab);
	}

	/** Approvals and open questions that were waiting before this window was there. */
	private async pending(preFetched?: Approval[]): Promise<void> {
		const epoch = this.loadEpoch;
		const list = preFetched ?? (await api.approvals().catch(() => [] as Approval[]));
		if (epoch !== this.loadEpoch) return;
		const now = Date.now();
		for (const req of list) {
			if (!this.allApprovals.has(req.id)) this.allApprovals.set(req.id, { req, at: now });
			const tab = this.tabFor(req);
			if (!tab || tab.approvals.has(req.id)) continue;
			tab.approvals.set(req.id, tab.add({ t: "approval", req, state: "open" }));
			if (!tab.dockOpen) tab.dockOpen = req.id;
			tab.touch();
		}
		await this.refreshOpenQuestions();
		this.touch();
		this.badge();
	}

	/** Reads every open agent question across all conversations so closed/background tabs show in Attention too. */
	async refreshOpenQuestions(): Promise<void> {
		const current = this.beginRefresh("questions");
		const list = await api.questions("open").catch(() => undefined);
		if (!list || !current()) return;
		this.allQuestions.clear();
		for (const q of list) this.allQuestions.set(q.id, q);
		this.touch();
		this.badge();
	}

	// ---- small things ------------------------------------------------------------------------------

	/** A passing notice; the stock `Toaster` shows it. One that says something went wrong stays longer and is
	 * announced at once. An `ms` of Infinity keeps it until it is closed (Base UI's timeout 0). */
	flash(text: string, tone: Tone = "muted", ms = 4500): void {
		const type = { muted: undefined, accent: "info", good: "success", warn: "warning", bad: "error" }[tone];
		const timeout = tone === "bad" ? Math.max(ms, 7000) : ms;
		toast.add({ description: text, type, timeout: Number.isFinite(timeout) ? timeout : 0, priority: tone === "bad" ? "high" : "low" });
	}

	/**
	 * Add a device: reuses an active normal pairing so closing and reopening the dialog does not
	 * invalidate a link the owner already copied, or opens a fresh one when none is active (or `fresh`
	 * is true). Only the desktop app's bridge opens one.
	 */
	async addDevice(fresh = false): Promise<void> {
		if (typeof bridge.openPairing !== "function") return this.flash("Add devices in the Pine app on your computer, under Pine > Add a device.");
		if (!fresh) {
			const now = await Promise.resolve(bridge.access?.()).catch(() => undefined);
			if (now?.pairing && !now.testService && Date.parse(now.pairing.expires) > Date.now()) {
				this.devicePairing = { ...now.pairing };
				this.touch();
				return;
			}
		}
		const opened = await this.attempt(() => bridge.openPairing!());
		if (!opened) return;
		this.devicePairing = { ...opened };
		this.touch();
	}

	/** The pairing the main process opened (`pine://pair`): shown as it is, never a second one, whose code would replace the one the browser was sent. */
	async showPairing(): Promise<void> {
		const now = await Promise.resolve(bridge.access?.()).catch(() => undefined);
		if (!now?.pairing) return;
		this.devicePairing = { ...now.pairing };
		this.touch();
	}

	/** Dismisses the Add a device dialog without cancelling the open pairing (its 2-minute TTL keeps running). */
	closePairing(): void {
		if (!this.devicePairing) return;
		this.devicePairing = undefined;
		this.touch();
	}

	/** Explicitly cancels the open pairing (invalidating its code immediately) and closes the dialog. */
	cancelPairing(): void {
		if (this.devicePairing) {
			this.devicePairing = undefined;
			this.touch();
		}
		if (typeof bridge.cancelPairing === "function") void this.attempt(() => bridge.cancelPairing!());
	}

	/** Run something the owner asked for; what goes wrong is said, not thrown away. */
	async attempt<T>(what: () => Promise<T>): Promise<T | undefined> {
		try {
			return await what();
		} catch (e) {
			this.flash(errText(e), "bad");
			return undefined;
		}
	}

	/** Ask whether the browser the web tools drive is there, for Settings > General. What is asked at the start is pine's (`checkNotices`). */
	async checkBrowser(): Promise<void> {
		// The build is fetched onto this computer, for this computer's pine.
		if (this.remote) return void ((this.browser = undefined), (this.browserChecked = true), this.touch());
		const current = this.beginRefresh("browser");
		const over = await api.overview().catch(() => undefined);
		if (!current()) return;
		this.browserChecked = true;
		if (over) this.browser = over.browser;
		this.touch();
	}

	/**
	 * The notice in front, if any: the first one this page can do something about. One that is about pine's own
	 * computer is another UI's to ask when this page is not on it, and a view is news only where views are drawn.
	 */
	get notice(): Notice | undefined {
		const here = !this.remote && this.local;
		return this.notices.find((n) => (!n.here || here) && (n.action?.do !== "views" || this.viewsHere));
	}

	/** Asks pine what it has to tell or ask. An older pine has no such list, and then nothing is asked. */
	async checkNotices(): Promise<void> {
		const current = this.beginRefresh("notices");
		const got = await api.notices().catch(() => undefined);
		if (!got || !current()) return;
		this.notices = got.notices;
		this.touch();
		// What this page kept of an answer before pine kept them: handed to pine once, so that it is not asked again.
		for (const [key, id] of [["pine.browser.later", "browser"], ["pine.ownBrowser.asked", "own-browser"]] as const) {
			let kept: string | null = null;
			try {
				kept = localStorage.getItem(key);
				if (kept !== null) localStorage.removeItem(key);
			} catch {
				// No storage: nothing was kept there.
			}
			if (kept === null || !this.notices.some((n) => n.id === id)) continue;
			if (id === "browser" && kept !== (await api.overview().catch(() => undefined))?.version) continue;
			if (!current()) return;
			await this.noticeLater(id);
		}
	}

	private toldLate = new Set<string>();

	/** What pine caught up as it started ran before this page was there to hear of it. */
	private async checkLateSchedules(): Promise<void> {
		const epoch = this.loadEpoch;
		const recent = await api.events("timer/#", 50).catch(() => []);
		if (epoch !== this.loadEpoch) return;
		for (const e of recent) if (Date.now() - e.ts < 5 * 60_000) this.tellLateSchedule(e);
	}

	/** A schedule that was missed runs now: said in the window, and as a notification while the owner is elsewhere. */
	private tellLateSchedule(e: PineEvent): void {
		const late = e.source === "timer" ? lateSchedule(e.payload) : undefined;
		const key = `${e.id}:${e.ts}`;
		if (!late || this.toldLate.has(key)) return;
		this.toldLate.add(key);
		const { agent, session = "main" } = late;
		if (agent && this.agent(agent)?.notify === false) return;
		const n = formatLateScheduleNotification(late);
		toast.add({
			title: n.title,
			description: n.body,
			type: "info",
			timeout: 12_000,
			...(agent ? { actionProps: { children: "Show", onClick: () => void this.openTab(agent, session) } } : {}),
		});
		if (!this.focused) void bridge.notify(n.title, n.body, agent ? `${agent}:${session}` : undefined, n.options);
	}

	/** Not now (or, for news, seen): pine keeps the answer, and no UI asks again. Settings still offers what was offered. */
	async noticeLater(id: string): Promise<void> {
		const n = this.notices.find((x) => x.id === id);
		if (!n) return;
		this.notices = this.notices.filter((x) => x !== n);
		this.touch();
		await api.answerNotice(id, n.kind === "news" ? "seen" : "later").catch(() => undefined);
	}

	/** The owner's yes to a notice: what its action names, done with the calls this page has anyway. */
	async noticeAct(id: string): Promise<void> {
		const n = this.notices.find((x) => x.id === id);
		if (!n) return;
		if (n.action?.do === "fetch-browser") {
			// The notice stays in front while the build is fetched, and goes when pine says the browser is there.
			await this.fetchBrowser();
			return this.checkNotices();
		}
		await this.noticeLater(id);
		if (n.action?.do === "own-browser") {
			// pine is made known to the browsers here, and the extension's page opens in the owner's browser.
			if ((await this.attempt(() => api.connectOwnBrowser(true))) && n.action.url) await bridge.open(n.action.url);
		} else if (n.action?.do === "views" && this.hasView) this.open("view");
		else if (n.action?.do === "storage") this.openSettings("storage");
	}

	/** Fetch the browser build with the pine this app runs; what it prints is shown as it comes. */
	async fetchBrowser(): Promise<void> {
		if (this.browserFetching) return;
		this.browserFetching = true;
		this.initLines = [];
		this.touch();
		const code = await bridge.browserInstall().catch(() => 1);
		this.browserFetching = false;
		await this.checkBrowser();
		if (this.browser) this.flash(`The browser for the web tools is now installed on this ${computerWord(this.platform)}.`, "good");
		else this.flash(code === 0 ? "The browser is still missing. See the output in Settings > Tools & Web." : "Could not download the browser. See the output in Settings > Tools & Web, and try again when you are online.", "bad", 8000);
		this.touch();
	}

	/**
	 * Open "Onboarding", the main agent's conversation that sets pine up, in front and pinned. The
	 * pin is the daemon's like any other; a conversation with nothing said in it is not in its list,
	 * so the page marks it here too.
	 */
	async openSetup(front = true): Promise<void> {
		const main = this.agents.find((a) => a.main);
		if (!main) return;
		const epoch = this.loadEpoch;
		await this.openTab(main.id, SETUP, front);
		if (epoch !== this.loadEpoch) return;
		const key = `${main.id}:${SETUP}`;
		if (this.pins.has(key)) return;
		this.pins.add(key);
		this.touch();
		await api.pinSession(main.id, SETUP, true).catch(() => {});
	}

	/** The toast about skill files pine cannot read: its id while shown, and which files it was said for. */
	private unread: { id?: string; said?: string } = {};

	/** Target git ref when an unsent draft will start a worktree from a branch/ref different from the local checkout. */
	private skillRefFor(tab: Pick<Tab, "draftSetup" | "worktree">): string | undefined {
		return tab.draftSetup?.worktree && !tab.worktree ? tab.draftSetup.base || undefined : undefined;
	}

	/** Cache key for conversation-scoped skills (changes whenever agent, session, opened folder, or draft worktree base changes). */
	private skillKey(tab: Pick<Tab, "agent" | "session" | "folder" | "draftSetup" | "worktree">): string {
		return `${tab.agent}\0${tab.session}\0${tab.folder ?? ""}\0${this.skillRefFor(tab) ?? ""}`;
	}

	/** Skills list backing `/skill:` autocomplete and ghost hints for one tab (falls back to base `this.skills` until folder skills load). */
	skillsListFor(tab: Pick<Tab, "kind" | "agent" | "session" | "folder" | "draftSetup" | "worktree">): Skill[] {
		if (tab.kind !== "chat") return [];
		return this.tabSkills.get(this.skillKey(tab)) ?? this.skills;
	}

	/** Whether autocomplete already holds the up-to-date skills list for this tab (including project skills when a folder is open). */
	hasSkillsFor(tab: Pick<Tab, "kind" | "agent" | "session" | "folder" | "draftSetup" | "worktree">): boolean {
		if (tab.kind !== "chat") return true;
		if (this.tabSkills.has(this.skillKey(tab))) return true;
		return !tab.folder && this.skillsLoaded;
	}

	/** Reads the skills again where they were read. The page of a phone or a browser waits for the first `/skill:` (Composer.tsx): the list is long, and few conversations need it. */
	private async skillsChanged(): Promise<void> {
		this.skillsEpoch++;
		this.tabSkills.clear();
		if (!SPARING || this.skillsLoaded) {
			await this.refreshSkills();
			if (this.active?.kind === "chat" && this.active.folder) void this.refreshSkillsFor(this.active);
		}
	}

	/** Fetch the daemon's skills so `/skill:` autocomplete has them without waiting on a keystroke. */
	async refreshSkills(): Promise<Skill[]> {
		const current = this.beginRefresh("skills");
		const list = await api.skills().catch(() => undefined);
		if (!list || !current()) return this.skills;
		this.skills = list;
		this.skillsLoaded = true;
		this.touch();
		return list;
	}

	/** Fetch active skills for one conversation (including project `.agents/skills` and `.claude/skills` when a folder is open). */
	async refreshSkillsFor(tab: Pick<Tab, "kind" | "agent" | "session" | "folder" | "draftSetup" | "worktree">): Promise<Skill[]> {
		if (tab.kind !== "chat") return [];
		if (!tab.folder) return this.refreshSkills();
		const key = this.skillKey(tab);
		const ref = this.skillRefFor(tab);
		const epoch = this.skillsEpoch;
		const current = this.beginRefresh(`skills:${key}`);
		const list = await api.skillsFor(tab.agent, tab.session, tab.draftSetup ? tab.folder : undefined, ref).catch(() => undefined);
		if (!list || !current() || epoch !== this.skillsEpoch) return this.tabSkills.get(key) ?? this.skills;
		if (this.tabSkills.size >= 50 && !this.tabSkills.has(key)) {
			const oldest = this.tabSkills.keys().next().value;
			if (oldest !== undefined) this.tabSkills.delete(oldest);
		}
		this.tabSkills.set(key, list);
		this.touch();
		return list;
	}

	/**
	 * Say in one warning that stays, however many there are, that skill files cannot be read. Said
	 * again only when they are other files than before (also after the owner closed it), and taken
	 * away when there are none left.
	 */
	async checkSkills(): Promise<void> {
		const host = this.service?.host ?? "";
		// An older pine has no such call: nothing to say.
		const current = this.beginRefresh("unreadSkills");
		const list = await api.unreadSkills().catch(() => []);
		if (!current()) return;
		const said = list.length ? [host, ...list.map((s) => `${s.agent ?? ""} ${s.file}`)].join("\n") : undefined;
		if (said === this.unread.said) return;
		if (this.unread.id) toast.close(this.unread.id);
		this.unread = { said };
		if (!said) return;
		const names = [...new Set(list.map((s) => s.file.split("/").at(-2) ?? s.file))];
		const agents = [...new Set(list.map((s) => s.agent ?? "all agents"))];
		const more = names.length > 3 ? ` and ${names.length - 3} more` : "";
		this.unread.id = toast.add({
			title: list.length === 1 ? "A skill could not be loaded" : `${list.length} skills could not be loaded`,
			description: `${names.slice(0, 3).join(", ")}${more} (${agents.join(", ")}). pine can't read the SKILL.md ${list.length === 1 ? "file" : "files"}. ${agents.length === 1 && list[0].agent ? "The agent is" : "Agents are"} told with your next message.`,
			type: "warning",
			timeout: 0,
		});
	}

	/** The toast that says the main agent has no model that answers: its id while shown, `closed` once the owner closed it. */
	private noModel: { id?: string; closed?: boolean; text?: { title: string; description: string } } = {};

	/**
	 * Say once, in a toast that stays (the stock Toaster, no timeout), that the main agent has no model
	 * that answers, with the way to the setup conversation. Shown from `main`'s welcome card; gone when
	 * a model answers, and not shown again for this page once the owner closed it. Kept back while
	 * "Onboarding" is in front, which it points to and would only cover (`placeNoModelNotice`).
	 */
	noModelNotice(text: { title: string; description: string }): void {
		if (this.hasModel || this.noModel.closed) return;
		this.noModel.text = text;
		if (this.noModel.id || (this.active && this.isSetup(this.active))) return;
		const shown = this.noModel;
		const main = this.agents.find((a) => a.main);
		const useDefault = Boolean(main?.ownModel && this.agents.some((a) => !a.modelProblem));
		const actionProps = this.shouldAutoOpenSetup
			? { children: "Set up a model…", onClick: () => void this.openSetup() }
			: useDefault && main
				? { children: "Use default model", onClick: () => void this.useDefaultModel(main.id) }
				: { children: "Model settings…", onClick: () => this.openSettings("models") };
		shown.id = toast.add({
			...text,
			type: "warning",
			timeout: 0,
			actionProps,
			onClose: () => {
				// Closed by the owner, not because a model answers.
				if (shown.id) shown.closed = true;
				shown.id = undefined;
			},
		});
	}

	/** The toast goes away when "Onboarding" comes to the front, not as closed by the owner, and comes back on any other tab. */
	private placeNoModelNotice(tab: Tab): void {
		if (!this.isSetup(tab)) {
			if (this.noModel.text) this.noModelNotice(this.noModel.text);
			return;
		}
		const id = this.noModel.id;
		if (!id) return;
		this.noModel.id = undefined;
		toast.close(id);
	}

	private endNoModelNotice(): void {
		const id = this.noModel.id;
		this.noModel = {};
		if (id) toast.close(id);
	}

	/** Whether the main agent has a model that answers, as the daemon says it (`modelProblem`). */
	get hasModel(): boolean {
		const main = this.agents.find((a) => a.main);
		return !main || !main.modelProblem;
	}

	/**
	 * Whether Onboarding should open by itself when the main agent cannot answer: only while this
	 * pine is still in initial setup (no agent has a working model, and the owner has not already
	 * moved past onboarding).
	 */
	get shouldAutoOpenSetup(): boolean {
		if (this.hasModel) return false;
		if (this.agents.some((a) => !a.modelProblem)) return false;
		if (this.agents.some((a) => a.onboarded)) return false;
		return true;
	}

	/** Reset an agent's broken per-agent model override back to the default model. */
	async useDefaultModel(agentId: string): Promise<boolean> {
		if (!(await this.attempt(() => api.updateAgent(agentId, { model: "default" })))) return false;
		await this.refreshAgents();
		this.flash(`${agentId} now uses the default model.`, "good", 4000);
		return true;
	}

	/**
	 * Where a model notice sends the owner: Onboarding while this pine is still in initial setup,
	 * else the agent's settings when only its own override broke, else Settings › Models.
	 */
	openModelSetup(agentId?: string): void {
		if (this.shouldAutoOpenSetup) return void this.openSetup();
		const info = agentId ? this.agent(agentId) : undefined;
		if (info?.ownModel && this.agents.some((a) => !a.modelProblem)) {
			this.openSettings("agents", info.id);
			return;
		}
		this.openSettings("models");
	}

	/** Where there is no model to choose from yet: the way to Settings › Models, in place of an empty list. */
	async connectModel(): Promise<void> {
		const go = await this.pick({ title: "Connect a model first", items: [{ value: "models", label: "Settings › Models", about: "Sign in to a subscription, install an agent CLI, or add your own model server." }] });
		if (go) this.openSettings("models");
	}

	/** Open Settings › Models focused on one provider (to sign in or unhide it). */
	openProviderSettings(provider: string): void {
		this.settingsFind = { tab: "providers", filter: provider, find: `[data-provider="${provider}"]` };
		this.openSettings("models");
	}

	/**
	 * Choose the model of every agent that has none of its own (`defaults.model`), from `among` or
	 * from all that can be used now. Offered where a model was just made available, and where an
	 * agent's model cannot answer. Gives the model picked (the one there was, too), nothing when the
	 * picker was closed or the change failed.
	 */
	async chooseDefaultModel(among?: string[]): Promise<string | undefined> {
		const title = "Default model for agents without one of their own";
		// Settings that cannot be read only leave the picker without the current value.
		const loaded = await this.loadPick(title, async () => {
			const [models, settings] = await Promise.all([among?.length ? among : api.models(), api.settings().catch(() => [] as Awaited<ReturnType<typeof api.settings>>)]);
			return { models, settings };
		});
		if (!loaded) return;
		const { models } = loaded;
		const now = loaded.settings.find((x) => x.key === "defaults.model")?.now;
		const current = now && now !== "none" ? now : undefined;
		if (!models.length && !current) {
			await this.connectModel();
			return;
		}
		const items = [
			...(!among?.length && current && !models.includes(current) ? [{ value: current, label: current, model: current, about: "hidden or unavailable" }] : []),
			...models.map((m) => ({ value: m, label: m, model: m })),
		];
		const model = await this.pick({ title, items, current, placeholder: "Search models" });
		if (!model) return;
		if (model === current && this.hasModel) return model;
		return (await this.setDefaultModel(model)) ? model : undefined;
	}

	/** Set the model of every agent that has none of its own (`defaults.model`): true when the daemon took it. */
	async setDefaultModel(model: string): Promise<boolean> {
		if (!(await this.attempt(() => api.setSetting("defaults.model", model)))) return false;
		await this.refreshAgents();
		// If the main agent still cannot answer because it has its own broken model override, clear
		// that override so main uses the default model just chosen and Onboarding can advance.
		const main = this.agents.find((a) => a.main);
		if (main?.modelProblem && main.model !== model) {
			if (!(await this.attempt(() => api.updateAgent(main.id, { model: "default" })))) return false;
			await this.refreshAgents();
		}
		this.flash(`Your agents now run on ${model}. Agents with their own model keep it.`, "good", 6000);
		return true;
	}

	/** Open or close the form that publishes an event as the owner. */
	setPublishing(open: boolean): void {
		this.publishing = open;
		this.touch();
	}

	/** An event published as the owner: true when the daemon took it. */
	async publish(topic: string, payload: unknown): Promise<boolean> {
		const done = await this.attempt(() => api.emit(topic, payload));
		if (done) this.flash(`Published event #${done.id} on ${topic}.`);
		return Boolean(done);
	}

	/**
	 * Open a picker at once, drawing skeleton lines, while `load` asks for what it will list. Undefined
	 * when the owner closed it meanwhile or the load failed (said in a flash); the caller then `pick`s
	 * with the data, which takes the same dialog's place.
	 */
	async loadPick<T>(title: string, load: () => Promise<T>): Promise<T | undefined> {
		let closed = false;
		const mine: Picker = { title, items: [], loading: true, done: () => ((closed = true), this.picker === mine && ((this.picker = undefined), this.touch())) };
		this.picker = mine;
		this.touch();
		const data = await this.attempt(load);
		if (closed) return undefined;
		// The skeleton stays until the caller's `pick` takes its place in the same turn, so the dialog goes
		// from loading to its items in one change; a caller that picks nothing has it closed right after.
		if (data === undefined) mine.done(undefined);
		else
			setTimeout(() => {
				if (this.picker === mine) mine.done(undefined);
			});
		return data;
	}

	confirm(ask: { title: string; description: string; confirmLabel: string; confirmAction?: string }): Promise<boolean> {
		if (this.confirmAsk) this.confirmAsk.done(false);
		return new Promise((resolve) => {
			let settled = false;
			const done = (ok: boolean) => {
				if (settled) return;
				settled = true;
				if (this.confirmAsk?.done === done) this.confirmAsk = undefined;
				this.touch();
				resolve(ok);
			};
			this.confirmAsk = { ...ask, done };
			this.touch();
		});
	}

	private needsBypassForFolderError(e: unknown): boolean {
		if (e instanceof ApiError && e.data?.needsBypass === true) return true;
		const msg = errText(e);
		return (
			msg.includes("pine's own folder") ||
			msg.includes("pine's own code") ||
			msg.includes("is the workspace of the agent ")
		);
	}

	private askBypassForFolder(agent: string, folder: string, reason: string): Promise<boolean> {
		return this.confirm({
			title: "Switch to bypass mode?",
			description: `${tilde(folder)} needs bypass mode: ${reason}. In bypass mode, ${agent} works in this conversation without a sandbox or approval prompts until pine restarts.`,
			confirmLabel: "Switch to bypass",
			confirmAction: "switch-bypass",
		});
	}

	pick(p: Omit<Picker, "done">): Promise<string | undefined> {
		return new Promise((resolve) => {
			const replaced = this.picker;
			const mine: Picker = {
				...p,
				done: (value) => {
					if (this.picker === mine) ((this.picker = undefined), this.touch());
					resolve(value);
				},
			};
			this.picker = mine;
			this.touch();
			// The picker it takes the place of is answered: nothing was chosen there.
			replaced?.done(undefined);
		});
	}

	agent(id: string): AgentInfo | undefined {
		return this.agents.find((a) => a.id === id);
	}

	isTainted(t: Tab): boolean {
		return this.taints.has(`${t.agent}:${t.session}`);
	}

	/** The mode a conversation works in: its own override, or its agent's default. */
	modeOf(t: Tab): string {
		return t.mode ?? this.sidebarAgent(t.agent)?.mode ?? "auto";
	}

	/** The reasoning level a conversation uses: its own override, or its agent's default. */
	thinkingOf(t: Tab): string {
		return t.reasoning ?? this.sidebarAgent(t.agent)?.thinking ?? "medium";
	}

	/** The model a conversation runs on: its own override, or its agent's default. */
	modelOf(t: Tab): string | undefined {
		return t.model ?? this.sidebarAgent(t.agent)?.model;
	}

	/** Why a conversation's model cannot answer, if so. */
	modelProblemOf(t: Tab): string | undefined {
		return t.model ? t.modelProblem : this.sidebarAgent(t.agent)?.modelProblem;
	}

	bypassPaused(_t: Tab): boolean {
		return false;
	}

	private seen(tab: Tab): void {
		if (tab.kind === "chat" && this.ended.delete(`${tab.agent}:${tab.session}`)) this.touch();
		if (tab.unread) {
			tab.unread = false;
			this.touch();
			this.badge();
		}
	}

	/** How many conversations want the owner (open waiting tabs + background waiting items): shown on the app's icon. */
	private badge(): void {
		const waitingTabs = this.tabs.filter((t) => this.waits(t));
		const covered = new Set(waitingTabs.filter((t) => t.kind === "chat").map((t) => `${t.agent}:${t.session}`));
		const coveredApprovals = new Set<string>();
		for (const t of waitingTabs) for (const id of t.approvals.keys()) coveredApprovals.add(id);
		const bgKeys = new Set<string>();
		for (const { req } of this.allApprovals.values()) {
			if (coveredApprovals.has(req.id)) continue;
			const who = req.of ?? req.agent;
			const sess = req.session?.replace(/~u$/, "");
			const key = sess ? `${who}:${sess}` : `a:${req.id}`;
			if (!covered.has(key)) bgKeys.add(key);
		}
		for (const q of this.allQuestions.values()) {
			const key = `${q.agent}:${q.session.replace(/~u$/, "")}`;
			if (!covered.has(key)) bgKeys.add(key);
		}
		const n = waitingTabs.length + bgKeys.size;
		if (n === this.badged) return;
		this.badged = n;
		void bridge.badge(n);
	}

	/** Conversation title for a notification's secondary line, omitted for unnamed main/new conversations. */
	private notificationContext(tab: Tab): string | undefined {
		if (tab.kind !== "chat" || !this.hasTitle(tab.agent, tab.session)) return undefined;
		const title = this.titleOf(tab.agent, tab.session);
		if (!title || title === "main" || title === "new conversation") return undefined;
		return short(oneLine(title), 48);
	}

	/**
	 * Call for the owner while they are away from the app. The main process also suppresses any
	 * notification while another Pine window is focused. Suppressed for agents with notifications off.
	 */
	private attention(title: string, body: string, tab: Tab, options?: NotifyOptions, agent?: string): void {
		if (this.focused) return;
		const who = agent ?? (tab.kind === "chat" || tab.kind === "task" ? tab.agent : undefined);
		if (who && this.agent(who)?.notify === false) return;
		void bridge.notify(title, body, tab.key, { groupId: tab.key, ...options });
	}

	// ---- tabs --------------------------------------------------------------------------------------

	activate(tab: Tab | undefined, options?: { reveal?: boolean; skipLiveFetch?: boolean }): void {
		if (!tab) return;
		if (tab !== this.active) this.designFullscreen = false;
		this.active = tab;
		const seen = this.recentTabs.indexOf(tab);
		if (seen >= 0) this.recentTabs.splice(seen, 1);
		this.recentTabs.push(tab);
		const nav = this.navEntryOf(tab);
		if (nav) this.recordNav(nav);
		tab.unread = false;
		// The side bar follows the tab in front, unless the side bar itself brought it there (its row is where the owner is)
		// or closing/removing a tab had to fall back outside the current agent scope.
		if (tab.kind === "chat" && this.opened && !this.fromSidebar && options?.reveal !== false) this.revealConversation(tab.agent, tab.session, true);
		if (tab.kind === "live-share" && this.opened && !this.fromSidebar && options?.reveal !== false) {
			const shareId = tab.liveShareId ?? tab.session;
			if (this.remoteShareOf(shareId)) this.revealLiveShare(shareId, true);
		}
		if (tab.kind === "chat" || tab.kind === "peer-chat") ((this.chatLast = tab), this.ended.delete(`${tab.agent}:${tab.session}`));
		else if (tab.kind === "live-share") this.chatLast = tab;
		this.placeNoModelNotice(tab);
		this.closeAttentionToastsForTab(tab);
		this.place(tab);
		this.dock = dock.setFront(this.dock, tab.item);
		this.focus = dock.groupHolding(this.dock, tab.item)?.id ?? this.focus;
		if (tab.kind === "chat") {
			const pending = this.pendingCodeViews.get(tab.key);
			if (pending) {
				this.pendingCodeViews.delete(tab.key);
				this.setCodeView(pending);
				if (!this.shown("code")) this.open("code");
			}
		}
		this.saveTabs();
		this.touch();
		this.badge();
		const read = this.toRead.get(tab);
		if (read) {
			this.toRead.delete(tab);
			void read();
		}
		if (tab.kind === "chat" && !options?.skipLiveFetch) {
			if (tab.staleAfterReconnect) {
				tab.staleAfterReconnect = false;
				if (tab.loadFailed) {
					tab.held = [];
					void this.fill(tab);
				} else if (tab.loaded) {
					void this.catchUpTab(tab);
				}
			}
			void this.pollPrograms();
			void this.refreshBoards(tab);
			void this.refreshDesign(tab);
			if (tab.folder && !SPARING) void this.refreshSkillsFor(tab);
		}
		if (tab.kind === "peer-chat" && !options?.skipLiveFetch && !tab.busy && !tab.peerPendingSend) {
			tab.staleAfterReconnect = false;
			void this.syncPeerChat(tab);
		}
	}

	/** The conversations selected in the side bar ("agent:session"), for what is done to several at once: removed, pinned, moved, dragged. In memory. */
	selected = new Set<string>();
	/** Where a range of the selection starts: the row last selected by itself. */
	private selectedFrom?: string;

	/**
	 * Whether a conversation can be selected. Every one can: an agent's own too, which is then started over where the
	 * others are removed (an agent is never without it), and is left as it is by what cannot be done to it (pinned,
	 * moved, dragged).
	 */
	selectable(session: string): boolean {
		return !session.endsWith("~u");
	}

	/** Cached live worktree statuses for the current sidebar selection so context submenus open immediately. */
	private worktreeCache?: WorktreeCache;

	/** Adds a conversation to the selection, or takes it out (a click with ⌘, Ctrl elsewhere). */
	toggleSelected(agent: string, session: string): void {
		if (!this.selectable(session)) return;
		const key = conversationKey(agent, session);
		if (!this.selected.delete(key)) this.selected.add(key);
		this.selectedFrom = key;
		this.prefetchSelectedWorktrees();
		this.touch();
	}

	/**
	 * Selects everything from where the owner is to this row (a click with Shift), as an editor's file list does: over
	 * the rows in the order the list shows them (`order`, "agent:session"), from the row last clicked or selected by
	 * itself, else from the conversation in front, to this one. It is the selection then, in place of what was selected;
	 * the row it starts from stays, so that another click with Shift selects from there again.
	 */
	selectTo(agent: string, session: string, order: string[]): void {
		const to = conversationKey(agent, session);
		const front = this.active?.kind === "chat" ? conversationKey(this.active.agent, this.active.session) : undefined;
		const from = [this.selectedFrom, front].find((key) => key !== undefined && order.includes(key)) ?? to;
		const [first, last] = [order.indexOf(from), order.indexOf(to)].sort((x, y) => x - y);
		const range = first < 0 ? [to] : order.slice(first, last + 1);
		this.selected = new Set(range.filter((key) => this.selectable(key.slice(key.indexOf(":") + 1))));
		this.selectedFrom = from;
		this.prefetchSelectedWorktrees();
		this.touch();
	}

	/** Nothing is selected any more. With a row (the one just clicked, to open it), a range selected next starts from it. */
	clearSelection(from?: { agent: string; session: string }): void {
		const start = from ? conversationKey(from.agent, from.session) : undefined;
		if (!this.selected.size && this.selectedFrom === start) return;
		this.selected = new Set();
		this.selectedFrom = start;
		this.worktreeCache = undefined;
		this.touch();
	}

	/** Starts fetching live worktree statuses in the background while all selected conversations are worktrees. */
	prefetchSelectedWorktrees(): void {
		if (this.service.status !== "ready") return;
		const entries = this.selectedEntries();
		if (!entries.length || !entries.every((e) => Boolean(e.c.worktree))) {
			this.worktreeCache = undefined;
			return;
		}
		void this.loadSelectedWorktrees();
	}

	/**
	 * Live worktree statuses for all selected worktree conversations (reusing an in-flight or just-loaded
	 * prefetch unless `fresh` is set). Returns the loaded list, `null` if any selected conversation is
	 * not/no longer a worktree, or `undefined` if the daemon could not be reached.
	 */
	async loadSelectedWorktrees(opts?: { fresh?: boolean }): Promise<LoadedWorktree[] | null | undefined> {
		const entries = this.selectedEntries();
		if (!entries.length || !entries.every((e) => Boolean(e.c.worktree))) {
			this.worktreeCache = undefined;
			return null;
		}
		const key = entries.map((e) => conversationKey(e.agent, e.c.session)).sort().join("\0");
		const cached = this.worktreeCache;
		if (!opts?.fresh && cached && cached.key === key) {
			if (cached.pending) return cached.pending;
			if (cached.list !== undefined && Date.now() - cached.at < 2000) return cached.list;
		}
		const box: WorktreeCache = { key, at: Date.now() };
		const pending = (async (): Promise<LoadedWorktree[] | null | undefined> => {
			try {
				const loaded = await Promise.all(entries.map(async (e) => ({ agent: e.agent, session: e.c.session, w: (await api.worktree(e.agent, e.c.session)).worktree })));
				const missing = loaded.filter((x) => !x.w);
				if (missing.length) {
					void Promise.all([...new Set(entries.map((e) => e.agent))].map((agent) => this.refreshConversations(agent)));
					if (this.worktreeCache === box) ((box.pending = undefined), (box.list = null), (box.at = Date.now()));
					return null;
				}
				const list = loaded.map((x) => ({ agent: x.agent, session: x.session, w: x.w! }));
				if (this.worktreeCache === box) ((box.pending = undefined), (box.list = list), (box.at = Date.now()));
				return list;
			} catch {
				if (this.worktreeCache === box) this.worktreeCache = undefined;
				return undefined;
			}
		})();
		box.pending = pending;
		this.worktreeCache = box;
		return pending;
	}

	/** The selected conversations there still are, with whose they are; one that is gone meanwhile is forgotten. */
	selectedEntries(): Entry[] {
		const found: Entry[] = [];
		if (!this.selected.size) return found;
		const memo = this.sideState();
		const agents = new Set(this.agents.map((a) => a.id));
		for (const key of this.selected) {
			const at = key.indexOf(":");
			const agent = key.slice(0, at);
			const rows = agents.has(agent) ? memo.rows?.get(agent) ?? this.agentRows(agent, memo) : undefined;
			const c = rows?.get(key.slice(at + 1));
			if (c) found.push({ agent, c });
			else this.selected.delete(key);
		}
		return found;
	}

	/**
	 * What a drag of a row takes along: the selection when the row is part of it, else the row alone. Only what can be
	 * moved: not one of an outside run, and not a branch that stands under its original (it goes where that goes).
	 */
	dragged(agent: string, session: string): Array<{ agent: string; session: string; pinned: boolean; zone?: string; archived: boolean }> {
		const memo = this.sideState();
		const c = this.agentRows(agent, memo).get(session);
		const entries = this.selected.has(conversationKey(agent, session)) ? this.selectedEntries() : c ? [{ agent, c }] : [];
		const under = (e: Entry) => Boolean(e.c.branch && e.c.branch.from !== e.c.session && this.agentRows(e.agent, memo).has(e.c.branch.from));
		return entries
			.filter((e) => !e.c.session.endsWith("~u") && (e.c.session === session || !under(e)))
			.map((e) => ({ agent: e.agent, session: e.c.session, pinned: e.c.pinned, zone: this.zoneOf(e.agent, e.c.session, memo), archived: this.isArchived(e.agent, e.c.session) }));
	}

	/**
	 * What a drag of a folder takes along: every movable conversation in `entries` (excluding `~u` / stricter-mode
	 * threads, but keeping branches so none are left behind when pinning, zoning, or archiving the folder).
	 */
	draggedEntries(entries: readonly Entry[]): Array<{ agent: string; session: string; pinned: boolean; zone?: string; archived: boolean }> {
		const memo = this.sideState();
		return entries
			.filter((e) => !e.c.session.includes("~"))
			.map((e) => ({ agent: e.agent, session: e.c.session, pinned: e.c.pinned, zone: this.zoneOf(e.agent, e.c.session, memo), archived: this.isArchived(e.agent, e.c.session) }));
	}

	/** Removes the selected conversations for good, after one yes for all of them. */
	async removeSelected(): Promise<void> {
		const entries = this.selectedEntries();
		if (!entries.length) return;
		if (entries.length === 1) {
			const [{ agent, c }] = entries;
			const sure = await this.pick({ title: `Remove the conversation ${this.titleOf(agent, c.session)} with ${agent}?`, items: [{ value: "yes", label: "Remove permanently", about: "This deletes the messages, the permissions you gave the agent here, the conversation's subscriptions, and anything set up only for this conversation.", tone: "bad" }, { value: "no", label: "Cancel" }] });
			if (sure !== "yes") return;
		} else {
			const names = entries.map((e) => this.titleOf(e.agent, e.c.session));
			const sure = await this.pick({ title: `Remove ${plural(entries.length, "conversation")} permanently?`, items: [{ value: "yes", label: `Remove ${plural(entries.length, "conversation")} permanently`, about: `${names.slice(0, 8).join(", ")}${names.length > 8 ? ` and ${names.length - 8} more` : ""}: the messages, the permissions you gave the agents there, and anything set up only for these conversations are deleted. This cannot be undone.`, tone: "bad" }, { value: "no", label: "Cancel" }] });
			if (sure !== "yes") return;
		}
		let gone = 0;
		const localAgents = new Set<string>();
		let touchedPeers = false;
		for (const { agent, c } of entries) {
			if (this.isPeerTarget(agent)) {
				const at = agent.indexOf("@");
				await api.peersDeleteChat(agent.slice(at + 1), agent.slice(0, at), c.session).catch(() => {});
				const open = this.tabs.find((t) => t.kind === "peer-chat" && t.agent === agent && t.session === c.session);
				if (open) this.closeTab(open);
				this.pins.delete(`${agent}:${c.session}`);
				touchedPeers = true;
				gone++;
				continue;
			}
			const unmark = this.markRemove(agent, c.session);
			if (!(await this.attempt(() => api.removeSession(agent, c.session)))) {
				unmark();
				continue;
			}
			this.dropTabs(agent, c.session);
			localAgents.add(agent);
			gone++;
		}
		this.clearSelection();
		if (gone) this.flash(`Removed ${plural(gone, "conversation")}.`, "muted", 4000);
		for (const agent of localAgents) void this.refreshConversations(agent);
		if (touchedPeers) {
			void this.refreshPeers();
			void this.refreshZones();
		}
	}

	/**
	 * Hands conversations to another agent (a drop on that agent, Move to Agent in a menu), after one yes for all of
	 * them: the other agent will read everything that was said, and what was the first agent's does not go along. One
	 * that is with that agent already stays. A tab that showed one goes on with it under the other agent.
	 */
	async moveToAgent(items: Array<{ agent: string; session: string }>, to: string): Promise<void> {
		const moving = items.filter((i) => i.agent !== to && !i.session.endsWith("~u"));
		if (!moving.length || !this.agent(to)) return;
		const from = [...new Set(moving.map((i) => i.agent))];
		const what = moving.length === 1 ? `the conversation ${this.titleOf(moving[0].agent, moving[0].session)}` : `${moving.length} conversations`;
		// What it means is in the question itself: a line of the list has room for a few words only.
		const sure = await this.pick({
			title: `Move ${what} to ${to}? ${to} will read all that was said there.`,
			items: [
				{ value: "yes", label: `Move to ${to}`, about: `What you allowed ${from.join(" and ")} there, and what was set up only for it, stays behind` },
				{ value: "no", label: "Cancel" },
			],
		});
		if (sure !== "yes") return;
		const front = this.active;
		const arrived: string[] = [];
		for (const { agent, session } of moving) {
			const shown = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
			const unmark = this.markRemove(agent, session);
			const done = await this.attempt(() => api.moveSession(agent, session, to));
			if (!done) {
				unmark();
				continue;
			}
			arrived.push(done.session);
			// It is called what it was called, before what was said in it is read again.
			const title = this.titles.get(`${agent}:${session}`);
			if (title) this.titles.set(`${to}:${done.session}`, title);
			if (this.titledTabs.has(`${agent}:${session}`)) this.titledTabs.add(`${to}:${done.session}`);
			this.dropTabs(agent, session);
			// The tab that showed it shows it again, under the agent it is with now.
			if (shown) await this.openTab(to, done.session, shown === front, true, shown.folder ? { folder: shown.folder, repo: shown.repo } : undefined);
		}
		this.clearSelection();
		if (arrived.length) this.flash(`Moved ${plural(arrived.length, "conversation")} to ${to}.`, "muted", 4000);
		for (const agent of new Set([...from, to])) await this.refreshConversations(agent);
		if (arrived.length) await this.refreshZones();
		// What was said is the other agent's now: read again, so that each is called by how it began there too.
		if (arrived.length) await this.refreshSaid(true);
	}

	/** Pins the selected conversations, or unpins them when every one is pinned. */
	async pinSelected(): Promise<void> {
		const entries = this.selectedEntries();
		if (!entries.length) return;
		await this.pinMany(entries.map((e) => ({ agent: e.agent, session: e.c.session })), !entries.every((e) => e.c.pinned));
		this.clearSelection();
	}

	/** Pins or unpins several conversations (the selection; what was dropped on Pinned). */
	async pinMany(items: Array<{ agent: string; session: string }>, pinned: boolean): Promise<void> {
		let unzoned = false;
		const keys = new Set<string>();
		for (const { agent, session } of items) {
			if (!(await this.attempt(() => api.pinSession(agent, session, pinned)))) continue;
			const key = `${agent}:${session}`;
			keys.add(key);
			if (pinned) this.pins.add(key);
			else this.pins.delete(key);
		}
		if (pinned && keys.size && (this.zones.some((z) => z.members.some((m) => keys.has(m))) || [...keys].some((k) => this.archived.has(k)))) {
			this.zones = this.zones.map((z) => ({ ...z, members: z.members.filter((m) => !keys.has(m)) }));
			for (const k of keys) this.archived.delete(k);
			this.archived = new Map(this.archived);
			unzoned = true;
		}
		this.touch();
		if (unzoned) void this.refreshZones();
		for (const agent of new Set(items.map((i) => i.agent))) void this.refreshConversations(agent);
	}

	/** Creates a custom zone (auto-named `Zone N` when `name` is omitted) and optionally moves conversations into it. */
	async createZoneWith(items: Array<{ agent: string; session: string }> = [], name?: string): Promise<Zone | undefined> {
		const res = await this.attempt(() => api.addZone({ ...(name?.trim() ? { name: name.trim() } : {}), onlyHere: this.onlyShowInZones, ...(items.length ? { items } : {}) }));
		if (!res) return undefined;
		this.zones = res.zones;
		if (res.order) this.zoneOrderRaw = res.order;
		if (res.archived) this.archived = new Map(Object.entries(res.archived));
		for (const { agent, session } of items) this.pins.delete(`${agent}:${session}`);
		this.touch();
		for (const agent of new Set(items.map((i) => i.agent))) void this.refreshConversations(agent);
		return res.zone;
	}

	/** Moves one or more conversations into a custom zone, or with `null` out of any custom zone. */
	async moveManyToZone(items: Array<{ agent: string; session: string }>, zoneId: string | null): Promise<void> {
		if (!items.length) return;
		const res = await this.attempt(() => api.setZone(items, zoneId));
		if (!res) return;
		this.zones = res.zones;
		if (res.archived) this.archived = new Map(Object.entries(res.archived));
		if (zoneId !== null) {
			for (const { agent, session } of items) this.pins.delete(`${agent}:${session}`);
		}
		this.touch();
		for (const agent of new Set(items.map((i) => i.agent))) void this.refreshConversations(agent);
	}

	/** Moves one or more conversations into the built-in Archive zone, or out of it when `archived` is false. */
	async archiveMany(items: Array<{ agent: string; session: string }>, archived: boolean): Promise<void> {
		if (!items.length) return;
		const res = await this.attempt(() => api.archiveSessions(items, archived));
		if (!res) return;
		this.zones = res.zones;
		this.archived = new Map(Object.entries(res.archived));
		if (archived) {
			for (const { agent, session } of items) this.pins.delete(`${agent}:${session}`);
		}
		this.touch();
		for (const agent of new Set(items.map((i) => i.agent))) void this.refreshConversations(agent);
	}

	/** Permanently deletes all conversations currently in the Archive zone after owner confirmation. */
	async emptyArchive(): Promise<void> {
		const entries = this.allEntries().filter((e) => this.archived.has(`${e.agent}:${e.c.session}`));
		if (!entries.length) return;
		const sure = await this.pick({
			title: `Empty Archive (${plural(entries.length, "conversation")})?`,
			items: [
				{ value: "yes", label: `Remove ${plural(entries.length, "conversation")} permanently`, about: "This deletes the archived messages, permissions, subscriptions, and conversation-scoped setup. This cannot be undone.", tone: "bad" },
				{ value: "no", label: "Cancel" },
			],
		});
		if (sure !== "yes") return;
		let gone = 0;
		const localAgents = new Set<string>();
		let touchedPeers = false;
		this.emptyingArchive++;
		try {
			for (const { agent, c } of entries) {
				if (this.isPeerTarget(agent)) {
					const at = agent.indexOf("@");
					await api.peersDeleteChat(agent.slice(at + 1), agent.slice(0, at), c.session).catch(() => {});
					const open = this.tabs.find((t) => t.kind === "peer-chat" && t.agent === agent && t.session === c.session);
					if (open) this.closeTab(open);
					this.archived.delete(`${agent}:${c.session}`);
					touchedPeers = true;
					gone++;
					continue;
				}
				const unmark = this.markRemove(agent, c.session);
				if (!(await this.attempt(() => api.removeSession(agent, c.session)))) {
					unmark();
					continue;
				}
				this.archived.delete(`${agent}:${c.session}`);
				this.dropTabs(agent, c.session);
				localAgents.add(agent);
				gone++;
			}
		} finally {
			this.emptyingArchive--;
		}
		this.archived = new Map(this.archived);
		this.touch();
		await Promise.all([
			...[...localAgents].map((agent) => this.refreshConversations(agent)),
			...(touchedPeers ? [this.refreshPeers()] : []),
			this.refreshZones(),
		]);
		if (gone) this.flash(`Removed ${plural(gone, "archived conversation")}.`);
	}

	async renameZone(id: string, to: string): Promise<boolean> {
		const res = await this.attempt(() => api.renameZone(id, to));
		if (!res) return false;
		this.zones = res.zones;
		this.touch();
		return true;
	}

	async setZoneIcon(id: string, icon: string | undefined): Promise<void> {
		const res = await this.attempt(() => api.setZoneIcon(id, icon ?? null));
		if (!res) return;
		this.zones = res.zones;
		this.touch();
	}

	async setZoneOnlyHere(id: string, onlyHere: boolean): Promise<void> {
		const res = await this.attempt(() => api.setZoneOnlyHere(id, onlyHere));
		if (!res) return;
		this.zones = res.zones;
		this.touch();
	}

	/** Unified order of the built-in Pinned and Archive wells and all custom zone ids. */
	zoneOrder(): string[] {
		const customIds = new Set(this.zones.map((z) => z.id));
		const valid = new Set<string>(["pinned", "archive", ...customIds]);
		if (this.zoneOrderRaw.length) {
			const seen = new Set<string>();
			const out: string[] = [];
			for (const id of this.zoneOrderRaw) {
				if (valid.has(id) && !seen.has(id)) {
					seen.add(id);
					out.push(id);
				}
			}
			if (!seen.has("pinned")) out.unshift("pinned");
			for (const z of this.zones) if (!seen.has(z.id)) out.push(z.id);
			if (!seen.has("archive")) out.push("archive");
			return out;
		}
		const ids = this.zones.map((z) => z.id);
		const at = Math.max(0, Math.min(ids.length, this.pinnedAt));
		ids.splice(at, 0, "pinned");
		ids.push("archive");
		return ids;
	}

	async moveZone(id: string, to: number): Promise<void> {
		const curOrder = this.zoneOrder();
		const from = curOrder.indexOf(id);
		const dest = Math.max(0, Math.min(curOrder.length - 1, Math.floor(to)));
		if (from < 0 || from === dest) return;
		// Optimistic reorder so pointer-drag drop settles immediately without snapping back.
		const nextOrder = [...curOrder];
		const [moved] = nextOrder.splice(from, 1);
		nextOrder.splice(dest, 0, moved);
		const byId = new Map(this.zones.map((z) => [z.id, z]));
		this.zoneOrderRaw = nextOrder;
		this.zones = nextOrder.filter((k) => k !== "pinned" && k !== "archive").map((k) => byId.get(k)!);
		this.pinnedAt = Math.max(0, nextOrder.filter((k) => k !== "archive").indexOf("pinned"));
		this.touch();
		const res = await this.attempt(() => api.moveZone(id, dest));
		if (!res) {
			void this.refreshZones();
			return;
		}
		this.zones = res.zones;
		this.pinnedAt = res.pinnedAt;
		if (res.order) this.zoneOrderRaw = res.order;
		this.touch();
	}

	/** Removes a custom zone container; conversations inside it stay untouched. */
	async removeZone(id: string): Promise<void> {
		const res = await this.attempt(() => api.removeZone(id));
		if (!res) return;
		this.zones = res.zones;
		this.pinnedAt = res.pinnedAt;
		if (res.order) this.zoneOrderRaw = res.order;
		const colorKey = zoneSectionKey(id);
		const foldKey = sectionFold("all", `zone:${id}`);
		let sidebarDirty = false;
		if (this.sectionColors.delete(colorKey)) sidebarDirty = true;
		if (this.folded.delete(foldKey)) sidebarDirty = true;
		if (this.zoneViews.delete(id)) sidebarDirty = true;
		if (sidebarDirty) this.keepSidebar();
		this.touch();
	}

	/** While a row of the side bar opens its conversation: the list is not moved under the owner's hand. */
	private fromSidebar = false;
	/** Active `emptyArchive()` runs: closing one archived tab must not unfold a collapsed Archive to reveal another. */
	private emptyingArchive = 0;

	/** The conversation or live shared room the side bar was last asked to show (`revealConversation` / `revealLiveShare`), counted so that the same one asked for again is shown again. The list scrolls to it where no row of it is in sight. */
	revealed?: { agent: string; session: string; n: number } | { liveShareId: string; n: number };

	/** A row of the side bar opens its conversation as a preview tab (replacing the group's last preview tab), without moving the side bar. */
	async openFromSidebar(agent: string, session: string, preview = true): Promise<void> {
		const q = this.searchQuery.trim();
		const lower = q.toLowerCase();
		const found = Boolean(q && this.matchesConversationContent(agent, session, lower));
		const jump = this.remoteSearch?.q === lower ? (this.remoteSearch.matches.get(conversationKey(agent, session)) ?? q) : q;
		if (found) this.pendingFind = { key: `${agent}:${session}`, query: jump };
		this.fromSidebar = true;
		try {
			await this.openTab(agent, session, true, true, undefined, false, preview);
			if (found) this.ask_("find");
		} finally {
			this.fromSidebar = false;
		}
	}

	/** Opens a conversation from the side bar and brings the side panel to its Changes view. */
	async openChangesFromSidebar(agent: string, session: string): Promise<void> {
		await this.openFromSidebar(agent, session, false);
		if (this.active?.kind === "chat" && this.active.agent === agent && this.active.session === session) {
			this.setCodeView(this.lastChangesRange);
			this.open("code");
		}
	}

	/**
	 * Shows a conversation in the side bar's list: its agent is shown (in place of the one agent shown, or beside the
	 * several), and whatever holds its row in the grouping is unfolded (its agent's line and its group, its folder and
	 * its worktree, its day). The filters stay as they are: they are the owner's narrowing, and the menu's button says
	 * that one is on. The list then scrolls to the row, if none of it is in sight (`revealed`).
	 */
	revealConversation(agent: string, session: string, silent = false): void {
		if (this.emptyingArchive > 0 && this.isArchived(agent, session)) return;
		if (this.scope.length && !this.scope.includes(agent)) {
			this.activeViewOverride = undefined;
			this.scope = this.scope.length === 1 ? [agent] : [...this.scope, agent];
			this.keepSideView();
		}
		const c = this.agentRows(agent).get(session);
		const sole = Boolean(this.soleAgent());
		const now = Date.now();
		let changed = false;
		const unfoldFor = (levels: readonly GroupBy[], prefix?: string) => {
			for (const key of revealSectionKeys(levels, agent, c, sole, now)) {
				const full = prefix ? `${prefix}/${key}` : key;
				const foldKey = sectionFold("all", full);
				if (isEphemeralSection(key)) {
					if (!this.folded.has(foldKey)) {
						this.folded.add(foldKey);
						changed = true;
					}
				} else if (this.folded.delete(foldKey)) {
					changed = true;
				}
			}
		};
		const openTab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
		const draftZone = openTab?.draftSetup?.zone;
		const zoneId = this.zoneOf(agent, session);
		const zone = zoneId ? this.zones.find((z) => z.id === zoneId) : undefined;
		if (this.folderFilter) {
			unfoldFor(this.groupBys("all"));
		} else if (this.isArchived(agent, session)) {
			if (this.folded.delete(sectionFold("all", "archive"))) changed = true;
			unfoldFor(this.zoneGroupBys("archive"), "archive");
		} else if ((this.zoneOnlyHere("pinned") || draftZone === "pinned") && c && isPinned(c)) {
			if (this.folded.delete(sectionFold("all", "pinned"))) changed = true;
			unfoldFor(this.zoneGroupBys("pinned"), "pinned");
		} else if (zone && (this.zoneOnlyHere(zone.id) || draftZone === zone.id)) {
			const zKey = `zone:${zone.id}`;
			if (this.folded.delete(sectionFold("all", zKey))) changed = true;
			unfoldFor(this.zoneGroupBys(zone.id), zKey);
		} else {
			unfoldFor(this.groupBys("all"));
		}
		if (changed) {
			this.keepSidebar();
		}
		this.revealed = { agent, session, n: (this.revealed?.n ?? 0) + 1 };
		if (!silent) this.touch();
	}

	/** Shows a live shared room in the side bar's `Live · Shared with you` section and scrolls it into view. */
	revealLiveShare(id: string, silent = false): void {
		if (this.lens !== "all") {
			this.activeViewOverride = undefined;
			this.lens = "all";
			this.selected = new Set();
			this.keepSidebar();
		}
		if (this.searchOpen || this.searchQuery) {
			this.searchOpen = false;
			if (this.searchQuery) {
				this.searchQuery = "";
				if (this.selected.size) this.selected = new Set();
			}
		}
		this.revealed = { liveShareId: id, n: (this.revealed?.n ?? 0) + 1 };
		if (!silent) this.touch();
	}

	/** The last save of the tabs, so that what needs the daemon to know a tab (a group for a new conversation) can wait for it. */
	private tabsSaved: Promise<unknown> = Promise.resolve();

	/** Restores `codeDock` from a persisted snapshot and aligns its focus with `codeView`. */
	private applyCodeDock(raw: unknown): void {
		const tab = codeTabOf(this.codeView);
		const restored = restoreCodeDock(raw, tab);
		this.codeDock = focusCodeTab(restored, tab);
		this.codeFocus = dock.groupHolding(this.codeDock, tab)?.id ?? dock.groupsOf(this.codeDock)[0]?.id;
	}

	/** Maps a top-level Code pane tab back to its remembered `CodeView` (Changes range or Files sub-view). */
	codeViewForTab(tab: CodeTabName): CodeView {
		if (tab === "changes") return this.lastChangesRange;
		if (tab === "files") return this.filesView;
		return tab;
	}

	/** Whether a Code pane tool tab is currently drawn (in front of any split group, or active in sheet mode). */
	isCodeTabVisible(tab: CodeTabName): boolean {
		if (!this.shown("code")) return false;
		if (this.sheets) return codeTabOf(this.codeView) === tab;
		return visibleCodeTabs(this.codeDock).includes(tab) || codeTabOf(this.codeView) === tab;
	}

	/** Sets the active view of the side panel and persists it with the window layout. */
	setCodeView(view: CodeView): void {
		if (view !== "design" && view !== "canvas" && this.designFullscreen) this.designFullscreen = false;
		const changedRange = isChangesRange(view) && this.lastChangesRange !== view;
		if (isChangesRange(view)) this.lastChangesRange = view;
		const changedFiles = (view === "files" || view === "artifacts") && this.filesView !== view;
		if (view === "files" || view === "artifacts") this.filesView = view;
		const tab = codeTabOf(view);
		const nextDock = focusCodeTab(this.codeDock, tab);
		const nextFocus = dock.groupHolding(nextDock, tab)?.id ?? dock.groupsOf(nextDock)[0]?.id;
		const changedDock = nextDock !== this.codeDock || nextFocus !== this.codeFocus;
		if (this.codeView === view && !changedRange && !changedFiles && !changedDock) return;
		this.codeDock = nextDock;
		this.codeFocus = nextFocus;
		this.codeView = view;
		if (view === "running" && this.shown("code")) void this.pollPrograms();
		if (view === "design" && this.shown("code") && this.codeTab?.kind === "chat" && !this.codeTab.design.open) void this.updateDesign(this.codeTab, { open: true });
		this.saveTabs();
		this.touch();
	}

	/** Focuses a split group inside the Code pane and syncs `codeView` to its active tab. */
	focusCodeGroup(groupId: string, front?: CodeTabName): void {
		const g = dock.findGroup(this.codeDock, groupId);
		const tab = front ?? (g?.front ? codeTabOf(g.front as CodeView) : undefined);
		const nextView = tab ? this.codeViewForTab(tab) : this.codeView;
		if (this.codeFocus === groupId && this.codeView === nextView) return;
		this.codeFocus = groupId;
		if (nextView !== this.codeView) {
			if (nextView !== "design" && nextView !== "canvas" && this.designFullscreen) this.designFullscreen = false;
			this.codeView = nextView;
			this.saveTabs();
		}
		this.touch();
	}

	/** Moves `tab` into a new split on `edge` of `groupId` inside the Code pane (never duplicates). */
	splitCodeGroup(tab: CodeTabName, groupId: string, edge: dock.Edge, available?: readonly CodeTabName[]): void {
		const nextDock = splitCodeTab(this.codeDock, groupId, edge, tab, available);
		if (nextDock === this.codeDock) return;
		this.codeDock = nextDock;
		this.codeFocus = dock.groupHolding(nextDock, tab)?.id ?? this.codeFocus;
		const nextView = this.codeViewForTab(tab);
		if (nextView !== "design" && nextView !== "canvas" && this.designFullscreen) this.designFullscreen = false;
		this.codeView = nextView;
		if (tab === "running" && this.shown("code")) void this.pollPrograms();
		if (tab === "design" && this.shown("code") && this.codeTab?.kind === "chat" && !this.codeTab.design.open) void this.updateDesign(this.codeTab, { open: true });
		this.saveTabs();
		this.touch();
	}

	/** Moves `tab` into a new split along an outer edge of the Code pane. */
	splitCodeOuter(tab: CodeTabName, edge: dock.Edge): void {
		const nextDock = splitCodeDockOuter(this.codeDock, edge, tab);
		if (nextDock === this.codeDock) return;
		this.codeDock = nextDock;
		this.codeFocus = dock.groupHolding(nextDock, tab)?.id ?? this.codeFocus;
		const nextView = this.codeViewForTab(tab);
		if (nextView !== "design" && nextView !== "canvas" && this.designFullscreen) this.designFullscreen = false;
		this.codeView = nextView;
		if (tab === "running" && this.shown("code")) void this.pollPrograms();
		if (tab === "design" && this.shown("code") && this.codeTab?.kind === "chat" && !this.codeTab.design.open) void this.updateDesign(this.codeTab, { open: true });
		this.saveTabs();
		this.touch();
	}

	/** Moves `tab` into `groupId` (before `before`, or at the end) inside the Code pane. */
	putCodeTab(tab: CodeTabName, groupId: string, before?: CodeTabName): void {
		if (before === tab) return;
		const nextDock = moveCodeTab(this.codeDock, groupId, tab, before);
		this.codeDock = nextDock;
		this.codeFocus = dock.groupHolding(nextDock, tab)?.id ?? this.codeFocus;
		const nextView = this.codeViewForTab(tab);
		if (nextView !== "design" && nextView !== "canvas" && this.designFullscreen) this.designFullscreen = false;
		this.codeView = nextView;
		if (tab === "running" && this.shown("code")) void this.pollPrograms();
		if (tab === "design" && this.shown("code") && this.codeTab?.kind === "chat" && !this.codeTab.design.open) void this.updateDesign(this.codeTab, { open: true });
		this.saveTabs();
		this.touch();
	}

	/** Closes one split group inside the Code pane by merging its tabs into an adjacent group. */
	mergeCodeGroup(groupId: string): void {
		const nextDock = mergeCodeDockGroup(this.codeDock, groupId);
		if (nextDock === this.codeDock) return;
		this.codeDock = nextDock;
		const activeGroup = (this.codeFocus && dock.findGroup(nextDock, this.codeFocus)) || dock.groupsOf(nextDock)[0];
		this.codeFocus = activeGroup?.id;
		if (activeGroup?.front) {
			const nextView = this.codeViewForTab(codeTabOf(activeGroup.front as CodeView));
			if (nextView !== "design" && nextView !== "canvas" && this.designFullscreen) this.designFullscreen = false;
			this.codeView = nextView;
		}
		this.saveTabs();
		this.touch();
	}

	/** Collapses all Code pane splits back into a single group, keeping the active tool in front. */
	unsplitCode(): void {
		const front = codeTabOf(this.codeView);
		const nextDock = unsplitCodeDock(this.codeDock, front);
		this.codeDock = nextDock;
		this.codeFocus = dock.groupsOf(nextDock)[0]?.id;
		this.saveTabs();
		this.touch();
	}

	/** Resizes a split inside the Code pane. */
	resizeCodeSplit(splitId: string, visibleChildIds: readonly string[], sizes: readonly number[], done: boolean): void {
		this.codeDock = resizeCodeDock(this.codeDock, splitId, visibleChildIds, sizes);
		if (done) this.saveTabs();
		this.touch();
	}

	/** Opens the side panel directly on the Participants tab. */
	openParticipants(): void {
		if (!this.codeTab) return;
		this.setCodeView("participants");
		if (!this.shown("code")) this.open("code");
	}

	/** Opens the side panel directly on Files > Shared data. */
	openArtifacts(): void {
		if (!this.codeTab) return;
		this.setCodeView("artifacts");
		if (!this.shown("code")) this.open("code");
	}

	/** Collect all deduplicated conversation artifacts attached to turns in `tab` (most recent first). */
	artifactsOf(tab: Tab): ConversationArtifactMeta[] {
		const out: ConversationArtifactMeta[] = [];
		const seen = new Set<string>();
		if (tab.kind === "live-share" && tab.liveShareId) {
			const turns = this.liveShareSnapshotOf(tab.liveShareId)?.turns ?? [];
			for (let i = turns.length - 1; i >= 0; i--) {
				const arts = turns[i]?.artifacts;
				if (!arts?.length) continue;
				for (let j = arts.length - 1; j >= 0; j--) {
					const art = arts[j];
					if (!art?.id || seen.has(art.id)) continue;
					seen.add(art.id);
					out.push(art);
				}
			}
			return out;
		}
		for (let i = tab.items.length - 1; i >= 0; i--) {
			const it = tab.items[i];
			if (it.t !== "answer" || !it.artifacts?.length) continue;
			for (let j = it.artifacts.length - 1; j >= 0; j--) {
				const art = it.artifacts[j];
				if (!art?.id || seen.has(art.id)) continue;
				seen.add(art.id);
				out.push(art);
			}
		}
		return out;
	}

	/** Opens the side panel on the Agent tab focused on `MEMORY.md`. */
	openAgentMemory(): void {
		this.openAgentFile("MEMORY.md", "workspace");
	}

	/** Opens the full editor for an agent instruction file (Agent panel tab for workspace files, Settings › Agents for shared home files). */
	openAgentFile(file = "MEMORY.md", scope: InstructionScope = "workspace"): void {
		if (scope === "shared") {
			this.openSettings("agents");
			return;
		}
		if (!this.codeTab) return;
		const key: "instructions" | "soul" | "tooling" | "memory" =
			file === "AGENTS.md" ? "instructions" : file === "SOUL.md" ? "soul" : file === "TOOLS.md" ? "tooling" : "memory";
		this.agentFileFocus = { key, seq: (this.agentFileFocus?.seq ?? 0) + 1 };
		this.setCodeView("agent");
		if (!this.shown("code")) this.open("code");
		else this.touch();
	}

	/** Applies an owner edit, undo, or restore on an inline agent instruction-file update card. */
	async mutateMemoryUpdate(tab: Tab, item: Of<"memory">, action: "edit" | "revert" | "restore", text?: string): Promise<string | undefined> {
		try {
			const res = await api.updateMemory(tab.agent, item.task, action, text, item.update.file, item.update.scope);
			item.update = res.memoryUpdate;
			item.v++;
			tab.touch();
			this.diskTick++;
			this.touch();
			return undefined;
		} catch (e) {
			return e instanceof Error ? e.message : String(e);
		}
	}

	/** Toggles the side panel on the Participants tab. */
	toggleParticipants(): void {
		if (!this.codeTab) return;
		if (this.shown("code") && this.codeView === "participants") {
			this.close("code");
			return;
		}
		this.setCodeView("participants");
		if (!this.shown("code")) this.open("code");
	}

	/** Expands or restores the Design canvas to fill the entire window without remounting its frames. */
	setDesignFullscreen(open: boolean): void {
		if (open) {
			if (!this.codeTab || this.codeTab.kind !== "chat") return;
			const changed = !this.designFullscreen;
			this.designFullscreen = true;
			if (this.codeView !== "design") this.setCodeView("design");
			if (!this.shown("code")) this.open("code");
			else if (changed) this.touch();
			return;
		}
		if (!this.designFullscreen) return;
		this.designFullscreen = false;
		this.touch();
	}

	toggleDesignFullscreen(): void {
		this.setDesignFullscreen(!this.designFullscreen);
	}

	setCanvasFullscreen(open: boolean): void {
		if (open) {
			if (!this.codeTab) return;
			const changed = !this.designFullscreen;
			this.designFullscreen = true;
			if (this.codeView !== "canvas") this.setCodeView("canvas");
			if (!this.shown("code")) this.open("code");
			else if (changed) this.touch();
			return;
		}
		if (!this.designFullscreen) return;
		this.designFullscreen = false;
		this.touch();
	}

	/** Open file path in the Files view for a conversation key ("agent:session") or "home" for the Files tab. */
	codeFile(key: string): string | undefined {
		return this.codeFiles.get(key);
	}

	/** Sets or clears the open file path in the Files view and persists it with the window layout. */
	setCodeFile(key: string, file?: string): void {
		const prev = this.codeFiles.get(key);
		if (file) {
			if (prev === file) return;
			this.codeFiles.delete(key);
			this.codeFiles.set(key, file);
			while (this.codeFiles.size > 50) {
				const oldest = this.codeFiles.keys().next().value;
				if (oldest !== undefined) this.codeFiles.delete(oldest);
			}
		} else {
			if (prev === undefined) return;
			this.codeFiles.delete(key);
		}
		this.saveTabs();
	}

	private navEntryOf(tab: Tab): NavEntry | undefined {
		switch (tab.kind) {
			case "chat":
				return { kind: "chat", agent: tab.agent, session: tab.session };
			case "task":
				return tab.task !== undefined ? { kind: "task", task: tab.task } : undefined;
			case "settings":
				return { kind: "settings", section: this.section, agent: this.settingsAgent };
			case "events":
				return { kind: "events" };
			case "manual":
				return { kind: "manual" };
			case "files":
				return { kind: "files" };
			case "view":
				return { kind: "view" };
		}
	}

	private recordNav(entry: NavEntry): void {
		if (this.navigating) return;
		if (this.restoring) this.navHistory.reset(entry);
		else this.navHistory.push(entry);
	}

	private navEntryValid(entry: NavEntry): boolean {
		if (this.waitingForDaemon) return entry.kind === "settings";
		if (entry.kind === "view") return this.hasView;
		if (entry.kind === "chat") {
			if (this.tabs.some((t) => t.kind === "chat" && t.agent === entry.agent && t.session === entry.session)) return true;
			if (!this.agent(entry.agent)) return false;
			return entry.session === "main" || Boolean(this.convOf(entry.agent, entry.session));
		}
		if (entry.kind === "settings") return !entry.agent || Boolean(this.agent(entry.agent));
		return true;
	}

	get canGoBack(): boolean {
		return this.navHistory.canStep(-1, (e) => this.navEntryValid(e));
	}

	get canGoForward(): boolean {
		return this.navHistory.canStep(1, (e) => this.navEntryValid(e));
	}

	navList(dir: -1 | 1): NavHistoryItem[] {
		return this.navHistory.list(dir, (e) => this.navEntryValid(e));
	}

	async goBack(): Promise<void> {
		await this.navigate(-1);
	}

	async goForward(): Promise<void> {
		await this.navigate(1);
	}

	async goToNav(index: number): Promise<void> {
		if (this.navigating) return;
		const entry = this.navHistory.jumpTo(index, (e) => this.navEntryValid(e));
		await this.applyNavEntry(entry);
	}

	private async navigate(dir: -1 | 1): Promise<void> {
		if (this.navigating) return;
		const entry = this.navHistory.step(dir, (e) => this.navEntryValid(e));
		await this.applyNavEntry(entry);
	}

	private openTabForNav(entry: NavEntry): Tab | undefined {
		switch (entry.kind) {
			case "chat":
				return this.tabs.find((t) => t.kind === "chat" && t.agent === entry.agent && t.session === entry.session);
			case "task":
				return this.tabs.find((t) => t.kind === "task" && t.task === entry.task);
			case "events":
				return this.tabs.find((t) => t.kind === "events");
			case "files":
				return this.tabs.find((t) => t.kind === "files");
			case "manual":
				return this.tabs.find((t) => t.kind === "manual");
			case "settings":
				return this.tabs.find((t) => t.kind === "settings");
			case "view":
				return this.tabs.find((t) => t.kind === "view");
		}
	}

	private rewindToOpenNav(): { entry: NavEntry; tab: Tab } | undefined {
		const entry = this.navHistory.rewindTo((e) => this.navEntryValid(e) && Boolean(this.openTabForNav(e)));
		if (!entry) return undefined;
		const tab = this.openTabForNav(entry);
		return tab ? { entry, tab } : undefined;
	}

	private activateNavTab(entry: NavEntry, tab: Tab): void {
		const wasNavigating = this.navigating;
		this.navigating = true;
		try {
			if (entry.kind === "settings") {
				if (this.loadingWorkspace) this.waitingSection = entry.section ?? this.waitingSection ?? "pair";
				else if (entry.section) this.section = entry.section;
				this.settingsAgent = entry.agent;
			}
			this.activate(tab);
		} finally {
			this.navigating = wasNavigating;
		}
	}

	private async applyNavEntry(entry: NavEntry | undefined): Promise<void> {
		if (!entry) {
			this.touch();
			return;
		}
		this.navigating = true;
		try {
			switch (entry.kind) {
				case "chat": {
					const existing = this.tabs.find((t) => t.kind === "chat" && t.agent === entry.agent && t.session === entry.session);
					if (existing) this.activate(existing);
					else await this.openTab(entry.agent, entry.session, true, true, undefined, false, true);
					break;
				}
				case "task": {
					const existing = this.tabs.find((t) => t.kind === "task" && t.task === entry.task);
					if (existing) this.activate(existing);
					else await this.openTask(entry.task, true);
					break;
				}
				case "events":
					await this.openEvents();
					break;
				case "files":
					this.openFiles();
					break;
				case "manual":
					this.openManual();
					break;
				case "settings":
					this.openSettings(entry.section, entry.agent);
					break;
				case "view":
					this.openView();
					break;
			}
		} finally {
			this.navigating = false;
			this.touch();
		}
	}

	/** Sets the Settings tab's section and agent page, persisting with the window layout. */
	setSettingsPlace(section: string, agent?: string): void {
		if (this.loadingWorkspace) {
			if (this.waitingSection === section && this.settingsAgent === agent) return;
			this.waitingSection = section;
			this.settingsAgent = agent;
			this.touch();
			return;
		}
		if (this.section === section && this.settingsAgent === agent) return;
		this.section = section;
		this.settingsAgent = agent;
		if (this.active?.kind === "settings") this.recordNav({ kind: "settings", section, agent });
		this.saveTabs();
		this.touch();
	}

	/** Saved scroll position (in CSS pixels) for `key`, or 0 when none is stored. */
	scrollOf(key: string): number {
		return this.scrolls.get(key) ?? 0;
	}

	/** Updates a saved scroll position (`top <= 0` clears it) and schedules a debounced layout save. */
	setScroll(key: string, top: number): void {
		const rounded = Number.isFinite(top) && top > 0 ? Math.round(top) : 0;
		const prev = this.scrolls.get(key) ?? 0;
		if (rounded === prev) return;
		if (rounded <= 0) {
			this.scrolls.delete(key);
		} else {
			this.scrolls.delete(key);
			this.scrolls.set(key, rounded);
			while (this.scrolls.size > 100) {
				const oldest = this.scrolls.keys().next().value;
				if (oldest !== undefined) this.scrolls.delete(oldest);
			}
		}
		this.saveLayoutSoon();
	}

	private saveLayoutSoon(): void {
		if (this.restoring || !this.opened || this.service.status !== "ready") return;
		if (this.layoutSoon) clearTimeout(this.layoutSoon);
		this.layoutSoon = setTimeout(() => {
			this.layoutSoon = undefined;
			this.reportLayout();
		}, 350);
	}

	private saveTabs(): void {
		this.syncDock();
		if (this.restoring) return;
		if (this.layoutSoon) ((clearTimeout(this.layoutSoon)), (this.layoutSoon = undefined));
		this.reportLayout();
	}

	/** Reports this window's tabs and panel layout to the main process (desktop) or directly to the daemon (web/mobile/preview). */
	private reportLayout(): void {
		if (this.restoring || !this.opened || this.service.status !== "ready") return;
		const chats = this.ordered.filter((t) => t.kind === "chat" && !t.draftSetup);
		const activeIndex = Math.max(0, chats.indexOf(this.active!));
		const activeItem: ActiveTabRef | undefined = !this.active
			? undefined
			: this.active.kind === "chat"
				? this.active.draftSetup
					? undefined
					: { agent: this.active.agent, session: this.active.session }
				: isNonChatTab(this.active.kind)
					? this.active.kind
					: undefined;
		const arranged = dock.save(this.dock, (item) => this.keepItem(item));
		const settings = this.tabs.some((t) => t.kind === "settings") || this.section !== "models" || this.settingsAgent
			? { section: this.section, ...(this.settingsAgent ? { agent: this.settingsAgent } : {}) }
			: undefined;
		if (typeof bridge.windowLayout === "function") {
			const snapshot: WindowLayout = {
				...(this.service.host ? { host: this.service.host } : {}),
				tabs: chats.map((t) => ({ agent: t.agent, session: t.session })),
				active: activeIndex,
				...(activeItem ? { activeItem } : {}),
				...(this.tabs.length === 0 ? { noTab: true } : {}),
				sidebar: this.sidebar,
				...(this.favoritesRail ? { favoritesRail: true } : {}),
				code: this.hasPane("code"),
				codeView: this.codeView,
				codeDock: saveCodeDock(this.codeDock),
				changesRange: this.lastChangesRange,
				...(this.codeFiles.size ? { codeFiles: Object.fromEntries(this.codeFiles) } : {}),
				...(settings ? { settings } : {}),
				...(this.scrolls.size ? { scroll: Object.fromEntries(this.scrolls) } : {}),
				aside: false,
				view: this.tabs.some((t) => t.kind === "view"),
				dock: arranged,
				widths: { ...this.widths },
				folded: [...this.folded],
				lens: this.lens,
				...(this.lensPins.size ? { pinned: [...this.lensPins] } : {}),
				...(this.projectNames.size ? { named: Object.fromEntries(this.projectNames) } : {}),
				...(this.sectionColors.size ? { colored: Object.fromEntries(this.sectionColors) } : {}),
				...(this.pinnedOnlyHere ? { pinnedOnlyHere: true } : {}),
				...(this.onlyShowInZones ? {} : { onlyShowInZones: false }),
				...(this.showArchive ? {} : { showArchive: false }),
				...(this.showEphemeral ? {} : { showEphemeral: false }),
				...(sameSessionDetails(this.sessionDetails, DEFAULT_SESSION_DETAILS) ? {} : { sessionDetails: [...this.sessionDetails] }),
				...(this.hideRules.length ? { hideRules: this.hideRules.map((r) => ({ ...r })) } : {}),
				...(this.savedZoneViews() ? { zoneViews: this.savedZoneViews() } : {}),
				...(this.favorites !== undefined ? { favorites: this.favorites } : {}),
				...this.sideView(),
			};
			this.tabsSaved = bridge.windowLayout(snapshot).catch(() => {});
		} else {
			this.tabsSaved = api.saveTabs(chats.map((t) => ({ agent: t.agent, session: t.session })), activeIndex, this.hasPane("code")).catch(() => {});
			try {
				localStorage.setItem(DOCK_KEY, JSON.stringify(arranged));
				localStorage.setItem(CODE_DOCK_KEY, JSON.stringify(saveCodeDock(this.codeDock)));
			} catch {
				// no storage here (a private window): the arrangement is not kept
			}
		}
	}

	// ---- the layout: groups of tabs, and the panes among them ------------------------------------------

	/** The tab an item of the layout is, if it is one (not a pane, not a tab that closed). */
	tabOf(item: string | undefined): Tab | undefined {
		return item === undefined ? undefined : this.tabs.find((t) => t.item === item);
	}

	/** The window's tabs in the order they are drawn: group after group, and any the layout does not hold yet at the end. */
	get ordered(): Tab[] {
		const placed = dock.itemsOf(this.dock).map((i) => this.tabOf(i)).filter((t): t is Tab => Boolean(t));
		return [...placed, ...this.tabs.filter((t) => !placed.includes(t))];
	}

	/** The tabs of the group a tab is in, in their order: what the tab's menu, ⌃Tab and ⌘1… go through. A narrow window has one row of all. */
	siblings(tab: Tab | undefined): Tab[] {
		const holder = tab && !this.sheets ? dock.groupHolding(this.dock, tab.item) : undefined;
		return holder ? holder.items.map((i) => this.tabOf(i)).filter((t): t is Tab => Boolean(t)) : this.ordered;
	}

	/** The conversation the side panel shows: the one last in front, else one that is in front of a group, else any. */
	get codeTab(): Tab | undefined {
		if (this.chatLast && this.tabs.includes(this.chatLast)) return this.chatLast;
		const fronts = dock.groupsOf(this.dock).map((g) => this.tabOf(g.front)).filter((t) => t?.kind === "chat" || t?.kind === "peer-chat" || t?.kind === "live-share");
		return fronts[0] ?? this.tabs.find((t) => t.kind === "chat" || t.kind === "peer-chat" || t.kind === "live-share");
	}

	private hasPane(which: Beside): boolean {
		return Boolean(dock.groupHolding(this.dock, PANE[which]));
	}

	/** An item as it is kept: a conversation by its name, a non-chat tab by its kind, or a pane by its name. */
	private keepItem(item: string): DockItem | undefined {
		const pane = paneOf(item);
		if (pane) return pane;
		const tab = this.tabOf(item);
		if (!tab) return undefined;
		if (tab.kind === "chat") return tab.draftSetup ? undefined : { agent: tab.agent, session: tab.session };
		if (isNonChatTab(tab.kind)) return tab.kind;
		return undefined;
	}

	/** A kept item read back: the open tab of that conversation/kind, or the pane. */
	private readItem(raw: unknown): string | undefined {
		if (raw === "code") return PANE.code;
		if (isNonChatTab(raw)) return this.tabs.find((t) => t.kind === raw)?.item;
		if (!raw || typeof raw !== "object") return undefined;
		const { agent, session } = raw as Record<string, unknown>;
		return this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session)?.item;
	}

	/**
	 * The tabs opened at the start, arranged as they were kept. Where nothing was kept (a window of an earlier app, the
	 * first start), they are one group, and the panes that were open lie at the right of it.
	 */
	private arrange(kept: unknown, panes: { code: boolean; view: boolean }): void {
		const restored = kept === undefined ? undefined : dock.restore(kept, (x) => this.readItem(x));
		let tree: dock.Node = restored && dock.itemsOf(restored).length ? restored : dock.group(this.tabs.map((t) => t.item));
		if (tree !== restored) {
			if (panes.view && this.hasView && !this.tabs.some((t) => t.kind === "view")) {
				const tab = new Tab("view", "view", "");
				tab.loaded = true;
				this.tabs.push(tab);
				const first = dock.groupsOf(tree)[0];
				tree = first ? dock.insert(tree, first.id, tab.item) : dock.group([tab.item], tab.item);
			}
			if (panes.code) tree = dock.splitWindow(tree, "right", PANE.code, CODE_SHARE);
		}
		this.dock = tree;
		this.syncDock();
		if (this.active) this.dock = dock.setFront(this.dock, this.active.item);
		this.focus = (this.active && dock.groupHolding(this.dock, this.active.item)?.id) ?? dock.groupsOf(this.dock)[0]?.id;
	}

	/** The layout made to hold exactly the window's tabs: what closed goes, a tab it does not hold yet is placed. */
	private syncDock(): void {
		const ids = new Set(this.tabs.map((t) => t.item));
		for (const item of dock.itemsOf(this.dock)) if (!paneOf(item) && !ids.has(item)) this.dock = dock.remove(this.dock, item);
		for (const t of this.tabs) this.place(t);
		if (!this.focus || !dock.findGroup(this.dock, this.focus)) this.focus = (this.active && dock.groupHolding(this.dock, this.active.item)?.id) ?? dock.groupsOf(this.dock)[0]?.id;
	}

	/** The group where a newly opened tab belongs: focused tab-holding group, active tab's group, or first tab-holding group. */
	private targetGroup(exclude?: Tab): dock.Group | undefined {
		const groups = dock.groupsOf(this.dock);
		const holdsTab = (g: dock.Group) => !g.items.length || g.items.some((i) => paneOf(i) !== "code");
		const ofActive = this.active && this.active !== exclude ? dock.groupHolding(this.dock, this.active.item) : undefined;
		const focused = this.focus ? dock.findGroup(this.dock, this.focus) : undefined;
		return (focused && holdsTab(focused) ? focused : undefined) ?? ofActive ?? groups.find(holdsTab);
	}

	/** The replaceable preview tab in the target group (or in the window in single-strip sheet mode), never one waiting for approval. */
	private replaceablePreview(): Tab | undefined {
		const target = this.targetGroup();
		if (target) {
			for (const item of target.items) {
				const t = this.tabOf(item);
				if (t?.preview && !t.approvals.size) return t;
			}
		}
		if (this.sheets) return this.tabs.find((t) => t.preview && !t.approvals.size);
		return undefined;
	}

	/** Promotes a preview tab to a permanent tab so subsequent preview opens appear beside it instead of replacing it. */
	keepTab(tab: Tab | undefined): void {
		if (!tab || !tab.preview) return;
		tab.preview = false;
		tab.touch();
		this.touch();
	}

	/** Replaces `oldTab` with `newTab` in its exact dock slot and tears down `oldTab` without shifting focus to a neighbour. */
	private replacePreview(oldTab: Tab, newTab: Tab): void {
		this.tabs = this.tabs.filter((t) => t !== oldTab);
		if (this.chatLast === oldTab) this.chatLast = undefined;
		this.recentTabs = this.recentTabs.filter((t) => t !== oldTab);
		this.tabs.push(newTab);
		this.dock = dock.replace(this.dock, oldTab.item, newTab.item);
		this.teardownTabs([oldTab], false);
	}

	/**
	 * A tab the layout does not hold yet goes at the end of the group last clicked into (where that holds tabs), else
	 * of the group the tab in front is in, else of the first that holds a tab, behind what is in front there. Where
	 * every group holds only panes, it gets a group of its own at the left.
	 */
	private place(tab: Tab): void {
		if (dock.groupHolding(this.dock, tab.item)) return;
		const target = this.targetGroup(tab);
		if (!target) return void (this.dock = dock.splitWindow(this.dock, "left", tab.item, 1 - CODE_SHARE));
		const front = target.front;
		this.dock = dock.insert(this.dock, target.id, tab.item);
		if (front) this.dock = dock.setFront(this.dock, front);
	}

	/** A group clicked into: new tabs go there, and its tab in front is the one in front of the window. */
	focusGroup(id: string): void {
		const g = dock.findGroup(this.dock, id);
		if (!g) return;
		const tab = this.tabOf(g.front);
		if (tab && tab !== this.active) return this.activate(tab);
		if (this.focus !== id) ((this.focus = id), this.touch());
	}

	/** A tab or a pane brought to the front of its group, by a click on it. */
	front(item: string): void {
		const tab = this.tabOf(item);
		if (tab) return this.activate(tab);
		this.dock = dock.setFront(this.dock, item);
		this.focus = dock.groupHolding(this.dock, item)?.id ?? this.focus;
		this.saveTabs();
		this.touch();
	}

	/** A tab or a pane put into a group, before another of its items (at its end without one), in front there. */
	putInGroup(item: string, groupId: string, before?: string): void {
		if (before === item) return;
		this.keepTab(this.tabOf(item));
		this.dock = dock.insert(this.dock, groupId, item, before);
		this.front(item);
	}

	/** A tab or a pane put into a new group at one edge of a group, which gives it half its room. */
	splitGroup(item: string, groupId: string, edge: dock.Edge): void {
		this.keepTab(this.tabOf(item));
		this.dock = dock.split(this.dock, groupId, edge, item);
		this.front(item);
	}

	/** A tab or a pane put into a new group along a whole edge of the window. */
	splitWindow(item: string, edge: dock.Edge): void {
		this.keepTab(this.tabOf(item));
		this.dock = dock.splitWindow(this.dock, edge, item, dock.WINDOW_SHARE);
		this.front(item);
	}

	/** The edge between two groups dragged: their shares of the split they are in. */
	resizeSplit(splitId: string, sizes: number[], done: boolean): void {
		this.dock = dock.resize(this.dock, splitId, sizes);
		if (done) this.saveTabs();
		this.touch();
	}

	/** Closes what an item is: a tab, or a pane. */
	closeItem(item: string): void {
		const pane = paneOf(item);
		if (pane) return this.close(pane);
		const tab = this.tabOf(item);
		if (tab) this.closeTab(tab);
	}

	/** Opens a tab on a conversation; `filled` false leaves what it holds to be asked for by the caller (the start). `fresh` skips empty daemon fetches for a brand-new conversation. `preview` opens as a replaceable preview tab (italic) unless already open. */
	async openTab(agent: string, session: string, front = true, filled = true, seed?: Pick<Tab, "folder" | "repo" | "worktree" | "draftSetup">, fresh = false, preview = false): Promise<void> {
		if (this.isPeerTarget(agent)) {
			await this.openPeerChat(agent, session, preview);
			return;
		}
		const epoch = this.loadEpoch;
		if (!this.agent(agent)) {
			const agents = await this.askAgents().catch(() => this.agents);
			if (epoch !== this.loadEpoch) return;
			this.agents = agents;
		}
		const existing = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
		if (existing) {
			if (!preview) this.keepTab(existing);
			return front ? this.activate(existing) : undefined;
		}
		const info = this.agent(agent);
		if (!info) return this.flash(`There is no agent called ${agent}.`, "bad");
		const tab = new Tab("chat", agent, session);
		tab.preview = Boolean(preview && front && !fresh && !seed?.draftSetup);
		// Seed folder/worktree/draftSetup before activating so the sidebar places the row under its zone/folder immediately instead of jumping to the main list.
		const listed = this.convOf(agent, session);
		tab.folder = seed?.folder ?? listed?.folder;
		tab.repo = seed?.repo ?? listed?.repo;
		tab.worktree = seed?.worktree ?? listed?.worktree;
		if (seed?.draftSetup) tab.draftSetup = seed.draftSetup;
		tab.model = listed?.model;
		tab.reasoning = listed?.thinking;
		tab.mode = listed?.mode;
		if (info.workspace) {
			tab.workspace = info.workspace;
			learnHome(info.workspace);
		}
		if (fresh) {
			// Brand-new conversation: no history, goal, swarm, bookmarks, todos, or leftover programs exist yet.
			tab.loaded = true;
			tab.programsRead = true;
			tab.held = undefined;
		} else {
			tab.held = [];
		}
		const drafts = this.envDrafts();
		const kept = drafts.get(tab.key);
		if (kept) ((tab.draft = kept.draft), (tab.attachments = kept.attachments), (tab.quotes = kept.quotes), (tab.references = kept.references ?? []), (tab.designRefs = kept.designRefs ?? []), (tab.stashes = kept.stashes ?? []), drafts.delete(tab.key));
		this.attachDraftHook(tab);
		const prev = tab.preview ? this.replaceablePreview() : undefined;
		if (prev) this.replacePreview(prev, tab);
		else this.tabs.push(tab);
		// When `fill(tab)` is about to run, it loads programs and boards in the single `/open` batch call.
		const skipLiveFetch = fresh || filled;
		if (front) this.activate(tab, { skipLiveFetch });
		else {
			this.saveTabs();
			this.touch();
		}
		if (fresh) {
			if (front) {
				void this.refreshBoards(tab);
				void this.refreshDesign(tab);
				if (tab.folder && !SPARING) void this.refreshSkillsFor(tab);
			}
			if (seed?.folder) void this.refreshConversations(agent);
			return;
		}
		if (!filled) {
			if (session.startsWith("_t")) this.loadEphemeralOrigin(agent, session);
			return;
		}
		await this.fill(tab);
		if (epoch === this.loadEpoch && this.tabs.includes(tab)) void this.refreshConversations(tab.agent);
	}

	/** Ask for what a conversation holds and show it: the folder, the goal, the last messages, the open steps. */
	private async fill(tab: Tab): Promise<void> {
		const { agent, session } = tab;
		const epoch = this.loadEpoch;
		const stale = () => epoch !== this.loadEpoch || !this.tabs.includes(tab);
		if (stale()) return;
		const boards = ++tab.boardAsked;
		const programs = this.programReads.get(tab);
		// Fetch conversation metadata (single `/open` round-trip) and history in one parallel wave; fall back for older daemons.
		let rawTodos: Todo[] | undefined;
		const designTick = tab.designAgentTick;
		const metaPromise = api.openConversation(agent, session).then(
			(opened) => {
				if (stale()) return false;
				const titleKey = `${agent}:${session}`;
				const hadTitle = this.titleKnown(agent, session);
				if (typeof opened.title === "string" && opened.title && !this.titles.has(titleKey)) this.titles.set(titleKey, opened.title);
				if (opened.titled || opened.title) this.titledTabs.add(titleKey);
				if (!hadTitle && this.titleKnown(agent, session)) this.touch();
				tab.folder = opened.folder.folder;
				tab.repo = opened.folder.repo;
				tab.folderNeedsBypass = opened.folder.needsBypass;
				tab.workspace = opened.folder.workspace;
				learnHome(opened.folder.workspace);
				tab.model = opened.model.override;
				tab.modelProblem = opened.model.modelProblem;
				if (opened.thinking) tab.reasoning = opened.thinking.override;
				if (opened.mode) tab.mode = opened.mode.override;
				tab.worktree = opened.worktree ? { branch: opened.worktree.branch, base: opened.worktree.base, path: opened.worktree.path, repo: opened.worktree.repo } : undefined;
				tab.nudge = opened.nudge ?? undefined;
				if (opened.goal) tab.goal = opened.goal;
				if (opened.swarm) tab.swarm = opened.swarm;
				tab.bookmarks = opened.bookmarks ?? [];
				if (programs === this.programReads.get(tab)) {
					tab.programs = opened.programs ?? [];
					tab.programsRead = true;
				}
				if (boards === tab.boardAsked) tab.boards = opened.boards ?? [];
				if (opened.design && tab.designAgentTick === designTick) tab.design = sanitizeDesignState(opened.design, EMPTY_DESIGN);
				if (opened.canvas) tab.canvas = opened.canvas;
				else if (!opened.design && tab === this.active) void this.refreshDesign(tab);
				if (tab === this.active && tab.folder && !SPARING) void this.refreshSkillsFor(tab);
				rawTodos = opened.todos ?? [];
				return true;
			},
			() => false,
		);
		const [openedOk, historyRes] = await Promise.all([
			metaPromise,
			api.history(agent, session).then(
				(v) => ({ ok: true as const, v }),
				(e) => ({ ok: false as const, e }),
			),
		]);
		if (stale()) return;
		if (!openedOk && (historyRes.ok || this.connected)) {
			const [folder, goal, tree, nudge, model, thinking, mode, swarm, bookmarks, todos] = await Promise.all([
				api.folder(agent, session).catch(() => undefined),
				api.goal(agent, session).catch(() => undefined),
				api.worktree(agent, session).catch(() => undefined),
				api.nudge(agent, session).catch(() => undefined),
				api.sessionModel(agent, session).catch(() => undefined),
				api.sessionThinking(agent, session).catch(() => undefined),
				api.sessionMode(agent, session).catch(() => undefined),
				api.swarm(agent, session).catch(() => undefined),
				api.bookmarks(agent, session).catch(() => [] as Bookmark[]),
				api.todos(agent, session).catch(() => [] as Todo[]),
			]);
			if (stale()) return;
			if (folder) {
				tab.folder = folder.folder;
				tab.repo = folder.repo;
				tab.folderNeedsBypass = folder.needsBypass;
				tab.workspace = folder.workspace;
				learnHome(folder.workspace);
			}
			if (model) {
				tab.model = model.override;
				tab.modelProblem = model.modelProblem;
			}
			if (thinking) tab.reasoning = thinking.override;
			if (mode) tab.mode = mode.override;
			if (tree) tab.worktree = tree.worktree ? { branch: tree.worktree.branch, base: tree.worktree.base, path: tree.worktree.path, repo: tree.worktree.repo } : undefined;
			if (nudge) tab.nudge = nudge.nudge ?? undefined;
			if (goal?.goal) tab.goal = goal.goal;
			if (swarm?.swarm) tab.swarm = swarm.swarm;
			tab.bookmarks = bookmarks;
			rawTodos = todos;
			if (tab === this.active) {
				void this.pollPrograms();
				void this.refreshBoards(tab);
				void this.refreshDesign(tab);
				if (tab.folder && !SPARING) void this.refreshSkillsFor(tab);
			}
		}
		// The tab can be used before it is filled (the window shows first). What the owner did in it meanwhile (a
		// message, a question answered) goes after the history, and once only: a message the history shows already
		// is the history's. What the daemon said meanwhile waited (`held`) and is taken at the end.
		let sync: { done: Set<number>; replayed: Set<number>; replayedSeq: number; runningStarted?: number } = { done: new Set<number>(), replayed: new Set<number>(), replayedSeq: 0 };
		if (historyRes.ok) {
			tab.loadFailed = false;
			if (session.startsWith("_t") && historyRes.v.length === 0 && !tab.running.size && !this.busy.has(tab.key)) {
				this.closeTab(tab);
				return;
			}
			const applied = await this.applyHistory(tab, historyRes.v, { epoch, refill: false, todos: rawTodos });
			if (!applied || stale()) return;
			sync = applied;
		} else {
			tab.loadFailed = true;
			if (!this.connected) {
				tab.items = [];
				tab.note("Offline — this conversation will load once reconnected.", "muted");
			} else {
				tab.note(`Could not load the conversation: ${errText(historyRes.e)}`, "bad");
			}
		}
		this.drainHeld(tab, sync, { markLoaded: true });
		if (SPARING) PREVIEWS.touch();
	}

	/**
	 * Populate or rebuild `tab` from `/tasks` history + `/live` replay, returning sync metadata for `drainHeld()`.
	 * Used by both initial `fill()` (`refill: false`) and running-turn reconnect catch-up (`refill: true`).
	 */
	private async applyHistory(
		tab: Tab,
		raw: Task[],
		opts: { epoch: number; refill: boolean; todos?: Todo[] },
	): Promise<{ done: Set<number>; replayed: Set<number>; replayedSeq: number; runningStarted?: number } | undefined> {
		const { agent, session } = tab;
		const stale = () => opts.epoch !== this.loadEpoch || !this.tabs.includes(tab);
		const done = new Set<number>();
		const replayed = new Set<number>();
		let replayedSeq = 0;
		let runningStarted: number | undefined;
		let history = raw.filter((t) => isConversationTurn(t)).reverse();
		// Register history task ids before fetching `/live` so child events arriving over SSE meanwhile are held for this tab.
		for (const t of history) tab.roots.add(t.id);
		if (session.startsWith("_t") && history.length > 0) {
			const prev = this.ephemeralMeta.get(tab.key);
			const last = Math.max(prev?.last ?? 0, ...history.map((t) => t.created));
			this.ephemeralMeta.set(tab.key, {
				origin: prev?.origin ?? describeEphemeral(history[0]),
				last,
				tasks: Math.max(prev?.tasks ?? 0, history.length),
			});
		}
		const runningIds = history.filter((t) => t.status === "running").map((t) => t.id);
		const [liveRes, todos] = await Promise.all([
			runningIds.length ? api.live(agent, session).catch(() => undefined) : Promise.resolve(undefined),
			opts.refill && opts.todos === undefined ? api.todos(agent, session).catch(() => undefined) : Promise.resolve(opts.todos),
		]);
		let liveSnap = liveRes;
		if (stale()) return undefined;
		if (liveSnap && runningIds.some((id) => !liveSnap!.running.includes(id))) {
			// A turn that was running when history was read finished before `/live` was fetched: re-read history for its full result.
			const again = await api.history(agent, session).catch(() => undefined);
			if (stale()) return undefined;
			if (again) {
				history = again.filter((t) => isConversationTurn(t)).reverse();
				for (const t of history) tab.roots.add(t.id);
				const stillRunning = history.filter((t) => t.status === "running").map((t) => t.id);
				liveSnap = stillRunning.length ? await api.live(agent, session).catch(() => undefined) : undefined;
				if (stale()) return undefined;
			}
		}
		// Nothing waits from here to the end: no message can come between history, live replay, and preserved items.
		const early = tab.items;
		const prevSteps = opts.refill ? tab.steps : undefined;
		const prevAwaiting = opts.refill ? [...tab.awaiting] : tab.awaiting;
		if (opts.refill) tab.clear();
		else tab.items = [];
		// What is still at work goes on live from here (marked first so `past` knows which steered messages are still unread).
		for (const t of history) {
			tab.roots.add(t.id);
			this.trackOwnerTurn(tab, t);
			if (t.status === "running") tab.running.add(t.id);
			if (t.status !== "running" && t.status !== "pending") done.add(t.id);
		}
		const replayedReads = new Set<number>();
		if (liveSnap) {
			for (const e of liveSnap.events) {
				if (e.topic.split("/")[2] === "read") {
					const by = Number((e.payload as { by?: unknown } | undefined)?.by);
					if (Number.isFinite(by)) replayedReads.add(by);
				}
			}
		}
		const beforeBySteer = new Map<number, string>();
		for (const t of history) {
			if (t.meta?.steered !== undefined && typeof t.meta.before === "string" && t.meta.before.trim()) beforeBySteer.set(t.id, t.meta.before);
		}
		this.pastHistory(tab, history, replayedReads);
		const knownQueued = this.queued.get(`${agent}:${session}`);
		if (knownQueued) {
			for (const [id, q] of knownQueued) {
				if (!done.has(id) && !tab.running.has(id)) {
					tab.queued.set(id, q);
					tab.roots.add(id);
				}
			}
		}
		const told = new Set(history.map((t) => t.id));
		for (const t of history) {
			if (t.status === "pending" || !prevAwaiting.length) continue;
			const i = prevAwaiting.findIndex((x) => ownMessage(t.prompt, x));
			if (i >= 0) prevAwaiting.splice(i, 1);
		}
		tab.awaiting = prevAwaiting;
		this.takeStats(tab, history.findLast((t) => t.meta?.stats)?.meta?.stats);
		if (tab.running.size) {
			const firstRun = history.find((t) => t.status === "running");
			runningStarted = firstRun?.started;
			tab.startedAt = runningStarted ?? Date.now();
			tab.toolCalls = 0;
			tab.tokens = { input: 0, output: 0, cached: 0, reasoning: 0 };
		}
		if (liveSnap) {
			for (const id of liveSnap.running) replayed.add(id);
			for (const e of liveSnap.events) {
				if (typeof e.seq === "number" && e.seq > replayedSeq) replayedSeq = e.seq;
				this.replayLive(tab, e, beforeBySteer);
			}
		}
		if (opts.refill) {
			for (const item of early) {
				if (item.t === "approval" && item.state === "open") {
					if (!tab.approvals.has(item.req.id)) {
						tab.approvals.set(item.req.id, item);
						tab.items.push(item);
					}
				} else if (item.t === "user" && !item.from && !item.steer && (item.task === undefined || !told.has(item.task)) && tab.awaiting.some((x) => ownMessage(said(item), x))) {
					if (item.task !== undefined) {
						tab.roots.add(item.task);
						if (!item.roomOnly) tab.ownerTurns.add(item.task);
					}
					tab.items.push(item);
				}
			}
			if (!tab.steps) {
				if (todos?.some((t) => t.status !== "done") || (prevSteps && todos && todos.length > 0)) this.showSteps(tab, -1, todos!);
				else if (prevSteps && todos === undefined) {
					tab.steps = prevSteps;
					tab.items.push(prevSteps);
				}
			}
		} else {
			for (const item of early) if (!this.inHistory(item, told, done)) tab.items.push(item);
			const steps = todos ?? [];
			if (!tab.steps && steps.some((t) => t.status !== "done")) this.showSteps(tab, -1, steps);
		}
		// (A goal or a swarm set while the tab was read has said so itself.)
		if (tab.goal && !tab.items.some((i) => i.t === "goal")) tab.add({ t: "goal", goal: tab.goal, full: true });
		if (tab.swarm && tab.swarm.status !== "done" && !tab.items.some((i) => i.t === "swarm")) tab.add({ t: "swarm", swarm: tab.swarm, full: true });
		return { done, replayed, replayedSeq, runningStarted };
	}

	/** Replay SSE events buffered in `tab.held` while history was fetched, reconcile sidebar busy state, and flush pending touches. */
	private drainHeld(
		tab: Tab,
		sync: { done: Set<number>; replayed: Set<number>; replayedSeq: number; runningStarted?: number },
		opts: { markLoaded?: boolean; refill?: boolean } = {},
	): void {
		const { done, replayed, replayedSeq, runningStarted } = sync;
		const held = tab.held ?? [];
		tab.held = undefined;
		for (const e of held) {
			const p = (e.payload ?? {}) as any;
			const kind = e.topic.split("/")[2];
			const task = Number(p.task);
			const root = Number(p.root ?? p.task);
			const covered = kind !== "steered" && kind !== "withdrawn" && kind !== "queued" && (replayed.has(task) || replayed.has(root));
			if (replayedSeq > 0 && covered && typeof e.seq === "number" && e.seq <= replayedSeq) continue;
			if (kind === "withdrawn" || (kind === "queued" ? !done.has(task) && !tab.running.has(task) : !done.has(task) && !done.has(root))) this.turnEvent(kind, p, e, (t) => t === tab);
			// Its message is not waited for any more.
			else if (kind === "started" && p.depth === 0) tab.awaiting = tab.awaiting.filter((x) => !ownMessage(p.prompt, x));
		}
		if (this.tabs.includes(tab)) {
			const key = `${tab.agent}:${tab.session}`;
			if (tab.running.size) {
				if (!this.busy.has(key)) this.busy.set(key, new Set());
				else if (opts.refill) this.busy.get(key)!.clear();
				for (const id of tab.running) this.busy.get(key)!.add(id);
				if (typeof runningStarted === "number") this.busySince.set(key, runningStarted);
				else if (!this.busySince.has(key)) this.busySince.set(key, tab.startedAt);
				tab.unread = false;
				this.ended.delete(key);
				this.dirty.add(this);
			} else if (opts.refill && this.busy.delete(key)) {
				this.busySince.delete(key);
				this.dirty.add(this);
			}
		}
		for (const m of this.dirty) m.touch();
		this.dirty.clear();
		if (opts.markLoaded) tab.loaded = true;
		this.rehome(tab);
		tab.touch();
	}

	/** Reads what waits in `toRead` one conversation at a time, so that it never crowds out what the owner looks at. One that is brought to the front is read at once (`activate`). */
	private async readRest(): Promise<void> {
		if (this.readingRest) return;
		this.readingRest = true;
		try {
			for (let next = this.toRead.entries().next().value; next; next = this.toRead.entries().next().value) {
				this.toRead.delete(next[0]);
				await next[1]().catch(() => {});
			}
		} finally {
			this.readingRest = false;
		}
	}

	/**
	 * Catch up a loaded chat tab after the event stream reconnects so replies or state transitions
	 * that happened while the connection was down appear without a manual reload.
	 */
	private async catchUpTab(tab: Tab): Promise<void> {
		tab.staleAfterReconnect = false;
		if (tab.kind !== "chat" || !tab.loaded || !this.tabs.includes(tab)) return;
		if (tab.held) {
			this.catchUpAgain.add(tab);
			return;
		}
		const epoch = this.loadEpoch;
		const { agent, session } = tab;
		const prevRoots = new Set(tab.roots);
		const prevRunning = new Set(tab.running);
		const wasRunning = prevRunning.size > 0;
		const hasPendingWaiting = tab.items.some((i) => Boolean(i.waits));
		const designTick = tab.designAgentTick;
		// When the tab was idle and already has loaded turns, ask the daemon only for tasks newer than
		// its latest root (plus any newly started running/pending turn) instead of re-fetching 40 full turns.
		let deltaAfter: number | undefined;
		if (!wasRunning && !hasPendingWaiting && !tab.awaiting.length && prevRoots.size > 0) {
			let maxRoot = 0;
			for (const id of prevRoots) if (id > maxRoot) maxRoot = id;
			if (maxRoot > 0) deltaAfter = maxRoot;
		}
		tab.held = [];
		let sync: { done: Set<number>; replayed: Set<number>; replayedSeq: number; runningStarted?: number } = { done: new Set<number>(), replayed: new Set<number>(), replayedSeq: 0 };
		let refilled = false;
		try {
			const [raw, designState] = await Promise.all([
				api.history(agent, session, deltaAfter !== undefined ? { limit: 40, after: deltaAfter } : 40).catch(() => undefined),
				api.design(agent, session).catch(() => undefined),
			]);
			if (epoch !== this.loadEpoch || !this.tabs.includes(tab) || !raw) return;
			if (designState && tab.designAgentTick === designTick) {
				const prev = tab.design;
				const clean = sanitizeDesignState(designState, EMPTY_DESIGN);
				if (!sameDesignContent(prev, clean)) {
					tab.design = clean;
					if (clean.open && (!prev.open || clean.workspace !== prev.workspace)) {
						tab.designAgentTick++;
						if (tab === this.codeTab) {
							this.pendingCodeViews.delete(tab.key);
							this.setCodeView("design");
							if (!this.shown("code")) this.open("code");
						} else {
							this.pendingCodeViews.set(tab.key, "design");
						}
					}
					tab.touch();
					this.dirty.add(this);
				}
			}
			const history = raw.filter((t) => isConversationTurn(t)).reverse();
			const hasRunning = history.some((t) => t.status === "running");
			if (!wasRunning && !hasRunning && !hasPendingWaiting && !tab.awaiting.length) {
				// Fast append-only path: nothing was running or awaiting start before disconnect and nothing is running now.
				// Append only turns whose id is not yet in `tab.roots`, preserving existing items,
				// expand state, scroll position, and conversations longer than the history window.
				const fresh: Task[] = [];
				for (const t of history) {
					if (t.status !== "running" && t.status !== "pending") sync.done.add(t.id);
					if (tab.roots.has(t.id)) continue;
					tab.roots.add(t.id);
					this.trackOwnerTurn(tab, t);
					fresh.push(t);
				}
				if (fresh.length) {
					this.pastHistory(tab, fresh);
					this.takeStats(tab, history.findLast((t) => t.meta?.stats)?.meta?.stats);
				}
			} else {
				const fullRaw = deltaAfter !== undefined ? await api.history(agent, session).catch(() => undefined) : raw;
				if (!fullRaw || epoch !== this.loadEpoch || !this.tabs.includes(tab)) return;
				const applied = await this.applyHistory(tab, fullRaw, { epoch, refill: true });
				if (!applied || epoch !== this.loadEpoch || !this.tabs.includes(tab)) return;
				sync = applied;
				refilled = true;
			}
			if (tab !== this.active && !hasRunning) {
				const finished = history.filter((t) => (t.status === "failed" || (t.status === "done" && !(typeof t.result === "string" && silent(t.result)))) && (!prevRoots.has(t.id) || prevRunning.has(t.id)));
				if (finished.length) {
					tab.unread = true;
					const key = `${agent}:${session}`;
					const failed = finished.some((t) => t.status === "failed");
					this.ended.set(key, this.ended.get(key) === "failed" || failed ? "failed" : "unread");
					this.dirty.add(this);
				}
			}
		} finally {
			if (epoch === this.loadEpoch && this.tabs.includes(tab)) {
				this.drainHeld(tab, sync, { refill: refilled });
				if (this.catchUpAgain.delete(tab)) void this.catchUpTab(tab);
			} else {
				tab.held = undefined;
				this.catchUpAgain.delete(tab);
			}
		}
	}

	/** Whether the history shows this item of a tab already: the owner's message once it is a task, a turn's questions, the rest of a turn that is over. */
	private inHistory(item: Item, told: Set<number>, done: Set<number>): boolean {
		if (item.t === "user" && item.steer && told.has(item.steer.task)) return true;
		const task = "task" in item ? item.task : undefined;
		if (task === undefined) return false;
		return done.has(task) || ((item.t === "user" || item.t === "questions") && told.has(task));
	}

	/**
	 * The owner's message is a task now. Where the history showed that task first (the tab was still being read
	 * when the message was sent), the history's stands and this one goes.
	 */
	private sentAs(tab: Tab, mine: Of<"user">, task: number, steered?: number): boolean {
		if (!tab.items.some((x) => x !== mine && x.t === "user" && (steered === undefined ? x.task === task : x.steer?.task === task))) return false;
		tab.items = tab.items.filter((x) => x !== mine);
		return true;
	}

	/** Attached files sent with a message from this session, so editing a waiting message restores them too. */
	private sentFiles = new WeakMap<Of<"user">, Attachment[]>();
	/** Waiting message ids currently being withdrawn, so a double click does not fire twice. */
	private withdrawing = new Set<number>();

	/** Mark any user bubble belonging to `task` dirty so its queued/waiting footer redraws. */
	private bumpTaskItem(tab: Tab, task: number): void {
		for (const it of tab.items) if (it.t === "user" && (it.task === task || it.waits === task)) it.v++;
	}

	/** Remove a task from limiter-queued state across store and open tabs (it started, ended, or was withdrawn). */
	private clearQueued(task: number): void {
		let changed = false;
		for (const [key, map] of this.queued) {
			if (map.delete(task)) {
				if (!map.size) this.queued.delete(key);
				changed = true;
			}
		}
		for (const tab of this.tabs) {
			if (tab.queued.delete(task)) {
				this.bumpTaskItem(tab, task);
				this.dirty.add(tab);
				changed = true;
			}
		}
		if (changed) this.dirty.add(this);
	}

	/** Record a history task in `tab.ownerTurns` / `tab.steeredOwnerReplies` when it counts as an owner reply (`ANSWERED_BY_MESSAGE`). */
	private trackOwnerTurn(tab: Tab, t: Task): void {
		if (!isOwnerQuestionReply(t)) return;
		if (t.meta?.steered === undefined) tab.ownerTurns.add(t.id);
		else tab.steeredOwnerReplies.set(t.id, { into: t.meta.steered, at: t.created });
	}

	/** Remove a withdrawn message and its media. Returns whether the tab changed. */
	private dropWaiting(tab: Tab, task: number): boolean {
		const had = tab.roots.delete(task);
		tab.ownerTurns.delete(task);
		tab.steeredOwnerReplies.delete(task);
		this.clearQueued(task);
		const item = tab.items.findLast((x): x is Of<"user"> => x.t === "user" && (x.steer?.task === task || x.task === task));
		if (!item) return had;
		this.sentFiles.delete(item);
		const imgPrefix = `/tasks/${task}/images/`;
		tab.items = tab.items.filter((x) => x !== item && !(x.t === "media" && (x.waits === task || x.url.includes(imgPrefix))));
		const ai = tab.awaiting.findIndex((p) => p === said(item));
		if (ai >= 0) tab.awaiting.splice(ai, 1);
		return true;
	}

	/** The owner's message that waits is known now as the task it waits as. */
	private waitAs(_tab: Tab, mine: Of<"user">, task: number): void {
		if (mine.waits === true) (mine.waits = task), mine.v++;
	}

	/** A message that waited is in the conversation where it stands: its turn started, it was read, or its work ended. */
	private unwait(tab: Tab, mine: Item): void {
		if (!mine.waits) return;
		if (mine.t === "user") this.sentFiles.delete(mine);
		mine.waits = undefined;
		mine.v++;
		// Keep non-waiting items ahead of any that still wait, so later work lands above what is still waiting.
		const from = tab.items.indexOf(mine);
		if (from < 0) return;
		const firstWaiting = tab.items.findIndex((it) => Boolean(it.waits));
		if (firstWaiting >= 0 && firstWaiting < from) {
			tab.items.splice(from, 1);
			tab.items.splice(firstWaiting, 0, mine);
		}
	}

	private unwaitTask(tab: Tab, task: number): void {
		for (const it of [...tab.items]) {
			if (it.waits === task) this.unwait(tab, it);
			else if (it.t === "user" && it.task === task) this.sentFiles.delete(it);
		}
	}

	/**
	 * Questions shown in another tab before this one knew its tasks (the window shows before the tabs are
	 * filled): those of this tab's conversation come over to it.
	 */
	private rehome(tab: Tab): void {
		for (const other of this.tabs) {
			if (other === tab) continue;
			for (const [id, item] of other.approvals) {
				if (this.tabFor(item.req) !== tab || tab.approvals.has(id)) continue;
				other.approvals.delete(id);
				other.remove(item);
				tab.approvals.set(id, item);
				tab.items.push(item);
				other.touch();
			}
		}
		this.badge();
	}

	/**
	 * A task that failed. Where the agent has no model that answers, that is what is said, with the way
	 * to one.
	 */
	private failed(tab: Tab, error?: string): void {
		if (!this.modelProblemOf(tab)) return void tab.note(`Failed${error ? `: ${error}` : ""}`, "bad");
		tab.add({ t: "model", agent: tab.agent });
	}

	private pastHistory(tab: Tab, history: Task[], replayedReads?: Set<number>): void {
		const byId = new Map<number, Task>();
		for (const t of history) byId.set(t.id, t);
		// For a finished turn that read steered messages, its final outcome belongs below its last read steered message
		// (pre-steer replies are restored from each steered message's `meta.before`).
		const lastReadSteer = new Map<number, number>();
		let lastTopId: number | undefined;
		for (const t of history) {
			const into = t.meta?.steered;
			if (into !== undefined && t.meta?.read !== undefined && byId.has(into) && !tab.running.has(into)) lastReadSteer.set(into, t.id);
			if (into === undefined && t.kind !== "join" && t.kind !== "notice") lastTopId = t.id;
		}
		for (const t of history) this.past(tab, t, { byId, lastReadSteer, replayedReads, lastTopId });
	}

	private pastOutcome(tab: Tab, t: Task, lastTopId?: number): void {
		const instructionUpdates = normalizeInstructionUpdates(t.meta);
		if (t.status === "done") {
			tab.suggestedReply = typeof t.meta?.suggestedReply === "string" && t.meta.suggestedReply ? t.meta.suggestedReply : undefined;
			const toolImages = (t.meta?.toolImages ?? []).map((id, i) => ({ name: `generated image ${i + 1}`, url: media.tool(id, tab.peerName) }));
			const artifacts = Array.isArray(t.meta?.artifacts) && t.meta.artifacts.length ? t.meta.artifacts : [];
			// NO_REPLY: the agent had nothing to say, which is shown as nothing (unless it produced tool images, artifacts, or an instruction update).
			if (silent(t.result) && toolImages.length === 0 && artifacts.length === 0) {
				for (const update of instructionUpdates) tab.add({ t: "memory", task: t.id, agent: t.agent, update });
				return;
			}
			if (t.result && !silent(t.result)) tab.lastAnswer = t.result;
			const answerText = silent(t.result) ? "" : t.result || (toolImages.length || artifacts.length ? "" : "(no answer)");
			tab.add({ t: "answer", task: t.id, agent: t.meta?.responder?.name ?? t.agent, text: answerText, live: false, ...(t.meta?.responder ? { responder: t.meta.responder } : {}), ...(toolImages.length ? { images: toolImages } : {}), ...(artifacts.length ? { artifacts } : {}), ...(t.meta?.designTouches?.length ? { designTouches: t.meta.designTouches } : {}), ...(t.meta?.stats ? { stats: t.meta.stats } : {}), at: t.finished ?? t.created });
			for (const update of instructionUpdates) tab.add({ t: "memory", task: t.id, agent: t.agent, update });
		} else {
			tab.suggestedReply = undefined;
			if (t.status === "cancelled") tab.note("Stopped", "muted");
			else if (t.status === "failed") {
				if (t.meta?.interrupted?.resumed !== undefined) {
					// Auto-continued right below as a "Continued after restart" note; avoid a redundant red failure line.
				} else if (t.meta?.interrupted?.needsMode && lastTopId === t.id && this.modeOf(tab) !== t.meta.interrupted.needsMode) {
					const need = t.meta.interrupted.needsMode;
					const label = need === "bypass" ? "Switch to bypass & continue" : "Switch to plan & continue";
					const text = need === "bypass" ? "Interrupted by restart — needs bypass mode" : "Interrupted by restart — was in plan mode";
					const note = tab.note(text, "warn", {
						kind: "restart-mode",
						action: {
							label,
							aria: label,
							run: () => void this.enableModeAndContinue(tab, need, note),
						},
					});
					if (tab !== this.active) tab.unread = true;
				} else if (t.meta?.interrupted) {
					tab.note(t.error ? t.error.replace(/^interrupted by a daemon restart/i, "Interrupted by restart") : "Interrupted by restart", "muted");
				} else {
					this.failed(tab, t.error);
				}
			}
			for (const update of instructionUpdates) tab.add({ t: "memory", task: t.id, agent: t.agent, update });
		}
	}

	private async enableModeAndContinue(tab: Tab, mode: "bypass" | "plan", note: Of<"note">): Promise<void> {
		if (!note.action) return;
		const saved = note.action;
		note.action = undefined;
		note.v++;
		tab.touch();
		await this.setMode(tab, mode, { quiet: true });
		if (this.modeOf(tab) !== mode) {
			note.action = saved;
			note.v++;
			tab.touch();
		}
	}

	private past(tab: Tab, t: Task, ctx?: { byId: Map<number, Task>; lastReadSteer: Map<number, number>; replayedReads?: Set<number>; lastTopId?: number }): void {
		const steeredInto = t.meta?.steered;
		const isUserSteer = steeredInto !== undefined && t.kind !== "event" && t.kind !== "notify" && !isGoalRound(t.kind, t.meta?.label);
		const replayedRead = isUserSteer && ctx?.replayedReads?.has(t.id) === true;
		// One that has not started, or was steered into running work and not read yet (or whose `read` event is about to be replayed),
		// waits below that work (`waits`) so pre-steer work lands above it.
		const waits = t.status === "pending" || (steeredInto !== undefined && (!t.meta?.read || replayedRead) && tab.running.has(steeredInto)) ? { waits: t.id } : {};
		if (t.meta?.compact) {
			tab.suggestedReply = undefined;
			const status = t.status === "done" ? "done" : t.status === "cancelled" ? "cancelled" : t.status === "failed" ? "failed" : "running";
			const c = t.meta.compaction;
			const parsed = !c && status === "done" ? parseCompactionTokens(t.result) : undefined;
			const text = status === "done"
				? (t.result ?? "The earlier part of the conversation was summarised.")
				: status === "running"
					? "Shortening the conversation: the earlier part becomes a summary…"
					: `Shortening the conversation: ${t.status}${t.error ? ` (${t.error})` : ""}`;
			return void tab.add({
				t: "compact",
				task: t.id,
				status,
				text,
				summary: c?.summary,
				tokensBefore: c?.tokensBefore ?? parsed?.tokensBefore,
				tokensAfter: c?.tokensAfter ?? parsed?.tokensAfter,
				hasSummary: Boolean(c?.summary) || (status === "done" && Boolean(parsed)),
				error: t.error,
				...waits,
			});
		}
		if (steeredInto !== undefined && t.meta?.read !== undefined && !replayedRead && t.meta.before && !silent(t.meta.before)) {
			tab.lastAnswer = t.meta.before;
			tab.add({ t: "answer", task: steeredInto, agent: t.agent, text: t.meta.before, live: false, at: t.meta.read });
		}
		const images = (t.meta?.images ?? []).map((img, i) => ({ name: imageName(img, `attached picture ${i + 1}`), url: media.task(t.id, i) }));
		const shareMediaItems = (t.meta?.shareMedia ?? [])
			.filter((ref): ref is string => typeof ref === "string" && ref.startsWith("share:"))
			.map((ref, i) => {
				const file = ref.slice("share:".length);
				const kind = MEDIA_KIND(file);
				const label = kind === "video" ? "video" : kind === "audio" ? "audio" : "image";
				return { name: `attached ${label} ${i + 1}`, url: media.share(file) };
			});
		if (t.kind === "join" && t.meta?.joinEvent) {
			tab.add({ t: "join", task: t.id, participant: t.meta.joinEvent, at: t.created });
			return;
		}
		if (t.kind === "notice") {
			tab.add({ ...pineNote(t.meta?.label, t.meta?.body, t.meta?.noticeMeta, t.id), at: t.created });
			return;
		}
		if (t.kind === "guest") {
			tab.suggestedReply = undefined;
			tab.add({
				t: "guest",
				task: t.id,
				text: t.prompt,
				name: t.meta?.participant?.name ?? "Guest",
				grantId: t.meta?.participant?.grantId,
				at: t.created,
				...(shareMediaItems.length ? { images: shareMediaItems } : {}),
			});
			return;
		}
		if (t.kind === "room") {
			tab.suggestedReply = undefined;
			tab.add({ t: "user", text: t.prompt, roomOnly: true, ...(shareMediaItems.length ? { images: shareMediaItems } : {}), task: t.id, at: t.created });
			return;
		}
		if (t.kind === "event") {
			tab.add({ t: "event", task: t.id, label: eventLabel(t.meta?.label, t.prompt), body: eventBody(t.prompt), steered: t.meta?.steered !== undefined || undefined, at: t.created, ...waits });
			for (const img of images) tab.add({ t: "media", kind: "image", ...img, ...waits });
		} else if (isGoalRound(t.kind, t.meta?.label)) {
			tab.note(`↻ ${t.meta.label}`, "muted", waits);
			for (const img of images) tab.add({ t: "media", kind: "image", ...img, ...waits });
		} else if (isRestartContinue(t.kind, t.meta?.label)) {
			tab.note("↻ Continued after restart", "muted", waits);
		} else if (t.kind === "notify") {
			tab.add({ ...pineNote(t.meta?.label, t.meta?.body), steered: t.meta?.steered !== undefined || undefined, at: t.created, ...waits });
			for (const img of images) tab.add({ t: "media", kind: "image", ...img, ...waits });
		} else if (t.prompt || t.meta?.body || images.length || shareMediaItems.length || t.meta?.quotes?.length || t.meta?.references?.length || t.meta?.designChips?.length) {
			const turnMedia = shareMediaItems.length ? [...images, ...shareMediaItems] : images;
			tab.add({ t: "user", ...ownerText({ prompt: t.prompt, quotes: t.meta?.quotes, references: t.meta?.references, designChips: t.meta?.designChips, body: t.meta?.body }), ...(turnMedia.length ? { images: turnMedia } : {}), from: t.kind === "prompt" ? undefined : t.kind === "thread" ? threadFrom(t.meta?.from, t.agent) : t.kind, task: t.kind === "prompt" && t.meta?.trust === "owner" && steeredInto === undefined ? t.id : undefined, at: t.created, steer: steeredInto === undefined ? undefined : { task: t.id, into: steeredInto, read: replayedRead ? undefined : t.meta?.read, at: t.created }, ...waits });
		}
		// It was read by work that was already running; the final outcome of that work lands below its last read steered message.
		if (steeredInto !== undefined) {
			if (ctx?.lastReadSteer.get(steeredInto) === t.id) {
				const parent = ctx.byId.get(steeredInto);
				if (parent) this.pastOutcome(tab, parent, ctx.lastTopId);
			}
			return;
		}
		if (t.meta?.asked?.length) tab.add({ t: "questions", task: t.id, agent: t.agent, asked: [...t.meta.asked] });
		if (!ctx?.lastReadSteer.has(t.id)) this.pastOutcome(tab, t, ctx?.lastTopId);
	}

	/** A tab on one task, typically a sub-agent: what it was given, thought and wrote, and every tool call. */
	async openTask(id: number, preview = false): Promise<void> {
		const existing = this.tabs.find((t) => t.kind === "task" && t.task === id);
		if (existing) {
			if (!preview) this.keepTab(existing);
			return this.activate(existing);
		}
		// The tab is in front at once, unfilled (its conversation draws a skeleton), and goes if the task cannot be read.
		// Its agent is filled from what the tab was opened from, so that its label is not " #42" meanwhile.
		const from = this.active;
		const sub = this.subtasks.get(id);
		const tab = new Tab("task", sub?.agent ?? from?.agent ?? "", "");
		tab.task = id;
		tab.preview = preview;
		if (sub?.model) tab.model = sub.model;
		if (sub?.thinking) tab.reasoning = sub.thinking;
		const prev = tab.preview ? this.replaceablePreview() : undefined;
		if (prev) this.replacePreview(prev, tab);
		else this.tabs.push(tab);
		this.activate(tab);
		const data = await this.attempt(() => api.transcript(id));
		if (!data) {
			this.navHistory.removeTask(id);
			if (!this.tabs.includes(tab)) return;
			// Back to the tab it was opened from, not a neighbour.
			this.tabs.splice(this.tabs.indexOf(tab), 1);
			if (from && this.tabs.includes(from)) this.activate(from);
			else this.closeTab(tab);
			return;
		}
		if (!this.tabs.includes(tab)) return;
		const { task, entries } = data;
		tab.agent = task.agent;
		tab.session = task.session;
		tab.parent = task.parent;
		const model = data.model ?? task.meta.used?.model ?? task.meta.model;
		const thinking = data.thinking ?? task.meta.used?.thinking ?? task.meta.thinking;
		if (model) tab.model = model;
		if (thinking) tab.reasoning = thinking;
		// What it follows live starts once the transcript is in: an event during the fetch is in the transcript already.
		tab.baseDepth = task.depth;
		tab.roots.add(id);
		const who = task.kind === "subagent" ? `sub-agent of ${task.agent}` : task.kind === "delegate" ? `${task.agent}, on a task from ${task.meta.chain?.at(-1) ?? "another agent"}` : task.kind === "thread" ? `${task.agent} (${task.session}), ${threadFrom(task.meta.from, task.agent)}` : task.agent;
		const live = task.status === "running" || task.status === "pending";
		const spec = [model, thinking ? `reasoning ${thinking}` : ""].filter(Boolean).join(" · ");
		tab.note(`${who} · task #${id}${task.parent !== undefined ? ` · started by task #${task.parent}` : ""} · ${task.status}`, "muted", { lines: [...(spec ? [{ text: spec }] : []), { text: "This tab shows the task's work and is read-only." }] });
		if (entries.length) {
			const built = transcriptItems(entries, {
				taskId: id,
				agent: task.agent,
				live,
				startedAt: task.started ?? task.created,
				finishedAt: task.finished,
				ms: task.meta.stats?.ms,
			});
			let lastWork: Of<"work"> | undefined;
			let lastAnswer: Of<"answer"> | undefined;
			for (const item of built) {
				const added = tab.add(item);
				if (added.t === "work") {
					lastWork = added;
					lastAnswer = undefined;
					for (const part of added.parts) this.holders.set(part, added);
				} else if (added.t === "answer") {
					lastAnswer = added;
				} else {
					lastWork = undefined;
					lastAnswer = undefined;
				}
			}
			if (live) {
				if (lastWork) {
					tab.work = lastWork;
					tab.toolCalls = lastWork.parts.filter((p) => p.p === "tool").length;
				}
				if (lastAnswer) {
					tab.said = { task: id, item: lastAnswer };
					tab.streamed.add(id);
				}
			} else if (lastAnswer && task.meta.stats) {
				lastAnswer.stats = task.meta.stats;
			}
		} else {
			tab.add({ t: "user", text: task.prompt, from: "task" });
			if (task.result && !silent(task.result)) tab.add({ t: "answer", task: id, agent: task.agent, text: task.result, live: false, ...(task.meta.stats ? { stats: task.meta.stats } : {}), at: task.finished ?? task.created });
		}
		if (live) {
			tab.running.add(id);
			tab.startedAt = task.started ?? Date.now();
		} else tab.add({ t: "divider", text: taskSummary(task.status, task.meta.stats, task.error) });
		tab.loaded = true;
		tab.touch();
		this.touch();
	}

	async openEvents(filter?: string): Promise<void> {
		if (this.waitingForDaemon) return;
		let tab = this.tabs.find((t) => t.kind === "events");
		if (!tab) {
			tab = new Tab("events", "events", "");
			tab.loaded = true;
			if (filter !== undefined) tab.logFilter = filter;
			this.tabs.push(tab);
			// The tab is in front at once; its lines come when the daemon answers.
			this.activate(tab);
			await this.fillEvents(tab);
			return;
		}
		if (filter !== undefined) {
			tab.logFilter = filter;
			tab.touch();
		}
		this.activate(tab);
	}

	/** Open the conversation a board belongs to (or the active/main one for a global board) and select that board in the side panel. */
	async openBoard(board: BoardBrief): Promise<void> {
		const agent = board.scope === "global" ? (this.active?.kind === "chat" ? this.active.agent : this.mainId()) : board.agent;
		const session = board.scope === "local" ? board.session : board.scope === "agent" ? "main" : this.active?.kind === "chat" ? this.active.session : "main";
		await this.openTab(agent, session);
		const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
		if (tab) {
			tab.boardPicked = board.id;
			tab.touch();
			void this.refreshBoards(tab);
		}
		this.setCodeView("board");
		this.open("code");
	}

	/** Ask the daemon for the log's last events: what came live meanwhile stays after them. */
	async fillEvents(tab: Tab): Promise<void> {
		tab.logLoading = true;
		tab.logError = undefined;
		tab.touch();
		try {
			const past = (await api.events(undefined, 300)).reverse().filter((e) => !/\/(delta|thinking|message)$/.test(e.topic));
			// The log comes newest first from the daemon; here the newest is at the bottom.
			if (past.length > 1 && past[0].id > past[past.length - 1].id) past.reverse();
			const seen = new Set(past.map((e) => e.id));
			tab.log = [...past, ...tab.log.filter((e) => !seen.has(e.id))];
		} catch (e) {
			tab.logError = errText(e);
		}
		tab.logLoading = false;
		tab.touch();
	}

	/**
	 * Close a tab. It only closes the view: the conversation goes on and stays in the side bar, and the
	 * daemon keeps the list of tabs. Any tab may close, an agent's main conversation's and the last one
	 * too; the window then shows that no tab is open. What was typed and not sent comes back when the
	 * conversation opens again. A question or approval it waits for moves to another tab, where its
	 * dialog and its "!" are; the last tab keeps one, since there would be nowhere to answer it.
	 */
	closeTab(tab: Tab): void {
		if (!this.tabs.includes(tab)) return;
		if (tab.approvals.size && this.tabs.length === 1) return this.flash(`${tab.kind === "chat" ? tab.agent : "This tab"} is waiting for your answer here. Answer first, then close the tab.`, "warn", 6000);
		this.shut([tab]);
	}

	/**
	 * Close several tabs at once, as the tab bar's menu and the palette ask: the others than `from`, those
	 * to its right, or all of them. A tab that waits for an answer
	 * stays open, and the owner is told why: what is asked keeps its place.
	 */
	closeTabs(which: "others" | "right" | "all", from: Tab | undefined = this.active): void {
		// Of the tab's group, as in VS Code: the other groups keep theirs.
		const row = this.siblings(from);
		const at = from ? row.indexOf(from) : -1;
		if ((which === "others" || which === "right") && at < 0) return;
		const chosen = row.filter((t, i) => (which === "others" ? t !== from : which === "right" ? i > at : true));
		const shut = chosen.filter((t) => !t.approvals.size);
		const kept = chosen.length - shut.length;
		// The tab the menu was opened on comes to the front when the one in front closes, as in VS Code.
		this.shut(shut, which === "others" || which === "right" ? from : undefined);
		if (kept) this.flash(`${plural(kept, "tab")} stayed open because ${kept === 1 ? "it is" : "they are"} waiting for your answer.`, "warn", 6000);
	}

	/** Moves a conversation tab to a new window on the same environment, transferring unsent draft state and any live local terminal. */
	async moveTabToNewWindow(tab: Tab): Promise<void> {
		if (tab.kind !== "chat" || typeof bridge.newWindow !== "function") return;
		if (!this.tabs.includes(tab)) return;
		const draft = draftOf(tab);
		const ok = await this.attempt(async () => {
			await bridge.newWindow!({
				host: this.service.host ?? null,
				tab: { agent: tab.agent, session: tab.session },
				moveFrom: true,
				...(draft ? { draft } : {}),
			});
			return true;
		});
		if (!ok) return;
		this.shut([tab], undefined, { detach: true });
	}

	/**
	 * A tab of this window is picked up. A conversation's is told to the main process, with its draft, so that another
	 * window can take it or it can be torn off into a window of its own; the drag itself carries nothing of it.
	 */
	startTabDrag(tab: Tab): void {
		this.startDrag(tab.item);
		if (tab.kind !== "chat" || typeof bridge.tabDrag !== "function") return;
		const draft = draftOf(tab);
		void bridge.tabDrag({ tab: { agent: tab.agent, session: tab.session }, ...(draft ? { draft } : {}) }).catch(() => {});
	}

	/**
	 * The drag of a tab of this window ended. Where nothing took it (`outside`), the main process tears it off when it was let go
	 * outside every window: the tab then lives in a window of its own, and goes from this one. `x` and `y` are where it ended on the screen.
	 */
	async endTabDrag(tab: Tab, outside: boolean, x: number, y: number): Promise<void> {
		// A drop this window took is never one outside it, whatever the drag's end says.
		if (this.tookDrop) outside = false;
		this.endDrag();
		if (typeof bridge.tabDragEnd !== "function") return;
		const alone = this.tabs.length === 1;
		const torn = await bridge.tabDragEnd({ outside: outside && tab.kind === "chat", alone, x, y }).catch(() => false);
		if (torn && this.tabs.includes(tab)) this.shut([tab], undefined, { detach: true });
	}

	/** A tab or a pane of this window is picked up: the groups show where it can go, and the app's browser page steps aside. */
	startDrag(item: string): void {
		this.tookDrop = false;
		// After the drag has begun: what is drawn over the window for it must not be there while the page starts the drag.
		window.clearTimeout(this.dragTimer);
		this.dragTimer = window.setTimeout(() => ((this.dragging = item), this.touch()));
	}

	endDrag(): void {
		window.clearTimeout(this.dragTimer);
		if (this.dragging === undefined) return;
		this.dragging = undefined;
		this.touch();
	}

	/** Mark a dragged tab as dropped inside this window (e.g. onto a composer) so it is not torn off into a new window. */
	markDrop(): void {
		this.tookDrop = true;
		this.endDrag();
	}

	/** Enrich a conversation reference with known title and last activity, then attach it to `tab`. */
	addReference(tab: Tab, ref: { agent: string; session: string; title?: string; last?: number }): boolean {
		const conv = this.convOf(ref.agent, ref.session);
		const title = ref.title?.trim() || (conv ? this.titleOf(ref.agent, ref.session) : ref.session);
		const last = ref.last ?? conv?.last;
		return tab.addReference({
			agent: ref.agent,
			session: ref.session,
			...(title ? { title } : {}),
			...(last !== undefined ? { last } : {}),
		});
	}

	addReferences(tab: Tab, refs: ReadonlyArray<{ agent: string; session: string; title?: string; last?: number }>): number {
		let added = 0;
		for (const r of refs) if (this.addReference(tab, r)) added++;
		return added;
	}

	/**
	 * Handle pasted clipboard text in a composer: if it consists solely of `pine://conversation/...` URL(s),
	 * add valid references as chips and return `true` so default text paste is prevented.
	 */
	pasteReferences(tab: Tab, text: string): boolean {
		const live = parseLiveShareLink(text);
		if (live) {
			void this.redeemLiveShare(text.trim());
			return true;
		}
		const parsed = parseReferenceUrls(text);
		if (!parsed) return false;
		const added = this.addReferences(tab, parsed);
		if (!added) {
			if (parsed.every((r) => isUntrustedSession(r.session))) this.flash("Incognito conversations cannot be referenced.", "warn", 4000);
			else if (parsed.every((r) => r.agent === tab.agent && r.session === tab.session)) this.flash("A conversation cannot reference itself.", "muted", 3000);
		}
		return true;
	}

	private async conversationLinkService(): Promise<string> {
		if (this.serviceHost) {
			const proto = /^(?:localhost|127\.0\.0\.1)(?::|$)/i.test(this.serviceHost) ? "http" : "https";
			return `${proto}://${this.serviceHost}`;
		}
		if (typeof bridge.access === "function") {
			const state = await Promise.resolve(bridge.access()).catch(() => undefined);
			if (state?.service) return state.service;
		}
		return OFFICIAL_SERVICE;
	}

	async copyReference(agent: string, session: string): Promise<void> {
		if (isUntrustedSession(session)) return;
		const service = await this.conversationLinkService();
		await this.copyText(conversationLink({ agent, session }, service), "Copied the conversation link.");
	}

	referenceHere(refs: ReadonlyArray<{ agent: string; session: string }>): number {
		const tab = this.active;
		if (!tab || tab.kind !== "chat") return 0;
		const added = this.addReferences(tab, refs);
		if (added) this.ask_("focus-input");
		return added;
	}

	/** Conversations available for `@` completion in `tab`, sorted recent-first (excluding self; `~u` marked untrusted). */
	referenceCandidates(tab: Tab, query: string): ReferenceCandidate[] {
		const q = query.trim().toLowerCase();
		const out: ReferenceCandidate[] = [];
		for (const [agent, list] of this.conversations) {
			for (const c of list) {
				if (agent === tab.agent && c.session === tab.session) continue;
				const title = this.titleOf(agent, c.session);
				if (q) {
					const hit =
						title.toLowerCase().includes(q) ||
						c.session.toLowerCase().includes(q) ||
						agent.toLowerCase().includes(q);
					if (!hit) continue;
				}
				out.push({
					agent,
					session: c.session,
					title,
					last: c.last,
					untrusted: isUntrustedSession(c.session),
				});
			}
		}
		out.sort((a, b) => b.last - a.last || a.title.localeCompare(b.title));
		return out;
	}

	private clearPreviews(agent?: string): void {
		const count = this.conversationPreviews.size;
		if (!agent) this.conversationPreviews.clear();
		else for (const key of this.conversationPreviews.keys()) if (key.startsWith(`${agent}:`)) this.conversationPreviews.delete(key);
		if (this.conversationPreviews.size !== count) PREVIEWS.touch();
	}

	private invalidatePreview(agent: string, session: string): void {
		const key = conversationKey(agent, session);
		const cached = this.conversationPreviews.get(key);
		if (!cached) return;
		this.conversationPreviews.delete(key);
		// A card still waiting for its first answer won't see a change in readiness.
		if (cached.loading) void this.loadConversationPreview(agent, session);
		PREVIEWS.touch();
	}

	/** Current preview data for `(agent, session)`: prefers live open tab, falls back to lazy cache. */
	conversationPreview(agent: string, session: string): ConversationPreviewData | undefined {
		const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session && t.loaded);
		if (tab) {
			const last = this.convOf(agent, session)?.last;
			const cached = this.tabPreviews.get(tab);
			if (cached && cached.v === tab.v && cached.stream === tab.streamModel.v && cached.data.last === last) return cached.data;
			const data = buildPreviewFromTab(tab, this.openQuestions(tab)?.asked, last);
			this.tabPreviews.set(tab, { v: tab.v, stream: tab.streamModel.v, data });
			return data;
		}
		return this.conversationPreviews.get(`${agent}:${session}`);
	}

	/** Lazily fetches and caches transcript preview data for `(agent, session)` (no-op if open tab or already cached). */
	async loadConversationPreview(agent: string, session: string): Promise<ConversationPreviewData> {
		const key = `${agent}:${session}`;
		const existing = this.conversationPreview(agent, session);
		if (existing) return existing;
		if (SPARING) {
			// Its tab is about to be read, or being read: that says it too, and is not asked twice. It goes before the others.
			const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session && !t.loaded && t.held);
			const read = tab && this.toRead.get(tab);
			if (tab && read) this.toRead = new Map([[tab, read], ...this.toRead]);
			if (tab) return { loading: true, messages: [], totalMessages: 0 };
		}
		// The loading entry is also the request token: invalidating it retires this read.
		const loading: ConversationPreviewData = { loading: true, messages: [], totalMessages: 0 };
		this.conversationPreviews.set(key, loading);
		let preview: ConversationPreviewData;
		try {
			const [tasks, todos] = await Promise.all([
				api.history(agent, session, 60),
				api.todos(agent, session).catch(() => [] as Todo[]),
			]);
			if (this.conversationPreviews.get(key) !== loading) return loading;
			const hasRunning = tasks.some((t) => isConversationTurn(t) && t.status === "running");
			const liveRes = hasRunning ? await api.live(agent, session).catch(() => undefined) : undefined;
			if (this.conversationPreviews.get(key) !== loading) return loading;
			preview = buildPreviewFromHistory(tasks, this.convOf(agent, session), liveRes?.events, todos);
		} catch {
			if (this.conversationPreviews.get(key) !== loading) return loading;
			const conv = this.convOf(agent, session);
			preview = conv
				? { messages: [], totalMessages: 0, ...(conv.last ? { last: conv.last } : {}) }
				: { missing: true, messages: [], totalMessages: 0 };
		}
		this.conversationPreviews.set(key, preview);
		// Hovering down a long sidebar shouldn't retain sixty turns for every row ever visited.
		if (this.conversationPreviews.size > 64) {
			for (const [oldest, data] of this.conversationPreviews) {
				if (!data.loading && oldest !== key) this.conversationPreviews.delete(oldest);
				if (this.conversationPreviews.size <= 64) break;
			}
		}
		PREVIEWS.touch();
		return preview;
	}

	/** Cached explanation of what created an ephemeral `_t...` session, for the sidebar chip tooltip. */
	ephemeralOriginOf(agent: string, session: string): string | undefined {
		return this.ephemeralMeta.get(`${agent}:${session}`)?.origin;
	}

	/** Lazily fetch origin, task count, and real activity timestamp for an ephemeral `_t...` session (and drop stale background tabs whose session is gone). */
	loadEphemeralOrigin(agent: string, session: string): void {
		if (!session.startsWith("_t")) return;
		const key = `${agent}:${session}`;
		const existing = this.ephemeralMeta.get(key);
		if ((existing?.origin && existing.tasks > 0) || this.ephemeralOriginPending.has(key)) return;
		this.ephemeralOriginPending.add(key);
		const epoch = this.loadEpoch;
		void (async () => {
			try {
				const rows = await api.history(agent, session, 50).catch(() => undefined);
				if (epoch !== this.loadEpoch) return;
				if (rows) {
					if (rows.length === 0) {
						const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
						if (tab && !tab.running.size && !this.busy.has(tab.key)) this.closeTab(tab);
						return;
					}
					const turns = rows.filter(isConversationTurn);
					const first = turns.at(-1) ?? rows.at(-1)!;
					const prev = this.ephemeralMeta.get(key);
					const last = Math.max(prev?.last ?? 0, ...rows.map((r) => r.created));
					this.ephemeralMeta.set(key, {
						origin: prev?.origin ?? describeEphemeral(first),
						last,
						tasks: Math.max(prev?.tasks ?? 0, turns.length || rows.length),
					});
					this.touch();
					return;
				}
				const match = /^_t(\d+)$/.exec(session);
				if (match) {
					const found = await api.taskRecord(Number(match[1])).catch(() => undefined);
					if (epoch !== this.loadEpoch) return;
					if (found && found.agent === agent && found.session === session) {
						const prev = this.ephemeralMeta.get(key);
						this.ephemeralMeta.set(key, {
							origin: prev?.origin ?? describeEphemeral(found),
							last: Math.max(prev?.last ?? 0, found.created),
							tasks: Math.max(prev?.tasks ?? 0, 1),
						});
						this.touch();
					}
				}
			} finally {
				if (epoch === this.loadEpoch) this.ephemeralOriginPending.delete(key);
			}
		})();
	}

	/** Live + cached attention items for `(agent, session)`, sorted highest-priority first. */
	previewAttention(agent: string, session: string): PreviewAttentionItem[] {
		const key = `${agent}:${session}`;
		const preview = this.conversationPreview(agent, session);
		const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
		return buildPreviewAttention({
			key,
			tab,
			preview,
			questions: tab ? this.openQuestions(tab)?.asked : preview?.openQuestions,
			endedFailed: this.ended.get(key) === "failed",
			busy: (this.busy.get(key)?.size ?? 0) > 0 || Boolean(tab?.busy),
			busySince: this.busySince.get(key) ?? (tab?.startedAt || undefined),
			subtasks: this.subtasksOf(agent, session),
		});
	}

	/** Unsent composer draft summary for `(agent, session)` (open tab or closed-tab persisted draft), for hover previews. */
	previewDraft(agent: string, session: string): PreviewDraft | undefined {
		const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
		const src = tab ? (tab.hasDraft ? tab : undefined) : this.envDrafts().get(`${agent}:${session}`);
		if (!src || !hasDraftContent(src)) return undefined;
		const text = src.draft.trim() || src.stashes?.[0]?.draft?.trim() || "";
		return {
			text,
			...(src.attachments?.length ? { attachments: src.attachments.length } : {}),
			...(src.quotes?.length ? { quotes: src.quotes.length } : {}),
			...(src.references?.length ? { references: src.references.length } : {}),
			...(src.designRefs?.length ? { designRefs: src.designRefs.length } : {}),
			...(src.stashes?.length ? { stashes: src.stashes.length } : {}),
		};
	}

	/** Compact non-redundant footer metadata for `(agent, session)`. */
	previewMetadata(agent: string, session: string, opts?: { hideContextLabel?: boolean }): PreviewMetadata {
		const conv = this.convOf(agent, session);
		const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
		const worktree = conv?.worktree ?? tab?.worktree;
		const folder = conv?.folder ?? tab?.folder;
		const git = worktree ? this.worktreeGit(agent, session) : folder ? this.folderGit(folder) : undefined;
		const preview = this.conversationPreview(agent, session);
		const messageCount = preview && !preview.loading && !preview.missing ? preview.totalMessages : undefined;
		const effectiveConv: Conversation | undefined =
			conv ?? (tab ? { session, tasks: 0, last: 0, pinned: false, open: true, worktree: tab.worktree, folder: tab.folder, model: tab.model } : undefined);
		const defaultModel = this.agent(agent)?.model;
		return buildPreviewMetadata({ conv: effectiveConv, git, defaultModel, messageCount, hideContextLabel: opts?.hideContextLabel });
	}

	private dragTimer?: number;
	/** The drag under way was let go on this window, which took it (App.tsx, `landed`). */
	private tookDrop = false;

	/** A tab dragged in this window was let go on it, and it took the drop. */
	tookTheDrop(): void {
		this.tookDrop = true;
		this.endDrag();
	}

	/**
	 * A tab of another window was let go on this one: before a tab of a group, at the end of one, or at one of its edges.
	 * It is asked for, and opened here with its draft.
	 */
	async dropTab(to: { group: string; before?: string; edge?: dock.Edge; window?: boolean }): Promise<void> {
		this.tabDragIn = false;
		this.touch();
		if (typeof bridge.tabDrop !== "function") return;
		const got = await bridge.tabDrop().catch(() => undefined);
		if (!got?.tab) return;
		const { agent, session } = got.tab;
		const key = `${agent}:${session}`;
		let tab = this.tabs.find((t) => t.kind === "chat" && t.key === key);
		const draft = got.draft;
		if (tab) {
			// Open here already: the draft comes along only where this one has none.
			if (draft && !(tab.draft.trim() || tab.attachments.length || tab.quotes.length || tab.references.length)) ((tab.draft = draft.draft), (tab.attachments = draft.attachments), (tab.quotes = draft.quotes ?? []), (tab.references = draft.references ?? []), tab.touchDraft(), tab.touch());
		} else {
			if (draft) {
				this.envDrafts().set(key, { draft: draft.draft, attachments: draft.attachments, quotes: draft.quotes ?? [], references: draft.references ?? [], at: Date.now() });
				this.draftsV++;
				this.persistDraftsNow();
			}
			await this.openTab(agent, session, true, false);
			tab = this.tabs.find((t) => t.kind === "chat" && t.key === key);
			if (!tab) return;
			const dropped = tab;
			void this.fill(dropped).then(() => {
				if (this.tabs.includes(dropped)) void this.refreshConversations(dropped.agent);
			});
		}
		if (!dock.findGroup(this.dock, to.group)) this.activate(tab);
		else if (to.edge && to.window) this.splitWindow(tab.item, to.edge);
		else if (to.edge) this.splitGroup(tab.item, to.group, to.edge);
		else this.putInGroup(tab.item, to.group, to.before);
		// What it was asked and nobody answered yet is shown here now.
		const asks = await api.approvals().catch(() => [] as Approval[]);
		for (const req of asks) if (this.tabFor(req) === tab && this.tabs.includes(tab)) this.takeAsk(tab, req, false);
	}

	/** A tab of this window was dropped on another window, which has the conversation now. A window left with no tab closes, as in a browser. */
	private tabGone(key: string): void {
		const tab = this.tabs.find((t) => t.kind === "chat" && t.key === key);
		if (!tab) return;
		this.shut([tab], undefined, { detach: true });
		if (!this.tabs.length && typeof bridge.closeWindow === "function") void bridge.closeWindow().catch(() => {});
	}

	/** Opens a conversation directly in a new window on the same environment. */
	async openConversationInNewWindow(agent: string, session: string): Promise<void> {
		if (typeof bridge.newWindow !== "function") return;
		await this.attempt(() =>
			bridge.newWindow!({
				host: this.service.host ?? null,
				tab: { agent, session },
			}),
		);
	}

	/** Whether a tab belongs to the agents currently shown in the side bar's scope. */
	private inCurrentSpace(tab: Tab): boolean {
		return (tab.kind === "chat" || tab.kind === "task") && inScope(this.scope, tab.agent);
	}

	/**
	 * The fallback tab to bring to the front after the active tab closed or was removed when back history holds no
	 * open tab. Prefers the most recently active remaining tab (staying inside the side bar's agent scope when
	 * narrowed), then the neighbour/front tab.
	 */
	private nextAfterClose(holder: dock.Group | undefined): { tab?: Tab; reveal: boolean } {
		const same = holder ? dock.findGroup(this.dock, holder.id) : undefined;
		const fronts = dock.groupsOf(this.dock).map((g) => this.tabOf(g.front)).filter((t): t is Tab => Boolean(t));
		const sameFront = this.tabOf(same?.front);
		if (this.scope.length) {
			for (let i = this.recentTabs.length - 1; i >= 0; i--) {
				const t = this.recentTabs[i];
				if (this.tabs.includes(t) && this.inCurrentSpace(t)) return { tab: t, reveal: true };
			}
			const inSpace = (t: Tab | undefined): t is Tab => Boolean(t && this.inCurrentSpace(t));
			const nextInSpace =
				(inSpace(sameFront) ? sameFront : undefined) ??
				same?.items.map((i) => this.tabOf(i)).find(inSpace) ??
				fronts.find(inSpace) ??
				this.tabs.find(inSpace);
			if (nextInSpace) return { tab: nextInSpace, reveal: true };
			const fallback = sameFront ?? same?.items.map((i) => this.tabOf(i)).find(Boolean) ?? fronts[0] ?? this.tabs[0];
			return { tab: fallback, reveal: false };
		}
		for (let i = this.recentTabs.length - 1; i >= 0; i--) {
			const t = this.recentTabs[i];
			if (this.tabs.includes(t)) return { tab: t, reveal: true };
		}
		const next = sameFront ?? same?.items.map((i) => this.tabOf(i)).find(Boolean) ?? fronts[0] ?? this.tabs[0];
		return { tab: next, reveal: true };
	}

	private removeFromDock(tabs: Tab[]): { holder: ReturnType<typeof dock.groupHolding>; wasActive: boolean } {
		const wasActive = Boolean(this.active && tabs.includes(this.active));
		const holder = wasActive && this.active ? dock.groupHolding(this.dock, this.active.item) : undefined;
		this.tabs = this.tabs.filter((t) => !tabs.includes(t));
		if (this.chatLast && tabs.includes(this.chatLast)) this.chatLast = undefined;
		this.recentTabs = this.recentTabs.filter((t) => this.tabs.includes(t));
		for (const tab of tabs) this.dock = dock.remove(this.dock, tab.item);
		return { holder, wasActive };
	}

	private restoreAfterClose(holder: ReturnType<typeof dock.groupHolding>, wasActive: boolean, front?: Tab, updateBadge = false): void {
		if (front && this.tabs.includes(front) && this.active !== front) this.activate(front);
		else if (wasActive) {
			const prev = this.rewindToOpenNav();
			if (prev) this.activateNavTab(prev.entry, prev.tab);
			else {
				const { tab: next, reveal } = this.nextAfterClose(holder);
				if (next) this.activate(next, { reveal });
				else ((this.active = undefined), this.saveTabs(), this.touch(), this.badge());
			}
		} else {
			this.saveTabs();
			this.touch();
			if (updateBadge) this.badge();
		}
	}

	private teardownTabs(tabs: Tab[], detach: boolean): void {
		for (const tab of tabs) {
			this.readAloudHooks?.onTabClosed(tab);
			if (tab.computerUse) {
				tab.computerUse = undefined;
				this.computerFloatDismissed.delete(tab.key);
			}
			if (tab.kind !== "chat") continue;
			if (!detach) {
				if (tab.draftSetup) {
					if (tab.draftSetup.browserUsed || tab.design.pins.length > 0 || tab.design.selection) {
						void api.browserClose(tab.agent, tab.session).catch(() => {});
					}
					this.navHistory.removeSession(tab.agent, tab.session);
					continue;
				}
				if (tab.hasDraft) {
					this.envDrafts().set(tab.key, { draft: tab.draft, attachments: tab.attachments, quotes: tab.quotes, references: tab.references, designRefs: tab.designRefs, stashes: tab.stashes, at: Date.now() });
					this.draftsV++;
					this.persistDraftsNow();
				} else if (this.envDrafts().delete(tab.key)) {
					this.draftsV++;
					this.persistDraftsNow();
				}
				// The conversation's terminal ends with its last tab.
				if (!this.tabs.some((t) => t.kind === "chat" && t.key === tab.key)) void bridge.termClose(tab.key).catch(() => {});
				// What a conversation was subscribed to on its own ends when its tab closes (not for an agent's main one).
				if (tab.session !== "main") {
					void api
						.closeSession(tab.agent, tab.session)
						.then((r) => r.unsubscribed.length && this.flash(`Closed ${tab.agent} · ${tab.session}: ${plural(r.unsubscribed.length, "subscription")} to ${r.unsubscribed.join(", ")} ended with it.`, "muted", 6000))
						.catch(() => {});
				}
			}
		}
		this.syncComputerFloat();
		for (const tab of tabs) tab.approvals.clear();
		for (const agent of new Set(tabs.filter((t) => t.kind === "chat").map((t) => t.agent))) if (this.agent(agent)) void this.refreshConversations(agent);
	}

	private shut(tabs: Tab[], front?: Tab, options?: { detach?: boolean }): void {
		if (!tabs.length) return;
		if (this.designFullscreen && this.codeTab && tabs.includes(this.codeTab)) this.designFullscreen = false;
		const detach = options?.detach === true;
		const { holder, wasActive } = this.removeFromDock(tabs);
		if (tabs.some((t) => t.kind === "settings")) {
			this.waitingSection = undefined;
			if (this.loadingWorkspace) this.settingsAgent = undefined;
		}
		this.teardownTabs(tabs, detach);
		this.restoreAfterClose(holder, wasActive, front);
	}

	/** Show an open approval or question in a tab's inline composer rail, with the tab's badge and OS alert when unfocused. */
	private takeAsk(tab: Tab, req: Approval, fresh: boolean): void {
		if (tab.approvals.has(req.id)) return;
		if (fresh) this.endWork(tab);
		tab.approvals.set(req.id, tab.add({ t: "approval", req, state: "open" }));
		if (fresh) {
			this.readAloudHooks?.onApproval(tab);
			const n = formatApprovalNotification(req, this.notificationContext(tab));
			this.attention(n.title, n.body, tab, n.options, req.agent);
			// Reveal a folded rail when a fresh request arrives, without yanking focus off another item already expanded.
			if (tab.dockFolded) {
				tab.dockFolded = false;
				tab.folded = undefined;
				if (!tab.dockOpen) tab.dockOpen = req.id;
			} else if (!tab.dockOpen) {
				tab.dockOpen = req.id;
			}
		}
		tab.touch();
		this.touch();
		this.badge();
	}

	cycle(by: number): void {
		const row = this.siblings(this.active);
		if (row.length < 2 || !this.active) return;
		this.activate(row[(row.indexOf(this.active) + by + row.length) % row.length]);
	}

	/** The agent something new is meant for when nobody said: the one of the tab in front, if that tab is an agent's. */
	agentInFront(): string | undefined {
		const t = this.active;
		return t && (t.kind === "chat" || t.kind === "task") && this.agent(t.agent) ? t.agent : undefined;
	}

	/** Which agent: the one that was named, the only one there is, or the one the owner picks from the list. */
	async whichAgent(title: string, named?: string): Promise<string | undefined> {
		if (named) return named;
		if (this.agents.length <= 1) return this.agents[0]?.id;
		return this.pick({ title, items: this.agents.map((x) => ({ value: x.id, label: x.id, about: x.description || x.model })), current: this.agentInFront() });
	}

	/** Deduplicated list of known project folders across conversations and git status (excluding internal `.pine/worktrees/` paths). */
	knownFolders(): string[] {
		const seen = new Map<string, number>();
		const note = (dir: string | undefined, at: number) => {
			if (!dir) return;
			const norm = dir.replace(/\\/g, "/");
			if (norm.includes("/.pine/worktrees/")) return;
			const prev = seen.get(dir) ?? -1;
			if (at > prev) seen.set(dir, at);
		};
		for (const list of this.conversations.values()) {
			for (const c of list) {
				if (c.worktree?.repo) note(c.worktree.repo, c.last ?? 0);
				else if (c.folder) note(c.folder, c.last ?? 0);
			}
		}
		for (const t of this.tabs) {
			if (t.kind !== "chat") continue;
			if (t.worktree?.repo) note(t.worktree.repo, t.createdAt);
			else if (t.folder) note(t.folder, t.createdAt);
		}
		for (const dir of this.gitFolders.keys()) note(dir, 0);
		return [...seen.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([dir]) => dir);
	}

	/** Pick a unique session name not already used by `agent`'s conversations or open tabs. */
	private freshSessionFor(agent: string): string {
		const taken = new Set<string>(["main"]);
		for (const c of this.conversations.get(agent) ?? []) taken.add(c.session);
		for (const t of this.tabs) if (t.kind === "chat" && t.agent === agent) taken.add(t.session);
		let name = sessionName();
		while (taken.has(name)) name = sessionName();
		return name;
	}

	/**
	 * Unified 100% lazy draft entry point. Opens a fresh unsent chat tab with in-memory `draftSetup`
	 * (zero daemon writes and zero Git mutations until the first prompt). Reuses an identical
	 * untouched blank draft by default so repeated `+ New conversation` / `⌘T` never stacks empty tabs.
	 */
	async openDraft(opts: DraftOptions = {}): Promise<Tab | undefined> {
		if (this.loadingWorkspace) return undefined;
		if (!this.agents.length) this.agents = await this.askAgents().catch(() => this.agents);
		const id = opts.agent ?? this.soleAgent()?.id ?? this.agentInFront() ?? (this.agent("main") ? "main" : this.agents[0]?.id);
		if (!id) return undefined;
		if (this.isPeerTarget(id)) {
			await this.openPeerChat(id);
			return undefined;
		}
		const loop = opts.loop;
		const folder = loop === "board-task" ? undefined : opts.folder !== undefined ? (opts.folder || undefined) : this.folderFilter;
		const worktree = opts.worktree;
		const base = opts.base;
		const zone = opts.zone && opts.zone !== "archive" ? opts.zone : undefined;
		if (opts.reuse !== false) {
			const matches = (t: Tab): boolean => {
				if (t.kind !== "chat" || !t.draftSetup || t.starting || t.drafted || t.items.length > 0 || t.busy) return false;
				if (t.draftSetup.browserUsed || t.design.pins.length > 0 || t.design.selection) return false;
				if (t.agent !== id) return false;
				if ((t.draftSetup.folder ?? undefined) !== folder) return false;
				if ((t.draftSetup.loop ?? undefined) !== loop) return false;
				if ((t.draftSetup.zone ?? undefined) !== zone) return false;
				if (opts.worktree !== undefined && t.draftSetup.worktree !== opts.worktree) return false;
				if (opts.base !== undefined && t.draftSetup.base !== opts.base) return false;
				return true;
			};
			const reusable = (this.active && matches(this.active) ? this.active : undefined) ?? this.tabs.find(matches);
			if (reusable) {
				if (opts.draft !== undefined && !reusable.draft.trim()) {
					reusable.draft = opts.draft;
					reusable.touchDraft();
					reusable.touch();
				}
				if (this.active !== reusable) this.activate(reusable);
				this.ask_("focus-input");
				return reusable;
			}
		}
		const session = this.freshSessionFor(id);
		const draftSetup: DraftSetup = {
			branches: [],
			worktree: worktree ?? false,
			...(base ? { base } : {}),
			...(loop ? { loop } : {}),
			...(zone ? { zone } : {}),
		};
		await this.openTab(id, session, true, true, { ...(folder ? { folder } : {}), draftSetup }, true);
		const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === id && t.session === session);
		if (!tab) return undefined;
		tab.draftSetup = draftSetup;
		if (opts.draft !== undefined) {
			tab.draft = opts.draft;
			tab.touchDraft();
		}
		if (folder) {
			await this.setDraftFolder(tab, folder, { worktree, base, validateBase: opts.validateBase });
		}
		tab.touch();
		this.touch();
		this.ask_("focus-input");
		return tab;
	}

	/** Switch which agent owns an unsent draft (no-op once the first prompt has been sent). */
	setDraftAgent(tab: Tab, agentId: string): void {
		if (tab.kind !== "chat" || !tab.draftSetup || tab.starting) return;
		const info = this.agent(agentId);
		if (!info || tab.agent === agentId) return;
		const oldAgent = tab.agent;
		const oldSession = tab.session;
		if (tab.draftSetup.browserUsed || tab.design.pins.length > 0 || tab.design.selection) {
			void api.browserClose(oldAgent, oldSession).catch(() => {});
			tab.draftSetup.browserUsed = false;
			tab.browserOpening = undefined;
			tab.browserState = undefined;
			tab.design = EMPTY_DESIGN;
		}
		tab.agent = agentId;
		tab.workspace = info.workspace;
		tab.model = undefined;
		tab.reasoning = undefined;
		tab.mode = undefined;
		tab.modelProblem = undefined;
		if (info.workspace) learnHome(info.workspace);
		const collision = this.tabs.some((t) => t !== tab && t.kind === "chat" && t.agent === agentId && t.session === tab.session) || (this.conversations.get(agentId) ?? []).some((c) => c.session === tab.session);
		if (collision) tab.session = this.freshSessionFor(agentId);
		this.navHistory.replaceChat(oldAgent, oldSession, tab.agent, tab.session);
		tab.touch();
		this.touch();
	}

	/** Set or clear the candidate folder on an unsent draft and run a read-only Git branch probe. */
	async setDraftFolder(tab: Tab, folder: string | null, opts?: { worktree?: boolean; base?: string; validateBase?: boolean }): Promise<void> {
		if (tab.kind !== "chat" || !tab.draftSetup || tab.starting) return;
		const seq = ++tab.draftProbeSeq;
		const setup = tab.draftSetup;
		if (!folder) {
			setup.folder = undefined;
			setup.repo = false;
			setup.repoRoot = undefined;
			setup.head = undefined;
			setup.detached = false;
			setup.branches = [];
			setup.probing = false;
			setup.worktree = false;
			setup.base = undefined;
			tab.folder = undefined;
			tab.repo = false;
			tab.draftProbe = undefined;
			tab.codeTick++;
			tab.touch();
			this.touch();
			return;
		}
		setup.folder = folder;
		setup.repo = undefined;
		setup.repoRoot = undefined;
		setup.head = undefined;
		setup.detached = false;
		setup.branches = [];
		setup.probing = true;
		setup.worktree = opts?.worktree ?? false;
		setup.base = opts?.base;
		tab.folder = folder;
		tab.repo = undefined;
		tab.codeTick++;
		tab.touch();
		this.touch();
		if (!SPARING) void this.refreshSkillsFor(tab);
		const run = (async () => {
			const probed: RepoBranches = await api.gitBranches(folder).catch((): RepoBranches => ({ repo: false, branches: [] }));
			if (!tab.draftSetup || tab.draftProbeSeq !== seq) return;
			tab.draftSetup.probing = false;
			tab.draftSetup.repo = probed.repo;
			tab.repo = probed.repo;
			tab.draftSetup.repoRoot = probed.root;
			tab.draftSetup.head = probed.head;
			tab.draftSetup.detached = probed.detached;
			tab.draftSetup.branches = probed.branches;
			if (probed.repo) {
				tab.draftSetup.worktree = opts?.worktree !== undefined ? opts.worktree : this.worktreeByDefault;
				const baseValid = !opts?.validateBase || !opts.base || opts.base === probed.head || probed.branches.includes(opts.base);
				tab.draftSetup.base = (baseValid ? opts?.base : undefined) ?? probed.head ?? probed.branches[0];
			} else {
				tab.draftSetup.worktree = false;
				tab.draftSetup.base = undefined;
			}
			tab.touch();
			this.touch();
			if (!SPARING && !this.hasSkillsFor(tab)) void this.refreshSkillsFor(tab);
		})();
		tab.draftProbe = run;
		await run;
	}

	/** Toggle Local vs. Worktree checkout mode on an unsent Git draft. */
	setDraftWorktree(tab: Tab, worktree: boolean): void {
		if (tab.kind !== "chat" || !tab.draftSetup?.repo || tab.starting) return;
		tab.draftSetup.worktree = worktree;
		if (worktree && !tab.draftSetup.base) tab.draftSetup.base = tab.draftSetup.head ?? tab.draftSetup.branches[0];
		tab.touch();
		this.touch();
		if (!SPARING && tab.folder && !this.hasSkillsFor(tab)) void this.refreshSkillsFor(tab);
	}

	/** Pick the base branch/ref for an unsent Git worktree draft. */
	setDraftBase(tab: Tab, base: string): void {
		if (tab.kind !== "chat" || !tab.draftSetup?.repo || tab.starting) return;
		tab.draftSetup.base = base;
		tab.touch();
		this.touch();
		if (!SPARING && tab.folder && tab.draftSetup.worktree && !this.hasSkillsFor(tab)) void this.refreshSkillsFor(tab);
	}

	/** Switch or clear the Goal / Swarm / Board task mode on an unsent draft. */
	setDraftLoop(tab: Tab, loop: DraftLoop | undefined): void {
		if (tab.kind !== "chat" || !tab.draftSetup || tab.starting) return;
		tab.draftSetup.loop = loop;
		tab.touch();
		this.touch();
	}

	/** Open the unified draft pre-configured for a Goal. */
	async openGoalDraft(opts?: Omit<DraftOptions, "loop">): Promise<Tab | undefined> {
		return this.openDraft({ ...opts, loop: "goal" });
	}

	/** Open the unified draft pre-configured for a Swarm. */
	async openSwarmDraft(opts?: Omit<DraftOptions, "loop">): Promise<Tab | undefined> {
		return this.openDraft({ ...opts, loop: "swarm" });
	}

	/** Open the unified draft pre-configured to post the first task on an agent's board. */
	async openBoardTaskDraft(opts?: Omit<DraftOptions, "loop">): Promise<Tab | undefined> {
		return this.openDraft({ ...opts, loop: "board-task" });
	}

	/**
	 * Folder and Git checkout context inherited from the active chat tab when starting a new tab
	 * via `⌘T` or tab-bar `+` (mirroring terminal `⌘T` cwd inheritance, with zero settings or
	 * cross-session memory). Returns `{}` when the active tab has no folder or is not a chat.
	 */
	private activeTabDraftContext(tab: Tab | undefined): Pick<DraftOptions, "folder" | "worktree" | "base"> {
		if (!tab || tab.kind !== "chat") return {};
		if (tab.draftSetup) {
			const { folder, worktree, base } = tab.draftSetup;
			if (!folder) return {};
			return { folder, worktree, ...(worktree && base ? { base } : {}) };
		}
		if (tab.worktree?.repo) {
			const prefix = tab.worktree.path.replace(/[\\/]+$/, "");
			const hasSub = Boolean(tab.folder && (tab.folder.startsWith(`${prefix}/`) || tab.folder.startsWith(`${prefix}\\`)));
			const folder = hasSub && tab.folder ? `${tab.worktree.repo.replace(/[\\/]+$/, "")}${tab.folder.slice(prefix.length)}` : tab.worktree.repo;
			return { folder, worktree: true, ...(tab.worktree.base ? { base: tab.worktree.base } : {}) };
		}
		if (tab.folder) return { folder: tab.folder, worktree: false };
		return {};
	}

	/**
	 * A new conversation: opens the unified lazy draft (scoped > active > main).
	 * When called without an explicit agent (`⌘T` / tab-bar `+`), inherits the active chat tab's
	 * folder and checkout mode (local vs. worktree + base) if it belongs to the target agent and
	 * stays within any active `folderFilter` (otherwise `openDraft` uses `folderFilter`).
	 */
	async newConversation(agent?: string): Promise<void> {
		if (agent) {
			await this.openDraft({ agent });
			return;
		}
		const front = this.active?.kind === "chat" ? this.active : undefined;
		const sole = this.soleAgent();
		const raw = front && (!sole || sole.id === front.agent) ? this.activeTabDraftContext(front) : {};
		const filter = this.folderFilter;
		const filterRoot = filter?.replace(/[\\/]+$/, "");
		const inFilter = !filter || Boolean(raw.folder && (raw.folder === filter || raw.folder.startsWith(`${filterRoot}/`) || raw.folder.startsWith(`${filterRoot}\\`)));
		const inherit = inFilter ? raw : {};
		await this.openDraft({ ...inherit, ...(inherit.base ? { validateBase: true } : {}) });
	}

	// ---- groups of conversations -----------------------------------------------------------------
	// The daemon keeps them (an agent's groups, which group each conversation is in, how the list is
	/** Count of self-initiated `folder` SSE echoes expected from `openFolder`, consumed 1-for-1 so external changes are never suppressed. */
	private ownFolderEvents = new Map<string, number>();

	private bumpOwnFolder(key: string, delta: number): void {
		const next = (this.ownFolderEvents.get(key) ?? 0) + delta;
		if (next > 0) this.ownFolderEvents.set(key, next);
		else this.ownFolderEvents.delete(key);
	}

	/** A conversation that works in a folder of the owner's: the one that already does, or a new one named after it (always a new one with `fresh`). */
	async openFolder(dir: string, named?: string, worktree: boolean | string = false, fresh = false): Promise<void> {
		const agent = await this.whichAgent(`Which agent works in ${worktree ? "a worktree of " : ""}${baseName(dir)}?`, named);
		if (!agent) return;
		// Only ask pine for an existing conversation in this folder when we would reuse one.
		if (!worktree && !fresh) {
			const have = (await api.folders(agent, dir).catch(() => [] as Array<{ session: string; folder: string }>))[0];
			if (have) return this.openTab(agent, have.session, true, true, { folder: have.folder });
		}
		const taken = new Set<string>(["main"]);
		for (const c of this.conversations.get(agent) ?? []) taken.add(c.session);
		for (const t of this.tabs) if (t.kind === "chat" && t.agent === agent) taken.add(t.session);
		let name = sessionName();
		while (taken.has(name)) name = sessionName();
		const key = `${agent}:${name}`;
		this.bumpOwnFolder(key, 1);
		let done: { folder?: string; repo?: boolean; needsBypass?: string } | undefined;
		let switchedToBypass = false;
		try {
			done = await api.setFolder(agent, name, dir);
		} catch (e) {
			this.bumpOwnFolder(key, -1);
			if (this.agent(agent)?.mode !== "bypass" && this.needsBypassForFolderError(e)) {
				const ok = await this.askBypassForFolder(agent, dir, errText(e));
				if (!ok) return;
				const switched = await this.attempt(() => api.setMode(agent, "bypass", name, false));
				if (!switched) return;
				switchedToBypass = true;
				this.bumpOwnFolder(key, 1);
				done = await this.attempt(() => api.setFolder(agent, name, dir));
				if (!done) {
					this.bumpOwnFolder(key, -1);
					await api.setMode(agent, null, name, false).catch(() => {});
					return;
				}
			} else {
				this.flash(errText(e), "bad");
				return;
			}
		}
		let made: WorktreeMade | undefined;
		if (worktree) {
			this.bumpOwnFolder(key, 1);
			made = await this.attempt(() => api.makeWorktree(agent, name, typeof worktree === "string" ? worktree : undefined));
			if (!made) this.bumpOwnFolder(key, -1);
		}
		const seed = made
			? { folder: made.folder ?? done.folder, repo: true, worktree: { branch: made.branch, base: made.base ?? "", path: made.path, repo: made.repo ?? done.folder ?? dir } }
			: { folder: done.folder, repo: done.repo };
		await this.openTab(agent, name, true, true, seed, true);
		if (this.active?.kind === "chat") {
			this.active.folderNeedsBypass = done.needsBypass;
			if (switchedToBypass) this.active.mode = "bypass";
			if (made) this.active.note(worktreeNote(made));
		}
	}

	/** A new conversation in a worktree: opens the unified lazy draft pre-filled with the active repo (or a chosen one) and worktree enabled. */
	async newInWorktree(): Promise<void> {
		const front = this.active?.kind === "chat" ? this.active : undefined;
		const activeDir = front?.worktree?.repo ?? (front?.folder && (front.repo || front.draftSetup?.repo) ? front.folder : undefined);
		const dir = activeDir ?? (await this.chooseFolder("Choose a repository for a new conversation in a worktree"));
		if (dir) await this.openDraft({ agent: activeDir ? front?.agent : undefined, folder: dir, worktree: true });
	}

	/** Per-conversation property generations so stale async follow-ups cannot overwrite newer model, reasoning, or mode changes. */
	private propGen = new Map<string, { write: number; follow: number }>();

	private propState(kind: "model" | "thinking" | "mode", agent: string, session: string): { write: number; follow: number } {
		const key = `${kind}:${agent}:${session}`;
		let state = this.propGen.get(key);
		if (!state) {
			state = { write: 0, follow: 0 };
			this.propGen.set(key, state);
		}
		return state;
	}

	/** What a conversation's tabs show of its model, as the daemon says now. */
	private async followModel(agent: string, session: string): Promise<void> {
		const epoch = this.loadEpoch;
		const gen = this.propState("model", agent, session);
		const follow = ++gen.follow;
		const write = gen.write;
		const res = await api.sessionModel(agent, session).catch(() => undefined);
		if (!res || epoch !== this.loadEpoch || gen.follow !== follow || gen.write !== write) return;
		for (const t of this.tabs) if (t.kind === "chat" && t.agent === agent && t.session === session) ((t.model = res.override), (t.modelProblem = res.modelProblem), t.touch());
		await this.refreshConversations(agent);
	}

	/** What a conversation's tabs show of its reasoning level, as the daemon says now. */
	private async followThinking(agent: string, session: string): Promise<void> {
		const epoch = this.loadEpoch;
		const gen = this.propState("thinking", agent, session);
		const follow = ++gen.follow;
		const write = gen.write;
		const res = await api.sessionThinking(agent, session).catch(() => undefined);
		if (!res || epoch !== this.loadEpoch || gen.follow !== follow || gen.write !== write) return;
		for (const t of this.tabs) if (t.kind === "chat" && t.agent === agent && t.session === session) ((t.reasoning = res.override), t.touch());
		await this.refreshConversations(agent);
	}

	/** What a conversation's tabs show of its mode, as the daemon says now. */
	private async followMode(agent: string, session: string): Promise<void> {
		const epoch = this.loadEpoch;
		const gen = this.propState("mode", agent, session);
		const follow = ++gen.follow;
		const write = gen.write;
		const res = await api.sessionMode(agent, session).catch(() => undefined);
		if (!res || epoch !== this.loadEpoch || gen.follow !== follow || gen.write !== write) return;
		for (const t of this.tabs) if (t.kind === "chat" && t.agent === agent && t.session === session) ((t.mode = res.override), (t.pauseNoted = false), t.touch());
		await this.refreshConversations(agent);
		await this.refreshTaints();
	}

	/** What a conversation's tabs and the side bar show of its folder and worktree, as the daemon says now. */
	private async followWorktree(agent: string, session: string): Promise<void> {
		await this.followWorktrees([{ agent, session }]);
	}

	/** Refreshes open tabs and sidebar rows for several conversations whose worktrees changed. */
	private async followWorktrees(items: Array<{ agent: string; session: string }>): Promise<void> {
		const epoch = this.loadEpoch;
		this.worktreeCache = undefined;
		const open = items.filter(({ agent, session }) => this.tabs.some((t) => t.kind === "chat" && t.agent === agent && t.session === session));
		await Promise.all(
			open.map(async ({ agent, session }) => {
				const [folder, tree] = await Promise.all([api.folder(agent, session).catch(() => undefined), api.worktree(agent, session).catch(() => undefined)]);
				if (epoch !== this.loadEpoch) return;
				const worktree = tree?.worktree ? { branch: tree.worktree.branch, base: tree.worktree.base, path: tree.worktree.path, repo: tree.worktree.repo } : undefined;
				for (const t of this.tabs)
					if (t.kind === "chat" && t.agent === agent && t.session === session) {
						if (folder) ((t.folder = folder.folder), (t.repo = folder.repo), (t.folderNeedsBypass = folder.needsBypass));
						if (tree) t.worktree = worktree;
						if (t.folder || t.worktree) t.nudge = undefined;
						t.codeTick++;
						t.touch();
						if (t === this.active && t.folder && !SPARING) void this.refreshSkillsFor(t);
					}
			}),
		);
		if (epoch !== this.loadEpoch) return;
		await Promise.all([...new Set(items.map((i) => i.agent))].map((agent) => this.refreshConversations(agent)));
		if (epoch === this.loadEpoch) void this.refreshGit(true);
	}

	/** Move a conversation into a worktree of its folder's repository. */
	async makeWorktree(tab: Tab, name?: string): Promise<void> {
		if (tab.kind !== "chat") return;
		this.keepTab(tab);
		if (tab.draftSetup) {
			if (tab.draftProbe) await tab.draftProbe;
			if (!tab.draftSetup?.folder || !tab.draftSetup.repo) return this.flash("This conversation has no git repository folder to make a worktree from. Open a folder for it first.", "bad");
			this.setDraftWorktree(tab, true);
			return;
		}
		if (!tab.folder) return this.flash("This conversation has no folder to make a worktree from. Open a folder for it first.", "bad");
		const made = await this.attempt(() => api.makeWorktree(tab.agent, tab.session, name));
		if (!made) return;
		await this.followWorktree(tab.agent, tab.session);
		tab.note(worktreeNote(made));
	}

	/** Refreshes the passive worktree/repo nudge for an unattached conversation. */
	private async followNudge(agent: string, session: string): Promise<void> {
		const showing = this.tabs.filter((t) => t.kind === "chat" && t.agent === agent && t.session === session);
		if (!showing.length) return;
		const res = await api.nudge(agent, session).catch(() => undefined);
		if (!res) return;
		for (const t of showing) {
			t.nudge = res.nudge ?? undefined;
			t.touch();
		}
	}

	/** Attach an existing linked git worktree to this conversation. */
	async adoptWorktree(tab: Tab, targetPath: string): Promise<void> {
		if (tab.kind !== "chat" || tab.busy) return;
		const adopted = await this.attempt(() => api.adoptWorktree(tab.agent, tab.session, targetPath));
		if (!adopted) return;
		for (const t of this.tabs) if (t.kind === "chat" && t.agent === tab.agent && t.session === tab.session) t.nudge = undefined;
		await this.followWorktree(tab.agent, tab.session);
		tab.note(`Attached worktree ${adopted.branch} (${tilde(adopted.path)}). Git diff, Code panel, and PR tracking are now linked to this conversation.`);
	}

	/** Dismiss the worktree/repo nudge for this conversation. */
	async dismissNudge(tab: Tab, paths?: string[]): Promise<void> {
		if (tab.kind !== "chat") return;
		for (const t of this.tabs) {
			if (t.kind === "chat" && t.agent === tab.agent && t.session === tab.session) {
				t.nudge = undefined;
				t.touch();
			}
		}
		this.touch();
		await api.dismissNudge(tab.agent, tab.session, paths).catch(() => undefined);
	}

	/** What can be done with a conversation's worktree: merge it, bring its base in, discard it; or make one. */
	async worktreeMenu(tab: Tab, read?: { worktree: WorktreeInfo | null }): Promise<void> {
		if (tab.kind !== "chat") return;
		if (tab.draftSetup) {
			if (tab.draftProbe) await tab.draftProbe;
			if (!tab.draftSetup?.repo) return this.flash("This conversation has no git repository folder to make a worktree from. Open a folder for it first.", "bad");
			const next = !tab.draftSetup.worktree;
			this.setDraftWorktree(tab, next);
			this.flash(next ? "This conversation will start in a worktree on your first message." : "This conversation will work directly in the folder.");
			return;
		}
		const w = (read ?? (await this.loadPick(`Worktree of ${tab.agent} · ${tab.session}`, () => api.worktree(tab.agent, tab.session))))?.worktree;
		if (w === undefined) return;
		if (!w) {
			const make = await this.pick({ title: "Work in a worktree?", items: [{ value: "make", label: "Make a worktree of this folder", about: "A separate checkout of the repository on a branch pine/<name>. Files of other conversations are not touched, and you merge it back when the work is done." }, { value: "no", label: "Cancel" }] });
			return make === "make" ? this.makeWorktree(tab) : undefined;
		}
		await this.runWorktreeMenu(tab.agent, tab.session, w, tab);
	}

	private async runWorktreeMenu(agent: string, session: string, w: WorktreeInfo, tab?: Tab): Promise<void> {
		const chosen = await this.pick(singleWorktreePicker(w));
		if (!chosen) return;
		await this.runWorktreeAction(agent, session, w, chosen as WorktreeAction, tab);
	}

	/** Executes one worktree action directly (merge, squash, update, commit, discard or keep), asking confirmation only on an unsafe discard. */
	async runWorktreeAction(agent: string, session: string, w: WorktreeInfo, chosen: WorktreeAction, tab?: Tab): Promise<boolean> {
		let discarded = false;
		if (chosen === "merge" || chosen === "squash") {
			const r = await this.attempt(() => api.mergeWorktree(agent, session, chosen));
			if (r) this.flash(`${plural(r.commits, "commit")} of ${w.branch} ${r.how === "squash" ? "squashed into" : "merged into"} ${w.base}${r.how === "ff" ? " (a fast-forward)" : ""}.`, "good");
		} else if (chosen === "update") {
			const r = await this.attempt(() => api.updateWorktree(agent, session));
			if (r) this.flash("conflicts" in r ? `${w.base} and the worktree both changed ${r.conflicts.join(", ")}, so nothing was merged. Ask the agent to merge ${w.base} and resolve the conflicts.` : r.merged === 0 ? `The worktree is already up to date with ${w.base}.` : `The worktree now has the ${plural(r.merged, "new commit")} from ${w.base}.`, "conflicts" in r ? "bad" : "good");
		} else if (chosen === "commit") {
			if (tab) await this.submit(tab, WORKTREE_COMMIT_PROMPT, "queue", true);
			else if (await this.attempt(() => api.prompt(agent, WORKTREE_COMMIT_PROMPT, session, undefined, "queue", undefined, undefined, !this.remote))) this.flash(`Asked ${this.titleOf(agent, session)} to commit.`, "muted", 4000);
		} else {
			if (chosen === "discard" && !worktreeSafeToDiscard(w)) {
				const sure = await this.pick({ title: `Delete ${w.branch} and everything in it?`, items: [{ value: "yes", label: "Delete it", about: `${plural(w.ahead, "commit")} not merged${w.dirty ? `, ${plural(w.dirty, "changed file")}` : ""}. This cannot be undone.`, tone: "bad" }, { value: "no", label: "Cancel" }] });
				if (sure !== "yes") return false;
			}
			const r = await this.attempt(() => api.discardWorktree(agent, session, chosen === "keep"));
			if (r) {
				discarded = true;
				const text = `The worktree is removed${chosen === "keep" ? `, but the branch ${w.branch} is kept` : ""}. This conversation works in ${r.folder ? tilde(r.folder) : "the agent's workspace"} again.`;
				if (tab) tab.note(text);
				else this.flash(text, "muted", 4000);
			}
		}
		await this.followWorktree(agent, session);
		return discarded;
	}

	/**
	 * Worktree actions for all selected worktree conversations: only the common denominator of what
	 * each selected worktree's chip offers. Operations run sequentially so merges/discards in the
	 * same repository do not race on git refs or locks.
	 */
	async worktreeSelected(): Promise<void> {
		const entries = this.selectedEntries();
		if (!entries.length || !entries.every((e) => Boolean(e.c.worktree))) return;
		if (entries.length === 1) {
			const [{ agent, c }] = entries;
			const open = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === c.session);
			if (open) return this.worktreeMenu(open);
			const w = (await this.loadPick(`Worktree of ${agent} · ${c.session}`, () => api.worktree(agent, c.session)))?.worktree;
			if (w === undefined) return;
			if (!w) {
				await this.refreshConversations(agent);
				return this.flash(`${this.titleOf(agent, c.session)} is no longer in a worktree.`, "bad");
			}
			return this.runWorktreeMenu(agent, c.session, w);
		}
		const loaded = await this.loadPick(plural(entries.length, "worktree"), () => Promise.all(entries.map(async (e) => ({ entry: e, worktree: (await api.worktree(e.agent, e.c.session)).worktree }))));
		if (!loaded) return;
		const missing = loaded.filter((x) => !x.worktree);
		if (missing.length) {
			await Promise.all([...new Set(entries.map((e) => e.agent))].map((agent) => this.refreshConversations(agent)));
			return this.flash(missing.length === 1 ? `${this.titleOf(missing[0].entry.agent, missing[0].entry.c.session)} is no longer in a worktree.` : `${plural(missing.length, "selected conversation")} are no longer in a worktree.`, "bad");
		}
		const list = loaded.map((x) => ({ agent: x.entry.agent, session: x.entry.c.session, w: x.worktree! }));
		const { title, items } = multiWorktreePicker(list.map((x) => x.w));
		const chosen = await this.pick({ title, items });
		if (!chosen) return;
		await this.runSelectedWorktreeAction(chosen as WorktreeAction, list);
	}

	/**
	 * Executes one common worktree action directly across the selected worktrees (from a context submenu,
	 * the selection bar dropdown, or the fallback picker). Only discarding unmerged/dirty worktrees asks
	 * for confirmation.
	 */
	async runSelectedWorktreeAction(chosen: WorktreeAction, loaded?: LoadedWorktree[]): Promise<void> {
		const list = loaded ?? (await this.loadSelectedWorktrees({ fresh: true }));
		if (!list?.length) return;
		if (list.length === 1) {
			const [{ agent, session, w }] = list;
			const open = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
			if (await this.runWorktreeAction(agent, session, w, chosen, open)) this.clearSelection();
			this.prefetchSelectedWorktrees();
			return;
		}
		const bases = [...new Set(list.map((x) => x.w.base))];
		const sameBase = bases.length === 1 ? bases[0] : undefined;
		const unsafe = list.map((x) => x.w).filter((w) => !worktreeSafeToDiscard(w));
		if (chosen === "merge" || chosen === "squash") {
			let done = 0;
			let totalCommits = 0;
			const failed: Array<{ branch: string; error: string }> = [];
			for (const item of list) {
				try {
					const r = await api.mergeWorktree(item.agent, item.session, chosen);
					done++;
					totalCommits += r.commits;
				} catch (e) {
					failed.push({ branch: item.w.branch, error: errText(e) });
				}
			}
			await this.followWorktrees(list);
			this.prefetchSelectedWorktrees();
			const verb = chosen === "squash" ? "Squashed" : "Merged";
			if (!failed.length) this.flash(`${verb} ${plural(done, "worktree")}${sameBase ? ` into ${sameBase}` : ""} (${plural(totalCommits, "commit")}).`, "good");
			else if (done) this.flash(`${verb} ${done} of ${list.length} worktrees. Failed: ${failed.map((f) => `${f.branch} (${f.error})`).join("; ")}`, "bad");
			else this.flash(`Could not ${chosen} the selected worktrees: ${failed.map((f) => `${f.branch} (${f.error})`).join("; ")}`, "bad");
		} else if (chosen === "update") {
			let updated = 0;
			const conflicts: Array<{ branch: string; files: string[] }> = [];
			const failed: Array<{ branch: string; error: string }> = [];
			for (const item of list) {
				try {
					const r = await api.updateWorktree(item.agent, item.session);
					if ("conflicts" in r) conflicts.push({ branch: item.w.branch, files: r.conflicts });
					else updated++;
				} catch (e) {
					failed.push({ branch: item.w.branch, error: errText(e) });
				}
			}
			await this.followWorktrees(list);
			this.prefetchSelectedWorktrees();
			if (!conflicts.length && !failed.length) this.flash(`Updated ${plural(updated, "worktree")}${sameBase ? ` from ${sameBase}` : ""}.`, "good");
			else {
				const parts: string[] = [];
				if (updated) parts.push(`Updated ${updated} of ${list.length} worktrees`);
				if (conflicts.length) parts.push(`Conflicts in ${conflicts.map((c) => `${c.branch} (${c.files.join(", ")})`).join("; ")}`);
				if (failed.length) parts.push(`Failed: ${failed.map((f) => `${f.branch} (${f.error})`).join("; ")}`);
				this.flash(`${parts.join(". ")}.`, "bad");
			}
		} else if (chosen === "commit") {
			let sent = 0;
			const failed: Array<{ branch: string; error: string }> = [];
			for (const item of list) {
				const open = this.tabs.find((t) => t.kind === "chat" && t.agent === item.agent && t.session === item.session);
				try {
					if (open) await this.submit(open, WORKTREE_COMMIT_PROMPT, "queue", true);
					else await api.prompt(item.agent, WORKTREE_COMMIT_PROMPT, item.session, undefined, "queue", undefined, undefined, !this.remote);
					sent++;
				} catch (e) {
					failed.push({ branch: item.w.branch, error: errText(e) });
				}
			}
			await Promise.all([...new Set(list.map((i) => i.agent))].map((agent) => this.refreshConversations(agent)));
			this.worktreeCache = undefined;
			if (!failed.length) this.flash(`Asked ${plural(sent, "conversation")} to commit.`, "muted", 4000);
			else this.flash(`Asked ${sent} of ${list.length} conversations to commit. Failed: ${failed.map((f) => `${f.branch} (${f.error})`).join("; ")}`, "bad");
		} else {
			if (chosen === "discard" && unsafe.length) {
				const totalAhead = unsafe.reduce((s, w) => s + w.ahead, 0);
				const totalDirty = unsafe.reduce((s, w) => s + w.dirty, 0);
				const detail = [totalAhead ? `${plural(totalAhead, "commit")} not merged` : "", totalDirty ? plural(totalDirty, "changed file") : ""].filter(Boolean).join(", ");
				const about = detail ? `${detail} across ${plural(unsafe.length, "worktree")}. This cannot be undone.` : `${plural(unsafe.length, "worktree")} may have unmerged work. This cannot be undone.`;
				const sure = await this.pick({
					title: `Delete ${plural(list.length, "worktree")} and everything in them?`,
					items: [
						{ value: "yes", label: `Delete ${plural(list.length, "worktree")}`, about, tone: "bad" },
						{ value: "no", label: "Cancel" },
					],
				});
				if (sure !== "yes") return;
			}
			const succeeded: Array<{ agent: string; session: string }> = [];
			const failed: Array<{ branch: string; error: string }> = [];
			for (const item of list) {
				try {
					const r = await api.discardWorktree(item.agent, item.session, chosen === "keep");
					succeeded.push({ agent: item.agent, session: item.session });
					const open = this.tabs.find((t) => t.kind === "chat" && t.agent === item.agent && t.session === item.session);
					if (open) open.note(`The worktree is removed${chosen === "keep" ? `, but the branch ${item.w.branch} is kept` : ""}. This conversation works in ${r.folder ? tilde(r.folder) : "the agent's workspace"} again.`);
				} catch (e) {
					failed.push({ branch: item.w.branch, error: errText(e) });
				}
			}
			await this.followWorktrees(list);
			if (!failed.length) this.clearSelection();
			else if (succeeded.length) {
				for (const item of succeeded) this.selected.delete(conversationKey(item.agent, item.session));
				this.touch();
				this.prefetchSelectedWorktrees();
			}
			if (!failed.length) this.flash(`Discarded ${plural(succeeded.length, "worktree")}${chosen === "keep" ? " (branches kept)" : ""}.`, "muted", 4000);
			else if (succeeded.length) this.flash(`Discarded ${succeeded.length} of ${list.length} worktrees. Failed: ${failed.map((f) => `${f.branch} (${f.error})`).join("; ")}`, "bad");
			else this.flash(`Could not discard the selected worktrees: ${failed.map((f) => `${f.branch} (${f.error})`).join("; ")}`, "bad");
		}
	}

	private convInFlight = new Map<string, Promise<void>>();
	private convAgain = new Set<string>();
	private gitLastAt = 0;
	private gitDebounce?: ReturnType<typeof setTimeout>;

	private refreshOneAgent(id: string): Promise<void> {
		const running = this.convInFlight.get(id);
		if (running) {
			this.convAgain.add(id);
			return running;
		}
		const epoch = this.loadEpoch;
		const run = (async () => {
			try {
				const rawList = await api.sessions(id).catch(() => undefined);
				if (epoch !== this.loadEpoch || !this.agent(id)) return;
				const had = this.conversations.has(id);
				const list = rawList?.filter((c) => !((c.session.startsWith("share-") && c.session.endsWith("~u")) || c.session.startsWith("room-live-")));
				// Not read: the agent shows its main line rather than a skeleton forever, unless it was read before.
				if (!had || list) this.conversations.set(id, list ?? []);
				if (list) {
					// A conversation with nothing said yet is not in the list: its pin, kept by the daemon, stays as it was.
					for (const c of list) {
						const key = `${id}:${c.session}`;
						if (c.pinned) this.pins.add(key);
						else this.pins.delete(key);
					}
					// Older daemons omitted `topic` on /sessions; fall back to `refreshSaid` only when needed.
					if (!this.titled && list.some((c) => c.tasks > 0 && !c.name && !c.topic && !c.session.endsWith("~u") && !c.session.startsWith("_t"))) void this.refreshSaid();
				}
				this.briefDetails.delete(id);
				if (!had && list && this.tabs.some((t) => t.kind === "chat" && t.agent === id)) this.touch();
			} finally {
				if (epoch === this.loadEpoch) this.convInFlight.delete(id);
			}
			if (this.convAgain.delete(id)) await this.refreshOneAgent(id);
		})();
		this.convInFlight.set(id, run);
		return run;
	}

	async refreshZones(): Promise<void> {
		const epoch = this.loadEpoch;
		const state = await api.zones().catch(() => undefined);
		if (epoch !== this.loadEpoch || !state) return;
		this.zones = state.zones;
		this.pinnedAt = state.pinnedAt;
		this.zoneOrderRaw = state.order ?? [];
		this.archived = new Map(Object.entries(state.archived ?? {}));
		this.touch();
	}

	async refreshConversations(agent?: string): Promise<void> {
		if (agent && this.isPeerTarget(agent)) {
			await this.refreshPeers();
			return;
		}
		const epoch = this.loadEpoch;
		let ids: string[];
		if (agent) {
			ids = [agent];
		} else {
			const openAgents = new Set(this.tabs.filter((t) => t.kind === "chat").map((t) => t.agent));
			ids = [
				...this.agents.filter((a) => openAgents.has(a.id)).map((a) => a.id),
				...this.agents.filter((a) => !openAgents.has(a.id)).map((a) => a.id),
			];
		}
		await Promise.all([...ids.map((id) => this.refreshOneAgent(id)), ...(agent ? [] : [this.refreshZones()])]);
		if (epoch !== this.loadEpoch) return;
		this.titled = true;
		this.touch();
		this.syncShareTargets();
		void bridge.pushSync?.().catch(() => {});
		if (!this.pushPrimerDismissed && !this.pushStatus) void this.refreshPushStatus();
		this.flushPendingNotificationTap();
		this.flushPendingConversationLink();
		this.flushPendingLiveShareLink();
		this.flushPendingAssist();
		if (this.hasGit() && Date.now() - this.gitLastAt > 3000) void this.refreshGit();
	}

	private scheduleGitRefresh(): void {
		if (!this.hasGit() || this.gitDebounce) return;
		this.gitDebounce = setTimeout(() => {
			this.gitDebounce = undefined;
			if (this.hasGit()) void this.refreshGit();
		}, 2500);
		(this.gitDebounce as { unref?: () => void }).unref?.();
	}

	folderGit(folder: string): GitBrief | undefined {
		return this.gitFolders.get(folder);
	}

	worktreeGit(agent: string, session: string): GitBrief | undefined {
		return this.gitWorktrees.get(`${agent}:${session}`);
	}

	/** Current git branch of a conversation: its worktree branch, or its folder's checked-out branch. */
	branchOf(tab: Tab): string | undefined {
		if (tab.worktree?.branch) return tab.worktree.branch;
		return tab.folder ? this.folderGit(tab.folder)?.branch : undefined;
	}

	private hasGit(): boolean {
		for (const list of this.conversations.values()) if (list.some((c) => c.repo || c.worktree)) return true;
		for (const t of this.tabs) if (t.kind === "chat" && (t.repo || t.worktree)) return true;
		return false;
	}

	/** Refresh cached git summaries for repository folders and worktrees shown in the side bar. */
	async refreshGit(fresh = false): Promise<void> {
		if (this.service.status !== "ready") return;
		if (!this.hasGit()) {
			this.gitAsked++;
			if (this.gitFolders.size || this.gitWorktrees.size) {
				this.gitFolders.clear();
				this.gitWorktrees.clear();
				this.touch();
			}
			return;
		}
		const asked = ++this.gitAsked;
		this.gitLastAt = Date.now();
		const run = (async () => {
			const res = await api.gitStatus(fresh).catch(() => undefined);
			if (!res || asked !== this.gitAsked) return;
			const nextFolders = new Map(Object.entries(res.folders ?? {}));
			const nextWorktrees = new Map(Object.entries(res.worktrees ?? {}));
			const samePr = (a: GitPrBrief | undefined, b: GitPrBrief | undefined) =>
				a === b || (Boolean(a && b) && a!.number === b!.number && a!.url === b!.url && a!.state === b!.state && a!.ci === b!.ci && a!.base === b!.base && a!.title === b!.title);
			const sameStack = (a: GitStackBrief | undefined, b: GitStackBrief | undefined) =>
				a === b || (Boolean(a && b) && a!.index === b!.index && a!.size === b!.size && a!.root === b!.root && a!.parent === b!.parent);
			const sameBrief = (a: GitBrief | undefined, b: GitBrief | undefined) =>
				a === b || (Boolean(a && b) && a!.branch === b!.branch && a!.base === b!.base && a!.ahead === b!.ahead && a!.behind === b!.behind && a!.dirty === b!.dirty && a!.added === b!.added && a!.removed === b!.removed && a!.merged === b!.merged && a!.gone === b!.gone && samePr(a!.pr, b!.pr) && sameStack(a!.stack, b!.stack));
			const sameMap = (a: Map<string, GitBrief>, b: Map<string, GitBrief>) => {
				if (a.size !== b.size) return false;
				for (const [k, v] of a) if (!sameBrief(v, b.get(k))) return false;
				return true;
			};
			if (sameMap(this.gitFolders, nextFolders) && sameMap(this.gitWorktrees, nextWorktrees)) return;
			this.gitFolders = nextFolders;
			this.gitWorktrees = nextWorktrees;
			this.touch();
		})();
		this.gitPending = run;
		await run;
		if (this.gitPending && this.gitPending !== run) await this.gitPending;
	}

	async refreshTaints(): Promise<void> {
		try {
			const current = this.beginRefresh("status");
			const s = await api.status();
			if (!current()) return;
			const snap = () => JSON.stringify({
				bypassWhenTainted: this.bypassWhenTainted,
				taints: [...this.taints],
				sessionModes: [...this.sessionModes],
				busy: [...this.busy].map(([k, v]) => [k, [...v], this.busySince.get(k)]),
				queued: [...this.queued].map(([k, m]) => [k, [...m.values()]]),
				subtasks: [...this.subtasks],
				backgrounds: [...this.backgrounds],
				modes: this.agents.map((a) => [a.id, a.mode]),
			});
			const before = snap();
			this.taints.clear();
			this.sessionModes.clear();
			this.bypassWhenTainted = s.bypassWhenTainted === true;
			// What is at work right now, as the daemon has it: events only tell what happened since this window opened.
			const live = new Map(s.running.map((r) => [r.task, `${r.agent}:${r.session}`]));
			for (const [key, tasks] of this.busy) {
				for (const task of tasks) if (live.get(task) !== key) tasks.delete(task);
				if (!tasks.size) {
					this.busy.delete(key);
					this.busySince.delete(key);
				}
			}
			const nextQueued = new Map<string, Map<number, QueuedTask>>();
			const queuedByTask = new Map<number, QueuedTask>();
			for (const q of s.queued ?? []) {
				queuedByTask.set(q.task, q);
				if (isConversationTurn({ depth: q.parent === undefined ? 0 : 1, kind: q.kind, session: q.session })) {
					const key = `${q.agent}:${q.session}`;
					if (!nextQueued.has(key)) nextQueued.set(key, new Map());
					nextQueued.get(key)!.set(q.task, q);
				}
			}
			this.queued = nextQueued;
			for (const tab of this.tabs) {
				const prev = JSON.stringify([...tab.queued.entries()]);
				const prevIds = new Set(tab.queued.keys());
				tab.queued.clear();
				if (tab.kind === "chat") {
					const map = nextQueued.get(`${tab.agent}:${tab.session}`);
					if (map) {
						for (const [id, q] of map) {
							if (!tab.running.has(id)) tab.queued.set(id, q);
						}
					}
				} else if (tab.kind === "task" && tab.task !== undefined) {
					const q = queuedByTask.get(tab.task);
					if (q && !tab.running.has(q.task)) tab.queued.set(q.task, q);
				}
				if (JSON.stringify([...tab.queued.entries()]) !== prev) {
					for (const id of new Set([...prevIds, ...tab.queued.keys()])) this.bumpTaskItem(tab, id);
					tab.touch();
				}
			}
			for (const id of this.subtasks.keys()) if (!live.has(id)) this.subtasks.delete(id);
			for (const r of s.running) {
				if (r.kind === "subagent" || (r.kind === "delegate" && String(r.session).startsWith("_t"))) {
					if (r.origin?.agent && r.origin?.session) {
						const prev = this.subtasks.get(r.task);
						this.subtasks.set(r.task, {
							task: r.task,
							agent: r.agent,
							kind: r.kind,
							label: short(oneLine(r.label ?? prev?.label ?? ""), 60) || `${childKind(r.kind)} #${r.task}`,
							model: r.model ?? prev?.model,
							thinking: r.thinking ?? prev?.thinking,
							started: typeof r.started === "number" ? r.started : (prev?.started ?? Date.now()),
							origin: { agent: r.origin.agent, session: r.origin.session },
						});
					}
					continue;
				}
				const key = `${r.agent}:${r.session}`;
				if (!this.busy.has(key)) this.busy.set(key, new Set());
				this.busy.get(key)!.add(r.task);
				this.ended.delete(key);
				if (typeof r.started === "number") this.busySince.set(key, r.started);
				else if (!this.busySince.has(key)) this.busySince.set(key, Date.now());
			}
			if (s.background !== undefined) {
				const prevBg = JSON.stringify([...this.backgrounds]);
				const affected = new Set(this.backgrounds.keys());
				this.backgrounds.clear();
				for (const j of s.background) {
					const key = `${j.agent}:${j.session}`;
					affected.add(key);
					const list = this.backgrounds.get(key) ?? [];
					list.push(j);
					this.backgrounds.set(key, list);
				}
				if (JSON.stringify([...this.backgrounds]) !== prevBg) {
					this.backgroundsV++;
					for (const tab of this.tabs) {
						if (tab.kind !== "chat" || !affected.has(`${tab.agent}:${tab.session}`)) continue;
						if (tab.steps) tab.steps.v++;
						tab.touch();
					}
				}
			}
			this.installWhenDone();
			for (const x of s.sessions) {
				const open = this.tabs.find((t) => t.kind === "chat" && t.agent === x.agent && t.session === x.session);
				if (open) {
					const prevMeta = JSON.stringify([open.context, open.contextTokens, open.contextWindow, open.cost, open.quota]);
					if (x.context?.percent !== undefined) open.context = x.context.percent;
					if (x.context?.tokens !== undefined) open.contextTokens = x.context.tokens;
					if (x.context?.window) open.contextWindow = x.context.window;
					if (x.cost) open.cost = { ...open.cost, ...x.cost };
					open.quota = x.quota;
					if (JSON.stringify([open.context, open.contextTokens, open.contextWindow, open.cost, open.quota]) !== prevMeta) open.touch();
				}
				if (x.tainted) this.taints.set(`${x.agent}:${x.session}`, x.tainted);
				this.sessionModes.set(`${x.agent}:${x.session}`, x.mode);
			}
			for (const [id, mode] of Object.entries(s.modes ?? {})) {
				const info = this.agent(id);
				if (info) info.mode = mode;
			}
			// Bypass that stopped applying must not go unnoticed.
			for (const t of this.tabs) {
				if (t.kind !== "chat") continue;
				if (!this.bypassPaused(t)) {
					t.pauseNoted = false;
					continue;
				}
				if (t.pauseNoted) continue;
				t.pauseNoted = true;
				t.note(`Bypass is paused in this conversation because it has read outside content (${this.taints.get(`${t.agent}:${t.session}`)}).`, "warn", { lines: [{ text: "The agent asks again before critical actions and before sending anything out. Trust the thread (/untaint), choose bypass again to move to a clean conversation or bypass here anyway, or reset to start over." }] });
				t.touch();
			}
			if (snap() !== before) this.touch();
		} catch {
			// the bar keeps what it showed
		}
	}

	/** Ask which boards a conversation can use and how they stand: when its tab comes to the front, and when pine says a board changed. */
	async refreshBoards(tab: Tab): Promise<void> {
		if (tab.kind !== "chat" || this.service.status !== "ready") return;
		// (Several changes in a row ask several times: only the answer to the last question counts.)
		const asked = ++tab.boardAsked;
		const list = await api.boards(tab.agent, tab.session).catch(() => undefined);
		if (!list || asked !== tab.boardAsked || !this.tabs.includes(tab)) return;
		tab.boards = list;
		tab.boardTick++;
		tab.touch();
	}

	/**
	 * The owner looks at how full a conversation is (Context's card): the usage windows of its provider are asked for
	 * when what the page has is older than a minute. Nothing is asked otherwise, and a provider without windows has none.
	 */
	async lookAtQuota(tab: Tab, now = Date.now()): Promise<void> {
		if (tab.kind !== "chat" || this.service.status !== "ready") return;
		if (tab.quota && now - tab.quota.at < 60_000) return;
		const got = await api.quota(tab.agent, tab.session).catch(() => undefined);
		if (!got) return;
		tab.quota = got.quota;
		tab.touch();
	}

	private programReads = new WeakMap<Tab, { pending: boolean }>();

	/** Poll running programs on the timer only when something may have started or ended, or the Running view is open. */
	private tickPrograms(): void {
		const t = this.active;
		if (!t || t.kind !== "chat" || this.service.status !== "ready" || this.programReads.get(t)?.pending) return;
		if (!t.programsRead || t.programs.length || t.busy || this.backgrounds.has(`${t.agent}:${t.session}`) || Date.now() < t.programsWatchUntil || this.isCodeTabVisible("running")) void this.pollPrograms();
	}

	private async pollPrograms(): Promise<void> {
		const t = this.active;
		if (!t || t.kind !== "chat" || this.service.status !== "ready") return;
		const read = { pending: true };
		this.programReads.set(t, read);
		const list = await api.programs(t.agent, t.session).catch(() => undefined);
		read.pending = false;
		if (read !== this.programReads.get(t) || !this.tabs.includes(t)) return;
		// A failed poll still ends the first read: Running shows its empty state rather than skeleton lines forever.
		if (!list) return void (!t.programsRead && ((t.programsRead = true), t.touch()));
		const portsChanged = list.length !== t.programs.length || list.some((p, i) => p.id !== t.programs[i]?.id || p.ports.join(",") !== t.programs[i]?.ports.join(","));
		const changed = !t.programsRead || portsChanged;
		t.programs = list;
		t.programsRead = true;
		if (portsChanged && this.backgrounds.has(`${t.agent}:${t.session}`)) {
			this.backgroundsV++;
			if (t.steps) t.steps.v++;
			this.touch();
		}
		if (changed || (list.length > 0 && this.isCodeTabVisible("running"))) t.touch();
	}

	// ---- what the owner does in a conversation -----------------------------------------------------

	/**
	 * Send a message of the owner's. `alone`: these words and nothing of the composer's (its draft, its
	 * files, its quotes stay where they are), as the questions' card sends its answers.
	 */
	async refreshDesign(tab: Tab): Promise<void> {
		if (tab.kind !== "chat" || this.service.status !== "ready") return;
		const tick = tab.designAgentTick;
		const state = await api.design(tab.agent, tab.session).catch(() => undefined);
		if (!state || tab.designAgentTick !== tick) return;
		const clean = sanitizeDesignState(state, EMPTY_DESIGN);
		if (sameDesignContent(tab.design, clean)) return;
		tab.design = clean;
		tab.touch();
		this.touch();
	}

	/** Opens the Design view in the code panel for `tab`, optionally focusing a workspace (and frame). */
	async openDesign(tab: Tab, workspace?: string, file?: string, scope?: DesignScope): Promise<void> {
		if (tab.kind !== "chat") return;
		this.pendingCodeViews.delete(tab.key);
		const patch: Omit<Partial<DesignState>, "workspace" | "scope" | "activeFile" | "preset" | "selection"> & {
			workspace?: string | null;
			scope?: DesignScope | null;
			activeFile?: string | null;
			preset?: DesignState["preset"] | null;
			selection?: DesignSelection | null;
		} = { open: true };
		if (workspace) {
			const nextScope = scope ?? tab.design.scope ?? "session";
			const curScope = tab.design.scope ?? "agent";
			if (workspace !== tab.design.workspace || nextScope !== curScope) {
				patch.workspace = workspace;
				patch.scope = nextScope;
				patch.selection = null;
				patch.files = file ? [file] : [];
				patch.activeFile = file ?? null;
			} else if (file) {
				if (file !== tab.design.activeFile) patch.selection = null;
				patch.activeFile = file;
				patch.files = [file, ...tab.design.files.filter((f) => f !== file)];
			}
		} else if (file) {
			if (file !== tab.design.activeFile) patch.selection = null;
			patch.activeFile = file;
			patch.files = [file, ...tab.design.files.filter((f) => f !== file)];
		}
		const saved = this.updateDesign(tab, patch);
		this.setCodeView("design");
		this.open("code");
		await saved;
	}

	/** Updates a conversation's Design pane state locally and syncs it to the daemon so the agent sees it. */
	async updateDesign(
		tab: Tab,
		patch: Omit<Partial<DesignState>, "workspace" | "scope" | "activeFile" | "preset" | "selection"> & {
			workspace?: string | null;
			scope?: DesignScope | null;
			activeFile?: string | null;
			preset?: DesignState["preset"] | null;
			selection?: DesignSelection | null;
		},
	): Promise<void> {
		if (tab.kind !== "chat") return;
		const prev = tab.design;
		const next = sanitizeDesignState(patch, prev);
		tab.design = next;
		tab.touch();
		// Only wake store-level listeners when workspace/scope/open visibility changed (not on every canvas click).
		if (prev.open !== next.open || prev.workspace !== next.workspace || prev.scope !== next.scope) this.touch();
		const saved = await api.setDesign(tab.agent, tab.session, patch).catch(() => undefined);
		if (saved) {
			const clean = sanitizeDesignState(saved, EMPTY_DESIGN);
			if (!sameDesignContent(tab.design, clean)) {
				tab.design = clean;
				tab.touch();
			}
		}
	}

	async addDesignPin(tab: Tab, pin: Omit<DesignPin, "id" | "at">): Promise<void> {
		if (tab.kind !== "chat") return;
		const full: DesignPin = { ...pin, id: `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: Date.now() };
		await this.updateDesign(tab, { pins: [...tab.design.pins, full] });
	}

	async removeDesignPin(tab: Tab, id: string): Promise<void> {
		if (tab.kind !== "chat") return;
		await this.updateDesign(tab, { pins: tab.design.pins.filter((p) => p.id !== id) });
	}

	async clearDesignPins(tab: Tab): Promise<void> {
		if (tab.kind !== "chat" || !tab.design.pins.length) return;
		await this.updateDesign(tab, { pins: [] });
	}

	focusDesignTarget(
		tab: Tab,
		target: { workspace?: string; scope?: DesignScope; file?: string; kind?: DesignTouch["kind"]; nodeId?: string; selector?: string; lines?: { start: number; end: number }; source?: "canvas" | "browser" },
	): void {
		if (tab.kind !== "chat") return;
		if (tab !== this.active) this.activate(tab);
		if (target.source === "browser") {
			this.setCodeView("browser");
			this.open("code");
			return;
		}
		const seq = (tab.designFocus?.seq ?? 0) + 1;
		tab.designFocus = { ...target, seq };
		const frameFile = target.kind === "shared" || target.kind === "exported" ? undefined : target.file;
		const targetScope = target.scope ?? tab.design.scope ?? "agent";
		const curScope = tab.design.scope ?? "agent";
		if (target.workspace && (target.workspace !== tab.design.workspace || targetScope !== curScope)) {
			void this.openDesign(tab, target.workspace, frameFile, targetScope);
		} else if (frameFile && tab.design.activeFile !== frameFile) {
			void this.updateDesign(tab, { open: true, activeFile: frameFile });
			this.setCodeView("design");
			this.open("code");
		} else {
			if (!tab.design.open) void this.updateDesign(tab, { open: true });
			this.setCodeView("design");
			this.open("code");
		}
		tab.touch();
	}

	/**
	 * Atomically persists an unsent draft's configuration (folder, worktree, model, reasoning,
	 * mode) right before the first prompt. Returns a `rollback` handler so a later Goal/Swarm start
	 * failure can undo every materialized change too.
	 */
	private async materializeDraft(tab: Tab, raw: string, alone: boolean, allowBypassPrompt = true): Promise<{ ok: true; rollback: () => Promise<void> } | { ok: false }> {
		if (tab.draftProbe) await tab.draftProbe;
		const setup = tab.draftSetup!;
		const key = `${tab.agent}:${tab.session}`;
		let attachedFolder = false;
		let createdWorktree = false;
		let createdWorktreeNote: Of<"note"> | undefined;
		let attachedModel = false;
		let attachedReasoning = false;
		let attachedMode = false;
		let attachedZone = false;
		let attachedPin = false;

		const rollback = async () => {
			if (attachedPin) {
				this.pins.delete(key);
				await api.pinSession(tab.agent, tab.session, false).catch(() => {});
			}
			if (attachedZone) {
				const res = await api.setZone([{ agent: tab.agent, session: tab.session }], null).catch(() => undefined);
				if (res) this.zones = res.zones;
			}
			if (attachedReasoning) await api.setThinking(tab.agent, null, tab.session).catch(() => {});
			if (attachedModel) await api.setModel(tab.agent, null, tab.session).catch(() => {});
			if (createdWorktree) {
				this.bumpOwnFolder(key, 1);
				await api.discardWorktree(tab.agent, tab.session, false).catch(() => this.bumpOwnFolder(key, -1));
				tab.worktree = undefined;
				if (createdWorktreeNote) tab.remove(createdWorktreeNote);
			}
			if (attachedFolder) {
				this.bumpOwnFolder(key, 1);
				await api.setFolder(tab.agent, tab.session, null).catch(() => this.bumpOwnFolder(key, -1));
			}
			if (attachedMode) await api.setMode(tab.agent, null, tab.session).catch(() => {});
			tab.folder = setup.folder;
			tab.repo = setup.repo;
			tab.draftSetup = setup;
			if (!alone && !tab.draft) {
				tab.draft = raw;
				tab.touchDraft();
			}
			tab.touch();
			this.touch();
		};

		try {
			// Apply mode before folder so bypass drafts can open pine's own code or home folder.
			if (tab.mode) {
				const gen = this.propState("mode", tab.agent, tab.session);
				const write = ++gen.write;
				const res = await api.setMode(tab.agent, tab.mode, tab.session);
				attachedMode = true;
				if (gen.write === write) {
					gen.follow++;
					tab.mode = res.override;
				}
			}
			// Independent session overrides (model, reasoning, pin/zone) run in parallel with folder/worktree setup.
			const steps: Array<Promise<void>> = [];
			if (setup.folder) {
				const folderPath = setup.folder;
				steps.push(
					(async () => {
						this.bumpOwnFolder(key, 1);
						try {
							const done = await api.setFolder(tab.agent, tab.session, folderPath);
							attachedFolder = true;
							tab.folder = done.folder;
							tab.repo = done.repo;
							tab.folderNeedsBypass = done.needsBypass;
							tab.codeTick++;
						} catch (e) {
							this.bumpOwnFolder(key, -1);
							throw e;
						}
						if (setup.repo && setup.worktree) {
							this.bumpOwnFolder(key, 1);
							try {
								const made = await api.makeWorktree(tab.agent, tab.session, undefined, setup.base);
								createdWorktree = true;
								tab.folder = made.folder ?? tab.folder;
								tab.repo = true;
								tab.worktree = { branch: made.branch, base: made.base ?? setup.base ?? "", path: made.path, repo: made.repo ?? setup.repoRoot ?? folderPath };
								tab.codeTick++;
								createdWorktreeNote = tab.note(worktreeNote(made));
								tab.touch();
							} catch (e) {
								this.bumpOwnFolder(key, -1);
								throw e;
							}
						}
						if (tab.folder && !SPARING) void this.refreshSkillsFor(tab);
					})(),
				);
			}
			if (tab.model) {
				const model = tab.model;
				steps.push(
					(async () => {
						const gen = this.propState("model", tab.agent, tab.session);
						const write = ++gen.write;
						const res = await api.setModel(tab.agent, model, tab.session);
						attachedModel = true;
						if (gen.write === write) {
							gen.follow++;
							tab.model = res.override;
						}
					})(),
				);
			}
			if (tab.reasoning) {
				const reasoning = tab.reasoning;
				steps.push(
					(async () => {
						const gen = this.propState("thinking", tab.agent, tab.session);
						const write = ++gen.write;
						const res = await api.setThinking(tab.agent, reasoning, tab.session);
						attachedReasoning = true;
						if (gen.write === write) {
							gen.follow++;
							tab.reasoning = res.override;
						}
					})(),
				);
			}
			if (setup.zone === "pinned") {
				steps.push(
					(async () => {
						await api.pinSession(tab.agent, tab.session, true);
						this.pins.add(key);
						attachedPin = true;
					})(),
				);
			} else if (setup.zone && this.zones.some((z) => z.id === setup.zone)) {
				const zone = setup.zone;
				steps.push(
					(async () => {
						const res = await api.setZone([{ agent: tab.agent, session: tab.session }], zone);
						this.zones = res.zones;
						attachedZone = true;
					})(),
				);
			}
			if (steps.length) {
				// Wait for all in-flight steps to settle before rolling back so every completed mutation is undone.
				const results = await Promise.allSettled(steps);
				const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
				if (failed) throw failed.reason;
			}
		} catch (e) {
			await rollback();
			if (allowBypassPrompt && setup.folder && this.modeOf(tab) !== "bypass" && this.needsBypassForFolderError(e)) {
				const ok = await this.askBypassForFolder(tab.agent, setup.folder, errText(e));
				if (!ok) return { ok: false };
				if (!alone) {
					tab.draft = "";
					tab.touchDraft();
				}
				tab.mode = "bypass";
				tab.touch();
				this.touch();
				return this.materializeDraft(tab, raw, alone, false);
			}
			this.flash(`Could not start conversation: ${errText(e)}`, "bad", 7000);
			tab.note(`Not sent: ${errText(e)}`, "bad");
			tab.touch();
			this.touch();
			return { ok: false };
		}
		return { ok: true, rollback };
	}

	async submit(tab: Tab, raw: string, whenBusy: "steer" | "queue" = "steer", alone = false): Promise<void> {
		if (tab.starting) return;
		this.keepTab(tab);
		if (tab.kind === "peer-chat") {
			await this.sendPeerChat(tab, raw);
			return;
		}
		if (!alone) raw = tab.takePaths(raw);
		const typed0 = raw.trim();
		const qState = alone ? undefined : this.activeQuestionDraft(tab);
		const answeredText = qState
			? composeQuestionReply(
					qState.questions,
					qState.draft.picked,
					qState.draft.typed,
					qState.numbers,
					this.shownQuestions(tab)?.task === qState.open.task ? qState.draft.item : undefined,
					typed0,
				)
			: typed0;
		const pins = alone ? [] : tab.design.pins;
		const activeSelection = !alone && tab.design.open ? tab.design.selection : undefined;
		const designBlock = !alone && pins.length ? formatDesignPinsForPrompt(pins) : "";
		const loopTyped = [designBlock, answeredText].filter(Boolean).join("\n\n");
		const typed = answeredText;
		if ((!typed && (alone || (!tab.quotes.length && !tab.attachments.length && !tab.references.length && !tab.designRefs.length && !pins.length))) || tab.kind !== "chat") return;
		// Board task draft: posts the first task directly to the agent's main board and opens it without creating a conversation.
		if (tab.draftSetup?.loop === "board-task") {
			if (!loopTyped) return;
			tab.starting = true;
			if (!alone) {
				tab.draft = "";
				tab.touchDraft();
			}
			tab.touch();
			try {
				const agent = tab.agent;
				const posted = await this.attempt(() => api.boardPost({ agent, session: "main" }, loopTyped));
				if (!posted) {
					if (!alone && !tab.draft) {
						tab.draft = raw;
						tab.touchDraft();
					}
					tab.touch();
					this.touch();
					return;
				}
				if (pins.length) void this.clearDesignPins(tab);
				WORK.touch();
				await this.openBoard({ id: posted.board, scope: "local", agent, session: "main", name: "", counts: { open: 1, taken: 0, done: 0, failed: 0, blocked: 0, notes: 0 } });
				// Keep `draftSetup` intact through `closeTab` so `shut()` discards the draft cleanly without saving envDrafts.
				this.closeTab(tab);
			} finally {
				tab.starting = false;
				tab.touch();
			}
			return;
		}
		// Goal / Swarm draft: show the user's objective immediately before materializing folder/worktree/overrides.
		const draftLoop = tab.draftSetup?.loop === "goal" || tab.draftSetup?.loop === "swarm" ? tab.draftSetup.loop : undefined;
		if (draftLoop) {
			tab.starting = true;
			if (!alone) {
				tab.draft = "";
				tab.touchDraft();
			}
			const mine = tab.add({ t: "user", text: loopTyped, at: Date.now() });
			tab.awaiting.push(loopTyped);
			this.readAloudHooks?.onLocalSend(tab, loopTyped);
			const titleKey = `${tab.agent}:${tab.session}`;
			const conv = this.conversations.get(tab.agent)?.find((c) => c.session === tab.session);
			const setTitle = Boolean(loopTyped && !conv?.name && !conv?.topic && !this.titles.has(titleKey));
			if (setTitle) this.titles.set(titleKey, short(oneLine(pathNames(loopTyped)), 48));
			tab.touch();
			this.touch();
			try {
				const mat = await this.materializeDraft(tab, raw, alone);
				if (!mat.ok) {
					if (setTitle) this.titles.delete(titleKey);
					tab.awaiting = tab.awaiting.filter((x) => x !== loopTyped);
					tab.remove(mine);
					tab.touch();
					this.touch();
					return;
				}
				if (pins.length) void this.clearDesignPins(tab);
				if (loopTyped) tab.inputs.push(loopTyped);
				const started = draftLoop === "goal" ? await this.startGoal(tab, loopTyped, mine) : await this.startSwarm(tab, loopTyped, mine);
				if (!started) {
					if (setTitle) this.titles.delete(titleKey);
					await mat.rollback();
					return;
				}
				tab.draftSetup = undefined;
				tab.draftProbe = undefined;
				this.saveTabs();
				void this.refreshConversations(tab.agent);
				this.touch();
			} finally {
				tab.starting = false;
				tab.touch();
			}
			return;
		}
		const wasDraft = Boolean(tab.draftSetup);
		const target = tab.replyTarget;
		const isRoomOnly = target?.kind === "room";
		// An existing conversation whose saved folder requires bypass (e.g. after a daemon restart reset bypass -> auto) asks before sending.
		if (!wasDraft && !isRoomOnly && tab.folder && tab.folderNeedsBypass && this.modeOf(tab) !== "bypass") {
			tab.starting = true;
			tab.touch();
			try {
				const ok = await this.askBypassForFolder(tab.agent, tab.folder, tab.folderNeedsBypass);
				if (!ok) return;
				await this.setMode(tab, "bypass", { resume: false });
				if (this.modeOf(tab) !== "bypass") return;
			} finally {
				tab.starting = false;
				tab.touch();
			}
		}
		const designRefs = alone ? [] : tab.designRefs.splice(0);
		const designChipsList: SentDesignChip[] = [];
		if (activeSelection) designChipsList.push(selectionToDesignChip(activeSelection, tab.design.workspace, tab.design.scope));
		for (const p of pins) designChipsList.push(pinToDesignChip(p, tab.design.workspace, tab.design.scope));
		for (const ref of designRefs) designChipsList.push({ ...ref, kind: "frame" });
		const sentDesignChips = designChipsList.length ? designChipsList : undefined;
		if (typed) tab.inputs.push(typed);
		const quotes = alone ? [] : tab.quotes.splice(0);
		const references = alone ? [] : tab.references.splice(0);
		if (!alone) tab.replying = undefined;
		const sent = quotes.length ? quotes.map((q): SentQuote => ({ text: q.text, source: q.source, ...(q.reply?.trim() ? { reply: q.reply.trim() } : {}) })) : undefined;
		const sentRefs = references.length ? references.map((r): SentReference => ({ ...r })) : undefined;
		const text = withQuotes(sent ?? [], typed);
		const files = alone ? [] : tab.attachments.splice(0);
		tab.questionDraft = undefined;
		if (!alone) {
			tab.draft = "";
			tab.touchDraft();
		}
		tab.suggestedReply = undefined;
		// Sent while work goes on or waits for a slot, it waits below that work until its own turn starts (queued) or the work reads it (steered).
		const waits = !isRoomOnly && (tab.busy || tab.isQueued) ? { waits: true as const } : {};
		const otherFiles = files.filter((f) => !f.preview).map((f) => f.name);
		const images = files.filter((f): f is Attachment & { preview: string } => Boolean(f.preview)).map((f) => ({ name: f.name, url: f.preview }));
		// Render the owner's message optimistically before any async draft materialization or prompt round-trip.
		const mine = tab.add({ t: "user", text: typed, ...(isRoomOnly ? { roomOnly: true } : {}), ...(otherFiles.length ? { files: otherFiles } : {}), ...(images.length ? { images } : {}), quotes: sent, ...(sentRefs ? { references: sentRefs } : {}), ...(sentDesignChips ? { designChips: sentDesignChips } : {}), at: Date.now(), ...waits });
		// Whatever response was already shown when the owner replied stays as a response and is never folded into tool calls.
		if (tab.said) tab.said = undefined;
		if (files.length) this.sentFiles.set(mine, files);
		if (!isRoomOnly) tab.awaiting.push(text);
		if (typed) this.readAloudHooks?.onLocalSend(tab, typed);
		const titleKey = `${tab.agent}:${tab.session}`;
		const conv = this.conversations.get(tab.agent)?.find((c) => c.session === tab.session);
		const firstLine = (typed || text).trim() || files.map((f) => f.name).join(", ");
		let setTitle = false;
		if (firstLine && !conv?.name && !conv?.topic && !this.titles.has(titleKey)) {
			this.titles.set(titleKey, short(oneLine(firstLine), 48));
			setTitle = true;
		}
		// An owner message in this conversation answers any open questions it had.
		for (const [qid, q] of this.allQuestions) {
			if (q.agent === tab.agent && q.session === tab.session) this.allQuestions.delete(qid);
		}
		if (wasDraft) tab.starting = true;
		tab.touch();
		// What it answered is no longer open: the tab's mark and the app's icon say so at once.
		this.touch();
		this.badge();
		try {
			// Lazy draft materialization: persist mode -> folder/worktree + overrides before firing the first prompt.
			if (wasDraft) {
				const mat = await this.materializeDraft(tab, raw, alone);
				if (!mat.ok) {
					if (setTitle) this.titles.delete(titleKey);
					tab.awaiting = tab.awaiting.filter((p) => p !== text);
					this.sentFiles.delete(mine);
					tab.attachments.unshift(...files);
					tab.quotes.unshift(...quotes);
					tab.references.unshift(...references);
					tab.designRefs.unshift(...designRefs);
					tab.remove(mine);
					tab.touchDraft();
					tab.touch();
					this.touch();
					return;
				}
				if (pins.length) void this.clearDesignPins(tab);
				tab.draftSetup = undefined;
				tab.draftProbe = undefined;
				this.saveTabs();
				tab.touch();
			} else if (pins.length) {
				void this.clearDesignPins(tab);
			}
			try {
				const busy = tab.busy;
				const attached = new Set(files.map((f) => f.name));
				const mentions = [...typed.matchAll(/(?:^|\s)@([^\s@]+)/g)].map((m) => m[1]).filter((m) => !attached.has(m) && tab.files.has(m.split("#")[0]));
				const { task, steered } = await api.prompt(tab.agent, typed, tab.session, files.length ? files.map((f) => ({ name: f.name, data: f.data })) : undefined, whenBusy, mentions.length ? mentions : undefined, sent, !this.remote, sentRefs, sentDesignChips, target);
				if (isRoomOnly) {
					mine.task = task;
					mine.v++;
					tab.touch();
				} else {
					tab.roots.add(task);
					// A sign-in's choice the owner folded away is set aside by what they wrote: it is closed without an answer, so that
					// the agent goes on and reads the message, which was given to its work first (a message after it would wait for the choice).
					const aside = this.openChoice(tab) ? undefined : this.hiddenChoice(tab);
					if (aside) void this.decide(aside.req.id, false, false, undefined, true);
					if (steered === undefined) {
						tab.ownerTurns.add(task);
						mine.task = task;
						mine.v++;
						// Queued: it goes on waiting, now as its task, until that starts.
						this.waitAs(tab, mine, task);
					} else if (mine.task === undefined) {
						// When it came, until the daemon's event says it on its own clock.
						mine.steer ??= { task, into: steered, at: Date.now() };
						tab.steeredOwnerReplies.set(task, { into: steered, at: mine.steer.at ?? Date.now() });
						mine.v++;
						tab.awaiting = tab.awaiting.filter((p) => p !== text);
						// Steered: stays below the running work until read (or until that work ends without reading it).
						if (!mine.steer.read && tab.running.has(steered)) this.waitAs(tab, mine, task);
						else this.unwait(tab, mine);
					}
					if (tab.running.has(task) || mine.steer?.read) this.sentFiles.delete(mine);
					if (this.sentAs(tab, mine, task, steered) || tab.queued.has(task)) tab.touch();
					if (steered !== undefined) {
						this.flash(`Sent to the agent while it works. Use ${shortcut("⌥↩")} to queue a message until the agent is done instead.`, "muted", 3000);
					} else if (busy) this.flash("Queued. The agent answers it after finishing the current work.", "muted", 3000);
				}
			} catch (e) {
				if (setTitle) this.titles.delete(titleKey);
				tab.awaiting = tab.awaiting.filter((p) => p !== text);
				this.sentFiles.delete(mine);
				tab.attachments.unshift(...files);
				tab.quotes.unshift(...quotes);
				tab.references.unshift(...references);
				tab.designRefs.unshift(...designRefs);
				tab.remove(mine);
				if (!alone) {
					tab.draft = typed;
					tab.touchDraft();
				}
				tab.note(`Not sent: ${errText(e)}`, "bad");
				tab.touch();
			}
			void this.refreshConversations(tab.agent);
		} finally {
			if (wasDraft) {
				tab.starting = false;
				tab.touch();
			}
		}
	}

	/**
	 * Stop what is running. A message typed while the agent worked starts the moment that work
	 * stops: a second stop, pressed because nothing seemed to happen, would stop that message too.
	 * So for a few seconds after a stop, the next one leaves alone a message that was waiting.
	 */
	async stop(tab: Tab): Promise<void> {
		this.keepTab(tab);
		if (tab.kind === "peer-chat") {
			tab.peerCanceled = true;
			this.finishPeerTurn(tab, Date.now());
			this.busySince.delete(`${tab.agent}:${tab.session}`);
			tab.touch();
			this.touch();
			if (tab.peerName && tab.peerAgent) void api.peersCancelChat(tab.peerName, tab.peerAgent, tab.session).catch(() => {});
			return;
		}
		if (!tab.busy) {
			if (!tab.isQueued) return;
			for (const id of [...tab.queued.keys()]) await api.cancel(id).catch(() => {});
			return;
		}
		const recent = tab.stopped && Date.now() - tab.stopped.at < STOP_GRACE ? tab.stopped : undefined;
		const ids = [...tab.running].filter((id) => !recent?.spared.has(id));
		if (!ids.length) return this.flash("Stopped. The agent is now answering your next message. Stop again in a moment to stop that too.");
		tab.stopped = { at: Date.now(), waiting: tab.awaiting.length, spared: recent?.spared ?? new Set() };
		for (const id of ids) await api.cancel(id).catch(() => {});
		// Also clear queued background tasks (events/notifies) so a backlog does not immediately restart after Stop.
		for (const id of [...tab.queued.keys()]) {
			if (!tab.items.some((x) => x.t === "user" && x.task === id)) await api.cancel(id).catch(() => {});
		}
	}

	/** Cancel a turn waiting in a limiter queue: withdraws an editable owner message cleanly, else cancels the task. */
	async cancelQueued(tab: Tab, task?: number): Promise<void> {
		const id = task ?? tab.firstQueued?.task;
		if (id === undefined) return;
		if (tab.kind === "chat" && tab.items.some((x) => x.t === "user" && x.task === id)) return this.withdrawWaiting(tab, id, false);
		await api.cancel(id).catch(() => {});
	}

	/** A message steered into work that has not read it yet: that work stops the step it is on and reads it now. */
	async sendNow(tab: Tab, steer: Steer): Promise<void> {
		const r = await this.attempt(() => api.sendNow(steer.task));
		if (r && !r.sent) this.flash("The agent has already read it.", "muted", 3000);
		tab.touch();
	}

	/**
	 * Withdraw a waiting message (steered and not yet read, or queued for after the current work).
	 * With `edit`, stash any current draft and put the message back into the composer so the owner
	 * can change it before the agent sees it.
	 */
	async withdrawWaiting(tab: Tab, task: number, edit: boolean): Promise<void> {
		if (tab.kind !== "chat" || this.withdrawing.has(task)) return;
		this.withdrawing.add(task);
		const before = tab.items.findLast((x): x is Of<"user"> => x.t === "user" && (x.steer?.task === task || x.task === task));
		const files = before ? this.sentFiles.get(before) : undefined;
		const isSteered = Boolean(before?.steer);
		try {
			const r = await this.attempt(() => api.withdraw(task));
			if (!r) return;
			if (!r.withdrawn) {
				this.flash(isSteered ? "The agent has already read it." : "The agent has already started it.", "muted", 3000);
				tab.touch();
				return;
			}
			this.dropWaiting(tab, task);
			if (edit) {
				if (tab.drafted) tab.stash();
				const quotes = r.quotes ?? before?.quotes ?? [];
				const references = r.references ?? before?.references ?? [];
				const designChips = r.designChips ?? before?.designChips ?? [];
				tab.draft = quotes.length ? (r.body ?? before?.text ?? "") : (r.prompt ?? before?.text ?? "");
				tab.quotes = quotes.map((q) => ({ id: quoteId(), text: q.text, tab: tab.key, source: q.source, ...(q.reply ? { reply: q.reply } : {}) }));
				tab.references = references.map((ref) => ({ ...ref }));
				tab.designRefs = frameRefsOf(designChips);
				tab.attachments = files ? [...files] : attachmentsOf(r.attachments);
				tab.replying = undefined;
				this.ask_("focus-input");
			}
			tab.touch();
			this.touch();
			this.badge();
			void this.refreshConversations(tab.agent);
		} finally {
			this.withdrawing.delete(task);
		}
	}

	/** Take back the owner's last message, or bring one back; `to`: go back to before that message of theirs, taking back every later one with it; `questionIndex`: step to focus when reopening a multi-question card. */
	async undo(tab: Tab, redo: boolean, to?: number, questionIndex?: number): Promise<void> {
		if (tab.kind !== "chat") return;
		this.keepTab(tab);
		const r = await this.attempt(() => (redo ? api.redo(tab.agent, tab.session) : api.undo(tab.agent, tab.session, to)));
		if (!r) return;
		tab.clear();
		const history = (await api.history(tab.agent, tab.session).catch(() => [] as Task[])).filter((t) => isConversationTurn(t)).reverse();
		for (const t of history) {
			tab.roots.add(t.id);
			this.trackOwnerTurn(tab, t);
		}
		this.pastHistory(tab, history);
		const said = undoLines(r, redo);
		// A redo puts the conversation back as it was, which says it by itself: only what it could not do is said
		// (a warning). An undo says that it went back, with the way forward again beside it.
		if (redo) for (const l of said.lines) tab.note(l.text, l.tone ?? "warn");
		else tab.note(said.head, "muted", { lines: said.lines, more: said.more, kind: "undo", action: r.redo ? { label: "Redo", aria: `Redo ${said.what}`, run: () => void this.undo(tab, true) } : undefined });
		if (!redo) {
			const rawDraft = r.quotes?.length ? (r.body ?? "") : r.prompt;
			// `tab.clear()` + `past()` mutated `tab.items` before the final `tab.touch()` bumps `tab.v`.
			this.openQCache.delete(tab);
			const open = this.openQuestions(tab);
			const turn = open ? tab.items.findLast((it) => it.t === "questions" && it.task === open.task) : undefined;
			const openAsked = open ? open.asked.filter(Boolean) : [];
			const openNums = open ? questionNumbers(turn?.t === "questions" ? turn.asked : open.asked, openAsked) : [];
			const parsed = openAsked.length ? parseQuestionAnswer(openAsked, rawDraft, openNums) : undefined;
			const hasCardAnswer = Boolean(parsed?.picked.some((p) => p.length > 0) || parsed?.typed.some(Boolean));
			const cardOnly = Boolean(open && parsed?.exact && !r.quotes?.length && !r.references?.length && !r.designChips?.length && !r.attachments?.length);
			const seedDraft = Boolean(open && parsed && (hasCardAnswer || questionIndex !== undefined));
			if (seedDraft && open && parsed) {
				tab.folded = undefined;
				tab.questionDraft = {
					task: open.task,
					picked: parsed.picked,
					typed: parsed.typed,
					item: questionIndex !== undefined && questionIndex >= 0 && questionIndex < openAsked.length ? questionIndex : 0,
					focusCard: cardOnly,
					nonce: ++questionDraftIds,
				};
			}
			revokeAttachments(tab.attachments);
			if (cardOnly) {
				// Answer came strictly from card options: keep the composer clean and let the reopened card + chips hold the picks.
				tab.draft = "";
				tab.attachments = [];
				tab.quotes = [];
				tab.references = [];
				tab.designRefs = [];
			} else {
				tab.draft = seedDraft && hasCardAnswer ? (parsed?.rest ?? "") : rawDraft;
				tab.attachments = attachmentsOf(r.attachments);
				tab.quotes = (r.quotes ?? []).map((q) => ({ id: quoteId(), text: q.text, tab: tab.key, source: q.source, ...(q.reply ? { reply: q.reply } : {}) }));
				tab.references = (r.references ?? []).map((ref) => ({ ...ref }));
				tab.designRefs = frameRefsOf(r.designChips);
			}
			tab.replying = undefined;
			tab.touchDraft();
			// Later messages that had not started went with it, and nothing brings them back: they wait as stashes, newest first as stashes are.
			for (const w of r.withdrawn ?? []) tab.stashes.unshift({ id: ++stashIds, at: Date.now(), draft: w.quotes?.length ? (w.body ?? "") : w.prompt, attachments: attachmentsOf(w.attachments), quotes: (w.quotes ?? []).map((q) => ({ id: quoteId(), text: q.text, tab: tab.key, source: q.source, ...(q.reply ? { reply: q.reply } : {}) })), references: (w.references ?? []).map((ref) => ({ ...ref })), designRefs: frameRefsOf(w.designChips) });
			// Focus the composer only when the owner has text to edit there; pure card answers focus the reopened QuestionsCard instead.
			if (!cardOnly) this.ask_("focus-input");
		} else if (tab.draft === (r.quotes?.length ? (r.body ?? "") : r.prompt)) {
			// The message is in the conversation again: what its undo put into the input goes, unless it was edited.
			revokeAttachments(tab.attachments);
			tab.draft = "";
			tab.attachments = [];
			tab.quotes = [];
			tab.references = [];
			tab.designRefs = [];
			tab.touchDraft();
		}
		tab.codeTick++;
		tab.touch();
		void this.refreshTaints();
	}

	/** Go on in a new conversation from message `at` of this one, or from all of it; this one stays as it is. */
	async branch(agent: string, session: string, at?: number, worktree = false): Promise<void> {
		const from = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session) ?? this.conversations.get(agent)?.find((c) => c.session === session);
		const r = await this.attempt(() => api.branch(agent, session, at, worktree));
		if (!r) return;
		const repo = r.worktree?.repo ?? from?.worktree?.repo ?? from?.folder;
		const seed =
			r.worktree && repo
				? { folder: r.worktree.folder ?? r.worktree.path, repo: true, worktree: { branch: r.worktree.branch, base: r.worktree.base ?? "", path: r.worktree.path, repo } }
				: from?.folder
					? { folder: from.folder, repo: from.repo }
					: undefined;
		await this.openTab(agent, r.session, true, true, seed);
		if (r.worktree && this.active?.kind === "chat") this.active.note(worktreeNote(r.worktree));
		this.flash(`This is a branch of ${this.titleOf(agent, session)}${at !== undefined ? " from that message" : ""}. What you say here stays here.${r.outside ? " It contains outside content, like the original conversation." : ""}`, "muted", 5000);
		void this.refreshConversations(agent);
		void this.refreshTaints();
	}

	async reset(tab: Tab): Promise<void> {
		if (tab.kind !== "chat") return;
		const ok = await this.pick({ title: `Start the conversation ${this.titleOf(tab.agent, tab.session)} with ${tab.agent} over?`, items: [{ value: "yes", label: "Forget it and start fresh", about: "This deletes the messages, the permissions you gave the agent here, the goal and the conversation's own subscriptions.", tone: "bad" }, { value: "no", label: "Cancel" }] });
		if (ok !== "yes") return;
		if (!(await this.attempt(() => api.reset(tab.agent, tab.session)))) return;
		this.freshen(tab);
		void this.refreshConversations(tab.agent);
	}

	/** Clear a conversation's outside-content mark without resetting it (owner-only; refused on `~u` conversations). */
	async untaint(agent: string, session: string): Promise<boolean> {
		const r = await this.attempt(() => api.untaint(agent, session));
		if (!r) return false;
		this.taints.delete(`${agent}:${session}`);
		for (const t of this.tabs) {
			if (t.kind !== "chat" || t.agent !== agent || t.session !== session) continue;
			t.pauseNoted = false;
			t.touch();
		}
		this.touch();
		await this.refreshTaints();
		this.flash(r.untainted ? "Outside-content mark cleared for this conversation." : "This conversation has no outside-content mark.", "muted");
		return r.untainted;
	}

	private freshen(t: Tab): void {
		t.clear();
		t.context = t.contextTokens = t.contextWindow = t.cost = t.cacheShare = t.goal = t.swarm = undefined;
		t.tokens = { input: 0, output: 0, cached: 0, reasoning: 0 };
		t.bookmarks = [];
		const key = `${t.agent}:${t.session}`;
		this.taints.delete(key);
		this.titles.delete(key);
		this.invalidatePreview(t.agent, t.session);
		const conv = this.convOf(t.agent, t.session);
		if (conv) conv.topic = undefined;
		t.note("Fresh conversation");
		t.touch();
		this.touch();
	}

	async setFolder(tab: Tab, folder: string | null): Promise<void> {
		if (tab.kind !== "chat") return;
		this.keepTab(tab);
		if (tab.draftSetup) return this.setDraftFolder(tab, folder);
		let r: { folder?: string; repo?: boolean; needsBypass?: string } | undefined;
		try {
			r = await api.setFolder(tab.agent, tab.session, folder);
		} catch (e) {
			if (folder && this.modeOf(tab) !== "bypass" && this.needsBypassForFolderError(e)) {
				const ok = await this.askBypassForFolder(tab.agent, folder, errText(e));
				if (!ok) return;
				await this.setMode(tab, "bypass");
				if (this.modeOf(tab) !== "bypass") return;
				r = await this.attempt(() => api.setFolder(tab.agent, tab.session, folder));
			} else {
				this.flash(errText(e), "bad");
				return;
			}
		}
		if (!r) return;
		for (const t of this.tabs)
			if (t.kind === "chat" && t.agent === tab.agent && t.session === tab.session) {
				t.folder = r.folder;
				t.repo = r.repo;
				t.folderNeedsBypass = r.needsBypass;
				if (r.folder) t.nudge = undefined;
				t.codeTick++;
			}
		tab.note(r.folder ? `This conversation now works in ${tilde(r.folder)}. From your next message on, ${tab.agent}'s tools start there and can read and change the files in it.` : `This conversation works in ${tab.agent}'s own workspace again. The folder is closed to it from your next message on.`);
		tab.touch();
		this.touch();
		if (r.folder && !SPARING) void this.refreshSkillsFor(tab);
	}

	async pickFolder(tab: Tab): Promise<void> {
		if (tab.kind !== "chat") return;
		const used = await api.folders(tab.agent).catch(() => [] as Array<{ session: string; folder: string }>);
		const items = [
			{ value: "none", label: "No folder", about: `${tab.agent}'s own workspace` },
			...(tab.folder ? [{ value: tab.folder, label: tilde(tab.folder), about: "this conversation's folder" }] : []),
			...(tab.folder && tab.repo && !tab.worktree && !tab.draftSetup?.worktree && !tab.session.endsWith("~u") ? [{ value: "worktree", label: "Move into a worktree", about: "A separate checkout of this repository on a branch pine/<name>" }] : []),
		];
		for (const u of used) if (!items.some((i) => i.value === u.folder) && items.length < 9) items.push({ value: u.folder, label: tilde(u.folder), about: `also open in ${u.session}` });
		items.push({ value: "pick", label: "Choose a folder…", about: this.remote ? `any folder on ${this.remote}` : "any of your folders" });
		const chosen = await this.pick({ title: `Folder for ${tab.agent} · ${tab.session}`, items, current: tab.folder ?? "none" });
		if (!chosen || chosen === (tab.folder ?? "none")) return;
		if (chosen === "worktree") return this.makeWorktree(tab);
		if (chosen !== "pick") return this.setFolder(tab, chosen === "none" ? null : chosen);
		const picked = await this.chooseFolder(`Folder for ${tab.agent} · ${tab.session}`);
		if (picked) await this.setFolder(tab, picked);
	}

	/** Switch one conversation to another model, or with `null` back to its agent's default. */
	async setSessionModel(tab: Tab, model: string | null, opts?: { quiet?: boolean }): Promise<boolean> {
		const info = this.sidebarAgent(tab.agent);
		if (!info) return false;
		this.keepTab(tab);
		if (tab.draftSetup || (tab.kind === "peer-chat" && !tab.peerRemoteSession)) {
			if (tab.starting) return false;
			tab.model = model && model !== info.model ? model : undefined;
			tab.modelProblem = undefined;
			tab.touch();
			this.touch();
			return true;
		}
		const targetSession = tab.kind === "peer-chat" ? tab.peerRemoteSession! : tab.session;
		const gen = this.propState("model", tab.agent, tab.session);
		const write = ++gen.write;
		const res = await this.attempt(() => api.setModel(tab.agent, model, targetSession));
		if (!res) return false;
		if (gen.write === write) {
			gen.follow++;
			tab.model = res.override;
			tab.modelProblem = undefined;
		}
		if (!opts?.quiet) tab.note(res.override ? `This conversation now uses ${res.override}. Other conversations of ${tab.agent} keep their own models.` : `This conversation uses ${tab.agent}'s default model (${res.model ?? info.model}) again.`);
		tab.touch();
		this.touch();
		return true;
	}

	async pickModel(tab: Tab): Promise<void> {
		const info = this.sidebarAgent(tab.agent);
		if (!info) return;
		const models = await this.loadPick(`Model for ${tab.agent} · ${tab.session}`, () => api.models(undefined, tab.peerName));
		if (!models) return;
		const current = this.modelOf(tab);
		if (!models.length && !current) return void (tab.kind === "peer-chat" ? undefined : await this.connectModel());
		const problem = this.modelProblemOf(tab);
		const items = [
			...(tab.model && info.model ? [{ value: "default", label: `${tab.agent}'s default`, about: info.model, model: info.model }] : []),
			...(current && !models.includes(current) ? [{ value: current, label: current, model: current, about: problem ?? "hidden or unavailable" }] : []),
			...models.map((m) => ({ value: m, label: m, model: m, about: m === info.model ? `${tab.agent}'s default` : undefined })),
		];
		const model = await this.pick({ title: `Model for ${tab.agent} · ${tab.session}`, items, current, placeholder: "Search models" });
		if (!model) return;
		const wanted = model === "default" ? null : model;
		if (wanted !== null && wanted === current) return;
		await this.setSessionModel(tab, wanted);
	}

	async pickReasoning(tab: Tab): Promise<void> {
		const info = this.sidebarAgent(tab.agent);
		if (!info) return;
		const current = this.thinkingOf(tab);
		const items = [
			...(tab.reasoning ? [{ value: "default", label: `${tab.agent}'s default`, about: info.thinking }] : []),
			...Object.entries(REASONING_ABOUT).map(([value, a]) => ({ value, label: value, about: value === info.thinking ? `${a} (${tab.agent}'s default)` : a })),
		];
		const level = await this.pick({ title: `Reasoning for ${tab.agent} · ${tab.session}`, items, current });
		if (level) await this.setReasoning(tab, level === "default" ? null : level);
	}

	async setReasoning(tab: Tab, level: string | null, opts?: { quiet?: boolean }): Promise<void> {
		const info = this.sidebarAgent(tab.agent);
		if (!info) return;
		this.keepTab(tab);
		const next = level === "default" ? null : level;
		if (next === null ? !tab.reasoning : next === this.thinkingOf(tab)) return;
		if (tab.draftSetup || (tab.kind === "peer-chat" && !tab.peerRemoteSession)) {
			if (tab.starting) return;
			tab.reasoning = next && next !== info.thinking ? next : undefined;
			tab.touch();
			this.touch();
			return;
		}
		const targetSession = tab.kind === "peer-chat" ? tab.peerRemoteSession! : tab.session;
		const gen = this.propState("thinking", tab.agent, tab.session);
		const write = ++gen.write;
		const res = await this.attempt(() => api.setThinking(tab.agent, next, targetSession));
		if (!res) return;
		if (gen.write === write) {
			gen.follow++;
			tab.reasoning = res.override;
		}
		const effective = res.thinking ?? res.level ?? info.thinking;
		if (!opts?.quiet) tab.note(res.override ? `This conversation now reasons at "${res.override}". Other conversations of ${tab.agent} keep their own reasoning levels.` : `This conversation uses ${tab.agent}'s default reasoning (${effective}) again.`);
		tab.touch();
		this.touch();
	}

	async pickMode(tab: Tab): Promise<void> {
		const info = this.sidebarAgent(tab.agent);
		if (!info) return;
		const items = [
			...(tab.mode ? [{ value: "default", label: `${tab.agent}'s default`, about: info.mode }] : []),
			...MODES.map((m) => ({ value: m.value, label: m.label, about: m.value === info.mode ? `${m.about} (${tab.agent}'s default)` : m.about, tone: m.value === "bypass" ? ("bad" as const) : undefined })),
		];
		const mode = await this.pick({ title: `Mode for ${tab.agent} · ${tab.session}`, items, current: this.modeOf(tab) });
		if (mode) await this.setMode(tab, mode === "default" ? null : mode);
	}

	async setMode(t: Tab, mode: string | null, opts?: { quiet?: boolean; resume?: boolean }): Promise<void> {
		const info = this.sidebarAgent(t.agent);
		if (!info) return;
		this.keepTab(t);
		const nextMode = mode === "default" ? null : mode;
		if (nextMode === null && !t.mode) return;
		if (t.draftSetup || (t.kind === "peer-chat" && !t.peerRemoteSession)) {
			if (t.starting) return;
			const valid = nextMode && MODES.some((m) => m.value === nextMode) ? (nextMode as Tab["mode"]) : undefined;
			t.mode = valid && valid !== info.mode ? valid : undefined;
			t.pauseNoted = false;
			t.touch();
			this.touch();
			return;
		}
		const targetSession = t.kind === "peer-chat" ? t.peerRemoteSession! : t.session;
		const gen = this.propState("mode", t.agent, t.session);
		const write = ++gen.write;
		const res = await this.attempt(() => api.setMode(t.agent, nextMode, targetSession, false, opts?.resume !== false));
		if (!res) return;
		if (gen.write === write) {
			gen.follow++;
			t.mode = res.override;
			t.pauseNoted = false;
		}
		const effective = res.mode;
		if (effective === "bypass" || effective === "plan") {
			for (const it of t.items) {
				if (it.t === "note" && it.kind === "restart-mode" && it.action) {
					it.action = undefined;
					it.v++;
				}
			}
		}
		if (!opts?.quiet) {
			const more: Record<string, string> = {
				bypass: "The agent no longer asks for approval, and the shell and file tools can reach your whole account and the network.",
				plan: "The agent looks, reads and asks, but changes nothing. Ask for what you want, read the plan, then switch the mode back to have the agent carry it out.",
				auto: "The agent's shell and file tools work without a sandbox and can reach your whole account and the network. The agent still asks before critical actions.",
				safe: "The agent's shell and file tools work inside a sandbox, limited to the agent's own folders and anything you allow.",
				manual: "Each command, edit and message waits for your go-ahead.",
			};
			t.note(
				res.override
					? `This conversation is now in ${effective} mode${effective === "bypass" || effective === "plan" ? " (until pine restarts)" : ", saved across restarts"}. Other conversations of ${t.agent} keep their own modes.`
					: `This conversation uses ${t.agent}'s default mode (${effective}) again.`,
				effective === "bypass" ? "warn" : "muted",
				{ lines: [{ text: more[effective] ?? "" }] },
			);
		}
		t.touch();
		await this.refreshTaints();
	}

	private async startGoal(tab: Tab, text: string, existing?: Of<"user">): Promise<boolean> {
		// The first round is the objective itself, sent as a message of the owner's.
		const mine = existing ?? tab.add({ t: "user", text, at: Date.now() });
		if (!existing) {
			tab.awaiting.push(text);
			tab.touch();
		}
		try {
			const res = await api.setGoal(tab.agent, tab.session, { objective: text });
			if (res.goal) tab.goal = res.goal;
			this.firstRound(tab, mine, res.goal?.task);
			return true;
		} catch (e) {
			tab.awaiting = tab.awaiting.filter((x) => x !== text);
			tab.remove(mine);
			tab.note(`No goal set: ${errText(e)}`, "bad");
			tab.touch();
			return false;
		}
	}

	private async startSwarm(tab: Tab, text: string, existing?: Of<"user">): Promise<boolean> {
		// The first round is the job itself, sent as a message of the owner's.
		const mine = existing ?? tab.add({ t: "user", text, at: Date.now() });
		if (!existing) {
			tab.awaiting.push(text);
			tab.touch();
		}
		try {
			const res = await api.setSwarm(tab.agent, tab.session, { objective: text });
			if (res.swarm) tab.swarm = res.swarm;
			this.firstRound(tab, mine, res.swarm?.task);
			return true;
		} catch (e) {
			tab.awaiting = tab.awaiting.filter((x) => x !== text);
			tab.remove(mine);
			tab.note(`No swarm started: ${errText(e)}`, "bad");
			tab.touch();
			return false;
		}
	}

	/** Starts a Goal or Swarm on a tab, materializing any lazy draft (mode, folder, worktree, group, overrides) first. */
	private async startLoop(kind: "goal" | "swarm", tab: Tab, text: string): Promise<boolean> {
		const run = (existing?: Of<"user">) => (kind === "goal" ? this.startGoal(tab, text, existing) : this.startSwarm(tab, text, existing));
		if (!tab.draftSetup) {
			const started = await run();
			if (started) void this.refreshConversations(tab.agent);
			return started;
		}
		if (tab.starting) return false;
		tab.starting = true;
		const mine = tab.add({ t: "user", text, at: Date.now() });
		tab.awaiting.push(text);
		const titleKey = `${tab.agent}:${tab.session}`;
		const conv = this.conversations.get(tab.agent)?.find((c) => c.session === tab.session);
		const setTitle = Boolean(text && !conv?.name && !conv?.topic && !this.titles.has(titleKey));
		if (setTitle) this.titles.set(titleKey, short(oneLine(pathNames(text)), 48));
		tab.touch();
		this.touch();
		try {
			const mat = await this.materializeDraft(tab, `/${kind} ${text}`, false);
			if (!mat.ok) {
				if (setTitle) this.titles.delete(titleKey);
				tab.awaiting = tab.awaiting.filter((x) => x !== text);
				tab.remove(mine);
				tab.touch();
				this.touch();
				return false;
			}
			const started = await run(mine);
			if (!started) {
				if (setTitle) this.titles.delete(titleKey);
				await mat.rollback();
				return false;
			}
			tab.draftSetup = undefined;
			tab.draftProbe = undefined;
			this.saveTabs();
			void this.refreshConversations(tab.agent);
			this.touch();
			return true;
		} finally {
			tab.starting = false;
			tab.touch();
		}
	}

	async setGoal(tab: Tab, arg: string): Promise<boolean> {
		if (tab.kind !== "chat") return false;
		this.keepTab(tab);
		const text = arg.trim();
		const word = text.toLowerCase();
		if (!text) {
			tab.goal = tab.draftSetup ? undefined : (await api.goal(tab.agent, tab.session).catch(() => undefined))?.goal;
			if (tab.goal) tab.add({ t: "goal", goal: tab.goal, full: true });
			else tab.note("This conversation has no goal. Set one, and the agent keeps working until the goal is met.");
			tab.touch();
			return true;
		}
		if (word === "pause" || word === "resume" || word === "clear") {
			if (tab.draftSetup) {
				this.flash(word === "clear" ? "This conversation has no goal." : "This conversation has no goal yet.");
				return false;
			}
			// What changes is drawn when the daemon reports it.
			const done = await this.attempt(() => api.setGoal(tab.agent, tab.session, { action: word }));
			if (word === "clear" && done && !done.cleared) this.flash("This conversation has no goal.");
			return Boolean(done);
		}
		return this.startLoop("goal", tab, text);
	}

	/** The objective of a goal or the job of a swarm is a message of the owner's and a task, like one that was typed. */
	private firstRound(tab: Tab, mine: Of<"user">, task?: number): void {
		if (task === undefined) return;
		tab.roots.add(task);
		tab.ownerTurns.add(task);
		mine.task = task;
		mine.v++;
		this.sentAs(tab, mine, task);
		tab.touch();
	}

	/** /swarm: show it, start one on a job, or pause, resume or clear it. The daemon keeps it and decides everything about it. */
	async setSwarm(tab: Tab, arg: string): Promise<boolean> {
		if (tab.kind !== "chat") return false;
		this.keepTab(tab);
		const text = arg.trim();
		const word = text.toLowerCase();
		if (!text) {
			tab.swarm = tab.draftSetup ? undefined : (await api.swarm(tab.agent, tab.session).catch(() => undefined))?.swarm;
			if (tab.swarm) tab.add({ t: "swarm", swarm: tab.swarm, full: true });
			else tab.note("This conversation has no swarm. Type /swarm followed by the job. The agent splits the job among sub-agents on the board, and the result is checked before the agent reports that it is done.");
			tab.touch();
			return true;
		}
		if (word === "pause" || word === "resume" || word === "clear") {
			if (tab.draftSetup) {
				this.flash(word === "clear" ? "This conversation has no swarm." : "This conversation has no swarm yet.");
				return false;
			}
			const done = await this.attempt(() => api.setSwarm(tab.agent, tab.session, { action: word }));
			if (word === "clear" && done && !done.cleared) this.flash("This conversation has no swarm.");
			return Boolean(done);
		}
		return this.startLoop("swarm", tab, text);
	}

	async askGoal(tab: Tab): Promise<void> {
		const g = tab.goal;
		const items = g ? [...(g.status === "active" ? [{ value: "pause", label: "Pause", about: "no further rounds until you resume" }] : g.status !== "met" ? [{ value: "resume", label: "Resume", about: "continue working on the goal" }] : [{ value: "resume", label: "Resume", about: "the goal was marked as met too early" }]), { value: "clear", label: "Clear", about: "remove the goal from this conversation" }] : [];
		const answer = await this.pick({ title: g ? `Goal: ${short(oneLine(g.objective), 70)}` : "Set a goal for this conversation", items, free: true, placeholder: g ? "Or type a new objective and press ↩" : "What should the agent achieve? It works until a judge says the goal is met" });
		if (answer) await this.setGoal(tab, answer);
	}

	/** /btw: ask an ephemeral side question from the live conversation snapshot without steering or pausing a goal. */
	async askBtw(tab: Tab, arg?: string): Promise<void> {
		if (tab.kind !== "chat") return;
		if (tab.draftSetup) {
			this.flash("Send a message first; there's no conversation to ask about yet.");
			return;
		}
		let question = (arg ?? "").trim();
		if (!question) {
			const picked = await this.pick({
				title: "Side question (/btw)",
				items: [],
				free: true,
				placeholder: "Ask without steering, pausing a goal, or adding to the conversation",
			});
			if (!picked?.trim()) return;
			question = picked.trim();
		}
		const item = tab.add({ t: "btw", btwId: "", question, text: "", live: true, at: Date.now() });
		tab.touch();
		try {
			const res = await api.btw(tab.agent, tab.session, question);
			if (!item.btwId && res.id) {
				// Dedup in case the SSE `start` event arrived before the HTTP 202 response.
				const dup = tab.items.find((it): it is Of<"btw"> => it !== item && it.t === "btw" && it.btwId === res.id);
				if (dup) {
					tab.remove(item);
				} else {
					item.btwId = res.id;
					item.v++;
				}
				tab.touch();
			}
		} catch (e) {
			item.live = false;
			item.error = errText(e);
			item.v++;
			tab.touch();
		}
	}

	async cancelBtw(tab: Tab, item: Of<"btw">): Promise<void> {
		if (!item.live) return;
		if (item.btwId) {
			await api.cancelBtw(tab.agent, item.btwId).catch(() => {});
		} else {
			item.live = false;
			item.error = "Cancelled.";
			item.v++;
			tab.touch();
		}
	}

	dismissBtw(tab: Tab, item: Of<"btw">): void {
		if (item.live && item.btwId) void api.cancelBtw(tab.agent, item.btwId).catch(() => {});
		tab.remove(item);
		tab.touch();
	}

	/** Pins or unpins a conversation, from its tab or its row in the side bar: a star on both, and first in its list. */
	async pin(tab: Tab | { agent: string; session: string }, pinned: boolean): Promise<void> {
		if (!(await this.attempt(() => api.pinSession(tab.agent, tab.session, pinned)))) return;
		if (tab instanceof Tab) this.keepTab(tab);
		const key = `${tab.agent}:${tab.session}`;
		if (pinned) this.pins.add(key);
		else this.pins.delete(key);
		if (pinned && (this.zones.some((z) => z.members.includes(key)) || this.archived.has(key))) {
			this.zones = this.zones.map((z) => ({ ...z, members: z.members.filter((m) => m !== key) }));
			if (this.archived.delete(key)) this.archived = new Map(this.archived);
			void this.refreshZones();
		}
		this.touch();
		void this.refreshConversations(tab.agent);
	}

	/** Keeps client-side pin, custom zone, archive, and selection keys aligned when a conversation session key changes (rename). */
	private remapConversationKey(fromKey: string, toKey: string): void {
		if (fromKey === toKey) return;
		if (this.pins.delete(fromKey)) this.pins.add(toKey);
		if (this.zones.some((z) => z.members.includes(fromKey))) {
			this.zones = this.zones.map((z) => (z.members.includes(fromKey) ? { ...z, members: z.members.map((m) => (m === fromKey ? toKey : m)) } : z));
		}
		const archivedAt = this.archived.get(fromKey);
		if (archivedAt !== undefined) {
			this.archived.delete(fromKey);
			this.archived.set(toKey, archivedAt);
			this.archived = new Map(this.archived);
		}
		if (this.selected.delete(fromKey)) this.selected.add(toKey);
		const drafts = this.envDrafts();
		const keptDraft = drafts.get(fromKey);
		if (keptDraft) {
			drafts.delete(fromKey);
			drafts.set(toKey, keptDraft);
			this.draftsV++;
			this.persistDraftsNow();
		}
	}

	async rename(agent: string, session: string, to: string): Promise<string | undefined> {
		const done = await this.attempt(() => api.renameSession(agent, session, to));
		if (!done) return undefined;
		for (const t of this.tabs) if (t.kind === "chat" && t.agent === agent && t.session === session) ((t.session = done.session), t.touch());
		this.navHistory.renameSession(agent, session, done.session);
		const list = this.conversations.get(agent);
		if (list) this.conversations.set(agent, list.map((c) => c.session === session ? { ...c, session: done.session, name: done.name } : c));
		this.remapConversationKey(`${agent}:${session}`, `${agent}:${done.session}`);
		if (this.conversationPreviews.delete(`${agent}:${session}`)) PREVIEWS.touch();
		this.saveTabs();
		this.touch();
		void this.refreshConversations(agent);
		void this.refreshZones();
		void this.refreshTaints();
		return done.session;
	}

	async regenerateConversationTitle(agent: string, session: string): Promise<void> {
		const out = await this.attempt(() => api.regenerateTitle(agent, session));
		if (!out) return;
		await this.refreshConversations(agent);
		this.touch();
	}

	async askRename(tab: Tab): Promise<void> {
		if (tab.kind !== "chat") return;
		const to = await this.pick({ title: `Rename ${this.titleOf(tab.agent, tab.session)}`, items: [], free: true, placeholder: "New name" });
		if (to?.trim()) await this.rename(tab.agent, tab.session, to.trim());
	}

	/** Marks of removals started in this window (`agent:session` -> tab id watermarks), so their delayed SSE echoes do not close a fresh tab opened right after under the same key. */
	private ownRemoves = new Map<string, number[]>();

	private markRemove(agent: string, session: string): () => void {
		const key = `${agent}:${session}`;
		const mark = uid();
		const queue = this.ownRemoves.get(key) ?? [];
		queue.push(mark);
		this.ownRemoves.set(key, queue);
		return () => {
			const i = queue.indexOf(mark);
			if (i >= 0) queue.splice(i, 1);
			if (!queue.length) this.ownRemoves.delete(key);
		};
	}

	async removeConversation(agent: string, session: string): Promise<void> {
		if (this.isPeerTarget(agent)) {
			const title = this.titleOf(agent, session);
			const at = agent.indexOf("@");
			await this.deletePeerChat(agent.slice(at + 1), agent.slice(0, at), session);
			this.flash(`Removed ${agent}'s conversation ${title}.`, "muted", 4000);
			return;
		}
		const title = this.titleOf(agent, session);
		const unmark = this.markRemove(agent, session);
		const gone = await this.attempt(() => api.removeSession(agent, session));
		if (!gone) {
			unmark();
			return;
		}
		this.dropTabs(agent, session);
		const with_ = [...(gone.sources.length ? [`${plural(gone.sources.length, "event source")} ${gone.sources.join(", ")}`] : gone.unsubscribed.length ? [`${plural(gone.unsubscribed.length, "subscription")} to ${gone.unsubscribed.join(", ")}`] : []), ...(gone.servers.length ? [`${plural(gone.servers.length, "MCP server")} ${gone.servers.join(", ")}`] : [])];
		this.flash(`Removed ${agent}'s conversation ${title}${with_.length ? `, with ${with_.join(" and ")}` : ""}.`, "muted", with_.length ? 7000 : 4000);
		void this.refreshConversations(agent);
	}

	/** A conversation is gone: drop its cached state and any tabs that showed it (up to `maxId` when echoing our own removal). */
	private dropTabs(agent: string, session: string, maxId?: number): void {
		const key = `${agent}:${session}`;
		const newer = maxId !== undefined && this.tabs.some((t) => t.kind === "chat" && t.agent === agent && t.session === session && t.id > maxId);
		if (!newer) {
			this.ended.delete(key);
			this.ephemeralMeta.delete(key);
			this.titles.delete(key);
			this.titledTabs.delete(key);
			this.pins.delete(key);
			this.taints.delete(key);
			this.sessionModes.delete(key);
			if (this.envDrafts().delete(key)) {
				this.draftsV++;
				this.persistDraftsNow();
			}
			this.codeFiles.delete(key);
			this.scrolls.delete(`chat:${key}`);
			if (this.conversationPreviews.delete(key)) PREVIEWS.touch();
			this.selected.delete(conversationKey(agent, session));
			this.navHistory.removeSession(agent, session);
			const list = this.conversations.get(agent);
			if (list) this.conversations.set(agent, list.filter((c) => c.session !== session));
		}
		const showing = this.tabs.filter((t) => t.kind === "chat" && t.agent === agent && t.session === session && (maxId === undefined || t.id <= maxId));
		if (!showing.length) {
			if (!newer) this.touch();
			return;
		}
		const { holder, wasActive } = this.removeFromDock(showing);
		for (const tab of showing) tab.approvals.clear();
		if (!newer) void bridge.termClose(key).catch(() => {});
		this.restoreAfterClose(holder, wasActive, undefined, true);
	}

	async copyText(text: string, said: string): Promise<boolean> {
		try {
			await navigator.clipboard.writeText(text);
			this.flash(said);
			return true;
		} catch {
			this.flash("Could not copy to the clipboard.", "bad");
			return false;
		}
	}

	async copyAnswer(tab: Tab): Promise<void> {
		if (!tab.lastAnswer) return this.flash("There is no answer to copy yet.");
		await this.copyText(tab.lastAnswer, "Copied the last answer as Markdown.");
	}

	/** Lazily fetch the summary of an older compaction task from its session file via `/tasks/:id/transcript`. */
	async loadCompactionSummary(tab: Tab, item: Of<"compact">): Promise<void> {
		if (item.summary || item.missing) return;
		try {
			const data = await api.transcript(item.task);
			const text = data.entries.find((e) => e.kind === "text" && e.text?.trim())?.text?.trim();
			if (text) item.summary = text;
			else item.missing = true;
		} catch {
			item.missing = true;
		}
		item.v++;
		tab.touch();
	}

	/** A conversation as Markdown: what was said, and with `full` what the agent thought and called. */
	async markdownFor(agent: string, session: string, full: boolean): Promise<string> {
		const tasks = (await api.history(agent, session, 500)).filter((t) => isConversationTurn(t)).reverse();
		const out = [`# ${agent} · ${session}`, "", `Exported from pine on ${new Date().toLocaleString("sv-SE")}.`];
		for (const t of tasks) {
			if (t.meta?.compact) {
				out.push("", "---", "", `*${t.result || "The earlier part of the conversation was summarised here."}*`);
				if (full && t.status === "done") {
					const summary = t.meta.compaction?.summary || (await api.transcript(t.id).catch(() => undefined))?.entries.find((e) => e.kind === "text" && e.text?.trim())?.text;
					if (summary?.trim()) out.push("", "<details><summary>Summary</summary>", "", summary.trim(), "", "</details>");
				}
				continue;
			}
			out.push("", t.kind === "prompt" ? (t.meta?.steered !== undefined ? "## You, while the agent worked" : "## You") : t.kind === "thread" ? `## Message ${threadFrom(t.meta?.from, t.agent)}` : `## ${t.kind === "event" ? `Event${t.meta?.label ? `: ${t.meta.label}` : ""}` : `pine (${t.kind})`}`, "", ownerSaid(t).trim());
			if (t.meta?.steered !== undefined) continue;
			if (full) {
				const steps = (await api.transcript(t.id).catch(() => undefined))?.entries ?? [];
				for (const s of steps) {
					if (s.kind === "thinking" && s.text?.trim()) out.push("", "<details><summary>Thinking</summary>", "", s.text.trim(), "", "</details>");
					else if (s.kind === "tool") out.push("", `- ${s.ok === false ? "✗" : "✓"} \`${s.tool}\`${s.subject ? ` ${oneLine(s.subject)}` : ""}${s.ok === false && s.result ? `: ${short(oneLine(s.result), 300)}` : ""}`);
				}
			}
			out.push("", `## ${t.agent}`, "", t.status === "done" ? t.result?.trim() || "(no answer)" : `*${t.status}${t.error && t.error !== t.status ? `: ${t.error}` : ""}*`);
		}
		return `${out.join("\n")}\n`;
	}

	/** The conversation as Markdown: what was said, and with `full` what the agent thought and called. */
	async markdownOf(tab: Tab, full: boolean): Promise<string> {
		return this.markdownFor(tab.agent, tab.session, full);
	}

	async exportConversation(tab: Tab, full: boolean): Promise<void> {
		if (tab.kind !== "chat") return;
		const text = await this.attempt(() => this.markdownOf(tab, full));
		if (!text) return;
		const saved = await bridge.saveText(`pine-${tab.agent}-${tab.session}-${new Date().toISOString().slice(0, 10)}.md`, text);
		if (saved) this.flash(`Saved to ${tilde(saved)}.`, "good");
	}

	// ---- approvals and questions -------------------------------------------------------------------

	/** True when the daemon took the decision; `quiet` says nothing when it did not (the caller does). */
	async decide(id: string, allow: boolean, always = false, values?: Record<string, string>, quiet = false, persist = false): Promise<boolean> {
		const holder = this.tabs.find((t) => t.approvals.has(id));
		if (holder) this.keepTab(holder);
		const r = await this.attempt(() => api.decide(id, allow, always, values, persist));
		if (r && !r.decided && !quiet) this.flash("That request was already answered.");
		return Boolean(r?.decided);
	}

	/**
	 * Whether a question or an approval is this tab's own: asked in its conversation. A tab may hold one
	 * of another conversation of the agent's, or of another agent's, when that has no tab (`holderFor`):
	 * it is said in the line under the conversation then, never answered from this one.
	 */
	ownAsk(tab: Tab, req: Approval): boolean {
		return tab.kind === "chat" && req.agent === tab.agent && (req.root === undefined || tab.roots.has(req.root));
	}

	/**
	 * The questions of a conversation that are open, by the one rule the daemon goes by too
	 * (`openQuestions` in src/agents.ts): those its latest turn asked after the last message of the
	 * owner's that was steered into it, while no other message of the owner's has come after them (a
	 * turn of its own, or one on its way), and the agent's next turn has not begun. What comes back is
	 * the turn's questions with only the open ones in `asked`. The card, the line that brings a folded
	 * card back, the thread, the tab's mark and the app's icon all ask this, so that they always agree.
	 */
	private openQCache = new WeakMap<Tab, { v: number; value: Of<"questions"> | undefined }>();

	openQuestions(tab: Tab): Of<"questions"> | undefined {
		if (tab.kind !== "chat" || !tab.roots.size) return undefined;
		const cached = this.openQCache.get(tab);
		if (cached && cached.v === tab.v) return cached.value;
		const value = this.computeOpenQuestions(tab);
		this.openQCache.set(tab, { v: tab.v, value });
		return value;
	}

	private computeOpenQuestions(tab: Tab): Of<"questions"> | undefined {
		for (let at = tab.items.length - 1; at >= 0; at--) {
			if (tab.items[at].t !== "questions") continue;
			const item = tab.items[at] as Of<"questions">;
			// Only a subsequent owner reply turn (`ANSWERED_BY_MESSAGE`) closes earlier questions;
			// `notify` turns (goal rounds, background completions) and non-reply events leave them open.
			let answeredByLaterTurn = false;
			for (const id of tab.ownerTurns) {
				if (id > item.task) {
					answeredByLaterTurn = true;
					break;
				}
			}
			if (answeredByLaterTurn) return undefined;
			// An optimistic owner message typed here that does not have a task id yet closes them immediately.
			for (let i = at + 1; i < tab.items.length; i++) {
				const it = tab.items[i];
				if (it.t === "user" && !it.roomOnly && !it.from && !it.steer && it.task === undefined) return undefined;
			}
			// Steered owner replies into this turn close questions asked at or before them;
			// a steered owner reply into a later turn closes them all.
			let told = -Infinity;
			for (const [steerTask, info] of tab.steeredOwnerReplies) {
				if (steerTask <= item.task) continue;
				if (info.into !== item.task) return undefined;
				if (info.at > told) told = info.at;
			}
			const settled = tab.settledQuestions.get(item.task);
			const open: AskedQuestion[] = [];
			let definedCount = 0;
			for (let idx = 0; idx < item.asked.length; idx++) {
				const q = item.asked[idx];
				if (!q) continue;
				definedCount++;
				if (settled?.has(idx)) continue;
				if ((q.when ?? 0) > told) open.push(q);
			}
			if (open.length) return open.length === definedCount ? item : { ...item, asked: open };
		}
		return undefined;
	}

	/** Whether a new conversation in a git repository starts in a worktree by default (Settings > General). */
	get worktreeByDefault(): boolean {
		return this.prefs.worktreeByDefault !== false;
	}

	/** Whether the one-time contextual mobile notification opt-in strip should show. */
	get showPushPrimer(): boolean {
		if (this.pushPrimerDismissed || !this.connected || this.service.status !== "ready") return false;
		const st = this.pushStatus;
		if (!st?.supported || st.enabled || st.permission !== "prompt") return false;
		if (st.platform === "android" && st.firebaseReady === false) return false;
		return true;
	}

	/** Syncs cached mobile push status (from Settings or native checks) so the primer stays accurate. */
	setPushStatus(status: PushStatus | undefined): void {
		this.pushStatus = status;
		if (status?.enabled && status.permission === "granted") this.dismissPushPrimer();
		else this.touch();
	}

	/** Refreshes mobile push status after connecting to a daemon. */
	async refreshPushStatus(): Promise<void> {
		if (typeof bridge.pushStatus !== "function") return;
		const status = await bridge.pushStatus().catch(() => undefined);
		if (status) {
			this.pushStatus = status;
			this.touch();
		}
	}

	/** Triggers the OS notification permission prompt from the contextual primer. */
	async enablePushFromPrimer(): Promise<void> {
		if (typeof bridge.pushEnable !== "function" || this.pushPrimerBusy) return;
		this.pushPrimerBusy = true;
		this.touch();
		try {
			const updated = await bridge.pushEnable(true);
			this.pushStatus = updated;
			if (updated.enabled && updated.permission === "granted") {
				this.pushPrimerDismissed = true;
				localStorage.setItem("pine.push.primer.dismissed", "1");
				void bridge.prefs({ notify: true }).then((p) => {
					this.prefs = p;
					this.touch();
				}).catch(() => {});
				this.flash("Notifications enabled.");
			} else if (updated.permission === "denied") {
				this.pushPrimerDismissed = true;
				localStorage.setItem("pine.push.primer.dismissed", "1");
				this.flash("Notifications blocked in system settings.");
			}
		} catch {
			this.flash("Could not enable notifications.");
		} finally {
			this.pushPrimerBusy = false;
			this.touch();
		}
	}

	/** Permanently dismisses the one-time mobile notification primer on this device. */
	dismissPushPrimer(): void {
		if (this.pushPrimerDismissed) return;
		this.pushPrimerDismissed = true;
		localStorage.setItem("pine.push.primer.dismissed", "1");
		this.touch();
	}

	/** Permanently dismisses the one-time neural voice pack primer on this device. */
	dismissVoiceModelPrimer(): void {
		if (this.voiceModelPrimerDismissed) return;
		this.voiceModelPrimerDismissed = true;
		localStorage.setItem("pine.voice.primer.dismissed", "1");
		this.touch();
	}

	/** Marks a chat tab as having used dictation in this session so the one-time wake-word primer can appear in context. */
	noteDictationUsed(tabKey: string): void {
		if (this.wakeWordPrimerDismissed || this.wakeWordPrimerTabKey === tabKey) return;
		this.wakeWordPrimerTabKey = tabKey;
		this.touch();
	}

	/** Permanently dismisses the one-time wake-word ("Hey Pine") primer on this device. */
	dismissWakeWordPrimer(): void {
		if (this.wakeWordPrimerDismissed) return;
		this.wakeWordPrimerDismissed = true;
		this.wakeWordPrimerTabKey = undefined;
		localStorage.setItem("pine.wakeword.primer.dismissed", "1");
		this.touch();
	}

	/** How the sidebar indents rows under folders and agents (Settings > General and the sidebar view menu). */
	get sidebarLayout(): SidebarLayout {
		const v = this.prefs.sidebarLayout;
		return v === "tree" || v === "flush" ? v : "curved";
	}

	/** Switch the sidebar layout between flush-left and tree rail, keeping Settings and the view menu in sync. */
	async setSidebarLayout(sidebarLayout: SidebarLayout): Promise<void> {
		if (this.sidebarLayout === sidebarLayout) return;
		this.prefs = { ...this.prefs, sidebarLayout };
		this.touch();
		this.prefs = await bridge.prefs({ sidebarLayout }).catch(() => this.prefs);
		this.touch();
	}

	/** Whether hovering a conversation in the sidebar opens a preview card (Settings > Appearance, default on). */
	get hoverPreviews(): boolean {
		return this.prefs.hoverPreviews !== false;
	}

	/** Toggle sidebar hover previews. */
	async setHoverPreviews(hoverPreviews: boolean): Promise<void> {
		if (this.hoverPreviews === hoverPreviews) return;
		this.prefs = { ...this.prefs, hoverPreviews };
		this.touch();
		this.prefs = await bridge.prefs({ hoverPreviews }).catch(() => this.prefs);
		this.touch();
	}

	/** Where clicked web links in conversations open by default (Settings > General, default "pine"). */
	get openLinks(): OpenLinks {
		return this.prefs.openLinks === "browser" ? "browser" : "pine";
	}

	/** Change where clicked web links in conversations open by default. */
	async setOpenLinks(openLinks: OpenLinks): Promise<void> {
		if (this.openLinks === openLinks) return;
		this.prefs = { ...this.prefs, openLinks };
		this.touch();
		this.prefs = await bridge.prefs({ openLinks }).catch(() => this.prefs);
		this.touch();
	}

	/** The open questions whose card stands above the composer: those the owner did not fold away. */
	shownQuestions(tab: Tab): Of<"questions"> | undefined {
		const open = this.openQuestions(tab);
		return open && !tab.dockFolded && tab.folded !== open.task ? open : undefined;
	}

	/** Fold the open questions' card away, or bring it back (`FoldButton` in the card's corner, `FoldedCard` in its place). */
	foldQuestions(tab: Tab, fold: boolean): void {
		const open = this.openQuestions(tab);
		if (!open) return;
		this.foldDock(tab, fold);
	}

	/** Whether a tab waits for the owner: an approval, or questions that are open (its "!", the app's icon). */
	waits(tab: Tab): boolean {
		return tab.approvals.size > 0 || Boolean(this.openQuestions(tab));
	}

	/** Open questions + turn numbering for `tab` when `tab.questionDraft` holds at least one answered question for that turn. */
	private activeQuestionDraft(tab: Tab): { open: Of<"questions">; draft: QuestionDraft; questions: AskedQuestion[]; numbers: number[] } | undefined {
		const open = this.openQuestions(tab);
		const draft = tab.questionDraft;
		if (!open || !draft || draft.task !== open.task) return undefined;
		const questions = open.asked.filter(Boolean);
		if (!questions.some((q, i) => Boolean(questionAnswerSummary(q, draft.picked[i], draft.typed[i])))) return undefined;
		const turn = tab.items.findLast((it) => it.t === "questions" && it.task === open.task);
		const numbers = questionNumbers(turn?.t === "questions" ? turn.asked : open.asked, questions);
		return { open, draft, questions, numbers };
	}

	/** Composer chips representing each currently answered question of `tab`'s open questions turn. */
	questionAnswerChips(tab: Tab): QuestionAnswerChip[] {
		const active = this.activeQuestionDraft(tab);
		if (!active) return [];
		const { open, draft, questions, numbers } = active;
		const several = questions.length > 1;
		const chips: QuestionAnswerChip[] = [];
		for (let i = 0; i < questions.length; i++) {
			const q = questions[i];
			const answer = questionAnswerSummary(q, draft.picked[i], draft.typed[i]);
			if (!answer) continue;
			const num = numbers[i] ?? i + 1;
			const topic = q.header || oneLine(q.question);
			chips.push({
				task: open.task,
				index: i,
				num,
				several,
				question: oneLine(q.question),
				header: q.header,
				title: several ? `${questionLabel(num)} · ${topic}` : topic,
				answer,
			});
		}
		return chips;
	}

	/** Sync live answers/step from `QuestionsCard` into `tab.questionDraft` without remounting the card. */
	setQuestionDraft(tab: Tab, task: number, picked: number[][], typed: (string | undefined)[], item: number): void {
		const open = this.openQuestions(tab);
		if (!open || open.task !== task) return;
		const prev = tab.questionDraft?.task === task ? tab.questionDraft : undefined;
		tab.questionDraft = {
			task,
			picked: picked.map((p) => [...p]),
			typed: [...typed],
			item,
			focusCard: prev?.focusCard,
			nonce: prev?.nonce ?? 0,
		};
		tab.touchDraft();
	}

	/** Unfold `QuestionsCard` (if folded) and jump directly to question `index` (triggered by clicking a composer chip). */
	focusQuestion(tab: Tab, task: number, index: number): void {
		const open = this.openQuestions(tab);
		if (!open || open.task !== task) return;
		const questions = open.asked.filter(Boolean);
		const clamped = Math.max(0, Math.min(index, Math.max(0, questions.length - 1)));
		const prev = tab.questionDraft?.task === task ? tab.questionDraft : undefined;
		tab.folded = undefined;
		tab.dockFolded = false;
		tab.dockOpen = "questions";
		tab.questionDraft = {
			task,
			picked: prev ? prev.picked.map((p) => [...p]) : questions.map(() => []),
			typed: prev ? [...prev.typed] : questions.map(() => undefined),
			item: clamped,
			focusCard: true,
			nonce: ++questionDraftIds,
		};
		tab.touchDraft();
		tab.touch();
		this.touch();
	}

	/** Clear one question's drafted answer (triggered by clicking `×` on its composer chip) and sync `QuestionsCard`. */
	clearQuestionDraftItem(tab: Tab, task: number, index: number): void {
		const open = this.openQuestions(tab);
		const prev = tab.questionDraft;
		if (!open || open.task !== task || !prev || prev.task !== task) return;
		const picked = prev.picked.map((p, i) => (i === index ? [] : [...p]));
		const typed = prev.typed.map((t, i) => (i === index ? undefined : t));
		tab.questionDraft = {
			task,
			picked,
			typed,
			item: prev.item,
			focusCard: false,
			nonce: ++questionDraftIds,
		};
		tab.touchDraft();
		tab.touch();
	}

	/** Answer the open questions from their card: an ordinary message of the owner's, which starts the agent's next turn. */
	async answerQuestions(tab: Tab, text: string): Promise<void> {
		tab.questionDraft = undefined;
		if (tab.dockOpen === "questions") tab.dockOpen = undefined;
		tab.touchDraft();
		await this.submit(tab, text, "steer", true);
		this.reconcileDock(tab);
	}

	/** A question a turn asked, live: it joins the turn's questions, at its place, after the work before it. */
	private noteAsked(tab: Tab, task: number, asked: AskedQuestion & { at: number }, replay = false): void {
		const { at, ...question } = asked;
		let item = tab.items.findLast((it): it is Of<"questions"> => it.t === "questions" && it.task === task);
		if (!item) {
			this.endWork(tab);
			item = tab.add({ t: "questions", task, agent: tab.agent, asked: [] });
		} else if (tab.said?.task === task) {
			tab.said = undefined;
		}
		const existed = Boolean(item.asked[at]);
		item.asked[at] = question;
		item.v++;
		if (!replay && !existed) this.readAloudHooks?.onQuestions(tab, [question]);
		if (at === 0 && tab.dockFolded && tab.approvals.size === 0) {
			tab.dockFolded = false;
			tab.folded = undefined;
			tab.dockOpen = "questions";
		}
		// The tab's mark and the side bar's say that it waits for the owner.
		this.dirty.add(tab).add(this);
	}

	/**
	 * Every waiting item docked above a tab's composer, in order: approvals, secret/token inputs,
	 * this conversation's sign-in choices, and open questions.
	 */
	dockItems(tab: Tab): ComposerDockItem[] {
		const out: ComposerDockItem[] = [];
		for (const item of tab.approvals.values()) {
			if (isPick(item.req) && !this.ownAsk(tab, item.req)) continue;
			const kind: "approval" | "token" | "choice" = isPick(item.req) ? "choice" : item.req.inputs?.length ? "token" : "approval";
			out.push({ id: item.req.id, kind, item });
		}
		if (tab.kind === "chat") {
			const open = this.openQuestions(tab);
			if (open) out.push({ id: "questions", kind: "questions", item: open });
		}
		return out;
	}

	/** The single expanded item id in a tab's composer rail, or undefined when folded or manually collapsed. */
	expandedDockId(tab: Tab): string | undefined {
		if (tab.dockFolded) return undefined;
		const items = this.dockItems(tab);
		if (!items.length) return undefined;
		if (tab.dockOpen === "" && items.length > 1) return undefined;
		if (tab.dockOpen && items.some((i) => i.id === tab.dockOpen)) return tab.dockOpen;
		return items[0].id;
	}

	/** Expand one row of a tab's rail (collapsing any other row), or collapse it if already expanded. */
	toggleDockItem(tab: Tab, id: string): void {
		this.keepTab(tab);
		const items = this.dockItems(tab);
		if (tab.dockFolded) {
			this.foldDock(tab, false);
			tab.dockOpen = id;
			tab.touch();
			this.touch();
			return;
		}
		if (this.expandedDockId(tab) === id) {
			if (items.length <= 1) return this.foldDock(tab, true);
			tab.dockOpen = "";
		} else {
			tab.dockOpen = id;
			this.later.delete(id);
		}
		tab.touch();
		this.touch();
	}

	/** Fold a tab's whole composer rail into its 1-line summary bar, or expand it again. */
	foldDock(tab: Tab, fold: boolean): void {
		this.keepTab(tab);
		tab.dockFolded = fold;
		const openQ = this.openQuestions(tab);
		if (fold) {
			if (openQ) tab.folded = openQ.task;
			for (const a of tab.approvals.values()) if (isPick(a.req) && this.ownAsk(tab, a.req)) this.later.add(a.req.id);
		} else {
			tab.folded = undefined;
			for (const a of tab.approvals.values()) if (isPick(a.req)) this.later.delete(a.req.id);
			const items = this.dockItems(tab);
			if (!tab.dockOpen || !items.some((i) => i.id === tab.dockOpen)) tab.dockOpen = items[0]?.id;
		}
		tab.touch();
		this.touch();
	}

	/** Toggle whether a rail with 4+ waiting items shows all rows instead of capping to 3. */
	setDockShowAll(tab: Tab, showAll: boolean): void {
		tab.dockShowAll = showAll;
		tab.touch();
		this.touch();
	}

	/** Keep rail fold/overflow/selection tidy after an item settles. */
	private reconcileDock(tab: Tab): void {
		const items = this.dockItems(tab);
		if (!items.length) {
			tab.dockFolded = false;
			tab.dockShowAll = false;
			tab.dockOpen = undefined;
			return;
		}
		if (items.length <= 3) tab.dockShowAll = false;
		if (tab.dockOpen && !items.some((i) => i.id === tab.dockOpen)) tab.dockOpen = items[0].id;
	}

	/** The sign-in choice of a conversation whose card is shown above its composer: the first of its own that is open and not folded. */
	openChoice(tab: Tab): Of<"approval"> | undefined {
		if (tab.dockFolded) return undefined;
		return [...tab.approvals.values()].find((a) => isPick(a.req) && !this.later.has(a.req.id) && this.ownAsk(tab, a.req));
	}

	/** A sign-in choice of this conversation's own that the owner folded: dismissed if they send an ordinary message instead. */
	hiddenChoice(tab: Tab): Of<"approval"> | undefined {
		return [...tab.approvals.values()].find((a) => isPick(a.req) && (tab.dockFolded || this.later.has(a.req.id)) && this.ownAsk(tab, a.req));
	}

	/** "Onboarding": the main agent's conversation `setup`. */
	isSetup(tab: Tab): boolean {
		return tab.kind === "chat" && tab.session === SETUP && Boolean(this.agent(tab.agent)?.main);
	}

	/**
	 * What stands above a conversation's composer: the inline dock rail when any approval, secret,
	 * choice, or question is waiting, else pine's own step in "Onboarding".
	 */
	cardAbove(tab: Tab): "dock" | "setup" | undefined {
		if (this.dockItems(tab).length) return "dock";
		return this.isSetup(tab) ? "setup" : undefined;
	}

	/** Go to the conversation a question was asked in: its tab, or the conversation opened, which takes the question over (`rehome`). */
	async goToAsk(req: Approval): Promise<void> {
		const own = this.tabs.find((t) => this.ownAsk(t, req) && t.approvals.has(req.id)) ?? this.tabs.find((t) => this.ownAsk(t, req) && req.root !== undefined);
		if (own) {
			this.activate(own);
			this.ask(req.id);
			return;
		}
		const task = req.root !== undefined ? await this.attempt(() => api.taskRecord(req.root!)) : undefined;
		if (task?.session) await this.openTab(req.agent, task.session);
	}

	/** Fold a sign-in's choice away: folds the dock rail so a typed message can dismiss it. */
	putOff(id: string): void {
		this.later.add(id);
		const tab = this.tabs.find((t) => t.approvals.has(id));
		if (tab) this.foldDock(tab, true);
		else this.touch();
	}

	/**
	 * Answer a sign-in's choice with the choices picked (counted from 1): their labels, joined by ", "
	 * for several. The line the card folds into says them.
	 */
	async answer(req: Approval, picked: number[]): Promise<void> {
		const labels = picked.map((n) => req.choices?.[n - 1]).filter((l): l is string => Boolean(l));
		if (!labels.length) return;
		const text = labels.join(", ");
		const item = this.tabs.map((t) => t.approvals.get(req.id)).find(Boolean);
		if (item) item.answer = text;
		await this.decide(req.id, true, false, { answer: text });
	}

	/** Answer every request of a list the same way. Only those given: one that came while this was on its way is not among them. */
	async decideAll(reqs: Approval[], allow: boolean): Promise<void> {
		await Promise.all(reqs.map((r) => this.decide(r.id, allow, false, undefined, true)));
	}

	// ---- unified Attention notifications & drawer -------------------------------------------------

	openAttention(focus?: string): void {
		this.designFullscreen = false;
		this.attentionOpen = true;
		if (focus !== undefined) {
			this.attentionFocus = focus;
			if (this.attentionFilter !== "all") {
				const target = this.attentionItems().find((it) => it.key === focus);
				if (target && !matchesAttentionFilter(target, this.attentionFilter)) this.attentionFilter = "all";
			}
		}
		this.clearAttentionToasts();
		this.touch();
	}

	/** Whether a tab is currently drawn on screen (front of the active sheet or any visible split pane). */
	private isTabVisible(tab: Tab | undefined): boolean {
		if (!tab) return false;
		if (this.sheets) return this.active === tab;
		return dock.groupsOf(this.dock).some((g) => g.front === tab.item);
	}

	private closeAttentionToast(key: string): void {
		const entry = this.attentionToasts.get(key);
		if (!entry) return;
		this.attentionToasts.delete(key);
		toast.close(entry.toastId);
	}

	private closeAttentionToastsForTab(tab: Tab): void {
		if (tab.kind !== "chat" || !this.attentionToasts.size) return;
		for (const [key, entry] of [...this.attentionToasts]) {
			const matchApproval = key.startsWith("a:") && tab.approvals.has(key.slice(2));
			const matchSession = entry.agent === tab.agent && entry.session === tab.session;
			if (matchApproval || matchSession) this.closeAttentionToast(key);
		}
	}

	private clearAttentionToasts(): void {
		for (const key of [...this.attentionToasts.keys()]) this.closeAttentionToast(key);
	}

	/** Jump to the conversation holding a pending approval (opening its tab if needed), falling back to Attention if it has no conversation. */
	private async reviewAttentionApproval(req: Approval): Promise<void> {
		const existing = this.tabFor(req);
		if (existing) {
			this.activate(existing);
			this.ask(req.id);
			return;
		}
		const prov = this.attentionProvenance(req.agent, req.session, req);
		let session = prov.session;
		if (!session && req.root !== undefined) {
			const task = await this.attempt(() => api.taskRecord(req.root!));
			if (task?.session) session = task.session.replace(/~u$/, "");
		}
		if (session && this.agent(prov.avatarAgent)) {
			await this.openAttentionSource(prov.avatarAgent, session);
			const opened = this.tabFor(req) ?? this.tabs.find((t) => t.kind === "chat" && t.agent === prov.avatarAgent && t.session === session);
			if (opened) {
				if (!opened.approvals.has(req.id) && this.allApprovals.has(req.id)) this.takeAsk(opened, req, false);
				this.ask(req.id);
				return;
			}
		}
		this.openAttention(`a:${req.id}`);
	}

	/** Jump to the conversation holding an open questionnaire (opening its tab if needed) and unfold its question card. */
	private async reviewAttentionQuestion(agent: string, session: string): Promise<void> {
		const plain = session.replace(/~u$/, "");
		const existing = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === plain);
		if (existing) {
			this.activate(existing);
		} else if (this.agent(agent)) {
			await this.openAttentionSource(agent, plain);
		} else {
			this.openAttention();
			return;
		}
		const target = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === plain);
		if (target) {
			target.dockFolded = false;
			target.folded = undefined;
			target.dockOpen = "questions";
			target.touch();
			this.touch();
		}
	}

	/**
	 * Pop a transient stock toast when another (non-visible) session triggers a permission, secret/token
	 * prompt, or sign-in choice. Suppressed when the item's own conversation is already visible on screen
	 * or when the Attention drawer is open.
	 */
	private toastBackgroundApproval(req: Approval, tab?: Tab): void {
		if (this.attentionOpen || this.isTabVisible(tab)) return;
		const key = `a:${req.id}`;
		this.closeAttentionToast(key);
		const prov = this.attentionProvenance(req.agent, req.session, req);
		const agent = cleanText(prov.agent, 40) || "Pine";
		const kind = approvalKind(req);
		const n = formatApprovalNotification(req);
		const title = kind === "token" ? `${agent} · Secret needed` : kind === "choice" ? `${agent} · Choice needed` : n.title;
		const ctx = prov.sessionTitle && prov.sessionTitle !== "main" ? prov.sessionTitle : prov.folderLabel;
		const body = cleanText(ctx ? `${ctx} — ${n.body}` : n.body, 140);
		const type = req.critical ? "error" : kind === "choice" ? "info" : "warning";
		const toastId = toast.add({
			title,
			description: body,
			type,
			timeout: 8000,
			priority: "high",
			actionProps: {
				children: "Review",
				onClick: () => {
					this.closeAttentionToast(key);
					void this.reviewAttentionApproval(req);
				},
			},
			onClose: () => {
				if (this.attentionToasts.get(key)?.toastId === toastId) this.attentionToasts.delete(key);
			},
		});
		this.attentionToasts.set(key, { toastId, agent: prov.avatarAgent, session: prov.session });
	}

	/**
	 * Pop a transient stock toast when another (non-visible) session opens a questionnaire.
	 * Suppressed when the conversation is already visible on screen or when the Attention drawer is open.
	 */
	private toastBackgroundQuestion(agent: string, session: string, task: number, q: { header?: string; question?: string }, tab?: Tab): void {
		if (this.attentionOpen || this.isTabVisible(tab)) return;
		const key = `q:${agent}:${session}:${task}`;
		this.closeAttentionToast(key);
		const prov = this.attentionProvenance(agent, session);
		const n = formatQuestionNotification(agent, q);
		const ctx = prov.sessionTitle && prov.sessionTitle !== "main" ? prov.sessionTitle : prov.folderLabel;
		const body = cleanText(ctx ? `${ctx} — ${n.body}` : n.body, 140);
		const toastId = toast.add({
			title: n.title,
			description: body,
			type: "info",
			timeout: 8000,
			priority: "high",
			actionProps: {
				children: "Review",
				onClick: () => {
					this.closeAttentionToast(key);
					void this.reviewAttentionQuestion(agent, session);
				},
			},
			onClose: () => {
				if (this.attentionToasts.get(key)?.toastId === toastId) this.attentionToasts.delete(key);
			},
		});
		this.attentionToasts.set(key, { toastId, agent: prov.avatarAgent, session: prov.session });
	}

	closeAttention(): void {
		if (!this.attentionOpen) return;
		this.attentionOpen = false;
		this.attentionFocus = undefined;
		this.touch();
	}

	toggleAttention(): void {
		if (this.attentionOpen) this.closeAttention();
		else this.openAttention();
	}

	setAttentionFilter(filter: AttentionFilter): void {
		if (this.attentionFilter === filter) return;
		this.attentionFilter = filter;
		this.touch();
	}

	/**
	 * Resolves full provenance (agent, folder/worktree branch, session title) for
	 * an approval or open question, combining daemon-supplied fields with the store's conversation list.
	 */
	private attentionProvenance(agent: string, session?: string, req?: Approval): AttentionProvenance {
		const avatarAgent = req?.of && this.agent(req.of) ? req.of : agent;
		const plain = session ? session.replace(/~u$/, "") : undefined;
		const tab =
			(req ? this.tabFor(req) : undefined) ??
			(plain ? this.tabs.find((t) => t.kind === "chat" && t.agent === avatarAgent && t.session === plain) : undefined);
		const conv = plain ? this.convOf(avatarAgent, plain) : undefined;
		const folder = req?.folder ?? tab?.worktree?.repo ?? conv?.worktree?.repo ?? tab?.folder ?? conv?.folder;
		const branch = req?.branch ?? tab?.worktree?.branch ?? conv?.worktree?.branch;
		const resolvedSession = plain ?? (tab?.kind === "chat" ? tab.session : undefined);
		let sessionTitle = req?.title ?? (resolvedSession ? this.titleOf(avatarAgent, resolvedSession) : undefined);
		if (!sessionTitle && conv?.name) sessionTitle = conv.name;
		if (!sessionTitle && conv?.topic) sessionTitle = short(oneLine(conv.topic), 48);
		if (sessionTitle === "new conversation" && resolvedSession === "main") sessionTitle = "main";
		return {
			agent,
			avatarAgent,
			folder,
			folderLabel: folderLabelOf(folder),
			branch,
			session: resolvedSession,
			sessionTitle: sessionTitle || resolvedSession,
		};
	}

	/**
	 * Every waiting item across all agents and conversations: plain permissions, token/secret prompts,
	 * sign-in choices, and open agent questionnaires (grouped per turn), ordered oldest-first so the
	 * drawer stays stable while triaging.
	 */
	attentionItems(): AttentionItem[] {
		const out: AttentionItem[] = [];
		for (const { req, at } of this.allApprovals.values()) {
			const kind = approvalKind(req);
			const prov = this.attentionProvenance(req.agent, req.session, req);
			out.push({
				...prov,
				key: `a:${req.id}`,
				kind,
				bulkable: kind === "perm",
				guarded: Boolean(req.critical || req.tainted),
				created: at,
				req,
			});
		}
		// Group open questions by (agent, session, task) in original `at` call order.
		const turns = new Map<string, { agent: string; session: string; task: number; created: number; questions: KeptQuestion[] }>();
		for (const q of this.allQuestions.values()) {
			const k = `q:${q.agent}:${q.session}:${q.task}`;
			let t = turns.get(k);
			if (!t) {
				t = { agent: q.agent, session: q.session, task: q.task, created: q.created, questions: [] };
				turns.set(k, t);
			}
			t.questions.push(q);
			if (q.created < t.created) t.created = q.created;
		}
		for (const [key, turn] of turns) {
			turn.questions.sort((a, b) => a.at - b.at);
			const prov = this.attentionProvenance(turn.agent, turn.session);
			out.push({
				...prov,
				key,
				kind: "question",
				bulkable: false,
				guarded: false,
				created: turn.created,
				turn: { agent: turn.agent, session: turn.session, task: turn.task, questions: turn.questions },
			});
		}
		out.sort((a, b) => a.created - b.created || a.key.localeCompare(b.key));
		return out;
	}

	attentionCount(): number {
		const turns = new Set<string>();
		for (const q of this.allQuestions.values()) turns.add(`${q.agent}:${q.session}:${q.task}`);
		return this.allApprovals.size + turns.size;
	}

	/**
	 * Bulk-decides a group or selection of plain yes/no approvals. Requests requiring secret inputs or
	 * sign-in choices are ignored so they can never be accidentally bulk-allowed.
	 */
	async decideMany(ids: string[], allow: boolean): Promise<void> {
		const targets = ids
			.map((id) => this.allApprovals.get(id)?.req)
			.filter((r): r is Approval => Boolean(r && isYesNoApproval(r)));
		if (!targets.length) return;
		await this.decideAll(targets, allow);
	}

	/** Answers an open questionnaire turn from the Attention drawer or toast, whether its tab is open or not. */
	async answerAttentionQuestion(turn: { agent: string; session: string; task: number; questions: KeptQuestion[] }, text: string): Promise<void> {
		const answer = text.trim();
		if (!answer) return;
		const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === turn.agent && t.session === turn.session);
		if (tab) {
			await this.answerQuestions(tab, answer);
			return;
		}
		// Closed/background conversation: settle single question via /questions/:id/answer, or multi-question turn via prompt.
		if (turn.questions.length === 1) {
			const res = await this.attempt(() => api.answerQuestion(turn.questions[0].id, answer));
			if (!res) return;
		} else {
			const res = await this.attempt(() => api.prompt(turn.agent, answer, turn.session, undefined, "steer", undefined, undefined, !this.remote));
			if (!res) return;
		}
		for (const q of turn.questions) this.allQuestions.delete(q.id);
		this.closeAttentionToast(`q:${turn.agent}:${turn.session}:${turn.task}`);
		this.touch();
		this.badge();
	}

	/** Cancels open questions (no answer, without waking the agent). */
	async dismissAttentionQuestion(turn: { agent: string; session: string; task: number; questions: KeptQuestion[] }): Promise<void> {
		await Promise.all(turn.questions.map((q) => this.attempt(() => api.cancelQuestion(q.id))));
		for (const q of turn.questions) this.allQuestions.delete(q.id);
		this.closeAttentionToast(`q:${turn.agent}:${turn.session}:${turn.task}`);
		this.touch();
		this.badge();
	}

	/** Jumps straight to the source conversation of an Attention item. */
	async openAttentionSource(agent: string, session?: string): Promise<void> {
		if (!this.agent(agent)) return;
		await this.openTab(agent, session || "main");
	}

	/** Bring a waiting approval or choice into view inside its tab's inline composer rail. */
	ask(id: string): void {
		const tab = this.tabs.find((t) => t.approvals.has(id));
		if (!tab) return;
		this.later.delete(id);
		tab.dockFolded = false;
		tab.folded = undefined;
		tab.dockOpen = id;
		tab.touch();
		this.touch();
	}

	/** Forget the questions the daemon no longer has open (and optionally pick up new ones on reconnect). */
	private async dropAnswered(includeNew = false): Promise<void> {
		const epoch = this.loadEpoch;
		const pending = await api.approvals().catch(() => undefined);
		if (!pending || epoch !== this.loadEpoch) return;
		const open = new Set(pending.map((p) => p.id));
		for (const tab of this.tabs) {
			let changed = false;
			for (const [id, item] of tab.approvals) {
				if (open.has(id)) continue;
				item.state = "gone";
				item.v++;
				tab.approvals.delete(id);
				this.later.delete(id);
				if (tab.dockOpen === id) tab.dockOpen = undefined;
				changed = true;
			}
			if (changed) {
				this.reconcileDock(tab);
				tab.touch();
			}
		}
		for (const id of [...this.allApprovals.keys()]) {
			if (!open.has(id)) {
				this.allApprovals.delete(id);
				this.closeAttentionToast(`a:${id}`);
			}
		}
		if (includeNew) await this.pending(pending);
		else await this.refreshOpenQuestions();
		this.touch();
		this.badge();
	}

	// ---- commands: what a menu, a key or the palette asks for --------------------------------------

	/** Shows or hides the side bar as a column: the owner's choice, kept for the next start. */
	showSidebar(open: boolean): void {
		if (open === this.sidebar) return;
		this.sidebar = open;
		if (typeof bridge.windowLayout !== "function") localStorage.setItem("pine.sidebar", open ? "shown" : "hidden");
		this.reportLayout();
		this.touch();
	}

	/**
	 * Current 4-step Gray-code layout state for the sidebar & favorites rail:
	 * 0 = neither (content only)
	 * 1 = sidebar only
	 * 2 = sidebar + favorites rail
	 * 3 = favorites rail only
	 */
	sidebarCycleState(mobileOpen?: boolean): 0 | 1 | 2 | 3 {
		const side = mobileOpen !== undefined ? mobileOpen : this.sidebar;
		if (!side && !this.favoritesRail) return 0;
		if (side && !this.favoritesRail) return 1;
		if (side && this.favoritesRail) return 2;
		return 3;
	}

	/** Cycles through all four layouts: none → sidebar → sidebar + rail → rail only → none. */
	cycleSidebar(): void {
		const cur = this.sidebarCycleState();
		if (cur === 0) this.setSidebarLayoutState(true, false);
		else if (cur === 1) this.setSidebarLayoutState(true, true);
		else if (cur === 2) this.setSidebarLayoutState(false, true);
		else this.setSidebarLayoutState(false, false);
	}

	/** Jumps directly to any of the four `(sidebar, favoritesRail)` layout states. */
	setSidebarLayoutState(sidebar: boolean, favoritesRail: boolean): void {
		if (this.sidebar === sidebar && this.favoritesRail === favoritesRail) return;
		this.sidebar = sidebar;
		this.favoritesRail = favoritesRail;
		if (typeof bridge.windowLayout !== "function") {
			localStorage.setItem("pine.sidebar", sidebar ? "shown" : "hidden");
			localStorage.setItem("pine.favoritesRail", favoritesRail ? "shown" : "hidden");
		}
		this.reportLayout();
		this.touch();
	}

	/** Shows or hides the favorites icon rail without changing `sidebar`. */
	setFavoritesRail(open: boolean): void {
		if (this.favoritesRail === open) return;
		this.favoritesRail = open;
		if (typeof bridge.windowLayout !== "function") localStorage.setItem("pine.favoritesRail", open ? "shown" : "hidden");
		this.reportLayout();
		this.touch();
	}

	/** Filters the Agents lens to conversations belonging to one folder/repo (or clears the filter). */
	setFolderFilter(folder?: string): void {
		const next = folder?.trim() || undefined;
		if (next === this.folderFilter) return;
		this.activeViewOverride = undefined;
		this.folderFilter = next;
		this.selected = new Set();
		this.touch();
	}

	/** Two-letter monogram code derived from a folder's sidebar name for a favorites rail tile. */
	defaultFolderCode(folder: string): string {
		const name = this.projectName(folder).trim();
		const words = name.split(/[\s._-]+/).filter(Boolean);
		if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
		const letters = name.replace(/[^a-z0-9]/gi, "");
		return (letters.slice(0, 2) || name.slice(0, 2) || "FD").toUpperCase();
	}

	/** Primary agent used by default shortcuts (Quick Ask, first-run favorites rail). */
	mainAgent(): AgentInfo | undefined {
		return this.agents.find((a) => a.main) ?? this.agent("main") ?? this.agents[0];
	}

	/** Opens or closes the Quick Ask popup (`⌘J`). */
	openQuickAsk(open = true): void {
		if (this.quickAsk === open) return;
		if (open && this.palette) this.palette = false;
		this.quickAsk = open;
		this.touch();
	}

	/** Toggles the Quick Ask popup (`⌘J`). */
	toggleQuickAsk(): void {
		this.openQuickAsk(!this.quickAsk);
	}

	/** Creates a fresh conversation for the main agent (with no inherited folder) and sends `raw`. */
	async submitQuickAsk(raw: string): Promise<boolean> {
		const text = raw.trim();
		if (!text) return false;
		if (this.service.status !== "ready") {
			this.revealReconnecting();
			return false;
		}
		if (!this.agents.length) this.agents = await this.askAgents().catch(() => this.agents);
		const main = this.mainAgent();
		if (!main) {
			this.flash("No agent is available yet.", "bad");
			return false;
		}
		this.quickAsk = false;
		// Switch the sidebar to main with no filters (same as picking the main agent tile, even if unpinned)
		// so the new conversation is immediately visible instead of hidden behind an unrelated folder or filter.
		this.activeViewOverride = undefined;
		this.lens = "all";
		this.scope = [main.id];
		this.folderFilter = undefined;
		this.searchOpen = false;
		this.searchQuery = "";
		this.selected = new Set();
		this.patchLens("all", { filters: [] }, [main.id], undefined);
		const tab = await this.openDraft({ agent: main.id, folder: "", reuse: false });
		if (!tab) return false;
		await this.submit(tab, text, "steer", true);
		return true;
	}

	/** Favorites displayed in the icon rail: owner's persisted list, or Quick ask + main agent on first run until customized. */
	resolvedFavorites(): SidebarFavorite[] {
		if (this.favorites !== undefined) return this.favorites;
		const main = this.agents.find((a) => a.main) ?? this.agents[0];
		return [
			{ id: "ask:main", kind: "ask", label: "Quick ask", icon: "message" },
			...(main ? [{ id: `agent:${main.id}`, kind: "agent", agent: main.id } as const] : []),
		];
	}

	/** Materializes the default list on first edit so pinning or unpinning persists cleanly. */
	private ensureCustomFavorites(): SidebarFavorite[] {
		if (this.favorites === undefined) this.favorites = this.resolvedFavorites().map((f) => ({ ...f }));
		return this.favorites;
	}

	/** Persists a mutation to `this.favorites` across window layout, localStorage, and `/ui/sidebar`. */
	private saveFavorites(): void {
		this.keepSidebar(true, true);
		this.touch();
	}

	/** Pins a new quick ask, agent, folder, saved view, page tab, or divider to the favorites rail (deduplicating single-target shortcuts). */
	pinFavorite(
		input: SidebarFavorite extends infer F ? (F extends SidebarFavorite ? Omit<F, "id"> : never) : never,
		afterId?: string,
	): SidebarFavorite {
		const list = this.ensureCustomFavorites();
		if (input.kind === "ask") {
			const existing = list.find((f) => f.kind === "ask");
			if (existing) return existing;
		} else if (input.kind === "agent") {
			const existing = list.find((f) => f.kind === "agent" && f.agent === input.agent);
			if (existing) return existing;
		} else if (input.kind === "folder") {
			const existing = list.find((f) => f.kind === "folder" && f.folder === input.folder);
			if (existing) return existing;
		} else if (input.kind === "tab") {
			const existing = list.find((f) => f.kind === "tab" && f.tab === input.tab);
			if (existing) return existing;
		}
		const id = `${input.kind}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
		const item = { ...input, id } as SidebarFavorite;
		const next = [...list];
		const afterIdx = afterId ? next.findIndex((f) => f.id === afterId) : -1;
		if (afterIdx >= 0) next.splice(afterIdx + 1, 0, item);
		else next.push(item);
		this.favorites = next.slice(0, 60);
		this.saveFavorites();
		return item;
	}

	/** Updates an existing favorite shortcut in place (label, icon, code, color, or view snapshot). */
	updateFavorite(id: string, patch: Partial<SidebarFavorite>): void {
		const list = this.ensureCustomFavorites();
		let changed = false;
		this.favorites = list.map((f) => {
			if (f.id !== id) return f;
			changed = true;
			return { ...f, ...patch, id: f.id, kind: f.kind } as SidebarFavorite;
		});
		if (changed) this.saveFavorites();
	}

	/** Removes a favorite shortcut from the rail. */
	removeFavorite(id: string): void {
		const list = this.ensureCustomFavorites();
		const next = list.filter((f) => f.id !== id);
		if (next.length === list.length) return;
		this.favorites = next;
		this.saveFavorites();
	}

	/** Moves a favorite shortcut to a new position in the rail relative to `toId` (`"before"` or `"after"`). */
	reorderFavorites(fromId: string, toId: string, edge?: "before" | "after"): void {
		if (fromId === toId) return;
		const list = [...this.ensureCustomFavorites()];
		const from = list.findIndex((f) => f.id === fromId);
		const target = list.findIndex((f) => f.id === toId);
		if (from < 0 || target < 0) return;
		let dest = edge === "after" ? target + 1 : target;
		if (from < dest) dest -= 1;
		if (dest === from) return;
		const [moved] = list.splice(from, 1);
		list.splice(dest, 0, moved);
		this.favorites = list;
		this.saveFavorites();
	}

	/** Moves a favorite up (-1) or down (+1) one slot. */
	moveFavorite(id: string, delta: -1 | 1): void {
		const list = [...this.ensureCustomFavorites()];
		const idx = list.findIndex((f) => f.id === id);
		const next = idx + delta;
		if (idx < 0 || next < 0 || next >= list.length) return;
		const [moved] = list.splice(idx, 1);
		list.splice(next, 0, moved);
		this.favorites = list;
		this.saveFavorites();
	}

	/** Snapshot of the current sidebar view (lens, scope, folder filter, group-by, sort, filters) for one-click saving in the `+` popover. */
	currentViewSnapshot(): { lens: Lens; scope: string[]; folder?: string; group?: GroupBy[]; sort?: string; filters: Filter[]; summary: string; defaultLabel: string } {
		const lens = this.lens;
		const scope = [...this.scope];
		const folder = this.folderFilter;
		const view = this.lensView(lens);
		const group = [...this.groupBys(lens)];
		const nonDefaultGroup = !sameGroupBy(group, [defaultGroupBy(lens, scope)]);
		const sort = lens === "all" && !sameSort(this.sort(), DEFAULT_SORT) ? formatSort(this.sort()) : undefined;
		const filters = [...view.filters];
		const parts: string[] = [];
		if (lens !== "all") parts.push(lens === "work" ? "Work" : "Automations");
		if (scope.length === 1) parts.push(scope[0]);
		else if (scope.length > 1) parts.push(`${scope.length} agents`);
		if (folder) parts.push(this.projectName(folder));
		if (nonDefaultGroup) parts.push(`By ${group.join(" / ")}`);
		if (filters.length) parts.push(filters.join(" + "));
		const summary = parts.length ? parts.join(" · ") : "All conversations";
		const defaultLabel = folder
			? this.projectName(folder)
			: filters.length
				? filters.map((f) => f[0].toUpperCase() + f.slice(1)).join(" & ")
				: scope.length === 1
					? `${scope[0]} view`
					: lens === "work"
						? "Work"
						: lens === "automations"
							? "Automations"
							: "Saved view";
		return { lens, scope, ...(folder ? { folder } : {}), ...(group.length ? { group } : {}), ...(sort ? { sort } : {}), filters, summary, defaultLabel };
	}

	/** Which favorite tile currently matches the active sidebar state, if any. */
	activeFavoriteId(): string | undefined {
		const list = this.resolvedFavorites();
		const curView = this.lensView(this.lens);
		const curFilters = [...curView.filters].sort().join(",");
		const curScope = [...this.scope].sort().join(",");
		const curGroup = this.groupBys(this.lens).join(",");
		const curSort = formatSort(this.sort());
		const override = this.matchesOverride(this.lens, this.scope, this.folderFilter) ? this.activeViewOverride : undefined;

		const matchesSavedView = (f: Extract<SidebarFavorite, { kind: "view" }>): boolean => {
			if (f.lens !== this.lens) return false;
			if ((f.folder ?? undefined) !== this.folderFilter) return false;
			const fScope = [...(f.scope ?? [])].sort().join(",");
			if (fScope !== curScope) return false;
			const fFilters = [...(f.filters ?? [])].sort().join(",");
			if (fFilters !== curFilters) return false;
			if (f.group?.length) {
				const fGroup = groupBysOf(f.lens, f.scope ?? [], f.group as GroupBy[]).join(",");
				if (fGroup !== curGroup) return false;
			}
			if (f.sort && f.lens === "all") {
				const parsed = parseSort(f.sort);
				if (parsed && formatSort(parsed) !== curSort) return false;
			}
			return true;
		};

		if (override) {
			const own = list.find((f): f is Extract<SidebarFavorite, { kind: "view" }> => f.kind === "view" && f.id === override.favId);
			if (own && matchesSavedView(own)) return own.id;
			for (const f of list) if (f.kind === "view" && matchesSavedView(f)) return f.id;
			return undefined;
		}

		if (this.lens === "all" && this.folderFilter && this.scope.length === 0) {
			const hit = list.find((f) => f.kind === "folder" && f.folder === this.folderFilter);
			if (hit) return hit.id;
		}
		if (this.lens === "all" && !this.folderFilter && this.scope.length === 1) {
			const hit = list.find((f) => f.kind === "agent" && f.agent === this.scope[0]);
			if (hit) return hit.id;
		}
		if (this.lens !== "all") {
			for (const f of list) if (f.kind === "view" && matchesSavedView(f)) return f.id;
		}
		return undefined;
	}

	/**
	 * Brings the most recent visible conversation in the current sidebar view to the front (as a preview tab)
	 * after switching scope or activating a favorites rail tile, unless the active tab is already captured by
	 * that view (same scope, folder, and active view filters).
	 */
	private autoSelectRecentInView(): void {
		if (this.waitingForDaemon || this.lens !== "all") return;
		const filters = this.lensView("all").filters;
		const standing = this.entryStandings();
		const hasDraft = this.entryDrafts();
		const q = this.searchQuery.trim().toLowerCase();
		const matches = this.conversationMatcher(q);
		const candidates = this.scopedEntries().filter((e) => {
			if (this.isArchived(e.agent, e.c.session)) return false;
			if (!this.showEphemeral && isEphemeral(e.c)) return false;
			if (!q && this.isHiddenByRule(e.agent, e.c)) return false;
			if (filters.length && !passes(filters, e.c.pinned, standing(e), hasDraft(e))) return false;
			return matches(e.agent, e.c);
		});

		const active = this.active;
		if (active?.kind === "live-share" && !this.scope.length && !this.folderFilter && !filters.length && !q) return;
		if (active && (active.kind === "chat" || active.kind === "peer-chat")) {
			if (inScope(this.scope, active.agent)) {
				const conv = this.convOf(active.agent, active.session);
				const activeDir = active.worktree?.repo ?? active.folder ?? conv?.worktree?.repo ?? conv?.folder;
				const folderMatch = !this.folderFilter || activeDir === this.folderFilter;
				if (folderMatch) {
					if (!filters.length && !q) return;
					if (candidates.some((e) => e.agent === active.agent && e.c.session === active.session)) return;
				}
			}
		}

		if (!candidates.length) return;
		const recency = (e: Entry) => Math.max(e.c.last, this.busySince.get(`${e.agent}:${e.c.session}`) ?? 0);
		let best = candidates[0];
		let bestTime = recency(best);
		for (let i = 1; i < candidates.length; i++) {
			const e = candidates[i];
			const t = recency(e);
			if (t > bestTime || (t === bestTime && e.c.tasks > best.c.tasks)) {
				best = e;
				bestTime = t;
			}
		}
		void this.openFromSidebar(best.agent, best.c.session, true);
	}

	/** Activates a favorites rail tile (opens Quick Ask or page tabs directly; opens the sidebar for filter tiles if clicked from rail-only mode; toggles back to All when already active with sidebar open). */
	activateFavorite(fav: SidebarFavorite, opts?: { closed?: boolean }): void {
		if (fav.kind === "divider") return;
		if (fav.kind === "ask") {
			this.openQuickAsk(true);
			return;
		}
		if (fav.kind === "tab") {
			switch (fav.tab) {
				case "view":
					if (!this.hasView) {
						this.flash(this.viewsHere ? "No view is set. Put one into the views folder in pine's home, or choose one in Settings." : "Views are only available in the Pine app on your computer.", "muted", 6000);
						return;
					}
					this.openView();
					return;
				case "events":
					void this.openEvents();
					return;
				case "files":
					this.openFiles();
					return;
				case "settings":
					this.openSettings();
					return;
				case "manual":
					this.openManual();
					return;
			}
		}
		const wasClosed = opts?.closed ?? !this.sidebar;
		if (wasClosed && !this.sidebar) {
			this.sidebar = true;
			if (typeof bridge.windowLayout !== "function") localStorage.setItem("pine.sidebar", "shown");
		}
		const already = !wasClosed && this.activeFavoriteId() === fav.id;
		if (already) {
			this.activeViewOverride = undefined;
			this.lens = "all";
			this.scope = [];
			this.folderFilter = undefined;
			this.selected = new Set();
			this.keepSideView();
			this.touch();
			this.autoSelectRecentInView();
			return;
		}
		if (fav.kind === "agent") {
			this.activeViewOverride = undefined;
			this.lens = "all";
			this.folderFilter = undefined;
			this.scope = [fav.agent];
			this.selected = new Set();
			this.keepSideView();
			this.touch();
			this.autoSelectRecentInView();
			return;
		}
		if (fav.kind === "folder") {
			this.activeViewOverride = undefined;
			this.lens = "all";
			this.scope = [];
			this.folderFilter = fav.folder;
			this.selected = new Set();
			this.keepSideView();
			this.touch();
			this.autoSelectRecentInView();
			return;
		}
		this.lens = fav.lens;
		this.scope = [...(fav.scope ?? [])];
		this.folderFilter = fav.folder;
		const validGroup = fav.group?.length ? normalizeGroupBy(fav.lens, fav.group as GroupBy[]) : undefined;
		const validSort = fav.lens === "all" ? parseSort(fav.sort) : undefined;
		const validFilters = (fav.filters ?? []).filter((f): f is Filter => (FILTERS[fav.lens] as readonly string[]).includes(f));
		const base = this.lensViews[viewKey(fav.lens, this.scope, fav.folder)] ?? { filters: [] };
		const def = [defaultGroupBy(fav.lens, this.scope)];
		const nextGroup = validGroup?.length && !sameGroupBy(validGroup, def) ? validGroup : undefined;
		const nextSort = validSort && !sameSort(validSort, DEFAULT_SORT) ? validSort : undefined;
		const overrideView: LensView = {
			...(nextGroup ? { group: nextGroup } : base.group && !fav.group?.length ? { group: base.group } : {}),
			...(nextSort ? { sort: nextSort } : base.sort && !fav.sort ? { sort: base.sort } : {}),
			filters: validFilters,
		};
		this.activeViewOverride = { favId: fav.id, lens: fav.lens, scope: [...this.scope], folder: fav.folder, view: overrideView };
		this.selected = new Set();
		this.keepSidebar(true, false);
		this.touch();
		this.autoSelectRecentInView();
	}

	/** Full per-state status counts (`waits`, `failed`, `unread`, `working`, `queued`) for a favorites rail tile. */
	favoriteBadge(fav: SidebarFavorite): TileStatus {
		if (fav.kind === "ask" || fav.kind === "tab" || fav.kind === "divider") return { ...EMPTY_TILE_STATUS };
		const m = this.sideState();
		if (fav.kind === "agent") return this.agentTileStatus(fav.agent, undefined, m);
		const { bySession, draftSessions } = this.standingMaps(m);
		const out: TileStatus = { ...EMPTY_TILE_STATUS };
		if (fav.kind === "folder") {
			for (const e of this.allEntries()) {
				const dir = e.c.worktree?.repo ?? e.c.folder;
				if (dir !== fav.folder) continue;
				const key = conversationKey(e.agent, e.c.session);
				const st = bySession.get(key);
				if (st && st !== "draft") out[st]++;
				if (draftSessions.has(key)) out.draft++;
			}
			return out;
		}
		if (fav.lens === "all") {
			const scope = fav.scope ?? [];
			const filters = (fav.filters ?? []) as Filter[];
			for (const e of this.allEntries()) {
				if (!inScope(scope, e.agent)) continue;
				if (fav.folder && (e.c.worktree?.repo ?? e.c.folder) !== fav.folder) continue;
				const key = conversationKey(e.agent, e.c.session);
				const st = bySession.get(key);
				const drafted = draftSessions.has(key);
				if (filters.length && !passes(filters, e.c.pinned, st, drafted)) continue;
				if (st && st !== "draft") out[st]++;
				if (drafted) out.draft++;
			}
			return out;
		}
		if (fav.lens === "work") {
			const counts = this.filterCounts("work");
			return { ...EMPTY_TILE_STATUS, waits: counts.needs ?? 0, working: counts.active ?? 0 };
		}
		const counts = this.filterCounts("automations");
		return { ...EMPTY_TILE_STATUS, failed: counts.errors ?? 0 };
	}

	/** Whether a pane can be drawn at all: code needs a conversation, view needs a view. */
	private available(which: Beside): boolean {
		return which === "code" ? Boolean(this.codeTab) : this.hasView;
	}

	/** Whether a pane is open: `view` is a normal tab; `code` is in the dock or narrow sheet. */
	isOpen(which: Beside): boolean {
		if (!this.available(which)) return false;
		if (which === "view") return this.tabs.some((t) => t.kind === "view");
		return this.sheets ? this.sheet === which : this.hasPane(which);
	}

	/** Whether a pane is open and drawn: in front of its group (the sheet in a narrow window). */
	shown(which: Beside): boolean {
		if (!this.isOpen(which)) return false;
		if (which === "view") {
			if (this.sheets) return this.active?.kind === "view";
			return dock.groupsOf(this.dock).some((g) => this.tabOf(g.front)?.kind === "view");
		}
		return this.sheets || dock.groupHolding(this.dock, PANE[which])?.front === PANE[which];
	}

	/** Open but not drawn: another tab of its group is in front of it. */
	behind(which: Beside): boolean {
		return this.isOpen(which) && !this.shown(which);
	}

	/** Opens a pane: `view` opens as a first-class tab (like Settings/Manual); `code` splits at the right. */
	open(which: Beside): void {
		if (which === "view") return this.openView();
		const wasShown = this.shown(which);
		if (this.sheets) {
			this.sheet = which;
			if (which === "code" && !wasShown) {
				if (this.isCodeTabVisible("running")) void this.pollPrograms();
				if (this.isCodeTabVisible("design") && this.codeTab?.kind === "chat" && !this.codeTab.design.open) void this.updateDesign(this.codeTab, { open: true });
			}
			return this.touch();
		}
		const item = PANE[which];
		this.dock = this.hasPane(which) ? dock.setFront(this.dock, item) : dock.splitWindow(this.dock, "right", item, CODE_SHARE);
		if (which === "code" && !wasShown) {
			if (this.isCodeTabVisible("running")) void this.pollPrograms();
			if (this.isCodeTabVisible("design") && this.codeTab?.kind === "chat" && !this.codeTab.design.open) void this.updateDesign(this.codeTab, { open: true });
		}
		this.saveTabs();
		this.touch();
	}

	close(which: Beside): void {
		if (which === "view") {
			const tab = this.tabs.find((t) => t.kind === "view");
			if (tab) this.closeTab(tab);
			return;
		}
		if (which === "code") this.designFullscreen = false;
		if (which === "code" && this.codeTab) {
			this.pendingCodeViews.delete(this.codeTab.key);
			if (this.codeTab.kind === "chat" && this.codeTab.design.open) void this.updateDesign(this.codeTab, { open: false });
		}
		if (this.sheets) {
			if (this.sheet === which) this.sheet = undefined;
			return this.touch();
		}
		this.dock = dock.remove(this.dock, PANE[which]);
		this.saveTabs();
		this.touch();
	}

	/** What the icon of each does: a closed one opens, one that is behind comes to the front, the one in front closes. */
	toggle(which: Beside): void {
		if (this.shown(which)) this.close(which);
		else this.open(which);
		this.touch();
	}

	async addBookmark(tab: Tab, mark: NewBookmark): Promise<void> {
		this.keepTab(tab);
		const made = await this.attempt(() => api.addBookmark(tab.agent, tab.session, mark));
		if (!made) return;
		if (!tab.bookmarks.some((b) => b.id === made.id)) tab.bookmarks = [...tab.bookmarks, made];
		tab.touch();
	}

	async removeBookmark(tab: Tab, id: string): Promise<void> {
		this.keepTab(tab);
		if (!(await this.attempt(() => api.removeBookmark(tab.agent, tab.session, id)))) return;
		tab.bookmarks = tab.bookmarks.filter((b) => b.id !== id);
		tab.touch();
	}

	pendingBookmark?: { key: string; bookmark: Bookmark };

	showBookmark(key: string, bookmark: Bookmark): void {
		const tab = this.tabs.find((t) => t.kind === "chat" && t.key === key);
		this.pendingBookmark = { key, bookmark };
		if (tab && tab !== this.active) this.activate(tab);
		this.ask_("show-bookmark");
	}

	pendingQuote?: { key: string; source: QuoteSource };

	showQuote(key: string, source: QuoteSource): void {
		const tab = this.tabs.find((t) => t.kind === "chat" && t.key === key);
		this.pendingQuote = { key, source };
		if (tab && tab !== this.active) this.activate(tab);
		this.ask_("show-quote");
	}

	/** Ask the parts of the page for something only they can do. */
	ask_(name: string): void {
		this.lastSignal = name;
		this.signal.touch();
	}

	/**
	 * A code block of an answer, run by the owner's click: typed into the terminal of the conversation
	 * the answer is in, as it was shown (runnable.ts), and the terminal shown.
	 */
	runInTerminal(agent: string, session: string, code: string): void {
		// The terminal is a shell of this computer: a conversation of another machine's pine works there, not here.
		if (this.remote) return this.flash(`The terminal is a shell on this computer, but this conversation works on ${this.remote}.`, "warn", 8000);
		const ok = runnable(code);
		if (!ok.ok) return this.flash(ok.why, "warn", 8000);
		const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session) ?? (this.active?.kind === "chat" ? this.active : undefined);
		if (!tab) return this.flash("The conversation for this answer is not open in a tab. Open it to run the code.", "warn");
		tab.runs.push(ok.text);
		tab.touch();
		if (this.active !== tab) this.activate(tab);
		this.setCodeView("terminal");
		this.open("code");
		this.touch();
	}

	async command(name: string): Promise<void> {
		const tab = this.active;
		const chat = tab?.kind === "chat" ? tab : undefined;
		// A folder opened with the app from the Finder is this computer's.
		if (name.startsWith("folder:")) return this.remote ? this.flash(`That folder is on this computer, but the app uses the pine on ${this.remote}. Use this ${computerWord(this.platform)}'s pine to open it.`, "warn", 7000) : this.openFolder(name.slice(7));
		if (name.startsWith("conversation:")) {
			const ref = parseReferenceUrl(`pine://conversation/${name.slice("conversation:".length)}`);
			if (ref) return this.openConversationLink(ref);
			return;
		}
		if (name.startsWith("live-share:")) {
			const link = name.slice("live-share:".length);
			if (parseLiveShareLink(link)) void this.redeemLiveShare(link);
			return;
		}
		if (name.startsWith("approval:")) {
			const id = name.slice(9);
			const owner = this.tabs.find((t) => t.approvals.has(id));
			if (owner) {
				this.activate(owner);
				this.ask(id);
			} else {
				this.openAttention(`a:${id}`);
			}
			return;
		}
		if (name.startsWith("attention:")) {
			this.openAttention(name.slice(10));
			return;
		}
		if (name.startsWith("focus:")) {
			const target = this.tabs.find((t) => t.key === name.slice(6));
			if (target) {
				this.activate(target);
				if (target.dockFolded && this.dockItems(target).length) this.foldDock(target, false);
				return;
			}
			// A conversation without a tab: a schedule woke it.
			const [agent, ...session] = name.slice(6).split(":");
			if (session.length && this.agent(agent)) await this.openTab(agent, session.join(":"));
			return;
		}
		if (name.startsWith("tab-")) return this.activate(this.siblings(this.active)[Number(name.slice(4)) - 1]);
		if (name.startsWith("code-")) {
			this.setCodeView(name.slice(5) as CodeView);
			this.open("code");
			return this.touch();
		}
		if (name.startsWith("settings:")) return this.openSettings(name.slice(9));
		switch (name) {
			case "settings":
				// The same key opens the settings and puts them away again.
				return tab?.kind === "settings" ? this.closeTab(tab) : this.openSettings();
			case "palette":
				this.palette = !this.palette;
				if (this.palette) {
					this.quickAsk = false;
					void this.refreshSaid();
				}
				return this.touch();
			case "quick-ask":
				this.toggleQuickAsk();
				return;
			case "sidebar":
				// The stock side bar carries it out (`TitleBar` in App.tsx): in a narrow window it slides the list
				// over the page for a moment and leaves the owner's choice as it is, in a wide one it calls `showSidebar`.
				return this.ask_("sidebar");
			case "code":
				return this.toggle("code");
			case "design":
				// Design is a tab of the side panel: the key shows it there, and puts the panel away when it is in front.
				if (this.shown("code") && this.codeView === "design") return this.toggle("code");
				this.setCodeView("design");
				this.open("code");
				return this.touch();
			case "browser":
				// The browser is a part of the side panel: the key shows it there, and puts the panel away when it is in front.
				if (this.shown("code") && this.codeView === "browser") return this.toggle("code");
				this.setCodeView("browser");
				this.open("code");
				return this.touch();
			case "view":
				if (!this.hasView) return this.flash(this.viewsHere ? "No view is set. Put one into the views folder in pine's home, or choose one in Settings." : "Views are only available in the Pine app on your computer.", "muted", 6000);
				return this.toggle("view");
			case "events":
				return this.openEvents();
			case "attention":
				return this.toggleAttention();
			case "manual":
				return this.openManual();
			case "files":
				return this.openFiles();
			case "updates":
				return this.lookForUpdate(true);
			case "add-device":
				return this.addDevice();
			case "pairing-shown":
				return this.showPairing();
			case "new":
				return this.newConversation();
			case "agent": {
				if (this.loadingWorkspace) return;
				this.agents = await this.askAgents().catch(() => this.agents);
				const id = await this.pick({ title: "New conversation with", items: this.agents.map((x) => ({ value: x.id, label: x.id, about: x.description || x.model })), current: chat?.agent });
				if (id) await this.openDraft({ agent: id });
				return;
			}
			case "new-worktree":
				if (this.loadingWorkspace) return;
				return this.newInWorktree();
			case "open-folder": {
				if (this.loadingWorkspace) return;
				const dir = await this.chooseFolder("Open a folder for a conversation");
				if (dir) await this.openDraft({ folder: dir });
				return;
			}
			case "close":
				return tab ? this.closeTab(tab) : void bridge.closeWindow?.();
			case "back":
				return this.goBack();
			case "forward":
				return this.goForward();
			case "next-tab":
				return this.cycle(1);
			case "prev-tab":
				return this.cycle(-1);
			case "save":
			case "attach":
			case "find":
			case "help":
			case "voice":
			case "focus-input":
				return this.ask_(name);
			case "assist":
				return this.handleAssist();
		}
		if (!chat) return name === "stop" && tab?.kind === "task" ? this.stop(tab) : undefined;
		switch (name) {
			case "stash":
				return void chat.stash();
			case "stop":
				return this.stop(chat);
			case "undo":
				return this.undo(chat, false);
			case "branch":
				return this.branch(chat.agent, chat.session);
			case "branch-worktree":
				return this.branch(chat.agent, chat.session, undefined, true);
			case "worktree":
				return this.worktreeMenu(chat);
			case "redo":
				return this.undo(chat, true);
			case "compact":
				return void (await this.attempt(() => api.compact(chat.agent, chat.session)));
			case "reset":
				return this.reset(chat);
			case "model":
				return this.pickModel(chat);
			case "reasoning":
				return this.pickReasoning(chat);
			case "mode":
				return this.pickMode(chat);
			case "goal":
				return this.askGoal(chat);
			case "folder":
				return this.pickFolder(chat);
			case "pin":
				return this.pin(chat, !this.pins.has(chat.key));
			case "rename":
				return this.askRename(chat);
			case "copy":
				return this.copyAnswer(chat);
			case "export":
				return this.exportConversation(chat, false);
			case "export-full":
				return this.exportConversation(chat, true);
			case "clear":
				chat.items = [];
				return chat.touch();
		}
	}

	// ---- the daemon's live events ------------------------------------------------------------------

	private tabFor(p: any): Tab | undefined {
		if (p?.root !== undefined) {
			const byRoot = this.tabs.find((t) => t.kind === "chat" && t.roots.has(p.root));
			if (byRoot) return byRoot;
		}
		if (typeof p?.agent === "string" && typeof p?.session === "string") {
			const plain = p.session.replace(/~u$/, "");
			return this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === plain);
		}
		return undefined;
	}

	private dirty = new Set<Model>();
	private streamDirty = new Set<Model>();
	private streamFrame: number | undefined;

	private flushStreams(): void {
		if (this.streamFrame !== undefined && typeof cancelAnimationFrame === "function") {
			cancelAnimationFrame(this.streamFrame);
		}
		this.streamFrame = undefined;
		if (!this.streamDirty.size) return;
		for (const m of this.streamDirty) m.touch();
		this.streamDirty.clear();
	}

	onEvents(batch: PineEvent[]): void {
		for (const tap of this.taps) {
			try {
				tap(batch);
			} catch (err) {
				console.error("tap", err);
			}
		}
		for (const e of batch) {
			try {
				this.onEvent(e);
			} catch (err) {
				console.error("event", e.topic, err);
			}
		}
		if (this.dirty.size > 0) {
			// Structural change in this batch: flush any pending stream deltas synchronously in the same commit.
			if (this.streamFrame !== undefined && typeof cancelAnimationFrame === "function") {
				cancelAnimationFrame(this.streamFrame);
				this.streamFrame = undefined;
			}
			for (const m of this.streamDirty) this.dirty.add(m);
			this.streamDirty.clear();
			for (const m of this.dirty) m.touch();
			this.dirty.clear();
			// Questions open and close with the turns of a conversation: the app's icon follows.
			this.badge();
		} else if (this.streamDirty.size > 0) {
			// Steady-state streaming deltas: coalesce onto the next animation frame so we never parse/render
			// faster than the display refreshes, while keeping Node tests synchronous.
			if (typeof requestAnimationFrame === "function") {
				this.streamFrame ??= requestAnimationFrame(() => this.flushStreams());
			} else {
				this.flushStreams();
			}
		}
	}

	/**
	 * Counts up when a file on disk may be another one now: an agent's tool call or task ended, the window came back
	 * to the front, something was saved here. Whatever shows a file's text reads it again (`FileView`, an agent's
	 * files), so that an open file follows what an agent writes. At most a few times a second, however many agents work.
	 */
	diskTick = 0;
	private diskTimer: ReturnType<typeof setTimeout> | undefined;
	diskChanged(): void {
		if (this.diskTimer) return;
		this.diskTimer = setTimeout(() => {
			this.diskTimer = undefined;
			this.diskTick++;
			DISK.touch();
			this.scheduleGitRefresh();
		}, 300);
		(this.diskTimer as { unref?: () => void }).unref?.();
	}

	private onEvent(e: PineEvent): void {
		const p = (e.payload ?? {}) as any;
		const [ns, , kind] = e.topic.split("/");
		// A tool call or a task of any agent ended: a file may be another one now, whoever has it open, with a tab or without.
		if (p.task !== undefined && ((kind === "tool" && p.phase !== "start") || kind === "done")) this.diskChanged();
		if (kind !== "delta" && kind !== "thinking" && kind !== "message") {
			const log = this.tabs.find((t) => t.kind === "events");
			if (log) {
				log.log.push(e);
				if (log.log.length > 1000) log.log.splice(0, log.log.length - 1000);
				this.dirty.add(log);
			}
		}

		if (ns === "approval") {
			if (e.topic === "approval/requested") {
				const isNew = !this.allApprovals.has(p.id);
				this.allApprovals.set(p.id, { req: p, at: e.ts ?? Date.now() });
				this.dirty.add(this);
				const tab = this.tabFor(p);
				if (tab) {
					this.takeAsk(tab, p, true);
				} else {
					// Background / closed conversation: stays in Attention instead of hijacking an unrelated tab.
					if (!this.focused && this.agent(p.of ?? p.agent)?.notify !== false) {
						const rawCtx = p.title || (p.session && p.session !== "main" ? this.titleOf(p.of ?? p.agent, p.session) : undefined);
						const ctx = rawCtx && rawCtx !== "main" && rawCtx !== "new conversation" ? short(oneLine(rawCtx), 48) : undefined;
						const n = formatApprovalNotification(p, ctx);
						void bridge.notify(n.title, n.body, `approval:${p.id}`, { groupId: `approval:${p.id}`, ...n.options });
					}
					this.badge();
				}
				if (isNew) this.toastBackgroundApproval(p, tab);
			} else if (e.topic === "approval/decided") {
				this.allApprovals.delete(p.id);
				this.closeAttentionToast(`a:${p.id}`);
				if (this.attentionFocus === `a:${p.id}`) this.attentionFocus = undefined;
				for (const tab of this.tabs) {
					const item = tab.approvals.get(p.id);
					if (!item) continue;
					item.state = p.allow ? "allowed" : "denied";
					item.by = p.by;
					item.always = p.always === true;
					item.v++;
					tab.approvals.delete(p.id);
					if (tab.dockOpen === p.id) tab.dockOpen = undefined;
					this.reconcileDock(tab);
					this.dirty.add(tab);
				}
				this.later.delete(p.id);
				this.dirty.add(this);
				this.badge();
			}
			return;
		}
		if (e.topic === "question/asked") {
			const isNew = typeof p.id === "number" ? !this.allQuestions.has(p.id) : true;
			if (typeof p.id === "number" && typeof p.agent === "string" && typeof p.session === "string" && typeof p.task === "number" && typeof p.question === "string") {
				this.allQuestions.set(p.id, {
					id: p.id,
					agent: p.agent,
					session: p.session,
					task: p.task,
					at: typeof p.at === "number" ? p.at : 0,
					question: p.question,
					...(typeof p.header === "string" ? { header: p.header } : {}),
					...(Array.isArray(p.options) ? { options: p.options } : {}),
					...(p.multiSelect ? { multiSelect: true } : {}),
					state: "open",
					created: e.ts ?? Date.now(),
				});
				this.dirty.add(this);
			}
			// Said once for a turn's questions, in pine's words: what they ask is shown in the conversation or Attention.
			if (p.at !== 0) return;
			const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session);
			const qText = { header: typeof p.header === "string" ? p.header : undefined, question: typeof p.question === "string" ? p.question : undefined };
			if (tab) {
				const n = formatQuestionNotification(String(p.agent), qText, this.notificationContext(tab));
				this.attention(n.title, n.body, tab, n.options, String(p.agent));
				this.dirty.add(tab);
			} else {
				if (!this.focused && this.agent(String(p.agent))?.notify !== false) {
					const rawCtx = p.session && p.session !== "main" ? this.titleOf(String(p.agent), String(p.session)) : undefined;
					const ctx = rawCtx && rawCtx !== "main" && rawCtx !== "new conversation" ? short(oneLine(rawCtx), 48) : undefined;
					const n = formatQuestionNotification(String(p.agent), qText, ctx);
					void bridge.notify(n.title, n.body, `attention:q:${p.agent}:${p.session}:${p.task}`, n.options);
				}
				this.badge();
			}
			if (isNew && typeof p.agent === "string" && typeof p.session === "string" && typeof p.task === "number") {
				this.toastBackgroundQuestion(p.agent, p.session, p.task, qText, tab);
			}
			return;
		}
		if (e.topic === "question/answered" || e.topic === "question/cancelled") {
			if (typeof p.id === "number") {
				const had = this.allQuestions.get(p.id);
				this.allQuestions.delete(p.id);
				if (had) {
					const still = [...this.allQuestions.values()].some((q) => q.agent === had.agent && q.session === had.session && q.task === had.task);
					if (!still) this.closeAttentionToast(`q:${had.agent}:${had.session}:${had.task}`);
				}
				this.dirty.add(this);
			}
			if (typeof p.agent === "string" && typeof p.session === "string" && typeof p.task === "number" && typeof p.at === "number") {
				const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session);
				if (tab) {
					let set = tab.settledQuestions.get(p.task);
					if (!set) tab.settledQuestions.set(p.task, (set = new Set()));
					set.add(p.at);
					this.openQCache.delete(tab);
					this.reconcileDock(tab);
					this.dirty.add(tab).add(this);
				}
			}
			return;
		}
		if (e.source === "timer") return void this.tellLateSchedule(e);
		if (e.topic === "pine/conversation") return void (WORK.touch(), this.followed(p));
		if (e.topic === "pine/background" && typeof p.agent === "string" && typeof p.session === "string") {
			const key = `${p.agent}:${p.session}`;
			const rawJobs: Array<{ id: number; command: string; started: number; ports?: number[] }> = Array.isArray(p.jobs) ? p.jobs : [];
			const stepsInProgress = p.stepsInProgress === true;
			if (rawJobs.length) {
				this.backgrounds.set(
					key,
					rawJobs.map((j) => ({
						id: Number(j.id),
						agent: p.agent,
						session: p.session,
						command: String(j.command ?? ""),
						started: Number(j.started) || e.ts || Date.now(),
						ports: Array.isArray(j.ports) ? j.ports.map(Number) : [],
						stepsInProgress,
					})),
				);
			} else {
				this.backgrounds.delete(key);
			}
			this.backgroundsV++;
			this.dirty.add(this);
			for (const tab of this.tabs) {
				if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session) continue;
				if (tab.steps) tab.steps.v++;
				this.dirty.add(tab);
				if (tab === this.active) void this.pollPrograms();
			}
			return;
		}
		// A board changed: the tab in front asks again if it is one of its own. (It says which board, and nothing of what is on it.)
		if (e.topic === "pine/board") {
			WORK.touch();
			const t = this.active;
			if (t?.kind === "chat" && (p.scope === "global" || (p.agent === t.agent && (p.scope === "agent" || p.session === t.session)))) void this.refreshBoards(t);
			return;
		}
		// Canvas playground updates (create/write/edit, live state patches, errors, open/close, delete).
		if (e.topic === "pine/canvas" && typeof p?.agent === "string" && typeof p?.session === "string") {
			const key = `${p.agent}:${p.session}`;
			const ev = p as CanvasUpdateEvent;
			this.canvasEvents.set(key, { seq: ++this.canvasEventSeq, event: ev });
			const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session);
			if ((ev.kind === "list" || ev.kind === "delete") && ev.state) {
				if (tab) {
					tab.canvas = ev.state;
					tab.touch();
				}
				const fromAgent = typeof e.source === "string" && e.source.startsWith("agent:");
				if (fromAgent && ev.kind === "list") {
					if (tab && tab === this.codeTab) {
						this.pendingCodeViews.delete(key);
						if (ev.state.open) {
							this.setCodeView("canvas");
							if (!this.shown("code")) this.open("code");
						} else if (this.isOpen("code") && this.codeView === "canvas") {
							this.close("code");
						}
					} else if (ev.state.open) {
						this.pendingCodeViews.set(key, "canvas");
					}
				}
			} else if (ev.kind === "doc") {
				if (tab) {
					if (ev.sessionState) tab.canvas = ev.sessionState;
					tab.touch();
				}
				const fromAgent = typeof e.source === "string" && e.source.startsWith("agent:");
				if (fromAgent && ev.open !== false) {
					if (tab && tab === this.codeTab) {
						this.pendingCodeViews.delete(key);
						this.setCodeView("canvas");
						if (!this.shown("code")) this.open("code");
					} else {
						this.pendingCodeViews.set(key, "canvas");
					}
				}
			} else if (tab) {
				tab.touch();
			}
			this.dirty.add(this);
			return;
		}
		if (e.topic === "pine/canvas_cursor" && typeof p?.agent === "string" && typeof p?.session === "string" && p.cursor) {
			this.applyRoomPresence(`${p.agent}:${p.session}`, { kind: "cursor", ...(p.cursor as SurfaceCursor) });
			return;
		}
		if (e.topic === "pine/canvas_run" && typeof p?.agent === "string" && typeof p?.session === "string" && typeof p?.runId === "string" && typeof p?.canvasId === "string" && typeof p?.code === "string") {
			const key = `${p.agent}:${p.session}`;
			this.canvasRuns.set(key, { seq: ++this.canvasEventSeq, canvasId: p.canvasId, runId: p.runId, code: p.code });
			const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session);
			if (tab) this.dirty.add(tab);
			this.dirty.add(this);
			return;
		}
		// Design pane state changed (e.g. the agent called the `design` tool to open/update artboards or clear pins).
		if (e.topic === "pine/design") {
			const agent = typeof p.agent === "string" ? p.agent : "";
			const session = typeof p.session === "string" ? p.session : "";
			const key = agent && session ? `${agent}:${session}` : "";
			const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
			if (p.state) {
				const clean = sanitizeDesignState(p.state, EMPTY_DESIGN);
				const fromAgent = p.source === "agent";
				if (tab) {
					const changed = fromAgent || !sameDesignContent(tab.design, clean);
					if (changed) {
						tab.design = clean;
						if (fromAgent) tab.designAgentTick++;
						tab.touch();
					}
					if (fromAgent) {
						if (tab === this.codeTab) {
							if (key) this.pendingCodeViews.delete(key);
							if (tab.design.open) {
								this.setCodeView("design");
								if (!this.shown("code")) this.open("code");
							} else if (this.isOpen("code") && this.codeView === "design") {
								this.close("code");
							}
							this.dirty.add(this);
						} else if (key) {
							if (tab.design.open) this.pendingCodeViews.set(key, "design");
							else if (this.pendingCodeViews.get(key) === "design") this.pendingCodeViews.delete(key);
							if (changed) this.dirty.add(this);
						} else if (changed) {
							this.dirty.add(this);
						}
					} else if (changed) {
						this.dirty.add(this);
					}
				} else if (fromAgent && key) {
					if (clean.open) this.pendingCodeViews.set(key, "design");
					else if (this.pendingCodeViews.get(key) === "design") this.pendingCodeViews.delete(key);
				}
			}
			return;
		}
		// Agent asked to open a file in the side panel's Files view (the `open_file` tool).
		if (e.topic === "pine/file") {
			const agent = typeof p.agent === "string" ? p.agent : "";
			const session = typeof p.session === "string" ? p.session : "";
			const key = agent && session ? `${agent}:${session}` : "";
			const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === agent && t.session === session);
			if (key && typeof p.file === "string" && p.file) {
				this.setCodeFile(key, p.file);
				if (tab) {
					tab.codeTick++;
					tab.touch();
				}
				if (tab && tab === this.codeTab) {
					this.pendingCodeViews.delete(key);
					this.setCodeView("files");
					if (!this.shown("code")) this.open("code");
				} else {
					this.pendingCodeViews.set(key, "files");
				}
				this.dirty.add(this);
			}
			return;
		}
		// A theme chosen in another UI, or by the main agent: the window follows.
		// The model agents run on: whether it can answer is in what is said about each agent (modelProblem).
		// A source, schedule or route added or taken away, by an agent, another UI or the CLI: the lists that show them ask again.
		if (e.topic === "pine/automations") return void (this.briefDetails.clear(), LISTS.touch(), this.refreshAgents());
		if (e.topic === "pine/models") {
			this.briefDetails.clear();
			LISTS.touch();
			void this.refreshAgents();
			for (const t of this.tabs) if (t.kind === "chat" && t.model) void this.followModel(t.agent, t.session);
			return;
		}
		if (e.topic === "pine/git-remote") return void this.refreshGit();
		if (e.topic === "pine/skills") return void (this.briefDetails.clear(), this.checkSkills(), this.skillsChanged());
		if (e.topic === "pine/settings") return void (p.key === "ui.theme" ? this.refreshThemes() : p.key === "ui.view" ? this.refreshViews() : p.key === "ui.toolCalls" || p.key === "defaults.replySuggestions" ? this.refreshToolCalls() : p.key === "defaults.chatTitles" ? (this.refreshToolCalls(), this.refreshConversations()) : p.key === "defaults.model" ? this.refreshAgents() : p.key === "defaults.standardSkills" && (LISTS.touch(), this.skillsChanged()));
		if (e.topic === "pine/agents") return void (this.refreshAgents(), this.skillsChanged());
		if (e.topic === "pine/sidebar") return void this.refreshSidebar();
		if (e.topic === "pine/shares") return void this.refreshShares();
		if (e.topic === "pine/remote-shares") return void this.refreshShares();
		if (e.topic === "pine/share-presence" && typeof p?.agent === "string" && typeof p?.session === "string" && p?.presence && typeof p.presence === "object") {
			this.applyRoomPresence(`${p.agent}:${p.session}`, p.presence as SharePresenceEvent);
			return;
		}
		if (e.topic === "pine/remote-share-event" && typeof p?.id === "string") {
			const id = p.id as string;
			const cur = this.liveShareSnapshots.get(id);
			if (p.kind === "error" && typeof p.message === "string" && p.message) {
				this.flash(p.message, "warn", 6000);
				return;
			}
			if (p.kind === "presence" && p.presence && typeof p.presence === "object") {
				this.applyRoomPresence(`live:${id}`, p.presence as SharePresenceEvent);
				return;
			}
			if (p.kind === "canvas" && p.canvas && typeof p.canvas === "object") {
				const ev = p.canvas as CanvasUpdateEvent;
				this.canvasEvents.set(`live:${id}`, { seq: ++this.canvasEventSeq, event: ev });
				if (cur) {
					if ((ev.kind === "list" || ev.kind === "delete") && ev.state) {
						this.liveShareSnapshots.set(id, { ...cur, canvas: ev.state });
					} else if (ev.kind === "doc" && ev.sessionState) {
						this.liveShareSnapshots.set(id, { ...cur, canvas: ev.sessionState });
					}
				}
				const open = this.tabs.find((t) => t.kind === "live-share" && t.liveShareId === id);
				if (open) {
					this.dirty.add(open);
					if (open === this.codeTab && ev.kind === "doc" && ev.open !== false) {
						this.setCodeView("canvas");
						if (!this.shown("code")) this.open("code");
					}
				}
				this.dirty.add(this);
				return;
			}
			if (p.kind === "design") {
				const snap = (p.snapshot ?? null) as SharedDesignSnapshot | null;
				this.liveShareDesigns.set(id, snap);
				if (cur) this.liveShareSnapshots.set(id, { ...cur, hasDesign: Boolean(snap) });
				const open = this.tabs.find((t) => t.kind === "live-share" && t.liveShareId === id);
				if (open) this.dirty.add(open);
				this.dirty.add(this);
				return;
			}
			if (p.kind === "board" && p.board && typeof p.board === "object") {
				const raw = p.board as { boards?: NonNullable<GuestShareSnapshot["boards"]> };
				if (Array.isArray(raw.boards)) {
					this.seedLiveShareBoards(id, raw.boards);
					if (cur) this.liveShareSnapshots.set(id, { ...cur, boards: raw.boards });
				} else {
					this.liveShareBoardTick.set(id, (this.liveShareBoardTick.get(id) ?? 0) + 1);
				}
				const open = this.tabs.find((t) => t.kind === "live-share" && t.liveShareId === id);
				if (open) this.dirty.add(open);
				this.dirty.add(this);
				return;
			}
			if (p.kind === "meta") {
				const rawRole = isShareRole(p.role) ? p.role : undefined;
				const boardsVal = Array.isArray(p.boards)
					? (p.boards as NonNullable<GuestShareSnapshot["boards"]>)
					: p.boards === null
						? null
						: undefined;
				if (boardsVal === null) {
					this.liveShareBoards.delete(id);
					this.liveShareBoardTick.set(id, (this.liveShareBoardTick.get(id) ?? 0) + 1);
				} else if (Array.isArray(boardsVal)) {
					this.seedLiveShareBoards(id, boardsVal);
				}
				if (cur) {
					const next = {
						...cur,
						...(typeof p.title === "string" && p.title ? { title: p.title } : {}),
						...(rawRole ? { role: rawRole } : {}),
						...(Array.isArray(p.agents) ? { agents: p.agents as import("./api.ts").RoomAgentInfo[] } : {}),
						...(boardsVal === null ? { boards: undefined } : Array.isArray(boardsVal) ? { boards: boardsVal } : {}),
					};
					this.liveShareSnapshots.set(id, next);
				}
				void this.refreshShares();
				const open = this.tabs.find((t) => t.kind === "live-share" && t.liveShareId === id);
				if (open) this.dirty.add(open);
				this.dirty.add(this);
				return;
			}
			if (p.kind === "a2a_status" && p.event && typeof p.event === "object") {
				const ev = p.event as A2ATaskStatusUpdateEvent;
				if (typeof ev.taskId === "string" && ev.status) {
					const existing = (this.liveShareA2ATasks.get(id) ?? []).find((t) => t.id === ev.taskId);
					this.upsertLiveShareA2ATask(id, {
						id: ev.taskId,
						contextId: ev.contextId || existing?.contextId || "",
						status: ev.status,
						...(existing?.artifacts ? { artifacts: existing.artifacts } : {}),
						...(existing?.history ? { history: existing.history } : {}),
						...(existing?.metadata || ev.metadata ? { metadata: { ...existing?.metadata, ...ev.metadata } } : {}),
					});
				}
				return;
			}
			if (p.kind === "a2a_artifact" && p.event && typeof p.event === "object") {
				const ev = p.event as A2ATaskArtifactUpdateEvent;
				if (typeof ev.taskId === "string" && ev.artifact) {
					const existing = (this.liveShareA2ATasks.get(id) ?? []).find((t) => t.id === ev.taskId);
					const prevArtifacts = existing?.artifacts ? [...existing.artifacts] : [];
					const aIdx = prevArtifacts.findIndex((a) => a.artifactId === ev.artifact.artifactId);
					if (aIdx >= 0) {
						const prev = prevArtifacts[aIdx];
						prevArtifacts[aIdx] = ev.append ? { ...prev, parts: [...prev.parts, ...ev.artifact.parts] } : ev.artifact;
					} else {
						prevArtifacts.push(ev.artifact);
					}
					this.upsertLiveShareA2ATask(id, {
						id: ev.taskId,
						contextId: ev.contextId || existing?.contextId || "",
						status: existing?.status ?? { state: "TASK_STATE_WORKING", timestamp: new Date().toISOString() },
						artifacts: prevArtifacts,
						...(existing?.history ? { history: existing.history } : {}),
						...(existing?.metadata || ev.metadata ? { metadata: { ...existing?.metadata, ...ev.metadata } } : {}),
					});
				}
				return;
			}
			if (p.event && typeof p.event === "object") {
				if (cur) {
					const next = applyGuestShareEvent(cur, p.event as GuestShareStreamEvent);
					this.liveShareSnapshots.set(id, next);
				}
				const open = this.tabs.find((t) => t.kind === "live-share" && t.liveShareId === id);
				if (open) {
					if (this.active !== open && (p.event.kind === "done" || p.event.kind === "guest_message" || p.event.kind === "room_message")) {
						open.unread = true;
					}
					this.dirty.add(open);
				}
				this.dirty.add(this);
				return;
			}
		}
		if (ns === "peer") {
			if (e.topic === "peer/nearby-request" && p?.id && p?.code) {
				const req: PeerLanRequest = {
					id: String(p.id),
					peerId: String(p.peerId ?? ""),
					shortId: String(p.shortId ?? String(p.peerId ?? "").slice(0, 8)),
					publicKey: String(p.publicKey ?? ""),
					code: String(p.code),
					receivedAt: typeof p.receivedAt === "number" ? p.receivedAt : Date.now(),
				};
				this.peerLanRequests = [...this.peerLanRequests.filter((r) => r.id !== req.id), req];
				this.dirty.add(this);
				return;
			}
			if (e.topic === "peer/nearby-outgoing" && p?.peerId) {
				const out: PeerLanOutgoing = {
					peerId: String(p.peerId),
					shortId: String(p.shortId ?? String(p.peerId).slice(0, 8)),
					name: String(p.name ?? ""),
					...(typeof p.code === "string" && p.code ? { code: p.code } : {}),
					startedAt: typeof p.startedAt === "number" ? p.startedAt : Date.now(),
				};
				this.peerLanOutgoing = [...this.peerLanOutgoing.filter((o) => o.peerId !== out.peerId), out];
				if (this.peersStatus) this.peersStatus = { ...this.peersStatus, lanOutgoing: this.peerLanOutgoing };
				this.dirty.add(this);
				return;
			}
			if (e.topic === "peer/chat-event" && typeof p?.target === "string" && typeof p?.session === "string") {
				const open = this.tabs.find((t) => t.kind === "peer-chat" && t.agent === p.target && t.session === p.session);
				if (open && !open.peerCanceled) {
					if (typeof p.remoteSession === "string" && p.remoteSession && open.peerRemoteSession !== p.remoteSession) {
						open.peerRemoteSession = p.remoteSession;
						void this.loadPeerFolder(open);
					}
					if (p.event) this.applyPeerLiveEvent(open, p.event as { topic?: unknown; payload?: unknown; ts?: unknown });
				}
				return;
			}
			if (e.topic === "peer/chat-updated" && typeof p?.target === "string" && typeof p?.session === "string") {
				const key = `${p.target}:${p.session}`;
				const open = this.tabs.find((t) => t.kind === "peer-chat" && t.agent === p.target && t.session === p.session);
				if (p.deleted) {
					this.busySince.delete(key);
					if (open) this.closeTab(open);
				} else if (p.status === "running") {
					const startedAt = typeof p.startedAt === "number" ? p.startedAt : (this.busySince.get(key) ?? Date.now());
					this.busySince.set(key, startedAt);
					if (open) {
						if (!open.peerPendingSend) this.resetPeerTurnState(open);
						open.peerCanceled = false;
						open.running.add(-1);
						open.startedAt = startedAt;
						const u = p.user as DirectPeerMessage | undefined;
						if (u && !open.peerPendingSend && (!u.id || !open.peerMessageIds.has(u.id))) {
							if (u.id) open.peerMessageIds.add(u.id);
							open.items.push({ id: uid(), v: 1, t: "user", text: u.text, ...(u.files?.length ? { files: u.files } : {}), at: u.ts });
							if (u.text) this.readAloudHooks?.onRemoteUserMessage(open, u.text, undefined);
						}
						open.touch();
					}
					this.dirty.add(this);
				} else if (p.status === "done" || p.status === "error" || p.status === "cancelled") {
					this.busySince.delete(key);
					if (open) {
						const reply = p.reply as DirectPeerMessage | undefined;
						this.finishPeerTurn(open, reply?.ts ?? Date.now());
						if (typeof p.remoteSession === "string" && p.remoteSession) open.peerRemoteSession = p.remoteSession;
						if (reply && !open.peerCanceled && (!reply.id || !open.peerMessageIds.has(reply.id))) {
							if (reply.id) open.peerMessageIds.add(reply.id);
							this.deliverPeerReply(open, reply);
							if (this.active !== open && p.status === "done") open.unread = true;
						} else {
							open.said = undefined;
							open.roots.clear();
							open.streamed.clear();
							open.designTouchesByTask.clear();
						}
						if (p.status === "done") {
							open.codeTick++;
							void this.loadPeerFolder(open);
						}
						open.touch();
					}
					this.dirty.add(this);
				}
				void this.refreshPeers();
				return;
			}
			void this.refreshPeers();
			return;
		}
		if (ns !== "agent") return;
		if (kind === "goal") return (WORK.touch(), this.goalEvent(p));
		if (kind === "swarm") return (WORK.touch(), this.swarmEvent(p));
		if (kind === "btw") return this.btwEvent(p);
		if (kind === "todos") {
			WORK.touch();
			if (typeof p.agent === "string" && typeof p.session === "string") {
				const key = `${p.agent}:${p.session}`;
				const items = Array.isArray(p.items) ? (p.items as Todo[]) : [];
				const existing = this.backgrounds.get(key);
				if (existing?.length) {
					const inProg = items.some((t) => t.status === "in_progress");
					this.backgrounds.set(key, existing.map((j) => ({ ...j, stepsInProgress: inProg })));
					this.backgroundsV++;
					this.dirty.add(this);
				}
				const cached = this.conversationPreviews.get(key);
				if (cached && !cached.loading) {
					this.conversationPreviews.set(key, items.length ? { ...cached, steps: items } : { ...cached, steps: undefined });
					PREVIEWS.touch();
				}
			}
		}

		// Running sub-agents and one-off delegated tasks: listed under their parent conversation in the side bar until done.
		if (typeof p.task === "number") {
			if (kind === "started" && typeof p.session === "string" && p.session.startsWith("_t") && (p.kind === "subagent" || p.kind === "delegate") && typeof p.origin?.agent === "string" && typeof p.origin?.session === "string") {
				this.subtasks.set(p.task, {
					task: p.task,
					agent: String(p.agent ?? ""),
					kind: String(p.kind),
					label: short(oneLine(String(p.label ?? p.prompt ?? "")), 60) || `${childKind(String(p.kind))} #${p.task}`,
					model: typeof p.model === "string" ? p.model : undefined,
					thinking: typeof p.thinking === "string" ? p.thinking : undefined,
					started: typeof p.started === "number" ? p.started : e.ts || Date.now(),
					origin: { agent: p.origin.agent, session: p.origin.session },
				});
				this.dirty.add(this);
			} else if ((kind === "done" || kind === "failed") && this.subtasks.delete(p.task)) {
				this.dirty.add(this);
				this.installWhenDone();
			}
		}

		// Which conversations are at work or waiting for a model slot, also those no tab shows: the side bar says so beside each agent.
		// Internal live-room backing sessions (`share-<id>-<agent>~u` and `room-live-<id>`) stay hidden from the owner's sidebar and unread badges.
		const isInternalShareSession =
			typeof p.session === "string" &&
			((p.session.startsWith("share-") && p.session.endsWith("~u")) || p.session.startsWith("room-live-"));
		if (kind === "queued" && typeof p.agent === "string" && typeof p.session === "string" && typeof p.task === "number" && !isInternalShareSession) {
			const q = queuedTask(p, e.ts);
			if (isConversationTurn(p)) {
				const key = `${p.agent}:${p.session}`;
				if (!this.queued.has(key)) this.queued.set(key, new Map());
				this.queued.get(key)!.set(p.task, q);
				this.dirty.add(this);
			}
			for (const t of this.tabs) {
				if (t.kind === "task" && t.task === p.task) {
					t.queued.set(p.task, q);
					this.dirty.add(t);
				}
			}
		}
		if (kind === "started" || kind === "done" || kind === "failed" || kind === "withdrawn") {
			if (typeof p.task === "number") this.clearQueued(p.task);
		}
		if (isConversationTurn(p) && typeof p.agent === "string" && typeof p.session === "string" && typeof p.task === "number" && !isInternalShareSession) {
			const key = `${p.agent}:${p.session}`;
			if (kind === "started") {
				this.invalidatePreview(p.agent, p.session);
				if (p.silentStart !== true) {
					if (!this.busy.has(key)) this.busy.set(key, new Set());
					this.busy.get(key)!.add(p.task);
					if (!this.busySince.has(key)) this.busySince.set(key, typeof p.started === "number" ? p.started : e.ts || Date.now());
				}
				this.ended.delete(key);
				if (p.kind === "prompt" && !p.compact && !this.titles.has(key)) {
					const conv = this.convOf(p.agent, p.session);
					const rawText = typeof p.body === "string" && p.body.trim() ? p.body : typeof p.prompt === "string" ? p.prompt : "";
					const clean = oneLine(stripReferencesNote(rawText).replace(/\n\n\[(?:your owner points at|files attached by your owner,)[\s\S]*$/m, "").trim()) || attachedFiles(typeof p.prompt === "string" ? p.prompt : "").join(", ");
					if (clean && !conv?.topic) this.titles.set(key, short(clean, 48));
				}
				this.dirty.add(this);
			} else if (kind === "delta" || kind === "tool") {
				if (!this.busy.get(key)?.has(p.task)) {
					const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session);
					if (tab?.silentRunning.has(p.task)) {
						if (!this.busy.has(key)) this.busy.set(key, new Set());
						this.busy.get(key)!.add(p.task);
						if (!this.busySince.has(key)) this.busySince.set(key, Date.now());
						this.dirty.add(this);
					}
				}
			} else if (kind === "done" || kind === "failed") {
				this.invalidatePreview(p.agent, p.session);
				for (const [bKey, tasks] of this.busy) {
					tasks.delete(p.task);
					if (!tasks.size) {
						this.busy.delete(bKey);
						this.busySince.delete(bKey);
					}
				}
				// What the run left stays marked on its conversation, also one no tab shows, until the owner looks at it.
				const status = typeof p.status === "string" ? p.status : kind;
				const front = this.active?.kind === "chat" && this.active.agent === p.agent && this.active.session === p.session;
				const stillBusy = (this.busy.get(key)?.size ?? 0) > 0;
				const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session);
				const loopActive = tab?.goal?.status === "active" || tab?.swarm?.status === "active";
				const bgActive = status === "done" && this.hasWorkingBackground(p.agent, p.session);
				const noReply = status === "done" && typeof p.text === "string" && silent(p.text);
				if (!front && !stillBusy && !loopActive && !bgActive && !noReply && (status === "failed" || status === "done")) {
					this.ended.set(key, this.ended.get(key) === "failed" || status === "failed" ? "failed" : "unread");
					if (p.session.startsWith("_t")) {
						const prev = this.ephemeralMeta.get(key);
						const ts = Number(e.ts) || Date.now();
						if (!prev?.last) this.ephemeralMeta.set(key, { origin: prev?.origin, last: ts, tasks: prev?.tasks || 1 });
					}
				}
				this.dirty.add(this);
				this.installWhenDone();
				// What an agent just did may have been making, changing or removing an agent.
				void this.refreshAgents();
				if (this.palette || this.isSearching()) void this.refreshSaid();
			}
		}

		// A tab on one task follows that task and whatever it starts itself.
		for (const t of this.tabs) {
			if (t.kind !== "task") continue;
			if (kind === "started" && p.parent !== undefined && t.roots.has(p.parent)) t.roots.add(p.task);
			if (t.roots.has(p.task)) this.live(t, kind, p, (p.depth ?? 0) - t.baseDepth);
		}

		// A conversation that is still being read takes what happens in it once its history stands (fill):
		// until then nothing says which of it the history shows already. Other already-loaded tabs still get the event.
		let held: Set<Tab> | undefined;
		for (const t of this.tabs) {
			if (t.kind === "chat" && t.held && (t.roots.has(p.root) || (t.agent === p.agent && t.session === p.session))) {
				t.held.push(e);
				(held ??= new Set()).add(t);
			}
		}
		this.turnEvent(kind, p, e, held ? (t) => !held.has(t) : undefined);
	}

	/** What happened in a turn of a conversation, for the tab(s) that show it. */
	private turnEvent(kind: string, p: any, e: PineEvent, allow: (t: Tab) => boolean = () => true): void {
		if (kind === "guest_message" && typeof p.agent === "string" && typeof p.session === "string") {
			const at = Number(e.ts) || Date.now();
			const key = `${p.agent}:${p.session}`;
			const guestName = String(p.participant?.name ?? "Guest");
			const text = String(p.prompt ?? "");
			const guestImages = Array.isArray(p.images)
				? p.images
						.filter((ref: unknown): ref is string => typeof ref === "string" && ref.startsWith("share:"))
						.map((ref: string, i: number) => {
							const file = ref.slice("share:".length);
							const kind = MEDIA_KIND(file);
							const label = kind === "video" ? "video" : kind === "audio" ? "audio" : "image";
							return { name: `attached ${label} ${i + 1}`, url: media.share(file) };
						})
				: [];
			const isFront = this.active?.kind === "chat" && this.active.agent === p.agent && this.active.session === p.session;
			for (const tab of this.tabs) {
				if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session || !allow(tab)) continue;
				if (tab.items.some((it) => it.t === "guest" && it.task === p.task)) continue;
				tab.add({
					t: "guest",
					task: Number(p.task),
					text,
					name: guestName,
					grantId: typeof p.participant?.grantId === "string" ? p.participant.grantId : undefined,
					at,
					...(guestImages.length ? { images: guestImages } : {}),
				});
				if (tab !== this.active) tab.unread = true;
				this.dirty.add(tab).add(this);
			}
			const title = this.titleOf(p.agent, p.session);
			const kinds = new Set(guestImages.map((g) => MEDIA_KIND(g.url) ?? "image"));
			const mediaTag = kinds.size > 1 ? "[Media]" : kinds.has("video") ? "[Video]" : kinds.has("audio") ? "[Audio]" : "[Image]";
			const preview = short(oneLine(text || (guestImages.length ? mediaTag : "")), 120);
			if (!isFront) {
				this.ended.set(key, "unread");
				this.dirty.add(this);
				this.badge();
				if (this.focused) {
					toast.add({
						title: `${guestName} in ${title}`,
						description: preview,
						type: "info",
						timeout: 6000,
						actionProps: {
							children: "Open",
							onClick: () => void this.openTab(p.agent, p.session),
						},
					});
				}
			}
			if (!this.focused && this.agent(p.agent)?.notify !== false) {
				void bridge.notify(`${guestName} in ${title}`, preview, key, { groupId: key });
			}
			return;
		}
		if (kind === "room_message" && typeof p.agent === "string" && typeof p.session === "string") {
			const at = Number(e.ts) || Date.now();
			const roomImages = Array.isArray(p.images)
				? p.images
						.filter((ref: unknown): ref is string => typeof ref === "string" && ref.startsWith("share:"))
						.map((ref: string, i: number) => {
							const file = ref.slice("share:".length);
							const kind = MEDIA_KIND(file);
							const label = kind === "video" ? "video" : kind === "audio" ? "audio" : "image";
							return { name: `attached ${label} ${i + 1}`, url: media.share(file) };
						})
				: [];
			for (const tab of this.tabs) {
				if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session || !allow(tab)) continue;
				const existing = tab.items.find((it): it is Of<"user"> => it.t === "user" && it.task === p.task);
				if (existing) {
					if (roomImages.length && existing.roomOnly) {
						existing.images = roomImages;
						existing.files = undefined;
						existing.v++;
						this.dirty.add(tab);
					}
					continue;
				}
				const pending = tab.items.findLast((it): it is Of<"user"> => it.t === "user" && Boolean(it.roomOnly) && it.task === undefined && it.text === String(p.prompt ?? ""));
				if (pending) {
					pending.task = Number(p.task);
					if (roomImages.length) {
						pending.images = roomImages;
						pending.files = undefined;
					}
					pending.v++;
				} else {
					tab.add({ t: "user", task: Number(p.task), text: String(p.prompt ?? ""), roomOnly: true, ...(roomImages.length ? { images: roomImages } : {}), at });
				}
				this.dirty.add(tab);
			}
			return;
		}
		if (kind === "notice" && typeof p.agent === "string" && typeof p.session === "string") {
			const at = Number(e.ts) || Date.now();
			const taskId = typeof p.task === "number" ? p.task : Number(p.task);
			for (const tab of this.tabs) {
				if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session || !allow(tab)) continue;
				if (Number.isFinite(taskId) && tab.items.some((it) => it.t === "event" && it.task === taskId)) continue;
				tab.add({ ...pineNote(p.label, p.body, p.noticeMeta, Number.isFinite(taskId) ? taskId : undefined), at });
				this.dirty.add(tab);
			}
			return;
		}
		if (kind === "memory_update" && typeof p.agent === "string" && typeof p.session === "string") {
			if (Number(p.depth ?? 0) > 0) return;
			const taskId = typeof p.task === "number" ? p.task : Number(p.task);
			if (!Number.isFinite(taskId)) return;
			const updates = Array.isArray(p.instructionUpdates)
				? (p.instructionUpdates as MemoryUpdate[])
				: p.memoryUpdate
					? [p.memoryUpdate as MemoryUpdate]
					: [];
			for (const tab of this.tabs) {
				if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session || !allow(tab)) continue;
				this.applyInstructionUpdates(tab, taskId, p.agent, updates, false);
			}
			this.diskTick++;
			this.dirty.add(this);
			return;
		}
		if (kind === "join_event" && typeof p.agent === "string" && typeof p.session === "string" && p.joinEvent) {
			const at = Number(e.ts) || Date.now();
			const jp = p.joinEvent as ChatParticipantMeta;
			const key = `${p.agent}:${p.session}`;
			const isFront = this.active?.kind === "chat" && this.active.agent === p.agent && this.active.session === p.session;
			for (const tab of this.tabs) {
				if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session || !allow(tab)) continue;
				if (tab.items.some((it) => it.t === "join" && it.task === p.task)) continue;
				tab.add({ t: "join", task: Number(p.task), participant: jp, at });
				if (jp.kind === "guest" && tab !== this.active) tab.unread = true;
				this.dirty.add(tab);
			}
			if (jp.kind === "guest") {
				const title = this.titleOf(p.agent, p.session);
				if (!isFront) {
					this.ended.set(key, "unread");
					this.dirty.add(this);
					this.badge();
					if (this.focused) {
						toast.add({
							title: `${jp.name} joined`,
							description: `${p.agent} · ${title}`,
							type: "info",
							timeout: 5500,
							actionProps: {
								children: "Open",
								onClick: () => void this.openTab(p.agent, p.session),
							},
						});
					}
				}
				if (!this.focused && this.agent(p.agent)?.notify !== false) {
					void bridge.notify(`${jp.name} joined`, `${p.agent} · ${title}`, key, { groupId: key });
				}
			}
			return;
		}

		if (kind === "queued" && isConversationTurn(p) && typeof p.task === "number") {
			const q = queuedTask(p, e.ts);
			for (const tab of this.tabs) {
				if (tab.kind !== "chat" || tab.agent !== q.agent || tab.session !== q.session || !allow(tab)) continue;
				if (tab.running.has(q.task)) continue;
				tab.queued.set(q.task, q);
				tab.roots.add(q.task);
				this.bumpTaskItem(tab, q.task);
				this.dirty.add(tab).add(this);
			}
			return;
		}

		if (kind === "read") {
			// The work read a message that was steered into it: drop it into the thread at this point.
			for (const tab of this.tabs) {
				if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session) continue;
				const it = tab.items.findLast((x): x is Of<"user"> => x.t === "user" && x.steer?.task === Number(p.by));
				if (!it?.steer) continue;
				const into = Number(p.task);
				const readAt = Number(p.at) || Date.now();
				this.endThought(tab, into);
				this.endAnswer(tab, into, readAt);
				this.endWork(tab);
				tab.streamed.delete(into);
				it.steer.read = readAt;
				if (it.waits) this.unwait(tab, it);
				else it.v++;
				this.dirty.add(tab);
			}
			return;
		}

		if (kind === "withdrawn") {
			// A waiting message (steered or queued) was withdrawn before the agent read or started it.
			const task = Number(p.task);
			let changed = false;
			for (const tab of this.tabs) {
				if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session) continue;
				if (this.dropWaiting(tab, task)) {
					this.dirty.add(tab);
					this.dirty.add(this);
					changed = true;
				}
			}
			if (changed) this.badge();
			return;
		}

		if (kind === "steered") {
			// A message that went into running work: ours is on screen already, somebody else's is shown.
			const tab = this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session);
			if (!tab) return;
			if (tab.said) tab.said = undefined;
			// When it came, on the daemon's clock as a question's `when` is: what the turn asked before it, it answers.
			const at = Number(e.ts) || Date.now();
			if (isOwnerQuestionReply(p)) {
				tab.steeredOwnerReplies.set(Number(p.by), { into: Number(p.task), at });
			}
			if (tab.roots.has(p.by)) {
				// Ours, whose request came back first: it had only the page's clock until now.
				const it = tab.items.findLast((x): x is Of<"user"> => x.t === "user" && x.steer?.task === Number(p.by));
				if (it?.steer) ((it.steer.at = at), it.v++, this.dirty.add(tab));
				return;
			}
			tab.roots.add(p.by);
			const i = tab.awaiting.findIndex((x) => ownMessage(p.prompt, x));
			const steer: Steer = { task: Number(p.by), into: Number(p.task), at };
			if (i >= 0) {
				// Ours: the bubble on screen gets its line now, before the answer to the request comes, and waits until read.
				const text = tab.awaiting.splice(i, 1)[0];
				const mine = tab.items.findLast((it): it is Of<"user"> => it.t === "user" && said(it) === text && !it.steer && it.task === undefined);
				if (mine) ((mine.steer = steer), mine.v++, this.waitAs(tab, mine, steer.task));
			} else {
				const images = Array.from({ length: Number(p.images ?? 0) }, (_, n) => ({ name: `picture ${n + 1}`, url: media.task(Number(p.by), n) }));
				if (p.kind === "prompt") {
					const waits = tab.running.has(steer.into) ? { waits: steer.task } : {};
					const ot = ownerText(p);
					tab.add({ t: "user", ...ot, ...(images.length ? { images } : {}), from: "elsewhere", steer, ...waits });
					if (ot.text) this.readAloudHooks?.onRemoteUserMessage(tab, ot.text, undefined);
				} else if (p.kind === "event") {
					this.endWork(tab);
					const rawPrompt = String(p.prompt ?? "");
					tab.add({ t: "event", task: Number(p.by) || undefined, label: eventLabel(p.label, rawPrompt), body: eventBody(rawPrompt), steered: true, at });
					for (const img of images) tab.add({ t: "media", kind: "image", ...img });
				} else if (p.kind === "notify") {
					this.endWork(tab);
					if (!isGoalRound(p.kind, p.label)) tab.add({ ...pineNote(p.label, p.body), steered: true, at });
					for (const img of images) tab.add({ t: "media", kind: "image", ...img });
				} else {
					this.endWork(tab);
					const ot = ownerText(p);
					tab.add({ t: "user", ...ot, ...(images.length ? { images } : {}), from: p.kind });
					if (ot.text) this.readAloudHooks?.onRemoteUserMessage(tab, ot.text, remoteSender(p));
				}
			}
			this.dirty.add(tab);
			return;
		}

		if (kind === "started" && isConversationTurn(p)) {
			if (typeof p.agent === "string" && typeof p.session === "string" && p.session.startsWith("_t")) {
				const eKey = `${p.agent}:${p.session}`;
				const prev = this.ephemeralMeta.get(eKey);
				const ts = Number(e.ts) || Date.now();
				this.ephemeralMeta.set(eKey, {
					origin: prev?.origin ?? describeEphemeral({ kind: typeof p.kind === "string" ? p.kind : undefined, prompt: typeof p.prompt === "string" ? p.prompt : undefined, meta: { label: typeof p.label === "string" ? p.label : undefined, chain: Array.isArray(p.chain) ? p.chain : undefined } }),
					last: Math.max(prev?.last ?? 0, ts),
					tasks: (prev?.tasks ?? 0) + 1,
				});
			}
			// A top-level turn (or a message sent from another conversation into this one): shown in the target tab.
			const own = p.depth === 0 ? (this.tabFor(p) ?? this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session)) : this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent && t.session === p.session);
			const caller = (p.depth ?? 0) > 0 ? this.tabFor(p) : undefined;
			if (!own) {
				if (p.depth === 0) {
					// An event woke the agent in a conversation nobody is looking at: say so where that agent is on screen.
					const home = p.kind === "event" ? this.tabs.find((t) => t.kind === "chat" && t.agent === p.agent) : undefined;
					if (home && allow(home)) {
						home.note(`An event woke ${p.agent} in the conversation ${p.session}.`, "warn", { action: { label: "Open", run: () => void this.openTab(p.agent, String(p.session)) } });
						this.dirty.add(home);
					}
				}
				void this.refreshConversations(p.agent);
			} else if (allow(own)) {
				const i = own.awaiting.findIndex((x) => ownMessage(p.prompt, x));
				// Its turn has started: what waited as it goes into the conversation, below the work it waited for.
				this.unwaitTask(own, Number(p.task));
				if (i >= 0) {
					const text = own.awaiting.splice(i, 1)[0];
					// It started before the answer to its request came (the work before it ended meanwhile).
					const mine = own.items.find((it): it is Of<"user"> => it.t === "user" && it.waits === true && said(it) === text);
					if (mine) this.unwait(own, mine);
					// It waited behind work that was just stopped: the next stop is not meant for it.
					if (own.stopped && own.stopped.waiting > 0 && Date.now() - own.stopped.at < STOP_GRACE) {
						own.stopped.waiting--;
						own.stopped.spared.add(p.task);
					}
				} else if (p.compact) {
					own.add({ t: "compact", task: Number(p.task), status: "running", text: "Shortening the conversation: the earlier part becomes a summary…" });
				} else if (p.requeued) {
					// An unread steered message was requeued when its turn ended: promote its bubble to the new task so it lands above its own answer without doubling.
					const from = typeof p.requeuedFrom === "number" ? p.requeuedFrom : undefined;
					const mine =
						(from !== undefined ? own.items.find((it): it is Of<"user"> => it.t === "user" && it.steer?.task === from) : undefined) ??
						own.items.find((it): it is Of<"user"> => it.t === "user" && Boolean(it.waits) && Boolean(it.steer) && !it.steer?.read && ownMessage(p.prompt, said(it)));
					if (mine) {
						const oldId = mine.steer?.task;
						if (oldId !== undefined) own.steeredOwnerReplies.delete(oldId);
						mine.steer = undefined;
						mine.task = Number(p.task);
						if (mine.images?.length && oldId !== undefined) {
							const oldPrefix = `/tasks/${oldId}/images/`;
							mine.images = mine.images.map((img, n) => (img.url.includes(oldPrefix) ? { ...img, url: media.task(Number(p.task), n) } : img));
						}
						mine.v++;
						this.unwait(own, mine);
					}
					if (p.kind === "prompt" && own.stopped && Date.now() - own.stopped.at < STOP_GRACE) own.stopped.spared.add(p.task);
				} else if (!own.roots.has(p.task)) {
					// What came with it and was not typed here: a photo sent on Telegram, a picture a camera saved, or a message from another conversation.
					const images = Array.from({ length: Number(p.images ?? 0) }, (_, n) => ({ name: `picture ${n + 1}`, url: media.task(p.task, n) }));
					if (p.kind === "event") {
						const rawPrompt = String(p.prompt ?? "");
						own.add({ t: "event", task: Number(p.task) || undefined, label: eventLabel(p.label, rawPrompt), body: eventBody(rawPrompt), at: Number(e.ts) || Date.now() });
						for (const img of images) own.add({ t: "media", kind: "image", ...img });
					} else if (p.kind === "notify") {
						// A round of a goal was announced by the goal's own line; its text is the same every round.
						if (isRestartContinue(p.kind, p.label)) own.note("↻ Continued after restart", "muted");
						else if (!isGoalRound(p.kind, p.label)) own.add({ ...pineNote(p.label, p.body), at: Number(e.ts) || Date.now() });
						if (!isRestartContinue(p.kind, p.label)) for (const img of images) own.add({ t: "media", kind: "image", ...img });
					} else {
						const ot = ownerText(p);
						own.add({ t: "user", ...ot, ...(images.length ? { images } : {}), from: p.kind === "prompt" ? "elsewhere" : p.kind === "thread" ? threadFrom(p.from, p.agent) : p.kind });
						if (ot.text) this.readAloudHooks?.onRemoteUserMessage(own, ot.text, remoteSender(p));
					}
				}
				own.roots.add(p.task);
				if (isOwnerQuestionReply(p)) own.ownerTurns.add(p.task);
				own.running.add(p.task);
				if (own.unread) own.unread = false;
				if (own.running.size === 1) {
					own.startedAt = Date.now();
					own.toolCalls = 0;
					own.tokens = { input: 0, output: 0, cached: 0, reasoning: 0 };
				}
				this.dirty.add(own).add(this);
			}
			// If another conversation is waiting on this thread message, show the child row in the caller tab too.
			if (caller && caller !== own && allow(caller)) this.live(caller, kind, p, p.depth ?? 0);
			return;
		}
		// A message sent to another conversation runs live in that conversation's own tab (depth 0) AND as a child in the caller tab (depth > 0).
		// Completed shared-room replies (`postRoomAgentTurn`) publish `done` with `responder` without a prior `started` event, so attach them directly to the matching open tab.
		const own = this.tabs.find(
			(t) =>
				t.kind === "chat" &&
				t.agent === p.agent &&
				t.session === p.session &&
				(t.roots.has(p.task) || (kind === "done" && Boolean(p.responder))),
		);
		if (own && allow(own)) {
			if (kind === "done" && p.responder) own.roots.add(p.task);
			this.live(own, kind, p, 0);
		} else if (!own && (kind === "done" || kind === "failed") && isConversationTurn(p)) void this.refreshConversations(p.agent);
		const caller = this.tabFor(p);
		if (caller && caller !== own && allow(caller)) this.live(caller, kind, p, p.depth ?? 0);
	}

	/**
	 * A conversation was changed by another hand than this window's: the main agent opened or
	 * closed a tab, renamed a conversation, removed or pinned one, or it was given another folder
	 * or a worktree in a terminal UI. The tabs follow. A tab that is opened this way never takes
	 * the place of the one the owner is in.
	 */
	private async followed(p: any): Promise<void> {
		const agent = String(p.agent ?? "");
		const session = String(p.session ?? "");
		const showing = this.tabs.filter((t) => t.kind === "chat" && t.agent === agent && t.session === session);
		if (p.change === "open") {
			if (!showing.length) await this.openTab(agent, session || "main", false);
		} else if (p.change === "close") {
			for (const t of showing) this.closeTab(t);
		} else if (p.change === "rename" && typeof p.to === "string") {
			this.remapConversationKey(`${agent}:${session}`, `${agent}:${p.to}`);
			if (this.conversationPreviews.delete(`${agent}:${session}`)) PREVIEWS.touch();
			for (const t of showing) ((t.session = p.to), t.touch());
			if (showing.length) this.saveTabs();
			const tasks = this.busy.get(`${agent}:${session}`);
			if (tasks) this.busy.delete(`${agent}:${session}`), this.busy.set(`${agent}:${p.to}`, new Set([...(this.busy.get(`${agent}:${p.to}`) ?? []), ...tasks]));
			const since = this.busySince.get(`${agent}:${session}`);
			if (since !== undefined) {
				this.busySince.delete(`${agent}:${session}`);
				this.busySince.set(`${agent}:${p.to}`, since);
			}
			const queued = this.queued.get(`${agent}:${session}`);
			if (queued) {
				this.queued.delete(`${agent}:${session}`);
				const target = this.queued.get(`${agent}:${p.to}`) ?? new Map<number, QueuedTask>();
				for (const [id, q] of queued) target.set(id, { ...q, session: p.to });
				this.queued.set(`${agent}:${p.to}`, target);
			}
			for (const sub of this.subtasks.values()) {
				if (sub.origin.agent === agent && sub.origin.session === session) sub.origin = { agent, session: p.to };
			}
			const ended = this.ended.get(`${agent}:${session}`);
			if (ended) this.ended.delete(`${agent}:${session}`), this.ended.set(`${agent}:${p.to}`, ended);
			const pendingView = this.pendingCodeViews.get(`${agent}:${session}`);
			if (pendingView) this.pendingCodeViews.delete(`${agent}:${session}`), this.pendingCodeViews.set(`${agent}:${p.to}`, pendingView);
			const bg = this.backgrounds.get(`${agent}:${session}`);
			if (bg) {
				this.backgrounds.delete(`${agent}:${session}`);
				this.backgrounds.set(`${agent}:${p.to}`, bg.map((j) => ({ ...j, session: p.to })));
				this.backgroundsV++;
			}
			void this.refreshZones();
			void this.refreshTaints();
		} else if (p.change === "remove") {
			const key = `${agent}:${session}`;
			this.pendingCodeViews.delete(key);
			if (this.backgrounds.delete(key)) this.backgroundsV++;
			const queue = this.ownRemoves.get(key);
			const mark = queue?.shift();
			if (queue && !queue.length) this.ownRemoves.delete(key);
			this.dropTabs(agent, session, mark);
		}
		// Its folder was changed, or a worktree made or discarded, elsewhere (a terminal UI): the chip and the side bar say where it works now.
		else if (p.change === "folder") {
			const key = `${agent}:${session}`;
			if ((this.ownFolderEvents.get(key) ?? 0) > 0) {
				this.bumpOwnFolder(key, -1);
				return;
			}
			return void (await this.followWorktree(agent, session), this.touch());
		}
		else if (p.change === "model") return void (await this.followModel(agent, session), this.touch());
		else if (p.change === "thinking") return void (await this.followThinking(agent, session), this.touch());
		else if (p.change === "mode") return void (await this.followMode(agent, session), this.touch());
		else if (p.change === "nudge") return void (await this.followNudge(agent, session), this.touch());
		else if (p.change === "taint") return void (await this.refreshTaints());
		else if (p.change === "zone") {
			await this.refreshZones();
			if (agent) void this.refreshConversations(agent);
			return;
		}
		void this.refreshConversations(agent || undefined);
		this.touch();
	}

	private swarmEvent(p: any): void {
		const key = `${p.agent}:${p.session}`;
		const active = p.status === "active";
		if (active) this.ended.delete(key);
		else if (p.event !== "cleared") {
			const front = this.active?.kind === "chat" && this.active.agent === p.agent && this.active.session === p.session;
			if (!front) this.ended.set(key, this.ended.get(key) === "failed" ? "failed" : "unread");
		}
		for (const tab of this.tabs) {
			if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session) continue;
			tab.swarm = p.event === "cleared" ? undefined : (p as SwarmInfo);
			const prev = p.event === "started" ? tab.items.findLast((i) => i.t === "swarm") : undefined;
			if (prev && prev.t === "swarm" && prev.full && prev.swarm.objective === p.objective && prev.swarm.status === "active") {
				prev.swarm = p as SwarmInfo;
				prev.v++;
			} else {
				tab.add({ t: "swarm", swarm: p as SwarmInfo });
			}
			if (active) tab.unread = false;
			else if (tab !== this.active && p.event !== "cleared") tab.unread = true;
			this.dirty.add(tab).add(this);
		}
		if (active || p.event !== "cleared") this.dirty.add(this);
	}

	private goalEvent(p: any): void {
		const key = `${p.agent}:${p.session}`;
		const active = p.status === "active";
		if (active) this.ended.delete(key);
		else if (p.event !== "cleared") {
			const front = this.active?.kind === "chat" && this.active.agent === p.agent && this.active.session === p.session;
			if (!front) this.ended.set(key, this.ended.get(key) === "failed" ? "failed" : "unread");
		}
		for (const tab of this.tabs) {
			if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session) continue;
			tab.goal = p.event === "cleared" ? undefined : (p as GoalInfo);
			tab.add({ t: "goal", goal: p as GoalInfo });
			if (active) tab.unread = false;
			else if (tab !== this.active && p.event !== "cleared") tab.unread = true;
			this.dirty.add(tab).add(this);
		}
		if (active || p.event !== "cleared") this.dirty.add(this);
	}

	private btwEvent(p: any): void {
		const id = typeof p?.id === "string" ? p.id : "";
		if (!id) return;
		const phase = String(p.phase ?? "");
		for (const tab of this.tabs) {
			if (tab.kind !== "chat" || tab.agent !== p.agent || tab.session !== p.session) continue;
			if (phase === "start") {
				let it = tab.items.findLast((x): x is Of<"btw"> => x.t === "btw" && x.btwId === id);
				if (!it) {
					const q = String(p.question ?? "");
					it = tab.items.findLast((x): x is Of<"btw"> => x.t === "btw" && !x.btwId && x.live && x.question === q);
					if (it) it.btwId = id;
					else it = tab.add({ t: "btw", btwId: id, question: q, text: "", live: true, at: Number(p.at) || Date.now() });
				}
				if (typeof p.model === "string") it.model = p.model;
				it.v++;
				this.dirty.add(tab);
			} else if (phase === "delta") {
				const it = tab.items.findLast((x): x is Of<"btw"> => x.t === "btw" && x.btwId === id);
				if (!it || typeof p.text !== "string") continue;
				it.text += p.text;
				it.v++;
				this.streamDirty.add(tab.streamModel);
			} else if (phase === "done") {
				let it = tab.items.findLast((x): x is Of<"btw"> => x.t === "btw" && x.btwId === id);
				const final = typeof p.text === "string" && p.text ? p.text : it?.text ?? "";
				if (!it) {
					it = tab.add({ t: "btw", btwId: id, question: String(p.question ?? ""), text: final, live: false, ...(typeof p.model === "string" ? { model: p.model } : {}), at: Number(p.at) || Date.now() });
				} else {
					it.text = final;
					it.live = false;
					if (typeof p.model === "string") it.model = p.model;
					it.v++;
				}
				this.dirty.add(tab);
			} else if (phase === "error") {
				const it = tab.items.findLast((x): x is Of<"btw"> => x.t === "btw" && x.btwId === id);
				const msg = p.aborted ? "Cancelled." : String(p.error ?? "Could not answer.");
				if (it) {
					it.live = false;
					it.error = msg;
					it.v++;
					this.dirty.add(tab);
				} else if (!p.aborted) {
					tab.add({ t: "btw", btwId: id, question: String(p.question ?? ""), text: "", live: false, error: msg, at: Number(p.at) || Date.now() });
					this.dirty.add(tab);
				}
			}
		}
	}

	/** The work of the turn that is going on: one block for as long as nothing else comes in between. */
	private workOf(tab: Tab, at = Date.now()): Of<"work"> {
		if (tab.work && tab.tail === tab.work) return tab.work;
		this.endWork(tab, at);
		tab.work = tab.add({ t: "work", parts: [], done: false, startedAt: at });
		return tab.work;
	}

	private endWork(tab: Tab, at = Date.now()): void {
		if (tab.work) {
			tab.work.done = true;
			tab.work.ms = Math.max(0, at - tab.work.startedAt);
			tab.work.v++;
		}
		tab.work = tab.said = undefined;
	}

	/** Something an agent did on the way to its answer joins the turn's work. */
	private did(tab: Tab, part: Part, at = Date.now()): void {
		const work = this.workOf(tab, at);
		work.parts.push(part);
		this.holders.set(part, work);
		work.v++;
	}

	/**
	 * The group of work each line stands in. A line can change after its group was closed (an approval or the
	 * list of steps came between a call and its end), and it is that group that has to be drawn again, not the
	 * tab's current one: a call would go on pulsing after it ended.
	 */
	private holders = new WeakMap<Part, Of<"work">>();
	private redraw(part: Part | undefined): void {
		const work = part && this.holders.get(part);
		if (work) work.v++;
	}

	/** A task goes on working after it wrote something: those words were not its answer, and join the work. */
	private foldWords(tab: Tab, task: number, at = Date.now()): void {
		const said = tab.said;
		if ((tab.kind !== "chat" && tab.kind !== "task") || said?.task !== task) return;
		tab.said = undefined;
		// Only where nothing came after them.
		if (tab.tail !== said.item) return;
		tab.remove(said.item);
		tab.answers.delete(task);
		tab.streamed.delete(task);
		if (said.item.text.trim()) this.did(tab, { p: "words", text: said.item.text }, at);
	}

	private endAnswer(tab: Tab, task: number, at = Date.now()): void {
		const item = tab.answers.get(task);
		if (item) {
			item.live = false;
			item.at ??= at;
			item.v++;
		}
		tab.answers.delete(task);
	}

	private endThought(tab: Tab, task: number, ms?: number, at = Date.now()): void {
		const part = tab.thoughts.get(task);
		if (!part) return;
		part.done = true;
		part.ms = ms ?? Math.max(0, at - part.startedAt);
		tab.lastThought = { task, part };
		tab.thoughts.delete(task);
		this.redraw(part);
	}

	private showSteps(tab: Tab, task: number, items: Todo[], at = Date.now()): void {
		if (!items.length) return void (tab.steps = undefined);
		if (tab.steps?.task === task && tab.items.includes(tab.steps)) {
			tab.steps.items = items;
			tab.steps.v++;
		} else {
			this.endWork(tab, at);
			tab.steps = tab.add({ t: "steps", task, items });
		}
	}

	private takeStats(tab: Tab, stats: Stats | undefined): void {
		if (!stats) return;
		if (stats.context?.percent !== undefined) tab.context = stats.context.percent;
		if (stats.context?.tokens !== undefined) tab.contextTokens = stats.context.tokens;
		if (stats.context?.window) tab.contextWindow = stats.context.window;
		if (stats.cost) tab.cost = stats.cost;
		if (stats.input || stats.output || stats.cached || stats.reasoning) {
			tab.tokens = { input: stats.input, output: stats.output, cached: stats.cached ?? 0, reasoning: stats.reasoning ?? 0 };
		}
		const total = stats.input + (stats.cached ?? 0);
		// Shown once the server has reported cached input at least once; a permanent "0%" would say something that is not known.
		if (total > 0 && (stats.cached || tab.cacheShare !== undefined)) tab.cacheShare = Math.round((100 * (stats.cached ?? 0)) / total);
		const speed = speedOf(stats.timing);
		if (speed.read || speed.write) tab.speed = speed;
	}

	/** Syncs a task's agent instruction-file updates into inline cards (or buffers them until the turn settles). */
	private applyInstructionUpdates(tab: Tab, task: number, agent: string, updates: MemoryUpdate[], settle = false): void {
		const existing = tab.items.filter((it): it is Of<"memory"> => it.t === "memory" && it.task === task);
		if (!updates.length) {
			tab.memoryUpdatesByTask.delete(task);
			if (existing.length) {
				for (const item of existing) tab.remove(item);
				this.dirty.add(tab);
			}
			return;
		}
		const byKey = new Map(existing.map((it) => [instructionUpdateKey(it.update), it]));
		const nextKeys = new Set(updates.map((u) => instructionUpdateKey(u)));
		let changed = false;
		for (const item of existing) {
			if (!nextKeys.has(instructionUpdateKey(item.update))) {
				tab.remove(item);
				changed = true;
			}
		}
		const alreadySettled = existing.length > 0 && !tab.running.has(task);
		if (settle || alreadySettled) {
			tab.memoryUpdatesByTask.delete(task);
			for (const update of updates) {
				const found = byKey.get(instructionUpdateKey(update));
				if (found) {
					found.update = update;
					found.v++;
				} else {
					tab.add({ t: "memory", task, agent, update });
				}
				changed = true;
			}
		} else {
			for (const update of updates) {
				const found = byKey.get(instructionUpdateKey(update));
				if (found) {
					found.update = update;
					found.v++;
					changed = true;
				}
			}
			tab.memoryUpdatesByTask.set(task, updates);
		}
		if (changed) this.dirty.add(tab);
	}

	/** Replay one buffered event from `GET /agents/<id>/live` into a tab catching up mid-turn. */
	private replayLive(tab: Tab, e: PineEvent, beforeBySteer?: Map<number, string>): void {
		const p = (e.payload ?? {}) as any;
		const kind = e.topic.split("/")[2];
		if (!kind) return;
		const ts = typeof e.ts === "number" && e.ts > 0 ? e.ts : Date.now();
		if (kind === "read") {
			const by = Number(p.by);
			const it = tab.items.findLast((x): x is Of<"user"> => x.t === "user" && x.steer?.task === by);
			if (!it?.steer) return;
			const into = Number(p.task);
			const readAt = Number(p.at) || ts;
			this.endThought(tab, into, undefined, ts);
			this.endAnswer(tab, into, readAt);
			this.endWork(tab, ts);
			tab.streamed.delete(into);
			const before = beforeBySteer?.get(by);
			if (before && !silent(before) && !(tab.tail?.t === "answer" && tab.tail.text.trim() === before.trim())) {
				tab.lastAnswer = before;
				tab.add({ t: "answer", task: into, agent: tab.agent, text: before, live: false, at: readAt });
			}
			it.steer.read = readAt;
			if (it.waits) this.unwait(tab, it);
			else it.v++;
			return;
		}
		const task = Number(p.task);
		const own = tab.roots.has(task);
		if (kind === "started" && own) return;
		const depth = own ? 0 : Math.max(1, Number(p.depth ?? 1));
		this.live(tab, kind, p, depth, { replay: true, ts });
	}

	/** One live event of a task in a tab. `depth` is counted from what the tab shows: 0 is its own task. */
	private live(tab: Tab, kind: string, p: any, depth: number, opts?: { replay?: boolean; ts?: number }): void {
		// Child prose is visible only in its own tab. Don't invalidate the parent on every token.
		if (depth > 0 && (kind === "delta" || kind === "thinking" || kind === "todos")) return;
		if (kind === "speed") {
			const s = p.speed as Speed | undefined;
			if (!s || (!s.read && !s.write)) return;
			if (depth > 0) {
				const child = tab.children.get(p.task);
				if (child) {
					child.speed = { ...child.speed, ...(s.read ? { read: s.read } : {}), ...(s.write ? { write: s.write } : {}) };
					this.dirty.add(tab);
					this.dirty.add(this);
				}
			} else {
				tab.speed = { ...tab.speed, ...(s.read ? { read: s.read } : {}), ...(s.write ? { write: s.write } : {}) };
				this.dirty.add(tab);
				this.dirty.add(this);
			}
			return;
		}
		if (depth > 0 && kind === "message") {
			const child = tab.children.get(p.task);
			if (child && p.speed && (p.speed.read || p.speed.write)) {
				child.speed = {
					...(p.speed.read ? { read: p.speed.read } : child.speed?.read ? { read: child.speed.read } : {}),
					...(p.speed.write ? { write: p.speed.write } : child.speed?.write ? { write: child.speed.write } : {}),
				};
				this.dirty.add(tab);
				this.dirty.add(this);
			}
			return;
		}
		const replay = opts?.replay === true;
		const at = opts?.ts ?? Date.now();
		// Fast path: steady-state streaming text deltas only touch `tab.streamModel` (frame-coalesced) so only the single active row re-renders.
		if (!replay && kind === "delta" && depth === 0 && !tab.thinking && !tab.thoughts.has(p.task)) {
			const existing = tab.answers.get(p.task);
			if (existing) {
				existing.text += p.text;
				existing.v++;
				if (typeof p.text === "string") this.readAloudHooks?.onDelta(tab, p.task, p.text);
				this.streamDirty.add(tab.streamModel);
				return;
			}
		}
		if (!replay && kind === "thinking" && p.phase !== "end" && depth === 0 && tab.thinking && p.text) {
			const existing = tab.thoughts.get(p.task);
			if (existing) {
				existing.text += p.text;
				this.redraw(existing);
				this.streamDirty.add(tab.streamModel);
				return;
			}
		}
		this.dirty.add(tab);
		switch (kind) {
			case "started": {
				if (depth <= 0) {
					if (!replay && !tab.computerUse && tab.computerPreviewApp) {
						tab.computerPreviewApp = undefined;
						tab.computerPreviewHidden = false;
					}
					tab.running.add(p.task);
					if (p.silentStart === true) tab.silentRunning.add(p.task);
					tab.startedAt = at;
					if (tab.kind === "task") {
						if (typeof p.model === "string") tab.model = p.model;
						if (typeof p.thinking === "string") tab.reasoning = p.thinking;
					}
					if (tab.suggestedReply !== undefined) {
						tab.suggestedReply = undefined;
						tab.touch();
					}
					if (tab.unread) {
						tab.unread = false;
						this.dirty.add(this);
					}
					if (tab.steps) tab.steps.v++; // its step in work is at work again
					break;
				}
				const part: Extract<Part, { p: "child" }> = {
					p: "child",
					task: p.task,
					agent: p.agent,
					kind: p.kind,
					label: short(oneLine(String(p.label ?? p.prompt ?? "")), 120),
					model: typeof p.model === "string" ? p.model : undefined,
					thinking: typeof p.thinking === "string" ? p.thinking : undefined,
					status: "run",
					depth,
					startedAt: at,
					tools: 0,
					failed: 0,
				};
				tab.children.set(p.task, { agent: p.agent, kind: p.kind, label: short(oneLine(String(p.label ?? p.prompt ?? "")), 60), running: true, parent: typeof p.parent === "number" ? p.parent : undefined, part, calls: new Set() });
				if (tab.steps) tab.steps.v++;
				this.did(tab, part, at);
				break;
			}
			case "thinking": {
				if (p.phase === "end") {
					tab.thinking = false;
					this.endThought(tab, p.task, p.ms, at);
					break;
				}
				tab.thinking = true;
				if (!p.text) break;
				let thought = tab.thoughts.get(p.task);
				if (!thought) {
					this.foldWords(tab, p.task, at);
					thought = { p: "thought", text: "", done: false, startedAt: at };
					tab.thoughts.set(p.task, thought);
					this.did(tab, thought, at);
				}
				thought.text += p.text;
				this.redraw(thought);
				break;
			}
			case "todos":
				this.showSteps(tab, p.task, Array.isArray(p.items) ? p.items : [], at);
				break;
			case "design_touch": {
				if (depth > 0) break;
				const touches = Array.isArray(p.touches) ? (p.touches as DesignTouch[]) : [];
				if (!touches.length) break;
				tab.designTouchesByTask.set(p.task, touches);
				const ans = tab.answers.get(p.task) ?? (tab.said?.task === p.task ? tab.said?.item : undefined);
				if (ans) {
					ans.designTouches = touches;
					ans.v++;
				}
				break;
			}
			case "memory_update": {
				if (depth > 0) break;
				const updates = Array.isArray(p.instructionUpdates)
					? (p.instructionUpdates as MemoryUpdate[])
					: p.memoryUpdate
						? [p.memoryUpdate as MemoryUpdate]
						: [];
				this.applyInstructionUpdates(tab, Number(p.task), p.agent ?? tab.agent, updates, false);
				break;
			}
			case "delta": {
				tab.silentRunning.delete(p.task);
				tab.thinking = false;
				this.endThought(tab, p.task, undefined, at);
				let item = tab.answers.get(p.task);
				if (!item) {
					const touches = tab.designTouchesByTask.get(p.task);
					item = tab.add({ t: "answer", task: p.task, agent: p.agent ?? tab.agent, text: "", live: true, ...(touches?.length ? { designTouches: touches } : {}) });
					tab.answers.set(p.task, item);
					tab.said = { task: p.task, item };
				}
				item.text += p.text;
				item.v++;
				if (!replay && depth === 0 && typeof p.text === "string") this.readAloudHooks?.onDelta(tab, p.task, p.text);
				break;
			}
			case "message": {
				this.endThought(tab, p.task, undefined, at);
				const item = tab.answers.get(p.task);
				if (item) {
					tab.lastAnswer = item.text;
					tab.streamed.add(p.task);
					// A sound that arrives while you are looking is played; one from earlier waits for a click.
					if (!replay && tab === this.active) item.arrived = { heard: false };
				}
				this.endAnswer(tab, p.task, at);
				if (!replay && depth === 0) this.readAloudHooks?.onMessageEnd(tab, p.task, typeof p.stopReason === "string" ? p.stopReason : undefined);
				// A finished reply (not accompanied by tool calls) closes prior work and stays an answer even if steered work continues.
				if (typeof p.stopReason === "string" && p.stopReason !== "toolUse") this.endWork(tab, at);
				tab.tokens = { input: p.input ?? 0, output: p.output ?? 0, cached: p.cached ?? 0, reasoning: p.reasoning ?? 0 };
				if (p.context?.percent !== undefined) tab.context = p.context.percent;
				if (p.context?.tokens !== undefined) tab.contextTokens = p.context.tokens;
				if (p.context?.window) tab.contextWindow = p.context.window;
				if (p.cost) tab.cost = p.cost;
				// Each answer says it again: one on a model without windows takes away what another provider said.
				tab.quota = p.quota;
				if (p.speed && (p.speed.read || p.speed.write)) tab.speed = p.speed;
				const ended = tab.lastThought;
				if (ended && ended.task === p.task) {
					ended.part.speed = speedText(p.speed);
					tab.lastThought = undefined;
					this.redraw(ended.part);
				}
				this.dirty.add(this);
				break;
			}
			case "tool": {
				tab.silentRunning.delete(p.task);
				if (depth > 0) {
					// A child's tool calls stay in its own task tab; here they only count on its row.
					const child = tab.children.get(p.task);
					const part = child?.part;
					if (child && part) {
						const call = String(p.call ?? "");
						if (p.phase === "start") {
							if (!call || !child.calls.has(call)) {
								if (call) child.calls.add(call);
								part.tools = (part.tools ?? 0) + 1;
							}
						} else {
							if (call && !child.calls.has(call)) {
								child.calls.add(call);
								part.tools = (part.tools ?? 0) + 1;
							}
							if (!p.ok) part.failed = (part.failed ?? 0) + 1;
						}
						this.redraw(part);
					}
					if (p.phase !== "start") tab.codeTick++;
					break;
				}
				tab.thinking = false;
				this.endThought(tab, p.task, undefined, at);
				this.endAnswer(tab, p.task, at);
				tab.streamed.delete(p.task);
				const key = `${p.task}:${p.call}`;
				if (p.phase === "start") {
					// The agent wants its owner to see the browser: it is a part of the side panel.
					if (!replay && /(^|_)browser_show$/.test(String(p.tool)) && depth === 0) {
						if (tab === this.codeTab) {
							this.pendingCodeViews.delete(tab.key);
							this.setCodeView("browser");
							this.open("code");
						} else {
							this.pendingCodeViews.set(tab.key, "browser");
						}
					}
					// A question to the owner is not work: it stands in the thread as what was asked, and prose
					// written right before it stays an answer rather than folding into work. What it asked comes
					// with the call's start or its end, whichever the daemon says it on; a call that failed gets
					// its line at its end.
					if (p.tool === "question" && depth === 0) {
						if (typeof p.asked?.question === "string") this.noteAsked(tab, p.task, p.asked, replay);
						break;
					}
					if (!replay && depth === 0 && tab.kind === "chat" && COMPUTER_USE_TOOL.test(String(p.tool))) {
						const toolName = String(p.tool);
						const subject = p.subject ? oneLine(String(p.subject)).slice(0, 60) : undefined;
						const app = subject || tab.computerUse?.app;
						const wholeScreen = /(^|__|_)app_screenshot$/.test(toolName) && !subject;
						const fg = COMPUTER_FOREGROUND_TOOL.test(toolName) || wholeScreen || this.platform !== "darwin";
						const mode: "background" | "foreground" = fg ? "foreground" : (tab.computerUse?.mode === "foreground" ? "foreground" : "background");
						tab.computerUse = { app, tool: toolName, since: tab.computerUse?.since ?? Date.now(), mode };
						if (app && !wholeScreen) tab.computerPreviewApp = app;
						this.dirty.add(this);
						this.syncComputerFloat();
					}
					tab.toolCalls++;
					if (depth === 0) this.foldWords(tab, p.task, at);
					const part: Extract<Part, { p: "tool" }> = { p: "tool", key, tool: p.tool, subject: p.subject ? short(oneLine(String(p.subject)), 200) : undefined, status: "run", depth };
					tab.tools.set(key, part);
					this.did(tab, part, at);
				} else {
					let part = tab.tools.get(key);
					// A question has no line of its own (above); one asked before this tab was opened is in the turn's record.
					if (!part && p.tool === "question" && depth === 0) {
						if (typeof p.asked?.question === "string") this.noteAsked(tab, p.task, p.asked, replay);
						if (p.asked || p.ok !== false) break;
					}
					// A call loaded from a running task's transcript before its end event arrived has no call id yet.
					if (!part && tab.work) {
						part = tab.work.parts.find(
							(x): x is Extract<Part, { p: "tool" }> => x.p === "tool" && x.status === "run" && x.key.startsWith("entry:") && x.tool === p.tool,
						);
					}
					// A call that began before this tab was opened has no line of its own yet.
					if (!part) {
						part = { p: "tool", key, tool: p.tool, subject: p.subject ? short(oneLine(String(p.subject)), 200) : undefined, status: "run", depth };
						this.did(tab, part, at);
					}
					part.status = p.ok ? "ok" : "fail";
					part.ms = p.ms;
					if (!p.ok) part.preview = short(oneLine(String(p.preview ?? "")), 240);
					if (p.ok && p.diff) part.diff = p.diff as ToolEditDiff;
					tab.tools.delete(key);
					this.redraw(part);
					const images = (p.images ?? []) as string[];
					if (images.length) {
						// A picture a tool returned is for the owner: it stands where it happened, not folded away.
						this.endWork(tab, at);
						for (const id of images) tab.add({ t: "media", kind: "image", name: `from ${p.tool}`, url: media.tool(id, tab.peerName) });
					}
					tab.codeTick++;
				}
				break;
			}
			case "done":
			case "failed": {
				if (depth > 0) {
					const child = tab.children.get(p.task);
					if (child) {
						child.running = false;
						child.speed = undefined;
						child.calls.clear();
						this.dirty.add(this);
						// AgentView shows the last eight. Older completed rows already live in the transcript.
						let older = tab.children.size - 8;
						for (const [id, entry] of tab.children) {
							if (older-- <= 0) break;
							if (!entry.running) tab.children.delete(id);
						}
					}
					const n = p.stats?.tools?.length ?? child?.part?.tools ?? 0;
					const what = childKind(p.kind ?? child?.kind ?? "task");
					const how = p.status === "done" ? `answered (${took(p.stats?.ms ?? 0)}${n ? `, ${plural(n, "tool call")}` : ""})` : `${p.status}${p.error ? `: ${p.error}` : ""}`;
					// (In whichever group it stands: an approval may have closed the one it was started in.)
					let part = child?.part;
					for (let i = tab.items.length - 1; i >= 0 && !part; i--) {
						const it = tab.items[i];
						if (it.t === "work") part = it.parts.find((x) => x.p === "child" && x.task === p.task) as Extract<Part, { p: "child" }> | undefined;
					}
					if (part) {
						part.status = p.status;
						part.how = how;
						part.tools = n;
						this.redraw(part);
					} else this.did(tab, { p: "child", task: p.task, agent: p.agent, kind: what, label: child?.label ?? "", status: p.status, how, tools: n, depth }, at);
					// A sub-agent that worked after its conversation's turn (the check of a swarm's answer, which pine starts
					// itself, or a pool's sub-agent that outlived the turn): no end of a turn follows that would close the group.
					if (!tab.busy && ![...tab.children.values()].some((c) => c.running)) {
						if (tab.steps) tab.steps.v++;
						this.endWork(tab, at);
					}
					break;
				}
				const item = tab.answers.get(p.task);
				this.endAnswer(tab, p.task, at);
				this.endThought(tab, p.task, undefined, at);
				// One that ended without starting (taken back, stopped while it waited) waits no more.
				this.unwaitTask(tab, Number(p.task));
				const wasSilentStart = tab.silentRunning.delete(p.task);
				tab.running.delete(p.task);
				if (!tab.busy && tab.computerUse) {
					tab.computerUse = undefined;
					this.computerFloatDismissed.delete(tab.key);
					this.syncComputerFloat();
				}
				// A step "in work" is at work only while the conversation is: stopped, it stands still.
				if (!tab.busy && tab.steps) tab.steps.v++;
				tab.thinking = false;
				if (!tab.busy) this.endWork(tab, at);
				this.takeStats(tab, p.stats);
				tab.programsWatchUntil = Date.now() + 6000;
				if (tab === this.active) void this.pollPrograms();
				const rawAnswer = typeof p.text === "string" && p.text.trim() ? p.text : item?.text || (tab.said?.task === p.task ? tab.said?.item.text : "") || "";
				const isSilent = p.status === "done" && (silent(rawAnswer) || (wasSilentStart && !rawAnswer.trim()));
				if (p.kind !== "thread" && p.status !== "cancelled" && !tab.busy && !isSilent) {
					const n = formatDoneNotification(tab.agent, String(p.status ?? ""), rawAnswer, typeof p.error === "string" ? p.error : undefined, this.notificationContext(tab));
					this.attention(n.title, n.body, tab, n.options, tab.agent);
				}
				const compactItem = tab.items.findLast((it): it is Of<"compact"> => it.t === "compact" && it.task === p.task);
				if (compactItem || p.compact) {
					const c: CompactionMeta | undefined = p.compaction && typeof p.compaction.summary === "string" ? p.compaction : undefined;
					const status = p.status === "done" ? "done" : p.status === "cancelled" ? "cancelled" : "failed";
					const parsed = !c && status === "done" ? parseCompactionTokens(typeof p.text === "string" ? p.text : undefined) : undefined;
					const text = status === "done"
						? (typeof p.text === "string" && p.text ? p.text : "The earlier part of the conversation was summarised.")
						: `Shortening the conversation: ${p.status}${p.error ? ` (${p.error})` : ""}`;
					const tokensBefore = c?.tokensBefore ?? parsed?.tokensBefore;
					const tokensAfter = c?.tokensAfter ?? parsed?.tokensAfter;
					const hasSummary = Boolean(c?.summary) || (status === "done" && Boolean(parsed));
					if (compactItem) {
						compactItem.status = status;
						compactItem.text = text;
						compactItem.summary = c?.summary;
						compactItem.tokensBefore = tokensBefore;
						compactItem.tokensAfter = tokensAfter;
						compactItem.hasSummary = hasSummary;
						compactItem.error = typeof p.error === "string" ? p.error : undefined;
						compactItem.v++;
					} else {
						tab.add({ t: "compact", task: p.task, status, text, summary: c?.summary, tokensBefore, tokensAfter, hasSummary, error: typeof p.error === "string" ? p.error : undefined });
					}
					tab.suggestedReply = undefined;
				} else if (p.status === "done") {
					// Streaming normally showed the answer already; this covers a missed stream.
					const touches = Array.isArray(p.designTouches) && p.designTouches.length
						? (p.designTouches as DesignTouch[])
						: tab.designTouchesByTask.get(p.task);
					tab.designTouchesByTask.delete(p.task);
					if (p.text && !silent(p.text)) tab.lastAnswer = p.text;
					const targetAnswer =
						item ??
						(tab.said?.task === p.task ? tab.said?.item : undefined) ??
						tab.items.findLast((it): it is Of<"answer"> => it.t === "answer" && it.task === p.task);
					const responder = p.responder && typeof p.responder === "object" ? (p.responder as ChatParticipantMeta) : undefined;
					const toolImages = Array.isArray(p.toolImages)
						? (p.toolImages as unknown[])
								.filter((id): id is string => typeof id === "string" && id.length > 0)
								.map((id, i) => ({ name: `generated image ${i + 1}`, url: media.tool(id, tab.peerName) }))
						: [];
					const artifacts = Array.isArray(p.artifacts) && p.artifacts.length ? (p.artifacts as ConversationArtifactMeta[]) : [];
					if (targetAnswer) {
						if (touches?.length) targetAnswer.designTouches = touches;
						if (toolImages.length) targetAnswer.images = toolImages;
						if (artifacts.length) targetAnswer.artifacts = artifacts;
						if (p.stats) targetAnswer.stats = p.stats;
						if (responder) {
							targetAnswer.responder = responder;
							targetAnswer.agent = responder.name;
						}
						if (touches?.length || responder || toolImages.length || artifacts.length || p.stats) {
							targetAnswer.v++;
							this.dirty.add(tab);
						}
					}
					const hasText = Boolean(p.text && !silent(p.text));
					if (!targetAnswer && !tab.streamed.has(p.task) && (hasText || toolImages.length > 0 || artifacts.length > 0)) {
						tab.add({ t: "answer", task: p.task, agent: responder?.name ?? p.agent ?? tab.agent, text: hasText ? p.text : "", live: false, ...(responder ? { responder } : {}), ...(toolImages.length ? { images: toolImages } : {}), ...(artifacts.length ? { artifacts } : {}), ...(touches?.length ? { designTouches: touches } : {}), ...(p.stats ? { stats: p.stats } : {}), at, ...(tab === this.active ? { arrived: { heard: false } } : {}) });
						if (!replay && depth === 0 && hasText) this.readAloudHooks?.onDelta(tab, p.task, p.text);
					}
					const settledUpdates =
						(Array.isArray(p.instructionUpdates) && p.instructionUpdates.length
							? (p.instructionUpdates as MemoryUpdate[])
							: p.memoryUpdate
								? [p.memoryUpdate as MemoryUpdate]
								: tab.memoryUpdatesByTask.get(p.task)) ?? [];
					if (settledUpdates.length) this.applyInstructionUpdates(tab, p.task, p.agent ?? tab.agent, settledUpdates, true);
					tab.suggestedReply = !tab.busy && !tab.isQueued && typeof p.suggestedReply === "string" && p.suggestedReply ? p.suggestedReply : undefined;
				} else if (p.status === "cancelled") {
					tab.designTouchesByTask.delete(p.task);
					tab.suggestedReply = undefined;
					tab.note("Stopped");
					const settledUpdates =
						(Array.isArray(p.instructionUpdates) && p.instructionUpdates.length
							? (p.instructionUpdates as MemoryUpdate[])
							: p.memoryUpdate
								? [p.memoryUpdate as MemoryUpdate]
								: tab.memoryUpdatesByTask.get(p.task)) ?? [];
					if (settledUpdates.length) this.applyInstructionUpdates(tab, p.task, p.agent ?? tab.agent, settledUpdates, true);
				} else if (p.status === "failed") {
					tab.designTouchesByTask.delete(p.task);
					tab.suggestedReply = undefined;
					if (p.willResume) tab.note("Interrupted by restart — continuing…", "muted");
					else this.failed(tab, p.error);
					const settledUpdates =
						(Array.isArray(p.instructionUpdates) && p.instructionUpdates.length
							? (p.instructionUpdates as MemoryUpdate[])
							: p.memoryUpdate
								? [p.memoryUpdate as MemoryUpdate]
								: tab.memoryUpdatesByTask.get(p.task)) ?? [];
					if (settledUpdates.length) this.applyInstructionUpdates(tab, p.task, p.agent ?? tab.agent, settledUpdates, true);
				} else {
					tab.designTouchesByTask.delete(p.task);
					tab.memoryUpdatesByTask.delete(p.task);
					tab.suggestedReply = undefined;
					tab.note(`${p.status}${p.error && p.error !== p.status ? `: ${p.error}` : ""}`, "bad");
				}
				// A message steered into that work and not read is not waiting on that turn any more: its line goes,
				// while `waits` stays until its requeued turn starts so it lands right above its own answer.
				for (const it of tab.items) if (it.t === "user" && it.steer && it.steer.into === p.task && !it.steer.read) it.v++;
				tab.streamed.delete(p.task);
				if (!replay && depth === 0) this.readAloudHooks?.onMessageEnd(tab, p.task, typeof p.status === "string" ? p.status : undefined);
				if (tab.kind === "task") tab.add({ t: "divider", text: taskSummary(p.status, p.stats) });
				else void this.refreshTaints();
				const loopActive = tab.goal?.status === "active" || tab.swarm?.status === "active";
				if (!replay && tab !== this.active && !tab.busy && !loopActive && p.status !== "cancelled" && !isSilent) {
					tab.unread = true;
				}
				tab.codeTick++;
				this.dirty.add(this);
				void this.refreshConversations(tab.agent);
				break;
			}
		}
	}
}

export const store = new Store();

/**
 * Do something when it is asked for by name (a menu item that only one part of the page can
 * carry out). Each part hears every asking once, whatever the others do with it; what was asked
 * before the part was there is not replayed.
 */
export function useSignal(name: string, run: () => void): void {
	const signal = useModel(store.signal);
	const seen = useRef(signal.v);
	const live = useRef(run);
	live.current = run;
	useEffect(() => {
		if (signal.v !== seen.current && store.lastSignal === name) live.current();
		seen.current = signal.v;
	}, [signal.v, name]);
}
