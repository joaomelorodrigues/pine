// What the web bridge does over its SSH connection: run `pine service` and read its line, and
// speak HTTP/1.1 to the daemon through a direct-tcpip channel to the machine's own loopback, the
// way desktop/electron/daemon.ts speaks to it through ssh's forward.
import { concatBytes } from "../../src/access/native-codec.ts";
import { responseReader, type Head } from "./http-response.ts";
import { daemonPath, MEDIA_MAX } from "./protocol.ts";
import { base64, concat, type Channel, type Connection } from "./ssh.ts";

const text = new TextDecoder();
const encoder = new TextEncoder();
const bytes = (s: string) => encoder.encode(s);
const close = (channel: Channel) => void channel.close().catch(() => {});

/** Why `pine service` gave no line: the channel ended (with its status) or what it printed is not JSON. */
export class ServiceTrouble extends Error {
	readonly exitStatus?: number;
	readonly stderr: string;
	constructor(message: string, stderr: string, exitStatus?: number) {
		super(message);
		this.exitStatus = exitStatus;
		this.stderr = stderr;
	}
}

/** Even malformed stdout can contain the daemon's token. Never echo it in a page error. */
export function serviceLine(line: string, stderr: string) {
	try {
		const reply = JSON.parse(line);
		if (reply && typeof reply === "object" && !Array.isArray(reply)) return reply;
	} catch {}
	throw new ServiceTrouble("answered with something that is not pine's service line", stderr);
}

/**
 * Runs `command` (pine service) and reads its one line of JSON. The channel stays open: what it
 * holds by its stdin (a daemon it started) lives until the channel or the connection ends.
 */
export function runService(connection: Connection, command: string, ms = 60_000): Promise<{ said: any; channel: Channel }> {
	return new Promise((resolve, reject) => {
		let channel: Channel | undefined;
		let settled = false;
		let err = "";
		const fail = (error: unknown) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (channel) close(channel);
			reject(error);
		};
		// A half-open session can stall before the server accepts the exec request.
		const timer = setTimeout(() => fail(new ServiceTrouble("timeout", err)), ms);
		void connection.exec(command).then((opened) => {
			if (settled) return close(opened);
			channel = opened;
			let out = "";
			const decoder = new TextDecoder();
			opened.onStderr((b) => {
				if (!settled) err = (err + text.decode(b)).slice(-4000);
			});
			opened.onData((b) => {
				if (settled) return;
				const end = b.indexOf(10);
				out += decoder.decode(end < 0 ? b : b.subarray(0, end), { stream: end < 0 });
				if (out.length > 64 * 1024) return fail(new ServiceTrouble("sent a service line that was too long", err));
				if (end < 0) return;
				try {
					const said = serviceLine(out, err);
					settled = true;
					clearTimeout(timer);
					resolve({ said, channel: opened });
				} catch (error) {
					fail(error);
				}
				out = err = "";
			});
			void opened.closed.then((c) => {
				if (!settled) fail(new ServiceTrouble("ended", err, c.exitStatus));
			});
		}).catch(fail);
	});
}

/** Where the daemon answers, from the service line: a port of the machine's own loopback, or nothing is connected to. */
export function loopbackEnd(base: unknown): { host: string; port: number } {
	let url: URL;
	try {
		url = new URL(String(base));
	} catch {
		throw new Error(`The other machine's pine named no address it answers at: ${String(base).slice(0, 80)}`);
	}
	const port = Number(url.port);
	const host = url.hostname === "[::1]" ? "::1" : /^127(\.\d{1,3}){3}$/.test(url.hostname) ? url.hostname : undefined;
	if (url.protocol !== "http:" || url.username || url.password || !host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`The other machine's pine says it answers at ${String(base).slice(0, 80)}, which is not a port of its own loopback. Only that is connected to.`);
	return { host, port };
}

/** Where a daemon answers through the tunnel, and its token. */
export type Daemon = { connection: Connection; host: string; port: number; token: string };
const hostHeader = (d: Daemon) => (d.host.includes(":") ? `[${d.host}]:${d.port}` : `${d.host}:${d.port}`);

/** Control API calls have a fixed deadline. Transfers and the event stream may last longer, but
 * the daemon sends an event heartbeat every 20 seconds and times out idle streams after a minute. */
export const CALL_MS = 30_000;
/** Installing, asking again, or starting the sign-in of an ACP program: a download of hundreds of megabytes, then starting it. The daemon already stops a download at 10 minutes. */
export const ACP_CALL_MS = 15 * 60_000;
const IDLE_MS = 60_000;

/** How long this control API call may wait. A caller that names a deadline keeps it. */
export function callTimeoutMs(url: string, ms?: number): number {
	if (ms !== undefined) return ms;
	const path = url.split("?")[0] ?? url;
	return path === "/acp/add" || path === "/acp/refresh" || path === "/acp/login" ? ACP_CALL_MS : CALL_MS;
}

export class NoAnswer extends Error {}

type Request = { method: string; path: string; host: string; headers: Record<string, string>; body?: Uint8Array };
type Lifetime = { deadlineMs?: number; signal?: AbortSignal };

/** One request per channel. The timeout covers opening the channel as well as reading the answer. */
export function exchange(
	opening: Channel | Promise<Channel>,
	request: Request,
	onHead: (head: Head) => void,
	onBody: (data: Uint8Array) => void,
	{ deadlineMs, signal }: Lifetime = {},
): Promise<void> {
	return new Promise((resolve, reject) => {
		let channel: Channel | undefined;
		let finished = false;
		const finish = (error?: unknown) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			if (channel) close(channel);
			if (error === undefined) resolve();
			else reject(error);
		};
		const abort = () => finish(signal?.reason);
		const ms = deadlineMs ?? IDLE_MS;
		const timeout = () => finish(new NoAnswer(`nothing came back in ${Math.round(ms / 1000)} s`));
		let timer = setTimeout(timeout, ms);
		if (signal?.aborted) abort();
		else signal?.addEventListener("abort", abort, { once: true });

		const start = (opened: Channel) => {
			if (finished) return close(opened);
			channel = opened;
			const reader = responseReader(onHead, onBody);
			opened.onStderr(() => {});
			opened.onData((data) => {
				if (finished) return;
				try {
					if (reader.push(data)) return finish();
					if (deadlineMs === undefined && data.length) {
						clearTimeout(timer);
						timer = setTimeout(timeout, ms);
					}
				} catch (error) {
					finish(error);
				}
			});
			void opened.closed.then(() => {
				if (finished) return;
				reader.end();
				finish();
			}).catch(finish);
			if (finished) return;
			const lines = [`${request.method} ${request.path} HTTP/1.1`, `Host: ${request.host}`, "Connection: close"];
			for (const [k, v] of Object.entries(request.headers)) lines.push(`${k}: ${v}`);
			if (request.body) lines.push(`Content-Length: ${request.body.length}`);
			const head = bytes(`${lines.join("\r\n")}\r\n\r\n`);
			void opened.send(request.body ? concat(head, request.body) : head).catch(finish);
		};
		if ("then" in opening) void opening.then(start).catch(finish);
		else {
			try {
				start(opening);
			} catch (error) {
				finish(error);
			}
		}
	});
}

/** Decompress a gzip HTTP response body with a hard output size cap. */
async function gunzipBounded(bytes: Uint8Array, max: number): Promise<Uint8Array<ArrayBuffer>> {
	const ds = new DecompressionStream("gzip");
	const writer = ds.writable.getWriter();
	const reader = ds.readable.getReader();
	const parts: Uint8Array[] = [];
	let total = 0;
	const reading = (async () => {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.length;
			if (total > max) {
				await reader.cancel();
				throw new Error("the daemon sent too much data");
			}
			parts.push(value);
		}
	})();
	const writing = (async () => {
		await writer.write(bytes as Uint8Array<ArrayBuffer>);
		await writer.close();
	})();
	writing.catch(() => {});
	await reading;
	await writing;
	return concatBytes(parts, total);
}

/** Buffer one finite response. The event stream goes through `exchange` directly. */
async function buffered(
	daemon: Daemon,
	method: string,
	path: string,
	body: unknown,
	options: { max?: number; tooLarge?: () => Error; check?: (head: Head) => void; deadlineMs?: number; acceptGzip?: boolean },
) {
	const { max = MEDIA_MAX, tooLarge = () => new Error("the daemon sent too much data") } = options;
	const headers: Record<string, string> = { Authorization: `Bearer ${daemon.token}` };
	if (options.acceptGzip) headers["Accept-Encoding"] = "gzip";
	// Serialize before opening a channel: a circular value from the frame cannot go into JSON.
	const payload = body === undefined ? undefined : bytes(JSON.stringify(body));
	if (payload) headers["Content-Type"] = "application/json";
	let head!: Head;
	let size = 0;
	const parts: Uint8Array[] = [];
	await exchange(
		daemon.connection.forward(daemon.host, daemon.port),
		{ method, path, host: hostHeader(daemon), headers, body: payload },
		(h) => {
			head = h;
			options.check?.(h);
			if (Number(h.headers["content-length"]) > max) throw tooLarge();
		},
		(data) => {
			size += data.length;
			if (size > max) throw tooLarge();
			parts.push(data);
		},
		{ deadlineMs: options.deadlineMs },
	);
	// A fragmented file can have more pieces than a variadic call can take.
	return { status: head.status, headers: head.headers, type: head.headers["content-type"] ?? "", bytes: concatBytes(parts, size) };
}

/** Shared JSON/base64 + gzip response decoding for control API calls (SSH tunnel and native access). */
export async function decodeCallResponse(
	status: number,
	type: string,
	encoding: string | undefined,
	raw: Uint8Array,
): Promise<{ ok: boolean; status: number; data: any }> {
	const got = /\bgzip\b/i.test(encoding ?? "") && raw.length ? await gunzipBounded(raw, MEDIA_MAX) : raw;
	const ok = status >= 200 && status < 300;
	if (type.startsWith("application/json")) {
		let data: unknown = {};
		try {
			data = JSON.parse(text.decode(got));
		} catch {}
		return { ok, status, data };
	}
	return { ok, status, data: { mime: type, base64: base64(got) } };
}

/** Shared control API transport error formatter. */
export function callError(e: unknown): { ok: false; status: 0; data: { error: string } } {
	if (e instanceof NoAnswer) {
		return { ok: false, status: 0, data: { error: `pine does not answer (${e.message}). Its daemon on that machine may be stuck: try again, or Disconnect and connect again.` } };
	}
	return { ok: false, status: 0, data: { error: `pine does not answer (${e instanceof Error ? e.message : e})` } };
}

/** One call of the control API in the owner's name, answered as desktop/electron/daemon.ts's `callDaemon` answers. */
export async function callDaemon(daemon: Daemon | undefined, method: string, url: string, body?: unknown, ms?: number): Promise<{ ok: boolean; status: number; data: any }> {
	if (!daemon) return { ok: false, status: 503, data: { error: "pine is not running yet" } };
	if ((method !== "GET" && method !== "POST") || typeof url !== "string" || !daemonPath(url)) return { ok: false, status: 400, data: { error: "not a call of the control API" } };
	try {
		const { status, type, headers, bytes: raw } = await buffered(daemon, method, url, body, { deadlineMs: callTimeoutMs(url, ms), acceptGzip: true });
		return await decodeCallResponse(status, type, headers["content-encoding"], raw);
	} catch (e) {
		return callError(e);
	}
}

/** Why a media request is not answered with bytes, in the words of the desktop's statuses (404, 415). */
export class MediaRefused extends Error {}

export const mediaTooLarge = (max: number) => new MediaRefused(`not shown: it is larger than ${Math.round(max / 1024 / 1024)} MB`);

/** Only what is drawn or played, never a drawing (SVG), which can carry scripts. */
export function checkMediaHead(status: number, type: string, length: number | undefined, max: number): void {
	if (status < 200 || status > 299) throw new MediaRefused("not found");
	const lower = type.trim().toLowerCase();
	if (!/^(image|video|audio)\//.test(lower) || lower.startsWith("image/svg")) {
		throw new MediaRefused("not shown: it is not a picture, a video or a sound");
	}
	if (length !== undefined && Number.isFinite(length) && length > max) throw mediaTooLarge(max);
}

/** Only what is drawn or played, never a drawing, which can carry scripts. The caller checks the path against `MEDIA`. */
export async function mediaOf(daemon: Daemon, target: string, max = MEDIA_MAX): Promise<{ type: string; bytes: Uint8Array<ArrayBuffer> }> {
	const { type, bytes } = await buffered(daemon, "GET", target, undefined, {
		max,
		tooLarge: () => mediaTooLarge(max),
		check: (head) => checkMediaHead(head.status, head.headers["content-type"] ?? "", Number(head.headers["content-length"]), max),
	});
	return { type, bytes };
}

export const downloadTooLarge = (max: number) => new Error(`download failed: larger than ${Math.round(max / 1024 / 1024)} MB`);

/** Validates a daemon download response status and MIME type, decoding JSON errors when present. */
export function decodeDownloadResponse(
	status: number,
	type: string,
	bytes: Uint8Array<ArrayBuffer>,
	disposition?: string,
): { type: string; bytes: Uint8Array<ArrayBuffer>; disposition?: string } {
	if (status < 200 || status > 299) {
		let msg = `download failed (HTTP ${status})`;
		if (type.startsWith("application/json")) {
			try {
				const parsed = JSON.parse(text.decode(bytes)) as { error?: unknown };
				if (typeof parsed.error === "string" && parsed.error) msg = parsed.error;
			} catch {}
		}
		const err = new Error(msg) as Error & { status?: number };
		err.status = status;
		throw err;
	}
	if (!type.startsWith("application/octet-stream") && !type.startsWith("application/zip")) {
		throw new Error("the daemon did not return a downloadable file");
	}
	return { type, bytes, disposition };
}

/** Download a file or ZIP archive from an allowed daemon download endpoint (`POST`). */
export async function downloadOf(daemon: Daemon, target: string, body: unknown, max = MEDIA_MAX): Promise<{ type: string; bytes: Uint8Array<ArrayBuffer>; disposition?: string }> {
	const { type, status, bytes, headers } = await buffered(daemon, "POST", target, body ?? {}, {
		max,
		tooLarge: () => downloadTooLarge(max),
	});
	return decodeDownloadResponse(status, type, bytes, headers["content-disposition"]);
}

/**
 * The daemon's live events, read until `signal` aborts and handed on in small batches, as
 * desktop/electron/daemon.ts's `followEvents` does: a lost stream is opened again a second later,
 * unless `lost`, told how many losses in a row there were, says the caller does something else.
 */
export function followEvents(daemon: Daemon, signal: AbortSignal, on: { batch(events: unknown[]): void; connection(up: boolean): void; lost?(times: number): boolean }): void {
	// Match the daemon's pending event limits. A background tab may not run its flush timer promptly.
	const MAX_EVENT = 4 * 1024 * 1024;
	let batch: unknown[] = [];
	let batchSize = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const flush = () => {
		clearTimeout(timer);
		timer = undefined;
		if (batch.length && !signal.aborted) on.batch(batch);
		batch = [];
		batchSize = 0;
	};
	const loop = async () => {
		let down = 0;
		let lastEventId: string | undefined;
		while (!signal.aborted) {
			try {
				let buf = "";
				const decoder = new TextDecoder();
				const headers: Record<string, string> = { Authorization: `Bearer ${daemon.token}` };
				if (lastEventId !== undefined) headers["Last-Event-ID"] = lastEventId;
				await exchange(
					daemon.connection.forward(daemon.host, daemon.port),
					{ method: "GET", path: "/events/stream?topic=%23&ids=1", host: hostHeader(daemon), headers },
					(head) => {
						if (head.status !== 200) throw new Error(`HTTP ${head.status}`);
						down = 0;
						on.connection(true);
					},
					(data) => {
						const from = Math.max(0, buf.length - 1);
						buf += decoder.decode(data, { stream: true });
						for (let i = buf.indexOf("\n\n", from); i >= 0; i = buf.indexOf("\n\n")) {
							if (i > MAX_EVENT) throw new Error("the event is too large");
							const block = buf.slice(0, i);
							buf = buf.slice(i + 2);
							let dataLine: string | undefined;
							for (const line of block.split("\n")) {
								if (line.startsWith("id: ")) {
									const id = line.slice(4).trim();
									if (/^\d+$/.test(id)) lastEventId = id;
								} else if (line.startsWith("data: ")) {
									dataLine = line.slice(6);
								}
							}
							if (dataLine === undefined) continue;
							try {
								batch.push(JSON.parse(dataLine));
							} catch {
								continue;
							}
							batchSize += block.length;
							if (batch.length >= 2000 || batchSize >= MAX_EVENT) flush();
							else timer ??= setTimeout(flush, 12);
						}
						if (buf.length > MAX_EVENT) throw new Error("the event is too large");
					},
					{ signal },
				);
			} catch {
				// fall through to the retry
			}
			flush();
			if (signal.aborted) return;
			on.connection(false);
			if (on.lost?.(++down)) return;
			await new Promise((r) => setTimeout(r, 1000));
		}
	};
	void loop();
}
