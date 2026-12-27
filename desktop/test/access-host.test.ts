// The access host (src/access/host.ts) under plain Node, through the doors its users come
// through: the Worker's meeting module served on a loopback port, a Node peer that plays the
// browser and runs `pine-access-v2` over WebRTC data channels, and a stand-in HTTP daemon on a
// loopback port of the test's own. No network, no window.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { type AccessPrefs, createAccessControl } from "../../src/access/control.ts";
import { ACCESS_FILE, type AccessHost, fileVault, type HostStatus, startAccessHost } from "../../src/access/host.ts";
import { createPairing, type Pairing, type PairingRequest } from "../../src/access/pairing.ts";
import { offerNative, type Peer, type Signal } from "../../src/access/peer.ts";
import { AccessStore } from "../../src/access/store.ts";
import {
	connectNativeAccess,
	join,
	type Meeting,
	newNativeClientKey,
	pairNativeAccess,
	serveMeeting,
	until,
} from "./support/meeting.ts";
import { startTurn, TURN_PASSWORD, TURN_USER } from "./support/turn.ts";

let daemon: http.Server;
let daemonPort: number;
const folders: string[] = [];
const hosts: AccessHost[] = [];
const meetings: Meeting[] = [];

before(async () => {
	daemon = http.createServer((req, res) => {
		if (req.headers.authorization !== "Bearer the-token") {
			res.writeHead(401, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: "unauthorized" }));
			return;
		}
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify({ ok: true, path: req.url }));
	});
	await new Promise<void>((r) => daemon.listen(0, "127.0.0.1", r));
	daemonPort = (daemon.address() as AddressInfo).port;
});

after(async () => {
	await Promise.all(hosts.map((h) => h.stop()));
	await Promise.all(meetings.map((m) => m.close()));
	daemon.close();
	for (const f of folders) rmSync(f, { recursive: true, force: true });
});

const serviceLine = () => JSON.stringify({ base: `http://127.0.0.1:${daemonPort}`, token: "the-token", mode: "safe", started: true, home: "/nowhere", version: "0.0.0" });

const folder = () => {
	const f = mkdtempSync(path.join(tmpdir(), "pine-access-host-"));
	folders.push(f);
	return f;
};

async function meeting(options: Parameters<typeof serveMeeting>[0] = {}) {
	const m = await serveMeeting(options);
	meetings.push(m);
	return m;
}

/** A host with a paired phone, and what it said its status was. */
async function setup(service: string, more: Partial<Parameters<typeof startAccessHost>[0]> = {}) {
	const statuses: HostStatus[] = [];
	const host = await startAccessHost({
		service,
		folder: folder(),
		daemon: async () => serviceLine(),
		onStatus: (s) => statuses.push(s),
		retry: { firstMs: 50, maxMs: 400 },
		...more,
	});
	hosts.push(host);
	const phone = newNativeClientKey();
	await host.store.add({ key: phone.publicBlob, name: "phone" });
	return { host, phone, statuses };
}

test("access host: a browser that joins by machine id connects over pine-access-v2 and reaches the daemon", async () => {
	const m = await meeting();
	const { host, phone, statuses } = await setup(m.url);
	await until(() => host.status() === "waiting", "the host waits");
	assert.ok(statuses.includes("waiting"));

	const browser = join(m.url, host.machineId);
	const ch = await browser.native;
	const client = await connectNativeAccess(ch.control, ch.bulk, { machineId: host.machineId, key: phone });
	assert.equal(client.info.mode, "safe");
	assert.equal((client.info as Record<string, unknown>).token, undefined, "daemon token never crosses wire");
	const res = await client.request({ method: "GET", url: "/status" });
	assert.equal(res.status, 200);
	assert.deepEqual(JSON.parse(res.body.toString("utf8")), { ok: true, path: "/status" });
	client.close();
	browser.close();
});

test("access host: with pairing as its handler, a browser pairs natively over pine-control and then connects as a paired device", async () => {
	const m = await meeting();
	let pairing: Pairing | undefined;
	const asked: PairingRequest[] = [];
	const { host } = await setup(m.url, {
		pairing: ({ store, service, cut }) =>
			(pairing = createPairing({ store, service, cut, ask: async (request) => (asked.push(request), true), computerName: () => "Studio Mac" })).handler,
	});
	await until(() => host.status() === "waiting", "the host waits");
	const { link } = pairing!.open();
	assert.ok(link.startsWith(`${m.url}/#pair=${host.machineId}.`), link);
	const code = link.slice(link.lastIndexOf(".") + 1);

	const browserKey = newNativeClientKey();
	const first = join(m.url, host.machineId);
	const ch1 = await first.native;
	let shownCode = "";
	const answer = await pairNativeAccess(ch1.control, {
		machineId: host.machineId,
		mode: "code",
		secret: code,
		name: "Chrome on Android",
		key: browserKey,
		onCode: ({ code: c }) => {
			shownCode = c;
		},
	});
	assert.match(shownCode, /^\d{4}$/);
	assert.deepEqual(asked.map(({ id: _id, ...rest }) => rest), [{ name: "Chrome on Android", code: shownCode, kind: "code" }]);
	assert.match(asked[0].id, /^[A-Za-z0-9_-]{12}$/, "each question has an id the answer names");
	assert.deepEqual(answer, { ok: true, name: "Studio Mac" });
	ch1.bulk.close();
	first.close();

	const second = join(m.url, host.machineId);
	const ch2 = await second.native;
	const client = await connectNativeAccess(ch2.control, ch2.bulk, { machineId: host.machineId, key: browserKey });
	const res = await client.request({ method: "GET", url: "/status" });
	assert.equal(res.status, 200);
	client.close();
	second.close();
});

test("access host: a meeting service that puts the browser through to another computer is caught by the pinned host key, before the browser's key is sent", async () => {
	let other = "";
	const m = await meeting({ swap: () => other });
	const asked: string[] = [];
	const { host: mine } = await setup(m.url);
	const { host: theirs } = await setup(m.url, {
		pairing: () => ({
			handle(req) {
				asked.push(req.name);
				return false;
			},
		}),
	});
	other = theirs.machineId;
	await until(() => mine.status() === "waiting" && theirs.status() === "waiting", "both hosts wait");

	const browser = join(m.url, mine.machineId);
	const ch = await browser.native;
	await assert.rejects(connectNativeAccess(ch.control, ch.bulk, { machineId: mine.machineId, key: newNativeClientKey() }), /host key mismatch/i);
	assert.deepEqual(asked, [], "the other computer was asked about nobody");
	browser.close();
});

test("access host: a service without the meeting routes leaves the host unreachable, trying again with a growing wait", async () => {
	const m = await meeting({ absent: true });
	const { host } = await setup(m.url, { retry: { firstMs: 40, maxMs: 1000 } });
	await until(() => m.configs().length >= 4, "four tries", 5000);
	assert.equal(host.status(), "unreachable");
	assert.equal(m.hosts(), 0, "no host socket was opened without the configuration");
	const at = m.configs();
	const gaps = at.slice(1).map((t, i) => t - at[i]);
	assert.ok(gaps[2] > gaps[0], `the waits grow: ${gaps.join(", ")} ms`);
});

test("access host: dropped by the service, it says unreachable, comes back by itself, and waits again", async () => {
	const m = await meeting();
	const { host, statuses } = await setup(m.url);
	await until(() => host.status() === "waiting", "the host waits");
	m.drop();
	await until(() => host.status() === "unreachable", "the host says it cannot be found");
	await until(() => host.status() === "waiting" && m.hosts() >= 2, "the host waits again");
	assert.deepEqual(statuses.slice(-3), ["waiting", "unreachable", "waiting"]);
});

test("access host: a service that is not there at the start is waited for", async () => {
	const probe = await serveMeeting();
	const port = Number(new URL(probe.url).port);
	await probe.close();
	const { host } = await setup(`http://127.0.0.1:${port}`);
	await until(() => host.status() === "unreachable", "the host says it cannot reach the service");
	await meeting({ port });
	await until(() => host.status() === "waiting", "the host waits once the service is there", 5000);
});

test("access host: at most eight browsers at a time; the ninth is turned away by the computer", async () => {
	const m = await meeting();
	const { host } = await setup(m.url);
	await until(() => host.status() === "waiting", "the host waits");
	const browsers = Array.from({ length: 8 }, () => join(m.url, host.machineId));
	await Promise.all(browsers.map((b) => b.native));
	await Promise.all(browsers.map((b) => b.closed));
	const ninth = join(m.url, host.machineId);
	assert.equal(await ninth.closed, 1000, "the computer ended the ninth's meeting");
	await assert.rejects(ninth.native);
	for (const b of browsers) b.close();
	// Once they left, there is room again.
	await until(() => host.peers() === 0, "the eight are gone");
	const tenth = join(m.url, host.machineId);
	await tenth.native;
	tenth.close();
});

/**
 * A browser that ends its meeting as soon as the two peers have each other's offer, answer and a
 * candidate: the meeting's close reaches the computer before the data channel does, as it can on a
 * slow network. `andLeave`: the browser's own peer goes with the meeting, so no channel ever comes.
 */
function joinAndLeave(service: string, id: string, andLeave = false) {
	const ws = new WebSocket(`${service.replace(/^http/, "ws")}/meet/join?id=${id}`);
	let peer: Peer | undefined;
	let answered = false;
	let heard = false;
	let said = false;
	const leave = () => {
		if (!answered || !heard || !said || ws.readyState !== WebSocket.OPEN) return;
		ws.close();
		if (andLeave) peer?.close();
	};
	const send = (d: Signal) => {
		ws.send(JSON.stringify({ t: "signal", d }));
		if ("ice" in d) said = true;
		leave();
	};
	ws.addEventListener("message", (e) => {
		const message = JSON.parse(String(e.data));
		if (message.t === "ready") peer = offerNative({ ice: [], send });
		else if (message.t === "signal") {
			peer?.signal(message.d);
			if ("sdp" in message.d) answered = true;
			if ("ice" in message.d) heard = true;
			leave();
		}
	});
	const closed = new Promise<void>((resolve) => ws.addEventListener("close", () => resolve()));
	return { closed, peer: () => peer! };
}

test("access host: a browser whose meeting ends before its data channels reach the computer is still connected", async () => {
	const m = await meeting();
	const { host, phone } = await setup(m.url);
	await until(() => host.status() === "waiting", "the host waits");
	const browser = joinAndLeave(m.url, host.machineId);
	await browser.closed;
	const ch = await browser.peer().native;
	const client = await connectNativeAccess(ch.control, ch.bulk, { machineId: host.machineId, key: phone });
	const res = await client.request({ method: "GET", url: "/status" });
	assert.equal(res.status, 200);
	client.close();
	browser.peer().close();
});

test("access host: a browser that leaves after signalling and never opens its channel is let go of when its time is up", async () => {
	const m = await meeting();
	const { host } = await setup(m.url, { peerTimeoutMs: 300 });
	await until(() => host.status() === "waiting", "the host waits");
	const browser = joinAndLeave(m.url, host.machineId, true);
	await browser.closed;
	await until(() => host.peers() === 0, "the computer let go of the peer", 3000);
});

test("access host: a browser that joins and leaves without an offer is let go of at once, not when its time is up", async () => {
	const m = await meeting();
	const { host } = await setup(m.url, { peerTimeoutMs: 20_000 });
	await until(() => host.status() === "waiting", "the host waits");
	const ws = new WebSocket(`${m.url.replace(/^http/, "ws")}/meet/join?id=${host.machineId}`);
	await until(() => host.peers() === 1, "the computer made a peer for the browser");
	ws.close();
	await until(() => host.peers() === 0, "the computer let go of the peer", 1000);
});

test("access host: with a relay saved without a user name or password, a browser still connects", async () => {
	const m = await meeting();
	const { host, phone } = await setup(m.url, { relay: { hostname: "127.0.0.1", port: 9, username: "" } });
	await until(() => host.status() === "waiting", "the host waits");
	const browser = join(m.url, host.machineId);
	const ch = await browser.native;
	const client = await connectNativeAccess(ch.control, ch.bulk, { machineId: host.machineId, key: phone });
	assert.equal((await client.request({ method: "GET", url: "/status" })).status, 200);
	client.close();
	browser.close();
});

test("access host: each connected device is listed with the kind of path its connection took", async () => {
	const m = await meeting();
	const events: Array<{ kind: string; tag?: any }> = [];
	const { host, phone } = await setup(m.url, { report: (e) => events.push(e) });
	await until(() => host.status() === "waiting", "the host waits");
	const browser = join(m.url, host.machineId);
	const ch = await browser.native;
	const client = await connectNativeAccess(ch.control, ch.bulk, { machineId: host.machineId, key: phone });
	const id = host.store.devices()[0].id;
	const [device] = host.connected();
	assert.equal(device.id, id);
	assert.ok(["lan", "ipv4", "ipv6"].includes(device.path!), `path ${device.path}`);
	assert.equal(events[0].kind, "connected");
	assert.equal(events[0].tag.path, device.path);
	await until(() => host.store.devices()[0].seen !== undefined, "the device was seen");
	client.close();
	browser.close();
});

test("access host: with the owner's relay, the computer offers an address on it, with the password from its own store; the browser is given no relay", async () => {
	const turn = await startTurn();
	try {
		const m = await meeting();
		const dir = folder();
		const vault = fileVault(path.join(dir, ACCESS_FILE.plain));
		await (await AccessStore.open(vault)).setRelayPassword(TURN_PASSWORD);
		const { host, phone } = await setup(m.url, { folder: dir, relay: { hostname: "127.0.0.1", port: turn.port, username: TURN_USER } });
		await until(() => host.status() === "waiting", "the host waits");
		const browser = join(m.url, host.machineId);
		const ch = await browser.native;
		const client = await connectNativeAccess(ch.control, ch.bulk, { machineId: host.machineId, key: phone });
		await until(() => turn.allocations() > 0, "the computer reserved an address on the relay");
		assert.ok(!JSON.stringify(browser.received).includes(TURN_PASSWORD), "the password crossed nowhere");
		client.close();
		browser.close();
	} finally {
		await turn.close();
	}
});

test("access host: removing a device cuts its connection at once", async () => {
	const m = await meeting();
	const { host, phone } = await setup(m.url);
	await until(() => host.status() === "waiting", "the host waits");
	const browser = join(m.url, host.machineId);
	const ch = await browser.native;
	const client = await connectNativeAccess(ch.control, ch.bulk, { machineId: host.machineId, key: phone });
	assert.equal(await host.remove(host.store.devices()[0].id), true);
	await client.closed;
	assert.deepEqual(host.connected(), []);
	browser.close();
});

test("access host: stopping it closes the meeting socket and every connection", async () => {
	const m = await meeting();
	const { host, phone } = await setup(m.url);
	await until(() => host.status() === "waiting", "the host waits");
	const browser = join(m.url, host.machineId);
	const ch = await browser.native;
	const client = await connectNativeAccess(ch.control, ch.bulk, { machineId: host.machineId, key: phone });
	await host.stop();
	await client.closed;
	await browser.peer.closed;
	// No computer waits there any more.
	assert.equal(await join(m.url, host.machineId).closed, 4404);
});

test("access host: a second copy of the same key takes the first one's place, which stops trying", async () => {
	const m = await meeting();
	const where = folder();
	const { host: first } = await setup(m.url, { folder: where });
	await until(() => first.status() === "waiting", "the first waits");
	const { host: second } = await setup(m.url, { folder: where });
	assert.equal(second.machineId, first.machineId, "the key was read from the folder, not made again");
	await until(() => second.status() === "waiting" && first.status() === "replaced", "the second took the place");
	const before = m.hosts();
	await new Promise((r) => setTimeout(r, 300));
	assert.equal(m.hosts(), before, "the first did not come back");
});

test("access host + control: a real browser paired through Test services stays connected and reconnects over WebRTC beside the primary service", async () => {
	const primary = await meeting();
	const preview = await meeting();
	let prefs: AccessPrefs = { enabled: true, openAtLogin: false, service: primary.url, testServices: true };
	const cipher = { seal: (t: string) => Buffer.from(t, "utf8"), open: (b: Buffer) => b.toString("utf8") };
	let latest: Awaited<ReturnType<ReturnType<typeof createAccessControl>["state"]>> | undefined;
	const control = createAccessControl({
		folder: folder(),
		cipher: () => cipher,
		prefs: { read: () => prefs, write: (p) => void (prefs = p) },
		daemon: async () => serviceLine(),
		loginItem: () => {},
		paired: () => {},
		changed: (s) => void (latest = s),
		computerName: () => "Studio Mac",
		testReturnMs: 50,
	});
	try {
		await control.start();
		await until(() => latest?.status === "waiting", "primary host waits");
		assert.equal(primary.hosts(), 1);

		// Pair a real browser natively over WebRTC on the preview meeting service.
		const opened = await control.testPairing(preview.url);
		assert.ok(opened?.link.startsWith(`${preview.url}/#pair=`));
		await until(() => preview.hosts() === 1, "secondary test host waits at preview");
		assert.equal(primary.hosts(), 1, "primary host stayed waiting at its own service");

		const [machineId, code] = opened!.link.slice(opened!.link.indexOf("#pair=") + "#pair=".length).split(".");
		const browserKey = newNativeClientKey();
		const pairPeer = join(preview.url, machineId);
		const pairCh = await pairPeer.native;
		const pairPromise = pairNativeAccess(pairCh.control, {
			machineId,
			mode: "code",
			secret: code,
			name: "Chrome on Mac",
			key: browserKey,
		});
		await until(() => latest?.request !== undefined, "owner asked for test pairing");
		const { request, testService } = await control.state();
		assert.equal(testService, preview.url);
		await control.answer(true, request!.id, request!.code);
		const pairRes = await pairPromise;
		assert.deepEqual(pairRes, { ok: true, name: "Studio Mac" });
		pairCh.bulk.close();
		pairPeer.close();
		await pairPeer.peer.closed;

		// Browser immediately connects as a paired device on the preview service and reaches the daemon.
		const live1 = join(preview.url, machineId);
		const ch1 = await live1.native;
		const client1 = await connectNativeAccess(ch1.control, ch1.bulk, { machineId, key: browserKey });
		assert.equal((await client1.request({ method: "GET", url: "/status" })).status, 200);
		let closed1 = false;
		void client1.closed.then(() => void (closed1 = true));

		// Wait well past testReturnMs: the connection must stay open.
		await new Promise((r) => setTimeout(r, 250));
		assert.equal(closed1, false, "preview native session stayed open past testReturnMs");
		assert.equal(preview.hosts(), 1, "secondary test host stayed waiting at preview");
		assert.equal(primary.hosts(), 1, "primary host stayed waiting at primary");
		assert.ok((await control.state()).devices[0]?.connected, "preview browser shows as connected");

		// Simulate a browser page reload: close first connection and reconnect on the preview service.
		client1.close();
		live1.close();
		await live1.peer.closed;
		const live2 = join(preview.url, machineId);
		const ch2 = await live2.native;
		const client2 = await connectNativeAccess(ch2.control, ch2.bulk, { machineId, key: browserKey });
		assert.equal((await client2.request({ method: "GET", url: "/status" })).status, 200);

		// Meanwhile the primary service still serves paired devices independently.
		const onPrimary = join(primary.url, machineId);
		const chPrimary = await onPrimary.native;
		const primaryClient = await connectNativeAccess(chPrimary.control, chPrimary.bulk, { machineId, key: browserKey });
		assert.equal((await primaryClient.request({ method: "GET", url: "/status" })).status, 200);

		// Turning Test services off cuts the preview session and leaves the preview meeting, while primary stays up.
		await control.set({ testServices: false });
		await client2.closed;
		live2.close();
		await live2.peer.closed;
		assert.equal(await join(preview.url, machineId).closed, 4404, "secondary host left the preview service");
		assert.equal(primary.hosts(), 1, "primary host still waiting");
		primaryClient.close();
		onPrimary.close();
		await onPrimary.peer.closed;
	} finally {
		await control.stop();
	}
});
