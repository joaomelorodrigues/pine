// The way to a paired computer: joins the meeting service under the computer's machine id, makes a
// WebRTC peer connection in this, the top-level document (never in the page's iframe), and opens
// either a single data channel (`peerStream`, default `pine-peer` for guest shares) or two native
// channels (`offerNative`, `pine-control` + `pine-bulk` for `pine-access-v2` paired sessions).
// The meeting service only passes the few messages that set the connection up.
import { CLOSE, isIceServer } from "../relay/src/meet.ts";
import { RELAY_FALLBACK_MS } from "../../src/access/relay-codec.ts";
import { openEncryptedRelay } from "./relay-tunnel.ts";
import { PeerClosed, type OpenStream, type Transport } from "./ssh.ts";

/** Default channel label for peer/share streams (`peerStream`). */
const LABEL = "pine-peer";
/** Native access control channel (auth, pairing, heartbeat, RPC headers/small responses, events). */
const CONTROL_LABEL = "pine-control";
/** Native access bulk channel (large API payloads, uploads, media, downloads — isolated from control). */
const BULK_LABEL = "pine-bulk";
/** Writes are cut to this: the size every data channel carries without trouble. */
const PIECE = 16 * 1024;
/** A writer waits while more than this waits in the channel, and goes on once it fell to `LOW`. */
const HIGH = 128 * 1024;
const LOW = 32 * 1024;
/** Fallback poll interval while waiting for `onbufferedamountlow` to fire. */
const DRAIN_POLL_MS = 50;

/** Message-framed bulk data channel (`pine-bulk`) with bounded SCTP backpressure. */
type BulkTransport = {
	/** Sends one binary frame (`<= PIECE` bytes), waiting while the channel buffer exceeds `HIGH`. */
	send(frame: Uint8Array): Promise<void>;
	/** Registers the handler for incoming binary frames (delivers any frames buffered since open). */
	onMessage(listener: (frame: Uint8Array) => void): void;
	/** Ends the channel and underlying peer connection. */
	close(): void;
};

/** Two open native WebRTC channels (`pine-control` byte stream + `pine-bulk` framed channel). */
export type NativeTransport = {
	control: Transport;
	bulk: BulkTransport;
	close(): void;
};

/** Opens a native two-channel transport (`pine-control` + `pine-bulk`). */
export type OpenNativeStream = () => Promise<NativeTransport>;

type PeerOptions = {
	/** An address of the deployment: the meeting service answers at `meet/join` beside it. */
	service: string;
	/** Reads the deployment's configuration (`GET /meet/config`: `{ice, relay}`), whose `ice` are the servers that help a connection. */
	config(): Promise<unknown>;
	/** How long the paired computer has to be reached, from the join to the open channel; none: 20 seconds. */
	openMs?: number;
	/** DataChannel label (`pine-peer` by default; used by `peerStream`). */
	label?: string;
};

/** The servers that help a connection, as the configuration names them; anything that is not a STUN or TURN address is left out. */
function iceOf(config: unknown): RTCIceServer[] {
	const ice = config && typeof config === "object" ? (config as { ice?: unknown }).ice : undefined;
	if (!Array.isArray(ice)) return [];
	return ice.filter(isIceServer).map(({ urls }) => ({ urls }));
}

const OVERLAY_TYPE_PREF = 50;
const OVERLAY_DELAY_MS = 2_500;

function isOverlayAddress(address: string): boolean {
	const a = address.toLowerCase().replace(/^::ffff:(?=\d+\.)/, "");
	const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(a);
	if (v4) return Number(v4[1]) === 100 && Number(v4[2]) >= 64 && Number(v4[2]) < 128;
	return a.startsWith("fd7a:115c:a1e0:");
}

function isOverlayHostCandidate(candidate: string): boolean {
	const match = /^(?:a=)?candidate:\S+\s+\d+\s+\S+\s+\d+\s+(\S+)\s+\d+\s+typ\s+host(?:\s|$)/i.exec(candidate);
	return match !== null && isOverlayAddress(match[1]);
}

/** Lower the RFC 8445 priority of Tailscale/CGNAT `typ host` candidates below `srflx` (100) and above `relay` (0). */
function deprioritizeOverlayCandidate(candidate: string): string {
	const match = /^((?:a=)?candidate:\S+\s+\d+\s+\S+\s+)(\d+)(\s+(\S+)\s+\d+\s+typ\s+host(?:\s|$).*)$/i.exec(candidate);
	if (!match) return candidate;
	const priority = Number(match[2]);
	if (!Number.isInteger(priority) || priority < 0 || priority > 0xffffffff) return candidate;
	if (!isOverlayAddress(match[4])) return candidate;
	if ((priority >>> 24) <= OVERLAY_TYPE_PREF) return candidate;
	const lowered = ((OVERLAY_TYPE_PREF << 24) | (priority & 0x00ffffff)) >>> 0;
	return `${match[1]}${lowered}${match[3]}`;
}

function deprioritizeOverlaySdp(sdp: string): string {
	return sdp.replace(/^a=candidate:[^\r\n]+/gim, (line) => deprioritizeOverlayCandidate(line));
}

/** A meeting that ended before the channel opened, in the bridge's terms. */
function whyClosed(code: number): PeerClosed {
	if (code === CLOSE.absent) return new PeerClosed("absent");
	if (code === CLOSE.limits) return new PeerClosed("limits");
	if (code === CLOSE.timeout) return new PeerClosed("no-path");
	// The computer ended the meeting (it has as many browsers as it takes), or the service went: no way this time.
	return new PeerClosed("no-path", `The meeting ended before a connection to the computer was made (${code}).`);
}

function toBytes(data: unknown): Uint8Array {
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
	return new Uint8Array(0);
}

/** Shared backpressure, chunked/framed writing, and early-message buffering for one open `RTCDataChannel`. */
function channelIO(dc: RTCDataChannel, early: Uint8Array[], isOver: () => boolean) {
	let listener: ((bytes: Uint8Array) => void) | undefined;
	dc.onmessage = (e) => {
		const bytes = toBytes(e.data);
		if (listener) listener(bytes);
		else early.push(bytes);
	};
	let room: (() => void) | undefined;
	dc.bufferedAmountLowThreshold = LOW;
	const wake = () => {
		const go = room;
		room = undefined;
		go?.();
	};
	dc.onbufferedamountlow = wake;

	const waitRoom = () =>
		new Promise<void>((resolve) => {
			let settled = false;
			let poll: ReturnType<typeof setInterval> | undefined;
			const done = () => {
				if (settled) return;
				settled = true;
				if (poll !== undefined) clearInterval(poll);
				if (room === done) room = undefined;
				resolve();
			};
			room = done;
			if (isOver() || dc.bufferedAmount <= LOW) return done();
			poll = setInterval(() => {
				if (isOver() || dc.bufferedAmount <= LOW) done();
			}, DRAIN_POLL_MS);
		});

	// One write at a time, so that the pieces of two writes never interleave while one waits for room.
	let queue = Promise.resolve();
	const enqueue = (fn: () => Promise<void>) => {
		const done = queue.then(fn);
		queue = done.catch(() => {});
		return done;
	};

	return {
		wake,
		onData(next: (bytes: Uint8Array) => void) {
			listener = next;
			for (const bytes of early.splice(0)) next(bytes);
		},
		write(bytes: Uint8Array) {
			return enqueue(async () => {
				for (let at = 0; at < bytes.length; ) {
					if (isOver()) throw new Error("The connection to the computer is closed.");
					if (dc.bufferedAmount > HIGH) {
						await waitRoom();
						continue;
					}
					const piece = bytes.subarray(at, at + PIECE);
					at += piece.length;
					dc.send(piece as Uint8Array<ArrayBuffer>);
				}
			});
		},
		send(frame: Uint8Array) {
			return enqueue(async () => {
				if (frame.length > PIECE) throw new Error(`Bulk frame exceeds ${PIECE} bytes.`);
				while (dc.bufferedAmount > HIGH) {
					if (isOver()) throw new Error("The connection to the computer is closed.");
					await waitRoom();
				}
				if (isOver()) throw new Error("The connection to the computer is closed.");
				dc.send(frame as Uint8Array<ArrayBuffer>);
			});
		},
	};
}

/** Coordinates close/error/connectionstate teardown across a peer connection and its data channels. */
function peerLifecycle(pc: RTCPeerConnection, channels: RTCDataChannel[], onEnd: () => void) {
	let over = false;
	let finish!: (reason?: Error) => void;
	const ended = new Promise<Error | undefined>((resolve) => (finish = resolve));
	const end = (reason?: Error) => {
		if (over) return;
		over = true;
		onEnd();
		for (const dc of channels) {
			try {
				dc.close();
			} catch {}
		}
		try {
			pc.close();
		} catch {}
		finish(reason);
	};
	for (const dc of channels) {
		dc.onclose = () => end();
		dc.onerror = () => end();
	}
	pc.addEventListener("connectionstatechange", () => (pc.connectionState === "failed" || pc.connectionState === "closed") && end());
	return { isOver: () => over, ended, end };
}

/** A single open data channel as a byte-stream `Transport`. `early`: what arrived before, kept for the listener. */
function channelTransport(pc: RTCPeerConnection, dc: RTCDataChannel, early: Uint8Array[] = []): Transport {
	let io: ReturnType<typeof channelIO> | undefined;
	const life = peerLifecycle(pc, [dc], () => io?.wake());
	io = channelIO(dc, early, life.isOver);
	return { write: io.write, onData: io.onData, ended: life.ended, close: () => life.end() };
}

/**
 * Two open data channels (`pine-control` byte stream + `pine-bulk` message-framed channel) on one
 * peer connection with bounded SCTP backpressure (`HIGH` / `LOW`).
 */
function nativeChannelTransport(
	pc: RTCPeerConnection,
	controlDc: RTCDataChannel,
	bulkDc: RTCDataChannel,
	earlyControl: Uint8Array[] = [],
	earlyBulk: Uint8Array[] = [],
): NativeTransport {
	let control: ReturnType<typeof channelIO> | undefined;
	let bulk: ReturnType<typeof channelIO> | undefined;
	const life = peerLifecycle(pc, [controlDc, bulkDc], () => {
		control?.wake();
		bulk?.wake();
	});
	control = channelIO(controlDc, earlyControl, life.isOver);
	bulk = channelIO(bulkDc, earlyBulk, life.isOver);
	const close = () => life.end();
	return {
		control: { write: control.write, onData: control.onData, ended: life.ended, close },
		bulk: { send: bulk.send, onMessage: bulk.onData, close },
		close,
	};
}

/**
 * Shared meeting-service WebSocket + WebRTC offer/ICE signaling loop, with automatic fallback to
 * the end-to-end encrypted WebSocket relay (`pine-relay-v1`) when direct WebRTC fails or stalls.
 * `setup` creates the data channel(s) on `RTCPeerConnection` and calls `ready(transport, closeReason)`.
 * `fromRelay` adapts the encrypted relay's `NativeTransport` into `T`.
 */
function openPeer<T>(
	id: string,
	options: PeerOptions,
	setup: (peer: RTCPeerConnection, ready: (value: T, closeReason: string) => void, fail: (error: Error) => void) => void,
	fromRelay: (relay: NativeTransport) => T,
): () => Promise<T> {
	return async () => {
		// Fetch ICE config in parallel with opening the join WebSocket; it is only needed once "ready" arrives.
		const icePromise = options
			.config()
			.then(iceOf)
			.catch(() => [] as RTCIceServer[]);
		const url = new URL(`meet/join?id=${encodeURIComponent(id)}`, options.service);
		url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
		const ms = options.openMs ?? 20_000;
		return new Promise<T>((resolve, reject) => {
			const socket = new WebSocket(url);
			let pc: RTCPeerConnection | undefined;
			let settled = false;
			let starting = false;
			let relaying = false;
			let canRelay = false;
			let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
			let overlayDeadline = 0;
			const overlayTimers = new Set<ReturnType<typeof setTimeout>>();
			const clearOverlayTimers = () => {
				for (const t of overlayTimers) clearTimeout(t);
				overlayTimers.clear();
			};
			const clearTimers = () => {
				clearTimeout(timer);
				if (fallbackTimer !== undefined) {
					clearTimeout(fallbackTimer);
					fallbackTimer = undefined;
				}
				clearOverlayTimers();
			};
			const afterOverlayDelay = (fn: () => void) => {
				const schedule = () => {
					const wait = overlayDeadline - Date.now();
					if (wait <= 0) {
						if (!settled && !relaying) fn();
						return;
					}
					const t = setTimeout(() => {
						overlayTimers.delete(t);
						if (!settled && !relaying) schedule();
					}, wait);
					overlayTimers.add(t);
				};
				schedule();
			};
			const fail = (error: Error) => {
				if (settled) return;
				settled = true;
				clearTimers();
				socket.close();
				pc?.close();
				reject(error);
			};
			const ready = (value: T, closeReason: string) => {
				if (settled || relaying) return;
				settled = true;
				clearTimers();
				if (pc) pc.onicecandidate = pc.onconnectionstatechange = null;
				socket.close(1000, closeReason);
				resolve(value);
			};
			const startRelay = () => {
				if (settled || relaying || !canRelay) return;
				relaying = true;
				if (fallbackTimer !== undefined) {
					clearTimeout(fallbackTimer);
					fallbackTimer = undefined;
				}
				clearOverlayTimers();
				if (pc) {
					pc.onicecandidate = pc.onconnectionstatechange = null;
					try {
						pc.close();
					} catch {}
					pc = undefined;
				}
				socket.onmessage = null;
				socket.onclose = null;
				socket.onerror = null;
				if (socket.readyState !== WebSocket.OPEN) {
					return fail(new PeerClosed("no-path"));
				}
				void openEncryptedRelay(socket, id, Math.min(ms, 10_000)).then(
					(tunnel) => {
						if (settled) return tunnel.close();
						settled = true;
						clearTimers();
						resolve(fromRelay(tunnel));
					},
					() => fail(new PeerClosed("no-path")),
				);
			};
			const failOrRelay = (error: Error) => {
				if (settled || relaying) return;
				if (canRelay && socket.readyState === WebSocket.OPEN) return startRelay();
				fail(error);
			};
			const timer = setTimeout(() => fail(new PeerClosed("no-path")), ms);
			const signal = (d: unknown) => !relaying && socket.readyState === WebSocket.OPEN && socket.send(JSON.stringify({ t: "signal", d }));
			// The computer's candidates (or answer, while config is still in flight) wait until the peer is ready.
			const pendingSignals: any[] = [];
			const pending: RTCIceCandidateInit[] = [];
			let answered = false;
			const addCandidate = async (candidate: RTCIceCandidateInit) => {
				if (!pc || settled || relaying) return;
				try {
					if (answered) await pc.addIceCandidate(candidate);
					else pending.push(candidate);
				} catch {}
			};
			const handleSignal = async (d: any) => {
				if (!pc || settled || relaying) return;
				try {
					if (d.sdp && d.sdp.type === "answer" && typeof d.sdp.sdp === "string") {
						overlayDeadline = Date.now() + OVERLAY_DELAY_MS;
						await pc.setRemoteDescription({ type: "answer", sdp: deprioritizeOverlaySdp(d.sdp.sdp) });
						answered = true;
						for (const candidate of pending.splice(0)) await pc.addIceCandidate(candidate);
					} else if (d.ice && typeof d.ice.candidate === "string" && d.ice.candidate) {
						const raw = d.ice.candidate;
						const candidate: RTCIceCandidateInit = {
							candidate: deprioritizeOverlayCandidate(raw),
							sdpMid: d.ice.sdpMid ?? null,
							sdpMLineIndex: d.ice.sdpMLineIndex ?? null,
						};
						if (isOverlayHostCandidate(raw)) afterOverlayDelay(() => void addCandidate(candidate));
						else await addCandidate(candidate);
					}
				} catch {
					// A message that does not fit this connection changes nothing: the time limit ends the attempt.
				}
			};
			socket.onerror = () => {};
			socket.onclose = (e) => {
				if (settled || relaying) return;
				// A socket that never opened: the service could not be reached, or refused it outright.
				if (e.code === 1006 && !pc && !starting) return fail(new Error("The meeting service could not be reached. Check the network, then try again."));
				fail(whyClosed(e.code));
			};
			socket.onmessage = async (e) => {
				if (settled || relaying) return;
				let message: { t?: unknown; d?: any; relay?: unknown };
				try {
					message = JSON.parse(String(e.data));
				} catch {
					return;
				}
				if (!message || typeof message !== "object") return;
				if (message.t === "ready" && !pc && !starting) {
					starting = true;
					canRelay = message.relay === true;
					if (canRelay) {
						const wait = Math.min(RELAY_FALLBACK_MS, Math.max(1_000, Math.floor(ms / 2)));
						fallbackTimer = setTimeout(() => startRelay(), wait);
					}
					try {
						const ice = await icePromise;
						if (settled || relaying) return;
						overlayDeadline = Date.now() + OVERLAY_DELAY_MS;
						const peer = (pc = new RTCPeerConnection({ iceServers: ice }));
						peer.onicecandidate = (c) => {
							if (!c.candidate || !c.candidate.candidate) return;
							const raw = c.candidate.candidate;
							const send = () =>
								signal({
									ice: {
										candidate: deprioritizeOverlayCandidate(raw),
										sdpMid: c.candidate!.sdpMid,
										sdpMLineIndex: c.candidate!.sdpMLineIndex,
									},
								});
							if (isOverlayHostCandidate(raw)) afterOverlayDelay(send);
							else send();
						};
						peer.onconnectionstatechange = () => peer.connectionState === "failed" && failOrRelay(new PeerClosed("no-path"));
						setup(peer, ready, failOrRelay);
						await peer.setLocalDescription(await peer.createOffer());
						signal({ sdp: { type: peer.localDescription!.type, sdp: deprioritizeOverlaySdp(peer.localDescription!.sdp) } });
						for (const queued of pendingSignals.splice(0)) await handleSignal(queued);
					} catch (error) {
						failOrRelay(new PeerClosed("no-path", `No connection could be offered to the computer: ${error instanceof Error ? error.message : error}`));
					}
					return;
				}
				if (message.t !== "signal" || !message.d || typeof message.d !== "object") return;
				if (!pc) {
					pendingSignals.push(message.d);
					return;
				}
				await handleSignal(message.d);
			};
		});
	};
}

/**
 * Opens a single-channel WebRTC peer (`options.label`, default `pine-peer`) to computer `id`,
 * automatically falling back to an end-to-end encrypted WebSocket relay if direct P2P cannot
 * connect. Throws `PeerClosed` when no computer waits ("absent"), when the meeting service is over
 * its limits ("limits"), or when no connection was made in time ("no-path").
 */
export function peerStream(id: string, options: PeerOptions): OpenStream {
	return openPeer<Transport>(
		id,
		options,
		(peer, ready) => {
			const dc = peer.createDataChannel(options.label ?? LABEL, { ordered: true });
			dc.binaryType = "arraybuffer";
			const early: Uint8Array[] = [];
			dc.onmessage = (m) => early.push(toBytes(m.data));
			dc.onopen = () => {
				dc.onopen = null;
				ready(channelTransport(peer, dc, early), "The channel is open.");
			};
		},
		(relay) => relay.control,
	);
}

/**
 * Opens the native two-channel (`pine-control` + `pine-bulk`) connection to a paired computer `id`,
 * trying direct WebRTC first and automatically falling back to an end-to-end encrypted WebSocket
 * relay if direct P2P fails or stalls.
 */
export function offerNative(id: string, options: PeerOptions): OpenNativeStream {
	return openPeer<NativeTransport>(
		id,
		options,
		(peer, ready, fail) => {
			const controlDc = peer.createDataChannel(CONTROL_LABEL, { ordered: true });
			const bulkDc = peer.createDataChannel(BULK_LABEL, { ordered: true });
			controlDc.binaryType = "arraybuffer";
			bulkDc.binaryType = "arraybuffer";
			const earlyControl: Uint8Array[] = [];
			const earlyBulk: Uint8Array[] = [];
			controlDc.onmessage = (m) => earlyControl.push(toBytes(m.data));
			bulkDc.onmessage = (m) => earlyBulk.push(toBytes(m.data));
			let controlOpen = false;
			let bulkOpen = false;
			const maybeOpen = () => {
				if (!controlOpen || !bulkOpen) return;
				controlDc.onopen = bulkDc.onopen = null;
				controlDc.onclose = bulkDc.onclose = null;
				controlDc.onerror = bulkDc.onerror = null;
				ready(nativeChannelTransport(peer, controlDc, bulkDc, earlyControl, earlyBulk), "Native channels open.");
			};
			const onRejected = () => fail(new PeerClosed("no-path"));
			controlDc.onopen = () => {
				controlOpen = true;
				maybeOpen();
			};
			bulkDc.onopen = () => {
				bulkOpen = true;
				maybeOpen();
			};
			controlDc.onclose = bulkDc.onclose = controlDc.onerror = bulkDc.onerror = onRejected;
		},
		(relay) => relay,
	);
}
