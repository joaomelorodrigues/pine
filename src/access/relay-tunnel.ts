// Node daemon implementation of Pine's end-to-end encrypted WebSocket relay fallback
// (`pine-relay-v1`). Runs over a binary WebSocket paired through `/meet/relay` and exposes
// either `{ control: Duplex, bulk: BulkChannel }` (for `src/access/host.ts` / `pine-access-v2`)
// or a single `Duplex` on channel 0 (for `src/peer-transport.ts` / Pine-to-Pine Peers & Shares).
import crypto from "node:crypto";
import { Duplex } from "node:stream";
import type WebSocket from "ws";
import { parseEd25519Blob } from "./native-codec.ts";
import type { BulkChannel, NativeChannels } from "./peer.ts";
import {
	isAllZero,
	parseRelayHeader,
	RELAY_CH_BULK,
	RELAY_CH_CONTROL,
	RELAY_CLIENT_HELLO_BYTES,
	RELAY_HANDSHAKE_TIMEOUT_MS,
	RELAY_HEADER_BYTES,
	RELAY_HKDF_INFO,
	RELAY_KEY_MATERIAL_BYTES,
	RELAY_MAX_PLAINTEXT,
	RELAY_SERVER_HELLO_BYTES,
	RELAY_TAG_BYTES,
	RELAY_VERSION,
	relayHandshakeTranscript,
	relayHeader,
	relayNonce,
} from "./relay-codec.ts";

// ASN.1 DER prefixes for raw 32-byte Curve25519 keys (RFC 8410).
const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const HKDF_INFO_BUF = Buffer.from(RELAY_HKDF_INFO, "utf8");
/** High-water mark for outbound WebSocket `bufferedAmount` backpressure (256 KiB). */
const WS_HIGH = 256 * 1024;
const WS_LOW = 64 * 1024;
const WS_DRAIN_POLL_MS = 15;

export interface RelayHostSigner {
	machineId: string;
	publicKeyBlob: Buffer;
	sign(data: Buffer): Buffer;
}

export interface RelayTunnel extends NativeChannels {
	close(): void;
	closed: Promise<void>;
}

interface TrafficKeys {
	sendKey: Buffer;
	recvKey: Buffer;
	sendIv: Buffer;
	recvIv: Buffer;
}

function generateEphemeralX25519(): { priv: crypto.KeyObject; pubRaw: Buffer } {
	const { privateKey, publicKey } = crypto.generateKeyPairSync("x25519");
	const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
	return { priv: privateKey, pubRaw: Buffer.from(spki.subarray(spki.length - 32)) };
}

function deriveTrafficKeys(
	role: "host" | "client",
	myPriv: crypto.KeyObject,
	peerPubRaw: Uint8Array,
	transcript: Uint8Array,
): TrafficKeys {
	const peerKey = crypto.createPublicKey({
		key: Buffer.concat([X25519_SPKI_PREFIX, peerPubRaw]),
		format: "der",
		type: "spki",
	});
	const shared = crypto.diffieHellman({ privateKey: myPriv, publicKey: peerKey });
	if (shared.length !== 32 || isAllZero(shared)) {
		throw new Error("relay key agreement produced an invalid shared secret");
	}
	const salt = crypto.createHash("sha256").update(transcript).digest();
	const km = Buffer.from(crypto.hkdfSync("sha256", shared, salt, HKDF_INFO_BUF, RELAY_KEY_MATERIAL_BYTES));
	const c2sKey = km.subarray(0, 32);
	const s2cKey = km.subarray(32, 64);
	const c2sIv = km.subarray(64, 76);
	const s2cIv = km.subarray(76, 88);
	return role === "host"
		? { sendKey: s2cKey, recvKey: c2sKey, sendIv: s2cIv, recvIv: c2sIv }
		: { sendKey: c2sKey, recvKey: s2cKey, sendIv: c2sIv, recvIv: s2cIv };
}

export function encryptRelayRecord(
	key: Buffer,
	ivBase: Buffer,
	channel: number,
	seq: number,
	plaintext: Uint8Array,
): Buffer {
	if (plaintext.byteLength > RELAY_MAX_PLAINTEXT) {
		throw new Error(`relay plaintext exceeds ${RELAY_MAX_PLAINTEXT} bytes`);
	}
	const header = relayHeader(channel, seq);
	const nonce = relayNonce(ivBase, seq);
	const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
	cipher.setAAD(header);
	const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
	const tag = cipher.getAuthTag();
	return Buffer.concat([header, ct, tag]);
}

export function decryptRelayRecord(
	key: Buffer,
	ivBase: Buffer,
	expectedSeq: number,
	frame: Uint8Array,
): { channel: number; plaintext: Buffer } {
	const parsed = parseRelayHeader(frame);
	if (!parsed || parsed.seq !== expectedSeq) {
		throw new Error("invalid relay record header or sequence");
	}
	const header = frame.subarray(0, RELAY_HEADER_BYTES);
	const ct = frame.subarray(RELAY_HEADER_BYTES, frame.byteLength - RELAY_TAG_BYTES);
	const tag = frame.subarray(frame.byteLength - RELAY_TAG_BYTES);
	const nonce = relayNonce(ivBase, parsed.seq);
	const decipher = crypto.createDecipheriv("aes-256-gcm", key, nonce);
	decipher.setAAD(header);
	decipher.setAuthTag(tag);
	const plaintext = Buffer.concat([decipher.update(ct), decipher.final()]);
	return { channel: parsed.channel, plaintext };
}

function toBuffer(data: unknown): Buffer | undefined {
	if (Buffer.isBuffer(data)) return data;
	if (data instanceof ArrayBuffer) return Buffer.from(data);
	if (ArrayBuffer.isView(data)) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
	if (Array.isArray(data) && data.every((c) => Buffer.isBuffer(c))) return Buffer.concat(data);
	return undefined;
}

/** Read the next binary frame from a `ws` WebSocket with a bounded timeout. */
function nextBinaryMessage(ws: WebSocket, timeoutMs: number): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		let settled = false;
		const cleanup = () => {
			clearTimeout(timer);
			ws.off("message", onMessage);
			ws.off("close", onClose);
			ws.off("error", onError);
		};
		const done = (fn: () => void) => {
			if (settled) return;
			settled = true;
			cleanup();
			fn();
		};
		const timer = setTimeout(() => done(() => reject(new Error("relay handshake timed out"))), timeoutMs);
		timer.unref?.();
		const onMessage = (data: unknown, isBinary: boolean) => {
			if (!isBinary) return done(() => reject(new Error("unexpected text frame during relay handshake")));
			const buf = toBuffer(data);
			if (!buf) return done(() => reject(new Error("malformed binary frame during relay handshake")));
			done(() => resolve(buf));
		};
		const onClose = () => done(() => reject(new Error("relay closed during handshake")));
		const onError = (err: Error) => done(() => reject(err));
		if (ws.readyState !== 1) return done(() => reject(new Error("relay socket is not open")));
		ws.on("message", onMessage);
		ws.once("close", onClose);
		ws.once("error", onError);
	});
}

/** Wait for the `{"t":"relay_ready"}` JSON message on an already-open WebSocket. */
export function waitForRelayReady(ws: WebSocket, timeoutMs = RELAY_HANDSHAKE_TIMEOUT_MS): Promise<void> {
	return new Promise((resolve, reject) => {
		let settled = false;
		const cleanup = () => {
			clearTimeout(timer);
			ws.off("message", onMessage);
			ws.off("close", onClose);
			ws.off("error", onError);
		};
		const done = (fn: () => void) => {
			if (settled) return;
			settled = true;
			cleanup();
			fn();
		};
		const timer = setTimeout(() => done(() => reject(new Error("relay did not become ready in time"))), timeoutMs);
		timer.unref?.();
		const onMessage = (data: unknown, isBinary: boolean) => {
			if (isBinary) return done(() => reject(new Error("unexpected binary frame before relay_ready")));
			try {
				const msg = JSON.parse(String(data));
				if (msg?.t === "relay_ready") return done(() => resolve());
			} catch {}
		};
		const onClose = (code: number) => done(() => reject(new Error(`relay closed before ready (${code})`)));
		const onError = (err: Error) => done(() => reject(err));
		ws.on("message", onMessage);
		ws.once("close", onClose);
		ws.once("error", onError);
	});
}

function buildEncryptedTunnel(ws: WebSocket, keys: TrafficKeys): RelayTunnel {
	let sendSeq = 0;
	let recvSeq = 0;
	let closedFlag = false;
	let resolveClosed!: () => void;
	const closed = new Promise<void>((r) => (resolveClosed = r));

	let bulkHandler: ((frame: Buffer) => void) | undefined;
	const bulkPending: Buffer[] = [];
	const drainWaiters: Array<() => void> = [];
	let drainTimer: ReturnType<typeof setInterval> | undefined;

	const wakeDrain = () => {
		if (!closedFlag && ws.bufferedAmount > WS_LOW) return;
		if (drainTimer) {
			clearInterval(drainTimer);
			drainTimer = undefined;
		}
		for (const wake of drainWaiters.splice(0)) wake();
	};

	const waitDrain = (): Promise<void> => {
		if (closedFlag || ws.bufferedAmount <= WS_HIGH) return Promise.resolve();
		return new Promise((resolve) => {
			drainWaiters.push(resolve);
			if (!drainTimer) {
				drainTimer = setInterval(wakeDrain, WS_DRAIN_POLL_MS);
				drainTimer.unref?.();
			}
		});
	};

	const teardown = () => {
		if (closedFlag) return;
		closedFlag = true;
		if (drainTimer) {
			clearInterval(drainTimer);
			drainTimer = undefined;
		}
		for (const wake of drainWaiters.splice(0)) wake();
		bulkPending.length = 0;
		ws.off("message", onMessage);
		ws.off("close", teardown);
		ws.off("error", teardown);
		if (!control.readableEnded && !control.destroyed) control.push(null);
		try {
			if (ws.readyState === 0 || ws.readyState === 1) ws.close(1000);
		} catch {}
		resolveClosed();
	};

	const sendEncrypted = (channel: number, plaintext: Uint8Array): void => {
		if (closedFlag || ws.readyState !== 1) throw new Error("relay tunnel is closed");
		if (sendSeq >= Number.MAX_SAFE_INTEGER) throw new Error("relay sequence exhausted");
		const record = encryptRelayRecord(keys.sendKey, keys.sendIv, channel, sendSeq++, plaintext);
		ws.send(record);
	};

	const control = new Duplex({
		allowHalfOpen: false,
		read() {},
		write(chunk: Buffer | string, _enc, callback) {
			const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
			let at = 0;
			const pump = () => {
				if (closedFlag) return callback(new Error("relay tunnel is closed"));
				try {
					while (at < buf.length) {
						if (ws.bufferedAmount > WS_HIGH) {
							void waitDrain().then(pump);
							return;
						}
						const slice = buf.subarray(at, Math.min(buf.length, at + RELAY_MAX_PLAINTEXT));
						sendEncrypted(RELAY_CH_CONTROL, slice);
						at += slice.length;
					}
					callback();
				} catch (err) {
					teardown();
					callback(err instanceof Error ? err : new Error(String(err)));
				}
			};
			pump();
		},
		final(cb) {
			teardown();
			cb();
		},
		destroy(err, cb) {
			teardown();
			cb(err);
		},
	});

	const bulk: BulkChannel = {
		async send(frame: Buffer | Uint8Array) {
			if (frame.byteLength > RELAY_MAX_PLAINTEXT) {
				throw new Error(`bulk frame exceeds ${RELAY_MAX_PLAINTEXT} bytes`);
			}
			while (!closedFlag && ws.bufferedAmount > WS_HIGH) {
				await waitDrain();
			}
			if (closedFlag) throw new Error("the bulk channel is closed");
			sendEncrypted(RELAY_CH_BULK, frame);
			await new Promise<void>((r) => setImmediate(r));
		},
		onMessage(fn: (frame: Buffer) => void) {
			bulkHandler = fn;
			if (bulkPending.length) {
				for (const frame of bulkPending.splice(0)) fn(frame);
			}
		},
		close: teardown,
	};

	const onMessage = (data: unknown, isBinary: boolean) => {
		if (closedFlag) return;
		if (!isBinary) return teardown();
		const frame = toBuffer(data);
		if (!frame) return teardown();
		try {
			const { channel, plaintext } = decryptRelayRecord(keys.recvKey, keys.recvIv, recvSeq++, frame);
			if (channel === RELAY_CH_CONTROL) {
				if (!control.destroyed) control.push(plaintext);
			} else if (channel === RELAY_CH_BULK) {
				if (bulkHandler) bulkHandler(plaintext);
				else bulkPending.push(plaintext);
			} else {
				teardown();
			}
		} catch {
			teardown();
		}
	};

	ws.on("message", onMessage);
	ws.once("close", teardown);
	ws.once("error", teardown);

	return { control, bulk, close: teardown, closed };
}

/**
 * Host side of `pine-relay-v1`: proves host identity with an Ed25519 signature over both
 * ephemeral X25519 public keys and returns encrypted channels.
 *
 * When `awaitReady` is true (the normal `/meet/relay` path), attaches a single synchronous message
 * listener *before* the WebSocket finishes opening so neither `{"t":"relay_ready"}` nor an
 * immediately following binary `CLIENT_HELLO` can ever be missed between awaits.
 */
export async function acceptRelayTunnel(
	ws: WebSocket,
	signer: RelayHostSigner,
	timeoutMs = RELAY_HANDSHAKE_TIMEOUT_MS,
	options?: { awaitReady?: boolean },
): Promise<RelayTunnel> {
	if (signer.publicKeyBlob.length !== 51) {
		throw new Error("relay host signer requires a 51-byte ssh-ed25519 public key blob");
	}
	const clientHello = options?.awaitReady
		? await new Promise<Buffer>((resolve, reject) => {
				let settled = false;
				let ready = false;
				const cleanup = () => {
					clearTimeout(timer);
					ws.off("message", onMessage);
					ws.off("close", onClose);
					ws.off("error", onError);
				};
				const done = (fn: () => void) => {
					if (settled) return;
					settled = true;
					cleanup();
					fn();
				};
				const timer = setTimeout(() => done(() => reject(new Error("relay handshake timed out"))), timeoutMs);
				timer.unref?.();
				const onMessage = (data: unknown, isBinary: boolean) => {
					if (!ready) {
						if (isBinary) return done(() => reject(new Error("unexpected binary frame before relay_ready")));
						try {
							const msg = JSON.parse(String(data));
							if (msg?.t === "relay_ready") ready = true;
						} catch {}
						return;
					}
					if (!isBinary) return done(() => reject(new Error("unexpected text frame during relay handshake")));
					const buf = toBuffer(data);
					if (!buf) return done(() => reject(new Error("malformed binary frame during relay handshake")));
					done(() => resolve(buf));
				};
				const onClose = () => done(() => reject(new Error("relay closed during handshake")));
				const onError = (err: Error) => done(() => reject(err));
				if (ws.readyState === 2 || ws.readyState === 3) return done(() => reject(new Error("relay socket is closed")));
				ws.on("message", onMessage);
				ws.once("close", onClose);
				ws.once("error", onError);
			})
		: await nextBinaryMessage(ws, timeoutMs);

	if (clientHello.length !== RELAY_CLIENT_HELLO_BYTES || clientHello[0] !== RELAY_VERSION) {
		try {
			ws.close(1002);
		} catch {}
		throw new Error("invalid relay client hello");
	}
	const clientEphPub = clientHello.subarray(1, 33);
	const { priv, pubRaw: hostEphPub } = generateEphemeralX25519();
	const transcript = relayHandshakeTranscript(signer.machineId, clientEphPub, hostEphPub);
	const sig = signer.sign(Buffer.from(transcript));
	if (sig.length !== 64) {
		throw new Error("relay host Ed25519 signature must be 64 bytes");
	}
	const keys = deriveTrafficKeys("host", priv, clientEphPub, transcript);
	const serverHello = Buffer.concat([Buffer.from([RELAY_VERSION]), hostEphPub, signer.publicKeyBlob, sig]);
	if (ws.readyState !== 1) throw new Error("relay socket closed before server hello");
	const tunnel = buildEncryptedTunnel(ws, keys);
	ws.send(serverHello);
	return tunnel;
}

/**
 * Client side of `pine-relay-v1`: sends ephemeral X25519 key, verifies the host's pinned Ed25519
 * identity (`SHA-256(hostBlob) === expectedMachineId`) and signature over both ephemeral keys,
 * and returns encrypted channels. Throws before transmitting any plaintext on mismatch.
 *
 * Verification, key derivation, and `buildEncryptedTunnel()` run synchronously inside the
 * `message` handler when `SERVER_HELLO` arrives so a back-to-back encrypted record delivered in the
 * same TCP read (e.g. `pine-access-v2` `hello` on fast loopback) is never dropped across a microtask.
 */
export function dialRelayTunnel(
	ws: WebSocket,
	expectedMachineId: string,
	timeoutMs = RELAY_HANDSHAKE_TIMEOUT_MS,
): Promise<RelayTunnel> {
	const { priv, pubRaw: clientEphPub } = generateEphemeralX25519();
	if (ws.readyState !== 1) return Promise.reject(new Error("relay socket is not open"));

	return new Promise<RelayTunnel>((resolve, reject) => {
		let settled = false;
		const cleanup = () => {
			clearTimeout(timer);
			ws.off("message", onMessage);
			ws.off("close", onClose);
			ws.off("error", onError);
		};
		const fail = (err: Error, closeCode?: number) => {
			if (settled) return;
			settled = true;
			cleanup();
			if (closeCode !== undefined) {
				try {
					ws.close(closeCode);
				} catch {}
			}
			reject(err);
		};
		const timer = setTimeout(() => fail(new Error("relay handshake timed out")), timeoutMs);
		timer.unref?.();

		const onMessage = (data: unknown, isBinary: boolean) => {
			if (settled) return;
			if (!isBinary) return fail(new Error("unexpected text frame during relay handshake"), 1002);
			const serverHello = toBuffer(data);
			if (!serverHello || serverHello.length !== RELAY_SERVER_HELLO_BYTES || serverHello[0] !== RELAY_VERSION) {
				return fail(new Error("invalid relay server hello"), 1002);
			}
			const hostEphPub = serverHello.subarray(1, 33);
			const hostBlob = serverHello.subarray(33, 84);
			const hostSig = serverHello.subarray(84, 148);

			const seenId = crypto.createHash("sha256").update(hostBlob).digest("base64url");
			if (seenId !== expectedMachineId) {
				return fail(new Error(`relay host identity mismatch (expected ${expectedMachineId}, got ${seenId})`), 1008);
			}
			const rawEd = parseEd25519Blob(hostBlob);
			if (!rawEd) {
				return fail(new Error("invalid host Ed25519 public key blob in relay server hello"), 1008);
			}
			const transcript = relayHandshakeTranscript(expectedMachineId, clientEphPub, hostEphPub);
			const edPub = crypto.createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, rawEd]), format: "der", type: "spki" });
			if (!crypto.verify(null, transcript, edPub, hostSig)) {
				return fail(new Error("relay host Ed25519 signature verification failed"), 1008);
			}
			let keys: TrafficKeys;
			try {
				keys = deriveTrafficKeys("client", priv, hostEphPub, transcript);
			} catch (err) {
				return fail(err instanceof Error ? err : new Error(String(err)), 1008);
			}
			settled = true;
			cleanup();
			const tunnel = buildEncryptedTunnel(ws, keys);
			resolve(tunnel);
		};
		const onClose = () => fail(new Error("relay closed during handshake"));
		const onError = (err: Error) => fail(err);

		ws.on("message", onMessage);
		ws.once("close", onClose);
		ws.once("error", onError);
		try {
			ws.send(Buffer.concat([Buffer.from([RELAY_VERSION]), clientEphPub]));
		} catch (err) {
			fail(err instanceof Error ? err : new Error(String(err)));
		}
	});
}

/** Single-stream convenience wrapper for `MeetHost` (`src/peer-transport.ts`). */
export async function acceptRelayStream(
	ws: WebSocket,
	signer: RelayHostSigner,
	timeoutMs = RELAY_HANDSHAKE_TIMEOUT_MS,
	options?: { awaitReady?: boolean },
): Promise<Duplex> {
	const tunnel = await acceptRelayTunnel(ws, signer, timeoutMs, options);
	return tunnel.control;
}

/** Single-stream convenience wrapper for `dialWebRtcPeer` (`src/peer-transport.ts`). */
export async function dialRelayStream(
	ws: WebSocket,
	expectedMachineId: string,
	timeoutMs = RELAY_HANDSHAKE_TIMEOUT_MS,
): Promise<Duplex> {
	const tunnel = await dialRelayTunnel(ws, expectedMachineId, timeoutMs);
	return tunnel.control;
}
