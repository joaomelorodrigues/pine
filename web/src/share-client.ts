// Read-only P2P conversation share client and isolated web bridge.
// Runs in the top-level document (never inside the sandboxed page iframe), holds the browser's
// non-extractable Ed25519 share keypair and per-conversation grants in IndexedDB, and connects
// over WebRTC (`label: "pine-peer"`) directly to the host daemon's isolated guest channel.
import type {
	AppState,
	GuestShareSnapshot,
	GuestShareState,
	GuestShareStreamEvent,
	GuestShareUpdate,
	Prefs,
} from "../../desktop/src/bridge.ts";
import { applyGuestShareEvent } from "../../desktop/src/guest-share-state.ts";
import { cleanLook, type Look } from "../../desktop/src/theme.ts";
import { backoff, type Store } from "./host.ts";
import { deviceName, type ShareLink } from "./pairing.ts";
import type { BridgeEvent } from "./protocol.ts";
import type { Served } from "./serve.ts";
import { base64, concat, generateKey, PeerClosed, publicKeyBlob, type OpenStream, type Transport } from "./ssh.ts";

const PROTOCOL_VERSION = 1;
const MAX_FRAME_BYTES = 48 * 1024 * 1024;
const SHARE_KEY_NAME = "share:key";
const SHARE_PREFS_NAME = "share:prefs";
const grantStoreKey = (shareId: string) => `share:grant:${shareId}`;
const SHARE_MEDIA_PREFIX = "/share/media/";
const MEDIA_REF_RE = /^(?:task:\d+:\d+|tool:[A-Za-z0-9_-]{1,120}|share:[A-Za-z0-9_-]{8,64}\.[a-z0-9]{2,5}|ws:[A-Za-z0-9_-]{8,32}\.[a-z0-9]{2,5})$/;

type StoredGrant = {
	shareId: string;
	peerId: string;
	hostPublicKey: string;
	hostName?: string;
	title?: string;
};

type SharePrefs = {
	look?: Look;
	storage?: Record<string, string>;
};

export type GuestShareBridgeDeps = {
	store: Store;
	peer(peerId: string): OpenStream;
	shareLink?: ShareLink;
	shareProblem?: string;
	sharedId?: string;
	/** Ask whether to open a fresh `#share=` link in the Pine app or continue in this browser before dialing. */
	chooseShare?(link: ShareLink): Promise<void>;
	onShareId?: (shareId: string) => void;
	userAgent?: string;
	serviceHost?: string;
	version: string;
	open?(url: string): void;
	save?(name: string, text: string): void;
	saveBytes?(name: string, bytes: Uint8Array<ArrayBuffer>, type: string): void;
	hidden?: () => boolean;
	wait?(ms: number): Promise<void>;
};

class ShareAuthError extends Error {
	kind: "invalid" | "revoked";
	constructor(kind: "invalid" | "revoked", message: string) {
		super(message);
		this.name = "ShareAuthError";
		this.kind = kind;
	}
}

function toBase64Url(bytes: Uint8Array): string {
	return base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64(input: string): Uint8Array<ArrayBuffer> {
	const bin = atob(input);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

function fromBase64Url(input: string): Uint8Array<ArrayBuffer> {
	const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
	return fromBase64(padded);
}

function randomNonceHex(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function peerIdFromRawPublicKey(publicKeyB64Url: string): Promise<string> {
	const raw = fromBase64Url(publicKeyB64Url);
	if (raw.length !== 32) throw new Error("Invalid Ed25519 public key length.");
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", publicKeyBlob(raw)));
	return toBase64Url(digest);
}

function authTranscript(signerPeerId: string, verifierPeerId: string, signerNonce: string, verifierNonce: string): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(`pine-peer-v${PROTOCOL_VERSION}\n${signerPeerId}\n${verifierPeerId}\n${signerNonce}\n${verifierNonce}`);
}

function encodeFrame(msg: unknown): Uint8Array<ArrayBuffer> {
	const body = new TextEncoder().encode(JSON.stringify(msg));
	if (body.length > MAX_FRAME_BYTES) throw new Error("Message exceeds frame size limit.");
	const out = new Uint8Array(4 + body.length);
	new DataView(out.buffer).setUint32(0, body.length);
	out.set(body, 4);
	return out;
}

class TransportFrameReader {
	private buf: Uint8Array<ArrayBuffer> = new Uint8Array(0);
	private queue: unknown[] = [];
	private waiters: Array<{ resolve: (v: unknown) => void; reject: (e: Error) => void }> = [];
	private ended = false;
	private failure?: Error;

	constructor(transport: Transport) {
		transport.onData((chunk) => {
			if (this.ended || this.failure) return;
			this.buf = this.buf.length ? concat(this.buf, chunk) : new Uint8Array(chunk);
			this.drain();
		});
		void transport.ended.then((err) => {
			if (err) this.fail(err);
			else this.finish();
		});
	}

	private drain(): void {
		while (this.buf.length >= 4) {
			const len = new DataView(this.buf.buffer, this.buf.byteOffset, 4).getUint32(0);
			if (len === 0 || len > MAX_FRAME_BYTES) {
				this.fail(new Error(`Invalid frame length: ${len}`));
				return;
			}
			if (this.buf.length < 4 + len) return;
			const raw = this.buf.subarray(4, 4 + len);
			this.buf = new Uint8Array(this.buf.subarray(4 + len));
			let parsed: unknown;
			try {
				parsed = JSON.parse(new TextDecoder().decode(raw));
			} catch {
				this.fail(new Error("Malformed JSON frame."));
				return;
			}
			const waiter = this.waiters.shift();
			if (waiter) waiter.resolve(parsed);
			else this.queue.push(parsed);
		}
	}

	private fail(err: Error): void {
		if (this.failure || this.ended) return;
		this.failure = err;
		while (this.waiters.length) this.waiters.shift()!.reject(err);
	}

	private finish(): void {
		if (this.ended || this.failure) return;
		this.ended = true;
		const err = new Error("Connection closed.");
		while (this.waiters.length) this.waiters.shift()!.reject(err);
	}

	next(): Promise<unknown> {
		if (this.queue.length) return Promise.resolve(this.queue.shift()!);
		if (this.failure) return Promise.reject(this.failure);
		if (this.ended) return Promise.reject(new Error("Connection closed."));
		return new Promise((resolve, reject) => {
			this.waiters.push({ resolve, reject });
		});
	}
}

class GuestRpcChannel {
	private transport: Transport;
	private reader: TransportFrameReader;
	private onNotify: (method: string, params: unknown) => void;
	private nextId = 1;
	private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
	private closed = false;
	private closeListeners: Array<() => void> = [];

	constructor(
		transport: Transport,
		reader: TransportFrameReader,
		onNotify: (method: string, params: unknown) => void,
	) {
		this.transport = transport;
		this.reader = reader;
		this.onNotify = onNotify;
		void this.loop();
	}

	get isClosed(): boolean {
		return this.closed;
	}

	onClose(fn: () => void): void {
		if (this.closed) fn();
		else this.closeListeners.push(fn);
	}

	call<T = unknown>(method: string, params?: unknown): Promise<T> {
		if (this.closed) return Promise.reject(new Error("The shared connection is closed."));
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
			void this.transport.write(encodeFrame({ type: "req", id, method, params })).catch((err) => {
				if (!this.pending.delete(id)) return;
				reject(err instanceof Error ? err : new Error(String(err)));
			});
		});
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.transport.close();
		const err = new Error("The shared connection closed.");
		for (const p of this.pending.values()) p.reject(err);
		this.pending.clear();
		for (const fn of this.closeListeners.splice(0)) fn();
	}

	private async loop(): Promise<void> {
		try {
			while (!this.closed) {
				const raw = (await this.reader.next()) as Record<string, unknown>;
				if (!raw || typeof raw !== "object") continue;
				if (raw.type === "res" && typeof raw.id === "number") {
					const p = this.pending.get(raw.id);
					if (!p) continue;
					this.pending.delete(raw.id);
					if (raw.ok) {
						p.resolve(raw.result);
					} else {
						const msg = typeof raw.error === "string" ? raw.error : "Request failed.";
						if (msg === "share_revoked") p.reject(new ShareAuthError("revoked", "Access to this conversation has been revoked."));
						else p.reject(new Error(msg));
					}
				} else if (raw.type === "notify" && typeof raw.method === "string") {
					this.onNotify(raw.method, raw.params);
				}
			}
		} catch {
			// Stream closed or errored; teardown notifies listeners.
		} finally {
			this.close();
		}
	}
}

async function ensureGuestKey(store: Store): Promise<{ keyPair: CryptoKeyPair; publicKey: string; peerId: string }> {
	let saved = (await store.get(SHARE_KEY_NAME)) as CryptoKeyPair | undefined;
	if (!saved?.privateKey || !saved?.publicKey) {
		saved = await generateKey();
		await store.set(SHARE_KEY_NAME, saved);
	}
	const rawPub = new Uint8Array(await crypto.subtle.exportKey("raw", saved.publicKey));
	const publicKey = toBase64Url(rawPub);
	const peerId = toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", publicKeyBlob(rawPub))));
	return { keyPair: saved, publicKey, peerId };
}

function rejectAuthMessage(code: unknown, error: unknown): ShareAuthError {
	if (error === "share_revoked" || code === "forbidden") {
		return new ShareAuthError("revoked", "Access to this conversation has been revoked.");
	}
	if (error === "share_limit") {
		return new ShareAuthError("invalid", "This conversation has reached its viewer limit.");
	}
	return new ShareAuthError(
		"invalid",
		"This share link is invalid, expired, or has been revoked. Ask the owner for a new link.",
	);
}

async function authenticateShareTransport(
	transport: Transport,
	identity: { keyPair: CryptoKeyPair; publicKey: string; peerId: string },
	opts: {
		expectedPeerId: string;
		expectedHostPublicKey?: string;
		shareSecret?: string;
		shareGrantId?: string;
		device: string;
	},
): Promise<{ hostPeerId: string; hostPublicKey: string; reader: TransportFrameReader }> {
	const reader = new TransportFrameReader(transport);
	const localNonce = randomNonceHex();
	await transport.write(
		encodeFrame({
			type: "hello",
			v: PROTOCOL_VERSION,
			peerId: identity.peerId,
			publicKey: identity.publicKey,
			nonce: localNonce,
			purpose: "share",
			...(opts.shareSecret ? { shareSecret: opts.shareSecret } : {}),
			...(opts.shareGrantId ? { shareGrantId: opts.shareGrantId } : {}),
			device: opts.device,
		}),
	);

	const hello = (await reader.next()) as Record<string, unknown>;
	if (hello?.type === "reject") {
		transport.close();
		throw rejectAuthMessage(hello.code, hello.error);
	}
	if (
		!hello ||
		hello.type !== "hello" ||
		hello.v !== PROTOCOL_VERSION ||
		typeof hello.peerId !== "string" ||
		typeof hello.publicKey !== "string" ||
		typeof hello.nonce !== "string" ||
		hello.nonce.length < 32
	) {
		transport.close();
		throw new Error("Invalid peer hello frame.");
	}

	const derivedHostId = await peerIdFromRawPublicKey(hello.publicKey);
	if (derivedHostId !== hello.peerId || hello.peerId !== opts.expectedPeerId) {
		try {
			await transport.write(encodeFrame({ type: "reject", code: "forbidden", error: "host key mismatch" }));
		} catch {}
		transport.close();
		throw new ShareAuthError("revoked", "Host identity does not match this share link.");
	}
	if (opts.expectedHostPublicKey && hello.publicKey !== opts.expectedHostPublicKey) {
		try {
			await transport.write(encodeFrame({ type: "reject", code: "forbidden", error: "host key mismatch" }));
		} catch {}
		transport.close();
		throw new ShareAuthError("revoked", "Host key changed; ask the owner for a new share link.");
	}

	const sigBytes = new Uint8Array(
		await crypto.subtle.sign(
			"Ed25519",
			identity.keyPair.privateKey,
			authTranscript(identity.peerId, hello.peerId, localNonce, hello.nonce),
		),
	);
	await transport.write(encodeFrame({ type: "auth", sig: toBase64Url(sigBytes) }));

	const auth = (await reader.next()) as Record<string, unknown>;
	if (auth?.type === "reject") {
		transport.close();
		throw rejectAuthMessage(auth.code, auth.error);
	}
	if (!auth || auth.type !== "auth" || typeof auth.sig !== "string") {
		transport.close();
		throw new Error("Expected peer auth frame.");
	}

	const hostKey = await crypto.subtle.importKey("raw", fromBase64Url(hello.publicKey), "Ed25519", false, ["verify"]);
	const verified = await crypto.subtle.verify(
		"Ed25519",
		hostKey,
		fromBase64Url(auth.sig),
		authTranscript(hello.peerId, identity.peerId, hello.nonce, localNonce),
	);
	if (!verified) {
		transport.close();
		throw new ShareAuthError("revoked", "Host signature verification failed.");
	}

	return { hostPeerId: hello.peerId, hostPublicKey: hello.publicKey, reader };
}

export { applyGuestShareEvent };

function webAddress(url: string): string {
	let u: URL | undefined;
	try {
		u = new URL(url);
	} catch {}
	if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) {
		throw new Error("Only web links (http or https) can be opened here.");
	}
	return u.href;
}

/**
 * Isolated guest bridge for read-only shared conversations (`#share=<peerId>.<secret>` or `?shared=<id>`).
 * Exposes ONLY guest read-only state/media/retry/open/prefs to the sandboxed iframe; every owner/SSH method fails.
 */
export function guestShareBridge(deps: GuestShareBridgeDeps): Served & { wake(): void; stop(): void } {
	const listeners = new Map<BridgeEvent, Set<(value: unknown) => void>>();
	const emit = (event: BridgeEvent, value: unknown) => {
		listeners.get(event)?.forEach((fn) => fn(value));
	};

	const device = deviceName(deps.userAgent ?? "");
	const sleep = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

	let state: GuestShareState = deps.shareProblem
		? { status: "invalid", message: deps.shareProblem }
		: { status: "connecting", phase: "opening" };
	let snapshot: GuestShareSnapshot | undefined;
	let activeGrant: StoredGrant | undefined;
	let pendingInvite: ShareLink | undefined = deps.shareLink;
	let channel: GuestRpcChannel | undefined;
	let prefsLoaded: SharePrefs | undefined;
	let stopped = false;
	let started = false;
	let wakeResolve: (() => void) | undefined;

	const emitState = (next: GuestShareState) => {
		state = next;
		emit("guestShare", { kind: "state", state } satisfies GuestShareUpdate);
	};

	const loadPrefs = async (): Promise<SharePrefs> => {
		if (prefsLoaded) return prefsLoaded;
		const raw = (await deps.store.get(SHARE_PREFS_NAME)) as SharePrefs | undefined;
		prefsLoaded = raw && typeof raw === "object" ? { look: cleanLook(raw.look), storage: raw.storage && typeof raw.storage === "object" ? { ...raw.storage } : {} } : { storage: {} };
		return prefsLoaded;
	};

	const appPrefs = (p: SharePrefs): Prefs => ({
		keepRunning: false,
		hosts: [],
		notify: false,
		updates: false,
		...(p.look ? { look: p.look } : {}),
		storage: { "pine.guestName": device, ...(p.storage ?? {}) },
	});

	const dropGrant = async (shareId: string | undefined) => {
		if (!shareId) return;
		await deps.store.set(grantStoreKey(shareId), undefined).catch(() => {});
	};

	const wakeLoop = () => {
		const r = wakeResolve;
		wakeResolve = undefined;
		r?.();
	};

	const waitOrWake = (ms: number) =>
		new Promise<void>((resolve) => {
			let settled = false;
			const done = () => {
				if (settled) return;
				settled = true;
				if (wakeResolve === done) wakeResolve = undefined;
				resolve();
			};
			wakeResolve = done;
			void sleep(ms).then(done);
		});

	const waitUntilVisible = async () => {
		while (!stopped && deps.hidden?.()) {
			await waitOrWake(60_000);
		}
	};

	const run = async () => {
		if (state.status === "invalid" || state.status === "revoked") return;
		if (pendingInvite && deps.chooseShare) {
			await deps.chooseShare(pendingInvite);
			if (stopped) return;
		}
		const identity = await ensureGuestKey(deps.store);

		if (!pendingInvite && deps.sharedId) {
			const stored = (await deps.store.get(grantStoreKey(deps.sharedId))) as StoredGrant | undefined;
			if (!stored?.peerId || !stored?.hostPublicKey) {
				emitState({
					status: "invalid",
					message: "This shared conversation is no longer paired in this browser. Ask the owner for a new link.",
				});
				return;
			}
			activeGrant = stored;
			emitState({ status: "connecting", phase: "opening", hostName: stored.hostName });
		}

		let attempt = 0;
		while (!stopped) {
			await waitUntilVisible();
			if (stopped) return;

			const peerId = activeGrant?.peerId ?? pendingInvite?.peerId;
			if (!peerId) {
				emitState({
					status: "invalid",
					message: "This share link is invalid, expired, or has been revoked. Ask the owner for a new link.",
				});
				return;
			}

			emitState({
				status: "connecting",
				phase: snapshot ? "reconnecting" : "opening",
				hostName: snapshot?.hostName ?? activeGrant?.hostName,
				...(snapshot ? { snapshot } : {}),
			});

			let transport: Transport | undefined;
			try {
				const open = deps.peer(peerId);
				transport = await open();
				const savedPrefs = await loadPrefs();
				const savedName = savedPrefs.storage?.["pine.guestName"]?.trim().slice(0, 60);
				const auth = await authenticateShareTransport(transport, identity, {
					expectedPeerId: peerId,
					expectedHostPublicKey: activeGrant?.hostPublicKey,
					shareSecret: activeGrant ? undefined : pendingInvite?.secret,
					shareGrantId: activeGrant?.shareId,
					device: savedName || device,
				});

				let revokedMidSession = false;
				const rpc = new GuestRpcChannel(transport, auth.reader, (method, params) => {
					if (method === "share.revoked") {
						revokedMidSession = true;
						const gid = activeGrant?.shareId ?? snapshot?.shareId;
						activeGrant = undefined;
						pendingInvite = undefined;
						void dropGrant(gid);
						emitState({ status: "revoked", message: "Access to this conversation has been revoked." });
						rpc.close();
						return;
					}
					if (method === "share.presence" && params && typeof params === "object") {
						emit("guestShare", { kind: "presence", presence: params as any } satisfies GuestShareUpdate);
						return;
					}
					if (method === "share.canvas" && params && typeof params === "object") {
						const canvasEv = params as any;
						if (snapshot && (canvasEv.kind === "list" || canvasEv.kind === "delete") && canvasEv.state) {
							snapshot = { ...snapshot, canvas: canvasEv.state };
						} else if (snapshot && canvasEv.kind === "doc" && canvasEv.sessionState) {
							snapshot = { ...snapshot, canvas: canvasEv.sessionState };
						}
						emit("guestShare", { kind: "canvas", canvas: canvasEv } satisfies GuestShareUpdate);
						return;
					}
					if (method === "share.design" && params && typeof params === "object") {
						const d = params as { snapshot?: any };
						if (snapshot) snapshot = { ...snapshot, hasDesign: Boolean(d.snapshot) };
						emit("guestShare", { kind: "design", snapshot: d.snapshot ?? null } satisfies GuestShareUpdate);
						return;
					}
					if (method === "share.board" && params && typeof params === "object") {
						const b = params as { what: string; boardId: number; boardName: string; boardScope?: "local" | "agent"; itemId?: number; boards?: GuestShareSnapshot["boards"] };
						if (snapshot && Array.isArray(b.boards)) {
							snapshot = { ...snapshot, boards: b.boards };
						}
						emit("guestShare", { kind: "board", board: b } satisfies GuestShareUpdate);
						return;
					}
					if (method === "share.event" && snapshot && params && typeof params === "object") {
						const ev = params as GuestShareStreamEvent;
						snapshot = applyGuestShareEvent(snapshot, ev);
						emit("guestShare", { kind: "event", event: ev } satisfies GuestShareUpdate);
						return;
					}
					if (method === "share.meta" && snapshot && params && typeof params === "object") {
						const p = params as { title?: unknown; agent?: unknown; session?: unknown; role?: unknown; target?: unknown; agents?: unknown; boards?: unknown };
						const title = typeof p.title === "string" ? p.title : undefined;
						const agent = typeof p.agent === "string" ? p.agent : undefined;
						const session = typeof p.session === "string" ? p.session : undefined;
						const role =
							p.role === "viewer" || p.role === "interact" || p.role === "chat" || p.role === "collaborator"
								? p.role
								: undefined;
						const agents = Array.isArray(p.agents) ? (p.agents as GuestShareSnapshot["agents"]) : undefined;
						const boards = Array.isArray(p.boards)
							? (p.boards as GuestShareSnapshot["boards"])
							: p.boards === null
								? null
								: undefined;
						snapshot = {
							...snapshot,
							...(title !== undefined ? { title } : {}),
							...(agent !== undefined ? { agent: { id: agent } } : {}),
							...(session !== undefined ? { session } : {}),
							...(role !== undefined ? { role } : {}),
							...(agents !== undefined ? { agents } : {}),
							...(boards !== undefined ? { boards: boards ?? undefined } : {}),
						};
						if (activeGrant && title) {
							activeGrant = { ...activeGrant, title };
							void deps.store.set(grantStoreKey(activeGrant.shareId), activeGrant).catch(() => {});
						}
						emit("guestShare", { kind: "meta", title, agent, session, role, agents, boards } satisfies GuestShareUpdate);
					}
				});

				channel = rpc;
				const snap = await rpc.call<GuestShareSnapshot>("share.snapshot");
				snapshot = snap;
				attempt = 0;

				// Persist paired grant and switch URL from consumed #share= to ?shared=<shareId>
				const grant: StoredGrant = {
					shareId: snap.shareId,
					peerId,
					hostPublicKey: auth.hostPublicKey,
					hostName: snap.hostName,
					title: snap.title,
				};
				activeGrant = grant;
				const wasInvite = Boolean(pendingInvite);
				pendingInvite = undefined;
				await deps.store.set(grantStoreKey(grant.shareId), grant);
				if (wasInvite) deps.onShareId?.(grant.shareId);

				emitState({ status: "live", snapshot: snap });

				await new Promise<void>((resolve) => rpc.onClose(resolve));
				if (channel === rpc) channel = undefined;
				if (revokedMidSession || stopped) return;

				emitState({
					status: "offline",
					hostName: snapshot.hostName,
					snapshot,
					detail: "The host went offline. Reconnecting automatically.",
				});
			} catch (err) {
				transport?.close();
				if (channel) {
					channel.close();
					channel = undefined;
				}
				if (stopped) return;
				if (err instanceof ShareAuthError) {
					if (err.kind === "revoked") {
						await dropGrant(activeGrant?.shareId ?? deps.sharedId);
						activeGrant = undefined;
						pendingInvite = undefined;
						emitState({ status: "revoked", message: err.message });
					} else {
						pendingInvite = undefined;
						emitState({ status: "invalid", message: err.message });
					}
					return;
				}
				const detail =
					err instanceof PeerClosed && err.reason === "absent"
						? "The host is currently offline. Waiting to reconnect."
						: err instanceof PeerClosed && err.reason === "limits"
							? "Connection service is temporarily busy. Retrying shortly."
							: err instanceof Error
								? err.message
								: "Could not reach the host.";
				emitState({
					status: "offline",
					hostName: snapshot?.hostName ?? activeGrant?.hostName,
					...(snapshot ? { snapshot } : {}),
					detail,
				});
			}

			const delay = backoff(attempt++);
			await waitOrWake(delay);
		}
	};

	const deny = () => Promise.reject(new Error("Not available in read-only shared view."));

	return {
		on(event, fn) {
			let set = listeners.get(event);
			if (!set) listeners.set(event, (set = new Set()));
			set.add(fn);
		},
		wake() {
			wakeLoop();
		},
		stop() {
			stopped = true;
			wakeLoop();
			channel?.close();
			channel = undefined;
		},
		async state(): Promise<AppState> {
			const prefs = await loadPrefs();
			return {
				guestShare: state,
				state: { status: "starting" },
				prefs: appPrefs(prefs),
				platform: "web",
				focused: true,
				updates: false,
				versions: { app: deps.version, electron: "" },
				local: false,
				serviceHost: deps.serviceHost,
			};
		},
		ready() {
			emit("guestShare", { kind: "state", state } satisfies GuestShareUpdate);
			if (started) return;
			started = true;
			void run();
		},
		retry() {
			if (state.status === "offline" || state.status === "connecting") {
				wakeLoop();
			}
		},
		async prefs(change: Record<string, unknown>): Promise<Prefs> {
			const prefs = await loadPrefs();
			if ("look" in change) prefs.look = cleanLook(change.look);
			if (change.storage && typeof change.storage === "object" && !Array.isArray(change.storage)) {
				const clean: Record<string, string> = {};
				for (const [k, v] of Object.entries(change.storage as Record<string, unknown>)) {
					if (typeof v === "string") clean[k] = v;
				}
				prefs.storage = clean;
			}
			await deps.store.set(SHARE_PREFS_NAME, prefs);
			return appPrefs(prefs);
		},
		async media(target: string): Promise<{ type: string; bytes: Uint8Array<ArrayBuffer> }> {
			if (!target.startsWith(SHARE_MEDIA_PREFIX)) {
				throw new Error("Media path not allowed in shared view.");
			}
			const raw = target.slice(SHARE_MEDIA_PREFIX.length);
			const qIdx = raw.indexOf("?");
			const refPart = qIdx >= 0 ? raw.slice(0, qIdx) : raw;
			const queryPart = qIdx >= 0 ? raw.slice(qIdx + 1) : "";
			let ref: string;
			try {
				ref = decodeURIComponent(refPart);
			} catch {
				throw new Error("Invalid media reference.");
			}
			if (!MEDIA_REF_RE.test(ref)) {
				throw new Error("Invalid media reference.");
			}
			const wRaw = queryPart ? new URLSearchParams(queryPart).get("w") : null;
			const wNum = wRaw && /^(320|640|960|1280|1920)$/.test(wRaw) ? Number(wRaw) : undefined;
			if (!channel || channel.isClosed) {
				throw new Error("Shared conversation is offline.");
			}
			const res = await channel.call<{ mime: string; dataBase64: string }>("share.media", {
				ref,
				...(wNum ? { w: wNum } : {}),
			});
			if (!res || typeof res.mime !== "string" || typeof res.dataBase64 !== "string") {
				throw new Error("Invalid media response.");
			}
			return { type: res.mime, bytes: fromBase64(res.dataBase64) };
		},
		open(url: string) {
			deps.open?.(webAddress(url));
		},
		saveText(name: string, text: string) {
			deps.save?.(name, text);
		},
		async guestShareUpload(dataBase64: string): Promise<{ ok: boolean; file: string; ref: string; urlToken: string; mime: string }> {
			if (!channel || channel.isClosed || state.status !== "live" || !snapshot) {
				throw new Error("Shared conversation is offline.");
			}
			if (snapshot.role !== "chat" && snapshot.role !== "collaborator") {
				throw new Error("This shared conversation is read-only.");
			}
			if (!dataBase64) throw new Error("Media payload is required.");
			return channel.call("share.upload_media", { dataBase64 });
		},
		async guestSharePost(text: string, name?: string, media?: string[]): Promise<{ ok: boolean; taskId: number; ts: number }> {
			if (!channel || channel.isClosed || state.status !== "live" || !snapshot) {
				throw new Error("Shared conversation is offline.");
			}
			if (snapshot.role !== "chat" && snapshot.role !== "collaborator") {
				throw new Error("This shared conversation is read-only.");
			}
			const trimmed = text.trim();
			const cleanMedia = Array.isArray(media) ? media.filter((m) => typeof m === "string" && m.startsWith("share:")).slice(0, 4) : [];
			if (!trimmed && !cleanMedia.length) throw new Error("Message cannot be empty.");
			const cleanName = typeof name === "string" && name.trim() ? name.trim().slice(0, 60) : undefined;
			return channel.call<{ ok: boolean; taskId: number; ts: number }>("share.post", {
				text: trimmed,
				...(cleanName ? { name: cleanName } : {}),
				...(cleanMedia.length ? { media: cleanMedia } : {}),
			});
		},
		async guestShareAsk(
			agent: string,
			text: string,
			name?: string,
			grantId?: string,
		): Promise<{ ok: boolean; answer: string; taskId: number; agent: string; hostName: string }> {
			if (!channel || channel.isClosed || state.status !== "live" || !snapshot) {
				throw new Error("Shared conversation is offline.");
			}
			if (snapshot.role !== "chat" && snapshot.role !== "collaborator") {
				throw new Error("This shared conversation is read-only.");
			}
			const cleanAgent = agent.trim();
			const trimmed = text.trim();
			if (!cleanAgent || !trimmed) throw new Error("Agent and message are required.");
			const cleanName = typeof name === "string" && name.trim() ? name.trim().slice(0, 60) : undefined;
			const cleanGrant = typeof grantId === "string" && grantId.trim() ? grantId.trim() : undefined;
			return channel.call("share.ask", {
				agent: cleanAgent,
				text: trimmed,
				...(cleanName ? { name: cleanName } : {}),
				...(cleanGrant ? { grantId: cleanGrant } : {}),
			});
		},
		async guestShareTyping(active: boolean, name?: string): Promise<void> {
			if (!channel || channel.isClosed || state.status !== "live" || (snapshot?.role !== "chat" && snapshot?.role !== "collaborator")) return;
			const cleanName = typeof name === "string" && name.trim() ? name.trim().slice(0, 60) : undefined;
			await channel.call("share.typing", { active: Boolean(active), ...(cleanName ? { name: cleanName } : {}) }).catch(() => {});
		},
		async guestShareSeen(taskId: number, name?: string): Promise<void> {
			if (!channel || channel.isClosed || state.status !== "live" || (snapshot?.role !== "chat" && snapshot?.role !== "collaborator")) return;
			const cleanName = typeof name === "string" && name.trim() ? name.trim().slice(0, 60) : undefined;
			await channel.call("share.seen", { taskId: Math.floor(taskId), ...(cleanName ? { name: cleanName } : {}) }).catch(() => {});
		},
		async guestShareCanvasList(): Promise<{ state: any; cursors: any[] }> {
			if (!channel || channel.isClosed || state.status !== "live") throw new Error("Shared surface is offline.");
			return channel.call("share.canvas_list", {});
		},
		async guestShareCanvasGet(id: string): Promise<{ doc: any; cursors: any[] }> {
			if (!channel || channel.isClosed || state.status !== "live") throw new Error("Shared surface is offline.");
			return channel.call("share.canvas_get", { id });
		},
		async guestShareCanvasAsset(id: string, file: string): Promise<{ path: string; mime: string; hash: string; data: string }> {
			if (!channel || channel.isClosed || state.status !== "live") throw new Error("Shared surface is offline.");
			const res = await channel.call<{ path: string; mime: string; hash: string; dataBase64: string }>("share.canvas_asset", { id, file });
			return { path: res.path, mime: res.mime, hash: res.hash, data: res.dataBase64 };
		},
		async guestShareCanvasPatch(id: string, ops: unknown[], name?: string): Promise<{ id: string; rev: number; state: Record<string, unknown> }> {
			if (!channel || channel.isClosed || state.status !== "live") throw new Error("Shared surface is offline.");
			if (snapshot?.role !== "interact" && snapshot?.role !== "chat" && snapshot?.role !== "collaborator") {
				throw new Error("This shared canvas is read-only.");
			}
			const cleanName = typeof name === "string" && name.trim() ? name.trim().slice(0, 60) : undefined;
			return channel.call("share.canvas_patch", { id, ops, ...(cleanName ? { name: cleanName } : {}) });
		},
		async guestShareCanvasWrite(payload: Record<string, unknown>): Promise<{ doc: any }> {
			if (!channel || channel.isClosed || state.status !== "live" || (snapshot?.role !== "chat" && snapshot?.role !== "collaborator")) {
				throw new Error("This shared conversation is read-only.");
			}
			return channel.call("share.canvas_write", payload);
		},
		async guestShareCanvasSend(payload: Record<string, unknown>): Promise<{ ok: boolean; taskId: number; ts: number }> {
			if (!channel || channel.isClosed || state.status !== "live" || (snapshot?.role !== "chat" && snapshot?.role !== "collaborator")) {
				throw new Error("This shared conversation is read-only.");
			}
			return channel.call("share.canvas_send", payload);
		},
		async guestShareCanvasErrors(id: string, version: number, errors: unknown[], name?: string): Promise<void> {
			if (!channel || channel.isClosed || state.status !== "live") return;
			if (snapshot?.role !== "interact" && snapshot?.role !== "chat" && snapshot?.role !== "collaborator") return;
			const cleanName = typeof name === "string" && name.trim() ? name.trim().slice(0, 60) : undefined;
			await channel.call("share.canvas_errors", { id, version, errors, ...(cleanName ? { name: cleanName } : {}) }).catch(() => {});
		},
		async guestShareDesignGet(): Promise<{ snapshot: any; cursors: any[] }> {
			if (!channel || channel.isClosed || state.status !== "live") throw new Error("Shared surface is offline.");
			return channel.call("share.design_get", {});
		},
		async guestShareDesignPin(payload: { file: string; x: number; y: number; note: string; name?: string }): Promise<{ pin: any }> {
			if (!channel || channel.isClosed || state.status !== "live") throw new Error("Shared design is offline.");
			if (snapshot?.role !== "interact" && snapshot?.role !== "chat" && snapshot?.role !== "collaborator") {
				throw new Error("This shared design is read-only.");
			}
			return channel.call("share.design_pin", payload);
		},
		async guestShareBoardRead(opts?: { board?: string; scope?: "local" | "agent" }): Promise<any> {
			if (!channel || channel.isClosed || state.status !== "live") throw new Error("Shared board is offline.");
			return channel.call("share.board_read", opts ?? {});
		},
		async guestShareBoardPost(opts: { board?: string; scope?: "local" | "agent"; kind: "task" | "note"; text: string; about?: number }): Promise<{ item: unknown }> {
			if (!channel || channel.isClosed || state.status !== "live") throw new Error("Shared board is offline.");
			if (snapshot?.role !== "collaborator") throw new Error("This shared board is read-only.");
			return channel.call("share.board_mutate", { op: "post", ...opts });
		},
		async guestShareBoardAnswer(id: number, text: string, all?: boolean): Promise<{ item: unknown }> {
			if (!channel || channel.isClosed || state.status !== "live") throw new Error("Shared board is offline.");
			if (snapshot?.role !== "collaborator") throw new Error("This shared board is read-only.");
			return channel.call("share.board_mutate", { op: "answer", id, text, ...(all ? { all: true } : {}) });
		},
		async guestShareBoardArtifact(artifactId: string, download?: boolean): Promise<{ name: string; mediaType: string; bytes: Uint8Array<ArrayBuffer> }> {
			if (!channel || channel.isClosed || state.status !== "live") throw new Error("Shared board is offline.");
			const MAX_BROWSER_ARTIFACT_BYTES = 64 * 1024 * 1024;
			const CHUNK = 256 * 1024;
			let offset = 0;
			let name = artifactId;
			let mediaType = "application/octet-stream";
			const parts: Uint8Array<ArrayBuffer>[] = [];
			let total = 0;
			while (true) {
				const res = await channel.call<{
					name?: string;
					mediaType?: string;
					totalBytes?: number;
					dataBase64: string;
					nextOffset?: number;
					eof?: boolean;
				}>("a2a.artifact_read", { artifactId, offset, length: CHUNK });
				if (res.name) name = res.name;
				if (res.mediaType) mediaType = res.mediaType;
				if (typeof res.totalBytes === "number" && res.totalBytes > MAX_BROWSER_ARTIFACT_BYTES) {
					throw new Error("Artifact exceeds browser preview size limit (64 MB).");
				}
				const chunk = res.dataBase64 ? fromBase64(res.dataBase64) : new Uint8Array(0);
				if (chunk.length) {
					total += chunk.length;
					if (total > MAX_BROWSER_ARTIFACT_BYTES) {
						throw new Error("Artifact exceeds browser preview size limit (64 MB).");
					}
					parts.push(chunk);
				}
				if (res.eof || chunk.length === 0) break;
				offset = typeof res.nextOffset === "number" && res.nextOffset > offset ? res.nextOffset : offset + chunk.length;
			}
			const out = new Uint8Array(total);
			let pos = 0;
			for (const p of parts) {
				out.set(p, pos);
				pos += p.length;
			}
			if (download && deps.saveBytes) {
				const safeName = name.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_") || "artifact";
				deps.saveBytes(safeName, out, "application/octet-stream");
			}
			return { name, mediaType, bytes: out };
		},
		async guestShareCursor(payload: Record<string, unknown>): Promise<void> {
			if (!channel || channel.isClosed || state.status !== "live") return;
			await channel.call("share.cursor", payload).catch(() => {});
		},
		call: deny,
		use: deny,
		addHost: deny,
		forgetHost: deny,
		renameHost: deny,
		disconnect: deny,
		trustHostKey: deny,
		deviceKey: deny,
		copyKey: deny,
		shareKey: deny,
		openApp: deny,
		download: deny,
		share: deny,
	};
}
