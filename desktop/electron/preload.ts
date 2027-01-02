// The bridge between the page and the main process: a short list of things the page may ask
// for, each by name. The page has no Node, no token and no other way out.
import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { AccessChange, AccessState } from "../../src/access/prefs.ts";
import type { BrowserAudioMap } from "./browser-host.ts";
import type { NotifyOptions } from "./notifications.ts";
import type { OutgoingShare, ShareOutcome } from "./share.ts";
import type { LocalDaemon } from "./service.ts";
import type { RemoteSpeechOwner, VoiceModelsState, WakeWordPhrase, WakeWordState, WakeWordTriggerEvent } from "../src/bridge.ts";
import type { NewWindowOptions, TabDrag, TabDragEnd, WindowLayout } from "./window-layout.ts";

const windowIdArg = process.argv.find((a) => a.startsWith("--pine-window-id="));
const windowId = windowIdArg ? windowIdArg.slice("--pine-window-id=".length) : "";
const mediaBase = windowId ? `pine-media://window-${windowId}` : "pine-media://daemon";

/** Still snapshot of the embedded browser tab with its exact CSS-pixel rectangle in the renderer window. */
export interface BrowserPicture {
	url: string;
	x: number;
	y: number;
	width: number;
	height: number;
}

const on = (channel: string) => (fn: (...args: any[]) => void) => {
	const listener = (_e: unknown, ...args: any[]) => fn(...args);
	ipcRenderer.on(channel, listener);
	return () => void ipcRenderer.removeListener(channel, listener);
};

const bridge = {
	/** Per-window media scheme origin routed by main process to this window's active daemon. */
	mediaBase,
	state: () => ipcRenderer.invoke("pine:state"),
	ready: () => ipcRenderer.send("pine:ready"),
	call: (method: "GET" | "POST", url: string, body?: unknown) => ipcRenderer.invoke("pine:call", method, url, body),
	retry: () => ipcRenderer.invoke("pine:retry"),
	/** Whether there is a newer app: what the start found, or with `again` what GitHub says now. Nothing where nobody is asked. */
	update: (again?: boolean) => ipcRenderer.invoke("pine:update", again),
	/** Quits and installs the update the app downloaded ("Restart to update"); the pine this app started is stopped first. */
	installUpdate: () => ipcRenderer.invoke("pine:install-update") as Promise<void>,
	/** What is said of a newer app, each time the app's own download of it moves on. */
	onUpdate: on("pine:update-state"),
	restart: () => ipcRenderer.invoke("pine:restart"),
	/** `pine init`: its exit code, or "administrator" when it set up everything but what an administrator has to run (Linux), which it printed. */
	init: (): Promise<number | "administrator"> => ipcRenderer.invoke("pine:init"),
	/** Fetch the browser build this pine drives (`pine browser-install`); what it prints comes as init lines. */
	browserInstall: () => ipcRenderer.invoke("pine:browser"),
	prefs: (change: Record<string, unknown>) => ipcRenderer.invoke("pine:prefs", change),
	/** Use the pine of a machine of the list (a host for ssh), or with none this computer's. */
	use: (host?: string) => ipcRenderer.invoke("pine:use", host),
	/** Add a machine to the list, or take one out; what comes back is the prefs as they are now. */
	addHost: (host: string) => ipcRenderer.invoke("pine:hosts-add", host),
	forgetHost: (host: string, options?: { closeWindows?: boolean }) => ipcRenderer.invoke("pine:hosts-forget", host, options),
	/** Open a new desktop window, optionally targeting a host, a specific tab, or moving a tab with its draft. */
	newWindow: (options?: NewWindowOptions) => ipcRenderer.invoke("pine:new-window", options) as Promise<void>,
	/** A conversation tab of this window is being dragged: the main process holds it (and its draft) for the window it is dropped on. */
	tabDrag: (drag: TabDrag) => ipcRenderer.invoke("pine:tab-drag", drag) as Promise<void>,
	/** The drag of this window's tab ended; let go outside every window, it is torn off. True: the tab left, and this window closes it. */
	tabDragEnd: (end: TabDragEnd) => ipcRenderer.invoke("pine:tab-drag-end", end) as Promise<boolean>,
	/** A tab of another window was dropped here: the tab to open, with its draft, or nothing where it may not come. */
	tabDrop: () => ipcRenderer.invoke("pine:tab-drop") as Promise<TabDrag | undefined>,
	/** Whether a tab of another window on the same machine's pine is being dragged, which this window may take. */
	onTabDrag: on("pine:tab-drag") as (fn: (on: boolean) => void) => () => void,
	/** A tab of this window ("agent:session") was dropped on another window, which has it now. */
	onTabGone: on("pine:tab-gone") as (fn: (key: string) => void) => () => void,
	/** Close this desktop window. */
	closeWindow: () => ipcRenderer.invoke("pine:close-window") as Promise<void>,
	/** Enter or exit floating compact computer-use mode for this window (always on top, excluded from screenshots). */
	computerFloat: (active: boolean) => ipcRenderer.invoke("pine:computer-float", active) as Promise<boolean>,
	/** Pushed whenever this window enters or exits floating compact computer-use mode. */
	onComputerFloat: on("pine:computer-float") as (fn: (active: boolean) => void) => () => void,
	/** Report this window's current tabs and panel layout to the main process for persistence and daemon sync. */
	windowLayout: (snapshot: WindowLayout) => ipcRenderer.invoke("pine:window-layout", snapshot) as Promise<void>,
	/** List of remote hosts currently open in any window, pushed whenever windows open, switch, or close. */
	onOpenHosts: on("pine:open-hosts") as (fn: (hosts: string[]) => void) => () => void,
	/** Updated application preferences pushed when another window changes global preferences or hosts. */
	onPrefs: on("pine:prefs-changed"),
	pickFolder: (title?: string) => ipcRenderer.invoke("pine:pick-folder", title),
	saveText: (name: string, text: string) => ipcRenderer.invoke("pine:save-text", name, text),
	/** Downloads a file or ZIP archive from an allowed daemon download endpoint to a path the owner picks. */
	download: (url: string, body: unknown, suggestedName?: string) => ipcRenderer.invoke("pine:download", url, body, suggestedName) as Promise<string | undefined>,
	/** Hands text, a checked http(s) URL, or files to the OS native share sheet (macOS ShareMenu). */
	share: (item: OutgoingShare) => ipcRenderer.invoke("pine:share", item) as Promise<ShareOutcome>,
	open: (url: string) => ipcRenderer.invoke("pine:open", url),
	reveal: (file: string) => ipcRenderer.invoke("pine:reveal", file),
	notify: (title: string, body: string, tab?: string, options?: NotifyOptions) => ipcRenderer.invoke("pine:notify", title, body, tab, options),
	badge: (count: number) => ipcRenderer.invoke("pine:badge", count),
	/** Puts a PNG picture on the clipboard (the image right-click menu). */
	copyImage: (png: Uint8Array) => ipcRenderer.invoke("pine:copy-image", png) as Promise<void>,
	/** Puts a local file reference on the clipboard (the video/audio right-click menu). */
	copyFile: (file: string) => ipcRenderer.invoke("pine:copy-file", file) as Promise<void>,
	/** The app's menus, opened at a place of the page: where the window shows no menu bar (off a Mac). */
	appMenu: (x: number, y: number) => ipcRenderer.invoke("pine:app-menu", x, y),
	/** `pine` for a terminal: what the shell has; with "install" or "remove", after doing that. */
	command: (action?: "install" | "remove") => ipcRenderer.invoke("pine:command", action),
	voiceStart: (language?: string) => ipcRenderer.invoke("pine:voice-start", language),
	voiceStop: (cancel?: boolean) => ipcRenderer.invoke("pine:voice-stop", cancel),
	/** Speak an utterance on the device's speech synthesiser (queued unless `flush: true`). */
	speak: (text: string, options?: { id?: string; language?: string; flush?: boolean }) => ipcRenderer.invoke("pine:speak", text, options),
	/** Immediately interrupt and clear any queued on-device speech playback. */
	speakStop: () => ipcRenderer.invoke("pine:speak-stop"),
	/** Claim exclusive Read Aloud playback across open desktop windows. */
	speechClaim: () => ipcRenderer.invoke("pine:speech-claim") as Promise<void>,
	/** Publish this window's continuous Read Aloud state (or `null` when disarmed) to sibling desktop windows. */
	speechState: (owner: RemoteSpeechOwner | null) => ipcRenderer.invoke("pine:speech-state", owner) as Promise<void>,
	/** Query whether another desktop window currently holds continuous Read Aloud. */
	speechOwner: () => ipcRenderer.invoke("pine:speech-owner") as Promise<RemoteSpeechOwner | null>,
	/** Bring the desktop window holding continuous Read Aloud to the front and activate its tab. */
	speechFocus: () => ipcRenderer.invoke("pine:speech-focus") as Promise<void>,
	/** Stop and disarm continuous Read Aloud held by another desktop window. */
	speechStopRemote: () => ipcRenderer.invoke("pine:speech-stop-remote") as Promise<void>,
	/** Inspect installed/available on-device neural TTS voice packs and active selection. */
	voiceModelsStatus: () => ipcRenderer.invoke("pine:voice-models-status") as Promise<VoiceModelsState>,
	/** Select `"system"` or an installed neural voice pack id. */
	voiceModelSelect: (id: string) => ipcRenderer.invoke("pine:voice-model-select", id) as Promise<VoiceModelsState>,
	/** Download and SHA-256 verify an on-device neural voice pack. Progress arrives on `onVoiceModels`. */
	voiceModelDownload: (id: string) => ipcRenderer.invoke("pine:voice-model-download", id) as Promise<VoiceModelsState>,
	/** Cancel an in-progress voice pack download and remove temporary files. */
	voiceModelCancel: (id: string) => ipcRenderer.invoke("pine:voice-model-cancel", id) as Promise<VoiceModelsState>,
	/** Delete an installed voice pack from disk (falls back to `"system"` if active). */
	voiceModelDelete: (id: string) => ipcRenderer.invoke("pine:voice-model-delete", id) as Promise<VoiceModelsState>,
	/** Inspect on-device wake-word ("Hey Pine" / "Pine") status and model state. */
	wakeWordStatus: () => ipcRenderer.invoke("pine:wake-word-status") as Promise<WakeWordState>,
	/** Enable or disable on-device wake-word listening (downloads the KWS model on first enable). */
	wakeWordSetEnabled: (enabled: boolean) => ipcRenderer.invoke("pine:wake-word-set-enabled", enabled) as Promise<WakeWordState>,
	/** Select the wake phrase (`"hey-pine"` or `"pine"`). */
	wakeWordSetPhrase: (phrase: WakeWordPhrase) => ipcRenderer.invoke("pine:wake-word-set-phrase", phrase) as Promise<WakeWordState>,
	/** Cancel an in-progress wake-word model download. */
	wakeWordCancelDownload: () => ipcRenderer.invoke("pine:wake-word-cancel-download") as Promise<WakeWordState>,
	/** Delete the installed wake-word model from disk (also disables wake-word listening). */
	wakeWordDeleteModel: () => ipcRenderer.invoke("pine:wake-word-delete-model") as Promise<WakeWordState>,
	/** Where a file that was dropped on the window lies: a folder is opened by its path, not read. */
	// By the path the daemon knows it under (under /mnt where it runs in WSL).
	pathOf: (file: File) => String(ipcRenderer.sendSync("pine:daemon-path", webUtils.getPathForFile(file)) ?? ""),
	/** Other pine daemons currently running on this computer with a different home folder (`pine list --json`). */
	localDaemons: () => ipcRenderer.invoke("pine:local-daemons") as Promise<LocalDaemon[]>,
	wslDistros: () => ipcRenderer.invoke("pine:wsl-distros"),
	wslInstall: (distro: string) => ipcRenderer.invoke("pine:wsl-install", distro),
	/** The owner's terminal of a conversation: started in `cwd` when it does not run yet; what it printed so far comes back. */
	termOpen: (id: string, cwd: string | undefined, cols: number, rows: number) => ipcRenderer.invoke("pine:term-open", id, cwd, cols, rows) as Promise<{ kept: string; cwd: string; fresh: boolean }>,
	/** Running terminal tabs for a conversation prefix (`agent:session`), e.g. after moving a conversation to another window. */
	termList: (prefix: string) => ipcRenderer.invoke("pine:term-list", prefix) as Promise<Array<{ id: string; cwd: string }>>,
	termWrite: (id: string, data: string) => ipcRenderer.invoke("pine:term-write", id, data),
	/** A code block of an answer, run with its button: typed into the terminal and followed until it ends. `reports`: whether the shell says how it went. */
	termRun: (id: string, code: string) => ipcRenderer.invoke("pine:term-run", id, code) as Promise<{ reports: boolean }>,
	termResize: (id: string, cols: number, rows: number) => ipcRenderer.invoke("pine:term-resize", id, cols, rows),
	termClose: (id: string) => ipcRenderer.invoke("pine:term-close", id),
	/** Whether a terminal has the keyboard: off a Mac, Ctrl and a letter are then the shell's and not the menu's. */
	termFocus: (focused: boolean) => ipcRenderer.send("pine:term-focus", focused === true),
	onTermData: on("pine:term-data"),
	onTermExit: on("pine:term-exit"),
	/** A block run with a Run button is still running, or has ended (`RunReport` of terminal.ts). */
	onTermRun: on("pine:term-run"),
	/**
	 * The agent's browser of a conversation (`room` of the browser's state) laid over the panel at `bounds`, its tab
	 * `index` in front; without a room or bounds nothing is laid over the window. Says whether a page is shown.
	 */
	browserShow: (room: string | undefined, index: number, bounds?: { x: number; y: number; width: number; height: number }) => ipcRenderer.invoke("pine:browser-show", room, index, bounds) as Promise<boolean>,
	/** The keys go to the page in the panel. */
	browserFocus: () => ipcRenderer.invoke("pine:browser-focus") as Promise<void>,
	/** A still picture of the page laid over the panel (lossless PNG data URL + exact CSS-pixel rect), for while something of the app's own covers that place. */
	browserPicture: () => ipcRenderer.invoke("pine:browser-picture") as Promise<BrowserPicture | undefined>,
	/** Current audible/muted state for every conversation's embedded browser tabs. */
	browserAudio: () => ipcRenderer.invoke("pine:browser-audio") as Promise<BrowserAudioMap>,
	/** Mute or unmute one embedded browser tab (`index`), or all tabs of a conversation (`index` omitted). */
	browserMute: (room: string, muted: boolean, index?: number) => ipcRenderer.invoke("pine:browser-mute", room, muted, index) as Promise<BrowserAudioMap>,
	/** Pushed when another window claims the embedded browser tab this window was showing, so it can switch cleanly to canvas fallback. */
	onBrowserPreempted: on("pine:browser-preempted") as (fn: () => void) => () => void,
	/** Pushed whenever any conversation's embedded browser audible or muted state changes. */
	onBrowserAudio: on("pine:browser-audio") as (fn: (audio: BrowserAudioMap) => void) => () => void,
	/** Browser access (Settings > Browser access): its state, as access/control.ts gives it. */
	access: () => ipcRenderer.invoke("pine:access") as Promise<AccessState>,
	/** Turns it on or off, names the service's address (empty: the official one), sets open at login. What comes back is the state now. */
	setAccess: (change: AccessChange) => ipcRenderer.invoke("pine:access-set", change) as Promise<AccessState>,
	/** Opens a pairing: the link the QR code encodes, and when it stops working (an ISO date). */
	openPairing: () => ipcRenderer.invoke("pine:access-pair") as Promise<{ link: string; expires: string }>,
	/** Puts the open pairing's link on the clipboard. */
	copyPairingLink: () => ipcRenderer.invoke("pine:access-copy") as Promise<void>,
	/** Cancels the open pairing immediately (invalidates its code and withdraws any pending request). */
	cancelPairing: () => ipcRenderer.invoke("pine:access-cancel") as Promise<void>,
	/** The owner's answer to the state's `request` named by its `id`: true allows the device. At a test service (`testService`) a yes carries the four digits the owner typed. */
	answerPairing: (yes: boolean, id: string, digits?: string) => ipcRenderer.invoke("pine:access-answer", yes, id, digits) as Promise<void>,
	/** Forgets a paired device and cuts its connection. */
	removeDevice: (id: string) => ipcRenderer.invoke("pine:access-remove", id) as Promise<boolean>,
	/** The state of browser access, each time it changes. */
	onAccess: on("pine:access") as (fn: (state: AccessState) => void) => () => void,
	onService: on("pine:service"),
	onEvents: on("pine:events"),
	onConnection: on("pine:connection"),
	onMenu: on("pine:menu"),
	onFocus: on("pine:focus"),
	onInitLine: on("pine:init-line"),
	onVoice: on("pine:voice"),
	onSpeech: on("pine:speech"),
	/** Pushed when another desktop window claims Read Aloud playback. */
	onSpeechClaimed: on("pine:speech-claimed") as (fn: () => void) => () => void,
	/** Pushed when another desktop window starts, updates, or disarms continuous Read Aloud. */
	onSpeechOwner: on("pine:speech-owner") as (fn: (owner: RemoteSpeechOwner | null) => void) => () => void,
	/** Pushed when another desktop window asks this window to focus its active Read Aloud tab. */
	onSpeechFocus: on("pine:speech-focus") as (fn: () => void) => () => void,
	/** On-device neural voice pack status and download progress updates. */
	onVoiceModels: on("pine:voice-models") as (fn: (state: VoiceModelsState) => void) => () => void,
	/** On-device wake-word status and download progress updates. */
	onWakeWord: on("pine:wake-word") as (fn: (state: WakeWordState) => void) => () => void,
	/** Emitted when the on-device wake-word spotter detects the configured phrase. */
	onWakeWordTriggered: on("pine:wake-word-triggered") as (fn: (event: WakeWordTriggerEvent) => void) => () => void,
};

contextBridge.exposeInMainWorld("pine", bridge);

export type Bridge = typeof bridge;
