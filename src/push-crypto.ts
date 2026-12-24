// End-to-end encryption and Ed25519 signing for mobile push notifications and inline actions.
// Uses only Node's built-in `node:crypto` (zero external dependencies) with wire formats that map
// directly onto Swift CryptoKit (iOS) and BouncyCastle/JCA (Android) and WebCrypto (Cloudflare Worker).
import crypto from "node:crypto";
import type { NotifyAction } from "./notifications.ts";

/** Envelope version byte for `pine-push-v1` (X25519 + HKDF-SHA256 + AES-256-GCM). */
export const PUSH_ENVELOPE_VERSION = 1;
export const PUSH_HKDF_INFO = "pine-push-v1";
export const PUSH_RELAY_SIGN_PREFIX = "pine-push-v1";
export const PUSH_ACTION_SIGN_PREFIX = "pine-push-action-v1";

// ASN.1 DER prefixes for raw 32-byte Curve25519 keys (RFC 8410).
const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const X25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

/** E2E-encrypted alert payload decrypted natively on Android (PineMessagingService) and iOS (PineNotifyService). */
export interface PushAlertPayload {
	v: 1;
	kind: "alert";
	category: "approval" | "question" | "done" | "error" | "test";
	/** Stable identifier for dedupe and silent dismiss (e.g. "approval:<id>", "question:<id>"). */
	id: string;
	/** Conversation grouping key ("<agent>:<session>"). */
	groupId: string;
	agent: string;
	/** What the owner calls it, where that is not its id: for the screen alone, an answer goes to `agent`. */
	agentName?: string;
	agentInitials?: string;
	agentColor?: string;
	session: string;
	/** Resolved human-readable conversation title (never a raw `s<base36>` key). */
	sessionTitle?: string;
	title: string;
	subtitle?: string;
	body: string;
	warning?: string;
	critical?: boolean;
	tainted?: boolean;
	approvalId?: string;
	questionId?: number;
	/** Plain approval buttons (never includes "Always here" for critical/tainted). */
	actions?: NotifyAction[];
	/** Up to 3 short single-select options for question inline buttons. */
	choices?: string[];
	/** Allow inline quick-reply text input (questions & done turns). */
	quickReply?: boolean;
	/** Pending attention count (approvals + open questions) for app icon badge. */
	badge: number;
	/** Host machine id so inline actions and deep links target the right machine. */
	machineId?: string;
	ts: number;
}

/** E2E-encrypted silent dismissal payload sent when an approval or question is resolved elsewhere. */
export interface PushDismissPayload {
	v: 1;
	kind: "dismiss";
	id: string;
	badge: number;
	machineId?: string;
	ts: number;
}

/** Compact summary of one active run inside an E2E-encrypted Android consolidated Live Update. */
export interface PushLiveRunItem {
	agent: string;
	/** What the owner calls it, where that is not its id: for the screen alone, an answer goes to `agent`. */
	agentName?: string;
	agentInitials?: string;
	agentColor?: string;
	session: string;
	/** Resolved human-readable conversation title (never a raw `s<base36>` key). */
	sessionTitle?: string;
	status: "running" | "approval" | "question";
	phase?: "goal" | "swarm" | "board";
	step?: number;
	total?: number;
	detail?: string;
	startedAt: number;
}

/** E2E-encrypted live progress payload for Android 16 ProgressStyle / BigTextStyle Live Updates (full detail allowed since E2E). */
export interface PushLivePayload {
	v: 1;
	kind: "live";
	id: string;
	groupId: string;
	agent: string;
	/** What the owner calls it, where that is not its id: for the screen alone, an answer goes to `agent`. */
	agentName?: string;
	agentInitials?: string;
	agentColor?: string;
	session: string;
	/** Resolved human-readable conversation title (never a raw `s<base36>` key). */
	sessionTitle?: string;
	status: "running" | "approval" | "question" | "done" | "error";
	phase?: "goal" | "swarm" | "board";
	step?: number;
	total?: number;
	/** Short sanitized status line (e.g. "Step 2 of 5 · Running tests"). Never sent unencrypted to iOS. */
	detail?: string;
	startedAt: number;
	/** Number of promoted runs consolidated into the Live Update card (>= 1 when promoted, 0 when only quiet runs or ended). */
	activeCount?: number;
	/** Whether to show a promoted Android 16+ Live Update card (true when any run has attention/progress). */
	promoted?: boolean;
	/** Top promoted runs sorted by priority (only runs with attention or structured progress). */
	runs?: PushLiveRunItem[];
	/** Number of ready plain working runs (shown in Android's quiet collapsible Silent group, excluded from the promoted card). */
	quietCount?: number;
	/** Ready plain working runs sorted by recency (excluded from the promoted card). */
	quietRuns?: PushLiveRunItem[];
	machineId?: string;
	ts: number;
}

/** Minimal non-sensitive run summary inside an unencrypted iOS Live Activity (never prompts, sessions, or details). */
export interface IosLiveActivityRun {
	agent: string;
	agentInitials?: string;
	accentHex?: string;
	status: "running" | "approval" | "question";
	phase?: "goal" | "swarm" | "board";
	step?: number;
	total?: number;
	startedAt: number;
}

/**
 * Minimal non-sensitive telemetry for iOS ActivityKit `liveactivity` pushes.
 * Apple delivers `liveactivity` pushes directly to SpringBoard without calling our NSE, so this
 * struct MUST NEVER include prompts, tool commands, file paths, or assistant text.
 */
export interface IosLiveActivityState {
	agent: string;
	agentInitials?: string;
	accentHex?: string;
	status: "running" | "approval" | "question" | "done" | "error";
	phase?: "goal" | "swarm" | "board";
	step?: number;
	total?: number;
	startedAt: number;
	/** Total concurrent active runs when > 1 (omitted for single-run payloads). */
	activeCount?: number;
	/** Top concurrent active runs (minimal telemetry only) when activeCount > 1. */
	runs?: IosLiveActivityRun[];
}

export type PushPayload = PushAlertPayload | PushDismissPayload | PushLivePayload;

/** Action executed by the daemon when the owner taps a notification button or sends a quick reply. */
export type PushInlineAction =
	| { kind: "approval"; id: string; allow: boolean; always?: boolean }
	| { kind: "question"; id: number; answer: string }
	| { kind: "reply"; agent: string; session: string; text: string };

/** Plaintext inside the phone-to-daemon E2E-sealed `POST /push/action` envelope. */
export interface PushActionEnvelope {
	v: 1;
	machineId: string;
	deviceId: string;
	/** 16-byte random hex/base64url nonce checked against daemon replay cache. */
	nonce: string;
	/** Expiry unix ms (must be in the future and <= 5 minutes ahead). */
	exp: number;
	action: PushInlineAction;
}

/** Decode base64url strictly into raw bytes of expected length. */
export function decodeRawKey(b64url: string, expectedBytes = 32): Buffer {
	if (typeof b64url !== "string" || !BASE64URL_RE.test(b64url)) throw new Error("invalid base64url key");
	const buf = Buffer.from(b64url, "base64url");
	if (buf.length !== expectedBytes) throw new Error(`expected ${expectedBytes}-byte key, got ${buf.length}`);
	return buf;
}

/** Generates a raw 32-byte X25519 keypair encoded as base64url (no padding). */
export function generatePushKeyPair(): { privateKey: string; publicKey: string } {
	const { privateKey, publicKey } = crypto.generateKeyPairSync("x25519");
	const privDer = privateKey.export({ format: "der", type: "pkcs8" });
	const pubDer = publicKey.export({ format: "der", type: "spki" });
	return {
		privateKey: privDer.subarray(privDer.length - 32).toString("base64url"),
		publicKey: pubDer.subarray(pubDer.length - 32).toString("base64url"),
	};
}

/** Generates a raw 32-byte Ed25519 keypair encoded as base64url (no padding). */
export function generateSigningKeyPair(): { privateKey: string; publicKey: string } {
	const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
	const privDer = privateKey.export({ format: "der", type: "pkcs8" });
	const pubDer = publicKey.export({ format: "der", type: "spki" });
	return {
		privateKey: privDer.subarray(privDer.length - 32).toString("base64url"),
		publicKey: pubDer.subarray(pubDer.length - 32).toString("base64url"),
	};
}

function x25519PubKey(raw: Buffer): crypto.KeyObject {
	return crypto.createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

function x25519PrivKey(raw: Buffer): crypto.KeyObject {
	return crypto.createPrivateKey({ key: Buffer.concat([X25519_PKCS8_PREFIX, raw]), format: "der", type: "pkcs8" });
}

function ed25519PubKey(raw: Buffer): crypto.KeyObject {
	return crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

function ed25519PrivKey(raw: Buffer): crypto.KeyObject {
	return crypto.createPrivateKey({ key: Buffer.concat([ED25519_PKCS8_PREFIX, raw]), format: "der", type: "pkcs8" });
}

/**
 * Seals `plaintext` for `recipientPubB64` (raw 32-byte X25519 public key, base64url) bound to `recipientId` as AAD.
 * Output base64url: `v1 (1B) || ephPub (32B) || nonce (12B) || ct || tag (16B)`.
 */
export function sealPushPayload(recipientPubB64: string, recipientId: string, plaintext: Uint8Array | string): string {
	const recipientRaw = decodeRawKey(recipientPubB64, 32);
	const eph = crypto.generateKeyPairSync("x25519");
	const ephPubDer = eph.publicKey.export({ format: "der", type: "spki" });
	const ephPubRaw = ephPubDer.subarray(ephPubDer.length - 32);
	const shared = crypto.diffieHellman({ privateKey: eph.privateKey, publicKey: x25519PubKey(recipientRaw) });
	const key = Buffer.from(crypto.hkdfSync("sha256", shared, ephPubRaw, Buffer.from(PUSH_HKDF_INFO, "utf8"), 32));
	const nonce = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
	cipher.setAAD(Buffer.from(recipientId, "utf8"));
	const plain = typeof plaintext === "string" ? Buffer.from(plaintext, "utf8") : Buffer.from(plaintext);
	const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
	const tag = cipher.getAuthTag();
	return Buffer.concat([Buffer.from([PUSH_ENVELOPE_VERSION]), ephPubRaw, nonce, ct, tag]).toString("base64url");
}

/**
 * Opens a `pine-push-v1` sealed envelope using `recipientPrivB64` (raw 32-byte X25519 private key, base64url)
 * and verifies AAD === `recipientId`. Throws on version mismatch, truncation, or authentication failure.
 */
export function openPushPayload(recipientPrivB64: string, recipientId: string, sealedB64: string): Buffer {
	if (typeof sealedB64 !== "string" || !BASE64URL_RE.test(sealedB64)) throw new Error("invalid sealed envelope");
	const raw = Buffer.from(sealedB64, "base64url");
	const minLen = 1 + 32 + 12 + 16;
	if (raw.length < minLen) throw new Error("sealed envelope too short");
	if (raw[0] !== PUSH_ENVELOPE_VERSION) throw new Error(`unsupported push envelope version ${raw[0]}`);
	const ephPubRaw = raw.subarray(1, 33);
	const nonce = raw.subarray(33, 45);
	const ct = raw.subarray(45, raw.length - 16);
	const tag = raw.subarray(raw.length - 16);
	const privRaw = decodeRawKey(recipientPrivB64, 32);
	const shared = crypto.diffieHellman({ privateKey: x25519PrivKey(privRaw), publicKey: x25519PubKey(ephPubRaw) });
	const key = Buffer.from(crypto.hkdfSync("sha256", shared, ephPubRaw, Buffer.from(PUSH_HKDF_INFO, "utf8"), 32));
	const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
	decipher.setAAD(Buffer.from(recipientId, "utf8"));
	decipher.setAuthTag(tag);
	return Buffer.concat([decipher.update(ct), decipher.final()]);
}

/** SHA-256 hex digest helper used by relay and action signatures. */
export function sha256Hex(data: Uint8Array | string): string {
	return crypto.createHash("sha256").update(data).digest("hex");
}

/** Signs a daemon -> Worker `POST /push` request body with a raw 32-byte Ed25519 private key (base64url). */
export function signPushRelayRequest(edPrivB64: string, tsMs: number, body: Uint8Array | string): string {
	const raw = decodeRawKey(edPrivB64, 32);
	const msg = Buffer.from(`${PUSH_RELAY_SIGN_PREFIX}\n${tsMs}\n${sha256Hex(body)}`, "utf8");
	return crypto.sign(null, msg, ed25519PrivKey(raw)).toString("base64url");
}

/** Verifies a daemon -> Worker `POST /push` signature against a raw 32-byte Ed25519 public key (base64url). */
export function verifyPushRelayRequest(edPubB64: string, tsMs: number, body: Uint8Array | string, sigB64: string): boolean {
	try {
		const rawPub = decodeRawKey(edPubB64, 32);
		const sig = decodeRawKey(sigB64, 64);
		const msg = Buffer.from(`${PUSH_RELAY_SIGN_PREFIX}\n${tsMs}\n${sha256Hex(body)}`, "utf8");
		return crypto.verify(null, msg, ed25519PubKey(rawPub), sig);
	} catch {
		return false;
	}
}

/** Extracts the raw 32-byte Ed25519 public key from an OpenSSH `ssh-ed25519` public key blob (base64). */
export function sshEd25519RawPub(sshBlobBase64: string): Buffer {
	const blob = Buffer.from(sshBlobBase64, "base64");
	if (blob.length < 4) throw new Error("truncated ssh key blob");
	const algLen = blob.readUInt32BE(0);
	if (4 + algLen + 4 > blob.length) throw new Error("invalid ssh key blob");
	const alg = blob.subarray(4, 4 + algLen).toString("latin1");
	if (alg !== "ssh-ed25519") throw new Error(`unsupported ssh key algorithm: ${alg}`);
	const keyOffset = 4 + algLen;
	const keyLen = blob.readUInt32BE(keyOffset);
	if (keyLen !== 32 || keyOffset + 4 + keyLen !== blob.length) throw new Error("invalid ssh-ed25519 public key length");
	return blob.subarray(keyOffset + 4, keyOffset + 4 + 32);
}

/** Signs a phone -> host `POST /push/action` sealed envelope using a raw 32-byte Ed25519 private key (base64url). */
export function signPushAction(edPrivB64: string, machineId: string, sealedB64: string): string {
	const raw = decodeRawKey(edPrivB64, 32);
	const msg = Buffer.from(`${PUSH_ACTION_SIGN_PREFIX}\n${machineId}\n${sha256Hex(sealedB64)}`, "utf8");
	return crypto.sign(null, msg, ed25519PrivKey(raw)).toString("base64url");
}

/**
 * Verifies a phone -> host `POST /push/action` signature.
 * Accepts either a raw 32-byte Ed25519 public key (base64url) or an OpenSSH `ssh-ed25519` public key blob (base64).
 */
export function verifyPushAction(pubKey: string, machineId: string, sealedB64: string, sigB64: string): boolean {
	try {
		const rawPub = BASE64URL_RE.test(pubKey) && Buffer.from(pubKey, "base64url").length === 32 ? decodeRawKey(pubKey, 32) : sshEd25519RawPub(pubKey);
		const sig = decodeRawKey(sigB64, 64);
		const msg = Buffer.from(`${PUSH_ACTION_SIGN_PREFIX}\n${machineId}\n${sha256Hex(sealedB64)}`, "utf8");
		return crypto.verify(null, msg, ed25519PubKey(rawPub), sig);
	} catch {
		return false;
	}
}
