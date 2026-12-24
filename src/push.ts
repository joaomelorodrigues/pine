// Daemon-owned mobile push notification service (FCM HTTP v1 + APNs HTTP/2 via stateless relay).
//
// Owns:
// - Host push keypair (<dataDir>/push-host.json, mode 0600): X25519 for sealing phone->host actions
//   and Ed25519 for authenticating daemon->relay POST /push requests.
// - Registered mobile devices (<dataDir>/push-devices.json, mode 0600): push tokens + X25519 pubkeys
//   registered only over the authenticated control API.
// - Smart focus suppression: silences `done` while Desktop is focused, delays approvals/questions by
//   a short grace period (8 s) while focused, and sends silent `dismiss` pushes once resolved.
// - Live Activities (iOS minimal non-sensitive telemetry) & Live Updates (Android 16 E2E ProgressStyle).
// - E2E-sealed inline action execution (`approval`, `question`, `reply`) with replay & security guards.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentManager } from "./agents.ts";
import type { PineConfig } from "./config.ts";
import { ntfySend, ntfyTakeBack } from "./ntfy.ts";
import {
	cleanText,
	formatApprovalNotification,
	formatDoneNotification,
	formatQuestionNotification,
	questionQuickChoices,
	type ApprovalNotificationInput,
	type QuestionNotificationInput,
} from "./notifications.ts";
import {
	decodeRawKey,
	generatePushKeyPair,
	generateSigningKeyPair,
	openPushPayload,
	sealPushPayload,
	signPushRelayRequest,
	type IosLiveActivityRun,
	type IosLiveActivityState,
	type PushActionEnvelope,
	type PushAlertPayload,
	type PushDismissPayload,
	type PushLivePayload,
	type PushLiveRunItem,
} from "./push-crypto.ts";
import type { Approvals } from "./security.ts";
import { silent } from "./silent.ts";
import type { Bus } from "./store.ts";
import type { PineEvent } from "./types.ts";
import { AUTO_SESSION, errText, type Logger } from "./util.ts";

export const DEFAULT_PUSH_SERVICE = "https://pine-main.drcmda.workers.dev";
export const MAX_PUSH_DEVICES = 32;
export const PUSH_DEVICE_TTL_DAYS = 90;
const FOCUS_TTL_MS = 60_000;
const DEFAULT_GRACE_MS = 8_000;
const DEFAULT_LIVE_START_DELAY_MS = 5_000;
const DEFAULT_LIVE_THROTTLE_MS = 3_000;
const MAX_ACTION_EXP_AHEAD_MS = 5 * 60_000;
const MAX_NONCE_CACHE = 500;
const MAX_SENT_ALERTS = 500;
const MAX_LIVE_TOKENS_PER_DEVICE = 16;
const MAX_ANDROID_LIVE_RUNS = 4;
const MAX_ANDROID_QUIET_RUNS = 6;
const MAX_IOS_LIVE_RUNS = 3;

export type PushPlatform = "android" | "ios";

/** One mobile device registered with this daemon for push notifications. */
export interface PushDevice {
	deviceId: string;
	platform: PushPlatform;
	token: string;
	/** Raw 32-byte X25519 public key (base64url) used to E2E-seal push payloads for this device. */
	pushKey: string;
	/** APNs environment for iOS devices ("production" | "sandbox", default "production"). */
	apnsEnv?: "production" | "sandbox";
	/** Whether to send Live Activities (iOS) / Live Updates (Android 16) to this device. */
	liveActivities?: boolean;
	/** iOS 17.2+ ActivityKit push-to-start token (hex) for remotely starting Live Activities. */
	liveStartToken?: string;
	/** Per-conversation iOS ActivityKit update tokens keyed by `<agent>:<session>`. */
	liveTokens?: Record<string, { token: string; updatedAt: number }>;
	/** Optional custom push relay origin for self-hosted deployments. */
	service?: string;
	name?: string;
	updatedAt: number;
}

/** Public metadata returned by `GET /ui/push/info` (never exposes push tokens). */
export interface PushDeviceSummary {
	deviceId: string;
	platform: PushPlatform;
	liveActivities: boolean;
	hasLiveStartToken: boolean;
	name?: string;
	updatedAt: number;
}

/** Host keys kept in `<dataDir>/push-host.json` (mode 0600, daemon-only). */
interface PushHostKeys {
	x25519Private: string;
	x25519Public: string;
	ed25519Private: string;
	ed25519Public: string;
}

/** Wire body sent from daemon to Worker `POST /push`. */
export interface RelayPushRequest {
	platform: PushPlatform;
	token: string;
	/** "alert" | "dismiss" | "live" (FCM data or APNs alert/background/liveactivity). */
	kind: "alert" | "dismiss" | "live";
	/** High-priority wake for approvals/questions, normal for done/dismiss/live. */
	priority: "high" | "normal";
	/** Optional collapse/dedupe key (APNs apns-collapse-id / FCM collapseKey). */
	collapseId?: string;
	/** Optional APNs environment override ("production" | "sandbox"). */
	apnsEnv?: "production" | "sandbox";
	/** E2E-encrypted `pine-push-v1` envelope (present for alert, dismiss, and Android live). */
	sealed?: string;
	/** Recipient id bound as AAD in `sealed` (so NSE/Android knows which AAD to pass). */
	deviceId: string;
	/** iOS ActivityKit `liveactivity` push fields (minimal non-sensitive telemetry ONLY). */
	liveActivity?: {
		event: "start" | "update" | "end";
		timestamp: number;
		dismissalDate?: number;
		conversationKey: string;
		state: IosLiveActivityState;
	};
}

export interface PushActionResult {
	ok: boolean;
	status: number;
	error?: string;
	task?: number;
}

export interface PushServiceOptions {
	cfg: PineConfig;
	bus: Bus;
	approvals: Approvals;
	agents: AgentManager;
	log: Logger;
	fetch?: typeof globalThis.fetch;
	now?: () => number;
	graceMs?: number;
	liveStartDelayMs?: number;
	liveThrottleMs?: number;
	service?: string;
}

interface ActiveRun {
	key: string;
	agent: string;
	session: string;
	startedAt: number;
	status: "running" | "approval" | "question";
	phase?: "goal" | "swarm" | "board";
	boardId?: string;
	boardItemId?: number;
	step?: number;
	total?: number;
	detail?: string;
	/** True once past the start delay (or immediately for goals/swarms/board progress) and included in the live snapshot. */
	ready: boolean;
	startTimer?: ReturnType<typeof setTimeout>;
}

function liveStatusRank(status: ActiveRun["status"]): number {
	if (status === "approval") return 0;
	if (status === "question") return 1;
	return 2;
}

/** Sorts active runs so attention-needing, looped, progressing, and newest runs come first. */
function sortActiveRuns(runs: ActiveRun[]): ActiveRun[] {
	return [...runs].sort((a, b) => {
		const statusDiff = liveStatusRank(a.status) - liveStatusRank(b.status);
		if (statusDiff !== 0) return statusDiff;
		const phaseDiff = (a.phase ? 0 : 1) - (b.phase ? 0 : 1);
		if (phaseDiff !== 0) return phaseDiff;
		const aDet = a.step !== undefined && a.total !== undefined && a.total > 0 ? 0 : 1;
		const bDet = b.step !== undefined && b.total !== undefined && b.total > 0 ? 0 : 1;
		if (aDet !== bDet) return aDet - bDet;
		if (b.startedAt !== a.startedAt) return b.startedAt - a.startedAt;
		return a.key.localeCompare(b.key);
	});
}

/** Whether a run warrants a promoted Android 16+ Live Update / iOS Live Activity (attention or structured progress). */
function isPromotableRun(r: ActiveRun): boolean {
	return (
		r.status === "approval" ||
		r.status === "question" ||
		r.phase === "goal" ||
		r.phase === "swarm" ||
		r.phase === "board" ||
		(r.step !== undefined && r.total !== undefined && r.total > 0)
	);
}

/** Validates a relay service origin (`https://`, or `http://127.0.0.1` / `localhost` for local dev & tests). */
export function normalizePushService(raw: string | undefined): string | undefined {
	if (typeof raw !== "string" || !raw.trim()) return undefined;
	let u: URL;
	try {
		u = new URL(raw.trim());
	} catch {
		return undefined;
	}
	const isLocal = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
	if (u.protocol !== "https:" && !(u.protocol === "http:" && isLocal)) return undefined;
	if (!u.hostname || u.username || u.password) return undefined;
	return u.origin;
}

function sanitizeIosLiveRun(input: {
	agent: string;
	agentInitials?: string;
	accentHex?: string;
	status: IosLiveActivityRun["status"];
	phase?: "goal" | "swarm" | "board";
	step?: number;
	total?: number;
	startedAt: number;
}): IosLiveActivityRun {
	const out: IosLiveActivityRun = {
		agent: cleanText(input.agent, 32) || "Pine",
		status: input.status,
		startedAt: Math.floor(input.startedAt),
	};
	if (input.agentInitials) {
		const initials = cleanText(input.agentInitials, 4);
		if (initials) out.agentInitials = initials;
	}
	if (input.accentHex && /^#[0-9a-f]{6}$/i.test(input.accentHex)) out.accentHex = input.accentHex.toLowerCase();
	if (input.phase === "goal" || input.phase === "swarm" || input.phase === "board") out.phase = input.phase;
	if (typeof input.step === "number" && Number.isFinite(input.step) && input.step >= 0) out.step = Math.floor(input.step);
	if (typeof input.total === "number" && Number.isFinite(input.total) && input.total > 0) out.total = Math.floor(input.total);
	return out;
}

/**
 * Builds the ONLY data ever sent in an unencrypted iOS `liveactivity` push.
 * Apple delivers `liveactivity` directly to SpringBoard (bypassing NSE), so this helper enforces
 * the privacy invariant by allowing strictly minimal non-sensitive telemetry fields.
 */
export function buildIosLiveActivityState(input: {
	agent: string;
	agentInitials?: string;
	accentHex?: string;
	status: IosLiveActivityState["status"];
	phase?: "goal" | "swarm" | "board";
	step?: number;
	total?: number;
	startedAt: number;
	activeCount?: number;
	runs?: Array<{
		agent: string;
		agentInitials?: string;
		accentHex?: string;
		status: IosLiveActivityRun["status"];
		phase?: "goal" | "swarm" | "board";
		step?: number;
		total?: number;
		startedAt: number;
	}>;
}): IosLiveActivityState {
	const out: IosLiveActivityState = {
		agent: cleanText(input.agent, 32) || "Pine",
		status: input.status,
		startedAt: Math.floor(input.startedAt),
	};
	if (input.agentInitials) {
		const initials = cleanText(input.agentInitials, 4);
		if (initials) out.agentInitials = initials;
	}
	if (input.accentHex && /^#[0-9a-f]{6}$/i.test(input.accentHex)) out.accentHex = input.accentHex.toLowerCase();
	if (input.phase === "goal" || input.phase === "swarm" || input.phase === "board") out.phase = input.phase;
	if (typeof input.step === "number" && Number.isFinite(input.step) && input.step >= 0) out.step = Math.floor(input.step);
	if (typeof input.total === "number" && Number.isFinite(input.total) && input.total > 0) out.total = Math.floor(input.total);
	if (typeof input.activeCount === "number" && Number.isFinite(input.activeCount) && input.activeCount > 1) {
		out.activeCount = Math.min(99, Math.floor(input.activeCount));
		if (Array.isArray(input.runs) && input.runs.length > 1) {
			out.runs = input.runs.slice(0, MAX_IOS_LIVE_RUNS).map(sanitizeIosLiveRun);
		}
	}
	return out;
}

function ownerSession(session: unknown): session is string {
	return typeof session === "string" && session.length > 0 && !session.endsWith("~u") && !session.startsWith("_t");
}

function atomicWrite(file: string, content: string): void {
	fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.${crypto.randomBytes(4).toString("hex")}.tmp`;
	try {
		fs.writeFileSync(tmp, content, { mode: 0o600 });
		fs.renameSync(tmp, file);
	} catch (e) {
		fs.rmSync(tmp, { force: true });
		throw e;
	}
}

export class PushService {
	private cfg: PineConfig;
	private bus: Bus;
	private approvals: Approvals;
	private agents: AgentManager;
	private log: Logger;
	private fetchImpl: typeof globalThis.fetch;
	private now: () => number;
	private graceMs: number;
	private liveStartDelayMs: number;
	private liveThrottleMs: number;

	private hostFile: string;
	private devicesFile: string;
	private hostKeys: PushHostKeys;
	private devices = new Map<string, PushDevice>();
	private machineId?: string;
	private serviceOrigin: string;

	/** Desktop UI client focus timestamps (clientId -> { focused, at }). */
	private focusClients = new Map<string, { focused: boolean; at: number }>();
	/** Pending grace timers for approvals/questions while Desktop is focused (alertId -> timer). */
	private graceTimers = new Map<string, ReturnType<typeof setTimeout>>();
	/** Alert ids that were actually dispatched to mobile devices (so we only send silent dismiss for those). */
	private sentAlerts = new Map<string, number>();
	/** Active top-level runs consolidated into one Live Activity / Android 16 Live Update per host. */
	private activeRuns = new Map<string, ActiveRun>();
	private livePublished = false;
	private livePromoted = false;
	private iosLivePublished = false;
	private liveLastSentAt = 0;
	private liveThrottleTimer?: ReturnType<typeof setTimeout>;
	/** Single-use nonce replay cache for `POST /push/action` (nonce -> expiryMs). */
	private usedNonces = new Map<string, number>();
	private unsub?: () => void;
	private stopped = false;

	constructor(opts: PushServiceOptions) {
		this.cfg = opts.cfg;
		this.bus = opts.bus;
		this.approvals = opts.approvals;
		this.agents = opts.agents;
		this.log = opts.log;
		this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
		this.now = opts.now ?? Date.now;
		this.graceMs = opts.graceMs ?? DEFAULT_GRACE_MS;
		this.liveStartDelayMs = opts.liveStartDelayMs ?? DEFAULT_LIVE_START_DELAY_MS;
		this.liveThrottleMs = opts.liveThrottleMs ?? DEFAULT_LIVE_THROTTLE_MS;
		this.serviceOrigin =
			normalizePushService(opts.service) ??
			normalizePushService(process.env.PINE_PUSH_SERVICE) ??
			DEFAULT_PUSH_SERVICE;
		this.hostFile = path.join(this.cfg.dataDir, "push-host.json");
		this.devicesFile = path.join(this.cfg.dataDir, "push-devices.json");
		this.hostKeys = this.loadOrCreateHostKeys();
		this.loadDevices();
	}

	/** Starts listening to daemon Bus events for alerts, dismissals, and live progress. */
	start(): void {
		if (this.unsub) return;
		this.stopped = false;
		this.unsub = this.bus.subscribe(
			["approval/+", "question/+", "pine/board", "agent/+/started", "agent/+/done", "agent/+/failed", "agent/+/todos", "agent/+/goal", "agent/+/swarm"],
			(event) => this.onEvent(event),
			"push",
		);
	}

	/** Stops listening and clears pending timers. */
	stop(): void {
		this.stopped = true;
		this.unsub?.();
		this.unsub = undefined;
		for (const timer of this.graceTimers.values()) clearTimeout(timer);
		this.graceTimers.clear();
		for (const run of this.activeRuns.values()) {
			if (run.startTimer) clearTimeout(run.startTimer);
		}
		this.activeRuns.clear();
		if (this.liveThrottleTimer) {
			clearTimeout(this.liveThrottleTimer);
			this.liveThrottleTimer = undefined;
		}
		this.livePublished = false;
	}

	/** Public info handed to mobile devices during registration and to Settings UI. */
	info(): { machineId?: string; hostPushKey: string; service: string; devices: PushDeviceSummary[] } {
		const devices: PushDeviceSummary[] = [...this.devices.values()]
			.sort((a, b) => b.updatedAt - a.updatedAt)
			.map((d) => ({
				deviceId: d.deviceId,
				platform: d.platform,
				liveActivities: d.liveActivities !== false,
				hasLiveStartToken: Boolean(d.liveStartToken),
				...(d.name ? { name: d.name } : {}),
				updatedAt: d.updatedAt,
			}));
		return {
			...(this.machineId ? { machineId: this.machineId } : {}),
			hostPushKey: this.hostKeys.x25519Public,
			service: this.serviceOrigin,
			devices,
		};
	}

	/** Called by Desktop AccessHost when it starts or switches meeting service. */
	setHost(info: { machineId?: string; service?: string }): void {
		if (typeof info.machineId === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(info.machineId)) {
			this.machineId = info.machineId;
		}
		const svc = normalizePushService(info.service);
		if (svc) this.serviceOrigin = svc;
	}

	/** Records Desktop UI focus state (heartbeats expire after FOCUS_TTL_MS if Desktop crashes). */
	setFocus(clientId: string, focused: boolean): void {
		const id = cleanText(clientId, 64) || "desktop";
		this.focusClients.set(id, { focused: Boolean(focused), at: this.now() });
		if (this.focusClients.size > 32) {
			const cutoff = this.now() - FOCUS_TTL_MS;
			for (const [k, v] of this.focusClients) if (v.at < cutoff) this.focusClients.delete(k);
		}
	}

	/** True when at least one Desktop window reported focus within the TTL window. */
	isDesktopFocused(): boolean {
		const cutoff = this.now() - FOCUS_TTL_MS;
		for (const [k, v] of this.focusClients) {
			if (v.at < cutoff) {
				this.focusClients.delete(k);
				continue;
			}
			if (v.focused) return true;
		}
		return false;
	}

	/** Registers or updates a mobile device for push notifications. */
	registerDevice(input: {
		deviceId: string;
		platform: PushPlatform;
		token: string;
		pushKey: string;
		apnsEnv?: "production" | "sandbox";
		liveActivities?: boolean;
		liveStartToken?: string;
		service?: string;
		name?: string;
	}): { machineId?: string; hostPushKey: string; service: string } {
		const deviceId = typeof input.deviceId === "string" ? input.deviceId.trim() : "";
		if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(deviceId)) throw new Error("invalid deviceId");
		if (input.platform !== "android" && input.platform !== "ios") throw new Error('platform must be "android" or "ios"');
		const token = typeof input.token === "string" ? input.token.trim() : "";
		if (!token || token.length > 512) throw new Error("invalid push token");
		// Validate X25519 public key strictly (32 bytes base64url).
		decodeRawKey(input.pushKey, 32);
		const prev = this.devices.get(deviceId);
		const svc = normalizePushService(input.service);
		const liveStartToken =
			typeof input.liveStartToken === "string" && /^[0-9a-fA-F]{32,512}$/.test(input.liveStartToken.trim())
				? input.liveStartToken.trim()
				: prev?.liveStartToken;
		const rec: PushDevice = {
			deviceId,
			platform: input.platform,
			token,
			pushKey: input.pushKey,
			...(input.apnsEnv === "sandbox" || input.apnsEnv === "production" ? { apnsEnv: input.apnsEnv } : prev?.apnsEnv ? { apnsEnv: prev.apnsEnv } : {}),
			liveActivities: input.liveActivities !== undefined ? Boolean(input.liveActivities) : prev?.liveActivities ?? true,
			...(liveStartToken ? { liveStartToken } : {}),
			...(prev?.liveTokens ? { liveTokens: prev.liveTokens } : {}),
			...(svc ? { service: svc } : prev?.service ? { service: prev.service } : {}),
			...(typeof input.name === "string" && cleanText(input.name, 60) ? { name: cleanText(input.name, 60) } : prev?.name ? { name: prev.name } : {}),
			updatedAt: this.now(),
		};
		this.devices.set(deviceId, rec);
		this.trimDevices();
		this.saveDevices();

		// Push already-active runs when a device registers, rotates its token, or re-enables live updates.
		const shouldSeedLive =
			!this.stopped &&
			!this.onlyImportant() &&
			rec.liveActivities !== false &&
			(!prev ||
				prev.liveActivities === false ||
				prev.token !== rec.token ||
				(rec.platform === "ios" && Boolean(rec.liveStartToken) && rec.liveStartToken !== prev.liveStartToken));
		if (shouldSeedLive && this.activeRuns.size) {
			const readyRuns = [...this.activeRuns.values()].filter((r) => r.ready);
			if (readyRuns.length) {
				const now = this.now();
				this.livePublished = true;
				this.livePromoted = readyRuns.some(isPromotableRun);
				const res = this.dispatchLiveSnapshotToDevice(rec, readyRuns, now, {
					androidPriority: "high",
					iosAllowStart: true,
					iosShouldEnd: false,
				});
				if (res.iosDispatched) this.iosLivePublished = true;
			}
		}

		return {
			...(this.machineId ? { machineId: this.machineId } : {}),
			hostPushKey: this.hostKeys.x25519Public,
			service: rec.service ?? this.serviceOrigin,
		};
	}

	/** Updates or clears an iOS per-conversation ActivityKit push token. */
	setLiveToken(deviceId: string, conversationKey: string, token: string | null): boolean {
		const dev = this.devices.get(deviceId);
		if (!dev) return false;
		const key = cleanText(conversationKey, 128);
		if (!key) return false;
		const map = { ...(dev.liveTokens ?? {}) };
		if (!token) {
			delete map[key];
		} else {
			const clean = token.trim();
			if (!/^[0-9a-fA-F]{32,512}$/.test(clean)) throw new Error("invalid live activity token");
			map[key] = { token: clean, updatedAt: this.now() };
			// Keep live token map bounded per device.
			const entries = Object.entries(map).sort((a, b) => b[1].updatedAt - a[1].updatedAt);
			if (entries.length > MAX_LIVE_TOKENS_PER_DEVICE) {
				for (const [oldKey] of entries.slice(MAX_LIVE_TOKENS_PER_DEVICE)) delete map[oldKey];
			}
		}
		dev.liveTokens = Object.keys(map).length ? map : undefined;
		dev.updatedAt = this.now();
		this.saveDevices();
		return true;
	}

	/** Unregisters a mobile device (on logout, toggle off, or device removal). */
	removeDevice(deviceId: string): boolean {
		const existed = this.devices.delete(deviceId);
		if (existed) this.saveDevices();
		return existed;
	}

	/** Removes stale devices older than `maxAgeDays` (called by daemon cleanup). */
	tidy(maxAgeDays = PUSH_DEVICE_TTL_DAYS): number {
		if (maxAgeDays <= 0) return 0;
		const cutoff = this.now() - maxAgeDays * 86_400_000;
		let removed = 0;
		for (const [id, dev] of this.devices) {
			if (dev.updatedAt < cutoff) {
				this.devices.delete(id);
				removed++;
			}
		}
		if (removed) this.saveDevices();
		return removed;
	}

	/** Sends a test push notification to one registered device (or all devices if omitted). */
	async sendTest(deviceId?: string): Promise<{ sent: number; failed: number }> {
		const targets = deviceId ? (this.devices.get(deviceId) ? [this.devices.get(deviceId)!] : []) : [...this.devices.values()];
		if (!targets.length) return { sent: 0, failed: 0 };
		const payload: PushAlertPayload = {
			v: 1,
			kind: "alert",
			category: "test",
			id: `test:${this.now()}`,
			groupId: "pine:test",
			agent: "Pine",
			agentInitials: "P",
			session: "main",
			title: "Pine notifications active",
			body: "End-to-end encrypted push notifications are working on this device.",
			badge: this.attentionBadge(),
			...(this.machineId ? { machineId: this.machineId } : {}),
			ts: this.now(),
		};
		let sent = 0;
		let failed = 0;
		await Promise.all(
			targets.map(async (dev) => {
				const ok = await this.deliverSealed(dev, payload, "alert", "high", payload.id);
				if (ok) sent++;
				else failed++;
			}),
		);
		return { sent, failed };
	}

	/**
	 * Opens and executes a phone-to-daemon E2E-sealed inline action (`approval`, `question`, or `reply`).
	 * Assumes the transport caller (AccessHost via authenticated control API) already verified the
	 * paired device's Ed25519 signature against `deviceId`.
	 */
	executeAction(input: { deviceId: string; sealed: string; machineId?: string }): PushActionResult {
		const expectedMachineId = input.machineId ?? this.machineId;
		if (!expectedMachineId) return { ok: false, status: 503, error: "host machineId not ready" };
		if (typeof input.deviceId !== "string" || !input.deviceId || typeof input.sealed !== "string" || !input.sealed) {
			return { ok: false, status: 400, error: "deviceId and sealed required" };
		}
		let envelope: PushActionEnvelope;
		try {
			const plain = openPushPayload(this.hostKeys.x25519Private, expectedMachineId, input.sealed);
			envelope = JSON.parse(plain.toString("utf8")) as PushActionEnvelope;
		} catch {
			return { ok: false, status: 403, error: "invalid or tampered action envelope" };
		}
		if (!envelope || typeof envelope !== "object" || envelope.v !== 1) {
			return { ok: false, status: 400, error: "unsupported action envelope" };
		}
		if (envelope.machineId !== expectedMachineId || envelope.deviceId !== input.deviceId) {
			return { ok: false, status: 403, error: "envelope identity mismatch" };
		}
		const now = this.now();
		if (typeof envelope.exp !== "number" || !Number.isFinite(envelope.exp) || envelope.exp <= now || envelope.exp > now + MAX_ACTION_EXP_AHEAD_MS) {
			return { ok: false, status: 403, error: "action expired" };
		}
		if (typeof envelope.nonce !== "string" || envelope.nonce.length < 12 || envelope.nonce.length > 128) {
			return { ok: false, status: 400, error: "invalid nonce" };
		}
		// Replay protection: prune expired nonces and reject duplicates.
		for (const [k, exp] of this.usedNonces) if (exp <= now) this.usedNonces.delete(k);
		if (this.usedNonces.has(envelope.nonce)) return { ok: false, status: 409, error: "replayed action" };
		if (this.usedNonces.size >= MAX_NONCE_CACHE) {
			const oldest = this.usedNonces.keys().next().value;
			if (oldest !== undefined) this.usedNonces.delete(oldest);
		}
		this.usedNonces.set(envelope.nonce, envelope.exp);

		const act = envelope.action;
		if (!act || typeof act !== "object") return { ok: false, status: 400, error: "missing action" };
		const by = `push:${input.deviceId.slice(0, 12)}`;

		if (act.kind === "approval") {
			if (typeof act.id !== "string" || !act.id || typeof act.allow !== "boolean") {
				return { ok: false, status: 400, error: "invalid approval action" };
			}
			const pending = this.approvals.pending().find((r) => r.id === act.id);
			if (!pending) return { ok: false, status: 409, error: "approval already resolved" };
			// Security guard: approvals requiring secrets/inputs, sign_in, or choices must be answered in Pine.
			if (pending.inputs?.length || pending.tool === "sign_in" || pending.choices?.length) {
				return { ok: false, status: 400, error: "open Pine to answer this approval" };
			}
			// Security guard: never honor "Always here" on critical or tainted approvals.
			const allowAlways = act.allow && act.always === true && Boolean(pending.remember) && !pending.critical && !pending.tainted;
			const ok = this.approvals.decide(act.id, act.allow, by, allowAlways);
			return ok ? { ok: true, status: 200 } : { ok: false, status: 409, error: "approval already resolved" };
		}

		if (act.kind === "question") {
			if (typeof act.id !== "number" || !Number.isInteger(act.id) || typeof act.answer !== "string" || !act.answer.trim()) {
				return { ok: false, status: 400, error: "invalid question answer" };
			}
			const answer = act.answer.trim().slice(0, 4000);
			try {
				const res = this.agents.settleQuestion(act.id, answer, by);
				if (!res) return { ok: false, status: 404, error: "question not found" };
				if (!res.decided) return { ok: false, status: 409, error: "question already answered" };
				return { ok: true, status: 200, ...(res.task !== undefined ? { task: res.task } : {}) };
			} catch (e) {
				return { ok: false, status: 400, error: errText(e) };
			}
		}

		if (act.kind === "reply") {
			if (typeof act.agent !== "string" || !this.cfg.agents[act.agent] || !ownerSession(act.session)) {
				return { ok: false, status: 404, error: "unknown conversation" };
			}
			const text = typeof act.text === "string" ? act.text.trim().slice(0, 4000) : "";
			if (!text) return { ok: false, status: 400, error: "empty reply" };
			const task = this.agents.submit({
				agent: act.agent,
				session: act.session,
				prompt: text,
				trust: "owner",
				kind: "prompt",
				priority: 10,
				whenBusy: "steer",
			});
			return { ok: true, status: 200, task: task.id };
		}

		return { ok: false, status: 400, error: "unknown action kind" };
	}

	// ---- Bus event handling ------------------------------------------------------------------

	private onEvent(event: PineEvent): void {
		if (this.stopped) return;
		const p = event.payload && typeof event.payload === "object" ? (event.payload as Record<string, unknown>) : undefined;
		if (!p) return;

		if (event.topic === "approval/requested") {
			this.onApprovalRequested(p as unknown as ApprovalNotificationInput & { session?: string; title?: string; of?: string });
			return;
		}
		if (event.topic === "approval/decided") {
			const id = typeof p.id === "string" ? p.id : "";
			if (id) this.onAlertResolved(`approval:${id}`, typeof p.agent === "string" ? p.agent : undefined);
			return;
		}
		if (event.topic === "question/asked") {
			this.onQuestionAsked(p);
			return;
		}
		if (event.topic === "question/answered" || event.topic === "question/cancelled") {
			const id = typeof p.id === "number" ? p.id : undefined;
			if (id !== undefined) this.onAlertResolved(`question:${id}`, typeof p.agent === "string" ? p.agent : undefined);
			return;
		}
		if (event.topic === "pine/board") {
			this.onBoardEvent(p);
			return;
		}

		const parts = event.topic.split("/");
		if (parts[0] === "agent" && parts.length === 3) {
			const agentId = parts[1];
			const kind = parts[2];
			if (kind === "started") this.onAgentStarted(agentId, p);
			else if (kind === "done" || kind === "failed") this.onAgentEnded(agentId, kind, p);
			else if (kind === "todos") this.onAgentTodos(agentId, p);
			else if (kind === "goal" || kind === "swarm") this.onLoopUpdate(agentId, kind, p);
		}
	}

	private agentNotifyEnabled(agentId: string): boolean {
		const a = this.cfg.agents[agentId];
		return a ? a.notify !== false : true;
	}

	/** Whether the owner wants phones told only of what waits for them or went wrong (`ui.phoneAlerts`). */
	private onlyImportant(): boolean {
		return this.cfg.ui?.phoneAlerts === "important";
	}

	/** Whether anything is there to tell: a phone with the app, or the owner's ntfy server. */
	private reaches(): boolean {
		return this.devices.size > 0 || Boolean(this.cfg.ui?.ntfy);
	}

	private ntfyQueue: Promise<void> = Promise.resolve();
	/** One at a time and in order, so that a notification is never taken back before it is there. A server that is away for a moment is asked once more. */
	private toNtfy(say: () => Promise<void>): void {
		if (!this.cfg.ui?.ntfy) return;
		this.ntfyQueue = this.ntfyQueue.then(async () => {
			for (const wait of [0, 3000]) {
				if (wait) await new Promise((r) => setTimeout(r, wait).unref?.());
				if (this.stopped) return;
				try {
					return await say();
				} catch (e) {
					if (wait) this.log.warn(`ntfy: ${errText(e)}`);
				}
			}
		});
	}

	private agentVisuals(agentId: string): { agentName?: string; agentInitials?: string; agentColor?: string } {
		const a = this.cfg.agents[agentId];
		return {
			...(a?.name ? { agentName: a.name } : {}),
			...(a?.initials ? { agentInitials: a.initials } : {}),
			...(a?.color ? { agentColor: a.color } : {}),
		};
	}

	/** The agent as its owner reads it. */
	private calledOf(agentId: string): string {
		return this.cfg.agents[agentId]?.name ?? agentId;
	}

	private attentionBadge(): number {
		const pendingApprovals = this.approvals.pending().length;
		const openQuestions = this.agents.openQuestions().reduce((sum, turn) => sum + turn.asked.length, 0);
		return pendingApprovals + openQuestions;
	}

	private sessionTitleOf(agentId: string, session: string, fallback?: string): string | undefined {
		const raw = fallback || this.agents.conversationTitleOf?.(agentId, session);
		if (!raw) return undefined;
		const cleaned = cleanText(raw, 48);
		if (!cleaned || cleaned === "main" || cleaned === "new conversation" || AUTO_SESSION.test(cleaned)) return undefined;
		return cleaned;
	}

	private onApprovalRequested(req: ApprovalNotificationInput & { session?: string; title?: string; of?: string }): void {
		const notifyAgent = req.of ?? req.agent;
		if (!this.agentNotifyEnabled(notifyAgent)) return;
		const session = typeof req.session === "string" && req.session ? req.session : "main";
		const sessionTitle = this.sessionTitleOf(req.agent, session, req.title);
		const formatted = formatApprovalNotification({ ...req, agent: this.calledOf(req.agent) }, sessionTitle);
		const alertId = `approval:${req.id}`;
		const payload: PushAlertPayload = {
			v: 1,
			kind: "alert",
			category: "approval",
			id: alertId,
			groupId: `${req.agent}:${session}`,
			agent: req.agent,
			...this.agentVisuals(req.agent),
			session,
			...(sessionTitle ? { sessionTitle } : {}),
			title: formatted.title,
			...(formatted.options.subtitle ? { subtitle: formatted.options.subtitle } : {}),
			body: formatted.body,
			...(formatted.options.warning ? { warning: formatted.options.warning } : {}),
			...(req.critical ? { critical: true } : {}),
			...(req.tainted ? { tainted: true } : {}),
			approvalId: req.id,
			...(formatted.options.actions?.length ? { actions: formatted.options.actions } : {}),
			badge: this.attentionBadge(),
			...(this.machineId ? { machineId: this.machineId } : {}),
			ts: this.now(),
		};

		// Update active live run status if one is tracked for this conversation.
		this.updateLiveRunStatus(`${req.agent}:${session}`, "approval", formatted.body);
		if (!this.reaches()) return;

		this.scheduleOrSendAlert(alertId, payload, "high", () => this.approvals.pending().some((r) => r.id === req.id));
	}

	private onQuestionAsked(p: Record<string, unknown>): void {
		if (p.at !== 0) return;
		const agent = typeof p.agent === "string" ? p.agent : "";
		const session = typeof p.session === "string" ? p.session : "main";
		const qId = typeof p.id === "number" ? p.id : undefined;
		if (!agent || qId === undefined || !this.agentNotifyEnabled(agent)) return;
		const qInput: QuestionNotificationInput = {
			header: typeof p.header === "string" ? p.header : undefined,
			question: typeof p.question === "string" ? p.question : undefined,
			options: Array.isArray(p.options) ? (p.options as QuestionNotificationInput["options"]) : undefined,
			multiSelect: p.multiSelect === true,
		};
		const sessionTitle = this.sessionTitleOf(agent, session);
		const formatted = formatQuestionNotification(this.calledOf(agent), qInput, sessionTitle);
		const choices = questionQuickChoices(qInput);
		const alertId = `question:${qId}`;
		const payload: PushAlertPayload = {
			v: 1,
			kind: "alert",
			category: "question",
			id: alertId,
			groupId: `${agent}:${session}`,
			agent,
			...this.agentVisuals(agent),
			session,
			...(sessionTitle ? { sessionTitle } : {}),
			title: formatted.title,
			...(formatted.options.subtitle ? { subtitle: formatted.options.subtitle } : {}),
			body: formatted.body,
			questionId: qId,
			...(choices ? { choices } : {}),
			quickReply: true,
			badge: this.attentionBadge(),
			...(this.machineId ? { machineId: this.machineId } : {}),
			ts: this.now(),
		};

		this.updateLiveRunStatus(`${agent}:${session}`, "question", formatted.body);
		if (!this.reaches()) return;

		this.scheduleOrSendAlert(alertId, payload, "high", () =>
			this.agents.openQuestions(agent, session).some((turn) => turn.asked.some((q) => q.id === qId)),
		);
	}

	private onAlertResolved(alertId: string, agent?: string): void {
		// Cancel any pending focus grace timer before it ever pushes.
		const timer = this.graceTimers.get(alertId);
		if (timer) {
			clearTimeout(timer);
			this.graceTimers.delete(alertId);
		}
		// Restore any active live run waiting on this approval/question back to "running".
		if (agent) {
			let changed = false;
			for (const run of this.activeRuns.values()) {
				if (run.agent === agent && (run.status === "approval" || run.status === "question")) {
					run.status = "running";
					if (run.ready) changed = true;
				}
			}
			if (changed && this.livePublished) {
				const stillPromotable = [...this.activeRuns.values()].some((r) => r.ready && isPromotableRun(r));
				this.dispatchLiveSnapshot(stillPromotable !== this.livePromoted);
			}
		}
		// Only send a silent dismiss if we actually dispatched this alert to mobile.
		if (!this.sentAlerts.delete(alertId)) return;
		const dismiss: PushDismissPayload = {
			v: 1,
			kind: "dismiss",
			id: alertId,
			badge: this.attentionBadge(),
			...(this.machineId ? { machineId: this.machineId } : {}),
			ts: this.now(),
		};
		for (const dev of this.devices.values()) {
			void this.deliverSealed(dev, dismiss, "dismiss", "normal", `dismiss:${alertId}`);
		}
		this.toNtfy(() => ntfyTakeBack(this.cfg, alertId));
	}

	private onAgentStarted(agentId: string, p: Record<string, unknown>): void {
		if (Number(p.depth ?? 0) !== 0) return;
		if (!ownerSession(p.session)) return;
		if (!this.agentNotifyEnabled(agentId)) return;
		const session = p.session;
		const key = `${agentId}:${session}`;
		const existing = this.activeRuns.get(key);
		if (existing) {
			const changed = existing.status !== "running";
			existing.status = "running";
			if (changed && existing.ready && this.livePublished) this.dispatchLiveSnapshot(false);
			return;
		}
		const run: ActiveRun = {
			key,
			agent: agentId,
			session,
			startedAt: this.now(),
			status: "running",
			ready: false,
		};
		this.activeRuns.set(key, run);
		if (this.liveStartDelayMs <= 0) {
			run.ready = true;
			this.dispatchLiveSnapshot(!this.livePublished);
		} else {
			run.startTimer = setTimeout(() => {
				run.startTimer = undefined;
				if (this.activeRuns.get(key) === run && !this.stopped) {
					run.ready = true;
					this.dispatchLiveSnapshot(!this.livePublished);
				}
			}, this.liveStartDelayMs);
			run.startTimer.unref?.();
		}
	}

	private onAgentTodos(agentId: string, p: Record<string, unknown>): void {
		if (!ownerSession(p.session)) return;
		const key = `${agentId}:${p.session}`;
		const run = this.activeRuns.get(key);
		if (!run) return;
		const items = Array.isArray(p.items) ? (p.items as Array<{ text?: string; status?: string }>) : [];
		if (!items.length) return;
		const wasPromotable = isPromotableRun(run);
		const total = items.length;
		const done = items.filter((i) => i?.status === "done").length;
		const active = items.find((i) => i?.status === "in_progress");
		run.step = Math.min(total, done + (active ? 1 : 0));
		run.total = total;
		run.detail = active?.text ? cleanText(active.text, 80) : undefined;
		// Determinate todo progress qualifies for immediate promotion (no 5 s delay).
		if (run.startTimer) {
			clearTimeout(run.startTimer);
			run.startTimer = undefined;
		}
		run.ready = true;
		this.dispatchLiveSnapshot(!wasPromotable || !this.livePromoted);
	}

	private onLoopUpdate(agentId: string, phase: "goal" | "swarm", p: Record<string, unknown>): void {
		if (!ownerSession(p.session)) return;
		if (!this.agentNotifyEnabled(agentId)) return;
		const key = `${agentId}:${p.session}`;
		const status = String(p.status ?? "");
		let run = this.activeRuns.get(key);
		if (status === "active") {
			if (!run) {
				run = {
					key,
					agent: agentId,
					session: p.session,
					startedAt: this.now(),
					status: "running",
					phase,
					ready: true,
				};
				this.activeRuns.set(key, run);
			}
			run.phase = phase;
			run.ready = true;
			if (typeof p.round === "number") run.step = p.round;
			if (typeof p.until === "number" && p.until > 0) run.total = p.until;
			if (typeof p.note === "string") run.detail = cleanText(p.note, 80);
			// Goals and swarms start their Live Activity immediately (no 2 s delay).
			if (run.startTimer) {
				clearTimeout(run.startTimer);
				run.startTimer = undefined;
			}
			this.dispatchLiveSnapshot(true);
		} else if (run && run.phase === phase) {
			this.finishLiveRun(key, status === "failed" ? "error" : "done");
		}
	}

	private onBoardEvent(p: Record<string, unknown>): void {
		const change = typeof p.change === "string" ? p.change : "";
		const boardId = typeof p.board === "string" ? p.board : undefined;
		const itemId = typeof p.item === "number" ? p.item : undefined;

		if (change === "progress" && itemId !== undefined) {
			const prog = p.progress && typeof p.progress === "object" ? (p.progress as Record<string, unknown>) : undefined;
			const rawCurrent = typeof prog?.current === "number" && Number.isFinite(prog.current) ? prog.current : undefined;
			const rawTotal = typeof prog?.total === "number" && Number.isFinite(prog.total) && prog.total > 0 ? prog.total : undefined;
			if (rawCurrent === undefined || rawCurrent < 0 || rawTotal === undefined) return;
			const owner =
				this.agents.boardHolderSession?.(itemId) ??
				(p.scope === "local" && typeof p.agent === "string" && typeof p.session === "string"
					? { agent: p.agent, session: p.session }
					: undefined);
			if (!owner || !ownerSession(owner.session)) return;
			if (!this.agentNotifyEnabled(owner.agent)) return;

			const key = `${owner.agent}:${owner.session}`;
			let run = this.activeRuns.get(key);
			const wasPromotable = run ? isPromotableRun(run) : false;
			if (!run) {
				run = {
					key,
					agent: owner.agent,
					session: owner.session,
					startedAt: this.now(),
					status: "running",
					phase: "board",
					boardId,
					boardItemId: itemId,
					ready: true,
				};
				this.activeRuns.set(key, run);
			} else {
				if (!run.phase) run.phase = "board";
				run.boardId = boardId;
				run.boardItemId = itemId;
			}
			const total = Math.max(1, Math.round(rawTotal));
			run.step = Math.max(0, Math.min(total, Math.round(rawCurrent)));
			run.total = total;
			const summary = this.agents.boardProgressSummary?.(itemId);
			if (summary) run.detail = cleanText(summary, 80);
			if (run.startTimer) {
				clearTimeout(run.startTimer);
				run.startTimer = undefined;
			}
			run.ready = true;
			this.dispatchLiveSnapshot(!wasPromotable || !this.livePromoted);
			return;
		}

		if (change === "settled" || change === "released" || change === "removed") {
			const endStatus = p.state === "failed" ? "error" : "done";
			for (const run of [...this.activeRuns.values()]) {
				if (run.phase !== "board") continue;
				const match =
					itemId !== undefined ? run.boardItemId === itemId : boardId !== undefined && run.boardId === boardId;
				if (match) this.finishLiveRun(run.key, endStatus);
			}
		}
	}

	private onAgentEnded(agentId: string, kind: "done" | "failed", p: Record<string, unknown>): void {
		if (Number(p.depth ?? 0) !== 0) return;
		if (!ownerSession(p.session)) return;
		const session = p.session;
		const key = `${agentId}:${session}`;
		const status = String(p.status ?? kind);

		// End/update Live Activity / Android Live Update (keep alive while an active goal/swarm continues).
		const run = this.activeRuns.get(key);
		if (run && !run.phase) {
			this.finishLiveRun(key, status === "done" ? "done" : "error");
		}

		// Standard done/error alert rules (matching Desktop model.ts).
		if (!this.reaches()) return;
		if (!this.agentNotifyEnabled(agentId)) return;
		if (p.kind === "thread" || status === "cancelled") return;
		const rawText = typeof p.text === "string" ? p.text : "";
		if (status === "done" && (this.onlyImportant() || silent(rawText))) return;
		// Smart suppression: silence `done` / `error` pushes while Desktop is focused.
		if (this.isDesktopFocused()) return;

		const sessionTitle = this.sessionTitleOf(agentId, session);
		const formatted = formatDoneNotification(this.calledOf(agentId), status, rawText, typeof p.error === "string" ? p.error : undefined, sessionTitle);
		const taskId = typeof p.task === "number" ? p.task : this.now();
		const alertId = `done:${agentId}:${session}:${taskId}`;
		const payload: PushAlertPayload = {
			v: 1,
			kind: "alert",
			category: status === "done" ? "done" : "error",
			id: alertId,
			groupId: key,
			agent: agentId,
			...this.agentVisuals(agentId),
			session,
			...(sessionTitle ? { sessionTitle } : {}),
			title: formatted.title,
			...(formatted.options.subtitle ? { subtitle: formatted.options.subtitle } : {}),
			body: formatted.body,
			quickReply: true,
			badge: this.attentionBadge(),
			...(this.machineId ? { machineId: this.machineId } : {}),
			ts: this.now(),
		};
		this.sendAlertNow(alertId, payload, "normal");
	}

	private liveId(): string {
		return this.machineId ? `live:${this.machineId.slice(0, 56)}` : "live:active";
	}

	private liveKey(): string {
		return this.machineId ? `active:${this.machineId.slice(0, 56)}` : "active";
	}

	private updateLiveRunStatus(key: string, status: "approval" | "question", detail?: string): void {
		const run = this.activeRuns.get(key);
		if (!run) return;
		run.status = status;
		if (detail) run.detail = cleanText(detail, 80);
		if (run.startTimer) {
			clearTimeout(run.startTimer);
			run.startTimer = undefined;
		}
		run.ready = true;
		this.dispatchLiveSnapshot(true);
	}

	private finishLiveRun(key: string, endStatus: "done" | "error"): void {
		const run = this.activeRuns.get(key);
		if (!run) return;
		if (run.startTimer) clearTimeout(run.startTimer);
		this.activeRuns.delete(key);
		if (!run.ready || !this.livePublished) return;

		const remaining = [...this.activeRuns.values()].filter((r) => r.ready);
		if (remaining.length > 0) {
			this.dispatchLiveSnapshot(true);
		} else {
			this.endLiveSnapshot(run, endStatus);
		}
	}

	private dispatchLiveSnapshot(immediate: boolean): void {
		// Progress is nothing the owner has to act on. A card that is up already goes when its work ends.
		if (this.stopped || this.onlyImportant()) return;
		const readyRuns = [...this.activeRuns.values()].filter((r) => r.ready);
		if (!readyRuns.length) return;

		const now = this.now();
		if (!immediate && this.liveThrottleMs > 0 && now - this.liveLastSentAt < this.liveThrottleMs) {
			if (!this.liveThrottleTimer) {
				const wait = this.liveThrottleMs - (now - this.liveLastSentAt);
				this.liveThrottleTimer = setTimeout(() => {
					this.liveThrottleTimer = undefined;
					if (!this.stopped) this.dispatchLiveSnapshot(true);
				}, wait);
				this.liveThrottleTimer.unref?.();
			}
			return;
		}
		if (this.liveThrottleTimer) {
			clearTimeout(this.liveThrottleTimer);
			this.liveThrottleTimer = undefined;
		}

		const wasPublished = this.livePublished;
		const wasPromoted = this.livePromoted;
		const promoted = readyRuns.some(isPromotableRun);
		const iosShouldStart = promoted && !this.iosLivePublished;
		const iosShouldEnd = !promoted && this.iosLivePublished;
		this.livePublished = true;
		this.livePromoted = promoted;
		this.liveLastSentAt = now;

		const liveDevices = [...this.devices.values()].filter((d) => d.liveActivities !== false);
		if (!liveDevices.length) {
			if (iosShouldEnd) this.iosLivePublished = false;
			return;
		}

		// Wake Doze promptly when a live session starts or transitions promotion state.
		const androidPriority: "high" | "normal" = !wasPublished || promoted !== wasPromoted ? "high" : "normal";
		let tokensCleared = false;
		let iosDispatched = false;
		for (const dev of liveDevices) {
			const res = this.dispatchLiveSnapshotToDevice(dev, readyRuns, now, {
				androidPriority,
				iosAllowStart: iosShouldStart,
				iosShouldEnd,
			});
			if (res.tokensCleared) tokensCleared = true;
			if (res.iosDispatched) iosDispatched = true;
		}
		if (iosShouldEnd) this.iosLivePublished = false;
		else if (iosDispatched) this.iosLivePublished = true;
		if (tokensCleared) this.saveDevices();
	}

	private dispatchLiveSnapshotToDevice(
		dev: PushDevice,
		readyRuns: ActiveRun[],
		now: number,
		opts: { androidPriority: "high" | "normal"; iosAllowStart: boolean; iosShouldEnd: boolean },
	): { tokensCleared: boolean; iosDispatched: boolean } {
		const promotedRuns = sortActiveRuns(readyRuns.filter(isPromotableRun));
		const quietRuns = readyRuns
			.filter((r) => !isPromotableRun(r))
			.sort((a, b) => b.startedAt - a.startedAt);
		const promoted = promotedRuns.length > 0;
		const primary = promoted ? promotedRuns[0] : quietRuns[0];
		const activeCount = promotedRuns.length;
		const quietCount = quietRuns.length;
		const startedAt =
			promotedRuns.length > 1
				? Math.min(...promotedRuns.map((r) => r.startedAt))
				: primary.startedAt;
		const liveId = this.liveId();
		const liveKey = this.liveKey();
		const primaryVisuals = this.agentVisuals(primary.agent);

		const toAndroidItem = (r: ActiveRun): PushLiveRunItem => {
			const sessionTitle = this.sessionTitleOf(r.agent, r.session);
			return {
				agent: r.agent,
				...this.agentVisuals(r.agent),
				session: r.session,
				...(sessionTitle ? { sessionTitle } : {}),
				status: r.status,
				...(r.phase ? { phase: r.phase } : {}),
				...(r.step !== undefined ? { step: r.step } : {}),
				...(r.total !== undefined ? { total: r.total } : {}),
				...(r.detail ? { detail: r.detail } : {}),
				startedAt: r.startedAt,
			};
		};

		if (dev.platform === "android") {
			const runs = promoted ? promotedRuns.slice(0, MAX_ANDROID_LIVE_RUNS).map(toAndroidItem) : undefined;
			const quietItems = quietRuns.length ? quietRuns.slice(0, MAX_ANDROID_QUIET_RUNS).map(toAndroidItem) : undefined;
			const primaryTitle = this.sessionTitleOf(primary.agent, primary.session);
			const payload: PushLivePayload = {
				v: 1,
				kind: "live",
				id: liveId,
				groupId: liveId,
				agent: primary.agent,
				...primaryVisuals,
				session: primary.session,
				...(primaryTitle ? { sessionTitle: primaryTitle } : {}),
				status: primary.status,
				...(primary.phase ? { phase: primary.phase } : {}),
				...(primary.step !== undefined ? { step: primary.step } : {}),
				...(primary.total !== undefined ? { total: primary.total } : {}),
				...(primary.detail ? { detail: primary.detail } : {}),
				startedAt,
				activeCount,
				promoted,
				...(runs ? { runs } : {}),
				quietCount,
				...(quietItems ? { quietRuns: quietItems } : {}),
				...(this.machineId ? { machineId: this.machineId } : {}),
				ts: now,
			};
			void this.deliverSealed(dev, payload, "live", opts.androidPriority, liveId);
			return { tokensCleared: false, iosDispatched: false };
		}

		if (dev.platform === "ios") {
			if (opts.iosShouldEnd) {
				const tokensCleared = this.endIosLiveActivity(dev, primary, "done", now, liveId, liveKey, 0);
				return { tokensCleared, iosDispatched: false };
			}
			if (!promoted) return { tokensCleared: false, iosDispatched: false };
			// iOS Live Activity: strictly minimal non-sensitive telemetry ONLY (promotable runs only).
			const state = buildIosLiveActivityState({
				agent: this.calledOf(primary.agent),
				agentInitials: primaryVisuals.agentInitials,
				accentHex: primaryVisuals.agentColor,
				status: primary.status,
				phase: primary.phase,
				step: primary.step,
				total: primary.total,
				startedAt,
				activeCount,
				runs:
					activeCount > 1
						? promotedRuns.slice(0, MAX_IOS_LIVE_RUNS).map((r) => {
								const v = this.agentVisuals(r.agent);
								return {
									agent: this.calledOf(r.agent),
									agentInitials: v.agentInitials,
									accentHex: v.agentColor,
									status: r.status,
									phase: r.phase,
									step: r.step,
									total: r.total,
									startedAt: r.startedAt,
								};
							})
						: undefined,
			});
			const activeToken = dev.liveTokens?.[liveKey]?.token;
			const targetToken = activeToken ?? (opts.iosAllowStart ? dev.liveStartToken : undefined);
			if (!targetToken) return { tokensCleared: false, iosDispatched: false };
			const apnsEvent: "start" | "update" = activeToken ? "update" : "start";
			const req: RelayPushRequest = {
				platform: "ios",
				token: targetToken,
				kind: "live",
				priority: "normal",
				collapseId: liveId,
				...(dev.apnsEnv ? { apnsEnv: dev.apnsEnv } : {}),
				deviceId: dev.deviceId,
				liveActivity: {
					event: apnsEvent,
					timestamp: Math.floor(now / 1000),
					conversationKey: liveKey,
					state,
				},
			};
			void this.postRelay(dev, req, apnsEvent === "start" ? "liveStart" : `live:${liveKey}`);
			return { tokensCleared: false, iosDispatched: true };
		}

		return { tokensCleared: false, iosDispatched: false };
	}

	private endIosLiveActivity(
		dev: PushDevice,
		lastRun: ActiveRun,
		endStatus: "done" | "error",
		now: number,
		liveId: string,
		liveKey: string,
		dismissDelaySec: number,
	): boolean {
		const activeToken = dev.liveTokens?.[liveKey]?.token;
		if (!activeToken) return false;
		// ActivityKit update tokens are single-activity: clear after sending `end` so the next batch
		// starts a fresh Live Activity via `liveStartToken`.
		if (dev.liveTokens?.[liveKey]) {
			delete dev.liveTokens[liveKey];
			if (!Object.keys(dev.liveTokens).length) delete dev.liveTokens;
		}
		const visuals = this.agentVisuals(lastRun.agent);
		const state = buildIosLiveActivityState({
			agent: this.calledOf(lastRun.agent),
			agentInitials: visuals.agentInitials,
			accentHex: visuals.agentColor,
			status: endStatus,
			phase: lastRun.phase,
			step: lastRun.step,
			total: lastRun.total,
			startedAt: lastRun.startedAt,
		});
		const req: RelayPushRequest = {
			platform: "ios",
			token: activeToken,
			kind: "live",
			priority: "normal",
			collapseId: liveId,
			...(dev.apnsEnv ? { apnsEnv: dev.apnsEnv } : {}),
			deviceId: dev.deviceId,
			liveActivity: {
				event: "end",
				timestamp: Math.floor(now / 1000),
				dismissalDate: Math.floor(now / 1000) + dismissDelaySec,
				conversationKey: liveKey,
				state,
			},
		};
		void this.postRelay(dev, req, `live:${liveKey}`);
		return true;
	}

	private endLiveSnapshot(lastRun: ActiveRun, endStatus: "done" | "error"): void {
		if (this.stopped) return;
		if (this.liveThrottleTimer) {
			clearTimeout(this.liveThrottleTimer);
			this.liveThrottleTimer = undefined;
		}
		const hadIosLive = this.iosLivePublished;
		this.livePublished = false;
		this.livePromoted = false;
		this.iosLivePublished = false;
		const now = this.now();
		this.liveLastSentAt = now;

		const liveId = this.liveId();
		const liveKey = this.liveKey();
		const visuals = this.agentVisuals(lastRun.agent);
		const liveDevices = [...this.devices.values()].filter((d) => d.liveActivities !== false);
		if (!liveDevices.length) return;

		let tokensCleared = false;
		for (const dev of liveDevices) {
			if (dev.platform === "android") {
				const payload: PushLivePayload = {
					v: 1,
					kind: "live",
					id: liveId,
					groupId: liveId,
					agent: lastRun.agent,
					...visuals,
					session: lastRun.session,
					status: endStatus,
					...(lastRun.phase ? { phase: lastRun.phase } : {}),
					...(lastRun.step !== undefined ? { step: lastRun.step } : {}),
					...(lastRun.total !== undefined ? { total: lastRun.total } : {}),
					startedAt: lastRun.startedAt,
					activeCount: 0,
					promoted: false,
					quietCount: 0,
					...(this.machineId ? { machineId: this.machineId } : {}),
					ts: now,
				};
				// Wake Doze promptly when all runs finish so the live card clears on time.
				void this.deliverSealed(dev, payload, "live", "high", liveId);
			} else if (dev.platform === "ios" && hadIosLive) {
				if (this.endIosLiveActivity(dev, lastRun, endStatus, now, liveId, liveKey, 120)) {
					tokensCleared = true;
				}
			}
		}
		if (tokensCleared) this.saveDevices();
	}

	private scheduleOrSendAlert(alertId: string, payload: PushAlertPayload, priority: "high" | "normal", stillOpen: () => boolean): void {
		const prev = this.graceTimers.get(alertId);
		if (prev) {
			clearTimeout(prev);
			this.graceTimers.delete(alertId);
		}
		if (!this.isDesktopFocused() || this.graceMs <= 0) {
			this.sendAlertNow(alertId, payload, priority);
			return;
		}
		const timer = setTimeout(() => {
			this.graceTimers.delete(alertId);
			if (this.stopped || !stillOpen()) return;
			payload.badge = this.attentionBadge();
			payload.ts = this.now();
			this.sendAlertNow(alertId, payload, priority);
		}, this.graceMs);
		timer.unref?.();
		this.graceTimers.set(alertId, timer);
	}

	private sendAlertNow(alertId: string, payload: PushAlertPayload, priority: "high" | "normal"): void {
		this.sentAlerts.set(alertId, this.now());
		if (this.sentAlerts.size > MAX_SENT_ALERTS) {
			const oldest = this.sentAlerts.keys().next().value;
			if (oldest !== undefined) this.sentAlerts.delete(oldest);
		}
		for (const dev of this.devices.values()) {
			void this.deliverSealed(dev, payload, "alert", priority, alertId);
		}
		this.toNtfy(() => ntfySend(this.cfg, payload));
	}

	private async deliverSealed(
		dev: PushDevice,
		payload: PushAlertPayload | PushDismissPayload | PushLivePayload,
		kind: "alert" | "dismiss" | "live",
		priority: "high" | "normal",
		collapseId?: string,
	): Promise<boolean> {
		let sealed: string;
		try {
			sealed = sealPushPayload(dev.pushKey, dev.deviceId, JSON.stringify(payload));
		} catch (e) {
			this.log.warn(`push seal failed for device ${dev.deviceId}: ${errText(e)}`);
			return false;
		}
		const req: RelayPushRequest = {
			platform: dev.platform,
			token: dev.token,
			kind,
			priority,
			...(collapseId ? { collapseId } : {}),
			...(dev.apnsEnv ? { apnsEnv: dev.apnsEnv } : {}),
			deviceId: dev.deviceId,
			sealed,
		};
		return await this.postRelay(dev, req, "device");
	}

	private async postRelay(dev: PushDevice, body: RelayPushRequest, tokenSlot: "device" | "liveStart" | `live:${string}`): Promise<boolean> {
		const origin = dev.service ?? this.serviceOrigin;
		const url = `${origin}/push`;
		const raw = JSON.stringify(body);
		const ts = this.now();
		const sig = signPushRelayRequest(this.hostKeys.ed25519Private, ts, raw);
		try {
			const res = await this.fetchImpl(url, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Pine-Pub": this.hostKeys.ed25519Public,
					"X-Pine-Ts": String(ts),
					"X-Pine-Sig": sig,
				},
				body: raw,
				signal: AbortSignal.timeout(10_000),
			});
			const data = (await res.json().catch(() => ({}))) as { ok?: boolean; unregistered?: boolean; error?: string };
			if (res.ok && data.ok !== false) return true;
			if (data.unregistered || res.status === 410) {
				this.handleUnregistered(dev.deviceId, tokenSlot);
			} else {
				this.log.warn(`push relay returned ${res.status} for ${dev.platform} device ${dev.deviceId}: ${data.error ?? "failed"}`);
			}
			return false;
		} catch (e) {
			this.log.warn(`push relay unreachable for ${dev.deviceId}: ${errText(e)}`);
			return false;
		}
	}

	private handleUnregistered(deviceId: string, slot: "device" | "liveStart" | `live:${string}`): void {
		const dev = this.devices.get(deviceId);
		if (!dev) return;
		if (slot === "device") {
			this.devices.delete(deviceId);
			this.saveDevices();
			this.log.info(`removed unregistered push device ${deviceId}`);
		} else if (slot === "liveStart") {
			delete dev.liveStartToken;
			this.saveDevices();
		} else if (slot.startsWith("live:")) {
			const key = slot.slice("live:".length);
			if (dev.liveTokens?.[key]) {
				delete dev.liveTokens[key];
				if (!Object.keys(dev.liveTokens).length) delete dev.liveTokens;
				this.saveDevices();
			}
		}
	}

	// ---- Storage -----------------------------------------------------------------------------

	private loadOrCreateHostKeys(): PushHostKeys {
		try {
			if (fs.existsSync(this.hostFile)) {
				const parsed = JSON.parse(fs.readFileSync(this.hostFile, "utf8")) as Partial<PushHostKeys>;
				if (parsed.x25519Private && parsed.x25519Public && parsed.ed25519Private && parsed.ed25519Public) {
					decodeRawKey(parsed.x25519Private, 32);
					decodeRawKey(parsed.x25519Public, 32);
					decodeRawKey(parsed.ed25519Private, 32);
					decodeRawKey(parsed.ed25519Public, 32);
					return parsed as PushHostKeys;
				}
			}
		} catch (e) {
			this.log.warn(`push host keys unreadable, regenerating: ${errText(e)}`);
		}
		const x = generatePushKeyPair();
		const ed = generateSigningKeyPair();
		const keys: PushHostKeys = {
			x25519Private: x.privateKey,
			x25519Public: x.publicKey,
			ed25519Private: ed.privateKey,
			ed25519Public: ed.publicKey,
		};
		try {
			atomicWrite(this.hostFile, `${JSON.stringify(keys, null, 2)}\n`);
		} catch (e) {
			this.log.warn(`could not persist push host keys: ${errText(e)}`);
		}
		return keys;
	}

	private loadDevices(): void {
		try {
			if (!fs.existsSync(this.devicesFile)) return;
			const parsed = JSON.parse(fs.readFileSync(this.devicesFile, "utf8")) as unknown;
			if (!Array.isArray(parsed)) return;
			for (const item of parsed) {
				if (!item || typeof item !== "object") continue;
				const rec = item as Partial<PushDevice>;
				if (!rec.deviceId || (rec.platform !== "android" && rec.platform !== "ios") || !rec.token || !rec.pushKey) continue;
				this.devices.set(rec.deviceId, {
					deviceId: rec.deviceId,
					platform: rec.platform,
					token: rec.token,
					pushKey: rec.pushKey,
					...(rec.apnsEnv ? { apnsEnv: rec.apnsEnv } : {}),
					liveActivities: rec.liveActivities !== false,
					...(rec.liveStartToken ? { liveStartToken: rec.liveStartToken } : {}),
					...(rec.liveTokens ? { liveTokens: rec.liveTokens } : {}),
					...(rec.service ? { service: rec.service } : {}),
					...(rec.name ? { name: rec.name } : {}),
					updatedAt: typeof rec.updatedAt === "number" ? rec.updatedAt : this.now(),
				});
			}
		} catch (e) {
			this.log.warn(`could not read push devices: ${errText(e)}`);
		}
	}

	private saveDevices(): void {
		try {
			atomicWrite(this.devicesFile, `${JSON.stringify([...this.devices.values()], null, 2)}\n`);
		} catch (e) {
			this.log.warn(`could not persist push devices: ${errText(e)}`);
		}
	}

	private trimDevices(): void {
		if (this.devices.size <= MAX_PUSH_DEVICES) return;
		const sorted = [...this.devices.values()].sort((a, b) => a.updatedAt - b.updatedAt);
		for (const old of sorted.slice(0, this.devices.size - MAX_PUSH_DEVICES)) {
			this.devices.delete(old.deviceId);
		}
	}
}
