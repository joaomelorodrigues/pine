// Shared pure-TypeScript wire constants and framing helpers for Pine's end-to-end encrypted
// WebSocket relay fallback (`pine-relay-v1`). Zero Node-only imports so both the daemon
// (`src/access/relay-tunnel.ts`) and browser client (`web/src/relay-tunnel.ts`) share one source
// of truth, matching iOS (`RelayTunnel.swift`) and Android (`RelayTunnel.kt`) byte-for-byte.
//
// Handshake (over binary WebSocket frames after `{"t":"relay_ready"}`):
//   1. Client -> Host (`CLIENT_HELLO`, 33 B):  [0x01][clientEphPub(32)]
//   2. Host -> Client (`SERVER_HELLO`, 148 B): [0x01][hostEphPub(32)][hostEd25519Blob(51)][hostSig(64)]
//      hostSig = Ed25519.sign(hostKey, "pine-relay-v1\n" || machineId || "\n" || clientEphPub || hostEphPub)
//   3. Client verifies SHA-256(hostEd25519Blob) === expectedMachineId and verifies hostSig before
//      deriving keys or sending any data (zero MITM possible even by a malicious relay Worker).
//   4. Key derivation:
//      shared = X25519(myEphPriv, peerEphPub) (all-zero rejected)
//      salt   = SHA-256(handshakeTranscript)
//      km     = HKDF-SHA256(ikm: shared, salt, info: "pine-relay-v1 keys", len: 88)
//      c2sKey = km[0..32], s2cKey = km[32..64], c2sIv = km[64..76], s2cIv = km[76..88]
//   5. Encrypted records (one binary WebSocket frame per record):
//      [u8 channel (0=control/peer, 1=bulk)][u64be seq][ciphertext][16B AES-256-GCM tag]
//      nonce = ivBase XOR [0, 0, 0, 0, u64be(seq)], AAD = frame[0..9]

/** Wire version byte for `pine-relay-v1`. */
export const RELAY_VERSION = 1;
/** Client handshake frame size: `1B version + 32B X25519 public key`. */
export const RELAY_CLIENT_HELLO_BYTES = 1 + 32;
/** Server handshake frame size: `1B version + 32B X25519 public key + 51B ssh-ed25519 blob + 64B Ed25519 signature`. */
export const RELAY_SERVER_HELLO_BYTES = 1 + 32 + 51 + 64;
/** Channel 0: primary byte stream (`pine-control` for Remote Access, or `pine-peer` for Peers & Shares). */
export const RELAY_CH_CONTROL = 0;
/** Channel 1: framed binary bulk channel (`pine-bulk` for Remote Access). */
export const RELAY_CH_BULK = 1;
/** Cleartext header prefix authenticated as AAD: `[u8 channel][u64be seq]`. */
export const RELAY_HEADER_BYTES = 9;
/** AES-256-GCM authentication tag length. */
export const RELAY_TAG_BYTES = 16;
/** Maximum plaintext bytes per encrypted WebSocket record (fits well inside Worker's 128 KiB frame cap). */
export const RELAY_MAX_PLAINTEXT = 64 * 1024;
/** Maximum encrypted wire record size on the relay WebSocket. */
export const RELAY_MAX_RECORD_BYTES = RELAY_HEADER_BYTES + RELAY_MAX_PLAINTEXT + RELAY_TAG_BYTES;
/** HKDF info string for deriving directional traffic keys and IV bases. */
export const RELAY_HKDF_INFO = "pine-relay-v1 keys";
/** Total derived key material: `32 c2sKey + 32 s2cKey + 12 c2sIv + 12 s2cIv`. */
export const RELAY_KEY_MATERIAL_BYTES = 88;
/**
 * How long direct WebRTC ICE gets before automatically switching to the E2E-encrypted WebSocket
 * relay fallback. Allows LAN (~100 ms), direct WAN (~500 ms), and Tailscale overlay (~2.7–3.5 s)
 * to win before falling back.
 */
export const RELAY_FALLBACK_MS = 4_500;
/** Maximum handshake wait after `relay_ready`. */
export const RELAY_HANDSHAKE_TIMEOUT_MS = 10_000;

const encoder = new TextEncoder();
const TRANSCRIPT_PREFIX = encoder.encode("pine-relay-v1\n");
const NEWLINE = encoder.encode("\n");

/** Exact handshake transcript signed by the host's Ed25519 key and hashed as the HKDF salt. */
export function relayHandshakeTranscript(
	machineId: string,
	clientEphPub: Uint8Array,
	hostEphPub: Uint8Array,
): Uint8Array<ArrayBuffer> {
	if (clientEphPub.length !== 32 || hostEphPub.length !== 32) {
		throw new Error("X25519 ephemeral public keys must be 32 bytes");
	}
	const idBytes = encoder.encode(machineId);
	const out = new Uint8Array(TRANSCRIPT_PREFIX.length + idBytes.length + 1 + 32 + 32);
	let at = 0;
	out.set(TRANSCRIPT_PREFIX, at);
	at += TRANSCRIPT_PREFIX.length;
	out.set(idBytes, at);
	at += idBytes.length;
	out.set(NEWLINE, at);
	at += 1;
	out.set(clientEphPub, at);
	at += 32;
	out.set(hostEphPub, at);
	return out;
}

/** Constant-time check for an all-zero X25519 shared secret (RFC 7748 contributory behavior). */
export function isAllZero(bytes: Uint8Array): boolean {
	let acc = 0;
	for (let i = 0; i < bytes.length; i++) acc |= bytes[i];
	return acc === 0;
}

/** Builds the 9-byte record header / AAD `[u8 channel][u64be seq]`. */
export function relayHeader(channel: number, seq: number): Uint8Array<ArrayBuffer> {
	if (channel !== RELAY_CH_CONTROL && channel !== RELAY_CH_BULK) {
		throw new Error(`invalid relay channel: ${channel}`);
	}
	if (!Number.isSafeInteger(seq) || seq < 0) {
		throw new Error(`invalid relay sequence: ${seq}`);
	}
	const out = new Uint8Array(RELAY_HEADER_BYTES);
	out[0] = channel;
	new DataView(out.buffer).setBigUint64(1, BigInt(seq), false);
	return out;
}

/** Parses `[u8 channel][u64be seq]` from a binary record header, or returns undefined if malformed. */
export function parseRelayHeader(frame: Uint8Array): { channel: number; seq: number } | undefined {
	if (frame.byteLength < RELAY_HEADER_BYTES + RELAY_TAG_BYTES || frame.byteLength > RELAY_MAX_RECORD_BYTES) {
		return undefined;
	}
	const channel = frame[0];
	if (channel !== RELAY_CH_CONTROL && channel !== RELAY_CH_BULK) return undefined;
	const view = new DataView(frame.buffer, frame.byteOffset, RELAY_HEADER_BYTES);
	const seqBig = view.getBigUint64(1, false);
	if (seqBig > BigInt(Number.MAX_SAFE_INTEGER)) return undefined;
	return { channel, seq: Number(seqBig) };
}

/** TLS 1.3-style 12-byte GCM nonce: `ivBase XOR [0, 0, 0, 0, u64be(seq)]`. */
export function relayNonce(ivBase: Uint8Array, seq: number): Uint8Array<ArrayBuffer> {
	const nonce = new Uint8Array(12);
	nonce.set(ivBase.subarray(0, 12));
	const seqBuf = new ArrayBuffer(8);
	new DataView(seqBuf).setBigUint64(0, BigInt(seq), false);
	const seqBytes = new Uint8Array(seqBuf);
	for (let i = 0; i < 8; i++) nonce[4 + i] ^= seqBytes[i];
	return nonce;
}
