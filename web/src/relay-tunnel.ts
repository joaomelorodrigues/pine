// Browser / WebCrypto implementation of Pine's end-to-end encrypted WebSocket relay fallback
// (`pine-relay-v1`). Works in every modern browser and Node 22+ with zero Node-only imports,
// interoperating byte-for-byte with `src/access/relay-tunnel.ts` on the daemon.
import { parseEd25519Blob } from "../../src/access/native-codec.ts";
import {
	isAllZero,
	parseRelayHeader,
	RELAY_CH_BULK,
	RELAY_CH_CONTROL,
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
} from "../../src/access/relay-codec.ts";
import type { NativeTransport } from "./peer.ts";
import { base64, type Transport } from "./ssh.ts";

const encoder = new TextEncoder();
const HKDF_INFO = encoder.encode(RELAY_HKDF_INFO);
const WS_HIGH = 256 * 1024;
const WS_LOW = 64 * 1024;
const WS_DRAIN_POLL_MS = 25;

function toBase64Url(bytes: Uint8Array): string {
	return base64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function toBytes(data: unknown): Promise<Uint8Array<ArrayBuffer> | undefined> {
	if (data instanceof ArrayBuffer) return new Uint8Array(data);
	if (ArrayBuffer.isView(data)) {
		const out = new Uint8Array(data.byteLength);
		out.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
		return out;
	}
	if (typeof Blob !== "undefined" && data instanceof Blob) {
		return new Uint8Array(await data.arrayBuffer());
	}
	return undefined;
}

function waitForRelayReady(ws: WebSocket, timeoutMs: number): Promise<void> {
	return new Promise((resolve, reject) => {
		let settled = false;
		const cleanup = () => {
			clearTimeout(timer);
			ws.removeEventListener("message", onMessage);
			ws.removeEventListener("close", onClose);
			ws.removeEventListener("error", onError);
		};
		const done = (fn: () => void) => {
			if (settled) return;
			settled = true;
			cleanup();
			fn();
		};
		const timer = setTimeout(() => done(() => reject(new Error("The relay did not become ready in time."))), timeoutMs);
		const onMessage = (e: MessageEvent) => {
			if (typeof e.data !== "string") return done(() => reject(new Error("Unexpected binary frame before relay ready.")));
			try {
				const msg = JSON.parse(e.data);
				if (msg?.t === "relay_ready") return done(() => resolve());
			} catch {}
		};
		const onClose = (e: CloseEvent) => done(() => reject(new Error(`The relay closed before ready (${e.code}).`)));
		const onError = () => done(() => reject(new Error("The relay connection failed.")));
		if (ws.readyState !== WebSocket.OPEN) return done(() => reject(new Error("The relay socket is not open.")));
		ws.addEventListener("message", onMessage);
		ws.addEventListener("close", onClose);
		ws.addEventListener("error", onError);
	});
}

interface TrafficKeys {
	sendKey: CryptoKey;
	recvKey: CryptoKey;
	sendIv: Uint8Array<ArrayBuffer>;
	recvIv: Uint8Array<ArrayBuffer>;
}

async function encryptRecord(
	key: CryptoKey,
	ivBase: Uint8Array<ArrayBuffer>,
	channel: number,
	seq: number,
	plaintext: Uint8Array,
): Promise<Uint8Array<ArrayBuffer>> {
	const header = relayHeader(channel, seq);
	const nonce = relayNonce(ivBase, seq);
	const plainCopy = new Uint8Array(plaintext.byteLength);
	plainCopy.set(plaintext);
	const sealed = new Uint8Array(
		await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: header, tagLength: 128 }, key, plainCopy),
	);
	const out = new Uint8Array(RELAY_HEADER_BYTES + sealed.byteLength);
	out.set(header, 0);
	out.set(sealed, RELAY_HEADER_BYTES);
	return out;
}

async function decryptRecord(
	key: CryptoKey,
	ivBase: Uint8Array<ArrayBuffer>,
	expectedSeq: number,
	frame: Uint8Array<ArrayBuffer>,
): Promise<{ channel: number; plaintext: Uint8Array<ArrayBuffer> }> {
	const parsed = parseRelayHeader(frame);
	if (!parsed || parsed.seq !== expectedSeq) {
		throw new Error("Invalid relay record header or sequence.");
	}
	const header = frame.slice(0, RELAY_HEADER_BYTES);
	const body = frame.slice(RELAY_HEADER_BYTES);
	if (body.byteLength < RELAY_TAG_BYTES) throw new Error("Truncated relay record.");
	const nonce = relayNonce(ivBase, parsed.seq);
	const plain = new Uint8Array(
		await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: header, tagLength: 128 }, key, body),
	);
	return { channel: parsed.channel, plaintext: plain };
}

/**
 * Transitions an open `/meet/join` WebSocket into an end-to-end encrypted `pine-relay-v1` tunnel
 * pinned to `expectedMachineId`. Sends `{"t":"relay"}`, waits for `{"t":"relay_ready"}`, performs
 * the authenticated ephemeral X25519 handshake, and returns a `NativeTransport` (`control` + `bulk`).
 */
export async function openEncryptedRelay(
	ws: WebSocket,
	expectedMachineId: string,
	timeoutMs = RELAY_HANDSHAKE_TIMEOUT_MS,
): Promise<NativeTransport> {
	ws.binaryType = "arraybuffer";
	const readyP = waitForRelayReady(ws, timeoutMs);
	ws.send(JSON.stringify({ t: "relay" }));
	await readyP;

	// Generate ephemeral X25519 key pair and send CLIENT_HELLO.
	const eph = (await crypto.subtle.generateKey({ name: "X25519" }, true, ["deriveBits"])) as CryptoKeyPair;
	const clientEphPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
	if (clientEphPub.byteLength !== 32) throw new Error("Unexpected X25519 public key length.");
	const clientHello = new Uint8Array(1 + 32);
	clientHello[0] = RELAY_VERSION;
	clientHello.set(clientEphPub, 1);
	const cleanupHolder = { fn: () => {} };

	// Attach a single listener BEFORE sending CLIENT_HELLO so any encrypted records sent by the
	// host immediately after SERVER_HELLO are queued while async WebCrypto key derivation runs.
	const queued: MessageEvent[] = [];
	let earlyClosed = false;
	let earlyErrored = false;
	let sawFirstFrame = false;
	let settleHello!: (fn: () => void) => void;
	const serverHelloP = new Promise<Uint8Array>((resolve, reject) => {
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			reject(new Error("The relay handshake timed out."));
		}, timeoutMs);
		settleHello = (fn) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			fn();
		};
		const onHandshakeMsg = (e: MessageEvent) => {
			if (!sawFirstFrame) {
				sawFirstFrame = true;
				if (typeof e.data === "string") return settleHello(() => reject(new Error("Unexpected text frame during relay handshake.")));
				void toBytes(e.data).then((bytes) => {
					if (!bytes) return settleHello(() => reject(new Error("Malformed binary frame during relay handshake.")));
					settleHello(() => resolve(bytes));
				});
				return;
			}
			queued.push(e);
		};
		const onHandshakeClose = () => {
			earlyClosed = true;
			settleHello(() => reject(new Error("The relay connection closed during handshake.")));
		};
		const onHandshakeError = () => {
			earlyErrored = true;
			settleHello(() => reject(new Error("The relay connection failed during handshake.")));
		};
		ws.addEventListener("message", onHandshakeMsg);
		ws.addEventListener("close", onHandshakeClose);
		ws.addEventListener("error", onHandshakeError);
		// Store cleanup on the promise for handoff or error teardown.
		(cleanupHolder as { fn: () => void }).fn = () => {
			ws.removeEventListener("message", onHandshakeMsg);
			ws.removeEventListener("close", onHandshakeClose);
			ws.removeEventListener("error", onHandshakeError);
		};
	});
	ws.send(clientHello);

	let serverHello: Uint8Array;
	try {
		serverHello = await serverHelloP;
	} catch (err) {
		cleanupHolder.fn();
		throw err;
	}

	try {
		if (serverHello.byteLength !== RELAY_SERVER_HELLO_BYTES || serverHello[0] !== RELAY_VERSION) {
			ws.close(1002);
			throw new Error("Invalid relay server hello.");
		}
		const hostEphPub = serverHello.slice(1, 33);
		const hostBlob = serverHello.slice(33, 84);
		const hostSig = serverHello.slice(84, 148);

		// Verify host identity pin before deriving or sending any traffic.
		const seenId = toBase64Url(new Uint8Array(await crypto.subtle.digest("SHA-256", hostBlob)));
		if (seenId !== expectedMachineId) {
			ws.close(1008);
			throw new Error("The computer that answered the relay does not match this machine id.");
		}
		const rawEd = parseEd25519Blob(hostBlob);
		if (!rawEd) {
			ws.close(1008);
			throw new Error("Invalid host Ed25519 key in relay handshake.");
		}
		const transcript = relayHandshakeTranscript(expectedMachineId, clientEphPub, hostEphPub);
		const edPub = await crypto.subtle.importKey("raw", rawEd, { name: "Ed25519" }, false, ["verify"]);
		const sigOk = await crypto.subtle.verify("Ed25519", edPub, hostSig, transcript);
		if (!sigOk) {
			ws.close(1008);
			throw new Error("The computer failed relay host-key authentication.");
		}

		// Derive directional AES-256-GCM keys via X25519 + HKDF-SHA256.
		const hostXPub = await crypto.subtle.importKey("raw", hostEphPub, { name: "X25519" }, false, []);
		const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: hostXPub }, eph.privateKey, 256));
		if (shared.byteLength !== 32 || isAllZero(shared)) {
			ws.close(1008);
			throw new Error("Relay key agreement produced an invalid shared secret.");
		}
		const salt = new Uint8Array(await crypto.subtle.digest("SHA-256", transcript));
		const hkdfKey = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveBits"]);
		const km = new Uint8Array(
			await crypto.subtle.deriveBits(
				{ name: "HKDF", hash: "SHA-256", salt, info: HKDF_INFO },
				hkdfKey,
				RELAY_KEY_MATERIAL_BYTES * 8,
			),
		);
		const sendKey = await crypto.subtle.importKey("raw", km.slice(0, 32), { name: "AES-GCM" }, false, ["encrypt"]);
		const recvKey = await crypto.subtle.importKey("raw", km.slice(32, 64), { name: "AES-GCM" }, false, ["decrypt"]);
		const keys: TrafficKeys = {
			sendKey,
			recvKey,
			sendIv: km.slice(64, 76),
			recvIv: km.slice(76, 88),
		};

		cleanupHolder.fn();
		return wrapEncryptedSocket(ws, keys, queued, earlyClosed, earlyErrored);
	} catch (err) {
		cleanupHolder.fn();
		throw err;
	}
}

function wrapEncryptedSocket(
	ws: WebSocket,
	keys: TrafficKeys,
	queued: MessageEvent[] = [],
	earlyClosed = false,
	earlyErrored = false,
): NativeTransport {
	let over = false;
	let sendSeq = 0;
	let recvSeq = 0;
	let finish!: (reason?: Error) => void;
	const ended = new Promise<Error | undefined>((resolve) => (finish = resolve));

	let controlListener: ((bytes: Uint8Array) => void) | undefined;
	let bulkListener: ((bytes: Uint8Array) => void) | undefined;
	const earlyControl: Uint8Array[] = [];
	const earlyBulk: Uint8Array[] = [];

	// Serialize outbound encryption & sends so `sendSeq` stays strictly monotonic on the wire.
	let sendChain = Promise.resolve();
	// Serialize inbound decrypts so `recvSeq` is checked in arrival order.
	let recvChain = Promise.resolve();

	const end = (reason?: Error) => {
		if (over) return;
		over = true;
		ws.removeEventListener("message", onMessage);
		ws.removeEventListener("close", onClose);
		ws.removeEventListener("error", onError);
		try {
			if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) ws.close(1000);
		} catch {}
		finish(reason);
	};

	const waitRoom = () =>
		new Promise<void>((resolve) => {
			if (over || ws.bufferedAmount <= WS_LOW) return resolve();
			const poll = setInterval(() => {
				if (over || ws.bufferedAmount <= WS_LOW) {
					clearInterval(poll);
					resolve();
				}
			}, WS_DRAIN_POLL_MS);
		});

	const enqueueSend = (channel: number, bytes: Uint8Array): Promise<void> => {
		const p = sendChain.then(async () => {
			for (let at = 0; at < bytes.byteLength || (bytes.byteLength === 0 && at === 0); ) {
				if (over || ws.readyState !== WebSocket.OPEN) throw new Error("The connection to the computer is closed.");
				if (ws.bufferedAmount > WS_HIGH) {
					await waitRoom();
					continue;
				}
				const endAt = Math.min(bytes.byteLength, at + RELAY_MAX_PLAINTEXT);
				const slice = bytes.subarray(at, endAt);
				const record = await encryptRecord(keys.sendKey, keys.sendIv, channel, sendSeq++, slice);
				if (over || ws.readyState !== WebSocket.OPEN) throw new Error("The connection to the computer is closed.");
				ws.send(record);
				at = endAt;
				if (bytes.byteLength === 0) break;
			}
		});
		sendChain = p.catch(() => {});
		return p;
	};

	const onMessage = (e: MessageEvent) => {
		if (over) return;
		recvChain = recvChain.then(async () => {
			if (over) return;
			if (typeof e.data === "string") return end(new Error("Unexpected text frame on encrypted relay."));
			const frame = await toBytes(e.data);
			if (!frame) return end(new Error("Malformed binary frame on encrypted relay."));
			try {
				const { channel, plaintext } = await decryptRecord(keys.recvKey, keys.recvIv, recvSeq++, frame);
				if (channel === RELAY_CH_CONTROL) {
					if (controlListener) controlListener(plaintext);
					else earlyControl.push(plaintext);
				} else if (channel === RELAY_CH_BULK) {
					if (bulkListener) bulkListener(plaintext);
					else earlyBulk.push(plaintext);
				} else {
					end(new Error("Unknown relay channel."));
				}
			} catch (err) {
				end(err instanceof Error ? err : new Error(String(err)));
			}
		});
	};

	const onClose = () => end();
	const onError = () => end(new Error("The relay connection failed."));

	ws.addEventListener("message", onMessage);
	ws.addEventListener("close", onClose);
	ws.addEventListener("error", onError);

	// Drain any encrypted records that arrived while WebCrypto key derivation was running.
	for (const ev of queued) onMessage(ev);
	if (earlyErrored) onError();
	else if (earlyClosed || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) onClose();

	const control: Transport = {
		write: (bytes) => enqueueSend(RELAY_CH_CONTROL, bytes),
		onData(listener) {
			controlListener = listener;
			for (const b of earlyControl.splice(0)) listener(b);
		},
		ended,
		close: () => end(),
	};

	const bulk = {
		send: (frame: Uint8Array) => enqueueSend(RELAY_CH_BULK, frame),
		onMessage(listener: (frame: Uint8Array) => void) {
			bulkListener = listener;
			for (const b of earlyBulk.splice(0)) listener(b);
		},
		close: () => end(),
	};

	return { control, bulk, close: () => end() };
}
