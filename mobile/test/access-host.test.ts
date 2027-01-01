// The helper the native cores' tests pair with (test/support/access-host.ts), driven as they drive
// it: a child process told what to do line by line, with a Node peer from the desktop's tests in
// the phone's place (two native WebRTC data channels `pine-control` + `pine-bulk` speaking
// `pine-access-v2`). No network but the loopback.
import assert from "node:assert/strict";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

/** The parts of the desktop's test support the phone is played with (desktop/test/support/meeting.ts, src/access/store.ts). */
type NativeChannels = { control: unknown; bulk: unknown };
type NativeClientKey = { publicBlob: Buffer; sign(data: Uint8Array): Buffer };
type NativeAccessClient = {
	info: { mode?: string; home?: string; version?: string; started?: boolean | string };
	request(req: { method: "GET" | "POST" | "HEAD"; url: string; body?: unknown }): Promise<{ status: number; body: Buffer }>;
	close(): void;
	closed: Promise<void>;
};
type NativePairCodeInfo = { code: string; computer?: string; service?: string };
type NativePairClientResult =
	| { ok: true; name: string }
	| { ok: false; reason: "refused" | "expired" | "not_let_in" | "impostor" | "closed" | "cancelled"; beforeHello?: boolean };
type Meeting = {
	join(service: string, id: string): { peer?: unknown; native: Promise<NativeChannels>; closed: Promise<number>; close(): void };
	connectNativeAccess(control: unknown, bulk: unknown, options: { machineId: string; key: NativeClientKey; timeoutMs?: number }): Promise<NativeAccessClient>;
	pairNativeAccess(
		control: unknown,
		options: {
			machineId: string;
			mode: "code" | "nearby";
			secret: string;
			name: string;
			key: NativeClientKey;
			onCode?: (info: NativePairCodeInfo) => void;
			timeoutMs?: number;
			signal?: AbortSignal;
		},
	): Promise<NativePairClientResult>;
	newNativeClientKey(): NativeClientKey;
};
type Store = { keyId(blob: Buffer): string };
// Loaded by address, so that the mobile type check does not compile the desktop's sources.
const desktop = (file: string) => new URL(`../../desktop/${file}`, import.meta.url).href;
const access = (file: string) => new URL(`../../src/access/${file}`, import.meta.url).href;
const { join, connectNativeAccess, pairNativeAccess, newNativeClientKey } = (await import(desktop("test/support/meeting.ts"))) as Meeting;
const { keyId } = (await import(access("store.ts"))) as Store;

const HELPER = fileURLToPath(new URL("./support/access-host.ts", import.meta.url));

type Line = Record<string, any>;

/** A running helper: the lines it wrote, a way to wait for one, and a way to tell it something. */
function helper(args: string[] = []) {
	const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [HELPER, ...args], { stdio: ["pipe", "pipe", "pipe"] });
	const lines: Line[] = [];
	const waiters: Array<() => void> = [];
	let rest = "";
	let errors = "";
	child.stderr.on("data", (d) => (errors += d));
	child.stdout.on("data", (d) => {
		rest += d;
		for (let end = rest.indexOf("\n"); end >= 0; end = rest.indexOf("\n")) {
			lines.push(JSON.parse(rest.slice(0, end)));
			rest = rest.slice(end + 1);
		}
		for (const w of waiters.splice(0)) w();
	});
	const exited = new Promise<number | null>((resolve) => child.once("exit", (code) => resolve(code)));
	let read = 0;
	/** The next line, from the last one read on, that `ok` accepts. */
	async function next(ok: (line: Line) => boolean, what: string, ms = 10_000): Promise<Line> {
		const end = Date.now() + ms;
		for (;;) {
			const at = lines.findIndex((l, i) => i >= read && ok(l));
			if (at >= 0) {
				read = at + 1;
				return lines[at];
			}
			if (Date.now() > end || child.exitCode !== null) throw new Error(`never: ${what}. Lines: ${JSON.stringify(lines)} ${errors}`);
			await new Promise<void>((resolve) => {
				waiters.push(resolve);
				setTimeout(resolve, 50);
			});
		}
	}
	/** Sends a line and waits for its answer (or the error about it). */
	async function say(command: string): Promise<Line> {
		child.stdin.write(`${command}\n`);
		const word = command.split(" ")[0];
		return next((l) => l.t === word || (l.t === "error" && l.to === word), `an answer to ${word}`);
	}
	running.add(child);
	return { child, lines, next, say, exited, errors: () => errors };
}
const running = new Set<ChildProcessWithoutNullStreams>();
const folders: string[] = [];
// A helper a failed test left running is asked to end, so that it removes its home; killed if it does not.
after(async () => {
	await Promise.all(
		[...running].filter((child) => child.exitCode === null && child.signalCode === null).map((child) => {
			const gone = new Promise<void>((resolve) => child.once("exit", () => resolve()));
			child.kill("SIGTERM");
			const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
			return gone.then(() => clearTimeout(timer));
		}),
	);
	for (const f of folders) rmSync(f, { recursive: true, force: true });
});

/** The four digits and the outcome a native pairing request is answered with. */
async function pairingRequest(service: string, machineId: string, link: string, key: NativeClientKey, name: string) {
	const code = link.slice(link.lastIndexOf(".") + 1);
	const meeting = join(service, machineId);
	const channels = await meeting.native;
	let digits: NativePairCodeInfo | undefined;
	const outcome = pairNativeAccess(channels.control, {
		machineId,
		mode: "code",
		secret: code,
		name,
		key,
		onCode: (info) => {
			digits = info;
		},
	});
	return {
		result: outcome.then((o) => ({ digits, outcome: o })),
		end: () => meeting.close(),
	};
}

/** An authenticated native session (`pine-access-v2`) over `pine-control` + `pine-bulk`. */
async function reach(service: string, machineId: string, key: NativeClientKey) {
	const meeting = join(service, machineId);
	const channels = await meeting.native;
	const client = await connectNativeAccess(channels.control, channels.bulk, { machineId, key });
	return { client, meeting };
}

test("helper: a pairing it opens pairs a client, which then reaches the stand-in daemon through the access host", async () => {
	const h = helper(["--computer-name", "Studio Mac"]);
	const ready = await h.next((l) => l.t === "ready", "ready");
	assert.match(ready.service, /^http:\/\/127\.0\.0\.1:\d+$/);
	assert.match(ready.machineId, /^[A-Za-z0-9_-]{43}$/);
	const { link } = await h.say("open");
	assert.ok(link.startsWith(`${ready.service}/#pair=${ready.machineId}.`), link);

	const phone = newNativeClientKey();
	const request = await pairingRequest(ready.service, ready.machineId, link, phone, "Pine on Pixel 9");
	const asked = await h.next((l) => l.t === "asked", "the owner is asked");
	assert.equal(asked.name, "Pine on Pixel 9");
	assert.match(asked.code, /^\d{4}$/);
	assert.equal((await h.say("allow")).waiting, true);
	const { digits, outcome } = await request.result;
	assert.equal(digits?.code, asked.code, "the phone was shown the digits the owner was asked with");
	assert.deepEqual(outcome, { ok: true, name: "Studio Mac" });
	const paired = await h.next((l) => l.t === "paired", "paired");
	assert.equal(paired.id, keyId(phone.publicBlob));
	request.end();

	const { client, meeting } = await reach(ready.service, ready.machineId, phone);
	const health = await client.request({ method: "GET", url: "/health" });
	assert.equal(health.status, 200);
	assert.deepEqual(JSON.parse(health.body.toString("utf8")), { ok: true });
	const agents = await client.request({ method: "GET", url: "/agents" });
	assert.equal(agents.status, 200);
	assert.deepEqual(JSON.parse(agents.body.toString("utf8")), { echoed: { method: "GET", url: "/agents", body: "" } });
	await h.next((l) => l.t === "connected" && l.id === paired.id, "connected");
	const { devices } = await h.say("devices");
	assert.deepEqual(
		devices.map((d: Line) => ({ id: d.id, name: d.name, connected: d.connected })),
		[{ id: paired.id, name: "Pine on Pixel 9", connected: true }],
	);
	client.close();
	meeting.close();
	await h.say("stop");
	assert.equal(await h.exited, 0);
});

test("helper: a request it is told to refuse is refused; a decision given before the request is kept for it", async () => {
	const h = helper();
	const ready = await h.next((l) => l.t === "ready", "ready");
	const { link } = await h.say("open");
	assert.equal((await h.say("refuse")).waiting, false);
	const request = await pairingRequest(ready.service, ready.machineId, link, newNativeClientKey(), "Pine on iPhone");
	const { outcome } = await request.result;
	assert.deepEqual(outcome, { ok: false, reason: "refused" });
	request.end();
	assert.deepEqual((await h.say("devices")).devices, []);
	h.child.stdin.end();
	assert.equal(await h.exited, 0);
});

/**
 * A codeless native pairing request with `nonce`: whether the computer let it in. When admitted,
 * the owner allows it so the computer does not enter its refusal pause between checks.
 */
async function letIn(h: ReturnType<typeof helper>, nonce: string): Promise<boolean> {
	const { service, machineId } = h.lines[0];
	const meeting = join(service, machineId);
	const channels = await meeting.native;
	let allowed: Promise<Line> | undefined;
	const outcome = await pairNativeAccess(channels.control, {
		machineId,
		mode: "nearby",
		secret: nonce,
		name: "Pine on Pixel 9",
		key: newNativeClientKey(),
		onCode: () => {
			allowed = h.say("allow");
		},
	});
	if (allowed) await allowed;
	meeting.close();
	return outcome.ok;
}

test("helper: with --nearby a codeless request with the announced nonce is let in and asked about; nearby off refuses one before the owner hears of it", async () => {
	const h = helper(["--nearby", "--computer-name", "Studio Mac", "--service-name", "https://pine.test"]);
	const ready = await h.next((l) => l.t === "ready", "ready");
	assert.match(ready.nonce, /^[A-Za-z0-9_-]{22}$/);
	const phone = newNativeClientKey();
	const meeting = join(ready.service, ready.machineId);
	const channels = await meeting.native;
	let digits: NativePairCodeInfo | undefined;
	const outcomePromise = pairNativeAccess(channels.control, {
		machineId: ready.machineId,
		mode: "nearby",
		secret: ready.nonce,
		name: "Pine on Pixel 9",
		key: phone,
		onCode: (info) => {
			digits = info;
		},
	});
	const asked = await h.next((l) => l.t === "asked", "the owner is asked");
	assert.equal(asked.kind, "nearby");
	await h.say("allow");
	const outcome = await outcomePromise;
	assert.deepEqual(digits, { code: asked.code, computer: "Studio Mac", service: "https://pine.test" }, "the computer names the service --service-name gave");
	assert.deepEqual(outcome, { ok: true, name: "Studio Mac" });
	meeting.close();

	assert.deepEqual(await h.say("nearby off"), { t: "nearby", on: false, nonce: ready.nonce });
	assert.equal(await letIn(h, ready.nonce), false);
	assert.equal(h.lines.filter((l) => l.t === "asked").length, 1, "the refused request never reached the owner");
	await h.say("stop");
});

test("helper: a codeless request is let in with the current nonce or the one before it, never with another", async () => {
	const h = helper(["--nearby"]);
	const ready = await h.next((l) => l.t === "ready", "ready");
	const wrong = ready.nonce.startsWith("A") ? `B${ready.nonce.slice(1)}` : `A${ready.nonce.slice(1)}`;
	assert.equal(await letIn(h, wrong), false, "a nonce that was never announced");
	assert.equal(await letIn(h, ""), false, "no nonce");
	assert.equal(h.lines.filter((l) => l.t === "asked").length, 0, "rejected nonces never reached the owner");

	const first = await h.say("rotate");
	assert.match(first.nonce, /^[A-Za-z0-9_-]{22}$/);
	assert.notEqual(first.nonce, ready.nonce);
	assert.deepEqual(await h.say("nearby on"), { t: "nearby", on: true, nonce: first.nonce });
	assert.equal(await letIn(h, ready.nonce), true, "the one before still works right after a rotation");
	assert.equal(await letIn(h, first.nonce), true, "the current one");

	const second = await h.say("rotate");
	assert.notEqual(second.nonce, first.nonce);
	assert.equal(await letIn(h, ready.nonce), false, "two rotations ago");
	assert.equal(await letIn(h, first.nonce), true);
	assert.equal(await letIn(h, second.nonce), true);
	assert.equal(h.lines.filter((l) => l.t === "asked").length, 4, "only the four valid nonces reached the owner");
	await h.say("stop");
});

test("helper: a key added directly is let in, and removing the device cuts its connection", async () => {
	const h = helper();
	const ready = await h.next((l) => l.t === "ready", "ready");
	const phone = newNativeClientKey();
	const added = await h.say(`add ssh-ed25519 ${phone.publicBlob.toString("base64")} Pine on Pixel 9`);
	assert.equal(added.id, keyId(phone.publicBlob));
	assert.equal(added.name, "Pine on Pixel 9");
	assert.equal((await h.say("add ssh-ed25519 not-a-key")).t, "error");
	const { client, meeting } = await reach(ready.service, ready.machineId, phone);
	assert.deepEqual(await h.say(`remove ${added.id}`), { t: "remove", id: added.id, removed: true });
	await client.closed;
	meeting.close();
	await assert.rejects(reach(ready.service, ready.machineId, phone).then((r) => (r.client.close(), r.meeting.close())));
	await h.say("stop");
});

test("helper: cut ends a device's live connection and keeps it paired", async () => {
	const h = helper();
	const ready = await h.next((l) => l.t === "ready", "ready");
	const phone = newNativeClientKey();
	const { id } = await h.say(`add ssh-ed25519 ${phone.publicBlob.toString("base64")} phone`);
	const first = await reach(ready.service, ready.machineId, phone);
	assert.deepEqual(await h.say("cut"), { t: "cut", count: 1 });
	await first.client.closed;
	first.meeting.close();
	const again = await reach(ready.service, ready.machineId, phone);
	assert.equal((await h.say("devices")).devices[0].id, id);
	again.client.close();
	again.meeting.close();
	await h.say("stop");
});

test("helper: the meeting can lie about the computer, hold a phone without a path, or turn it away over its limits", async () => {
	const h = helper();
	const ready = await h.next((l) => l.t === "ready", "ready");
	const phone = newNativeClientKey();
	await h.say(`add ssh-ed25519 ${phone.publicBlob.toString("base64")} phone`);

	const swapped = await h.say("meeting swap");
	assert.match(swapped.impostor, /^[A-Za-z0-9_-]{43}$/);
	assert.notEqual(swapped.impostor, ready.machineId);
	const lied = join(ready.service, ready.machineId);
	const liedCh = await lied.native;
	await assert.rejects(connectNativeAccess(liedCh.control, liedCh.bulk, { machineId: ready.machineId, key: phone }), /host key|mismatch/i);
	lied.close();

	await h.say("meeting limits");
	assert.equal(await join(ready.service, ready.machineId).closed, 4429);

	await h.say("meeting hold");
	const held = join(ready.service, ready.machineId);
	// The helper says nothing when it holds a phone, so a short wait stands for "no channel came";
	// the offer the phone made shows that the meeting did say the computer is there.
	const opened = await Promise.race([held.native.then(() => "opened", () => "failed"), new Promise((r) => setTimeout(() => r("nothing"), 250))]);
	assert.equal(opened, "nothing", "the meeting said the computer is there, and no channel came");
	assert.ok(held.peer, "the meeting said the computer is there");
	held.close();

	await h.say("meeting normal");
	const fine = await reach(ready.service, ready.machineId, phone);
	fine.client.close();
	fine.meeting.close();
	assert.equal((await h.say("meeting sideways")).t, "error");
	await h.say("stop");
});

test("helper: two run side by side on ports and homes of their own, and each leaves nothing behind when its input closes", async () => {
	const a = helper();
	const b = helper();
	const [ra, rb] = await Promise.all([a.next((l) => l.t === "ready", "a ready"), b.next((l) => l.t === "ready", "b ready")]);
	assert.notEqual(ra.service, rb.service);
	assert.notEqual(ra.daemon.base, rb.daemon.base);
	assert.notEqual(ra.machineId, rb.machineId);
	assert.notEqual(ra.home, rb.home);
	assert.ok(existsSync(ra.home) && existsSync(rb.home));
	a.child.stdin.end();
	assert.equal(await a.exited, 0);
	assert.ok(!existsSync(ra.home), "its home was removed");
	for (const base of [ra.service, ra.daemon.base]) assert.equal(await refused(base), true, `${base} no longer answers`);
	// The other one still works.
	assert.ok((await b.say("open")).link);
	b.child.kill("SIGTERM");
	assert.equal(await b.exited, 0);
	assert.ok(!existsSync(rb.home), "its home was removed when it was ended");
});

/** True when nothing listens at the address any more. */
function refused(base: string) {
	const url = new URL(base);
	return new Promise<boolean>((resolve) => {
		const socket = connect(Number(url.port), url.hostname);
		socket.once("connect", () => (socket.destroy(), resolve(false)));
		socket.once("error", () => resolve(true));
	});
}

test("helper: without the desktop's packages it says what to install, and stops", async () => {
	const empty = mkdtempSync(joinPath(tmpdir(), "pine-helper-empty-"));
	folders.push(empty);
	const h = helper(["--desktop", empty]);
	const missing = await h.next((l) => l.t === "missing", "missing");
	assert.match(missing.message, /npm install/);
	assert.match(missing.message, /node-datachannel/);
	assert.equal(await h.exited, 2);
});
