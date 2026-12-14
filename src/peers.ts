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
	type CheckedIncomingDelegate,
	decodeWireFiles,
	DEFAULT_PEER_RATE_LIMIT,
	type DelegateRequest,
	type DelegateResponse,
	encodeWireFiles,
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
} from "./peer-protocol.ts";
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
import type { Bus } from "./store.ts";
import type { Trust } from "./types.ts";
import { errText, type Logger } from "./util.ts";

export interface PeerSummary {
	name: string;
	peerId: string;
	shortId: string;
	trust: PeerTrust;
	agents: string[];
	approval: PeerApproval;
	rateLimit: number;
	usage: number;
	files: boolean;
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

export type IncomingDelegateExecutor = (call: IncomingDelegateCall) => Promise<{ answer: string; files?: HandedFile[] }>;

export interface DirectPeerMessage {
	id: string;
	role: "user" | "assistant" | "error";
	text: string;
	files?: string[];
	ts: number;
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
}

export interface OutgoingLanPairing {
	peerId: string;
	shortId: string;
	name: string;
	/** 4-digit SAS code once remote hello is verified; omitted while still dialing. */
	code?: string;
	startedAt: number;
}

interface ActiveLanWaiter {
	req: PendingLanRequest;
	resolve: (decision: { allow: boolean; peer?: PeerRecord }) => void;
}

function sanitizeCatalog(raw: unknown): RemoteAgentInfo[] {
	if (!Array.isArray(raw)) return [];
	return raw
		.filter((a): a is Record<string, unknown> => Boolean(a && typeof a === "object" && typeof (a as Record<string, unknown>).id === "string"))
		.map((a) => ({
			id: String(a.id),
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

function defaultsForTrust(trust: PeerTrust): { agents: string[]; approval: PeerApproval; rateLimit: number; files: boolean } {
	if (trust === "owner") return { agents: ["*"], approval: "auto", rateLimit: 0, files: true };
	return { agents: [], approval: "ask", rateLimit: DEFAULT_PEER_RATE_LIMIT, files: false };
}

export class PeerManager {
	private cfg: PineConfig;
	private bus: Bus;
	private log: Logger;
	private dir: string;
	private chatsDir: string;
	private identityFile: string;
	private peersFile: string;
	readonly identity: PeerIdentity;

	private peers = new Map<string, PeerRecord>();
	private byPeerId = new Map<string, PeerRecord>();
	private channels = new Map<string, PeerChannel>();
	private ephemeralChannels = new Map<PeerChannel, PeerRecord>();
	private catalogs = new Map<string, RemoteAgentInfo[]>();
	private invites: InviteStore;
	private lanGate: LanPairingGate;
	private lanWaiters = new Map<string, ActiveLanWaiter>();
	private lanOutgoing = new Map<string, OutgoingLanPairing>();
	private limiter: RateLimiter;
	private host?: MeetHost;
	private lan?: LanPeerDiscovery;
	private executor?: IncomingDelegateExecutor;

	constructor(opts: { cfg: PineConfig; bus: Bus; log: Logger; now?: () => number }) {
		this.cfg = opts.cfg;
		this.bus = opts.bus;
		this.log = opts.log;
		this.invites = new InviteStore(opts.now);
		this.lanGate = new LanPairingGate(opts.now);
		this.limiter = new RateLimiter(opts.now);
		this.dir = path.join(opts.cfg.dataDir, "peers");
		this.chatsDir = path.join(this.dir, "chats");
		this.identityFile = path.join(this.dir, "identity.key");
		this.peersFile = path.join(this.dir, "peers.json");
		fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
		this.identity = this.loadOrCreateIdentity();
		this.loadPeers();
	}

	setDelegateExecutor(fn: IncomingDelegateExecutor): void {
		this.executor = fn;
	}

	start(): void {
		const hasRtcPeer = [...this.peers.values()].some((p) => p.transport === "webrtc");
		if (this.cfg.peers.enabled || hasRtcPeer) {
			this.cfg.peers.enabled = true;
			this.startHost();
		}
		this.lan = new LanPeerDiscovery(this.identity.peerId, this.cfg.peers.service, this.log, () => this.emitChanged());
		if (this.cfg.peers.enabled && this.cfg.peers.visible) {
			this.lan.setVisible(true);
			this.lan.startBrowse();
		}
		// Warm catalogs for already-paired WebRTC peers lazily in the background without blocking startup.
		if (this.cfg.peers.enabled && webrtcAvailable()) {
			for (const peer of this.peers.values()) {
				if (peer.transport === "webrtc") void this.refreshCatalog(peer.name).catch(() => {});
			}
		}
	}

	stop(): void {
		this.host?.stop();
		this.host = undefined;
		this.lan?.stop();
		this.lan = undefined;
		for (const w of this.lanWaiters.values()) w.resolve({ allow: false });
		this.lanWaiters.clear();
		this.lanOutgoing.clear();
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
		if (!fs.existsSync(this.peersFile)) return;
		try {
			const raw = JSON.parse(fs.readFileSync(this.peersFile, "utf8"));
			if (!Array.isArray(raw)) return;
			for (const item of raw) {
				if (!item || typeof item !== "object" || !validPeerName(item.name)) continue;
				const trust: PeerTrust = item.trust === "owner" ? "owner" : "untrusted";
				const d = defaultsForTrust(trust);
				const rec: PeerRecord = {
					name: item.name,
					peerId: typeof item.peerId === "string" ? item.peerId : "",
					publicKey: typeof item.publicKey === "string" ? item.publicKey : "",
					trust,
					agents: Array.isArray(item.agents) ? item.agents.map(String) : d.agents,
					approval: item.approval === "auto" || item.approval === "ask" ? item.approval : d.approval,
					rateLimit: typeof item.rateLimit === "number" && Number.isInteger(item.rateLimit) && item.rateLimit >= 0 ? item.rateLimit : d.rateLimit,
					files: typeof item.files === "boolean" ? item.files : d.files,
					transport: item.transport === "ssh" ? "ssh" : "webrtc",
					...(typeof item.sshHost === "string" && item.sshHost ? { sshHost: item.sshHost } : {}),
					...(typeof item.service === "string" && item.service
						? { service: item.service.trim().replace(/\/+$/, "").toLowerCase() === LEGACY_MEET_SERVICE ? DEFAULT_MEET_SERVICE : item.service }
						: {}),
					addedAt: typeof item.addedAt === "number" ? item.addedAt : Date.now(),
				};
				this.peers.set(rec.name, rec);
				if (rec.peerId) this.byPeerId.set(rec.peerId, rec);
			}
		} catch (err) {
			this.log.warn(`could not load peers.json: ${errText(err)}`);
		}
	}

	private savePeers(): void {
		const list = [...this.peers.values()].sort((a, b) => a.name.localeCompare(b.name));
		atomicWrite(this.peersFile, `${JSON.stringify(list, null, 2)}\n`, 0o600);
	}

	private emitChanged(): void {
		this.bus.publish("peer/changed", { count: this.peers.size, hostOnline: Boolean(this.host?.isOnline) }, { source: "peers" });
	}

	private localCatalog(): RemoteAgentInfo[] {
		return Object.values(this.cfg.agents).map((a) => ({
			id: a.id,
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

	list(): PeerSummary[] {
		return [...this.peers.values()]
			.sort((a, b) => a.name.localeCompare(b.name))
			.map((p) => ({
				name: p.name,
				peerId: p.peerId,
				shortId: (p.peerId || p.name).slice(0, 8),
				trust: p.trust,
				agents: [...p.agents],
				approval: p.approval,
				rateLimit: p.rateLimit,
				usage: this.limiter.usage(p.peerId || p.name),
				files: p.files,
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
		const discover = next.enabled && next.visible;
		this.lan?.setVisible(discover);
		if (discover) this.lan?.startBrowse();
		else this.lan?.stopBrowse();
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

	/** Add a peer reached directly via SSH (`ssh <host> pine peer stdio`). */
	async addSsh(opts: {
		name: string;
		host: string;
		trust?: PeerTrust;
		agents?: string[];
		approval?: PeerApproval;
		rateLimit?: number;
		files?: boolean;
		dialOverride?: () => Duplex;
	}): Promise<PeerSummary> {
		if (!validPeerName(opts.name)) throw new PeerError("bad_request", `invalid peer name "${opts.name}" (use lowercase letters, numbers, hyphens)`);
		if (this.peers.has(opts.name)) throw new PeerError("bad_request", `peer "${opts.name}" already exists`);
		const parsed = opts.dialOverride ? { host: opts.host } : sshHost(opts.host);
		if (!parsed) throw new PeerError("bad_request", "missing SSH host");

		const trust: PeerTrust = opts.trust ?? "owner";
		const d = defaultsForTrust(trust);
		const rec: PeerRecord = {
			name: opts.name,
			peerId: "",
			publicKey: "",
			trust,
			agents: opts.agents ? [...opts.agents] : d.agents,
			approval: opts.approval ?? d.approval,
			rateLimit: opts.rateLimit ?? d.rateLimit,
			files: opts.files ?? d.files,
			transport: "ssh",
			sshHost: parsed.host,
			addedAt: Date.now(),
		};

		// Connect immediately to verify reachability, learn remote Ed25519 identity, and fetch catalog.
		const stream = opts.dialOverride ? opts.dialOverride() : dialSshPeer(parsed.host, opts.name);
		const auth = await authenticateChannel(stream, this.identity, (remote) => remote);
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
		trust?: PeerTrust;
		agents?: string[];
		approval?: PeerApproval;
		rateLimit?: number;
		files?: boolean;
	}): CreatedInvite {
		if (!validPeerName(opts.name)) throw new PeerError("bad_request", `invalid peer name "${opts.name}" (use lowercase letters, numbers, hyphens)`);
		if (this.peers.has(opts.name)) throw new PeerError("bad_request", `peer "${opts.name}" already exists`);
		const trust: PeerTrust = opts.trust ?? "untrusted";
		const d = defaultsForTrust(trust);
		const created = this.invites.create({
			name: opts.name,
			trust,
			agents: opts.agents ? [...opts.agents] : d.agents,
			approval: opts.approval ?? d.approval,
			rateLimit: opts.rateLimit ?? d.rateLimit,
			files: opts.files ?? d.files,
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

		const alias = opts.name ? opts.name.trim() : this.uniquePeerName(`peer-${parsed.peerId.slice(0, 6)}`);
		if (!validPeerName(alias)) throw new PeerError("bad_request", `invalid peer name "${alias}"`);
		if (this.peers.has(alias)) throw new PeerError("bad_request", `peer "${alias}" already exists`);

		const trust: PeerTrust = opts.trust ?? "untrusted";
		const d = defaultsForTrust(trust);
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
			name: alias,
			peerId: auth.peerId,
			publicKey: auth.publicKey,
			trust,
			agents: opts.agents ? [...opts.agents] : d.agents,
			approval: opts.approval ?? d.approval,
			rateLimit: opts.rateLimit ?? d.rateLimit,
			files: opts.files ?? d.files,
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

	/** Modify a paired peer's permissions or alias. */
	updatePeer(
		name: string,
		patch: { name?: string; trust?: PeerTrust; agents?: string[]; approval?: PeerApproval; rateLimit?: number; files?: boolean },
	): PeerSummary {
		const rec = this.peers.get(name);
		if (!rec) throw new PeerError("bad_request", `peer "${name}" not found`);

		if (patch.name && patch.name !== name) {
			if (!validPeerName(patch.name)) throw new PeerError("bad_request", `invalid peer name "${patch.name}"`);
			if (this.peers.has(patch.name)) throw new PeerError("bad_request", `peer "${patch.name}" already exists`);
			this.peers.delete(name);
			const ch = this.channels.get(name);
			if (ch) {
				this.channels.delete(name);
				this.channels.set(patch.name, ch);
			}
			const cat = this.catalogs.get(name);
			if (cat) {
				this.catalogs.delete(name);
				this.catalogs.set(patch.name, cat);
			}
			rec.name = patch.name;
			this.peers.set(rec.name, rec);
		}
		if (patch.trust === "owner" || patch.trust === "untrusted") rec.trust = patch.trust;
		if (Array.isArray(patch.agents)) rec.agents = patch.agents.map(String);
		if (patch.approval === "ask" || patch.approval === "auto") rec.approval = patch.approval;
		if (typeof patch.rateLimit === "number" && Number.isInteger(patch.rateLimit) && patch.rateLimit >= 0) rec.rateLimit = patch.rateLimit;
		if (typeof patch.files === "boolean") rec.files = patch.files;

		this.savePeers();
		const ch = this.channels.get(rec.name);
		if (ch) this.pushCatalogToChannel(rec, ch);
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
		channel.notify("catalog", { agents: catalogForPeer(peer, this.localCatalog()) });
	}

	/** Immediately revoke a peer, closing any active connection and clearing cached state. */
	removePeer(name: string): boolean {
		const rec = this.peers.get(name);
		if (!rec) return false;
		this.peers.delete(name);
		if (rec.peerId) this.byPeerId.delete(rec.peerId);
		const ch = this.channels.get(name);
		if (ch) {
			this.channels.delete(name);
			ch.close();
		}
		this.catalogs.delete(name);
		this.limiter.clear(rec.peerId || rec.name);
		this.savePeers();
		this.emitChanged();
		return true;
	}

	/** Discover nearby Pine instances advertising `_pine-peer._tcp` on the local network. */
	nearby(): NearbyPeer[] {
		return (this.lan?.listNearby() ?? []).filter((n) => !this.byPeerId.has(n.peerId));
	}

	/**
	 * Initiate ADR 0005 LAN pairing with a discovered nearby peer:
	 * Dials via `/meet/join` carrying the Bonjour TXT nonce, computes the 4-digit SAS code,
	 * and waits for the target owner to confirm on their `PairingQuestion` toast.
	 */
	async pairNearby(opts: {
		peerId: string;
		name?: string;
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

		const alias = opts.name?.trim() || this.uniquePeerName(`pine-${opts.peerId.slice(0, 6)}`);
		if (!validPeerName(alias)) throw new PeerError("bad_request", `invalid peer name "${alias}"`);
		if (this.peers.has(alias)) throw new PeerError("bad_request", `peer "${alias}" already exists`);

		const trust: PeerTrust = opts.trust ?? "untrusted";
		const d = defaultsForTrust(trust);
		const localNonce = crypto.randomBytes(32).toString("hex");
		const startedAt = Date.now();
		const outgoing: OutgoingLanPairing = {
			peerId: opts.peerId,
			shortId: opts.peerId.slice(0, 8),
			name: alias,
			startedAt,
		};
		this.lanOutgoing.set(opts.peerId, outgoing);
		this.bus.publish("peer/nearby-outgoing", { ...outgoing }, { persist: false, source: "peers" });
		this.emitChanged();

		try {
			const stream = opts.dialOverride
				? await opts.dialOverride(service, opts.peerId)
				: await dialWebRtcPeer(service, opts.peerId, alias);
			let sasCode = "";
			const auth = await authenticateChannel(
				stream,
				this.identity,
				(remote) => {
					if (remote.peerId !== opts.peerId) return undefined;
					sasCode = deriveSasCode(this.identity.peerId, localNonce, remote.peerId, lanNonce);
					const withCode: OutgoingLanPairing = { ...outgoing, code: sasCode };
					this.lanOutgoing.set(opts.peerId, withCode);
					this.bus.publish("peer/nearby-outgoing", { ...withCode }, { persist: false, source: "peers" });
					this.emitChanged();
					return remote;
				},
				{ lanNonce, nonce: localNonce },
			);

			const rec: PeerRecord = {
				name: alias,
				peerId: auth.peerId,
				publicKey: auth.publicKey,
				trust,
				agents: opts.agents ? [...opts.agents] : d.agents,
				approval: d.approval,
				rateLimit: d.rateLimit,
				files: d.files,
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
		} finally {
			if (this.lanOutgoing.delete(opts.peerId)) {
				this.emitChanged();
			}
		}
	}

	/** Owner answers a pending ADR 0005 LAN pairing toast on the target Pine. */
	answerNearby(
		id: string,
		allow: boolean,
		opts?: { name?: string; trust?: PeerTrust; agents?: string[] },
	): { ok: true; peer?: PeerSummary; pausedUntil?: number } | { ok: false; error: string } {
		const res = this.lanGate.answer(id, allow);
		if (!res.ok) return res;
		const waiter = this.lanWaiters.get(id);
		this.lanWaiters.delete(id);
		let created: PeerRecord | undefined;
		if (res.allow) {
			const trust: PeerTrust = opts?.trust ?? "untrusted";
			const d = defaultsForTrust(trust);
			const alias = opts?.name?.trim() || this.uniquePeerName(`pine-${res.request.peerId.slice(0, 6)}`);
			created = {
				name: alias,
				peerId: res.request.peerId,
				publicKey: res.request.publicKey,
				trust,
				agents: opts?.agents ? [...opts.agents] : d.agents,
				approval: d.approval,
				rateLimit: d.rateLimit,
				files: d.files,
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
			const auth = await authenticateChannel<PeerRecord>(stream, this.identity, async (remote) => {
				// 1. Existing paired peer (verify public key still matches and wasn't revoked)
				const known = this.byPeerId.get(remote.peerId);
				if (known && known.publicKey === remote.publicKey) return known;

				// 2. Single-use P2P invite secret
				if (remote.inviteSecret) {
					const inv = this.invites.consume(remote.inviteSecret);
					if (!inv) return undefined;
					const alias = this.peers.has(inv.name) ? this.uniquePeerName(inv.name) : inv.name;
					const rec: PeerRecord = {
						name: alias,
						peerId: remote.peerId,
						publicKey: remote.publicKey,
						trust: inv.trust,
						agents: [...inv.agents],
						approval: inv.approval,
						rateLimit: inv.rateLimit,
						files: inv.files,
						transport: "webrtc",
						service: inv.service,
						addedAt: Date.now(),
					};
					this.peers.set(rec.name, rec);
					this.byPeerId.set(rec.peerId, rec);
					this.savePeers();
					this.bus.publish("peer/joined", { name: rec.name, peerId: rec.peerId, trust: rec.trust }, { source: "peers" });
					this.emitChanged();
					return rec;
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
						this.lanWaiters.set(gated.id, { req: gated, resolve });
						const timer = setTimeout(() => {
							if (this.lanWaiters.has(gated.id)) {
								this.lanWaiters.delete(gated.id);
								this.lanGate.answer(gated.id, false);
								resolve({ allow: false });
							}
						}, 90_000);
						timer.unref?.();
					});
					return decision.allow ? decision.peer : undefined;
				}

				// 4. Direct SSH `pine peer stdio`: SSH already authenticated the OS owner of this machine.
				if (opts.sshOwner) {
					return {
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
					};
				}

				return undefined;
			});

			const peer = auth.meta;
			this.attachChannel(peer, stream, auth.reader);
			if (this.peers.has(peer.name)) {
				void this.refreshCatalog(peer.name).catch(() => {});
			}
		} catch (err) {
			this.log.debug(`rejected incoming peer stream: ${errText(err)}`);
			stream.destroy();
		}
	}

	private attachChannel(peer: PeerRecord, stream: Duplex, reader: import("./peer-protocol.ts").FrameReader): PeerChannel {
		const existing = this.channels.get(peer.name);
		if (existing && !existing.isClosed) existing.close();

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
				if (method === "ping") return { ok: true, peerId: this.identity.peerId, ts: Date.now() };
				if (method === "catalog") {
					return { agents: catalogForPeer(current, this.localCatalog()) };
				}
				if (method === "delegate") {
					if (!this.executor) throw new PeerError("internal", "daemon agent executor is not ready");
					const localIds = Object.keys(this.cfg.agents);
					const checked = enforceIncomingDelegate(current, params, localIds, this.limiter);
					const out = await this.executor({ peer: current, checked, signal });
					const res: DelegateResponse = {
						answer: out.answer,
						...(out.files?.length ? { files: encodeWireFiles(out.files) } : {}),
					};
					return res;
				}
				throw new PeerError("bad_request", `unknown peer RPC method "${method}"`);
			},
			(method, params) => {
				if (method !== "catalog") return;
				if (!this.peers.has(peer.name)) return;
				const p = params && typeof params === "object" ? (params as Record<string, unknown>) : undefined;
				if (Array.isArray(p?.agents)) {
					this.catalogs.set(peer.name, sanitizeCatalog(p.agents));
					this.emitChanged();
				} else {
					void this.refreshCatalog(peer.name).catch(() => {});
				}
			},
		);

		if (this.peers.has(peer.name)) {
			this.channels.set(peer.name, channel);
			channel.onClose(() => {
				if (this.channels.get(peer.name) === channel) {
					this.channels.delete(peer.name);
					this.emitChanged();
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

	/** Ensure an open authenticated channel to `peerName`, or fail immediately with `offline` (Q7). */
	private async ensureChannel(peerName: string): Promise<{ peer: PeerRecord; channel: PeerChannel }> {
		const peer = this.peers.get(peerName);
		if (!peer) throw new PeerError("bad_request", `unknown peer "${peerName}"`);
		const open = this.channels.get(peerName);
		if (open && !open.isClosed) return { peer, channel: open };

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
			const channel = this.attachChannel(peer, stream, auth.reader);
			return { peer, channel };
		} catch (err) {
			stream.destroy();
			if (err instanceof PeerError) throw err;
			throw new PeerError("offline", `peer "${peerName}" is offline (${errText(err)})`);
		}
	}

	/** Fetch and cache the remote agent catalog exposed to us by `peerName`. */
	async refreshCatalog(peerName: string): Promise<RemoteAgentInfo[]> {
		const { channel } = await this.ensureChannel(peerName);
		const res = await channel.call<{ agents?: RemoteAgentInfo[] }>("catalog");
		const list = sanitizeCatalog(res?.agents);
		this.catalogs.set(peerName, list);
		this.emitChanged();
		return list;
	}

	/** Execute an outgoing `delegate` RPC to `<req.agent>@<peerName>`, returning answer and any received files. */
	async delegateToPeer(
		peerName: string,
		req: { agent: string; task: string; thread?: string; files?: HandedFile[] },
		signal?: AbortSignal,
	): Promise<{ answer: string; files: HandedFile[] }> {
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
		};
		const res = await channel.call<DelegateResponse>("delegate", payload, signal);
		const answer = typeof res?.answer === "string" ? res.answer : "";
		const files = res?.files?.length ? (peer.files ? decodeWireFiles(res.files) : []) : [];
		return { answer, files };
	}

	// ---- Caller-side direct peer chat storage (AgentPicker direct remote conversations) ----

	private chatFile(peer: string, agent: string, session: string): string {
		const safe = (s: string) => s.replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 64) || "chat";
		return path.join(this.chatsDir, `${safe(peer)}__${safe(agent)}__${safe(session)}.jsonl`);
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
				out.push({
					id: `${head.agent}@${head.peer}:${head.session}`,
					peer: head.peer,
					agent: head.agent,
					target: `${head.agent}@${head.peer}`,
					session: head.session,
					title: head.title || head.session,
					updatedAt: typeof last?.ts === "number" ? last.ts : head.ts || 0,
					count: Math.max(0, lines.length - 1),
				});
			} catch {}
		}
		return out.sort((a, b) => b.updatedAt - a.updatedAt);
	}

	readDirectChat(peer: string, agent: string, session: string): { meta?: { peer: string; agent: string; session: string; title: string }; messages: DirectPeerMessage[] } {
		const file = this.chatFile(peer, agent, session);
		if (!fs.existsSync(file)) return { messages: [] };
		const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
		let meta: { peer: string; agent: string; session: string; title: string } | undefined;
		const messages: DirectPeerMessage[] = [];
		for (const line of lines) {
			try {
				const rec = JSON.parse(line);
				if (rec?.type === "meta") meta = { peer: rec.peer, agent: rec.agent, session: rec.session, title: rec.title || rec.session };
				else if (rec?.role) messages.push(rec as DirectPeerMessage);
			} catch {}
		}
		return { meta, messages };
	}

	deleteDirectChat(peer: string, agent: string, session: string): boolean {
		const file = this.chatFile(peer, agent, session);
		if (!fs.existsSync(file)) return false;
		fs.unlinkSync(file);
		this.bus.publish("peer/chat-updated", { target: `${agent}@${peer}`, session, deleted: true }, { source: "peers" });
		return true;
	}

	/**
	 * Send a direct owner message to `<agent>@<peer>` without running any local LLM.
	 * Persists user message + remote answer locally and forwards straight over `delegate` RPC (`thread: session`).
	 */
	async sendDirectChat(
		peer: string,
		agent: string,
		session: string,
		text: string,
		opts?: { title?: string; files?: HandedFile[]; signal?: AbortSignal },
	): Promise<{ user: DirectPeerMessage; reply: DirectPeerMessage; files: HandedFile[] }> {
		const cleanSession = session.trim() || crypto.randomBytes(6).toString("hex");
		const file = this.chatFile(peer, agent, cleanSession);
		fs.mkdirSync(this.chatsDir, { recursive: true, mode: 0o700 });
		if (!fs.existsSync(file)) {
			const meta = { type: "meta", peer, agent, session: cleanSession, title: opts?.title || text.trim().slice(0, 60) || cleanSession, ts: Date.now() };
			fs.writeFileSync(file, `${JSON.stringify(meta)}\n`, { mode: 0o600 });
		}
		const user: DirectPeerMessage = {
			id: crypto.randomBytes(6).toString("hex"),
			role: "user",
			text,
			...(opts?.files?.length ? { files: opts.files.map((f) => f.from) } : {}),
			ts: Date.now(),
		};
		fs.appendFileSync(file, `${JSON.stringify(user)}\n`);
		this.bus.publish("peer/chat-updated", { target: `${agent}@${peer}`, session: cleanSession, status: "running" }, { source: "peers" });

		try {
			const res = await this.delegateToPeer(peer, { agent, task: text, thread: cleanSession, files: opts?.files }, opts?.signal);
			const reply: DirectPeerMessage = {
				id: crypto.randomBytes(6).toString("hex"),
				role: "assistant",
				text: res.answer,
				...(res.files.length ? { files: res.files.map((f) => f.from) } : {}),
				ts: Date.now(),
			};
			fs.appendFileSync(file, `${JSON.stringify(reply)}\n`);
			this.bus.publish("peer/chat-updated", { target: `${agent}@${peer}`, session: cleanSession, status: "done" }, { source: "peers" });
			return { user, reply, files: res.files };
		} catch (err) {
			const reply: DirectPeerMessage = {
				id: crypto.randomBytes(6).toString("hex"),
				role: "error",
				text: errText(err),
				ts: Date.now(),
			};
			fs.appendFileSync(file, `${JSON.stringify(reply)}\n`);
			this.bus.publish("peer/chat-updated", { target: `${agent}@${peer}`, session: cleanSession, status: "error" }, { source: "peers" });
			throw err;
		}
	}
}
