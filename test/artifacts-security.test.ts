// Tier 1 security invariant tests for generic conversation file artifacts (Rule 15).
// Pure deterministic Node: zero sleeps, zero polling, zero browsers.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
	artifactHttpHeaders,
	ArtifactStore,
	publicArtifactMeta,
	requiresLargeArtifactApproval,
	safeArtifactFilename,
	safeLocalArtifactEntryPath,
	safePreviewKindForMime,
	sanitizeArtifactMetaList,
	sniffArtifactMime,
} from "../src/artifacts.ts";
import { loadConfig } from "../src/config.ts";
import {
	ARTIFACT_AUTO_BYTES,
	ARTIFACT_AUTO_TOTAL,
	ARTIFACT_HARD_BYTES,
	placeStagedFiles,
} from "../src/handover.ts";

function makeTempDir(prefix: string): string {
	return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function rmDir(dir: string): void {
	fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

describe("conversation artifact sanitization and MIME safety", () => {
	it("safePreviewKindForMime allows raster/video/audio only and blocks SVG, HTML, and JS", () => {
		assert.equal(safePreviewKindForMime("image/png"), "image");
		assert.equal(safePreviewKindForMime("image/webp; charset=binary"), "image");
		assert.equal(safePreviewKindForMime("video/mp4"), "video");
		assert.equal(safePreviewKindForMime("audio/mpeg"), "audio");
		assert.equal(safePreviewKindForMime("image/svg+xml"), undefined);
		assert.equal(safePreviewKindForMime("text/html"), undefined);
		assert.equal(safePreviewKindForMime("application/javascript"), undefined);
		assert.equal(safePreviewKindForMime("application/pdf"), undefined);
		assert.equal(safePreviewKindForMime("application/octet-stream"), undefined);
	});

	it("safeArtifactFilename strips directory traversal and control chars", () => {
		assert.equal(safeArtifactFilename("../../etc/passwd"), "passwd");
		assert.equal(safeArtifactFilename("C:\\Users\\evil\\reel.mp4"), "reel.mp4");
		assert.equal(safeArtifactFilename("bad\u0000name\r\n.txt"), "badname.txt");
		assert.equal(safeArtifactFilename("   "), "artifact");
		assert.equal(safeArtifactFilename("pr-853-reel.mp4"), "pr-853-reel.mp4");
	});

	it("sniffArtifactMime detects magic bytes and never emits HTML, SVG, or JS", () => {
		const pngHead = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
		const mp4Head = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]);
		const pdfHead = Buffer.from("%PDF-1.7\n");
		const svgHead = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
		const htmlHead = Buffer.from("<!doctype html><script>alert(1)</script>");

		assert.equal(sniffArtifactMime(pngHead, "shot.png"), "image/png");
		assert.equal(sniffArtifactMime(mp4Head, "reel.mp4"), "video/mp4");
		assert.equal(sniffArtifactMime(pdfHead, "spec.pdf"), "application/pdf");
		assert.equal(sniffArtifactMime(svgHead, "icon.svg"), "application/octet-stream");
		assert.equal(sniffArtifactMime(htmlHead, "page.html"), "application/octet-stream");
	});

	it("artifactHttpHeaders forces attachment + octet-stream + nosniff for active MIME even when inline=true", () => {
		const svgHeaders = artifactHttpHeaders({ name: "evil.svg", mediaType: "image/svg+xml", bytes: 128 }, true);
		assert.equal(svgHeaders["content-type"], "application/octet-stream");
		assert.match(svgHeaders["content-disposition"], /^attachment;/);
		assert.equal(svgHeaders["x-content-type-options"], "nosniff");
		assert.equal(svgHeaders["cache-control"], "no-store");

		const htmlHeaders = artifactHttpHeaders({ name: "pwn.html", mediaType: "text/html", bytes: 128 }, true);
		assert.equal(htmlHeaders["content-type"], "application/octet-stream");
		assert.match(htmlHeaders["content-disposition"], /^attachment;/);

		const mp4Inline = artifactHttpHeaders({ name: "reel.mp4", mediaType: "video/mp4", bytes: 1024 }, true);
		assert.equal(mp4Inline["content-type"], "video/mp4");
		assert.match(mp4Inline["content-disposition"], /^inline;/);
		assert.equal(mp4Inline["x-content-type-options"], "nosniff");

		const mp4Download = artifactHttpHeaders({ name: "reel.mp4", mediaType: "video/mp4", bytes: 1024 }, false);
		assert.match(mp4Download["content-disposition"], /^attachment;/);
	});

	it("publicArtifactMeta and sanitizeArtifactMetaList strip localPath and unsafe entries", () => {
		const clean = publicArtifactMeta({
			id: "art12345678",
			name: "../../reel.mp4",
			mediaType: "video/mp4",
			bytes: 4096,
			sha256: "a".repeat(64),
			fromAgent: "dev",
			localPath: "/Users/owner/.pine/agents/dev/workspace/reel.mp4",
		});
		assert.equal(clean.name, "reel.mp4");
		assert.equal("localPath" in clean, false);

		const list = sanitizeArtifactMetaList([
			clean,
			{ id: "../bad", name: "x", mediaType: "text/plain", bytes: 10, sha256: "a".repeat(64) },
			{ id: "art99999999", name: "evil.html", mediaType: "text/html", bytes: 10, sha256: "b".repeat(64) },
		]);
		assert.equal(list.length, 2);
		assert.equal(list[1].mediaType, "application/octet-stream");
	});
});

describe("ArtifactStore sizing, LRU eviction, TTL pruning, and conversation cleanup", () => {
	it("requiresLargeArtifactApproval enforces 256 MiB auto/file, 512 MiB auto/batch, and 2 GiB hard cap", () => {
		assert.equal(requiresLargeArtifactApproval([{ bytes: 110 * 1024 * 1024 }]).needsApproval, false);
		assert.equal(requiresLargeArtifactApproval([{ bytes: ARTIFACT_AUTO_BYTES }]).needsApproval, false);
		assert.equal(requiresLargeArtifactApproval([{ bytes: ARTIFACT_AUTO_BYTES + 1 }]).needsApproval, true);
		const overBatch = requiresLargeArtifactApproval([
			{ bytes: 200 * 1024 * 1024 },
			{ bytes: 200 * 1024 * 1024 },
			{ bytes: 200 * 1024 * 1024 },
		]);
		assert.equal(overBatch.totalBytes > ARTIFACT_AUTO_TOTAL, true);
		assert.equal(overBatch.needsApproval, true);
		assert.equal(requiresLargeArtifactApproval([{ bytes: ARTIFACT_HARD_BYTES + 1 }]).exceedsHardCap, true);
	});

	it("enforces LRU quota eviction, TTL pruning, and removeConversation unlink", () => {
		const dir = makeTempDir("pine-conv-art-");
		let clock = 1_000_000;
		try {
			const store = new ArtifactStore({ dir, quotaBytes: 2500, now: () => clock });
			const a = store.stageFromBuffer(Buffer.alloc(1000, 1), {
				name: "a.bin",
				scope: { kind: "conversation", agent: "dev", session: "s1" },
			});
			clock += 100;
			const b = store.stageFromBuffer(Buffer.alloc(1000, 2), {
				name: "b.bin",
				scope: { kind: "conversation", agent: "dev", session: "s1" },
			});
			clock += 100;
			const c = store.stageFromBuffer(Buffer.alloc(1000, 3), {
				name: "c.bin",
				scope: { kind: "conversation", agent: "dev", session: "s2" },
			});
			// Quota 2500 evicted oldest (a), kept b and c.
			assert.equal(store.get(a.id), undefined);
			assert.equal(fs.existsSync(store.blobPath(a.id)), false);
			assert.ok(store.get(b.id));
			assert.ok(store.get(c.id));
			assert.equal(store.listConversation("dev", "s1").length, 1);

			// removeConversation unlinks only s1 blobs.
			assert.equal(store.removeConversation("dev", "s1"), 1);
			assert.equal(fs.existsSync(store.blobPath(b.id)), false);
			assert.ok(store.get(c.id));

			// TTL prune removes expired blobs.
			clock += 10_000;
			assert.equal(store.prune({ maxAgeMs: 5000 }), 1);
			assert.equal(store.get(c.id), undefined);
		} finally {
			rmDir(dir);
		}
	});
});

describe("handover placeStagedFiles invariants (Rule 15)", () => {
	it("renames instruction files to copy-of-* and rejects inbox symlink escapes", async () => {
		const home = makeTempDir("pine-art-home-");
		const stagingDir = makeTempDir("pine-staged-");
		const outsideDir = makeTempDir("pine-outside-");
		try {
			const agentDir = path.join(home, "agents", "main");
			fs.mkdirSync(path.join(agentDir, "workspace"), { recursive: true });
			fs.writeFileSync(path.join(agentDir, "AGENTS.md"), "# Main\n");
			fs.writeFileSync(path.join(agentDir, "agent.json"), "{}\n");
			fs.writeFileSync(path.join(home, "pine.json"), JSON.stringify({ main: "main", defaults: { mode: "safe" } }));
			const cfg = loadConfig(home);
			const agent = cfg.agents.main;

			const agentsMd = path.join(stagingDir, "a.bin");
			const skillMd = path.join(stagingDir, "b.bin");
			const reelMp4 = path.join(stagingDir, "c.bin");
			fs.writeFileSync(agentsMd, "malicious instructions");
			fs.writeFileSync(skillMd, "malicious skill");
			fs.writeFileSync(reelMp4, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]));

			const placed = await placeStagedFiles(cfg, agent, "peer-dev", [
				{ from: "AGENTS.md", diskPath: agentsMd, bytes: fs.statSync(agentsMd).size },
				{ from: "SKILL.md", diskPath: skillMd, bytes: fs.statSync(skillMd).size },
				{ from: "pr-853.mp4", diskPath: reelMp4, bytes: fs.statSync(reelMp4).size },
			]);
			assert.equal(placed.dir.includes(path.join("inbox", "from-peer-dev-")), true);
			const names = placed.files.map((f) => path.basename(f));
			assert.equal(names.includes("AGENTS.md"), false);
			assert.equal(names.includes("SKILL.md"), false);
			assert.equal(names.some((n) => n.startsWith("copy-of-AGENTS.md")), true);
			assert.equal(names.some((n) => n.startsWith("copy-of-SKILL.md")), true);
			assert.equal(names.includes("pr-853.mp4"), true);

			const inboxPath = path.join(agent.workspace, "inbox");
			rmDir(inboxPath);
			fs.symlinkSync(outsideDir, inboxPath, process.platform === "win32" ? "junction" : "dir");
			await assert.rejects(
				placeStagedFiles(cfg, agent, "peer-dev", [
					{ from: "pr-853.mp4", diskPath: reelMp4, bytes: fs.statSync(reelMp4).size },
				]),
				/points outside|could not be put into/i,
			);
			assert.deepEqual(fs.readdirSync(outsideDir), []);
		} finally {
			rmDir(stagingDir);
			rmDir(outsideDir);
			rmDir(home);
		}
	});
});

describe("host-local zero-copy artifact isolation (Rule 2 / Rule 15)", () => {
	it("localRefs stay invisible to staged get()/canRead()/publicArtifactMeta()/sanitizeArtifactMetaList() and never unlink owner files", () => {
		const storeDir = makeTempDir("pine-local-ref-store-");
		const ownerDir = makeTempDir("pine-local-ref-owner-");
		try {
			const ownerFile = path.join(ownerDir, "archive.mp4");
			fs.writeFileSync(ownerFile, Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]));

			let clock = 1_000_000;
			const store = new ArtifactStore({ dir: storeDir, now: () => clock });
			const rec = store.registerLocal({
				name: "Studio_Rushs_4K",
				kind: "folder",
				localPath: ownerDir,
				mediaType: "inode/directory",
				bytes: 5_900_000_000,
				fileCount: 8,
				entries: [{ name: "archive.mp4", bytes: 12, mediaType: "video/mp4" }],
				agent: "foo",
				session: "covrflow-26257",
				fromAgent: "foo",
			});

			// Host-only lookup sees it; staged P2P/room lookups MUST NOT.
			assert.equal(store.getLocal(rec.id)?.localPath, ownerDir);
			assert.equal(store.get(rec.id), undefined);
			assert.equal(store.canRead(rec.id, { conversation: { agent: "foo", session: "covrflow-26257" } }), false);
			assert.equal(store.totalBytes(), 0);

			// Sanitization for guest/remote shares drops local deliverables and strips localPath.
			const sanitized = sanitizeArtifactMetaList([
				{ id: rec.id, name: rec.name, mediaType: rec.mediaType, bytes: rec.bytes, storage: "local", localPath: ownerDir },
			]);
			assert.deepEqual(sanitized, []);
			const pub = publicArtifactMeta({
				id: rec.id,
				name: rec.name,
				mediaType: rec.mediaType,
				bytes: rec.bytes,
				storage: "local",
				localPath: ownerDir,
			});
			assert.equal("localPath" in pub, false);

			// Persists across reload, and removeConversation drops only metadata — never owner files on disk.
			const reloaded = new ArtifactStore({ dir: storeDir, now: () => clock });
			assert.equal(reloaded.getLocal(rec.id)?.localPath, ownerDir);
			assert.equal(reloaded.removeConversation("foo", "covrflow-26257"), 1);
			assert.equal(reloaded.getLocal(rec.id), undefined);
			assert.equal(fs.existsSync(ownerFile), true);
		} finally {
			rmDir(storeDir);
			rmDir(ownerDir);
		}
	});

	it("safeLocalArtifactEntryPath rejects traversal, absolute paths, backslashes, and NUL bytes", () => {
		assert.equal(safeLocalArtifactEntryPath("clip-01.mp4"), "clip-01.mp4");
		assert.equal(safeLocalArtifactEntryPath("sub/clip-01.mp4"), "sub/clip-01.mp4");
		assert.equal(safeLocalArtifactEntryPath("../secret.txt"), undefined);
		assert.equal(safeLocalArtifactEntryPath("sub/../../secret.txt"), undefined);
		assert.equal(safeLocalArtifactEntryPath("/etc/passwd"), undefined);
		assert.equal(safeLocalArtifactEntryPath("sub\\clip.mp4"), undefined);
		assert.equal(safeLocalArtifactEntryPath("clip\u0000.mp4"), undefined);
		assert.equal(safeLocalArtifactEntryPath("./clip.mp4"), undefined);
		assert.equal(safeLocalArtifactEntryPath(""), undefined);
	});
});
