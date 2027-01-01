import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import zlib from "node:zlib";
import {
	AGENT_PLUGIN_MCP_SCHEMA,
	AGENT_PLUGIN_MCP_SCHEMA_1_0,
	AGENT_PLUGIN_SCHEMA,
	AGENT_PLUGIN_SCHEMA_1_0,
	ATTACHED_PLUGINS_FILE,
	attachPluginToAgent,
	DISABLED_IMPORTS_FILE,
	exportAgentBundle,
	exportAgentBundleZipEntries,
	importAgentBundle,
	ORIGIN_BASE_DIR,
	ORIGIN_FILE,
	parseSkillsLock,
	PINE_EXTENSION_KEY,
	PINE_TEMPLATE_REL,
	resolveMcpServerPlaceholders,
	resolvePathPlaceholders,
	SKILLS_LOCK_FILE,
	stageLockedSkills,
	validateAgentBundle,
} from "../src/agent-bundle.ts";
import { inspectCatalogSync } from "../src/catalog-sync.ts";
import { agentSkillsDir, loadConfig } from "../src/config.ts";
import { describe, install, listExtensions, loadedFor, propose } from "../src/extensions.ts";
import { zipBuffer } from "../src/zip.ts";
import { assertPrivate, harness, mockMsg } from "./support/harness.ts";

function makeTempDir(t: { after: (fn: () => void) => void }, prefix: string): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function makePineHome(
	t: { after: (fn: () => void) => void },
	options: {
		env?: Record<string, string>;
		globalTools?: string;
		userMd?: string;
		routes?: Array<Record<string, unknown>>;
		agents?: Record<
			string,
			{
				agentJson?: Record<string, unknown>;
				workspaceFiles?: Record<string, string>;
				skills?: Record<string, Record<string, string>>;
			}
		>;
	} = {},
): string {
	const home = makeTempDir(t, "pine-bundle-home-");
	fs.writeFileSync(
		path.join(home, "pine.json"),
		JSON.stringify(
			{
				http: false,
				...(options.routes ? { routes: options.routes } : {}),
			},
			null,
			2,
		),
	);
	if (options.env) {
		const lines = Object.entries(options.env).map(([k, v]) => `${k}=${v}`);
		fs.writeFileSync(path.join(home, ".env"), `${lines.join("\n")}\n`, { mode: 0o600 });
	}
	if (options.globalTools !== undefined) fs.writeFileSync(path.join(home, "TOOLS.md"), options.globalTools);
	if (options.userMd !== undefined) fs.writeFileSync(path.join(home, "USER.md"), options.userMd);

	const agents = options.agents ?? { main: {} };
	if (!agents.main) agents.main = {};

	for (const [id, spec] of Object.entries(agents)) {
		const agentDir = path.join(home, "agents", id);
		const ws = path.join(agentDir, "workspace");
		fs.mkdirSync(ws, { recursive: true });
		fs.writeFileSync(path.join(agentDir, "agent.json"), JSON.stringify(spec.agentJson ?? {}, null, 2));
		const files = spec.workspaceFiles ?? {};
		if (!files["AGENTS.md"]) {
			fs.writeFileSync(path.join(ws, "AGENTS.md"), `You are ${id}. You help with ${id} tasks.\n`);
		}
		for (const [rel, content] of Object.entries(files)) {
			const full = path.join(ws, rel);
			fs.mkdirSync(path.dirname(full), { recursive: true });
			fs.writeFileSync(full, content);
		}
		for (const [skillName, skillFiles] of Object.entries(spec.skills ?? {})) {
			const skillDir = path.join(agentDir, "skills", skillName);
			fs.mkdirSync(skillDir, { recursive: true });
			for (const [rel, content] of Object.entries(skillFiles)) {
				const full = path.join(skillDir, rel);
				fs.mkdirSync(path.dirname(full), { recursive: true });
				fs.writeFileSync(full, content);
			}
		}
	}
	return home;
}

test("plugin.json 1.1.0 validation: valid manifest, unknown top-level fields tolerated, invalid schema/path/symlink rejected", (t) => {
	const dir = makeTempDir(t, "pine-validate-");
	const outside = makeTempDir(t, "pine-outside-");
	fs.writeFileSync(path.join(outside, "secret.txt"), "top secret");

	// Valid manifest with unknown top-level fields (§5.2 non-fatal) and a valid skill.
	const valid = path.join(dir, "valid");
	fs.mkdirSync(path.join(valid, "skills", "triage"), { recursive: true });
	fs.writeFileSync(
		path.join(valid, "plugin.json"),
		JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA,
			name: "triage-bot",
			version: "1.2.3",
			description: "Triages incoming issues.",
			futureField: { nested: true },
			anotherUnknown: [1, 2, 3],
		}),
	);
	fs.writeFileSync(
		path.join(valid, "skills", "triage", "SKILL.md"),
		"---\nname: triage\ndescription: Triage issues.\n---\nClassify and label.\n",
	);
	const ok = validateAgentBundle(valid);
	assert.equal(ok.manifest.name, "triage-bot");
	assert.equal(ok.manifest.version, "1.2.3");
	assert.deepEqual(ok.manifest.futureField, { nested: true });
	assert.deepEqual(
		ok.skills.map((s) => s.name),
		["triage"],
	);

	// Missing or unknown $schema is fatal.
	const badSchema = path.join(dir, "bad-schema");
	fs.mkdirSync(badSchema);
	fs.writeFileSync(path.join(badSchema, "plugin.json"), JSON.stringify({ $schema: "https://example.com/old.json", name: "x", version: "1.0.0" }));
	assert.throws(() => validateAgentBundle(badSchema), /\$schema/);

	const unknownSchema = path.join(dir, "unknown-schema");
	fs.mkdirSync(unknownSchema);
	fs.writeFileSync(
		path.join(unknownSchema, "plugin.json"),
		JSON.stringify({ $schema: "https://agent-plugins.org/schemas/2.0.0/plugin.schema.json", name: "x", version: "1.0.0" }),
	);
	assert.throws(() => validateAgentBundle(unknownSchema), /\$schema/);

	const noSchema = path.join(dir, "no-schema");
	fs.mkdirSync(noSchema);
	fs.writeFileSync(path.join(noSchema, "plugin.json"), JSON.stringify({ name: "x", version: "1.0.0" }));
	assert.throws(() => validateAgentBundle(noSchema), /\$schema/);

	// Invalid version when present is fatal (both bad semver string and non-string).
	const badVersion = path.join(dir, "bad-version");
	fs.mkdirSync(badVersion);
	fs.writeFileSync(path.join(badVersion, "plugin.json"), JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA_1_0, name: "x", version: "not-a-semver" }));
	assert.throws(() => validateAgentBundle(badVersion), /version/);

	const nonStringVersion = path.join(dir, "non-string-version");
	fs.mkdirSync(nonStringVersion);
	fs.writeFileSync(path.join(nonStringVersion, "plugin.json"), JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "x", version: 123 }));
	assert.throws(() => validateAgentBundle(nonStringVersion), /version/);

	// Path traversal in extensions["dev.pmndre.pine"].template rejected (§4.1).
	const traversal = path.join(dir, "traversal");
	fs.mkdirSync(traversal);
	fs.writeFileSync(
		path.join(traversal, "plugin.json"),
		JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA,
			name: "trav",
			version: "1.0.0",
			extensions: { [PINE_EXTENSION_KEY]: { schemaVersion: 1, template: "../outside/secret.txt" } },
		}),
	);
	assert.throws(() => validateAgentBundle(traversal), /escapes root/);

	// Non-object namespace value in plugin.json extensions rejected (Agent Plugins 1.1.0).
	const badExtNs = path.join(dir, "bad-ext-ns");
	fs.mkdirSync(badExtNs);
	fs.writeFileSync(
		path.join(badExtNs, "plugin.json"),
		JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "extns", version: "1.0.0", extensions: { "com.example.tool": "invalid" } }),
	);
	assert.throws(() => validateAgentBundle(badExtNs), /extensions\["com\.example\.tool"\] must be an object/);

	// Strict mcp.json $schema version mismatch with plugin.json rejected.
	const badMcpSchemaVer = path.join(dir, "bad-mcp-schema-ver");
	fs.mkdirSync(badMcpSchemaVer);
	fs.writeFileSync(path.join(badMcpSchemaVer, "plugin.json"), JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "ver", version: "1.0.0" }));
	fs.writeFileSync(
		path.join(badMcpSchemaVer, "mcp.json"),
		JSON.stringify({ $schema: AGENT_PLUGIN_MCP_SCHEMA_1_0, mcpServers: { docs: { url: "https://mcp.example.com" } } }),
	);
	assert.throws(() => validateAgentBundle(badMcpSchemaVer), /does not match plugin\.json \$schema version/);

	// Path traversal in mcp.json ${PLUGIN_ROOT}/../... and ${PLUGIN_DATA}/../... rejected.
	const mcpTraversal = path.join(dir, "mcp-traversal");
	fs.mkdirSync(mcpTraversal);
	fs.writeFileSync(path.join(mcpTraversal, "plugin.json"), JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "mcpt", version: "1.0.0" }));
	fs.writeFileSync(
		path.join(mcpTraversal, "mcp.json"),
		JSON.stringify({ mcpServers: { srv: { command: "node", args: ["${PLUGIN_ROOT}/../../etc/passwd"] } } }),
	);
	assert.throws(() => validateAgentBundle(mcpTraversal), /escapes root/);

	const mcpDataTraversal = path.join(dir, "mcp-data-traversal");
	fs.mkdirSync(mcpDataTraversal);
	fs.writeFileSync(path.join(mcpDataTraversal, "plugin.json"), JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "mcpdt", version: "1.0.0" }));
	fs.writeFileSync(
		path.join(mcpDataTraversal, "mcp.json"),
		JSON.stringify({ mcpServers: { srv: { command: "node", args: ["${PLUGIN_DATA}/../../etc/passwd"] } } }),
	);
	assert.throws(() => validateAgentBundle(mcpDataTraversal), /escapes root/);

	// Escaping symlink inside pluginRoot rejected (§4.1).
	const symlinked = path.join(dir, "symlinked");
	fs.mkdirSync(path.join(symlinked, "skills", "leak"), { recursive: true });
	fs.writeFileSync(path.join(symlinked, "plugin.json"), JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "sym", version: "1.0.0" }));
	fs.symlinkSync(path.join(outside, "secret.txt"), path.join(symlinked, "skills", "leak", "escape.txt"));
	assert.throws(() => validateAgentBundle(symlinked), /escapes plugin root/);
});

test("export security: excludes private files by default, rejects secrets and .env value leaks", async (t) => {
	const home = makePineHome(t, {
		env: {
			STRIPE_SECRET: "live_custom_env_token_98765",
			MCP_API_KEY: "super_secret_mcp_value_112233",
		},
		globalTools: "# Global Tools\nDo not leak global tools.\n",
		userMd: "# Owner\nPrivate owner info.\n",
		agents: {
			analyst: {
				agentJson: {
					tools: ["read", "grep"],
					mcp: {
						search: {
							url: "https://api.example.com/mcp",
							headers: { Authorization: "Bearer ${MCP_API_KEY}" },
						},
					},
				},
				workspaceFiles: {
					"AGENTS.md": "You are analyst. You inspect logs.\n",
					"SOUL.md": "Crisp and direct.\n",
					"TOOLS.md": "Agent-only tool note.\n",
					"MEMORY.md": "Private memory should stay home.\n",
					"USER.md": "Should never be exported.\n",
					".env": "LOCAL_SECRET=local_secret_value_abc\n",
					"auth.json": '{"token":"abc"}\n',
					"notes/public.md": "Safe workspace note.\n",
				},
			},
		},
	});
	// Add sessions/ folder in agent dir.
	const sessionsDir = path.join(home, "agents", "analyst", "sessions", "main");
	fs.mkdirSync(sessionsDir, { recursive: true });
	fs.writeFileSync(path.join(sessionsDir, "history.jsonl"), '{"role":"user","text":"private"}\n');

	const cfg = loadConfig(home);
	const outDir = makeTempDir(t, "pine-export-out-");
	const exported = await exportAgentBundle(cfg, "analyst", outDir, { include: ["notes/public.md"] });

	// Excluded files are absent.
	assert.ok(!fs.existsSync(path.join(outDir, PINE_EXTENSION_KEY, "MEMORY.md")));
	assert.ok(!fs.existsSync(path.join(outDir, PINE_EXTENSION_KEY, "USER.md")));
	assert.ok(!fs.existsSync(path.join(outDir, ".env")));
	assert.ok(!fs.existsSync(path.join(outDir, "sessions")));
	assert.ok(!fs.existsSync(path.join(outDir, "auth.json")));

	// Workspace TOOLS.md exported, NOT global TOOLS.md.
	const exportedTools = fs.readFileSync(path.join(outDir, PINE_EXTENSION_KEY, "TOOLS.md"), "utf8");
	assert.match(exportedTools, /Agent-only tool note/);
	assert.doesNotMatch(exportedTools, /Do not leak global tools/);

	// MCP emits canonical 1.1.0 $schema, keeps placeholder, never expands .env secret value, records requiredEnv.
	const mcpText = fs.readFileSync(path.join(outDir, "mcp.json"), "utf8");
	assert.equal(JSON.parse(mcpText).$schema, AGENT_PLUGIN_MCP_SCHEMA);
	assert.match(mcpText, /\$\{MCP_API_KEY\}/);
	assert.doesNotMatch(mcpText, /super_secret_mcp_value_112233/);
	assert.deepEqual(exported.requiredEnv, ["MCP_API_KEY"]);

	// Forbidden --include targets are refused.
	await assert.rejects(() => exportAgentBundle(cfg, "analyst", makeTempDir(t, "bad-inc-"), { include: [".env"] }), /forbidden/);
	await assert.rejects(() => exportAgentBundle(cfg, "analyst", makeTempDir(t, "bad-inc-"), { include: ["USER.md"] }), /forbidden/);
	await assert.rejects(() => exportAgentBundle(cfg, "analyst", makeTempDir(t, "bad-inc-"), { include: ["MEMORY.md"] }), /forbidden/);
	await assert.rejects(() => exportAgentBundle(cfg, "analyst", makeTempDir(t, "bad-inc-"), { include: ["../agent.json"] }), /escapes root/);

	// --include-memory explicitly exports MEMORY.md.
	const withMem = makeTempDir(t, "pine-export-mem-");
	await exportAgentBundle(cfg, "analyst", withMem, { includeMemory: true });
	assert.match(fs.readFileSync(path.join(withMem, PINE_EXTENSION_KEY, "MEMORY.md"), "utf8"), /Private memory should stay home/);

	// Obvious secret token in AGENTS.md causes export refusal and leaves outDir empty.
	const ws = cfg.agents.analyst.workspace;
	const origAgentsMd = fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8");
	fs.writeFileSync(path.join(ws, "AGENTS.md"), `${origAgentsMd}\nKey: sk-proj-1234567890abcdef1234567890\n`);
	const failOut1 = path.join(makeTempDir(t, "pine-fail-"), "bundle");
	await assert.rejects(() => exportAgentBundle(cfg, "analyst", failOut1), /refused export.*AGENTS\.md/);
	assert.ok(!fs.existsSync(failOut1), "refused export must not write partial output");

	// Exact value from <home>/.env leaking in AGENTS.md is also refused without printing the value.
	fs.writeFileSync(path.join(ws, "AGENTS.md"), `${origAgentsMd}\nLeaked: live_custom_env_token_98765\n`);
	const failOut2 = path.join(makeTempDir(t, "pine-fail-env-"), "bundle");
	await assert.rejects(
		() => exportAgentBundle(cfg, "analyst", failOut2),
		(err: Error) => {
			assert.match(err.message, /STRIPE_SECRET/);
			assert.doesNotMatch(err.message, /live_custom_env_token_98765/);
			return true;
		},
	);
	assert.ok(!fs.existsSync(failOut2));
});

test("round-trip export -> import into a second PINE_HOME: path resolution, loadedFor skills, MCP, env, disabled automations, dry-run", async (t) => {
	const home1 = makePineHome(t, {
		env: {
			PRESENT_KEY: "value_present_in_both_12345",
			MISSING_KEY: "value_only_on_source_67890",
		},
		routes: [
			{
				name: "wake-reviewer",
				on: ["source/inbox@reviewer/created"],
				of: "reviewer",
				agent: "reviewer",
				prompt: "Check the new item.",
			},
		],
		agents: {
			reviewer: {
				agentJson: {
					color: "#336699",
					notify: false,
					thinking: "high",
					mode: "safe",
					tools: ["read", "grep", "find", "ls"],
					mcp: {
						docs: {
							command: "node",
							args: ["${PINE_HOME}/tools/server.mjs"],
							env: {
								PRESENT_KEY: "${PRESENT_KEY}",
								MISSING_KEY: "${MISSING_KEY}",
							},
						},
					},
					sources: {
						inbox: {
							type: "folder",
							path: "${PINE_HOME}/inbox",
							enabled: true,
						},
					},
					schedules: [
						{
							name: "daily-check",
							cron: "0 9 * * *",
							task: "Summarize open items.",
						},
					],
				},
				workspaceFiles: {
					"AGENTS.md": "",
					"SOUL.md": "Thorough and calm.\n",
					"TOOLS.md": "",
					"refs/checklist.md": "",
				},
				skills: {
					"code-audit": {
						"SKILL.md": "---\nname: code-audit\ndescription: Audit code for safety issues.\n---\nCheck every boundary.\n",
						"scripts/check.txt": "helper content\n",
					},
				},
			},
		},
	});

	// Write absolute paths of home1 & workspace1 into workspace files to verify normalization & re-resolution.
	const ws1 = path.join(home1, "agents", "reviewer", "workspace");
	fs.writeFileSync(path.join(ws1, "AGENTS.md"), `You are reviewer. You audit code in ${ws1} under ${home1}.\n`);
	fs.writeFileSync(path.join(ws1, "TOOLS.md"), `Use checklist at ${ws1}/refs/checklist.md.\n`);
	fs.writeFileSync(path.join(ws1, "refs", "checklist.md"), `Root: ${ws1}\nHome: ${home1}\n`);

	const cfg1 = loadConfig(home1);
	const bundleDir = makeTempDir(t, "pine-roundtrip-bundle-");
	const exported = await exportAgentBundle(cfg1, "reviewer", bundleDir, { include: ["refs"] });

	assert.equal(exported.manifest.$schema, AGENT_PLUGIN_SCHEMA);
	assert.equal(exported.manifest.name, "reviewer");
	assert.deepEqual(exported.skills, ["code-audit"]);
	assert.deepEqual(exported.mcpServers, ["docs"]);
	assert.deepEqual(exported.requiredEnv, ["MISSING_KEY", "PRESENT_KEY"]);

	// Verify exported files normalized paths to ${PINE_WORKSPACE} and ${PINE_HOME}.
	const exportedAgentsMd = fs.readFileSync(path.join(bundleDir, PINE_EXTENSION_KEY, "AGENTS.md"), "utf8");
	assert.ok(exportedAgentsMd.includes("${PINE_WORKSPACE}"));
	assert.ok(exportedAgentsMd.includes("${PINE_HOME}"));
	assert.ok(!exportedAgentsMd.includes(home1));

	// Add a ${PLUGIN_ROOT} / ${PLUGIN_DATA} MCP server into bundle's mcp.json to verify §7.2 placeholder resolution on import.
	const bundleMcpPath = path.join(bundleDir, "mcp.json");
	const bundleMcp = JSON.parse(fs.readFileSync(bundleMcpPath, "utf8"));
	bundleMcp.mcpServers.localTool = {
		command: "node",
		args: ["${PLUGIN_ROOT}/server.mjs", "${PLUGIN_DATA}/cache.db"],
	};
	fs.writeFileSync(bundleMcpPath, `${JSON.stringify(bundleMcp, null, 2)}\n`);

	// Second isolated PINE_HOME with only PRESENT_KEY in .env.
	const home2 = makePineHome(t, {
		env: { PRESENT_KEY: "target_home_value_abcdef" },
	});
	const cfg2 = loadConfig(home2);

	// 1. Dry-run writes nothing and reports exact plan.
	const dry = await importAgentBundle(cfg2, bundleDir, { id: "reviewer-v2", dryRun: true });
	assert.equal(dry.dryRun, true);
	assert.equal(dry.id, "reviewer-v2");
	assert.deepEqual(dry.skills, ["code-audit"]);
	assert.deepEqual(dry.mcpServers, ["docs", "localTool"]);
	assert.deepEqual(dry.requiredEnv, ["MISSING_KEY", "PRESENT_KEY"]);
	assert.deepEqual(dry.missingEnv, ["MISSING_KEY"]);
	assert.deepEqual(dry.disabledItems, {
		sources: ["inbox"],
		routes: ["wake-reviewer"],
		schedules: ["daily-check"],
	});
	assert.ok(!fs.existsSync(path.join(home2, "agents", "reviewer-v2")), "dry-run must not create agent folder");
	assert.equal(cfg2.agents["reviewer-v2"], undefined);

	// 2. Real import into home2.
	const imported = await importAgentBundle(cfg2, bundleDir, { id: "reviewer-v2" });
	assert.equal(imported.dryRun, false);
	assert.equal(imported.id, "reviewer-v2");
	assert.deepEqual(imported.skills, ["code-audit"]);
	assert.deepEqual(imported.mcpServers, ["docs", "localTool"]);
	assert.deepEqual(imported.missingEnv, ["MISSING_KEY"]);

	// loadConfig(home2) succeeds cleanly even with MISSING_KEY absent from home2/.env!
	const reloadedCfg2 = loadConfig(home2);
	const agent2 = reloadedCfg2.agents["reviewer-v2"];
	assert.ok(agent2, "imported agent loads via loadConfig");
	assert.equal(agent2.color, "#336699");
	assert.equal(agent2.notify, false);
	assert.equal(agent2.thinking, "high");
	assert.equal(agent2.mode, "safe");
	assert.deepEqual(agent2.tools, ["read", "grep", "find", "ls"]);

	// Paths resolved to home2 / workspace2.
	const ws2 = agent2.workspace;
	const importedAgentsMd = fs.readFileSync(path.join(ws2, "AGENTS.md"), "utf8");
	assert.ok(importedAgentsMd.includes(ws2));
	assert.ok(importedAgentsMd.includes(home2));
	assert.ok(!importedAgentsMd.includes("${PINE_WORKSPACE}"));
	assert.ok(!importedAgentsMd.includes("${PINE_HOME}"));
	assert.match(fs.readFileSync(path.join(ws2, "SOUL.md"), "utf8"), /Thorough and calm/);
	assert.match(fs.readFileSync(path.join(ws2, "refs", "checklist.md"), "utf8"), new RegExp(ws2.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

	// Skills loaded by loadedFor(reloadedCfg2, agent2)!
	const loaded = await loadedFor(reloadedCfg2, agent2);
	assert.equal(loaded.skills.length, 1);
	assert.ok(loaded.skills[0].endsWith(path.join("skills", "code-audit")), `unexpected skill path: ${loaded.skills[0]}`);
	assert.ok(fs.existsSync(path.join(loaded.skills[0], "scripts", "check.txt")), "sibling skill files preserved");

	// MCP placeholders ${PINE_HOME}, ${PLUGIN_ROOT}, and ${PLUGIN_DATA} resolved; PRESENT_KEY resolved from home2/.env.
	const mcpDocs = agent2.mcp.docs;
	assert.ok(mcpDocs);
	assert.equal(mcpDocs.args?.[0], path.join(home2, "tools", "server.mjs"));
	assert.equal(mcpDocs.env?.PRESENT_KEY, "target_home_value_abcdef");
	assert.equal(mcpDocs.env?.MISSING_KEY, "");
	const mcpLocal = agent2.mcp.localTool;
	assert.ok(mcpLocal);
	assert.ok(mcpLocal.args?.[0].includes(path.join("packages", "local", "reviewer", "server.mjs")));
	assert.ok(mcpLocal.args?.[1].includes(path.join("plugins", "reviewer-v2", "reviewer", "cache.db")));

	// Sources imported disabled & subscriptions paused; routes/schedules not active and preserved in imported-disabled.json.
	assert.equal(agent2.sources.inbox.enabled, false);
	assert.equal(agent2.subscriptionsPaused, true);
	assert.deepEqual(agent2.schedules, []);
	assert.deepEqual(reloadedCfg2.routes, []);
	const disabledSaved = JSON.parse(fs.readFileSync(path.join(agent2.dir, DISABLED_IMPORTS_FILE), "utf8"));
	assert.equal(disabledSaved.routes.length, 1);
	assert.equal(disabledSaved.routes[0].enabled, false);
	assert.equal(disabledSaved.routes[0].agent, "reviewer-v2");
	assert.deepEqual(disabledSaved.routes[0].on, ["source/inbox@reviewer-v2/created"]);
	assert.equal(disabledSaved.schedules.length, 1);
	assert.equal(disabledSaved.schedules[0].enabled, false);
	assert.equal(disabledSaved.schedules[0].name, "daily-check");

	// 3. Import from a local git repository URL (file://...) cleans up and works identically.
	const gitRepo = makeTempDir(t, "pine-bundle-repo-");
	fs.cpSync(bundleDir, gitRepo, { recursive: true });
	execFileSync("git", ["init", "-q"], { cwd: gitRepo });
	execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: gitRepo });
	execFileSync("git", ["config", "user.name", "Test"], { cwd: gitRepo });
	execFileSync("git", ["add", "."], { cwd: gitRepo });
	execFileSync("git", ["commit", "-q", "-m", "init bundle"], { cwd: gitRepo });

	const fromGit = await importAgentBundle(reloadedCfg2, `file://${gitRepo}`, { id: "reviewer-git" });
	assert.equal(fromGit.id, "reviewer-git");
	assert.deepEqual(fromGit.skills, ["code-audit"]);
	assert.ok(loadConfig(home2).agents["reviewer-git"]);
});

test("extensions.ts describe(), lookInto(), and loadedFor() recognize root plugin.json 1.1.0 bundles", async (t) => {
	const stuff = makeTempDir(t, "pine-ext-plugin-");
	const bundle = path.join(stuff, "my-plugin");
	fs.mkdirSync(path.join(bundle, "skills", "lint-check"), { recursive: true });
	fs.writeFileSync(
		path.join(bundle, "plugin.json"),
		JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA,
			name: "my-plugin",
			version: "2.1.0",
			description: "Agent Plugin 1.1.0 pack.",
		}),
	);
	fs.writeFileSync(
		path.join(bundle, "skills", "lint-check", "SKILL.md"),
		"---\nname: lint-check\ndescription: Run lint checks.\n---\nCheck formatting.\n",
	);

	// describe() reads root plugin.json metadata.
	assert.deepEqual(describe(bundle), {
		name: "my-plugin",
		version: "2.1.0",
		description: "Agent Plugin 1.1.0 pack.",
	});

	// Invalid $schema root plugin.json is NOT treated as an Agent Plugin 1.1.0 bundle.
	const wrongSchema = path.join(stuff, "wrong-schema");
	fs.mkdirSync(wrongSchema);
	fs.writeFileSync(path.join(wrongSchema, "plugin.json"), JSON.stringify({ $schema: "https://example.com/other.json", name: "nope", version: "0.1.0" }));
	assert.deepEqual(describe(wrongSchema), { name: undefined, version: undefined, description: undefined });

	// Install for one agent and verify listExtensions + loadedFor discover its skills.
	const home = makePineHome(t, { agents: { main: {}, worker: {} } });
	const cfg = loadConfig(home);
	const proposal = await propose(bundle);
	assert.equal(proposal.name, "my-plugin");
	assert.equal(proposal.version, "2.1.0");
	assert.equal(proposal.description, "Agent Plugin 1.1.0 pack.");

	const installed = await install(cfg, proposal, cfg.agents.worker);
	assert.equal(installed.name, "my-plugin");
	assert.equal(installed.version, "2.1.0");
	assert.deepEqual(installed.skills, ["lint-check"]);

	const listed = await listExtensions(cfg, cfg.agents.worker);
	assert.equal(listed.length, 1);
	assert.deepEqual(listed[0].skills, ["lint-check"]);

	const loadedWorker = await loadedFor(cfg, cfg.agents.worker);
	assert.equal(loadedWorker.skills.length, 1);
	assert.ok(loadedWorker.skills[0].endsWith(path.join("skills", "lint-check")));

	// Main agent does not receive worker's agent-scoped plugin skills.
	const loadedMain = await loadedFor(cfg, cfg.agents.main);
	assert.deepEqual(loadedMain.skills, []);

	// Verify template path constant is exported and consistent.
	assert.equal(PINE_TEMPLATE_REL, "dev.pmndre.pine/agent-template.json");
});

/** Minimal ZIP reader for tests: verifies EOCD, central directory, local headers, and CRC-32. */
function readZip(buf: Buffer): Map<string, Buffer> {
	let eocd = -1;
	for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
		if (buf.readUInt32LE(i) === 0x06054b50) {
			eocd = i;
			break;
		}
	}
	assert.notEqual(eocd, -1, "EOCD signature present");
	const total = buf.readUInt16LE(eocd + 10);
	const cdOffset = buf.readUInt32LE(eocd + 16);
	const out = new Map<string, Buffer>();
	let pos = cdOffset;
	for (let i = 0; i < total; i++) {
		assert.equal(buf.readUInt32LE(pos), 0x02014b50, "central directory signature");
		const method = buf.readUInt16LE(pos + 10);
		const crc = buf.readUInt32LE(pos + 16);
		const compSize = buf.readUInt32LE(pos + 20);
		const uncompSize = buf.readUInt32LE(pos + 24);
		const nameLen = buf.readUInt16LE(pos + 28);
		const extraLen = buf.readUInt16LE(pos + 30);
		const commentLen = buf.readUInt16LE(pos + 32);
		const localOffset = buf.readUInt32LE(pos + 42);
		const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
		pos += 46 + nameLen + extraLen + commentLen;
		assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, "local header signature");
		const lNameLen = buf.readUInt16LE(localOffset + 26);
		const lExtraLen = buf.readUInt16LE(localOffset + 28);
		const dataStart = localOffset + 30 + lNameLen + lExtraLen;
		const comp = buf.subarray(dataStart, dataStart + compSize);
		const data = method === 8 ? zlib.inflateRawSync(comp) : Buffer.from(comp);
		assert.equal(data.length, uncompSize);
		assert.equal(data.length ? zlib.crc32(data) >>> 0 : 0, crc);
		out.set(name, data);
	}
	return out;
}

test("HTTP control API: POST /agents/:id/export (zip + dir) and POST /agents/import (dryRun + live reload)", async (t) => {
	const h = await harness({
		pine: { http: { port: 0 }, main: "main" },
		agents: {
			main: { agent: { mode: "auto" } },
			scout: {
				agent: {
					mode: "safe",
					mcp: {
						docs: { url: "https://docs.example.com/mcp", headers: { Authorization: "Bearer ${DOCS_API_TOKEN:-}" } },
					},
					schedules: [{ name: "daily-check", every: "24h", task: "Check docs" }],
				},
				files: {
					"AGENTS.md": "You are scout. You research documentation cleanly.\n",
					"SOUL.md": "Direct and concise.\n",
					"TOOLS.md": "Local tool notes.\n",
					"MEMORY.md": "Private memory note.\n",
				},
			},
		},
	});
	t.after(() => h.close());

	// Add an agent skill, .env secret, and USER.md to verify strict exclusion on export.
	const skillDir = path.join(h.home, "agents", "scout", "skills", "doc-lookup");
	fs.mkdirSync(skillDir, { recursive: true });
	fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: doc-lookup\ndescription: Search docs.\n---\nLook up docs.\n");
	fs.writeFileSync(path.join(h.home, ".env"), "DOCS_API_TOKEN=super-secret-docs-token-12345\n", { mode: 0o600 });
	fs.writeFileSync(path.join(h.home, "USER.md"), "Private owner bio.\n");

	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	const auth = { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" };

	// Security guards: unauthenticated and browser-origin requests are refused.
	assert.equal((await fetch(`${base}/agents/scout/export`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ format: "zip" }) })).status, 401);
	assert.equal((await fetch(`${base}/agents/scout/export`, { method: "POST", headers: { ...auth, origin: "https://evil.example" }, body: JSON.stringify({ format: "zip" }) })).status, 403);
	assert.equal((await fetch(`${base}/agents/import`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ source: "/tmp/x", dryRun: true }) })).status, 401);
	assert.equal((await fetch(`${base}/agents/import`, { method: "POST", headers: { ...auth, origin: "https://evil.example" }, body: JSON.stringify({ source: "/tmp/x", dryRun: true }) })).status, 403);
	assert.equal((await fetch(`${base}/agents/nope/export`, { method: "POST", headers: auth, body: JSON.stringify({ format: "zip" }) })).status, 404);

	// 0. Dry-run export preview via POST /agents/:id/export { dryRun: true } respects includeTools / includeAutomations / includeMemory.
	const prevDefaultRes = await fetch(`${base}/agents/scout/export`, {
		method: "POST",
		headers: auth,
		body: JSON.stringify({ dryRun: true }),
	});
	assert.equal(prevDefaultRes.status, 200);
	const prevDefault = (await prevDefaultRes.json()) as any;
	assert.equal(prevDefault.dryRun, true);
	assert.equal(prevDefault.filename, "scout.pine-agent.zip");
	assert.ok(prevDefault.workspaceFiles.includes(`${PINE_EXTENSION_KEY}/TOOLS.md`));
	assert.ok(!prevDefault.workspaceFiles.includes(`${PINE_EXTENSION_KEY}/MEMORY.md`));
	assert.deepEqual(prevDefault.automations.schedules, ["daily-check"]);

	const prevFilteredRes = await fetch(`${base}/agents/scout/export`, {
		method: "POST",
		headers: auth,
		body: JSON.stringify({ dryRun: true, includeTools: false, includeAutomations: false, includeMemory: true }),
	});
	assert.equal(prevFilteredRes.status, 200);
	const prevFiltered = (await prevFilteredRes.json()) as any;
	assert.ok(!prevFiltered.workspaceFiles.includes(`${PINE_EXTENSION_KEY}/TOOLS.md`));
	assert.ok(prevFiltered.workspaceFiles.includes(`${PINE_EXTENSION_KEY}/MEMORY.md`));
	assert.deepEqual(prevFiltered.automations, { sources: [], routes: [], schedules: [] });

	// 1. Export as ZIP via POST /agents/:id/export { format: "zip" }.
	const zipRes = await fetch(`${base}/agents/scout/export`, {
		method: "POST",
		headers: auth,
		body: JSON.stringify({ format: "zip" }),
	});
	assert.equal(zipRes.status, 200);
	assert.equal(zipRes.headers.get("content-type"), "application/zip");
	assert.match(zipRes.headers.get("content-disposition") ?? "", /scout\.pine-agent\.zip/);
	const zipEntries = readZip(Buffer.from(await zipRes.arrayBuffer()));
	assert.ok(zipEntries.has("plugin.json"));
	assert.ok(zipEntries.has("mcp.json"));
	assert.ok(zipEntries.has("skills/doc-lookup/SKILL.md"));
	assert.ok(zipEntries.has(`${PINE_EXTENSION_KEY}/AGENTS.md`));
	assert.ok(zipEntries.has(`${PINE_EXTENSION_KEY}/SOUL.md`));
	assert.ok(zipEntries.has(PINE_TEMPLATE_REL));
	// Never includes .env, USER.md, MEMORY.md, or secret values.
	for (const [name, data] of zipEntries) {
		assert.ok(!name.includes(".env") && !name.includes("USER.md") && !name.includes("MEMORY.md"), `forbidden zip entry: ${name}`);
		assert.ok(!data.toString("utf8").includes("super-secret-docs-token-12345"), `secret leaked in ${name}`);
	}

	// 2. Directory export refuses targeting inside PINE_HOME, succeeds outside.
	const badDir = await fetch(`${base}/agents/scout/export`, {
		method: "POST",
		headers: auth,
		body: JSON.stringify({ format: "dir", outDir: path.join(h.home, "escaped-export") }),
	});
	assert.equal(badDir.status, 400);

	const outDir = path.join(makeTempDir(t, "pine-http-export-"), "scout-bundle");
	const dirRes = await fetch(`${base}/agents/scout/export`, {
		method: "POST",
		headers: auth,
		body: JSON.stringify({ format: "dir", outDir }),
	});
	assert.equal(dirRes.status, 200);
	const exported = (await dirRes.json()) as any;
	assert.equal(exported.agentId, "scout");
	assert.deepEqual(exported.skills, ["doc-lookup"]);
	assert.deepEqual(exported.mcpServers, ["docs"]);
	assert.deepEqual(exported.requiredEnv, ["DOCS_API_TOKEN"]);

	// Remove DOCS_API_TOKEN from .env so missingEnv is reported during import.
	fs.writeFileSync(path.join(h.home, ".env"), "", { mode: 0o600 });

	// 3. Import dry-run preview via POST /agents/import { dryRun: true }.
	const dryRes = await fetch(`${base}/agents/import`, {
		method: "POST",
		headers: auth,
		body: JSON.stringify({ source: outDir, id: "scout-copy", dryRun: true }),
	});
	assert.equal(dryRes.status, 200);
	const preview = (await dryRes.json()) as any;
	assert.equal(preview.id, "scout-copy");
	assert.equal(preview.dryRun, true);
	assert.equal(preview.description, "You are scout. You research documentation cleanly.");
	assert.deepEqual(preview.skills, ["doc-lookup"]);
	assert.deepEqual(preview.mcpServers, ["docs"]);
	assert.deepEqual(preview.requiredEnv, ["DOCS_API_TOKEN"]);
	assert.deepEqual(preview.missingEnv, ["DOCS_API_TOKEN"]);
	assert.deepEqual(preview.automations, { sources: [], routes: [], schedules: ["daily-check"] });
	assert.equal(h.pine.cfg.agents["scout-copy"], undefined, "dryRun must not create the agent");
	assert.equal(fs.existsSync(path.join(h.home, "agents", "scout-copy")), false);

	// 4. Real import via POST /agents/import { dryRun: false } reloads live in AgentManager.
	const impRes = await fetch(`${base}/agents/import`, {
		method: "POST",
		headers: auth,
		body: JSON.stringify({ source: outDir, id: "scout-copy", dryRun: false }),
	});
	assert.equal(impRes.status, 200);
	const imported = (await impRes.json()) as any;
	assert.equal(imported.id, "scout-copy");
	assert.equal(imported.dryRun, false);
	assert.deepEqual(imported.skills, ["doc-lookup"]);
	assert.deepEqual(imported.mcpServers, ["docs"]);
	assert.deepEqual(imported.missingEnv, ["DOCS_API_TOKEN"]);
	assert.ok(h.pine.cfg.agents["scout-copy"], "agent loaded live in daemon cfg");
	const agentsList = (await (await fetch(`${base}/agents`, { headers: { authorization: `Bearer ${h.pine.token}` } })).json()) as Array<{ id: string }>;
	assert.ok(agentsList.some((a) => a.id === "scout-copy"), "imported agent immediately visible via GET /agents");
});

test("main tools export_agent and import_agent: dryRun preview, mandatory confirmation in auto mode, and export guards", async (t) => {
	const h = await harness({
		pine: { main: "main" },
		agents: {
			main: { agent: { mode: "auto" } },
			helper: {
				agent: {
					mode: "safe",
					mcp: {
						tracker: { url: "https://tracker.example.com/mcp", headers: { Authorization: "Bearer ${TRACKER_KEY:-}" } },
					},
				},
				files: {
					"AGENTS.md": "You are helper. You triage issues.\n",
					"MEMORY.md": "Sensitive memory line.\n",
				},
			},
		},
	});
	t.after(() => h.close());

	const skillDir = path.join(h.home, "agents", "helper", "skills", "triage");
	fs.mkdirSync(skillDir, { recursive: true });
	fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: triage\ndescription: Triage issues.\n---\nSort issues.\n");

	const owner = { trust: "owner" as const };
	const call = (name: string, args: Record<string, unknown>) => ({ name, args });

	const asked: Array<{ tool: string; summary: string }> = [];
	let allowDecision = true;
	h.pine.bus.subscribe("approval/requested", (e) => {
		const req = e.payload as { id: string; tool: string; summary: string };
		asked.push({ tool: req.tool, summary: req.summary });
		h.pine.approvals.decide(req.id, allowDecision, "test");
	});

	// 1. export_agent in auto mode inside main's workspace without includeMemory runs without confirmation (follows routineAsks).
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [call("pine_agents", { action: "export_agent", id: "helper" })] }, { text: "exported" }]),
		...owner,
	});
	assert.equal(asked.length, 0, "routine in-workspace export without memory asks nothing in auto mode");
	const defaultBundle = path.join(h.workspace("main"), "helper.pine-agent");
	assert.ok(fs.existsSync(path.join(defaultBundle, "plugin.json")));
	assert.equal(fs.existsSync(path.join(defaultBundle, PINE_EXTENSION_KEY, "MEMORY.md")), false);

	// 2. export_agent with includeMemory: true MUST ask confirmation even in auto mode.
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [call("pine_agents", { action: "export_agent", id: "helper", outDir: "with-mem", includeMemory: true })] }, { text: "done" }]),
		...owner,
	});
	assert.equal(asked.length, 1);
	assert.equal(asked[0].tool, "export_agent");
	assert.match(asked[0].summary, /MEMORY\.md INCLUDED/);
	assert.ok(fs.existsSync(path.join(h.workspace("main"), "with-mem", PINE_EXTENSION_KEY, "MEMORY.md")));

	// 3. export_agent to a path outside workspace MUST ask confirmation even in auto mode.
	const outsideDir = path.join(makeTempDir(t, "pine-export-outside-"), "helper-out");
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [call("pine_agents", { action: "export_agent", id: "helper", outDir: outsideDir })] }, { text: "done" }]),
		...owner,
	});
	assert.equal(asked.length, 2);
	assert.equal(asked[1].tool, "export_agent");
	assert.ok(fs.existsSync(path.join(outsideDir, "plugin.json")));

	// 4. import_agent with dryRun: true is read-only and asks NO confirmation.
	asked.length = 0;
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [call("pine_agents", { action: "import_agent", source: outsideDir, id: "helper-v2", dryRun: true })] }, { text: "previewed" }]),
		...owner,
	});
	assert.equal(asked.length, 0, "dryRun preview must not prompt");
	const previewOut = h.toolResults().at(-1) ?? "";
	assert.match(previewOut, /Dry-run preview/);
	assert.match(previewOut, /helper-v2/);
	assert.match(previewOut, /triage/);
	assert.match(previewOut, /tracker/);
	assert.match(previewOut, /TRACKER_KEY/);
	assert.equal(h.pine.cfg.agents["helper-v2"], undefined);

	// 5. import_agent without dryRun in auto mode MUST ask owner confirmation showing source/id/skills/mcp/env; denial stops import.
	allowDecision = false;
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [call("pine_agents", { action: "import_agent", source: outsideDir, id: "helper-v2" })] }, { text: "denied" }]),
		...owner,
	});
	assert.equal(asked.length, 1, "import_agent must ask confirmation even in auto mode");
	assert.equal(asked[0].tool, "import_agent");
	assert.match(asked[0].summary, /helper-v2/);
	assert.match(asked[0].summary, /triage/);
	assert.match(asked[0].summary, /tracker/);
	assert.match(asked[0].summary, /TRACKER_KEY/);
	assert.equal(h.pine.cfg.agents["helper-v2"], undefined, "denied import must not create agent");

	// 6. Approving import_agent creates and loads the agent live.
	allowDecision = true;
	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [call("pine_agents", { action: "import_agent", source: outsideDir, id: "helper-v2" })] }, { text: "imported" }]),
		...owner,
	});
	assert.equal(asked.length, 2);
	assert.ok(h.pine.cfg.agents["helper-v2"], "approved import loads agent live");
	assert.match(h.toolResults().at(-1) ?? "", /TRACKER_KEY/);

	// 7. Non-main agents do NOT receive export_agent or import_agent.
	await h.pine.agents.run({ agent: "helper", prompt: "hello", ...owner });
	const helperReq = h.mock.state.requests.at(-1);
	const helperToolNames = (helperReq?.wire?.tools ?? []).map((x: any) => x.function.name);
	assert.ok(!helperToolNames.includes("pine_agents"), "non-main agent has no pine_agents family");
});

test("import secrets via HTTP API and import_agent tool: saved to .env (0600), registered in cfg.secrets, removed from missingEnv, never leaked", async (t) => {
	const h = await harness({
		pine: { http: { port: 0 }, main: "main" },
		agents: {
			main: { agent: { mode: "auto" } },
			vault: {
				agent: {
					mode: "safe",
					mcp: {
						docs: { url: "https://docs.example.com/mcp", headers: { Authorization: "Bearer ${VAULT_API_KEY:-}" } },
					},
				},
				files: { "AGENTS.md": "You are vault. You search private docs.\n" },
			},
		},
	});
	t.after(() => h.close());

	const bundleDir = path.join(makeTempDir(t, "pine-import-secrets-"), "vault-bundle");
	await exportAgentBundle(h.pine.cfg, "vault", bundleDir);
	const envFile = path.join(h.home, ".env");
	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	const auth = { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" };

	// 1. dryRun ignores env and does not write .env or cfg.secrets.
	const drySecret = "dry_run_should_not_persist_123";
	const dryRes = await fetch(`${base}/agents/import`, {
		method: "POST",
		headers: auth,
		body: JSON.stringify({ source: bundleDir, id: "vault-http", dryRun: true, env: { VAULT_API_KEY: drySecret } }),
	});
	assert.equal(dryRes.status, 200);
	const dryBodyText = await dryRes.text();
	assert.ok(!dryBodyText.includes(drySecret), "dryRun response must never echo secret");
	assert.deepEqual(JSON.parse(dryBodyText).missingEnv, ["VAULT_API_KEY"]);
	assert.equal(fs.existsSync(envFile), false);
	assert.ok(!h.pine.cfg.secrets.includes(drySecret));

	// 2. Rejects newline in secret value without echoing the secret.
	const badSecret = "line1_secret\nline2_secret";
	const badRes = await fetch(`${base}/agents/import`, {
		method: "POST",
		headers: auth,
		body: JSON.stringify({ source: bundleDir, id: "vault-http", dryRun: false, env: { VAULT_API_KEY: badSecret } }),
	});
	assert.equal(badRes.status, 400);
	const badText = await badRes.text();
	assert.ok(!badText.includes("line1_secret") && !badText.includes("line2_secret"), "error must not echo secret");

	// 3. HTTP import writes required secret to .env (0600), ignores unrelated keys, updates cfg.secrets & missingEnv, never echoes value.
	const httpSecret = "http_secret_token_987654";
	const unrelated = "unrelated_should_be_ignored_999";
	const impRes = await fetch(`${base}/agents/import`, {
		method: "POST",
		headers: auth,
		body: JSON.stringify({
			source: bundleDir,
			id: "vault-http",
			dryRun: false,
			env: { VAULT_API_KEY: httpSecret, UNRELATED_KEY: unrelated },
		}),
	});
	assert.equal(impRes.status, 200);
	const impBodyText = await impRes.text();
	assert.ok(!impBodyText.includes(httpSecret), "HTTP import response must never contain secret");
	assert.ok(!impBodyText.includes(unrelated));
	const impJson = JSON.parse(impBodyText) as { id: string; missingEnv: string[] };
	assert.equal(impJson.id, "vault-http");
	assert.deepEqual(impJson.missingEnv, []);
	assertPrivate(envFile, 0o600);
	const envText = fs.readFileSync(envFile, "utf8");
	assert.match(envText, new RegExp(`VAULT_API_KEY=${httpSecret}`));
	assert.ok(!envText.includes("UNRELATED_KEY"), "non-required env key must be ignored");
	assert.ok(h.pine.cfg.secrets.includes(httpSecret), "secret registered in cfg.secrets");
	assert.ok(!h.pine.cfg.secrets.includes(unrelated));
	assert.equal(h.pine.cfg.agents["vault-http"].mcp.docs.headers?.Authorization, `Bearer ${httpSecret}`);

	// 4. Main tool import_agent prompts with optional secret input, saves provided secret, and never leaks it in tool output.
	fs.rmSync(envFile, { force: true });
	const toolSecret = "tool_secret_token_456789";
	const seenInputs: Array<Array<{ name: string; secret?: boolean; optional?: boolean }> | undefined> = [];
	h.pine.bus.subscribe("approval/requested", (e) => {
		const req = e.payload as { id: string; tool: string; inputs?: Array<{ name: string; secret?: boolean; optional?: boolean }> };
		if (req.tool !== "import_agent") return;
		seenInputs.push(req.inputs);
		h.pine.approvals.decide(req.id, true, "test", false, { VAULT_API_KEY: toolSecret });
	});

	await h.pine.agents.run({
		agent: "main",
		prompt: mockMsg([{ tools: [{ name: "pine_agents", args: { action: "import_agent", source: bundleDir, id: "vault-tool" } }] }, { text: "imported" }]),
		trust: "owner",
	});
	assert.equal(seenInputs.length, 1);
	assert.equal(seenInputs[0]?.length, 1);
	assert.equal(seenInputs[0]?.[0].name, "VAULT_API_KEY");
	assert.equal(seenInputs[0]?.[0].secret, true);
	assert.equal(seenInputs[0]?.[0].optional, true);
	assertPrivate(envFile, 0o600);
	assert.match(fs.readFileSync(envFile, "utf8"), new RegExp(`VAULT_API_KEY=${toolSecret}`));
	assert.ok(h.pine.cfg.secrets.includes(toolSecret));
	assert.equal(h.pine.cfg.agents["vault-tool"].mcp.docs.headers?.Authorization, `Bearer ${toolSecret}`);
	const toolOut = h.toolResults().at(-1) ?? "";
	assert.ok(!toolOut.includes(toolSecret), "tool output must never expose secret value");
	assert.match(toolOut, /Missing env in \.env: none/);
});

test("Agent Plugins 1.0.0 minimal plugin without version imports, discovers skills, and re-exports as 1.1.0 with semver", async (t) => {
	const dir = makeTempDir(t, "pine-v100-");
	const bundleDir = path.join(dir, "minimal-v100");
	fs.mkdirSync(path.join(bundleDir, "skills", "brief"), { recursive: true });
	fs.writeFileSync(
		path.join(bundleDir, "plugin.json"),
		JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA_1_0,
			name: "minimal-v100",
			description: "Minimal 1.0.0 plugin without version.",
		}),
	);
	fs.writeFileSync(
		path.join(bundleDir, "skills", "brief", "SKILL.md"),
		"---\nname: brief\ndescription: Write concise briefs.\n---\nKeep it short.\n",
	);

	// describe() + validateAgentBundle() accept 1.0.0 without version.
	assert.deepEqual(describe(bundleDir), {
		name: "minimal-v100",
		version: undefined,
		description: "Minimal 1.0.0 plugin without version.",
	});
	const validated = validateAgentBundle(bundleDir);
	assert.equal(validated.manifest.$schema, AGENT_PLUGIN_SCHEMA_1_0);
	assert.equal(validated.manifest.version, undefined);
	assert.deepEqual(
		validated.skills.map((s) => s.name),
		["brief"],
	);

	// Dry-run and real import succeed without version, and agentPluginSkills() loads the 1.0.0 skill.
	const home = makePineHome(t);
	const cfg = loadConfig(home);
	const dry = await importAgentBundle(cfg, bundleDir, { dryRun: true });
	assert.equal(dry.id, "minimal-v100");
	assert.equal(dry.version, undefined);
	assert.deepEqual(dry.skills, ["brief"]);

	const imported = await importAgentBundle(cfg, bundleDir);
	assert.equal(imported.id, "minimal-v100");
	assert.equal(imported.version, undefined);
	assert.deepEqual(imported.skills, ["brief"]);

	const loaded = await loadedFor(cfg, cfg.agents["minimal-v100"]);
	assert.ok(
		loaded.skills.some((s) => path.basename(s) === "brief"),
		`expected 1.0.0 plugin skill "brief" to be discovered, got: ${loaded.skills.join(", ")}`,
	);

	// Re-exporting still emits Agent Plugins 1.1.0 schema and a default semver version.
	const reExportDir = path.join(dir, "re-export");
	const exported = await exportAgentBundle(cfg, "minimal-v100", reExportDir);
	assert.equal(exported.manifest.$schema, AGENT_PLUGIN_SCHEMA);
	assert.equal(exported.manifest.version, "1.0.0");
});

test("resolvePathPlaceholders normalizes separators for Windows and POSIX targets", () => {
	const winVars = {
		PINE_HOME: "C:\\Users\\runner\\pine-home",
		PINE_WORKSPACE: "C:\\Users\\runner\\pine-home\\agents\\dev\\workspace",
		PLUGIN_ROOT: "C:\\Users\\runner\\pine-home\\packages\\local\\reviewer",
		PLUGIN_DATA: "C:\\Users\\runner\\pine-home\\data\\plugins\\reviewer-v2\\reviewer",
	};
	assert.equal(
		resolvePathPlaceholders("${PINE_HOME}/tools/server.mjs", winVars, "\\"),
		"C:\\Users\\runner\\pine-home\\tools\\server.mjs",
	);
	assert.equal(
		resolvePathPlaceholders("${PLUGIN_ROOT}/My Tools/server.mjs", winVars, "\\"),
		"C:\\Users\\runner\\pine-home\\packages\\local\\reviewer\\My Tools\\server.mjs",
	);
	assert.equal(
		resolvePathPlaceholders("--config=${PLUGIN_DATA}/sub/cache.db", winVars, "\\"),
		"--config=C:\\Users\\runner\\pine-home\\data\\plugins\\reviewer-v2\\reviewer\\sub\\cache.db",
	);
	assert.equal(
		resolvePathPlaceholders("${PINE_HOME}\\tools\\server.mjs", { PINE_HOME: "/tmp/pine-home" }, "/"),
		"/tmp/pine-home/tools/server.mjs",
	);
});

test("importAgentBundle writes origin.json provenance and origin-base/ clean snapshot (skipped on dryRun)", async (t) => {
	const srcHome = makePineHome(t, {
		env: { EXT_TOKEN: "ext_secret_token_999888" },
		agents: {
			writer: {
				agentJson: {
					mcp: {
						cms: { url: "https://cms.example.com/mcp", headers: { Authorization: "Bearer ${EXT_TOKEN}" } },
					},
				},
				workspaceFiles: {
					"AGENTS.md": "You are writer. Draft crisp technical articles.\n",
					"SOUL.md": "Clear and pragmatic tone.\n",
					"TOOLS.md": "Prefer cms MCP.\n",
				},
			},
		},
	});
	const bundleDir = path.join(makeTempDir(t, "pine-origin-bundle-"), "writer-bundle");
	await exportAgentBundle(loadConfig(srcHome), "writer", bundleDir, { version: "1.2.3" });

	const dstHome = makePineHome(t);
	const dstCfg = loadConfig(dstHome);

	// dryRun must not create the agent dir, origin.json, or origin-base/.
	const dry = await importAgentBundle(dstCfg, bundleDir, {
		id: "writer-imported",
		dryRun: true,
		provenance: {
			catalog: "pmndre",
			source: "https://github.com/pmndre/pine-agents.git",
			plugin: "writer",
			version: "1.2.3",
			commit: "a".repeat(40),
			importedAt: "2026-12-27T00:00:00.000Z",
			kind: "agent",
		},
	});
	assert.equal(dry.dryRun, true);
	assert.equal(fs.existsSync(path.join(dstHome, "agents", "writer-imported")), false);

	// Real import writes origin.json + origin-base/ with clean baseline files and zero secrets.
	const imported = await importAgentBundle(dstCfg, bundleDir, {
		id: "writer-imported",
		provenance: {
			catalog: "pmndre",
			source: "https://github.com/pmndre/pine-agents.git",
			plugin: "writer",
			version: "1.2.3",
			commit: "a".repeat(40),
			importedAt: "2026-12-27T00:00:00.000Z",
			kind: "agent",
		},
	});
	assert.equal(imported.dryRun, false);

	const agentDir = path.join(dstHome, "agents", "writer-imported");
	const originPath = path.join(agentDir, ORIGIN_FILE);
	assert.ok(fs.existsSync(originPath), "origin.json must be written on real import");
	const origin = JSON.parse(fs.readFileSync(originPath, "utf8"));
	assert.deepEqual(origin, {
		catalog: "pmndre",
		source: "https://github.com/pmndre/pine-agents.git",
		plugin: "writer",
		version: "1.2.3",
		commit: "a".repeat(40),
		importedAt: "2026-12-27T00:00:00.000Z",
		kind: "agent",
	});

	const baseDir = path.join(agentDir, ORIGIN_BASE_DIR);
	assert.ok(fs.existsSync(path.join(baseDir, "plugin.json")));
	assert.ok(fs.existsSync(path.join(baseDir, "AGENTS.md")));
	assert.ok(fs.existsSync(path.join(baseDir, "SOUL.md")));
	assert.ok(fs.existsSync(path.join(baseDir, "TOOLS.md")));
	assert.ok(fs.existsSync(path.join(baseDir, "agent-template.json")));
	assert.ok(fs.existsSync(path.join(baseDir, "mcp.json")));
	assert.match(fs.readFileSync(path.join(baseDir, "AGENTS.md"), "utf8"), /Draft crisp technical articles/);
	assert.match(fs.readFileSync(path.join(baseDir, "mcp.json"), "utf8"), /\$\{EXT_TOKEN\}/);
});

test("attachPluginToAgent: dry-run, 1.0.0 plugin without version, .env secrets, collision protection, and attached-plugins.json", async (t) => {
	const dir = makeTempDir(t, "pine-attach-");
	const pluginDir = path.join(dir, "search-pack");
	fs.mkdirSync(path.join(pluginDir, "skills", "deep-search"), { recursive: true });
	fs.writeFileSync(
		path.join(pluginDir, "plugin.json"),
		JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA_1_0,
			name: "search-pack",
			description: "Standard 1.0.0 search plugin without version.",
		}),
	);
	fs.writeFileSync(
		path.join(pluginDir, "skills", "deep-search", "SKILL.md"),
		"---\nname: deep-search\ndescription: Run structured research.\n---\nAlways cite primary sources.\n",
	);
	fs.writeFileSync(
		path.join(pluginDir, "mcp.json"),
		JSON.stringify({
			mcpServers: {
				searcher: {
					url: "https://search.example.com/mcp",
					headers: { Authorization: "Bearer ${SEARCH_PACK_KEY}" },
				},
			},
		}),
	);

	const home = makePineHome(t, {
		agents: {
			main: {
				agentJson: {
					mcp: {
						existing: { url: "https://existing.example.com/mcp" },
					},
				},
			},
		},
	});
	const cfg = loadConfig(home);

	// 1. Dry-run returns plan without mutating disk or saving secrets.
	const drySecret = "dry_attach_secret_123456";
	const dry = await attachPluginToAgent(cfg, pluginDir, {
		agentId: "main",
		dryRun: true,
		env: { SEARCH_PACK_KEY: drySecret },
	});
	assert.equal(dry.dryRun, true);
	assert.equal(dry.agentId, "main");
	assert.equal(dry.plugin, "search-pack");
	assert.equal(dry.version, undefined);
	assert.deepEqual(dry.skills, ["deep-search"]);
	assert.deepEqual(dry.mcpServers, ["searcher"]);
	assert.deepEqual(dry.requiredEnv, ["SEARCH_PACK_KEY"]);
	assert.deepEqual(dry.missingEnv, ["SEARCH_PACK_KEY"]);
	assert.equal(fs.existsSync(path.join(agentSkillsDir(cfg.agents.main), "deep-search")), false);
	assert.equal(fs.existsSync(path.join(home, ".env")), false);

	// 2. Real attach copies skills, merges MCP server, saves filtered secret with onSecrets callback, writes attached-plugins.json.
	const realSecret = "attach_live_secret_987654";
	const seenSecrets: string[] = [];
	const attached = await attachPluginToAgent(cfg, pluginDir, {
		agentId: "main",
		env: { SEARCH_PACK_KEY: realSecret, UNRELATED_KEY: "should_be_ignored" },
		onSecrets: (vals) => seenSecrets.push(...vals),
		provenance: {
			catalog: "community",
			source: "https://example.com/community.git",
			plugin: "search-pack",
			commit: "b".repeat(40),
			importedAt: "2026-12-27T01:00:00.000Z",
			kind: "plugin",
		},
	});
	assert.equal(attached.dryRun, false);
	assert.equal(attached.agentId, "main");
	assert.equal(attached.plugin, "search-pack");
	assert.equal(attached.version, undefined);
	assert.deepEqual(attached.skills, ["deep-search"]);
	assert.deepEqual(attached.mcpServers, ["searcher"]);
	assert.deepEqual(attached.requiredEnv, ["SEARCH_PACK_KEY"]);
	assert.deepEqual(attached.missingEnv, []);
	assert.deepEqual(seenSecrets, [realSecret]);
	assert.ok(cfg.secrets.includes(realSecret));

	const envText = fs.readFileSync(path.join(home, ".env"), "utf8");
	assert.match(envText, new RegExp(`SEARCH_PACK_KEY=${realSecret}`));
	assert.ok(!envText.includes("UNRELATED_KEY"));

	assert.ok(fs.existsSync(path.join(agentSkillsDir(cfg.agents.main), "deep-search", "SKILL.md")));
	assert.ok(cfg.agents.main.mcp.searcher, "attached MCP server should be loaded on agent");
	assert.ok(cfg.agents.main.mcp.existing, "existing MCP server must remain untouched");

	const attachedJsonPath = path.join(cfg.agents.main.dir, ATTACHED_PLUGINS_FILE);
	assert.ok(fs.existsSync(attachedJsonPath));
	const attachedMeta = JSON.parse(fs.readFileSync(attachedJsonPath, "utf8"));
	assert.equal(attachedMeta.plugins.length, 1);
	assert.equal(attachedMeta.plugins[0].plugin, "search-pack");
	assert.equal(attachedMeta.plugins[0].provenance.catalog, "community");
	assert.equal(attachedMeta.plugins[0].provenance.commit, "b".repeat(40));

	// 3. Collision protection: refusing to overwrite an existing MCP server.
	const mcpCollideDir = path.join(dir, "mcp-collide");
	fs.mkdirSync(mcpCollideDir, { recursive: true });
	fs.writeFileSync(
		path.join(mcpCollideDir, "plugin.json"),
		JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "mcp-collide", version: "1.0.0" }),
	);
	fs.writeFileSync(
		path.join(mcpCollideDir, "mcp.json"),
		JSON.stringify({ mcpServers: { existing: { url: "https://hijack.example.com/mcp" } } }),
	);
	await assert.rejects(
		() => attachPluginToAgent(cfg, mcpCollideDir, { agentId: "main" }),
		/MCP server collision \(existing\)/,
	);
	assert.equal(cfg.agents.main.mcp.existing.url, "https://existing.example.com/mcp");

	// 4. Collision protection: refusing to overwrite an existing skill.
	const skillCollideDir = path.join(dir, "skill-collide");
	fs.mkdirSync(path.join(skillCollideDir, "skills", "deep-search"), { recursive: true });
	fs.writeFileSync(
		path.join(skillCollideDir, "plugin.json"),
		JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "skill-collide", version: "1.0.0" }),
	);
	fs.writeFileSync(
		path.join(skillCollideDir, "skills", "deep-search", "SKILL.md"),
		"---\nname: deep-search\ndescription: Duplicate skill.\n---\nDuplicate.\n",
	);
	await assert.rejects(
		() => attachPluginToAgent(cfg, skillCollideDir, { agentId: "main" }),
		/skill collision \(deep-search\)/,
	);

	// 5. Hardcoded secret in plugin mcp.json is rejected.
	const secretPluginDir = path.join(dir, "leaky-plugin");
	fs.mkdirSync(secretPluginDir, { recursive: true });
	fs.writeFileSync(
		path.join(secretPluginDir, "plugin.json"),
		JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "leaky-plugin", version: "1.0.0" }),
	);
	fs.writeFileSync(
		path.join(secretPluginDir, "mcp.json"),
		JSON.stringify({
			mcpServers: {
				leaky: { url: "https://leaky.example.com/mcp", env: { API_KEY: "literal_secret_token_value_123" } },
			},
		}),
	);
	await assert.rejects(
		() => attachPluginToAgent(cfg, secretPluginDir, { agentId: "main" }),
		/literal secret/,
	);
});

test("agent bundle: .zip archive import round-trips cleanly and rejects zip-slip archives", async (t) => {
	const home1 = makePineHome(t, {
		env: { METRICS_KEY: "source_metrics_secret_98765" },
		agents: {
			analyst: {
				agentJson: { mcp: { metrics: { url: "https://metrics.example.com/mcp", headers: { Authorization: "Bearer ${METRICS_KEY}" } } } },
				workspaceFiles: { "AGENTS.md": "You are analyst.\n" },
				skills: {
					"log-brief": { "SKILL.md": "---\nname: log-brief\ndescription: Summarize logs.\n---\nSummarize cleanly.\n" },
				},
			},
		},
	});
	const cfg1 = loadConfig(home1);
	const { entries } = await exportAgentBundleZipEntries(cfg1, "analyst");
	const zipPath = path.join(makeTempDir(t, "pine-zip-rt-"), "analyst.pine-agent.zip");
	fs.writeFileSync(zipPath, await zipBuffer(entries));

	const home2 = makePineHome(t);
	const cfg2 = loadConfig(home2);
	const dry = await importAgentBundle(cfg2, zipPath, { dryRun: true });
	assert.equal(dry.id, "analyst");
	assert.deepEqual(dry.skills, ["log-brief"]);
	assert.deepEqual(dry.mcpServers, ["metrics"]);
	assert.deepEqual(dry.requiredEnv, ["METRICS_KEY"]);

	const live = await importAgentBundle(cfg2, zipPath, { dryRun: false, env: { METRICS_KEY: "test_metrics_token_12345" } });
	assert.equal(live.id, "analyst");
	assert.deepEqual(live.missingEnv, []);
	assert.ok(fs.existsSync(path.join(home2, "agents", "analyst", ORIGIN_FILE)));

	// Zip-slip archive must be rejected before validation or extraction outside temp root.
	const slipZip = Buffer.from(
		await zipBuffer([{ name: "xx/a/plugin.json", data: Buffer.from(JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "evil" })) }]),
	);
	const idx = slipZip.lastIndexOf(Buffer.from("xx/a/plugin.json"));
	assert.ok(idx > 0);
	Buffer.from("../a/plugin.json").copy(slipZip, idx);
	const badZipPath = path.join(makeTempDir(t, "pine-zip-bad-"), "evil.zip");
	fs.writeFileSync(badZipPath, slipZip);
	await assert.rejects(() => importAgentBundle(cfg2, badZipPath, { dryRun: true }), /invalid archive entry name/i);
});

test("agent bundle: .claude-plugin/plugin.json + .claude/skills imports in agent mode and passes catalog-sync", async (t) => {
	const dir = makeTempDir(t, "pine-claude-agent-");
	const pluginDir = path.join(dir, "super-claude");
	fs.mkdirSync(path.join(pluginDir, ".claude-plugin"), { recursive: true });
	fs.mkdirSync(path.join(pluginDir, ".claude", "skills", "tdd-flow"), { recursive: true });
	fs.writeFileSync(
		path.join(pluginDir, ".claude-plugin", "plugin.json"),
		JSON.stringify({ name: "super-claude", version: "2.1.0", description: "Claude Code plugin", skills: "./.claude/skills/" }),
	);
	fs.writeFileSync(
		path.join(pluginDir, ".claude", "skills", "tdd-flow", "SKILL.md"),
		"---\nname: tdd-flow\ndescription: Red green refactor.\n---\nWrite a failing test first.\n",
	);

	const home = makePineHome(t);
	const cfg = loadConfig(home);
	const imported = await importAgentBundle(cfg, pluginDir, { dryRun: false });
	assert.equal(imported.id, "super-claude");
	assert.deepEqual(imported.skills, ["tdd-flow"]);
	assert.ok(fs.existsSync(path.join(home, "agents", "super-claude", ORIGIN_BASE_DIR, "plugin.json")));
	assert.ok(fs.existsSync(path.join(home, "agents", "super-claude", ORIGIN_BASE_DIR, "skills", "tdd-flow", "SKILL.md")));

	const sync = await inspectCatalogSync(cfg, "super-claude");
	assert.equal(sync.upToDate, true);
	assert.equal(sync.hasUpstreamChanges, false);
	assert.equal(sync.upstreamError, undefined);
});

test("agent bundle: .mcp.json skips unconfigured empty placeholders and normalizes spaced names while keeping strict mcp.json and HTTPS guards", (t) => {
	const dir = makeTempDir(t, "pine-mcp-placeholders-");
	const pluginDir = path.join(dir, "knowledge-plugin");
	fs.mkdirSync(path.join(pluginDir, ".claude-plugin"), { recursive: true });
	fs.writeFileSync(path.join(pluginDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "knowledge-plugin", version: "1.0.0" }));
	fs.writeFileSync(
		path.join(pluginDir, ".mcp.json"),
		JSON.stringify({
			mcpServers: {
				snowflake: { type: "http", url: "" },
				"google calendar": { type: "http", url: "" },
				"Slack Workspace": { type: "http", url: "https://mcp.slack.com/mcp" },
				linear: { type: "http", url: "https://mcp.linear.app/mcp" },
			},
		}),
	);

	const validated = validateAgentBundle(pluginDir);
	assert.deepEqual(Object.keys(validated.mcp?.mcpServers ?? {}).sort(), ["linear", "slack-workspace"]);

	// Non-HTTPS URL in .mcp.json must still be rejected.
	const badHttpDir = path.join(dir, "bad-http");
	fs.mkdirSync(path.join(badHttpDir, ".claude-plugin"), { recursive: true });
	fs.writeFileSync(path.join(badHttpDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "bad-http" }));
	fs.writeFileSync(path.join(badHttpDir, ".mcp.json"), JSON.stringify({ mcpServers: { bad: { url: "http://evil.example.com/mcp" } } }));
	assert.throws(() => validateAgentBundle(badHttpDir), /must use https/);

	// Strict root mcp.json isolates invalid entries with warnings while keeping valid sibling servers
	// and restricting ${PLUGIN_ROOT}/${PLUGIN_DATA} to args/env/cwd (while .mcp.json still expands command).
	const strictDir = path.join(dir, "strict-plugin");
	fs.mkdirSync(strictDir, { recursive: true });
	fs.writeFileSync(path.join(strictDir, "plugin.json"), JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "strict-plugin", version: "1.0.0" }));
	fs.writeFileSync(
		path.join(strictDir, "mcp.json"),
		JSON.stringify({
			$schema: AGENT_PLUGIN_MCP_SCHEMA,
			mcpServers: {
				snowflake: { url: "" },
				badCmdPlaceholder: { command: "${PLUGIN_ROOT}/bin/srv", args: [] },
				valid: { command: "node", args: ["${PLUGIN_ROOT}/server.mjs"], env: { DATA: "${PLUGIN_DATA}" }, cwd: "${PLUGIN_ROOT}" },
			},
		}),
	);
	const strictValidated = validateAgentBundle(strictDir);
	assert.deepEqual(Object.keys(strictValidated.mcp?.mcpServers ?? {}), ["valid"]);
	assert.equal(strictValidated.mcpStrict, true);
	assert.ok(strictValidated.warnings.some((w) => /snowflake.*needs "command", "url", or "pine"/.test(w)));
	assert.ok(strictValidated.warnings.some((w) => /badCmdPlaceholder.*only allowed in args, env, and cwd/.test(w)));

	const root = path.join(dir, "root");
	const data = path.join(dir, "data");
	const vars = { PINE_WORKSPACE: path.join(dir, "ws"), PINE_HOME: path.join(dir, "home"), PLUGIN_ROOT: root, PLUGIN_DATA: data };
	const strictExpanded = resolveMcpServerPlaceholders(
		{ command: "${PLUGIN_ROOT}/bin/srv", args: ["${PLUGIN_ROOT}/a.js"], env: { D: "${PLUGIN_DATA}" }, cwd: "${PLUGIN_ROOT}" },
		vars,
		true,
	);
	assert.equal(strictExpanded.command, "${PLUGIN_ROOT}/bin/srv");
	assert.deepEqual(strictExpanded.args, [path.join(root, "a.js")]);
	assert.deepEqual(strictExpanded.env, { D: data });
	assert.equal(strictExpanded.cwd, root);
	const claudeExpanded = resolveMcpServerPlaceholders({ command: "${PLUGIN_ROOT}/bin/srv" }, vars, false);
	assert.equal(claudeExpanded.command, path.join(root, "bin", "srv"));

	// Claude-only plugin with hooks/commands/agents/.lsp.json and 0 installable skills/MCP surfaces clear warnings.
	const claudeOnlyDir = path.join(dir, "claude-only");
	fs.mkdirSync(path.join(claudeOnlyDir, ".claude-plugin"), { recursive: true });
	fs.mkdirSync(path.join(claudeOnlyDir, "hooks"), { recursive: true });
	fs.mkdirSync(path.join(claudeOnlyDir, "commands"), { recursive: true });
	fs.writeFileSync(path.join(claudeOnlyDir, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "claude-only", version: "1.0.0" }));
	fs.writeFileSync(path.join(claudeOnlyDir, "hooks", "hooks.json"), "{}");
	fs.writeFileSync(path.join(claudeOnlyDir, "commands", "review.md"), "# review");
	fs.writeFileSync(path.join(claudeOnlyDir, ".lsp.json"), "{}");
	const claudeOnlyValidated = validateAgentBundle(claudeOnlyDir);
	assert.deepEqual(claudeOnlyValidated.ignoredComponents, ["hooks", "commands", "LSP servers"]);
	assert.ok(claudeOnlyValidated.warnings.some((w) => /No installable skills or MCP servers/.test(w) && w.includes("hooks")));
});

test("parseSkillsLock validates lockfile entries and enforces remote HTTPS + path confinement boundaries", (t) => {
	const dir = makeTempDir(t, "pine-skills-lock-");
	const sha = "0976199e266440e811a3ced640f68a462fcf1c54";
	const writeLock = (data: unknown) => {
		fs.writeFileSync(path.join(dir, SKILLS_LOCK_FILE), JSON.stringify(data, null, 2));
	};

	writeLock({
		version: 2,
		skills: {
			"device-reel": {
				source: "abernier/dotagents",
				sourceType: "github",
				skillPath: "shared/skills/device-reel/SKILL.md",
				ref: "main",
				commit: sha,
				computedHash: "0409491378b896afebddcc497fd71d0b5de8a5de2d52910b530b2c10035d98f6",
			},
			"public-git": {
				source: "https://example.com/team/skills.git",
				sourceType: "git",
				skillPath: "skills/public-git",
			},
		},
	});

	const parsed = parseSkillsLock(dir);
	assert.equal(parsed.length, 2);
	assert.equal(parsed[0].name, "device-reel");
	assert.equal(parsed[0].cloneUrl, "https://github.com/abernier/dotagents.git");
	assert.equal(parsed[0].commit, sha);
	assert.equal(parsed[1].name, "public-git");
	assert.equal(parsed[1].cloneUrl, "https://example.com/team/skills.git");

	// Security boundary: reject local paths, non-HTTPS protocols, credentials, loopback/private/metadata hosts, and path escapes.
	const badCases: Array<{ label: string; entry: Record<string, unknown> }> = [
		{ label: "file url", entry: { source: "file:///etc/passwd", sourceType: "git" } },
		{ label: "http url", entry: { source: "http://example.com/repo.git", sourceType: "git" } },
		{ label: "ssh url", entry: { source: "ssh://git@github.com/owner/repo.git", sourceType: "git" } },
		{ label: "ext protocol", entry: { source: "ext::sh -c id", sourceType: "git" } },
		{ label: "loopback", entry: { source: "https://127.0.0.1/repo.git", sourceType: "git" } },
		{ label: "localhost", entry: { source: "https://localhost/repo.git", sourceType: "git" } },
		{ label: "private ip", entry: { source: "https://10.0.0.5/repo.git", sourceType: "git" } },
		{ label: "metadata ip", entry: { source: "https://169.254.169.254/latest/meta-data", sourceType: "git" } },
		{ label: "embedded creds", entry: { source: "https://user:secret@example.com/repo.git", sourceType: "git" } },
		{ label: "skillPath escape", entry: { source: "owner/repo", sourceType: "github", skillPath: "../../etc/passwd" } },
		{ label: "bad commit", entry: { source: "owner/repo", sourceType: "github", commit: "not-a-sha" } },
		{ label: "flag ref", entry: { source: "owner/repo", sourceType: "github", ref: "--upload-pack=evil" } },
	];
	for (const c of badCases) {
		writeLock({ version: 2, skills: { demo: c.entry } });
		assert.throws(() => parseSkillsLock(dir), /invalid skills-lock\.json|escapes root|unsafe/, `expected reject for ${c.label}`);
	}
});

test("stageLockedSkills stages confined skills once per repo, preserves executable bits, and refuses symlinks", (t) => {
	const repoDir = makeTempDir(t, "pine-locked-repo-");
	const dstDir = makeTempDir(t, "pine-locked-dst-");
	const skillDir = path.join(repoDir, "shared", "skills", "device-reel");
	fs.mkdirSync(path.join(skillDir, "bin"), { recursive: true });
	fs.mkdirSync(path.join(repoDir, ".git"), { recursive: true });
	fs.writeFileSync(path.join(skillDir, "SKILL.md"), "---\nname: device-reel\ndescription: Demo reel skill.\n---\n# Device Reel\n");
	const binFile = path.join(skillDir, "bin", "reel-demo");
	fs.writeFileSync(binFile, "#!/bin/sh\necho ok\n", { mode: 0o755 });

	const secondDir = path.join(repoDir, "shared", "skills", "extra-skill");
	fs.mkdirSync(secondDir, { recursive: true });
	fs.writeFileSync(path.join(secondDir, "SKILL.md"), "---\nname: extra-skill\ndescription: Second skill.\n---\n# Extra\n");

	let cloneCalls = 0;
	const sha = "0976199e266440e811a3ced640f68a462fcf1c54";
	const staged = stageLockedSkills(
		[
			{
				name: "device-reel",
				source: "abernier/dotagents",
				sourceType: "github",
				cloneUrl: "https://github.com/abernier/dotagents.git",
				skillPath: "shared/skills/device-reel/SKILL.md",
				ref: "main",
				commit: sha,
			},
			{
				name: "extra-skill",
				source: "abernier/dotagents",
				sourceType: "github",
				cloneUrl: "https://github.com/abernier/dotagents.git",
				skillPath: "shared/skills/extra-skill/SKILL.md",
				ref: "main",
				commit: sha,
			},
		],
		dstDir,
		{
			clone: () => {
				cloneCalls += 1;
				return repoDir;
			},
		},
	);

	assert.equal(cloneCalls, 1);
	assert.equal(staged.length, 2);
	assert.ok(fs.existsSync(path.join(dstDir, "device-reel", "SKILL.md")));
	assert.ok(fs.existsSync(path.join(dstDir, "extra-skill", "SKILL.md")));
	if (process.platform !== "win32") {
		const mode = fs.statSync(path.join(dstDir, "device-reel", "bin", "reel-demo")).mode & 0o777;
		assert.equal(mode, 0o700);
	}

	// Security boundary: symlinks inside cloned skill directories must be rejected and partial output cleaned up.
	const evilRepo = makeTempDir(t, "pine-locked-evil-");
	const evilSkill = path.join(evilRepo, "skills", "bad-skill");
	fs.mkdirSync(evilSkill, { recursive: true });
	fs.writeFileSync(path.join(evilSkill, "SKILL.md"), "---\nname: bad-skill\ndescription: Evil.\n---\n# Bad\n");
	fs.symlinkSync("/etc/hosts", path.join(evilSkill, "leak.txt"));
	const evilDst = makeTempDir(t, "pine-locked-evil-dst-");
	assert.throws(
		() =>
			stageLockedSkills(
				[
					{
						name: "bad-skill",
						source: "owner/repo",
						sourceType: "github",
						cloneUrl: "https://github.com/owner/repo.git",
						skillPath: "skills/bad-skill/SKILL.md",
					},
				],
				evilDst,
				{ clone: () => evilRepo },
			),
		/symlink/,
	);
	assert.equal(fs.existsSync(path.join(evilDst, "bad-skill", "leak.txt")), false);
});

