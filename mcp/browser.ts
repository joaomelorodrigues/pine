// Bundled MCP server "browser": a real browser (Playwright) for pages that need JavaScript,
// clicks, forms or a login.
//
// This file is a guard around Microsoft's Playwright MCP server, which it starts as a child:
//
//   - Every request the browser makes goes through a small proxy in this process. The proxy
//     refuses private, loopback and link-local addresses (checked on the address it actually
//     connects to), so a page cannot reach your router, your NAS or pine's control port.
//     The one exception is an address the owner allowed for the conversation: the daemon asks
//     them when the agent opens a local address, and writes the yes into `localFile`.
//   - Tools that would run code on this machine or read local files are removed from the tool
//     list and refused if called anyway.
//   - The browser's file access is confined to a scratch folder.
//
//   - The browser has no window unless `headed` is set. In the owner's own conversations the agent
//     can put it on the owner's screen and take it off again (browser_show, browser_hide): the
//     browser is started anew, on the same page, with the same logins.
//
//   - A window of the owner's own that shows the browser itself (the Pine app, beside a
//     conversation) gets it as pictures and hands back what the owner does in them: clicks, keys,
//     an address. That goes through a door for the daemon alone (startViewDoor), and only in the
//     owner's own conversations. The browser stays the same one, behind the same guard, without
//     a window; browser_show then opens none.
//
//   - The owner's own browser (Chrome, Brave, Edge) with pine's extension in it: in the owner's own
//     conversations the agent can move there (browser_to_chrome) and back (browser_to_pine). There the
//     browser is a tab group of the owner's browser (mcp/chrome.ts), with the owner's logins and
//     without this guard's proxy: it is the owner's browser, and they said so.
//
// Everything a browser returns is outside content; pine marks sessions that use it as tainted.
//
// options: {
//   headed?, profile?, tools?: "core" | "all" | string[], block?: string[], images?,
//   allowHosts?, denyHosts?, allowPrivate?, browser?, executablePath?, caps?, viewport?, extraArgs?
// }
import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { onLines, options } from "./lib.ts";
import { type LoginGrant, loginCall, offerLoginKey, takeLogin, withoutSecrets } from "../src/browser-login.ts";
import { BROWSER_INPUT, browserPlan, browserShortcut, type BrowserPlan } from "./browser-input.ts";
import { chromeDownloadDirs, matchDownloadedFile, matchesDownloadName } from "./chrome.ts";
import { cdpTarget, type CdpTarget, hostMatches, hostPort, isLocalName, isLoopbackHost, isMetadataHost, isPrivateAddress, isUnspecifiedAddress, localTarget, normalizeHost } from "../src/net.ts";

interface BrowserOptions {
	headed?: boolean;
	/** Folder for a persistent profile (cookies, logins). Default: a fresh profile every time. */
	profile?: string;
	tools?: "core" | "all" | string[];
	block?: string[];
	/** false: a screenshot comes back without its picture. For a model that cannot see. Default true. */
	images?: boolean;
	allowHosts?: string[];
	denyHosts?: string[];
	allowPrivate?: boolean;
	/**
	 * Set by pine, not by the owner: a file in pine's home with the local addresses ("host:port")
	 * the owner allowed for this conversation. Agents cannot write there.
	 */
	localFile?: string;
	/**
	 * Set by pine, not by the owner: pine's own HTTP control port, which the guard refuses
	 * on local and private-resolving targets.
	 */
	controlPort?: number | null;
	/**
	 * Set by pine, not by the owner: this is one of the owner's own conversations, so the agent may
	 * put the browser on the owner's screen (browser_show, browser_hide).
	 */
	window?: boolean;
	/**
	 * Set by pine, not by the owner: a file in pine's home in which this server says where its door
	 * for the owner's own window is (startViewDoor). Only an owner's conversation has one.
	 */
	viewFile?: string;
	/**
	 * Set by pine, not by the owner: a file in pine's home in which the daemon says where the Pine app's
	 * own browser is (desktop/electron/browser-host.ts), while the app runs on this computer. Where it
	 * is, this browser is that one: a page in the app's window, beside the conversation.
	 */
	hostFile?: string;
	/** Set by pine with hostFile: the conversation this browser is for, which names its tabs in the app. */
	room?: string;
	/**
	 * Set by pine, not by the owner: a file in pine's home in which the host of the owner's own browser says
	 * where it is (mcp/chrome.ts), while that browser runs with pine's extension. Only an owner's conversation has one.
	 */
	chromeFile?: string;
	/** Set by pine with chromeFile: this conversation's browser is the owner's own whenever that one is there. */
	chrome?: boolean;
	/** Set by pine with chromeFile: the tabs opened in the owner's own browser stay when the conversation rests (`defaults.closeBrowserTabs` off). */
	keepTabs?: boolean;
	/** Set by pine, not by the owner: where the daemon leaves a login of the owner's vault, sealed for this server. Only where a vault is connected. */
	loginDir?: string | null;
	/**
	 * Set by pine, not by the owner: owner conversation in auto or bypass mode may attach to a
	 * running local Electron app or Chromium browser via --remote-debugging-port (browser_attach).
	 */
	cdp?: boolean;
	/**
	 * Set by pine, not by the owner: a folder in pine's home for caching Playwright's `tools/list`
	 * so idle sessions never spawn `@playwright/mcp` until a browser tool is called. Agents cannot write there.
	 */
	cacheDir?: string | null;
	/**
	 * Set by pine, not by the owner: a daemon-owned folder where finished browser downloads are
	 * moved out of the temporary scratch directory so the agent can read them.
	 */
	downloadDir?: string | null;
	/**
	 * Set by pine, not by the owner: run in pre-prompt standby mode for a draft conversation,
	 * accepting a single authenticated loopback handoff when the conversation's session starts.
	 */
	standby?: boolean;
	/**
	 * Set by pine, not by the owner: path to an existing standby browser's view door file to
	 * attach to instead of launching a fresh browser (falls back to normal startup if unavailable).
	 */
	attachFile?: string | null;
	browser?: string;
	executablePath?: string;
	caps?: string;
	viewport?: string;
	extraArgs?: string[];
}

/** Never offered: they execute code in this process or touch browser binaries/raw state files. */
export const ALWAYS_BLOCKED = ["browser_run_code_unsafe", "browser_install", "browser_storage_state", "browser_set_storage_state"];
/** Local-file upload tools: offered only in owner conversations (`window: true`) and path-gated by the daemon. */
export const UPLOAD_TOOLS = ["browser_file_upload", "browser_drop"];
/**
 * This server asks Playwright for its "storage" tools to carry a login from a hidden browser to a
 * visible one. To an agent they are offered only where the owner asked for them (`caps`).
 */
const STORAGE_TOOLS = /^browser_(cookie|localstorage|sessionstorage)_/;
const hasCap = (caps: string | undefined, cap: string) => (caps ?? "").split(",").some((c) => c.trim() === cap);
/** pine's own: the browser as a window on the owner's screen. */
export const WINDOW_TOOLS = [
	{
		name: "browser_show",
		description:
			"Open the browser as a window on your owner's screen, on the page you are on, with the same logins. Use it when your owner wants to watch, or has to do something themselves: log in, solve a captcha, confirm a payment. You keep working in the same window. The page is loaded again, so text typed into a form is gone.",
		inputSchema: { type: "object", properties: {} },
	},
	{
		name: "browser_hide",
		description: "Close the browser's window on your owner's screen and carry on without one, on the same page, with the same logins.",
		inputSchema: { type: "object", properties: {} },
	},
];
/** pine's own: a login of the owner's vault into the page, which the agent never sees. */
export const LOGIN_TOOL = {
	name: "browser_login",
	description:
		"Sign in on the page you are on with a login from your owner's password vault. pine fills it in and sends the form; you never see the password, and you never ask your owner for it. Give the references of the fields; a page that asks for the username first takes two calls. Your owner is asked.",
	inputSchema: {
		type: "object",
		properties: {
			username: { type: "string", description: "Reference of the username or email field, from the page text" },
			password: { type: "string", description: "Reference of the password field" },
			submit: { type: "string", description: "Reference of the button that sends the form. Left out: Enter is pressed" },
			login: { type: "string", description: "Only where the vault has several logins for the site: the name or username of the one" },
		},
	},
};
const isWindowTool = (name: string) => WINDOW_TOOLS.some((t) => t.name === name);
/** pine's own: the browser as a tab group in the owner's own browser, and back. */
export const CHROME_TOOLS = [
	{
		name: "browser_to_chrome",
		description:
			"Switch to Pine in Chrome: opens a \"pine\" tab group inside your owner's real browser (Chrome, Brave or Edge) where all their logins, cookies, and auth are already present. When Pine in Chrome is connected and not already active (shown in <pine-note>), call this first before browser_navigate for any remote/public website (normal browsing, reading pages, shopping, portals/dashboards, anything needing login or auth) — or when your owner says \"my browser\", \"Chrome\" or \"Brave\" or speaks of a tab of theirs. You work only in the tabs of that group; your owner drags a tab into the group to hand it to you. It stays this way for this conversation. Pass newWindow: true only when your owner explicitly asks for a new/separate browser window (opens a fresh foreground window for the tab group instead of using their active window).",
		inputSchema: {
			type: "object",
			properties: {
				newWindow: {
					type: "boolean",
					description: "Set true only when your owner explicitly asks to open in a new or separate browser window (brought to the front). Leave out for the normal tab group in their active window.",
				},
			},
		},
	},
	{
		name: "browser_to_pine",
		description: "Switch back from your owner's real browser (Pine in Chrome) or an attached CDP app (browser_attach) to Pine's built-in Playwright browser (isolated, no personal logins). ALWAYS call this before browser_navigate for localhost, 127.0.0.1, dev servers, app debugging, and local MCP/preview services when currently in Pine in Chrome. Tabs you opened in your owner's browser are closed; their own tabs and attached CDP apps stay open.",
		inputSchema: { type: "object", properties: {} },
	},
];
const isChromeTool = (name: string) => CHROME_TOOLS.some((t) => t.name === name);
/** pine's own: attach to a running local Electron app or Chromium browser over loopback CDP. */
export const CDP_TOOLS = [
	{
		name: "browser_attach",
		description:
			"Attach to a running local Electron app or Chromium browser started with --remote-debugging-port (loopback only, e.g. port 9222 or http://127.0.0.1:9222). All browser_* tools then operate directly on that app's windows (with its real main process, preload, and IPC) without stealing focus. Call browser_to_pine to detach and return to pine's built-in browser while leaving the target app running.",
		inputSchema: {
			type: "object",
			properties: {
				endpoint: {
					type: "string",
					description: 'Loopback CDP address or port, e.g. "http://127.0.0.1:9222", "http://localhost:9222", "ws://127.0.0.1:9222/devtools/browser/...", or "9222".',
				},
				port: {
					type: "integer",
					description: "Loopback --remote-debugging-port number (1-65535), e.g. 9222. Alternative to endpoint.",
				},
			},
		},
	},
];
const isCdpTool = (name: string) => CDP_TOOLS.some((t) => t.name === name);
/** What the agent is told when the owner's browser is not there. */
export const NO_CHROME =
	"Your owner's browser is not connected to pine. Tell them what it takes: pine's extension in Chrome, Brave or Edge (the Pine app sets it up under Settings > General, at Your own browser; in a terminal it is: pine chrome install), and that browser has to be running. Until then you work in pine's own browser.";
/** Enough to read and operate a page; keeps the tool list short for small models. */
export const CORE_TOOLS = [
	"browser_navigate", "browser_navigate_back", "browser_snapshot", "browser_find", "browser_click", "browser_type", "browser_fill_form",
	"browser_press_key", "browser_select_option", "browser_hover", "browser_wait_for", "browser_tabs", "browser_handle_dialog", "browser_file_upload", "browser_drop", "browser_close",
	// To look at a page the way a person does, and to see why it does not work: an agent that builds a page needs both.
	"browser_take_screenshot", "browser_console_messages",
	// The pointer at a free position, for what has no element to name: a canvas, a map, a drawing, a game. (This server
	// asks Playwright for them anyway, its "vision" tools, to pass on the owner's own hand: `caps` in start.)
	"browser_mouse_move_xy", "browser_mouse_click_xy", "browser_mouse_drag_xy", "browser_mouse_down", "browser_mouse_up", "browser_mouse_wheel", "browser_input",
];

export function toolAllowed(name: string, o: Pick<BrowserOptions, "tools" | "block" | "window" | "caps" | "chromeFile" | "cdp" | "loginDir">): boolean {
	if (ALWAYS_BLOCKED.includes(name) || (o.block ?? []).includes(name)) return false;
	if (isWindowTool(name)) return o.window === true;
	// Not beside a tool that runs the agent's code in the page: that could read the field, or listen to it.
	if (name === LOGIN_TOOL.name) return o.window === true && typeof o.loginDir === "string" && !toolAllowed("browser_evaluate", o);
	if (isCdpTool(name)) return o.window === true && o.cdp === true;
	if (name === "browser_to_chrome") return o.window === true && typeof o.chromeFile === "string";
	if (name === "browser_to_pine") return o.window === true && (typeof o.chromeFile === "string" || o.cdp === true);
	if (UPLOAD_TOOLS.includes(name) && o.window !== true) return false;
	if (STORAGE_TOOLS.test(name) && !hasCap(o.caps, "storage")) return false;
	const tools = o.tools ?? "core";
	return tools === "all" ? true : (tools === "core" ? CORE_TOOLS : tools).includes(name);
}

export type LookupFn = (host: string) => Promise<Array<{ address: string; family?: number }>>;

type GuardOptions = Pick<BrowserOptions, "allowHosts" | "denyHosts" | "allowPrivate" | "localFile" | "controlPort"> & {
	lookup?: LookupFn;
};

/** What the agent is told when a local address is refused in a conversation where the owner can be asked. */
export const ASK_HINT = "A local address needs your owner's yes. Open it with browser_navigate (for example http://localhost:3000) and your owner is asked";
/** What the agent is told when a private-resolving hostname is refused in an owner conversation. */
export const PRIVATE_DNS_HINT = 'To allow a private-network hostname, add a "browser:local" permission rule for its host:port or open it directly in the browser bar';

/** The local addresses the owner allowed for this conversation. Read each time: a yes applies at once. */
function allowedLocal(o: GuardOptions): string[] {
	if (!o.localFile) return [];
	try {
		const list = JSON.parse(fs.readFileSync(o.localFile, "utf8"));
		return Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
	} catch {
		return [];
	}
}

/**
 * Resolve a host and return every vetted IP address the browser may connect to, or throw.
 * DNS is ALWAYS resolved for hostnames (even owner-approved local/private names) so every
 * resolved IP is checked against cloud metadata, pine's control port, and loopback (unless
 * the hostname itself is loopback), and the proxy connects using only the pinned IP(s).
 */
async function vetAll(host: string, o: GuardOptions, port?: number): Promise<Array<{ address: string; family: number }>> {
	const name = normalizeHost(host);
	if (hostMatches(o.denyHosts, name)) throw new Error(`${name} is on the deny list`);
	if (o.allowHosts?.length && !hostMatches(o.allowHosts, name)) throw new Error(`${name} is not on the allow list`);
	if (isMetadataHost(name)) throw new Error(`${name} is a cloud metadata / link-local private address`);

	const allowed = port !== undefined && allowedLocal(o).some((entry) => entry.toLowerCase() === hostPort(name, port));
	const isIp = net.isIP(name);
	const localByName = isLocalName(name) || (isIp !== 0 && isPrivateAddress(name));
	const controlPort = typeof o.controlPort === "number" && o.controlPort > 0 ? o.controlPort : undefined;

	if (controlPort !== undefined && port === controlPort && localByName) {
		throw new Error(`${hostPort(name, port)} is pine's own control port`);
	}
	if (!o.allowPrivate && localByName && !allowed) {
		throw new Error(`${name} is a ${isIp ? "private address" : "local name"}`);
	}

	const rawAddrs = isIp
		? [{ address: name, family: isIp }]
		: await (o.lookup ? o.lookup(name) : dns.promises.lookup(name, { all: true }));
	const addrs = rawAddrs.map((a) => {
		const address = normalizeHost(a.address);
		const family = a.family ?? net.isIP(address);
		if (!family) throw new Error(`${name} resolved to an invalid address (${a.address})`);
		return { address, family };
	});
	if (!addrs.length) throw new Error(`${name} does not resolve`);

	const nameIsLoopback = isLoopbackHost(name);
	for (const a of addrs) {
		if (isMetadataHost(a.address)) {
			throw new Error(`${name} resolves to a cloud metadata / link-local private address`);
		}
		if (controlPort !== undefined && port === controlPort && (isLocalName(name) || isPrivateAddress(a.address))) {
			throw new Error(`${hostPort(name, port)} is pine's own control port`);
		}
		if (!nameIsLoopback && (isLoopbackHost(a.address) || isUnspecifiedAddress(a.address))) {
			throw new Error(`${name} resolves to a loopback address`);
		}
	}
	if (!o.allowPrivate && !allowed && addrs.some((a) => isPrivateAddress(a.address))) {
		throw new Error(`${name} resolves to a private address`);
	}
	return addrs;
}

/** Resolve a host and return the vetted/pinned IP address the browser may connect to, or throw. */
export async function vet(host: string, o: GuardOptions, port?: number): Promise<string> {
	return (await vetAll(host, o, port))[0].address;
}

/** Return only the already-vetted addresses so Node never performs a second DNS lookup on connect. */
function pinnedLookup(addrs: Array<{ address: string; family: number }>): net.LookupFunction {
	return (_hostname, opts, cb) => {
		const list = opts.family ? addrs.filter((a) => a.family === opts.family) : addrs;
		const chosen = list.length ? list : addrs;
		if (opts.all) return cb(null, chosen);
		cb(null, chosen[0].address, chosen[0].family);
	};
}

/**
 * A proxy carries what a browser asks it to carry, and a browser has roads of its own that never
 * ask: WebRTC opens UDP sockets itself, QUIC is UDP, and a name can be looked up without a
 * request. These switches close them in the browser, for every way pine starts one.
 */
export const NO_WAY_AROUND = [
	"--disable-quic",
	// WebRTC makes its own connections. Only what goes through the proxy is left, which for this proxy is nothing over UDP.
	"--webrtc-ip-handling-policy=disable_non_proxied_udp",
	"--enforce-webrtc-ip-permission-check",
	// The proxy looks names up, not the browser: a lookup of the browser's own finds nothing.
	"--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
	"--dns-prefetch-disable",
	"--no-pings",
];

/** Both browser servers are private to this machine. Reject startup if the port cannot be bound. */
async function listen(server: http.Server): Promise<number> {
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
	return (server.address() as net.AddressInfo).port;
}

/** A forward proxy that only lets vetted destinations through. */
export async function startGuardProxy(o: GuardOptions, log: (line: string) => void = () => {}) {
	const refused: string[] = [];
	/** Records a refusal and returns the sentence for the agent. */
	const deny = (what: string, why: unknown) => {
		const reason = why instanceof Error ? why.message : String(why);
		// Where the owner can be asked, say how. Elsewhere there is nothing the agent can do.
		const hint = o.localFile
			? / is a (local name|private address)$/.test(reason)
				? `. ${ASK_HINT}`
				: / resolves to a private address$/.test(reason)
					? `. ${PRIVATE_DNS_HINT}`
					: ""
			: "";
		const line = `${what}: ${reason}${hint}`;
		refused.push(line);
		if (refused.length > 200) refused.shift();
		log(`refused ${line}`);
		return line;
	};
	const server = http.createServer(async (req, res) => {
		// Plain http through the proxy arrives as an absolute URL.
		req.on("error", () => res.destroy());
		let url: URL;
		try {
			url = new URL(req.url ?? "");
			if (url.protocol !== "http:") throw new Error("only http and https are proxied");
			const port = Number(url.port || 80);
			const addrs = await vetAll(url.hostname, o, port);
			if (res.destroyed) return;
			const headers = { ...req.headers };
			delete headers["proxy-connection"];
			delete headers["proxy-authorization"];
			const target = addrs.length === 1
				? { host: addrs[0].address, port }
				: { host: normalizeHost(url.hostname), port, lookup: pinnedLookup(addrs), autoSelectFamily: true };
			const upstream = http.request({ ...target, method: req.method, path: url.pathname + url.search, headers: { ...headers, host: url.host } }, (up) => {
				if (!res.headersSent) res.writeHead(up.statusCode ?? 502, up.headers);
				up.on("error", () => res.destroy());
				up.pipe(res);
			});
			upstream.on("error", () => {
				if (!res.headersSent) res.writeHead(502).end();
				else res.destroy();
			});
			res.on("close", () => {
				if (!res.writableEnded) upstream.destroy();
			});
			req.pipe(upstream);
		} catch (e) {
			if (!res.headersSent) res.writeHead(403, { "content-type": "text/plain" }).end(`pine: this address is not reachable from the browser (${deny(req.url ?? "?", e)})`);
			else res.destroy();
		}
	});
	// CONNECT sockets leave the HTTP server's pool, so closeAllConnections alone misses them.
	const tunnels = new Set<net.Socket>();
	server.on("connect", async (req, client: net.Socket, head) => {
		tunnels.add(client);
		client.once("close", () => tunnels.delete(client));
		client.on("error", () => client.destroy());
		const m = (req.url ?? "").match(/^(.+):(\d+)$/);
		try {
			if (!m) throw new Error("bad CONNECT target");
			const port = Number(m[2]);
			const addrs = await vetAll(m[1], o, port);
			if (client.destroyed) return;
			const onConnect = () => {
				if (client.destroyed) {
					upstream.destroy();
					return;
				}
				client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
				if (head.length) upstream.write(head);
				upstream.pipe(client);
				client.pipe(upstream);
			};
			const upstream = addrs.length === 1
				? net.connect(port, addrs[0].address, onConnect)
				: net.connect({ host: normalizeHost(m[1]), port, lookup: pinnedLookup(addrs), autoSelectFamily: true }, onConnect);
			upstream.on("error", () => upstream.destroy());
			upstream.on("close", () => client.destroy());
			client.on("close", () => upstream.destroy());
		} catch (e) {
			deny(req.url ?? "?", e);
			if (!client.destroyed) client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
		}
	});
	const port = await listen(server);
	const close = () => new Promise<void>((resolve) => {
		server.close(() => resolve());
		server.closeAllConnections();
		for (const socket of tunnels) socket.destroy();
	});
	return { port, refused, close };
}

/**
 * Playwright writes page snapshots and logs to files and returns links to them. An agent cannot
 * follow those links, so put the content of files from the scratch folder into the result itself.
 */
export function inlineFiles(text: string, scratch: string, limit = 24_000): string {
	const root = fs.realpathSync(scratch);
	// A file's path, as Playwright writes it: /… or, on Windows, C:\….
	return text.replace(/\[([^\]\n]+)\]\(((?:\/|[A-Za-z]:\\)[^)\s#]+)(#[^)\s]*)?\)/g, (whole, label, file) => {
		try {
			const real = fs.realpathSync(file);
			if (!real.startsWith(root + path.sep)) return whole;
			const max = /snapshot/i.test(label) ? limit : 2000;
			const stat = fs.statSync(real);
			if (!stat.isFile()) return whole;
			// Three bytes per UTF-16 code unit cover any UTF-8 text. Don't read a whole screenshot or log.
			const bytes = Buffer.allocUnsafe(Math.min(stat.size, Math.max(8192, max * 3 + 3)));
			const fd = fs.openSync(real, "r");
			let read: number;
			try {
				read = fs.readSync(fd, bytes);
			} finally {
				fs.closeSync(fd);
			}
			if (bytes.subarray(0, Math.min(read, 4096)).includes(0)) return `${label}: saved as ${real}`;
			const content = bytes.toString("utf8", 0, read);
			if (content.length <= max && read === stat.size) return `${label}:\n${content.trimEnd()}`;
			const preview = content.slice(0, max);
			const more = read === stat.size ? `${content.length - max} more characters` : `${stat.size - Buffer.byteLength(preview)} more bytes`;
			return `${label}:\n${preview}\n[cut: ${more}; use browser_find to locate things on a long page]`;
		} catch {
			return whole;
		}
	});
}

/** Maximum size of a single browser download moved into the agent's download folder (500 MB). */
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024;
/** Maximum size of a single local file staged for browser upload (500 MB). */
const MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
/** Filenames treated as instructions by pine or coding agents: downloaded copies are prefixed so they never collide. */
const INSTRUCTION_NAMES = new Set(["agents.md", "soul.md", "tools.md", "memory.md", "user.md", "skill.md", "claude.md", "gemini.md", "cursorrules", ".cursorrules"]);

/** Sanitize a downloaded file's name to a plain, non-instruction basename. */
function safeDownloadName(raw: string): string {
	let name = path.basename(String(raw ?? "").replace(/[\\/]+$/, "")).replace(/[^A-Za-z0-9._ -]+/g, "_").trim().slice(-120).replace(/^\.+/, "") || "download";
	if (INSTRUCTION_NAMES.has(name.toLowerCase())) name = `download-${name}`;
	return name;
}

/**
 * Playwright MCP confines file access to its `--output-dir` (`scratch`). Copy validated upload
 * files into a fresh subfolder of `scratch` preserving each file's basename so `<input type="file">`
 * sees the original filename while Playwright's own root restriction stays intact.
 */
export function stageUploads(paths: unknown[], scratch: string, seq: number): { staged: string[]; dir: string } {
	const dir = path.join(scratch, "uploads", String(seq));
	const staged: string[] = [];
	const used = new Set<string>();
	try {
		for (const raw of paths) {
			if (typeof raw !== "string" || !raw.trim()) throw new Error("Each entry in paths must be a non-empty file path.");
			const expanded = /^~(?:\/|\\)/.test(raw.trim()) ? path.join(os.homedir(), raw.trim().slice(2)) : raw.trim();
			let real: string;
			try {
				real = fs.realpathSync(expanded);
			} catch {
				throw new Error(`File not found: ${raw}`);
			}
			const stat = fs.statSync(real);
			if (!stat.isFile()) throw new Error(`Not a regular file: ${raw}`);
			if (stat.size > MAX_UPLOAD_BYTES) throw new Error(`File is too large to upload (over 500 MB): ${raw}`);
			const base = path.basename(real) || "file";
			const sub = used.has(base.toLowerCase()) ? path.join(dir, String(staged.length + 1)) : dir;
			used.add(base.toLowerCase());
			fs.mkdirSync(sub, { recursive: true, mode: 0o700 });
			const dest = path.join(sub, base);
			fs.copyFileSync(real, dest);
			staged.push(dest);
		}
		return { staged, dir };
	} catch (e) {
		fs.rmSync(dir, { recursive: true, force: true });
		throw e;
	}
}

/**
 * Playwright saves downloaded files into this server's temporary scratch folder (which is outside
 * the agent's sandbox and deleted on restart/close) and prints `- Downloaded file <name> to "<path>"`.
 * Move finished downloads from `scratch` into `downloadDir` and rewrite the reported path so the
 * agent can read them directly.
 */
export function collectDownloads(text: string, scratch: string, downloadDir?: string | null): string {
	if (!downloadDir || !text.includes("Downloaded file ")) return text;
	let root: string;
	try {
		root = fs.realpathSync(scratch);
	} catch {
		return text;
	}
	return text.replace(/^(- Downloaded file )(.+?)( to ")((?:\/|[A-Za-z]:\\)[^"\r\n]+)(")$/gm, (whole, head, label, mid, file, tail) => {
		try {
			const real = fs.realpathSync(file);
			if (!real.startsWith(root + path.sep)) return whole;
			const stat = fs.statSync(real);
			if (!stat.isFile() || stat.size > MAX_DOWNLOAD_BYTES) return whole;
			fs.mkdirSync(downloadDir, { recursive: true, mode: 0o700 });
			const base = safeDownloadName(label || path.basename(real));
			const ext = path.extname(base);
			const stem = base.slice(0, base.length - ext.length);
			let dest = path.join(downloadDir, base);
			for (let n = 2; n < 10_000; n++) {
				try {
					fs.copyFileSync(real, dest, fs.constants.COPYFILE_EXCL);
					break;
				} catch (e: any) {
					if (e?.code !== "EEXIST") throw e;
					dest = path.join(downloadDir, `${stem}-${n}${ext}`);
				}
			}
			try {
				fs.unlinkSync(real);
			} catch {}
			return `${head}${label}${mid}${dest}${tail}`;
		} catch {
			return whole;
		}
	});
}

export interface Tabs {
	tabs: Array<{ title: string; url: string }>;
	current: number;
}

/**
 * Playwright's list of tabs ("- 0: (current) [Title](address)"), read. An answer given while a tab came or went
 * holds the list twice, as it was asked for and as it is by now ("### Open tabs"): the last one counts.
 */
export function readTabs(text: string): Tabs {
	let tabs: Tabs["tabs"] = [];
	let current = 0;
	for (const m of text.matchAll(/^- (\d+):( \(current\))? \[(.*)\]\((\S*)\)\s*$/gm)) {
		// A list begins at 0: what was read before it is the older list.
		if (m[1] === "0" && tabs.length) (tabs = []), (current = 0);
		if (m[2]) current = tabs.length;
		tabs.push({ title: m[3], url: m[4] });
	}
	return { tabs, current };
}

/**
 * Which tab somebody other than the agent changed, if any: a tab that was not there (the last
 * such one), else the agent's own tab if its address is another now, else another tab whose
 * address changed. Undefined when everything is as the agent last saw it.
 */
export function changedTab(before: Tabs, now: Tabs): number | undefined {
	if (!now.tabs.length) return undefined;
	if (now.tabs.length > before.tabs.length) return now.tabs.length - 1;
	// A page that only moves within itself (the part after #) is the same page.
	const bare = (url: string | undefined) => url?.replace(/#.*$/, "");
	const moved = now.tabs.map((t, i) => (bare(t.url) !== bare(before.tabs[i]?.url) ? i : -1)).filter((i) => i >= 0);
	if (!moved.length) return now.tabs.length < before.tabs.length || now.current !== before.current ? now.current : undefined;
	return moved.includes(now.current) ? now.current : moved.at(-1);
}

/** Calls that only look at a page. Everything else acts on it or leaves it. */
const LOOKS = ["browser_snapshot", "browser_take_screenshot", "browser_console_messages", "browser_find", "browser_network_requests", "browser_network_request"];
const looksOnly = (params: any) => LOOKS.includes(String(params?.name)) || (params?.name === "browser_tabs" && params?.arguments?.action === "list");

/** Calls that actively steer a page (takeover & input, not read-only lookups, waits, or closing). */
export function isBrowserSteering(params: any): boolean {
	const name = String(params?.name ?? "");
	if (!name || looksOnly(params) || isWindowTool(name) || isChromeTool(name) || isCdpTool(name)) return false;
	if (name === "browser_close" || name === "browser_wait_for") return false;
	if (name === "browser_tabs" && params?.arguments?.action === "close") return false;
	return true;
}

/** How long the pmndre green viewport glow lingers after the last steering call, in milliseconds. */
const GLOW_MS = 5500;

// ---- the owner's own window: what it is shown, and what the owner does in it ------------------------

/** What the owner did in the picture of a page. Places are in the picture's own points, which are the page's. */
export type ViewOp =
	| { do: "click"; x: number; y: number; button: "left" | "right" | "middle"; count: number }
	| { do: "move"; x: number; y: number }
	| { do: "drag"; x: number; y: number; x2: number; y2: number }
	| { do: "wheel"; dx: number; dy: number }
	| { do: "text"; text: string }
	| { do: "key"; key: string }
	| { do: "back" | "forward" | "reload" }
	| { do: "tab"; index: number }
	| { do: "newtab" }
	| { do: "closetab"; index: number }
	/** The room the picture has in the owner's window: the page is laid out for it, so that it is shown point for point. */
	| { do: "size"; w: number; h: number };

export interface ViewState {
	/** A page is open. Without one there is no picture, and nothing is opened to make one. */
	open: boolean;
	tabs: Array<{ title: string; url: string }>;
	current: number;
	/** The browser is a window on the owner's screen as well. */
	window: boolean;
	/** How many pixels of the picture make one point of the page: a place in the picture, divided by it, is a place in the page. */
	scale: number;
	/** The browser is the Pine app's own, a page in its window (hostFile): the app shows it there itself. */
	hosted?: boolean;
	/**
	 * The browser is the owner's own (Chrome, Brave, Edge with pine's extension): its pages are tabs there, where
	 * the owner sees and uses them. No picture is taken of them and nothing is done in them from a UI of pine's.
	 */
	own?: boolean;
	/** A navigation the owner started is still waiting for the page to commit. */
	loading?: boolean;
	/** Why the last thing the owner asked for was not done. */
	error?: string;
}

export interface BrowserInspectResult {
	url: string;
	tag: string;
	id?: string;
	classes: string[];
	selector: string;
	text?: string;
	html?: string;
	attrs?: Record<string, string>;
	styles?: Record<string, string>;
	rect?: { x: number; y: number; width: number; height: number };
}

export interface BrowserView {
	state(): Promise<ViewState>;
	/** The page as a picture (JPEG), or nothing while no page is open. */
	frame(): Promise<Buffer | undefined>;
	input(ops: unknown): Promise<ViewState>;
	/** The owner opens an address. It goes through the guard like any other. */
	open(address: unknown): Promise<ViewState>;
	/** The owner inspects the element at (x, y) in the current page (fixed script, bounded sanitized result). */
	inspect?(x: unknown, y: unknown): Promise<BrowserInspectResult | undefined>;
	/** The owner's own window shows this browser from now on (or no longer). */
	embed(on: boolean): void;
}

/** A page's own words (a title, an address) for a line in the owner's window: one line, and not endless. */
const shown = (text: unknown, max: number) => String(text ?? "").replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").slice(0, max);

/** What is typed into an address line, as an address of the web; nothing else is opened. */
export function webAddress(given: unknown): string | undefined {
	const text = typeof given === "string" ? given.trim() : "";
	if (!text || text.length > 2000 || /\s/.test(text)) return undefined;
	try {
		const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `${/^(localhost|127\.|\[::1\])/i.test(text) ? "http" : "https"}://${text}`);
		return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
	} catch {
		return undefined;
	}
}

/** What the owner did, checked piece by piece: only what is known, numbers that are places, keys that are names of keys. */
export function cleanOps(given: unknown): ViewOp[] {
	const ops: ViewOp[] = [];
	const place = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(20_000, Math.max(0, Math.round(v))) : undefined);
	const turn = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.min(5000, Math.max(-5000, Math.round(v))) : 0);
	for (const raw of Array.isArray(given) ? given.slice(0, 60) : []) {
		const op = (raw ?? {}) as Record<string, unknown>;
		const [x, y] = [place(op.x), place(op.y)];
		if (op.do === "click" && x !== undefined && y !== undefined) ops.push({ do: "click", x, y, button: op.button === "right" || op.button === "middle" ? op.button : "left", count: op.count === 2 || op.count === 3 ? op.count : 1 });
		else if (op.do === "move" && x !== undefined && y !== undefined) ops.push({ do: "move", x, y });
		else if (op.do === "drag" && x !== undefined && y !== undefined && place(op.x2) !== undefined && place(op.y2) !== undefined) ops.push({ do: "drag", x, y, x2: place(op.x2)!, y2: place(op.y2)! });
		else if (op.do === "wheel" && (turn(op.dx) || turn(op.dy))) ops.push({ do: "wheel", dx: turn(op.dx), dy: turn(op.dy) });
		else if (op.do === "text" && typeof op.text === "string" && op.text) ops.push({ do: "text", text: op.text.slice(0, 4000) });
		// A key by its name, with what is held down with it: "Enter", "Shift+Tab", "Meta+KeyA".
		else if (op.do === "key" && typeof op.key === "string" && /^[A-Za-z0-9]{1,20}(\+[A-Za-z0-9]{1,20}){0,4}$/.test(op.key)) ops.push({ do: "key", key: op.key });
		else if (op.do === "back" || op.do === "forward" || op.do === "reload") ops.push({ do: op.do });
		else if ((op.do === "tab" || op.do === "closetab") && Number.isInteger(op.index) && (op.index as number) >= 0 && (op.index as number) < 100) ops.push({ do: op.do, index: op.index as number });
		else if (op.do === "newtab") ops.push({ do: "newtab" });
		else if (op.do === "size" && place(op.w) !== undefined && place(op.h) !== undefined) ops.push({ do: "size", w: Math.min(2560, Math.max(320, place(op.w)!)), h: Math.min(2000, Math.max(240, place(op.h)!)) });
	}
	return ops;
}

/** A value as it is written in code. (JSON, with the two line ends JSON leaves as they are written out.) */
const literal = (value: unknown) => JSON.stringify(value).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/**
 * The owner's hand in the page: run by Playwright's server, in the tab the agent works in. The
 * text is fixed; __OPS__ is replaced by what cleanOps let through, as a value. Nothing a page or
 * an agent wrote is part of it, and it hands nothing of the page back.
 */
const OWNER_HAND = `async (page) => {
	const ops = __OPS__;
	for (const o of ops) {
		if (o.do === "click") await page.mouse.click(o.x, o.y, { button: o.button, clickCount: o.count });
		else if (o.do === "drag") {
			await page.mouse.move(o.x, o.y);
			await page.mouse.down();
			await page.mouse.move(o.x2, o.y2, { steps: 12 });
			await page.mouse.up();
		} else if (o.do === "text") await page.keyboard.type(o.text);
		else if (o.do === "key") await page.keyboard.press(o.key);
		else if (o.do === "back") await page.goBack({ timeout: 10000 }).catch(() => {});
		else if (o.do === "forward") await page.goForward({ timeout: 10000 }).catch(() => {});
		else if (o.do === "reload") await page.reload({ timeout: 15000 }).catch(() => {});
		else if (o.do === "size") await page.setViewportSize({ width: o.w, height: o.h });
	}
	return true;
}`;

/**
 * The pmndre green (#5de4c7) viewport glow for standalone headed windows (browser_show): fixed
 * server-owned script taking only numeric/boolean parameters, never exposed to the agent.
 */
const AGENT_GLOW = `async (page) => {
	const glow = __GLOW__;
	await page.evaluate(({ ms, mask }) => {
		let c = globalThis.__pineGlow;
		if (typeof mask === "boolean") {
			if (c && c.host.isConnected) c.host.style.visibility = mask ? "hidden" : "";
			return;
		}
		if (!c || !c.host.isConnected) {
			if (!ms || ms <= 0) return;
			const host = document.createElement("div");
			host.setAttribute("aria-hidden", "true");
			host.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none";
			const root = host.attachShadow({ mode: "closed" });
			const sheet = new CSSStyleSheet();
			sheet.replaceSync(
				"@keyframes pine-pulse{0%,100%{opacity:1}50%{opacity:.72}}" +
					".g{position:fixed;inset:0;pointer-events:none;box-sizing:border-box;border:2.5px solid rgba(93,228,199,.92);box-shadow:inset 0 0 12px 2px rgba(93,228,199,.45),inset 0 0 36px 8px rgba(93,228,199,.22);opacity:0;transition:opacity 240ms ease}" +
					".g.on{opacity:1;animation:pine-pulse 2.2s ease-in-out infinite}",
			);
			root.adoptedStyleSheets = [sheet];
			const el = document.createElement("div");
			el.className = "g";
			root.append(el);
			document.documentElement.append(host);
			c = globalThis.__pineGlow = { host, el, timer: 0 };
		}
		if (typeof ms === "number") {
			clearTimeout(c.timer);
			if (ms <= 0) c.el.classList.remove("on");
			else {
				c.el.classList.add("on");
				c.timer = setTimeout(() => c.el.classList.remove("on"), ms);
			}
		}
	}, glow).catch(() => {});
	return true;
}`;

/**
 * The owner's element inspector in the live browser tab: fixed script, parameterized by numeric (x, y)
 * alone, returning a bounded JSON descriptor of the element at that point. Never exposed to the agent.
 */
const OWNER_INSPECT = `async (page) => {
	const pt = __PT__;
	return await page.evaluate(({ x, y }) => {
		let el = document.elementFromPoint(x, y);
		while (el && el.shadowRoot) {
			const inner = el.shadowRoot.elementFromPoint(x, y);
			if (!inner || inner === el) break;
			el = inner;
		}
		if (!el) return null;
		const tag = el.tagName.toLowerCase();
		const id = el.id ? String(el.id).slice(0, 120) : undefined;
		const classes = typeof el.className === "string" ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 20) : [];
		const parts = [];
		let cur = el;
		while (cur && cur.nodeType === 1 && parts.length < 4) {
			const t = cur.tagName.toLowerCase();
			if (cur.id && /^[A-Za-z_][\\w-]*$/.test(cur.id)) {
				parts.unshift("#" + cur.id);
				break;
			}
			const cls = typeof cur.className === "string" ? cur.className.trim().split(/\\s+/).filter((c) => /^[A-Za-z_][\\w-]*$/.test(c)).slice(0, 2) : [];
			parts.unshift(cls.length ? t + "." + cls.join(".") : t);
			if (t === "body" || t === "html") break;
			cur = cur.parentElement;
		}
		const r = el.getBoundingClientRect();
		const cs = getComputedStyle(el);
		const styles = {
			color: cs.color,
			backgroundColor: cs.backgroundColor,
			fontFamily: cs.fontFamily,
			fontSize: cs.fontSize,
			fontWeight: cs.fontWeight,
			lineHeight: cs.lineHeight,
			padding: cs.padding,
			margin: cs.margin,
			borderRadius: cs.borderRadius,
			display: cs.display,
		};
		const attrs = {};
		for (const k of ["href", "src", "alt", "type", "role", "placeholder", "aria-label"]) {
			const v = el.getAttribute(k);
			if (v) attrs[k] = v.slice(0, 200);
		}
		const text = (el.innerText || el.textContent || "").trim().slice(0, 400);
		const html = (el.outerHTML || "").slice(0, 1200);
		return {
			url: location.href,
			tag,
			...(id ? { id } : {}),
			classes,
			selector: parts.join(" > "),
			...(text ? { text } : {}),
			...(html ? { html } : {}),
			attrs,
			styles,
			rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
		};
	}, pt);
}`;

/**
 * The door for the owner's own window. A small server on the loopback that answers the daemon
 * and nobody else: it writes where it listens and the word to say into `file`, which lies in
 * pine's home where no agent reads, and whoever does not say the word gets nothing. The browser
 * itself cannot come here either: its guard refuses the loopback.
 */
export async function startViewDoor(
	view: BrowserView,
	file: string,
	extra?: { token?: string; mcpPort?: number },
): Promise<{ port: number; token: string; close(): void }> {
	const token = extra?.token && /^[0-9a-f]{64}$/.test(extra.token) ? extra.token : crypto.randomBytes(32).toString("hex");
	const allowed = (said: string | undefined) => {
		const [a, b] = [Buffer.from(said ?? ""), Buffer.from(`Bearer ${token}`)];
		return a.length === b.length && crypto.timingSafeEqual(a, b);
	};
	const body = (req: http.IncomingMessage) =>
		new Promise<any>((resolve, reject) => {
			let text = "";
			const limit = 200_000;
			req.setEncoding("utf8");
			req.on("data", (chunk) => {
				if (text.length > limit) return;
				text += chunk;
				if (text.length > limit) reject(new Error("too long"));
			});
			req.on("end", () => {
				if (text.length > limit) return;
				try {
					resolve(JSON.parse(text || "{}"));
				} catch (e) {
					reject(e);
				}
			});
			req.on("error", reject);
		});
	const server = http.createServer(async (req, res) => {
		const json = (value: unknown, status = 200) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value));
		// A page in some browser never gets here with the word; one that tries says where it comes from.
		if (!allowed(req.headers.authorization) || req.headers.origin !== undefined) return json({ error: "not for you" }, 401);
		try {
			const at = `${req.method} ${(req.url ?? "").split("?")[0]}`;
			if (at === "GET /state") return json(await view.state());
			if (at === "GET /frame") {
				const picture = await view.frame();
				return picture ? res.writeHead(200, { "content-type": "image/jpeg", "cache-control": "no-store" }).end(picture) : res.writeHead(204).end();
			}
			if (at === "POST /input") return json(await view.input((await body(req)).ops));
			if (at === "POST /open") return json(await view.open((await body(req)).url));
			if (at === "POST /inspect") {
				const b = await body(req);
				return json({ element: (await view.inspect?.(b.x, b.y)) ?? null });
			}
			if (at === "POST /embed") return view.embed((await body(req)).on === true), json({ ok: true });
			json({ error: "not found" }, 404);
		} catch (e) {
			json({ error: e instanceof Error ? e.message : String(e) }, 400);
		}
	});
	const port = await listen(server);
	const tmp = `${file}.${process.pid}.tmp`;
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		// Whole or not at all: the daemon may be reading at this moment.
		fs.writeFileSync(tmp, JSON.stringify({ port, token, pid: process.pid, ...(extra?.mcpPort ? { mcpPort: extra.mcpPort } : {}) }), { mode: 0o600 });
		fs.renameSync(tmp, file);
	} catch (e) {
		server.close();
		server.closeAllConnections();
		fs.rmSync(tmp, { force: true });
		throw e;
	}
	return {
		port,
		token,
		close: () => {
			server.close();
			server.closeAllConnections();
			try {
				// A replacement browser may already have published its own door.
				if (JSON.parse(fs.readFileSync(file, "utf8")).token === token) fs.rmSync(file, { force: true });
			} catch {}
		},
	};
}

/**
 * Single-use loopback handoff door for a pre-prompt draft browser. Accepts one client that
 * authenticates with `token` on line 1 (JSON `{"auth":"<hex>"}`), then bridges newline-delimited
 * MCP JSON-RPC traffic to the already-running browser relay. Rejects HTTP/unauthenticated traffic.
 */
export async function startMcpDoor(
	token: string,
	onLine: (line: string) => void,
	onAttach: (send: (msg: unknown) => void) => void,
	onDetach: () => void,
): Promise<{ port: number; close(): void }> {
	let adopted = false;
	let attached: net.Socket | undefined;
	const expected = Buffer.from(token);
	const server = net.createServer((socket) => {
		if (adopted) {
			socket.destroy();
			return;
		}
		socket.setEncoding("utf8");
		let authed = false;
		let buf = "";
		const authTimer = setTimeout(() => {
			if (!authed) socket.destroy();
		}, 5000);
		authTimer.unref?.();
		const done = () => {
			clearTimeout(authTimer);
			if (attached === socket) {
				attached = undefined;
				onDetach();
			}
		};
		socket.on("error", () => {});
		socket.on("close", done);
		socket.on("data", (chunk: string) => {
			buf += chunk;
			while (true) {
				const nl = buf.indexOf("\n");
				if (nl < 0) {
					if (!authed && buf.length > 256) socket.destroy();
					return;
				}
				const line = buf.slice(0, nl).replace(/\r$/, "");
				buf = buf.slice(nl + 1);
				if (!authed) {
					if (adopted || line.length > 256) {
						socket.destroy();
						return;
					}
					let parsed: { auth?: unknown };
					try {
						parsed = JSON.parse(line);
					} catch {
						socket.destroy();
						return;
					}
					const said = typeof parsed?.auth === "string" ? Buffer.from(parsed.auth) : undefined;
					if (!said || said.length !== expected.length || !crypto.timingSafeEqual(said, expected)) {
						socket.destroy();
						return;
					}
					authed = true;
					adopted = true;
					attached = socket;
					clearTimeout(authTimer);
					// Single-use handoff: stop accepting any further connections once adopted.
					server.close();
					socket.write('{"ok":true}\n');
					onAttach((msg) => {
						if (!socket.destroyed && socket.writable) socket.write(`${JSON.stringify(msg)}\n`);
					});
					continue;
				}
				onLine(line);
			}
		});
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
	const port = (server.address() as net.AddressInfo).port;
	return {
		port,
		close: () => {
			if (attached) {
				const s = attached;
				attached = undefined;
				s.destroy();
			}
			server.close();
		},
	};
}

/**
 * Connect to a standby draft browser's `startMcpDoor` and bridge stdio <-> socket.
 * Returns `false` without consuming `process.stdin` if the door is missing or unreachable
 * so the caller can fall back cleanly to launching a fresh browser.
 */
async function tryAttach(attachFile: string): Promise<boolean> {
	let mcpPort: number;
	let token: string;
	try {
		const said = JSON.parse(fs.readFileSync(attachFile, "utf8"));
		if (!Number.isInteger(said?.mcpPort) || said.mcpPort < 1 || said.mcpPort > 65535 || typeof said?.token !== "string" || !/^[0-9a-f]{64}$/.test(said.token)) {
			return false;
		}
		mcpPort = said.mcpPort;
		token = said.token;
	} catch {
		return false;
	}
	return new Promise<boolean>((resolve) => {
		let settled = false;
		let buf = Buffer.alloc(0);
		const socket = net.createConnection({ host: "127.0.0.1", port: mcpPort });
		const timer = setTimeout(() => fail(), 3000);
		timer.unref?.();
		const fail = () => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			socket.destroy();
			resolve(false);
		};
		const onHandshakeData = (chunk: Buffer) => {
			buf = Buffer.concat([buf, chunk]);
			const nl = buf.indexOf(0x0a);
			if (nl < 0) {
				if (buf.length > 256) fail();
				return;
			}
			const first = buf.subarray(0, nl).toString("utf8").trim();
			const rest = buf.subarray(nl + 1);
			let ack: { ok?: unknown };
			try {
				ack = JSON.parse(first);
			} catch {
				return fail();
			}
			if (ack?.ok !== true) return fail();
			settled = true;
			clearTimeout(timer);
			socket.off("data", onHandshakeData);
			socket.off("error", fail);
			socket.off("close", fail);
			const end = () => {
				socket.destroy();
				process.exit(0);
			};
			socket.on("error", end);
			socket.on("close", end);
			process.stdout.on("error", end);
			process.on("SIGTERM", end);
			process.on("SIGINT", end);
			if (rest.length > 0) process.stdout.write(rest);
			socket.pipe(process.stdout);
			process.stdin.pipe(socket);
			process.stdin.on("end", () => socket.end());
			process.stdin.on("close", () => socket.end());
			resolve(true);
		};
		socket.on("error", fail);
		socket.on("close", fail);
		socket.on("data", onHandshakeData);
		socket.once("connect", () => {
			socket.write(`${JSON.stringify({ auth: token })}\n`);
		});
	});
}

export interface BrowserServer {
	/** Starts Playwright's server, with a window or without, on the Pine app's browser at `host`, or attached to a loopback CDP endpoint `cdp`. */
	launch(headed: boolean, host?: string, cdp?: string): ChildProcess;
	/** Verify and resolve a loopback CDP target before spawning Playwright against it. */
	probeCdp?(target: CdpTarget): Promise<{ endpoint: string; label: string }>;
	/** One message for the client. */
	send(msg: unknown): void;
	/** A folder the browser may write into; a login is kept there for the moment of a restart. */
	scratch: string;
	/** What the guard refused, newest last. */
	refused: string[];
	/** Playwright's server ended by itself. */
	ended(): void;
	/** How many pixels a browser without a window draws for one point of a page (VIEW_SCALE where the owner's window may show it). Default 1. */
	scale?: number;
	/** Where the Pine app's own browser is now, if it is there (hostFile, and it answers); looked at again and again. */
	host?(): Promise<string | undefined>;
	/** Where the owner's own browser is now, if it runs with pine's extension (chromeFile, and its host answers). */
	chrome?(): Promise<string | undefined>;
	/** Initial host already known at startup, so the first Playwright server starts directly against it without a restart. */
	initialHost?: string;
	/** Whether `initialHost` is the owner's own browser (`chrome`) rather than the Pine app's browser. */
	initialChrome?: boolean;
	/** Fast owner-initiated navigation directly on a tab of the Pine app's browser host (returns false to fall back to browser_navigate). */
	openInHost?(host: string, index: number, url: string): Promise<boolean>;
	/** Tells the owner's own browser at `host` that the agent is done there: the tabs pine opened are closed, the owner's stay. */
	bye?(host: string): Promise<void>;
	/** Tabs currently attached in the owner's own browser for this room (read-only, never creates a tab). */
	chromeTabs?(host: string): Promise<Array<{ title: string; url: string }> | undefined>;
	/** Tells the owner's own browser host whether the next created tab should open in a new foreground window. */
	chromeNewWindow?(host: string, on: boolean): Promise<void>;
	/** Optional cache file and key for Playwright's `tools/list` so idle sessions never spawn `@playwright/mcp` until a browser tool is called. */
	toolsCache?: ToolsCache;
}

export interface ToolsCache {
	file: string;
	key: string;
}

const isToolList = (v: unknown): v is any[] => Array.isArray(v) && v.length > 0 && v.every((t: any) => t && typeof t.name === "string");

function readToolsCacheMap(file: string): Record<string, any[]> {
	try {
		if (!fs.lstatSync(file).isFile()) return Object.create(null);
		const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
		const raw = parsed && typeof parsed === "object" && parsed.entries && typeof parsed.entries === "object" && !Array.isArray(parsed.entries) ? parsed.entries : undefined;
		const entries: Record<string, any[]> = Object.create(null);
		if (!raw) return entries;
		for (const [k, v] of Object.entries(raw)) {
			if (isToolList(v)) entries[k] = v;
		}
		return entries;
	} catch {
		return Object.create(null);
	}
}

export function readToolsCache(cache: ToolsCache | undefined): any[] | undefined {
	if (!cache) return undefined;
	const entries = readToolsCacheMap(cache.file);
	return Object.hasOwn(entries, cache.key) ? entries[cache.key] : undefined;
}

export function writeToolsCache(cache: ToolsCache | undefined, tools: any[]): void {
	if (!cache || !isToolList(tools)) return;
	let tmp: string | undefined;
	try {
		fs.mkdirSync(path.dirname(cache.file), { recursive: true, mode: 0o700 });
		try {
			if (fs.lstatSync(cache.file).isSymbolicLink()) return;
		} catch {}
		const entries = readToolsCacheMap(cache.file);
		delete entries[cache.key];
		entries[cache.key] = tools;
		const keys = Object.keys(entries);
		for (const old of keys.slice(0, Math.max(0, keys.length - 16))) delete entries[old];
		tmp = `${cache.file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
		fs.writeFileSync(tmp, JSON.stringify({ entries }), { mode: 0o600 });
		fs.renameSync(tmp, cache.file);
		tmp = undefined;
	} catch {
		if (tmp) {
			try {
				fs.rmSync(tmp, { force: true });
			} catch {}
		}
	}
}

const MCP_PROTOCOL_VERSIONS = new Set(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]);

/**
 * Pixels for one point of a page while the owner's own window may show the browser: the picture is
 * as sharp as a Retina display draws, and on any other display it is drawn smaller. The agent's own
 * screenshots stay in the page's points (Playwright's default), so its places are the same as without it.
 */
export const VIEW_SCALE = 2;

/** Plain letters, digits and signs: each is a key of the browser's own keyboard, and is typed by itself without waiting for the page. */
const KEYS = /^[\x20-\x7e]{1,40}$/;

/**
 * The conversation between pine and Playwright's server: the tool list is filtered, blocked calls
 * are refused, calls run one after another, and the browser is restarted when its window is to
 * appear or to go. Returns what takes the client's lines.
 */
export function relay(o: BrowserOptions, io: BrowserServer): { line(line: string): void; close(): void; child(): ChildProcess | undefined; view: BrowserView } {
	let headed = !!o.headed;
	/** The Pine app's own browser this one is now (io.host), while the app runs: a page in its window, which the owner uses too. */
	let hosted: string | undefined = io.initialHost;
	/** `hosted` is the owner's own browser (io.chrome), not the app's: a tab group there, with the owner's logins. */
	let inChrome = Boolean(io.initialHost && io.initialChrome);
	/** External local Electron/Chromium CDP endpoint attached via browser_attach (no guard proxy, no auto-close). */
	let cdp: { endpoint: string; label: string; key: string } | undefined;
	/** Pending owner navigation waiting for the page to commit, so polls keep showing the target URL and loading indicator. */
	let navigating: { tab: number; url: string; from?: string; until: number } | undefined;
	/** The browser is to be the owner's own whenever that one is there (the owner's setting, browser_to_chrome). */
	let wantChrome = o.chrome === true;
	/** The owner's own window shows this browser (the Pine app): browser_show opens no other. */
	let embedded = false;
	/** The owner's hand was in the browser since the agent last looked. */
	let shared = false;
	/** Whether the standalone headed window currently has the steering glow painted on it. */
	let glowShown = false;
	/** Whether the glow was masked for the in-flight screenshot and must be restored afterwards. */
	let maskedGlow = false;
	/** The address of the page that is open, to open it again after a restart. */
	let page: string | undefined;
	let restoring = false;
	/** The client's first message, said again to a browser that is started later. */
	let hello: any;
	const retired = new WeakSet<ChildProcess>();
	const own = new Map<string, { child: ChildProcess; resolve: (msg: any) => void }>();
	let ownIds = 0;
	/** The tabs as the agent last saw them, while the browser has a window. */
	let seen: Tabs | undefined;
	const listIds = new Map<unknown, ChildProcess>();
	// A browser is one page at a time: calls that a model issues in parallel are run one after another,
	// otherwise the second navigation would abort the first.
	const waiting: any[] = [];
	let inFlight: any;
	let closing = false;
	let recentExits: number[] = [];
	let child: ChildProcess | undefined;
	let childInitialized = false;
	let starting: { promise: Promise<ChildProcess>; token: { cancelled: boolean } } | undefined;

	const failOwn = (forChild: ChildProcess, message = "the browser ended") => {
		for (const entry of own.values()) {
			if (entry.child === forChild) entry.resolve({ error: { message } });
		}
		for (const [id, target] of listIds) {
			if (target !== forChild) continue;
			listIds.delete(id);
			io.send({ jsonrpc: "2.0", id, error: { code: -32603, message } });
		}
	};
	const resetState = () => {
		headed = !!o.headed;
		page = undefined;
		lastTabs = undefined;
		seen = undefined;
		shared = false;
		glowShown = false;
		maskedGlow = false;
		navigating = undefined;
	};
	const retireChild = (target = child): void => {
		if (!target) return;
		if (child === target) {
			child = undefined;
			childInitialized = false;
		}
		retired.add(target);
		failOwn(target);
		try {
			target.stdin?.end();
			target.kill();
		} catch {}
	};
	const withNewWindow = (t: any) => {
		if (t?.name !== "browser_tabs" || !(o.window === true && typeof o.chromeFile === "string")) return t;
		const schema = t.inputSchema && typeof t.inputSchema === "object" ? t.inputSchema : { type: "object", properties: {} };
		const props = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
		return {
			...t,
			inputSchema: {
				...schema,
				properties: {
					...props,
					newWindow: {
						type: "boolean",
						description: 'Pine in Chrome only, used with action "new": set true only when your owner explicitly asks to open the tab in a new or separate browser window (brought to the front).',
					},
				},
			},
		};
	};
	const filterTools = (raw: any[]) => [...raw.filter((t) => t.name !== BROWSER_INPUT.name).map(withNewWindow), BROWSER_INPUT, LOGIN_TOOL, ...WINDOW_TOOLS, ...CHROME_TOOLS, ...CDP_TOOLS].filter((t) => toolAllowed(t.name, o));
	// Never forward a caller's code or filename to Playwright's script runner. Only the
	// checked plan crosses the private IPC channel, once, for the current guarded call.
	/** The login under way, handed to Playwright's process once; and every password that went into this browser, which no answer repeats. */
	let signing: { call: any; id: number; grant?: LoginGrant; origin: string; username: string } | undefined;
	const secrets = new Set<string>();
	const clean = (msg: any) => {
		if (secrets.size) {
			for (const part of msg?.result?.content ?? []) if (typeof part?.text === "string") part.text = withoutSecrets(part.text, secrets);
			if (typeof msg?.error?.message === "string") msg.error.message = withoutSecrets(msg.error.message, secrets);
		}
		return msg;
	};
	const loginKey = o.loginDir && toolAllowed(LOGIN_TOOL.name, o) ? offerLoginKey(o.loginDir) : undefined;
	let playing: { call: any; id: number; plan?: BrowserPlan } | undefined;
	const cancelledInput = new WeakSet<object>();
	const cancelInput = (call: object) => {
		cancelledInput.add(call);
		if (playing && playing.call === call && child?.connected) {
			playing.plan = undefined;
			child.send({ id: playing.id }, () => {});
		}
	};

	const start = (): ChildProcess => {
		const c = io.launch(headed, hosted, cdp?.endpoint);
		c.on("message", (msg: any) => {
			if (child === c && c.connected && signing?.grant && signing.call === inFlight && msg?.login === signing.id) {
				const { login: _, ...refs } = loginCall(signing.call.params.arguments);
				c.send({ login: signing.id, plan: { ...refs, grant: signing.grant } }, () => {});
				return void (signing.grant = undefined);
			}
			if (child !== c || !c.connected || !playing || playing.call !== inFlight || msg?.input !== playing.id) return;
			c.send({ id: playing.id, plan: playing.plan, hosted: !!hosted }, () => {});
			playing.plan = undefined;
		});
		// A failed spawn emits error and close, but no exit. A pipe can also break during shutdown.
		c.stdin?.on("error", () => {});
		c.on("error", (e) => failOwn(c, e.message));
		c.once("close", () => {
			failOwn(c);
			if (retired.delete(c)) return;
			if (child === c) { child = undefined; childInitialized = false; playing = undefined; }
			if (closing || (!hello && !o.standby)) return io.ended();
			const now = Date.now();
			recentExits = recentExits.filter((t) => now - t < 10_000);
			recentExits.push(now);
			if (recentExits.length >= 5) return io.ended();
			// Keep this MCP server (and its view door) alive when Playwright or the app host drops:
			// clear state immediately and let the next tool call or view.open() lazily spawn a fresh child.
			const droppedCdp = cdp;
			if (droppedCdp) cdp = undefined;
			resetState();
			if (inFlight && !inFlight.job && !starting && !isWindowTool(String(inFlight.params?.name)) && !isChromeTool(String(inFlight.params?.name)) && !isCdpTool(String(inFlight.params?.name))) {
				const dropped = inFlight;
				inFlight = undefined;
				io.send({
					jsonrpc: "2.0",
					id: dropped.id,
					result: {
						content: [
							{
								type: "text",
								text: droppedCdp
									? `The attached CDP app (${droppedCdp.label}) disconnected. Returned to pine's own browser; call browser_attach again once the app is running.`
									: "The browser restarted unexpectedly. Try that step again.",
							},
						],
						isError: true,
					},
				});
			}
			next();
		});
		onLines(c.stdout!, (line) => fromBrowser(c, line));
		return c;
	};
	const write = (msg: unknown) => {
		if (child?.stdin && !child.stdin.destroyed && child.stdin.writable) child.stdin.write(`${JSON.stringify(msg)}\n`);
	};
	const boot = async (refreshHost: boolean, token?: { cancelled: boolean }): Promise<ChildProcess> => {
		if (closing || token?.cancelled) throw new Error("the browser is closing");
		if (refreshHost && !cdp && (io.host || io.chrome)) {
			const chrome = wantChrome ? await io.chrome?.().catch(() => undefined) : undefined;
			const want = chrome ?? (await io.host?.().catch(() => undefined));
			if (closing || token?.cancelled) throw new Error("the browser is closing");
			hosted = want;
			inChrome = chrome !== undefined && want !== undefined;
		}
		const c = start();
		child = c;
		childInitialized = false;
		try {
			const initParams = hello?.params ?? (o.standby ? { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "pine", version: "1.0.0" } } : undefined);
			if (initParams) {
				const init = await ask("initialize", initParams, 15_000);
				if (init?.error) throw new Error(String(init.error.message ?? "initialize failed"));
				if (closing || token?.cancelled || child !== c) throw new Error("the browser ended");
				write({ jsonrpc: "2.0", method: "notifications/initialized" });
				childInitialized = true;
			}
			return c;
		} catch (e) {
			if (!closing && child === c) retireChild(c);
			throw e;
		}
	};
	const ensureChild = (refreshHost = true): Promise<ChildProcess> => {
		if (starting) return starting.promise;
		if (child) return Promise.resolve(child);
		if (closing) return Promise.reject(new Error("the browser is closing"));
		const token = { cancelled: false };
		const promise = boot(refreshHost, token).finally(() => {
			if (starting?.promise === promise) starting = undefined;
		});
		starting = { promise, token };
		return promise;
	};

	/** A request of this server's own; the answer does not go to the client. */
	const ask = (method: string, params: unknown, ms = 30_000) =>
		new Promise<any>((resolve) => {
			const target = child;
			if (!target?.stdin || target.stdin.destroyed || !target.stdin.writable) {
				return resolve({ error: { message: "the browser is not running" } });
			}
			const id = `pine-${++ownIds}`;
			const timer = setTimeout(() => own.get(id)?.resolve({ error: { message: "the browser did not answer" } }), ms);
			own.set(id, { child: target, resolve: (msg) => (clearTimeout(timer), own.delete(id), resolve(msg)) });
			write({ jsonrpc: "2.0", id, method, params });
		});
	const textOf = (msg: any) => (msg.result?.content ?? []).filter((p: any) => p.type === "text").map((p: any) => String(p.text)).join("\n") || String(msg.error?.message ?? "");
	const call = async (name: string, args: unknown, ms = 30_000) => {
		const msg = await ask("tools/call", { name, arguments: args }, ms);
		return { ok: !msg.error && !msg.result?.isError, text: inlineFiles(textOf(msg), io.scratch) };
	};

	const forward = (msg: any) => {
		if (msg.params?.name === "browser_tabs" && msg.params.arguments && "newWindow" in msg.params.arguments) {
			const { newWindow: _drop, ...rest } = msg.params.arguments;
			msg = { jsonrpc: msg.jsonrpc, id: msg.id, method: msg.method, params: { ...msg.params, arguments: rest } };
		}
		if (msg.params?.name === "browser_press_key" && typeof msg.params.arguments?.key === "string") {
			msg.params.arguments.key = browserShortcut(msg.params.arguments.key);
		}
		if (msg.params?.name === LOGIN_TOOL.name) {
			try {
				const grant = loginKey && takeLogin(o.loginDir!, loginCall(msg.params.arguments), loginKey);
				if (!grant) throw new Error("Your owner has not allowed this login. Call browser_login again.");
				// Any program on this computer can read a page through its debugging port, the filled-in field too. The grant is used up above.
				if (cdp) throw new Error(`No login of the vault is filled in while the browser is attached to ${cdp.label}. Call browser_to_pine first, or ask your owner to sign in there.`);
				if (grant.password) secrets.add(grant.password);
				signing = { call: msg, id: ++ownIds, grant, origin: grant.origin, username: grant.username };
				const code = `async page => page.pineLogin(${signing.id})`;
				const go = () => inFlight === msg && write({ jsonrpc: "2.0", id: msg.id, method: "tools/call", params: { name: "browser_run_code_unsafe", arguments: { code, _meta: { json: true } } } });
				// In the owner's own browser the tab may have been away since the agent looked (mcp/chrome.ts, `hold`): Playwright looks again, so that the references hold.
				return void (inChrome ? call("browser_snapshot", {}, 15_000).then(go) : go());
			} catch (e) {
				return answered({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: (e as Error).message }], isError: true } }, msg);
			}
		}
		if (UPLOAD_TOOLS.includes(String(msg.params?.name)) && Array.isArray(msg.params?.arguments?.paths) && msg.params.arguments.paths.length > 0) {
			try {
				const { staged } = stageUploads(msg.params.arguments.paths, io.scratch, ++ownIds);
				return write({ jsonrpc: msg.jsonrpc, id: msg.id, method: msg.method, params: { ...msg.params, arguments: { ...msg.params.arguments, paths: staged } } });
			} catch (e) {
				return answered({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: (e as Error).message }], isError: true } }, msg);
			}
		}
		if (msg.params?.name !== BROWSER_INPUT.name) return write(msg);
		try {
			if (cancelledInput.has(msg)) throw new Error("Browser input cancelled.");
			const plan = browserPlan(msg.params.arguments, (name) => toolAllowed(name, o), o.images !== false);
			playing = { call: msg, id: ++ownIds, plan };
			const code = `async page => page.pineInput(${playing.id})`;
			write({ jsonrpc: "2.0", id: msg.id, method: "tools/call", params: { name: "browser_run_code_unsafe", arguments: { code, _meta: { json: true } } } });
		} catch (e) {
			answered({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: (e as Error).message }], isError: true } }, msg);
		}
	};

	/** The tabs as last observed: returned immediately by view.state() while another call is in flight. */
	let lastTabs: Tabs | undefined;
	/** The tabs as they are: their addresses in order, and which one the agent works in. */
	const tabsNow = async (ms = 30_000): Promise<Tabs | undefined> => {
		const r = await call("browser_tabs", { action: "list" }, ms);
		const tabs = r.ok ? readTabs(r.text) : undefined;
		if (tabs) lastTabs = tabs;
		return tabs;
	};
	const paintGlow = async (ms: number | null, mask: boolean | null) => {
		if (ms && ms > 0) glowShown = true;
		await ask("tools/call", { name: "browser_run_code_unsafe", arguments: { code: AGENT_GLOW.replace("__GLOW__", () => literal({ ms, mask })) } }, 5000).catch(() => {});
	};
	/** Read-only snapshot of tabs currently open in Pine in Chrome (never calls Playwright's ensureTab). */
	const chromeLive = async (): Promise<Array<{ title: string; url: string }> | undefined> => (inChrome && hosted && io.chromeTabs ? io.chromeTabs(hosted).catch(() => undefined) : undefined);

	/**
	 * With a window, the owner uses the same browser. Before a call of the agent's, look whether
	 * the tabs are still as the agent last saw them. If not, the agent is moved to the tab that
	 * changed, and a call that would act is not carried out: the agent gets the page as it is now
	 * instead, so it never leaves or changes a page it has not seen.
	 */
	const guarded = async (msg: any) => {
		const startedChild = child;
		try {
			const toolName = String(msg.params?.name ?? "");
			const wantsNewWindow = toolName === "browser_tabs" && msg.params?.arguments?.action === "new" && msg.params?.arguments?.newWindow === true;
			const armAndForward = async (payload: any) => {
				if (wantsNewWindow && inChrome && hosted) {
					const targetHost = hosted;
					await io.chromeNewWindow?.(targetHost, true).catch(() => {});
					if (inFlight !== msg || child !== startedChild) {
						void io.chromeNewWindow?.(targetHost, false).catch(() => {});
						return;
					}
					msg.armedNewWindow = targetHost;
				}
				forward(payload);
			};
			// If the owner already closed the Chrome tab group, clear local state before calling
			// browser_tabs(list) — Playwright's ensureTab() would otherwise recreate an about:blank tab group.
			const liveChrome = await chromeLive();
			if (inFlight !== msg || child !== startedChild) return;
			if (liveChrome !== undefined && liveChrome.length === 0) {
				resetState();
				if (toolName === "browser_close" || (toolName === "browser_tabs" && (msg.params?.arguments?.action === "close" || msg.params?.arguments?.action === "list"))) {
					if (!waiting.length) retireChild();
					if (hosted && msg.params?.arguments?.action !== "list") void io.bye?.(hosted).catch(() => {});
					return answered({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: toolName === "browser_close" ? "No open page." : "No open tabs." }] } }, msg);
				}
				return void (await armAndForward(msg));
			}
			// Never block browser_close on owner-tab changes.
			if (toolName === "browser_close") return void forward(msg);
			const now = seen ? await tabsNow(10_000) : undefined;
			if (inFlight !== msg || child !== startedChild) return;
			const front = now && seen ? changedTab(seen, now) : undefined;
			const dispatch = async (payload: any) => {
				if (headed && !hosted) {
					if (isBrowserSteering(msg.params) && page !== undefined && msg.params?.name !== "browser_navigate") await paintGlow(GLOW_MS, null);
					else if (msg.params?.name === "browser_take_screenshot" && glowShown) {
						await paintGlow(null, true);
						maskedGlow = true;
					}
				}
				if (inFlight !== msg || child !== startedChild) return;
				await armAndForward(payload);
			};
			if (!now || front === undefined) return void (await dispatch(msg));
			if (front !== now.current) await call("browser_tabs", { action: "select", index: front }, 10_000);
			if (inFlight !== msg || child !== startedChild) return;
			const tab = now.tabs[front];
			const where = `${tab.title || "a page"} (${tab.url})`;
			if (looksOnly(msg.params)) {
				// The note is this server's own and stays here: Playwright's server answers only a message
				// that is exactly a request, and one with a field more it drops without a word.
				msg.notice = `The browser has changed since you last looked (your owner uses this window too). You are now on: ${where}.`;
				return void (await dispatch({ jsonrpc: msg.jsonrpc, id: msg.id, method: msg.method, params: msg.params }));
			}
			const snap = await call("browser_snapshot", {}, 15_000);
			if (inFlight !== msg || child !== startedChild) return;
			seen = await tabsNow(10_000);
			if (inFlight !== msg || child !== startedChild) return;
			answered(
				{
					jsonrpc: "2.0",
					id: msg.id,
					result: {
						content: [
							{
								type: "text",
								text: `Not done: the browser is not where you left it. Your owner uses the same window and has probably opened this page: ${where}.\nIf what your owner asked for can be done on this page or this site, do it here. For anything else open a new tab (browser_tabs with action "new") instead of leaving their page. This is the page now:\n\n${snap.text}`,
							},
						],
					},
				},
				msg,
			);
		} catch (e) {
			answered({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true } }, msg);
		}
	};
	/**
	 * In the owner's own browser, an agent that has no page yet (or closed its own) starts in a tab of its own:
	 * Playwright would take a tab that is there, and the page the owner handed over in it would be lost.
	 */
	const ownTab = async (): Promise<void> => {
		const tabs = await tabsNow(10_000).catch(() => undefined);
		if (!tabs?.tabs.some((t) => t.url && t.url !== "about:blank")) return;
		await call("browser_tabs", { action: "new" }, 20_000);
		if (seen) seen = await tabsNow(10_000);
	};
	const next = () => {
		if (inFlight !== undefined || !waiting.length) return;
		// A picture is taken beside the calls (view.frame). One that may end the page or the browser waits for it:
		// a picture taken after the browser closed would open it again.
		if (framing && ends(waiting[0])) return void framing.finally(next);
		inFlight = waiting.shift();
		if (inFlight.job) return void inFlight.job();
		if (isWindowTool(String(inFlight.params?.name))) return void turn(inFlight);
		if (isChromeTool(String(inFlight.params?.name))) return void place(inFlight);
		if (isCdpTool(String(inFlight.params?.name))) return void attach(inFlight);
		const current = inFlight;
		if (cdp && current.params?.name === "browser_close") {
			const was = cdp.label;
			cdp = undefined;
			resetState();
			retireChild();
			return void answered({ jsonrpc: "2.0", id: current.id, result: { content: [{ type: "text", text: `Detached from ${was} (left running) and returned to pine's own browser.` }] } }, current);
		}
		if (!child && !starting && current.params?.name === "browser_close") {
			if (inChrome && hosted) void io.bye?.(hosted).catch(() => {});
			return void answered({ jsonrpc: "2.0", id: current.id, result: { content: [{ type: "text", text: "No open page." }] } }, current);
		}
		const run = () => {
			if (inFlight !== current) return;
			if (inChrome && page === undefined && current.params?.name === "browser_navigate") {
				return void ownTab().catch(() => {}).then(() => (inFlight === current ? guarded(current) : undefined));
			}
			if (headed || hosted || shared || cdp) return void guarded(current);
			forward(current);
		};
		if (!child || starting) {
			return void ensureChild()
				.then(run)
				.catch((e) => answered({ jsonrpc: "2.0", id: current.id, result: { content: [{ type: "text", text: `The browser could not start: ${e instanceof Error ? e.message : String(e)}` }], isError: true } }, current));
		}
		run();
	};
	/** The local addresses a page reached for by itself and was refused, that the agent has not been told yet: each once, a few at a time. */
	const told = new Set<string>();
	const unsaid = (): string[] => {
		const fresh: string[] = [];
		for (const line of io.refused) {
			const what = line.match(/^(.*?): \S+ (?:is a (?:local name|private address)|resolves to a private address)/)?.[1];
			if (!what) continue;
			let address = what;
			try {
				if (/^https?:\/\//i.test(what)) address = new URL(what).host;
			} catch {
				continue;
			}
			// A host and a port, and nothing else of what the page wrote.
			if (!/^[A-Za-z0-9.\-:[\]]{1,80}$/.test(address) || told.has(address)) continue;
			told.add(address);
			if (fresh.length < 3) fresh.push(address);
		}
		return fresh;
	};
	/** A call of the agent's that may close a tab or the browser, or start the browser anew. */
	const ends = (msg: any) => !msg.job && (isWindowTool(String(msg.params?.name)) || isChromeTool(String(msg.params?.name)) || isCdpTool(String(msg.params?.name)) || ["browser_close", "browser_tabs"].includes(String(msg.params?.name)));
	let framing: Promise<Buffer | undefined> | undefined;
	/** Something this server does itself (what the owner did, where the browser is): it waits its turn like a call of the agent's. */
	const between = <T>(job: () => Promise<T>): Promise<T> =>
		new Promise<T>((resolve, reject) => {
			waiting.push({
				job: () =>
					job().then(
						(v) => ((inFlight = undefined), resolve(v), next()),
						(e) => ((inFlight = undefined), reject(e), next()),
					),
			});
			next();
		});
	const answered = (msg: unknown, expected?: any) => {
		if (expected !== undefined && inFlight !== expected) return;
		if (inFlight?.armedNewWindow) void io.chromeNewWindow?.(inFlight.armedNewWindow, false).catch(() => {});
		io.send(clean(msg));
		inFlight = undefined;
		next();
	};

	/** Ends the browser and starts it again, with a window or without, as the app's (`host`), or attached to a loopback CDP app (`nextCdp`). */
	const restart = async (window: boolean, host: string | undefined, nextCdp?: { endpoint: string; label: string; key: string }) => {
		const old = child;
		const leavingCdp = cdp !== undefined;
		if (old) {
			const gone = new Promise<void>((r) => {
				if (old.exitCode !== null || old.signalCode !== null) return r();
				old.once("exit", () => r());
			});
			retired.add(old);
			// Never send browser_close to an external CDP app: retiring the child closes only our CDP socket and leaves the target app untouched.
			if (!leavingCdp) await ask("tools/call", { name: "browser_close", arguments: {} }, 5000);
			if (child === old) child = undefined;
			failOwn(old);
			try {
				old.stdin?.end();
				old.kill();
			} catch {}
			await gone;
		}
		headed = window;
		hosted = host;
		cdp = nextCdp;
		glowShown = false;
		maskedGlow = false;
		navigating = undefined;
		await boot(false);
	};

	/** browser_show and browser_hide. The login goes along in a file that exists only for the restart. */
	const turn = async (msg: any) => {
		const show = msg.params.name === "browser_show";
		const say = (text: string, isError = false) => answered({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) } }, msg);
		if (cdp) {
			return say(
				show
					? `The browser is attached over CDP to ${cdp.label} (${cdp.key}), not a pine browser window. Your owner can view it in that app's own window or in Pine's Browser panel. Call browser_to_pine to detach.`
					: `The browser is attached over CDP to ${cdp.label} (${cdp.key}), not a pine window. Call browser_to_pine to detach and return to pine's own browser.`,
			);
		}
		// The browser is a tab group in the owner's own browser: that is where they see it.
		if (inChrome) {
			if (!show) return say("The browser has no window of pine's. It is a tab group in your owner's own browser; browser_to_pine moves it back to pine's own browser.");
			const tabs = page === undefined ? undefined : await tabsNow();
			if (tabs?.tabs.length) await call("browser_tabs", { action: "select", index: tabs.current });
			seen = tabs ? await tabsNow() : seen;
			shared = true;
			return say(`Your owner sees the browser in their own browser, in the tab group named pine, and uses it there too. Tell them to look there. What they ask you to find or do on the web, do on the page they are on; look at it first (browser_snapshot), because they may have changed it. When they have to do something themselves, wait until they say they are done.${page === undefined ? " No page is open yet: open the one they are to see." : ""}`);
		}
		// The app shows the browser beside the conversation, or the browser is the app's own.
		const inApp = embedded || hosted !== undefined;
		if (headed === show) return say(show ? "The browser is already a window on your owner's screen." : inApp ? "The browser has no separate window. Your owner sees it in the Pine app, at the right of this conversation's window." : "The browser has no window.");
		// The owner's own window shows the browser already: nothing is started anew, and no second window opens.
		if (show && inApp) {
			if (page !== undefined) seen ??= await tabsNow();
			shared = true;
			return say(
				`Your owner sees the browser in the Pine app, in the browser at the right of this conversation's window, and uses it there too: they open pages in it, log in, solve a captcha, confirm something. Tell them to look there. From now on, what they ask you to find or do on the web, do on the page they are on; look at it first (browser_snapshot), because they may have changed it. When they have to do something themselves, wait until they say they are done.${page === undefined ? " No page is open yet: open the one they are to see." : ""}`,
			);
		}
		const at = page;
		const state = path.join(io.scratch, `state-${process.pid}-${Date.now()}.json`);
		try {
			const kept = at !== undefined && (await call("browser_storage_state", { filename: state })).ok;
			const open = async (window: boolean) => {
				await restart(window, hosted);
				if (kept) await call("browser_set_storage_state", { filename: state });
				// A browser that was not told to open anything has no window yet.
				return call("browser_navigate", { url: at ?? "about:blank" });
			};
			let now = await open(show);
			if (show && !now.ok) {
				const why = now.text.split("\n").find((l) => /error/i.test(l) && l.trim().length > 12) ?? now.text.split("\n")[0] ?? "";
				now = await open(false);
				return say(`A window could not be opened on this computer (${why.trim().slice(0, 200)}). The browser carries on without one. If pine runs on a machine without a screen, there is no window to show.\n\n${now.text}`, true);
			}
			seen = show ? await tabsNow() : undefined;
			say(
				`${show ? "The browser is now a window on your owner's screen, and they use it too: they open pages in it, log in, solve a captcha, confirm something. Tell them it is open. From now on, what they ask you to find or do on the web, do in this window, on the page they are on; look at it first (browser_snapshot), because they may have changed it. When they have to do something themselves, wait until they say they are done. browser_hide closes the window and keeps the logins." : "The window is closed. The browser carries on without one, with the same logins."}\n\n${now.text}`,
			);
		} catch (e) {
			say(`The browser could not be ${show ? "shown" : "hidden"}: ${e instanceof Error ? e.message : String(e)}`, true);
		} finally {
			fs.rmSync(state, { force: true });
		}
	};

	const fromBrowser = (from: ChildProcess, line: string) => {
		if (!line.trim()) return;
		let msg: any;
		try {
			msg = JSON.parse(line);
		} catch {
			return;
		}
		const mine = typeof msg.id === "string" ? own.get(msg.id) : undefined;
		if (from !== child) return; // the last words of a browser that was replaced
		const current = inFlight !== undefined && msg.id !== undefined && msg.id === inFlight.id ? inFlight : undefined;
		// Only accept Playwright's structured ### Page header, never raw page output from console/find tools.
		const toolName = current?.params?.name;
		if (current && !mine && toolName === LOGIN_TOOL.name && signing?.call === current) {
			const { origin, username } = signing!;
			const both = Boolean(current.params.arguments?.password);
			signing = undefined;
			let text = both ? `Filled in the login of ${username || "your owner"} on ${origin} and sent the form.` : `Filled in the username ${username} on ${origin} and sent the form. When the password is asked for, call browser_login with that field.`;
			let failed = false;
			try {
				const response = JSON.parse(textOf(msg));
				if (msg.result?.isError || response.error) ((failed = true), (text = String(response.error || "The login failed.")));
				else if (/kept/.test(String(response.result))) text += " The page is still showing the form, so the login may have been refused. The password field was emptied.";
			} catch {
				((failed = true), (text = "Playwright didn't confirm the login. Look at the page before retrying."));
			}
			if (!failed) text += " Look at the page (browser_snapshot). A code, a captcha or a passkey is your owner's to give (browser_show). Do not try a refused login again.";
			msg = { jsonrpc: "2.0", id: current.id, result: { content: [{ type: "text", text }], ...(failed ? { isError: true } : {}) } };
		}
		if (current && !mine && toolName === BROWSER_INPUT.name) {
			playing = undefined;
			try {
				const response = JSON.parse(textOf(msg));
				if (msg.result?.isError || response.error) throw new Error(response.error || "The input stopped. Check the page before retrying.");
				const { captures, scale } = JSON.parse(response.result);
				const content: any[] = [{ type: "text", text: `Input sent. Page scale: ${Number(scale).toFixed(2)}×. Check the result before the next edit.` }];
				if (o.images !== false) for (const data of captures) content.push({ type: "image", mimeType: "image/jpeg", data });
				if (response.page) content.push({ type: "text", text: `### Page\n${response.page}` });
				msg.result = { content };
			} catch (error) {
				const text = error instanceof SyntaxError ? "Playwright didn't confirm the input. Check the page before retrying." : (error as Error).message;
				msg = { jsonrpc: "2.0", id: current.id, result: { content: [{ type: "text", text }], isError: true } };
			}
		}
		if (!restoring && toolName !== "browser_console_messages" && toolName !== "browser_find") {
			for (const part of msg.result?.content ?? []) {
				if (part.type !== "text" || typeof part.text !== "string") continue;
				const url = part.text.match(/^### Page\r?\n- Page URL: (\S+)/m)?.[1];
				if (url) page = url === "about:blank" ? undefined : url;
			}
		}
		if (mine) return mine.resolve(msg);
		if (listIds.delete(msg.id) && Array.isArray(msg.result?.tools)) msg.result.tools = filterTools(msg.result.tools);
		// In the owner's own browser Chrome may take a tab from pine for a moment (mcp/chrome.ts, `hold`). The page is the same after it
		// and its elements keep their references, but Playwright has to look once to know them again. Nothing was done yet: once more.
		if (inChrome && current && msg.result?.isError && !current.again && /Ref \S+ not found in the current page snapshot/.test(textOf(msg))) {
			current.again = true;
			return void call("browser_snapshot", {}, 15_000).then(() => {
				if (inFlight !== current || from !== child) return;
				// Files go in as copies that Playwright may read: forward makes them.
				if (UPLOAD_TOOLS.includes(String(current.params?.name))) return forward(current);
				write({ jsonrpc: current.jsonrpc, id: current.id, method: current.method, params: current.params });
			});
		}
		// A page that is still loading its fonts makes a screenshot give up after five seconds. Once more does it.
		if (current?.params?.name === "browser_take_screenshot" && msg.result?.isError && !current.again && /Timeout/.test(textOf(msg))) {
			current.again = true;
			return void write({ jsonrpc: current.jsonrpc, id: current.id, method: current.method, params: current.params });
		}
		const closed = current?.params?.name === "browser_close" && !msg.result?.isError;
		if (closed) ((page = undefined), (lastTabs = undefined), (glowShown = false), (maskedGlow = false), (navigating = undefined));
		else if (current) navigating = undefined;
		if (closed && inChrome && hosted) void io.bye?.(hosted).catch(() => {});
		for (const part of msg.result?.content ?? []) if (part.type === "text" && typeof part.text === "string") part.text = collectDownloads(inlineFiles(part.text, io.scratch), io.scratch, o.downloadDir);
		if (current && inChrome && msg.result?.isError && Array.isArray(msg.result.content) && /page, context or browser has been closed/.test(textOf(msg))) {
			msg.result.content.push({ type: "text", text: "pine: that tab is not yours any more: it was closed, or another extension of your owner's opened a panel in it (such as a password manager asking to save a login) and you go on in a copy of it. Look at the page (browser_snapshot) before you do the step again: it may have been done." });
		}
		if (msg.result?.content && io.refused.length && msg.result.isError) msg.result.content.push({ type: "text", text: `pine: the browser was refused ${io.refused.at(-1)}` });
		// What a page reached for by itself and did not get, the agent would otherwise only meet as an
		// error of the page's own ("Establishing a tunnel via proxy server failed") and take for something else.
		const reached = current && Array.isArray(msg.result?.content) ? unsaid() : [];
		if (reached.length && !msg.result.isError) {
			msg.result.content.push({
				type: "text",
				text: `pine: the page reached for ${reached.map((a) => `"${a}"`).join(", ")} and the browser's guard refused it: that is on this computer or your owner's network, and nobody allowed it. A yes is for one host and one port, so a page on localhost:3000 does not reach localhost:3001 by it. In the page this shows as a failed request, or for a WebSocket as "Establishing a tunnel via proxy server failed".${o.localFile ? " Serve everything the page needs from the address that is allowed, or open the other address once with browser_navigate so that your owner is asked." : ""}`,
			});
		}
		if (current?.notice && Array.isArray(msg.result?.content)) msg.result.content.unshift({ type: "text", text: current.notice });
		if (!current) return io.send(clean(msg));
		// What the tabs are after the agent's own call is what it has seen. (A closed browser is not asked: asking would open it again.)
		// Without a window the agent has now seen what the owner's hand left: nothing is compared again until it moves.
		// The file chooser is cancelled below first: Playwright blocks the next call until it is handled.
		if (((!headed && !hosted) || closed) && (closed || toolAllowed("browser_file_upload", o))) {
			seen = undefined;
			shared = false;
			if (closed && !waiting.length) retireChild();
			return answered(msg, current);
		}
		const after = async () => {
			// Playwright blocks the next call until the chooser is handled. When the agent cannot
			// use the upload tool, cancel it here, with no paths, before releasing the queue.
			if (!closed && !toolAllowed("browser_file_upload", o)) {
				const chooser = /^### Modal state\r?\n- \[File chooser\]: can be handled by browser_file_upload\r?$/m;
				const part = msg.result?.content?.find((p: any) => p.type === "text" && chooser.test(p.text));
				if (part) {
					const cancelled = await ask("tools/call", { name: "browser_file_upload", arguments: {} }, 5000);
					if (!cancelled.error && !cancelled.result?.isError) {
						part.text = part.text.replace(chooser, "pine: file uploads are unavailable here. The file chooser was cancelled. No file was selected.");
					}
				}
			}
			// A closed browser is not asked: asking would open it again.
			if ((!headed && !hosted && !cdp) || closed) {
				seen = undefined;
				shared = false;
				if (closed && !waiting.length) retireChild();
				return;
			}
			// If the last Chrome tab was just closed (by browser_tabs close or by the owner),
			// do not call tabsNow() — Playwright's ensureTab() would immediately recreate the tab group.
			if (inChrome) {
				const liveChrome = await chromeLive();
				if (liveChrome !== undefined && liveChrome.length === 0) {
					resetState();
					if (!waiting.length) retireChild();
					return;
				}
			}
			const tabs = await tabsNow(10_000);
			if (headed && !hosted) {
				if (maskedGlow) ((maskedGlow = false), await paintGlow(null, false));
				else if (!msg.result?.isError && isBrowserSteering(current.params) && page !== undefined) await paintGlow(GLOW_MS, null);
			}
			// A tab that came or changed while the agent only looked was not its doing, and it was not told (the owner's
			// hand, between this server's look before the call and the call): what it has seen stays, and its next call is told.
			const unseen = looksOnly(current.params) && !current.notice && seen !== undefined && tabs !== undefined && changedTab(seen, tabs) !== undefined;
			if (!unseen) seen = tabs;
		};
		void after()
			.catch(() => {})
			.finally(() => answered(msg, current));
	};

	// ---- the owner's own window ------------------------------------------------------------------

	const pack = (tabs: Tabs | undefined, error?: string): ViewState => ({
		open: page !== undefined,
		tabs: (tabs?.tabs ?? []).map((t) => ({ title: shown(t.title, 200), url: shown(t.url, 2000) })),
		current: tabs?.current ?? 0,
		window: headed,
		scale: headed || hosted || cdp ? 1 : (io.scale ?? 1),
		...(hosted && !inChrome ? { hosted: true } : {}),
		...(inChrome ? { own: true } : {}),
		...(navigating && Date.now() < navigating.until ? { loading: true } : {}),
		...(error ? { error: shown(error, 300) } : {}),
	});
	/** Where the browser is, without waking one that has no page: asking a closed browser would open it. */
	const where = async (error?: string, followNew = false): Promise<ViewState> => {
		const prev = lastTabs;
		let tabs = page === undefined || !child ? undefined : await tabsNow(10_000);
		// A link opened in a new tab by the owner (target="_blank") does not move Playwright's active tab on its own:
		// bring the new tab to the front so the panel shows it instead of staying on the old page.
		if (followNew && prev && tabs && tabs.tabs.length > prev.tabs.length && tabs.current === prev.current) {
			await call("browser_tabs", { action: "select", index: tabs.tabs.length - 1 }, 10_000);
			tabs = (await tabsNow(10_000)) ?? tabs;
		}
		if (navigating) {
			const cur = tabs?.tabs[navigating.tab];
			const still = Date.now() < navigating.until && tabs?.current === navigating.tab && cur !== undefined && (cur.url === "about:blank" || (navigating.from !== undefined && cur.url === navigating.from));
			if (still && tabs) {
				tabs = { current: tabs.current, tabs: tabs.tabs.map((t, i) => (i === navigating!.tab ? { title: "", url: navigating!.url } : t)) };
				lastTabs = tabs;
			} else {
				navigating = undefined;
			}
		}
		if (page === undefined) lastTabs = undefined;
		const front = tabs?.tabs[tabs.current];
		if (front && front.url !== "about:blank") page = front.url;
		return pack(tabs, error);
	};
	/** Before the owner's hand moves: what the agent last saw is kept, so that its next call notices. */
	const touch = async () => {
		// (With no page open the agent saw no tab at all: one the owner opens is new to it.)
		if (!headed && !shared) seen = page === undefined ? { tabs: [], current: 0 } : await tabsNow();
		shared = true;
	};
	const failure = (msg: any) => (msg.error || msg.result?.isError ? (textOf(msg).split("\n").find((l) => l.trim() && !l.startsWith("###")) ?? "the browser did not do it").replace(/^Error: /, "") : undefined);
	const shot = `pine-view-${process.pid}.jpeg`;
	let stating: Promise<ViewState> | undefined;
	const view: BrowserView = {
		embed: (on) => void (embedded = on),
		state: () => {
			if (inChrome) {
				if (page === undefined || !child) return Promise.resolve(pack(undefined));
				if (!io.chromeTabs || !hosted) return Promise.resolve(pack(lastTabs ?? { tabs: [{ title: "", url: page }], current: 0 }));
				if (stating) return stating;
				// Never call browser_tabs(list) via Playwright for Pine in Chrome: if the owner closed the
				// tab group, Playwright's ensureTab() would recreate it immediately with about:blank.
				return (stating = chromeLive()
					.then((live) => {
						if (live !== undefined && live.length === 0) {
							if (inFlight === undefined && waiting.length === 0) {
								resetState();
								retireChild();
							}
							return pack(undefined);
						}
						return pack(live ? { tabs: live, current: Math.min(lastTabs?.current ?? 0, Math.max(0, live.length - 1)) } : lastTabs);
					})
					.finally(() => (stating = undefined)));
			}
			if (page === undefined || !child) return Promise.resolve(pack(undefined));
			if (stating) return stating;
			// Never queue periodic polls behind an in-flight call or restart, and coalesce concurrent polls into one:
			// otherwise slow navigations cause polling backlogs in waiting[] that starve the UI and agent alike.
			if (inFlight !== undefined || waiting.length > 0) return Promise.resolve(pack(lastTabs ?? { tabs: [{ title: "", url: page }], current: 0 }));
			return (stating = between(() => where(undefined, Boolean(hosted && !inChrome))).finally(() => (stating = undefined)));
		},
		// Looking takes no turn: the picture is taken while the agent or the owner's hand is busy (a click waits
		// for the page to settle), so that what they do is seen as it happens. Not beside a call that may end the
		// page; one of those that comes meanwhile waits for the picture (next).
		frame: () =>
			(framing ??= (async () => {
				// Not of the owner's own browser: they look at that page itself, and a picture taken of it several times
				// a second makes it flash in front of them (the browser lays the page out anew for each one).
				if (!child || starting || inChrome || page === undefined || (inFlight !== undefined && ends(inFlight))) return undefined;
				// In the device's pixels: the browser draws io.scale of them for a point (VIEW_SCALE). With a window,
				// in the page's points, which ViewState.scale says.
				const msg = await ask("tools/call", { name: "browser_take_screenshot", arguments: { type: "jpeg", filename: shot, scale: headed || hosted || cdp ? "css" : "device" } }, 10_000);
				// The file's path, /… or, on Windows, C:\….
				const file = failure(msg) ? undefined : textOf(msg).match(/\]\(((?:\/|[A-Za-z]:[\\/])[^)\s#]+)\)/)?.[1];
				if (!file) return undefined;
				try {
					// Only a picture this server asked for, where it asked for it.
					const real = fs.realpathSync(file);
					return real.startsWith(fs.realpathSync(io.scratch) + path.sep) && path.basename(real) === shot && fs.statSync(real).size < 20_000_000 ? fs.readFileSync(real) : undefined;
				} catch {
					return undefined;
				}
			})().finally(() => (framing = undefined))),
		input: (given) =>
			between(async () => {
				// The app's own browser and attached external CDP apps have their own window size: do not resize them from panel layout.
				const ops = cleanOps(given).filter((op) => !((hosted || cdp) && op.do === "size"));
				// In their own browser the owner's hand is on the page itself: none comes through a UI of pine's.
				if (inChrome) return pack(lastTabs);
				if (!child || page === undefined || !ops.length) return where();
				// Looking is not touching: the pointer over the page, the wheel and the size of the room leave the agent's page where it was.
				if (ops.some((op) => !["move", "wheel", "size"].includes(op.do))) await touch();
				let error: string | undefined;
				const tool = async (name: string, args: unknown, ms = 10_000) => void (error = failure(await ask("tools/call", { name, arguments: args }, ms)) ?? error);
				// In the order they were done. The wheel and the pointer move often and change no page; a click, a key
				// and plain letters are what the owner does most. They go the short way, Playwright's own tools with the
				// values cleanOps let through, which do not wait for the page to settle (half a second after each, and
				// longer while it loads): the owner sees the page answer in the pictures, and the next key is not held up.
				// The rest (a double click, a drag, Enter, other letters, going back, the size) goes together, as values
				// into code that is this server's own and fixed.
				let hand: ViewOp[] = [];
				const done = async () => {
					if (hand.length) await tool("browser_run_code_unsafe", { code: OWNER_HAND.replace("__OPS__", () => literal(hand)) }, 40_000);
					hand = [];
				};
				for (const op of ops) {
					const short = (op.do === "click" && op.count === 1) || (op.do === "key" && op.key !== "Enter") || (op.do === "text" && KEYS.test(op.text));
					if (!short && op.do !== "wheel" && op.do !== "move" && op.do !== "tab" && op.do !== "newtab" && op.do !== "closetab") {
						hand.push(op);
						continue;
					}
					await done();
					if (op.do === "click") {
						await tool("browser_mouse_move_xy", { x: op.x, y: op.y });
						await tool("browser_mouse_down", { button: op.button });
						await tool("browser_mouse_up", { button: op.button });
					} else if (op.do === "key") await tool("browser_press_key", { key: op.key });
					// (A character is a key name only alone: "+" by itself is the key "+".)
					else if (op.do === "text") for (const c of op.text) await tool("browser_press_key", { key: c });
					else if (op.do === "wheel") await tool("browser_mouse_wheel", { deltaX: op.dx, deltaY: op.dy });
					else if (op.do === "move") await tool("browser_mouse_move_xy", { x: op.x, y: op.y });
					else if (op.do === "newtab") ((navigating = undefined), await tool("browser_tabs", { action: "new" }));
					else if (op.do === "closetab" && ((await tabsNow())?.tabs.length ?? 0) <= 1) {
						// The last tab is emptied and not closed: a browser without a tab would open one again by
						// itself. The browser stays up with its logins, and there is no page any more.
						const before = error;
						navigating = undefined;
						await tool("browser_navigate", { url: "about:blank" }, 20_000);
						if (error === before) ((page = undefined), (lastTabs = undefined));
					} else ((navigating = undefined), await tool("browser_tabs", { action: op.do === "tab" ? "select" : "close", index: op.index }));
				}
				await done();
				return where(error, !ops.some((op) => op.do === "tab" || op.do === "newtab" || op.do === "closetab"));
			}),
		open: (address) =>
			between(async () => {
				const url = webAddress(address);
				if (!url) return where("That is no web address.");
				try {
					await ensureChild();
				} catch (e) {
					return pack(undefined, `The browser could not start: ${e instanceof Error ? e.message : String(e)}`);
				}
				await touch();
				// In the Pine app's hosted browser, start loading directly on the tab's WebContentsView once
				// Playwright has ensured the tab exists — skipping Playwright's 5s load wait and full ARIA snapshot.
				if (hosted && !inChrome && io.openInHost) {
					let tabs = await tabsNow(10_000);
					if (!tabs?.tabs.length) {
						await call("browser_tabs", { action: "new" }, 10_000);
						tabs = await tabsNow(10_000);
					}
					const index = tabs?.current ?? 0;
					const prevUrl = tabs?.tabs[index]?.url;
					if (tabs?.tabs.length && (await io.openInHost(hosted, index, url).catch(() => false))) {
						page = url;
						navigating = { tab: index, url, from: prevUrl && prevUrl !== url ? prevUrl : undefined, until: Date.now() + 15_000 };
						lastTabs = { current: index, tabs: tabs.tabs.map((t, i) => (i === index ? { title: "", url } : t)) };
						return pack(lastTabs);
					}
				}
				// Expose the pending page right away so the panel mounts the live browser view (or starts taking
				// frames) while Playwright navigates, instead of staying on the empty view until load settles.
				const had = page;
				const prevTabs = lastTabs;
				page = url;
				lastTabs = prevTabs?.tabs.length
					? { current: prevTabs.current, tabs: prevTabs.tabs.map((t, i) => (i === prevTabs.current ? { title: "", url } : t)) }
					: { tabs: [{ title: "", url }], current: 0 };
				navigating = { tab: lastTabs.current, url, until: Date.now() + 60_000 };
				const msg = await ask("tools/call", { name: "browser_navigate", arguments: { url } }, 60_000);
				navigating = undefined;
				const error = failure(msg);
				if (error) {
					page = had;
					lastTabs = prevTabs;
				}
				return where(error && io.refused.length ? `the browser was refused ${io.refused.at(-1)}` : error);
			}),
		inspect: (rawX, rawY) =>
			between(async () => {
				if (!child || inChrome || page === undefined) return undefined;
				const x = typeof rawX === "number" && Number.isFinite(rawX) ? Math.min(20_000, Math.max(0, Math.round(rawX))) : undefined;
				const y = typeof rawY === "number" && Number.isFinite(rawY) ? Math.min(20_000, Math.max(0, Math.round(rawY))) : undefined;
				if (x === undefined || y === undefined) return undefined;
				const msg = await ask("tools/call", { name: "browser_run_code_unsafe", arguments: { code: OWNER_INSPECT.replace("__PT__", () => literal({ x, y })) } }, 15_000);
				if (failure(msg)) return undefined;
				const out = textOf(msg);
				// Playwright MCP wraps the return value under "### Result\n<json>" (or raw JSON).
				const m = /### Result\s*\n([\s\S]*?)(?:\n### |\s*$)/.exec(out);
				const raw = (m ? m[1] : out).trim();
				try {
					const parsed = JSON.parse(raw);
					if (!parsed || typeof parsed !== "object" || typeof parsed.tag !== "string") return undefined;
					return parsed as BrowserInspectResult;
				} catch {
					return undefined;
				}
			}),
	};

	/**
	 * The browser becomes the app's own or the owner's own browser (a host), or the one this server starts when
	 * that one is gone. The page that was open is opened again there. The logins go along between pine's own
	 * browsers, where the one that is left still answers (an app that quit does not); the owner's own browser
	 * keeps its logins to itself and takes none: nothing is carried into it or out of it.
	 */
	const moveNow = async (host: string | undefined, toChrome: boolean, newWindow = false): Promise<boolean> => {
		if (!cdp && host === hosted && inChrome === (toChrome && host !== undefined) && child) return false;
		const at = cdp ? undefined : page;
		const carry = !inChrome && !cdp && !(toChrome && host !== undefined);
		const left = inChrome ? hosted : undefined;
		const state = path.join(io.scratch, `state-${process.pid}-${Date.now()}.json`);
		let openedNew = false;
		try {
			const kept = carry && at !== undefined && !failure(await ask("tools/call", { name: "browser_storage_state", arguments: { filename: state } }, 5000));
			// The replacement starts with no page. Its navigation reply arrives before its tab list.
			restoring = true;
			resetState();
			await restart(false, host, undefined);
			if (left) await io.bye?.(left).catch(() => {});
			inChrome = toChrome && host !== undefined;
			if (kept) await ask("tools/call", { name: "browser_set_storage_state", arguments: { filename: state } }, 10_000);
			// Never auto-navigate the owner's unproxied Chrome to a non-http(s) or local/private address.
			const safeAt =
				at !== undefined && /^https?:\/\//i.test(at) && !(inChrome && !o.allowPrivate && localTarget(at))
					? at
					: undefined;
			// In the owner's browser the page gets a tab of its own: the tabs that are in the group are theirs.
			if (safeAt !== undefined && inChrome) {
				if (newWindow && host) await io.chromeNewWindow?.(host, true).catch(() => {});
				try {
					await ask("tools/call", { name: "browser_tabs", arguments: { action: "new" } }, 20_000);
					openedNew = true;
				} finally {
					if (newWindow && host) await io.chromeNewWindow?.(host, false).catch(() => {});
				}
			}
			if (safeAt !== undefined && !failure(await ask("tools/call", { name: "browser_navigate", arguments: { url: safeAt } }, 60_000))) {
				// A host's browser is the owner's too: populate lastTabs/seen before flipping `open` to true.
				seen = host ? await tabsNow() : undefined;
				if (child) page = safeAt;
			}
		} finally {
			restoring = false;
			fs.rmSync(state, { force: true });
		}
		return openedNew;
	};
	/** Between two calls, like anything this server does itself. */
	const move = (host: string | undefined, toChrome: boolean) => between(() => moveNow(host, toChrome));

	/** browser_attach: connect directly to a running local Electron app or Chromium browser over loopback CDP. */
	const attach = async (msg: any) => {
		const say = (text: string, isError = false) => answered({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) } }, msg);
		const parsed = cdpTarget(msg.params?.arguments ?? {});
		if (!parsed.ok) return say(parsed.error, true);
		try {
			const probed = io.probeCdp ? await io.probeCdp(parsed.target) : { endpoint: parsed.target.url, label: parsed.target.key };
			const nextCdp = { endpoint: probed.endpoint, label: probed.label, key: parsed.target.key };
			if (cdp && cdp.endpoint === nextCdp.endpoint && child) {
				const tabs = await tabsNow(15_000).catch(() => undefined);
				if (tabs) seen = tabs;
				const list = (tabs?.tabs ?? []).map((t, i) => `- [${i}]${i === tabs?.current ? " (active)" : ""} ${shown(t.title, 120) || "a page"} (${shown(t.url, 300)})`).join("\n");
				return say(`Already attached over CDP to ${cdp.label} (${cdp.key}).${list ? `\nOpen windows/tabs:\n${list}` : ""}\nCall browser_to_pine to detach and return to pine's own browser.`);
			}
			const leftChrome = inChrome ? hosted : undefined;
			wantChrome = false;
			inChrome = false;
			resetState();
			try {
				await restart(false, undefined, nextCdp);
			} catch (e) {
				cdp = undefined;
				throw e;
			}
			if (leftChrome) await io.bye?.(leftChrome).catch(() => {});
			const tabs = await tabsNow(15_000).catch(() => undefined);
			seen = tabs;
			const front = tabs?.tabs[tabs.current];
			if (front?.url && front.url !== "about:blank") page = front.url;
			else if (tabs?.tabs.length) page = front?.url || "about:blank";
			const list = (tabs?.tabs ?? []).map((t, i) => `- [${i}]${i === tabs?.current ? " (active)" : ""} ${shown(t.title, 120) || "a page"} (${shown(t.url, 300)})`).join("\n");
			return say(
				`Attached over CDP to ${nextCdp.label} (${nextCdp.key}). All browser_* tools now operate directly on this app's windows without stealing focus.${list ? `\nOpen windows/tabs:\n${list}\nUse browser_tabs to switch windows/tabs, or browser_snapshot to inspect the active one.` : "\nNo open pages reported yet; call browser_tabs or browser_snapshot once a window is ready."}\nCall browser_to_pine to detach and return to pine's built-in browser (the target app will stay running).`,
			);
		} catch (e) {
			return say(`Could not attach to CDP at ${parsed.target.key}: ${e instanceof Error ? e.message : String(e)}`, true);
		}
	};

	/** browser_to_chrome and browser_to_pine: the agent moves its browser, because the owner asked or a site refused. */
	const place = async (msg: any) => {
		const to = msg.params.name === "browser_to_chrome";
		const say = (text: string, isError = false) => answered({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) } }, msg);
		try {
			if (!to) {
				wantChrome = false;
				if (cdp) {
					const was = cdp.label;
					const nextHost = await io.host?.().catch(() => undefined);
					cdp = undefined;
					hosted = nextHost;
					inChrome = false;
					resetState();
					retireChild();
					return say(`Detached from ${was} (left running) and switched back to pine's own browser.`);
				}
				if (!inChrome) return say("The browser is pine's own already.");
				const nextHost = await io.host?.();
				const liveChrome = await chromeLive();
				if (liveChrome !== undefined && liveChrome.length === 0) resetState();
				if (!child && page === undefined) {
					const left = hosted;
					hosted = nextHost;
					inChrome = false;
					if (left) await io.bye?.(left).catch(() => {});
					seen = undefined;
					shared = false;
				} else {
					await moveNow(nextHost, false);
				}
				return say(`The browser is pine's own again. The tabs you opened in your owner's browser are closed; theirs stay open, and you no longer see them.${page === undefined ? "" : ` You are on ${page} again, without your owner's logins.`}`);
			}
			const newWindow = msg.params?.arguments?.newWindow === true;
			const at = await io.chrome?.();
			if (!at) return say(NO_CHROME, true);
			wantChrome = true;
			let openedNew = false;
			try {
				if (cdp || !inChrome || hosted !== at) openedNew = await moveNow(at, true, newWindow);
				else await ensureChild(false);
				if (newWindow && !openedNew) {
					await io.chromeNewWindow?.(at, true).catch(() => {});
					await call("browser_tabs", { action: "new" }, 20_000);
				} else if (page === undefined && !(await tabsNow().catch(() => undefined))?.tabs.length) {
					// Without a page there is no tab, and without a tab no group for the owner to drag one into.
					await call("browser_navigate", { url: "about:blank" });
				}
			} finally {
				if (newWindow) await io.chromeNewWindow?.(at, false).catch(() => {});
			}
			const tabs = await tabsNow();
			if (tabs?.tabs.length) await call("browser_tabs", { action: "select", index: tabs.current });
			seen = tabs;
			const others = (tabs?.tabs ?? []).filter((t) => t.url && t.url !== "about:blank" && t.url !== page);
			say(
				`Your browser is now a tab group named pine in your owner's own browser${newWindow ? " (opened in a new foreground window)" : ""}, with their logins. Tell them it is there. You work only in the tabs of that group: the ones you open, and the ones your owner drags into it to hand them to you. Your owner uses these tabs too, so look at a page (browser_snapshot) before you act on it. In these tabs you have a pointer of your own, which your owner sees on the page with the label pine: when they speak of the mouse or the cursor on a page, they mean that one. browser_hover moves it over an element and browser_click clicks one; browser_mouse_move_xy moves it to a free position. Never move your owner's real mouse or press their keys for something on a page. browser_to_pine moves back to pine's own browser.${page === undefined ? "" : `\nYou are on: ${page}`}${others.length ? `\nTabs your owner put into the group:\n${others.map((t) => `- ${shown(t.title, 120) || "a page"} (${shown(t.url, 300)})`).join("\n")}\nbrowser_tabs lists and selects them.` : ""}`,
			);
		} catch (e) {
			say(`The browser could not be moved: ${e instanceof Error ? e.message : String(e)}`, true);
		}
	};

	let hostPoll: NodeJS.Timeout | undefined;
	if (io.host || io.chrome) {
		let moving = false;
		const look = async () => {
			if (moving || closing || cdp) return;
			const chrome = wantChrome ? await io.chrome?.().catch(() => undefined) : undefined;
			const want = chrome ?? (await io.host?.().catch(() => undefined));
			if (closing || want === hosted) return;
			if (!child && !starting) {
				hosted = want;
				inChrome = chrome !== undefined && want !== undefined;
				return;
			}
			moving = true;
			await move(want, chrome !== undefined).catch(() => {});
			moving = false;
		};
		if (io.initialHost === undefined) void look();
		hostPoll = setInterval(() => void look(), 2000).unref();
	}

	return {
		view,
		child: () => child,
		close: () => {
			if (closing) return;
			closing = true;
			if (inFlight?.params?.name === BROWSER_INPUT.name) cancelInput(inFlight);
			clearInterval(hostPoll);
			if (starting) {
				starting.token.cancelled = true;
				starting = undefined;
			}
			if (child) child.stdin?.end();
			else io.ended();
		},
		line(line: string) {
			if (!line.trim()) return;
			let msg: any;
			try {
				msg = JSON.parse(line);
			} catch {
				return void (child?.stdin && !child.stdin.destroyed && child.stdin.writable && child.stdin.write(`${line}\n`));
			}
			if (!msg || closing) return;
			if (msg.method === "initialize") {
				hello = msg;
				if ((!child && !starting) || childInitialized || o.standby) {
					const reqVer = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : undefined;
					return io.send({
						jsonrpc: "2.0",
						id: msg.id,
						result: { protocolVersion: reqVer && MCP_PROTOCOL_VERSIONS.has(reqVer) ? reqVer : "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "pine-browser", version: "1.0.0" } },
					});
				}
			}
			if (msg.method === "notifications/initialized" && ((!child && !starting) || childInitialized || o.standby)) return;
			if (msg.method === "ping" && ((!child && !starting) || childInitialized || o.standby)) return io.send({ jsonrpc: "2.0", id: msg.id, result: {} });
			if (msg.method === "tools/list") {
				if (!child || starting) {
					const cached = readToolsCache(io.toolsCache);
					if (cached) return io.send({ jsonrpc: "2.0", id: msg.id, result: { tools: filterTools(cached) } });
					void between(async () => {
						const again = readToolsCache(io.toolsCache);
						if (again) return io.send({ jsonrpc: "2.0", id: msg.id, result: { tools: filterTools(again) } });
						const hadChild = Boolean(child);
						try {
							await ensureChild();
							const res = await ask("tools/list", msg.params ?? {});
							if (res?.error) {
								if (!hadChild && page === undefined && !waiting.length) retireChild();
								return io.send({ jsonrpc: "2.0", id: msg.id, error: res.error });
							}
							const raw = Array.isArray(res?.result?.tools) ? res.result.tools : [];
							writeToolsCache(io.toolsCache, raw);
							io.send({ jsonrpc: "2.0", id: msg.id, result: { ...(res?.result ?? {}), tools: filterTools(raw) } });
							if (io.toolsCache && !hadChild && page === undefined && !waiting.length) retireChild();
						} catch (e) {
							if (!hadChild && page === undefined && !waiting.length) retireChild();
							io.send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } });
						}
					});
					return;
				}
				listIds.set(msg.id, child);
			}
			if (msg.method === "notifications/cancelled" && msg.params?.requestId !== undefined) {
				const reqId = msg.params.requestId;
				const queued = waiting.findIndex((w) => !w.job && w.id === reqId);
				if (queued >= 0) return void waiting.splice(queued, 1);
				if (inFlight && !inFlight.job && inFlight.id === reqId) {
					// During startup Playwright hasn't seen the call, so forwarding a cancellation would do nothing.
					if (starting) {
						starting.token.cancelled = true;
						starting = undefined;
						inFlight = undefined;
						retireChild();
						return next();
					}
					const cancelled = inFlight;
					const stuckChild = child;
					if (cancelled.armedNewWindow) void io.chromeNewWindow?.(cancelled.armedNewWindow, false).catch(() => {});
					if (cancelled.params?.name === BROWSER_INPUT.name) cancelInput(cancelled);
					else if (stuckChild) write(msg);
					// If Playwright ignores cancellation and stays wedged, retire the child so subsequent calls are not starved.
					setTimeout(() => {
						if (inFlight !== cancelled || closing) return;
						inFlight = undefined;
						resetState();
						retireChild(stuckChild ?? child);
						next();
					}, 2500).unref();
					return;
				}
			}
			if (msg.method === "tools/call" && !toolAllowed(String(msg.params?.name), o)) {
				return io.send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `The tool ${msg.params?.name} is not available.` }], isError: true } });
			}
			// Reject non-web URL schemes (e.g. view-source:file://, file://, chrome://, data:) before reaching @playwright/mcp.
			if (msg.method === "tools/call") {
				const toolName = String(msg.params?.name ?? "");
				const rawUrl = msg.params?.arguments?.url;
				if ((toolName === "browser_navigate" || (toolName === "browser_tabs" && msg.params?.arguments?.action === "new")) && typeof rawUrl === "string" && rawUrl.trim() !== "") {
					const trimmed = rawUrl.trim();
					let ok = trimmed === "about:blank";
					if (!ok) {
						try {
							const u = new URL(trimmed);
							ok = u.protocol === "http:" || u.protocol === "https:";
						} catch {
							ok = false;
						}
					}
					if (!ok) {
						return io.send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: `Refused URL "${trimmed.slice(0, 120)}": only http://, https://, and about:blank are allowed.` }], isError: true } });
					}
				}
			}
			if (msg.method === "tools/call" && msg.id !== undefined) {
				waiting.push(msg);
				return next();
			}
			if (!child || starting) {
				if (msg.id === undefined) return;
				void between(async () => {
					try {
						await ensureChild();
						write(msg);
					} catch (e) {
						io.send({ jsonrpc: "2.0", id: msg.id, error: { code: -32603, message: e instanceof Error ? e.message : String(e) } });
					}
				});
				return;
			}
			write(msg);
		},
	};
}

/**
 * Where the Pine app's own browser is, as the daemon wrote it into `file` while the app says so, and if it answers:
 * an address on the loopback with the word to say. Nothing when the app is gone or says nothing any more.
 */
export async function appBrowser(file: string): Promise<string | undefined> {
	let url: string;
	try {
		const said = JSON.parse(fs.readFileSync(file, "utf8"));
		if (typeof said.url !== "string" || !/^ws:\/\/127\.0\.0\.1:\d{1,5}\/[0-9a-f]{64}$/.test(said.url) || !(Number(said.until) > Date.now())) return undefined;
		url = said.url;
	} catch {
		return undefined;
	}
	const port = Number(new URL(url).port);
	const answers = await new Promise<boolean>((resolve) => {
		const socket = net.connect(port, "127.0.0.1");
		const done = (yes: boolean) => (socket.destroy(), resolve(yes));
		socket.setTimeout(1000, () => done(false));
		socket.once("connect", () => done(true));
		socket.once("error", () => done(false));
	});
	return answers ? url : undefined;
}

/** Extract any loopback port recorded in a Pine host/view metadata file so CDP attach never targets Pine itself. */
function readFilePorts(file?: string): number[] {
	if (!file) return [];
	try {
		const said = JSON.parse(fs.readFileSync(file, "utf8"));
		const ports: number[] = [];
		if (typeof said?.url === "string") {
			const p = Number(URL.parse(said.url)?.port);
			if (Number.isInteger(p) && p > 0) ports.push(p);
		}
		for (const key of ["port", "mcpPort"] as const) {
			const p = Number(said?.[key]);
			if (Number.isInteger(p) && p > 0) ports.push(p);
		}
		return ports;
	} catch {
		return [];
	}
}

const tcpOpen = (host: string, port: number, timeoutMs = 2_500): Promise<boolean> =>
	new Promise<boolean>((resolve) => {
		const socket = net.connect(port, host);
		const done = (yes: boolean) => (socket.destroy(), resolve(yes));
		socket.setTimeout(timeoutMs, () => done(false));
		socket.once("connect", () => done(true));
		socket.once("error", () => done(false));
	});

/**
 * Verify a loopback CDP target before spawning Playwright against it:
 * refuses Pine-owned ports, avoids DNS rebinding by probing literal loopback IPs only,
 * validates `/json/version` and its `webSocketDebuggerUrl` (loopback, same port, `/devtools/`),
 * and returns a pinned WebSocket URL plus a human-readable browser/app label.
 */
export async function probeCdpEndpoint(
	target: CdpTarget,
	blockedPorts?: () => number[],
	fetcher: typeof fetch = fetch,
	tcpProbe: (host: string, port: number) => Promise<boolean> = tcpOpen,
): Promise<{ endpoint: string; label: string }> {
	const blocked = new Set((blockedPorts?.() ?? []).filter((p) => Number.isInteger(p) && p > 0));
	if (blocked.has(target.port)) {
		throw new Error(`port ${target.port} belongs to pine itself and cannot be attached over CDP`);
	}
	const candidates = net.isIP(target.host) ? [target.host] : ["127.0.0.1", "::1"];
	if (target.ws) {
		for (const ip of candidates) {
			if (!(await tcpProbe(ip, target.port))) continue;
			let label = target.key;
			try {
				const res = await fetcher(`http://${hostPort(ip, target.port)}/json/version`, { redirect: "error", signal: AbortSignal.timeout(1_500) });
				if (res.ok) {
					const data = (await res.json().catch(() => undefined)) as { Browser?: unknown } | undefined;
					if (typeof data?.Browser === "string" && data.Browser.trim()) label = data.Browser.trim().slice(0, 80);
				}
			} catch {}
			return { endpoint: `ws://${hostPort(ip, target.port)}${target.pathname}`, label };
		}
		throw new Error(`nothing answered on ${target.key}. Make sure the app or browser was launched with --remote-debugging-port=${target.port}.`);
	}
	let lastError: string | undefined;
	for (const ip of candidates) {
		let res: Response;
		try {
			res = await fetcher(`http://${hostPort(ip, target.port)}/json/version`, { redirect: "error", signal: AbortSignal.timeout(3_000) });
		} catch (e) {
			lastError = e instanceof Error ? e.message : String(e);
			continue;
		}
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			throw new Error(`${target.key}/json/version returned HTTP ${res.status} (not a CDP debugging port). Launch the app with --remote-debugging-port=${target.port}.`);
		}
		const data = (await res.json().catch(() => undefined)) as { webSocketDebuggerUrl?: unknown; Browser?: unknown } | undefined;
		if (!data || typeof data.webSocketDebuggerUrl !== "string") {
			throw new Error(`${target.key}/json/version did not return webSocketDebuggerUrl (not a CDP debugging port).`);
		}
		const wsParsed = cdpTarget(data.webSocketDebuggerUrl);
		if (!wsParsed.ok || !wsParsed.target.ws || wsParsed.target.port !== target.port) {
			throw new Error(`${target.key}/json/version returned an unsafe webSocketDebuggerUrl ("${data.webSocketDebuggerUrl.slice(0, 120)}").`);
		}
		const label = typeof data.Browser === "string" && data.Browser.trim() ? data.Browser.trim().slice(0, 80) : target.key;
		return { endpoint: `ws://${hostPort(ip, target.port)}${wsParsed.target.pathname}`, label };
	}
	throw new Error(`nothing answered on ${target.key}${lastError ? ` (${lastError})` : ""}. Make sure the app or browser was launched with --remote-debugging-port=${target.port}.`);
}

/**
 * Loopback hook that copies completed Pine-in-Chrome downloads from the owner's Downloads folder into
 * Playwright's `cdpDownloads` folder. Runs inside `mcp/browser.ts` (pine's process) rather than
 * `mcp/chrome.ts` (which inherits the browser's macOS TCC restrictions on `~/Downloads`).
 */
async function startChromeDownloadHook(cdpDownloads: string): Promise<{ url: string; close(): void }> {
	const token = crypto.randomBytes(32).toString("hex");
	const snapshots = new Map<string, Map<string, { mtimeMs: number; size: number }>>();
	const SAFE_GUID = /^[A-Za-z0-9._-]{1,128}$/;
	const snapshot = (dirs: string[], suggestedFilename: string) => {
		const snap = new Map<string, { mtimeMs: number; size: number }>();
		for (const dir of dirs) {
			let names: string[];
			try {
				names = fs.readdirSync(dir);
			} catch {
				continue;
			}
			for (const name of names) {
				if (!matchesDownloadName(name, suggestedFilename)) continue;
				const full = path.join(dir, name);
				try {
					const st = fs.statSync(full);
					if (st.isFile()) snap.set(full, { mtimeMs: st.mtimeMs, size: st.size });
				} catch {}
			}
		}
		return snap;
	};
	const server = http.createServer(async (req, res) => {
		const reply = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
		if (req.headers.origin !== undefined || req.method !== "POST") return void reply(403, { ok: false });
		const parts = (req.url ?? "/").slice(1).split("/");
		const said = Buffer.from(parts[0] ?? "");
		if (parts.length !== 2 || said.length !== token.length || !crypto.timingSafeEqual(said, Buffer.from(token))) return void reply(403, { ok: false });
		const action = parts[1];
		let raw = "";
		for await (const chunk of req) {
			raw += chunk;
			if (raw.length > 16_384) return void reply(413, { ok: false });
		}
		let body: { guid?: unknown; suggestedFilename?: unknown; browser?: unknown; startedAt?: unknown; receivedBytes?: unknown };
		try {
			body = JSON.parse(raw || "{}");
		} catch {
			return void reply(400, { ok: false });
		}
		const guid = typeof body.guid === "string" && SAFE_GUID.test(body.guid) ? body.guid : undefined;
		const suggestedFilename = typeof body.suggestedFilename === "string" && body.suggestedFilename ? body.suggestedFilename : "download";
		const browser = typeof body.browser === "string" ? body.browser : "";
		if (!guid) return void reply(400, { ok: false });
		const dirs = chromeDownloadDirs(browser);
		if (action === "start") {
			if (snapshots.size > 64) snapshots.clear();
			snapshots.set(guid, snapshot(dirs, suggestedFilename));
			return void reply(200, { ok: true });
		}
		if (action === "finish") {
			const before = snapshots.get(guid) ?? new Map();
			snapshots.delete(guid);
			const startedAt = typeof body.startedAt === "number" ? body.startedAt : Date.now() - 5_000;
			const receivedBytes = typeof body.receivedBytes === "number" ? body.receivedBytes : 0;
			let found: string | undefined;
			for (const waitMs of [0, 50, 100, 200, 400]) {
				if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
				found = matchDownloadedFile(dirs, suggestedFilename, before, startedAt, receivedBytes);
				if (found) break;
			}
			if (!found) return void reply(200, { ok: false });
			try {
				fs.mkdirSync(cdpDownloads, { recursive: true });
				fs.copyFileSync(found, path.join(cdpDownloads, guid));
				return void reply(200, { ok: true });
			} catch {
				return void reply(200, { ok: false });
			}
		}
		reply(404, { ok: false });
	});
	await new Promise<void>((resolve, reject) => (server.once("listening", resolve), server.once("error", reject), server.listen(0, "127.0.0.1")));
	const port = (server.address() as net.AddressInfo).port;
	return { url: `http://127.0.0.1:${port}/${token}`, close: () => (server.closeAllConnections(), server.close()) };
}

if (import.meta.main) {
	const o = options<BrowserOptions>();
	if (typeof o.attachFile === "string" && o.attachFile && (await tryAttach(o.attachFile))) {
		// Attached to an existing standby draft browser; stdio is bridged until either side closes.
	} else {
	const cli = path.join(path.dirname(createRequire(import.meta.url).resolve("@playwright/mcp")), "cli.js");
	const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "pine-browser-"));
	// Playwright's CDP mode sets downloadsPath = <output-dir>/traces and sends noDefaults: true
	// (skipping Browser.setDownloadBehavior), so create traces/ and pass it on the CDP endpoint.
	const cdpDownloads = path.join(scratch, "traces");
	fs.mkdirSync(cdpDownloads, { recursive: true });
	const dlHook = o.chromeFile && o.window ? await startChromeDownloadHook(cdpDownloads) : undefined;
	const proxy = await startGuardProxy(o, (line) => process.stderr.write(`[pine browser] ${line}\n`));
	const caps = [...new Set(["storage", "vision", ...(o.caps ?? "").split(",").map((c) => c.trim()).filter(Boolean)])].join(",");
	// Playwright's server takes switches for the browser from a configuration file only.
	const sealed = path.join(scratch, "pine-browser.json");
	fs.writeFileSync(sealed, JSON.stringify({ browser: { launchOptions: { args: NO_WAY_AROUND } } }));
	// Without a window, where the owner's own window may show the browser, it draws VIEW_SCALE pixels for a point
	// (a window keeps the screen's own, and Playwright takes no scale for a window that is as large as it is).
	const scale = o.viewFile && o.window ? VIEW_SCALE : 1;
	const dense = path.join(scratch, "pine-browser-dense.json");
	fs.writeFileSync(dense, JSON.stringify({ browser: { launchOptions: { args: NO_WAY_AROUND }, contextOptions: { deviceScaleFactor: scale } } }));
	const args = (headed: boolean, host?: string, cdpEndpoint?: string) => [
		cli,
		"--config", headed ? sealed : dense,
		"--init-page", path.join(import.meta.dirname, `browser-player${path.extname(import.meta.filename)}`),
		"--output-dir", scratch,
		"--ignore-roots",
		"--file-paths", "absolute",
		"--block-service-workers",
		// Tools that a page declares are outside content with a name; none of them is offered.
		"--no-webmcp",
		"--image-responses", o.images === false ? "omit" : "allow",
		"--caps", caps,
		...(o.extraArgs ?? []),
		// Attached local CDP app, or the app's browser / Pine in Chrome (with guard proxy port and downloads folder).
		...(cdpEndpoint
			? ["--cdp-endpoint", cdpEndpoint]
			: host
				? ["--cdp-endpoint", `${host}/${encodeURIComponent(o.room!)}?proxy=${proxy.port}${o.keepTabs ? "&keep=1" : ""}&downloads=${encodeURIComponent(cdpDownloads)}${dlHook ? `&dlHook=${encodeURIComponent(dlHook.url)}` : ""}`]
				: own(headed)),
	];
	const own = (headed: boolean) => [
		"--proxy-server", `http://127.0.0.1:${proxy.port}`,
		...(headed ? [] : ["--headless"]),
		...(o.profile ? ["--user-data-dir", o.profile] : ["--isolated"]),
		// Playwright's own Chromium build by default; "chrome" or "msedge" use an installed browser.
		"--browser", o.browser ?? "chromium",
		...(o.executablePath ? ["--executable-path", o.executablePath] : []),
		...(o.viewport ? ["--viewport-size", o.viewport] : []),
	];
	let door: { close(): void } | undefined;
	let mcpDoor: { port: number; close(): void } | undefined;
	let adopted = false;
	const standby = o.standby === true && Boolean(o.viewFile && o.window);
	let sendOut: (msg: unknown) => void = standby ? () => {} : (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
	const stop = () => {
		mcpDoor?.close();
		door?.close();
		dlHook?.close();
		server.child()?.kill();
		fs.rmSync(scratch, { recursive: true, force: true });
		process.exit(0);
	};
	let pwVersion = "unknown";
	try {
		pwVersion = String(JSON.parse(fs.readFileSync(path.join(path.dirname(cli), "package.json"), "utf8")).version ?? "unknown");
	} catch {}
	const toolsCache =
		typeof o.cacheDir === "string" && o.cacheDir.trim()
			? { file: path.join(o.cacheDir, "tools.json"), key: JSON.stringify({ v: pwVersion, caps, images: o.images !== false, extraArgs: o.extraArgs ?? [] }) }
			: undefined;
	const hostFn = o.hostFile && o.room && o.window && o.viewFile ? () => appBrowser(o.hostFile!) : undefined;
	const chromeFn = o.chromeFile && o.room && o.window && o.viewFile ? () => appBrowser(o.chromeFile!) : undefined;
	const initialChrome = o.chrome === true && chromeFn ? await chromeFn() : undefined;
	const initialHost = initialChrome ?? (hostFn ? await hostFn() : undefined);
	const blockedCdpPorts = () => {
		const dlPort = dlHook ? Number(URL.parse(dlHook.url)?.port) : 0;
		return [
			...(typeof o.controlPort === "number" && o.controlPort > 0 ? [o.controlPort] : []),
			proxy.port,
			...(dlPort > 0 ? [dlPort] : []),
			...(mcpDoor?.port ? [mcpDoor.port] : []),
			...readFilePorts(o.hostFile),
			...readFilePorts(o.chromeFile),
			...readFilePorts(o.viewFile),
		];
	};
	const server = relay(o, {
		launch: (headed, host, cdpEndpoint) => spawn(process.execPath, args(headed, host, cdpEndpoint), { cwd: scratch, stdio: ["pipe", "pipe", "inherit", "ipc"] }),
		probeCdp: (target) => probeCdpEndpoint(target, blockedCdpPorts),
		send: (msg) => sendOut(msg),
		scratch,
		refused: proxy.refused,
		ended: () => stop(),
		scale,
		toolsCache,
		host: hostFn,
		chrome: chromeFn,
		initialHost,
		initialChrome: initialChrome !== undefined,
		openInHost: o.room
			? async (host, index, url) => {
					const res = await fetch(`${host.replace(/^ws:/, "http:")}/${encodeURIComponent(o.room!)}/open`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ index, url }),
						redirect: "error",
						signal: AbortSignal.timeout(5_000),
					});
					await res.body?.cancel().catch(() => {});
					return res.ok;
				}
			: undefined,
		bye: async (host) => void (await fetch(`${host.replace(/^ws:/, "http:")}/${encodeURIComponent(o.room!)}/bye`, { method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000) })),
		chromeTabs: o.room
			? async (host) => {
					const res = await fetch(`${host.replace(/^ws:/, "http:")}/${encodeURIComponent(o.room!)}/tabs`, { redirect: "error", signal: AbortSignal.timeout(5_000) });
					if (!res.ok) return undefined;
					const data = (await res.json().catch(() => undefined)) as { tabs?: Array<{ title?: string; url?: string }> } | undefined;
					return Array.isArray(data?.tabs) ? data.tabs.map((t) => ({ title: String(t.title ?? ""), url: String(t.url ?? "") })) : undefined;
				}
			: undefined,
		chromeNewWindow: o.room
			? async (host, on) => {
					const res = await fetch(`${host.replace(/^ws:/, "http:")}/${encodeURIComponent(o.room!)}/new-window`, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ on }),
						redirect: "error",
						signal: AbortSignal.timeout(5_000),
					});
					await res.body?.cancel().catch(() => {});
				}
			: undefined,
	});
	if (!standby) process.stdout.on("error", stop);
	process.on("SIGTERM", stop);
	process.on("SIGINT", stop);
	if (standby) {
		const token = crypto.randomBytes(32).toString("hex");
		mcpDoor = await startMcpDoor(
			token,
			(line) => server.line(line),
			(send) => {
				adopted = true;
				sendOut = send;
			},
			() => server.close(),
		);
		door = await startViewDoor(server.view, o.viewFile!, { token, mcpPort: mcpDoor.port }).catch(() => undefined);
		process.stdin.resume();
		process.stdin.on("end", () => {
			if (!adopted) server.close();
		});
		process.stdin.on("close", () => {
			if (!adopted) server.close();
		});
	} else {
		if (o.viewFile && o.window) door = await startViewDoor(server.view, o.viewFile).catch(() => undefined);
		onLines(process.stdin, (line) => server.line(line), () => server.close());
	}
	}
}
