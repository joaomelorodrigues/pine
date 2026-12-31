// PeerManager: daemon-owned registry and runtime for Pine-to-Pine Peers.
//
// Owns:
// - Daemon Ed25519 identity (<dataDir>/peers/identity.key, mode 0600)
// - Paired peers store (<dataDir>/peers/peers.json, atomic write, mode 0600)
// - Live WebRTC (/meet/host) & SSH (pine peer stdio) authenticated PeerChannels
// - Cached remote agent catalogs (read synchronously by <pine-note> & AgentPicker)
// - Single-use P2P invites & ADR 0005 Bonjour LAN pairing requests
// - Caller-side direct peer chat transcripts (<dataDir>/peers/chats/)
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Duplex } from "node:stream";
import {
	DEFAULT_A2A_ARTIFACT_GUEST_READ_RATE,
	DEFAULT_A2A_ARTIFACT_OWNER_READ_RATE,
	extractA2AFileParts,
	pullArtifactFromChannel,
} from "./a2a-artifacts.ts";
import {
	type A2AAgentCard,
	type A2ABundleResponse,
	type A2ACardResponse,
	type A2ASendRequest,
	type A2ASendResponse,
	type A2ATask,
	type A2ATaskArtifactUpdateEvent,
	type A2ATaskStatusUpdateEvent,
	DEFAULT_A2A_BUNDLE_RATE,
	DEFAULT_A2A_SEND_RATE,
	MAX_A2A_PAYLOAD_BYTES,
	type ShareA2AProvider,
} from "./a2a-webrtc.ts";
import {
	ARTIFACT_ID_RE,
	ArtifactStore,
	type ConversationArtifactMeta,
	requiresLargeArtifactApproval,
	type StagedArtifactRecord,
} from "./artifacts.ts";
import { type AgentConfig, mainAgentId, matchRemoteDelegate, type PineConfig, purposeOf, validPeerName } from "./config.ts";
import type { HandedFile } from "./handover.ts";
import {
	type CreatedInvite,
	DEFAULT_MEET_SERVICE,
	deriveSasCode,
	InviteStore,
	LanPairingGate,
	LEGACY_MEET_SERVICE,
	normalizeMeetService,
	parseInviteLink,
	type PendingLanRequest,
	resolveMeetService,
} from "./peer-pairing.ts";
import {
	authenticateChannel,
	catalogForPeer,
	PEER_HEADER,
	type CheckedIncomingDelegate,
	type ControlHttpOpenResponse,
	type ControlHttpReadResponse,
	type ControlHttpRequest,
	type ControlHttpResponse,
	type ControlInfoResponse,
	decodeWireFiles,
		type DelegateRequest,
	type DelegateResponse,
	encodeWireFiles,
	enforceControlAccess,
	enforceIncomingDelegate,
	generatePeerIdentity,
	identityFromPrivateKey,
	type PeerApproval,
	PeerChannel,
	PeerError,
	type PeerIdentity,
	type PeerRecord,
	type PeerTrust,
	RateLimiter,
	type RemoteAgentInfo,
	enforcePeerAccess,
	type PeerAccess,
	peerRights,
} from "./peer-protocol.ts";
import { isAgentName } from "./agent-name.ts";
import { isPeerLabel, MAX_PEER_LABEL, peerAddressFrom, peerLabel, peerLabelKey, remoteAgentLabel, tidyPeerLabel } from "./peer-name.ts";
import { checkLentList, type CheckedModelCall, enforceIncomingModelCall, type LentEvent, type LentModel, type LentOptions, MAX_LENT_CALLS, modelLentTo, readLentModels } from "./peer-models.ts";
import {
	dialSshPeer,
	dialWebRtcPeer,
	LanPeerDiscovery,
	MeetHost,
	type NearbyPeer,
	webrtcAvailable,
	webrtcReason,
} from "./peer-transport.ts";
import { sshHost } from "./remote.ts";
import type { PendingGuestAuth, ShareManager } from "./shares.ts";
import type { Bus } from "./store.ts";
import { askedOf } from "./tools.ts";
import type { AskedQuestion, Trust } from "./types.ts";
import { errText, type Logger } from "./util.ts";

export interface PeerSummary {
	/** Its address, as in `main@<name>`. */
	name: string;
	/** What it is called (src/peer-name.ts). */
	label: string;
	access: PeerAccess;
	peerId: string;
	shortId: string;
	trust: PeerTrust;
	agents: string[];
	approval: PeerApproval;
	rateLimit: number;
	usage: number;
	files: boolean;
	/** What the owner lends this peer of this pine's models: "*", "provider/*" or "provider/model". */
	models: string[];
	modelRate: number;
	modelUsage: number;
	/** The models this peer lends us, by the names it gives them. */
	borrowed: string[];
	transport: PeerRecord["transport"];
	sshHost?: string;
	service?: string;
	online: boolean;
	remoteAgents: RemoteAgentInfo[];
	addedAt: number;
}

export interface RemoteTargetEntry {
	/** Canonical target `"<agent>@<peer>"`. */
	target: string;
	agent: string;
	peer: string;
	/** What a person reads for it: "Pine Bot on Studio Mac". */
	label: string;
	/** The name its owner there gave it. */
	name?: string;
	/** Whether it is that pine's main agent. */
	main?: boolean;
	description?: string;
	model?: string;
	thinking?: string;
	mode?: string;
	online: boolean;
	trust: PeerTrust;
	files: boolean;
}

export interface IncomingDelegateCall {
	peer: PeerRecord;
	checked: CheckedIncomingDelegate;
	signal: AbortSignal;
}

export interface IncomingDelegateResult {
	answer: string;
	files?: HandedFile[];
	session?: string;
	task?: number;
	asked?: AskedQuestion[];
}

/** The lending side of src/peer-models.ts: what this pine has to lend, and one call of it with this pine's sign-in. */
export interface ModelLender {
	list(): Promise<LentModel[]>;
	call(call: CheckedModelCall, peer: PeerRecord, onEvent: (ev: LentEvent) => void, signal: AbortSignal): Promise<Record<string, unknown>>;
}

interface LentCall {
	ref: string;
	ac: AbortController;
}

export type IncomingDelegateExecutor = (call: IncomingDelegateCall) => Promise<IncomingDelegateResult>;

export interface DirectPeerMessage {
	id: string;
	role: "user" | "assistant" | "error";
	text: string;
	files?: string[];
	/** What the turn asked the owner (its `question` calls), and the turn on the peer that did: a UI shows them as its own agents' questions. */
	asked?: AskedQuestion[];
	task?: number;
	ts: number;
}

export interface PeerLiveEvent {
	topic: string;
	payload: Record<string, unknown>;
	ts: number;
}

interface ActiveDirectChat {
	peer: string;
	ac: AbortController;
	startedAt: number;
	remoteSession?: string;
	matchedTask?: number;
	liveEvents: PeerLiveEvent[];
	/** True when attached to a turn started directly on the remote peer (cancelled via remote `/tasks/<id>/cancel`). */
	remoteWatched?: boolean;
}

export interface DirectPeerChatSnapshot {
	meta?: { peer: string; agent: string; session: string; title: string; remoteSession?: string; model?: string; thinking?: string; mode?: string };
	messages: DirectPeerMessage[];
	running: boolean;
	startedAt?: number;
	liveEvents?: PeerLiveEvent[];
	liveTask?: number;
}

export interface RemoteTaskRecord {
	id: number;
	agent: string;
	session: string;
	kind: string;
	status: string;
	prompt?: string;
	result?: string;
	error?: string;
	created?: number;
	started?: number;
	finished?: number;
	parent?: number | null;
	depth?: number;
	meta?: {
		body?: string;
		compact?: boolean;
		steered?: unknown;
		asked?: unknown;
		[key: string]: unknown;
	};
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
}

export interface OutgoingLanPairing {
	peerId: string;
	shortId: string;
	name: string;
	/** 4-digit SAS code once remote hello is verified; omitted while still dialing. */
	code?: string;
	startedAt: number;
}

export interface ControlTarget {
	base: string;
	token: string;
	home: string;
	version?: string;
}

const ALLOWED_CONTROL_RES_HEADERS = new Set([
	"content-type",
	"content-disposition",
	"accept-ranges",
	"content-range",
	"content-length",
	"cache-control",
	"x-content-type-options",
]);

/**
 * Copy allowed response headers from a loopback Control API `fetch()` response.
 * Node's `fetch()` transparently decompresses encoded bodies while keeping the original
 * compressed `content-length`, so omit `content-length` whenever `content-encoding` is present.
 */
function filterControlResHeaders(headers: Headers): Record<string, string> {
	const out: Record<string, string> = {};
	const encoded = headers.has("content-encoding");
	for (const [k, v] of headers.entries()) {
		const lower = k.toLowerCase();
		if (lower === "content-length" && encoded) continue;
		if (ALLOWED_CONTROL_RES_HEADERS.has(lower)) out[lower] = v;
	}
	return out;
}
const MAX_CONTROL_BODY_BYTES = 60 * 1024 * 1024;
const HTTP_STREAM_CHUNK_BYTES = 512 * 1024;
const MAX_SERVER_HTTP_STREAMS = 16;
const MAX_SERVER_SSE_STREAMS = 16;
const MAX_PEER_LIVE_EVENTS = 600;
const PEER_LIVE_KINDS = new Set(["started", "thinking", "tool", "delta", "message", "todos", "design_touch", "done", "failed"]);

function appendPeerLiveEvent(buf: PeerLiveEvent[], event: PeerLiveEvent): void {
	const kind = event.topic.split("/")[2];
	const p = event.payload;
	const prev = buf.at(-1);
	const coalescable = (kind === "delta" && typeof p.text === "string") || (kind === "thinking" && typeof p.text === "string" && p.phase === undefined);
	if (coalescable && prev && prev.topic === event.topic && prev.payload.task === p.task && typeof prev.payload.text === "string" && prev.payload.phase === undefined) {
		const joined = prev.payload.text + (p.text as string);
		prev.payload.text = joined.length > 100_000 ? joined.slice(joined.length - 100_000) : joined;
		return;
	}
	if (buf.length >= MAX_PEER_LIVE_EVENTS) buf.shift();
	buf.push({ topic: event.topic, payload: { ...p }, ts: event.ts });
}

function persistDirectChatRemoteSession(file: string, remoteSession: string): void {
	if (!remoteSession || !fs.existsSync(file)) return;
	try {
		const rawLines = fs.readFileSync(file, "utf8").split("\n");
		if (!rawLines[0]) return;
		const head = JSON.parse(rawLines[0]);
		if (head?.type === "meta" && head.remoteSession !== remoteSession) {
			rawLines[0] = JSON.stringify({ ...head, remoteSession });
			fs.writeFileSync(file, rawLines.join("\n"), { mode: 0o600 });
		}
	} catch {}
}

function isRemoteConversationTask(t: RemoteTaskRecord): boolean {
	if ((t.depth ?? 0) !== 0) return false;
	if (t.parent !== undefined && t.parent !== null) return false;
	if (t.meta?.compact) return false;
	return t.kind === "delegate" || t.kind === "prompt";
}

function isRemoteTaskActive(status: string): boolean {
	return status === "running" || status === "pending" || status === "queued";
}

function isSteeredTask(t: RemoteTaskRecord): boolean {
	if (t.meta?.steered !== undefined) return true;
	return typeof t.result === "string" && /^steered into task #\d+$/.test(t.result.trim());
}

/** What a peer's turn asked, held to the shape and the limits of a question asked here. */
function remoteAsked(raw: unknown): AskedQuestion[] {
	if (!Array.isArray(raw)) return [];
	return raw.slice(0, 50).flatMap((q) => {
		const asked = askedOf(q);
		return asked ? [{ ...asked, ...(typeof q.when === "number" ? { when: q.when } : {}) }] : [];
	});
}

function cleanRemoteTaskPrompt(t: RemoteTaskRecord): string {
	if (typeof t.meta?.body === "string" && t.meta.body.trim()) return t.meta.body;
	const raw = typeof t.prompt === "string" ? t.prompt : "";
	if (t.kind === "delegate") {
		const m = /^\[task from peer [^\]]+\]\r?\n([\s\S]*)$/.exec(raw);
		if (m) return m[1];
	}
	return raw;
}

/**
 * Project a remote peer session's root conversation tasks (`prompt` + `delegate`, including turns
 * started directly on the remote peer and steered messages) into chronological `DirectPeerMessage`s.
 */
export function remoteTasksToDirectMessages(tasks: readonly RemoteTaskRecord[], localMessages: readonly DirectPeerMessage[] = []): DirectPeerMessage[] {
	const localUserFiles = new Map<string, string[]>();
	const localReplyFiles = new Map<string, string[]>();
	for (const m of localMessages) {
		if (!m.files?.length) continue;
		if (m.role === "user" && !localUserFiles.has(m.text)) localUserFiles.set(m.text, m.files);
		else if (m.role === "assistant" && !localReplyFiles.has(m.text)) localReplyFiles.set(m.text, m.files);
	}
	const conv = tasks.filter(isRemoteConversationTask);
	const staged: Array<{ msg: DirectPeerMessage; order: number; taskId: number }> = [];
	for (const t of conv) {
		const created = typeof t.created === "number" && t.created > 0 ? t.created : 0;
		const finished = typeof t.finished === "number" && t.finished > 0 ? t.finished : created;
		const promptText = cleanRemoteTaskPrompt(t);
		const userFiles = localUserFiles.get(promptText);
		staged.push({
			msg: {
				id: `rt-${t.id}-u`,
				role: "user",
				text: promptText,
				...(userFiles?.length ? { files: userFiles } : {}),
				ts: created,
			},
			order: 0,
			taskId: t.id,
		});
		if (isRemoteTaskActive(t.status) || isSteeredTask(t)) continue;
		if (t.status === "done") {
			const replyText = typeof t.result === "string" ? t.result : "";
			const replyFiles = localReplyFiles.get(replyText);
			const asked = remoteAsked(t.meta?.asked);
			staged.push({
				msg: {
					id: `rt-${t.id}-a`,
					role: "assistant",
					text: replyText,
					...(replyFiles?.length ? { files: replyFiles } : {}),
					...(asked.length ? { asked, task: t.id } : {}),
					ts: Math.max(created, finished),
				},
				order: 1,
				taskId: t.id,
			});
		} else if (t.status === "failed") {
			staged.push({
				msg: {
					id: `rt-${t.id}-e`,
					role: "error",
					text: typeof t.error === "string" && t.error.trim() ? t.error : "failed",
					ts: Math.max(created, finished),
				},
				order: 1,
				taskId: t.id,
			});
		} else if (t.status === "cancelled" && typeof t.result === "string" && t.result.trim()) {
			staged.push({
				msg: {
					id: `rt-${t.id}-a`,
					role: "assistant",
					text: t.result,
					ts: Math.max(created, finished),
				},
				order: 1,
				taskId: t.id,
			});
		}
	}
	staged.sort((a, b) => a.msg.ts - b.msg.ts || a.taskId - b.taskId || a.order - b.order);
	return staged.map((s) => s.msg);
}

function sameDirectMessages(a: readonly DirectPeerMessage[], b: readonly DirectPeerMessage[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i++) {
		if (a[i].id !== b[i].id || a[i].role !== b[i].role || a[i].text !== b[i].text || a[i].asked?.length !== b[i].asked?.length) return false;
	}
	return true;
}

function persistDirectChatMessages(file: string, messages: readonly DirectPeerMessage[]): void {
	if (!fs.existsSync(file)) return;
	try {
		const rawLines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
		if (!rawLines[0]) return;
		const head = JSON.parse(rawLines[0]);
		if (head?.type !== "meta") return;
		const content = `${[rawLines[0], ...messages.map((m) => JSON.stringify(m))].join("\n")}\n`;
		atomicWrite(file, content, 0o600);
	} catch {}
}

interface ServerHttpStream {
	reader: ReadableStreamDefaultReader<Uint8Array>;
	ac: AbortController;
	pending: Buffer;
}

async function readHttpChunk(entry: ServerHttpStream, maxBytes: number): Promise<{ chunk: Buffer; done: boolean }> {
	const parts: Buffer[] = [];
	let size = 0;
	if (entry.pending.length > 0) {
		if (entry.pending.length >= maxBytes) {
			const chunk = entry.pending.subarray(0, maxBytes);
			entry.pending = entry.pending.subarray(maxBytes);
			return { chunk, done: false };
		}
		parts.push(entry.pending);
		size = entry.pending.length;
		entry.pending = Buffer.alloc(0);
	}
	while (size < maxBytes) {
		const { value, done } = await entry.reader.read();
		if (done) return { chunk: parts.length ? Buffer.concat(parts, size) : Buffer.alloc(0), done: true };
		if (!value || !value.byteLength) continue;
		const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
		if (size + buf.length > maxBytes) {
			const take = maxBytes - size;
			parts.push(buf.subarray(0, take));
			entry.pending = Buffer.from(buf.subarray(take));
			return { chunk: Buffer.concat(parts, maxBytes), done: false };
		}
		parts.push(buf);
		size += buf.length;
	}
	return { chunk: Buffer.concat(parts, size), done: false };
}

interface ActiveLanWaiter {
	req: PendingLanRequest;
	resolve: (decision: { allow: boolean; peer?: PeerRecord }) => void;
}

const rateOf = (v: unknown): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined);

function sanitizeCatalog(raw: unknown): RemoteAgentInfo[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object" && typeof (a as Record<string, unknown>).id === "string"))
		.map((a) => ({
			id: String(a.id),
			...(typeof a.main === "boolean" ? { main: a.main } : {}),
			...(isAgentName(a.name) ? { name: a.name } : {}),
			...(a.description ? { description: String(a.description) } : {}),
			...(a.model ? { model: String(a.model) } : {}),
			...(a.thinking ? { thinking: String(a.thinking) } : {}),
			...(a.mode ? { mode: String(a.mode) } : {}),
		}));
}

function atomicWrite(file: string, content: string, mode = 0o600): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
	fs.writeFileSync(tmp, content, { mode });
	fs.renameSync(tmp, file);
}

function parseSshHost(raw: string): string {
	try {
		const parsed = sshHost(raw);
		if (!parsed) throw new PeerError("bad_request", "missing SSH host");
		return parsed.host;
	} catch (e) {
		if (e instanceof PeerError) throw e;
		throw new PeerError("bad_request", errText(e));
	}
}

export class PeerManager {
	private cfg: PineConfig;
	private bus: Bus;
	private log: Logger;
	private dir: string;
	private chatsDir: string;
	private identityFile: string;
	private peersFile: string;
	private borrowedFile: string;
	private limitedFile: string;
	readonly identity: PeerIdentity;
	readonly artifacts: ArtifactStore;

	private peers = new Map<string, PeerRecord>();
	private byPeerId = new Map<string, PeerRecord>();
	private channels = new Map<string, PeerChannel>();
	private ephemeralChannels = new Map<PeerChannel, PeerRecord>();
	private catalogs = new Map<string, RemoteAgentInfo[]>();
	/** The models each peer lends us, kept in data/peers/models.json so that a conversation on one is known before the peer is connected. */
	private borrowed = new Map<string, LentModel[]>();
	private lender?: ModelLender;
	private onBorrowed?: () => void;
	/** Calls of our models that a peer has open, by its name: ended when the owner stops lending. */
	private lentCalls = new Map<string, Set<LentCall>>();
	private modelEvents = new WeakMap<PeerChannel, Map<string, (ev: unknown) => void>>();
	private a2aCardCache = new Map<string, { cards: A2AAgentCard[]; refreshedAt: number }>();
	private a2aArtifactRefs = new Map<string, Map<string, ConversationArtifactMeta>>();
	private artifactInFlight = new Map<string, Promise<StagedArtifactRecord>>();
	private a2a?: ShareA2AProvider;
	private invites: InviteStore;
	private lanGate: LanPairingGate;
	private lanWaiters = new Map<string, ActiveLanWaiter>();
	private lanOutgoing = new Map<string, OutgoingLanPairing>();
	private lanOutgoingCancel = new Map<string, () => void>();
	private limiter: RateLimiter;
	private host?: MeetHost;
	private lan?: LanPeerDiscovery;
	private executor?: IncomingDelegateExecutor;
	private controlTarget?: ControlTarget;
	private shares?: ShareManager;
	private clientSseByChannel = new WeakMap<PeerChannel, Map<string, { onChunk: (data: string) => void; onEnd: () => void }>>();
	private activeDirectChats = new Map<string, ActiveDirectChat>();
	private syncingDirectChats = new Map<string, Promise<DirectPeerChatSnapshot>>();
	private dialing = new Map<string, Promise<{ peer: PeerRecord; channel: PeerChannel }>>();
	private reconnectTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private stopped = false;

	constructor(opts: { cfg: PineConfig; bus: Bus; log: Logger; now?: () => number; artifacts?: ArtifactStore }) {
		this.cfg = opts.cfg;
		this.bus = opts.bus;
		this.log = opts.log;
		this.artifacts = opts.artifacts ?? new ArtifactStore({ dir: path.join(opts.cfg.dataDir, "artifacts") });
		this.invites = new InviteStore(opts.now);
		this.lanGate = new LanPairingGate(opts.now);
		this.limiter = new RateLimiter(opts.now);
		this.dir = path.join(opts.cfg.dataDir, "peers");
		this.chatsDir = path.join(this.dir, "chats");
		this.identityFile = path.join(this.dir, "identity.key");
		this.peersFile = path.join(this.dir, "peers.json");
		this.borrowedFile = path.join(this.dir, "models.json");
		this.limitedFile = path.join(this.dir, "models-only.json");
		fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		this.identity = this.loadOrCreateIdentity();
		this.loadPeers();
		this.loadBorrowed();
	}

	setModelLender(lender: ModelLender): void {
		this.lender = lender;
	}

	/** Called when what the peers lend us has changed. */
	setBorrowedListener(fn: () => void): void {
		this.onBorrowed = fn;
	}

	/** The models each paired peer lends us. */
	borrowedModels(): Map<string, LentModel[]> {
		return new Map([...this.borrowed].filter(([name, list]) => list.length && this.peers.has(name)));
	}

	setDelegateExecutor(fn: IncomingDelegateExecutor): void {
		this.executor = fn;
	}

	setShareManager(shares: ShareManager): void {
		this.shares = shares;
	}

	setA2AProvider(a2a: ShareA2AProvider): void {
		this.a2a = a2a;
	}

	/** Ensure the WebRTC MeetHost is running so guest share links can connect. */
	ensureMeetHostForShares(): { service: string; peerId: string } {
		if (!webrtcAvailable()) {
			throw new PeerError("offline", `WebRTC is unavailable on this host (${webrtcReason() || "node-datachannel missing"})`);
		}
		if (!this.cfg.peers.enabled) {
			throw new PeerError("forbidden", "Enable P2P peers in Settings > Pair to share conversations");
		}
		if (!this.host) this.startHost();
		return { service: resolveMeetService(this.cfg.peers.service), peerId: this.identity.peerId };
	}

	start(): void {
		this.stopped = false;
		const hasRtcPeer = [...this.peers.values()].some((p) => p.transport === "webrtc");
		const hasShares = Boolean(this.shares?.hasActiveShares());
		if (this.cfg.peers.enabled || hasRtcPeer || hasShares) {
			this.cfg.peers.enabled = true;
			this.startHost();
		}
		this.lan = new LanPeerDiscovery(this.identity.peerId, this.cfg.peers.service, this.log, () => this.emitChanged());
		if (this.cfg.peers.enabled && this.cfg.peers.visible) {
			this.lan.setVisible(true);
			this.lan.startBrowse();
		}
		// Warm catalogs for already-paired SSH and WebRTC peers lazily in the background without blocking startup.
		for (const peer of this.peers.values()) {
			if (peer.transport === "ssh" && peer.sshHost) {
				void this.refreshCatalog(peer.name).catch(() => this.scheduleReconnect(peer.name));
			} else if (peer.transport === "webrtc" && this.cfg.peers.enabled && webrtcAvailable()) {
				void this.refreshCatalog(peer.name).catch(() => this.scheduleReconnect(peer.name));
			}
		}
	}

	stop(): void {
		this.stopped = true;
		for (const t of this.reconnectTimers.values()) clearTimeout(t);
		this.reconnectTimers.clear();
		this.dialing.clear();
		this.host?.stop();
		this.host = undefined;
		this.lan?.stop();
		this.lan = undefined;
		for (const w of this.lanWaiters.values()) w.resolve({ allow: false });
		this.lanWaiters.clear();
		for (const cancel of this.lanOutgoingCancel.values()) cancel();
		this.lanOutgoingCancel.clear();
		this.lanOutgoing.clear();
		for (const active of this.activeDirectChats.values()) active.ac.abort();
		this.activeDirectChats.clear();
		for (const ch of this.channels.values()) ch.close();
		this.channels.clear();
		for (const ch of this.ephemeralChannels.keys()) ch.close();
		this.ephemeralChannels.clear();
	}

	private startHost(): void {
		this.host?.stop();
		this.host = new MeetHost({
			identity: this.identity,
			service: this.cfg.peers.service,
			log: this.log,
			onStream: (stream) => void this.acceptStream(stream, { sshOwner: false }),
			onStatus: () => this.emitChanged(),
		});
		this.host.start();
	}

	private loadOrCreateIdentity(): PeerIdentity {
		if (fs.existsSync(this.identityFile)) {
			const pem = fs.readFileSync(this.identityFile, "utf8");
			return identityFromPrivateKey(pem);
		}
		const id = generatePeerIdentity();
		atomicWrite(this.identityFile, id.privateKeyPem, 0o600);
		return id;
	}

	private loadPeers(): void {
		this.peers.clear();
		this.byPeerId.clear();
		const read = (file: string): any[] => {
			if (!fs.existsSync(file)) return [];
			try {
				const raw = JSON.parse(fs.readFileSync(file, "utf8"));
				return Array.isArray(raw) ? raw : [];
			} catch (err) {
				this.log.warn(`could not load ${path.basename(file)}: ${errText(err)}`);
				return [];
			}
		};
		// Those with models alone come first: one that is in both files (a stop between the two writes) has the lesser rights.
		for (const [file, access] of [[this.limitedFile, "models"], [this.peersFile, "full"]] as const) {
			for (const item of read(file)) {
				if (!item || typeof item !== "object" || !validPeerName(item.name) || this.peers.has(item.name)) continue;
				const rec: PeerRecord = {
					name: item.name,
					...(isPeerLabel(item.label) ? { label: item.label } : {}),
					peerId: typeof item.peerId === "string" ? item.peerId : "",
					publicKey: typeof item.publicKey === "string" ? item.publicKey : "",
					...peerRights({ access }),
					models: checkLentList(item.models),
					modelRate: rateOf(item.modelRate) ?? 0,
					transport: item.transport === "ssh" ? "ssh" : "webrtc",
					...(typeof item.sshHost === "string" && item.sshHost ? { sshHost: item.sshHost } : {}),
					...(typeof item.service === "string" && item.service
						? { service: item.service.trim().replace(/\/+$/, "").toLowerCase() === LEGACY_MEET_SERVICE ? DEFAULT_MEET_SERVICE : item.service }
						: {}),
					addedAt: typeof item.addedAt === "number" ? item.addedAt : Date.now(),
				};
				if (rec.peerId && this.byPeerId.has(rec.peerId)) continue;
				this.peers.set(rec.name, rec);
				if (rec.peerId) this.byPeerId.set(rec.peerId, rec);
			}
		}
	}

	/**
	 * Peers with models alone have a file of their own: a pine from before there were any gives whoever is in
	 * peers.json full access, and one it does not find there it refuses.
	 */
	private savePeers(): void {
		const list = [...this.peers.values()].sort((a, b) => a.name.localeCompare(b.name));
		const write = (file: string, of: PeerRecord[]) => atomicWrite(file, `${JSON.stringify(of, null, 2)}\n`, 0o600);
		write(this.limitedFile, list.filter((p) => p.access === "models"));
		write(this.peersFile, list.filter((p) => p.access !== "models"));
	}

	/** The address and name of a peer that is being paired. */
	private nameFor(given: string): { name: string; label?: string } {
		const label = tidyPeerLabel(given);
		if (!isPeerLabel(label)) throw new PeerError("bad_request", `invalid peer name "${given}" (up to ${MAX_PEER_LABEL} characters, with a letter or digit, and none of < > " \`)`);
		if (validPeerName(label)) {
			if (this.peers.has(label)) throw new PeerError("bad_request", `peer "${label}" already exists`);
			return { name: label };
		}
		this.checkLabelFree(label);
		return { name: this.uniquePeerName(peerAddressFrom(label) || "peer"), label };
	}

	private checkLabelFree(label: string, own?: PeerRecord): void {
		const key = peerLabelKey(label);
		for (const p of this.peers.values()) if (p !== own && (peerLabelKey(peerLabel(p)) === key || p.name === key)) throw new PeerError("bad_request", `another paired computer is already called "${peerLabel(p)}"`);
	}

	/** Pairing again by another way never gives a computer more than the owner left it with. */
	private refuseLimited(peerId: string): void {
		const known = this.byPeerId.get(peerId);
		if (known?.access === "models") throw new PeerError("bad_request", `already paired as "${peerLabel(known)}", with models only. Change its access in Settings > Pair`);
	}

	private loadBorrowed(): void {
		if (!fs.existsSync(this.borrowedFile)) return;
		try {
			const raw = JSON.parse(fs.readFileSync(this.borrowedFile, "utf8"));
			for (const [name, list] of Object.entries(raw ?? {})) if (this.peers.has(name)) this.borrowed.set(name, readLentModels(list));
		} catch (err) {
			this.log.warn(`could not load the models peers share: ${errText(err)}`);
		}
	}

	private saveBorrowed(): void {
		atomicWrite(this.borrowedFile, `${JSON.stringify(Object.fromEntries(this.borrowed), null, 2)}\n`, 0o600);
		this.onBorrowed?.();
	}

	/** What a peer's catalog says: its agents, and the models it lends us (an older pine names none). */
	private takeCatalog(peerName: string, raw: { agents?: unknown; models?: unknown } | undefined): RemoteAgentInfo[] {
		const list = sanitizeCatalog(raw?.agents);
		this.catalogs.set(peerName, list);
		const models = readLentModels(raw?.models);
		if (JSON.stringify(models) !== JSON.stringify(this.borrowed.get(peerName) ?? [])) {
			if (models.length) this.borrowed.set(peerName, models);
			else this.borrowed.delete(peerName);
			this.saveBorrowed();
		}
		this.emitChanged();
		return list;
	}

	/** What a peer is told of this pine: the agents it may call, and the models the owner lends it. */
	private async catalogFor(name: string, fallback: PeerRecord): Promise<{ agents: RemoteAgentInfo[]; models?: LentModel[] }> {
		const live = () => this.peers.get(name) ?? fallback;
		const all = live().models?.length && this.lender ? await this.lender.list() : [];
		// The record is read again after the wait: the owner may have stopped lending meanwhile.
		const peer = live();
		const models = all.filter((m) => modelLentTo(peer, m.ref));
		return { agents: catalogForPeer(peer, this.localCatalog()), ...(models.length ? { models } : {}) };
	}

	/** Run a peer's request on one of this pine's models, with this pine's sign-in. */
	private async lend(peer: PeerRecord, params: unknown, onEvent: (ev: LentEvent) => void, signal: AbortSignal): Promise<Record<string, unknown>> {
		const checked = enforceIncomingModelCall(peer, params, this.limiter);
		if (!this.lender) throw new PeerError("internal", "models are not ready");
		const open = this.lentCalls.get(peer.name) ?? new Set<LentCall>();
		if (open.size >= MAX_LENT_CALLS) throw new PeerError("rate_limited", `more than ${MAX_LENT_CALLS} model requests at a time`);
		const call: LentCall = { ref: checked.ref, ac: new AbortController() };
		open.add(call);
		this.lentCalls.set(peer.name, open);
		try {
			const answer = await this.lender.call(checked, peer, onEvent, AbortSignal.any([signal, call.ac.signal])).catch((err) => {
				if (!call.ac.signal.aborted) throw err;
			});
			if (!answer || call.ac.signal.aborted) throw new PeerError("forbidden", "this model is no longer shared");
			return answer;
		} finally {
			open.delete(call);
			if (!open.size && this.lentCalls.get(peer.name) === open) this.lentCalls.delete(peer.name);
		}
	}

	/** Send a request to a model a peer lends us; its events go to `onEvent` as they come. */
	async askModel(peerName: string, request: { model: string; messages: unknown[]; options: LentOptions }, onEvent: (ev: unknown) => void, signal?: AbortSignal): Promise<unknown> {
		const { channel } = await this.ensureChannel(peerName);
		const events = this.modelEvents.get(channel);
		if (!events) throw new PeerError("offline", "peer connection closed");
		const rid = crypto.randomUUID();
		events.set(rid, onEvent);
		try {
			return await channel.call("model.stream", { rid, ...request }, signal);
		} finally {
			events.delete(rid);
		}
	}

	private emitChanged(): void {
		this.bus.publish("peer/changed", { count: this.peers.size, hostOnline: Boolean(this.host?.isOnline) }, { source: "peers" });
	}

	private localCatalog(): RemoteAgentInfo[] {
		return Object.values(this.cfg.agents).map((a) => ({
			id: a.id,
			...(a.id === mainAgentId(this.cfg) ? { main: true } : {}),
			...(a.name ? { name: a.name } : {}),
			description: purposeOf(a) || a.description || undefined,
			model: a.model || this.cfg.defaults.model || undefined,
			thinking: a.thinking || this.cfg.defaults.thinking || undefined,
			mode: a.mode || this.cfg.defaults.mode || undefined,
		}));
	}

	private isOnline(name: string): boolean {
		const ch = this.channels.get(name);
		return Boolean(ch && !ch.isClosed);
	}

	get(name: string): PeerRecord | undefined {
		return this.peers.get(name);
	}

	/**
	 * Verify whether an Ed25519-authenticated `peerId` belongs to a locally paired `trust: "owner"`,
	 * `approval: "auto"` peer (and, when `agentId` is supplied, that `agentId` is exposed to that peer).
	 * Also surfaces `files` (`peer.files`) so room artifact transfer honors per-peer file permission.
	 */
	ownerPeerTrust(peerId: string, agentId?: string): { owner: boolean; peerName?: string; files?: boolean } {
		if (!peerId) return { owner: false };
		for (const p of this.peers.values()) {
			if (p.peerId !== peerId) continue;
			if (p.trust !== "owner" || p.approval !== "auto") continue;
			if (agentId) {
				const allowed = catalogForPeer(p, this.localCatalog()).some((a) => a.id === agentId);
				if (!allowed) continue;
			}
			return { owner: true, peerName: p.name, files: Boolean(p.files) };
		}
		return { owner: false };
	}

	list(): PeerSummary[] {
		return [...this.peers.values()]
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((p) => ({
				name: p.name,
				label: peerLabel(p),
				access: p.access ?? "full",
				peerId: p.peerId,
				shortId: (p.peerId || p.name).slice(0, 8),
				trust: p.trust,
				agents: [...p.agents],
				approval: p.approval,
				rateLimit: p.rateLimit,
				usage: this.limiter.usage(p.peerId || p.name),
				files: p.files,
				models: [...(p.models ?? [])],
				modelRate: p.modelRate ?? 0,
				modelUsage: this.limiter.usage(`models:${p.peerId || p.name}`),
				borrowed: (this.borrowed.get(p.name) ?? []).map((m) => m.ref),
				transport: p.transport,
				...(p.sshHost ? { sshHost: p.sshHost } : {}),
				...(p.service ? { service: p.service } : {}),
				online: this.isOnline(p.name),
				remoteAgents: [...(this.catalogs.get(p.name) ?? [])],
				addedAt: p.addedAt,
			}));
	}

	status() {
		const pause = this.lanGate.isPaused();
		return {
			peerId: this.identity.peerId,
			shortId: this.identity.peerId.slice(0, 8),
			publicKey: this.identity.publicKey,
			enabled: this.cfg.peers.enabled,
			visible: this.cfg.peers.visible,
			service: this.cfg.peers.service,
			webrtcAvailable: webrtcAvailable(),
			webrtcReason: webrtcReason(),
			hostOnline: Boolean(this.host?.isOnline),
			peers: this.list(),
			invites: this.invites.list(),
			nearby: this.cfg.peers.enabled ? (this.lan?.peekNearby() ?? []).filter((n) => !this.byPeerId.has(n.peerId)) : [],
			lanPending: this.lanGate.list(),
			lanOutgoing: [...this.lanOutgoing.values()],
			lanPausedUntil: pause.paused ? pause.until : 0,
		};
	}

	/** All cached remote agents across all paired peers (for Desktop AgentPicker & direct chat). */
	allRemoteAgents(): RemoteTargetEntry[] {
		const out: RemoteTargetEntry[] = [];
		for (const peer of this.peers.values()) {
			const agents = this.catalogs.get(peer.name) ?? [];
			const online = this.isOnline(peer.name);
			for (const a of agents) {
				out.push({
					target: `${a.id}@${peer.name}`,
					agent: a.id,
					peer: peer.name,
					label: remoteAgentLabel(a, peerLabel(peer)),
					...(a.name ? { name: a.name } : {}),
					...(a.main !== undefined ? { main: a.main } : {}),
					description: a.description,
					...(a.model ? { model: a.model } : {}),
					...(a.thinking ? { thinking: a.thinking } : {}),
					...(a.mode ? { mode: a.mode } : {}),
					online,
					trust: peer.trust,
					files: peer.files,
				});
			}
		}
		return out.sort((a, b) => a.target.localeCompare(b.target));
	}

	/**
	 * Cached remote targets that `agent` is allowed to delegate to at `trust`.
	 * Purely synchronous (reads in-memory cache) so `<pine-note>` stays fast and prompt-cache safe.
	 */
	remoteAgentsFor(agent: AgentConfig, trust: Trust): RemoteTargetEntry[] {
		const isMain = agent.id === mainAgentId(this.cfg);
		let patterns: string[];
		if (trust === "untrusted") {
			if (agent.untrusted === false) return [];
			patterns = agent.untrusted.delegates;
		} else {
			patterns = agent.delegates;
		}
		return this.allRemoteAgents().filter((entry) => matchRemoteDelegate(patterns, entry.agent, entry.peer, { isMain, trust }));
	}

	/** Whether `agent` at `trust` is permitted to delegate to `<remoteAgent>@<peerName>`. */
	canDelegateRemote(agent: AgentConfig, trust: Trust, remoteAgent: string, peerName: string): boolean {
		if (!this.peers.has(peerName)) return false;
		const isMain = agent.id === mainAgentId(this.cfg);
		if (trust === "untrusted") {
			if (agent.untrusted === false) return false;
			return matchRemoteDelegate(agent.untrusted.delegates, remoteAgent, peerName, { isMain: false, trust: "untrusted" });
		}
		return matchRemoteDelegate(agent.delegates, remoteAgent, peerName, { isMain, trust: "owner" });
	}

	/** Whether `agent` at `trust` has any remote delegate pattern configured (or is main with paired peers). */
	hasConfiguredRemoteDelegates(agent: AgentConfig, trust: Trust): boolean {
		if (this.peers.size === 0) return false;
		const isMain = agent.id === mainAgentId(this.cfg);
		if (isMain && trust === "owner") return true;
		const patterns = trust === "untrusted" ? (agent.untrusted === false ? [] : agent.untrusted.delegates) : agent.delegates;
		return patterns.some((p) => p.includes("@"));
	}

	/** Current rolling hourly request count for a peer. */
	usageOf(peerName: string): number {
		const rec = this.peers.get(peerName);
		return rec ? this.limiter.usage(rec.peerId || rec.name) : 0;
	}

	/** Prune direct peer chat files not updated for `maxAgeMs`. */
	pruneChats(maxAgeMs: number): number {
		if (maxAgeMs <= 0 || !fs.existsSync(this.chatsDir)) return 0;
		const cutoff = Date.now() - maxAgeMs;
		let removed = 0;
		for (const file of fs.readdirSync(this.chatsDir)) {
			if (!file.endsWith(".jsonl")) continue;
			const full = path.join(this.chatsDir, file);
			try {
				const st = fs.statSync(full);
				if (st.mtimeMs < cutoff) {
					fs.unlinkSync(full);
					removed++;
				}
			} catch {}
		}
		return removed;
	}

	/** Update `pine.json` peers settings (`enabled`, `visible`, `service`) and apply live. */
	setSettings(patch: { enabled?: boolean; visible?: boolean; service?: string }): void {
		const next = { ...this.cfg.peers };
		if (typeof patch.enabled === "boolean") next.enabled = patch.enabled;
		if (typeof patch.visible === "boolean") next.visible = patch.visible;
		if (typeof patch.service === "string") {
			next.service = patch.service.trim()
				? normalizeMeetService(patch.service)
				: resolveMeetService(undefined, process.env.PINE_PEER_SERVICE);
		}
		this.cfg.peers = next;

		const file = path.join(this.cfg.home, "pine.json");
		try {
			const raw = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
			raw.peers = {
				enabled: next.enabled,
				visible: next.visible,
				...(next.service !== DEFAULT_MEET_SERVICE ? { service: next.service } : {}),
			};
			atomicWrite(file, `${JSON.stringify(raw, null, 2)}\n`, 0o600);
		} catch (err) {
			this.log.warn(`could not persist pine.json peers settings: ${errText(err)}`);
		}

		if (next.enabled) this.startHost();
		else {
			this.host?.stop();
			this.host = undefined;
		}
		this.lan?.setService(next.service);
		this.lan?.setVisible(next.enabled && next.visible);
		if (!next.enabled) this.lan?.stopBrowse();
		else if (next.visible) this.lan?.startBrowse();
		this.emitChanged();
	}

	private uniquePeerName(base: string): string {
		const clean = base.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 28) || "peer";
		if (!this.peers.has(clean)) return clean;
		for (let i = 2; i < 100; i++) {
			const candidate = `${clean}-${i}`;
			if (!this.peers.has(candidate)) return candidate;
		}
		return `${clean}-${crypto.randomBytes(2).toString("hex")}`;
	}

	private nearbyPeerBase(host: string | undefined, peerId: string): string {
		const stripped = host?.trim().replace(/\.local\.?$/i, "").replace(/\.+$/, "");
		return stripped || `pine-${peerId.slice(0, 6)}`;
	}

	/** Add a peer reached directly via SSH (`ssh <host> pine peer stdio`). */
	async addSsh(opts: {
		name: string;
		host: string;
		access?: PeerAccess;
		trust?: PeerTrust;
		agents?: string[];
		approval?: PeerApproval;
		rateLimit?: number;
		files?: boolean;
		dialOverride?: () => Duplex;
	}): Promise<PeerSummary> {
		const called = this.nameFor(opts.name);
		const host = opts.dialOverride ? opts.host : parseSshHost(opts.host);

		const rec: PeerRecord = {
			...called,
			peerId: "",
			publicKey: "",
			...peerRights(opts),
			transport: "ssh",
			sshHost: host,
			addedAt: Date.now(),
		};

		// Connect immediately to verify reachability, learn remote Ed25519 identity, and fetch catalog.
		const stream = opts.dialOverride ? opts.dialOverride() : dialSshPeer(host, called.name);
		const auth = await authenticateChannel(stream, this.identity, (remote) => remote);
		try {
			this.refuseLimited(auth.peerId);
		} catch (err) {
			stream.destroy();
			throw err;
		}
		rec.peerId = auth.peerId;
		rec.publicKey = auth.publicKey;

		this.peers.set(rec.name, rec);
		this.byPeerId.set(rec.peerId, rec);
		this.savePeers();
		this.attachChannel(rec, stream, auth.reader);
		await this.refreshCatalog(rec.name);
		this.emitChanged();
		return this.list().find((p) => p.name === rec.name)!;
	}

	/** Create a single-use P2P invite link (`pine://peer#<service>.<peerId>.<secret>`, 10 min TTL). */
	createInvite(opts: {
		name: string;
		access?: PeerAccess;
		trust?: PeerTrust;
		agents?: string[];
		approval?: PeerApproval;
		rateLimit?: number;
		files?: boolean;
	}): CreatedInvite {
		const called = this.nameFor(opts.name);
		const created = this.invites.create({
			...called,
			...peerRights(opts),
			service: this.cfg.peers.service,
			peerId: this.identity.peerId,
		});
		if (!this.host) {
			this.cfg.peers.enabled = true;
			this.startHost();
		}
		this.emitChanged();
		return created;
	}

	revokeInvite(id: string): boolean {
		const ok = this.invites.revoke(id);
		if (ok) this.emitChanged();
		return ok;
	}

	/**
	 * Join a remote peer using its single-use P2P invite link.
	 * Safe default for untrusted peers: exposes `agents: []` locally so joining never exposes your agents by surprise.
	 */
	async joinInvite(opts: {
		link: string;
		name?: string;
		access?: PeerAccess;
		trust?: PeerTrust;
		agents?: string[];
		approval?: PeerApproval;
		rateLimit?: number;
		files?: boolean;
		dialOverride?: (service: string, peerId: string) => Promise<Duplex>;
	}): Promise<PeerSummary> {
		const parsed = parseInviteLink(opts.link);
		if (parsed.peerId === this.identity.peerId) throw new PeerError("bad_request", "cannot pair with yourself");
		const existing = this.byPeerId.get(parsed.peerId);
		if (existing) throw new PeerError("bad_request", `already paired with this Pine as "${existing.name}"`);

		const given = opts.name?.trim() || this.uniquePeerName(`peer-${parsed.peerId.slice(0, 6)}`);
		const called = this.nameFor(given);
		const alias = called.name;

		const stream = opts.dialOverride
			? await opts.dialOverride(parsed.service, parsed.peerId)
			: await dialWebRtcPeer(parsed.service, parsed.peerId, alias);

		const auth = await authenticateChannel(
			stream,
			this.identity,
			(remote) => (remote.peerId === parsed.peerId ? remote : undefined),
			{ inviteSecret: parsed.secret },
		);

		const rec: PeerRecord = {
			...called,
			peerId: auth.peerId,
			publicKey: auth.publicKey,
			...peerRights(opts),
			transport: "webrtc",
			service: parsed.service,
			addedAt: Date.now(),
		};

		this.peers.set(rec.name, rec);
		this.byPeerId.set(rec.peerId, rec);
		this.savePeers();
		this.attachChannel(rec, stream, auth.reader);
		await this.refreshCatalog(rec.name);
		this.emitChanged();
		return this.list().find((p) => p.name === rec.name)!;
	}

	/** Modify a paired peer's permissions, alias, or SSH host. */
	updatePeer(
		name: string,
		patch: { label?: string; access?: PeerAccess; trust?: PeerTrust; agents?: string[]; approval?: PeerApproval; rateLimit?: number; files?: boolean; models?: string[]; modelRate?: number; sshHost?: string },
	): PeerSummary {
		const rec = this.peers.get(name);
		if (!rec) throw new PeerError("bad_request", `peer "${name}" not found`);

		let nextSshHost: string | undefined;
		if (patch.sshHost !== undefined) {
			if (rec.transport !== "ssh") throw new PeerError("bad_request", `peer "${rec.name}" does not use SSH transport`);
			nextSshHost = parseSshHost(patch.sshHost);
		}

		// The name alone: conversations, permissions, targets and models go by the address, which stays.
		if (patch.label !== undefined) {
			const label = tidyPeerLabel(patch.label);
			if (!isPeerLabel(label)) throw new PeerError("bad_request", `"${patch.label}" cannot be a computer's name: up to ${MAX_PEER_LABEL} characters, with a letter or digit, and none of < > " \``);
			this.checkLabelFree(label, rec);
			rec.label = label;
		}
		if (patch.trust === "owner" || patch.trust === "untrusted") rec.trust = patch.trust;
		if (Array.isArray(patch.agents)) rec.agents = patch.agents.map(String);
		if (patch.approval === "ask" || patch.approval === "auto") rec.approval = patch.approval;
		if (typeof patch.rateLimit === "number" && Number.isInteger(patch.rateLimit) && patch.rateLimit >= 0) rec.rateLimit = patch.rateLimit;
		if (typeof patch.files === "boolean") rec.files = patch.files;
		const narrowed = patch.access === "models" && rec.access !== "models";
		if (patch.access === "full" && rec.access === "models") {
			delete rec.access;
			Object.assign(rec, peerRights({}));
		} else if (patch.access === "models" || rec.access === "models") Object.assign(rec, peerRights({ access: "models" }));
		if (Array.isArray(patch.models)) rec.models = checkLentList(patch.models);
		const modelRate = rateOf(patch.modelRate);
		if (modelRate !== undefined) rec.modelRate = modelRate;
		// What the owner no longer lends stops now, an answer in the middle too.
		for (const call of this.lentCalls.get(rec.name) ?? []) if (!modelLentTo(rec, call.ref)) call.ac.abort();

		const sshChanged = nextSshHost !== undefined && nextSshHost !== rec.sshHost;
		if (sshChanged) {
			rec.sshHost = nextSshHost;
			this.clearReconnect(name);
			this.clearReconnect(rec.name);
			const old = this.channels.get(rec.name);
			if (old) {
				this.channels.delete(rec.name);
				old.close();
			}
		}

		this.savePeers();
		if (narrowed) {
			// What it has open here (streams, tasks, terminals) ends with its connections, and it comes back with the rights it has now.
			this.a2a?.cancelGrant(`peer:${rec.name}`);
			for (const [open, by] of this.ephemeralChannels) if (by.peerId === rec.peerId) open.close();
			this.channels.get(rec.name)?.close();
			if (!this.stopped) void this.refreshCatalog(rec.name).catch(() => {});
		}
		const ch = this.channels.get(rec.name);
		if (ch) this.pushCatalogToChannel(rec, ch);
		else if (sshChanged && !this.stopped) this.scheduleReconnect(rec.name);
		this.emitChanged();
		return this.list().find((p) => p.name === rec.name)!;
	}

	/** Push the latest local agent catalog to every currently open peer channel. */
	notifyLocalAgentsChanged(): void {
		for (const [peerName, ch] of this.channels) {
			const rec = this.peers.get(peerName);
			if (rec) this.pushCatalogToChannel(rec, ch);
		}
		for (const [ch, rec] of this.ephemeralChannels) {
			this.pushCatalogToChannel(rec, ch);
		}
	}

	private pushCatalogToChannel(peer: PeerRecord, channel: PeerChannel): void {
		if (channel.isClosed) return;
		void this.catalogFor(peer.name, peer)
			.then((catalog) => channel.notify("catalog", catalog))
			.catch((err) => this.log.debug(`could not send the catalog to ${peer.name}: ${errText(err)}`));
	}

	/** Immediately revoke a peer, closing any active connection and clearing cached state. */
	removePeer(name: string): boolean {
		const rec = this.peers.get(name);
		if (!rec) return false;
		this.peers.delete(name);
		if (rec.peerId) this.byPeerId.delete(rec.peerId);
		this.clearReconnect(name);
		for (const [key, active] of this.activeDirectChats) {
			if (active.peer === name) {
				active.ac.abort();
				this.activeDirectChats.delete(key);
			}
		}
		const ch = this.channels.get(name);
		if (ch) {
			this.channels.delete(name);
			ch.close();
		}
		this.a2a?.cancelGrant(`peer:${name}`);
		this.catalogs.delete(name);
		if (this.borrowed.delete(name)) this.saveBorrowed();
		this.a2aCardCache.delete(name);
		this.a2aArtifactRefs.delete(name);
		this.artifacts.revokeRemoteShare(`peer:${name}`);
		this.limiter.clear(rec.peerId || rec.name);
		this.limiter.clear(`models:${rec.peerId || rec.name}`);
		this.savePeers();
		this.emitChanged();
		return true;
	}

	/** Discover nearby Pine instances advertising `_pine-peer._tcp` on the local network (cached + non-blocking refresh). */
	nearby(): NearbyPeer[] {
		return (this.lan?.listNearby() ?? []).filter((n) => !this.byPeerId.has(n.peerId));
	}

	/** Actively scan the local network for nearby Pine instances (burst mDNS query + short settle window). */
	async scanNearby(waitMs = 800): Promise<NearbyPeer[]> {
		if (!this.lan) return [];
		const list = await this.lan.scan(waitMs);
		return list.filter((n) => !this.byPeerId.has(n.peerId));
	}

	/**
	 * Initiate ADR 0005 LAN pairing with a discovered nearby peer:
	 * Dials via `/meet/join` carrying the Bonjour TXT nonce, computes the 4-digit SAS code,
	 * and waits for the target owner to confirm on their `PairingQuestion` toast.
	 */
	async pairNearby(opts: {
		peerId: string;
		name?: string;
		access?: PeerAccess;
		trust?: PeerTrust;
		agents?: string[];
		service?: string;
		nonce?: string;
		dialOverride?: (service: string, peerId: string) => Promise<Duplex>;
	}): Promise<{ peer: PeerSummary; code: string }> {
		const found = this.lan?.listNearby().find((n) => n.peerId === opts.peerId);
		const service = opts.service || found?.service;
		const lanNonce = opts.nonce || found?.nonce;
		if (!service || !lanNonce) throw new PeerError("offline", "nearby peer is no longer visible on this network");

		this.refuseLimited(opts.peerId);
		const given = opts.name?.trim() || this.uniquePeerName(this.nearbyPeerBase(found?.host, opts.peerId));
		const called = this.nameFor(given);
		const alias = called.name;

		const localNonce = crypto.randomBytes(32).toString("hex");
		const startedAt = Date.now();
		const outgoing: OutgoingLanPairing = {
			peerId: opts.peerId,
			shortId: opts.peerId.slice(0, 8),
			name: alias,
			startedAt,
		};
		this.lanOutgoingCancel.get(opts.peerId)?.();
		this.lanOutgoing.set(opts.peerId, outgoing);
		this.bus.publish("peer/nearby-outgoing", { ...outgoing }, { persist: false, source: "peers" });
		this.emitChanged();

		let cancelled = false;
		let activeStream: Duplex | undefined;
		let rejectCancel: ((err: Error) => void) | undefined;
		const cancelPromise = new Promise<never>((_res, rej) => {
			rejectCancel = rej;
		});
		cancelPromise.catch(() => {});
		const cancel = () => {
			if (cancelled) return;
			cancelled = true;
			activeStream?.destroy();
			rejectCancel?.(new PeerError("denied", "pairing cancelled"));
			if (this.lanOutgoing.delete(opts.peerId)) this.emitChanged();
		};
		this.lanOutgoingCancel.set(opts.peerId, cancel);

		try {
			const dialPromise = opts.dialOverride
				? opts.dialOverride(service, opts.peerId)
				: dialWebRtcPeer(service, opts.peerId, alias);
			dialPromise.then(
				(s) => {
					if (cancelled) s.destroy();
				},
				() => {},
			);
			const stream = await Promise.race([dialPromise, cancelPromise]);
			if (cancelled) {
				stream.destroy();
				throw new PeerError("denied", "pairing cancelled");
			}
			activeStream = stream;
			let sasCode = "";
			const auth = await authenticateChannel(
				stream,
				this.identity,
				(remote) => {
					if (cancelled || remote.peerId !== opts.peerId) return undefined;
					sasCode = deriveSasCode(this.identity.peerId, localNonce, remote.peerId, lanNonce);
					const withCode: OutgoingLanPairing = { ...outgoing, code: sasCode };
					this.lanOutgoing.set(opts.peerId, withCode);
					this.bus.publish("peer/nearby-outgoing", { ...withCode }, { persist: false, source: "peers" });
					this.emitChanged();
					return remote;
				},
				{ lanNonce, nonce: localNonce },
			);
			if (cancelled) {
				stream.destroy();
				throw new PeerError("denied", "pairing cancelled");
			}

			const rec: PeerRecord = {
				...called,
				peerId: auth.peerId,
				publicKey: auth.publicKey,
				...peerRights(opts),
				transport: "webrtc",
				service,
				addedAt: Date.now(),
			};
			this.peers.set(rec.name, rec);
			this.byPeerId.set(rec.peerId, rec);
			this.savePeers();
			this.lanOutgoing.delete(opts.peerId);
			this.attachChannel(rec, stream, auth.reader);
			await this.refreshCatalog(rec.name);
			this.emitChanged();
			return { peer: this.list().find((p) => p.name === rec.name)!, code: sasCode };
		} catch (err) {
			if (cancelled) throw new PeerError("denied", "pairing cancelled");
			throw err;
		} finally {
			if (this.lanOutgoingCancel.get(opts.peerId) === cancel) this.lanOutgoingCancel.delete(opts.peerId);
			if (this.lanOutgoing.delete(opts.peerId)) {
				this.emitChanged();
			}
		}
	}

	/** Cancel an in-flight outgoing ADR 0005 LAN pairing request and drop its stream. */
	cancelNearby(peerId: string): boolean {
		const cancel = this.lanOutgoingCancel.get(peerId);
		if (cancel) {
			cancel();
			return true;
		}
		if (this.lanOutgoing.delete(peerId)) {
			this.emitChanged();
			return true;
		}
		return false;
	}

	/** Owner answers a pending ADR 0005 LAN pairing toast on the target Pine. */
	answerNearby(
		id: string,
		allow: boolean,
		opts?: { name?: string; access?: PeerAccess; trust?: PeerTrust; agents?: string[] },
	): { ok: true; peer?: PeerSummary; pausedUntil?: number } | { ok: false; error: string } {
		// A name that cannot be used is said before the answer is spent.
		const chosen = allow && opts?.name?.trim() ? this.nameFor(opts.name) : undefined;
		const res = this.lanGate.answer(id, allow);
		if (!res.ok) return res;
		const waiter = this.lanWaiters.get(id);
		this.lanWaiters.delete(id);
		let created: PeerRecord | undefined;
		if (res.allow) {
			const nearbyHost = this.lan?.peekNearby().find((n) => n.peerId === res.request.peerId)?.host;
			const called = chosen ?? { name: this.uniquePeerName(this.nearbyPeerBase(nearbyHost, res.request.peerId)) };
			created = {
				...called,
				peerId: res.request.peerId,
				publicKey: res.request.publicKey,
				...peerRights(opts ?? {}),
				transport: "webrtc",
				service: this.cfg.peers.service,
				addedAt: Date.now(),
			};
			this.peers.set(created.name, created);
			this.byPeerId.set(created.peerId, created);
			this.savePeers();
		}
		waiter?.resolve({ allow: res.allow, peer: created });
		this.emitChanged();
		return {
			ok: true,
			...(created ? { peer: this.list().find((p) => p.name === created!.name) } : {}),
			...(res.pausedUntil ? { pausedUntil: res.pausedUntil } : {}),
		};
	}

	/** Accept an incoming stream from either WebRTC `/meet/host` or loopback SSH `/peers/stdio`. */
	async acceptStream(stream: Duplex, opts: { sshOwner: boolean; lanNonce?: string }): Promise<void> {
		try {
			type Accepted = { kind: "peer"; peer: PeerRecord } | { kind: "share"; pending: PendingGuestAuth };
			const auth = await authenticateChannel<Accepted>(stream, this.identity, async (remote) => {
				// 0. Conversation share guest: strictly isolated from PeerRecords and owner channels.
				if (remote.purpose === "share") {
					if (opts.sshOwner || !this.shares) {
						throw new PeerError("forbidden", "share_revoked");
					}
					const pending = this.shares.prepareGuestAuth(remote);
					return { kind: "share", pending };
				}

				// 1. Existing paired peer (verify public key still matches and wasn't revoked)
				const known = this.byPeerId.get(remote.peerId);
				if (known && known.publicKey === remote.publicKey) return { kind: "peer", peer: known };

				// 2. Single-use P2P invite secret
				if (remote.inviteSecret) {
					const inv = this.invites.consume(remote.inviteSecret);
					if (!inv) return undefined;
					const alias = this.peers.has(inv.name) ? this.uniquePeerName(inv.name) : inv.name;
					const rec: PeerRecord = {
						name: alias,
						...(inv.label ? { label: inv.label } : {}),
						peerId: remote.peerId,
						publicKey: remote.publicKey,
						...peerRights(inv),
						transport: "webrtc",
						service: inv.service,
						addedAt: Date.now(),
					};
					this.peers.set(rec.name, rec);
					this.byPeerId.set(rec.peerId, rec);
					this.savePeers();
					this.bus.publish("peer/joined", { name: rec.name, peerId: rec.peerId, trust: rec.trust }, { source: "peers" });
					this.emitChanged();
					return { kind: "peer", peer: rec };
				}

				// 3. Bonjour LAN pairing (ADR 0005): requires matching current LAN nonce + owner confirmation on toast
				const expectedLanNonce = opts.lanNonce ?? (this.lan ? this.lan.currentNonce : undefined);
				if (remote.lanNonce && this.cfg.peers.visible && expectedLanNonce && remote.lanNonce === expectedLanNonce) {
					const code = deriveSasCode(remote.peerId, remote.nonce, this.identity.peerId, remote.lanNonce);
					const gated = this.lanGate.request(remote.peerId, remote.publicKey, code);
					if ("error" in gated) return undefined;
					this.bus.publish(
						"peer/nearby-request",
						{ id: gated.id, peerId: gated.peerId, shortId: gated.peerId.slice(0, 8), code: gated.code, allowAt: gated.allowAt },
						{ source: "peers" },
					);
					this.emitChanged();
					const decision = await new Promise<{ allow: boolean; peer?: PeerRecord }>((resolve) => {
						const finish = (res: { allow: boolean; peer?: PeerRecord }) => {
							clearTimeout(timer);
							stream.off("close", onClose);
							this.lanWaiters.delete(gated.id);
							resolve(res);
						};
						const onClose = () => {
							if (!this.lanWaiters.has(gated.id)) return;
							this.lanGate.cancel(gated.id);
							this.emitChanged();
							finish({ allow: false });
						};
						const timer = setTimeout(() => {
							if (!this.lanWaiters.has(gated.id)) return;
							this.lanGate.answer(gated.id, false);
							this.emitChanged();
							finish({ allow: false });
						}, 90_000);
						timer.unref?.();
						this.lanWaiters.set(gated.id, { req: gated, resolve: finish });
						stream.once("close", onClose);
						if (stream.destroyed) onClose();
					});
					return decision.allow && decision.peer ? { kind: "peer", peer: decision.peer } : undefined;
				}

				// 4. Direct SSH `pine peer stdio`: SSH already authenticated the OS owner of this machine.
				if (opts.sshOwner) {
					return {
						kind: "peer",
						peer: {
							name: `ssh-${remote.peerId.slice(0, 6)}`,
							peerId: remote.peerId,
							publicKey: remote.publicKey,
							trust: "owner",
							agents: ["*"],
							approval: "auto",
							rateLimit: 0,
							files: true,
							transport: "ssh",
							addedAt: Date.now(),
						},
					};
				}

				return undefined;
			});

			if (auth.meta.kind === "share") {
				const grant = this.shares!.commitGuestAuth(auth.meta.pending);
				this.shares!.attachGuestChannel(grant, stream, auth.reader);
				return;
			}
			const peer = auth.meta.peer;
			this.attachChannel(peer, stream, auth.reader);
			if (this.peers.has(peer.name)) {
				void this.refreshCatalog(peer.name).catch(() => {});
			}
		} catch (err) {
			this.log.debug(`rejected incoming peer stream: ${errText(err)}`);
			stream.destroy();
		}
	}

	/** Wire the local loopback Control API target for owner-only peer window switching. */
	setControlTarget(target: ControlTarget | undefined): void {
		this.controlTarget = target;
	}

	private attachChannel(peer: PeerRecord, stream: Duplex, reader: import("./peer-protocol.ts").FrameReader): PeerChannel {
		const existing = this.channels.get(peer.name);
		if (existing && !existing.isClosed) existing.close();

		const serverHttp = new Map<string, ServerHttpStream>();
		const serverSse = new Map<string, AbortController>();
		const clientSse = new Map<string, { onChunk: (data: string) => void; onEnd: () => void }>();
		const channelId = `peer-ch:${crypto.randomUUID()}`;

		const modelEvents = new Map<string, (ev: unknown) => void>();

		const channel = new PeerChannel(
			stream,
			reader,
			async (method, params, signal) => {
				// Always re-read live peer record (except ephemeral SSH-owner sessions) so updates/revocations apply immediately.
				const current = this.peers.get(peer.name) ?? (peer.transport === "ssh" && peer.trust === "owner" ? peer : undefined);
				if (!current) {
					channel.close();
					throw new PeerError("forbidden", "peer has been revoked");
				}
				enforcePeerAccess(current, method);
				if (method === "ping") return { ok: true, peerId: this.identity.peerId, ts: Date.now() };
				if (method === "catalog") {
					return await this.catalogFor(current.name, current);
				}
				if (method === "model.stream") {
					const rid = params && typeof params === "object" ? (params as Record<string, unknown>).rid : undefined;
					if (typeof rid !== "string" || !rid) throw new PeerError("bad_request", "invalid model request");
					return await this.lend(current, params, (ev) => void channel.notify("model.event", { rid, ev }), signal);
				}
				if (method === "delegate") {
					if (!this.executor) throw new PeerError("internal", "daemon agent executor is not ready");
					const localIds = Object.keys(this.cfg.agents);
					const checked = enforceIncomingDelegate(current, params, localIds, this.limiter);
					const out = await this.executor({ peer: current, checked, signal });
					const res: DelegateResponse = {
						answer: out.answer,
						...(out.files?.length ? { files: encodeWireFiles(out.files) } : {}),
						...(out.session ? { session: out.session } : {}),
						...(out.asked?.length ? { task: out.task, asked: out.asked } : {}),
					};
					return res;
				}
				if (method === "control.info") {
					enforceControlAccess(current, "GET", "/health");
					const info: ControlInfoResponse = {
						home: this.controlTarget?.home ?? this.cfg.home,
						...(this.controlTarget?.version ? { version: this.controlTarget.version } : {}),
						peerId: this.identity.peerId,
					};
					return info;
				}
				if (method === "control.http") {
					const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
					const checked = enforceControlAccess(current, p.method, p.path, p.headers);
					const target = this.controlTarget;
					if (!target) throw new PeerError("offline", "control API is not running on this peer");
					let body: Buffer | undefined;
					if (typeof p.bodyBase64 === "string" && p.bodyBase64.length > 0) {
						if (p.bodyBase64.length > Math.ceil((MAX_CONTROL_BODY_BYTES * 4) / 3) + 16) {
							throw new PeerError("bad_request", "control request body too large");
						}
						body = Buffer.from(p.bodyBase64, "base64");
						if (body.length > MAX_CONTROL_BODY_BYTES) {
							throw new PeerError("bad_request", "control request body too large");
						}
					}
					const res = await fetch(target.base + checked.path, {
						method: checked.method,
						headers: { ...checked.headers, [PEER_HEADER]: "1", "accept-encoding": "identity", authorization: `Bearer ${target.token}` },
						...(body && checked.method === "POST" ? { body: new Uint8Array(body) } : {}),
						signal,
					});
					const outHeaders = filterControlResHeaders(res.headers);
					const buf = checked.method === "HEAD" ? Buffer.alloc(0) : Buffer.from(await res.arrayBuffer());
					if (checked.method === "HEAD") void res.body?.cancel().catch(() => {});
					if (buf.length > MAX_CONTROL_BODY_BYTES) {
						throw new PeerError("bad_request", "control response body too large");
					}
					const out: ControlHttpResponse = {
						status: res.status,
						headers: outHeaders,
						bodyBase64: buf.toString("base64"),
					};
					return out;
				}
				if (method === "control.http.open") {
					const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
					const checked = enforceControlAccess(current, p.method, p.path, p.headers);
					const target = this.controlTarget;
					if (!target) throw new PeerError("offline", "control API is not running on this peer");
					if (serverHttp.size >= MAX_SERVER_HTTP_STREAMS) {
						throw new PeerError("rate_limited", "too many open HTTP streams");
					}
					let body: Buffer | undefined;
					if (typeof p.bodyBase64 === "string" && p.bodyBase64.length > 0) {
						if (p.bodyBase64.length > Math.ceil((MAX_CONTROL_BODY_BYTES * 4) / 3) + 16) {
							throw new PeerError("bad_request", "control request body too large");
						}
						body = Buffer.from(p.bodyBase64, "base64");
						if (body.length > MAX_CONTROL_BODY_BYTES) {
							throw new PeerError("bad_request", "control request body too large");
						}
					}
					const ac = new AbortController();
					const onOpenAbort = () => ac.abort();
					signal.addEventListener("abort", onOpenAbort, { once: true });
					try {
						const res = await fetch(target.base + checked.path, {
							method: checked.method,
							headers: { ...checked.headers, [PEER_HEADER]: "1", "accept-encoding": "identity", authorization: `Bearer ${target.token}` },
							...(body && checked.method === "POST" ? { body: new Uint8Array(body) } : {}),
							signal: ac.signal,
						});
						const outHeaders = filterControlResHeaders(res.headers);
						if (checked.method === "HEAD" || !res.body) {
							void res.body?.cancel().catch(() => {});
							const out: ControlHttpOpenResponse = { status: res.status, headers: outHeaders, done: true };
							return out;
						}
						const entry: ServerHttpStream = { reader: res.body.getReader(), ac, pending: Buffer.alloc(0) };
						try {
							const first = await readHttpChunk(entry, HTTP_STREAM_CHUNK_BYTES);
							if (first.done) {
								void entry.reader.cancel().catch(() => {});
								const out: ControlHttpOpenResponse = {
									status: res.status,
									headers: outHeaders,
									...(first.chunk.length ? { dataBase64: first.chunk.toString("base64") } : {}),
									done: true,
								};
								return out;
							}
							const sid = crypto.randomBytes(12).toString("base64url");
							serverHttp.set(sid, entry);
							const out: ControlHttpOpenResponse = {
								sid,
								status: res.status,
								headers: outHeaders,
								...(first.chunk.length ? { dataBase64: first.chunk.toString("base64") } : {}),
								done: false,
							};
							return out;
						} catch (err) {
							ac.abort();
							void entry.reader.cancel().catch(() => {});
							throw err;
						}
					} finally {
						signal.removeEventListener("abort", onOpenAbort);
					}
				}
				if (method === "control.http.read") {
					enforceControlAccess(current, "GET", "/health");
					const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
					const sid = typeof p.sid === "string" ? p.sid.trim() : "";
					const entry = serverHttp.get(sid);
					if (!entry) return { done: true } satisfies ControlHttpReadResponse;
					const onReadAbort = () => {
						if (serverHttp.get(sid) === entry) serverHttp.delete(sid);
						entry.ac.abort();
						void entry.reader.cancel().catch(() => {});
					};
					signal.addEventListener("abort", onReadAbort, { once: true });
					try {
						const next = await readHttpChunk(entry, HTTP_STREAM_CHUNK_BYTES);
						if (next.done) {
							if (serverHttp.get(sid) === entry) serverHttp.delete(sid);
							void entry.reader.cancel().catch(() => {});
						}
						const out: ControlHttpReadResponse = {
							...(next.chunk.length ? { dataBase64: next.chunk.toString("base64") } : {}),
							done: next.done,
						};
						return out;
					} catch (err) {
						if (serverHttp.get(sid) === entry) serverHttp.delete(sid);
						entry.ac.abort();
						void entry.reader.cancel().catch(() => {});
						throw err;
					} finally {
						signal.removeEventListener("abort", onReadAbort);
					}
				}
				if (method === "control.http.close") {
					enforceControlAccess(current, "POST", "/health");
					const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
					const sid = typeof p.sid === "string" ? p.sid.trim() : "";
					const entry = serverHttp.get(sid);
					if (entry) {
						serverHttp.delete(sid);
						entry.ac.abort();
						void entry.reader.cancel().catch(() => {});
					}
					return { ok: true };
				}
				if (method === "control.sse.open") {
					const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
					const sid = typeof p.sid === "string" ? p.sid.trim() : "";
					if (!sid || sid.length > 64) throw new PeerError("bad_request", "invalid stream id");
					const reqPath = typeof p.path === "string" ? p.path : "";
					if (!reqPath.startsWith("/events/stream")) {
						throw new PeerError("forbidden", "SSE proxy only allows /events/stream");
					}
					const checked = enforceControlAccess(
						current,
						"GET",
						reqPath,
						typeof p.lastEventId === "string" ? { "last-event-id": p.lastEventId } : undefined,
					);
					const target = this.controlTarget;
					if (!target) throw new PeerError("offline", "control API is not running on this peer");
					if (serverSse.size >= MAX_SERVER_SSE_STREAMS && !serverSse.has(sid)) {
						throw new PeerError("rate_limited", "too many open event streams");
					}
					serverSse.get(sid)?.abort();
					const ac = new AbortController();
					serverSse.set(sid, ac);
					let res: Response;
					try {
						res = await fetch(target.base + checked.path, {
							headers: { ...checked.headers, [PEER_HEADER]: "1", "accept-encoding": "identity", authorization: `Bearer ${target.token}` },
							signal: ac.signal,
						});
					} catch (err) {
						serverSse.delete(sid);
						throw new PeerError("offline", `event stream failed (${errText(err)})`);
					}
					if (!res.ok || !res.body) {
						void res.body?.cancel().catch(() => {});
						serverSse.delete(sid);
						throw new PeerError("internal", `event stream returned HTTP ${res.status}`);
					}
					const readerStream = res.body;
					void (async () => {
						const decoder = new TextDecoder();
						try {
							for await (const chunk of readerStream as AsyncIterable<Uint8Array>) {
								if (ac.signal.aborted || channel.isClosed) break;
								const text = decoder.decode(chunk, { stream: true });
								if (text) channel.notify("control.sse.chunk", { sid, data: text });
							}
							const tail = decoder.decode();
							if (tail && !ac.signal.aborted && !channel.isClosed) {
								channel.notify("control.sse.chunk", { sid, data: tail });
							}
						} catch {
							// Stream closed or aborted.
						} finally {
							if (serverSse.get(sid) === ac) serverSse.delete(sid);
							if (!channel.isClosed) channel.notify("control.sse.end", { sid });
						}
					})();
					return { ok: true, status: res.status };
				}
				if (method === "control.sse.close") {
					enforceControlAccess(current, "POST", "/events/stream");
					const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
					const sid = typeof p.sid === "string" ? p.sid.trim() : "";
					const ac = serverSse.get(sid);
					if (ac) {
						serverSse.delete(sid);
						ac.abort();
					}
					return { ok: true };
				}
				if (method === "a2a.card") {
					const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
					const requested = typeof p.agent === "string" && p.agent.trim() ? p.agent.trim() : undefined;
					const allowedIds = catalogForPeer(current, this.localCatalog()).map((a) => a.id);
					if (requested) {
						if (!allowedIds.includes(requested)) {
							throw new PeerError("forbidden", `agent "${requested}" is not exposed to peer "${current.name}"`);
						}
						const card = this.a2a?.agentCard(requested);
						if (!card) {
							throw new PeerError("forbidden", `agent "${requested}" does not expose A2A`);
						}
						return { card, cards: [card] };
					}
					const cards: A2AAgentCard[] = [];
					if (this.a2a) {
						for (const id of allowedIds) {
							const card = this.a2a.agentCard(id);
							if (card) cards.push(card);
						}
					}
					return { cards };
				}
				if (method === "a2a.send") {
					if (!this.a2a) throw new PeerError("internal", "a2a is not configured");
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
					const rate = this.limiter.consume(`a2a:${current.peerId || current.name}`, DEFAULT_A2A_SEND_RATE);
					if (!rate.ok) {
						throw new PeerError("rate_limited", "a2a rate limit exceeded; try again later");
					}
					const targetAgent = typeof p.agent === "string" && p.agent.trim() ? p.agent.trim() : "";
					if (!targetAgent) throw new PeerError("bad_request", "params.agent is required");
					const allowedIds = catalogForPeer(current, this.localCatalog()).map((a) => a.id);
					if (!allowedIds.includes(targetAgent)) {
						throw new PeerError("forbidden", `agent "${targetAgent}" is not exposed to peer "${current.name}"`);
					}
					if (!this.a2a.agentCard(targetAgent)) {
						throw new PeerError("forbidden", `agent "${targetAgent}" does not expose A2A`);
					}
					const ownerTrusted = current.trust === "owner";
					const ownerFiles = ownerTrusted && Boolean(current.files);
					return await this.a2a.send({
						grantId: `peer:${current.name}`,
						channelId,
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
					if (!this.a2a) throw new PeerError("internal", "a2a is not configured");
					const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
					return this.a2a.get(`peer:${current.name}`, p);
				}
				if (method === "a2a.cancel") {
					if (!this.a2a) throw new PeerError("internal", "a2a is not configured");
					const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
					return this.a2a.cancel(`peer:${current.name}`, p);
				}
				if (method === "a2a.artifact_read") {
					if (!this.a2a?.readArtifactChunk) throw new PeerError("internal", "a2a artifact streaming is not configured");
					const limit = current.trust === "owner" ? DEFAULT_A2A_ARTIFACT_OWNER_READ_RATE : DEFAULT_A2A_ARTIFACT_GUEST_READ_RATE;
					const rate = this.limiter.consume(`a2a-art:${current.peerId || current.name}`, limit);
					if (!rate.ok) {
						throw new PeerError("rate_limited", "artifact download rate limit exceeded; try again later");
					}
					const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
					return this.a2a.readArtifactChunk(`peer:${current.name}`, p);
				}
				if (method === "a2a.bundle") {
					if (!this.a2a) throw new PeerError("internal", "a2a is not configured");
					const rate = this.limiter.consume(`a2a-bundle:${current.peerId || current.name}`, DEFAULT_A2A_BUNDLE_RATE);
					if (!rate.ok) {
						throw new PeerError("rate_limited", "a2a bundle rate limit exceeded; try again later");
					}
					const p = params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
					const targetAgent = typeof p.agent === "string" && p.agent.trim() ? p.agent.trim() : "";
					if (!targetAgent) throw new PeerError("bad_request", "params.agent is required");
					const allowedIds = catalogForPeer(current, this.localCatalog()).map((a) => a.id);
					if (!allowedIds.includes(targetAgent)) {
						throw new PeerError("forbidden", `agent "${targetAgent}" is not exposed to peer "${current.name}"`);
					}
					return await this.a2a.exportBundle(targetAgent);
				}
				throw new PeerError("bad_request", `unknown peer RPC method "${method}"`);
			},
			(method, params) => {
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : undefined;
				if (method === "a2a.status" && p) {
					this.bus.publish(
						"pine/peer-a2a-event",
						{ peer: peer.name, kind: "a2a_status", event: p as unknown as A2ATaskStatusUpdateEvent },
						{ source: "peers", persist: false },
					);
					return;
				}
				if (method === "a2a.artifact" && p) {
					this.bus.publish(
						"pine/peer-a2a-event",
						{ peer: peer.name, kind: "a2a_artifact", event: p as unknown as A2ATaskArtifactUpdateEvent },
						{ source: "peers", persist: false },
					);
					return;
				}
				if (method === "control.sse.chunk") {
					const sid = typeof p?.sid === "string" ? p.sid : "";
					const data = typeof p?.data === "string" ? p.data : "";
					if (sid && data) clientSse.get(sid)?.onChunk(data);
					return;
				}
				if (method === "control.sse.end") {
					const sid = typeof p?.sid === "string" ? p.sid : "";
					const sub = sid ? clientSse.get(sid) : undefined;
					if (sub) {
						clientSse.delete(sid);
						sub.onEnd();
					}
					return;
				}
				if (method === "model.event") {
					if (typeof p?.rid === "string") modelEvents.get(p.rid)?.(p.ev);
					return;
				}
				if (method !== "catalog") return;
				if (!this.peers.has(peer.name)) return;
				if (Array.isArray(p?.agents)) {
					this.takeCatalog(peer.name, p);
				} else {
					void this.refreshCatalog(peer.name).catch(() => {});
				}
			},
		);

		this.clientSseByChannel.set(channel, clientSse);
		this.modelEvents.set(channel, modelEvents);
		channel.onClose(() => {
			this.a2a?.cancelChannel(channelId);
			for (const entry of serverHttp.values()) {
				entry.ac.abort();
				void entry.reader.cancel().catch(() => {});
			}
			serverHttp.clear();
			for (const ac of serverSse.values()) ac.abort();
			serverSse.clear();
			for (const sub of clientSse.values()) sub.onEnd();
			clientSse.clear();
		});

		if (this.peers.has(peer.name)) {
			this.clearReconnect(peer.name);
			this.channels.set(peer.name, channel);
			channel.onClose(() => {
				if (this.channels.get(peer.name) === channel) {
					this.channels.delete(peer.name);
					this.emitChanged();
					if (!this.stopped && this.peers.has(peer.name)) this.scheduleReconnect(peer.name);
				}
			});
			this.pushCatalogToChannel(peer, channel);
			this.emitChanged();
		} else {
			this.ephemeralChannels.set(channel, peer);
			channel.onClose(() => {
				this.ephemeralChannels.delete(channel);
			});
			this.pushCatalogToChannel(peer, channel);
		}
		return channel;
	}

	private clearReconnect(peerName: string): void {
		const timer = this.reconnectTimers.get(peerName);
		if (timer) {
			clearTimeout(timer);
			this.reconnectTimers.delete(peerName);
		}
	}

	private scheduleReconnect(peerName: string, attempt = 0): void {
		if (this.stopped || this.reconnectTimers.has(peerName)) return;
		const peer = this.peers.get(peerName);
		if (!peer) return;
		if (peer.transport === "ssh" && !peer.sshHost) return;
		if (peer.transport === "webrtc" && (!this.cfg.peers.enabled || !webrtcAvailable())) return;
		const delayMs = Math.min(60_000, 10_000 * 2 ** Math.min(attempt, 3));
		const timer = setTimeout(() => {
			this.reconnectTimers.delete(peerName);
			if (this.stopped || !this.peers.has(peerName) || this.isOnline(peerName)) return;
			void this.refreshCatalog(peerName).catch(() => this.scheduleReconnect(peerName, attempt + 1));
		}, delayMs);
		timer.unref();
		this.reconnectTimers.set(peerName, timer);
	}

	/** Ensure an open authenticated channel to `peerName`, or fail immediately with `offline` (Q7). */
	private async ensureChannel(peerName: string): Promise<{ peer: PeerRecord; channel: PeerChannel }> {
		const peer = this.peers.get(peerName);
		if (!peer) throw new PeerError("bad_request", `unknown peer "${peerName}"`);
		const open = this.channels.get(peerName);
		if (open && !open.isClosed) return { peer, channel: open };
		const pending = this.dialing.get(peerName);
		if (pending) return pending;

		const work = (async () => {
			let stream: Duplex;
			if (peer.transport === "ssh") {
				if (!peer.sshHost) throw new PeerError("offline", `peer "${peerName}" has no SSH host configured`);
				stream = dialSshPeer(peer.sshHost, peerName);
			} else {
				stream = await dialWebRtcPeer(peer.service || this.cfg.peers.service, peer.peerId, peerName);
			}

			try {
				const auth = await authenticateChannel(stream, this.identity, (remote) => {
					if (peer.publicKey && remote.publicKey !== peer.publicKey) return undefined;
					if (peer.peerId && remote.peerId !== peer.peerId) return undefined;
					return peer;
				});
				if (this.stopped || !this.peers.has(peerName)) {
					stream.destroy();
					throw new PeerError("offline", `peer "${peerName}" is no longer active`);
				}
				const channel = this.attachChannel(peer, stream, auth.reader);
				return { peer, channel };
			} catch (err) {
				stream.destroy();
				if (err instanceof PeerError) throw err;
				throw new PeerError("offline", `peer "${peerName}" is offline (${errText(err)})`);
			}
		})();

		this.dialing.set(peerName, work);
		try {
			return await work;
		} finally {
			if (this.dialing.get(peerName) === work) this.dialing.delete(peerName);
		}
	}

	/** Fetch and cache the remote agent catalog exposed to us by `peerName`. */
	async refreshCatalog(peerName: string): Promise<RemoteAgentInfo[]> {
		const { channel } = await this.ensureChannel(peerName);
		const res = await channel.call<{ agents?: unknown; models?: unknown }>("catalog");
		return this.takeCatalog(peerName, res);
	}

	/** Return cached A2A v1.0 AgentCards last fetched for `peerName`, if any. */
	cachedA2ACards(peerName: string): { cards: A2AAgentCard[]; refreshedAt: number } | undefined {
		const hit = this.a2aCardCache.get(peerName);
		return hit ? { cards: [...hit.cards], refreshedAt: hit.refreshedAt } : undefined;
	}

	/** Discover A2A v1.0 AgentCards of opt-in agents on a paired peer over PeerChannel. */
	async a2aCards(peerName: string, agent?: string, signal?: AbortSignal): Promise<A2ACardResponse> {
		const { channel } = await this.ensureChannel(peerName);
		const res = await channel.call<A2ACardResponse>("a2a.card", agent ? { agent } : {}, signal);
		if (!agent && Array.isArray(res?.cards)) {
			this.a2aCardCache.set(peerName, { cards: res.cards, refreshedAt: Date.now() });
		}
		return res;
	}

	private rememberA2ATaskArtifacts(peerName: string, task: A2ATask | undefined): void {
		if (!task?.artifacts?.length) return;
		const parts = extractA2AFileParts(task);
		if (!parts.length) return;
		let map = this.a2aArtifactRefs.get(peerName);
		if (!map) {
			map = new Map();
			this.a2aArtifactRefs.set(peerName, map);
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

	/** Fetch a chunked A2A artifact returned by a paired peer (`a2a.artifact_read`, disk-cached + SHA-256 verified). */
	async fetchArtifact(peerName: string, artifactId: string, signal?: AbortSignal): Promise<StagedArtifactRecord> {
		const peer = this.peers.get(peerName);
		if (!peer) throw new PeerError("bad_request", `unknown peer "${peerName}"`);
		if (!ARTIFACT_ID_RE.test(artifactId)) throw new PeerError("bad_request", "invalid artifactId");
		const meta = this.a2aArtifactRefs.get(peerName)?.get(artifactId);
		if (!meta) throw new PeerError("bad_request", "artifact not found for peer");
		const cacheScopeId = `peer:${peerName}`;
		const existing = this.artifacts.get(artifactId);
		if (
			existing &&
			existing.scope.kind === "remote-cache" &&
			existing.scope.shareId === cacheScopeId &&
			existing.sha256 === meta.sha256 &&
			fs.existsSync(this.artifacts.blobPath(existing.id))
		) {
			return existing;
		}
		const check = requiresLargeArtifactApproval([{ bytes: meta.bytes }]);
		if (check.exceedsHardCap) {
			throw new PeerError("bad_request", "artifact exceeds 2 GiB hard size limit");
		}
		const key = `${peerName}\0${artifactId}`;
		const inflight = this.artifactInFlight.get(key);
		if (inflight) return inflight;
		const { channel } = await this.ensureChannel(peerName);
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
				scope: { kind: "remote-cache", shareId: cacheScopeId },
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

	/** Invoke an A2A v1.0 agent on a paired peer over PeerChannel (`a2a.send`). */
	async a2aSend(peerName: string, req: A2ASendRequest, signal?: AbortSignal): Promise<A2ASendResponse> {
		const { channel } = await this.ensureChannel(peerName);
		const res = await channel.call<A2ASendResponse>("a2a.send", req, signal);
		this.rememberA2ATaskArtifacts(peerName, res?.task);
		return res;
	}

	/** Query an A2A v1.0 task on a paired peer (`a2a.get`). */
	async a2aGet(peerName: string, taskId: string, historyLength?: number, signal?: AbortSignal): Promise<A2ATask> {
		const { channel } = await this.ensureChannel(peerName);
		const res = await channel.call<A2ATask>(
			"a2a.get",
			{ id: taskId, ...(historyLength !== undefined ? { historyLength } : {}) },
			signal,
		);
		this.rememberA2ATaskArtifacts(peerName, res);
		return res;
	}

	/** Cancel an active A2A v1.0 task on a paired peer (`a2a.cancel`). */
	async a2aCancel(peerName: string, taskId: string, signal?: AbortSignal): Promise<A2ATask> {
		const { channel } = await this.ensureChannel(peerName);
		return await channel.call<A2ATask>("a2a.cancel", { id: taskId }, signal);
	}

	/** Fetch an exportable Agent Plugins 1.1.0 zip bundle from a paired peer (`a2a.bundle`). */
	async a2aBundle(peerName: string, agent: string, signal?: AbortSignal): Promise<A2ABundleResponse> {
		const { channel } = await this.ensureChannel(peerName);
		return await channel.call<A2ABundleResponse>("a2a.bundle", { agent }, signal);
	}

	/** Execute an outgoing `delegate` RPC to `<req.agent>@<peerName>`, returning answer and any received files. */
	async delegateToPeer(
		peerName: string,
		req: { agent: string; task: string; thread?: string; files?: HandedFile[]; model?: string; thinking?: string; mode?: string; direct?: true },
		signal?: AbortSignal,
	): Promise<{ answer: string; files: HandedFile[]; session?: string; task?: number; asked?: AskedQuestion[] }> {
		const peer = this.peers.get(peerName);
		if (!peer) throw new PeerError("bad_request", `unknown peer "${peerName}"`);
		if (req.files?.length && !peer.files) {
			throw new PeerError("forbidden", `file transfer is disabled for peer "${peerName}". Enable it in Settings > Peers.`);
		}
		const { channel } = await this.ensureChannel(peerName);
		const payload: DelegateRequest = {
			agent: req.agent,
			task: req.task,
			...(req.thread ? { thread: req.thread } : {}),
			...(req.files?.length ? { files: encodeWireFiles(req.files) } : {}),
			...(req.model ? { model: req.model } : {}),
			...(req.thinking ? { thinking: req.thinking } : {}),
			...(req.mode ? { mode: req.mode } : {}),
			...(req.direct ? { direct: true } : {}),
		};
		const res = await channel.call<DelegateResponse>("delegate", payload, signal);
		const answer = typeof res?.answer === "string" ? res.answer : "";
		const files = res?.files?.length ? (peer.files ? decodeWireFiles(res.files) : []) : [];
		const session = typeof res?.session === "string" && res.session ? res.session : undefined;
		const asked = req.direct && typeof res?.task === "number" ? remoteAsked(res.asked) : [];
		return { answer, files, ...(session ? { session } : {}), ...(asked.length ? { task: res.task, asked } : {}) };
	}

	/** Fetch basic daemon metadata (`home`, `version`) from a peer that grants us owner trust. */
	async proxyControlInfo(peerName: string, signal?: AbortSignal): Promise<ControlInfoResponse> {
		const { channel } = await this.ensureChannel(peerName);
		return await channel.call<ControlInfoResponse>("control.info", {}, signal);
	}

	/** Forward one owner Control API HTTP request to a peer over its authenticated PeerChannel. */
	async proxyControlHttp(
		peerName: string,
		req: { method: "GET" | "POST" | "HEAD"; path: string; headers?: Record<string, string>; body?: Buffer },
		signal?: AbortSignal,
	): Promise<{ status: number; headers: Record<string, string>; body: Buffer }> {
		const { channel } = await this.ensureChannel(peerName);
		const payload: ControlHttpRequest = {
			method: req.method,
			path: req.path,
			...(req.headers && Object.keys(req.headers).length ? { headers: req.headers } : {}),
			...(req.body && req.body.length ? { bodyBase64: req.body.toString("base64") } : {}),
		};
		const res = await channel.call<ControlHttpResponse>("control.http", payload, signal);
		return {
			status: typeof res?.status === "number" ? res.status : 502,
			headers: res?.headers && typeof res.headers === "object" ? res.headers : {},
			body: typeof res?.bodyBase64 === "string" && res.bodyBase64 ? Buffer.from(res.bodyBase64, "base64") : Buffer.alloc(0),
		};
	}

	/**
	 * Forward one owner Control API HTTP request over a peer's PeerChannel and stream the response
	 * body in chunks with pull-based backpressure (no response size cap). Falls back cleanly to
	 * `control.http` when talking to an older peer that predates `control.http.open`.
	 */
	async proxyControlHttpStream(
		peerName: string,
		req: { method: "GET" | "POST" | "HEAD"; path: string; headers?: Record<string, string>; body?: Buffer },
		signal?: AbortSignal,
	): Promise<{ status: number; headers: Record<string, string>; chunks: AsyncIterable<Buffer>; close: () => void }> {
		const { channel } = await this.ensureChannel(peerName);
		const payload: ControlHttpRequest = {
			method: req.method,
			path: req.path,
			...(req.headers && Object.keys(req.headers).length ? { headers: req.headers } : {}),
			...(req.body && req.body.length ? { bodyBase64: req.body.toString("base64") } : {}),
		};
		let open: ControlHttpOpenResponse;
		try {
			open = await channel.call<ControlHttpOpenResponse>("control.http.open", payload, signal);
		} catch (err) {
			if (err instanceof PeerError && err.code === "bad_request" && /unknown peer RPC method/.test(err.message)) {
				const out = await this.proxyControlHttp(peerName, req, signal);
				return {
					status: out.status,
					headers: out.headers,
					close: () => {},
					chunks: (async function* () {
						if (out.body.length) yield out.body;
					})(),
				};
			}
			throw err;
		}
		const status = typeof open?.status === "number" ? open.status : 502;
		const headers = open?.headers && typeof open.headers === "object" ? open.headers : {};
		const first = typeof open?.dataBase64 === "string" && open.dataBase64 ? Buffer.from(open.dataBase64, "base64") : undefined;
		const sid = typeof open?.sid === "string" && open.sid ? open.sid : undefined;
		let finished = open?.done !== false || !sid;
		const close = () => {
			if (finished || !sid) return;
			finished = true;
			if (!channel.isClosed) void channel.call("control.http.close", { sid }).catch(() => {});
		};
		const chunks = (async function* () {
			try {
				if (first?.length) yield first;
				while (!finished && sid) {
					const next = await channel.call<ControlHttpReadResponse>("control.http.read", { sid }, signal);
					if (typeof next?.dataBase64 === "string" && next.dataBase64) {
						yield Buffer.from(next.dataBase64, "base64");
					}
					if (next?.done !== false) finished = true;
				}
			} finally {
				close();
			}
		})();
		return { status, headers, chunks, close };
	}

	/** Open a remote `/events/stream` SSE subscription over a peer's authenticated PeerChannel. */
	async proxyControlSse(
		peerName: string,
		reqPath: string,
		lastEventId: string | undefined,
		onChunk: (data: string) => void,
		onEnd: () => void,
		signal?: AbortSignal,
	): Promise<void> {
		const { channel } = await this.ensureChannel(peerName);
		const map = this.clientSseByChannel.get(channel);
		if (!map) throw new PeerError("offline", `peer "${peerName}" channel unavailable`);
		const sid = crypto.randomBytes(12).toString("base64url");
		let closed = false;
		const finish = () => {
			if (closed) return;
			closed = true;
			map.delete(sid);
			onEnd();
		};
		map.set(sid, { onChunk, onEnd: finish });
		const onAbort = () => {
			if (closed) return;
			map.delete(sid);
			closed = true;
			if (!channel.isClosed) {
				void channel.call("control.sse.close", { sid }).catch(() => {});
			}
			onEnd();
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		try {
			await channel.call("control.sse.open", { sid, path: reqPath, ...(lastEventId ? { lastEventId } : {}) }, signal);
		} catch (err) {
			signal?.removeEventListener("abort", onAbort);
			map.delete(sid);
			closed = true;
			throw err;
		}
	}

	// ---- Caller-side direct peer chat storage (AgentPicker direct remote conversations) ----

	private chatFile(peer: string, agent: string, session: string): string {
		const safe = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 64) || "chat";
		return path.join(this.chatsDir, `${safe(peer)}__${safe(agent)}__${safe(session)}.jsonl`);
	}

	private directChatKey(peer: string, agent: string, session: string): string {
		return `${peer}\0${agent}\0${session}`;
	}

	listDirectChats(): DirectPeerChatSummary[] {
		if (!fs.existsSync(this.chatsDir)) return [];
		const out: DirectPeerChatSummary[] = [];
		for (const file of fs.readdirSync(this.chatsDir)) {
			if (!file.endsWith(".jsonl")) continue;
			const full = path.join(this.chatsDir, file);
			try {
				const lines = fs.readFileSync(full, "utf8").split("\n").filter(Boolean);
				if (!lines.length) continue;
				const head = JSON.parse(lines[0]);
				if (head?.type !== "meta") continue;
				const last = lines.length > 1 ? JSON.parse(lines[lines.length - 1]) : head;
				const active = this.activeDirectChats.get(this.directChatKey(head.peer, head.agent, head.session));
				out.push({
					id: `${head.agent}@${head.peer}:${head.session}`,
					peer: head.peer,
					agent: head.agent,
					target: `${head.agent}@${head.peer}`,
					session: head.session,
					title: head.title || head.session,
					updatedAt: typeof last?.ts === "number" ? last.ts : head.ts || 0,
					count: Math.max(0, lines.length - 1),
					...(active ? { running: true, startedAt: active.startedAt } : {}),
				});
			} catch {}
		}
		return out.sort((a, b) => b.updatedAt - a.updatedAt);
	}

	readDirectChat(peer: string, agent: string, session: string): DirectPeerChatSnapshot {
		const active = this.activeDirectChats.get(this.directChatKey(peer, agent, session));
		const activeLive = active
			? {
					startedAt: active.startedAt,
					...(active.liveEvents.length ? { liveEvents: active.liveEvents } : {}),
					...(active.matchedTask !== undefined ? { liveTask: active.matchedTask } : {}),
				}
			: {};
		const file = this.chatFile(peer, agent, session);
		if (!fs.existsSync(file)) return { messages: [], running: Boolean(active), ...activeLive };
		const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
		let meta: { peer: string; agent: string; session: string; title: string; remoteSession?: string; model?: string; thinking?: string; mode?: string } | undefined;
		const messages: DirectPeerMessage[] = [];
		for (const line of lines) {
			try {
				const rec = JSON.parse(line);
				if (rec?.type === "meta") {
					const remoteSession = (typeof rec.remoteSession === "string" && rec.remoteSession) || active?.remoteSession;
					meta = {
						peer: rec.peer,
						agent: rec.agent,
						session: rec.session,
						title: rec.title || rec.session,
						...(remoteSession ? { remoteSession } : {}),
						...(typeof rec.model === "string" && rec.model ? { model: rec.model } : {}),
						...(typeof rec.thinking === "string" && rec.thinking ? { thinking: rec.thinking } : {}),
						...(typeof rec.mode === "string" && rec.mode ? { mode: rec.mode } : {}),
					};
				} else if (rec?.role) messages.push(rec as DirectPeerMessage);
			} catch {}
		}
		return { meta, messages, running: Boolean(active), ...activeLive };
	}

	/**
	 * Read a direct peer chat, reconciling any turns started directly on the remote peer
	 * (and attaching live to an active remote turn) when the peer is online and owner-trusted.
	 * Falls back silently to the local `.jsonl` cache if offline, untrusted, or unsupported.
	 */
	async syncDirectChat(peer: string, agent: string, session: string): Promise<DirectPeerChatSnapshot> {
		const key = this.directChatKey(peer, agent, session);
		const inflight = this.syncingDirectChats.get(key);
		if (inflight) return inflight;
		const run = this.syncDirectChatNow(peer, agent, session, key).finally(() => {
			if (this.syncingDirectChats.get(key) === run) this.syncingDirectChats.delete(key);
		});
		this.syncingDirectChats.set(key, run);
		return run;
	}

	private async fetchRemoteDirectChatTasks(peer: string, agent: string, remoteSession: string): Promise<RemoteTaskRecord[] | undefined> {
		const ac = new AbortController();
		const timer = setTimeout(() => ac.abort(), 3000);
		timer.unref();
		try {
			const res = await this.proxyControlHttp(
				peer,
				{
					method: "GET",
					path: `/tasks?agent=${encodeURIComponent(agent)}&session=${encodeURIComponent(remoteSession)}&limit=100`,
				},
				ac.signal,
			);
			if (res.status !== 200) return undefined;
			const parsed = JSON.parse(res.body.toString("utf8"));
			return Array.isArray(parsed) ? (parsed as RemoteTaskRecord[]) : undefined;
		} catch {
			return undefined;
		} finally {
			clearTimeout(timer);
		}
	}

	private async fetchRemoteDirectChatLive(peer: string, agent: string, remoteSession: string): Promise<PeerLiveEvent[]> {
		const ac = new AbortController();
		const timer = setTimeout(() => ac.abort(), 3000);
		timer.unref();
		try {
			const res = await this.proxyControlHttp(
				peer,
				{
					method: "GET",
					path: `/agents/${encodeURIComponent(agent)}/live?session=${encodeURIComponent(remoteSession)}`,
				},
				ac.signal,
			);
			if (res.status !== 200) return [];
			const parsed = JSON.parse(res.body.toString("utf8")) as { events?: unknown };
			if (!Array.isArray(parsed?.events)) return [];
			const out: PeerLiveEvent[] = [];
			for (const raw of parsed.events) {
				if (!raw || typeof raw !== "object") continue;
				const ev = raw as { topic?: unknown; payload?: unknown; ts?: unknown };
				if (typeof ev.topic !== "string" || !ev.payload || typeof ev.payload !== "object") continue;
				const ts = typeof ev.ts === "number" && ev.ts > 0 ? Math.min(ev.ts, Date.now()) : Date.now();
				out.push({ topic: ev.topic, payload: ev.payload as Record<string, unknown>, ts });
			}
			return out;
		} catch {
			return [];
		} finally {
			clearTimeout(timer);
		}
	}

	private async syncDirectChatNow(peer: string, agent: string, session: string, key: string): Promise<DirectPeerChatSnapshot> {
		const local = this.readDirectChat(peer, agent, session);
		const remoteSession = local.meta?.remoteSession;
		if (!remoteSession || this.activeDirectChats.has(key)) return local;
		const peerRec = this.peers.get(peer);
		if (!peerRec || peerRec.trust !== "owner") return local;
		const tasks = await this.fetchRemoteDirectChatTasks(peer, agent, remoteSession);
		if (!tasks || this.activeDirectChats.has(key)) return this.readDirectChat(peer, agent, session);
		const file = this.chatFile(peer, agent, session);
		const synced = remoteTasksToDirectMessages(tasks, local.messages);
		if (synced.length > 0 && !sameDirectMessages(synced, local.messages)) {
			persistDirectChatMessages(file, synced);
		}
		const runningTask = tasks.filter(isRemoteConversationTask).findLast((t) => isRemoteTaskActive(t.status));
		if (runningTask && !this.activeDirectChats.has(key)) {
			await this.attachRemoteDirectChat(peer, agent, session, remoteSession, file, runningTask, key);
		}
		return this.readDirectChat(peer, agent, session);
	}

	private async attachRemoteDirectChat(
		peer: string,
		agent: string,
		session: string,
		remoteSession: string,
		file: string,
		runningTask: RemoteTaskRecord,
		key: string,
	): Promise<void> {
		const rawStarted =
			typeof runningTask.started === "number" && runningTask.started > 0
				? runningTask.started
				: typeof runningTask.created === "number" && runningTask.created > 0
					? runningTask.created
					: Date.now();
		const activeEntry: ActiveDirectChat = {
			peer,
			ac: new AbortController(),
			startedAt: Math.min(rawStarted, Date.now()),
			remoteSession,
			matchedTask: runningTask.id,
			liveEvents: [],
			remoteWatched: true,
		};
		const topicPrefix = `agent/${agent}/`;
		const liveSnap = await this.fetchRemoteDirectChatLive(peer, agent, remoteSession);
		for (const ev of liveSnap) {
			if (!ev.topic.startsWith(topicPrefix)) continue;
			const kind = ev.topic.slice(topicPrefix.length);
			if (!PEER_LIVE_KINDS.has(kind)) continue;
			const taskId = typeof ev.payload.task === "number" ? ev.payload.task : undefined;
			const rootId = typeof ev.payload.root === "number" ? ev.payload.root : undefined;
			if (taskId !== runningTask.id && rootId !== runningTask.id) continue;
			const isChild = taskId !== undefined && taskId !== runningTask.id;
			if (!isChild && (kind === "done" || kind === "failed")) continue;
			if (isChild && (kind === "delta" || kind === "thinking" || kind === "message" || kind === "todos")) continue;
			appendPeerLiveEvent(activeEntry.liveEvents, ev);
		}
		if (this.activeDirectChats.has(key)) return;
		this.activeDirectChats.set(key, activeEntry);
		void this.watchRemoteDirectChat(peer, agent, session, remoteSession, file, activeEntry, key);
	}

	private async watchRemoteDirectChat(
		peer: string,
		agent: string,
		session: string,
		remoteSession: string,
		file: string,
		activeEntry: ActiveDirectChat,
		key: string,
	): Promise<void> {
		const target = `${agent}@${peer}`;
		const topicPrefix = `agent/${agent}/`;
		const sseAc = new AbortController();
		const onCancel = () => sseAc.abort();
		if (activeEntry.ac.signal.aborted) sseAc.abort();
		else activeEntry.ac.signal.addEventListener("abort", onCancel, { once: true });

		let terminal: { status: string; text: string; error?: string } | undefined;
		let postSubTasks: RemoteTaskRecord[] | undefined;
		let resolveEnd!: () => void;
		const ended = new Promise<void>((resolve) => {
			resolveEnd = resolve;
		});
		let sseBuf = "";
		const handleSseChunk = (chunk: string) => {
			if (sseAc.signal.aborted || activeEntry.ac.signal.aborted) return;
			const start = Math.max(0, sseBuf.length - 1);
			sseBuf += chunk;
			for (let i = sseBuf.indexOf("\n\n", start); i >= 0; i = sseBuf.indexOf("\n\n")) {
				const block = sseBuf.slice(0, i);
				sseBuf = sseBuf.slice(i + 2);
				const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
				if (!dataLine) continue;
				let parsed: { topic?: unknown; payload?: unknown };
				try {
					parsed = JSON.parse(dataLine.slice(6));
				} catch {
					continue;
				}
				if (typeof parsed?.topic !== "string" || !parsed.topic.startsWith(topicPrefix)) continue;
				const kind = parsed.topic.slice(topicPrefix.length);
				if (!PEER_LIVE_KINDS.has(kind)) continue;
				const ep = parsed.payload && typeof parsed.payload === "object" ? (parsed.payload as Record<string, unknown>) : undefined;
				if (!ep) continue;
				const taskId = typeof ep.task === "number" ? ep.task : undefined;
				const rootId = typeof ep.root === "number" ? ep.root : undefined;
				if (taskId !== activeEntry.matchedTask && rootId !== activeEntry.matchedTask) continue;
				const isChild = taskId !== undefined && taskId !== activeEntry.matchedTask;
				if (!isChild && (kind === "done" || kind === "failed")) {
					terminal = {
						status: typeof ep.status === "string" ? ep.status : kind === "done" ? "done" : "failed",
						text: typeof ep.text === "string" ? ep.text : "",
						error: typeof ep.error === "string" ? ep.error : undefined,
					};
					sseAc.abort();
					return;
				}
				if (isChild && (kind === "delta" || kind === "thinking" || kind === "message" || kind === "todos")) continue;
				const liveEv: PeerLiveEvent = { topic: parsed.topic, payload: ep, ts: Date.now() };
				appendPeerLiveEvent(activeEntry.liveEvents, liveEv);
				this.bus.publish(
					"peer/chat-event",
					{ peer, agent, target, session, remoteSession, event: liveEv },
					{ persist: false, source: "peers" },
				);
			}
		};

		try {
			await this.proxyControlSse(
				peer,
				`/events/stream?topic=${encodeURIComponent(`agent/${agent}/#`)}`,
				undefined,
				handleSseChunk,
				resolveEnd,
				sseAc.signal,
			);
			// Re-check once after subscribing so a turn that finished between `/tasks` and `control.sse.open` settles immediately.
			if (!terminal && !sseAc.signal.aborted) {
				const check = await this.fetchRemoteDirectChatTasks(peer, agent, remoteSession);
				const current = check?.find((t) => t.id === activeEntry.matchedTask);
				if (current && !isRemoteTaskActive(current.status)) {
					postSubTasks = check;
					sseAc.abort();
				}
			}
			await ended;
		} catch {
			// Peer offline or rejected SSE: release watcher cleanly below.
		} finally {
			activeEntry.ac.signal.removeEventListener("abort", onCancel);
			if (this.activeDirectChats.get(key) === activeEntry) this.activeDirectChats.delete(key);
		}

		if (activeEntry.ac.signal.aborted) {
			this.bus.publish("peer/chat-updated", { peer, agent, target, session, status: "cancelled", remoteSession }, { persist: false, source: "peers" });
			return;
		}

		const finalTasks = postSubTasks ?? (await this.fetchRemoteDirectChatTasks(peer, agent, remoteSession));
		const finishedTask = finalTasks?.find((t) => t.id === activeEntry.matchedTask);
		if (finishedTask && isRemoteTaskActive(finishedTask.status)) {
			// Transient SSE drop while the remote turn is still running; leave clean for the next sync to re-attach.
			return;
		}
		if (!finishedTask && !terminal) return;

		let reply: DirectPeerMessage | undefined;
		if (finalTasks?.length) {
			const localBefore = this.readDirectChat(peer, agent, session).messages;
			const synced = remoteTasksToDirectMessages(finalTasks, localBefore);
			if (synced.length > 0 && !sameDirectMessages(synced, localBefore)) {
				persistDirectChatMessages(file, synced);
			}
			reply = synced.find((m) => m.id === `rt-${activeEntry.matchedTask}-a` || m.id === `rt-${activeEntry.matchedTask}-e`);
		}
		const status =
			finishedTask?.status === "cancelled" || terminal?.status === "cancelled"
				? "cancelled"
				: finishedTask?.status === "failed" || terminal?.status === "failed"
					? "error"
					: "done";
		if (!reply && terminal && status !== "cancelled") {
			reply = {
				id: `rt-${activeEntry.matchedTask}-${status === "error" ? "e" : "a"}`,
				role: status === "error" ? "error" : "assistant",
				text: status === "error" ? terminal.error || "failed" : terminal.text,
				ts: Date.now(),
			};
			if (fs.existsSync(file)) fs.appendFileSync(file, `${JSON.stringify(reply)}\n`);
		}
		this.bus.publish(
			"peer/chat-updated",
			{
				peer,
				agent,
				target,
				session,
				status,
				...(reply ? { reply } : {}),
				remoteSession,
			},
			{ persist: false, source: "peers" },
		);
	}

	/** Cancel an in-flight direct peer chat turn, propagating cancel to the remote peer. */
	cancelDirectChat(peer: string, agent: string, session: string): boolean {
		const key = this.directChatKey(peer, agent, session);
		const active = this.activeDirectChats.get(key);
		if (!active) return false;
		active.ac.abort();
		if (active.remoteWatched && active.matchedTask !== undefined) {
			const ac = new AbortController();
			const timer = setTimeout(() => ac.abort(), 3000);
			timer.unref();
			void this.proxyControlHttp(
				peer,
				{
					method: "POST",
					path: `/tasks/${active.matchedTask}/cancel`,
					headers: { "content-type": "application/json" },
					body: Buffer.from("{}"),
				},
				ac.signal,
			)
				.catch(() => {})
				.finally(() => clearTimeout(timer));
		}
		return true;
	}

	deleteDirectChat(peer: string, agent: string, session: string): boolean {
		this.cancelDirectChat(peer, agent, session);
		const file = this.chatFile(peer, agent, session);
		if (!fs.existsSync(file)) return false;
		fs.unlinkSync(file);
		this.bus.publish("peer/chat-updated", { peer, agent, target: `${agent}@${peer}`, session, deleted: true }, { persist: false, source: "peers" });
		return true;
	}

	/**
	 * Start a direct owner message to `<agent>@<peer>` without running any local LLM.
	 * Persists the user message immediately, tracks the in-flight RPC for cancellation,
	 * and delivers the remote answer (or error) over `peer/chat-updated` as well as `done`.
	 */
	startDirectChat(
		peer: string,
		agent: string,
		session: string,
		text: string,
		opts?: { title?: string; files?: HandedFile[]; signal?: AbortSignal; model?: string; thinking?: string; mode?: string },
	): { session: string; user: DirectPeerMessage; done: Promise<{ user: DirectPeerMessage; reply: DirectPeerMessage; files: HandedFile[] }> } {
		const peerRec = this.peers.get(peer);
		if (!peerRec) throw new PeerError("bad_request", `unknown peer "${peer}"`);
		if (opts?.files?.length && !peerRec.files) {
			throw new PeerError("forbidden", `file transfer is disabled for peer "${peer}". Enable it in Settings > Peers.`);
		}
		const cleanSession = session.trim() || crypto.randomBytes(6).toString("hex");
		const key = this.directChatKey(peer, agent, cleanSession);
		if (this.activeDirectChats.has(key)) {
			throw new PeerError("bad_request", "a message is already running in this conversation");
		}
		const file = this.chatFile(peer, agent, cleanSession);
		fs.mkdirSync(this.chatsDir, { recursive: true, mode: 0o700 });
		let knownRemoteSession: string | undefined;
		if (!fs.existsSync(file)) {
			const meta = {
				type: "meta",
				peer,
				agent,
				session: cleanSession,
				title: opts?.title || text.trim().slice(0, 60) || cleanSession,
				...(opts?.model ? { model: opts.model } : {}),
				...(opts?.thinking ? { thinking: opts.thinking } : {}),
				...(opts?.mode ? { mode: opts.mode } : {}),
				ts: Date.now(),
			};
			fs.writeFileSync(file, `${JSON.stringify(meta)}\n`, { mode: 0o600 });
		} else {
			try {
				const rawLines = fs.readFileSync(file, "utf8").split("\n");
				if (rawLines[0]) {
					const head = JSON.parse(rawLines[0]);
					if (head?.type === "meta") {
						if (typeof head.remoteSession === "string" && head.remoteSession) knownRemoteSession = head.remoteSession;
						if (opts?.model !== undefined || opts?.thinking !== undefined || opts?.mode !== undefined) {
							if (opts.model) head.model = opts.model;
							else if (opts.model === "") delete head.model;
							if (opts.thinking) head.thinking = opts.thinking;
							else if (opts.thinking === "") delete head.thinking;
							if (opts.mode) head.mode = opts.mode;
							else if (opts.mode === "") delete head.mode;
							rawLines[0] = JSON.stringify(head);
							fs.writeFileSync(file, rawLines.join("\n"), { mode: 0o600 });
						}
					}
				}
			} catch {}
		}
		const user: DirectPeerMessage = {
			id: crypto.randomBytes(6).toString("hex"),
			role: "user",
			text,
			...(opts?.files?.length ? { files: opts.files.map((f) => f.from) } : {}),
			ts: Date.now(),
		};
		fs.appendFileSync(file, `${JSON.stringify(user)}\n`);

		const ac = new AbortController();
		const startedAt = Date.now();
		const activeEntry: ActiveDirectChat = { peer, ac, startedAt, remoteSession: knownRemoteSession, liveEvents: [] };
		this.activeDirectChats.set(key, activeEntry);
		const onOuterAbort = () => ac.abort();
		if (opts?.signal) {
			if (opts.signal.aborted) ac.abort();
			else opts.signal.addEventListener("abort", onOuterAbort, { once: true });
		}

		const target = `${agent}@${peer}`;
		this.bus.publish("peer/chat-updated", { peer, agent, target, session: cleanSession, status: "running", startedAt, user }, { persist: false, source: "peers" });

		const done = (async () => {
			const sseAc = new AbortController();
			const onTurnAbort = () => sseAc.abort();
			if (ac.signal.aborted) sseAc.abort();
			else ac.signal.addEventListener("abort", onTurnAbort, { once: true });
			try {
				// Best-effort live progress stream for owner-trusted peers; filtered to this remote agent only
				// and closed as soon as the turn finishes. Older or untrusted peers reject `control.sse.open`
				// and fall back cleanly to the plain request/response `delegate` RPC.
				const topicPrefix = `agent/${agent}/`;
				const matchNeedle = text.trim().slice(0, 120);
				let sseBuf = "";
				const handleSseChunk = (chunk: string) => {
					if (sseAc.signal.aborted || ac.signal.aborted) return;
					const start = Math.max(0, sseBuf.length - 1);
					sseBuf += chunk;
					for (let i = sseBuf.indexOf("\n\n", start); i >= 0; i = sseBuf.indexOf("\n\n")) {
						const block = sseBuf.slice(0, i);
						sseBuf = sseBuf.slice(i + 2);
						const dataLine = block.split("\n").find((l) => l.startsWith("data: "));
						if (!dataLine) continue;
						let parsed: { topic?: unknown; payload?: unknown };
						try {
							parsed = JSON.parse(dataLine.slice(6));
						} catch {
							continue;
						}
						if (typeof parsed?.topic !== "string" || !parsed.topic.startsWith(topicPrefix)) continue;
						const kind = parsed.topic.slice(topicPrefix.length);
						if (!PEER_LIVE_KINDS.has(kind)) continue;
						const ep = parsed.payload && typeof parsed.payload === "object" ? (parsed.payload as Record<string, unknown>) : undefined;
						if (!ep) continue;
						const taskId = typeof ep.task === "number" ? ep.task : undefined;
						const rootId = typeof ep.root === "number" ? ep.root : undefined;
						if (activeEntry.matchedTask === undefined) {
							if (kind !== "started" || taskId === undefined) continue;
							const matched = activeEntry.remoteSession
								? ep.session === activeEntry.remoteSession
								: ep.kind === "delegate" &&
									typeof ep.session === "string" &&
									ep.session.startsWith("peer-") &&
									typeof ep.prompt === "string" &&
									ep.prompt.startsWith("[task from peer ") &&
									(!matchNeedle || ep.prompt.includes(matchNeedle));
							if (!matched) continue;
							activeEntry.matchedTask = taskId;
							if (typeof ep.session === "string" && ep.session && activeEntry.remoteSession !== ep.session) {
								activeEntry.remoteSession = ep.session;
								persistDirectChatRemoteSession(file, ep.session);
							}
						} else if (taskId !== activeEntry.matchedTask && rootId !== activeEntry.matchedTask) {
							continue;
						}
						const isChild = taskId !== undefined && taskId !== activeEntry.matchedTask;
						// Root done/failed is finalized authoritatively by `peer/chat-updated` when `delegate` resolves.
						if (!isChild && (kind === "done" || kind === "failed")) continue;
						if (isChild && (kind === "delta" || kind === "thinking" || kind === "message" || kind === "todos")) continue;
						// Stamp with the local clock so cross-machine clock skew never jumps the elapsed timer.
						const liveEv: PeerLiveEvent = { topic: parsed.topic, payload: ep, ts: Date.now() };
						appendPeerLiveEvent(activeEntry.liveEvents, liveEv);
						this.bus.publish(
							"peer/chat-event",
							{
								peer,
								agent,
								target,
								session: cleanSession,
								...(activeEntry.remoteSession ? { remoteSession: activeEntry.remoteSession } : {}),
								event: liveEv,
							},
							{ persist: false, source: "peers" },
						);
					}
				};
				await Promise.race([
					this.proxyControlSse(
						peer,
						`/events/stream?topic=${encodeURIComponent(`agent/${agent}/#`)}`,
						undefined,
						handleSseChunk,
						() => {},
						sseAc.signal,
					).catch(() => {}),
					new Promise<void>((resolve) => {
						const t = setTimeout(resolve, 1500);
						t.unref();
					}),
				]);
				const res = await this.delegateToPeer(
					peer,
					{
						agent,
						task: text,
						thread: cleanSession,
						direct: true,
						files: opts?.files,
						...(opts?.model ? { model: opts.model } : {}),
						...(opts?.thinking ? { thinking: opts.thinking } : {}),
						...(opts?.mode ? { mode: opts.mode } : {}),
					},
					ac.signal,
				);
				if (res.session) persistDirectChatRemoteSession(file, res.session);
				const reply: DirectPeerMessage = {
					id: crypto.randomBytes(6).toString("hex"),
					role: "assistant",
					text: res.answer,
					...(res.files.length ? { files: res.files.map((f) => f.from) } : {}),
					...(res.asked ? { asked: res.asked, task: res.task } : {}),
					ts: Date.now(),
				};
				if (fs.existsSync(file)) fs.appendFileSync(file, `${JSON.stringify(reply)}\n`);
				this.bus.publish(
					"peer/chat-updated",
					{
						peer,
						agent,
						target,
						session: cleanSession,
						status: "done",
						userId: user.id,
						reply,
						...(res.session ? { remoteSession: res.session } : {}),
						files: res.files.map((f) => ({ name: f.from, size: f.data.length })),
					},
					{ persist: false, source: "peers" },
				);
				return { user, reply, files: res.files };
			} catch (err) {
				if (ac.signal.aborted) {
					this.bus.publish("peer/chat-updated", { peer, agent, target, session: cleanSession, status: "cancelled", userId: user.id }, { persist: false, source: "peers" });
					throw err;
				}
				const reply: DirectPeerMessage = {
					id: crypto.randomBytes(6).toString("hex"),
					role: "error",
					text: errText(err),
					ts: Date.now(),
				};
				if (fs.existsSync(file)) fs.appendFileSync(file, `${JSON.stringify(reply)}\n`);
				this.bus.publish("peer/chat-updated", { peer, agent, target, session: cleanSession, status: "error", userId: user.id, reply }, { persist: false, source: "peers" });
				throw err;
			} finally {
				ac.signal.removeEventListener("abort", onTurnAbort);
				sseAc.abort();
				opts?.signal?.removeEventListener("abort", onOuterAbort);
				if (this.activeDirectChats.get(key)?.ac === ac) this.activeDirectChats.delete(key);
			}
		})();

		return { session: cleanSession, user, done };
	}

	/**
	 * Send a direct owner message to `<agent>@<peer>` without running any local LLM and wait for the answer.
	 */
	async sendDirectChat(
		peer: string,
		agent: string,
		session: string,
		text: string,
		opts?: { title?: string; files?: HandedFile[]; signal?: AbortSignal; model?: string; thinking?: string; mode?: string },
	): Promise<{ user: DirectPeerMessage; reply: DirectPeerMessage; files: HandedFile[] }> {
		return this.startDirectChat(peer, agent, session, text, opts).done;
	}
}
