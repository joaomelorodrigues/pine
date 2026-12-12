// Helper program "design-export": renders one standalone HTML design artboard offline to PDF or
// PNG using the headless Chromium pine ships (the same Playwright build used by mcp/browser.ts
// and mcp/render.ts). Not an MCP server: no agent ever talks to it. The daemon spawns it per
// export inside a private scratch directory and removes the directory afterwards.
//
//   in   one line of JSON on stdin:   { input, output, format: "pdf"|"png", width, height, scale?, timeout }
//   out  one line of JSON on stdout:  { ok: true, bytes }  or  { ok: false, error }
//
// What keeps the design completely offline:
//   - Every network connection goes through a refuse-all loopback proxy (HTTP + CONNECT return
//     403), loopback included (`bypass: "<-loopback>"`), and Playwright routes abort any request
//     outside `about:blank`, `data:`, and `blob:`.
//   - What could bypass a proxy is disabled: QUIC, WebRTC outside the proxy, browser DNS lookups,
//     and peer-connection APIs (NO_PEERS).
//   - The HTML is loaded via `page.setContent()` on `about:blank` (never `file://`), with a fresh
//     offline browser context, no service workers, no downloads, and no permissions.
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { NO_WAY_AROUND } from "./browser.ts";

interface Job {
	input: string;
	output: string;
	format: "pdf" | "png";
	width: number;
	height: number;
	scale: number;
	timeout: number;
}

type Answer = { ok: true; bytes: number } | { ok: false; error: string };

const NOT_INSTALLED = "pine's browser is not installed on this computer. Run `pine browser-install` in a terminal to enable PDF and PNG export.";
const NO_PEERS = "for (const k of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceTransport', 'WebTransport']) { try { delete window[k]; Object.defineProperty(window, k, { value: undefined, configurable: false, writable: false }); } catch {} }";

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

/** Loopback proxy that refuses every request so Chromium can never reach the network or localhost. */
function startOfflineProxy(): Promise<{ port: number; close: () => void }> {
	return new Promise((resolve, reject) => {
		const server = http.createServer((_req, res) => {
			res.writeHead(403, { "content-type": "text/plain" });
			res.end("offline");
		});
		server.on("connect", (_req, socket) => {
			socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
			socket.destroy();
		});
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const addr = server.address();
			const port = typeof addr === "object" && addr ? addr.port : 0;
			resolve({
				port,
				close: () => {
					try {
						server.close();
					} catch {
						// already closed
					}
				},
			});
		});
	});
}

function readJob(): Promise<Job> {
	return new Promise((resolve, reject) => {
		let text = "";
		let settled = false;
		const done = () => {
			if (settled) return;
			settled = true;
			process.stdin.pause();
			try {
				const j = JSON.parse(text.split("\n")[0]);
				if (j.format !== "pdf" && j.format !== "png") throw new Error("format must be pdf or png");
				if (typeof j.input !== "string" || !path.isAbsolute(j.input)) throw new Error("invalid input path");
				if (typeof j.output !== "string" || !path.isAbsolute(j.output)) throw new Error("invalid output path");
				const width = clamp(Math.round(Number(j.width) || 1280), 64, 10_000);
				const height = clamp(Math.round(Number(j.height) || 900), 64, 10_000);
				const scale = clamp(Number(j.scale) || 2, 1, 4);
				const timeout = clamp(Math.round(Number(j.timeout) || 30_000), 1000, 120_000);
				resolve({ input: j.input, output: j.output, format: j.format, width, height, scale, timeout });
			} catch (e) {
				reject(new Error(`the export job cannot be read (${e instanceof Error ? e.message : e})`));
			}
		};
		process.stdin.setEncoding("utf8");
		process.stdin.on("data", (d: string) => {
			text += d;
			if (text.includes("\n") || text.length > 64 * 1024) done();
		});
		process.stdin.on("end", done);
	});
}

async function renderDesign(job: Job): Promise<Answer> {
	let html: string;
	try {
		html = fs.readFileSync(job.input, "utf8");
	} catch {
		return { ok: false, error: "could not read design HTML" };
	}

	const proxy = await startOfflineProxy();
	let browser: any;
	try {
		const require = createRequire(createRequire(import.meta.url).resolve("@playwright/mcp"));
		const { chromium } = require("playwright-core");
		try {
			browser = await chromium.launch({
				headless: true,
				channel: "chrome-for-testing",
				chromiumSandbox: process.platform !== "linux",
				proxy: { server: `http://127.0.0.1:${proxy.port}`, bypass: "<-loopback>" },
				args: [...NO_WAY_AROUND, "--mute-audio"],
				timeout: Math.min(job.timeout, 30_000),
				handleSIGINT: false,
				handleSIGTERM: false,
				handleSIGHUP: false,
			});
		} catch (e) {
			const text = e instanceof Error ? e.message : String(e);
			if (/Executable doesn't exist|playwright install|is not found at/i.test(text)) return { ok: false, error: NOT_INSTALLED };
			return { ok: false, error: `pine's browser could not be started (${text.split("\n")[0].slice(0, 200)})` };
		}

		const context = await browser.newContext({
			viewport: { width: job.width, height: job.height },
			deviceScaleFactor: job.format === "png" ? job.scale : 1,
			serviceWorkers: "block",
			acceptDownloads: false,
			permissions: [],
			offline: true,
		});
		await context.addInitScript(NO_PEERS);
		await context.route("**/*", (route: any) => {
			const url = String(route.request().url());
			if (url === "about:blank" || url.startsWith("data:") || url.startsWith("blob:")) return route.continue();
			return route.abort("blockedbyclient");
		});

		const page = await context.newPage();
		context.on("page", (other: any) => other !== page && void other.close().catch(() => {}));

		await page.setContent(html, { waitUntil: "load", timeout: job.timeout });
		await page
			.evaluate(async () => {
				if (document.fonts?.ready) await document.fonts.ready.catch(() => {});
				// Offscreen lazy images may never start loading. Wait without replacing the page's own handlers.
				await Promise.all([...document.images].map(async (img) => {
					if (img.complete) return;
					if (img.loading === "lazy") img.loading = "eager";
					await img.decode().catch(() => {});
				}));
				await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
			})
			.catch(() => {});

		if (job.format === "pdf") {
			await page.pdf({
				path: job.output,
				width: `${job.width}px`,
				height: `${job.height}px`,
				printBackground: true,
				margin: { top: "0px", right: "0px", bottom: "0px", left: "0px" },
				preferCSSPageSize: true,
			});
		} else {
			await page.screenshot({
				path: job.output,
				type: "png",
				clip: { x: 0, y: 0, width: job.width, height: job.height },
			});
		}

		const st = fs.statSync(job.output);
		return { ok: true, bytes: st.size };
	} catch (e) {
		const msg = e instanceof Error ? e.message.split("\n")[0].slice(0, 240) : String(e);
		return { ok: false, error: `design export failed (${msg})` };
	} finally {
		await browser?.close?.().catch(() => {});
		proxy.close();
	}
}

if (import.meta.main) {
	let said = false;
	const say = (a: Answer) => {
		if (said) return;
		said = true;
		process.stdout.write(`${JSON.stringify(a)}\n`, () => process.exit(0));
	};
	for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, () => process.exit(1));
	for (const event of ["uncaughtException", "unhandledRejection"] as const) process.on(event, () => say({ ok: false, error: "design export failed" }));
	process.stdout.on("error", () => process.exit(1));
	try {
		const job = await readJob();
		const seconds = Math.round(job.timeout / 100) / 10;
		setTimeout(() => say({ ok: false, error: `design export did not finish within ${seconds} s` }), job.timeout);
		say(await renderDesign(job));
	} catch (e) {
		say({ ok: false, error: e instanceof Error ? e.message.split("\n")[0].slice(0, 300) : "design export failed" });
	}
}
