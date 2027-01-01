// Native two-channel WebRTC access client (`pine-access-v2`, ADR 0014).
// Runs directly over WebRTC's DTLS-encrypted SCTP channels (`pine-control` + `pine-bulk`) using
// WebCrypto Ed25519 (zero pure-JS SSH crypto, zero daemon bearer token on the wire). Works in both
// browsers and Node 22+ without Node-only imports.
import { YOUR_COMPUTER } from "../../desktop/src/machines.ts";
import {
	BULK_ACK_STEP,
	BULK_CHUNK_MAX,
	BULK_DATA,
	BULK_END,
	BULK_ERROR,
	BULK_INITIAL_CREDIT,
	ControlFrameReader,
	INLINE_LIMIT,
	MAX_INFLIGHT,
	NATIVE_PROTOCOL_VERSION,
	type NativeInfo,
	clientTranscript,
	concatBytes,
	decodeBulkFrame,
	encodeBulkFrame,
	encodeControlFrame,
	hostPairTranscript,
	hostTranscript,
	pairTranscript,
	parseEd25519Blob,
	parseHeaders,
} from "../../src/access/native-codec.ts";
import { cleanName, pairedFingerprint, type PairAnswer } from "./pairing.ts";
import type { NativeTransport, OpenNativeStream } from "./peer.ts";
import { daemonPath, MEDIA_MAX } from "./protocol.ts";
import { base64, publicKeyBlob, SshRefused } from "./ssh.ts";
import {
	CALL_MS,
	callError,
	checkMediaHead,
	decodeCallResponse,
	decodeDownloadResponse,
	downloadTooLarge,
	mediaTooLarge,
	NoAnswer,
} from "./tunnel.ts";

/** Background `ping`/`pong` heartbeat cadence, timeout, and consecutive miss tolerance. */
const PING_INTERVAL_MS = 5_000;
const PING_TIMEOUT_MS = 5_000;
const PING_MAX_MISSES = 3;

const MAX_CREDIT_GRANT = 4 * 1024 * 1024;
const AUTH_TIMEOUT_MS = 10_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64UrlEncode(bytes: Uint8Array): string {
	return base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64Decode(str: string): Uint8Array<ArrayBuffer> | undefined {
	try {
		const bin = atob(str);
		const out = new Uint8Array(bin.length);
		for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
		return out;
	} catch {
		return undefined;
	}
}

function base64UrlDecode(str: string): Uint8Array<ArrayBuffer> | undefined {
	if (!/^[A-Za-z0-9_-]*$/.test(str)) return undefined;
	const pad = (4 - (str.length % 4)) % 4;
	return base64Decode(str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat(pad));
}

function randomNonce(): string {
	const bytes = new Uint8Array(32);
	crypto.getRandomValues(bytes);
	return base64UrlEncode(bytes);
}

/** Stable base64url SHA-256 key id of a 51-byte `ssh-ed25519` public key blob. */
async function blobKeyId(blob: Uint8Array): Promise<string> {
	const copy = new Uint8Array(blob.length);
	copy.set(blob);
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", copy));
	return base64UrlEncode(digest);
}

async function verifyEd25519Blob(blob: Uint8Array, data: Uint8Array<ArrayBuffer>, sig: Uint8Array<ArrayBuffer>): Promise<boolean> {
	const raw = parseEd25519Blob(blob);
	if (!raw || sig.length !== 64) return false;
	try {
		const pub = await crypto.subtle.importKey("raw", raw, { name: "Ed25519" }, false, ["verify"]);
		return await crypto.subtle.verify("Ed25519", pub, sig, data);
	} catch {
		return false;
	}
}

async function exportPublicKeyBlob(publicKey: CryptoKey): Promise<Uint8Array<ArrayBuffer>> {
	const raw = new Uint8Array(await crypto.subtle.exportKey("raw", publicKey));
	return publicKeyBlob(raw);
}

async function signEd25519(privateKey: CryptoKey, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, data));
}

/** Verifies a host `hello` frame against the pinned `machineId` / `expectedFp` before sending any client key. */
async function verifyHello(
	msg: Record<string, unknown>,
	machineId: string,
	expectedFp: string,
	forPairing: boolean,
): Promise<{ hostBlob: Uint8Array<ArrayBuffer>; hostNonce: string; seenFp: string }> {
	if (msg.v !== NATIVE_PROTOCOL_VERSION || typeof msg.key !== "string" || typeof msg.nonce !== "string" || !msg.nonce || msg.nonce.length > 128) {
		throw forPairing ? new SshRefused("host-key", "Unexpected pairing hello from computer.") : new Error("unexpected hello frame");
	}
	const hostBlob = base64Decode(msg.key);
	if (!hostBlob || !parseEd25519Blob(hostBlob)) {
		throw forPairing ? new SshRefused("host-key", "Computer sent an invalid Ed25519 host key.") : new Error("unexpected hello frame");
	}
	const seenId = await blobKeyId(hostBlob);
	const seenFp = pairedFingerprint(seenId);
	if (seenId !== machineId || seenFp !== expectedFp) {
		throw new SshRefused(
			"host-key",
			forPairing ? "Computer host key did not match the pairing link." : `The server's host key is ${seenFp}, not the confirmed ${expectedFp}.`,
			seenFp,
		);
	}
	return { hostBlob, hostNonce: msg.nonce, seenFp };
}

export type NativeConnectOptions = {
	/** Opens the native two-channel transport (`pine-control` + `pine-bulk`). */
	open: OpenNativeStream;
	/** Expected host machine id (43-char base64url SHA-256 of the 51-byte ssh-ed25519 blob). */
	machineId: string;
	/** Expected OpenSSH host fingerprint (`SHA256:...`); defaults to `pairedFingerprint(machineId)`. */
	hostFingerprint?: string;
	/** Non-extractable WebCrypto Ed25519 device key pair. */
	key: CryptoKeyPair;
	/** Handshake timeout after transport opens (ms); default 10 s. */
	handshakeMs?: number;
	/** Background `ping`/`pong` heartbeat interval (ms); default 4 s (0 disables). */
	pingIntervalMs?: number;
	/** Background `ping`/`pong` heartbeat timeout (ms); default 4 s. */
	pingTimeoutMs?: number;
};

type NativeRequestOptions = {
	method: "GET" | "POST";
	url: string;
	body?: unknown;
	gzip?: boolean;
	kind?: "api" | "media" | "download";
	max?: number;
	tooLarge?: () => Error;
	check?: (head: { status: number; type: string; encoding?: string; length?: number; headers: Record<string, string> }) => void;
	deadlineMs?: number;
};

type NativeRawResponse = {
	status: number;
	type: string;
	encoding?: string;
	headers: Record<string, string>;
	body: Uint8Array<ArrayBuffer>;
};

type NativeEventHandlers = {
	after?: number;
	onLastId?(id: number): void;
	batch(events: unknown[]): void;
	connection(up: boolean): void;
	lost?(times: number): boolean;
};

export type NativeAccessClient = {
	readonly info: NativeInfo;
	probe(timeoutMs?: number): Promise<boolean>;
	setPaused?(paused: boolean): void;
	call(method: string, url: string, body?: unknown, ms?: number): Promise<{ ok: boolean; status: number; data: any }>;
	media(target: string, max?: number): Promise<{ type: string; bytes: Uint8Array<ArrayBuffer> }>;
	download(target: string, body: unknown, max?: number): Promise<{ type: string; bytes: Uint8Array<ArrayBuffer>; disposition?: string }>;
	events(signal: AbortSignal, on: NativeEventHandlers): void;
	close(): void;
	readonly closed: Promise<void>;
};

type PendingRequest = {
	streamId?: number;
	max: number;
	tooLarge: () => Error;
	check?: NativeRequestOptions["check"];
	resolve: (res: NativeRawResponse) => void;
	reject: (err: Error) => void;
};

type ActiveBulk = {
	reqId: number;
	status: number;
	type: string;
	encoding?: string;
	headers: Record<string, string>;
	chunks: Uint8Array[];
	size: number;
	unacked: number;
	max: number;
	tooLarge: () => Error;
};

type ActiveEventSub = {
	signal: AbortSignal;
	open(): void;
	events(batch: unknown[], lastId?: number): void;
	gap(): void;
	end(): void;
	stop(): void;
};

/**
 * Opens a `pine-access-v2` session over `pine-control` + `pine-bulk` and runs mutual Ed25519
 * authentication. Verifies the host's pinned `machineId` / `hostFingerprint` BEFORE offering this
 * browser's public key, and verifies the host's `ready` signature before resolving.
 */
export async function connectNativeAccess(options: NativeConnectOptions): Promise<NativeAccessClient> {
	const transport: NativeTransport = await options.open();
	const expectedFp = options.hostFingerprint ?? pairedFingerprint(options.machineId);
	const handshakeMs = options.handshakeMs ?? AUTH_TIMEOUT_MS;
	const pingIntervalMs = options.pingIntervalMs ?? PING_INTERVAL_MS;
	const pingTimeoutMs = options.pingTimeoutMs ?? PING_TIMEOUT_MS;

	return new Promise<NativeAccessClient>((resolve, reject) => {
		let closed = false;
		let settled = false;
		let nextId = 1;
		let nextUploadStream = 1;
		let hostBlob: Uint8Array<ArrayBuffer> | undefined;
		let hostNonce: string | undefined;
		let seenFp: string | undefined;
		let clientId: string | undefined;
		let clientNonce: string | undefined;
		let info: NativeInfo = {};
		let pingTimer: ReturnType<typeof setTimeout> | undefined;
		let paused = false;
		let missedPings = 0;
		let lastRxAt = Date.now();

		let resolveClosed!: () => void;
		const closedPromise = new Promise<void>((r) => (resolveClosed = r));

		const pendingPings = new Map<number, { started: number; resolve: (ms: number) => void; reject: (err: Error) => void }>();
		const pendingReqs = new Map<number, PendingRequest>();
		const activeBulk = new Map<number, ActiveBulk>();
		const earlyBulk = new Map<number, { frames: Array<{ flags: number; payload: Uint8Array }>; bytes: number }>();
		const outgoingUploads = new Map<number, { credit: number; wake?: () => void }>();
		let eventSub: ActiveEventSub | undefined;

		const sendControl = (msg: Record<string, unknown>) => {
			if (closed) throw new Error("native access connection is closed");
			const frame = encodeControlFrame(msg);
			void transport.control.write(frame).catch(() => close());
		};

		const failAll = (err: Error) => {
			if (!settled) {
				settled = true;
				reject(err);
			}
			for (const p of pendingPings.values()) p.reject(err);
			pendingPings.clear();
			for (const r of pendingReqs.values()) r.reject(err);
			pendingReqs.clear();
			activeBulk.clear();
			earlyBulk.clear();
			for (const st of outgoingUploads.values()) {
				const wake = st.wake;
				st.wake = undefined;
				wake?.();
			}
			outgoingUploads.clear();
			const sub = eventSub;
			eventSub = undefined;
			sub?.stop();
		};

		const close = (err?: Error) => {
			if (closed) return;
			closed = true;
			clearTimeout(handshakeTimer);
			if (pingTimer !== undefined) {
				clearTimeout(pingTimer);
				pingTimer = undefined;
			}
			failAll(err ?? new Error("native access connection closed"));
			try {
				transport.close();
			} catch {}
			resolveClosed();
		};

		const handshakeTimer = setTimeout(() => {
			close(new Error(`The connection handshake did not finish within ${Math.round(handshakeMs / 1000)} seconds. Check that the computer is online and try again.`));
		}, handshakeMs);

		void transport.control.ended.then((reason) => {
			if (closed) return;
			if (!settled) return close(reason ?? new Error("The connection to the computer closed before authentication finished."));
			close(reason);
		});

		const deliverBulk = (streamId: number, flags: number, payload: Uint8Array) => {
			const st = activeBulk.get(streamId);
			if (!st) {
				if (earlyBulk.size < MAX_INFLIGHT) {
					let q = earlyBulk.get(streamId);
					if (!q) {
						q = { frames: [], bytes: 0 };
						earlyBulk.set(streamId, q);
					}
					if (q.bytes + payload.length <= MEDIA_MAX) {
						q.frames.push({ flags, payload: payload.slice() });
						q.bytes += payload.length;
					}
				}
				return;
			}
			if (flags === BULK_DATA) {
				if (payload.length) {
					if (st.size + payload.length > st.max) {
						activeBulk.delete(streamId);
						const pending = pendingReqs.get(st.reqId);
						if (pending) {
							pendingReqs.delete(st.reqId);
							try {
								sendControl({ t: "cancel", id: st.reqId });
							} catch {}
							pending.reject(st.tooLarge());
						}
						return;
					}
					st.chunks.push(payload.slice());
					st.size += payload.length;
					st.unacked += payload.length;
					if (st.unacked >= BULK_ACK_STEP) {
						const ack = st.unacked;
						st.unacked = 0;
						queueMicrotask(() => {
							if (!closed) {
								try {
									sendControl({ t: "bulk_ack", stream: streamId, bytes: ack });
								} catch {}
							}
						});
					}
				}
			} else if (flags === BULK_END) {
				activeBulk.delete(streamId);
				const pending = pendingReqs.get(st.reqId);
				if (pending) {
					pendingReqs.delete(st.reqId);
					pending.resolve({
						status: st.status,
						type: st.type,
						encoding: st.encoding,
						headers: st.headers,
						body: concatBytes(st.chunks, st.size),
					});
				}
			} else if (flags === BULK_ERROR) {
				activeBulk.delete(streamId);
				const pending = pendingReqs.get(st.reqId);
				if (pending) {
					pendingReqs.delete(st.reqId);
					pending.reject(new Error(decoder.decode(payload) || "bulk stream error"));
				}
			}
		};

		transport.bulk.onMessage((frame) => {
			if (closed) return;
			lastRxAt = Date.now();
			const decoded = decodeBulkFrame(frame);
			if (!decoded) return;
			deliverBulk(decoded.streamId, decoded.flags, decoded.payload);
		});

		const ping = (timeoutMs = PING_TIMEOUT_MS): Promise<number> =>
			new Promise<number>((res, rej) => {
				if (closed) return rej(new Error("native access connection closed"));
				const id = nextId++;
				const started = Date.now();
				const timer = setTimeout(() => {
					if (pendingPings.delete(id)) rej(new Error("ping timed out"));
				}, timeoutMs);
				pendingPings.set(id, {
					started,
					resolve: (ms) => {
						clearTimeout(timer);
						res(ms);
					},
					reject: (err) => {
						clearTimeout(timer);
						rej(err);
					},
				});
				try {
					sendControl({ t: "ping", id });
				} catch (e) {
					clearTimeout(timer);
					pendingPings.delete(id);
					rej(e instanceof Error ? e : new Error(String(e)));
				}
			});

		const schedulePing = (delayMs = pingIntervalMs) => {
			if (closed || paused || pingIntervalMs <= 0 || pingTimer) return;
			pingTimer = setTimeout(() => {
				pingTimer = undefined;
				if (closed || paused) return;
				const sinceRx = Date.now() - lastRxAt;
				if (missedPings === 0 && sinceRx >= 0 && sinceRx < pingIntervalMs) {
					schedulePing(Math.max(50, pingIntervalMs - sinceRx));
					return;
				}
				const rxBefore = lastRxAt;
				void ping(pingTimeoutMs).then(
					() => {
						missedPings = 0;
						schedulePing();
					},
					() => {
						if (closed) return;
						if (paused || lastRxAt !== rxBefore) {
							missedPings = 0;
							if (!paused) schedulePing();
							return;
						}
						missedPings += 1;
						if (missedPings >= PING_MAX_MISSES) close(new Error("native access heartbeat timed out"));
						else schedulePing(0);
					},
				);
			}, delayMs);
			(pingTimer as { unref?: () => void }).unref?.();
		};

		const setPaused = (value: boolean) => {
			if (paused === value) return;
			paused = value;
			missedPings = 0;
			if (value) {
				clearTimeout(pingTimer);
				pingTimer = undefined;
			} else if (settled && !closed) {
				schedulePing();
			}
		};

		const request = (req: NativeRequestOptions): Promise<NativeRawResponse> =>
			new Promise<NativeRawResponse>((res, rej) => {
				if (closed) return rej(new Error("native access connection closed"));

				let rawBody: Uint8Array<ArrayBuffer> | undefined;
				if (req.body !== undefined) {
					try {
						rawBody = encoder.encode(JSON.stringify(req.body));
					} catch (e) {
						return rej(e instanceof Error ? e : new Error(String(e)));
					}
				}

				const id = nextId++;
				const max = req.max ?? MEDIA_MAX;
				const tooLarge = req.tooLarge ?? (() => new Error("the daemon sent too much data"));
				let done = false;
				let timer: ReturnType<typeof setTimeout> | undefined;
				let uploadWake: (() => void) | undefined;

				const finish = (err?: Error, value?: NativeRawResponse) => {
					if (done) return;
					done = true;
					if (timer !== undefined) {
						clearTimeout(timer);
						timer = undefined;
					}
					const entry = pendingReqs.get(id);
					pendingReqs.delete(id);
					if (entry?.streamId !== undefined) activeBulk.delete(entry.streamId);
					if (err) {
						uploadWake?.();
						rej(err);
					} else {
						res(value!);
					}
				};

				const cancel = (err: Error) => {
					if (done) return;
					if (!closed) {
						try {
							sendControl({ t: "cancel", id });
						} catch {}
					}
					finish(err);
				};

				if (req.deadlineMs !== undefined) {
					const ms = req.deadlineMs;
					timer = setTimeout(() => cancel(new NoAnswer(`nothing came back in ${Math.round(ms / 1000)} s`)), ms);
				}

				pendingReqs.set(id, {
					max,
					tooLarge,
					check: req.check,
					resolve: (v) => finish(undefined, v),
					reject: (e) => finish(e),
				});

				try {
					if (rawBody && rawBody.length > INLINE_LIMIT) {
						const bodyStream = nextUploadStream++;
						sendControl({
							t: "req",
							id,
							method: req.method,
							url: req.url,
							bodyStream,
							...(req.gzip ? { gzip: true } : {}),
							...(req.kind ? { kind: req.kind } : {}),
						});
						void (async () => {
							const creditState: { credit: number; wake?: () => void } = { credit: BULK_INITIAL_CREDIT };
							outgoingUploads.set(bodyStream, creditState);
							uploadWake = () => {
								const w = creditState.wake;
								creditState.wake = undefined;
								w?.();
							};
							try {
								for (let offset = 0; offset < rawBody.length; offset += BULK_CHUNK_MAX) {
									while (creditState.credit <= 0 && !closed && !done) {
										await new Promise<void>((r) => (creditState.wake = r));
									}
									if (closed || done) {
										if (!closed) await transport.bulk.send(encodeBulkFrame(bodyStream, BULK_ERROR, encoder.encode("cancelled"))).catch(() => {});
										return;
									}
									const slice = rawBody.subarray(offset, offset + BULK_CHUNK_MAX);
									creditState.credit -= slice.length;
									await transport.bulk.send(encodeBulkFrame(bodyStream, BULK_DATA, slice));
								}
								if (!closed && !done) await transport.bulk.send(encodeBulkFrame(bodyStream, BULK_END));
							} catch (e) {
								finish(e instanceof Error ? e : new Error(String(e)));
							} finally {
								outgoingUploads.delete(bodyStream);
							}
						})();
					} else {
						sendControl({
							t: "req",
							id,
							method: req.method,
							url: req.url,
							...(req.body !== undefined ? { body: req.body } : {}),
							...(req.gzip ? { gzip: true } : {}),
							...(req.kind ? { kind: req.kind } : {}),
						});
					}
				} catch (e) {
					finish(e instanceof Error ? e : new Error(String(e)));
				}
			});

		const client: NativeAccessClient = {
			get info() {
				return info;
			},
			async probe(timeoutMs = 2_500): Promise<boolean> {
				if (closed) return false;
				const rxBefore = lastRxAt;
				try {
					const reply = await request({ method: "GET", url: "/health", deadlineMs: timeoutMs });
					return reply.status >= 200 && reply.status <= 299;
				} catch {
					return !closed && lastRxAt !== rxBefore;
				}
			},
			setPaused,
			async call(method: string, url: string, body?: unknown, ms = CALL_MS): Promise<{ ok: boolean; status: number; data: any }> {
				if ((method !== "GET" && method !== "POST") || typeof url !== "string" || !daemonPath(url)) {
					return { ok: false, status: 400, data: { error: "not a call of the control API" } };
				}
				if (closed) return { ok: false, status: 0, data: { error: "pine does not answer (connection closed)" } };
				try {
					const reply = await request({ method, url, body, gzip: true, kind: "api", deadlineMs: ms, max: MEDIA_MAX });
					return await decodeCallResponse(reply.status, reply.type, reply.encoding, reply.body);
				} catch (e) {
					return callError(e);
				}
			},
			async media(target, max = MEDIA_MAX) {
				const reply = await request({
					method: "GET",
					url: target,
					kind: "media",
					max,
					tooLarge: () => mediaTooLarge(max),
					check: (head) => checkMediaHead(head.status, head.type, head.length ?? Number(head.headers["content-length"]), max),
				});
				return { type: reply.type, bytes: reply.body };
			},
			async download(target, body, max = MEDIA_MAX) {
				const tooLarge = () => downloadTooLarge(max);
				const reply = await request({
					method: "POST",
					url: target,
					body: body ?? {},
					kind: "download",
					max,
					tooLarge,
					check(head) {
						const len = head.length ?? Number(head.headers["content-length"]);
						if (Number.isFinite(len) && len > max) throw tooLarge();
					},
				});
				return decodeDownloadResponse(reply.status, reply.type, reply.body, reply.headers["content-disposition"]);
			},
			events(signal, on) {
				if (signal.aborted || closed) return;
				let down = 0;
				let lastId = on.after;
				let retryTimer: ReturnType<typeof setTimeout> | undefined;
				let stopped = false;

				const subscribeNow = () => {
					if (stopped || signal.aborted || closed) return;
					try {
						sendControl({ t: "sub", ...(lastId !== undefined ? { after: lastId } : {}) });
					} catch {
						sub.end();
					}
				};

				const sub: ActiveEventSub = {
					signal,
					open() {
						if (stopped || signal.aborted) return;
						down = 0;
						on.connection(true);
					},
					events(batch, nextLastId) {
						if (stopped || signal.aborted) return;
						if (typeof nextLastId === "number" && Number.isFinite(nextLastId) && nextLastId >= 0) {
							lastId = Math.floor(nextLastId);
							on.onLastId?.(lastId);
						}
						if (batch.length) on.batch(batch);
					},
					gap() {
						if (stopped || signal.aborted) return;
						on.connection(false);
						on.connection(true);
					},
					end() {
						if (stopped || signal.aborted) return;
						on.connection(false);
						if (on.lost?.(++down)) {
							stopped = true;
							return;
						}
						clearTimeout(retryTimer);
						retryTimer = setTimeout(() => {
							retryTimer = undefined;
							subscribeNow();
						}, 1000);
					},
					stop() {
						if (stopped) return;
						stopped = true;
						clearTimeout(retryTimer);
						retryTimer = undefined;
						if (!signal.aborted) on.connection(false);
					},
				};

				eventSub?.stop();
				eventSub = sub;
				signal.addEventListener(
					"abort",
					() => {
						if (stopped) return;
						stopped = true;
						clearTimeout(retryTimer);
						retryTimer = undefined;
						if (eventSub === sub) eventSub = undefined;
						if (!closed) {
							try {
								sendControl({ t: "unsub" });
							} catch {}
						}
					},
					{ once: true },
				);
				subscribeNow();
			},
			close: () => close(),
			closed: closedPromise,
		};

		// Serialize async WebCrypto handshake steps in arrival order before `settled` becomes true.
		let handshakeQueue = Promise.resolve();
		let handshakePending = 0;
		const handleHandshakeFrame = async (msg: Record<string, unknown>) => {
			if (closed || settled) return;
			const t = msg.t;
			if (t === "hello") {
				if (hostBlob) return close(new Error("unexpected hello frame"));
				const verified = await verifyHello(msg, options.machineId, expectedFp, false);
				if (closed) return;
				({ hostBlob, hostNonce, seenFp } = verified);
				const myBlob = await exportPublicKeyBlob(options.key.publicKey);
				const myId = await blobKeyId(myBlob);
				if (closed) return;
				clientId = myId;
				clientNonce = randomNonce();
				const sig = await signEd25519(options.key.privateKey, clientTranscript(options.machineId, myId, clientNonce, hostNonce));
				if (closed) return;
				try {
					sendControl({ t: "auth", key: base64(myBlob), nonce: clientNonce, sig: base64UrlEncode(sig) });
				} catch (e) {
					close(e instanceof Error ? e : new Error(String(e)));
				}
				return;
			}
			if (t === "auth_err") {
				const errText = typeof msg.error === "string" && msg.error ? msg.error : "authentication refused";
				if (/daemon|pine service/i.test(errText)) return close(new Error(errText));
				return close(new SshRefused("not-authorized", errText));
			}
			if (t === "ready") {
				if (!hostBlob || !hostNonce || !clientId || !clientNonce || typeof msg.sig !== "string") {
					return close(new Error("unexpected ready frame"));
				}
				const hostSig = base64UrlDecode(msg.sig);
				if (!hostSig) return close(new SshRefused("host-key", "invalid host signature", seenFp));
				const valid = await verifyEd25519Blob(hostBlob, hostTranscript(options.machineId, clientId, hostNonce, clientNonce), hostSig);
				if (closed) return;
				if (!valid) return close(new SshRefused("host-key", "invalid host signature", seenFp));
				clearTimeout(handshakeTimer);
				const rawInfo = msg.info && typeof msg.info === "object" && !Array.isArray(msg.info) ? (msg.info as Record<string, unknown>) : {};
				info = {
					...(typeof rawInfo.mode === "string" ? { mode: rawInfo.mode } : {}),
					...(typeof rawInfo.home === "string" ? { home: rawInfo.home } : {}),
					...(typeof rawInfo.version === "string" ? { version: rawInfo.version } : {}),
					...(typeof rawInfo.started === "boolean" || typeof rawInfo.started === "string" ? { started: rawInfo.started } : {}),
				};
				settled = true;
				schedulePing();
				resolve(client);
				return;
			}
			close(new Error(`unexpected handshake message: ${String(t)}`));
		};

		const handleControlFrame = (msg: Record<string, unknown>) => {
			if (closed) return;
			lastRxAt = Date.now();
			const t = msg.t;
			if (t === "pong" && typeof msg.id === "number") {
				const p = pendingPings.get(msg.id);
				if (p) {
					pendingPings.delete(msg.id);
					p.resolve(Date.now() - p.started);
				}
			} else if (t === "res" && typeof msg.id === "number") {
				const pending = pendingReqs.get(msg.id);
				if (!pending) return;
				const status = typeof msg.status === "number" ? msg.status : 500;
				const type = typeof msg.type === "string" ? msg.type : "application/octet-stream";
				const encoding = typeof msg.encoding === "string" ? msg.encoding : undefined;
				const headers = parseHeaders(msg.headers);
				const body =
					typeof msg.text === "string"
						? encoder.encode(msg.text)
						: typeof msg.b64 === "string"
							? (base64Decode(msg.b64) ?? new Uint8Array(0))
							: new Uint8Array(0);
				if (body.length > pending.max) {
					pending.reject(pending.tooLarge());
					return;
				}
				try {
					pending.check?.({ status, type, encoding, length: body.length, headers });
				} catch (e) {
					pending.reject(e instanceof Error ? e : new Error(String(e)));
					return;
				}
				pending.resolve({ status, type, encoding, headers, body });
			} else if (t === "bulk_ack" && typeof msg.stream === "number" && typeof msg.bytes === "number" && msg.bytes > 0) {
				const st = outgoingUploads.get(msg.stream);
				if (st) {
					st.credit += Math.min(msg.bytes, MAX_CREDIT_GRANT);
					const wake = st.wake;
					st.wake = undefined;
					wake?.();
				}
			} else if (t === "res_head" && typeof msg.id === "number" && typeof msg.stream === "number") {
				const pending = pendingReqs.get(msg.id);
				if (!pending) {
					earlyBulk.delete(msg.stream);
					return;
				}
				const status = typeof msg.status === "number" ? msg.status : 200;
				const type = typeof msg.type === "string" ? msg.type : "application/octet-stream";
				const encoding = typeof msg.encoding === "string" ? msg.encoding : undefined;
				const length = typeof msg.length === "number" && Number.isFinite(msg.length) && msg.length >= 0 ? msg.length : undefined;
				const headers = parseHeaders(msg.headers);
				try {
					if (length !== undefined && length > pending.max) throw pending.tooLarge();
					pending.check?.({ status, type, encoding, length, headers });
				} catch (e) {
					earlyBulk.delete(msg.stream);
					try {
						sendControl({ t: "cancel", id: msg.id });
					} catch {}
					pending.reject(e instanceof Error ? e : new Error(String(e)));
					return;
				}
				pending.streamId = msg.stream;
				activeBulk.set(msg.stream, {
					reqId: msg.id,
					status,
					type,
					encoding,
					headers,
					chunks: [],
					size: 0,
					unacked: 0,
					max: pending.max,
					tooLarge: pending.tooLarge,
				});
				const queued = earlyBulk.get(msg.stream);
				if (queued) {
					earlyBulk.delete(msg.stream);
					for (const item of queued.frames) {
						if (!activeBulk.has(msg.stream)) break;
						deliverBulk(msg.stream, item.flags, item.payload);
					}
				}
			} else if (t === "ev_open") {
				eventSub?.open();
			} else if (t === "ev_gap") {
				eventSub?.gap();
			} else if (t === "ev" && Array.isArray(msg.events)) {
				eventSub?.events(msg.events, typeof msg.lastId === "number" ? msg.lastId : undefined);
			} else if (t === "ev_end") {
				eventSub?.end();
			}
		};

		const reader = new ControlFrameReader(
			(msg) => {
				if (closed) return;
				if (!settled || handshakePending > 0) {
					handshakePending++;
					handshakeQueue = handshakeQueue
						.then(() => (settled ? handleControlFrame(msg) : handleHandshakeFrame(msg)))
						.catch((e) => close(e instanceof Error ? e : new Error(String(e))))
						.finally(() => {
							handshakePending--;
						});
				} else {
					handleControlFrame(msg);
				}
			},
			(err) => close(err),
		);

		transport.control.onData((bytes) => reader.push(bytes));
	});
}

/** Thrown by `pairNativeAccess` when the peer channel closed before `hello` arrived (one-time code unused). */
export class PairDroppedBeforeHello extends Error {
	constructor() {
		super("The connection to the computer closed before pairing started.");
		this.name = "PairDroppedBeforeHello";
	}
}

export type NativePairOptions = {
	open: OpenNativeStream;
	machineId: string;
	hostFingerprint?: string;
	secret: string;
	name: string;
	key: CryptoKeyPair;
	onCode?: (code: string, computer?: string) => void;
	signal?: AbortSignal;
	timeoutMs?: number;
};

/**
 * Runs one native pairing exchange over `pine-control` (`hello` -> `pair` -> `pair_code` -> `pair_end`).
 * Verifies the host's pinned Ed25519 key (`machineId`) before sending anything, and verifies the
 * host's signature on `pair_code`. Throws `SshRefused("host-key")` on impostor, and
 * `PairDroppedBeforeHello` if the channel ended before `hello` so the caller can retry once.
 */
export async function pairNativeAccess(options: NativePairOptions): Promise<PairAnswer> {
	if (options.signal?.aborted) return { ok: false, reason: "expired" };
	const transport = await options.open();
	if (options.signal?.aborted) {
		transport.close();
		return { ok: false, reason: "expired" };
	}
	const clientBlob = await exportPublicKeyBlob(options.key.publicKey);
	const clientId = await blobKeyId(clientBlob);
	const clientNonce = randomNonce();
	const expectedFp = options.hostFingerprint ?? pairedFingerprint(options.machineId);
	const handshakeMs = options.timeoutMs ?? AUTH_TIMEOUT_MS;

	return new Promise<PairAnswer>((resolve, reject) => {
		let done = false;
		let sawHello = false;
		let hostBlob: Uint8Array | undefined;
		let hostNonce: string | undefined;
		let hostSeenFp: string | undefined;
		let queue = Promise.resolve();

		const finish = (outcome: PairAnswer | Error) => {
			if (done) return;
			done = true;
			clearTimeout(handshakeTimer);
			options.signal?.removeEventListener("abort", onAbort);
			try {
				transport.close();
			} catch {}
			if (outcome instanceof Error) reject(outcome);
			else resolve(outcome);
		};

		const onAbort = () => finish({ ok: false, reason: "expired" });
		options.signal?.addEventListener("abort", onAbort, { once: true });

		const handshakeTimer = setTimeout(() => {
			finish(sawHello ? { ok: false, reason: "expired" } : new PairDroppedBeforeHello());
		}, handshakeMs);

		void transport.control.ended.then(() => {
			if (done) return;
			finish(sawHello ? { ok: false, reason: "expired" } : new PairDroppedBeforeHello());
		});

		const handleFrame = async (msg: Record<string, unknown>) => {
			if (done) return;
			const t = msg.t;
			if (t === "hello" && !sawHello) {
				sawHello = true;
				const verified = await verifyHello(msg, options.machineId, expectedFp, true);
				if (done) return;
				hostBlob = verified.hostBlob;
				hostNonce = verified.hostNonce;
				hostSeenFp = verified.seenFp;
				const sig = await signEd25519(
					options.key.privateKey,
					pairTranscript(options.machineId, clientId, "code", options.secret, clientNonce, hostNonce),
				);
				if (done) return;
				await transport.control.write(
					encodeControlFrame({
						t: "pair",
						mode: "code",
						secret: options.secret,
						key: base64(clientBlob),
						nonce: clientNonce,
						name: cleanName(options.name),
						sig: base64UrlEncode(sig),
					}),
				);
				return;
			}
			if (t === "pair_code") {
				if (!hostBlob || !hostNonce || typeof msg.code !== "string" || !/^\d{4}$/.test(msg.code) || typeof msg.sig !== "string") {
					return finish(new SshRefused("host-key", "Malformed pairing confirmation from computer.", hostSeenFp));
				}
				const hostSig = base64UrlDecode(msg.sig);
				if (!hostSig) {
					return finish(new SshRefused("host-key", "Malformed host signature in pairing confirmation.", hostSeenFp));
				}
				const ok = await verifyEd25519Blob(hostBlob, hostPairTranscript(options.machineId, clientId, hostNonce, clientNonce), hostSig);
				if (done) return;
				if (!ok) {
					return finish(new SshRefused("host-key", "Computer failed to prove possession of its host key.", hostSeenFp));
				}
				clearTimeout(handshakeTimer);
				const computer = (typeof msg.computer === "string" && cleanName(msg.computer)) || undefined;
				options.onCode?.(msg.code, computer);
				return;
			}
			if (t === "pair_end") {
				if (msg.ok === true) {
					return finish({ ok: true, name: cleanName(typeof msg.name === "string" ? msg.name : "") || YOUR_COMPUTER });
				}
				return finish({ ok: false, reason: msg.reason === "refused" ? "refused" : "expired" });
			}
		};

		const reader = new ControlFrameReader(
			(msg) => {
				if (done) return;
				queue = queue.then(() => handleFrame(msg)).catch((e) => finish(e instanceof Error ? e : new Error(String(e))));
			},
			() => finish(sawHello ? { ok: false, reason: "expired" } : new PairDroppedBeforeHello()),
		);
		transport.control.onData((bytes) => reader.push(bytes));
	});
}
