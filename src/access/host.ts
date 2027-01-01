// The access host: what joins the meeting service, the peer connection and the access server.
// It waits at the meeting service under the host key's fingerprint, proves it owns that key,
// answers each browser's offer with a peer connection, and hands the data channels to the access
// server, which is the only thing that speaks to the browser. The meeting service only passes the
// few messages that set up the connection; what crosses after is `pine-access-v2` over DTLS/SCTP,
// end to end. No Electron here, so that it runs under plain Node in tests and in the daemon.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import WsWebSocket from "ws";
import { verifyPushAction } from "../push-crypto.ts";
import { createNativeAccessServer, httpDaemonBackend, MAX_CONNECTIONS, type NativeAccessServer, type NativeBackend, type SessionEvent } from "./native.ts";
import type { NativePairingHandler } from "./pairing.ts";
import { answer, type IceServer, type Peer, type PeerPath, type Signal } from "./peer.ts";
import { ACCESS_FILE } from "./prefs.ts";
import { acceptRelayTunnel, type RelayTunnel } from "./relay-tunnel.ts";
import { AccessStore, type Vault } from "./store.ts";

export { ACCESS_FILE };

/** The text the computer signs before the challenge and the service's address (the meeting's `PROOF_PREFIX`). */
const PROOF_PREFIX = "pine-meet-v1";

/** The meeting's close code for "a newer proven socket for this computer took this one's place". */
const REPLACED = 4409;

/**
 * Where the host stands with the meeting service. `waiting`: proven and findable. `unreachable`:
 * the service cannot be reached, or refused, and the host tries again by itself. `replaced`:
 * another copy of this computer's key waits there now, and this one stopped trying, so that two apps
 * do not take each other's place for ever.
 */
export type HostStatus = "connecting" | "waiting" | "unreachable" | "replaced";

/** How a kept text is encrypted in its file (Electron's safe storage in the app). */
export interface Cipher {
	seal(text: string): Buffer;
	open(bytes: Buffer): string;
}

/** Atomically writes a private file (`0600`) inside a `0700` parent folder. */
export function writeAtomic(file: string, data: string | Buffer): void {
	mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const temp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
	try {
		writeFileSync(temp, data, { mode: 0o600 });
		renameSync(temp, file);
	} catch (e) {
		rmSync(temp, { force: true });
		throw e;
	}
}

/** The file of browser access in a data folder: written whole, readable by this user only. */
export function fileVault(file: string, cipher?: Cipher): Vault {
	return {
		async load() {
			let bytes: Buffer;
			try {
				bytes = readFileSync(file);
			} catch (e) {
				if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
				throw e;
			}
			return cipher ? cipher.open(bytes) : bytes.toString("utf8");
		},
		async save(text) {
			writeAtomic(file, cipher ? cipher.seal(text) : text);
		},
	};
}

/** What a pairing handler is constructed from (`createPairing`). */
export interface PairingContext {
	store: AccessStore;
	/** The service's origin, which a pairing link starts with. */
	service: string;
	/** Ends every live session of an id (`NativeAccessServer.cut`). */
	cut(id: string): number;
}

export interface AccessHostOptions {
	/** The meeting service's address (`http(s)`); its origin is used. */
	service: string;
	/** The folder the host key and the paired devices are kept in. */
	folder?: string;
	/** Encrypts that file. */
	cipher?: Cipher;
	/** Where they are kept instead of a file in `folder`. */
	vault?: Vault;
	/** An already-opened store to share with another host (a secondary test-service host shares the primary's). */
	store?: AccessStore;
	/** This computer's daemon: `pine service`'s one line of JSON. */
	daemon: () => Promise<string>;
	/** Optional custom native access backend (defaults to `httpDaemonBackend(daemon)`). */
	backend?: NativeBackend;
	/** Optional native pairing handler (`createPairing(...).handler`), constructed with this host's store, service origin, and `cut`. */
	pairing?: (host: PairingContext) => NativePairingHandler;
	onStatus?: (status: HostStatus) => void;
	/** Sessions that began or ended (the access server's events); `tag` is `{ path }` of the connection. */
	report?: (event: SessionEvent) => void;
	/** Peer connections at a time, open or opening. */
	maxPeers?: number;
	/** The wait before trying the service again: `firstMs`, doubled each time up to `maxMs`. */
	retry?: { firstMs?: number; maxMs?: number };
	/** How long a browser may take to open its channel. */
	peerTimeoutMs?: number;
}

export interface AccessHost {
	/** The host key's fingerprint, under which the computer waits and which a pairing link names. */
	machineId: string;
	/** The service's origin. */
	service: string;
	store: AccessStore;
	server: NativeAccessServer;
	status(): HostStatus;
	/** The devices connected now, and the kind of path each connection took. */
	connected(): Array<{ id: string; path?: PeerPath }>;
	/** Forgets a device and cuts its live connections. */
	remove(id: string): Promise<boolean>;
	/** How many peer connections there are, being set up or connected. */
	peers(): number;
	/** Closes the meeting socket, every peer connection and every session. The daemon is not the host's to stop. */
	stop(): Promise<void>;
}

/** What a connection carries for the reports and the device list. */
interface Tag {
	path?: PeerPath;
	peer?: Peer;
}

const ICE = (value: unknown): IceServer[] => {
	if (!Array.isArray(value)) return [];
	const url = (u: unknown) => typeof u === "string" && /^stuns?:[^\s]+$/.test(u);
	return value.filter((s) => s && typeof s === "object" && (url(s.urls) || (Array.isArray(s.urls) && s.urls.every(url)))).map((s) => ({ urls: s.urls }));
};

/** Starts browser access: the store is opened (the host key made the first time) and the host goes to wait. */
export async function startAccessHost(options: AccessHostOptions): Promise<AccessHost> {
	const service = new URL(options.service);
	if (service.protocol !== "https:" && service.protocol !== "http:") throw new Error(`The address of the meeting service has to start with https:// (it is ${options.service.slice(0, 80)}).`);
	const origin = service.origin;
	let store: AccessStore;
	if (options.store) {
		store = options.store;
	} else {
		const vault = options.vault ?? (options.folder ? fileVault(path.join(options.folder, options.cipher ? ACCESS_FILE.sealed : ACCESS_FILE.plain), options.cipher) : undefined);
		if (!vault) throw new Error("Browser access needs a folder to keep this computer's key in.");
		store = await AccessStore.open(vault);
	}
	const machineId = store.machineId();
	const publicBlob = store.publicKey();
	const maxPeers = options.maxPeers ?? MAX_CONNECTIONS;
	const firstMs = options.retry?.firstMs ?? 1000;
	const maxMs = options.retry?.maxMs ?? 60_000;

	const reportSession = (event: SessionEvent) => {
		if (event.kind === "connected") void store.seen(event.id, event.at).catch(() => {});
		options.report?.(event);
	};

	const pairingRef: { current?: NativePairingHandler } = {};
	const server: NativeAccessServer = createNativeAccessServer({
		store,
		backend: options.backend ?? httpDaemonBackend(options.daemon),
		pairing: {
			handle(req, onCode, signal) {
				return pairingRef.current ? pairingRef.current.handle(req, onCode, signal) : false;
			},
		},
		maxConnections: maxPeers,
		report: reportSession,
	});
	if (options.pairing) {
		pairingRef.current = options.pairing({ store, service: origin, cut: (id) => server.cut(id) });
	}

	let status: HostStatus = "connecting";
	const say = (next: HostStatus) => {
		if (next === status) return;
		status = next;
		options.onStatus?.(next);
	};

	const lifetime = new AbortController();
	let socket: WebSocket | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let failures = 0;
	/** Peer connections by the meeting's session, while they are being set up. */
	const meeting = new Map<string, Peer>();
	/** Every WebRTC peer connection there is, set up or connected. */
	const peers = new Set<Peer>();
	/** Every E2E-encrypted WebSocket relay tunnel currently active. */
	const relays = new Set<RelayTunnel>();
	/** Relay sockets currently attaching before `acceptRelayTunnel` completes. */
	const attachingRelays = new Set<WsWebSocket>();
	/** The peers that were handed the browser's offer. */
	const offered = new WeakSet<Peer>();

	const again = () => {
		if (lifetime.signal.aborted) return;
		const wait = Math.min(maxMs, firstMs * 2 ** failures);
		failures++;
		timer = setTimeout(connect, wait);
	};

	async function connect() {
		timer = undefined;
		if (lifetime.signal.aborted) return;
		let ice: IceServer[];
		let ws: WebSocket;
		try {
			const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10_000)]);
			const answer = await fetch(new URL("/meet/config", origin), { signal });
			if (!answer.ok) {
				void answer.body?.cancel().catch(() => {});
				throw new Error(`the meeting service answered ${answer.status}`);
			}
			ice = ICE(((await answer.json()) as { ice?: unknown })?.ice);
			if (lifetime.signal.aborted) return;
			const url = new URL(`/meet/host?id=${machineId}`, origin);
			url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
			ws = new WebSocket(url);
		} catch {
			if (lifetime.signal.aborted) return;
			say("unreachable");
			return again();
		}
		socket = ws;
		ws.addEventListener("message", (e) => {
			if (socket === ws && typeof e.data === "string") onMessage(ws, ice, e.data);
		});
		ws.addEventListener("error", () => {});
		ws.addEventListener("close", (e) => {
			if (socket !== ws) return;
			socket = undefined;
			// The sessions of the meeting are gone with it; connected peers live on without it.
			for (const [s, peer] of meeting) {
				meeting.delete(s);
				peer.close();
			}
			if (lifetime.signal.aborted) return;
			if (e.code === REPLACED) return say("replaced");
			say("unreachable");
			again();
		});
	}

	/** Calls the local daemon's authenticated control API (for push host metadata, inline actions, and device unpairing). */
	async function callLocalDaemon(pathname: string, body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
		const raw = await options.daemon();
		const info = JSON.parse(raw) as { base?: string; token?: string };
		if (!info.base || !info.token) throw new Error("daemon endpoint unavailable");
		const res = await fetch(`${info.base.replace(/\/$/, "")}${pathname}`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${info.token}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(body),
			signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(6_000)]),
		});
		const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
		return { status: res.status, body: data };
	}

	/** Handles a `push_action` frame forwarded over the meeting socket from a paired phone. */
	async function handlePushAction(ws: WebSocket, message: { r?: unknown; d?: unknown; s?: unknown; g?: unknown }) {
		const send = (value: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(value));
		const r = typeof message.r === "string" ? message.r : "";
		if (!r) return;
		const deviceId = typeof message.d === "string" ? message.d : "";
		const sealed = typeof message.s === "string" ? message.s : "";
		const sig = typeof message.g === "string" ? message.g : "";
		if (!deviceId || !sealed || !sig) {
			return send({ t: "push_action_ack", r, status: 400, body: { ok: false, error: "invalid action frame" } });
		}
		// Authenticate against the paired device registry: revoked/unknown devices are rejected immediately.
		const device = store.devices().find((dev) => dev.id === deviceId);
		if (!device) {
			return send({ t: "push_action_ack", r, status: 403, body: { ok: false, error: "device not paired" } });
		}
		if (!verifyPushAction(device.key, machineId, sealed, sig)) {
			return send({ t: "push_action_ack", r, status: 403, body: { ok: false, error: "invalid signature" } });
		}
		try {
			const res = await callLocalDaemon("/ui/push/action", { deviceId, sealed, machineId });
			send({ t: "push_action_ack", r, status: res.status, body: res.body });
		} catch {
			send({ t: "push_action_ack", r, status: 503, body: { ok: false, error: "daemon unreachable" } });
		}
	}

	function onMessage(ws: WebSocket, ice: IceServer[], text: string) {
		let message: any;
		try {
			message = JSON.parse(text);
		} catch {
			return;
		}
		const send = (value: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(value));
		if (message?.t === "challenge" && typeof message.nonce === "string") {
			let sig: Buffer;
			try {
				sig = store.sign(Buffer.from(`${PROOF_PREFIX}\n${message.nonce}\n${origin}`));
			} catch {
				return ws.close();
			}
			return send({ t: "proof", key: publicBlob.toString("base64"), sig: sig.toString("base64"), relay: true });
		}
		if (message?.t === "waiting") {
			failures = 0;
			return say("waiting");
		}
		if (message?.t === "push_action") {
			void handlePushAction(ws, message);
			return;
		}
		const s = message?.s;
		if (typeof s !== "string") return;
		if (message.t === "open") {
			if (peers.size + relays.size + attachingRelays.size >= maxPeers || meeting.has(s)) return send({ t: "close", s });
			let peer: Peer;
			try {
				peer = answer({ ice, send: (d: Signal) => send({ t: "signal", s, d }), timeoutMs: options.peerTimeoutMs });
			} catch {
				// WebRTC is unavailable (missing native binary or refused setup): leave the meeting
				// session open so the client can switch to the E2E-encrypted WebSocket relay fallback.
				return;
			}
			meeting.set(s, peer);
			peers.add(peer);
			peer.closed.then(() => {
				peers.delete(peer);
				if (meeting.get(s) === peer) meeting.delete(s);
			});
			peer.native.then(
				({ control, bulk }) => {
					if (meeting.get(s) === peer) meeting.delete(s);
					if (lifetime.signal.aborted || control.destroyed) return peer.close();
					const tag: Tag = { path: peer.path(), peer };
					if (!server.accept(control, bulk, tag)) peer.close();
				},
				() => {},
			);
			return;
		}
		if (message.t === "relay" && typeof message.r === "string") {
			const pending = meeting.get(s);
			if (pending) {
				meeting.delete(s);
				pending.close();
			}
			if (lifetime.signal.aborted || peers.size + relays.size + attachingRelays.size >= maxPeers) return;
			const relayUrl = new URL(`/meet/relay?id=${machineId}&r=${encodeURIComponent(message.r)}`, origin);
			relayUrl.protocol = relayUrl.protocol === "https:" ? "wss:" : "ws:";
			const rws = new WsWebSocket(relayUrl.toString());
			attachingRelays.add(rws);
			void (async () => {
				try {
					const tunnel = await acceptRelayTunnel(
						rws,
						{
							machineId,
							publicKeyBlob: publicBlob,
							sign: (data) => store.sign(data),
						},
						undefined,
						{ awaitReady: true },
					);
					attachingRelays.delete(rws);
					if (lifetime.signal.aborted) return tunnel.close();
					relays.add(tunnel);
					void tunnel.closed.then(() => relays.delete(tunnel));
					const tag: Tag = { path: "relay" };
					if (!server.accept(tunnel.control, tunnel.bulk, tag)) tunnel.close();
				} catch {
					attachingRelays.delete(rws);
					try {
						rws.close();
					} catch {}
				}
			})();
			return;
		}
		if (message.t === "signal") {
			const peer = meeting.get(s);
			if (peer && message.d && typeof message.d === "object" && "sdp" in message.d) offered.add(peer);
			return peer?.signal(message.d);
		}
		if (message.t === "close") {
			// The browser left the meeting before its channel reached this side. With its offer here,
			// the connection may be up already and the channel on its way (the browser leaves once
			// its own end is open): the peer's own state and its time limit (`peerTimeoutMs`) decide.
			// Without one, nothing will come.
			const peer = meeting.get(s);
			meeting.delete(s);
			if (peer && !offered.has(peer)) peer.close();
		}
	}

	void connect();

	return {
		machineId,
		service: origin,
		store,
		server,
		status: () => status,
		connected: () => server.connected().map(({ id, tag }) => ({ id, path: (tag as Tag | undefined)?.peer?.path() ?? (tag as Tag | undefined)?.path })),
		peers: () => peers.size + relays.size,
		async remove(id) {
			const removed = await store.remove(id);
			server.cut(id);
			return removed;
		},
		async stop() {
			if (lifetime.signal.aborted) return;
			lifetime.abort();
			clearTimeout(timer);
			socket?.close();
			socket = undefined;
			server.close();
			for (const rws of attachingRelays) {
				try {
					rws.close();
				} catch {}
			}
			attachingRelays.clear();
			const allPeers = [...peers];
			const allRelays = [...relays];
			for (const peer of allPeers) peer.close();
			for (const relay of allRelays) relay.close();
			await Promise.all([...allPeers.map((p) => p.closed), ...allRelays.map((r) => r.closed)]);
		},
	};
}
