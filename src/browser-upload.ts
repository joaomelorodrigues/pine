import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Files that go from an agent to a page (browser_upload). The daemon asks the owner and writes copies
 * of what they said yes to into pine's home, where no agent writes; the browser's server takes them
 * from there, once. So what is sent is what the owner saw, and only on the site they saw.
 */

export const UPLOAD_FILES = 10;
/** All files of a call together. Playwright takes less than 50 MB as bytes, which also works where a browser refuses paths. */
export const UPLOAD_BYTES = 45 * 1024 * 1024;
const LEFT_MS = 10 * 60_000;

export interface UploadCall {
	target: string;
	paths: string[];
}

/** What a call asks for, checked. */
export function uploadCall(args: any): UploadCall {
	const target = typeof args?.target === "string" ? args.target.trim() : "";
	if (!/^(f\d+)?e\d+$/.test(target)) throw new Error('"target" is missing: give the reference of the upload button or file field from the page text (browser_snapshot), for example "e12"');
	const given = Array.isArray(args?.paths) ? args.paths : [args?.paths];
	const paths = given.map((p: unknown) => (typeof p === "string" ? p.trim() : "")).filter(Boolean);
	if (!paths.length) throw new Error('"paths" is empty: give the paths of the files, for example ["report.pdf"]');
	if (paths.length > UPLOAD_FILES) throw new Error(`${paths.length} files are too many for one call (at most ${UPLOAD_FILES})`);
	return { target, paths };
}

/** The site of a page: its origin, and how a permission rule names it. A page without encryption is a site of its own. */
export function uploadSite(url: unknown): { origin: string; key: string } | undefined {
	try {
		const u = new URL(String(url));
		if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
		return { origin: u.origin, key: u.protocol === "https:" ? u.host : u.origin };
	} catch {
		return undefined;
	}
}

/** Why the files may not go into a field: the page, or a frame the field lies in, is not the site the owner saw. `frames` from the field outwards. */
export function uploadRefusal(origin: string, page: string, frames: string[], field = "file field"): string | undefined {
	if (uploadSite(page)?.origin !== origin) return `the page is no longer on ${origin}`;
	for (const url of frames) {
		// A frame without an address of its own (about:blank, srcdoc) belongs to the one around it.
		if (url === "" || url.startsWith("about:")) continue;
		const site = uploadSite(url);
		if (site?.origin !== origin) return `the ${field} belongs to another site (${site?.origin ?? "unknown"}) inside the page`;
	}
	return undefined;
}

/** A file that may hold keys or passwords: a hidden one, one in a hidden folder, or a key by its name. A saved yes does not cover it. */
export function sensitiveFile(rel: string): boolean {
	const parts = rel.split(/[\\/]+/).filter(Boolean);
	return parts.some((p) => p.startsWith(".")) || /\.(pem|key|p12|pfx|kdbx|keystore|jks|ovpn)$|^id_(rsa|dsa|ecdsa|ed25519)|credential|secret|password/i.test(parts.at(-1) ?? "");
}

const placeOf = (dir: string, call: UploadCall) => path.join(dir, crypto.createHash("sha256").update(JSON.stringify([call.target, call.paths])).digest("hex"));

/** The owner said yes: the copies, for this very call. */
export function grantUpload(dir: string, call: UploadCall, origin: string, files: Array<{ name: string; data: Buffer }>): void {
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	// A call that was stopped after the yes leaves its copies behind.
	for (const name of fs.readdirSync(dir)) {
		const old = path.join(dir, name);
		if (Date.now() - fs.statSync(old).mtimeMs > LEFT_MS) fs.rmSync(old, { recursive: true, force: true });
	}
	const place = placeOf(dir, call);
	fs.rmSync(place, { recursive: true, force: true });
	fs.mkdirSync(place, { mode: 0o700 });
	for (const [i, f] of files.entries()) fs.writeFileSync(path.join(place, String(i)), f.data, { mode: 0o600 });
	// Last: without it there is no yes.
	fs.writeFileSync(path.join(place, "grant.json"), JSON.stringify({ origin, names: files.map((f) => f.name) }), { mode: 0o600 });
}

/** What the owner said yes to for this call, which is used up by it. `done` removes the copies. */
export function takeUpload(dir: string, call: UploadCall): { origin: string; files: Array<{ name: string; file: string }>; done: () => void } | undefined {
	const place = placeOf(dir, call);
	try {
		const said = path.join(place, "grant.json");
		const { origin, names } = JSON.parse(fs.readFileSync(said, "utf8"));
		fs.rmSync(said);
		return { origin, files: names.map((name: string, i: number) => ({ name, file: path.join(place, String(i)) })), done: () => fs.rmSync(place, { recursive: true, force: true }) };
	} catch {
		return undefined;
	}
}
