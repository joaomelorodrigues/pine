import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
	AGENT_PLUGIN_SCHEMA,
	AGENT_PLUGIN_SCHEMA_1_0,
	ATTACHED_PLUGINS_FILE,
	ORIGIN_BASE_DIR,
	ORIGIN_FILE,
	PINE_EXTENSION_KEY,
	PINE_TEMPLATE_REL,
} from "../src/agent-bundle.ts";
import {
	addCatalog,
	catalogCacheDir,
	inspectCatalogDir,
	installFromCatalog,
	listCatalogs,
	refreshCatalog,
	removeCatalog,
	resolveCatalogPlugin,
	setCatalogEnabled,
} from "../src/agent-catalog.ts";
import { agentSkillsDir, DEFAULT_CATALOGS, loadConfig, PINE_ROOT } from "../src/config.ts";
import { harness } from "./support/harness.ts";

function makeTempDir(t: { after: (fn: () => void) => void }, prefix: string): string {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function makePineHome(t: { after: (fn: () => void) => void }): string {
	const home = makeTempDir(t, "pine-catalog-home-");
	fs.writeFileSync(path.join(home, "pine.json"), JSON.stringify({ http: false }, null, 2));
	const ws = path.join(home, "agents", "main", "workspace");
	fs.mkdirSync(ws, { recursive: true });
	fs.writeFileSync(path.join(home, "agents", "main", "agent.json"), JSON.stringify({}, null, 2));
	fs.writeFileSync(path.join(ws, "AGENTS.md"), "You are main.\n");
	return home;
}

function writePineAgentPlugin(dir: string, name: string, opts: { version?: string; description?: string; skill?: string; envKey?: string } = {}): void {
	const version = opts.version ?? "1.0.0";
	const skill = opts.skill ?? "triage";
	const envKey = opts.envKey ?? "CATALOG_AGENT_TOKEN";
	fs.mkdirSync(path.join(dir, PINE_EXTENSION_KEY), { recursive: true });
	fs.mkdirSync(path.join(dir, "skills", skill), { recursive: true });
	fs.writeFileSync(
		path.join(dir, "plugin.json"),
		JSON.stringify(
			{
				$schema: AGENT_PLUGIN_SCHEMA,
				name,
				version,
				description: opts.description ?? `Pine agent ${name}`,
				extensions: {
					[PINE_EXTENSION_KEY]: {
						schemaVersion: 1,
						template: PINE_TEMPLATE_REL,
						workspaceFiles: [`${PINE_EXTENSION_KEY}/AGENTS.md`],
					},
				},
			},
			null,
			2,
		),
	);
	fs.writeFileSync(path.join(dir, PINE_EXTENSION_KEY, "AGENTS.md"), `You are ${name}. Workspace: \${PINE_WORKSPACE}.\n`);
	fs.writeFileSync(
		path.join(dir, PINE_TEMPLATE_REL),
		JSON.stringify({ tools: ["read", "ls"], sources: [], routes: [], schedules: [], requiredEnv: [envKey] }, null, 2),
	);
	fs.writeFileSync(
		path.join(dir, "skills", skill, "SKILL.md"),
		`---\nname: ${skill}\ndescription: Skill ${skill} for ${name}.\n---\nFollow ${skill} steps.\n`,
	);
	fs.writeFileSync(
		path.join(dir, "mcp.json"),
		JSON.stringify({ mcpServers: { [`${name}-mcp`]: { url: "https://api.example.com/mcp", headers: { Authorization: `Bearer \${${envKey}}` } } } }, null, 2),
	);
}

function writeThirdPartyPlugin(dir: string, name: string, opts: { schema?: string; version?: string; skill?: string; envKey?: string } = {}): void {
	const skill = opts.skill ?? "lint-docs";
	fs.mkdirSync(path.join(dir, "skills", skill), { recursive: true });
	fs.writeFileSync(
		path.join(dir, "plugin.json"),
		JSON.stringify(
			{
				$schema: opts.schema ?? AGENT_PLUGIN_SCHEMA_1_0,
				name,
				...(opts.version ? { version: opts.version } : {}),
				description: `Third-party plugin ${name}`,
			},
			null,
			2,
		),
	);
	fs.writeFileSync(
		path.join(dir, "skills", skill, "SKILL.md"),
		`---\nname: ${skill}\ndescription: Lint docs cleanly.\n---\nCheck headings.\n`,
	);
	if (opts.envKey) {
		fs.writeFileSync(
			path.join(dir, "mcp.json"),
			JSON.stringify({ mcpServers: { [`${name}-srv`]: { url: "https://plugin.example.com/mcp", headers: { Authorization: `Bearer \${${opts.envKey}}` } } } }, null, 2),
		);
	}
}

function initGitRepo(workDir: string, bareDir: string): string {
	const gitEnv = {
		...process.env,
		GIT_AUTHOR_NAME: "Test",
		GIT_AUTHOR_EMAIL: "test@example.com",
		GIT_COMMITTER_NAME: "Test",
		GIT_COMMITTER_EMAIL: "test@example.com",
	};
	execFileSync("git", ["init", "-b", "main"], { cwd: workDir, stdio: "pipe", env: gitEnv });
	execFileSync("git", ["add", "."], { cwd: workDir, stdio: "pipe", env: gitEnv });
	execFileSync("git", ["commit", "-m", "initial catalog"], { cwd: workDir, stdio: "pipe", env: gitEnv });
	const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: workDir, stdio: "pipe", env: gitEnv }).toString("utf8").trim();
	execFileSync("git", ["clone", "--bare", workDir, bareDir], { stdio: "pipe", env: gitEnv });
	return sha;
}

test("marketplace manifest discovery order: marketplace.json > .agents/plugins/marketplace.json > .claude-plugin/marketplace.json", (t) => {
	const root = makeTempDir(t, "pine-mkt-discover-");

	// 1. Only .claude-plugin/marketplace.json
	const claudeDir = path.join(root, "claude-only");
	writeThirdPartyPlugin(path.join(claudeDir, "plugins", "alpha"), "alpha", { version: "0.2.0" });
	fs.mkdirSync(path.join(claudeDir, ".claude-plugin"), { recursive: true });
	fs.writeFileSync(
		path.join(claudeDir, ".claude-plugin", "marketplace.json"),
		JSON.stringify({ name: "Claude Marketplace", plugins: [{ name: "alpha", source: "./plugins/alpha" }] }),
	);
	const snapClaude = inspectCatalogDir(claudeDir);
	assert.equal(snapClaude.manifestPath, ".claude-plugin/marketplace.json");
	assert.equal(snapClaude.entries.length, 1);
	assert.equal(snapClaude.entries[0].kind, "plugin");

	// 2. .agents/plugins/marketplace.json takes precedence over .claude-plugin/marketplace.json
	const agentsDir = path.join(root, "agents-pref");
	writePineAgentPlugin(path.join(agentsDir, "agents", "beta"), "beta");
	writeThirdPartyPlugin(path.join(agentsDir, "plugins", "alpha"), "alpha");
	fs.mkdirSync(path.join(agentsDir, ".claude-plugin"), { recursive: true });
	fs.mkdirSync(path.join(agentsDir, ".agents", "plugins"), { recursive: true });
	fs.writeFileSync(
		path.join(agentsDir, ".claude-plugin", "marketplace.json"),
		JSON.stringify({ plugins: [{ name: "alpha", source: "./plugins/alpha" }] }),
	);
	fs.writeFileSync(
		path.join(agentsDir, ".agents", "plugins", "marketplace.json"),
		JSON.stringify({ name: "Agents Marketplace", plugins: [{ name: "beta", source: "./agents/beta" }] }),
	);
	const snapAgents = inspectCatalogDir(agentsDir);
	assert.equal(snapAgents.manifestPath, ".agents/plugins/marketplace.json");
	assert.equal(snapAgents.entries.length, 1);
	assert.equal(snapAgents.entries[0].name, "beta");
	assert.equal(snapAgents.entries[0].kind, "agent");

	// 3. Root marketplace.json takes highest precedence
	fs.writeFileSync(
		path.join(agentsDir, "marketplace.json"),
		JSON.stringify({
			name: "Root Marketplace",
			plugins: [
				{ name: "beta", source: "./agents/beta", tags: ["ops", "pine"], author: { name: "Pine" } },
				{ name: "alpha", source: "./plugins/alpha", tags: ["docs"], author: "Community" },
			],
		}),
	);
	const snapRoot = inspectCatalogDir(agentsDir);
	assert.equal(snapRoot.manifestPath, "marketplace.json");
	assert.equal(snapRoot.entries.length, 2);
	const beta = snapRoot.entries.find((e) => e.name === "beta")!;
	const alpha = snapRoot.entries.find((e) => e.name === "alpha")!;
	assert.equal(beta.kind, "agent");
	assert.deepEqual(beta.skills, ["triage"]);
	assert.deepEqual(beta.mcpServers, ["beta-mcp"]);
	assert.deepEqual(beta.requiredEnv, ["CATALOG_AGENT_TOKEN"]);
	assert.deepEqual(beta.tags, ["ops", "pine"]);
	assert.deepEqual(beta.author, { name: "Pine" });

	assert.equal(alpha.kind, "plugin");
	assert.deepEqual(alpha.skills, ["lint-docs"]);
	assert.deepEqual(alpha.mcpServers, []);
	assert.equal(alpha.author, "Community");
});

test("default pmndre catalog is pre-configured, and disabling or removing it persists across loadConfig restarts", (t) => {
	const home = makePineHome(t);

	// Fresh pine.json without catalogs key gets the default pmndre catalog.
	const cfg1 = loadConfig(home);
	assert.equal(cfg1.catalogs.length, 1);
	assert.deepEqual(cfg1.catalogs[0], DEFAULT_CATALOGS[0]);
	assert.equal(cfg1.catalogs[0].id, "pmndre");
	assert.equal(cfg1.catalogs[0].builtin, true);
	assert.equal(cfg1.catalogs[0].enabled, true);

	// Disabling pmndre persists across reload.
	const disabled = setCatalogEnabled(cfg1, "pmndre", false);
	assert.equal(disabled.enabled, false);
	const cfg2 = loadConfig(home);
	assert.equal(cfg2.catalogs.length, 1);
	assert.equal(cfg2.catalogs[0].id, "pmndre");
	assert.equal(cfg2.catalogs[0].enabled, false);

	// Removing pmndre persists across reload (never silently re-added).
	removeCatalog(cfg2, "pmndre");
	const cfg3 = loadConfig(home);
	assert.deepEqual(cfg3.catalogs, []);
	assert.deepEqual(listCatalogs(cfg3), []);
});

test("adding, disabling, or removing a catalog persists across loadConfig restarts", async (t) => {
	const home = makePineHome(t);
	const tmp = makeTempDir(t, "pine-cat-persist-");
	const dir = path.join(tmp, "tap");
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, "marketplace.json"), JSON.stringify({ name: "My Tap", plugins: [] }));

	const cfg1 = loadConfig(home);
	assert.equal(cfg1.catalogs[0]?.id, "pmndre");

	// Adding a catalog persists across reload.
	const added = await addCatalog(cfg1, { id: "my-tap", name: "My Tap", source: dir });
	assert.equal(added.id, "my-tap");
	assert.equal(added.enabled, true);
	const cfg2 = loadConfig(home);
	assert.equal(cfg2.catalogs.some((c) => c.id === "my-tap" && c.enabled), true);

	// Disabling persists across reload.
	const disabled = setCatalogEnabled(cfg2, "my-tap", false);
	assert.equal(disabled.enabled, false);
	const cfg3 = loadConfig(home);
	assert.equal(cfg3.catalogs.find((c) => c.id === "my-tap")?.enabled, false);

	// Removing persists across reload.
	removeCatalog(cfg3, "my-tap");
	const cfg4 = loadConfig(home);
	assert.equal(cfg4.catalogs.some((c) => c.id === "my-tap"), false);
	assert.equal(cfg4.catalogs[0]?.id, "pmndre");
});

test("git bare/file catalog: commit pinning, refresh after commit, path traversal and escaping symlink rejection", async (t) => {
	const tmp = makeTempDir(t, "pine-git-cat-");
	const workDir = path.join(tmp, "work");
	const bareDir = path.join(tmp, "catalog.git");
	writePineAgentPlugin(path.join(workDir, "agents", "scout"), "scout", { version: "1.0.0", skill: "recon", envKey: "SCOUT_KEY" });
	writeThirdPartyPlugin(path.join(workDir, "plugins", "fmt"), "fmt", { skill: "format-md", envKey: "FMT_KEY" });
	fs.writeFileSync(
		path.join(workDir, "marketplace.json"),
		JSON.stringify(
			{
				name: "Local Git Catalog",
				plugins: [
					{ name: "scout", source: "./agents/scout" },
					{ name: "fmt", source: "./plugins/fmt" },
				],
			},
			null,
			2,
		),
	);
	const sha1 = initGitRepo(workDir, bareDir);

	const home = makePineHome(t);
	const cfg = loadConfig(home);
	const added = await addCatalog(cfg, { id: "local-git", name: "Local Git", source: `file://${bareDir}`, refresh: true });
	assert.equal(added.id, "local-git");
	assert.equal(added.commit, sha1);
	assert.equal(added.entries.length, 2);
	assert.ok(fs.existsSync(path.join(catalogCacheDir(cfg, "local-git"), "repo", "marketplace.json")));

	// Push a second commit to the bare repo and verify refreshCatalog updates pinned commit + version.
	writePineAgentPlugin(path.join(workDir, "agents", "scout"), "scout", { version: "1.1.0", skill: "recon", envKey: "SCOUT_KEY" });
	const gitEnv = {
		...process.env,
		GIT_AUTHOR_NAME: "Test",
		GIT_AUTHOR_EMAIL: "test@example.com",
		GIT_COMMITTER_NAME: "Test",
		GIT_COMMITTER_EMAIL: "test@example.com",
	};
	execFileSync("git", ["add", "."], { cwd: workDir, stdio: "pipe", env: gitEnv });
	execFileSync("git", ["commit", "-m", "bump scout to 1.1.0"], { cwd: workDir, stdio: "pipe", env: gitEnv });
	const sha2 = execFileSync("git", ["rev-parse", "HEAD"], { cwd: workDir, stdio: "pipe", env: gitEnv }).toString("utf8").trim();
	execFileSync("git", ["push", bareDir, "main"], { cwd: workDir, stdio: "pipe", env: gitEnv });

	const refreshed = await refreshCatalog(cfg, "local-git");
	assert.equal(refreshed.commit, sha2);
	assert.notEqual(sha1, sha2);
	const scoutEntry = refreshed.entries.find((e) => e.name === "scout")!;
	assert.equal(scoutEntry.version, "1.1.0");
	assert.equal(scoutEntry.commit, sha2);

	// Resolve & install scout (default mode: agent) -> writes origin.json with catalog + pinned commit + origin-base/.
	const resolved = await resolveCatalogPlugin(cfg, "local-git", "scout");
	assert.equal(resolved.kind, "agent");
	assert.equal(resolved.commit, sha2);

	const installedAgent = await installFromCatalog(cfg, "local-git", "scout", { env: { SCOUT_KEY: "scout_secret_123456" } });
	assert.equal(installedAgent.mode, "agent");
	assert.equal(installedAgent.provenance.catalog, "local-git");
	assert.equal(installedAgent.provenance.commit, sha2);
	const scoutDir = path.join(home, "agents", "scout");
	const origin = JSON.parse(fs.readFileSync(path.join(scoutDir, ORIGIN_FILE), "utf8"));
	assert.equal(origin.catalog, "local-git");
	assert.equal(origin.commit, sha2);
	assert.equal(origin.kind, "agent");
	assert.ok(fs.existsSync(path.join(scoutDir, ORIGIN_BASE_DIR, "AGENTS.md")));

	// Install fmt (default mode: attach) -> attaches to main agent with attached-plugins.json provenance.
	const installedPlugin = await installFromCatalog(cfg, "local-git", "fmt", { agentId: "main", env: { FMT_KEY: "fmt_secret_123456" } });
	assert.equal(installedPlugin.mode, "attach");
	assert.equal(installedPlugin.result.agentId, "main");
	assert.deepEqual(installedPlugin.result.skills, ["format-md"]);
	assert.deepEqual(installedPlugin.result.mcpServers, ["fmt-srv"]);
	assert.ok(fs.existsSync(path.join(agentSkillsDir(cfg.agents.main), "format-md", "SKILL.md")));
	const attachedMeta = JSON.parse(fs.readFileSync(path.join(cfg.agents.main.dir, ATTACHED_PLUGINS_FILE), "utf8"));
	assert.equal(attachedMeta.plugins[0].provenance.catalog, "local-git");
	assert.equal(attachedMeta.plugins[0].provenance.commit, sha2);

	// Path traversal in marketplace.json source MUST be rejected.
	const evilDir = path.join(tmp, "evil-traversal");
	fs.mkdirSync(evilDir, { recursive: true });
	fs.writeFileSync(
		path.join(evilDir, "marketplace.json"),
		JSON.stringify({ plugins: [{ name: "escape", source: "../outside-secret" }] }),
	);
	assert.throws(() => inspectCatalogDir(evilDir), /escapes root/);

	// Escaping symlink in marketplace.json MUST be rejected.
	const outsideFile = path.join(tmp, "outside.json");
	fs.writeFileSync(outsideFile, JSON.stringify({ plugins: [] }));
	const symlinkCat = path.join(tmp, "evil-symlink");
	fs.mkdirSync(symlinkCat, { recursive: true });
	fs.symlinkSync(outsideFile, path.join(symlinkCat, "marketplace.json"));
	assert.throws(() => inspectCatalogDir(symlinkCat), /escapes root/);
});

test("Control API /catalogs CRUD + refresh + install (agent & attach) and CLI pine catalog", async (t) => {
	const catDir = makeTempDir(t, "pine-http-cat-");
	writePineAgentPlugin(path.join(catDir, "agents", "helper"), "helper", { version: "2.0.0", skill: "summarize", envKey: "HELPER_KEY" });
	writeThirdPartyPlugin(path.join(catDir, "plugins", "notes"), "notes", { skill: "quick-note" });
	fs.writeFileSync(
		path.join(catDir, "marketplace.json"),
		JSON.stringify({
			name: "HTTP Test Catalog",
			plugins: [
				{ name: "helper", source: "./agents/helper" },
				{ name: "notes", source: "./plugins/notes" },
			],
		}),
	);

	const h = await harness({
		pine: { http: { port: 0 }, main: "main" },
		agents: { main: { agent: { mode: "auto" } } },
	});
	t.after(() => h.close());
	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	const headers = { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" };

	// Unauthenticated and cross-origin browser requests rejected.
	const unauth = await fetch(`${base}/catalogs`);
	assert.equal(unauth.status, 401);
	const crossOrigin = await fetch(`${base}/catalogs`, { headers: { ...headers, origin: "https://evil.example" } });
	assert.equal(crossOrigin.status, 403);

	// GET /catalogs returns the default pmndre catalog.
	const list1 = await fetch(`${base}/catalogs`, { headers }).then((r) => r.json() as Promise<{ catalogs: any[] }>);
	assert.ok(list1.catalogs.some((c) => c.id === "pmndre" && c.builtin === true && c.enabled === true));

	// POST /catalogs adds a catalog, PATCH disables it, and DELETE removes it.
	const tempAdd = await fetch(`${base}/catalogs`, {
		method: "POST",
		headers,
		body: JSON.stringify({ id: "temp-tap", name: "Temp Tap", source: catDir, refresh: false }),
	});
	assert.equal(tempAdd.status, 200);
	const patchRes = await fetch(`${base}/catalogs/temp-tap`, {
		method: "PATCH",
		headers,
		body: JSON.stringify({ enabled: false }),
	});
	assert.equal(patchRes.status, 200);
	const patched = (await patchRes.json()) as { catalog: any };
	assert.equal(patched.catalog.enabled, false);

	const delRes = await fetch(`${base}/catalogs/temp-tap`, { method: "DELETE", headers });
	assert.equal(delRes.status, 200);
	assert.deepEqual(await delRes.json(), { removed: true, id: "temp-tap" });

	// 404 on unknown catalog.
	const missingRes = await fetch(`${base}/catalogs/does-not-exist/refresh`, { method: "POST", headers, body: "{}" });
	assert.equal(missingRes.status, 404);

	// POST /catalogs adds our local catalog without refresh, then POST /catalogs/:id/refresh loads entries.
	const addRes = await fetch(`${base}/catalogs`, {
		method: "POST",
		headers,
		body: JSON.stringify({ id: "team", name: "Team Catalog", source: catDir }),
	});
	assert.equal(addRes.status, 200);
	const added = (await addRes.json()) as { catalog: any };
	assert.equal(added.catalog.id, "team");
	assert.deepEqual(added.catalog.entries, []);

	const refRes = await fetch(`${base}/catalogs/team/refresh`, { method: "POST", headers, body: "{}" });
	assert.equal(refRes.status, 200);
	const refreshed = (await refRes.json()) as { catalog: any };
	assert.equal(refreshed.catalog.entries.length, 2);

	// POST /catalogs/team/install for kind: "agent" defaults to mode: "agent" (dryRun then real).
	const dryAgentRes = await fetch(`${base}/catalogs/team/install`, {
		method: "POST",
		headers,
		body: JSON.stringify({ plugin: "helper", dryRun: true }),
	});
	assert.equal(dryAgentRes.status, 200);
	const dryAgent = (await dryAgentRes.json()) as any;
	assert.equal(dryAgent.mode, "agent");
	assert.equal(dryAgent.result.dryRun, true);
	assert.deepEqual(dryAgent.result.missingEnv, ["HELPER_KEY"]);

	const realAgentRes = await fetch(`${base}/catalogs/team/install`, {
		method: "POST",
		headers,
		body: JSON.stringify({ plugin: "helper", env: { HELPER_KEY: "helper_api_secret_777" } }),
	});
	assert.equal(realAgentRes.status, 200);
	const realAgent = (await realAgentRes.json()) as any;
	assert.equal(realAgent.mode, "agent");
	assert.equal(realAgent.result.id, "helper");
	assert.deepEqual(realAgent.result.missingEnv, []);
	assert.ok(h.pine.cfg.agents.helper, "installed catalog agent should be live in daemon");

	// POST /catalogs/team/install for kind: "plugin" defaults to mode: "attach".
	const attachRes = await fetch(`${base}/catalogs/team/install`, {
		method: "POST",
		headers,
		body: JSON.stringify({ plugin: "notes", agentId: "main" }),
	});
	assert.equal(attachRes.status, 200);
	const attached = (await attachRes.json()) as any;
	assert.equal(attached.mode, "attach");
	assert.equal(attached.result.agentId, "main");
	assert.deepEqual(attached.result.skills, ["quick-note"]);

	// POST /catalogs/:id/enabled and POST /catalogs/:id/remove aliases (used by GET/POST-only desktop/web/mobile bridges).
	const postDisableRes = await fetch(`${base}/catalogs/team/enabled`, {
		method: "POST",
		headers,
		body: JSON.stringify({ enabled: false }),
	});
	assert.equal(postDisableRes.status, 200);
	assert.equal(((await postDisableRes.json()) as { catalog: any }).catalog.enabled, false);

	const postRemoveRes = await fetch(`${base}/catalogs/team/remove`, {
		method: "POST",
		headers,
		body: "{}",
	});
	assert.equal(postRemoveRes.status, 200);
	assert.deepEqual(await postRemoveRes.json(), { removed: true, id: "team" });

	// CLI smoke test (offline against a fresh temp home).
	const cliHome = makePineHome(t);
	const runCli = (args: string[]) =>
		execFileSync(process.execPath, [path.join(PINE_ROOT, "src", "cli.ts"), "--home", cliHome, ...args], {
			stdio: ["ignore", "pipe", "pipe"],
			encoding: "utf8",
		});

	const cliAdded = JSON.parse(runCli(["catalog", "add", catDir, "--id", "local", "--json"]));
	assert.equal(cliAdded.catalog.id, "local");

	const cliRefreshed = JSON.parse(runCli(["catalog", "refresh", "local", "--json"]));
	assert.equal(cliRefreshed.catalog.entries.length, 2);

	const cliList = JSON.parse(runCli(["catalog", "list", "--json"]));
	assert.ok(cliList.catalogs.some((c: any) => c.id === "local" && c.entries.length === 2));

	const cliDryInstall = JSON.parse(runCli(["catalog", "install", "local", "notes", "--dry-run", "--json"]));
	assert.equal(cliDryInstall.mode, "attach");
	assert.equal(cliDryInstall.result.dryRun, true);

	const cliRemoved = JSON.parse(runCli(["catalog", "remove", "local", "--json"]));
	assert.deepEqual(cliRemoved, { removed: true, id: "local" });
});
