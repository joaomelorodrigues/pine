// Dev-only MCP server (`pine-driver`) that lets one Pine instance (or any MCP client)
// spawn, drive, and inspect an isolated target Pine instance ("Pine B") over its Control API,
// SSE event stream, and Desktop UI (headless preview or real Electron via CDP), without touching
// ~/.pine or widening the production daemon surface.
import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser, Locator, Page } from "playwright-core";
import { startMock, textOf as rawTextOf } from "../../baseline/tests/mock.mjs";
import { type McpContent, type McpTool, onLines, serve } from "../../mcp/lib.ts";
import { PINE_ROOT } from "../config.ts";
import { sandboxAvailable } from "../security.ts";
import { matchesAny } from "../util.ts";

const NOTE = /<pine-note>[\s\S]*?<\/pine-note>\s*/g;
const MAX_EVENTS = 2_000;
const MAX_STDERR_LINES = 200;
const MAX_UI_ERRORS = 100;
const STARTUP_TIMEOUT_MS = 25_000;
const UI_STARTUP_TIMEOUT_MS = 45_000;
const DEFAULT_WAIT_MS = 0;
const MAX_WAIT_MS = 30_000;
const DEFAULT_ACTION_TIMEOUT_MS = 10_000;
const DEFAULT_VIEWPORT = { width: 1280, height: 800 };

interface BufferedEvent {
	seq: number;
	id: number;
	topic: string;
	ts?: number;
	source?: string;
	trust?: string;
	payload: unknown;
}

interface EventWaiter {
	topic: string;
	after: number;
	resolve: (ev: BufferedEvent | undefined) => void;
	timer: ReturnType<typeof setTimeout>;
}

type UiMode = "preview" | "electron";

interface UiSession {
	mode: UiMode;
	url: string;
	port: number;
	cdpPort?: number;
	headless: boolean;
	children: ChildProcess[];
	stageDir?: string;
	browser: Browser;
	page: Page;
	stderr: string[];
	consoleErrors: string[];
	pageErrors: string[];
}

interface Target {
	base: string;
	token: string;
	home: string;
	mode: string;
	version?: string;
	started: boolean;
	throwaway: boolean;
	cwd: string;
	child?: ChildProcess;
	mock?: Awaited<ReturnType<typeof startMock>>;
	sseReq?: http.ClientRequest;
	sseReconnect?: ReturnType<typeof setTimeout>;
	ui?: UiSession;
	closing: boolean;
	seq: number;
	events: BufferedEvent[];
	waiters: Set<EventWaiter>;
	stderr: string[];
}

interface AgentSeed {
	persona?: string;
	mode?: string;
	approve?: string[];
	model?: string;
	tools?: string[];
	delegates?: string[];
	color?: string;
	files?: Record<string, string>;
}

let active: Target | undefined;
let stopping: Target | undefined;
const pendingCleanupDirs = new Set<string>();
const pendingCleanupChildren = new Set<ChildProcess>();

const writeFile = (file: string, content: string): void => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
};

const jsonText = (v: unknown): string => JSON.stringify(v, null, 2);

const pushCapped = (arr: string[], item: string, max: number): void => {
	arr.push(item);
	if (arr.length > max) arr.splice(0, arr.length - max);
};

function findFreePort(host = "127.0.0.1"): Promise<number> {
	return new Promise((resolve, reject) => {
		const srv = net.createServer();
		srv.unref();
		srv.once("error", reject);
		srv.listen(0, host, () => {
			const addr = srv.address();
			const port = typeof addr === "object" && addr ? addr.port : 0;
			srv.close((err) => (err ? reject(err) : resolve(port)));
		});
	});
}

function requireActive(): Target {
	if (!active) throw new Error("No target Pine instance is running. Call start first.");
	return active;
}

function requireUi(): { target: Target; ui: UiSession } {
	const target = requireActive();
	if (!target.ui) throw new Error('Target UI is not open. Call ui_open first (or pass ui: "preview" or "electron" to start).');
	return { target, ui: target.ui };
}

function allUiPages(ui: UiSession): Page[] {
	const pages: Page[] = [];
	if (!ui.page.isClosed()) pages.push(ui.page);
	for (const ctx of ui.browser.contexts()) {
		for (const p of ctx.pages()) {
			if (!p.isClosed() && p !== ui.page) pages.push(p);
		}
	}
	return pages;
}

function resolveUiPage(ui: UiSession, pageArg: unknown): Page {
	const pages = allUiPages(ui);
	if (pages.length === 0) throw new Error("No open UI pages remain.");
	if (typeof pageArg === "number" && Number.isInteger(pageArg)) {
		if (pageArg < 0 || pageArg >= pages.length) {
			throw new Error(`Invalid page index ${pageArg}. Open pages: ${pages.map((p, i) => `${i}: ${p.url()}`).join(", ")}`);
		}
		return pages[pageArg];
	}
	return pages[0];
}

async function pageViewport(page: Page): Promise<{ width: number; height: number } | null> {
	const vp = page.viewportSize();
	if (vp) return vp;
	return page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight })).catch(() => null);
}

function assertNotProdHome(home: string): string {
	const resolved = path.resolve(home.replace(/^~(?=$|\/|\\)/, os.homedir()));
	const prod = path.resolve(os.homedir(), ".pine");
	if (resolved === prod) {
		throw new Error("Refusing to drive ~/.pine. Omit home for a throwaway instance, or pass a dedicated test home.");
	}
	return resolved;
}

async function createThrowawayHome(mockBaseUrl: string, agentsArg?: Record<string, AgentSeed>, pineOverrides?: Record<string, unknown>): Promise<string> {
	const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-driver-")));
	writeFile(
		path.join(home, "models.json"),
		JSON.stringify({
			providers: {
				mock: {
					name: "Mock",
					baseUrl: mockBaseUrl,
					api: "openai-completions",
					apiKey: "sk-mock",
					models: [
						{
							id: "m",
							name: "Mock",
							contextWindow: 128000,
							maxTokens: 4096,
							input: ["text", "image"],
							cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
						},
					],
				},
			},
		}, null, 2),
	);

	const defaultMode = process.platform === "win32" && !sandboxAvailable() ? "auto" : "safe";
	const defaults = {
		model: "mock/m",
		mode: defaultMode,
		introduce: false,
		thinking: "off",
		...((pineOverrides?.defaults as Record<string, unknown> | undefined) ?? {}),
	};
	const security = {
		askAccess: false,
		...((pineOverrides?.security as Record<string, unknown> | undefined) ?? {}),
	};
	const peers = {
		enabled: false,
		...((pineOverrides?.peers as Record<string, unknown> | undefined) ?? {}),
	};
	const existingHttp = (pineOverrides?.http as Record<string, unknown> | undefined) ?? {};
	// Pick a concrete free port (rather than 0) so preview.ts / Electron can attach to this exact daemon via ensureDaemon().
	const concretePort = typeof existingHttp.port === "number" && existingHttp.port > 0 ? existingHttp.port : await findFreePort();
	const httpCfg = {
		host: "127.0.0.1",
		...existingHttp,
		port: concretePort,
	};

	const pineJson: Record<string, unknown> = {
		main: "main",
		logLevel: "debug",
		...(pineOverrides ?? {}),
		http: httpCfg,
		defaults,
		security,
		peers,
	};
	writeFile(path.join(home, "pine.json"), JSON.stringify(pineJson, null, 2));

	const seeds: Record<string, AgentSeed> = agentsArg && Object.keys(agentsArg).length > 0
		? agentsArg
		: { main: { persona: "You are main, the target Pine test agent.\n" } };

	const ids = Object.keys(seeds);
	for (const [id, seed] of Object.entries(seeds)) {
		const dir = path.join(home, "agents", id);
		const agentCfg: Record<string, unknown> = {};
		if (seed.mode) agentCfg.mode = seed.mode;
		if (seed.approve) agentCfg.approve = seed.approve;
		if (seed.model) agentCfg.model = seed.model;
		if (seed.tools) agentCfg.tools = seed.tools;
		if (seed.color) agentCfg.color = seed.color;
		if (seed.delegates) agentCfg.delegates = seed.delegates;
		else if (id === "main" && ids.length > 1) agentCfg.delegates = ids.filter((other) => other !== "main");
		writeFile(path.join(dir, "agent.json"), JSON.stringify(agentCfg, null, 2));
		writeFile(path.join(dir, "AGENTS.md"), seed.persona ?? `You are ${id}.\n`);
		const ws = path.join(dir, "workspace");
		fs.mkdirSync(ws, { recursive: true });
		for (const [rel, content] of Object.entries(seed.files ?? {})) {
			writeFile(path.join(ws, rel), content);
		}
	}
	return home;
}

interface ServiceReply {
	base?: string;
	token?: string;
	mode?: string;
	started?: boolean;
	home?: string;
	version?: string;
	error?: string;
}

function spawnService(cwd: string, home: string, stderrBuf: string[], envExtra?: Record<string, string>): Promise<{ child: ChildProcess; info: Required<Pick<ServiceReply, "base" | "token" | "mode" | "started" | "home">> & { version?: string } }> {
	const cli = path.join(cwd, "src", "cli.ts");
	if (!fs.existsSync(cli)) throw new Error(`No Pine CLI found at ${cli}`);

	return new Promise((resolve, reject) => {
		const env: NodeJS.ProcessEnv = {
			...process.env,
			PINE_CHROME_ACCOUNT: path.join(os.tmpdir(), "pine-driver-no-browsers"),
			PINE_STANDARD_SKILLS_DIR: path.join(os.tmpdir(), "pine-driver-no-standard-skills"),
			...(envExtra ?? {}),
		};
		delete env.PINE_HOME;

		const child = spawn(process.execPath, [cli, "--home", home, "service"], {
			cwd,
			env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});

		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			try {
				child.kill("SIGKILL");
			} catch {
				// already dead
			}
			reject(new Error(`Timed out waiting for Pine service to start (${STARTUP_TIMEOUT_MS}ms). Stderr:\n${stderrBuf.slice(-20).join("\n")}`));
		}, STARTUP_TIMEOUT_MS);

		const fail = (err: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			reject(err);
		};

		onLines(child.stderr!, (line) => pushCapped(stderrBuf, line, MAX_STDERR_LINES));

		onLines(child.stdout!, (line) => {
			if (settled || !line.trim()) return;
			let parsed: ServiceReply;
			try {
				parsed = JSON.parse(line) as ServiceReply;
			} catch {
				return;
			}
			if (parsed.error) {
				return fail(new Error(`Pine service error: ${parsed.error}`));
			}
			if (typeof parsed.base === "string" && typeof parsed.token === "string") {
				settled = true;
				clearTimeout(timer);
				resolve({
					child,
					info: {
						base: parsed.base,
						token: parsed.token,
						mode: parsed.mode ?? "embedded daemon",
						started: parsed.started === true,
						home: parsed.home ?? home,
						version: parsed.version,
					},
				});
			}
		});

		child.once("error", (err) => fail(new Error(`Failed to spawn Pine service: ${err.message}`)));
		child.once("exit", (code, signal) => {
			if (!settled) {
				fail(new Error(`Pine service exited before ready (code=${code}, signal=${signal}). Stderr:\n${stderrBuf.slice(-20).join("\n")}`));
			}
		});
	});
}

async function killChild(child: ChildProcess, graceMs = 4_000): Promise<void> {
	if (child.exitCode !== null || child.killed) return;
	await new Promise<void>((resolve) => {
		let done = false;
		const finish = () => {
			if (done) return;
			done = true;
			clearTimeout(killTimer);
			resolve();
		};
		const killTimer = setTimeout(() => {
			try {
				child.kill("SIGKILL");
			} catch {
				// already dead
			}
			finish();
		}, graceMs);
		child.once("exit", finish);
		try {
			child.stdin?.end();
			child.kill("SIGTERM");
		} catch {
			finish();
		}
	});
}

function spawnPreviewServer(cwd: string, home: string, port: number, stderrBuf: string[]): Promise<{ child: ChildProcess; url: string }> {
	const desktopDir = path.join(cwd, "desktop");
	const script = path.join(desktopDir, "scripts", "preview.ts");
	if (!fs.existsSync(script)) throw new Error(`No desktop preview script found at ${script}`);
	if (!fs.existsSync(path.join(desktopDir, "node_modules"))) {
		throw new Error(`desktop/node_modules is missing in ${desktopDir}. Run "npm install" in desktop/ first.`);
	}

	return new Promise((resolve, reject) => {
		const env: NodeJS.ProcessEnv = {
			...process.env,
			PORT: String(port),
		};
		delete env.PINE_HOME;

		const child = spawn(process.execPath, [script, "--home", home], {
			cwd: desktopDir,
			env,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});

		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			try {
				child.kill("SIGKILL");
			} catch {
				// already dead
			}
			reject(new Error(`Timed out waiting for desktop preview server (${UI_STARTUP_TIMEOUT_MS}ms). Stderr:\n${stderrBuf.slice(-20).join("\n")}`));
		}, UI_STARTUP_TIMEOUT_MS);

		const fail = (err: Error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			reject(err);
		};

		onLines(child.stderr!, (line) => pushCapped(stderrBuf, line, MAX_STDERR_LINES));
		onLines(child.stdout!, (line) => {
			if (settled) return;
			const m = /^preview\s+(https?:\/\/\S+)/.exec(line.trim());
			if (m) {
				settled = true;
				clearTimeout(timer);
				resolve({ child, url: m[1] });
			}
		});

		child.once("error", (err) => fail(new Error(`Failed to spawn desktop preview: ${err.message}`)));
		child.once("exit", (code, signal) => {
			if (!settled) {
				fail(new Error(`Desktop preview exited before ready (code=${code}, signal=${signal}). Stderr:\n${stderrBuf.slice(-20).join("\n")}`));
			}
		});
	});
}

async function waitForHttp(url: string, timeoutMs: number, isDead: () => string | undefined): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const dead = isDead();
		if (dead) throw new Error(dead);
		try {
			const res = await fetch(url, { signal: AbortSignal.timeout(1_500) });
			await res.body?.cancel();
			if (res.ok) return;
		} catch {
			// not ready yet
		}
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error(`Timed out waiting for ${url} (${timeoutMs}ms)`);
}

function buildElectronMain(desktopDir: string, appDir: string, stderrBuf: string[]): Promise<void> {
	const buildScript = path.join(desktopDir, "scripts", "build.mjs");
	if (!fs.existsSync(buildScript)) throw new Error(`No desktop build script found at ${buildScript}`);
	const buildUrl = pathToFileURL(buildScript).href;
	// Run in a child process with piped stdio so esbuild warnings never touch MCP stdout.
	const code = `import { buildMain } from ${JSON.stringify(buildUrl)}; await buildMain(process.argv[1]);`;
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, ["--input-type=module", "-e", code, appDir], {
			cwd: desktopDir,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		});
		const out: string[] = [];
		onLines(child.stdout!, (line) => pushCapped(stderrBuf, `[build] ${line}`, MAX_STDERR_LINES));
		onLines(child.stderr!, (line) => {
			pushCapped(stderrBuf, `[build] ${line}`, MAX_STDERR_LINES);
			out.push(line);
		});
		child.once("error", (err) => reject(new Error(`Failed to build Electron main: ${err.message}`)));
		child.once("exit", (code, signal) => {
			if (code === 0) resolve();
			else reject(new Error(`Electron main build failed (code=${code}, signal=${signal}): ${out.slice(-15).join("\n")}`));
		});
	});
}

async function spawnViteServer(desktopDir: string, port: number, stderrBuf: string[]): Promise<{ child: ChildProcess; url: string }> {
	const viteBin = path.join(desktopDir, "node_modules", "vite", "bin", "vite.js");
	if (!fs.existsSync(viteBin)) throw new Error(`Vite binary not found at ${viteBin}. Run "npm install" in desktop/ first.`);
	const url = `http://127.0.0.1:${port}/`;
	const child = spawn(
		process.execPath,
		[viteBin, "--host", "127.0.0.1", "--port", String(port), "--strictPort", "--clearScreen", "false"],
		{
			cwd: desktopDir,
			stdio: ["ignore", "pipe", "pipe"],
			windowsHide: true,
		},
	);
	let exitInfo: string | undefined;
	onLines(child.stdout!, (line) => pushCapped(stderrBuf, `[vite] ${line}`, MAX_STDERR_LINES));
	onLines(child.stderr!, (line) => pushCapped(stderrBuf, `[vite] ${line}`, MAX_STDERR_LINES));
	child.once("error", (err) => {
		exitInfo = `Vite failed to spawn: ${err.message}`;
	});
	child.once("exit", (code, signal) => {
		exitInfo = `Vite exited before ready (code=${code}, signal=${signal}). Logs:\n${stderrBuf.slice(-15).join("\n")}`;
	});
	try {
		await waitForHttp(url, 25_000, () => exitInfo);
		return { child, url };
	} catch (e) {
		await killChild(child).catch(() => {});
		throw e;
	}
}

async function openPreviewUi(t: Target, opts: { width: number; height: number; scale: number }): Promise<UiSession> {
	const port = await findFreePort("localhost");
	const stderr: string[] = [];
	const { child, url } = await spawnPreviewServer(t.cwd, t.home, port, stderr);

	let browser: Browser | undefined;
	try {
		const { chromium } = await import("playwright-core");
		// Headless Chrome for Testing with mock keychain so macOS never prompts or steals window focus.
		browser = await chromium.launch({
			channel: "chromium",
			headless: true,
			args: [
				"--use-mock-keychain",
				"--password-store=basic",
				"--no-first-run",
				"--no-default-browser-check",
			],
		});

		const context = await browser.newContext({
			viewport: { width: opts.width, height: opts.height },
			deviceScaleFactor: opts.scale,
		});
		const page = await context.newPage();
		const consoleErrors: string[] = [];
		const pageErrors: string[] = [];
		page.on("console", (msg) => {
			if (msg.type() === "error") pushCapped(consoleErrors, msg.text(), MAX_UI_ERRORS);
		});
		page.on("pageerror", (err) => pushCapped(pageErrors, err.message, MAX_UI_ERRORS));

		await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
		// Wait for the React app to mount its root content and connect to the preview bridge.
		await page.waitForFunction(() => (document.getElementById("root")?.childElementCount ?? 0) > 0, { timeout: 20_000 });
		// Give the initial /__pine/state + /agents fetch a brief settle window so the shell is interactive.
		await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});

		const ui: UiSession = {
			mode: "preview",
			url,
			port,
			headless: true,
			children: [child],
			browser,
			page,
			stderr,
			consoleErrors,
			pageErrors,
		};
		t.ui = ui;
		return ui;
	} catch (e) {
		await browser?.close().catch(() => {});
		await killChild(child).catch(() => {});
		throw e;
	}
}

async function openElectronUi(t: Target, opts: { width: number; height: number; scale: number; headless: boolean }): Promise<UiSession> {
	const desktopDir = path.join(t.cwd, "desktop");
	const desktopPkg = path.join(desktopDir, "package.json");
	if (!fs.existsSync(desktopPkg) || !fs.existsSync(path.join(desktopDir, "node_modules"))) {
		throw new Error(`desktop/node_modules is missing in ${desktopDir}. Run "npm install" in desktop/ first.`);
	}
	const desktopRequire = createRequire(desktopPkg);
	const electronBin = desktopRequire("electron") as string;
	if (!electronBin || !fs.existsSync(electronBin)) {
		throw new Error(`Electron binary not found (${electronBin}). Run "npm install" in desktop/ first.`);
	}

	const stderr: string[] = [];
	const stageDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-driver-electron-")));
	const appDir = path.join(stageDir, "desktop");
	const userDataDir = path.join(stageDir, "user-data");

	let viteChild: ChildProcess | undefined;
	let electronChild: ChildProcess | undefined;
	let browser: Browser | undefined;

	try {
		fs.mkdirSync(appDir, { recursive: true });
		await buildElectronMain(desktopDir, appDir, stderr);
		fs.copyFileSync(desktopPkg, path.join(appDir, "package.json"));
		for (const name of ["node_modules", "assets"]) {
			const src = path.join(desktopDir, name);
			if (fs.existsSync(src)) fs.symlinkSync(src, path.join(appDir, name));
		}
		for (const name of ["bin", "src"]) {
			const src = path.join(t.cwd, name);
			if (fs.existsSync(src)) fs.symlinkSync(src, path.join(stageDir, name));
		}
		writeFile(
			path.join(userDataDir, "prefs.json"),
			JSON.stringify({
				notify: false,
				updates: false,
				autoUpdate: false,
				bounds: { width: opts.width, height: opts.height },
			}, null, 2),
		);

		const vitePort = await findFreePort("127.0.0.1");
		const cdpPort = await findFreePort("127.0.0.1");
		const vite = await spawnViteServer(desktopDir, vitePort, stderr);
		viteChild = vite.child;

		const env: NodeJS.ProcessEnv = {
			...process.env,
			PINE_HOME: t.home,
			PINE_CLI: path.join(t.cwd, "src", "cli.ts"),
			PINE_NODE: process.execPath,
			PINE_DESKTOP_DATA: userDataDir,
			PINE_DESKTOP_DEV_URL: vite.url,
			PINE_DESKTOP_RELEASES: "",
			...(opts.headless ? { PINE_DESKTOP_HEADLESS: "1" } : {}),
		};
		delete env.ELECTRON_RUN_AS_NODE;

		electronChild = spawn(
			electronBin,
			[
				appDir,
				`--remote-debugging-port=${cdpPort}`,
				"--use-mock-keychain",
				"--password-store=basic",
				"--no-first-run",
			],
			{
				cwd: desktopDir,
				env,
				stdio: ["ignore", "pipe", "pipe"],
				windowsHide: true,
			},
		);
		let electronExit: string | undefined;
		onLines(electronChild.stdout!, (line) => pushCapped(stderr, `[electron] ${line}`, MAX_STDERR_LINES));
		onLines(electronChild.stderr!, (line) => pushCapped(stderr, `[electron] ${line}`, MAX_STDERR_LINES));
		electronChild.once("error", (err) => {
			electronExit = `Electron failed to spawn: ${err.message}`;
		});
		electronChild.once("exit", (code, signal) => {
			electronExit = `Electron exited before ready (code=${code}, signal=${signal}). Logs:\n${stderr.slice(-20).join("\n")}`;
		});

		const cdpBase = `http://127.0.0.1:${cdpPort}`;
		await waitForHttp(`${cdpBase}/json/version`, UI_STARTUP_TIMEOUT_MS, () => electronExit);

		const { chromium } = await import("playwright-core");
		browser = await chromium.connectOverCDP(cdpBase);

		const expectedOrigin = new URL(vite.url).origin;
		let page: Page | undefined;
		const pageDeadline = Date.now() + 20_000;
		while (Date.now() < pageDeadline) {
			if (electronExit) throw new Error(electronExit);
			const candidates = browser.contexts().flatMap((c) => c.pages()).filter((p) => !p.isClosed());
			page = candidates.find((p) => p.url().startsWith(expectedOrigin)) ?? candidates.find((p) => p.url().startsWith("app://pine"));
			if (page) break;
			await new Promise((r) => setTimeout(r, 100));
		}
		if (!page) {
			throw new Error(`Timed out waiting for Electron Pine window at ${expectedOrigin}. Logs:\n${stderr.slice(-20).join("\n")}`);
		}

		const consoleErrors: string[] = [];
		const pageErrors: string[] = [];
		const watchPage = (p: Page) => {
			p.on("console", (msg) => {
				if (msg.type() === "error") pushCapped(consoleErrors, msg.text(), MAX_UI_ERRORS);
			});
			p.on("pageerror", (err) => pushCapped(pageErrors, err.message, MAX_UI_ERRORS));
		};
		watchPage(page);
		for (const ctx of browser.contexts()) {
			ctx.on("page", watchPage);
		}

		if (opts.scale !== 1) {
			const cdp = await page.context().newCDPSession(page);
			await cdp.send("Emulation.setDeviceMetricsOverride", {
				width: opts.width,
				height: opts.height,
				deviceScaleFactor: opts.scale,
				mobile: false,
			});
		}

		await page.waitForFunction(() => (document.getElementById("root")?.childElementCount ?? 0) > 0, { timeout: 25_000 });
		// Wait briefly for Electron main process to finish attaching to the target daemon via IPC.
		await page.waitForFunction(() => {
			const text = document.body?.innerText ?? "";
			return text.length > 0 && !text.includes("Starting pine") && !text.includes("Looking for a running pine");
		}, { timeout: 15_000 }).catch(() => {});

		const ui: UiSession = {
			mode: "electron",
			url: vite.url,
			port: vitePort,
			cdpPort,
			headless: opts.headless,
			children: [electronChild, viteChild],
			stageDir,
			browser,
			page,
			stderr,
			consoleErrors,
			pageErrors,
		};
		t.ui = ui;
		return ui;
	} catch (e) {
		await browser?.close().catch(() => {});
		if (electronChild) await killChild(electronChild).catch(() => {});
		if (viteChild) await killChild(viteChild).catch(() => {});
		try {
			fs.rmSync(stageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
		} catch {
			// best effort
		}
		throw e;
	}
}

async function openUi(t: Target, opts: { mode?: UiMode; width?: number; height?: number; scale?: number; headless?: boolean } = {}): Promise<UiSession> {
	const mode: UiMode = opts.mode === "electron" ? "electron" : "preview";
	if (t.ui) {
		if (t.ui.mode !== mode) {
			throw new Error(`Target UI is already open in "${t.ui.mode}" mode. Call ui_close first before opening "${mode}".`);
		}
		return t.ui;
	}
	const width = typeof opts.width === "number" && opts.width >= 320 ? Math.floor(opts.width) : DEFAULT_VIEWPORT.width;
	const height = typeof opts.height === "number" && opts.height >= 320 ? Math.floor(opts.height) : DEFAULT_VIEWPORT.height;
	const scale = typeof opts.scale === "number" && opts.scale >= 1 && opts.scale <= 3 ? opts.scale : 1;
	const headless = opts.headless !== false;
	return mode === "electron"
		? openElectronUi(t, { width, height, scale, headless })
		: openPreviewUi(t, { width, height, scale });
}

async function closeUi(t: Target): Promise<boolean> {
	const ui = t.ui;
	if (!ui) return false;
	t.ui = undefined;
	for (const child of ui.children) pendingCleanupChildren.add(child);
	if (ui.stageDir) pendingCleanupDirs.add(ui.stageDir);
	await ui.browser.close().catch(() => {});
	for (const child of ui.children) {
		await killChild(child).catch(() => {});
		pendingCleanupChildren.delete(child);
	}
	if (ui.stageDir) {
		try {
			fs.rmSync(ui.stageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
			pendingCleanupDirs.delete(ui.stageDir);
		} catch {
			// best effort
		}
	}
	return true;
}

function resolveLocator(page: Page, args: Record<string, any>): Locator | undefined {
	let loc: Locator | undefined;
	if (typeof args.selector === "string" && args.selector.trim()) {
		loc = page.locator(args.selector.trim());
	} else if (typeof args.role === "string" && args.role.trim()) {
		const roleOpts: Record<string, unknown> = {};
		if (typeof args.name === "string" && args.name.length > 0) roleOpts.name = args.name;
		if (args.exact === true) roleOpts.exact = true;
		loc = page.getByRole(args.role.trim() as Parameters<Page["getByRole"]>[0], roleOpts);
	} else if (typeof args.text === "string" && args.text.length > 0) {
		loc = page.getByText(args.text, { exact: args.exact === true });
	}
	if (loc && typeof args.nth === "number" && Number.isInteger(args.nth)) {
		loc = loc.nth(args.nth);
	}
	return loc;
}

function recordEvent(t: Target, raw: Record<string, unknown>): void {
	const ev: BufferedEvent = {
		seq: ++t.seq,
		id: typeof raw.id === "number" ? raw.id : 0,
		topic: typeof raw.topic === "string" ? raw.topic : "",
		ts: typeof raw.ts === "number" ? raw.ts : undefined,
		source: typeof raw.source === "string" ? raw.source : undefined,
		trust: typeof raw.trust === "string" ? raw.trust : undefined,
		payload: raw.payload,
	};
	t.events.push(ev);
	if (t.events.length > MAX_EVENTS) t.events.splice(0, t.events.length - MAX_EVENTS);
	for (const w of [...t.waiters]) {
		if (ev.seq > w.after && matchesAny([w.topic], ev.topic)) {
			clearTimeout(w.timer);
			t.waiters.delete(w);
			w.resolve(ev);
		}
	}
}

function connectSse(t: Target): void {
	if (t.closing) return;
	const url = new URL("/events/stream?ids=1", t.base);
	const req = http.request(
		{
			hostname: url.hostname,
			port: url.port,
			path: `${url.pathname}${url.search}`,
			method: "GET",
			headers: {
				authorization: `Bearer ${t.token}`,
				accept: "text/event-stream",
			},
		},
		(res) => {
			if (res.statusCode !== 200) {
				res.resume();
				scheduleSseReconnect(t);
				return;
			}
			let dataLines: string[] = [];
			onLines(
				res,
				(line) => {
					if (line === "") {
						if (dataLines.length > 0) {
							const raw = dataLines.join("\n");
							dataLines = [];
							try {
								const parsed = JSON.parse(raw);
								if (parsed && typeof parsed === "object") recordEvent(t, parsed as Record<string, unknown>);
							} catch {
								// ignore non-JSON frame
							}
						}
						return;
					}
					if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
				},
				() => scheduleSseReconnect(t),
			);
		},
	);
	req.on("error", () => scheduleSseReconnect(t));
	req.end();
	t.sseReq = req;
}

function scheduleSseReconnect(t: Target): void {
	if (t.closing || t.sseReconnect) return;
	t.sseReconnect = setTimeout(() => {
		t.sseReconnect = undefined;
		connectSse(t);
	}, 250);
	t.sseReconnect.unref();
}

async function apiCall(t: Target, method: "GET" | "POST", apiPath: string, body?: unknown): Promise<{ status: number; ok: boolean; body: unknown }> {
	if (!apiPath.startsWith("/")) throw new Error(`path must start with "/", got ${JSON.stringify(apiPath)}`);
	const headers: Record<string, string> = { authorization: `Bearer ${t.token}` };
	let serialized: string | undefined;
	if (method === "POST") {
		headers["content-type"] = "application/json";
		serialized = JSON.stringify(body ?? {});
	}
	const res = await fetch(`${t.base}${apiPath}`, { method, headers, body: serialized });
	const ct = res.headers.get("content-type") ?? "";
	const parsed = ct.includes("application/json") ? await res.json().catch(() => null) : await res.text();
	return { status: res.status, ok: res.ok, body: parsed };
}

async function stopActive(): Promise<{ stopped: boolean; home?: string; removedTempHome?: boolean; closedUi?: boolean }> {
	const t = active;
	if (!t) return { stopped: false };
	active = undefined;
	stopping = t;
	t.closing = true;
	if (t.throwaway) pendingCleanupDirs.add(t.home);
	if (t.child && t.started) pendingCleanupChildren.add(t.child);

	try {
		const closedUi = await closeUi(t);

		if (t.sseReconnect) clearTimeout(t.sseReconnect);
		try {
			t.sseReq?.destroy();
		} catch {
			// ignore
		}
		for (const w of t.waiters) {
			clearTimeout(w.timer);
			w.resolve(undefined);
		}
		t.waiters.clear();

		if (t.child && t.started) {
			await killChild(t.child);
			pendingCleanupChildren.delete(t.child);
		}

		if (t.mock) {
			await t.mock.close().catch(() => {});
		}

		let removedTempHome = false;
		if (t.throwaway) {
			try {
				fs.rmSync(t.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
				removedTempHome = true;
				pendingCleanupDirs.delete(t.home);
			} catch {
				// best effort
			}
		}
		return { stopped: true, home: t.home, removedTempHome, closedUi };
	} finally {
		if (stopping === t) stopping = undefined;
	}
}

// Synchronous best-effort cleanup if stdin closes and mcp/lib calls process.exit(0).
process.on("exit", () => {
	const t = active ?? stopping;
	if (t) {
		t.closing = true;
		try {
			t.sseReq?.destroy();
		} catch {
			// ignore
		}
		if (t.ui) {
			for (const child of t.ui.children) pendingCleanupChildren.add(child);
			if (t.ui.stageDir) pendingCleanupDirs.add(t.ui.stageDir);
		}
		if (t.child && t.started) pendingCleanupChildren.add(t.child);
		if (t.throwaway) pendingCleanupDirs.add(t.home);
	}
	for (const child of pendingCleanupChildren) {
		if (child.exitCode === null) {
			try {
				child.kill("SIGKILL");
			} catch {
				// ignore
			}
		}
	}
	for (const dir of pendingCleanupDirs) {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			// ignore
		}
	}
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
	process.on(sig, () => {
		void stopActive().finally(() => process.exit(0));
	});
}

function readLogTail(t: Target, lines: number): { logFile: string[]; stderr: string[]; uiStderr?: string[] } {
	const logPath = path.join(t.home, "data", "pine.log");
	let logFile: string[] = [];
	try {
		const raw = fs.readFileSync(logPath, "utf8");
		logFile = raw.split(/\r?\n/).filter(Boolean).slice(-lines);
	} catch {
		// log file may not exist yet
	}
	return {
		logFile,
		stderr: t.stderr.slice(-lines),
		...(t.ui ? { uiStderr: t.ui.stderr.slice(-lines) } : {}),
	};
}

function summarizeMockRequest(req: any): Record<string, unknown> {
	const messages = Array.isArray(req?.body?.messages) ? req.body.messages : [];
	const toolNames = Array.isArray(req?.body?.tools)
		? req.body.tools.map((x: any) => x?.function?.name ?? x?.name).filter(Boolean)
		: [];
	return {
		model: req?.body?.model,
		toolCount: toolNames.length,
		tools: toolNames,
		messages: messages.map((m: any) => ({
			role: m.role,
			text: rawTextOf(m.content).replace(NOTE, "").slice(0, 600),
			...(m.tool_calls ? { tool_calls: m.tool_calls.map((c: any) => ({ name: c?.function?.name, arguments: c?.function?.arguments })) } : {}),
		})),
	};
}

const tools: McpTool[] = [
	{
		name: "start",
		description: "Start an isolated target Pine instance (throwaway temp home with scripted mock model by default, or an explicit non-~/.pine home), attach to its Control API + SSE stream, and optionally open its Desktop UI (headless preview or real Electron via CDP).",
		inputSchema: {
			type: "object",
			properties: {
				home: { type: "string", description: "Existing dedicated test Pine home directory to start/attach to (refuses ~/.pine). Omit to create a fresh throwaway home." },
				cwd: { type: "string", description: "Pine checkout directory whose src/cli.ts (and desktop/) to run (default: this checkout)." },
				agents: {
					type: "object",
					description: "For throwaway homes: map of agent id -> { persona?, mode?, approve?, model?, tools?, delegates?, color?, files? }. Default: { main }.",
				},
				pine: {
					type: "object",
					description: "For throwaway homes: extra pine.json overrides (defaults, security, routes, peers, etc.).",
				},
				ui: { type: "string", enum: ["none", "preview", "electron"], description: 'Optionally open the UI right away ("preview" = Vite preview + headless Chrome for Testing; "electron" = real Electron app attached over CDP; default: "none").' },
				headless: { type: "boolean", description: 'When ui is "electron", keep Electron hidden with PINE_DESKTOP_HEADLESS=1 (default: true). Set false only to show a real window.' },
				viewport: {
					type: "object",
					description: "Initial UI viewport/window size when ui is enabled: { width?, height?, scale? } (default 1280x800).",
					properties: {
						width: { type: "number" },
						height: { type: "number" },
						scale: { type: "number" },
					},
				},
				restart: { type: "boolean", description: "If true and a target is already running, stop it first and start a fresh one." },
			},
		},
		handler: async (args) => {
			if (active) {
				if (args.restart === true) await stopActive();
				else throw new Error(`A target Pine is already running at ${active.base} (${active.home}). Call stop first or pass restart: true.`);
			}

			const cwd = typeof args.cwd === "string" && args.cwd.trim() ? path.resolve(args.cwd) : PINE_ROOT;
			const throwaway = !(typeof args.home === "string" && args.home.trim());
			let home: string;
			let mock: Awaited<ReturnType<typeof startMock>> | undefined;

			if (throwaway) {
				mock = await startMock({ strip: NOTE });
				try {
					home = await createThrowawayHome(mock.baseUrl, args.agents as Record<string, AgentSeed> | undefined, args.pine as Record<string, unknown> | undefined);
				} catch (e) {
					await mock.close().catch(() => {});
					throw e;
				}
			} else {
				home = assertNotProdHome(args.home);
			}

			const stderr: string[] = [];
			try {
				const { child, info } = await spawnService(cwd, home, stderr);
				const target: Target = {
					base: info.base,
					token: info.token,
					home: info.home,
					mode: info.mode,
					version: info.version,
					started: info.started,
					throwaway,
					cwd,
					child: info.started ? child : undefined,
					mock,
					closing: false,
					seq: 0,
					events: [],
					waiters: new Set(),
					stderr,
				};
				active = target;
				connectSse(target);
				const st = await apiCall(target, "GET", "/status");

				let uiInfo: Record<string, unknown> | undefined;
				if (args.ui === "preview" || args.ui === "electron") {
					const vp = (args.viewport && typeof args.viewport === "object" ? args.viewport : {}) as { width?: number; height?: number; scale?: number };
					const ui = await openUi(target, {
						mode: args.ui,
						width: vp.width,
						height: vp.height,
						scale: vp.scale,
						headless: args.headless !== false,
					});
					uiInfo = {
						mode: ui.mode,
						url: ui.url,
						headless: ui.headless,
						...(ui.cdpPort ? { cdpPort: ui.cdpPort } : {}),
						viewport: await pageViewport(ui.page),
						pages: allUiPages(ui).map((p, i) => ({ index: i, url: p.url() })),
					};
				}

				return jsonText({
					base: target.base,
					home: target.home,
					mode: target.mode,
					version: target.version,
					started: target.started,
					throwaway: target.throwaway,
					...(mock ? { mockBaseUrl: mock.baseUrl } : {}),
					...(uiInfo ? { ui: uiInfo } : {}),
					status: st.body,
				});
			} catch (e) {
				if (active?.home === home) await stopActive().catch(() => {});
				else {
					if (mock) await mock.close().catch(() => {});
					if (throwaway) fs.rmSync(home, { recursive: true, force: true });
				}
				throw e;
			}
		},
	},
	{
		name: "stop",
		description: "Stop the target Pine instance, close its UI browser/preview server, SSE stream, and mock model server, and delete its throwaway temp home.",
		inputSchema: { type: "object", properties: {} },
		handler: async () => jsonText(await stopActive()),
	},
	{
		name: "status",
		description: "Inspect the target Pine instance: connection info, UI status, daemon /status, pending approvals, open questions, and event buffer cursor.",
		annotations: { readOnlyHint: true },
		inputSchema: { type: "object", properties: {} },
		handler: async () => {
			if (!active) return jsonText({ running: false });
			const t = active;
			const [st, approvals, questions] = await Promise.all([
				apiCall(t, "GET", "/status"),
				apiCall(t, "GET", "/approvals"),
				apiCall(t, "GET", "/questions"),
			]);
			return jsonText({
				running: true,
				base: t.base,
				home: t.home,
				mode: t.mode,
				version: t.version,
				started: t.started,
				throwaway: t.throwaway,
				ui: t.ui
					? {
						open: true,
						mode: t.ui.mode,
						url: t.ui.url,
						headless: t.ui.headless,
						...(t.ui.cdpPort ? { cdpPort: t.ui.cdpPort } : {}),
						viewport: await pageViewport(t.ui.page),
						pages: allUiPages(t.ui).map((p, i) => ({ index: i, url: p.url() })),
						consoleErrors: t.ui.consoleErrors.length,
						pageErrors: t.ui.pageErrors.length,
					}
					: { open: false },
				eventCursor: t.seq,
				bufferedEvents: t.events.length,
				daemon: st.body,
				pendingApprovals: approvals.body,
				openQuestions: questions.body,
			});
		},
	},
	{
		name: "send",
		description: "Send a prompt to an agent on the target Pine (POST /agents/<agent>/prompt). Use wait: false when expecting an approval or question mid-turn.",
		inputSchema: {
			type: "object",
			required: ["prompt"],
			properties: {
				prompt: { type: "string", description: "Message text (may include <<MOCK {\"steps\":[...]}>> when using the mock model)." },
				agent: { type: "string", description: "Agent id (default: \"main\")." },
				session: { type: "string", description: "Conversation name (default: \"main\")." },
				wait: { type: "boolean", description: "Wait for the turn to complete (default: true). Set false to return immediately with the task id." },
				whenBusy: { type: "string", enum: ["steer"], description: "Pass \"steer\" to inject into an active turn." },
				via: { type: "string", enum: ["app"], description: "Optional client origin tag." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			const agent = typeof args.agent === "string" && args.agent.trim() ? args.agent.trim() : "main";
			const body: Record<string, unknown> = {
				prompt: String(args.prompt ?? ""),
				session: typeof args.session === "string" && args.session.trim() ? args.session.trim() : "main",
				wait: args.wait !== false,
			};
			if (args.whenBusy === "steer") body.whenBusy = "steer";
			if (args.via === "app") body.via = "app";
			const res = await apiCall(t, "POST", `/agents/${encodeURIComponent(agent)}/prompt`, body);
			return jsonText(res);
		},
	},
	{
		name: "events",
		description: "Read or wait for SSE events emitted by the target Pine (/events/stream). Supports MQTT topic wildcards (+ and #), monotonic seq cursor, and waitMs timeout.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				topic: { type: "string", description: "Topic filter pattern, e.g. \"#\", \"agent/+/done\", \"agent/+/tool\", \"approval/#\", \"question/#\", \"peers/#\" (default: \"#\")." },
				after: { type: "number", description: "Only return events with seq > after (default: 0)." },
				waitMs: { type: "number", description: "If no matching event exists after cursor yet, wait up to waitMs ms (0–30000, default: 0)." },
				limit: { type: "number", description: "Max events to return (default: 50, max: 200)." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			const topic = typeof args.topic === "string" && args.topic.trim() ? args.topic.trim() : "#";
			const after = typeof args.after === "number" && Number.isFinite(args.after) ? args.after : 0;
			const waitMs = Math.max(0, Math.min(MAX_WAIT_MS, typeof args.waitMs === "number" && Number.isFinite(args.waitMs) ? args.waitMs : DEFAULT_WAIT_MS));
			const limit = Math.max(1, Math.min(200, typeof args.limit === "number" && Number.isFinite(args.limit) ? Math.floor(args.limit) : 50));

			let matching = t.events.filter((e) => e.seq > after && matchesAny([topic], e.topic));
			if (matching.length === 0 && waitMs > 0) {
				const arrived = await new Promise<BufferedEvent | undefined>((resolve) => {
					const timer = setTimeout(() => {
						t.waiters.delete(waiter);
						resolve(undefined);
					}, waitMs);
					const waiter: EventWaiter = { topic, after, resolve, timer };
					t.waiters.add(waiter);
				});
				if (arrived) matching = t.events.filter((e) => e.seq > after && matchesAny([topic], e.topic));
			}

			return jsonText({
				cursor: t.seq,
				count: matching.length,
				events: matching.slice(-limit),
			});
		},
	},
	{
		name: "approve",
		description: "List pending approvals on the target Pine (when id is omitted) or decide one (POST /approvals/<id>).",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "string", description: "Approval id to decide. Omit to list pending approvals." },
				allow: { type: "boolean", description: "Allow (true, default) or deny (false)." },
				always: { type: "boolean", description: "Remember for the rest of the conversation." },
				persist: { type: "boolean", description: "Save as a persistent permission rule." },
				values: { type: "object", description: "Secret/input values required by the approval prompt." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			if (typeof args.id !== "string" || !args.id.trim()) {
				return jsonText(await apiCall(t, "GET", "/approvals"));
			}
			const body: Record<string, unknown> = {
				allow: args.allow !== false,
				always: args.always === true,
				persist: args.persist === true,
			};
			if (args.values && typeof args.values === "object" && !Array.isArray(args.values)) body.values = args.values;
			return jsonText(await apiCall(t, "POST", `/approvals/${encodeURIComponent(args.id.trim())}`, body));
		},
	},
	{
		name: "answer",
		description: "List open questions on the target Pine (when id is omitted), or answer/cancel one.",
		inputSchema: {
			type: "object",
			properties: {
				id: { type: "number", description: "Question id to settle. Omit to list open questions." },
				answer: { type: "string", description: "Answer text (or option number)." },
				cancel: { type: "boolean", description: "Cancel the question instead of answering." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			if (typeof args.id !== "number" || !Number.isInteger(args.id)) {
				return jsonText(await apiCall(t, "GET", "/questions"));
			}
			if (args.cancel === true) {
				return jsonText(await apiCall(t, "POST", `/questions/${args.id}/cancel`, {}));
			}
			if (typeof args.answer !== "string" || !args.answer.trim()) {
				throw new Error("answer text is required unless cancel: true");
			}
			return jsonText(await apiCall(t, "POST", `/questions/${args.id}/answer`, { answer: args.answer }));
		},
	},
	{
		name: "call",
		description: "Make an authenticated GET or POST request to any Control API endpoint on the target Pine (e.g. /agents, /tasks, /worktrees, /state, /peers, /peers/nearby, /peers/chat).",
		inputSchema: {
			type: "object",
			required: ["path"],
			properties: {
				method: { type: "string", enum: ["GET", "POST"], description: "HTTP method (default: GET)." },
				path: { type: "string", description: "Endpoint path starting with / (may include query string)." },
				body: { type: "object", description: "JSON object body for POST requests." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			const method = args.method === "POST" ? "POST" : "GET";
			return jsonText(await apiCall(t, method, String(args.path ?? ""), args.body));
		},
	},
	{
		name: "mock_requests",
		description: "Inspect requests sent by the target Pine to the scripted mock model server (only available for throwaway mock instances).",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				last: { type: "number", description: "Number of most recent requests to return (default: 5)." },
				reset: { type: "boolean", description: "Clear recorded mock requests after reading." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			if (!t.mock) throw new Error("Target Pine is not using the driver's mock model server.");
			const last = Math.max(1, Math.min(50, typeof args.last === "number" && Number.isFinite(args.last) ? Math.floor(args.last) : 5));
			const all = t.mock.state.requests as any[];
			const out = {
				total: all.length,
				requests: all.slice(-last).map(summarizeMockRequest),
			};
			if (args.reset === true) all.length = 0;
			return jsonText(out);
		},
	},
	{
		name: "logs",
		description: "Read recent lines from the target Pine's data/pine.log, daemon stderr, and (if open) UI/Electron stderr.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				lines: { type: "number", description: "Number of trailing lines to return (default: 60)." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			const lines = Math.max(1, Math.min(500, typeof args.lines === "number" && Number.isFinite(args.lines) ? Math.floor(args.lines) : 60));
			return jsonText(readLogTail(t, lines));
		},
	},
	// ---- UI tools (V2: preview / V3: real Electron over CDP) ----------------------------------
	{
		name: "ui_open",
		description: 'Open the target Pine desktop UI attached to the running target daemon. Use mode: "preview" (headless Chrome for Testing via desktop/scripts/preview.ts, fast) or mode: "electron" (real Electron app with PTY, WebContentsView, and native IPC connected over CDP).',
		inputSchema: {
			type: "object",
			properties: {
				mode: { type: "string", enum: ["preview", "electron"], description: 'UI host mode (default: "preview").' },
				headless: { type: "boolean", description: 'When mode is "electron", run with PINE_DESKTOP_HEADLESS=1 so no window steals focus (default: true).' },
				width: { type: "number", description: "Viewport/window width in CSS px (default: 1280)." },
				height: { type: "number", description: "Viewport/window height in CSS px (default: 800)." },
				scale: { type: "number", description: "Device scale factor 1–3 (default: 1)." },
			},
		},
		handler: async (args) => {
			const t = requireActive();
			const ui = await openUi(t, {
				mode: args.mode === "electron" ? "electron" : "preview",
				headless: args.headless !== false,
				width: typeof args.width === "number" ? args.width : undefined,
				height: typeof args.height === "number" ? args.height : undefined,
				scale: typeof args.scale === "number" ? args.scale : undefined,
			});
			return jsonText({
				mode: ui.mode,
				url: ui.url,
				headless: ui.headless,
				...(ui.cdpPort ? { cdpPort: ui.cdpPort } : {}),
				title: await ui.page.title(),
				viewport: await pageViewport(ui.page),
				pages: allUiPages(ui).map((p, i) => ({ index: i, url: p.url() })),
				consoleErrors: ui.consoleErrors.slice(-10),
				pageErrors: ui.pageErrors.slice(-10),
			});
		},
	},
	{
		name: "ui_close",
		description: "Close the target Pine's UI (browser/preview server or Electron app + Vite server) while leaving the target daemon running.",
		inputSchema: { type: "object", properties: {} },
		handler: async () => {
			const t = requireActive();
			return jsonText({ closed: await closeUi(t) });
		},
	},
	{
		name: "ui_snapshot",
		description: "Inspect the target Pine UI: returns the Playwright ARIA accessibility snapshot (compact YAML tree of roles, names, states), URL, viewport, open pages (useful in Electron with WebContentsView or multiple windows), and recent console/page errors.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				selector: { type: "string", description: 'Optional CSS/Playwright selector to scope the snapshot (default: "body").' },
				page: { type: "number", description: "Optional 0-based page index from status.ui.pages (default: 0, main Pine window)." },
				maxChars: { type: "number", description: "Maximum characters of ARIA YAML to return (default: 24000)." },
			},
		},
		handler: async (args) => {
			const { ui } = requireUi();
			const page = resolveUiPage(ui, args.page);
			const selector = typeof args.selector === "string" && args.selector.trim() ? args.selector.trim() : "body";
			const maxChars = Math.max(1_000, Math.min(100_000, typeof args.maxChars === "number" && Number.isFinite(args.maxChars) ? Math.floor(args.maxChars) : 24_000));
			const aria = await page.locator(selector).first().ariaSnapshot({ timeout: DEFAULT_ACTION_TIMEOUT_MS });
			const truncated = aria.length > maxChars;
			return jsonText({
				mode: ui.mode,
				url: page.url(),
				title: await page.title(),
				viewport: await pageViewport(page),
				pages: allUiPages(ui).map((p, i) => ({ index: i, url: p.url() })),
				consoleErrors: ui.consoleErrors.slice(-20),
				pageErrors: ui.pageErrors.slice(-20),
				truncated,
				aria: truncated ? `${aria.slice(0, maxChars)}\n... (truncated)` : aria,
			});
		},
	},
	{
		name: "ui_act",
		description: "Perform an interaction in the target Pine UI (click, dblclick, hover, focus, fill, type, press, select, drag, upload, wait_for, scroll, reload, resize). Target elements by selector, role (+ name), or text.",
		inputSchema: {
			type: "object",
			required: ["action"],
			properties: {
				action: {
					type: "string",
					enum: ["click", "dblclick", "hover", "focus", "fill", "type", "press", "select", "drag", "upload", "wait_for", "scroll", "reload", "resize"],
				},
				page: { type: "number", description: "Optional 0-based page index from status.ui.pages (default: 0, main Pine window)." },
				selector: { type: "string", description: "CSS or Playwright selector." },
				role: { type: "string", description: "ARIA role (e.g. \"button\", \"textbox\", \"link\", \"tab\", \"menuitem\")." },
				name: { type: "string", description: "Accessible name to pair with role." },
				text: { type: "string", description: "Visible text to match via getByText." },
				exact: { type: "boolean", description: "Require exact match for name/text." },
				nth: { type: "number", description: "0-based index when multiple elements match." },
				button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button for click/dblclick (default: \"left\"). Use \"right\" for context menus." },
				modifiers: {
					type: "array",
					items: { type: "string", enum: ["Alt", "Control", "Meta", "Shift"] },
					description: "Optional modifier keys held during click/dblclick (e.g. [\"Meta\"] or [\"Shift\"] for multi-select).",
				},
				targetSelector: { type: "string", description: "Destination CSS/Playwright selector for drag." },
				targetRole: { type: "string", description: "Destination ARIA role for drag." },
				targetName: { type: "string", description: "Destination accessible name for drag." },
				targetText: { type: "string", description: "Destination visible text for drag." },
				targetExact: { type: "boolean", description: "Require exact match for destination targetName/targetText." },
				targetNth: { type: "number", description: "0-based index when multiple destination elements match." },
				toX: { type: "number", description: "Destination viewport X for coordinate drag." },
				toY: { type: "number", description: "Destination viewport Y for coordinate drag." },
				steps: { type: "number", description: "Intermediate pointer move steps during drag (default: 10)." },
				html5: { type: "boolean", description: "Use HTML5 dragTo() instead of pointer mouse move steps for drag (default: false)." },
				files: {
					type: "array",
					items: { type: "string" },
					description: "Local file paths to attach via setInputFiles() for action \"upload\" (empty array clears the file input).",
				},
				value: { type: "string", description: "Text for fill/type, or option value for select." },
				key: { type: "string", description: "Key or shortcut for press (e.g. \"Enter\", \"Escape\", \"Meta+k\")." },
				x: { type: "number", description: "Optional viewport X for coordinate click/hover/drag start." },
				y: { type: "number", description: "Optional viewport Y for coordinate click/hover/drag start." },
				deltaY: { type: "number", description: "Vertical wheel delta for scroll when no element is given." },
				state: { type: "string", enum: ["visible", "hidden", "attached", "detached"], description: "Target state for wait_for (default: \"visible\")." },
				width: { type: "number", description: "New viewport width for resize." },
				height: { type: "number", description: "New viewport height for resize." },
				timeoutMs: { type: "number", description: "Action timeout in ms (default: 10000)." },
				waitMs: { type: "number", description: "Optional pause after action (or bare wait for wait_for), max 15000ms." },
			},
		},
		handler: async (args) => {
			const { ui } = requireUi();
			const page = resolveUiPage(ui, args.page);
			const action = String(args.action ?? "");
			const timeout = Math.max(500, Math.min(30_000, typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs) ? args.timeoutMs : DEFAULT_ACTION_TIMEOUT_MS));
			const loc = resolveLocator(page, args);
			const requireLoc = () => {
				if (!loc) throw new Error(`action "${action}" requires selector, role, or text`);
				return loc;
			};
			const mouseButton = args.button === "right" || args.button === "middle" ? args.button : "left";
			const validMods = new Set(["Alt", "Control", "Meta", "Shift"]);
			const modifiers = Array.isArray(args.modifiers)
				? (args.modifiers.filter((m): m is "Alt" | "Control" | "Meta" | "Shift" => typeof m === "string" && validMods.has(m)))
				: undefined;

			switch (action) {
				case "click":
					if (loc) await loc.click({ timeout, button: mouseButton, ...(modifiers?.length ? { modifiers } : {}) });
					else if (typeof args.x === "number" && typeof args.y === "number") {
						if (modifiers?.length) for (const mod of modifiers) await page.keyboard.down(mod);
						try {
							await page.mouse.click(args.x, args.y, { button: mouseButton });
						} finally {
							if (modifiers?.length) for (const mod of [...modifiers].reverse()) await page.keyboard.up(mod);
						}
					} else throw new Error("click requires selector, role, text, or x/y coordinates");
					break;
				case "dblclick":
					await requireLoc().dblclick({ timeout, button: mouseButton, ...(modifiers?.length ? { modifiers } : {}) });
					break;
				case "hover":
					if (loc) await loc.hover({ timeout });
					else if (typeof args.x === "number" && typeof args.y === "number") await page.mouse.move(args.x, args.y);
					else throw new Error("hover requires selector, role, text, or x/y coordinates");
					break;
				case "focus":
					await requireLoc().focus({ timeout });
					break;
				case "fill":
					await requireLoc().fill(String(args.value ?? ""), { timeout });
					break;
				case "type": {
					const text = String(args.value ?? "");
					if (loc) {
						await loc.click({ timeout });
						await loc.pressSequentially(text, { delay: 10 });
					} else {
						await page.keyboard.type(text, { delay: 10 });
					}
					break;
				}
				case "press": {
					const key = String(args.key ?? "");
					if (!key) throw new Error('press requires "key" (e.g. "Enter", "Meta+k")');
					if (loc) await loc.press(key, { timeout });
					else await page.keyboard.press(key);
					break;
				}
				case "select":
					await requireLoc().selectOption(String(args.value ?? ""), { timeout });
					break;
				case "drag": {
					const targetLoc = resolveLocator(page, {
						selector: args.targetSelector,
						role: args.targetRole,
						name: args.targetName,
						text: args.targetText,
						exact: args.targetExact,
						nth: args.targetNth,
					});
					if (args.html5 === true && loc && targetLoc) {
						await loc.dragTo(targetLoc, { timeout });
						break;
					}
					let sx: number;
					let sy: number;
					if (loc) {
						await loc.scrollIntoViewIfNeeded({ timeout });
						const box = await loc.boundingBox({ timeout });
						if (!box) throw new Error("drag source element has no bounding box");
						sx = box.x + box.width / 2;
						sy = box.y + box.height / 2;
					} else if (typeof args.x === "number" && typeof args.y === "number") {
						sx = args.x;
						sy = args.y;
					} else {
						throw new Error("drag requires source selector/role/text or x/y coordinates");
					}
					let tx: number;
					let ty: number;
					if (targetLoc) {
						await targetLoc.scrollIntoViewIfNeeded({ timeout });
						const box = await targetLoc.boundingBox({ timeout });
						if (!box) throw new Error("drag destination element has no bounding box");
						tx = box.x + box.width / 2;
						ty = box.y + box.height / 2;
					} else if (typeof args.toX === "number" && typeof args.toY === "number") {
						tx = args.toX;
						ty = args.toY;
					} else {
						throw new Error("drag requires targetSelector/targetRole/targetText or toX/toY coordinates");
					}
					const steps = typeof args.steps === "number" && Number.isFinite(args.steps) ? Math.max(1, Math.min(60, Math.floor(args.steps))) : 10;
					await page.mouse.move(sx, sy);
					await page.mouse.down();
					await page.mouse.move(tx, ty, { steps });
					await page.mouse.up();
					break;
				}
				case "upload": {
					if (!Array.isArray(args.files)) throw new Error('upload requires "files" (array of local file paths)');
					const paths = args.files.map((f) => path.resolve(String(f)));
					await requireLoc().setInputFiles(paths, { timeout });
					break;
				}
				case "wait_for":
					if (loc) {
						const state = (args.state === "hidden" || args.state === "attached" || args.state === "detached") ? args.state : "visible";
						await loc.waitFor({ state, timeout });
					} else if (typeof args.waitMs === "number" && args.waitMs > 0) {
						await page.waitForTimeout(Math.min(15_000, args.waitMs));
					} else {
						throw new Error("wait_for requires selector/role/text or waitMs");
					}
					break;
				case "scroll":
					if (loc) await loc.scrollIntoViewIfNeeded({ timeout });
					else await page.mouse.wheel(0, typeof args.deltaY === "number" ? args.deltaY : 400);
					break;
				case "reload":
					await page.reload({ waitUntil: "domcontentloaded", timeout });
					break;
				case "resize": {
					const cur = (await pageViewport(page)) ?? DEFAULT_VIEWPORT;
					const width = typeof args.width === "number" && args.width >= 320 ? Math.floor(args.width) : cur.width;
					const height = typeof args.height === "number" && args.height >= 320 ? Math.floor(args.height) : cur.height;
					await page.setViewportSize({ width, height });
					break;
				}
				default:
					throw new Error(`Unsupported ui_act action: ${action}`);
			}

			if (action !== "wait_for" && typeof args.waitMs === "number" && args.waitMs > 0) {
				await page.waitForTimeout(Math.min(15_000, args.waitMs));
			}

			return jsonText({
				ok: true,
				action,
				url: page.url(),
				viewport: await pageViewport(page),
				consoleErrors: ui.consoleErrors.slice(-5),
				pageErrors: ui.pageErrors.slice(-5),
			});
		},
	},
	{
		name: "ui_eval",
		description: "Evaluate a JavaScript expression or arrow function inside the target Pine UI page (useful for measuring DOM geometry, styles, or reading state).",
		inputSchema: {
			type: "object",
			required: ["expression"],
			properties: {
				expression: { type: "string", description: "JS expression (e.g. \"document.querySelectorAll('button').length\") or function body returning JSON-serializable data." },
				page: { type: "number", description: "Optional 0-based page index from status.ui.pages (default: 0, main Pine window)." },
			},
		},
		handler: async (args) => {
			const { ui } = requireUi();
			const page = resolveUiPage(ui, args.page);
			const expr = String(args.expression ?? "");
			const result = await page.evaluate((code) => {
				// Evaluate expression directly; if caller passed an arrow/function, invoke it.
				const val = (0, eval)(`(${code})`);
				return typeof val === "function" ? val() : val;
			}, expr);
			return jsonText({ result });
		},
	},
	{
		name: "ui_screenshot",
		description: "Capture a PNG screenshot of the target Pine UI (whole viewport, fullPage, or a specific selector). Returns the image inline and optionally saves to path.",
		annotations: { readOnlyHint: true },
		inputSchema: {
			type: "object",
			properties: {
				path: { type: "string", description: "Optional file path to save the PNG." },
				selector: { type: "string", description: "Optional CSS/Playwright selector to capture only that element." },
				fullPage: { type: "boolean", description: "Capture the full scrollable page (ignored when selector is set)." },
				page: { type: "number", description: "Optional 0-based page index from status.ui.pages (default: 0, main Pine window)." },
			},
		},
		handler: async (args): Promise<McpContent[]> => {
			const { ui } = requireUi();
			const page = resolveUiPage(ui, args.page);
			const buf = typeof args.selector === "string" && args.selector.trim()
				? await page.locator(args.selector.trim()).first().screenshot({ type: "png", timeout: DEFAULT_ACTION_TIMEOUT_MS })
				: await page.screenshot({ type: "png", fullPage: args.fullPage === true, timeout: DEFAULT_ACTION_TIMEOUT_MS });
			let savedTo: string | undefined;
			if (typeof args.path === "string" && args.path.trim()) {
				savedTo = path.resolve(args.path.trim());
				fs.mkdirSync(path.dirname(savedTo), { recursive: true });
				fs.writeFileSync(savedTo, buf);
			}
			return [
				{
					type: "text",
					text: jsonText({
						bytes: buf.length,
						viewport: await pageViewport(page),
						...(savedTo ? { savedTo } : {}),
					}),
				},
				{ type: "image", data: buf.toString("base64"), mimeType: "image/png" },
			];
		},
	},
];

serve(
	{
		name: "pine-driver",
		version: "0.3.0",
		instructions: 'Drives an isolated target Pine instance (Pine B) over its Control API, SSE stream, and Desktop UI (headless "preview" or real "electron" over CDP). Call start (optionally with ui: "preview" or "electron") or ui_open, drive daemon & UI, and call stop when done.',
	},
	tools,
);
