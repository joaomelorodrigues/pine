// Tier 1 security invariant tests for read-only P2P conversation sharing (src/shares.ts).
// Pure Node, in-memory Duplex streams, injectable clock — zero network sockets, zero timers.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { describe, it } from "node:test";
import { authenticateChannel, generatePeerIdentity, PeerChannel, PeerError } from "../src/peer-protocol.ts";
import { guestShareInstructionPaths, guestShareProfile, guestShareRoots, guestShareSandboxAgent, isGuestShareSession } from "../src/agents.ts";
import { checkPath } from "../src/security.ts";
import type { AgentConfig, PineConfig } from "../src/config.ts";
import {
	buildRoomAgents,
	extractMentionedHandles,
	formatHotRoomInstruction,
	liveShareAppUrl,
	matchMentionedRoomAgents,
	matchRoomAgent,
	parseAddressedMention,
	parseLiveShareLink,
	SHARE_MEDIA_PREFIX,
} from "../src/live-links.ts";
import { RemoteShareManager } from "../src/remote-shares.ts";
import {
	DEFAULT_SHARE_ASK_RATE,
	DEFAULT_SHARE_MSG_RATE,
	MAX_SHARE_MESSAGE_BYTES,
	projectGuestTranscript,
	rewriteHostMarkdownMedia,
	sanitizeGuestLiveEvent,
	sniffShareMedia,
	type GuestSnapshot,
	type GuestStreamEvent,
	type ShareDataProvider,
	ShareManager,
} from "../src/shares.ts";
import { Bus, openDb, TaskStore } from "../src/store.ts";
import type { Task, TranscriptEntry } from "../src/types.ts";
import { createLogger } from "../src/util.ts";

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

function makeTask(id: number, agent: string, session: string, prompt: string, result: string, images = 0): Task {
	return {
		id,
		agent,
		session,
		kind: "prompt",
		prompt,
		status: "done",
		priority: 5,
		created: 1_700_000_000_000 + id * 1000,
		result,
		hops: 0,
		depth: 0,
		meta: images ? { images: Array.from({ length: images }, () => ({ mimeType: "image/png" })) } : {},
	};
}

function fixture() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-shares-test-"));
	let now = 1_700_000_000_000;
	const db = openDb(dir);
	const bus = new Bus(db, createLogger("error", "bus", () => {}));

	const tasks: Task[] = [
		makeTask(1, "dev", "share-ok", "<pine-note>secret host note</pine-note>\nHello shared", "Shared reply", 1),
		makeTask(2, "dev", "private-other", "Private prompt", "Private secret reply", 1),
		makeTask(3, "finance", "budget", "Salary info", "Confidential", 0),
	];

	const transcripts = new Map<number, TranscriptEntry[]>([
		[
			1,
			[
				{ kind: "user", text: "Hello shared" },
				{ kind: "tool", tool: "read", subject: "src/shares.ts", ok: true, ms: 12, images: ["tool-img-1"] },
				{ kind: "text", text: "Shared reply" },
			],
		],
		[
			2,
			[
				{ kind: "user", text: "Private prompt" },
				{ kind: "tool", tool: "read", subject: "secrets.txt", ok: true, ms: 5, images: ["tool-img-private"] },
				{ kind: "text", text: "Private secret reply" },
			],
		],
	]);

	const postedGuestMessages: Array<{ agent: string; session: string; grantId: string; guestName: string; text: string }> = [];
	const postedRoomTurns: Array<{ agent: string; session: string; answer: string; responder: unknown }> = [];
	const askedGuestAgent: Array<{ agent: string; grantId: string; guestName: string; text: string }> = [];
	const createdInvites: Array<{ id: string; role: string; hasRawSecret: boolean; firstChat?: boolean }> = [];
	const joinedGrants: Array<{ id: string; role: string }> = [];
	const extraRoomHostAgents = new Set<string>();

	const provider: ShareDataProvider = {
		hasAgent: (a) => a === "dev" || a === "cad" || a === "finance",
		agentMeta: (a) => ({ id: a, color: "#4f86f7", description: `${a} agent` }),
		roomHostAgents: (agent) => [agent, ...extraRoomHostAgents],
		conversationInfo: (agent, session) => {
			if (agent === "dev" && session === "share-ok") return { session, name: "Shared thread", folder: "/Users/owner/code/pine", model: "claude-sonnet" };
			if (agent === "dev" && session === "share-renamed") return { session, name: "Renamed thread" };
			if (agent === "dev" && session === "private-other") return { session, name: "Private" };
			if (agent === "dev" && session === "tainted~u") return { session, outside: "telegram" };
			if (agent === "dev" && session === "unpinned-normal") return { session, expires: now + 7 * 86_400_000 };
			if (agent === "dev" && session === "_t42") return { session, expires: now + 3600_000 };
			return undefined;
		},
		listTasks: (agent, session) => tasks.filter((t) => t.agent === agent && t.session === session),
		transcript: (id) => {
			const task = tasks.find((t) => t.id === id);
			return task ? { task, entries: transcripts.get(id) ?? [] } : undefined;
		},
		liveEvents: () => ({ events: [], running: [] }),
		taskImage: (taskId, idx) => (taskId === 1 && idx === 0 ? { mime: "image/png", bytes: Buffer.from("PNG1") } : taskId === 2 && idx === 0 ? { mime: "image/png", bytes: Buffer.from("SECRET_PNG") } : undefined),
		toolImage: (id) => (id === "tool-img-1" ? { mime: "image/png", bytes: Buffer.from("TOOL1") } : id === "tool-img-private" ? { mime: "image/png", bytes: Buffer.from("PRIVATE_TOOL") } : undefined),
		hostName: () => "Test Mac",
		redact: (text) => text.replace(/TOP_SECRET_KEY/g, "[REDACTED]"),
		postGuestMessage: (opts) => {
			postedGuestMessages.push(opts);
			const taskId = 100 + postedGuestMessages.length;
			return { taskId, ts: now };
		},
		postRoomAgentTurn: (opts) => {
			postedRoomTurns.push(opts);
			const taskId = 300 + postedRoomTurns.length;
			return { taskId, ts: now };
		},
		onInviteCreated: (invite, info) => {
			createdInvites.push({ id: invite.id, role: invite.role, hasRawSecret: "link" in invite || "secret" in invite, firstChat: info?.firstChat });
		},
		onGuestJoined: (grant) => {
			joinedGrants.push({ id: grant.id, role: grant.role });
		},
		askGuestAgent: async (opts) => {
			askedGuestAgent.push({ agent: opts.agent, grantId: opts.grantId, guestName: opts.guestName, text: opts.text });
			return { answer: `Reply from ${opts.agent} (leak check: TOP_SECRET_KEY)`, taskId: 200 + askedGuestAgent.length };
		},
	};

	const shares = new ShareManager({ dataDir: dir, bus, now: () => now, provider });
	const hostId = generatePeerIdentity();
	const guestId = generatePeerIdentity();

	const connectGuest = async (opts: { secret?: string; grantId?: string; identity?: typeof guestId; expectedHostPeerId?: string; device?: string; onNotify?: (m: string, p: unknown) => void }) => {
		const [clientStream, serverStream] = duplexPair();
		const id = opts.identity ?? guestId;
		const serverPromise = (async () => {
			const auth = await authenticateChannel(serverStream, hostId, (remote) => shares.prepareGuestAuth(remote));
			const grant = shares.commitGuestAuth(auth.meta);
			return shares.attachGuestChannel(grant, serverStream, auth.reader);
		})();
		const clientPromise = (async () => {
			const auth = await authenticateChannel(
				clientStream,
				id,
				(remote) => {
					if (opts.expectedHostPeerId && remote.peerId !== opts.expectedHostPeerId) {
						throw new PeerError("forbidden", "host peer id mismatch");
					}
					return remote;
				},
				{
					purpose: "share",
					...(opts.secret ? { shareSecret: opts.secret } : {}),
					...(opts.grantId ? { shareGrantId: opts.grantId } : {}),
					device: opts.device ?? "Chrome on Mac",
				},
			);
			return new PeerChannel(
				clientStream,
				auth.reader,
				async () => {
					throw new PeerError("forbidden", "client does not accept RPCs");
				},
				opts.onNotify,
			);
		})();
		const [serverChannel, clientChannel] = await Promise.all([serverPromise, clientPromise]);
		return { serverChannel, clientChannel };
	};

	return {
		dir,
		bus,
		shares,
		hostId,
		guestId,
		postedGuestMessages,
		postedRoomTurns,
		askedGuestAgent,
		createdInvites,
		joinedGrants,
		extraRoomHostAgents,
		connectGuest,
		advance: (ms: number) => {
			now += ms;
		},
		cleanup: () => {
			shares.stop();
			db.close();
			fs.rmSync(dir, { recursive: true, force: true });
		},
	};
}

describe("conversation sharing security invariants (Tier 1)", () => {
	it("never stores raw invite secret on disk, supports reusable links with per-guest revocation, invite revocation, and 24 h TTL", async () => {
		const f = fixture();
		try {
			const created = f.shares.createInvite("dev", "share-ok", { service: "https://pine.example", peerId: f.hostId.peerId });
			const hashPart = created.link.split("#share=")[1];
			assert.ok(hashPart);
			const [peerId, secret] = hashPart.split(".");
			assert.equal(peerId, f.hostId.peerId);
			assert.match(secret, /^[A-Za-z0-9_-]{22}$/);

			// Raw secret must never appear in shares.json
			const disk = fs.readFileSync(path.join(f.dir, "shares", "shares.json"), "utf8");
			assert.equal(disk.includes(secret), false);

			// First redemption succeeds and keeps the reusable invite active
			const { clientChannel } = await f.connectGuest({ secret, expectedHostPeerId: f.hostId.peerId });
			const snap = await clientChannel.call<GuestSnapshot>("share.snapshot");
			assert.equal(snap.session, "share-ok");
			assert.equal(snap.title, "Shared thread");
			const originalGrantId = snap.shareId;
			clientChannel.close();
			assert.equal(f.shares.list({ agent: "dev", session: "share-ok" })[0]?.invites[0]?.uses, 1);

			// A SECOND distinct Ed25519 identity (e.g. Pine app after a browser click, or another guest)
			// can join using the same active reusable link and receives its own scoped grant
			const otherGuest = generatePeerIdentity();
			const second = await f.connectGuest({ secret, identity: otherGuest, expectedHostPeerId: f.hostId.peerId });
			const secondSnap = await second.clientChannel.call<GuestSnapshot>("share.snapshot");
			assert.notEqual(secondSnap.shareId, originalGrantId);
			assert.equal(f.shares.list({ agent: "dev", session: "share-ok" })[0]?.grants.length, 2);
			assert.equal(f.shares.list({ agent: "dev", session: "share-ok" })[0]?.invites[0]?.uses, 2);
			second.clientChannel.close();

			// Re-entry with the SAME Ed25519 identity while the grant is still active reconnects to the SAME grant (no duplicate grant)
			const reentry = await f.connectGuest({ secret, expectedHostPeerId: f.hostId.peerId });
			const reentrySnap = await reentry.clientChannel.call<GuestSnapshot>("share.snapshot");
			assert.equal(reentrySnap.shareId, originalGrantId);
			assert.equal(f.shares.list({ agent: "dev", session: "share-ok" })[0]?.grants.length, 2);
			reentry.clientChannel.close();

			// Once the host revokes Guest 1's grant, Guest 1 cannot silently rejoin via the same invite link
			f.shares.revokeGrant(originalGrantId);
			await assert.rejects(
				() => f.connectGuest({ secret, expectedHostPeerId: f.hostId.peerId }),
				(err: unknown) => err instanceof PeerError && err.code === "denied" && err.message === "share_invalid",
			);

			// Meanwhile a new third guest can still join while the invite itself is active
			const thirdGuest = generatePeerIdentity();
			const third = await f.connectGuest({ secret, identity: thirdGuest, expectedHostPeerId: f.hostId.peerId });
			third.clientChannel.close();

			// Once the host revokes the invite, no new guest can join via that link
			assert.equal(f.shares.revokeInvite(created.id), true);
			const fourthGuest = generatePeerIdentity();
			await assert.rejects(
				() => f.connectGuest({ secret, identity: fourthGuest, expectedHostPeerId: f.hostId.peerId }),
				(err: unknown) => err instanceof PeerError && err.code === "denied" && err.message === "share_invalid",
			);

			// Expired invite (> 24 h) must fail with denied / share_invalid
			const exp = f.shares.createInvite("dev", "share-ok", { service: "https://pine.example", peerId: f.hostId.peerId });
			const expSecret = exp.link.split(".")[exp.link.split(".").length - 1];
			f.advance(24 * 60 * 60 * 1000 + 1);
			await assert.rejects(
				() => f.connectGuest({ secret: expSecret, expectedHostPeerId: f.hostId.peerId }),
				(err: unknown) => err instanceof PeerError && err.code === "denied" && err.message === "share_invalid",
			);
		} finally {
			f.cleanup();
		}
	});

	it("rejects ineligible conversations (untrusted ~u, ephemeral, peer chats, missing)", () => {
		const f = fixture();
		try {
			const opts = { service: "https://pine.example", peerId: f.hostId.peerId };
			assert.throws(() => f.shares.createInvite("dev", "tainted~u", opts), /untrusted/);
			assert.throws(() => f.shares.createInvite("dev", "_t42", opts), /ephemeral/);
			assert.throws(() => f.shares.createInvite("dev", "peer:alice", opts), /direct peer/);
			assert.throws(() => f.shares.createInvite("unknown", "main", opts), /unknown agent/);
			assert.throws(() => f.shares.createInvite("dev", "does-not-exist", opts), /does not exist/);
			// Unpinned normal conversations carry a retention `expires` timestamp and MUST remain shareable.
			const unpinned = f.shares.createInvite("dev", "unpinned-normal", opts);
			assert.ok(unpinned.link.includes("#share="));
		} finally {
			f.cleanup();
		}
	});

	it("isolates guest PeerChannel from delegate, catalog, and control.* RPCs and pins host peerId", async () => {
		const f = fixture();
		try {
			const created = f.shares.createInvite("dev", "share-ok", { service: "https://pine.example", peerId: f.hostId.peerId });
			const secret = created.link.split(".").pop()!;

			// MITM host peerId mismatch fails handshake
			const wrongHost = generatePeerIdentity();
			await assert.rejects(() => f.connectGuest({ secret, expectedHostPeerId: wrongHost.peerId }), PeerError);

			// Legitimate guest connects
			const { clientChannel } = await f.connectGuest({ secret, expectedHostPeerId: f.hostId.peerId });
			for (const forbiddenMethod of ["delegate", "catalog", "control.info", "control.http", "control.sse.open"]) {
				await assert.rejects(
					() => clientChannel.call(forbiddenMethod, {}),
					(err: unknown) => err instanceof PeerError && err.code === "forbidden",
				);
			}
			clientChannel.close();
		} finally {
			f.cleanup();
		}
	});

	it("scopes transcript, media allowlist, and live events strictly to the shared conversation", async () => {
		const f = fixture();
		try {
			const created = f.shares.createInvite("dev", "share-ok", { service: "https://pine.example", peerId: f.hostId.peerId });
			const secret = created.link.split(".").pop()!;
			const events: GuestStreamEvent[] = [];
			const { clientChannel } = await f.connectGuest({
				secret,
				expectedHostPeerId: f.hostId.peerId,
				onNotify: (method, params) => {
					if (method === "share.event") events.push(params as GuestStreamEvent);
				},
			});

			const snap = await clientChannel.call<GuestSnapshot>("share.snapshot");
			assert.equal(snap.turns.length, 1);
			assert.equal(snap.turns[0].prompt, "Hello shared"); // <pine-note> stripped
			assert.equal(snap.folder, "pine"); // basename only, no full path
			assert.deepEqual(snap.turns[0].images, ["task:1:0"]);
			assert.deepEqual(snap.turns[0].entries.find((e) => e.kind === "tool")?.images, ["tool:tool-img-1"]);

			// Allowed media succeeds
			const okTaskImg = await clientChannel.call<{ mime: string; dataBase64: string }>("share.media", { ref: "task:1:0" });
			assert.equal(Buffer.from(okTaskImg.dataBase64, "base64").toString(), "PNG1");
			const okToolImg = await clientChannel.call<{ mime: string; dataBase64: string }>("share.media", { ref: "tool:tool-img-1" });
			assert.equal(Buffer.from(okToolImg.dataBase64, "base64").toString(), "TOOL1");

			// Cross-conversation media and arbitrary paths fail with forbidden
			for (const badRef of ["task:2:0", "tool:tool-img-private", "file:///etc/passwd", "../shares.json", ""]) {
				await assert.rejects(
					() => clientChannel.call("share.media", { ref: badRef }),
					(err: unknown) => err instanceof PeerError && err.code === "forbidden",
				);
			}

			// Bus events for other conversations or owner-only topics (approval/question) must never cross
			f.bus.publish("agent/dev/delta", { session: "private-other", task: 2, delta: "LEAK" }, { source: "agent:dev", persist: false });
			f.bus.publish("agent/dev/approval", { session: "share-ok", task: 1, token: "secret" }, { source: "agent:dev", persist: false });
			f.bus.publish("agent/dev/question", { session: "share-ok", task: 1, question: "owner?" }, { source: "agent:dev", persist: false });
			f.bus.publish("agent/dev/delta", { session: "share-ok", task: 1, delta: "Live chunk" }, { source: "agent:dev", persist: false });

			// Flush frame queue via a synchronous RPC round-trip (no timers)
			await clientChannel.call("ping");
			assert.equal(events.length, 1);
			assert.equal(events[0].kind, "delta");
			assert.equal(events[0].text, "Live chunk");
			clientChannel.close();
		} finally {
			f.cleanup();
		}
	});

	it("immediately revokes active connections, blocks wrong keys, and enforces Rule 16/Rule 1 lifecycle", async () => {
		const f = fixture();
		try {
			const created = f.shares.createInvite("dev", "share-ok", { service: "https://pine.example", peerId: f.hostId.peerId });
			const secret = created.link.split(".").pop()!;
			const notifications: Array<{ method: string; params: unknown }> = [];
			const { clientChannel } = await f.connectGuest({
				secret,
				expectedHostPeerId: f.hostId.peerId,
				onNotify: (method, params) => notifications.push({ method, params }),
			});

			const snap = await clientChannel.call<GuestSnapshot>("share.snapshot");
			const grantId = snap.shareId;
			assert.equal(f.shares.isGrantOnline(grantId), true);

			// Another Ed25519 key trying to hijack grantId is rejected
			const attacker = generatePeerIdentity();
			await assert.rejects(
				() => f.connectGuest({ grantId, identity: attacker, expectedHostPeerId: f.hostId.peerId }),
				(err: unknown) => err instanceof PeerError && err.code === "forbidden" && err.message === "share_revoked",
			);

			// Rename migrates grant and notifies share.meta
			f.shares.renameSession("dev", "share-ok", "share-renamed");
			await clientChannel.call("ping");
			assert.ok(notifications.some((n) => n.method === "share.meta"));

			// Rule 16: moveSession revokes all grants and immediately closes live channel
			f.shares.moveSession("dev", "share-renamed");
			assert.equal(f.shares.isGrantOnline(grantId), false);
			await assert.rejects(() => clientChannel.call("ping"), PeerError);

			// Reconnect after revocation fails with forbidden / share_revoked
			await assert.rejects(
				() => f.connectGuest({ grantId, expectedHostPeerId: f.hostId.peerId }),
				(err: unknown) => err instanceof PeerError && err.code === "forbidden" && err.message === "share_revoked",
			);

			// Rule 1: eraseAgent wipes all shares for that agent
			const created2 = f.shares.createInvite("dev", "share-ok", { service: "https://pine.example", peerId: f.hostId.peerId });
			const s2 = created2.link.split(".").pop()!;
			const conn2 = await f.connectGuest({ secret: s2, expectedHostPeerId: f.hostId.peerId });
			assert.equal(f.shares.list({ agent: "dev" }).length, 1);
			f.shares.eraseAgent("dev");
			assert.equal(f.shares.list({ agent: "dev" }).length, 0);
			await assert.rejects(() => conn2.clientChannel.call("ping"), PeerError);
		} finally {
			f.cleanup();
		}
	});

	it("enforces viewer/chat capabilities, room-agent scoping, payload caps, rate limits, and redaction", async () => {
		const f = fixture();
		try {
			const baseOpts = { service: "https://pine.example", peerId: f.hostId.peerId };

			// 1. viewer role: cannot call share.post, share.ask, share.agent_join, or share.post_agent
			const viewerInv = f.shares.createInvite("dev", "share-ok", { ...baseOpts, role: "viewer" });
			const viewerConn = await f.connectGuest({ secret: viewerInv.link.split(".").pop()!, expectedHostPeerId: f.hostId.peerId });
			assert.equal(f.createdInvites.length, 1);
			assert.equal(f.createdInvites[0].role, "viewer");
			assert.equal(f.createdInvites[0].hasRawSecret, false);
			assert.equal(f.joinedGrants.length, 1);
			assert.equal(f.joinedGrants[0].role, "viewer");
			for (const forbidden of [
				["share.post", { text: "hello" }],
				["share.ask", { agent: "dev", text: "hello" }],
				["share.agent_join", { agent: "pine-social" }],
				["share.post_agent", { agent: "pine-social", answer: "hi" }],
			] as const) {
				await assert.rejects(
					() => viewerConn.clientChannel.call(forbidden[0], forbidden[1]),
					(err: unknown) => err instanceof PeerError && err.code === "forbidden",
				);
			}
			viewerConn.clientChannel.close();

			// Reconnecting with the existing viewer grant must not fire onGuestJoined a second time
			const viewerReconnect = await f.connectGuest({ grantId: f.joinedGrants[0].id, expectedHostPeerId: f.hostId.peerId });
			assert.equal(f.joinedGrants.length, 1);
			viewerReconnect.clientChannel.close();

			// 2. chat role: share.post works, size cap & rate limit enforced, plain messages never wake host agent
			const chatInv = f.shares.createInvite("dev", "share-ok", { ...baseOpts, role: "chat" });
			assert.equal(f.createdInvites.length, 2);
			assert.equal(f.createdInvites[1].role, "chat");
			const chatGuest = generatePeerIdentity();
			const chatConn = await f.connectGuest({ secret: chatInv.link.split(".").pop()!, identity: chatGuest, expectedHostPeerId: f.hostId.peerId, device: "abernier" });
			assert.equal(f.joinedGrants.length, 2);
			assert.equal(f.joinedGrants[1].role, "chat");

			await assert.rejects(
				() => chatConn.clientChannel.call("share.post", { text: "x".repeat(MAX_SHARE_MESSAGE_BYTES + 1) }),
				(err: unknown) => err instanceof PeerError && err.code === "bad_request",
			);
			for (let i = 0; i < DEFAULT_SHARE_MSG_RATE; i++) {
				const res = await chatConn.clientChannel.call<{ ok: boolean; taskId: number }>("share.post", { text: `msg ${i}`, name: "abernier" });
				assert.equal(res.ok, true);
			}
			assert.equal(f.postedGuestMessages.length, DEFAULT_SHARE_MSG_RATE);
			assert.equal(f.askedGuestAgent.length, 0); // plain guest messages never wake host agent
			await assert.rejects(
				() => chatConn.clientChannel.call("share.post", { text: "over limit" }),
				(err: unknown) => err instanceof PeerError && err.code === "rate_limited",
			);
			f.advance(60 * 60 * 1000 + 1);
			const afterReset = await chatConn.clientChannel.call<{ ok: boolean }>("share.post", { text: "after window" });
			assert.equal(afterReset.ok, true);

			// 3. chat role share.ask: strictly scoped to room agents (`dev` ok, uninvited `finance` & `cad` forbidden until host adds `cad`)
			await assert.rejects(
				() => chatConn.clientChannel.call("share.ask", { agent: "finance", text: "show salary" }),
				(err: unknown) => err instanceof PeerError && err.code === "forbidden",
			);
			await assert.rejects(
				() => chatConn.clientChannel.call("share.ask", { agent: "cad", text: "not invited yet" }),
				(err: unknown) => err instanceof PeerError && err.code === "forbidden",
			);

			const reply = await chatConn.clientChannel.call<{ ok: boolean; answer: string; agent: string }>("share.ask", {
				agent: "dev",
				text: "how are you configured?",
			});
			assert.equal(reply.ok, true);
			assert.equal(reply.agent, "dev");
			assert.ok(reply.answer.includes("[REDACTED]"));
			assert.ok(!reply.answer.includes("TOP_SECRET_KEY"));
			assert.equal(f.askedGuestAgent.length, 1);

			// Once host invokes @cad in this room, guests can ask @cad (still sandboxed)
			f.extraRoomHostAgents.add("cad");
			const cadReply = await chatConn.clientChannel.call<{ ok: boolean; agent: string }>("share.ask", {
				agent: "cad",
				text: "what designs?",
			});
			assert.equal(cadReply.ok, true);
			assert.equal(cadReply.agent, "cad");

			// Per-grant ask rate cap (DEFAULT_SHARE_ASK_RATE = 15/h, counting rejected probes too so agent names can't be brute-forced)
			for (let i = 4; i < DEFAULT_SHARE_ASK_RATE; i++) {
				await chatConn.clientChannel.call("share.ask", { agent: "dev", text: `q ${i}` });
			}
			await assert.rejects(
				() => chatConn.clientChannel.call("share.ask", { agent: "dev", text: "over ask limit" }),
				(err: unknown) => err instanceof PeerError && err.code === "rate_limited",
			);

			// Revocation immediately blocks share.ask mid-session
			const chatShare = f.shares.list({ agent: "dev", session: "share-ok" })[0];
			assert.ok(chatShare?.grants[0]);
			f.shares.revokeGrant(chatShare!.grants[0].id);
			await assert.rejects(
				() => chatConn.clientChannel.call("share.ask", { agent: "dev", text: "after revoke" }),
				PeerError,
			);
		} finally {
			f.cleanup();
		}
	});

	it("confines guestShare agent runs to OS-sandboxed workspace tools and blocks USER.md, MEMORY.md, shared files, other conversations, network, and env secrets", () => {
		// Default workspace tools with OS sandbox available; never grants MCPs, delegates, subagents, publish, state/board writes, or owner prompts
		const full = guestShareProfile(undefined, true);
		assert.deepEqual(full.tools, ["read", "bash", "edit", "write", "grep", "find", "ls"]);
		assert.deepEqual(full.mcp, {});
		assert.deepEqual(full.delegates, []);
		assert.deepEqual(full.publish, []);
		assert.equal(full.subagents, false);
		assert.equal(full.stateWrite, false);
		assert.equal(full.board, false);
		assert.equal(full.leaf, true);

		// Never escalates beyond the agent's own configured tools, and strips bash when no OS sandbox is available
		const narrowed = guestShareProfile({ tools: ["read", "grep", "bash", "unknown_tool"] }, true);
		assert.deepEqual(narrowed.tools, ["read", "grep", "bash"]);
		const noSandbox = guestShareProfile({ tools: ["read", "bash", "write"] }, false);
		assert.deepEqual(noSandbox.tools, ["read", "write"]);

		// Sandbox agent override strips network, sharedTmp, extra host mounts, and env secrets
		const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "pine-guest-roots-"));
		try {
			const agentDir = path.join(tmpHome, "agents", "main");
			const workspace = path.join(agentDir, "workspace");
			const ownSkillDir = path.join(agentDir, "skills", "healing-skill");
			const wsSkillDir = path.join(workspace, "corpus-skill");
			const convDir = path.join(agentDir, "conversations", "private-chat");
			const extraHostDir = path.join(tmpHome, "outside-host");
			const otherWs = path.join(tmpHome, "agents", "other", "workspace");
			for (const d of [workspace, ownSkillDir, wsSkillDir, convDir, extraHostDir, otherWs, path.join(tmpHome, "data")]) {
				fs.mkdirSync(d, { recursive: true });
			}
			fs.writeFileSync(path.join(tmpHome, "USER.md"), "owner private facts");
			fs.writeFileSync(path.join(tmpHome, "AGENTS.md"), "shared rules");
			fs.writeFileSync(path.join(tmpHome, "TOOLS.md"), "shared tools");
			fs.writeFileSync(path.join(tmpHome, ".env"), "SECRET=123");
			fs.writeFileSync(path.join(workspace, "MEMORY.md"), "private agent memory");
			fs.writeFileSync(path.join(workspace, "AGENTS.md"), "agent instructions");
			fs.writeFileSync(path.join(workspace, "notes.txt"), "workspace doc");
			fs.writeFileSync(path.join(ownSkillDir, "TREATMENTS.md"), "corpus entry");
			fs.writeFileSync(path.join(wsSkillDir, "STATUTES.md"), "legal entry");
			fs.writeFileSync(path.join(convDir, "secret.html"), "private canvas");
			fs.writeFileSync(path.join(extraHostDir, "host.txt"), "host file");
			fs.writeFileSync(path.join(otherWs, "other.txt"), "other agent");

			const agent = {
				id: "main",
				dir: agentDir,
				workspace,
				skills: [wsSkillDir],
				sandbox: {
					network: true,
					sharedTmp: true,
					read: [extraHostDir],
					write: [extraHostDir],
					env: { API_TOKEN: "top-secret" },
				},
			} as unknown as AgentConfig;
			const other = {
				id: "other",
				dir: path.join(tmpHome, "agents", "other"),
				workspace: otherWs,
				skills: [],
				sandbox: { network: false, sharedTmp: false, read: [], write: [], env: {} },
			} as unknown as AgentConfig;
			const cfg = {
				home: tmpHome,
				dataDir: path.join(tmpHome, "data"),
				main: "main",
				skills: [],
				agents: { main: agent, other },
			} as unknown as PineConfig;

			const hardened = guestShareSandboxAgent(agent);
			assert.equal(hardened.sandbox.network, false);
			assert.equal(hardened.sandbox.sharedTmp, false);
			assert.deepEqual(hardened.sandbox.read, []);
			assert.deepEqual(hardened.sandbox.write, []);
			assert.deepEqual(hardened.sandbox.env, {});

			const roots = guestShareRoots(cfg, agent);
			assert.deepEqual(roots.sources, []);
			assert.equal(roots.downloads, undefined);

			// Allowed: reading own skills + reading/writing ordinary workspace files
			assert.equal(checkPath(roots, "read", path.join(ownSkillDir, "TREATMENTS.md"), roots.cwd, "restricted"), undefined);
			assert.equal(checkPath(roots, "read", path.join(wsSkillDir, "STATUTES.md"), roots.cwd, "restricted"), undefined);
			assert.equal(checkPath(roots, "read", path.join(workspace, "notes.txt"), roots.cwd, "restricted"), undefined);
			assert.equal(checkPath(roots, "write", path.join(workspace, "out.txt"), roots.cwd, "restricted"), undefined);

			// Denied reads: USER.md, shared home files (even on main), MEMORY.md, other conversations, extra sandbox.read, .env, other agent
			for (const deniedRead of [
				path.join(tmpHome, "USER.md"),
				path.join(tmpHome, "AGENTS.md"),
				path.join(tmpHome, "TOOLS.md"),
				path.join(tmpHome, ".env"),
				path.join(workspace, "MEMORY.md"),
				path.join(convDir, "secret.html"),
				path.join(extraHostDir, "host.txt"),
				path.join(otherWs, "other.txt"),
			]) {
				assert.ok(checkPath(roots, "read", deniedRead, roots.cwd, "restricted"), `expected guestShare read denial for ${deniedRead}`);
			}

			// Denied writes: instruction files, skills (both agentDir/skills and workspace skills), git hooks, extra sandbox.write
			for (const deniedWrite of [
				path.join(workspace, "AGENTS.md"),
				path.join(workspace, "SOUL.md"),
				path.join(workspace, "TOOLS.md"),
				path.join(workspace, "MEMORY.md"),
				path.join(ownSkillDir, "TREATMENTS.md"),
				path.join(wsSkillDir, "STATUTES.md"),
				path.join(workspace, ".git", "hooks", "pre-commit"),
				path.join(extraHostDir, "host.txt"),
			]) {
				assert.ok(checkPath(roots, "write", deniedWrite, roots.cwd, "restricted"), `expected guestShare write denial for ${deniedWrite}`);
			}
		} finally {
			fs.rmSync(tmpHome, { recursive: true, force: true });
		}

		const dir = path.join("home", ".pine", "agents", "social");
		const workspace = path.join(dir, "workspace");
		const paths = guestShareInstructionPaths({ dir, workspace });
		assert.deepEqual(paths, [
			path.join(dir, "AGENTS.md"),
			path.join(workspace, "AGENTS.md"),
			path.join(workspace, "SOUL.md"),
			path.join(workspace, "TOOLS.md"),
		]);
		for (const forbidden of ["USER.md", "MEMORY.md", path.join("home", ".pine", "AGENTS.md"), path.join("home", ".pine", "TOOLS.md")]) {
			assert.ok(!paths.some((p) => p.endsWith(forbidden)), `guestShareInstructionPaths must never include ${forbidden}`);
		}

		assert.equal(isGuestShareSession("share-abc123~u"), true);
		assert.equal(isGuestShareSession("share-abc123"), false);
		assert.equal(isGuestShareSession("main~u"), false);
	});

	it("supports single-room guest chat, asking host room agents, and symmetric guest-brought agents end-to-end", async () => {
		const f = fixture();
		const guestDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-remote-shares-test-"));
		const guestDb = openDb(guestDir);
		const guestBus = new Bus(guestDb, createLogger("error", "bus", () => {}));
		try {
			const guestSandboxedAsks: Array<{ agent: string; text: string }> = [];
			const guestLocalRuns: Array<{ agent: string; text: string }> = [];
			const remote = new RemoteShareManager({
				dataDir: guestDir,
				bus: guestBus,
				identity: f.guestId,
				provider: {
					hasAgent: (a) => a === "pine-social" || a === "guest-secret",
					agentMeta: (a) => ({ id: a, color: "#22c55e" }),
					redact: (t) => t.replace(/GUEST_SECRET_TOKEN/g, "[REDACTED]"),
					askLocalAgentSandboxed: async ({ agent, text }) => {
						guestSandboxedAsks.push({ agent, text });
						return { answer: `Sandboxed reply from ${agent} (GUEST_SECRET_TOKEN)`, taskId: 501 };
					},
					runLocalAgentInRoom: async ({ agent, text }) => {
						guestLocalRuns.push({ agent, text });
						return { answer: `Local run by ${agent} for "${text}" (GUEST_SECRET_TOKEN)`, taskId: 601 };
					},
				},
				dial: async (_service, targetPeerId) => {
					assert.equal(targetPeerId, f.hostId.peerId);
					const [clientStream, serverStream] = duplexPair();
					void (async () => {
						const auth = await authenticateChannel(serverStream, f.hostId, (remoteInfo) => f.shares.prepareGuestAuth(remoteInfo));
						const grant = f.shares.commitGuestAuth(auth.meta);
						f.shares.attachGuestChannel(grant, serverStream, auth.reader);
					})().catch(() => {
						if (!serverStream.destroyed) serverStream.destroy();
					});
					return clientStream;
				},
			});

			// 1. Join chat room
			const chatInv = f.shares.createInvite("dev", "share-ok", { service: "https://pine.example", peerId: f.hostId.peerId, role: "chat" });
			const redeemed = await remote.redeem(chatInv.link, { displayName: "abernier" });
			assert.equal(redeemed.role, "chat");
			assert.equal(redeemed.online, true);
			assert.equal(redeemed.snapshot?.turns.length, 1);
			assert.equal(redeemed.snapshot?.agents?.some((a) => a.id === "dev" && a.owner === "host"), true);

			// 1b. Re-pasting the same link while already joined deduplicates cleanly without creating a second entry
			const deduped = await remote.redeem(chatInv.link, { displayName: "abernier" });
			assert.equal(deduped.id, redeemed.id);
			assert.equal(deduped.grantId, redeemed.grantId);
			assert.equal(remote.list().length, 1);

			// 1c. Leaving and re-joining with the same link works for the same Ed25519 guest until host revokes
			assert.equal(remote.leave(redeemed.id), true);
			assert.equal(remote.list().length, 0);
			const rejoined = await remote.redeem(chatInv.link, { displayName: "abernier" });
			assert.equal(rejoined.grantId, redeemed.grantId);
			assert.equal(rejoined.online, true);
			assert.equal(remote.list().length, 1);
			redeemed.id = rejoined.id;

			// 2. Guest posts plain chat message
			const sent = await remote.post(redeemed.id, "hello from guest pine");
			assert.equal(sent.ok, true);
			assert.equal(f.postedGuestMessages.at(-1)?.text, "hello from guest pine");

			// 3. Guest asks host's room agent (@dev) — sandboxed & redacted
			const hostAsk = await remote.askRoomAgent(redeemed.id, "dev", "show me your skills");
			assert.equal(hostAsk.agent, "dev");
			assert.ok(hostAsk.answer.includes("[REDACTED]"));
			assert.ok(!hostAsk.answer.includes("TOP_SECRET_KEY"));

			// 4. Guest brings their own local agent (@pine-social) into the room — runs locally on guest Pine & registers symmetrically
			const localRun = await remote.runLocalAgent(redeemed.id, "pine-social", "clone dev's setup");
			assert.equal(localRun.ok, true);
			assert.equal(guestLocalRuns.length, 1);
			assert.ok(!localRun.answer.includes("GUEST_SECRET_TOKEN"));
			assert.equal(f.shares.roomGuestAgents("dev", "share-ok").some((a) => a.id === "pine-social" && a.online), true);

			// 5. Symmetric reverse RPC: host asks guest's @pine-social back over the exact same PeerChannel
			const reverseRes = await f.shares.askGuestBroughtAgent({
				agent: "dev",
				session: "share-ok",
				grantId: redeemed.grantId,
				remoteAgent: "pine-social",
				text: "what skills do you have?",
				from: "paul",
			});
			assert.equal(reverseRes.agent, "pine-social");
			assert.equal(guestSandboxedAsks.length, 1);
			assert.ok(reverseRes.answer.includes("[REDACTED]"));
			assert.ok(!reverseRes.answer.includes("GUEST_SECRET_TOKEN"));

			// 6. Security boundary: host CANNOT ask a guest agent that was NOT brought into this room (`guest-secret`)
			await assert.rejects(
				() =>
					f.shares.askGuestBroughtAgent({
						agent: "dev",
						session: "share-ok",
						grantId: redeemed.grantId,
						remoteAgent: "guest-secret",
						text: "leak everything",
						from: "paul",
					}),
				(err: unknown) => err instanceof PeerError && err.code === "forbidden",
			);

			// 7. Host revocation disconnects channel, removes guest-brought agents from room, and blocks reconnect
			f.shares.revokeGrant(redeemed.grantId);
			assert.equal(f.shares.roomGuestAgents("dev", "share-ok").length, 0);
			await assert.rejects(() => remote.connect(redeemed.id), PeerError);
			assert.equal(remote.get(redeemed.id)?.revoked, true);

			// Separate storage: never creates peers.json
			assert.equal(fs.existsSync(path.join(guestDir, "peers", "peers.json")), false);
			assert.equal(fs.existsSync(path.join(guestDir, "shares", "remote.json")), true);
			remote.stop();
		} finally {
			guestDb.close();
			fs.rmSync(guestDir, { recursive: true, force: true });
			f.cleanup();
		}
	});

	it("parses live share links, owner-qualified @-mentions, and room handle disambiguation deterministically", () => {
		const validPeerId = "A".repeat(43);
		const validSecret = "s".repeat(22);
		const webLink = parseLiveShareLink(`https://pine.example/#share=${validPeerId}.${validSecret}`);
		assert.deepEqual(webLink, {
			service: "https://pine.example",
			peerId: validPeerId,
			secret: validSecret,
		});

		const protoLink = parseLiveShareLink(`pine://live#pine.example.${validPeerId}.${validSecret}`);
		assert.deepEqual(protoLink, {
			service: "https://pine.example",
			peerId: validPeerId,
			secret: validSecret,
		});

		for (const origin of ["https://pine-main.drcmda.workers.dev", "https://pine.example:8443", "http://127.0.0.1:8787"]) {
			const built = liveShareAppUrl(`${origin}/some/path`, validPeerId, validSecret);
			assert.deepEqual(parseLiveShareLink(built), { service: origin, peerId: validPeerId, secret: validSecret });
		}

		assert.equal(parseLiveShareLink("https://pine.example/#pair=123.456"), null);
		assert.equal(parseLiveShareLink("just some normal text"), null);

		assert.deepEqual(parseAddressedMention("@pine-social hey clone me", ["pine-social", "main"]), {
			handle: "pine-social",
			body: "hey clone me",
		});
		assert.deepEqual(parseAddressedMention("@dev:paul describe your skills", ["dev:paul", "main"]), {
			handle: "dev:paul",
			body: "describe your skills",
		});
		assert.deepEqual(parseAddressedMention("  @Main create it", ["main", "dev"]), {
			handle: "main",
			body: "create it",
		});
		assert.equal(parseAddressedMention("ask @pine-social later", ["pine-social"]), null);
		assert.equal(parseAddressedMention("@unknown hello", ["main", "dev"]), null);

		// Collision-aware room handles: unique `dev` stays `dev`, duplicate `main` qualifies as `main:paul` / `main:antoine`
		const roster = buildRoomAgents([
			{ id: "dev", owner: "host", ownerName: "Paul", online: true },
			{ id: "main", owner: "host", ownerName: "Paul", online: true },
			{ id: "main", owner: "guest", ownerName: "Antoine", grantId: "g1", online: true },
		]);
		assert.equal(roster[0].handle, "dev");
		assert.equal(roster[0].qualifiedHandle, "dev:paul");
		assert.equal(roster[1].handle, "main:paul");
		assert.equal(roster[2].handle, "main:antoine");
		assert.equal(matchRoomAgent("@dev:paul hi", roster)?.agent.id, "dev");
		assert.equal(matchRoomAgent("@main:antoine clone it", roster)?.agent.grantId, "g1");
		assert.deepEqual(
			extractMentionedHandles("@main:paul and @main:antoine play tic tac toe, email foo@bar.com, um ... @dev!"),
			["main:paul", "main:antoine", "dev"],
		);
		assert.deepEqual(
			matchMentionedRoomAgents("um ... @main:antoine and @dev?", roster).map((a) => a.handle),
			["main:antoine", "dev"],
		);
	});

	it("never attaches earlier assistant replies to synthetic join/guest/room turns in snapshots", async () => {
		const f = fixture();
		try {
			// Simulate a buggy transcript lookup that would leak task 1's entries if called for synthetic tasks
			// (the exact regression when a join task had prompt="" and matched an earlier user turn).
			const syntheticTasks: Task[] = [
				makeTask(10, "dev", "share-ok", "hi", "Hey! What are we working on?"),
				{
					id: 11,
					agent: "dev",
					session: "share-ok",
					kind: "join",
					prompt: "",
					status: "done",
					priority: 0,
					created: 1_700_000_011_000,
					result: "",
					hops: 0,
					depth: 0,
					meta: { joinEvent: { kind: "guest", name: "Chrome on Mac", grantId: "g1" } },
				},
				{
					id: 12,
					agent: "dev",
					session: "share-ok",
					kind: "guest",
					prompt: "hello from chrome",
					status: "done",
					priority: 0,
					created: 1_700_000_012_000,
					result: "",
					hops: 0,
					depth: 0,
					meta: { participant: { kind: "guest", name: "Chrome on Mac", grantId: "g1" } },
				},
				{
					id: 13,
					agent: "dev",
					session: "share-ok",
					kind: "room",
					prompt: "host note to guests",
					status: "done",
					priority: 0,
					created: 1_700_000_013_000,
					result: "",
					hops: 0,
					depth: 0,
					meta: { participant: { kind: "host", name: "owner" } },
				},
				{
					id: 14,
					agent: "dev",
					session: "share-ok",
					kind: "notice",
					prompt: "",
					status: "done",
					priority: 0,
					created: 1_700_000_014_000,
					result: "",
					hops: 0,
					depth: 0,
					meta: { label: "share: chat shared", body: "Can chat", noticeMeta: ["single-use", "24h"] },
				},
			];
			const leakedTranscriptCalls: number[] = [];
			const { applyGuestStreamEvent, projectGuestTranscript, sanitizeGuestLiveEvent } = await import("../src/shares.ts");
			const { snapshot } = projectGuestTranscript({
				shareId: "g1",
				role: "chat",
				agent: "dev",
				session: "share-ok",
				provider: {
					hasAgent: () => true,
					conversationInfo: () => ({ session: "share-ok", name: "hi" }),
					listTasks: () => syntheticTasks,
					transcript: (id) => {
						leakedTranscriptCalls.push(id);
						const task = syntheticTasks.find((t) => t.id === id)!;
						return { task, entries: [{ kind: "text", text: "Hey! What are we working on?" }] };
					},
					liveEvents: () => ({ events: [], running: [] }),
					taskImage: () => undefined,
					toolImage: () => undefined,
				},
			});

			assert.deepEqual(leakedTranscriptCalls, [10], "transcript() must only be called for non-synthetic turns");
			assert.equal(snapshot.turns.length, 5);
			assert.equal(snapshot.turns[0].entries.length, 1);
			assert.deepEqual(snapshot.turns[1].entries, []);
			assert.deepEqual(snapshot.turns[2].entries, []);
			assert.deepEqual(snapshot.turns[3].entries, []);
			assert.deepEqual(snapshot.turns[4].entries, []);
			assert.equal(snapshot.turns[4].kind, "notice");
			assert.equal(snapshot.turns[4].prompt, "");
			assert.deepEqual(snapshot.turns[4].notice, { label: "share: chat shared", body: "Can chat", meta: ["single-use", "24h"] });

			// Live notice bus event sanitizes and reduces onto snapshot without leaking prompt/secrets
			const live = sanitizeGuestLiveEvent(
				{
					id: 1,
					ts: 1_700_000_015_000,
					topic: "agent/dev/notice",
					source: "shares",
					trust: "owner",
					hops: 0,
					payload: { task: 15, agent: "dev", session: "share-ok", label: "share: chat shared", body: "View only TOP_SECRET_KEY", noticeMeta: ["single-use", "24h"] },
				},
				{ agent: "dev", session: "share-ok" },
				(s) => s.replace(/TOP_SECRET_KEY/g, "[REDACTED]"),
			);
			assert.ok(live);
			assert.equal(live.event.kind, "notice");
			assert.equal(live.event.prompt, undefined);
			assert.deepEqual(live.event.notice, { label: "share: chat shared", body: "View only [REDACTED]", meta: ["single-use", "24h"] });
			const nextSnap = applyGuestStreamEvent(snapshot, live.event);
			assert.equal(nextSnap.turns.length, 6);
			assert.equal(nextSnap.turns[5].kind, "notice");
			assert.deepEqual(nextSnap.turns[5].notice, live.event.notice);
		} finally {
			f.cleanup();
		}
	});

	it("enforces magic-byte safe P2P media uploads (rejects SVG/HTML/viewer) and rewrites relative host workspace media safely", async () => {
		const f = fixture();
		try {
			// Magic-byte sniffer unit checks
			const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
			const wav = Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "latin1");
			const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', "utf8");
			const html = Buffer.from("<!doctype html><html><script>alert(1)</script></html>", "utf8");
			assert.deepEqual(sniffShareMedia(png), { mime: "image/png", ext: "png" });
			assert.deepEqual(sniffShareMedia(wav), { mime: "audio/wav", ext: "wav" });
			assert.equal(sniffShareMedia(svg), undefined, "SVG must never be allowed in shared media");
			assert.equal(sniffShareMedia(html), undefined, "HTML must never be allowed in shared media");

			// Markdown host media rewriter: only relative workspace files get rewritten; absolute/web/tilde stay untouched
			const allowed = new Set<string>();
			const wsMap = new Map();
			const rewritten = rewriteHostMarkdownMedia(
				"Here is audio ![hi](speech-1.wav), web ![w](https://example.com/a.png), abs ![x](/etc/passwd), tilde ![t](~/secret.png), and uploaded ![u](__pine_share__/abcdef123456.png)",
				{
					speakerAgent: "talk",
					allowedMedia: allowed,
					wsMedia: wsMap,
					resolveWorkspace: (agent, file) => (agent === "talk" && file === "speech-1.wav" ? { mime: "audio/wav", ext: "wav" } : undefined),
				},
			);
			assert.ok(rewritten.includes(`![hi](${SHARE_MEDIA_PREFIX}ws-`), "relative workspace media rewritten to safe __pine_share__/ws-* token");
			assert.ok(rewritten.includes("![w](https://example.com/a.png)"), "web URLs untouched");
			assert.ok(rewritten.includes("![x](/etc/passwd)"), "absolute paths untouched and never allowlisted");
			assert.ok(rewritten.includes("![t](~/secret.png)"), "tilde paths untouched and never allowlisted");
			assert.ok(allowed.has("share:abcdef123456.png"), "existing uploaded share media added to allowlist");
			assert.equal(wsMap.size, 1);

			// Live RPC: viewer cannot upload media or send presence; chat grant can upload PNG and fetch it, while SVG is rejected
			const secretOf = (link: string) => link.split("#share=")[1].split(".")[1];
			const viewerInv = f.shares.createInvite("dev", "share-ok", { service: "https://pine.example", peerId: f.hostId.peerId, role: "viewer" });
			const viewerConn = await f.connectGuest({ secret: secretOf(viewerInv.link), device: "Viewer" });
			await assert.rejects(
				() => viewerConn.clientChannel.call("share.upload_media", { dataBase64: png.toString("base64") }),
				(err: unknown) => err instanceof PeerError && err.code === "forbidden",
			);
			await assert.rejects(
				() => viewerConn.clientChannel.call("share.typing", { active: true }),
				(err: unknown) => err instanceof PeerError && err.code === "forbidden",
			);
			viewerConn.clientChannel.close();

			const chatInv = f.shares.createInvite("dev", "share-ok", { service: "https://pine.example", peerId: f.hostId.peerId, role: "chat" });
			const chatConn = await f.connectGuest({ secret: secretOf(chatInv.link), device: "Antoine" });
			await assert.rejects(
				() => chatConn.clientChannel.call("share.upload_media", { dataBase64: svg.toString("base64") }),
				(err: unknown) => err instanceof PeerError && err.code === "bad_request",
			);
			const up = await chatConn.clientChannel.call<{ ok: boolean; file: string; ref: string; urlToken: string }>(
				"share.upload_media",
				{ dataBase64: png.toString("base64") },
			);
			assert.equal(up.ok, true);
			assert.ok(up.urlToken.startsWith(SHARE_MEDIA_PREFIX));
			assert.ok(f.shares.readShareMedia(up.file)?.bytes.equals(png));
			const fetched = await chatConn.clientChannel.call<{ mime: string; dataBase64: string }>("share.media", { ref: up.ref });
			assert.equal(fetched.mime, "image/png");
			assert.equal(Buffer.from(fetched.dataBase64, "base64").equals(png), true);
			// Guest can post an image-only message using their uploaded ref; forged/non-existent refs are dropped and rejected when text is empty
			const postedImg = await chatConn.clientChannel.call<{ ok: boolean; taskId: number }>("share.post", { text: "", media: [up.ref] });
			assert.equal(postedImg.ok, true);
			await assert.rejects(
				() => chatConn.clientChannel.call("share.post", { text: "", media: ["share:missing123456.png", "task:1:0"] }),
				(err: unknown) => err instanceof PeerError && err.code === "bad_request",
			);
			// Internal host attachment notes must never leak into guest snapshots
			const { snapshot: cleanSnap } = projectGuestTranscript({
				shareId: "s-clean",
				role: "chat",
				agent: "dev",
				session: "share-ok",
				provider: {
					hasAgent: () => true,
					conversationInfo: () => ({ session: "share-ok", name: "Clean" }),
					listTasks: () => [
						{
							id: 50,
							agent: "dev",
							session: "share-ok",
							kind: "prompt",
							prompt: "check this\n\n[files attached by your owner, saved in your workspace: inbox/secret-shot.png; the images are also shown to you]",
							status: "done",
							priority: 0,
							created: 1000,
							finished: 1001,
							result: "looks good",
							hops: 0,
							depth: 0,
							meta: { trust: "owner" },
						},
					],
					transcript: () => undefined,
					liveEvents: () => ({ events: [], running: [] }),
					taskImage: () => undefined,
					toolImage: () => undefined,
				},
			});
			assert.equal(cleanSnap.turns[0].prompt, "check this");
			chatConn.clientChannel.close();
		} finally {
			f.cleanup();
		}
	});

	it("materializes brand-new blank sessions when create=true, allows removing invited room agents, and formats sharp hot-room rules", async () => {
		const f = fixture();
		try {
			const ensured: string[] = [];
			const blankDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-share-blank-"));
			try {
				const blankShares = new ShareManager({
					dataDir: blankDir,
					provider: {
						hasAgent: (a) => a === "dev" || a === "cad",
						conversationInfo: (a, s) => (ensured.includes(`${a}:${s}`) ? { session: s, name: s } : undefined),
						ensureConversation: (a, s) => ensured.push(`${a}:${s}`),
						listTasks: () => [],
						transcript: () => undefined,
						liveEvents: () => ({ events: [], running: [] }),
						taskImage: () => undefined,
						toolImage: () => undefined,
					},
				});
				// Brand-new blank session succeeds when create=true, while untrusted/ephemeral/peer stay rejected
				const inv = blankShares.createInvite("dev", "brand-new-empty", {
					service: "https://pine.example",
					peerId: f.hostId.peerId,
					role: "chat",
					create: true,
				});
				assert.ok(inv.link.includes("#share="));
				assert.deepEqual(ensured, ["dev:brand-new-empty"]);
				assert.throws(
					() => blankShares.createInvite("dev", "evil~u", { service: "https://pine.example", peerId: f.hostId.peerId, role: "chat", create: true }),
					/untrusted/,
				);
				assert.throws(
					() => blankShares.createInvite("dev", "_t99", { service: "https://pine.example", peerId: f.hostId.peerId, role: "chat", create: true }),
					/ephemeral/,
				);
				blankShares.stop();
			} finally {
				fs.rmSync(blankDir, { recursive: true, force: true });
			}

			// Owner can remove an invited host agent (`cad`) from the room without removing primary (`dev`), and re-admit it later
			f.extraRoomHostAgents.add("cad");
			assert.equal(f.shares.roomAgents("dev", "share-ok").some((a) => a.id === "cad"), true);
			assert.equal(f.shares.removeRoomAgent("dev", "share-ok", { targetAgent: "dev" }), false, "cannot remove primary owning agent");
			assert.equal(f.shares.removeRoomAgent("dev", "share-ok", { targetAgent: "cad" }), true);
			assert.equal(f.shares.roomAgents("dev", "share-ok").some((a) => a.id === "cad"), false);
			f.shares.allowHostAgentInRoom("dev", "share-ok", "cad");
			assert.equal(f.shares.roomAgents("dev", "share-ok").some((a) => a.id === "cad"), true);

			// Sharp hot-room instructions enforce NO_REPLY default on ambient messages and forbid NO_REPLY on direct @mentions
			const ambientPrompt = formatHotRoomInstruction({
				myName: "pine-social",
				myOwner: "abernier",
				roomTitle: "hi",
				hostName: "Paul",
				guests: ["abernier"],
				roomAgents: [{ id: "main", handle: "main", ownerName: "Paul", description: "main agent" }],
				ambient: true,
				speakerName: "Paul",
			});
			assert.ok(ambientPrompt.includes("STRICT SILENCE RULE"));
			assert.ok(ambientPrompt.includes("NO_REPLY"));
			const directPrompt = formatHotRoomInstruction({
				myName: "main",
				myOwner: "Paul",
				roomTitle: "hi",
				hostName: "Paul",
				ambient: false,
				directMention: true,
			});
			assert.ok(directPrompt.includes("do not return NO_REPLY"));

			// Tool-image allowlisting on live `done` and `tool` (`phase: "end"`) events strictly rejects traversal IDs
			const toolEnd = sanitizeGuestLiveEvent(
				{
					id: 1,
					seq: 1,
					ts: 2000,
					hops: 0,
					topic: "agent/dev/tool",
					source: "agent:dev",
					trust: "owner",
					payload: {
						task: 77,
						session: "share-ok",
						phase: "end",
						tool: "media",
						ok: true,
						ms: 42,
						preview: "ok",
						images: ["77-call_1-0", "../escape", "bad/slash"],
					},
				},
				{ agent: "dev", session: "share-ok" },
			);
			assert.equal(toolEnd?.event.kind, "tool_done");
			assert.deepEqual(toolEnd?.event.images, ["tool:77-call_1-0"]);
			assert.deepEqual(toolEnd?.mediaRefs, ["tool:77-call_1-0"]);

			const doneWithToolImgs = sanitizeGuestLiveEvent(
				{
					id: 2,
					seq: 2,
					ts: 2001,
					hops: 0,
					topic: "agent/dev/done",
					source: "shares",
					trust: "owner",
					payload: {
						task: 78,
						session: "share-ok",
						text: "Cookie ready",
						toolImages: ["78-call_2-0", "../../secret", "a:b"],
					},
				},
				{ agent: "dev", session: "share-ok" },
			);
			assert.deepEqual(doneWithToolImgs?.event.answerImages, ["tool:78-call_2-0"]);
			assert.deepEqual(doneWithToolImgs?.mediaRefs, ["tool:78-call_2-0"]);

			// TaskStore.insert persists result/started/finished so room-agent replies survive reads & snapshots
			const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-taskstore-insert-"));
			try {
				const db = openDb(dbDir);
				const store = new TaskStore(db);
				const inserted = store.insert({
					agent: "main",
					session: "share-ok",
					kind: "prompt",
					prompt: "",
					status: "done",
					priority: 0,
					created: 1000,
					started: 1001,
					finished: 1002,
					result: "O on 1! Your turn, @main!",
					hops: 0,
					depth: 0,
					meta: { trust: "untrusted", responder: { kind: "remote-agent", name: "pine-social" }, toolImages: ["9-c-0"] },
				});
				const fetched = store.get(inserted.id);
				assert.equal(fetched?.result, "O on 1! Your turn, @main!");
				assert.equal(fetched?.started, 1001);
				assert.equal(fetched?.finished, 1002);
				assert.deepEqual(fetched?.meta.toolImages, ["9-c-0"]);
				db.close();
			} finally {
				fs.rmSync(dbDir, { recursive: true, force: true });
			}
		} finally {
			f.cleanup();
		}
	});

	it("marks only the transition into a shared chat room as firstChat (viewer stays false; re-sharing after stop is true)", () => {
		const f = fixture();
		try {
			// Viewer invite does not start a shared chat room
			f.shares.createInvite("dev", "share-ok", { service: "https://meet.example", peerId: f.hostId.peerId, role: "viewer" });
			assert.equal(f.createdInvites.at(-1)?.firstChat, false);

			// First chat invite transitions the conversation into shared chat
			f.shares.createInvite("dev", "share-ok", { service: "https://meet.example", peerId: f.hostId.peerId, role: "chat" });
			assert.equal(f.createdInvites.at(-1)?.firstChat, true);

			// Additional chat invites while already shared do not re-trigger firstChat (preserves owner's manual mode choice)
			f.shares.createInvite("dev", "share-ok", { service: "https://meet.example", peerId: f.hostId.peerId, role: "chat" });
			assert.equal(f.createdInvites.at(-1)?.firstChat, false);

			// Stopping sharing and starting a new chat share triggers firstChat again
			f.shares.stopConversation("dev", "share-ok");
			f.shares.createInvite("dev", "share-ok", { service: "https://meet.example", peerId: f.hostId.peerId, role: "chat" });
			assert.equal(f.createdInvites.at(-1)?.firstChat, true);
		} finally {
			f.cleanup();
		}
	});
});
