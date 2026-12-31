// The web bridge: the top-level document's part of the web client, the counterpart of the desktop
// app's main process (desktop/electron/main.ts) and of the mobile app's native plugin. It holds the browser's
// SSH key, the machines and their trusted host keys, the SSH connection and the daemon's token, and
// makes every call to the control API for the page, which asks through serve.ts and never sees
// the token. The browser has no pine of its own (`local: false`).
import { cleanDownloadName, dispositionName, isDownloadPath, MEDIA } from "../../desktop/electron/daemon.ts";
import { cleanShareFileName, MAX_SHARE_TOTAL_BYTES, type OutgoingShare, type OutgoingShareFile, type ShareOutcome, type ShareSupport, validateSharePayload } from "../../desktop/electron/share.ts";
import type { AppState, Prefs, ServiceState } from "../../desktop/src/bridge.ts";
import { isPaired, PAIRED, YOUR_COMPUTER } from "../../desktop/src/machines.ts";
import { cleanLook, type Look } from "../../desktop/src/theme.ts";
import { FUNNEL_PORTS, isFunnel } from "../relay/src/addresses.ts";
import { CLOSE } from "../relay/src/relay.ts";
import { daemonPath, type BridgeEvent } from "./protocol.ts";
import { REMOTE_COMMAND } from "./remote-command.ts";
import {
	connectNativeAccess,
	PairDroppedBeforeHello,
	pairNativeAccess,
	type NativeAccessClient,
	type NativeConnectOptions,
	type NativePairOptions,
} from "./native-access.ts";
import { cleanName, type ConversationLink, deviceName, pairedFingerprint, type PairAnswer, type PairLink } from "./pairing.ts";
import type { OpenNativeStream } from "./peer.ts";
import { generateKey, PeerClosed, publicKeyLine, RelayClosed, SshRefused, type Channel, type Connection, type ConnectOptions, type OpenStream } from "./ssh.ts";
import { callDaemon, downloadOf, followEvents, loopbackEnd, mediaOf, runService, ServiceTrouble, type Daemon } from "./tunnel.ts";

/** Where the bridge keeps what it remembers: IndexedDB in a browser (idb-store.ts), a map in the tests. Values are structured-cloned, CryptoKeys included. */
export type Store = {
	get(name: string): Promise<unknown>;
	set(name: string, value: unknown): Promise<void>;
};

export type WebBridgeDeps = {
	/** The SSH core's `connect` (ssh.ts), or a stand-in. */
	connect(options: ConnectOptions): Promise<Connection>;
	store: Store;
	/** The transport to a host and port through the relay: its WebSocket (ssh.ts `relayStream`). */
	relay(host: string, port: number): OpenStream;
	/**
	 * The native two-channel transport (`pine-control` + `pine-bulk`) to a paired computer by its
	 * machine id (`peer.ts` `offerNative`). None: a paired computer cannot be reached from this
	 * browser, and saying so is all the bridge does.
	 */
	peerNative?(id: string): OpenNativeStream;
	/** Native `pine-access-v2` connector (`native-access.ts` `connectNativeAccess`), or a stand-in. */
	connectNative?(options: NativeConnectOptions): Promise<NativeAccessClient>;
	/** Native `pine-access-v2` pairer (`native-access.ts` `pairNativeAccess`), or a stand-in. */
	pairNative?(options: NativePairOptions): Promise<PairAnswer>;
	/** The pairing link the address carried when the document loaded, already taken out of it (pairing.ts `takePairLink`). */
	pairLink?: PairLink;
	/** A private conversation deep link the address carried (`#conversation=<agent>/<session>`), already stripped from the URL. */
	conversationLink?: ConversationLink;
	/**
	 * On an iPhone or iPad: asks the owner whether the Pine app pairs with the link instead
	 * (app-choice.ts `chooseApp`), and resolves once this browser is to pair. Until then the link's
	 * code is not used. None: this browser pairs at once.
	 */
	choose?(link: PairLink): Promise<void>;
	/**
	 * For `#conversation=<agent>/<session>`: hands off to the native Pine app or waits for the owner
	 * to continue in this browser (`app-choice.ts` `chooseConversationApp`). None: opens directly in this browser.
	 */
	chooseConversation?(ref: ConversationLink, hasMachine: boolean): Promise<void>;
	/** The browser's user agent, of which the paired computer is told this browser's name ("Chrome on Android"). */
	userAgent?: string;
	/**
	 * Reads the deployment's configuration (`GET /meet/config`: `{ice, relay}`). An answer says the
	 * deployment has the meeting service, so a computer can be paired with. `null` (a 404) says it
	 * has none, for good: there is nothing to pair with, and user@host machines can be added. A
	 * failed read (it throws: offline, a 429, a 5xx) says neither, and is read again.
	 */
	config?(): Promise<unknown>;
	/** Puts a text on the clipboard. */
	clipboard(text: string): Promise<void>;
	/** Hands a text to the system's share sheet; none: the clipboard. */
	share?(title: string, text: string): Promise<void>;
	/** Native Web Share API capabilities detected in the top document; absent when `navigator.share` is unavailable. */
	shareSupport?: ShareSupport;
	/** Hands validated text, http(s) URL, or files to the browser's `navigator.share`. */
	shareNative?(item: { title?: string; text?: string; url?: string; files?: OutgoingShareFile[] }): Promise<ShareOutcome>;
	/** The host of this deployment (the document's address), which the page names as the relay's and the meeting service's. */
	serviceHost?: string;
	/** The web client's version. */
	version: string;
	/** Waits between attempts to connect again (the tests make them short); none: a timer. */
	wait?(ms: number): Promise<void>;
	/** How long `pine service` has to say where its daemon answers; none: a minute. */
	serviceMs?: number;
	/** Opens an address of the web in a new tab of the browser, with nothing of this document handed to it (`noopener`). */
	open?(url: string): void;
	/** Hands a text to the browser as a file to save (a download), under that name. */
	save?(name: string, text: string): void;
	/** Hands raw bytes to the browser as a file to save (a download), under that name and MIME type. */
	saveBytes?(name: string, bytes: Uint8Array<ArrayBuffer>, type: string): void;
	/** Opens `pine://pair`, the Pine app on this computer (ADR 0005); none where the browser is not on a computer. */
	openApp?(): void;
	/** Whether the document is currently hidden (a sleeping device or backgrounded tab); none: always visible. */
	hidden?: () => boolean;
	/** How long a wake-up liveness probe (`/health`) may wait before treating the connection as dead; none: 2 seconds. */
	probeMs?: number;
	/** Minimum interval between wake-up liveness probes when no hidden→visible transition occurred; none: 5 seconds. */
	probeCooldownMs?: number;
	/** Minimum time hidden before an in-flight dial is treated as stale and replaced on wake; none: 5 seconds. */
	staleDialMs?: number;
	/** Clock for wake-up cooldowns and hidden duration (tests); none: `Date.now`. */
	now?: () => number;
};

/** How long to wait before the attempt after the `n`th failed one to connect again: doubling from a second, at most half a minute. */
export const backoff = (n: number) => Math.min(1000 * 2 ** n, 30_000);
/** Failed attempts to connect again before the page is told what is wrong; until then it stays in its conversations, shown as not connected. */
const QUIET_TRIES = 3;
/** Losses of the event stream in a row, with SSH still up, after which pine there is taken for gone and the connection is made again (as desktop/electron/main.ts does). */
const STREAM_LOSSES = 5;
/** Default timeout for a wake-up `/health` probe on an existing connection. */
const PROBE_MS = 2000;
/** Default cooldown between visible wake-up probes without a hidden→visible transition. */
const PROBE_COOLDOWN_MS = 5000;
/** Default hidden duration before an in-flight dial is replaced on wake (avoids aborting dials on quick tab switches). */
const STALE_DIAL_MS = 5000;
/** Reads of the deployment's configuration before the page is first answered; a configuration still not read is read again at the next state read. */
const CONFIG_TRIES = 3;
/** A read of the configuration that said nothing: it failed, or took too long. */
const UNREAD = Symbol("unread");

/** A picture, video or sound of the daemon's, by its path and query: one of `MEDIA`'s paths, nothing that could be read as another request. */
function mediaTarget(target: string): string {
	const q = target.indexOf("?");
	const path = q < 0 ? target : target.slice(0, q);
	if (!daemonPath(target) || !MEDIA.some((m) => m.test(path))) throw new Error(`That is not a picture, a video or a sound of pine's: ${target.slice(0, 80)}`);
	return target;
}

/** Only pages on the web open, as desktop/electron/main.ts's `openOutside`: a link never starts a program, opens a file or runs a script. */
function webAddress(url: string): string {
	let u: URL | undefined;
	try {
		u = new URL(url);
	} catch {}
	if (!u || (u.protocol !== "http:" && u.protocol !== "https:")) throw new Error(`Only an address of the web (http or https) opens: ${url.slice(0, 80)}`);
	return u.href;
}

/** The last part of a file's name, so that a name never says where the file goes. */
function fileName(name: string): string {
	return (name.split(/[\\/]/).pop() ?? "").replace(/[\0-\x1f\x7f]/g, "").slice(0, 200) || "pine.txt";
}

/** The page's own preferences, as the bridge keeps them. */
type PagePrefs = { notify: boolean; updates: boolean; keepRunning: boolean; worktreeByDefault: boolean; sidebarLayout: "curved" | "tree" | "flush"; hoverPreviews: boolean; openLinks: "pine" | "browser"; look?: Look; storage?: PageStorage };

/**
 * What the page keeps in its Web Storage (the side panel's widths, what is folded), which its
 * opaque origin does not keep across a reload: the page hands all of it over with `prefs`
 * (page-storage.ts) and is given it back with the state. Only the page's own keys, as text.
 */
type PageStorage = Record<string, string>;
const STORAGE_KEY = /^pine\.[A-Za-z0-9._-]{1,80}$/;
const STORAGE_KEYS = 64;
const STORAGE_VALUE = 8192;

/** The page's storage as it may be kept: entries that are not its keys or not text within bounds are left out; too many keys is refused. */
function cleanStorage(value: unknown): PageStorage | undefined {
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const entries = Object.entries(value).filter(([k, v]) => STORAGE_KEY.test(k) && typeof v === "string" && v.length <= STORAGE_VALUE);
	if (entries.length > STORAGE_KEYS) throw new Error(`The page asked to keep too much: at most ${STORAGE_KEYS} entries.`);
	return Object.fromEntries(entries) as PageStorage;
}
type Kept = { prefs: PagePrefs; hosts: string[]; use?: string; names: Record<string, string> };

const DEFAULTS: PagePrefs = { notify: false, updates: false, keepRunning: false, worktreeByDefault: true, sidebarLayout: "curved", hoverPreviews: true, openLinks: "pine" };
const MAX_HOSTS = 20;
const KEY_COMMENT = "pine-web";

/** A machine as the owner names it: user@host or user@host:port. The host is a name, an IPv4 address or an IPv6 one in brackets. */
export function parseHost(value: string): { user: string; hostname: string; port: number; label: string } {
	const m = /^([A-Za-z0-9_][A-Za-z0-9_.-]{0,31})@([A-Za-z0-9](?:[A-Za-z0-9.-]{0,252})|\[[0-9A-Fa-f:.]{2,45}\])(?::(\d{1,5}))?$/.exec(value);
	const port = m?.[3] ? Number(m[3]) : 22;
	if (!m || port < 1 || port > 65535) throw new Error(`"${value.slice(0, 80)}" is not a machine for this browser. Write it as user@host, or user@host:port.`);
	const hostname = m[2].replace(/^\[|\]$/g, "");
	const label = /^[\d.]+$/.test(hostname) || hostname.includes(":") ? hostname : hostname.split(".")[0];
	return { user: m[1], hostname, port, label };
}

// A paired computer is named in these texts as the owner knows it: by the name it gave when it was
// paired (or the owner's own), and "your computer" before that. The browser cannot tell what kind
// of computer is at the other end, so no text names one.

/** A paired computer's label at the start of a sentence: a name as it was given, "Your computer" for one without. */
const atStart = (label: string) => (label === YOUR_COMPUTER ? "Your computer" : label);

/** What the owner is told when the way to the paired computer `label` cannot be opened. All three may pass by themselves, so the bridge keeps trying. */
function peerTrouble(label: string, reason: PeerClosed["reason"]): string {
	if (reason === "absent") return `${atStart(label)} does not answer: it is off, asleep, or Pine is closed. This browser keeps trying, and connects when ${label} is back.`;
	if (reason === "no-path") return `Could not connect to ${label} from this network right now. Check your connection; this browser keeps trying meanwhile.`;
	return "The connection service is over its limits for now. Try again later; this browser keeps trying meanwhile.";
}
/** The same, while pairing, when no name is known yet: nothing is tried again, since the link is for one use and two minutes. */
const PAIR_TROUBLE: Record<PeerClosed["reason"], string> = {
	absent: "Your computer does not answer: it is off, asleep, or Pine is closed. Open Pine on your computer and add this device again.",
	"no-path": "Could not connect to your computer right now. Check your connection, then add this device again at your computer.",
	limits: "The connection service is over its limits for now. Try again later: add this device again at your computer.",
};
const notKnown = (label: string) => `This browser is no longer known to ${label}. Open Pine on ${label} and add this device again.`;
const PAIR_EXPIRED = "This pairing link has expired or was used already. Open Pine on your computer and add this device again.";
const NO_PEER = "This browser cannot reach a paired computer: this version of the web client has no way to it.";

const NO_MACHINE: ServiceState = {
	status: "error",
	kind: "ssh",
	message: "Add the machine whose pine this browser is to use, as user@host or user@host:port. Put this browser's key into ~/.ssh/authorized_keys there first.",
};
/** The same where user@host machines cannot be added (a deployment whose relay is off): only a computer paired by its code can be used. */
const NO_PAIRED: ServiceState = {
	status: "error",
	kind: "ssh",
	message: "Pair this browser with the Pine app on your computer: on your computer, choose Pine > Add a device, and scan the code it shows.",
};

/** What `pine service` there could not do, in words that say what to do. */
function serviceTrouble(host: string, e: ServiceTrouble): string {
	if (/unknown command "service"/.test(e.stderr)) return `The pine on ${host} is too old to be reached this way: it has no "service" command. Update it there with "pine update", then try again.`;
	if (e.exitStatus === 127) return `pine is not installed on ${host}, or not on the PATH of its login shell. ${e.stderr.trim()}`;
	if (e.message === "timeout") return `pine on ${host} is not answering: "pine service" there said nothing within a minute. Look at what it does there with "pine status", or restart it, then try again.`;
	if (e.message === "ended") return e.stderr.trim() || `The command on ${host} ended (exit ${e.exitStatus ?? "unknown"}) without saying why. Run "pine service" there in a terminal to see what it says, then try again.`;
	return `${host} ${e.message}`;
}

/** What the relay's closing means for the machine, in words that say what to check. Code 0: the WebSocket never opened. */
function relayTrouble(host: string, e: RelayClosed): string {
	const { hostname, port } = parseHost(host);
	// A machine of a tailnet, published by Tailscale Funnel: the relay reaches it through TLS, which Funnel only gives on a port it was turned on for.
	if (isFunnel(hostname) && [0, CLOSE.unreachable, CLOSE.tls].includes(e.code)) {
		const funnel = `tailscale funnel --bg --tls-terminated-tcp=${port} tcp://localhost:22`;
		const ports = `${FUNNEL_PORTS.slice(0, -1).join(", ")} or ${FUNNEL_PORTS.at(-1)}`;
		if (e.code === 0) return `The relay did not open a connection to ${hostname}. A machine of a tailnet is reached through Tailscale Funnel, on port ${ports}: check the port, and that Funnel is on there (${funnel}). Then wait a minute and try again.`;
		return `${hostname} did not answer through Tailscale Funnel on port ${port}. Check that the machine is on and that Funnel is on there for that port: ${funnel}.`;
	}
	if (e.code === 0) return `The relay did not open a connection to ${hostname}. It may be down, or it refused: it reaches only machines with a public address, and allows a browser a few connections a minute. Check the address, wait a minute, and try again.`;
	if (e.code === CLOSE.unreachable) return `${hostname} could not be reached on port ${port}. Check that the machine is on, that SSH listens on that port, and that its firewall lets connections in from the internet.`;
	if (e.code === CLOSE.serverNotSsh) return `${hostname} answers on port ${port}, but not with SSH. Check the port.`;
	if (e.code === CLOSE.timeout) return `${hostname} did not answer with SSH on port ${port} within a few seconds. Check that SSH listens on that port, then try again.`;
	if (e.code === CLOSE.notSsh) return "The relay carries only SSH, and refused what this browser sent. Reload the page and try again.";
	return `The connection to ${host} was closed: ${e.message}`;
}

/** How an attempt to connect ended: ready, a trouble that may pass by itself (the network, the relay, a slow pine), one only the owner can fix, or another attempt took its place. */
type Outcome = "ready" | "passing" | "final" | "superseded";

export function webBridge(deps: WebBridgeDeps) {
	const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
	const listeners = new Map<BridgeEvent, Set<(value: unknown) => void>>();
	const emit = (event: BridgeEvent, value: unknown) => listeners.get(event)?.forEach((fn) => fn(value));

	let kept: Kept = { prefs: { ...DEFAULTS }, hosts: [], names: {} };
	let hostKeys: Record<string, string> = {};
	// Whether user@host machines can be added: the deployment's configuration says, and a read that fails leaves them.
	let canAddHost = true;
	// Whether a computer can be paired with: the deployment answered its configuration, so it has the meeting service.
	let canPair = false;
	const noMachine = () => (canAddHost ? NO_MACHINE : NO_PAIRED);
	// Whether the configuration said what the deployment has: an answer or a 404 is kept for the visit; a failed read is not.
	let configKnown = !deps.config;
	let loaded: Promise<void> | undefined;
	const load = () =>
		(loaded ??= (async () => {
			const [stored, keys] = (await Promise.all([deps.store.get("prefs"), deps.store.get("hostKeys"), learnConfig(1)])) as [Partial<Kept> | undefined, Record<string, string> | undefined, void];
			const names = stored?.names && typeof stored.names === "object" ? stored.names : {};
			kept = { prefs: { ...DEFAULTS, ...stored?.prefs }, hosts: Array.isArray(stored?.hosts) ? stored.hosts : [], names, ...(stored?.use ? { use: stored.use } : {}) };
			hostKeys = keys ?? {};
			if (deps.pairLink) state = { status: "starting", pairing: {} };
			else if (!kept.use) state = noMachine();
			else state = { status: "starting", host: kept.use };
			// Not read: the first answer does not wait for more tries, which go on meanwhile.
			if (!configKnown) relearning = learnConfig(CONFIG_TRIES - 1, true).finally(() => (relearning = undefined));
		})());
	/** The configuration; `UNREAD` when it could not be read within a few seconds, or the read failed. */
	const readConfig = async (): Promise<unknown> => {
		if (!deps.config) return null;
		let timer: Parameters<typeof clearTimeout>[0];
		const late = new Promise<typeof UNREAD>((resolve) => (timer = setTimeout(() => resolve(UNREAD), 5000)));
		try {
			return await Promise.race([deps.config(), late]);
		} catch {
			return UNREAD;
		} finally {
			clearTimeout(timer);
		}
	};
	/**
	 * Reads the configuration, up to `tries` times with a wait between (`waitFirst`: before the
	 * first too), until it says what the deployment has. The first screen follows what it says.
	 */
	const learnConfig = async (tries: number, waitFirst = false) => {
		for (let n = 0; n < tries && !configKnown; n++) {
			if (n > 0 || waitFirst) await wait(backoff(n));
			const config = await readConfig();
			if (config === UNREAD) continue;
			configKnown = true;
			canPair = !!config && typeof config === "object" && !Array.isArray(config);
			canAddHost = !(canPair && (config as { relay?: unknown }).relay === false);
			if (state === NO_MACHINE || state === NO_PAIRED) setState(noMachine());
		}
	};
	// The reads under way after the first one failed; a state read waits for them, or makes one more.
	let relearning: Promise<void> | undefined;
	let answered = false;
	/** A configuration not known yet at a later state read is read again (never for the first answer, which `load` read for). */
	const relearn = async () => {
		if (configKnown || !answered) return;
		await (relearning ??= learnConfig(1).finally(() => (relearning = undefined)));
	};
	const save = () => deps.store.set("prefs", kept);
	const saveKeys = () => deps.store.set("hostKeys", hostKeys);
	const prefsOut = (): Prefs => ({ ...kept.prefs, hosts: [...kept.hosts], names: { ...kept.names }, ...(kept.use ? { use: kept.use } : {}) });
	/** What the owner calls a machine: the name kept for it, else for a paired computer "your computer", else for user@host its host's first label. */
	const labelOf = (host: string) => kept.names[host] ?? (isPaired(host) ? YOUR_COMPUTER : parseHost(host).label);
	const opener = (host: string): Pick<ConnectOptions, "open" | "user"> => {
		const { user, hostname, port } = parseHost(host);
		return { open: deps.relay(hostname, port), user };
	};

	// The browser's key: made once, kept in the store as CryptoKeys that WebCrypto will not hand out.
	let pair: Promise<CryptoKeyPair> | undefined;
	const key = () =>
		(pair ??= (async () => {
			const stored = (await deps.store.get("key")) as CryptoKeyPair | undefined;
			if (stored?.privateKey && stored.publicKey) return stored;
			const made = await generateKey();
			await deps.store.set("key", made);
			return made;
		})());
	const keyLine = async () => publicKeyLine((await key()).publicKey, KEY_COMMENT);

	let state: ServiceState = { status: "starting" };
	let connected = false;
	const setState = (next: ServiceState) => {
		state = next;
		emit("service", state);
	};
	const setConnected = (up: boolean) => {
		if (up === connected) return;
		connected = up;
		emit("connection", up);
	};

	const now = () => (deps.now ?? Date.now)();
	// The connection in use: either native two-channel (`pine-access-v2`), an in-flight pairing (`cancel`), or direct SSH (`user@host`).
	let current: { host: string; connection?: Connection; service?: Channel; daemon?: Daemon; native?: NativeAccessClient; events?: AbortController; cancel?: () => void } | undefined;
	// Preserved SSE cursor across reconnects to the same host (cleared on host switch, disconnect, forget, or stop).
	let lastEventHost: string | undefined;
	let lastEventId: number | undefined;
	const clearEventCursor = () => {
		lastEventHost = undefined;
		lastEventId = undefined;
	};
	// An in-flight dial (`connectTo`), so `wake()` can detect a dial that spanned prolonged sleep and replace it.
	let dialing: { host: string; round: number } | undefined;
	let hiddenAt: number | undefined = deps.hidden?.() ? now() : undefined;
	let lastProbeAt = 0;
	let probing: typeof current | undefined;
	let round = 0;
	let nudge: (() => void) | undefined;
	let loops = 0;
	const wakeNudge = () => {
		const fn = nudge;
		nudge = undefined;
		fn?.();
	};
	/** Moves the round on, clears any superseded dial, and wakes any suspended reconnect pause so nothing stays pending. */
	const nextRound = () => {
		const mine = ++round;
		dialing = undefined;
		wakeNudge();
		return mine;
	};
	const letGo = async () => {
		const c = current;
		current = undefined;
		c?.cancel?.();
		c?.events?.abort();
		setConnected(false);
		c?.native?.close();
		await c?.service?.close().catch(() => {});
		await c?.connection?.close().catch(() => {});
	};
	const readyTarget = () => (state.status === "ready" ? current : undefined);
	const apiCall = (held: NonNullable<typeof current> | undefined, method: string, url: string, body?: unknown, ms?: number) =>
		held?.native ? held.native.call(method, url, body, ms) : callDaemon(held?.daemon, method, url, body, ms);
	const fetchMedia = (held: NonNullable<typeof current>, target: string) =>
		held.native ? held.native.media(target) : mediaOf(held.daemon!, target);
	const fetchDownload = (held: NonNullable<typeof current>, url: string, body: unknown) =>
		held.native ? held.native.download(url, body) : downloadOf(held.daemon!, url, body);

	/**
	 * Connects to `host`, runs pine service there and follows its events. `again`: the connection in
	 * use was lost, so the page stays where it is (state "ready", not connected) and is told a
	 * trouble that may pass only when `say`. A trouble only the owner can fix is always told.
	 */
	const connectTo = async (host: string, again?: { say: boolean }): Promise<Outcome> => {
		// An old backoff can end while the owner's new choice is being saved.
		if (kept.use !== host) return "superseded";
		const mine = nextRound();
		const entry = { host, round: mine };
		dialing = entry;
		try {
			return await runConnect(mine, host, again);
		} finally {
			if (dialing === entry) dialing = undefined;
		}
	};

	const runConnect = async (mine: number, host: string, again?: { say: boolean }): Promise<Outcome> => {
		await letGo();
		if (mine !== round) return "superseded";
		const say = !again || again.say;
		const passing = (message: string): Outcome => {
			const hidden = deps.hidden?.() === true;
			if (say && !hidden) setState({ status: "error", kind: "ssh", host, message, passing: true });
			// A first attempt that fails for a reason that may pass (the relay, the network) is tried
			// again like a lost connection, so that the network coming back (`wake`) connects.
			// While hidden, stay in "starting" without flashing an error and pause in reconnect(host, 0) until wake.
			if (!again) void reconnect(host, hidden ? 0 : 1);
			return "passing";
		};
		const final = (next: ServiceState): Outcome => {
			setState(next);
			return "final";
		};
		if (!again) setState({ status: "starting", host });
		const known = hostKeys[host];
		const identity = await key();
		if (mine !== round) return "superseded";

		// Paired computers always connect over native two-channel `pine-access-v2` (zero SSH framing,
		// zero daemon bearer token on the wire). Direct `user@host` machines use SSH below.
		if (isPaired(host)) {
			const label = labelOf(host);
			if (!deps.peerNative) return final({ status: "error", kind: "ssh", host, message: NO_PEER });
			const machineId = host.slice(PAIRED.length);
			const connectNative = deps.connectNative ?? connectNativeAccess;
			let nativeClient: NativeAccessClient;
			try {
				nativeClient = await connectNative({
					open: deps.peerNative(machineId),
					machineId,
					hostFingerprint: known ?? pairedFingerprint(machineId),
					key: identity,
				});
			} catch (e) {
				if (mine !== round) return "superseded";
				if (e instanceof SshRefused && e.reason === "host-key")
					return final({ status: "error", kind: "ssh", host, fingerprint: e.hostFingerprint, changed: true, message: `The host key of ${label} changed: it was ${known ?? "none"}, it is now ${e.hostFingerprint ?? "unknown"}. Someone may stand between this browser and ${label}. Forget it here, then open Pine on ${label} and add this device again.` });
				if (e instanceof SshRefused) return final({ status: "error", kind: "ssh", host, message: notKnown(label) });
				if (e instanceof PeerClosed) return passing(peerTrouble(label, e.reason));
				return passing(`Could not connect to ${label}. ${e instanceof Error ? e.message : String(e)}`);
			}
			if (mine !== round) {
				nativeClient.close();
				return "superseded";
			}
			if (lastEventHost !== host) {
				lastEventHost = host;
				lastEventId = undefined;
			}
			if (deps.hidden?.()) nativeClient.setPaused?.(true);
			const held: NonNullable<typeof current> = (current = { host, native: nativeClient });
			const info = nativeClient.info;
			const started = info.started === true || (typeof info.started === "string" && info.started.length > 0);
			setState({ status: "ready", mode: `on ${label}`, started, home: `${label}:${String(info.home ?? "~/.pine")}`, version: typeof info.version === "string" ? info.version : undefined, from: `paired ${label}`, host, label });
			const events = (held.events = new AbortController());
			const lost = () => {
				if (current === held) void reconnect(host);
			};
			void nativeClient.closed.then(lost);
			nativeClient.events(events.signal, {
				after: lastEventId,
				onLastId: (id) => {
					if (lastEventHost === host) lastEventId = id;
				},
				batch: (b) => emit("events", b),
				connection: setConnected,
				lost: (times) => (times >= STREAM_LOSSES ? (lost(), true) : false),
			});
			return "ready";
		}

		let connection: Connection;
		try {
			// With no key trusted yet, a fingerprint no key has: the core stops at the host key and says which it saw, before the browser's key is offered.
			connection = await deps.connect({ ...opener(host), key: identity, hostFingerprint: known ?? "none" });
		} catch (e) {
			if (mine !== round) return "superseded";
			if (e instanceof SshRefused && e.reason === "host-key" && e.hostFingerprint) {
				const seen = e.hostFingerprint;
				if (known)
					return final({ status: "error", kind: "ssh", host, fingerprint: seen, changed: true, message: `The host key of ${host} changed: it was ${known}, it is now ${seen}. Someone may stand between this browser and the machine, or the machine was set up anew. If you know why, forget the machine and add it again.` });
				return final({ status: "error", kind: "ssh", host, fingerprint: seen, changed: false, message: `This browser does not know ${host} yet. Its host key's fingerprint is ${seen}. If that is what the machine shows (ssh-keygen -lf on its /etc/ssh/ssh_host_*_key.pub), trust it and connect.` });
			}
			if (e instanceof SshRefused && e.reason === "not-authorized") {
				const line = await keyLine();
				if (mine !== round) return "superseded";
				return final({ status: "error", kind: "ssh", host, message: `${host} did not accept this browser's key. Add it as a line of ~/.ssh/authorized_keys of that user there: ${line}` });
			}
			if (e instanceof RelayClosed) return passing(relayTrouble(host, e));
			return passing(`Could not connect to ${host} over SSH. ${e instanceof Error ? e.message : String(e)}`);
		}
		if (mine !== round) {
			void connection.close().catch(() => {});
			return "superseded";
		}
		let dropped = false;
		void connection.closed.then(() => (dropped = true));
		const held: NonNullable<typeof current> = (current = { host, connection });
		const label = labelOf(host);
		try {
			const { said, channel } = await runService(connection, REMOTE_COMMAND, deps.serviceMs);
			if (mine !== round) {
				void channel.close().catch(() => {});
				return "superseded";
			}
			held.service = channel;
			if (said.error) throw new Error(`The pine on ${label} did not start: ${said.error}`);
			const far = loopbackEnd(said.base);
			held.daemon = { connection, host: far.host, port: far.port, token: String(said.token) };
			setState({ status: "ready", mode: `on ${label}`, started: said.started === true, home: `${label}:${String(said.home ?? "~/.pine")}`, version: typeof said.version === "string" ? said.version : undefined, from: `ssh ${host}`, host, label });
			const events = (held.events = new AbortController());
			// Lost: the connection ended, or pine there stopped answering with SSH still up. Either way it is made again.
			const lost = () => {
				if (current === held) void reconnect(host);
			};
			void connection.closed.then(lost);
			followEvents(held.daemon, events.signal, { batch: (b) => emit("events", b), connection: setConnected, lost: (times) => (times >= STREAM_LOSSES ? (lost(), true) : false) });
			return "ready";
		} catch (e) {
			if (mine !== round) return "superseded";
			const cut = dropped;
			await letGo();
			if (mine !== round) return "superseded";
			if (e instanceof ServiceTrouble && e.message === "timeout") return passing(serviceTrouble(host, e));
			// The connection went while pine service was asked: the network, not the machine.
			if (cut) return passing(`The connection to ${host} was lost while pine there was asked to start.`);
			if (e instanceof ServiceTrouble) return final({ status: "error", kind: "ssh", host, message: serviceTrouble(host, e) });
			return final({ status: "error", kind: "failed", host, message: e instanceof Error ? e.message : String(e) });
		}
	};

	// Connecting again: after a loss at once, then after each failure a longer wait (`backoff`),
	// cut short by `wake()`. It ends when connected, at a trouble only the owner can fix, or when
	// anything else connects or lets go (`round` moved on). A newer loop ends the one before.
	// `failed`: attempts that failed already and were told (a first one); then every trouble is told,
	// since the page is not in its conversations.
	const reconnect = async (host: string, failed = 0) => {
		const me = ++loops;
		wakeNudge();
		const pause = async (ms?: number): Promise<boolean> => {
			const before = round;
			let timer: ReturnType<typeof setTimeout> | undefined;
			let resolve!: () => void;
			const nudged = new Promise<void>((r) => (resolve = r));
			nudge = resolve;
			if (ms !== undefined && !deps.wait) timer = setTimeout(resolve, ms);
			await (ms !== undefined && deps.wait ? Promise.race([deps.wait(ms), nudged]) : nudged);
			clearTimeout(timer);
			if (nudge === resolve) nudge = undefined;
			return me === loops && round === before;
		};
		for (let n = failed; ; n++) {
			if (n > 0 && !deps.hidden?.()) {
				if (!(await pause(backoff(n - 1)))) return;
			}
			if (deps.hidden?.()) {
				if (hiddenAt === undefined) hiddenAt = now();
				const before = round;
				await letGo();
				if (me !== loops || round !== before) return;
				while (deps.hidden?.()) {
					if (!(await pause())) return;
				}
				// Fresh quiet tries after waking from sleep, unless an error is already shown.
				if (state.status !== "error") n = failed;
			}
			const outcome = await connectTo(host, { say: failed > 0 || n >= QUIET_TRIES - 1 });
			if (outcome !== "passing" || me !== loops) return;
		}
	};

	/** Lets go of the machine in use: nothing connects to it again until the owner chooses one. Its place in the list and its host key stay. */
	const leave = async () => {
		const { use: _gone, ...rest } = kept;
		kept = rest;
		clearEventCursor();
		const mine = nextRound();
		await letGo();
		if (mine === round) setState(noMachine());
	};

	/**
	 * Pairs with the computer a pairing link names: a pairing session that expects exactly the host
	 * key the link names (the core refuses any other before the browser's key is offered), the
	 * pairing request, and the owner's answer at that computer. Only a yes keeps anything: the
	 * computer under the name it gave, made the machine in use, and the link's fingerprint as its host key for that
	 * machine alone, unless one is kept for it already. Then it is connected to as a paired browser.
	 */
	const pairWith = async (link: PairLink) => {
		const mine = nextRound();
		await letGo();
		if (mine !== round) return;
		const host = `${PAIRED}${link.id}`;
		const name = deviceName(deps.userAgent ?? "");
		const stop = (message: string) => mine === round && setState({ status: "error", kind: "ssh", message });
		setState({ status: "starting", pairing: { name } });
		const peerNative = deps.peerNative;
		if (!peerNative) return stop(`Could not reach your computer to pair with it. ${NO_PEER}`);
		const identity = await key();
		if (mine !== round) return;
		const ac = new AbortController();
		const held = (current = { host, cancel: () => ac.abort() });
		const runPair = deps.pairNative ?? pairNativeAccess;
		const attempt = () =>
			runPair({
				open: peerNative(link.id),
				machineId: link.id,
				hostFingerprint: pairedFingerprint(link.id),
				secret: link.code,
				name,
				key: identity,
				signal: ac.signal,
				onCode: (code, computer) => mine === round && setState({ status: "starting", pairing: { code, name, ...(computer ? { computer } : {}) } }),
			});
		let answer: PairAnswer;
		try {
			try {
				answer = await attempt();
			} catch (e) {
				// If the peer channel closed before `hello` arrived, the one-time code was never sent: retry once.
				if (!(e instanceof PairDroppedBeforeHello) || mine !== round) throw e;
				answer = await attempt();
			}
		} catch (e) {
			if (e instanceof SshRefused && e.reason === "host-key") return stop("The computer that answered is not the one this pairing link names: nothing was trusted. Open Pine on your computer and add this device again.");
			if (e instanceof SshRefused) return stop(PAIR_EXPIRED);
			if (e instanceof PeerClosed) return stop(PAIR_TROUBLE[e.reason]);
			return stop(`Could not reach your computer to pair with it. ${e instanceof Error ? e.message : String(e)}`);
		} finally {
			if (current === held) void letGo();
		}
		if (mine !== round) return;
		if (!answer.ok) return stop(answer.reason === "refused" ? "Your computer refused this browser: nothing was kept. To pair it after all, open Pine on your computer and add this device again." : PAIR_EXPIRED);
		if (!kept.hosts.includes(host) && kept.hosts.length >= MAX_HOSTS) return stop(`There are ${MAX_HOSTS} machines already: forget one first, then add this device again at your computer.`);
		kept = { ...kept, hosts: kept.hosts.includes(host) ? kept.hosts : [...kept.hosts, host], names: { ...kept.names, [host]: answer.name }, use: host };
		hostKeys[host] ??= pairedFingerprint(link.id);
		try {
			await Promise.all([save(), saveKeys()]);
		} catch (error) {
			return stop(`This browser could not save the pairing. ${error instanceof Error ? error.message : String(error)}`);
		}
		if (mine === round) void connectTo(host);
	};

	let started = false;
	const bridge = {
		on(event: BridgeEvent, fn: (value: unknown) => void) {
			let set = listeners.get(event);
			if (!set) listeners.set(event, (set = new Set()));
			set.add(fn);
		},
		async state(): Promise<AppState> {
			await load();
			await relearn();
			answered = true;
			return { state, connected, home: state.status === "ready" ? state.home : undefined, prefs: prefsOut(), platform: "web", focused: true, updates: false, versions: { app: deps.version, electron: "none" }, local: false, canAddHost, canPair, ...(canPair && deps.openApp ? { canOpenApp: true } : {}), ...(deps.serviceHost ? { serviceHost: deps.serviceHost } : {}), ...(deps.shareSupport ? { share: deps.shareSupport } : {}) };
		},
		/** The page has started: it is told the state as it is now, and the pairing link is paired with, or else the machine in use connected to (once). */
		async ready() {
			await load();
			emit("service", state);
			if (started) return;
			started = true;
			const link = deps.pairLink;
			const conv = deps.conversationLink;
			if (link) {
				const mine = round;
				void (deps.choose ? deps.choose(link) : Promise.resolve()).then(() => {
					if (mine === round) return pairWith(link);
				});
			} else if (conv) {
				const hasMachine = Boolean(kept.use || kept.hosts.length);
				const openInBrowser = () => {
					emit("menu", `conversation:${encodeURIComponent(conv.agent)}/${encodeURIComponent(conv.session)}`);
					if (kept.use) void (deps.hidden?.() ? reconnect(kept.use, 0) : connectTo(kept.use));
				};
				if (deps.chooseConversation) void deps.chooseConversation(conv, hasMachine).then(openInBrowser);
				else openInBrowser();
			} else if (kept.use) void (deps.hidden?.() ? reconnect(kept.use, 0) : connectTo(kept.use));
		},
		async retry() {
			await load();
			if (!kept.use) return setState(noMachine());
			const host = kept.use;
			const inPlace = ((state.status === "ready" && !connected) || (state.status === "error" && state.passing === true)) && state.host === host;
			if (inPlace) {
				const say = state.status === "error";
				void connectTo(host, { say }).then((outcome) => {
					if (outcome === "passing" && kept.use === host) void reconnect(host, say ? 1 : 1);
				});
			} else {
				void connectTo(host);
			}
		},
		async call(method: string, url: string, body?: unknown) {
			return apiCall(readyTarget(), method, url, body);
		},
		/** Checked as main.ts checks the owner's change; the machines change by their own methods only. */
		async prefs(change: Record<string, unknown>) {
			await load();
			const flag = (k: "notify" | "updates" | "keepRunning" | "worktreeByDefault" | "hoverPreviews") => (typeof change[k] === "boolean" ? (change[k] as boolean) : kept.prefs[k]);
			const sidebarLayout = change.sidebarLayout === "curved" || change.sidebarLayout === "tree" || change.sidebarLayout === "flush" ? change.sidebarLayout : kept.prefs.sidebarLayout;
			const openLinks = change.openLinks === "pine" || change.openLinks === "browser" ? change.openLinks : kept.prefs.openLinks;
			const next: PagePrefs = { notify: flag("notify"), updates: flag("updates"), keepRunning: flag("keepRunning"), worktreeByDefault: flag("worktreeByDefault"), sidebarLayout, hoverPreviews: flag("hoverPreviews"), openLinks };
			const look = "look" in change ? cleanLook(change.look) : kept.prefs.look;
			if (look) next.look = look;
			const storage = "storage" in change ? cleanStorage(change.storage) : kept.prefs.storage;
			if (storage) next.storage = storage;
			kept = { ...kept, prefs: next };
			await save();
			return prefsOut();
		},
		async use(host?: string) {
			await load();
			if (!host) throw new Error("This browser has no pine of its own: choose one of your machines.");
			if (!kept.hosts.includes(host)) throw new Error(`${host} is not one of your machines: add it first.`);
			kept = { ...kept, use: host };
			const mine = round;
			await save();
			if (mine === round && kept.use === host) void connectTo(host);
		},
		/** A user@host machine; a paired computer is added by its pairing link only. */
		async addHost(host: string) {
			await load();
			if (!canAddHost) throw new Error("This address reaches no user@host machines: pair a computer instead, from Settings > Pair in the Pine app on it.");
			parseHost(host);
			if (!kept.hosts.includes(host)) {
				if (kept.hosts.length >= MAX_HOSTS) throw new Error(`There are ${MAX_HOSTS} machines already: forget one first.`);
				kept = { ...kept, hosts: [...kept.hosts, host] };
				await save();
			}
			return prefsOut();
		},
		/** A machine forgotten takes its name and its host key along, and its connection when it is the one in use. */
		async forgetHost(host: string) {
			await load();
			const { [host]: _name, ...names } = kept.names;
			kept = { ...kept, hosts: kept.hosts.filter((h) => h !== host), names };
			delete hostKeys[host];
			if (lastEventHost === host) clearEventCursor();
			if (kept.use === host) await leave();
			await Promise.all([save(), saveKeys()]);
			return prefsOut();
		},
		/** The name the owner sees for a machine of the list, as text: no control characters, at most 60 characters. */
		async renameHost(host: string, name: string) {
			await load();
			if (!kept.hosts.includes(host)) throw new Error(`${host.slice(0, 80)} is not one of your machines: nothing was renamed.`);
			const clean = cleanName(name);
			if (!clean) throw new Error("A machine's name needs at least one letter: nothing was renamed.");
			kept = { ...kept, names: { ...kept.names, [host]: clean } };
			await save();
			return prefsOut();
		},
		/** Back to the machines: the one in use is let go of, and kept with its host key for the next time. */
		async disconnect() {
			await load();
			if (kept.use || (state.status === "starting" && state.pairing)) {
				await leave();
				await save();
			}
			return prefsOut();
		},
		/** The owner's yes to exactly the fingerprint the page was shown for that host; never to a key that changed. */
		async trustHostKey(host: string, fingerprint: string) {
			const s = state;
			// A paired computer's key comes from its pairing link alone, never from a press here.
			if (isPaired(host) || kept.use !== host || s.status !== "error" || s.host !== host || s.fingerprint !== fingerprint || s.changed !== false) throw new Error(`That is not the key ${host} showed: nothing was trusted.`);
			hostKeys[host] = fingerprint;
			const mine = round;
			await saveKeys();
			if (mine === round && kept.use === host) void connectTo(host);
		},
		/** One of the daemon's pictures, videos or sounds, as bytes the page makes its own object URL of. */
		async media(target: string) {
			const checked = mediaTarget(target);
			const held = readyTarget();
			if (!held?.daemon && !held?.native) throw new Error("not found: pine is not connected. Wait until it is, or choose a machine in Settings > Environments.");
			return fetchMedia(held, checked);
		},
		/** The Pine app on this computer is asked to add this browser: it opens a pairing and sends its link here. */
		async openApp() {
			if (!deps.openApp) throw new Error("Open Pine on your computer and choose Pine > Add a device.");
			deps.openApp();
		},
		async open(url: string) {
			const href = webAddress(url);
			if (!deps.open) throw new Error("This browser cannot open another tab: copy the address and open it yourself.");
			deps.open(href);
		},
		/** What the page saves goes to the browser's downloads: the page is told the name it was given. */
		async saveText(name: string, text: string) {
			const named = fileName(name);
			if (!deps.save) throw new Error("This browser cannot save a file: copy the text instead.");
			deps.save(named, text);
			return named;
		},
		/** Streams a raw file or ZIP archive from an allowed daemon download endpoint straight into the browser's downloads. */
		async download(url: string, body: unknown, suggestedName?: string) {
			if (!isDownloadPath(url)) throw new Error("not a download endpoint");
			const held = readyTarget();
			if (!held?.daemon && !held?.native) throw new Error("pine is not connected. Wait until it is, or choose a machine in Settings > Environments.");
			if (!deps.saveBytes) throw new Error("This browser cannot download files.");
			try {
				const res = await fetchDownload(held, url, body);
				const named = dispositionName(res.disposition) ?? cleanDownloadName(suggestedName);
				deps.saveBytes(named, res.bytes, res.type);
				return named;
			} catch (e) {
				const err = e as Error & { status?: number };
				if (err?.status !== 404 || err.message !== "not found") throw e;
				// Older remote daemons predate /view/download and /home/download: fall back for single media or text files.
				const rec = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
				const agentMatch = /^\/agents\/([^/]+)\/view\/download$/.exec(url);
				let mediaUrl: string | undefined;
				let fileUrl: string | undefined;
				let singlePath: string | undefined;
				if (agentMatch) {
					const paths = Array.isArray(rec.paths) ? rec.paths.filter((p): p is string => typeof p === "string" && p.length > 0) : [];
					if (paths.length === 1) {
						singlePath = paths[0];
						const session = typeof rec.session === "string" && rec.session ? rec.session : "main";
						const qs = `path=${encodeURIComponent(singlePath)}&session=${encodeURIComponent(session)}`;
						mediaUrl = `/agents/${agentMatch[1]}/image?${qs}`;
						fileUrl = `/agents/${agentMatch[1]}/view/file?${qs}&max=2000000`;
					}
				} else if (url === "/home/download" && typeof rec.path === "string" && rec.path) {
					singlePath = rec.path;
					const qs = `path=${encodeURIComponent(singlePath)}`;
					mediaUrl = `/home/media?${qs}`;
					fileUrl = `/home/file?${qs}&max=2000000`;
				}
				if (singlePath && mediaUrl && fileUrl) {
					const named = cleanDownloadName(singlePath);
					const media = await fetchMedia(held, mediaUrl).catch(() => undefined);
					if (media) {
						deps.saveBytes(named, media.bytes, media.type);
						return named;
					}
					const textRes = await apiCall(held, "GET", fileUrl);
					if (textRes.ok && textRes.data) {
						if (textRes.data.secret) throw new Error(`${singlePath} holds secrets and is not downloaded`);
						if (!textRes.data.binary && !textRes.data.truncated && typeof textRes.data.text === "string") {
							deps.saveBytes(named, new TextEncoder().encode(textRes.data.text), "application/octet-stream");
							return named;
						}
					}
				}
				throw new Error("The remote pine daemon is older and does not support this download yet. Update pine on that machine (`pine update`) and reconnect.");
			}
		},
		/** Hands validated text, checked http(s) URL, files, or a daemon download to the browser's native Web Share API. */
		async share(raw: OutgoingShare): Promise<ShareOutcome> {
			if (!deps.shareNative) throw new Error("Native share is not available in this browser.");
			const payload = validateSharePayload(raw);
			const files: OutgoingShareFile[] = payload.files ? [...payload.files] : [];
			if (payload.download) {
				if (!deps.shareSupport?.files) throw new Error("This browser does not support sharing files.");
				const held = readyTarget();
				if (!held?.daemon && !held?.native) throw new Error("pine is not connected. Wait until it is, or choose a machine in Settings > Environments.");
				const res = await fetchDownload(held, payload.download.url, payload.download.body);
				if (res.bytes.byteLength > MAX_SHARE_TOTAL_BYTES) throw new Error("Shared file exceeds the 50 MB limit.");
				const named = dispositionName(res.disposition) ?? cleanShareFileName(payload.download.name);
				files.push({ name: named, mime: payload.download.mime || res.type || "application/octet-stream", data: res.bytes });
			}
			if (files.length && !deps.shareSupport?.files) throw new Error("This browser does not support sharing files.");
			return deps.shareNative({
				...(payload.title ? { title: payload.title } : {}),
				...(payload.text ? { text: payload.text } : {}),
				...(payload.url ? { url: payload.url } : {}),
				...(files.length ? { files } : {}),
			});
		},
		deviceKey: () => keyLine(),
		copyKey: async () => deps.clipboard(await keyLine()),
		shareKey: async () => {
			const line = await keyLine();
			return deps.share ? deps.share("This browser's SSH key", line) : deps.clipboard(line);
		},
		guestSharePost: async () => {
			throw new Error("Guest posting is only available in a shared conversation.");
		},
		guestShareUpload: async () => {
			throw new Error("Guest media uploads are only available in a shared conversation.");
		},
		guestShareAsk: async () => {
			throw new Error("Asking a room agent is only available in a shared conversation.");
		},
		guestShareTyping: async () => undefined,
		guestShareSeen: async () => undefined,
		guestShareCanvasList: async () => ({ state: { open: false, items: [] }, cursors: [] }),
		guestShareCanvasGet: async () => {
			throw new Error("Canvas is only available in a shared conversation.");
		},
		guestShareCanvasAsset: async () => {
			throw new Error("Canvas is only available in a shared conversation.");
		},
		guestShareCanvasPatch: async () => {
			throw new Error("Canvas is only available in a shared conversation.");
		},
		guestShareCanvasWrite: async () => {
			throw new Error("Canvas is only available in a shared conversation.");
		},
		guestShareCanvasSend: async () => {
			throw new Error("Canvas is only available in a shared conversation.");
		},
		guestShareCanvasErrors: async () => undefined,
		guestShareDesignGet: async () => ({ snapshot: null, cursors: [] }),
		guestShareDesignPin: async () => {
			throw new Error("Design pins are only available in a shared design.");
		},
		guestShareBoardRead: async () => {
			throw new Error("Shared boards are only available in a shared link.");
		},
		guestShareBoardPost: async () => {
			throw new Error("Shared boards are only available in a shared link.");
		},
		guestShareBoardAnswer: async () => {
			throw new Error("Shared boards are only available in a shared link.");
		},
		guestShareBoardArtifact: async () => {
			throw new Error("Shared board artifacts are only available in a shared link.");
		},
		guestShareCursor: async () => undefined,
		/**
		 * The network is back, the window regained focus, or visibility changed:
		 * - When hidden, record when hiding started and wake reconnect loops so they park.
		 * - When visible, replace an in-flight dial that spanned prolonged sleep, probe live
		 *   connections for half-open sockets, and nudge any waiting backoff loop.
		 */
		wake() {
			if (deps.hidden?.()) {
				if (hiddenAt === undefined) hiddenAt = now();
				current?.native?.setPaused?.(true);
				wakeNudge();
				return;
			}
			current?.native?.setPaused?.(false);
			const t = now();
			const fromSleep = hiddenAt !== undefined;
			const sleptMs = fromSleep ? t - hiddenAt! : 0;
			hiddenAt = undefined;
			if (dialing && fromSleep && sleptMs >= (deps.staleDialMs ?? STALE_DIAL_MS)) {
				const host = dialing.host;
				void reconnect(host, 0);
				return;
			}
			const held = current;
			const probeCooldownMs = deps.probeCooldownMs ?? PROBE_COOLDOWN_MS;
			if ((held?.daemon || held?.native) && probing !== held && (fromSleep || !connected || t - lastProbeAt >= probeCooldownMs)) {
				probing = held;
				lastProbeAt = t;
				const probe = held.native
					? held.native.probe(deps.probeMs ?? PROBE_MS)
					: callDaemon(held.daemon, "GET", "/health", undefined, deps.probeMs ?? PROBE_MS).then((res) => res.status !== 0);
				void probe
					.then((ok) => {
						if (current === held && !ok) void reconnect(held.host);
					})
					.finally(() => {
						if (probing === held) probing = undefined;
					});
			}
			wakeNudge();
		},
		/** Lets go of the connection (the tests; a closed tab ends it anyway). */
		stop() {
			clearEventCursor();
			nextRound();
			void letGo();
		},
	};
	return bridge;
}
