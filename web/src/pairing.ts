// A paired computer, as the web bridge knows it: its machine id (the fingerprint of the host key of
// the computer that runs the Pine app), the pairing link the app's QR code carries, and helpers for
// cleaning device names. The link's fragment is the one place a host key comes from without the
// owner's press on "Trust this key": the owner scanned it at that computer, which is what makes it
// that computer's. The browser does not know what kind of computer it is: until it is paired it
// says "your computer", then the name the computer gave.
import { MACHINE_ID } from "../../desktop/src/machines.ts";
import { parseReferenceUrl } from "../../src/references.ts";

/** A pairing code: 16 random bytes, base64url without padding. */
const PAIR_CODE = /^[A-Za-z0-9_-]{22}$/;

export type PairLink = { id: string; code: string };
export type ShareLink = { peerId: string; secret: string };
export type ConversationLink = { agent: string; session: string };
export type PairAnswer = { ok: true; name: string } | { ok: false; reason: "refused" | "expired" };

const SHARED_ID = /^[A-Za-z0-9_-]{8,48}$/;

/**
 * A private conversation deep link in `address`'s fragment (`#conversation=<agent>/<session>`),
 * stripped from the address immediately with `replace` so reloads start clean.
 */
export function takeConversationLink(address: { href: string; hash: string }, replace: (url: string) => void): { conversation?: ConversationLink; problem?: string } {
	const { href, hash } = address;
	if (!hash.startsWith("#conversation=")) return {};
	replace(href.slice(0, href.indexOf("#")));
	const parsed = parseReferenceUrl(href);
	if (!parsed) return { problem: "This conversation link is not valid." };
	return { conversation: parsed };
}

/**
 * The read-only share link in `address`'s fragment (`#share=<peerId>.<secret>`), stripped from
 * the address immediately with `replace` so the single-use secret never stays in history,
 * bookmarks, or reloads.
 */
export function takeShareLink(address: { href: string; hash: string }, replace: (url: string) => void): { link?: ShareLink; problem?: string } {
	const { href, hash } = address;
	if (!hash.startsWith("#share=")) return {};
	replace(href.slice(0, href.indexOf("#")));
	const [peerId, secret, ...more] = hash.slice("#share=".length).split(".");
	if (more.length || !MACHINE_ID.test(peerId ?? "") || !PAIR_CODE.test(secret ?? "")) {
		return { problem: "This share link is not valid." };
	}
	return { link: { peerId, secret } };
}

/** An already-paired guest conversation id in `?shared=<id>` for seamless reconnect on reload. */
export function takeSharedId(address: { search: string }): string | undefined {
	const raw = new URLSearchParams(address.search).get("shared");
	return raw && SHARED_ID.test(raw) ? raw : undefined;
}

/** The host key fingerprint a machine id stands for, as OpenSSH prints it (`SHA256:` and base64). */
export const pairedFingerprint = (id: string) => `SHA256:${id.replace(/-/g, "+").replace(/_/g, "/")}`;

/**
 * The pairing link in `address`'s fragment (`#pair=<machine id>.<code>`), taken out of the address
 * at once with `replace` (history.replaceState), so that the code is in no address the browser
 * keeps, malformed or not. A malformed one is ignored, with a message for the console.
 */
export function takePairLink(address: { href: string; hash: string }, replace: (url: string) => void): { link?: PairLink; problem?: string } {
	// Read before it is replaced: `location` says the new address at once.
	const { href, hash } = address;
	if (!hash.startsWith("#pair=")) return {};
	replace(href.slice(0, href.indexOf("#")));
	const [id, code, ...more] = hash.slice("#pair=".length).split(".");
	if (more.length || !MACHINE_ID.test(id ?? "") || !PAIR_CODE.test(code ?? "")) return { problem: "That pairing link is not one this page can read: it was ignored. Open Pine on your computer and add this device again." };
	return { link: { id, code } };
}

/** A name to be shown as text: no control characters, at most 60 characters. */
export const cleanName = (name: string) => name.replace(/[\0-\x1f\x7f-\x9f]/g, "").trim().slice(0, 60);

/** This browser's name for the paired computer to show: the browser and the system, from the user agent ("Chrome on Android"). */
export function deviceName(userAgent: string): string {
	const browser = [
		[/Edg(A|iOS)?\//, "Edge"],
		[/OPR\/|Opera/, "Opera"],
		[/Firefox\/|FxiOS\//, "Firefox"],
		[/Chrome\/|CriOS\//, "Chrome"],
		[/Version\/[\d.]+.*Safari\//, "Safari"],
	].find(([pattern]) => (pattern as RegExp).test(userAgent))?.[1];
	const system = [
		[/Android/, "Android"],
		[/iPhone/, "iPhone"],
		[/iPad/, "iPad"],
		[/CrOS/, "ChromeOS"],
		[/Macintosh|Mac OS X/, "Mac"],
		[/Windows/, "Windows"],
		[/Linux/, "Linux"],
	].find(([pattern]) => (pattern as RegExp).test(userAgent))?.[1];
	if (!browser || !system) return "A web browser";
	return cleanName(`${browser} on ${system}`);
}
