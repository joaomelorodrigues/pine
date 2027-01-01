// Native pairing (`pine-access-v2`, ADR 0014 & ADR 0005): how a new key gets onto the access
// store's list over `pine-control` with zero `ssh2`. The owner opens a pairing at the computer and
// gets a link carrying this computer's machine id and a one-time code. A client that connects over
// `pine-control` verifies the host key against that machine id, signs a `pair` frame with its own
// Ed25519 key, and receives a host-signed `pair_code` with four digits. The owner is asked with the
// device's name and the same digits, and only the owner's yes stores the key.
//
// A device on the same network may also ask without a code (ADR 0005): it found this computer's
// machine id and nonce in its Bonjour announcement and sends `mode: "nearby"` with that nonce.
// That is let in only while the owner keeps this computer visible on the network, one request at a
// time, never in the 30 seconds after the owner refused one, and never for an hour after three
// refusals in ten minutes. Whatever is refused that way is refused without a word: only a request
// that reaches the owner shows anything.
import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import os from "node:os";
import type { NativePairMode } from "./native-codec.ts";
import { type AccessStore, cleanName, type Device } from "./store.ts";

/** How long a pairing's code works, from the moment it is opened. */
const PAIRING_MS = 2 * 60_000;
/** How long a pairing request waits for the owner's answer. */
const ANSWER_MS = 2 * 60_000;
/** Wrong codes that close a pairing. */
const WRONG_CODES = 5;
/** The name of a device that gave none that can be shown. */
const NO_NAME = "Unnamed device";
/** The prefix of the id a pairing session has in the access server's reports and for `cut`. */
export const PAIRING_ID = "pairing:";
/** How long codeless requests are refused after the owner refused one. */
export const NEARBY_PAUSE_MS = 30_000;
/** Refusals of codeless requests within `NEARBY_WINDOW_MS` that suspend the announcement for `NEARBY_SUSPEND_MS`. */
const NEARBY_REFUSALS = 3;
export const NEARBY_WINDOW_MS = 10 * 60_000;
export const NEARBY_SUSPEND_MS = 60 * 60_000;
/** How long a codeless session that was let in has to make its request: its place is the only one. */
const NEARBY_REQUEST_MS = 10_000;
/** The least time between two codeless sessions let in, so that one that never asks cannot hold the place without a break. */
export const NEARBY_GAP_MS = 3_000;
/** A nonce of the announcement: 16 random bytes, base64url. */
const NONCE = /^[A-Za-z0-9_-]{22}$/;

/** Why a request did not end in a pairing: the owner said no, time ran out, the device left, the owner closed the pairing. */
type Ended = "refused" | "expired" | "closed" | "cancelled";

import type { PairingRequest } from "./prefs.ts";
export type { PairingRequest };

/**
 * The owner's decision: true allows the device. `signal` is aborted when the question no longer
 * stands, with the reason (`Ended`) as `signal.reason`, so that a dialog can close and say why.
 */
export type Ask = (request: PairingRequest, signal: AbortSignal) => Promise<boolean>;

export interface PairingOptions {
	store: AccessStore;
	/** The address of the web client and the meeting service: the link's origin. */
	service: string;
	ask: Ask;
	/** Ends the access server's sessions of an id (`NativeAccessServer.cut`): closes a pairing's session when it is cancelled. */
	cut: (id: string) => void;
	/** The name the browser stores for this computer. */
	computerName?: () => string;
	/** A device was paired (the app's notification). */
	paired?: (device: Device) => void;
	/** A pairing opened with `open()` is over: a device was paired with it, or it was refused, expired, left or cancelled. Once for each. */
	ended?: (why: Ended | "paired") => void;
	pairingMs?: number;
	answerMs?: number;
	/** The least time between two codeless sessions (`NEARBY_GAP_MS`; the native cores' helper sets none, its tests ask in a row). */
	nearbyGapMs?: number;
	/**
	 * Whether a codeless request may come in now: browser access on, and the owner keeps this computer
	 * visible on the network. Absent or false refuses every codeless request without a word.
	 */
	nearby?: () => boolean;
	/** Called when codeless requests were suspended after `NEARBY_REFUSALS` refusals, with the time they resume. */
	suspended?: (until: Date) => void;
	/** Clock for the pause and suspension of codeless requests (tests only). */
	now?: () => number;
}

interface OpenedPairing {
	link: string;
	expires: Date;
}

interface NativePairRequest {
	mode: NativePairMode;
	secret: string;
	clientKey: Buffer;
	name: string;
}

interface NativePairCodeInfo {
	code: string;
	computer: string;
	service: string;
}

type NativePairOutcome =
	| { ok: true; name: string }
	| { ok: false; reason: "refused" | "expired" | "not_let_in" };

export interface NativePairingHandler {
	/**
	 * Admits and runs one authenticated native pairing request (`pair` frame on `pine-control`).
	 * Returns `{ id, outcome }` when admitted (`onCode` is called immediately with the 4 digits and
	 * computer/service metadata), or `false` when rejected before reaching the owner.
	 */
	handle(
		req: NativePairRequest,
		onCode: (info: NativePairCodeInfo) => void,
		signal: AbortSignal,
	): { id: string; outcome: Promise<NativePairOutcome> } | false;
}

export interface Pairing {
	/** Opens a new pairing (replacing any open one) and returns the link the QR code carries. */
	open(): OpenedPairing;
	/** Closes the open pairing and cancels any unanswered request for it. */
	cancel(): void;
	/** The open pairing if one is still waiting for a browser; undefined once used, expired or cancelled. */
	current(): OpenedPairing | undefined;
	/** Native pairing handler passed to `createNativeAccessServer`. */
	handler: NativePairingHandler;
	/** Until when codeless requests are suspended after repeated refusals; undefined when not suspended. */
	suspendedUntil(): Date | undefined;
	/** Ends a suspension or pause of codeless requests (the owner toggled visibility back on). */
	resume(): void;
	/** The nonce the network announcement carries now, so that only a device that heard it may ask without a code. */
	nearbyNonce(): string;
	/** Makes a new nonce; the one before it stays accepted until the next rotation. */
	rotateNearbyNonce(): void;
}

interface Open {
	kind: "code" | "nearby";
	opened: OpenedPairing;
	/** SHA-256 of the code, compared in constant time so timing says nothing about the code. */
	digest: Buffer;
	wrong: number;
	session?: string;
	asked?: boolean;
	decided?: boolean;
	over?: boolean;
	abort: AbortController;
	timer: ReturnType<typeof setTimeout>;
}

const digestOf = (text: string) => createHash("sha256").update(text).digest();

export function createPairing(options: PairingOptions): Pairing {
	const pairingMs = options.pairingMs ?? PAIRING_MS;
	const answerMs = options.answerMs ?? ANSWER_MS;
	const computerName = options.computerName ?? (() => os.hostname());
	const serviceOrigin = options.service.replace(/\/+$/, "");
	const clock = options.now ?? Date.now;
	let open: Open | undefined;
	/** The one codeless request let in, from its session's start to its end. */
	let nearby: Open | undefined;
	/** Codeless requests are refused until then (after a refusal), and until `suspendedUntil` (after too many). */
	let pausedUntil = 0;
	let suspendedUntil = 0;
	/** When the owner refused codeless requests (or a requester hung up or let one expire), within the last `NEARBY_WINDOW_MS`. */
	let refusals: number[] = [];
	/** When the last codeless session was let in. */
	let lastNearby = -Infinity;
	/** The announcement's nonce and the one before it, as digests: compared in constant time. */
	const fresh = () => randomBytes(16).toString("base64url");
	let nonce = fresh();
	let nonces: Buffer[] = [digestOf(nonce)];

	/**
	 * A codeless request ended without a yes: the owner refused it, or the requester hung up or let it
	 * expire after it was shown (otherwise hanging up would ask again and again for free). A pause, and
	 * after too many in a short time the suspension.
	 */
	const refusedNearby = () => {
		const now = clock();
		pausedUntil = now + NEARBY_PAUSE_MS;
		refusals = [...refusals.filter((at) => now - at < NEARBY_WINDOW_MS), now];
		if (refusals.length < NEARBY_REFUSALS) return;
		refusals = [];
		suspendedUntil = now + NEARBY_SUSPEND_MS;
		options.suspended?.(new Date(suspendedUntil));
	};

	/** An opened pairing is over, said once. */
	const over = (which: Open, why: Ended | "paired") => {
		if (which.kind !== "code" || which.over) return;
		which.over = true;
		options.ended?.(why);
	};

	const close = (which: Open, why: Ended) => {
		clearTimeout(which.timer);
		over(which, why);
		if (open === which) open = undefined;
		if (nearby === which) {
			nearby = undefined;
			if (why === "refused" || (which.asked && (why === "closed" || why === "expired"))) refusedNearby();
		}
		if (!which.decided) {
			which.decided = true;
			which.abort.abort(why);
		}
		// A session that made its request is told why on its channel first, and cut when cancelled/closed.
		if (which.session && (why === "cancelled" || why === "closed" || !which.asked)) options.cut(which.session);
	};

	/** Whether the owner is being asked about a device now, or a codeless session holds its place. */
	const busy = () => Boolean(nearby || (open?.asked && !open.decided));

	const admitCode = (secret: string): Open | false => {
		const which = open;
		if (!which || which.session || Date.now() >= which.opened.expires.getTime()) return false;
		if (!timingSafeEqual(digestOf(secret), which.digest)) {
			if (++which.wrong >= WRONG_CODES) close(which, "cancelled");
			return false;
		}
		// One question at a time, whichever came first: a code request never stands beside a nearby one.
		if (nearby?.asked && !nearby.decided) return false;
		which.session = `${PAIRING_ID}${randomBytes(9).toString("base64url")}`;
		return which;
	};

	const admitNearby = (secret: string): Open | false => {
		const now = clock();
		const heard = NONCE.test(secret) && nonces.some((d) => timingSafeEqual(digestOf(secret), d));
		if (!heard || !options.nearby?.() || busy() || now < pausedUntil || now < suspendedUntil || now - lastNearby < (options.nearbyGapMs ?? NEARBY_GAP_MS)) return false;
		lastNearby = now;
		const which: Open = {
			kind: "nearby",
			opened: { link: "", expires: new Date(now + NEARBY_REQUEST_MS) },
			digest: Buffer.alloc(0),
			wrong: 0,
			abort: new AbortController(),
			timer: setTimeout(() => close(which, "expired"), NEARBY_REQUEST_MS),
		};
		which.session = `${PAIRING_ID}${randomBytes(9).toString("base64url")}`;
		nearby = which;
		return which;
	};

	const handler: NativePairingHandler = {
		handle(req, onCode, clientSignal) {
			const which = req.mode === "nearby" ? admitNearby(req.secret) : admitCode(req.secret);
			if (!which || !which.session) return false;
			if (which.abort.signal.aborted || which.asked) return false;
			const name = cleanName(req.name) || NO_NAME;
			which.asked = true;
			const code = String(randomInt(0, 10_000)).padStart(4, "0");
			const signal = which.abort.signal;
			clearTimeout(which.timer);
			which.timer = setTimeout(() => close(which, "expired"), answerMs);

			const onDisconnect = () => close(which, "closed");
			if (clientSignal.aborted) {
				onDisconnect();
				return false;
			}
			clientSignal.addEventListener("abort", onDisconnect, { once: true });

			onCode({ code, computer: computerName(), service: serviceOrigin });

			const withdrawn = new Promise<false>((resolve) => signal.addEventListener("abort", () => resolve(false), { once: true }));
			const outcome: Promise<NativePairOutcome> = Promise.race([
				Promise.resolve().then(() => options.ask({ id: randomBytes(9).toString("base64url"), name, code, kind: which.kind }, signal)),
				withdrawn,
			])
				.then(async (yes): Promise<NativePairOutcome> => {
					clientSignal.removeEventListener("abort", onDisconnect);
					if (!signal.aborted) which.decided = true;
					if (signal.aborted) {
						return { ok: false, reason: signal.reason === "expired" ? "expired" : "refused" };
					}
					if (yes !== true) {
						close(which, "refused");
						return { ok: false, reason: "refused" };
					}
					clearTimeout(which.timer);
					const device = await options.store.add({ key: req.clientKey, name });
					const hostName = computerName();
					if (open === which) open = undefined;
					if (nearby === which) nearby = undefined;
					options.paired?.(device);
					over(which, "paired");
					return { ok: true, name: hostName };
				})
				.catch((): NativePairOutcome => {
					clientSignal.removeEventListener("abort", onDisconnect);
					which.decided = true;
					close(which, "refused");
					return { ok: false, reason: "refused" };
				});

			return { id: which.session, outcome };
		},
	};

	return {
		open() {
			if (open) close(open, "cancelled");
			const code = randomBytes(16).toString("base64url");
			const opened = { link: `${serviceOrigin}/#pair=${options.store.machineId()}.${code}`, expires: new Date(Date.now() + pairingMs) };
			const which: Open = { kind: "code", opened, digest: digestOf(code), wrong: 0, abort: new AbortController(), timer: setTimeout(() => close(which, "expired"), pairingMs) };
			open = which;
			return { ...opened };
		},
		cancel() {
			if (open) close(open, "cancelled");
		},
		current() {
			if (!open || open.session || Date.now() >= open.opened.expires.getTime()) return undefined;
			return { ...open.opened };
		},
		handler,
		suspendedUntil: () => (clock() < suspendedUntil ? new Date(suspendedUntil) : undefined),
		resume() {
			suspendedUntil = 0;
			pausedUntil = 0;
			refusals = [];
		},
		nearbyNonce: () => nonce,
		rotateNearbyNonce() {
			nonce = fresh();
			nonces = [digestOf(nonce), nonces[0]];
		},
	};
}
