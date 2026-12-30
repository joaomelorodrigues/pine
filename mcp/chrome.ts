// pine's host for the owner's own browser (Chrome, Brave, Edge and their relatives). Not an MCP
// server: the program that pine's extension (extension/) starts through the browser, by the name
// pine registered for it (native messaging, src/chrome.ts). Only that extension can start it and
// talk to it, over this process's stdin and stdout.
//
// It is to the owner's browser what desktop/electron/browser-host.ts is to the Pine app. pine's
// browser server (mcp/browser.ts) starts Playwright's server against this host instead of a
// Chromium of its own, and what Playwright talks to is a browser made of the tabs of one
// conversation's tab group: the tabs its agent opened there and the tabs the owner dragged in.
// Never another tab. The door is a WebSocket on the loopback that answers only who says the word,
// and the word is in a file in pine's data, where no agent reads.
//
// The owner's browser is the owner's: there is no guard proxy in it, and its logins are theirs.
// An agent gets here only in the owner's own conversations, when the owner asked for it.
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { type WebSocket, WebSocketServer } from "ws";

/** The name the browser knows this host by. */
export const HOST_NAME = "dev.pmndre.pine";
/**
 * The extensions that may start this host: pine's own. The first is the one loaded from pine's folder
 * (the key in extension/manifest.json), the second the one from the Chrome Web Store.
 */
export const EXTENSION_IDS = ["ahhpalopnbbkjlchjjbclmbilcgdjgai", "pgfllnbofabjfobfgpejjlombgfpolba"];
/** What host and extension have to agree on (extension/background.js). */
export const PROTOCOL = 1;
/** The browser takes no more than 1 MB from a host in one message: a longer one goes in pieces. */
const PIECE = 600_000;
/** How long the tabs an agent opened stay after its conversation let go of the browser: time for the owner to finish what was left for them there. */
export const TABS_KEPT_MS = 2 * 60 * 60_000;

/** What a session of a tab may not ask for: other targets and the browser. */
const NOT_IN_A_TAB = /^(Browser\.|Target\.(createTarget|attachToTarget|attachToBrowserTarget|getTargets|exposeDevToolsProtocol|createBrowserContext|disposeBrowserContext|getBrowserContexts|setRemoteLocations|autoAttachRelated|closeTarget|activateTarget)$)/;

/** Where a tab is sent when it is made: the web, and an empty page. */
const goes = (url: string) => /^(https?:|about:blank)/i.test(url);

/**
 * How Playwright numbers what it sees in a page (`[ref=e12]`). Its script counts for itself, and is new in the page after Chrome
 * took the tab, while the elements keep the numbers they have: two would get the same one, and a click could go to the wrong
 * one. So the count stays with the script's world in the page, which lives as long as the elements' numbers do.
 */
const COUNTS = "++lastRef";
const COUNTS_ON = "(globalThis.pineLastRef = (globalThis.pineLastRef || 0) + 1)";

/** Commands that prepare a session and hold until it ends: a tab that comes back gets them again. */
const PREPARES = /^(Target\.setAutoAttach|Runtime\.addBinding|Page\.addScriptToEvaluateOnNewDocument|(Page|Runtime|Network|Log|DOM|Fetch|Security|ServiceWorker|Accessibility|Performance)\.(enable|disable)|Emulation\.(set|clear)\w+|Page\.set(LifecycleEventsEnabled|BypassCSP|InterceptFileChooserDialog)|Network\.set(ExtraHTTPHeaders|CacheDisabled|BypassServiceWorker|UserAgentOverride|BlockedURLs)|Network\.emulateNetworkConditions|Security\.setIgnoreCertificateErrors)$/;
/** Of those, the ones that add up; of the others the last counts. */
const ADDS = /^(Runtime\.addBinding|Page\.addScriptToEvaluateOnNewDocument)$/;
/** How Chrome says that the page a command was meant for has gone, which Playwright knows from a navigation and tries again. */
const INTERRUPTED = "Inspected target navigated or closed";
/** Less than Playwright gives an action, so that the agent hears why. */
const PATIENCE_MS = 4000;
const HELD = "The browser took this tab from pine: another extension, such as a password manager, shows a menu or panel in the page. pine goes on by itself when that is closed. If it stays, your owner has to close it or turn that extension off for this site";

/** A tab Chrome took from pine for now (the extension's `away`). */
interface Pause {
	back: Promise<boolean>;
	end(back: boolean): void;
}

interface Tab {
	/** What Playwright prepared in it, by what it is (`PREPARES`). */
	prepared: Map<string, { method: string; params: unknown }>;
	/** The document it showed last, and the address. */
	loader?: string;
	paused?: Pause;
	/** Counts how often it was taken and came back. */
	turn: number;
	/** The sessions of frames and workers inside it, with their targets. */
	inside: Map<string, string>;
	/** The browser's own id of the page target, which Playwright takes for its main frame's id. */
	id: string;
	/** The extension's number for the tab. */
	tabId: number;
	/** The session Playwright knows this tab by. */
	session: string;
	title: string;
	url: string;
}

/** Maximum size of a downloaded file copied from the owner's browser to Playwright (500 MB). */
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024;
/** Safe download GUID from Chrome's CDP Page.downloadWillBegin event. */
const SAFE_GUID = /^[A-Za-z0-9._-]{1,128}$/;

interface DirEntry {
	mtimeMs: number;
	size: number;
}

interface PendingDownload {
	guid: string;
	frameId: string;
	url: string;
	suggestedFilename: string;
	startedAt: number;
	before: Map<string, DirEntry>;
}

interface Room {
	key: string;
	tabs: Tab[];
	/** The sessions of frames and workers inside a tab, by the session the browser gave them. */
	inner: Map<string, Tab>;
	ws?: WebSocket;
	auto: boolean;
	/** Playwright's artifact folder from Browser.setDownloadBehavior or connect URL (where completed downloads go by guid). */
	downloadPath?: string;
	/** Optional loopback callback URL in mcp/browser.ts that stages completed Chrome downloads outside the browser's TCC context. */
	downloadHook?: string;
	/** In-flight downloads observed via Page.downloadWillBegin on tabs of this room. */
	downloads: Map<string, PendingDownload>;
}

/** Browser profile bases where Preferences may store a custom `download.default_directory`. */
const BROWSER_PREF_ROOTS: Array<{ match: RegExp; mac?: string; linux?: string; win?: string }> = [
	{ match: /brave/i, mac: "BraveSoftware/Brave-Browser", linux: "BraveSoftware/Brave-Browser", win: "BraveSoftware\\Brave-Browser\\User Data" },
	{ match: /edge/i, mac: "Microsoft Edge", linux: "microsoft-edge", win: "Microsoft\\Edge\\User Data" },
	{ match: /vivaldi/i, mac: "Vivaldi", linux: "vivaldi", win: "Vivaldi\\User Data" },
	{ match: /arc/i, mac: "Arc/User Data" },
	{ match: /chromium/i, mac: "Chromium", linux: "chromium", win: "Chromium\\User Data" },
	{ match: /chrome/i, mac: "Google/Chrome", linux: "google-chrome", win: "Google\\Chrome\\User Data" },
];

/** Candidate folders where the owner's Chromium browser writes downloads. */
export function chromeDownloadDirs(browserName = "", home = os.homedir(), platform: NodeJS.Platform = process.platform): string[] {
	const found: string[] = [];
	const seen = new Set<string>();
	const add = (dir: unknown) => {
		if (typeof dir !== "string" || !dir.trim()) return;
		const expanded = /^~(?:\/|\\)/.test(dir.trim()) ? path.join(home, dir.trim().slice(2)) : dir.trim();
		if (!path.isAbsolute(expanded)) return;
		try {
			const real = fs.realpathSync(expanded);
			if (!seen.has(real) && fs.statSync(real).isDirectory()) {
				seen.add(real);
				found.push(real);
			}
		} catch {}
	};
	// Check browser Preferences for custom download.default_directory across profiles.
	const roots = BROWSER_PREF_ROOTS.filter((r) => !browserName || r.match.test(browserName));
	for (const r of roots.length ? roots : BROWSER_PREF_ROOTS) {
		const sub = platform === "darwin" ? r.mac : platform === "win32" ? r.win : r.linux;
		if (!sub) continue;
		const base = platform === "darwin" ? path.join(home, "Library", "Application Support", sub) : platform === "win32" ? path.join(home, "AppData", "Local", sub) : path.join(home, ".config", sub);
		if (!fs.existsSync(base)) continue;
		let profiles: string[];
		try {
			profiles = fs.readdirSync(base).filter((n) => n === "Default" || /^Profile \d+$/.test(n));
		} catch {
			continue;
		}
		for (const prof of profiles) {
			try {
				const prefs = JSON.parse(fs.readFileSync(path.join(base, prof, "Preferences"), "utf8"));
				add(prefs?.download?.default_directory);
				add(prefs?.savefile?.default_directory);
			} catch {}
		}
	}
	// Linux XDG user-dirs fallback.
	if (platform === "linux") {
		try {
			const xdg = fs.readFileSync(path.join(home, ".config", "user-dirs.dirs"), "utf8");
			const m = xdg.match(/^XDG_DOWNLOAD_DIR="?([^"\n]+)"?/m);
			if (m) add(m[1].replace(/^\$HOME\b/, home));
		} catch {}
	}
	add(path.join(home, "Downloads"));
	return found;
}

/** Whether `entryName` matches `suggestedFilename` directly or with Chrome's `stem (N).ext` duplicate suffix. */
export function matchesDownloadName(entryName: string, suggestedFilename: string): boolean {
	if (!entryName || /\.(crdownload|tmp|part)$/i.test(entryName)) return false;
	const base = path.basename(suggestedFilename);
	if (!base) return false;
	const folded = process.platform === "darwin" || process.platform === "win32";
	const norm = (s: string) => (folded ? s.toLowerCase() : s);
	if (norm(entryName) === norm(base)) return true;
	const ext = path.extname(base);
	const stem = base.slice(0, base.length - ext.length);
	const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`^${esc(stem)} \\(\\d+\\)${esc(ext)}$`, folded ? "i" : "").test(entryName);
}

/** Snapshot files currently in candidate download directories before a download finishes. */
function snapshotDownloadDirs(dirs: string[], suggestedFilename: string): Map<string, DirEntry> {
	const snap = new Map<string, DirEntry>();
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
}

/** Find the newly downloaded file matching `suggestedFilename` across `dirs`. */
export function matchDownloadedFile(dirs: string[], suggestedFilename: string, before: Map<string, DirEntry>, startedAt: number, expectedBytes = 0): string | undefined {
	const candidates: Array<{ file: string; exactSize: boolean; fresh: boolean; mtimeMs: number }> = [];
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
				if (!st.isFile() || st.size > MAX_DOWNLOAD_BYTES) continue;
				const prev = before.get(full);
				const fresh = !prev || st.mtimeMs > prev.mtimeMs || st.size !== prev.size;
				if (!fresh && st.mtimeMs < startedAt - 2_000) continue;
				candidates.push({ file: full, exactSize: expectedBytes > 0 && st.size === expectedBytes, fresh, mtimeMs: st.mtimeMs });
			} catch {}
		}
	}
	candidates.sort((a, b) => Number(b.fresh) - Number(a.fresh) || Number(b.exactSize) - Number(a.exactSize) || b.mtimeMs - a.mtimeMs);
	return candidates[0]?.file;
}

/** What a tab group is called: pine, and whose conversation it is. */
export function groupTitle(room: string): string {
	const at = room.indexOf(":");
	const [agent, session] = at < 0 ? [room, "main"] : [room.slice(0, at), room.slice(at + 1)];
	const name = (session && session !== "main" ? session : agent).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").slice(0, 28);
	return name ? `pine · ${name}` : "pine";
}

export interface ChromeHostOptions {
	/** The version of the extension that lies with this pine: an extension loaded from pine's folder loads it when it differs. */
	extension?: string;
	/** How long a command waits for a tab that Chrome took (`Pause`). */
	patienceMs?: number;
	/** The extension said hello: the door is open. */
	onReady?: () => void;
	/** Instead of `TABS_KEPT_MS`. */
	tabsKeptMs?: number;
	/** Candidate directories to look for completed browser downloads in (defaults to `chromeDownloadDirs()`). */
	downloadDirs?: string[];
}

export class ChromeHost {
	private readonly token = crypto.randomBytes(32).toString("hex");
	private readonly rooms = new Map<string, Room>();
	/** Conversations that let go of the browser, until the tabs their agents opened are closed. */
	private readonly resting = new Map<string, NodeJS.Timeout>();
	private readonly byTab = new Map<number, { room: Room; tab: Tab }>();
	private readonly asked = new Map<number, { resolve(value: any): void; reject(e: Error): void; timer?: NodeJS.Timeout; tab?: Tab }>();
	/** Rooms whose next Target.createTarget should open in a new foreground browser window (one-shot). */
	private readonly nextNewWindow = new Set<string>();
	private server?: WebSocketServer;
	private web?: http.Server;
	private port = 0;
	private n = 0;
	private ids = 0;
	/** What the extension said of its browser. */
	browser = { name: "", agent: "", version: "" };

	private readonly toExtension: (message: unknown) => void;
	private readonly o: ChromeHostOptions;

	constructor(toExtension: (message: unknown) => void, o: ChromeHostOptions = {}) {
		this.toExtension = toExtension;
		this.o = o;
	}

	/** Where a browser server connects, with the word. */
	get url(): string | undefined {
		return this.port ? `ws://127.0.0.1:${this.port}/${this.token}` : undefined;
	}

	async start(): Promise<void> {
		if (this.server) return;
		// Beside the door for Playwright's server: what a browser server asks itself (`tabs`, `bye`).
		const web = http.createServer((req, res) =>
			void this.said(req, res).catch(() => {
				if (!res.headersSent) res.writeHead(400).end();
			}),
		);
		this.web = web;
		const server = new WebSocketServer({ server: web, maxPayload: 64 * 1024 * 1024 });
		this.server = server;
		server.on("connection", (ws, req) => {
			ws.on("error", () => ws.terminate());
			void this.connect(ws, req).catch(() => ws.close(1011, "error"));
		});
		await new Promise<void>((resolve, reject) => (web.once("listening", resolve), web.once("error", reject), web.listen(0, "127.0.0.1")));
		this.port = (web.address() as { port: number }).port;
	}

	/** Who says the word, and from no page: the conversation they name, or nothing. */
	private named(req: IncomingMessage): string[] | undefined {
		// A page in some browser that found the port says where it comes from; check Origin before parsing.
		if (req.headers.origin !== undefined) return undefined;
		let parts: string[];
		try {
			parts = new URL(req.url ?? "/", "http://host").pathname
				.slice(1)
				.split("/")
				.map((p) => decodeURIComponent(p));
		} catch {
			return undefined;
		}
		const [word, ...rest] = parts;
		const said = Buffer.from(word ?? "");
		const ok = said.length === this.token.length && crypto.timingSafeEqual(said, Buffer.from(this.token));
		return ok && rest[0] && rest[0].length <= 300 ? rest : undefined;
	}

	/**
	 * `GET /<word>/<conversation>/tabs`: read-only list of tabs currently attached to this conversation's group
	 * (never wakes Playwright or opens a tab).
	 * `POST /<word>/<conversation>/bye`: the agent is done with its browser here (it closed it, or moved back
	 * to pine's own). The tabs pine opened for that conversation are closed; the owner's stay where they are.
	 */
	private async said(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const at = this.named(req);
		if (!at || at.length !== 2) return void res.writeHead(404).end();
		if (req.method === "GET" && at[1] === "tabs") {
			const tabs = (this.rooms.get(at[0])?.tabs ?? []).map((t) => ({ title: t.title, url: t.url }));
			res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify({ open: tabs.length > 0, tabs }));
			return;
		}
		if (req.method === "POST" && at[1] === "bye") {
			this.nextNewWindow.delete(at[0]);
			await this.ask({ do: "clear", room: at[0] }, 30_000).catch(() => {});
			res.writeHead(204).end();
			return;
		}
		if (req.method === "POST" && at[1] === "new-window") {
			const body = await new Promise<string>((resolve) => {
				let text = "";
				req.on("data", (chunk) => {
					if (text.length < 1024) text += String(chunk);
				});
				req.on("end", () => resolve(text));
				req.on("error", () => resolve(""));
			});
			let on = true;
			try {
				const parsed = JSON.parse(body);
				if (typeof parsed?.on === "boolean") on = parsed.on;
			} catch {}
			if (on) this.nextNewWindow.add(at[0]);
			else this.nextNewWindow.delete(at[0]);
			res.writeHead(204).end();
			return;
		}
		res.writeHead(404).end();
	}

	close(): void {
		for (const waiting of this.asked.values()) clearTimeout(waiting.timer), waiting.reject(new Error("the browser is gone"));
		this.asked.clear();
		for (const timer of this.resting.values()) clearTimeout(timer);
		this.resting.clear();
		this.nextNewWindow.clear();
		for (const room of this.rooms.values()) {
			room.ws?.close(1001, "the browser is gone");
			this.release(room);
		}
		this.rooms.clear();
		this.port = 0;
		this.server?.close();
		this.web?.closeAllConnections();
		this.web?.close();
	}

	// ---- the extension -----------------------------------------------------------------------------

	/** Something for the extension to do. A command to a page waits as long as the page takes; the rest not for ever. */
	private ask(message: Record<string, unknown>, ms?: number): Promise<any> {
		return new Promise((resolve, reject) => {
			const id = ++this.ids;
			const timer = ms ? setTimeout(() => (this.asked.delete(id), reject(new Error("the browser did not answer"))), ms) : undefined;
			const tab = message.do === "cdp" && typeof message.tabId === "number" ? this.byTab.get(message.tabId)?.tab : undefined;
			this.asked.set(id, { resolve, reject, timer, tab });
			try {
				this.toExtension({ id, ...message });
			} catch (e) {
				clearTimeout(timer);
				this.asked.delete(id);
				reject(e);
			}
		});
	}

	/** One message of the extension's. */
	fromExtension(m: any): void {
		if (!m || typeof m !== "object") return;
		if (typeof m.id === "number") {
			const waiting = this.asked.get(m.id);
			if (!waiting) return;
			this.asked.delete(m.id);
			clearTimeout(waiting.timer);
			return typeof m.error === "string" ? waiting.reject(new Error(m.error)) : waiting.resolve(m);
		}
		if (m.ev === "hello") {
			const agent = typeof m.agent === "string" ? m.agent.slice(0, 400) : "";
			this.browser = { name: typeof m.browser === "string" ? m.browser.replace(/[^\w .-]+/g, "").slice(0, 40) : "", agent, version: agent.match(/Chrome\/([\d.]+)/)?.[1] ?? "" };
			this.toExtension({ ev: "hello", protocol: PROTOCOL, holds: true, ...(this.o.extension ? { extension: this.o.extension } : {}) });
			if (m.protocol === PROTOCOL) this.o.onReady?.();
			return;
		}
		if (!Number.isInteger(m.tabId)) return;
		if (m.ev === "away") return this.hold(m.tabId);
		if (m.ev === "back") return void this.resume(m.tabId).catch(() => {});
		if (m.ev === "gone") {
			const room = this.byTab.get(m.tabId)?.room;
			this.forget(m.tabId);
			if (room && room.tabs.length === 0 && this.rooms.get(room.key) === room) {
				// The owner closed, ungrouped, or cancelled the last tab of the group:
				// release the room and tell the extension to leave so nothing stays attached.
				const ws = room.ws;
				this.release(room);
				this.rooms.delete(room.key);
				ws?.close(1000, "all tabs closed");
				void this.ask({ do: "leave", room: room.key }, 30_000).catch(() => {});
			}
			return;
		}
		if (m.ev === "joined" && typeof m.room === "string") {
			const room = this.rooms.get(m.room);
			if (room?.ws) this.add(room, m.tabId, m.targetInfo);
			return;
		}
		if (m.ev !== "cdp" || typeof m.method !== "string") return;
		const at = this.byTab.get(m.tabId);
		if (!at) return;
		const { room, tab } = at;
		const inner = typeof m.sessionId === "string" && m.sessionId ? m.sessionId : undefined;
		if (m.method === "Target.attachedToTarget" && typeof m.params?.sessionId === "string") {
			room.inner.set(m.params.sessionId, tab);
			tab.inside.set(m.params.sessionId, String(m.params.targetInfo?.targetId ?? ""));
		}
		if (m.method === "Target.detachedFromTarget" && typeof m.params?.sessionId === "string") {
			room.inner.delete(m.params.sessionId);
			tab.inside.delete(m.params.sessionId);
		}
		// Bridge per-tab Page.download* events to root Browser.download* events so Playwright receives downloads.
		if (m.method === "Page.downloadWillBegin" && room.downloadPath && typeof m.params?.guid === "string" && SAFE_GUID.test(m.params.guid)) {
			const guid = m.params.guid as string;
			const frameId = typeof m.params.frameId === "string" && m.params.frameId ? m.params.frameId : tab.id;
			const url = typeof m.params.url === "string" ? m.params.url : "";
			const suggestedFilename = typeof m.params.suggestedFilename === "string" && m.params.suggestedFilename ? m.params.suggestedFilename : "download";
			// Emit Browser.downloadWillBegin immediately so Playwright knows the navigation became a download.
			const before = this.o.downloadDirs ? snapshotDownloadDirs(this.o.downloadDirs, suggestedFilename) : new Map<string, DirEntry>();
			room.downloads.set(guid, { guid, frameId, url, suggestedFilename, startedAt: Date.now(), before });
			this.send(room, { method: "Browser.downloadWillBegin", params: { frameId, guid, url, suggestedFilename } });
			if (room.downloadHook) {
				void fetch(`${room.downloadHook}/start`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ guid, suggestedFilename, browser: this.browser.name }),
					signal: AbortSignal.timeout(5_000),
				}).catch(() => {});
			}
		}
		if (m.method === "Page.downloadProgress" && typeof m.params?.guid === "string") {
			const dl = room.downloads.get(m.params.guid);
			if (dl && (m.params.state === "completed" || m.params.state === "canceled")) {
				room.downloads.delete(dl.guid);
				const totalBytes = typeof m.params.totalBytes === "number" ? m.params.totalBytes : 0;
				const receivedBytes = typeof m.params.receivedBytes === "number" ? m.params.receivedBytes : 0;
				if (m.params.state === "canceled") {
					this.send(room, { method: "Browser.downloadProgress", params: { guid: dl.guid, totalBytes, receivedBytes, state: "canceled" } });
				} else {
					void this.finishDownload(room, dl, totalBytes, receivedBytes);
				}
			}
		}
		// Where the tab is now, for whoever asks which tabs there are.
		if (!inner && m.method === "Page.frameNavigated" && !m.params?.frame?.parentId && typeof m.params?.frame?.url === "string") {
			tab.url = m.params.frame.url;
			tab.loader = m.params.frame.loaderId;
		}
		this.send(room, { method: m.method, params: m.params, sessionId: inner ?? tab.session });
	}

	private add(room: Room, tabId: number, targetInfo: any): Tab | undefined {
		if (typeof targetInfo?.targetId !== "string" || this.byTab.has(tabId)) return undefined;
		const tab: Tab = { id: targetInfo.targetId, tabId, session: `pine-${++this.n}`, title: String(targetInfo.title ?? ""), url: String(targetInfo.url ?? ""), prepared: new Map(), inside: new Map(), turn: 0 };
		room.tabs.push(tab);
		this.byTab.set(tabId, { room, tab });
		if (room.auto) this.announce(room, tab);
		return tab;
	}

	/** Page commands have no timeout. Once detached, the debugger may never answer them. */
	private detach(tab: Tab): void {
		this.byTab.delete(tab.tabId);
		tab.paused?.end(false);
		for (const [id, waiting] of this.asked) {
			if (waiting.tab !== tab) continue;
			clearTimeout(waiting.timer);
			this.asked.delete(id);
			waiting.reject(new Error("No session with given id"));
		}
	}

	/** One command to a tab. One that Chrome took from pine is waited for a while. */
	private async toTab(room: Room, tab: Tab, method: string, params: unknown, inner?: string): Promise<any> {
		const until = Date.now() + (this.o.patienceMs ?? PATIENCE_MS);
		const here = () => this.byTab.get(tab.tabId)?.tab === tab;
		for (;;) {
			if (tab.paused && !(await Promise.race([tab.paused.back, new Promise<boolean>((r) => setTimeout(r, Math.max(0, until - Date.now()), false).unref())]))) {
				throw new Error(here() ? HELD : "No session with given id");
			}
			if (inner && !room.inner.has(inner)) throw new Error("No session with given id");
			try {
				return (await this.ask({ do: "cdp", tabId: tab.tabId, ...(inner ? { sessionId: inner } : {}), method, params })).result ?? {};
			} catch (e) {
				const said = e instanceof Error ? e.message : String(e);
				const under = /Detached while handling/i.test(said);
				if (!under && !/Debugger is not attached|No tab with given id/i.test(said)) throw e;
				// The extension says a moment later what became of the tab.
				for (let i = 0; i < 25 && here() && !tab.paused; i++) await new Promise((r) => setTimeout(r, 20));
				if (!here() || !tab.paused || Date.now() >= until) throw e;
				if (!under) continue;
				// It was with the page already. A click or key that was cut off is not given twice.
				if (method.startsWith("Input.")) return {};
				throw new Error(INTERRUPTED);
			}
		}
	}

	/** Chrome took a tab from pine while it is still there. To Playwright it stays the same page, whose scripts' worlds are new when it is back. */
	private hold(tabId: number): void {
		const at = this.byTab.get(tabId);
		if (!at) return;
		const { room, tab } = at;
		// Taken again while it was being made ready: that starts over with the next `back`.
		tab.turn++;
		if (!tab.paused) {
			const { promise: back, resolve: end } = Promise.withResolvers<boolean>();
			tab.paused = { back, end };
		}
		for (const [id, waiting] of this.asked) {
			if (waiting.tab !== tab) continue;
			clearTimeout(waiting.timer);
			this.asked.delete(id);
			waiting.reject(new Error("Detached while handling command."));
		}
		for (const [sessionId, targetId] of tab.inside) {
			room.inner.delete(sessionId);
			this.send(room, { method: "Target.detachedFromTarget", params: { sessionId, targetId }, sessionId: tab.session });
		}
		tab.inside.clear();
	}

	/** The tab is back, with a session that knows nothing of the one before. */
	private async resume(tabId: number): Promise<void> {
		const at = this.byTab.get(tabId);
		const pause = at?.tab.paused;
		if (!at || !pause) return;
		const { room, tab } = at;
		const say = (method: string, params: unknown) => this.send(room, { method, params, sessionId: tab.session });
		const turn = ++tab.turn;
		const ask = async (method: string, params: unknown = {}) => (await this.ask({ do: "cdp", tabId, method, params }, 5000)).result ?? {};
		const { frameTree } = await ask("Page.getFrameTree");
		if (tab.turn !== turn) return;
		say("Runtime.executionContextsCleared", {});
		const main = frameTree.frame;
		if (tab.loader !== undefined && main.loaderId !== tab.loader) {
			// It went to another page while nobody looked.
			const tell = (tree: any, parentFrameId?: string) => {
				if (parentFrameId) say("Page.frameAttached", { frameId: tree.frame.id, parentFrameId });
				say("Page.frameNavigated", { frame: tree.frame, type: "Navigation" });
				for (const child of tree.childFrames ?? []) tell(child, tree.frame.id);
			};
			tell(frameTree);
			tab.loader = main.loaderId;
		} else if (`${main.url}${main.urlFragment ?? ""}` !== tab.url) say("Page.navigatedWithinDocument", { frameId: main.id, url: `${main.url}${main.urlFragment ?? ""}` });
		tab.url = `${main.url}${main.urlFragment ?? ""}`;
		for (const { method, params } of [...tab.prepared.values()]) {
			// One that the browser refuses now is not worth the tab.
			await ask(method, params).catch(() => {});
			if (tab.turn !== turn) return;
		}
		tab.paused = undefined;
		pause.end(true);
	}

	/** A tab is no longer this conversation's: closed, dragged out of the group, or the owner said so on the browser's bar. */
	private forget(tabId: number): void {
		const at = this.byTab.get(tabId);
		if (!at) return;
		const { room, tab } = at;
		this.detach(tab);
		const i = room.tabs.indexOf(tab);
		if (i >= 0) room.tabs.splice(i, 1);
		for (const [s, t] of room.inner) if (t === tab) room.inner.delete(s);
		this.send(room, { method: "Target.detachedFromTarget", params: { sessionId: tab.session, targetId: tab.id } });
		this.send(room, { method: "Target.targetDestroyed", params: { targetId: tab.id } });
	}

	/** Nobody works in a conversation's tabs any more. Unless it comes back, those its agent opened are closed later; the owner's stay. */
	private rest(key: string): void {
		this.wake(key);
		const timer = setTimeout(() => {
			this.resting.delete(key);
			void this.ask({ do: "clear", room: key }, 30_000).catch(() => {});
		}, this.o.tabsKeptMs ?? TABS_KEPT_MS);
		timer.unref();
		this.resting.set(key, timer);
	}

	private wake(key: string): void {
		clearTimeout(this.resting.get(key));
		this.resting.delete(key);
	}

	// ---- one conversation's browser ----------------------------------------------------------------

	private async connect(ws: WebSocket, req: IncomingMessage): Promise<void> {
		const at = this.named(req);
		if (!at || at.length !== 1) return void ws.close(1008, "not for you");
		const key = at[0];
		// The owner wants the tabs left open (`defaults.closeBrowserTabs` off).
		const keepTabs = new URL(req.url ?? "/", "http://host").searchParams.get("keep") === "1";
		const old = this.rooms.get(key);
		if (old) {
			old.ws?.close(1000, "another took its place");
			this.release(old);
		}
		let downloadPath: string | undefined;
		let downloadHook: string | undefined;
		try {
			const parsed = new URL(req.url ?? "/", "http://host");
			const dl = parsed.searchParams.get("downloads");
			if (dl && path.isAbsolute(dl) && fs.statSync(dl).isDirectory()) downloadPath = dl;
			const hook = parsed.searchParams.get("dlHook");
			if (hook && /^http:\/\/127\.0\.0\.1:\d+\/[0-9a-f]{64}$/.test(hook)) downloadHook = hook;
		} catch {}
		const room: Room = { key, tabs: [], inner: new Map(), ws, auto: false, downloadPath, downloadHook, downloads: new Map() };
		this.rooms.set(key, room);
		this.wake(key);
		const early: Buffer[] = [];
		const keep = (data: Buffer) => void early.push(data);
		ws.on("message", keep);
		ws.on("close", () => {
			// The browser server let go (pine stopped, the conversation rests): the tabs stay for a while, and nobody is attached.
			if (this.rooms.get(key) !== room) return;
			this.nextNewWindow.delete(key);
			this.release(room);
			this.rooms.delete(key);
			void this.ask({ do: "leave", room: key }, 30_000).catch(() => {});
			if (!keepTabs) this.rest(key);
		});
		try {
			// The tabs that are in this conversation's group already.
			const entered = await this.ask({ do: "enter", room: key, title: groupTitle(key) }, 30_000);
			if (this.rooms.get(key) !== room || room.ws !== ws) return;
			for (const t of Array.isArray(entered.tabs) ? entered.tabs : []) if (Number.isInteger(t?.tabId)) this.add(room, t.tabId, t.targetInfo);
		} catch {
			return void ws.close(1011, "the browser did not answer");
		}
		if (this.rooms.get(key) !== room || room.ws !== ws) return;
		ws.off("message", keep);
		ws.on("message", (data: Buffer) => void this.message(room, ws, data));
		for (const data of early) void this.message(room, ws, data);
	}

	/** Forgets a room's tabs here, without a word to Playwright (it is gone, or is told otherwise). */
	private release(room: Room): void {
		room.ws = undefined;
		room.downloadPath = undefined;
		room.downloadHook = undefined;
		room.downloads.clear();
		for (const tab of room.tabs) this.detach(tab);
		room.tabs = [];
		room.inner.clear();
	}

	/** Locate a file Chrome just finished downloading, copy it to Playwright's artifact folder, and report completion. */
	private async finishDownload(room: Room, dl: PendingDownload, totalBytes: number, receivedBytes: number): Promise<void> {
		const destDir = room.downloadPath;
		if (!destDir) {
			this.send(room, { method: "Browser.downloadProgress", params: { guid: dl.guid, totalBytes, receivedBytes, state: "canceled" } });
			return;
		}
		if (room.downloadHook) {
			try {
				const res = await fetch(`${room.downloadHook}/finish`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ guid: dl.guid, suggestedFilename: dl.suggestedFilename, browser: this.browser.name, startedAt: dl.startedAt, receivedBytes }),
					signal: AbortSignal.timeout(10_000),
				});
				if (!room.ws || room.downloadPath !== destDir) return;
				const ok = res.ok && ((await res.json().catch(() => ({}))) as { ok?: boolean }).ok === true;
				this.send(room, { method: "Browser.downloadProgress", params: { guid: dl.guid, totalBytes, receivedBytes, state: ok ? "completed" : "canceled" } });
				return;
			} catch {
				if (!room.ws || room.downloadPath !== destDir) return;
				this.send(room, { method: "Browser.downloadProgress", params: { guid: dl.guid, totalBytes, receivedBytes, state: "canceled" } });
				return;
			}
		}
		if (!this.o.downloadDirs) {
			this.send(room, { method: "Browser.downloadProgress", params: { guid: dl.guid, totalBytes, receivedBytes, state: "canceled" } });
			return;
		}
		const dirs = this.o.downloadDirs;
		let found: string | undefined;
		for (const waitMs of [0, 50, 100, 200, 400]) {
			if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
			if (!room.ws || room.downloadPath !== destDir) return;
			found = matchDownloadedFile(dirs, dl.suggestedFilename, dl.before, dl.startedAt, receivedBytes);
			if (found) break;
		}
		if (!found) {
			this.send(room, { method: "Browser.downloadProgress", params: { guid: dl.guid, totalBytes, receivedBytes, state: "canceled" } });
			return;
		}
		try {
			fs.copyFileSync(found, path.join(destDir, dl.guid));
			this.send(room, { method: "Browser.downloadProgress", params: { guid: dl.guid, totalBytes, receivedBytes, state: "completed" } });
		} catch {
			this.send(room, { method: "Browser.downloadProgress", params: { guid: dl.guid, totalBytes, receivedBytes, state: "canceled" } });
		}
	}

	private send(room: Room, message: unknown): void {
		if (room.ws?.readyState === 1) room.ws.send(JSON.stringify(message));
	}

	private info(tab: Tab) {
		return { targetId: tab.id, type: "page", title: tab.title, url: tab.url || "about:blank", attached: true, canAccessOpener: false, browserContextId: "pine" };
	}

	private announce(room: Room, tab: Tab): void {
		this.send(room, { method: "Target.attachedToTarget", params: { sessionId: tab.session, targetInfo: this.info(tab), waitingForDebugger: false } });
	}

	private async message(room: Room, ws: WebSocket, data: Buffer): Promise<void> {
		if (room.ws !== ws) return;
		let m: { id?: number; method?: string; params?: any; sessionId?: string };
		try {
			m = JSON.parse(String(data));
		} catch {
			return;
		}
		if (typeof m.id !== "number" || typeof m.method !== "string") return;
		const at = m.sessionId ? { sessionId: m.sessionId } : {};
		const reply = (result: unknown) => this.send(room, { id: m.id, result, ...at });
		const fail = (message: string) => this.send(room, { id: m.id, error: { code: -32000, message }, ...at });
		try {
			if (m.sessionId) {
				const own = room.tabs.find((t) => t.session === m.sessionId);
				const inner = own ? undefined : room.inner.get(m.sessionId);
				const tab = own ?? inner;
				if (!tab) return fail("No session with given id");
				if (NOT_IN_A_TAB.test(m.method)) return fail(`${m.method} is not available here`);
				if (m.method === "Page.navigate" && (typeof m.params?.url !== "string" || !goes(m.params.url))) {
					return fail("Page.navigate only allows http://, https://, or about:blank");
				}
				let params = m.params ?? {};
				if (m.method === "Runtime.evaluate" && typeof params.expression === "string" && params.expression.includes(COUNTS)) {
					params = { ...params, expression: params.expression.replace(COUNTS, COUNTS_ON) };
				}
				if (own && PREPARES.test(m.method)) {
					if (m.method.endsWith(".disable")) own.prepared.delete(m.method.replace(/disable$/, "enable"));
					else own.prepared.set(ADDS.test(m.method) ? `${m.method} ${JSON.stringify(params)}` : m.method, { method: m.method, params });
				}
				const result = await this.toTab(room, tab, m.method, params, inner ? m.sessionId : undefined);
				if (own && m.method === "Page.getFrameTree") own.loader ??= result.frameTree?.frame?.loaderId;
				return reply(result);
			}
			switch (m.method) {
				case "Browser.getVersion":
					return reply({ protocolVersion: "1.3", product: `Chrome/${this.browser.version}`, revision: "", userAgent: this.browser.agent, jsVersion: "" });
				case "Target.setAutoAttach":
					room.auto = true;
					reply({});
					for (const tab of room.tabs) this.announce(room, tab);
					return;
				case "Browser.setDownloadBehavior": {
					const behavior = m.params?.behavior;
					const dlPath = m.params?.downloadPath;
					if (behavior === "allowAndName" && typeof dlPath === "string" && path.isAbsolute(dlPath)) {
						try {
							room.downloadPath = fs.statSync(dlPath).isDirectory() ? dlPath : undefined;
						} catch {
							room.downloadPath = undefined;
						}
					} else {
						room.downloadPath = undefined;
					}
					return reply({});
				}
				case "Target.setDiscoverTargets":
				case "Target.activateTarget":
				case "Browser.setWindowBounds":
					return reply({});
				case "Target.getBrowserContexts":
					return reply({ browserContextIds: [] });
				case "Target.getTargets":
					return reply({ targetInfos: room.tabs.map((t) => this.info(t)) });
				case "Target.getTargetInfo": {
					const tab = room.tabs.find((t) => t.id === m.params?.targetId);
					return reply({ targetInfo: tab ? this.info(tab) : { targetId: "browser", type: "browser", title: "", url: "", attached: true, canAccessOpener: false } });
				}
				case "Browser.getWindowForTarget":
					return reply({ windowId: 1, bounds: { left: 0, top: 0, width: 1280, height: 800, windowState: "normal" } });
				case "Target.createTarget": {
					const url = typeof m.params?.url === "string" && goes(m.params.url) ? m.params.url : "about:blank";
					const newWindow = this.nextNewWindow.delete(room.key);
					const made = await this.ask({ do: "open", room: room.key, title: groupTitle(room.key), url, ...(newWindow ? { newWindow: true } : {}) }, 30_000);
					if (room.ws !== ws) return;
					const tab = this.add(room, made.tabId, made.targetInfo);
					return tab ? reply({ targetId: tab.id }) : fail("the browser opened no tab");
				}
				case "Target.closeTarget": {
					const tab = room.tabs.find((t) => t.id === m.params?.targetId);
					if (tab) {
						this.forget(tab.tabId);
						await this.ask({ do: "close", tabId: tab.tabId }, 30_000).catch(() => {});
					}
					return reply({ success: Boolean(tab) });
				}
				case "Browser.close":
					// The agent closed its browser: the tabs it opened go, the owner's stay in the group, and nobody is attached.
					reply({});
					for (const tab of [...room.tabs]) this.forget(tab.tabId);
					room.ws = undefined;
					this.rooms.delete(room.key);
					await this.ask({ do: "clear", room: room.key }, 30_000).catch(() => {});
					await this.ask({ do: "leave", room: room.key }, 30_000).catch(() => {});
					return;
			}
			fail(`${m.method} is not available here`);
		} catch (e) {
			fail(e instanceof Error ? e.message : String(e));
		}
	}
}

// ---- the browser's own way of talking to a host: a length, then that many bytes of JSON ---------------

/** Messages out of a stream of the browser's frames. */
export function frames(onMessage: (message: unknown) => void): (chunk: Buffer) => void {
	// Keep the four-byte header separate. A large screenshot should be copied once, not once per chunk.
	const header = Buffer.alloc(4);
	const parts: Buffer[] = [];
	let have = 0;
	let left = 0;
	return (chunk) => {
		let offset = 0;
		while (offset < chunk.length) {
			if (!left) {
				const n = chunk.copy(header, have, offset);
				have += n;
				offset += n;
				if (have < 4) return;
				have = 0;
				left = header.readUInt32LE(0);
			}
			const n = Math.min(left, chunk.length - offset);
			parts.push(chunk.subarray(offset, offset + n));
			offset += n;
			left -= n;
			if (left) return;
			const body = parts.length === 1 ? parts[0] : Buffer.concat(parts);
			parts.length = 0;
			try {
				onMessage(JSON.parse(body.toString("utf8")));
			} catch {}
		}
	};
}

/** One message as the browser's frames: one, or pieces of it where it is longer than the browser takes. */
export function framed(message: unknown, piece = PIECE): Buffer[] {
	const one = (body: Buffer) => {
		const head = Buffer.alloc(4);
		head.writeUInt32LE(body.length, 0);
		return Buffer.concat([head, body]);
	};
	const whole = Buffer.from(JSON.stringify(message), "utf8");
	if (whole.length <= piece) return [one(whole)];
	const id = crypto.randomBytes(8).toString("hex");
	// Cut where base64 cuts cleanly, so that the pieces join as text.
	const size = piece - (piece % 3);
	const n = Math.ceil(whole.length / size);
	return Array.from({ length: n }, (_, i) => {
		const data = whole.subarray(i * size, (i + 1) * size).toString("base64");
		return one(Buffer.from(JSON.stringify({ part: { id, i, n, data } })));
	});
}

/** The version of the extension that lies with this pine. */
export function extensionVersion(): string | undefined {
	try {
		const version = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "..", "extension", "manifest.json"), "utf8")).version;
		return typeof version === "string" ? version : undefined;
	} catch {
		return undefined;
	}
}

if (import.meta.main) {
	// Started by the browser: `chrome.ts <file to say where the door is> chrome-extension://<id>/`.
	const [file, ...rest] = process.argv.slice(2);
	const origin = rest.find((a) => a.startsWith("chrome-extension://"))?.match(/^chrome-extension:\/\/([a-p]{32})\/?$/)?.[1];
	if (!file || !origin || !EXTENSION_IDS.includes(origin)) {
		process.stderr.write("pine: this program is started by pine's browser extension, not by hand.\n");
		process.exit(1);
	}
	let beat: NodeJS.Timeout | undefined;
	const say = () => {
		try {
			// Two browsers with the extension are two hosts. The one that was there first keeps the place while it
			// says so; the other stands by and takes it when the first is gone.
			try {
				const there = JSON.parse(fs.readFileSync(file, "utf8"));
				if (there.pid !== process.pid && Number(there.until) > Date.now()) return;
			} catch {}
			fs.mkdirSync(path.dirname(file), { recursive: true });
			// Whole or not at all: a browser server may be reading at this moment.
			fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify({ url: host.url, until: Date.now() + 15_000, pid: process.pid, browser: host.browser.name, version: host.browser.version }), { mode: 0o600 });
			fs.renameSync(`${file}.${process.pid}.tmp`, file);
		} catch {}
	};
	const host = new ChromeHost((message) => void framed(message).forEach((frame) => process.stdout.write(frame)), {
		extension: extensionVersion(),
		onReady: () => {
			void host.start().then(() => {
				say();
				beat ??= setInterval(say, 5000);
			});
		},
	});
	const stop = () => {
		clearInterval(beat);
		try {
			// Only what this process wrote: another browser's host may have taken the place.
			if (JSON.parse(fs.readFileSync(file, "utf8")).pid === process.pid) fs.rmSync(file, { force: true });
		} catch {}
		host.close();
		process.exit(0);
	};
	process.stdin.on("data", frames((message) => host.fromExtension(message)));
	// The browser closed the pipe: the extension is gone, or the browser is.
	process.stdin.on("end", stop);
	process.stdin.on("error", stop);
	process.stdout.on("error", stop);
	process.on("SIGTERM", stop);
	process.on("SIGINT", stop);
}
