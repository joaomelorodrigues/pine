// Pure Tier 1 security unit tests for Phase 2 P2P catalogs & A2A bundle cloning.
// Zero daemon, zero harness(), zero subprocess, zero timers (TESTS.md).
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { A2AWebRTCHost, cardIsExportable, MAX_A2A_BUNDLE_BYTES } from "../src/a2a-webrtc.ts";
import { loadConfig } from "../src/config.ts";
import { unpackVerifiedP2PBundle } from "../src/p2p-catalog.ts";
import { PeerError } from "../src/peer-protocol.ts";
import { extractZipToDir, readZipEntries, zipBuffer } from "../src/zip.ts";
import { sanitizeA2AExternalHref, sanitizeA2AInterfaceUri } from "../src/a2a-sanitize.ts";

function makeTempHome(): string {
	return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-p2p-sec-")));
}

function cleanupDir(dir: string): void {
	fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

function writeAgentHome(home: string, agentId: string, agentJson: Record<string, unknown>, files: Record<string, string> = {}): void {
	fs.mkdirSync(path.join(home, "agents", agentId, "workspace"), { recursive: true });
	fs.writeFileSync(path.join(home, "pine.json"), JSON.stringify({ main: agentId, defaults: { model: "anthropic/claude-sonnet-4-6" } }), "utf8");
	fs.writeFileSync(path.join(home, "agents", agentId, "agent.json"), JSON.stringify(agentJson, null, 2), "utf8");
	for (const [rel, content] of Object.entries(files)) {
		const target = path.join(home, "agents", agentId, "workspace", rel);
		fs.mkdirSync(path.dirname(target), { recursive: true });
		fs.writeFileSync(target, content, "utf8");
	}
}

function makeHost(home: string) {
	const cfg = loadConfig(home);
	const noopBus = { subscribe: () => () => {} } as any;
	const noopLog = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } as any;
	const host = new A2AWebRTCHost({
		cfg,
		manager: { submit: () => ({ id: 1, session: "a2a-1" }), wait: async () => ({ status: "done", text: "" }), cancel: () => {} } as any,
		bus: noopBus,
		tasks: { get: () => undefined } as any,
		peerId: "peer-host-sec-test",
		log: noopLog,
	});
	return { cfg, host };
}

test("a2a.bundle enforces strict double opt-in and never leaks MEMORY.md or .env secrets", async () => {
	const home = makeTempHome();
	try {
		const secretVal = "sk-live-secret-token-9876543210abcdef";
		fs.writeFileSync(path.join(home, ".env"), `MY_API_KEY=${secretVal}\n`, { mode: 0o600 });

		// 1. a2a.enabled=true without exportable=true MUST be rejected (default false).
		writeAgentHome(
			home,
			"locked",
			{ description: "Locked agent", a2a: { enabled: true } },
			{ "AGENTS.md": "# Locked\n", "MEMORY.md": "PRIVATE PERSONAL MEMORY" },
		);
		let { host } = makeHost(home);
		const lockedCard = host.agentCard("locked");
		assert.ok(lockedCard);
		assert.equal(cardIsExportable(lockedCard), false);
		await assert.rejects(() => host.exportBundle("locked"), (err: unknown) => err instanceof PeerError && err.code === "forbidden");
		host.stop();

		// 2. a2a.enabled=true + exportable=true exports secret-free bundle and excludes MEMORY.md.
		writeAgentHome(
			home,
			"shareable",
			{ description: "Shareable agent", a2a: { enabled: true, exportable: true } },
			{ "AGENTS.md": "# Shareable\nSafe instructions.\n", "MEMORY.md": "PRIVATE PERSONAL MEMORY MUST NEVER LEAVE" },
		);
		({ host } = makeHost(home));
		const shareableCard = host.agentCard("shareable");
		assert.ok(shareableCard);
		assert.equal(cardIsExportable(shareableCard), true);

		const bundle = await host.exportBundle("shareable");
		assert.equal(bundle.agent, "shareable");
		const entries = readZipEntries(Buffer.from(bundle.zipBase64, "base64"));
		const names = entries.map((e) => e.name);
		assert.ok(names.some((n) => n.endsWith("AGENTS.md")));
		assert.equal(names.some((n) => /MEMORY\.md|\.env/i.test(n)), false);
		const allText = entries.map((e) => e.data.toString("utf8")).join("\n");
		assert.equal(allText.includes("PRIVATE PERSONAL MEMORY"), false);
		assert.equal(allText.includes(secretVal), false);
		host.stop();

		// 3. Hardcoded .env secret inside workspace file MUST block export.
		writeAgentHome(
			home,
			"leaky",
			{ description: "Leaky agent", a2a: { enabled: true, exportable: true } },
			{ "AGENTS.md": `# Leaky\nDo not leak ${secretVal}\n` },
		);
		({ host } = makeHost(home));
		await assert.rejects(() => host.exportBundle("leaky"), (err: unknown) => err instanceof PeerError && err.code === "bad_request");
		host.stop();
	} finally {
		cleanupDir(home);
	}
});

test("readZipEntries & unpackVerifiedP2PBundle reject zip-slip, symlinks, CRC tampering, SHA-256 mismatch, and size caps", async () => {
	const tmp = makeTempHome();
	try {
		// Craft a minimal valid zip, then mutate filename in CD to `../evil.txt` (zip-slip).
		const validZip = await zipBuffer([{ name: "safe/hello.txt", data: Buffer.from("hello world", "utf8") }]);
		const slipZip = Buffer.from(validZip);
		const nameIdx = slipZip.lastIndexOf(Buffer.from("safe/hello.txt"));
		assert.ok(nameIdx > 0);
		Buffer.from("../a/hello.txt").copy(slipZip, nameIdx);
		assert.throws(() => readZipEntries(slipZip), /invalid archive entry name/i);

		// Mutate Unix external attributes in central directory to symlink (0o120777 << 16).
		const symZip = Buffer.from(validZip);
		const cdSig = symZip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
		assert.ok(cdSig >= 0);
		symZip.writeUInt32LE((0o120777 << 16) >>> 0, cdSig + 38);
		assert.throws(() => readZipEntries(symZip), /symlink/i);

		// Mutate CRC-32 to verify integrity check catches corruption.
		const badCrc = Buffer.from(validZip);
		badCrc.writeUInt32LE((badCrc.readUInt32LE(cdSig + 16) ^ 0xffffffff) >>> 0, cdSig + 16);
		assert.throws(() => readZipEntries(badCrc), /CRC mismatch/i);

		// Archive size cap enforcement.
		assert.throws(() => readZipEntries(validZip, { maxArchiveBytes: 10 }), /exceeds 10 byte limit/i);

		// unpackVerifiedP2PBundle rejects SHA-256 mismatch and oversized base64.
		const sha = crypto.createHash("sha256").update(validZip).digest("hex");
		assert.throws(
			() =>
				unpackVerifiedP2PBundle({
					agent: "x",
					filename: "x.zip",
					sha256: "0".repeat(64),
					bytes: validZip.length,
					zipBase64: validZip.toString("base64"),
				}),
			(err: unknown) => err instanceof PeerError && /SHA-256/i.test(err.message),
		);
		assert.throws(
			() =>
				unpackVerifiedP2PBundle({
					agent: "x",
					filename: "x.zip",
					sha256: sha,
					bytes: MAX_A2A_BUNDLE_BYTES + 1,
					zipBase64: "A".repeat(Math.ceil((MAX_A2A_BUNDLE_BYTES * 4) / 3) + 100),
				}),
			(err: unknown) => err instanceof PeerError && /byte limit/i.test(err.message),
		);

		// Valid zip extracts cleanly and strips single top-level wrapper folder.
		const out = extractZipToDir(validZip, path.join(tmp, "extracted"));
		assert.deepEqual(out.files, ["hello.txt"]);
		assert.equal(fs.readFileSync(path.join(out.rootDir, "hello.txt"), "utf8"), "hello world");
	} finally {
		cleanupDir(tmp);
	}
});

test("A2A UI URL sanitizers allow safe https/http/pine-p2p URIs and block javascript:/data:/file: XSS payloads", () => {
	assert.equal(sanitizeA2AExternalHref("https://github.com/pmndre/pine"), "https://github.com/pmndre/pine");
	assert.equal(sanitizeA2AExternalHref("http://localhost:8080/report"), "http://localhost:8080/report");
	assert.equal(sanitizeA2AExternalHref("javascript:alert(1)"), undefined);
	assert.equal(sanitizeA2AExternalHref("JAVASCRIPT:alert(1)"), undefined);
	assert.equal(sanitizeA2AExternalHref("data:text/html,<script>alert(1)</script>"), undefined);
	assert.equal(sanitizeA2AExternalHref("vbscript:msgbox(1)"), undefined);
	assert.equal(sanitizeA2AExternalHref("file:///etc/passwd"), undefined);
	assert.equal(sanitizeA2AExternalHref("//evil.example/payload"), undefined);
	assert.equal(sanitizeA2AExternalHref("https://example.com/\ninjected"), undefined);

	assert.equal(sanitizeA2AInterfaceUri("pine-p2p://peer-123/scout"), "pine-p2p://peer-123/scout");
	assert.equal(sanitizeA2AInterfaceUri("javascript:alert(1)"), undefined);
	assert.equal(sanitizeA2AInterfaceUri("pine-p2p://peer-123/../../etc/passwd"), undefined);
});
