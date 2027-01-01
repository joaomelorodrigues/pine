// Tier-1 security and protocol invariant tests for native two-channel WebRTC access (`pine-access-v2`).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { after, before, test } from "node:test";
import { gunzipSync, gzipSync } from "node:zlib";
import { type AccessHost, startAccessHost } from "../../src/access/host.ts";
import { createNativeAccessServer, httpDaemonBackend } from "../../src/access/native.ts";
import { type BulkChannel, type NativeChannels, offerNative, type Peer, type Signal } from "../../src/access/peer.ts";
import { AccessStore, memoryVault } from "../../src/access/store.ts";
import { type Meeting, serveMeeting, until } from "./support/meeting.ts";
import {
	connectNativeAccess,
	httpSseDaemonBackend,
	newNativeClientKey,
	type NativeClientKey,
} from "./support/native-client.ts";

const DAEMON_TOKEN = "super-secret-daemon-token-must-never-cross-wire";
const LARGE_PAYLOAD = randomBytes(1024 * 1024); // 1 MiB incompressible
const VIDEO_BYTES = randomBytes(256 * 1024);

let daemonServer: http.Server;
let daemonPort: number;
let sseEmit: ((line: string) => void) | undefined;
let lastSeenEventId: string | undefined;
let backendHits = 0;

const folders: string[] = [];
const hosts: AccessHost[] = [];
const meetings: Meeting[] = [];

function keyPair(): NativeClientKey {
	return newNativeClientKey();
}

function joinNative(service: string, id: string): { peer: Peer; native: Promise<NativeChannels>; close(): void } {
	const ws = new WebSocket(`${service.replace(/^http/, "ws")}/meet/join?id=${id}`);
	const early: string[] = [];
	let ready = false;
	const send = (d: Signal) => {
		const text = JSON.stringify({ t: "signal", d });
		if (ready) ws.send(text);
		else early.push(text);
	};
	const closed = new Promise<number>((resolve) => ws.addEventListener("close", (e) => resolve(e.code)));
	let peer: Peer | undefined;
	ws.addEventListener("message", (e) => {
		const message = JSON.parse(String(e.data));
		if (message.t === "ready") {
			ready = true;
			for (const text of early.splice(0)) ws.send(text);
		} else if (message.t === "signal") {
			peer?.signal(message.d);
		}
	});
	const opened = new Promise<Peer>((resolve, reject) => {
		ws.addEventListener("message", (e) => {
			if (JSON.parse(String(e.data)).t !== "ready") return;
			peer = offerNative({ ice: [], send });
			resolve(peer);
		});
		closed.then((code) => reject(new Error(`the meeting closed with ${code}`)));
	});
	opened.catch(() => {});
	const native = opened.then((p) => p.native);
	native.catch(() => {});
	let open = false;
	native.then(
		() => {
			open = true;
			ws.close();
		},
		() => {},
	);
	closed.then(() => !open && peer?.close());
	return {
		get peer() {
			return peer!;
		},
		native,
		close() {
			ws.close();
			peer?.close();
		},
	};
}

before(async () => {
	daemonServer = http.createServer((req, res) => {
		backendHits++;
		if (req.headers.authorization !== `Bearer ${DAEMON_TOKEN}`) {
			res.writeHead(401, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: "unauthorized" }));
			return;
		}
		const url = new URL(req.url ?? "/", "http://127.0.0.1");
		if (url.pathname === "/status") {
			const payload = JSON.stringify({ ok: true, mode: "safe" });
			res.writeHead(200, { "content-type": "application/json" });
			res.end(payload);
			return;
		}
		if (url.pathname === "/gzip-small") {
			const raw = Buffer.from(JSON.stringify({ hello: "world", pad: "x".repeat(6000) }), "utf8");
			const wantsGzip = String(req.headers["accept-encoding"] ?? "").includes("gzip");
			if (wantsGzip) {
				const gz = gzipSync(raw);
				res.writeHead(200, { "content-type": "application/json", "content-encoding": "gzip", "content-length": String(gz.length) });
				res.end(gz);
			} else {
				res.writeHead(200, { "content-type": "application/json", "content-length": String(raw.length) });
				res.end(raw);
			}
			return;
		}
		if (url.pathname === "/echo" && req.method === "POST") {
			const chunks: Buffer[] = [];
			req.on("data", (c: Buffer) => chunks.push(c));
			req.on("end", () => {
				const body = Buffer.concat(chunks);
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ bytes: body.length, ok: true }));
			});
			return;
		}
		if (url.pathname === "/large") {
			res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(LARGE_PAYLOAD.length) });
			res.end(LARGE_PAYLOAD);
			return;
		}
		if (url.pathname === "/slow-large") {
			res.writeHead(200, { "content-type": "application/octet-stream" });
			let sent = 0;
			const timer = setInterval(() => {
				if (res.destroyed) return clearInterval(timer);
				const chunk = LARGE_PAYLOAD.subarray(sent, sent + 32 * 1024);
				if (!chunk.length) {
					clearInterval(timer);
					res.end();
					return;
				}
				sent += chunk.length;
				res.write(chunk);
			}, 15);
			req.once("close", () => clearInterval(timer));
			return;
		}
		if (url.pathname === "/media/tool/clip") {
			const range = req.headers.range;
			if (range) {
				const m = /^bytes=(\d+)-(\d*)$/.exec(range);
				if (m) {
					const start = Number(m[1]);
					const end = m[2] ? Math.min(VIDEO_BYTES.length - 1, Number(m[2])) : VIDEO_BYTES.length - 1;
					const slice = VIDEO_BYTES.subarray(start, end + 1);
					res.writeHead(206, {
						"content-type": "video/mp4",
						"accept-ranges": "bytes",
						"content-range": `bytes ${start}-${end}/${VIDEO_BYTES.length}`,
						"content-length": String(slice.length),
					});
					res.end(req.method === "HEAD" ? undefined : slice);
					return;
				}
			}
			res.writeHead(200, { "content-type": "video/mp4", "accept-ranges": "bytes", "content-length": String(VIDEO_BYTES.length) });
			res.end(req.method === "HEAD" ? undefined : VIDEO_BYTES);
			return;
		}
		if (url.pathname === "/media/tool/evil-svg") {
			res.writeHead(200, { "content-type": "image/svg+xml" });
			res.end("<svg onload='alert(1)'/>");
			return;
		}
		if (url.pathname === "/home/download" && req.method === "POST") {
			res.writeHead(200, {
				"content-type": "application/zip",
				"content-disposition": 'attachment; filename="bundle.zip"',
			});
			res.end(Buffer.from("PK\x03\x04test-zip"));
			return;
		}
		if (url.pathname === "/events/stream") {
			lastSeenEventId = typeof req.headers["last-event-id"] === "string" ? req.headers["last-event-id"] : undefined;
			res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
			res.write(": ok\n\n");
			sseEmit = (line: string) => {
				if (!res.destroyed) res.write(line);
			};
			req.once("close", () => {
				sseEmit = undefined;
			});
			return;
		}
		res.writeHead(404, { "content-type": "application/json" });
		res.end(JSON.stringify({ error: "not found" }));
	});
	await new Promise<void>((r) => daemonServer.listen(0, "127.0.0.1", r));
	daemonPort = (daemonServer.address() as AddressInfo).port;
});

after(async () => {
	await Promise.all(hosts.map((h) => h.stop()));
	await Promise.all(meetings.map((m) => m.close()));
	daemonServer.closeAllConnections();
	await new Promise<void>((r) => daemonServer.close(() => r()));
	for (const f of folders) rmSync(f, { recursive: true, force: true });
});

const serviceLine = () =>
	JSON.stringify({
		base: `http://127.0.0.1:${daemonPort}`,
		token: DAEMON_TOKEN,
		mode: "safe",
		started: "2026-12-26T00:00:00.000Z",
		home: "/tmp/pine-test",
		version: "0.22.2",
	});

const folder = () => {
	const f = mkdtempSync(path.join(tmpdir(), "pine-access-native-"));
	folders.push(f);
	return f;
};

async function meeting(options: Parameters<typeof serveMeeting>[0] = {}) {
	const m = await serveMeeting(options);
	meetings.push(m);
	return m;
}

async function setupHost(service: string) {
	const host = await startAccessHost({
		service,
		folder: folder(),
		daemon: async () => serviceLine(),
		backend: httpSseDaemonBackend(async () => serviceLine()),
		retry: { firstMs: 50, maxMs: 400 },
	});
	hosts.push(host);
	const phone = keyPair();
	const device = await host.store.add({ key: phone.publicBlob, name: "Pixel" });
	await until(() => host.status() === "waiting", "host waits");
	return { host, phone, device };
}

function memoryBulkPair(): [BulkChannel, BulkChannel] {
	let onA: ((f: Buffer) => void) | undefined;
	let onB: ((f: Buffer) => void) | undefined;
	const qA: Buffer[] = [];
	const qB: Buffer[] = [];
	let closed = false;
	const a: BulkChannel = {
		async send(frame) {
			if (closed) throw new Error("closed");
			const copy = Buffer.from(frame);
			if (onB) onB(copy);
			else qB.push(copy);
		},
		onMessage(fn) {
			onA = fn;
			while (qA.length) fn(qA.shift()!);
		},
		close() {
			closed = true;
		},
	};
	const b: BulkChannel = {
		async send(frame) {
			if (closed) throw new Error("closed");
			const copy = Buffer.from(frame);
			if (onA) onA(copy);
			else qA.push(copy);
		},
		onMessage(fn) {
			onB = fn;
			while (qB.length) fn(qB.shift()!);
		},
		close() {
			closed = true;
		},
	};
	return [a, b];
}

test("native access: paired device authenticates over WebRTC 2-channel without exposing daemon token", async () => {
	const m = await meeting();
	const { host, phone, device } = await setupHost(m.url);

	const peer = joinNative(m.url, host.machineId);
	const { control, bulk } = await peer.native;
	const wireTranscript: Buffer[] = [];
	control.on("data", (chunk: Buffer) => wireTranscript.push(Buffer.from(chunk)));

	const client = await connectNativeAccess(control, bulk, { machineId: host.machineId, key: phone });
	assert.equal(client.info.mode, "safe");
	assert.equal(client.info.version, "0.22.2");
	assert.equal((client.info as Record<string, unknown>).token, undefined);
	assert.equal((client.info as Record<string, unknown>).base, undefined);

	// Token must never appear in any frame sent over the wire.
	const allWire = Buffer.concat(wireTranscript).toString("utf8");
	assert.equal(allWire.includes(DAEMON_TOKEN), false);

	await until(() => host.connected().some((c) => c.id === device.id), "host lists native device");
	assert.ok(host.server.connected().some((c) => c.id === device.id));

	// Inline API call + raw gzip pass-through
	const statusRes = await client.request({ method: "GET", url: "/status" });
	assert.equal(statusRes.status, 200);
	assert.equal(statusRes.viaBulk, false);
	assert.deepEqual(JSON.parse(statusRes.body.toString("utf8")), { ok: true, mode: "safe" });

	const gzRes = await client.request({ method: "GET", url: "/gzip-small", gzip: true });
	assert.equal(gzRes.status, 200);
	assert.equal(gzRes.encoding, "gzip");
	assert.equal(gzRes.viaBulk, false);
	assert.equal(JSON.parse(gunzipSync(gzRes.body).toString("utf8")).hello, "world");

	// Large API response spills automatically to `pine-bulk`
	const largeRes = await client.request({ method: "GET", url: "/large" });
	assert.equal(largeRes.status, 200);
	assert.equal(largeRes.viaBulk, true);
	assert.equal(Buffer.compare(largeRes.body, LARGE_PAYLOAD), 0);

	// Large POST body (> INLINE_LIMIT) streams client -> host on `pine-bulk` (`bodyStream`)
	const bigUpload = "u".repeat(512 * 1024);
	const echoRes = await client.request({ method: "POST", url: "/echo", body: { data: bigUpload } });
	assert.equal(echoRes.status, 200);
	assert.equal(JSON.parse(echoRes.body.toString("utf8")).bytes, Buffer.byteLength(JSON.stringify({ data: bigUpload })));

	// Media range seeking (206 over pine-bulk) + HEAD inline + SVG rejection (415) + non-media rejection (404)
	const headRes = await client.request({ method: "HEAD", url: "/media/tool/clip", kind: "media" });
	assert.equal(headRes.status, 200);
	assert.equal(headRes.headers["accept-ranges"], "bytes");
	assert.equal(headRes.headers["content-length"], String(VIDEO_BYTES.length));
	assert.equal(headRes.body.length, 0);

	const rangeRes = await client.request({ method: "GET", url: "/media/tool/clip", kind: "media", range: "bytes=1024-4095" });
	assert.equal(rangeRes.status, 206);
	assert.equal(rangeRes.viaBulk, true);
	assert.equal(rangeRes.headers["content-range"], `bytes 1024-4095/${VIDEO_BYTES.length}`);
	assert.equal(Buffer.compare(rangeRes.body, VIDEO_BYTES.subarray(1024, 4096)), 0);

	const svgRes = await client.request({ method: "GET", url: "/media/tool/evil-svg", kind: "media" });
	assert.equal(svgRes.status, 415);

	const badMedia = await client.request({ method: "GET", url: "/status", kind: "media" });
	assert.equal(badMedia.status, 404);

	// Download allowlist enforced
	const dlOk = await client.request({ method: "POST", url: "/home/download", body: { path: "x" }, kind: "download" });
	assert.equal(dlOk.status, 200);
	assert.equal(dlOk.viaBulk, true);
	assert.equal(dlOk.headers["content-disposition"], 'attachment; filename="bundle.zip"');
	assert.equal(dlOk.body.toString("utf8"), "PK\x03\x04test-zip");

	const dlBad = await client.request({ method: "POST", url: "/status", body: {}, kind: "download" });
	assert.equal(dlBad.status, 400);

	client.close();
	peer.close();
	await until(() => host.connected().length === 0, "native session cleaned up");
});

test("native access: zero HOL blocking — ping and small RPC answer immediately during bulk transfer", async () => {
	const m = await meeting();
	const { host, phone } = await setupHost(m.url);

	const peer = joinNative(m.url, host.machineId);
	const { control, bulk } = await peer.native;
	const client = await connectNativeAccess(control, bulk, { machineId: host.machineId, key: phone });

	// Start a slow 1 MiB bulk transfer (~480 ms) and fire pings + small RPCs concurrently
	const bulkPromise = client.request({ method: "GET", url: "/slow-large" });
	const pingMs = await client.ping(2_000);
	const fastStatus = await client.request({ method: "GET", url: "/status" });
	assert.equal(fastStatus.status, 200);
	assert.ok(pingMs < 500, `expected fast ping during bulk stream, got ${pingMs}ms`);

	const bulkRes = await bulkPromise;
	assert.equal(bulkRes.viaBulk, true);
	assert.equal(Buffer.compare(bulkRes.body, LARGE_PAYLOAD), 0);

	// Cancellation aborts an in-flight bulk stream cleanly
	const ac = new AbortController();
	const cancelled = client.request({ method: "GET", url: "/slow-large", signal: ac.signal });
	setTimeout(() => ac.abort(), 30);
	await assert.rejects(cancelled, /aborted/);

	client.close();
	peer.close();
});

test("native access: event push delivers Last-Event-ID cursor, batched events, and gap signal", async () => {
	const m = await meeting();
	const { host, phone } = await setupHost(m.url);

	const peer = joinNative(m.url, host.machineId);
	const { control, bulk } = await peer.native;
	const client = await connectNativeAccess(control, bulk, { machineId: host.machineId, key: phone });

	let opened = false;
	let gapped = false;
	const received: Array<{ events: unknown[]; lastId?: number }> = [];
	const unsub = client.subscribe(42, {
		open: () => (opened = true),
		events: (events, lastId) => received.push({ events, lastId }),
		gap: () => (gapped = true),
		end: () => {},
	});

	await until(() => opened && sseEmit !== undefined, "event stream opened");
	assert.equal(lastSeenEventId, "42");

	sseEmit!("id: 43\ndata: {\"topic\":\"task.done\",\"n\":1}\n\n");
	sseEmit!("id: 44\ndata: {\"topic\":\"task.done\",\"n\":2}\n\n");
	await until(() => received.some((b) => b.lastId === 44), "batched events delivered");
	assert.equal(received.flatMap((b) => b.events).length, 2);

	sseEmit!(": gap\n\n");
	await until(() => gapped, "gap delivered");

	unsub();
	client.close();
	peer.close();
});

test("native access security: unpaired device, bad signature, and MITM machineId swap are refused", async () => {
	const m = await meeting();
	const { host, phone } = await setupHost(m.url);
	const stranger = keyPair();

	// 1. Unpaired key is rejected before touching daemon backend
	const hitsBefore = backendHits;
	const p1 = joinNative(m.url, host.machineId);
	const ch1 = await p1.native;
	await assert.rejects(connectNativeAccess(ch1.control, ch1.bulk, { machineId: host.machineId, key: stranger }), /not paired|refused|closed/i);
	p1.close();
	assert.equal(backendHits, hitsBefore);

	// 2. Tampered client signature is rejected
	const badSigKey: NativeClientKey = {
		publicBlob: phone.publicBlob,
		sign(data) {
			const sig = Buffer.from(phone.sign(data));
			sig[0] ^= 0xff;
			return sig;
		},
	};
	const p2 = joinNative(m.url, host.machineId);
	const ch2 = await p2.native;
	await assert.rejects(connectNativeAccess(ch2.control, ch2.bulk, { machineId: host.machineId, key: badSigKey }), /signature|refused|closed/i);
	p2.close();
	assert.equal(backendHits, hitsBefore);

	// 3. Wrong expected machineId (MITM / meeting swap) is caught client-side before offering client key
	const p3 = joinNative(m.url, host.machineId);
	const ch3 = await p3.native;
	await assert.rejects(connectNativeAccess(ch3.control, ch3.bulk, { machineId: "wrong-machine-id", key: phone }), /host key mismatch/i);
	p3.close();
	assert.equal(backendHits, hitsBefore);
});

test("native access security: tampered host signature in ready is rejected by client", async () => {
	const store = await AccessStore.open(memoryVault());
	const phone = keyPair();
	await store.add({ key: phone.publicBlob, name: "Phone" });

	const { Duplex } = await import("node:stream");
	const makeDuplexPair = () => {
		const aToB = new PassThrough();
		const bToA = new PassThrough();
		const mk = (r: PassThrough, w: PassThrough) => {
			const d = new Duplex({
				read() {},
				write(chunk, _enc, cb) {
					w.write(chunk, cb);
				},
				final(cb) {
					w.end(cb);
				},
			});
			r.on("data", (c) => d.push(c));
			r.once("end", () => d.push(null));
			return d;
		};
		return [mk(bToA, aToB), mk(aToB, bToA)] as const;
	};

	const [clientCtrl, serverCtrl] = makeDuplexPair();
	const [clientBulk, serverBulk] = memoryBulkPair();
	const fakeStore = {
		machineId: () => store.machineId(),
		publicKey: () => store.publicKey(),
		find: (b: Buffer) => store.find(b),
		sign: (data: Buffer) => {
			const bad = Buffer.from(store.sign(data));
			bad[0] ^= 0xff;
			return bad;
		},
	} as unknown as AccessStore;

	const server = createNativeAccessServer({
		store: fakeStore,
		backend: httpDaemonBackend(async () => serviceLine()),
	});
	server.accept(serverCtrl, serverBulk);

	await assert.rejects(connectNativeAccess(clientCtrl, clientBulk, { machineId: store.machineId(), key: phone }), /invalid host signature/i);
	server.close();
});

test("native access security: remove(id) cuts live native sessions immediately", async () => {
	const m = await meeting();
	const { host, phone, device } = await setupHost(m.url);

	const peer = joinNative(m.url, host.machineId);
	const { control, bulk } = await peer.native;
	const client = await connectNativeAccess(control, bulk, { machineId: host.machineId, key: phone });

	await until(() => host.connected().some((c) => c.id === device.id), "native connected");
	const removed = await host.remove(device.id);
	assert.equal(removed, true);
	await client.closed;
	await until(() => host.connected().length === 0, "native cut immediately");
	peer.close();
});
