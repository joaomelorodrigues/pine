// Tier 1 security & invariant tests for daemon-owned Remote Access (ADR 0014):
// - Zero-re-pairing idempotent migration of legacy Electron vault into `<home>/data/access/access.json` (0600)
// - `access/#` reserved topic & zero secrets (`pairing.link`, `request.code`) in SQLite event log (Rules 1, 6)
// - Remote native clients blocked from `/access/migrate` with 403 (Rule 1)
// - Pure `node:crypto` OpenSSH Ed25519 key parsing with zero `ssh2` dependency
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { describe, it } from "node:test";
import { DaemonAccess } from "../src/access/daemon.ts";
import { fileVault } from "../src/access/host.ts";
import { createNativeAccessServer, inProcessDaemonBackend } from "../src/access/native.ts";
import { clientTranscript } from "../src/access/native-codec.ts";
import type { BulkChannel } from "../src/access/peer.ts";
import { AccessStore, memoryVault } from "../src/access/store.ts";
import { RESERVED_TOPICS } from "../src/config.ts";
import { Bus, openDb } from "../src/store.ts";
import { createLogger, topicMatches } from "../src/util.ts";

function makeTempDir(prefix: string): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function duplexPair(): [Duplex, Duplex] {
	let b!: Duplex;
	const a = new Duplex({
		read() {},
		write(chunk, _enc, cb) {
			b.push(chunk);
			cb();
		},
		final(cb) {
			b.push(null);
			cb();
		},
	});
	b = new Duplex({
		read() {},
		write(chunk, _enc, cb) {
			a.push(chunk);
			cb();
		},
		final(cb) {
			a.push(null);
			cb();
		},
	});
	return [a, b];
}

function encodeControlFrame(obj: unknown): Buffer {
	const json = Buffer.from(JSON.stringify(obj), "utf8");
	const head = Buffer.alloc(4);
	head.writeUInt32BE(json.length, 0);
	return Buffer.concat([head, json]);
}

function makeFakeChannels() {
	const [hostControl, clientControl] = duplexPair();
	const replies: Array<Record<string, unknown>> = [];
	const waiters: Array<{ pred: (m: Record<string, unknown>) => boolean; resolve: (m: Record<string, unknown>) => void }> = [];
	let buf = Buffer.alloc(0);

	clientControl.on("data", (chunk: Buffer) => {
		buf = Buffer.concat([buf, chunk]);
		while (buf.length >= 4) {
			const len = buf.readUInt32BE(0);
			if (buf.length < 4 + len) break;
			const msg = JSON.parse(buf.subarray(4, 4 + len).toString("utf8")) as Record<string, unknown>;
			buf = buf.subarray(4 + len);
			replies.push(msg);
			for (let i = waiters.length - 1; i >= 0; i--) {
				if (waiters[i].pred(msg)) {
					const w = waiters.splice(i, 1)[0];
					w.resolve(msg);
				}
			}
		}
	});

	const hostBulk: BulkChannel = {
		send: async () => {},
		onMessage: () => {},
		close: () => {},
	};

	const sendFromClient = (obj: unknown) => {
		clientControl.write(encodeControlFrame(obj));
	};
	const waitReply = (pred: (m: Record<string, unknown>) => boolean) =>
		new Promise<Record<string, unknown>>((resolve, reject) => {
			const existing = replies.find(pred);
			if (existing) return resolve(existing);
			const timer = setTimeout(() => reject(new Error("timeout waiting for reply")), 2000);
			waiters.push({
				pred,
				resolve: (m) => {
					clearTimeout(timer);
					resolve(m);
				},
			});
		});

	return { hostControl, hostBulk, sendFromClient, waitReply };
}

function makeDeviceKey() {
	const pair = generateKeyPairSync("ed25519");
	const spki = pair.publicKey.export({ format: "der", type: "spki" });
	const rawPub = spki.subarray(spki.length - 32);
	const alg = Buffer.from("ssh-ed25519", "latin1");
	const u32 = (n: number) => {
		const b = Buffer.alloc(4);
		b.writeUInt32BE(n);
		return b;
	};
	const blob = Buffer.concat([u32(alg.length), alg, u32(rawPub.length), rawPub]);
	return { privateKey: pair.privateKey, rawPub, blob };
}

describe("daemon-owned remote access security & migration (ADR 0014)", () => {
	it("reserves access/# topics so agents cannot spoof remote access wake-ups (Rule 1)", () => {
		assert.ok(RESERVED_TOPICS.includes("access/#"));
		assert.ok(RESERVED_TOPICS.some((p) => topicMatches(p, "access/changed")));
		assert.ok(RESERVED_TOPICS.some((p) => topicMatches(p, "access/paired")));
		assert.ok(RESERVED_TOPICS.some((p) => topicMatches(p, "access/asked")));
	});

	it("parses OpenSSH Ed25519 keys with pure node:crypto without ssh2", async () => {
		const store = await AccessStore.open(memoryVault());
		assert.equal(store.publicKey().length, 51);
		const sig = store.sign(Buffer.from("pine-access-v2"));
		assert.equal(sig.length, 64);
		assert.ok(store.machineId().length > 20);
	});

	it("migrates legacy Electron vault idempotently, preserves machineId & paired devices, sets 0600, and keeps secrets out of Bus", async () => {
		const tmp = makeTempDir("pine-access-daemon-");
		const db = openDb(path.join(tmp, "pine.sqlite"));
		const log = createLogger("error", "test:access", () => {});
		const bus = new Bus(db, log);
		try {
			// Build a legacy vault with an already-paired phone.
			const legacyVault = memoryVault();
			const legacyStore = await AccessStore.open(legacyVault);
			const dev = makeDeviceKey();
			const added = await legacyStore.add({ name: "Pixel 11", key: dev.blob });
			const expectedMachineId = legacyStore.machineId();
			const legacyJson = legacyVault.text!;

			const access = new DaemonAccess({
				dataDir: tmp,
				bus,
				log,
				daemon: async () => JSON.stringify({ base: "http://127.0.0.1:1", token: "unused", mode: "attached", started: false, home: tmp }),
			});
			try {
				const vaultPath = path.join(tmp, "access", "access.json");
				// Rejects malformed vault JSON without creating access.json.
				await assert.rejects(() => access.migrate({ vaultJson: "{not-json" }));
				assert.equal(fs.existsSync(vaultPath), false);

				// First migration succeeds (keep enabled:false so test opens zero external sockets).
				const first = await access.migrate({
					prefs: { enabled: false, visible: false, service: "https://example.invalid" },
					vaultJson: legacyJson,
				});
				assert.equal(first.migrated, true);
				assert.equal(first.state.devices.length, 1);
				assert.equal(first.state.devices[0].id, added.id);
				assert.equal(first.state.devices[0].name, "Pixel 11");

				// Verify persisted daemon vault has exact same machineId and 0600 permissions.
				const reopened = await AccessStore.open(fileVault(vaultPath));
				assert.equal(reopened.machineId(), expectedMachineId);
				assert.equal(reopened.devices().length, 1);
				if (process.platform !== "win32") {
					const mode = fs.statSync(vaultPath).mode & 0o777;
					assert.equal(mode, 0o600);
				}

				// Second migration with a different vault MUST be a no-op (never overwrites existing identity/devices).
				const intruderVault = memoryVault();
				await AccessStore.open(intruderVault);
				const second = await access.migrate({
					prefs: { enabled: true },
					vaultJson: intruderVault.text!,
				});
				assert.equal(second.migrated, false);
				assert.equal(second.state.devices.length, 1);
				assert.equal((await AccessStore.open(fileVault(vaultPath))).machineId(), expectedMachineId);

				// Bus events must never contain secret links or pairing codes (Rule 6).
				const events = bus.query({ topic: "access/#" });
				for (const ev of events) {
					const serialized = JSON.stringify(ev.payload);
					assert.equal(serialized.includes("link"), false);
					assert.equal(serialized.includes("code"), false);
				}
			} finally {
				await access.stop();
			}
		} finally {
			db.close();
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});

	it("blocks remote native clients from calling POST /access/migrate with 403 (Rule 1)", async () => {
		const tmp = makeTempDir("pine-access-native-");
		const db = openDb(path.join(tmp, "pine.sqlite"));
		const bus = new Bus(db, createLogger("error", "test:access", () => {}));
		try {
			const store = await AccessStore.open(memoryVault());
			const dev = makeDeviceKey();
			await store.add({ name: "Remote Phone", key: dev.blob });
			const backend = inProcessDaemonBackend(bus, async () =>
				JSON.stringify({ base: "http://127.0.0.1:1", token: "unused", mode: "attached", started: false, home: tmp }),
			);
			const server = createNativeAccessServer({ store, backend });
			const ch = makeFakeChannels();
			server.accept(ch.hostControl, ch.hostBulk);

			// Handshake: receive hello, sign transcript, receive ready.
			const hello = await ch.waitReply((m) => m.t === "hello");
			assert.equal(hello.key, store.publicKey().toString("base64"));
			const clientNonce = Buffer.alloc(32, 7).toString("base64url");
			const device = store.devices()[0];
			const transcript = clientTranscript(store.machineId(), device.id, clientNonce, String(hello.nonce));
			const authSig = sign(null, transcript, dev.privateKey).toString("base64url");
			ch.sendFromClient({
				t: "auth",
				key: dev.blob.toString("base64"),
				nonce: clientNonce,
				sig: authSig,
			});
			const ready = await ch.waitReply((m) => m.t === "ready");
			assert.equal(typeof ready.sig, "string");

			// Attempt to call POST /access/migrate from the remote paired phone -> MUST be 403!
			ch.sendFromClient({
				t: "req",
				id: 1,
				method: "POST",
				url: "/access/migrate",
				body: { vaultJson: "{}" },
			});
			const res = await ch.waitReply((m) => m.t === "res" && m.id === 1);
			assert.equal(res.status, 403);

			server.close();
		} finally {
			db.close();
			fs.rmSync(tmp, { recursive: true, force: true });
		}
	});
});
