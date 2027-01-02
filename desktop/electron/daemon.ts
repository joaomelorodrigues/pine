// What the page may ask the daemon for, and how it is asked: one control API call, a picture,
// video or sound served straight from the daemon, the live events in small batches, and the page's
// content security policy. Whoever holds the daemon's token (the app's main process) makes these
// calls for the page with these rules. No Electron here: plain Node, given the daemon's address
// and token.

/** Where a daemon answers and the token it takes. */
export interface Daemon {
	base: string;
	token: string;
}

/** What a call of the control API comes back as: JSON, or a picture as bytes and their kind. */
export interface CallResult {
	ok: boolean;
	status: number;
	data: any;
}

/** Control API calls have a fixed deadline so a half-open SSH tunnel fails cleanly instead of hanging. */
export const CALL_TIMEOUT_MS = 30_000;
/** Installing, asking again, or starting the sign-in of an ACP program: a download of hundreds of megabytes, then starting it. The daemon already stops a download at 10 minutes. */
export const ACP_CALL_TIMEOUT_MS = 15 * 60_000;
/** Event stream silence limit: the daemon sends `: ping` every 20 s, so 45 s of silence means a dead socket. */
export const STREAM_IDLE_MS = 45_000;

/** How long this control API call may wait. A caller that names a deadline keeps it. */
export function callTimeoutMs(url: string, timeoutMs?: number): number {
	if (timeoutMs !== undefined) return timeoutMs;
	const path = url.split("?")[0] ?? url;
	return path === "/acp/add" || path === "/acp/refresh" || path === "/acp/login" ? ACP_CALL_TIMEOUT_MS : CALL_TIMEOUT_MS;
}

/** One call of the control API in the owner's name. The page never holds the token. */
export async function callDaemon(daemon: Daemon | undefined, method: string, url: string, body?: unknown, timeoutMs?: number): Promise<CallResult> {
	if (!daemon) return { ok: false, status: 503, data: { error: "pine is not running yet" } };
	if ((method !== "GET" && method !== "POST") || typeof url !== "string" || !url.startsWith("/") || url.startsWith("//")) return { ok: false, status: 400, data: { error: "not a call of the control API" } };
	const wait = callTimeoutMs(url, timeoutMs);
	try {
		const res = await fetch(daemon.base + url, {
			method,
			headers: { authorization: `Bearer ${daemon.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
			body: body !== undefined ? JSON.stringify(body) : undefined,
			...(wait > 0 ? { signal: AbortSignal.timeout(wait) } : {}),
		});
		const type = res.headers.get("content-type") ?? "";
		if (res.status === 204 || res.status === 205) {
			void res.body?.cancel().catch(() => {});
			return { ok: res.ok, status: res.status, data: {} };
		}
		if (/^application\/(?:[^;\s]+\+)?json(?:\s*;|$)/i.test(type.trim())) {
			const text = await res.text();
			if (!text.trim()) return { ok: res.ok, status: res.status, data: {} };
			try {
				return { ok: res.ok, status: res.status, data: JSON.parse(text) };
			} catch (e) {
				return {
					ok: false,
					status: res.ok ? 502 : res.status,
					data: { error: `invalid JSON from pine (${e instanceof Error ? e.message : e})` },
				};
			}
		}
		// A picture: bytes and their kind.
		return { ok: res.ok, status: res.status, data: { mime: type, base64: Buffer.from(await res.arrayBuffer()).toString("base64") } };
	} catch (e) {
		return { ok: false, status: 0, data: { error: `pine does not answer (${e instanceof Error ? e.message : e})` } };
	}
}

const PEER_PREFIX = String.raw`(?:\/peers\/proxy\/[^/]+)?`;
const AGENT_PATH = String.raw`${PEER_PREFIX}\/agents\/[^/]+`;

const ARTIFACT_MEDIA = [
	new RegExp(`^${PEER_PREFIX}\\/artifacts\\/[A-Za-z0-9_-]{8,64}$`),
	new RegExp(`^${PEER_PREFIX}\\/shares\\/remote\\/[^/]+\\/artifacts\\/[A-Za-z0-9_-]{8,64}$`),
	new RegExp(`^${PEER_PREFIX}\\/peers\\/[^/]+\\/artifacts\\/[A-Za-z0-9_-]{8,64}$`),
];

/** What the page may show straight from the daemon: pictures, videos and sounds (plus safe artifact downloads). Nothing else is served this way. */
export const MEDIA = [
	new RegExp(`^${PEER_PREFIX}\\/media\\/tool\\/[^/]+$`),
	new RegExp(`^${PEER_PREFIX}\\/media\\/share\\/[A-Za-z0-9_-]{8,64}\\.[a-z0-9]{2,5}$`),
	new RegExp(`^${PEER_PREFIX}\\/shares\\/remote\\/[^/]+\\/media$`),
	...ARTIFACT_MEDIA,
	new RegExp(`^${PEER_PREFIX}\\/tasks\\/\\d+\\/images\\/\\d+$`),
	new RegExp(`^${AGENT_PATH}\\/image$`),
	new RegExp(`^${AGENT_PATH}\\/browser\\/frame$`),
	new RegExp(`^${AGENT_PATH}\\/computer\\/frame$`),
	new RegExp(`^${AGENT_PATH}\\/simulator\\/frame$`),
	new RegExp(`^${AGENT_PATH}\\/simulator\\/chrome$`),
	new RegExp(`^${AGENT_PATH}\\/design\\/asset$`),
	/^\/home\/media$/,
];

/** What the page may download as raw bytes or a ZIP archive from the daemon. Nothing else is downloaded this way. */
export const DOWNLOAD = [
	new RegExp(`^${AGENT_PATH}\\/view\\/download$`),
	new RegExp(`^${AGENT_PATH}\\/design\\/export$`),
	new RegExp(`^${AGENT_PATH}\\/export$`),
	/^\/home\/download$/,
];

/** Whether a path is an allowed daemon download endpoint (no traversal, query, or control characters). */
export const isDownloadPath = (url: unknown): url is string =>
	typeof url === "string" && url.length <= 4096 && !/[\s\0-\x1f\x7f?#]/.test(url) && !/(?:^|\/)\.\.(?:\/|$)/.test(url) && DOWNLOAD.some((r) => r.test(url));

/** Keep only a safe basename for a downloaded file. */
export function cleanDownloadName(raw: unknown): string {
	const text = typeof raw === "string" ? raw.replace(/[\0-\x1f\x7f]/g, "").trim() : "";
	const base = text.split(/[\\/]/).filter(Boolean).pop() ?? "";
	if (!base || base === "." || base === "..") return "download";
	return base.slice(0, 200);
}

/**
 * Default filename shown in the save dialog for a remote download: the file's own name for a
 * single regular file, or `<folder>.zip` / `<common-parent>.zip` / `<root>.zip` for folders and
 * multi-file selections (deduplicating items nested inside a selected folder).
 */
export function suggestedDownloadName(paths: string[], isDir: (path: string) => boolean, root?: string): string {
	const ordered = [...new Set(paths.filter(Boolean))].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
	const kept: string[] = [];
	for (const p of ordered) {
		if (kept.some((k) => isDir(k) && p.startsWith(`${k}/`))) continue;
		kept.push(p);
	}
	if (!kept.length) return "download";
	const nameOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);
	if (kept.length === 1 && !isDir(kept[0])) return cleanDownloadName(nameOf(kept[0]));
	if (kept.length === 1) return cleanDownloadName(`${nameOf(kept[0])}.zip`);
	let common = kept[0].split("/").slice(0, -1);
	for (let i = 1; i < kept.length && common.length; i++) {
		const parts = kept[i].split("/").slice(0, -1);
		let k = 0;
		while (k < common.length && k < parts.length && common[k] === parts[k]) k++;
		common = common.slice(0, k);
	}
	const base = common.length ? common[common.length - 1] : root ? root.replace(/[/\\]+$/, "").split(/[/\\]/).pop() : "";
	return cleanDownloadName(`${base || "files"}.zip`);
}

/** Extract a safe filename from a Content-Disposition header when present. */
export function dispositionName(header: string | null | undefined): string | undefined {
	if (!header) return undefined;
	const star = /filename\*\s*=\s*UTF-8''([^;\s]+)/i.exec(header);
	if (star) {
		try {
			return cleanDownloadName(decodeURIComponent(star[1]));
		} catch {
			// fall through to plain filename
		}
	}
	const plain = /filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\s]+)/i.exec(header);
	const raw = plain?.[1] ?? plain?.[2];
	return raw ? cleanDownloadName(raw) : undefined;
}

const OLDER_DAEMON_DOWNLOAD = "The remote pine daemon is older and does not support this download yet. Update pine on that machine (`pine update`) and reconnect.";

/** Fallback for older remote daemons that predate `/view/download` and `/home/download`: single media or text files still download cleanly. */
async function fallbackDownload(daemon: Daemon, url: string, body: unknown): Promise<{ response: Response; filename?: string; contentType: string }> {
	const rec = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
	const auth = { authorization: `Bearer ${daemon.token}` };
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
		const filename = cleanDownloadName(singlePath);
		const mediaRes = await fetch(daemon.base + mediaUrl, { headers: auth });
		if (mediaRes.ok) {
			const type = mediaRes.headers.get("content-type") ?? "application/octet-stream";
			if (/^(image|video|audio)\//.test(type) && !type.startsWith("image/svg")) {
				return { response: mediaRes, filename, contentType: type };
			}
		}
		void mediaRes.body?.cancel().catch(() => {});
		const textRes = await fetch(daemon.base + fileUrl, { headers: auth });
		if (textRes.ok && (textRes.headers.get("content-type") ?? "").startsWith("application/json")) {
			const data = (await textRes.json().catch(() => ({}))) as { text?: unknown; binary?: boolean; truncated?: boolean; secret?: boolean };
			if (data.secret) throw new Error(`${singlePath} holds secrets and is not downloaded`);
			if (!data.binary && !data.truncated && typeof data.text === "string") {
				return { response: new Response(data.text, { status: 200, headers: { "content-type": "application/octet-stream" } }), filename, contentType: "application/octet-stream" };
			}
		} else {
			void textRes.body?.cancel().catch(() => {});
		}
	}

	throw new Error(OLDER_DAEMON_DOWNLOAD);
}

/** Stream a file or ZIP archive from an allowed daemon download endpoint. */
export async function downloadFromDaemon(daemon: Daemon | undefined, url: string, body: unknown): Promise<{ response: Response; filename?: string; contentType: string }> {
	if (!daemon) throw new Error("pine is not running yet");
	if (!isDownloadPath(url)) throw new Error("not a download endpoint");
	const res = await fetch(daemon.base + url, {
		method: "POST",
		headers: { authorization: `Bearer ${daemon.token}`, "content-type": "application/json" },
		body: JSON.stringify(body ?? {}),
	});
	const contentType = res.headers.get("content-type") ?? "";
	if (!res.ok) {
		let msg = `download failed (HTTP ${res.status})`;
		if (contentType.startsWith("application/json")) {
			const data = (await res.json().catch(() => ({}))) as { error?: unknown };
			if (typeof data.error === "string" && data.error) msg = data.error;
		} else {
			void res.body?.cancel().catch(() => {});
		}
		if (res.status === 404 && msg === "not found") return fallbackDownload(daemon, url, body);
		throw new Error(msg);
	}
	if (!["application/octet-stream", "application/zip", "application/pdf", "image/png"].some((m) => contentType.startsWith(m))) {
		void res.body?.cancel().catch(() => {});
		throw new Error("the daemon did not return a downloadable file");
	}
	return { response: res, filename: dispositionName(res.headers.get("content-disposition")), contentType };
}

/** Diagnostic details emitted via `onReject` when `mediaFromDaemon` masks or refuses a request (dev/preview logging only). */
export interface MediaRejection {
	reason: "not-allowed" | "upstream" | "mime" | "network";
	pathname: string;
	upstreamStatus?: number;
	detail?: string;
}

/** One-line diagnostic format for dev/preview `mediaFromDaemon` rejections. */
export function formatMediaRejection(info: MediaRejection): string {
	const status = info.upstreamStatus !== undefined ? ` upstream=${info.upstreamStatus}` : "";
	const detail = info.detail ? ` (${info.detail})` : "";
	return `${info.reason}${status} ${info.pathname}${detail}`;
}

/** One of the daemon's media, by its path on the daemon (and the query that goes with it). */
export async function mediaFromDaemon(
	daemon: Daemon | undefined,
	method: string,
	pathname: string,
	search: string,
	range?: string,
	signal?: AbortSignal,
	onReject?: (info: MediaRejection) => void,
): Promise<Response> {
	if (!daemon || (method !== "GET" && method !== "HEAD") || !MEDIA.some((m) => m.test(pathname))) {
		if (onReject) {
			const detail = !daemon ? "no daemon" : method !== "GET" && method !== "HEAD" ? `method ${method}` : "path not in MEDIA allowlist";
			onReject({ reason: "not-allowed", pathname, detail });
		}
		return new Response("not found", { status: 404 });
	}
	try {
		const headers: Record<string, string> = { authorization: `Bearer ${daemon.token}` };
		if (range) headers.range = range;
		const res = await fetch(daemon.base + pathname + search, { headers, ...(signal ? { signal } : {}) });
		if (res.status === 416) {
			const contentRange = res.headers.get("content-range");
			void res.body?.cancel().catch(() => {});
			return new Response(null, {
				status: 416,
				headers: {
					"accept-ranges": "bytes",
					...(contentRange ? { "content-range": contentRange } : {}),
					"cache-control": "no-store",
					"x-content-type-options": "nosniff",
				},
			});
		}
		if (!res.ok) {
			// Plain upstream 404s (e.g. deleted workspace images in old chats or unready preview frames)
			// pass through unmasked; only log statuses that mediaFromDaemon masks as 404.
			if (onReject && res.status !== 404) {
				const snippet = (await res.text().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 200) || undefined;
				onReject({ reason: "upstream", pathname, upstreamStatus: res.status, detail: snippet });
			} else {
				void res.body?.cancel().catch(() => {});
			}
			return new Response("not found", { status: 404 });
		}
		const type = res.headers.get("content-type") ?? "application/octet-stream";
		const lower = type.trim().toLowerCase();
		const disposition = res.headers.get("content-disposition") ?? "";
		const isArtifactRoute = ARTIFACT_MEDIA.some((m) => m.test(pathname));
		const isSafeAttachment = isArtifactRoute && /^attachment\b/i.test(disposition.trim());
		const isActiveMime = /^(?:text\/html|application\/xhtml\+xml|image\/svg\+xml|(?:text|application)\/(?:x-)?javascript|application\/ecmascript)\b/.test(lower);
		// Only what is drawn or played inline, or a non-active attachment download on an artifact route.
		if (isSafeAttachment) {
			if (isActiveMime) {
				void res.body?.cancel().catch(() => {});
				onReject?.({ reason: "mime", pathname, upstreamStatus: res.status, detail: type });
				return new Response("not shown", { status: 415 });
			}
		} else if (!/^(image|video|audio)\//.test(lower) || lower.startsWith("image/svg")) {
			void res.body?.cancel().catch(() => {});
			onReject?.({ reason: "mime", pathname, upstreamStatus: res.status, detail: type });
			return new Response("not shown", { status: 415 });
		}
		// Forward byte-range headers (`206`, `Accept-Ranges`, `Content-Range`, `Content-Length`) so `<video>`
		// and `<audio>` play and seek cleanly over `pine-media://` (`stream: true`) without re-fetching from 0.
		const outHeaders: Record<string, string> = {
			"content-type": type,
			"cache-control": "no-store",
			"x-content-type-options": "nosniff",
			...(isSafeAttachment ? { "content-disposition": disposition } : {}),
		};
		const acceptRanges = res.headers.get("accept-ranges");
		if (acceptRanges) outHeaders["accept-ranges"] = acceptRanges;
		const contentRange = res.headers.get("content-range");
		const partial = res.status === 206 && Boolean(contentRange);
		if (partial && contentRange) outHeaders["content-range"] = contentRange;
		const size = res.headers.get("content-length");
		if (size) outHeaders["content-length"] = size;
		const status = partial ? 206 : 200;
		if (method === "HEAD") {
			void res.body?.cancel().catch(() => {});
			return new Response(null, { status, headers: outHeaders });
		}
		return new Response(res.body, { status, headers: outHeaders });
	} catch (err) {
		if (!signal?.aborted) onReject?.({ reason: "network", pathname, detail: err instanceof Error ? err.message : String(err) });
		return new Response("not found", { status: 404 });
	}
}

/** What the reader of the event stream tells its caller. */
export interface EventHandlers {
	/** A few events at a time. */
	batch(events: unknown[]): void;
	/** The stream was opened (true) or was lost (false). */
	connection(up: boolean): void;
	/** After each loss, with how many in a row: true stops the reading (the caller does something else about it). */
	lost?(times: number): boolean;
}

/**
 * The daemon's live events, read until `signal` aborts and handed on in small batches: a model that
 * writes fast sends a hundred events a second, and each as a message of its own would keep the
 * page busy with the post office. A lost stream is opened again a second later.
 */
export function followEvents(daemon: Daemon, signal: AbortSignal, on: EventHandlers, idleMs = STREAM_IDLE_MS): void {
	let batch: unknown[] = [];
	let timer: NodeJS.Timeout | undefined;
	const flush = () => {
		timer = undefined;
		if (batch.length && !signal.aborted) on.batch(batch);
		batch = [];
	};
	const loop = async () => {
		let down = 0;
		let lastEventId: string | undefined;
		while (!signal.aborted) {
			const attempt = new AbortController();
			const onOuterAbort = () => attempt.abort();
			signal.addEventListener("abort", onOuterAbort, { once: true });
			let idle: NodeJS.Timeout | undefined;
			const armIdle = () => {
				if (idle) clearTimeout(idle);
				if (idleMs > 0) idle = setTimeout(() => attempt.abort(), idleMs);
			};
			try {
				armIdle();
				const headers: Record<string, string> = { authorization: `Bearer ${daemon.token}` };
				if (lastEventId !== undefined) headers["last-event-id"] = lastEventId;
				const res = await fetch(`${daemon.base}/events/stream?topic=%23&ids=1`, { headers, signal: attempt.signal });
				if (!res.ok || !res.body) {
					void res.body?.cancel().catch(() => {});
					throw new Error(`HTTP ${res.status}`);
				}
				down = 0;
				on.connection(true);
				armIdle();
				let buf = "";
				const decoder = new TextDecoder();
				for await (const chunk of res.body as any) {
					armIdle();
					// Only the last newline could start a delimiter across two chunks.
					const start = Math.max(0, buf.length - 1);
					buf += decoder.decode(chunk, { stream: true });
					for (let i = buf.indexOf("\n\n", start); i >= 0; i = buf.indexOf("\n\n")) {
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
							timer ??= setTimeout(flush, 12);
						} catch {
							// A malformed frame is skipped; the stream goes on.
						}
					}
				}
			} catch {
				// fall through to the retry
			} finally {
				if (idle) clearTimeout(idle);
				signal.removeEventListener("abort", onOuterAbort);
			}
			if (signal.aborted) return;
			on.connection(false);
			down++;
			if (on.lost?.(down)) return;
			await new Promise((r) => setTimeout(r, 1000));
		}
	};
	void loop();
}

/**
 * The page's content security policy. `media` are the sources pictures, video and sound come from
 * besides the page's own origin (the app's scheme for them by default); `connect` adds to where the
 * page may connect (a development server's socket for reloading); `script` adds to where scripts
 * come from (the nonce of the scripts a development server writes into the page).
 */
export function pageCsp(opts: { media?: string[]; connect?: string[]; script?: string[]; style?: string[]; frame?: string[] } = {}): string {
	const media = (opts.media ?? ["pine-media:"]).map((s) => ` ${s}`).join("");
	const frame = opts.frame?.length ? opts.frame.join(" ") : "'none'";
	const connect = (opts.connect ?? []).map((s) => ` ${s}`).join("");
	const script = (opts.script ?? []).map((s) => ` ${s}`).join("");
	const style = (opts.style ?? []).map((s) => ` ${s}`).join("");
	return [
		"default-src 'none'",
		`script-src 'self'${script}`,
		// The editor writes its styles into the page as it goes.
		`style-src 'self' 'unsafe-inline'${style}`,
		// No address on the web: a picture an answer points at is fetched by the daemon, on a click.
		`img-src 'self' data: blob:${media}`,
		`media-src 'self' blob:${media}`,
		"font-src 'self' data:",
		`connect-src 'self'${connect}`,
		"base-uri 'none'",
		"form-action 'none'",
		`frame-src ${frame}`,
		"object-src 'none'",
	].join("; ");
}

/**
 * The policy of the frame a view of the owner's runs in (view.html, src/view-frame.ts): scripts from the
 * app and from the view's own code (a blob the frame makes of it), and nothing else. No address at all:
 * not the daemon, not the web, not a frame of its own. With the frame's sandbox (scripts only, an opaque
 * origin) the view reaches neither the bridge nor the page's storage, and can tell nobody what it saw.
 */
export const VIEW_CSP = [
	"default-src 'none'",
	"script-src 'self' blob:",
	"style-src 'self' 'unsafe-inline'",
	"img-src data: blob:",
	"font-src 'self' data:",
	"connect-src 'none'",
	"media-src 'none'",
	"worker-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-src 'none'",
	"object-src 'none'",
].join("; ");

/**
 * The policy of the sandboxed artboard frame (design.html, src/design-frame.ts): pine's own
 * bundled frame script (`'self'`) plus local `blob:` scripts created by the frame for the design's
 * own JavaScript (and `'unsafe-eval'` for single-file React/template exports), matching VIEW_CSP's
 * opaque-origin sandbox model. No remote scripts, no network access at all (`connect-src 'none'`),
 * no nested frames, no workers, no forms. All parent communication runs over a private MessageChannel
 * port transferred at boot so design scripts cannot spoof host messages.
 */
export const DESIGN_CSP = [
	"default-src 'none'",
	"script-src 'self' blob: 'unsafe-eval'",
	"style-src 'self' 'unsafe-inline' blob: data:",
	"img-src data: blob:",
	"font-src 'self' data: blob:",
	"connect-src 'none'",
	"media-src data: blob:",
	"worker-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
	"frame-src 'none'",
	"object-src 'none'",
].join("; ");

/**
 * The policy of the sandboxed interactive Canvas frame (canvas.html, src/design-frame.ts):
 * keeps the opaque-origin iframe boundary (`sandbox="allow-scripts allow-modals allow-pointer-lock"`,
 * never `allow-same-origin`, zero access to Pine's preload bridge or daemon token), while enabling
 * modern web & WASM apps: CDN scripts/modules, WebAssembly (`'wasm-unsafe-eval'`), Web Workers
 * (`worker-src blob:`), `fetch()` of local `blob:`/`data:` assets, outbound `https:`/`wss:`,
 * local `ws://localhost:*` streams, and `https:` embeds (`frame-src https:`). Plain `http:` stays
 * blocked directly so cloud metadata (`169.254.169.254`) and Pine's loopback HTTP control port are
 * unreachable from the frame; localhost/LAN HTTP goes through daemon-gated `window.pine.fetch`.
 */
export const CANVAS_CSP = [
	"default-src 'none'",
	"script-src 'self' blob: 'unsafe-eval' 'wasm-unsafe-eval' https:",
	"style-src 'self' 'unsafe-inline' blob: data: https:",
	"img-src data: blob: https:",
	"font-src 'self' data: blob: https:",
	"media-src data: blob: https:",
	"connect-src data: blob: https: wss: ws://localhost:* ws://127.0.0.1:*",
	"worker-src blob:",
	"frame-src https:",
	"object-src 'none'",
	"base-uri 'none'",
	"form-action 'none'",
].join("; ");

/**
 * What the system lets a page do.
 * - App main frame at its own origin: `clipboard-sanitized-write` (Copy buttons, Copy Last Answer, terminal)
 *   and user-initiated `fullscreen` (`<video>` players).
 * - Sandboxed Canvas frame (`<origin>/canvas.html` only): user-initiated `fullscreen` and `pointerLock`
 *   (so games/emulators/3D scenes work natively).
 * Neither reads system data. `view.html`, `design.html`, agent browser tabs (`appWindow` false), any other
 * origin, `automatic-fullscreen`, and every sensitive permission (camera, microphone, geolocation, reading
 * the clipboard, notifications, fileSystem, etc.) stay refused.
 */
export function pagePermits(permission: string, opts: { appWindow: boolean; isMainFrame?: boolean; requestingUrl?: string; origin: string }): boolean {
	if (!opts.appWindow || !opts.origin) return false;
	let u: URL;
	try {
		u = new URL(opts.requestingUrl ?? "");
	} catch {
		return false;
	}
	if (`${u.protocol}//${u.host}` !== opts.origin) return false;
	if (opts.isMainFrame) {
		return permission === "clipboard-sanitized-write" || permission === "fullscreen";
	}
	if (u.pathname.toLowerCase() === "/canvas.html") {
		return permission === "fullscreen" || permission === "pointerLock";
	}
	return false;
}
