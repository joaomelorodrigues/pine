// Peer transports:
// - WebRTC DataChannel over `/meet/` signaling (optional `node-datachannel`, graceful disable if absent)
// - Direct SSH (`ssh <host> pine peer stdio`, strict host validation reusing `src/remote.ts`)
// - Bonjour LAN discovery (`_pine-peer._tcp`, pure JS `bonjour-service`, ADR 0005)
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { Duplex } from "node:stream";
import { Bonjour } from "bonjour-service";
import WebSocket from "ws";
import type { DataChannel, PeerConnection } from "node-datachannel";
import { BONJOUR_PEER_TYPE, normalizeMeetService } from "./peer-pairing.ts";
import { PeerError, type PeerIdentity, signMeetProof } from "./peer-protocol.ts";
import { sshArgs, sshHost } from "./remote.ts";
import { errText, type Logger } from "./util.ts";

export type Signal =
	| { sdp: { type: string; sdp: string } }
	| { ice: { candidate: string; sdpMid: string | null; sdpMLineIndex: number | null } };

const CHANNEL_LABEL = "pine-peer";
const PIECE = 16 * 1024;
const HIGH = 1024 * 1024;
const LOW = 256 * 1024;
const DEFAULT_STUN = ["stun:stun.cloudflare.com:3478"];
const CONNECT_TIMEOUT_MS = 20_000;

type NdcModule = typeof import("node-datachannel");
let ndcCached: NdcModule | null | undefined;
let ndcError: string | undefined;
let ndcLive = 0;
let ndcCount = 0;
let ndcCleanupTimer: NodeJS.Immediate | undefined;

/** Dynamically load `node-datachannel` from optionalDependencies. Returns undefined if unavailable. */
function loadDatachannel(): NdcModule | undefined {
	if (ndcCached !== undefined) return ndcCached ?? undefined;
	try {
		ndcCached = createRequire(import.meta.url)("node-datachannel") as NdcModule;
		return ndcCached;
	} catch (err) {
		ndcCached = null;
		ndcError = errText(err);
		return undefined;
	}
}

export function webrtcAvailable(): boolean {
	return loadDatachannel() !== undefined;
}

export function webrtcReason(): string | undefined {
	loadDatachannel();
	return ndcError;
}

function acquireNdc() {
	if (ndcCleanupTimer) {
		clearImmediate(ndcCleanupTimer);
		ndcCleanupTimer = undefined;
	}
	ndcLive++;
}

function releaseNdc(ndc: NdcModule) {
	ndcLive = Math.max(0, ndcLive - 1);
	if (ndcCleanupTimer) clearImmediate(ndcCleanupTimer);
	ndcCleanupTimer = setImmediate(() => {
		ndcCleanupTimer = undefined;
		if (ndcLive === 0) {
			try {
				ndc.cleanup();
			} catch {}
		}
	});
	ndcCleanupTimer.unref?.();
}

/** Wrap an open node-datachannel DataChannel into a backpressure-aware Node Duplex byte stream. */
function wrapDataChannel(pc: PeerConnection, dc: DataChannel, onClose: () => void): Duplex {
	let resumeWrite: (() => void) | undefined;
	let closed = false;
	const endBoth = () => {
		if (closed) return;
		closed = true;
		resumeWrite?.();
		resumeWrite = undefined;
		try {
			dc.close();
		} catch {}
		try {
			pc.close();
		} catch {}
		onClose();
	};

	const stream = new Duplex({
		read() {},
		write(chunk: Buffer | string, _enc, cb) {
			if (closed || !dc.isOpen()) return cb(new PeerError("offline", "peer data channel closed"));
			const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			let offset = 0;
			const pump = () => {
				try {
					while (offset < buf.length) {
						if (closed || !dc.isOpen()) return cb(new PeerError("offline", "peer data channel closed"));
						if (dc.bufferedAmount() > HIGH) {
							resumeWrite = pump;
							return;
						}
						const slice = buf.subarray(offset, Math.min(buf.length, offset + PIECE));
						dc.sendMessageBinary(slice);
						offset += slice.length;
					}
					cb();
				} catch (err) {
					cb(err instanceof Error ? err : new Error(String(err)));
				}
			};
			pump();
		},
		destroy(err, cb) {
			endBoth();
			cb(err);
		},
	});

	dc.setBufferedAmountLowThreshold(LOW);
	dc.onBufferedAmountLow(() => {
		const fn = resumeWrite;
		resumeWrite = undefined;
		fn?.();
	});
	dc.onMessage((msg) => {
		if (closed) return;
		const buf = Buffer.isBuffer(msg)
			? msg
			: msg instanceof Uint8Array
				? Buffer.from(msg.buffer, msg.byteOffset, msg.byteLength)
				: Buffer.from(String(msg), "utf8");
		stream.push(buf);
	});
	dc.onClosed(() => {
		if (!stream.destroyed) stream.push(null);
		endBoth();
	});
	dc.onError((e) => {
		if (!stream.destroyed) stream.destroy(new PeerError("offline", String(e)));
		endBoth();
	});
	pc.onStateChange((state) => {
		if (state === "closed" || state === "failed") {
			if (!stream.destroyed) stream.destroy(new PeerError("offline", `WebRTC state: ${state}`));
			endBoth();
		}
	});
	return stream;
}

async function fetchIceServers(serviceUrl: string): Promise<string[]> {
	try {
		const res = await fetch(`${serviceUrl}/meet/config`, { signal: AbortSignal.timeout(4000) });
		if (!res.ok) return DEFAULT_STUN;
		const body = (await res.json()) as { ice?: Array<{ urls?: string | string[] }> };
		const urls = (body.ice ?? []).flatMap((s) => (Array.isArray(s.urls) ? s.urls : s.urls ? [s.urls] : []));
		return urls.length ? urls : DEFAULT_STUN;
	} catch {
		return DEFAULT_STUN;
	}
}

function createRtcPair(
	mode: "offer" | "answer",
	iceServers: string[],
	sendSignal: (d: Signal) => void,
	timeoutMs = CONNECT_TIMEOUT_MS,
): { signal(d: Signal): void; stream: Promise<Duplex>; close(): void } {
	const ndc = loadDatachannel();
	if (!ndc) throw new PeerError("offline", `WebRTC is unavailable on this system (${ndcError || "node-datachannel missing"})`);
	acquireNdc();
	let released = false;
	const doneRelease = () => {
		if (released) return;
		released = true;
		releaseNdc(ndc);
	};

	const pc = new ndc.PeerConnection(`pine-peer-${++ndcCount}`, { iceServers });
	const queuedIce: Array<{ candidate: string; sdpMid: string | null }> = [];
	let remoteDescSet = false;
	let settled = false;
	let resolveStream!: (s: Duplex) => void;
	let rejectStream!: (e: Error) => void;
	const stream = new Promise<Duplex>((res, rej) => {
		resolveStream = res;
		rejectStream = rej;
	});

	const timer = setTimeout(() => {
		if (settled) return;
		settled = true;
		try {
			pc.close();
		} catch {}
		doneRelease();
		rejectStream(new PeerError("offline", "WebRTC peer connection timed out"));
	}, timeoutMs);
	timer.unref?.();

	const finishOpen = (dc: DataChannel) => {
		if (settled) return;
		settled = true;
		clearTimeout(timer);
		resolveStream(wrapDataChannel(pc, dc, doneRelease));
	};
	const fail = (err: Error) => {
		if (settled) return;
		settled = true;
		clearTimeout(timer);
		try {
			pc.close();
		} catch {}
		doneRelease();
		rejectStream(err);
	};

	pc.onLocalDescription((sdp, type) => {
		sendSignal({ sdp: { type, sdp } });
	});
	pc.onLocalCandidate((candidate, sdpMid) => {
		if (candidate) sendSignal({ ice: { candidate, sdpMid: sdpMid || "0", sdpMLineIndex: 0 } });
	});
	pc.onStateChange((state) => {
		if (!settled && (state === "failed" || state === "closed")) {
			fail(new PeerError("offline", `WebRTC connection ${state}`));
		}
	});

	if (mode === "offer") {
		const dc = pc.createDataChannel(CHANNEL_LABEL);
		dc.onOpen(() => finishOpen(dc));
		dc.onError((e) => fail(new PeerError("offline", String(e))));
		dc.onClosed(() => fail(new PeerError("offline", "data channel closed before open")));
	} else {
		pc.onDataChannel((dc) => {
			if (dc.getLabel() !== CHANNEL_LABEL) return;
			if (dc.isOpen()) finishOpen(dc);
			else {
				dc.onOpen(() => finishOpen(dc));
				dc.onError((e) => fail(new PeerError("offline", String(e))));
			}
		});
	}

	return {
		signal(d: Signal) {
			try {
				if ("sdp" in d && d.sdp) {
					pc.setRemoteDescription(d.sdp.sdp, d.sdp.type as any);
					remoteDescSet = true;
					for (const c of queuedIce.splice(0)) {
						try {
							pc.addRemoteCandidate(c.candidate, c.sdpMid || "0");
						} catch {}
					}
				} else if ("ice" in d && d.ice?.candidate) {
					if (!remoteDescSet) queuedIce.push({ candidate: d.ice.candidate, sdpMid: d.ice.sdpMid });
					else pc.addRemoteCandidate(d.ice.candidate, d.ice.sdpMid || "0");
				}
			} catch (err) {
				fail(err instanceof Error ? err : new Error(String(err)));
			}
		},
		stream,
		close() {
			fail(new PeerError("offline", "peer signaling closed"));
		},
	};
}

function wsUrlFor(serviceUrl: string, pathname: string, id: string): string {
	const u = new URL(serviceUrl);
	u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
	u.pathname = pathname;
	u.searchParams.set("id", id);
	return u.toString();
}

/**
 * Passive `/meet/host` listener: proves ownership of `identity` and accepts incoming WebRTC
 * DataChannel connections from peers, handing each open `Duplex` to `onStream`.
 */
export class MeetHost {
	private identity: PeerIdentity;
	private service: string;
	private log: Logger;
	private onStream: (stream: Duplex) => void;
	private onStatus?: (online: boolean) => void;
	private ws?: WebSocket;
	private stopped = false;
	private online = false;
	private backoffMs = 1000;
	private reconnectTimer?: ReturnType<typeof setTimeout>;
	private iceServers: string[] = DEFAULT_STUN;
	private sessions = new Map<string, ReturnType<typeof createRtcPair>>();

	constructor(opts: {
		identity: PeerIdentity;
		service: string;
		log: Logger;
		onStream: (stream: Duplex) => void;
		onStatus?: (online: boolean) => void;
	}) {
		this.identity = opts.identity;
		this.service = normalizeMeetService(opts.service);
		this.log = opts.log;
		this.onStream = opts.onStream;
		this.onStatus = opts.onStatus;
	}

	get isOnline(): boolean {
		return this.online;
	}

	start(): void {
		if (!webrtcAvailable()) {
			this.log.info(`WebRTC peer host disabled (${webrtcReason() || "node-datachannel not installed"})`);
			return;
		}
		this.stopped = false;
		void this.connect();
	}

	stop(): void {
		this.stopped = true;
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = undefined;
		}
		for (const s of this.sessions.values()) s.close();
		this.sessions.clear();
		try {
			this.ws?.close();
		} catch {}
		this.ws = undefined;
		this.setOnline(false);
	}

	private setOnline(value: boolean) {
		if (this.online === value) return;
		this.online = value;
		this.onStatus?.(value);
	}

	private scheduleReconnect() {
		if (this.stopped) return;
		const delay = this.backoffMs;
		this.backoffMs = Math.min(this.backoffMs * 2, 30_000);
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = undefined;
			if (!this.stopped) void this.connect();
		}, delay);
		this.reconnectTimer.unref?.();
	}

	private async connect(): Promise<void> {
		if (this.stopped) return;
		this.iceServers = await fetchIceServers(this.service);
		if (this.stopped) return;
		const url = wsUrlFor(this.service, "/meet/host", this.identity.peerId);
		const origin = new URL(this.service).origin;
		const ws = new WebSocket(url);
		this.ws = ws;

		ws.on("message", (raw) => {
			let msg: any;
			try {
				msg = JSON.parse(String(raw));
			} catch {
				return;
			}
			if (msg?.t === "challenge" && typeof msg.nonce === "string") {
				const proof = signMeetProof(this.identity, msg.nonce, origin);
				ws.send(JSON.stringify({ t: "proof", ...proof }));
			} else if (msg?.t === "waiting") {
				this.backoffMs = 1000;
				this.setOnline(true);
				this.log.info(`peer WebRTC host listening at ${this.service} (id ${this.identity.peerId.slice(0, 8)})`);
			} else if (msg?.t === "open" && typeof msg.s === "string") {
				const sid: string = msg.s;
				try {
					const pair = createRtcPair("answer", this.iceServers, (d) => {
						if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "signal", s: sid, d }));
					});
					this.sessions.set(sid, pair);
					pair.stream
						.then((stream) => {
							this.sessions.delete(sid);
							this.onStream(stream);
						})
						.catch(() => {
							this.sessions.delete(sid);
						});
				} catch (err) {
					this.log.warn(`failed to accept incoming peer WebRTC session: ${errText(err)}`);
				}
			} else if (msg?.t === "signal" && typeof msg.s === "string" && msg.d) {
				this.sessions.get(msg.s)?.signal(msg.d as Signal);
			} else if (msg?.t === "close" && typeof msg.s === "string") {
				const s = this.sessions.get(msg.s);
				if (s) {
					this.sessions.delete(msg.s);
					s.close();
				}
			}
		});

		ws.on("error", (err) => {
			if (!this.stopped) this.log.debug(`peer meet host socket error: ${errText(err)}`);
		});

		ws.on("close", (code) => {
			this.setOnline(false);
			if (this.ws === ws) this.ws = undefined;
			if (!this.stopped && code !== 4409) this.scheduleReconnect();
		});
	}
}

/** Dial a remote peer over `/meet/join` + WebRTC DataChannel and resolve with the open Duplex byte stream. */
export async function dialWebRtcPeer(
	serviceUrl: string,
	targetPeerId: string,
	peerLabel: string,
	timeoutMs = CONNECT_TIMEOUT_MS,
): Promise<Duplex> {
	if (!webrtcAvailable()) {
		throw new PeerError("offline", `cannot reach peer "${peerLabel}" via P2P: node-datachannel is not available on this system`);
	}
	const service = normalizeMeetService(serviceUrl);
	const iceServers = await fetchIceServers(service);
	const url = wsUrlFor(service, "/meet/join", targetPeerId);

	return await new Promise<Duplex>((resolve, reject) => {
		let settled = false;
		let pair: ReturnType<typeof createRtcPair> | undefined;
		const ws = new WebSocket(url);
		const timer = setTimeout(() => {
			fail(new PeerError("offline", `peer "${peerLabel}" is offline (signaling timed out)`));
		}, timeoutMs);
		timer.unref?.();

		const fail = (err: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			pair?.close();
			try {
				ws.close();
			} catch {}
			reject(err);
		};

		ws.on("message", (raw) => {
			let msg: any;
			try {
				msg = JSON.parse(String(raw));
			} catch {
				return;
			}
			if (msg?.t === "ready") {
				try {
					pair = createRtcPair(
						"offer",
						iceServers,
						(d) => {
							if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: "signal", d }));
						},
						timeoutMs,
					);
					pair.stream
						.then((stream) => {
							if (settled) {
								stream.destroy();
								return;
							}
							settled = true;
							clearTimeout(timer);
							try {
								ws.close();
							} catch {}
							resolve(stream);
						})
						.catch(fail);
				} catch (err) {
					fail(err instanceof Error ? err : new Error(String(err)));
				}
			} else if (msg?.t === "signal" && msg.d) {
				pair?.signal(msg.d as Signal);
			}
		});

		ws.on("error", () => fail(new PeerError("offline", `peer "${peerLabel}" is offline`)));
		ws.on("close", (code) => {
			if (!settled) {
				const reason = code === 4404 ? `peer "${peerLabel}" is offline` : `peer "${peerLabel}" is unreachable (meet code ${code})`;
				fail(new PeerError("offline", reason));
			}
		});
	});
}

/** Remote shell command for SSH peer stdio: resolves login PATH + nvm, falls back to Pine.app on macOS, and execs `pine peer stdio`. */
export const SSH_PEER_SCRIPT = [
	`p=$("\${SHELL:-/bin/sh}" -l -c "printenv PATH" </dev/null 2>/dev/null | tail -n 1)`,
	`[ -n "$p" ] || p=$("\${SHELL:-/bin/sh}" -c "printenv PATH" </dev/null 2>/dev/null | tail -n 1)`,
	`[ -n "$p" ] && PATH="$p" && export PATH`,
	`[ -s "$HOME/.nvm/nvm.sh" ] && . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1`,
	`if command -v pine >/dev/null 2>&1; then exec pine peer stdio; fi`,
	`for app in /Applications/Pine.app "$HOME/Applications/Pine.app"; do if [ -x "$app/Contents/Resources/node/bin/node" ] && [ -f "$app/Contents/Resources/pine/bin/pine.js" ]; then exec "$app/Contents/Resources/node/bin/node" "$app/Contents/Resources/pine/bin/pine.js" peer stdio; fi; done`,
	`echo "pine is not installed there: no pine command on its PATH or in Pine.app." >&2; exit 127`,
].join("; ");

export function sshPeerCommand(): string {
	if (/['\\!\n]/.test(SSH_PEER_SCRIPT)) throw new Error("invalid characters in ssh peer script");
	return `exec /bin/sh -c '${SSH_PEER_SCRIPT}'`;
}

/** Dial a peer directly over SSH (`ssh <host> pine peer stdio`) and return a Duplex stream over stdin/stdout. */
export function dialSshPeer(hostInput: string, peerLabel: string, overrideCmd?: { command: string; args: string[] }): Duplex {
	let cmd: string;
	let args: string[];
	if (overrideCmd) {
		cmd = overrideCmd.command;
		args = overrideCmd.args;
	} else {
		const parsed = sshHost(hostInput);
		if (!parsed) throw new PeerError("bad_request", "missing SSH host");
		cmd = "ssh";
		args = sshArgs(parsed.host, [], sshPeerCommand());
	}

	const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
	let stderr = "";
	child.stderr?.setEncoding("utf8").on("data", (d: string) => {
		stderr = (stderr + d).slice(-2000);
	});

	const stream = new Duplex({
		read() {},
		write(chunk, enc, cb) {
			if (!child.stdin || child.stdin.destroyed) return cb(new PeerError("offline", `peer "${peerLabel}" is offline`));
			child.stdin.write(chunk, enc, cb);
		},
		final(cb) {
			child.stdin?.end(cb);
		},
		destroy(err, cb) {
			try {
				child.kill("SIGTERM");
			} catch {}
			cb(err);
		},
	});

	child.stdout?.on("data", (chunk: Buffer) => stream.push(chunk));
	child.stdout?.on("end", () => stream.push(null));
	child.on("error", (err) => {
		if (!stream.destroyed) stream.destroy(new PeerError("offline", `peer "${peerLabel}" is offline (${err.message})`));
	});
	child.on("close", (code) => {
		if (!stream.destroyed) {
			if (code && code !== 0) {
				const detail = stderr.trim().split("\n").pop() || `exit ${code}`;
				stream.destroy(new PeerError("offline", `peer "${peerLabel}" is offline (${detail})`));
			} else {
				stream.push(null);
			}
		}
	});

	return stream;
}

export interface NearbyPeer {
	peerId: string;
	shortId: string;
	host?: string;
	service: string;
	nonce: string;
	seenAt: number;
}

function cleanNearbyHost(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	// Strip control chars, trailing DNS root dot, and cap length (mDNS SRV target is untrusted LAN input).
	const s = raw.replace(/[\u0000-\u001f\u007f]+/g, "").trim().replace(/\.+$/, "").slice(0, 64);
	return s || undefined;
}

function nearbyMapsEqual(a: Map<string, NearbyPeer>, b: Map<string, NearbyPeer>): boolean {
	if (a.size !== b.size) return false;
	for (const [id, x] of a) {
		const y = b.get(id);
		if (!y || x.service !== y.service || x.nonce !== y.nonce || x.host !== y.host) return false;
	}
	return true;
}

/**
 * Bonjour LAN announcer + browser for `_pine-peer._tcp` (ADR 0005).
 * Announces only `{ v, id, service, nonce }` under `Pine <shortId>` (never machine hostname),
 * and opens a multicast socket only while visible or actively browsing.
 */
export class LanPeerDiscovery {
	private peerId: string;
	private service: string;
	private log: Logger;
	private onChange?: () => void;
	private bonjour?: Bonjour;
	private published?: ReturnType<Bonjour["publish"]>;
	private browser?: { stop: () => void; update?: () => void; expire?: () => void };
	private browseRetry?: ReturnType<typeof setTimeout>;
	private browseGen = 0;
	private nonce = crypto.randomBytes(12).toString("base64url");
	private found = new Map<string, NearbyPeer>();
	private visible = false;

	constructor(peerId: string, service: string, log: Logger, onChange?: () => void) {
		this.peerId = peerId;
		this.service = normalizeMeetService(service);
		this.log = log;
		this.onChange = onChange;
	}

	get currentNonce(): string {
		return this.nonce;
	}

	setService(service: string): void {
		this.service = normalizeMeetService(service);
		if (this.visible) {
			this.unpublish();
			this.publish();
		}
	}

	setVisible(visible: boolean): void {
		if (this.visible === visible) return;
		this.visible = visible;
		if (visible) this.publish();
		else this.unpublish();
	}

	private upsertInto(map: Map<string, NearbyPeer>, svc: any, notify: boolean): void {
		const txt = svc?.txt ?? {};
		const id = typeof txt.id === "string" ? txt.id : "";
		const service = typeof txt.service === "string" ? txt.service : "";
		const nonce = typeof txt.nonce === "string" ? txt.nonce : "";
		if (!id || id === this.peerId || !service || !nonce) return;
		const host = cleanNearbyHost(svc?.host);
		const prev = map.get(id);
		const changed = !prev || prev.service !== service || prev.nonce !== nonce || prev.host !== host;
		map.set(id, { peerId: id, shortId: id.slice(0, 8), ...(host ? { host } : {}), service, nonce, seenAt: Date.now() });
		if (changed && notify) this.onChange?.();
	}

	private ensureBonjour(): Bonjour {
		if (!this.bonjour) {
			this.bonjour = new Bonjour({}, (err: unknown) => {
				this.log.debug(`LAN peer mDNS error: ${errText(err)}`);
			});
		}
		return this.bonjour;
	}

	startBrowse(): void {
		if (this.browser) return;
		try {
			const bonjour = this.ensureBonjour();
			const b = bonjour.find({ type: BONJOUR_PEER_TYPE, protocol: "tcp" }, (svc: any) => this.upsertInto(this.found, svc, true));
			b.on("txt-update", (svc: any) => this.upsertInto(this.found, svc, true));
			b.on("srv-update", (svc: any) => this.upsertInto(this.found, svc, true));
			b.on("down", (svc: any) => {
				const id = typeof svc?.txt?.id === "string" ? svc.txt.id : "";
				if (id && this.found.delete(id)) this.onChange?.();
			});
			this.browser = b;
			// Send one follow-up PTR query shortly after start so Wi-Fi multicast drops on boot don't hide peers.
			if (this.browseRetry) clearTimeout(this.browseRetry);
			this.browseRetry = setTimeout(() => {
				this.browseRetry = undefined;
				try {
					this.browser?.update?.();
				} catch {}
			}, 400);
			this.browseRetry.unref?.();
		} catch (err) {
			this.log.debug(`LAN peer browse unavailable: ${errText(err)}`);
		}
	}

	stopBrowse(): void {
		this.browseGen++;
		if (this.browseRetry) {
			clearTimeout(this.browseRetry);
			this.browseRetry = undefined;
		}
		const had = this.found.size > 0;
		try {
			this.browser?.stop();
		} catch {}
		this.browser = undefined;
		this.found.clear();
		if (had) this.onChange?.();
	}

	peekNearby(): NearbyPeer[] {
		return [...this.found.values()].sort((a, b) => a.shortId.localeCompare(b.shortId));
	}

	listNearby(): NearbyPeer[] {
		if (!this.browser) this.startBrowse();
		else {
			try {
				this.browser.update?.();
			} catch {}
		}
		return this.peekNearby();
	}

	/**
	 * Actively probe `_pine-peer._tcp` over mDNS with a fresh browser so peers that exited
	 * without a goodbye packet (bonjour-service PTR TTL is 8h) are pruned, while keeping the
	 * previous cache visible until the probe settles to avoid UI flicker.
	 */
	async scan(waitMs = 800): Promise<NearbyPeer[]> {
		const wait = Math.max(0, Math.min(3000, waitMs));
		if (wait === 0) return this.listNearby();

		const gen = ++this.browseGen;
		const fresh = new Map<string, NearbyPeer>();
		let committed = false;
		let probe: { stop: () => void; update?: () => void; expire?: () => void };

		try {
			const bonjour = this.ensureBonjour();
			const onUp = (svc: any) => this.upsertInto(committed ? this.found : fresh, svc, committed);
			const b = bonjour.find({ type: BONJOUR_PEER_TYPE, protocol: "tcp" }, onUp);
			b.on("txt-update", onUp);
			b.on("srv-update", onUp);
			b.on("down", (svc: any) => {
				const id = typeof svc?.txt?.id === "string" ? svc.txt.id : "";
				if (!id) return;
				const map = committed ? this.found : fresh;
				if (map.delete(id) && committed) this.onChange?.();
			});
			probe = b;
		} catch (err) {
			this.log.debug(`LAN peer scan unavailable: ${errText(err)}`);
			return this.peekNearby();
		}

		const secondAt = Math.min(350, Math.floor(wait / 2));
		await new Promise<void>((resolve) => {
			const t2 = secondAt > 0
				? setTimeout(() => {
						if (this.browseGen !== gen) return;
						try {
							probe.update?.();
						} catch {}
					}, secondAt)
				: undefined;
			const tEnd = setTimeout(() => {
				if (t2) clearTimeout(t2);
				resolve();
			}, wait);
			t2?.unref?.();
			tEnd.unref?.();
		});

		if (this.browseGen !== gen) {
			try {
				probe.stop();
			} catch {}
			return this.peekNearby();
		}

		const changed = !nearbyMapsEqual(this.found, fresh);
		if (this.browseRetry) {
			clearTimeout(this.browseRetry);
			this.browseRetry = undefined;
		}
		const prevBrowser = this.browser;
		committed = true;
		this.found = fresh;
		this.browser = probe;
		try {
			prevBrowser?.stop();
		} catch {}
		if (changed) this.onChange?.();
		return this.peekNearby();
	}

	stop(): void {
		this.browseGen++;
		this.visible = false;
		if (this.browseRetry) {
			clearTimeout(this.browseRetry);
			this.browseRetry = undefined;
		}
		this.unpublish();
		try {
			this.browser?.stop();
		} catch {}
		this.browser = undefined;
		try {
			this.bonjour?.destroy();
		} catch {}
		this.bonjour = undefined;
		this.found.clear();
	}

	private publish(): void {
		try {
			const bonjour = this.ensureBonjour();
			this.nonce = crypto.randomBytes(12).toString("base64url");
			const svc: any = bonjour.publish({
				name: `Pine ${this.peerId.slice(0, 8)}`,
				type: BONJOUR_PEER_TYPE,
				port: 9,
				protocol: "tcp",
				disableIPv6: true,
				txt: { v: "1", id: this.peerId, service: this.service, nonce: this.nonce },
			});
			// Set RFC 6762 cache-flush bit on unique records (SRV/TXT/A) so rotated nonces replace old cache entries cleanly.
			if (svc && typeof svc.records === "function") {
				const origRecords = svc.records.bind(svc);
				svc.records = () =>
					(origRecords() as Array<{ type?: string; flush?: boolean }>).map((r) => (r.type === "PTR" ? r : { ...r, flush: true }));
			}
			this.published = svc;
		} catch (err) {
			this.log.debug(`LAN peer publish unavailable: ${errText(err)}`);
		}
	}

	private unpublish(): void {
		const was = this.published;
		this.published = undefined;
		try {
			was?.stop();
		} catch {}
	}
}
