// Stateless push relay for mobile notifications (FCM HTTP v1 + APNs HTTP/2).
//
// Zero storage, zero logs: verifies the daemon's Ed25519 request signature and body size, then
// forwards the opaque E2E-encrypted envelope (or minimal non-sensitive iOS Live Activity state)
// directly to FCM or APNs using WebCrypto-signed short-lived JWTs cached in isolate memory only.

export type PushEnv = {
	/** Google service account JSON for FCM HTTP v1 (`{ project_id, client_email, private_key }`). */
	FCM_SERVICE_ACCOUNT_JSON?: string;
	/** Apple APNs Auth Key (.p8 PEM contents). */
	APNS_KEY_P8?: string;
	/** Apple APNs Key ID (10 characters). */
	APNS_KEY_ID?: string;
	/** Apple Developer Team ID (10 characters). */
	APNS_TEAM_ID?: string;
	/** iOS app bundle id (default `dev.pmndre.pine`). */
	APNS_BUNDLE_ID?: string;
	LIMITER?: { limit(o: { key: string }): Promise<{ success: boolean }> };
};

export type PushDeps = {
	fetch?: typeof globalThis.fetch;
	now?: () => number;
};

const MAX_PUSH_BYTES = 8 * 1024;
const MAX_CLOCK_SKEW_MS = 2 * 60_000;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const DEFAULT_BUNDLE_ID = "dev.pmndre.pine";
const LIVE_STATUSES = new Set(["running", "approval", "question", "done", "error"]);
const LIVE_RUN_STATUSES = new Set(["running", "approval", "question"]);
const LIVE_EVENTS = new Set(["start", "update", "end"]);
const ALLOWED_LIVE_RUN_KEYS = new Set(["agent", "agentInitials", "accentHex", "status", "phase", "step", "total", "startedAt"]);
const ALLOWED_LIVE_KEYS = new Set([...ALLOWED_LIVE_RUN_KEYS, "activeCount", "runs"]);

const encoder = new TextEncoder();

// Isolate-memory-only short-lived auth token caches (zero persistent storage).
let cachedFcmToken: { project: string; token: string; expMs: number } | undefined;
let cachedApnsJwt: { keyId: string; jwt: string; expMs: number } | undefined;

function base64url(bytes: Uint8Array): string {
	let text = "";
	for (const byte of bytes) text += String.fromCharCode(byte);
	return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64urlJson(obj: unknown): string {
	return base64url(encoder.encode(JSON.stringify(obj)));
}

function fromBase64url(text: string): Uint8Array<ArrayBuffer> | null {
	if (!text || !BASE64URL_RE.test(text)) return null;
	const pad = text.length % 4 === 0 ? "" : "=".repeat(4 - (text.length % 4));
	const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + pad;
	try {
		return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
	} catch {
		return null;
	}
}

function pemToDer(pem: string): Uint8Array<ArrayBuffer> {
	const b64 = pem
		.replace(/-----BEGIN [A-Z0-9 ]+-----/g, "")
		.replace(/-----END [A-Z0-9 ]+-----/g, "")
		.replace(/\s+/g, "");
	return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function sha256Hex(data: Uint8Array<ArrayBuffer>): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
	let out = "";
	for (const b of digest) out += b.toString(16).padStart(2, "0");
	return out;
}

/** Verifies `X-Pine-Pub`, `X-Pine-Ts`, and `X-Pine-Sig` Ed25519 signature over `pine-push-v1\n<ts>\n<sha256(body)>`. */
export async function verifyPushAuth(
	headers: Headers,
	rawBody: Uint8Array<ArrayBuffer>,
	nowMs: number,
): Promise<{ ok: true; pub: string } | { ok: false; status: number; error: string }> {
	const pub = headers.get("X-Pine-Pub")?.trim() ?? "";
	const tsRaw = headers.get("X-Pine-Ts")?.trim() ?? "";
	const sig = headers.get("X-Pine-Sig")?.trim() ?? "";
	const pubBytes = fromBase64url(pub);
	const sigBytes = fromBase64url(sig);
	const ts = Number(tsRaw);
	if (!pubBytes || pubBytes.length !== 32 || !sigBytes || sigBytes.length !== 64 || !Number.isFinite(ts)) {
		return { ok: false, status: 401, error: "missing or invalid push signature headers" };
	}
	if (Math.abs(nowMs - ts) > MAX_CLOCK_SKEW_MS) {
		return { ok: false, status: 401, error: "push request timestamp out of window" };
	}
	try {
		const key = await crypto.subtle.importKey("raw", pubBytes, { name: "Ed25519" }, false, ["verify"]);
		const msg = encoder.encode(`pine-push-v1\n${tsRaw}\n${await sha256Hex(rawBody)}`);
		const valid = await crypto.subtle.verify({ name: "Ed25519" }, key, sigBytes, msg);
		if (!valid) return { ok: false, status: 401, error: "invalid push signature" };
		return { ok: true, pub };
	} catch {
		return { ok: false, status: 401, error: "invalid push signature" };
	}
}

interface ValidatedPush {
	platform: "android" | "ios";
	token: string;
	kind: "alert" | "dismiss" | "live";
	priority: "high" | "normal";
	deviceId: string;
	collapseId?: string;
	apnsEnv?: "production" | "sandbox";
	sealed?: string;
	liveActivity?: {
		event: "start" | "update" | "end";
		timestamp: number;
		dismissalDate?: number;
		conversationKey: string;
		state: Record<string, unknown>;
	};
}

/** Validates request payload and enforces the iOS Live Activity minimal-telemetry privacy boundary. */
export function validatePushBody(raw: unknown): { ok: true; value: ValidatedPush } | { ok: false; error: string } {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "JSON object required" };
	const b = raw as Record<string, unknown>;
	if (b.platform !== "android" && b.platform !== "ios") return { ok: false, error: "platform must be android or ios" };
	if (typeof b.token !== "string" || !b.token.trim() || b.token.length > 512) return { ok: false, error: "invalid token" };
	if (b.kind !== "alert" && b.kind !== "dismiss" && b.kind !== "live") return { ok: false, error: "invalid kind" };
	const priority = b.priority === "high" ? "high" : "normal";
	if (typeof b.deviceId !== "string" || !/^[A-Za-z0-9_.:-]{8,128}$/.test(b.deviceId)) return { ok: false, error: "invalid deviceId" };
	const collapseId = typeof b.collapseId === "string" && b.collapseId.length > 0 && b.collapseId.length <= 64 ? b.collapseId : undefined;
	const apnsEnv = b.apnsEnv === "sandbox" ? "sandbox" : b.apnsEnv === "production" ? "production" : undefined;

	if (b.platform === "ios" && b.kind === "live") {
		const la = b.liveActivity as Record<string, unknown> | undefined;
		if (!la || typeof la !== "object" || Array.isArray(la)) return { ok: false, error: "liveActivity required" };
		if (typeof la.event !== "string" || !LIVE_EVENTS.has(la.event)) return { ok: false, error: "invalid liveActivity.event" };
		if (typeof la.timestamp !== "number" || !Number.isFinite(la.timestamp)) return { ok: false, error: "invalid liveActivity.timestamp" };
		if (typeof la.conversationKey !== "string" || !la.conversationKey || la.conversationKey.length > 128) return { ok: false, error: "invalid conversationKey" };
		const st = la.state as Record<string, unknown> | undefined;
		if (!st || typeof st !== "object" || Array.isArray(st)) return { ok: false, error: "invalid liveActivity.state" };
		// Enforce zero-knowledge privacy invariant: reject any unexpected sensitive keys in unencrypted iOS liveactivity pushes.
		for (const key of Object.keys(st)) {
			if (!ALLOWED_LIVE_KEYS.has(key)) return { ok: false, error: `disallowed liveActivity.state key: ${key}` };
		}
		if (typeof st.agent !== "string" || !st.agent || st.agent.length > 40) return { ok: false, error: "invalid liveActivity.state.agent" };
		if (typeof st.status !== "string" || !LIVE_STATUSES.has(st.status)) return { ok: false, error: "invalid liveActivity.state.status" };
		if (st.activeCount !== undefined) {
			if (typeof st.activeCount !== "number" || !Number.isInteger(st.activeCount) || st.activeCount < 1 || st.activeCount > 99) {
				return { ok: false, error: "invalid liveActivity.state.activeCount" };
			}
		}
		if (st.runs !== undefined) {
			if (!Array.isArray(st.runs) || st.runs.length > 4) return { ok: false, error: "invalid liveActivity.state.runs" };
			for (const item of st.runs) {
				if (!item || typeof item !== "object" || Array.isArray(item)) return { ok: false, error: "invalid liveActivity.state.runs item" };
				const r = item as Record<string, unknown>;
				for (const key of Object.keys(r)) {
					if (!ALLOWED_LIVE_RUN_KEYS.has(key)) return { ok: false, error: `disallowed liveActivity.state.runs key: ${key}` };
				}
				if (typeof r.agent !== "string" || !r.agent || r.agent.length > 40) return { ok: false, error: "invalid liveActivity.state.runs agent" };
				if (typeof r.status !== "string" || !LIVE_RUN_STATUSES.has(r.status)) return { ok: false, error: "invalid liveActivity.state.runs status" };
			}
		}
		return {
			ok: true,
			value: {
				platform: "ios",
				token: b.token.trim(),
				kind: "live",
				priority,
				deviceId: b.deviceId,
				collapseId,
				apnsEnv,
				liveActivity: {
					event: la.event as "start" | "update" | "end",
					timestamp: Math.floor(la.timestamp),
					...(typeof la.dismissalDate === "number" && Number.isFinite(la.dismissalDate) ? { dismissalDate: Math.floor(la.dismissalDate) } : {}),
					conversationKey: la.conversationKey,
					state: st,
				},
			},
		};
	}

	if (typeof b.sealed !== "string" || !BASE64URL_RE.test(b.sealed) || b.sealed.length < 80 || b.sealed.length > 5600) {
		return { ok: false, error: "sealed E2E envelope required" };
	}
	return {
		ok: true,
		value: {
			platform: b.platform,
			token: b.token.trim(),
			kind: b.kind,
			priority,
			deviceId: b.deviceId,
			collapseId,
			apnsEnv,
			sealed: b.sealed,
		},
	};
}

async function getFcmAccessToken(saJson: string, fetchImpl: typeof globalThis.fetch, nowMs: number): Promise<{ project: string; token: string }> {
	const sa = JSON.parse(saJson) as { project_id?: string; client_email?: string; private_key?: string };
	if (!sa.project_id || !sa.client_email || !sa.private_key) throw new Error("incomplete FCM_SERVICE_ACCOUNT_JSON");
	if (cachedFcmToken && cachedFcmToken.project === sa.project_id && cachedFcmToken.expMs > nowMs + 60_000) {
		return { project: sa.project_id, token: cachedFcmToken.token };
	}
	const iat = Math.floor(nowMs / 1000);
	const exp = iat + 3600;
	const header = base64urlJson({ alg: "RS256", typ: "JWT" });
	const claims = base64urlJson({
		iss: sa.client_email,
		scope: "https://www.googleapis.com/auth/firebase.messaging",
		aud: "https://oauth2.googleapis.com/token",
		iat,
		exp,
	});
	const signingInput = `${header}.${claims}`;
	const key = await crypto.subtle.importKey("pkcs8", pemToDer(sa.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
	const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encoder.encode(signingInput)));
	const assertion = `${signingInput}.${base64url(sig)}`;
	const res = await fetchImpl("https://oauth2.googleapis.com/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
	});
	if (!res.ok) throw new Error(`Google OAuth token exchange failed (${res.status})`);
	const body = (await res.json()) as { access_token?: string; expires_in?: number };
	if (!body.access_token) throw new Error("Google OAuth returned no access_token");
	cachedFcmToken = { project: sa.project_id, token: body.access_token, expMs: nowMs + Math.min(3000, body.expires_in ?? 3000) * 1000 };
	return { project: sa.project_id, token: body.access_token };
}

async function getApnsJwt(env: PushEnv, nowMs: number): Promise<string> {
	if (!env.APNS_KEY_P8 || !env.APNS_KEY_ID || !env.APNS_TEAM_ID) throw new Error("APNs secrets not configured");
	if (cachedApnsJwt && cachedApnsJwt.keyId === env.APNS_KEY_ID && cachedApnsJwt.expMs > nowMs + 60_000) {
		return cachedApnsJwt.jwt;
	}
	const iat = Math.floor(nowMs / 1000);
	const header = base64urlJson({ alg: "ES256", kid: env.APNS_KEY_ID });
	const claims = base64urlJson({ iss: env.APNS_TEAM_ID, iat });
	const signingInput = `${header}.${claims}`;
	const key = await crypto.subtle.importKey("pkcs8", pemToDer(env.APNS_KEY_P8), { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
	const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, encoder.encode(signingInput)));
	const jwt = `${signingInput}.${base64url(sig)}`;
	// Apple accepts tokens up to 60 min old; refresh every 45 min.
	cachedApnsJwt = { keyId: env.APNS_KEY_ID, jwt, expMs: nowMs + 45 * 60_000 };
	return jwt;
}

async function sendFcm(push: ValidatedPush, env: PushEnv, fetchImpl: typeof globalThis.fetch, nowMs: number): Promise<Response> {
	if (!env.FCM_SERVICE_ACCOUNT_JSON) return json(503, { ok: false, error: "FCM not configured on this relay" });
	const { project, token } = await getFcmAccessToken(env.FCM_SERVICE_ACCOUNT_JSON, fetchImpl, nowMs);
	const message: Record<string, unknown> = {
		token: push.token,
		data: {
			v: "1",
			kind: push.kind,
			deviceId: push.deviceId,
			sealed: push.sealed!,
		},
		android: {
			priority: push.priority === "high" ? "HIGH" : "NORMAL",
			ttl: "86400s",
			...(push.collapseId ? { collapse_key: push.collapseId } : {}),
		},
	};
	const res = await fetchImpl(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(project)}/messages:send`, {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: JSON.stringify({ message }),
	});
	if (res.ok) return json(200, { ok: true });
	const err = (await res.json().catch(() => ({}))) as { error?: { status?: string; details?: Array<{ errorCode?: string }> } };
	const code = err.error?.details?.find((d) => d.errorCode)?.errorCode ?? err.error?.status;
	if (res.status === 404 || code === "UNREGISTERED") {
		return json(410, { ok: false, unregistered: true, error: "UNREGISTERED" });
	}
	return json(502, { ok: false, error: `FCM ${res.status}${code ? ` (${code})` : ""}` });
}

async function sendApns(push: ValidatedPush, env: PushEnv, fetchImpl: typeof globalThis.fetch, nowMs: number): Promise<Response> {
	if (!env.APNS_KEY_P8 || !env.APNS_KEY_ID || !env.APNS_TEAM_ID) return json(503, { ok: false, error: "APNs not configured on this relay" });
	const jwt = await getApnsJwt(env, nowMs);
	const bundleId = env.APNS_BUNDLE_ID?.trim() || DEFAULT_BUNDLE_ID;
	const host = push.apnsEnv === "sandbox" ? "https://api.sandbox.push.apple.com" : "https://api.push.apple.com";

	const headers: Record<string, string> = {
		authorization: `bearer ${jwt}`,
		"content-type": "application/json",
	};
	let body: Record<string, unknown>;

	if (push.kind === "live" && push.liveActivity) {
		const la = push.liveActivity;
		headers["apns-push-type"] = "liveactivity";
		headers["apns-priority"] = "10";
		headers["apns-topic"] = `${bundleId}.push-type.liveactivity`;
		if (push.collapseId) headers["apns-collapse-id"] = push.collapseId;
		body = {
			aps: {
				timestamp: la.timestamp,
				event: la.event,
				...(la.event === "start" ? { "attributes-type": "PineRunAttributes", attributes: { conversationKey: la.conversationKey }, alert: { title: String(la.state.agent ?? "Pine"), body: String(la.state.status ?? "running") } } : {}),
				...(la.dismissalDate !== undefined ? { "dismissal-date": la.dismissalDate } : {}),
				"content-state": la.state,
			},
		};
	} else if (push.kind === "dismiss") {
		headers["apns-push-type"] = "background";
		headers["apns-priority"] = "5";
		headers["apns-topic"] = bundleId;
		body = {
			aps: { "content-available": 1 },
			v: 1,
			kind: "dismiss",
			deviceId: push.deviceId,
			sealed: push.sealed!,
		};
	} else {
		headers["apns-push-type"] = "alert";
		headers["apns-priority"] = push.priority === "high" ? "10" : "5";
		headers["apns-topic"] = bundleId;
		if (push.collapseId) headers["apns-collapse-id"] = push.collapseId;
		body = {
			aps: {
				alert: { title: "Pine", body: "New notification" },
				"mutable-content": 1,
				sound: "default",
			},
			v: 1,
			kind: "alert",
			deviceId: push.deviceId,
			sealed: push.sealed!,
		};
	}

	const res = await fetchImpl(`${host}/3/device/${encodeURIComponent(push.token)}`, {
		method: "POST",
		headers,
		body: JSON.stringify(body),
	});
	if (res.ok) return json(200, { ok: true });
	const err = (await res.json().catch(() => ({}))) as { reason?: string };
	if (res.status === 410 || err.reason === "Unregistered" || err.reason === "BadDeviceToken") {
		return json(410, { ok: false, unregistered: true, error: err.reason ?? "Unregistered" });
	}
	return json(502, { ok: false, error: `APNs ${res.status}${err.reason ? ` (${err.reason})` : ""}` });
}

/** Handles `POST /push` from a Pine daemon. */
export async function handlePush(request: Request, env: PushEnv, deps: PushDeps = {}): Promise<Response> {
	if (request.method !== "POST") return json(405, { ok: false, error: "method not allowed" });
	const nowMs = (deps.now ?? Date.now)();
	const fetchImpl = deps.fetch ?? globalThis.fetch.bind(globalThis);

	const rawBuf = new Uint8Array(await request.arrayBuffer());
	if (rawBuf.byteLength === 0 || rawBuf.byteLength > MAX_PUSH_BYTES) {
		return json(413, { ok: false, error: "push payload too large or empty" });
	}

	const auth = await verifyPushAuth(request.headers, rawBuf, nowMs);
	if (!auth.ok) return json(auth.status, { ok: false, error: auth.error });

	if (env.LIMITER) {
		const ok = (await env.LIMITER.limit({ key: `push:${auth.pub}` })).success;
		if (!ok) return json(429, { ok: false, error: "rate limited" });
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(new TextDecoder().decode(rawBuf));
	} catch {
		return json(400, { ok: false, error: "invalid JSON" });
	}
	const checked = validatePushBody(parsed);
	if (!checked.ok) return json(400, { ok: false, error: checked.error });

	try {
		return checked.value.platform === "android"
			? await sendFcm(checked.value, env, fetchImpl, nowMs)
			: await sendApns(checked.value, env, fetchImpl, nowMs);
	} catch (e) {
		return json(502, { ok: false, error: e instanceof Error ? e.message : "push delivery failed" });
	}
}

function json(status: number, body: Record<string, unknown>): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
	});
}
