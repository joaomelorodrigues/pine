// Live P2P conversation sharing over WebRTC PeerChannels (single-room model).
//
// Owns:
// - Share store (<dataDir>/shares/shares.json, atomic write, mode 0600)
// - Reusable 24 h invite links (only SHA-256 hash persisted; constant-time verification; revocable anytime)
// - Per-guest Ed25519 grants strictly scoped to one (agent, session) (`"viewer"` or `"chat"`)
// - Isolated guest PeerChannel handler (`ping`, `share.info`, `share.snapshot`, `share.media`,
//   plus `share.post`, `share.ask`, `share.agent_join`, `share.post_agent` for `"chat"` grants)
// - Bidirectional reverse RPC (`guest.ask`) for symmetric guest-brought room agents
// - Transcript projector, per-grant rate limiter, & per-conversation media allowlist
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import {
	ArtifactUploadManager,
	DEFAULT_A2A_ARTIFACT_COLLABORATOR_READ_RATE,
	DEFAULT_A2A_ARTIFACT_COLLABORATOR_WRITE_RATE,
	DEFAULT_A2A_ARTIFACT_GUEST_READ_RATE,
	DEFAULT_A2A_ARTIFACT_OWNER_READ_RATE,
	extractA2AFileParts,
	MAX_SHARED_BOARD_ARTIFACT_BYTES,
	pullArtifactFromChannel,
	readArtifactChunk,
} from "./a2a-artifacts.ts";
import {
	ARTIFACT_ID_RE,
	type ArtifactScope,
	ArtifactStore,
	type ConversationArtifactMeta,
	publicArtifactMeta,
	requiresLargeArtifactApproval,
	sanitizeArtifactMetaList,
} from "./artifacts.ts";
import {
	type A2AAgentCard,
	type A2ACardResponse,
	type A2ASendResponse,
	type A2ATask,
	type A2ATaskArtifactUpdateEvent,
	type A2ATaskStatusUpdateEvent,
	cardSupportsRoomChat,
	DEFAULT_A2A_BUNDLE_RATE,
	DEFAULT_A2A_SEND_RATE,
	extractA2ATaskText,
	isTerminalA2AState,
	MAX_A2A_PAYLOAD_BYTES,
	parseA2ARoomChatMetadata,
	parseA2ASendParams,
	PINE_A2A_ROOM_CHAT_EXTENSION_URI,
	type ShareA2AProvider,
} from "./a2a-webrtc.ts";
import {
	type Board,
	type BoardArtifactRef,
	type BoardItem,
	boardName,
	type Boards,
	type Counts,
	MAX_BOARD_ITEM_ARTIFACTS,
	normalizeBoardArtifacts,
	normalizeProgress,
	projectBoardArtifacts,
} from "./boards.ts";
import type { Level } from "./config.ts";
import {
	allowedRolesForTarget,
	buildRoomAgents,
	type ChatParticipantMeta,
	defaultRoleForTarget,
	formatHotRoomInstruction,
	type GuestBroughtAgent,
	isRoleValidForTarget,
	isShareRole,
	type RoomAgentInfo,
	sanitizeShareTarget,
	SHARE_MEDIA_PREFIX,
	type ShareAgentWorkingState,
	type SharePresenceEvent,
	type ShareRole,
	shareRoleCanBoard,
	shareRoleCanChat,
	shareRoleCanInteract,
	type ShareSeenState,
	type ShareTarget,
	type ShareTypingState,
} from "./live-links.ts";
import {
	actorColorFor,
	type CanvasActor,
	type CanvasDoc,
	type CanvasHtmlEdit,
	type CanvasSessionState,
	type CanvasStateOp,
	type CanvasUpdateEvent,
	MAX_CANVAS_SEND_BYTES,
	type SharedDesignPin,
	type SharedDesignSnapshot,
	type SurfaceCursor,
} from "./canvas.ts";
import { normalizeMeetService } from "./peer-pairing.ts";
import { type FrameReader, PeerChannel, PeerError, peerIdFromPublicKey, RateLimiter, type RemoteHello } from "./peer-protocol.ts";
import { isUntrustedSession } from "./references.ts";
import { parseThumbWidth, type ThumbWidth } from "./media-thumbs.ts";
import { silent } from "./silent.ts";
import type { Bus } from "./store.ts";
import type { PineEvent, Task, TranscriptEntry } from "./types.ts";
import type { Logger } from "./util.ts";

export type { ShareRole, ShareTarget };

function isInviteExpired(inv: { expiresAt: number }, now: number): boolean {
	return inv.expiresAt > 0 && inv.expiresAt <= now;
}

function isAgentScopedTarget(target: ShareTarget | undefined): boolean {
	return Boolean(target && (target.kind === "design" || target.kind === "board") && target.scope === "agent");
}

function allowedMethodsForTarget(target: ShareTarget): ReadonlySet<string> {
	if (target.kind === "canvas") {
		return new Set([
			"ping",
			"share.info",
			"share.snapshot",
			"share.canvas_list",
			"share.canvas_get",
			"share.canvas_asset",
			"share.canvas_patch",
			"share.canvas_errors",
			"share.cursor",
		]);
	}
	if (target.kind === "design") {
		return new Set(["ping", "share.info", "share.snapshot", "share.design_get", "share.design_pin", "share.cursor"]);
	}
	return new Set([
		"ping",
		"share.info",
		"share.snapshot",
		"share.board_list",
		"share.board_read",
		"share.board_mutate",
		"share.board_release",
		"a2a.artifact_read",
		"a2a.artifact_upload_begin",
		"a2a.artifact_upload_chunk",
		"a2a.artifact_upload_commit",
	]);
}

export const SHARE_INVITE_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_INVITES_PER_CONV = 10;
export const MAX_GRANTS_PER_CONV = 25;
export const MAX_GRANTS_GLOBAL = 200;
export const MAX_SHARE_MEDIA_BYTES = 30 * 1024 * 1024;
export const MAX_SHARE_MESSAGE_BYTES = 8 * 1024;
export const MAX_SHARE_AGENT_REPLY_BYTES = 16 * 1024;
export const DEFAULT_SHARE_MSG_RATE = 30;
export const DEFAULT_SHARE_ASK_RATE = 30;
export const DEFAULT_SHARE_AMBIENT_RATE = 60;
export const DEFAULT_SHARE_UPLOAD_RATE = 40;
export const MAX_GUEST_AGENTS_PER_GRANT = 4;
export const MAX_HOT_ROOM_AGENTS = 4;
const MAX_SNAPSHOT_TASKS = 80;
const TYPING_TTL_MS = 6_000;
const WORKING_TTL_MS = 120_000;
const SHARE_SECRET_RE = /^[A-Za-z0-9_-]{22}$/;
const GUEST_AGENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const SHARE_MEDIA_FILE_RE = /^[A-Za-z0-9_-]{8,64}\.[a-z0-9]{2,5}$/;
const MARKDOWN_MEDIA_RE = /!\[([^\]\r\n]*)\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g;
const ROOM_IMAGE_REF_RE = /^(?:share:[A-Za-z0-9_-]{8,64}\.(?:png|jpg|jpeg|webp|gif)|task:\d+:\d+|tool:[A-Za-z0-9_-]{1,120}|ws:[A-Za-z0-9_-]{8,32}\.(?:png|jpg|jpeg|webp|gif))$/;

/** Extract safe raster image refs (`share:<file>` / `ws:<hash>.<ext>`) embedded as `![...](__pine_share__/...)` in markdown. */
export function extractShareMediaRefsFromText(text: string): string[] {
	if (!text || !text.includes(SHARE_MEDIA_PREFIX)) return [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const m of text.matchAll(MARKDOWN_MEDIA_RE)) {
		const cleanTarget = m[2].replace(/^<|>$/g, "");
		if (!cleanTarget.startsWith(SHARE_MEDIA_PREFIX)) continue;
		const token = cleanTarget.slice(SHARE_MEDIA_PREFIX.length);
		const ref = token.startsWith("ws-") ? `ws:${token.slice(3)}` : `share:${token}`;
		if (!ROOM_IMAGE_REF_RE.test(ref) || seen.has(ref)) continue;
		seen.add(ref);
		out.push(ref);
	}
	return out;
}

function isSteerPlaceholder(text: string | undefined): boolean {
	return Boolean(text && /^steered into task #\d+$/.test(text.trim()));
}

/**
 * Magic-byte sniffer for safe P2P shared media (raster images, video, audio ONLY).
 * Explicitly rejects SVG, HTML, XML, JS, and unknown binary payloads regardless of filename.
 */
export function sniffShareMedia(buf: Buffer): { mime: string; ext: string } | undefined {
	if (!buf || buf.length < 4) return undefined;
	const tag = (from: number, to: number) => (buf.length >= to ? buf.toString("latin1", from, to) : "");
	if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
		return { mime: "image/png", ext: "png" };
	}
	if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
		return { mime: "image/jpeg", ext: "jpg" };
	}
	if (buf.length >= 6 && (tag(0, 6) === "GIF87a" || tag(0, 6) === "GIF89a")) {
		return { mime: "image/gif", ext: "gif" };
	}
	if (buf.length >= 12 && tag(0, 4) === "RIFF" && tag(8, 12) === "WEBP") {
		return { mime: "image/webp", ext: "webp" };
	}
	if (buf.length >= 12 && tag(0, 4) === "RIFF" && tag(8, 12) === "WAVE") {
		return { mime: "audio/wav", ext: "wav" };
	}
	if (buf.length >= 12 && tag(0, 4) === "FORM" && (tag(8, 12) === "AIFF" || tag(8, 12) === "AIFC")) {
		return { mime: "audio/aiff", ext: "aiff" };
	}
	if (buf.length >= 4 && tag(0, 4) === "OggS") {
		return { mime: "audio/ogg", ext: "ogg" };
	}
	if (buf.length >= 4 && tag(0, 4) === "fLaC") {
		return { mime: "audio/flac", ext: "flac" };
	}
	if (buf.length >= 3 && tag(0, 3) === "ID3") {
		return { mime: "audio/mpeg", ext: "mp3" };
	}
	if (buf.length >= 12 && buf[0] === 0xff && (buf[1] & 0xe6) === 0xe2 && (buf[2] & 0xf0) !== 0xf0 && (buf[2] & 0x0c) !== 0x0c) {
		return { mime: "audio/mpeg", ext: "mp3" };
	}
	if (buf.length >= 12 && tag(4, 8) === "ftyp") {
		const brand = tag(8, 12);
		if (/^M4[AB] $/.test(brand)) return { mime: "audio/mp4", ext: "m4a" };
		if (brand === "qt  ") return { mime: "video/quicktime", ext: "mov" };
		return { mime: "video/mp4", ext: "mp4" };
	}
	if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
		return { mime: "video/webm", ext: "webm" };
	}
	return undefined;
}

export interface WorkspaceMediaEntry {
	agent: string;
	session?: string;
	file: string;
}

/**
 * Scan markdown text for `![alt](...)` embeds:
 * - Already-uploaded `share-media:<file>` refs are added to `allowedMedia` as `share:<file>`.
 * - Relative local workspace media paths are rewritten to `share-media:ws:<hash>.<ext>` when
 *   `resolveWorkspace` confirms a safe raster/video/audio file exists, adding `ws:<hash>.<ext>`
 *   to `allowedMedia` and `wsMedia`.
 */
export function rewriteHostMarkdownMedia(
	text: string,
	opts: {
		speakerAgent: string;
		session?: string;
		allowedMedia: Set<string>;
		wsMedia?: Map<string, WorkspaceMediaEntry>;
		resolveWorkspace?: (agent: string, file: string, session?: string) => { mime: string; ext: string } | undefined;
	},
): string {
	if (!text.includes("![")) return text;
	return text.replace(MARKDOWN_MEDIA_RE, (full, alt: string, rawTarget: string, titlePart: string) => {
		const cleanTarget = rawTarget.replace(/^<|>$/g, "");
		if (cleanTarget.startsWith(SHARE_MEDIA_PREFIX)) {
			const token = cleanTarget.slice(SHARE_MEDIA_PREFIX.length);
			if (SHARE_MEDIA_FILE_RE.test(token)) {
				opts.allowedMedia.add(`share:${token}`);
			}
			return full;
		}
		if (/^[a-z][a-z0-9+.-]*:/i.test(cleanTarget) || cleanTarget.startsWith("/") || cleanTarget.startsWith("~")) {
			return full;
		}
		if (!opts.resolveWorkspace) return full;
		let rel = cleanTarget.split(/[?#]/)[0];
		try {
			rel = decodeURIComponent(rel);
		} catch {}
		if (!rel || rel.includes("\0")) return full;
		const info = opts.resolveWorkspace(opts.speakerAgent, rel, opts.session);
		if (!info) return full;
		const hash = crypto
			.createHash("sha256")
			.update(`${opts.speakerAgent}\0${opts.session ?? ""}\0${rel}`)
			.digest("base64url")
			.slice(0, 16);
		const ref = `ws:${hash}.${info.ext}`;
		opts.allowedMedia.add(ref);
		opts.wsMedia?.set(ref, { agent: opts.speakerAgent, session: opts.session, file: rel });
		return `![${alt}](${SHARE_MEDIA_PREFIX}ws-${hash}.${info.ext}${titlePart || ""})`;
	});
}

export interface ShareInviteRecord {
	id: string;
	agent: string;
	session: string;
	role: ShareRole;
	/** Optional standalone surface target (undefined = full conversation share). */
	target?: ShareTarget;
	secretHash: string;
	createdAt: number;
	/** Expiry timestamp in ms, or `0` for permanent revocable surface links. */
	expiresAt: number;
	/** Number of distinct guest grants minted from this reusable link. */
	uses?: number;
	/** Ed25519 public keys whose grant from this invite was explicitly revoked (prevents silent rejoin via the same link). */
	revokedKeys?: string[];
}

export interface ShareGrantRecord {
	id: string;
	agent: string;
	session: string;
	role: ShareRole;
	/** Optional standalone surface target (undefined = full conversation share). */
	target?: ShareTarget;
	/** Raw 32-byte Ed25519 public key encoded as base64url. */
	publicKey: string;
	/** SHA-256 base64url of ssh-ed25519 blob (matches PeerIdentity.peerId). */
	guestId: string;
	device: string;
	createdAt: number;
	lastSeenAt: number;
	/** SHA-256 hash of the invite secret that minted this grant (allows the same Ed25519 guest to re-enter until revoked; raw secret is never stored). */
	inviteSecretHash?: string;
	/** Local agents this guest explicitly brought into this shared chat room. */
	broughtAgents?: GuestBroughtAgent[];
}

export interface ShareRoomSettings {
	agent: string;
	session: string;
	/** Agent-scoped boards owned by `agent` that collaborators and owner-peers may access in this room. */
	exposedBoards?: string[];
}

export interface ShareStoreFile {
	version: 1;
	invites: ShareInviteRecord[];
	grants: ShareGrantRecord[];
	rooms?: ShareRoomSettings[];
}

export interface CreatedShareInvite {
	id: string;
	agent: string;
	session: string;
	role: ShareRole;
	target?: ShareTarget;
	link: string;
	createdAt: number;
	expiresAt: number;
}

export interface ShareInviteSummary {
	id: string;
	agent: string;
	session: string;
	role: ShareRole;
	target?: ShareTarget;
	createdAt: number;
	expiresAt: number;
	uses?: number;
}

export interface ShareGrantSummary {
	id: string;
	agent: string;
	session: string;
	role: ShareRole;
	target?: ShareTarget;
	guestId: string;
	device: string;
	createdAt: number;
	lastSeenAt: number;
	online: boolean;
	/** True when this grant belongs to a locally paired `trust: "owner"`, `approval: "auto"` peer (managed in Settings > Peers). */
	ownerPeer?: boolean;
	broughtAgents?: GuestBroughtAgent[];
}

export interface ConversationShareSummary {
	agent: string;
	session: string;
	invites: ShareInviteSummary[];
	grants: ShareGrantSummary[];
	onlineCount: number;
	roomAgents?: RoomAgentInfo[];
	/** Agent-scoped board names on `agent` currently exposed to this room. */
	exposedBoards?: string[];
	/** Agent-scoped boards owned by `agent` that can be exposed to this room. */
	availableAgentBoards?: RoomBoardBrief[];
}

export interface GuestEntry {
	kind: "thinking" | "text" | "tool";
	text?: string;
	tool?: string;
	subject?: string;
	ok?: boolean;
	ms?: number;
	result?: string;
	/** Scoped media refs ("tool:<id>") authorized on `share.media`. */
	images?: string[];
}

export interface ShareAgentMeta {
	id: string;
	color?: string;
	initials?: string;
	description?: string;
}

export interface GuestTurn {
	taskId: number;
	kind?: Task["kind"];
	prompt: string;
	at: number;
	status: Task["status"];
	/** Scoped media refs ("task:<taskId>:<index>") authorized on `share.media`. */
	images: string[];
	entries: GuestEntry[];
	answer?: string;
	/** Scoped tool-image refs ("tool:<id>") produced by an invited local agent for this turn. */
	answerImages?: string[];
	/** P2P/room file artifacts attached to this turn (public metadata only; no host localPath). */
	artifacts?: ConversationArtifactMeta[];
	error?: string;
	participant?: ChatParticipantMeta;
	responder?: ChatParticipantMeta;
	joinEvent?: ChatParticipantMeta;
	notice?: { label: string; body: string; meta?: string[] };
	/** True while an ambient room turn is silently deciding whether to speak (suppresses Working spinner). */
	silentStart?: boolean;
}

export interface GuestStreamEvent {
	seq?: number;
	ts: number;
	kind:
		| "started"
		| "delta"
		| "thinking"
		| "tool"
		| "tool_done"
		| "message"
		| "done"
		| "failed"
		| "cancelled"
		| "guest_message"
		| "room_message"
		| "join_event"
		| "notice";
	taskId: number;
	prompt?: string;
	text?: string;
	tool?: string;
	subject?: string;
	call?: string;
	ok?: boolean;
	ms?: number;
	result?: string;
	images?: string[];
	answerImages?: string[];
	artifacts?: ConversationArtifactMeta[];
	error?: string;
	participant?: ChatParticipantMeta;
	responder?: ChatParticipantMeta;
	joinEvent?: ChatParticipantMeta;
	notice?: { label: string; body: string; meta?: string[] };
	silentStart?: boolean;
}

export interface GuestShareInfo {
	shareId: string;
	role: ShareRole;
	target?: ShareTarget;
	title: string;
	hostName: string;
	agent: ShareAgentMeta;
	session: string;
	agents?: RoomAgentInfo[];
	ownerRoom?: boolean;
	/** Per-grant owner-peer verification (stays true for paired owner peers even when collaborators join). */
	ownerPeer?: boolean;
	exposedBoards?: string[];
}

export interface GuestSnapshot {
	shareId: string;
	role?: ShareRole;
	target?: ShareTarget;
	title: string;
	hostName: string;
	agent: ShareAgentMeta;
	session: string;
	model?: string;
	folder?: string;
	branch?: string;
	running: boolean;
	turns: GuestTurn[];
	liveEvents: GuestStreamEvent[];
	agents?: RoomAgentInfo[];
	seen?: ShareSeenState[];
	workingAgents?: ShareAgentWorkingState[];
	canvas?: CanvasSessionState;
	hasDesign?: boolean;
	/** Host's room boards and exposed agent boards (populated for collaborator and owner-peer grants). */
	boards?: RoomBoardBrief[];
	exposedBoards?: string[];
	cursors?: SurfaceCursor[];
}

export interface ShareConversationInfo {
	session: string;
	name?: string;
	outside?: string;
	expires?: number;
	folder?: string;
	model?: string;
	branch?: string;
}

export interface ShareDataProvider {
	hasAgent(agent: string): boolean;
	agentMeta?(agent: string): ShareAgentMeta | undefined;
	conversationInfo(agent: string, session: string): ShareConversationInfo | undefined;
	/** Materialize a brand-new empty conversation record before creating its first share link. */
	ensureConversation?(agent: string, session: string): void;
	listTasks(agent: string, session: string, limit: number): Task[];
	transcript(taskId: number): { task: Task; entries: TranscriptEntry[] } | undefined;
	liveEvents(agent: string, session: string): { events: PineEvent[]; running: number[] };
	taskImage(taskId: number, index: number): { mime: string; bytes: Buffer } | undefined;
	toolImage(id: string): { mime: string; bytes: Buffer } | undefined;
	/** Safely read a workspace/design/session media file strictly confined to `agent`'s own roots (no SVG/HTML, <= 10 MB). */
	workspaceMedia?(agent: string, file: string, session?: string): { mime: string; ext: string; bytes: Buffer } | undefined;
	/** Lightweight metadata probe for `workspaceMedia` (returns `{ mime, ext }` without buffering bytes on transcript projection). */
	probeWorkspaceMedia?(agent: string, file: string, session?: string): { mime: string; ext: string } | undefined;
	/** Optional host-side raster image resizer (`MediaThumbs.variant`) for fast preview transfers over WebRTC. */
	resizeMedia?(pic: { mime: string; bytes: Buffer }, width: ThumbWidth): Promise<{ mime: string; bytes: Buffer }>;
	redact?(text: string): string;
	hostName?(): string;
	/** Host local agent ids currently participating in `(agent, session)` (always starts with `agent`). */
	roomHostAgents?(agent: string, session: string): string[];
	/** Bounded, redacted excerpt of recent messages in `(agent, session)` passed as untrusted context to sandboxed room replies. */
	roomContext?(agent: string, session: string): string;
	/** Recent safe raster image refs (`task:<id>:<idx>`, `share:<file>`, `tool:<id>`) in `(agent, session)` for vision-capable room agents. */
	roomImageRefs?(agent: string, session: string, opts?: { maxImages?: number }): string[];
	/** Record a human guest message into a `"chat"` shared conversation. */
	postGuestMessage?(opts: { agent: string; session: string; grantId: string; guestName: string; text: string; media?: string[] }): { taskId: number; ts: number };
	/** Fan out an ambient plain human message to hot room agents (strict NO_REPLY default, loop-proof). */
	onGuestRoomMessage?(opts: {
		agent: string;
		session: string;
		grantId: string;
		guestName: string;
		text: string;
		onlyMentioned?: boolean;
		excludeKeys?: ReadonlySet<string>;
		allowOwnGrant?: boolean;
		generation?: number;
	}): void;
	/** Reset the bounded agent-to-agent mention hop counter when a new human message enters a room. */
	resetRoomChain?(agent: string, session: string): number;
	/** Trigger bounded agent-to-agent `@mention` hops when a room agent finishes a reply. */
	onRoomAgentReplied?(opts: {
		agent: string;
		session: string;
		text: string;
		speakerKey: string;
		speakerName: string;
		sourceTrust: "owner" | "untrusted";
		grantId?: string;
		generation?: number;
	}): Set<string>;
	/** Record a completed room-agent reply (host sandboxed reply or guest-brought agent reply) into `(agent, session)`. */
	postRoomAgentTurn?(opts: {
		agent: string;
		session: string;
		answer: string;
		responder: ChatParticipantMeta;
		trust?: "owner" | "untrusted";
		toolImages?: string[];
		artifacts?: ConversationArtifactMeta[];
	}): { taskId: number; ts: number };
	/** Called when a new live share invite link is created so the host thread records a share notice (never receives raw secret). */
	onInviteCreated?(invite: ShareInviteRecord, info?: { firstChat: boolean }): void;
	/** Called once when a new guest grant (`"viewer"` or `"chat"`) is first minted so the host thread records a join notice. */
	onGuestJoined?(grant: ShareGrantRecord): void;
	/** Called once when a guest introduces one of their local agents into a `"chat"` room. */
	onAgentJoined?(opts: { agent: string; session: string; grantId: string; guestName: string; remoteAgent: GuestBroughtAgent }): void;
	/** Called when a guest share grant is revoked or stopped so internal `share-<grantId>-*~u` sessions can be cleaned up immediately. */
	onGrantRevoked?(grantId: string): void;
	/** Run an isolated sandboxed `~u` guest turn on a room's host agent (`share-<grantId>-<agent>~u`). */
	askGuestAgent?(opts: {
		agent: string;
		grantId: string;
		guestName: string;
		text: string;
		roomContext?: string;
		roomInstruction?: string;
		mediaRefs?: string[];
		ambient?: boolean;
		onSpoke?: () => void;
		signal: AbortSignal;
	}): Promise<{ answer: string; taskId: number; silent?: boolean }>;
	canvasState?(agent: string, session: string): CanvasSessionState;
	canvasGet?(agent: string, session: string, id: string): CanvasDoc | undefined;
	canvasAsset?(agent: string, session: string, id: string, file: string): { path: string; mime: string; bytes: Buffer; hash: string } | undefined;
	canvasWrite?(
		agent: string,
		session: string,
		opts: { id?: string; title?: string; html?: string; edits?: CanvasHtmlEdit[]; state?: Record<string, unknown>; open?: boolean; actor: CanvasActor },
	): CanvasDoc;
	canvasPatch?(agent: string, session: string, opts: { id: string; ops: CanvasStateOp[]; actor: CanvasActor }): { id: string; rev: number; state: Record<string, unknown> };
	canvasErrors?(agent: string, session: string, opts: { id: string; version: number; errors: Array<{ kind: "console" | "uncaught" | "blocked"; text: string }>; actor: CanvasActor }): unknown;
	canvasUpdateCursor?(
		agent: string,
		session: string,
		input: { surface: "canvas" | "design"; targetId: string; actorId: string; name: string; actorKind: "host" | "guest" | "agent"; color?: string; x?: number; y?: number; visible?: boolean; label?: string; data?: unknown },
		excludeGrantId?: string,
	): SurfaceCursor;
	canvasListCursors?(agent: string, session: string): SurfaceCursor[];
	designSnapshot?(agent: string, session: string, target?: { workspace: string; scope: "session" | "agent" }): SharedDesignSnapshot | undefined;
	designAddGuestPin?(
		agent: string,
		session: string,
		opts: { workspace: string; scope: "session" | "agent"; file: string; x: number; y: number; note: string; author: string; authorColor?: string },
	): SharedDesignPin;
	/** Optional opt-in A2A v1.0 over WebRTC PeerChannel handler (zero open ports). */
	a2a?: ShareA2AProvider;
	/** Verify whether an Ed25519 `peerId` belongs to a locally paired `trust: "owner"`, `approval: "auto"` peer. */
	peerTrust?(peerId: string, agentId?: string): { owner: boolean; peerName?: string; files?: boolean };
	/** Prompt host owner before pulling a large (> 256 MiB/file or > 512 MiB/batch) artifact batch from an owner peer. */
	approveLargeArtifact?(opts: {
		agent: string;
		session: string;
		peerName: string;
		remoteAgent: string;
		files: Array<{ name: string; bytes: number }>;
		totalBytes: number;
		signal?: AbortSignal;
	}): Promise<boolean>;
	/** Effective mode ceiling for an owner-trusted room conversation. */
	sessionLevel?(agent: string, session: string): Level | undefined;
	/** Host's authoritative SQLite Boards store for owner-peer distributed room boards (`share.board_*`). */
	boards?: Boards;
	/** Optional host-side board action hook (also cancels any host sub-agent working on the item). */
	boardAct?(itemId: number, action: "reopen" | "answer" | "done" | "remove", text?: string): void;
	/** Optional host-side board removal hook (also cancels any host sub-agents working on the board). */
	boardRemove?(boardId: number): boolean;
}

export const DEFAULT_ROOM_BOARD_RATE = 120;
export const REMOTE_BOARD_LEASE_GRACE_MS = 5 * 60_000;
const ROOM_BOARD_RUN_KEY_RE = /^[A-Za-z0-9._:-]{1,64}$/;

export interface RoomBoardBrief {
	id: number;
	/** "" for the room's default unnamed conversation board, a named local board, or an exposed agent-scoped board. */
	name: string;
	scope?: "local" | "agent";
	counts: Counts;
}

export interface RoomBoardListResponse {
	boards: RoomBoardBrief[];
}

export interface RoomBoardReadResponse {
	boardId?: number;
	boardName?: string;
	boardScope?: "local" | "agent";
	counts: Counts;
	items: BoardItem[];
	item?: BoardItem;
	about?: BoardItem[];
	cached?: boolean;
	cachedAt?: number;
}

export interface RoomBoardPostResponse {
	item: BoardItem;
	boardName: string;
	created?: boolean;
}

export interface RoomBoardClaimResponse {
	item?: BoardItem;
	boardName?: string;
	boardMissing?: boolean;
	reason?: string;
	about?: BoardItem[];
}

export interface RoomBoardItemResponse {
	item: BoardItem;
}

export interface RoomBoardAnswerResponse {
	item: BoardItem;
	alsoOpened: number[];
	notedTasks: number[];
}

export interface RoomBoardRemoveResponse {
	removed: boolean;
	boardId?: number;
	boardName?: string;
	item?: BoardItem;
	counts?: Counts;
}

export interface RoomBoardUpdateEvent {
	what: "posted" | "taken" | "released" | "settled" | "removed" | "progress";
	boardId: number;
	boardName: string;
	boardScope?: "local" | "agent";
	itemId?: number;
	by?: string;
	tainted?: boolean;
	boards: RoomBoardBrief[];
}

function sanitizeRoomBoardItem(
	item: BoardItem,
	redact?: (text: string) => string,
	hasArtifact?: (id: string) => boolean,
): BoardItem {
	const artifacts = item.artifacts?.length
		? projectBoardArtifacts(item.artifacts, hasArtifact ?? (() => true))
		: undefined;
	const out: BoardItem = redact
		? {
				...item,
				text: redact(item.text),
				...(item.result !== undefined ? { result: redact(item.result) } : {}),
			}
		: { ...item };
	if (artifacts?.length) out.artifacts = artifacts;
	else delete out.artifacts;
	return out;
}

const SAFE_LIVE_KINDS = new Set<GuestStreamEvent["kind"]>([
	"started",
	"delta",
	"thinking",
	"tool",
	"tool_done",
	"message",
	"done",
	"failed",
	"cancelled",
	"guest_message",
	"room_message",
	"join_event",
	"notice",
]);

function atomicWrite(file: string, content: string, mode = 0o600): void {
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
	fs.writeFileSync(tmp, content, { mode });
	fs.renameSync(tmp, file);
}

/** Strip control characters and bound device label length. */
export function cleanDeviceName(raw: unknown): string {
	if (typeof raw !== "string") return "Web browser";
	const clean = raw.replace(/[\0-\x1f\x7f-\x9f]/g, "").trim().slice(0, 60);
	return clean || "Web browser";
}

export function hashShareSecret(secret: string): string {
	return crypto.createHash("sha256").update(secret, "utf8").digest("hex");
}

function timingSafeTextEqual(a: string, b: string): boolean {
	const ba = Buffer.from(a, "utf8");
	const bb = Buffer.from(b, "utf8");
	if (ba.length !== bb.length) return false;
	return crypto.timingSafeEqual(ba, bb);
}

/** Check whether a conversation is eligible for read-only sharing. Returns error message if ineligible. */
export function shareIneligibilityReason(session: string, info?: ShareConversationInfo): string | undefined {
	const trimmed = session.trim();
	if (!trimmed) return "session is required";
	if (isUntrustedSession(trimmed) || info?.outside) return "untrusted conversations cannot be shared";
	if (trimmed.startsWith("_t") || trimmed.startsWith("_e")) {
		return "ephemeral or incognito conversations cannot be shared";
	}
	if (trimmed.startsWith("peer:")) return "direct peer chats cannot be shared";
	return undefined;
}

function stripInternalPromptNotes(text: string): string {
	return text
		.replace(/<pine-note>[\s\S]*?<\/pine-note>\s*/g, "")
		.replace(/\s*\[files attached by your owner, saved in your workspace:[^\]]*\]/g, "")
		.replace(/\s*\[your owner points at [^\]]*\]/g, "")
		.trim();
}

function sanitizeText(text: unknown, redact?: (s: string) => string): string | undefined {
	if (typeof text !== "string") return undefined;
	const cleaned = stripInternalPromptNotes(text);
	return redact ? redact(cleaned) : cleaned;
}

/**
 * Filter a daemon bus event into a guest-safe `GuestStreamEvent` strictly for `(agent, session)`.
 * Never leaks approvals, owner questions, cost/tokens, or events from other sessions.
 */
export function sanitizeGuestLiveEvent(
	ev: PineEvent,
	scope: { agent: string; session: string },
	redact?: (s: string) => string,
	mediaOpts?: {
		resolveWorkspace?: (agent: string, file: string, session?: string) => { mime: string; ext: string } | undefined;
		wsMedia?: Map<string, WorkspaceMediaEntry>;
	},
): { event: GuestStreamEvent; mediaRefs: string[] } | undefined {
	const parts = ev.topic.split("/");
	if (parts.length !== 3 || parts[0] !== "agent" || parts[1] !== scope.agent) return undefined;
	let kind = parts[2] as GuestStreamEvent["kind"];
	if (!SAFE_LIVE_KINDS.has(kind)) return undefined;
	const p = ev.payload && typeof ev.payload === "object" ? (ev.payload as Record<string, unknown>) : undefined;
	if (!p) return undefined;
	// Daemon publishes tool completion on topic `agent/<id>/tool` with `phase: "end"` (not `tool_done`).
	if (kind === "tool" && p.phase === "end") kind = "tool_done";
	const session = typeof p.session === "string" ? p.session : undefined;
	if (session !== scope.session) return undefined;
	const taskId = typeof p.task === "number" ? p.task : typeof p.id === "number" ? p.id : undefined;
	if (taskId === undefined || !Number.isFinite(taskId)) return undefined;

	const allowedSet = new Set<string>();
	let images: string[] | undefined;
	if (Array.isArray(p.images) && p.images.length) {
		if (kind === "tool_done") {
			images = p.images
				.filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(id))
				.map((id) => {
					const ref = `tool:${id}`;
					allowedSet.add(ref);
					return ref;
				});
		} else if (kind === "guest_message" || kind === "room_message") {
			images = p.images
				.filter((ref): ref is string => typeof ref === "string" && ref.startsWith("share:") && SHARE_MEDIA_FILE_RE.test(ref.slice("share:".length)))
				.slice(0, 4);
			for (const ref of images) allowedSet.add(ref);
		}
	}
	let answerImages: string[] | undefined;
	if (kind === "done" && Array.isArray(p.toolImages) && p.toolImages.length) {
		answerImages = p.toolImages
			.filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(id))
			.slice(0, 4)
			.map((id) => {
				const ref = `tool:${id}`;
				allowedSet.add(ref);
				return ref;
			});
	}

	const responder = p.responder && typeof p.responder === "object" ? (p.responder as ChatParticipantMeta) : undefined;
	const speakerAgent = responder?.kind === "local-agent" ? (responder.agentId ?? responder.name) : scope.agent;
	const speakerSession = responder?.kind === "local-agent" ? undefined : scope.session;
	const rawTextVal = typeof p.text === "string" ? p.text : typeof p.delta === "string" ? p.delta : undefined;
	let safeText: string | undefined;
	if (rawTextVal !== undefined) {
		if ((kind === "done" || kind === "message") && silent(rawTextVal)) {
			safeText = "";
		} else {
			const redacted = redact ? redact(rawTextVal) : rawTextVal;
			safeText =
				kind === "done" || kind === "message" || kind === "delta"
					? rewriteHostMarkdownMedia(redacted, {
							speakerAgent,
							session: speakerSession,
							allowedMedia: allowedSet,
							wsMedia: mediaOpts?.wsMedia,
							resolveWorkspace: mediaOpts?.resolveWorkspace,
						})
					: redacted;
		}
	}

	const notice =
		kind === "notice" && typeof p.label === "string"
			? {
					label: sanitizeText(p.label, redact) ?? p.label,
					body: sanitizeText(typeof p.body === "string" ? p.body : "", redact) ?? "",
					...(Array.isArray(p.noticeMeta)
						? {
								meta: p.noticeMeta
									.filter((m): m is string => typeof m === "string" && m.length > 0)
									.map((m) => sanitizeText(m, redact) ?? m),
							}
						: {}),
				}
			: undefined;
	const rawPrompt = kind === "notice" ? undefined : typeof p.body === "string" && p.body.length > 0 ? p.body : typeof p.prompt === "string" ? p.prompt : undefined;
	const rawToolResult = typeof p.result === "string" ? p.result : typeof p.preview === "string" ? p.preview : undefined;
	const rawArtifacts = kind === "done" && Array.isArray(p.artifacts) ? sanitizeArtifactMetaList(p.artifacts) : undefined;
	const out: GuestStreamEvent = {
		...(typeof ev.seq === "number" ? { seq: ev.seq } : {}),
		ts: ev.ts,
		kind,
		taskId,
		...(rawPrompt !== undefined ? { prompt: sanitizeText(rawPrompt, redact) } : {}),
		...(safeText !== undefined ? { text: safeText } : {}),
		...(typeof p.tool === "string" ? { tool: p.tool } : {}),
		...(typeof p.subject === "string" ? { subject: redact ? redact(p.subject) : p.subject } : {}),
		...(typeof p.call === "string" ? { call: p.call } : {}),
		...(typeof p.ok === "boolean" ? { ok: p.ok } : {}),
		...(typeof p.ms === "number" ? { ms: p.ms } : {}),
		...(rawToolResult !== undefined ? { result: redact ? redact(rawToolResult) : rawToolResult } : {}),
		...(images?.length ? { images } : {}),
		...(answerImages?.length ? { answerImages } : {}),
		...(rawArtifacts?.length ? { artifacts: rawArtifacts.map(publicArtifactMeta) } : {}),
		...(typeof p.error === "string" ? { error: redact ? redact(p.error) : p.error } : {}),
		...(p.participant && typeof p.participant === "object" ? { participant: p.participant as ChatParticipantMeta } : {}),
		...(responder ? { responder } : {}),
		...(p.joinEvent && typeof p.joinEvent === "object" ? { joinEvent: p.joinEvent as ChatParticipantMeta } : {}),
		...(notice ? { notice } : {}),
		...(p.silentStart === true ? { silentStart: true } : {}),
	};
	return { event: out, mediaRefs: [...allowedSet] };
}

/**
 * Pure transcript projector for guest channels.
 * Filters strictly to `(agent, session)`, strips owner-only metadata (approvals, questions, cost,
 * full paths), and builds the exact `allowedMedia` ref allowlist for `share.media`.
 */
export function projectGuestTranscript(opts: {
	shareId: string;
	role?: ShareRole;
	agent: string;
	session: string;
	provider: ShareDataProvider;
}): { snapshot: GuestSnapshot; allowedMedia: Set<string>; wsMedia: Map<string, WorkspaceMediaEntry> } {
	const { shareId, role = "viewer", agent, session, provider } = opts;
	const redact = provider.redact;
	const allowedMedia = new Set<string>();
	const wsMedia = new Map<string, WorkspaceMediaEntry>();
	const resolveWorkspace = provider.probeWorkspaceMedia
		? (a: string, f: string, s?: string) => provider.probeWorkspaceMedia!(a, f, s)
		: provider.workspaceMedia
			? (a: string, f: string, s?: string) => {
					const pic = provider.workspaceMedia!(a, f, s);
					return pic ? { mime: pic.mime, ext: pic.ext } : undefined;
				}
			: undefined;
	const info = provider.conversationInfo(agent, session);
	const rawTasks = provider
		.listTasks(agent, session, MAX_SNAPSHOT_TASKS)
		.filter((t) => t.agent === agent && t.session === session)
		.sort((a, b) => a.created - b.created || a.id - b.id);

	const turns: GuestTurn[] = [];
	for (const task of rawTasks) {
		const isNotice = task.kind === "notice";
		const rawPrompt = isNotice ? "" : typeof task.meta?.body === "string" && task.meta.body.length > 0 ? task.meta.body : task.prompt;
		const prompt = sanitizeText(rawPrompt, redact) ?? "";
		const notice = isNotice
			? {
					label: sanitizeText(task.meta?.label ?? "pine", redact) ?? "pine",
					body: sanitizeText(task.meta?.body ?? "", redact) ?? "",
					...(Array.isArray(task.meta?.noticeMeta) && task.meta.noticeMeta.length
						? { meta: task.meta.noticeMeta.map((m) => sanitizeText(m, redact) ?? m) }
						: {}),
				}
			: undefined;
		const taskImages: string[] = [];
		const imgCount = Array.isArray(task.meta?.images) ? task.meta.images.length : 0;
		for (let i = 0; i < imgCount; i++) {
			const ref = `task:${task.id}:${i}`;
			taskImages.push(ref);
			allowedMedia.add(ref);
		}
		if (Array.isArray(task.meta?.shareMedia)) {
			for (const ref of task.meta.shareMedia) {
				if (typeof ref === "string" && ref.startsWith("share:") && SHARE_MEDIA_FILE_RE.test(ref.slice("share:".length))) {
					taskImages.push(ref);
					allowedMedia.add(ref);
				}
			}
		}

		const responder = task.meta?.responder;
		const speakerAgent = responder?.kind === "local-agent" ? (responder.agentId ?? responder.name) : agent;
		const speakerSession = responder?.kind === "local-agent" ? undefined : session;
		const isSynthetic = task.kind === "guest" || task.kind === "room" || task.kind === "join" || task.kind === "notice";
		const t = isSynthetic ? undefined : provider.transcript(task.id);
		const entries: GuestEntry[] = [];
		if (t && t.task.agent === agent && t.task.session === session) {
			for (const entry of t.entries) {
				if (entry.kind === "user") continue;
				if (entry.kind === "thinking" && entry.text) {
					entries.push({ kind: "thinking", text: redact ? redact(entry.text) : entry.text });
				} else if (entry.kind === "text" && entry.text && !silent(entry.text)) {
					const redacted = redact ? redact(entry.text) : entry.text;
					const rewritten = rewriteHostMarkdownMedia(redacted, {
						speakerAgent,
						session: speakerSession,
						allowedMedia,
						wsMedia,
						resolveWorkspace,
					});
					entries.push({ kind: "text", text: rewritten });
				} else if (entry.kind === "tool" && entry.tool) {
					const toolImgs: string[] = [];
					for (const imgId of entry.images ?? []) {
						if (/^[A-Za-z0-9_-]{1,120}$/.test(imgId)) {
							const ref = `tool:${imgId}`;
							toolImgs.push(ref);
							allowedMedia.add(ref);
						}
					}
					entries.push({
						kind: "tool",
						tool: entry.tool,
						...(entry.subject ? { subject: redact ? redact(entry.subject) : entry.subject } : {}),
						...(typeof entry.ok === "boolean" ? { ok: entry.ok } : {}),
						...(typeof entry.ms === "number" ? { ms: entry.ms } : {}),
						...(entry.result ? { result: redact ? redact(entry.result) : entry.result } : {}),
						...(toolImgs.length ? { images: toolImgs } : {}),
					});
				}
			}
		}

		const rawAnswer = typeof task.result === "string" && task.result.length > 0 && !silent(task.result) && !isSteerPlaceholder(task.result) ? (redact ? redact(task.result) : task.result) : undefined;
		const answer = rawAnswer
			? rewriteHostMarkdownMedia(rawAnswer, {
					speakerAgent,
					session: speakerSession,
					allowedMedia,
					wsMedia,
					resolveWorkspace,
				})
			: undefined;
		const answerImages: string[] = [];
		if (Array.isArray(task.meta?.toolImages)) {
			for (const imgId of task.meta.toolImages.slice(0, 4)) {
				if (typeof imgId === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(imgId)) {
					const ref = `tool:${imgId}`;
					answerImages.push(ref);
					allowedMedia.add(ref);
				}
			}
		}
		const error = typeof task.error === "string" && task.error.length > 0 ? (redact ? redact(task.error) : task.error) : undefined;

		const publicArtifacts = Array.isArray(task.meta?.artifacts) && task.meta.artifacts.length
			? sanitizeArtifactMetaList(task.meta.artifacts).map(publicArtifactMeta)
			: undefined;

		turns.push({
			taskId: task.id,
			...(task.kind !== "prompt" ? { kind: task.kind } : {}),
			prompt,
			at: task.created,
			status: task.status,
			images: taskImages,
			entries,
			...(answer ? { answer } : {}),
			...(answerImages.length ? { answerImages } : {}),
			...(publicArtifacts?.length ? { artifacts: publicArtifacts } : {}),
			...(error ? { error } : {}),
			...(task.meta?.participant ? { participant: task.meta.participant } : {}),
			...(responder ? { responder } : {}),
			...(task.meta?.joinEvent ? { joinEvent: task.meta.joinEvent } : {}),
			...(notice ? { notice } : {}),
			...(task.meta?.ambient && task.status === "running" && entries.length === 0 ? { silentStart: true } : {}),
		});
	}

	const live = provider.liveEvents(agent, session);
	const liveEvents: GuestStreamEvent[] = [];
	for (const ev of live.events) {
		const projected = sanitizeGuestLiveEvent(ev, { agent, session }, redact, { resolveWorkspace, wsMedia });
		if (!projected) continue;
		liveEvents.push(projected.event);
		for (const ref of projected.mediaRefs) allowedMedia.add(ref);
	}

	const hostName = cleanDeviceName(provider.hostName?.() ?? os.hostname().replace(/\.local$/, ""));
	const folderName = info?.folder ? path.basename(info.folder) : undefined;
	const agentMeta = provider.agentMeta?.(agent) ?? { id: agent };

	return {
		snapshot: {
			shareId,
			role,
			title: info?.name || session,
			hostName,
			agent: agentMeta,
			session,
			...(info?.model ? { model: info.model } : {}),
			...(folderName ? { folder: folderName } : {}),
			...(info?.branch ? { branch: info.branch } : {}),
			running: live.running.length > 0,
			turns,
			liveEvents,
		},
		allowedMedia,
		wsMedia,
	};
}

/** Pure incremental reducer to keep a `GuestSnapshot` up to date as `share.event` notifications arrive. */
export function applyGuestStreamEvent(snapshot: GuestSnapshot, ev: GuestStreamEvent): GuestSnapshot {
	const turns = snapshot.turns.map((t) =>
		t.taskId === ev.taskId
			? {
					...t,
					entries: t.entries.map((e) => ({ ...e })),
					images: [...t.images],
					...(t.answerImages ? { answerImages: [...t.answerImages] } : {}),
				}
			: t,
	);
	let turn = turns.find((t) => t.taskId === ev.taskId);
	let running = snapshot.running;

	if (ev.kind === "guest_message" || ev.kind === "room_message" || ev.kind === "join_event" || ev.kind === "notice") {
		if (!turn) {
			turns.push({
				taskId: ev.taskId,
				kind: ev.kind === "guest_message" ? "guest" : ev.kind === "room_message" ? "room" : ev.kind === "join_event" ? "join" : "notice",
				prompt: ev.prompt ?? "",
				at: ev.ts,
				status: "done",
				images: ev.images ? [...ev.images] : [],
				entries: [],
				...(ev.participant ? { participant: ev.participant } : {}),
				...(ev.joinEvent ? { joinEvent: ev.joinEvent } : {}),
				...(ev.notice ? { notice: ev.notice } : {}),
			});
		}
		return { ...snapshot, running, turns };
	}

	if (ev.kind === "started") {
		running = !ev.silentStart;
		if (!turn) {
			turn = {
				taskId: ev.taskId,
				prompt: ev.prompt ?? "",
				at: ev.ts,
				status: "running",
				images: ev.images ? [...ev.images] : [],
				entries: [],
				...(ev.responder ? { responder: ev.responder } : {}),
				...(ev.silentStart ? { silentStart: true } : {}),
			};
			turns.push(turn);
		} else {
			turn.status = "running";
			if (ev.prompt !== undefined && !turn.prompt) turn.prompt = ev.prompt;
			if (ev.images?.length) turn.images = [...ev.images];
			if (ev.responder && !turn.responder) turn.responder = ev.responder;
			if (ev.silentStart) turn.silentStart = true;
		}
		return { ...snapshot, running, turns };
	}

	if (!turn) {
		turn = {
			taskId: ev.taskId,
			prompt: ev.prompt ?? "",
			at: ev.ts,
			status: "running",
			images: ev.images ? [...ev.images] : [],
			entries: [],
			...(ev.responder ? { responder: ev.responder } : {}),
		};
		turns.push(turn);
	}

	switch (ev.kind) {
		case "delta": {
			turn.silentStart = undefined;
			const text = ev.text ?? "";
			const last = turn.entries[turn.entries.length - 1];
			if (last && last.kind === "text") last.text = (last.text ?? "") + text;
			else turn.entries.push({ kind: "text", text });
			running = true;
			break;
		}
		case "thinking": {
			const text = ev.text ?? "";
			const last = turn.entries[turn.entries.length - 1];
			if (last && last.kind === "thinking") last.text = (last.text ?? "") + text;
			else turn.entries.push({ kind: "thinking", text });
			if (!turn.silentStart) running = true;
			break;
		}
		case "tool": {
			turn.silentStart = undefined;
			turn.entries.push({ kind: "tool", tool: ev.tool ?? "", subject: ev.subject });
			running = true;
			break;
		}
		case "tool_done": {
			let target: GuestEntry | undefined;
			for (let i = turn.entries.length - 1; i >= 0; i--) {
				const e = turn.entries[i];
				if (e.kind === "tool" && e.ok === undefined && (!ev.tool || e.tool === ev.tool)) {
					target = e;
					break;
				}
			}
			if (target) {
				target.ok = ev.ok ?? true;
				target.ms = ev.ms;
				if (ev.result !== undefined) target.result = ev.result;
				if (ev.images?.length) target.images = [...ev.images];
			} else {
				turn.entries.push({
					kind: "tool",
					tool: ev.tool ?? "",
					subject: ev.subject,
					ok: ev.ok ?? true,
					ms: ev.ms,
					result: ev.result,
					images: ev.images ? [...ev.images] : undefined,
				});
			}
			break;
		}
		case "message": {
			if (ev.text) {
				const last = turn.entries[turn.entries.length - 1];
				if (last && last.kind === "text") last.text = ev.text;
				else turn.entries.push({ kind: "text", text: ev.text });
			}
			break;
		}
		case "done": {
			turn.silentStart = undefined;
			turn.status = "done";
			if (ev.text !== undefined) turn.answer = ev.text;
			if (ev.answerImages?.length) turn.answerImages = [...ev.answerImages];
			if (ev.artifacts?.length) turn.artifacts = ev.artifacts.map((a) => ({ ...a }));
			if (ev.responder && !turn.responder) turn.responder = ev.responder;
			running = turns.some((t) => (t.status === "running" || t.status === "pending") && !t.silentStart);
			break;
		}
		case "failed": {
			turn.silentStart = undefined;
			turn.status = "failed";
			turn.error = ev.error ?? "Failed";
			running = turns.some((t) => (t.status === "running" || t.status === "pending") && !t.silentStart);
			break;
		}
		case "cancelled": {
			turn.silentStart = undefined;
			turn.status = "cancelled";
			running = turns.some((t) => (t.status === "running" || t.status === "pending") && !t.silentStart);
			break;
		}
	}

	const boundedTurns = turns.length > MAX_SNAPSHOT_TASKS ? turns.slice(-MAX_SNAPSHOT_TASKS) : turns;
	return { ...snapshot, running, turns: boundedTurns };
}

export type PendingGuestAuth =
	| { kind: "invite"; inviteId: string; role: ShareRole; target?: ShareTarget; agent: string; session: string; publicKey: string; guestId: string; device: string }
	| { kind: "grant"; grantId: string; publicKey: string; device?: string };

interface ActiveGuestConnection {
	channelId: string;
	grantId: string;
	agent: string;
	session: string;
	role: ShareRole;
	channel: PeerChannel;
	allowedMedia: Set<string>;
	wsMedia: Map<string, WorkspaceMediaEntry>;
	unsubBus?: () => void;
}

interface PendingGuestA2ATask {
	grantId: string;
	taskId: string;
	task: A2ATask;
	resolve: (task: A2ATask) => void;
	reject: (err: Error) => void;
	settled: boolean;
}

export class ShareManager {
	readonly artifacts: ArtifactStore;
	private dir: string;
	private mediaDir: string;
	private file: string;
	private bus?: Bus;
	private log?: Logger;
	private now: () => number;
	private provider?: ShareDataProvider;

	private invites = new Map<string, ShareInviteRecord>();
	private grants = new Map<string, ShareGrantRecord>();
	private roomSettings = new Map<string, ShareRoomSettings>();
	private liveByGrant = new Map<string, Set<ActiveGuestConnection>>();
	private removedHostAgents = new Map<string, Set<string>>();
	private invitedHostAgents = new Map<string, Set<string>>();
	private typingByRoom = new Map<string, Map<string, ShareTypingState>>();
	private seenByRoom = new Map<string, Map<string, ShareSeenState>>();
	private workingByRoom = new Map<string, Map<string, ShareAgentWorkingState>>();
	private guestA2ACards = new Map<string, { cards: A2AAgentCard[]; unsupported?: boolean; refreshedAt: number }>();
	private pendingGuestA2ATasks = new Map<string, PendingGuestA2ATask>();
	private nextRemoteBoardRunId = -1;
	private remoteBoardRuns = new Map<string, number>();
	private remoteBoardRunMeta = new Map<number, { grantId: string; agent: string; session: string; runKey: string }>();
	private remoteBoardDisconnectTimers = new Map<string, () => void>();
	private scheduleGrace: (fn: () => void, ms: number) => () => void;
	private rateLimiter: RateLimiter;
	private artifactUploads: ArtifactUploadManager;

	constructor(opts: {
		dataDir: string;
		artifacts?: ArtifactStore;
		bus?: Bus;
		log?: Logger;
		now?: () => number;
		provider?: ShareDataProvider;
		scheduleGrace?: (fn: () => void, ms: number) => () => void;
	}) {
		this.dir = path.join(opts.dataDir, "shares");
		this.mediaDir = path.join(opts.dataDir, "media", "share");
		this.file = path.join(this.dir, "shares.json");
		this.artifacts = opts.artifacts ?? new ArtifactStore({ dir: path.join(this.dir, "artifacts"), now: opts.now });
		this.bus = opts.bus;
		this.log = opts.log;
		this.now = opts.now ?? (() => Date.now());
		this.provider = opts.provider;
		this.scheduleGrace =
			opts.scheduleGrace ??
			((fn, ms) => {
				const timer = setTimeout(fn, ms);
				timer.unref();
				return () => clearTimeout(timer);
			});
		this.rateLimiter = new RateLimiter(this.now);
		this.artifactUploads = new ArtifactUploadManager(this.artifacts, this.now);
		this.load();
	}

	setProvider(provider: ShareDataProvider): void {
		this.provider = provider;
	}

	private load(): void {
		if (!fs.existsSync(this.file)) return;
		try {
			const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<ShareStoreFile>;
			if (parsed.version !== 1) return;
			const t = this.now();
			for (const inv of parsed.invites ?? []) {
				const target = sanitizeShareTarget(inv?.target);
				if (
					inv &&
					typeof inv.id === "string" &&
					typeof inv.agent === "string" &&
					typeof inv.session === "string" &&
					(inv.session.length > 0 || isAgentScopedTarget(target)) &&
					isShareRole(inv.role) &&
					isRoleValidForTarget(inv.role, target) &&
					typeof inv.secretHash === "string" &&
					typeof inv.expiresAt === "number" &&
					!isInviteExpired(inv, t)
				) {
					const uses = typeof inv.uses === "number" && Number.isFinite(inv.uses) && inv.uses > 0 ? Math.floor(inv.uses) : undefined;
					const revokedKeys = Array.isArray(inv.revokedKeys)
						? inv.revokedKeys.filter((k): k is string => typeof k === "string" && k.length > 0).slice(0, MAX_GRANTS_GLOBAL)
						: undefined;
					this.invites.set(inv.id, {
						...inv,
						role: inv.role,
						...(target ? { target } : { target: undefined }),
						...(uses ? { uses } : {}),
						...(revokedKeys?.length ? { revokedKeys } : {}),
					});
				}
			}
			for (const g of parsed.grants ?? []) {
				const target = sanitizeShareTarget(g?.target);
				if (
					g &&
					typeof g.id === "string" &&
					typeof g.agent === "string" &&
					typeof g.session === "string" &&
					(g.session.length > 0 || isAgentScopedTarget(target)) &&
					isShareRole(g.role) &&
					isRoleValidForTarget(g.role, target) &&
					typeof g.publicKey === "string" &&
					typeof g.guestId === "string"
				) {
					const broughtAgents = !target && Array.isArray(g.broughtAgents)
						? g.broughtAgents
								.filter((a): a is GuestBroughtAgent => Boolean(a && typeof a.id === "string" && GUEST_AGENT_ID_RE.test(a.id)))
								.slice(0, MAX_GUEST_AGENTS_PER_GRANT)
						: undefined;
					const inviteSecretHash = typeof g.inviteSecretHash === "string" && g.inviteSecretHash.length > 0 ? g.inviteSecretHash : undefined;
					this.grants.set(g.id, {
						...g,
						role: g.role,
						...(target ? { target } : { target: undefined }),
						device: cleanDeviceName(g.device),
						...(inviteSecretHash ? { inviteSecretHash } : {}),
						...(broughtAgents?.length ? { broughtAgents } : {}),
					});
				}
			}
			for (const r of parsed.rooms ?? []) {
				if (r && typeof r.agent === "string" && r.agent && typeof r.session === "string" && r.session) {
					const exposed: string[] = [];
					const seen = new Set<string>();
					for (const name of Array.isArray(r.exposedBoards) ? r.exposedBoards : []) {
						if (typeof name !== "string" || !name.trim()) continue;
						try {
							const norm = boardName(name);
							if (norm && !seen.has(norm)) {
								seen.add(norm);
								exposed.push(norm);
							}
						} catch {}
					}
					if (exposed.length) {
						this.roomSettings.set(this.roomKey(r.agent, r.session), {
							agent: r.agent,
							session: r.session,
							exposedBoards: exposed.sort(),
						});
					}
				}
			}
		} catch (err) {
			this.log?.warn(`could not read ${this.file}: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	private save(): void {
		const rooms = [...this.roomSettings.values()].filter((r) => r.exposedBoards && r.exposedBoards.length > 0);
		const data: ShareStoreFile = {
			version: 1,
			invites: [...this.invites.values()],
			grants: [...this.grants.values()],
			...(rooms.length ? { rooms } : {}),
		};
		atomicWrite(this.file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
	}

	private pruneExpiredInvites(): boolean {
		const t = this.now();
		let removed = false;
		for (const [id, inv] of this.invites) {
			if (isInviteExpired(inv, t)) {
				this.invites.delete(id);
				removed = true;
			}
		}
		return removed;
	}

	private emitChanged(agent: string, session: string): void {
		this.bus?.publish("pine/shares", { agent, session }, { source: "shares", persist: false });
	}

	hasActiveShares(): boolean {
		this.pruneExpiredInvites();
		return this.invites.size > 0 || this.grants.size > 0;
	}

	isGrantOnline(grantId: string): boolean {
		const set = this.liveByGrant.get(grantId);
		return Boolean(set && set.size > 0);
	}

	private hostNameOf(): string {
		return cleanDeviceName(this.provider?.hostName?.() ?? os.hostname().replace(/\.local$/, ""));
	}

	private roomKey(agent: string, session: string): string {
		return `${agent}\0${session}`;
	}

	/** Whether `(agent, session)` has at least one active grant (`"viewer"` or `"chat"`). */
	hasGrants(agent: string, session: string): boolean {
		for (const g of this.grants.values()) {
			if (g.agent === agent && g.session === session) return true;
		}
		return false;
	}

	/** Whether `(agent, session)` has at least one active chat-capable (`"chat"` or `"collaborator"`) guest grant. */
	hasChatGuests(agent: string, session: string): boolean {
		for (const g of this.grants.values()) {
			if (g.agent === agent && g.session === session && shareRoleCanChat(g.role)) return true;
		}
		return false;
	}

	/** Distinct guest display names currently granted chat-capable access to `(agent, session)`. */
	guestNames(agent: string, session: string): string[] {
		const out: string[] = [];
		const seen = new Set<string>();
		for (const g of this.grants.values()) {
			if (g.agent === agent && g.session === session && shareRoleCanChat(g.role) && !seen.has(g.device)) {
				seen.add(g.device);
				out.push(g.device);
			}
		}
		return out;
	}

	/** Check and consume a rate token for ambient hot-room fan-out (separate from explicit `share.ask`). */
	consumeAmbientRate(agent: string, session: string): boolean {
		return this.rateLimiter.consume(`ambient:${agent}:${session}`, DEFAULT_SHARE_AMBIENT_RATE).ok;
	}

	/** Admit (or re-admit) a local host agent into `(agent, session)` when the owner explicitly `@`-mentions it. */
	allowHostAgentInRoom(agent: string, session: string, targetAgent: string): void {
		if (!targetAgent || targetAgent === agent) return;
		const rk = this.roomKey(agent, session);
		let changed = false;
		const removed = this.removedHostAgents.get(rk);
		if (removed && removed.delete(targetAgent)) {
			if (removed.size === 0) this.removedHostAgents.delete(rk);
			changed = true;
		}
		let invited = this.invitedHostAgents.get(rk);
		if (!invited) {
			invited = new Set();
			this.invitedHostAgents.set(rk, invited);
		}
		if (!invited.has(targetAgent)) {
			invited.add(targetAgent);
			changed = true;
		}
		if (changed) this.notifyAgentsChanged(agent, session);
	}

	/** Owner-only: remove an invited local host agent or guest-brought remote agent from this shared room. */
	removeRoomAgent(agent: string, session: string, opts: { targetAgent: string; grantId?: string }): boolean {
		const target = opts.targetAgent.trim();
		if (!target) return false;
		if (opts.grantId) {
			const g = this.grants.get(opts.grantId);
			if (!g || g.agent !== agent || g.session !== session || !g.broughtAgents?.length) return false;
			const next = g.broughtAgents.filter((a) => a.id !== target);
			if (next.length === g.broughtAgents.length) return false;
			g.broughtAgents = next.length ? next : undefined;
			this.save();
			this.setRoomAgentWorking(agent, session, { agentId: target, ownerName: g.device, grantId: g.id, active: false });
			this.notifyAgentsChanged(agent, session);
			return true;
		}
		// Host local agent (cannot remove the session's owning primary agent)
		if (target === agent) return false;
		const rk = this.roomKey(agent, session);
		const invited = this.invitedHostAgents.get(rk);
		if (invited) {
			invited.delete(target);
			if (invited.size === 0) this.invitedHostAgents.delete(rk);
		}
		let set = this.removedHostAgents.get(rk);
		if (!set) {
			set = new Set();
			this.removedHostAgents.set(rk, set);
		}
		set.add(target);
		this.setRoomAgentWorking(agent, session, { agentId: target, ownerName: this.hostNameOf(), active: false });
		this.notifyAgentsChanged(agent, session);
		return true;
	}

	/** Save a magic-byte-verified media payload uploaded by a `"chat"` room guest under `<dataDir>/media/share/`. */
	saveShareMedia(agent: string, session: string, bytes: Buffer): { file: string; ref: string; urlToken: string; mime: string } {
		if (!bytes || bytes.length === 0) throw new PeerError("bad_request", "empty media payload");
		if (bytes.length > MAX_SHARE_MEDIA_BYTES) {
			throw new PeerError("bad_request", `media exceeds ${MAX_SHARE_MEDIA_BYTES} byte limit`);
		}
		const sniffed = sniffShareMedia(bytes);
		if (!sniffed) {
			throw new PeerError("bad_request", "unsupported or unsafe media type (images, video, and audio only)");
		}
		const file = `${crypto.randomBytes(12).toString("base64url")}.${sniffed.ext}`;
		fs.mkdirSync(this.mediaDir, { recursive: true, mode: 0o700 });
		fs.writeFileSync(path.join(this.mediaDir, file), bytes, { mode: 0o600 });
		const ref = `share:${file}`;
		for (const g of this.grants.values()) {
			if (g.agent !== agent || g.session !== session) continue;
			const set = this.liveByGrant.get(g.id);
			if (!set) continue;
			for (const conn of set) conn.allowedMedia.add(ref);
		}
		return { file, ref, urlToken: `${SHARE_MEDIA_PREFIX}${file}`, mime: sniffed.mime };
	}

	/** Read a previously saved share media file, re-verifying filename syntax and magic bytes. */
	readShareMedia(file: string): { mime: string; bytes: Buffer } | undefined {
		if (!SHARE_MEDIA_FILE_RE.test(file)) return undefined;
		const full = path.join(this.mediaDir, file);
		try {
			const stat = fs.statSync(full);
			if (!stat.isFile() || stat.size === 0 || stat.size > MAX_SHARE_MEDIA_BYTES) return undefined;
			const bytes = fs.readFileSync(full);
			const sniffed = sniffShareMedia(bytes);
			if (!sniffed) return undefined;
			return { mime: sniffed.mime, bytes };
		} catch {
			return undefined;
		}
	}

	/** Broadcast a live Canvas change to all connected guests in `(agent, session)` (strictly filtered for standalone canvas grants). */
	notifyCanvasChanged(agent: string, session: string, ev: CanvasUpdateEvent): void {
		// Never expose the host's local filesystem path (`doc.dir`) to shared-room guests.
		const wireEv: CanvasUpdateEvent =
			ev.kind === "doc" && ev.doc.dir !== undefined ? { ...ev, doc: { ...ev.doc, dir: undefined } } : ev;
		for (const g of this.grants.values()) {
			if (g.agent !== agent || g.session !== session) continue;
			let payload: CanvasUpdateEvent | undefined = wireEv;
			if (g.target) {
				if (g.target.kind !== "canvas") continue;
				const cid = g.target.canvasId;
				const filterState = (st: CanvasSessionState): CanvasSessionState => {
					const only = st.items.filter((i) => i.id === cid);
					return { open: only.length > 0, activeId: only[0]?.id, items: only };
				};
				if (wireEv.kind === "list") {
					payload = { kind: "list", state: filterState(wireEv.state) };
				} else if (wireEv.kind === "doc") {
					if (wireEv.doc.id !== cid) continue;
					payload = wireEv.sessionState ? { ...wireEv, sessionState: filterState(wireEv.sessionState) } : wireEv;
				} else if (wireEv.kind === "delete") {
					if (wireEv.id !== cid) continue;
					payload = { kind: "delete", id: cid, state: filterState(wireEv.state) };
				} else if (wireEv.id !== cid) {
					continue;
				}
			}
			const set = this.liveByGrant.get(g.id);
			if (!set) continue;
			for (const conn of set) {
				if (!conn.channel.isClosed) {
					try {
						conn.channel.notify("share.canvas", payload);
					} catch {}
				}
			}
		}
	}

	/** Notify connected guests that a Design workspace changed (conversation rooms + matching standalone Design grants). */
	notifyDesignChanged(agent: string, session: string, target?: { workspace: string; scope: "session" | "agent" }): void {
		let roomSnap: SharedDesignSnapshot | undefined;
		let roomSnapLoaded = false;
		const targetSnapCache = new Map<string, SharedDesignSnapshot | undefined>();
		for (const g of this.grants.values()) {
			if (g.agent !== agent) continue;
			const set = this.liveByGrant.get(g.id);
			if (!set || set.size === 0) continue;
			let snap: SharedDesignSnapshot | undefined;
			if (!g.target) {
				if (!session || g.session !== session) continue;
				if (!roomSnapLoaded) {
					roomSnap = this.provider?.designSnapshot?.(agent, session);
					roomSnapLoaded = true;
				}
				snap = roomSnap;
			} else if (g.target.kind === "design") {
				if (g.target.scope === "session") {
					if (!session || g.session !== session) continue;
					if (target && (target.scope !== "session" || target.workspace !== g.target.workspace)) continue;
				} else {
					if (target && (target.scope !== "agent" || target.workspace !== g.target.workspace)) continue;
					if (!target && session && g.session && g.session !== session) continue;
				}
				const key = `${g.session}\0${g.target.scope}\0${g.target.workspace}`;
				if (!targetSnapCache.has(key)) {
					targetSnapCache.set(
						key,
						this.provider?.designSnapshot?.(agent, g.session, { workspace: g.target.workspace, scope: g.target.scope }),
					);
				}
				snap = targetSnapCache.get(key);
			} else {
				continue;
			}
			for (const conn of set) {
				if (!conn.channel.isClosed) {
					try {
						conn.channel.notify("share.design", { snapshot: snap ?? null });
					} catch {}
				}
			}
		}
	}

	/** Agent-scoped board names on `agent` currently exposed to room `(agent, session)`. */
	exposedBoardsOf(agent: string, session: string): string[] {
		const rec = this.roomSettings.get(this.roomKey(agent, session));
		if (!rec?.exposedBoards?.length) return [];
		const boards = this.provider?.boards;
		if (!boards) return [...rec.exposedBoards];
		// Only keep names that still exist as `scope: "agent"` boards owned by `agent`.
		return rec.exposedBoards.filter((name) => Boolean(boards.find("agent", agent, "", name)));
	}

	/** All `scope: "agent"` boards owned by `agent` (for Participants UI allowlist). */
	availableAgentBoards(agent: string): RoomBoardBrief[] {
		const boards = this.provider?.boards;
		if (!boards) return [];
		return boards
			.list()
			.filter((b) => b.scope === "agent" && b.agent === agent && b.name.length > 0)
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((b) => ({ id: b.id, name: b.name, scope: "agent" as const, counts: boards.counts(b.id) }));
	}

	/** Owner-only: update which `scope: "agent"` boards of `agent` are exposed in `(agent, session)`. */
	setRoomExposedBoards(agent: string, session: string, rawNames: string[]): string[] {
		if (!this.provider) throw new PeerError("internal", "share provider is not configured");
		if (!this.provider.hasAgent(agent)) throw new PeerError("bad_request", `unknown agent "${agent}"`);
		const boards = this.provider.boards;
		if (!boards) throw new PeerError("internal", "boards are unavailable");
		if (!Array.isArray(rawNames)) throw new PeerError("bad_request", "boards must be an array of board names");
		const next: string[] = [];
		const seen = new Set<string>();
		for (const raw of rawNames) {
			if (typeof raw !== "string" || !raw.trim()) continue;
			let norm: string;
			try {
				norm = boardName(raw);
			} catch (e) {
				throw new PeerError("bad_request", e instanceof Error ? e.message : "invalid board name");
			}
			if (!norm || seen.has(norm)) continue;
			const found = boards.find("agent", agent, "", norm);
			if (!found) {
				throw new PeerError("bad_request", `agent board "${norm}" does not exist on agent "${agent}"`);
			}
			seen.add(norm);
			next.push(norm);
		}
		next.sort();
		const rk = this.roomKey(agent, session);
		const prev = this.roomSettings.get(rk)?.exposedBoards ?? [];
		if (next.length) {
			this.roomSettings.set(rk, { agent, session, exposedBoards: next });
		} else {
			this.roomSettings.delete(rk);
		}
		// Release remote board leases on any agent board that was just unexposed.
		const nextSet = new Set(next);
		for (const removedName of prev) {
			if (nextSet.has(removedName)) continue;
			const removedBoard = boards.find("agent", agent, "", removedName);
			if (!removedBoard) continue;
			for (const [runNum, meta] of [...this.remoteBoardRunMeta]) {
				if (meta.agent !== agent || meta.session !== session) continue;
				for (const item of boards.heldBy(runNum)) {
					if (item.board === removedBoard.id) {
						try {
							boards.reopen(item.id, { run: runNum });
						} catch {}
					}
				}
			}
		}
		this.save();
		this.notifyAgentsChanged(agent, session);
		return next;
	}

	private listRoomBoardBriefs(agent: string, session: string): RoomBoardBrief[] {
		const boards = this.provider?.boards;
		if (!boards) return [];
		const local = boards
			.list()
			.filter((b) => b.scope === "local" && b.agent === agent && b.session === session)
			.sort((a, b) => (a.name === "" ? -1 : b.name === "" ? 1 : a.name.localeCompare(b.name)))
			.map((b) => ({ id: b.id, name: b.name, scope: "local" as const, counts: boards.counts(b.id) }));
		const exposedNames = new Set(this.exposedBoardsOf(agent, session));
		const exposed = exposedNames.size
			? boards
					.list()
					.filter((b) => b.scope === "agent" && b.agent === agent && exposedNames.has(b.name))
					.sort((a, b) => a.name.localeCompare(b.name))
					.map((b) => ({ id: b.id, name: b.name, scope: "agent" as const, counts: boards.counts(b.id) }))
			: [];
		return [...local, ...exposed];
	}

	private listTargetBoardBriefs(agent: string, session: string, target: Extract<ShareTarget, { kind: "board" }>): RoomBoardBrief[] {
		const boards = this.provider?.boards;
		if (!boards) return [];
		const found = boards.find(target.scope, agent, target.scope === "local" ? session : "", target.board);
		if (!found) return [];
		return [{ id: found.id, name: found.name, scope: target.scope, counts: boards.counts(found.id) }];
	}

	/** Notify connected board-capable grants (`collaborator`, `owner-peer`, and standalone board grants) that a board changed. */
	notifyBoardChanged(
		agent: string,
		session: string,
		ev: {
			what: RoomBoardUpdateEvent["what"];
			boardId: number;
			boardName: string;
			boardScope?: "local" | "agent";
			itemId?: number;
			by?: string;
			tainted?: boolean;
		},
	): void {
		if (!this.provider?.boards) return;
		const evScope = ev.boardScope ?? "local";
		const roomTargets: PeerChannel[] = [];
		const standaloneTargets: Array<{ channel: PeerChannel; target: Extract<ShareTarget, { kind: "board" }>; session: string }> = [];
		for (const g of this.grants.values()) {
			if (g.agent !== agent) continue;
			const set = this.liveByGrant.get(g.id);
			if (!set || set.size === 0) continue;
			if (!g.target) {
				if (g.session !== session || this.boardAccessOf(g.id) === "none") continue;
				for (const conn of set) {
					if (!conn.channel.isClosed) roomTargets.push(conn.channel);
				}
			} else if (g.target.kind === "board") {
				if (g.target.scope !== evScope || g.target.board !== ev.boardName) continue;
				if (evScope === "local" && g.session !== session) continue;
				for (const conn of set) {
					if (!conn.channel.isClosed) standaloneTargets.push({ channel: conn.channel, target: g.target, session: g.session });
				}
			}
		}
		if (roomTargets.length) {
			const payload: RoomBoardUpdateEvent = {
				what: ev.what,
				boardId: ev.boardId,
				boardName: ev.boardName,
				...(ev.boardScope ? { boardScope: ev.boardScope } : {}),
				...(ev.itemId !== undefined ? { itemId: ev.itemId } : {}),
				...(ev.by ? { by: ev.by } : {}),
				...(ev.tainted !== undefined ? { tainted: ev.tainted } : {}),
				boards: this.listRoomBoardBriefs(agent, session),
			};
			for (const ch of roomTargets) {
				try {
					ch.notify("share.board", payload);
				} catch {}
			}
		}
		for (const entry of standaloneTargets) {
			const payload: RoomBoardUpdateEvent = {
				what: ev.what,
				boardId: ev.boardId,
				boardName: ev.boardName,
				boardScope: evScope,
				...(ev.itemId !== undefined ? { itemId: ev.itemId } : {}),
				...(ev.by ? { by: ev.by } : {}),
				...(ev.tainted !== undefined ? { tainted: ev.tainted } : {}),
				boards: this.listTargetBoardBriefs(agent, entry.session, entry.target),
			};
			try {
				entry.channel.notify("share.board", payload);
			} catch {}
		}
	}

	/** Notify every shared room on `agent` exposing agent-scoped board `boardName`, plus standalone agent-board grants. */
	notifyAgentBoardChanged(
		agent: string,
		boardName: string,
		ev: { what: RoomBoardUpdateEvent["what"]; boardId: number; itemId?: number; by?: string; tainted?: boolean },
	): void {
		if (!this.provider?.boards || !boardName) return;
		const notifiedStandalone = new Set<string>();
		for (const room of this.roomSettings.values()) {
			if (room.agent !== agent || !room.exposedBoards?.includes(boardName)) continue;
			this.notifyBoardChanged(room.agent, room.session, {
				what: ev.what,
				boardId: ev.boardId,
				boardName,
				boardScope: "agent",
				...(ev.itemId !== undefined ? { itemId: ev.itemId } : {}),
				...(ev.by ? { by: ev.by } : {}),
				...(ev.tainted !== undefined ? { tainted: ev.tainted } : {}),
			});
			notifiedStandalone.add(boardName);
		}
		// Standalone agent-board grants work even when no conversation room exposes this board.
		if (!notifiedStandalone.has(boardName)) {
			this.notifyBoardChanged(agent, "", {
				what: ev.what,
				boardId: ev.boardId,
				boardName,
				boardScope: "agent",
				...(ev.itemId !== undefined ? { itemId: ev.itemId } : {}),
				...(ev.by ? { by: ev.by } : {}),
				...(ev.tainted !== undefined ? { tainted: ev.tainted } : {}),
			});
		}
	}

	/** Broadcast an ephemeral live cursor / presence entry to connected guests in `(agent, session)`. */
	broadcastCursor(agent: string, session: string, cursor: SurfaceCursor, excludeGrantId?: string): void {
		const ev: SharePresenceEvent = { kind: "cursor", ...cursor };
		this.broadcastPresence(agent, session, ev, excludeGrantId);
	}

	/** Host display name for attribution on Canvas and shared rooms. */
	hostDisplayName(): string {
		return this.hostNameOf();
	}

	private broadcastPresence(agent: string, session: string, ev: SharePresenceEvent, excludeGrantId?: string): void {
		for (const g of this.grants.values()) {
			if (g.agent !== agent) continue;
			if (excludeGrantId && g.id === excludeGrantId) continue;
			if (!g.target) {
				if (g.session !== session) continue;
			} else {
				// Standalone surface grants receive ONLY cursor presence strictly matching their target surface.
				if (ev.kind !== "cursor") continue;
				if (g.target.kind === "canvas") {
					if (g.session !== session || ev.surface !== "canvas" || ev.targetId !== g.target.canvasId) continue;
				} else if (g.target.kind === "design") {
					if (ev.surface !== "design" || ev.targetId !== g.target.workspace) continue;
					if (g.target.scope === "session" && g.session !== session) continue;
				} else {
					continue;
				}
			}
			const set = this.liveByGrant.get(g.id);
			if (!set) continue;
			for (const conn of set) {
				if (!conn.channel.isClosed) {
					conn.channel.notify("share.presence", ev);
				}
			}
		}
		this.bus?.publish("pine/share-presence", { agent, session, presence: ev }, { source: "shares", persist: false });
	}

	/** Snapshot of active read receipts and working room agents for `(agent, session)`. */
	roomPresence(agent: string, session: string): { seen: ShareSeenState[]; workingAgents: ShareAgentWorkingState[]; typing: ShareTypingState[] } {
		const rk = this.roomKey(agent, session);
		const now = this.now();
		const typing: ShareTypingState[] = [];
		const tMap = this.typingByRoom.get(rk);
		if (tMap) {
			for (const [k, v] of tMap) {
				if (!v.active || now - v.ts > TYPING_TTL_MS) tMap.delete(k);
				else typing.push(v);
			}
		}
		const workingAgents: ShareAgentWorkingState[] = [];
		const wMap = this.workingByRoom.get(rk);
		if (wMap) {
			for (const [k, v] of wMap) {
				if (!v.active || now - v.ts > WORKING_TTL_MS) wMap.delete(k);
				else workingAgents.push(v);
			}
		}
		const seen = [...(this.seenByRoom.get(rk)?.values() ?? [])];
		return { seen, workingAgents, typing };
	}

	/** Host owner typing status in `(agent, session)`. */
	setHostTyping(agent: string, session: string, active: boolean): void {
		const rk = this.roomKey(agent, session);
		const ev: SharePresenceEvent = { kind: "typing", who: this.hostNameOf(), active, ts: this.now() };
		let map = this.typingByRoom.get(rk);
		if (!map) {
			map = new Map();
			this.typingByRoom.set(rk, map);
		}
		if (active) map.set("host", ev);
		else map.delete("host");
		this.broadcastPresence(agent, session, ev);
	}

	/** Host owner read receipt in `(agent, session)`. */
	setHostSeen(agent: string, session: string, taskId: number): void {
		if (!Number.isFinite(taskId) || taskId <= 0) return;
		const rk = this.roomKey(agent, session);
		let map = this.seenByRoom.get(rk);
		if (!map) {
			map = new Map();
			this.seenByRoom.set(rk, map);
		}
		const prev = map.get("host");
		if (prev && prev.taskId >= taskId) return;
		const ev: SharePresenceEvent = { kind: "seen", who: this.hostNameOf(), taskId, ts: this.now() };
		map.set("host", ev);
		this.broadcastPresence(agent, session, ev);
	}

	/** Update and broadcast a room agent's live `working` status (`active: true` -> `false`). */
	setRoomAgentWorking(
		agent: string,
		session: string,
		opts: { agentId: string; ownerName?: string; grantId?: string; active: boolean },
	): void {
		const rk = this.roomKey(agent, session);
		const key = `${opts.grantId ?? "host"}:${opts.agentId}`;
		let map = this.workingByRoom.get(rk);
		if (!map) {
			map = new Map();
			this.workingByRoom.set(rk, map);
		}
		const ev: SharePresenceEvent = {
			kind: "working",
			agent: opts.agentId,
			...(opts.ownerName ? { ownerName: opts.ownerName } : {}),
			...(opts.grantId ? { grantId: opts.grantId } : {}),
			active: opts.active,
			ts: this.now(),
		};
		if (opts.active) map.set(key, ev);
		else map.delete(key);
		this.broadcastPresence(agent, session, ev);
	}

	/** Full room agent roster for `(agent, session)`: host primary agent, any local agents host invoked here (not removed), and guest-brought agents. */
	roomAgents(agent: string, session: string): RoomAgentInfo[] {
		const hostName = this.hostNameOf();
		const hostIdsRaw = this.provider?.roomHostAgents?.(agent, session) ?? [agent];
		const rk = this.roomKey(agent, session);
		const removed = this.removedHostAgents.get(rk);
		const invited = this.invitedHostAgents.get(rk);
		const seenHost = new Set<string>();
		const entries: Array<{
			id: string;
			owner: "host" | "guest";
			ownerName: string;
			grantId?: string;
			online: boolean;
			color?: string;
			initials?: string;
			description?: string;
		}> = [];
		for (const id of [agent, ...hostIdsRaw, ...(invited ?? [])]) {
			if (!id || seenHost.has(id)) continue;
			if (id !== agent && removed?.has(id)) continue;
			if (this.provider && !this.provider.hasAgent(id)) continue;
			seenHost.add(id);
			const meta = this.provider?.agentMeta?.(id);
			entries.push({
				id,
				owner: "host",
				ownerName: hostName,
				online: true,
				...(meta?.color ? { color: meta.color } : {}),
				...(meta?.initials ? { initials: meta.initials } : {}),
				...(meta?.description ? { description: meta.description } : {}),
			});
		}
		for (const g of this.grants.values()) {
			if (g.agent !== agent || g.session !== session || !shareRoleCanChat(g.role) || !g.broughtAgents?.length) continue;
			const online = this.isGrantOnline(g.id);
			for (const ba of g.broughtAgents) {
				entries.push({
					id: ba.id,
					owner: "guest",
					ownerName: g.device,
					grantId: g.id,
					online,
					...(ba.color ? { color: ba.color } : {}),
					...(ba.initials ? { initials: ba.initials } : {}),
					...(ba.description ? { description: ba.description } : {}),
				});
			}
		}
		return buildRoomAgents(entries);
	}

	/** Guest-brought remote agents currently registered inside `(agent, session)`. */
	roomGuestAgents(agent: string, session: string): RoomAgentInfo[] {
		return this.roomAgents(agent, session).filter((a) => a.owner === "guest");
	}

	/** Whether a chat/collaborator grant belongs to a locally paired `trust: "owner"`, `approval: "auto"` peer (Ed25519 verified). */
	isOwnerPeerGrant(grantId: string, agentId?: string): boolean {
		const g = this.grants.get(grantId);
		if (!g || g.target || !shareRoleCanChat(g.role)) return false;
		return Boolean(this.provider?.peerTrust?.(g.guestId, agentId)?.owner);
	}

	/** Whether a grant belongs to a locally paired `trust: "owner"`, `approval: "auto"` peer regardless of role (for UI badge & role lock). */
	isPairedOwnerPeerGrant(grantId: string): boolean {
		const g = this.grants.get(grantId);
		if (!g || g.target) return false;
		return Boolean(this.provider?.peerTrust?.(g.guestId)?.owner);
	}

	/** Whether a chat/collaborator grant belongs to an owner-trusted peer with `peer.files === true`. */
	isOwnerPeerFilesAllowed(grantId: string, agentId?: string): boolean {
		const g = this.grants.get(grantId);
		if (!g || g.target || !shareRoleCanChat(g.role)) return false;
		const t = this.provider?.peerTrust?.(g.guestId, agentId);
		return Boolean(t?.owner && t?.files);
	}

	/**
	 * Per-grant board capability:
	 * - `"owner"`: locally paired `trust: "owner"`, `approval: "auto"` peer on a conversation share.
	 * - `"collaborator"`: explicit `role: "collaborator"` grant (scoped board mutations, forced untrusted/tainted).
	 * - `"viewer"`: read-only standalone board share (`target.kind === "board"`, `role: "viewer"`).
	 * - `"none"`: `"viewer"` / `"chat"` conversation guest, or non-board surface share.
	 */
	boardAccessOf(grantId: string): "owner" | "collaborator" | "viewer" | "none" {
		const g = this.grants.get(grantId);
		if (!g) return "none";
		if (g.target) {
			if (g.target.kind !== "board") return "none";
			return g.role === "collaborator" ? "collaborator" : "viewer";
		}
		if (this.isOwnerPeerGrant(g.id)) return "owner";
		if (shareRoleCanBoard(g.role)) return "collaborator";
		return "none";
	}

	/**
	 * Whether every active chat-capable (`"chat"` or `"collaborator"`) grant in `(agent, session)` belongs to a
	 * locally paired `trust: "owner"`, `approval: "auto"` peer (zero untrusted humans in chat; governs unsandboxed reverse A2A).
	 */
	isOwnerPeerRoom(agent: string, session: string): boolean {
		let chatGrants = 0;
		for (const g of this.grants.values()) {
			if (g.target || g.agent !== agent || g.session !== session || !shareRoleCanChat(g.role)) continue;
			chatGrants++;
			if (!this.isOwnerPeerGrant(g.id)) return false;
		}
		return chatGrants > 0;
	}

	/** Stage temp files produced by a host agent inside a shared room so participants can read/pull them. */
	stageRoomArtifacts(
		agent: string,
		session: string,
		files: Array<{ tmpPath: string; name: string; bytes: number; sha256: string; head?: Buffer; mediaType?: string }>,
		meta: { fromAgent?: string; fromPeer?: string } = {},
	): ConversationArtifactMeta[] {
		const out: ConversationArtifactMeta[] = [];
		for (const f of files) {
			const rec = this.artifacts.stageFromTempFile(f.tmpPath, {
				name: f.name,
				bytes: f.bytes,
				sha256: f.sha256,
				head: f.head,
				mediaType: f.mediaType,
				scope: { kind: "conversation", agent, session, fromAgent: meta.fromAgent, fromPeer: meta.fromPeer },
			});
			out.push({
				id: rec.id,
				name: rec.name,
				mediaType: rec.mediaType,
				bytes: rec.bytes,
				sha256: rec.sha256,
				...(meta.fromAgent ? { fromAgent: meta.fromAgent } : {}),
				...(meta.fromPeer ? { fromPeer: meta.fromPeer } : {}),
			});
		}
		return out;
	}

	/** Promote file artifacts produced by a host-side A2A task into `(agent, session)` so room participants can download them. */
	promoteA2ATaskArtifactsToRoom(
		agent: string,
		session: string,
		task: A2ATask,
		meta: { fromAgent?: string; fromPeer?: string } = {},
	): ConversationArtifactMeta[] {
		const extracted = extractA2AFileParts(task);
		const out: ConversationArtifactMeta[] = [];
		for (const part of extracted) {
			const rec = this.artifacts.get(part.artifactId);
			if (!rec) continue;
			this.artifacts.attachToConversation(rec.id, agent, session);
			out.push({
				id: rec.id,
				name: rec.name,
				mediaType: rec.mediaType,
				bytes: rec.bytes,
				sha256: rec.sha256,
				taskId: task.id,
				...(meta.fromAgent ? { fromAgent: meta.fromAgent } : {}),
				...(meta.fromPeer ? { fromPeer: meta.fromPeer } : {}),
			});
		}
		return out;
	}

	/** Return up to `limit` most recent public artifact descriptors posted in `(agent, session)`. */
	recentRoomArtifacts(agent: string, session: string, limit = 10): ConversationArtifactMeta[] {
		if (!this.provider) return [];
		const tasks = this.provider.listTasks(agent, session, 40);
		const out: ConversationArtifactMeta[] = [];
		const seen = new Set<string>();
		for (const t of tasks) {
			if (!Array.isArray(t.meta?.artifacts)) continue;
			for (const art of [...t.meta.artifacts].reverse()) {
				if (out.length >= limit) return out.reverse();
				if (!art?.id || seen.has(art.id) || !this.artifacts.get(art.id)) continue;
				seen.add(art.id);
				out.push(publicArtifactMeta(art));
			}
		}
		return out.reverse();
	}

	/** Whether `(agent, session)` has any active viewer or chat grants (used to allow host `give_files` in shared rooms). */
	hasActiveGrants(agent: string, session: string): boolean {
		for (const g of this.grants.values()) {
			if (g.agent === agent && g.session === session) return true;
		}
		return false;
	}

	private rejectPendingGuestA2ATasks(grantId: string, err: PeerError): void {
		for (const [key, pending] of [...this.pendingGuestA2ATasks]) {
			if (pending.grantId !== grantId) continue;
			this.pendingGuestA2ATasks.delete(key);
			if (!pending.settled) {
				pending.settled = true;
				pending.reject(err);
			}
		}
	}

	private handleGuestA2ANotification(grantId: string, method: string, params: unknown): void {
		const p = params && typeof params === "object" ? (params as Record<string, unknown>) : undefined;
		if (!p) return;
		const taskId = typeof p.taskId === "string" ? p.taskId : "";
		if (!taskId) return;
		const key = `${grantId}:${taskId}`;
		const pending = this.pendingGuestA2ATasks.get(key);
		if (!pending || pending.settled) return;

		if (method === "a2a.artifact") {
			const ev = p as unknown as A2ATaskArtifactUpdateEvent;
			if (ev.artifact && Array.isArray(ev.artifact.parts)) {
				if (ev.lastChunk === true || !ev.append) {
					const others = (pending.task.artifacts ?? []).filter((a) => a.artifactId !== ev.artifact.artifactId);
					pending.task.artifacts = [...others, ev.artifact];
				}
			}
			return;
		}
		if (method === "a2a.status") {
			const ev = p as unknown as A2ATaskStatusUpdateEvent;
			if (ev.status && typeof ev.status.state === "string") {
				pending.task.status = ev.status;
				if (ev.final === true || isTerminalA2AState(ev.status.state)) {
					pending.settled = true;
					this.pendingGuestA2ATasks.delete(key);
					pending.resolve(pending.task);
				}
			}
		}
	}

	private recoverPendingGuestA2ATasks(grantId: string, channel: PeerChannel): void {
		for (const [key, pending] of [...this.pendingGuestA2ATasks]) {
			if (pending.grantId !== grantId || pending.settled) continue;
			void channel.call<A2ATask>("a2a.get", { id: pending.taskId }).then(
				(task) => {
					if (pending.settled || !task?.status?.state) return;
					pending.task = task;
					if (isTerminalA2AState(task.status.state)) {
						pending.settled = true;
						this.pendingGuestA2ATasks.delete(key);
						pending.resolve(task);
					}
				},
				() => {},
			);
		}
	}

	private async fetchGuestA2ACard(
		grantId: string,
		agentId: string,
		channel: PeerChannel,
		signal?: AbortSignal,
	): Promise<A2AAgentCard | undefined> {
		const cached = this.guestA2ACards.get(grantId);
		if (cached && this.now() - cached.refreshedAt < 30_000) {
			return cached.unsupported ? undefined : cached.cards.find((c) => c.name === agentId);
		}
		try {
			const res = await channel.call<A2ACardResponse>("a2a.card", {}, signal);
			const cards = Array.isArray(res?.cards) ? res.cards : [];
			this.guestA2ACards.set(grantId, { cards, refreshedAt: this.now() });
			return cards.find((c) => c.name === agentId);
		} catch (err) {
			if (err instanceof PeerError && (err.code === "forbidden" || err.code === "bad_request")) {
				this.guestA2ACards.set(grantId, { cards: [], unsupported: true, refreshedAt: this.now() });
			}
			return undefined;
		}
	}

	private remoteBoardRunOf(grant: ShareGrantRecord, rawRunKey: unknown): number {
		const runKey = typeof rawRunKey === "string" ? rawRunKey.trim() : "";
		if (!runKey || !ROOM_BOARD_RUN_KEY_RE.test(runKey)) {
			throw new PeerError("bad_request", "invalid room board runKey");
		}
		const mapKey = `${grant.id}:${runKey}`;
		const existing = this.remoteBoardRuns.get(mapKey);
		if (existing !== undefined) return existing;
		const runNum = this.nextRemoteBoardRunId--;
		this.remoteBoardRuns.set(mapKey, runNum);
		this.remoteBoardRunMeta.set(runNum, { grantId: grant.id, agent: grant.agent, session: grant.session, runKey });
		return runNum;
	}

	private clearRemoteBoardDisconnectTimer(grantId: string): void {
		const cancel = this.remoteBoardDisconnectTimers.get(grantId);
		if (cancel) {
			cancel();
			this.remoteBoardDisconnectTimers.delete(grantId);
		}
	}

	private releaseRemoteBoardRun(grantId: string, rawRunKey: unknown): number {
		const runKey = typeof rawRunKey === "string" ? rawRunKey.trim() : "";
		if (!runKey || !ROOM_BOARD_RUN_KEY_RE.test(runKey)) return 0;
		const mapKey = `${grantId}:${runKey}`;
		const runNum = this.remoteBoardRuns.get(mapKey);
		if (runNum === undefined) return 0;
		this.remoteBoardRuns.delete(mapKey);
		this.remoteBoardRunMeta.delete(runNum);
		const boards = this.provider?.boards;
		if (!boards) return 0;
		let released = 0;
		for (const item of boards.heldBy(runNum)) {
			try {
				boards.reopen(item.id);
				released++;
			} catch {}
		}
		return released;
	}

	private releaseRemoteBoardGrant(grantId: string): number {
		this.clearRemoteBoardDisconnectTimer(grantId);
		const boards = this.provider?.boards;
		let released = 0;
		for (const [runNum, meta] of [...this.remoteBoardRunMeta]) {
			if (meta.grantId !== grantId) continue;
			this.remoteBoardRunMeta.delete(runNum);
			this.remoteBoardRuns.delete(`${grantId}:${meta.runKey}`);
			if (!boards) continue;
			for (const item of boards.heldBy(runNum)) {
				try {
					boards.reopen(item.id);
					released++;
				} catch {}
			}
		}
		return released;
	}

	private releaseRemoteBoardRoom(agent: string, session: string): number {
		const boards = this.provider?.boards;
		let released = 0;
		for (const [runNum, meta] of [...this.remoteBoardRunMeta]) {
			if (meta.agent !== agent || meta.session !== session) continue;
			this.clearRemoteBoardDisconnectTimer(meta.grantId);
			this.remoteBoardRunMeta.delete(runNum);
			this.remoteBoardRuns.delete(`${meta.grantId}:${meta.runKey}`);
			if (!boards) continue;
			for (const item of boards.heldBy(runNum)) {
				try {
					boards.reopen(item.id);
					released++;
				} catch {}
			}
		}
		return released;
	}

	private hasRemoteBoardLeasesForGrant(grantId: string): boolean {
		const boards = this.provider?.boards;
		if (!boards) return false;
		for (const [runNum, meta] of this.remoteBoardRunMeta) {
			if (meta.grantId !== grantId) continue;
			if (boards.heldBy(runNum).length > 0) return true;
		}
		return false;
	}

	/** Notify all live guests in `(agent, session)` and the host UI that the room's roster, roles, boards, or trust changed. */
	notifyAgentsChanged(agent: string, session: string): void {
		const agents = session ? this.roomAgents(agent, session) : [];
		const ownerRoom = session ? this.isOwnerPeerRoom(agent, session) : false;
		const exposedBoards = session ? this.exposedBoardsOf(agent, session) : [];
		const boards = session ? this.listRoomBoardBriefs(agent, session) : [];
		for (const g of this.grants.values()) {
			if (g.agent !== agent || g.session !== session) continue;
			const access = this.boardAccessOf(g.id);
			if (access !== "owner" && access !== "collaborator") {
				this.releaseRemoteBoardGrant(g.id);
			}
			const set = this.liveByGrant.get(g.id);
			if (!set) continue;
			if (g.target) {
				const targetBoards = g.target.kind === "board" ? this.listTargetBoardBriefs(agent, session, g.target) : undefined;
				for (const conn of set) {
					if (!conn.channel.isClosed) {
						conn.channel.notify("share.meta", {
							role: g.role,
							target: g.target,
							...(targetBoards ? { boards: targetBoards } : {}),
						});
					}
				}
				continue;
			}
			const ownerPeer = this.isOwnerPeerGrant(g.id);
			for (const conn of set) {
				if (!conn.channel.isClosed) {
					conn.channel.notify("share.meta", {
						agents,
						role: g.role,
						ownerRoom,
						ownerPeer,
						exposedBoards,
						boards: access !== "none" ? boards : null,
					});
				}
			}
		}
		this.emitChanged(agent, session);
	}

	/**
	 * Reverse RPC (`a2a.send` with `room-chat/v1` when supported, falling back to legacy `guest.ask`):
	 * ask a guest-brought agent over its owner's live PeerChannel.
	 */
	async askGuestBroughtAgent(opts: {
		agent: string;
		session: string;
		grantId: string;
		remoteAgent: string;
		text: string;
		from: string;
		roomContext?: string;
		roomInstruction?: string;
		mediaRefs?: string[];
		ambient?: boolean;
		async?: boolean;
		signal?: AbortSignal;
	}): Promise<{ answer: string; silent?: boolean; agent: string; hostName: string; agentMeta?: ShareAgentMeta; a2aTask?: A2ATask; artifacts?: ConversationArtifactMeta[] }> {
		const grant = this.grants.get(opts.grantId);
		if (!grant || grant.agent !== opts.agent || grant.session !== opts.session || !shareRoleCanChat(grant.role)) {
			throw new PeerError("forbidden", "guest agent is no longer in this shared chat");
		}
		const brought = grant.broughtAgents?.find((a) => a.id === opts.remoteAgent);
		if (!brought) {
			throw new PeerError("forbidden", `agent "${opts.remoteAgent}" has not joined this shared chat`);
		}
		const liveChannelOf = () => {
			const set = this.liveByGrant.get(grant.id);
			return set ? [...set].find((c) => !c.channel.isClosed) : undefined;
		};
		const liveConn = liveChannelOf();
		if (!liveConn) {
			throw new PeerError("offline", `${opts.remoteAgent} (${grant.device}) is offline right now`);
		}
		const cleanMediaRefs: string[] = [];
		for (const ref of opts.mediaRefs ?? []) {
			if (cleanMediaRefs.length >= 3) break;
			if (!ROOM_IMAGE_REF_RE.test(ref) || ref.startsWith("ws:")) continue;
			if (cleanMediaRefs.includes(ref)) continue;
			liveConn.allowedMedia.add(ref);
			cleanMediaRefs.push(ref);
		}
		const ownerPeerFiles = this.isOwnerPeerRoom(opts.agent, opts.session) && this.isOwnerPeerFilesAllowed(grant.id);
		const artifactRefs = ownerPeerFiles ? this.recentRoomArtifacts(opts.agent, opts.session, 10) : [];
		if (!opts.ambient) {
			this.setRoomAgentWorking(opts.agent, opts.session, {
				agentId: opts.remoteAgent,
				ownerName: grant.device,
				grantId: grant.id,
				active: true,
			});
		}
		const defaultMeta: ShareAgentMeta = {
			id: brought.id,
			...(brought.color ? { color: brought.color } : {}),
			...(brought.initials ? { initials: brought.initials } : {}),
			...(brought.description ? { description: brought.description } : {}),
		};
		try {
			const card = await this.fetchGuestA2ACard(grant.id, opts.remoteAgent, liveConn.channel, opts.signal);
			if (card && cardSupportsRoomChat(card)) {
				const useAsync = Boolean(opts.async && !opts.ambient);
				try {
					const sendRes = await liveConn.channel.call<A2ASendResponse>(
						"a2a.send",
						{
							agent: opts.remoteAgent,
							message: {
								messageId: crypto.randomUUID(),
								role: "ROLE_USER",
								contextId: `room:${opts.agent}:${opts.session}`,
								parts: [{ text: opts.text }],
							},
							...(useAsync ? { configuration: { returnImmediately: true } } : {}),
							metadata: {
								[PINE_A2A_ROOM_CHAT_EXTENSION_URI]: {
									guestName: opts.from,
									...(opts.roomContext ? { roomContext: opts.roomContext } : {}),
									...(opts.roomInstruction ? { roomInstruction: opts.roomInstruction } : {}),
									...(cleanMediaRefs.length ? { mediaRefs: cleanMediaRefs } : {}),
									...(artifactRefs.length ? { artifactRefs } : {}),
									...(opts.ambient ? { ambient: true } : {}),
								},
							},
						},
						opts.signal,
					);
					let finalTask = sendRes.task;
					if (useAsync && finalTask && !isTerminalA2AState(finalTask.status.state)) {
						const key = `${grant.id}:${finalTask.id}`;
						finalTask = await new Promise<A2ATask>((resolve, reject) => {
							const pending: PendingGuestA2ATask = {
								grantId: grant.id,
								taskId: finalTask.id,
								task: finalTask,
								resolve,
								reject,
								settled: false,
							};
							this.pendingGuestA2ATasks.set(key, pending);
							const onAbort = () => {
								if (pending.settled) return;
								pending.settled = true;
								this.pendingGuestA2ATasks.delete(key);
								const ch = liveChannelOf()?.channel;
								if (ch && !ch.isClosed) {
									void ch.call("a2a.cancel", { id: pending.taskId }).catch(() => {});
								}
								reject(new PeerError("denied", "request aborted"));
							};
							if (opts.signal) {
								if (opts.signal.aborted) onAbort();
								else opts.signal.addEventListener("abort", onAbort, { once: true });
							}
							const cleanup = () => {
								opts.signal?.removeEventListener("abort", onAbort);
							};
							const origResolve = pending.resolve;
							const origReject = pending.reject;
							pending.resolve = (t) => {
								cleanup();
								origResolve(t);
							};
							pending.reject = (e) => {
								cleanup();
								origReject(e);
							};
						});
					}
					if (finalTask.status.state !== "TASK_STATE_COMPLETED") {
						const detail = extractA2ATaskText(finalTask) || `a2a task ended with status ${finalTask.status.state}`;
						throw new PeerError(finalTask.status.state === "TASK_STATE_CANCELED" ? "denied" : "internal", detail);
					}
					const extracted = extractA2ATaskText(finalTask);
					const isSilent = silent(extracted) || (Boolean(opts.ambient) && !extracted.trim());
					const rawAnswer = isSilent ? "" : extracted || "(empty answer)";
					const answer = rawAnswer && this.provider?.redact ? this.provider.redact(rawAnswer) : rawAnswer;
					let pulledArtifacts: ConversationArtifactMeta[] | undefined;
					// Only pull file artifacts from verified owner-peer grants with `peer.files === true` in an owner-peer room.
					const canPullFiles = this.isOwnerPeerRoom(opts.agent, opts.session) && this.isOwnerPeerFilesAllowed(grant.id);
					if (canPullFiles) {
						const fileParts = extractA2AFileParts(finalTask);
						if (fileParts.length > 0) {
							const check = requiresLargeArtifactApproval(fileParts);
							if (check.exceedsHardCap) {
								throw new PeerError("bad_request", "remote agent artifacts exceed maximum transfer limit");
							}
							let allowPull = true;
							if (check.needsApproval) {
								allowPull = this.provider?.approveLargeArtifact
									? await this.provider.approveLargeArtifact({
											agent: opts.agent,
											session: opts.session,
											peerName: grant.device,
											remoteAgent: opts.remoteAgent,
											files: fileParts.map((f) => ({ name: f.name, bytes: f.bytes })),
											totalBytes: check.totalBytes,
											signal: opts.signal,
										})
									: false;
							}
							if (allowPull) {
								const pullChannel = liveChannelOf()?.channel ?? liveConn.channel;
								const pulled: ConversationArtifactMeta[] = [];
								for (const fp of fileParts) {
									const staged = await pullArtifactFromChannel(this.artifacts, pullChannel, fp, {
										scope: {
											kind: "conversation",
											agent: opts.agent,
											session: opts.session,
											fromAgent: opts.remoteAgent,
											fromPeer: grant.device,
										},
										signal: opts.signal,
									});
									pulled.push({
										id: staged.id,
										name: staged.name,
										mediaType: staged.mediaType,
										bytes: staged.bytes,
										sha256: staged.sha256,
										fromAgent: opts.remoteAgent,
										fromPeer: grant.device,
										taskId: finalTask.id,
									});
								}
								if (pulled.length > 0) pulledArtifacts = pulled;
							}
						}
					}
					return {
						answer,
						...(isSilent ? { silent: true } : {}),
						agent: opts.remoteAgent,
						hostName: grant.device,
						agentMeta: defaultMeta,
						a2aTask: finalTask,
						...(pulledArtifacts?.length ? { artifacts: pulledArtifacts } : {}),
					};
				} catch (err) {
					const canFallback =
						err instanceof PeerError &&
						(err.code === "forbidden" || err.code === "bad_request") &&
						/not allowed on a guest room channel|does not expose A2A/i.test(err.message);
					if (!canFallback) throw err;
					this.guestA2ACards.delete(grant.id);
				}
			}

			const res = await liveConn.channel.call<{ answer: string; silent?: boolean; agent?: string; agentMeta?: ShareAgentMeta }>(
				"guest.ask",
				{
					agent: opts.remoteAgent,
					text: opts.text,
					from: opts.from,
					...(opts.roomContext ? { context: opts.roomContext } : {}),
					...(opts.roomInstruction ? { instruction: opts.roomInstruction } : {}),
					...(cleanMediaRefs.length ? { mediaRefs: cleanMediaRefs } : {}),
					...(opts.ambient ? { ambient: true } : {}),
				},
				opts.signal,
			);
			const isSilent = Boolean(res?.silent) || silent(res?.answer);
			const rawAnswer = isSilent ? "" : typeof res?.answer === "string" ? res.answer : "(empty answer)";
			const answer = rawAnswer && this.provider?.redact ? this.provider.redact(rawAnswer) : rawAnswer;
			return {
				answer,
				...(isSilent ? { silent: true } : {}),
				agent: opts.remoteAgent,
				hostName: grant.device,
				agentMeta: res?.agentMeta ?? defaultMeta,
			};
		} finally {
			this.setRoomAgentWorking(opts.agent, opts.session, {
				agentId: opts.remoteAgent,
				ownerName: grant.device,
				grantId: grant.id,
				active: false,
			});
		}
	}

	/** List active shares grouped by `(agent, session)`. */
	list(filter?: { agent?: string; session?: string }): ConversationShareSummary[] {
		if (this.pruneExpiredInvites()) this.save();
		const byConv = new Map<string, ConversationShareSummary>();
		const get = (agent: string, session: string): ConversationShareSummary => {
			const key = `${agent}\0${session}`;
			let entry = byConv.get(key);
			if (!entry) {
				entry = { agent, session, invites: [], grants: [], onlineCount: 0 };
				byConv.set(key, entry);
			}
			return entry;
		};
		for (const inv of this.invites.values()) {
			if (filter?.agent && inv.agent !== filter.agent) continue;
			if (filter?.session !== undefined && inv.session !== filter.session) continue;
			get(inv.agent, inv.session).invites.push({
				id: inv.id,
				agent: inv.agent,
				session: inv.session,
				role: inv.role,
				...(inv.target ? { target: inv.target } : {}),
				createdAt: inv.createdAt,
				expiresAt: inv.expiresAt,
				...(inv.uses ? { uses: inv.uses } : {}),
			});
		}
		for (const g of this.grants.values()) {
			if (filter?.agent && g.agent !== filter.agent) continue;
			if (filter?.session !== undefined && g.session !== filter.session) continue;
			const online = this.isGrantOnline(g.id);
			const conv = get(g.agent, g.session);
			if (online) conv.onlineCount++;
			conv.grants.push({
				id: g.id,
				agent: g.agent,
				session: g.session,
				role: g.role,
				...(g.target ? { target: g.target } : {}),
				guestId: g.guestId,
				device: g.device,
				createdAt: g.createdAt,
				lastSeenAt: g.lastSeenAt,
				online,
				...(this.isPairedOwnerPeerGrant(g.id) ? { ownerPeer: true } : {}),
				...(g.broughtAgents?.length ? { broughtAgents: g.broughtAgents } : {}),
			});
		}
		for (const c of byConv.values()) {
			c.invites.sort((a, b) => b.createdAt - a.createdAt);
			c.grants.sort((a, b) => (a.online === b.online ? b.lastSeenAt - a.lastSeenAt : a.online ? -1 : 1));
			if (c.session) {
				c.roomAgents = this.roomAgents(c.agent, c.session);
				const exposedBoards = this.exposedBoardsOf(c.agent, c.session);
				if (exposedBoards.length) c.exposedBoards = exposedBoards;
			}
			const available = this.availableAgentBoards(c.agent);
			if (available.length) c.availableAgentBoards = available;
		}
		return [...byConv.values()];
	}

	/** Owner-only: create a live-reference share invite link for a conversation or standalone surface (`canvas`, `design`, `board`). */
	createInvite(
		agent: string,
		session: string,
		opts: { service: string; peerId: string; role?: ShareRole; create?: boolean; target?: ShareTarget; permanent?: boolean },
	): CreatedShareInvite {
		if (!this.provider) throw new PeerError("internal", "share provider is not configured");
		if (!this.provider.hasAgent(agent)) throw new PeerError("bad_request", `unknown agent "${agent}"`);

		let target: ShareTarget | undefined;
		if (opts.target !== undefined) {
			target = sanitizeShareTarget(opts.target);
			if (!target) throw new PeerError("bad_request", "invalid share target");
		}

		const role: ShareRole = opts.role !== undefined ? opts.role : defaultRoleForTarget(target);
		if (!isShareRole(role) || !isRoleValidForTarget(role, target)) {
			throw new PeerError(
				"bad_request",
				`role "${String(role)}" is not allowed for ${target ? target.kind : "conversation"} share (allowed: ${allowedRolesForTarget(target).join(", ")})`,
			);
		}

		const effectiveSession = isAgentScopedTarget(target) ? "" : session;
		if (!isAgentScopedTarget(target)) {
			const info = this.provider.conversationInfo(agent, effectiveSession);
			const ineligible = shareIneligibilityReason(effectiveSession, info);
			if (ineligible) throw new PeerError("bad_request", ineligible);
			if (!info) {
				const tasks = this.provider.listTasks(agent, effectiveSession, 1);
				if (!tasks.length) {
					if (!target && opts.create && this.provider.ensureConversation) {
						this.provider.ensureConversation(agent, effectiveSession);
					} else {
						throw new PeerError("bad_request", `conversation "${effectiveSession}" does not exist`);
					}
				}
			}
		}

		// Verify standalone target actually exists before minting a link.
		if (target) {
			if (target.kind === "canvas") {
				if (!this.provider.canvasGet?.(agent, effectiveSession, target.canvasId)) {
					throw new PeerError("bad_request", `canvas "${target.canvasId}" does not exist`);
				}
			} else if (target.kind === "design") {
				if (!this.provider.designSnapshot?.(agent, effectiveSession, { workspace: target.workspace, scope: target.scope })) {
					throw new PeerError("bad_request", `design workspace "${target.workspace}" does not exist`);
				}
			} else if (target.kind === "board") {
				const found = this.provider.boards?.find(
					target.scope,
					agent,
					target.scope === "local" ? effectiveSession : "",
					target.board,
				);
				if (!found) {
					throw new PeerError("bad_request", `board "${target.board || "default"}" does not exist`);
				}
			}
		}

		this.pruneExpiredInvites();
		const activeForScope = [...this.invites.values()].filter((i) => i.agent === agent && i.session === effectiveSession).length;
		if (activeForScope >= MAX_INVITES_PER_CONV) {
			throw new PeerError("bad_request", `at most ${MAX_INVITES_PER_CONV} pending share links per conversation`);
		}

		const hadChatShare =
			!target &&
			shareRoleCanChat(role) &&
			([...this.invites.values()].some((i) => !i.target && i.agent === agent && i.session === effectiveSession && shareRoleCanChat(i.role)) ||
				[...this.grants.values()].some((g) => !g.target && g.agent === agent && g.session === effectiveSession && shareRoleCanChat(g.role)));
		const id = crypto.randomBytes(12).toString("base64url");
		const secret = crypto.randomBytes(16).toString("base64url");
		const createdAt = this.now();
		// Standalone surfaces default to permanent revocable links (`expiresAt: 0`) unless explicitly requested with `permanent: false`.
		const isPermanent = Boolean(target && opts.permanent !== false);
		const expiresAt = isPermanent ? 0 : createdAt + SHARE_INVITE_TTL_MS;
		const rec: ShareInviteRecord = {
			id,
			agent,
			session: effectiveSession,
			role,
			...(target ? { target } : {}),
			secretHash: hashShareSecret(secret),
			createdAt,
			expiresAt,
		};
		this.invites.set(id, rec);
		this.save();
		if (!target) {
			try {
				this.provider?.onInviteCreated?.(rec, { firstChat: shareRoleCanChat(role) && !hadChatShare });
			} catch {}
		}
		this.emitChanged(agent, effectiveSession);

		const service = normalizeMeetService(opts.service);
		return {
			id,
			agent,
			session: effectiveSession,
			role,
			...(target ? { target } : {}),
			link: `${service}/#share=${opts.peerId}.${secret}`,
			createdAt,
			expiresAt,
		};
	}

	/** Owner-only: cancel a pending invite link before it is opened. */
	revokeInvite(id: string): boolean {
		const inv = this.invites.get(id);
		if (!inv) return false;
		this.invites.delete(id);
		this.save();
		this.emitChanged(inv.agent, inv.session);
		return true;
	}

	/** Whether an active share grant exists for `id`. */
	hasGrant(id: string): boolean {
		return this.grants.has(id);
	}

	/** Owner-only: promote or demote an active guest grant live. */
	updateGrantRole(id: string, role: ShareRole): ShareGrantSummary {
		const g = this.grants.get(id);
		if (!g) throw new PeerError("bad_request", `unknown share grant "${id}"`);
		if (!isShareRole(role) || !isRoleValidForTarget(role, g.target)) {
			throw new PeerError(
				"bad_request",
				`role must be one of: ${allowedRolesForTarget(g.target).join(", ")}`,
			);
		}
		if (this.isPairedOwnerPeerGrant(g.id)) {
			throw new PeerError("bad_request", "paired owner peers are managed in Settings > Peers");
		}
		const prevRole = g.role;
		if (prevRole === role) {
			return {
				id: g.id,
				agent: g.agent,
				session: g.session,
				role: g.role,
				...(g.target ? { target: g.target } : {}),
				guestId: g.guestId,
				device: g.device,
				createdAt: g.createdAt,
				lastSeenAt: g.lastSeenAt,
				online: this.isGrantOnline(g.id),
				...(g.broughtAgents?.length ? { broughtAgents: g.broughtAgents } : {}),
			};
		}
		const wasChat = shareRoleCanChat(prevRole);
		const nowChat = shareRoleCanChat(role);
		g.role = role;
		if (!nowChat && g.broughtAgents?.length) {
			for (const ba of g.broughtAgents) {
				this.setRoomAgentWorking(g.agent, g.session, { agentId: ba.id, ownerName: g.device, grantId: g.id, active: false });
			}
			g.broughtAgents = undefined;
		}
		this.save();
		// Immediately release board leases and in-flight uploads when demoting out of collaborator/owner write access.
		const nextBoardAccess = this.boardAccessOf(g.id);
		if (nextBoardAccess !== "owner" && nextBoardAccess !== "collaborator") {
			this.releaseRemoteBoardGrant(g.id);
			this.artifactUploads.abortGrant(g.id);
		}
		// Demoting to viewer stops active chat/A2A work while keeping the WebRTC channel open in read-only mode.
		if (wasChat && !nowChat) {
			this.rejectPendingGuestA2ATasks(g.id, new PeerError("forbidden", "share grant downgraded to viewer"));
			try {
				this.provider?.a2a?.cancelGrant(g.id);
			} catch {}
			const rk = this.roomKey(g.agent, g.session);
			this.typingByRoom.get(rk)?.delete(g.id);
		}
		this.notifyAgentsChanged(g.agent, g.session);
		return {
			id: g.id,
			agent: g.agent,
			session: g.session,
			role: g.role,
			...(g.target ? { target: g.target } : {}),
			guestId: g.guestId,
			device: g.device,
			createdAt: g.createdAt,
			lastSeenAt: g.lastSeenAt,
			online: this.isGrantOnline(g.id),
			...(g.broughtAgents?.length ? { broughtAgents: g.broughtAgents } : {}),
		};
	}

	/** Owner-only: revoke a paired guest immediately and drop any live channel. */
	revokeGrant(id: string): boolean {
		const g = this.grants.get(id);
		if (!g) return false;
		if (g.inviteSecretHash) {
			for (const inv of this.invites.values()) {
				if (timingSafeTextEqual(inv.secretHash, g.inviteSecretHash)) {
					const list = inv.revokedKeys ?? [];
					if (!list.some((k) => timingSafeTextEqual(k, g.publicKey))) {
						list.push(g.publicKey);
						if (list.length > MAX_GRANTS_GLOBAL) list.shift();
						inv.revokedKeys = list;
					}
				}
			}
		}
		this.grants.delete(id);
		this.guestA2ACards.delete(id);
		this.save();
		this.rejectPendingGuestA2ATasks(id, new PeerError("forbidden", "share grant revoked"));
		this.releaseRemoteBoardGrant(id);
		this.artifactUploads.abortGrant(id);
		this.artifacts.revokeGrant(id);
		try {
			this.provider?.a2a?.cancelGrant(id);
		} catch {}
		this.closeGrantConnections(id);
		try {
			this.provider?.onGrantRevoked?.(id);
		} catch {}
		this.notifyAgentsChanged(g.agent, g.session);
		return true;
	}

	/** Owner-only: revoke every invite and guest grant for a conversation. */
	stopConversation(agent: string, session: string): { revokedGrants: number; revokedInvites: number } {
		let revokedInvites = 0;
		let revokedGrants = 0;
		for (const [id, inv] of [...this.invites]) {
			if (inv.agent === agent && inv.session === session) {
				this.invites.delete(id);
				revokedInvites++;
			}
		}
		const grantIds: string[] = [];
		for (const [id, g] of [...this.grants]) {
			if (g.agent === agent && g.session === session) {
				this.grants.delete(id);
				this.guestA2ACards.delete(id);
				grantIds.push(id);
				revokedGrants++;
			}
		}
		const removedRoom = this.roomSettings.delete(this.roomKey(agent, session));
		if (revokedInvites || revokedGrants || removedRoom) {
			this.save();
			for (const gid of grantIds) {
				this.rejectPendingGuestA2ATasks(gid, new PeerError("forbidden", "shared conversation stopped"));
				this.releaseRemoteBoardGrant(gid);
				this.artifactUploads.abortGrant(gid);
				this.artifacts.revokeGrant(gid);
				try {
					this.provider?.a2a?.cancelGrant(gid);
				} catch {}
				this.closeGrantConnections(gid);
				try {
					this.provider?.onGrantRevoked?.(gid);
				} catch {}
			}
			this.emitChanged(agent, session);
		}
		return { revokedGrants, revokedInvites };
	}

	/** Lifecycle: migrate shares when a conversation is renamed (or display name updated). */
	renameSession(agent: string, from: string, to: string): void {
		let changed = false;
		if (from !== to) {
			for (const inv of this.invites.values()) {
				if (inv.agent === agent && inv.session === from) {
					inv.session = to;
					changed = true;
				}
			}
		}
		const affectedGrants: string[] = [];
		for (const g of this.grants.values()) {
			if (g.agent === agent && g.session === from) {
				if (from !== to) {
					g.session = to;
					changed = true;
				}
				affectedGrants.push(g.id);
			}
		}
		if (!changed && !affectedGrants.length) return;
		if (changed) this.save();
		const info = this.provider?.conversationInfo(agent, to);
		const title = info?.name || to;
		for (const gid of affectedGrants) {
			const g = this.grants.get(gid);
			const set = this.liveByGrant.get(gid);
			if (!set) continue;
			for (const conn of set) {
				conn.session = to;
				if (!g?.target) conn.channel.notify("share.meta", { session: to, title });
			}
		}
		if (changed) {
			this.emitChanged(agent, from);
			this.emitChanged(agent, to);
		}
	}

	/** Lifecycle: drop shares when a conversation is removed. */
	removeSession(agent: string, session: string): void {
		this.stopConversation(agent, session);
	}

	/** Lifecycle (Rule 16): moving a conversation across agents always revokes shares. */
	moveSession(agent: string, session: string): void {
		this.stopConversation(agent, session);
	}

	/** Lifecycle (Rule 1): erase all shares owned by a deleted agent. */
	eraseAgent(agent: string): void {
		const sessions = new Set<string>();
		for (const inv of this.invites.values()) if (inv.agent === agent) sessions.add(inv.session);
		for (const g of this.grants.values()) if (g.agent === agent) sessions.add(g.session);
		for (const session of sessions) this.stopConversation(agent, session);
	}

	/** Lifecycle (Rule 1): migrate shares when an agent is renamed. */
	renameAgent(from: string, to: string): void {
		if (from === to) return;
		let changed = false;
		const sessions = new Set<string>();
		for (const inv of this.invites.values()) {
			if (inv.agent === from) {
				inv.agent = to;
				sessions.add(inv.session);
				changed = true;
			}
		}
		const affectedGrants: string[] = [];
		for (const g of this.grants.values()) {
			if (g.agent === from) {
				g.agent = to;
				sessions.add(g.session);
				affectedGrants.push(g.id);
				changed = true;
			}
		}
		if (!changed) return;
		this.save();
		for (const gid of affectedGrants) {
			const set = this.liveByGrant.get(gid);
			if (!set) continue;
			for (const conn of set) {
				conn.agent = to;
				conn.channel.notify("share.meta", { agent: to, session: conn.session });
			}
		}
		for (const session of sessions) {
			this.emitChanged(from, session);
			this.emitChanged(to, session);
		}
	}

	/** Periodic cleanup: drop expired invites and grants pointing to deleted conversations/agents. */
	prune(exists: (agent: string, session: string) => boolean): { expiredInvites: number; orphanGrants: number } {
		const t = this.now();
		let expiredInvites = 0;
		let orphanGrants = 0;
		const alive = (agent: string, session: string, target?: ShareTarget) =>
			isAgentScopedTarget(target) ? Boolean(this.provider?.hasAgent(agent)) : exists(agent, session);
		for (const [id, inv] of [...this.invites]) {
			if (isInviteExpired(inv, t) || !alive(inv.agent, inv.session, inv.target)) {
				this.invites.delete(id);
				expiredInvites++;
			}
		}
		const orphanGrantIds: string[] = [];
		for (const [id, g] of [...this.grants]) {
			if (!alive(g.agent, g.session, g.target)) {
				this.grants.delete(id);
				orphanGrantIds.push(id);
				orphanGrants++;
			}
		}
		if (expiredInvites || orphanGrants) {
			this.save();
			for (const gid of orphanGrantIds) this.closeGrantConnections(gid);
		}
		return { expiredInvites, orphanGrants };
	}

	/**
	 * Step 1 of guest handshake (runs inside `authenticateChannel` before signature verification):
	 * validates the invite secret or existing grant without mutating state so unverified/forged
	 * handshakes cannot burn invites or mint grants.
	 */
	prepareGuestAuth(remote: RemoteHello): PendingGuestAuth {
		if (remote.purpose !== "share") {
			throw new PeerError("forbidden", "not a share handshake");
		}
		const derivedGuestId = peerIdFromPublicKey(remote.publicKey);
		if (derivedGuestId !== remote.peerId) {
			throw new PeerError("forbidden", "guest id does not match public key");
		}

		// Path 1: Join or re-enter via reusable invite secret — reuse an existing unrevoked grant
		// for the same Ed25519 key first (no duplicate grants), otherwise verify the active invite.
		if (remote.shareSecret) {
			if (!SHARE_SECRET_RE.test(remote.shareSecret)) {
				throw new PeerError("denied", "share_invalid");
			}
			const pruned = this.pruneExpiredInvites();
			const wantedHash = hashShareSecret(remote.shareSecret);
			let existingGrant: ShareGrantRecord | undefined;
			for (const g of this.grants.values()) {
				if (
					g.inviteSecretHash &&
					timingSafeTextEqual(g.inviteSecretHash, wantedHash) &&
					timingSafeTextEqual(g.publicKey, remote.publicKey)
				) {
					existingGrant = g;
					break;
				}
			}
			if (existingGrant) {
				if (pruned) this.save();
				return {
					kind: "grant",
					grantId: existingGrant.id,
					publicKey: remote.publicKey,
					device: remote.device ? cleanDeviceName(remote.device) : undefined,
				};
			}
			let matched: ShareInviteRecord | undefined;
			for (const inv of this.invites.values()) {
				if (timingSafeTextEqual(inv.secretHash, wantedHash)) {
					matched = inv;
					break;
				}
			}
			if (matched) {
				if (matched.revokedKeys?.some((k) => timingSafeTextEqual(k, remote.publicKey))) {
					if (pruned) this.save();
					throw new PeerError("denied", "share_invalid");
				}
				if (this.grants.size >= MAX_GRANTS_GLOBAL) {
					throw new PeerError("denied", "share_limit");
				}
				const convGrants = [...this.grants.values()].filter((g) => g.agent === matched.agent && g.session === matched.session).length;
				if (convGrants >= MAX_GRANTS_PER_CONV) {
					throw new PeerError("denied", "share_limit");
				}
				return {
					kind: "invite",
					inviteId: matched.id,
					role: matched.role,
					...(matched.target ? { target: matched.target } : {}),
					agent: matched.agent,
					session: matched.session,
					publicKey: remote.publicKey,
					guestId: derivedGuestId,
					device: cleanDeviceName(remote.device),
				};
			}
			if (pruned) this.save();
			throw new PeerError("denied", "share_invalid");
		}

		// Path 2: Reconnect — verify existing grant + bound Ed25519 key
		if (remote.shareGrantId) {
			const grant = this.grants.get(remote.shareGrantId);
			if (!grant || !timingSafeTextEqual(grant.publicKey, remote.publicKey)) {
				throw new PeerError("forbidden", "share_revoked");
			}
			return {
				kind: "grant",
				grantId: grant.id,
				publicKey: remote.publicKey,
				device: remote.device ? cleanDeviceName(remote.device) : undefined,
			};
		}

		throw new PeerError("denied", "share_invalid");
	}

	/**
	 * Step 2 of guest handshake (runs ONLY after mutual Ed25519 signatures are verified):
	 * mints a persistent per-guest grant from the active reusable invite (leaving the invite active
	 * until revoked or expired), or refreshes `lastSeenAt` on an existing grant.
	 */
	commitGuestAuth(pending: PendingGuestAuth): ShareGrantRecord {
		if (pending.kind === "invite") {
			const inv = this.invites.get(pending.inviteId);
			if (!inv || isInviteExpired(inv, this.now())) {
				if (inv) {
					this.invites.delete(inv.id);
					this.save();
				}
				throw new PeerError("denied", "share_invalid");
			}
			if (inv.revokedKeys?.some((k) => timingSafeTextEqual(k, pending.publicKey))) {
				throw new PeerError("denied", "share_invalid");
			}
			for (const g of this.grants.values()) {
				if (
					g.inviteSecretHash &&
					timingSafeTextEqual(g.inviteSecretHash, inv.secretHash) &&
					timingSafeTextEqual(g.publicKey, pending.publicKey)
				) {
					g.lastSeenAt = this.now();
					if (pending.device) g.device = pending.device;
					this.save();
					return g;
				}
			}
			if (this.grants.size >= MAX_GRANTS_GLOBAL) {
				throw new PeerError("denied", "share_limit");
			}
			const convGrants = [...this.grants.values()].filter((g) => g.agent === inv.agent && g.session === inv.session).length;
			if (convGrants >= MAX_GRANTS_PER_CONV) {
				throw new PeerError("denied", "share_limit");
			}
			inv.uses = (inv.uses ?? 0) + 1;
			const t = this.now();
			const grant: ShareGrantRecord = {
				id: crypto.randomBytes(12).toString("base64url"),
				agent: inv.agent,
				session: inv.session,
				role: inv.role,
				...(inv.target ? { target: inv.target } : {}),
				publicKey: pending.publicKey,
				guestId: pending.guestId,
				device: pending.device,
				createdAt: t,
				lastSeenAt: t,
				inviteSecretHash: inv.secretHash,
			};
			this.grants.set(grant.id, grant);
			this.save();
			if (!grant.target) {
				try {
					this.provider?.onGuestJoined?.(grant);
				} catch {}
			}
			this.notifyAgentsChanged(grant.agent, grant.session);
			return grant;
		}

		const grant = this.grants.get(pending.grantId);
		if (!grant || !timingSafeTextEqual(grant.publicKey, pending.publicKey)) {
			throw new PeerError("forbidden", "share_revoked");
		}
		grant.lastSeenAt = this.now();
		if (pending.device) grant.device = pending.device;
		this.save();
		return grant;
	}

	/**
	 * Attach an isolated guest `PeerChannel` scoped strictly by `grant.role`:
	 * - `"viewer"`: `ping`, `share.info`, `share.snapshot`, `share.media`
	 * - `"chat"`: viewer methods + `share.post`, `share.ask` (room agents only, sandboxed),
	 *   `share.agent_join`, `share.post_agent`, and reverse `guest.ask`
	 */
	attachGuestChannel(grant: ShareGrantRecord, stream: Duplex, reader: FrameReader): PeerChannel {
		const conn: ActiveGuestConnection = {
			channelId: crypto.randomUUID(),
			grantId: grant.id,
			agent: grant.agent,
			session: grant.session,
			role: grant.role,
			channel: undefined as unknown as PeerChannel,
			allowedMedia: new Set<string>(),
			wsMedia: new Map<string, WorkspaceMediaEntry>(),
		};

		const hostNameOf = () => this.hostNameOf();
		const resolveWorkspace = () =>
			this.provider?.probeWorkspaceMedia
				? (a: string, f: string, s?: string) => this.provider!.probeWorkspaceMedia!(a, f, s)
				: this.provider?.workspaceMedia
					? (a: string, f: string, s?: string) => {
							const pic = this.provider!.workspaceMedia!(a, f, s);
							return pic ? { mime: pic.mime, ext: pic.ext } : undefined;
						}
					: undefined;

		const surfaceTitleOf = (current: ShareGrantRecord): string => {
			if (!current.target) {
				const info = this.provider?.conversationInfo(current.agent, current.session);
				return info?.name || current.session;
			}
			if (current.target.kind === "canvas") {
				return this.provider?.canvasGet?.(current.agent, current.session, current.target.canvasId)?.title || current.target.canvasId;
			}
			if (current.target.kind === "design") {
				return (
					this.provider?.designSnapshot?.(current.agent, current.session, {
						workspace: current.target.workspace,
						scope: current.target.scope,
					})?.name || current.target.workspace
				);
			}
			return current.target.board || "Board";
		};

		const handlePresence = (current: ShareGrantRecord, method: string, params: unknown) => {
			const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
			if (method === "share.cursor") {
				if (current.target?.kind === "board") return;
				const rate = this.rateLimiter.consume(`cursor:${current.id}`, 1200);
				if (!rate.ok) return;
				const surface: "canvas" | "design" =
					current.target?.kind === "canvas"
						? "canvas"
						: current.target?.kind === "design"
							? "design"
							: p.surface === "design"
								? "design"
								: "canvas";
				const targetId =
					current.target?.kind === "canvas"
						? current.target.canvasId
						: current.target?.kind === "design"
							? current.target.workspace
							: typeof p.targetId === "string"
								? p.targetId.slice(0, 160)
								: "";
				const guestName = typeof p.name === "string" && p.name.trim() ? cleanDeviceName(p.name) : current.device;
				const reqAgent = !current.target && typeof p.agent === "string" && p.agent.trim() ? p.agent.trim() : undefined;
				const brought = reqAgent ? current.broughtAgents?.find((a) => a.id === reqAgent) : undefined;
				const actorKind = brought ? ("agent" as const) : ("guest" as const);
				const actorId = brought ? `guest-agent:${current.id}:${brought.id}` : `guest:${current.id}`;
				const name = brought ? `${brought.id} (${guestName})` : guestName;
				const color = brought?.color ?? actorColorFor(actorId);
				// Viewers may broadcast ephemeral pointer position only (never presence `data` payloads).
				const data = shareRoleCanInteract(current.role) && "data" in p ? p.data : undefined;
				try {
					this.provider?.canvasUpdateCursor?.(
						current.agent,
						current.session,
						{
							surface,
							targetId,
							actorId,
							name,
							actorKind,
							color,
							x: typeof p.x === "number" ? p.x : undefined,
							y: typeof p.y === "number" ? p.y : undefined,
							visible: typeof p.visible === "boolean" ? p.visible : undefined,
							label: typeof p.label === "string" ? p.label : undefined,
							...(data !== undefined ? { data } : {}),
						},
						brought ? undefined : current.id,
					);
				} catch {}
				return;
			}
			if (current.target || !shareRoleCanChat(current.role)) return;
			const rk = this.roomKey(current.agent, current.session);
			if (method === "share.typing") {
				const active = Boolean(p.active);
				const who = typeof p.name === "string" && p.name.trim() ? cleanDeviceName(p.name) : current.device;
				const ev: SharePresenceEvent = { kind: "typing", who, grantId: current.id, active, ts: this.now() };
				let map = this.typingByRoom.get(rk);
				if (!map) {
					map = new Map();
					this.typingByRoom.set(rk, map);
				}
				if (active) map.set(current.id, ev);
				else map.delete(current.id);
				this.broadcastPresence(current.agent, current.session, ev, current.id);
				return;
			}
			if (method === "share.seen") {
				const taskId = typeof p.taskId === "number" && Number.isFinite(p.taskId) ? Math.floor(p.taskId) : 0;
				if (taskId <= 0) return;
				const who = typeof p.name === "string" && p.name.trim() ? cleanDeviceName(p.name) : current.device;
				let map = this.seenByRoom.get(rk);
				if (!map) {
					map = new Map();
					this.seenByRoom.set(rk, map);
				}
				const prev = map.get(current.id);
				if (prev && prev.taskId >= taskId) return;
				const ev: SharePresenceEvent = { kind: "seen", who, grantId: current.id, taskId, ts: this.now() };
				map.set(current.id, ev);
				this.broadcastPresence(current.agent, current.session, ev);
				return;
			}
			if (method === "share.agent_working") {
				const agentId = typeof p.agent === "string" ? p.agent.trim() : "";
				if (!agentId || !current.broughtAgents?.some((a) => a.id === agentId)) return;
				this.setRoomAgentWorking(current.agent, current.session, {
					agentId,
					ownerName: current.device,
					grantId: current.id,
					active: Boolean(p.active),
				});
			}
		};

		const channel = new PeerChannel(stream, reader, async (method, params, signal) => {
			// Always check live grant table so revocation applies immediately even mid-session.
			const current = this.grants.get(grant.id);
			if (!current) {
				channel.notify("share.revoked", { id: grant.id });
				channel.close();
				throw new PeerError("forbidden", "share_revoked");
			}
			if (method === "ping") {
				return {
					ok: true,
					shareId: current.id,
					role: current.role,
					...(current.target ? { target: current.target } : {}),
					agent: current.agent,
					session: current.session,
					ts: this.now(),
				};
			}
			// Strict surface isolation gate: standalone surface links can call ONLY methods in their target allowlist.
			if (current.target && !allowedMethodsForTarget(current.target).has(method)) {
				throw new PeerError("forbidden", `method "${method}" is not allowed on a shared ${current.target.kind}`);
			}
			if (method === "share.info") {
				if (!this.provider) throw new PeerError("internal", "share provider is not configured");
				const agentMeta = this.provider.agentMeta?.(current.agent) ?? { id: current.agent };
				if (current.target) {
					const out: GuestShareInfo = {
						shareId: current.id,
						role: current.role,
						target: current.target,
						title: surfaceTitleOf(current),
						hostName: hostNameOf(),
						agent: agentMeta,
						session: current.session,
					};
					return out;
				}
				const info = this.provider.conversationInfo(current.agent, current.session);
				const exposedBoards = this.exposedBoardsOf(current.agent, current.session);
				const out: GuestShareInfo = {
					shareId: current.id,
					role: current.role,
					title: info?.name || current.session,
					hostName: hostNameOf(),
					agent: agentMeta,
					session: current.session,
					agents: this.roomAgents(current.agent, current.session),
					ownerRoom: this.isOwnerPeerRoom(current.agent, current.session),
					ownerPeer: this.isOwnerPeerGrant(current.id),
					...(exposedBoards.length ? { exposedBoards } : {}),
				};
				return out;
			}
			if (method === "share.snapshot") {
				if (!this.provider) throw new PeerError("internal", "share provider is not configured");
				if (current.target) {
					const agentMeta = this.provider.agentMeta?.(current.agent) ?? { id: current.agent };
					const snapshot: GuestSnapshot = {
						shareId: current.id,
						role: current.role,
						target: current.target,
						title: surfaceTitleOf(current),
						hostName: hostNameOf(),
						agent: agentMeta,
						session: current.session,
						running: false,
						turns: [],
						liveEvents: [],
					};
					if (current.target.kind === "canvas") {
						const rawState = this.provider.canvasState?.(current.agent, current.session);
						const canvasId = current.target.canvasId;
						const items = rawState ? rawState.items.filter((i) => i.id === canvasId) : [];
						snapshot.canvas = { open: items.length > 0, activeId: items[0]?.id, items };
						const cursors = (this.provider.canvasListCursors?.(current.agent, current.session) ?? []).filter(
							(c) => c.surface === "canvas" && c.targetId === canvasId,
						);
						if (cursors.length) snapshot.cursors = cursors;
					} else if (current.target.kind === "design") {
						const ws = current.target.workspace;
						snapshot.hasDesign = Boolean(
							this.provider.designSnapshot?.(current.agent, current.session, { workspace: ws, scope: current.target.scope }),
						);
						const cursors = (this.provider.canvasListCursors?.(current.agent, current.session) ?? []).filter(
							(c) => c.surface === "design" && c.targetId === ws,
						);
						if (cursors.length) snapshot.cursors = cursors;
					} else if (current.target.kind === "board") {
						snapshot.boards = this.listTargetBoardBriefs(current.agent, current.session, current.target);
					}
					conn.allowedMedia = new Set();
					conn.wsMedia = new Map();
					return snapshot;
				}
				const { snapshot, allowedMedia, wsMedia } = projectGuestTranscript({
					shareId: current.id,
					role: current.role,
					agent: current.agent,
					session: current.session,
					provider: this.provider,
				});
				snapshot.agents = this.roomAgents(current.agent, current.session);
				const pres = this.roomPresence(current.agent, current.session);
				if (pres.seen.length) snapshot.seen = pres.seen;
				if (pres.workingAgents.length) snapshot.workingAgents = pres.workingAgents;
				const canvasSt = this.provider.canvasState?.(current.agent, current.session);
				if (canvasSt) snapshot.canvas = canvasSt;
				const cursors = this.provider.canvasListCursors?.(current.agent, current.session);
				if (cursors?.length) snapshot.cursors = cursors;
				snapshot.hasDesign = Boolean(this.provider.designSnapshot?.(current.agent, current.session));
				const exposedBoards = this.exposedBoardsOf(current.agent, current.session);
				if (exposedBoards.length) snapshot.exposedBoards = exposedBoards;
				if (this.boardAccessOf(current.id) !== "none") {
					snapshot.boards = this.listRoomBoardBriefs(current.agent, current.session);
				}
				conn.allowedMedia = allowedMedia;
				conn.wsMedia = wsMedia;
				return snapshot;
			}
			if (method === "share.canvas_list") {
				const rawState = this.provider?.canvasState?.(current.agent, current.session) ?? { open: false, items: [] };
				const rawCursors = this.provider?.canvasListCursors?.(current.agent, current.session) ?? [];
				if (current.target?.kind === "canvas") {
					const cid = current.target.canvasId;
					const items = rawState.items.filter((i) => i.id === cid);
					return {
						state: { open: items.length > 0, activeId: items[0]?.id, items },
						cursors: rawCursors.filter((c) => c.surface === "canvas" && c.targetId === cid),
					};
				}
				return { state: rawState, cursors: rawCursors };
			}
			if (method === "share.canvas_get") {
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const cid = typeof p.id === "string" ? p.id.trim() : "";
				if (!cid) throw new PeerError("bad_request", "canvas id is required");
				if (current.target?.kind === "canvas" && cid !== current.target.canvasId) {
					throw new PeerError("forbidden", `canvas "${cid}" is not part of this share`);
				}
				const rawDoc = this.provider?.canvasGet?.(current.agent, current.session, cid);
				if (!rawDoc) throw new PeerError("bad_request", `no such canvas "${cid}"`);
				const doc = rawDoc.dir !== undefined ? { ...rawDoc, dir: undefined } : rawDoc;
				const cursors = (this.provider?.canvasListCursors?.(current.agent, current.session) ?? []).filter(
					(c) => c.surface === "canvas" && c.targetId === doc.id,
				);
				return { doc, cursors };
			}
			if (method === "share.canvas_asset") {
				if (!this.provider?.canvasAsset) throw new PeerError("internal", "canvas assets are not configured");
				const rate = this.rateLimiter.consume(`canvas-asset:${current.id}`, 300);
				if (!rate.ok) throw new PeerError("rate_limited", "canvas asset rate limit exceeded");
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const cid = typeof p.id === "string" ? p.id.trim() : "";
				const file = typeof p.file === "string" ? p.file.trim() : "";
				if (!cid || !file) throw new PeerError("bad_request", "canvas id and file are required");
				if (current.target?.kind === "canvas" && cid !== current.target.canvasId) {
					throw new PeerError("forbidden", `canvas "${cid}" is not part of this share`);
				}
				const asset = this.provider.canvasAsset(current.agent, current.session, cid, file);
				if (!asset) throw new PeerError("forbidden", "canvas asset not found");
				return { path: asset.path, mime: asset.mime, hash: asset.hash, dataBase64: asset.bytes.toString("base64") };
			}
			if (method === "share.design_get") {
				const targetDesign = current.target?.kind === "design" ? { workspace: current.target.workspace, scope: current.target.scope } : undefined;
				const snapshot = this.provider?.designSnapshot?.(current.agent, current.session, targetDesign) ?? null;
				const cursors = (this.provider?.canvasListCursors?.(current.agent, current.session) ?? []).filter(
					(c) => c.surface === "design" && (!targetDesign || c.targetId === targetDesign.workspace),
				);
				return { snapshot, cursors };
			}
			if (method === "share.design_pin") {
				if (!shareRoleCanInteract(current.role)) throw new PeerError("forbidden", "this shared design is read-only");
				if (!this.provider?.designAddGuestPin) throw new PeerError("internal", "design pins are not configured");
				const rate = this.rateLimiter.consume(`design-pin:${current.id}`, 30);
				if (!rate.ok) throw new PeerError("rate_limited", "design pin rate limit exceeded; try again later");
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const file = typeof p.file === "string" ? p.file.trim().slice(0, 200) : "";
				const note = typeof p.note === "string" ? p.note.trim().slice(0, 500) : "";
				const x = typeof p.x === "number" && Number.isFinite(p.x) ? Math.min(1, Math.max(0, p.x)) : Number.NaN;
				const y = typeof p.y === "number" && Number.isFinite(p.y) ? Math.min(1, Math.max(0, p.y)) : Number.NaN;
				if (!file || !note || Number.isNaN(x) || Number.isNaN(y)) {
					throw new PeerError("bad_request", "file, note, x, and y are required");
				}
				const targetDesign =
					current.target?.kind === "design"
						? { workspace: current.target.workspace, scope: current.target.scope }
						: (() => {
								const cur = this.provider?.designSnapshot?.(current.agent, current.session);
								return cur ? { workspace: cur.workspace, scope: cur.scope } : undefined;
							})();
				if (!targetDesign) throw new PeerError("bad_request", "no active design workspace");
				const author = typeof p.name === "string" && p.name.trim() ? cleanDeviceName(p.name) : current.device;
				const authorColor = actorColorFor(`guest:${current.id}`);
				const redact = this.provider.redact;
				const safeNote = redact ? redact(note) : note;
				try {
					const pin = this.provider.designAddGuestPin(current.agent, current.session, {
						workspace: targetDesign.workspace,
						scope: targetDesign.scope,
						file,
						x,
						y,
						note: safeNote,
						author,
						authorColor,
					});
					return { pin };
				} catch (e) {
					throw new PeerError("bad_request", e instanceof Error ? e.message : String(e));
				}
			}
			if (method === "share.cursor") {
				handlePresence(current, "share.cursor", params);
				return { ok: true };
			}
			if (method === "share.canvas_patch") {
				if (!shareRoleCanInteract(current.role)) throw new PeerError("forbidden", "this shared canvas is read-only");
				if (!this.provider?.canvasPatch) throw new PeerError("internal", "canvas is not configured");
				const rate = this.rateLimiter.consume(`canvas:${current.id}`, 240);
				if (!rate.ok) throw new PeerError("rate_limited", "canvas update rate limit exceeded");
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const cid = typeof p.id === "string" ? p.id.trim() : "";
				if (!cid || !Array.isArray(p.ops)) throw new PeerError("bad_request", "id and ops required");
				if (current.target?.kind === "canvas" && cid !== current.target.canvasId) {
					throw new PeerError("forbidden", `canvas "${cid}" is not part of this share`);
				}
				const guestName = typeof p.name === "string" && p.name.trim() ? cleanDeviceName(p.name) : current.device;
				const actor: CanvasActor = { id: `guest:${current.id}`, name: guestName, kind: "guest", color: actorColorFor(`guest:${current.id}`) };
				try {
					return this.provider.canvasPatch(current.agent, current.session, { id: cid, ops: p.ops as CanvasStateOp[], actor });
				} catch (e) {
					throw new PeerError("bad_request", e instanceof Error ? e.message : String(e));
				}
			}
			if (method === "share.canvas_write") {
				if (!shareRoleCanChat(current.role)) throw new PeerError("forbidden", "this shared conversation is read-only");
				if (!this.provider?.canvasWrite) throw new PeerError("internal", "canvas is not configured");
				const rate = this.rateLimiter.consume(`canvas-write:${current.id}`, 30);
				if (!rate.ok) throw new PeerError("rate_limited", "canvas write rate limit exceeded");
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const guestName = typeof p.name === "string" && p.name.trim() ? cleanDeviceName(p.name) : current.device;
				const actor: CanvasActor = { id: `guest:${current.id}`, name: guestName, kind: "guest", color: actorColorFor(`guest:${current.id}`) };
				try {
					// Participants follow the owner's selected view: never let a guest write switch the room away from another active canvas.
					const curCanvas = this.provider.canvasState?.(current.agent, current.session);
					const targetId = typeof p.id === "string" ? p.id.trim() : undefined;
					const allowOpen = !curCanvas?.activeId || (targetId !== undefined && targetId === curCanvas.activeId);
					const rawDoc = this.provider.canvasWrite(current.agent, current.session, {
						id: targetId,
						title: typeof p.title === "string" ? p.title : undefined,
						html: typeof p.html === "string" ? p.html : undefined,
						edits: Array.isArray(p.edits) ? (p.edits as CanvasHtmlEdit[]) : undefined,
						state: p.state && typeof p.state === "object" && !Array.isArray(p.state) ? (p.state as Record<string, unknown>) : undefined,
						open: allowOpen && (typeof p.open === "boolean" ? p.open : true),
						actor,
					});
					const doc = rawDoc.dir !== undefined ? { ...rawDoc, dir: undefined } : rawDoc;
					return { doc };
				} catch (e) {
					throw new PeerError("bad_request", e instanceof Error ? e.message : String(e));
				}
			}
			if (method === "share.canvas_errors") {
				if (!shareRoleCanInteract(current.role)) return { ok: true };
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				if (typeof p.id !== "string" || typeof p.version !== "number" || !Array.isArray(p.errors)) return { ok: false };
				if (current.target?.kind === "canvas" && p.id !== current.target.canvasId) return { ok: false };
				const guestName = typeof p.name === "string" && p.name.trim() ? cleanDeviceName(p.name) : current.device;
				const actor: CanvasActor = { id: `guest:${current.id}`, name: guestName, kind: "guest", color: actorColorFor(`guest:${current.id}`) };
				this.provider?.canvasErrors?.(current.agent, current.session, {
					id: p.id,
					version: p.version,
					errors: p.errors as Array<{ kind: "console" | "uncaught" | "blocked"; text: string }>,
					actor,
				});
				return { ok: true };
			}
			if (method === "share.canvas_send") {
				if (!shareRoleCanChat(current.role)) throw new PeerError("forbidden", "this shared conversation is read-only");
				const rate = this.rateLimiter.consume(current.id, DEFAULT_SHARE_MSG_RATE);
				if (!rate.ok) throw new PeerError("rate_limited", "rate limit exceeded; try again later");
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const cid = typeof p.id === "string" ? p.id.trim() : "";
				const doc = cid ? this.provider?.canvasGet?.(current.agent, current.session, cid) : undefined;
				if (!doc) throw new PeerError("bad_request", "canvas not found");
				const rawText = typeof p.text === "string" ? p.text.trim() : "";
				const dataStr = p.data !== undefined ? JSON.stringify(p.data) : "";
				if (!rawText && !dataStr) throw new PeerError("bad_request", "text or data required");
				if (Buffer.byteLength(rawText, "utf8") + Buffer.byteLength(dataStr, "utf8") > MAX_CANVAS_SEND_BYTES) {
					throw new PeerError("bad_request", `canvas send exceeds ${MAX_CANVAS_SEND_BYTES} byte limit`);
				}
				const guestName = typeof p.name === "string" && p.name.trim() ? cleanDeviceName(p.name) : current.device;
				const targetPrefix = typeof p.target === "string" && p.target.trim() ? `${p.target.trim().startsWith("@") ? p.target.trim() : `@${p.target.trim()}`} ` : "";
				const summary = `${targetPrefix}[Canvas: ${doc.title}] ${rawText || dataStr.slice(0, 240)}${rawText && dataStr ? `\n${dataStr.slice(0, 1200)}` : ""}`;
				const posted = this.provider?.postGuestMessage?.({
					agent: current.agent,
					session: current.session,
					grantId: current.id,
					guestName,
					text: summary.slice(0, MAX_SHARE_MESSAGE_BYTES),
				});
				if (!posted) throw new PeerError("internal", "guest posting is not configured");
				try {
					const gen = this.provider?.resetRoomChain?.(current.agent, current.session);
					this.provider?.onGuestRoomMessage?.({
						agent: current.agent,
						session: current.session,
						grantId: current.id,
						guestName,
						text: summary.slice(0, MAX_SHARE_MESSAGE_BYTES),
						...(gen !== undefined ? { generation: gen } : {}),
					});
				} catch {}
				return { ok: true, taskId: posted.taskId, ts: posted.ts };
			}
			if (method === "share.media") {
				if (!this.provider) throw new PeerError("internal", "share provider is not configured");
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const ref = typeof p.ref === "string" ? p.ref : "";
				if (!ref || !conn.allowedMedia.has(ref)) {
					throw new PeerError("forbidden", "media not allowed for this shared conversation");
				}
				let pic = this.resolveAllowedMedia(current, ref, conn);
				if (!pic) throw new PeerError("forbidden", "media unavailable");
				if (pic.bytes.length > MAX_SHARE_MEDIA_BYTES) {
					throw new PeerError("bad_request", "media exceeds size limit");
				}
				const width = parseThumbWidth(p.w !== undefined ? String(p.w) : undefined);
				if (width && this.provider.resizeMedia && pic.mime.startsWith("image/")) {
					try {
						pic = await this.provider.resizeMedia(pic, width);
					} catch {}
				}
				return { mime: pic.mime, dataBase64: pic.bytes.toString("base64") };
			}
			if (method === "share.upload_media") {
				if (!shareRoleCanChat(current.role)) {
					throw new PeerError("forbidden", "this shared conversation is read-only");
				}
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const b64 = typeof p.dataBase64 === "string" ? p.dataBase64 : "";
				if (!b64 || b64.length > Math.ceil((MAX_SHARE_MEDIA_BYTES * 4) / 3) + 64) {
					throw new PeerError("bad_request", "media payload missing or exceeds size limit");
				}
				const rate = this.rateLimiter.consume(`upload:${current.id}`, DEFAULT_SHARE_UPLOAD_RATE);
				if (!rate.ok) {
					throw new PeerError("rate_limited", "media upload rate limit exceeded; try again later");
				}
				const bytes = Buffer.from(b64, "base64");
				const saved = this.saveShareMedia(current.agent, current.session, bytes);
				conn.allowedMedia.add(saved.ref);
				return { ok: true, file: saved.file, ref: saved.ref, urlToken: saved.urlToken, mime: saved.mime };
			}
			if (method === "share.typing" || method === "share.seen" || method === "share.agent_working") {
				if (!shareRoleCanChat(current.role)) {
					throw new PeerError("forbidden", "this shared conversation is read-only");
				}
				handlePresence(current, method, params);
				return { ok: true };
			}
			if (method === "share.post") {
				if (!shareRoleCanChat(current.role)) {
					throw new PeerError("forbidden", "this shared conversation is read-only");
				}
				if (!this.provider?.postGuestMessage) {
					throw new PeerError("internal", "guest posting is not configured");
				}
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const rawText = typeof p.text === "string" ? p.text.trim() : "";
				const rawMedia = Array.isArray(p.media) ? p.media : [];
				const mediaRefs: string[] = [];
				for (const item of rawMedia.slice(0, 4)) {
					if (typeof item !== "string" || !item.startsWith("share:")) continue;
					const file = item.slice("share:".length);
					if (!SHARE_MEDIA_FILE_RE.test(file) || !this.readShareMedia(file)) continue;
					mediaRefs.push(item);
					conn.allowedMedia.add(item);
				}
				if (!rawText && mediaRefs.length === 0) throw new PeerError("bad_request", "message text is required");
				if (Buffer.byteLength(rawText, "utf8") > MAX_SHARE_MESSAGE_BYTES) {
					throw new PeerError("bad_request", `message exceeds ${MAX_SHARE_MESSAGE_BYTES} byte limit`);
				}
				const rate = this.rateLimiter.consume(current.id, DEFAULT_SHARE_MSG_RATE);
				if (!rate.ok) {
					throw new PeerError("rate_limited", "rate limit exceeded; try again later");
				}
				const guestName = typeof p.name === "string" && p.name.trim() ? cleanDeviceName(p.name) : current.device;
				if (guestName !== current.device) {
					current.device = guestName;
					this.save();
					if (current.broughtAgents?.length) this.notifyAgentsChanged(current.agent, current.session);
					else this.emitChanged(current.agent, current.session);
				}
				handlePresence(current, "share.typing", { active: false, name: current.device });
				const res = this.provider.postGuestMessage({
					agent: current.agent,
					session: current.session,
					grantId: current.id,
					guestName: current.device,
					text: rawText,
					...(mediaRefs.length ? { media: mediaRefs } : {}),
				});
				const gen = this.provider.resetRoomChain?.(current.agent, current.session);
				// Fan out human room messages to room agents (only skip when caller already ran the addressed turn via `addressed: true`).
				const skipAmbient = Boolean(p.addressed) || !rawText;
				if (!skipAmbient) {
					try {
						this.provider.onGuestRoomMessage?.({
							agent: current.agent,
							session: current.session,
							grantId: current.id,
							guestName: current.device,
							text: rawText,
							...(gen !== undefined ? { generation: gen } : {}),
						});
					} catch {}
				}
				return { ok: true, taskId: res.taskId, ts: res.ts };
			}
			const runHostRoomAsk = async (ask: {
				entry: RoomAgentInfo;
				roster: RoomAgentInfo[];
				rawText: string;
				a2aParams?: Record<string, unknown>;
			}): Promise<{
				answer: string;
				taskId: number;
				agentMeta: ShareAgentMeta;
				a2aTask?: A2ATask;
			}> => {
				const { entry, roster, rawText } = ask;
				const roomContext = this.provider?.roomContext?.(current.agent, current.session);
				const rawLower = rawText.trimStart().toLowerCase();
				const fullPromptText =
					rawLower.startsWith(`@${entry.handle.toLowerCase()}`) || rawLower.startsWith(`@${entry.qualifiedHandle.toLowerCase()}`)
						? rawText
						: `@${entry.handle} ${rawText}`;
				this.provider?.postGuestMessage?.({
					agent: current.agent,
					session: current.session,
					grantId: current.id,
					guestName: current.device,
					text: fullPromptText,
				});
				const gen = this.provider?.resetRoomChain?.(current.agent, current.session);
				const roomTitle = this.provider?.conversationInfo(current.agent, current.session)?.name ?? current.session;
				const roomMediaRefs = this.provider?.roomImageRefs?.(current.agent, current.session) ?? [];
				const roomInstruction = formatHotRoomInstruction({
					myName: entry.id,
					myOwner: entry.ownerName,
					roomTitle,
					hostName: hostNameOf(),
					guests: this.guestNames(current.agent, current.session),
					roomAgents: roster,
					ambient: false,
					directMention: true,
					speakerName: current.device,
				});
				this.setRoomAgentWorking(current.agent, current.session, {
					agentId: entry.id,
					ownerName: hostNameOf(),
					active: true,
				});
				try {
					let rawAnswer: string;
					let fallbackTaskId = 0;
					let a2aTask: A2ATask | undefined;

					// Unified A2A v1.0 execution path for opt-in A2A agents; non-A2A room agents keep legacy askGuestAgent.
					const ownerTrusted = this.isOwnerPeerRoom(current.agent, current.session) && this.isOwnerPeerGrant(current.id, entry.id);
					const ownerFiles = ownerTrusted && this.isOwnerPeerFilesAllowed(current.id, entry.id);
					const useA2A = Boolean(this.provider?.a2a?.agentCard(entry.id));
					if (useA2A && this.provider?.a2a) {
						const effectiveParams: Record<string, unknown> = ask.a2aParams ?? {
							agent: entry.id,
							message: {
								messageId: crypto.randomUUID(),
								role: "ROLE_USER",
								contextId: `room:${current.agent}:${current.session}`,
								parts: [{ text: rawText }],
							},
						};
						const a2aRes = await this.provider.a2a.send({
							grantId: current.id,
							channelId: conn.channelId,
							agentId: entry.id,
							params: effectiveParams,
							trust: ownerTrusted ? "owner" : "untrusted",
							filesAllowed: ownerFiles,
							...(ownerTrusted ? { level: this.provider?.sessionLevel?.(current.agent, current.session) } : {}),
							room: {
								guestName: current.device,
								...(roomContext ? { roomContext } : {}),
								roomInstruction,
							},
							onStatus: (ev) => {
								if (!channel.isClosed) channel.notify("a2a.status", ev);
							},
							onArtifact: (ev) => {
								if (!channel.isClosed) channel.notify("a2a.artifact", ev);
							},
							signal,
						});
						a2aTask = a2aRes.task;
						if (a2aTask.status.state !== "TASK_STATE_COMPLETED") {
							const detail = extractA2ATaskText(a2aTask) || `a2a task ended with status ${a2aTask.status.state}`;
							throw new PeerError(a2aTask.status.state === "TASK_STATE_CANCELED" ? "denied" : "internal", detail);
						}
						rawAnswer = extractA2ATaskText(a2aTask) || "(empty answer)";
					} else {
						if (!this.provider?.askGuestAgent) {
							throw new PeerError("internal", "guest agent replies are not configured");
						}
						const res = await this.provider.askGuestAgent({
							agent: entry.id,
							grantId: current.id,
							guestName: current.device,
							text: rawText,
							...(roomContext ? { roomContext } : {}),
							roomInstruction,
							...(roomMediaRefs.length ? { mediaRefs: roomMediaRefs } : {}),
							signal,
						});
						rawAnswer = res.answer;
						fallbackTaskId = res.taskId;
					}

					const answer = this.provider?.redact ? this.provider.redact(rawAnswer) : rawAnswer;
					const agentMeta = this.provider?.agentMeta?.(entry.id) ?? { id: entry.id };
					const turnArtifacts = a2aTask
						? this.promoteA2ATaskArtifactsToRoom(current.agent, current.session, a2aTask, {
								fromAgent: entry.id,
								fromPeer: hostNameOf(),
							})
						: [];
					const posted = this.provider?.postRoomAgentTurn?.({
						agent: current.agent,
						session: current.session,
						answer,
						responder: {
							kind: "local-agent",
							name: entry.id,
							agentId: entry.id,
							hostName: hostNameOf(),
							...(agentMeta.color ? { color: agentMeta.color } : {}),
							...(agentMeta.initials ? { initials: agentMeta.initials } : {}),
							sandboxed: !ownerTrusted,
						},
						trust: ownerTrusted ? "owner" : "untrusted",
						...(turnArtifacts.length ? { artifacts: turnArtifacts } : {}),
					});
					const speakerKey = `host::${entry.id}`;
					const chained = this.provider?.onRoomAgentReplied?.({
						agent: current.agent,
						session: current.session,
						text: answer,
						speakerKey,
						speakerName: `${entry.id} (${hostNameOf()}'s agent)`,
						sourceTrust: ownerTrusted ? "owner" : "untrusted",
						grantId: current.id,
						...(gen !== undefined ? { generation: gen } : {}),
					}) ?? new Set<string>();
					const excludeKeys = new Set<string>([speakerKey, ...chained]);
					try {
						this.provider?.onGuestRoomMessage?.({
							agent: current.agent,
							session: current.session,
							grantId: current.id,
							guestName: current.device,
							text: fullPromptText,
							onlyMentioned: true,
							excludeKeys,
							allowOwnGrant: true,
							...(gen !== undefined ? { generation: gen } : {}),
						});
					} catch {}
					return {
						answer,
						taskId: posted?.taskId ?? fallbackTaskId,
						agentMeta,
						...(a2aTask ? { a2aTask } : {}),
					};
				} finally {
					this.setRoomAgentWorking(current.agent, current.session, {
						agentId: entry.id,
						ownerName: hostNameOf(),
						active: false,
					});
				}
			};
			if (method === "share.ask") {
				if (!shareRoleCanChat(current.role)) {
					throw new PeerError("forbidden", "this shared conversation is read-only");
				}
				if (!this.provider?.askGuestAgent && !this.provider?.a2a) {
					throw new PeerError("internal", "guest agent replies are not configured");
				}
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const rawText = typeof p.text === "string" ? p.text.trim() : "";
				if (!rawText) throw new PeerError("bad_request", "message text is required");
				if (Buffer.byteLength(rawText, "utf8") > MAX_SHARE_MESSAGE_BYTES) {
					throw new PeerError("bad_request", `message exceeds ${MAX_SHARE_MESSAGE_BYTES} byte limit`);
				}
				const rate = this.rateLimiter.consume(`ask:${current.id}`, DEFAULT_SHARE_ASK_RATE);
				if (!rate.ok) {
					throw new PeerError("rate_limited", "agent question rate limit exceeded; try again later");
				}
				const guestName = typeof p.name === "string" && p.name.trim() ? cleanDeviceName(p.name) : current.device;
				if (guestName !== current.device) {
					current.device = guestName;
					this.save();
					if (current.broughtAgents?.length) this.notifyAgentsChanged(current.agent, current.session);
					else this.emitChanged(current.agent, current.session);
				}
				const requestedAgent = typeof p.agent === "string" && p.agent.trim() ? p.agent.trim() : current.agent;
				const requestedGrantId = typeof p.grantId === "string" && p.grantId.trim() ? p.grantId.trim() : undefined;
				const roster = this.roomAgents(current.agent, current.session);
				const entry = requestedGrantId
					? roster.find((a) => a.grantId === requestedGrantId && a.id.toLowerCase() === requestedAgent.toLowerCase())
					: roster.find((a) => a.qualifiedHandle.toLowerCase() === requestedAgent.toLowerCase()) ??
						roster.find((a) => a.owner === "host" && a.id.toLowerCase() === requestedAgent.toLowerCase()) ??
						roster.find((a) => a.handle.toLowerCase() === requestedAgent.toLowerCase()) ??
						roster.find((a) => a.id.toLowerCase() === requestedAgent.toLowerCase());
				if (!entry) {
					throw new PeerError("forbidden", `agent "${requestedAgent}" is not in this shared chat`);
				}
				if (entry.owner === "host") {
					const hostRes = await runHostRoomAsk({ entry, roster, rawText });
					return {
						ok: true,
						answer: hostRes.answer,
						taskId: hostRes.taskId,
						agent: entry.id,
						hostName: hostNameOf(),
						agentMeta: hostRes.agentMeta,
						...(hostRes.a2aTask ? { a2aTask: hostRes.a2aTask } : {}),
					};
				}
				// Symmetric hop: guest asking another guest's brought agent in the same room.
				const roomContext = this.provider?.roomContext?.(current.agent, current.session);
				const rawLower = rawText.trimStart().toLowerCase();
				const fullPromptText =
					rawLower.startsWith(`@${entry.handle.toLowerCase()}`) || rawLower.startsWith(`@${entry.qualifiedHandle.toLowerCase()}`)
						? rawText
						: `@${entry.handle} ${rawText}`;
				this.provider?.postGuestMessage?.({
					agent: current.agent,
					session: current.session,
					grantId: current.id,
					guestName: current.device,
					text: fullPromptText,
				});
				const gen = this.provider?.resetRoomChain?.(current.agent, current.session);
				const roomTitle = this.provider?.conversationInfo(current.agent, current.session)?.name ?? current.session;
				const roomMediaRefs = this.provider?.roomImageRefs?.(current.agent, current.session) ?? [];
				const roomInstruction = formatHotRoomInstruction({
					myName: entry.id,
					myOwner: entry.ownerName,
					roomTitle,
					hostName: hostNameOf(),
					guests: this.guestNames(current.agent, current.session),
					roomAgents: roster,
					ambient: false,
					directMention: true,
					speakerName: current.device,
				});
				if (!entry.grantId) throw new PeerError("forbidden", `agent "${requestedAgent}" is unavailable`);
				const remoteRes = await this.askGuestBroughtAgent({
					agent: current.agent,
					session: current.session,
					grantId: entry.grantId,
					remoteAgent: entry.id,
					text: rawText,
					from: current.device,
					...(roomContext ? { roomContext } : {}),
					roomInstruction,
					...(roomMediaRefs.length ? { mediaRefs: roomMediaRefs } : {}),
					signal,
				});
				const posted = this.provider?.postRoomAgentTurn?.({
					agent: current.agent,
					session: current.session,
					answer: remoteRes.answer,
					responder: {
						kind: "remote-agent",
						name: entry.id,
						agentId: entry.id,
						hostName: remoteRes.hostName,
						grantId: entry.grantId,
						...(remoteRes.agentMeta?.color ? { color: remoteRes.agentMeta.color } : {}),
						...(remoteRes.agentMeta?.initials ? { initials: remoteRes.agentMeta.initials } : {}),
						sandboxed: true,
					},
					trust: "untrusted",
				});
				const speakerKey = `guest:${entry.grantId}:${entry.id}`;
				const chained = this.provider?.onRoomAgentReplied?.({
					agent: current.agent,
					session: current.session,
					text: remoteRes.answer,
					speakerKey,
					speakerName: `${entry.id} (${remoteRes.hostName}'s agent)`,
					sourceTrust: "untrusted",
					grantId: entry.grantId,
					...(gen !== undefined ? { generation: gen } : {}),
				}) ?? new Set<string>();
				const excludeKeys = new Set<string>([speakerKey, ...chained]);
				try {
					this.provider?.onGuestRoomMessage?.({
						agent: current.agent,
						session: current.session,
						grantId: current.id,
						guestName: current.device,
						text: fullPromptText,
						onlyMentioned: true,
						excludeKeys,
						allowOwnGrant: true,
						...(gen !== undefined ? { generation: gen } : {}),
					});
				} catch {}
				return {
					ok: true,
					answer: remoteRes.answer,
					taskId: posted?.taskId ?? 0,
					agent: entry.id,
					hostName: remoteRes.hostName,
					agentMeta: remoteRes.agentMeta,
				};
			}
			if (method === "share.agent_join") {
				if (!shareRoleCanChat(current.role)) {
					throw new PeerError("forbidden", "this shared conversation is read-only");
				}
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const agentId = typeof p.agent === "string" ? p.agent.trim() : "";
				if (!GUEST_AGENT_ID_RE.test(agentId)) {
					throw new PeerError("bad_request", "invalid agent id");
				}
				const color = typeof p.color === "string" && HEX_COLOR_RE.test(p.color) ? p.color : undefined;
				const initials = typeof p.initials === "string" && p.initials.trim() ? p.initials.trim().slice(0, 4) : undefined;
				const description = typeof p.description === "string" && p.description.trim()
					? p.description.replace(/[\0-\x1f\x7f-\x9f]/g, "").trim().slice(0, 120)
					: undefined;
				const existingList = current.broughtAgents ?? [];
				const idx = existingList.findIndex((a) => a.id === agentId);
				if (idx === -1 && existingList.length >= MAX_GUEST_AGENTS_PER_GRANT) {
					throw new PeerError("bad_request", `at most ${MAX_GUEST_AGENTS_PER_GRANT} agents per guest`);
				}
				const rec: GuestBroughtAgent = {
					id: agentId,
					...(color ? { color } : {}),
					...(initials ? { initials } : {}),
					...(description ? { description } : {}),
					joinedAt: idx >= 0 ? existingList[idx].joinedAt : this.now(),
				};
				if (idx >= 0) {
					existingList[idx] = rec;
					current.broughtAgents = existingList;
					this.save();
				} else {
					current.broughtAgents = [...existingList, rec];
					this.save();
					this.provider?.onAgentJoined?.({
						agent: current.agent,
						session: current.session,
						grantId: current.id,
						guestName: current.device,
						remoteAgent: rec,
					});
				}
				this.guestA2ACards.delete(current.id);
				this.notifyAgentsChanged(current.agent, current.session);
				return { ok: true, agents: this.roomAgents(current.agent, current.session) };
			}
			if (method === "share.post_agent") {
				if (!shareRoleCanChat(current.role)) {
					throw new PeerError("forbidden", "this shared conversation is read-only");
				}
				if (!this.provider?.postRoomAgentTurn) {
					throw new PeerError("internal", "agent posting is not configured");
				}
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const agentId = typeof p.agent === "string" ? p.agent.trim() : "";
				const brought = current.broughtAgents?.find((a) => a.id === agentId);
				if (!brought) {
					throw new PeerError("forbidden", `agent "${agentId}" has not joined this shared chat`);
				}
				const rawAnswer = typeof p.answer === "string" ? p.answer.trim() : "";
				if (!rawAnswer) throw new PeerError("bad_request", "answer text is required");
				if (Buffer.byteLength(rawAnswer, "utf8") > MAX_SHARE_AGENT_REPLY_BYTES) {
					throw new PeerError("bad_request", `answer exceeds ${MAX_SHARE_AGENT_REPLY_BYTES} byte limit`);
				}
				const rate = this.rateLimiter.consume(current.id, DEFAULT_SHARE_MSG_RATE);
				if (!rate.ok) {
					throw new PeerError("rate_limited", "rate limit exceeded; try again later");
				}
				const answer = this.provider.redact ? this.provider.redact(rawAnswer) : rawAnswer;
				const posted = this.provider.postRoomAgentTurn({
					agent: current.agent,
					session: current.session,
					answer,
					responder: {
						kind: "remote-agent",
						name: brought.id,
						agentId: brought.id,
						hostName: current.device,
						grantId: current.id,
						...(brought.color ? { color: brought.color } : {}),
						...(brought.initials ? { initials: brought.initials } : {}),
					},
					trust: "untrusted",
				});
				try {
					this.provider.onRoomAgentReplied?.({
						agent: current.agent,
						session: current.session,
						text: answer,
						speakerKey: `guest:${current.id}:${brought.id}`,
						speakerName: `${brought.id} (${current.device}'s agent)`,
						sourceTrust: "untrusted",
						grantId: current.id,
					});
				} catch {}
				return { ok: true, taskId: posted.taskId, ts: posted.ts };
			}
			if (method === "a2a.card") {
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const requested = typeof p.agent === "string" && p.agent.trim() ? p.agent.trim() : undefined;
				const hostIds = this.roomAgents(current.agent, current.session)
					.filter((a) => a.owner === "host")
					.map((a) => a.id);
				if (requested) {
					if (!hostIds.includes(requested)) {
						throw new PeerError("forbidden", `agent "${requested}" is not in this shared room`);
					}
					const card = this.provider?.a2a?.agentCard(requested);
					if (!card) {
						throw new PeerError("forbidden", `agent "${requested}" does not expose A2A`);
					}
					return { card, cards: [card] };
				}
				const cards: A2AAgentCard[] = [];
				if (this.provider?.a2a) {
					for (const id of hostIds) {
						const card = this.provider.a2a.agentCard(id);
						if (card) cards.push(card);
					}
				}
				return { cards };
			}
			if (method === "a2a.send") {
				if (!shareRoleCanChat(current.role)) {
					throw new PeerError("forbidden", "this shared conversation is read-only");
				}
				if (!this.provider?.a2a) {
					throw new PeerError("internal", "a2a is not configured");
				}
				const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
				let payloadBytes = 0;
				try {
					payloadBytes = Buffer.byteLength(JSON.stringify(p), "utf8");
				} catch {
					throw new PeerError("bad_request", "invalid a2a payload");
				}
				if (payloadBytes > MAX_A2A_PAYLOAD_BYTES) {
					throw new PeerError("bad_request", `a2a payload exceeds ${MAX_A2A_PAYLOAD_BYTES} byte limit`);
				}
				const rate = this.rateLimiter.consume(`a2a:${current.id}`, DEFAULT_A2A_SEND_RATE);
				if (!rate.ok) {
					throw new PeerError("rate_limited", "a2a rate limit exceeded; try again later");
				}
				const targetAgent = typeof p.agent === "string" && p.agent.trim() ? p.agent.trim() : current.agent;
				const roster = this.roomAgents(current.agent, current.session);
				const hostEntry = roster.find((a) => a.owner === "host" && a.id === targetAgent);
				if (!hostEntry) {
					throw new PeerError("forbidden", `agent "${targetAgent}" is not in this shared room`);
				}
				if (!this.provider.a2a.agentCard(targetAgent)) {
					throw new PeerError("forbidden", `agent "${targetAgent}" does not expose A2A`);
				}
				const roomMeta = parseA2ARoomChatMetadata(p);
				if (roomMeta) {
					const parsed = parseA2ASendParams(p);
					if ("error" in parsed) {
						throw new PeerError("bad_request", parsed.error);
					}
					if (Buffer.byteLength(parsed.prompt, "utf8") > MAX_SHARE_MESSAGE_BYTES) {
						throw new PeerError("bad_request", `message exceeds ${MAX_SHARE_MESSAGE_BYTES} byte limit`);
					}
					const guestName = roomMeta.guestName ? cleanDeviceName(roomMeta.guestName) : current.device;
					if (guestName !== current.device) {
						current.device = guestName;
						this.save();
						if (current.broughtAgents?.length) this.notifyAgentsChanged(current.agent, current.session);
						else this.emitChanged(current.agent, current.session);
					}
					if (parsed.returnImmediately) {
						const ownerTrusted = this.isOwnerPeerRoom(current.agent, current.session) && this.isOwnerPeerGrant(current.id, hostEntry.id);
						const ownerFiles = ownerTrusted && this.isOwnerPeerFilesAllowed(current.id, hostEntry.id);
						const roomContext = this.provider?.roomContext?.(current.agent, current.session);
						const rawLower = parsed.prompt.trimStart().toLowerCase();
						const fullPromptText =
							rawLower.startsWith(`@${hostEntry.handle.toLowerCase()}`) || rawLower.startsWith(`@${hostEntry.qualifiedHandle.toLowerCase()}`)
								? parsed.prompt
								: `@${hostEntry.handle} ${parsed.prompt}`;
						this.provider?.postGuestMessage?.({
							agent: current.agent,
							session: current.session,
							grantId: current.id,
							guestName: current.device,
							text: fullPromptText,
						});
						const gen = this.provider?.resetRoomChain?.(current.agent, current.session);
						const roomTitle = this.provider?.conversationInfo(current.agent, current.session)?.name ?? current.session;
						const roomInstruction = formatHotRoomInstruction({
							myName: hostEntry.id,
							myOwner: hostEntry.ownerName,
							roomTitle,
							hostName: hostNameOf(),
							guests: this.guestNames(current.agent, current.session),
							roomAgents: roster,
							ambient: false,
							directMention: true,
							speakerName: current.device,
						});
						this.setRoomAgentWorking(current.agent, current.session, {
							agentId: hostEntry.id,
							ownerName: hostNameOf(),
							active: true,
						});
						const notifyLive = (methodName: string, payload: unknown) => {
							const set = this.liveByGrant.get(current.id);
							if (!set) return;
							for (const c of set) {
								if (!c.channel.isClosed) c.channel.notify(methodName, payload);
							}
						};
						return await this.provider.a2a.send({
							grantId: current.id,
							channelId: conn.channelId,
							agentId: hostEntry.id,
							params: p,
							trust: ownerTrusted ? "owner" : "untrusted",
							filesAllowed: ownerFiles,
							...(ownerTrusted ? { level: this.provider?.sessionLevel?.(current.agent, current.session) } : {}),
							keepAliveOnChannelClose: ownerTrusted,
							room: {
								guestName: current.device,
								...(roomContext ? { roomContext } : {}),
								roomInstruction,
							},
							onStatus: (ev) => notifyLive("a2a.status", ev),
							onArtifact: (ev) => notifyLive("a2a.artifact", ev),
							onSettled: (settledTask) => {
								this.setRoomAgentWorking(current.agent, current.session, {
									agentId: hostEntry.id,
									ownerName: hostNameOf(),
									active: false,
								});
								if (settledTask.status.state !== "TASK_STATE_COMPLETED") return;
								const rawAnswer = extractA2ATaskText(settledTask);
								const turnArtifacts = this.promoteA2ATaskArtifactsToRoom(current.agent, current.session, settledTask, {
									fromAgent: hostEntry.id,
									fromPeer: hostNameOf(),
								});
								if ((!rawAnswer || silent(rawAnswer)) && turnArtifacts.length === 0) return;
								const answer = rawAnswer && !silent(rawAnswer) ? (this.provider?.redact ? this.provider.redact(rawAnswer) : rawAnswer) : "";
								const agentMeta = this.provider?.agentMeta?.(hostEntry.id) ?? { id: hostEntry.id };
								this.provider?.postRoomAgentTurn?.({
									agent: current.agent,
									session: current.session,
									answer,
									responder: {
										kind: "local-agent",
										name: hostEntry.id,
										agentId: hostEntry.id,
										hostName: hostNameOf(),
										...(agentMeta.color ? { color: agentMeta.color } : {}),
										...(agentMeta.initials ? { initials: agentMeta.initials } : {}),
										sandboxed: !ownerTrusted,
									},
									trust: ownerTrusted ? "owner" : "untrusted",
									...(turnArtifacts.length ? { artifacts: turnArtifacts } : {}),
								});
								this.provider?.onRoomAgentReplied?.({
									agent: current.agent,
									session: current.session,
									text: answer,
									speakerKey: `host::${hostEntry.id}`,
									speakerName: `${hostEntry.id} (${hostNameOf()}'s agent)`,
									sourceTrust: ownerTrusted ? "owner" : "untrusted",
									grantId: current.id,
									...(gen !== undefined ? { generation: gen } : {}),
								});
							},
							signal,
						});
					}
					const hostRes = await runHostRoomAsk({
						entry: hostEntry,
						roster,
						rawText: parsed.prompt,
						a2aParams: p,
					});
					const task = hostRes.a2aTask!;
					return {
						task: {
							...task,
							metadata: {
								...(task.metadata ?? {}),
								roomTaskId: hostRes.taskId,
								hostName: hostNameOf(),
								agentMeta: hostRes.agentMeta,
							},
						},
					};
				}
				const ownerTrusted = this.isOwnerPeerRoom(current.agent, current.session) && this.isOwnerPeerGrant(current.id);
				const ownerFiles = ownerTrusted && this.isOwnerPeerFilesAllowed(current.id, targetAgent);
				return await this.provider.a2a.send({
					grantId: current.id,
					channelId: conn.channelId,
					agentId: targetAgent,
					params: p,
					trust: ownerTrusted ? "owner" : "untrusted",
					filesAllowed: ownerFiles,
					onStatus: (ev) => {
						if (!channel.isClosed) channel.notify("a2a.status", ev);
					},
					onArtifact: (ev) => {
						if (!channel.isClosed) channel.notify("a2a.artifact", ev);
					},
					signal,
				});
			}
			if (method === "a2a.get") {
				if (!shareRoleCanChat(current.role)) {
					throw new PeerError("forbidden", "this shared conversation is read-only");
				}
				if (!this.provider?.a2a) {
					throw new PeerError("internal", "a2a is not configured");
				}
				const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
				return this.provider.a2a.get(current.id, p);
			}
			if (method === "a2a.cancel") {
				if (!shareRoleCanChat(current.role)) {
					throw new PeerError("forbidden", "this shared conversation is read-only");
				}
				if (!this.provider?.a2a) {
					throw new PeerError("internal", "a2a is not configured");
				}
				const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
				return this.provider.a2a.cancel(current.id, p);
			}
			if (method === "a2a.artifact_read") {
				const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
				const boardAccess = this.boardAccessOf(current.id);
				const ownerTrusted = boardAccess === "owner";
				const limit = ownerTrusted
					? DEFAULT_A2A_ARTIFACT_OWNER_READ_RATE
					: boardAccess === "collaborator"
						? DEFAULT_A2A_ARTIFACT_COLLABORATOR_READ_RATE
						: DEFAULT_A2A_ARTIFACT_GUEST_READ_RATE;
				const rate = this.rateLimiter.consume(`a2a-art:${current.id}`, limit);
				if (!rate.ok) {
					throw new PeerError("rate_limited", "artifact download rate limit exceeded; try again later");
				}
				if (current.target?.kind === "board") {
					const boards = this.provider?.boards;
					if (!boards) throw new PeerError("internal", "room board is unavailable on host");
					const targetBoard = boards.find(
						current.target.scope,
						current.agent,
						current.target.scope === "local" ? current.session : "",
						current.target.board,
					);
					if (!targetBoard) throw new PeerError("forbidden", "target board is unavailable");
					const artifactId = typeof p.artifactId === "string" ? p.artifactId.trim() : "";
					if (!artifactId) throw new PeerError("bad_request", "artifactId is required");
					// Strictly confine standalone board artifact reads to artifacts actually attached on the target board.
					const boardHasArtifact = boards
						.items(targetBoard.id)
						.some((it) => Array.isArray(it.artifacts) && it.artifacts.some((a) => a.id === artifactId));
					if (!boardHasArtifact) {
						throw new PeerError("forbidden", `artifact "${artifactId}" is not attached to this shared board`);
					}
					const targetAccess =
						current.target.scope === "agent"
							? { agentBoards: [{ agent: current.agent, board: current.target.board }] }
							: { conversation: { agent: current.agent, session: current.session } };
					return readArtifactChunk(this.artifacts, p, targetAccess);
				}
				const exposedAgentBoards =
					boardAccess !== "none"
						? this.exposedBoardsOf(current.agent, current.session).map((board) => ({ agent: current.agent, board }))
						: undefined;
				const roomAccess = {
					conversation: { agent: current.agent, session: current.session },
					...(exposedAgentBoards?.length ? { agentBoards: exposedAgentBoards } : {}),
				};
				if (this.provider?.a2a?.readArtifactChunk) {
					try {
						return this.provider.a2a.readArtifactChunk(current.id, p);
					} catch (err) {
						if (!(err instanceof PeerError) || err.code !== "forbidden") throw err;
					}
				}
				return readArtifactChunk(this.artifacts, p, roomAccess);
			}
			if (
				method === "a2a.artifact_upload_begin" ||
				method === "a2a.artifact_upload_chunk" ||
				method === "a2a.artifact_upload_commit"
			) {
				const boardAccess = this.boardAccessOf(current.id);
				if (boardAccess !== "owner" && boardAccess !== "collaborator") {
					throw new PeerError("forbidden", "chunked board artifact uploads require collaborator access or owner-peer trust");
				}
				const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
				if (method === "a2a.artifact_upload_begin") {
					const boards = this.provider?.boards;
					if (!boards) throw new PeerError("internal", "room board is unavailable on host");
					const rawBoard = p.board !== undefined && p.board !== null && String(p.board).trim() !== "" ? String(p.board).trim() : "";
					let wantedName = "";
					if (rawBoard) {
						try {
							wantedName = boardName(rawBoard);
						} catch (e) {
							throw new PeerError("bad_request", e instanceof Error ? e.message : "invalid board name");
						}
					}
					const scopeHint: "local" | "agent" | undefined =
						p.scope === "local" || p.scope === "agent" ? p.scope : undefined;
					let targetScope: ArtifactScope;
					if (current.target?.kind === "board") {
						if (wantedName && wantedName !== current.target.board) {
							throw new PeerError("forbidden", `board "${wantedName}" is not part of this share`);
						}
						if (scopeHint && scopeHint !== current.target.scope) {
							throw new PeerError("forbidden", `board scope "${scopeHint}" is not part of this share`);
						}
						const found = boards.find(
							current.target.scope,
							current.agent,
							current.target.scope === "local" ? current.session : "",
							current.target.board,
						);
						if (!found) throw new PeerError("forbidden", "target board is not available");
						targetScope =
							current.target.scope === "agent"
								? { kind: "agent-board", agent: current.agent, board: current.target.board, fromPeer: current.device }
								: { kind: "conversation", agent: current.agent, session: current.session, fromPeer: current.device };
					} else {
						const exposedSet = new Set(this.exposedBoardsOf(current.agent, current.session));
						const localBoard =
							scopeHint !== "agent" ? boards.find("local", current.agent, current.session, wantedName) : undefined;
						if (localBoard || (!wantedName && scopeHint !== "agent")) {
							targetScope = {
								kind: "conversation",
								agent: current.agent,
								session: current.session,
								fromPeer: current.device,
							};
						} else if (wantedName && exposedSet.has(wantedName) && boards.find("agent", current.agent, "", wantedName)) {
							targetScope = {
								kind: "agent-board",
								agent: current.agent,
								board: wantedName,
								fromPeer: current.device,
							};
						} else if (boardAccess === "owner" && scopeHint !== "agent") {
							targetScope = {
								kind: "conversation",
								agent: current.agent,
								session: current.session,
								fromPeer: current.device,
							};
						} else {
							throw new PeerError(
								"forbidden",
								wantedName ? `board "${wantedName}" is not exposed to collaborators` : "target board is not available",
							);
						}
					}
					return this.artifactUploads.begin(current.id, p, {
						scope: targetScope,
						maxBytes: MAX_SHARED_BOARD_ARTIFACT_BYTES,
					});
				}
				if (method === "a2a.artifact_upload_chunk") {
					const limit =
						boardAccess === "owner"
							? DEFAULT_A2A_ARTIFACT_OWNER_READ_RATE
							: DEFAULT_A2A_ARTIFACT_COLLABORATOR_WRITE_RATE;
					const rate = this.rateLimiter.consume(`a2a-art-write:${current.id}`, limit);
					if (!rate.ok) {
						throw new PeerError("rate_limited", "artifact upload rate limit exceeded; try again later");
					}
					return this.artifactUploads.chunk(current.id, p);
				}
				return this.artifactUploads.commit(current.id, p);
			}
			if (method === "a2a.bundle") {
				if (!this.provider?.a2a) {
					throw new PeerError("internal", "a2a is not configured");
				}
				const rate = this.rateLimiter.consume(`a2a-bundle:${current.id}`, DEFAULT_A2A_BUNDLE_RATE);
				if (!rate.ok) {
					throw new PeerError("rate_limited", "a2a bundle rate limit exceeded; try again later");
				}
				const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
				const targetAgent = typeof p.agent === "string" && p.agent.trim() ? p.agent.trim() : current.agent;
				const hostIds = this.roomAgents(current.agent, current.session)
					.filter((a) => a.owner === "host")
					.map((a) => a.id);
				if (!hostIds.includes(targetAgent)) {
					throw new PeerError("forbidden", `agent "${targetAgent}" is not in this shared room`);
				}
				return await this.provider.a2a.exportBundle(targetAgent);
			}
			if (method === "share.board_list" || method === "share.board_read" || method === "share.board_mutate" || method === "share.board_release") {
				const boards = this.provider?.boards;
				if (!boards) {
					throw new PeerError("internal", "room board is unavailable on host");
				}
				const boardAccess = this.boardAccessOf(current.id);
				if (boardAccess === "none") {
					throw new PeerError("forbidden", "distributed room boards require collaborator access or owner-peer trust");
				}
				if ((method === "share.board_mutate" || method === "share.board_release") && boardAccess === "viewer") {
					throw new PeerError("forbidden", "this shared board is read-only");
				}
				const isOwnerBoard = boardAccess === "owner";
				const targetBoardSpec = current.target?.kind === "board" ? current.target : undefined;
				const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
				let payloadBytes = 0;
				try {
					payloadBytes = Buffer.byteLength(JSON.stringify(p), "utf8");
				} catch {
					throw new PeerError("bad_request", "invalid room board payload");
				}
				if (payloadBytes > MAX_A2A_PAYLOAD_BYTES) {
					throw new PeerError("bad_request", `room board payload exceeds ${MAX_A2A_PAYLOAD_BYTES} byte limit`);
				}
				const rate = this.rateLimiter.consume(`room-board:${current.id}`, DEFAULT_ROOM_BOARD_RATE);
				if (!rate.ok) {
					throw new PeerError("rate_limited", "room board rate limit exceeded; try again later");
				}
				const redact = this.provider?.redact;
				const scrub = (s: string) => (redact ? redact(s) : s);
				const roomConv = { agent: current.agent, session: current.session };
				const exposedNames = targetBoardSpec
					? targetBoardSpec.scope === "agent"
						? [targetBoardSpec.board]
						: []
					: this.exposedBoardsOf(current.agent, current.session);
				const exposedAgentBoards = exposedNames.map((board) => ({ agent: current.agent, board }));
				const hasRoomArtifact = (aid: string) =>
					targetBoardSpec?.scope === "agent"
						? this.artifacts.canRead(aid, { agentBoards: exposedAgentBoards })
						: this.artifacts.canRead(aid, { conversation: roomConv, agentBoards: exposedAgentBoards });
				const cleanItem = (it: BoardItem) => sanitizeRoomBoardItem(it, scrub, hasRoomArtifact);
				const resolveRoomArtifactIds = (raw: unknown, targetBoard?: Board): BoardArtifactRef[] | undefined => {
					if (raw === undefined || raw === null) return undefined;
					if (!Array.isArray(raw)) throw new PeerError("bad_request", "artifactIds must be an array of artifact IDs");
					if (!raw.length) return undefined;
					if (raw.length > MAX_BOARD_ITEM_ARTIFACTS) {
						throw new PeerError("bad_request", `at most ${MAX_BOARD_ITEM_ARTIFACTS} artifacts per board item`);
					}
					const allowedBoards =
						targetBoard?.scope === "agent"
							? [{ agent: current.agent, board: targetBoard.name }]
							: undefined;
					const refs: BoardArtifactRef[] = [];
					const seen = new Set<string>();
					for (const entry of raw) {
						if (typeof entry !== "string") throw new PeerError("bad_request", "invalid artifact id");
						const aid = entry.trim();
						if (!ARTIFACT_ID_RE.test(aid)) throw new PeerError("bad_request", `invalid artifact id "${aid}"`);
						if (seen.has(aid)) continue;
						const canReadArtifact =
							targetBoardSpec?.scope === "agent"
								? this.artifacts.canRead(aid, { agentBoards: allowedBoards })
								: this.artifacts.canRead(aid, {
										conversation: roomConv,
										...(allowedBoards ? { agentBoards: allowedBoards } : {}),
									});
						if (!canReadArtifact) {
							throw new PeerError("forbidden", `artifact "${aid}" is not available in this shared room`);
						}
						const rec = this.artifacts.get(aid);
						if (!rec) throw new PeerError("forbidden", `artifact "${aid}" is not available in this shared room`);
						seen.add(aid);
						const fromAgent =
							(rec.scope.kind === "conversation" || rec.scope.kind === "agent-board") && rec.scope.fromAgent
								? rec.scope.fromAgent
								: undefined;
						const fromPeer =
							(rec.scope.kind === "conversation" || rec.scope.kind === "agent-board") && rec.scope.fromPeer
								? rec.scope.fromPeer
								: undefined;
						refs.push({
							id: rec.id,
							name: rec.name,
							mediaType: rec.mediaType,
							bytes: rec.bytes,
							sha256: rec.sha256,
							...(fromAgent ? { fromAgent } : {}),
							...(fromPeer ? { fromPeer } : {}),
						});
					}
					return normalizeBoardArtifacts(refs);
				};
				const resolveActor = (): { agentId: string; actor: string } => {
					const aid = typeof p.agentId === "string" ? p.agentId.trim() : "";
					if (!aid || !GUEST_AGENT_ID_RE.test(aid)) throw new PeerError("bad_request", "valid agentId required");
					return { agentId: aid, actor: `${aid}:${current.device}` };
				};
				const cleanTainted = typeof p.tainted === "string" && p.tainted.trim() ? p.tainted.trim().slice(0, 120) : undefined;
				const writeTrust: "owner" | "untrusted" = isOwnerBoard ? "owner" : "untrusted";
				const writeTainted: string | undefined = isOwnerBoard ? cleanTainted : `from collaborator (${current.device})`;
				const writeUntrusted = !isOwnerBoard;
				const hasBoardParam = p.board !== undefined && p.board !== null && String(p.board).trim() !== "";
				const scopeHint: "local" | "agent" | undefined =
					p.scope === "local" || p.scope === "agent" ? p.scope : undefined;
				const exposedSet = new Set(exposedNames);
				const parseRoomBoardName = (raw: unknown): string => {
					if (raw === undefined || raw === null || String(raw).trim() === "") return "";
					try {
						return boardName(raw);
					} catch (e) {
						throw new PeerError("bad_request", e instanceof Error ? e.message : "invalid board name");
					}
				};
				const isRoomBoard = (b: Board | undefined): b is Board => {
					if (!b || b.agent !== current.agent) return false;
					if (targetBoardSpec) {
						return (
							b.scope === targetBoardSpec.scope &&
							b.name === targetBoardSpec.board &&
							(targetBoardSpec.scope === "agent" || b.session === current.session)
						);
					}
					return Boolean(
						(b.scope === "local" && b.session === current.session) ||
							(b.scope === "agent" && b.name.length > 0 && exposedSet.has(b.name)),
					);
				};
				const findAccessibleBoard = (wantedName: string, scope?: "local" | "agent"): Board | undefined => {
					if (targetBoardSpec) {
						if (hasBoardParam && wantedName !== targetBoardSpec.board) return undefined;
						if (scope && scope !== targetBoardSpec.scope) return undefined;
						return boards.find(
							targetBoardSpec.scope,
							current.agent,
							targetBoardSpec.scope === "local" ? current.session : "",
							targetBoardSpec.board,
						);
					}
					if (scope === "agent") {
						return wantedName && exposedSet.has(wantedName) ? boards.find("agent", current.agent, "", wantedName) : undefined;
					}
					if (scope === "local") {
						return boards.find("local", current.agent, current.session, wantedName);
					}
					const localBoard = boards.find("local", current.agent, current.session, wantedName);
					if (localBoard) return localBoard;
					if (wantedName && exposedSet.has(wantedName)) {
						return boards.find("agent", current.agent, "", wantedName);
					}
					return undefined;
				};
				const requireRoomBoardItem = (rawId: unknown, expectedBoardId?: number, expectedBoardName?: string) => {
					const id = Number(rawId);
					if (!Number.isInteger(id) || id <= 0) throw new PeerError("bad_request", "valid item id required");
					const item = boards.item(id);
					const roomBoard = item ? boards.get(item.board) : undefined;
					if (!item || !isRoomBoard(roomBoard)) {
						throw new PeerError("forbidden", `item #${id} is not on this room's boards`);
					}
					if (expectedBoardId !== undefined && item.board !== expectedBoardId) {
						throw new PeerError("bad_request", `item #${id} belongs to another board in this room`);
					}
					if (expectedBoardName !== undefined && roomBoard.name !== expectedBoardName) {
						throw new PeerError("forbidden", `item #${id} is not on board "${expectedBoardName}"`);
					}
					return { roomBoard, item };
				};

				if (method === "share.board_list") {
					if (typeof p.agentId === "string" && p.agentId.trim()) resolveActor();
					return {
						boards: targetBoardSpec
							? this.listTargetBoardBriefs(current.agent, current.session, targetBoardSpec)
							: this.listRoomBoardBriefs(current.agent, current.session),
					} satisfies RoomBoardListResponse;
				}

				if (method === "share.board_read") {
					if (typeof p.agentId === "string" && p.agentId.trim()) resolveActor();
					const wantedName = parseRoomBoardName(p.board);
					if (p.id !== undefined) {
						const { roomBoard, item } = requireRoomBoardItem(p.id, undefined, hasBoardParam ? wantedName : undefined);
						const about = item.kind === "task" ? boards.items(roomBoard.id, { about: item.id }).map(cleanItem) : [];
						return {
							boardId: roomBoard.id,
							boardName: roomBoard.name,
							boardScope: roomBoard.scope === "agent" ? "agent" : "local",
							counts: boards.counts(roomBoard.id),
							items: [],
							item: cleanItem(item),
							about,
						} satisfies RoomBoardReadResponse;
					}
					if (targetBoardSpec) {
						if ((hasBoardParam && wantedName !== targetBoardSpec.board) || (scopeHint && scopeHint !== targetBoardSpec.scope)) {
							throw new PeerError("forbidden", `this share is scoped strictly to board "${targetBoardSpec.board}"`);
						}
					}
					const roomBoard = findAccessibleBoard(wantedName, scopeHint);
					if (!roomBoard) {
						return { counts: { open: 0, taken: 0, done: 0, failed: 0, blocked: 0, notes: 0 }, items: [] } satisfies RoomBoardReadResponse;
					}
					return {
						boardId: roomBoard.id,
						boardName: roomBoard.name,
						boardScope: roomBoard.scope === "agent" ? "agent" : "local",
						counts: boards.counts(roomBoard.id),
						items: boards.items(roomBoard.id).map(cleanItem),
					} satisfies RoomBoardReadResponse;
				}

				if (method === "share.board_release") {
					return { released: this.releaseRemoteBoardRun(current.id, p.runKey) };
				}

				// share.board_mutate: single dispatcher for all board writes & leases
				const op = typeof p.op === "string" ? p.op : "";
				if (op === "post") {
					const actor =
						typeof p.agentId === "string" && p.agentId.trim()
							? resolveActor().actor
							: isOwnerBoard
								? "owner"
								: current.device;
					const kind = p.kind === "task" || p.kind === "note" ? p.kind : undefined;
					if (!kind) throw new PeerError("bad_request", 'kind must be "task" or "note"');
					const text = typeof p.text === "string" ? p.text : "";
					if (!text.trim()) throw new PeerError("bad_request", "text required");
					if (!isOwnerBoard && p.create === true) {
						throw new PeerError("forbidden", "collaborators cannot create boards");
					}
					const wantedName = parseRoomBoardName(p.board);
					const existing = findAccessibleBoard(wantedName, scopeHint);
					if (!existing) {
						if (!isOwnerBoard) {
							throw new PeerError("forbidden", wantedName ? `board "${wantedName}" is not exposed to collaborators` : "collaborators cannot create boards");
						}
						if (wantedName && p.create !== true) {
							throw new PeerError("bad_request", `board "${wantedName}" does not exist in this room yet`);
						}
					}
					let roomBoard: Board;
					try {
						roomBoard = existing ?? boards.ensure("local", current.agent, current.session, wantedName);
					} catch (e) {
						throw new PeerError("bad_request", e instanceof Error ? e.message : String(e));
					}
					const after = Array.isArray(p.after) ? p.after.map(Number).filter((n) => Number.isInteger(n) && n > 0) : undefined;
					if (after?.length) for (const dep of after) requireRoomBoardItem(dep, roomBoard.id);
					const about = p.about !== undefined ? requireRoomBoardItem(p.about, roomBoard.id).item.id : undefined;
					const artifacts = resolveRoomArtifactIds(p.artifactIds, roomBoard);
					try {
						const item = boards.post(roomBoard, {
							kind,
							text: scrub(text),
							after,
							about,
							artifacts,
							by: actor,
							trust: writeTrust,
							tainted: writeTainted,
						});
						return { item: cleanItem(item), boardName: roomBoard.name, ...(!existing ? { created: true } : {}) } satisfies RoomBoardPostResponse;
					} catch (e) {
						throw new PeerError("bad_request", e instanceof Error ? e.message : String(e));
					}
				}
				if (op === "claim") {
					const { actor } = resolveActor();
					const runNum = this.remoteBoardRunOf(current, p.runKey);
					const wantedName = parseRoomBoardName(p.board);
					let roomBoard: Board | undefined;
					let taskId: number | undefined;
					if (p.id !== undefined) {
						const resolved = requireRoomBoardItem(p.id, undefined, hasBoardParam ? wantedName : undefined);
						roomBoard = resolved.roomBoard;
						taskId = resolved.item.id;
					} else {
						roomBoard = findAccessibleBoard(wantedName, scopeHint);
						if (!roomBoard) {
							return { boardMissing: true, reason: wantedName ? `there is no board "${wantedName}" in this room` : "no task on this board is ready to be taken" } satisfies RoomBoardClaimResponse;
						}
					}
					const got = boards.claim(roomBoard, { id: taskId, holder: actor, run: runNum });
					if (typeof got === "string") return { boardName: roomBoard.name, reason: got } satisfies RoomBoardClaimResponse;
					return { item: cleanItem(got), boardName: roomBoard.name, about: boards.items(roomBoard.id, { about: got.id }).map(cleanItem) } satisfies RoomBoardClaimResponse;
				}
				if (op === "progress") {
					resolveActor();
					const runNum = this.remoteBoardRunOf(current, p.runKey);
					const { item } = requireRoomBoardItem(p.id);
					try {
						const updated = boards.setProgress(item.id, normalizeProgress(p.progress), {
							run: runNum,
							tainted: writeTainted,
							untrusted: writeUntrusted,
						});
						return { item: cleanItem(updated) } satisfies RoomBoardItemResponse;
					} catch (e) {
						throw new PeerError("bad_request", e instanceof Error ? e.message : String(e));
					}
				}
				if (op === "done") {
					resolveActor();
					const runNum = this.remoteBoardRunOf(current, p.runKey);
					const { roomBoard, item } = requireRoomBoardItem(p.id);
					const outcome = p.outcome === "done" || p.outcome === "failed" || p.outcome === "blocked" || p.outcome === "open" ? p.outcome : "done";
					try {
						if (outcome === "open") {
							if (Array.isArray(p.artifactIds) && p.artifactIds.length) {
								throw new PeerError("bad_request", "artifacts cannot be attached when reopening a task");
							}
							return { item: cleanItem(boards.reopen(item.id, { run: runNum })) } satisfies RoomBoardItemResponse;
						}
						const resultText = typeof p.result === "string" ? p.result.trim() : "";
						if (!resultText) throw new PeerError("bad_request", "result required");
						const artifacts = resolveRoomArtifactIds(p.artifactIds, roomBoard);
						const settled = boards.settle(item.id, outcome, scrub(resultText), {
							run: runNum,
							artifacts,
							tainted: writeTainted,
							untrusted: writeUntrusted,
						});
						return { item: cleanItem(settled) } satisfies RoomBoardItemResponse;
					} catch (e) {
						if (e instanceof PeerError) throw e;
						throw new PeerError("bad_request", e instanceof Error ? e.message : String(e));
					}
				}
				if (op === "answer") {
					const actor =
						typeof p.agentId === "string" && p.agentId.trim()
							? resolveActor().actor
							: isOwnerBoard
								? "owner"
								: current.device;
					const { roomBoard, item } = requireRoomBoardItem(p.id);
					if (item.kind !== "task") throw new PeerError("bad_request", `#${item.id} is a note, not a task`);
					if (item.state !== "blocked") throw new PeerError("bad_request", `task #${item.id} is ${item.state}, it waits for no answer`);
					const text = typeof p.text === "string" ? p.text.trim() : "";
					if (!text) throw new PeerError("bad_request", "answer text required");
					const safeText = scrub(text);
					const answered = boards.answer(item.id, safeText, { by: actor, trust: writeTrust, tainted: writeTainted });
					const alsoOpened: number[] = [];
					const notedTasks: number[] = [];
					if (p.all === true) {
						for (const t of boards.items(roomBoard.id, { kind: "task" })) {
							if (t.id === item.id) continue;
							if (t.state === "blocked") {
								boards.answer(t.id, safeText, { by: actor, trust: writeTrust, tainted: writeTainted });
								alsoOpened.push(t.id);
							} else if (t.state === "open" || t.state === "taken") {
								notedTasks.push(t.id);
							}
						}
						if (notedTasks.length) {
							boards.post(roomBoard, {
								kind: "note",
								text: safeText,
								data: { tasks: notedTasks, ...(item.result ? { question: item.result.slice(0, 600), of: item.id } : {}) },
								by: actor,
								trust: writeTrust,
								tainted: writeTainted,
							});
						}
					}
					return { item: cleanItem(answered), alsoOpened, notedTasks } satisfies RoomBoardAnswerResponse;
				}
				if (op === "remove") {
					if (!isOwnerBoard) {
						throw new PeerError("forbidden", "collaborators cannot remove boards or items");
					}
					if (typeof p.agentId === "string" && p.agentId.trim()) resolveActor();
					const wantedName = parseRoomBoardName(p.board);
					if (p.id !== undefined) {
						const { roomBoard, item } = requireRoomBoardItem(p.id, undefined, hasBoardParam ? wantedName : undefined);
						if (roomBoard.scope !== "local") {
							throw new PeerError("forbidden", "exposed agent-scoped boards cannot be removed remotely");
						}
						const removed = this.provider?.boardAct ? (this.provider.boardAct(item.id, "remove"), true) : boards.removeItem(item.id);
						return { removed, boardId: roomBoard.id, boardName: roomBoard.name, item: cleanItem(item) } satisfies RoomBoardRemoveResponse;
					}
					const roomBoard = boards.find("local", current.agent, current.session, wantedName);
					if (!roomBoard) return { removed: false } satisfies RoomBoardRemoveResponse;
					const counts = boards.counts(roomBoard.id);
					const removed = this.provider?.boardRemove ? this.provider.boardRemove(roomBoard.id) : boards.remove(roomBoard.id);
					return { removed, boardId: roomBoard.id, boardName: roomBoard.name, counts } satisfies RoomBoardRemoveResponse;
				}
				if (op === "act") {
					if (typeof p.agentId === "string" && p.agentId.trim()) resolveActor();
					const { item } = requireRoomBoardItem(p.id);
					const action = p.action === "reopen" || p.action === "answer" || p.action === "done" || p.action === "remove" ? p.action : undefined;
					if (!action) throw new PeerError("bad_request", 'action must be "reopen", "answer", "done", or "remove"');
					if (!isOwnerBoard && action !== "answer") {
						throw new PeerError("forbidden", "collaborators can only answer blocked tasks");
					}
					const rawText = typeof p.text === "string" ? scrub(p.text) : undefined;
					try {
						if (!isOwnerBoard) {
							if (item.kind !== "task") throw new Error("that is a note: it cannot be answered");
							if (item.state !== "blocked") throw new Error(`task #${item.id} is ${item.state}, it waits for no answer`);
							if (!rawText?.trim()) throw new Error("give the answer");
							boards.answer(item.id, rawText, { by: current.device, trust: "untrusted", tainted: writeTainted });
						} else if (this.provider?.boardAct) {
							this.provider.boardAct(item.id, action, rawText);
						} else if (action === "remove") {
							boards.removeItem(item.id);
						} else if (item.kind !== "task") {
							throw new Error("that is a note: it can only be removed");
						} else if (action === "reopen") {
							boards.reopen(item.id);
						} else if (action === "answer") {
							if (!rawText?.trim()) throw new Error("give the answer");
							boards.answer(item.id, rawText, { by: "owner", trust: "owner" });
						} else if (action === "done") {
							boards.settle(item.id, "done", rawText?.trim() || "settled by the owner");
						}
						return { ok: true };
					} catch (e) {
						throw new PeerError("bad_request", e instanceof Error ? e.message : String(e));
					}
				}
				throw new PeerError("bad_request", `unknown room board op "${op}"`);
			}
			throw new PeerError("forbidden", `method "${method}" is not allowed on a shared conversation channel`);
		}, (method, params) => {
			const current = this.grants.get(grant.id);
			if (!current) return;
			if (method === "a2a.status" || method === "a2a.artifact") {
				this.handleGuestA2ANotification(current.id, method, params);
				return;
			}
			if (method === "share.board_release") {
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : undefined;
				this.releaseRemoteBoardRun(current.id, p?.runKey);
				return;
			}
			handlePresence(current, method, params);
		});

		conn.channel = channel;

		let set = this.liveByGrant.get(grant.id);
		if (!set) {
			set = new Set();
			this.liveByGrant.set(grant.id, set);
		}
		set.add(conn);
		this.clearRemoteBoardDisconnectTimer(grant.id);
		this.recoverPendingGuestA2ATasks(grant.id, channel);

		// Stream live conversation events ONLY for full conversation shares (never for standalone surface shares).
		if (this.bus && !grant.target) {
			conn.unsubBus = this.bus.subscribe("agent/#", (ev) => {
				if (channel.isClosed) return;
				const projected = sanitizeGuestLiveEvent(ev, { agent: conn.agent, session: conn.session }, this.provider?.redact, {
					resolveWorkspace: resolveWorkspace(),
					wsMedia: conn.wsMedia,
				});
				if (!projected) return;
				for (const ref of projected.mediaRefs) conn.allowedMedia.add(ref);
				if (projected.event.kind === "started") {
					// Add any task-attached image and share media refs from the newly created task record.
					const task = this.provider?.transcript(projected.event.taskId)?.task;
					if (task && task.agent === conn.agent && task.session === conn.session) {
						const refs: string[] = [];
						if (Array.isArray(task.meta?.images)) {
							for (let idx = 0; idx < task.meta.images.length; idx++) refs.push(`task:${task.id}:${idx}`);
						}
						if (Array.isArray(task.meta?.shareMedia)) {
							for (const ref of task.meta.shareMedia) {
								if (typeof ref === "string" && ref.startsWith("share:") && SHARE_MEDIA_FILE_RE.test(ref.slice("share:".length))) {
									refs.push(ref);
								}
							}
						}
						for (const r of refs) conn.allowedMedia.add(r);
						if (refs.length) projected.event.images = refs;
					}
				}
				channel.notify("share.event", projected.event);
			});
		}

		if (grant.broughtAgents?.length) this.notifyAgentsChanged(grant.agent, grant.session);
		else this.emitChanged(grant.agent, grant.session);

		channel.onClose(() => {
			try {
				this.provider?.a2a?.cancelChannel(conn.channelId);
			} catch {}
			conn.unsubBus?.();
			conn.unsubBus = undefined;
			const cur = this.liveByGrant.get(grant.id);
			if (cur) {
				cur.delete(conn);
				if (cur.size === 0) this.liveByGrant.delete(grant.id);
			}
			const g = this.grants.get(grant.id);
			if (!this.liveByGrant.has(grant.id) && this.hasRemoteBoardLeasesForGrant(grant.id)) {
				const access = g ? this.boardAccessOf(g.id) : "none";
				if (!g || (access !== "owner" && access !== "collaborator")) {
					this.releaseRemoteBoardGrant(grant.id);
				} else if (!this.remoteBoardDisconnectTimers.has(grant.id)) {
					const cancel = this.scheduleGrace(() => {
						this.remoteBoardDisconnectTimers.delete(grant.id);
						if (!this.liveByGrant.has(grant.id)) {
							this.releaseRemoteBoardGrant(grant.id);
						}
					}, REMOTE_BOARD_LEASE_GRACE_MS);
					this.remoteBoardDisconnectTimers.set(grant.id, cancel);
				}
			}
			if (g) {
				g.lastSeenAt = this.now();
				this.save();
				if (!g.target) {
					handlePresence(g, "share.typing", { active: false, name: g.device });
					for (const ba of g.broughtAgents ?? []) {
						this.setRoomAgentWorking(g.agent, g.session, { agentId: ba.id, ownerName: g.device, grantId: g.id, active: false });
					}
				}
				if (g.broughtAgents?.length) this.notifyAgentsChanged(g.agent, g.session);
				else this.emitChanged(g.agent, g.session);
			}
		});

		return channel;
	}

	private resolveAllowedMedia(
		grant: ShareGrantRecord,
		ref: string,
		conn?: ActiveGuestConnection,
	): { mime: string; bytes: Buffer } | undefined {
		if (!this.provider) return undefined;
		if (ref.startsWith("tool:")) {
			const id = ref.slice("tool:".length);
			if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) return undefined;
			return this.provider.toolImage(id);
		}
		if (ref.startsWith("task:")) {
			const m = /^task:(\d+):(\d+)$/.exec(ref);
			if (!m) return undefined;
			const taskId = Number(m[1]);
			const idx = Number(m[2]);
			// Double-check task belongs to the granted (agent, session).
			const t = this.provider.transcript(taskId);
			if (!t || t.task.agent !== grant.agent || t.task.session !== grant.session) return undefined;
			return this.provider.taskImage(taskId, idx);
		}
		if (ref.startsWith("share:")) {
			const file = ref.slice("share:".length);
			return this.readShareMedia(file);
		}
		if (ref.startsWith("ws:") && conn) {
			const entry = conn.wsMedia.get(ref);
			if (!entry) return undefined;
			const pic = this.provider.workspaceMedia?.(entry.agent, entry.file, entry.session);
			return pic ? { mime: pic.mime, bytes: pic.bytes } : undefined;
		}
		return undefined;
	}

	private closeGrantConnections(grantId: string): void {
		const set = this.liveByGrant.get(grantId);
		if (!set) return;
		this.liveByGrant.delete(grantId);
		for (const conn of set) {
			conn.unsubBus?.();
			conn.unsubBus = undefined;
			conn.channel.notify("share.revoked", { id: grantId });
			conn.channel.close();
		}
	}

	stop(): void {
		this.artifactUploads.stop();
		for (const grantId of new Set([...this.pendingGuestA2ATasks.values()].map((p) => p.grantId))) {
			this.rejectPendingGuestA2ATasks(grantId, new PeerError("offline", "share manager stopped"));
		}
		for (const grantId of new Set([...this.remoteBoardRunMeta.values()].map((m) => m.grantId))) {
			this.releaseRemoteBoardGrant(grantId);
		}
		for (const cancel of this.remoteBoardDisconnectTimers.values()) cancel();
		this.remoteBoardDisconnectTimers.clear();
		for (const [grantId, set] of [...this.liveByGrant]) {
			try {
				this.provider?.a2a?.cancelGrant(grantId);
			} catch {}
			for (const conn of set) {
				conn.unsubBus?.();
				conn.unsubBus = undefined;
				conn.channel.close();
			}
		}
		this.liveByGrant.clear();
	}
}
