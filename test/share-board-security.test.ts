import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { describe, it } from "node:test";
import { Boards } from "../src/boards.ts";
import { authenticateChannel, generatePeerIdentity, PeerChannel, PeerError } from "../src/peer-protocol.ts";
import { parseLiveShareLink } from "../src/live-links.ts";
import { ShareManager } from "../src/shares.ts";
import { openDb } from "../src/store.ts";
import { harness, type Harness } from "./support/harness.ts";

function duplexPair(): [Duplex, Duplex] {
	let a!: Duplex;
	let b!: Duplex;
	a = new Duplex({
		read() {},
		write(chunk, _enc, cb) {
			b.push(chunk);
			cb();
		},
		final(cb) {
			b.push(null);
			cb();
		},
	});
	b = new Duplex({
		read() {},
		write(chunk, _enc, cb) {
			a.push(chunk);
			cb();
		},
		final(cb) {
			a.push(null);
			cb();
		},
	});
	a.on("close", () => {
		if (!b.destroyed) b.destroy();
	});
	b.on("close", () => {
		if (!a.destroyed) a.destroy();
	});
	return [a, b];
}

function mockMsg(steps: unknown[], text = "hi"): string {
	return `<<MOCK ${JSON.stringify({ steps })}>>${text}`;
}

async function connectGuest(
	host: Harness,
	agent: string,
	session: string,
	role: "viewer" | "chat",
	device: string,
	identity = generatePeerIdentity(),
): Promise<{ channel: PeerChannel }> {
	const inv = host.pine.shares.createInvite(agent, session, {
		service: "https://pine.example",
		peerId: host.pine.peers.identity.peerId,
		role,
	});
	const secret = parseLiveShareLink(inv.link)!.secret;
	const [c, s] = duplexPair();
	const server = (async () => {
		const auth = await authenticateChannel(s, host.pine.peers.identity, (ri) => host.pine.shares.prepareGuestAuth(ri));
		const grant = host.pine.shares.commitGuestAuth(auth.meta);
		host.pine.shares.attachGuestChannel(grant, s, auth.reader);
	})();
	const auth = await authenticateChannel(
		c,
		identity,
		() => ({ accept: true, peerId: host.pine.peers.identity.peerId, publicKey: host.pine.peers.identity.publicKey }),
		{ purpose: "share", shareSecret: secret, device },
	);
	await server;
	return { channel: new PeerChannel(c, auth.reader, async () => undefined) };
}

describe("Distributed room boards security invariants (Tier 1)", () => {
	it("enforces owner-peer trust, strict 0..N room scope isolation, redaction, runKey ownership, and downgrade lockdown", async (t) => {
		const boardSecret = "ROOM_BOARD_TOP_SECRET_VALUE_999";
		const host = await harness({
			files: { ".env": `ROOM_BOARD_SECRET=${boardSecret}\n` },
			agents: {
				social: { persona: "# Social Host\n", agent: { mode: "auto", a2a: { enabled: true } } },
			},
		});
		t.after(() => host.close());
		const worker = await harness({
			pine: { http: { host: "127.0.0.1", port: 0, token: "worker-board-sec-token" } },
			agents: {
				social: { persona: "# Social Worker\n", agent: { mode: "auto", a2a: { enabled: true } } },
				unbrought: { persona: "# Unbrought\n", agent: { mode: "auto", a2a: { enabled: true } } },
			},
		});
		t.after(() => worker.close());

		const peerInv = host.pine.peers.createInvite({ name: "mm", trust: "owner", approval: "auto", agents: ["*"] });
		await worker.pine.peers.joinInvite({
			link: peerInv.link,
			name: "mbp2",
			trust: "owner",
			approval: "auto",
			agents: ["*"],
			dialOverride: async () => {
				const [c, s] = duplexPair();
				void host.pine.peers.acceptStream(s, { sshOwner: false }).catch(() => {});
				return c;
			},
		});
		worker.pine.remoteShares.setDialer(async () => {
			const [c, s] = duplexPair();
			void (async () => {
				const auth = await authenticateChannel(s, host.pine.peers.identity, (ri) => host.pine.shares.prepareGuestAuth(ri));
				const grant = host.pine.shares.commitGuestAuth(auth.meta);
				host.pine.shares.attachGuestChannel(grant, s, auth.reader);
			})().catch(() => {
				if (!s.destroyed) s.destroy();
			});
			return c;
		});

		// Seed same-named "renders" boards in all 3 forbidden scopes on host.
		const agentTask = host.pine.agents.boards.post(
			host.pine.agents.boards.ensure("agent", "social", "", "renders"),
			{ kind: "task", text: "SECRET_AGENT", by: "social", trust: "owner" },
		);
		const globalTask = host.pine.agents.boards.post(
			host.pine.agents.boards.ensure("global", "", "", "renders"),
			{ kind: "task", text: "SECRET_GLOBAL", by: "main", trust: "owner" },
		);
		host.pine.agents.ensureConversation("social", "other-session");
		const otherSessionTask = host.pine.agents.boards.post(
			host.pine.agents.boards.ensure("local", "social", "other-session", "renders"),
			{ kind: "task", text: "SECRET_OTHER_SESSION", by: "social", trust: "owner" },
		);

		host.pine.agents.ensureConversation("social", "board-sec-room");
		const chatInv = host.pine.shares.createInvite("social", "board-sec-room", {
			service: "https://pine.example",
			peerId: host.pine.peers.identity.peerId,
			role: "chat",
		});
		const joined = await worker.pine.remoteShares.redeem(chatInv.link, { displayName: "mm" });
		await worker.pine.remoteShares.runLocalAgent(joined.id, "social", mockMsg([{ text: "joined" }], "join"));

		// 1. Owner-peer snapshot starts with [] and never leaks forbidden scopes.
		assert.deepEqual(joined.snapshot?.boards, []);
		assert.deepEqual((await worker.pine.remoteShares.boardList(joined.id, { agentId: "social" })).boards, []);
		assert.deepEqual((await worker.pine.remoteShares.boardRead(joined.id, { agentId: "social", board: "renders" })).items, []);

		// 2. Non-brought agent and paired viewer grant are both forbidden; viewer snapshot omits boards.
		await assert.rejects(
			() => worker.pine.remoteShares.boardPost(joined.id, { agentId: "unbrought", kind: "task", text: "nope" }),
			(e: unknown) => e instanceof PeerError && e.code === "forbidden",
		);
		const viewer = await connectGuest(host, "social", "board-sec-room", "viewer", "mm-viewer", worker.pine.peers.identity);
		try {
			const viewerSnap = await viewer.channel.call<{ boards?: unknown }>("share.snapshot", {});
			assert.equal(viewerSnap.boards, undefined);
			await assert.rejects(
				() => viewer.channel.call("share.board_read", { agentId: "social" }),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);
		} finally {
			viewer.channel.close();
		}

		// 3. Invalid board names and implicit creation without create:true are rejected.
		await assert.rejects(
			() => worker.pine.remoteShares.boardPost(joined.id, { agentId: "social", board: "renders", kind: "task", text: "implicit" }),
			(e: unknown) => e instanceof PeerError && e.code === "bad_request",
		);
		for (const badName of ["!!!", "###", "@@@"]) {
			await assert.rejects(
				() => worker.pine.remoteShares.boardRead(joined.id, { agentId: "social", board: badName }),
				(e: unknown) => e instanceof PeerError && e.code === "bad_request",
			);
			await assert.rejects(
				() => worker.pine.remoteShares.boardPost(joined.id, { agentId: "social", board: badName, create: true, kind: "task", text: "x" }),
				(e: unknown) => e instanceof PeerError && e.code === "bad_request",
			);
			await assert.rejects(
				() => worker.pine.remoteShares.boardRemove(joined.id, { agentId: "social", board: badName }),
				(e: unknown) => e instanceof PeerError && e.code === "bad_request",
			);
		}

		// 4. Forbidden-scope item IDs cannot be read, claimed, acted on, or removed.
		for (const forbiddenId of [agentTask.id, globalTask.id, otherSessionTask.id]) {
			await assert.rejects(
				() => worker.pine.remoteShares.boardRead(joined.id, { agentId: "social", id: forbiddenId }),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);
			await assert.rejects(
				() => worker.pine.remoteShares.boardClaim(joined.id, { agentId: "social", runKey: "r-forb", id: forbiddenId }),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);
			await assert.rejects(
				() => worker.pine.remoteShares.boardAct(joined.id, { id: forbiddenId, action: "done" }),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);
			await assert.rejects(
				() => worker.pine.remoteShares.boardRemove(joined.id, { agentId: "social", id: forbiddenId }),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);
		}

		// 5. Server stamps attribution, redacts secrets, enforces runKey ownership & same-board refs.
		const rPost = await worker.pine.remoteShares.boardPost(joined.id, {
			agentId: "social",
			board: "renders",
			create: true,
			kind: "task",
			text: `Render with ${boardSecret}`,
		});
		assert.equal(rPost.item.by, "social:mm");
		assert.ok(!rPost.item.text.includes(boardSecret));

		const qPost = await worker.pine.remoteShares.boardPost(joined.id, {
			agentId: "social",
			board: "qa",
			create: true,
			kind: "task",
			text: "QA check",
		});
		await assert.rejects(
			() => worker.pine.remoteShares.boardPost(joined.id, { agentId: "social", board: "qa", kind: "task", text: "dep", after: [rPost.item.id] }),
			(e: unknown) => e instanceof PeerError && e.code === "bad_request",
		);
		await assert.rejects(
			() => worker.pine.remoteShares.boardPost(joined.id, { agentId: "social", board: "qa", kind: "note", text: "note", about: rPost.item.id }),
			(e: unknown) => e instanceof PeerError && e.code === "bad_request",
		);
		await assert.rejects(
			() => worker.pine.remoteShares.boardRead(joined.id, { agentId: "social", board: "qa", id: rPost.item.id }),
			(e: unknown) => e instanceof PeerError && e.code === "forbidden",
		);

		const claimed = await worker.pine.remoteShares.boardClaim(joined.id, {
			agentId: "social",
			board: "qa",
			runKey: "run-A",
			id: qPost.item.id,
		});
		assert.equal(claimed.item?.holder, "social:mm");
		assert.ok((claimed.item?.run ?? 0) < 0);
		await assert.rejects(
			() => worker.pine.remoteShares.boardProgress(joined.id, { agentId: "social", runKey: "run-B", id: qPost.item.id, progress: { current: 1, total: 10, updatedAt: 1_000 } }),
			(e: unknown) => e instanceof PeerError,
		);
		await assert.rejects(
			() => worker.pine.remoteShares.boardDone(joined.id, { agentId: "social", runKey: "run-B", id: qPost.item.id, outcome: "done", result: "hijacked" }),
			(e: unknown) => e instanceof PeerError,
		);

		// 6. Removing room's "renders" leaves all 3 forbidden "renders" boards untouched.
		const removed = await worker.pine.remoteShares.boardRemove(joined.id, { agentId: "social", board: "renders" });
		assert.equal(removed.removed, true);
		assert.ok(host.pine.agents.boards.item(agentTask.id));
		assert.ok(host.pine.agents.boards.item(globalTask.id));
		assert.ok(host.pine.agents.boards.item(otherSessionTask.id));

		// 7. Untrusted guest join immediately reopens held leases, omits snapshot.boards, and locks down RPC + Control API.
		const outsider = await connectGuest(host, "social", "board-sec-room", "chat", "outsider");
		try {
			assert.equal(host.pine.agents.boards.item(qPost.item.id)?.state, "open");
			assert.equal(host.pine.agents.boards.item(qPost.item.id)?.holder, undefined);
			assert.equal((await outsider.channel.call<{ boards?: unknown }>("share.snapshot", {})).boards, undefined);
			await assert.rejects(
				() => outsider.channel.call("share.board_list", { agentId: "social" }),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);
			await assert.rejects(
				() => outsider.channel.call("share.board_mutate", { op: "claim", agentId: "social", runKey: "evil" }),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);
			await assert.rejects(
				() => worker.pine.remoteShares.boardList(joined.id, { agentId: "social" }),
				(e: unknown) => e instanceof PeerError && e.code === "forbidden",
			);

			const wBase = `http://127.0.0.1:${worker.pine.http!.port}`;
			const wAuth = { Authorization: "Bearer worker-board-sec-token" };
			const wJson = { ...wAuth, "Content-Type": "application/json" };
			assert.equal((await fetch(`${wBase}/shares/remote/${encodeURIComponent(joined.id)}/boards`, { headers: wAuth })).status, 403);
			assert.equal((await fetch(`${wBase}/shares/remote/${encodeURIComponent(joined.id)}/boards/read?board=qa`, { headers: wAuth })).status, 403);
			assert.equal(
				(await fetch(`${wBase}/shares/remote/boards/post`, { method: "POST", headers: wJson, body: JSON.stringify({ shareId: joined.id, board: "qa", kind: "task", text: "blocked" }) })).status,
				403,
			);
			assert.equal(
				(await fetch(`${wBase}/shares/remote/boards/act`, { method: "POST", headers: wJson, body: JSON.stringify({ shareId: joined.id, id: qPost.item.id, action: "done" }) })).status,
				403,
			);
			assert.equal(
				(await fetch(`${wBase}/shares/remote/boards/remove`, { method: "POST", headers: wJson, body: JSON.stringify({ shareId: joined.id, board: "qa" }) })).status,
				403,
			);
		} finally {
			outsider.channel.close();
		}
	});

	it("schedules disconnect grace without premature release and deterministically reopens leases on expiry", async (t) => {
		const graceDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-board-grace-"));
		t.after(() => fs.rmSync(graceDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
		const graceDb = openDb(path.join(graceDir, "pine.db"));
		t.after(() => graceDb.close());
		const graceBoards = new Boards(graceDb);
		const hostId = generatePeerIdentity();
		const peerId = generatePeerIdentity();

		let fireGrace: (() => void) | undefined;
		let graceScheduled!: () => void;
		const scheduledPromise = new Promise<void>((resolve) => {
			graceScheduled = resolve;
		});
		const graceShares = new ShareManager({
			dataDir: graceDir,
			scheduleGrace: (fn) => {
				fireGrace = fn;
				graceScheduled();
				return () => {
					fireGrace = undefined;
				};
			},
			provider: {
				hasAgent: (id) => id === "social",
				conversationInfo: (a, s) => (a === "social" && s === "q" ? { session: "q" } : undefined),
				listTasks: () => [],
				transcript: () => undefined,
				liveEvents: () => ({ events: [], running: [] }),
				taskImage: () => undefined,
				toolImage: () => undefined,
				boards: graceBoards,
				peerTrust: (pid) => ({ owner: pid === peerId.peerId }),
			},
		});
		t.after(() => graceShares.stop());

		const inv = graceShares.createInvite("social", "q", { service: "https://pine.example", peerId: hostId.peerId, role: "chat" });
		const secret = parseLiveShareLink(inv.link)!.secret;
		const [c, s] = duplexPair();
		const server = (async () => {
			const auth = await authenticateChannel(s, hostId, (ri) => graceShares.prepareGuestAuth(ri));
			const grant = graceShares.commitGuestAuth(auth.meta);
			graceShares.attachGuestChannel(grant, s, auth.reader);
		})();
		const auth = await authenticateChannel(
			c,
			peerId,
			() => ({ accept: true, peerId: hostId.peerId, publicKey: hostId.publicKey }),
			{ purpose: "share", shareSecret: secret, device: "mm" },
		);
		await server;
		const ch = new PeerChannel(c, auth.reader, async () => undefined);
		await ch.call("share.agent_join", { agent: "social" });
		const posted = await ch.call<{ item: { id: number } }>("share.board_mutate", { op: "post", agentId: "social", kind: "task", text: "grace-task" });
		await ch.call("share.board_mutate", { op: "claim", agentId: "social", runKey: "grace-run", id: posted.item.id });
		assert.equal(graceBoards.item(posted.item.id)?.state, "taken");

		ch.close();
		await scheduledPromise;
		assert.equal(graceBoards.item(posted.item.id)?.state, "taken", "lease stays held while inside grace window");
		assert.ok(fireGrace, "disconnect must register grace callback");

		fireGrace();
		assert.equal(graceBoards.item(posted.item.id)?.state, "open", "expired grace callback must reopen unreturned lease");
		assert.equal(graceBoards.item(posted.item.id)?.holder, undefined);
	});
});
