// Test-only Node client and HTTP SSE event-stream backend wrapper for `pine-access-v2`.
import { randomBytes, sign as cryptoSign } from "node:crypto";
import http from "node:http";
import type { Duplex } from "node:stream";
import {
	AUTH_TIMEOUT_MS,
	httpDaemonBackend,
	type NativeBackend,
	type NativeEventHandlers,
	verifyEd25519Blob,
} from "../../../src/access/native.ts";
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
	type NativePairMode,
	clientTranscript,
	decodeBulkFrame,
	encodeBulkFrame,
	encodeControlFrame,
	hostPairTranscript,
	hostTranscript,
	pairTranscript,
	parseEd25519Blob,
} from "../../../src/access/native-codec.ts";
import type { BulkChannel } from "../../../src/access/peer.ts";
import { keyId, newEd25519Key, parseOpenSshEd25519 } from "../../../src/access/store.ts";

const EVENT_BATCH_MS = 12;

/**
 * Wraps `httpDaemonBackend` with a loopback HTTP SSE `/events/stream` subscriber for tests that
 * exercise event streaming without running an in-process `Bus`.
 */
export function httpSseDaemonBackend(daemon: () => Promise<string>): NativeBackend {
	const base = httpDaemonBackend(daemon);
	return {
		info: () => base.info(),
		request: (req) => base.request(req),
		subscribe(after, handlers) {
			let closed = false;
			let activeReq: http.ClientRequest | undefined;
			let activeRes: http.IncomingMessage | undefined;
			let batch: unknown[] = [];
			let batchLastId: number | undefined;
			let flushTimer: ReturnType<typeof setTimeout> | undefined;

			const flush = () => {
				if (flushTimer) {
					clearTimeout(flushTimer);
					flushTimer = undefined;
				}
				if (!batch.length || closed) return;
				const out = batch;
				const last = batchLastId;
				batch = [];
				handlers.events(out, last);
			};

			const finish = () => {
				if (closed) return;
				flush();
				closed = true;
				handlers.end();
			};

			void Promise.resolve()
				.then(() => daemon())
				.then(
					(line) => {
						if (closed) return;
						const said = JSON.parse(line.replace(/\r?\n$/, "")) as { base?: string; token?: string };
						if (!said.base || !said.token) return finish();
						const u = new URL(said.base);
						const headers: Record<string, string> = {
							authorization: `Bearer ${said.token}`,
							accept: "text/event-stream",
						};
						if (after !== undefined && Number.isFinite(after) && after >= 0) {
							headers["last-event-id"] = String(Math.floor(after));
						}
						const hreq = http.request(
							{
								hostname: u.hostname,
								port: Number(u.port || (u.protocol === "https:" ? 443 : 80)),
								path: "/events/stream?topic=%23&ids=1",
								method: "GET",
								headers,
							},
							(res) => {
								if (closed || (res.statusCode ?? 500) < 200 || (res.statusCode ?? 500) >= 300) {
									res.resume();
									finish();
									return;
								}
								activeRes = res;
								handlers.open();
								res.setEncoding("utf8");
								let rest = "";
								let currentId: number | undefined;
								res.on("data", (chunk: string) => {
									if (closed) return;
									rest += chunk;
									let nl: number;
									while ((nl = rest.indexOf("\n")) !== -1) {
										const row = rest.slice(0, nl).replace(/\r$/, "");
										rest = rest.slice(nl + 1);
										if (!row) {
											currentId = undefined;
											continue;
										}
										if (row === ": gap") {
											flush();
											handlers.gap();
											continue;
										}
										if (row.startsWith(":")) continue;
										if (row.startsWith("id:")) {
											const n = Number(row.slice(3).trim());
											if (Number.isFinite(n) && n >= 0) currentId = n;
											continue;
										}
										if (row.startsWith("data:")) {
											try {
												batch.push(JSON.parse(row.slice(5).trim()));
												if (currentId !== undefined) batchLastId = currentId;
												if (!flushTimer) flushTimer = setTimeout(flush, EVENT_BATCH_MS);
											} catch {
												// ignore malformed event line
											}
										}
									}
								});
								res.on("end", finish);
								res.on("close", finish);
								res.on("error", finish);
							},
						);
						activeReq = hreq;
						hreq.on("error", finish);
						hreq.end();
					},
					() => finish(),
				);

			return () => {
				if (closed) return;
				closed = true;
				if (flushTimer) {
					clearTimeout(flushTimer);
					flushTimer = undefined;
				}
				batch = [];
				try {
					activeRes?.destroy();
				} catch {}
				try {
					activeReq?.destroy();
				} catch {}
			};
		},
	};
}

export interface NativeClientKey {
	publicBlob: Buffer;
	sign(data: Uint8Array): Buffer;
}

/** Generates a fresh Ed25519 `NativeClientKey` (for tests and stand-ins). */
export function newNativeClientKey(): NativeClientKey {
	const { privateKey, publicBlob } = parseOpenSshEd25519(newEd25519Key().private);
	return {
		publicBlob,
		sign: (data) => cryptoSign(null, data, privateKey),
	};
}

export interface NativeClientResponse {
	status: number;
	type: string;
	encoding?: string;
	headers: Record<string, string>;
	body: Buffer;
	/** True when the body arrived over `pine-bulk` rather than inline on `pine-control`. */
	viaBulk: boolean;
}

export interface NativeAccessClient {
	info: NativeInfo;
	ping(timeoutMs?: number): Promise<number>;
	request(req: { method: "GET" | "POST" | "HEAD"; url: string; body?: unknown; gzip?: boolean; kind?: "api" | "media" | "download"; range?: string; signal?: AbortSignal }): Promise<NativeClientResponse>;
	subscribe(after: number | undefined, handlers: NativeEventHandlers): () => void;
	close(): void;
	closed: Promise<void>;
}

/** Authenticates and opens a `pine-access-v2` client session over `pine-control` + `pine-bulk`. */
export function connectNativeAccess(
	control: Duplex,
	bulk: BulkChannel,
	options: { machineId: string; key: NativeClientKey; timeoutMs?: number },
): Promise<NativeAccessClient> {
	return new Promise<NativeAccessClient>((resolve, reject) => {
		let closed = false;
		let settled = false;
		let nextId = 1;
		let nextUploadStream = 1;
		let hostBlob: Buffer | undefined;
		let hostNonce: string | undefined;
		const clientNonce = randomBytes(32).toString("base64url");
		const clientId = keyId(options.key.publicBlob);

		let resolveClosed!: () => void;
		const closedPromise = new Promise<void>((r) => (resolveClosed = r));

		const pendingPings = new Map<number, { started: number; resolve: (ms: number) => void; reject: (e: Error) => void }>();
		const pendingReqs = new Map<number, { resolve: (r: NativeClientResponse) => void; reject: (e: Error) => void }>();
		const activeBulk = new Map<number, { reqId: number; status: number; type: string; encoding?: string; headers: Record<string, string>; chunks: Buffer[]; unacked: number }>();
		const earlyBulk = new Map<number, Array<{ flags: number; payload: Buffer }>>();
		const outgoingUploads = new Map<number, { credit: number; wake?: () => void }>();
		let eventHandlers: NativeEventHandlers | undefined;

		const send = (msg: Record<string, unknown>) => {
			if (closed || control.destroyed) throw new Error("native access connection is closed");
			control.write(encodeControlFrame(msg));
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
		};

		const close = (err?: Error) => {
			if (closed) return;
			closed = true;
			clearTimeout(handshakeTimer);
			failAll(err ?? new Error("native access connection closed"));
			try {
				control.destroy();
			} catch {}
			try {
				bulk.close();
			} catch {}
			resolveClosed();
		};

		const handshakeTimer = setTimeout(() => close(new Error("native access handshake timed out")), options.timeoutMs ?? AUTH_TIMEOUT_MS);

		control.once("close", () => close());
		control.on("error", (e) => close(e instanceof Error ? e : new Error(String(e))));

		const deliverBulk = (streamId: number, flags: number, payload: Buffer) => {
			const st = activeBulk.get(streamId);
			if (!st) {
				if (earlyBulk.size < MAX_INFLIGHT) {
					let q = earlyBulk.get(streamId);
					if (!q) {
						q = [];
						earlyBulk.set(streamId, q);
					}
					q.push({ flags, payload: Buffer.from(payload) });
				}
				return;
			}
			if (flags === BULK_DATA) {
				if (payload.length) {
					st.chunks.push(Buffer.from(payload));
					st.unacked += payload.length;
					if (st.unacked >= BULK_ACK_STEP) {
						const ack = st.unacked;
						st.unacked = 0;
						try {
							send({ t: "bulk_ack", stream: streamId, bytes: ack });
						} catch {}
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
						body: Buffer.concat(st.chunks),
						viaBulk: true,
					});
				}
			} else if (flags === BULK_ERROR) {
				activeBulk.delete(streamId);
				const pending = pendingReqs.get(st.reqId);
				if (pending) {
					pendingReqs.delete(st.reqId);
					pending.reject(new Error(payload.toString("utf8") || "bulk stream error"));
				}
			}
		};

		bulk.onMessage((frame) => {
			const decoded = decodeBulkFrame(frame);
			if (!decoded) return;
			deliverBulk(decoded.streamId, decoded.flags, Buffer.from(decoded.payload.buffer, decoded.payload.byteOffset, decoded.payload.byteLength));
		});

		const client: NativeAccessClient = {
			info: {},
			ping(timeoutMs = 6_000) {
				return new Promise<number>((res, rej) => {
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
						reject: (e) => {
							clearTimeout(timer);
							rej(e);
						},
					});
					try {
						send({ t: "ping", id });
					} catch (e) {
						clearTimeout(timer);
						pendingPings.delete(id);
						rej(e instanceof Error ? e : new Error(String(e)));
					}
				});
			},
			request(req) {
				return new Promise<NativeClientResponse>((res, rej) => {
					if (closed) return rej(new Error("native access connection closed"));
					const id = nextId++;
					const onAbort = () => {
						if (pendingReqs.delete(id)) {
							try {
								send({ t: "cancel", id });
							} catch {}
							rej(new Error("request aborted"));
						}
					};
					req.signal?.addEventListener("abort", onAbort, { once: true });
					pendingReqs.set(id, {
						resolve: (r) => {
							req.signal?.removeEventListener("abort", onAbort);
							res(r);
						},
						reject: (e) => {
							req.signal?.removeEventListener("abort", onAbort);
							rej(e);
						},
					});
					try {
						const rawBody = req.body !== undefined ? Buffer.from(JSON.stringify(req.body), "utf8") : undefined;
						if (rawBody && rawBody.length > INLINE_LIMIT) {
							const bodyStream = nextUploadStream++;
							send({
								t: "req",
								id,
								method: req.method,
								url: req.url,
								bodyStream,
								...(req.gzip ? { gzip: true } : {}),
								...(req.kind ? { kind: req.kind } : {}),
								...(req.range ? { range: req.range } : {}),
							});
							void (async () => {
								const creditState: { credit: number; wake?: () => void } = { credit: BULK_INITIAL_CREDIT };
								outgoingUploads.set(bodyStream, creditState);
								const onUploadAbort = () => {
									const wake = creditState.wake;
									creditState.wake = undefined;
									wake?.();
								};
								req.signal?.addEventListener("abort", onUploadAbort, { once: true });
								try {
									for (let offset = 0; offset < rawBody.length; offset += BULK_CHUNK_MAX) {
										while (creditState.credit <= 0 && !closed && !req.signal?.aborted) {
											await new Promise<void>((resolve) => {
												creditState.wake = resolve;
											});
										}
										if (closed || req.signal?.aborted) {
											await bulk.send(encodeBulkFrame(bodyStream, BULK_ERROR, Buffer.from("cancelled"))).catch(() => {});
											return;
										}
										const slice = rawBody.subarray(offset, offset + BULK_CHUNK_MAX);
										creditState.credit -= slice.length;
										await bulk.send(encodeBulkFrame(bodyStream, BULK_DATA, slice));
									}
									await bulk.send(encodeBulkFrame(bodyStream, BULK_END));
								} catch (e) {
									if (pendingReqs.delete(id)) {
										req.signal?.removeEventListener("abort", onAbort);
										rej(e instanceof Error ? e : new Error(String(e)));
									}
								} finally {
									req.signal?.removeEventListener("abort", onUploadAbort);
									outgoingUploads.delete(bodyStream);
								}
							})();
						} else {
							send({
								t: "req",
								id,
								method: req.method,
								url: req.url,
								...(req.body !== undefined ? { body: req.body } : {}),
								...(req.gzip ? { gzip: true } : {}),
								...(req.kind ? { kind: req.kind } : {}),
								...(req.range ? { range: req.range } : {}),
							});
						}
					} catch (e) {
						req.signal?.removeEventListener("abort", onAbort);
						pendingReqs.delete(id);
						rej(e instanceof Error ? e : new Error(String(e)));
					}
				});
			},
			subscribe(after, handlers) {
				eventHandlers = handlers;
				send({ t: "sub", ...(after !== undefined ? { after } : {}) });
				return () => {
					if (eventHandlers === handlers) eventHandlers = undefined;
					if (!closed) {
						try {
							send({ t: "unsub" });
						} catch {}
					}
				};
			},
			close: () => close(),
			closed: closedPromise,
		};

		const clientReader = new ControlFrameReader(
			(msg) => {
				if (closed) return;
				const t = msg.t;
				if (!settled) {
					if (t === "hello") {
						if (msg.v !== NATIVE_PROTOCOL_VERSION || typeof msg.key !== "string" || typeof msg.nonce !== "string") {
							return close(new Error("unexpected hello frame"));
						}
						const blob = Buffer.from(msg.key, "base64");
						if (!parseEd25519Blob(blob) || keyId(blob) !== options.machineId) {
							return close(new Error("host key mismatch"));
						}
						hostBlob = blob;
						hostNonce = msg.nonce;
						const sig = options.key.sign(clientTranscript(options.machineId, clientId, clientNonce, hostNonce));
						try {
							send({ t: "auth", key: options.key.publicBlob.toString("base64"), nonce: clientNonce, sig: sig.toString("base64url") });
						} catch (e) {
							close(e instanceof Error ? e : new Error(String(e)));
						}
						return;
					}
					if (t === "auth_err") {
						return close(new Error(typeof msg.error === "string" ? msg.error : "authentication refused"));
					}
					if (t === "ready") {
						if (!hostBlob || !hostNonce || typeof msg.sig !== "string") {
							return close(new Error("unexpected ready frame"));
						}
						const hostSig = Buffer.from(msg.sig, "base64url");
						const expected = hostTranscript(options.machineId, clientId, hostNonce, clientNonce);
						if (!verifyEd25519Blob(hostBlob, expected, hostSig)) {
							return close(new Error("invalid host signature"));
						}
						clearTimeout(handshakeTimer);
						client.info = msg.info && typeof msg.info === "object" ? (msg.info as NativeInfo) : {};
						settled = true;
						resolve(client);
						return;
					}
					return close(new Error(`unexpected handshake message: ${String(t)}`));
				}

				if (t === "pong" && typeof msg.id === "number") {
					const p = pendingPings.get(msg.id);
					if (p) {
						pendingPings.delete(msg.id);
						p.resolve(Date.now() - p.started);
					}
				} else if (t === "res" && typeof msg.id === "number") {
					const r = pendingReqs.get(msg.id);
					if (r) {
						pendingReqs.delete(msg.id);
						const body = typeof msg.text === "string" ? Buffer.from(msg.text, "utf8") : typeof msg.b64 === "string" ? Buffer.from(msg.b64, "base64") : Buffer.alloc(0);
						r.resolve({
							status: typeof msg.status === "number" ? msg.status : 500,
							type: typeof msg.type === "string" ? msg.type : "application/octet-stream",
							encoding: typeof msg.encoding === "string" ? msg.encoding : undefined,
							headers: msg.headers && typeof msg.headers === "object" ? (msg.headers as Record<string, string>) : {},
							body,
							viaBulk: false,
						});
					}
				} else if (t === "bulk_ack" && typeof msg.stream === "number" && typeof msg.bytes === "number" && msg.bytes > 0) {
					const st = outgoingUploads.get(msg.stream);
					if (st) {
						st.credit += Math.min(msg.bytes, 4 * 1024 * 1024);
						const wake = st.wake;
						st.wake = undefined;
						wake?.();
					}
				} else if (t === "res_head" && typeof msg.id === "number" && typeof msg.stream === "number") {
					activeBulk.set(msg.stream, {
						reqId: msg.id,
						status: typeof msg.status === "number" ? msg.status : 200,
						type: typeof msg.type === "string" ? msg.type : "application/octet-stream",
						encoding: typeof msg.encoding === "string" ? msg.encoding : undefined,
						headers: msg.headers && typeof msg.headers === "object" ? (msg.headers as Record<string, string>) : {},
						chunks: [],
						unacked: 0,
					});
					const queued = earlyBulk.get(msg.stream);
					if (queued) {
						earlyBulk.delete(msg.stream);
						for (const item of queued) deliverBulk(msg.stream, item.flags, item.payload);
					}
				} else if (t === "ev_open") {
					eventHandlers?.open();
				} else if (t === "ev_gap") {
					eventHandlers?.gap();
				} else if (t === "ev" && Array.isArray(msg.events)) {
					eventHandlers?.events(msg.events, typeof msg.lastId === "number" ? msg.lastId : undefined);
				} else if (t === "ev_end") {
					eventHandlers?.end();
				}
			},
			(err) => close(err),
		);
		control.on("data", (chunk: Buffer) => clientReader.push(chunk));
	});
}

export interface NativePairClientOptions {
	machineId: string;
	mode: NativePairMode;
	secret: string;
	name: string;
	key: NativeClientKey;
	onCode?: (info: { code: string; computer?: string; service?: string }) => void;
	timeoutMs?: number;
	signal?: AbortSignal;
}

export type NativePairClientResult =
	| { ok: true; name: string }
	| { ok: false; reason: "refused" | "expired" | "not_let_in" | "impostor" | "closed" | "cancelled"; beforeHello?: boolean };

/** Runs one native pairing exchange over `pine-control` (`hello` -> `pair` -> `pair_code` -> `pair_end`). */
export function pairNativeAccess(control: Duplex, options: NativePairClientOptions): Promise<NativePairClientResult> {
	return new Promise<NativePairClientResult>((resolve) => {
		let done = false;
		let sawHello = false;
		let hostBlob: Buffer | undefined;
		let hostNonce: string | undefined;
		const clientNonce = randomBytes(32).toString("base64url");
		const clientId = keyId(options.key.publicBlob);

		const finish = (result: NativePairClientResult) => {
			if (done) return;
			done = true;
			clearTimeout(handshakeTimer);
			options.signal?.removeEventListener("abort", onAbort);
			try {
				control.destroy();
			} catch {}
			resolve(result);
		};

		const onAbort = () => finish({ ok: false, reason: "cancelled", ...(sawHello ? {} : { beforeHello: true }) });
		if (options.signal?.aborted) {
			finish({ ok: false, reason: "cancelled", beforeHello: true });
			return;
		}
		options.signal?.addEventListener("abort", onAbort, { once: true });

		const handshakeTimer = setTimeout(
			() => finish({ ok: false, reason: "closed", ...(sawHello ? {} : { beforeHello: true }) }),
			options.timeoutMs ?? AUTH_TIMEOUT_MS,
		);

		control.once("close", () => finish({ ok: false, reason: "closed", ...(sawHello ? {} : { beforeHello: true }) }));
		control.on("error", () => finish({ ok: false, reason: "closed", ...(sawHello ? {} : { beforeHello: true }) }));

		const reader = new ControlFrameReader(
			(msg) => {
				if (done) return;
				const t = msg.t;
				if (t === "hello" && !sawHello) {
					sawHello = true;
					if (msg.v !== NATIVE_PROTOCOL_VERSION || typeof msg.key !== "string" || typeof msg.nonce !== "string") {
						return finish({ ok: false, reason: "impostor" });
					}
					const blob = Buffer.from(msg.key, "base64");
					if (!parseEd25519Blob(blob) || keyId(blob) !== options.machineId) {
						return finish({ ok: false, reason: "impostor" });
					}
					hostBlob = blob;
					hostNonce = msg.nonce;
					const sig = options.key.sign(pairTranscript(options.machineId, clientId, options.mode, options.secret, clientNonce, hostNonce));
					try {
						control.write(
							encodeControlFrame({
								t: "pair",
								mode: options.mode,
								secret: options.secret,
								key: options.key.publicBlob.toString("base64"),
								nonce: clientNonce,
								name: options.name,
								sig: sig.toString("base64url"),
							}),
						);
					} catch {
						finish({ ok: false, reason: "closed" });
					}
					return;
				}
				if (t === "pair_code") {
					if (!hostBlob || !hostNonce || typeof msg.code !== "string" || typeof msg.sig !== "string") {
						return finish({ ok: false, reason: "impostor" });
					}
					const hostSig = Buffer.from(msg.sig, "base64url");
					if (!verifyEd25519Blob(hostBlob, hostPairTranscript(options.machineId, clientId, hostNonce, clientNonce), hostSig)) {
						return finish({ ok: false, reason: "impostor" });
					}
					clearTimeout(handshakeTimer);
					try {
						options.onCode?.({
							code: msg.code,
							computer: typeof msg.computer === "string" ? msg.computer : undefined,
							service: typeof msg.service === "string" ? msg.service : undefined,
						});
					} catch {
						return finish({ ok: false, reason: "cancelled" });
					}
					return;
				}
				if (t === "pair_end") {
					if (msg.ok === true) {
						return finish({ ok: true, name: typeof msg.name === "string" ? msg.name : "" });
					}
					const reason = msg.reason === "refused" || msg.reason === "expired" || msg.reason === "not_let_in" ? msg.reason : "refused";
					return finish({ ok: false, reason });
				}
			},
			() => finish({ ok: false, reason: "closed", ...(sawHello ? {} : { beforeHello: true }) }),
		);
		control.on("data", (chunk: Buffer) => reader.push(chunk));
	});
}
