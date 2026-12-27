// Shared WebRTC / SCTP runtime (`node-datachannel`) used by both Pine-to-Pine peers
// (`src/peer-transport.ts`) and Remote Access (`src/access/peer.ts`).
// Sharing one loader, one global SCTP configuration, and one active-peer refcount ensures
// `ndc.cleanup()` never tears down live connections owned by the other subsystem in the same daemon.
import { createRequire } from "node:module";
import net from "node:net";
import type { DataChannel, PeerConnection } from "node-datachannel";
import { errText } from "./util.ts";

export type NdcModule = typeof import("node-datachannel");

/** Chunk size for SCTP DataChannel writes: safe across every browser, mobile, and native stack. */
export const PIECE = 16 * 1024;
/** Bounded channel high/low water marks so bursts never bloat SCTP or mobile cellular buffers. */
export const HIGH = 32 * 1024;
export const LOW = 8 * 1024;
/** Tighter bulk-channel water marks so queued bulk frames stay tiny ahead of `pine-control`. */
export const BULK_HIGH = 4 * 1024;
export const BULK_LOW = 1 * 1024;
/** Fallback drain poll interval while waiting for `onBufferedAmountLow`. */
export const DRAIN_POLL_MS = 25;
/** Conservative DTLS/SCTP MTU to avoid outer UDP fragmentation on cellular and VPN links. */
export const PEER_MTU = 1180;
/**
 * Bounded usrsctp pacing tuned for cellular/VPN links and RFC 4960 (non-I-DATA) fairness:
 * - 32 KiB `sendBufferSize` (>= 2× `PIECE`) caps in-kernel FCFS bufferbloat ahead of `pine-control`.
 * - `initialCongestionWindow: 4` and `maxBurst: 4` avoid UDP tail-drop bursts on 3 Mbps cellular shapers.
 * - `minRetransmitTimeout: 100` / `initialRetransmitTimeout: 250` match WebRTC dcsctp loss recovery
 *   instead of legacy 1 s RFC 4960 RTO stalls, paired with `maxRetransmitAttempts: 10` and
 *   `maxRetransmitTimeout: 5000` so brief mobile/Wi-Fi/VPN stalls do not abort the association in
 *   ~8 s under usrsctp's default 5-attempt cap.
 */
export const SCTP_SETTINGS = {
	sendBufferSize: 32 * 1024,
	recvBufferSize: 512 * 1024,
	initialCongestionWindow: 4,
	maxBurst: 4,
	delayedSackTime: 20,
	minRetransmitTimeout: 100,
	maxRetransmitTimeout: 5_000,
	initialRetransmitTimeout: 250,
	maxRetransmitAttempts: 10,
} as const;

/** RFC 8445 type preference below `srflx` (100) and above `relay` (0), so overlay tunnels act as fallback instead of hijacking direct WAN. */
const OVERLAY_TYPE_PREF = 50;
/** Head start (ms) given to LAN/STUN `srflx` candidates before releasing overlay `typ host` candidates, so trickle timing never lets a VPN beat direct WAN. */
export const OVERLAY_DELAY_MS = 2_500;

let ndcCached: NdcModule | null | undefined;
let ndcError: string | undefined;
let sctpConfigured = false;
let ndcLive = 0;
let ndcCount = 0;
let ndcCleanupTimer: NodeJS.Immediate | undefined;

/** Dynamically load `node-datachannel` from optionalDependencies. Returns undefined if unavailable. */
export function loadDatachannel(): NdcModule | undefined {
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

/** Loads `node-datachannel` or throws a readable error. */
export function requireDatachannel(): NdcModule {
	const ndc = loadDatachannel();
	if (!ndc) throw new Error(`Browser access cannot connect on this system: ${ndcError || "node-datachannel missing"}`);
	return ndc;
}

export function webrtcAvailable(): boolean {
	return loadDatachannel() !== undefined;
}

export function webrtcReason(): string | undefined {
	loadDatachannel();
	return ndcError;
}

function configureSctp(ndc: NdcModule): void {
	if (sctpConfigured) return;
	try {
		ndc.setSctpSettings?.(SCTP_SETTINGS);
		sctpConfigured = true;
	} catch {
		// Older bindings without setSctpSettings still work with default SCTP parameters.
	}
}

/** Monotonic peer label counter shared across subsystems. */
export function nextPeerId(prefix = "pine"): string {
	return `${prefix}-${++ndcCount}`;
}

/**
 * Increments the shared active-peer refcount, cancelling any pending `ndc.cleanup()` and ensuring
 * global SCTP settings are applied before a new `PeerConnection` is created.
 */
export function acquireNdc(ndc: NdcModule): void {
	if (ndcCleanupTimer) {
		clearImmediate(ndcCleanupTimer);
		ndcCleanupTimer = undefined;
	}
	configureSctp(ndc);
	ndcLive++;
}

/**
 * Decrements the shared active-peer refcount and schedules `ndc.cleanup()` on the next tick once
 * all peer connections across every subsystem have closed.
 */
export function releaseNdc(ndc: NdcModule): void {
	ndcLive = Math.max(0, ndcLive - 1);
	if (ndcCleanupTimer) clearImmediate(ndcCleanupTimer);
	ndcCleanupTimer = setImmediate(() => {
		ndcCleanupTimer = undefined;
		if (ndcLive === 0) {
			try {
				ndc.cleanup();
			} catch {}
			sctpConfigured = false;
		}
	});
	ndcCleanupTimer.unref?.();
}

/** Closes data channels before their PeerConnection so libdatachannel never touches freed channels. */
export function closePeer(pc: PeerConnection, channels: DataChannel[]): void {
	for (const dc of channels) {
		try {
			dc.close();
		} catch {}
	}
	try {
		pc.close();
	} catch {}
}

/** An IPv4 address written as IPv6 (`::ffff:a.b.c.d`) is the IPv4 one. */
export function plainAddress(address: string): string {
	return address.toLowerCase().replace(/^::ffff:(?=\d+\.)/, "");
}

/**
 * Tailscale/CGNAT overlay addresses (`100.64.0.0/10` and `fd7a:115c:a1e0::/48`) are virtual VPN
 * interfaces advertised by ICE as `typ host`, outranking direct WAN `typ srflx` candidates and
 * causing ICE to prune working direct Wi-Fi/WAN pairs.
 */
export function isOverlayAddress(address: string): boolean {
	const a = plainAddress(address);
	if (net.isIPv4(a)) {
		const [x, y] = a.split(".").map(Number);
		return x === 100 && y >= 64 && y < 128;
	}
	return a.startsWith("fd7a:115c:a1e0:");
}

export function isOverlayHostCandidate(candidate: string): boolean {
	const match = /^(?:a=)?candidate:\S+\s+\d+\s+\S+\s+\d+\s+(\S+)\s+\d+\s+typ\s+host(?:\s|$)/i.exec(candidate);
	return match !== null && isOverlayAddress(match[1]);
}

/** Lower the RFC 8445 priority of an overlay `typ host` ICE candidate line below `srflx` (and above `relay`). */
export function deprioritizeOverlayCandidate(candidate: string): string {
	const match = /^((?:a=)?candidate:\S+\s+\d+\s+\S+\s+)(\d+)(\s+(\S+)\s+\d+\s+typ\s+host(?:\s|$).*)$/i.exec(candidate);
	if (!match) return candidate;
	const priority = Number(match[2]);
	if (!Number.isInteger(priority) || priority < 0 || priority > 0xffffffff) return candidate;
	if (!isOverlayAddress(match[4])) return candidate;
	if ((priority >>> 24) <= OVERLAY_TYPE_PREF) return candidate;
	const lowered = ((OVERLAY_TYPE_PREF << 24) | (priority & 0x00ffffff)) >>> 0;
	return `${match[1]}${lowered}${match[3]}`;
}

/** Apply `deprioritizeOverlayCandidate` to any `a=candidate:` lines embedded in an SDP payload. */
export function deprioritizeOverlaySdp(sdp: string): string {
	return sdp.replace(/^a=candidate:[^\r\n]+/gim, (line) => deprioritizeOverlayCandidate(line));
}
