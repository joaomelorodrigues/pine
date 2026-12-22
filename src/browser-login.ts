import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isLoopbackHost } from "./net.ts";

/**
 * A login of the owner's vault into a page (browser_login). The daemon picks the login, asks the owner and
 * leaves it for the browser's server, sealed with a key that only this server has, in its memory. So the
 * password lies on no disk in clear, is in no command line or environment, and reaches no model.
 */

const LEFT_MS = 2 * 60_000;

export interface LoginCall {
	username?: string;
	password?: string;
	/** The button that sends the form. Without it Enter is pressed in the last field. */
	submit?: string;
	/** Which login, where the vault has several for a site: its name or username. */
	login?: string;
}

/** What the page gets. `origin`: the site the owner saw. */
export interface LoginGrant {
	origin: string;
	username: string;
	password: string;
}

/** What a call asks for, checked. */
export function loginCall(args: any): LoginCall {
	const call: LoginCall = {};
	for (const key of ["username", "password", "submit"] as const) {
		const ref = typeof args?.[key] === "string" ? args[key].trim() : "";
		if (!ref) continue;
		if (!/^(f\d+)?e\d+$/.test(ref)) throw new Error(`"${key}" is not a reference from the page text (browser_snapshot), for example "e12". Never put a username or password here: pine fills them in`);
		call[key] = ref;
	}
	if (!call.username && !call.password) throw new Error('give "username", "password" or both: the references of the fields on this page (browser_snapshot), for example "e12"');
	const login = typeof args?.login === "string" ? args.login.trim() : "";
	if (login) call.login = login;
	return call;
}

/** The site of a page: its origin, and how a permission rule names it. A page without encryption is a site of its own. */
export function siteOf(url: unknown): { origin: string; key: string } | undefined {
	try {
		const u = new URL(String(url));
		if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
		return { origin: u.origin, key: u.protocol === "https:" ? u.host : u.origin };
	} catch {
		return undefined;
	}
}

/** Why nothing may go into a field: the page, or a frame the field lies in, is not the site the owner saw. `frames` from the field outwards. */
export function loginRefusal(origin: string, page: string, frames: string[], field: string): string | undefined {
	if (siteOf(page)?.origin !== origin) return `the page is no longer on ${origin}`;
	for (const url of frames) {
		// A frame without an address of its own (about:blank, srcdoc) belongs to the one around it.
		if (url === "" || url.startsWith("about:")) continue;
		const site = siteOf(url);
		if (site?.origin !== origin) return `the ${field} belongs to another site (${site?.origin ?? "unknown"}) inside the page`;
	}
	return undefined;
}

export interface VaultUri {
	uri: string;
	/** Bitwarden's way to match: 0 domain, 1 host, 2 starts with, 3 exact, 4 regular expression, 5 never. Not set: its default, the domain. */
	match?: number | null;
}

/**
 * Whether a login belongs on a page. Stricter than a password manager that a person watches: the same scheme and port,
 * and the saved host or one below it, never a sibling. Without encryption only a page of this computer.
 */
export function loginFits(uris: VaultUri[], page: string): boolean {
	const at = siteOf(page) && new URL(page);
	if (!at || (at.protocol !== "https:" && !isLoopbackHost(at.hostname))) return false;
	return uris.some(({ uri, match }) => {
		if (match === 4 || match === 5) return false;
		let saved: URL;
		try {
			saved = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(uri) ? uri : `https://${uri}`);
		} catch {
			return false;
		}
		if (saved.protocol !== at.protocol || saved.port !== at.port) return false;
		if (match === 3) return saved.href === at.href;
		if (match === 2) return saved.host === at.host && at.href.startsWith(saved.href);
		if (saved.hostname === at.hostname) return true;
		const base = saved.hostname.replace(/^www\./, "");
		return match !== 1 && /[a-z]/i.test(base.split(".").at(-1)!) && base.includes(".") && (at.hostname === base || at.hostname.endsWith(`.${base}`));
	});
}

// ---- from the daemon to the browser's server ----------------------------------------------------------

const KEY = "key.pem";
const secretOf = (privateKey: crypto.KeyObject, publicKey: crypto.KeyObject) => Buffer.from(crypto.hkdfSync("sha256", crypto.diffieHellman({ privateKey, publicKey }), "", "pine browser login", 32));
const placeOf = (dir: string, call: LoginCall) => path.join(dir, `${crypto.createHash("sha256").update(JSON.stringify([call.username, call.password, call.submit, call.login])).digest("hex")}.login`);

/** The browser's server says how a login is sealed for it. The other half never leaves the process. */
export function offerLoginKey(dir: string): crypto.KeyObject {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const tmp = path.join(dir, `${KEY}.${process.pid}`);
	fs.writeFileSync(tmp, publicKey.export({ type: "spki", format: "pem" }), { mode: 0o600 });
	fs.renameSync(tmp, path.join(dir, KEY));
	return privateKey;
}

/** The owner said yes: the login, for this very call. */
export function grantLogin(dir: string, call: LoginCall, grant: LoginGrant): void {
	let to: crypto.KeyObject;
	try {
		to = crypto.createPublicKey(fs.readFileSync(path.join(dir, KEY)));
	} catch {
		throw new Error("the browser is not ready for it. Look at the page (browser_snapshot) and try once more");
	}
	const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
	const iv = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv("aes-256-gcm", secretOf(privateKey, to), iv);
	const data = Buffer.concat([cipher.update(JSON.stringify({ ...grant, until: Date.now() + LEFT_MS }), "utf8"), cipher.final()]);
	const sealed = { from: publicKey.export({ type: "spki", format: "pem" }), iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64"), data: data.toString("base64") };
	const place = placeOf(dir, call);
	fs.writeFileSync(`${place}.tmp`, JSON.stringify(sealed), { mode: 0o600 });
	fs.renameSync(`${place}.tmp`, place);
}

/** What the owner said yes to for this call, which is used up by it. */
export function takeLogin(dir: string, call: LoginCall, key: crypto.KeyObject): LoginGrant | undefined {
	const place = placeOf(dir, call);
	try {
		const { from, iv, tag, data } = JSON.parse(fs.readFileSync(place, "utf8"));
		fs.rmSync(place);
		const open = crypto.createDecipheriv("aes-256-gcm", secretOf(key, crypto.createPublicKey(from)), Buffer.from(iv, "base64"));
		open.setAuthTag(Buffer.from(tag, "base64"));
		const { until, ...grant } = JSON.parse(Buffer.concat([open.update(Buffer.from(data, "base64")), open.final()]).toString("utf8"));
		return until > Date.now() ? grant : undefined;
	} catch {
		return undefined;
	}
}

/** Takes a password out of what goes back to the agent, also as a page or a request may write it. */
export function withoutSecrets(text: string, secrets: Iterable<string>): string {
	for (const s of secrets) {
		const html = s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
		const forms = [s, JSON.stringify(s).slice(1, -1), encodeURIComponent(s), encodeURIComponent(s).replace(/%20/g, "+"), html, html.replace(/"/g, "&quot;").replace(/'/g, "&#39;"), Buffer.from(s).toString("base64"), Buffer.from(s).toString("base64").replace(/=+$/, "")];
		// The longest first: a shorter form inside a longer one would leave a rest of it.
		for (const form of [...new Set(forms)].sort((a, b) => b.length - a.length)) text = text.split(form).join("[password]");
	}
	return text;
}
