// The agent's browser in the app's own window. A conversation's browser is a set of tabs, each a
// WebContentsView: a page of the web in a renderer of its own, sandboxed, with no preload and no
// way to the app's page or to the main process. The panel beside the conversation shows the tab in
// front where the page says the panel is (show); the others are in no window and go on working.
//
// The agent drives these tabs as it drives any browser: pine's browser server (mcp/browser.ts)
// starts Playwright's server against this host instead of a Chromium of its own. What Playwright
// talks to is a browser made of the tabs' own debuggers (webContents.debugger), one per tab, behind
// a WebSocket on the loopback that answers only who says the word (`url` holds it). It reaches the
// tabs of the conversation the connection names and nothing else: never the app's own page, where
// the owner answers pine's questions. That is why this is not Chromium's remote debugging port,
// which would hand out every page of the app to whatever on this computer asked.
//
// Everything a tab loads goes through the guard proxy of the browser server that connected (its
// port comes with the connection), loopback included, and what goes around a proxy is switched off
// (BROWSER_SWITCHES, the WebRTC policy of each tab), as for the browser pine starts itself.
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { session as sessions, type BrowserWindow, type Session, WebContentsView } from "electron";
import { type WebSocket, WebSocketServer } from "ws";

/**
 * Chromium's switches for what goes around a proxy (mcp/browser.ts NO_WAY_AROUND), for the whole
 * app: its own page loads nothing from the web, and its main process talks through Node, not Chromium.
 * The loopback and localhost are left to resolve: the guard listens on one, a development page on the other.
 */
export const BROWSER_SWITCHES: Array<[string, string?]> = [
	["disable-quic"],
	["enforce-webrtc-ip-permission-check"],
	["host-resolver-rules", "MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost"],
	["dns-prefetch-disable"],
	["no-pings"],
];

/** Where a tab may go by itself (a link, a redirect, a script): the web, and an empty page. */
const goes = (url: string) => /^(https?:|about:blank|about:srcdoc)/i.test(url);

/** What a session of a tab may not ask for: other targets and the browser. Chromium refuses most of it there already. */
const NOT_IN_A_TAB = /^(Browser\.|Target\.(createTarget|attachToTarget|attachToBrowserTarget|getTargets|exposeDevToolsProtocol|createBrowserContext|disposeBrowserContext|getBrowserContexts|setRemoteLocations|autoAttachRelated|closeTarget|activateTarget)$)/;

/** The isolated world the steering glow is drawn in: apart from the page's own scripts and Playwright's. */
const WORLD = "pine-pointer";
/** CDP methods that actively steer a page (takeover & input, not read-only snapshots or screenshots). */
const STEER = /^(Input\.(dispatchMouseEvent|dispatchKeyEvent|dispatchTouchEvent|insertText)|Emulation\.setPageScaleFactor|Page\.(navigate|navigateToHistoryEntry|reload|handleJavaScriptDialog))$/;
/** How long the pmndre green viewport glow lingers after the last steering command, in milliseconds. */
const GLOW_MS = 5500;

/** Runs in the page's isolated world (WORLD) to draw or mask the pmndre green (#5de4c7) viewport glow. */
const PAINT_GLOW = `function(glowMs, mask) {
	let c = globalThis.pineGlow;
	if (typeof mask === "boolean") {
		if (c && c.host.isConnected) c.host.style.visibility = mask ? "hidden" : "";
		return;
	}
	if (!c || !c.host.isConnected) {
		if (glowMs <= 0) return;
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
		c = globalThis.pineGlow = { host, el, timer: 0 };
	}
	if (typeof glowMs === "number") {
		clearTimeout(c.timer);
		if (glowMs <= 0) c.el.classList.remove("on");
		else {
			c.el.classList.add("on");
			c.timer = setTimeout(() => c.el.classList.remove("on"), glowMs);
		}
	}
}`;

export interface BrowserTabAudio {
	audible: boolean;
	muted: boolean;
}

export interface BrowserRoomAudio {
	/** Per-tab audio state in tab order (matching `room.tabs`). */
	tabs: BrowserTabAudio[];
	/** True while at least one unmuted tab in this conversation is emitting audio. */
	audible: boolean;
	/** True while at least one tab in this conversation is muted. */
	muted: boolean;
}

/** Snapshot of conversations that currently have audible or muted embedded browser tabs, keyed by room (`"agent:session"`). */
export type BrowserAudioMap = Record<string, BrowserRoomAudio>;

interface Tab {
	/** Chromium's own id of the page target, which Playwright takes for its main frame's id. */
	id: string;
	view: WebContentsView;
	/** The session Playwright knows this tab by. */
	session: string;
	/** Isolated world executionContextId for the steering glow in the current document. */
	world?: number;
	/** Serialized overlay updates for this tab. */
	drawing: Promise<void>;
	/** Epoch ms until which the glow persists across main-frame navigations. */
	glowUntil: number;
	/** Whether Chromium focus emulation is keeping BeginMainFrame/rAF alive while the tab is detached or hidden. */
	emulatedFocus: boolean;
	/** Whether this tab is currently emitting audio (`audio-state-changed` / `isCurrentlyAudible()`). */
	audible: boolean;
	/** Whether this tab's audio output is currently muted (`setAudioMuted()` / `isAudioMuted()`). */
	muted: boolean;
	/** Detaches the `audio-state-changed` listener when the tab closes. */
	cleanupAudio?: () => void;
}

interface Room {
	key: string;
	tabs: Tab[];
	/** The sessions of frames and workers inside a tab, by the session Chromium gave them. */
	inner: Map<string, Tab>;
	ws?: WebSocket;
	auto: boolean;
	ses: Session;
	/** Whether the whole conversation's browser was muted, so newly opened tabs inherit mute until unmuted. */
	muted: boolean;
	/** Playwright's artifact folder from Browser.setDownloadBehavior (under os.tmpdir()). */
	downloadPath?: string;
}

export interface Bounds {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface BrowserHostPicture {
	url: string;
	bounds: Bounds;
}

interface ShownEntry {
	view: WebContentsView;
	key: string;
	visible: boolean;
	bounds: Bounds;
}

function sameBounds(a: Bounds, b: Bounds): boolean {
	return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export interface BrowserHostOptions {
	/** Called when a window's currently attached WebContentsView is claimed by another window. */
	onPreempted?: (win: BrowserWindow) => void;
	/** Called whenever any conversation's embedded browser audio or mute state changes. */
	onAudioChanged?: (audio: BrowserAudioMap) => void;
	/** Whether `win` is the window in front, by the app's own record of focus events (the system's focus is not settled under a virtual screen, nor for a window never shown). */
	inFront?: (win: BrowserWindow) => boolean;
}

export class BrowserHost {
	private readonly token = crypto.randomBytes(32).toString("hex");
	private readonly rooms = new Map<string, Room>();
	private httpServer?: http.Server;
	private server?: WebSocketServer;
	private started?: Promise<void>;
	private port = 0;
	private readonly shownByWindow = new Map<BrowserWindow, ShownEntry>();
	private readonly watchedWindows = new WeakSet<BrowserWindow>();
	private readonly htmlFullScreen = new WeakSet<BrowserWindow>();
	/** The last place the panel had: a tab that is made while nothing is shown is laid out for it. */
	private room: Bounds = { x: 0, y: 0, width: 560, height: 800 };
	private n = 0;
	private lastAudioJson = "{}";

	private readonly onPreempted?: (win: BrowserWindow) => void;
	private readonly onAudioChanged?: (audio: BrowserAudioMap) => void;
	private readonly inFront: (win: BrowserWindow) => boolean;

	constructor(options?: BrowserHostOptions) {
		this.onPreempted = options?.onPreempted;
		this.onAudioChanged = options?.onAudioChanged;
		this.inFront = options?.inFront ?? ((win) => win.isFocused());
	}

	/** Where a browser server connects, with the word: for the daemon alone, which hands it to its browser servers. */
	get url(): string | undefined {
		return this.port ? `ws://127.0.0.1:${this.port}/${this.token}` : undefined;
	}

	start(): Promise<void> {
		// A second window may ask while the first is still waiting for a port.
		if (this.started) return this.started;
		const httpServer = http.createServer((req, res) => void this.request(req, res).catch(() => res.destroy()));
		const server = new WebSocketServer({ server: httpServer, maxPayload: 64 * 1024 * 1024 });
		this.httpServer = httpServer;
		this.server = server;
		server.on("connection", (ws, req) => {
			ws.on("error", () => ws.terminate());
			void this.connect(ws, req).catch(() => ws.close(1011));
		});
		this.started = new Promise<void>((resolve, reject) => {
			// ws forwards the underlying HTTP server's errors, including listen failures.
			server.on("error", (error) => {
				if (this.server === server) this.close();
				reject(error);
			});
			// Closing during address lookup can cancel listen without emitting either listening or error.
			httpServer.once("close", () => reject(new Error("browser session closed")));
			httpServer.listen(0, "127.0.0.1", () => {
				if (this.server !== server) return;
				this.port = (httpServer.address() as { port: number }).port;
				resolve();
			});
		});
		return this.started;
	}

	/** Whether a conversation's browser is here, with a page: the panel shows it instead of pictures. */
	has(key: string): boolean {
		return (this.rooms.get(key)?.tabs.length ?? 0) > 0;
	}

	/** Current audible/muted snapshot across all conversations with active or muted embedded browser audio. */
	audioState(): BrowserAudioMap {
		const out: BrowserAudioMap = {};
		for (const [key, room] of this.rooms) {
			const tabs: BrowserTabAudio[] = room.tabs.map((t) => {
				const wc = t.view.webContents;
				const muted = wc.isDestroyed() ? t.muted : wc.isAudioMuted();
				t.muted = muted;
				return { audible: t.audible, muted };
			});
			const audible = tabs.some((t) => t.audible && !t.muted);
			const muted = tabs.some((t) => t.muted);
			if (audible || muted) out[key] = { tabs, audible, muted };
		}
		return out;
	}

	/** Mute or unmute a single tab (`index`) or every tab (`index === undefined`) of a conversation's browser. */
	setAudioMuted(key: string, muted: boolean, index?: number): BrowserAudioMap {
		const room = this.rooms.get(key);
		if (!room) return this.audioState();
		if (index !== undefined) {
			const tab = room.tabs[index];
			if (!tab) return this.audioState();
			const wc = tab.view.webContents;
			if (!wc.isDestroyed()) {
				wc.setAudioMuted(muted);
				tab.muted = wc.isAudioMuted();
				tab.audible = wc.isCurrentlyAudible();
			} else {
				tab.muted = muted;
			}
			if (!muted) room.muted = false;
		} else {
			room.muted = muted;
			for (const tab of room.tabs) {
				const wc = tab.view.webContents;
				if (!wc.isDestroyed()) {
					wc.setAudioMuted(muted);
					tab.muted = wc.isAudioMuted();
					tab.audible = wc.isCurrentlyAudible();
				} else {
					tab.muted = muted;
				}
			}
		}
		return this.emitAudio();
	}

	private emitAudio(): BrowserAudioMap {
		const next = this.audioState();
		const json = JSON.stringify(next);
		if (json !== this.lastAudioJson) {
			this.lastAudioJson = json;
			this.onAudioChanged?.(next);
		}
		return next;
	}

	private tabOf(key: string, view: WebContentsView): Tab | undefined {
		return this.rooms.get(key)?.tabs.find((t) => t.view === view);
	}

	/**
	 * A WebContentsView not attached to a visible BrowserWindow (panel closed, background tab, occluded/minimized window)
	 * pauses BeginMainFrame even with backgroundThrottling: false, stalling requestAnimationFrame and causing Playwright's
	 * actionability stability checks (browser_click, browser_hover, etc.) to time out. Emulated focus keeps rAF ticking
	 * while detached or unfocused, and yields to native OS focus when shown in a focused window.
	 */
	private setEmulatedFocus(tab: Tab | undefined, enabled: boolean): void {
		if (!tab || tab.emulatedFocus === enabled) return;
		tab.emulatedFocus = enabled;
		const wc = tab.view.webContents;
		if (wc.isDestroyed() || !wc.debugger.isAttached()) return;
		void wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled }).catch(() => {});
	}

	private syncWindowFocus(win: BrowserWindow): void {
		const entry = this.shownByWindow.get(win);
		if (!entry) return;
		const tab = this.tabOf(entry.key, entry.view);
		const nativeActive = entry.visible && !win.isDestroyed() && win.isVisible() && !win.isMinimized() && win.isFocused();
		this.setEmulatedFocus(tab, !nativeActive);
	}

	private watchWindow(win: BrowserWindow): void {
		if (this.watchedWindows.has(win)) return;
		this.watchedWindows.add(win);
		const sync = () => this.syncWindowFocus(win);
		const leaveHtmlFullScreen = () => {
			this.htmlFullScreen.delete(win);
		};
		win.on("focus", sync);
		win.on("blur", sync);
		win.on("show", sync);
		win.on("hide", sync);
		win.on("minimize", sync);
		win.on("restore", sync);
		// HTML fullscreen (e.g. a `<video>` in chat) lives in the main webContents, underneath child WebContentsViews.
		win.on("enter-html-full-screen", () => {
			this.htmlFullScreen.add(win);
			this.detach(win);
		});
		win.on("leave-html-full-screen", leaveHtmlFullScreen);
		win.on("leave-full-screen", leaveHtmlFullScreen);
		win.webContents.on("did-start-navigation", (details) => {
			if (details.isMainFrame && !details.isSameDocument) leaveHtmlFullScreen();
		});
		win.once("closed", leaveHtmlFullScreen);
	}

	private detachView(win: BrowserWindow, view: WebContentsView): void {
		if (!view.webContents.isDestroyed()) {
			try {
				view.setVisible(true);
			} catch {}
		}
		if (!win.isDestroyed()) {
			try {
				win.contentView.removeChildView(view);
			} catch {}
		}
	}

	/** Detaches any WebContentsView currently attached to `win` (e.g. on window close or switching away from local). */
	detach(win: BrowserWindow | undefined): void {
		if (!win) return;
		const current = this.shownByWindow.get(win);
		if (!current) return;
		this.detachView(win, current.view);
		this.shownByWindow.delete(win);
		this.setEmulatedFocus(this.tabOf(current.key, current.view), true);
	}

	/**
	 * The page in `win` says where the panel is and which tab is in front (the browser server's order, which
	 * is the order the tabs were made in). Passing `key` with no `bounds` and `index >= 0` temporarily hides
	 * that tab in place via `setVisible(false)` so overlays and tab switches avoid tearing down and
	 * re-compositing the native view. Passing `key` with no `bounds` and `index === -1` detaches only if `win`
	 * still holds that room (safe for unmounting inactive tabs). Passing `key === undefined` detaches any view.
	 */
	show(win: BrowserWindow | undefined, key: string | undefined, index: number, bounds: Bounds | undefined): boolean {
		const current = win ? this.shownByWindow.get(win) : undefined;
		if (!win || win.isDestroyed()) {
			if (current && win) {
				this.shownByWindow.delete(win);
				this.setEmulatedFocus(this.tabOf(current.key, current.view), true);
			}
			return false;
		}
		if (key !== undefined && !bounds) {
			if (index < 0) {
				if (current && current.key === key) {
					this.detachView(win, current.view);
					this.shownByWindow.delete(win);
					this.setEmulatedFocus(this.tabOf(current.key, current.view), true);
				}
				return false;
			}
			const tab = this.rooms.get(key)?.tabs[index];
			if (current && tab && current.view === tab.view) {
				if (current.visible) {
					current.view.setVisible(false);
					current.visible = false;
					this.setEmulatedFocus(tab, true);
				}
			}
			return false;
		}
		const tab = key !== undefined && bounds && !this.htmlFullScreen.has(win) ? this.rooms.get(key)?.tabs[index] : undefined;
		if (current && current.view !== tab?.view) {
			this.detachView(win, current.view);
			this.shownByWindow.delete(win);
			this.setEmulatedFocus(this.tabOf(current.key, current.view), true);
		}
		if (!tab || !bounds) return false;
		// A WebContentsView can only belong to one BrowserWindow at a time.
		for (const [ownerWin, entry] of [...this.shownByWindow]) {
			if (ownerWin === win || entry.view !== tab.view) continue;
			if (ownerWin.isDestroyed()) {
				this.shownByWindow.delete(ownerWin);
				continue;
			}
			// If the current owner is visibly showing it in front and the requester is not, keep it there so the requester falls back to canvas.
			if (entry.visible && this.inFront(ownerWin) && !this.inFront(win)) return false;
			this.detachView(ownerWin, tab.view);
			this.shownByWindow.delete(ownerWin);
			this.onPreempted?.(ownerWin);
		}
		this.room = bounds;
		const existing = this.shownByWindow.get(win);
		if (!existing) {
			tab.view.setVisible(true);
			win.contentView.addChildView(tab.view);
			tab.view.setBounds(bounds);
		} else {
			if (!sameBounds(existing.bounds, bounds)) tab.view.setBounds(bounds);
			if (!existing.visible) tab.view.setVisible(true);
		}
		this.shownByWindow.set(win, { view: tab.view, key: key!, visible: true, bounds });
		this.watchWindow(win);
		this.syncWindowFocus(win);
		return true;
	}

	/** The tab visibly in front in `win` as a lossless PNG data URL and its exact DIP bounds, for while the app's own overlays cover its place. */
	async picture(win: BrowserWindow | undefined): Promise<BrowserHostPicture | undefined> {
		const entry = win ? this.shownByWindow.get(win) : undefined;
		if (!entry || !entry.visible) return undefined;
		const wc = entry.view.webContents;
		if (wc.isDestroyed()) return undefined;
		const image = await wc.capturePage().catch(() => undefined);
		if (!image || image.isEmpty()) return undefined;
		return { url: `data:image/png;base64,${image.toPNG().toString("base64")}`, bounds: { ...entry.bounds } };
	}

	/** Puts the keys into the tab in front in `win`, after a click on the panel's own frame around it. */
	focus(win: BrowserWindow | undefined): void {
		const entry = win ? this.shownByWindow.get(win) : undefined;
		const wc = entry?.visible ? entry.view.webContents : undefined;
		if (wc && !wc.isDestroyed()) wc.focus();
	}

	close(): void {
		for (const room of this.rooms.values()) this.drop(room);
		this.shownByWindow.clear();
		// Neither HTTP closeAllConnections nor WebSocketServer.close ends upgraded sockets.
		for (const ws of this.server?.clients ?? []) ws.terminate();
		this.server?.close();
		this.httpServer?.closeAllConnections();
		this.httpServer?.close();
		this.server = undefined;
		this.httpServer = undefined;
		this.started = undefined;
		this.port = 0;
	}

	/**
	 * Fast owner-initiated navigation on an existing tab of a room: starts loading directly on the
	 * sandboxed WebContentsView (already behind the room's guard proxy) so the panel shows the page
	 * immediately instead of waiting for Playwright's load event and accessibility snapshot.
	 */
	private async request(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const json = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(value));
		if (req.headers.origin !== undefined || req.method !== "POST") return void json(403, { error: "not for you" });
		const url = new URL(req.url ?? "/", "http://host");
		const parts = url.pathname.slice(1).split("/");
		if (parts.length !== 3 || parts[2] !== "open") return void json(404, { error: "not found" });
		let word: string;
		let key: string;
		try {
			word = decodeURIComponent(parts[0]);
			key = decodeURIComponent(parts[1]);
		} catch {
			return void json(403, { error: "not for you" });
		}
		const said = Buffer.from(word);
		const ok = said.length === this.token.length && crypto.timingSafeEqual(said, Buffer.from(this.token));
		if (!ok || !key || key.length > 300) return void json(403, { error: "not for you" });
		let text = "";
		try {
			for await (const chunk of req) {
				text += chunk;
				if (text.length > 8192) return void json(413, { error: "too long" });
			}
		} catch {
			return void json(400, { error: "bad request" });
		}
		let parsed: { index?: unknown; url?: unknown };
		try {
			parsed = JSON.parse(text || "{}");
		} catch {
			return void json(400, { error: "bad json" });
		}
		const target = typeof parsed?.url === "string" ? parsed.url.trim() : "";
		if (!target || target.length > 2000 || !/^https?:\/\//i.test(target)) return void json(400, { error: "bad url" });
		const index = Number.isInteger(parsed.index) && (parsed.index as number) >= 0 ? (parsed.index as number) : 0;
		const tab = this.rooms.get(key)?.tabs[index];
		if (!tab || tab.view.webContents.isDestroyed()) return void json(404, { error: "no tab" });
		void tab.view.webContents.loadURL(target).catch(() => {});
		json(200, { ok: true });
	}

	// ---- one conversation's browser --------------------------------------------------------------

	private async connect(ws: WebSocket, req: IncomingMessage): Promise<void> {
		const url = new URL(req.url ?? "/", "http://host");
		let word: string | undefined;
		let key: string | undefined;
		try {
			[word, key] = url.pathname.slice(1).split("/").map((p) => decodeURIComponent(p));
		} catch {
			return void ws.close(1008, "not for you");
		}
		const proxy = Number(url.searchParams.get("proxy"));
		const said = Buffer.from(word ?? "");
		const ok = said.length === this.token.length && crypto.timingSafeEqual(said, Buffer.from(this.token));
		// A page in some browser that found the port says where it comes from; the browser server does not.
		if (!ok || req.headers.origin !== undefined || !key || key.length > 300 || !Number.isInteger(proxy) || proxy < 1 || proxy > 65535) return void ws.close(1008, "not for you");
		let room = this.rooms.get(key);
		if (room?.ws) room.ws.close(1000, "another took its place");
		if (!room) {
			const ses = sessions.fromPartition(`pine-browser-${crypto.createHash("sha256").update(key).digest("hex").slice(0, 24)}`, { cache: true });
			room = { key, tabs: [], inner: new Map(), auto: false, ses, muted: false };
			this.rooms.set(key, room);
			harden(ses, (event, item, wc) => this.handleDownload(room!, event, item, wc));
		}
		room.ws = ws;
		room.auto = false;
		room.downloadPath = undefined;
		const dl = url.searchParams.get("downloads");
		if (dl && path.isAbsolute(dl)) {
			try {
				const real = fs.realpathSync(dl);
				const tmp = fs.realpathSync(os.tmpdir());
				if (real.startsWith(tmp + path.sep) && fs.statSync(real).isDirectory()) room.downloadPath = real;
			} catch {}
		}
		const r = room;
		const messages: Buffer[] = [];
		const early = (data: Buffer) => void messages.push(data);
		ws.on("message", early);
		ws.on("close", () => {
			// The browser server let go (the agent closed the browser, pine stopped): its tabs end with it.
			if (r.ws === ws) this.drop(r);
		});
		// Nothing is loaded before the guard is in place.
		await room.ses.setProxy({ mode: "fixed_servers", proxyRules: `http://127.0.0.1:${proxy}`, proxyBypassRules: "<-loopback>" });
		ws.off("message", early);
		if (r.ws !== ws || ws.readyState !== 1) return;
		ws.on("message", (data: Buffer) => void this.message(r, ws, data));
		for (const data of messages) void this.message(r, ws, data);
	}

	/** A room's tabs end, and with them what the panel shows of it. */
	private drop(room: Room): void {
		for (const tab of [...room.tabs]) this.closeTab(room, tab);
		if (room.ws?.readyState === 1) room.ws.close();
		room.ws = undefined;
		this.rooms.delete(room.key);
		this.emitAudio();
	}

	private send(room: Room, message: unknown, ws = room.ws): void {
		if (ws === room.ws && ws?.readyState === 1) ws.send(JSON.stringify(message));
	}

	private info(tab: Tab) {
		const wc = tab.view.webContents;
		return { targetId: tab.id, type: "page", title: wc.isDestroyed() ? "" : wc.getTitle(), url: wc.isDestroyed() ? "" : wc.getURL() || "about:blank", attached: true, canAccessOpener: false, browserContextId: "pine" };
	}

	private announce(room: Room, tab: Tab): void {
		this.send(room, { method: "Target.attachedToTarget", params: { sessionId: tab.session, targetInfo: this.info(tab), waitingForDebugger: false } });
	}

	private async openTab(room: Room, url?: string): Promise<Tab> {
		const view = new WebContentsView({
			webPreferences: { session: room.ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, navigateOnDragDrop: false, spellcheck: false, backgroundThrottling: false, safeDialogs: true },
		});
		// A view belongs to the room only once its debugger is ready. Until then, even a failed
		// navigation or a room that closed during setup must release the native WebContents.
		try {
			return await this.attachTab(room, view, url);
		} catch (e) {
			this.closeView(view);
			throw e;
		}
	}

	private async attachTab(room: Room, view: WebContentsView, url?: string): Promise<Tab> {
		view.setBackgroundColor("#ffffff");
		view.setBounds(this.room);
		const wc = view.webContents;
		wc.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
		// A link that opens a window opens a tab of this browser, where the agent finds it.
		wc.setWindowOpenHandler(({ url: to }) => {
			if (goes(to)) void this.openTab(room, to).catch(() => {});
			return { action: "deny" };
		});
		const stay = (e: { url: string; preventDefault(): void }) => void (goes(e.url) || e.preventDefault());
		wc.on("will-navigate", stay);
		wc.on("will-redirect", stay);
		wc.on("will-frame-navigate", stay);
		wc.on("devtools-opened", () => wc.closeDevTools());
		// A tab without a page has no renderer, and its debugger answers nothing until it has one.
		await wc.loadURL("about:blank");
		// Electron otherwise clamps pinch and page-scale commands to 1×. Only the web
		// tab may magnify, never the surrounding Pine window.
		await wc.setVisualZoomLevelLimits(1, 5);
		if (this.rooms.get(room.key) !== room) throw new Error("browser session closed");
		wc.debugger.attach("1.3");
		const id = (await wc.debugger.sendCommand("Target.getTargetInfo")).targetInfo.targetId as string;
		// New tabs start detached: keep BeginMainFrame/rAF ticking until shown in a focused window.
		await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
		if (this.rooms.get(room.key) !== room || wc.isDestroyed() || !wc.debugger.isAttached()) throw new Error("browser session closed");
		if (room.muted) wc.setAudioMuted(true);
		const tab: Tab = {
			id,
			view,
			session: `pine-${++this.n}`,
			drawing: Promise.resolve(),
			glowUntil: 0,
			emulatedFocus: true,
			audible: wc.isCurrentlyAudible(),
			muted: wc.isAudioMuted(),
		};
		const onAudio = (e: Electron.Event<Electron.WebContentsAudioStateChangedEventParams>) => {
			const next = Boolean(e.audible);
			if (tab.audible === next) return;
			tab.audible = next;
			this.emitAudio();
		};
		wc.on("audio-state-changed", onAudio);
		tab.cleanupAudio = () => {
			if (!wc.isDestroyed()) wc.off("audio-state-changed", onAudio);
		};
		room.tabs.push(tab);
		this.emitAudio();
		wc.debugger.on("message", (_e, method: string, params: any, sessionId?: string) => {
			if (method === "Target.attachedToTarget" && params?.sessionId) room.inner.set(params.sessionId, tab);
			if (method === "Target.detachedFromTarget" && params?.sessionId) room.inner.delete(params.sessionId);
			if (!sessionId && method === "Page.frameNavigated" && !params?.frame?.parentId) {
				tab.world = undefined;
				if (tab.emulatedFocus && !wc.isDestroyed() && wc.debugger.isAttached()) {
					void wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
				}
				const left = tab.glowUntil - Date.now();
				if (left > 200) void this.paintGlow(tab, left, null);
			}
			// Never leak the overlay's isolated world to Playwright.
			if (method === "Runtime.executionContextCreated" && params?.context?.name === WORLD) return;
			this.send(room, { method, params, sessionId: sessionId || tab.session });
		});
		// If Chromium detaches the debugger unexpectedly, drop the tab cleanly so Playwright does not hang on a dead session.
		wc.debugger.once("detach", () => {
			if (room.tabs.includes(tab)) this.closeTab(room, tab);
		});
		// The page closed itself (window.close()), or its renderer is gone for good.
		wc.once("destroyed", () => this.forget(room, tab));
		if (room.auto) this.announce(room, tab);
		if (url && url !== "about:blank") void wc.loadURL(url).catch(() => {});
		return tab;
	}

	private forget(room: Room, tab: Tab): void {
		const at = room.tabs.indexOf(tab);
		if (at < 0) return;
		tab.cleanupAudio?.();
		tab.cleanupAudio = undefined;
		room.tabs.splice(at, 1);
		if (room.tabs.length === 0) room.muted = false;
		for (const [s, t] of room.inner) if (t === tab) room.inner.delete(s);
		for (const [win, entry] of [...this.shownByWindow]) {
			if (entry.view === tab.view) {
				this.detachView(win, tab.view);
				this.shownByWindow.delete(win);
			}
		}
		this.emitAudio();
		this.send(room, { method: "Target.detachedFromTarget", params: { sessionId: tab.session, targetId: tab.id } });
		this.send(room, { method: "Target.targetDestroyed", params: { targetId: tab.id } });
	}

	private closeTab(room: Room, tab: Tab): void {
		this.forget(room, tab);
		this.closeView(tab.view);
	}

	private closeView(view: WebContentsView): void {
		const wc = view.webContents;
		if (wc.isDestroyed()) return;
		try {
			if (wc.debugger.isAttached()) wc.debugger.detach();
		} catch {}
		if (!wc.isDestroyed()) wc.close();
	}

	private paintGlow(tab: Tab, glowMs: number | null, mask: boolean | null): Promise<void> {
		const next = tab.drawing.then(() => this.drawGlow(tab, glowMs, mask)).catch(() => {});
		tab.drawing = next;
		return next;
	}

	private async drawGlow(tab: Tab, glowMs: number | null, mask: boolean | null): Promise<void> {
		const wc = tab.view.webContents;
		if (wc.isDestroyed() || !wc.debugger.isAttached()) return;
		const args = [{ value: glowMs }, { value: mask }];
		// Bound overlay CDP calls so a JS dialog or stalled renderer never wedges Page.captureScreenshot behind tab.drawing.
		const send = <T>(method: string, params?: Record<string, unknown>) =>
			new Promise<T>((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error("overlay timeout")), 1000);
				wc.debugger
					.sendCommand(method, params)
					.then(
						(v) => (clearTimeout(timer), resolve(v as T)),
						(e) => (clearTimeout(timer), reject(e)),
					);
			});
		const call = (executionContextId: number) => send("Runtime.callFunctionOn", { functionDeclaration: PAINT_GLOW, executionContextId, arguments: args, silent: true });
		if (tab.world !== undefined) {
			try {
				await call(tab.world);
				return;
			} catch {
				tab.world = undefined;
			}
		}
		if (mask !== null) return;
		const { frameTree } = await send<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree");
		const { executionContextId } = await send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: WORLD });
		tab.world = executionContextId;
		await call(executionContextId);
	}

	private async message(room: Room, ws: WebSocket, data: Buffer): Promise<void> {
		if (room.ws !== ws) return;
		let m: { id?: number; method?: string; params?: any; sessionId?: string };
		try {
			m = JSON.parse(String(data));
		} catch {
			return;
		}
		if (typeof m?.id !== "number" || typeof m.method !== "string") return;
		const at = m.sessionId ? { sessionId: m.sessionId } : {};
		// A replacement connection can reuse command IDs while an old command is still in flight.
		const reply = (result: unknown) => this.send(room, { id: m.id, result, ...at }, ws);
		const fail = (message: string) => this.send(room, { id: m.id, error: { code: -32000, message }, ...at }, ws);
		try {
			if (m.sessionId) {
				const own = room.tabs.find((t) => t.session === m.sessionId);
				const inner = own ? undefined : room.inner.get(m.sessionId);
				const tab = own ?? inner;
				if (!tab || tab.view.webContents.isDestroyed()) return fail("No session with given id");
				if (NOT_IN_A_TAB.test(m.method)) return fail(`${m.method} is not available here`);
				if (m.method === "Page.navigate" && typeof m.params?.url === "string" && !goes(m.params.url)) {
					return fail("Page.navigate refused: only http(s) and about:blank URLs are allowed");
				}
				if (own && STEER.test(m.method)) {
					tab.glowUntil = Date.now() + GLOW_MS;
					void this.paintGlow(tab, GLOW_MS, null);
				}
				if (own && m.method === "Page.captureScreenshot" && tab.world !== undefined) {
					await this.paintGlow(tab, null, true);
					try {
						return reply(await tab.view.webContents.debugger.sendCommand(m.method, m.params ?? {}));
					} finally {
						await this.paintGlow(tab, null, false);
					}
				}
				return reply(await tab.view.webContents.debugger.sendCommand(m.method, m.params ?? {}, inner ? m.sessionId : undefined));
			}
			switch (m.method) {
				case "Browser.getVersion":
					return reply({ protocolVersion: "1.3", product: `Chrome/${process.versions.chrome}`, revision: "", userAgent: chromeAgent(), jsVersion: process.versions.v8 });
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
							const real = fs.realpathSync(dlPath);
							const tmp = fs.realpathSync(os.tmpdir());
							room.downloadPath = real.startsWith(tmp + path.sep) && fs.statSync(real).isDirectory() ? real : undefined;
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
					return reply({ windowId: 1, bounds: { left: 0, top: 0, width: this.room.width, height: this.room.height, windowState: "normal" } });
				case "Target.createTarget": {
					const url = typeof m.params?.url === "string" && goes(m.params.url) ? m.params.url : "about:blank";
					return reply({ targetId: (await this.openTab(room, url)).id });
				}
				case "Target.closeTarget": {
					const tab = room.tabs.find((t) => t.id === m.params?.targetId);
					if (tab) this.closeTab(room, tab);
					return reply({ success: Boolean(tab) });
				}
				case "Browser.close":
					reply({});
					return this.drop(room);
			}
			fail(`${m.method} is not available here`);
		} catch (e) {
			fail(e instanceof Error ? e.message : String(e));
		}
	}

	/** Route an embedded-tab download to Playwright's downloadPath when accepted, or cancel it safely. */
	private handleDownload(room: Room, _event: Electron.Event, item: Electron.DownloadItem, wc: Electron.WebContents): void {
		const tab = room.tabs.find((t) => t.view.webContents === wc);
		if (!tab || !room.ws || !room.downloadPath) {
			item.cancel();
			return;
		}
		const guid = crypto.randomUUID();
		const MAX_BYTES = 500 * 1024 * 1024;
		item.setSavePath(path.join(room.downloadPath, guid));
		this.send(room, { method: "Browser.downloadWillBegin", params: { frameId: tab.id, guid, url: item.getURL(), suggestedFilename: item.getFilename() } });
		item.on("updated", () => {
			if (item.getReceivedBytes() > MAX_BYTES || item.getTotalBytes() > MAX_BYTES) item.cancel();
		});
		item.once("done", (_e, state) => {
			this.send(room, { method: "Browser.downloadProgress", params: { guid, totalBytes: item.getTotalBytes(), receivedBytes: item.getReceivedBytes(), state: state === "completed" ? "completed" : "canceled" } });
		});
	}
}

/** The user agent of the Chrome this Electron is built on: what a page sees is a browser, not an app. */
function chromeAgent(): string {
	const os = process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : process.platform === "win32" ? "Windows NT 10.0; Win64; x64" : "X11; Linux x86_64";
	return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome.split(".")[0]}.0.0.0 Safari/537.36`;
}

type DownloadHandler = (event: Electron.Event, item: Electron.DownloadItem, wc: Electron.WebContents) => void;
const downloadHandlers = new WeakMap<Session, DownloadHandler>();

/** What a session of the agent's browser may do: ask for no permissions, route downloads only through Playwright. */
function harden(ses: Session, onDownload: DownloadHandler): void {
	ses.setUserAgent(chromeAgent());
	ses.setPermissionRequestHandler((_wc, _permission, answer) => answer(false));
	ses.setPermissionCheckHandler(() => false);
	ses.setDevicePermissionHandler(() => false);
	ses.setDisplayMediaRequestHandler((_req, answer) => answer({}));
	// Electron reuses the partition when the conversation's browser reconnects.
	const prev = downloadHandlers.get(ses);
	if (prev) ses.off("will-download", prev);
	downloadHandlers.set(ses, onDownload);
	ses.on("will-download", onDownload);
}
