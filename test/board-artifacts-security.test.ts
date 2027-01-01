import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { describe, it } from "node:test";
import {
	ArtifactUploadManager,
	DEFAULT_A2A_ARTIFACT_COLLABORATOR_READ_RATE,
	DEFAULT_A2A_ARTIFACT_COLLABORATOR_WRITE_RATE,
	MAX_SHARED_BOARD_ARTIFACT_BYTES,
} from "../src/a2a-artifacts.ts";
import { applySetting, checkSetting } from "../src/admin.ts";
import { ArtifactStore, DEFAULT_ARTIFACT_QUOTA_BYTES } from "../src/artifacts.ts";
import {
	Boards,
	MAX_BOARD_ITEM_ARTIFACTS,
	mergeBoardArtifacts,
	normalizeBoardArtifacts,
	projectBoardArtifacts,
} from "../src/boards.ts";
import { loadConfig } from "../src/config.ts";
import { parseLiveShareLink } from "../src/live-links.ts";
import {
	authenticateChannel,
	encodeFrame,
	FrameReader,
	generatePeerIdentity,
	MAX_FRAME_BYTES,
	PeerChannel,
	PeerError,
} from "../src/peer-protocol.ts";
import { RemoteShareManager } from "../src/remote-shares.ts";
import { ShareManager } from "../src/shares.ts";
import { openDb } from "../src/store.ts";

function makeTempDir(prefix: string): string {
	return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function rmDir(dir: string): void {
	fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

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

describe("Board item artifacts security invariants (Tier 1)", () => {
	it("enforces board artifact sanitization, local-scope boundary, and expiry projection", (t) => {
		const dir = makeTempDir("pine-board-art-unit-");
		const db = openDb(path.join(dir, "pine.db"));
		t.after(() => {
			db.close();
			rmDir(dir);
		});
		const boards = new Boards(db);

		const sha = "a".repeat(64);
		// Sanitization: strips localPath, neutralizes active web MIME types, strips path traversal, drops invalid IDs/hashes
		const normalized = normalizeBoardArtifacts([
			{
				id: "art_html_01",
				name: "../../evil/report.html",
				mediaType: "text/html; charset=utf-8",
				bytes: 512,
				sha256: sha,
				localPath: "/Users/secret/.env",
				fromAgent: "dev",
			},
			{
				id: "art_svg_02",
				name: "diagram.svg",
				mediaType: "image/svg+xml",
				bytes: 128,
				sha256: sha,
			},
			{
				id: "art_png_03",
				name: "preview.png",
				mediaType: "image/png",
				bytes: 2048,
				sha256: sha,
			},
			{ id: "../bad", name: "x.png", mediaType: "image/png", bytes: 10, sha256: sha },
			{ id: "art_bad_sha", name: "x.png", mediaType: "image/png", bytes: 10, sha256: "not-hex" },
		]);
		assert.equal(normalized?.length, 3);
		assert.equal(normalized![0].name, "report.html");
		assert.equal(normalized![0].mediaType, "application/octet-stream");
		assert.equal("localPath" in normalized![0], false);
		assert.equal(normalized![1].mediaType, "application/octet-stream");
		assert.equal(normalized![2].mediaType, "image/png");

		// Cap enforcement (MAX_BOARD_ITEM_ARTIFACTS)
		const many = Array.from({ length: MAX_BOARD_ITEM_ARTIFACTS + 5 }, (_, i) => ({
			id: `art_cap_${String(i).padStart(4, "0")}`,
			name: `file-${i}.png`,
			mediaType: "image/png",
			bytes: 100,
			sha256: sha,
		}));
		assert.equal(normalizeBoardArtifacts(many)?.length, MAX_BOARD_ITEM_ARTIFACTS);

		// Scope boundary: local and agent boards allow artifacts; global boards must refuse them
		const agentBoard = boards.ensure("agent", "dev", "", "shared");
		const globalBoard = boards.ensure("global", "main", "", "team");
		const agentPosted = boards.post(agentBoard, { kind: "task", text: "t", by: "dev", trust: "owner", artifacts: [normalized![2]] });
		assert.equal(agentPosted.artifacts?.length, 1);
		assert.throws(
			() => boards.post(globalBoard, { kind: "note", text: "n", by: "main", trust: "owner", artifacts: [normalized![2]] }),
			/scope: "local" or "agent"/,
		);
		const globalTask = boards.post(globalBoard, { kind: "task", text: "t2", by: "main", trust: "owner" });
		boards.claim(globalBoard, { id: globalTask.id, holder: "main", run: 1 });
		assert.throws(
			() => boards.settle(globalTask.id, "done", "ok", { run: 1, artifacts: [normalized![2]] }),
			/scope: "local" or "agent"/,
		);

		// Local board persists, merges without duplicating IDs, and projects expiry
		const localBoard = boards.ensure("local", "dev", "s1", "");
		const posted = boards.post(localBoard, { kind: "task", text: "render", by: "dev", trust: "owner", artifacts: [normalized![2]] });
		assert.equal(posted.artifacts?.length, 1);
		boards.claim(localBoard, { id: posted.id, holder: "dev", run: 2 });
		const settled = boards.settle(posted.id, "done", "rendered", { run: 2, artifacts: [normalized![2], normalized![0]] });
		assert.deepEqual(
			settled.artifacts?.map((a) => a.id),
			["art_png_03", "art_html_01"],
		);
		assert.equal(mergeBoardArtifacts(settled.artifacts, [normalized![0]])?.length, 2);

		const projected = projectBoardArtifacts(settled.artifacts, (id) => id === "art_png_03");
		assert.equal(projected?.[0].expired, undefined);
		assert.equal(projected?.[1].expired, true);
	});

	it("enforces cross-room authorization on share.board_mutate, expiry on share.board_read, and RemoteShareManager guest pull", async (t) => {
		const hostDir = makeTempDir("pine-board-art-host-");
		const guestDir = makeTempDir("pine-board-art-guest-");
		const db = openDb(path.join(hostDir, "pine.db"));
		const boards = new Boards(db);
		const artifacts = new ArtifactStore({ dir: path.join(hostDir, "artifacts") });
		const hostId = generatePeerIdentity();
		const peerId = generatePeerIdentity();

		const pngHead = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
		const stage = (agent: string, session: string, name: string, bytes: Buffer) => {
			const tmp = path.join(hostDir, `${name}.${Math.random().toString(16).slice(2)}.tmp`);
			fs.writeFileSync(tmp, bytes);
			const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
			return artifacts.stageFromTempFile(tmp, {
				name,
				head: bytes,
				bytes: bytes.length,
				sha256,
				scope: { kind: "conversation", agent, session, fromAgent: agent },
			});
		};

		const roomArt = stage("social", "room-1", "reel-frame.png", pngHead);
		const otherConvArt = stage("social", "other-session", "secret.png", pngHead);

		const shares = new ShareManager({
			dataDir: hostDir,
			artifacts,
			provider: {
				hasAgent: (id) => id === "social",
				conversationInfo: (a, s) => (a === "social" && s === "room-1" ? { session: "room-1" } : undefined),
				listTasks: () => [],
				transcript: () => undefined,
				liveEvents: () => ({ events: [], running: [] }),
				taskImage: () => undefined,
				toolImage: () => undefined,
				boards,
				peerTrust: (pid) => ({ owner: pid === peerId.peerId }),
			},
		});

		const inv = shares.createInvite("social", "room-1", { service: "https://pine.example", peerId: hostId.peerId, role: "chat" });
		const [guestStream, hostStream] = duplexPair();
		const remoteShares = new RemoteShareManager({
			dataDir: guestDir,
			identity: peerId,
			dial: async () => guestStream,
			provider: {
				hasAgent: (id) => id === "social",
				peerTrust: (pid) => ({ owner: pid === hostId.peerId }),
			},
		});
		t.after(() => {
			remoteShares.stop();
			shares.stop();
			db.close();
			rmDir(hostDir);
			rmDir(guestDir);
		});

		const serverReady = (async () => {
			const auth = await authenticateChannel(hostStream, hostId, (ri) => shares.prepareGuestAuth(ri));
			const grant = shares.commitGuestAuth(auth.meta);
			grant.broughtAgents = [{ id: "social", joinedAt: Date.now() }];
			shares.attachGuestChannel(grant, hostStream, auth.reader);
		})();

		const redeemed = await remoteShares.redeem(inv.link);
		await serverReady;

		// Cross-conversation artifact ID must be rejected with forbidden
		await assert.rejects(
			() =>
				remoteShares.boardPost(redeemed.id, {
					agentId: "social",
					kind: "task",
					text: "steal",
					artifactIds: [otherConvArt.id],
				}),
			(err: unknown) => err instanceof PeerError && err.code === "forbidden",
		);

		// Invalid artifact ID format must be rejected with bad_request
		await assert.rejects(
			() =>
				remoteShares.boardPost(redeemed.id, {
					agentId: "social",
					kind: "task",
					text: "bad",
					artifactIds: ["../escape"],
				}),
			(err: unknown) => err instanceof PeerError && err.code === "bad_request",
		);

		// Valid room artifact ID attaches cleanly with host-verified metadata
		const posted = await remoteShares.boardPost(redeemed.id, {
			agentId: "social",
			kind: "task",
			text: "review frame",
			artifactIds: [roomArt.id],
		});
		assert.ok(posted.item);
		assert.equal(posted.item.artifacts?.length, 1);
		assert.equal(posted.item.artifacts![0].id, roomArt.id);
		assert.equal(posted.item.artifacts![0].name, "reel-frame.png");
		assert.equal(posted.item.artifacts![0].mediaType, "image/png");
		assert.equal(posted.item.artifacts![0].expired, undefined);

		// RemoteShareManager.boardRead registers board artifacts so guest fetchArtifact verifies SHA-256 and returns exact PNG bytes
		const read = await remoteShares.boardRead(redeemed.id, { agentId: "social", id: posted.item.id });
		assert.equal(read.item?.artifacts?.[0]?.id, roomArt.id);
		const pulled = await remoteShares.fetchArtifact(redeemed.id, roomArt.id);
		assert.equal(pulled.id, roomArt.id);
		assert.equal(pulled.mediaType, "image/png");
		assert.deepEqual(fs.readFileSync(remoteShares.artifacts.blobPath(pulled.id)), pngHead);

		// Claim & settle also rejects cross-conversation artifact IDs
		await remoteShares.boardClaim(redeemed.id, { agentId: "social", runKey: "r1", id: posted.item.id });
		await assert.rejects(
			() =>
				remoteShares.boardDone(redeemed.id, {
					agentId: "social",
					runKey: "r1",
					id: posted.item.id,
					outcome: "done",
					result: "done",
					artifactIds: [otherConvArt.id],
				}),
			(err: unknown) => err instanceof PeerError && err.code === "forbidden",
		);

		// Evicting the blob causes share.board_read to flag expired: true
		assert.equal(artifacts.remove(roomArt.id), true);
		const readAfterEvict = await remoteShares.boardRead(redeemed.id, { agentId: "social", id: posted.item.id });
		assert.equal(readAfterEvict.item?.artifacts?.[0]?.id, roomArt.id);
		assert.equal(readAfterEvict.item?.artifacts?.[0]?.expired, true);

		// Leaving the share revokes cached board artifact refs on the guest
		remoteShares.leave(redeemed.id);
		await assert.rejects(
			() => remoteShares.fetchArtifact(redeemed.id, roomArt.id),
			(err: unknown) => err instanceof PeerError && err.code === "bad_request",
		);
	});

	it("reassembles fragmented & large FrameReader frames in O(n) and rejects oversize frames", async () => {
		const [writer, readerStream] = duplexPair();
		const reader = new FrameReader(readerStream);

		const small = encodeFrame({ type: "hello", n: 1 });
		for (let i = 0; i < small.length; i++) writer.write(small.subarray(i, i + 1));
		assert.deepEqual(await reader.next(), { type: "hello", n: 1 });

		writer.write(Buffer.concat([encodeFrame({ seq: 1 }), encodeFrame({ seq: 2 }), encodeFrame({ seq: 3 })]));
		assert.deepEqual(await reader.next(), { seq: 1 });
		assert.deepEqual(await reader.next(), { seq: 2 });
		assert.deepEqual(await reader.next(), { seq: 3 });

		const bigFrame = encodeFrame({ chunk: "A".repeat(256 * 1024) });
		for (let off = 0; off < bigFrame.length; off += 4096) {
			writer.write(bigFrame.subarray(off, Math.min(off + 4096, bigFrame.length)));
		}
		assert.equal(((await reader.next()) as { chunk: string }).chunk.length, 256 * 1024);

		const badHeader = Buffer.allocUnsafe(4);
		badHeader.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
		writer.write(badHeader);
		await assert.rejects(
			() => reader.next(),
			(err: unknown) => err instanceof PeerError && err.code === "bad_request",
		);
	});

	it("isolates agent-board artifacts, enforces cleanup.artifactsMb live quota, and rejects tampered or >256 MiB uploads", (t) => {
		assert.equal(DEFAULT_ARTIFACT_QUOTA_BYTES, 4096 * 1024 * 1024);
		assert.equal(MAX_SHARED_BOARD_ARTIFACT_BYTES, 256 * 1024 * 1024);
		assert.equal(DEFAULT_A2A_ARTIFACT_COLLABORATOR_READ_RATE, 8192);
		assert.equal(DEFAULT_A2A_ARTIFACT_COLLABORATOR_WRITE_RATE, 8192);

		const makeMp4 = (bytes: number) => {
			const buf = Buffer.alloc(bytes, 0x5a);
			Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]).copy(buf, 0);
			return buf;
		};

		const dir = makeTempDir("pine-art-scope-");
		t.after(() => rmDir(dir));

		// cleanup.artifactsMb default (4096), live applySetting, and invalid 0 rejection
		fs.mkdirSync(path.join(dir, "agents", "main"), { recursive: true });
		fs.writeFileSync(path.join(dir, "agents", "main", "agent.json"), JSON.stringify({ model: "mock/m" }));
		fs.writeFileSync(path.join(dir, "pine.json"), JSON.stringify({ models: { mock: { api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", models: [{ id: "m" }] } } }));
		const cfg = loadConfig(dir);
		assert.equal(cfg.cleanup.artifactsMb, 4096);
		applySetting(cfg, checkSetting(cfg, "cleanup.artifactsMb", "2048", []));
		assert.equal(cfg.cleanup.artifactsMb, 2048);

		const badHome = makeTempDir("pine-art-badcfg-");
		t.after(() => rmDir(badHome));
		fs.mkdirSync(path.join(badHome, "agents", "main"), { recursive: true });
		fs.writeFileSync(path.join(badHome, "agents", "main", "agent.json"), JSON.stringify({ model: "mock/m" }));
		fs.writeFileSync(path.join(badHome, "pine.json"), JSON.stringify({ models: { mock: { api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", models: [{ id: "m" }] } }, cleanup: { artifactsMb: 0 } }));
		assert.throws(() => loadConfig(badHome), /cleanup\.artifactsMb/);

		// agent-board scope isolation, dynamic quota LRU eviction, and removeAgentBoard cleanup
		let now = 1_000_000;
		const store = new ArtifactStore({ dir: path.join(dir, "artifacts"), quotaBytes: 100 * 1024, now: () => (now += 1000) });
		const a1 = store.stageFromBuffer(makeMp4(32 * 1024), {
			name: "reel-1.mp4",
			scope: { kind: "agent-board", agent: "social", board: "pr-reels" },
		});
		const a2 = store.stageFromBuffer(makeMp4(32 * 1024), {
			name: "reel-2.mp4",
			scope: { kind: "agent-board", agent: "social", board: "other-board" },
		});
		assert.equal(a1.mediaType, "video/mp4");
		assert.equal(store.canRead(a1.id, { agentBoards: [{ agent: "social", board: "pr-reels" }] }), true);
		assert.equal(store.canRead(a1.id, { agentBoards: [{ agent: "social", board: "other-board" }] }), false);
		assert.equal(store.canRead(a1.id, { agentBoards: [{ agent: "dev", board: "pr-reels" }] }), false);
		assert.equal(store.canRead(a1.id, { conversation: { agent: "social", session: "main" } }), false);

		const a3 = store.stageFromBuffer(makeMp4(32 * 1024), {
			name: "reel-3.mp4",
			scope: { kind: "agent-board", agent: "social", board: "pr-reels" },
		});
		assert.equal(store.setQuotaBytes(64 * 1024), 1);
		assert.equal(store.get(a1.id), undefined);
		assert.equal(store.removeAgentBoard("social", "pr-reels"), 1);
		assert.equal(fs.existsSync(store.blobPath(a3.id)), false);
		assert.ok(store.get(a2.id));

		// ArtifactUploadManager rejects >256 MiB and tampered SHA-256 without leaving temp files
		const mgr = new ArtifactUploadManager(store);
		assert.throws(
			() =>
				mgr.begin(
					"g1",
					{ name: "huge.mp4", bytes: MAX_SHARED_BOARD_ARTIFACT_BYTES + 1, sha256: "a".repeat(64) },
					{ scope: { kind: "agent-board", agent: "social", board: "pr-reels" } },
				),
			(err: unknown) => err instanceof PeerError && err.code === "bad_request",
		);
		const payload = makeMp4(4096);
		const began = mgr.begin(
			"g1",
			{ name: "tampered.mp4", bytes: payload.length, sha256: "0".repeat(64) },
			{ scope: { kind: "agent-board", agent: "social", board: "pr-reels" } },
		);
		mgr.chunk("g1", { uploadId: began.uploadId, offset: 0, dataBase64: payload.toString("base64") });
		assert.throws(
			() => mgr.commit("g1", { uploadId: began.uploadId }),
			(err: unknown) => err instanceof PeerError && err.code === "bad_request" && /sha256/i.test(err.message),
		);
		assert.deepEqual(fs.readdirSync(store.dir).filter((f) => f.startsWith(".tmp-")), []);
	});

	it("streams multi-chunk video upload/pull on exposed agent boards and enforces viewer & unexpose 403 boundaries", async (t) => {
		const hostDir = makeTempDir("pine-stream-host-");
		const collabDir = makeTempDir("pine-stream-collab-");
		const viewerDir = makeTempDir("pine-stream-viewer-");
		const db = openDb(path.join(hostDir, "pine.db"));
		const boards = new Boards(db);
		const artifacts = new ArtifactStore({ dir: path.join(hostDir, "artifacts") });
		const hostId = generatePeerIdentity();
		const collabId = generatePeerIdentity();
		const viewerId = generatePeerIdentity();

		const prReels = boards.ensure("agent", "social", "", "pr-reels");
		boards.post(prReels, { kind: "task", text: "upload reel", by: "owner", trust: "owner" });

		const shares = new ShareManager({
			dataDir: hostDir,
			artifacts,
			provider: {
				hasAgent: (id) => id === "social",
				conversationInfo: (a, s) => (a === "social" && s === "main" ? { session: "main" } : undefined),
				listTasks: () => [],
				transcript: () => undefined,
				liveEvents: () => ({ events: [], running: [] }),
				taskImage: () => undefined,
				toolImage: () => undefined,
				boards,
				peerTrust: () => ({ owner: false }),
			},
		});
		shares.setRoomExposedBoards("social", "main", ["pr-reels"]);

		const connectRemote = async (dir: string, identity: ReturnType<typeof generatePeerIdentity>, role: "collaborator" | "viewer") => {
			const inv = shares.createInvite("social", "main", { service: "https://pine.example", peerId: hostId.peerId, role });
			const [guestStream, hostStream] = duplexPair();
			const mgr = new RemoteShareManager({ dataDir: dir, identity, dial: async () => guestStream });
			const serverReady = (async () => {
				const auth = await authenticateChannel(hostStream, hostId, (ri) => shares.prepareGuestAuth(ri));
				const grant = shares.commitGuestAuth(auth.meta);
				shares.attachGuestChannel(grant, hostStream, auth.reader);
			})();
			const redeemed = await mgr.redeem(inv.link);
			await serverReady;
			return { mgr, shareId: redeemed.id };
		};

		const collab = await connectRemote(collabDir, collabId, "collaborator");
		const viewer = await connectRemote(viewerDir, viewerId, "viewer");
		t.after(() => {
			collab.mgr.stop();
			viewer.mgr.stop();
			shares.stop();
			db.close();
			rmDir(hostDir);
			rmDir(collabDir);
			rmDir(viewerDir);
		});

		// Synthesize a > 512 KiB multi-chunk MP4 (3 x 256 KiB chunks) and stream disk-to-disk
		const videoBuf = crypto.randomBytes(600 * 1024);
		Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]).copy(videoBuf, 0);
		const videoPath = path.join(collabDir, "pr-reel.mp4");
		fs.writeFileSync(videoPath, videoBuf);
		const expectedSha = crypto.createHash("sha256").update(videoBuf).digest("hex");

		// Viewer must be forbidden from uploading to exposed board
		await assert.rejects(
			() => viewer.mgr.uploadBoardFile(viewer.shareId, videoPath, { board: "pr-reels", scope: "agent" }),
			(err: unknown) => err instanceof PeerError && err.code === "forbidden",
		);

		// Collaborator streams multi-chunk MP4, attaches it, and pulls it back with exact SHA-256
		const uploaded = await collab.mgr.uploadBoardFile(collab.shareId, videoPath, { board: "pr-reels", scope: "agent" });
		assert.equal(uploaded.mediaType, "video/mp4");
		assert.equal(uploaded.bytes, videoBuf.length);
		assert.equal(uploaded.sha256, expectedSha);

		const posted = await collab.mgr.boardPost(collab.shareId, {
			board: "pr-reels",
			scope: "agent",
			kind: "task",
			text: "publish reel",
			artifactIds: [uploaded.id],
		});
		assert.equal(posted.item?.artifacts?.[0]?.id, uploaded.id);

		await collab.mgr.boardRead(collab.shareId, { board: "pr-reels", scope: "agent" });
		const pulled = await collab.mgr.fetchArtifact(collab.shareId, uploaded.id);
		assert.equal(pulled.sha256, expectedSha);
		assert.deepEqual(fs.readFileSync(collab.mgr.artifacts.blobPath(pulled.id)), videoBuf);

		// Unexposing pr-reels immediately blocks both upload and uncached artifact download (forbidden)
		shares.setRoomExposedBoards("social", "main", []);
		await assert.rejects(
			() => collab.mgr.uploadBoardFile(collab.shareId, videoPath, { board: "pr-reels", scope: "agent" }),
			(err: unknown) => err instanceof PeerError && err.code === "forbidden",
		);
		collab.mgr.artifacts.remove(uploaded.id);
		await assert.rejects(
			() => collab.mgr.fetchArtifact(collab.shareId, uploaded.id),
			(err: unknown) => err instanceof PeerError && err.code === "forbidden",
		);
	});
});
