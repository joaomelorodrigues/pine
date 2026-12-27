// A WebRTC peer connection for browser access, and its two native data channels (`pine-control`
// byte stream + `pine-bulk` framed): the client makes the offer and the computer answers
// (`answer`), running `pine-access-v2` over DTLS/SCTP. No Electron here, so that it runs under
// plain Node in tests. The signals are the meeting service's `d` values ({sdp} or {ice}), passed
// through as they are.
import net from "node:net";
import { Duplex } from "node:stream";
import { lookup } from "node:dns/promises";
import type { DataChannel, IceServer as IceServerConfig, PeerConnection } from "node-datachannel";
import {
	acquireNdc,
	closePeer,
	deprioritizeOverlayCandidate,
	deprioritizeOverlaySdp,
	BULK_HIGH,
	BULK_LOW,
	DRAIN_POLL_MS,
	HIGH,
	isOverlayAddress,
	isOverlayHostCandidate,
	LOW,
	type NdcModule,
	nextPeerId,
	OVERLAY_DELAY_MS,
	PEER_MTU,
	PIECE,
	plainAddress,
	releaseNdc,
	requireDatachannel,
} from "../webrtc.ts";

/** A message for the other peer, in the shape a browser's RTCPeerConnection gives and takes. */
export type Signal = { sdp: { type: string; sdp: string } } | { ice: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } };

/** A server that helps a connection, as a browser's RTCIceServer names it. */
export interface IceServer {
	urls: string | string[];
}

/**
 * How a connection reached the other peer: inside the same network, directly over IPv4 or IPv6, or
 * through the owner's relay (TURN) server.
 */
import type { PeerPath, RelayTry } from "./prefs.ts";
export type { PeerPath, RelayTry };

/**
 * A relay (TURN) server of the owner's own: where it is, and the user name and password it takes.
 * It is reached over UDP: the library is built on libjuice, which has no TURN over TCP or TLS. Only
 * the computer's side has one.
 */
export interface RelayServer {
	hostname: string;
	port: number;
	username: string;
	password: string;
}

/** Message-framed bulk data channel (`pine-bulk`) with bounded SCTP backpressure. */
export interface BulkChannel {
	/** Sends one binary frame (`<= PIECE` bytes), waiting while the channel buffer exceeds `BULK_HIGH`. */
	send(frame: Buffer | Uint8Array): Promise<void>;
	/** Registers the handler for incoming binary frames (delivers any frames buffered since open). */
	onMessage(fn: (frame: Buffer) => void): void;
	/** Ends the channel and peer connection. */
	close(): void;
}

/** The two-channel native access pair (`pine-control` byte stream + `pine-bulk` framed channel). */
export interface NativeChannels {
	control: Duplex;
	bulk: BulkChannel;
}

export interface Peer {
	/** Hands this peer a message the other one sent. */
	signal(d: Signal): void;
	/** The native `pine-control` + `pine-bulk` channels, once both are open. */
	native: Promise<NativeChannels>;
	/** The path the connection chose, once it is connected. */
	path(): PeerPath | undefined;
	/** Ends the connection; the other peer's stream ends with it. */
	close(): void;
	/** Settles when the connection is closed, from either side. */
	closed: Promise<void>;
}

export interface PeerOptions {
	/** The servers that help (STUN). Empty: only the addresses of this computer's own interfaces. */
	ice: IceServer[];
	/**
	 * The owner's relay server, besides `ice`: the computer reserves an address on it and offers it as
	 * one more candidate. ICE still prefers a direct path; the relay is used where none is found.
	 */
	relay?: RelayServer;
	/** Tests only: no candidate but the relay's, so that two peers on one computer can only meet through it. */
	onlyRelay?: boolean;
	/** Sends a message to the other peer (through the meeting service). */
	send(d: Signal): void;
	/** How long the channel may take to open, in milliseconds. */
	timeoutMs?: number;
}

/** Native access control channel (auth, pairing, heartbeat, RPC headers/small responses, events). */
export const CONTROL_LABEL = "pine-control";
/** Native access bulk channel (large API payloads, media, downloads — isolated from control). */
export const BULK_LABEL = "pine-bulk";

/** The computer's side: waits for the client's offer and `pine-control` + `pine-bulk`. */
export function answer(options: PeerOptions): Peer {
	return start(options, "answer");
}

/** The client's native side, for tests and Node clients: makes the offer with `pine-control` + `pine-bulk`. */
export function offerNative(options: PeerOptions): Peer {
	return start(options, "offer-native");
}

function start(options: PeerOptions, mode: "answer" | "offer-native"): Peer {
	const ndc = requireDatachannel();
	acquireNdc(ndc);
	let pc: PeerConnection;
	try {
		pc = new ndc.PeerConnection(nextPeerId("pine"), {
			iceServers: iceServersOf(options.ice, options.relay),
			mtu: PEER_MTU,
			...(options.onlyRelay ? { iceTransportPolicy: "relay" as const } : {}),
		});
	} catch (e) {
		releaseNdc(ndc);
		throw e;
	}
	let done = false;
	let opened = false;
	let stream: ChannelStream | undefined;
	let bulkStream: NativeBulkChannel | undefined;
	// Reserve accepted channels before they open. Rejected channels are closed immediately.
	const taken = new Set<DataChannel>();
	let controlDc: DataChannel | undefined;
	let bulkDc: DataChannel | undefined;
	let controlOpen = false;
	let bulkOpen = false;

	const overlayTimers = new Set<ReturnType<typeof setTimeout>>();
	let overlayDeadline = Date.now() + OVERLAY_DELAY_MS;
	const clearOverlayTimers = () => {
		for (const t of overlayTimers) clearTimeout(t);
		overlayTimers.clear();
	};
	const afterOverlayDelay = (fn: () => void) => {
		const wait = overlayDeadline - Date.now();
		if (wait <= 0) {
			if (!done) fn();
			return;
		}
		const t = setTimeout(() => {
			overlayTimers.delete(t);
			if (!done && !opened) fn();
		}, wait);
		overlayTimers.add(t);
	};

	let resolveClosed!: () => void;
	const closed = new Promise<void>((r) => (resolveClosed = r));

	let resolveNative!: (n: NativeChannels) => void;
	let rejectNative!: (e: Error) => void;
	const native = new Promise<NativeChannels>((res, rej) => ((resolveNative = res), (rejectNative = rej)));
	native.catch(() => {});

	const close = (why?: string) => {
		if (done) return;
		done = true;
		clearTimeout(timer);
		clearOverlayTimers();
		const err = new Error(why ?? "the connection closed before the channel opened");
		rejectNative(err);
		stream?.gone();
		bulkStream?.gone();
		closePeer(pc, [...taken]);
		releaseNdc(ndc);
		resolveClosed();
	};
	const timer = setTimeout(() => close("no channel opened in time"), options.timeoutMs ?? 30_000);

	const maybeOpenNative = () => {
		if (done || opened || !controlDc || !bulkDc || !controlOpen || !bulkOpen) return;
		opened = true;
		clearTimeout(timer);
		clearOverlayTimers();
		stream = new ChannelStream(controlDc, () => close());
		bulkStream = new NativeBulkChannel(bulkDc, () => close(), () => stream?.buffered() ?? 0);
		resolveNative({ control: stream, bulk: bulkStream });
	};

	const takeNative = (dc: DataChannel) => {
		const lbl = dc.getLabel();
		if (done || (lbl !== CONTROL_LABEL && lbl !== BULK_LABEL)) {
			dc.close();
			return;
		}
		if (lbl === CONTROL_LABEL) {
			if (controlDc) {
				dc.close();
				return;
			}
			controlDc = dc;
			taken.add(dc);
			const onOpen = () => {
				controlOpen = true;
				maybeOpenNative();
			};
			if (dc.isOpen()) onOpen();
			else dc.onOpen(onOpen);
		} else {
			if (bulkDc) {
				dc.close();
				return;
			}
			bulkDc = dc;
			taken.add(dc);
			const onOpen = () => {
				bulkOpen = true;
				maybeOpenNative();
			};
			if (dc.isOpen()) onOpen();
			else dc.onOpen(onOpen);
		}
	};

	pc.onLocalDescription((sdp, type) => !done && options.send({ sdp: { type, sdp: deprioritizeOverlaySdp(sdp) } }));
	pc.onLocalCandidate((candidate, mid) => {
		if (done) return;
		const clean = deprioritizeOverlayCandidate(candidate);
		const send = () => !done && options.send({ ice: { candidate: clean, sdpMid: mid, sdpMLineIndex: 0 } });
		if (isOverlayHostCandidate(candidate)) afterOverlayDelay(send);
		else send();
	});
	pc.onStateChange((state) => {
		if (state === "closed" || state === "failed") close(`the connection ${state}`);
	});
	if (mode === "answer") {
		pc.onDataChannel(takeNative);
	} else {
		try {
			const c = pc.createDataChannel(CONTROL_LABEL);
			const b = pc.createDataChannel(BULK_LABEL);
			takeNative(c);
			takeNative(b);
		} catch (e) {
			close();
			throw e;
		}
	}

	return {
		signal(d) {
			if (done || !d || typeof d !== "object") return;
			try {
				if ("sdp" in d && d.sdp && typeof d.sdp.sdp === "string" && (d.sdp.type === "offer" || d.sdp.type === "answer")) {
					if (!opened) overlayDeadline = Date.now() + OVERLAY_DELAY_MS;
					pc.setRemoteDescription(deprioritizeOverlaySdp(d.sdp.sdp), d.sdp.type);
				}
				// An empty candidate is a browser's "no more candidates": there is nothing to add.
				else if ("ice" in d && d.ice && typeof d.ice.candidate === "string" && d.ice.candidate) {
					const raw = d.ice.candidate;
					const mid = d.ice.sdpMid ?? "0";
					const clean = deprioritizeOverlayCandidate(raw);
					const add = () => {
						try {
							if (!done) pc.addRemoteCandidate(clean, mid);
						} catch {}
					};
					if (isOverlayHostCandidate(raw)) afterOverlayDelay(add);
					else add();
				}
			} catch {
				// A message that does not fit this connection changes nothing: the connection times out.
			}
		},
		native,
		path() {
			if (done) return undefined;
			const pair = pc.getSelectedCandidatePair();
			return pair ? pathOfPair(pair) : undefined;
		},
		close: () => close(),
		closed,
	};
}

/**
 * The servers a connection is handed: the STUN servers of the service's list, and a TURN entry from
 * the owner's own setting alone (`relay`), never from the service's list.
 */
export function iceServersOf(ice: IceServer[], relay?: RelayServer): Array<string | IceServerConfig> {
	const servers: Array<string | IceServerConfig> = ice.flatMap((s) => (Array.isArray(s.urls) ? s.urls : [s.urls])).filter((u) => /^stuns?:/.test(u));
	if (relay) servers.push(iceServerOf(relay));
	return servers;
}

/**
 * The relay as node-datachannel takes it: an object, so that no user name or password is written
 * into a URL. Both are always strings, empty or not: the library throws for a relay without both.
 */
export function iceServerOf(relay: RelayServer): IceServerConfig {
	return { hostname: relay.hostname, port: relay.port, relayType: "TurnUdp", username: relay.username, password: relay.password };
}

/**
 * What a try of a relay found (defined in `./prefs.ts`). `usable`: it gave this computer an address. `refused`: it answered
 * and gave none, which a TURN server does when the user name or password is wrong (the library does
 * not say which error the server sent, so another refusal reads the same). `silent`: nothing came
 * back in time. `unknown`: its name was not found. `unavailable`: the library cannot run here.
 */

/**
 * Tries to reserve an address on a relay: a connection of its own that gathers relay candidates
 * only, closed as soon as one comes, or gathering ends without one, or `ms` is over. Never throws,
 * and says nothing of the password.
 */
export async function tryRelay(relay: RelayServer, ms = 5000): Promise<RelayTry> {
	let ndc: NdcModule;
	try {
		ndc = requireDatachannel();
	} catch {
		return "unavailable";
	}
	if (!net.isIP(relay.hostname)) {
		try {
			await lookup(relay.hostname);
		} catch {
			return "unknown";
		}
	}
	acquireNdc(ndc);
	let pc: PeerConnection;
	try {
		pc = new ndc.PeerConnection(nextPeerId("pine-relay"), { iceServers: [iceServerOf(relay)], iceTransportPolicy: "relay", mtu: PEER_MTU });
	} catch {
		releaseNdc(ndc);
		return "refused";
	}
	return new Promise<RelayTry>((resolve) => {
		let done = false;
		let dc: DataChannel | undefined;
		const end = (result: RelayTry) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			// Closed outside the library's own callback, which may be the one ending the try. The
			// channel first: one left to the library's cleanup after its connection closed is freed
			// memory there, and the app crashes. Resolve only after closing so callers never race
			// teardown against a subsequent try or server shutdown.
			setImmediate(() => {
				try {
					pc.onLocalCandidate(() => {});
					pc.onGatheringStateChange(() => {});
				} catch {
					// already closed
				}
				closePeer(pc, dc ? [dc] : []);
				releaseNdc(ndc);
				resolve(result);
			});
		};
		const timer = setTimeout(() => end("silent"), ms);
		pc.onLocalCandidate((candidate) => / typ relay\b/.test(candidate) && end("usable"));
		pc.onGatheringStateChange((state) => state === "complete" && end("refused"));
		try {
			// A channel is what starts gathering; it never opens.
			dc = pc.createDataChannel("relay-try");
		} catch {
			end("refused");
		}
	});
}

/** The path of the pair a connection chose: through the relay when either end is an address on it, else by the addresses. */
export function pathOfPair(pair: { local: { type: string; address: string }; remote: { type: string; address: string } }): PeerPath {
	if (pair.local.type === "relay" || pair.remote.type === "relay") return "relay";
	return pathOf(pair.remote.address, pair.local.address);
}

/** Same network when the other peer's address is one no network outside would hand out. */
export function pathOf(remote: string, local: string): PeerPath {
	const [r, l] = [plainAddress(remote), plainAddress(local)];
	if (nearby(r) && nearby(l)) return "lan";
	return net.isIPv6(r) ? "ipv6" : "ipv4";
}

function nearby(a: string): boolean {
	if (net.isIPv4(a)) {
		const [x, y] = a.split(".").map(Number);
		return x === 10 || x === 127 || (x === 172 && y >= 16 && y < 32) || (x === 192 && y === 168) || (x === 169 && y === 254);
	}
	return a === "::1" || /^fe[89ab]/.test(a) || (/^f[cd]/.test(a) && !isOverlayAddress(a));
}

/** Coordinates `onBufferedAmountLow` with a fallback poll for SCTP drain events. */
class DrainWatcher {
	#dc: DataChannel;
	#closed = false;
	#waiters: Array<{ threshold: number; wake: () => void }> = [];
	#poll: ReturnType<typeof setInterval> | undefined;

	constructor(dc: DataChannel, low: number) {
		this.#dc = dc;
		dc.setBufferedAmountLowThreshold(low);
		dc.onBufferedAmountLow(() => this.#check());
	}

	wait(threshold: number, wake: () => void): void {
		if (this.#closed) return wake();
		this.#waiters.push({ threshold, wake });
		if (!this.#poll) {
			this.#poll = setInterval(() => this.#check(), DRAIN_POLL_MS);
			this.#poll.unref?.();
		}
	}

	#check(): void {
		const amount = this.#closed ? 0 : this.#dc.bufferedAmount();
		const pending = this.#waiters;
		const stay: typeof pending = [];
		const ready: Array<() => void> = [];
		for (const w of pending) {
			if (this.#closed || amount <= w.threshold) ready.push(w.wake);
			else stay.push(w);
		}
		this.#waiters = stay;
		if (!stay.length && this.#poll) {
			clearInterval(this.#poll);
			this.#poll = undefined;
		}
		for (const wake of ready) wake();
	}

	close(): void {
		if (this.#closed) return;
		this.#closed = true;
		this.#check();
	}
}

/** A data channel as a byte stream: writes cut into pieces, and held while the channel is full. */
class ChannelStream extends Duplex {
	#dc: DataChannel;
	#drain: DrainWatcher;
	#onGone: () => void;
	#over = false;
	#gathering = false;

	constructor(dc: DataChannel, onGone: () => void) {
		super({ allowHalfOpen: false });
		this.#dc = dc;
		this.#drain = new DrainWatcher(dc, LOW);
		this.#onGone = onGone;
		// A data channel cannot be paused: what arrives is held by the stream until it is read.
		// Native control framing keeps that small.
		dc.onMessage((msg) => {
			if (!this.#over) this.push(typeof msg === "string" ? Buffer.from(msg) : Buffer.from(msg as ArrayBuffer));
		});
		dc.onClosed(() => this.#onGone());
		dc.onError(() => this.#onGone());
	}

	buffered(): number {
		return this.#over ? 0 : this.#dc.bufferedAmount();
	}

	/** The channel or the connection is gone: the readable side ends, and nothing more is written. */
	gone() {
		if (this.#over) return;
		this.#over = true;
		this.#drain.close();
		// Ended, not destroyed: what arrived before is still read to the end.
		this.push(null);
	}

	override _read() {}

	/**
	 * What is written in one turn of the event loop goes out together (`_writev`). ssh2 writes a packet in
	 * three parts, and a message each sent them as three datagrams back to back: some home routers drop
	 * about half of such a run between two devices on their Wi-Fi, and each loss costs a quarter of a second.
	 */
	override write(...args: any[]): boolean {
		if (!this.#gathering && !this.#over) {
			this.#gathering = true;
			this.cork();
			setImmediate(() => {
				this.#gathering = false;
				this.uncork();
			});
		}
		return (super.write as (...args: any[]) => boolean)(...args);
	}

	/** What was written just before (SSH's goodbye) still goes out. */
	override destroy(error?: Error): this {
		if (this.#gathering) this.uncork();
		return super.destroy(error);
	}

	override _writev(chunks: Array<{ chunk: Buffer; encoding: BufferEncoding }>, callback: (e?: Error | null) => void) {
		this._write(Buffer.concat(chunks.map((c) => c.chunk)), "utf8", callback);
	}

	override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (e?: Error | null) => void) {
		let at = 0;
		const next = () => {
			if (this.#over) return callback(new Error("the channel is closed"));
			try {
				while (at < chunk.length) {
					if (this.#dc.bufferedAmount() > HIGH) {
						this.#drain.wait(LOW, next);
						return;
					}
					const piece = chunk.subarray(at, at + PIECE);
					at += piece.length;
					this.#dc.sendMessageBinary(piece);
				}
			} catch (e) {
				return callback(e instanceof Error ? e : new Error(String(e)));
			}
			callback();
		};
		next();
	}

	/** The writer is done: what waits in the channel is sent first, then the connection closes. */
	override _final(callback: () => void) {
		const finish = () => (this.#onGone(), callback());
		if (this.#over) return finish();
		// Arm the notification before checking the amount: the native sender drains concurrently.
		this.#dc.setBufferedAmountLowThreshold(0);
		if (this.#dc.bufferedAmount() === 0) return finish();
		this.#drain.wait(0, finish);
	}

	override _destroy(error: Error | null, callback: (e: Error | null) => void) {
		if (!this.#over) {
			this.#over = true;
			this.#drain.close();
			this.#onGone();
		}
		callback(error);
	}
}

/** Framed binary channel (`pine-bulk`) with bounded SCTP backpressure. */
class NativeBulkChannel implements BulkChannel {
	#dc: DataChannel;
	#drain: DrainWatcher;
	#onGone: () => void;
	#controlBuffered: () => number;
	#over = false;
	#handler: ((frame: Buffer) => void) | undefined;
	#pending: Buffer[] = [];

	constructor(dc: DataChannel, onGone: () => void, controlBuffered: () => number = () => 0) {
		this.#dc = dc;
		this.#drain = new DrainWatcher(dc, BULK_LOW);
		this.#onGone = onGone;
		this.#controlBuffered = controlBuffered;
		dc.onMessage((msg) => {
			if (this.#over) return;
			const frame = typeof msg === "string" ? Buffer.from(msg) : Buffer.from(msg as ArrayBuffer);
			if (this.#handler) this.#handler(frame);
			else this.#pending.push(frame);
		});
		dc.onClosed(() => this.#onGone());
		dc.onError(() => this.#onGone());
	}

	onMessage(fn: (frame: Buffer) => void): void {
		this.#handler = fn;
		if (this.#pending.length) {
			const queued = this.#pending;
			this.#pending = [];
			for (const frame of queued) fn(frame);
		}
	}

	close(): void {
		this.#onGone();
	}

	gone(): void {
		if (this.#over) return;
		this.#over = true;
		this.#pending.length = 0;
		this.#drain.close();
	}

	async send(frame: Buffer | Uint8Array): Promise<void> {
		if (frame.length > PIECE) throw new Error(`bulk frame exceeds ${PIECE} bytes`);
		while (!this.#over && (this.#dc.bufferedAmount() > BULK_HIGH || this.#controlBuffered() > 0)) {
			await new Promise<void>((resolve) => this.#drain.wait(BULK_LOW, resolve));
		}
		if (this.#over) throw new Error("the bulk channel is closed");
		const buf = Buffer.isBuffer(frame) ? frame : Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength);
		this.#dc.sendMessageBinary(buf);
		// Yield a turn so incoming `pine-control` frames (pings, RPCs, bulk_ack) preempt bulk bursts.
		await new Promise<void>((resolve) => setImmediate(resolve));
	}
}
