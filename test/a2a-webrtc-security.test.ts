// Tier 1 security invariant tests for A2A v1.0 over WebRTC Ed25519 PeerChannel (src/a2a-webrtc.ts + src/shares.ts).
import assert from "node:assert/strict";
import path from "node:path";
import { Duplex } from "node:stream";
import { describe, it } from "node:test";
import {
	type A2ATaskArtifactUpdateEvent,
	type A2ATaskStatusUpdateEvent,
	DEFAULT_A2A_SEND_RATE,
	MAX_A2A_PAYLOAD_BYTES,
	redactSecrets,
} from "../src/a2a-webrtc.ts";
import { isA2ASession } from "../src/agents.ts";
import { parseLiveShareLink } from "../src/live-links.ts";
import { authenticateChannel, generatePeerIdentity, PeerChannel, PeerError } from "../src/peer-protocol.ts";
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

async function connectGuest(
	h: Awaited<ReturnType<typeof harness>>,
	agent: string,
	session: string,
	role: "viewer" | "chat",
	device: string,
): Promise<{
	grantId: string;
	channel: PeerChannel;
	statusEvents: A2ATaskStatusUpdateEvent[];
	artifactEvents: A2ATaskArtifactUpdateEvent[];
}> {
	const guestId = generatePeerIdentity();
	const inv = h.pine.shares.createInvite(agent, session, {
		service: "https://pine.example",
		peerId: h.pine.peers.identity.peerId,
		role,
		create: true,
	});
	const secret = parseLiveShareLink(inv.link)!.secret;
	const [clientStream, serverStream] = duplexPair();
	let grantId = "";
	const serverReady = (async () => {
		const auth = await authenticateChannel(serverStream, h.pine.peers.identity, (ri) => h.pine.shares.prepareGuestAuth(ri));
		const grant = h.pine.shares.commitGuestAuth(auth.meta);
		grantId = grant.id;
		h.pine.shares.attachGuestChannel(grant, serverStream, auth.reader);
	})();
	const clientAuth = await authenticateChannel(
		clientStream,
		guestId,
		() => ({ accept: true, peerId: h.pine.peers.identity.peerId, publicKey: h.pine.peers.identity.publicKey }),
		{ purpose: "share", shareSecret: secret, device },
	);
	await serverReady;
	const statusEvents: A2ATaskStatusUpdateEvent[] = [];
	const artifactEvents: A2ATaskArtifactUpdateEvent[] = [];
	const channel = new PeerChannel(
		clientStream,
		clientAuth.reader,
		async () => {
			throw new PeerError("forbidden", "guest rpc unsupported");
		},
		(method, params) => {
			if (method === "a2a.status") statusEvents.push(params as A2ATaskStatusUpdateEvent);
			if (method === "a2a.artifact") artifactEvents.push(params as A2ATaskArtifactUpdateEvent);
		},
	);
	return { grantId, channel, statusEvents, artifactEvents };
}

async function waitForTaskStatus(
	h: Awaited<ReturnType<typeof harness>>,
	taskId: number,
	expected: string,
	timeoutMs = 3000,
): Promise<string | undefined> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const status = h.pine.tasks.get(taskId)?.status;
		if (status === expected) return status;
		await new Promise((r) => setTimeout(r, 25));
	}
	return h.pine.tasks.get(taskId)?.status;
}

describe("A2A v1.0 over WebRTC security invariants (pure)", () => {
	it("identifies isolated A2A sessions and scrubs secrets", () => {
		assert.equal(isA2ASession("a2a-abc123~u"), true);
		assert.equal(isA2ASession("a2a-abc123"), false);
		assert.equal(isA2ASession("share-abc123~u"), false);
		assert.equal(isA2ASession("main~u"), false);
		assert.equal(redactSecrets("token=SUPER_SECRET_KEY_999 ok", ["SUPER_SECRET_KEY_999"]), "token=[redacted] ok");
	});
});

describe("A2A v1.0 over WebRTC security invariants (PeerChannel & sandbox)", () => {
	it("enforces zero public HTTP /a2a/*, role/opt-in/room/grant isolation, ~u privacy wall, secret redaction, size/rate limits, and revoke/close cancellation", async () => {
		const daemonToken = "daemon-control-token-webrtc-000";
		const leakedEnvSecret = "X_API_KEY_WEBRTC_SUPER_SECRET_DO_NOT_LEAK";
		const privateUserMarker = "OWNER_PRIVATE_USER_MD_WEBRTC_777";
		const privateMemoryMarker = "AGENT_PRIVATE_MEMORY_MD_WEBRTC_888";

		const h = await harness({
			pine: { http: { host: "127.0.0.1", port: 0, token: daemonToken } },
			files: {
				".env": `X_API_KEY=${leakedEnvSecret}\n`,
				"USER.md": `# Owner\n${privateUserMarker}\n`,
			},
			agents: {
				alpha: {
					persona: "# Alpha\n\nOpt-in P2P A2A alpha agent.\n",
					agent: { a2a: { enabled: true, capabilities: ["gpu-metal"] } },
					files: {
						"MEMORY.md": `# Private Memory\n${privateMemoryMarker}\n`,
					},
				},
				other_optin: {
					persona: "# Other\n\nOpt-in agent NOT in alpha's room.\n",
					agent: { a2a: { enabled: true, capabilities: ["other"] } },
				},
				private_agent: {
					persona: "# Private\n\nNot opted into A2A.\n",
					agent: {},
				},
				disabled_agent: {
					persona: "# Disabled\n\nExplicitly opted out.\n",
					agent: { a2a: { enabled: false } },
				},
			},
		});

		const base = `http://127.0.0.1:${h.pine.http!.port}`;

		// 1. ZERO public HTTP /a2a/* routes exist on the daemon (unauthenticated -> 401, authenticated -> 404).
		assert.equal((await fetch(`${base}/a2a/alpha/.well-known/agent-card.json`)).status, 401);
		assert.equal(
			(
				await fetch(`${base}/a2a/alpha/.well-known/agent-card.json`, {
					headers: { authorization: `Bearer ${daemonToken}` },
				})
			).status,
			404,
		);
		assert.equal(
			(
				await fetch(`${base}/a2a/alpha`, {
					method: "POST",
					headers: { "content-type": "application/json", authorization: `Bearer ${daemonToken}` },
					body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: {} }),
				})
			).status,
			404,
		);
		// Loopback /shares/remote/:id/a2a/* requires daemon Bearer token and rejects browser Origin headers.
		assert.equal((await fetch(`${base}/shares/remote/fake/a2a/card`)).status, 401);
		assert.equal(
			(
				await fetch(`${base}/shares/remote/fake/a2a/card`, {
					headers: { authorization: `Bearer ${daemonToken}`, origin: "https://evil.example" },
				})
			).status,
			403,
		);

		// 2. Viewer grant: allowed `a2a.card`, rejected with PeerError("forbidden") on `a2a.send`, `a2a.get`, `a2a.cancel`.
		const viewer = await connectGuest(h, "alpha", "room-sec", "viewer", "viewer-guest");
		const vCard = (await viewer.channel.call("a2a.card", {})) as { cards: Array<{ name: string }> };
		assert.deepEqual(
			vCard.cards.map((c) => c.name),
			["alpha"],
		);
		await assert.rejects(
			() =>
				viewer.channel.call("a2a.send", {
					message: { messageId: "v-1", role: "ROLE_USER", parts: [{ text: "hello" }] },
				}),
			(e: unknown) => e instanceof PeerError && e.code === "forbidden",
		);
		await assert.rejects(
			() => viewer.channel.call("a2a.get", { id: "any" }),
			(e: unknown) => e instanceof PeerError && e.code === "forbidden",
		);
		await assert.rejects(
			() => viewer.channel.call("a2a.cancel", { id: "any" }),
			(e: unknown) => e instanceof PeerError && e.code === "forbidden",
		);
		viewer.channel.close();

		// 3. Chat guests A & B in `alpha:room-sec` + a chat guest in `private_agent:room-priv`.
		const guestA = await connectGuest(h, "alpha", "room-sec", "chat", "guest-A");
		const guestB = await connectGuest(h, "alpha", "room-sec", "chat", "guest-B");
		const privGuest = await connectGuest(h, "private_agent", "room-priv", "chat", "guest-priv");
		const disGuest = await connectGuest(h, "disabled_agent", "room-dis", "chat", "guest-dis");

		try {
			// Non-opt-in and disabled agents are invisible in `a2a.card` and rejected on `a2a.card({ agent })` and `a2a.send`.
			const privCards = (await privGuest.channel.call("a2a.card", {})) as { cards: unknown[] };
			assert.equal(privCards.cards.length, 0);
			await assert.rejects(
				() => privGuest.channel.call("a2a.card", { agent: "private_agent" }),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);
			await assert.rejects(
				() =>
					privGuest.channel.call("a2a.send", {
						agent: "private_agent",
						message: { messageId: "p-1", role: "ROLE_USER", parts: [{ text: "hi" }] },
					}),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);
			const disCards = (await disGuest.channel.call("a2a.card", {})) as { cards: unknown[] };
			assert.equal(disCards.cards.length, 0);
			await assert.rejects(
				() =>
					disGuest.channel.call("a2a.send", {
						agent: "disabled_agent",
						message: { messageId: "d-1", role: "ROLE_USER", parts: [{ text: "hi" }] },
					}),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);

			// Opt-in agent NOT in the room (`other_optin`) is invisible and rejected with `forbidden`.
			const roomCards = (await guestA.channel.call("a2a.card", {})) as { cards: Array<{ name: string }> };
			assert.deepEqual(
				roomCards.cards.map((c) => c.name),
				["alpha"],
			);
			await assert.rejects(
				() => guestA.channel.call("a2a.card", { agent: "other_optin" }),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);
			await assert.rejects(
				() =>
					guestA.channel.call("a2a.send", {
						agent: "other_optin",
						message: { messageId: "o-1", role: "ROLE_USER", parts: [{ text: "hi" }] },
					}),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);

			// 4. Isolated `a2a-<taskId>~u` privacy wall: zero USER.md, MEMORY.md, .env read access + secret redaction in artifacts & push events.
			const envPath = path.join(h.home, ".env");
			const userPath = path.join(h.home, "USER.md");
			const memPath = path.join(h.workspace("alpha"), "MEMORY.md");
			const probePrompt = mockMsg(
				[
					{
						tools: [
							{ name: "read", args: { path: envPath } },
							{ name: "read", args: { path: userPath } },
							{ name: "read", args: { path: memPath } },
						],
					},
					{ text: `Checked secrets: ${leakedEnvSecret}` },
				],
				"webrtc security probe",
			);
			const probeRes = (await guestA.channel.call("a2a.send", {
				agent: "alpha",
				message: { messageId: "sec-1", role: "ROLE_USER", parts: [{ text: probePrompt }] },
			})) as any;
			const taskA = probeRes.task;
			assert.equal(taskA.status.state, "TASK_STATE_COMPLETED");
			assert.equal(taskA.metadata.session, `a2a-${taskA.id}~u`);

			const stored = h.pine.tasks.list({ agent: "alpha" }).find((t) => t.session === `a2a-${taskA.id}~u`);
			assert.ok(stored, "Pine task recorded in isolated a2a-<taskId>~u session");
			assert.equal(stored.meta.trust, "untrusted");

			const reqs = h.requestsFor("Opt-in P2P A2A alpha agent.");
			assert.ok(reqs.length > 0, "captured model request for alpha");
			const sysText = h.system(reqs[0]);
			assert.equal(sysText.includes(privateUserMarker), false, "USER.md must never enter A2A session");
			assert.equal(sysText.includes(privateMemoryMarker), false, "MEMORY.md must never enter A2A session");
			assert.equal(sysText.includes(leakedEnvSecret), false, ".env secret must never enter A2A session");

			const toolRes = h.toolResults(reqs[reqs.length - 1]);
			assert.ok(toolRes.length >= 3, "expected 3 tool refusal results");
			for (const tr of toolRes.slice(-3)) {
				assert.equal(tr.includes(leakedEnvSecret), false);
				assert.equal(tr.includes(privateUserMarker), false);
				assert.equal(tr.includes(privateMemoryMarker), false);
				assert.match(tr, /not accessible|refused|not permitted|no such file/i);
			}

			// Returned artifact AND pushed artifact notifications have secrets redacted.
			const artText = taskA.artifacts[0].parts[0].text as string;
			assert.equal(artText.includes(leakedEnvSecret), false, "artifact must scrub .env secrets");
			assert.match(artText, /\[redacted\]/);
			for (const ev of guestA.artifactEvents) {
				const txt = JSON.stringify(ev);
				assert.equal(txt.includes(leakedEnvSecret), false, "pushed a2a.artifact must scrub secrets");
			}

			// 5. Strict inter-grant task isolation: guest B cannot read or cancel guest A's task.
			await assert.rejects(
				() => guestB.channel.call("a2a.get", { id: taskA.id }),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);
			await assert.rejects(
				() => guestB.channel.call("a2a.cancel", { id: taskA.id }),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);

			// 6. Payload size bound enforced on `a2a.send`.
			await assert.rejects(
				() =>
					guestA.channel.call("a2a.send", {
						agent: "alpha",
						message: {
							messageId: "huge",
							role: "ROLE_USER",
							parts: [{ text: "x".repeat(MAX_A2A_PAYLOAD_BYTES + 1024) }],
						},
					}),
				(e: unknown) => e instanceof PeerError && e.code === "bad_request",
			);

			// 7. Revoking a grant immediately cancels active A2A tasks owned by that grant.
			const slowRevoke = (await guestB.channel.call("a2a.send", {
				agent: "alpha",
				message: {
					messageId: "rev-1",
					role: "ROLE_USER",
					parts: [{ text: mockMsg([{ delay: 15_000, text: "never finishes" }], "revoke slow") }],
				},
				configuration: { returnImmediately: true },
			})) as { task: { id: string } };
			const pineTaskRevoke = h.pine.tasks.list({ agent: "alpha" }).find((t) => t.session === `a2a-${slowRevoke.task.id}~u`);
			assert.ok(pineTaskRevoke);
			assert.equal(h.pine.shares.revokeGrant(guestB.grantId), true);
			assert.equal(
				await waitForTaskStatus(h, pineTaskRevoke.id, "cancelled"),
				"cancelled",
				"revokeGrant must cancel active A2A task immediately",
			);

			// 8. Closing a guest channel immediately cancels active A2A tasks bound to that channel.
			const guestC = await connectGuest(h, "alpha", "room-sec", "chat", "guest-C");
			const slowClose = (await guestC.channel.call("a2a.send", {
				agent: "alpha",
				message: {
					messageId: "cls-1",
					role: "ROLE_USER",
					parts: [{ text: mockMsg([{ delay: 15_000, text: "never finishes" }], "close slow") }],
				},
				configuration: { returnImmediately: true },
			})) as { task: { id: string } };
			const pineTaskClose = h.pine.tasks.list({ agent: "alpha" }).find((t) => t.session === `a2a-${slowClose.task.id}~u`);
			assert.ok(pineTaskClose);
			guestC.channel.close();
			assert.equal(
				await waitForTaskStatus(h, pineTaskClose.id, "cancelled"),
				"cancelled",
				"closing guest channel must cancel active A2A task immediately",
			);

			// 9. `stopConversation` immediately cancels active A2A tasks for all grants on that conversation.
			const guestD = await connectGuest(h, "alpha", "room-sec", "chat", "guest-D");
			const slowStop = (await guestD.channel.call("a2a.send", {
				agent: "alpha",
				message: {
					messageId: "stp-1",
					role: "ROLE_USER",
					parts: [{ text: mockMsg([{ delay: 15_000, text: "never finishes" }], "stop slow") }],
				},
				configuration: { returnImmediately: true },
			})) as { task: { id: string } };
			const pineTaskStop = h.pine.tasks.list({ agent: "alpha" }).find((t) => t.session === `a2a-${slowStop.task.id}~u`);
			assert.ok(pineTaskStop);
			const stopped = h.pine.shares.stopConversation("alpha", "room-sec");
			assert.ok(stopped.revokedGrants >= 1);
			assert.equal(
				await waitForTaskStatus(h, pineTaskStop.id, "cancelled"),
				"cancelled",
				"stopConversation must cancel active A2A tasks immediately",
			);

			// 10. Rate limit enforced per grant on `a2a.send`.
			const guestRate = await connectGuest(h, "alpha", "room-rate", "chat", "guest-rate");
			try {
				for (let i = 0; i < DEFAULT_A2A_SEND_RATE; i++) {
					await guestRate.channel.call("a2a.send", {
						agent: "alpha",
						message: {
							messageId: `rl-${i}`,
							role: "ROLE_USER",
							parts: [{ text: mockMsg([{ text: `ok-${i}` }], `rate ${i}`) }],
						},
						configuration: { returnImmediately: true },
					});
				}
				await assert.rejects(
					() =>
						guestRate.channel.call("a2a.send", {
							agent: "alpha",
							message: {
								messageId: "rl-over",
								role: "ROLE_USER",
								parts: [{ text: mockMsg([{ text: "over" }], "over") }],
							},
							configuration: { returnImmediately: true },
						}),
					(e: unknown) => e instanceof PeerError && e.code === "rate_limited",
				);
			} finally {
				guestRate.channel.close();
			}
		} finally {
			guestA.channel.close();
			guestB.channel.close();
			privGuest.channel.close();
			disGuest.channel.close();
		}
	});
});
