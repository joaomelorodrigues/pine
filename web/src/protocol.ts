// What the page in its iframe may ask of the web bridge at the top, and how. This is the whole
// list: a method that is not here is refused, and each one's arguments are checked here before
// the bridge sees them, as desktop/electron/main.ts checks what comes through its IPC.
import { isShareUrl, MAX_SHARE_FILES, MAX_SHARE_TEXT_CHARS, MAX_SHARE_TITLE_CHARS } from "../../desktop/electron/share.ts";

/** The most media the bridge hands over at once, and the page keeps in its object URL cache. */
export const MEDIA_MAX = 256 * 1024 * 1024;

/** A machine as the page names it: user@host, user@host:port or paired:<machine id> (`host.ts` reads it). */
const host = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 300;
const none = (args: unknown[]) => args.length === 0;
/** A host key's fingerprint as OpenSSH prints it: SHA256 and 43 characters of unpadded base64. */
export const FINGERPRINT = /^SHA256:[A-Za-z0-9+/]{43}$/;

/**
 * A path on the daemon that is written into a request line of HTTP/1.1 (tunnel.ts) as it is: a
 * space, a control character or a fragment would add headers or a second request with the token,
 * which the desktop's fetch would have encoded.
 */
export const daemonPath = (p: string) => p.startsWith("/") && !p.startsWith("//") && !/[\s\0-\x1f\x7f#]/.test(p);

/** Each method the bridge answers, and whether a list of arguments is one it takes. */
export const METHODS = {
	state: none,
	ready: none,
	retry: none,
	/** One call of the control API: a path on the daemon (`daemonPath`), never an address. */
	call: (args: unknown[]) =>
		args.length >= 2 && args.length <= 3 && (args[0] === "GET" || args[0] === "POST") && typeof args[1] === "string" && args[1].length <= 4096 && daemonPath(args[1]),
	prefs: (args: unknown[]) => args.length === 1 && typeof args[0] === "object" && args[0] !== null && !Array.isArray(args[0]),
	use: (args: unknown[]) => args.length === 0 || (args.length === 1 && (args[0] === undefined || host(args[0]))),
	addHost: (args: unknown[]) => args.length === 1 && host(args[0]),
	forgetHost: (args: unknown[]) => args.length === 1 && host(args[0]),
	/** A machine of the list and the name the owner gives it; the bridge cleans and cuts the name. */
	renameHost: (args: unknown[]) => args.length === 2 && host(args[0]) && typeof args[1] === "string" && args[1].length <= 200,
	/** Back to the machines: the one in use is let go of, and kept. */
	disconnect: none,
	trustHostKey: (args: unknown[]) => args.length === 2 && host(args[0]) && typeof args[1] === "string" && FINGERPRINT.test(args[1]),
	/** The browser's public key, as a line of authorized_keys. */
	deviceKey: none,
	/** The public key onto the clipboard, or into the system's share sheet: the top does it, since the frame may not. */
	copyKey: none,
	shareKey: none,
	/** One of the daemon's pictures, videos or sounds by its path and query; the bridge checks it against the desktop's `MEDIA`. */
	media: (args: unknown[]) => args.length === 1 && typeof args[0] === "string" && args[0].length <= 4096,
	/** An address to open in a new tab; the bridge opens only http(s). */
	open: (args: unknown[]) => args.length === 1 && typeof args[0] === "string" && args[0].length <= 8192,
	/** `pine://pair`, opened by the top document: the Pine app on this computer adds this browser. Nothing else. */
	openApp: none,
	/** A file's name and its text, saved by the browser as a download. */
	saveText: (args: unknown[]) => args.length === 2 && typeof args[0] === "string" && args[0].length <= 1000 && typeof args[1] === "string" && args[1].length <= 64 * 1024 * 1024,
	/** A raw file or ZIP archive from an allowed daemon download endpoint, saved by the browser as a download. */
	download: (args: unknown[]) =>
		args.length >= 2 &&
		args.length <= 3 &&
		typeof args[0] === "string" &&
		args[0].length <= 4096 &&
		daemonPath(args[0]) &&
		typeof args[1] === "object" &&
		args[1] !== null &&
		!Array.isArray(args[1]) &&
		(args[2] === undefined || (typeof args[2] === "string" && args[2].length <= 1000)),
	/** Text, checked http(s) URL, files, or an allowed daemon download handed to the browser's Web Share API. */
	share: (args: unknown[]) => {
		if (args.length !== 1 || typeof args[0] !== "object" || args[0] === null || Array.isArray(args[0])) return false;
		const r = args[0] as Record<string, unknown>;
		if (r.filePaths !== undefined) return false;
		if (r.title !== undefined && (typeof r.title !== "string" || r.title.length > MAX_SHARE_TITLE_CHARS)) return false;
		if (r.text !== undefined && (typeof r.text !== "string" || r.text.length > MAX_SHARE_TEXT_CHARS)) return false;
		if (r.url !== undefined && !isShareUrl(r.url)) return false;
		if (r.files !== undefined && (!Array.isArray(r.files) || r.files.length > MAX_SHARE_FILES)) return false;
		if (r.download !== undefined) {
			if (typeof r.download !== "object" || r.download === null || Array.isArray(r.download)) return false;
			const d = r.download as Record<string, unknown>;
			if (typeof d.url !== "string" || d.url.length > 4096 || !daemonPath(d.url)) return false;
		}
		return true;
	},
	/** Post a guest chat message (with optional uploaded `share:<file>` refs) to a `role === "chat"` shared conversation (`share.post`). */
	guestSharePost: (args: unknown[]) => {
		if (args.length < 1 || args.length > 3 || typeof args[0] !== "string" || args[0].length > 8192) return false;
		if (args[1] !== undefined && (typeof args[1] !== "string" || args[1].length > 60)) return false;
		const media = args[2];
		if (media !== undefined) {
			if (
				!Array.isArray(media) ||
				media.length > 4 ||
				!media.every((m) => typeof m === "string" && /^share:[A-Za-z0-9_-]{8,64}\.[a-z0-9]{2,5}$/.test(m))
			) {
				return false;
			}
		}
		return args[0].trim().length > 0 || (Array.isArray(media) && media.length > 0);
	},
	/** Upload a base64 media attachment (<= 30 MB raw) to a `role === "chat"` shared conversation (`share.upload_media`). */
	guestShareUpload: (args: unknown[]) =>
		args.length === 1 && typeof args[0] === "string" && args[0].length > 0 && args[0].length <= 42_000_000,
	/** Ask a room agent in a `role === "chat"` shared conversation (`share.ask`, sandboxed on the agent's Pine). */
	guestShareAsk: (args: unknown[]) =>
		args.length >= 2 &&
		args.length <= 4 &&
		typeof args[0] === "string" &&
		args[0].trim().length > 0 &&
		args[0].length <= 64 &&
		typeof args[1] === "string" &&
		args[1].trim().length > 0 &&
		args[1].length <= 8192 &&
		(args[2] === undefined || (typeof args[2] === "string" && args[2].length <= 60)) &&
		(args[3] === undefined || (typeof args[3] === "string" && args[3].length <= 64)),
	/** Ephemeral typing indicator in a `role === "chat"` shared conversation. */
	guestShareTyping: (args: unknown[]) =>
		args.length >= 1 &&
		args.length <= 2 &&
		typeof args[0] === "boolean" &&
		(args[1] === undefined || (typeof args[1] === "string" && args[1].length <= 60)),
	/** Ephemeral read receipt (`taskId`) in a `role === "chat"` shared conversation. */
	guestShareSeen: (args: unknown[]) =>
		args.length >= 1 &&
		args.length <= 2 &&
		typeof args[0] === "number" &&
		Number.isFinite(args[0]) &&
		args[0] > 0 &&
		(args[1] === undefined || (typeof args[1] === "string" && args[1].length <= 60)),
	guestShareCanvasList: (args: unknown[]) => args.length === 0,
	guestShareCanvasGet: (args: unknown[]) => args.length === 1 && typeof args[0] === "string" && args[0].length > 0 && args[0].length <= 64,
	guestShareCanvasAsset: (args: unknown[]) =>
		args.length === 2 &&
		typeof args[0] === "string" &&
		args[0].length > 0 &&
		args[0].length <= 64 &&
		typeof args[1] === "string" &&
		args[1].length > 0 &&
		args[1].length <= 512,
	guestShareCanvasPatch: (args: unknown[]) =>
		args.length >= 2 &&
		args.length <= 3 &&
		typeof args[0] === "string" &&
		Array.isArray(args[1]) &&
		(args[2] === undefined || (typeof args[2] === "string" && args[2].length <= 60)),
	guestShareCanvasWrite: (args: unknown[]) => args.length === 1 && Boolean(args[0]) && typeof args[0] === "object" && !Array.isArray(args[0]),
	guestShareCanvasSend: (args: unknown[]) => args.length === 1 && Boolean(args[0]) && typeof args[0] === "object" && !Array.isArray(args[0]),
	guestShareCanvasErrors: (args: unknown[]) =>
		args.length >= 3 &&
		args.length <= 4 &&
		typeof args[0] === "string" &&
		typeof args[1] === "number" &&
		Array.isArray(args[2]) &&
		(args[3] === undefined || typeof args[3] === "string"),
	guestShareDesignGet: (args: unknown[]) => args.length === 0,
	guestShareDesignPin: (args: unknown[]) => args.length === 1 && Boolean(args[0]) && typeof args[0] === "object" && !Array.isArray(args[0]),
	guestShareBoardRead: (args: unknown[]) =>
		args.length <= 1 && (args[0] === undefined || (Boolean(args[0]) && typeof args[0] === "object" && !Array.isArray(args[0]))),
	guestShareBoardPost: (args: unknown[]) => args.length === 1 && Boolean(args[0]) && typeof args[0] === "object" && !Array.isArray(args[0]),
	guestShareBoardAnswer: (args: unknown[]) =>
		args.length >= 2 &&
		args.length <= 3 &&
		typeof args[0] === "number" &&
		typeof args[1] === "string" &&
		(args[2] === undefined || typeof args[2] === "boolean"),
	guestShareBoardArtifact: (args: unknown[]) =>
		args.length >= 1 &&
		args.length <= 2 &&
		typeof args[0] === "string" &&
		args[0].length > 0 &&
		args[0].length <= 128 &&
		(args[1] === undefined || typeof args[1] === "boolean"),
	guestShareCursor: (args: unknown[]) => args.length === 1 && Boolean(args[0]) && typeof args[0] === "object" && !Array.isArray(args[0]),
} satisfies Record<string, (args: unknown[]) => boolean>;

export type Method = keyof typeof METHODS;

/** Whether a name is one of the list's own, and not something every object has (`constructor`, `toString`). */
export const isMethod = (name: unknown): name is Method => typeof name === "string" && Object.hasOwn(METHODS, name);

/** What the bridge tells the page without being asked. */
export const EVENTS = ["service", "events", "connection", "focus", "guestShare", "menu"] as const;
export type BridgeEvent = (typeof EVENTS)[number];

/** A window a message is posted to: the page's iframe, or its parent. */
export type Target = { postMessage(data: unknown, targetOrigin: string, transfer?: Transferable[]): void };
/** A window whose messages are heard, with the window each came from. */
export type MessageSource = { addEventListener(type: "message", fn: (event: { data: unknown; source: unknown }) => void): void };

/** The page asks. */
export type Ask = { pine: "call"; id: number; method: Method; args: unknown[] };
/** The bridge answers one ask, with a value or an error's message. */
export type Reply = { pine: "reply"; id: number; value?: unknown; error?: string };
/** The bridge tells. */
export type Tell = { pine: "event"; event: BridgeEvent; value: unknown };
