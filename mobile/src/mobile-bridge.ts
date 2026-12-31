// The preload's bridge on a phone: what the desktop page asks of Electron's main process, asked of
// the native plugin instead (src/plugin.ts), which holds the SSH session and the daemon's token as
// the main process does. The phone has no pine of its own (`local: false`), so the page offers only
// other machines. What only the desktop app can do refuses or does nothing, as the preview's
// stand-in does (desktop/src/preview-bridge.ts).
import { cleanShareFileName, validateSharePayload } from "../../desktop/electron/share.ts";
import type { AppState, IncomingShare, NotificationTap, OutgoingShare, PageBridge, Prefs, PushStatus, SharedFile, ShareOutcome, ShareTarget, VoiceModelInfo, VoiceModelsState, VoiceModelStatus, WakeWordModelStatus, WakeWordPauseReason, WakeWordPhrase, WakeWordRuntimeState, WakeWordState, WakeWordTriggerEvent } from "../../desktop/src/bridge.ts";
import { isPaired, MACHINE_ID, type NearbyComputer, type NearbyFound, readPairLink } from "../../desktop/src/machines.ts";
import { cleanLook, type Look } from "../../desktop/src/theme.ts";
import { createDemoBackend, isDemoLink, type DemoBackend } from "./demo.ts";
import { ORIGINS, type PagePrefs, type PinePlugin, type Platform, type SpeechEvent, type VoiceEvent } from "./plugin.ts";

/** The nonce of a computer's announcement: 16 random bytes, base64url. */
const NONCE = /^[A-Za-z0-9_-]{22}$/;

function validNearby(c: Partial<NearbyComputer> | null): c is NearbyComputer {
	return typeof c?.id === "string" && MACHINE_ID.test(c.id) && typeof c.service === "string" && /^https:\/\/[^/]+$/.test(c.service) && typeof c.nonce === "string" && NONCE.test(c.nonce);
}

/** Opaque identifier for a staged incoming share or one of its files. */
const SHARE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Cap matching desktop/electron/main.ts so oversized payloads are rejected before base64 encoding. */
const MAX_CLIPBOARD_IMAGE = 25 * 1024 * 1024;

function toBase64(bytes: Uint8Array): string {
	if ("toBase64" in bytes && typeof bytes.toBase64 === "function") return (bytes as Uint8Array & { toBase64(): string }).toBase64();
	let out = "";
	for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(out);
}

/** Normalise and validate an incoming share payload from the native plugin. */
function cleanShare(raw: unknown): IncomingShare | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const d = raw as Record<string, unknown>;
	if (typeof d.id !== "string" || !SHARE_ID.test(d.id)) return undefined;
	const text = typeof d.text === "string" && d.text.length > 0 ? d.text : undefined;
	const files: SharedFile[] = [];
	if (Array.isArray(d.files)) {
		for (const item of d.files) {
			if (!item || typeof item !== "object") continue;
			const f = item as Record<string, unknown>;
			if (typeof f.id !== "string" || !SHARE_ID.test(f.id)) continue;
			if (typeof f.name !== "string" || !f.name) continue;
			const mime = typeof f.mime === "string" && f.mime ? f.mime : "application/octet-stream";
			const size = typeof f.size === "number" && Number.isFinite(f.size) && f.size >= 0 ? f.size : 0;
			files.push({ id: f.id, name: f.name, mime, size });
		}
	}
	const skipped = Array.isArray(d.skipped) ? d.skipped.filter((s): s is string => typeof s === "string" && s.length > 0) : undefined;
	let target: IncomingShare["target"];
	if (d.target && typeof d.target === "object") {
		const t = d.target as Record<string, unknown>;
		if (typeof t.agent === "string" && t.agent.length > 0) {
			target = { agent: t.agent, ...(typeof t.session === "string" && t.session.length > 0 ? { session: t.session } : {}) };
		}
	}
	if (!text && !files.length && !skipped?.length) return undefined;
	return {
		id: d.id,
		...(text ? { text } : {}),
		...(files.length ? { files } : {}),
		...(target ? { target } : {}),
		...(skipped?.length ? { skipped } : {}),
	};
}

/** Strip ASCII control characters and collapse spaces in transcribed speech, matching src/tui/voice.ts. */
function cleanVoiceText(raw: unknown): string {
	return typeof raw === "string" ? raw.replace(/[\x00-\x1f\x7f]/g, " ").replace(/ {2,}/g, " ").trim() : "";
}

/** Normalise a 24-band audio spectrum array (`0..255` each, matching `src/tui/levels.ts`). */
function cleanBars(raw: unknown): number[] | undefined {
	if (!Array.isArray(raw) || raw.length !== 24) return undefined;
	const out = new Array<number>(24);
	for (let i = 0; i < 24; i++) {
		const v = raw[i];
		out[i] = typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(v))) : 0;
	}
	return out;
}

/** Normalise and sanitise an on-device voice event from the native plugin. */
function cleanVoiceEvent(raw: unknown): VoiceEvent | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const d = raw as Record<string, unknown>;
	if (d.type === "ready") return { type: "ready" };
	if (d.type === "bars") {
		const bars = cleanBars(d.bars);
		if (bars) return { type: "bars", bars };
	}
	if (d.type === "partial") return { type: "partial", text: cleanVoiceText(d.text) };
	if (d.type === "model") return { type: "model", state: typeof d.state === "string" ? d.state : "" };
	if (d.type === "done") {
		const text = cleanVoiceText(d.text);
		const error = cleanVoiceText(d.error);
		return { type: "done", ...(text ? { text } : {}), ...(error ? { error } : {}) };
	}
	return undefined;
}

/** Normalise and sanitise an on-device TTS event from the native plugin. */
function cleanSpeechEvent(raw: unknown): SpeechEvent | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const d = raw as Record<string, unknown>;
	if (d.type === "remoteStop") return { type: "remoteStop" };
	const id = cleanVoiceText(d.id).slice(0, 128) || undefined;
	if (d.type === "start") return { type: "start", ...(id ? { id } : {}) };
	if (d.type === "pulse") return { type: "pulse", ...(id ? { id } : {}) };
	if (d.type === "bars") {
		const bars = cleanBars(d.bars);
		if (bars) return { type: "bars", ...(id ? { id } : {}), bars };
	}
	if (d.type === "done") {
		const error = cleanVoiceText(d.error);
		return { type: "done", ...(id ? { id } : {}), ...(error ? { error } : {}) };
	}
	return undefined;
}

const VOICE_MODEL_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const VOICE_MODEL_STATUS = new Set<VoiceModelStatus>(["not_installed", "downloading", "installed", "error"]);
const EMPTY_VOICE_MODELS: VoiceModelsState = { active: "system", totalBytes: 0, maxBytes: 300 * 1024 * 1024, models: [] };

const WAKE_WORD_MODEL_STATUS = new Set<WakeWordModelStatus>(["not_installed", "downloading", "installed", "error"]);
const WAKE_WORD_RUNTIME_STATE = new Set<WakeWordRuntimeState>(["off", "downloading", "starting", "listening", "paused", "error"]);
const WAKE_WORD_PAUSE_REASON = new Set<WakeWordPauseReason>(["dictating", "speaking", "hidden", "sleep"]);
const EMPTY_WAKE_WORD: WakeWordState = {
	supported: false,
	enabled: false,
	phrase: "hey-pine",
	modelSizeBytes: 32_885_699,
	installedBytes: 0,
	license: "Apache-2.0",
	modelStatus: "not_installed",
	state: "off",
};

/** Normalise and sanitise a native wake-word status snapshot. */
function cleanWakeWordState(raw: unknown): WakeWordState | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const d = raw as Record<string, unknown>;
	const supported = d.supported === true;
	const enabled = supported && d.enabled === true;
	const phrase: WakeWordPhrase = d.phrase === "pine" ? "pine" : "hey-pine";
	const modelSizeBytes = typeof d.modelSizeBytes === "number" && Number.isFinite(d.modelSizeBytes) && d.modelSizeBytes >= 0 ? Math.round(d.modelSizeBytes) : EMPTY_WAKE_WORD.modelSizeBytes;
	const installedBytes = typeof d.installedBytes === "number" && Number.isFinite(d.installedBytes) && d.installedBytes >= 0 ? Math.round(d.installedBytes) : 0;
	const license = typeof d.license === "string" && d.license.trim() ? d.license.trim() : EMPTY_WAKE_WORD.license;
	const modelStatus = typeof d.modelStatus === "string" && WAKE_WORD_MODEL_STATUS.has(d.modelStatus as WakeWordModelStatus) ? (d.modelStatus as WakeWordModelStatus) : "not_installed";
	const state: WakeWordRuntimeState = typeof d.state === "string" && WAKE_WORD_RUNTIME_STATE.has(d.state as WakeWordRuntimeState) ? (d.state as WakeWordRuntimeState) : "off";
	const pauseReason = typeof d.pauseReason === "string" && WAKE_WORD_PAUSE_REASON.has(d.pauseReason as WakeWordPauseReason) ? (d.pauseReason as WakeWordPauseReason) : undefined;
	const progress = typeof d.progress === "number" && Number.isFinite(d.progress) ? Math.max(0, Math.min(1, d.progress)) : undefined;
	const error = cleanVoiceText(d.error) || undefined;
	return {
		supported,
		enabled,
		phrase,
		modelSizeBytes,
		installedBytes,
		license,
		modelStatus,
		state,
		...(pauseReason ? { pauseReason } : {}),
		...(modelStatus === "downloading" && progress !== undefined ? { progress } : {}),
		...(error ? { error } : {}),
	};
}

/** Normalise a native wake-word trigger event. */
function cleanWakeWordTrigger(raw: unknown): WakeWordTriggerEvent | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const d = raw as Record<string, unknown>;
	const phrase: WakeWordPhrase = d.phrase === "pine" ? "pine" : "hey-pine";
	const keyword = cleanVoiceText(d.keyword) || (phrase === "pine" ? "PINE" : "HEY_PINE");
	const at = typeof d.at === "number" && Number.isFinite(d.at) ? Math.round(d.at) : Date.now();
	return { phrase, keyword, at };
}

/** Normalise and sanitise a native voice-model catalog/status snapshot. */
function cleanVoiceModelsState(raw: unknown): VoiceModelsState | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const d = raw as Record<string, unknown>;
	const active = typeof d.active === "string" && VOICE_MODEL_ID.test(d.active) ? d.active : "system";
	const totalBytes = typeof d.totalBytes === "number" && Number.isFinite(d.totalBytes) && d.totalBytes >= 0 ? Math.round(d.totalBytes) : 0;
	const maxBytes = typeof d.maxBytes === "number" && Number.isFinite(d.maxBytes) && d.maxBytes > 0 ? Math.round(d.maxBytes) : EMPTY_VOICE_MODELS.maxBytes;
	const models: VoiceModelInfo[] = [];
	if (Array.isArray(d.models)) {
		for (const item of d.models) {
			if (!item || typeof item !== "object") continue;
			const m = item as Record<string, unknown>;
			if (typeof m.id !== "string" || !VOICE_MODEL_ID.test(m.id)) continue;
			if (typeof m.name !== "string" || !m.name.trim()) continue;
			if (m.engine !== "supertonic") continue;
			const status = typeof m.status === "string" && VOICE_MODEL_STATUS.has(m.status as VoiceModelStatus) ? (m.status as VoiceModelStatus) : "not_installed";
			const languages = Array.isArray(m.languages) ? m.languages.filter((l): l is string => typeof l === "string" && l.length > 0).slice(0, 48) : [];
			const sizeBytes = typeof m.sizeBytes === "number" && Number.isFinite(m.sizeBytes) && m.sizeBytes >= 0 ? Math.round(m.sizeBytes) : 0;
			const installedBytes = typeof m.installedBytes === "number" && Number.isFinite(m.installedBytes) && m.installedBytes >= 0 ? Math.round(m.installedBytes) : 0;
			const license = typeof m.license === "string" && m.license.trim() ? m.license.trim() : "Permissive";
			const licenseNote = typeof m.licenseNote === "string" && m.licenseNote.trim() ? m.licenseNote.trim() : undefined;
			const progress = typeof m.progress === "number" && Number.isFinite(m.progress) ? Math.max(0, Math.min(1, m.progress)) : undefined;
			const error = cleanVoiceText(m.error) || undefined;
			models.push({
				id: m.id,
				name: m.name.trim(),
				engine: "supertonic",
				languages,
				sizeBytes,
				installedBytes,
				license,
				...(licenseNote ? { licenseNote } : {}),
				status,
				...(status === "downloading" && progress !== undefined ? { progress } : {}),
				...(status === "error" && error ? { error } : {}),
			});
		}
	}
	return { active, totalBytes, maxBytes, models };
}

const DEFAULTS: PagePrefs = { notify: false, updates: false, keepRunning: false, worktreeByDefault: true, openLinks: "pine" };

/** pmndre's page color (index.css), which the page draws with no theme: the system bars' until one is known. */
const PMNDRE_BG = "#1b1e28";

/** What is open over the page: a sheet, a dialog, a menu (Base UI's popups, mounted only while open; a listbox is not one: the side bar's list of agents is always there). */
const OPEN = '[role="dialog"], [role="alertdialog"], [role="menu"]';

/** The page's own way back to the list of agents (`PhoneBar`), while a tab is on screen: behind the list it is inert. */
const TO_LIST = '[data-action="show-list"]:not([inert] *)';

/**
 * Android's back button (iOS has none): what is open over the page is closed as Escape closes it on the desktop,
 * a conversation gives way to the list of agents it was opened from, and from there the app is left, as Android's own
 * apps do.
 */
function back(leave: () => void): void {
	const doc = typeof document === "undefined" ? undefined : document;
	if (!doc?.querySelector(OPEN)) {
		const list = doc?.querySelector<HTMLElement>(TO_LIST);
		return list ? list.click() : leave();
	}
	(doc.activeElement ?? doc.body)?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
}

/** The mobile page's bridge, plus the one-shot handoff of the state read during install. */
export type MobileBridge = PageBridge & {
	/** Seed the `AppState` read during install (`install.ts`) for synchronous frame-1 hydration and one-shot reuse by `state()`. */
	seedState(first: AppState): void;
};

/** The page's bridge, on the plugin it is given (Capacitor's in the app, a fake in the tests), for the phone's system. */
export function mobileBridge(plugin: PinePlugin, platform: Platform): MobileBridge {
	// The page's preferences and the machines, as the plugin last gave them.
	let prefs: Prefs = { ...DEFAULTS, hosts: [] };
	let seeded: AppState | undefined;
	let stateCalls = 0;
	let lastVersion = "0.0.0";
	let demo: DemoBackend | undefined;
	const leaveDemo = () => {
		if (!demo) return;
		demo.stop();
		demo = undefined;
	};

	// The plugin saves whole records. Merge each patch only after the preceding load or write settles.
	let pending = Promise.resolve();
	const inOrder = <A extends unknown[], T>(operation: (...args: A) => Promise<T>) => (...args: A) => {
		const result = pending.then(() => operation(...args));
		pending = result.then(() => {}, () => {});
		return result;
	};

	// The system bars take the color and the kind of the theme the page draws, as Electron's window
	// does (main.ts): no white bands around a dark page. A plugin that cannot paint them changes nothing else.
	const bars = (look: Look | undefined) =>
		void plugin.systemBars({ color: (look?.colors.bg ?? PMNDRE_BG).slice(0, 7).toLowerCase(), dark: (look?.kind ?? "dark") === "dark" }).catch(() => {});

	// The page's listeners of each kind. The plugin is listened to once per kind, on the first page
	// listener, and each of its messages is unwrapped into what Electron's channel carries.
	type Listener = (value: any) => void;
	const heard = new Map<string, Set<Listener>>();
	// What reaches the page's listeners of a kind: from the plugin, or from the bridge itself.
	const emit = (event: string, value: unknown) => heard.get(event)?.forEach((fn) => fn(value));
	// `own` takes a message for the bridge itself, which the page then never hears (the back button).
	const on = (event: "service" | "events" | "connection" | "focus" | "menu" | "link" | "nearby" | "share" | "notificationTap" | "voice" | "speech" | "voiceModels" | "wakeWord" | "wakeWordTriggered", unwrap: (data: any) => unknown, own?: (value: unknown) => boolean) => {
		const set = new Set<Listener>();
		heard.set(event, set);
		let listening = false;
		return (fn: Listener) => {
			// A retained launch link or share can arrive as soon as the listener is registered.
			const listener: Listener = (value) => fn(value);
			set.add(listener);
			if (!listening) {
				listening = true;
				void plugin.addListener(event as any, (data: unknown) => {
					if (demo && (event === "service" || event === "connection" || event === "events")) return;
					const value = unwrap(data);
					if (!own?.(value)) emit(event, value);
				}).catch(() => { listening = false; });
			}
			if (event === "nearby" && set.size === 1) void plugin.nearby({ on: true }).catch(() => {});
			return (): undefined => {
				if (set.delete(listener) && event === "nearby" && !set.size) void plugin.nearby({ on: false }).catch(() => {});
			};
		};
	};
	const never = () => () => undefined;
	// Whether this build's native side looks on the network (`state().canPairNearby`), known once the page asked the state.
	let canNearby = false;
	const nearbyEvents = on("nearby", (d: NearbyFound) => ({
		computers: Array.isArray(d?.computers) ? d.computers.filter(validNearby).map(({ id, service, nonce }) => ({ id, service, nonce })) : [],
		...(d?.denied === true ? { denied: true } : {}),
	}));

	// Only remember the public id for a saved SSH destination. The native side keeps the keys.
	const pushHostKey = (host: string) => `pine.push.machine.${host}`;
	const sshFor = (id: string): string | undefined => {
		try {
			return prefs.hosts.find((host) => !isPaired(host) && localStorage.getItem(pushHostKey(host)) === id);
		} catch {
			return undefined;
		}
	};

	const cleanTap = (raw: unknown): NotificationTap | undefined => {
		if (!raw || typeof raw !== "object") return undefined;
		const d = raw as Record<string, unknown>;
		const str = (k: string) => (typeof d[k] === "string" && d[k].trim() ? (d[k] as string).trim() : undefined);
		const machineId = str("machineId");
		const agent = str("agent");
		const session = str("session");
		const approvalId = str("approvalId");
		const alertId = str("alertId");
		const questionId = typeof d.questionId === "number" && Number.isFinite(d.questionId) ? d.questionId : undefined;
		if (!machineId && !agent && !approvalId && questionId === undefined) return undefined;
		return {
			...(machineId ? { machineId, sshHost: sshFor(machineId) } : {}),
			...(agent ? { agent } : {}),
			...(session ? { session } : {}),
			...(approvalId ? { approvalId } : {}),
			...(questionId !== undefined ? { questionId } : {}),
			...(alertId ? { alertId } : {}),
		};
	};

	let pushTokenListenersAttached = false;
	const syncPushWithDaemon = async (): Promise<PushStatus | undefined> => {
		if (typeof plugin.pushStatus !== "function") return undefined;
		const status = await plugin.pushStatus().catch(() => undefined);
		if (!status || !status.supported) return status;
		if (!pushTokenListenersAttached) {
			pushTokenListenersAttached = true;
			void plugin.addListener("pushToken", () => void syncPushWithDaemon().catch(() => {})).catch(() => {});
			void plugin.addListener("pushLiveStartToken", () => void syncPushWithDaemon().catch(() => {})).catch(() => {});
			void plugin.addListener("pushLiveToken", (data) => {
				if (!data?.conversationKey || !data?.token || !status.deviceId) return;
				void plugin.call({
					method: "POST",
					url: "/ui/push/live-token",
					body: { deviceId: status.deviceId, conversationKey: data.conversationKey, token: data.token },
				}).catch(() => {});
			}).catch(() => {});
		}
		const before = (await plugin.state()).state;
		if (before.status !== "ready" || !before.host) return status;
		const info = await plugin.call({ method: "GET", url: "/ui/push/info" }).catch(() => undefined);
		const infoData = (info?.ok && info.data && typeof info.data === "object" ? info.data : undefined) as
			| { machineId?: string; service?: string; hostPushKey?: string }
			| undefined;
		// A token refresh can race a switch. Never associate the response with the new machine.
		const after = (await plugin.state()).state;
		if (after.status !== "ready" || after.host !== before.host) return status;
		if (infoData?.machineId && !isPaired(before.host) && prefs.hosts.includes(before.host)) {
			try {
				localStorage.setItem(pushHostKey(before.host), infoData.machineId);
			} catch {
				// Lack of local storage must not prevent registering for notifications.
			}
		}
		// An SSH-only id routes taps locally and has no relay for inline actions.
		if (infoData?.machineId && MACHINE_ID.test(infoData.machineId) && infoData.service && infoData.hostPushKey) {
			await plugin.pushConfigure({
				machineId: infoData.machineId,
				service: infoData.service,
				hostPushKey: infoData.hostPushKey,
			}).catch(() => {});
		}
		if (status.enabled && status.permission === "granted" && status.token && status.deviceId && status.pushKey) {
			await plugin.call({
				method: "POST",
				url: "/ui/push/device",
				body: {
					deviceId: status.deviceId,
					platform: status.platform,
					token: status.token,
					pushKey: status.pushKey,
					...(status.liveStartToken ? { liveStartToken: status.liveStartToken } : {}),
					liveActivities: status.liveActivities,
					label: platform === "ios" ? "Pine iOS" : "Pine Android",
				},
			}).catch(() => {});
		}
		return status;
	};

	const tapEvents = on("notificationTap", (d) => cleanTap(d), (tap) => !tap);

	return {
		mediaBase: ORIGINS[platform].media,
		onService: on("service", (d) => d.state),
		onEvents: on("events", (d) => d.events),
		onConnection: on("connection", (d) => d.connected),
		onFocus: on("focus", (d) => d.focused),
		onMenu: on(
			"menu",
			(d) => d.command,
			(command) => command === "back" && (back(() => void plugin.leave()), true),
		),
		// Only the desktop app starts pine or has a terminal.
		onInitLine: never,
		onVoice: on("voice", (d) => cleanVoiceEvent(d), (v) => !v),
		onSpeech: on("speech", (d) => cleanSpeechEvent(d), (v) => !v),
		onVoiceModels: on("voiceModels", (d) => cleanVoiceModelsState(d), (v) => !v),
		onWakeWord: on("wakeWord", (d) => cleanWakeWordState(d), (v) => !v),
		onWakeWordTriggered: on("wakeWordTriggered", (d) => cleanWakeWordTrigger(d), (v) => !v),
		onTermData: never,
		onTermExit: never,
		onTermRun: never,
		get initialState() {
			return seeded;
		},
		seedState(first: AppState) {
			if (stateCalls <= 1 && !seeded) seeded = first;
		},
		state: inOrder(async (): Promise<AppState> => {
			stateCalls++;
			if (seeded) {
				const first = seeded;
				seeded = undefined;
				if (first.versions?.app) lastVersion = first.versions.app;
				return first;
			}
			if (demo) {
				return { state: demo.serviceState, connected: true, home: "~/.pine-demo", prefs: { ...prefs }, platform, focused: true, updates: false, versions: { app: lastVersion, electron: "none" }, local: false, canPair: true, share: { files: true } };
			}
			const [s, stored] = await Promise.all([plugin.state(), plugin.loadPrefs()]);
			lastVersion = s.version || lastVersion;
			prefs = { ...DEFAULTS, ...stored.prefs, hosts: stored.hosts, ...(stored.use ? { use: stored.use } : {}), ...(stored.names ? { names: { ...stored.names } } : {}) };
			canNearby = s.canPairNearby === true;
			bars(prefs.look);
			const state = s.state.status === "starting" && !s.state.host && !s.state.pairing && prefs.use ? { status: "starting" as const, host: prefs.use } : s.state;
			return { state, connected: s.connected, home: state.status === "ready" ? state.home : undefined, prefs: { ...prefs }, platform, focused: true, updates: false, versions: { app: s.version, electron: "none" }, local: false, canPair: s.canPair === true, share: { files: true } };
		}),
		// As Electron's `send`, nothing to wait for: a plugin that cannot start says so as a connection that failed.
		ready: () =>
			void plugin.ready().catch((e: unknown) => {
				emit("service", { status: "error", kind: "failed", message: e instanceof Error ? e.message : String(e) });
			}),
		// Checked as main.ts checks the owner's change; the machines are changed by their own methods only.
		prefs: inOrder(async (change: Record<string, unknown>) => {
			const flag = (key: "notify" | "updates" | "keepRunning" | "worktreeByDefault") => (typeof change[key] === "boolean" ? change[key] : (prefs[key] ?? DEFAULTS[key]));
			const openLinks = change.openLinks === "pine" || change.openLinks === "browser" ? change.openLinks : (prefs.openLinks ?? DEFAULTS.openLinks);
			const next: PagePrefs = {
				notify: flag("notify"),
				updates: flag("updates"),
				keepRunning: flag("keepRunning"),
				worktreeByDefault: flag("worktreeByDefault"),
				openLinks,
			};
			const hoverPreviews = typeof change.hoverPreviews === "boolean" ? change.hoverPreviews : prefs.hoverPreviews;
			if (typeof hoverPreviews === "boolean") next.hoverPreviews = hoverPreviews;
			const rawLang = "voiceLanguage" in change ? change.voiceLanguage : prefs.voiceLanguage;
			const voiceLanguage = typeof rawLang === "string" && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(rawLang.trim()) ? rawLang.trim() : undefined;
			if (voiceLanguage) next.voiceLanguage = voiceLanguage;
			// The theme the page draws now, made safe as main.ts makes it; none: pmndre, nothing stored.
			const look = "look" in change ? cleanLook(change.look) : prefs.look;
			if (look) next.look = look;
			if (!demo) await plugin.savePrefs({ prefs: next });
			prefs = { ...next, hosts: prefs.hosts, ...(prefs.use ? { use: prefs.use } : {}), ...(prefs.names ? { names: prefs.names } : {}) };
			if ("look" in change) bars(look);
			return { ...prefs };
		}),
		call: (method: "GET" | "POST", url: string, body?: unknown) => (demo ? demo.call(method, url, body) : plugin.call({ method, url, body })),
		retry: () => {
			leaveDemo();
			return plugin.retry();
		},
		// The owner's yes to the fingerprint the page drew, and to that one only: the plugin refuses
		// any other, and a changed key is never offered (the page shows the button only when `changed` is false).
		trustHostKey: (host: string, fingerprint: string) => plugin.trustHostKey({ host, fingerprint }),
		use: inOrder(async (host?: string) => {
			// The page never asks for it when `local` is false; a stray call is refused here, not sent.
			if (!host) throw new Error("This phone has no pine of its own: choose one of your machines.");
			leaveDemo();
			await plugin.use({ host });
			prefs = { ...prefs, use: host };
		}),
		addHost: inOrder(async (host: string) => {
			prefs = { ...prefs, hosts: (await plugin.addHost({ host })).hosts };
			return { ...prefs };
		}),
		// A machine forgotten takes its host key along: added again, it is asked about as a new one. A
		// paired computer has none to forget (its machine id is its key), and its name goes with it.
		// Forgetting is the phone's alone: only Remove in the Pine app closes a paired computer's access.
		forgetHost: inOrder(async (host: string) => {
			prefs = { ...prefs, hosts: (await plugin.forgetHost({ host })).hosts };
			if (prefs.use === host) delete prefs.use;
			if (prefs.names?.[host] !== undefined) {
				const { [host]: _gone, ...names } = prefs.names;
				prefs = { ...prefs, names };
			}
			if (!isPaired(host)) {
				try { localStorage.removeItem(pushHostKey(host)); } catch {}
				await plugin.forgetHostKey({ host });
			}
			return { ...prefs };
		}),
		// Only a pairing link of an https service reaches the plugin, which reads it again with the core's parser.
		pair: async (link: string) => {
			if (!readPairLink(link)) throw new Error("That is not a pairing link: open Pine on your computer, choose Pine > Add a device (or Settings > Pair), and try again.");
			leaveDemo();
			await plugin.pair({ link });
		},
		...(platform === "android"
			? {
					tryDemo: (text: string) => {
						if (!isDemoLink(text)) return false;
						leaveDemo();
						demo = createDemoBackend(emit, lastVersion);
						emit("service", demo.serviceState);
						emit("connection", true);
						return true;
					},
				}
			: {}),
		stopPairing: () => plugin.cancelPairing(),
		// The native side looks on the network from the first listener to the last one gone: the page
		// listens only while it shows how to pair, so that iOS asks for the local network then.
		nearby: (fn: (found: NearbyFound) => void) => canNearby ? nearbyEvents(fn) : never(),
		pairNearby: async (id: string, service: string, nonce: string) => {
			if (!canNearby || !validNearby({ id, service, nonce })) throw new Error("That is not a computer this phone can pair with. Look again, or pair with the code from Pine > Add a device.");
			leaveDemo();
			await plugin.pairNearby({ id, service, nonce });
		},
		onPairLink: on("link", (d) => (typeof d?.link === "string" ? d.link : ""), (link) => !link),
		onShare: on("share", (d) => cleanShare(d), (share) => !share),
		readSharedFile: async (shareId: string, fileId: string) => {
			if (!SHARE_ID.test(shareId) || !SHARE_ID.test(fileId)) throw new Error("Invalid shared file identifier.");
			return plugin.readSharedFile({ id: shareId, fileId });
		},
		clearShare: async (shareId: string) => {
			if (!SHARE_ID.test(shareId)) return;
			await plugin.clearShare({ id: shareId }).catch(() => {});
		},
		setShareTargets: async (targets: ShareTarget[]) => {
			const clean = targets
				.filter((t) => t && typeof t.id === "string" && t.id && typeof t.label === "string" && t.label && typeof t.agent === "string" && t.agent)
				.slice(0, 8)
				.map((t, i) => ({
					id: t.id,
					label: t.label.slice(0, 64),
					...(t.subtitle ? { subtitle: t.subtitle.slice(0, 64) } : {}),
					agent: t.agent,
					...(t.session ? { session: t.session } : {}),
					rank: i,
				}));
			await plugin.setShareTargets({ targets: clean }).catch(() => {});
		},
		pushStatus: async () => plugin.pushStatus(),
		pushEnable: async (enabled: boolean) => {
			if (enabled) {
				const asked = await plugin.pushRequestPermission();
				if (asked && asked.permission !== "granted") return asked;
				const next = await plugin.pushConfigure({ enabled: true });
				await syncPushWithDaemon();
				return (await plugin.pushStatus().catch(() => next)) ?? next;
			}
			const next = await plugin.pushConfigure({ enabled: false });
			if (next?.deviceId) {
				await plugin.call({ method: "POST", url: "/ui/push/remove", body: { deviceId: next.deviceId } }).catch(() => {});
			}
			return next;
		},
		pushSetLiveActivities: async (enabled: boolean) => {
			const next = await plugin.pushConfigure({ liveActivities: enabled });
			await syncPushWithDaemon();
			return next;
		},
		pushSync: async () => {
			await syncPushWithDaemon();
		},
		pushOpenSettings: async (section?: "notifications" | "live") => {
			await plugin.pushOpenSettings(section ? { section } : undefined);
		},
		pushTest: async () => {
			const status = await syncPushWithDaemon();
			if (!status?.deviceId) return { ok: false, error: "Push notifications are not registered on this device yet." };
			const res = await plugin.call({ method: "POST", url: "/ui/push/test", body: { deviceId: status.deviceId } });
			if (!res.ok) {
				const msg = typeof (res.data as { error?: unknown } | undefined)?.error === "string" ? (res.data as { error: string }).error : `Test push failed (${res.status}).`;
				return { ok: false, error: msg };
			}
			return { ok: true };
		},
		onNotificationTap: (fn: (tap: NotificationTap) => void) => {
			const off = tapEvents(fn);
			void plugin.pushConsumeTap().then((res) => {
				const tap = cleanTap(res?.tap);
				if (tap) fn(tap);
			}).catch(() => {});
			return off;
		},
		deviceKey: async () => {
			const { key } = await plugin.publicKey();
			return { key, copy: () => plugin.copy({ text: key }), share: async () => { await plugin.share({ title: "This phone's SSH key", text: key }); } };
		},
		// Only an address of the web, as main.ts's openOutside: the plugin checks it again.
		open: async (url: string) => {
			if (/^https?:\/\//i.test(url)) await plugin.openExternal({ url });
		},
		// No files to save into on a phone: the share sheet says where it goes.
		saveText: async (name: string, text: string) => {
			await plugin.share({ title: name, text });
			return name;
		},
		copyImage: async (png: Uint8Array) => {
			if (!png.byteLength || png.byteLength > MAX_CLIPBOARD_IMAGE) throw new Error("not an image");
			await plugin.copyImage({ base64: toBase64(png) });
		},
		share: async (raw: OutgoingShare): Promise<ShareOutcome> => {
			const payload = validateSharePayload(raw);
			const files: Array<{ name: string; mime: string; base64: string }> = [];
			if (payload.files?.length) {
				for (const f of payload.files) {
					files.push({ name: cleanShareFileName(f.name), mime: f.mime, base64: toBase64(f.data) });
				}
			}
			if (payload.download) {
				const res = await plugin.call({ method: "POST", url: payload.download.url, body: payload.download.body });
				if (!res.ok) {
					const msg = typeof (res.data as { error?: unknown } | undefined)?.error === "string" ? (res.data as { error: string }).error : `Download failed (${res.status}).`;
					throw new Error(msg);
				}
				const d = res.data as { base64?: string; mime?: string } | undefined;
				if (typeof d?.base64 !== "string") throw new Error("Could not read file to share.");
				files.push({ name: cleanShareFileName(payload.download.name), mime: payload.download.mime || d.mime || "application/octet-stream", base64: d.base64 });
			}
			const result = await plugin.share({
				...(payload.title ? { title: payload.title } : {}),
				...(payload.text ? { text: payload.text } : {}),
				...(payload.url ? { url: payload.url } : {}),
				...(files.length ? { files } : {}),
				...(payload.anchor ? { anchor: payload.anchor } : {}),
			});
			return result && result.completed === false ? "dismissed" : "shared";
		},
		reveal: async () => {},
		notify: async () => {},
		badge: async () => {},
		// What only the desktop app has, refused or done nothing as desktop/src/preview-bridge.ts does.
		update: async () => undefined,
		restart: async () => {
			throw new Error("The phone does not start pine: restart it on its machine.");
		},
		init: async () => 1,
		browserInstall: async () => 1,
		command: async () => ({ state: "unavailable", text: "" }),
		voiceStart: (language?: string) => plugin.voiceStart(language?.trim() ? { language: language.trim() } : {}),
		voiceStop: (cancel?: boolean) => plugin.voiceStop(cancel ? { cancel: true } : {}),
		speak: (text: string, options?: { id?: string; language?: string; flush?: boolean }) => {
			const clean = cleanVoiceText(text);
			if (!clean) return Promise.resolve();
			const lang = options?.language?.trim();
			const id = options?.id?.trim();
			return plugin.speak({
				text: clean,
				...(id ? { id } : {}),
				...(lang ? { language: lang } : {}),
				...(options?.flush ? { flush: true } : {}),
			});
		},
		speakStop: () => plugin.speakStop(),
		speechSession: (opts?: { active: boolean; title?: string; subtitle?: string }) => {
			const title = cleanVoiceText(opts?.title).slice(0, 128) || undefined;
			const subtitle = cleanVoiceText(opts?.subtitle).slice(0, 128) || undefined;
			return plugin.speechSession({
				active: Boolean(opts?.active),
				...(title ? { title } : {}),
				...(subtitle ? { subtitle } : {}),
			});
		},
		voiceModelsStatus: async () => cleanVoiceModelsState(await plugin.voiceModelsStatus()) ?? EMPTY_VOICE_MODELS,
		voiceModelSelect: async (id: string) => {
			if (!VOICE_MODEL_ID.test(id)) throw new Error("Invalid voice model identifier.");
			return cleanVoiceModelsState(await plugin.voiceModelSelect({ id })) ?? EMPTY_VOICE_MODELS;
		},
		voiceModelDownload: async (id: string) => {
			if (!VOICE_MODEL_ID.test(id)) throw new Error("Invalid voice model identifier.");
			return cleanVoiceModelsState(await plugin.voiceModelDownload({ id })) ?? EMPTY_VOICE_MODELS;
		},
		voiceModelCancel: async (id: string) => {
			if (!VOICE_MODEL_ID.test(id)) throw new Error("Invalid voice model identifier.");
			return cleanVoiceModelsState(await plugin.voiceModelCancel({ id })) ?? EMPTY_VOICE_MODELS;
		},
		voiceModelDelete: async (id: string) => {
			if (!VOICE_MODEL_ID.test(id)) throw new Error("Invalid voice model identifier.");
			return cleanVoiceModelsState(await plugin.voiceModelDelete({ id })) ?? EMPTY_VOICE_MODELS;
		},
		wakeWordStatus: async () => cleanWakeWordState(await plugin.wakeWordStatus()) ?? EMPTY_WAKE_WORD,
		wakeWordSetEnabled: async (enabled: boolean) => cleanWakeWordState(await plugin.wakeWordSetEnabled({ enabled: Boolean(enabled) })) ?? EMPTY_WAKE_WORD,
		wakeWordSetPhrase: async (phrase: WakeWordPhrase) => {
			const clean: WakeWordPhrase = phrase === "pine" ? "pine" : "hey-pine";
			return cleanWakeWordState(await plugin.wakeWordSetPhrase({ phrase: clean })) ?? EMPTY_WAKE_WORD;
		},
		wakeWordCancelDownload: async () => cleanWakeWordState(await plugin.wakeWordCancelDownload()) ?? EMPTY_WAKE_WORD,
		wakeWordDeleteModel: async () => cleanWakeWordState(await plugin.wakeWordDeleteModel()) ?? EMPTY_WAKE_WORD,
		pickFolder: async () => undefined,
		pathOf: () => "",
		termOpen: async () => {
			throw new Error("The terminal is in the desktop app only.");
		},
		termWrite: async () => {},
		termRun: async () => ({ reports: false }),
		termResize: async () => {},
		termClose: async () => {},
	};
}
