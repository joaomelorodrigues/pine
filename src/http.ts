import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { pipeline } from "node:stream/promises";
import { gzipSync } from "node:zlib";
import { createWebSocketStream, WebSocketServer } from "ws";
import { type AcpLimit, modelsOf, readAcp, cannotRun as acpCannot } from "./acp.ts";
import { type AcpProgress, AcpSignIns, available as acpAvailable, install as acpInstall, OFFERED as ACP_OFFERED, remove as acpRemove, usersOf as acpUsers } from "./acp-install.ts";
import { checkAgentId } from "./admin.ts";
import { checkNewAgent, instructionsWith } from "./agent-admin.ts";
import { CodeNeeded, type Vault } from "./vault.ts";
import { exportAgentBundle, exportAgentBundleZipEntries, inspectAgentExport, MAX_IMPORT_ZIP_BYTES, previewExportAgentBundle } from "./agent-bundle.ts";
import { addCatalog, CatalogNotFoundError, listCatalogs, refreshCatalog, removeCatalog, searchCatalog, setCatalogEnabled } from "./agent-catalog.ts";
import { advanceCatalogBase, inspectCatalogSync, stageUpstreamBundle } from "./catalog-sync.ts";
import { cloneP2PCatalogAgent, invokeP2PCatalogAgent, listP2PCatalogs, type P2PSourceKind, refreshP2PCatalogs } from "./p2p-catalog.ts";
import { chromeState, connectChrome, disconnectChrome } from "./chrome.ts";
import { MediaThumbs, parseThumbWidth } from "./media-thumbs.ts";
import { latestRelease, recentReleases, releaseByTag, releaseMedia, releaseTimeline } from "./releases.ts";
import type { Notices } from "./notices.ts";
import type { AgentManager } from "./agents.ts";
import { mainAgentId, type PineConfig, purposeOf, RESERVED_TOPICS } from "./config.ts";
import { type Approvals, isInside, realish, timingSafeEqual } from "./security.ts";
import { parsePermissionRule } from "./permissions.ts";
import type { Bus, QuestionState, State, TaskStore } from "./store.ts";
import { addServer, listServers, removeServer, updateServer } from "./mcp-config.ts";
import { branchBase, changes, diffOf, DownloadError, git, isSha, type DownloadPlan, listDir, MAX_EDIT, prepareDownload, prepareHomeDownload, readText, findFiles, grepFiles, homeFile, homePlaces, homeTree } from "./workspace-view.ts";
import { formatDesignRefsNote, isDesignPreset, isDesignScope, readDesignChips, type DesignPreset, type DesignScope } from "./design.ts";
import { isDesignExportFormat } from "./design-export.ts";
import {
	bundleWorkspaceFrame,
	createDesignFrame,
	createDesignWorkspace,
	deleteDesignFrame,
	deleteDesignWorkspace,
	duplicateDesignFrame,
	exportWorkspaceFrame,
	exportWorkspaceFrameFile,
	importDesignFile,
	importDesignFolder,
	listDesignWorkspaces,
	moveDesignWorkspace,
	readDesignWorkspace,
	readWorkspaceAsset,
	renameDesignFrame,
	renameDesignWorkspace,
	updateWorkspaceLayout,
	writeDesignFrame,
} from "./design-store.ts";
import { writeZip } from "./zip.ts";
import { type LoginRunner, OwnerApi, Refusal, settleModel } from "./owner.ts";
import type { Router } from "./router.ts";
import type { SourceHost } from "./sources.ts";
import type { PeerManager } from "./peers.ts";
import type { DaemonAccess } from "./access/daemon.ts";
import { parseAccessChange } from "./access/prefs.ts";
import { resolveMeetService } from "./peer-pairing.ts";
import { webrtcAvailable } from "./peer-transport.ts";
import { ARTIFACT_ID_RE, artifactHttpHeaders, type ArtifactStore, type ConversationArtifactMeta, type LocalArtifactRecord, safeLocalArtifactEntryPath, sniffArtifactMime, type StagedArtifactRecord } from "./artifacts.ts";
import type { ShareManager } from "./shares.ts";
import type { RemoteShareManager } from "./remote-shares.ts";
import { extractMentionedHandles, isShareRole, matchRoomAgent, parseAddressedMention, type PromptTarget } from "./live-links.ts";
import { PEER_HEADER, PeerError } from "./peer-protocol.ts";
import type { PushService } from "./push.ts";
import { pineVersion } from "./service.ts";
import { readQuotes } from "./quotes.ts";
import { readReferences } from "./references.ts";
import type { Scheduler } from "./timers.ts";
import type { PineEvent } from "./types.ts";
import { errText, expandHome, type Logger, matchesAny } from "./util.ts";
import { inRepo } from "./worktrees.ts";

const MAX_BODY = 1024 * 1024;
/** Live events held for one event stream while it replays what its client missed. */
const MAX_HELD = 2000;
/** Buffered bytes allowed on a live SSE socket before disconnecting a stalled client. */
const MAX_SSE_BUFFER = 4 * 1024 * 1024;

function drainOrClose(res: http.ServerResponse): Promise<void> {
	return new Promise((resolve) => {
		if (res.destroyed || res.writableEnded || !res.writableNeedDrain) return resolve();
		const done = () => {
			res.off("drain", done);
			res.off("close", done);
			resolve();
		};
		res.once("drain", done);
		res.once("close", done);
	});
}

function disposition(name: string, fallback: string): string {
	const clean = path.basename(name).replace(/[\r\n\0]/g, "") || fallback;
	const ascii = clean.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/^_+|_+$/g, "") || fallback;
	return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}

class HttpError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

/**
 * The one range of bytes a `Range` header asks for, within a file of `size` bytes: the first and
 * last byte, both included. `undefined` when there is no header or it is not one plain range of
 * bytes (several ranges, another unit, nonsense): the whole file is the answer then, as HTTP
 * allows. "unsatisfiable" when the range starts past the end.
 */
export function byteRange(header: string | undefined, size: number): { start: number; end: number } | "unsatisfiable" | undefined {
	const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
	if (!m || (m[1] === "" && m[2] === "")) return undefined;
	if (m[1] === "") {
		// The last n bytes.
		const n = Number(m[2]);
		if (n === 0 || size === 0) return "unsatisfiable";
		return { start: Math.max(0, size - n), end: size - 1 };
	}
	const start = Number(m[1]);
	if (m[2] !== "" && Number(m[2]) < start) return undefined;
	if (start >= size) return "unsatisfiable";
	const end = m[2] === "" ? size - 1 : Number(m[2]);
	return { start, end: Math.min(end, size - 1) };
}

/**
 * Control API and webhooks. Every request except /health and /hook/* needs the bearer token.
 * Requests that come from a web page (an Origin header, a foreign Host) are refused, so a site
 * open in a browser on this machine cannot drive the daemon.
 */
export class HttpServer {
	private cfg: PineConfig;
	private bus: Bus;
	private state: State;
	private tasks: TaskStore;
	private manager: AgentManager;
	private approvals: Approvals;
	private log: Logger;
	private token: string;
	private server?: http.Server;
	private wss?: WebSocketServer;
	private hits = new Map<string, number[]>();
	/** What an install or a new question to an ACP program is at, by the program's id, for `GET /acp`. */
	private acpBusy = new Map<string, AcpProgress>();
	/** The sign-ins to ACP programs the owner started in a UI. */
	private acpSignIns = new AcpSignIns();

	/** The usage limit a program last reported, while it has not reset. */
	private acpLimit(id: string): { limit?: AcpLimit } {
		const limit = this.manager.acp.limit(id);
		return limit && !(limit.resetsAt && limit.resetsAt <= Date.now()) ? { limit } : {};
	}
	port = 0;

	private sources?: SourceHost;
	private schedules?: Scheduler;
	private vault?: Vault;
	private peers?: PeerManager;
	private artifacts?: ArtifactStore;
	private push?: PushService;
	private access?: DaemonAccess;
	private shares?: ShareManager;
	private remoteShares?: RemoteShareManager;
	private notices?: Notices;
	private thumbs: MediaThumbs;
	/** What the owner changes about pine's setup with their own hand (src/owner.ts). */
	private owner: OwnerApi;

	constructor(deps: { cfg: PineConfig; bus: Bus; state: State; tasks: TaskStore; manager: AgentManager; approvals: Approvals; sources?: SourceHost; schedules?: Scheduler; router?: Router; peers?: PeerManager; artifacts?: ArtifactStore; push?: PushService; access?: DaemonAccess; shares?: ShareManager; remoteShares?: RemoteShareManager; log: Logger; token: string; loginRunner?: LoginRunner; notices?: Notices; vault?: Vault; tidy?: () => Promise<Record<string, unknown>> }) {
		this.vault = deps.vault;
		this.notices = deps.notices;
		this.thumbs = new MediaThumbs(deps.cfg.dataDir);
		this.sources = deps.sources;
		this.schedules = deps.schedules;
		this.peers = deps.peers;
		this.artifacts = deps.artifacts;
		this.push = deps.push;
		this.access = deps.access;
		this.shares = deps.shares;
		this.remoteShares = deps.remoteShares;
		this.owner = new OwnerApi({ cfg: deps.cfg, manager: deps.manager, sources: deps.sources, schedules: deps.schedules, router: deps.router, log: deps.log, loginRunner: deps.loginRunner, tidy: deps.tidy });
		this.cfg = deps.cfg;
		this.bus = deps.bus;
		this.state = deps.state;
		this.tasks = deps.tasks;
		this.manager = deps.manager;
		this.approvals = deps.approvals;
		this.log = deps.log;
		this.token = deps.token;
	}

	async start(): Promise<void> {
		const { host, port } = this.cfg.http!;
		this.server = http.createServer((req, res) => void this.handle(req, res));
		this.server.requestTimeout = 30_000;
		this.server.headersTimeout = 10_000;
		this.wss = new WebSocketServer({ noServer: true });
		this.server.on("upgrade", (req, socket, head) => {
			try {
				const url = new URL(req.url ?? "/", "http://pine.local");
				if (url.pathname !== "/peers/stdio" || !this.peers) {
					socket.destroy();
					return;
				}
				this.guardBrowser(req);
				const auth = req.headers.authorization ?? "";
				if (!auth.startsWith("Bearer ") || !timingSafeEqual(auth.slice(7), this.token)) {
					socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
					socket.destroy();
					return;
				}
				this.wss!.handleUpgrade(req, socket, head, (ws) => {
					const stream = createWebSocketStream(ws);
					void this.peers!.acceptStream(stream, { sshOwner: true });
				});
			} catch {
				socket.destroy();
			}
		});
		await new Promise<void>((resolve, reject) => {
			this.server!.once("error", reject);
			this.server!.listen(port, host, resolve);
		});
		this.port = (this.server.address() as any).port;
		// With port 0 the system picked one. Others ask the configuration where the control port is
		// (the browser gate never opens it).
		this.cfg.http!.port = this.port;
		this.log.info(`http listening on ${host}:${this.port}`);
	}

	async stop(): Promise<void> {
		this.acpSignIns.stopAll();
		this.owner.stop();
		this.hits.clear();
		this.wss?.close();
		this.wss = undefined;
		const server = this.server;
		if (!server) return;
		await new Promise<void>((resolve) => {
			server.close(() => resolve());
			server.closeAllConnections();
		});
	}

	private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
		const send = (status: number, body: unknown) => {
			if (res.headersSent || res.destroyed) return;
			const json = JSON.stringify(body);
			const headers = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" };
			// Asked for by the phone's app alone. What runs beside the daemon (fetch names several codings) gains nothing on the loopback.
			if (req.headers["accept-encoding"] !== "gzip" || json.length < 1400) {
				res.writeHead(status, headers);
				return void res.end(json);
			}
			zlib.gzip(json, { level: 6 }, (e, packed) => {
				if (res.headersSent || res.destroyed) return;
				res.writeHead(status, e ? headers : { ...headers, "content-encoding": "gzip", "content-length": packed.length });
				res.end(e ? json : packed);
			});
		};
		const sendPicture = async (p: { mime: string; bytes: Buffer } | undefined, widthRaw?: string | null) => {
			if (!p) return send(404, { error: "no such picture" });
			const width = parseThumbWidth(widthRaw);
			if (width) p = await this.thumbs.variant(p, width);
			if (res.headersSent || res.destroyed) return;
			const headers = { "content-type": p.mime, "accept-ranges": "bytes", "cache-control": "no-store", "x-content-type-options": "nosniff" };
			// A player that seeks in a sound or a video asks for a part of it. Over a slow road (the
			// phone's SSH channel) sending the whole file again for each seek is what makes it stall.
			const range = byteRange(req.headers.range, p.bytes.length);
			if (range === "unsatisfiable") {
				res.writeHead(416, { ...headers, "content-range": `bytes */${p.bytes.length}`, "content-length": 0 });
				res.end();
				return;
			}
			if (range) {
				res.writeHead(206, { ...headers, "content-range": `bytes ${range.start}-${range.end}/${p.bytes.length}`, "content-length": range.end - range.start + 1 });
				res.end(p.bytes.subarray(range.start, range.end + 1));
				return;
			}
			res.writeHead(200, { ...headers, "content-length": p.bytes.length });
			res.end(p.bytes);
		};
		const sendDownload = async (plan: DownloadPlan) => {
			if (res.destroyed) return;
			res.setTimeout(0);
			res.writeHead(200, {
				"content-type": plan.kind === "zip" ? "application/zip" : "application/octet-stream",
				"content-disposition": disposition(plan.name, "download"),
				"cache-control": "no-store",
				"x-content-type-options": "nosniff",
				...(plan.kind === "file" ? { "content-length": plan.size } : {}),
			});
			const gone = new AbortController();
			const onClose = () => {
				if (!res.writableEnded) gone.abort();
			};
			res.once("close", onClose);
			try {
				if (plan.kind === "file") {
					if (plan.size) {
						const stream = fs.createReadStream(plan.path, { end: plan.size - 1 });
						await pipeline(stream, res, { end: false, signal: gone.signal });
						if (stream.bytesRead !== plan.size) res.destroy();
					}
					if (!res.destroyed) res.end();
					return;
				}
				await writeZip(
					plan.entries,
					async (chunk) => {
						if (gone.signal.aborted || res.destroyed) throw new Error("download aborted");
						if (!res.write(chunk)) await drainOrClose(res);
					},
					gone.signal,
				);
				if (!res.writableEnded && !res.destroyed) res.end();
			} catch (err) {
				if (!gone.signal.aborted) {
					this.log.error("download stream failed", err);
					if (!res.destroyed) res.destroy();
				}
			} finally {
				res.off("close", onClose);
			}
		};
		try {
			const url = new URL(req.url ?? "/", "http://pine.local");
			let parts: string[];
			try {
				parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
			} catch {
				throw new HttpError(400, "invalid URL encoding");
			}
			const method = req.method ?? "GET";

			if (method === "GET" && url.pathname === "/health") return send(200, { ok: true });
			if (parts[0] === "hook" && parts.length === 2 && method === "POST") return send(202, await this.hook(parts[1], req));
			// pine's `open` in an agent's sandbox (sandbox-bin/): a web page for the owner's browser. The word in the
			// address is the conversation's and is the key. A browser never sends one: a page that names an origin is refused.
			if (parts[0] === "open" && parts.length === 2 && method === "POST") {
				const plain = (status: number, text: string) => {
					if (res.headersSent) return;
					res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
					res.end(`${text}\n`);
				};
				if (req.headers.origin !== undefined) return plain(403, "pine: refused");
				let text: string;
				try {
					text = (await this.raw(req, 8192)).toString("utf8");
				} catch {
					return plain(413, "pine: not opened: that is too long for a web address.");
				}
				const gone = new AbortController();
				res.once("close", () => res.writableEnded || gone.abort());
				const r = await this.manager.openFromSandbox(parts[1], text, gone.signal);
				return plain(r.status, r.text);
			}

			this.guardBrowser(req);
			const auth = req.headers.authorization ?? "";
			if (!auth.startsWith("Bearer ") || !timingSafeEqual(auth.slice(7), this.token)) throw new HttpError(401, "missing or wrong bearer token");

			// Owner-authenticated Control API proxy over a paired peer's PeerChannel (`/peers/proxy/<name>/...`).
			if (parts[0] === "peers" && parts[1] === "proxy" && parts.length >= 3) {
				if (!this.peers) throw new HttpError(404, "peers unavailable");
				if (method !== "GET" && method !== "POST" && method !== "HEAD") throw new HttpError(405, "method not allowed");
				const peerName = parts[2];
				const prefix = `/peers/proxy/${encodeURIComponent(peerName)}`;
				const rawPathname = url.pathname;
				const subPathname = rawPathname.startsWith(prefix) ? rawPathname.slice(prefix.length) || "/" : `/${parts.slice(3).map(encodeURIComponent).join("/")}`;
				const gone = new AbortController();
				res.once("close", () => {
					if (!res.writableEnded) gone.abort();
				});
				const mapPeerErr = (err: unknown): never => {
					if (err instanceof PeerError) {
						const code = err.code === "forbidden" ? 403 : err.code === "offline" ? 503 : err.code === "rate_limited" ? 429 : err.code === "bad_request" ? 400 : 502;
						throw new HttpError(code, err.message);
					}
					throw err;
				};
				try {
					if (method === "GET" && subPathname === "/_info") {
						res.setTimeout(0);
						return send(200, await this.peers.proxyControlInfo(peerName, gone.signal));
					}
					if (method === "GET" && subPathname === "/events/stream") {
						res.setTimeout(0);
						const lastEventId = typeof req.headers["last-event-id"] === "string" ? req.headers["last-event-id"] : undefined;
						let headersSent = false;
						await this.peers.proxyControlSse(
							peerName,
							subPathname + url.search,
							lastEventId,
							(chunk) => {
								if (res.destroyed || res.writableEnded) return;
								if (!headersSent) {
									headersSent = true;
									res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" });
								}
								res.write(chunk);
							},
							() => {
								if (!res.destroyed && !res.writableEnded) res.end();
							},
							gone.signal,
						);
						if (!headersSent && !res.destroyed && !res.writableEnded) {
							headersSent = true;
							res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", connection: "keep-alive" });
							res.write(": ok\n\n");
						}
						return;
					}
					res.setTimeout(0);
					const body = method === "POST" ? await this.raw(req, 64 * MAX_BODY) : undefined;
					const fwdHeaders: Record<string, string> = {};
					for (const h of ["content-type", "range", "accept"] as const) {
						const v = req.headers[h];
						if (typeof v === "string") fwdHeaders[h] = v;
					}
					const out = await this.peers.proxyControlHttpStream(
						peerName,
						{ method, path: subPathname + url.search, headers: fwdHeaders, body },
						gone.signal,
					);
					if (res.destroyed) {
						out.close();
						return;
					}
					const proxyHeaders: Record<string, string> = { "cache-control": "no-store" };
					let contentType = "";
					for (const [k, v] of Object.entries(out.headers)) {
						const lower = k.toLowerCase();
						if (lower === "content-type") contentType = v;
						proxyHeaders[lower] = v;
					}
					// Older peers forwarded the upstream gzip content-length alongside a decompressed JSON body.
					// Omit content-length on JSON so Node uses chunked framing instead of truncating the body,
					// while keeping exact lengths intact for media, Range requests, and file downloads.
					if (/^application\/(?:[^;\s]+\+)?json(?:\s*;|$)/i.test(contentType.trim())) {
						delete proxyHeaders["content-length"];
					}
					res.writeHead(out.status, proxyHeaders);
					if (method === "HEAD") {
						out.close();
						res.end();
						return;
					}
					try {
						for await (const chunk of out.chunks) {
							if (gone.signal.aborted || res.destroyed) break;
							if (!res.write(chunk)) await drainOrClose(res);
						}
						if (!res.writableEnded && !res.destroyed) res.end();
					} catch (err) {
						if (!gone.signal.aborted && !res.destroyed) {
							this.log.error("peer proxy stream failed", err);
							res.destroy();
						}
					}
					return;
				} catch (err) {
					mapPeerErr(err);
				}
			}

			if (method === "GET") {
				const q = url.searchParams;
				const num = (k: string) => (q.has(k) ? Number(q.get(k)) : undefined);
				if (url.pathname === "/status") return send(200, { ...this.manager.status(), agents: Object.keys(this.cfg.agents), approvals: this.approvals.pending().length, questions: this.manager.openQuestions().reduce((n, q) => n + q.asked.length, 0), bypassWhenTainted: this.cfg.security.bypassWhenTainted, version: pineVersion() });
				// The owner's own browser as the agents' browser: whether pine is connected to the browsers here, and whether one answers.
				if (url.pathname === "/chrome") return send(200, chromeState(this.cfg));
				if (url.pathname === "/vault" && this.vault) return send(200, await this.vault.state());
				// What pine has to tell or ask at a start, for every UI the same list (src/notices.ts).
				if (url.pathname === "/notices") return send(200, { notices: (await this.notices?.open()) ?? [] });
				// GitHub release highlights & cached reel thumbnails for the 0-tab What's new section.
				if (url.pathname === "/releases/list") return send(200, { releases: await recentReleases(this.cfg.home, { fresh: q.get("fresh") === "1" }) });
				if (url.pathname === "/releases/tag") return send(200, { release: await releaseByTag(this.cfg.home, q.get("tag") ?? "") });
				if (url.pathname === "/releases/latest") return send(200, { release: await latestRelease(this.cfg.home, { fresh: q.get("fresh") === "1" }) });
				if (url.pathname === "/releases/timeline") return send(200, { timeline: await releaseTimeline(this.cfg.home, { fresh: q.get("fresh") === "1" }) });
				if (url.pathname === "/releases/media") {
					const target = q.get("url") ?? "";
					return sendPicture(await releaseMedia(this.cfg.home, target), q.get("w"));
				}
				if (url.pathname === "/agents") {
					// (`modelProblem` only where there is one: why that agent's model cannot answer.)
					const problems = await this.manager.modelProblems();
					const mainId = mainAgentId(this.cfg);
					const onboarded = this.manager.onboarded();
					return send(200, Object.values(this.cfg.agents).map((a) => {
						const subs = this.sources?.subscriptionSummary(a.id);
						const scheds = this.schedules?.countFor(a.id) ?? 0;
						return { id: a.id, main: a.id === mainId, ...(a.name ? { name: a.name } : {}), description: purposeOf(a), ...(a.color ? { color: a.color } : {}), ...(a.initials ? { initials: a.initials } : {}), ...(a.shape ? { shape: a.shape } : {}), ...(a.material ? { material: a.material } : {}), ...(a.expression ? { expression: a.expression } : {}), scroll: a.scroll, notify: a.notify, workspace: a.workspace, model: a.model ?? this.cfg.defaults.model, ...(a.model ? { ownModel: true } : {}), ...(a.id === mainId && onboarded ? { onboarded: true } : {}), thinking: a.thinking, mode: a.mode, delegates: a.delegates, ...(subs?.count ? { subscriptions: subs.count } : {}), ...(scheds ? { schedules: scheds } : {}), ...(subs?.paused || a.subscriptionsPaused ? { subscriptionsPaused: true } : {}), ...(problems[a.id] ? { modelProblem: problems[a.id] } : {}) };
					}));
				}
				if (url.pathname === "/tasks") {
					const list = this.tasks.list({ agent: q.get("agent") ?? undefined, session: q.get("session") ?? undefined, status: (q.get("status") as any) ?? undefined, after: num("after"), before: num("before"), limit: num("limit") });
					return send(200, this.annotateLocalArtifacts(list));
				}
				if (url.pathname === "/tasks/search") return send(200, this.tasks.search((q.get("q") ?? "").slice(0, 200), { agent: q.get("agent") ?? undefined, limit: num("limit") }));
				if (url.pathname === "/models") return send(200, q.get("all") === "1" ? await this.manager.catalogModels() : await this.manager.availableModels());
				// Agent Client Protocol: the programs installed, and what the registry offers (read only when asked).
				if (url.pathname === "/acp") {
					const running = new Set(this.manager.acp.running());
					const installed = Object.entries(readAcp(this.cfg.home).harnesses).map(([id, e]) => ({ id, name: e.name, version: e.version, models: modelsOf(e).map((m) => `acp-${id}/${m.id}`), auth: (e.auth ?? []).map((m) => m.name ?? m.id), running: running.has(id), users: acpUsers(this.cfg, id), login: `pine acp login ${id}`, ...(e.sha256 ? { sha256: e.sha256 } : {}), ...(e.local ? { local: e.local } : {}), ...(e.signIn ? { signIn: e.signIn } : {}), ...this.acpLimit(id) }));
					return send(200, { installed, offered: Object.keys(ACP_OFFERED), ...(this.acpBusy.size ? { progress: Object.fromEntries(this.acpBusy) } : {}), signIn: this.acpSignIns.all(), ...(acpCannot() ? { cannot: acpCannot() } : {}) });
				}
				if (url.pathname === "/acp/available") return send(200, await acpAvailable(this.cfg.home, q.get("any") === "1"));
				if (url.pathname === "/mcp") return send(200, listServers(this.cfg));
				if (url.pathname === "/sources") return send(200, this.sources?.list() ?? []);
				if (url.pathname === "/ui/tabs") return send(200, this.manager.uiTabsWithTitles());
				if (url.pathname === "/ui/sidebar") return send(200, this.manager.uiSidebar());
				if (url.pathname === "/ui/brand") return send(200, this.manager.uiBrand());
				if (url.pathname === "/ui/backgrounds") return send(200, this.manager.uiBackgrounds());
				if (parts[0] === "ui" && parts[1] === "backgrounds" && parts.length === 3) return send(200, this.manager.uiBackgroundPicture(parts[2]));
				if (url.pathname === "/ui/push/info") {
					if (!this.push) throw new HttpError(404, "push unavailable");
					return send(200, this.push.info());
				}
				if (url.pathname === "/access/state") {
					if (!this.access) throw new HttpError(404, "remote access unavailable");
					return send(200, await this.access.state());
				}
				if (url.pathname === "/zones") return send(200, this.manager.zonesState());
				if (url.pathname === "/boards") return send(200, this.manager.boardList());
				if (url.pathname === "/work") return send(200, this.manager.workList());
				if (url.pathname === "/worktrees") return send(200, await this.manager.listWorktrees());
				if (url.pathname === "/git/status") return send(200, await this.manager.gitStatus(q.get("fresh") === "1"));
				if (url.pathname === "/git/branches") {
					const dir = q.get("dir");
					if (!dir) throw new HttpError(400, "dir required");
					return send(200, await this.manager.gitBranches(dir));
				}
				if (parts[0] === "boards" && parts.length === 2) {
					const found = this.manager.boardView(Number(parts[1]));
					return found ? send(200, found) : send(404, { error: "no such board" });
				}
				if (parts[0] === "tasks" && parts[2] === "transcript" && parts.length === 3) {
					const t = this.manager.transcript(Number(parts[1]), q.get("full") === "1");
					return t ? send(200, t) : send(404, { error: "no such task" });
				}
				// Pictures for a UI to show. They are never sent to a model from here.
				if (url.pathname === "/media/path") {
					const file = this.manager.mediaFile(q.get("target") ?? "");
					return file ? send(200, { path: file }) : send(404, { error: "not found" });
				}
				if (parts[0] === "media" && parts[1] === "tool" && parts.length === 3) return sendPicture(this.manager.toolImage(parts[2]), q.get("w"));
				if (parts[0] === "media" && parts[1] === "share" && parts.length === 3) return sendPicture(this.shares?.readShareMedia(parts[2]), q.get("w"));
				if (parts[0] === "artifacts" && parts.length === 2) {
					if (!this.artifacts) throw new HttpError(404, "artifacts unavailable");
					const artifactId = parts[1];
					if (!ARTIFACT_ID_RE.test(artifactId)) throw new HttpError(400, "invalid artifactId");
					const rec = this.artifacts.get(artifactId);
					if (rec) {
						this.artifacts.touch(rec.id);
						res.setTimeout(0);
						return await this.sendArtifactFile(req, res, rec, this.artifacts.blobPath(rec.id), q.get("inline") === "1");
					}
					const localRec = this.artifacts.getLocal(artifactId);
					if (!localRec) throw new HttpError(404, "artifact not found");
					this.artifacts.touchLocal(localRec.id);
					res.setTimeout(0);
					return await this.sendLocalArtifact(req, res, localRec, q.get("entry") ?? undefined, q.get("inline") === "1");
				}
				if (parts[0] === "tasks" && parts[2] === "images" && parts.length === 4) return sendPicture(this.manager.taskImage(Number(parts[1]), Number(parts[3])), q.get("w"));
				if (parts[0] === "agents" && parts.length >= 3) {
					const agentId = parts[1];
					const sub = parts[2];
					const session = q.get("session") ?? "main";
					if (sub === "image" && parts.length === 3) return sendPicture(this.manager.workspaceImage(agentId, q.get("path") ?? "", q.get("session") ?? undefined, q.get("folder") ?? undefined), q.get("w"));
					const needAgent = () => {
						if (!this.cfg.agents[agentId]) throw new HttpError(404, "no such agent");
						return agentId;
					};
					if (parts.length === 3) {
						if (sub === "sources") return send(200, this.sources?.available(needAgent(), session) ?? []);
						if (sub === "artifacts") {
							const aId = needAgent();
							const staged = (this.artifacts?.listConversation(aId, session) ?? []).map((r) => ({
								id: r.id,
								name: r.name,
								mediaType: r.mediaType,
								bytes: r.bytes,
								sha256: r.sha256,
								createdAt: r.createdAt,
								...(r.scope.kind === "conversation" && r.scope.fromAgent ? { fromAgent: r.scope.fromAgent } : {}),
								...(r.scope.kind === "conversation" && r.scope.fromPeer ? { fromPeer: r.scope.fromPeer } : {}),
							}));
							const locals = (this.artifacts?.listLocalConversation(aId, session) ?? []).map((r) => ({
								id: r.id,
								name: r.name,
								mediaType: r.mediaType,
								bytes: r.bytes,
								createdAt: r.createdAt,
								localPath: r.localPath,
								kind: r.kind,
								storage: "local" as const,
								...(typeof r.fileCount === "number" ? { fileCount: r.fileCount } : {}),
								...(r.entries?.length ? { entries: r.entries } : {}),
								...(r.fromAgent ? { fromAgent: r.fromAgent } : {}),
								...(!this.localArtifactExists(r) ? { missing: true } : {}),
							}));
							return send(200, [...staged, ...locals].sort((a, b) => a.createdAt - b.createdAt));
						}
						if (sub === "sessions") return send(200, this.manager.conversations(needAgent(), { ephemeral: q.get("ephemeral") === "1", generatedTitles: true }));
						if (sub === "open") return send(200, await this.manager.openConversation(needAgent(), session));
						if (sub === "folder") {
							const folder = this.manager.folderOf(needAgent(), session);
							const needsBypass = this.manager.folderNeedsBypass(agentId, folder);
							return send(200, { folder, ...(folder && inRepo(folder) ? { repo: true } : {}), ...(needsBypass ? { needsBypass } : {}), workspace: this.cfg.agents[agentId].workspace });
						}
						if (sub === "model") return send(200, await this.manager.sessionModelInfo(needAgent(), session));
						if (sub === "thinking") return send(200, this.manager.sessionThinkingInfo(needAgent(), session));
						if (sub === "mode") return send(200, this.manager.sessionModeInfo(needAgent(), session));
						if (sub === "browser") return send(200, await this.manager.browserState(needAgent(), session));
						if (sub === "computer") return send(200, await this.manager.computerState(needAgent(), session));
						if (sub === "simulator") return send(200, await this.manager.simulatorState(needAgent(), session));
						if (sub === "programs") return send(200, this.manager.programsOf(needAgent(), session));
						if (sub === "quota") {
							const quota = await this.manager.quotaOf(needAgent(), session);
							return send(200, quota ? { quota } : {});
						}
						if (sub === "todos") return send(200, this.manager.todosOf(needAgent(), session));
						if (sub === "live") return send(200, this.manager.liveEvents(needAgent(), session));
						if (sub === "boards") return send(200, this.manager.boardsFor(needAgent(), session));
						if (sub === "goal") return send(200, { goal: this.manager.goals.get(needAgent(), session) });
						if (sub === "swarm") return send(200, { swarm: this.manager.swarms.get(needAgent(), session) });
						if (sub === "worktree") return send(200, { worktree: (await this.manager.worktreeStatus(needAgent(), session)) ?? null });
						if (sub === "nudge") return send(200, { nudge: this.manager.worktreeNudgeOf(needAgent(), session) });
						if (sub === "pinned-messages") return send(200, this.manager.pinnedMessages(needAgent()));
						if (sub === "design") return send(200, this.manager.designOf(needAgent(), session));
						if (sub === "impressions") return send(200, this.manager.sessionImpressions(needAgent(), session));
						if (sub === "canvas") {
							const aId = needAgent();
							const state = this.manager.canvas.sessionState(aId, session);
							const cursors = this.manager.canvas.listCursors(aId, session);
							return send(200, { state, cursors });
						}
						if (sub === "folders") return send(200, this.manager.folders(needAgent(), q.get("in") || undefined));
						if (sub === "export") return send(200, await inspectAgentExport(this.cfg, needAgent()));
					} else if (parts.length === 4) {
						if (sub === "browser" && parts[3] === "frame") {
							const bytes = await this.manager.browserFrame(needAgent(), session);
							return sendPicture(bytes ? { mime: "image/jpeg", bytes } : undefined);
						}
						if (sub === "computer" && parts[3] === "frame") {
							const bytes = await this.manager.computerFrame(needAgent(), session);
							return sendPicture(bytes ? { mime: "image/jpeg", bytes } : undefined);
						}
						if (sub === "simulator" && parts[3] === "frame") {
							return sendPicture(await this.manager.simulatorFrame(needAgent(), session));
						}
						if (sub === "simulator" && parts[3] === "chrome") {
							return sendPicture(await this.manager.simulatorChrome(needAgent(), session));
						}
						if (sub === "simulator" && parts[3] === "devices") {
							return send(200, await this.manager.simulatorDevices(needAgent(), session));
						}
						if (sub === "view" && (parts[3] === "turn" || parts[3] === "turndiff")) {
							const found = parts[3] === "turn" ? await this.manager.lastTurn(needAgent(), session) : await this.manager.lastTurnDiff(needAgent(), session, q.get("path") ?? "");
							if (!found) throw new HttpError(404, "nothing there");
							return send(200, found);
						}
						if (sub === "view") {
							const root = this.manager.viewRoot(agentId, session, q.get("folder") ?? undefined);
							if (!root) throw new HttpError(404, "no such agent");
							const rel = q.get("path") ?? "";
							// Which changes: from HEAD (no range), or from where a worktree's branch left its base.
							const range = q.get("range");
							if (range !== null && range !== "base") throw new HttpError(400, `range must be "base" or left out: got ${JSON.stringify(range)}`);
							const since = range === "base" && (parts[3] === "changes" || parts[3] === "diff") ? await this.sinceBase(agentId, session) : undefined;
							const from = since ? { since: since.sha } : {};
							const found = parts[3] === "find" ? { files: await findFiles(root, (q.get("q") ?? "").slice(0, 200)) } : parts[3] === "grep" ? { files: await grepFiles(root, (q.get("q") ?? "").slice(0, 200)) } : parts[3] === "changes" ? { root, ...(await changes(root, from)), worktree: await this.worktreeLine(agentId, session), ...(since ? { since } : {}) } : parts[3] === "diff" ? await diffOf(root, rel, from) : parts[3] === "tree" ? listDir(root, rel) : parts[3] === "file" ? readText(root, rel, q.has("max") ? Math.max(1, Math.min(MAX_EDIT, Math.floor(num("max") || 0))) : undefined) : undefined;
							if (!found) throw new HttpError(404, "nothing there");
							return send(200, found);
						}
						if (sub === "canvas" && parts[3] === "doc") {
							const aId = needAgent();
							const cid = q.get("id")?.trim() ?? "";
							const verRaw = q.get("version");
							const ver = verRaw !== null && verRaw !== "" ? Number(verRaw) : undefined;
							try {
								const doc = this.manager.canvas.get(aId, session, cid, Number.isInteger(ver) ? ver : undefined);
								if (!doc) throw new HttpError(404, "no such canvas");
								const cursors = this.manager.canvas.listCursors(aId, session, { surface: "canvas", targetId: doc.id });
								const capabilities = this.manager.canvasCapabilities(aId, session, doc.id);
								return send(200, { doc, cursors, capabilities });
							} catch (e) {
								if (e instanceof HttpError) throw e;
								throw new HttpError(400, errText(e));
							}
						}
						if (sub === "canvas" && parts[3] === "asset") {
							const aId = needAgent();
							const cid = q.get("id")?.trim() ?? "";
							const file = q.get("file")?.trim() ?? "";
							if (!cid || !file) throw new HttpError(400, "id and file required");
							const asset = this.manager.canvas.readAsset(aId, session, cid, file);
							if (!asset) throw new HttpError(404, "no such canvas asset");
							return send(200, { path: asset.path, mime: asset.mime, hash: asset.hash, data: asset.bytes.toString("base64") });
						}
						if (sub === "design") {
							const agentId = needAgent();
							const rawSess = q.get("session")?.trim() || undefined;
							const rawScope = q.get("scope")?.trim();
							const scope: DesignScope = isDesignScope(rawScope) ? rawScope : "agent";
							const agentRoot = this.manager.designsDir(agentId, undefined, "agent");
							if (!agentRoot) throw new HttpError(404, "no such agent");
							const sessionRoot = rawSess ? this.manager.designsDir(agentId, rawSess, "session") : undefined;
							const designsRoot = scope === "session" ? sessionRoot : agentRoot;
							if (parts[3] === "workspaces") {
								const sessList = sessionRoot ? listDesignWorkspaces(sessionRoot, "session") : [];
								const agentList = listDesignWorkspaces(agentRoot, "agent");
								return send(200, {
									root: agentRoot,
									...(sessionRoot ? { sessionRoot } : {}),
									agentRoot,
									workspaces: [...sessList, ...agentList],
								});
							}
							if (!designsRoot) throw new HttpError(400, "session required for session-scoped designs");
							if (parts[3] === "workspace") {
								const ws = readDesignWorkspace(designsRoot, q.get("name") ?? "");
								if (!ws) throw new HttpError(404, "no such design workspace");
								return send(200, { workspace: { ...ws, scope } });
							}
							if (parts[3] === "bundle") {
								const bundled = bundleWorkspaceFrame(designsRoot, q.get("workspace") ?? "", q.get("file") ?? "");
								if (!bundled) throw new HttpError(404, "no such design file");
								const clientEtag = q.get("etag");
								if (clientEtag && bundled.etag && clientEtag === bundled.etag) {
									return send(200, { unchanged: true, etag: bundled.etag });
								}
								return send(200, bundled);
							}
							if (parts[3] === "export") {
								const exported = exportWorkspaceFrame(designsRoot, q.get("workspace") ?? "", q.get("file") ?? "");
								if (!exported) throw new HttpError(404, "no such design file");
								return send(200, exported);
							}
							if (parts[3] === "asset") return sendPicture(readWorkspaceAsset(designsRoot, q.get("workspace") ?? "", q.get("file") ?? ""), q.get("w"));
						}
					}
				}
				// pine's home for the owner's file browser: a folder, a file. What holds a secret is listed, never shown.
				if (parts[0] === "home" && parts[1] === "media" && parts.length === 2) return sendPicture(this.manager.homeMedia(q.get("path") ?? ""), q.get("w"));
				if (parts[0] === "home" && parts.length === 2 && (parts[1] === "tree" || parts[1] === "file")) {
					const rel = q.get("path") ?? "";
					const found = parts[1] === "tree" ? homeTree(this.cfg.home, rel) : homeFile(homePlaces(this.cfg), rel, q.has("max") ? Math.max(1, Math.min(MAX_EDIT, Math.floor(num("max") || 0))) : undefined);
					if (!found) throw new HttpError(404, "nothing there");
					return send(200, found);
				}
				if (parts[0] === "tasks" && parts.length === 2) {
					const t = this.tasks.get(Number(parts[1]));
					return t ? send(200, t) : send(404, { error: "no such task" });
				}
				if (url.pathname === "/events") {
					let trace: number | undefined;
					if (q.has("trace")) {
						const raw = q.get("trace")?.trim() ?? "";
						const n = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
						if (!Number.isSafeInteger(n) || n < 1) throw new HttpError(400, `trace must be an event id, a positive whole number: got ${JSON.stringify(q.get("trace"))}`);
						trace = n;
					}
					return send(200, this.bus.query({ topic: q.get("topic") ?? undefined, after: num("after"), limit: num("limit"), trace }));
				}
				if (url.pathname === "/events/stream") return this.stream(req, res, q);
				if (url.pathname === "/state") return send(200, this.state.list(q.get("key") ?? "#"));
				if (url.pathname === "/approvals") return send(200, this.approvals.pending());
				if (url.pathname === "/permissions") return send(200, this.manager.permissionsList());
				if (url.pathname === "/peers") {
					if (!this.peers) throw new HttpError(404, "peers unavailable");
					return send(200, { ...this.peers.status(), remoteAgents: this.peers.allRemoteAgents() });
				}
				if (parts[0] === "peers" && parts.length === 4 && parts[2] === "artifacts" && parts[1] && parts[3]) {
					if (!this.peers) throw new HttpError(404, "peers unavailable");
					const artifactId = parts[3];
					if (!ARTIFACT_ID_RE.test(artifactId)) throw new HttpError(400, "invalid artifactId");
					res.setTimeout(0);
					const gone = new AbortController();
					const onClose = () => {
						if (!res.writableEnded) gone.abort();
					};
					res.once("close", onClose);
					try {
						const rec = await this.peers.fetchArtifact(parts[1], artifactId, gone.signal);
						res.off("close", onClose);
						return await this.sendArtifactFile(req, res, rec, this.peers.artifacts.blobPath(rec.id), q.get("inline") === "1");
					} catch (err) {
						res.off("close", onClose);
						if (err instanceof PeerError) {
							const status =
								err.code === "bad_request"
									? 400
									: err.code === "forbidden"
										? 403
										: err.code === "rate_limited"
											? 429
											: err.code === "offline"
												? 503
												: 500;
							throw new HttpError(status, err.message);
						}
						throw err;
					}
				}
				if (url.pathname === "/shares") {
					if (!this.shares) throw new HttpError(404, "shares unavailable");
					const agent = q.get("agent") || undefined;
					const session = q.get("session") || undefined;
					return send(200, {
						enabled: Boolean(this.cfg.peers.enabled),
						webrtc: webrtcAvailable(),
						service: resolveMeetService(this.cfg.peers.service),
						shares: this.shares.list(agent || session ? { agent, session } : undefined),
						remote: this.remoteShares?.list() ?? [],
						...(this.remoteShares ? { displayName: this.remoteShares.displayName() } : {}),
					});
				}
				if (parts[0] === "shares" && parts[1] === "remote" && parts[2]) {
					if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
					if (parts.length === 3) {
						const item = this.remoteShares.get(parts[2]);
						if (!item) throw new HttpError(404, "live reference not found");
						return send(200, item);
					}
					if (parts.length === 5 && parts[3] === "artifacts" && parts[4]) {
						const artifactId = parts[4];
						if (!ARTIFACT_ID_RE.test(artifactId)) throw new HttpError(400, "invalid artifactId");
						res.setTimeout(0);
						const gone = new AbortController();
						const onClose = () => {
							if (!res.writableEnded) gone.abort();
						};
						res.once("close", onClose);
						try {
							const rec = await this.remoteShares.fetchArtifact(parts[2], artifactId, gone.signal);
							res.off("close", onClose);
							return await this.sendArtifactFile(req, res, rec, this.remoteShares.artifacts.blobPath(rec.id), q.get("inline") === "1");
						} catch (err) {
							res.off("close", onClose);
							if (err instanceof PeerError) {
								const status =
									err.code === "bad_request"
										? 400
										: err.code === "forbidden"
											? 403
											: err.code === "rate_limited"
												? 429
												: err.code === "offline"
													? 503
													: 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (parts.length === 4 && parts[3] === "media") {
						const ref = q.get("ref") ?? "";
						if (!ref) throw new HttpError(400, "ref required");
						res.setTimeout(0);
						const reqWidth = parseThumbWidth(q.get("w"));
						try {
							const pic = await this.remoteShares.fetchMedia(parts[2], ref, reqWidth);
							return sendPicture(pic, reqWidth ? null : q.get("w"));
						} catch (err) {
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (parts.length === 4 && parts[3] === "canvas") {
						res.setTimeout(0);
						try {
							const resCanvas = await this.remoteShares.canvasList(parts[2]);
							return send(200, { state: { open: resCanvas.open, activeId: resCanvas.activeId, items: resCanvas.items }, cursors: resCanvas.cursors ?? [] });
						} catch (err) {
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (parts.length === 5 && parts[3] === "canvas" && parts[4] === "doc") {
						const cid = q.get("id")?.trim() ?? "";
						if (!cid) throw new HttpError(400, "id required");
						res.setTimeout(0);
						try {
							const doc = await this.remoteShares.canvasGet(parts[2], cid);
							return send(200, { doc, cursors: doc.cursors ?? [] });
						} catch (err) {
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (parts.length === 5 && parts[3] === "canvas" && parts[4] === "asset") {
						const cid = q.get("id")?.trim() ?? "";
						const file = q.get("file")?.trim() ?? "";
						if (!cid || !file) throw new HttpError(400, "id and file required");
						res.setTimeout(0);
						try {
							const asset = await this.remoteShares.canvasAsset(parts[2], cid, file);
							return send(200, { path: asset.path, mime: asset.mime, hash: asset.hash, data: asset.bytes.toString("base64") });
						} catch (err) {
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "rate_limited" ? 429 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (parts.length === 4 && parts[3] === "design") {
						res.setTimeout(0);
						try {
							return send(200, await this.remoteShares.designGet(parts[2]));
						} catch (err) {
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (parts.length === 4 && parts[3] === "boards") {
						res.setTimeout(0);
						try {
							return send(200, await this.remoteShares.boardList(parts[2]));
						} catch (err) {
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "rate_limited" ? 429 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (parts.length === 5 && parts[3] === "boards" && parts[4] === "read") {
						res.setTimeout(0);
						const boardParam = q.get("board");
						const scopeParam = q.get("scope");
						const boardScope = scopeParam === "local" || scopeParam === "agent" ? scopeParam : undefined;
						const idParam = q.get("id");
						const parsedId = idParam !== null && idParam.trim() !== "" ? Number(idParam) : undefined;
						if (parsedId !== undefined && (!Number.isInteger(parsedId) || parsedId <= 0)) {
							throw new HttpError(400, "id must be a positive integer");
						}
						try {
							return send(
								200,
								await this.remoteShares.boardRead(parts[2], {
									...(boardParam !== null ? { board: boardParam } : {}),
									...(boardScope ? { scope: boardScope } : {}),
									...(parsedId !== undefined ? { id: parsedId } : {}),
								}),
							);
						} catch (err) {
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "rate_limited" ? 429 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (parts.length === 5 && parts[3] === "a2a" && parts[4] === "card") {
						res.setTimeout(0);
						const agent = q.get("agent")?.trim() || undefined;
						try {
							return send(200, await this.remoteShares.a2aCards(parts[2], agent));
						} catch (err) {
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "rate_limited" ? 429 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
				}
				if (url.pathname === "/peers/nearby") {
					if (!this.peers) throw new HttpError(404, "peers unavailable");
					const waitParam = num("wait");
					const waitMs = waitParam !== undefined ? Math.max(0, Math.min(3000, waitParam)) : 800;
					return send(200, { peers: await this.peers.scanNearby(waitMs) });
				}
				if (url.pathname === "/peers/chats") {
					if (!this.peers) throw new HttpError(404, "peers unavailable");
					const pinned = new Set(this.manager.pinned());
					const zoneByKey = new Map<string, string>();
					for (const z of this.manager.zones()) for (const m of z.members) if (!zoneByKey.has(m)) zoneByKey.set(m, z.id);
					const archivedMap = this.manager.archived();
					const chats = this.peers.listDirectChats().map((c) => {
						const key = `${c.target}:${c.session}`;
						const zone = zoneByKey.get(key);
						const archived = archivedMap[key];
						return { ...c, pinned: pinned.has(key), ...(zone ? { zone } : {}), ...(archived !== undefined ? { archived } : {}) };
					});
					return send(200, { chats });
				}
				if (url.pathname === "/peers/chat") {
					if (!this.peers) throw new HttpError(404, "peers unavailable");
					const peer = q.get("peer") ?? "";
					const agent = q.get("agent") ?? "";
					const session = q.get("session") ?? "";
					if (!peer || !agent || !session) throw new HttpError(400, "peer, agent, and session required");
					return send(200, await this.peers.syncDirectChat(peer, agent, session));
				}
				if (url.pathname === "/catalogs") return send(200, { catalogs: listCatalogs(this.cfg) });
				if (url.pathname === "/catalogs/p2p") {
					return send(200, listP2PCatalogs(this.peers, this.remoteShares));
				}
				if (parts[0] === "catalogs" && parts[1] === "agents" && parts[3] === "status" && parts.length === 4) {
					const filesParam = q.get("files");
					const files = filesParam ? filesParam.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
					try {
						const status = await inspectCatalogSync(this.cfg, parts[2], {
							refresh: q.get("refresh") === "1" || q.get("refresh") === "true",
							includeDiff: q.get("diff") === "1" || q.get("diff") === "true",
							includeContents: q.get("contents") === "1" || q.get("contents") === "true",
							...(files?.length ? { files } : {}),
						});
						return send(200, status);
					} catch (e) {
						if (e instanceof CatalogNotFoundError) throw new HttpError(404, errText(e));
						throw new HttpError(400, errText(e));
					}
				}
				if (url.pathname === "/questions") {
					const state = q.get("status") ?? "open";
					if (!["open", "answered", "cancelled", "all"].includes(state)) throw new HttpError(400, 'status is "open" (the default), "answered", "cancelled" or "all"');
					return send(200, this.tasks.questions({ state: state === "all" ? undefined : (state as QuestionState), agent: q.get("agent") ?? undefined, session: q.get("session") ?? undefined, limit: num("limit") }));
				}
				const found = await this.owner.get(parts, q);
				if (found !== undefined) return send(200, found);
				throw new HttpError(404, "not found");
			}

			if (method === "PATCH") {
				if (parts[0] === "catalogs" && parts.length === 2) {
					const body = (await this.json(req, MAX_BODY)) as any;
					if (typeof body.enabled !== "boolean") throw new HttpError(400, "enabled (boolean) required");
					try {
						return send(200, { catalog: setCatalogEnabled(this.cfg, parts[1], body.enabled) });
					} catch (e) {
						if (e instanceof CatalogNotFoundError) throw new HttpError(404, errText(e));
						throw new HttpError(400, errText(e));
					}
				}
				throw new HttpError(405, "method not allowed");
			}

			if (method === "DELETE") {
				if (parts[0] === "catalogs" && parts.length === 2) {
					try {
						return send(200, removeCatalog(this.cfg, parts[1]));
					} catch (e) {
						if (e instanceof CatalogNotFoundError) throw new HttpError(404, errText(e));
						throw new HttpError(400, errText(e));
					}
				}
				throw new HttpError(405, "method not allowed");
			}

			if (method !== "POST") throw new HttpError(405, "method not allowed");
			// A message may carry attached files; everything else stays small.
			const isPrompt = parts[0] === "agents" && parts[2] === "prompt" && parts.length === 3;
			const isPeerChat = url.pathname === "/peers/chat";
			const isShareUpload = url.pathname === "/shares/remote/upload";
			const isShareA2ASend =
				(parts[0] === "shares" && parts[1] === "remote" && parts.length === 5 && parts[3] === "a2a" && parts[4] === "send") ||
				url.pathname === "/catalogs/p2p/invoke";
			// (So does a file's text from an editor, imported design file, or uploaded `.zip` agent bundle: room for JSON/base64.)
			const isFile =
				(parts[0] === "agents" && parts[2] === "view" && parts[3] === "write" && parts.length === 4) ||
				(parts[0] === "home" && parts[1] === "write" && parts.length === 2) ||
				(parts[0] === "agents" && parts[2] === "design" && (parts[3] === "import-file" || (parts[3] === "frame" && parts[4] === "write"))) ||
				(parts[0] === "agents" && parts[2] === "canvas" && (parts[3] === "write" || parts[3] === "patch" || parts[3] === "run-result" || (parts[3] === "host" && (parts[4] === "fetch" || parts[4] === "fs")))) ||
				(parts[0] === "shares" && parts[1] === "remote" && parts[2] === "canvas" && (parts[3] === "write" || parts[3] === "patch")) ||
				url.pathname === "/agents/import";
			const body = (await this.json(req, isPrompt || isPeerChat || isShareUpload || isShareA2ASend || isFile ? 64 * MAX_BODY : MAX_BODY)) as any;
			const changed = await this.owner.post(parts, body, () => res.setTimeout(0));
			if (changed !== undefined) return send(200, changed);
			if (url.pathname === "/images/fetch") {
				if (typeof body.url !== "string") throw new HttpError(400, "url required");
				try {
					return sendPicture(await this.manager.fetchImage(body.url));
				} catch (e) {
					throw new HttpError(502, errText(e));
				}
			}
			// Raw file or ZIP archive download of files in a conversation's folder or pine's home (owner-only).
			if (parts[0] === "agents" && parts[2] === "view" && parts[3] === "download" && parts.length === 4) {
				const root = this.manager.viewRoot(parts[1], typeof body.session === "string" && body.session ? body.session : "main", typeof body.folder === "string" ? body.folder : undefined);
				if (!root) throw new HttpError(404, "no such agent");
				return await sendDownload(prepareDownload(root, body.paths, { folderName: path.basename(root) }));
			}
			if (parts[0] === "home" && parts[1] === "download" && parts.length === 2) {
				return await sendDownload(prepareHomeDownload(homePlaces(this.cfg), body.path));
			}
			if (url.pathname === "/events") {
				if (typeof body.topic !== "string" || !body.topic) throw new HttpError(400, "topic required");
				// What pine says itself (a turn's events, a question, a changed conversation) nobody else says: a UI goes by it.
				if (/[+#]/.test(body.topic) || matchesAny(RESERVED_TOPICS, body.topic)) throw new HttpError(400, `"${body.topic}" is a topic only pine itself publishes on. Pick one of your own, for example cam/seen`);
				const e = this.bus.publish(body.topic, body.payload ?? null, { source: "api", trust: body.trust === "untrusted" ? "untrusted" : "owner" });
				return send(202, { id: e.id });
			}
			if (isPrompt) {
				if (body.wait !== false && body.cancelOnDisconnect && res.destroyed) return;
				const quotes = body.quotes === undefined ? undefined : readQuotes(body.quotes);
				if (typeof quotes === "string") throw new HttpError(400, quotes);
				const references = body.references === undefined ? undefined : readReferences(body.references);
				if (typeof references === "string") throw new HttpError(400, references);
				const designChips = body.designChips === undefined ? undefined : readDesignChips(body.designChips);
				if (typeof designChips === "string") throw new HttpError(400, designChips);
				// A message may be files, quotes, conversation references, or design chips that contribute prompt text.
				if (typeof body.prompt !== "string" || (!body.prompt && !quotes?.length && !references?.length && !(designChips?.length && formatDesignRefsNote(designChips)) && !(Array.isArray(body.attachments) && body.attachments.length))) throw new HttpError(400, "prompt required");
				const sessionName = typeof body.session === "string" && body.session ? body.session : "main";
				let target: PromptTarget | undefined;
				if (body.target && typeof body.target === "object") {
					const t = body.target as Record<string, unknown>;
					if (t.kind === "room") target = { kind: "room" };
					else if (t.kind === "local-agent" && typeof t.agent === "string" && t.agent.trim()) target = { kind: "local-agent", agent: t.agent.trim() };
					else if (t.kind === "guest-agent" && typeof t.grantId === "string" && t.grantId.trim() && typeof t.agent === "string" && t.agent.trim()) {
						target = { kind: "guest-agent", grantId: t.grantId.trim(), agent: t.agent.trim() };
					} else throw new HttpError(400, "invalid prompt target");
				}
				let cleanPrompt = body.prompt;
				let directMention = false;
				const hasAttachments = Array.isArray(body.attachments) && body.attachments.length > 0;
				const roomGuests = this.shares?.roomGuestAgents(parts[1], sessionName) ?? [];
				if (!target && body.prompt.trimStart().startsWith("@")) {
					const matchedGuest = matchRoomAgent(body.prompt, roomGuests);
					if (matchedGuest && (matchedGuest.body || hasAttachments) && matchedGuest.agent.grantId) {
						target = { kind: "guest-agent", grantId: matchedGuest.agent.grantId, agent: matchedGuest.agent.id };
						cleanPrompt = matchedGuest.body || "See attached image.";
					} else {
						const localHandles = Object.keys(this.cfg.agents);
						const matchedLocal = parseAddressedMention(body.prompt, localHandles);
						if (matchedLocal && (matchedLocal.body || hasAttachments)) {
							if (matchedLocal.handle !== parts[1]) {
								target = { kind: "local-agent", agent: matchedLocal.handle };
								cleanPrompt = matchedLocal.body || "See attached image.";
							} else {
								cleanPrompt = matchedLocal.body || "See attached image.";
								directMention = true;
							}
						}
					}
				} else if (target?.kind === "local-agent" && target.agent === parts[1]) {
					const matchedSelf = parseAddressedMention(body.prompt, [parts[1]]);
					if (matchedSelf?.body) cleanPrompt = matchedSelf.body;
					directMention = true;
					target = undefined;
				} else if (target?.kind === "local-agent") {
					const matched = parseAddressedMention(body.prompt, [target.agent]);
					if (matched?.body) cleanPrompt = matched.body;
					else if (hasAttachments && !cleanPrompt.trim()) cleanPrompt = "See attached image.";
				} else if (target?.kind === "guest-agent") {
					const gt = target;
					const g = roomGuests.find((a) => a.grantId === gt.grantId && a.id === gt.agent);
					if (g) {
						const matched = matchRoomAgent(body.prompt, [g]);
						if (matched?.body) cleanPrompt = matched.body;
						else if (hasAttachments && !cleanPrompt.trim()) cleanPrompt = "See attached image.";
					}
				}

				const inSharedChat = Boolean(this.shares?.hasChatGuests(parts[1], sessionName));
				if (inSharedChat) this.shares?.setHostTyping(parts[1], sessionName, false);
				const speaker = os.hostname().replace(/\.local$/i, "");
				const mentionedHandles = extractMentionedHandles(body.prompt);
				// Admit any local host agents the owner explicitly @-mentioned in a shared room (including secondary mentions like "@main and @deepseek ...").
				if (inSharedChat && mentionedHandles.length) {
					const localIds = Object.keys(this.cfg.agents);
					for (const h of mentionedHandles) {
						const base = h.split(":")[0].toLowerCase();
						const match = localIds.find((id) => id.toLowerCase() === base);
						if (match && match !== parts[1]) this.shares?.allowHostAgentInRoom(parts[1], sessionName, match);
					}
				}
				// When the owner @-mentions multiple agents in one sentence (e.g. "@main and @pine-social play tic tac toe"), keep the full sentence intact so the primary agent sees the complete instruction.
				if (mentionedHandles.length > 1) cleanPrompt = body.prompt;
				const roomGen = inSharedChat ? this.manager.resetRoomChain(parts[1], sessionName) : undefined;

				if (target) {
					const task = this.manager.submitAddressedTurn({
						agent: parts[1],
						session: sessionName,
						prompt: cleanPrompt,
						shown: body.prompt,
						target,
						...(hasAttachments ? { attachments: body.attachments } : {}),
					});
					// After this primary addressed target finishes, honor any @mentions in its reply (bounded agent-to-agent hops) plus any remaining secondary @mentions from the owner's prompt (deduped).
					if (inSharedChat && target.kind !== "room") {
						const excludeKey =
							target.kind === "local-agent"
								? `host::${target.agent}`
								: `guest:${target.grantId}:${target.agent}`;
						const speakerName =
							target.kind === "local-agent"
								? `${target.agent} (${speaker}'s agent)`
								: `${target.agent} (${roomGuests.find((g) => g.grantId === target.grantId && g.id === target.agent)?.ownerName ?? "remote"}'s agent)`;
						const ownerPeerTarget =
							target.kind === "guest-agent" &&
							Boolean(
								this.shares?.isOwnerPeerRoom(parts[1], sessionName) &&
									this.shares?.isOwnerPeerGrant(target.grantId),
							);
						const sourceTrust: "owner" | "untrusted" =
							target.kind === "local-agent" || ownerPeerTarget ? "owner" : "untrusted";
						const grantId = target.kind === "guest-agent" ? target.grantId : undefined;
						void this.manager.wait(task.id).then(
							(res) => {
								const chained =
									res.status === "done" && res.text
										? this.manager.chainRoomAgentReply({
												agent: parts[1],
												session: sessionName,
												text: res.text,
												speakerKey: excludeKey,
												speakerName,
												sourceTrust,
												grantId,
												generation: roomGen,
											})
										: new Set<string>();
								const excludeKeys = new Set<string>([excludeKey, ...chained]);
								this.manager.fanOutAmbientRoomAgents(parts[1], sessionName, body.prompt, {
									speaker,
									onlyMentioned: true,
									excludeKeys,
									generation: roomGen,
								});
							},
							() => {},
						);
					}
					if (target.kind === "room" || body.wait === false) return send(202, { task: task.id });
					res.setTimeout(0);
					return send(200, await this.manager.wait(task.id));
				}

				// Recognize mid-sentence @<own-agent> mentions (e.g. "hey @main your move") as direct mentions too.
				if (inSharedChat && !directMention) {
					const ownLower = parts[1].toLowerCase();
					const mentioned = mentionedHandles.map((h) => h.toLowerCase());
					if (mentioned.some((h) => h === ownLower || h.startsWith(`${ownLower}:`))) {
						directMention = true;
					}
				}

				const ambient = inSharedChat && !directMention;
				// "steer": if the conversation is working, the message goes into that work instead of waiting behind it.
				const task = this.manager.submit({ agent: parts[1], prompt: cleanPrompt, shown: cleanPrompt !== body.prompt ? body.prompt : undefined, session: body.session, trust: "owner", kind: "prompt", priority: 10, attachments: Array.isArray(body.attachments) ? body.attachments : undefined, whenBusy: body.whenBusy === "steer" ? "steer" : undefined, mentions: Array.isArray(body.mentions) ? body.mentions : undefined, quotes: quotes?.length ? quotes : undefined, references: references?.length ? references : undefined, designChips: designChips?.length ? designChips : undefined, via: body.via === "app" ? "app" : undefined, ...(ambient ? { ambient: true } : {}), ...(directMention ? { directMention: true } : {}) });
				if (inSharedChat) {
					const ownKey = `host::${parts[1]}`;
					if (directMention) {
						// Multi-@mention (e.g. "@main and @pine-social you two play tic tac toe, @deepseek bake a cookie"):
						// honor @mentions in `main`'s reply first (passing `main`'s move), then wake any remaining secondary @mentions from the owner's prompt once.
						void this.manager.wait(task.id).then(
							(res) => {
								const chained =
									res.status === "done" && res.text
										? this.manager.chainRoomAgentReply({
												agent: parts[1],
												session: sessionName,
												text: res.text,
												speakerKey: ownKey,
												speakerName: `${parts[1]} (${speaker}'s agent)`,
												sourceTrust: "owner",
												generation: roomGen,
											})
										: new Set<string>();
								this.manager.fanOutAmbientRoomAgents(parts[1], sessionName, body.prompt, {
									speaker,
									onlyMentioned: true,
									excludeKeys: chained,
									generation: roomGen,
								});
							},
							() => {},
						);
					} else {
						// Plain room message (or mid-sentence @mention of another room agent): fan out now, and if `main` decides to speak and @-mentions another room agent, chain that too.
						this.manager.fanOutAmbientRoomAgents(parts[1], sessionName, body.prompt, { speaker, generation: roomGen });
						void this.manager.wait(task.id).then(
							(res) => {
								if (res.status !== "done" || !res.text) return;
								this.manager.chainRoomAgentReply({
									agent: parts[1],
									session: sessionName,
									text: res.text,
									speakerKey: ownKey,
									speakerName: `${parts[1]} (${speaker}'s agent)`,
									sourceTrust: "owner",
									generation: roomGen,
								});
							},
							() => {},
						);
					}
				}
				if (body.wait === false) return send(202, { task: task.id, steered: task.meta.steered });
				res.setTimeout(0);
				if (body.cancelOnDisconnect) res.once("close", () => !res.writableEnded && this.manager.cancel(task.id));
				return send(200, await this.manager.wait(task.id));
			}
			// The Pine app: a command of an answer that the owner ran in their terminal is still running, or has ended.
			if (parts[0] === "agents" && parts[2] === "terminal" && parts.length === 3) {
				const n = (v: unknown, most: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(most, v)) : undefined);
				if (typeof body.session !== "string" || !body.session || typeof body.command !== "string" || !body.command.trim() || (body.state !== "running" && body.state !== "ended")) throw new HttpError(400, "send session, command and state (running or ended), with code, seconds and output");
				const code = typeof body.code === "number" && Number.isInteger(body.code) && body.code >= 0 && body.code < 256 ? body.code : undefined;
				const task = this.manager.terminalReport(parts[1], body.session, { command: body.command.slice(0, 4000), state: body.state, code, seconds: n(body.seconds, 1e7) ?? 0, output: typeof body.output === "string" ? body.output.slice(-16_000) : "" });
				return send(202, { task: task.id });
			}
			// The owner signs in to an ACP program from a UI: the program's own sign-in, run behind its sandbox by the daemon.
			// The UI is told the page to open and whether it waits for a code; the code goes to the program alone.
			if (url.pathname === "/acp/login" || url.pathname === "/acp/login/code" || url.pathname === "/acp/login/cancel") {
				const id = typeof body.id === "string" ? body.id : "";
				if (!readAcp(this.cfg.home).harnesses[id]) throw new HttpError(404, `no ACP program "${id}" is installed`);
				if (url.pathname === "/acp/login/cancel") {
					this.acpSignIns.stop(id);
					return send(200, { ok: true });
				}
				if (url.pathname === "/acp/login/code") {
					if (typeof body.code !== "string" || !body.code.trim() || body.code.length > 4000 || /[\r\n]/.test(body.code.trim())) throw new HttpError(400, "send the code the sign-in page showed, as one line");
					if (!this.acpSignIns.code(id, body.code)) throw new HttpError(409, "no sign-in of it waits for a code. Start it again.");
					return send(200, { ok: true });
				}
				const after = async () => {
					await this.reloadAcp(id, () => undefined);
				};
				return send(200, this.acpSignIns.start(this.cfg, id, after, typeof body.method === "string" ? body.method : undefined));
			}
			// The owner installs, asks again or removes an ACP program (src/acp-install.ts). No tool reaches these.
			if (url.pathname === "/acp/add" || url.pathname === "/acp/refresh" || url.pathname === "/acp/remove") {
				const id = typeof body.id === "string" ? body.id : "";
				if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(id)) throw new HttpError(400, "send the program's id, as the registry names it");
				if (url.pathname !== "/acp/remove" && this.acpBusy.has(id)) throw new HttpError(409, `${id} is being installed or asked already. Wait for that to end.`);
				try {
					if (url.pathname === "/acp/remove") {
						acpRemove(this.cfg, id);
						this.acpSignIns.stop(id);
						await this.manager.acp.drop(id);
						await this.manager.reloadModels();
						return send(200, { ok: true });
					}
					const progress = (p: AcpProgress) => this.acpBusy.set(id, p);
					let entry;
					if (url.pathname === "/acp/add") {
						if (body.local !== undefined && typeof body.local !== "string") throw new Error("local must be a path string");
						if (body.args !== undefined && (!Array.isArray(body.args) || body.args.some((a: unknown) => typeof a !== "string"))) throw new Error("args must be a list of strings");
						entry = await acpInstall(this.cfg, id, { any: body.any === true, scripts: body.scripts === true, local: typeof body.local === "string" ? body.local : undefined, args: Array.isArray(body.args) ? body.args : undefined, progress });
					} else entry = readAcp(this.cfg.home).harnesses[id];
					if (!entry) throw new Error(`no ACP program "${id}" is installed`);
					progress({ step: "ask" });
					const { probe, chosen } = await this.reloadAcp(id, (e) => ({ models: [], auth: [], signIn: errText(e) }));
					return send(200, { name: entry.name, version: entry.version, ...(entry.sha256 ? { sha256: entry.sha256 } : {}), ...(entry.local ? { local: entry.local } : {}), ...probe, login: `pine acp login ${id}`, ...(chosen ? { chosen } : {}) });
				} catch (e) {
					throw new HttpError(400, errText(e));
				} finally {
					if (url.pathname !== "/acp/remove") this.acpBusy.delete(id);
				}
			}
			if (url.pathname === "/models/refresh") {
				// The owner signed in, or added or removed a model server, with the pine command.
				// ensureModelsFresh avoids a second reload when the file watcher already picked it up.
				await this.manager.ensureModelsFresh();
				const chosen = await settleModel(this.cfg, this.manager, this.log, typeof body.provider === "string" ? body.provider : undefined);
				return send(200, { ok: true, ...(chosen ? { chosen } : {}) });
			}
			if (url.pathname === "/mcp/refresh") {
				await this.manager.refreshSessions();
				return send(200, { ok: true });
			}
			if (url.pathname === "/mcp") {
				// The owner adds or removes a server while the daemon runs; sessions pick it up when next used.
				if (typeof body.name !== "string") throw new HttpError(400, "name required");
				const agent = typeof body.agent === "string" ? body.agent : undefined;
				if (body.remove === true) {
					if (!removeServer(this.cfg, body.name, agent)) throw new HttpError(404, "no such server");
				} else if (body.update === true) {
					const patch: { approve?: "never" | "tainted" | "always"; taints?: boolean; allowTools?: string[] } = {};
					if (typeof body.approve === "string") patch.approve = body.approve as "never" | "tainted" | "always";
					if (typeof body.taints === "boolean") patch.taints = body.taints;
					if (Array.isArray(body.allowTools)) patch.allowTools = body.allowTools.map(String);
					if (patch.approve === undefined && patch.taints === undefined && patch.allowTools === undefined) throw new HttpError(400, "send approve, taints, or allowTools to update");
					try {
						if (!updateServer(this.cfg, body.name, patch, agent)) throw new HttpError(404, "no such server");
					} catch (e) {
						if (e instanceof HttpError) throw e;
						throw new HttpError(400, errText(e));
					}
				} else {
					if (!body.server || typeof body.server !== "object") throw new HttpError(400, "server required");
					if (JSON.stringify(body.server).includes("${")) throw new HttpError(400, "a server that refers to ${NAME} values is read from the file at startup: add it with the daemon stopped, or restart afterwards");
					addServer(this.cfg, body.name, body.server, agent);
				}
				await this.manager.refreshSessions(agent ? [agent] : undefined);
				return send(200, { ok: true });
			}
			// Agents are made and removed by the owner here (`pine agent add`, `pine agent remove`), as the main agent does it by tool.
			if (url.pathname === "/agents") {
				// What it is for is the first paragraph of its instructions; `description`, where a client still sends it, becomes that paragraph.
				const instructions = typeof body.id === "string" ? instructionsWith(body.id, body.description, body.instructions) : "";
				if (typeof body.id !== "string" || !instructions) throw new HttpError(400, "id and instructions required: who the agent is and how it works, the first paragraph saying what it is for");
				const spec = { id: body.id, ...(typeof body.name === "string" ? { name: body.name } : {}), instructions, model: typeof body.model === "string" ? body.model : undefined, tools: Array.isArray(body.tools) ? body.tools.map(String) : undefined, color: typeof body.color === "string" ? body.color : undefined, ...(body.notify !== undefined ? { notify: body.notify as boolean } : {}) };
				// What is wrong with the owner's values is theirs to correct, not a failure of the daemon.
				try {
					checkNewAgent(this.cfg, spec);
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
				const made = await this.manager.addAgent(spec);
				return send(200, { id: made.id, workspace: made.workspace });
			}
			// Decentralized Git/local/ARD agent & plugin catalogs.
			if (url.pathname === "/catalogs") {
				if (typeof body.source !== "string" || !body.source.trim()) throw new HttpError(400, "source required");
				if (body.id !== undefined && typeof body.id !== "string") throw new HttpError(400, "id must be a string");
				if (body.name !== undefined && typeof body.name !== "string") throw new HttpError(400, "name must be a string");
				if (body.format !== undefined && body.format !== "marketplace" && body.format !== "ard") {
					throw new HttpError(400, 'format must be "marketplace" or "ard"');
				}
				if (body.enabled !== undefined && typeof body.enabled !== "boolean") throw new HttpError(400, "enabled must be a boolean");
				if (body.refresh !== undefined && typeof body.refresh !== "boolean") throw new HttpError(400, "refresh must be a boolean");
				try {
					const catalog = await addCatalog(this.cfg, {
						...(typeof body.id === "string" && body.id.trim() ? { id: body.id.trim() } : {}),
						...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
						...(body.format === "marketplace" || body.format === "ard" ? { format: body.format } : {}),
						source: body.source.trim(),
						...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
						refresh: body.refresh === true,
					});
					return send(200, { catalog });
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
			}
			if (parts[0] === "catalogs" && parts[1] === "p2p" && parts.length === 3) {
				const peerErrorToHttp = (err: unknown): never => {
					if (err instanceof PeerError) {
						const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "rate_limited" ? 429 : err.code === "offline" ? 503 : 500;
						throw new HttpError(status, err.message);
					}
					throw new HttpError(400, errText(err));
				};
				const parseKind = (raw: unknown): P2PSourceKind => {
					if (raw === "peer" || raw === "share") return raw;
					throw new HttpError(400, 'sourceKind must be "peer" or "share"');
				};
				if (parts[2] === "refresh") {
					if (body.sourceKind !== undefined && body.sourceKind !== "peer" && body.sourceKind !== "share") {
						throw new HttpError(400, 'sourceKind must be "peer" or "share"');
					}
					if (body.sourceId !== undefined && typeof body.sourceId !== "string") {
						throw new HttpError(400, "sourceId must be a string");
					}
					res.setTimeout(0);
					try {
						const snap = await refreshP2PCatalogs(this.peers, this.remoteShares, {
							...(body.sourceKind ? { sourceKind: body.sourceKind as P2PSourceKind } : {}),
							...(typeof body.sourceId === "string" && body.sourceId.trim() ? { sourceId: body.sourceId.trim() } : {}),
						});
						return send(200, snap);
					} catch (e) {
						return peerErrorToHttp(e);
					}
				}
				if (parts[2] === "invoke") {
					const sourceKind = parseKind(body.sourceKind);
					if (typeof body.sourceId !== "string" || !body.sourceId.trim()) throw new HttpError(400, "sourceId required");
					if (typeof body.agentId !== "string" || !body.agentId.trim()) throw new HttpError(400, "agentId required");
					if (body.prompt !== undefined && typeof body.prompt !== "string") throw new HttpError(400, "prompt must be a string");
					res.setTimeout(0);
					try {
						const invoked = await invokeP2PCatalogAgent(this.peers, this.remoteShares, {
							sourceKind,
							sourceId: body.sourceId.trim(),
							agentId: body.agentId.trim(),
							...(typeof body.prompt === "string" ? { prompt: body.prompt } : {}),
							...(body.message && typeof body.message === "object" ? { message: body.message } : {}),
							...(body.configuration && typeof body.configuration === "object" ? { configuration: body.configuration } : {}),
						});
						return send(200, invoked);
					} catch (e) {
						return peerErrorToHttp(e);
					}
				}
				if (parts[2] === "clone") {
					const sourceKind = parseKind(body.sourceKind);
					if (typeof body.sourceId !== "string" || !body.sourceId.trim()) throw new HttpError(400, "sourceId required");
					if (typeof body.agentId !== "string" || !body.agentId.trim()) throw new HttpError(400, "agentId required");
					if (body.id !== undefined && typeof body.id !== "string") throw new HttpError(400, "id must be a string");
					if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") throw new HttpError(400, "dryRun must be a boolean");
					if (
						body.env !== undefined &&
						(!body.env || typeof body.env !== "object" || Array.isArray(body.env) || Object.values(body.env).some((v: unknown) => typeof v !== "string"))
					) {
						throw new HttpError(400, "env must be an object of string values");
					}
					const dryRun = body.dryRun === true;
					const env = !dryRun && body.env ? (body.env as Record<string, string>) : undefined;
					res.setTimeout(0);
					try {
						const cloned = await cloneP2PCatalogAgent(this.cfg, this.peers, this.remoteShares, this.manager, {
							sourceKind,
							sourceId: body.sourceId.trim(),
							agentId: body.agentId.trim(),
							...(typeof body.id === "string" && body.id.trim() ? { id: body.id.trim() } : {}),
							dryRun,
							...(env ? { env } : {}),
						});
						return send(200, cloned);
					} catch (e) {
						return peerErrorToHttp(e);
					}
				}
			}
			if (parts[0] === "catalogs" && parts[2] === "enabled" && parts.length === 3) {
				if (typeof body.enabled !== "boolean") throw new HttpError(400, "enabled (boolean) required");
				try {
					return send(200, { catalog: setCatalogEnabled(this.cfg, parts[1], body.enabled) });
				} catch (e) {
					if (e instanceof CatalogNotFoundError) throw new HttpError(404, errText(e));
					throw new HttpError(400, errText(e));
				}
			}
			if (parts[0] === "catalogs" && parts[2] === "remove" && parts.length === 3) {
				try {
					return send(200, removeCatalog(this.cfg, parts[1]));
				} catch (e) {
					if (e instanceof CatalogNotFoundError) throw new HttpError(404, errText(e));
					throw new HttpError(400, errText(e));
				}
			}
			if (parts[0] === "catalogs" && parts[2] === "refresh" && parts.length === 3) {
				try {
					return send(200, { catalog: await refreshCatalog(this.cfg, parts[1]) });
				} catch (e) {
					if (e instanceof CatalogNotFoundError) throw new HttpError(404, errText(e));
					throw new HttpError(400, errText(e));
				}
			}
			if (parts[0] === "catalogs" && parts[2] === "search" && parts.length === 3) {
				if (typeof body.query !== "string" || !body.query.trim()) throw new HttpError(400, "query required");
				if (body.pageSize !== undefined && (typeof body.pageSize !== "number" || !Number.isFinite(body.pageSize))) {
					throw new HttpError(400, "pageSize must be a number");
				}
				try {
					return send(200, await searchCatalog(this.cfg, parts[1], body.query.trim(), body.pageSize));
				} catch (e) {
					if (e instanceof CatalogNotFoundError) throw new HttpError(404, errText(e));
					throw new HttpError(400, errText(e));
				}
			}
			if (parts[0] === "catalogs" && parts[2] === "install" && parts.length === 3) {
				if (typeof body.plugin !== "string" || !body.plugin.trim()) throw new HttpError(400, "plugin required");
				if (body.mode !== undefined && body.mode !== "agent" && body.mode !== "attach") {
					throw new HttpError(400, 'mode must be "agent" or "attach"');
				}
				if (body.id !== undefined && typeof body.id !== "string") throw new HttpError(400, "id must be a string");
				if (body.agentId !== undefined && typeof body.agentId !== "string") throw new HttpError(400, "agentId must be a string");
				if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") throw new HttpError(400, "dryRun must be a boolean");
				if (body.env !== undefined && (!body.env || typeof body.env !== "object" || Array.isArray(body.env) || Object.values(body.env).some((v: unknown) => typeof v !== "string"))) {
					throw new HttpError(400, "env must be an object of string values");
				}
				const dryRun = body.dryRun === true;
				const env = !dryRun && body.env ? (body.env as Record<string, string>) : undefined;
				try {
					const installed = await this.manager.installCatalogPlugin(parts[1], body.plugin.trim(), {
						...(body.mode ? { mode: body.mode } : {}),
						...(typeof body.id === "string" && body.id.trim() ? { id: body.id.trim() } : {}),
						...(typeof body.agentId === "string" && body.agentId.trim() ? { agentId: body.agentId.trim() } : {}),
						dryRun,
						...(env ? { env } : {}),
					});
					return send(200, installed);
				} catch (e) {
					if (e instanceof CatalogNotFoundError) throw new HttpError(404, errText(e));
					throw new HttpError(400, errText(e));
				}
			}
			if (parts[0] === "catalogs" && parts[1] === "agents" && parts[3] === "sync-base" && parts.length === 4) {
				if (body.refresh !== undefined && typeof body.refresh !== "boolean") throw new HttpError(400, "refresh must be a boolean");
				if (body.syncSkills !== undefined && typeof body.syncSkills !== "boolean") throw new HttpError(400, "syncSkills must be a boolean");
				try {
					const res = await advanceCatalogBase(this.cfg, parts[2], {
						refresh: body.refresh === true,
						syncSkills: body.syncSkills === true,
					});
					if (res.skillsUpdated) this.manager.agentsChanged(parts[2]);
					return send(200, res);
				} catch (e) {
					if (e instanceof CatalogNotFoundError) throw new HttpError(404, errText(e));
					throw new HttpError(400, errText(e));
				}
			}
			if (parts[0] === "catalogs" && parts[1] === "agents" && parts[3] === "stage-upstream" && parts.length === 4) {
				if (typeof body.outDir !== "string" || !body.outDir.trim()) throw new HttpError(400, "outDir required");
				if (body.includeLocal !== undefined && typeof body.includeLocal !== "boolean") throw new HttpError(400, "includeLocal must be a boolean");
				if (body.files !== undefined && (!Array.isArray(body.files) || body.files.some((v: unknown) => typeof v !== "string"))) {
					throw new HttpError(400, "files must be an array of strings");
				}
				try {
					const res = await stageUpstreamBundle(this.cfg, parts[2], body.outDir.trim(), {
						includeLocal: body.includeLocal !== false,
						...(Array.isArray(body.files) && body.files.length ? { files: body.files } : {}),
					});
					return send(200, res);
				} catch (e) {
					if (e instanceof CatalogNotFoundError) throw new HttpError(404, errText(e));
					throw new HttpError(400, errText(e));
				}
			}
			// Import an Agent Plugins 1.1.0 bundle (preview when dryRun: true, live-reloaded agent when false).
			if (url.pathname === "/agents/import") {
				const hasSource = typeof body.source === "string" && body.source.trim().length > 0;
				const hasZip = typeof body.zipBase64 === "string" && body.zipBase64.trim().length > 0;
				if (!hasSource && !hasZip) throw new HttpError(400, "source or zipBase64 required");
				if (body.id !== undefined && typeof body.id !== "string") throw new HttpError(400, "id must be a string");
				if (body.filename !== undefined && typeof body.filename !== "string") throw new HttpError(400, "filename must be a string");
				if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") throw new HttpError(400, "dryRun must be a boolean");
				if (body.env !== undefined && (!body.env || typeof body.env !== "object" || Array.isArray(body.env) || Object.values(body.env).some((v: unknown) => typeof v !== "string"))) {
					throw new HttpError(400, "env must be an object of string values");
				}
				const dryRun = body.dryRun === true;
				const env = !dryRun && body.env ? (body.env as Record<string, string>) : undefined;
				const targetId = typeof body.id === "string" && body.id.trim() ? body.id.trim() : undefined;
				let uploadDir: string | undefined;
				try {
					let importSource = hasSource ? body.source.trim() : "";
					let provenanceSource: string | undefined;
					if (hasZip) {
						const rawBase64 = body.zipBase64.trim();
						if (rawBase64.length > Math.ceil((MAX_IMPORT_ZIP_BYTES * 4) / 3) + 1024) {
							throw new Error(`bundle zip archive exceeds ${Math.round(MAX_IMPORT_ZIP_BYTES / (1024 * 1024))} MiB limit`);
						}
						const zipBuf = Buffer.from(rawBase64, "base64");
						if (zipBuf.length === 0 || zipBuf.length > MAX_IMPORT_ZIP_BYTES) {
							throw new Error(`invalid bundle zip archive size`);
						}
						if (zipBuf.length < 4 || zipBuf[0] !== 0x50 || zipBuf[1] !== 0x4b) {
							throw new Error("uploaded file is not a valid ZIP archive");
						}
						const rawName = path.basename(typeof body.filename === "string" && body.filename.trim() ? body.filename.trim() : "bundle.zip");
						const safeBase = rawName.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+/, "") || "bundle.zip";
						const safeName = safeBase.toLowerCase().endsWith(".zip") ? safeBase : `${safeBase}.zip`;
						uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), "pine-import-upload-"));
						importSource = path.join(uploadDir, safeName);
						fs.writeFileSync(importSource, zipBuf, { mode: 0o600 });
						provenanceSource = safeName;
					}
					const imported = await this.manager.importAgent(importSource, {
						...(targetId ? { id: targetId } : {}),
						dryRun,
						...(env ? { env } : {}),
						...(provenanceSource ? { provenance: { source: provenanceSource } } : {}),
					});
					return send(200, {
						id: imported.id,
						...(imported.description ? { description: imported.description } : {}),
						...(imported.version ? { version: imported.version } : {}),
						workspace: imported.workspace,
						skills: imported.skills,
						...(imported.lockedSkills?.length ? { lockedSkills: imported.lockedSkills } : {}),
						mcpServers: imported.mcpServers,
						requiredEnv: imported.requiredEnv,
						missingEnv: imported.missingEnv,
						automations: imported.disabledItems,
						disabledItems: imported.disabledItems,
						...(imported.warnings?.length ? { warnings: imported.warnings } : {}),
						...(imported.ignoredComponents?.length ? { ignoredComponents: imported.ignoredComponents } : {}),
						dryRun: imported.dryRun,
					});
				} catch (e) {
					throw new HttpError(400, errText(e));
				} finally {
					if (uploadDir) {
						try {
							fs.rmSync(uploadDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
						} catch {}
					}
				}
			}
			// Export an existing agent as a secret-free Agent Plugins 1.1.0 ZIP archive or folder (or preview when dryRun: true).
			if (parts[0] === "agents" && parts[2] === "export" && parts.length === 3) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				const format = body.format === undefined ? (body.outDir !== undefined ? "dir" : "zip") : body.format;
				if (format !== "zip" && format !== "dir") throw new HttpError(400, 'format must be "zip" or "dir"');
				if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") throw new HttpError(400, "dryRun must be a boolean");
				if (body.include !== undefined && (!Array.isArray(body.include) || body.include.some((x: unknown) => typeof x !== "string"))) {
					throw new HttpError(400, "include must be an array of relative workspace paths");
				}
				if (body.includeSoul !== undefined && typeof body.includeSoul !== "boolean") {
					throw new HttpError(400, "includeSoul must be a boolean");
				}
				if (body.includeTools !== undefined && typeof body.includeTools !== "boolean") {
					throw new HttpError(400, "includeTools must be a boolean");
				}
				if (body.includeMemory !== undefined && typeof body.includeMemory !== "boolean") {
					throw new HttpError(400, "includeMemory must be a boolean");
				}
				if (body.includeAutomations !== undefined && typeof body.includeAutomations !== "boolean") {
					throw new HttpError(400, "includeAutomations must be a boolean");
				}
				if (body.includeDefaults !== undefined && typeof body.includeDefaults !== "boolean") {
					throw new HttpError(400, "includeDefaults must be a boolean");
				}
				if (body.skills !== undefined && (!Array.isArray(body.skills) || body.skills.some((x: unknown) => typeof x !== "string"))) {
					throw new HttpError(400, "skills must be an array of skill names");
				}
				if (body.mcpServers !== undefined && (!Array.isArray(body.mcpServers) || body.mcpServers.some((x: unknown) => typeof x !== "string"))) {
					throw new HttpError(400, "mcpServers must be an array of MCP server names");
				}
				let automationsFilter: { sources?: string[]; routes?: string[]; schedules?: string[] } | undefined;
				if (body.automations !== undefined) {
					if (!body.automations || typeof body.automations !== "object" || Array.isArray(body.automations)) {
						throw new HttpError(400, "automations must be an object with optional sources/routes/schedules arrays");
					}
					const a = body.automations as Record<string, unknown>;
					for (const k of ["sources", "routes", "schedules"] as const) {
						if (a[k] !== undefined && (!Array.isArray(a[k]) || (a[k] as unknown[]).some((x) => typeof x !== "string"))) {
							throw new HttpError(400, `automations.${k} must be an array of strings`);
						}
					}
					automationsFilter = {
						...(Array.isArray(a.sources) ? { sources: a.sources as string[] } : {}),
						...(Array.isArray(a.routes) ? { routes: a.routes as string[] } : {}),
						...(Array.isArray(a.schedules) ? { schedules: a.schedules as string[] } : {}),
					};
				}
				if (body.version !== undefined && typeof body.version !== "string") {
					throw new HttpError(400, "version must be a semver string");
				}
				const opts = {
					...(Array.isArray(body.include) ? { include: body.include as string[] } : {}),
					includeSoul: body.includeSoul !== false,
					includeTools: body.includeTools !== false,
					includeMemory: body.includeMemory === true,
					includeAutomations: body.includeAutomations !== false,
					includeDefaults: body.includeDefaults !== false,
					...(Array.isArray(body.skills) ? { skills: body.skills as string[] } : {}),
					...(Array.isArray(body.mcpServers) ? { mcpServers: body.mcpServers as string[] } : {}),
					...(automationsFilter ? { automations: automationsFilter } : {}),
					...(typeof body.version === "string" ? { version: body.version } : {}),
				};
				if (body.dryRun === true) {
					try {
						return send(200, await previewExportAgentBundle(this.cfg, parts[1], opts));
					} catch (e) {
						throw new HttpError(400, errText(e));
					}
				}
				if (format === "zip") {
					try {
						const packed = await exportAgentBundleZipEntries(this.cfg, parts[1], opts);
						const totalBytes = packed.entries.reduce((sum, entry) => sum + (entry.data?.length ?? 0), 0);
						return await sendDownload({ kind: "zip", name: packed.filename, entries: packed.entries, totalBytes });
					} catch (e) {
						throw new HttpError(400, errText(e));
					}
				}
				if (typeof body.outDir !== "string" || !body.outDir.trim() || body.outDir.includes("\0")) {
					throw new HttpError(400, 'outDir required for directory export (or pass format: "zip")');
				}
				const resolvedOut = path.resolve(expandHome(body.outDir.trim()));
				if (isInside(realish(this.cfg.home), realish(resolvedOut))) {
					throw new HttpError(400, "cannot export into pine's home directory");
				}
				try {
					return send(200, await exportAgentBundle(this.cfg, parts[1], resolvedOut, opts));
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
			}
			// (An address of its own, and the agent's name once more in the body: "/agents/<id>/remove" removes a conversation.)
			if (parts[0] === "agents" && parts[2] === "erase" && parts.length === 3) {
				if (body.agent !== parts[1]) throw new HttpError(400, `to remove the agent ${parts[1]} with everything it has, send { "agent": "${parts[1]}" }`);
				return send(200, await this.manager.removeAgent(parts[1], body.keepFiles === true));
			}
			// Another id for an agent, with everything that carries its name (`pine agent rename`), as the main agent does it by tool.
			// (An address of its own, and the agent's name once more in the body: "/agents/<id>/rename" renames a conversation.)
			if (parts[0] === "agents" && parts[2] === "id" && parts.length === 3) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				if (body.agent !== parts[1] || typeof body.to !== "string") throw new HttpError(400, `to give the agent ${parts[1]} another id, send { "agent": "${parts[1]}", "to": "<new id>" }`);
				try {
					if (body.to.trim() !== parts[1]) checkAgentId(this.cfg, body.to.trim(), parts[1]);
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
				try {
					return send(200, await this.manager.renameAgent(parts[1], body.to));
				} catch (e) {
					// Busy is the owner's to wait for, not a failure of the daemon.
					if (/is working|left programs running|working on something/.test(errText(e))) throw new HttpError(409, errText(e));
					throw e;
				}
			}
			const overrideVal = (v: unknown) => (v === null || v === "" ? null : typeof v === "string" ? v : undefined);
			if (parts[0] === "agents" && parts[2] === "mode" && parts.length === 3) {
				if (typeof body.session === "string" && body.session) {
					const mode = overrideVal(body.mode);
					if (mode === undefined) throw new HttpError(400, "mode required");
					return send(200, this.manager.setSessionMode(parts[1], body.session, mode as any, body.anyway === true, body.resume !== false));
				}
				this.manager.setMode(parts[1], body.mode);
				return send(200, { mode: body.mode });
			}
			if (parts[0] === "agents" && parts[2] === "compact" && parts.length === 3) return send(202, { task: this.manager.compact(parts[1], typeof body.session === "string" ? body.session : "main").id });
			if (parts[0] === "agents" && parts[2] === "thinking" && parts.length === 3) {
				if (typeof body.session === "string" && body.session) {
					const level = overrideVal(body.level);
					if (level === undefined) throw new HttpError(400, "level required");
					return send(200, this.manager.setSessionThinking(parts[1], body.session, level));
				}
				this.manager.setThinking(parts[1], String(body.level));
				return send(200, { level: body.level });
			}
			if (parts[0] === "agents" && parts[2] === "model" && parts.length === 3) {
				if (typeof body.session === "string" && body.session) {
					const model = overrideVal(body.model);
					if (model === undefined) throw new HttpError(400, "model required");
					return send(200, await this.manager.setSessionModel(parts[1], body.session, model));
				}
				if (typeof body.model !== "string") throw new HttpError(400, "model required");
				await this.manager.setModel(parts[1], body.model);
				return send(200, { model: body.model });
			}
			// Change an agent's settings (`pine agent update`), as the main agent does it by tool.
			if (parts[0] === "agents" && parts[2] === "update" && parts.length === 3) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				const { agent: _a, ...change } = body;
				try {
					return send(200, await this.manager.updateAgent(parts[1], change));
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
			}
			if (parts[0] === "agents" && parts[2] === "subscriptions" && parts.length === 3) {
				if (!this.sources && !this.schedules) throw new HttpError(404, "not found");
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				if (typeof body.paused !== "boolean") throw new HttpError(400, "paused (boolean) required");
				const res = this.sources
					? await this.sources.setSubscriptionsPaused(parts[1], body.paused)
					: { count: 0, paused: this.schedules!.setPausedStandalone(parts[1], body.paused) };
				const scheds = this.schedules?.countFor(parts[1]) ?? 0;
				return send(200, { subscriptions: res.count, ...(scheds ? { schedules: scheds } : {}), subscriptionsPaused: res.paused });
			}
			if (parts[0] === "agents" && (parts[2] === "subscribe" || parts[2] === "unsubscribe") && parts.length === 3) {
				if (!this.sources) throw new HttpError(404, "not found");
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				if (typeof body.source !== "string" || !body.source) throw new HttpError(400, "source required");
				try {
					if (parts[2] === "unsubscribe") {
						const sessions = await this.sources.unsubscribe(parts[1], body.source, typeof body.session === "string" ? body.session : undefined);
						return send(200, { unsubscribed: sessions.length > 0, sessions });
					}
					const { source: _s, ...details } = body;
					return send(200, await this.sources.subscribe(parts[1], body.source, details));
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
			}
			// For all agents.
			if ((url.pathname === "/subscribe" || url.pathname === "/unsubscribe") && this.sources) {
				if (typeof body.source !== "string" || !body.source) throw new HttpError(400, "source required");
				try {
					if (url.pathname === "/unsubscribe") return send(200, { unsubscribed: await this.sources.unsubscribeAll(body.source) });
					const { source: _s, ...details } = body;
					return send(200, await this.sources.subscribeAll(body.source, details));
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
			}
			// A conversation was closed in a UI: what it was subscribed to on its own ends with it.
			if (parts[0] === "agents" && parts[2] === "close" && parts.length === 3) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				return send(200, { unsubscribed: (await this.sources?.closeSession(parts[1], String(body.session ?? ""))) ?? [] });
			}
			// The tabs a UI has open, kept so that it opens with the same ones next time.
			if (url.pathname === "/ui/tabs") return send(200, (this.manager.saveUiTabs(body.tabs, body.active, body.code, body.notify), { ok: true }));
			// Durable owner sidebar configuration synced across devices (colors, folder names, pins, zone views, group/sort).
			if (url.pathname === "/ui/sidebar") return send(200, this.manager.saveUiSidebar(body));
			// The name and logo the owner gave the apps.
			if (url.pathname === "/ui/brand") return send(200, this.manager.saveUiBrand(body));
			// What lies behind an agent's conversations: one of the app's backgrounds, or the owner's picture.
			if (parts[0] === "ui" && parts[1] === "backgrounds" && parts.length === 3) {
				if (!this.cfg.agents[parts[2]]) throw new HttpError(404, "no such agent");
				try {
					return send(200, this.manager.saveUiBackground(parts[2], body));
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
			}
			// Mobile push notification registration, focus heartbeats, host binding, and E2E inline actions.
			// Daemon-owned Remote Access (ADR 0014): owner-only control-API mutations (Rule 1 / Rule 10).
			if (parts[0] === "access" && parts.length === 2) {
				if (!this.access) throw new HttpError(404, "remote access unavailable");
				try {
					if (parts[1] === "set") return send(200, await this.access.set(parseAccessChange(body)));
					if (parts[1] === "pair") return send(200, await this.access.openPairing());
					if (parts[1] === "cancel") {
						await this.access.cancelPairing();
						return send(200, { ok: true });
					}
					if (parts[1] === "test-pair") {
						const svc = typeof body.service === "string" ? body.service : "";
						const opened = svc ? await this.access.testPairing(svc) : undefined;
						return send(200, { pairing: opened ?? null });
					}
					if (parts[1] === "answer") {
						await this.access.answer(
							body.yes === true,
							typeof body.id === "string" ? body.id.slice(0, 64) : undefined,
							typeof body.digits === "string" ? body.digits.slice(0, 8) : undefined,
						);
						return send(200, { ok: true });
					}
					if (parts[1] === "remove") {
						if (typeof body.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(body.id)) {
							throw new HttpError(400, "That device is not in the list.");
						}
						const removed = await this.access.remove(body.id);
						return send(200, { ok: true, removed });
					}
					if (parts[1] === "migrate") {
						const result = await this.access.migrate({
							prefs: body.prefs,
							vaultJson: typeof body.vaultJson === "string" ? body.vaultJson : undefined,
						});
						return send(200, result);
					}
				} catch (e) {
					if (e instanceof HttpError) throw e;
					throw new HttpError(400, errText(e));
				}
			}
			// Mobile push notification registration, focus heartbeats, and E2E inline actions.
			if (parts[0] === "ui" && parts[1] === "push" && parts.length === 3) {
				if (!this.push) throw new HttpError(404, "push unavailable");
				try {
					if (parts[2] === "device") {
						const info = this.push.registerDevice({
							deviceId: body.deviceId,
							platform: body.platform,
							token: body.token,
							pushKey: body.pushKey,
							apnsEnv: body.apnsEnv,
							liveActivities: body.liveActivities,
							liveStartToken: body.liveStartToken,
							service: body.service,
							name: body.name,
						});
						return send(200, { ok: true, ...info });
					}
					if (parts[2] === "live-token") {
						const updated = this.push.setLiveToken(String(body.deviceId ?? ""), String(body.conversation ?? ""), body.token === null || body.token === undefined ? null : String(body.token));
						return send(200, { ok: true, updated });
					}
					if (parts[2] === "remove") {
						const removed = this.push.removeDevice(String(body.deviceId ?? ""));
						return send(200, { ok: true, removed });
					}
					if (parts[2] === "focus") {
						this.push.setFocus(typeof body.clientId === "string" ? body.clientId : "desktop", body.focused === true);
						return send(200, { ok: true });
					}
					if (parts[2] === "action") {
						const result = this.push.executeAction({
							deviceId: String(body.deviceId ?? ""),
							sealed: String(body.sealed ?? ""),
							machineId: typeof body.machineId === "string" ? body.machineId : undefined,
						});
						return send(result.status, result);
					}
					if (parts[2] === "test") {
						const result = await this.push.sendTest(typeof body.deviceId === "string" && body.deviceId ? body.deviceId : undefined);
						return send(200, { ok: true, ...result });
					}
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
			}
			// Custom cross-agent sidebar zones (generalizing Pinned): owner's hand only.
			if (url.pathname === "/zones") {
				const text = (v: unknown, what: string) => {
					if (typeof v !== "string" || !v.trim()) throw new HttpError(400, what);
					return v;
				};
				const parseMembers = (v: unknown): Array<{ agent: string; session: string }> => {
					if (!Array.isArray(v)) throw new HttpError(400, "items: array of { agent, session }");
					return v.map((item) => {
						if (!item || typeof item !== "object") throw new HttpError(400, "items: each entry needs agent and session");
						const r = item as Record<string, unknown>;
						return { agent: text(r.agent, "agent: the agent's id"), session: text(r.session, "session: the conversation's name") };
					});
				};
				try {
					if (body.action === "add") {
						const members = body.items !== undefined ? parseMembers(body.items) : undefined;
						return send(200, this.manager.addZone(typeof body.name === "string" ? body.name : undefined, { ...(typeof body.onlyHere === "boolean" ? { onlyHere: body.onlyHere } : {}), ...(typeof body.icon === "string" ? { icon: body.icon } : {}), ...(members ? { members } : {}) }));
					}
					if (body.action === "rename") return send(200, this.manager.renameZone(text(body.id, "id: the zone's id"), text(body.to, "to: the zone's new name")));
					if (body.action === "icon") {
						if (body.icon !== null && body.icon !== undefined && typeof body.icon !== "string") throw new HttpError(400, "icon: a single emoji, or empty/null to clear");
						return send(200, this.manager.setZoneIcon(text(body.id, "id: the zone's id"), body.icon ?? null));
					}
					if (body.action === "only-here") return send(200, this.manager.setZoneOnlyHere(text(body.id, "id: the zone's id"), body.onlyHere !== false));
					if (body.action === "move") {
						if (typeof body.to !== "number" || !Number.isFinite(body.to)) throw new HttpError(400, "to: target index");
						return send(200, this.manager.moveZone(text(body.id, "id: the zone's id"), body.to));
					}
					if (body.action === "remove") return send(200, this.manager.removeZone(text(body.id, "id: the zone's id")));
					if (body.action === "set") {
						const items = parseMembers(body.items);
						const zoneId = typeof body.zone === "string" && body.zone.trim() ? body.zone.trim() : null;
						return send(200, this.manager.setZone(items, zoneId));
					}
					if (body.action === "archive") {
						const items = parseMembers(body.items);
						return send(200, this.manager.archiveSessions(items, body.archived !== false));
					}
				} catch (e) {
					throw e instanceof HttpError ? e : new HttpError(409, errText(e));
				}
				throw new HttpError(400, 'action: "add", "rename", "icon", "only-here", "move", "remove", "set" or "archive"');
			}
			if (parts[0] === "agents" && parts[2] === "folder" && parts.length === 3) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				try {
					const r = await this.manager.setFolder(parts[1], String(body.session ?? "main"), typeof body.folder === "string" && body.folder ? body.folder : null);
					const needsBypass = this.manager.folderNeedsBypass(parts[1], r.folder);
					return send(200, { ...r, ...(r.folder && inRepo(r.folder) ? { repo: true } : {}), ...(needsBypass ? { needsBypass } : {}) });
				} catch (e) {
					if (e && typeof e === "object" && (e as { needsBypass?: boolean }).needsBypass) return send(409, { error: errText(e), needsBypass: true });
					throw new HttpError(409, errText(e));
				}
			}
			if (parts[0] === "agents" && parts[2] === "pinned-messages" && parts.length === 3) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				if (body.pinned === false) {
					if (typeof body.id !== "string" || !body.id) throw new HttpError(400, "id: the pinned message's id");
					return send(200, { removed: this.manager.unpinMessage(parts[1], body.id) });
				}
				if (typeof body.session !== "string" || !body.session) throw new HttpError(400, "session: the conversation's name");
				try {
					return send(200, this.manager.pinMessage(parts[1], body.session, body.task, body.part, body.text, body.excerpt === true));
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
			}
			if (parts[0] === "agents" && ["remove", "rename", "pin", "move"].includes(parts[2]) && parts.length === 3) {
				const peerPin = parts[2] === "pin" && /^[^:@~\s]+@[^:@~\s]+$/.test(parts[1]);
				if (!this.cfg.agents[parts[1]] && !peerPin) throw new HttpError(404, "no such agent");
				if (typeof body.session !== "string" || !body.session) throw new HttpError(400, "session: the conversation's name");
				try {
					// The owner hands a conversation to another agent (`to`): no agent has a tool for it.
					if (parts[2] === "move") {
						if (typeof body.to !== "string" || !this.cfg.agents[body.to]) throw new HttpError(400, "to: the agent the conversation goes to");
						return send(200, await this.manager.moveSession(parts[1], body.session, body.to));
					}
					if (parts[2] === "pin") return send(200, { pinned: this.manager.pinSession(parts[1], body.session, body.pinned !== false) });
					if (parts[2] === "rename") return send(200, await this.manager.renameSession(parts[1], body.session, String(body.to ?? "")));
					return send(200, await this.manager.removeSession(parts[1], body.session));
				} catch (e) {
					throw new HttpError(409, errText(e));
				}
			}
			// Goal mode & swarms: the owner's to start, pause, resume and clear; no tool reaches them.
			if (parts[0] === "agents" && (parts[2] === "swarm" || parts[2] === "goal") && parts.length === 3) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				const kind = parts[2];
				const session = String(body.session ?? "main");
				const store = kind === "swarm" ? this.manager.swarms : this.manager.goals;
				try {
					if (body.action === "pause") return send(200, { [kind]: store.pause(parts[1], session) });
					if (body.action === "resume") return send(200, { [kind]: store.resume(parts[1], session) });
					if (body.action === "clear") return send(200, { cleared: store.clear(parts[1], session) });
					if (body.action !== undefined) throw new Error(kind === "swarm" ? "action is pause, resume or clear; to start a swarm send objective" : "action is pause, resume or clear; to set a goal send objective");
					if (typeof body.objective !== "string") throw new Error(kind === "swarm" ? "objective required: what is to be done" : "objective required: what should be reached");
					return send(200, { [kind]: store.set(parts[1], session, body.objective) });
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
			}
			// Ephemeral side questions (/btw): answered from the conversation snapshot without steering, pausing a goal, or mutating history.
			if (parts[0] === "agents" && parts[2] === "btw" && parts.length === 3) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				const session = String(body.session ?? "main");
				if (typeof body.question !== "string" || !body.question.trim()) throw new HttpError(400, "question required");
				const wait = body.wait !== false;
				let started: { id: string; promise: Promise<{ id: string; answer: string; model?: string }> };
				try {
					const gone = wait ? new AbortController() : undefined;
					if (gone) res.once("close", () => res.writableEnded || gone.abort());
					started = this.manager.btw.start(parts[1], session, body.question, gone?.signal);
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
				if (!wait) {
					// Errors are reported on the SSE stream (`agent/<id>/btw` phase: "error").
					void started.promise.catch(() => {});
					return send(202, { id: started.id });
				}
				try {
					return send(200, await started.promise);
				} catch (e) {
					throw new HttpError(500, errText(e));
				}
			}
			if (parts[0] === "agents" && parts[2] === "btw" && parts[3] === "cancel" && parts.length === 4) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				if (typeof body.id !== "string" || !body.id.trim()) throw new HttpError(400, "id required");
				return send(200, { cancelled: this.manager.btw.cancel(body.id) });
			}
			// What the owner does in a conversation's browser, in a UI that shows it: clicks and keys, or an address.
			// Only here: no agent has a tool for it, and the browser's own server checks every piece.
			if (parts[0] === "agents" && parts[2] === "browser" && (parts[3] === "input" || parts[3] === "open" || parts[3] === "inspect" || parts[3] === "close") && parts.length === 4) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				const session = String(body.session ?? "main");
				if (parts[3] === "input") return send(200, await this.manager.browserInput(parts[1], session, body.ops));
				if (parts[3] === "inspect") return send(200, { element: (await this.manager.browserInspect(parts[1], session, body.x, body.y)) ?? null });
				if (parts[3] === "close") return send(200, { closed: await this.manager.browserClose(parts[1], session) });
				if (typeof body.url !== "string" || !body.url.trim()) throw new HttpError(400, "url required");
				return send(200, await this.manager.browserOpen(parts[1], session, body.url, body.draft === true));
			}
			// Owner-only: bring the currently previewed app window to the front on the host computer.
			if (parts[0] === "agents" && parts[2] === "computer" && parts[3] === "focus" && parts.length === 4) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				const session = String(body.session ?? "main");
				return send(200, { ok: await this.manager.computerFocus(parts[1], session) });
			}
			// Owner-only: drive a conversation's iOS Simulator or Android Emulator/device from the Code pane.
			if (parts[0] === "agents" && parts[2] === "simulator" && parts[3] === "input" && parts.length === 4) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				const session = String(body.session ?? "main");
				return send(200, await this.manager.simulatorInput(parts[1], session, body.op ?? body));
			}
			// Conversation Canvas playground state, writes, state patches, live cursors, errors, and agent run results.
			if (parts[0] === "agents" && parts[2] === "canvas") {
				const agentId = parts[1];
				if (!this.cfg.agents[agentId]) throw new HttpError(404, "no such agent");
				const session = typeof body.session === "string" && body.session.trim() ? body.session.trim() : "main";
				const hostName = this.shares?.hostDisplayName() || os.hostname();
				const ownerActor = { id: "host", name: hostName, kind: "host" as const };
				try {
					if (parts.length === 3) {
						return send(200, {
							state: this.manager.canvas.setOpen(agentId, session, {
								...(typeof body.open === "boolean" ? { open: body.open } : {}),
								...(typeof body.activeId === "string" ? { activeId: body.activeId } : {}),
								source: "pine",
							}),
						});
					}
					if (parts[3] === "write" && parts.length === 4) {
						const doc = Array.isArray(body.edits)
							? this.manager.canvas.edit(agentId, session, {
									id: String(body.id ?? ""),
									edits: body.edits,
									title: typeof body.title === "string" ? body.title : undefined,
									open: typeof body.open === "boolean" ? body.open : true,
									actor: ownerActor,
									source: "pine",
								})
							: this.manager.canvas.write(agentId, session, {
									id: typeof body.id === "string" ? body.id : undefined,
									title: typeof body.title === "string" ? body.title : undefined,
									html: typeof body.html === "string" ? body.html : undefined,
									state: body.state && typeof body.state === "object" && !Array.isArray(body.state) ? body.state : undefined,
									open: typeof body.open === "boolean" ? body.open : true,
									actor: ownerActor,
									source: "pine",
								});
						return send(200, { doc });
					}
					if (parts[3] === "patch" && parts.length === 4) {
						if (typeof body.id !== "string" || !Array.isArray(body.ops)) throw new HttpError(400, "id and ops required");
						return send(200, this.manager.canvas.patchState(agentId, session, { id: body.id, ops: body.ops, actor: ownerActor, source: "pine" }));
					}
					if (parts[3] === "delete" && parts.length === 4) {
						if (typeof body.id !== "string") throw new HttpError(400, "id required");
						return send(200, { state: this.manager.canvas.delete(agentId, session, body.id, "pine") });
					}
					if (parts[3] === "errors" && parts.length === 4) {
						if (typeof body.id !== "string" || typeof body.version !== "number" || !Array.isArray(body.errors)) {
							throw new HttpError(400, "id, version, and errors required");
						}
						return send(200, { errors: this.manager.canvas.reportErrors(agentId, session, { id: body.id, version: body.version, errors: body.errors, actor: ownerActor }) });
					}
					if (parts[3] === "cursor" && parts.length === 4) {
						const surface = body.surface === "design" ? "design" : "canvas";
						const targetId = typeof body.targetId === "string" ? body.targetId : "";
						const cursor = this.manager.canvas.updateCursor(agentId, session, {
							surface,
							targetId,
							actorId: "host",
							name: hostName,
							actorKind: "host",
							x: typeof body.x === "number" ? body.x : undefined,
							y: typeof body.y === "number" ? body.y : undefined,
							visible: typeof body.visible === "boolean" ? body.visible : undefined,
							label: typeof body.label === "string" ? body.label : undefined,
							data: "data" in body ? body.data : undefined,
						});
						return send(200, { cursor });
					}
					if (parts[3] === "send" && parts.length === 4) {
						if (typeof body.id !== "string") throw new HttpError(400, "id required");
						return send(
							200,
							this.manager.sendCanvasMessage(agentId, session, {
								canvasId: body.id,
								text: typeof body.text === "string" ? body.text : undefined,
								data: body.data,
								target: typeof body.target === "string" ? body.target : undefined,
								actor: ownerActor,
							}),
						);
					}
					if (parts[3] === "run-result" && parts.length === 4) {
						if (typeof body.runId !== "string") throw new HttpError(400, "runId required");
						const settled = this.manager.canvas.resolveRun(body.runId, {
							ok: Boolean(body.ok),
							...("value" in body ? { value: body.value } : {}),
							...(typeof body.error === "string" ? { error: body.error } : {}),
						});
						return send(200, { ok: settled });
					}
					if (parts[3] === "sync" && parts.length === 4) {
						if (typeof body.id !== "string" || !body.id.trim()) throw new HttpError(400, "id required");
						const synced = this.manager.canvas.syncFromDisk(agentId, session, body.id.trim(), {
							actor: ownerActor,
							source: "pine",
							open: typeof body.open === "boolean" ? body.open : true,
							force: body.force === true,
						});
						if (!synced) throw new HttpError(404, "no such canvas on disk");
						return send(200, synced);
					}
					if (parts[3] === "import-folder" && parts.length === 4) {
						if (typeof body.sourceDir !== "string" || !body.sourceDir.trim()) throw new HttpError(400, "sourceDir required");
						const doc = await this.manager.canvas.importFolder(agentId, session, {
							sourceDir: body.sourceDir.trim(),
							title: typeof body.title === "string" ? body.title : undefined,
							id: typeof body.id === "string" ? body.id : undefined,
							actor: ownerActor,
							source: "pine",
							open: typeof body.open === "boolean" ? body.open : true,
						});
						return send(200, { doc });
					}
					if (parts[3] === "trust" && parts.length === 4) {
						if (typeof body.id !== "string" || !body.id.trim()) throw new HttpError(400, "id required");
						const doc = this.manager.canvas.trust(agentId, session, body.id.trim(), "pine");
						const capabilities = this.manager.canvasCapabilities(agentId, session, doc.id);
						return send(200, { doc, capabilities });
					}
					if (parts[3] === "host" && parts.length === 5) {
						if (typeof body.id !== "string" || !body.id.trim()) throw new HttpError(400, "id required");
						res.setTimeout(0);
						const ac = new AbortController();
						req.once("close", () => {
							if (!res.writableEnded) ac.abort();
						});
						if (parts[4] === "fetch") {
							return send(200, await this.manager.canvasHostFetch(agentId, session, body, ac.signal));
						}
						if (parts[4] === "exec") {
							return send(200, await this.manager.canvasHostExec(agentId, session, body, ac.signal));
						}
						if (parts[4] === "fs") {
							return send(200, await this.manager.canvasHostFs(agentId, session, body, ac.signal));
						}
					}
				} catch (e) {
					if (e instanceof HttpError) throw e;
					throw new HttpError(400, errText(e));
				}
			}
			// Conversation Design pane state synced between the owner's UI and the daemon (so the agent knows what is open/selected/pinned).
			if (parts[0] === "agents" && parts[2] === "design" && parts.length === 3) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				const session = String(body.session ?? "main");
				return send(200, this.manager.setDesign(parts[1], session, body, "owner"));
			}
			// Design workspace and frame CRUD + file/folder import and scope moves.
			if (parts[0] === "agents" && parts[2] === "design" && parts.length >= 4) {
				const agentId = parts[1];
				if (!this.manager.designsDir(agentId)) throw new HttpError(404, "no such agent");
				const session = typeof body.session === "string" && body.session.trim() ? body.session.trim() : undefined;
				const scope: DesignScope = isDesignScope(body.scope) ? body.scope : "agent";
				const designsRoot = this.manager.designsDir(agentId, session, scope);
				if (!designsRoot) throw new HttpError(404, "no such agent");
				if (scope === "session" && !session) throw new HttpError(400, "session required for session-scoped designs");
				const withScope = <T extends { slug: string }>(ws: T) => ({ ...ws, scope });
				try {
					if (parts[3] === "workspace" && parts.length === 4) {
						const preset = isDesignPreset(body.preset) ? (body.preset as DesignPreset) : undefined;
						const ws = await createDesignWorkspace(designsRoot, {
							name: typeof body.name === "string" ? body.name : undefined,
							slug: typeof body.slug === "string" ? body.slug : undefined,
							preset,
							blank: body.blank !== false,
						});
						return send(200, { workspace: withScope(ws) });
					}
					if (parts[3] === "workspace" && parts[4] === "rename" && parts.length === 5) {
						if (typeof body.workspace !== "string" || typeof body.name !== "string") throw new HttpError(400, "workspace and name required");
						return send(200, { workspace: withScope(await renameDesignWorkspace(designsRoot, body.workspace, body.name)) });
					}
					if (parts[3] === "workspace" && parts[4] === "delete" && parts.length === 5) {
						if (typeof body.workspace !== "string") throw new HttpError(400, "workspace required");
						await deleteDesignWorkspace(designsRoot, body.workspace);
						return send(200, { ok: true });
					}
					if (parts[3] === "workspace" && parts[4] === "move-scope" && parts.length === 5) {
						if (typeof body.workspace !== "string" || !isDesignScope(body.toScope)) throw new HttpError(400, "workspace and toScope required");
						if (!session) throw new HttpError(400, "session required to move workspace scope");
						const destRoot = this.manager.designsDir(agentId, session, body.toScope);
						if (!destRoot) throw new HttpError(404, "no such agent");
						const moved = await moveDesignWorkspace(designsRoot, body.workspace, destRoot, { destScope: body.toScope });
						const cur = this.manager.designOf(agentId, session);
						if (cur.workspace === body.workspace && (cur.scope ?? "agent") === scope) {
							this.manager.setDesign(agentId, session, { workspace: moved.slug, scope: body.toScope }, "owner");
						}
						return send(200, { workspace: moved });
					}
					if (parts[3] === "workspace" && parts[4] === "layout" && parts.length === 5) {
						if (typeof body.workspace !== "string" || !Array.isArray(body.frames)) throw new HttpError(400, "workspace and frames required");
						return send(200, { workspace: withScope(await updateWorkspaceLayout(designsRoot, body.workspace, body.frames)) });
					}
					if (parts[3] === "frame" && parts[4] === "create" && parts.length === 5) {
						if (typeof body.workspace !== "string") throw new HttpError(400, "workspace required");
						const preset = isDesignPreset(body.preset) ? (body.preset as DesignPreset) : undefined;
						const created = await createDesignFrame(designsRoot, body.workspace, {
							title: typeof body.title === "string" ? body.title : undefined,
							preset,
							file: typeof body.file === "string" ? body.file : undefined,
						});
						return send(200, { ...created, workspace: withScope(created.workspace) });
					}
					if (parts[3] === "frame" && parts[4] === "write" && parts.length === 5) {
						if (typeof body.workspace !== "string" || typeof body.file !== "string" || typeof body.text !== "string") {
							throw new HttpError(400, "workspace, file, and text required");
						}
						return send(200, await writeDesignFrame(designsRoot, body.workspace, body.file, body.text));
					}
					if (parts[3] === "frame" && parts[4] === "duplicate" && parts.length === 5) {
						if (typeof body.workspace !== "string" || typeof body.file !== "string") throw new HttpError(400, "workspace and file required");
						const dup = await duplicateDesignFrame(designsRoot, body.workspace, body.file);
						return send(200, { ...dup, workspace: withScope(dup.workspace) });
					}
					if (parts[3] === "frame" && parts[4] === "rename" && parts.length === 5) {
						if (typeof body.workspace !== "string" || typeof body.file !== "string" || typeof body.to !== "string") {
							throw new HttpError(400, "workspace, file, and to required");
						}
						const ren = await renameDesignFrame(designsRoot, body.workspace, body.file, body.to);
						return send(200, { ...ren, workspace: withScope(ren.workspace) });
					}
					if (parts[3] === "frame" && parts[4] === "delete" && parts.length === 5) {
						if (typeof body.workspace !== "string" || typeof body.file !== "string") throw new HttpError(400, "workspace and file required");
						return send(200, { workspace: withScope(await deleteDesignFrame(designsRoot, body.workspace, body.file)) });
					}
					if (parts[3] === "import-file" && parts.length === 4) {
						if (typeof body.name !== "string" || typeof body.data !== "string") throw new HttpError(400, "name and data required");
						const bytes = body.encoding === "base64" ? Buffer.from(body.data, "base64") : Buffer.from(body.data, "utf8");
						const imp = await importDesignFile(designsRoot, {
							workspace: typeof body.workspace === "string" ? body.workspace : undefined,
							name: body.name,
							bytes,
							width: typeof body.width === "number" ? body.width : undefined,
							height: typeof body.height === "number" ? body.height : undefined,
						});
						return send(200, { ...imp, workspace: withScope(imp.workspace) });
					}
					if (parts[3] === "import-folder" && parts.length === 4) {
						if (typeof body.sourceDir !== "string" || !body.sourceDir.trim()) throw new HttpError(400, "sourceDir required");
						const ws = await importDesignFolder(designsRoot, body.sourceDir.trim(), typeof body.name === "string" ? body.name : undefined);
						return send(200, { workspace: withScope(ws) });
					}
					if (parts[3] === "export" && parts.length === 4) {
						if (typeof body.workspace !== "string" || typeof body.file !== "string") throw new HttpError(400, "workspace and file required");
						if (!isDesignExportFormat(body.format)) throw new HttpError(400, 'format must be "pdf" or "png"');
						const gone = new AbortController();
						const onClose = () => {
							if (!res.writableEnded) gone.abort();
						};
						res.once("close", onClose);
						res.setTimeout(0);
						try {
							const rendered = await exportWorkspaceFrameFile(designsRoot, body.workspace, body.file, body.format, {
								width: typeof body.width === "number" ? body.width : undefined,
								height: typeof body.height === "number" ? body.height : undefined,
								scale: typeof body.scale === "number" ? body.scale : undefined,
								signal: gone.signal,
							});
							if (!rendered) throw new HttpError(404, "no such design file");
							if (res.writableEnded || res.destroyed) return;
							res.writeHead(200, {
								"content-type": rendered.mime,
								"content-disposition": disposition(rendered.name, `design.${body.format}`),
								"content-length": rendered.bytes.length,
								"cache-control": "no-store",
								"x-content-type-options": "nosniff",
							});
							res.end(rendered.bytes);
							return;
						} finally {
							res.off("close", onClose);
						}
					}
				} catch (e) {
					if (e instanceof HttpError) throw e;
					throw new HttpError(400, errText(e));
				}
			}
			// A UI that shows the browser itself says so, again and again while it runs: browser_show then opens no window.
			// The Pine app on this computer also says where its own browser is (`host`), which the agents' browsers become.
			if (url.pathname === "/browser/embedded") return this.manager.browserEmbedded(body.host), send(200, { ok: true });
			// The owner connects pine to the browsers of this computer (so that pine's extension finds it), or takes that back.
			// Only here and in `pine chrome`: no agent has a tool for it.
			// The owner's answer to a notice: not now, or seen.
			if (parts[0] === "notices" && parts.length === 2) {
				if (!this.notices) throw new HttpError(404, "no notices here");
				try {
					return send(200, { notices: await this.notices.answer(parts[1], String(body.answer ?? "")) });
				} catch (e) {
					throw new HttpError(400, (e as Error).message);
				}
			}
			// The owner's password vault. Only here: no agent has a tool for it, and what is typed for it goes no further than the vault's program.
			if (url.pathname === "/vault") {
				if (!this.vault) throw new HttpError(404, "no vault here");
				try {
					if (body.action === "connect") await this.vault.connect(body as any);
					else if (body.action === "unlock") await this.vault.unlock(body.password);
					else if (body.action === "lock") this.vault.lock();
					else if (body.action === "choose") await this.vault.choose(body.place, body.on);
					else if (body.action === "update") await this.vault.update();
					else if (body.action === "sync") await this.vault.sync();
					else if (body.action === "disconnect") await this.vault.disconnect();
					else throw new Error("action: connect, unlock, choose, lock, sync, update or disconnect");
				} catch (e) {
					if (e instanceof CodeNeeded) return send(200, { ...(await this.vault.state()), code: true });
					throw new HttpError(400, errText(e));
				}
				return send(200, await this.vault.state());
			}
			if (url.pathname === "/chrome") {
				if (typeof body.connect !== "boolean") throw new HttpError(400, "connect required: true or false");
				if (body.connect) connectChrome(this.cfg);
				else disconnectChrome(this.cfg);
				return send(200, chromeState(this.cfg));
			}
			if (parts[0] === "agents" && parts[2] === "programs" && parts[3] === "stop" && parts.length === 4) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				return send(200, { stopped: this.manager.stopProgram(parts[1], String(body.session ?? "main"), Number(body.id)) });
			}
			// The owner takes back their last message in a conversation (or, with `to`, an earlier one with
			// everything after it), or brings one back. Only here: no agent has a tool for it.
			if (parts[0] === "agents" && (parts[2] === "undo" || parts[2] === "redo") && parts.length === 3) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				if (parts[2] === "undo" && body.to !== undefined && !Number.isInteger(body.to)) throw new HttpError(400, "to: the number of your message to go back to before");
				try {
					if (parts[2] === "undo") return send(200, await this.manager.undo(parts[1], String(body.session ?? "main"), body.to as number | undefined));
					return send(200, await this.manager.redo(parts[1], String(body.session ?? "main")));
				} catch (e) {
					throw new HttpError(409, errText(e));
				}
			}
			// A new conversation that goes on from a message of the owner's. Only here, like undo: no agent has a tool for it.
			if (parts[0] === "agents" && parts[2] === "branch" && parts.length === 3) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				if (body.at !== undefined && !Number.isInteger(body.at)) throw new HttpError(400, "at: the number of the message to branch after");
				try {
					return send(200, await this.manager.branchSession(parts[1], String(body.session ?? "main"), body.at as number | undefined, typeof body.to === "string" ? body.to : undefined, { worktree: body.worktree === true }));
				} catch (e) {
					throw new HttpError(409, errText(e));
				}
			}
			// A conversation's worktree (src/worktrees.ts): made, adopted, merged, brought up to date and discarded by the owner alone.
			if (parts[0] === "agents" && parts[2] === "worktree" && (parts.length === 3 || (parts.length === 4 && ["adopt", "merge", "update", "remove"].includes(parts[3])))) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				if (typeof body.session !== "string" || !body.session) throw new HttpError(400, "session: the conversation's name");
				if (parts[3] === "merge" && body.how !== undefined && body.how !== "merge" && body.how !== "squash") throw new HttpError(400, 'how: "merge" (the default) or "squash"');
				if (parts[3] === "adopt" && (typeof body.path !== "string" || !body.path.trim())) throw new HttpError(400, "path: the worktree folder path");
				try {
					if (parts.length === 3) return send(200, await this.manager.makeWorktree(parts[1], body.session, { name: typeof body.name === "string" ? body.name : undefined, base: typeof body.base === "string" ? body.base : undefined }));
					if (parts[3] === "adopt") return send(200, await this.manager.adoptWorktree(parts[1], body.session, body.path));
					if (parts[3] === "merge") return send(200, await this.manager.mergeWorktree(parts[1], body.session, body.how === "squash" ? "squash" : "merge", typeof body.message === "string" ? body.message : undefined));
					if (parts[3] === "update") return send(200, await this.manager.updateWorktree(parts[1], body.session));
					return send(200, await this.manager.discardWorktree(parts[1], body.session, { keepBranch: body.keepBranch === true }));
				} catch (e) {
					const files = (e as { files?: unknown }).files;
					if (Array.isArray(files)) return send(409, { error: errText(e), conflicts: files });
					throw new HttpError(409, errText(e));
				}
			}
			// Dismiss a passive worktree/repo nudge for a conversation.
			if (parts[0] === "agents" && parts[2] === "nudge" && parts[3] === "dismiss" && parts.length === 4) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				const session = typeof body.session === "string" && body.session ? body.session : "main";
				const paths = Array.isArray(body.paths) ? body.paths.filter((p: unknown): p is string => typeof p === "string" && p.length > 0) : undefined;
				this.manager.dismissWorktreeNudge(parts[1], session, paths);
				return send(200, { ok: true });
			}
			// The owner's hand on a board: a task or a note of their own, and what becomes of a task.
			if ((parts[0] === "boards" && parts.length === 3) || (parts[0] === "agents" && parts[2] === "boards" && parts[3] === "post" && parts.length === 4)) {
				try {
					if (parts[0] === "agents") return send(200, this.manager.boardPost({ agent: parts[1], session: typeof body.session === "string" ? body.session : "main" }, body));
					if (parts[1] === "items") return send(200, this.manager.boardAct(Number(parts[2]), body.action, body.text, body));
					if (parts[2] === "post") return send(200, this.manager.boardPost({ board: Number(parts[1]) }, body));
					if (parts[2] === "remove") return send(200, this.manager.boardRemove(Number(parts[1])));
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
			}
			if (parts[0] === "agents" && parts[2] === "reset" && parts.length === 3) return send(200, { reset: await this.manager.resetSession(parts[1], body.session) });
			if (parts[0] === "agents" && parts[2] === "untaint" && parts.length === 3) {
				if (!this.cfg.agents[parts[1]]) throw new HttpError(404, "no such agent");
				try {
					return send(200, { untainted: this.manager.clearTaint(parts[1], typeof body.session === "string" ? body.session : undefined) });
				} catch (e) {
					throw new HttpError(400, errText(e));
				}
			}
			if (parts[0] === "tasks" && parts[2] === "cancel" && parts.length === 3) return send(200, { cancelled: this.manager.cancel(Number(parts[1])) });
			if (parts[0] === "tasks" && parts[2] === "now" && parts.length === 3) return send(200, { sent: this.manager.sendNow(Number(parts[1])) });
			if (parts[0] === "tasks" && parts[2] === "withdraw" && parts.length === 3) {
				const r = this.manager.withdraw(Number(parts[1]));
				return send(200, r ? { withdrawn: true, ...r } : { withdrawn: false });
			}
			// An agent's question, settled once from whichever client is first: the answer goes as the owner's message.
			if (parts[0] === "questions" && parts.length === 3 && (parts[2] === "answer" || parts[2] === "cancel")) {
				if (parts[2] === "answer" && (typeof body.answer !== "string" || !body.answer.trim())) throw new HttpError(400, 'send { "answer": "..." }: your words, or the number of an option');
				const id = /^\d+$/.test(parts[1]) ? Number(parts[1]) : Number.NaN;
				const r = Number.isSafeInteger(id) ? this.manager.settleQuestion(id, parts[2] === "answer" ? body.answer : undefined, "api") : undefined;
				return r ? send(200, r) : send(404, { error: "no such question" });
			}
			if (parts[0] === "approvals" && parts.length === 2) {
				const values = body.values && typeof body.values === "object" && !Array.isArray(body.values) ? (body.values as Record<string, string>) : undefined;
				const missing = body.allow === true ? this.approvals.missing(parts[1], values) : [];
				if (missing.length) throw new HttpError(400, `this request needs you to enter ${missing.join(", ")}: answer it in the terminal UI, where it is typed without being shown`);
				return send(200, { decided: this.approvals.decide(parts[1], body.allow === true, "api", body.always === true, values, body.persist === true) });
			}
			if (url.pathname === "/permissions") {
				const scope = typeof body.scope === "string" && body.scope.trim() ? body.scope.trim() : "global";
				if (scope !== "global" && !this.cfg.agents[scope]) throw new HttpError(400, `unknown agent "${scope}"`);
				if (body.add !== undefined) {
					const problems: string[] = [];
					const rule = parsePermissionRule(body.add, "permissions", problems);
					if (!rule) throw new HttpError(400, problems[0] ?? 'invalid permission rule: give { "action", "target", "effect": "allow" | "ask" | "deny" }');
					this.manager.addPermissionRule(scope, rule);
					return send(200, this.manager.permissionsList());
				}
				if (body.remove !== undefined) {
					const index = Number(body.remove);
					if (!Number.isInteger(index) || index < 0) throw new HttpError(400, "remove must be a non-negative rule index");
					const removed = this.manager.removePermissionRule(scope, index);
					if (!removed) throw new HttpError(404, "no permission rule at that index");
					return send(200, this.manager.permissionsList());
				}
				throw new HttpError(400, 'give "add" (a rule) or "remove" (an index)');
			}
			if (url.pathname === "/state") {
				if (typeof body.key !== "string") throw new HttpError(400, "key required");
				this.state.set(body.key, body.value ?? null, { source: "api", trust: "owner" });
				return send(200, { ok: true });
			}
			if (parts[0] === "shares") {
				if (!this.shares || !this.peers) throw new HttpError(404, "shares unavailable");
				try {
					if (url.pathname === "/shares/invite") {
						const role = body.role === undefined ? "viewer" : isShareRole(body.role) ? body.role : undefined;
						if (!role) throw new HttpError(400, 'role must be "viewer", "chat", or "collaborator"');
						if (typeof body.agent !== "string" || !body.agent) throw new HttpError(400, "agent required");
						const session = typeof body.session === "string" ? body.session : "";
						if (!session) throw new HttpError(400, "session required");
						const host = this.peers.ensureMeetHostForShares();
						const invite = this.shares.createInvite(body.agent, session, { ...host, role, create: true });
						return send(200, invite);
					}
					if (url.pathname === "/shares/grant/update") {
						if (typeof body.id !== "string" || !body.id) throw new HttpError(400, "id required");
						const role = isShareRole(body.role) ? body.role : undefined;
						if (!role) throw new HttpError(400, 'role must be "viewer", "chat", or "collaborator"');
						return send(200, { ok: true, grant: this.shares.updateGrantRole(body.id, role) });
					}
					if (url.pathname === "/shares/room/boards") {
						if (typeof body.agent !== "string" || !body.agent || typeof body.session !== "string" || !body.session) {
							throw new HttpError(400, "agent and session required");
						}
						if (!Array.isArray(body.boards)) throw new HttpError(400, "boards array required");
						const boardNames = body.boards.filter((b: unknown): b is string => typeof b === "string");
						const exposedBoards = this.shares.setRoomExposedBoards(body.agent, body.session, boardNames);
						return send(200, { ok: true, exposedBoards });
					}
					if (url.pathname === "/shares/agent/remove") {
						if (typeof body.agent !== "string" || typeof body.session !== "string" || typeof body.targetAgent !== "string") {
							throw new HttpError(400, "agent, session, and targetAgent required");
						}
						const ok = this.shares.removeRoomAgent(body.agent, body.session, {
							targetAgent: body.targetAgent,
							...(typeof body.grantId === "string" && body.grantId ? { grantId: body.grantId } : {}),
						});
						return send(200, { ok });
					}
					if (url.pathname === "/shares/typing") {
						if (typeof body.agent !== "string" || typeof body.session !== "string") throw new HttpError(400, "agent and session required");
						this.shares.setHostTyping(body.agent, body.session, Boolean(body.active));
						return send(200, { ok: true });
					}
					if (url.pathname === "/shares/seen") {
						if (typeof body.agent !== "string" || typeof body.session !== "string" || typeof body.taskId !== "number") {
							throw new HttpError(400, "agent, session, and taskId required");
						}
						this.shares.setHostSeen(body.agent, body.session, body.taskId);
						return send(200, { ok: true });
					}
					if (url.pathname === "/shares/invite/revoke") {
						if (typeof body.id !== "string") throw new HttpError(400, "id required");
						return send(200, { ok: this.shares.revokeInvite(body.id) });
					}
					if (url.pathname === "/shares/grant/revoke") {
						if (typeof body.id !== "string") throw new HttpError(400, "id required");
						return send(200, { ok: this.shares.revokeGrant(body.id) });
					}
					if (url.pathname === "/shares/stop") {
						if (typeof body.agent !== "string" || typeof body.session !== "string") throw new HttpError(400, "agent and session required");
						return send(200, { ok: true, ...this.shares.stopConversation(body.agent, body.session) });
					}
					if (url.pathname === "/shares/remote/redeem") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.link !== "string" || !body.link.trim()) throw new HttpError(400, "link required");
						res.setTimeout(0);
						const item = await this.remoteShares.redeem(body.link, {
							...(typeof body.displayName === "string" && body.displayName.trim() ? { displayName: body.displayName } : {}),
						});
						return send(200, item);
					}
					if (url.pathname === "/shares/remote/connect") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.id !== "string") throw new HttpError(400, "id required");
						res.setTimeout(0);
						return send(200, await this.remoteShares.connect(body.id));
					}
					if (url.pathname === "/shares/remote/upload") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.id !== "string" || typeof body.data !== "string" || !body.data) {
							throw new HttpError(400, "id and base64 data required");
						}
						res.setTimeout(0);
						const bytes = Buffer.from(body.data, "base64");
						return send(200, await this.remoteShares.uploadMedia(body.id, bytes));
					}
					if (url.pathname === "/shares/remote/send") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						const text = typeof body.text === "string" ? body.text.trim() : "";
						const mediaRefs = Array.isArray(body.media)
							? body.media.filter((m: unknown): m is string => typeof m === "string" && m.startsWith("share:")).slice(0, 4)
							: undefined;
						if (typeof body.id !== "string" || (!text && !mediaRefs?.length)) throw new HttpError(400, "id and text or media required");
						res.setTimeout(0);
						return send(200, await this.remoteShares.post(body.id, text, mediaRefs));
					}
					if (url.pathname === "/shares/remote/ask") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.id !== "string" || typeof body.agent !== "string" || !body.agent.trim() || typeof body.text !== "string" || !body.text.trim()) {
							throw new HttpError(400, "id, agent, and text required");
						}
						if (body.wait === false) {
							void this.remoteShares
								.askRoomAgent(body.id, body.agent.trim(), body.text.trim(), {
									...(typeof body.grantId === "string" && body.grantId.trim() ? { grantId: body.grantId.trim() } : {}),
								})
								.catch((err) => this.remoteShares?.reportAsyncError(body.id, `@${body.agent.trim()}`, err));
							return send(202, { ok: true });
						}
						res.setTimeout(0);
						return send(
							200,
							await this.remoteShares.askRoomAgent(body.id, body.agent.trim(), body.text.trim(), {
								...(typeof body.grantId === "string" && body.grantId.trim() ? { grantId: body.grantId.trim() } : {}),
							}),
						);
					}
					if (url.pathname === "/shares/remote/run-local") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.id !== "string" || typeof body.agent !== "string" || !body.agent.trim() || typeof body.text !== "string" || !body.text.trim()) {
							throw new HttpError(400, "id, agent, and text required");
						}
						if (body.wait === false) {
							await this.remoteShares.startLocalAgent(body.id, body.agent.trim(), body.text.trim());
							return send(202, { ok: true });
						}
						res.setTimeout(0);
						return send(200, await this.remoteShares.runLocalAgent(body.id, body.agent.trim(), body.text.trim()));
					}
					if (url.pathname === "/shares/remote/leave") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.id !== "string") throw new HttpError(400, "id required");
						return send(200, { ok: this.remoteShares.leave(body.id) });
					}
					if (url.pathname === "/shares/remote/profile") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.displayName !== "string" || !body.displayName.trim()) throw new HttpError(400, "displayName required");
						return send(200, { displayName: this.remoteShares.setDisplayName(body.displayName) });
					}
					if (url.pathname === "/shares/remote/typing") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.id !== "string") throw new HttpError(400, "id required");
						this.remoteShares.sendTyping(body.id, Boolean(body.active));
						return send(200, { ok: true });
					}
					if (url.pathname === "/shares/remote/seen") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.id !== "string" || typeof body.taskId !== "number") throw new HttpError(400, "id and taskId required");
						this.remoteShares.sendSeen(body.id, body.taskId);
						return send(200, { ok: true });
					}
					if (url.pathname === "/shares/remote/cursor") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.id !== "string") throw new HttpError(400, "id required");
						this.remoteShares.sendCursor(body.id, {
							surface: body.surface === "design" ? "design" : "canvas",
							targetId: typeof body.targetId === "string" ? body.targetId : "",
							x: typeof body.x === "number" ? body.x : undefined,
							y: typeof body.y === "number" ? body.y : undefined,
							visible: typeof body.visible === "boolean" ? body.visible : undefined,
							label: typeof body.label === "string" ? body.label : undefined,
							...("data" in body ? { data: body.data } : {}),
						});
						return send(200, { ok: true });
					}
					if (url.pathname === "/shares/remote/canvas/write") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.shareId !== "string") throw new HttpError(400, "shareId required");
						res.setTimeout(0);
						const doc = await this.remoteShares.canvasWrite(body.shareId, {
							id: typeof body.id === "string" ? body.id : undefined,
							title: typeof body.title === "string" ? body.title : undefined,
							html: typeof body.html === "string" ? body.html : undefined,
							edits: Array.isArray(body.edits) ? body.edits : undefined,
							state: body.state && typeof body.state === "object" && !Array.isArray(body.state) ? body.state : undefined,
							open: typeof body.open === "boolean" ? body.open : true,
						});
						return send(200, { doc });
					}
					if (url.pathname === "/shares/remote/canvas/patch") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.shareId !== "string" || typeof body.id !== "string" || !Array.isArray(body.ops)) {
							throw new HttpError(400, "shareId, id, and ops required");
						}
						res.setTimeout(0);
						return send(200, await this.remoteShares.canvasPatch(body.shareId, body.id, body.ops));
					}
					if (url.pathname === "/shares/remote/canvas/errors") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.shareId !== "string" || typeof body.id !== "string" || typeof body.version !== "number" || !Array.isArray(body.errors)) {
							throw new HttpError(400, "shareId, id, version, and errors required");
						}
						await this.remoteShares.canvasErrors(body.shareId, body.id, body.version, body.errors);
						return send(200, { ok: true });
					}
					if (url.pathname === "/shares/remote/canvas/send") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.shareId !== "string" || typeof body.id !== "string") throw new HttpError(400, "shareId and id required");
						res.setTimeout(0);
						return send(
							200,
							await this.remoteShares.canvasSend(body.shareId, {
								id: body.id,
								text: typeof body.text === "string" ? body.text : undefined,
								data: body.data,
								target: typeof body.target === "string" ? body.target : undefined,
							}),
						);
					}
					if (url.pathname === "/shares/remote/boards/post") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.shareId !== "string" || typeof body.text !== "string" || !body.text.trim()) {
							throw new HttpError(400, "shareId and text required");
						}
						const kind = body.kind === "note" ? "note" : "task";
						res.setTimeout(0);
						try {
							const artifactIds = Array.isArray(body.artifactIds)
								? body.artifactIds.filter((x: unknown): x is string => typeof x === "string" && x.trim().length > 0)
								: undefined;
							return send(
								200,
								await this.remoteShares.boardPost(body.shareId, {
									...(typeof body.board === "string" ? { board: body.board } : {}),
									...(body.scope === "local" || body.scope === "agent" ? { scope: body.scope } : {}),
									...(body.create === true ? { create: true } : {}),
									...(artifactIds?.length ? { artifactIds } : {}),
									kind,
									text: body.text,
								}),
							);
						} catch (err) {
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "rate_limited" ? 429 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (url.pathname === "/shares/remote/boards/upload") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.shareId !== "string" || !body.shareId || typeof body.path !== "string" || !body.path.trim()) {
							throw new HttpError(400, "shareId and path required");
						}
						const scope = body.scope === "local" || body.scope === "agent" ? body.scope : undefined;
						res.setTimeout(0);
						const gone = new AbortController();
						const onClose = () => {
							if (!res.writableEnded) gone.abort();
						};
						res.once("close", onClose);
						try {
							const artifact = await this.remoteShares.uploadBoardFile(body.shareId, body.path.trim(), {
								...(typeof body.board === "string" ? { board: body.board } : {}),
								...(scope ? { scope } : {}),
								...(typeof body.name === "string" && body.name.trim() ? { name: body.name.trim() } : {}),
								signal: gone.signal,
							});
							res.off("close", onClose);
							return send(200, { artifact });
						} catch (err) {
							res.off("close", onClose);
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "rate_limited" ? 429 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (url.pathname === "/shares/remote/boards/act") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						const itemId = Number(body.id);
						const action = body.action === "reopen" || body.action === "answer" || body.action === "done" || body.action === "remove" ? body.action : undefined;
						if (typeof body.shareId !== "string" || !Number.isInteger(itemId) || itemId <= 0 || !action) {
							throw new HttpError(400, "shareId, numeric id, and valid action required");
						}
						res.setTimeout(0);
						try {
							return send(
								200,
								await this.remoteShares.boardAct(body.shareId, {
									id: itemId,
									action,
									...(typeof body.text === "string" ? { text: body.text } : {}),
								}),
							);
						} catch (err) {
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "rate_limited" ? 429 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (url.pathname === "/shares/remote/boards/takeover") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.shareId !== "string" || !body.shareId) throw new HttpError(400, "shareId required");
						const scope = body.scope === "local" || body.scope === "agent" ? body.scope : undefined;
						res.setTimeout(0);
						try {
							return send(
								200,
								await this.remoteShares.takeOverAsHost(body.shareId, {
									...(typeof body.board === "string" ? { board: body.board } : {}),
									...(scope ? { scope } : {}),
									...(typeof body.agent === "string" && body.agent.trim() ? { agent: body.agent.trim() } : {}),
								}),
							);
						} catch (err) {
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "rate_limited" ? 429 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (url.pathname === "/shares/remote/boards/remove") {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						if (typeof body.shareId !== "string") throw new HttpError(400, "shareId required");
						const itemId = body.id !== undefined ? Number(body.id) : undefined;
						if (itemId !== undefined && (!Number.isInteger(itemId) || itemId <= 0)) {
							throw new HttpError(400, "id must be a positive integer");
						}
						res.setTimeout(0);
						try {
							return send(
								200,
								await this.remoteShares.boardRemove(body.shareId, {
									...(typeof body.board === "string" ? { board: body.board } : {}),
									...(itemId !== undefined ? { id: itemId } : {}),
								}),
							);
						} catch (err) {
							if (err instanceof PeerError) {
								const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "rate_limited" ? 429 : err.code === "offline" ? 503 : 500;
								throw new HttpError(status, err.message);
							}
							throw err;
						}
					}
					if (parts[1] === "remote" && parts[2] && parts[3] === "a2a" && parts.length === 5) {
						if (!this.remoteShares) throw new HttpError(404, "remote shares unavailable");
						const remoteId = parts[2];
						if (parts[4] === "send") {
							if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "a2a send payload required");
							res.setTimeout(0);
							return send(200, await this.remoteShares.a2aSend(remoteId, body));
						}
						if (parts[4] === "get") {
							if (typeof body.id !== "string" || !body.id.trim()) throw new HttpError(400, "id required");
							res.setTimeout(0);
							return send(
								200,
								await this.remoteShares.a2aGet(
									remoteId,
									body.id.trim(),
									typeof body.historyLength === "number" ? body.historyLength : undefined,
								),
							);
						}
						if (parts[4] === "cancel") {
							if (typeof body.id !== "string" || !body.id.trim()) throw new HttpError(400, "id required");
							res.setTimeout(0);
							return send(200, await this.remoteShares.a2aCancel(remoteId, body.id.trim()));
						}
					}
				} catch (err) {
					if (err instanceof PeerError) {
						const status = err.code === "bad_request" ? 400 : err.code === "forbidden" ? 403 : err.code === "rate_limited" ? 429 : err.code === "offline" ? 503 : 500;
						throw new HttpError(status, err.message);
					}
					throw err;
				}
			}
			if (parts[0] === "peers") {
				if (!this.peers) throw new HttpError(404, "peers unavailable");
				if (url.pathname === "/peers/settings") {
					this.peers.setSettings({
						...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
						...(typeof body.visible === "boolean" ? { visible: body.visible } : {}),
						...(typeof body.service === "string" ? { service: body.service } : {}),
					});
					return send(200, { ...this.peers.status(), remoteAgents: this.peers.allRemoteAgents() });
				}
				if (url.pathname === "/peers/add") {
					if (typeof body.name !== "string" || typeof body.sshHost !== "string") throw new HttpError(400, "name and sshHost required");
					res.setTimeout(0);
					const peer = await this.peers.addSsh({
						name: body.name,
						host: body.sshHost,
						access: body.access === "models" || body.access === "full" ? body.access : undefined,
						trust: body.trust === "owner" || body.trust === "untrusted" ? body.trust : undefined,
						agents: Array.isArray(body.agents) ? body.agents.map(String) : undefined,
						approval: body.approval === "auto" || body.approval === "ask" ? body.approval : undefined,
						rateLimit: typeof body.rateLimit === "number" ? body.rateLimit : undefined,
						files: typeof body.files === "boolean" ? body.files : undefined,
					});
					return send(200, { peer });
				}
				if (url.pathname === "/peers/invite") {
					if (typeof body.name !== "string") throw new HttpError(400, "name required");
					const invite = this.peers.createInvite({
						name: body.name,
						access: body.access === "models" || body.access === "full" ? body.access : undefined,
						trust: body.trust === "owner" || body.trust === "untrusted" ? body.trust : undefined,
						agents: Array.isArray(body.agents) ? body.agents.map(String) : undefined,
						approval: body.approval === "auto" || body.approval === "ask" ? body.approval : undefined,
						rateLimit: typeof body.rateLimit === "number" ? body.rateLimit : undefined,
						files: typeof body.files === "boolean" ? body.files : undefined,
					});
					return send(200, { invite });
				}
				if (url.pathname === "/peers/invite/revoke") {
					if (typeof body.id !== "string") throw new HttpError(400, "id required");
					return send(200, { revoked: this.peers.revokeInvite(body.id) });
				}
				if (url.pathname === "/peers/join") {
					if (typeof body.link !== "string") throw new HttpError(400, "link required");
					res.setTimeout(0);
					const peer = await this.peers.joinInvite({
						link: body.link,
						name: typeof body.name === "string" ? body.name : undefined,
						access: body.access === "models" || body.access === "full" ? body.access : undefined,
						trust: body.trust === "owner" || body.trust === "untrusted" ? body.trust : undefined,
						agents: Array.isArray(body.agents) ? body.agents.map(String) : undefined,
						approval: body.approval === "auto" || body.approval === "ask" ? body.approval : undefined,
						rateLimit: typeof body.rateLimit === "number" ? body.rateLimit : undefined,
						files: typeof body.files === "boolean" ? body.files : undefined,
					});
					return send(200, { peer });
				}
				if (url.pathname === "/peers/update") {
					if (typeof body.name !== "string") throw new HttpError(400, "name required");
					// Using this pine's sign-ins is for its owner to allow here, not for a peer to allow itself.
					if ((body.models !== undefined || body.modelRate !== undefined || body.access !== undefined) && req.headers[PEER_HEADER] !== undefined) {
						throw new HttpError(403, "what a paired computer may use is set on the computer that gives it: open Settings > Pair there");
					}
					const peer = this.peers.updatePeer(body.name, {
						...(typeof body.rename === "string" && body.rename ? { label: body.rename } : {}),
						...(body.access === "models" || body.access === "full" ? { access: body.access } : {}),
						...(body.trust === "owner" || body.trust === "untrusted" ? { trust: body.trust } : {}),
						...(Array.isArray(body.agents) ? { agents: body.agents.map(String) } : {}),
						...(body.approval === "auto" || body.approval === "ask" ? { approval: body.approval } : {}),
						...(typeof body.rateLimit === "number" ? { rateLimit: body.rateLimit } : {}),
						...(typeof body.files === "boolean" ? { files: body.files } : {}),
						...(typeof body.sshHost === "string" ? { sshHost: body.sshHost } : {}),
						...(Array.isArray(body.models) ? { models: body.models } : {}),
						...(typeof body.modelRate === "number" ? { modelRate: body.modelRate } : {}),
					});
					return send(200, { peer });
				}
				if (url.pathname === "/peers/remove") {
					if (typeof body.name !== "string") throw new HttpError(400, "name required");
					return send(200, { removed: this.peers.removePeer(body.name) });
				}
				if (url.pathname === "/peers/refresh") {
					if (typeof body.name !== "string") throw new HttpError(400, "name required");
					res.setTimeout(0);
					const agents = await this.peers.refreshCatalog(body.name);
					return send(200, { agents });
				}
				if (url.pathname === "/peers/nearby/pair") {
					if (typeof body.peerId !== "string") throw new HttpError(400, "peerId required");
					res.setTimeout(0);
					const resPair = await this.peers.pairNearby({
						peerId: body.peerId,
						name: typeof body.name === "string" ? body.name : undefined,
						access: body.access === "models" || body.access === "full" ? body.access : undefined,
						trust: body.trust === "owner" || body.trust === "untrusted" ? body.trust : undefined,
						agents: Array.isArray(body.agents) ? body.agents.map(String) : undefined,
						service: typeof body.service === "string" ? body.service : undefined,
						nonce: typeof body.nonce === "string" ? body.nonce : undefined,
					});
					return send(200, resPair);
				}
				if (url.pathname === "/peers/nearby/cancel") {
					if (typeof body.peerId !== "string") throw new HttpError(400, "peerId required");
					return send(200, { cancelled: this.peers.cancelNearby(body.peerId) });
				}
				if (url.pathname === "/peers/nearby/answer") {
					if (typeof body.id !== "string" || typeof body.allow !== "boolean") throw new HttpError(400, "id and allow required");
					const ans = this.peers.answerNearby(body.id, body.allow, {
						name: typeof body.name === "string" ? body.name : undefined,
						access: body.access === "models" || body.access === "full" ? body.access : undefined,
						trust: body.trust === "owner" || body.trust === "untrusted" ? body.trust : undefined,
						agents: Array.isArray(body.agents) ? body.agents.map(String) : undefined,
					});
					if (!ans.ok) throw new HttpError(400, ans.error);
					return send(200, ans);
				}
				if (url.pathname === "/peers/chat") {
					if (typeof body.peer !== "string" || typeof body.agent !== "string") throw new HttpError(400, "peer and agent required");
					const text = typeof body.text === "string" ? body.text : "";
					const rawFiles = Array.isArray(body.attachments) ? body.attachments : [];
					if (!text.trim() && !rawFiles.length) throw new HttpError(400, "text or attachments required");
					const peerRec = this.peers.get(body.peer);
					if (rawFiles.length && (!peerRec || !peerRec.files)) throw new HttpError(403, `file handoff is disabled for peer "${body.peer}"`);
					const files = rawFiles.map((f: any) => ({ from: String(f?.name ?? "file"), data: Buffer.from(String(f?.data ?? ""), "base64") }));
					const session = typeof body.session === "string" ? body.session : "";
					const title = typeof body.title === "string" ? body.title : undefined;
					const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : undefined;
					const thinking = typeof body.thinking === "string" && body.thinking.trim() ? body.thinking.trim() : undefined;
					const mode = typeof body.mode === "string" && body.mode.trim() ? body.mode.trim() : undefined;
					if (body.wait === false) {
						const started = this.peers.startDirectChat(body.peer, body.agent, session, text, {
							title,
							files: files.length ? files : undefined,
							model,
							thinking,
							mode,
						});
						started.done.catch(() => {});
						return send(202, { session: started.session, user: started.user, status: "running" });
					}
					res.setTimeout(0);
					const gone = new AbortController();
					res.once("close", () => !res.writableEnded && gone.abort());
					const out = await this.peers.sendDirectChat(body.peer, body.agent, session, text, {
						title,
						files: files.length ? files : undefined,
						signal: gone.signal,
						model,
						thinking,
						mode,
					});
					return send(200, { user: out.user, reply: out.reply, files: out.files.map((f) => ({ name: f.from, size: f.data.length })) });
				}
				if (url.pathname === "/peers/chat/cancel") {
					if (typeof body.peer !== "string" || typeof body.agent !== "string" || typeof body.session !== "string") throw new HttpError(400, "peer, agent, and session required");
					return send(200, { cancelled: this.peers.cancelDirectChat(body.peer, body.agent, body.session) });
				}
				if (url.pathname === "/peers/chat/delete") {
					if (typeof body.peer !== "string" || typeof body.agent !== "string" || typeof body.session !== "string") throw new HttpError(400, "peer, agent, and session required");
					const deleted = this.peers.deleteDirectChat(body.peer, body.agent, body.session);
					if (deleted) {
						const target = `${body.agent}@${body.peer}`;
						this.manager.pinSession(target, body.session, false);
						this.manager.setZone([{ agent: target, session: body.session }], null);
						this.manager.archiveSessions([{ agent: target, session: body.session }], false);
					}
					return send(200, { deleted });
				}
			}
			throw new HttpError(404, "not found");
		} catch (e) {
			if (e instanceof Refusal) return send(e.status, { error: e.message, ...e.more });
			if (e instanceof DownloadError) return send(e.status, { error: e.message });
			if (e instanceof PeerError) {
				const map: Record<PeerError["code"], number> = {
					bad_request: 400,
					forbidden: 403,
					denied: 403,
					rate_limited: 429,
					offline: 503,
					internal: 500,
				};
				return send(map[e.code] ?? 500, { error: e.message, code: e.code });
			}
			const status = e instanceof HttpError ? e.status : /unknown agent|too many queued|does not accept|invalid topic|invalid state key|busy|is not defined in models.json|mode must be one of|at most 10 files|larger than 20 MB|inbox folder|can attach files|usable server name|MCP server needs|not a valid URL|must use https|reasoning level must be/.test(errText(e)) ? 400 : 500;
			if (status === 500) this.log.error("http request failed", e);
			send(status, { error: status === 500 ? "internal error" : errText(e) });
		}
	}

	private async reloadAcp<T>(id: string, onError: (e: unknown) => T) {
		await this.manager.acp.drop(id);
		await this.manager.reloadModels();
		const probe = await this.manager.acp.probe(id).catch(onError);
		await this.manager.reloadModels();
		const chosen = probe && !(probe as { signIn?: string }).signIn ? await settleModel(this.cfg, this.manager, this.log, `acp-${id}`) : undefined;
		return { probe, chosen };
	}

	/**
	 * The commit a conversation's worktree branch left its base at, worked out here from the
	 * worktree's record (`branchBase`, what the side bar counts from) and never taken from the
	 * request. A conversation that is not in a worktree has none.
	 */
	private async sinceBase(agent: string, session: string): Promise<{ base: string; sha: string }> {
		const tree = this.manager.worktreeOf(agent, session);
		if (!tree) throw new HttpError(404, "this conversation does not work in a worktree, so it has no base to compare with");
		const ref = await branchBase(tree.path, tree.base, tree.from);
		const sha = ref === "HEAD" ? (await git(tree.path, ["rev-parse", "--verify", "--quiet", "HEAD"])).out.trim() : ref;
		if (!isSha(sha)) throw new HttpError(404, "the worktree's branch has no commit to compare with");
		return { base: tree.base, sha };
	}

	/** What the code pane says of a conversation's worktree beside its changes: its branch, and how far it is from its base. */
	private async worktreeLine(agent: string, session: string): Promise<{ branch: string; base: string; ahead: number; behind: number; dirty: number; merged: boolean } | undefined> {
		const w = await this.manager.worktreeStatus(agent, session).catch(() => undefined);
		return w && !w.gone ? { branch: w.branch, base: w.base, ahead: w.ahead, behind: w.behind, dirty: w.dirty, merged: w.merged } : undefined;
	}

	/** The part of the guard a page trips whatever the route: a browser sends Origin or Sec-Fetch-Site, a program calling us sends neither. */
	private guardWebPage(req: http.IncomingMessage): void {
		if (req.headers.origin || req.headers["sec-fetch-site"]) throw new HttpError(403, "requests from web pages are not accepted");
	}

	private guardBrowser(req: http.IncomingMessage): void {
		this.guardWebPage(req);
		const host = (req.headers.host ?? "").replace(/:\d+$/, "").replace(/^\[|\]$/g, "");
		const allowed = ["127.0.0.1", "localhost", "::1", this.cfg.http!.host];
		if (!allowed.includes(host)) throw new HttpError(403, "unexpected Host header");
	}

	private async raw(req: http.IncomingMessage, limit = MAX_BODY): Promise<Buffer> {
		const chunks: Buffer[] = [];
		let size = 0;
		for await (const c of req) {
			size += c.length;
			if (size > limit) throw new HttpError(413, "body too large");
			chunks.push(c);
		}
		return Buffer.concat(chunks);
	}

	private async json(req: http.IncomingMessage, limit = MAX_BODY): Promise<unknown> {
		if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "content-type must be application/json");
		const buf = await this.raw(req, limit);
		let parsed: unknown;
		try {
			parsed = buf.length ? JSON.parse(buf.toString("utf8")) : {};
		} catch {
			throw new HttpError(400, "invalid JSON");
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new HttpError(400, "JSON body must be an object");
		return parsed;
	}

	private hitLimit(key: string, max: number): number {
		const now = Date.now();
		if (this.hits.size > 400) {
			for (const [k, times] of this.hits) {
				const live = times.filter((t) => now - t < 60_000);
				if (live.length) this.hits.set(k, live);
				else this.hits.delete(k);
			}
		}
		const recent = (this.hits.get(key) ?? []).filter((t) => now - t < 60_000);
		if (recent.length >= max) throw new HttpError(429, "too many requests");
		recent.push(now);
		this.hits.set(key, recent);
		return now;
	}

	private undoHit(key: string, at: number): void {
		const recent = this.hits.get(key);
		if (!recent) return;
		const i = recent.lastIndexOf(at);
		if (i >= 0) recent.splice(i, 1);
	}

	/** A webhook: outside content by definition, so the event is untrusted whatever it says. */
	private async hook(name: string, req: http.IncomingMessage): Promise<{ id: number }> {
		// This route carries no token, so a page that can reach the port would otherwise be the one
		// caller that gets in unguarded. The Host is not checked here: a webhook from outside
		// arrives through a tunnel or proxy that forwards /hook/ under its own name, and a real
		// sender sends no Origin, so the page check alone leaves those working.
		this.guardWebPage(req);
		const hook = Object.hasOwn(this.cfg.http!.hooks, name) ? this.cfg.http!.hooks[name] : undefined;
		// A running event source of type webhook (or one of your own) takes requests under its name.
		const sourceHook = hook ? undefined : this.sources?.hookFor(name);
		if (!hook && !sourceHook) throw new HttpError(404, "not found");
		const peer = req.socket.remoteAddress ?? "unknown";
		const failKey = `auth:${name}:${peer}`;
		const failRecent = (this.hits.get(failKey) ?? []).filter((t) => Date.now() - t < 60_000);
		if (failRecent.length >= 60) throw new HttpError(429, "too many requests");

		const body = await this.raw(req);
		if (sourceHook) {
			let hitAt: number | undefined;
			try {
				hitAt = this.hitLimit(name, 120);
				await sourceHook({ headers: req.headers, body });
			} catch (e) {
				if (e instanceof HttpError) throw e;
				const status = typeof (e as any)?.status === "number" ? (e as any).status : 500;
				if (status === 401 || status === 403) {
					// Failed auth probes must not exhaust the authenticated delivery quota of a signed webhook.
					if (hitAt !== undefined) this.undoHit(name, hitAt);
					this.hitLimit(failKey, 60);
				}
				throw new HttpError(status, typeof (e as any)?.status === "number" ? errText(e) : "internal error");
			}
			return { id: 0 };
		}
		if (!hook) throw new HttpError(404, "not found");
		if (hook.secret) {
			const bearer = (req.headers.authorization ?? "").replace(/^Bearer /, "");
			const sig = String(req.headers["x-hub-signature-256"] ?? req.headers["x-signature"] ?? "").replace(/^sha256=/, "");
			const expected = crypto.createHmac("sha256", hook.secret).update(body).digest("hex");
			if (!(bearer && timingSafeEqual(bearer, hook.secret)) && !(sig && timingSafeEqual(sig, expected))) {
				this.hitLimit(failKey, 60);
				throw new HttpError(401, "bad signature");
			}
		}
		// Count authenticated deliveries separately from failed auth probes so unauthenticated traffic cannot starve signed hooks.
		this.hitLimit(name, 120);
		let payload: unknown;
		try {
			payload = JSON.parse(body.toString("utf8"));
		} catch {
			payload = { text: body.toString("utf8") };
		}
		const e = this.bus.publish(hook.topic, payload, { source: "http", trust: "untrusted" });
		return { id: e.id };
	}

	/**
	 * Every event as it happens. A client that asks for ids (`?ids=1`) gets `id:` on each stored event; one that resumes
	 * (`?after=` or `Last-Event-ID`) first gets the stored events it missed, a page at a time, then the live ones, nothing
	 * twice. Without either the frames are what they always were. Streamed text and other unstored events have no id.
	 */
	private stream(req: http.IncomingMessage, res: http.ServerResponse, q: URLSearchParams): void {
		const pattern = q.get("topic") ?? "#";
		const flag = (name: string) => q.get(name) === "1" || q.get(name) === "true";
		const persistedOnly = flag("persisted");
		const cursor = (v: string | null | undefined) => {
			if (!v || !/^\d+$/.test(v.trim())) return undefined;
			const n = Number(v.trim());
			return Number.isSafeInteger(n) ? n : undefined;
		};
		const header = req.headers["last-event-id"];
		const after = q.has("after") ? cursor(q.get("after")) : cursor(Array.isArray(header) ? header[0] : header);
		if (q.has("after") && after === undefined) throw new HttpError(400, `after must be an event id, a whole number 0 or more: got ${JSON.stringify(q.get("after"))}`);
		const withIds = after !== undefined || flag("ids");
		const frame = (e: PineEvent) => `${withIds && e.id ? `id: ${e.id}\n` : ""}data: ${JSON.stringify(e)}\n\n`;
		// Replay only what was stored at subscription time. New events, stored or not, share one queue so they stay in order.
		const bounds = after === undefined ? undefined : this.bus.bounds();
		let replaying = after !== undefined && bounds !== undefined && after < bounds.max;
		const held: Buffer[] = [];
		let heldBytes = 0;
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
		res.write(": connected\n\n");
		const gone = () => res.destroyed || res.writableEnded;
		const off = this.bus.subscribe(pattern, (e) => {
			if (gone() || (persistedOnly && !e.id)) return;
			if (!replaying) {
				// Let Node finish writing accepted frames. The socket timeout still cuts off a stalled reader.
				if (!res.write(frame(e)) && res.writableLength > MAX_SSE_BUFFER) res.end();
				return;
			}
			const chunk = Buffer.from(frame(e));
			heldBytes += chunk.length;
			// As with replay pages, one event can exceed the byte limit on its own.
			if (held.length >= MAX_HELD || (held.length && heldBytes > MAX_SSE_BUFFER)) return void res.end();
			held.push(chunk);
		}, "http-stream");
		const ping = setInterval(() => {
			if (!gone() && !res.writableNeedDrain) res.write(": ping\n\n");
		}, 20_000);
		res.setTimeout(60_000, () => res.destroy());
		res.once("close", () => {
			off();
			clearInterval(ping);
			held.length = 0;
		});
		if (!bounds || after === undefined || !replaying) return;

		void (async () => {
			if (after < bounds.min - 1) res.write(": gap\n\n");
			for (let at = after; !gone(); ) {
				const page = this.bus.replayPage(at, pattern, 500, bounds.max);
				for (const e of page.events) {
					if (gone()) return;
					if (!res.write(frame(e))) await drainOrClose(res);
				}
				if (page.done) break;
				at = page.cursor;
				await new Promise((r) => setImmediate(r));
			}
			while (held.length && !gone()) {
				const chunk = held.shift()!;
				heldBytes -= chunk.length;
				if (!res.write(chunk)) await drainOrClose(res);
			}
			replaying = false;
		})().catch((e) => {
			this.log.warn("event stream replay failed", errText(e));
			res.destroy();
		});
	}

	/** Check that a resolved local artifact target never points into pine's own closed config/data (outside the owning agent's workspace). */
	private isSafeLocalArtifactPath(realTarget: string, agentId: string): boolean {
		const home = realish(this.cfg.home);
		if (!isInside(home, realTarget)) return true;
		const ws = this.cfg.agents[agentId]?.workspace;
		return Boolean(ws && isInside(realish(ws), realTarget));
	}

	/** Check whether a daemon-recorded local deliverable path still exists on disk with its expected kind. */
	private localArtifactExists(rec: LocalArtifactRecord): boolean {
		try {
			const real = fs.realpathSync(rec.localPath);
			if (!this.isSafeLocalArtifactPath(real, rec.agent)) return false;
			const st = fs.statSync(real);
			return rec.kind === "folder" ? st.isDirectory() : st.isFile();
		} catch {
			return false;
		}
	}

	/** Annotate `missing: true` on host-local deliverables whose disk path has been moved or removed. */
	private annotateLocalArtifacts<T extends { meta?: { artifacts?: ConversationArtifactMeta[] } }>(tasks: T[]): T[] {
		if (!this.artifacts) return tasks;
		return tasks.map((t) => {
			const arts = t.meta?.artifacts;
			if (!Array.isArray(arts) || !arts.some((a) => a?.storage === "local")) return t;
			let changed = false;
			const nextArts = arts.map((a) => {
				if (a?.storage !== "local") return a;
				const rec = this.artifacts!.getLocal(a.id);
				const missing = !rec || rec.localPath !== a.localPath || !this.localArtifactExists(rec);
				if (Boolean(a.missing) === missing) return a;
				changed = true;
				return missing ? { ...a, missing: true } : { ...a, missing: undefined };
			});
			if (!changed) return t;
			return { ...t, meta: { ...t.meta, artifacts: nextArts } };
		});
	}

	/** Stream a host-only zero-copy local deliverable (regular file, or `?entry=` file inside a folder deliverable). */
	private async sendLocalArtifact(
		req: http.IncomingMessage,
		res: http.ServerResponse,
		rec: LocalArtifactRecord,
		entry: string | undefined,
		inline: boolean,
	): Promise<void> {
		let targetFile: string;
		let displayName: string;
		try {
			const realRoot = fs.realpathSync(rec.localPath);
			if (!this.isSafeLocalArtifactPath(realRoot, rec.agent)) {
				throw new HttpError(403, "local artifact path is closed");
			}
			const rootStat = fs.statSync(realRoot);
			if (rec.kind === "folder") {
				if (!rootStat.isDirectory()) throw new HttpError(404, "local folder missing");
				const safeEntry = safeLocalArtifactEntryPath(entry);
				if (!safeEntry) throw new HttpError(400, "invalid folder entry");
				const candidate = path.resolve(realRoot, safeEntry);
				const realFile = fs.realpathSync(candidate);
				if (!isInside(realRoot, realFile) || !this.isSafeLocalArtifactPath(realFile, rec.agent)) {
					throw new HttpError(403, "entry escapes folder");
				}
				const fileStat = fs.statSync(realFile);
				if (!fileStat.isFile()) throw new HttpError(404, "entry not found");
				targetFile = realFile;
				displayName = path.basename(safeEntry);
			} else {
				if (!rootStat.isFile()) throw new HttpError(404, "local file missing");
				targetFile = realRoot;
				displayName = rec.name;
			}
		} catch (err) {
			if (err instanceof HttpError) throw err;
			throw new HttpError(404, "local artifact missing");
		}
		// Always re-sniff magic bytes from disk so active content (HTML/SVG/JS) can never render inline.
		let head = Buffer.alloc(0);
		try {
			const fd = fs.openSync(targetFile, "r");
			try {
				const buf = Buffer.alloc(64);
				const n = fs.readSync(fd, buf, 0, 64, 0);
				head = buf.subarray(0, n);
			} finally {
				fs.closeSync(fd);
			}
		} catch {
			throw new HttpError(404, "local artifact unreadable");
		}
		const mediaType = sniffArtifactMime(head, displayName);
		const st = fs.statSync(targetFile);
		await this.sendArtifactFile(req, res, { name: displayName, mediaType, bytes: st.size }, targetFile, inline);
	}

	/** Stream a staged or local artifact with strict security headers and HTTP Range support for video/audio scrubbing. */
	private async sendArtifactFile(
		req: http.IncomingMessage,
		res: http.ServerResponse,
		rec: Pick<StagedArtifactRecord, "name" | "mediaType" | "bytes">,
		blobPath: string,
		inline: boolean,
	): Promise<void> {
		let size: number;
		try {
			const st = fs.statSync(blobPath);
			if (!st.isFile()) throw new HttpError(404, "artifact blob missing");
			size = st.size;
		} catch (err) {
			if (err instanceof HttpError) throw err;
			throw new HttpError(404, "artifact blob missing");
		}
		const baseHeaders: Record<string, string | number> = {
			...artifactHttpHeaders(rec, inline),
			"accept-ranges": "bytes",
		};
		const range = byteRange(typeof req.headers.range === "string" ? req.headers.range : undefined, size);
		if (range === "unsatisfiable") {
			res.writeHead(416, { ...baseHeaders, "content-range": `bytes */${size}` });
			res.end();
			return;
		}
		const start = range ? range.start : 0;
		const end = range ? range.end : size > 0 ? size - 1 : 0;
		const partial = Boolean(range);
		const length = size === 0 ? 0 : end - start + 1;
		res.writeHead(partial ? 206 : 200, {
			...baseHeaders,
			...(partial ? { "content-range": `bytes ${start}-${end}/${size}` } : {}),
			"content-length": length,
		});
		if (length === 0) {
			res.end();
			return;
		}
		const gone = new AbortController();
		const onClose = () => {
			if (!res.writableEnded) gone.abort();
		};
		res.once("close", onClose);
		try {
			const stream = fs.createReadStream(blobPath, { start, end });
			await pipeline(stream, res, { end: false, signal: gone.signal });
			if (!res.destroyed) res.end();
		} catch (err) {
			if (!gone.signal.aborted && !res.destroyed) {
				this.log.warn("artifact stream failed", errText(err));
				res.destroy();
			}
		} finally {
			res.off("close", onClose);
		}
	}
}
