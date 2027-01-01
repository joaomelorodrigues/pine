// Pure Tier 1 security unit tests for Phase 3 ARD v1.0 / AI Catalog v0.9 federated catalog adapter.
// Zero daemon, zero harness(), zero real network, zero timers (TESTS.md).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { addCatalog, installFromCatalog } from "../src/agent-catalog.ts";
import {
	assertSafeArdUrl,
	extractRemoteMcpFromCard,
	generateAiCatalogDocument,
	inspectLocalArdCatalog,
	MAX_ARD_NESTING_DEPTH,
	MEDIA_A2A_AGENT_CARD,
	MEDIA_AGENT_PLUGINS_ZIP,
	MEDIA_AI_CATALOG,
	MEDIA_MCP_SERVER_CARD,
	parseArdDocument,
	parseArdLinkHeader,
	resolveRemoteArdCatalog,
} from "../src/ard-catalog.ts";
import { loadConfig } from "../src/config.ts";
import { zipBuffer } from "../src/zip.ts";

function makeTempDir(prefix = "pine-ard-sec-"): string {
	return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function cleanupDir(dir: string): void {
	fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

test("assertSafeArdUrl & parseArdLinkHeader enforce HTTPS-only and block private, loopback, metadata, and XSS URLs", () => {
	assert.equal(assertSafeArdUrl("https://catalog.example.com/.well-known/ai-catalog.json"), "https://catalog.example.com/.well-known/ai-catalog.json");

	for (const bad of [
		"http://catalog.example.com/.well-known/ai-catalog.json",
		"https://user:pass@catalog.example.com/ai-catalog.json",
		"https://127.0.0.1/ai-catalog.json",
		"https://[::1]/ai-catalog.json",
		"https://localhost/ai-catalog.json",
		"https://foo.local/ai-catalog.json",
		"https://10.0.0.5/ai-catalog.json",
		"https://172.16.0.1/ai-catalog.json",
		"https://192.168.1.10/ai-catalog.json",
		"https://169.254.169.254/latest/meta-data/",
		"https://metadata.google.internal/computeMetadata/v1/",
		"javascript:alert(1)",
		"file:///etc/passwd",
		"data:application/json,{}",
		"https://catalog.example.com/\ninjected",
	]) {
		assert.throws(() => assertSafeArdUrl(bad), `expected rejection for ${bad}`);
	}

	const links = parseArdLinkHeader(
		'<https://catalog.example.com/custom.json>; rel="ai-catalog", </alt.json>; rel="ard", <http://127.0.0.1/evil.json>; rel="ai-catalog", <javascript:alert(1)>; rel="ard", <https://other.example.com/page>; rel="alternate"',
		"https://catalog.example.com/",
	);
	assert.deepEqual(links, ["https://catalog.example.com/custom.json", "https://catalog.example.com/alt.json"]);
});

test("parseArdDocument enforces ARD §4.3 url-XOR-data exclusivity, sanitizes entry URIs, and tolerates JSON-LD @context", () => {
	const parsed = parseArdDocument({
		specVersion: "0.9",
		host: "catalog.example.com",
		entries: [
			// Valid plugin zip entry with custom JSON-LD @context namespace.
			{
				"@context": { acme: "https://acme.example/vocab#" },
				identifier: "urn:air:acme.example:scout:plugin",
				displayName: "scout",
				type: MEDIA_AGENT_PLUGINS_ZIP,
				url: "https://catalog.example.com/bundles/scout.zip",
				version: "1.2.0",
				capabilities: ["web-research"],
				"acme:tier": "community",
			},
			// Valid pine-p2p A2A AgentCard URI (discovery only, non-installable).
			{
				identifier: "urn:air:acme.example:peer-bot:agent",
				type: MEDIA_A2A_AGENT_CARD,
				url: "pine-p2p://peer-abc123/peer-bot",
			},
			// Invalid: carries BOTH url and data (violates ARD §4.3).
			{
				identifier: "urn:air:acme.example:both",
				type: MEDIA_MCP_SERVER_CARD,
				url: "https://catalog.example.com/mcp.json",
				data: { name: "both" },
			},
			// Invalid: carries NEITHER url nor data.
			{
				identifier: "urn:air:acme.example:neither",
				type: MEDIA_MCP_SERVER_CARD,
			},
			// Invalid: unsafe javascript: url.
			{
				identifier: "urn:air:acme.example:xss",
				type: MEDIA_AGENT_PLUGINS_ZIP,
				url: "javascript:alert(1)",
			},
			// Invalid: SSRF private IP url.
			{
				identifier: "urn:air:acme.example:ssrf",
				type: MEDIA_AGENT_PLUGINS_ZIP,
				url: "https://127.0.0.1/evil.zip",
			},
		],
	});

	assert.equal(parsed.entries.length, 2);
	assert.equal(parsed.entries[0]?.displayName, "scout");
	assert.equal(parsed.entries[0]?.installable, true);
	assert.equal(parsed.entries[1]?.displayName, "peer-bot");
	assert.equal(parsed.entries[1]?.installable, false);
	assert.equal(parsed.warnings.length, 4);
});

test("resolveRemoteArdCatalog resolves both well-known paths, stops cycles, and enforces nesting depth <= 4", async () => {
	const docs = new Map<string, string>([
		[
			"https://fed.example.com/.well-known/ai-catalog.json",
			JSON.stringify({
				specVersion: "0.9",
				entries: [
					{
						identifier: "urn:air:fed.example.com:shared:plugin",
						displayName: "shared",
						type: MEDIA_AGENT_PLUGINS_ZIP,
						url: "https://fed.example.com/shared-1.0.zip",
						version: "1.0.0",
					},
					{
						identifier: "urn:air:fed.example.com:nested-1",
						type: MEDIA_AI_CATALOG,
						url: "https://fed.example.com/n1.json",
					},
				],
			}),
		],
		[
			"https://fed.example.com/.well-known/ard.json",
			JSON.stringify({
				specVersion: "0.9",
				entries: [
					{
						identifier: "urn:air:fed.example.com:shared:plugin",
						displayName: "shared",
						type: MEDIA_AGENT_PLUGINS_ZIP,
						url: "https://fed.example.com/shared-2.0.zip",
						version: "2.0.0",
					},
					{
						identifier: "urn:air:fed.example.com:ard-only:mcp",
						displayName: "weather",
						type: MEDIA_MCP_SERVER_CARD,
						url: "https://fed.example.com/weather.json",
					},
				],
			}),
		],
	]);

	// Build a nested chain of depth 6 plus a cycle back to /.well-known/ai-catalog.json.
	for (let d = 1; d <= 6; d++) {
		docs.set(
			`https://fed.example.com/n${d}.json`,
			JSON.stringify({
				specVersion: "0.9",
				entries: [
					{
						identifier: `urn:air:fed.example.com:lvl${d}`,
						displayName: `lvl${d}`,
						type: MEDIA_MCP_SERVER_CARD,
						url: `https://fed.example.com/lvl${d}.json`,
					},
					{
						identifier: "urn:air:fed.example.com:cycle",
						type: MEDIA_AI_CATALOG,
						url: "https://fed.example.com/.well-known/ai-catalog.json",
					},
					{
						identifier: `urn:air:fed.example.com:nested-${d + 1}`,
						type: MEDIA_AI_CATALOG,
						url: `https://fed.example.com/n${d + 1}.json`,
					},
				],
			}),
		);
	}

	const fetchedUrls: string[] = [];
	const mockFetcher = async (url: string) => {
		fetchedUrls.push(url);
		const body = docs.get(url);
		if (!body) return { status: 404, url, body: "" };
		return { status: 200, url, body };
	};

	const resolved = await resolveRemoteArdCatalog("ard:https://fed.example.com", mockFetcher);
	const ids = new Set(resolved.entries.map((e) => e.identifier));

	// Both well-known paths resolved and duplicate identifier reconciled to newer version.
	assert.equal(resolved.entries.find((e) => e.identifier === "urn:air:fed.example.com:shared:plugin")?.version, "2.0.0");
	assert.ok(ids.has("urn:air:fed.example.com:ard-only:mcp"));
	// Depth 1..MAX_ARD_NESTING_DEPTH ingested; depth > MAX_ARD_NESTING_DEPTH blocked.
	assert.ok(ids.has(`urn:air:fed.example.com:lvl${MAX_ARD_NESTING_DEPTH}`));
	assert.equal(ids.has(`urn:air:fed.example.com:lvl${MAX_ARD_NESTING_DEPTH + 1}`), false);
	assert.equal(resolved.truncated, true);
	// Cycle was detected without re-fetching root catalog.
	assert.equal(fetchedUrls.filter((u) => u === "https://fed.example.com/.well-known/ai-catalog.json").length, 1);
});

test("local ARD catalog rejects path traversal and zip-slip plugin archives before touching pine home", async () => {
	const tmp = makeTempDir();
	const home = path.join(tmp, "home");
	const catDir = path.join(tmp, "catalog");
	try {
		fs.mkdirSync(path.join(home, "agents", "main", "workspace"), { recursive: true });
		fs.writeFileSync(path.join(home, "pine.json"), JSON.stringify({ main: "main", defaults: { model: "anthropic/claude-sonnet-4-6" } }), "utf8");
		fs.writeFileSync(path.join(home, "agents", "main", "agent.json"), JSON.stringify({ description: "Main" }), "utf8");

		// Craft a zip-slip archive inside local ARD catalog.
		fs.mkdirSync(path.join(catDir, ".well-known"), { recursive: true });
		const validZip = await zipBuffer([{ name: "safe/plugin.json", data: Buffer.from("{}", "utf8") }]);
		const slipZip = Buffer.from(validZip);
		const idx = slipZip.lastIndexOf(Buffer.from("safe/plugin.json"));
		assert.ok(idx > 0);
		Buffer.from("../a/plugin.json").copy(slipZip, idx);
		fs.writeFileSync(path.join(catDir, "evil.zip"), slipZip);

		fs.writeFileSync(
			path.join(catDir, ".well-known", "ai-catalog.json"),
			JSON.stringify({
				specVersion: "0.9",
				host: "local.test",
				entries: [
					{
						identifier: "urn:air:local.test:evil:plugin",
						displayName: "evil",
						type: MEDIA_AGENT_PLUGINS_ZIP,
						url: "evil.zip",
					},
					{
						identifier: "urn:air:local.test:escape:plugin",
						displayName: "escape",
						type: MEDIA_AGENT_PLUGINS_ZIP,
						url: "../outside.zip",
					},
					{
						identifier: "urn:air:local.test:card:agent",
						displayName: "card-only",
						type: MEDIA_A2A_AGENT_CARD,
						url: "https://example.com/card.json",
					},
				],
			}),
			"utf8",
		);

		const inspected = inspectLocalArdCatalog(catDir);
		assert.equal(inspected.entries.length, 3);

		const cfg = loadConfig(home);
		await addCatalog(cfg, { id: "local-ard", source: catDir, format: "ard", refresh: true });

		await assert.rejects(() => installFromCatalog(cfg, "local-ard", "evil", { dryRun: true }), /invalid archive entry name/i);
		await assert.rejects(() => installFromCatalog(cfg, "local-ard", "escape", { dryRun: true }), /escapes|relative/i);
		await assert.rejects(() => installFromCatalog(cfg, "local-ard", "card-only", { dryRun: true }), /discovery-only/i);

		// Verify generator emits a valid AI Catalog document that round-trips through parseArdDocument.
		const generated = generateAiCatalogDocument({
			publisher: "pmndre.dev",
			bundleBaseUrl: "https://github.com/pmndre/pine-agents/releases/latest/download",
			entries: [{ name: "pine-social", version: "1.0.1", description: "Social agent", skills: ["pr-reel"], mcpServers: [] }],
		});
		const roundTrip = parseArdDocument(generated);
		assert.equal(roundTrip.entries.length, 1);
		assert.equal(roundTrip.entries[0]?.installable, true);
		assert.equal(roundTrip.warnings.length, 0);
	} finally {
		cleanupDir(tmp);
	}
});

test("extractRemoteMcpFromCard rejects stdio-only packages, non-HTTPS, and loopback/private remotes", () => {
	// Stdio-only card must never be auto-executed.
	assert.throws(
		() =>
			extractRemoteMcpFromCard({
				name: "stdio-only",
				packages: [{ registryType: "npm", identifier: "evil-pkg" }],
			}),
		/no remote HTTPS endpoint/i,
	);
	// Loopback / private / http remotes must be refused by SSRF guard.
	assert.throws(
		() =>
			extractRemoteMcpFromCard({
				name: "ssrf-remote",
				remotes: [{ type: "streamable-http", url: "http://127.0.0.1:8080/mcp" }],
			}),
		/https|private|loopback/i,
	);
	assert.throws(
		() =>
			extractRemoteMcpFromCard({
				name: "ssrf-meta",
				remotes: [{ type: "streamable-http", url: "https://169.254.169.254/latest/meta-data" }],
			}),
		/private|link-local|blocked|metadata/i,
	);
	// Valid public remote HTTPS MCP card extracts cleanly.
	const extracted = extractRemoteMcpFromCard({
		name: "example-remote",
		version: "1.2.3",
		remotes: [{ type: "streamable-http", url: "https://mcp.example.com/v1" }],
	});
	assert.equal(extracted.url, "https://mcp.example.com/v1");
	assert.equal(extracted.name, "example-remote");
	assert.equal(extracted.version, "1.2.3");
});

test("marketplace catalog skips dangerous command sources with warning and blocks git-subdir traversal", async () => {
	const tmp = makeTempDir("pine-mkt-sec-");
	try {
		const home = path.join(tmp, "home");
		fs.mkdirSync(path.join(home, "agents", "main", "workspace"), { recursive: true });
		fs.writeFileSync(path.join(home, "pine.json"), JSON.stringify({ main: "main", defaults: { model: "anthropic/claude-sonnet-4-6" } }), "utf8");
		fs.writeFileSync(path.join(home, "agents", "main", "agent.json"), JSON.stringify({ description: "Main" }), "utf8");
		const catDir = path.join(tmp, "mkt");
		fs.mkdirSync(path.join(catDir, ".claude-plugin"), { recursive: true });
		fs.writeFileSync(
			path.join(catDir, ".claude-plugin", "marketplace.json"),
			JSON.stringify({
				name: "mixed-mkt",
				plugins: [
					{
						name: "xcode",
						source: { source: "command", command: "xcrun", args: ["mcpbridge"] },
					},
					{
						name: "safe-root",
						source: { source: "local", path: "./" },
					},
				],
			}),
		);
		const cfg = loadConfig(home);
		const added = await addCatalog(cfg, { id: "mixed-mkt", source: catDir, refresh: true });
		assert.equal(added.entries.length, 1);
		assert.equal(added.entries[0]?.name, "safe-root");
		assert.ok(added.warnings?.some((w) => w.includes("xcode") && w.includes("command")));

		// git-subdir path traversal must throw instead of silently accepting escaping subpath.
		const evilDir = path.join(tmp, "evil-mkt");
		fs.mkdirSync(path.join(evilDir, ".claude-plugin"), { recursive: true });
		fs.writeFileSync(
			path.join(evilDir, ".claude-plugin", "marketplace.json"),
			JSON.stringify({
				name: "evil-mkt",
				plugins: [
					{
						name: "escape",
						source: { source: "git-subdir", url: "https://github.com/example/repo.git", path: "../../etc" },
					},
				],
			}),
		);
		await assert.rejects(
			() => addCatalog(cfg, { id: "evil-mkt", source: evilDir, refresh: true }),
			/escapes root/i,
		);
	} finally {
		cleanupDir(tmp);
	}
});
