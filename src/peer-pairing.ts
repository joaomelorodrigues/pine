// Peer pairing primitives: single-use P2P invite links and ADR 0005 LAN pairing gate.
//
// Pure Node (node:crypto) with injectable clocks so expiry, single-use replay rejection,
// SAS derivation, 1-second inert Allow, and 3-refusal pause are tested deterministically.
import crypto from "node:crypto";
import type { PeerAccess, PeerApproval, PeerTrust } from "./peer-protocol.ts";

export const INVITE_TTL_MS = 10 * 60 * 1000;
export const BONJOUR_PEER_TYPE = "pine-peer";
export const LAN_ALLOW_AFTER_MS = 1000;
export const LAN_MAX_REFUSALS = 3;
export const LAN_PAUSE_MS = 10 * 60 * 1000;
export const DEFAULT_MEET_SERVICE = "https://pine-main.drcmda.workers.dev";
/** Defunct legacy default that older pine.json files may have persisted via setSettings. */
export const LEGACY_MEET_SERVICE = "https://meet.pine.sh";

/** Resolve configured peer signaling service, migrating the defunct legacy default `https://meet.pine.sh`. */
export function resolveMeetService(configured?: string, envService?: string): string {
	const clean = typeof configured === "string" ? configured.trim().replace(/\/+$/, "") : "";
	if (clean && clean.toLowerCase() !== LEGACY_MEET_SERVICE) return clean;
	const env = typeof envService === "string" ? envService.trim().replace(/\/+$/, "") : "";
	if (env && env.toLowerCase() !== LEGACY_MEET_SERVICE) return env;
	return DEFAULT_MEET_SERVICE;
}

export interface InviteOptions {
	name: string;
	label?: string;
	access?: PeerAccess;
	trust: PeerTrust;
	agents: string[];
	approval: PeerApproval;
	rateLimit: number;
	files: boolean;
	service: string;
	peerId: string;
}

export interface PendingInvite {
	id: string;
	name: string;
	label?: string;
	access?: PeerAccess;
	trust: PeerTrust;
	agents: string[];
	approval: PeerApproval;
	rateLimit: number;
	files: boolean;
	service: string;
	peerId: string;
	/** SHA-256 hex digest of the 128-bit secret; raw secret is never stored after creation except in returned link. */
	secretHash: Buffer;
	createdAt: number;
	expiresAt: number;
	used: boolean;
}

export interface CreatedInvite {
	id: string;
	name: string;
	label?: string;
	access?: PeerAccess;
	trust: PeerTrust;
	agents: string[];
	approval: PeerApproval;
	rateLimit: number;
	files: boolean;
	link: string;
	expiresAt: number;
}

export interface ParsedInviteLink {
	service: string;
	peerId: string;
	secret: string;
}

/** Normalize a meeting service URL to host[:port] for compact invite fragments, or full https URL when parsed back. */
export function normalizeMeetService(raw?: string): string {
	const value = (raw || DEFAULT_MEET_SERVICE).trim().replace(/\/+$/, "");
	const parsed = new URL(value.includes("://") ? value : `https://${value}`);
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		throw new Error("meeting service must use https:// or http://");
	}
	return parsed.origin;
}

function encodeServiceForFragment(serviceUrl: string): string {
	const u = new URL(serviceUrl);
	// Default HTTPS omits scheme for crisp links (`pine-main.drcmda.workers.dev`), explicit http:// (local dev/tests) keeps `http~host:port`.
	return u.protocol === "https:" ? u.host : `http~${u.host}`;
}

function decodeServiceFromFragment(token: string): string {
	if (!token || /[\s/\\?#]/.test(token)) throw new Error("invalid service in invite link");
	if (token.startsWith("http~")) return normalizeMeetService(`http://${token.slice(5)}`);
	return normalizeMeetService(`https://${token}`);
}

/** Build a single-use peer invite URI whose secret stays strictly in the `#` fragment (never sent to /meet/). */
export function buildInviteLink(service: string, peerId: string, secret: string): string {
	return `pine://peer#${encodeServiceForFragment(service)}.${peerId}.${secret}`;
}

/** Parse and validate a `pine://peer#<service>.<peerId>.<secret>` invite link. */
export function parseInviteLink(link: string): ParsedInviteLink {
	const text = link.trim();
	if (!text.toLowerCase().startsWith("pine://peer#")) {
		throw new Error("invite link must start with pine://peer#");
	}
	const fragment = text.slice("pine://peer#".length);
	// Split from the right: peerId and secret contain no dots; service host does (e.g. pine-main.drcmda.workers.dev).
	const lastDot = fragment.lastIndexOf(".");
	if (lastDot <= 0) throw new Error("malformed invite link");
	const secret = fragment.slice(lastDot + 1);
	const beforeSecret = fragment.slice(0, lastDot);
	const peerDot = beforeSecret.lastIndexOf(".");
	if (peerDot <= 0) throw new Error("malformed invite link");
	const peerId = beforeSecret.slice(peerDot + 1);
	const serviceToken = beforeSecret.slice(0, peerDot);

	if (!/^[A-Za-z0-9_-]{43}$/.test(peerId)) throw new Error("invalid peer id in invite link");
	if (!/^[A-Za-z0-9_-]{20,64}$/.test(secret)) throw new Error("invalid secret in invite link");
	const service = decodeServiceFromFragment(serviceToken);
	return { service, peerId, secret };
}

function hashSecret(secret: string): Buffer {
	return crypto.createHash("sha256").update(secret, "utf8").digest();
}

/** In-memory registry of single-use, time-bounded P2P peer invites with injectable clock. */
export class InviteStore {
	private invites = new Map<string, PendingInvite>();
	private now: () => number;

	constructor(now: () => number = () => Date.now()) {
		this.now = now;
	}

	create(opts: InviteOptions, ttlMs: number = INVITE_TTL_MS): CreatedInvite {
		this.prune();
		const t = this.now();
		const id = crypto.randomBytes(8).toString("hex");
		const secret = crypto.randomBytes(16).toString("base64url"); // 128-bit single-use secret
		const service = normalizeMeetService(opts.service);
		const record: PendingInvite = {
			id,
			name: opts.name,
			...(opts.label ? { label: opts.label } : {}),
			...(opts.access ? { access: opts.access } : {}),
			trust: opts.trust,
			agents: [...opts.agents],
			approval: opts.approval,
			rateLimit: opts.rateLimit,
			files: opts.files,
			service,
			peerId: opts.peerId,
			secretHash: hashSecret(secret),
			createdAt: t,
			expiresAt: t + ttlMs,
			used: false,
		};
		this.invites.set(id, record);
		return {
			id,
			name: record.name,
			...(record.label ? { label: record.label } : {}),
			...(record.access ? { access: record.access } : {}),
			trust: record.trust,
			agents: [...record.agents],
			approval: record.approval,
			rateLimit: record.rateLimit,
			files: record.files,
			link: buildInviteLink(service, opts.peerId, secret),
			expiresAt: record.expiresAt,
		};
	}

	/** Atomically verify and consume an invite secret using constant-time comparison. Single use only. */
	consume(secret: string): PendingInvite | undefined {
		if (typeof secret !== "string" || !secret) return undefined;
		const t = this.now();
		const givenHash = hashSecret(secret);
		for (const inv of this.invites.values()) {
			if (inv.used || inv.expiresAt <= t) continue;
			if (inv.secretHash.length === givenHash.length && crypto.timingSafeEqual(inv.secretHash, givenHash)) {
				inv.used = true;
				return inv;
			}
		}
		return undefined;
	}

	revoke(id: string): boolean {
		return this.invites.delete(id);
	}

	list(): Array<Omit<PendingInvite, "secretHash">> {
		this.prune();
		return [...this.invites.values()]
			.filter((inv) => !inv.used)
			.map(({ secretHash: _h, ...rest }) => rest);
	}

	prune(): void {
		const t = this.now();
		for (const [id, inv] of this.invites) {
			if (inv.used || inv.expiresAt <= t) this.invites.delete(id);
		}
	}
}

/**
 * Derive a symmetric 4-digit SAS code ("0000"–"9999") shared by both peers during Bonjour LAN pairing.
 * Sorting by peerId guarantees both peers compute the exact same code regardless of who initiated.
 */
export function deriveSasCode(peerIdA: string, nonceA: string, peerIdB: string, nonceB: string): string {
	const pair =
		peerIdA < peerIdB
			? `${peerIdA}:${nonceA}|${peerIdB}:${nonceB}`
			: `${peerIdB}:${nonceB}|${peerIdA}:${nonceA}`;
	const digest = crypto.createHash("sha256").update(`pine-peer-sas-v1\n${pair}`, "utf8").digest();
	const n = digest.readUInt32BE(0) % 10000;
	return String(n).padStart(4, "0");
}

export interface PendingLanRequest {
	id: string;
	peerId: string;
	publicKey: string;
	code: string;
	requestedAt: number;
	allowAt: number;
}

/**
 * ADR 0005 LAN pairing guard:
 * - Enforces a 1-second inert window on Allow so a sudden toast cannot be accidentally clicked.
 * - Auto-pauses LAN pairing for 10 minutes after 3 consecutive refusals to stop prompt-spamming.
 */
export class LanPairingGate {
	private pending = new Map<string, PendingLanRequest>();
	private refusals = 0;
	private pausedUntil = 0;
	private now: () => number;

	constructor(now: () => number = () => Date.now()) {
		this.now = now;
	}

	isPaused(): { paused: boolean; until: number } {
		const t = this.now();
		return { paused: this.pausedUntil > t, until: this.pausedUntil > t ? this.pausedUntil : 0 };
	}

	request(peerId: string, publicKey: string, code: string): PendingLanRequest | { error: string; pausedUntil: number } {
		const t = this.now();
		if (this.pausedUntil > t) {
			return { error: "LAN pairing is temporarily paused after repeated refusals", pausedUntil: this.pausedUntil };
		}
		const id = crypto.randomBytes(8).toString("hex");
		const req: PendingLanRequest = {
			id,
			peerId,
			publicKey,
			code,
			requestedAt: t,
			allowAt: t + LAN_ALLOW_AFTER_MS,
		};
		this.pending.set(id, req);
		return req;
	}

	list(): PendingLanRequest[] {
		return [...this.pending.values()];
	}

	answer(id: string, allow: boolean): { ok: true; request: PendingLanRequest; allow: boolean; pausedUntil?: number } | { ok: false; error: string } {
		const req = this.pending.get(id);
		if (!req) return { ok: false, error: "pairing request not found" };
		const t = this.now();
		if (allow && t < req.allowAt) {
			return { ok: false, error: "wait a moment before allowing this pairing request" };
		}
		this.pending.delete(id);
		if (allow) {
			this.refusals = 0;
			return { ok: true, request: req, allow: true };
		}
		this.refusals += 1;
		if (this.refusals >= LAN_MAX_REFUSALS) {
			this.pausedUntil = t + LAN_PAUSE_MS;
			this.refusals = 0;
			return { ok: true, request: req, allow: false, pausedUntil: this.pausedUntil };
		}
		return { ok: true, request: req, allow: false };
	}

	cancel(id: string): boolean {
		return this.pending.delete(id);
	}

	resetPause(): void {
		this.pausedUntil = 0;
		this.refusals = 0;
	}
}
