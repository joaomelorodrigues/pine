// Tier 1 security & invariant tests for mobile push E2E crypto, Ed25519 action signing,
// replay protection, approval guards, and iOS Live Activity privacy boundary.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	generatePushKeyPair,
	generateSigningKeyPair,
	openPushPayload,
	sealPushPayload,
	signPushAction,
	signPushRelayRequest,
	verifyPushAction,
	verifyPushRelayRequest,
	type PushActionEnvelope,
} from "../src/push-crypto.ts";
import { buildIosLiveActivityState, PushService } from "../src/push.ts";
import { createLogger } from "../src/util.ts";

function makeSshEd25519Blob(rawPub: Buffer): string {
	const alg = Buffer.from("ssh-ed25519", "latin1");
	const s = (b: Buffer) => {
		const len = Buffer.alloc(4);
		len.writeUInt32BE(b.length);
		return Buffer.concat([len, b]);
	};
	return Buffer.concat([s(alg), s(rawPub)]).toString("base64");
}

describe("push-crypto E2E & signatures", () => {
	it("seals and opens payload with X25519 + HKDF-SHA256 + AES-256-GCM bound to recipientId", () => {
		const recipient = generatePushKeyPair();
		const other = generatePushKeyPair();
		const sealed = sealPushPayload(recipient.publicKey, "device-1", JSON.stringify({ hello: "pine" }));

		const opened = JSON.parse(openPushPayload(recipient.privateKey, "device-1", sealed).toString("utf8"));
		assert.deepEqual(opened, { hello: "pine" });

		// Wrong key, wrong AAD, or tampered ciphertext must all fail.
		assert.throws(() => openPushPayload(other.privateKey, "device-1", sealed));
		assert.throws(() => openPushPayload(recipient.privateKey, "device-2", sealed));
		const raw = Buffer.from(sealed, "base64url");
		raw[raw.length - 1] ^= 0xff;
		assert.throws(() => openPushPayload(recipient.privateKey, "device-1", raw.toString("base64url")));
	});

	it("signs and verifies relay requests and phone actions (raw & OpenSSH ssh-ed25519 blob)", () => {
		const host = generateSigningKeyPair();
		const body = '{"kind":"alert"}';
		const sig = signPushRelayRequest(host.privateKey, 1_700_000_000_000, body);
		assert.equal(verifyPushRelayRequest(host.publicKey, 1_700_000_000_000, body, sig), true);
		assert.equal(verifyPushRelayRequest(host.publicKey, 1_700_000_000_001, body, sig), false);
		assert.equal(verifyPushRelayRequest(host.publicKey, 1_700_000_000_000, '{"kind":"other"}', sig), false);

		const device = generateSigningKeyPair();
		const sshBlob = makeSshEd25519Blob(Buffer.from(device.publicKey, "base64url"));
		const actionSig = signPushAction(device.privateKey, "machine-abc", "sealed-envelope");
		assert.equal(verifyPushAction(device.publicKey, "machine-abc", "sealed-envelope", actionSig), true);
		assert.equal(verifyPushAction(sshBlob, "machine-abc", "sealed-envelope", actionSig), true);
		assert.equal(verifyPushAction(sshBlob, "machine-other", "sealed-envelope", actionSig), false);
	});
});

describe("iOS Live Activity privacy boundary", () => {
	it("emits only minimal non-sensitive telemetry fields", () => {
		const state = buildIosLiveActivityState({
			agent: "dev\u202E",
			agentInitials: "DV",
			accentHex: "#E0805A",
			status: "running",
			phase: "goal",
			step: 2,
			total: 5,
			startedAt: 1_700_000_000_123,
			// Extra fields must never leak even if passed via cast.
			...({ prompt: "secret prompt", command: "rm -rf /", detail: "Reading .env" } as Record<string, unknown>),
		});
		assert.deepEqual(state, {
			agent: "dev",
			agentInitials: "DV",
			accentHex: "#e0805a",
			status: "running",
			phase: "goal",
			step: 2,
			total: 5,
			startedAt: 1_700_000_000_123,
		});

		// Board progress phase is allowed as a fixed enum with integer step/total only (never label/unit/free text).
		const boardState = buildIosLiveActivityState({
			agent: "dev",
			status: "running",
			phase: "board",
			step: 42,
			total: 100,
			startedAt: 1_700_000_000_000,
			...({ label: "Rendering secret reel", unit: "frames", detail: "42/100 frames" } as Record<string, unknown>),
		});
		assert.deepEqual(boardState, {
			agent: "dev",
			status: "running",
			phase: "board",
			step: 42,
			total: 100,
			startedAt: 1_700_000_000_000,
		});

		// Consolidated multi-run telemetry also strips any unexpected sensitive fields per run.
		const multi = buildIosLiveActivityState({
			agent: "dev",
			status: "approval",
			startedAt: 1_700_000_000_000,
			activeCount: 3,
			runs: [
				{
					agent: "dev",
					status: "approval",
					startedAt: 1_700_000_000_000,
					...({ session: "secret-branch", detail: "rm -rf /", prompt: "secret" } as Record<string, unknown>),
				},
				{ agent: "ops", status: "running", step: 1, total: 4, startedAt: 1_700_000_001_000 },
			],
		});
		assert.deepEqual(multi, {
			agent: "dev",
			status: "approval",
			startedAt: 1_700_000_000_000,
			activeCount: 3,
			runs: [
				{ agent: "dev", status: "approval", startedAt: 1_700_000_000_000 },
				{ agent: "ops", status: "running", step: 1, total: 4, startedAt: 1_700_000_001_000 },
			],
		});
	});
});

describe("PushService inline action security guards", () => {
	function makeService(nowRef: { t: number }, pending: Array<Record<string, unknown>>, decided: Array<{ id: string; allow: boolean; always: boolean }>) {
		const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-push-test-"));
		const cfg = {
			dataDir,
			agents: { dev: { id: "dev", notify: true, color: "#4f8ef7", initials: "DV" } },
		} as any;
		const bus = { subscribe: () => () => {} } as any;
		const approvals = {
			pending: () => pending,
			decide: (id: string, allow: boolean, _by: string, always: boolean) => {
				decided.push({ id, allow, always });
				return true;
			},
		} as any;
		const agents = {
			openQuestions: () => [],
			settleQuestion: () => ({ decided: true, task: 1 }),
			submit: () => ({ id: 42 }),
		} as any;
		const push = new PushService({
			cfg,
			bus,
			approvals,
			agents,
			log: createLogger("error", "test", () => {}),
			now: () => nowRef.t,
		});
		push.setHost({ machineId: "machine_1234567890abcdef" });
		return { push, dataDir };
	}

	it("enforces expiry, nonce replay protection, critical/tainted always-strip, inputs refusal, and untrusted session guard", () => {
		const nowRef = { t: 1_700_000_000_000 };
		const decided: Array<{ id: string; allow: boolean; always: boolean }> = [];
		const pending = [
			{ id: "a1", agent: "dev", tool: "bash", summary: "rm -rf", critical: true, remember: "bash" },
			{ id: "a2", agent: "dev", tool: "bash", summary: "echo hi", tainted: true, remember: "bash" },
			{ id: "a3", agent: "dev", tool: "sign_in", summary: "API key", inputs: [{ name: "KEY", secret: true }] },
			{ id: "a4", agent: "dev", tool: "bash", summary: "npm test", remember: "bash" },
		];
		const { push, dataDir } = makeService(nowRef, pending, decided);
		try {
			const { hostPushKey, machineId } = push.info();
			assert.ok(machineId);
			const seal = (env: PushActionEnvelope) => sealPushPayload(hostPushKey, machineId, JSON.stringify(env));

			// 1. Expired action rejected.
			const expired = push.executeAction({
				deviceId: "dev-phone-1",
				sealed: seal({ v: 1, machineId, deviceId: "dev-phone-1", nonce: "nonce-expired-001", exp: nowRef.t - 1, action: { kind: "approval", id: "a4", allow: true } }),
			});
			assert.equal(expired.status, 403);

			// 2. Critical approval strips `always: true`.
			const crit = push.executeAction({
				deviceId: "dev-phone-1",
				sealed: seal({ v: 1, machineId, deviceId: "dev-phone-1", nonce: "nonce-crit-00001", exp: nowRef.t + 60_000, action: { kind: "approval", id: "a1", allow: true, always: true } }),
			});
			assert.equal(crit.status, 200);
			assert.deepEqual(decided.at(-1), { id: "a1", allow: true, always: false });

			// 3. Replaying the same nonce is rejected (409).
			const replay = push.executeAction({
				deviceId: "dev-phone-1",
				sealed: seal({ v: 1, machineId, deviceId: "dev-phone-1", nonce: "nonce-crit-00001", exp: nowRef.t + 60_000, action: { kind: "approval", id: "a4", allow: true } }),
			});
			assert.equal(replay.status, 409);

			// 4. Tainted approval strips `always: true`.
			const tainted = push.executeAction({
				deviceId: "dev-phone-1",
				sealed: seal({ v: 1, machineId, deviceId: "dev-phone-1", nonce: "nonce-taint-0001", exp: nowRef.t + 60_000, action: { kind: "approval", id: "a2", allow: true, always: true } }),
			});
			assert.equal(tainted.status, 200);
			assert.deepEqual(decided.at(-1), { id: "a2", allow: true, always: false });

			// 5. Secret/inputs approval refused inline (must open Pine).
			const secretReq = push.executeAction({
				deviceId: "dev-phone-1",
				sealed: seal({ v: 1, machineId, deviceId: "dev-phone-1", nonce: "nonce-secret-001", exp: nowRef.t + 60_000, action: { kind: "approval", id: "a3", allow: true } }),
			});
			assert.equal(secretReq.status, 400);

			// 6. Plain rememberable approval honors `always: true`.
			const plain = push.executeAction({
				deviceId: "dev-phone-1",
				sealed: seal({ v: 1, machineId, deviceId: "dev-phone-1", nonce: "nonce-plain-0001", exp: nowRef.t + 60_000, action: { kind: "approval", id: "a4", allow: true, always: true } }),
			});
			assert.equal(plain.status, 200);
			assert.deepEqual(decided.at(-1), { id: "a4", allow: true, always: true });

			// 7. Untrusted ~u session rejected for inline reply.
			const badReply = push.executeAction({
				deviceId: "dev-phone-1",
				sealed: seal({ v: 1, machineId, deviceId: "dev-phone-1", nonce: "nonce-reply-0001", exp: nowRef.t + 60_000, action: { kind: "reply", agent: "dev", session: "hook~u", text: "hi" } }),
			});
			assert.equal(badReply.status, 404);
		} finally {
			fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
		}
	});
});
