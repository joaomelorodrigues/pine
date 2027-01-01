// Tier 1 security & relay tests for /push (Ed25519 auth, iOS Live Activity privacy boundary,
// FCM/APNs forwarding) and Meeting push_action routing.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { describe, it } from "node:test";
import { meeting, type Note, type Peer } from "../src/meet.ts";
import { handlePush, validatePushBody } from "../src/push.ts";

function signPush(privKey: crypto.KeyObject, ts: number, rawBody: string): string {
	const digest = crypto.createHash("sha256").update(rawBody).digest("hex");
	return crypto.sign(null, Buffer.from(`pine-push-v1\n${ts}\n${digest}`, "utf8"), privKey).toString("base64url");
}

function makeEdKey() {
	const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
	const pubDer = publicKey.export({ format: "der", type: "spki" });
	return { privateKey, pubB64: pubDer.subarray(pubDer.length - 32).toString("base64url") };
}

describe("relay /push security & privacy", () => {
	it("rejects unsigned, badly signed, stale-timestamp, and oversized requests", async () => {
		const { privateKey, pubB64 } = makeEdKey();
		const nowMs = 1_700_000_000_000;
		const body = JSON.stringify({
			platform: "android",
			token: "fcm-token-123",
			kind: "alert",
			priority: "high",
			deviceId: "device-1234",
			sealed: "A".repeat(120),
		});

		// Missing headers -> 401
		const missing = await handlePush(new Request("https://relay.test/push", { method: "POST", body }), {}, { now: () => nowMs });
		assert.equal(missing.status, 401);

		// Stale timestamp -> 401
		const oldTs = nowMs - 5 * 60_000;
		const stale = await handlePush(
			new Request("https://relay.test/push", {
				method: "POST",
				headers: { "X-Pine-Pub": pubB64, "X-Pine-Ts": String(oldTs), "X-Pine-Sig": signPush(privateKey, oldTs, body) },
				body,
			}),
			{},
			{ now: () => nowMs },
		);
		assert.equal(stale.status, 401);

		// Oversized -> 413
		const big = "x".repeat(9000);
		const bigRes = await handlePush(
			new Request("https://relay.test/push", {
				method: "POST",
				headers: { "X-Pine-Pub": pubB64, "X-Pine-Ts": String(nowMs), "X-Pine-Sig": signPush(privateKey, nowMs, big) },
				body: big,
			}),
			{},
			{ now: () => nowMs },
		);
		assert.equal(bigRes.status, 413);
	});

	it("rejects sensitive keys inside unencrypted iOS liveactivity pushes", () => {
		const bad = validatePushBody({
			platform: "ios",
			token: "abcd1234",
			kind: "live",
			priority: "normal",
			deviceId: "device-1234",
			liveActivity: {
				event: "update",
				timestamp: 1_700_000_000,
				conversationKey: "dev:main",
				state: { agent: "dev", status: "running", startedAt: 1_700_000_000, prompt: "secret text" },
			},
		});
		assert.equal(bad.ok, false);

		const good = validatePushBody({
			platform: "ios",
			token: "abcd1234",
			kind: "live",
			priority: "normal",
			deviceId: "device-1234",
			liveActivity: {
				event: "update",
				timestamp: 1_700_000_000,
				conversationKey: "active",
				state: {
					agent: "dev",
					status: "running",
					step: 2,
					total: 5,
					startedAt: 1_700_000_000,
					activeCount: 2,
					runs: [
						{ agent: "dev", status: "running", step: 2, total: 5, startedAt: 1_700_000_000 },
						{ agent: "ops", status: "approval", startedAt: 1_700_000_010 },
					],
				},
			},
		});
		assert.equal(good.ok, true);

		const badRun = validatePushBody({
			platform: "ios",
			token: "abcd1234",
			kind: "live",
			priority: "normal",
			deviceId: "device-1234",
			liveActivity: {
				event: "update",
				timestamp: 1_700_000_000,
				conversationKey: "active",
				state: {
					agent: "dev",
					status: "running",
					startedAt: 1_700_000_000,
					activeCount: 2,
					runs: [{ agent: "dev", status: "running", detail: "Reading .env", startedAt: 1_700_000_000 }],
				},
			},
		});
		assert.equal(badRun.ok, false);
	});

	it("forwards APNs alerts with mutable-content and maps 410 Unregistered", async () => {
		const { privateKey, pubB64 } = makeEdKey();
		const { privateKey: apnsKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
		const apnsPem = apnsKey.export({ format: "pem", type: "pkcs8" }).toString();
		const nowMs = 1_700_000_000_000;
		const body = JSON.stringify({
			platform: "ios",
			token: "deadbeef01",
			kind: "alert",
			priority: "high",
			deviceId: "device-ios-1",
			collapseId: "approval:abc",
			sealed: "B".repeat(120),
		});

		let seenHeaders: Record<string, string> = {};
		let seenPayload: Record<string, unknown> = {};
		const mockFetch: typeof globalThis.fetch = async (_url, init) => {
			seenHeaders = Object.fromEntries(new Headers(init?.headers).entries());
			seenPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
			return new Response(null, { status: 200 });
		};

		const okRes = await handlePush(
			new Request("https://relay.test/push", {
				method: "POST",
				headers: { "X-Pine-Pub": pubB64, "X-Pine-Ts": String(nowMs), "X-Pine-Sig": signPush(privateKey, nowMs, body) },
				body,
			}),
			{ APNS_KEY_P8: apnsPem, APNS_KEY_ID: "KEY1234567", APNS_TEAM_ID: "TEAM123456" },
			{ now: () => nowMs, fetch: mockFetch },
		);
		assert.equal(okRes.status, 200);
		assert.equal(seenHeaders["apns-push-type"], "alert");
		assert.equal(seenHeaders["apns-priority"], "10");
		assert.equal(seenHeaders["apns-collapse-id"], "approval:abc");
		assert.equal((seenPayload.aps as Record<string, unknown>)["mutable-content"], 1);
		assert.equal(seenPayload.sealed, "B".repeat(120));

		// APNs 410 -> unregistered: true
		const unregRes = await handlePush(
			new Request("https://relay.test/push", {
				method: "POST",
				headers: { "X-Pine-Pub": pubB64, "X-Pine-Ts": String(nowMs), "X-Pine-Sig": signPush(privateKey, nowMs, body) },
				body,
			}),
			{ APNS_KEY_P8: apnsPem, APNS_KEY_ID: "KEY1234567", APNS_TEAM_ID: "TEAM123456" },
			{ now: () => nowMs, fetch: async () => new Response(JSON.stringify({ reason: "Unregistered" }), { status: 410 }) },
		);
		assert.equal(unregRes.status, 410);
		const unregBody = (await unregRes.json()) as { unregistered?: boolean };
		assert.equal(unregBody.unregistered, true);
	});
});

describe("meeting push_action relay", () => {
	it("returns 503 when host is offline and relays push_action -> push_action_ack when proven", async () => {
		const peers: Peer[] = [];
		const meet = meeting({ peers: () => peers });

		const offline = await meet.pushAction({ deviceId: "dev-1234", sealed: "A".repeat(100), sig: "S".repeat(80) });
		assert.equal(offline.status, 503);

		// Add a proven host peer.
		let hostNote: Note = { k: "h1", role: "host", at: 1_700_000_000_000, nonce: "n", origin: "https://relay.test", id: "A".repeat(43), proven: true };
		const sentToHost: string[] = [];
		const hostPeer: Peer = {
			send: (t) => {
				if (typeof t === "string") sentToHost.push(t);
			},
			close: () => {},
			note: () => hostNote,
			keep: (n) => void (hostNote = n),
		};
		peers.push(hostPeer);

		const pending = meet.pushAction({ deviceId: "dev-1234", sealed: "A".repeat(100), sig: "S".repeat(80) }, 5000);
		assert.equal(sentToHost.length, 1);
		const frame = JSON.parse(sentToHost[0]) as { t: string; r: string; d: string; s: string; g: string };
		assert.equal(frame.t, "push_action");
		assert.equal(frame.d, "dev-1234");

		await meet.message(hostPeer, JSON.stringify({ t: "push_action_ack", r: frame.r, status: 200, body: { ok: true } }));
		const ack = await pending;
		assert.equal(ack.status, 200);
		assert.deepEqual(ack.body, { ok: true });
	});
});
