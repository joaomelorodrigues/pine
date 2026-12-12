import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { promisify } from "node:util";
import { applyAgentChange, checkAgentChange, eraseAgent } from "../src/admin.ts";
import { createAgent } from "../src/agent-admin.ts";
import { loadConfig } from "../src/config.ts";
import { login, readSecret } from "../src/login.ts";
import { Kv, openDb, TaskStore } from "../src/store.ts";
import { cliOutput } from "../src/tui/text.ts";
import { appNews, channelOf, describedVersion, installed, installKind, newer, newestOf, noteChannel, notedChannel, outcome, upToDate, update, versionOf, whatCame, whatChanged } from "../src/update.ts";
import { assertPrivate, harness, until } from "./support/harness.ts";

const run = promisify(execFile);
// "pine init" also fetches the browser, which a test must not do.
process.env.PINE_SKIP_DOWNLOADS = "1";
const CLI = path.resolve(import.meta.dirname, "../src/cli.ts");
const rmOpts = { recursive: true, force: true, maxRetries: 5, retryDelay: 50 } as const;

test("CLI answers cannot issue terminal commands, but pipes get the original text", () => {
	const reply = "a\x1b[2J\x1b]52;c;Yg==\x07b\x1b]8;;https://example.org\x1b\\c\x1b]8;;\x1b\\\n\t\x9b\x07d";
	assert.equal(cliOutput(reply, true), "abc\n\td");
	assert.equal(cliOutput(reply, false), reply);
});

const freePort = () =>
	new Promise<number>((resolve) => {
		const s = net.createServer();
		s.listen(0, "127.0.0.1", () => {
			const { port } = s.address() as net.AddressInfo;
			s.close(() => resolve(port));
		});
	});

test("pine init creates a private home that passes pine check and preserves existing main agent", async (t) => {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-init-")));
	t.after(() => fs.rmSync(root, rmOpts));
	const dir = path.join(root, "home");
	const custom = path.join(root, "custom");
	fs.mkdirSync(path.join(custom, "agents", "prime", "workspace"), { recursive: true });
	fs.writeFileSync(path.join(custom, "pine.json"), JSON.stringify({ main: "prime", defaults: { model: "x/y" } }));

	const [init] = await Promise.all([run(process.execPath, [CLI, "init", dir]), run(process.execPath, [CLI, "init", custom])]);
	assert.match(init.stdout, /pine\.json/);
	assertPrivate(dir, 0o700);
	for (const f of ["pine.json", "models.json", ".env", "USER.md", "AGENTS.md", "TOOLS.md", "agents/main/workspace/AGENTS.md", "agents/main/workspace/SOUL.md", "agents/main/workspace/TOOLS.md", "agents/main/workspace/MEMORY.md"]) {
		assertPrivate(path.join(dir, f), 0o600, f);
	}
	assert.ok(!fs.existsSync(path.join(dir, "agents", "main", "AGENTS.md")));
	assert.equal(fs.readdirSync(path.join(dir, "agents")).join(), "main");

	// Custom main agent is preserved without creating a second agent.
	assert.equal(fs.readdirSync(path.join(custom, "agents")).join(), "prime");
	assert.ok(fs.existsSync(path.join(custom, "agents", "prime", "workspace", "SOUL.md")));
	assert.equal(JSON.parse(fs.readFileSync(path.join(custom, "pine.json"), "utf8")).main, "prime");

	const [check, again] = await Promise.all([run(process.execPath, [CLI, "check", "--home", dir]), run(process.execPath, [CLI, "init", dir])]);
	for (const part of ["agent main (main)", "web, browser", process.platform === "win32" ? "no sandbox" : "No security notes"]) {
		assert.ok(check.stdout.includes(part), `${part}\n${check.stdout}`);
	}
	assert.match(again.stdout, /nothing changed/i);
});

test("CLI drives daemon lifecycle: start, send, status, emit, agents, storage, and clean stop", async (t) => {
	const port = await freePort();
	const h = await harness({ pine: { http: { port }, logLevel: "warn" }, agents: { main: {} }, start: false });
	t.after(() => h.close());
	const daemon = spawn(process.execPath, [CLI, "start", "--home", h.home], { stdio: ["ignore", "ignore", "pipe"] });
	let stderr = "";
	daemon.stderr.on("data", (d) => (stderr += d));
	t.after(() => daemon.kill("SIGKILL"));
	const pine = async (...args: string[]) => (await run(process.execPath, [CLI, ...args, "--home", h.home])).stdout.trim();
	await until(async () => (await fetch(`http://127.0.0.1:${port}/health`).catch(() => undefined))?.ok, 8000, `daemon to listen (${stderr})`);

	assert.equal(await pine("send", "main", "hello", "from", "the", "shell"), "ECHO[hello from the shell]");

	// Run independent CLI commands concurrently against the live daemon.
	const [agentsOut, statusOut, emitOut, storageOut, resetOut, badAgent] = await Promise.all([
		pine("agents"),
		pine("status"),
		pine("emit", "test/topic", '{"n":1}'),
		pine("storage"),
		pine("reset", "main"),
		pine("send", "nobody", "x").then(() => "ok", (e) => String(e.stderr) + String(e.stdout)),
	]);
	assert.deepEqual(JSON.parse(agentsOut).map((a: any) => a.id), ["main"]);
	assert.equal(JSON.parse(statusOut).limiter.max, 8);
	assert.match(emitOut, /event #\d+/);
	assert.ok(storageOut.includes("main"));
	assert.deepEqual(JSON.parse(resetOut), { reset: true });
	assert.match(badAgent, /unknown agent "nobody"/);

	const stopped = new Promise((r) => daemon.once("exit", r));
	daemon.kill("SIGTERM");
	if (process.platform !== "win32") assert.equal(await stopped, 0, "SIGTERM shuts daemon down cleanly");
	else await stopped;
	await assert.rejects(() => pine("status"), /no daemon/i);
});

test("pine --ssh rejects option injection and invalid flag combinations; folder args keep command precedence", async (t) => {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-ssh-arg-")));
	t.after(() => fs.rmSync(dir, rmOpts));
	fs.mkdirSync(path.join(dir, "status"));
	const noHome = path.join(dir, "no-home");
	const pine = (...args: string[]) =>
		run(process.execPath, [CLI, ...args], { cwd: dir, env: { ...process.env, PINE_HOME: noHome } }).then(
			(r) => r.stdout + r.stderr,
			(e) => String(e.stdout) + String(e.stderr),
		);

	const [missing, inject, withCmd, withHome, withWt, bare, remoteFolder, badFolder, statusCmd] = await Promise.all([
		pine("--ssh"),
		pine("--ssh", "-oProxyCommand=touch pwned"),
		pine("--ssh", "me@far", "status"),
		pine("--ssh", "me@far", "--home", dir),
		pine("--ssh", "me@far", "--worktree"),
		pine("--ssh", "me@far"),
		pine("--ssh", "me@far", "~/projects/not-on-this-computer"),
		pine("./nothing-here"),
		pine("status"),
	]);

	assert.match(missing, /--ssh/);
	assert.match(inject, /not a host/i);
	assert.equal(fs.existsSync(path.join(dir, "pwned")), false, "option injection must not execute");
	assert.match(withCmd, /ssh me@far pine status/);
	assert.match(withHome, /--home/);
	assert.match(withWt, /--worktree/);
	for (const out of [bare, remoteFolder]) {
		assert.match(out, /interactive terminal/i);
		assert.doesNotMatch(out, /No pine home|not a folder/i);
	}
	assert.match(badFolder, /not a folder/i);
	assert.doesNotMatch(statusCmd, /Create one/i, "known CLI command takes precedence over a folder with the same name");
});

test("pine service starts, attaches, rejects mismatched home on same port, and respects stdin EOF vs --keep", async (t) => {
	const port = await freePort();
	const h = await harness({ pine: { http: { port }, logLevel: "warn" }, agents: { main: {} }, start: false });
	const other = await harness({ pine: { http: { port }, logLevel: "warn" }, agents: { main: {} }, start: false });
	t.after(async () => {
		await other.close();
		await h.close();
	});
	const children: Array<ReturnType<typeof spawn>> = [];
	t.after(() => children.forEach((c) => c.kill("SIGKILL")));

	const service = (home: string, ...flags: string[]) => {
		const child = spawn(process.execPath, [CLI, "service", "--home", home, ...flags], { stdio: ["pipe", "pipe", "pipe"] });
		children.push(child);
		let out = "";
		child.stdout!.on("data", (d) => (out += d));
		const exit = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
		const said = until(() => out.includes("\n"), 10_000, "pine service JSON line").then(() => JSON.parse(out.split("\n")[0]));
		return { child, exit, said, all: () => out };
	};
	const up = async () => (await fetch(`http://127.0.0.1:${port}/health`).catch(() => undefined))?.ok === true;

	// Missing home and initial start can run concurrently.
	const none = service(path.join(h.home, "not-there"));
	const first = service(h.home);
	const [noneMsg, noneCode, told] = await Promise.all([none.said, none.exit, first.said]);
	assert.ok(noneMsg.error);
	assert.equal(noneCode, 1);

	assert.deepEqual(
		{ base: told.base, mode: told.mode, started: told.started, home: told.home },
		{ base: `http://127.0.0.1:${port}`, mode: "embedded daemon", started: true, home: h.home },
	);
	assert.match(told.version, /^\d+\.\d+\.\d+/);
	assert.equal(told.token, fs.readFileSync(path.join(h.home, "data", "http-token"), "utf8").trim());
	assert.equal((await fetch(`${told.base}/status`, { headers: { authorization: `Bearer ${told.token}` } })).status, 200);
	assert.ok(fs.existsSync(path.join(h.home, "data", "pine.log")));

	// Attach and mismatched-home rejection run concurrently against the live service.
	const second = service(h.home);
	const wrong = service(other.home);
	const [again, secondCode, wrongMsg, wrongCode] = await Promise.all([second.said, second.exit, wrong.said, wrong.exit]);
	assert.deepEqual({ base: again.base, token: again.token, mode: again.mode, started: again.started }, { base: told.base, token: told.token, mode: "attached", started: false });
	assert.equal(secondCode, 0);
	assert.ok(wrongMsg.error && wrongCode === 1, "refuses another home's daemon on the same port");
	assert.ok(await up());

	// Closing stdin stops an embedded service cleanly.
	first.child.stdin!.end();
	assert.equal(await first.exit, 0);
	assert.ok(!(await up()));
	assert.equal(first.all().trim().split("\n").length, 1, "exactly one JSON line on stdout");

	// --keep outlives stdin EOF until SIGTERM.
	const kept = service(h.home, "--keep");
	assert.equal((await kept.said).started, true);
	kept.child.stdin!.end();
	await new Promise((r) => setTimeout(r, 120));
	assert.ok(await up());
	kept.child.kill("SIGTERM");
	if (process.platform !== "win32") assert.equal(await kept.exit, 0);
	else await kept.exit;
	assert.ok(!(await up()));
});

test("agent create, update, erase, and double-confirm HTTP erase endpoint", async (t) => {
	// Closed before the home goes: after-hooks run in the order they were added, and Windows does not
	// remove a folder with an open file in it (test/cleanup.test.ts `scratchDb`).
	let open: { close(): void } | undefined;
	const h = await harness({
		pine: {
			http: { port: 0 },
			routes: [
				{ name: "wake-old", on: "test/old", agent: "old", prompt: "x" },
				{ name: "keep", on: "test/keep", set: { seen: "yes" } },
			],
		},
		agents: {
			main: {},
			old: { agent: { description: "Kept the old books" }, files: { "ledger/2025.csv": "row" } },
			aide: { agent: { description: "Second pair of hands", delegates: ["old"] } },
		},
	});
	t.after(async () => {
		try {
			open?.close();
		} catch {}
		await h.close();
	});
	const file = (...parts: string[]) => path.join(h.home, ...parts);
	const json = (f: string) => JSON.parse(fs.readFileSync(f, "utf8"));

	// Create and update via config helpers.
	const cfg = loadConfig(h.home);
	createAgent(cfg, { id: "books", instructions: "You are books. Keeps the books.", tools: ["read", "grep"] });
	assert.deepEqual(json(file("agents", "books", "agent.json")), { tools: ["read", "grep"] });
	assert.throws(() => createAgent(cfg, { id: "Bad Id", instructions: "x" }));
	assert.throws(() => createAgent(cfg, { id: "books", instructions: "again" }));

	const reloaded = loadConfig(h.home);
	const ch = checkAgentChange(reloaded, reloaded.agents.books, { tools: ["read", "bash", "grep"], color: "#E0805A" }, []);
	applyAgentChange(reloaded, reloaded.agents.books, ch);
	assert.deepEqual(json(file("agents", "books", "agent.json")), { tools: ["read", "bash", "grep"], color: "#e0805a" });
	assert.throws(() => checkAgentChange(reloaded, reloaded.agents.books, { color: "coral" }, []));

	// Erasing an agent removes its folder, sandbox, source data, routes, delegator references, and KV keys.
	fs.mkdirSync(file("sandbox", "old", "tmp"), { recursive: true });
	fs.mkdirSync(file("data", "sources", "papers@old"), { recursive: true });
	const db = openDb(file("data"));
	open = db;
	const kv = new Kv(db);
	const tasks = new TaskStore(db);
	kv.set("taint:old:main", "outside");
	eraseAgent(loadConfig(h.home), { kv, tasks }, "old", false);
	for (const gone of [file("agents", "old"), file("sandbox", "old"), file("data", "sources", "papers@old")]) {
		assert.ok(!fs.existsSync(gone), gone);
	}
	assert.deepEqual(json(file("pine.json")).routes, [{ name: "keep", on: "test/keep", set: { seen: "yes" } }]);
	assert.deepEqual(json(file("agents", "aide", "agent.json")).delegates, []);
	assert.equal(kv.get("taint:old:main"), undefined);

	// Erasing via HTTP requires double-confirmation of the agent id; /remove only removes a session.
	const base = `http://127.0.0.1:${h.pine.http!.port}`;
	const post = (url: string, body: unknown) =>
		fetch(base + url, { method: "POST", headers: { authorization: `Bearer ${h.pine.token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
	assert.equal((await post("/agents/aide/erase", {})).status, 400);
	assert.equal((await post("/agents/aide/erase", { agent: "main" })).status, 400);
	assert.equal((await post("/agents/aide/remove", { session: "side" })).status, 200);
	assert.ok(fs.existsSync(file("agents", "aide")));

	// keepFiles moves the agent folder into removed/ while cleaning up its live paths.
	const res = eraseAgent(loadConfig(h.home), { kv, tasks }, "books", true);
	assert.ok(res.kept && fs.existsSync(res.kept));
	assert.ok(!fs.existsSync(file("agents", "books")));
});

test("pine login stores provider key privately without echoing it; readSecret masks input and handles Ctrl+C", async (t) => {
	const h = await harness({ agents: { main: {} }, start: false });
	t.after(() => h.close());
	const said: string[] = [];
	const models = await login(loadConfig(h.home), "opencode-go", "api_key", {
		text: async () => "",
		secret: async () => "sk-test-not-a-real-key-123456",
		say: (l) => void said.push(l),
		open: () => {},
	});
	const file = path.join(h.home, "auth.json");
	assertPrivate(file, 0o600);
	assert.ok(JSON.stringify(JSON.parse(fs.readFileSync(file, "utf8"))["opencode-go"]).includes("sk-test-not-a-real-key-123456"));
	assert.ok(models.length > 0);
	assert.ok(!said.join("\n").includes("sk-test"), "secret is never echoed");
	await assert.rejects(() => login(loadConfig(h.home), "no-such-provider"), /unknown provider/i);

	const input = new PassThrough();
	const output = new PassThrough();
	let shown = "";
	output.on("data", (d) => (shown += d));
	const pending = readSecret("Enter API key", input, output);
	input.write("sk-abX\x7fc-123\r");
	assert.equal(await pending, "sk-abc-123");
	assert.ok(!shown.includes("sk-"), "typed key is hidden");
	const cancelled = readSecret("Key", input, output);
	input.write("abc\x03");
	await assert.rejects(cancelled, /cancelled/i);
});

test("pine update: installKind, version/channel comparison, changelog sanitization, and rollback/injection safety", async (t) => {
	const root = path.resolve(import.meta.dirname, "..");
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-update-unit-")));
	t.after(() => fs.rmSync(dir, rmOpts));

	assert.equal(installKind(root, "/usr/local/lib/node_modules"), "checkout");
	const pkg = path.join(dir, "@pmndre", "pine");
	fs.mkdirSync(path.join(pkg, "src"), { recursive: true });
	fs.writeFileSync(path.join(pkg, "src", "cli.js"), "");
	assert.equal(installKind(pkg, dir), "global");
	assert.equal(installKind(pkg, path.join(dir, "elsewhere")), "local");
	assert.equal(installKind(pkg, undefined), "local");
	const carried = path.join(dir, "Pine.app", "Contents", "Resources", "pine");
	fs.mkdirSync(carried, { recursive: true });
	assert.equal(installKind(carried), "app");
	const resources = path.join(dir, "Pine", "resources");
	fs.mkdirSync(path.join(resources, "pine"), { recursive: true });
	assert.equal(installKind(path.join(resources, "pine")), "local");
	fs.writeFileSync(path.join(resources, "app.asar"), "");
	assert.equal(installKind(path.join(resources, "pine"), dir), "app");
	assert.match(appNews("0.14.0", "0.13.0"), /0\.14\.0[\s\S]*github\.com\/pmndre\/pine\/releases\/latest/);

	assert.deepEqual(
		[newer("0.1.1", "0.1.0"), newer("0.10.0", "0.9.9"), newer("0.2.0", "0.2.0-next.3"), newer("0.2.0-next.10", "0.2.0-next.9"), newer("0.1.0", "0.2.0")],
		[true, true, true, true, false],
	);
	assert.equal(newestOf("release", "0.2.0", "0.3.0-next.2"), "0.2.0");
	assert.equal(newestOf("next", "0.2.0", "0.3.0-next.2"), "0.3.0-next.2");
	assert.equal(newestOf("next", "0.3.0", "0.3.0-next.2"), "0.3.0");
	assert.ok(upToDate("@pmndre/pine", "0.3.0-next.2", "release", "0.2.0").includes("@pmndre/pine@0.2.0"));

	const channelHome = path.join(dir, "ch");
	fs.mkdirSync(channelHome, { recursive: true });
	assert.equal(noteChannel(channelHome, "next"), false);
	fs.writeFileSync(path.join(channelHome, "pine.json"), "{}");
	assert.equal(noteChannel(channelHome, "next"), true);
	assert.equal(channelOf("0.2.0", notedChannel(channelHome)), "next");
	assert.equal(noteChannel(channelHome, "release"), true);
	assert.equal(channelOf("0.3.0-next.1", notedChannel(channelHome)), "release");
	fs.writeFileSync(path.join(channelHome, "data", "update-channel"), "invalid\n");
	assert.equal(notedChannel(channelHome), undefined);

	assert.equal(outcome("@pmndre/pine", "0.13.0", "0.13.0").ok, true);
	assert.equal(outcome("@pmndre/pine", "0.13.0", "0.12.1").ok, false);
	const news = whatChanged(
		[
			{ version: "0.14.0", changes: ["feat: not installed yet"] },
			{ version: "0.13.0", changes: ["feat(tui): a conversation list"] },
			{ version: "0.12.2", changes: ["docs: \u001b[31mred\u0007 words"] },
			{ version: "0.12.1", changes: ["fix: old"] },
		],
		"0.12.1",
		"0.13.0",
	);
	assert.ok(news.includes("0.13.0") && news.includes("0.12.2") && !news.includes("not installed yet") && !news.includes("fix: old"));
	assert.ok(!news.includes("\u001b") && !news.includes("\u0007"), "ANSI/control chars stripped from changelog");
	assert.ok(whatCame(["feat: custom sources"]).includes("custom sources"));
});

const posix = { skip: process.platform === "win32" && "npm is faked with a POSIX shell script on PATH" };

function updateSandbox(t: { after(fn: () => void): void }) {
	const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-update-")));
	const path_ = process.env.PATH;
	const env = { GIT_CONFIG_GLOBAL: path.join(dir, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
	fs.writeFileSync(env.GIT_CONFIG_GLOBAL, "");
	const kept = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
	Object.assign(process.env, env);
	const npm = (script: string) => {
		const bin = path.join(dir, "bin");
		fs.mkdirSync(bin, { recursive: true });
		fs.writeFileSync(path.join(bin, "npm"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
		process.env.PATH = [bin, path_].join(path.delimiter);
	};
	t.after(() => {
		process.env.PATH = path_;
		for (const [k, v] of Object.entries(kept)) v === undefined ? delete process.env[k] : (process.env[k] = v);
		fs.rmSync(dir, rmOpts);
	});
	const git = async (...args: string[]) => (await run("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args])).stdout.trim();
	return { dir, npm, git };
}

test("pine version: a checkout says the release tag it stands on, not the version in its package.json", async (t) => {
	const s = updateSandbox(t);
	const root = path.join(s.dir, "pine");
	fs.mkdirSync(path.join(root, "src"), { recursive: true });
	// As on next: package.json keeps the version releases count up from; the tags have the real ones.
	fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "@pmndre/pine", version: "0.22.2" }));
	fs.writeFileSync(path.join(root, "src", "cli.ts"), "export const answer = 1;\n");
	await s.git("init", "-q", "-b", "next", root);
	await s.git("-C", root, "add", ".");
	await s.git("-C", root, "commit", "-q", "-m", "one");
	assert.equal(versionOf(root), "0.22.2", "no release tag: package.json's version");

	await s.git("-C", root, "tag", "other-tag");
	await s.git("-C", root, "tag", "v0.80.1-next.2");
	assert.equal(versionOf(root), "0.80.1-next.2");
	assert.equal(installed(root).version, "0.80.1-next.2", "pine version says the same");

	fs.writeFileSync(path.join(root, "src", "cli.ts"), "export const answer = 2;\n");
	await s.git("-C", root, "commit", "-q", "-am", "two");
	const head = (await s.git("-C", root, "rev-parse", "--short=7", "HEAD")).slice(0, 7);
	assert.equal(versionOf(root), `0.80.1-next.2+1.g${head}`, "commits past the tag are marked as a build of it");
	// What the Pine app 0.78.0 compares: a checkout past 0.80.1-next.2 is newer, never older.
	assert.equal(newer("0.78.0", versionOf(root)), false);
	assert.equal(newer(versionOf(root), "0.78.0"), true);
	assert.equal(newer("0.80.1", versionOf(root)), true, "the release a preview leads up to is still ahead of it");

	assert.equal(versionOf(root, "global"), "0.22.2", "a package built for a release keeps its package.json's version");
	assert.equal(describedVersion("v1.2.3-0-gabcdef0"), "1.2.3");
	assert.equal(describedVersion("v1.2.3-4-gabcdef0"), "1.2.3+4.gabcdef0");
	assert.equal(describedVersion("other-tag-0-gabcdef0"), undefined);
});

test("pine update: failed install after git pull fails with git reset hint; malformed npm version is refused before command execution", posix, async (t) => {
	const s = updateSandbox(t);
	// 1. Checkout pull succeeds, npm install fails -> exit 1 with git reset --keep hint.
	const origin = path.join(s.dir, "origin.git");
	const root = path.join(s.dir, "pine");
	const seed = path.join(s.dir, "seed");
	fs.mkdirSync(path.join(seed, "src"), { recursive: true });
	fs.writeFileSync(path.join(seed, "package.json"), JSON.stringify({ name: "@pmndre/pine", version: "1.0.0" }));
	fs.writeFileSync(path.join(seed, "src", "cli.ts"), "export const answer = 1;\n");
	await s.git("init", "-q", "-b", "main", seed);
	await s.git("-C", seed, "add", ".");
	await s.git("-C", seed, "commit", "-q", "-m", "one");
	await s.git("clone", "-q", "--bare", seed, origin);
	await s.git("clone", "-q", origin, root);
	const was = await s.git("-C", root, "rev-parse", "HEAD");
	const other = path.join(s.dir, "other");
	await s.git("clone", "-q", origin, other);
	fs.writeFileSync(path.join(other, "src", "cli.ts"), "export const answer = 2;\n");
	await s.git("-C", other, "commit", "-qam", "two");
	await s.git("-C", other, "push", "-q", "origin", "main");
	s.npm("exit 1");

	const said1: string[] = [];
	assert.equal(await update({ check: false, out: (l) => void said1.push(l), browser: false, root }), 1);
	assert.ok(said1.join("\n").includes(`git reset --keep ${was}`));

	// 2. Security: hostile npm version string with shell metacharacters is refused before npm install runs.
	const pkg = path.join(s.dir, "node_modules", "@pmndre", "pine");
	fs.mkdirSync(path.join(pkg, "src"), { recursive: true });
	fs.writeFileSync(path.join(pkg, "src", "cli.js"), "");
	fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "@pmndre/pine", version: "1.0.0" }));
	const log = path.join(s.dir, "npm.log");
	const pwned = path.join(s.dir, "pwned");
	s.npm(`echo "$*" >> '${log}'\ncase "$1" in\n  root) echo '${s.dir}' ;;\n  view) echo '1.2.3; touch ${pwned}' ;;\nesac\nexit 0`);

	const said2: string[] = [];
	assert.equal(await update({ check: false, out: (l) => void said2.push(l), browser: false, root: pkg }), 1);
	assert.match(said2.join("\n"), /not a version/i);
	assert.ok(!/install/.test(fs.readFileSync(log, "utf8")));
	assert.equal(fs.existsSync(pwned), false);
});
