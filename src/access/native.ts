// Native two-channel WebRTC access protocol (`pine-access-v2`, ADR 0014).
// Runs directly over WebRTC's DTLS-encrypted SCTP channels (`pine-control` + `pine-bulk`) without
// SSH-in-SCTP framing or double encryption. Mutual Ed25519 authentication binds the session to the
// existing host and paired device keys in `AccessStore`, and the daemon bearer token never leaves
// the host. No Electron and no ssh2 here, so it runs under plain Node and in the Pine daemon.
import { createPublicKey, randomBytes, verify } from "node:crypto";
import http from "node:http";
import type { Duplex } from "node:stream";
import { loopbackEnd } from "../remote.ts";
import type { Bus } from "../store.ts";
import type { PineEvent } from "../types.ts";
import {
	BULK_ACK_STEP,
	BULK_CHUNK_MAX,
	BULK_DATA,
	BULK_END,
	BULK_ERROR,
	BULK_INITIAL_CREDIT,
	ControlFrameReader,
	MAX_CONTROL_FRAME,
	MAX_INFLIGHT,
	NATIVE_PROTOCOL_VERSION,
	INLINE_LIMIT,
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
} from "./native-codec.ts";
import type { NativePairingHandler } from "./pairing.ts";
import type { BulkChannel } from "./peer.ts";
import { type AccessStore, keyId } from "./store.ts";

/** How long a peer connection has to authenticate or start pairing before being dropped. */
export const AUTH_TIMEOUT_MS = 20_000;
/** Maximum simultaneous live peer connections served by one host. */
export const MAX_CONNECTIONS = 8;

/** A session that began or ended, for a list that says "connected now". `tag` is what `accept` was handed. */
export interface SessionEvent {
	kind: "connected" | "left";
	id: string;
	at: Date;
	tag?: unknown;
}

const PEER_PREFIX = String.raw`(?:\/peers\/proxy\/[^/]+)?`;
const AGENT_PATH = String.raw`${PEER_PREFIX}\/agents\/[^/]+`;

/** Allowed media endpoints served over `pine-bulk` (never SVG). */
const MEDIA = [
	new RegExp(`^${PEER_PREFIX}\\/media\\/tool\\/[^/]+$`),
	new RegExp(`^${PEER_PREFIX}\\/media\\/share\\/[A-Za-z0-9_-]{8,64}\\.[a-z0-9]{2,5}$`),
	new RegExp(`^${PEER_PREFIX}\\/shares\\/remote\\/[^/]+\\/media$`),
	new RegExp(`^${PEER_PREFIX}\\/tasks\\/\\d+\\/images\\/\\d+$`),
	new RegExp(`^${AGENT_PATH}\\/image$`),
	new RegExp(`^${AGENT_PATH}\\/browser\\/frame$`),
	new RegExp(`^${AGENT_PATH}\\/computer\\/frame$`),
	new RegExp(`^${AGENT_PATH}\\/design\\/asset$`),
	/^\/home\/media$/,
];

const DOWNLOAD = [
	new RegExp(`^${AGENT_PATH}\\/view\\/download$`),
	new RegExp(`^${AGENT_PATH}\\/design\\/export$`),
	/^\/home\/download$/,
];

const isDownloadPath = (url: unknown): url is string =>
	typeof url === "string" && url.length <= 4096 && !/[\s\0-\x1f\x7f?#]/.test(url) && !/(?:^|\/)\.\.(?:\/|$)/.test(url) && DOWNLOAD.some((r) => r.test(url));

/** Maximum client-to-host request body size streamed over `pine-bulk` (64 MiB). */
const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
/** Event batching window (ms) on the host before pushing an `ev` frame. */
const EVENT_BATCH_MS = 12;
/** Maximum event batch JSON size emitted on `pine-control`. */
const MAX_EVENT_FRAME = 128 * 1024;
/** Allowed HTTP methods accepted from clients. */
const METHODS = new Set(["GET", "POST", "HEAD"]);

// ASN.1 SubjectPublicKeyInfo prefix for a 32-byte raw Ed25519 public key (RFC 8410).
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** Verifies a raw 64-byte Ed25519 signature against a 51-byte `ssh-ed25519` public key blob. */
export function verifyEd25519Blob(blob: Uint8Array, data: Uint8Array, sig: Uint8Array): boolean {
	const raw = parseEd25519Blob(blob);
	if (!raw || sig.length !== 64) return false;
	try {
		const pub = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
		return verify(null, data, pub, sig);
	} catch {
		return false;
	}
}

export interface NativeRequest {
	method: "GET" | "POST" | "HEAD";
	url: string;
	body?: unknown;
	/** Pre-serialized UTF-8 JSON body received over `pine-bulk` (`bodyStream`). */
	rawBody?: Buffer;
	gzip?: boolean;
	kind?: "api" | "media" | "download";
	range?: string;
	signal: AbortSignal;
}

export interface NativeResponse {
	status: number;
	type: string;
	encoding?: string;
	headers?: Record<string, string>;
	/** Set when the full response body is already materialized in memory. */
	body?: Buffer;
	/** Set when streaming larger bodies (or media/download) chunk by chunk. */
	stream?: AsyncIterable<Buffer | Uint8Array>;
	length?: number;
}

export interface NativeEventHandlers {
	open(): void;
	events(batch: unknown[], lastId?: number): void;
	gap(): void;
	end(): void;
}

/** Backend interface executed on the host on behalf of an authenticated paired device. */
export interface NativeBackend {
	info(): Promise<NativeInfo>;
	request(req: NativeRequest): Promise<NativeResponse>;
	subscribe?(after: number | undefined, handlers: NativeEventHandlers): () => void;
}

interface ParsedDaemon {
	host: string;
	port: number;
	token: string;
	info: NativeInfo;
}

function parseServiceLine(text: string): ParsedDaemon {
	const line = text.replace(/\r?\n$/, "");
	if (line.includes("\n")) throw new Error("pine service answered more than one line.");
	const said = JSON.parse(line) as Record<string, unknown>;
	if (typeof said?.error === "string") throw new Error(said.error);
	const end = loopbackEnd(String(said?.base));
	const colon = end.lastIndexOf(":");
	const host = end.slice(0, colon).replace(/^\[(.*)\]$/, "$1");
	const port = Number(end.slice(colon + 1));
	const token = typeof said?.token === "string" ? said.token : "";
	if (!token) throw new Error("pine service line missing token.");
	const info: NativeInfo = {};
	if (typeof said.mode === "string") info.mode = said.mode;
	if (typeof said.home === "string") info.home = said.home;
	if (typeof said.version === "string") info.version = said.version;
	if (typeof said.started === "boolean" || typeof said.started === "string") info.started = said.started;
	return { host, port, token, info };
}

function validPath(url: unknown): url is string {
	return typeof url === "string" && url.length > 0 && url.length <= 8192 && url.startsWith("/") && !url.startsWith("//") && !/[\r\n\0]/.test(url);
}

/**
 * HTTP loopback backend for `createNativeAccessServer`: talks directly to the local Pine daemon
 * over `node:http` (preserving raw `Content-Encoding: gzip` without decompress/recompress) while
 * keeping the daemon's bearer token strictly on the host.
 */
export function httpDaemonBackend(daemon: () => Promise<string>): NativeBackend {
	let asking: Promise<ParsedDaemon> | undefined;
	const getDaemon = (): Promise<ParsedDaemon> => {
		if (asking) return asking;
		asking = Promise.resolve()
			.then(() => daemon())
			.then(parseServiceLine)
			.finally(() => void (asking = undefined));
		return asking;
	};

	return {
		async info() {
			return (await getDaemon()).info;
		},

		async request(req) {
			if (!validPath(req.url)) {
				return { status: 400, type: "application/json", body: Buffer.from(JSON.stringify({ error: "not a valid path" })) };
			}
			const kind = req.kind ?? "api";
			let parsedUrl: URL;
			try {
				parsedUrl = new URL(req.url, "http://pine.local");
			} catch {
				return { status: 400, type: "application/json", body: Buffer.from(JSON.stringify({ error: "malformed path" })) };
			}
			const pathname = parsedUrl.pathname;

			if (kind === "media") {
				if ((req.method !== "GET" && req.method !== "HEAD") || !MEDIA.some((m) => m.test(pathname))) {
					return { status: 404, type: "text/plain", body: Buffer.from("not found") };
				}
			} else if (kind === "download") {
				if (req.method !== "POST" || !isDownloadPath(pathname)) {
					return { status: 400, type: "application/json", body: Buffer.from(JSON.stringify({ error: "not a download endpoint" })) };
				}
			}

			const d = await getDaemon();
			if (req.signal.aborted) throw new Error("request aborted");

			const headers: Record<string, string> = {
				authorization: `Bearer ${d.token}`,
			};
			if (kind === "api" && req.gzip) headers["accept-encoding"] = "gzip";
			if (kind === "media" && req.range) headers.range = req.range;
			let payload: Buffer | undefined;
			if (req.rawBody !== undefined) {
				payload = req.rawBody;
				headers["content-type"] = "application/json";
				headers["content-length"] = String(payload.length);
			} else if (req.body !== undefined) {
				payload = Buffer.from(JSON.stringify(req.body), "utf8");
				headers["content-type"] = "application/json";
				headers["content-length"] = String(payload.length);
			}

			const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
				const hreq = http.request(
					{
						hostname: d.host,
						port: d.port,
						path: parsedUrl.pathname + parsedUrl.search,
						method: req.method,
						headers,
					},
					(incoming) => resolve(incoming),
				);
				const onAbort = () => {
					hreq.destroy(new Error("request aborted"));
					reject(new Error("request aborted"));
				};
				req.signal.addEventListener("abort", onAbort, { once: true });
				hreq.once("error", (err) => {
					req.signal.removeEventListener("abort", onAbort);
					reject(err);
				});
				hreq.once("response", () => {
					req.signal.removeEventListener("abort", onAbort);
				});
				if (payload) hreq.end(payload);
				else hreq.end();
			});

			const onAbortStream = () => res.destroy();
			req.signal.addEventListener("abort", onAbortStream, { once: true });
			res.once("close", () => req.signal.removeEventListener("abort", onAbortStream));

			const status = res.statusCode ?? 502;
			const rawType = typeof res.headers["content-type"] === "string" ? res.headers["content-type"] : "application/octet-stream";
			const rawEncoding = typeof res.headers["content-encoding"] === "string" ? res.headers["content-encoding"] : undefined;
			const rawLen = typeof res.headers["content-length"] === "string" ? Number(res.headers["content-length"]) : undefined;
			const length = rawLen !== undefined && Number.isFinite(rawLen) && rawLen >= 0 ? rawLen : undefined;

			if (kind === "media") {
				if (status === 416) {
					res.resume();
					const outHeaders: Record<string, string> = { "accept-ranges": "bytes" };
					if (typeof res.headers["content-range"] === "string") outHeaders["content-range"] = res.headers["content-range"];
					return { status: 416, type: "text/plain", headers: outHeaders, body: Buffer.alloc(0) };
				}
				if (status < 200 || status >= 300) {
					res.resume();
					return { status: 404, type: "text/plain", body: Buffer.from("not found") };
				}
				const lower = rawType.trim().toLowerCase();
				if (!/^(image|video|audio)\//.test(lower) || lower.startsWith("image/svg")) {
					res.resume();
					return { status: 415, type: "text/plain", body: Buffer.from("not shown") };
				}
				const outHeaders: Record<string, string> = {};
				if (typeof res.headers["accept-ranges"] === "string") outHeaders["accept-ranges"] = res.headers["accept-ranges"];
				const contentRange = typeof res.headers["content-range"] === "string" ? res.headers["content-range"] : undefined;
				const partial = status === 206 && Boolean(contentRange);
				if (partial && contentRange) outHeaders["content-range"] = contentRange;
				if (length !== undefined) outHeaders["content-length"] = String(length);
				const outStatus = partial ? 206 : 200;
				if (req.method === "HEAD") {
					res.resume();
					return { status: outStatus, type: rawType, headers: outHeaders, body: Buffer.alloc(0) };
				}
				return { status: outStatus, type: rawType, headers: outHeaders, stream: res, length };
			}

			if (kind === "download") {
				const outHeaders: Record<string, string> = {};
				if (typeof res.headers["content-disposition"] === "string") outHeaders["content-disposition"] = res.headers["content-disposition"];
				if (length !== undefined) outHeaders["content-length"] = String(length);
				if (status < 200 || status >= 300) {
					const chunks: Buffer[] = [];
					for await (const chunk of res) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
					return { status, type: rawType, headers: outHeaders, body: Buffer.concat(chunks) };
				}
				return { status, type: rawType, headers: outHeaders, stream: res, length };
			}

			// kind === "api"
			const outHeaders: Record<string, string> = {};
			if (typeof res.headers["content-disposition"] === "string") outHeaders["content-disposition"] = res.headers["content-disposition"];
			if (req.method === "HEAD") {
				res.resume();
				return { status, type: rawType, ...(rawEncoding ? { encoding: rawEncoding } : {}), headers: outHeaders, body: Buffer.alloc(0) };
			}
			return {
				status,
				type: rawType,
				...(rawEncoding ? { encoding: rawEncoding } : {}),
				...(Object.keys(outHeaders).length ? { headers: outHeaders } : {}),
				stream: res,
				length,
			};
		},
	};
}

/**
 * In-process daemon backend for `createNativeAccessServer` when running inside the Pine daemon:
 * subscribes directly to `Bus` (zero loopback SSE socket or JSON re-parsing) while dispatching
 * HTTP requests locally with the daemon's internal bearer token.
 */
export function inProcessDaemonBackend(bus: Bus, daemon: () => Promise<string>): NativeBackend {
	const base = httpDaemonBackend(daemon);
	return {
		info: () => base.info(),
		request: (req) => base.request(req),
		subscribe(after, handlers) {
			let closed = false;
			let batch: PineEvent[] = [];
			let batchLastId: number | undefined;
			let flushTimer: ReturnType<typeof setTimeout> | undefined;
			const flush = () => {
				if (flushTimer) {
					clearTimeout(flushTimer);
					flushTimer = undefined;
				}
				if (closed || !batch.length) return;
				const out = batch;
				const lastId = batchLastId;
				batch = [];
				batchLastId = undefined;
				handlers.events(out, lastId);
			};
			const pushEvent = (e: PineEvent) => {
				if (closed) return;
				batch.push(e);
				if (typeof e.id === "number" && e.id > 0) batchLastId = e.id;
				if (!flushTimer) flushTimer = setTimeout(flush, EVENT_BATCH_MS);
			};

			const bounds = after === undefined ? undefined : bus.bounds();
			let replaying = after !== undefined && bounds !== undefined && after < bounds.max;
			const held: PineEvent[] = [];
			const off = bus.subscribe(
				"#",
				(e) => {
					if (closed) return;
					if (!replaying) return pushEvent(e);
					if (held.length >= 2000) {
						closed = true;
						off();
						handlers.end();
						return;
					}
					held.push(e);
				},
				"native-access",
			);

			handlers.open();
			if (bounds && after !== undefined && replaying) {
				void (async () => {
					if (after < bounds.min - 1) {
						flush();
						handlers.gap();
					}
					for (let at = after; !closed; ) {
						const page = bus.replayPage(at, "#", 500, bounds.max);
						if (page.events.length) {
							let lastId: number | undefined;
							for (const e of page.events) if (typeof e.id === "number" && e.id > 0) lastId = e.id;
							handlers.events(page.events, lastId);
						}
						if (page.done) break;
						at = page.cursor;
						await new Promise((r) => setImmediate(r));
					}
					while (held.length && !closed) {
						pushEvent(held.shift()!);
					}
					replaying = false;
				})().catch(() => {
					if (!closed) {
						closed = true;
						off();
						handlers.end();
					}
				});
			}

			return () => {
				if (closed) return;
				closed = true;
				if (flushTimer) {
					clearTimeout(flushTimer);
					flushTimer = undefined;
				}
				batch = [];
				held.length = 0;
				off();
			};
		},
	};
}

export interface NativeAccessServerOptions {
	store: AccessStore;
	backend: NativeBackend;
	/** Optional native pairing handler (`createPairing(...).handler`) for `pair` frames on `pine-control`. */
	pairing?: NativePairingHandler;
	authTimeoutMs?: number;
	maxConnections?: number;
	report?: (event: SessionEvent) => void;
}

export interface NativeAccessServer {
	accept(control: Duplex, bulk: BulkChannel, tag?: unknown): boolean;
	cut(id: string): number;
	connected(): Array<{ id: string; tag?: unknown }>;
	close(): void;
}

interface NativeLive {
	control: Duplex;
	bulk: BulkChannel;
	tag?: unknown;
	deviceId?: string;
	authenticated: boolean;
	inflight: Map<number, AbortController>;
	unsubEvents?: () => void;
	close: () => void;
}

/** Splits an array of events into `ev` frames that stay safely below `MAX_EVENT_FRAME`. */
function splitEventBatches(events: unknown[], lastId?: number): Array<Record<string, unknown>> {
	if (!events.length) return [];
	const whole: Record<string, unknown> = { t: "ev", ...(lastId !== undefined ? { lastId } : {}), events };
	if (Buffer.byteLength(JSON.stringify(whole), "utf8") <= MAX_EVENT_FRAME) return [whole];
	const frames: Array<Record<string, unknown>> = [];
	let cur: unknown[] = [];
	let curBytes = 40;
	for (const ev of events) {
		const evBytes = Buffer.byteLength(JSON.stringify(ev), "utf8") + 1;
		if (cur.length && curBytes + evBytes > MAX_EVENT_FRAME) {
			frames.push({ t: "ev", events: cur });
			cur = [];
			curBytes = 40;
		}
		if (evBytes > MAX_CONTROL_FRAME - 128) continue;
		cur.push(ev);
		curBytes += evBytes;
	}
	if (cur.length) {
		frames.push({ t: "ev", ...(lastId !== undefined ? { lastId } : {}), events: cur });
	} else if (frames.length && lastId !== undefined) {
		frames[frames.length - 1].lastId = lastId;
	}
	return frames;
}

export function createNativeAccessServer(options: NativeAccessServerOptions): NativeAccessServer {
	const authTimeoutMs = options.authTimeoutMs ?? AUTH_TIMEOUT_MS;
	const maxConnections = options.maxConnections ?? MAX_CONNECTIONS;
	const machineId = options.store.machineId();
	const hostKeyB64 = options.store.publicKey().toString("base64");
	const live = new Set<NativeLive>();

	return {
		accept(control, bulk, tag) {
			if (live.size >= maxConnections) {
				control.destroy();
				bulk.close();
				return false;
			}

			let closed = false;
			let reported = false;
			let authHandled = false;
			let pairAbort: AbortController | undefined;
			let closeTimer: ReturnType<typeof setTimeout> | undefined;
			let nextStreamId = 0;
			const hostNonce = randomBytes(32).toString("base64url");

			const finishSoon = () => {
				if (closed || closeTimer) return;
				clearTimeout(authTimer);
				closeTimer = setTimeout(shutdown, 2_000);
				closeTimer.unref?.();
			};

			const sendControl = (msg: Record<string, unknown>) => {
				if (closed || control.destroyed) return;
				try {
					control.write(encodeControlFrame(msg));
				} catch {
					shutdown();
				}
			};

			const incomingBodies = new Map<
				number,
				{
					chunks: Buffer[];
					bytes: number;
					unacked: number;
					resolve?: (buf: Buffer) => void;
					reject?: (err: Error) => void;
					done?: Buffer;
					failed?: Error;
				}
			>();
			const outgoingBulk = new Map<number, { credit: number; wake?: () => void }>();

			const waitIncomingBody = (streamId: number, signal: AbortSignal): Promise<Buffer> => {
				let st = incomingBodies.get(streamId);
				if (!st) {
					st = { chunks: [], bytes: 0, unacked: 0 };
					incomingBodies.set(streamId, st);
				}
				if (st.failed) {
					incomingBodies.delete(streamId);
					return Promise.reject(st.failed);
				}
				if (st.done !== undefined) {
					incomingBodies.delete(streamId);
					return Promise.resolve(st.done);
				}
				return new Promise<Buffer>((resolve, reject) => {
					const onAbort = () => {
						incomingBodies.delete(streamId);
						reject(new Error("request aborted"));
					};
					signal.addEventListener("abort", onAbort, { once: true });
					st!.resolve = (buf) => {
						signal.removeEventListener("abort", onAbort);
						incomingBodies.delete(streamId);
						resolve(buf);
					};
					st!.reject = (err) => {
						signal.removeEventListener("abort", onAbort);
						incomingBodies.delete(streamId);
						reject(err);
					};
				});
			};

			const shutdown = () => {
				if (closed) return;
				closed = true;
				clearTimeout(authTimer);
				if (closeTimer) {
					clearTimeout(closeTimer);
					closeTimer = undefined;
				}
				pairAbort?.abort();
				pairAbort = undefined;
				for (const ac of entry.inflight.values()) ac.abort();
				entry.inflight.clear();
				for (const st of incomingBodies.values()) st.reject?.(new Error("connection closed"));
				incomingBodies.clear();
				for (const st of outgoingBulk.values()) {
					const wake = st.wake;
					st.wake = undefined;
					wake?.();
				}
				outgoingBulk.clear();
				entry.unsubEvents?.();
				entry.unsubEvents = undefined;
				const removed = live.delete(entry);
				try {
					control.destroy();
				} catch {}
				try {
					bulk.close();
				} catch {}
				if (removed && reported && entry.deviceId) {
					options.report?.({ kind: "left", id: entry.deviceId, at: new Date(), tag });
				}
			};

			const entry: NativeLive = {
				control,
				bulk,
				tag,
				authenticated: false,
				inflight: new Map(),
				close: shutdown,
			};
			live.add(entry);

			const authTimer = setTimeout(() => {
				if (!entry.authenticated) shutdown();
			}, authTimeoutMs);

			control.once("close", shutdown);
			control.on("error", () => shutdown());
			// Receive large client-to-host request bodies streamed on `pine-bulk` (`bodyStream`).
			bulk.onMessage((frame) => {
				if (closed || !entry.authenticated) return;
				const decoded = decodeBulkFrame(frame);
				if (!decoded) return;
				let st = incomingBodies.get(decoded.streamId);
				if (!st) {
					if (incomingBodies.size >= MAX_INFLIGHT) return;
					st = { chunks: [], bytes: 0, unacked: 0 };
					incomingBodies.set(decoded.streamId, st);
				}
				if (st.done !== undefined || st.failed) return;
				if (decoded.flags === BULK_DATA) {
					if (st.bytes + decoded.payload.length > MAX_UPLOAD_BYTES) {
						const err = new Error("request body too large");
						st.failed = err;
						st.chunks.length = 0;
						st.reject?.(err);
						return;
					}
					if (decoded.payload.length) {
						st.chunks.push(Buffer.from(decoded.payload));
						st.bytes += decoded.payload.length;
						st.unacked += decoded.payload.length;
						if (st.unacked >= BULK_ACK_STEP) {
							const ack = st.unacked;
							st.unacked = 0;
							sendControl({ t: "bulk_ack", stream: decoded.streamId, bytes: ack });
						}
					}
				} else if (decoded.flags === BULK_END) {
					const full = Buffer.concat(st.chunks, st.bytes);
					st.chunks.length = 0;
					st.done = full;
					st.resolve?.(full);
				} else if (decoded.flags === BULK_ERROR) {
					const err = new Error(Buffer.from(decoded.payload.buffer, decoded.payload.byteOffset, decoded.payload.byteLength).toString("utf8") || "upload stream error");
					st.chunks.length = 0;
					st.failed = err;
					st.reject?.(err);
				}
			});

			const streamOverBulk = async (
				reqId: number,
				meta: { status: number; type: string; encoding?: string; length?: number; headers?: Record<string, string> },
				prefix: Buffer[],
				rest: AsyncIterable<Buffer | Uint8Array> | undefined,
				signal: AbortSignal,
			) => {
				const streamId = ++nextStreamId;
				const creditState: { credit: number; wake?: () => void } = { credit: BULK_INITIAL_CREDIT };
				outgoingBulk.set(streamId, creditState);
				const onAbort = () => {
					const wake = creditState.wake;
					creditState.wake = undefined;
					wake?.();
				};
				signal.addEventListener("abort", onAbort, { once: true });

				sendControl({
					t: "res_head",
					id: reqId,
					stream: streamId,
					status: meta.status,
					type: meta.type,
					...(meta.encoding ? { encoding: meta.encoding } : {}),
					...(meta.length !== undefined ? { length: meta.length } : {}),
					...(meta.headers && Object.keys(meta.headers).length ? { headers: meta.headers } : {}),
				});

				const writeChunk = async (buf: Buffer) => {
					for (let offset = 0; offset < buf.length; offset += BULK_CHUNK_MAX) {
						while (creditState.credit <= 0 && !closed && !signal.aborted) {
							await new Promise<void>((resolve) => {
								creditState.wake = resolve;
							});
						}
						if (closed || signal.aborted) return;
						const slice = buf.subarray(offset, offset + BULK_CHUNK_MAX);
						creditState.credit -= slice.length;
						await bulk.send(encodeBulkFrame(streamId, BULK_DATA, slice));
					}
				};

				try {
					for (const chunk of prefix) {
						if (closed || signal.aborted) break;
						await writeChunk(chunk);
					}
					if (rest) {
						for await (const raw of rest) {
							if (closed || signal.aborted) break;
							const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
							if (buf.length) await writeChunk(buf);
						}
					}
					if (!closed) {
						const flag = signal.aborted ? BULK_ERROR : BULK_END;
						const errPayload = signal.aborted ? Buffer.from("cancelled", "utf8") : undefined;
						await bulk.send(encodeBulkFrame(streamId, flag, errPayload)).catch(() => {});
					}
				} catch (e) {
					if (!closed) {
						const msg = Buffer.from((e instanceof Error ? e.message : String(e)).slice(0, 500), "utf8");
						await bulk.send(encodeBulkFrame(streamId, BULK_ERROR, msg)).catch(() => {});
					}
				} finally {
					signal.removeEventListener("abort", onAbort);
					outgoingBulk.delete(streamId);
				}
			};

			const handleReq = async (msg: Record<string, unknown>) => {
				const id = typeof msg.id === "number" && Number.isInteger(msg.id) && msg.id >= 0 ? msg.id : -1;
				if (id < 0) return;
				const method = typeof msg.method === "string" ? msg.method : "";
				const url = typeof msg.url === "string" ? msg.url : "";
				const kind = msg.kind === "media" || msg.kind === "download" ? msg.kind : "api";
				if (!METHODS.has(method) || !validPath(url)) {
					return sendControl({ t: "res", id, status: 400, type: "application/json", text: JSON.stringify({ error: "invalid request" }) });
				}
				// Electron's one-time vault migration endpoint is local-loopback only.
				if (url === "/access/migrate" || url.startsWith("/access/migrate?")) {
					return sendControl({ t: "res", id, status: 403, type: "application/json", text: JSON.stringify({ error: "local only" }) });
				}
				if (entry.inflight.size >= MAX_INFLIGHT || entry.inflight.has(id)) {
					return sendControl({ t: "res", id, status: 429, type: "application/json", text: JSON.stringify({ error: "too many concurrent requests" }) });
				}
				const ac = new AbortController();
				entry.inflight.set(id, ac);
				try {
					let rawBody: Buffer | undefined;
					if (typeof msg.bodyStream === "number" && Number.isInteger(msg.bodyStream) && msg.bodyStream > 0) {
						rawBody = await waitIncomingBody(msg.bodyStream, ac.signal);
					}
					const res = await options.backend.request({
						method: method as "GET" | "POST" | "HEAD",
						url,
						body: rawBody !== undefined ? undefined : msg.body,
						rawBody,
						gzip: msg.gzip === true,
						kind,
						range: typeof msg.range === "string" ? msg.range : undefined,
						signal: ac.signal,
					});
					if (closed || ac.signal.aborted) return;

					const sendInline = (bytes: Buffer) => {
						const plainText = !res.encoding && (res.type.startsWith("application/json") || res.type.startsWith("text/"));
						sendControl({
							t: "res",
							id,
							status: res.status,
							type: res.type,
							...(res.encoding ? { encoding: res.encoding } : {}),
							...(res.headers && Object.keys(res.headers).length ? { headers: res.headers } : {}),
							...(plainText ? { text: bytes.toString("utf8") } : { b64: bytes.toString("base64") }),
						});
					};

					// Materialized body (e.g. HEAD, small errors, in-process responses).
					if (res.body !== undefined) {
						if (kind === "api" && res.body.length <= INLINE_LIMIT) {
							sendInline(res.body);
						} else if ((kind === "media" || kind === "download") && res.body.length === 0) {
							sendInline(res.body);
						} else {
							await streamOverBulk(id, res, res.body.length ? [res.body] : [], undefined, ac.signal);
						}
						return;
					}

					if (!res.stream) {
						sendInline(Buffer.alloc(0));
						return;
					}

					// Media & downloads always stream straight over `pine-bulk` without waiting.
					if (kind === "media" || kind === "download" || (res.length !== undefined && res.length > INLINE_LIMIT)) {
						await streamOverBulk(id, res, [], res.stream, ac.signal);
						return;
					}

					// For API responses of unknown or small length, buffer up to `INLINE_LIMIT` bytes;
					// if it finishes within the limit, send inline on `pine-control`, else spill to `pine-bulk`.
					const iter = res.stream[Symbol.asyncIterator]();
					const prefix: Buffer[] = [];
					let prefixBytes = 0;
					let spilled = false;
					while (true) {
						const step = await iter.next();
						if (closed || ac.signal.aborted) return;
						if (step.done) break;
						const chunk = Buffer.isBuffer(step.value) ? step.value : Buffer.from(step.value);
						if (!chunk.length) continue;
						prefix.push(chunk);
						prefixBytes += chunk.length;
						if (prefixBytes > INLINE_LIMIT) {
							spilled = true;
							break;
						}
					}
					if (!spilled) {
						sendInline(Buffer.concat(prefix, prefixBytes));
						return;
					}
					const remaining: AsyncIterable<Buffer | Uint8Array> = {
						[Symbol.asyncIterator]: () => iter,
					};
					await streamOverBulk(id, res, prefix, remaining, ac.signal);
				} catch (e) {
					if (!closed && !ac.signal.aborted) {
						sendControl({
							t: "res",
							id,
							status: 502,
							type: "application/json",
							text: JSON.stringify({ error: e instanceof Error ? e.message : String(e) }),
						});
					}
				} finally {
					entry.inflight.delete(id);
				}
			};

			const handleAuth = async (msg: Record<string, unknown>) => {
				if (authHandled) return;
				authHandled = true;
				const keyB64 = typeof msg.key === "string" ? msg.key : "";
				const clientNonce = typeof msg.nonce === "string" ? msg.nonce : "";
				const sigB64Url = typeof msg.sig === "string" ? msg.sig : "";
				const fail = (error: string) => {
					sendControl({ t: "auth_err", code: "refused", error });
					setImmediate(shutdown);
				};
				if (!keyB64 || !clientNonce || clientNonce.length > 128 || !sigB64Url) {
					return fail("malformed auth frame");
				}
				const clientBlob = Buffer.from(keyB64, "base64");
				if (!parseEd25519Blob(clientBlob)) {
					return fail("only Ed25519 keys are accepted");
				}
				const device = options.store.find(clientBlob);
				if (!device) {
					return fail("device is not paired");
				}
				const clientSig = Buffer.from(sigB64Url, "base64url");
				const expected = clientTranscript(machineId, device.id, clientNonce, hostNonce);
				if (!verifyEd25519Blob(clientBlob, expected, clientSig)) {
					return fail("invalid client signature");
				}
				let info: NativeInfo;
				try {
					info = await options.backend.info();
				} catch (e) {
					return fail(e instanceof Error ? e.message : "daemon unavailable");
				}
				if (closed) return;
				const hostSig = options.store.sign(hostTranscript(machineId, device.id, hostNonce, clientNonce));
				clearTimeout(authTimer);
				entry.deviceId = device.id;
				entry.authenticated = true;
				reported = true;
				sendControl({
					t: "ready",
					sig: hostSig.toString("base64url"),
					info: {
						...(info.mode !== undefined ? { mode: info.mode } : {}),
						...(info.home !== undefined ? { home: info.home } : {}),
						...(info.version !== undefined ? { version: info.version } : {}),
						...(info.started !== undefined ? { started: info.started } : {}),
					},
				});
				options.report?.({ kind: "connected", id: device.id, at: new Date(), tag });
			};

			const handlePair = async (msg: Record<string, unknown>) => {
				if (authHandled) return;
				authHandled = true;
				const mode: NativePairMode | undefined = msg.mode === "code" || msg.mode === "nearby" ? msg.mode : undefined;
				const secret = typeof msg.secret === "string" ? msg.secret : "";
				const keyB64 = typeof msg.key === "string" ? msg.key : "";
				const clientNonce = typeof msg.nonce === "string" ? msg.nonce : "";
				const name = typeof msg.name === "string" ? msg.name : "";
				const sigB64Url = typeof msg.sig === "string" ? msg.sig : "";
				const rejectPair = (reason: "refused" | "expired" | "not_let_in") => {
					sendControl({ t: "pair_end", ok: false, reason });
					finishSoon();
				};
				if (!mode || !options.pairing || !keyB64 || !clientNonce || clientNonce.length > 128 || !sigB64Url) {
					return rejectPair(mode === "nearby" ? "not_let_in" : "expired");
				}
				const clientBlob = Buffer.from(keyB64, "base64");
				if (!parseEd25519Blob(clientBlob)) {
					return rejectPair(mode === "nearby" ? "not_let_in" : "expired");
				}
				const clientId = keyId(clientBlob);
				const clientSig = Buffer.from(sigB64Url, "base64url");
				const expected = pairTranscript(machineId, clientId, mode, secret, clientNonce, hostNonce);
				if (!verifyEd25519Blob(clientBlob, expected, clientSig)) {
					return rejectPair(mode === "nearby" ? "not_let_in" : "expired");
				}
				const ac = new AbortController();
				pairAbort = ac;
				const admitted = options.pairing.handle(
					{ mode, secret, clientKey: clientBlob, name },
					({ code, computer, service }) => {
						const hostSig = options.store.sign(hostPairTranscript(machineId, clientId, hostNonce, clientNonce));
						sendControl({
							t: "pair_code",
							code,
							computer,
							service,
							sig: hostSig.toString("base64url"),
						});
					},
					ac.signal,
				);
				if (!admitted) {
					pairAbort = undefined;
					return rejectPair(mode === "nearby" ? "not_let_in" : "expired");
				}
				clearTimeout(authTimer);
				entry.deviceId = admitted.id;
				reported = true;
				options.report?.({ kind: "connected", id: admitted.id, at: new Date(), tag });
				const result = await admitted.outcome;
				if (closed) return;
				if (result.ok) {
					sendControl({ t: "pair_end", ok: true, name: result.name });
				} else {
					sendControl({ t: "pair_end", ok: false, reason: result.reason });
				}
				finishSoon();
			};

			const reader = new ControlFrameReader(
				(msg) => {
					if (closed) return;
					const t = msg.t;
					if (t === "ping") {
						sendControl({ t: "pong", ...(typeof msg.id === "number" ? { id: msg.id } : {}) });
						return;
					}
					if (!entry.authenticated) {
						if (t === "auth") {
							void handleAuth(msg);
						} else if (t === "pair") {
							void handlePair(msg);
						} else if (!authHandled) {
							sendControl({ t: "auth_err", code: "refused", error: "authenticate first" });
							setImmediate(shutdown);
						}
						return;
					}
					if (t === "req") {
						void handleReq(msg);
					} else if (t === "bulk_ack" && typeof msg.stream === "number" && typeof msg.bytes === "number" && msg.bytes > 0) {
						const st = outgoingBulk.get(msg.stream);
						if (st) {
							st.credit += Math.min(msg.bytes, 4 * 1024 * 1024);
							const wake = st.wake;
							st.wake = undefined;
							wake?.();
						}
					} else if (t === "cancel" && typeof msg.id === "number") {
						entry.inflight.get(msg.id)?.abort();
					} else if (t === "sub") {
						entry.unsubEvents?.();
						const after = typeof msg.after === "number" && Number.isFinite(msg.after) && msg.after >= 0 ? Math.floor(msg.after) : undefined;
						if (!options.backend.subscribe) {
							sendControl({ t: "ev_end" });
						} else {
							entry.unsubEvents = options.backend.subscribe(after, {
								open: () => sendControl({ t: "ev_open" }),
								gap: () => sendControl({ t: "ev_gap" }),
								events: (batch, lastId) => {
									for (const frame of splitEventBatches(batch, lastId)) sendControl(frame);
								},
								end: () => sendControl({ t: "ev_end" }),
							});
						}
					} else if (t === "unsub") {
						entry.unsubEvents?.();
						entry.unsubEvents = undefined;
					}
				},
				() => shutdown(),
			);
			control.on("data", (chunk: Buffer) => reader.push(chunk));

			// Start the mutual Ed25519 handshake immediately once both channels are open.
			sendControl({ t: "hello", v: NATIVE_PROTOCOL_VERSION, key: hostKeyB64, nonce: hostNonce });
			return true;
		},

		cut(id) {
			let n = 0;
			for (const entry of [...live]) {
				if (entry.deviceId !== id) continue;
				n++;
				entry.close();
			}
			return n;
		},

		connected() {
			return [...live].filter((e) => e.authenticated && e.deviceId).map((e) => ({ id: e.deviceId!, tag: e.tag }));
		},

		close() {
			for (const entry of [...live]) entry.close();
		},
	};
}
