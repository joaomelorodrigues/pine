// Tier 1 security invariant tests for P2P / shared-room A2A v1.0 file artifact transfer
// (src/a2a-sanitize.ts, src/a2a-artifacts.ts, src/shares.ts, src/remote-shares.ts).
// Pure deterministic Node tests — zero timers, sleeps, polling, or real browsers.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Duplex } from "node:stream";
import { describe, it } from "node:test";
import {
	A2A_ARTIFACT_CHUNK_BYTES,
	buildA2AFileArtifact,
	buildA2AFilePart,
	extractA2AFileParts,
	INLINE_A2A_ARTIFACT_BYTES,
	pullArtifactFromChannel,
	readArtifactChunk,
} from "../src/a2a-artifacts.ts";
import { parseA2AArtifactUrl, PINE_A2A_ARTIFACT_SCHEME } from "../src/a2a-sanitize.ts";
import { ArtifactStore } from "../src/artifacts.ts";
import { parseLiveShareLink } from "../src/live-links.ts";
import { authenticateChannel, generatePeerIdentity, PeerChannel, PeerError } from "../src/peer-protocol.ts";
import { RemoteShareManager } from "../src/remote-shares.ts";
import { projectGuestTranscript, ShareManager } from "../src/shares.ts";
import type { Task } from "../src/types.ts";

function sha256Hex(buf: Buffer): string {
	return crypto.createHash("sha256").update(buf).digest("hex");
}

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

function makeTempDir(prefix: string): string {
	return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function rmDir(dir: string): void {
	fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

describe("A2A v1.0 artifact URL sanitization and hybrid wire encoding", () => {
	it("parseA2AArtifactUrl accepts valid pine-a2a://artifact/<id> and rejects unsafe schemes & traversal", () => {
		assert.equal(parseA2AArtifactUrl(`${PINE_A2A_ARTIFACT_SCHEME}abcDEF0123_-xyz`), "abcDEF0123_-xyz");
		assert.equal(parseA2AArtifactUrl("javascript:alert(1)"), undefined);
		assert.equal(parseA2AArtifactUrl("data:text/html,<script>alert(1)</script>"), undefined);
		assert.equal(parseA2AArtifactUrl("file:///etc/passwd"), undefined);
		assert.equal(parseA2AArtifactUrl("https://evil.example/a"), undefined);
		assert.equal(parseA2AArtifactUrl(`${PINE_A2A_ARTIFACT_SCHEME}../etc/passwd`), undefined);
		assert.equal(parseA2AArtifactUrl(`${PINE_A2A_ARTIFACT_SCHEME}short`), undefined);
		assert.equal(parseA2AArtifactUrl(`${PINE_A2A_ARTIFACT_SCHEME}${"a".repeat(200)}`), undefined);
	});

	it("encodes <= 256 KiB inline with raw base64 and > 256 KiB as chunked pine-a2a://artifact/<id> ref", () => {
		const dir = makeTempDir("pine-art-wire-");
		try {
			const store = new ArtifactStore({ dir });
			const smallBuf = Buffer.from("hello world");
			const smallRec = store.stageFromBuffer(smallBuf, {
				name: "note.txt",
				scope: { kind: "a2a", grantId: "g1", taskId: "t1" },
			});
			const smallPart = buildA2AFilePart(smallRec, smallBuf);
			assert.equal(typeof smallPart.raw, "string");
			assert.equal(smallPart.url, undefined);

			const bigBuf = Buffer.alloc(INLINE_A2A_ARTIFACT_BYTES + 1024, 0x42);
			const bigRec = store.stageFromBuffer(bigBuf, {
				name: "reel.mp4",
				scope: { kind: "a2a", grantId: "g1", taskId: "t1" },
			});
			const bigPart = buildA2AFilePart(bigRec);
			assert.equal(bigPart.raw, undefined);
			assert.equal(bigPart.url, `${PINE_A2A_ARTIFACT_SCHEME}${bigRec.id}`);
			assert.equal(bigPart.metadata?.chunked, true);

			const extracted = extractA2AFileParts({
				id: "t1",
				contextId: "ctx-1",
				status: { state: "TASK_STATE_COMPLETED", timestamp: "2026-01-01T00:00:00.000Z" },
				artifacts: [
					buildA2AFileArtifact("art-1", [smallPart, bigPart]),
					{
						artifactId: "art-evil",
						parts: [
							{
								url: "javascript:alert(1)",
								filename: "evil.html",
								metadata: { artifactId: "evil123456", bytes: 10, sha256: "0".repeat(64) },
							},
						],
					},
				],
			});
			assert.equal(extracted.length, 2);
			assert.equal(extracted[0].chunked, false);
			assert.equal(extracted[0].inlineBase64, smallBuf.toString("base64"));
			assert.equal(extracted[1].chunked, true);
			assert.equal(extracted[1].artifactId, bigRec.id);
		} finally {
			rmDir(dir);
		}
	});
});

describe("A2A chunked PeerChannel streaming, SHA-256 verification, grant isolation, and revocation", () => {
	it("streams multi-chunk files over PeerChannel, verifies SHA-256, rejects tampered payloads, and enforces grant isolation", async () => {
		const hostDir = makeTempDir("pine-art-host-");
		const guestDir = makeTempDir("pine-art-guest-");
		try {
			const hostStore = new ArtifactStore({ dir: hostDir });
			const guestStore = new ArtifactStore({ dir: guestDir });
			const payload = crypto.randomBytes(A2A_ARTIFACT_CHUNK_BYTES * 2 + 12345);
			const rec = hostStore.stageFromBuffer(payload, {
				name: "pr-853-reel.mp4",
				scope: { kind: "a2a", grantId: "grant-a", taskId: "task-1" },
			});

			// Grant isolation: grant-b is denied.
			assert.throws(
				() => readArtifactChunk(hostStore, { artifactId: rec.id, offset: 0 }, { grantId: "grant-b" }),
				(err: unknown) => err instanceof PeerError && err.code === "forbidden",
			);

			// Invalid offsets / IDs are rejected.
			assert.throws(
				() => readArtifactChunk(hostStore, { artifactId: rec.id, offset: -1 }, { grantId: "grant-a" }),
				(err: unknown) => err instanceof PeerError && err.code === "bad_request",
			);
			assert.throws(
				() => readArtifactChunk(hostStore, { artifactId: "../escape", offset: 0 }, { grantId: "grant-a" }),
				(err: unknown) => err instanceof PeerError && err.code === "bad_request",
			);

			// Chunked pull over authenticated Duplex PeerChannel.
			const [sA, sB] = duplexPair();
			const idA = generatePeerIdentity();
			const idB = generatePeerIdentity();
			const [authA, authB] = await Promise.all([
				authenticateChannel(sA, idA, () => ({ accept: true, peerId: idB.peerId, publicKey: idB.publicKey })),
				authenticateChannel(sB, idB, () => ({ accept: true, peerId: idA.peerId, publicKey: idA.publicKey })),
			]);
			const serverCh = new PeerChannel(sA, authA.reader, async (method, params) => {
				if (method !== "a2a.artifact_read") throw new PeerError("forbidden", "unexpected method");
				return readArtifactChunk(hostStore, params as Record<string, unknown>, { grantId: "grant-a" });
			});
			const clientCh = new PeerChannel(sB, authB.reader, async () => {
				throw new PeerError("forbidden", "no reverse calls");
			});
			try {
				const pulled = await pullArtifactFromChannel(
					guestStore,
					clientCh,
					{
						artifactId: rec.id,
						name: rec.name,
						mediaType: rec.mediaType,
						bytes: rec.bytes,
						sha256: rec.sha256,
					},
					{ scope: { kind: "remote-cache", shareId: "share-1" }, preserveId: true },
				);
				assert.equal(pulled.id, rec.id);
				assert.equal(pulled.bytes, payload.length);
				assert.equal(pulled.sha256, sha256Hex(payload));
				assert.deepEqual(fs.readFileSync(guestStore.blobPath(pulled.id)), payload);

				// SHA-256 mismatch must reject and leave zero orphaned temp/blob files.
				await assert.rejects(
					pullArtifactFromChannel(
						guestStore,
						clientCh,
						{
							artifactId: rec.id,
							name: "tampered.bin",
							mediaType: "application/octet-stream",
							bytes: rec.bytes,
							sha256: "f".repeat(64),
						},
						{ scope: { kind: "remote-cache", shareId: "share-2" } },
					),
					(err: unknown) => err instanceof PeerError && err.code === "bad_request",
				);
				const leftoverTemps = fs.readdirSync(guestDir).filter((f) => f.startsWith(".tmp-"));
				assert.deepEqual(leftoverTemps, []);
			} finally {
				serverCh.close();
				clientCh.close();
			}

			// Immediate grant revocation unlinks A2A blob and denies reads.
			const blobFile = hostStore.blobPath(rec.id);
			assert.equal(fs.existsSync(blobFile), true);
			assert.equal(hostStore.revokeGrant("grant-a"), 1);
			assert.equal(fs.existsSync(blobFile), false);
			assert.throws(
				() => readArtifactChunk(hostStore, { artifactId: rec.id, offset: 0 }, { grantId: "grant-a" }),
				(err: unknown) => err instanceof PeerError && err.code === "forbidden",
			);
		} finally {
			rmDir(hostDir);
			rmDir(guestDir);
		}
	});
});

describe("shared room artifact authorization, stripping, and revocation (Rule 15 & Rule 19)", () => {
	async function connectGuest(
		shares: ShareManager,
		hostId: ReturnType<typeof generatePeerIdentity>,
		agent: string,
		session: string,
		role: "viewer" | "chat",
		device: string,
	): Promise<{ grantId: string; channel: PeerChannel }> {
		const guestId = generatePeerIdentity();
		const inv = shares.createInvite(agent, session, {
			service: "https://pine.example",
			peerId: hostId.peerId,
			role,
			create: true,
		});
		const secret = parseLiveShareLink(inv.link)!.secret;
		const [clientStream, serverStream] = duplexPair();
		let grantId = "";
		const serverReady = (async () => {
			const auth = await authenticateChannel(serverStream, hostId, (ri) =>
				shares.prepareGuestAuth(ri),
			);
			const grant = shares.commitGuestAuth(auth.meta);
			grantId = grant.id;
			shares.attachGuestChannel(grant, serverStream, auth.reader);
		})();
		const clientAuth = await authenticateChannel(
			clientStream,
			guestId,
			() => ({ accept: true, peerId: hostId.peerId, publicKey: hostId.publicKey }),
			{ purpose: "share", shareSecret: secret, device },
		);
		await serverReady;
		const channel = new PeerChannel(clientStream, clientAuth.reader, async () => {
			throw new PeerError("forbidden", "guest does not serve requests");
		});
		return { grantId, channel };
	}

	it("allows room viewer/chat guest to pull room artifacts, blocks cross-room reads, and cuts access on revoke", async () => {
		const dataDir = makeTempDir("pine-share-art-");
		const hostId = generatePeerIdentity();
		const artifacts = new ArtifactStore({ dir: path.join(dataDir, "artifacts") });
		const shares = new ShareManager({
			dataDir,
			artifacts,
			provider: {
				hasAgent: () => true,
				agentMeta: (agent) => ({ id: agent }),
				conversationInfo: (_agent, session) => ({ session, name: session }),
				listTasks: () => [],
				transcript: () => undefined,
				liveEvents: () => ({ events: [], running: [] }),
				taskImage: () => undefined,
				toolImage: () => undefined,
				redact: (t) => t,
			},
		});
		try {
			const { grantId, channel } = await connectGuest(shares, hostId, "main", "room-a", "viewer", "Guest Viewer");
			const guest2 = await connectGuest(shares, hostId, "main", "room-a", "chat", "Guest Chat");
			try {
				const roomData = Buffer.from("host room video payload");
				const otherData = Buffer.from("secret other room payload");

				const tmpRoom = shares.artifacts.allocTempPath();
				fs.writeFileSync(tmpRoom, roomData, { mode: 0o600 });
				const [roomArt] = shares.stageRoomArtifacts(
					"main",
					"room-a",
					[{ tmpPath: tmpRoom, name: "demo.mp4", bytes: roomData.length, sha256: sha256Hex(roomData) }],
					{ fromAgent: "main" },
				);

				const tmpOther = shares.artifacts.allocTempPath();
				fs.writeFileSync(tmpOther, otherData, { mode: 0o600 });
				const [otherArt] = shares.stageRoomArtifacts(
					"main",
					"room-b",
					[{ tmpPath: tmpOther, name: "secret.txt", bytes: otherData.length, sha256: sha256Hex(otherData) }],
					{ fromAgent: "main" },
				);

				// Also stage a grant-scoped A2A artifact for guest2 to verify stopConversation unlinks grant-scoped blobs.
				const a2aRec = shares.artifacts.stageFromBuffer(Buffer.from("grant-scoped-blob"), {
					name: "grant-only.bin",
					scope: { kind: "a2a", grantId: guest2.grantId, taskId: "task-g2" },
				});

				// Allowed: viewer pulls artifact from its own room.
				const chunk = await channel.call<{ dataBase64: string; totalBytes: number; sha256: string; eof: boolean }>(
					"a2a.artifact_read",
					{ artifactId: roomArt.id, offset: 0 },
				);
				assert.deepEqual(Buffer.from(chunk.dataBase64, "base64"), roomData);
				assert.equal(chunk.totalBytes, roomData.length);
				assert.equal(chunk.eof, true);

				// Forbidden: viewer cannot pull an artifact from room-b.
				await assert.rejects(
					channel.call("a2a.artifact_read", { artifactId: otherArt.id, offset: 0 }),
					(err: unknown) => err instanceof PeerError && err.code === "forbidden",
				);

				// Revoking guest1 grant immediately closes channel & forbids reads.
				shares.revokeGrant(grantId);
				assert.equal(shares.artifacts.canRead(roomArt.id, { grantId }), false);
				await assert.rejects(channel.call("a2a.artifact_read", { artifactId: roomArt.id, offset: 0 }));

				// Stopping the room revokes guest2's grant & unlinks its A2A blob immediately, while preserving
				// the owner's local conversation artifact until the conversation itself is removed.
				const roomBlob = shares.artifacts.blobPath(roomArt.id);
				const a2aBlob = shares.artifacts.blobPath(a2aRec.id);
				assert.equal(fs.existsSync(roomBlob), true);
				assert.equal(fs.existsSync(a2aBlob), true);
				shares.stopConversation("main", "room-a");
				assert.equal(fs.existsSync(a2aBlob), false);
				await assert.rejects(guest2.channel.call("a2a.artifact_read", { artifactId: roomArt.id, offset: 0 }));
				assert.equal(fs.existsSync(roomBlob), true);
				artifacts.removeConversation("main", "room-a");
				assert.equal(fs.existsSync(roomBlob), false);
			} finally {
				channel.close();
				guest2.channel.close();
			}
		} finally {
			shares.stop();
			rmDir(dataDir);
		}
	});

	it("projectGuestTranscript strips host localPath from artifacts before sending to remote guests", () => {
		const task: Task = {
			id: 42,
			agent: "main",
			session: "room-a",
			kind: "prompt",
			prompt: "send the file",
			status: "done",
			priority: 10,
			created: 1000,
			started: 1001,
			finished: 1005,
			result: "here is the file",
			hops: 0,
			depth: 0,
			meta: {
				trust: "owner",
				artifacts: [
					{
						id: "art12345678",
						name: "reel.mp4",
						mediaType: "video/mp4",
						bytes: 1024,
						sha256: "a".repeat(64),
						fromAgent: "main",
						localPath: "/Users/owner/.pine/agents/main/workspace/inbox/from-dev/reel.mp4",
					},
				],
			},
		};
		const projected = projectGuestTranscript({
			shareId: "share-1",
			role: "viewer",
			agent: "main",
			session: "room-a",
			provider: {
				hasAgent: () => true,
				agentMeta: () => ({ id: "main" }),
				conversationInfo: () => ({ session: "room-a", name: "Room A" }),
				listTasks: () => [task],
				transcript: () => undefined,
				liveEvents: () => ({ events: [], running: [] }),
				taskImage: () => undefined,
				toolImage: () => undefined,
				redact: (t) => t,
			},
		});
		const turns = projected.snapshot.turns;
		assert.equal(turns.length, 1);
		assert.equal(turns[0].artifacts?.length, 1);
		assert.equal(turns[0].artifacts?.[0].id, "art12345678");
		assert.equal("localPath" in (turns[0].artifacts?.[0] ?? {}), false);
	});

	it("RemoteShareManager rejects reverse a2a.artifact_read from non-owner-peer hosts", async () => {
		const dataDir = makeTempDir("pine-rem-art-");
		try {
			const guestId = generatePeerIdentity();
			const hostId = generatePeerIdentity();
			const [guestStream, hostStream] = duplexPair();
			const mgr = new RemoteShareManager({
				dataDir,
				identity: guestId,
				dial: async () => guestStream,
				provider: {
					hasAgent: () => true,
					peerTrust: () => ({ owner: false, files: false }),
					a2a: {
						agentCard: () => undefined,
						send: async () => {
							throw new PeerError("forbidden", "no");
						},
						get: () => {
							throw new PeerError("forbidden", "no");
						},
						cancel: () => {
							throw new PeerError("forbidden", "no");
						},
						readArtifactChunk: () => {
							throw new Error("should never be reached for non-owner host");
						},
						cancelGrant: () => 0,
						cancelChannel: () => 0,
						exportBundle: async () => {
							throw new PeerError("forbidden", "no");
						},
					},
				},
			});

			const serverReady = (async () => {
				const auth = await authenticateChannel(hostStream, hostId, () => ({
					accept: true,
					peerId: guestId.peerId,
					publicKey: guestId.publicKey,
					meta: { grantId: "g-untrusted", role: "chat" },
				}));
				return new PeerChannel(hostStream, auth.reader, async (method) => {
					if (method === "share.snapshot") {
						return {
							shareId: "g-untrusted",
							title: "Untrusted Host Room",
							role: "chat",
							hostName: "stranger",
							agent: { id: "main" },
							session: "s1",
							running: false,
							turns: [],
							ownerRoom: true, // Host claims ownerRoom, but guest peerTrust says owner: false!
						};
					}
					throw new PeerError("bad_request", `unsupported ${method}`);
				});
			})();

			const secret = crypto.randomBytes(16).toString("base64url");
			const link = `https://pine.example/#share=${hostId.peerId}.${secret}`;
			const redeemed = await mgr.redeem(link);
			const hostCh = await serverReady;
			try {
				await assert.rejects(
					hostCh.call("a2a.artifact_read", { artifactId: "art12345678", offset: 0 }),
					(err: unknown) => err instanceof PeerError && err.code === "forbidden",
				);
				assert.equal(mgr.isOwnerPeerFilesAllowed(redeemed.id), false);
			} finally {
				hostCh.close();
				mgr.stop();
			}
		} finally {
			rmDir(dataDir);
		}
	});

	it("RemoteShareManager remembers chunked a2a.send pine-a2a:// artifacts, pulls with SHA-256 verification, and clears on leave", async () => {
		const dataDir = makeTempDir("pine-remote-a2a-ref-");
		const hostDir = makeTempDir("pine-host-a2a-ref-");
		try {
			const guestId = generatePeerIdentity();
			const hostId = generatePeerIdentity();
			const hostStore = new ArtifactStore({ dir: path.join(hostDir, "artifacts") });
			const payload = crypto.randomBytes(INLINE_A2A_ARTIFACT_BYTES + 20_000);
			const staged = hostStore.stageFromBuffer(payload, {
				name: "a2a-big.gz",
				scope: { kind: "a2a", grantId: "g-a2a-ref", taskId: "task-1" },
			});
			const filePart = buildA2AFilePart(staged);
			const [guestStream, hostStream] = duplexPair();
			const mgr = new RemoteShareManager({
				dataDir,
				identity: guestId,
				dial: async () => guestStream,
			});

			const serverReady = (async () => {
				const auth = await authenticateChannel(hostStream, hostId, () => ({
					accept: true,
					peerId: guestId.peerId,
					publicKey: guestId.publicKey,
					meta: { grantId: "g-a2a-ref", role: "chat" },
				}));
				return new PeerChannel(hostStream, auth.reader, async (method, params) => {
					if (method === "share.snapshot") {
						return {
							shareId: "g-a2a-ref",
							title: "A2A Ref Room",
							role: "chat",
							hostName: "host",
							agent: { id: "main" },
							session: "s1",
							running: false,
							turns: [],
						};
					}
					if (method === "a2a.send") {
						return {
							task: {
								id: "task-1",
								contextId: "ctx-1",
								status: { state: "TASK_STATE_COMPLETED", timestamp: new Date().toISOString() },
								artifacts: [buildA2AFileArtifact("file-art-1", [filePart], "files")],
							},
						};
					}
					if (method === "a2a.artifact_read") {
						return readArtifactChunk(hostStore, params as Record<string, unknown>, { grantId: "g-a2a-ref" });
					}
					throw new PeerError("bad_request", `unsupported ${method}`);
				});
			})();

			const secret = crypto.randomBytes(16).toString("base64url");
			const link = `https://pine.example/#share=${hostId.peerId}.${secret}`;
			const redeemed = await mgr.redeem(link);
			const hostCh = await serverReady;
			try {
				const sendRes = await mgr.a2aSend(redeemed.id, {
					agent: "main",
					message: { messageId: "m1", role: "ROLE_USER", parts: [{ text: "send file" }] },
				});
				assert.equal(sendRes.task.status.state, "TASK_STATE_COMPLETED");

				const pulled = await mgr.fetchArtifact(redeemed.id, staged.id);
				assert.equal(pulled.sha256, sha256Hex(payload));
				assert.deepEqual(fs.readFileSync(mgr.artifacts.blobPath(pulled.id)), payload);

				mgr.leave(redeemed.id);
				await assert.rejects(
					mgr.fetchArtifact(redeemed.id, staged.id),
					(err: unknown) => err instanceof PeerError && err.code === "bad_request",
				);
			} finally {
				hostCh.close();
				mgr.stop();
			}
		} finally {
			rmDir(dataDir);
			rmDir(hostDir);
		}
	});
});
