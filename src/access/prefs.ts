// Pure Remote Access preferences, address parsers, and constants shared between the daemon
// (`src/access/*`) and the Electron thin client (`desktop/electron/main.ts`).
// Zero native or mDNS dependencies so bundling this into Electron never pulls in `node-datachannel`
// or `bonjour-service`.

/** The name of the file in the data folder: one name for each form, so that one is never read as the other. */
export const ACCESS_FILE = { plain: "access.json", sealed: "access.bin" };

/**
 * The owner's choices, kept in the app's preferences. No `service`: the official one.
 */
export interface AccessPrefs {
	enabled: boolean;
	/** Announced on the local network while remote access is on, so that a phone finds it (ADR 0005). Left out: on. */
	visible?: boolean;
	service?: string;
	openAtLogin: boolean;
	/**
	 * "Test services": `pine://pair` from a preview of pine's web client (`testServiceOf`) may ask to
	 * pair at that preview's service, once the owner confirmed it. For contributors. Left out: off.
	 */
	testServices?: boolean;
}

/**
 * A change the page asks for. `service`: an address, or empty for the official one.
 */
export interface AccessChange {
	enabled?: boolean;
	/** On: also ends a suspension after too many refusals. */
	visible?: boolean;
	service?: string;
	openAtLogin?: boolean;
	/** Turns "Test services" on or off. Off also drops a test pairing asked or under way. */
	testServices?: boolean;
}

/** The longest address taken. */
const ADDRESS_LENGTH = 200;

/** A meeting service's address as the owner wrote it, checked: `http(s)`, a host, no name or password. Its origin. */
export function serviceAddress(value: string): string {
	const text = value.trim();
	let url: URL;
	try {
		if (text.length > ADDRESS_LENGTH) throw new Error("too long");
		url = new URL(text);
	} catch {
		throw new Error("Write the address of the service as it opens in a browser, starting with https://");
	}
	if ((url.protocol !== "https:" && url.protocol !== "http:") || !url.hostname || url.username || url.password) throw new Error("Write the address of the service as it opens in a browser, starting with https://");
	return url.origin;
}

/** The preferences as prefs.json keeps them: what is not one of them is left out. Off by default. */
export function readAccessPrefs(raw: unknown): AccessPrefs {
	const said = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	let service: string | undefined;
	try {
		service = typeof said.service === "string" && said.service ? serviceAddress(said.service) : undefined;
	} catch {
		// an address that is not one is not used
	}
	return { enabled: said.enabled === true, ...(said.visible === false ? { visible: false } : {}), service, openAtLogin: said.openAtLogin === true, ...(said.testServices === true ? { testServices: true } : {}) };
}

/** Sanitizes an untrusted JSON body or IPC payload into an `AccessChange`. */
export function parseAccessChange(raw: unknown): AccessChange {
	const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const change: AccessChange = {};
	if (typeof o.enabled === "boolean") change.enabled = o.enabled;
	if (typeof o.visible === "boolean") change.visible = o.visible;
	if (typeof o.service === "string") change.service = o.service.slice(0, 400);
	if (typeof o.openAtLogin === "boolean") change.openAtLogin = o.openAtLogin;
	if (typeof o.testServices === "boolean") change.testServices = o.testServices;
	return change;
}

/**
 * Whether an address the system handed the app is `pine://pair`, the web client's "Open Pine on this
 * computer": exactly that, with or without a slash, and with the address of the web client that asked
 * as its one parameter (`?service=`). Anything else under `pine:` (the mobile app's
 * `pine://pair?service=...&id=...&code=...` among them) is not the desktop app's, and is ignored.
 */
export function isPairAddress(url: string): boolean {
	return pairAddress(url) !== undefined;
}

/**
 * `pine://pair` as the web client opens it, read: none when it is not one; with `service`, the
 * address of the web client that asked (`pine://pair?service=<percent-encoded origin>`, its one
 * parameter), as it was written. Whether that address is used is browser access's to decide
 * (`AccessControl.testPairing`): only with Test services on, and only for a test service.
 */
export function pairAddress(url: string): { service?: string } | undefined {
	const m = /^pine:\/\/pair\/?(?:\?service=([^&#=]+))?$/i.exec(url.trim());
	if (!m) return undefined;
	if (m[1] === undefined) return {};
	try {
		return { service: decodeURIComponent(m[1]).slice(0, 200) };
	} catch {
		return {};
	}
}

export type PeerPath = "lan" | "ipv4" | "ipv6" | "relay";

/**
 * What the owner is asked about: the device's name as plain text, the four digits its screen shows,
 * and how it came: with a pairing's code (`code`), or from the network without one (`nearby`).
 */
export interface PairingRequest {
	/** Which question this is: the owner's answer names it, so that it never goes to another one. */
	id: string;
	name: string;
	code: string;
	kind?: "code" | "nearby";
}

/** A paired device as the page shows it. `connected`: it is connected now, by this kind of path (unknown while the path is being chosen). */
export interface AccessDevice {
	id: string;
	name: string;
	paired: string;
	seen?: string;
	connected?: { path?: PeerPath };
}

/**
 * Why browser access cannot be on: `keychain`, the system's keychain cannot encrypt the host key
 * here; `address`, no service address is known; `replaced`, another copy of this computer's key waits
 * at the service; `failed`, the host could not start (`message` says why).
 */
export interface AccessProblem {
	kind: "keychain" | "address" | "replaced" | "failed";
	message: string;
}

/** What the page reads: the contract's state, and `problem` when there is one. */
export interface AccessState {
	enabled: boolean;
	/** "Visible on this network": announced there while remote access is on, and codeless requests let in. */
	visible: boolean;
	/** Visibility is suspended after too many refusals, until then (an ISO date). */
	paused?: string;
	/** The address in use: the owner's, or the official one (empty while there is none). */
	service: string;
	/** This computer's machine id while the access host is running (used for daemon push binding). */
	machineId?: string;
	openAtLogin: boolean;
	/** `off` while no host runs; `waiting` at the meeting service; `unreachable` otherwise (also while it first connects). */
	status: "off" | "waiting" | "unreachable";
	devices: AccessDevice[];
	/** The open pairing: the link the QR code encodes, and when it stops working (an ISO date). */
	pairing?: { link: string; expires: string };
	/** The question to the owner: the device's name and the four digits its screen shows. */
	request?: PairingRequest;
	problem?: AccessProblem;
	/** "Test services" is on. Left out: off. */
	testServices?: boolean;
	/**
	 * The test service of the pairing or question currently shown (`testPairing`), while it lasts
	 * (not `service`, which stays the owner's). While it is there, Allow takes the four digits typed (`answer`).
	 */
	testService?: string;
}
