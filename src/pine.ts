import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Agent, type Dispatcher, getGlobalDispatcher, Pool, setGlobalDispatcher } from "undici";
import { A2AWebRTCHost } from "./a2a-webrtc.ts";
import { AgentManager, NO_MODEL } from "./agents.ts";
import { AwakeClock } from "./awake.ts";
import { DaemonAccess } from "./access/daemon.ts";
import { type BoardArtifactRef, Boards, normalizeBoardArtifacts } from "./boards.ts";
import { loadConfig, mainAgentId, PINE_ROOT, type PineConfig, purposeOf, sharedFiles } from "./config.ts";
import { shareRoleCanChat } from "./live-links.ts";
import { seedBundledMcp } from "./mcp-config.ts";
import { modelOrigins } from "./models.ts";
import { HttpServer } from "./http.ts";
import { MediaThumbs } from "./media-thumbs.ts";
import { settleModel } from "./owner.ts";
import { PeerManager } from "./peers.ts";
import { PushService } from "./push.ts";
import { ArtifactStore } from "./artifacts.ts";
import { RemoteShareManager } from "./remote-shares.ts";
import { ShareManager } from "./shares.ts";
import type { CompleteOptions } from "./router.ts";
import { Router } from "./router.ts";
import { pineVersion } from "./service.ts";
import { SourceHost } from "./sources.ts";
import { Approvals, audit, findTools, Redactor } from "./security.ts";
import { Bus, compact, Kv, openDb, State, TaskStore } from "./store.ts";
import { rollLog } from "./cleanup.ts";
import { Scheduler } from "./timers.ts";
import { refreshChrome } from "./chrome.ts";
import { Vault } from "./vault.ts";
import { Notices } from "./notices.ts";
import { seedThemes, themesDir } from "./themes.ts";
import { seedViews, type ViewNews, viewsDir } from "./views.ts";
import { createLogger, errText, type Logger } from "./util.ts";

export interface Pine {
	cfg: PineConfig;
	bus: Bus;
	state: State;
	tasks: TaskStore;
	agents: AgentManager;
	approvals: Approvals;
	sources: SourceHost;
	schedules: Scheduler;
	peers: PeerManager;
	artifacts: ArtifactStore;
	push: PushService;
	access?: DaemonAccess;
	shares: ShareManager;
	remoteShares: RemoteShareManager;
	/** What pine has to tell or ask its owner at a start. */
	notices: Notices;
	http?: HttpServer;
	/** Bearer token of the control API. */
	token: string;
	warnings: string[];
	complete(o: CompleteOptions): Promise<string>;
	stop(): Promise<void>;
}

// Embedded daemons can overlap and stop in either order. Never restore a closed dispatcher.
const previousDispatcher = new Map<Dispatcher, Dispatcher>();
const draining = new Set<Agent>();

/** Give model streams their own header and idle timeouts; everything else keeps the defaults. */
function installModelTimeouts({ modelHeadersTimeoutMs: headersTimeout, modelStreamIdleMs: bodyTimeout }: PineConfig["limits"]) {
	const agent = new Agent({
		factory: (origin, opts) => new Pool(origin, modelOrigins.has(String(origin)) ? { ...opts, headersTimeout, bodyTimeout } : opts),
	});
	previousDispatcher.set(agent, getGlobalDispatcher());
	setGlobalDispatcher(agent);
	return async () => {
		const previous = previousDispatcher.get(agent)!;
		previousDispatcher.delete(agent);
		for (const [next, old] of previousDispatcher) if (old === agent) previousDispatcher.set(next, previous);
		if (getGlobalDispatcher() === agent) setGlobalDispatcher(previous);
		// A request through the global dispatcher can belong to another daemon. Leave it
		// alone until it finishes or the last daemon stops.
		const busy = () => Object.values(agent.stats).some((s) => s.size);
		if (previousDispatcher.size && busy()) {
			draining.add(agent);
			const release = () => {
				if (draining.has(agent) && !busy()) {
					draining.delete(agent);
					void agent.destroy();
				}
			};
			agent.on("disconnect", release).on("connectionError", release);
			return;
		}
		// close() waits for every response body to end. A live event stream may never end.
		const dispose = previousDispatcher.size ? [agent] : [agent, ...draining];
		if (!previousDispatcher.size) draining.clear();
		await Promise.all(dispose.map((a) => a.destroy()));
	};
}

function controlToken(cfg: PineConfig): string {
	if (cfg.http?.token) return cfg.http.token;
	const file = path.join(cfg.dataDir, "http-token");
	if (fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim();
	const token = crypto.randomBytes(24).toString("base64url");
	fs.writeFileSync(file, `${token}\n`, { mode: 0o600 });
	return token;
}

export async function startPine(opts: { home?: string; config?: PineConfig; log?: Logger; http?: boolean; logFile?: string; seedMcp?: boolean } = {}): Promise<Pine> {
	const cfg = opts.config ?? loadConfig(opts.home);
	// On a Mac: where git and the like are is looked up once, outside the sandbox, so that no sandboxed call has to (`findTools`). Not waited for.
	void findTools();
	const redactor = new Redactor();
	redactor.add(cfg.secrets);
	// With a log file (the terminal UI owns the screen) nothing is written to stderr.
	if (opts.logFile) fs.mkdirSync(path.dirname(opts.logFile), { recursive: true });
	const sink = opts.logFile ? (line: string) => fs.appendFileSync(opts.logFile!, `${redactor.text(line)}\n`) : (line: string) => void process.stderr.write(`${redactor.text(line)}\n`);
	const log = opts.log ?? createLogger(cfg.logLevel, "pine", sink);

	// The daemon must not pick up the settings, extensions or MCP servers of a pi you use by hand.
	process.env.PI_CODING_AGENT_DIR = path.join(cfg.dataDir, "pi");
	process.env.PI_SKIP_VERSION_CHECK = "1";
	process.env.PI_TELEMETRY = "0";
	process.env.PI_OFFLINE ??= "1";
	fs.mkdirSync(process.env.PI_CODING_AGENT_DIR, { recursive: true });
	for (const dir of [cfg.home, cfg.dataDir, path.join(cfg.home, "sandbox")]) {
		fs.mkdirSync(dir, { recursive: true });
		if (dir !== cfg.home) fs.chmodSync(dir, 0o700);
	}
	// A home from before there were files for all agents gets them, as `pine init` starts them: the
	// main agent writes them inside its sandbox, where on Linux only a file that exists can be opened to it.
	for (const file of sharedFiles(cfg)) {
		const start = path.join(PINE_ROOT, "examples", "home", path.basename(file));
		if (fs.existsSync(file) || !fs.existsSync(start)) continue;
		fs.copyFileSync(start, file);
		fs.chmodSync(file, 0o600);
	}
	// A home from before there were themes (or one made by hand) gets pine's own set, once.
	try {
		seedThemes(cfg.home);
	} catch (e) {
		log.warn(`could not put pine's themes into ${themesDir(cfg.home)}: ${errText(e)}`);
	}
	// The views of the app's panel, likewise; and the module views import, brought up to date for the owner's editor.
	let viewNews: ViewNews | undefined;
	try {
		viewNews = seedViews(cfg.home);
	} catch (e) {
		log.warn(`could not put pine's views into ${viewsDir(cfg.home)}: ${errText(e)}`);
	}
	// Where the owner connected pine to their own browser, the browser finds this pine: its Node, its code, its extension.
	try {
		refreshChrome(cfg);
	} catch (e) {
		log.warn(`could not bring pine's connection to your browser up to date: ${errText(e)}`);
	}
	// Until startup succeeds, unwind the same resources on an error as on a normal stop.
	await using startup = new AsyncDisposableStack();
	startup.defer(installModelTimeouts(cfg.limits));
	const db = openDb(cfg.dataDir);
	startup.defer(() => db.close());
	const bus = new Bus(db, log.child("bus"));
	startup.defer(() => bus.drain());
	const token = controlToken(cfg);
	redactor.add([token]);
	bus.redact = (p) => redactor.deep(p);
	const state = new State(db, bus);
	const kv = new Kv(db);
	// A home from before a bundled MCP server existed (such as `computer`) gets it once on startup.
	if (opts.seedMcp !== false) {
		try {
			const added = seedBundledMcp(cfg, kv);
			if (added.length) log.info(`added bundled MCP ${added.length === 1 ? "server" : "servers"} to pine.json: ${added.join(", ")}`);
		} catch (e) {
			log.warn(`could not add pine's bundled MCP servers to pine.json: ${errText(e)}`);
		}
	}
	// What this start has to tell the owner, beside what is told at every start until it is settled (src/notices.ts).
	if (cfg.unknownBundledMcp?.length) {
		const list = cfg.unknownBundledMcp.map((u) => `${u.name} ("${u.pine}" in ${u.where})`).join(", ");
		log.warn(`skipped unknown bundled MCP ${cfg.unknownBundledMcp.length === 1 ? "server" : "servers"} not in this version of pine: ${list}`);
	}
	const notices = new Notices(cfg, kv);
	if (viewNews) notices.views(viewNews);
	const tasks = new TaskStore(db);
	const boards = new Boards(db);
	// A secret that was typed into a conversation is taken out of the boards too.
	const scrubEvents = bus.scrub.bind(bus);
	bus.scrub = (secret) => {
		scrubEvents(secret);
		boards.scrub(secret);
	};
	const approvals = new Approvals(bus, log.child("approvals"), cfg.security.approvalTimeoutMs);
	const awake = new AwakeClock();
	startup.defer(() => awake.stop());
	const artifactQuota = () => cfg.cleanup.artifactsMb * 1024 * 1024;
	const artifacts = new ArtifactStore({ dir: path.join(cfg.dataDir, "artifacts"), quotaBytes: artifactQuota });
	const peers = new PeerManager({ cfg, bus, log: log.child("peers"), artifacts });
	const agents = new AgentManager({ cfg, bus, state, kv, tasks, boards, approvals, log: log.child("agents"), awake });
	agents.artifacts = artifacts;
	const push = new PushService({ cfg, bus, approvals, agents, log: log.child("push") });
	startup.defer(() => agents.stop());
	startup.defer(() => peers.stop());
	startup.defer(() => push.stop());
	approvals.setContext((req) => agents.approvalContext(req));
	const stopping = new AbortController();
	const complete = async (o: CompleteOptions): Promise<string> => {
		const signal = o.signal ? AbortSignal.any([stopping.signal, o.signal]) : stopping.signal;
		signal.throwIfAborted();
		const ref = o.model ?? cfg.defaults.model ?? Object.values(cfg.agents)[0].model;
		if (!ref) throw new Error(NO_MODEL);
		await agents.ensureModelsFresh();
		const model = agents.resolveModel(ref);
		const content: any[] = [{ type: "text", text: o.prompt }, ...(o.images ?? []).map((i) => ({ type: "image", data: i.data, mimeType: i.mimeType }))];
		const slot = await agents.limiterOf(ref).acquire(5, signal);
		try {
			signal.throwIfAborted();
			const msg: any = await agents.models.completeSimple(model, { systemPrompt: o.system, messages: [{ role: "user", content, timestamp: Date.now() }] } as any, { signal, sessionId: "pine-call" } as any);
			if (msg.stopReason === "error" || msg.stopReason === "aborted") throw new Error(msg.errorMessage ?? `model call ${msg.stopReason}`);
			return (msg.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
		} finally {
			slot.release();
		}
	};

	// Before init: a conversation may be on a model a paired computer shares.
	agents.peers = peers;
	peers.setBorrowedListener(() => agents.borrowedChanged());
	peers.setModelLender({ list: () => agents.lendableModels(), call: (call, peer, onEvent, signal) => agents.lendModel(call, peer, onEvent, signal, (text) => redactor.text(text)) });
	await agents.init();
	// eslint-disable-next-line prefer-const
	let sources: SourceHost;
	const router = new Router({ cfg, bus, state, manager: agents, complete, log: log.child("router"), mediaRoots: () => sources.mediaRoots });
	sources = new SourceHost({ cfg, bus, kv, redactor, router, log: log.child("sources"), http: Boolean(cfg.http && opts.http !== false), approvals, questions: agents });
	agents.sources = sources;
	agents.notices = notices;
	const vault = new Vault(cfg.dataDir, log.child("vault"));
	startup.defer(async () => vault.lock());
	agents.vault = vault;
	agents.router = router;
	const a2aHost = new A2AWebRTCHost({
		cfg,
		manager: agents,
		bus,
		tasks,
		peerId: peers.identity.peerId,
		redact: (text) => redactor.text(text),
		log: log.child("a2a"),
		artifacts,
	});
	agents.a2aHost = a2aHost;
	startup.defer(() => a2aHost.stop());
	const shares = new ShareManager({
		dataDir: cfg.dataDir,
		bus,
		log: log.child("shares"),
		artifacts,
		provider: {
			hasAgent: (agentId) => Boolean(cfg.agents[agentId]),
			agentMeta: (agentId) => {
				const a = cfg.agents[agentId];
				if (!a) return undefined;
				const desc = purposeOf(a) || a.description || undefined;
				return {
					id: a.id,
					...(a.color ? { color: a.color } : {}),
					...(a.initials ? { initials: a.initials } : {}),
					...(desc ? { description: desc } : {}),
				};
			},
			conversationInfo: (agentId, session) => {
				if (!cfg.agents[agentId]) return undefined;
				const conv = agents.conversations(agentId, { ephemeral: true }).find((c) => c.session === session);
				if (!conv) return undefined;
				return {
					session: conv.session,
					name: conv.name,
					outside: conv.outside,
					expires: conv.expires,
					folder: conv.folder,
					model: conv.model ?? cfg.agents[agentId]?.model ?? cfg.defaults.model,
					branch: conv.worktree?.branch,
				};
			},
			ensureConversation: (agentId, session) => agents.ensureConversation(agentId, session),
			listTasks: (agentId, session, limit) => tasks.list({ agent: agentId, session, limit }),
			transcript: (taskId) => agents.transcript(taskId),
			liveEvents: (agentId, session) => agents.liveEvents(agentId, session),
			taskImage: (taskId, idx) => agents.taskImage(taskId, idx),
			toolImage: (id) => agents.toolImage(id),
			workspaceMedia: (agentId, file, session) => agents.workspaceMediaForShare(agentId, file, session),
			probeWorkspaceMedia: (agentId, file, session) => agents.probeWorkspaceMediaForShare(agentId, file, session),
			resizeMedia: (() => {
				const thumbs = new MediaThumbs(cfg.dataDir);
				return (pic, width) => thumbs.variant(pic, width);
			})(),
			redact: (text) => redactor.text(text),
			boards,
			boardAct: (itemId, action, text) => {
				agents.boardAct(itemId, action, text);
			},
			boardRemove: (id) => agents.boardRemove(id).removed,
			roomHostAgents: (agentId, session) => agents.roomHostAgents(agentId, session),
			roomContext: (agentId, session) => agents.roomContextForGuest(agentId, session),
			roomImageRefs: (agentId, session, o) => agents.recentRoomImageRefs(agentId, session, o),
			postGuestMessage: (o) => agents.postGuestMessage(o),
			resetRoomChain: (agentId, session) => agents.resetRoomChain(agentId, session),
			onGuestRoomMessage: (o) =>
				agents.fanOutAmbientRoomAgents(o.agent, o.session, o.text, {
					speaker: o.guestName,
					fromGuestGrantId: o.grantId,
					onlyMentioned: o.onlyMentioned,
					excludeKeys: o.excludeKeys,
					allowOwnGrant: o.allowOwnGrant,
					generation: o.generation,
				}),
			onRoomAgentReplied: (o) => agents.chainRoomAgentReply(o),
			postRoomAgentTurn: (o) => agents.postRoomAgentTurn(o),
			onInviteCreated: (invite, info) => {
				if (invite.session) {
					const switchedToSafe = shareRoleCanChat(invite.role) && info?.firstChat ? agents.ensureSafeModeForShare(invite.agent, invite.session) : false;
					agents.recordNotice({
						agent: invite.agent,
						session: invite.session,
						label: "share: chat shared",
						body: invite.role === "collaborator" ? "Collaborator" : invite.role === "chat" ? "Can chat" : "View only",
						meta: ["reusable", "24h", ...(switchedToSafe ? ["safe mode"] : [])],
					});
				}
			},
			onGuestJoined: (grant) => {
				if (grant.session) {
					agents.recordJoinEvent({
						agent: grant.agent,
						session: grant.session,
						participant: { kind: "guest", name: grant.device, grantId: grant.id, role: grant.role },
					});
				}
			},
			onAgentJoined: ({ agent, session, grantId, guestName, remoteAgent }) => {
				agents.recordJoinEvent({
					agent,
					session,
					participant: {
						kind: "remote-agent",
						name: remoteAgent.id,
						agentId: remoteAgent.id,
						hostName: guestName,
						grantId,
						...(remoteAgent.color ? { color: remoteAgent.color } : {}),
						...(remoteAgent.initials ? { initials: remoteAgent.initials } : {}),
						sandboxed: true,
					},
				});
			},
			onGrantRevoked: (grantId) => void agents.cleanupGrantSessions(grantId),
			askGuestAgent: (o) => agents.askGuestAgent(o),
			canvasState: (agentId, session) => agents.canvas.sessionState(agentId, session),
			canvasGet: (agentId, session, id) => agents.canvas.get(agentId, session, id),
			canvasAsset: (agentId, session, id, file) => agents.canvas.readAsset(agentId, session, id, file),
			canvasWrite: (agentId, session, opts) =>
				opts.edits?.length
					? agents.canvas.edit(agentId, session, { id: opts.id ?? "", edits: opts.edits, title: opts.title, open: opts.open, actor: opts.actor, source: "shares" })
					: agents.canvas.write(agentId, session, { id: opts.id, title: opts.title, html: opts.html, state: opts.state, open: opts.open, actor: opts.actor, source: "shares" }),
			canvasPatch: (agentId, session, opts) => agents.canvas.patchState(agentId, session, { ...opts, source: "shares" }),
			canvasErrors: (agentId, session, opts) => agents.canvas.reportErrors(agentId, session, opts),
			canvasUpdateCursor: (agentId, session, input, excludeGrantId) => agents.canvas.updateCursor(agentId, session, input, excludeGrantId),
			canvasListCursors: (agentId, session) => agents.canvas.listCursors(agentId, session),
			designSnapshot: (agentId, session) => agents.sharedDesignSnapshot(agentId, session),
			a2a: a2aHost,
			peerTrust: (peerId, agentId) => peers.ownerPeerTrust(peerId, agentId),
			approveLargeArtifact: (o) =>
				agents.approveLargeArtifactTransfer({
					direction: "receive",
					peerName: `${o.remoteAgent}@${o.peerName}`,
					agentId: o.agent,
					session: o.session,
					files: o.files.map((f) => ({ filename: f.name, bytes: f.bytes })),
					totalBytes: o.totalBytes,
					reason: "large incoming room file transfer",
					signal: o.signal,
				}),
			sessionLevel: (agentId, session) => {
				const a = cfg.agents[agentId];
				return a ? agents.sessionLevel(a, session) : undefined;
			},
		},
	});
	startup.defer(() => shares.stop());
	const remoteShares = new RemoteShareManager({
		dataDir: cfg.dataDir,
		identity: peers.identity,
		bus,
		log: log.child("remote-shares"),
		artifacts: new ArtifactStore({ dir: path.join(cfg.dataDir, "shares", "remote-artifacts"), quotaBytes: artifactQuota }),
		provider: {
			hasAgent: (agentId) => Boolean(cfg.agents[agentId]),
			canSee: (agentId) => agents.agentCanSee(agentId),
			agentMeta: (agentId) => {
				const a = cfg.agents[agentId];
				if (!a) return undefined;
				return {
					id: a.id,
					...(a.color ? { color: a.color } : {}),
					...(a.initials ? { initials: a.initials } : {}),
					...(a.description ? { description: a.description } : {}),
				};
			},
			redact: (text) => redactor.text(text),
			readAgentMedia: (agentId, file, session) => agents.workspaceMediaForShare(agentId, file, session),
			readToolImage: (id) => agents.toolImage(id),
			askLocalAgentSandboxed: ({ agent, roomId, text, from, roomContext, roomInstruction, images, ambient, onSpoke, signal }) =>
				agents.askGuestAgent({
					agent,
					grantId: roomId,
					guestName: from,
					text,
					...(roomContext ? { roomContext } : {}),
					...(roomInstruction ? { roomInstruction } : {}),
					...(images?.length ? { images } : {}),
					...(ambient ? { ambient } : {}),
					...(onSpoke ? { onSpoke } : {}),
					signal,
				}),
			runLocalAgentInRoom: (o) => agents.runLocalAgentInRoom(o),
			onLeft: (shareId) => void agents.cleanupRemoteShareSessions(shareId),
			a2a: a2aHost,
			peerTrust: (peerId, agentId) => peers.ownerPeerTrust(peerId, agentId),
			approveLargeArtifact: (o) => agents.approveLargeArtifactTransfer(o),
			materializeArtifactsForAgent: (o) => agents.materializeArtifactsForAgent(o),
			createTakeOverHost: async (o) => {
				const agentId =
					o.agent && cfg.agents[o.agent]
						? o.agent
						: cfg.agents[mainAgentId(cfg)]
							? mainAgentId(cfg)
							: Object.keys(cfg.agents)[0];
				if (!agentId) throw new Error("no local agent configured to host takeover board");
				const slug = (o.boardName || o.sourceTitle || "board")
					.toLowerCase()
					.replace(/[^a-z0-9]+/g, "-")
					.replace(/^-|-$/g, "")
					.slice(0, 28) || "board";
				const session = `takeover-${slug}-${crypto.randomBytes(3).toString("hex")}`;
				const board = boards.ensure("local", agentId, session, o.boardName);
				const stagedByOldId = new Map<string, BoardArtifactRef>();
				for (const [oldId, file] of o.artifactFiles) {
					try {
						const tmp = path.join(os.tmpdir(), `pine-takeover-${crypto.randomBytes(6).toString("hex")}.bin`);
						fs.copyFileSync(file.path, tmp);
						const rec = artifacts.stageFromTempFile(tmp, {
							name: file.name,
							mediaType: file.mediaType,
							bytes: file.bytes,
							sha256: file.sha256,
							scope: { kind: "conversation", agent: agentId, session },
						});
						stagedByOldId.set(oldId, {
							id: rec.id,
							name: rec.name,
							mediaType: rec.mediaType,
							bytes: rec.bytes,
							sha256: rec.sha256,
						});
					} catch {
						// Missing/corrupt cached file; counted below as missing.
					}
				}
				const sorted = [...o.items].sort((a, b) => a.id - b.id);
				const idMap = new Map<number, number>();
				const copiedArtIds = new Set<string>();
				const missingArtIds = new Set<string>();
				const mapArtifacts = (raw: readonly BoardArtifactRef[] | undefined): BoardArtifactRef[] | undefined => {
					const list = normalizeBoardArtifacts(raw);
					if (!list?.length) return undefined;
					const mapped: BoardArtifactRef[] = [];
					for (const art of list) {
						const staged = stagedByOldId.get(art.id);
						if (staged) {
							copiedArtIds.add(art.id);
							mapped.push(staged);
						} else if (!art.expired) {
							missingArtIds.add(art.id);
							mapped.push({ ...art, expired: true });
						} else {
							mapped.push(art);
						}
					}
					return mapped;
				};
				let copiedTasks = 0;
				let copiedNotes = 0;
				for (const item of sorted) {
					if (item.kind !== "task") continue;
					const after = item.after
						.map((dep) => idMap.get(dep))
						.filter((n): n is number => n !== undefined);
					const created = boards.post(board, {
						kind: "task",
						text: item.text,
						...(item.data ? { data: item.data } : {}),
						by: item.by,
						trust: item.trust,
						...(item.tainted ? { tainted: item.tainted } : {}),
						...(after.length ? { after } : {}),
						artifacts: mapArtifacts(item.artifacts),
						long: true,
					});
					idMap.set(item.id, created.id);
					if (item.state === "blocked" && item.result) {
						boards.settle(created.id, "blocked", item.result, {
							untrusted: item.trust === "untrusted",
							...(item.tainted ? { tainted: item.tainted } : {}),
						});
					}
					copiedTasks++;
				}
				for (const item of sorted) {
					if (item.kind !== "note") continue;
					const about = item.about !== undefined ? idMap.get(item.about) : undefined;
					boards.post(board, {
						kind: "note",
						text: item.text,
						...(item.data ? { data: item.data } : {}),
						by: item.by,
						trust: item.trust,
						...(item.tainted ? { tainted: item.tainted } : {}),
						...(about !== undefined ? { about } : {}),
						artifacts: mapArtifacts(item.artifacts),
						long: true,
					});
					copiedNotes++;
				}
				let inviteLink = "";
				try {
					const host = peers.ensureMeetHostForShares();
					const invite = shares.createInvite(agentId, session, { ...host, role: "collaborator", create: true });
					inviteLink = invite.link;
				} catch {
					// Keep local takeover usable even if WebRTC/peers are currently disabled.
				}
				agents.recordNotice({
					agent: agentId,
					session,
					label: "board: taken over as host",
					body: `${o.boardName ? `Board "${o.boardName}"` : "Room board"} forked from ${o.sourceTitle} (${o.sourceHostName})`,
					meta: [
						o.offline ? "offline cache" : "clean handoff",
						`${copiedTasks} task${copiedTasks === 1 ? "" : "s"}`,
						`${copiedNotes} note${copiedNotes === 1 ? "" : "s"}`,
						...(missingArtIds.size ? [`${missingArtIds.size} missing file${missingArtIds.size === 1 ? "" : "s"}`] : []),
					],
				});
				return {
					agent: agentId,
					session,
					boardId: board.id,
					boardName: board.name,
					inviteLink,
					copiedTasks,
					copiedNotes,
					copiedArtifacts: copiedArtIds.size,
					missingArtifacts: missingArtIds.size,
					offline: o.offline,
				};
			},
		},
	});
	startup.defer(() => remoteShares.stop());
	agents.shares = shares;
	agents.remoteShares = remoteShares;
	agents.canvas.onChange = (agentId, session, ev) => shares.notifyCanvasChanged(agentId, session, ev);
	agents.canvas.onCursor = (agentId, session, cursor, excludeGrantId) => shares.broadcastCursor(agentId, session, cursor, excludeGrantId);
	peers.setShareManager(shares);
	peers.setA2AProvider(a2aHost);
	peers.setDelegateExecutor((call) => agents.runPeerDelegate(call));
	let http: HttpServer | undefined;
	let access: DaemonAccess | undefined;
	startup.defer(async () => access?.stop());
	startup.defer(async () => http?.stop());
	startup.defer(() => router.stop());
	router.start();
	startup.defer(() => sources.stop());
	await sources.start();
	const timers = new Scheduler(cfg, bus, kv, log.child("timers"), router);
	sources.onSubscriptionsPaused = (agentId, paused) => timers.setPaused(agentId, paused);
	timers.onChange = (agentId, session) => agents.goals.wakeupsChanged(agentId, session);
	agents.schedules = timers;
	startup.defer(() => timers.stop());
	timers.start();
	agents.goals.checkWaiting();
	peers.start();
	push.start();
	// The tidying, at the start and every few hours (src/cleanup.ts): the event log and the log file keep to
	// their window, and then what conversations and agents left behind goes by the owner's settings.
	const runTidy = async () => {
		const window = cfg.cleanup.eventDays * 86_400_000;
		const events = bus.prune(window);
		if (events) log.info(`removed ${events} events older than ${cfg.cleanup.eventDays} days`);
		tasks.pruneQuestions(window);
		const media = agents.pruneMedia(window);
		const logRolled = Boolean(opts.logFile && rollLog(opts.logFile, cfg.cleanup.logMb));
		if (logRolled) log.info(`the log held more than ${cfg.cleanup.logMb} MB: its older half was dropped`);
		const t = await agents.tidy();
		const oneOff = agents.pruneOneOff(window);
		if (oneOff) log.info(`removed ${oneOff} one-off task record${oneOff === 1 ? "" : "s"} older than ${cfg.cleanup.eventDays} days`);
		const stalePush = push.tidy();
		if (stalePush) log.info(`removed ${stalePush} stale push device${stalePush === 1 ? "" : "s"}`);
		const prunedShares = shares.prune((agentId, session) => Boolean(cfg.agents[agentId] && agents.conversations(agentId).some((c) => c.session === session)));
		if (prunedShares.expiredInvites || prunedShares.orphanGrants) {
			log.info(`pruned ${prunedShares.expiredInvites} expired share link(s) and ${prunedShares.orphanGrants} orphaned share grant(s)`);
		}
		const artifactWindow = Math.max(1, cfg.cleanup.receivedDays) * 86_400_000;
		const prunedArtifacts = artifacts.prune({ maxAgeMs: artifactWindow }) + remoteShares.artifacts.prune({ maxAgeMs: artifactWindow });
		if (prunedArtifacts) log.info(`pruned ${prunedArtifacts} expired conversation/room artifact(s)`);
		const compacted = compact(db);
		if (compacted) log.info("the database was compacted");
		const said = [
			t.conversations && `${t.conversations} conversation${t.conversations === 1 ? "" : "s"} not used for their time`,
			t.ephemeral && `${t.ephemeral} ephemeral session${t.ephemeral === 1 ? "" : "s"} moved to trash`,
			t.runs && `what ${t.runs} sub-agent run${t.runs === 1 ? "" : "s"} did step by step`,
			t.scratch && `${t.scratch} old temp file${t.scratch === 1 ? "" : "s"}`,
			t.caches && `${Math.round(t.caches / 1024 / 1024)} MB of caches`,
			t.folders && `${t.folders} old file${t.folders === 1 ? "" : "s"} in swept workspace folders`,
			t.trash && `${t.trash} trashed item${t.trash === 1 ? "" : "s"}`,
			t.sources && `${t.sources} received file${t.sources === 1 ? "" : "s"}`,
			t.worktrees && `${t.worktrees} worktree${t.worktrees === 1 ? "" : "s"} no conversation worked in`,
			events && `${events} old event${events === 1 ? "" : "s"}`,
			media && `${media} old tool picture${media === 1 ? "" : "s"}`,
			t.thumbs && `${t.thumbs} cached image thumbnail${t.thumbs === 1 ? "" : "s"}`,
			logRolled && "rolled the log",
		].filter(Boolean);
		if (said.length) log.info(`tidied: ${said.join(", ")}`);
		return { ...t, events, media, compacted, logRolled };
	};
	const tidy = () => void runTidy().catch((e) => log.warn(`could not tidy: ${errText(e)}`));
	tidy();
	const pruner = setInterval(tidy, 6 * 3_600_000);
	pruner.unref();
	startup.defer(() => clearInterval(pruner));
	startup.defer(() => stopping.abort());

	if (cfg.http && opts.http !== false) {
		const loopbackHost = cfg.http.host === "0.0.0.0" || cfg.http.host === "::" ? "127.0.0.1" : cfg.http.host;
		const daemonLine = async () => {
			if (!http) throw new Error("pine http control server is not running");
			const base = `http://${loopbackHost}:${http.port || cfg.http!.port}`;
			return JSON.stringify({ base, token, mode: "attached", started: false, home: cfg.home, version: pineVersion() });
		};
		access = new DaemonAccess({ dataDir: cfg.dataDir, bus, push, log: log.child("access"), daemon: daemonLine });
		agents.accessService = () => access!.service();
		http = new HttpServer({ cfg, bus, state, tasks, manager: agents, approvals, sources, schedules: timers, router, peers, artifacts, push, access, shares, remoteShares, log: log.child("http"), token, notices, vault, tidy: runTidy });
		await http.start();
		const activePort = http.port || cfg.http.port;
		peers.setControlTarget({ base: `http://${loopbackHost}:${activePort}`, token, home: cfg.home, version: pineVersion() });
		startup.defer(() => peers.setControlTarget(undefined));
		await access.start();
	}

	// A home whose model cannot answer while another one can (a sign-in with `pine login`, or a new home with no model yet):
	// it runs on that one. That does not hold up the start: asking for the models can take a moment.
	void settleModel(cfg, agents, log.child("agents"));

	const warnings = audit(cfg);
	for (const w of warnings) log.warn(`security: ${w}`);
	bus.publish("pine/started", { agents: Object.keys(cfg.agents) }, { source: "pine" });
	// Every so many days the main agent goes through the agents' workspaces with them (`cleanup.reviewDays`).
	timers.chore("review", () => cfg.cleanup.reviewDays, () => void agents.startReview().catch((e) => log.warn(`could not start the tidying of the workspaces: ${errText(e)}`)));
	// What was scheduled for the start (a schedule with `start`) fires now that everything is up.
	timers.started();
	const src = sources.list();
	log.info(`pine is up: ${Object.keys(cfg.agents).length} agents, ${cfg.routes.length} routes, ${src.length} event sources (${src.filter((s) => s.running).length} running)`);

	const running = startup.move();
	let stopped: Promise<void> | undefined;
	return {
		cfg, bus, state, tasks, agents, approvals, sources, schedules: timers, peers, artifacts, push, access, shares, remoteShares, notices, http, token, warnings, complete,
		stop: () => (stopped ??= running.disposeAsync()),
	};
}
