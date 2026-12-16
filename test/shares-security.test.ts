// Tier 1 security invariant tests for read-only P2P conversation sharing (src/shares.ts).
// Pure Node, in-memory Duplex streams, injectable clock — zero network sockets, zero timers.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { describe, it } from "node:test";
import { authenticateChannel, generatePeerIdentity, PeerChannel, PeerError } from "../src/peer-protocol.ts";
import { type GuestSnapshot, type GuestStreamEvent, type ShareDataProvider, ShareManager } from "../src/shares.ts";
import { Bus, openDb } from "../src/store.ts";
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

	const provider: ShareDataProvider = {
		hasAgent: (a) => a === "dev" || a === "finance",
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
	it("never stores raw invite secret on disk, enforces single-use and 24 h TTL", async () => {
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

			// First redemption succeeds
			const { clientChannel } = await f.connectGuest({ secret, expectedHostPeerId: f.hostId.peerId });
			const snap = await clientChannel.call<GuestSnapshot>("share.snapshot");
			assert.equal(snap.session, "share-ok");
			assert.equal(snap.title, "Shared thread");
			clientChannel.close();

			// Replay of the same secret must fail with denied / share_invalid
			await assert.rejects(
				() => f.connectGuest({ secret, expectedHostPeerId: f.hostId.peerId }),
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
});
