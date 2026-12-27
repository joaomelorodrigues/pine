import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { classify } from "../src/actions.ts";
import { AGENT_PLUGIN_SCHEMA, DISABLED_IMPORTS_FILE, PINE_EXTENSION_KEY, relocateCatalogFilesOnRename, rewriteRouteAgentId, validateAgentBundle } from "../src/agent-bundle.ts";
import { addCatalog, installFromCatalog } from "../src/agent-catalog.ts";
import { inspectCatalogSync, stageUpstreamBundle } from "../src/catalog-sync.ts";
import { loadConfig } from "../src/config.ts";
import { rootsFor } from "../src/security.ts";

const RM_OPTS = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 } as const;

function writeFile(file: string, content: string): void {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content, "utf8");
}

function makeLocalCatalogFixture(): { root: string; catalogDir: string; home: string; cleanup: () => void } {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-catalog-sync-sec-")));
	const catalogDir = path.join(root, "tap");
	const home = path.join(root, "home");

	writeFile(
		path.join(catalogDir, "marketplace.json"),
		JSON.stringify(
			{
				name: "sec-tap",
				plugins: [{ name: "scout", source: "./agents/scout", description: "Scout agent" }],
			},
			null,
			2,
		),
	);
	writeFile(
		path.join(catalogDir, "agents", "scout", "plugin.json"),
		JSON.stringify(
			{
				$schema: AGENT_PLUGIN_SCHEMA,
				name: "scout",
				version: "1.0.0",
				description: "Scout agent",
				extensions: {
					[PINE_EXTENSION_KEY]: {
						schemaVersion: 1,
						template: `${PINE_EXTENSION_KEY}/agent-template.json`,
						workspaceFiles: ["AGENTS.md", "SOUL.md"],
						includedFiles: ["runbook.md"],
					},
				},
			},
			null,
			2,
		),
	);
	writeFile(
		path.join(catalogDir, "agents", "scout", PINE_EXTENSION_KEY, "agent-template.json"),
		JSON.stringify({ tools: ["read", "edit"], thinking: "medium", mode: "auto", sources: [], routes: [], schedules: [], requiredEnv: [] }, null, 2),
	);
	writeFile(path.join(catalogDir, "agents", "scout", PINE_EXTENSION_KEY, "AGENTS.md"), "# Scout\n\nWorkspace: ${PINE_WORKSPACE}\n");
	writeFile(path.join(catalogDir, "agents", "scout", PINE_EXTENSION_KEY, "SOUL.md"), "# Tone\n\nConcise.\n");
	writeFile(path.join(catalogDir, "agents", "scout", PINE_EXTENSION_KEY, "files", "runbook.md"), "# Runbook\n\nDir: ${PINE_WORKSPACE}\n");

	fs.mkdirSync(path.join(home, "agents", "main", "workspace"), { recursive: true });
	writeFile(path.join(home, "pine.json"), JSON.stringify({ main: "main", defaults: { model: "anthropic/claude-sonnet-4-6" }, catalogs: [] }, null, 2));
	writeFile(path.join(home, "agents", "main", "agent.json"), JSON.stringify({ tools: ["read", "edit"] }, null, 2));
	writeFile(path.join(home, "agents", "main", "workspace", "AGENTS.md"), "# Main\n");

	return {
		root,
		catalogDir,
		home,
		cleanup: () => fs.rmSync(root, RM_OPTS),
	};
}

test("catalog-sync security: classify gates mutating ops as setup and status as look", () => {
	const fx = makeLocalCatalogFixture();
	try {
		const cfg = loadConfig(fx.home);
		const roots = rootsFor(cfg, cfg.agents.main);
		const ctx = { roots, cwd: roots.cwd, shellReaches: false, sends: false, reachable: () => false };

		assert.equal(classify("catalog_sync", {}, ctx).cls, "look");
		assert.equal(classify("catalog_sync", { op: "status", refresh: true }, ctx).cls, "look");
		assert.equal(classify("catalog_sync", { op: "advance_base" }, ctx).cls, "setup");
		assert.equal(classify("catalog_sync", { op: "stage_upstream", outDir: "out" }, ctx).cls, "setup");
	} finally {
		fx.cleanup();
	}
});

test("agent-bundle import: rewriteRouteAgentId retargets agent/<id> topics and run.agent without touching other agents", () => {
	const rewritten = rewriteRouteAgentId(
		{
			name: "cleanup-lock",
			on: ["agent/pine-social/failed", "source/watch@pine-social", "agent/other/failed"],
			of: "pine-social",
			run: { command: "rm -f pr-reels.lock", agent: "pine-social" },
			enabled: true,
		},
		"pine-social",
		"pine-social-dogfood",
	);
	assert.equal(rewritten.enabled, false);
	assert.equal(rewritten.of, "pine-social-dogfood");
	assert.deepEqual(rewritten.on, [
		"agent/pine-social-dogfood/failed",
		"source/watch@pine-social-dogfood",
		"agent/other/failed",
	]);
	assert.deepEqual(rewritten.run, { command: "rm -f pr-reels.lock", agent: "pine-social-dogfood" });
});

test("catalog-sync security: excludes private files, normalizes paths, blocks .env/secret leaks and outDir escapes", async () => {
	const fx = makeLocalCatalogFixture();
	try {
		const cfg = loadConfig(fx.home);
		await addCatalog(cfg, { id: "tap", name: "Sec Tap", source: fx.catalogDir, refresh: true });
		await installFromCatalog(cfg, "tap", "scout", { mode: "agent", id: "scout" });

		const agent = cfg.agents.scout;
		writeFile(path.join(agent.workspace, "AGENTS.md"), `# Scout\n\nWorkspace: ${agent.workspace}\nHome: ${cfg.home}\n`);
		writeFile(path.join(agent.workspace, "MEMORY.md"), "# Private memory\n");
		writeFile(path.join(agent.workspace, "USER.md"), "# Private user\n");
		writeFile(path.join(agent.workspace, ".env"), "LOCAL_SECRET=local_secret_987654\n");
		writeFile(path.join(fx.home, ".env"), "API_TOKEN=super_secret_value_12345\n");

		// Private files never surface in tracked or untracked sync lists.
		const status = await inspectCatalogSync(cfg, "scout", { refresh: false });
		const tracked = new Set(status.files.map((f) => f.path));
		for (const forbidden of ["MEMORY.md", "USER.md", ".env"]) {
			assert.ok(!tracked.has(forbidden), `${forbidden} must not be tracked`);
			assert.ok(!status.untrackedWorkspaceFiles.includes(forbidden), `${forbidden} must not appear in untracked candidates`);
		}

		// Staged upstream bundle normalizes local paths and omits MEMORY.md.
		const cleanStage = path.join(agent.workspace, "clean-stage");
		await stageUpstreamBundle(cfg, "scout", cleanStage, { files: ["AGENTS.md"] });
		const stagedAgents = fs.readFileSync(path.join(cleanStage, PINE_EXTENSION_KEY, "AGENTS.md"), "utf8");
		assert.ok(stagedAgents.includes("${PINE_WORKSPACE}"));
		assert.ok(stagedAgents.includes("${PINE_HOME}"));
		assert.ok(!stagedAgents.includes(agent.workspace));
		assert.ok(!stagedAgents.includes(cfg.home));
		assert.ok(!fs.existsSync(path.join(cleanStage, PINE_EXTENSION_KEY, "MEMORY.md")));
		assert.doesNotThrow(() => validateAgentBundle(cleanStage));

		// Rejects .env secret leak and removes partial staging directory.
		writeFile(path.join(agent.workspace, "AGENTS.md"), "# Scout\n\nToken: super_secret_value_12345\n");
		const leakStage = path.join(agent.workspace, "leak-stage");
		await assert.rejects(() => stageUpstreamBundle(cfg, "scout", leakStage), /API_TOKEN/);
		assert.ok(!fs.existsSync(leakStage), "failed staging dir must be cleaned up");

		// Rejects hardcoded secret patterns even when not in .env.
		writeFile(path.join(agent.workspace, "AGENTS.md"), "# Scout\n\nKey: ghp_1234567890abcdefghij123456\n");
		const tokenStage = path.join(agent.workspace, "token-stage");
		await assert.rejects(() => stageUpstreamBundle(cfg, "scout", tokenStage), /secret|GitHub token/i);
		assert.ok(!fs.existsSync(tokenStage));

		// Rejects explicit forbidden file requests and staging inside pine home outside agent workspace.
		writeFile(path.join(agent.workspace, "AGENTS.md"), "# Scout\n\nClean.\n");
		await assert.rejects(() => stageUpstreamBundle(cfg, "scout", path.join(agent.workspace, "mem-stage"), { files: ["MEMORY.md"] }));
		await assert.rejects(() => stageUpstreamBundle(cfg, "scout", path.join(agent.workspace, "env-stage"), { files: ["files/.env"] }));
		await assert.rejects(() => stageUpstreamBundle(cfg, "scout", path.join(fx.home, "escaped-stage")));
	} finally {
		fx.cleanup();
	}
});

test("catalog-sync security: relocateCatalogFilesOnRename updates origin-base/workspace/disabled routes without following symlinks or touching private files", async () => {
	const fx = makeLocalCatalogFixture();
	try {
		const cfg = loadConfig(fx.home);
		await addCatalog(cfg, { id: "tap", name: "Sec Tap", source: fx.catalogDir, refresh: true });
		await installFromCatalog(cfg, "tap", "scout", { mode: "agent", id: "scout-new" });

		const oldDir = path.join(fx.home, "agents", "scout-new");
		const oldWs = path.join(oldDir, "workspace");
		const newDir = path.join(fx.home, "agents", "scout");
		const newWs = path.join(newDir, "workspace");

		writeFile(
			path.join(oldDir, DISABLED_IMPORTS_FILE),
			JSON.stringify({
				routes: [{ name: "cleanup", on: ["agent/scout-new/failed"], of: "scout-new", run: { agent: "scout-new", command: `rm -f ${oldWs}/lock` }, enabled: false }],
				schedules: [{ name: "tick", every: "1h", task: `check ${oldWs}`, enabled: false }],
			}),
		);
		writeFile(path.join(oldWs, "MEMORY.md"), `keep private reference ${oldWs}\n`);
		writeFile(path.join(oldWs, ".env"), `OLD_PATH=${oldWs}\n`);
		const outside = path.join(fx.root, "outside.txt");
		writeFile(outside, `outside ${oldWs}\n`);
		fs.symlinkSync(outside, path.join(oldDir, "origin-base", "files", "escape.md"));

		fs.renameSync(oldDir, newDir);
		relocateCatalogFilesOnRename(newDir, [oldWs], newWs, "scout-new", "scout");

		assert.ok(fs.readFileSync(path.join(newWs, "AGENTS.md"), "utf8").includes(newWs));
		assert.ok(!fs.readFileSync(path.join(newWs, "AGENTS.md"), "utf8").includes(oldWs));
		assert.ok(fs.readFileSync(path.join(newDir, "origin-base", "AGENTS.md"), "utf8").includes(newWs));
		assert.ok(fs.readFileSync(path.join(newWs, "runbook.md"), "utf8").includes(newWs));
		assert.ok(fs.readFileSync(path.join(newDir, "origin-base", "files", "runbook.md"), "utf8").includes(newWs));

		// Private files and external symlink target must never be modified.
		assert.equal(fs.readFileSync(path.join(newWs, "MEMORY.md"), "utf8"), `keep private reference ${oldWs}\n`);
		assert.equal(fs.readFileSync(path.join(newWs, ".env"), "utf8"), `OLD_PATH=${oldWs}\n`);
		assert.equal(fs.readFileSync(outside, "utf8"), `outside ${oldWs}\n`);

		const disabled = JSON.parse(fs.readFileSync(path.join(newDir, DISABLED_IMPORTS_FILE), "utf8"));
		assert.deepEqual(disabled.routes[0].on, ["agent/scout/failed"]);
		assert.equal(disabled.routes[0].run.agent, "scout");
		assert.equal(disabled.routes[0].run.command, `rm -f ${newWs}/lock`);
		assert.equal(disabled.schedules[0].task, `check ${newWs}`);

		// Reloaded renamed agent has zero spurious upstream/tracked diffs on AGENTS.md.
		fs.unlinkSync(path.join(newDir, "origin-base", "files", "escape.md"));
		const reloaded = loadConfig(fx.home);
		const sync = await inspectCatalogSync(reloaded, "scout", { refresh: false });
		assert.equal(sync.upToDate, true);
		assert.equal(sync.hasUpstreamChanges, false);
		assert.equal(sync.files.find((f) => f.path === "AGENTS.md")?.state, "unchanged");
		assert.equal(sync.files.find((f) => f.path === "files/runbook.md")?.state, "unchanged");
	} finally {
		fx.cleanup();
	}
});
