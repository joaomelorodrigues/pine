// Functional tests for A2A v1.0 over WebRTC Ed25519 PeerChannel (zero open ports).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { describe, it } from "node:test";
import {
	A2A_PROTOCOL_VERSION,
	type A2AAgentCard,
	type A2ATaskArtifactUpdateEvent,
	type A2ATaskStatusUpdateEvent,
	buildP2PAgentCard,
	parseA2ASendParams,
	partsToPrompt,
	PINE_WEBRTC_PROTOCOL_BINDING,
	responseArtifact,
	validateA2APart,
} from "../src/a2a-webrtc.ts";
import { authenticateChannel, generatePeerIdentity, PeerChannel } from "../src/peer-protocol.ts";
import { RemoteShareManager } from "../src/remote-shares.ts";
import { Bus, openDb } from "../src/store.ts";
import { createLogger } from "../src/util.ts";
import { harness, mockMsg } from "./support/harness.ts";

function duplexPair(): [Duplex, Duplex] {
	let a!: Duplex;
	let b!: Duplex;
	a = new Duplex({
		read() {},
		write(chunk, _enc, cb) {
			if (!b.destroyed) b.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
			cb();
		},
		final(cb) {
			if (!b.destroyed) b.push(null);
			cb();
		},
		destroy(err, cb) {
			if (!b.destroyed) b.destroy();
			cb(err);
		},
	});
	b = new Duplex({
		read() {},
		write(chunk, _enc, cb) {
			if (!a.destroyed) a.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
			cb();
		},
		final(cb) {
			if (!a.destroyed) a.push(null);
			cb();
		},
		destroy(err, cb) {
			if (!a.destroyed) a.destroy();
			cb(err);
		},
	});
	return [a, b];
}

describe("A2A v1.0 P2P contract helpers", () => {
	it("validates unified A2A v1.0 Parts and rejects legacy kind-discriminated parts", () => {
		assert.deepEqual(validateA2APart({ text: "hello" }), { text: "hello" });
		assert.deepEqual(validateA2APart({ data: { ok: true }, mediaType: "application/json" }), {
			data: { ok: true },
			mediaType: "application/json",
		});
		assert.deepEqual(validateA2APart({ url: "https://example.com/a.mp4", mediaType: "video/mp4" }), {
			url: "https://example.com/a.mp4",
			mediaType: "video/mp4",
		});
		assert.deepEqual(validateA2APart({ raw: Buffer.from("abc").toString("base64"), filename: "a.txt" }), {
			raw: Buffer.from("abc").toString("base64"),
			filename: "a.txt",
		});

		// Reject legacy v0.3 `kind` parts and empty objects.
		assert.equal(validateA2APart({ kind: "text", text: "legacy" }), undefined);
		assert.equal(validateA2APart({ kind: "data", data: { a: 1 } }), undefined);
		assert.equal(validateA2APart({}), undefined);
		assert.equal(validateA2APart(null), undefined);

		const prompt = partsToPrompt([
			{ text: "Render reel" },
			{ data: { pr: 663 } },
			{ url: "https://example.com/spec.md", mediaType: "text/markdown" },
		]);
		assert.match(prompt, /Render reel/);
		assert.match(prompt, /"pr": 663/);
		assert.match(prompt, /https:\/\/example\.com\/spec\.md/);

		const jsonArt = responseArtifact("art-1", '{"status":"ok","score":42}');
		assert.equal(jsonArt.parts.length, 2);
		assert.equal(jsonArt.parts[0].text, '{"status":"ok","score":42}');
		assert.deepEqual(jsonArt.parts[1].data, { status: "ok", score: 42 });
		assert.equal("kind" in jsonArt.parts[0], false);
	});

	it("parses SendMessageRequest v1.0 params and rejects invalid roles or parts", () => {
		const ok = parseA2ASendParams({
			message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: "hello" }] },
			configuration: { returnImmediately: true, historyLength: 1 },
		});
		assert.ok(!("error" in ok));
		assert.equal(ok.returnImmediately, true);
		assert.equal(ok.historyLength, 1);
		assert.equal(ok.message.role, "ROLE_USER");

		const badRole = parseA2ASendParams({
			message: { messageId: "m2", role: "ROLE_AGENT", parts: [{ text: "hi" }] },
		});
		assert.ok("error" in badRole);

		const badPart = parseA2ASendParams({
			message: { messageId: "m3", role: "ROLE_USER", parts: [{ kind: "text", text: "old" }] },
		});
		assert.ok("error" in badPart);
	});
});

describe("A2A v1.0 over WebRTC PeerChannel end-to-end", () => {
	it("discovers AgentCards, executes blocking and async tasks with push notifications, and supports loopback control API", async () => {
		const h = await harness({
			pine: { http: { host: "127.0.0.1", port: 0, token: "daemon-loopback-token-001" } },
			mockOptions: { directivesWithoutTools: true },
			agents: {
				social: {
					persona: "# Social\n\nPR reels and release announcements.\n",
					agent: {
						a2a: { enabled: true, capabilities: ["macos-arm64", "gpu-metal"] },
					},
					dirFiles: {
						"skills/pr-reel/SKILL.md": "---\nname: pr-reel\ndescription: Render a PR reel\n---\nRender steps.\n",
					},
				},
				private_agent: {
					persona: "# Private\n\nNot opted in.\n",
					agent: {},
				},
			},
		});

		// Verify buildP2PAgentCard schema directly.
		const directCard = buildP2PAgentCard(h.pine.cfg, h.pine.cfg.agents.social, h.pine.peers.identity.peerId);
		assert.equal(directCard.name, "social");
		assert.equal(directCard.supportedInterfaces.length, 1);
		assert.equal(
			directCard.supportedInterfaces[0].url,
			`pine-p2p://${encodeURIComponent(h.pine.peers.identity.peerId)}/social`,
		);
		assert.equal(directCard.supportedInterfaces[0].protocolBinding, PINE_WEBRTC_PROTOCOL_BINDING);
		assert.equal(directCard.supportedInterfaces[0].protocolVersion, A2A_PROTOCOL_VERSION);
		assert.equal("url" in (directCard as unknown as Record<string, unknown>), false);
		assert.equal(directCard.capabilities.streaming, true);
		assert.equal(directCard.capabilities.pushNotifications, false);
		const skill = directCard.skills.find((s) => s.id === "pr-reel");
		assert.ok(skill, "agent-scoped skill included in AgentCard");
		assert.ok(skill.tags.includes("macos-arm64"));
		assert.ok(skill.tags.includes("gpu-metal"));

		// Verify ZERO public HTTP /a2a/* routes exist on the daemon.
		const base = `http://127.0.0.1:${h.pine.http!.port}`;
		const pubCardUnauth = await fetch(`${base}/a2a/social/.well-known/agent-card.json`);
		assert.equal(pubCardUnauth.status, 401);
		const pubCardAuth = await fetch(`${base}/a2a/social/.well-known/agent-card.json`, {
			headers: { authorization: "Bearer daemon-loopback-token-001" },
		});
		assert.equal(pubCardAuth.status, 404);
		const pubRpc = await fetch(`${base}/a2a/social`, {
			method: "POST",
			headers: { "content-type": "application/json", authorization: "Bearer daemon-loopback-token-001" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ListTasks" }),
		});
		assert.equal(pubRpc.status, 404);

		// Create a chat share room on host (`social`, session `room-1`).
		const inv = h.pine.shares.createInvite("social", "room-1", {
			service: "https://pine.example",
			peerId: h.pine.peers.identity.peerId,
			role: "chat",
			create: true,
		});

		// Wire guest daemon's RemoteShareManager to host ShareManager over an authenticated Ed25519 Duplex stream.
		const guestDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-a2a-guest-"));
		const guestDb = openDb(guestDir);
		const guestBus = new Bus(guestDb, createLogger("error", "bus", () => {}));
		const guestId = generatePeerIdentity();
		const statusEvents: A2ATaskStatusUpdateEvent[] = [];
		const artifactEvents: A2ATaskArtifactUpdateEvent[] = [];
		guestBus.subscribe("pine/remote-share-event", (ev) => {
			const p = ev.payload as Record<string, unknown>;
			if (p?.kind === "a2a_status") statusEvents.push(p.event as A2ATaskStatusUpdateEvent);
			if (p?.kind === "a2a_artifact") artifactEvents.push(p.event as A2ATaskArtifactUpdateEvent);
		});

		const remote = new RemoteShareManager({
			dataDir: guestDir,
			identity: guestId,
			bus: guestBus,
			dial: async () => {
				const [clientStream, serverStream] = duplexPair();
				void (async () => {
					const auth = await authenticateChannel(serverStream, h.pine.peers.identity, (remoteInfo) =>
						h.pine.shares.prepareGuestAuth(remoteInfo),
					);
					const grant = h.pine.shares.commitGuestAuth(auth.meta);
					h.pine.shares.attachGuestChannel(grant, serverStream, auth.reader);
				})().catch(() => {
					if (!serverStream.destroyed) serverStream.destroy();
				});
				return clientStream;
			},
		});

		try {
			const joined = await remote.redeem(inv.link, { displayName: "paul-m5" });
			assert.equal(joined.role, "chat");
			assert.equal(joined.online, true);

			// 1. Discover AgentCard over WebRTC PeerChannel.
			const discovered = await remote.a2aCards(joined.id);
			assert.equal(discovered.cards.length, 1);
			const card: A2AAgentCard = discovered.cards[0];
			assert.equal(card.name, "social");
			assert.equal(card.supportedInterfaces[0].protocolBinding, "PINE_WEBRTC_JSONRPC");
			assert.equal(card.supportedInterfaces[0].protocolVersion, "1.0");

			const single = await remote.a2aCards(joined.id, "social");
			assert.equal(single.card?.name, "social");

			// 2. Blocking `a2a.send` returns completed Task v1.0 with JSON + text Artifact and pushes status/artifact updates.
			const sendRes = await remote.a2aSend(joined.id, {
				agent: "social",
				message: {
					messageId: "msg-1",
					role: "ROLE_USER",
					parts: [{ text: mockMsg([{ text: '{"ok":true,"reel":"ready"}' }], "render reel") }],
				},
			});
			assert.equal(sendRes.task.status.state, "TASK_STATE_COMPLETED");
			assert.equal(sendRes.task.artifacts?.length, 1);
			assert.equal(sendRes.task.artifacts![0].parts[0].text, '{"ok":true,"reel":"ready"}');
			assert.deepEqual(sendRes.task.artifacts![0].parts[1].data, { ok: true, reel: "ready" });
			assert.equal(sendRes.task.metadata?.session, `a2a-${sendRes.task.id}~u`);
			const socialReqs = h.requestsFor("PR reels and release announcements.");
			assert.ok(socialReqs.length > 0, "expected captured request for social");
			assert.deepEqual(h.toolsOffered(socialReqs[0]), [], "A2A defaults to zero tools unless explicitly opted in");

			// Push notifications received over PeerChannel (`a2a.status` and `a2a.artifact`).
			assert.ok(
				statusEvents.some((e) => e.taskId === sendRes.task.id && e.status.state === "TASK_STATE_COMPLETED" && e.final === true),
				"expected final TASK_STATE_COMPLETED push notification",
			);
			assert.ok(
				artifactEvents.some((e) => e.taskId === sendRes.task.id && e.lastChunk === true),
				"expected final a2a.artifact push notification",
			);

			// 3. `a2a.get` returns the task for the creating grant.
			const fetched = await remote.a2aGet(joined.id, sendRes.task.id);
			assert.equal(fetched.id, sendRes.task.id);
			assert.equal(fetched.status.state, "TASK_STATE_COMPLETED");

			// 4. Non-blocking `returnImmediately` + `a2a.cancel` on a slow task.
			const asyncRes = await remote.a2aSend(joined.id, {
				agent: "social",
				message: {
					messageId: "msg-slow",
					role: "ROLE_USER",
					parts: [{ text: mockMsg([{ delay: 10_000, text: "too slow" }], "slow task") }],
				},
				configuration: { returnImmediately: true },
			});
			assert.ok(
				asyncRes.task.status.state === "TASK_STATE_SUBMITTED" || asyncRes.task.status.state === "TASK_STATE_WORKING",
			);
			const canceled = await remote.a2aCancel(joined.id, asyncRes.task.id);
			assert.equal(canceled.status.state, "TASK_STATE_CANCELED");
			const afterCancel = await remote.a2aGet(joined.id, asyncRes.task.id);
			assert.equal(afterCancel.status.state, "TASK_STATE_CANCELED");

			// 5. Loopback-only HTTP control API (`/shares/remote/:id/a2a/*`) on a second guest daemon works when authenticated.
			const guestH = await harness({
				pine: { http: { host: "127.0.0.1", port: 0, token: "guest-loopback-token-002" } },
				agents: {
					guest_main: { persona: "# Guest\n\nGuest peer.\n", agent: {} },
				},
			});
			const guestBase = `http://127.0.0.1:${guestH.pine.http!.port}`;
			guestH.pine.remoteShares.setDialer(async () => {
				const [clientStream, serverStream] = duplexPair();
				void (async () => {
					const auth = await authenticateChannel(serverStream, h.pine.peers.identity, (remoteInfo) =>
						h.pine.shares.prepareGuestAuth(remoteInfo),
					);
					const grant = h.pine.shares.commitGuestAuth(auth.meta);
					h.pine.shares.attachGuestChannel(grant, serverStream, auth.reader);
				})().catch(() => {
					if (!serverStream.destroyed) serverStream.destroy();
				});
				return clientStream;
			});
			const inv2 = h.pine.shares.createInvite("social", "room-1", {
				service: "https://pine.example",
				peerId: h.pine.peers.identity.peerId,
				role: "chat",
			});
			const authHeader = { authorization: "Bearer guest-loopback-token-002", "content-type": "application/json" };
			const redeemHttp = await fetch(`${guestBase}/shares/remote/redeem`, {
				method: "POST",
				headers: authHeader,
				body: JSON.stringify({ link: inv2.link, displayName: "loopback-guest" }),
			});
			assert.equal(redeemHttp.status, 200);
			const redeemedItem = (await redeemHttp.json()) as { id: string };

			const cardHttp = await fetch(`${guestBase}/shares/remote/${redeemedItem.id}/a2a/card`, {
				headers: { authorization: "Bearer guest-loopback-token-002" },
			});
			assert.equal(cardHttp.status, 200);
			const cardBody = (await cardHttp.json()) as { cards: A2AAgentCard[] };
			assert.equal(cardBody.cards.length, 1);
			assert.equal(cardBody.cards[0].name, "social");

			const sendHttp = await fetch(`${guestBase}/shares/remote/${redeemedItem.id}/a2a/send`, {
				method: "POST",
				headers: authHeader,
				body: JSON.stringify({
					agent: "social",
					message: {
						messageId: "http-1",
						role: "ROLE_USER",
						parts: [{ text: mockMsg([{ text: "loopback-ok" }], "loopback test") }],
					},
				}),
			});
			assert.equal(sendHttp.status, 200);
			const sendBody = (await sendHttp.json()) as { task: { id: string; status: { state: string }; artifacts: Array<{ parts: Array<{ text?: string }> }> } };
			assert.equal(sendBody.task.status.state, "TASK_STATE_COMPLETED");
			assert.equal(sendBody.task.artifacts[0].parts[0].text, "loopback-ok");

			const getHttp = await fetch(`${guestBase}/shares/remote/${redeemedItem.id}/a2a/get`, {
				method: "POST",
				headers: authHeader,
				body: JSON.stringify({ id: sendBody.task.id }),
			});
			assert.equal(getHttp.status, 200);
			const getBody = (await getHttp.json()) as { id: string; status: { state: string } };
			assert.equal(getBody.id, sendBody.task.id);
			assert.equal(getBody.status.state, "TASK_STATE_COMPLETED");

			// Direct raw PeerChannel check on `a2a.card` works on a `"viewer"` grant too.
			const viewerInv = h.pine.shares.createInvite("social", "room-1", {
				service: "https://pine.example",
				peerId: h.pine.peers.identity.peerId,
				role: "viewer",
			});
			const viewerDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-a2a-viewer-"));
			const viewerRemote = new RemoteShareManager({
				dataDir: viewerDir,
				identity: generatePeerIdentity(),
				dial: async () => {
					const [c, s] = duplexPair();
					void (async () => {
						const auth = await authenticateChannel(s, h.pine.peers.identity, (ri) => h.pine.shares.prepareGuestAuth(ri));
						const grant = h.pine.shares.commitGuestAuth(auth.meta);
						h.pine.shares.attachGuestChannel(grant, s, auth.reader);
					})().catch(() => {
						if (!s.destroyed) s.destroy();
					});
					return c;
				},
			});
			try {
				const v = await viewerRemote.redeem(viewerInv.link);
				const vCards = await viewerRemote.a2aCards(v.id);
				assert.equal(vCards.cards.length, 1);
				assert.equal(vCards.cards[0].name, "social");
			} finally {
				viewerRemote.stop();
				fs.rmSync(viewerDir, { recursive: true, force: true });
			}
		} finally {
			remote.stop();
			guestDb.close();
			fs.rmSync(guestDir, { recursive: true, force: true });
		}
	});
});
