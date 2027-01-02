// The app's main process. It owns three things the page must not: the daemon's token, the
// operating system (windows, menus, dialogs, notifications), and the child that is the daemon
// when this app had to start one. The page gets a narrow bridge (preload.ts) and nothing else.
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, type MenuItemConstructorOptions, nativeImage, nativeTheme, Notification, powerMonitor, protocol, safeStorage, screen, session, ShareMenu, shell, systemPreferences, Tray } from "electron";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { csc } from "../../src/csharp.ts";
import { parseLiveShareLink } from "../../src/live-links.ts";
import { parseNativeReferenceUrl } from "../../src/references.ts";
import { handleReleaseFallback } from "../../src/releases.ts";
import { buildVoice, buildVoiceWindows, Listening, NO_CSC, NOT_HERE, voiceTools, withCohere } from "../../src/tui/voice.ts";
import { findProgram, RECORDERS, thisComputer } from "../../src/tui/voice-linux.ts";
import { BROWSER_SWITCHES, type Bounds, BrowserHost } from "./browser-host.ts";
import type { AccessControl } from "../../src/access/control.ts";
import type { Cipher } from "../../src/access/host.ts";
import { ACCESS_FILE, type AccessChange, type AccessPrefs, type AccessState, pairAddress, parseAccessChange, readAccessPrefs } from "../../src/access/prefs.ts";
import { fileClipboardEntries } from "./clipboard-file.ts";
import { type Command, install, look, remove, said } from "./command.ts";
import { callDaemon, CANVAS_CSP, cleanDownloadName, DESIGN_CSP, downloadFromDaemon, followEvents, formatMediaRejection, isDownloadPath, mediaFromDaemon, pageCsp, pagePermits, VIEW_CSP } from "./daemon.ts";
import { NotificationCenter, type NotifyOptions } from "./notifications.ts";
import { cleanShareFileName, MAX_SHARE_TOTAL_BYTES, type ShareOutcome, validateSharePayload } from "./share.ts";
import { droppedHosts, notePrefs, readPrefsFile, setAside, writePrefsFile } from "./prefs-file.ts";
import { connect, connectSsh, expandHomePath, findPine, hostOf, type Launch, listLocalDaemons, type LocalDaemon, loginEnv, onPath, pineRoot, pineVersion, readHosts, runPine, samePath, type Service, ServiceError } from "./service.ts";
import { isPeerHost, localHomeLabel, localHomeOf, peerNameOf } from "../src/machines.ts";
import { fromWsl, initCommand, install as installIntoWsl, toWsl } from "./wsl.ts";
import { reconnectBackoff, wslDistros } from "../../src/remote.ts";
import type { RemoteSpeechOwner } from "../src/bridge.ts";
import { cleanSpeechLanguage, DesktopSpeaker, type SpeakOptions } from "./speech.ts";
import { DesktopNeuralTts } from "./neural-tts.ts";
import { VoiceModelManager } from "./voice-models.ts";
import { WakeWordManager } from "./wake-word.ts";
import { shellKeeps, Terminals } from "./terminal.ts";
import { DEFAULT_BADGE_COLOR, renderTrayIconPng, staysOpenWithoutWindows, TrayController, trayIconSizes } from "./tray.ts";
import { makeUpdater } from "./updater.ts";
import { ahead, DOWNLOADS, LATEST, lookForUpdate, type Update } from "./updates.ts";
import { cleanLook, type Look } from "../src/theme.ts";
import { applyLiveAppearance, cleanAppearance, defaultAppearance, isTranslucentMaterial, windowInitAppearance, type WindowAppearance } from "./window-appearance.ts";
import { compactFloatBounds, pickDodgeCorner, supportsComputerFloat, type FloatCorner, type FloatPoint } from "./computer-float.ts";
import { cascadeBounds, chromeOf, cleanBounds, cleanChromeLayout, cleanEnvSidebars, cleanNewWindowOptions, cleanTabDrag, cleanTabDragEnd, cleanWindowLayout, cleanWindows, fitBounds, insideRect, MAX_WINDOWS, sidebarOf, tearOffBounds, withEnvSidebar, type ChromeLayout, type EnvSidebar, type TabDrag, type NewWindowOptions, type WindowBounds, type WindowDraft, type WindowLayout, type WindowSnapshot, type WindowTabRef } from "./window-layout.ts";

// `pine` in a terminal, from an AppImage (command.ts): the link in the PATH leads to the AppImage
// itself, whose folder under /tmp is another one at every start, and its runtime says by which name
// it was started. Started as `pine`, this is not the app but the launcher it carries: the app's pine
// on the app's Node, with the terminal's arguments, its input and its output.
if (process.platform === "linux" && process.env.APPIMAGE && path.basename(process.env.ARGV0 ?? "") === "pine") {
	const done = spawnSync(path.join(process.resourcesPath, "bin", "pine"), process.argv.slice(1).filter((a) => a !== "--no-sandbox"), { stdio: "inherit" });
	process.exit(done.status ?? 1);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_ROOT = path.resolve(HERE, "..");
const DEV_URL = process.env.PINE_DESKTOP_DEV_URL || undefined;
/** Scheme and host of an address. (Node's own `origin` says "null" for a scheme of the app's own.) */
const originOf = (url: string) => {
	try {
		const u = new URL(url);
		return `${u.protocol}//${u.host}`;
	} catch {
		return "";
	}
};
const ORIGIN = DEV_URL ? originOf(DEV_URL) : "app://pine";
const isMac = process.platform === "darwin";
const isWindows = process.platform === "win32";
/**
 * Tests only: the app runs without a screen. Its window is made and drawn like any other and never
 * shown, so it takes no place on the owner's screen, no click, key or pointer of theirs reaches it,
 * and it never comes to the front; the app has no place in the Dock. The page goes on drawing as it
 * does in a window in front (`backgroundThrottling` below), and a test reads and drives it through
 * the debugger (test/support/app.ts, which also keeps the app from the owner's notifications,
 * clipboard and browser).
 */
const HEADLESS = Boolean(process.env.PINE_DESKTOP_HEADLESS);
if (HEADLESS && isMac) app.setActivationPolicy("accessory");
/*
 * Tests only: browser access runs on its stand-in (access/stand-in.ts), which needs no network;
 * the value is how long its phone waits before it uses a pairing's link, in milliseconds. The
 * keychain is Chromium's mock one then, so that a test never writes into the owner's keychain.
 */
const ACCESS_STAND_IN = process.env.PINE_DESKTOP_ACCESS_STAND_IN;
if (ACCESS_STAND_IN !== undefined) app.commandLine.appendSwitch("use-mock-keychain");
// The agent's browser is in this window (browser-host.ts): what goes around its proxy is switched off for the app.
for (const [name, value] of BROWSER_SWITCHES) app.commandLine.appendSwitch(name, value);

// A second set of windows and data for tests and for trying things out beside the real app.
if (process.env.PINE_DESKTOP_DATA) app.setPath("userData", path.resolve(process.env.PINE_DESKTOP_DATA));
// A build under a name of its own (PINE_APP_NAME in scripts/pack.mjs) stands beside the released app: its windows' data
// are its own, and it leaves alone what there is one of on a computer (the pine command, pine: addresses, the updates).
const APP_NAME = app.isPackaged ? app.getName() : "Pine";
const OWN_BUILD = APP_NAME !== "Pine";
if (OWN_BUILD && !process.env.PINE_DESKTOP_DATA) app.setPath("userData", path.join(app.getPath("appData"), APP_NAME));
app.setName(APP_NAME);
// Its notifications, its taskbar button and its installer's shortcut are one app on Windows: the appId pack.mjs gives it.
if (isWindows) app.setAppUserModelId("dev.pine.desktop");

protocol.registerSchemesAsPrivileged([
	// corsEnabled: the view frame (view.html) is sandboxed into an origin of its own, and loads its module scripts across it.
	{ scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
	{ scheme: "pine-media", privileges: { standard: true, secure: true, stream: true, bypassCSP: false } },
]);

// ---- preferences of the app itself (not pine's settings: those are the daemon's) -----------------

interface Prefs {
	/** Another pine home than ~/.pine. */
	home?: string;
	/** A daemon this app started goes on when the app quits. */
	keepRunning: boolean;
	/** Other machines whose pine the app can use, each a host for ssh (Settings > Environments). */
	hosts: string[];
	/** The one of them the app uses; none: the pine of this computer. */
	use?: string;
	notify: boolean;
	/** Whether a new conversation in a git repository starts in a worktree by default (Settings > General). */
	worktreeByDefault: boolean;
	/** How the sidebar indents rows under folders and agents (Settings > General and the sidebar view menu). */
	/** Optional BCP-47 speech language override for dictation & Read Aloud (unset = OS default / Android 14+ auto-switch). */
	voiceLanguage?: string;
	/** Whether hovering a conversation in the sidebar opens a preview card (Settings > Appearance). */
	hoverPreviews: boolean;
	/** Where clicked web links in conversations open by default (Settings > General). */
	openLinks: "pine" | "browser";
	/** Whether GitHub is asked for a newer app when this one starts. */
	updates: boolean;
	/** Whether a newer app is downloaded and installed when the app restarts or quits; off: the owner gets the link to its page. */
	autoUpdate: boolean;
	/** `pine` for a terminal was looked after once (see firstCommand): a link the owner removed stays removed. */
	commandTried: boolean;
	/**
	 * The theme the page was last drawn in, as pine resolved it and cleanLook made it safe: the window
	 * opens in it, and its frame (light or dark) and background follow it. None: pmndre.
	 */
	look?: Look;
	/** Backdrop translucency material and surface opacity for the app's windows (Settings > General). */
	appearance: WindowAppearance;
	bounds?: WindowBounds;
	/** Fallback chrome layout (sidebar, aside, view, order, widths, folded) used when reopening from zero windows. */
	layout?: ChromeLayout;
	/** Per-environment sidebar configuration (`host ?? ""` -> `EnvSidebar`), kept across environment switches and restarts. */
	envSidebars?: Record<string, EnvSidebar>;
	/** Open desktop windows persisted on quit and during normal operation, restored on next launch. */
	windows?: WindowSnapshot[];
	/** Browser access: on or off, the service's address, open at login (access/control.ts). The host key and the devices are a file of their own beside this one. */
	access: AccessPrefs;
}

const prefsFile = () => path.join(app.getPath("userData"), "prefs.json");
let prefs: Prefs = { keepRunning: false, hosts: [], notify: true, worktreeByDefault: true, hoverPreviews: true, openLinks: "pine", updates: true, autoUpdate: true, commandTried: false, appearance: defaultAppearance(process.platform), access: readAccessPrefs(undefined) };

/** Preferences shape exposed to renderer pages (omits main-process window geometry and snapshots). */
const publicPrefs = () => ({ ...prefs, bounds: undefined, layout: undefined, envSidebars: undefined, windows: undefined });

/**
 * Whether prefs.json may be written: not before it was read (what is in memory then is the defaults,
 * which would replace the owner's machines), and not over a file that could not be read and could
 * not be set aside.
 */
let prefsWritable = false;

/** Normalizes and validates a local pine home path from prefs/IPC (rejects flags, relative paths, control chars). */
function cleanHome(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.startsWith("-") || /[\x00-\x1f\x7f]/.test(trimmed)) return undefined;
	const expanded = expandHomePath(trimmed);
	if (!path.isAbsolute(expanded)) return undefined;
	return path.resolve(expanded);
}

function loadPrefs(): void {
	const read = readPrefsFile(prefsFile());
	if (read.unreadable) {
		const aside = setAside(prefsFile());
		notePrefs(prefsFile(), `prefs.json could not be read (${read.unreadable}): ${aside ? "set aside as prefs.json.unreadable, and the app starts from its defaults" : "left as it is, and nothing is saved over it until the app starts again"}`);
		prefsWritable = aside;
	} else prefsWritable = true;
	const raw = read.raw;
	if (raw) {
		const hosts = readHosts(raw.hosts);
		prefs = {
			home: cleanHome(raw.home),
			keepRunning: raw.keepRunning === true,
			hosts,
			use: undefined,
			notify: raw.notify !== false,
			worktreeByDefault: raw.worktreeByDefault !== false,
			voiceLanguage: cleanSpeechLanguage(raw.voiceLanguage),
			hoverPreviews: raw.hoverPreviews !== false,
			openLinks: raw.openLinks === "browser" ? "browser" : "pine",
			updates: raw.updates !== false,
			autoUpdate: raw.autoUpdate !== false,
			commandTried: raw.commandTried === true,
			look: cleanLook(raw.look),
			appearance: cleanAppearance(raw.appearance, process.platform),
			bounds: cleanBounds(raw.bounds),
			layout: cleanChromeLayout(raw.layout),
			envSidebars: cleanEnvSidebars(raw.envSidebars, hosts),
			windows: cleanWindows(raw.windows, hosts),
			access: readAccessPrefs(raw.access),
		};
		// Only a machine that is in the list (or a paired peer): what else might be written there is not connected to.
		if (typeof raw.use === "string" && (prefs.hosts.includes(raw.use) || isPeerHost(raw.use))) prefs.use = raw.use;
		for (const host of droppedHosts(raw.hosts, prefs.hosts)) notePrefs(prefsFile(), `machine ${host} left the list: it is not a host for ssh, or past the limit of 20`);
	}
	nativeTheme.themeSource = prefs.look?.kind ?? "dark";
}

/** The solid page color of a theme (pmndre's before there was one), used when no backdrop material is active. */
function solidBackground(look?: Look): string {
	return ((look ?? prefs.look)?.colors.bg ?? "#1b1e28").slice(0, 7);
}

/** Whether a window currently has a translucent/material backing (live on macOS/Windows, constructor-time on Linux). */
function isWindowTranslucent(transparent?: boolean): boolean {
	if (process.platform === "linux") return Boolean(transparent);
	return isTranslucentMaterial(prefs.appearance.material);
}

/**
 * How tall the bar along the top of the page is in the page's pixels (h-12: 3rem at the stock 16px root): off a
 * Mac the system draws its window controls over the page at its top right (titleBarOverlay), as tall as it. The
 * window counts in its own pixels, which are the page's times its zoom.
 */
const TITLE_BAR = 48;

/** The system's window controls off a Mac, in the theme's colors: transparent over a backdrop material, else on the bar's `sunk`. */
function windowControls(zoom = 1, look?: Look, transparent?: boolean): { color: string; symbolColor: string; height: number } {
	const colors = (look ?? prefs.look)?.colors;
	return {
		color: isWindowTranslucent(transparent) ? "#00000000" : (colors?.sunk ?? "#171922").slice(0, 7),
		symbolColor: (colors?.["text-muted"] ?? colors?.text ?? "#9ca2c2").slice(0, 7),
		height: Math.round(TITLE_BAR * zoom),
	};
}

/**
 * Zooms the page by a step as the menu's own roles do (undefined: back to its own size), and off a Mac fits the window's
 * controls to the bar, which grows and shrinks with the page: taller than it, they would cover the panels' top edge.
 */
function zoomBy(w: ManagedWindow | undefined, step: number | undefined): void {
	if (!w || w.win.isDestroyed()) return;
	const level = step === undefined ? 0 : w.win.webContents.getZoomLevel() + step;
	w.win.webContents.setZoomLevel(level);
	// (Right after, the window still says the zoom it had. A level is a power of 1.2, as Chromium counts it.)
	refreshWindowBackground(w, 1.2 ** level);
}

/** Repaints a window's background (and off a Mac its controls) for its own environment's theme without breaking active glass. */
function refreshWindowBackground(w: ManagedWindow, zoom?: number): void {
	if (w.win.isDestroyed()) return;
	if (!isWindowTranslucent(w.transparent)) w.win.setBackgroundColor(solidBackground(w.look));
	if (!isMac) w.win.setTitleBarOverlay(windowControls(zoom ?? w.win.webContents.getZoomFactor(), w.look, w.transparent));
}

function savePrefs(): void {
	if (!prefsWritable) return;
	try {
		writePrefsFile(prefsFile(), prefs);
	} catch {
		// a preference that is not kept is not worth an error
	}
}

// ---- the daemon --------------------------------------------------------------------------------

// One pine at a time: this computer's, or another machine's over SSH (Settings > Environments). The
// page knows only that there is one; which it is, it is told in the state (`host`, `label`).
type ServiceState = { status: "starting"; host?: string } | { status: "ready"; mode: string; started: boolean; home: string; version?: string; from: string; host?: string; label?: string; olderThan?: string } | { status: "error"; kind: ServiceError["kind"]; message: string; host?: string; passing?: boolean };

/**
 * The version of the pine this app runs (the one it carries, in a packed app) when a local daemon
 * it attached to says an older one, by the rule of the update check. A daemon the app started,
 * another machine's, or one on the same or a newer version: undefined.
 */
function olderThan(s: Service, host: string | undefined): string | undefined {
	if ((host && !localHomeOf(host)) || s.started || !s.version || !launch) return undefined;
	const mine = pineVersion(launch);
	return mine && ahead(mine, s.version) ? mine : undefined;
}

interface ManagedWindow {
	id: string;
	win: BrowserWindow;
	ready: boolean;
	focusedAt: number;
	terminalFocused: boolean;
	host?: string;
	service?: Service;
	state: ServiceState;
	round: number;
	reconnectTimer?: NodeJS.Timeout;
	bounds?: WindowBounds;
	layout?: WindowLayout;
	chromeLayout?: ChromeLayout;
	noTab?: boolean;
	initialTab?: WindowTabRef;
	initialDraft?: WindowDraft;
	pendingFolders: string[];
	pendingCommands: string[];
	pairingShown: boolean;
	look?: Look;
	/** True when this BrowserWindow was opened with `transparent: true` (Linux opt-in transparency). */
	transparent: boolean;
	badgeCount: number;
	tabKeys: Set<string>;
	/** Active floating compact mode while this computer's agent drives the desktop; holds pre-float geometry to restore. */
	computerFloat?: {
		savedBounds?: WindowBounds;
		wasMaximized: boolean;
		wasAlwaysOnTop: boolean;
		corner: FloatCorner;
	};
}

/** All open windows keyed by internal windowId ("w1", "w2", ...). */
const windows = new Map<string, ManagedWindow>();
/** All open windows keyed by `webContents.id` for O(1) IPC sender lookup. */
const byContents = new Map<number, ManagedWindow>();
let nextWindowId = 1;
let focusSeq = 1;

/** Returns the currently focused window, else the most recently focused open window, else the first open window. */
function focusedWindow(): ManagedWindow | undefined {
	let best: ManagedWindow | undefined;
	for (const w of windows.values()) {
		if (w.win.isDestroyed()) continue;
		if (w.win.isFocused()) return w;
		if (!best || w.focusedAt > best.focusedAt) best = w;
	}
	return best;
}

/** True when the user is currently in the Pine app (any open window is visible and focused). */
function anyWindowFocused(): boolean {
	for (const w of windows.values()) {
		if (!w.win.isDestroyed() && w.win.isVisible() && w.win.isFocused()) return true;
	}
	return false;
}

/** All open non-destroyed windows currently viewing `host` (`undefined` = this computer). */
function windowsForHost(host: string | undefined): ManagedWindow[] {
	const key = host ?? "";
	return [...windows.values()].filter((w) => !w.win.isDestroyed() && (w.host ?? "") === key);
}

/** The focused or most recently focused open window viewing `host`. */
function primaryWindowForHost(host: string | undefined): ManagedWindow | undefined {
	let best: ManagedWindow | undefined;
	for (const w of windowsForHost(host)) {
		if (w.win.isFocused()) return w;
		if (!best || w.focusedAt > best.focusedAt) best = w;
	}
	return best;
}

/** Remote hosts currently displayed across open windows (one entry per open remote window, so counts are preserved). */
function openHostsList(): string[] {
	return [...windows.values()].filter((w) => !w.win.isDestroyed() && w.host).map((w) => w.host!);
}

function sendTo(w: ManagedWindow | undefined, channel: string, ...args: unknown[]): void {
	if (w && !w.win.isDestroyed()) w.win.webContents.send(channel, ...args);
}

function broadcast(channel: string, ...args: unknown[]): void {
	for (const w of windows.values()) if (!w.win.isDestroyed()) w.win.webContents.send(channel, ...args);
}

function broadcastOpenHosts(): void {
	broadcast("pine:open-hosts", openHostsList());
}

function broadcastPrefs(): void {
	broadcast("pine:prefs-changed", publicPrefs());
}

let boundsSaveTimer: ReturnType<typeof setTimeout> | undefined;

function clearBoundsSaveTimer(): void {
	if (!boundsSaveTimer) return;
	clearTimeout(boundsSaveTimer);
	boundsSaveTimer = undefined;
}

function scheduleSaveWindows(): void {
	if (quitting) return;
	clearBoundsSaveTimer();
	boundsSaveTimer = setTimeout(() => {
		boundsSaveTimer = undefined;
		if (!quitting) savePrefs();
	}, 400);
}

/** Captures a window's normal rectangle plus maximized/fullScreen flags without overwriting its unmaximized size. */
function captureBounds(w: ManagedWindow): void {
	if (w.win.isDestroyed() || w.win.isMinimized() || w.computerFloat) return;
	const fullScreen = w.win.isFullScreen();
	const maximized = !fullScreen && w.win.isMaximized();
	const rect = fullScreen || maximized ? w.win.getNormalBounds() : w.win.getBounds();
	const base = rect.width > 300 && rect.height > 200 ? rect : w.bounds;
	if (!base) return;
	w.bounds = {
		...(base.x !== undefined ? { x: Math.round(base.x) } : {}),
		...(base.y !== undefined ? { y: Math.round(base.y) } : {}),
		width: Math.round(base.width),
		height: Math.round(base.height),
		...(maximized ? { maximized: true } : {}),
		...(fullScreen ? { fullScreen: true } : {}),
	};
}

function snapshotWindow(w: ManagedWindow): WindowSnapshot {
	return {
		...(w.bounds ? { bounds: w.bounds } : {}),
		...(w.host ? { host: w.host } : {}),
		...(w.layout
			? { layout: w.layout }
			: w.chromeLayout
				? { layout: { ...(w.host ? { host: w.host } : {}), tabs: [], active: 0, ...(w.noTab ? { noTab: true } : {}), code: false, ...w.chromeLayout } }
				: {}),
	};
}

function snapshotOpenWindows(): WindowSnapshot[] {
	return [...windows.values()].filter((w) => !w.win.isDestroyed()).map(snapshotWindow);
}

function persistOpenWindows(): void {
	clearBoundsSaveTimer();
	for (const w of windows.values()) captureBounds(w);
	prefs.windows = snapshotOpenWindows();
	savePrefs();
}

/** The agents' browsers, tracked per local BrowserWindow: for this computer's pine only, whose browser servers can reach it. */
const browsers = new BrowserHost({
	// The window focused last, by the focus events this app saw: the same order focusedWindow() falls back to.
	inFront: (win) => {
		let best: ManagedWindow | undefined;
		for (const w of windows.values()) if (!w.win.isDestroyed() && (!best || w.focusedAt > best.focusedAt)) best = w;
		return best?.win === win;
	},
	onPreempted: (win) => {
		if (!win.isDestroyed()) win.webContents.send("pine:browser-preempted");
	},
	onAudioChanged: (audio) => {
		for (const w of windowsForHost(undefined)) {
			if (w.service) sendTo(w, "pine:browser-audio", audio);
		}
	},
});
let launch: Launch | undefined;
let quitting = false;
type Dictation = { window: ManagedWindow; listening?: Listening };
let voice: Dictation | undefined;
type SpeechSession = { window: ManagedWindow; speaker: DesktopSpeaker };
type SpeechOwnerEntry = { window: ManagedWindow; info: RemoteSpeechOwner };
let speech: SpeechSession | undefined;
let speechOwner: SpeechOwnerEntry | undefined;
let voiceModels: VoiceModelManager | undefined;
let neuralTts: DesktopNeuralTts | undefined;
let wakeWord: WakeWordManager | undefined;
const stopSpeech = () => {
	const prev = speech;
	speech = undefined;
	prev?.speaker.dispose();
	wakeWord?.setPaused("speaking", false);
};
const broadcastSpeechOwner = () => {
	for (const w of windows.values()) {
		if (w.win.isDestroyed()) continue;
		sendTo(w, "pine:speech-owner", speechOwner && speechOwner.window !== w ? speechOwner.info : null);
	}
};
const clearSpeechOwner = (onlyWindow?: ManagedWindow) => {
	if (!speechOwner) return;
	if (onlyWindow && speechOwner.window !== onlyWindow) return;
	speechOwner = undefined;
	broadcastSpeechOwner();
};
function parseSpeechOwner(raw: unknown): RemoteSpeechOwner | null {
	if (!raw || typeof raw !== "object") return null;
	const o = raw as Record<string, unknown>;
	if (typeof o.agent !== "string" || !o.agent || typeof o.session !== "string" || !o.session) return null;
	return {
		agent: o.agent.slice(0, 120),
		session: o.session.slice(0, 120),
		title: typeof o.title === "string" ? o.title.slice(0, 200) : "",
		speaking: o.speaking === true,
		...(o.loading === true ? { loading: true } : {}),
	};
}

function hasVisibleWindow(): boolean {
	for (const w of windows.values()) {
		if (!w.win.isDestroyed() && w.win.isVisible() && !w.win.isMinimized()) return true;
	}
	return false;
}

function syncWakeWordVisibility(): void {
	wakeWord?.setPaused("hidden", !hasVisibleWindow());
}

/** `capture`, or Cohere Transcribe 2 fed by it, when `tui` (pine's src/tui) has its helper and there is a Node to run it. */
function cohereOr(capture: string, tui: string, language: string | undefined): string[] {
	const helper = [".js", ".ts"].map((ext) => path.join(tui, `voice-cohere-helper${ext}`)).find((f) => fs.existsSync(f));
	const node = launch && (launch.argv.length > 1 ? launch.argv[0] : onPath("node", launch.env));
	return helper && node ? withCohere(capture, language, { node, helper }) : [capture];
}

async function resolveWakePcmCommand(): Promise<string[]> {
	if (process.env.PINE_DESKTOP_WAKE_PCM) {
		return process.env.PINE_DESKTOP_WAKE_PCM.startsWith("[")
			? (JSON.parse(process.env.PINE_DESKTOP_WAKE_PCM) as string[]).map(String)
			: [process.env.PINE_DESKTOP_WAKE_PCM];
	}
	if (isMac) {
		launch ??= await findPine(APP_ROOT, RESOURCES);
		const source = path.join(pineRoot(launch) ?? "", "src", "tui", "voice.swift");
		if (!fs.existsSync(source)) throw new Error("Wake word could not start because the macOS voice helper source was not found. Update pine.");
		return [await buildVoice(path.join(app.getPath("userData"), "voice"), source), "--pcm"];
	}
	if (process.platform === "linux") {
		const dirs = [...new Set([...(process.env.PATH ?? "").split(":").filter((d) => path.isAbsolute(d)), "/usr/local/bin", "/usr/bin", "/bin"])];
		const rec = findProgram(["parecord", "arecord"], dirs, thisComputer());
		if (!rec) throw new Error("Wake word on Linux needs parecord (PulseAudio/PipeWire) or arecord (ALSA) installed.");
		const args = RECORDERS[path.basename(rec)] ?? [];
		return [rec, ...args];
	}
	throw new Error("On-device wake word is currently available on macOS and Linux.");
}

function ensureWakeWord(): WakeWordManager {
	if (!wakeWord) {
		wakeWord = new WakeWordManager(path.join(app.getPath("userData"), "voices", "wake-word"), {
			resolvePcmCommand: resolveWakePcmCommand,
			onState: (state) => {
				for (const w of windows.values()) sendTo(w, "pine:wake-word", state);
			},
			onTriggered: (event) => {
				const target =
					focusedWindow() ??
					[...windows.values()].find((w) => !w.win.isDestroyed() && w.win.isVisible() && !w.win.isMinimized()) ??
					[...windows.values()].find((w) => !w.win.isDestroyed());
				if (!target) return;
				if (target.win.isMinimized()) target.win.restore();
				target.win.show();
				target.win.focus();
				sendTo(target, "pine:wake-word-triggered", event);
			},
		});
		wakeWord.setPaused("hidden", !hasVisibleWindow());
		if (voice) wakeWord.setPaused("dictating", true);
		if (speech) wakeWord.setPaused("speaking", true);
	}
	return wakeWord;
}

function ensureVoiceModels(): { models: VoiceModelManager; neural: DesktopNeuralTts } {
	if (!voiceModels) {
		voiceModels = new VoiceModelManager(path.join(app.getPath("userData"), "voices"), {
			onChange: (state) => {
				for (const w of windows.values()) sendTo(w, "pine:voice-models", state);
			},
			onActiveChanged: () => {
				void neuralTts?.unload();
			},
			onBeforeDelete: async (packId) => {
				speech?.speaker.stop();
				await neuralTts?.unload(packId);
			},
		});
	}
	if (!neuralTts) neuralTts = new DesktopNeuralTts(voiceModels);
	return { models: voiceModels, neural: neuralTts };
}

/** The owner's terminal of each conversation (terminal.ts): their own shell, which ends with the app. */
// A block run with a Run button reports how it went to the page, which tells the conversation through the daemon.
const terminals = new Terminals(
	{
		data: (id, data, windowId) => sendTo(windows.get(windowId), "pine:term-data", id, data),
		exit: (id, code, windowId) => sendTo(windows.get(windowId), "pine:term-exit", id, code),
		run: (id, report, windowId) => sendTo(windows.get(windowId), "pine:term-run", id, report),
	},
	{ env: loginEnv, hooks: path.join(app.getPath("userData"), "shell-hooks"), shell: process.env.PINE_DESKTOP_SHELL ? [process.env.PINE_DESKTOP_SHELL] : undefined, stillRunningMs: Number(process.env.PINE_DESKTOP_STILL_RUNNING_MS) || undefined },
);

function setWindowState(w: ManagedWindow, next: ServiceState): void {
	w.state = next;
	sendTo(w, "pine:service", next);
}

interface ServiceStream {
	service: Service;
	abort: AbortController;
	connected: boolean;
	/** Unique open approval/question IDs on this environment, for deduplicated Dock/taskbar badges. */
	approvals: Set<string>;
	/** Bounded map of task ID -> "agent:session" populated from `agent/<agent>/started` events. */
	taskToKey: Map<number, string>;
}

/** One shared SSE subscriber per active environment (`""` for local, `host` for remote). */
const streams = new Map<string, ServiceStream>();

/** Quiet reconnect attempts kept in `"ready"` before surfacing a non-blocking passing error (matches Web and Mobile). */
const QUIET_TRIES = 3;

function clearReconnect(w: ManagedWindow): void {
	if (w.reconnectTimer) {
		clearTimeout(w.reconnectTimer);
		w.reconnectTimer = undefined;
	}
}

async function startService(w: ManagedWindow, opts?: { quiet?: boolean; attempt?: number }): Promise<void> {
	clearReconnect(w);
	const mine = ++w.round;
	const host = w.host;
	const envKey = host ?? "";
	const attempt = opts?.attempt ?? 0;
	const wasReady = w.state.status === "ready" && w.state.host === host;
	const wasPassingError = w.state.status === "error" && w.state.passing === true && w.state.host === host;
	const quiet = opts?.quiet === true && (wasReady || wasPassingError);
	w.service = undefined;
	if (!quiet) setWindowState(w, { status: "starting", host });
	try {
		const s = await hold(host);
		// Another machine was picked while this one connected, or the window closed: it stays held.
		if (mine !== w.round || w.win.isDestroyed()) return;
		w.service = s;
		setWindowState(w, { status: "ready", mode: s.mode, started: s.started, home: s.home, version: s.version, from: host ? (localHomeOf(host) ? (launch?.from ?? "") : host.startsWith("wsl:") ? `wsl ${host.slice(4)}` : peerNameOf(host) ? `peer ${peerNameOf(host)}` : `ssh ${host}`) : (launch?.from ?? ""), host: s.host, label: s.label, olderThan: olderThan(s, host) });
		const entry = ensureStream(envKey, s);
		sendTo(w, "pine:connection", entry.connected);
		if (!s.host) void refreshEmbeddedHost();
	} catch (e) {
		if (mine !== w.round || w.win.isDestroyed()) return;
		const kind = e instanceof ServiceError ? e.kind : "failed";
		const passing = e instanceof ServiceError && e.passing && Boolean(host && !localHomeOf(host));
		const message = e instanceof Error ? e.message : String(e);
		const keepQuiet = quiet && passing && wasReady && attempt + 1 < QUIET_TRIES;
		if (!keepQuiet) setWindowState(w, { status: "error", kind, message, host, ...(passing ? { passing: true } : {}) });
		if (passing && !quitting) {
			w.reconnectTimer = setTimeout(() => {
				w.reconnectTimer = undefined;
				if (mine !== w.round || w.win.isDestroyed() || quitting) return;
				void startService(w, { quiet: quiet || wasReady || wasPassingError, attempt: attempt + 1 });
			}, reconnectBackoff(attempt));
		}
	}
}

/** Handles a dead remote tunnel or lost daemon stream once, detaching it and quietly reconnecting every window viewing it. */
function handleLostService(envKey: string, s: Service, entry?: ServiceStream): void {
	if (quitting) return;
	const activeEntry = streams.get(envKey);
	const isHeld = held.get(envKey) === s;
	const isStream = entry ? activeEntry === entry : activeEntry?.service === s;
	if (!isHeld && !isStream) return;
	if (isHeld) {
		connecting.delete(envKey);
		held.delete(envKey);
	}
	if (isStream && activeEntry) {
		activeEntry.abort.abort();
		if (activeEntry.connected) {
			activeEntry.connected = false;
			for (const w of windowsForHost(s.host)) if (w.service === s) sendTo(w, "pine:connection", false);
		}
		streams.delete(envKey);
		refreshBadges();
	}
	void letGo(s);
	for (const w of windowsForHost(s.host)) if (w.service === s) void startService(w, { quiet: true });
}

/** After OS wake from sleep, nudge any pending remote reconnect backoff and probe live remote tunnels immediately. */
async function wakeRemotes(): Promise<void> {
	if (quitting) return;
	const probed = new Set<string>();
	for (const w of windows.values()) {
		if (w.win.isDestroyed() || isLocalEnv(w.host)) continue;
		if (w.reconnectTimer) {
			const inPlace = (w.state.status === "ready" || (w.state.status === "error" && w.state.passing === true)) && w.state.host === w.host;
			void startService(w, { quiet: inPlace });
			continue;
		}
		const s = w.service;
		const envKey = w.host ?? "";
		if (s && !probed.has(envKey)) {
			probed.add(envKey);
			void answers(s).then((alive) => {
				if (!alive && !quitting && held.get(envKey) === s) handleLostService(envKey, s);
			});
		}
	}
}

/** The pines this app holds: this computer's ("") and each environment it used, by host. */
const held = new Map<string, Service>();

/** Keeps the local daemon's embedded browser host lease fresh from the main process, never throttled by background renderers or sleep. */
async function refreshEmbeddedHost(): Promise<void> {
	if (quitting) return;
	const local = held.get("");
	if (!local || local.host) return;
	await browsers.start().catch(() => {});
	if (quitting || held.get("") !== local || !browsers.url) return;
	await callDaemon(local, "POST", "/browser/embedded", { host: browsers.url }).catch(() => {});
}

let focusHeartbeatTimer: ReturnType<typeof setInterval> | undefined;

/** Reports Desktop window focus state to connected daemons so mobile push smart suppression knows when the user is active on the Mac. */
function syncPushFocus(): void {
	if (quitting) return;
	const focusedHosts = new Set<string>();
	for (const w of windows.values()) {
		if (!w.win.isDestroyed() && w.win.isVisible() && w.win.isFocused()) focusedHosts.add(w.host ?? "");
	}
	for (const [hostKey, service] of held) {
		void callDaemon(service, "POST", "/ui/push/focus", { clientId: "desktop", focused: focusedHosts.has(hostKey) }).catch(() => {});
	}
	if (focusedHosts.size > 0) {
		if (!focusHeartbeatTimer) {
			focusHeartbeatTimer = setInterval(() => {
				if (quitting || !anyWindowFocused()) {
					if (focusHeartbeatTimer) {
						clearInterval(focusHeartbeatTimer);
						focusHeartbeatTimer = undefined;
					}
					return;
				}
				syncPushFocus();
			}, 25_000);
			focusHeartbeatTimer.unref?.();
		}
	} else if (focusHeartbeatTimer) {
		clearInterval(focusHeartbeatTimer);
		focusHeartbeatTimer = undefined;
	}
}
/** In-flight connection attempts keyed by `host ?? ""` so concurrent callers share one connection. */
const connecting = new Map<string, Promise<Service>>();
/** Other running local daemons spotted by `pine list --json`, keyed by their `local:<path>` host id. */
const discoveredLocal = new Map<string, LocalDaemon>();

/** The WSL distribution for a host string, if it names one. */
const wslOf = (host: string | undefined) => (host?.startsWith("wsl:") ? host.slice(4) : undefined);

/** Whether an environment runs on this computer (the primary home or another `local:<path>` home). */
const isLocalEnv = (host: string | undefined) => !host || Boolean(localHomeOf(host));

/** Whether a held Service is on another machine (SSH or WSL), as opposed to a local home on this computer. */
const isRemoteService = (s: Service | undefined) => Boolean(s?.host && !localHomeOf(s.host));

/** The primary local home path this app uses when no environment host is selected. */
const primaryHome = () => path.resolve(expandHomePath(prefs.home ?? process.env.PINE_HOME ?? "~/.pine"));

/** Whether a window may switch to `host`: primary local, a saved environment, a paired peer (`peer:<name>`), or a running local daemon discovered by the main process. */
const isKnownHost = (host: string | undefined) => host === undefined || prefs.hosts.includes(host) || isPeerHost(host) || (Boolean(localHomeOf(host)) && discoveredLocal.has(host));

/** A path of this computer as the daemon for `host` knows it: the same, or under /mnt in WSL (undefined where WSL cannot reach it). */
const forDaemon = (host: string | undefined, p: string) => {
	const d = wslOf(host);
	return d ? toWsl(p, d) : p;
};

/**
 * The pine of an environment (none: this computer's primary home) as the app holds it: the one held
 * from before when it answers still, else one made anew and held. Windows use it, and browser access
 * for this computer's primary home, also while a window shows another environment's pine.
 */
async function hold(host: string | undefined): Promise<Service> {
	const key = host ?? "";
	const inflight = connecting.get(key);
	if (inflight) return inflight;
	// Forgetting a host or changing the primary home invalidates even an unfinished connection.
	const current = () => !quitting && !installing && connecting.get(key) === work;
	const cancelled = () => new ServiceError("failed", "The connection was cancelled.");
	const work: Promise<Service> = Promise.resolve().then(async () => {
		const s = held.get(key);
		if (s) {
			const alive = await answers(s);
			if (!current() || held.get(key) !== s) throw cancelled();
			if (alive) return s;
			held.delete(key);
			void letGo(s);
		}
		const localHome = localHomeOf(host);
		const peerName = peerNameOf(host);
		let made: Service;
		if (peerName) {
			const local = await hold(undefined);
			if (!current()) throw cancelled();
			const proxyBase = `${local.base}/peers/proxy/${encodeURIComponent(peerName)}`;
			let info: { home?: string; version?: string } = {};
			try {
				const res = await fetch(`${proxyBase}/_info`, {
					headers: { authorization: `Bearer ${local.token}` },
					signal: AbortSignal.timeout(12_000),
				});
				const data = (await res.json().catch(() => ({}))) as { home?: string; version?: string; error?: string };
				if (!res.ok) {
					const msg =
						res.status === 403
							? `${peerName} only allows chat, not switching. On ${peerName}, open Settings > Pair and set it to "Full control (my computer)".`
							: data.error || `Could not reach ${peerName} (HTTP ${res.status}).`;
					throw new ServiceError("ssh", msg, res.status === 503 || res.status === 502);
				}
				info = data;
			} catch (e) {
				if (e instanceof ServiceError) throw e;
				throw new ServiceError("ssh", `${peerName} is offline (${e instanceof Error ? e.message : e}).`, true);
			}
			if (!current()) throw cancelled();
			made = {
				base: proxyBase,
				token: local.token,
				mode: `on ${peerName}`,
				started: false,
				home: `${peerName}:${info.home || "~/.pine"}`,
				version: info.version,
				host,
				label: peerName,
				stop: async () => {},
			};
		} else if (host && !localHome) {
			const env = await loginEnv();
			if (!current()) throw cancelled();
			made = await connectSsh(host, env);
		} else {
			launch = await findPine(APP_ROOT, RESOURCES);
			if (!current()) throw cancelled();
			made = await connect(launch, {
				home: localHome ?? prefs.home ?? process.env.PINE_HOME,
				keep: prefs.keepRunning,
				...(localHome ? { host, label: localHomeLabel(host!) } : {}),
			});
		}
		if (!current()) {
			await made.stop(true);
			throw cancelled();
		}
		held.set(key, made);
		return made;
	});
	connecting.set(key, work);
	try {
		return await work;
	} finally {
		if (connecting.get(key) === work) connecting.delete(key);
	}
}

/** Whether a pine still answers: one on another machine may have lost its connection meanwhile. */
const answers = (s: Service) => fetch(`${s.base}/health`, { headers: { authorization: `Bearer ${s.token}` }, signal: AbortSignal.timeout(2500) }).then((r) => {
	void r.body?.cancel().catch(() => {});
	return r.ok;
}, () => false);

/** Lets go of a pine: the SSH connection to another machine ends (and a pine it started there); one this app started here stops, unless it is to go on. */
async function letGo(s: Service | undefined): Promise<void> {
	if (isRemoteService(s) || (s?.started && !prefs.keepRunning)) await s?.stop();
}

/** Enters or exits compact floating computer-use mode for a local window, excluding it from OS screenshots while floating. */
function setComputerFloat(w: ManagedWindow, active: boolean): boolean {
	if (w.win.isDestroyed()) return false;
	if (active) {
		if (w.computerFloat) return true;
		if (HEADLESS || !supportsComputerFloat(process.platform) || !isLocalEnv(w.host) || w.win.isFullScreen()) return false;
		captureBounds(w);
		const saved = {
			savedBounds: w.bounds ? { ...w.bounds } : undefined,
			wasMaximized: w.win.isMaximized(),
			wasAlwaysOnTop: w.win.isAlwaysOnTop(),
			corner: "top-right" as FloatCorner,
		};
		// Set before resizing so move/resize listeners do not overwrite the owner's persisted bounds.
		w.computerFloat = saved;
		if (saved.wasMaximized) w.win.unmaximize();
		const display = screen.getDisplayMatching(w.win.getBounds());
		const next = compactFloatBounds(display.workArea, saved.corner);
		// On macOS, ScreenCaptureKit excludes floating Pine windows per-capture so screen recordings still show Pine.
		// On Windows, there is no per-caller window exclusion API, so use WDA_EXCLUDEFROMCAPTURE while floating.
		if (!isMac) w.win.setContentProtection(true);
		w.win.setBounds(next, isMac);
		w.win.setAlwaysOnTop(true, "floating");
		if (isMac) w.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
		sendTo(w, "pine:computer-float", true);
		return true;
	}
	const saved = w.computerFloat;
	if (!saved) return false;
	w.computerFloat = undefined;
	w.win.setAlwaysOnTop(saved.wasAlwaysOnTop);
	if (isMac) w.win.setVisibleOnAllWorkspaces(false);
	if (!isMac) w.win.setContentProtection(false);
	if (saved.savedBounds) {
		const displays = screen.getAllDisplays().map((d) => d.workArea);
		const primary = screen.getPrimaryDisplay()?.workArea;
		const workAreas = primary ? [primary, ...displays.filter((wa) => wa !== primary)] : displays;
		const fit = fitBounds(saved.savedBounds, workAreas);
		if (fit.x !== undefined && fit.y !== undefined) {
			w.win.setBounds({ x: fit.x, y: fit.y, width: fit.width, height: fit.height }, isMac);
		} else {
			w.win.setSize(fit.width, fit.height, isMac);
		}
	}
	if (saved.wasMaximized) w.win.maximize();
	sendTo(w, "pine:computer-float", false);
	return false;
}

/** Moves any floating compact window out of the way when the computer helper targets a point underneath it. */
function dodgeComputerFloat(points: readonly FloatPoint[]): void {
	if (!points.length) return;
	for (const w of windows.values()) {
		if (!w.computerFloat || w.win.isDestroyed()) continue;
		const current = w.win.getBounds();
		const display = screen.getDisplayMatching(current);
		const nextCorner = pickDodgeCorner(current, display.workArea, points, w.computerFloat.corner);
		if (!nextCorner) continue;
		w.computerFloat.corner = nextCorner;
		// Instant reposition (no animation) so the helper's hit-test re-check sees the target unobstructed immediately.
		w.win.setBounds(compactFloatBounds(display.workArea, nextCorner), false);
	}
}

/** Changes which environment a single window views without affecting any other open window. */
async function useInWindow(w: ManagedWindow, host: string | undefined): Promise<void> {
	if (!isKnownHost(host)) throw new Error("That environment is not in the list. Add it in Settings > Environments.");
	if (host === w.host && w.service) return;
	if (!isLocalEnv(host) && w.computerFloat) setComputerFloat(w, false);
	const prevHost = w.host;
	const wasPrimary = !w.host;
	const wasLocal = isLocalEnv(w.host);
	notifications.dismissWindow(w.id);
	cancelTabDrag(w);
	if (w.layout) prefs.envSidebars = { ...prefs.envSidebars, [prevHost ?? ""]: sidebarOf(w.layout) };
	w.host = host;
	w.layout = undefined;
	if (w.chromeLayout) w.chromeLayout = withEnvSidebar(w.chromeLayout, prefs.envSidebars?.[host ?? ""]);
	w.tabKeys.clear();
	w.badgeCount = 0;
	if (!host || prefs.hosts.includes(host) || isPeerHost(host)) prefs.use = host;
	persistOpenWindows();
	broadcastOpenHosts();
	// Detach this window's embedded browser when leaving the primary local pine, and close this window's local terminals when changing environments.
	if (wasPrimary && host) browsers.detach(w.win);
	if (wasLocal) {
		terminals.closeWindow(w.id);
		w.terminalFocused = false;
	}
	pruneStreams();
	await startService(w);
}

/** Starts or reuses the single shared SSE subscriber for an active `Service` and fans out events to its windows. */
function ensureStream(envKey: string, s: Service): ServiceStream {
	const existing = streams.get(envKey);
	if (existing && existing.service === s) return existing;
	existing?.abort.abort();
	const abort = new AbortController();
	const entry: ServiceStream = { service: s, abort, connected: false, approvals: new Set(), taskToKey: new Map() };
	streams.set(envKey, entry);
	// If the underlying SSH/WSL process ends by itself, reconnect immediately instead of waiting for 5 SSE timeouts.
	if (s.ended && isRemoteService(s)) {
		void s.ended.then(() => handleLostService(envKey, s, entry));
	}
	followEvents(s, abort.signal, {
		batch: (events) => {
			let badgeChanged = false;
			let refreshAccess = false;
			let refreshAccessAsked = false;
			const targets = windowsForHost(s.host).filter((w) => w.service === s);
			const perWindow = new Map<ManagedWindow, unknown[]>();
			for (const ev of events as Array<{ topic?: string; payload?: Record<string, unknown> }>) {
				const p = ev?.payload ?? {};
				const topic = ev?.topic;
				if (envKey === "" && typeof topic === "string" && topic.startsWith("access/")) {
					if (topic === "access/changed") refreshAccess = true;
					else if (topic === "access/paired") {
						notifyPaired(typeof p.name === "string" && p.name ? p.name : "Device");
						refreshAccess = true;
					} else if (topic === "access/asked") {
						refreshAccess = true;
						refreshAccessAsked = true;
					}
					continue;
				}
				if (typeof topic === "string" && topic.startsWith("agent/") && topic.endsWith("/started")) {
					const agentFromTopic = topic.slice("agent/".length, -"/started".length);
					const agent = typeof p.agent === "string" && p.agent ? p.agent : agentFromTopic;
					if (agent && typeof p.task === "number" && typeof p.session === "string" && p.session) {
						entry.taskToKey.delete(p.task);
						entry.taskToKey.set(p.task, `${agent}:${p.session}`);
						if (entry.taskToKey.size > 500) {
							const oldest = entry.taskToKey.keys().next().value;
							if (oldest !== undefined) entry.taskToKey.delete(oldest);
						}
					}
				}
				if (topic === "approval/requested" && typeof p.id === "string") {
					if (!entry.approvals.has(p.id)) {
						entry.approvals.add(p.id);
						badgeChanged = true;
					}
				} else if (topic === "approval/decided" && typeof p.id === "string") {
					if (entry.approvals.delete(p.id)) badgeChanged = true;
					notifications.dismissApproval(envKey, p.id);
				}
				let recipients: ManagedWindow[];
				if (topic === "approval/requested") {
					const key =
						(typeof p.root === "number" ? entry.taskToKey.get(p.root) : undefined) ??
						(typeof p.task === "number" ? entry.taskToKey.get(p.task) : undefined) ??
						(typeof p.agent === "string" && typeof p.session === "string" && p.session ? `${p.agent}:${p.session}` : "");
					let holders = key ? targets.filter((w) => w.tabKeys.has(key)) : [];
					if (!holders.length && typeof p.agent === "string" && p.agent) {
						const prefix = `${p.agent}:`;
						holders = targets.filter((w) => [...w.tabKeys].some((k) => k.startsWith(prefix)));
					}
					if (!holders.length && typeof p.of === "string" && p.of && p.of !== p.agent) {
						const prefix = `${p.of}:`;
						holders = targets.filter((w) => [...w.tabKeys].some((k) => k.startsWith(prefix)));
					}
					if (holders.length) recipients = holders;
					else {
						const primary = primaryWindowForHost(s.host);
						recipients = primary && primary.service === s ? [primary] : targets.slice(0, 1);
					}
				} else if (topic === "pine/conversation" && p.change === "open") {
					const key = typeof p.agent === "string" ? `${p.agent}:${typeof p.session === "string" && p.session ? p.session : "main"}` : "";
					const holders = key ? targets.filter((w) => w.tabKeys.has(key)) : [];
					if (holders.length) recipients = holders;
					else {
						const primary = primaryWindowForHost(s.host);
						recipients = primary && primary.service === s ? [primary] : targets.slice(0, 1);
					}
				} else {
					recipients = targets;
				}
				for (const w of recipients) {
					let list = perWindow.get(w);
					if (!list) perWindow.set(w, (list = []));
					list.push(ev);
				}
			}
			for (const [w, list] of perWindow) sendTo(w, "pine:events", list);
			if (badgeChanged) refreshBadges();
			if (refreshAccess) void refreshDaemonAccessState(s, { notifyAsked: refreshAccessAsked });
		},
		connection: (up) => {
			entry.connected = up;
			for (const w of windowsForHost(s.host)) if (w.service === s) sendTo(w, "pine:connection", up);
			if (up && envKey === "") {
				void syncDaemonAccessOnConnect(s);
			}
		},
		// A daemon this app started and that is gone will not come back by waiting: start it again.
		// Nor does an SSH connection that broke: it is made again.
		lost: (times) => {
			if (times !== 5 || !(s.started || s.host) || quitting) return false;
			handleLostService(envKey, s, entry);
			return true;
		},
	});
	return entry;
}

/** Aborts and removes any SSE stream that no open window is currently viewing (keeping the primary local stream while the app stays open without windows). */
function pruneStreams(): void {
	const keepLocal = staysOpenWithoutWindows(process.platform, tray.active) && windows.size === 0;
	for (const [envKey, entry] of [...streams]) {
		const active =
			(keepLocal && envKey === "" && held.get("") === entry.service) ||
			[...windows.values()].some((w) => !w.win.isDestroyed() && (w.host ?? "") === envKey && w.service === entry.service);
		if (!active) {
			entry.abort.abort();
			streams.delete(envKey);
		}
	}
	refreshBadges();
}

const lastSyncedTabs = new WeakMap<Service, string>();

/** Writes the deduplicated union of chat tabs open across all windows on `host` to that daemon's `/ui/tabs`. */
async function syncDaemonTabs(host: string | undefined, preferred: ManagedWindow): Promise<void> {
	const viewers = windowsForHost(host).filter((w) => w.service);
	const s = preferred.service ?? viewers[0]?.service ?? held.get(host ?? "");
	if (!s) return;
	const union: WindowTabRef[] = [];
	const seen = new Set<string>();
	for (const w of viewers) {
		for (const t of w.layout?.tabs ?? []) {
			const key = `${t.agent}:${t.session}`;
			if (seen.has(key)) continue;
			seen.add(key);
			union.push(t);
		}
	}
	const frontTab = preferred.layout?.tabs[preferred.layout.active];
	const active = frontTab ? Math.max(0, union.findIndex((t) => t.agent === frontTab.agent && t.session === frontTab.session)) : 0;
	const payload = { tabs: union, active, code: preferred.layout?.code === true };
	const serialized = JSON.stringify(payload);
	if (lastSyncedTabs.get(s) === serialized) return;
	lastSyncedTabs.set(s, serialized);
	const res = await callDaemon(s, "POST", "/ui/tabs", payload);
	if (!res.ok && lastSyncedTabs.get(s) === serialized) lastSyncedTabs.delete(s);
}

/** Recomputes OS Dock/taskbar/tray badges from what waits for the owner (approvals, open questions) across all connected environments. */
function refreshBadges(): void {
	const envCounts = new Map<string, number>();
	for (const [envKey, entry] of streams) {
		if (entry.approvals.size > 0) envCounts.set(envKey, entry.approvals.size);
	}
	for (const w of windows.values()) {
		if (w.win.isDestroyed()) continue;
		const envKey = w.host ?? "";
		const prev = envCounts.get(envKey) ?? 0;
		// A window counts its conversations that wait (approvals and open questions); the stream, the approvals of windows not told yet or while no window is open.
		envCounts.set(envKey, Math.max(prev, w.badgeCount));
	}
	let total = 0;
	for (const n of envCounts.values()) total += n;
	if (isMac) app.dock?.setBadge(total > 0 ? String(total) : "");
	else if (isWindows) {
		for (const w of windows.values()) {
			if (w.win.isDestroyed()) continue;
			const wn = envCounts.get(w.host ?? "") ?? 0;
			w.win.setOverlayIcon(wn > 0 ? waiting() : null, wn > 0 ? `${wn} waiting for you` : "");
		}
	} else app.setBadgeCount(total);
	tray.setBadge(total, badgeColor());
}

/** A picture, video or sound of the daemon's, routed per window via `pine-media://window-<windowId>/...`. */
async function media(request: Request): Promise<Response> {
	const mode = request.headers.get("sec-fetch-mode");
	const dest = request.headers.get("sec-fetch-dest");
	if (mode === "navigate" || dest === "document" || dest === "iframe") {
		return new Response("Forbidden", { status: 403 });
	}
	const referer = request.headers.get("referer");
	if (referer && originOf(referer) !== ORIGIN) {
		return new Response("Forbidden", { status: 403 });
	}
	const url = new URL(request.url);
	const m = /^window-(.+)$/.exec(url.host);
	const w = m ? windows.get(m[1]) : focusedWindow();
	return mediaFromDaemon(
		w?.service,
		request.method,
		url.pathname,
		url.search,
		request.headers.get("range") ?? undefined,
		request.signal,
		app.isPackaged ? undefined : (info) => console.warn(`[media] ${formatMediaRejection(info)}`),
	);
}

// ---- browser access ----------------------------------------------------------------------------

/** The keychain's encryption (Electron's safe storage), where it can be used (legacy vault migration). */
function keychain(): Cipher | undefined {
	if (!safeStorage.isEncryptionAvailable()) return undefined;
	return { seal: (text) => safeStorage.encryptString(text), open: (bytes) => safeStorage.decryptString(bytes) };
}

/** A device was added: said under the app's notification preference, even while the window is in front (a yes given by mistake is to be noticed). */
function notifyPaired(name: string): void {
	if (!prefs.notify || !Notification.isSupported()) return;
	const n = new Notification({ title: "Browser access", body: `${name} can now access Pine.`.slice(0, 160), silent: false });
	n.on("click", () => show());
	n.show();
}

/**
 * A device asks to connect (with a pairing's code, or from the network without one): while the window
 * is not in front, the system says so with the device's name and the four digits. No Allow in it: the
 * owner answers in the app, which a click brings forward. Said whatever the notification preference,
 * as a question that waits for the owner is, but only while the window is not in front: there the toast asks.
 */
/** Which window should display an incoming Browser access pairing question: focused window, else primary local window. */
function pairingTarget(): ManagedWindow | undefined {
	return focusedWindow() ?? primaryWindowForHost(undefined);
}

/** Filters an AccessState for a specific window so PairingQuestion only appears in the single target window. */
function accessForWindow(s: AccessState, w: ManagedWindow): AccessState {
	if (!s.request) return s;
	return pairingTarget() === w ? s : { ...s, request: undefined };
}

function notifyAsked(request: { name: string; code: string }): void {
	const target = pairingTarget();
	const targetVisibleFocused = Boolean(target && !target.win.isDestroyed() && target.win.isVisible() && target.win.isFocused());
	if (!Notification.isSupported() || targetVisibleFocused) return;
	const n = new Notification({ title: `${request.name} wants to connect`.slice(0, 80), body: `Allow it in Pine if the device shows ${request.code}.`, silent: false });
	n.on("click", () => showWindow(pairingTarget()));
	n.show();
}

/**
 * Browser access client (ADR 0014, Rule 10):
 * The Pine daemon owns the AccessHost (`src/access/daemon.ts`) so mobile and web clients stay
 * connected even when Pine Desktop quits; Electron is a thin control-API client over `/access/*`
 * with one-time automatic migration of legacy `userData/access.bin`.
 */
let access: AccessControl | undefined;
let legacyAccessMigrated = false;
let legacyAccessMigrating: Promise<void> | undefined;

function broadcastAccessState(s: AccessState): void {
	for (const w of windows.values()) sendTo(w, "pine:access", accessForWindow(s, w));
}

function daemonAccessError(data: unknown, fallback: string): Error {
	const msg = data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string"
		? (data as { error: string }).error
		: fallback;
	return new Error(msg);
}

/**
 * One-time automatic migration of Electron's legacy `userData/access.bin` + `prefs.access`
 * into the daemon's `<home>/data/access/` store so existing paired devices need zero re-pairing.
 */
async function migrateLegacyAccess(local: Service): Promise<void> {
	if (legacyAccessMigrated) return;
	if (legacyAccessMigrating) return legacyAccessMigrating;
	const work = (async () => {
		const sealedPath = path.join(app.getPath("userData"), ACCESS_FILE.sealed);
		const hasSealed = fs.existsSync(sealedPath);
		const hasPrefs = Boolean(prefs.access.enabled);
		if (!hasSealed && !hasPrefs) {
			legacyAccessMigrated = true;
			return;
		}
		let vaultJson: string | undefined;
		if (hasSealed) {
			const c = keychain();
			if (!c) return;
			try {
				vaultJson = c.open(fs.readFileSync(sealedPath));
			} catch {
				// Unreadable legacy blob; avoid blocking daemon-owned Remote Access.
				legacyAccessMigrated = true;
				return;
			}
		}
		const r = await callDaemon(local, "POST", "/access/migrate", {
			prefs: prefs.access,
			...(vaultJson ? { vaultJson } : {}),
		});
		if (!r.ok) return;
		if (hasSealed) {
			try {
				fs.renameSync(sealedPath, `${sealedPath}.migrated`);
			} catch {}
		}
		legacyAccessMigrated = true;
	})();
	legacyAccessMigrating = work;
	try {
		await work;
	} finally {
		if (legacyAccessMigrating === work) legacyAccessMigrating = undefined;
	}
}

async function refreshDaemonAccessState(local?: Service, opts?: { notifyAsked?: boolean }): Promise<AccessState | undefined> {
	if (quitting) return undefined;
	const svc = local ?? held.get("");
	if (!svc || svc.host) return undefined;
	const r = await callDaemon(svc, "GET", "/access/state");
	if (!r.ok || !r.data || typeof r.data !== "object") return undefined;
	const st = r.data as AccessState;
	broadcastAccessState(st);
	if (opts?.notifyAsked && st.request) notifyAsked(st.request);
	return st;
}

async function syncDaemonAccessOnConnect(local: Service): Promise<void> {
	try {
		await migrateLegacyAccess(local);
		await refreshDaemonAccessState(local);
	} catch {}
}

/** Thin Electron client delegating Remote Access to the local Pine daemon over `/access/*`. */
function createDaemonAccessProxy(): AccessControl {
	const call = async <T>(method: "GET" | "POST", endpoint: string, body?: unknown): Promise<T> => {
		const local = await hold(undefined);
		await migrateLegacyAccess(local);
		const r = await callDaemon(local, method, endpoint, body);
		if (!r.ok) throw daemonAccessError(r.data, `Remote access request failed (${r.status}).`);
		return r.data as T;
	};
	return {
		async start(): Promise<void> {
			try {
				const local = await hold(undefined);
				await migrateLegacyAccess(local);
				await refreshDaemonAccessState(local);
			} catch {
				// Local daemon may not be installed/started yet; `ensureStream` retries on connect.
			}
		},
		async stop(): Promise<void> {
			// Never stop the daemon's AccessHost when Electron closes so phones stay connected.
		},
		async state(): Promise<AccessState> {
			return call<AccessState>("GET", "/access/state");
		},
		async set(change: AccessChange): Promise<AccessState> {
			if (typeof change.openAtLogin === "boolean") {
				app.setLoginItemSettings({ openAtLogin: change.openAtLogin });
			}
			const st = await call<AccessState>("POST", "/access/set", change);
			broadcastAccessState(st);
			return st;
		},
		async openPairing(): Promise<{ link: string; expires: string }> {
			const opened = await call<{ link: string; expires: string }>("POST", "/access/pair", {});
			void refreshDaemonAccessState();
			return opened;
		},
		async cancelPairing(): Promise<void> {
			await call("POST", "/access/cancel", {});
			void refreshDaemonAccessState();
		},
		async testPairing(service: string): Promise<{ link: string; expires: string } | undefined> {
			const res = await call<{ pairing?: { link: string; expires: string } | null }>("POST", "/access/test-pair", { service });
			void refreshDaemonAccessState();
			return res.pairing ?? undefined;
		},
		async answer(yes: boolean, id?: string, digits?: string): Promise<void> {
			await call("POST", "/access/answer", { yes, ...(id ? { id } : {}), ...(digits ? { digits } : {}) });
			void refreshDaemonAccessState();
		},
		async remove(id: string): Promise<boolean> {
			const res = await call<{ removed?: boolean }>("POST", "/access/remove", { id });
			void refreshDaemonAccessState();
			return Boolean(res.removed);
		},
	};
}

function startAccess(): void {
	access = createDaemonAccessProxy();
	accessStarted = access.start();
}

/** The access host's start, which an address handed to the app before it was up waits for. */
let accessStarted: Promise<void> | undefined;

/**
 * `pine://pair`, from the web client's "Open Pine on this computer" (ADR 0005): a pairing is opened,
 * as Add a device opens one, and its link goes to the owner's default browser, which is most likely
 * the one that asked; the page shows the Add a device dialog too, for a browser that is not the
 * default one. Nothing while browser access is off. Any site can send the owner here: the browser asks
 * first, the link goes to this computer's browser only, and nothing is kept without Allow.
 * With the address of the web client that asked (`?service=`), "Test services" on and a test
 * service's address, the pairing is that service's (`testPairing`): the dialog and the question say
 * so, and Allow takes the device's digits typed. Any other address is not used.
 */
async function pairFromAddress(url: string): Promise<void> {
	const asked = pairAddress(url);
	if (!asked) return;
	await accessStarted;
	if (!access) return;
	const now = await access.state();
	if (!now.enabled || now.status === "off") return;
	// A pairing open, a device asking or a test pairing under way stays as it is: opening one would cancel it, and any site may send this address.
	if (now.pairing || now.request || now.testService) return;
	const atTest = asked.service ? await access.testPairing(asked.service).catch(() => null) : undefined;
	// A test service that could not be waited at opens nothing: the owner asked for that one.
	if (atTest === null) return;
	const opened = atTest ?? (await access.openPairing().catch(() => undefined));
	if (!opened) return;
	openOutside(opened.link);
	const target = ensureLocalWindow();
	if (target.ready) sendTo(target, "pine:menu", "pairing-shown");
	else target.pairingShown = true;
}
/** Addresses the system handed the app before browser access existed (`open-url` on a cold start). */
const pendingAddresses: string[] = [];
/** Conversations handed via `pine://conversation/...` before initial windows are created. */
const startupConversations: Array<{ agent: string; session: string }> = [];
/** Live share links handed via `pine://live#...` before initial windows are created. */
const startupLiveShares: string[] = [];

function openConversationFromAddress(ref: { agent: string; session: string }): void {
	if (!appStarted) {
		startupConversations.push(ref);
		return;
	}
	const active = focusedWindow();
	const target = active && !active.win.isDestroyed() ? showWindow(active) : ensureLocalWindow();
	const cmd = `conversation:${encodeURIComponent(ref.agent)}/${encodeURIComponent(ref.session)}`;
	if (target.ready) sendTo(target, "pine:menu", cmd);
	else target.pendingCommands.push(cmd);
}

function openLiveShareFromAddress(canonicalLink: string): void {
	if (!appStarted) {
		startupLiveShares.push(canonicalLink);
		return;
	}
	const active = focusedWindow();
	const target = active && !active.win.isDestroyed() ? showWindow(active) : ensureLocalWindow();
	const cmd = `live-share:${canonicalLink}`;
	if (target.ready) sendTo(target, "pine:menu", cmd);
	else target.pendingCommands.push(cmd);
}

/** Dispatches an OS-handed `pine:` URL (`pine://pair`, `pine://conversation/<agent>/<session>`, or `pine://live#<service>.<peerId>.<secret>`). */
async function handleProtocolAddress(url: string): Promise<void> {
	if (pairAddress(url)) return pairFromAddress(url);
	const conv = parseNativeReferenceUrl(url);
	if (conv) return openConversationFromAddress(conv);
	const live = parseLiveShareLink(url);
	if (live) openLiveShareFromAddress(`${live.service}/#share=${live.peerId}.${live.secret}`);
}

/** Where the app is the system's handler of `pine:`: a packed app, or a checkout that asks for it. Never in a test. */
function registerScheme(): void {
	if (OWN_BUILD || HEADLESS || ACCESS_STAND_IN !== undefined || process.env.PINE_DESKTOP_DATA) return;
	if (app.isPackaged) app.setAsDefaultProtocolClient("pine");
	// From a checkout the program is Electron's, which is given the app's folder to open.
	else if (process.env.PINE_DESKTOP_PROTOCOL) app.setAsDefaultProtocolClient("pine", process.execPath, [APP_ROOT]);
}

const accessOn = () => {
	if (!access) throw new Error("Browser access is not ready yet.");
	return access;
};

// ---- the page ----------------------------------------------------------------------------------

// The page may hold three sandboxed frame types: view.html (View.tsx), design.html (Design.tsx), and canvas.html (Canvas.tsx).
const CSP = pageCsp({ frame: ["app://pine/view.html", "app://pine/design.html", "app://pine/canvas.html"] });

const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2", ".json": "application/json", ".map": "application/json" };

function page(request: Request): Response {
	const dist = path.join(APP_ROOT, "dist");
	const url = new URL(request.url);
	let rel: string;
	try {
		rel = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
	} catch {
		return new Response("bad request", { status: 400 });
	}
	const file = path.normalize(path.join(dist, rel));
	if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return new Response("not found", { status: 404 });
	// Check the normalized relative file path case-insensitively so //view.html, /Design.html, or /Canvas.html cannot bypass frame CSP.
	const relLower = path.relative(dist, file).toLowerCase();
	const view = relLower === "view.html";
	const design = relLower === "design.html";
	const canvas = relLower === "canvas.html";
	// Sandboxed frame documents get their own strict policy; their scripts are read across their opaque origin.
	const frameCsp = view ? VIEW_CSP : design ? DESIGN_CSP : canvas ? CANVAS_CSP : CSP;
	return new Response(fs.readFileSync(file), { headers: { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "content-security-policy": frameCsp, "x-content-type-options": "nosniff", ...(/\.(m?js|css)$/.test(file) ? { "access-control-allow-origin": "*" } : {}) } });
}

/** Resolves and validates the calling ManagedWindow for any IPC event (main frame at app origin only). */
function windowFromEvent(e: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): ManagedWindow | undefined {
	const w = byContents.get(e.sender.id);
	const frame = e.senderFrame;
	if (!w || w.win.isDestroyed() || !frame || e.sender !== w.win.webContents || frame !== w.win.webContents.mainFrame || originOf(frame.url) !== ORIGIN) return undefined;
	return w;
}

/**
 * What the system lets a page do (`pagePermits`): writing text to the clipboard (`clipboard-sanitized-write`,
 * for Copy buttons, Copy Last Answer and the terminal) and user-initiated HTML fullscreen (`fullscreen`, for
 * `<video>` players), both for the app's own main frame at its own origin alone. A view's frame, a tab of the
 * agent's browser and every other permission (the camera, the microphone, the place, reading the clipboard,
 * `automatic-fullscreen`) are refused.
 */
function permits(contents: Electron.WebContents | null, permission: string, details: { isMainFrame?: boolean; requestingUrl?: string }): boolean {
	return pagePermits(permission, { appWindow: Boolean(contents && byContents.has(contents.id)), isMainFrame: details.isMainFrame, requestingUrl: details.requestingUrl, origin: ORIGIN });
}

/** Only pages on the web open outside the app; a link in an answer never starts a program or opens a file. */
function openOutside(url: string): void {
	try {
		const u = new URL(url);
		if (u.protocol === "http:" || u.protocol === "https:") void shell.openExternal(u.href);
	} catch {
		// not an address
	}
}

interface CreateWindowOptions {
	host?: string;
	bounds?: WindowBounds;
	cascadeFrom?: ManagedWindow;
	layout?: WindowLayout;
	chromeLayout?: ChromeLayout;
	noTab?: boolean;
	initialTab?: WindowTabRef;
	initialDraft?: WindowDraft;
}

function createWindow(opts: CreateWindowOptions = {}): ManagedWindow {
	const id = `w${nextWindowId++}`;
	let b = opts.bounds;
	if (!b && opts.cascadeFrom && !opts.cascadeFrom.win.isDestroyed()) {
		const anchor = opts.cascadeFrom.win.isFullScreen() || opts.cascadeFrom.win.isMaximized()
			? opts.cascadeFrom.win.getNormalBounds()
			: opts.cascadeFrom.win.getBounds();
		const display = screen.getDisplayMatching(anchor);
		b = cascadeBounds(anchor, display.workArea);
	}
	if (!b) b = prefs.bounds;
	if (b) {
		const displays = screen.getAllDisplays().map((d) => d.workArea);
		const primary = screen.getPrimaryDisplay()?.workArea;
		const workAreas = primary ? [primary, ...displays.filter((wa) => wa !== primary)] : displays;
		b = fitBounds(b, workAreas);
	}
	const wantMax = b?.maximized === true;
	const wantFull = b?.fullScreen === true;
	const initAppearance = windowInitAppearance(process.platform, prefs.appearance, solidBackground());
	const winTransparent = initAppearance.transparent === true;
	const win = new BrowserWindow({
		width: b?.width ?? 1280,
		height: b?.height ?? 820,
		x: b?.x,
		y: b?.y,
		// Room for a conversation's composer and all of its toolbar buttons on one row at full icon size.
		minWidth: 440,
		minHeight: 480,
		show: false,
		title: APP_NAME,
		// Off a Mac the page reaches the top too, and the system draws its window controls over its top right
		// (in the theme's colors, refreshBackground). Its menus are then not shown: their keys still work, and the
		// page's menu button opens them (pine:app-menu).
		titleBarStyle: isMac ? "hiddenInset" : "hidden",
		trafficLightPosition: { x: 16, y: 20 },
		// Gives the page where the window buttons are (env(titlebar-area-x) and -width, 0 in full screen), so the bars make room for them by themselves.
		titleBarOverlay: isMac ? true : windowControls(1, undefined, winTransparent),
		...initAppearance,
		webPreferences: {
			preload: path.join(HERE, "preload.cjs"),
			additionalArguments: [`--pine-window-id=${id}`],
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			webSecurity: true,
			spellcheck: true,
			navigateOnDragDrop: false,
			// A window that is never shown would stop drawing once the system counted it as hidden.
			...(HEADLESS ? { backgroundThrottling: false } : {}),
		},
	});
	const initialTabs = opts.layout?.tabs ?? (opts.initialTab ? [opts.initialTab] : []);
	const w: ManagedWindow = {
		id,
		win,
		ready: false,
		focusedAt: ++focusSeq,
		terminalFocused: false,
		host: opts.host,
		state: { status: "starting", host: opts.host },
		round: 0,
		bounds: { ...win.getBounds(), ...(wantMax ? { maximized: true } : {}), ...(wantFull ? { fullScreen: true } : {}) },
		layout: opts.layout,
		chromeLayout: opts.chromeLayout ?? (opts.layout ? chromeOf(opts.layout) : prefs.layout),
		noTab: opts.noTab,
		initialTab: opts.initialTab,
		initialDraft: opts.initialDraft,
		pendingFolders: [],
		pendingCommands: [],
		pairingShown: false,
		look: prefs.look,
		transparent: winTransparent,
		badgeCount: 0,
		tabKeys: new Set(initialTabs.map((t) => `${t.agent}:${t.session}`)),
	};
	const wcId = win.webContents.id;
	windows.set(id, w);
	byContents.set(wcId, w);

	win.once("ready-to-show", () => {
		if (HEADLESS || win.isDestroyed()) return;
		if (wantMax && !wantFull) win.maximize();
		win.show();
		if (wantFull) win.setFullScreen(true);
	});
	win.webContents.setWindowOpenHandler(({ url }) => (openOutside(url), { action: "deny" }));
	win.webContents.on("will-navigate", (e, url) => {
		// The page stays the page. (Reloading it during development is the one navigation there is.)
		if (originOf(url) !== ORIGIN) {
			e.preventDefault();
			openOutside(url);
		}
	});
	win.webContents.on("will-frame-navigate", (e) => {
		if (e.isMainFrame) return;
		// Sandboxed iframes (view.html, design.html, canvas.html) stay on their own frame URLs;
		// nested embeds inside canvas.html may load https: pages only (matching CANVAS_CSP frame-src https:).
		if (e.url === `${ORIGIN}/view.html` || e.url === `${ORIGIN}/design.html` || e.url === `${ORIGIN}/canvas.html`) return;
		let insideCanvas = false;
		let parent = e.frame?.parent ?? null;
		while (parent) {
			if (parent.url === `${ORIGIN}/canvas.html`) {
				insideCanvas = true;
				break;
			}
			parent = parent.parent ?? null;
		}
		if (insideCanvas) {
			try {
				if (new URL(e.url).protocol === "https:") return;
			} catch {
				// invalid URL; fall through to preventDefault
			}
		}
		e.preventDefault();
	});
	win.webContents.on("will-attach-webview", (e) => e.preventDefault());
	// Off a Mac the shell's own Ctrl keys reach the shell while the terminal has the keyboard, not the menu (shellKeeps).
	if (!isMac) win.webContents.on("before-input-event", (_e, input) => !win.isDestroyed() && win.webContents.setIgnoreMenuShortcuts(w.terminalFocused && shellKeeps(input)));
	win.webContents.on("did-start-loading", () => {
		w.terminalFocused = false;
	});
	// Chromium keeps a page's zoom when it is loaded again: the controls fit the bar at that zoom.
	if (!isMac) win.webContents.on("did-finish-load", () => refreshWindowBackground(w));
	const keep = () => {
		if (win.isDestroyed() || win.isMinimized() || w.computerFloat) return;
		captureBounds(w);
		if (!quitting) {
			prefs.windows = snapshotOpenWindows();
			scheduleSaveWindows();
		}
	};
	win.on("resize", keep);
	win.on("move", keep);
	win.on("maximize", keep);
	win.on("unmaximize", keep);
	win.on("enter-full-screen", () => {
		if (w.computerFloat) {
			w.computerFloat = undefined;
			w.win.setAlwaysOnTop(false);
			if (isMac) w.win.setVisibleOnAllWorkspaces(false);
			if (!isMac) w.win.setContentProtection(false);
			sendTo(w, "pine:computer-float", false);
		}
		keep();
	});
	win.on("leave-full-screen", keep);
	// Mouse side buttons (Windows/Linux) and macOS three-finger swipe navigate conversation history.
	win.on("app-command", (_e, cmd) => {
		if (cmd === "browser-backward") sendTo(w, "pine:menu", "back");
		else if (cmd === "browser-forward") sendTo(w, "pine:menu", "forward");
	});
	win.on("swipe", (_e, dir) => {
		if (dir === "left") sendTo(w, "pine:menu", "back");
		else if (dir === "right") sendTo(w, "pine:menu", "forward");
	});
	win.on("close", () => {
		browsers.detach(win);
		if (!quitting) {
			captureBounds(w);
			if (!w.host || prefs.hosts.includes(w.host) || isPeerHost(w.host)) prefs.use = w.host;
			if (w.bounds) prefs.bounds = w.bounds;
			if (w.layout) {
				prefs.layout = chromeOf(w.layout);
				prefs.envSidebars = { ...prefs.envSidebars, [w.host ?? ""]: sidebarOf(w.layout) };
			} else if (w.chromeLayout) prefs.layout = w.chromeLayout;
			const wasLast = windows.size === 1 && windows.has(w.id);
			const lastSnap = wasLast ? snapshotWindow(w) : undefined;
			windows.delete(w.id);
			byContents.delete(wcId);
			if (lastSnap) {
				// Keep the last closed window's full snapshot (bounds, tabs, dock, scroll) for the next activate or app launch.
				clearBoundsSaveTimer();
				prefs.windows = [lastSnap];
				savePrefs();
			} else {
				persistOpenWindows();
			}
		}
	});
	win.on("focus", () => {
		w.focusedAt = ++focusSeq;
		const themeKind = (w.look ?? prefs.look)?.kind ?? "dark";
		if (nativeTheme.themeSource !== themeKind) nativeTheme.themeSource = themeKind;
		sendTo(w, "pine:focus", true);
		syncPushFocus();
		// Defer slightly so a notification click that brought this window forward still fires its click handler first.
		setTimeout(() => {
			if (!w.win.isDestroyed() && w.win.isFocused()) notifications.dismissWindow(w.id, w.host ?? "", w.tabKeys);
		}, 150).unref?.();
	});
	win.on("blur", () => {
		sendTo(w, "pine:focus", false);
		syncPushFocus();
	});
	win.on("show", () => syncWakeWordVisibility());
	win.on("hide", () => syncWakeWordVisibility());
	win.on("minimize", () => syncWakeWordVisibility());
	win.on("restore", () => syncWakeWordVisibility());
	win.on("closed", () => {
		clearReconnect(w);
		notifications.dismissWindow(w.id);
		cancelTabDrag(w);
		browsers.detach(win);
		windows.delete(w.id);
		byContents.delete(wcId);
		terminals.closeWindow(w.id);
		if (voice?.window === w) {
			voice.listening?.cancel();
			voice = undefined;
			wakeWord?.setPaused("dictating", false);
		}
		if (speech?.window === w) stopSpeech();
		clearSpeechOwner(w);
		syncWakeWordVisibility();
		pruneStreams();
		broadcastOpenHosts();
		syncPushFocus();
	});
	void win.loadURL(DEV_URL ?? "app://pine/");
	if (process.env.PINE_DESKTOP_DEVTOOLS) win.webContents.openDevTools({ mode: "detach" });
	void startService(w);
	if (!quitting) persistOpenWindows();
	broadcastOpenHosts();
	return w;
}

/** Opens a new window interactively (New Window menu/shortcut/palette, or with explicit host/tab/draft); `bounds` places it (a tab torn off). */
function openNewWindow(options?: NewWindowOptions, caller?: ManagedWindow, bounds?: WindowBounds): ManagedWindow {
	if (windows.size >= MAX_WINDOWS) throw new Error(`${MAX_WINDOWS} windows are already open. Close one first.`);
	const host = options?.host === null ? undefined : typeof options?.host === "string" ? options.host : (caller?.host ?? prefs.use);
	if (!isKnownHost(host)) throw new Error("That environment is not in the list. Add it in Settings > Environments.");
	const envAlreadyOpen = windowsForHost(host).length > 0;
	const hasTab = Boolean(options?.tab);
	const baseChrome = caller?.layout ? chromeOf(caller.layout) : caller?.chromeLayout ?? prefs.layout;
	const sameEnv = caller !== undefined && (caller.host ?? "") === (host ?? "");
	const envSidebar = prefs.envSidebars?.[host ?? ""];
	const chrome = baseChrome
		? sameEnv
			? baseChrome
			: withEnvSidebar(baseChrome, envSidebar)
		: envSidebar
			? withEnvSidebar({ sidebar: true, aside: false, view: false, widths: {}, folded: [] }, envSidebar)
			: undefined;
	const created = createWindow({
		host,
		bounds,
		cascadeFrom: caller ?? focusedWindow(),
		chromeLayout: chrome,
		noTab: !hasTab && envAlreadyOpen,
		initialTab: options?.tab,
		initialDraft: options?.draft,
	});
	if (options?.moveFrom && options.tab && caller && isLocalEnv(host) && (host ?? "") === (caller.host ?? "")) {
		terminals.transfer(caller.id, created.id, `${options.tab.agent}:${options.tab.session}`);
	}
	return created;
}

/** Reopens every saved window snapshot from `prefs.windows`, or opens one window seeded from chrome prefs and `/ui/tabs`. */
function reopenSavedWindows(): ManagedWindow {
	const savedWindows = prefs.windows ?? [];
	if (savedWindows.length > 0) {
		let last!: ManagedWindow;
		for (const snap of savedWindows) {
			last = createWindow({
				host: snap.host,
				bounds: snap.bounds,
				layout: snap.layout,
			});
		}
		return last;
	}
	return createWindow({
		host: prefs.use,
		bounds: prefs.bounds,
		chromeLayout: prefs.layout ? withEnvSidebar(prefs.layout, prefs.envSidebars?.[prefs.use ?? ""]) : undefined,
	});
}

function showWindow(target?: ManagedWindow): ManagedWindow {
	const w = target && !target.win.isDestroyed() ? target : focusedWindow();
	if (!w) return reopenSavedWindows();
	if (!HEADLESS) {
		if (w.win.isMinimized()) w.win.restore();
		w.win.show();
		w.win.focus();
	}
	return w;
}

function show(): ManagedWindow {
	return showWindow(focusedWindow());
}

/** Focuses the most recently active local window, or spawns a new local window when only remote or zero windows are open. */
function ensureLocalWindow(): ManagedWindow {
	const existing = primaryWindowForHost(undefined);
	if (existing) return showWindow(existing);
	if (windows.size === 0) {
		const savedLocal = (prefs.windows ?? []).find((snap) => !snap.host);
		if (savedLocal) return showWindow(createWindow({ host: undefined, bounds: savedLocal.bounds, layout: savedLocal.layout }));
	}
	const w = createWindow({ host: undefined, cascadeFrom: focusedWindow(), chromeLayout: prefs.layout ? withEnvSidebar(prefs.layout, prefs.envSidebars?.[""]) : undefined });
	return showWindow(w);
}

// ---- a tab dragged out of its window ---------------------------------------------------------------

/**
 * The conversation tab being dragged, held here and not on the drag: the system's drag data can be read by
 * other apps, and the draft rides along. A drop in another window may reach this process a moment after
 * the source said the drag ended (two pages, two processes), so the record stays that long.
 */
let tabDrag: (TabDrag & { from: ManagedWindow; host?: string; ended?: number }) | undefined;
const TAB_DROP_GRACE_MS = 2000;

function cancelTabDrag(w: ManagedWindow): void {
	if (tabDrag?.from !== w) return;
	tabDrag = undefined;
	broadcast("pine:tab-drag", false);
}

/** The other windows on the same machine's pine may take the tab being dragged; they show where it would land. */
function startTabDrag(w: ManagedWindow, drag: TabDrag): void {
	broadcast("pine:tab-drag", false);
	tabDrag = { ...drag, from: w, host: w.host };
	for (const other of windowsForHost(w.host)) if (other !== w) sendTo(other, "pine:tab-drag", true);
}

/**
 * The drag ended in the window it began in. Let go outside every window of the app, the tab is torn off:
 * a new window opens there on that conversation, or with the window's only tab the window itself moves there.
 * Says whether the tab left, which the page then closes. Where it ended is the pointer's place as the system
 * says it; a window that is never shown (the tests') has no pointer, and goes by the page's.
 */
function endTabDrag(w: ManagedWindow, raw: unknown): boolean {
	const drag = tabDrag;
	if (!drag || drag.from !== w || drag.ended) return false;
	broadcast("pine:tab-drag", false);
	drag.ended = Date.now();
	// A draft may contain large attachments. Let it go even when no other window took the drop.
	setTimeout(() => {
		if (tabDrag === drag) tabDrag = undefined;
	}, TAB_DROP_GRACE_MS).unref();
	const end = cleanTabDragEnd(raw);
	if (!end.outside || w.win.isDestroyed()) return false;
	const point = HEADLESS && end.x !== undefined && end.y !== undefined ? { x: end.x, y: end.y } : screen.getCursorScreenPoint();
	// On a window of the app (the source's own page included) it was no tear-off: a drop there that nothing took.
	if ([...windows.values()].some((o) => !o.win.isDestroyed() && insideRect(point, o.win.getBounds()))) return false;
	// A window that fills the screen is not moved by its only tab.
	if (end.alone && (w.win.isFullScreen() || w.win.isMaximized())) return false;
	tabDrag = undefined;
	const bounds = tearOffBounds(point, w.win.getBounds(), screen.getDisplayNearestPoint(point).workArea);
	if (end.alone) {
		w.win.setBounds(bounds);
		return false;
	}
	try {
		openNewWindow({ host: w.host ?? null, tab: drag.tab, moveFrom: true, ...(drag.draft ? { draft: drag.draft } : {}) }, w, bounds);
	} catch {
		// As many windows as there may be: the tab stays where it was.
		return false;
	}
	return true;
}

/**
 * A tab of another window was dropped on this one's tab row: it moves here, with its draft and its terminal, and
 * the window it left closes it (and closes itself when that was its last). Only between windows on the same
 * machine's pine, since a conversation of one daemon does not exist on another. What comes back is the tab to open.
 */
function dropTab(w: ManagedWindow): TabDrag | undefined {
	const drag = tabDrag;
	if (!drag || drag.from === w || drag.from.win.isDestroyed()) return undefined;
	if (drag.ended && Date.now() - drag.ended > TAB_DROP_GRACE_MS) return undefined;
	const host = drag.host ?? "";
	if ((drag.from.host ?? "") !== host || (w.host ?? "") !== host) return undefined;
	cancelTabDrag(drag.from);
	const key = `${drag.tab.agent}:${drag.tab.session}`;
	// The conversation's shell goes with it, unless this window has one of its own for it already (it was open in both).
	if (isLocalEnv(w.host)) {
		if (terminals.has(key, w.id)) terminals.close(key, drag.from.id);
		else terminals.transfer(drag.from.id, w.id, key);
	}
	sendTo(drag.from, "pine:tab-gone", key);
	return { tab: drag.tab, ...(drag.draft ? { draft: drag.draft } : {}) };
}

// ---- `pine` for a terminal -----------------------------------------------------------------------

/** What the packed app carries; a checkout has none of it. */
const RESOURCES = app.isPackaged ? process.resourcesPath : undefined;

const worded = (c: Command) => ({ ...c, text: said(c) });

/**
 * Once, the first time an app that carries pine is started from where it will stay: the link is
 * made where that takes no password. Where it takes one, nothing is asked out of nowhere; the
 * menu and Settings > General offer it. Not in a second set of data for tests and trying things out.
 */
async function firstCommand(): Promise<void> {
	if (OWN_BUILD || prefs.commandTried || process.env.PINE_DESKTOP_DATA) return;
	const env = await loginEnv();
	const now = look(RESOURCES, env);
	if (now.state === "unavailable") return;
	prefs.commandTried = true;
	savePrefs();
	if (now.state === "none" && !now.password) await install(RESOURCES, env);
}

/** The menu's way to the same thing: asks before it sets the command up, and says what is so. */
async function commandFromMenu(): Promise<void> {
	const env = await loginEnv();
	let now = look(RESOURCES, env);
	if (now.state === "none") {
		const answer = await dialog.showMessageBox({ type: "question", message: "Use pine in a terminal too?", detail: said(now).replace(/^Not set up\. /, ""), buttons: ["Set Up", "Not Now"], defaultId: 0, cancelId: 1 });
		if (answer.response !== 0) return;
		now = await install(RESOURCES, env);
	}
	await dialog.showMessageBox({ type: "info", message: "pine in a terminal", detail: said(now) });
}

// ---- a newer app ---------------------------------------------------------------------------------

/**
 * Whom this app asks for the last release. An app from a checkout is no release and has no
 * version to compare: it asks nobody. PINE_DESKTOP_RELEASES is for tests, which name a stand-in
 * for GitHub (and with nothing in it, nobody is asked). Whatever answers there, the link the
 * owner gets leads to GitHub.
 */
const RELEASE_API = process.env.PINE_DESKTOP_RELEASES !== undefined ? process.env.PINE_DESKTOP_RELEASES || undefined : app.isPackaged ? LATEST : undefined;
/**
 * Where a release's update feed is downloaded from: pine's own releases. PINE_DESKTOP_DOWNLOADS is
 * for tests, which name a stand-in for them beside the stand-in for GitHub (a real update of a
 * signed app, from N to N+1, tried on this Mac without publishing anything).
 */
const RELEASE_DOWNLOADS = process.env.PINE_DESKTOP_DOWNLOADS || DOWNLOADS;

/** The last answer that said something, for a page that is opened again. */
let known: Update | undefined;
/** The question of this start, asked once. */
let atStart: Promise<Update> | undefined;

/** The app's own updater (updater.ts): none in an app from a checkout, unless a test names its stand-in. It tells the page how its download goes. */
const updater = OWN_BUILD ? undefined : makeUpdater((now) => {
	// The install failed after the app's pine was stopped for it: that pine is started again, and the page shows the failure with the release's link.
	if (installing && now.state === "failed") {
		installing = false;
		// Installation suspended every environment's event stream and browser access.
		for (const w of windows.values()) void startService(w);
		if (access) accessStarted = access.start();
	}
	broadcast("pine:update-state", withUpdater(known));
});
/** Between "Restart to update" stopping the app's pines and the app quitting, or the updater saying it failed. */
let installing = false;

/**
 * What is said of a newer release, with how the app's own update of it goes where there is one.
 * With "Update automatically" off the page is not told of it, so that it offers the release page,
 * also for an update that was downloaded before.
 */
const withUpdater = (said: Update | undefined): Update | undefined => (said?.status === "newer" && updater && prefs.autoUpdate ? { ...said, updater: updater.state() } : said);

/** A newer release is downloaded when the owner lets the app update itself. */
function downloadUpdate(): void {
	if (known?.status === "newer" && known.feed && updater && prefs.autoUpdate) updater.download(known.feed, known.version);
}

async function askForUpdate(): Promise<Update> {
	// A release would replace a build of one's own with the app it was made from.
	if (OWN_BUILD) return { status: "latest", mine: app.getVersion() };
	const said = await lookForUpdate(app.getVersion(), process.arch, RELEASE_API, RELEASE_DOWNLOADS);
	if (said.status !== "unknown") known = said;
	downloadUpdate();
	return withUpdater(said) as Update;
}

/**
 * "Restart to update": snapshot open windows and stop every daemon, remote connection, terminal,
 * and browser access host before calling `updater.install()` so `before-quit` never has to cancel
 * `autoUpdater.quitAndInstall()` with `e.preventDefault()`. On macOS, post a silent notification
 * so the owner knows ShipIt is installing in the background while Pine is closed.
 */
async function installUpdate(): Promise<void> {
	if (!updater || !prefs.autoUpdate || updater.state().state !== "ready") throw new Error("There is no update ready to install.");
	if (installing) return;
	installing = true;
	const targetVersion = known?.status === "newer" ? known.version : undefined;
	// Electron's `autoUpdater.quitAndInstall()` closes windows before emitting `before-quit`.
	clearBoundsSaveTimer();
	if (windows.size > 0) persistOpenWindows();
	connecting.clear();
	for (const entry of streams.values()) entry.abort.abort();
	streams.clear();
	terminals.closeAll();
	browsers.close();
	const ours = [...held.entries()].filter(([, s]) => s.started && !isRemoteService(s));
	const others = [...held.entries()].filter(([, s]) => !s.started || isRemoteService(s));
	held.clear();
	const stopping: Array<Promise<unknown>> = [
		...ours.map(([, s]) => s.stop(true)),
		...others.map(([, s]) => letGo(s)),
	];
	if (access) stopping.push(access.stop());
	await Promise.allSettled(stopping);
	if (isMac && targetVersion && Notification.isSupported()) {
		try {
			new Notification({
				title: `Updating Pine to ${targetVersion}`,
				body: "Installing in the background. Pine will reopen when ready.",
				silent: true,
			}).show();
		} catch {
			// notification is best-effort
		}
	}
	updater.install();
}

/**
 * What the page is told: with `again` (the menu, the settings) what GitHub says now, without it
 * what the start found. A start that got no answer asks again when the window is next opened.
 */
async function update(again?: boolean): Promise<Update | undefined> {
	if (!RELEASE_API) return undefined;
	if (again) return askForUpdate();
	if (prefs.updates) await (atStart ??= askForUpdate().then((said) => (said.status === "unknown" && (atStart = undefined), said)));
	return withUpdater(known);
}

// ---- menus -------------------------------------------------------------------------------------

/** Resolves the ManagedWindow for a menu click (focused window, else most recently focused, or newly created). */
function menuTarget(bw?: Electron.BaseWindow): ManagedWindow {
	if (bw && "webContents" in bw) {
		const w = byContents.get((bw as BrowserWindow).webContents.id);
		if (w && !w.win.isDestroyed()) return w;
	}
	return show();
}

/** A menu item that asks the focused window's page to do something: the page knows which conversation is in front. */
const item = (label: string, command: string, accelerator?: string, more: MenuItemConstructorOptions = {}): MenuItemConstructorOptions => ({
	// The command is the item's id: what it does can be found whatever its label says.
	id: command,
	label,
	accelerator,
	click: (_m, bw) => {
		const w = menuTarget(bw);
		sendTo(w, "pine:menu", command);
	},
	...more,
});

function buildMenu(): void {
	const template: MenuItemConstructorOptions[] = [
		...(isMac
			? [
					{
						label: "Pine",
						submenu: [{ role: "about" as const }, ...(RELEASE_API ? [item("Check for Updates…", "updates")] : []), { type: "separator" as const }, item("Settings…", "settings", "Cmd+,"), item("Add a Device…", "add-device", "Cmd+Shift+D"), ...(RESOURCES && fs.existsSync(path.join(RESOURCES, "bin", "pine")) ? [{ label: "pine in a Terminal…", click: () => void commandFromMenu() }] : []), { type: "separator" as const }, { role: "services" as const }, { type: "separator" as const }, { role: "hide" as const }, { role: "hideOthers" as const }, { role: "unhide" as const }, { type: "separator" as const }, { role: "quit" as const }],
					},
				]
			: []),
		{
			label: "File",
			submenu: [
				{
					label: "New Window",
					accelerator: "CmdOrCtrl+N",
					click: (_m, bw) => {
						const from = bw && "webContents" in bw ? byContents.get((bw as BrowserWindow).webContents.id) : focusedWindow();
						if (windows.size < MAX_WINDOWS) openNewWindow(undefined, from);
					},
				},
				{ type: "separator" },
				item("Quick Ask…", "quick-ask", "CmdOrCtrl+J"),
				item("New Conversation", "new", "CmdOrCtrl+T"),
				item("New Conversation with…", "agent", "CmdOrCtrl+Shift+T"),
				item("Open Folder…", "open-folder", "CmdOrCtrl+O"),
				item("New Conversation in a Worktree…", "new-worktree", "CmdOrCtrl+Alt+T"),
				{ type: "separator" },
				item("Attach Files…", "attach", "CmdOrCtrl+Shift+A"),
				item("Save File", "save", "CmdOrCtrl+S"),
				item("Export Conversation…", "export", "CmdOrCtrl+Shift+E"),
				{ type: "separator" },
				{
					label: "Close Tab",
					accelerator: "CmdOrCtrl+W",
					click: (_m, bw) => {
						const w = bw && "webContents" in bw ? byContents.get((bw as BrowserWindow).webContents.id) : focusedWindow();
						if (!w || w.win.isDestroyed()) return;
						if (!w.ready) w.win.close();
						else sendTo(w, "pine:menu", "close");
					},
				},
				{
					label: "Close Window",
					accelerator: "CmdOrCtrl+Shift+W",
					click: (_m, bw) => {
						const w = bw && "webContents" in bw ? byContents.get((bw as BrowserWindow).webContents.id) : focusedWindow();
						if (w && !w.win.isDestroyed()) w.win.close();
					},
				},
				...(isMac ? [] : [{ type: "separator" as const }, item("Settings…", "settings", "Ctrl+,"), item("Add a Device…", "add-device", "Ctrl+Shift+D"), { role: "quit" as const }]),
			],
		},
		{ label: "Edit", submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "pasteAndMatchStyle" }, { role: "selectAll" }, { type: "separator" }, item("Find in Conversation", "find", "CmdOrCtrl+F"), item("Copy Last Answer", "copy", "CmdOrCtrl+Shift+C"), item("Stash Message", "stash", "CmdOrCtrl+Shift+S"), ...(isMac || !voiceTools().unavailable ? [item("Dictate Message", "voice", "Ctrl+R")] : [])] },
		{
			label: "View",
			submenu: [
				item("Command Palette…", "palette", "CmdOrCtrl+K"),
				{ type: "separator" },
				item("Toggle Sidebar", "sidebar", "CmdOrCtrl+B"),
				item("Toggle Panel", "code", "CmdOrCtrl+Alt+B"),
				item("Agent", "code-agent", "CmdOrCtrl+Shift+I"),
				item("Files", "code-files", "CmdOrCtrl+Shift+F"),
				item("Changes", "code-changes", "CmdOrCtrl+Shift+G"),
				item("Terminal", "code-terminal", "Ctrl+`"),
				item("Toggle Browser", "browser", "CmdOrCtrl+Shift+B"),
				item("Toggle Design", "design", "CmdOrCtrl+Shift+U"),
				item("Toggle Views", "view", "CmdOrCtrl+Shift+O"),
				item("Attention", "attention", "CmdOrCtrl+Shift+N"),
				item("Events", "events", "CmdOrCtrl+Shift+L"),
				{ type: "separator" },
				// Off a Mac the window's controls are as tall as the bar, which zooms with the page: they follow it (zoomBy). The keys are the roles' own.
				...(isMac
					? [{ role: "resetZoom" as const }, { role: "zoomIn" as const }, { role: "zoomOut" as const }]
					: [
							{ label: "Actual Size", accelerator: "CmdOrCtrl+0", click: (_m, bw) => zoomBy(menuTarget(bw), undefined) },
							{ label: "Zoom In", accelerator: "CmdOrCtrl+Plus", click: (_m, bw) => zoomBy(menuTarget(bw), 0.5) },
							{ label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: (_m, bw) => zoomBy(menuTarget(bw), -0.5) },
						]),
				{ type: "separator" },
				{ role: "togglefullscreen" },
				// From a checkout only. The developer tools have the Mac's key everywhere (⌥⌘I, Ctrl+Alt+I): Electron's own elsewhere,
				// Ctrl+Shift+I, is the Agent view's above. Reload is ⌘R on a Mac, beside Dictate's ⌃R; elsewhere both would be
				// Ctrl+R, which stays Dictate's, and Reload is F5.
				...(app.isPackaged ? [] : [{ type: "separator" as const }, { role: "reload" as const, ...(isMac ? {} : { accelerator: "F5" }) }, { role: "toggleDevTools" as const, accelerator: "CmdOrCtrl+Alt+I" }]),
			],
		},
		{
			label: "Conversation",
			submenu: [
				item("Stop", "stop", "CmdOrCtrl+."),
				{ type: "separator" },
				item("Undo Last Message", "undo", "CmdOrCtrl+Shift+Z"),
				item("Redo Last Message", "redo", "CmdOrCtrl+Shift+Y"),
				item("Shorten (Compact)", "compact"),
				item("Start Over (Reset)…", "reset"),
				{ type: "separator" },
				item("Model…", "model", "CmdOrCtrl+Shift+M"),
				item("Reasoning…", "reasoning"),
				item("Mode…", "mode", "CmdOrCtrl+Shift+P"),
				item("Goal…", "goal"),
				item("Worktree…", "worktree"),
				{ type: "separator" },
				item("Pin", "pin"),
				item("Rename…", "rename"),
				{ type: "separator" },
				item("Back", "back", isMac ? "Cmd+[" : "Alt+Left"),
				item("Forward", "forward", isMac ? "Cmd+]" : "Alt+Right"),
				{ type: "separator" },
				item("Next Tab", "next-tab", "Ctrl+Tab"),
				item("Previous Tab", "prev-tab", "Ctrl+Shift+Tab"),
				...Array.from({ length: 9 }, (_, i) => item(`Tab ${i + 1}`, `tab-${i + 1}`, `CmdOrCtrl+${i + 1}`, { visible: false, acceleratorWorksWhenHidden: true })),
			],
		},
		// The Mac's Window menu has no Close, and ⌘W closes the tab. Electron's elsewhere has Close on Ctrl+W, Close Tab's key:
		// there it is the Mac's, and the window closes with its own button, as with the red one.
		isMac ? { role: "windowMenu" } : { label: "Window", submenu: [{ role: "minimize" }, { role: "zoom" }] },
		{ role: "help", submenu: [item("Pine Manual", "manual"), item("Keys and Commands", "help"), ...(RELEASE_API && !isMac ? [item("Check for Updates…", "updates")] : []), { label: "pine on GitHub", click: () => openOutside("https://github.com/pmndre/pine") }] },
	];
	Menu.setApplicationMenu(Menu.buildFromTemplate(template));
	// The Dock's menu: open a new window or add a device while Pine is in the background.
	if (isMac)
		app.dock?.setMenu(
			Menu.buildFromTemplate([
				{ label: "New Window", click: () => (windows.size < MAX_WINDOWS ? openNewWindow(undefined, focusedWindow()) : undefined) },
				{ label: "Add a Device…", click: openAddDevice },
			]),
		);
}

// ---- what the page may ask for -----------------------------------------------------------------

function handle<T extends unknown[]>(channel: string, fn: (w: ManagedWindow, ...args: T) => unknown): void {
	ipcMain.handle(channel, (e, ...args) => {
		const w = windowFromEvent(e);
		if (!w) throw new Error("not from the app's page");
		return fn(w, ...(args as T));
	});
}

const badgeColor = () => prefs.look?.colors.bad ?? DEFAULT_BADGE_COLOR;

function buildTrayImage(hasBadge: boolean, color: string): Electron.NativeImage {
	const img = nativeImage.createEmpty();
	for (const { scaleFactor, size } of trayIconSizes(process.platform)) {
		img.addRepresentation({ scaleFactor, buffer: renderTrayIconPng({ size, badge: hasBadge, badgeColor: color }) });
	}
	return img;
}

function openAddDevice(): void {
	const target = ensureLocalWindow();
	if (target.ready) sendTo(target, "pine:menu", "add-device");
	else target.pendingCommands.push("add-device");
}

/** System tray icon on Linux and Windows while "Keep pine running after the app quits" is enabled. */
const tray = new TrayController<Electron.NativeImage, Electron.Menu>({
	platform: process.platform,
	headless: HEADLESS,
	createTray: (image) => new Tray(image),
	createImage: buildTrayImage,
	buildMenu: (template) => Menu.buildFromTemplate(template),
	actions: {
		open: () => void show(),
		newWindow: () => {
			if (windows.size < MAX_WINDOWS) openNewWindow(undefined, focusedWindow());
		},
		addDevice: openAddDevice,
		quit: () => app.quit(),
	},
});

/** Live desktop notifications: tracks instances, suppresses when Pine is focused, routes approval actions, and auto-dismisses. */
const notifications = new NotificationCenter<Notification>({
	platform: process.platform,
	isSupported: () => Notification.isSupported(),
	isEnabled: () => prefs.notify,
	isAppFocused: anyWindowFocused,
	isApprovalPending: (envKey, approvalId) => Boolean(streams.get(envKey)?.approvals.has(approvalId)),
	create: (spec) => new Notification(spec),
	removeDelivered: isMac ? (id) => Notification.remove(id) : undefined,
});

function wire(): void {
	handle("pine:state", (w) => {
		const envKey = w.host ?? "";
		const stream = streams.get(envKey);
		const initialTab = w.initialTab;
		const initialDraft = w.initialDraft;
		const noTab = w.noTab;
		// One-shot startup hints are consumed on the first state read; subsequent reloads restore w.layout.
		w.initialTab = undefined;
		w.initialDraft = undefined;
		w.noTab = undefined;
		return {
			state: w.state,
			connected: Boolean(w.service && stream?.service === w.service && stream.connected),
			home: prefs.home ?? process.env.PINE_HOME,
			prefs: publicPrefs(),
			platform: process.platform,
			focused: !w.win.isDestroyed() && w.win.isFocused(),
			updates: Boolean(RELEASE_API),
			versions: { app: app.getVersion(), electron: process.versions.electron },
			views: true,
			windowAppearance: { live: isMac || process.platform === "win32", active: isWindowTranslucent(w.transparent) },
			selfUpdate: Boolean(updater),
			windowId: w.id,
			windowLayout: w.layout,
			chromeLayout: w.chromeLayout,
			...(prefs.envSidebars ? { envSidebars: { ...prefs.envSidebars } } : {}),
			noTab,
			initialTab,
			initialDraft,
			openHosts: openHostsList(),
			...(isMac ? { share: { files: true } } : {}),
		};
	});
	handle("pine:call", async (w, method: string, url: string, body?: unknown) => {
		const service = w.service;
		// The app says again and again that it shows the browser. To this computer's pine it also says where its own
		// browser is, with the word to reach it, which the page never holds.
		if (method === "POST" && url === "/browser/embedded" && service && !service.host) {
			await browsers.start().catch(() => {});
			return callDaemon(service, method, url, { host: browsers.url });
		}
		// Protect tab-scoped subscriptions when closing a non-main conversation tab that is still open in another window on the same environment.
		if (method === "POST") {
			const m = /^\/agents\/([^/]+)\/close$/.exec(url);
			const session = body && typeof body === "object" && typeof (body as { session?: unknown }).session === "string" ? (body as { session: string }).session : "";
			if (m && session) {
				let agentId: string;
				try {
					agentId = decodeURIComponent(m[1]);
				} catch {
					return { ok: false, status: 400, error: "invalid agent" };
				}
				const key = `${agentId}:${session}`;
				const heldElsewhere = windowsForHost(w.host).some((other) => other !== w && other.tabKeys.has(key));
				if (heldElsewhere) return { ok: true, status: 200, data: { unsubscribed: [] } };
			}
		}
		const res = await callDaemon(service, method, url, body);
		if (res.status === 404 && method === "GET" && url.startsWith("/releases/")) {
			const fallback = await handleReleaseFallback(app.getPath("userData"), url);
			if (fallback) return fallback;
		}
		if (method === "GET" && url === "/approvals" && res.ok && Array.isArray(res.data)) {
			const entry = streams.get(service?.host ?? "");
			if (entry && entry.service === service) {
				entry.approvals.clear();
				for (const item of res.data) if (item && typeof item.id === "string") entry.approvals.add(item.id);
				refreshBadges();
			}
		}
		return res;
	});
	// Where the browser panel is, and which conversation's tab is in front there: its page is laid over the panel.
	handle("pine:browser-show", (w, key: unknown, index: unknown, bounds: unknown) => {
		const b = bounds as Partial<Bounds> | undefined;
		const coord = (v: unknown, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max;
		const fine = (v: unknown, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= max;
		const place = b && coord(b.x, 20_000) && coord(b.y, 20_000) && coord(b.width, 20_000) && coord(b.height, 20_000) && b.width >= 1 && b.height >= 1 ? { x: b.x, y: b.y, width: b.width, height: b.height } : undefined;
		// (The page's places are in its own points, which the window's zoom makes larger or smaller.
		// Snap inward to integer DIPs once after scaling so fractional split widths never clip the panel border.)
		const zoom = w.win.webContents.getZoomFactor() ?? 1;
		let scaled: Bounds | undefined;
		if (place) {
			const x = Math.max(0, Math.ceil(place.x * zoom - 0.01));
			const y = Math.max(0, Math.ceil(place.y * zoom - 0.01));
			const width = Math.floor((place.x + place.width) * zoom + 0.01) - x;
			const height = Math.floor((place.y + place.height) * zoom + 0.01) - y;
			if (width >= 1 && height >= 1) scaled = { x, y, width, height };
		}
		const tabIndex = index === -1 && !scaled ? -1 : fine(index, 99) ? index : 0;
		return browsers.show(w.win, typeof key === "string" && !w.host && w.service ? key : undefined, tabIndex, scaled);
	});
	handle("pine:browser-focus", (w) => browsers.focus(w.win));
	handle("pine:browser-picture", async (w) => {
		const shot = await browsers.picture(w.win);
		if (!shot) return undefined;
		const zoom = w.win.webContents.getZoomFactor() || 1;
		return {
			url: shot.url,
			x: shot.bounds.x / zoom,
			y: shot.bounds.y / zoom,
			width: shot.bounds.width / zoom,
			height: shot.bounds.height / zoom,
		};
	});
	handle("pine:browser-audio", (w) => (!w.host && w.service ? browsers.audioState() : {}));
	handle("pine:browser-mute", (w, key: unknown, muted: unknown, index?: unknown) => {
		if (w.host || !w.service) return {};
		if (typeof key !== "string" || !key || key.length > 300 || typeof muted !== "boolean") return browsers.audioState();
		const tabIndex = typeof index === "number" && Number.isInteger(index) && index >= 0 && index <= 99 ? index : undefined;
		return browsers.setAudioMuted(key, muted, tabIndex);
	});
	handle("pine:retry", (w) => {
		const inPlace = (w.state.status === "ready" || (w.state.status === "error" && w.state.passing === true)) && w.state.host === w.host;
		if (w.service) {
			const s = w.service;
			const envKey = s.host ?? "";
			if (held.get(envKey) === s) {
				connecting.delete(envKey);
				held.delete(envKey);
			}
			const entry = streams.get(envKey);
			if (entry?.service === s) {
				entry.abort.abort();
				streams.delete(envKey);
				refreshBadges();
			}
			void letGo(s);
		}
		return startService(w, { quiet: inPlace });
	});
	handle("pine:update", (_w, again?: boolean) => update(again === true));
	handle("pine:install-update", () => installUpdate());
	handle("pine:restart", async (w) => {
		// Only a daemon of this app's own is its to restart; another one is somebody's terminal.
		const s = w.service;
		if (!s?.started) throw new Error("this pine was started somewhere else (a terminal, a service). Restart it there.");
		const envKey = s.host ?? "";
		if (held.get(envKey) !== s) return;
		const entry = streams.get(envKey);
		if (entry?.service === s) {
			entry.abort.abort();
			streams.delete(envKey);
		}
		connecting.delete(envKey);
		held.delete(envKey);
		await s.stop(true);
		for (const viewer of windowsForHost(s.host)) void startService(viewer);
	});
	handle("pine:init", async (w) => {
		launch ??= await findPine(APP_ROOT, RESOURCES);
		const linux = process.platform === "linux";
		const home = cleanHome(prefs.home);
		const args = ["init", ...(home ? [home] : []), ...(linux ? [] : ["--yes"])];
		let leftToOwner = false;
		const code = await runPine(
			launch,
			args,
			(line) => {
				if (linux && line.includes("Nobody is here to say yes")) leftToOwner = true;
				sendTo(w, "pine:init-line", line);
			},
			process.env.PINE_SKIP_DOWNLOADS ? { PINE_SKIP_DOWNLOADS: "1" } : {},
		);
		return code === 0 && leftToOwner ? "administrator" : code;
	});
	handle("pine:browser", async (w) => {
		launch ??= await findPine(APP_ROOT, RESOURCES);
		return runPine(launch, ["browser-install"], (line) => sendTo(w, "pine:init-line", line), process.env.PINE_SKIP_DOWNLOADS ? { PINE_SKIP_DOWNLOADS: "1" } : {});
	});
	handle("pine:command", async (_w, action?: string) => {
		const env = await loginEnv();
		return worded(action === "install" ? await install(RESOURCES, env) : action === "remove" ? await remove(RESOURCES, env) : look(RESOURCES, env));
	});
	handle("pine:use", (w, host?: string) => useInWindow(w, typeof host === "string" ? host : undefined));
	handle("pine:new-window", (w, raw?: unknown) => {
		openNewWindow(cleanNewWindowOptions(raw), w);
	});
	handle("pine:tab-drag", (w, raw?: unknown) => {
		const drag = cleanTabDrag(raw);
		if (drag) startTabDrag(w, drag);
	});
	handle("pine:tab-drag-end", (w, raw?: unknown) => endTabDrag(w, raw));
	handle("pine:tab-drop", (w) => dropTab(w));
	handle("pine:close-window", (w) => {
		if (!w.win.isDestroyed()) w.win.close();
	});
	handle("pine:computer-float", (w, active: unknown) => setComputerFloat(w, active === true));
	handle("pine:window-layout", async (w, raw: unknown) => {
		const layout = cleanWindowLayout(raw);
		if (!layout) return;
		// Ignore stale in-flight snapshots from before an environment switch in this window.
		if ((layout.host ?? "") !== (w.host ?? "")) return;
		w.layout = layout;
		w.chromeLayout = chromeOf(layout);
		prefs.envSidebars = { ...prefs.envSidebars, [w.host ?? ""]: sidebarOf(layout) };
		w.tabKeys = new Set(layout.tabs.map((t) => `${t.agent}:${t.session}`));
		if (!quitting) {
			prefs.windows = snapshotOpenWindows();
			scheduleSaveWindows();
		}
		await syncDaemonTabs(w.host, w);
	});
	// A machine or local home is added by its name/path alone; it is connected to when it is picked.
	handle("pine:hosts-add", (_w, value: string) => {
		const host = hostOf(String(value ?? ""));
		if (!host) throw new Error("Write the machine as you would after ssh: host or user@host.");
		if (host.startsWith("wsl:") && process.platform !== "win32") throw new Error("WSL exists only on Windows. This computer has none.");
		const dir = localHomeOf(host);
		if (dir && samePath(dir, primaryHome())) throw new Error("That folder is already this computer's main Pine home.");
		const already = dir ? prefs.hosts.some((h) => { const other = localHomeOf(h); return Boolean(other && samePath(other, dir)); }) : prefs.hosts.includes(host);
		if (!already) {
			if (prefs.hosts.length >= 20) throw new Error("The list already has 20 environments. Forget one first.");
			prefs.hosts.push(host);
			savePrefs();
			broadcastPrefs();
		}
		return publicPrefs();
	});
	handle("pine:hosts-forget", (w, host: string, options?: { closeWindows?: boolean }) => {
		const using = windowsForHost(host);
		if (using.includes(w)) throw new Error("The app is using this machine. Switch to another one first.");
		if (using.length && !options?.closeWindows) throw new Error("Another window is using this machine.");
		if (prefs.hosts.includes(host)) notePrefs(prefsFile(), `machine ${host} left the list: forgotten in Settings > Environments`);
		prefs.hosts = prefs.hosts.filter((h) => h !== host);
		if (prefs.use === host) prefs.use = undefined;
		if (prefs.envSidebars && host in prefs.envSidebars) {
			const { [host]: _, ...rest } = prefs.envSidebars;
			prefs.envSidebars = Object.keys(rest).length ? rest : undefined;
		}
		for (const other of using) if (!other.win.isDestroyed()) other.win.close();
		savePrefs();
		// Its connection ends, and a pine it started there with it.
		connecting.delete(host);
		const s = held.get(host);
		if (s) (held.delete(host), void letGo(s));
		pruneStreams();
		broadcastPrefs();
		broadcastOpenHosts();
		return publicPrefs();
	});
	handle("pine:prefs", (w, change: Partial<Prefs>) => {
		let globalChanged = false;
		if (typeof change.notify === "boolean") {
			prefs.notify = change.notify;
			globalChanged = true;
		}
		if (typeof change.worktreeByDefault === "boolean") {
			prefs.worktreeByDefault = change.worktreeByDefault;
			globalChanged = true;
		}
		if (typeof change.hoverPreviews === "boolean") {
			prefs.hoverPreviews = change.hoverPreviews;
			globalChanged = true;
		}
		if (change.openLinks === "pine" || change.openLinks === "browser") {
			prefs.openLinks = change.openLinks;
			globalChanged = true;
		}
		if ("voiceLanguage" in change) {
			prefs.voiceLanguage = cleanSpeechLanguage(change.voiceLanguage);
			globalChanged = true;
		}
		if (typeof change.updates === "boolean") {
			prefs.updates = change.updates;
			globalChanged = true;
		}
		if (typeof change.autoUpdate === "boolean") {
			prefs.autoUpdate = change.autoUpdate;
			globalChanged = true;
			// Turned on with a newer release known: it is downloaded now. Either way the page is told how the update stands.
			downloadUpdate();
			broadcast("pine:update-state", withUpdater(known));
		}
		if (typeof change.keepRunning === "boolean") {
			prefs.keepRunning = change.keepRunning;
			tray.sync(prefs.keepRunning);
			pruneStreams();
			globalChanged = true;
		}
		if ("home" in change) {
			const home = cleanHome(change.home);
			if (home !== prefs.home) {
				prefs.home = home;
				globalChanged = true;
				// Another home is another pine: let go of the old local service and reconnect every open local window.
				connecting.delete("");
				const old = held.get("");
				if (old) {
					held.delete("");
					const entry = streams.get("");
					if (entry?.service === old) {
						entry.abort.abort();
						streams.delete("");
					}
					void letGo(old);
				}
				for (const viewer of windowsForHost(undefined)) {
					cancelTabDrag(viewer);
					notifications.dismissWindow(viewer.id);
					void startService(viewer);
				}
			}
		}
		// The theme this window's environment draws now: each window keeps its own background/overlay,
		// while OS-level nativeTheme.themeSource follows the focused window.
		if ("look" in change) {
			const look = cleanLook(change.look);
			w.look = look;
			refreshWindowBackground(w);
			if (w.win.isFocused() || focusedWindow() === w) {
				prefs.look = look;
				nativeTheme.themeSource = look?.kind ?? "dark";
				refreshBadges();
				globalChanged = true;
			}
		}
		if ("appearance" in change) {
			const next = cleanAppearance(change.appearance, process.platform, prefs.appearance);
			if (next.material !== prefs.appearance.material || next.opacity !== prefs.appearance.opacity) {
				const materialChanged = next.material !== prefs.appearance.material;
				prefs.appearance = next;
				globalChanged = true;
				if (materialChanged) {
					for (const managed of windows.values()) {
						if (managed.win.isDestroyed()) continue;
						applyLiveAppearance(managed.win, process.platform, prefs.appearance, solidBackground(managed.look), managed.transparent);
						if (!isMac) managed.win.setTitleBarOverlay(windowControls(managed.win.webContents.getZoomFactor(), managed.look, managed.transparent));
					}
				}
			}
		}
		if (globalChanged) {
			savePrefs();
			broadcastPrefs();
		}
		return publicPrefs();
	});
	// Browser access: its state, and the owner's changes to it.
	handle("pine:access", async (w) => accessForWindow(await accessOn().state(), w));
	handle("pine:access-set", async (w, change: unknown) => accessForWindow(await accessOn().set(parseAccessChange(change)), w));
	handle("pine:access-pair", () => accessOn().openPairing());
	handle("pine:access-cancel", () => accessOn().cancelPairing());
	// The link of the open pairing, put on the clipboard here: the page is never told the link, so it cannot copy it itself.
	handle("pine:access-copy", async () => {
		const { pairing } = await accessOn().state();
		if (!pairing) throw new Error("No pairing is open. Press Add a device.");
		clipboard.writeText(pairing.link);
	});
	handle("pine:access-answer", (_w, yes: unknown, id: unknown, digits: unknown) => accessOn().answer(yes === true, typeof id === "string" ? id.slice(0, 64) : undefined, typeof digits === "string" ? digits.slice(0, 8) : undefined));
	handle("pine:access-remove", (_w, id: unknown) => {
		if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error("That device is not in the list.");
		return accessOn().remove(id);
	});
	handle("pine:pick-folder", async (w, title?: string) => {
		const r = await dialog.showOpenDialog(w.win, { title: typeof title === "string" ? title.slice(0, 80) : "Choose a folder", properties: ["openDirectory", "createDirectory"] });
		if (r.canceled) return undefined;
		const p = forDaemon(w.host, r.filePaths[0]);
		if (!p) throw new Error(`${r.filePaths[0]} cannot be reached from ${wslOf(w.host)}. Pick a folder on one of this computer's drives, or one inside the distribution.`);
		return p;
	});
	// A file dropped on the page, by the path the daemon knows it under.
	ipcMain.on("pine:daemon-path", (e, p: unknown) => {
		const w = windowFromEvent(e);
		if (!w) {
			e.returnValue = "";
			return;
		}
		e.returnValue = typeof p === "string" && p ? (forDaemon(w.host, p) ?? "") : "";
	});
	// Other pine daemons currently running on this computer with a different home folder (`pine list --json`).
	handle("pine:local-daemons", async () => {
		try {
			launch ??= await findPine(APP_ROOT, RESOURCES);
		} catch {
			return [];
		}
		const found = await listLocalDaemons(launch, { primaryHome: primaryHome() });
		discoveredLocal.clear();
		for (const d of found) discoveredLocal.set(d.host, d);
		return found;
	});
	// WSL on this Windows computer: its distributions, and the pine this app carries brought into one.
	handle("pine:wsl-distros", async () => (process.platform === "win32" ? await wslDistros() : []));
	handle("pine:wsl-install", async (_w, distro: string) => {
		if (process.platform !== "win32" || !app.isPackaged) throw new Error("Only the Pine app for Windows installs pine into WSL.");
		const d = hostOf(`wsl:${String(distro)}`)?.slice(4);
		if (!d) throw new Error("There is no such distribution.");
		await installIntoWsl(d, app.getVersion(), process.resourcesPath);
		await new Promise<void>((resolve, reject) => {
			const [file, ...args] = initCommand(d);
			const c = spawn(file, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
			let err = "";
			c.stderr!.setEncoding("utf8").on("data", (d: string) => (err = (err + d).slice(-4000)));
			c.on("error", reject);
			c.on("close", (code) => (code === 0 || /sandbox/i.test(err) ? resolve() : reject(new Error(err.trim().slice(-400) || `pine init ended with ${code}`))));
		});
		return { sandbox: `wsl --distribution ${d} --exec ~/.local/share/pine-app/bin/pine init` };
	});
	handle("pine:save-text", async (w, name: string, text: string) => {
		const r = await dialog.showSaveDialog(w.win, { defaultPath: path.join(app.getPath("documents"), path.basename(String(name))) });
		if (r.canceled || !r.filePath) return undefined;
		fs.writeFileSync(r.filePath, String(text));
		return r.filePath;
	});
	handle("pine:download", async (w, url: string, body: unknown, suggestedName?: string) => {
		const service = w.service;
		if (!service) throw new Error("pine is not running yet");
		if (!isDownloadPath(url)) throw new Error("not a download endpoint");
		const safeName = cleanDownloadName(suggestedName);
		const r = await dialog.showSaveDialog(w.win, { defaultPath: path.join(app.getPath("downloads"), safeName) });
		if (r.canceled || !r.filePath || w.service !== service) return undefined;
		// Never truncate the owner's existing file if the remote stream fails halfway through.
		const dir = await fs.promises.mkdtemp(path.join(path.dirname(r.filePath), ".pine-download-"));
		const temp = path.join(dir, "download");
		try {
			const { response } = await downloadFromDaemon(service, url, body);
			if (response.body) await pipeline(Readable.fromWeb(response.body as any), fs.createWriteStream(temp, { mode: 0o600 }));
			else await fs.promises.writeFile(temp, "", { mode: 0o600 });
			await fs.promises.rename(temp, r.filePath);
			return r.filePath;
		} finally {
			await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
		}
	});
	handle("pine:open", (_w, url: string) => openOutside(String(url)));
	handle("pine:reveal", (w, file: string) => {
		// Shown in the Finder, never opened: opening would start whatever the file is. A path of WSL's is Windows' first.
		const d = wslOf(w.host);
		const here = typeof file === "string" && d && file.startsWith("/") ? fromWsl(file, d) : file;
		if (typeof here === "string" && path.isAbsolute(here) && fs.existsSync(here)) shell.showItemInFolder(here);
	});
	handle("pine:notify", (w, title: string, body: string, tab?: string, options?: NotifyOptions) => {
		const envKey = w.host ?? "";
		const service = w.service;
		const approvalId = typeof options?.approvalId === "string" && options.approvalId.trim() ? options.approvalId.trim() : undefined;
		const focusTab = () => {
			if (w.win.isDestroyed() || w.service !== service || (w.host ?? "") !== envKey) return;
			showWindow(w);
			if (approvalId && streams.get(envKey)?.approvals.has(approvalId)) sendTo(w, "pine:menu", `approval:${approvalId}`);
			else if (tab) sendTo(w, "pine:menu", `focus:${tab}`);
		};
		notifications.show({
			envKey,
			windowId: w.id,
			title: String(title ?? ""),
			body: String(body ?? ""),
			tab: typeof tab === "string" ? tab : undefined,
			options,
			onClick: focusTab,
			onAction: (id, action) => {
				const entry = streams.get(envKey);
				if (!entry?.approvals.has(id) || entry.service !== service) return;
				void callDaemon(service, "POST", `/approvals/${encodeURIComponent(id)}`, { allow: action.allow, always: action.always === true })
					.then((res) => {
						const decided = res.ok && Boolean((res.data as { decided?: unknown } | undefined)?.decided);
						if (!decided && streams.get(envKey)?.approvals.has(id)) focusTab();
					})
					.catch(() => {
						if (streams.get(envKey)?.approvals.has(id)) focusTab();
					});
			},
		});
	});
	handle("pine:badge", (w, count: number) => {
		w.badgeCount = Math.max(0, Number(count) || 0);
		refreshBadges();
	});
	// Dictating a message. The words are recognised on this computer by the helper the terminal UI
	// uses too (src/tui/voice.ts): voice.swift on a Mac, voice.cs on Windows (both with Cohere
	// Transcribe 2 when it is installed), whisper.cpp on Linux.
	handle("pine:voice-start", async (w, language?: string) => {
		// Two starts in the same window can overlap while the helper builds.
		const prev = voice;
		const mine: Dictation = { window: w };
		voice = mine;
		wakeWord?.setPaused("dictating", true);
		prev?.listening?.cancel();
		if (prev && prev.window !== w) sendTo(prev.window, "pine:voice", { type: "done" });
		const lang = typeof language === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language) ? language : undefined;
		let command: string[];
		try {
			if (process.env.PINE_DESKTOP_VOICE) command = process.env.PINE_DESKTOP_VOICE.startsWith("[") ? (JSON.parse(process.env.PINE_DESKTOP_VOICE) as string[]).map(String) : [process.env.PINE_DESKTOP_VOICE];
			else {
				if (!isMac && !isWindows && process.platform !== "linux") throw new Error(NOT_HERE);
				if (isWindows) {
					const source = [...(app.isPackaged ? [path.join(process.resourcesPath, "pine")] : []), path.join(APP_ROOT, "..")].map((root) => path.join(root, "src", "tui", "voice.cs")).find((f) => fs.existsSync(f));
					if (!source) throw new Error("this app has no voice input on Windows because the voice helper's source was not found. Update the app.");
					if (!csc()) throw new Error(NO_CSC);
					// Only Cohere needs pine's own Node: without one, Windows recognises as before.
					launch ??= await findPine(APP_ROOT, RESOURCES).catch(() => undefined);
					command = cohereOr(buildVoiceWindows(path.join(app.getPath("userData"), "voice"), { source }), path.dirname(source), lang);
				} else if (isMac) {
					launch ??= await findPine(APP_ROOT, RESOURCES);
					const source = path.join(pineRoot(launch) ?? "", "src", "tui", "voice.swift");
					if (!fs.existsSync(source)) throw new Error("this pine has no voice input because the voice helper's source was not found. Update pine.");
					command = cohereOr(await buildVoice(path.join(app.getPath("userData"), "voice"), source), path.dirname(source), lang);
				} else {
					launch ??= await findPine(APP_ROOT, RESOURCES);
					const root = pineRoot(launch) ?? "";
					const helper = [".js", ".ts"].map((ext) => path.join(root, "src", "tui", `voice-whisper${ext}`)).find((f) => fs.existsSync(f));
					if (!helper) throw new Error("this pine has no voice input on Linux because the voice helper was not found. Update pine.");
					const node = launch.argv.length > 1 ? launch.argv[0] : onPath("node", launch.env);
					if (!node) throw new Error("voice input on Linux runs on Node, and no node was found on this computer. Install Node 24 or newer from https://nodejs.org, then try again.");
					const tools = voiceTools("linux", undefined, { node, helper });
					if (tools.unavailable) throw new Error(tools.unavailable);
					command = await tools.program();
				}
			}
		} catch (e) {
			if (voice !== mine) return;
			voice = undefined;
			wakeWord?.setPaused("dictating", false);
			throw e;
		}
		if (w.win.isDestroyed() || voice !== mine) {
			if (voice === mine) {
				voice = undefined;
				wakeWord?.setPaused("dictating", false);
			}
			return;
		}
		mine.listening = new Listening(command, lang, {
			ready: () => voice === mine && sendTo(w, "pine:voice", { type: "ready" }),
			bars: (bars) => voice === mine && sendTo(w, "pine:voice", { type: "bars", bars }),
			partial: (text) => voice === mine && sendTo(w, "pine:voice", { type: "partial", text }),
			model: (state) => voice === mine && sendTo(w, "pine:voice", { type: "model", state }),
			done: (text, error) => {
				if (voice !== mine) return;
				voice = undefined;
				wakeWord?.setPaused("dictating", false);
				sendTo(w, "pine:voice", { type: "done", text, error });
			},
		});
	});
	handle("pine:voice-stop", (w, cancel?: boolean) => {
		if (w !== voice?.window) return;
		if (!voice.listening) {
			voice = undefined;
			wakeWord?.setPaused("dictating", false);
			sendTo(w, "pine:voice", { type: "done" });
		} else if (cancel) voice.listening.cancel();
		else voice.listening.stop();
	});
	handle("pine:speak", (w, text: string, options?: SpeakOptions) => {
		if (speech && speech.window !== w) stopSpeech();
		if (!speech) {
			const { neural } = ensureVoiceModels();
			const wavTempDir = path.join(app.getPath("userData"), "voices", ".tmp");
			const session: SpeechSession = {
				window: w,
				speaker: new DesktopSpeaker(
					(event) => {
						if (speech === session) {
							if (event.type === "start") wakeWord?.setPaused("speaking", true);
							else if (event.type === "done") wakeWord?.setPaused("speaking", false);
							sendTo(w, "pine:speech", event);
						}
					},
					undefined,
					neural,
					undefined,
					wavTempDir,
				),
			};
			speech = session;
		}
		wakeWord?.setPaused("speaking", true);
		speech.speaker.speak(text, options);
	});
	handle("pine:speak-stop", (w) => {
		if (w !== speech?.window) return;
		speech.speaker.stop();
		wakeWord?.setPaused("speaking", false);
	});
	handle("pine:speech-claim", (w) => {
		stopSpeech();
		if (speechOwner && speechOwner.window !== w) clearSpeechOwner();
		for (const other of windows.values()) {
			if (other !== w && !other.win.isDestroyed()) sendTo(other, "pine:speech-claimed");
		}
	});
	handle("pine:speech-state", (w, raw: unknown) => {
		const info = parseSpeechOwner(raw);
		if (!info) {
			clearSpeechOwner(w);
			return;
		}
		speechOwner = { window: w, info };
		broadcastSpeechOwner();
	});
	handle("pine:speech-owner", (w) => (speechOwner && speechOwner.window !== w ? speechOwner.info : null));
	handle("pine:speech-focus", () => {
		const target = speechOwner?.window;
		if (!target || target.win.isDestroyed()) return;
		if (target.win.isMinimized()) target.win.restore();
		target.win.show();
		target.win.focus();
		sendTo(target, "pine:speech-focus");
	});
	handle("pine:speech-stop-remote", (w) => {
		const owner = speechOwner?.window;
		if (!owner || owner === w) return;
		if (speech?.window === owner) stopSpeech();
		clearSpeechOwner(owner);
		if (!owner.win.isDestroyed()) sendTo(owner, "pine:speech-claimed");
	});
	handle("pine:voice-models-status", () => ensureVoiceModels().models.status());
	handle("pine:voice-model-select", (_w, id: unknown) => ensureVoiceModels().models.select(typeof id === "string" ? id : ""));
	handle("pine:voice-model-download", (_w, id: unknown) => ensureVoiceModels().models.startDownload(typeof id === "string" ? id : ""));
	handle("pine:voice-model-cancel", (_w, id: unknown) => ensureVoiceModels().models.cancelDownload(typeof id === "string" ? id : ""));
	handle("pine:voice-model-delete", (_w, id: unknown) => ensureVoiceModels().models.deletePack(typeof id === "string" ? id : ""));
	handle("pine:wake-word-status", () => ensureWakeWord().status());
	handle("pine:wake-word-set-enabled", (_w, enabled: unknown) => ensureWakeWord().setEnabled(enabled === true));
	handle("pine:wake-word-set-phrase", (_w, phrase: unknown) => ensureWakeWord().setPhrase(phrase));
	handle("pine:wake-word-cancel-download", () => ensureWakeWord().cancelDownload());
	handle("pine:wake-word-delete-model", () => ensureWakeWord().deleteModel());
	// The owner's terminal beside a conversation. What is written into it comes from the page's
	// keyboard, or from a code block of an answer that the owner ran with its button.
	handle("pine:term-open", (w, id: string, cwd?: string, cols?: number, rows?: number) => terminals.open(String(id), cwd, cols, rows, w.id));
	handle("pine:term-list", (w, prefix: string) => terminals.list(String(prefix), w.id));
	handle("pine:term-write", (w, id: string, data: string) => terminals.write(String(id), data, w.id));
	handle("pine:term-run", (w, id: string, code: string) => terminals.run(String(id), code, w.id));
	handle("pine:term-resize", (w, id: string, cols: number, rows: number) => terminals.resize(String(id), cols, rows, w.id));
	handle("pine:term-close", (w, id: string) => terminals.close(String(id), w.id));
	// Off a Mac the window shows no menu bar (createWindow): the page's menu button opens the menus at its place, given in the page's pixels.
	handle("pine:app-menu", (w, x: number, y: number) => {
		if (w.win.isDestroyed() || isMac) return;
		const zoom = w.win.webContents.getZoomFactor();
		Menu.getApplicationMenu()?.popup({ window: w.win, x: Math.round((Number(x) || 0) * zoom), y: Math.round((Number(y) || 0) * zoom) });
	});
	// Copies a PNG picture to the system clipboard for the image context menu.
	const MAX_CLIPBOARD_IMAGE = 25 * 1024 * 1024;
	handle("pine:copy-image", async (_w, png: unknown) => {
		const bytes = png instanceof Uint8Array ? png : png instanceof ArrayBuffer ? new Uint8Array(png) : undefined;
		if (!bytes || !bytes.byteLength || bytes.byteLength > MAX_CLIPBOARD_IMAGE) throw new Error("not an image");
		const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
		if (nativeImage.createFromBuffer(buf).isEmpty()) throw new Error("not a valid image");
		await clipboard.write([new ClipboardItem({ "image/png": new Blob([Uint8Array.from(buf)], { type: "image/png" }) })]);
	});
	// Copies a local file reference to the system clipboard (like ⌘C in Finder / Ctrl+C in Explorer)
	// so video and audio from conversations can be pasted into other apps or the composer.
	handle("pine:copy-file", async (w, file: unknown) => {
		const d = wslOf(w.host);
		const here = typeof file === "string" && d && file.startsWith("/") ? fromWsl(file, d) : file;
		if (typeof here !== "string" || !path.isAbsolute(here) || !fs.existsSync(here) || !fs.statSync(here).isFile()) {
			throw new Error("file not found");
		}
		const entries = fileClipboardEntries(process.platform, here);
		const item: Record<string, Blob> = {};
		for (const [type, bytes] of Object.entries(entries)) item[type] = new Blob([bytes]);
		await clipboard.write([new ClipboardItem(item)]);
	});
	// Native OS share sheet (macOS ShareMenu / NSSharingServicePicker: AirDrop, Messages, Mail, Notes, etc.).
	handle("pine:share", async (w, raw: unknown): Promise<ShareOutcome> => {
		if (!isMac) throw new Error("Native share sheet is not available on this platform.");
		const payload = validateSharePayload(raw, { allowFilePaths: true });
		const filePaths: string[] = [];
		if (payload.filePaths?.length) {
			for (const p of payload.filePaths) {
				if (!path.isAbsolute(p) || !fs.existsSync(p)) throw new Error("File not found.");
				filePaths.push(p);
			}
		}
		if (payload.files?.length || payload.download) {
			const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), SHARE_TMP_PREFIX));
			await fs.promises.chmod(dir, 0o700).catch(() => {});
			shareTempDirs.add(dir);
			const usedNames = new Set<string>();
			const uniqueName = (rawName: string) => {
				const base = cleanShareFileName(rawName);
				if (!usedNames.has(base)) {
					usedNames.add(base);
					return base;
				}
				const ext = path.extname(base);
				const stem = ext ? base.slice(0, -ext.length) : base;
				for (let n = 2; ; n++) {
					const candidate = `${stem}-${n}${ext}`;
					if (!usedNames.has(candidate)) {
						usedNames.add(candidate);
						return candidate;
					}
				}
			};
			try {
				if (payload.files?.length) {
					for (const f of payload.files) {
						const dest = path.join(dir, uniqueName(f.name));
						await fs.promises.writeFile(dest, Buffer.from(f.data.buffer, f.data.byteOffset, f.data.byteLength), { mode: 0o600 });
						filePaths.push(dest);
					}
				}
				if (payload.download) {
					const service = w.service;
					if (!service) throw new Error("pine is not running yet");
					const { response } = await downloadFromDaemon(service, payload.download.url, payload.download.body);
					if (w.service !== service) throw new Error("Environment changed before the file finished downloading.");
					const dest = path.join(dir, uniqueName(payload.download.name));
					if (response.body) {
						const out = fs.createWriteStream(dest, { mode: 0o600 });
						let written = 0;
						const reader = response.body.getReader();
						try {
							while (true) {
								const { done, value } = await reader.read();
								if (done) break;
								written += value.byteLength;
								if (written > MAX_SHARE_TOTAL_BYTES) {
									await reader.cancel().catch(() => {});
									throw new Error("Shared file exceeds the 50 MB limit.");
								}
								if (!out.write(value)) await new Promise<void>((res, rej) => out.once("drain", res).once("error", rej));
							}
							await new Promise<void>((res, rej) => out.end((err?: Error | null) => (err ? rej(err) : res())));
						} catch (e) {
							out.destroy();
							throw e;
						}
					} else {
						await fs.promises.writeFile(dest, "", { mode: 0o600 });
					}
					filePaths.push(dest);
				}
			} catch (e) {
				shareTempDirs.delete(dir);
				await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
				throw e;
			}
		}
		if (w.win.isDestroyed()) return "dismissed";
		const menu = new ShareMenu({
			...(payload.text ? { texts: [payload.text] } : {}),
			...(payload.url ? { urls: [payload.url] } : {}),
			...(filePaths.length ? { filePaths } : {}),
		});
		menu.popup({
			window: w.win,
			...(payload.anchor ? { x: Math.round(payload.anchor.x), y: Math.round(payload.anchor.y + payload.anchor.height) } : {}),
		});
		return "shared";
	});
}

const SHARE_TMP_PREFIX = "pine-share-";
const SHARE_TMP_MAX_AGE_MS = 60 * 60 * 1000;
const shareTempDirs = new Set<string>();

function sweepStaleShareTemps(): void {
	const root = os.tmpdir();
	const cutoff = Date.now() - SHARE_TMP_MAX_AGE_MS;
	void fs.promises
		.readdir(root, { withFileTypes: true })
		.then((entries) =>
			Promise.all(
				entries
					.filter((e) => e.isDirectory() && e.name.startsWith(SHARE_TMP_PREFIX))
					.map(async (e) => {
						const full = path.join(root, e.name);
						const st = await fs.promises.stat(full).catch(() => undefined);
						if (st && st.mtimeMs < cutoff) await fs.promises.rm(full, { recursive: true, force: true }).catch(() => {});
					}),
			),
		)
		.catch(() => {});
}

function cleanupSessionShareTemps(): void {
	for (const dir of shareTempDirs) {
		try {
			fs.rmSync(dir, { recursive: true, force: true });
		} catch {
			// best-effort on quit
		}
	}
	shareTempDirs.clear();
}

/** A dot for the taskbar button on Windows, drawn here: 16 pixels, in the theme's color for what is wrong or waits. */
function waiting(): Electron.NativeImage {
	const hex = (prefs.look?.colors.bad ?? "#d0679d").slice(1, 7);
	const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16));
	const size = 16;
	const pixels = Buffer.alloc(size * size * 4);
	for (let y = 0; y < size; y++) {
		for (let x = 0; x < size; x++) {
			// Covered by a circle of radius 7, with a soft edge one pixel wide; premultiplied, in the order Windows keeps (BGRA).
			const a = Math.max(0, Math.min(1, 7.5 - Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2)));
			pixels.set([Math.round(b * a), Math.round(g * a), Math.round(r * a), Math.round(255 * a)], (y * size + x) * 4);
		}
	}
	return nativeImage.createFromBitmap(pixels, { width: size, height: size });
}

// ---- life of the app ---------------------------------------------------------------------------

/**
 * A folder among the arguments the app was started with: on Windows and Linux a folder dropped on its
 * icon, or `Pine <folder>`, comes so. (Started from a checkout, the app's own folder is one of them.)
 */
const folderIn = (argv: string[]) => argv.slice(1).find((a) => !a.startsWith("-") && path.isAbsolute(a) && path.resolve(a) !== app.getAppPath());

/** Folders handed to the app before initial windows are created (e.g. cold-start macOS open-file). */
const startupFolders: string[] = [];
let appStarted = false;
function openFolder(dir: string): void {
	try {
		if (!fs.statSync(dir).isDirectory()) return;
	} catch {
		return;
	}
	if (!appStarted) {
		startupFolders.push(dir);
		return;
	}
	const target = ensureLocalWindow();
	if (target.ready) sendTo(target, "pine:menu", `folder:${dir}`);
	else target.pendingFolders.push(dir);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
	app.on("second-instance", (_e, argv) => {
		// On Windows and Linux an address the system opens the app with comes as an argument of a second start.
		const address = argv.find((a) => a.toLowerCase().startsWith("pine:"));
		if (address) return void handleProtocolAddress(address);
		const dir = folderIn(argv);
		if (dir) return void openFolder(dir);
		show();
	});
	// On macOS an address comes as an event, also before the app is ready.
	app.on("open-url", (e, url) => {
		e.preventDefault();
		// A cold start: the address comes before the app is ready, and is kept until browser access exists.
		if (!accessStarted) pendingAddresses.push(url);
		else void handleProtocolAddress(url);
	});
	app.on("open-file", (e, file) => {
		e.preventDefault();
		openFolder(file);
	});
	app.on("web-contents-created", (_e, contents) => {
		// Nothing the page shows gets the camera, the microphone, the place or anything else of the system's (`permits`).
		contents.session.setPermissionRequestHandler((wc, permission, done, details) => done(permits(wc, permission, details)));
	});
	void app.whenReady().then(() => {
		loadPrefs();
		protocol.handle("app", page);
		protocol.handle("pine-media", media);
		session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => done(permits(wc, permission, details)));
		wire();
		setInterval(() => void refreshEmbeddedHost(), 30_000).unref();
		powerMonitor.on("suspend", () => {
			wakeWord?.setPaused("sleep", true);
		});
		powerMonitor.on("lock-screen", () => {
			wakeWord?.setPaused("sleep", true);
		});
		powerMonitor.on("resume", () => {
			wakeWord?.setPaused("sleep", false);
			void refreshEmbeddedHost();
			void wakeRemotes();
		});
		powerMonitor.on("unlock-screen", () => {
			wakeWord?.setPaused("sleep", false);
		});
		ipcMain.on("pine:term-focus", (e, focused) => {
			const w = windowFromEvent(e);
			if (w) w.terminalFocused = focused === true;
		});
		startAccess();
		registerScheme();
		for (const url of pendingAddresses.splice(0)) void handleProtocolAddress(url);
		// The first start on Windows and Linux: the address is an argument of this one.
		const address = process.argv.find((a) => a.toLowerCase().startsWith("pine:"));
		if (address) void handleProtocolAddress(address);
		ipcMain.on("pine:ready", (e) => {
			const w = windowFromEvent(e);
			if (!w) return;
			w.ready = true;
			sendTo(w, "pine:service", w.state);
			const envKey = w.host ?? "";
			const entry = streams.get(envKey);
			if (w.service && entry?.service === w.service) sendTo(w, "pine:connection", entry.connected);
			for (const dir of w.pendingFolders.splice(0)) sendTo(w, "pine:menu", `folder:${dir}`);
			for (const cmd of w.pendingCommands.splice(0)) sendTo(w, "pine:menu", cmd);
			if (w.pairingShown) {
				w.pairingShown = false;
				sendTo(w, "pine:menu", "pairing-shown");
			}
		});
		// From a checkout the program is Electron's, and so would be its icon in the Dock.
		if (isMac && !app.isPackaged) {
			try {
				app.dock?.setIcon(path.join(APP_ROOT, "assets", "icon.png"));
			} catch {
				// an icon is not worth failing over
			}
		}
		buildMenu();
		tray.sync(prefs.keepRunning);
		sweepStaleShareTemps();
		// Restore every saved window from the previous quit or last close; otherwise open one window seeded from /ui/tabs.
		reopenSavedWindows();
		ensureWakeWord().startIfEnabled();
		appStarted = true;
		for (const dir of startupFolders.splice(0)) openFolder(dir);
		for (const ref of startupConversations.splice(0)) openConversationFromAddress(ref);
		for (const link of startupLiveShares.splice(0)) openLiveShareFromAddress(link);
		// Off a Mac a folder the app was started with comes as an argument of this first start, not as an event.
		const dir = isMac ? undefined : folderIn(process.argv);
		if (dir) openFolder(dir);
		void firstCommand();
		let dodgeSubId: number | undefined;
		if (isMac) {
			dodgeSubId = systemPreferences.subscribeNotification("com.pmndre.pine.computer.dodge", (_event, userInfo) => {
				try {
					const raw = typeof userInfo?.points === "string" ? JSON.parse(userInfo.points) : undefined;
					if (!Array.isArray(raw)) return;
					const pts: FloatPoint[] = [];
					for (const item of raw) {
						if (item && typeof item.x === "number" && typeof item.y === "number" && Number.isFinite(item.x) && Number.isFinite(item.y)) {
							pts.push({ x: item.x, y: item.y });
						}
					}
					if (pts.length) dodgeComputerFloat(pts);
				} catch {
					// malformed dodge payload: ignore
				}
			});
		}
		app.on("activate", () => {
			if (windows.size === 0) reopenSavedWindows();
			else show();
		});
		app.on("will-quit", () => {
			if (isMac && dodgeSubId !== undefined) {
				systemPreferences.unsubscribeNotification(dodgeSubId);
				dodgeSubId = undefined;
			}
		});
	});
	app.on("window-all-closed", () => {
		// On a Mac, and on Linux/Windows while kept in the system tray, the app and the daemon it started stay when all windows are closed.
		if (!staysOpenWithoutWindows(process.platform, tray.active)) app.quit();
	});
	app.on("before-quit", (e) => {
		if (quitting) return;
		// Snapshot all currently open windows before setting quitting=true and before Electron closes them.
		// If all windows were already closed (macOS ⌘W then ⌘Q, or Windows/Linux closing the last window),
		// keep the last closed window's snapshot preserved by win.on("close").
		clearBoundsSaveTimer();
		if (windows.size > 0) persistOpenWindows();
		quitting = true;
		tray.destroy();
		updater?.quitting();
		notifications.dismissAll();
		voice?.listening?.cancel();
		voice = undefined;
		wakeWord?.dispose();
		stopSpeech();
		void neuralTts?.dispose();
		voiceModels?.shutdown();
		terminals.closeAll();
		browsers.close();
		cleanupSessionShareTemps();
		for (const entry of streams.values()) entry.abort.abort();
		streams.clear();
		// The connections to other machines end with the app, and a pine one started there with it.
		const going = [...held.values()].map(letGo);
		if (access && !installing) going.push(access.stop());
		if (!going.length) return;
		// A daemon this app started ends with it, as the terminal UI's does: its agents are stopped
		// and its database closed before the app is gone.
		e.preventDefault();
		void Promise.allSettled(going).then(() => app.quit());
	});
}
