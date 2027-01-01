// Peer-to-peer protocol: framing, mutual Ed25519 authentication, RPC multiplexing,
// and pure security policy enforcement (allowlist, files, sliding rate limit).
//
// Pure Node (node:crypto + node:stream): zero network sockets and zero timers so
// every security invariant can be tested deterministically over in-memory Duplex streams.
import crypto from "node:crypto";
import type { Duplex } from "node:stream";
import { HAND_BYTES, HAND_FILES, HAND_TOTAL, type HandedFile } from "./handover.ts";
import type { AskedQuestion, Trust } from "./types.ts";

export type PeerTrust = Trust; // "owner" | "untrusted"
export type PeerApproval = "ask" | "auto";
export type PeerTransportKind = "webrtc" | "ssh";

/**
 * What a paired computer may do here. "full": the owner's own computer, by its trust and agents. "models": it may
 * ask for the models the owner lends it (src/peer-models.ts) and nothing else (`enforcePeerAccess`).
 */
export type PeerAccess = "full" | "models";

export interface PeerRecord {
	/** The address, as in `main@<name>`: set at pairing, never changed. */
	name: string;
	/** What the owner calls the computer (src/peer-name.ts). */
	label?: string;
	/** Absent is "full". */
	access?: "models";
	peerId: string;
	/** Raw 32-byte Ed25519 public key encoded as base64url (empty for SSH-only peers without P2P key). */
	publicKey: string;
	trust: PeerTrust;
	/** Local agent ids exposed to this peer, or ["*"] for all local agents. */
	agents: string[];
	approval: PeerApproval;
	/** Max incoming requests per rolling 60-minute window. 0 = unlimited. */
	rateLimit: number;
	/** Whether files/give_files and direct-chat attachments are allowed with this peer. */
	files: boolean;
	/** This pine's models the peer may use with this pine's sign-ins: "*", "provider/*" or "provider/model". None unless the owner lends them (src/peer-models.ts). */
	models?: string[];
	/** Max model requests per rolling 60-minute window. 0 or absent = unlimited. */
	modelRate?: number;
	transport: PeerTransportKind;
	sshHost?: string;
	service?: string;
	addedAt: number;
}

export interface PeerIdentity {
	peerId: string;
	/** Raw 32-byte Ed25519 public key encoded as base64url. */
	publicKey: string;
	/** PKCS#8 PEM private key (kept in <home>/data/peers/identity.key mode 0600). */
	privateKeyPem: string;
}

export interface RemoteAgentInfo {
	id: string;
	/** The name its owner gave it. */
	name?: string;
	/** Whether it is that pine's main agent. */
	main?: boolean;
	description?: string;
	model?: string;
	thinking?: string;
	mode?: string;
}

export interface WireFile {
	name: string;
	dataBase64: string;
}

export interface DelegateRequest {
	agent: string;
	task: string;
	thread?: string;
	files?: WireFile[];
	model?: string;
	thinking?: string;
	mode?: string;
	/** The owner wrote it in a direct chat, not an agent handing work on. Counts from an owner-trusted peer alone. */
	direct?: true;
}

export interface DelegateResponse {
	answer: string;
	files?: WireFile[];
	session?: string;
	/** For a direct chat: the turn that answered, and what it asked the owner with the `question` tool. */
	task?: number;
	asked?: AskedQuestion[];
}

export type PeerRpcErrorCode = "forbidden" | "rate_limited" | "denied" | "offline" | "bad_request" | "internal";

export class PeerError extends Error {
	code: PeerRpcErrorCode;
	constructor(code: PeerRpcErrorCode, message: string) {
		super(message);
		this.name = "PeerError";
		this.code = code;
	}
}

/** Default hourly request limit for sandboxed (untrusted) peers. */
export const DEFAULT_PEER_RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60 * 60 * 1000;
/** Hard cap on a single length-prefixed JSON frame (~85 MiB covers base64-encoded HAND_TOTAL = 60 MiB + overhead). */
export const MAX_FRAME_BYTES = 85 * 1024 * 1024;
const PROTOCOL_VERSION = 1;
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

const SSH_ED25519_HEADER = Buffer.from([0, 0, 0, 11, ...Buffer.from("ssh-ed25519", "ascii"), 0, 0, 0, 32]);

/** Build an RFC 8709 ssh-ed25519 public key blob (51 bytes) for `/meet/` proof compatibility without ssh2. */
export function sshEd25519Blob(publicKey: string): Buffer {
	const raw = decodeRawPublicKey(publicKey);
	return Buffer.concat([SSH_ED25519_HEADER, raw]);
}

/**
 * Derive a deterministic 43-char base64url peer ID (SHA-256 of the RFC 8709 ssh-ed25519 blob).
 * Matches `isMachineId` in `web/relay/src/meet.ts` so every peer works directly with `/meet/` unmodified.
 */
export function peerIdFromPublicKey(publicKey: string): string {
	return crypto.createHash("sha256").update(sshEd25519Blob(publicKey)).digest("base64url");
}

/** Sign a `/meet/host` challenge proof (`pine-meet-v1\n<nonce>\n<origin>`) using pure node:crypto Ed25519. */
export function signMeetProof(identity: PeerIdentity, nonce: string, origin: string): { key: string; sig: string } {
	const priv = crypto.createPrivateKey({ key: identity.privateKeyPem, format: "pem", type: "pkcs8" });
	const sig = crypto.sign(null, Buffer.from(`pine-meet-v1\n${nonce}\n${origin}`, "utf8"), priv).toString("base64");
	return { key: sshEd25519Blob(identity.publicKey).toString("base64"), sig };
}

/** Decode and validate a base64url-encoded 32-byte Ed25519 public key. */
export function decodeRawPublicKey(publicKey: string): Buffer {
	if (typeof publicKey !== "string" || !/^[A-Za-z0-9_-]{42,44}$/.test(publicKey)) {
		throw new PeerError("bad_request", "invalid Ed25519 public key encoding");
	}
	const raw = Buffer.from(publicKey, "base64url");
	if (raw.length !== 32) throw new PeerError("bad_request", "invalid Ed25519 public key length");
	return raw;
}

function keyObjectFromRawPublic(publicKey: string): crypto.KeyObject {
	const raw = decodeRawPublicKey(publicKey);
	const der = Buffer.concat([ED25519_SPKI_PREFIX, raw]);
	return crypto.createPublicKey({ key: der, format: "der", type: "spki" });
}

function rawPublicFromKeyObject(key: crypto.KeyObject): string {
	const der = key.export({ format: "der", type: "spki" });
	if (!Buffer.isBuffer(der) || der.length !== ED25519_SPKI_PREFIX.length + 32 || !der.subarray(0, ED25519_SPKI_PREFIX.length).equals(ED25519_SPKI_PREFIX)) {
		throw new Error("unexpected Ed25519 SPKI key format");
	}
	return der.subarray(ED25519_SPKI_PREFIX.length).toString("base64url");
}

/** Generate a fresh Ed25519 identity for a Pine daemon. */
export function generatePeerIdentity(): PeerIdentity {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
	const pub = rawPublicFromKeyObject(publicKey);
	const privateKeyPem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
	return { peerId: peerIdFromPublicKey(pub), publicKey: pub, privateKeyPem };
}

/** Reconstruct a PeerIdentity from a persisted PKCS#8 PEM private key. */
export function identityFromPrivateKey(privateKeyPem: string): PeerIdentity {
	const priv = crypto.createPrivateKey({ key: privateKeyPem, format: "pem", type: "pkcs8" });
	const pubObj = crypto.createPublicKey(priv);
	const publicKey = rawPublicFromKeyObject(pubObj);
	return { peerId: peerIdFromPublicKey(publicKey), publicKey, privateKeyPem };
}

/** Sign an authentication transcript with the local Ed25519 private key. */
export function signTranscript(privateKeyPem: string, transcript: string): string {
	const priv = crypto.createPrivateKey({ key: privateKeyPem, format: "pem", type: "pkcs8" });
	return crypto.sign(null, Buffer.from(transcript, "utf8"), priv).toString("base64url");
}

/** Verify a remote Ed25519 signature over a transcript. Never throws on malformed input. */
export function verifyTranscript(publicKey: string, transcript: string, sigBase64Url: string): boolean {
	if (typeof sigBase64Url !== "string" || !/^[A-Za-z0-9_-]{80,96}$/.test(sigBase64Url)) return false;
	try {
		const pub = keyObjectFromRawPublic(publicKey);
		const sig = Buffer.from(sigBase64Url, "base64url");
		if (sig.length !== 64) return false;
		return crypto.verify(null, Buffer.from(transcript, "utf8"), pub, sig);
	} catch {
		return false;
	}
}

function authTranscript(signerPeerId: string, verifierPeerId: string, signerNonce: string, verifierNonce: string): string {
	return `pine-peer-v${PROTOCOL_VERSION}\n${signerPeerId}\n${verifierPeerId}\n${signerNonce}\n${verifierNonce}`;
}

/** Encode one JSON object into a 4-byte length-prefixed binary frame. */
export function encodeFrame(msg: unknown): Buffer {
	const body = Buffer.from(JSON.stringify(msg), "utf8");
	if (body.length > MAX_FRAME_BYTES) throw new PeerError("bad_request", `frame exceeds maximum size (${MAX_FRAME_BYTES} bytes)`);
	const header = Buffer.allocUnsafe(4);
	header.writeUInt32BE(body.length, 0);
	return Buffer.concat([header, body]);
}

/** Incremental O(n) length-prefixed frame reader over a readable stream (chunk queue, no per-chunk Buffer.concat). */
export class FrameReader {
	private chunks: Buffer[] = [];
	private headOffset = 0;
	private buffered = 0;
	private queue: unknown[] = [];
	private waiters: Array<{ resolve: (v: unknown) => void; reject: (e: Error) => void }> = [];
	private ended = false;
	private failure?: Error;

	constructor(stream: Duplex) {
		stream.on("data", (chunk: Buffer | string) => {
			if (this.ended || this.failure) return;
			const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			if (part.length === 0) return;
			this.chunks.push(part);
			this.buffered += part.length;
			this.drain();
		});
		stream.on("error", (err: Error) => this.fail(err));
		stream.on("close", () => this.finish());
		stream.on("end", () => this.finish());
	}

	private peekUInt32BE(): number {
		const head = this.chunks[0];
		if (head && head.length - this.headOffset >= 4) {
			return head.readUInt32BE(this.headOffset);
		}
		let val = 0;
		let need = 4;
		let idx = 0;
		let off = this.headOffset;
		while (need > 0) {
			const c = this.chunks[idx];
			const avail = c.length - off;
			const take = Math.min(need, avail);
			for (let i = 0; i < take; i++) {
				val = (val * 256) + c[off + i];
			}
			need -= take;
			idx++;
			off = 0;
		}
		return val >>> 0;
	}

	private skip(n: number): void {
		let rem = n;
		this.buffered -= n;
		while (rem > 0) {
			const head = this.chunks[0];
			const avail = head.length - this.headOffset;
			if (rem < avail) {
				this.headOffset += rem;
				return;
			}
			rem -= avail;
			this.chunks.shift();
			this.headOffset = 0;
		}
	}

	private consume(n: number): Buffer {
		this.buffered -= n;
		const head = this.chunks[0];
		const avail = head.length - this.headOffset;
		if (avail >= n) {
			const slice =
				this.headOffset === 0 && head.length === n
					? head
					: head.subarray(this.headOffset, this.headOffset + n);
			if (avail === n) {
				this.chunks.shift();
				this.headOffset = 0;
			} else {
				this.headOffset += n;
			}
			return slice;
		}
		const out = Buffer.allocUnsafe(n);
		let written = 0;
		while (written < n) {
			const c = this.chunks[0];
			const cAvail = c.length - this.headOffset;
			const take = Math.min(n - written, cAvail);
			c.copy(out, written, this.headOffset, this.headOffset + take);
			written += take;
			if (take === cAvail) {
				this.chunks.shift();
				this.headOffset = 0;
			} else {
				this.headOffset += take;
			}
		}
		return out;
	}

	private drain(): void {
		while (this.buffered >= 4) {
			const len = this.peekUInt32BE();
			if (len === 0 || len > MAX_FRAME_BYTES) {
				this.fail(new PeerError("bad_request", `invalid frame length: ${len}`));
				return;
			}
			if (this.buffered < 4 + len) return;
			this.skip(4);
			const raw = this.consume(len);
			let parsed: unknown;
			try {
				parsed = JSON.parse(raw.toString("utf8"));
			} catch {
				this.fail(new PeerError("bad_request", "malformed JSON frame"));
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
		this.chunks = [];
		this.headOffset = 0;
		this.buffered = 0;
		while (this.waiters.length) this.waiters.shift()!.reject(err);
	}

	private finish(): void {
		if (this.ended || this.failure) return;
		this.ended = true;
		this.chunks = [];
		this.headOffset = 0;
		this.buffered = 0;
		const err = new PeerError("offline", "peer connection closed");
		while (this.waiters.length) this.waiters.shift()!.reject(err);
	}

	next(): Promise<unknown> {
		if (this.queue.length) return Promise.resolve(this.queue.shift()!);
		if (this.failure) return Promise.reject(this.failure);
		if (this.ended) return Promise.reject(new PeerError("offline", "peer connection closed"));
		return new Promise((resolve, reject) => {
			this.waiters.push({ resolve, reject });
		});
	}
}

export interface AuthResult<T = unknown> {
	peerId: string;
	publicKey: string;
	meta: T;
	reader: FrameReader;
}

export interface RemoteHello {
	peerId: string;
	publicKey: string;
	nonce: string;
	inviteSecret?: string;
	lanNonce?: string;
	purpose?: "share";
	shareSecret?: string;
	shareGrantId?: string;
	device?: string;
}

export interface AuthOptions {
	inviteSecret?: string;
	lanNonce?: string;
	purpose?: "share";
	shareSecret?: string;
	shareGrantId?: string;
	device?: string;
	nonce?: string;
}

/**
 * Perform mutual Ed25519 challenge-response authentication over any Duplex stream.
 * Both sides exchange fresh nonces and verify each other's signatures before any RPC is allowed.
 * `authorize` checks whether the remote publicKey is known (or carries a valid pairing secret).
 */
export async function authenticateChannel<T = unknown>(
	stream: Duplex,
	identity: PeerIdentity,
	authorize: (remote: RemoteHello) => T | undefined | Promise<T | undefined>,
	opts?: AuthOptions,
): Promise<AuthResult<T>> {
	const reader = new FrameReader(stream);
	const localNonce = opts?.nonce ?? crypto.randomBytes(32).toString("hex");
	stream.write(
		encodeFrame({
			type: "hello",
			v: PROTOCOL_VERSION,
			peerId: identity.peerId,
			publicKey: identity.publicKey,
			nonce: localNonce,
			...(opts?.inviteSecret ? { inviteSecret: opts.inviteSecret } : {}),
			...(opts?.lanNonce ? { lanNonce: opts.lanNonce } : {}),
			...(opts?.purpose ? { purpose: opts.purpose } : {}),
			...(opts?.shareSecret ? { shareSecret: opts.shareSecret } : {}),
			...(opts?.shareGrantId ? { shareGrantId: opts.shareGrantId } : {}),
			...(opts?.device ? { device: opts.device } : {}),
		}),
	);

	const hello = (await reader.next()) as Record<string, unknown>;
	if (!hello || hello.type !== "hello" || hello.v !== PROTOCOL_VERSION || typeof hello.publicKey !== "string" || typeof hello.peerId !== "string" || typeof hello.nonce !== "string" || hello.nonce.length < 32) {
		stream.destroy();
		throw new PeerError("bad_request", "invalid peer hello frame");
	}
	let derivedPeerId: string;
	try {
		derivedPeerId = peerIdFromPublicKey(hello.publicKey);
	} catch {
		stream.destroy();
		throw new PeerError("bad_request", "invalid peer public key");
	}
	if (derivedPeerId !== hello.peerId) {
		stream.destroy();
		throw new PeerError("forbidden", "peer id does not match public key");
	}
	if (hello.peerId === identity.peerId) {
		stream.destroy();
		throw new PeerError("forbidden", "cannot connect peer to itself");
	}

	let meta: T | undefined;
	try {
		meta = await authorize({
			peerId: hello.peerId,
			publicKey: hello.publicKey,
			nonce: hello.nonce,
			inviteSecret: typeof hello.inviteSecret === "string" ? hello.inviteSecret : undefined,
			lanNonce: typeof hello.lanNonce === "string" ? hello.lanNonce : undefined,
			purpose: hello.purpose === "share" ? "share" : undefined,
			shareSecret: typeof hello.shareSecret === "string" ? hello.shareSecret : undefined,
			shareGrantId: typeof hello.shareGrantId === "string" ? hello.shareGrantId : undefined,
			device: typeof hello.device === "string" ? hello.device : undefined,
		});
	} catch (err) {
		const code: PeerRpcErrorCode = err instanceof PeerError ? err.code : "forbidden";
		const error = err instanceof Error ? err.message : "peer key not authorized";
		try {
			stream.write(encodeFrame({ type: "reject", code, error }));
		} catch {}
		stream.destroy();
		throw err instanceof PeerError ? err : new PeerError("forbidden", error);
	}
	if (meta === undefined) {
		stream.write(encodeFrame({ type: "reject", code: "forbidden", error: "peer key not authorized" }));
		stream.destroy();
		throw new PeerError("forbidden", "peer key not authorized");
	}

	const localSig = signTranscript(identity.privateKeyPem, authTranscript(identity.peerId, hello.peerId, localNonce, hello.nonce));
	stream.write(encodeFrame({ type: "auth", sig: localSig }));

	const auth = (await reader.next()) as Record<string, unknown>;
	if (!auth || auth.type === "reject") {
		stream.destroy();
		const code = isErrorCode(auth?.code) ? auth.code : "forbidden";
		throw new PeerError(code, typeof auth?.error === "string" ? auth.error : "peer rejected authentication");
	}
	if (auth.type !== "auth" || typeof auth.sig !== "string") {
		stream.destroy();
		throw new PeerError("bad_request", "expected peer auth frame");
	}
	const valid = verifyTranscript(hello.publicKey, authTranscript(hello.peerId, identity.peerId, hello.nonce, localNonce), auth.sig);
	if (!valid) {
		stream.destroy();
		throw new PeerError("forbidden", "invalid Ed25519 signature");
	}

	return { peerId: hello.peerId, publicKey: hello.publicKey, meta, reader };
}

export type RpcHandler = (method: string, params: unknown, signal: AbortSignal) => Promise<unknown>;
export type NotifyHandler = (method: string, params: unknown) => void;

/**
 * Bidirectional JSON-RPC channel over an already-authenticated Duplex stream.
 * Supports concurrent in-flight requests, one-way notifications, cancellation on close, and typed PeerErrors.
 */
export class PeerChannel {
	private stream: Duplex;
	private reader: FrameReader;
	private handler: RpcHandler;
	private onNotify?: NotifyHandler;
	private nextId = 1;
	private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
	private inFlight = new Map<number, AbortController>();
	private closed = false;
	private closeListeners: Array<() => void> = [];

	constructor(stream: Duplex, reader: FrameReader, handler: RpcHandler, onNotify?: NotifyHandler) {
		this.stream = stream;
		this.reader = reader;
		this.handler = handler;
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

	call<T = unknown>(method: string, params?: unknown, signal?: AbortSignal): Promise<T> {
		if (this.closed) return Promise.reject(new PeerError("offline", "peer channel is closed"));
		if (signal?.aborted) return Promise.reject(new PeerError("denied", "request aborted"));
		const id = this.nextId++;
		return new Promise<T>((resolve, reject) => {
			const onAbort = () => {
				if (!this.pending.has(id)) return;
				this.pending.delete(id);
				try {
					this.stream.write(encodeFrame({ type: "cancel", id }));
				} catch {}
				reject(new PeerError("denied", "request aborted"));
			};
			if (signal) signal.addEventListener("abort", onAbort, { once: true });
			this.pending.set(id, {
				resolve: (v) => {
					if (signal) signal.removeEventListener("abort", onAbort);
					resolve(v as T);
				},
				reject: (e) => {
					if (signal) signal.removeEventListener("abort", onAbort);
					reject(e);
				},
			});
			try {
				this.stream.write(encodeFrame({ type: "req", id, method, params }));
			} catch (err) {
				this.pending.delete(id);
				if (signal) signal.removeEventListener("abort", onAbort);
				reject(new PeerError("offline", err instanceof Error ? err.message : "write failed"));
			}
		});
	}

	/** Send a fire-and-forget one-way notification frame (silently ignored by older peers). */
	notify(method: string, params?: unknown): boolean {
		if (this.closed) return false;
		try {
			this.stream.write(encodeFrame({ type: "notify", method, params }));
			return true;
		} catch {
			return false;
		}
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		for (const ac of this.inFlight.values()) ac.abort();
		this.inFlight.clear();
		const err = new PeerError("offline", "peer connection closed");
		for (const p of this.pending.values()) p.reject(err);
		this.pending.clear();
		this.stream.destroy();
		for (const fn of this.closeListeners.splice(0)) fn();
	}

	private async loop(): Promise<void> {
		try {
			while (!this.closed) {
				const frame = (await this.reader.next()) as Record<string, unknown>;
				if (!frame || typeof frame !== "object") continue;
				if (frame.type === "req" && typeof frame.id === "number" && typeof frame.method === "string") {
					void this.handleRequest(frame.id, frame.method, frame.params);
				} else if (frame.type === "cancel" && typeof frame.id === "number") {
					this.inFlight.get(frame.id)?.abort();
				} else if (frame.type === "notify" && typeof frame.method === "string") {
					try {
						this.onNotify?.(frame.method, frame.params);
					} catch {}
				} else if (frame.type === "res" && typeof frame.id === "number") {
					const wait = this.pending.get(frame.id);
					if (!wait) continue;
					this.pending.delete(frame.id);
					if (frame.ok === true) wait.resolve(frame.result);
					else {
						const code = isErrorCode(frame.code) ? frame.code : "internal";
						wait.reject(new PeerError(code, typeof frame.error === "string" ? frame.error : "peer request failed"));
					}
				}
			}
		} catch {
			// Stream closed or frame error: close cleans up pending calls.
		} finally {
			this.close();
		}
	}

	private async handleRequest(id: number, method: string, params: unknown): Promise<void> {
		const ac = new AbortController();
		this.inFlight.set(id, ac);
		try {
			const result = await this.handler(method, params, ac.signal);
			if (!this.closed) this.stream.write(encodeFrame({ type: "res", id, ok: true, result }));
		} catch (err) {
			if (!this.closed) {
				const code: PeerRpcErrorCode = err instanceof PeerError ? err.code : "internal";
				const message = err instanceof Error ? err.message : String(err);
				this.stream.write(encodeFrame({ type: "res", id, ok: false, code, error: message }));
			}
		} finally {
			this.inFlight.delete(id);
		}
	}
}

function isErrorCode(v: unknown): v is PeerRpcErrorCode {
	return v === "forbidden" || v === "rate_limited" || v === "denied" || v === "offline" || v === "bad_request" || v === "internal";
}

/** Rolling 60-minute request rate limiter per peer with injectable clock for deterministic tests. */
export class RateLimiter {
	private hits = new Map<string, number[]>();
	private now: () => number;

	constructor(now: () => number = () => Date.now()) {
		this.now = now;
	}

	private prune(peerKey: string, t: number): number[] {
		const cutoff = t - RATE_WINDOW_MS;
		const prev = this.hits.get(peerKey) ?? [];
		const kept = prev.filter((ts) => ts > cutoff);
		if (kept.length) this.hits.set(peerKey, kept);
		else this.hits.delete(peerKey);
		return kept;
	}

	/** Check whether a new request is allowed and record it atomically when allowed. */
	consume(peerKey: string, limit: number): { ok: true; used: number; limit: number } | { ok: false; used: number; limit: number; retryAfterSec: number } {
		const t = this.now();
		const list = this.prune(peerKey, t);
		if (limit > 0 && list.length >= limit) {
			const oldest = list[0];
			const retryAfterSec = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - t) / 1000));
			return { ok: false, used: list.length, limit, retryAfterSec };
		}
		list.push(t);
		this.hits.set(peerKey, list);
		return { ok: true, used: list.length, limit };
	}

	usage(peerKey: string): number {
		return this.prune(peerKey, this.now()).length;
	}

	clear(peerKey: string): void {
		this.hits.delete(peerKey);
	}
}

/** What a peer that may only use models can ask for. Everything else, what is added later too, is closed to it. */
const MODELS_ONLY_METHODS = new Set(["ping", "catalog", "model.stream"]);

/** First gate of every request of a peer (Rule 19). */
export function enforcePeerAccess(peer: Pick<PeerRecord, "name" | "access">, method: string): void {
	if (peer.access === "models" && !MODELS_ONLY_METHODS.has(method)) {
		throw new PeerError("forbidden", "this computer may only use shared models here");
	}
}

/** The rights a peer's record holds by its access and what else was asked for: "models" leaves none of the others. */
export function peerRights(opts: { access?: PeerAccess; trust?: PeerTrust; agents?: string[]; approval?: PeerApproval; rateLimit?: number; files?: boolean }): Pick<PeerRecord, "access" | "trust" | "agents" | "approval" | "rateLimit" | "files"> {
	if (opts.access === "models") return { access: "models", trust: "untrusted", agents: [], approval: "ask", rateLimit: DEFAULT_PEER_RATE_LIMIT, files: false };
	const owner = (opts.trust ?? "owner") === "owner";
	return {
		trust: owner ? "owner" : "untrusted",
		agents: opts.agents ? [...opts.agents] : owner ? ["*"] : [],
		approval: opts.approval ?? (owner ? "auto" : "ask"),
		rateLimit: opts.rateLimit ?? (owner ? 0 : DEFAULT_PEER_RATE_LIMIT),
		files: opts.files ?? owner,
	};
}

/** Whether `peer` is allowed to see or call `agentId` among the daemon's local agents. */
export function agentAllowedForPeer(peer: Pick<PeerRecord, "agents">, agentId: string, allLocalAgents: string[]): boolean {
	if (!allLocalAgents.includes(agentId)) return false;
	return peer.agents.includes("*") || peer.agents.includes(agentId);
}

/** Filter local agent catalog to only the agents exposed to `peer`. */
export function catalogForPeer(peer: Pick<PeerRecord, "agents">, allLocalAgents: RemoteAgentInfo[]): RemoteAgentInfo[] {
	const ids = allLocalAgents.map((a) => a.id);
	return allLocalAgents.filter((a) => agentAllowedForPeer(peer, a.id, ids));
}

/** Decode and strictly validate wire-transferred files against Pine handover limits (Rule 15). */
export function decodeWireFiles(files: unknown): HandedFile[] {
	if (files === undefined) return [];
	if (!Array.isArray(files)) throw new PeerError("bad_request", "files must be an array");
	if (files.length > HAND_FILES) throw new PeerError("bad_request", `too many files (${files.length}, max ${HAND_FILES})`);
	let total = 0;
	const out: HandedFile[] = [];
	for (const entry of files) {
		if (!entry || typeof entry !== "object") throw new PeerError("bad_request", "invalid file entry");
		const name = (entry as WireFile).name;
		const b64 = (entry as WireFile).dataBase64;
		if (typeof name !== "string" || !name.trim() || typeof b64 !== "string") {
			throw new PeerError("bad_request", "each file must have name and dataBase64");
		}
		// Reject oversized base64 before allocating the decoded buffer.
		const approxBytes = Math.floor((b64.length * 3) / 4);
		if (approxBytes > HAND_BYTES + 3) throw new PeerError("bad_request", `file "${name}" exceeds ${HAND_BYTES / 1024 / 1024} MB limit`);
		const data = Buffer.from(b64, "base64");
		if (data.length > HAND_BYTES) throw new PeerError("bad_request", `file "${name}" exceeds ${HAND_BYTES / 1024 / 1024} MB limit`);
		total += data.length;
		if (total > HAND_TOTAL) throw new PeerError("bad_request", `total files size exceeds ${HAND_TOTAL / 1024 / 1024} MB limit`);
		out.push({ from: name, data });
	}
	return out;
}

/** Encode HandedFiles to wire format, enforcing handover limits before sending. */
export function encodeWireFiles(files: HandedFile[]): WireFile[] {
	if (files.length > HAND_FILES) throw new PeerError("bad_request", `too many files (${files.length}, max ${HAND_FILES})`);
	let total = 0;
	return files.map((f) => {
		if (f.data.length > HAND_BYTES) throw new PeerError("bad_request", `file "${f.from}" exceeds ${HAND_BYTES / 1024 / 1024} MB limit`);
		total += f.data.length;
		if (total > HAND_TOTAL) throw new PeerError("bad_request", `total files size exceeds ${HAND_TOTAL / 1024 / 1024} MB limit`);
		return { name: f.from, dataBase64: f.data.toString("base64") };
	});
}

export interface CheckedIncomingDelegate {
	agent: string;
	task: string;
	thread?: string;
	/** Always derived solely from the authenticated PeerRecord, never from wire payload. */
	trust: PeerTrust;
	files: HandedFile[];
	usage: { used: number; limit: number };
	model?: string;
	thinking?: string;
	mode?: string;
	direct?: true;
}

/**
 * Pure security gate for an incoming `delegate` RPC from an authenticated peer.
 * Enforces Rule 19: trust comes exclusively from `peer.trust`, agent must be in `peer.agents`,
 * files require `peer.files === true` and handover limits, and rate limit is checked atomically.
 */
export function enforceIncomingDelegate(
	peer: PeerRecord,
	raw: unknown,
	allLocalAgents: string[],
	limiter: RateLimiter,
): CheckedIncomingDelegate {
	if (!raw || typeof raw !== "object") throw new PeerError("bad_request", "invalid delegate payload");
	const req = raw as Record<string, unknown>;
	const agent = typeof req.agent === "string" ? req.agent.trim() : "";
	const task = typeof req.task === "string" ? req.task : "";
	const thread = typeof req.thread === "string" && req.thread.trim() ? req.thread.trim() : undefined;
	if (!agent) throw new PeerError("bad_request", "missing agent id");
	if (!task.trim()) throw new PeerError("bad_request", "missing task text");

	if (!agentAllowedForPeer(peer, agent, allLocalAgents)) {
		throw new PeerError("forbidden", `peer "${peer.name}" is not allowed to call agent "${agent}"`);
	}

	let files: HandedFile[] = [];
	if (req.files !== undefined) {
		if (!Array.isArray(req.files)) throw new PeerError("bad_request", "files must be an array");
		if (req.files.length > 0 && !peer.files) {
			throw new PeerError("forbidden", `file transfer is disabled for peer "${peer.name}"`);
		}
		files = decodeWireFiles(req.files);
	}

	const quota = limiter.consume(peer.peerId || peer.name, peer.rateLimit);
	if (!quota.ok) {
		throw new PeerError("rate_limited", `rate limit exceeded for peer "${peer.name}" (${quota.limit}/hour; retry in ${quota.retryAfterSec}s)`);
	}

	// Never read `req.trust` or any privilege field from the remote payload.
	const trust: PeerTrust = peer.trust === "owner" ? "owner" : "untrusted";
	const model = trust === "owner" && typeof req.model === "string" && req.model.trim() ? req.model.trim() : undefined;
	const thinking = trust === "owner" && typeof req.thinking === "string" && req.thinking.trim() ? req.thinking.trim() : undefined;
	const mode = trust === "owner" && typeof req.mode === "string" && req.mode.trim() ? req.mode.trim() : undefined;
	return {
		agent,
		task,
		thread,
		trust,
		files,
		usage: { used: quota.used, limit: quota.limit },
		...(model ? { model } : {}),
		...(thinking ? { thinking } : {}),
		...(mode ? { mode } : {}),
		...(trust === "owner" && req.direct === true ? { direct: true as const } : {}),
	};
}

/** Control API HTTP request tunneled over an owner-trusted PeerChannel (no bearer token on wire). */
export interface ControlHttpRequest {
	method: "GET" | "POST" | "HEAD";
	path: string;
	headers?: Record<string, string>;
	bodyBase64?: string;
}

/** Control API HTTP response returned over an owner-trusted PeerChannel. */
export interface ControlHttpResponse {
	status: number;
	headers: Record<string, string>;
	bodyBase64: string;
}

/** Opening frame of a chunked Control API HTTP response (`control.http.open`). */
export interface ControlHttpOpenResponse {
	sid?: string;
	status: number;
	headers: Record<string, string>;
	dataBase64?: string;
	done: boolean;
}

/** Subsequent chunk of a chunked Control API HTTP response (`control.http.read`). */
export interface ControlHttpReadResponse {
	dataBase64?: string;
	done: boolean;
}

/** Basic metadata returned by `control.info` for switching a desktop window to an owner peer. */
export interface ControlInfoResponse {
	home: string;
	version?: string;
	peerId: string;
}

/**
 * Put on every control API request that came through a peer, by the pine that received it (the peer cannot
 * leave it out). What only the owner at this computer may decide is refused with it (`/peers/update` `models`).
 */
export const PEER_HEADER = "x-pine-peer";

const ALLOWED_CONTROL_REQ_HEADERS = new Set(["content-type", "range", "last-event-id", "accept"]);

/**
 * Pure security gate for owner-only Control API tunneling over a PeerChannel (Rule 10 + Rule 19).
 * Strictly rejects any non-owner peer, disallowed HTTP methods, malformed paths, proxy recursion,
 * and sensitive headers (bearer token is ALWAYS injected locally on loopback, never sent on wire).
 */
export function enforceControlAccess(
	peer: Pick<PeerRecord, "name" | "trust">,
	method: unknown,
	reqPath: unknown,
	headers?: unknown,
): { method: "GET" | "POST" | "HEAD"; path: string; headers: Record<string, string> } {
	if (peer.trust !== "owner") {
		throw new PeerError("forbidden", `control API access requires owner trust (peer "${peer.name}" is untrusted)`);
	}
	if (method !== "GET" && method !== "POST" && method !== "HEAD") {
		throw new PeerError("bad_request", "control proxy only allows GET, POST, or HEAD");
	}
	if (typeof reqPath !== "string" || !reqPath.startsWith("/") || reqPath.startsWith("//") || reqPath.length > 4096 || /[\r\n\0]/.test(reqPath)) {
		throw new PeerError("bad_request", "invalid control API path");
	}
	const pathname = reqPath.split("?", 1)[0];
	if (pathname === "/peers/proxy" || pathname.startsWith("/peers/proxy/") || pathname === "/peers/stdio") {
		throw new PeerError("forbidden", "recursive peer proxy paths are not allowed");
	}
	const cleanHeaders: Record<string, string> = {};
	if (headers && typeof headers === "object" && !Array.isArray(headers)) {
		for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
			const lower = k.toLowerCase();
			if (!ALLOWED_CONTROL_REQ_HEADERS.has(lower)) continue;
			if (typeof v === "string" && !/[\r\n\0]/.test(v) && v.length <= 2048) {
				cleanHeaders[lower] = v;
			}
		}
	}
	return { method, path: reqPath, headers: cleanHeaders };
}
