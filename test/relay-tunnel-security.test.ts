// Tier 1 security regression tests for Pine's end-to-end encrypted WebSocket relay (`pine-relay-v1`).
// Proves host-pinned Ed25519 authentication, ephemeral X25519 key agreement, AES-256-GCM integrity,
// AAD binding, strict monotonic replay protection, and MITM resistance with zero network or timers.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type WebSocket from "ws";
import {
	RELAY_CH_BULK,
	RELAY_CH_CONTROL,
	RELAY_MAX_PLAINTEXT,
	RELAY_VERSION,
	relayHandshakeTranscript,
} from "../src/access/relay-codec.ts";
import {
	acceptRelayStream,
	acceptRelayTunnel,
	decryptRelayRecord,
	dialRelayStream,
	dialRelayTunnel,
	encryptRelayRecord,
	type RelayHostSigner,
} from "../src/access/relay-tunnel.ts";

/** Generate an Ed25519 host identity and `RelayHostSigner`. */
function makeHostIdentity(): RelayHostSigner {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
	const spki = publicKey.export({ format: "der", type: "spki" }) as Buffer;
	const rawPub = spki.subarray(spki.length - 32);
	const keyType = Buffer.from("ssh-ed25519");
	const publicKeyBlob = Buffer.concat([
		Buffer.from([0, 0, 0, keyType.length]),
		keyType,
		Buffer.from([0, 0, 0, rawPub.length]),
		rawPub,
	]);
	const machineId = crypto.createHash("sha256").update(publicKeyBlob).digest("base64url");
	return {
		machineId,
		publicKeyBlob,
		sign: (data: Buffer) => crypto.sign(null, data, privateKey),
	};
}

/** In-memory paired mock WebSockets with an optional adversarial wire hook (`onWire`). */
function makePairedSockets(onWire?: (dir: "c2h" | "h2c", data: Buffer, forward: (buf: Buffer) => void) => void): {
	clientWs: WebSocket;
	hostWs: WebSocket;
	wireFrames: Array<{ dir: "c2h" | "h2c"; data: Buffer }>;
} {
	const wireFrames: Array<{ dir: "c2h" | "h2c"; data: Buffer }> = [];

	class MockWs extends EventEmitter {
		readyState = 1;
		bufferedAmount = 0;
		peer!: MockWs;
		dir!: "c2h" | "h2c";

		send(data: unknown) {
			if (this.readyState !== 1) throw new Error("socket not open");
			const buf = Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(data as Uint8Array);
			wireFrames.push({ dir: this.dir, data: buf });
			const deliver = (out: Buffer) => {
				queueMicrotask(() => {
					if (this.peer.readyState === 1) this.peer.emit("message", out, true);
				});
			};
			if (onWire) onWire(this.dir, buf, deliver);
			else deliver(buf);
		}

		close(code = 1000) {
			if (this.readyState === 3) return;
			this.readyState = 3;
			queueMicrotask(() => {
				this.emit("close", code);
				if (this.peer.readyState !== 3) {
					this.peer.readyState = 3;
					this.peer.emit("close", code);
				}
			});
		}
	}

	const clientWs = new MockWs();
	const hostWs = new MockWs();
	clientWs.peer = hostWs;
	clientWs.dir = "c2h";
	hostWs.peer = clientWs;
	hostWs.dir = "h2c";
	return { clientWs: clientWs as unknown as WebSocket, hostWs: hostWs as unknown as WebSocket, wireFrames };
}

test("pine-relay-v1 record codec: round-trip, AAD binding, ciphertext tamper, replay, and oversize checks", () => {
	const key = crypto.randomBytes(32);
	const ivBase = crypto.randomBytes(12);
	const msg = Buffer.from("secret control payload");

	const frame0 = encryptRelayRecord(key, ivBase, RELAY_CH_CONTROL, 0, msg);
	const dec0 = decryptRelayRecord(key, ivBase, 0, frame0);
	assert.equal(dec0.channel, RELAY_CH_CONTROL);
	assert.deepEqual(dec0.plaintext, msg);

	// Replaying seq 0 when expecting seq 1 must fail.
	assert.throws(() => decryptRelayRecord(key, ivBase, 1, frame0), /header or sequence/);

	// Flipping channel byte (AAD) must fail GCM authentication.
	const flippedChannel = Buffer.from(frame0);
	flippedChannel[0] = RELAY_CH_BULK;
	assert.throws(() => decryptRelayRecord(key, ivBase, 0, flippedChannel));

	// Flipping sequence byte must fail sequence check and AAD.
	const flippedSeq = Buffer.from(frame0);
	flippedSeq[8] ^= 0x01;
	assert.throws(() => decryptRelayRecord(key, ivBase, 0, flippedSeq));
	assert.throws(() => decryptRelayRecord(key, ivBase, 1, flippedSeq));

	// Flipping ciphertext byte must fail GCM authentication.
	const flippedBody = Buffer.from(frame0);
	flippedBody[12] ^= 0x80;
	assert.throws(() => decryptRelayRecord(key, ivBase, 0, flippedBody));

	// Flipping tag byte must fail GCM authentication.
	const flippedTag = Buffer.from(frame0);
	flippedTag[flippedTag.length - 1] ^= 0x01;
	assert.throws(() => decryptRelayRecord(key, ivBase, 0, flippedTag));

	// Oversize plaintext must be rejected.
	assert.throws(() => encryptRelayRecord(key, ivBase, RELAY_CH_CONTROL, 0, Buffer.alloc(RELAY_MAX_PLAINTEXT + 1)), /exceeds/);
});

test("pine-relay-v1 tunnel: bidirectional control + bulk + chunking (>64 KiB) with zero plaintext on the wire", async () => {
	const host = makeHostIdentity();
	const { clientWs, hostWs, wireFrames } = makePairedSockets();

	const [hostTunnel, clientTunnel] = await Promise.all([
		acceptRelayTunnel(hostWs, host, 5_000),
		dialRelayTunnel(clientWs, host.machineId, 5_000),
	]);

	// Control stream: client -> host and host -> client (including > 64 KiB chunking).
	const bigControl = Buffer.from("CONTROL_SECRET_MARKER_".repeat(4_000)); // ~88 KiB
	assert.ok(bigControl.length > RELAY_MAX_PLAINTEXT);
	const hostControlChunks: Buffer[] = [];
	const hostGotBig = new Promise<Buffer>((resolve) => {
		hostTunnel.control.on("data", (chunk: Buffer) => {
			hostControlChunks.push(chunk);
			const total = Buffer.concat(hostControlChunks);
			if (total.length >= bigControl.length) resolve(total);
		});
	});
	clientTunnel.control.write(bigControl);
	assert.deepEqual(await hostGotBig, bigControl);

	// Bulk channel: host -> client framed message.
	const bulkSecret = Buffer.from("BULK_CONFIDENTIAL_PAYLOAD_999");
	const clientGotBulk = new Promise<Buffer>((resolve) => {
		clientTunnel.bulk.onMessage((frame) => resolve(frame));
	});
	await hostTunnel.bulk.send(bulkSecret);
	assert.deepEqual(await clientGotBulk, bulkSecret);

	// Verify zero plaintext leaked onto the relay WebSocket wire.
	const allWire = Buffer.concat(wireFrames.map((f) => f.data));
	assert.equal(allWire.includes(Buffer.from("CONTROL_SECRET_MARKER_")), false, "control plaintext must not appear on wire");
	assert.equal(allWire.includes(bulkSecret), false, "bulk plaintext must not appear on wire");

	clientTunnel.close();
	await Promise.all([clientTunnel.closed, hostTunnel.closed]);
});

test("pine-relay-v1 stream: Pine-to-Pine peer stream round-trip", async () => {
	const host = makeHostIdentity();
	const { clientWs, hostWs } = makePairedSockets();
	const [hostStream, clientStream] = await Promise.all([
		acceptRelayStream(hostWs, host, 5_000),
		dialRelayStream(clientWs, host.machineId, 5_000),
	]);

	const received = new Promise<Buffer>((resolve) => hostStream.once("data", resolve));
	clientStream.write(Buffer.from("peer-rpc-hello"));
	assert.equal((await received).toString("utf8"), "peer-rpc-hello");

	const reply = new Promise<Buffer>((resolve) => clientStream.once("data", resolve));
	hostStream.write(Buffer.from("peer-rpc-world"));
	assert.equal((await reply).toString("utf8"), "peer-rpc-world");

	clientStream.destroy();
	hostStream.destroy();
});

test("pine-relay-v1 MITM defense: swapped host identity is rejected before any plaintext is sent", async () => {
	const realHost = makeHostIdentity();
	const attackerHost = makeHostIdentity();
	const { clientWs, hostWs, wireFrames } = makePairedSockets();

	// Client expects realHost.machineId, while attacker answers with a valid signature for attackerHost.
	const hostPromise = acceptRelayTunnel(hostWs, attackerHost, 5_000);
	await assert.rejects(
		dialRelayTunnel(clientWs, realHost.machineId, 5_000),
		/identity mismatch/,
	);
	// Client only ever sent CLIENT_HELLO (33 bytes), never any application data.
	const clientFrames = wireFrames.filter((f) => f.dir === "c2h");
	assert.equal(clientFrames.length, 1);
	assert.equal(clientFrames[0].data.length, 33);
	const tunnel = await hostPromise;
	tunnel.close();
});

test("pine-relay-v1 MITM defense: tampered Ed25519 signature in SERVER_HELLO is rejected", async () => {
	const host = makeHostIdentity();
	const { clientWs, hostWs } = makePairedSockets((dir, data, forward) => {
		if (dir === "h2c" && data.length === 148) {
			const tampered = Buffer.from(data);
			tampered[tampered.length - 1] ^= 0x01; // flip last bit of Ed25519 signature
			return forward(tampered);
		}
		forward(data);
	});

	const hostPromise = acceptRelayTunnel(hostWs, host, 5_000);
	await assert.rejects(
		dialRelayTunnel(clientWs, host.machineId, 5_000),
		/signature verification failed/,
	);
	(await hostPromise).close();
});

test("pine-relay-v1 MITM defense: tampered ephemeral host X25519 key breaks transcript signature", async () => {
	const host = makeHostIdentity();
	const { clientWs, hostWs } = makePairedSockets((dir, data, forward) => {
		if (dir === "h2c" && data.length === 148) {
			const tampered = Buffer.from(data);
			tampered[10] ^= 0x04; // flip bit inside hostEphPub
			return forward(tampered);
		}
		forward(data);
	});

	const hostPromise = acceptRelayTunnel(hostWs, host, 5_000);
	await assert.rejects(
		dialRelayTunnel(clientWs, host.machineId, 5_000),
		/signature verification failed/,
	);
	(await hostPromise).close();
});

test("pine-relay-v1 MITM defense: all-zero low-order X25519 public key is rejected even when validly signed", async () => {
	const host = makeHostIdentity();
	const { clientWs, hostWs } = makePairedSockets();

	// Malicious host signs an all-zero X25519 public key (RFC 7748 low-order point).
	const clientHelloPromise = new Promise<Buffer>((resolve) => {
		hostWs.once("message", (d: Buffer) => resolve(d));
	});
	const dialPromise = dialRelayTunnel(clientWs, host.machineId, 5_000);
	const clientHello = await clientHelloPromise;
	const clientEphPub = clientHello.subarray(1, 33);
	const zeroPub = Buffer.alloc(32, 0);
	const transcript = relayHandshakeTranscript(host.machineId, clientEphPub, zeroPub);
	const sig = host.sign(Buffer.from(transcript));
	hostWs.send(Buffer.concat([Buffer.from([RELAY_VERSION]), zeroPub, host.publicKeyBlob, sig]));

	await assert.rejects(dialPromise, /invalid shared secret|failed during derivation/);
});

test("pine-relay-v1 active wire tampering or replay tears down tunnel with zero corrupted plaintext emitted", async () => {
	const host = makeHostIdentity();
	let dataFrames = 0;
	let savedFrame: Buffer | undefined;
	const { clientWs, hostWs } = makePairedSockets((dir, data, forward) => {
		if (dir === "c2h" && data.length !== 33) {
			dataFrames++;
			if (dataFrames === 1) {
				savedFrame = Buffer.from(data);
				forward(data);
				// Immediately replay the first valid encrypted record after it!
				forward(savedFrame);
				return;
			}
		}
		forward(data);
	});

	const [hostTunnel, clientTunnel] = await Promise.all([
		acceptRelayTunnel(hostWs, host, 5_000),
		dialRelayTunnel(clientWs, host.machineId, 5_000),
	]);

	const seen: Buffer[] = [];
	const ended = new Promise<void>((resolve) => {
		hostTunnel.control.on("data", (chunk: Buffer) => seen.push(chunk));
		hostTunnel.control.once("end", resolve);
		hostTunnel.control.once("close", resolve);
	});
	clientTunnel.control.write(Buffer.from("once-only"));
	await Promise.all([hostTunnel.closed, clientTunnel.closed, ended]);
	// Only the single valid record was delivered; the replayed duplicate tore down the tunnel.
	assert.equal(Buffer.concat(seen).toString("utf8"), "once-only");
});
