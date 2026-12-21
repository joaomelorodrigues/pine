import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
	AGENT_PLUGIN_SCHEMA,
	DISABLED_IMPORTS_FILE,
	exportAgentBundle,
	importAgentBundle,
	PINE_EXTENSION_KEY,
	PINE_TEMPLATE_REL,
	validateAgentBundle,
} from "../src/agent-bundle.ts";
import { loadConfig } from "../src/config.ts";
import { describe, install, listExtensions, loadedFor, propose } from "../src/extensions.ts";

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

	// Missing or wrong $schema is fatal.
	const badSchema = path.join(dir, "bad-schema");
	fs.mkdirSync(badSchema);
	fs.writeFileSync(path.join(badSchema, "plugin.json"), JSON.stringify({ $schema: "https://example.com/old.json", name: "x", version: "1.0.0" }));
	assert.throws(() => validateAgentBundle(badSchema), /\$schema/);

	const noSchema = path.join(dir, "no-schema");
	fs.mkdirSync(noSchema);
	fs.writeFileSync(path.join(noSchema, "plugin.json"), JSON.stringify({ name: "x", version: "1.0.0" }));
	assert.throws(() => validateAgentBundle(noSchema), /\$schema/);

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

	// Path traversal in mcp.json ${PLUGIN_ROOT}/../... rejected.
	const mcpTraversal = path.join(dir, "mcp-traversal");
	fs.mkdirSync(mcpTraversal);
	fs.writeFileSync(path.join(mcpTraversal, "plugin.json"), JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: "mcpt", version: "1.0.0" }));
	fs.writeFileSync(
		path.join(mcpTraversal, "mcp.json"),
		JSON.stringify({ mcpServers: { srv: { command: "node", args: ["${PLUGIN_ROOT}/../../etc/passwd"] } } }),
	);
	assert.throws(() => validateAgentBundle(mcpTraversal), /escapes root/);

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

	// MCP keeps placeholder, never expands .env secret value, records requiredEnv.
	const mcpText = fs.readFileSync(path.join(outDir, "mcp.json"), "utf8");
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
