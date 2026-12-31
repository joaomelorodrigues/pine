// Caller-side manager for redeemed Pine live shared rooms (<dataDir>/shares/remote.json, mode 0600).
//
// Strictly isolated from `peers.json` (Settings > Pair stays your own machines only).
// Owns:
// - Redeeming live reference links (`#share=` or `pine://live#`) over WebRTC P2P
// - Reconnecting with saved Ed25519 grants (`shareGrantId`), caching snapshots for offline read
// - Forwarding live `share.event`, `share.meta`, and `share.revoked` notifications to the daemon Bus
// - Routing `share.post` (guest room messages), `share.ask` (asking room agents), `share.agent_join` /
//   `share.post_agent` (bringing your own local agents into the room), and reverse `guest.ask`
//   (answering room questions addressed to agents you brought into that room, strictly sandboxed)
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import {
	DEFAULT_A2A_ARTIFACT_OWNER_READ_RATE,
	extractA2AFileParts,
	MAX_SHARED_BOARD_ARTIFACT_BYTES,
	pullArtifactFromChannel,
	pushArtifactToChannel,
} from "./a2a-artifacts.ts";
import {
	ARTIFACT_ID_RE,
	ArtifactStore,
	type ConversationArtifactMeta,
	requiresLargeArtifactApproval,
	sanitizeArtifactMetaList,
	type StagedArtifactRecord,
} from "./artifacts.ts";
import {
	type A2AAgentCard,
	type A2ABundleResponse,
	type A2ACardResponse,
	type A2ASendRequest,
	type A2ASendResponse,
	type A2ATask,
	type A2ATaskArtifactUpdateEvent,
	type A2ATaskStatusUpdateEvent,
	cardSupportsRoomChat,
	DEFAULT_A2A_SEND_RATE,
	extractA2ATaskText,
	MAX_A2A_PAYLOAD_BYTES,
	parseA2ASendParams,
	PINE_A2A_ROOM_CHAT_EXTENSION_URI,
	type ShareA2AProvider,
} from "./a2a-webrtc.ts";
import { type BoardItem, type BoardProgress, type Counts, normalizeBoardArtifacts } from "./boards.ts";
import {
	extractMentionedHandles,
	formatHotRoomInstruction,
	isShareRole,
	parseLiveShareLink,
	type RoomAgentInfo,
	sanitizeShareTarget,
	SHARE_MEDIA_PREFIX,
	type SharePresenceEvent,
	type ShareRole,
	shareRoleCanBoard,
	shareRoleCanChat,
	shareRoleCanInteract,
	type ShareTarget,
} from "./live-links.ts";
import type {
	CanvasDoc,
	CanvasHtmlEdit,
	CanvasSessionState,
	CanvasStateOp,
	CanvasUpdateEvent,
	SharedDesignPin,
	SharedDesignSnapshot,
	SurfaceCursor,
} from "./canvas.ts";
import { authenticateChannel, PeerChannel, PeerError, type PeerIdentity, RateLimiter } from "./peer-protocol.ts";
import { dialWebRtcPeer } from "./peer-transport.ts";
import {
	applyGuestStreamEvent,
	cleanDeviceName,
	DEFAULT_SHARE_AMBIENT_RATE,
	DEFAULT_SHARE_ASK_RATE,
	extractShareMediaRefsFromText,
	type GuestShareInfo,
	type GuestSnapshot,
	type GuestStreamEvent,
	MAX_SHARE_MEDIA_BYTES,
	MAX_SHARE_MESSAGE_BYTES,
	type RoomBoardAnswerResponse,
	type RoomBoardClaimResponse,
	type RoomBoardItemResponse,
	type RoomBoardListResponse,
	type RoomBoardPostResponse,
	type RoomBoardReadResponse,
	type RoomBoardRemoveResponse,
	type RoomBoardUpdateEvent,
	type ShareAgentMeta,
	sniffShareMedia,
} from "./shares.ts";
import { silent } from "./silent.ts";
import type { Bus } from "./store.ts";
import type { ImageRef } from "./types.ts";
import { errText, type Logger } from "./util.ts";

const MARKDOWN_MEDIA_RE = /!\[([^\]\r\n]*)\]\(([^)\s]+)((?:\s+"[^"]*")?)\)/g;
const MAX_MEDIA_UPLOADS_PER_TURN = 4;
const MAX_ROOM_CONTEXT_IMAGES = 3;
const MAX_ROOM_CONTEXT_IMAGE_BYTES = 4 * 1024 * 1024;
const RASTER_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const REMOTE_MEDIA_CACHE_MAX_ITEMS = 8;
const REMOTE_MEDIA_CACHE_MAX_BYTES = 60 * 1024 * 1024;

export interface RemoteShareRecord {
	id: string;
	role: ShareRole;
	/** Optional standalone surface target (undefined = full conversation share). */
	target?: ShareTarget;
	grantId: string;
	service: string;
	hostPeerId: string;
	hostPublicKey: string;
	hostName: string;
	remoteAgent: string;
	remoteSession: string;
	title: string;
	agentMeta?: ShareAgentMeta;
	/** Local agents this Pine has explicitly introduced into this shared chat room. */
	broughtAgents?: string[];
	/** Host-declared flag indicating every chat grant in this room belongs to a paired `trust: "owner"` peer (verified locally too). */
	ownerRoom?: boolean;
	/** Host-declared flag indicating THIS grant belongs to a paired `trust: "owner"` peer (verified locally too). */
	ownerPeer?: boolean;
	/** Host-declared list of `scope: "agent"` boards explicitly exposed in this shared room. */
	exposedBoards?: string[];
	addedAt: number;
	lastSeenAt: number;
	revoked?: boolean;
	lastSnapshot?: GuestSnapshot;
}

export interface RemoteShareSummary {
	id: string;
	role: ShareRole;
	target?: ShareTarget;
	grantId: string;
	hostPeerId: string;
	hostName: string;
	remoteAgent: string;
	remoteSession: string;
	title: string;
	agentMeta?: ShareAgentMeta;
	broughtAgents?: string[];
	/** True only when both host and local peer-trust verify every room chat grant is a paired `trust: "owner"` peer. */
	ownerRoom?: boolean;
	/** True when both host and local peer-trust verify THIS grant is a paired `trust: "owner"` peer. */
	ownerPeer?: boolean;
	/** Effective board access level for this remote share. */
	boardAccess?: "owner" | "collaborator" | "viewer" | "none";
	/** `scope: "agent"` boards exposed in this room by the host. */
	exposedBoards?: string[];
	addedAt: number;
	lastSeenAt: number;
	online: boolean;
	revoked?: boolean;
	snapshot?: GuestSnapshot;
}

export interface CachedRemoteBoard {
	boardId: number;
	boardName: string;
	boardScope: "local" | "agent";
	counts: Counts;
	items: BoardItem[];
	cachedAt: number;
}

export interface TakeOverBoardResult {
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
}

export interface RemoteShareProvider {
	hasAgent(agent: string): boolean;
	canSee?(agent: string): boolean;
	agentMeta?(agent: string): ShareAgentMeta | undefined;
	redact?(text: string): string;
	/** Read a safe media file strictly confined to `agent`'s own workspace/designs/session folder for upload to a shared room. */
	readAgentMedia?(agent: string, file: string, session?: string): { mime: string; ext: string; bytes: Buffer } | undefined;
	/** Read a tool-returned image (`data/media/tool/<id>`) produced by a local agent turn so it can be uploaded into a shared room. */
	readToolImage?(id: string): { mime: string; bytes: Buffer } | undefined;
	/** Run an isolated sandboxed `~u` reply for a local agent that this guest explicitly brought into a shared room. */
	askLocalAgentSandboxed?(opts: {
		agent: string;
		roomId: string;
		hostName: string;
		text: string;
		from: string;
		roomContext?: string;
		roomInstruction?: string;
		images?: ImageRef[];
		ambient?: boolean;
		onSpoke?: () => void;
		signal: AbortSignal;
	}): Promise<{ answer: string; taskId: number; silent?: boolean }>;
	/** Run the local owner's own agent on their machine (with owner trust & approvals) for a room turn. */
	runLocalAgentInRoom?(opts: {
		shareId: string;
		hostName: string;
		roomTitle: string;
		agent: string;
		text: string;
		snapshot?: GuestSnapshot;
		roomInstruction?: string;
		images?: ImageRef[];
		ambient?: boolean;
		onSpoke?: () => void;
	}): Promise<{ answer: string; taskId: number; silent?: boolean; toolImages?: string[] }>;
	/** Called when the owner leaves a remote live room so internal backing sessions can be removed immediately. */
	onLeft?(shareId: string): void;
	/** Optional opt-in A2A v1.0 over WebRTC PeerChannel handler for guest-brought room agents. */
	a2a?: ShareA2AProvider;
	/** Verify whether the Ed25519-authenticated host `peerId` is a locally paired `trust: "owner"`, `approval: "auto"` peer allowed to invoke `agentId`. */
	peerTrust?(peerId: string, agentId?: string): { owner: boolean; peerName?: string; files?: boolean };
	/** Prompt the owner for approval when a file transfer exceeds the auto threshold (256 MiB/file or 512 MiB/batch). */
	approveLargeArtifact?(opts: {
		direction: "send" | "receive";
		peerName: string;
		agentId?: string;
		files: { filename: string; bytes: number }[];
		totalBytes: number;
		reason: string;
	}): Promise<boolean>;
	/** Materialize verified staged room artifacts into a local agent's workspace (`inbox/from-.../`). */
	materializeArtifactsForAgent?(opts: {
		agentId: string;
		fromLabel: string;
		files: { name: string; path: string }[];
		signal?: AbortSignal;
	}): Promise<{ dir: string; files: string[] }>;
	/** Fork a remote board snapshot (online handoff or offline cache) into a new local host conversation + collaborator share link. */
	createTakeOverHost?(opts: {
		sourceTitle: string;
		sourceHostName: string;
		boardName: string;
		agent?: string;
		items: BoardItem[];
		artifactFiles: Map<string, { path: string; name: string; mediaType: string; bytes: number; sha256: string }>;
		offline: boolean;
	}): Promise<TakeOverBoardResult>;
}

interface RemoteShareStoreFile {
	version: 1;
	displayName?: string;
	shares: RemoteShareRecord[];
}

export type RemoteShareDialer = (service: string, targetPeerId: string, label: string) => Promise<Duplex>;

export const MAX_REMOTE_SHARES = 100;

function atomicWrite(file: string, content: string, mode = 0o600): void {
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
	fs.writeFileSync(tmp, content, { mode });
	fs.renameSync(tmp, file);
}

function defaultGuestName(): string {
	try {
		const user = os.userInfo().username;
		if (user && user !== "root" && user !== "dev" && user !== "user") return cleanDeviceName(user);
	} catch {}
	return cleanDeviceName(os.hostname().replace(/\.local$/i, ""));
}

export class RemoteShareManager {
	private dir: string;
	private file: string;
	private identity: PeerIdentity;
	private bus?: Bus;
	private log?: Logger;
	private now: () => number;
	private dial: RemoteShareDialer;
	private provider?: RemoteShareProvider;
	private rateLimiter: RateLimiter;

	private shares = new Map<string, RemoteShareRecord>();
	private live = new Map<string, PeerChannel>();
	private connecting = new Map<string, Promise<PeerChannel>>();
	private a2aCardCache = new Map<string, { cards: A2AAgentCard[]; refreshedAt: number }>();
	private a2aArtifactRefs = new Map<string, Map<string, ConversationArtifactMeta>>();
	private mediaCache = new Map<string, { mime: string; bytes: Buffer }>();
	private mediaCacheBytes = 0;
	private mediaInFlight = new Map<string, Promise<{ mime: string; bytes: Buffer }>>();
	readonly artifacts: ArtifactStore;
	private artifactInFlight = new Map<string, Promise<StagedArtifactRecord>>();
	private materializedArtifacts = new Set<string>();
	private activeBoardRuns = new Map<string, Set<string>>();
	private claimedItemShares = new Map<string, Map<number, string>>();
	private boardCacheDir: string;
	private boardCache = new Map<string, Map<string, CachedRemoteBoard>>();
	private boardCacheRefresh = new Map<string, ReturnType<typeof setTimeout>>();
	private guestDisplayName: string;

	constructor(opts: {
		dataDir: string;
		identity: PeerIdentity;
		bus?: Bus;
		log?: Logger;
		now?: () => number;
		dial?: RemoteShareDialer;
		provider?: RemoteShareProvider;
		artifacts?: ArtifactStore;
	}) {
		this.dir = path.join(opts.dataDir, "shares");
		this.file = path.join(this.dir, "remote.json");
		this.boardCacheDir = path.join(this.dir, "board-cache");
		this.identity = opts.identity;
		this.bus = opts.bus;
		this.log = opts.log;
		this.now = opts.now ?? (() => Date.now());
		this.dial = opts.dial ?? ((service, peerId, label) => dialWebRtcPeer(service, peerId, label));
		this.provider = opts.provider;
		this.rateLimiter = new RateLimiter(this.now);
		this.artifacts = opts.artifacts ?? new ArtifactStore({ dir: path.join(this.dir, "remote-artifacts"), now: this.now });
		this.guestDisplayName = defaultGuestName();
		this.load();
	}

	setProvider(provider: RemoteShareProvider): void {
		this.provider = provider;
	}

	setDialer(dial: RemoteShareDialer): void {
		this.dial = dial;
	}

	private load(): void {
		if (!fs.existsSync(this.file)) return;
		try {
			const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as Partial<RemoteShareStoreFile>;
			if (parsed.version !== 1) return;
			if (typeof parsed.displayName === "string" && parsed.displayName.trim()) {
				this.guestDisplayName = cleanDeviceName(parsed.displayName);
			}
			for (const s of parsed.shares ?? []) {
				if (
					s &&
					typeof s.id === "string" &&
					typeof s.grantId === "string" &&
					typeof s.service === "string" &&
					typeof s.hostPeerId === "string" &&
					typeof s.hostPublicKey === "string" &&
					typeof s.remoteAgent === "string" &&
					isShareRole(s.role)
				) {
					const broughtAgents = Array.isArray(s.broughtAgents)
						? s.broughtAgents.filter((a): a is string => typeof a === "string" && a.length > 0)
						: undefined;
					const target = sanitizeShareTarget(s.target);
					this.shares.set(s.id, {
						...s,
						role: s.role,
						...(target ? { target } : { target: undefined }),
						hostName: cleanDeviceName(s.hostName),
						remoteSession: typeof s.remoteSession === "string" ? s.remoteSession : "",
						title: typeof s.title === "string" && s.title ? s.title : s.remoteAgent,
						...(broughtAgents?.length ? { broughtAgents } : {}),
					});
				}
			}
		} catch (err) {
			this.log?.warn(`could not read ${this.file}: ${errText(err)}`);
		}
	}

	private save(): void {
		const data: RemoteShareStoreFile = {
			version: 1,
			displayName: this.guestDisplayName,
			shares: [...this.shares.values()],
		};
		atomicWrite(this.file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
	}

	private emitChanged(id?: string): void {
		this.bus?.publish("pine/remote-shares", { ...(id ? { id } : {}) }, { source: "shares", persist: false });
	}

	displayName(): string {
		return this.guestDisplayName;
	}

	setDisplayName(raw: string): string {
		const clean = cleanDeviceName(raw);
		this.guestDisplayName = clean;
		this.save();
		this.emitChanged();
		return clean;
	}

	isOnline(id: string): boolean {
		const ch = this.live.get(id);
		return Boolean(ch && !ch.isClosed);
	}

	private toSummary(rec: RemoteShareRecord, includeSnapshot = false): RemoteShareSummary {
		const boardAccess = this.boardAccessOf(rec.id);
		return {
			id: rec.id,
			role: rec.role,
			...(rec.target ? { target: rec.target } : {}),
			grantId: rec.grantId,
			hostPeerId: rec.hostPeerId,
			hostName: rec.hostName,
			remoteAgent: rec.remoteAgent,
			remoteSession: rec.remoteSession,
			title: rec.title,
			...(rec.agentMeta ? { agentMeta: rec.agentMeta } : {}),
			...(rec.broughtAgents?.length ? { broughtAgents: rec.broughtAgents } : {}),
			...(this.isOwnerPeerHost(rec.id) ? { ownerRoom: true } : {}),
			...(this.isOwnerPeerBoardHost(rec.id) ? { ownerPeer: true } : {}),
			...(boardAccess !== "none" ? { boardAccess } : {}),
			...(rec.exposedBoards?.length ? { exposedBoards: rec.exposedBoards } : {}),
			addedAt: rec.addedAt,
			lastSeenAt: rec.lastSeenAt,
			online: this.isOnline(rec.id),
			...(rec.revoked ? { revoked: true } : {}),
			...(includeSnapshot && rec.lastSnapshot ? { snapshot: rec.lastSnapshot } : {}),
		};
	}

	list(): RemoteShareSummary[] {
		return [...this.shares.values()]
			.sort((a, b) => b.lastSeenAt - a.lastSeenAt)
			.map((r) => this.toSummary(r, false));
	}

	get(id: string): RemoteShareSummary | undefined {
		const rec = this.shares.get(id);
		return rec ? this.toSummary(rec, true) : undefined;
	}

	/** Redeem a live reference link over WebRTC P2P and persist the scoped remote grant. */
	async redeem(
		link: string,
		opts: { displayName?: string } = {},
	): Promise<RemoteShareSummary> {
		const parsed = parseLiveShareLink(link);
		if (!parsed) throw new PeerError("bad_request", "not a valid live reference link");
		if (parsed.peerId === this.identity.peerId) {
			throw new PeerError("bad_request", "cannot join your own live reference on the same Pine");
		}
		if (this.shares.size >= MAX_REMOTE_SHARES && ![...this.shares.values()].some((r) => r.hostPeerId === parsed.peerId)) {
			throw new PeerError("bad_request", `at most ${MAX_REMOTE_SHARES} active live references`);
		}
		if (opts.displayName?.trim()) {
			this.guestDisplayName = cleanDeviceName(opts.displayName);
		}

		const stream = await this.dial(parsed.service, parsed.peerId, parsed.peerId.slice(0, 8));
		let channel: PeerChannel | undefined;
		try {
			const auth = await authenticateChannel(
				stream,
				this.identity,
				(remote) => {
					if (remote.peerId !== parsed.peerId) {
						throw new PeerError("forbidden", "host peer id mismatch");
					}
					return remote;
				},
				{
					purpose: "share",
					shareSecret: parsed.secret,
					device: this.guestDisplayName,
				},
			);

			const idRef = { id: `live-${crypto.randomBytes(6).toString("base64url")}` };
			channel = this.createChannel(idRef, stream, auth.reader);

			let info: GuestShareInfo | undefined;
			try {
				info = await channel.call<GuestShareInfo>("share.info");
			} catch {
				// Older daemon supporting only read-only `share.snapshot`.
			}
			const snapshot = await channel.call<GuestSnapshot>("share.snapshot");
			const rawRole = info?.role ?? snapshot.role;
			const role: ShareRole = isShareRole(rawRole) ? rawRole : "viewer";
			const grantId = info?.shareId || snapshot.shareId;
			if (!grantId) throw new PeerError("internal", "host returned no share grant id");

			const t = this.now();
			const existing = [...this.shares.values()].find((r) => r.hostPeerId === parsed.peerId && r.grantId === grantId);
			if (!existing && this.shares.size >= MAX_REMOTE_SHARES) {
				throw new PeerError("bad_request", `at most ${MAX_REMOTE_SHARES} active live references`);
			}
			if (existing) {
				idRef.id = existing.id;
				const prev = this.live.get(existing.id);
				if (prev && prev !== channel) prev.close();
			}
			const id = existing ? existing.id : idRef.id;
			const target = sanitizeShareTarget(info?.target ?? snapshot.target);
			const rec: RemoteShareRecord = {
				id,
				role,
				...(target ? { target } : {}),
				grantId,
				service: parsed.service,
				hostPeerId: parsed.peerId,
				hostPublicKey: auth.publicKey,
				hostName: cleanDeviceName(info?.hostName ?? snapshot.hostName),
				remoteAgent: info?.agent?.id ?? snapshot.agent.id,
				remoteSession: info?.session ?? snapshot.session,
				title: info?.title || snapshot.title || snapshot.agent.id,
				agentMeta: info?.agent ?? snapshot.agent,
				...(existing?.broughtAgents?.length ? { broughtAgents: existing.broughtAgents } : {}),
				...(typeof info?.ownerRoom === "boolean" ? { ownerRoom: info.ownerRoom } : {}),
				...(typeof info?.ownerPeer === "boolean" ? { ownerPeer: info.ownerPeer } : {}),
				...(Array.isArray(info?.exposedBoards) && info.exposedBoards.length
					? { exposedBoards: info.exposedBoards.filter((b): b is string => typeof b === "string" && b.length > 0) }
					: {}),
				addedAt: existing ? existing.addedAt : t,
				lastSeenAt: t,
				lastSnapshot: snapshot,
			};
			this.shares.set(id, rec);
			this.live.set(id, channel);
			this.save();
			this.emitChanged(id);
			if (existing && shareRoleCanChat(rec.role) && rec.broughtAgents?.length) {
				for (const agentId of rec.broughtAgents) {
					if (this.provider && !this.provider.hasAgent(agentId)) continue;
					const meta = this.provider?.agentMeta?.(agentId);
					void channel
						.call("share.agent_join", {
							agent: agentId,
							...(meta?.color ? { color: meta.color } : {}),
							...(meta?.initials ? { initials: meta.initials } : {}),
							...(meta?.description ? { description: meta.description } : {}),
						})
						.catch(() => {});
				}
			}
			return this.toSummary(rec, true);
		} catch (err) {
			if (channel) channel.close();
			else stream.destroy();
			throw err;
		}
	}

	/** Ensure an active P2P channel to a saved remote share, reconnecting with its saved Ed25519 grant if offline. */
	async connect(id: string): Promise<RemoteShareSummary> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (rec.revoked) throw new PeerError("forbidden", "access to this live reference was revoked by the host");
		const existing = this.live.get(id);
		if (existing && !existing.isClosed) {
			try {
				const snapshot = await existing.call<GuestSnapshot>("share.snapshot");
				rec.lastSnapshot = snapshot;
				rec.lastSeenAt = this.now();
				this.save();
				return this.toSummary(rec, true);
			} catch (err) {
				existing.close();
				if (this.live.get(id) === existing) this.live.delete(id);
				if (rec.revoked || (err instanceof PeerError && err.code === "forbidden" && err.message === "share_revoked")) {
					rec.revoked = true;
					this.save();
					this.emitChanged(id);
					throw new PeerError("forbidden", "access to this live reference was revoked by the host");
				}
			}
		}

		const channel = await this.ensureChannel(rec);
		try {
			try {
				const info = await channel.call<GuestShareInfo>("share.info");
				if (isShareRole(info?.role)) rec.role = info.role;
				const nextTarget = sanitizeShareTarget(info?.target);
				if (nextTarget) rec.target = nextTarget;
				if (typeof info?.ownerRoom === "boolean") rec.ownerRoom = info.ownerRoom;
				if (typeof info?.ownerPeer === "boolean") rec.ownerPeer = info.ownerPeer;
				rec.exposedBoards =
					Array.isArray(info?.exposedBoards) && info.exposedBoards.length
						? info.exposedBoards.filter((b): b is string => typeof b === "string" && b.length > 0)
						: undefined;
			} catch {}
			const snapshot = await channel.call<GuestSnapshot>("share.snapshot");
			rec.lastSnapshot = snapshot;
			rec.lastSeenAt = this.now();
			if (snapshot.title) rec.title = snapshot.title;
			if (isShareRole(snapshot.role)) rec.role = snapshot.role;
			const snapTarget = sanitizeShareTarget(snapshot.target);
			if (snapTarget) rec.target = snapTarget;
			this.save();
		} catch {}
		this.emitChanged(id);
		return this.toSummary(rec, true);
	}

	private async ensureChannel(rec: RemoteShareRecord): Promise<PeerChannel> {
		const existing = this.live.get(rec.id);
		if (existing && !existing.isClosed) return existing;
		if (rec.revoked) throw new PeerError("forbidden", "access to this live reference was revoked by the host");
		const inflight = this.connecting.get(rec.id);
		if (inflight) return inflight;

		const p = (async () => {
			const stream = await this.dial(rec.service, rec.hostPeerId, rec.hostName);
			try {
				const auth = await authenticateChannel(
					stream,
					this.identity,
					(remote) => {
						if (remote.peerId !== rec.hostPeerId || remote.publicKey !== rec.hostPublicKey) {
							throw new PeerError("forbidden", "host identity key mismatch");
						}
						return remote;
					},
					{
						purpose: "share",
						shareGrantId: rec.grantId,
						device: this.guestDisplayName,
					},
				);
				const channel = this.createChannel(rec.id, stream, auth.reader);
				this.live.set(rec.id, channel);
				rec.lastSeenAt = this.now();
				this.save();
				this.emitChanged(rec.id);
				// Re-announce any local agents already introduced to this room so the host refreshes metadata/online state.
				if (shareRoleCanChat(rec.role) && rec.broughtAgents?.length) {
					for (const agentId of rec.broughtAgents) {
						if (this.provider && !this.provider.hasAgent(agentId)) continue;
						const meta = this.provider?.agentMeta?.(agentId);
						void channel
							.call("share.agent_join", {
								agent: agentId,
								...(meta?.color ? { color: meta.color } : {}),
								...(meta?.initials ? { initials: meta.initials } : {}),
								...(meta?.description ? { description: meta.description } : {}),
							})
							.catch(() => {});
					}
				}
				return channel;
			} catch (err) {
				stream.destroy();
				if (err instanceof PeerError && err.code === "forbidden" && err.message === "share_revoked") {
					rec.revoked = true;
					this.save();
					this.emitChanged(rec.id);
				}
				throw err;
			} finally {
				this.connecting.delete(rec.id);
			}
		})();

		this.connecting.set(rec.id, p);
		return p;
	}

	/** Whether the remote room is verified owner-peer-only both by the host daemon and our local Ed25519 peer config. */
	isOwnerPeerHost(shareId: string, agentId?: string): boolean {
		const rec = this.shares.get(shareId);
		if (!rec || rec.revoked || rec.target || !shareRoleCanChat(rec.role) || rec.ownerRoom !== true) return false;
		return Boolean(this.provider?.peerTrust?.(rec.hostPeerId, agentId)?.owner);
	}

	/** Whether this specific grant is verified as an owner-peer grant (per-grant board trust, survives collaborator presence). */
	isOwnerPeerBoardHost(shareId: string, agentId?: string): boolean {
		const rec = this.shares.get(shareId);
		if (!rec || rec.revoked || rec.target || !shareRoleCanChat(rec.role)) return false;
		if (rec.ownerPeer !== true && rec.ownerRoom !== true) return false;
		return Boolean(this.provider?.peerTrust?.(rec.hostPeerId, agentId)?.owner);
	}

	/** Effective board access level for this remote share: owner peer, collaborator, viewer (standalone board), or none. */
	boardAccessOf(shareId: string, agentId?: string): "owner" | "collaborator" | "viewer" | "none" {
		const rec = this.shares.get(shareId);
		if (!rec || rec.revoked) return "none";
		if (rec.target) {
			if (rec.target.kind !== "board") return "none";
			return rec.role === "collaborator" ? "collaborator" : "viewer";
		}
		if (this.isOwnerPeerBoardHost(shareId, agentId)) return "owner";
		if (shareRoleCanBoard(rec.role)) return "collaborator";
		return "none";
	}

	/** Whether this remote share permits distributed board writes (owner peer OR collaborator). */
	canCollaborateBoard(shareId: string, agentId?: string): boolean {
		const access = this.boardAccessOf(shareId, agentId);
		return access === "owner" || access === "collaborator";
	}

	/** Whether this remote owner-peer room allows automatic workspace file transfers (`trust: "owner"` + `peer.files: true`). */
	isOwnerPeerFilesAllowed(shareId: string, agentId?: string): boolean {
		const rec = this.shares.get(shareId);
		if (!rec || rec.revoked || !shareRoleCanChat(rec.role) || rec.ownerRoom !== true) return false;
		const trust = this.provider?.peerTrust?.(rec.hostPeerId, agentId);
		return Boolean(trust?.owner && trust?.files);
	}

	private createChannel(idRef: string | { id: string }, stream: Duplex, reader: import("./peer-protocol.ts").FrameReader): PeerChannel {
		const idOf = () => (typeof idRef === "string" ? idRef : idRef.id);
		const channelId = crypto.randomUUID();
		const notifyHost = (shareId: string, methodName: string, payload: unknown) => {
			const liveCh = this.live.get(shareId);
			const target = liveCh && !liveCh.isClosed ? liveCh : !channel.isClosed ? channel : undefined;
			target?.notify(methodName, payload);
		};
		const channel = new PeerChannel(
			stream,
			reader,
			async (method, params, signal) => {
				const id = idOf();
				const rec = this.shares.get(id);
				const grantKey = `remote-share:${id}`;

				if (method === "a2a.card") {
					if (!rec || rec.revoked || !shareRoleCanChat(rec.role)) {
						throw new PeerError("forbidden", "this shared room does not accept agent questions");
					}
					const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
					const requested = typeof p.agent === "string" && p.agent.trim() ? p.agent.trim() : undefined;
					const broughtIds = rec.broughtAgents ?? [];
					if (requested) {
						if (!broughtIds.includes(requested)) {
							throw new PeerError("forbidden", `agent "${requested}" has not joined this shared room`);
						}
						const card = this.provider?.a2a?.agentCard(requested);
						if (!card) {
							throw new PeerError("forbidden", `agent "${requested}" does not expose A2A`);
						}
						return { card, cards: [card] };
					}
					const cards: A2AAgentCard[] = [];
					if (this.provider?.a2a) {
						for (const aid of broughtIds) {
							const card = this.provider.a2a.agentCard(aid);
							if (card) cards.push(card);
						}
					}
					return { cards };
				}

				if (method === "a2a.get") {
					if (!rec || rec.revoked || !shareRoleCanChat(rec.role)) {
						throw new PeerError("forbidden", "this shared room does not accept agent questions");
					}
					if (!this.provider?.a2a) throw new PeerError("internal", "a2a is not configured");
					const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
					return this.provider.a2a.get(grantKey, p);
				}

				if (method === "a2a.cancel") {
					if (!rec || rec.revoked || !shareRoleCanChat(rec.role)) {
						throw new PeerError("forbidden", "this shared room does not accept agent questions");
					}
					if (!this.provider?.a2a) throw new PeerError("internal", "a2a is not configured");
					const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
					return this.provider.a2a.cancel(grantKey, p);
				}

				if (method === "a2a.artifact_read") {
					if (!rec || rec.revoked || !shareRoleCanChat(rec.role)) {
						throw new PeerError("forbidden", "this shared room does not allow artifact reads");
					}
					if (!this.isOwnerPeerFilesAllowed(id)) {
						throw new PeerError("forbidden", "artifact transfer requires an owner-peer room with file handoff enabled");
					}
					if (!this.provider?.a2a?.readArtifactChunk) throw new PeerError("internal", "a2a artifact read is not configured");
					const rate = this.rateLimiter.consume(`guest-artifact-read:${id}`, DEFAULT_A2A_ARTIFACT_OWNER_READ_RATE);
					if (!rate.ok) {
						throw new PeerError("rate_limited", "artifact read rate limit exceeded; try again later");
					}
					const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
					return this.provider.a2a.readArtifactChunk(grantKey, p);
				}

				if (method === "a2a.send") {
					if (!rec || rec.revoked || !shareRoleCanChat(rec.role)) {
						throw new PeerError("forbidden", "this shared room does not accept agent questions");
					}
					if (!this.provider?.a2a) throw new PeerError("internal", "a2a is not configured");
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
					const agentId = typeof p.agent === "string" ? p.agent.trim() : "";
					if (!agentId || !rec.broughtAgents?.includes(agentId)) {
						throw new PeerError("forbidden", `agent "${agentId}" has not joined this shared room`);
					}
					if (!this.provider.hasAgent(agentId)) {
						throw new PeerError("forbidden", `agent "${agentId}" is not available`);
					}
					if (!this.provider.a2a.agentCard(agentId)) {
						throw new PeerError("forbidden", `agent "${agentId}" does not expose A2A`);
					}
					const parsed = parseA2ASendParams(p);
					if ("error" in parsed) {
						throw new PeerError("bad_request", parsed.error);
					}
					const rawMeta =
						p.metadata && typeof p.metadata === "object" && !Array.isArray(p.metadata)
							? (p.metadata as Record<string, unknown>)[PINE_A2A_ROOM_CHAT_EXTENSION_URI]
							: undefined;
					const extObj = rawMeta && typeof rawMeta === "object" && !Array.isArray(rawMeta)
						? (rawMeta as Record<string, unknown>)
						: undefined;
					const isAmbient = Boolean(extObj?.ambient);
					const rateKey = isAmbient ? `guest-ambient:${id}` : `guest-a2a:${id}`;
					const rateLimit = isAmbient ? DEFAULT_SHARE_AMBIENT_RATE : DEFAULT_A2A_SEND_RATE;
					const rate = this.rateLimiter.consume(rateKey, rateLimit);
					if (!rate.ok) {
						throw new PeerError("rate_limited", "a2a rate limit exceeded; try again later");
					}
					const from =
						typeof extObj?.guestName === "string" && extObj.guestName.trim()
							? cleanDeviceName(extObj.guestName)
							: rec.hostName;
					const roomContext =
						typeof extObj?.roomContext === "string" && extObj.roomContext.trim()
							? extObj.roomContext.slice(-4000)
							: undefined;
					const roomInstruction =
						typeof extObj?.roomInstruction === "string" && extObj.roomInstruction.trim()
							? extObj.roomInstruction.slice(0, 2400)
							: undefined;
					const rawMediaRefs = Array.isArray(extObj?.mediaRefs)
						? extObj.mediaRefs.filter((r): r is string => typeof r === "string" && r.length > 0 && r.length <= 160).slice(0, MAX_ROOM_CONTEXT_IMAGES)
						: [];
					const images =
						rawMediaRefs.length && this.provider.canSee?.(agentId)
							? await this.fetchRoomImages(channel, rawMediaRefs)
							: [];
					const ownerTrusted = this.isOwnerPeerHost(id, agentId);
					const filesAllowed = this.isOwnerPeerFilesAllowed(id, agentId);
					let handedNote: string | undefined;
					if (filesAllowed && this.provider.materializeArtifactsForAgent) {
						const incomingRefs = sanitizeArtifactMetaList(extObj?.artifactRefs).filter(
							(a) => !this.materializedArtifacts.has(`${id}\0${agentId}\0${a.id}`),
						);
						if (incomingRefs.length > 0) {
							const check = requiresLargeArtifactApproval(incomingRefs.map((a) => ({ bytes: a.bytes })));
							let approved = !check.exceedsHardCap;
							if (approved && check.needsApproval) {
								approved = Boolean(
									await this.provider.approveLargeArtifact?.({
										direction: "receive",
										peerName: rec.hostName,
										agentId,
										files: incomingRefs.map((a) => ({ filename: a.name, bytes: a.bytes })),
										totalBytes: check.totalBytes,
										reason: "large room file transfer",
									}),
								);
							}
							if (approved) {
								const stagedFiles: { artifactId: string; name: string; path: string }[] = [];
								for (const ref of incomingRefs) {
									try {
										const pulled = await this.pullArtifactFromHostChannel(id, channel, ref, signal);
										stagedFiles.push({ artifactId: ref.id, name: ref.name, path: this.artifacts.blobPath(pulled.id) });
									} catch (err) {
										this.log?.warn("remote-share.artifact-pull", { shareId: id, artifactId: ref.id, error: errText(err) });
									}
								}
								if (stagedFiles.length > 0) {
									try {
										const placed = await this.provider.materializeArtifactsForAgent({
											agentId,
											fromLabel: `${rec.remoteAgent}-${rec.hostName}`,
											files: stagedFiles.map((f) => ({ name: f.name, path: f.path })),
											signal,
										});
										for (const f of stagedFiles) {
											this.materializedArtifacts.add(`${id}\0${agentId}\0${f.artifactId}`);
										}
										if (placed.files.length > 0) {
											handedNote = `[Files from ${rec.hostName} saved to ${placed.dir}/: ${placed.files.join(", ")}]`;
										}
									} catch (err) {
										this.log?.warn("remote-share.artifact-materialize", { shareId: id, agentId, error: errText(err) });
									}
								}
							}
						}
					}
					const ownerInstructions: string[] = [];
					if (roomInstruction) ownerInstructions.push(roomInstruction);
					if (ownerTrusted) {
						ownerInstructions.push(
							`Owner-peer room boards: this room shares 0..N synchronized local boards hosted by ${rec.hostName} (unnamed default @board plus named @board:<name> boards; @board:<name>#<id> or @board#<id> refers to an item). Use boards, board_read, board_post (scope: "local" for new named room boards), board_claim, board_progress, board_done, board_answer, or board_remove.`,
						);
					}
					if (filesAllowed) {
						ownerInstructions.push(
							`Owner-peer room files: use give_files with paths in your workspace to hand files (including large videos/archives) directly back to this shared room.`,
						);
					}
					const effectiveInstruction = ownerInstructions.length ? ownerInstructions.join("\n") : undefined;
					let markedWorking = false;
					const setWorking = (active: boolean) => {
						if (active) {
							if (markedWorking) return;
							markedWorking = true;
							notifyHost(id, "share.agent_working", { agent: agentId, active: true });
						} else if (markedWorking) {
							markedWorking = false;
							notifyHost(id, "share.agent_working", { agent: agentId, active: false });
						}
					};
					if (!isAmbient) setWorking(true);
					try {
						return await this.provider.a2a.send({
							grantId: grantKey,
							channelId,
							agentId,
							params: p,
							trust: ownerTrusted ? "owner" : "untrusted",
							keepAliveOnChannelClose: ownerTrusted && parsed.returnImmediately,
							filesAllowed,
							...(extObj || ownerTrusted || handedNote
								? {
										room: {
											guestName: from,
											...(roomContext ? { roomContext } : {}),
											...(effectiveInstruction ? { roomInstruction: effectiveInstruction } : {}),
											...(images.length ? { images } : {}),
											...(ownerTrusted ? { remoteShareId: id } : {}),
											...(handedNote ? { handedNote } : {}),
										},
									}
								: {}),
							onStatus: (ev) => notifyHost(id, "a2a.status", ev),
							onArtifact: (ev) => notifyHost(id, "a2a.artifact", ev),
							onSettled: () => setWorking(false),
							signal,
						});
					} catch (err) {
						setWorking(false);
						throw err;
					}
				}

				if (method !== "guest.ask") {
					throw new PeerError("forbidden", `method "${method}" is not allowed on a guest room channel`);
				}
				if (!rec || rec.revoked || !shareRoleCanChat(rec.role)) {
					throw new PeerError("forbidden", "this shared room does not accept agent questions");
				}
				if (!this.provider?.askLocalAgentSandboxed) {
					throw new PeerError("internal", "sandboxed agent replies are not configured");
				}
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const agentId = typeof p.agent === "string" ? p.agent.trim() : "";
				if (!agentId || !rec.broughtAgents?.includes(agentId)) {
					throw new PeerError("forbidden", `agent "${agentId}" has not joined this shared room`);
				}
				if (!this.provider.hasAgent(agentId)) {
					throw new PeerError("forbidden", `agent "${agentId}" is not available`);
				}
				const rawText = typeof p.text === "string" ? p.text.trim() : "";
				if (!rawText) throw new PeerError("bad_request", "message text is required");
				if (Buffer.byteLength(rawText, "utf8") > MAX_SHARE_MESSAGE_BYTES) {
					throw new PeerError("bad_request", `message exceeds ${MAX_SHARE_MESSAGE_BYTES} byte limit`);
				}
				const isAmbient = Boolean(p.ambient);
				const rateKey = isAmbient ? `guest-ambient:${id}` : `guest-ask:${id}`;
				const rateLimit = isAmbient ? DEFAULT_SHARE_AMBIENT_RATE : DEFAULT_SHARE_ASK_RATE;
				const rate = this.rateLimiter.consume(rateKey, rateLimit);
				if (!rate.ok) {
					if (isAmbient) return { silent: true, answer: "", agent: agentId };
					throw new PeerError("rate_limited", "rate limit exceeded; try again later");
				}
				const from = typeof p.from === "string" && p.from.trim() ? cleanDeviceName(p.from) : rec.hostName;
				const roomContext = typeof p.context === "string" && p.context.trim() ? p.context.slice(-4000) : undefined;
				const roomInstruction = typeof p.instruction === "string" && p.instruction.trim() ? p.instruction.slice(0, 2400) : undefined;
				const rawMediaRefs = Array.isArray(p.mediaRefs)
					? p.mediaRefs.filter((r): r is string => typeof r === "string" && r.length > 0 && r.length <= 160).slice(0, MAX_ROOM_CONTEXT_IMAGES)
					: [];
				const images =
					rawMediaRefs.length && this.provider.canSee?.(agentId)
						? await this.fetchRoomImages(channel, rawMediaRefs)
						: [];
				let markedWorking = false;
				const markWorking = () => {
					if (markedWorking || channel.isClosed) return;
					markedWorking = true;
					channel.notify("share.agent_working", { agent: agentId, active: true });
				};
				if (!isAmbient) markWorking();
				try {
					const res = await this.provider.askLocalAgentSandboxed({
						agent: agentId,
						roomId: id,
						hostName: rec.hostName,
						text: rawText,
						from,
						...(roomContext ? { roomContext } : {}),
						...(roomInstruction ? { roomInstruction } : {}),
						...(images.length ? { images } : {}),
						...(isAmbient ? { ambient: true, onSpoke: markWorking } : {}),
						signal,
					});
					const agentMeta = this.provider.agentMeta?.(agentId) ?? { id: agentId };
					if (res.silent || silent(res.answer) || (isAmbient && !res.answer.trim())) {
						return { silent: true, answer: "", agent: agentId, agentMeta };
					}
					const redacted = this.provider.redact ? this.provider.redact(res.answer) : res.answer;
					const answer = await this.uploadAnswerMedia(redacted, agentId, undefined, channel);
					return { answer, agent: agentId, agentMeta };
				} finally {
					if (markedWorking && !channel.isClosed) {
						channel.notify("share.agent_working", { agent: agentId, active: false });
					}
				}
			},
			(method, params) => {
				const id = idOf();
				const rec = this.shares.get(id);
				if (!rec) return;
				if (method === "share.revoked") {
					rec.revoked = true;
					rec.ownerRoom = false;
					rec.ownerPeer = false;
					try {
						this.provider?.a2a?.cancelGrant(`remote-share:${id}`);
					} catch {}
					this.artifacts.revokeRemoteShare(id);
					this.clearMaterializedArtifacts(id);
					this.a2aArtifactRefs.delete(id);
					this.activeBoardRuns.delete(id);
					this.deleteBoardCache(id);
					this.save();
					this.bus?.publish("pine/remote-share-event", { id, kind: "revoked" }, { source: "shares", persist: false });
					this.emitChanged(id);
					channel.close();
					return;
				}
				if (method === "share.meta" && params && typeof params === "object") {
					const m = params as Record<string, unknown>;
					const title = typeof m.title === "string" && m.title ? m.title : undefined;
					const agents = Array.isArray(m.agents) ? (m.agents as RoomAgentInfo[]) : undefined;
					const role = isShareRole(m.role) ? m.role : undefined;
					const exposedBoards = Array.isArray(m.exposedBoards)
						? m.exposedBoards.filter((b): b is string => typeof b === "string" && b.length > 0)
						: undefined;
					if (title) rec.title = title;
					if (typeof m.agent === "string" && m.agent) rec.remoteAgent = m.agent;
					if (typeof m.session === "string") rec.remoteSession = m.session;
					if (role) rec.role = role;
					if (typeof m.ownerRoom === "boolean") rec.ownerRoom = m.ownerRoom;
					if (typeof m.ownerPeer === "boolean") rec.ownerPeer = m.ownerPeer;
					if (exposedBoards !== undefined) {
						rec.exposedBoards = exposedBoards.length ? exposedBoards : undefined;
					}
					if (!shareRoleCanChat(rec.role)) {
						rec.broughtAgents = undefined;
					} else if (agents && rec.broughtAgents?.length) {
						// If the host removed one of our brought agents from the room, keep local broughtAgents in sync.
						const stillPresent = new Set(
							agents.filter((a) => a.owner === "guest" && a.grantId === rec.grantId).map((a) => a.id),
						);
						const filtered = rec.broughtAgents.filter((a) => stillPresent.has(a));
						rec.broughtAgents = filtered.length ? filtered : undefined;
					}
					const canBoard = this.boardAccessOf(id) !== "none";
					if (!canBoard) {
						this.activeBoardRuns.delete(id);
					}
					if (rec.lastSnapshot) {
						const boardsPatch = !canBoard
							? { boards: undefined }
							: Array.isArray(m.boards)
								? { boards: m.boards as NonNullable<GuestSnapshot["boards"]> }
								: m.boards === null
									? { boards: undefined }
									: {};
						rec.lastSnapshot = {
							...rec.lastSnapshot,
							...(title ? { title } : {}),
							...(role ? { role } : {}),
							...(agents ? { agents } : {}),
							...boardsPatch,
						};
					}
					this.save();
					this.bus?.publish(
						"pine/remote-share-event",
						{
							id,
							kind: "meta",
							...(title ? { title } : {}),
							...(role ? { role } : {}),
							...(agents ? { agents } : {}),
							...(typeof m.ownerRoom === "boolean" ? { ownerRoom: m.ownerRoom } : {}),
							...(typeof m.ownerPeer === "boolean" ? { ownerPeer: m.ownerPeer } : {}),
							...(exposedBoards !== undefined ? { exposedBoards } : {}),
							...(Array.isArray(m.boards) ? { boards: m.boards } : m.boards === null || !canBoard ? { boards: null } : {}),
						},
						{ source: "shares", persist: false },
					);
					this.emitChanged(id);
					return;
				}
				if (method === "share.presence" && params && typeof params === "object") {
					const presence = params as SharePresenceEvent;
					this.bus?.publish("pine/remote-share-event", { id, kind: "presence", presence }, { source: "shares", persist: false });
					return;
				}
				if (method === "share.canvas" && params && typeof params === "object") {
					const canvas = params as CanvasUpdateEvent;
					if (rec.lastSnapshot) {
						if (canvas.kind === "list" || canvas.kind === "delete") {
							rec.lastSnapshot = { ...rec.lastSnapshot, canvas: canvas.state };
						} else if (canvas.kind === "doc" && canvas.sessionState) {
							rec.lastSnapshot = { ...rec.lastSnapshot, canvas: canvas.sessionState };
						}
					}
					this.bus?.publish("pine/remote-share-event", { id, kind: "canvas", canvas }, { source: "shares", persist: false });
					return;
				}
				if (method === "share.design" && params && typeof params === "object") {
					const d = params as { snapshot?: SharedDesignSnapshot | null };
					if (rec.lastSnapshot) {
						rec.lastSnapshot = { ...rec.lastSnapshot, hasDesign: Boolean(d.snapshot) };
					}
					this.bus?.publish("pine/remote-share-event", { id, kind: "design", snapshot: d.snapshot ?? null }, { source: "shares", persist: false });
					return;
				}
				if (method === "share.board" && params && typeof params === "object") {
					if (this.boardAccessOf(id) === "none") return;
					const board = params as RoomBoardUpdateEvent;
					if (rec.lastSnapshot && Array.isArray(board.boards)) {
						rec.lastSnapshot = { ...rec.lastSnapshot, boards: board.boards };
					}
					this.bus?.publish("pine/remote-share-event", { id, kind: "board", board }, { source: "shares", persist: false });
					const scope: "local" | "agent" = board.boardScope === "agent" ? "agent" : "local";
					const safeBoard = (board.boardName || "_default").replace(/[^A-Za-z0-9._-]/g, "_");
					const safeWhat = (board.what || "update").replace(/[^A-Za-z0-9._-]/g, "_");
					const briefCounts = Array.isArray(board.boards)
						? board.boards.find((b) => b.id === board.boardId)?.counts
						: undefined;
					this.bus?.publish(
						`remote-board/${id}/${safeBoard}/${safeWhat}`,
						{
							shareId: id,
							boardId: board.boardId,
							boardName: board.boardName,
							boardScope: scope,
							what: board.what,
							...(board.itemId !== undefined ? { itemId: board.itemId } : {}),
							...(board.by ? { by: board.by } : {}),
							...(board.tainted ? { tainted: board.tainted } : {}),
							...(briefCounts ? { counts: briefCounts } : {}),
						},
						{ source: "shares", trust: "untrusted" },
					);
					if (board.what === "removed" && board.itemId === undefined) {
						this.removeCachedBoard(id, board.boardName, scope);
					} else {
						this.scheduleBoardCacheRefresh(id, board.boardName, scope);
					}
					return;
				}
				if (method === "share.event" && params && typeof params === "object") {
					const ev = params as GuestStreamEvent;
					rec.lastSeenAt = this.now();
					if (rec.lastSnapshot) {
						rec.lastSnapshot = applyGuestStreamEvent(rec.lastSnapshot, ev);
					}
					this.bus?.publish("pine/remote-share-event", { id, kind: "event", event: ev }, { source: "shares", persist: false });
					return;
				}
				if (method === "a2a.status" && params && typeof params === "object") {
					const ev = params as A2ATaskStatusUpdateEvent;
					rec.lastSeenAt = this.now();
					this.bus?.publish("pine/remote-share-event", { id, kind: "a2a_status", event: ev }, { source: "shares", persist: false });
					return;
				}
				if (method === "a2a.artifact" && params && typeof params === "object") {
					const ev = params as A2ATaskArtifactUpdateEvent;
					rec.lastSeenAt = this.now();
					this.bus?.publish("pine/remote-share-event", { id, kind: "a2a_artifact", event: ev }, { source: "shares", persist: false });
				}
			},
		);

		channel.onClose(() => {
			try {
				this.provider?.a2a?.cancelChannel(channelId);
			} catch {}
			const id = idOf();
			if (this.live.get(id) === channel) {
				this.live.delete(id);
				this.emitChanged(id);
			}
		});

		return channel;
	}

	/** Scan an agent reply for relative local media embeds, upload safe media to the host room, and rewrite URLs to `share-media:<file>`. */
	private async uploadAnswerMedia(
		answer: string,
		localAgent: string,
		session: string | undefined,
		channel: PeerChannel,
	): Promise<string> {
		if (!answer.includes("![") || !this.provider?.readAgentMedia || channel.isClosed) return answer;
		const matches = [...answer.matchAll(MARKDOWN_MEDIA_RE)];
		if (!matches.length) return answer;
		const uploaded = new Map<string, string>();
		let count = 0;
		for (const m of matches) {
			if (count >= MAX_MEDIA_UPLOADS_PER_TURN) break;
			const rawTarget = m[2];
			const cleanTarget = rawTarget.replace(/^<|>$/g, "");
			if (
				!cleanTarget ||
				cleanTarget.startsWith(SHARE_MEDIA_PREFIX) ||
				/^[a-z][a-z0-9+.-]*:/i.test(cleanTarget) ||
				cleanTarget.startsWith("/") ||
				cleanTarget.startsWith("~")
			) {
				continue;
			}
			if (uploaded.has(rawTarget)) continue;
			let rel = cleanTarget.split(/[?#]/)[0];
			try {
				rel = decodeURIComponent(rel);
			} catch {}
			if (!rel || rel.includes("\0")) continue;
			const pic = this.provider.readAgentMedia(localAgent, rel, session);
			if (!pic || pic.bytes.length > MAX_SHARE_MEDIA_BYTES) continue;
			try {
				const res = await channel.call<{ urlToken?: string }>("share.upload_media", {
					dataBase64: pic.bytes.toString("base64"),
				});
				if (res?.urlToken) {
					uploaded.set(rawTarget, res.urlToken);
					count++;
				}
			} catch {
				// Leave original link if host rejects or is older daemon.
			}
		}
		if (!uploaded.size) return answer;
		return answer.replace(MARKDOWN_MEDIA_RE, (full, alt: string, rawTarget: string, titlePart: string) => {
			const token = uploaded.get(rawTarget);
			return token ? `![${alt}](${token}${titlePart || ""})` : full;
		});
	}

	/** Upload tool-returned images (e.g. `media.generate_image`) from a local room-agent run and prepend safe `__pine_share__/` embeds. */
	private async uploadToolImages(
		answer: string,
		toolImages: string[] | undefined,
		channel: PeerChannel,
	): Promise<string> {
		if (!toolImages?.length || !this.provider?.readToolImage || channel.isClosed) return answer;
		const embeds: string[] = [];
		for (const id of toolImages.slice(0, MAX_MEDIA_UPLOADS_PER_TURN)) {
			const pic = this.provider.readToolImage(id);
			if (!pic || pic.bytes.length === 0 || pic.bytes.length > MAX_SHARE_MEDIA_BYTES) continue;
			try {
				const res = await channel.call<{ urlToken?: string }>("share.upload_media", {
					dataBase64: pic.bytes.toString("base64"),
				});
				if (res?.urlToken) embeds.push(`![Generated image](${res.urlToken})`);
			} catch {
				// Best-effort upload; preserve text reply even if upload fails.
			}
		}
		if (!embeds.length) return answer;
		return answer.trim() ? `${embeds.join("\n\n")}\n\n${answer}` : embeds.join("\n\n");
	}

	/** Send ephemeral cursor / presence update on a remote shared room's Canvas or Design surface. */
	sendCursor(
		id: string,
		opts: {
			surface: "canvas" | "design";
			targetId: string;
			x?: number;
			y?: number;
			visible?: boolean;
			label?: string;
			data?: unknown;
			agent?: string;
		},
	): void {
		const rec = this.shares.get(id);
		if (!rec || rec.revoked) return;
		const ch = this.live.get(id);
		if (!ch || ch.isClosed) return;
		ch.notify("share.cursor", {
			surface: opts.surface,
			targetId: opts.targetId,
			name: this.guestDisplayName,
			...(typeof opts.x === "number" ? { x: opts.x } : {}),
			...(typeof opts.y === "number" ? { y: opts.y } : {}),
			...(typeof opts.visible === "boolean" ? { visible: opts.visible } : {}),
			...(typeof opts.label === "string" ? { label: opts.label } : {}),
			...("data" in opts && shareRoleCanChat(rec.role) ? { data: opts.data } : {}),
			...(typeof opts.agent === "string" ? { agent: opts.agent } : {}),
		});
	}

	async canvasList(id: string): Promise<CanvasSessionState & { cursors?: SurfaceCursor[] }> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		const channel = await this.ensureChannel(rec);
		const res = await channel.call<{ state: CanvasSessionState; cursors?: SurfaceCursor[] }>("share.canvas_list", {});
		if (rec.lastSnapshot) rec.lastSnapshot = { ...rec.lastSnapshot, canvas: res.state };
		return { ...res.state, cursors: res.cursors };
	}

	async canvasGet(id: string, canvasId: string): Promise<CanvasDoc & { cursors?: SurfaceCursor[] }> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		const channel = await this.ensureChannel(rec);
		const res = await channel.call<{ doc: CanvasDoc; cursors?: SurfaceCursor[] }>("share.canvas_get", { id: canvasId });
		return { ...res.doc, cursors: res.cursors };
	}

	async canvasAsset(id: string, canvasId: string, file: string): Promise<{ path: string; mime: string; hash: string; bytes: Buffer }> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		const channel = await this.ensureChannel(rec);
		const res = await channel.call<{ path: string; mime: string; hash: string; dataBase64: string }>("share.canvas_asset", {
			id: canvasId,
			file,
		});
		return { path: res.path, mime: res.mime, hash: res.hash, bytes: Buffer.from(res.dataBase64, "base64") };
	}

	async canvasWrite(
		id: string,
		opts: { id?: string; title?: string; html?: string; edits?: CanvasHtmlEdit[]; state?: Record<string, unknown>; open?: boolean },
	): Promise<CanvasDoc> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (!shareRoleCanChat(rec.role)) throw new PeerError("forbidden", "this live reference is read-only");
		const channel = await this.ensureChannel(rec);
		const res = await channel.call<{ doc: CanvasDoc }>("share.canvas_write", { ...opts, name: this.guestDisplayName });
		return res.doc;
	}

	async canvasPatch(id: string, canvasId: string, ops: CanvasStateOp[]): Promise<{ id: string; rev: number; state: Record<string, unknown> }> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (!shareRoleCanInteract(rec.role)) throw new PeerError("forbidden", "this live reference is read-only");
		const channel = await this.ensureChannel(rec);
		return channel.call<{ id: string; rev: number; state: Record<string, unknown> }>("share.canvas_patch", {
			id: canvasId,
			ops,
			name: this.guestDisplayName,
		});
	}

	async canvasErrors(id: string, canvasId: string, version: number, errors: Array<{ kind: "console" | "uncaught" | "blocked"; text: string }>): Promise<void> {
		const rec = this.shares.get(id);
		if (!rec || !shareRoleCanInteract(rec.role) || rec.revoked) return;
		const ch = this.live.get(id);
		if (!ch || ch.isClosed) return;
		await ch.call("share.canvas_errors", { id: canvasId, version, errors, name: this.guestDisplayName }).catch(() => {});
	}

	async canvasSend(id: string, opts: { id: string; text?: string; data?: unknown; target?: string }): Promise<{ ok: boolean; taskId: number; ts: number }> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (!shareRoleCanChat(rec.role)) throw new PeerError("forbidden", "this live reference is read-only");
		const channel = await this.ensureChannel(rec);
		return channel.call<{ ok: boolean; taskId: number; ts: number }>("share.canvas_send", { ...opts, name: this.guestDisplayName });
	}

	async designGet(id: string): Promise<{ snapshot: SharedDesignSnapshot | null; cursors: SurfaceCursor[] }> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		const channel = await this.ensureChannel(rec);
		return channel.call<{ snapshot: SharedDesignSnapshot | null; cursors: SurfaceCursor[] }>("share.design_get", {});
	}

	async designPin(id: string, opts: { file: string; x: number; y: number; note: string }): Promise<{ pin: SharedDesignPin }> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (!shareRoleCanInteract(rec.role)) throw new PeerError("forbidden", "this shared design is read-only");
		const channel = await this.ensureChannel(rec);
		return channel.call<{ pin: SharedDesignPin }>("share.design_pin", {
			file: opts.file,
			x: opts.x,
			y: opts.y,
			note: opts.note,
			name: this.guestDisplayName,
		});
	}

	/** Send ephemeral typing status to a connected `"chat"` remote share. */
	sendTyping(id: string, active: boolean): void {
		const rec = this.shares.get(id);
		if (!rec || !shareRoleCanChat(rec.role) || rec.revoked) return;
		const ch = this.live.get(id);
		if (!ch || ch.isClosed) return;
		ch.notify("share.typing", { active, name: this.guestDisplayName });
	}

	/** Send ephemeral read receipt (`taskId`) to a connected `"chat"` remote share. */
	sendSeen(id: string, taskId: number): void {
		const rec = this.shares.get(id);
		if (!rec || !shareRoleCanChat(rec.role) || rec.revoked || !Number.isFinite(taskId) || taskId <= 0) return;
		const ch = this.live.get(id);
		if (!ch || ch.isClosed) return;
		ch.notify("share.seen", { taskId: Math.floor(taskId), name: this.guestDisplayName });
	}

	/** Upload an image/media attachment to a `"chat"` remote share (magic-byte validated by host). */
	async uploadMedia(id: string, bytes: Buffer): Promise<{ file: string; ref: string; urlToken: string; mime: string }> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (!shareRoleCanChat(rec.role)) throw new PeerError("forbidden", "this live reference is read-only");
		if (!bytes.length || bytes.length > MAX_SHARE_MEDIA_BYTES) {
			throw new PeerError("bad_request", `media exceeds ${MAX_SHARE_MEDIA_BYTES} byte limit`);
		}
		const channel = await this.ensureChannel(rec);
		const res = await channel.call<{ ok?: boolean; file: string; ref: string; urlToken: string; mime: string }>("share.upload_media", {
			dataBase64: bytes.toString("base64"),
		});
		rec.lastSeenAt = this.now();
		this.save();
		return { file: res.file, ref: res.ref, urlToken: res.urlToken, mime: res.mime };
	}

	/** Collect up to `maxImages` recent safe image refs from `extraRefs` + the last 6 turns of `snapshot` (oldest to newest). */
	private snapshotRecentImageRefs(
		snapshot: GuestSnapshot | undefined,
		extraRefs?: ReadonlyArray<string>,
		maxImages = MAX_ROOM_CONTEXT_IMAGES,
	): string[] {
		const newest: string[] = [];
		const seen = new Set<string>();
		const push = (ref: string) => {
			if (newest.length >= maxImages || !ref || seen.has(ref)) return;
			if (!/^(?:task:\d+:\d+|tool:[A-Za-z0-9_-]{1,120}|(?:share:[A-Za-z0-9_-]{8,64}|ws:[A-Za-z0-9_-]{8,32})\.(?:png|jpg|jpeg|webp|gif))$/i.test(ref)) return;
			seen.add(ref);
			newest.push(ref);
		};
		for (const r of [...(extraRefs ?? [])].reverse()) push(r);
		const turns = (snapshot?.turns ?? []).filter((t) => t.kind !== "join" && t.kind !== "notice").slice(-6).reverse();
		for (const turn of turns) {
			if (newest.length >= maxImages) break;
			const replyText = [
				turn.answer ?? "",
				...(turn.entries ?? []).filter((e) => e.kind === "text" && e.text).map((e) => e.text!),
			].join("\n");
			for (const ref of extractShareMediaRefsFromText(replyText).reverse()) push(ref);
			for (const ref of [...(turn.answerImages ?? [])].reverse()) push(ref);
			for (const e of [...(turn.entries ?? [])].reverse()) {
				if (e.kind === "tool" && e.images?.length) {
					for (const ref of [...e.images].reverse()) push(ref);
				}
			}
			for (const ref of [...(turn.images ?? [])].reverse()) push(ref);
		}
		return newest.reverse();
	}

	/** Fetch bounded, magic-byte-verified raster images over `share.media` (`w: 1280`) for a vision-capable room agent. */
	private async fetchRoomImages(
		channel: PeerChannel,
		refs: ReadonlyArray<string>,
		maxImages = MAX_ROOM_CONTEXT_IMAGES,
	): Promise<ImageRef[]> {
		if (!refs.length || channel.isClosed) return [];
		const out: ImageRef[] = [];
		const seen = new Set<string>();
		for (const ref of refs) {
			if (out.length >= maxImages || channel.isClosed) break;
			if (!ref || seen.has(ref)) continue;
			seen.add(ref);
			try {
				const res = await channel.call<{ mime?: string; dataBase64?: string }>(
					"share.media",
					{ ref, w: 1280 },
					AbortSignal.timeout(15_000),
				);
				if (typeof res?.dataBase64 !== "string" || !res.dataBase64) continue;
				const bytes = Buffer.from(res.dataBase64, "base64");
				if (!bytes.length || bytes.length > MAX_ROOM_CONTEXT_IMAGE_BYTES) continue;
				const sniffed = sniffShareMedia(bytes);
				if (!sniffed || !RASTER_IMAGE_MIMES.has(sniffed.mime)) continue;
				out.push({ mimeType: sniffed.mime, data: bytes.toString("base64") });
			} catch {
				// Best-effort: skip unavailable/non-image refs without failing the turn.
			}
		}
		return out;
	}

	/** Post a human guest message into a `"chat"` remote share, and let any local brought agents hear it (hot, strict NO_REPLY default). */
	async post(id: string, text: string, media?: string[]): Promise<{ ok: boolean; taskId: number; ts: number }> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (!shareRoleCanChat(rec.role)) throw new PeerError("forbidden", "this live reference is read-only");
		const channel = await this.ensureChannel(rec);
		const cleanMedia = media?.filter((m) => typeof m === "string" && m.startsWith("share:")).slice(0, 4);
		const res = await channel.call<{ ok: boolean; taskId: number; ts: number }>("share.post", {
			text,
			name: this.guestDisplayName,
			...(cleanMedia?.length ? { media: cleanMedia } : {}),
		});
		// Hot local brought agents hear their owner's room messages (direct if @-mentioned anywhere in text, else strict NO_REPLY ambient).
		if ((text.trim() || cleanMedia?.length) && rec.broughtAgents?.length && this.provider?.runLocalAgentInRoom) {
			const effectiveText = text.trim() || "See attached image.";
			const mentioned = new Set(extractMentionedHandles(text).map((h) => h.toLowerCase()));
			for (const localAgent of rec.broughtAgents.slice(0, 4)) {
				if (!this.provider.hasAgent(localAgent)) continue;
				const lower = localAgent.toLowerCase();
				const isDirect = mentioned.has(lower) || [...mentioned].some((m) => m.startsWith(`${lower}:`));
				if (text.trimStart().startsWith("@") && !isDirect) continue;
				if (!text.trim() && !isDirect) continue;
				void this.runAmbientLocalAgent(rec, channel, localAgent, effectiveText, isDirect, cleanMedia);
			}
		}
		return res;
	}

	/** Surface an asynchronous room-agent failure to the guest UI and daemon log. */
	reportAsyncError(id: string, label: string, err: unknown): void {
		const msg = `${label}: ${errText(err)}`;
		this.log?.warn?.(`remote share ${id} ${msg}`);
		this.bus?.publish("pine/remote-share-event", { id, kind: "error", message: msg }, { source: "shares", persist: false });
	}

	private async runAmbientLocalAgent(
		rec: RemoteShareRecord,
		channel: PeerChannel,
		localAgent: string,
		text: string,
		directMention = false,
		extraMediaRefs?: string[],
	): Promise<void> {
		if (!this.provider?.runLocalAgentInRoom) return;
		let activeChannel = channel;
		let markedWorking = false;
		const markWorking = () => {
			if (markedWorking || activeChannel.isClosed) return;
			markedWorking = true;
			activeChannel.notify("share.agent_working", { agent: localAgent, active: true });
		};
		if (directMention) markWorking();
		const roomInstruction = formatHotRoomInstruction({
			myName: localAgent,
			myOwner: this.guestDisplayName,
			roomTitle: rec.title,
			hostName: rec.hostName,
			guests: [this.guestDisplayName],
			roomAgents: rec.lastSnapshot?.agents,
			ambient: !directMention,
			directMention,
			speakerName: this.guestDisplayName,
		});
		try {
			const mediaRefs = this.snapshotRecentImageRefs(rec.lastSnapshot, extraMediaRefs);
			const images =
				mediaRefs.length && this.provider.canSee?.(localAgent)
					? await this.fetchRoomImages(activeChannel, mediaRefs)
					: [];
			const localRes = await this.provider.runLocalAgentInRoom({
				shareId: rec.id,
				hostName: rec.hostName,
				roomTitle: rec.title,
				agent: localAgent,
				text,
				snapshot: rec.lastSnapshot,
				roomInstruction,
				...(images.length ? { images } : {}),
				ambient: !directMention,
				...(directMention ? {} : { onSpoke: markWorking }),
			});
			const hasToolImages = Boolean(localRes.toolImages?.length);
			if ((localRes.silent || silent(localRes.answer) || !localRes.answer.trim()) && !hasToolImages) {
				if (directMention) {
					this.reportAsyncError(rec.id, `@${localAgent}`, new Error("agent returned an empty reply"));
				}
				return;
			}
			// Re-acquire channel if the WebRTC connection hiccuped during a long tool/image-generation turn.
			if (activeChannel.isClosed) {
				activeChannel = await this.ensureChannel(rec);
			}
			const rawAns = silent(localRes.answer) ? "" : localRes.answer;
			const redacted = this.provider.redact ? this.provider.redact(rawAns) : rawAns;
			const withWsMedia = await this.uploadAnswerMedia(redacted, localAgent, `room-${rec.id}`, activeChannel);
			const answer = await this.uploadToolImages(withWsMedia, localRes.toolImages, activeChannel);
			if (!activeChannel.isClosed && answer.trim()) {
				await activeChannel.call("share.post_agent", { agent: localAgent, answer });
			}
		} catch (err) {
			if (directMention) this.reportAsyncError(rec.id, `@${localAgent}`, err);
			else this.log?.warn?.(`ambient local agent ${localAgent} failed: ${errText(err)}`);
		} finally {
			if (markedWorking && !activeChannel.isClosed) {
				activeChannel.notify("share.agent_working", { agent: localAgent, active: false });
			}
		}
	}

	/** Ask an agent participating in a `"chat"` room (prefers unified A2A v1.0 `room-chat/v1` when advertised, falling back to `share.ask`). */
	async askRoomAgent(
		id: string,
		agent: string,
		text: string,
		opts: { grantId?: string; signal?: AbortSignal } = {},
	): Promise<{
		ok: boolean;
		answer: string;
		taskId: number;
		agent: string;
		hostName: string;
		agentMeta?: ShareAgentMeta;
		a2aTask?: A2ATask;
	}> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (!shareRoleCanChat(rec.role)) throw new PeerError("forbidden", "this live reference is read-only");
		const channel = await this.ensureChannel(rec);

		// Unified A2A v1.0 room-chat path for host agents advertising `room-chat/v1` on their AgentCard.
		// Older hosts (pre-#664 or #664 without `room-chat/v1`), non-A2A agents, and guest-brought agents
		// transparently use `share.ask` below for 100% backward compatibility.
		if (!opts.grantId) {
			let cached = this.a2aCardCache.get(id);
			if (!cached) {
				try {
					const cardRes = await channel.call<A2ACardResponse>("a2a.card", {}, opts.signal);
					cached = { cards: Array.isArray(cardRes?.cards) ? cardRes.cards : [], refreshedAt: this.now() };
				} catch {
					cached = { cards: [], refreshedAt: this.now() };
				}
				this.a2aCardCache.set(id, cached);
			}
			const card = cached.cards.find((c) => c.name.toLowerCase() === agent.toLowerCase());
			if (card && cardSupportsRoomChat(card)) {
				const a2aRes = await channel.call<A2ASendResponse>(
					"a2a.send",
					{
						agent: card.name,
						message: {
							messageId: crypto.randomUUID(),
							role: "ROLE_USER",
							parts: [{ text }],
						},
						metadata: {
							[PINE_A2A_ROOM_CHAT_EXTENSION_URI]: { guestName: this.guestDisplayName },
						},
					} satisfies A2ASendRequest,
					opts.signal,
				);
				rec.lastSeenAt = this.now();
				this.save();
				const meta = a2aRes.task.metadata;
				const roomTaskId = typeof meta?.roomTaskId === "number" ? meta.roomTaskId : 0;
				const hostName = typeof meta?.hostName === "string" && meta.hostName ? meta.hostName : rec.hostName;
				const agentMeta =
					meta?.agentMeta && typeof meta.agentMeta === "object"
						? (meta.agentMeta as ShareAgentMeta)
						: undefined;
				return {
					ok: true,
					answer: extractA2ATaskText(a2aRes.task) || "(empty answer)",
					taskId: roomTaskId,
					agent: card.name,
					hostName,
					...(agentMeta ? { agentMeta } : {}),
					a2aTask: a2aRes.task,
				};
			}
		}

		const res = await channel.call<{
			ok: boolean;
			answer: string;
			taskId: number;
			agent: string;
			hostName: string;
			agentMeta?: ShareAgentMeta;
			a2aTask?: A2ATask;
		}>(
			"share.ask",
			{
				agent,
				...(opts.grantId ? { grantId: opts.grantId } : {}),
				text,
				name: this.guestDisplayName,
			},
			opts.signal,
		);
		rec.lastSeenAt = this.now();
		this.save();
		return res;
	}

	/**
	 * Join `localAgent` to a `"chat"` room, post the owner's `@localAgent ...` prompt synchronously,
	 * and kick off the local agent run + `share.post_agent` asynchronously (avoids 30 s HTTP timeouts).
	 */
	async startLocalAgent(id: string, localAgent: string, text: string): Promise<{ ok: boolean }> {
		const { rec, channel } = await this.prepareLocalAgentRun(id, localAgent, text);
		void this.finishLocalAgentRun(rec, channel, localAgent, text).catch((err) => {
			this.reportAsyncError(id, `@${localAgent}`, err);
		});
		return { ok: true };
	}

	/**
	 * Bring one of the local owner's own agents into a `"chat"` room, run it locally with owner trust
	 * & approvals, and post its redacted reply into the room (making it symmetrically `@`-able by others in the room).
	 */
	async runLocalAgent(
		id: string,
		localAgent: string,
		text: string,
	): Promise<{ ok: boolean; answer: string; taskId: number }> {
		const { rec, channel } = await this.prepareLocalAgentRun(id, localAgent, text);
		return this.finishLocalAgentRun(rec, channel, localAgent, text);
	}

	private async prepareLocalAgentRun(
		id: string,
		localAgent: string,
		text: string,
	): Promise<{ rec: RemoteShareRecord; channel: PeerChannel }> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (!shareRoleCanChat(rec.role)) throw new PeerError("forbidden", "this live reference is read-only");
		if (!this.provider?.hasAgent(localAgent) || !this.provider.runLocalAgentInRoom) {
			throw new PeerError("bad_request", `unknown local agent "${localAgent}"`);
		}
		const channel = await this.ensureChannel(rec);
		const meta = this.provider.agentMeta?.(localAgent);
		const joined = await channel.call<{ ok: boolean; agents?: RoomAgentInfo[] }>("share.agent_join", {
			agent: localAgent,
			...(meta?.color ? { color: meta.color } : {}),
			...(meta?.initials ? { initials: meta.initials } : {}),
			...(meta?.description ? { description: meta.description } : {}),
		});
		if (!rec.broughtAgents) rec.broughtAgents = [];
		if (!rec.broughtAgents.includes(localAgent)) {
			rec.broughtAgents.push(localAgent);
		}
		if (joined?.agents && rec.lastSnapshot) {
			rec.lastSnapshot = { ...rec.lastSnapshot, agents: joined.agents };
		}
		this.save();
		this.emitChanged(id);

		const postText = text.trimStart().toLowerCase().startsWith(`@${localAgent.toLowerCase()}`)
			? text
			: `@${localAgent} ${text}`;
		await channel.call("share.post", {
			text: postText,
			name: this.guestDisplayName,
			addressed: true,
		});
		return { rec, channel };
	}

	private async finishLocalAgentRun(
		rec: RemoteShareRecord,
		channel: PeerChannel,
		localAgent: string,
		text: string,
	): Promise<{ ok: boolean; answer: string; taskId: number }> {
		let activeChannel = channel;
		activeChannel.notify("share.agent_working", { agent: localAgent, active: true });
		try {
			const roomInstruction = formatHotRoomInstruction({
				myName: localAgent,
				myOwner: this.guestDisplayName,
				roomTitle: rec.title,
				hostName: rec.hostName,
				roomAgents: rec.lastSnapshot?.agents,
				ambient: false,
				directMention: true,
				speakerName: this.guestDisplayName,
			});
			const mediaRefs = this.snapshotRecentImageRefs(rec.lastSnapshot);
			const images =
				mediaRefs.length && this.provider?.canSee?.(localAgent)
					? await this.fetchRoomImages(activeChannel, mediaRefs)
					: [];
			const localRes = await this.provider!.runLocalAgentInRoom!({
				shareId: rec.id,
				hostName: rec.hostName,
				roomTitle: rec.title,
				agent: localAgent,
				text,
				snapshot: rec.lastSnapshot,
				roomInstruction,
				...(images.length ? { images } : {}),
			});
			const hasToolImages = Boolean(localRes.toolImages?.length);
			if ((localRes.silent || !localRes.answer.trim()) && !hasToolImages) {
				throw new PeerError("internal", `${localAgent} returned an empty reply`);
			}
			if (activeChannel.isClosed) {
				activeChannel = await this.ensureChannel(rec);
			}
			const rawAns = silent(localRes.answer) ? "" : localRes.answer;
			const redacted = this.provider!.redact ? this.provider!.redact(rawAns) : rawAns;
			const withWsMedia = await this.uploadAnswerMedia(redacted, localAgent, `room-${rec.id}`, activeChannel);
			const answer = await this.uploadToolImages(withWsMedia, localRes.toolImages, activeChannel);
			await activeChannel.call("share.post_agent", {
				agent: localAgent,
				answer,
			});
			rec.lastSeenAt = this.now();
			this.save();
			return { ok: true, answer, taskId: localRes.taskId };
		} finally {
			if (!activeChannel.isClosed) {
				activeChannel.notify("share.agent_working", { agent: localAgent, active: false });
			}
		}
	}

	/** Fetch an allowlisted media item from a connected `"viewer"` or `"chat"` remote share (optional host-side thumbnail width). */
	async fetchMedia(id: string, ref: string, width?: number): Promise<{ mime: string; bytes: Buffer }> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		const key = `${id}\0${ref}\0${width ?? ""}`;
		const cached = this.mediaCache.get(key);
		if (cached) {
			this.mediaCache.delete(key);
			this.mediaCache.set(key, cached);
			return cached;
		}
		const pending = this.mediaInFlight.get(key);
		if (pending) return pending;
		const run = (async () => {
			const channel = await this.ensureChannel(rec);
			const res = await channel.call<{ mime: string; dataBase64: string }>("share.media", {
				ref,
				...(width ? { w: width } : {}),
			});
			const bytes = Buffer.from(res.dataBase64, "base64");
			if (bytes.length > MAX_SHARE_MEDIA_BYTES) throw new PeerError("bad_request", "media exceeds size limit");
			const item = { mime: res.mime, bytes };
			if (this.shares.has(id) && bytes.length <= REMOTE_MEDIA_CACHE_MAX_BYTES) {
				const prev = this.mediaCache.get(key);
				if (prev) {
					this.mediaCacheBytes -= prev.bytes.length;
					this.mediaCache.delete(key);
				}
				this.mediaCache.set(key, item);
				this.mediaCacheBytes += bytes.length;
				while (this.mediaCache.size > REMOTE_MEDIA_CACHE_MAX_ITEMS || this.mediaCacheBytes > REMOTE_MEDIA_CACHE_MAX_BYTES) {
					const oldestKey = this.mediaCache.keys().next().value;
					if (!oldestKey) break;
					const oldest = this.mediaCache.get(oldestKey);
					this.mediaCache.delete(oldestKey);
					if (oldest) this.mediaCacheBytes -= oldest.bytes.length;
				}
			}
			return item;
		})();
		this.mediaInFlight.set(key, run);
		try {
			return await run;
		} finally {
			if (this.mediaInFlight.get(key) === run) this.mediaInFlight.delete(key);
		}
	}

	private clearMediaCache(shareId?: string): void {
		if (!shareId) {
			this.mediaCache.clear();
			this.mediaCacheBytes = 0;
			return;
		}
		const prefix = `${shareId}\0`;
		for (const [k, v] of [...this.mediaCache]) {
			if (!k.startsWith(prefix)) continue;
			this.mediaCache.delete(k);
			this.mediaCacheBytes -= v.bytes.length;
		}
	}

	private clearMaterializedArtifacts(shareId: string): void {
		const prefix = `${shareId}\0`;
		for (const key of [...this.materializedArtifacts]) {
			if (key.startsWith(prefix)) this.materializedArtifacts.delete(key);
		}
	}

	private rememberA2ATaskArtifacts(shareId: string, task: A2ATask | undefined): void {
		if (!task?.artifacts?.length) return;
		const parts = extractA2AFileParts(task);
		if (!parts.length) return;
		let map = this.a2aArtifactRefs.get(shareId);
		if (!map) {
			map = new Map();
			this.a2aArtifactRefs.set(shareId, map);
		}
		for (const p of parts) {
			if (!p.artifactId || !ARTIFACT_ID_RE.test(p.artifactId)) continue;
			map.set(p.artifactId, {
				id: p.artifactId,
				name: p.name,
				mediaType: p.mediaType,
				bytes: p.bytes,
				sha256: p.sha256,
			});
		}
	}

	private findArtifactMetaInSnapshot(rec: RemoteShareRecord, artifactId: string): ConversationArtifactMeta | undefined {
		const turns = rec.lastSnapshot?.turns ?? [];
		for (let i = turns.length - 1; i >= 0; i--) {
			const list = turns[i]?.artifacts;
			if (!list?.length) continue;
			for (const item of list) {
				if (item.id === artifactId) return item;
			}
		}
		const remembered = this.a2aArtifactRefs.get(rec.id)?.get(artifactId);
		if (remembered) return remembered;
		for (const cached of this.loadBoardCache(rec.id).values()) {
			for (const it of cached.items) {
				for (const art of normalizeBoardArtifacts(it.artifacts) ?? []) {
					if (art.id === artifactId && !art.expired) {
						return {
							id: art.id,
							name: art.name,
							mediaType: art.mediaType,
							bytes: art.bytes,
							sha256: art.sha256,
							...(art.fromAgent ? { fromAgent: art.fromAgent } : {}),
							...(art.fromPeer ? { fromPeer: art.fromPeer } : {}),
						};
					}
				}
			}
		}
		return undefined;
	}

	private async pullArtifactFromHostChannel(
		shareId: string,
		channel: PeerChannel,
		meta: ConversationArtifactMeta,
		signal?: AbortSignal,
	): Promise<StagedArtifactRecord> {
		const existing = this.artifacts.get(meta.id);
		if (
			existing &&
			existing.scope.kind === "remote-cache" &&
			existing.scope.shareId === shareId &&
			existing.sha256 === meta.sha256 &&
			fs.existsSync(this.artifacts.blobPath(existing.id))
		) {
			return existing;
		}
		const key = `${shareId}\0${meta.id}`;
		const inflight = this.artifactInFlight.get(key);
		if (inflight) return inflight;
		if (!meta.sha256) throw new Error("remote artifact metadata is missing sha256");
		const run = pullArtifactFromChannel(
			this.artifacts,
			channel,
			{
				artifactId: meta.id,
				name: meta.name,
				mediaType: meta.mediaType,
				bytes: meta.bytes,
				sha256: meta.sha256,
			},
			{
				scope: { kind: "remote-cache", shareId },
				preserveId: !existing,
				signal,
			},
		);
		this.artifactInFlight.set(key, run);
		try {
			return await run;
		} finally {
			if (this.artifactInFlight.get(key) === run) this.artifactInFlight.delete(key);
		}
	}

	/** Fetch a room artifact on demand from a connected `"viewer"` or `"chat"` remote share (disk-cached + SHA-256 verified). */
	async fetchArtifact(id: string, artifactId: string, signal?: AbortSignal): Promise<StagedArtifactRecord> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (rec.revoked) throw new PeerError("forbidden", "share_revoked");
		if (!ARTIFACT_ID_RE.test(artifactId)) throw new PeerError("bad_request", "invalid artifactId");
		const meta = this.findArtifactMetaInSnapshot(rec, artifactId);
		if (!meta) throw new PeerError("bad_request", "artifact not found in room");
		const existing = this.artifacts.get(artifactId);
		if (
			existing &&
			existing.scope.kind === "remote-cache" &&
			existing.scope.shareId === id &&
			existing.sha256 === meta.sha256 &&
			fs.existsSync(this.artifacts.blobPath(existing.id))
		) {
			return existing;
		}
		const check = requiresLargeArtifactApproval([{ bytes: meta.bytes }]);
		if (check.exceedsHardCap) {
			throw new PeerError("bad_request", "artifact exceeds 2 GiB hard size limit");
		}
		if (check.needsApproval) {
			const ok = Boolean(
				await this.provider?.approveLargeArtifact?.({
					direction: "receive",
					peerName: rec.hostName,
					files: [{ filename: meta.name, bytes: meta.bytes }],
					totalBytes: check.totalBytes,
					reason: "large room file download",
				}),
			);
			if (!ok) throw new PeerError("forbidden", "large artifact download declined by owner");
		}
		const channel = await this.ensureChannel(rec);
		return await this.pullArtifactFromHostChannel(id, channel, meta, signal);
	}

	/** Return cached A2A v1.0 AgentCards last fetched for a shared room, if any. */
	cachedA2ACards(id: string): { cards: A2AAgentCard[]; refreshedAt: number } | undefined {
		const hit = this.a2aCardCache.get(id);
		return hit ? { cards: [...hit.cards], refreshedAt: hit.refreshedAt } : undefined;
	}

	/** Discover A2A v1.0 AgentCards of opt-in host agents in a shared room over WebRTC PeerChannel. */
	async a2aCards(id: string, agent?: string, signal?: AbortSignal): Promise<A2ACardResponse> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (rec.revoked) throw new PeerError("forbidden", "share_revoked");
		const channel = await this.ensureChannel(rec);
		const res = await channel.call<A2ACardResponse>("a2a.card", agent ? { agent } : {}, signal);
		const now = this.now();
		rec.lastSeenAt = now;
		if (!agent && Array.isArray(res?.cards)) {
			this.a2aCardCache.set(id, { cards: res.cards, refreshedAt: now });
		}
		this.save();
		return res;
	}

	/** Fetch an exportable Agent Plugins 1.1.0 zip bundle (`a2a.bundle`) for a host agent in a shared room. */
	async a2aBundle(id: string, agent?: string, signal?: AbortSignal): Promise<A2ABundleResponse> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (rec.revoked) throw new PeerError("forbidden", "share_revoked");
		const channel = await this.ensureChannel(rec);
		const res = await channel.call<A2ABundleResponse>("a2a.bundle", agent ? { agent } : {}, signal);
		rec.lastSeenAt = this.now();
		this.save();
		return res;
	}

	/** Send an A2A v1.0 task (`a2a.send`) to an opt-in host agent over WebRTC PeerChannel (`"chat"` / `"collaborator"` grant only). */
	async a2aSend(id: string, req: A2ASendRequest, signal?: AbortSignal): Promise<A2ASendResponse> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (rec.revoked) throw new PeerError("forbidden", "share_revoked");
		if (!shareRoleCanChat(rec.role)) throw new PeerError("forbidden", "this live reference is read-only");
		const channel = await this.ensureChannel(rec);
		const res = await channel.call<A2ASendResponse>("a2a.send", req, signal);
		this.rememberA2ATaskArtifacts(id, res?.task);
		rec.lastSeenAt = this.now();
		this.save();
		return res;
	}

	/** Query an A2A v1.0 task (`a2a.get`) previously created by this guest grant over WebRTC PeerChannel. */
	async a2aGet(id: string, taskId: string, historyLength?: number, signal?: AbortSignal): Promise<A2ATask> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (rec.revoked) throw new PeerError("forbidden", "share_revoked");
		if (!shareRoleCanChat(rec.role)) throw new PeerError("forbidden", "this live reference is read-only");
		const channel = await this.ensureChannel(rec);
		const res = await channel.call<A2ATask>(
			"a2a.get",
			{ id: taskId, ...(historyLength !== undefined ? { historyLength } : {}) },
			signal,
		);
		this.rememberA2ATaskArtifacts(id, res);
		rec.lastSeenAt = this.now();
		this.save();
		return res;
	}

	/** Cancel an active A2A v1.0 task (`a2a.cancel`) owned by this guest grant over WebRTC PeerChannel. */
	async a2aCancel(id: string, taskId: string, signal?: AbortSignal): Promise<A2ATask> {
		const rec = this.shares.get(id);
		if (!rec) throw new PeerError("bad_request", "live reference not found");
		if (rec.revoked) throw new PeerError("forbidden", "share_revoked");
		if (!shareRoleCanChat(rec.role)) throw new PeerError("forbidden", "this live reference is read-only");
		const channel = await this.ensureChannel(rec);
		const res = await channel.call<A2ATask>("a2a.cancel", { id: taskId }, signal);
		rec.lastSeenAt = this.now();
		this.save();
		return res;
	}

	/** Whether a redeemed remote share record exists for `id`. */
	hasShare(id: string): boolean {
		return this.shares.has(id);
	}

	/** Leave and forget a remote share immediately, closing any open DataChannel. */
	leave(id: string): boolean {
		const rec = this.shares.get(id);
		if (!rec) return false;
		try {
			this.provider?.a2a?.cancelGrant(`remote-share:${id}`);
		} catch {}
		this.shares.delete(id);
		this.a2aCardCache.delete(id);
		this.activeBoardRuns.delete(id);
		this.deleteBoardCache(id);
		this.clearMediaCache(id);
		this.clearMaterializedArtifacts(id);
		this.a2aArtifactRefs.delete(id);
		this.artifacts.revokeRemoteShare(id);
		const ch = this.live.get(id);
		if (ch) {
			this.live.delete(id);
			ch.close();
		}
		this.save();
		this.emitChanged(id);
		try {
			this.provider?.onLeft?.(id);
		} catch {}
		return true;
	}

	/** Display label for a remote shared room's board (default or named). */
	roomBoardLabel(shareId: string, name?: string): string | undefined {
		const rec = this.shares.get(shareId);
		if (!rec) return undefined;
		return name ? `room board "${name}" in "${rec.title}" on ${rec.hostName}` : `room board "${rec.title}" on ${rec.hostName}`;
	}

	private boardCacheFile(shareId: string): string {
		const safe = shareId.replace(/[^A-Za-z0-9_-]/g, "_");
		return path.join(this.boardCacheDir, `${safe}.json`);
	}

	private boardCacheKey(boardName: string, boardScope: "local" | "agent" = "local"): string {
		return `${boardScope}:${boardName}`;
	}

	private loadBoardCache(shareId: string): Map<string, CachedRemoteBoard> {
		const existing = this.boardCache.get(shareId);
		if (existing) return existing;
		const map = new Map<string, CachedRemoteBoard>();
		const file = this.boardCacheFile(shareId);
		if (fs.existsSync(file)) {
			try {
				const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { version?: number; boards?: CachedRemoteBoard[] };
				if (parsed.version === 1 && Array.isArray(parsed.boards)) {
					for (const b of parsed.boards) {
						if (b && typeof b.boardId === "number" && typeof b.boardName === "string" && Array.isArray(b.items)) {
							const scope: "local" | "agent" = b.boardScope === "agent" ? "agent" : "local";
							map.set(this.boardCacheKey(b.boardName, scope), { ...b, boardScope: scope });
						}
					}
				}
			} catch {}
		}
		this.boardCache.set(shareId, map);
		return map;
	}

	private saveBoardCache(shareId: string, map: Map<string, CachedRemoteBoard>): void {
		const file = this.boardCacheFile(shareId);
		if (map.size === 0) {
			try {
				if (fs.existsSync(file)) fs.unlinkSync(file);
			} catch {}
			return;
		}
		try {
			atomicWrite(file, `${JSON.stringify({ version: 1, boards: [...map.values()] }, null, 2)}\n`, 0o600);
		} catch {}
	}

	private deleteBoardCache(shareId: string): void {
		this.boardCache.delete(shareId);
		for (const [k, t] of [...this.boardCacheRefresh]) {
			if (k.startsWith(`${shareId}\0`)) {
				clearTimeout(t);
				this.boardCacheRefresh.delete(k);
			}
		}
		const file = this.boardCacheFile(shareId);
		try {
			if (fs.existsSync(file)) fs.unlinkSync(file);
		} catch {}
	}

	private putCachedBoard(shareId: string, res: RoomBoardReadResponse): void {
		if (typeof res.boardId !== "number" || !Array.isArray(res.items)) return;
		const map = this.loadBoardCache(shareId);
		const scope: "local" | "agent" = res.boardScope === "agent" ? "agent" : "local";
		const boardName = res.boardName ?? "";
		map.set(this.boardCacheKey(boardName, scope), {
			boardId: res.boardId,
			boardName,
			boardScope: scope,
			counts: res.counts,
			items: res.items,
			cachedAt: this.now(),
		});
		this.saveBoardCache(shareId, map);
	}

	private removeCachedBoard(shareId: string, boardName: string, boardScope: "local" | "agent"): void {
		const map = this.loadBoardCache(shareId);
		if (map.delete(this.boardCacheKey(boardName, boardScope))) {
			this.saveBoardCache(shareId, map);
		}
	}

	private findCachedBoard(shareId: string, boardName?: string, boardScope?: "local" | "agent"): CachedRemoteBoard | undefined {
		const map = this.loadBoardCache(shareId);
		const name = (boardName ?? "").trim();
		if (boardScope) {
			return map.get(this.boardCacheKey(name, boardScope));
		}
		if (name) {
			return map.get(this.boardCacheKey(name, "local")) ?? map.get(this.boardCacheKey(name, "agent"));
		}
		return map.get(this.boardCacheKey("", "local")) ?? map.values().next().value;
	}

	private scheduleBoardCacheRefresh(shareId: string, boardName: string, boardScope: "local" | "agent"): void {
		const key = `${shareId}\0${boardScope}:${boardName}`;
		const prev = this.boardCacheRefresh.get(key);
		if (prev) clearTimeout(prev);
		const timer = setTimeout(() => {
			this.boardCacheRefresh.delete(key);
			if (!this.isOnline(shareId) || this.boardAccessOf(shareId) === "none") return;
			void this.boardRead(shareId, { board: boardName, scope: boardScope, allowOffline: false }).catch(() => {});
		}, 150);
		timer.unref?.();
		this.boardCacheRefresh.set(key, timer);
	}

	private async requireBoardChannel(shareId: string, agentId?: string): Promise<{ rec: RemoteShareRecord; channel: PeerChannel }> {
		const rec = this.shares.get(shareId);
		if (!rec || rec.revoked || !this.canCollaborateBoard(shareId, agentId)) {
			throw new PeerError("forbidden", "this shared board is read-only or unavailable");
		}
		const channel = await this.ensureChannel(rec);
		return { rec, channel };
	}

	private async boardMutate<T>(shareId: string, op: string, params: Record<string, unknown>, agentId?: string): Promise<T> {
		const { channel } = await this.requireBoardChannel(shareId, agentId);
		return await channel.call<T>("share.board_mutate", { op, ...(agentId ? { agentId } : {}), ...params });
	}

	/** List all 0..N synchronized boards (room local + exposed agent) in a shared room (`share.board_list`), falling back to local cache if offline. */
	async boardList(shareId: string, opts?: { agentId?: string; allowOffline?: boolean }): Promise<RoomBoardListResponse> {
		const rec = this.shares.get(shareId);
		if (!rec || rec.revoked || this.boardAccessOf(shareId, opts?.agentId) === "none") {
			throw new PeerError("forbidden", "shared room is not available for distributed boards");
		}
		try {
			const channel = await this.ensureChannel(rec);
			const res = await channel.call<RoomBoardListResponse>("share.board_list", opts?.agentId ? { agentId: opts.agentId } : {});
			if (rec.lastSnapshot && Array.isArray(res?.boards)) {
				rec.lastSnapshot = { ...rec.lastSnapshot, boards: res.boards };
			}
			return res;
		} catch (err) {
			if (rec.revoked || this.boardAccessOf(shareId, opts?.agentId) === "none") {
				throw err instanceof PeerError && err.code === "forbidden" ? err : new PeerError("forbidden", "share_revoked");
			}
			if (opts?.allowOffline === false || (err instanceof PeerError && (err.code === "forbidden" || err.code === "bad_request"))) {
				throw err;
			}
			const cached = [...this.loadBoardCache(shareId).values()].map((b) => ({
				id: b.boardId,
				name: b.boardName,
				scope: b.boardScope,
				counts: b.counts,
			}));
			if (cached.length > 0) return { boards: cached };
			if (rec.lastSnapshot?.boards) return { boards: rec.lastSnapshot.boards };
			throw err;
		}
	}

	private rememberBoardItemArtifacts(shareId: string, items: ReadonlyArray<BoardItem | undefined>): void {
		let map: Map<string, ConversationArtifactMeta> | undefined;
		for (const item of items) {
			if (!item?.artifacts?.length) continue;
			const safe = normalizeBoardArtifacts(item.artifacts);
			if (!safe?.length) continue;
			for (const art of safe) {
				if (art.expired || !ARTIFACT_ID_RE.test(art.id)) continue;
				if (!map) {
					map = this.a2aArtifactRefs.get(shareId);
					if (!map) {
						map = new Map();
						this.a2aArtifactRefs.set(shareId, map);
					}
				}
				map.set(art.id, {
					id: art.id,
					name: art.name,
					mediaType: art.mediaType,
					bytes: art.bytes,
					sha256: art.sha256,
					...(art.fromAgent ? { fromAgent: art.fromAgent } : {}),
					...(art.fromPeer ? { fromPeer: art.fromPeer } : {}),
				});
			}
		}
	}

	/** Read one of the host's synchronized room or exposed agent boards (`share.board_read`), falling back to persisted local cache if offline. */
	async boardRead(
		shareId: string,
		opts?: { agentId?: string; board?: string; scope?: "local" | "agent"; id?: number; allowOffline?: boolean },
	): Promise<RoomBoardReadResponse> {
		const rec = this.shares.get(shareId);
		if (!rec || rec.revoked || this.boardAccessOf(shareId, opts?.agentId) === "none") {
			throw new PeerError("forbidden", "shared room is not available for distributed boards");
		}
		try {
			const channel = await this.ensureChannel(rec);
			const res = await channel.call<RoomBoardReadResponse>("share.board_read", {
				...(opts?.agentId ? { agentId: opts.agentId } : {}),
				...(opts?.board !== undefined ? { board: opts.board } : {}),
				...(opts?.scope ? { scope: opts.scope } : {}),
				...(opts?.id !== undefined ? { id: opts.id } : {}),
			});
			this.rememberBoardItemArtifacts(shareId, [...(res.items ?? []), res.item, ...(res.about ?? [])]);
			if (opts?.id === undefined) {
				this.putCachedBoard(shareId, res);
			}
			return res;
		} catch (err) {
			if (rec.revoked || this.boardAccessOf(shareId, opts?.agentId) === "none") {
				throw err instanceof PeerError && err.code === "forbidden" ? err : new PeerError("forbidden", "share_revoked");
			}
			if (opts?.allowOffline === false || (err instanceof PeerError && (err.code === "forbidden" || err.code === "bad_request"))) {
				throw err;
			}
			const cached = this.findCachedBoard(shareId, opts?.board, opts?.scope);
			if (!cached) throw err;
			this.rememberBoardItemArtifacts(shareId, cached.items);
			if (opts?.id !== undefined) {
				const item = cached.items.find((x) => x.id === opts.id);
				if (!item) throw new PeerError("bad_request", `item #${opts.id} is not in cached board`);
				const about = item.kind === "task" ? cached.items.filter((x) => x.kind === "note" && x.about === item.id) : [];
				return {
					boardId: cached.boardId,
					boardName: cached.boardName,
					boardScope: cached.boardScope,
					counts: cached.counts,
					items: [],
					item,
					about,
					cached: true,
					cachedAt: cached.cachedAt,
				};
			}
			return {
				boardId: cached.boardId,
				boardName: cached.boardName,
				boardScope: cached.boardScope,
				counts: cached.counts,
				items: cached.items,
				cached: true,
				cachedAt: cached.cachedAt,
			};
		}
	}

	/** Stream a local file disk-to-disk to the host's ArtifactStore for a shared room or exposed board. */
	async uploadBoardFile(
		shareId: string,
		filePath: string,
		opts: { agentId?: string; board?: string; scope?: "local" | "agent"; name?: string; mediaType?: string; signal?: AbortSignal } = {},
	): Promise<{ id: string; name: string; mediaType: string; bytes: number; sha256: string; fromAgent?: string; fromPeer?: string }> {
		const { channel } = await this.requireBoardChannel(shareId, opts.agentId);
		const art = await pushArtifactToChannel(channel, filePath, {
			name: opts.name,
			mediaType: opts.mediaType,
			board: opts.board,
			scope: opts.scope,
			maxBytes: MAX_SHARED_BOARD_ARTIFACT_BYTES,
			signal: opts.signal,
		});
		let map = this.a2aArtifactRefs.get(shareId);
		if (!map) {
			map = new Map();
			this.a2aArtifactRefs.set(shareId, map);
		}
		map.set(art.id, {
			id: art.id,
			name: art.name,
			mediaType: art.mediaType,
			bytes: art.bytes,
			sha256: art.sha256,
			...(art.fromAgent ? { fromAgent: art.fromAgent } : {}),
			...(art.fromPeer ? { fromPeer: art.fromPeer } : {}),
		});
		return art;
	}

	/** Post a task or note to one of the host's synchronized room or exposed boards (`share.board_mutate` op `"post"`). */
	async boardPost(
		shareId: string,
		opts: { agentId?: string; board?: string; scope?: "local" | "agent"; create?: boolean; kind: "task" | "note"; text: string; after?: number[]; about?: number; artifactIds?: string[]; tainted?: string },
	): Promise<RoomBoardPostResponse> {
		const res = await this.boardMutate<RoomBoardPostResponse>(
			shareId,
			"post",
			{
				...(opts.board !== undefined ? { board: opts.board } : {}),
				...(opts.scope ? { scope: opts.scope } : {}),
				...(opts.create ? { create: true } : {}),
				kind: opts.kind,
				text: opts.text,
				...(opts.after?.length ? { after: opts.after } : {}),
				...(opts.about !== undefined ? { about: opts.about } : {}),
				...(opts.artifactIds?.length ? { artifactIds: opts.artifactIds } : {}),
				...(opts.tainted ? { tainted: opts.tainted } : {}),
			},
			opts.agentId,
		);
		this.rememberBoardItemArtifacts(shareId, [res.item]);
		return res;
	}

	/** Atomically claim a ready task on one of the host's synchronized room boards (`share.board_mutate` op `"claim"`). */
	async boardClaim(shareId: string, opts: { agentId: string; runKey: string; board?: string; id?: number }): Promise<RoomBoardClaimResponse> {
		const res = await this.boardMutate<RoomBoardClaimResponse>(
			shareId,
			"claim",
			{ runKey: opts.runKey, ...(opts.board !== undefined ? { board: opts.board } : {}), ...(opts.id !== undefined ? { id: opts.id } : {}) },
			opts.agentId,
		);
		this.rememberBoardItemArtifacts(shareId, [res.item, ...(res.about ?? [])]);
		if (res.item) {
			let set = this.activeBoardRuns.get(shareId);
			if (!set) {
				set = new Set();
				this.activeBoardRuns.set(shareId, set);
			}
			set.add(opts.runKey);
			let claimed = this.claimedItemShares.get(opts.runKey);
			if (!claimed) {
				claimed = new Map();
				this.claimedItemShares.set(opts.runKey, claimed);
			}
			claimed.set(res.item.id, shareId);
		}
		return res;
	}

	/** Update live numeric progress on a claimed task on the host's room board (`share.board_mutate` op `"progress"`). */
	async boardProgress(shareId: string, opts: { agentId: string; runKey: string; id: number; progress: BoardProgress; tainted?: string }): Promise<RoomBoardItemResponse> {
		return await this.boardMutate<RoomBoardItemResponse>(
			shareId,
			"progress",
			{ runKey: opts.runKey, id: opts.id, progress: opts.progress, ...(opts.tainted ? { tainted: opts.tainted } : {}) },
			opts.agentId,
		);
	}

	/** Settle or reopen a claimed task on the host's room board (`share.board_mutate` op `"done"`). */
	async boardDone(
		shareId: string,
		opts: { agentId: string; runKey: string; id: number; outcome: "done" | "failed" | "blocked" | "open"; result?: string; artifactIds?: string[]; tainted?: string },
	): Promise<RoomBoardItemResponse> {
		const res = await this.boardMutate<RoomBoardItemResponse>(
			shareId,
			"done",
			{
				runKey: opts.runKey,
				id: opts.id,
				outcome: opts.outcome,
				...(opts.result !== undefined ? { result: opts.result } : {}),
				...(opts.artifactIds?.length ? { artifactIds: opts.artifactIds } : {}),
				...(opts.tainted ? { tainted: opts.tainted } : {}),
			},
			opts.agentId,
		);
		this.rememberBoardItemArtifacts(shareId, [res.item]);
		const claimed = this.claimedItemShares.get(opts.runKey);
		if (claimed) {
			claimed.delete(opts.id);
			if (claimed.size === 0) this.claimedItemShares.delete(opts.runKey);
		}
		return res;
	}

	/** Answer a blocked task on the host's room board (`share.board_mutate` op `"answer"`). */
	async boardAnswer(shareId: string, opts: { agentId: string; id: number; text: string; all?: boolean; tainted?: string }): Promise<RoomBoardAnswerResponse> {
		return await this.boardMutate<RoomBoardAnswerResponse>(
			shareId,
			"answer",
			{ id: opts.id, text: opts.text, ...(opts.all ? { all: true } : {}), ...(opts.tainted ? { tainted: opts.tainted } : {}) },
			opts.agentId,
		);
	}

	/** Perform an owner UI action on a task/note in an owner-peer shared room (`share.board_mutate` op `"act"`). */
	async boardAct(shareId: string, opts: { agentId?: string; id: number; action: "reopen" | "answer" | "done" | "remove"; text?: string }): Promise<{ ok: boolean }> {
		return await this.boardMutate<{ ok: boolean }>(shareId, "act", { id: opts.id, action: opts.action, ...(opts.text !== undefined ? { text: opts.text } : {}) }, opts.agentId);
	}

	/** Remove a board or one item from an owner-peer shared room (`share.board_mutate` op `"remove"`). */
	async boardRemove(shareId: string, opts: { agentId?: string; board?: string; id?: number }): Promise<RoomBoardRemoveResponse> {
		return await this.boardMutate<RoomBoardRemoveResponse>(
			shareId,
			"remove",
			{ ...(opts.board !== undefined ? { board: opts.board } : {}), ...(opts.id !== undefined ? { id: opts.id } : {}) },
			opts.agentId,
		);
	}

	/** Whether `runKey` claimed at least one task on `shareId`'s room board during this run. */
	hasBoardClaimsForRun(shareId: string, runKey: string): boolean {
		return this.activeBoardRuns.get(shareId)?.has(runKey) ?? false;
	}

	/** Return the remote shareId for an item previously claimed by `runKey`, if any. */
	shareIdForClaimedItem(runKey: string, itemId: number): string | undefined {
		return this.claimedItemShares.get(runKey)?.get(itemId);
	}

	/** Release any still-held room board claims when a local run ends without calling `board_done`. */
	async releaseBoardRun(shareId: string, runKey: string): Promise<void> {
		const set = this.activeBoardRuns.get(shareId);
		if (!set?.has(runKey)) return;
		set.delete(runKey);
		if (set.size === 0) this.activeBoardRuns.delete(shareId);
		const claimed = this.claimedItemShares.get(runKey);
		if (claimed) {
			for (const [itemId, sid] of [...claimed]) {
				if (sid === shareId) claimed.delete(itemId);
			}
			if (claimed.size === 0) this.claimedItemShares.delete(runKey);
		}
		const rec = this.shares.get(shareId);
		if (!rec || rec.revoked) return;
		const ch = this.live.get(shareId);
		if (ch && !ch.isClosed) {
			try {
				await ch.call("share.board_release", { runKey });
			} catch {}
		}
	}

	/** Release any still-held room board claims across all remote shares when a local run ends. */
	async releaseAllBoardRuns(runKey: string): Promise<void> {
		const shares = [...this.activeBoardRuns.entries()].filter(([, set]) => set.has(runKey)).map(([shareId]) => shareId);
		for (const shareId of shares) {
			await this.releaseBoardRun(shareId, runKey);
		}
	}

	/**
	 * Take over a remote board as a new local host conversation + collaborator share link.
	 * - Online host (clean handoff): pulls a fresh board read and all missing non-expired artifacts of active tasks & notes first.
	 * - Offline host (outage recovery): forks from the local persisted board cache + already-cached artifacts, reporting non-cached files.
	 */
	async takeOverAsHost(
		shareId: string,
		opts: { board?: string; scope?: "local" | "agent"; agent?: string } = {},
	): Promise<TakeOverBoardResult> {
		const rec = this.shares.get(shareId);
		if (!rec || rec.revoked || this.boardAccessOf(shareId) === "none") {
			throw new PeerError("forbidden", "shared room is not available for board takeover");
		}
		if (!this.provider?.createTakeOverHost) {
			throw new PeerError("internal", "board takeover is not configured");
		}

		let offline = false;
		let boardName = (opts.board ?? "").trim();
		let items: BoardItem[] = [];
		let liveChannel: PeerChannel | undefined;

		try {
			liveChannel = await this.ensureChannel(rec);
			const res = await this.boardRead(shareId, { board: opts.board, scope: opts.scope, allowOffline: false });
			boardName = res.boardName ?? "";
			items = res.items ?? [];
		} catch (err) {
			if (err instanceof PeerError && (err.code === "forbidden" || err.code === "bad_request")) {
				throw err;
			}
			const cached = this.findCachedBoard(shareId, opts.board, opts.scope);
			if (!cached) {
				throw new PeerError("bad_request", "host is offline and no local board cache is available to take over");
			}
			offline = true;
			boardName = cached.boardName;
			items = cached.items;
		}

		const activeItems = items.filter((item) => item.kind === "note" || (item.state !== "done" && item.state !== "failed"));
		const artifactFiles = new Map<string, { path: string; name: string; mediaType: string; bytes: number; sha256: string }>();
		const seenArtifacts = new Map<string, ConversationArtifactMeta>();
		for (const item of activeItems) {
			for (const art of normalizeBoardArtifacts(item.artifacts) ?? []) {
				if (art.expired || !ARTIFACT_ID_RE.test(art.id) || seenArtifacts.has(art.id)) continue;
				seenArtifacts.set(art.id, {
					id: art.id,
					name: art.name,
					mediaType: art.mediaType,
					bytes: art.bytes,
					sha256: art.sha256,
					...(art.fromAgent ? { fromAgent: art.fromAgent } : {}),
					...(art.fromPeer ? { fromPeer: art.fromPeer } : {}),
				});
			}
		}

		for (const [artId, meta] of seenArtifacts) {
			const existing = this.artifacts.get(artId);
			if (
				existing &&
				existing.scope.kind === "remote-cache" &&
				existing.scope.shareId === shareId &&
				existing.sha256 === meta.sha256 &&
				fs.existsSync(this.artifacts.blobPath(existing.id))
			) {
				artifactFiles.set(artId, {
					path: this.artifacts.blobPath(existing.id),
					name: meta.name,
					mediaType: meta.mediaType,
					bytes: meta.bytes,
					sha256: meta.sha256,
				});
				continue;
			}
			if (!offline && liveChannel && !liveChannel.isClosed) {
				const check = requiresLargeArtifactApproval([{ bytes: meta.bytes }]);
				if (check.exceedsHardCap) continue;
				try {
					const staged = await this.pullArtifactFromHostChannel(shareId, liveChannel, meta);
					const blobPath = this.artifacts.blobPath(staged.id);
					if (fs.existsSync(blobPath)) {
						artifactFiles.set(artId, {
							path: blobPath,
							name: staged.name,
							mediaType: staged.mediaType,
							bytes: staged.bytes,
							sha256: staged.sha256,
						});
					}
				} catch {
					// If an individual artifact disappeared on host, continue handoff and report it as missing.
				}
			}
		}

		return await this.provider.createTakeOverHost({
			sourceTitle: rec.title,
			sourceHostName: rec.hostName,
			boardName,
			agent: opts.agent,
			items: activeItems,
			artifactFiles,
			offline,
		});
	}

	/** Lifecycle: drop a deleted local agent from any rooms it had joined. */
	eraseAgent(agent: string): void {
		let changed = false;
		for (const rec of this.shares.values()) {
			if (!rec.broughtAgents?.includes(agent)) continue;
			rec.broughtAgents = rec.broughtAgents.filter((a) => a !== agent);
			changed = true;
		}
		if (changed) {
			this.save();
			this.emitChanged();
		}
	}

	/** Lifecycle: rename a local agent in any rooms it had joined. */
	renameAgent(from: string, to: string): void {
		if (from === to) return;
		let changed = false;
		for (const rec of this.shares.values()) {
			if (!rec.broughtAgents?.includes(from)) continue;
			rec.broughtAgents = rec.broughtAgents.map((a) => (a === from ? to : a));
			changed = true;
		}
		if (changed) {
			this.save();
			this.emitChanged();
		}
	}

	stop(): void {
		this.clearMediaCache();
		this.mediaInFlight.clear();
		this.activeBoardRuns.clear();
		this.claimedItemShares.clear();
		for (const t of this.boardCacheRefresh.values()) clearTimeout(t);
		this.boardCacheRefresh.clear();
		for (const ch of this.live.values()) ch.close();
		this.live.clear();
		this.connecting.clear();
	}
}
