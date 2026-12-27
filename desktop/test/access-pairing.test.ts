// Native pairing (src/access/pairing.ts + src/access/native.ts) over in-memory streams with the
// real native access server, the store with a memory vault, and the owner's decision answered by
// the test. No network, no window, no ssh2.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import {
	createNativeAccessServer,
	type NativeAccessServer,
	type NativeBackend,
} from "../../src/access/native.ts";
import { encodeControlFrame, type NativePairMode } from "../../src/access/native-codec.ts";
import {
	type Ask,
	createPairing,
	NEARBY_GAP_MS,
	NEARBY_PAUSE_MS,
	NEARBY_SUSPEND_MS,
	NEARBY_WINDOW_MS,
	type Pairing,
	type PairingOptions,
} from "../../src/access/pairing.ts";
import { AccessStore, memoryVault } from "../../src/access/store.ts";
import {
	connectNativeAccess,
	newNativeClientKey,
	pairNativeAccess,
	type NativeAccessClient,
	type NativeClientKey,
	type NativePairClientResult,
} from "./support/native-client.ts";
import { bulkPair, duplexPair } from "./support/stand-in.ts";

const SERVICE = "https://pine.example.workers.dev";

const fakeBackend: NativeBackend = {
	info: async () => ({ mode: "safe", version: "0.0.0" }),
	request: async () => ({ status: 200, type: "application/json", body: Buffer.from(JSON.stringify({ ok: true })) }),
	subscribe: (_after, h) => {
		h.open();
		return () => {};
	},
};

interface PairSession {
	codeInfo: Promise<{ code: string; computer?: string; service?: string }>;
	result: Promise<NativePairClientResult>;
	close(): Promise<void>;
}

interface Setup {
	store: AccessStore;
	server: NativeAccessServer;
	pairing: Pairing;
	browser: NativeClientKey;
	asked: Array<{ name: string; code: string; kind?: string; signal: AbortSignal }>;
	answer(yes: boolean): void;
	pair(mode: NativePairMode, secret: string, name?: string, key?: NativeClientKey): PairSession;
	connect(key?: NativeClientKey): Promise<NativeAccessClient>;
}

const live: Setup[] = [];
after(() => {
	for (const s of live) {
		s.pairing.cancel();
		s.server.close();
	}
});

async function setup(options: Partial<PairingOptions> = {}): Promise<Setup> {
	const store = await AccessStore.open(memoryVault());
	const asked: Setup["asked"] = [];
	const answers: Array<{ resolve: (yes: boolean) => void; signal: AbortSignal }> = [];
	const ask: Ask = (request, signal) =>
		new Promise((resolve) => {
			asked.push({ ...request, signal });
			answers.push({ resolve, signal });
		});
	let server!: NativeAccessServer;
	const pairing = createPairing({
		store,
		service: SERVICE,
		ask,
		computerName: () => "Studio Mac",
		cut: (id) => server.cut(id),
		...options,
	});
	server = createNativeAccessServer({ store, backend: fakeBackend, pairing: pairing.handler });
	const s: Setup = {
		store,
		server,
		pairing,
		browser: newNativeClientKey(),
		asked,
		answer(yes) {
			const next = answers.shift();
			assert.ok(next, "the owner was asked");
			next.resolve(yes);
		},
		pair(mode, secret, name = "Safari on iPhone", key = s.browser) {
			const [clientCtrl, serverCtrl] = duplexPair();
			const [clientBulk, serverBulk] = bulkPair();
			const serverClosed = new Promise<void>((resolve) => {
				if (serverCtrl.destroyed || serverCtrl.closed) resolve();
				else serverCtrl.once("close", () => resolve());
			});
			server.accept(serverCtrl, serverBulk);
			let resolveCode!: (info: { code: string; computer?: string; service?: string }) => void;
			let rejectCode!: (err: Error) => void;
			const codeInfo = new Promise<{ code: string; computer?: string; service?: string }>((res, rej) => {
				resolveCode = res;
				rejectCode = rej;
			});
			codeInfo.catch(() => {});
			const ac = new AbortController();
			const result = pairNativeAccess(clientCtrl, {
				machineId: store.machineId(),
				mode,
				secret,
				name,
				key,
				signal: ac.signal,
				onCode: (info) => resolveCode(info),
			}).then((r) => {
				clientBulk.close();
				rejectCode(new Error(`ended before pair_code: ${JSON.stringify(r)}`));
				return r;
			});
			return {
				codeInfo,
				result,
				async close() {
					ac.abort();
					clientCtrl.destroy();
					clientBulk.close();
					await Promise.all([result, serverClosed]);
					await tick();
				},
			};
		},
		async connect(key = s.browser) {
			const [clientCtrl, serverCtrl] = duplexPair();
			const [clientBulk, serverBulk] = bulkPair();
			server.accept(serverCtrl, serverBulk);
			return connectNativeAccess(clientCtrl, clientBulk, { machineId: store.machineId(), key });
		},
	};
	live.push(s);
	return s;
}

const codeOf = (link: string, machineId: string) => {
	const match = link.match(/^(.+)\/#pair=([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{22})$/);
	assert.ok(match, `a pairing link: ${link}`);
	assert.equal(match[1], SERVICE);
	assert.equal(match[2], machineId);
	return match[3];
};

const tick = () => new Promise<void>((r) => setImmediate(r));
const until = async (what: () => boolean) => {
	const deadline = Date.now() + 2000;
	while (!what() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
	assert.ok(what());
};

test("pairing: the link's code lets a new key ask; the browser and the owner see the same four digits; Allow pairs it and it connects", async () => {
	const s = await setup();
	const opened = s.pairing.open();
	const code = codeOf(opened.link, s.store.machineId());
	assert.ok(opened.expires instanceof Date);

	const session = s.pair("code", code, "Chrome on Android");
	const shown = await session.codeInfo;
	assert.match(shown.code, /^\d{4}$/);
	await until(() => s.asked.length === 1);
	assert.equal(s.asked[0].name, "Chrome on Android");
	assert.equal(s.asked[0].code, shown.code);
	assert.equal(s.store.devices().length, 0, "nothing is stored before the owner's yes");

	s.answer(true);
	assert.deepEqual(await session.result, { ok: true, name: "Studio Mac" });
	const devices = s.store.devices();
	assert.equal(devices.length, 1);
	assert.equal(devices[0].name, "Chrome on Android");
	assert.equal(devices[0].key, s.browser.publicBlob.toString("base64"));
	assert.ok(Math.abs(Date.parse(devices[0].paired) - Date.now()) < 10_000);

	const paired = await s.connect();
	const res = await paired.request({ method: "GET", url: "/status" });
	assert.equal(res.status, 200);
	paired.close();
});

async function asking(s: Setup, name = "Safari on iPhone") {
	const code = codeOf(s.pairing.open().link, s.store.machineId());
	const session = s.pair("code", code, name);
	const shown = await session.codeInfo;
	await until(() => s.asked.length > 0);
	return { session, shown, question: s.asked[s.asked.length - 1] };
}

test("pairing: a code works for one connection only; a second one with it is refused", async () => {
	const s = await setup();
	const code = codeOf(s.pairing.open().link, s.store.machineId());
	const first = s.pair("code", code, "phone");
	const shown = await first.codeInfo;
	assert.match(shown.code, /^\d{4}$/);
	assert.equal(s.pairing.current(), undefined, "the link no longer works once used");

	const second = s.pair("code", code, "second", newNativeClientKey());
	assert.deepEqual(await second.result, { ok: false, reason: "expired" });
	await first.close();
});

test("pairing: a code stops working when its time is over", async () => {
	const s = await setup({ pairingMs: 50 });
	const opened = s.pairing.open();
	assert.ok(opened.expires.getTime() - Date.now() <= 50);
	await until(() => s.pairing.current() === undefined);
	const res = await s.pair("code", codeOf(opened.link, s.store.machineId())).result;
	assert.deepEqual(res, { ok: false, reason: "expired" });
});

test("pairing: one pairing is open at a time; opening another makes the first link worthless", async () => {
	const s = await setup();
	const first = codeOf(s.pairing.open().link, s.store.machineId());
	const second = codeOf(s.pairing.open().link, s.store.machineId());
	assert.notEqual(first, second);
	assert.deepEqual(await s.pair("code", first).result, { ok: false, reason: "expired" });
	const ok = s.pair("code", second);
	await ok.codeInfo;
	await ok.close();
});

test("pairing: a pairing code with no pairing open is refused", async () => {
	const s = await setup();
	assert.deepEqual(await s.pair("code", "A".repeat(22)).result, { ok: false, reason: "expired" });
	const code = codeOf(s.pairing.open().link, s.store.machineId());
	s.pairing.cancel();
	assert.equal(s.pairing.current(), undefined);
	assert.deepEqual(await s.pair("code", code).result, { ok: false, reason: "expired" });
});

test("pairing: a wrong code closes the connection without consuming the open pairing", async () => {
	const s = await setup();
	const code = codeOf(s.pairing.open().link, s.store.machineId());
	assert.deepEqual(await s.pair("code", "B".repeat(22)).result, { ok: false, reason: "expired" });
	assert.ok(s.pairing.current(), "the pairing is still open for the next connection");
	const ok = s.pair("code", code);
	await ok.codeInfo;
	await ok.close();
});

test("pairing: five wrong codes close the pairing; four do not", async () => {
	const s = await setup();
	let code = codeOf(s.pairing.open().link, s.store.machineId());
	for (let i = 0; i < 4; i++) assert.deepEqual(await s.pair("code", "C".repeat(22)).result, { ok: false, reason: "expired" });
	const ok = s.pair("code", code);
	await ok.codeInfo;
	await ok.close();

	code = codeOf(s.pairing.open().link, s.store.machineId());
	for (let i = 0; i < 5; i++) assert.deepEqual(await s.pair("code", "D".repeat(22)).result, { ok: false, reason: "expired" });
	assert.equal(s.pairing.current(), undefined);
	assert.deepEqual(await s.pair("code", code).result, { ok: false, reason: "expired" });
});

test("pairing: a pairing connection is never authenticated for API requests or event streams", async () => {
	const s = await setup();
	const [clientCtrl, serverCtrl] = duplexPair();
	const [clientBulk, serverBulk] = bulkPair();
	s.server.accept(serverCtrl, serverBulk);
	const closed = new Promise<void>((r) => clientCtrl.once("close", r));
	// Sending `req` before auth/pair must close immediately without hitting the backend.
	clientCtrl.write(encodeControlFrame({ t: "req", id: 1, method: "GET", url: "/status" }));
	await closed;
	clientBulk.close();
});

test("pairing: the device's name reaches the owner as plain text of at most 60 characters", async () => {
	const s = await setup();
	const { session, question } = await asking(s, `\u001b[31mRed\u001b[0m\u0007 Phone\u202e${"x".repeat(100)}`);
	assert.equal(question.name, `Red Phone${"x".repeat(51)}`);
	s.answer(true);
	await session.result;
	assert.equal(s.store.devices()[0].name, question.name);
});

test("pairing: Refuse stores nothing and tells the browser why", async () => {
	const s = await setup();
	const { session } = await asking(s);
	s.answer(false);
	assert.deepEqual(await session.result, { ok: false, reason: "refused" });
	assert.deepEqual(s.store.devices(), []);
	await assert.rejects(s.connect());
});

test("pairing: an owner who does not answer in time stores nothing; the browser and the question are told it expired", async () => {
	const s = await setup({ answerMs: 60 });
	const { session, question } = await asking(s);
	assert.deepEqual(await session.result, { ok: false, reason: "expired" });
	assert.equal(question.signal.aborted, true);
	assert.equal(question.signal.reason, "expired");
	s.answer(true);
	await tick();
	assert.deepEqual(s.store.devices(), [], "a yes after the time is over pairs nothing");
});

test("pairing: a device that leaves before the answer withdraws the question and stores nothing", async () => {
	const s = await setup();
	const { session, question } = await asking(s);
	await session.close();
	await until(() => question.signal.aborted);
	assert.equal(question.signal.reason, "closed");
	s.answer(true);
	await tick();
	assert.deepEqual(s.store.devices(), []);
});

test("pairing: cancelling it withdraws the question and closes its session", async () => {
	const s = await setup();
	const { session, question } = await asking(s);
	s.pairing.cancel();
	const res = await session.result;
	assert.equal(res.ok, false);
	assert.equal(question.signal.reason, "cancelled");
	s.answer(true);
	await tick();
	assert.deepEqual(s.store.devices(), []);
});

test("pairing: the caller hears of a device that was paired, and the used pairing is over", async () => {
	const added: string[] = [];
	const s = await setup({ paired: (device) => added.push(device.name) });
	const { session } = await asking(s, "Firefox on Linux");
	s.answer(true);
	assert.equal((await session.result).ok, true);
	assert.deepEqual(added, ["Firefox on Linux"]);
	assert.equal(s.pairing.current(), undefined);
});

// ---- codeless requests from the network (ADR 0005) ----------------------------------------------

function clockAt(start = 1_000_000) {
	let now = start;
	return { now: () => now, move: (ms: number) => void (now += ms) };
}

async function nearbySetup(options: Partial<PairingOptions> = {}) {
	const clock = clockAt();
	const s = await setup({ nearby: () => true, now: clock.now, ...options });
	return { s, clock };
}

function nearbyStart(n: { s: Setup; clock: ReturnType<typeof clockAt> }, nonce = n.s.pairing.nearbyNonce(), name = "Pine on Pixel 9") {
	n.clock.move(NEARBY_GAP_MS);
	return n.s.pair("nearby", nonce, name, newNativeClientKey());
}

async function nearbyAsking(n: { s: Setup; clock: ReturnType<typeof clockAt> }, name = "Pine on Pixel 9", nonce = n.s.pairing.nearbyNonce()) {
	const before = n.s.asked.length;
	const session = nearbyStart(n, nonce, name);
	const shown = await session.codeInfo;
	await until(() => n.s.asked.length > before);
	return { session, shown, question: n.s.asked[n.s.asked.length - 1] };
}

async function refusedNearby(n: { s: Setup; clock: ReturnType<typeof clockAt> }) {
	const r = await nearbyAsking(n);
	n.s.answer(false);
	assert.deepEqual(await r.session.result, { ok: false, reason: "refused" });
}

async function hungUp(n: { s: Setup; clock: ReturnType<typeof clockAt> }) {
	const r = await nearbyAsking(n);
	await r.session.close();
	await until(() => r.question.signal.aborted);
}

test("nearby: with the announcement's nonce, a device asks while visible; the owner sees its name and the digits; Allow pairs it", async () => {
	const n = await nearbySetup();
	const r = await nearbyAsking(n, "Pine on iPhone");
	assert.match(r.shown.code, /^\d{4}$/);
	assert.equal(r.shown.computer, "Studio Mac");
	assert.equal(r.shown.service, SERVICE);
	assert.equal(r.question.name, "Pine on iPhone");
	assert.equal(r.question.code, r.shown.code);
	assert.equal(r.question.kind, "nearby");
	n.s.answer(true);
	assert.deepEqual(await r.session.result, { ok: true, name: "Studio Mac" });
	assert.equal(n.s.store.devices().length, 1);
});

test("nearby: only the nonce of the announcement lets a device ask; previous nonce after one rotation still works, two rotations old is refused", async () => {
	const n = await nearbySetup();
	const old = n.s.pairing.nearbyNonce();
	assert.deepEqual(await nearbyStart(n, "").result, { ok: false, reason: "not_let_in" });
	assert.deepEqual(await nearbyStart(n, "A".repeat(22)).result, { ok: false, reason: "not_let_in" });
	assert.equal(n.s.asked.length, 0);

	n.s.pairing.rotateNearbyNonce();
	const r1 = await nearbyAsking(n, "Device 1", old);
	n.s.answer(true);
	assert.equal((await r1.session.result).ok, true);

	n.s.pairing.rotateNearbyNonce();
	assert.deepEqual(await nearbyStart(n, old).result, { ok: false, reason: "not_let_in" });
	const r2 = await nearbyAsking(n, "Device 2");
	n.s.answer(true);
	assert.equal((await r2.session.result).ok, true);
});

test("nearby: refused while this computer is not visible, without asking the owner", async () => {
	let visible = false;
	const n = await nearbySetup({ nearby: () => visible });
	assert.deepEqual(await nearbyStart(n).result, { ok: false, reason: "not_let_in" });
	assert.equal(n.s.asked.length, 0);
	visible = true;
	const r = await nearbyAsking(n);
	n.s.answer(true);
	assert.equal((await r.session.result).ok, true);
});

test("nearby: one request at a time; another while one is pending is refused without being shown", async () => {
	const n = await nearbySetup();
	const first = await nearbyAsking(n);
	assert.deepEqual(await nearbyStart(n).result, { ok: false, reason: "not_let_in" });
	assert.equal(n.s.asked.length, 1, "the second was never shown");
	n.s.answer(true);
	assert.equal((await first.session.result).ok, true);
	const second = await nearbyAsking(n);
	n.s.answer(true);
	assert.equal((await second.session.result).ok, true);
});

test("nearby: no request while the owner is asked about a pairing's code, nor the reverse", async () => {
	const n = await nearbySetup();
	const coded = await asking(n.s);
	assert.deepEqual(await nearbyStart(n).result, { ok: false, reason: "not_let_in" });
	assert.equal(n.s.asked.length, 1);
	await coded.session.close();

	const near = await nearbyAsking(n);
	const code = codeOf(n.s.pairing.open().link, n.s.store.machineId());
	assert.deepEqual(await n.s.pair("code", code, "Safari on iPhone").result, { ok: false, reason: "expired" });
	assert.equal(n.s.asked.length, 2);
	await near.session.close();
});

test("nearby: codeless sessions are let in no closer than NEARBY_GAP_MS apart", async () => {
	const n = await nearbySetup();
	const first = await nearbyAsking(n);
	n.s.answer(true);
	assert.equal((await first.session.result).ok, true);
	// Move back so the next start is strictly within NEARBY_GAP_MS.
	n.clock.move(-NEARBY_GAP_MS + 1);
	assert.deepEqual(await nearbyStart(n).result, { ok: false, reason: "not_let_in" });
	// Next start advances by NEARBY_GAP_MS and succeeds.
	const second = await nearbyAsking(n);
	n.s.answer(true);
	assert.equal((await second.session.result).ok, true);
});

test("nearby: after a refusal every codeless request is refused for 30 seconds", async () => {
	const n = await nearbySetup();
	await refusedNearby(n);
	assert.deepEqual(await nearbyStart(n).result, { ok: false, reason: "not_let_in" });
	n.clock.move(NEARBY_PAUSE_MS - 2 * NEARBY_GAP_MS - 1);
	assert.deepEqual(await nearbyStart(n).result, { ok: false, reason: "not_let_in" });
	assert.equal(n.s.asked.length, 1);
	n.clock.move(1);
	const r = await nearbyAsking(n);
	n.s.answer(true);
	assert.equal((await r.session.result).ok, true);
});

test("nearby: a requester that asks and hangs up is paused as a refused one, and three hang-ups in ten minutes suspend visibility", async () => {
	const said: Date[] = [];
	const n = await nearbySetup({ suspended: (until) => said.push(until) });
	await hungUp(n);
	assert.deepEqual(await nearbyStart(n).result, { ok: false, reason: "not_let_in" });
	assert.equal(n.s.asked.length, 1);
	for (let i = 0; i < 2; i++) {
		n.clock.move(NEARBY_PAUSE_MS);
		await hungUp(n);
	}
	assert.equal(said.length, 1, "suspended after three hang-ups");
	n.clock.move(NEARBY_PAUSE_MS);
	assert.deepEqual(await nearbyStart(n).result, { ok: false, reason: "not_let_in" });
	assert.equal(n.s.asked.length, 3, "no toast after that");
});

test("nearby: a request the owner lets expire counts as a refusal", async () => {
	const n = await nearbySetup({ answerMs: 50 });
	const r = await nearbyAsking(n);
	assert.deepEqual(await r.session.result, { ok: false, reason: "expired" });
	n.s.answer(false); // drain the expired question's resolver
	assert.deepEqual(await nearbyStart(n).result, { ok: false, reason: "not_let_in" });
	n.clock.move(NEARBY_PAUSE_MS);
	const r2 = await nearbyAsking(n);
	n.s.answer(true);
	assert.equal((await r2.session.result).ok, true);
});

test("nearby: three refusals within ten minutes suspend visibility for an hour, said once; resume ends it", async () => {
	const said: Date[] = [];
	const n = await nearbySetup({ suspended: (until) => said.push(until) });
	for (let i = 0; i < 3; i++) {
		await refusedNearby(n);
		n.clock.move(NEARBY_PAUSE_MS);
	}
	assert.equal(said.length, 1);
	assert.equal(n.s.pairing.suspendedUntil()?.getTime(), said[0].getTime());
	assert.deepEqual(await nearbyStart(n).result, { ok: false, reason: "not_let_in" });
	n.clock.move(NEARBY_SUSPEND_MS - 2 * NEARBY_PAUSE_MS);
	assert.deepEqual(await nearbyStart(n).result, { ok: false, reason: "not_let_in" });
	assert.equal(n.s.asked.length, 3);
	n.s.pairing.resume();
	assert.equal(n.s.pairing.suspendedUntil(), undefined);
	const r = await nearbyAsking(n);
	n.s.answer(true);
	assert.equal((await r.session.result).ok, true);
});

test("nearby: refusals further apart than ten minutes do not suspend", async () => {
	const said: Date[] = [];
	const n = await nearbySetup({ suspended: (until) => said.push(until) });
	for (let i = 0; i < 3; i++) {
		await refusedNearby(n);
		n.clock.move(NEARBY_WINDOW_MS / 2 + 1);
	}
	assert.equal(said.length, 0);
	assert.equal(n.s.pairing.suspendedUntil(), undefined);
});
