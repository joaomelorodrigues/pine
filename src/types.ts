import type { Level, Mode } from "./config.ts";
import type { CallTiming } from "./util.ts";
import type { DesignTouch, SentDesignChip } from "./design.ts";
import type { ChatParticipantMeta } from "./live-links.ts";
import type { SentQuote } from "./quotes.ts";
import type { SentReference } from "./references.ts";
import type { InstructionScope, MemoryUpdate, ToolEditDiff } from "./memory-diff.ts";

export type { InstructionScope, MemoryUpdate, ToolEditDiff };
/** Where a handler's answer should go: an event on `topic` whose payload is `payload` plus `text`. */
export interface ReplyTarget {
	topic: string;
	payload?: Record<string, unknown>;
}

export interface PineEvent {
	/** Row id in the event log; 0 for events published with `persist: false`. */
	id: number;
	/** Monotonic sequence number within this daemon run, set on every published event (including `persist: false`). */
	seq?: number;
	ts: number;
	topic: string;
	/** Who published it: "source:<name>", "router", "timer", "http", or "agent:<id>". */
	source: string;
	payload: unknown;
	/** Id of the event that led to this one. */
	cause?: number;
	/** How many agent or router steps separate this event from an outside trigger. */
	hops: number;
	reply?: ReplyTarget;
	/**
	 * "owner": the content was written by a person the configuration names as owner (an
	 * allow-listed chat user, the authenticated control API, a schedule). Everything else is
	 * "untrusted": data that may try to give instructions.
	 */
	trust: Trust;
}

export type Trust = "owner" | "untrusted";

export interface PublishOptions {
	source?: string;
	cause?: PineEvent | null;
	reply?: ReplyTarget;
	/** false keeps the event out of the log (telemetry, progress). Subscribers still get it. */
	persist?: boolean;
	/** Set when the publisher is acting for an agent or a route, so loops can be cut. */
	hop?: boolean;
	/** Default "untrusted". */
	trust?: Trust;
}

export type TaskStatus = "pending" | "running" | "done" | "failed" | "cancelled";
export type TaskKind = "event" | "prompt" | "delegate" | "thread" | "subagent" | "notify" | "guest" | "room" | "join" | "notice";

export interface ImageRef {
	/** Absolute file path, or base64 data when `data` is set. */
	path?: string;
	data?: string;
	mimeType: string;
}

/** An owner-attached file saved into `<workspace>/inbox/` when the message was submitted. */
export interface AttachmentRef {
	/** Original file name as the owner attached it. */
	name: string;
	/** Absolute path inside `<workspace>/inbox/`. */
	path: string;
	mimeType?: string;
}

/** An attachment restored to a UI composer after `/undo` or withdrawing a waiting message. */
export interface RestoredAttachment {
	name: string;
	size: number;
	/** base64 */
	data: string;
	mimeType?: string;
}

/** A question an agent asked its owner (`question`), as pine cleaned it: a header of 12 characters, optional shared reference media, two or more options or none. */
export interface AskedQuestion {
	question: string;
	header?: string;
	/** Local image, video, or audio paths shown as shared reference media above the options (never URLs). */
	media?: string[];
	/** Two or more answers to pick from, or none: then the owner answers in words. */
	options?: Array<{ label: string; description?: string; media?: string }>;
	/** Several options may be picked. Only with options. */
	multiSelect?: true;
	/** When it was asked (ms): a message of the owner's steered into the turn after this answers it, one before does not. */
	when?: number;
}

export type CanvasTargetRef = { kind?: "local"; agent: string; session: string } | { kind: "remote"; shareId: string };

export interface TaskArtifactMeta {
	id: string;
	name: string;
	mediaType: string;
	bytes: number;
	sha256?: string;
	fromAgent?: string;
	fromPeer?: string;
	taskId?: string;
	/** Host-only local path inside a receiving workspace inbox or local deliverable (NEVER sent to remote guests). */
	localPath?: string;
	kind?: "file" | "folder";
	storage?: "staged" | "local";
	fileCount?: number;
	entries?: Array<{ name: string; bytes: number; mediaType?: string }>;
	missing?: boolean;
}

export interface TaskMeta {
	/**
	 * For a task another agent handed on: the files its run gave back with give_files, as the copies
	 * lie in the workspace of the agent that asked. Said with the answer, so that the asker finds them.
	 */
	handed?: string[];
	/** Staged file artifacts published or delivered during this task turn. */
	artifacts?: TaskArtifactMeta[];
	quotes?: SentQuote[];
	references?: SentReference[];
	designChips?: SentDesignChip[];
	designTouches?: DesignTouch[];
	/** Persistent diff of `MEMORY.md` modified during this owner turn (never forwarded to guests/peers; legacy single-file mirror). */
	memoryUpdate?: MemoryUpdate;
	/** Persistent diffs of all agent instruction `.md` files modified during this owner turn (never forwarded to guests/peers). */
	instructionUpdates?: MemoryUpdate[];
	/** Shared-room conversation whose Canvas this delegated room-agent turn operates on. */
	canvasTarget?: CanvasTargetRef;
	/**
	 * What a UI shows of the message instead of `prompt`: with `quotes`, what was typed after them; without,
	 * the owner's own words where pine wrote its own around them (the first message of a goal or a swarm),
	 * and of a note of pine's (`notify`), what it reports without its instructions to the agent.
	 */
	body?: string;
	images?: ImageRef[];
	attachments?: AttachmentRef[];
	/** Deliver the result to this agent session as a new message when the task ends. `untold`: its asker was not told yet (set at the start, cleared when told; one that ended while pine stopped is told after the next start). */
	notify?: { agent: string; session: string; untold?: boolean };
	batch?: { ids: number[]; told?: boolean };
	/** Agents above this task in the delegation chain, outermost first. */
	chain?: string[];
	/** The task at the top of this task's delegation tree (its own id for a top-level task). */
	root?: number;
	/** Child sessions of a sub-agent get no delegation tools and an optional narrower tool list. */
	leaf?: boolean;
	tools?: string[];
	/** A sub-agent that does not run on its agent's model or at its reasoning level: what the conversation that started it chose. */
	model?: string;
	thinking?: string;
	/** The resolved model ("provider/id") and reasoning level this task actually ran with, recorded when it starts. */
	used?: { model?: string; thinking?: string };
	/** Who sent a thread-to-thread message (`kind: "thread"`), so the target tab shows where it came from. */
	from?: { agent: string; session: string; label?: string };
	/** Name of the remote peer when this task arrived via Pine-to-Pine `delegate`. */
	peerFrom?: string;
	/** With `peerFrom`: the owner wrote it themselves in a direct chat on that peer, so it answers what is open here as a message of theirs does. */
	peerDirect?: true;
	/** Active WebRTC A2A v1.0 task context for `give_files` artifact emission. */
	a2aContext?: { taskId: string; grantId: string; filesAllowed: boolean };
	/** Isolated guest-agent turn started over a shared room (`~u`, OS-sandboxed to workspace + own skills, strict privacy wall). */
	guestShare?: true;
	/** Sender attribution for a guest room turn (`kind: "guest"` or `kind: "room"`). */
	participant?: ChatParticipantMeta;
	/** Responder attribution when a prompt in this chat was answered by an invited local or remote agent. */
	responder?: ChatParticipantMeta;
	/** Participant join marker (`kind: "join"`). */
	joinEvent?: ChatParticipantMeta;
	/** Plain owner message in a shared chat room: owning agent may silently NO_REPLY or ROUTE:@<handle> without showing a Working spinner until it commits. */
	ambient?: boolean;
	/** Owner explicitly @-addressed the session's own agent (forces a reply, skips NO_REPLY). */
	directMention?: boolean;
	/** Quiet trailing metadata tags for a persisted Pine timeline notice (`kind: "notice"`). */
	noticeMeta?: string[];
	label?: string;
	/** Source key used to coalesce bursts of background events from the same source regardless of topic/label variation. */
	sourceKey?: string;
	/** Queued background events from the same source folded into this pending task before it started. */
	coalesced?: { items: string[]; dropped: number };
	/** A run pine started by itself, with nobody there to answer (the weekly tidying): nothing in it asks the owner. */
	unattended?: boolean;
	/** Single-shot headless CLI run (`pine run`): no long-running daemon or UI, so daemon-admin tools are omitted. */
	headless?: boolean;
	/**
	 * A one-off run that begins with a copy of what was said in this conversation of its agent's, and answers
	 * for it: pine asking a conversation which files it still needs, without writing into it. The conversation
	 * itself stays as it was.
	 */
	copyOf?: string;
	/** This message was given to a task that was already working (that task's id) instead of becoming work of its own. */
	steered?: number;
	/** When the work a steered message was given to read it (ms). */
	read?: number;
	/** Completed assistant reply produced before this steered message was read, kept so history preserves pre-steer answers in order. */
	before?: string;
	/** Not a message for the model: the conversation is to be shortened (its earlier part summarised). */
	compact?: boolean;
	/** Summary produced when `compact` shortened the conversation. */
	compaction?: CompactionMeta;
	/** Optional pre-drafted follow-up reply for the owner's composer ghost placeholder. */
	suggestedReply?: string;
	/** The owner wrote this message in the Pine app, which draws a Run button on a shell code block (`via` of the control API). */
	via?: "app";
	/** A steered message that the work it was meant for did not read any more; it is answered as work of its own. */
	requeued?: boolean;
	/** The superseded steered task id that this requeued turn replaced. */
	requeuedFrom?: number;
	/** Set when a running task was cut off by a daemon stop/crash so startup can auto-continue it once. */
	interrupted?: { resume?: boolean; inSession?: boolean; mode?: Mode; needsMode?: "bypass" | "plan"; resumed?: number };
	/** The interrupted task id that this restart-continuation turn replaced. */
	resumedFrom?: number;
	/** A scheduled task already retried once after OS sleep interrupted it before any tools ran. */
	sleepRetried?: boolean;
	/** The owner's answer to this one question (its id in `GET /questions`), which leaves the turn's other questions open. */
	answers?: number;
	/** Trust of whatever started this task. Children inherit the weaker of theirs and their parent's. */
	trust?: Trust;
	/** The session that created this task had already seen outside content. */
	tainted?: string;
	/**
	 * The most this run may do: a task handed on by `delegate` works at the stricter of its own
	 * agent's level and the level its caller worked at, so that handing work on never reaches further
	 * than the caller could. Set only where it is stricter than the agent's own.
	 */
	level?: Level;
	/** The folder the owner opened for the conversation this task was handed on from. A one-off delegated run works there too. */
	folder?: string;
	/**
	 * A worktree of the repository made for this task alone (`worktree` of subagent and delegate):
	 * the run works there, on a branch of its own, and what it did stays on that branch.
	 */
	worktree?: { repo: string; common: string; admin: string; path: string; branch: string; base: string; from: string; sub: string; made: number; kind: "conversation" | "task"; squashed?: string };
	/** `worktree` was made for this task (not re-entered): settled untouched, it is removed. */
	worktreeNew?: true;
	/** What became of `worktree` when pine settled it for a task handed on without waiting (`notify`): it goes with the answer. */
	worktreeNote?: string;
	/**
	 * The conversation ("agent:session") whose board this run works on, for a task handed to another
	 * agent for one run: it sees the tasks and notes of the conversation that handed it on (src/boards.ts).
	 */
	board?: string;
	/** The task of a board this run was started for (`pool` of subagent): its answer is recorded as that task's result. */
	boardTask?: number;
	/** The newest post on that board that such a run was shown with its task, so that it is not told of it again as news. */
	boardShown?: number;
	/**
	 * The questions this turn asked its owner with the `question` tool, in call order; a question is
	 * known by this task's id and its place here. The one record of what was asked: a UI shows the
	 * open ones from it (those of a conversation's latest turn, until the owner writes again), and
	 * the owner's answer is their next message.
	 */
	asked?: AskedQuestion[];
	/** `input` is what the model server had to read anew; `cached` is what it took from its prompt cache. */
	stats?: { input: number; output: number; cached?: number; reasoning?: number; turns: number; tools: string[]; ms: number; context?: ContextUse; timing?: CallTiming; cost?: CostUse };
	/** Timestamp when an ephemeral session was restored from Pine's trash, resetting its ephemeral retention clock. */
	restoredAt?: number;
	/** Task ids of guest/room/responder turns already bridged into this prompt (prevents misses and duplicates across async finishes). */
	bridgedIds?: number[];
	/** Safe P2P share media refs (`share:<file>`) attached to a guest message. */
	shareMedia?: string[];
	/** Tool-returned image ids (`data/media/tool/<id>`) forwarded from an invited local agent turn into this room turn. */
	toolImages?: string[];
}

/** Summary produced when `compact` shortened the conversation. */
export interface CompactionMeta {
	summary: string;
	tokensBefore?: number;
	tokensAfter?: number;
}

/** Reported cost of a turn and of the conversation so far, only present when the model or ACP program reports one. */
export interface CostUse {
	turn?: number;
	total: number;
	currency: string;
}

/** How full a session's context window is. Right after a compaction it is an estimate, until the model answers again. */
export interface ContextUse {
	tokens?: number;
	window: number;
	percent?: number;
}

export interface Task {
	id: number;
	agent: string;
	/** Session key. Ephemeral sessions use "_t<id>". */
	session: string;
	kind: TaskKind;
	prompt: string;
	status: TaskStatus;
	priority: number;
	created: number;
	started?: number;
	finished?: number;
	result?: string;
	error?: string;
	event?: number;
	hops: number;
	parent?: number;
	depth: number;
	reply?: ReplyTarget;
	meta: TaskMeta;
}

/** One step of a task as its session recorded it: what it was given, what it wrote, what it called. */
export interface TranscriptEntry {
	kind: "user" | "text" | "thinking" | "tool";
	text?: string;
	tool?: string;
	subject?: string;
	/** For a tool call: missing while it runs. */
	ok?: boolean;
	/** Pictures the tool returned, by the id the control API serves them under (GET /media/tool/<id>). */
	images?: string[];
	/** Compact diff summary derived from `edit` / `write` tool call arguments. */
	diff?: ToolEditDiff;
	ms?: number;
	result?: string;
}

export interface TaskResult {
	id: number;
	agent: string;
	status: TaskStatus;
	text: string;
	error?: string;
	/** Set when the run handled outside content; the reason names the first source. */
	tainted?: string;
}

/** One step of the list an agent keeps of what it is doing (its `todo` tool). */
export interface Todo {
	text: string;
	status: "pending" | "in_progress" | "done";
}
