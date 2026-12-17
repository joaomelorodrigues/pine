// Template capture harness for Pine PR demo reels, driven by `src/dev/driver.ts` (`pine-driver`).
//
// Copy into `<repo>/reel/<slug>/capture.ts`, customize the seeded threads and `recordShot` beats
// for your feature, then run from the repo root:
//   node reel/<slug>/capture.ts --film-dir reel/<slug> --theme tokyo-night
//   node reel/<slug>/capture.ts --film-dir reel/<slug> --ui electron   # for node-pty / WebContentsView / multi-window
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const REPO = path.resolve(flag("repo", process.cwd()));
const FILM_DIR = path.resolve(flag("film-dir", path.join(REPO, "reel", "demo")));
const THEME = flag("theme", "tokyo-night");
const UI_MODE = flag("ui", "preview") === "electron" ? "electron" : "preview";
const WIDTH = Number(flag("width", "1280"));
const HEIGHT = Number(flag("height", "820"));
const SCALE = Number(flag("scale", "2"));
const FPS = Number(flag("fps", "60"));
const HEADED = args.includes("--headed") || process.env.PINE_REEL_HEADED === "1";

const { onLines } = await import(pathToFileURL(path.join(REPO, "mcp", "lib.ts")).href);

const write = (file: string, content: string) => {
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content);
};

interface DriverClient {
	call<T = any>(name: string, params?: Record<string, unknown>): Promise<T>;
	close(): Promise<void>;
}

/** Spawns `src/dev/driver.ts` over stdio JSON-RPC so capture scripts share the exact `pine-driver` MCP runtime. */
async function connectDriver(repo: string): Promise<DriverClient> {
	const child = spawn(process.execPath, [path.join(repo, "src", "dev", "driver.ts")], {
		cwd: repo,
		stdio: ["pipe", "pipe", "inherit"],
		windowsHide: true,
	});
	let seq = 0;
	const pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();

	onLines(
		child.stdout!,
		(line) => {
			if (!line.trim()) return;
			let msg: any;
			try {
				msg = JSON.parse(line);
			} catch {
				return;
			}
			const p = pending.get(msg.id);
			if (!p) return;
			pending.delete(msg.id);
			if (msg.error) p.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
			else p.resolve(msg.result);
		},
		() => {
			for (const p of pending.values()) p.reject(new Error("pine-driver exited unexpectedly"));
			pending.clear();
		},
	);

	const rpc = (method: string, params: Record<string, unknown> = {}) =>
		new Promise<any>((resolve, reject) => {
			const id = ++seq;
			pending.set(id, { resolve, reject });
			child.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
		});

	await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "pr-reel", version: "1.0.0" } });

	return {
		async call<T = any>(name: string, params: Record<string, unknown> = {}): Promise<T> {
			const res = await rpc("tools/call", { name, arguments: params });
			const text = Array.isArray(res?.content) ? res.content.find((c: any) => c.type === "text")?.text ?? "" : "";
			if (res?.isError) throw new Error(`${name}: ${text || "tool call failed"}`);
			try {
				return JSON.parse(text) as T;
			} catch {
				return text as T;
			}
		},
		async close() {
			try {
				child.stdin?.end();
			} catch {}
			await new Promise<void>((resolve) => {
				if (child.exitCode !== null) return resolve();
				const t = setTimeout(() => {
					try {
						child.kill("SIGKILL");
					} catch {}
					resolve();
				}, 4_000);
				child.once("exit", () => {
					clearTimeout(t);
					resolve();
				});
			});
		},
	};
}

const projectsDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pine-reel-projects-")));

const makeRepo = (name: string) => {
	const dir = path.join(projectsDir, name);
	write(path.join(dir, "README.md"), `# ${name}\n`);
	write(path.join(dir, "src", "index.ts"), `export const app = "${name}";\n`);
	const git = (...gitArgs: string[]) =>
		execFileSync("git", ["-c", "user.name=Dev", "-c", "user.email=dev@example.com", "-c", "commit.gpgsign=false", ...gitArgs], {
			cwd: dir,
			stdio: "ignore",
		});
	git("init", "-b", "main");
	git("add", ".");
	git("commit", "-m", `Initial commit for ${name}`);
	return dir;
};

const apiRepo = makeRepo("acme-api");
const pineRepo = makeRepo("pine");

const driver = await connectDriver(REPO);

try {
	await driver.call("start", {
		cwd: REPO,
		agents: {
			main: { color: "#7aa2f7", persona: "Coordinates coding, reviews, and releases.\n" },
			dev: { color: "#9ece6a", persona: "Implements features, writes tests, and opens PRs.\n" },
			ops: { color: "#e0af68", persona: "Manages deployments, certificates, and observability.\n" },
		},
		pine: {
			defaults: { mode: "auto", introduce: false },
			ui: { theme: THEME },
		},
		mock: {
			model: {
				provider: "anthropic",
				providerName: "Anthropic",
				id: "claude-sonnet-4-6",
				name: "Claude Sonnet 4.6",
			},
			replies: [
				{
					match: "staging TLS certs",
					text: "All 4 staging certificates on `eu-west-edge` are valid through July; ACME renewal cron is healthy.",
				},
				{
					match: "full test suite",
					text: "All unit and desktop tests pass — stabilized the reconnect timer flake in `test/sse.test.ts`.",
				},
				{
					match: "SSE reconnect",
					text: "Added jittered exponential backoff (`250ms` -> `8s`) on EventSource reconnect.",
				},
			],
			defaultReply: "Done — workspace checks are green.",
			titles: [
				{ match: "TLS", text: "Release checklist" },
				{ match: "SSE", text: "SSE reconnect backoff" },
			],
			defaultTitle: "Release checklist",
		},
	});

	const post = async (apiPath: string, body: Record<string, unknown>) => {
		const res = await driver.call("call", { method: "POST", path: apiPath, body });
		if (!res?.ok) throw new Error(`${apiPath}: ${JSON.stringify(res)}`);
		return res.body;
	};

	const convs = [
		{ session: "sse-reconnect", zone: "Pine", folder: pineRepo, prompts: ["Fix SSE reconnect backoff after sleep"] },
		{
			session: "release-check",
			zone: "Acme API",
			folder: apiRepo,
			pinned: true,
			prompts: ["Check staging TLS certs before Friday", "Run the full test suite and fix any flaky specs"],
		},
	];

	for (const c of convs) {
		await post("/agents/main/folder", { session: c.session, folder: c.folder });
		for (const prompt of c.prompts) {
			await driver.call("send", { agent: "main", session: c.session, prompt, wait: true });
		}
		if (c.pinned) await post("/agents/main/pin", { session: c.session, pinned: true });
	}

	for (const zoneName of ["Acme API", "Pine"]) {
		const items = convs.filter((c) => c.zone === zoneName).map((c) => ({ agent: "main", session: c.session }));
		await post("/zones", { action: "add", name: zoneName, items });
	}

	await driver.call("ui_open", {
		mode: UI_MODE,
		width: WIDTH,
		height: HEIGHT,
		scale: SCALE,
		headless: !HEADED,
	});

	// Wait for the composer and seeded thread to mount, and dismiss any startup notice banner ("Not now").
	await driver.call("ui_script", {
		steps: [
			{
				label: "wait-ready",
				action: "wait_fn",
				expression: `Boolean(document.querySelector('[data-slot="composer"] textarea')) && document.body.innerText.includes('release-check')`,
				timeoutMs: 15_000,
			},
			{ label: "settle", action: "hold", ms: 400 },
			{
				label: "dismiss-notice",
				action: "eval",
				expression: `(() => { for (const b of document.querySelectorAll('button')) { if (/^not now$/i.test(b.textContent?.trim() || '')) b.click(); } })()`,
			},
			{ label: "post-dismiss", action: "hold", ms: 200 },
		],
	});

	const recordShot = async (name: string, steps: Array<Record<string, unknown>>) => {
		const shotDir = path.join(FILM_DIR, "shots", name);
		const outMp4 = path.join(shotDir, `${name}.mp4`);
		const framesDir = path.join(shotDir, "edit");
		const res = await driver.call("ui_script", {
			steps,
			record: { path: outMp4, framesDir, fps: FPS },
		});
		const rec = res.recording ?? {};
		console.log(`shot ${name} (${UI_MODE}): ${rec.outputFrames ?? 0} frames @ ${rec.fps ?? FPS}fps (${rec.durationMs ?? res.totalMs}ms) -> ${outMp4}`);
		return res;
	};

	// --- Replace with the shots from your brief ---
	await recordShot("demo", [
		{ label: "opening-hold", action: "hold", ms: 350 },
		{ label: "type-prompt", action: "type", selector: '[data-slot="composer"] textarea', value: "run the full test suite", delayMs: 55 },
		{ label: "closing-hold", action: "hold", ms: 1000 },
	]);
} finally {
	await driver.call("stop", {}).catch(() => {});
	await driver.close().catch(() => {});
	fs.rmSync(projectsDir, { recursive: true, force: true });
}
