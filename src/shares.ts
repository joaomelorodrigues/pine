// Read-only live conversation sharing over P2P WebRTC PeerChannels.
//
// Owns:
// - Share store (<dataDir>/shares/shares.json, atomic write, mode 0600)
// - Single-use 24 h invite links (only SHA-256 hash persisted; constant-time verification)
// - Per-browser Ed25519 viewer grants (strictly scoped to one (agent, session))
// - Isolated guest PeerChannel handler (only `ping`, `share.snapshot`, `share.media`)
// - Transcript projector & per-conversation media allowlist
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Duplex } from "node:stream";
import { normalizeMeetService } from "./peer-pairing.ts";
import { type FrameReader, PeerChannel, PeerError, peerIdFromPublicKey, type RemoteHello } from "./peer-protocol.ts";
import { isUntrustedSession } from "./references.ts";
import type { Bus } from "./store.ts";
import type { PineEvent, Task, TranscriptEntry } from "./types.ts";
import type { Logger } from "./util.ts";

export type ShareRole = "viewer";

export const SHARE_INVITE_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_INVITES_PER_CONV = 10;
export const MAX_GRANTS_PER_CONV = 25;
export const MAX_GRANTS_GLOBAL = 200;
export const MAX_SHARE_MEDIA_BYTES = 10 * 1024 * 1024;
const MAX_SNAPSHOT_TASKS = 80;
const SHARE_SECRET_RE = /^[A-Za-z0-9_-]{22}$/;

export interface ShareInviteRecord {
	id: string;
	agent: string;
	session: string;
	role: ShareRole;
	secretHash: string;
	createdAt: number;
	expiresAt: number;
}

export interface ShareGrantRecord {
	id: string;
	agent: string;
	session: string;
	role: ShareRole;
	/** Raw 32-byte Ed25519 public key encoded as base64url. */
	publicKey: string;
	/** SHA-256 base64url of ssh-ed25519 blob (matches PeerIdentity.peerId). */
	guestId: string;
	device: string;
	createdAt: number;
	lastSeenAt: number;
}

export interface ShareStoreFile {
	version: 1;
	invites: ShareInviteRecord[];
	grants: ShareGrantRecord[];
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

export interface ShareInviteSummary {
	id: string;
	agent: string;
	session: string;
	role: ShareRole;
	createdAt: number;
	expiresAt: number;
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
}

export interface ConversationShareSummary {
	agent: string;
	session: string;
	invites: ShareInviteSummary[];
	grants: ShareGrantSummary[];
	onlineCount: number;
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

export interface GuestTurn {
	taskId: number;
	prompt: string;
	at: number;
	status: Task["status"];
	/** Scoped media refs ("task:<taskId>:<index>") authorized on `share.media`. */
	images: string[];
	entries: GuestEntry[];
	answer?: string;
	error?: string;
}

export interface GuestStreamEvent {
	seq?: number;
	ts: number;
	kind: "started" | "delta" | "thinking" | "tool" | "tool_done" | "message" | "done" | "failed" | "cancelled";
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
	error?: string;
}

export interface GuestSnapshot {
	shareId: string;
	title: string;
	hostName: string;
	agent: { id: string };
	session: string;
	model?: string;
	folder?: string;
	branch?: string;
	running: boolean;
	turns: GuestTurn[];
	liveEvents: GuestStreamEvent[];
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
	conversationInfo(agent: string, session: string): ShareConversationInfo | undefined;
	listTasks(agent: string, session: string, limit: number): Task[];
	transcript(taskId: number): { task: Task; entries: TranscriptEntry[] } | undefined;
	liveEvents(agent: string, session: string): { events: PineEvent[]; running: number[] };
	taskImage(taskId: number, index: number): { mime: string; bytes: Buffer } | undefined;
	toolImage(id: string): { mime: string; bytes: Buffer } | undefined;
	redact?(text: string): string;
	hostName?(): string;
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

function stripPineNote(text: string): string {
	return text.replace(/<pine-note>[\s\S]*?<\/pine-note>\s*/g, "").trim();
}

function sanitizeText(text: unknown, redact?: (s: string) => string): string | undefined {
	if (typeof text !== "string") return undefined;
	const cleaned = stripPineNote(text);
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
): { event: GuestStreamEvent; mediaRefs: string[] } | undefined {
	const parts = ev.topic.split("/");
	if (parts.length !== 3 || parts[0] !== "agent" || parts[1] !== scope.agent) return undefined;
	const kind = parts[2] as GuestStreamEvent["kind"];
	if (!SAFE_LIVE_KINDS.has(kind)) return undefined;
	const p = ev.payload && typeof ev.payload === "object" ? (ev.payload as Record<string, unknown>) : undefined;
	if (!p) return undefined;
	const session = typeof p.session === "string" ? p.session : undefined;
	if (session !== scope.session) return undefined;
	const taskId = typeof p.task === "number" ? p.task : typeof p.id === "number" ? p.id : undefined;
	if (taskId === undefined || !Number.isFinite(taskId)) return undefined;

	const mediaRefs: string[] = [];
	let images: string[] | undefined;
	if (Array.isArray(p.images) && p.images.length) {
		if (kind === "tool_done") {
			images = p.images
				.filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,120}$/.test(id))
				.map((id) => {
					const ref = `tool:${id}`;
					mediaRefs.push(ref);
					return ref;
				});
		}
	}

	const out: GuestStreamEvent = {
		...(typeof ev.seq === "number" ? { seq: ev.seq } : {}),
		ts: ev.ts,
		kind,
		taskId,
		...(typeof p.prompt === "string" ? { prompt: sanitizeText(p.prompt, redact) } : {}),
		...(typeof p.text === "string" ? { text: redact ? redact(p.text) : p.text } : {}),
		...(typeof p.delta === "string" ? { text: redact ? redact(p.delta) : p.delta } : {}),
		...(typeof p.tool === "string" ? { tool: p.tool } : {}),
		...(typeof p.subject === "string" ? { subject: redact ? redact(p.subject) : p.subject } : {}),
		...(typeof p.call === "string" ? { call: p.call } : {}),
		...(typeof p.ok === "boolean" ? { ok: p.ok } : {}),
		...(typeof p.ms === "number" ? { ms: p.ms } : {}),
		...(typeof p.result === "string" ? { result: redact ? redact(p.result) : p.result } : {}),
		...(images?.length ? { images } : {}),
		...(typeof p.error === "string" ? { error: redact ? redact(p.error) : p.error } : {}),
	};
	return { event: out, mediaRefs };
}

/**
 * Pure transcript projector for guest channels.
 * Filters strictly to `(agent, session)`, strips owner-only metadata (approvals, questions, cost,
 * full paths), and builds the exact `allowedMedia` ref allowlist for `share.media`.
 */
export function projectGuestTranscript(opts: {
	shareId: string;
	agent: string;
	session: string;
	provider: ShareDataProvider;
}): { snapshot: GuestSnapshot; allowedMedia: Set<string> } {
	const { shareId, agent, session, provider } = opts;
	const redact = provider.redact;
	const allowedMedia = new Set<string>();
	const info = provider.conversationInfo(agent, session);
	const rawTasks = provider
		.listTasks(agent, session, MAX_SNAPSHOT_TASKS)
		.filter((t) => t.agent === agent && t.session === session)
		.sort((a, b) => a.created - b.created || a.id - b.id);

	const turns: GuestTurn[] = [];
	for (const task of rawTasks) {
		const rawPrompt = typeof task.meta?.body === "string" && task.meta.body.length > 0 ? task.meta.body : task.prompt;
		const prompt = sanitizeText(rawPrompt, redact) ?? "";
		const taskImages: string[] = [];
		const imgCount = Array.isArray(task.meta?.images) ? task.meta.images.length : 0;
		for (let i = 0; i < imgCount; i++) {
			const ref = `task:${task.id}:${i}`;
			taskImages.push(ref);
			allowedMedia.add(ref);
		}

		const t = provider.transcript(task.id);
		const entries: GuestEntry[] = [];
		if (t && t.task.agent === agent && t.task.session === session) {
			for (const entry of t.entries) {
				if (entry.kind === "user") continue;
				if (entry.kind === "thinking" && entry.text) {
					entries.push({ kind: "thinking", text: redact ? redact(entry.text) : entry.text });
				} else if (entry.kind === "text" && entry.text) {
					entries.push({ kind: "text", text: redact ? redact(entry.text) : entry.text });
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

		const answer = typeof task.result === "string" && task.result.length > 0 ? (redact ? redact(task.result) : task.result) : undefined;
		const error = typeof task.error === "string" && task.error.length > 0 ? (redact ? redact(task.error) : task.error) : undefined;

		turns.push({
			taskId: task.id,
			prompt,
			at: task.created,
			status: task.status,
			images: taskImages,
			entries,
			...(answer ? { answer } : {}),
			...(error ? { error } : {}),
		});
	}

	const live = provider.liveEvents(agent, session);
	const liveEvents: GuestStreamEvent[] = [];
	for (const ev of live.events) {
		const projected = sanitizeGuestLiveEvent(ev, { agent, session }, redact);
		if (!projected) continue;
		liveEvents.push(projected.event);
		for (const ref of projected.mediaRefs) allowedMedia.add(ref);
	}

	const hostName = cleanDeviceName(provider.hostName?.() ?? os.hostname().replace(/\.local$/, ""));
	const folderName = info?.folder ? path.basename(info.folder) : undefined;

	return {
		snapshot: {
			shareId,
			title: info?.name || session,
			hostName,
			agent: { id: agent },
			session,
			...(info?.model ? { model: info.model } : {}),
			...(folderName ? { folder: folderName } : {}),
			...(info?.branch ? { branch: info.branch } : {}),
			running: live.running.length > 0,
			turns,
			liveEvents,
		},
		allowedMedia,
	};
}

export type PendingGuestAuth =
	| { kind: "invite"; inviteId: string; agent: string; session: string; publicKey: string; guestId: string; device: string }
	| { kind: "grant"; grantId: string; publicKey: string; device?: string };

interface ActiveGuestConnection {
	grantId: string;
	agent: string;
	session: string;
	channel: PeerChannel;
	allowedMedia: Set<string>;
	unsubBus?: () => void;
}

export class ShareManager {
	private dir: string;
	private file: string;
	private bus?: Bus;
	private log?: Logger;
	private now: () => number;
	private provider?: ShareDataProvider;

	private invites = new Map<string, ShareInviteRecord>();
	private grants = new Map<string, ShareGrantRecord>();
	private liveByGrant = new Map<string, Set<ActiveGuestConnection>>();

	constructor(opts: { dataDir: string; bus?: Bus; log?: Logger; now?: () => number; provider?: ShareDataProvider }) {
		this.dir = path.join(opts.dataDir, "shares");
		this.file = path.join(this.dir, "shares.json");
		this.bus = opts.bus;
		this.log = opts.log;
		this.now = opts.now ?? (() => Date.now());
		this.provider = opts.provider;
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
				if (
					inv &&
					typeof inv.id === "string" &&
					typeof inv.agent === "string" &&
					typeof inv.session === "string" &&
					typeof inv.secretHash === "string" &&
					typeof inv.expiresAt === "number" &&
					inv.expiresAt > t
				) {
					this.invites.set(inv.id, { ...inv, role: "viewer" });
				}
			}
			for (const g of parsed.grants ?? []) {
				if (
					g &&
					typeof g.id === "string" &&
					typeof g.agent === "string" &&
					typeof g.session === "string" &&
					typeof g.publicKey === "string" &&
					typeof g.guestId === "string"
				) {
					this.grants.set(g.id, { ...g, role: "viewer", device: cleanDeviceName(g.device) });
				}
			}
		} catch (err) {
			this.log?.warn(`could not read ${this.file}: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	private save(): void {
		const data: ShareStoreFile = {
			version: 1,
			invites: [...this.invites.values()],
			grants: [...this.grants.values()],
		};
		atomicWrite(this.file, `${JSON.stringify(data, null, 2)}\n`, 0o600);
	}

	private pruneExpiredInvites(): boolean {
		const t = this.now();
		let removed = false;
		for (const [id, inv] of this.invites) {
			if (inv.expiresAt <= t) {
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
			if (filter?.session && inv.session !== filter.session) continue;
			get(inv.agent, inv.session).invites.push({
				id: inv.id,
				agent: inv.agent,
				session: inv.session,
				role: inv.role,
				createdAt: inv.createdAt,
				expiresAt: inv.expiresAt,
			});
		}
		for (const g of this.grants.values()) {
			if (filter?.agent && g.agent !== filter.agent) continue;
			if (filter?.session && g.session !== filter.session) continue;
			const online = this.isGrantOnline(g.id);
			const conv = get(g.agent, g.session);
			if (online) conv.onlineCount++;
			conv.grants.push({
				id: g.id,
				agent: g.agent,
				session: g.session,
				role: g.role,
				guestId: g.guestId,
				device: g.device,
				createdAt: g.createdAt,
				lastSeenAt: g.lastSeenAt,
				online,
			});
		}
		for (const c of byConv.values()) {
			c.invites.sort((a, b) => b.createdAt - a.createdAt);
			c.grants.sort((a, b) => (a.online === b.online ? b.lastSeenAt - a.lastSeenAt : a.online ? -1 : 1));
		}
		return [...byConv.values()];
	}

	/** Owner-only: create a single-use 24 h read-only share invite link. */
	createInvite(agent: string, session: string, opts: { service: string; peerId: string }): CreatedShareInvite {
		if (!this.provider) throw new PeerError("internal", "share provider is not configured");
		if (!this.provider.hasAgent(agent)) throw new PeerError("bad_request", `unknown agent "${agent}"`);
		const info = this.provider.conversationInfo(agent, session);
		const ineligible = shareIneligibilityReason(session, info);
		if (ineligible) throw new PeerError("bad_request", ineligible);
		if (!info) {
			const tasks = this.provider.listTasks(agent, session, 1);
			if (!tasks.length) throw new PeerError("bad_request", `conversation "${session}" does not exist`);
		}

		this.pruneExpiredInvites();
		const activeForConv = [...this.invites.values()].filter((i) => i.agent === agent && i.session === session).length;
		if (activeForConv >= MAX_INVITES_PER_CONV) {
			throw new PeerError("bad_request", `at most ${MAX_INVITES_PER_CONV} pending share links per conversation`);
		}

		const id = crypto.randomBytes(12).toString("base64url");
		const secret = crypto.randomBytes(16).toString("base64url");
		const createdAt = this.now();
		const expiresAt = createdAt + SHARE_INVITE_TTL_MS;
		const rec: ShareInviteRecord = {
			id,
			agent,
			session,
			role: "viewer",
			secretHash: hashShareSecret(secret),
			createdAt,
			expiresAt,
		};
		this.invites.set(id, rec);
		this.save();
		this.emitChanged(agent, session);

		const service = normalizeMeetService(opts.service);
		return {
			id,
			agent,
			session,
			role: "viewer",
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

	/** Owner-only: revoke a paired guest browser immediately and drop any live channel. */
	revokeGrant(id: string): boolean {
		const g = this.grants.get(id);
		if (!g) return false;
		this.grants.delete(id);
		this.save();
		this.closeGrantConnections(id);
		this.emitChanged(g.agent, g.session);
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
				grantIds.push(id);
				revokedGrants++;
			}
		}
		if (revokedInvites || revokedGrants) {
			this.save();
			for (const gid of grantIds) this.closeGrantConnections(gid);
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
			const set = this.liveByGrant.get(gid);
			if (!set) continue;
			for (const conn of set) {
				conn.session = to;
				conn.channel.notify("share.meta", { session: to, title });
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

	/** Periodic cleanup: drop expired invites and grants pointing to deleted conversations. */
	prune(exists: (agent: string, session: string) => boolean): { expiredInvites: number; orphanGrants: number } {
		const t = this.now();
		let expiredInvites = 0;
		let orphanGrants = 0;
		for (const [id, inv] of [...this.invites]) {
			if (inv.expiresAt <= t || !exists(inv.agent, inv.session)) {
				this.invites.delete(id);
				expiredInvites++;
			}
		}
		const orphanGrantIds: string[] = [];
		for (const [id, g] of [...this.grants]) {
			if (!exists(g.agent, g.session)) {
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

		// Path 1: First open — verify single-use invite secret in constant time
		if (remote.shareSecret) {
			if (!SHARE_SECRET_RE.test(remote.shareSecret)) {
				throw new PeerError("denied", "share_invalid");
			}
			const pruned = this.pruneExpiredInvites();
			const wantedHash = hashShareSecret(remote.shareSecret);
			let matched: ShareInviteRecord | undefined;
			for (const inv of this.invites.values()) {
				if (timingSafeTextEqual(inv.secretHash, wantedHash)) {
					matched = inv;
					break;
				}
			}
			if (!matched) {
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
				agent: matched.agent,
				session: matched.session,
				publicKey: remote.publicKey,
				guestId: derivedGuestId,
				device: cleanDeviceName(remote.device),
			};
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
	 * atomically consumes the single-use invite and mints the persistent grant, or refreshes `lastSeenAt`.
	 */
	commitGuestAuth(pending: PendingGuestAuth): ShareGrantRecord {
		if (pending.kind === "invite") {
			const inv = this.invites.get(pending.inviteId);
			if (!inv || inv.expiresAt <= this.now()) {
				if (inv) {
					this.invites.delete(inv.id);
					this.save();
				}
				throw new PeerError("denied", "share_invalid");
			}
			if (this.grants.size >= MAX_GRANTS_GLOBAL) {
				throw new PeerError("denied", "share_limit");
			}
			const convGrants = [...this.grants.values()].filter((g) => g.agent === inv.agent && g.session === inv.session).length;
			if (convGrants >= MAX_GRANTS_PER_CONV) {
				throw new PeerError("denied", "share_limit");
			}
			this.invites.delete(inv.id);
			const t = this.now();
			const grant: ShareGrantRecord = {
				id: crypto.randomBytes(12).toString("base64url"),
				agent: inv.agent,
				session: inv.session,
				role: "viewer",
				publicKey: pending.publicKey,
				guestId: pending.guestId,
				device: pending.device,
				createdAt: t,
				lastSeenAt: t,
			};
			this.grants.set(grant.id, grant);
			this.save();
			this.emitChanged(grant.agent, grant.session);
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
	 * Attach an isolated read-only guest `PeerChannel`.
	 * Only `ping`, `share.snapshot`, and `share.media` are registered. Every other method returns `forbidden`.
	 */
	attachGuestChannel(grant: ShareGrantRecord, stream: Duplex, reader: FrameReader): PeerChannel {
		const conn: ActiveGuestConnection = {
			grantId: grant.id,
			agent: grant.agent,
			session: grant.session,
			channel: undefined as unknown as PeerChannel,
			allowedMedia: new Set<string>(),
		};

		const channel = new PeerChannel(stream, reader, async (method, params) => {
			// Always check live grant table so revocation applies immediately even mid-session.
			const current = this.grants.get(grant.id);
			if (!current) {
				channel.notify("share.revoked", { id: grant.id });
				channel.close();
				throw new PeerError("forbidden", "share_revoked");
			}
			if (method === "ping") {
				return { ok: true, shareId: current.id, ts: this.now() };
			}
			if (method === "share.snapshot") {
				if (!this.provider) throw new PeerError("internal", "share provider is not configured");
				const { snapshot, allowedMedia } = projectGuestTranscript({
					shareId: current.id,
					agent: current.agent,
					session: current.session,
					provider: this.provider,
				});
				conn.allowedMedia = allowedMedia;
				return snapshot;
			}
			if (method === "share.media") {
				if (!this.provider) throw new PeerError("internal", "share provider is not configured");
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
				const ref = typeof p.ref === "string" ? p.ref : "";
				if (!ref || !conn.allowedMedia.has(ref)) {
					throw new PeerError("forbidden", "media not allowed for this shared conversation");
				}
				const pic = this.resolveAllowedMedia(current, ref);
				if (!pic) throw new PeerError("forbidden", "media unavailable");
				if (pic.bytes.length > MAX_SHARE_MEDIA_BYTES) {
					throw new PeerError("bad_request", "media exceeds size limit");
				}
				return { mime: pic.mime, dataBase64: pic.bytes.toString("base64") };
			}
			throw new PeerError("forbidden", `method "${method}" is not allowed on a shared conversation channel`);
		});

		conn.channel = channel;

		let set = this.liveByGrant.get(grant.id);
		if (!set) {
			set = new Set();
			this.liveByGrant.set(grant.id, set);
		}
		set.add(conn);

		// Stream live events strictly filtered to `(conn.agent, conn.session)`.
		if (this.bus) {
			conn.unsubBus = this.bus.subscribe("agent/#", (ev) => {
				if (channel.isClosed) return;
				const projected = sanitizeGuestLiveEvent(ev, { agent: conn.agent, session: conn.session }, this.provider?.redact);
				if (!projected) return;
				for (const ref of projected.mediaRefs) conn.allowedMedia.add(ref);
				if (projected.event.kind === "started") {
					// Add any task-attached image refs from the newly created task record.
					const task = this.provider?.transcript(projected.event.taskId)?.task;
					if (task && task.agent === conn.agent && task.session === conn.session && Array.isArray(task.meta?.images)) {
						const refs = task.meta.images.map((_, idx) => `task:${task.id}:${idx}`);
						for (const r of refs) conn.allowedMedia.add(r);
						if (refs.length) projected.event.images = refs;
					}
				}
				channel.notify("share.event", projected.event);
			});
		}

		this.emitChanged(grant.agent, grant.session);

		channel.onClose(() => {
			conn.unsubBus?.();
			conn.unsubBus = undefined;
			const cur = this.liveByGrant.get(grant.id);
			if (cur) {
				cur.delete(conn);
				if (cur.size === 0) this.liveByGrant.delete(grant.id);
			}
			const g = this.grants.get(grant.id);
			if (g) {
				g.lastSeenAt = this.now();
				this.save();
				this.emitChanged(g.agent, g.session);
			}
		});

		return channel;
	}

	private resolveAllowedMedia(grant: ShareGrantRecord, ref: string): { mime: string; bytes: Buffer } | undefined {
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
		for (const [, set] of [...this.liveByGrant]) {
			for (const conn of set) {
				conn.unsubBus?.();
				conn.unsubBus = undefined;
				conn.channel.close();
			}
		}
		this.liveByGrant.clear();
	}
}
