import { createHash, randomBytes } from "node:crypto";
import dns from "node:dns";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Agent, buildConnector, fetch } from "undici";

function isPrivateIPv4(a: number, b: number, c: number): boolean {
	// Of 192.0.x.x only two blocks are set aside (192.0.0.0/24 for protocols, 192.0.2.0/24 for examples). The rest
	// is the public internet: iana.org is there, and so is a large hosting network.
	return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

/** Parse an IPv6 address (with optional brackets, zone id, or dotted IPv4 tail) into its eight 16-bit groups. */
function parseIPv6(raw: string): number[] | undefined {
	let s = raw.trim();
	if (s.startsWith("[") && s.endsWith("]")) s = s.slice(1, -1);
	const zone = s.indexOf("%");
	if (zone >= 0) s = s.slice(0, zone);
	if (!s.includes(":")) return undefined;
	const lastColon = s.lastIndexOf(":");
	const tail = s.slice(lastColon + 1);
	if (tail.includes(".")) {
		if (!net.isIPv4(tail)) return undefined;
		const [a, b, c, d] = tail.split(".").map(Number);
		s = `${s.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
	}
	const halves = s.split("::");
	if (halves.length > 2) return undefined;
	const left = halves[0] ? halves[0].split(":") : [];
	const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
	let parts: string[];
	if (halves.length === 2) {
		const missing = 8 - left.length - right.length;
		if (missing < 1) return undefined;
		parts = [...left, ...Array<string>(missing).fill("0"), ...right];
	} else parts = left;
	if (parts.length !== 8) return undefined;
	const groups: number[] = [];
	for (const p of parts) {
		if (!/^[0-9a-f]{1,4}$/i.test(p)) return undefined;
		groups.push(Number.parseInt(p, 16));
	}
	return groups;
}

/** The IPv4 prefix used for both private-range and link-local checks. */
function embeddedIPv4(g: number[]): [number, number, number] | undefined {
	const [a, b, c, d, e, f, hi, lo] = g;
	if (a === 0x2002) return [b >> 8, b & 0xff, c >> 8]; // 6to4
	if (c !== 0 || d !== 0) return undefined;
	const zeros4 = a === 0 && b === 0;
	const mapped = zeros4 && e === 0 && f === 0xffff;
	const compatibleOrTranslated = zeros4 && (e === 0 || e === 0xffff) && f === 0;
	const nat64 = a === 0x64 && b === 0xff9b && e === 0 && f === 0;
	if (mapped || compatibleOrTranslated || nat64) return [hi >> 8, hi & 0xff, lo >> 8];
}

/** Addresses that are not on the public internet: loopback, private ranges, link-local, multicast. */
export function isPrivateAddress(ip: string): boolean {
	if (net.isIPv4(ip)) {
		const [a, b, c] = ip.split(".").map(Number);
		return isPrivateIPv4(a, b, c);
	}
	const g = parseIPv6(ip);
	if (!g) return false;
	const [g0, g1, g2, g3, g4, g5] = g;
	// Unspecified (::), loopback (::1), deprecated IPv4-compatible (::/96), and IPv4-translated (::ffff:0:0:0/96).
	if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && (g4 === 0 || g4 === 0xffff) && g5 === 0) return true;
	// IPv4-mapped, 6to4 and well-known NAT64 (64:ff9b::/96) can carry public or private addresses.
	const v4 = embeddedIPv4(g);
	if (v4) return isPrivateIPv4(...v4);
	// Unique local (fc00::/7), link-local (fe80::/10), deprecated site-local (fec0::/10), multicast (ff00::/8),
	// local-use NAT64 (64:ff9b:1::/48 and other 64:ff9b::/32), discard-only (100::/64), and Teredo (2001::/32).
	return (
		(g0 & 0xfe00) === 0xfc00 ||
		(g0 & 0xff80) === 0xfe80 ||
		(g0 & 0xff00) === 0xff00 ||
		(g0 === 0x0064 && g1 === 0xff9b) ||
		(g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) ||
		(g0 === 0x2001 && g1 === 0)
	);
}

/** Inspect every answer, even if the caller wants only the first one. */
function checkedLookup(privateReason?: (host: string) => string): net.LookupFunction {
	return (hostname, opts, cb) =>
		dns.lookup(hostname, { ...opts, all: true }, (err, list) => {
			if (err) return cb(err, []);
			if (!list.length) return cb(new Error(`${hostname} did not resolve to any address`), []);
			if (privateReason && list.some((a) => isPrivateAddress(a.address))) return cb(new Error(privateReason(hostname)), []);
			return opts.all ? cb(null, list) : cb(null, list[0].address, list[0].family);
		});
}

/**
 * Connections that refuse private addresses. The check runs when the connection is made, on the
 * address actually used, so a DNS answer that changes between check and use does not help an attacker.
 */
export function publicOnlyAgent(timeoutMs: number, allowPrivate = false): Agent {
	const lookup = checkedLookup(allowPrivate ? undefined : (host) => `${host} resolves to a private address`);
	// Node's net.connect skips `lookup` when given an IP literal, so wrap the connector and check literals here too.
	// undici's Client forwards `opts.allowH2 = false` to custom connectors when a request must use HTTP/1.1 (e.g. a
	// WebSocket upgrade fallback from HTTP/2 or an explicit allowH2: false dispatch), while buildConnector locks ALPN
	// at construction time. Keep an HTTP/1.1-only connector so those requests do not negotiate h2.
	const baseConnect = buildConnector({ lookup });
	const http1Connect = buildConnector({ lookup, allowH2: false });
	return new Agent({
		connect: (opts: buildConnector.Options & { allowH2?: boolean }, cb) => {
			const host = opts.hostname.replace(/^\[|\]$/g, "");
			if (!allowPrivate && net.isIP(host) !== 0 && isPrivateAddress(host)) return cb(new Error(`${opts.hostname} is a private address`), null);
			return (opts?.allowH2 === false ? http1Connect : baseConnect)(opts, cb);
		},
		headersTimeout: timeoutMs,
		bodyTimeout: timeoutMs,
	});
}

/** Strip trailing DNS root dots so FQDN forms like "localhost." normalize to "localhost". */
export const normalizeHost = (host: string) => host.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.+$/, "");

/** Whether `host` matches any entry in an allow/deny host list (case-insensitive, trailing-dot safe). */
export const hostMatches = (list: string[] | undefined, host: string) => {
	const name = normalizeHost(host);
	return (list ?? []).some((raw) => {
		const h = normalizeHost(raw);
		return Boolean(h) && (name === h || name.endsWith(`.${h}`));
	});
};

/** Names that say by themselves that they are on this computer or the local network. */
export const isLocalName = (host: string) => {
	const h = normalizeHost(host);
	return h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal");
};

/** A host that says by itself that it is this computer or the local network: such a name, or an address in a private range. */
export const isLocalHost = (host: string) => {
	const h = normalizeHost(host);
	return isLocalName(h) || (net.isIP(h) !== 0 && isPrivateAddress(h));
};

/**
 * What a socket (net.connect, tls.connect) to a host the owner confirmed is opened with. A local
 * one, said to be local when it was confirmed, is reached as it is. Any other one has to stay on
 * the public internet: the check runs on the address that is used, when the connection is made,
 * so a name that one day points into the local network is not followed there.
 */
export function reachOptions(host: string, local = false): { lookup?: net.LookupFunction } {
	if (local || isLocalHost(host)) return {};
	return { lookup: checkedLookup((name) => `${name} leads to an address on your own network. If that is meant, set the source up again with "local": true`) };
}

/** "host:port" the way a web address writes it. */
export const hostPort = (host: string, port: number) => `${net.isIPv6(host) ? `[${host}]` : host}:${port}`;

/** Whether a host refers to this computer's loopback interface (localhost, 127.x, ::1). */
export function isLoopbackHost(host: string): boolean {
	const h = normalizeHost(host);
	if (h === "localhost" || h.endsWith(".localhost")) return true;
	if (net.isIPv4(h)) return h.startsWith("127.");
	const g = parseIPv6(h);
	if (!g) return false;
	const zeros4 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0;
	if (zeros4 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1) return true;
	const v4 = embeddedIPv4(g);
	return v4 !== undefined && v4[0] === 127;
}

/** Whether an IP is an unspecified / "this network" address (0.0.0.0/8, ::, or embedded 0.0.0.0/8), which routes to loopback on POSIX hosts. */
export function isUnspecifiedAddress(ip: string): boolean {
	const h = normalizeHost(ip);
	if (net.isIPv4(h)) return Number(h.split(".")[0]) === 0;
	const g = parseIPv6(h);
	if (!g) return false;
	if (g.every((x) => x === 0)) return true;
	const zeros4 = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0;
	if (zeros4 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 1) return false;
	const v4 = embeddedIPv4(g);
	return v4 !== undefined && v4[0] === 0;
}

/** Whether a host is a link-local / cloud metadata endpoint (never reachable by a browser). */
export function isMetadataHost(host: string): boolean {
	const h = normalizeHost(host);
	if (h === "metadata.google.internal" || h === "metadata.goog" || h === "metadata" || h === "instance-data") return true;
	if (net.isIPv4(h)) return h.startsWith("169.254.");
	const g = parseIPv6(h);
	if (!g) return false;
	if ((g[0] & 0xffc0) === 0xfe80) return true;
	if (g[0] === 0xfd00 && g[1] === 0x0ec2 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0 && g[6] === 0 && g[7] === 0x0254) return true;
	const v4 = embeddedIPv4(g);
	return v4?.[0] === 169 && v4[1] === 254;
}

/** Parse an http(s) web address into its normalized host, port, "host:port" key, and locality flags. */
export function httpTarget(raw: unknown): { host: string; port: number; key: string; local: boolean; loopback: boolean; metadata: boolean } | undefined {
	const text = String(raw ?? "").trim();
	if (!text) return undefined;
	// Let the browser's URL parser handle absolute URLs first, even without both slashes.
	// A bare "localhost:5173" or "app.ts.net:443" parses as a scheme without a host, so give it the default scheme
	// without re-parsing real non-http schemes like file:/// or javascript:.
	let url = URL.parse(text);
	if (!url || (!url.hostname && /^[^/:?#]+:\d+(?:[/?#]|$)/.test(text))) url = URL.parse(`http://${text}`);
	if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) return undefined;
	const host = normalizeHost(url.hostname);
	if (!host) return undefined;
	const metadata = isMetadataHost(host);
	const local = metadata || isLocalName(host) || (net.isIP(host) !== 0 && isPrivateAddress(host));
	const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
	return { host, port, key: hostPort(host, port), local, loopback: isLoopbackHost(host), metadata };
}

/**
 * A web address whose host says by itself that it is this computer or the local network:
 * "localhost", a ".local" name, an IP address in a private range. A name that only turns out to
 * be local when it is looked up is not one: what such a name points at can change after a yes.
 */
export function localTarget(raw: unknown): { host: string; port: number; key: string; loopback: boolean; metadata: boolean } | undefined {
	const t = httpTarget(raw);
	if (!t || !t.local) return undefined;
	return { host: t.host, port: t.port, key: t.key, loopback: t.loopback, metadata: t.metadata };
}

export interface CdpTarget {
	host: string;
	port: number;
	key: string;
	url: string;
	ws: boolean;
	pathname: string;
}

/**
 * Parse and validate a local Chrome DevTools Protocol (--remote-debugging-port) target.
 * Accepts a loopback port (number or string), http://127.0.0.1:<port>, http://localhost:<port>,
 * http://[::1]:<port>, or ws://<loopback>:<port>/devtools/... — strictly loopback, explicit port,
 * no credentials, no query/hash, so remote/LAN targets and Pine's own internal hosts are refused.
 */
export function cdpTarget(input: unknown): { ok: true; target: CdpTarget } | { ok: false; error: string } {
	let rawEndpoint: unknown;
	let rawPort: unknown;
	if (typeof input === "number" || typeof input === "string") {
		rawEndpoint = input;
	} else if (input && typeof input === "object") {
		rawEndpoint = (input as { endpoint?: unknown }).endpoint;
		rawPort = (input as { port?: unknown }).port;
	}
	if (rawEndpoint === undefined || rawEndpoint === null || String(rawEndpoint).trim() === "") {
		if (rawPort === undefined || rawPort === null || String(rawPort).trim() === "") {
			return { ok: false, error: 'Give a loopback CDP port or endpoint, e.g. port: 9222 or endpoint: "http://127.0.0.1:9222".' };
		}
		const n = typeof rawPort === "number" ? rawPort : Number(String(rawPort).trim());
		if (!Number.isInteger(n) || n < 1 || n > 65535) {
			return { ok: false, error: `Invalid CDP port "${String(rawPort).slice(0, 40)}": expected an integer from 1 to 65535.` };
		}
		const key = hostPort("127.0.0.1", n);
		return { ok: true, target: { host: "127.0.0.1", port: n, key, url: `http://${key}`, ws: false, pathname: "/" } };
	}
	const text = String(rawEndpoint).trim();
	if (/^\d{1,5}$/.test(text)) {
		const n = Number(text);
		if (!Number.isInteger(n) || n < 1 || n > 65535) {
			return { ok: false, error: `Invalid CDP port "${text}": expected an integer from 1 to 65535.` };
		}
		const key = hostPort("127.0.0.1", n);
		return { ok: true, target: { host: "127.0.0.1", port: n, key, url: `http://${key}`, ws: false, pathname: "/" } };
	}
	const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`;
	const parsed = URL.parse(candidate);
	if (!parsed) return { ok: false, error: `Invalid CDP endpoint "${text.slice(0, 120)}".` };
	if (parsed.protocol !== "http:" && parsed.protocol !== "ws:") {
		return { ok: false, error: `Refused CDP endpoint "${text.slice(0, 120)}": only http:// and ws:// loopback endpoints are allowed.` };
	}
	if (parsed.username || parsed.password) {
		return { ok: false, error: `Refused CDP endpoint "${text.slice(0, 120)}": credentials are not allowed.` };
	}
	if (parsed.search || parsed.hash) {
		return { ok: false, error: `Refused CDP endpoint "${text.slice(0, 120)}": query strings and fragments are not allowed.` };
	}
	if (!parsed.port) {
		return { ok: false, error: `Invalid CDP endpoint "${text.slice(0, 120)}": an explicit port is required (e.g. http://127.0.0.1:9222).` };
	}
	const port = Number(parsed.port);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		return { ok: false, error: `Invalid CDP port "${parsed.port}": expected an integer from 1 to 65535.` };
	}
	const host = normalizeHost(parsed.hostname);
	if (!host || !isLoopbackHost(host) || isUnspecifiedAddress(host)) {
		return {
			ok: false,
			error: `Refused CDP endpoint "${text.slice(0, 120)}": only loopback addresses (127.0.0.1, localhost, ::1) are allowed. For remote targets, forward the port locally over SSH or adb.`,
		};
	}
	const ws = parsed.protocol === "ws:";
	const pathname = parsed.pathname || "/";
	if (ws) {
		if (!pathname.startsWith("/devtools/")) {
			return { ok: false, error: `Refused CDP WebSocket "${text.slice(0, 120)}": expected a /devtools/ debugger path.` };
		}
		const key = hostPort(host, port);
		return { ok: true, target: { host, port, key, url: `ws://${key}${pathname}`, ws: true, pathname } };
	}
	if (pathname !== "/" && pathname !== "/json/version" && pathname !== "/json/version/") {
		return { ok: false, error: `Refused CDP endpoint "${text.slice(0, 120)}": pass the base address (e.g. http://${hostPort(host, port)}).` };
	}
	const key = hostPort(host, port);
	return { ok: true, target: { host, port, key, url: `http://${key}`, ws: false, pathname: "/" } };
}

export interface Fetched {
	/** A file with a random name in the system's temp folder. The caller moves or deletes it. */
	file: string;
	url: string;
	bytes: number;
	sha256: string;
	type: string;
	/** Every hop was one of the trusted origins. */
	trusted: boolean;
}

/**
 * Download an address to a temporary file, byte for byte.
 *
 * `trusted` are origins the owner has already connected the caller to (its MCP servers): they are
 * fetched as they are. Any other address is fetched only when `open` is set, and then only over
 * https and never from a private or local address. Redirects are followed by the same rules.
 * `headers` says what to send along to a trusted address (a server's key, for a link it gave).
 */
export async function fetchToFile(o: { url: string; trusted: Set<string>; open: boolean | ((host: string) => string | true); allowPrivate?: boolean; maxBytes: number; timeoutMs?: number; signal?: AbortSignal; headers?: (url: URL) => Record<string, string> | undefined }): Promise<Fetched> {
	const timeoutMs = o.timeoutMs ?? 120_000;
	const check = (raw: string): { url: URL; trusted: boolean } => {
		let url: URL;
		try {
			url = new URL(raw);
		} catch {
			throw new Error("not a valid URL");
		}
		if (url.username || url.password) throw new Error("URLs with credentials are not fetched");
		if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("only http and https addresses can be downloaded");
		if (o.trusted.has(url.origin)) return { url, trusted: true };
		const host = url.hostname.replace(/^\[|\]$/g, "");
		// `open` may answer per host, with the reason when it says no.
		const open = typeof o.open === "function" ? o.open(host) : o.open || `${url.host} is not one of your MCP servers, and this conversation has no network access. Ask your owner with request_access (network: true), then try again`;
		if (open !== true) throw new Error(open);
		if (o.allowPrivate) return { url, trusted: false };
		if (url.protocol !== "https:") throw new Error("only https addresses can be downloaded");
		if (isLocalName(host) || (net.isIP(host) && isPrivateAddress(host))) throw new Error("private and local addresses are not fetched");
		return { url, trusted: false };
	};
	const guarded = publicOnlyAgent(timeoutMs, o.allowPrivate);
	const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(o.signal ? [o.signal] : [])]);
	const file = path.join(os.tmpdir(), `pine-dl-${randomBytes(16).toString("hex")}`);
	let allTrusted = true;
	let created = false;
	try {
		let { url, trusted } = check(o.url);
		for (let hop = 0; hop < 6; hop++) {
			allTrusted &&= trusted;
			// `headers` is asked for every hop, and only for a trusted origin: what a server's key is
			// sent with is decided by the caller per address, never carried along a redirect.
			const res = await fetch(url, { ...(trusted ? {} : { dispatcher: guarded }), redirect: "manual", headers: { ...(trusted ? o.headers?.(url) : undefined), accept: "*/*", "user-agent": "pine" }, signal });
			if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
				await res.body?.cancel();
				({ url, trusted } = check(new URL(res.headers.get("location")!, url).href));
				continue;
			}
			if (!res.ok) {
				await res.body?.cancel();
				throw new Error(`the server answered HTTP ${res.status}`);
			}
			// "wx": the name is new and random; an existing file or link at that name is an error, not a target.
			const out = await fs.promises.open(file, "wx", 0o600).catch(async (e) => {
				await res.body?.cancel().catch(() => {});
				throw e;
			});
			created = true;
			const hash = createHash("sha256");
			let bytes = 0;
			try {
				if (res.body) {
					for await (const chunk of res.body) {
						bytes += chunk.length;
						if (bytes > o.maxBytes) throw new Error(`larger than the limit of ${Math.round(o.maxBytes / 1024 / 1024)} MB`);
						hash.update(chunk);
						// writeFile handles short writes and keeps disk I/O off the daemon's event loop.
						await out.writeFile(chunk);
					}
				}
			} finally {
				await out.close();
			}
			return { file, url: url.href, bytes, sha256: hash.digest("hex"), type: res.headers.get("content-type") ?? "", trusted: allTrusted };
		}
		throw new Error("too many redirects");
	} catch (e) {
		if (created) await fs.promises.rm(file, { force: true });
		throw e;
	} finally {
		void guarded.close().catch(() => {});
	}
}
