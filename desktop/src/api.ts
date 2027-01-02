// The control API, typed. Every call goes through the main process, which holds the token.
import { bridge, MEDIA_BASE } from "./bridge.ts";
import { agentBasePath, createMediaUrls, peerRoot } from "./lib/media-urls.ts";
import { MEDIA_THUMB_WIDTHS, mediaSrcSet as buildMediaSrcSet, mediaVariant as buildMediaVariant, type MediaThumbWidth } from "./lib/media-variant.ts";
import type { Background } from "./backgrounds.ts";
import type { ThemeEntry } from "./theme.ts";
import type { SentQuote } from "../../src/quotes.ts";
import type { SentReference } from "../../src/references.ts";
import type { ChatParticipantMeta, GuestBroughtAgent, PromptTarget, RoomAgentInfo, ShareRole } from "../../src/live-links.ts";
import type { GuestShareSnapshot } from "./bridge.ts";
import type { DesignFrameLayout, DesignPreset, DesignScope, DesignSelection, DesignState, DesignTouch, DesignWorkspaceInfo, SentDesignChip } from "../../src/design.ts";
import type { PinnedMessage } from "../../src/pins.ts";
import type { CanvasCapabilities, CanvasDoc, CanvasHostExecRequest, CanvasHostExecResponse, CanvasHostFetchRequest, CanvasHostFetchResponse, CanvasHostFsRequest, CanvasHostFsResponse, CanvasHtmlEdit, CanvasSessionState, CanvasStateOp, SharedDesignSnapshot, SurfaceCursor } from "../../src/canvas.ts";
import type { ComputerActivity, ComputerMode, ComputerPointer, ComputerState } from "../../src/computer-view.ts";
import type { SimulatorChrome, SimulatorChromeButton, SimulatorDevice, SimulatorKind, SimulatorOrientation, SimulatorPlatform, SimulatorState } from "../../src/simulator-view.ts";
import { type InstructionScope, instructionUpdateKey, type MemoryUpdate, normalizeInstructionUpdates, type ToolEditDiff } from "../../src/memory-diff.ts";
import type {
	ReleaseTimeline,
	TimelineAge,
	TimelineMilestone,
	TimelineModule,
	TimelinePoint,
	TimelineReleaseMark,
	TimelineSeries,
} from "../../src/releases.ts";

export { instructionUpdateKey, normalizeInstructionUpdates };
export type {
	InstructionScope,
	MemoryUpdate,
	ToolEditDiff,
	ReleaseTimeline,
	TimelineAge,
	TimelineMilestone,
	TimelineModule,
	TimelinePoint,
	TimelineReleaseMark,
	TimelineSeries,
	SimulatorChrome,
	SimulatorChromeButton,
	SimulatorDevice,
	SimulatorKind,
	SimulatorOrientation,
	SimulatorPlatform,
	SimulatorState,
};

export interface ReleaseHighlight {
	prNumber?: number;
	title: string;
	description?: string;
	imageUrl: string;
	videoUrl?: string;
	prUrl: string;
}

export interface ReleaseChange {
	text: string;
	kind?: string;
	prNumber?: number;
	prUrl?: string;
}

export interface ReleaseSummary {
	version: string;
	tag: string;
	name: string;
	publishedAt: string;
	url: string;
	highlights: ReleaseHighlight[];
	changes: ReleaseChange[];
	totalChanges: number;
}
export interface GitPrBrief {
	/** Pull request number on GitHub. */
	number: number;
	/** Normalized pull request state. */
	state: "draft" | "open" | "merged" | "closed";
	/** Validated https://github.com/... pull request URL. */
	url: string;
	/** Pull request title, when available. */
	title?: string;
	/** Target base branch on GitHub (`baseRefName`). */
	base?: string;
	/** Aggregated CI check status on the PR head commit, when checks exist. */
	ci?: "pass" | "fail" | "pending";
}

export interface GitStackBrief {
	/** 1-based position of this branch in its stack (1 = bottom branch directly on root). */
	index: number;
	/** Total length of the stack through this branch (> 1). */
	size: number;
	/** Root base branch of the stack (e.g. "main" or "next"). */
	root: string;
	/** Immediate parent branch this branch targets. */
	parent: string;
}

export interface GitBrief {
	/** Checked-out branch name (or a short commit hash when detached). */
	branch?: string;
	/** Upstream tracking branch, or the base branch a worktree compares against. */
	base?: string;
	/** Commits ahead of upstream (or ahead of base for a worktree). */
	ahead: number;
	/** Commits behind upstream (or behind base for a worktree). */
	behind: number;
	/** Uncommitted or untracked files. */
	dirty: number;
	/** Added lines (uncommitted for a folder; total branch + uncommitted vs base for a worktree), present when > 0. */
	added?: number;
	/** Deleted lines (uncommitted for a folder; total branch + uncommitted vs base for a worktree), present when > 0. */
	removed?: number;
	/** Worktree only: had commits of its own that are now merged into its base. */
	merged?: boolean;
	/** Worktree only: the checkout folder is gone from disk. */
	gone?: boolean;
	/** Pull request matching this branch on GitHub, when available. */
	pr?: GitPrBrief;
	/** Stack position when this branch is part of a branch chain of length > 1. */
	stack?: GitStackBrief;
}

export interface GitStatus {
	folders: Record<string, GitBrief>;
	worktrees: Record<string, GitBrief>;
	remote?: { configured: boolean };
}

export interface RepoBranches {
	repo: boolean;
	root?: string;
	head?: string;
	detached?: boolean;
	branches: string[];
}

export class ApiError extends Error {
	status: number;
	data: any;
	constructor(status: number, data: any) {
		// An address the daemon does not have at all is one a newer pine has: the app attached to an older one.
		super(status === 404 && (data?.error === "not found" || typeof data?.error !== "string") ? "This pine is older than the app and does not support that yet. Update pine and restart it." : typeof data?.error === "string" ? data.error : `HTTP ${status}`);
		this.status = status;
		this.data = data;
	}
}

async function call<T>(method: "GET" | "POST", url: string, body?: unknown): Promise<T> {
	const r = await bridge.call(method, url, body);
	if (!r.ok) throw new ApiError(r.status, r.data);
	return r.data as T;
}

const get = <T>(url: string) => call<T>("GET", url);
/** A file's bytes, which the main process hands on as base64. */
export function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
	// Uint8Array.from on a string first collects every character into an intermediate array.
	const raw = atob(base64);
	const bytes = new Uint8Array(raw.length);
	for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
	return bytes;
}
const post = <T>(url: string, body: unknown = {}) => call<T>("POST", url, body);
const e = encodeURIComponent;
const qs = (o: Record<string, string | number | undefined>) => {
	const parts = Object.entries(o).filter(([, v]) => v !== undefined && v !== "");
	return parts.length ? `?${parts.map(([k, v]) => `${k}=${e(String(v))}`).join("&")}` : "";
};

// ---- what the daemon hands out -------------------------------------------------------------------

export type Trust = "owner" | "untrusted";

export interface PineEvent {
	id: number;
	seq?: number;
	ts: number;
	topic: string;
	source: string;
	payload: any;
	trust: Trust;
}

export interface CostUse {
	turn?: number;
	total: number;
	currency: string;
}

export interface Stats {
	input: number;
	output: number;
	cached?: number;
	reasoning?: number;
	turns: number;
	tools: string[];
	ms: number;
	context?: { percent?: number; window: number; tokens?: number };
	timing?: { readTokens: number; readMs: number; writeTokens: number; writeMs: number };
	cost?: CostUse;
}

/** How much of a subscription's usage windows is used (Claude, ChatGPT sign-ins): the provider's own numbers (src/quota.ts). */
export interface Quota {
	provider: string;
	plan?: string;
	/** Each window: its usual name ("5h", "Weekly"), percent used, and when it resets (ms since the epoch). */
	windows: Array<{ label: string; used: number; resetsAt?: number }>;
	/** Which window binds. */
	binding: number;
	/** When the numbers were read. */
	at: number;
}

export interface CompactionMeta {
	summary: string;
	tokensBefore?: number;
	tokensAfter?: number;
}

export interface ArtifactFolderEntry {
	name: string;
	bytes: number;
	mediaType?: string;
}

export interface ConversationArtifactMeta {
	id: string;
	name: string;
	mediaType: string;
	bytes: number;
	sha256?: string;
	fromAgent?: string;
	fromPeer?: string;
	taskId?: string;
	localPath?: string;
	kind?: "file" | "folder";
	storage?: "staged" | "local";
	fileCount?: number;
	entries?: ArtifactFolderEntry[];
	missing?: boolean;
}

export interface Task {
	id: number;
	agent: string;
	session: string;
	kind: "event" | "prompt" | "delegate" | "thread" | "subagent" | "notify" | "guest" | "room" | "join" | "notice";
	prompt: string;
	status: "pending" | "running" | "done" | "failed" | "cancelled";
	created: number;
	started?: number;
	finished?: number;
	result?: string;
	error?: string;
	parent?: number;
	depth: number;
	reply?: unknown;
	meta: { images?: unknown[]; shareMedia?: string[]; toolImages?: string[]; artifacts?: ConversationArtifactMeta[]; label?: string; noticeMeta?: string[]; model?: string; thinking?: string; used?: { model?: string; thinking?: string }; steered?: number; read?: number; before?: string; interrupted?: { resume?: boolean; inSession?: boolean; mode?: Mode; needsMode?: "bypass" | "plan"; resumed?: number }; resumedFrom?: number; compact?: boolean; compaction?: CompactionMeta; suggestedReply?: string; chain?: string[]; from?: { agent: string; session: string; label?: string }; stats?: Stats; trust?: string; tainted?: string; answers?: number; quotes?: SentQuote[]; references?: SentReference[]; designChips?: SentDesignChip[]; designTouches?: DesignTouch[]; memoryUpdate?: MemoryUpdate; instructionUpdates?: MemoryUpdate[]; body?: string; /** The questions the turn asked its owner (`question`), in call order. */ asked?: AskedQuestion[]; participant?: ChatParticipantMeta; responder?: ChatParticipantMeta; joinEvent?: ChatParticipantMeta; guestShare?: true };
}

export interface TranscriptEntry {
	kind: "user" | "text" | "thinking" | "tool";
	text?: string;
	tool?: string;
	subject?: string;
	ok?: boolean;
	images?: string[];
	diff?: ToolEditDiff;
	ms?: number;
	result?: string;
}

export interface AgentInfo {
	id: string;
	/** What its owner calls it, where that is not its id. Shown through `agentName` (agent-names.ts). */
	name?: string;
	main: boolean;
	/** What it is for: the first paragraph of its AGENTS.md (or, in an older home, `description` in its agent.json). */
	description: string;
	/** Its own color (`#rrggbb`), where it has one: the source of its avatar's scheme. */
	color?: string;
	/** What its avatar shows in place of its initial, where it has one: one or two characters, such as initials. */
	initials?: string;
	/** The shape of its avatar, where the owner chose one (`FACES`). */
	shape?: string;
	material?: string;
	expression?: string;
	/** Where its conversations go when the owner sends a message (`Scroll`). A pine older than it says nothing: top, as it did then. */
	scroll?: Scroll;
	/** Whether UIs send notifications when this agent finishes, stops, or needs input while unfocused. Omitted on older daemons (default true). */
	notify?: boolean;
	workspace: string;
	model: string;
	/** True when this agent has its own per-agent model override in agent.json rather than inheriting defaults.model. */
	ownModel?: boolean;
	/** True on the main agent once this pine has answered at least one owner prompt (past initial onboarding). */
	onboarded?: boolean;
	mode: Mode;
	thinking: string;
	delegates: string[];
	/** Number of enabled event subscriptions reaching this agent (its own plus global ones), when > 0. */
	subscriptions?: number;
	/** Number of schedules reaching this agent (its own plus global task schedules), when > 0. */
	schedules?: number;
	/** True while the owner has paused this agent's event subscriptions and schedules. */
	subscriptionsPaused?: boolean;
	/** Why its model cannot answer, where the daemon can tell: no sign-in, or the stand-in's command is missing. */
	modelProblem?: string;
}

export type Mode = "manual" | "safe" | "auto" | "bypass" | "plan";
/** Where a conversation goes when the owner sends a message: move the message to the top, or follow the answer at the end (`SCROLLS` in src/config.ts). */
export type Scroll = "follow" | "top";
export type SubagentWait = "agent" | "always" | "never";

export interface Conversation {
	session: string;
	name?: string;
	topic?: string;
	tasks: number;
	last: number;
	pinned: boolean;
	open: boolean;
	expires?: number;
	folder?: string;
	/** Whether `folder` lies inside a git repository. */
	repo?: boolean;
	/** The model chosen for this conversation alone, if any. */
	model?: string;
	/** The reasoning level chosen for this conversation alone, if any. */
	thinking?: string;
	/** The mode chosen for this conversation alone, if any. */
	mode?: AgentInfo["mode"];
	/** A branch: the conversation it was made from, and after which message of the owner's. */
	branch?: { from: string; at?: number };
	/** The worktree it works in: a checkout of its own of its folder's repository, on a branch pine/<name>. */
	worktree?: { branch: string; base: string; path: string; repo: string };
	/** The custom sidebar zone this conversation belongs to, if any. */
	zone?: string;
	/** Epoch ms when this conversation was placed in the Archive zone, if archived. */
	archived?: number;
}

/** A cross-agent sidebar zone generalizing Pinned. */
export interface Zone {
	id: string;
	name: string;
	icon?: string;
	onlyHere: boolean;
	members: string[];
}

import type { Brand } from "./brand.ts";
import type { SidebarFavorite } from "../electron/window-layout.ts";
import { agentName } from "./agent-names.ts";

/** Durable owner sidebar preferences synced across devices via `/ui/sidebar`. */
export interface UiSidebar {
	colored?: Record<string, string>;
	named?: Record<string, string>;
	pinned?: string[];
	pinnedOnlyHere?: boolean;
	onlyShowInZones?: boolean;
	showArchive?: boolean;
	showEphemeral?: boolean;
	zoneViews?: Record<string, { global?: boolean; group?: string; sort?: string; filters?: string[]; layout?: "flush" | "tree" | "curved" }>;
	foldedZones?: string[];
	grouped?: Record<string, string>;
	sorted?: Record<string, string>;
	favorites?: SidebarFavorite[];
	agentOrder?: string[];
	chatOrder?: Record<string, string[]>;
}

/** A conversation's worktree and where it stands against what it was made from. */
export interface WorktreeInfo {
	branch: string;
	base: string;
	path: string;
	repo: string;
	ahead: number;
	behind: number;
	dirty: number;
	merged: boolean;
	mergeable: boolean;
	gone?: boolean;
}

export interface WorktreeMade {
	folder?: string;
	branch: string;
	path: string;
	base?: string;
	repo?: string;
	copied: string[];
}

/** The swarm of a conversation, as the daemon keeps it (src/swarm.ts in pine). */
export interface SwarmInfo {
	agent: string;
	session: string;
	objective: string;
	status: "active" | "waiting" | "done" | "paused" | "limit";
	round: number;
	until: number;
	/** The sub-agent that checks the answer right now. */
	checking?: number;
	/** The task of the round it is in: for a swarm that was just started, the owner's job as a message. */
	task?: number;
	note: string;
	event?: string;
}

export interface GoalInfo {
	agent: string;
	session: string;
	objective: string;
	status: "active" | "waiting" | "paused" | "met" | "blocked" | "limit";
	round: number;
	until: number;
	/** The task of the round it is in: for a goal that was just set, the owner's objective as a message. */
	task?: number;
	note: string;
	reason?: string;
	event?: string;
}

/** A question an agent asked its owner, as pine cleaned it (src/types.ts): a header of a few words, optional shared reference media, two or more options or none. */
export interface AskedQuestion {
	question: string;
	header?: string;
	/** Local image, video, or audio paths shown as shared reference media above the options (never URLs). */
	media?: string[];
	/** The answers it offers, the recommended one first; none: the owner answers by typing. */
	options?: Array<{ label: string; description?: string; media?: string; image?: string }>;
	/** Several of `options` may be picked. */
	multiSelect?: true;
	/** When it was asked (the daemon's clock, ms): a message steered into the turn before this does not answer it. */
	when?: number;
}

export interface ApprovalFact {
	label: string;
	value: string;
	mono?: boolean;
}

export interface ApprovalDetails {
	headline: string;
	/** What the agent itself says the call is for: its words, which nobody checked. */
	said?: string;
	/** What pine sees that a command does, in a few plain words. */
	does?: string;
	facts?: ApprovalFact[];
	code?: string;
	more?: { label: string; text: string; mono?: boolean };
}

/** An open or settled question tracked by the daemon across all agents (`GET /questions`). */
export interface KeptQuestion extends AskedQuestion {
	id: number;
	agent: string;
	session: string;
	task: number;
	at: number;
	state: "open" | "answered" | "cancelled";
	answer?: string;
	by?: string;
	created: number;
	decided?: number;
}

export interface Approval {
	/** What `why` warns of, as values: the list of several requests marks each with them. */
	critical?: boolean;
	tainted?: boolean;
	id: string;
	agent: string;
	/** For a question an event source asks itself (`agent` names the source): the agent that source belongs to. */
	of?: string;
	task: number;
	root?: number;
	/** Owning conversation provenance resolved by the daemon. */
	session?: string;
	folder?: string;
	branch?: string;
	title?: string;
	tool: string;
	summary: string;
	details?: ApprovalDetails;
	why: string;
	/** When an unanswered request counts as no. */
	expires?: number;
	remember?: string;
	holds?: string;
	persist?: { action: string; target: string; label: string };
	inputs?: Array<{ name: string; label: string; secret?: boolean; optional?: boolean }>;
	choices?: string[];
}

export interface PermissionRule {
	action: string;
	target: string;
	effect: "allow" | "ask" | "deny";
}

export interface PermissionsList {
	global: PermissionRule[];
	agents: Record<string, PermissionRule[]>;
}

export interface Todo {
	text: string;
	status: "pending" | "in_progress" | "done";
}

/** A conversation's step list, as returned by GET /work. */
export interface TodoEntry {
	agent: string;
	session: string;
	items: Todo[];
	updated?: number;
}

/** Lightweight per-conversation surface presence reported by the daemon on `/work`. */
export interface SessionSurfaceFacts {
	design?: boolean;
	designOpen?: boolean;
	canvas?: number;
	canvasOpen?: boolean;
	browser?: boolean;
	browserOwn?: boolean;
	computer?: boolean;
	programs?: number;
}

export interface SessionDesignFrameImpression {
	workspace: string;
	scope: DesignScope;
	file: string;
	frameKind: "html" | "image";
	label?: string;
	mtime?: number;
}

export interface SessionCanvasImpression {
	id: string;
	title: string;
	version: number;
	updatedAt: number;
}

export interface SessionImageImpression {
	kind: "tool" | "task" | "artifact" | "share";
	id?: string;
	taskId?: number;
	index?: number;
	label?: string;
}

export interface SessionVisitedSite {
	host: string;
	path?: string;
	url: string;
}

/** Persistent visual impressions & surface metadata for one conversation (`GET /agents/:id/impressions`). */
export interface SessionImpressions {
	design?: {
		workspace: string;
		scope: DesignScope;
		total: number;
		frames: SessionDesignFrameImpression[];
	};
	canvas?: {
		total: number;
		items: SessionCanvasImpression[];
	};
	images?: {
		total: number;
		items: SessionImageImpression[];
	};
	sites?: SessionVisitedSite[];
	tools?: string[];
}

/** Ongoing work across every agent: boards, step lists, goals, swarms, and active surfaces. */
export interface WorkLists {
	boards: Array<BoardBrief & { runs?: number[] }>;
	todos: TodoEntry[];
	goals: GoalInfo[];
	swarms: SwarmInfo[];
	surfaces?: Record<string, SessionSurfaceFacts>;
}

/** A board (docs/references/boards.md): whom it is for, and how many tasks on it are in which state. */
export interface BoardBrief {
	id: number;
	scope: "local" | "agent" | "global";
	agent: string;
	session: string;
	name: string;
	counts: { open: number; taken: number; done: number; failed: number; blocked: number; notes: number };
}

/** In-place numeric progress on a board task (updated by `board_progress`, control API, or background command output). */
export interface BoardProgress {
	current: number;
	total?: number;
	unit?: string;
	label?: string;
	etaSec?: number;
	updatedAt: number;
}

/** Artifact reference attached to a board item (projected from daemon `ArtifactStore`). */
export interface BoardArtifactRef extends ConversationArtifactMeta {
	/** True when the underlying blob was evicted or is no longer readable. */
	expired?: boolean;
}

/** A task or a note of a board. Its text is an agent's (or the owner's) and is drawn as plain text. */
export interface BoardItem {
	id: number;
	kind: "task" | "note";
	text: string;
	data?: Record<string, unknown>;
	state: "open" | "taken" | "done" | "failed" | "blocked" | "";
	by: string;
	holder?: string;
	run?: number;
	/** A sub-agent has it. */
	sub: boolean;
	result?: string;
	progress?: BoardProgress;
	artifacts?: BoardArtifactRef[];
	after: number[];
	/** The tasks an open task still waits for. */
	waits: number[];
	about?: number;
	/** It was written by a run that had read outside content. */
	outside: boolean;
	created: number;
	updated: number;
}

export interface BoardView {
	board: BoardBrief;
	tasks: BoardItem[];
	notes: BoardItem[];
}

export interface Program {
	id: number;
	command: string;
	processes: number;
	ports: number[];
	seconds: number;
	background?: boolean;
	output?: string;
}

export interface Change {
	path: string;
	status: string;
	added?: number;
	removed?: number;
}

/** What the owner does to files of a conversation's folder from the file tree (src/workspace-view.ts, `changeFiles`). Paths from the top of the folder; "" for `into` is the top. */
export type FileChange =
	| { op: "folder" | "file"; path: string }
	| { op: "rename"; path: string; to: string }
	| { op: "copy" | "move"; paths: string[]; into: string }
	| { op: "delete" | "discard"; paths: string[] };

export interface RestoredAttachment {
	name: string;
	size: number;
	data: string;
	mimeType?: string;
}

export interface UndoResult {
	task: number;
	prompt: string;
	quotes?: SentQuote[];
	references?: SentReference[];
	designChips?: SentDesignChip[];
	attachments?: RestoredAttachment[];
	body?: string;
	stopped: number;
	waiting?: boolean;
	restored?: { root: string; changed: number; removed: number; back: number; files: string[]; left: string[] };
	note?: string;
	redo: number;
	more: boolean;
	/** Going back to an earlier message (`to`): how many messages were taken back, it and every later one. */
	taken?: number;
	/** Later messages that still waited their turn and were withdrawn with it, oldest first: nothing brings them back but the owner. */
	withdrawn?: Array<{ prompt: string; quotes?: SentQuote[]; references?: SentReference[]; designChips?: SentDesignChip[]; attachments?: RestoredAttachment[]; body?: string }>;
}

export interface WithdrawResult {
	withdrawn: boolean;
	task?: number;
	prompt?: string;
	quotes?: SentQuote[];
	references?: SentReference[];
	designChips?: SentDesignChip[];
	attachments?: RestoredAttachment[];
	body?: string;
	steered?: number;
}

export interface SourceInfo {
	name: string;
	scope: string;
	type: string;
	description?: string;
	trust: string;
	running: boolean;
	error?: string;
	status?: string;
	subscribers: string[];
	topic: string;
	last?: { ts: number; topic: string };
	events: number;
}

/** Decision models (src/decisions.ts): by name, where each is, and which routes ask it; whether pine is signed in to TypeSafe. */
export interface Decisions {
	typesafe: { signedIn: boolean; console: string };
	models: Array<{ name: string; model: string; server?: string; host?: string; where: string; routes: string[] }>;
}

/** Web search (src/search.ts): the engine used when an agent names none, and the keys pine keeps. */
export interface WebSearch {
	engine: "brave" | "keenable" | "duckduckgo";
	chosen?: string;
	keys: Record<"brave" | "keenable", { set: boolean; console: string }>;
}

export interface McpServer {
	name: string;
	scope: string;
	session?: string;
	agents: string[];
	target: string;
	remote: boolean;
	taints: boolean;
	approve: string;
	allowTools?: string[];
	enabled: boolean;
}

export interface Setting {
	key: string;
	/** A few words that name it. (A pine older than the app has none: the key stands in.) */
	title?: string;
	about: string;
	kind: "model" | "theme" | "view" | "boolean" | "duration" | "providers" | "models" | { one: string[] } | { from: number; to: number };
	labels?: Record<string, string>;
	now: string;
	live: boolean;
}

export interface AgentImportAutomations {
	sources: string[];
	routes: string[];
	schedules: string[];
}

export interface LockedSkillSummary {
	name: string;
	source: string;
	sourceType: "github" | "gitlab" | "git";
	skillPath?: string;
	ref?: string;
	commit?: string;
}

export interface AgentImportResult {
	id: string;
	description?: string;
	version?: string;
	workspace: string;
	skills: string[];
	lockedSkills?: LockedSkillSummary[];
	mcpServers: string[];
	requiredEnv: string[];
	missingEnv: string[];
	automations: AgentImportAutomations;
	disabledItems: AgentImportAutomations;
	warnings?: string[];
	ignoredComponents?: string[];
	dryRun: boolean;
}

export type CatalogBundleKind = "agent" | "plugin";

export type CatalogAuthor = string | { name?: string; email?: string; url?: string };

export type CatalogFormat = "marketplace" | "ard";

export interface CatalogPluginEntry {
	name: string;
	description?: string;
	version?: string;
	source: string;
	sourceType: "local" | "git" | "ard";
	kind: CatalogBundleKind;
	mediaType?: string;
	identifier?: string;
	capabilities?: string[];
	representativeQueries?: string[];
	installable?: boolean;
	tags?: string[];
	author?: CatalogAuthor;
	skills: string[];
	mcpServers: string[];
	requiredEnv: string[];
	commit?: string;
	error?: string;
}

export type A2ATaskState =
	| "TASK_STATE_SUBMITTED"
	| "TASK_STATE_WORKING"
	| "TASK_STATE_COMPLETED"
	| "TASK_STATE_FAILED"
	| "TASK_STATE_CANCELED"
	| "TASK_STATE_INPUT_REQUIRED"
	| "TASK_STATE_REJECTED"
	| "TASK_STATE_AUTH_REQUIRED";

export type A2ARole = "ROLE_USER" | "ROLE_AGENT";

export interface A2APart {
	text?: string;
	data?: unknown;
	url?: string;
	raw?: string;
	filename?: string;
	mediaType?: string;
	metadata?: Record<string, unknown>;
}

export interface A2AMessage {
	messageId: string;
	role: A2ARole;
	parts: A2APart[];
	contextId?: string;
	taskId?: string;
	metadata?: Record<string, unknown>;
}

export interface A2AArtifact {
	artifactId: string;
	name?: string;
	description?: string;
	parts: A2APart[];
	metadata?: Record<string, unknown>;
}

export interface A2ATaskStatus {
	state: A2ATaskState;
	message?: A2AMessage;
	timestamp: string;
}

export interface A2ATask {
	id: string;
	contextId: string;
	status: A2ATaskStatus;
	artifacts?: A2AArtifact[];
	history?: A2AMessage[];
	metadata?: Record<string, unknown>;
}

export interface A2AAgentInterface {
	url: string;
	protocolBinding: string;
	protocolVersion: string;
}

export interface A2AAgentExtension {
	uri: string;
	description?: string;
	required?: boolean;
	params?: Record<string, unknown>;
}

export interface A2ASkill {
	id: string;
	name: string;
	description: string;
	tags: string[];
	inputModes?: string[];
	outputModes?: string[];
}

export interface A2AAgentCard {
	name: string;
	description: string;
	version: string;
	supportedInterfaces: A2AAgentInterface[];
	capabilities: {
		streaming: boolean;
		pushNotifications: boolean;
		stateTransitionHistory?: boolean;
		extensions?: A2AAgentExtension[];
	};
	defaultInputModes: string[];
	defaultOutputModes: string[];
	skills: A2ASkill[];
}

export interface A2ACardResponse {
	cards: A2AAgentCard[];
	card?: A2AAgentCard;
}

export interface A2ASendResponse {
	task: A2ATask;
}

export interface A2ATaskStatusUpdateEvent {
	taskId: string;
	contextId: string;
	status: A2ATaskStatus;
	final?: boolean;
	metadata?: Record<string, unknown>;
}

export interface A2ATaskArtifactUpdateEvent {
	taskId: string;
	contextId: string;
	artifact: A2AArtifact;
	append?: boolean;
	lastChunk?: boolean;
	metadata?: Record<string, unknown>;
}

export type P2PSourceKind = "peer" | "share";

export interface P2PCatalogEntry {
	sourceKind: P2PSourceKind;
	sourceId: string;
	sourceName: string;
	hostName: string;
	peerId: string;
	online: boolean;
	canInvoke: boolean;
	agentId: string;
	card: A2AAgentCard;
	exportable: boolean;
}

export interface P2PCatalogSource {
	kind: P2PSourceKind;
	id: string;
	name: string;
	hostName: string;
	peerId: string;
	online: boolean;
	canInvoke: boolean;
	refreshedAt?: number;
	error?: string;
	entries: P2PCatalogEntry[];
}

export interface P2PCatalogSnapshot {
	sources: P2PCatalogSource[];
	entries: P2PCatalogEntry[];
}

export interface P2PCloneResult extends AgentImportResult {
	sourceKind: P2PSourceKind;
	sourceId: string;
	remoteAgent: string;
	sha256: string;
	bytes: number;
}

export interface CatalogView {
	id: string;
	name: string;
	source: string;
	format?: CatalogFormat;
	builtin?: boolean;
	enabled: boolean;
	manifestPath?: string;
	catalogName?: string;
	catalogDescription?: string;
	commit?: string;
	refreshedAt?: string;
	error?: string;
	warnings?: string[];
	truncated?: boolean;
	registryUrls?: string[];
	entries: CatalogPluginEntry[];
}

export interface CatalogBundleProvenance {
	catalog?: string;
	source: string;
	plugin: string;
	version?: string;
	commit?: string;
	importedAt: string;
	kind: CatalogBundleKind;
}

export interface CatalogAttachPluginResult {
	agentId: string;
	plugin: string;
	version?: string;
	description?: string;
	skills: string[];
	lockedSkills?: LockedSkillSummary[];
	mcpServers: string[];
	requiredEnv: string[];
	missingEnv: string[];
	warnings?: string[];
	ignoredComponents?: string[];
	dryRun: boolean;
}

export type CatalogInstallMode = "agent" | "attach";

export type CatalogInstallResult =
	| {
			mode: "agent";
			catalog: string;
			plugin: string;
			provenance: CatalogBundleProvenance;
			result: Omit<AgentImportResult, "automations"> & { automations?: AgentImportAutomations };
	  }
	| {
			mode: "attach";
			catalog: string;
			plugin: string;
			provenance: CatalogBundleProvenance;
			result: CatalogAttachPluginResult;
	  };

export interface AgentExportOptions {
	include?: string[];
	includeSoul?: boolean;
	includeTools?: boolean;
	includeMemory?: boolean;
	includeAutomations?: boolean;
	includeDefaults?: boolean;
	skills?: string[];
	mcpServers?: string[];
	automations?: {
		sources?: string[];
		routes?: string[];
		schedules?: string[];
	};
	version?: string;
}

export interface ExportWorkspaceFileInfo {
	name: "AGENTS.md" | "SOUL.md" | "TOOLS.md" | "MEMORY.md";
	exists: boolean;
	bytes: number;
	required: boolean;
	defaultIncluded: boolean;
}

export interface ExportMcpItem {
	name: string;
	requiredEnv: string[];
}

export interface ExportAutomationItem {
	kind: "source" | "route" | "schedule";
	name: string;
	requiredEnv: string[];
}

export interface AgentExportInventory {
	agentId: string;
	filename: string;
	description?: string;
	workspaceFiles: ExportWorkspaceFileInfo[];
	skills: string[];
	mcpServers: ExportMcpItem[];
	automations: ExportAutomationItem[];
	defaults: {
		model?: string;
		mode: string;
		thinking: string;
		toolCount: number;
	};
}

export interface AgentExportPreview {
	agentId: string;
	filename: string;
	description?: string;
	version: string;
	skills: string[];
	mcpServers: string[];
	workspaceFiles: string[];
	includedFiles: string[];
	automations: AgentImportAutomations;
	requiredEnv: string[];
	dryRun: true;
}

export interface BundleProvenance {
	catalog?: string;
	source: string;
	plugin: string;
	version?: string;
	commit?: string;
	importedAt: string;
	updatedAt?: string;
	kind: "agent" | "plugin";
}

export type CatalogSyncArea = "instructions" | "files" | "skills" | "metadata";

export type CatalogSyncState =
	| "unchanged"
	| "local-only"
	| "upstream-only"
	| "both-modified"
	| "converged"
	| "added-upstream"
	| "deleted-upstream"
	| "deleted-local";

export interface CatalogSyncFileEntry {
	path: string;
	area: CatalogSyncArea;
	state: CatalogSyncState;
	binary?: boolean;
}

export interface CatalogSyncStatus {
	agentId: string;
	origin: BundleProvenance;
	upstreamCommit?: string;
	upstreamVersion?: string;
	upstreamError?: string;
	upToDate: boolean;
	hasLocalChanges: boolean;
	hasUpstreamChanges: boolean;
	files: CatalogSyncFileEntry[];
	untrackedWorkspaceFiles: string[];
}

export interface AgentDetail {
	id: string;
	main: boolean;
	description: string;
	color?: string;
	initials?: string;
	/** The shape of its avatar, where the owner chose one (`FACES`). */
	shape?: string;
	material?: string;
	expression?: string;
	scroll?: Scroll;
	notify?: boolean;
	workspace: string;
	designsDir?: string;
	dir: string;
	origin?: BundleProvenance;
	model?: string;
	defaultModel?: string;
	thinking: string;
	mode: Mode;
	tools: string[];
	allTools: string[];
	delegates: string[];
	/** The topics of the owner's own events that routes of the agent's own may listen to. */
	listen: string[];
	/** Topic patterns the agent's `publish_event` tool may publish on. */
	publish: string[];
	/** Persistent tainted-run allowlist for autonomous send / publish_event / MCP tools. */
	allowWhenTainted?: string[];
	/** Override for unattended background approval handling ("deny" or "ask"). */
	unattendedApproval?: "deny" | "ask";
	/** Global default for unattended background approval handling ("deny" or "ask"). */
	defaultUnattendedApproval?: "deny" | "ask";
	subagents?: boolean;
	subagentWait?: SubagentWait;
	defaultSubagentWait?: SubagentWait;
	standardSkills?: boolean;
	defaultStandardSkills?: boolean;
	network: boolean;
	read: string[];
	write: string[];
	/** What pine removes by itself that this agent sets differently, and the folders of its workspace swept by age. */
	cleanup?: { conversationDays?: number; archiveDays?: number; ephemeralDays?: number; runDays?: number; scratchDays?: number; cacheMb?: number; trashDays?: number; idleDays?: number; receivedDays?: number; designDays?: number; tidy?: Tidy; folders: Record<string, number>; protect?: string[] };
	/** The settings for all agents, which hold where it sets nothing. */
	defaultCleanup?: { conversationDays: number; archiveDays: number; ephemeralDays: number; runDays: number; scratchDays: number; cacheMb: number; trashDays: number; idleDays: number; receivedDays: number; designDays: number; tidy: Tidy };
	holdings: { conversations: string[]; sources: string[]; servers: string[]; schedules: string[]; skills: string[]; designs?: string[]; routes: string[]; files: number; outside: boolean };
	files: { instructions?: string; soul?: string; tooling?: string; memory?: string; rules?: string };
}

/** How an agent's workspace is tidied when the main agent proposes it: without a question, with the owner's yes, or never. */
export type Tidy = "auto" | "ask" | "off";

/** What pine's home holds, in bytes, by what it is (GET /storage). */
export interface Storage {
	total: number;
	pine: { database: number; log: number; media: number; thumbs?: number; snapshots: number; sources: number; shares?: number };
	agents: Array<{ id: string; conversations: number; runs: number; workspace: number; designs: number; trash: number; scratch: number; caches: number; home: number }>;
	/** Worktrees no conversation works in any more. */
	orphans: Array<{ path: string; branch: string; repo: string; bytes: number; left?: number }>;
}

/** One file or folder waiting in pine's trash (~/.pine/trash/<agent>/..., GET /storage/trash). */
export interface TrashEntry {
	agent: string;
	path: string;
	homePath: string;
	original: string;
	kind?: "workspace" | "session";
	label?: string;
	folder: boolean;
	bytes: number;
	files: number;
	at: number;
	expires?: number;
	link?: true;
}

export interface TrashList {
	items: TrashEntry[];
	total: number;
	root: string;
}

/** An extension installed in pine: a pi extension or a pi package that carries some. */
export interface Extension {
	source: string;
	kind: "npm" | "git" | "local" | "file";
	name: string;
	version?: string;
	description?: string;
	scope: "global" | "agent";
	agent?: string;
	path: string;
	/** False: you put it there by hand; pine lists it and leaves it alone. */
	managed: boolean;
	extensions: string[];
	skills: string[];
	unused: string[];
	problem?: string;
}
/** What a source turned out to be, pinned to a version: what an installation would install. */
export interface ExtensionProposal {
	source: string;
	kind: "npm" | "git" | "local";
	name: string;
	version?: string;
	description?: string;
	from?: string;
}
/** An extension pi itself has on this computer, to bring over. */
export interface PiExtension {
	source: string;
	name: string;
	version?: string;
	description?: string;
	kind: "npm" | "git" | "local";
	installed: boolean;
}

export interface Skill {
	name: string;
	description: string;
	scope: "local" | "agent" | "global";
	dir: string;
	managed: boolean;
	/** In a skill folder of the agent's: a file in the agent's workspace, which the agent edits itself. */
	own?: boolean;
	/** Loaded from ~/.agents/skills. */
	standard?: boolean;
	/** Loaded from .agents/skills or .claude/skills in an opened project folder. */
	project?: boolean;
	/** When set on a global skill, only these agents currently load it. */
	agents?: string[];
	folder?: string;
	/** The installed extension that brought this skill. */
	fromExtension?: string;
	/** Optional argument hint from SKILL.md frontmatter (`argument-hint:`). */
	argumentHint?: string;
	/** True when SKILL.md sets `disable-model-invocation: true`. */
	disableModelInvocation?: boolean;
	agent?: string;
	session?: string;
	instructions?: string;
}

/** A folder in an agent's workspace whose skills the agent keeps itself, as files. */
export interface SkillFolder {
	agent: string;
	dir: string;
	/** From the agent's workspace. */
	folder: string;
	skills: string[];
	/** The agent's own entry, which can be taken away here (one for all agents in pine.json cannot). */
	listed: boolean;
}

export interface Schedule {
	name: string;
	scope: string;
	session?: string;
	when: string;
	task?: string;
	next?: number;
	/** True while the owning agent's subscriptions and schedules are paused. */
	paused?: boolean;
	topic: string;
	/** Its times as the form takes them: one of the four. */
	cron?: string;
	every?: string;
	at?: string;
	/** Each time pine has started. */
	start?: boolean;
}

export interface AskQuestion {
	type: "yesno" | "choice" | "score";
	question: string;
	options?: Record<string, string>;
	levels?: string[];
}

export interface Route {
	name: string;
	on: string[];
	when?: Record<string, unknown>;
	throttleMs?: number;
	debounceMs?: number;
	agent?: string;
	prompt?: string;
	session?: string;
	whenBusy?: "queue" | "steer";
	reply?: { topic: string; payload?: Record<string, unknown> } | false;
	set?: Record<string, unknown>;
	publish?: { topic: string; payload?: unknown };
	call?: { prompt: string; system?: string; model?: string };
	/** Typed questions (src/ask.ts): answered by `model`, a decision model by its name or a chat model. */
	ask?: { questions: Record<string, AskQuestion>; model?: string; data?: unknown };
	/** A command run in an agent's sandbox with no model, given the event as JSON on stdin. */
	run?: { command: string; agent?: string };
	trust?: string;
	/** The agent the route belongs to, when that agent made it for itself: it goes when the agent goes. */
	of?: string;
}

export interface SourceType {
	name: string;
	summary: string;
	options: { properties?: Record<string, any>; required?: string[] };
	own: boolean;
}

export interface ModelServer {
	name: string;
	baseUrl: string;
	key: string;
	/** `limit`: how many runs that model takes at a time, where it has a number of its own. */
	models: Array<{ id: string; contextWindow?: number; images: boolean; video?: boolean; reasoning: boolean; limit?: number }>;
	/** What holds for a model that has no number of its own: pine's limit for all. */
	runs?: number;
}

/** A model server that answered on one of the usual ports of this computer, or was detected on disk (`GET /models/local`). */
export interface LocalServer {
	/** The name it is added under. */
	id: string;
	title: string;
	url: string;
	/** It wants a key. */
	locked: boolean;
	models: string[];
	/** Pinecone's MCP server, which answered beside it. */
	mcp?: string;
	/** Home directory where a local installation (such as Ping) was detected on disk. */
	home?: string;
}

export interface Provider {
	id: string;
	name?: string;
	signedIn: boolean;
	/** How it is signed in now: in the browser, or with a key. None while it is not. */
	via?: "oauth" | "api_key";
	models: number;
	oauth: boolean;
	apiKey?: boolean;
	/** Kept out of model pickers and listings (`providers.hidden` in pine.json). */
	hidden?: boolean;
}

/** A program of the Agent Client Protocol the owner installed (src/acp.ts): another company's agent, used as a model. */
export interface AcpProgram {
	id: string;
	name: string;
	version?: string;
	/** Its models as an agent names them: `acp-<id>/default` first, then the ones it named. */
	models: string[];
	/** The ways it signs in, as it named them. */
	auth: string[];
	running: boolean;
	/** Who runs on it: agents, and pine's own model calls ("the judge of goals"). It cannot be removed while there are any. */
	users: string[];
	/** The command that signs it in, in a terminal. */
	login: string;
	/** Set when the last check said it needs a sign-in before answering. */
	signIn?: string;
	/** The usage limit of the account it is signed in with, as it last reported it, until it resets. */
	limit?: AcpLimit;
}

/** A usage limit as a program reported it (src/acp.ts `AcpLimit`). */
export interface AcpLimit {
	/** "allowed", "allowed_warning" (close to it), "rejected" (used up). */
	status: string;
	/** "five_hour", "seven_day", "seven_day_opus" … */
	type?: string;
	resetsAt?: number;
	/** Percent used. */
	used?: number;
	at: number;
}

export interface AcpPrograms {
	installed: AcpProgram[];
	/** The ids of the programs pine offers. */
	offered: string[];
	/** Why no program can run on this computer. */
	cannot?: string;
	/** What an install, or a new question to a program, is at, by the program's id. */
	progress?: Record<string, AcpProgress>;
	/** The sign-ins started here, by the program's id, until a while after they ended. */
	signIn?: Record<string, AcpSignIn>;
}

/** A sign-in to a program that pine runs: the page to open (https), whether it waits for a code, or a terminal command, how it ended. */
export interface AcpSignIn {
	step: "starting" | "waiting" | "terminal" | "done" | "failed";
	method?: string;
	url?: string;
	asks?: boolean;
	error?: string;
}

/** How far an install is: its step and, while it downloads, how many bytes of how many (`total` when the server said). */
export interface AcpProgress {
	step: "download" | "unpack" | "npm" | "copy" | "ask";
	done?: number;
	total?: number;
}

/** A program the ACP Registry has, as pine offers it (`GET /acp/available`). */
export interface AcpAvailable {
	id: string;
	name: string;
	version: string;
	description?: string;
	/** Whose program it is ("Google"). */
	vendor?: string;
	/** The address of its terms. */
	terms?: string;
	/** The version installed now, if any. */
	installed?: string;
	/** Why it cannot be installed here. */
	cannot?: string;
}

/** What a program said when it was installed or asked again: its models, or that it needs a sign-in. */
export interface AcpAnswer {
	name: string;
	version?: string;
	/** Its models by their own names (without `acp-<id>/`). */
	models: string[];
	auth: string[];
	/** Set when it answered but needs a sign-in first: what it said. */
	signIn?: string;
	login: string;
	/** The model the agents run on from now on: pine chose it, since the one before could not answer. */
	chosen?: string;
}

export interface LoginState {
	lines: string[];
	url?: string;
	code?: string;
	question?: { message: string; secret: boolean; options?: Array<{ id: string; label: string; description?: string }> };
	done: boolean;
	error?: string;
	models?: string[];
	/** The model the agents run on from now on: pine chose it, since the one before could not answer. */
	chosen?: string;
}

/** The owner's own browser as the agents' browser (src/chrome.ts): whether pine is connected to the browsers there, and whether its extension answers. */
/** Something pine tells or asks at a start (src/notices.ts): text of pine's own, and what a yes does, by name. */
export interface Notice {
	id: string;
	kind: "needed" | "offer" | "news";
	title: string;
	text: string;
	action?: { do: string; label: string; url?: string };
	/** Only a page on the computer pine runs on can do it. */
	here?: boolean;
}

/** The owner's password vault (src/vault.ts). */
export type VaultState = import("../../src/vault.ts").VaultState & { /** It wants the code of the second step. */ code?: boolean };

export interface OwnBrowser {
	/** pine was connected to the browsers of its computer. */
	set: boolean;
	browsers: Array<{ name: string; registered: boolean }>;
	/** The extension is running in a browser. */
	connected?: { browser: string; version: string };
	/** The extension as a folder, for a browser that loads it from one. */
	folder: string;
	/** The extension's page in a store, when it is in one. */
	store?: string;
}

export interface Overview {
	version: string;
	home: string;
	main: string;
	platform: string;
	sandbox: boolean;
	/** Whether the browser build this pine drives is on the computer. Not said when pine could not tell. */
	browser?: boolean;
	warnings: string[];
	modelNotes: string[];
	log: string;
}

export interface UnreadSkill {
	file: string;
	why: string;
	scope: "local" | "agent" | "global";
	agent?: string;
	session?: string;
}

export interface QueuedTask {
	task: number;
	agent: string;
	session: string;
	kind: string;
	position: number;
	waiting: number;
	active: number;
	max: number;
	model?: string;
	since: number;
	parent?: number;
	label?: string;
	origin?: { agent: string; session: string };
}

export interface BackgroundJob {
	id: number;
	agent: string;
	session: string;
	command: string;
	started: number;
	ports: number[];
	stepsInProgress?: boolean;
}

export interface Status {
	limiter: Record<string, unknown>;
	running: Array<{ task: number; agent: string; session: string; kind: string; started?: number; parent?: number; label?: string; model?: string; thinking?: string; origin?: { agent: string; session: string } }>;
	queued?: QueuedTask[];
	background?: BackgroundJob[];
	sessions: Array<{ agent: string; session: string; busy: boolean; tainted?: string; trust: string; mode: string; context?: { percent?: number; window?: number; tokens?: number }; cost?: CostUse; quota?: Quota }>;
	modes: Record<string, Mode>;
	agents: string[];
	approvals: number;
	/** The questions of conversations whose latest turn asked and that nobody wrote to since. */
	questions: number;
	bypassWhenTainted: boolean;
}

// ---- the calls -----------------------------------------------------------------------------------

/** Peer alias from `<agent>@<peer>`, or `undefined` for a local agent. */
export const peerOf = (agent?: string): string | undefined => {
	if (!agent) return undefined;
	const at = agent.indexOf("@");
	return at > 0 && at < agent.length - 1 ? agent.slice(at + 1) : undefined;
};

export { agentBasePath };
const a = agentBasePath;
const s = (session: string) => `?session=${e(session)}`;
/** As `s`, with the folder chosen for a conversation that is still a draft (`Tab.viewFolder`): pine knows it only from the first message on. */
const v = (session: string, folder?: string) => `${s(session)}${folder ? `&folder=${e(folder)}` : ""}`;

// ---- pine's manual (src/manual.ts: chapters, lookUp) --------------------------------------------------

export interface ManualChapter {
	id: string;
	title: string;
	/** The part of the manual it is in ("Start here"), as the index names it. */
	group?: string;
	sections: Array<{ id: string; title: string; sections: Array<{ id: string; title: string }> }>;
}
export interface ManualText {
	id: string;
	title: string;
	sections: Array<{ id: string; title: string; level: number; text: string }>;
}
export interface ManualHit {
	id: string;
	chapter: string;
	section: string;
	title: string;
	where: string;
	line: string;
	row: boolean;
	score?: number;
	coverage?: number;
}

export interface TaskSearchHit {
	agent: string;
	session: string;
	task: number;
	who: string;
	snippet: string;
	match: string;
	ts: number;
	score: number;
}

export interface WorktreeNudgeCandidate {
	kind: "worktree" | "repo";
	path: string;
	repo: string;
	label: string;
	branch?: string;
	pr?: { number: number; state: GitPrBrief["state"] };
	at: number;
}

export interface WorktreeNudge {
	candidates: WorktreeNudgeCandidate[];
}

export interface OpenConversation {
	title?: string;
	titled?: boolean;
	folder: { folder?: string; repo?: boolean; needsBypass?: string; workspace: string };
	model: { model?: string; override?: string; modelProblem?: string };
	thinking?: { thinking: string; override?: string };
	mode?: { mode: AgentInfo["mode"]; override?: AgentInfo["mode"]; level: string };
	worktree: WorktreeInfo | null;
	goal?: GoalInfo;
	swarm?: SwarmInfo;
	todos: Todo[];
	programs: Program[];
	boards: BoardBrief[];
	design?: DesignState;
	canvas?: CanvasSessionState;
	nudge?: WorktreeNudge | null;
}

export const api = {
	manual: () => get<ManualChapter[]>("/manual"),
	manualChapter: (id: string) => get<ManualText>(`/manual/chapter${qs({ id })}`),
	manualSearch: (q: string) => get<ManualHit[]>(`/manual/search${qs({ q })}`),
	get,
	post,
	agents: () => get<AgentInfo[]>("/agents"),
	status: () => get<Status>("/status"),
	models: (opts?: { all?: boolean }, peer?: string) => get<string[]>(`${peerRoot(peer)}/models${opts?.all ? "?all=1" : ""}`),
	sessions: (agent: string) => get<Conversation[]>(`${a(agent)}/sessions?ephemeral=1`),
	removeSession: (agent: string, session: string) => post<{ removed: boolean; unsubscribed: string[]; sources: string[]; servers: string[] }>(`${a(agent)}/remove`, { session }),
	renameSession: (agent: string, session: string, to: string) => post<{ session: string; name?: string }>(`${a(agent)}/rename`, { session, to }),
	regenerateTitle: (agent: string, session: string) => post<{ title: string }>(`${a(agent)}/title/regenerate`, { session }),
	pinSession: (agent: string, session: string, pinned: boolean) => post<{ pinned: boolean }>(`${a(agent)}/pin`, { session, pinned }),
	// Cross-agent sidebar zones. A pine older than zones has none: an empty list.
	zones: () =>
		get<{ zones: Zone[]; pinnedAt: number; order?: string[]; archived?: Record<string, number> }>("/zones").catch(() => ({
			zones: [] as Zone[],
			pinnedAt: 0,
			order: undefined as string[] | undefined,
			archived: {} as Record<string, number>,
		})),
	archiveSessions: (items: Array<{ agent: string; session: string }>, archived: boolean) =>
		post<{ archived: Record<string, number>; zones: Zone[] }>("/zones", { action: "archive", items, archived }),
	/** None from an older pine, which has no such route. */
	pinnedMessages: async (agent: string): Promise<PinnedMessage[]> => {
		try {
			return await get<PinnedMessage[]>(`${a(agent)}/pinned-messages`);
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) return [];
			throw e;
		}
	},
	pinMessage: (agent: string, session: string, task: number, part: PinnedMessage["part"], text: string, excerpt = false) => post<PinnedMessage>(`${a(agent)}/pinned-messages`, { session, task, part, text, excerpt }),
	unpinMessage: (agent: string, id: string) => post<{ removed: boolean }>(`${a(agent)}/pinned-messages`, { id, pinned: false }),
	/** Hands a conversation to another agent: a copy for that agent, and the original removed. Not an agent's own one. */
	moveSession: (agent: string, session: string, to: string) => post<{ agent: string; session: string; tasks: number; outside?: string; unsubscribed: string[]; sources: string[]; servers: string[] }>(`${a(agent)}/move`, { session, to }),
	closeSession: (agent: string, session: string) => post<{ unsubscribed: string[] }>(`${a(agent)}/close`, { session }),
	openConversation: (agent: string, session: string) => get<OpenConversation>(`${a(agent)}/open${s(session)}`),
	folder: (agent: string, session: string) => get<{ folder?: string; repo?: boolean; needsBypass?: string; workspace: string }>(`${a(agent)}/folder${s(session)}`),
	sessionModel: (agent: string, session: string) => get<{ model?: string; override?: string; modelProblem?: string }>(`${a(agent)}/model${s(session)}`),
	sessionThinking: (agent: string, session: string) => get<{ thinking: string; override?: string }>(`${a(agent)}/thinking${s(session)}`),
	sessionMode: (agent: string, session: string) => get<{ mode: AgentInfo["mode"]; override?: AgentInfo["mode"]; level: string }>(`${a(agent)}/mode${s(session)}`),
	/** The conversations of an agent that have a folder; with `dir`, those that work in that folder (pine says which, whatever way the path is written). */
	folders: (agent: string, dir?: string) => get<Array<{ session: string; folder: string }>>(`${a(agent)}/folders${dir ? `?in=${encodeURIComponent(dir)}` : ""}`),
	setFolder: (agent: string, session: string, folder: string | null) => post<{ folder?: string; repo?: boolean; needsBypass?: string }>(`${a(agent)}/folder`, { session, folder }),
	programs: (agent: string, session: string) => get<Program[]>(`${a(agent)}/programs${s(session)}`),
	/** The browser of a conversation, for the panel beside it: where it is, what the owner does in it, an address the owner opens. */
	browser: (agent: string, session: string) => get<BrowserState>(`${a(agent)}/browser${s(session)}`),
	browserInput: (agent: string, session: string, ops: unknown[]) => post<BrowserState>(`${a(agent)}/browser/input`, { session, ops }),
	browserOpen: (agent: string, session: string, url: string, draft?: boolean) => post<BrowserState>(`${a(agent)}/browser/open`, draft ? { session, url, draft: true } : { session, url }),
	browserClose: (agent: string, session: string) => post<{ closed: boolean }>(`${a(agent)}/browser/close`, { session }),
	browserInspect: (agent: string, session: string, x: number, y: number) => post<{ element: (Omit<DesignSelection, "file"> & { url: string }) | null }>(`${a(agent)}/browser/inspect`, { session, x, y }),
	/** Live app-control preview state and owner-only window focus for a conversation. */
	computer: (agent: string, session: string) => get<ComputerState>(`${a(agent)}/computer${s(session)}`),
	computerFocus: (agent: string, session: string) => post<{ ok: boolean }>(`${a(agent)}/computer/focus`, { session }),
	/** Live iOS Simulator / Android Emulator state, on-demand device discovery, and owner interaction. */
	simulator: (agent: string, session: string) => get<SimulatorState>(`${a(agent)}/simulator${s(session)}`),
	simulatorDevices: (agent: string, session: string) => get<SimulatorState>(`${a(agent)}/simulator/devices${s(session)}`),
	simulatorInput: (agent: string, session: string, op: Record<string, unknown>) => post<SimulatorState>(`${a(agent)}/simulator/input`, { session, op }),
	design: (agent: string, session: string) => get<DesignState>(`${a(agent)}/design${s(session)}`),
	impressions: (agent: string, session: string) => get<SessionImpressions>(`${a(agent)}/impressions${s(session)}`),
	canvasList: (agent: string, session: string) => get<{ state: CanvasSessionState; cursors: SurfaceCursor[] }>(`${a(agent)}/canvas${s(session)}`),
	canvasDoc: (agent: string, session: string, id: string, version?: number) =>
		get<{ doc: CanvasDoc; cursors: SurfaceCursor[]; capabilities?: CanvasCapabilities }>(`${a(agent)}/canvas/doc?session=${e(session)}&id=${e(id)}${version !== undefined ? `&version=${version}` : ""}`),
	canvasAsset: (agent: string, session: string, id: string, file: string) =>
		get<{ path: string; mime: string; hash: string; data: string }>(`${a(agent)}/canvas/asset?session=${e(session)}&id=${e(id)}&file=${e(file)}`),
	canvasSync: (agent: string, session: string, id: string, force = true) =>
		post<{ doc: CanvasDoc; changed: boolean }>(`${a(agent)}/canvas/sync`, { session, id, force }),
	canvasImportFolder: (agent: string, session: string, sourceDir: string, title?: string) =>
		post<{ doc: CanvasDoc }>(`${a(agent)}/canvas/import-folder`, { session, sourceDir, ...(title ? { title } : {}) }),
	canvasOpen: (agent: string, session: string, patch: { open?: boolean; activeId?: string }) =>
		post<{ state: CanvasSessionState }>(`${a(agent)}/canvas`, { session, ...patch }),
	canvasWrite: (
		agent: string,
		session: string,
		body: { id?: string; title?: string; html?: string; edits?: CanvasHtmlEdit[]; state?: Record<string, unknown>; open?: boolean },
	) => post<{ doc: CanvasDoc }>(`${a(agent)}/canvas/write`, { session, ...body }),
	canvasPatch: (agent: string, session: string, id: string, ops: CanvasStateOp[]) =>
		post<{ id: string; rev: number; state: Record<string, unknown> }>(`${a(agent)}/canvas/patch`, { session, id, ops }),
	canvasDelete: (agent: string, session: string, id: string) =>
		post<{ state: CanvasSessionState }>(`${a(agent)}/canvas/delete`, { session, id }),
	canvasErrors: (agent: string, session: string, id: string, version: number, errors: Array<{ kind: "console" | "uncaught" | "blocked"; text: string }>) =>
		post<{ errors: unknown[] }>(`${a(agent)}/canvas/errors`, { session, id, version, errors }),
	canvasCursor: (
		agent: string,
		session: string,
		body: { surface: "canvas" | "design"; targetId: string; x?: number; y?: number; visible?: boolean; label?: string; data?: unknown },
	) => post<{ cursor: SurfaceCursor }>(`${a(agent)}/canvas/cursor`, { session, ...body }),
	canvasSend: (agent: string, session: string, body: { id: string; text?: string; data?: unknown; target?: string }) =>
		post<{ taskId: number }>(`${a(agent)}/canvas/send`, { session, ...body }),
	canvasRunResult: (agent: string, session: string, body: { runId: string; ok: boolean; value?: unknown; error?: string }) =>
		post<{ ok: boolean }>(`${a(agent)}/canvas/run-result`, { session, ...body }),
	canvasTrust: (agent: string, session: string, id: string) =>
		post<{ doc: CanvasDoc; capabilities: CanvasCapabilities }>(`${a(agent)}/canvas/trust`, { session, id }),
	canvasHostFetch: (agent: string, session: string, req: CanvasHostFetchRequest) =>
		post<CanvasHostFetchResponse>(`${a(agent)}/canvas/host/fetch`, { session, ...req }),
	canvasHostExec: (agent: string, session: string, req: CanvasHostExecRequest) =>
		post<CanvasHostExecResponse>(`${a(agent)}/canvas/host/exec`, { session, ...req }),
	canvasHostFs: (agent: string, session: string, req: CanvasHostFsRequest) =>
		post<CanvasHostFsResponse>(`${a(agent)}/canvas/host/fs`, { session, ...req }),
	setDesign: (
		agent: string,
		session: string,
		patch: Omit<Partial<DesignState>, "workspace" | "scope" | "activeFile" | "preset" | "selection"> & {
			workspace?: string | null;
			scope?: DesignScope | null;
			activeFile?: string | null;
			preset?: DesignState["preset"] | null;
			selection?: DesignState["selection"] | null;
		},
	) => post<DesignState>(`${a(agent)}/design`, { session, ...patch }),
	designWorkspaces: (agent: string, session?: string) =>
		get<{ root: string; sessionRoot?: string; agentRoot?: string; workspaces: DesignWorkspaceInfo[] }>(
			`${a(agent)}/design/workspaces${session ? `?session=${e(session)}` : ""}`,
		),
	designWorkspace: (agent: string, workspace: string, opts?: { session?: string; scope?: DesignScope }) =>
		get<{ workspace: DesignWorkspaceInfo }>(
			`${a(agent)}/design/workspace?name=${e(workspace)}${opts?.scope ? `&scope=${e(opts.scope)}` : ""}${opts?.session ? `&session=${e(opts.session)}` : ""}`,
		),
	createDesignWorkspace: (agent: string, body: { name?: string; slug?: string; preset?: DesignPreset; blank?: boolean; session?: string; scope?: DesignScope }) =>
		post<{ workspace: DesignWorkspaceInfo }>(`${a(agent)}/design/workspace`, body),
	renameDesignWorkspace: (agent: string, workspace: string, name: string, opts?: { session?: string; scope?: DesignScope }) =>
		post<{ workspace: DesignWorkspaceInfo }>(`${a(agent)}/design/workspace/rename`, { workspace, name, ...(opts?.scope ? { scope: opts.scope } : {}), ...(opts?.session ? { session: opts.session } : {}) }),
	deleteDesignWorkspace: (agent: string, workspace: string, opts?: { session?: string; scope?: DesignScope }) =>
		post<{ ok: boolean }>(`${a(agent)}/design/workspace/delete`, { workspace, ...(opts?.scope ? { scope: opts.scope } : {}), ...(opts?.session ? { session: opts.session } : {}) }),
	moveDesignWorkspaceScope: (agent: string, body: { session: string; workspace: string; scope: DesignScope; toScope: DesignScope }) =>
		post<{ workspace: DesignWorkspaceInfo }>(`${a(agent)}/design/workspace/move-scope`, body),
	updateDesignLayout: (agent: string, workspace: string, frames: DesignFrameLayout[], opts?: { session?: string; scope?: DesignScope }) =>
		post<{ workspace: DesignWorkspaceInfo }>(`${a(agent)}/design/workspace/layout`, { workspace, frames, ...(opts?.scope ? { scope: opts.scope } : {}), ...(opts?.session ? { session: opts.session } : {}) }),
	createDesignFrame: (agent: string, body: { workspace: string; title?: string; preset?: DesignPreset; file?: string; session?: string; scope?: DesignScope }) =>
		post<{ workspace: DesignWorkspaceInfo; frame: DesignFrameLayout }>(`${a(agent)}/design/frame/create`, body),
	writeDesignFrame: (agent: string, workspace: string, file: string, text: string, opts?: { session?: string; scope?: DesignScope }) =>
		post<{ size: number }>(`${a(agent)}/design/frame/write`, { workspace, file, text, ...(opts?.scope ? { scope: opts.scope } : {}), ...(opts?.session ? { session: opts.session } : {}) }),
	duplicateDesignFrame: (agent: string, workspace: string, file: string, opts?: { session?: string; scope?: DesignScope }) =>
		post<{ workspace: DesignWorkspaceInfo; frame: DesignFrameLayout }>(`${a(agent)}/design/frame/duplicate`, { workspace, file, ...(opts?.scope ? { scope: opts.scope } : {}), ...(opts?.session ? { session: opts.session } : {}) }),
	renameDesignFrame: (agent: string, workspace: string, file: string, to: string, opts?: { session?: string; scope?: DesignScope }) =>
		post<{ workspace: DesignWorkspaceInfo; file: string }>(`${a(agent)}/design/frame/rename`, { workspace, file, to, ...(opts?.scope ? { scope: opts.scope } : {}), ...(opts?.session ? { session: opts.session } : {}) }),
	deleteDesignFrame: (agent: string, workspace: string, file: string, opts?: { session?: string; scope?: DesignScope }) =>
		post<{ workspace: DesignWorkspaceInfo }>(`${a(agent)}/design/frame/delete`, { workspace, file, ...(opts?.scope ? { scope: opts.scope } : {}), ...(opts?.session ? { session: opts.session } : {}) }),
	importDesignFile: (
		agent: string,
		body: { workspace?: string; name: string; data: string; encoding: "utf8" | "base64"; width?: number; height?: number; session?: string; scope?: DesignScope },
	) => post<{ workspace: DesignWorkspaceInfo; frame: DesignFrameLayout }>(`${a(agent)}/design/import-file`, body),
	importDesignFolder: (agent: string, sourceDir: string, name?: string, opts?: { session?: string; scope?: DesignScope }) =>
		post<{ workspace: DesignWorkspaceInfo }>(`${a(agent)}/design/import-folder`, { sourceDir, ...(name ? { name } : {}), ...(opts?.scope ? { scope: opts.scope } : {}), ...(opts?.session ? { session: opts.session } : {}) }),
	designBundle: (agent: string, workspace: string, file: string, opts?: { session?: string; scope?: DesignScope }) =>
		get<{ file: string; html: string; assets: Record<string, { mime: string; data: string }>; truncated?: boolean; etag?: string }>(
			`${a(agent)}/design/bundle?workspace=${e(workspace)}&file=${e(file)}${opts?.scope ? `&scope=${e(opts.scope)}` : ""}${opts?.session ? `&session=${e(opts.session)}` : ""}`,
		),
	designBundleIfChanged: (agent: string, workspace: string, file: string, etag?: string, opts?: { session?: string; scope?: DesignScope }) =>
		get<
			| { unchanged: true; etag: string }
			| { unchanged?: false; file: string; html: string; assets: Record<string, { mime: string; data: string }>; truncated?: boolean; etag?: string }
		>(`${a(agent)}/design/bundle?workspace=${e(workspace)}&file=${e(file)}${etag ? `&etag=${e(etag)}` : ""}${opts?.scope ? `&scope=${e(opts.scope)}` : ""}${opts?.session ? `&session=${e(opts.session)}` : ""}`),
	designExport: (agent: string, workspace: string, file: string, opts?: { session?: string; scope?: DesignScope }) =>
		get<{ name: string; html: string }>(
			`${a(agent)}/design/export?workspace=${e(workspace)}&file=${e(file)}${opts?.scope ? `&scope=${e(opts.scope)}` : ""}${opts?.session ? `&session=${e(opts.session)}` : ""}`,
		),
	designExportFile: (
		agent: string,
		body: { workspace: string; file: string; format: "pdf" | "png"; width?: number; height?: number; scale?: number; session?: string; scope?: DesignScope },
	) => post<{ mime: string; base64: string }>(`${a(agent)}/design/export`, body),
	designAssetFile: (agent: string, workspace: string, file: string, opts?: { session?: string; scope?: DesignScope }) =>
		get<{ mime: string; base64: string }>(
			`${a(agent)}/design/asset?workspace=${e(workspace)}&file=${e(file)}${opts?.scope ? `&scope=${e(opts.scope)}` : ""}${opts?.session ? `&session=${e(opts.session)}` : ""}`,
		),
	/** This app shows the browser itself: said again and again, so that the agent's browser opens no window of its own. */
	browserEmbedded: () => post<{ ok: boolean }>("/browser/embedded"),
	/** A command of an answer that the owner ran in the app's terminal is still running, or has ended: the conversation is told. */
	terminalRun: (agent: string, session: string, report: { command: string; state: "running" | "ended"; code?: number; seconds: number; output: string }) => post<{ task: number }>(`${a(agent)}/terminal`, { session, ...report }),
	stopProgram: (agent: string, session: string, id: number) => post<{ stopped: boolean }>(`${a(agent)}/programs/stop`, { session, id }),
	swarm: (agent: string, session: string) => get<{ swarm?: SwarmInfo }>(`${a(agent)}/swarm${s(session)}`),
	setSwarm: (agent: string, session: string, what: { objective: string } | { action: "pause" | "resume" | "clear" }) => post<{ swarm?: SwarmInfo; cleared?: boolean }>(`${a(agent)}/swarm`, { session, ...what }),
	goal: (agent: string, session: string) => get<{ goal?: GoalInfo }>(`${a(agent)}/goal${s(session)}`),
	setGoal: (agent: string, session: string, what: { objective: string } | { action: "pause" | "resume" | "clear" }) => post<{ goal?: GoalInfo; cleared?: boolean }>(`${a(agent)}/goal`, { session, ...what }),
	/** Ask an ephemeral side question (`/btw`) without steering, pausing a goal, or mutating history. */
	btw: (agent: string, session: string, question: string) => post<{ id: string }>(`${a(agent)}/btw`, { session, question, wait: false }),
	cancelBtw: (agent: string, id: string) => post<{ cancelled: boolean }>(`${a(agent)}/btw/cancel`, { id }),
	todos: (agent: string, session: string) => get<Todo[]>(`${a(agent)}/todos${s(session)}`),
	live: (agent: string, session: string) => get<{ events: PineEvent[]; running: number[] }>(`${a(agent)}/live${s(session)}`),
	/** The usage windows of the conversation's provider: {} for a provider without them. */
	quota: (agent: string, session: string) => get<{ quota?: Quota }>(`${a(agent)}/quota${s(session)}`),
	/** Boards: those a conversation can use (its own first), one with everything on it, and the owner's hand on it. */
	boards: (agent: string, session: string) => get<BoardBrief[]>(`${a(agent)}/boards${s(session)}`),
	board: (id: number) => get<BoardView>(`/boards/${id}`),
	/** Every board, with the runs that hold one of its tasks: for the view of all of pine. */
	allBoards: () => get<Array<BoardBrief & { runs: number[] }>>("/boards"),
	/** Ongoing work across every agent: boards, step lists, goals and swarms. Falls back to /boards on older daemons. */
	work: async (): Promise<WorkLists> => {
		try {
			return await get<WorkLists>("/work");
		} catch (err) {
			if (err instanceof ApiError && err.status === 404) return { boards: await get<Array<BoardBrief & { runs: number[] }>>("/boards"), todos: [], goals: [], swarms: [] };
			throw err;
		}
	},
	boardPost: (where: number | { agent: string; session: string }, text: string, kind: "task" | "note" = "task") =>
		typeof where === "number" ? post<{ board: number; id: number }>(`/boards/${where}/post`, { text, kind }) : post<{ board: number; id: number }>(`${a(where.agent)}/boards/post`, { session: where.session, text, kind }),
	boardAct: (item: number, action: "reopen" | "answer" | "done" | "remove" | "progress", text?: string, progress?: Omit<BoardProgress, "updatedAt"> | null) => post<{ ok: boolean }>(`/boards/items/${item}`, { action, text, ...(progress !== undefined ? { progress } : {}) }),
	boardRemove: (id: number) => post<{ removed: boolean }>(`/boards/${id}/remove`),
	history: (agent: string, session: string, opts: number | { limit?: number; after?: number; before?: number } = 40) => {
		const q = typeof opts === "number" ? { limit: opts } : { limit: opts.limit ?? 40, after: opts.after, before: opts.before };
		return get<Task[]>(`/tasks${qs({ agent, session, ...q })}`);
	},
	tasks: (agent?: string, limit = 50) => get<Task[]>(`/tasks${qs({ agent, limit })}`),
	searchTasks: (q: string, opts?: { agent?: string; limit?: number }) => get<TaskSearchHit[]>(`/tasks/search${qs({ q, agent: opts?.agent, limit: opts?.limit })}`),
	/** One task, as the daemon has it on record. */
	taskRecord: (task: number) => get<Task>(`/tasks/${task}`),
	// `via`: the answer is read in this app, where a shell code block has a Run button; the agent is told so. The button runs it
	// in a terminal of this computer, so an agent of another machine's pine is not told (`runs`: false): it has no terminal here.
	prompt: (agent: string, prompt: string, session: string, attachments?: Array<{ name: string; data: string }>, whenBusy: "steer" | "queue" = "steer", mentions?: string[], quotes?: SentQuote[], runs = true, references?: SentReference[], designChips?: SentDesignChip[], target?: PromptTarget) => post<{ task: number; steered?: number }>(`${a(agent)}/prompt`, { prompt, session, wait: false, attachments, whenBusy, mentions, quotes, ...(references?.length ? { references } : {}), ...(designChips?.length ? { designChips } : {}), ...(runs ? { via: "app" } : {}), ...(target ? { target } : {}) }),
	transcript: (task: number, full = false) => get<{ task: Task; entries: TranscriptEntry[]; model?: string; thinking?: string }>(`/tasks/${task}/transcript${full ? "?full=1" : ""}`),
	cancel: (task: number) => post<{ cancelled: boolean }>(`/tasks/${task}/cancel`),
	sendNow: (task: number) => post<{ sent: boolean }>(`/tasks/${task}/now`),
	withdraw: (task: number) => post<WithdrawResult>(`/tasks/${task}/withdraw`),
	reset: (agent: string, session: string) => post<{ reset: boolean }>(`${a(agent)}/reset`, { session }),
	untaint: (agent: string, session?: string) => post<{ untainted: boolean }>(`${a(agent)}/untaint`, session !== undefined ? { session } : {}),
	compact: (agent: string, session: string) => post<{ task: number }>(`${a(agent)}/compact`, { session }),
	/** Take back the last message of the owner's; with `to`, that message of theirs and every later one. */
	undo: (agent: string, session: string, to?: number) => post<UndoResult>(`${a(agent)}/undo`, { session, ...(to !== undefined ? { to } : {}) }),
	redo: (agent: string, session: string) => post<UndoResult>(`${a(agent)}/redo`, { session }),
	/** A new conversation that goes on from message `at` of this one (without it: from all of it). */
	branch: (agent: string, session: string, at?: number, worktree = false) => post<{ session: string; tasks: number; outside?: string; worktree?: WorktreeMade }>(`${a(agent)}/branch`, { session, ...(at !== undefined ? { at } : {}), ...(worktree ? { worktree } : {}) }),
	/** A conversation's worktree: where it stands; make one; merge it into its base; bring its base in; discard it. */
	worktree: (agent: string, session: string) => get<{ worktree: WorktreeInfo | null }>(`${a(agent)}/worktree${s(session)}`),
	gitStatus: async (fresh = false): Promise<GitStatus> => {
		try {
			return await get<GitStatus>(`/git/status${fresh ? "?fresh=1" : ""}`);
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) return { folders: {}, worktrees: {} };
			throw e;
		}
	},
	gitBranches: async (dir: string): Promise<RepoBranches> => {
		try {
			return await get<RepoBranches>(`/git/branches?dir=${e(dir)}`);
		} catch (e) {
			if (e instanceof ApiError && e.status === 404) return { repo: false, branches: [] };
			throw e;
		}
	},
	makeWorktree: (agent: string, session: string, name?: string, base?: string) => post<WorktreeMade>(`${a(agent)}/worktree`, { session, ...(name ? { name } : {}), ...(base ? { base } : {}) }),
	adoptWorktree: (agent: string, session: string, path: string) => post<{ folder: string; branch: string; base: string; path: string; repo: string }>(`${a(agent)}/worktree/adopt`, { session, path }),
	nudge: (agent: string, session: string) => get<{ nudge: WorktreeNudge | null }>(`${a(agent)}/nudge${s(session)}`),
	dismissNudge: (agent: string, session: string, paths?: string[]) => post<{ ok: true }>(`${a(agent)}/nudge/dismiss`, { session, ...(paths?.length ? { paths } : {}) }),
	mergeWorktree: (agent: string, session: string, how: "merge" | "squash" = "merge") => post<{ how: string; commit: string; commits: number; updated?: string }>(`${a(agent)}/worktree/merge`, { session, how }),
	updateWorktree: (agent: string, session: string) => post<{ merged: number } | { conflicts: string[] }>(`${a(agent)}/worktree/update`, { session }),
	discardWorktree: (agent: string, session: string, keepBranch = false) => post<{ folder?: string }>(`${a(agent)}/worktree/remove`, { session, keepBranch }),
	setThinking: (agent: string, level: string | null, session?: string) => post<{ thinking?: string; level?: string; override?: string }>(`${a(agent)}/thinking`, session ? { session, level } : { level }),
	setMode: (agent: string, mode: string | null, session?: string, anyway = false, resume = true) => post<{ mode: AgentInfo["mode"]; override?: AgentInfo["mode"]; resumed?: number }>(`${a(agent)}/mode`, { mode, ...(session ? { session } : {}), ...(anyway ? { anyway: true } : {}), ...(resume === false ? { resume: false } : {}) }),
	setModel: (agent: string, model: string | null, session?: string) => post<{ model?: string; override?: string }>(`${a(agent)}/model`, session ? { session, model } : { model }),
	approvals: () => get<Approval[]>("/approvals"),
	decide: (id: string, allow: boolean, always = false, values?: Record<string, string>, persist = false) => post<{ decided: boolean }>(`/approvals/${e(id)}`, { allow, always, values, ...(persist ? { persist: true } : {}) }),
	permissions: () => get<PermissionsList>("/permissions"),
	updatePermissions: (body: { scope: string; add?: PermissionRule; remove?: number }) => post<PermissionsList>("/permissions", body),
	questions: (status: "open" | "answered" | "cancelled" | "all" = "open") => get<KeptQuestion[]>(`/questions${qs({ status, limit: 200 })}`),
	answerQuestion: (id: number, answer: string) => post<{ decided: boolean; task?: number }>(`/questions/${id}/answer`, { answer }),
	cancelQuestion: (id: number) => post<{ decided: boolean }>(`/questions/${id}/cancel`, {}),
	tabs: () => get<{ tabs: Array<{ agent: string; session: string; title?: string }>; active: number; code?: boolean; notify?: boolean; titled?: boolean }>("/ui/tabs"),
	saveTabs: (tabs: Array<{ agent: string; session: string }>, active: number, code: boolean) => post<{ ok: boolean }>("/ui/tabs", { tabs, active, code }),
	sidebar: () => get<{ sidebar: UiSidebar | null }>("/ui/sidebar"),
	saveSidebar: (sidebar: UiSidebar) => post<{ sidebar: UiSidebar }>("/ui/sidebar", sidebar),
	brand: () => get<{ brand: Brand }>("/ui/brand"),
	backgrounds: () => get<{ backgrounds: Record<string, Background> }>("/ui/backgrounds"),
	backgroundPicture: (agent: string) => get<{ picture: string | null }>(`/ui/backgrounds/${e(agent)}`),
	saveBackground: (agent: string, change: BackgroundChange) => post<{ background: Background | null }>(`/ui/backgrounds/${e(agent)}`, change),
	saveBrand: (brand: Brand) => post<{ brand: Brand }>("/ui/brand", brand),
	events: (topic?: string, limit = 200) => get<PineEvent[]>(`/events${qs({ topic, limit })}`),
	emit: (topic: string, payload: unknown) => post<{ id: number }>("/events", { topic, payload }),
	state: (pattern = "#") => get<Array<{ key: string; value: unknown; ts?: number; source?: string }>>(`/state?key=${e(pattern)}`),

	// the folder a conversation works in
	/** With `range` "base": from where the conversation's worktree branch left its base (`since`), committed and not. */
	changes: (agent: string, session: string, range?: "base", folder?: string) => get<{ root: string; repo: boolean; branch?: string; /** The repository's top folder: `files` are paths from there. */ top?: string; worktree?: { branch: string; base: string; ahead: number; behind: number; dirty: number; merged: boolean }; since?: { base: string; sha: string }; files: Change[]; more: boolean }>(`${a(agent)}/view/changes${v(session, folder)}${range ? `&range=${range}` : ""}`),
	diff: (agent: string, session: string, file: string, range?: "base", folder?: string) => get<{ diff: string; truncated: boolean }>(`${a(agent)}/view/diff${v(session, folder)}&path=${e(file)}${range ? `&range=${range}` : ""}`),
	/** pine's home, read-only, for the file browser: a file that holds a secret is marked `secret` and comes without its text. */
	homeTree: (dir: string) => get<{ entries: Array<{ name: string; dir: boolean; size: number; secret?: true }>; more: boolean }>(`/home/tree?path=${e(dir)}`),
	homeFile: (file: string) => get<{ text?: string; size: number; mtime?: number; binary: boolean; truncated: boolean; secret?: true; locked?: "settings" | "pine" }>(`/home/file?path=${e(file)}&max=2000000`),
	/** Raw bytes of a single file in pine's home (for inline previews like PDFs). */
	homeFileBytes: async (file: string) => {
		const res = await post<{ mime?: string; base64?: string }>("/home/download", { path: file });
		if (typeof res?.base64 !== "string") throw new Error("Could not read file bytes.");
		return bytesOf(res.base64);
	},
	/** Saves a file of pine's home that is the owner's to change by hand; pine refuses the others. */
	homeWrite: (file: string, text: string) => post<{ size: number }>("/home/write", { path: file, text }),
	tree: (agent: string, session: string, dir: string, folder?: string) => get<{ entries: Array<{ name: string; dir: boolean; size: number }>; more: boolean }>(`${a(agent)}/view/tree${v(session, folder)}&path=${e(dir)}`),
	file: (agent: string, session: string, file: string, folder?: string) => get<{ text?: string; size: number; mtime?: number; binary: boolean; truncated: boolean }>(`${a(agent)}/view/file${v(session, folder)}&path=${e(file)}&max=2000000`),
	/** Raw bytes of a single file in a conversation's folder (for inline previews like PDFs). */
	fileBytes: async (agent: string, session: string, file: string, folder?: string) => {
		const res = await post<{ mime?: string; base64?: string }>(`${a(agent)}/view/download`, { session, folder, paths: [file] });
		if (typeof res?.base64 !== "string") throw new Error("Could not read file bytes.");
		return bytesOf(res.base64);
	},
	writeFile: (agent: string, session: string, file: string, text: string, folder?: string) => post<{ size: number }>(`${a(agent)}/view/write`, { session, folder, path: file, text }),
	find: (agent: string, session: string, q: string, folder?: string) => get<{ files: string[] }>(`${a(agent)}/view/find${v(session, folder)}&q=${e(q)}`),
	/** Files whose text holds `q`, ignoring case, each with its first line that does. */
	grep: (agent: string, session: string, q: string, folder?: string) => get<{ files: Array<{ path: string; line: number; text: string }> }>(`${a(agent)}/view/grep${v(session, folder)}&q=${e(q)}`),
	/** Makes, renames, copies, moves or deletes files of the conversation's folder; answers with the names as they are now. */
	changeFiles: (agent: string, session: string, change: FileChange, folder?: string) => post<{ paths: string[]; kept?: string[] }>(`${a(agent)}/view/files`, { session, folder, ...change }),
	turn: (agent: string, session: string) => get<{ task?: number; prompt?: string; root?: string; files: Change[]; more: boolean; note?: string }>(`${a(agent)}/view/turn${s(session)}`),
	turnDiff: (agent: string, session: string, file: string) => get<{ diff: string; truncated: boolean }>(`${a(agent)}/view/turndiff${s(session)}&path=${e(file)}`),
	fetchImage: (url: string) => post<{ mime: string; base64: string }>("/images/fetch", { url }),
	/** Recent stable GitHub release summaries (newest first, cached on the daemon); falls back to latestRelease on older daemons. */
	releases: async (fresh = false): Promise<ReleaseSummary[]> => {
		try {
			const res = await get<{ releases: ReleaseSummary[] }>(`/releases/list${fresh ? "?fresh=1" : ""}`);
			if (Array.isArray(res?.releases)) return res.releases;
		} catch { /* fall back to single latest release */ }
		const latest = await api.latestRelease(fresh);
		return latest ? [latest] : [];
	},
	/** Lazily enrich one cached release's gist highlight videos by tag (`vX.Y.Z`). */
	releaseByTag: async (tag: string): Promise<ReleaseSummary | null> => {
		try {
			const res = await get<{ release: ReleaseSummary | null }>(`/releases/tag?tag=${e(tag)}`);
			return res?.release ?? null;
		} catch {
			return null;
		}
	},
	/** Latest stable GitHub release summary (cached on the daemon), or null when unavailable/unsupported. */
	latestRelease: async (fresh = false): Promise<ReleaseSummary | null> => {
		try {
			const res = await get<{ release: ReleaseSummary | null }>(`/releases/latest${fresh ? "?fresh=1" : ""}`);
			return res?.release ?? null;
		} catch {
			return null;
		}
	},
	/** Deterministic AoE2-style release timeline (cached on the daemon), or null when unavailable/unsupported. */
	releaseTimeline: async (fresh = false): Promise<ReleaseTimeline | null> => {
		try {
			const res = await get<{ timeline: ReleaseTimeline | null }>(`/releases/timeline${fresh ? "?fresh=1" : ""}`);
			return res?.timeline ?? null;
		} catch {
			return null;
		}
	},
	/** Cached release highlight media bytes from an allowlisted GitHub media host. */
	releaseMedia: (url: string) => get<{ mime: string; base64: string }>(`/releases/media?url=${e(url)}`),
	/** A daemon media endpoint's bytes and MIME type (the paths `media.*` builds). */
	mediaBytes: (path: string) => get<{ mime: string; base64: string }>(path),
	/** The file on disk behind a daemon media path (for "Show in Finder / Explorer / Files"), or undefined when none exists. */
	mediaPath: async (path: string): Promise<string | undefined> => {
		try {
			return (await get<{ path: string }>(`/media/path?target=${e(path)}`)).path;
		} catch {
			return undefined;
		}
	},
	/** A sound file of an agent's workspace as bytes: what `media.workspace` plays, for the page to measure its levels. */
	workspaceSound: async (agent: string, file: string, session?: string, folder?: string) => bytesOf((await get<{ mime: string; base64: string }>(`${a(agent)}/image?path=${e(file)}${session ? `&session=${e(session)}` : ""}${folder ? `&folder=${e(folder)}` : ""}`)).base64),

	// sources and subscriptions
	sources: () => get<SourceInfo[]>("/sources"),
	/** The sources one agent can listen to, and how a conversation of it does: on its own, as the agent, with all agents. */
	agentSources: (agent: string, session: string) => get<Array<{ name: string; type: string; description?: string; local?: { note?: string }; agent?: { note?: string; session?: string }; global?: { note?: string }; elsewhere: string[] }>>(`${a(agent)}/sources${s(session)}`),
	sourceTypes: () => get<SourceType[]>("/sources/types"),
	proposeSource: (body: { name: string; type: string; options: Record<string, unknown>; agent?: string }) => post<{ does: string[]; opens: boolean; needs: Array<{ name: string; label: string }>; owner?: boolean; tell?: string }>("/sources/propose", body),
	addSource: (body: { name: string; type: string; description: string; options: Record<string, unknown>; agent?: string; own?: boolean; values?: Record<string, string> }) => post<{ name: string; type: string; tell?: string }>("/sources", body),
	removeSource: (name: string, agent?: string) => post<{ removed: boolean; unsubscribed: string[] }>("/sources/remove", { name, agent }),
	setSourceTrust: (name: string, trust: "owner" | "untrusted", agent?: string) => post<{ name: string; scope: string; trust: string }>("/sources/trust", { name, trust, agent }),
	subscribe: (agent: string, source: string, details: Record<string, unknown> = {}) => post<any>(`${a(agent)}/subscribe`, { source, ...details }),
	unsubscribe: (agent: string, source: string, session?: string) => post<{ unsubscribed: boolean; sessions: string[] }>(`${a(agent)}/unsubscribe`, { source, session }),
	subscribeAll: (source: string, details: Record<string, unknown> = {}) => post<any>("/subscribe", { source, ...details }),
	unsubscribeAll: (source: string) => post<{ unsubscribed: boolean }>("/unsubscribe", { source }),
	schedules: (peer?: string) => get<Schedule[]>(`${peerRoot(peer)}/schedules`),
	addSchedule: (body: { name: string; task: string; cron?: string; every?: string; at?: string; start?: boolean; agent?: string; session?: string; replace?: string }) => post<Schedule>("/schedules", body),
	removeSchedule: (name: string, agent?: string) => post<{ removed: boolean }>("/schedules/remove", { name, agent }),
	routes: (peer?: string) => get<Route[]>(`${peerRoot(peer)}/routes`),
	addRoute: (body: Record<string, string | undefined>) => post<{ name: string; lines: string[]; wider?: string }>("/routes", body),
	removeRoute: (name: string) => post<{ removed: boolean }>("/routes/remove", { name }),

	// what the settings pages change
	overview: () => get<Overview>("/overview"),
	/** The skill files pine cannot read, so that no agent has those skills. An older pine has no such call. */
	unreadSkills: () => get<UnreadSkill[]>("/skills/unread"),
	/** What pine has to tell or ask at a start. An older pine has no such call. */
	notices: () => get<{ notices: Notice[] }>("/notices"),
	answerNotice: (id: string, answer: "later" | "seen") => post<{ notices: Notice[] }>(`/notices/${encodeURIComponent(id)}`, { answer }),
	vault: () => get<VaultState>("/vault"),
	vaultDo: (body: { action: "connect"; server: string; email: string; password: string; code?: string } | { action: "unlock"; password: string } | { action: "choose"; place: string; on: boolean } | { action: "lock" | "sync" | "update" | "disconnect" }) => post<VaultState>("/vault", body),
	ownBrowser: () => get<OwnBrowser>("/chrome"),
	connectOwnBrowser: (connect: boolean) => post<OwnBrowser>("/chrome", { connect }),
	settings: () => get<Setting[]>("/settings"),
	storage: () => get<Storage>("/storage"),
	trash: () => get<TrashList>("/storage/trash"),
	restoreTrash: (agent: string, path: string) => post<{ restored: string; kind?: "workspace" | "session" }>("/storage/trash/restore", { agent, path }),
	deleteTrash: (agent: string, path: string) => post<{ freed: number }>("/storage/trash/delete", { agent, path }),
	emptyTrash: (agent?: string) => post<{ freed: number; removed: number }>("/storage/trash/empty", agent ? { agent } : {}),
	tidy: () => post<Record<string, number | boolean>>("/storage/tidy"),
	reviewWorkspaces: () => post<{ started: boolean; task?: number }>("/storage/review"),
	clearStorage: (agent: string, what: "caches" | "scratch" | "trash" | "designs") => post<{ freed: number }>("/storage/clear", { agent, what }),
	removeOrphan: (path: string, how: "fold" | "discard") => post<{ branch?: string }>("/worktrees/remove", { path, how }),
	setSetting: (key: string, value: unknown) => post<{ key: string; now: string; live: boolean }>("/settings", { key, value }),
	// The themes of pine's home, as colors (theme.ts), and the one in force. A pine older than themes has none: an empty list.
	themes: () => get<{ theme: string; chosen: string | null; themes: ThemeEntry[] }>("/themes"),
	/** The views of the panel (src/views.ts): the one in force, none when there is none or `ui.view` is off. */
	views: () => get<{ view: string | null; chosen: string | null; views: Array<{ id: string; native?: boolean; problem?: string }> }>("/views"),
	/** A view's code, its types taken away: run only in the view frame (View.tsx). */
	viewCode: (id: string) => get<{ id: string; code: string } | { id: string; problem: string }>(`/views/${encodeURIComponent(id)}`),
	agentDetail: (agent: string, brief = false) => get<AgentDetail>(`${a(agent)}/detail${brief ? "?brief=1" : ""}`),
	agentCatalogStatus: (agent: string, opts?: { refresh?: boolean }) =>
		get<CatalogSyncStatus>(`/catalogs/agents/${e(agent)}/status${opts?.refresh ? "?refresh=1" : ""}`),
	// What it is for is the first paragraph of `instructions` (the daemon's `purposeOf`).
	createAgent: (body: { id: string; name?: string; instructions: string; model?: string; tools?: string[] }) => post<{ id: string; workspace: string }>("/agents", body),
	importAgent: (body: { source?: string; zipBase64?: string; filename?: string; id?: string; dryRun?: boolean; env?: Record<string, string> }) => post<AgentImportResult>("/agents/import", body),
	catalogs: () => get<{ catalogs: CatalogView[] }>("/catalogs"),
	addCatalog: (body: { source: string; id?: string; name?: string; enabled?: boolean; refresh?: boolean }) =>
		post<{ catalog: CatalogView }>("/catalogs", body),
	setCatalogEnabled: (id: string, enabled: boolean) =>
		post<{ catalog: CatalogView }>(`/catalogs/${e(id)}/enabled`, { enabled }),
	removeCatalog: (id: string) =>
		post<{ removed: true; id: string }>(`/catalogs/${e(id)}/remove`, {}),
	refreshCatalog: (id: string) =>
		post<{ catalog: CatalogView }>(`/catalogs/${e(id)}/refresh`, {}),
	searchCatalog: (id: string, body: { query: string; pageSize?: number }) =>
		post<{ entries: CatalogPluginEntry[]; warnings: string[] }>(`/catalogs/${e(id)}/search`, body),
	installCatalogPlugin: (
		id: string,
		body: { plugin: string; mode?: CatalogInstallMode; id?: string; agentId?: string; dryRun?: boolean; env?: Record<string, string> },
	) => post<CatalogInstallResult>(`/catalogs/${e(id)}/install`, body),
	p2pCatalogs: () => get<P2PCatalogSnapshot>("/catalogs/p2p"),
	refreshP2PCatalogs: (body: { sourceKind?: P2PSourceKind; sourceId?: string } = {}) =>
		post<P2PCatalogSnapshot>("/catalogs/p2p/refresh", body),
	invokeP2PCatalogAgent: (body: {
		sourceKind: P2PSourceKind;
		sourceId: string;
		agentId: string;
		prompt?: string;
		message?: A2AMessage;
		configuration?: { returnImmediately?: boolean; historyLength?: number };
	}) => post<A2ASendResponse>("/catalogs/p2p/invoke", body),
	cloneP2PCatalogAgent: (body: {
		sourceKind: P2PSourceKind;
		sourceId: string;
		agentId: string;
		id?: string;
		dryRun?: boolean;
		env?: Record<string, string>;
	}) => post<P2PCloneResult>("/catalogs/p2p/clone", body),
	agentExportInfo: (agent: string) => get<AgentExportInventory>(`${a(agent)}/export`),
	exportAgentPreview: (agent: string, body: AgentExportOptions = {}) =>
		post<AgentExportPreview>(`${a(agent)}/export`, { dryRun: true, ...body }),
	exportAgent: (agent: string, body: AgentExportOptions & { outDir: string }) =>
		post<{ agentId: string; outDir: string; skills: string[]; mcpServers: string[]; automations: AgentImportAutomations; requiredEnv: string[] }>(`${a(agent)}/export`, { format: "dir", ...body }),
	updateAgent: (agent: string, change: Record<string, unknown>) => post<{ lines: string[]; warnings: string[] }>(`${a(agent)}/update`, change),
	updateMemory: (agent: string, task: number, action: "edit" | "revert" | "restore", text?: string, file?: string, scope?: InstructionScope) =>
		post<{ memoryUpdate: MemoryUpdate; instructionUpdates?: MemoryUpdate[] }>(`${a(agent)}/memory/update`, {
			task,
			action,
			...(text !== undefined ? { text } : {}),
			...(file ? { file } : {}),
			...(scope ? { scope } : {}),
		}),
	setSubscriptionsPaused: (agent: string, paused: boolean) => post<{ subscriptions: number; schedules?: number; subscriptionsPaused: boolean }>(`${a(agent)}/subscriptions`, { paused }),
	// Another id for an agent: its own address, with the agent's name once more ("rename" is a conversation's).
	renameAgent: (agent: string, to: string) => post<{ id: string; routes: string[]; addresses: string[]; problem?: string }>(`${a(agent)}/id`, { agent, to }),
	eraseAgent: (agent: string, keepFiles: boolean) => post<{ kept?: string; problem?: string }>(`${a(agent)}/erase`, { agent, keepFiles }),
	shared: () => get<Array<{ name: string; about: string; text: string }>>("/shared"),
	setShared: (name: string, text: string) => post<{ ok: boolean }>("/shared", { name, text }),
	extensions: (peer?: string) => get<Extension[]>(`${peerRoot(peer)}/extensions`),
	piExtensions: () => get<PiExtension[]>("/extensions/pi"),
	proposeExtension: (source: string) => post<ExtensionProposal>("/extensions/propose", { source }),
	installExtension: (body: { source: string; agent?: string; scripts?: boolean }) => post<Extension>("/extensions", body),
	removeExtension: (source: string, agent?: string) => post<{ removed: boolean }>("/extensions/remove", { source, agent }),
	updateExtension: (source: string, agent?: string, check?: boolean) => post<{ from: string | null; to: string | null; source: string | null; updated: boolean }>("/extensions/update", { source, agent, check }),
	skills: (peer?: string) => get<Skill[]>(`${peerRoot(peer)}/skills`),
	skillsFor: (agent: string, session: string, folder?: string, ref?: string) => {
		const q = new URLSearchParams({ agent, session });
		if (folder) q.set("folder", folder);
		if (ref) q.set("ref", ref);
		return get<Skill[]>(`/skills?${q.toString()}`);
	},
	addSkill: (body: { name: string; description: string; instructions: string; agent?: string }) => post<{ name: string; dir: string; replaced: boolean }>("/skills", body),
	removeSkill: (name: string, agent?: string, session?: string) => post<{ removed: boolean; trashed?: boolean }>("/skills/remove", { name, agent, session }),
	/** The skill folders agents keep themselves. An older pine has no such call. */
	skillFolders: () => get<SkillFolder[]>("/skills/folders"),
	addSkillFolder: (agent: string, folder: string) => post<{ agent: string; dir: string; skills: string[]; unread: number }>("/skills/folder", { agent, folder }),
	removeSkillFolder: (agent: string, folder: string) => post<{ removed: boolean; skills: string[] }>("/skills/folder/remove", { agent, folder }),
	mcp: (peer?: string) => get<McpServer[]>(`${peerRoot(peer)}/mcp`),
	mcpStates: () => get<Record<string, string>>("/mcp/states"),
	addMcp: (name: string, server: Record<string, unknown>, agent?: string) => post<{ ok: boolean }>("/mcp", { name, server, agent }),
	updateMcp: (name: string, patch: { approve?: "never" | "tainted" | "always"; taints?: boolean; allowTools?: string[] }, agent?: string) => post<{ ok: boolean }>("/mcp", { name, agent, update: true, ...patch }),
	removeMcp: (name: string, agent?: string) => post<{ ok: boolean }>("/mcp", { name, agent, remove: true }),
	mcpLogin: (name: string, agent?: string) => post<{ code: number; out: string }>("/mcp/login", { name, agent }),
	modelServers: () => get<ModelServer[]>("/models/servers"),
	/** The model servers on the usual ports of this computer, asked by the daemon. */
	localServers: () => get<{ found: LocalServer[] }>("/models/local"),
	addModelServer: (body: { name: string; url: string; key?: string; context?: number }) => post<{ models: string[]; chosen?: string }>("/models/servers", body),
	/** Re-query a connected model server and sync its models in models.json. */
	refreshModelServer: (name: string) => post<{ name: string; models: string[]; added: string[]; removed: string[]; chosen?: string }>("/models/servers/refresh", { name }),
	/** How many runs a model takes at a time: a number, or `null` for pine's own limit. */
	limitModel: (name: string, model: string, limit: number | null) => post<{ name: string; model: string; limit?: number; runs: number }>("/models/servers/limit", { name, model, limit }),
	removeModelServer: (name: string) => post<{ removed: boolean }>("/models/servers/remove", { name }),
	providers: (peer?: string) => get<Provider[]>(`${peerRoot(peer)}/models/providers`),
	setProviderHidden: (provider: string, hidden: boolean) => post<{ provider: string; hidden: boolean; providers: string[] }>("/models/providers/hidden", { provider, hidden }),
	/** Models kept out of pickers (`providers.hiddenModels` in pine.json). */
	hiddenModels: (peer?: string) => get<string[]>(`${peerRoot(peer)}/models/hidden`),
	setModelHidden: (model: string, hidden: boolean) => post<{ model: string; hidden: boolean; models: string[] }>("/models/hidden", { model, hidden }),
	/** The programs of the Agent Client Protocol that are installed. */
	acp: () => get<AcpPrograms>("/acp"),
	/** What can be installed: read from the ACP Registry on the web, so only when the owner asks. */
	acpAvailable: () => get<AcpAvailable[]>("/acp/available"),
	acpInstall: (id: string) => post<AcpAnswer>("/acp/add", { id }),
	acpRefresh: (id: string) => post<AcpAnswer>("/acp/refresh", { id }),
	acpRemove: (id: string) => post<{ ok: boolean }>("/acp/remove", { id }),
	acpLogin: (id: string) => post<AcpSignIn>("/acp/login", { id }),
	acpLoginCode: (id: string, code: string) => post<{ ok: boolean }>("/acp/login/code", { id, code }),
	acpLoginCancel: (id: string) => post<{ ok: boolean }>("/acp/login/cancel", { id }),
	decisions: () => get<Decisions>("/decisions"),
	addDecision: (body: { name: string; server?: string; url?: string; model?: string; local?: boolean; key?: string }) => post<{ name: string; model: string; where: string; lines: string[] }>("/decisions", body),
	removeDecision: (name: string) => post<{ removed: boolean }>("/decisions/remove", { name }),
	search: () => get<WebSearch>("/search"),
	searchKey: (engine: "brave" | "keenable", key: string) => post<WebSearch>("/search/key", { engine, key }),
	searchKeyRemove: (engine: "brave" | "keenable") => post<WebSearch>("/search/key/remove", { engine }),
	typesafeSignIn: (key: string) => post<{ signedIn: boolean }>("/decisions/typesafe", { key }),
	typesafeSignOut: () => post<{ signedIn: boolean }>("/decisions/typesafe/remove", {}),
	login: (provider: string, type?: "api_key" | "oauth") => post<{ id: string }>("/models/login", { provider, type }),
	loginState: (id: string) => get<LoginState>(`/models/login/${e(id)}`),
	loginAnswer: (id: string, body: { answer: string } | { cancel: true }) => post<{ ok: boolean }>(`/models/login/${e(id)}`, body),
	logout: (provider: string) => post<{ ok: boolean }>("/models/logout", { provider }),
	peers: () => get<PeersStatus>("/peers"),
	peersSetSettings: (body: { enabled?: boolean; visible?: boolean; service?: string }) => post<PeersStatus>("/peers/settings", body),
	peersAdd: (body: { name: string; sshHost: string; access?: PeerAccess; trust?: PeerTrust; agents?: string[]; approval?: PeerApproval; rateLimit?: number; files?: boolean }) => post<{ peer: PeerSummary }>("/peers/add", body),
	peersInvite: (body: { name: string; access?: PeerAccess; trust?: PeerTrust; agents?: string[]; approval?: PeerApproval; rateLimit?: number; files?: boolean }) => post<{ invite: PeerInvite & { link: string } }>("/peers/invite", body),
	peersRevokeInvite: (id: string) => post<{ revoked: boolean }>("/peers/invite/revoke", { id }),
	peersJoin: (body: { link: string; name?: string; access?: PeerAccess; trust?: PeerTrust; agents?: string[]; approval?: PeerApproval; rateLimit?: number; files?: boolean }) => post<{ peer: PeerSummary }>("/peers/join", body),
	peersUpdate: (body: { name: string; rename?: string; access?: PeerAccess; trust?: PeerTrust; agents?: string[]; approval?: PeerApproval; rateLimit?: number; files?: boolean; models?: string[]; modelRate?: number }) => post<{ peer: PeerSummary }>("/peers/update", body),
	peersRemove: (name: string) => post<{ removed: boolean }>("/peers/remove", { name }),
	peersRefresh: (name: string) => post<{ agents: PeerRemoteAgent[] }>("/peers/refresh", { name }),
	peersNearby: () => get<{ peers: NearbyPeer[] }>("/peers/nearby"),
	peersPairNearby: (body: { peerId: string; name?: string; trust?: PeerTrust; agents?: string[]; service?: string; nonce?: string }) => post<{ peer: PeerSummary; code: string }>("/peers/nearby/pair", body),
	peersCancelNearby: (peerId: string) => post<{ cancelled: boolean }>("/peers/nearby/cancel", { peerId }),
	peersAnswerNearby: (id: string, allow: boolean, opts?: { name?: string; trust?: PeerTrust; agents?: string[] }) => post<{ ok: boolean; peer?: PeerSummary; pausedUntil?: number }>("/peers/nearby/answer", { id, allow, ...opts }),
	peersChats: () => get<{ chats: DirectPeerChatSummary[] }>("/peers/chats"),
	peersChat: (peer: string, agent: string, session: string) => get<{ meta?: { peer: string; agent: string; session: string; title: string; remoteSession?: string; model?: string; thinking?: string; mode?: string }; messages: DirectPeerMessage[]; running?: boolean; startedAt?: number; liveEvents?: PineEvent[]; liveTask?: number }>(`/peers/chat?peer=${e(peer)}&agent=${e(agent)}&session=${e(session)}`),
	peersSendChat: (body: { peer: string; agent: string; session?: string; text: string; title?: string; attachments?: Array<{ name: string; data: string }>; wait?: boolean; model?: string; thinking?: string; mode?: string }) => post<{ session?: string; user: DirectPeerMessage; status?: "running"; reply?: DirectPeerMessage; files?: Array<{ name: string; size: number }> }>("/peers/chat", body),
	peersCancelChat: (peer: string, agent: string, session: string) => post<{ cancelled: boolean }>("/peers/chat/cancel", { peer, agent, session }),
	peersDeleteChat: (peer: string, agent: string, session: string) => post<{ deleted: boolean }>("/peers/chat/delete", { peer, agent, session }),
	shares: () => get<SharesResponse>("/shares"),
	shareInvite: (agent: string, session: string, role: ShareRole = "viewer") => post<CreatedShareInvite>("/shares/invite", { agent, session, role }),
	shareUpdateGrant: (id: string, role: ShareRole) => post<{ ok: boolean; grant: ShareGrantSummary }>("/shares/grant/update", { id, role }),
	shareSetRoomBoards: (agent: string, session: string, boards: string[]) => post<{ ok: boolean; exposedBoards: string[] }>("/shares/room/boards", { agent, session, boards }),
	shareRevokeInvite: (id: string) => post<{ ok: boolean }>("/shares/invite/revoke", { id }),
	shareRevokeGrant: (id: string) => post<{ ok: boolean }>("/shares/grant/revoke", { id }),
	shareRemoveAgent: (agent: string, session: string, targetAgent: string, grantId?: string) =>
		post<{ ok: boolean }>("/shares/agent/remove", { agent, session, targetAgent, ...(grantId ? { grantId } : {}) }),
	shareTyping: (agent: string, session: string, active: boolean) =>
		post<{ ok: boolean }>("/shares/typing", { agent, session, active }),
	shareSeen: (agent: string, session: string, taskId: number) =>
		post<{ ok: boolean }>("/shares/seen", { agent, session, taskId }),
	shareStop: (agent: string, session: string) => post<{ ok: boolean; revokedGrants: number; revokedInvites: number }>("/shares/stop", { agent, session }),
	remoteShare: (id: string) => get<RemoteShareSummary>(`/shares/remote/${e(id)}`),
	remoteShareRedeem: (body: { link: string; displayName?: string }) => post<RemoteShareSummary>("/shares/remote/redeem", body),
	remoteShareConnect: (id: string) => post<RemoteShareSummary>("/shares/remote/connect", { id }),
	remoteShareSend: (id: string, text: string, media?: string[]) =>
		post<{ ok: boolean; taskId: number; ts: number }>("/shares/remote/send", { id, text, ...(media?.length ? { media } : {}) }),
	remoteShareUpload: (id: string, data: string) =>
		post<{ file: string; ref: string; urlToken: string; mime: string }>("/shares/remote/upload", { id, data }),
	remoteShareAsk: (id: string, agent: string, text: string, grantId?: string) =>
		post<{ ok: boolean; answer?: string; taskId?: number; agent?: string; hostName?: string }>("/shares/remote/ask", {
			id,
			agent,
			text,
			wait: false,
			...(grantId ? { grantId } : {}),
		}),
	remoteShareRunLocal: (id: string, agent: string, text: string) =>
		post<{ ok: boolean; answer?: string; taskId?: number }>("/shares/remote/run-local", { id, agent, text, wait: false }),
	remoteShareTyping: (id: string, active: boolean) => post<{ ok: boolean }>("/shares/remote/typing", { id, active }),
	remoteShareSeen: (id: string, taskId: number) => post<{ ok: boolean }>("/shares/remote/seen", { id, taskId }),
	remoteShareCursor: (
		id: string,
		body: { surface: "canvas" | "design"; targetId: string; x?: number; y?: number; visible?: boolean; label?: string; data?: unknown },
	) => post<{ ok: boolean }>("/shares/remote/cursor", { id, ...body }),
	remoteShareCanvasList: (id: string) => get<{ state: CanvasSessionState; cursors: SurfaceCursor[] }>(`/shares/remote/${e(id)}/canvas`),
	remoteShareCanvasDoc: (id: string, canvasId: string) => get<{ doc: CanvasDoc; cursors: SurfaceCursor[] }>(`/shares/remote/${e(id)}/canvas/doc?id=${e(canvasId)}`),
	remoteShareCanvasAsset: (id: string, canvasId: string, file: string) =>
		get<{ path: string; mime: string; hash: string; data: string }>(`/shares/remote/${e(id)}/canvas/asset?id=${e(canvasId)}&file=${e(file)}`),
	remoteShareCanvasWrite: (
		shareId: string,
		body: { id?: string; title?: string; html?: string; edits?: CanvasHtmlEdit[]; state?: Record<string, unknown>; open?: boolean },
	) => post<{ doc: CanvasDoc }>("/shares/remote/canvas/write", { shareId, ...body }),
	remoteShareCanvasPatch: (shareId: string, id: string, ops: CanvasStateOp[]) =>
		post<{ id: string; rev: number; state: Record<string, unknown> }>("/shares/remote/canvas/patch", { shareId, id, ops }),
	remoteShareCanvasErrors: (shareId: string, id: string, version: number, errors: Array<{ kind: "console" | "uncaught" | "blocked"; text: string }>) =>
		post<{ ok: boolean }>("/shares/remote/canvas/errors", { shareId, id, version, errors }),
	remoteShareCanvasSend: (shareId: string, body: { id: string; text?: string; data?: unknown; target?: string }) =>
		post<{ ok: boolean; taskId: number; ts: number }>("/shares/remote/canvas/send", { shareId, ...body }),
	remoteShareDesign: (id: string) => get<{ snapshot: SharedDesignSnapshot | null; cursors: SurfaceCursor[] }>(`/shares/remote/${e(id)}/design`),
	remoteShareBoards: (id: string) =>
		get<{
			boards: Array<{
				id: number;
				name: string;
				scope?: "local" | "agent";
				counts: { open: number; taken: number; done: number; failed: number; blocked: number; notes: number };
			}>;
		}>(`/shares/remote/${e(id)}/boards`),
	remoteShareBoardRead: (id: string, opts?: { board?: string; scope?: "local" | "agent"; id?: number }) => {
		const params = new URLSearchParams();
		if (opts?.board !== undefined) params.set("board", opts.board);
		if (opts?.scope !== undefined) params.set("scope", opts.scope);
		if (opts?.id !== undefined) params.set("id", String(opts.id));
		const qs = params.toString();
		return get<{
			boardId?: number;
			boardName?: string;
			boardScope?: "local" | "agent";
			cached?: boolean;
			cachedAt?: number;
			counts: { open: number; taken: number; done: number; failed: number; blocked: number; notes: number };
			items: Array<{
				id: number;
				board: number;
				kind: "task" | "note";
				text: string;
				data?: Record<string, unknown>;
				state?: "open" | "taken" | "done" | "failed" | "blocked" | "";
				by: string;
				trust?: "owner" | "untrusted";
				tainted?: string;
				holder?: string;
				run?: number;
				result?: string;
				after?: number[];
				about?: number;
				progress?: BoardProgress;
				artifacts?: BoardArtifactRef[];
				created?: number;
				updated?: number;
			}>;
		}>(`/shares/remote/${e(id)}/boards/read${qs ? `?${qs}` : ""}`);
	},
	remoteShareBoardPost: (
		shareId: string,
		body: { board?: string; scope?: "local" | "agent"; create?: boolean; kind?: "task" | "note"; text: string },
	) =>
		post<{
			boardId: number;
			boardName: string;
			counts: { open: number; taken: number; done: number; failed: number; blocked: number; notes: number };
		}>("/shares/remote/boards/post", { shareId, ...body }),
	remoteShareBoardAct: (
		shareId: string,
		body: { id: number; action: "reopen" | "answer" | "done" | "remove"; text?: string },
	) => post<{ ok: boolean }>("/shares/remote/boards/act", { shareId, ...body }),
	remoteShareBoardRemove: (shareId: string, body: { board?: string; id?: number }) =>
		post<{
			removed: boolean;
			boardId?: number;
			boardName?: string;
			counts?: { open: number; taken: number; done: number; failed: number; blocked: number; notes: number };
		}>("/shares/remote/boards/remove", { shareId, ...body }),
	remoteShareBoardTakeOver: (shareId: string, body?: { board?: string; scope?: "local" | "agent"; agent?: string }) =>
		post<{
			agent: string;
			session: string;
			boardId: number;
			boardName: string;
			inviteLink: string;
			copiedTasks: number;
			copiedNotes: number;
			copiedArtifacts: number;
			missingArtifacts: number;
			offline: boolean;
		}>("/shares/remote/boards/takeover", { shareId, ...(body ?? {}) }),
	remoteShareLeave: (id: string) => post<{ ok: boolean }>("/shares/remote/leave", { id }),
	remoteShareProfile: (displayName: string) => post<{ displayName: string }>("/shares/remote/profile", { displayName }),
	remoteShareA2ACards: (id: string, agent?: string) =>
		get<A2ACardResponse>(`/shares/remote/${e(id)}/a2a/card${agent ? `?agent=${e(agent)}` : ""}`),
	remoteShareA2ASend: (
		id: string,
		body: { agent?: string; message: A2AMessage; configuration?: { returnImmediately?: boolean; historyLength?: number } },
	) => post<A2ASendResponse>(`/shares/remote/${e(id)}/a2a/send`, body),
	remoteShareA2ACancel: (id: string, taskId: string) =>
		post<A2ATask>(`/shares/remote/${e(id)}/a2a/cancel`, { id: taskId }),
};

export type PeerTrust = "owner" | "untrusted";
export type PeerApproval = "ask" | "auto";

export interface PeerRemoteAgent {
	id: string;
	description?: string;
}

export type PeerAccess = "full" | "models";

export interface PeerSummary {
	/** Its address, as in `main@<name>`; `computerName()` is what the owner reads. */
	name: string;
	/** An older daemon sends neither of these two. */
	label?: string;
	/** What it may do on this computer: everything, or only use the models shared with it. */
	access?: PeerAccess;
	peerId: string;
	shortId: string;
	trust: PeerTrust;
	agents: string[];
	approval: PeerApproval;
	rateLimit: number;
	usage: number;
	files: boolean;
	/** What this computer lets the peer use of its models: "*", "provider/*" or "provider/model". An older daemon sends none of these four. */
	models?: string[];
	/** Model requests an hour it may make; 0 is no limit. */
	modelRate?: number;
	modelUsage?: number;
	/** The models it lets this computer use. */
	borrowed?: string[];
	transport: "webrtc" | "ssh";
	sshHost?: string;
	service?: string;
	online: boolean;
	remoteAgents: PeerRemoteAgent[];
	addedAt: number;
}

export interface RemoteTargetEntry {
	target: string;
	/** What it is called; an older daemon sends none. */
	label?: string;
	/** The name its owner there gave it. */
	name?: string;
	/** Whether it is that pine's main agent. */
	main?: boolean;
	agent: string;
	peer: string;
	description?: string;
	model?: string;
	thinking?: string;
	mode?: string;
	online: boolean;
	trust: PeerTrust;
	files: boolean;
}

export interface PeerInvite {
	id: string;
	name: string;
	label?: string;
	trust: PeerTrust;
	agents: string[];
	approval: PeerApproval;
	rateLimit: number;
	files: boolean;
	service: string;
	expiresAt: number;
	link?: string;
}

export interface PeerLanRequest {
	id: string;
	peerId: string;
	shortId: string;
	publicKey: string;
	code: string;
	receivedAt: number;
}

export interface PeerLanOutgoing {
	peerId: string;
	shortId: string;
	name: string;
	code?: string;
	startedAt: number;
}

export interface NearbyPeer {
	peerId: string;
	shortId: string;
	host?: string;
	service: string;
	nonce: string;
	seenAt: number;
}

export interface PeersStatus {
	peerId: string;
	shortId: string;
	publicKey: string;
	enabled: boolean;
	visible: boolean;
	service: string;
	webrtcAvailable: boolean;
	webrtcReason?: string;
	hostOnline: boolean;
	peers: PeerSummary[];
	invites: PeerInvite[];
	nearby?: NearbyPeer[];
	lanPending: PeerLanRequest[];
	lanOutgoing?: PeerLanOutgoing[];
	lanPausedUntil: number;
	remoteAgents: RemoteTargetEntry[];
}

export interface DirectPeerMessage {
	id: string;
	role: "user" | "assistant" | "error";
	text: string;
	files?: string[];
	/** What the turn asked the owner, and the peer's task that did. */
	asked?: AskedQuestion[];
	task?: number;
	ts: number;
}

export type { ChatParticipantMeta, GuestBroughtAgent, PromptTarget, RoomAgentInfo, ShareRole };

export interface ShareAgentMeta {
	id: string;
	color?: string;
	initials?: string;
	/** The shape of its avatar, where the owner chose one (`FACES`). */
	shape?: string;
	material?: string;
	expression?: string;
	description?: string;
}

export interface ShareInviteSummary {
	id: string;
	agent: string;
	session: string;
	role: ShareRole;
	createdAt: number;
	expiresAt: number;
	uses?: number;
}

export interface ShareGrantSummary {
	id: string;
	agent: string;
	session: string;
	role: ShareRole;
	guestId: string;
	device: string;
	createdAt: number;
	lastSeenAt: number;
	online: boolean;
	/** True when this grant belongs to a paired `trust: "owner"` peer (read-only Owner peer badge). */
	ownerPeer?: boolean;
	broughtAgents?: GuestBroughtAgent[];
}

export interface RoomBoardBrief {
	id: number;
	name: string;
	scope?: "local" | "agent";
	counts: { open: number; taken: number; done: number; failed: number; blocked: number; notes: number };
}

export interface ConversationShareSummary {
	agent: string;
	session: string;
	invites: ShareInviteSummary[];
	grants: ShareGrantSummary[];
	onlineCount: number;
	roomAgents?: RoomAgentInfo[];
	/** `scope: "agent"` boards explicitly exposed in this shared room. */
	exposedBoards?: string[];
	/** All `scope: "agent"` boards owned by this room's host agent. */
	availableAgentBoards?: RoomBoardBrief[];
}

export interface RemoteShareSummary {
	id: string;
	role: ShareRole;
	grantId: string;
	hostPeerId: string;
	hostName: string;
	remoteAgent: string;
	remoteSession: string;
	title: string;
	agentMeta?: ShareAgentMeta;
	broughtAgents?: string[];
	addedAt: number;
	lastSeenAt: number;
	online: boolean;
	revoked?: boolean;
	/** True when this room is verified locally and on host as an owner-peer-only room. */
	ownerRoom?: boolean;
	/** True when this specific grant is verified as a paired owner peer. */
	ownerPeer?: boolean;
	/** Effective board access level for this remote share. */
	boardAccess?: "owner" | "collaborator" | "none";
	/** `scope: "agent"` boards exposed in this room by the host. */
	exposedBoards?: string[];
	snapshot?: GuestShareSnapshot;
}

export interface SharesResponse {
	enabled: boolean;
	webrtc: boolean;
	shares: ConversationShareSummary[];
	remote?: RemoteShareSummary[];
	displayName?: string;
}

export interface CreatedShareInvite {
	id: string;
	agent: string;
	session: string;
	role: ShareRole;
	link: string;
	createdAt: number;
	expiresAt: number;
}

export interface DirectPeerChatSummary {
	id: string;
	peer: string;
	agent: string;
	target: string;
	session: string;
	title: string;
	updatedAt: number;
	count: number;
	running?: boolean;
	startedAt?: number;
	pinned?: boolean;
	zone?: string;
	archived?: number;
}

/** Addresses of pictures, videos and sounds the daemon serves. The main process adds the token. */
/** Where a conversation's browser is. `open`: a page is open and there is a picture of it. */
export interface BrowserState {
	open: boolean;
	tabs: Array<{ title: string; url: string }>;
	current: number;
	window: boolean;
	/** How many pixels of the picture make one point of the page: 2, as sharp as a Retina display draws. (1 from a pine before it said.) */
	scale?: number;
	/** The browser is the Pine app's own, and these are its tabs there (electron/browser-host.ts): the app lays the page itself over the panel. */
	room?: string;
	/** The browser is the owner's own (Chrome, Brave, Edge with pine's extension): its pages are tabs there, and none is drawn here. */
	own?: boolean;
	/** A navigation the owner started is still waiting for the page to commit. */
	loading?: boolean;
	/** Why the last thing asked for was not done. */
	error?: string;
	/** The addresses the agent opened in this conversation, newest first. */
	visited?: string[];
	/** False when the agent does not have the built-in browser tool configured (omitted when available). */
	available?: boolean;
}

/** What the owner chose behind an agent's conversations: nothing in it for none, `dim` alone to keep the background. */
export type BackgroundChange = { preset?: string; picture?: string; dim?: number };

export type { ComputerActivity, ComputerMode, ComputerPointer, ComputerState };

export const media = createMediaUrls(MEDIA_BASE);

export { MEDIA_THUMB_WIDTHS, type MediaThumbWidth };

/** Append `?w=320|640|960|1280|1920` to a daemon raster image URL; leaves non-daemon, video, audio, and SVG URLs unchanged. */
export const mediaVariant = (url: string, w: MediaThumbWidth): string => buildMediaVariant(url, w, MEDIA_BASE);

/** Build a responsive `srcSet` (`320w, 640w, 960w, 1280w, 1920w`) for a daemon raster image URL, or undefined otherwise. */
export const mediaSrcSet = (url: string): string | undefined => buildMediaSrcSet(url, MEDIA_BASE);
