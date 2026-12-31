// What the page has of the world outside itself: the bridge the preload script exposes.
import type { ConversationArtifactMeta } from "./api.ts";
import type { ChatParticipantMeta, RoomAgentInfo, ShareAgentWorkingState, SharePresenceEvent, ShareRole, ShareSeenState, ShareTarget as LiveShareTarget } from "../../src/live-links.ts";
import type { CanvasDoc, CanvasSessionState, CanvasStateOp, CanvasUpdateEvent, SharedDesignPin, SharedDesignSnapshot, SurfaceCursor } from "../../src/canvas.ts";
import type { Bridge } from "../electron/preload.ts";
import type { NearbyFound } from "./machines.ts";
import type { Look } from "./theme.ts";

declare global {
	interface Window {
		pine: PageBridge;
	}
	/** Set by `npm run dev:preview` only (vite.config.ts): the page runs in an ordinary browser, with src/preview-bridge.ts. */
	const __PINE_PREVIEW__: boolean;
}

/** The pine the app uses, and how it is. `host` and `label` name another machine reached over SSH; without them it is this computer's. */
export type ServiceState = {
			status: "starting";
			host?: string;
			/**
			 * A pairing with a computer under way, from a pairing link (the web client's): `code` is the four
			 * digits the computer shows beside `name`, this browser's name, while the owner decides there.
			 * Before the computer answered, neither. The other bridges leave it out.
			 */
			pairing?: { code?: string; name?: string; computer?: string };
	  } | {
			status: "ready";
			mode: string;
			started: boolean;
			home: string;
			version?: string;
			from: string;
			host?: string;
			label?: string;
			/**
			 * The version of the pine this app runs (the one it carries), when the daemon of this computer
			 * that it attached to (not started) says an older one. The desktop bridge alone sets it.
			 */
			olderThan?: string;
	  } | {
			status: "error";
			kind: "no-home" | "no-node" | "no-pine" | "ssh" | "failed";
			message: string;
			host?: string;
			/** The host key's fingerprint (SHA256, as OpenSSH prints it), when the connection stopped at it. Only a bridge that keeps host keys of its own sets it (a client with an SSH of its own: the mobile app's, the web client's). */
			fingerprint?: string;
			/** Whether that key differs from the one the owner trusted before (never trusted then: the machine is forgotten and added again), or is not known yet (`trustHostKey`). */
			changed?: boolean;
			/** Whether the failure may pass on its own (network drop, host asleep) while the bridge retries in the background. */
			passing?: boolean;
	  };

/** How the sidebar indents rows under folders and agents: flush-left for wider titles, or along a subtle tree rail. */
export type SidebarLayout = "curved" | "tree" | "flush";

/** Where clicked web links in conversations open by default: Pine's conversation browser or the owner's own browser. */
export type OpenLinks = "pine" | "browser";

export interface Prefs {
	home?: string;
	keepRunning: boolean;
	/** Other machines whose pine the app can use, each a host for ssh. */
	hosts: string[];
	/** The one the app uses; none: this computer's pine. */
	use?: string;
	/**
	 * The names the owner sees for machines, by machine: the name a paired computer gave, or what the
	 * owner renamed a machine to (`renameHost`). Kept by the web client's bridge; the others leave it out.
	 */
	names?: Record<string, string>;
	notify: boolean;
	updates: boolean;
	/** Whether a new conversation in a git repository starts in a worktree by default. Absent: on. */
	worktreeByDefault?: boolean;
	/** How the sidebar indents rows under folders and agents ("curved" by default for a rounded tree rail, "tree" for a straight rail, or "flush" for flush-left). */
	sidebarLayout?: SidebarLayout;
	/** Whether hovering a conversation in the sidebar opens a preview card. Absent: on. */
	hoverPreviews?: boolean;
	/** Where clicked web links in conversations open by default ("pine" for Pine's browser, or "browser" for your browser). Absent: "pine". */
	openLinks?: OpenLinks;
	/** Optional BCP-47 speech language override for dictation and Read Aloud (unset = OS default / Android 14+ auto-switch). */
	voiceLanguage?: string;
	/** Whether the app downloads a newer release and installs it on a restart or a quit (the desktop app's own; the others leave it out). */
	autoUpdate?: boolean;
	/** The theme the window was last drawn in (theme.ts), so that it opens in it; none: pmndre. */
	look?: Look;
	/** Desktop-only: window backdrop material and surface opacity (electron/window-appearance.ts). */
	appearance?: WindowAppearance;
	/**
	 * The web client's own: the page's Web Storage, kept by the bridge, since the page's opaque origin
	 * keeps none across a reload. The other bridges leave it out.
	 */
	storage?: Record<string, string>;
}

export type { NotifyAction, NotifyOptions } from "../electron/notifications.ts";

/** Progress event emitted by on-device text-to-speech across desktop and mobile bridges. */
export type SpeechEvent =
	| { type: "start"; id?: string }
	| { type: "pulse"; id?: string }
	| { type: "bars"; id?: string; bars: number[] }
	| { type: "done"; id?: string; error?: string }
	| { type: "remoteStop" };
export type { OutgoingShare, OutgoingShareDownload, OutgoingShareFile, ShareAnchor, ShareOutcome, ShareSupport } from "../electron/share.ts";
export type { Update, UpdaterState } from "../electron/updates.ts";
export type { WindowAppearance, WindowAppearanceSupport, WindowMaterial } from "../electron/window-appearance.ts";
export type { ChromeLayout, EnvSidebar, NewWindowOptions, WindowAttachment, WindowDraft, WindowLayout, WindowQuote, WindowTabRef, WindowWidths, ZoneViewSaved } from "../electron/window-layout.ts";
import type { ShareSupport } from "../electron/share.ts";
import type { WindowAppearance, WindowAppearanceSupport } from "../electron/window-appearance.ts";
import type { ChromeLayout, EnvSidebar, WindowDraft, WindowLayout, WindowTabRef } from "../electron/window-layout.ts";

export interface GuestShareEntry {
	kind: "thinking" | "text" | "tool";
	text?: string;
	tool?: string;
	subject?: string;
	ok?: boolean;
	ms?: number;
	result?: string;
	images?: string[];
}

export interface GuestShareTurn {
	taskId: number;
	kind?: "event" | "prompt" | "delegate" | "thread" | "subagent" | "notify" | "guest" | "room" | "join" | "notice";
	prompt: string;
	at: number;
	status: "pending" | "queued" | "running" | "done" | "failed" | "cancelled";
	images: string[];
	entries: GuestShareEntry[];
	answer?: string;
	answerImages?: string[];
	artifacts?: ConversationArtifactMeta[];
	error?: string;
	participant?: ChatParticipantMeta;
	responder?: ChatParticipantMeta;
	joinEvent?: ChatParticipantMeta;
	notice?: { label: string; body: string; meta?: string[] };
	silentStart?: boolean;
}

export interface GuestShareStreamEvent {
	seq?: number;
	ts: number;
	kind:
		| "started"
		| "delta"
		| "thinking"
		| "tool"
		| "tool_done"
		| "message"
		| "done"
		| "failed"
		| "cancelled"
		| "guest_message"
		| "room_message"
		| "join_event"
		| "notice";
	taskId: number;
	prompt?: string;
	text?: string;
	tool?: string;
	subject?: string;
	call?: string;
	ok?: boolean;
	ms?: number;
	result?: string;
	images?: string[];
	answerImages?: string[];
	artifacts?: ConversationArtifactMeta[];
	error?: string;
	participant?: ChatParticipantMeta;
	responder?: ChatParticipantMeta;
	joinEvent?: ChatParticipantMeta;
	notice?: { label: string; body: string; meta?: string[] };
	silentStart?: boolean;
}

export interface GuestShareBoardBrief {
	id: number;
	name: string;
	scope?: "local" | "agent";
	counts: { open: number; taken: number; done: number; failed: number; blocked: number; notes: number };
}

export interface GuestShareBoardReadResult {
	boardId?: number;
	boardName?: string;
	boardScope?: "local" | "agent";
	counts: { open: number; taken: number; done: number; failed: number; blocked: number; notes: number };
	items: Array<{
		id: number;
		board: number;
		kind: "task" | "note";
		text: string;
		state?: "open" | "taken" | "done" | "failed" | "blocked";
		after?: number[];
		about?: number;
		by?: string;
		holder?: string;
		run?: number;
		data?: Record<string, unknown>;
		result?: string;
		progress?: { current: number; total?: number; unit?: string; label?: string; etaSec?: number; updatedAt?: number };
		artifacts?: Array<{
			id: string;
			name: string;
			mediaType: string;
			bytes: number;
			sha256: string;
			fromAgent?: string;
			fromPeer?: string;
			expired?: boolean;
		}>;
		trust?: string;
		tainted?: string;
		created?: number;
		updated?: number;
		at?: number;
		updatedAt?: number;
	}>;
}

export interface GuestShareSnapshot {
	shareId: string;
	role?: ShareRole;
	target?: LiveShareTarget;
	title: string;
	hostName: string;
	agent: { id: string; color?: string; initials?: string; description?: string };
	session: string;
	model?: string;
	folder?: string;
	branch?: string;
	running: boolean;
	turns: GuestShareTurn[];
	agents?: RoomAgentInfo[];
	seen?: ShareSeenState[];
	workingAgents?: ShareAgentWorkingState[];
	canvas?: CanvasSessionState;
	hasDesign?: boolean;
	boards?: GuestShareBoardBrief[];
	cursors?: SurfaceCursor[];
}

export type GuestShareState =
	| { status: "connecting"; phase: "opening" | "reconnecting"; hostName?: string; snapshot?: GuestShareSnapshot; detail?: string }
	| { status: "live"; snapshot: GuestShareSnapshot }
	| { status: "offline"; hostName?: string; snapshot?: GuestShareSnapshot; detail?: string }
	| { status: "invalid"; message: string }
	| { status: "revoked"; message: string };

export type GuestShareUpdate =
	| { kind: "state"; state: GuestShareState }
	| { kind: "event"; event: GuestShareStreamEvent }
	| { kind: "meta"; title?: string; agent?: string; session?: string; role?: ShareRole; target?: ShareTarget; agents?: RoomAgentInfo[]; boards?: GuestShareBoardBrief[] | null }
	| { kind: "presence"; presence: SharePresenceEvent }
	| { kind: "canvas"; canvas: CanvasUpdateEvent }
	| { kind: "design"; snapshot: SharedDesignSnapshot | null }
	| { kind: "board"; board: { what: string; boardId: number; boardName: string; boardScope?: "local" | "agent"; itemId?: number; boards?: GuestShareBoardBrief[] } };

/** What the bridge's `state()` answers when the page starts. */
export interface AppState {
	/** Present only when opened via a live conversation share link (`#share=` / `?shared=`). */
	guestShare?: GuestShareState;
	state: ServiceState;
	/** Whether the event stream is up. */
	connected?: boolean;
	home?: string;
	prefs: Prefs;
	platform: string;
	focused: boolean;
	/** Whether this app asks for a newer one at all. */
	updates: boolean;
	versions: { app: string; electron: string };
	/**
	 * Whether there is a "this computer" whose pine the app can use. Set to false by a bridge that
	 * only reaches other machines (the mobile app's, the web client's): the page then offers no local machine and
	 * never asks `use()` for one. The desktop app and the preview leave it out, which means there is.
	 */
	local?: boolean;
	/**
	 * Whether machines can be added as user@host. The web client's bridge sets it from its
	 * deployment's configuration: false where the deployment carries no SSH to such machines (its
	 * relay is off), and only a computer paired by its link can be used. The others leave it out, which means they can.
	 */
	canAddHost?: boolean;
	/**
	 * Whether a computer can be paired with by its link: the deployment has the meeting service. The
	 * web client's bridge sets it from its deployment's configuration (`/meet/config` answers). The
	 * others leave it out, which means there is nothing to pair with, and the page offers no pairing.
	 */
	canPair?: boolean;
	/**
	 * Whether the page offers "Open Pine on this computer" (`openApp`): the web client's bridge in a
	 * browser on a computer, where it can pair. The others leave it out.
	 */
	canOpenApp?: boolean;
	/**
	 * The host of the service a machine is reached through (the web client's deployment, its
	 * document's address: "pine-main.drcmda.workers.dev"), which the page names so that the relay and the
	 * meeting service are never forgotten. The others leave it out: they reach machines without one.
	 */
	serviceHost?: string;
	/**
	 * Whether the page can run a view of the owner's (View.tsx): only where its frame (view.html) is built and
	 * served under its own policy, which the desktop app's main process does. The other bridges leave it out,
	 * and their page then shows no button for the view.
	 */
	views?: boolean;
	/** Desktop-only: backdrop translucency support for this window (`appearance` in Prefs). Mobile, web and preview leave it out. */
	windowAppearance?: WindowAppearanceSupport;
	/**
	 * Whether this app updates itself (a packaged app on a Mac): it downloads a newer release and installs
	 * it on "Restart to update" or a quit. The other bridges, and an app from a checkout, leave it out.
	 */
	selfUpdate?: boolean;
	/** Desktop-only: unique identifier of this window. */
	windowId?: string;
	/** Desktop-only: saved full layout to restore for this window on launch. */
	windowLayout?: WindowLayout;
	/** Desktop-only: fallback chrome layout (sidebar, aside, view, order, widths, folded) for a newly opened window. */
	chromeLayout?: ChromeLayout;
	/** Desktop-only: saved per-environment sidebar configs (`host ?? ""` -> `EnvSidebar`), restored when switching environments. */
	envSidebars?: Record<string, EnvSidebar>;
	/** Desktop-only: open on the NoTab screen instead of loading the daemon's /ui/tabs. */
	noTab?: boolean;
	/** Desktop-only: open directly with this single conversation tab. */
	initialTab?: WindowTabRef;
	/** Desktop-only: unsent draft state to restore into `initialTab`. */
	initialDraft?: WindowDraft;
	/** Desktop-only: remote hosts currently displayed in any open window. */
	openHosts?: string[];
	/** Native outbound share sheet capabilities on this device; absent where none exists. */
	share?: ShareSupport;
}

export type { AccessChange, AccessDevice, AccessProblem, AccessState } from "../../src/access/prefs.ts";
export type { LocalDaemon } from "./machines.ts";

/**
 * Browser access to this computer's pine (Settings > Browser access): only the desktop app's bridge
 * has these calls, and a page shows the section only where they are there.
 */
export type AccessCalls = "access" | "setAccess" | "openPairing" | "copyPairingLink" | "cancelPairing" | "answerPairing" | "removeDevice" | "onAccess";

/** The app's own update (`AppState.selfUpdate`): only the desktop app's bridge has these calls. */
export type UpdateCalls = "installUpdate" | "onUpdate";

export type { BrowserAudioMap, BrowserRoomAudio, BrowserTabAudio } from "../electron/browser-host.ts";

/**
 * The agent's real browser laid over the panel (electron/browser-host.ts): only the desktop app's bridge has these
 * calls, and only for this computer's pine. Elsewhere the panel draws the pictures the daemon hands over.
 */
export type BrowserCalls = "browserShow" | "browserFocus" | "browserPicture" | "browserAudio" | "browserMute" | "onBrowserPreempted" | "onBrowserAudio";

/** Multi-window lifecycle and coordination calls: only the desktop app's bridge provides these. */
export type WindowCalls = "newWindow" | "closeWindow" | "computerFloat" | "onComputerFloat" | "windowLayout" | "onOpenHosts" | "onPrefs" | "tabDrag" | "tabDragEnd" | "tabDrop" | "onTabDrag" | "onTabGone" | "speechClaim" | "speechState" | "speechOwner" | "speechFocus" | "speechStopRemote" | "onSpeechClaimed" | "onSpeechOwner" | "onSpeechFocus";

/** Continuous Read Aloud state held by another desktop window, shown in sibling windows' `ConvHead`. */
export interface RemoteSpeechOwner {
	agent: string;
	session: string;
	title: string;
	speaking: boolean;
	loading?: boolean;
}

/** On-device neural TTS voice pack calls: provided by desktop and mobile apps; web client and preview leave them out. */
export type VoiceModelCalls = "voiceModelsStatus" | "voiceModelSelect" | "voiceModelDownload" | "voiceModelCancel" | "voiceModelDelete" | "onVoiceModels";

/** On-device wake-word spotter ("Hey Pine" / "Pine") calls: desktop app only for now. */
export type WakeWordCalls = "wakeWordStatus" | "wakeWordSetEnabled" | "wakeWordSetPhrase" | "wakeWordCancelDownload" | "wakeWordDeleteModel" | "onWakeWord" | "onWakeWordTriggered";

/** A file handed in by the OS share sheet (Android `ACTION_SEND` / iOS Share Extension). */
export interface SharedFile {
	/** Opaque per-share file id used to fetch bytes via `bridge.readSharedFile`. */
	id: string;
	name: string;
	mime: string;
	size: number;
}

/** Content shared into Pine from another app on mobile. */
export interface IncomingShare {
	/** Opaque share id; passed to `readSharedFile` / `clearShare`. */
	id: string;
	text?: string;
	files?: SharedFile[];
	/** Pre-selected target from Android Direct Share (optional). */
	target?: { agent: string; session?: string };
	/** Human-readable notices for items that could not be attached (e.g. > 20 MB or > 10 files). */
	skipped?: string[];
}

/** A Direct Share target published to the OS share sheet (Android `ShortcutManagerCompat`). */
export interface ShareTarget {
	/** Unique shortcut id (e.g. `conv:<agent>:<session>` or `agent:<agent>`). */
	id: string;
	label: string;
	subtitle?: string;
	agent: string;
	session?: string;
	/** Rank (0 = highest priority in the OS share sheet). */
	rank: number;
}

/** Native mobile push notification status (Android FCM / iOS APNs). */
export interface PushStatus {
	supported: boolean;
	platform: "android" | "ios";
	permission: "granted" | "denied" | "prompt";
	enabled: boolean;
	liveActivities: boolean;
	liveActivitiesSupported?: boolean;
	promotedAllowed?: boolean;
	firebaseReady?: boolean;
	deviceId: string;
	pushKey: string;
	token?: string;
	liveStartToken?: string;
}

/** Download/install state of one on-device neural TTS voice pack. */
export type VoiceModelStatus = "not_installed" | "downloading" | "installed" | "error";

/** Declarative voice pack entry returned by the native voice model manager. */
export interface VoiceModelInfo {
	id: string;
	name: string;
	engine: "supertonic";
	languages: string[];
	sizeBytes: number;
	installedBytes: number;
	license: string;
	licenseNote?: string;
	status: VoiceModelStatus;
	/** Download / extraction progress in `0..1` while `status === "downloading"`. */
	progress?: number;
	error?: string;
}

/** Current active voice, bounded storage usage, and downloadable neural voice catalog. */
export interface VoiceModelsState {
	/** `"system"` for OS TTS, or the installed pack id. */
	active: string;
	totalBytes: number;
	maxBytes: number;
	models: VoiceModelInfo[];
}

/** Supported on-device wake phrases. */
export type WakeWordPhrase = "hey-pine" | "pine";

/** Download/install state of the on-device wake-word model. */
export type WakeWordModelStatus = "not_installed" | "downloading" | "installed" | "error";

/** Why wake-word microphone capture is currently paused. */
export type WakeWordPauseReason = "dictating" | "speaking" | "hidden" | "sleep";

/** Live runtime state of the on-device wake-word spotter. */
export type WakeWordRuntimeState = "off" | "downloading" | "starting" | "listening" | "paused" | "error";

/** On-device wake-word status snapshot sent from the native host to the page. */
export interface WakeWordState {
	supported: boolean;
	enabled: boolean;
	phrase: WakeWordPhrase;
	modelStatus: WakeWordModelStatus;
	/** Download / extraction progress in `0..1` while `modelStatus === "downloading"`. */
	progress?: number;
	modelSizeBytes: number;
	installedBytes: number;
	license: string;
	state: WakeWordRuntimeState;
	pauseReason?: WakeWordPauseReason;
	error?: string;
}

/** Emitted when the on-device wake-word spotter hears the configured phrase. */
export interface WakeWordTriggerEvent {
	phrase: WakeWordPhrase;
	keyword: string;
	at: number;
}

/** Deep-link target delivered when the owner taps a mobile system notification. */
export interface NotificationTap {
	/** Resolved by the phone from its own saved hosts. Never taken from the notification. */
	sshHost?: string;
	machineId?: string;
	agent?: string;
	session?: string;
	approvalId?: string;
	questionId?: number;
	alertId?: string;
}

/** Order agents for share pickers and Direct Share targets: active first, then `main`, then alphabetical. */
export function orderShareAgents<T extends { id: string }>(agents: readonly T[], activeAgent?: string): T[] {
	return [...agents].sort((a, b) => {
		if (a.id === activeAgent) return -1;
		if (b.id === activeAgent) return 1;
		if (a.id === "main") return -1;
		if (b.id === "main") return 1;
		return a.id.localeCompare(b.id);
	});
}

/**
 * The bridge as the page sees it: the preload script's, or a stand-in of the same shape (the
 * preview's, the mobile app's, the web client's).
 */
export type PageBridge = Omit<Bridge, "state" | "mediaBase" | "termFocus" | "termList" | "localDaemons" | "wslDistros" | "wslInstall" | "appMenu" | "copyImage" | "copyFile" | "download" | "share" | AccessCalls | UpdateCalls | BrowserCalls | WindowCalls | VoiceModelCalls | WakeWordCalls> & Partial<Pick<Bridge, AccessCalls | UpdateCalls | BrowserCalls | WindowCalls | VoiceModelCalls | WakeWordCalls>> & {
	state: () => Promise<AppState>;
	onPrefs?: (fn: (prefs: Prefs) => void) => () => void;
	/** Live shared conversation updates (web client share links only). */
	onGuestShare?: (fn: (update: GuestShareUpdate) => void) => () => void;
	/** Post a message (and optional uploaded `share:<file>` media refs) to a `role === "chat"` shared conversation (web client share links only). */
	guestSharePost?: (text: string, name?: string, media?: string[]) => Promise<{ ok: boolean; taskId: number; ts: number }>;
	/** Upload an image/media attachment (base64 bytes) to a `role === "chat"` shared conversation (web client share links only). */
	guestShareUpload?: (dataBase64: string) => Promise<{ ok: boolean; file: string; ref: string; urlToken: string; mime: string }>;
	/** Ask a room agent in a `role === "chat"` shared conversation (runs sandboxed on that agent's Pine). */
	guestShareAsk?: (agent: string, text: string, name?: string, grantId?: string) => Promise<{ ok: boolean; answer: string; taskId: number; agent: string; hostName: string }>;
	/** Send ephemeral typing indicator in a `role === "chat"` shared conversation (web client share links only). */
	guestShareTyping?: (active: boolean, name?: string) => void;
	/** Send ephemeral read receipt in a `role === "chat"` shared conversation (web client share links only). */
	guestShareSeen?: (taskId: number, name?: string) => void;
	guestShareCanvasList?: () => Promise<{ state: CanvasSessionState; cursors: SurfaceCursor[] }>;
	guestShareCanvasGet?: (id: string) => Promise<{ doc: CanvasDoc; cursors: SurfaceCursor[] }>;
	guestShareCanvasAsset?: (id: string, file: string) => Promise<{ path: string; mime: string; hash: string; data: string }>;
	guestShareCanvasPatch?: (id: string, ops: CanvasStateOp[], name?: string) => Promise<{ id: string; rev: number; state: Record<string, unknown> }>;
	guestShareCanvasWrite?: (payload: Record<string, unknown>) => Promise<{ doc: CanvasDoc }>;
	guestShareCanvasSend?: (payload: Record<string, unknown>) => Promise<{ ok: boolean; taskId: number; ts: number }>;
	guestShareCanvasErrors?: (id: string, version: number, errors: unknown[], name?: string) => void;
	guestShareDesignGet?: () => Promise<{ snapshot: SharedDesignSnapshot | null; cursors: SurfaceCursor[] }>;
	guestShareDesignPin?: (payload: { file: string; x: number; y: number; note: string; name?: string }) => Promise<{ pin: SharedDesignPin }>;
	guestShareBoardRead?: (opts?: { board?: string; scope?: "local" | "agent" }) => Promise<GuestShareBoardReadResult>;
	guestShareBoardPost?: (opts: { board?: string; scope?: "local" | "agent"; kind: "task" | "note"; text: string; about?: number }) => Promise<{ item: unknown }>;
	guestShareBoardAnswer?: (id: number, text: string, all?: boolean) => Promise<{ item: unknown }>;
	guestShareBoardArtifact?: (artifactId: string, download?: boolean) => Promise<{ name: string; mediaType: string; bytes: Uint8Array<ArrayBuffer> }>;
	guestShareCursor?: (payload: Record<string, unknown>) => void;
	/** Other running local pine daemons on this computer, discovered via `pine list --json`. The desktop app's only. */
	localDaemons?: Bridge["localDaemons"];
	/** WSL on Windows: its distributions, and the pine the app carries brought into one. The desktop app's only. */
	wslDistros?: Bridge["wslDistros"];
	wslInstall?: (distro: string) => Promise<{ sandbox: string }>;
	/**
	 * Whether the owner's terminal has the keyboard, for a bridge whose window has menus with keys (the
	 * desktop app's): off a Mac the shell's Ctrl keys then reach the shell. The others leave it out.
	 */
	termFocus?: Bridge["termFocus"];
	/** Running terminal tabs for a conversation prefix (`agent:session`); desktop app only. */
	termList?: Bridge["termList"];
	/**
	 * The app's menus, for a bridge whose window has them and shows no menu bar (the desktop app's off a
	 * Mac): the title bar's menu button opens them. The others leave it out, and the page draws no button.
	 */
	appMenu?: Bridge["appMenu"];
	copyImage?: Bridge["copyImage"];
	copyFile?: Bridge["copyFile"];
	/** Downloads a file or ZIP archive from an allowed daemon download endpoint (desktop app and web client). */
	download?: Bridge["download"];
	/** Opens the device's native share sheet (macOS ShareMenu, iOS UIActivityViewController, Android ACTION_SEND, Web Share API). */
	share?: Bridge["share"];
	/**
	 * Where the daemon's pictures, video and sound are fetched from, set by a bridge whose page
	 * fetches them from another address than the app's scheme (the mobile app's, on its own origin; the web client's, whose page asks its bridge for the bytes).
	 * The desktop app and the preview leave it out.
	 */
	mediaBase?: string;
	/**
	 * The SSH key of a bridge that signs in to other machines with a key of its own (the mobile app's,
	 * made on the phone; the web client's, made by the browser): its public key, to put into ~/.ssh/authorized_keys there, and the ways to
	 * hand it over. Settings > Environments shows it. The desktop app, which uses the owner's ssh,
	 * leaves it out.
	 */
	deviceKey?: () => Promise<{ key: string; copy: () => Promise<void>; share: () => Promise<void> }>;
	/**
	 * Trust the host key a connection stopped at, of a bridge that keeps host keys of its own (the
	 * mobile app's, the web client's): the owner's yes to exactly the fingerprint the page showed (the error state's
	 * `fingerprint`, with `changed` false), after which the bridge connects again. The desktop app,
	 * which uses the owner's ssh and its known_hosts, leaves it out.
	 */
	trustHostKey?: (host: string, fingerprint: string) => Promise<void>;
	/**
	 * Lets go of the machine in use and comes back to the list of machines; the machine and its
	 * trusted host key stay (unlike forgetHost). Set by a bridge with no local machine that offers it
	 * (the web client's); the others leave it out and the page shows no Disconnect.
	 */
	disconnect?: () => Promise<Prefs>;
	/**
	 * Gives a machine of the list the name the owner sees for it (`Prefs.names`). Set by a bridge that
	 * keeps names (the web client's); the others leave it out.
	 */
	renameHost?: (host: string, name: string) => Promise<Prefs>;
	/**
	 * Pair with the computer of a pairing link (machines.ts `readPairLink`), after the owner said yes
	 * to it in the page: the pairing then goes as the web client's does, through the service state
	 * (`pairing`, then the machine in use, or an error with no machine). Rejects a link that is not a
	 * pairing link of an `https` service, starting nothing. Set by a bridge that takes a link from the
	 * owner's hand (the mobile app's), where `canPair`; the web client's pairs with the link of its
	 * address by itself and leaves it out, and the page then shows no field to paste one.
	 */
	pair?: (link: string) => Promise<void>;
	/** End the pairing that is open, nothing kept (the bridge that has `pair`). */
	stopPairing?: () => Promise<void>;
	/** A pairing link the app was opened with (the mobile app's): starts nothing, the page asks the owner first. */
	onPairLink?: (fn: (link: string) => void) => () => void;
	/** Content shared into Pine from another app (the mobile app's): populates the composer after choosing a target, never sends automatically. */
	onShare?: (fn: (share: IncomingShare) => void) => () => void;
	/** Read one file from an incoming share by id (base64-encoded bytes). */
	readSharedFile?: (shareId: string, fileId: string) => Promise<{ data: string }>;
	/** Discard cached files for an incoming share once staged or cancelled. */
	clearShare?: (shareId: string) => Promise<void>;
	/** Publish recent conversations and agents as Direct Share targets in the OS share sheet (Android). */
	setShareTargets?: (targets: ShareTarget[]) => Promise<void>;
	/** Notify native mobile background playback session state (Android / iOS only). */
	speechSession?: (opts: { active: boolean; title?: string; subtitle?: string }) => Promise<void>;
	/** Native mobile push notifications (Android / iOS only). */
	pushStatus?: () => Promise<PushStatus>;
	pushEnable?: (enabled: boolean) => Promise<PushStatus>;
	pushSetLiveActivities?: (enabled: boolean) => Promise<PushStatus>;
	pushSync?: () => Promise<void>;
	pushOpenSettings?: (section?: "notifications" | "live") => Promise<void>;
	pushTest?: () => Promise<{ ok: boolean; error?: string }>;
	onNotificationTap?: (fn: (tap: NotificationTap) => void) => () => void;
	/**
	 * Look for computers that announce themselves on this network (ADR 0005), for as long as the page
	 * listens: told every computer found, each time the list changes. Set by a bridge that can look (the
	 * mobile app's, where its native side can); the page listens only while it shows how to pair, so that
	 * a phone asks for the local network then and never at launch.
	 */
	nearby?: (fn: (found: NearbyFound) => void) => () => void;
	/** Pair with a computer found on the network, without a code: the pairing goes as `pair`'s does, through the service state. */
	pairNearby?: (id: string, service: string, nonce: string) => Promise<void>;
	/**
	 * Open the Pine app on this computer to add this browser (`pine://pair`). The web client's bridge,
	 * which offers it where it says `canOpenApp`.
	 */
	openApp?: () => Promise<void>;
	/**
	 * Android-only: open the local offline review workspace when the Play review link is submitted in
	 * the existing pairing link field. Absent on desktop, web, and iOS.
	 */
	tryDemo?: (text: string) => boolean;
	/**
	 * The first `AppState` when the bridge read it before the page mounted (the web client's
	 * `page-install.ts` and the mobile app's `install.ts`, which read `state()` up front): hydrated
	 * synchronously on frame 1 so the page never flashes an unpaired skeleton, and consumed once by
	 * `boot()`.
	 */
	readonly initialState?: AppState;
};

export const bridge = window.pine;

/** Where the daemon's pictures, video and sound are fetched from: what the bridge says, else the app's scheme, or in the preview its server's path. */
// (Asked by its type: Storybook's stand-in answers every name with a function.)
export const MEDIA_BASE = typeof bridge.mediaBase === "string" ? bridge.mediaBase : import.meta.env.DEV && __PINE_PREVIEW__ ? "/__pine/media" : "pine-media://daemon";
