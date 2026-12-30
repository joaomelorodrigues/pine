import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { describe, it } from "node:test";
import { ArtifactStore } from "../src/artifacts.ts";
import {
	Boards,
	MAX_BOARD_ITEM_ARTIFACTS,
	mergeBoardArtifacts,
	normalizeBoardArtifacts,
	projectBoardArtifacts,
} from "../src/boards.ts";
import { parseLiveShareLink } from "../src/live-links.ts";
import { authenticateChannel, generatePeerIdentity, PeerChannel, PeerError } from "../src/peer-protocol.ts";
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

		// Scope boundary: agent and global boards must refuse artifacts
		const agentBoard = boards.ensure("agent", "dev", "", "shared");
		const globalBoard = boards.ensure("global", "main", "", "team");
		assert.throws(
			() => boards.post(agentBoard, { kind: "task", text: "t", by: "dev", trust: "owner", artifacts: [normalized![2]] }),
			/scope: "local"/,
		);
		assert.throws(
			() => boards.post(globalBoard, { kind: "note", text: "n", by: "main", trust: "owner", artifacts: [normalized![2]] }),
			/scope: "local"/,
		);
		const globalTask = boards.post(globalBoard, { kind: "task", text: "t2", by: "main", trust: "owner" });
		boards.claim(globalBoard, { id: globalTask.id, holder: "main", run: 1 });
		assert.throws(
			() => boards.settle(globalTask.id, "done", "ok", { run: 1, artifacts: [normalized![2]] }),
			/scope: "local"/,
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
});
