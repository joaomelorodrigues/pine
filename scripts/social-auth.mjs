#!/usr/bin/env node
// Local auth helper and shared signing/client utilities for automated X, LinkedIn & YouTube release posting.
//
// Credentials live locally (outside git) in ~/.config/pine-social/.env (chmod 600), or the path
// specified by PINE_SOCIAL_ENV.
//
// Usage:
//   node scripts/social-auth.mjs check
//   node scripts/social-auth.mjs x [--oob [--init]] [--pin <code|verifier>] [--no-open] [--port 8789]
//   node scripts/social-auth.mjs linkedin [--org <id>] [--personal] [--scope "..."] [--no-open] [--port 8789]
//   node scripts/social-auth.mjs youtube [--scope "..."] [--no-open] [--port 8789]
//   node scripts/social-auth.mjs refresh [linkedin|youtube|all]
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline/promises";
import { pathToFileURL } from "node:url";

export const DEFAULT_ENV_PATH = path.join(os.homedir(), ".config", "pine-social", ".env");
export const DEFAULT_LINKEDIN_VERSION = "202504";
export const DEFAULT_FETCH_TIMEOUT_MS = 60_000;
export const DEFAULT_UPLOAD_TIMEOUT_MS = 180_000;

/**
 * Returns the caller's AbortSignal or a fresh timeout signal so network stalls fail cleanly.
 * @param {AbortSignal | null | undefined} signal
 * @param {number} [timeoutMs]
 */
function resolveFetchSignal(signal, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS) {
	return signal ?? AbortSignal.timeout(timeoutMs);
}

export function socialEnvPath() {
	return process.env.PINE_SOCIAL_ENV || DEFAULT_ENV_PATH;
}

/**
 * Loads key=value pairs from the local credentials file without echoing secrets.
 * @param {string} [filePath]
 * @returns {Record<string, string>}
 */
export function loadSocialEnv(filePath = socialEnvPath()) {
	/** @type {Record<string, string>} */
	const env = {};
	if (!fs.existsSync(filePath)) return env;
	const raw = fs.readFileSync(filePath, "utf8");
	for (const line of raw.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eq = trimmed.indexOf("=");
		if (eq <= 0) continue;
		const key = trimmed.slice(0, eq).trim();
		let value = trimmed.slice(eq + 1).trim();
		if (
			(value.startsWith('"') && value.endsWith('"')) ||
			(value.startsWith("'") && value.endsWith("'"))
		) {
			value = value.slice(1, -1);
		}
		env[key] = value;
	}
	return env;
}

/**
 * Merges updates into the local credentials file and enforces 0700 dir / 0600 file permissions.
 * @param {Record<string, string>} updates
 * @param {string} [filePath]
 */
export function saveSocialEnv(updates, filePath = socialEnvPath()) {
	const merged = { ...loadSocialEnv(filePath), ...updates };
	fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
	try {
		fs.chmodSync(path.dirname(filePath), 0o700);
	} catch {}
	const lines = Object.entries(merged)
		.filter(([, v]) => v !== undefined && v !== null)
		.map(([k, v]) => `${k}=${String(v)}`);
	fs.writeFileSync(filePath, `${lines.join("\n")}\n`, { mode: 0o600 });
	fs.chmodSync(filePath, 0o600);
}

/**
 * RFC 3986 percent-encoding required by OAuth 1.0a.
 * @param {string} value
 */
export function pctEncode(value) {
	return encodeURIComponent(String(value)).replace(
		/[!'()*]/g,
		(ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
	);
}

/**
 * Builds an OAuth 1.0a HMAC-SHA1 Authorization header.
 * Pass `formParams` ONLY for application/x-www-form-urlencoded bodies (never for JSON or multipart).
 * @param {{
 *   method: string;
 *   url: string;
 *   apiKey: string;
 *   apiSecret: string;
 *   accessToken?: string;
 *   accessTokenSecret?: string;
 *   extraOAuthParams?: Record<string, string>;
 *   formParams?: Record<string, string>;
 * }} opts
 */
export function buildOAuth1Header(opts) {
	const parsed = new URL(opts.url);
	const baseUrl = `${parsed.origin}${parsed.pathname}`;
	/** @type {Record<string, string>} */
	const oauthParams = {
		oauth_consumer_key: opts.apiKey,
		oauth_nonce: crypto.randomBytes(16).toString("hex"),
		oauth_signature_method: "HMAC-SHA1",
		oauth_timestamp: Math.floor(Date.now() / 1000).toString(),
		oauth_version: "1.0",
		...(opts.accessToken ? { oauth_token: opts.accessToken } : {}),
		...(opts.extraOAuthParams ?? {}),
	};

	/** @type {[string, string][]} */
	const allParams = [];
	for (const [k, v] of parsed.searchParams.entries()) allParams.push([k, v]);
	if (opts.formParams) {
		for (const [k, v] of Object.entries(opts.formParams)) allParams.push([k, v]);
	}
	for (const [k, v] of Object.entries(oauthParams)) allParams.push([k, v]);

	const paramString = allParams
		.map(([k, v]) => [pctEncode(k), pctEncode(v)])
		.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])))
		.map(([k, v]) => `${k}=${v}`)
		.join("&");

	const baseString = [
		opts.method.toUpperCase(),
		pctEncode(baseUrl),
		pctEncode(paramString),
	].join("&");
	const signingKey = `${pctEncode(opts.apiSecret)}&${pctEncode(opts.accessTokenSecret ?? "")}`;
	oauthParams.oauth_signature = crypto
		.createHmac("sha1", signingKey)
		.update(baseString)
		.digest("base64");

	const header = Object.keys(oauthParams)
		.sort()
		.map((k) => `${pctEncode(k)}="${pctEncode(oauthParams[k])}"`)
		.join(", ");
	return `OAuth ${header}`;
}

/**
 * Signed X API fetch using OAuth 1.0a credentials from ~/.config/pine-social/.env.
 * @param {string} url
 * @param {RequestInit & { formParams?: Record<string, string>; env?: Record<string, string>; timeoutMs?: number }} [init]
 */
export async function xFetch(url, init = {}) {
	const env = init.env ?? loadSocialEnv();
	const { X_API_KEY, X_API_SECRET, X_ACCESS_TOKEN, X_ACCESS_TOKEN_SECRET } = env;
	if (!X_API_KEY || !X_API_SECRET || !X_ACCESS_TOKEN || !X_ACCESS_TOKEN_SECRET) {
		throw new Error(`Missing X OAuth 1.0a keys in ${socialEnvPath()}`);
	}
	const method = (init.method ?? "GET").toUpperCase();
	const auth = buildOAuth1Header({
		method,
		url,
		apiKey: X_API_KEY,
		apiSecret: X_API_SECRET,
		accessToken: X_ACCESS_TOKEN,
		accessTokenSecret: X_ACCESS_TOKEN_SECRET,
		formParams: init.formParams,
	});
	const headers = new Headers(init.headers);
	headers.set("Authorization", auth);
	const { formParams: _fp, env: _env, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, ...fetchInit } = init;
	return fetch(url, {
		...fetchInit,
		method,
		headers,
		signal: resolveFetchSignal(fetchInit.signal, timeoutMs),
	});
}

/**
 * Authenticated LinkedIn API fetch with required REST headers.
 * @param {string} url
 * @param {RequestInit & { env?: Record<string, string>; rest?: boolean; linkedinVersion?: string; timeoutMs?: number }} [init]
 */
export async function linkedinFetch(url, init = {}) {
	const env = init.env ?? loadSocialEnv();
	const token = env.LINKEDIN_ACCESS_TOKEN;
	if (!token) {
		throw new Error(`Missing LINKEDIN_ACCESS_TOKEN in ${socialEnvPath()} — run: node scripts/social-auth.mjs linkedin`);
	}
	const headers = new Headers(init.headers);
	headers.set("Authorization", `Bearer ${token}`);
	if (init.rest !== false) {
		headers.set("Linkedin-Version", init.linkedinVersion ?? env.LINKEDIN_API_VERSION ?? DEFAULT_LINKEDIN_VERSION);
		headers.set("X-Restli-Protocol-Version", "2.0.0");
	}
	const { env: _env, rest: _rest, linkedinVersion: _lv, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, ...fetchInit } = init;
	return fetch(url, {
		...fetchInit,
		headers,
		signal: resolveFetchSignal(fetchInit.signal, timeoutMs),
	});
}

/**
 * Refreshes the YouTube OAuth 2.0 access token using YOUTUBE_REFRESH_TOKEN.
 * Updates `env` in place and persists to ~/.config/pine-social/.env when `save` is true.
 * @param {Record<string, string>} env
 * @param {{ save?: boolean; timeoutMs?: number }} [opts]
 */
export async function refreshYoutubeAccessToken(
	env = loadSocialEnv(),
	{ save = true, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS } = {},
) {
	const clientId = env.YOUTUBE_CLIENT_ID;
	const clientSecret = env.YOUTUBE_CLIENT_SECRET;
	const refreshToken = env.YOUTUBE_REFRESH_TOKEN;
	if (!clientId || !clientSecret || !refreshToken) {
		throw new Error(
			`Missing YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET, or YOUTUBE_REFRESH_TOKEN in ${socialEnvPath()} — run: node scripts/social-auth.mjs youtube`,
		);
	}
	const body = new URLSearchParams({
		grant_type: "refresh_token",
		refresh_token: refreshToken,
		client_id: clientId,
		client_secret: clientSecret,
	});
	const res = await fetch("https://oauth2.googleapis.com/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body,
		signal: AbortSignal.timeout(timeoutMs),
	});
	const json = await res.json().catch(() => ({}));
	if (!res.ok || !json.access_token) {
		throw new Error(`YouTube token refresh failed (${res.status}): ${json.error_description || json.error || JSON.stringify(json)}`);
	}
	const expiresInSec = Number(json.expires_in || 3600);
	const expiresAt = new Date(Date.now() + expiresInSec * 1000).toISOString();
	/** @type {Record<string, string>} */
	const updates = {
		YOUTUBE_ACCESS_TOKEN: json.access_token,
		YOUTUBE_EXPIRES_AT: expiresAt,
	};
	if (json.refresh_token) updates.YOUTUBE_REFRESH_TOKEN = json.refresh_token;
	Object.assign(env, updates);
	if (save) saveSocialEnv(updates);
	return { ok: true, accessToken: json.access_token, expiresAt, expiresInSec };
}

/**
 * Authenticated YouTube Data API v3 fetch. Automatically refreshes expired access tokens when
 * YOUTUBE_REFRESH_TOKEN is configured.
 * @param {string} url
 * @param {RequestInit & { env?: Record<string, string>; timeoutMs?: number }} [init]
 */
export async function youtubeFetch(url, init = {}) {
	const env = init.env ?? loadSocialEnv();
	const expiresAtMs = env.YOUTUBE_EXPIRES_AT ? Date.parse(env.YOUTUBE_EXPIRES_AT) : 0;
	const needsRefresh =
		!env.YOUTUBE_ACCESS_TOKEN ||
		(Number.isFinite(expiresAtMs) && expiresAtMs > 0 && expiresAtMs - Date.now() < 120_000);
	if (needsRefresh && env.YOUTUBE_REFRESH_TOKEN && env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET) {
		await refreshYoutubeAccessToken(env);
	}
	if (!env.YOUTUBE_ACCESS_TOKEN) {
		throw new Error(`Missing YOUTUBE_ACCESS_TOKEN in ${socialEnvPath()} — run: node scripts/social-auth.mjs youtube`);
	}
	const { env: _env, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, ...fetchInit } = init;
	const headers = new Headers(fetchInit.headers);
	headers.set("Authorization", `Bearer ${env.YOUTUBE_ACCESS_TOKEN}`);
	let res = await fetch(url, {
		...fetchInit,
		headers,
		signal: resolveFetchSignal(fetchInit.signal, timeoutMs),
	});
	if (
		res.status === 401 &&
		env.YOUTUBE_REFRESH_TOKEN &&
		env.YOUTUBE_CLIENT_ID &&
		env.YOUTUBE_CLIENT_SECRET &&
		!(fetchInit.body instanceof ReadableStream)
	) {
		await res.body?.cancel();
		await refreshYoutubeAccessToken(env);
		const retryHeaders = new Headers(fetchInit.headers);
		retryHeaders.set("Authorization", `Bearer ${env.YOUTUBE_ACCESS_TOKEN}`);
		res = await fetch(url, {
			...fetchInit,
			headers: retryHeaders,
			signal: resolveFetchSignal(fetchInit.signal, timeoutMs),
		});
	}
	return res;
}

function openBrowser(url) {
	const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
	const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
	execFile(cmd, args, () => {});
}

/**
 * Resolves the LinkedIn author URN for posting/uploading/commenting.
 * Prefers explicit override, then LINKEDIN_AUTHOR_URN, then LINKEDIN_ORG_ID, then LINKEDIN_PERSON_URN.
 * @param {Record<string, string>} env
 * @param {string | null} [overrideUrn]
 * @returns {string | null}
 */
export function resolveLinkedinAuthorUrn(env, overrideUrn = null) {
	if (overrideUrn) return overrideUrn;
	if (env.LINKEDIN_AUTHOR_URN) return env.LINKEDIN_AUTHOR_URN;
	if (env.LINKEDIN_ORG_ID) return `urn:li:organization:${env.LINKEDIN_ORG_ID}`;
	return env.LINKEDIN_PERSON_URN || null;
}

async function runLinkedinAuth({ port = 8789, noOpen = false, orgId = null, personal = false, scopeOverride = null } = {}) {
	const env = loadSocialEnv();
	const clientId = env.LINKEDIN_CLIENT_ID;
	const clientSecret = env.LINKEDIN_CLIENT_SECRET;
	if (!clientId || !clientSecret) {
		throw new Error(`Missing LINKEDIN_CLIENT_ID or LINKEDIN_CLIENT_SECRET in ${socialEnvPath()}`);
	}

	const effectiveOrgId = personal ? null : (orgId || env.LINKEDIN_ORG_ID || null);
	// LinkedIn's Community Management API (w_organization_social) cannot be combined on the same app
	// with Share on LinkedIn (w_member_social) or Sign In with LinkedIn using OpenID Connect (openid).
	const scope =
		scopeOverride ||
		(effectiveOrgId ? "w_organization_social r_organization_social" : "openid profile w_member_social");

	const redirectUri = `http://127.0.0.1:${port}/callback`;
	const state = crypto.randomBytes(16).toString("hex");
	const authUrl = new URL("https://www.linkedin.com/oauth/v2/authorization");
	authUrl.searchParams.set("response_type", "code");
	authUrl.searchParams.set("client_id", clientId);
	authUrl.searchParams.set("redirect_uri", redirectUri);
	authUrl.searchParams.set("state", state);
	authUrl.searchParams.set("scope", scope);

	const code = await new Promise((resolve, reject) => {
		const server = http.createServer((req, res) => {
			const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${port}`);
			if (reqUrl.pathname !== "/callback") {
				res.writeHead(404);
				res.end("Not found");
				return;
			}
			const err = reqUrl.searchParams.get("error");
			const errDesc = reqUrl.searchParams.get("error_description");
			const gotState = reqUrl.searchParams.get("state");
			const gotCode = reqUrl.searchParams.get("code");

			if (err) {
				res.writeHead(400, { "Content-Type": "text/plain" });
				res.end(`LinkedIn OAuth error: ${err} (${errDesc || ""})`);
				server.close();
				reject(new Error(`LinkedIn OAuth error: ${err} ${errDesc || ""}`));
				return;
			}
			if (gotState !== state || !gotCode) {
				res.writeHead(400, { "Content-Type": "text/plain" });
				res.end("Invalid state or missing authorization code.");
				server.close();
				reject(new Error("Invalid OAuth state or missing code"));
				return;
			}
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end("<html><body><h3>LinkedIn authorized for Pine Releases.</h3><p>You can close this tab.</p></body></html>");
			server.close();
			resolve(gotCode);
		});

		server.on("error", reject);
		server.listen(port, "127.0.0.1", () => {
			console.log(`AUTH_URL=${authUrl.toString()}`);
			console.log(`Listening on ${redirectUri} ...`);
			if (!noOpen) openBrowser(authUrl.toString());
		});

		setTimeout(() => {
			server.close();
			reject(new Error("Timed out waiting for LinkedIn OAuth callback (180s)"));
		}, 180_000).unref();
	});

	const tokenBody = new URLSearchParams({
		grant_type: "authorization_code",
		code: String(code),
		client_id: clientId,
		client_secret: clientSecret,
		redirect_uri: redirectUri,
	});
	const tokenRes = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: tokenBody,
		signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
	});
	const tokenJson = await tokenRes.json();
	if (!tokenRes.ok || !tokenJson.access_token) {
		throw new Error(`LinkedIn token exchange failed (${tokenRes.status}): ${JSON.stringify(tokenJson)}`);
	}

	const grantedScope = String(tokenJson.scope || scope);
	const hasOpenId = /\bopenid\b/.test(grantedScope);
	let personUrn = env.LINKEDIN_PERSON_URN || null;
	let userName = null;
	if (hasOpenId || !effectiveOrgId) {
		const userRes = await fetch("https://api.linkedin.com/v2/userinfo", {
			headers: { Authorization: `Bearer ${tokenJson.access_token}` },
			signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
		});
		const userJson = await userRes.json().catch(() => ({}));
		if (userRes.ok && userJson.sub) {
			personUrn = `urn:li:person:${userJson.sub}`;
			userName = userJson.name || null;
		} else if (!effectiveOrgId) {
			throw new Error(`LinkedIn /v2/userinfo failed (${userRes.status}): ${JSON.stringify(userJson)}`);
		}
	}

	const authorUrn = effectiveOrgId ? `urn:li:organization:${effectiveOrgId}` : personUrn;
	if (!authorUrn) {
		throw new Error("Could not resolve LinkedIn author URN");
	}
	const expiresInSec = Number(tokenJson.expires_in || 5184000);
	const expiresAt = new Date(Date.now() + expiresInSec * 1000).toISOString();

	/** @type {Record<string, string>} */
	const updates = {
		LINKEDIN_ACCESS_TOKEN: tokenJson.access_token,
		LINKEDIN_AUTHOR_URN: authorUrn,
		LINKEDIN_EXPIRES_AT: expiresAt,
		LINKEDIN_SCOPE: grantedScope,
	};
	if (personUrn) updates.LINKEDIN_PERSON_URN = personUrn;
	if (effectiveOrgId) updates.LINKEDIN_ORG_ID = String(effectiveOrgId);
	if (tokenJson.refresh_token) {
		updates.LINKEDIN_REFRESH_TOKEN = tokenJson.refresh_token;
		if (tokenJson.refresh_token_expires_in) {
			updates.LINKEDIN_REFRESH_EXPIRES_AT = new Date(
				Date.now() + Number(tokenJson.refresh_token_expires_in) * 1000,
			).toISOString();
		}
	}
	saveSocialEnv(updates);

	console.log(JSON.stringify({
		ok: true,
		name: userName,
		personUrn,
		authorUrn,
		orgId: effectiveOrgId,
		scope: updates.LINKEDIN_SCOPE,
		hasRefreshToken: Boolean(tokenJson.refresh_token),
		expiresAt,
		daysRemaining: Math.floor(expiresInSec / 86400),
		envPath: socialEnvPath(),
	}, null, 2));
}

async function runLinkedinRefresh() {
	const env = loadSocialEnv();
	const clientId = env.LINKEDIN_CLIENT_ID;
	const clientSecret = env.LINKEDIN_CLIENT_SECRET;
	const refreshToken = env.LINKEDIN_REFRESH_TOKEN;
	if (!clientId || !clientSecret) {
		throw new Error(`Missing LINKEDIN_CLIENT_ID or LINKEDIN_CLIENT_SECRET in ${socialEnvPath()}`);
	}
	if (!refreshToken) {
		console.log(JSON.stringify({
			ok: false,
			needsOAuth: true,
			reason: "No LINKEDIN_REFRESH_TOKEN stored; LinkedIn only issues refresh tokens on apps with Community Management / Marketing API. Re-run browser OAuth renewal.",
		}, null, 2));
		process.exitCode = 2;
		return;
	}
	const body = new URLSearchParams({
		grant_type: "refresh_token",
		refresh_token: refreshToken,
		client_id: clientId,
		client_secret: clientSecret,
	});
	const res = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body,
		signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
	});
	const json = await res.json().catch(() => ({}));
	if (!res.ok || !json.access_token) {
		console.log(JSON.stringify({
			ok: false,
			needsOAuth: true,
			status: res.status,
			error: json.error_description || json.error || JSON.stringify(json),
		}, null, 2));
		process.exitCode = 1;
		return;
	}
	const expiresInSec = Number(json.expires_in || 5184000);
	const expiresAt = new Date(Date.now() + expiresInSec * 1000).toISOString();
	/** @type {Record<string, string>} */
	const updates = {
		LINKEDIN_ACCESS_TOKEN: json.access_token,
		LINKEDIN_EXPIRES_AT: expiresAt,
	};
	if (json.refresh_token) {
		updates.LINKEDIN_REFRESH_TOKEN = json.refresh_token;
		if (json.refresh_token_expires_in) {
			updates.LINKEDIN_REFRESH_EXPIRES_AT = new Date(
				Date.now() + Number(json.refresh_token_expires_in) * 1000,
			).toISOString();
		}
	}
	saveSocialEnv(updates);
	console.log(JSON.stringify({
		ok: true,
		refreshed: true,
		expiresAt,
		daysRemaining: Math.floor(expiresInSec / 86400),
		authorUrn: resolveLinkedinAuthorUrn(env),
	}, null, 2));
}

async function runYoutubeAuth({ port = 8789, noOpen = false, scopeOverride = null } = {}) {
	const env = loadSocialEnv();
	const clientId = env.YOUTUBE_CLIENT_ID;
	const clientSecret = env.YOUTUBE_CLIENT_SECRET;
	if (!clientId || !clientSecret) {
		throw new Error(`Missing YOUTUBE_CLIENT_ID or YOUTUBE_CLIENT_SECRET in ${socialEnvPath()}`);
	}
	const scope =
		scopeOverride ||
		"https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly";
	const redirectUri = `http://127.0.0.1:${port}/callback`;
	const state = crypto.randomBytes(16).toString("hex");
	const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
	authUrl.searchParams.set("response_type", "code");
	authUrl.searchParams.set("client_id", clientId);
	authUrl.searchParams.set("redirect_uri", redirectUri);
	authUrl.searchParams.set("scope", scope);
	authUrl.searchParams.set("state", state);
	authUrl.searchParams.set("access_type", "offline");
	authUrl.searchParams.set("prompt", "consent");
	authUrl.searchParams.set("include_granted_scopes", "true");

	const code = await new Promise((resolve, reject) => {
		const server = http.createServer((req, res) => {
			const reqUrl = new URL(req.url || "/", `http://127.0.0.1:${port}`);
			if (reqUrl.pathname !== "/callback") {
				res.writeHead(404);
				res.end("Not found");
				return;
			}
			const err = reqUrl.searchParams.get("error");
			const errDesc = reqUrl.searchParams.get("error_description");
			const gotState = reqUrl.searchParams.get("state");
			const gotCode = reqUrl.searchParams.get("code");
			if (err) {
				res.writeHead(400, { "Content-Type": "text/plain" });
				res.end(`YouTube OAuth error: ${err} (${errDesc || ""})`);
				server.close();
				reject(new Error(`YouTube OAuth error: ${err} ${errDesc || ""}`));
				return;
			}
			if (gotState !== state || !gotCode) {
				res.writeHead(400, { "Content-Type": "text/plain" });
				res.end("Invalid state or missing authorization code.");
				server.close();
				reject(new Error("Invalid OAuth state or missing code"));
				return;
			}
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end("<html><body><h3>YouTube authorized for Pine Releases.</h3><p>You can close this tab.</p></body></html>");
			server.close();
			resolve(gotCode);
		});
		server.on("error", reject);
		server.listen(port, "127.0.0.1", () => {
			console.log(`AUTH_URL=${authUrl.toString()}`);
			console.log(`Listening on ${redirectUri} ...`);
			if (!noOpen) openBrowser(authUrl.toString());
		});
		setTimeout(() => {
			server.close();
			reject(new Error("Timed out waiting for YouTube OAuth callback (180s)"));
		}, 180_000).unref();
	});

	const tokenBody = new URLSearchParams({
		grant_type: "authorization_code",
		code: String(code),
		client_id: clientId,
		client_secret: clientSecret,
		redirect_uri: redirectUri,
	});
	const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
		method: "POST",
		headers: { "Content-Type": "application/x-www-form-urlencoded" },
		body: tokenBody,
		signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
	});
	const tokenJson = await tokenRes.json().catch(() => ({}));
	if (!tokenRes.ok || !tokenJson.access_token) {
		throw new Error(`YouTube token exchange failed (${tokenRes.status}): ${JSON.stringify(tokenJson)}`);
	}

	const expiresInSec = Number(tokenJson.expires_in || 3600);
	const expiresAt = new Date(Date.now() + expiresInSec * 1000).toISOString();
	/** @type {Record<string, string>} */
	const updates = {
		YOUTUBE_ACCESS_TOKEN: tokenJson.access_token,
		YOUTUBE_EXPIRES_AT: expiresAt,
		YOUTUBE_SCOPE: String(tokenJson.scope || scope),
	};
	if (tokenJson.refresh_token) updates.YOUTUBE_REFRESH_TOKEN = tokenJson.refresh_token;

	const chRes = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
		headers: { Authorization: `Bearer ${tokenJson.access_token}` },
		signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
	});
	const chJson = await chRes.json().catch(() => ({}));
	const channel = Array.isArray(chJson.items) ? chJson.items[0] : null;
	if (channel?.id) updates.YOUTUBE_CHANNEL_ID = channel.id;
	if (channel?.snippet?.title) updates.YOUTUBE_CHANNEL_TITLE = channel.snippet.title;
	if (channel?.snippet?.customUrl) updates.YOUTUBE_CHANNEL_HANDLE = channel.snippet.customUrl;

	saveSocialEnv(updates);
	console.log(JSON.stringify({
		ok: true,
		channelId: channel?.id || null,
		channelTitle: channel?.snippet?.title || null,
		customUrl: channel?.snippet?.customUrl || null,
		scope: updates.YOUTUBE_SCOPE,
		hasRefreshToken: Boolean(tokenJson.refresh_token || env.YOUTUBE_REFRESH_TOKEN),
		expiresAt,
		envPath: socialEnvPath(),
	}, null, 2));
}

async function runYoutubeRefresh() {
	const env = loadSocialEnv();
	try {
		const res = await refreshYoutubeAccessToken(env);
		console.log(JSON.stringify({
			ok: true,
			refreshed: true,
			expiresAt: res.expiresAt,
			expiresInSec: res.expiresInSec,
			channelId: env.YOUTUBE_CHANNEL_ID || null,
			channelTitle: env.YOUTUBE_CHANNEL_TITLE || null,
		}, null, 2));
	} catch (err) {
		console.log(JSON.stringify({
			ok: false,
			needsOAuth: true,
			error: err instanceof Error ? err.message : String(err),
		}, null, 2));
		process.exitCode = 1;
	}
}

async function runCheck() {
	const env = loadSocialEnv();
	const report = {
		envPath: socialEnvPath(),
		x: { configured: false, ok: false },
		linkedin: { configured: false, ok: false },
		youtube: { configured: false, ok: false },
	};

	if (env.X_API_KEY && env.X_API_SECRET && env.X_ACCESS_TOKEN && env.X_ACCESS_TOKEN_SECRET) {
		report.x.configured = true;
		try {
			const res = await xFetch("https://api.x.com/2/users/me", { env });
			const json = await res.json().catch(() => ({}));
			report.x.status = res.status;
			if (res.ok && json.data) {
				report.x.ok = true;
				report.x.username = json.data.username;
				report.x.name = json.data.name;
			} else {
				report.x.error = json.detail || json.title || JSON.stringify(json);
			}
		} catch (err) {
			report.x.error = err instanceof Error ? err.message : String(err);
		}
	}

	if (env.LINKEDIN_ACCESS_TOKEN) {
		report.linkedin.configured = true;
		if (env.LINKEDIN_EXPIRES_AT) {
			const msLeft = Date.parse(env.LINKEDIN_EXPIRES_AT) - Date.now();
			report.linkedin.expiresAt = env.LINKEDIN_EXPIRES_AT;
			report.linkedin.daysRemaining = Math.floor(msLeft / 86_400_000);
		}
		report.linkedin.authorUrn = resolveLinkedinAuthorUrn(env);
		report.linkedin.orgId = env.LINKEDIN_ORG_ID || null;
		report.linkedin.scope = env.LINKEDIN_SCOPE || null;
		report.linkedin.hasRefreshToken = Boolean(env.LINKEDIN_REFRESH_TOKEN);
		const hasOpenId = !env.LINKEDIN_SCOPE || /\bopenid\b/.test(env.LINKEDIN_SCOPE);
		try {
			if (hasOpenId) {
				const res = await linkedinFetch("https://api.linkedin.com/v2/userinfo", { env, rest: false });
				const json = await res.json().catch(() => ({}));
				report.linkedin.status = res.status;
				if (res.ok && json.sub) {
					report.linkedin.ok = true;
					report.linkedin.name = json.name;
					report.linkedin.personUrn = `urn:li:person:${json.sub}`;
				} else {
					report.linkedin.error = json.message || JSON.stringify(json);
				}
			} else if (env.LINKEDIN_CLIENT_ID && env.LINKEDIN_CLIENT_SECRET) {
				const res = await fetch("https://www.linkedin.com/oauth/v2/introspectToken", {
					method: "POST",
					headers: { "Content-Type": "application/x-www-form-urlencoded" },
					body: new URLSearchParams({
						client_id: env.LINKEDIN_CLIENT_ID,
						client_secret: env.LINKEDIN_CLIENT_SECRET,
						token: env.LINKEDIN_ACCESS_TOKEN,
					}),
					signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
				});
				const json = await res.json().catch(() => ({}));
				report.linkedin.status = res.status;
				if (res.ok && json.active === true) {
					report.linkedin.ok = true;
					if (json.scope) report.linkedin.scope = json.scope;
					if (json.expires_at) {
						const expMs = Number(json.expires_at) * 1000;
						report.linkedin.expiresAt = new Date(expMs).toISOString();
						report.linkedin.daysRemaining = Math.floor((expMs - Date.now()) / 86_400_000);
					}
				} else {
					report.linkedin.error = json.error_description || json.status || JSON.stringify(json);
				}
			} else if (report.linkedin.authorUrn) {
				const res = await linkedinFetch(
					`https://api.linkedin.com/rest/posts?author=${encodeURIComponent(report.linkedin.authorUrn)}&q=author&count=1`,
					{ env },
				);
				report.linkedin.status = res.status;
				if (res.ok) {
					report.linkedin.ok = true;
				} else {
					const json = await res.json().catch(() => ({}));
					report.linkedin.error = json.message || JSON.stringify(json);
				}
			}
		} catch (err) {
			report.linkedin.error = err instanceof Error ? err.message : String(err);
		}
	}

	if (
		env.YOUTUBE_ACCESS_TOKEN ||
		(env.YOUTUBE_REFRESH_TOKEN && env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET)
	) {
		report.youtube.configured = true;
		report.youtube.hasRefreshToken = Boolean(env.YOUTUBE_REFRESH_TOKEN);
		report.youtube.scope = env.YOUTUBE_SCOPE || null;
		try {
			const res = await youtubeFetch(
				"https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true",
				{ env },
			);
			const json = await res.json().catch(() => ({}));
			report.youtube.status = res.status;
			report.youtube.expiresAt = env.YOUTUBE_EXPIRES_AT || null;
			if (res.ok) {
				const ch = Array.isArray(json.items) ? json.items[0] : null;
				report.youtube.ok = true;
				report.youtube.channelId = ch?.id || env.YOUTUBE_CHANNEL_ID || null;
				report.youtube.channelTitle = ch?.snippet?.title || env.YOUTUBE_CHANNEL_TITLE || null;
				report.youtube.customUrl = ch?.snippet?.customUrl || env.YOUTUBE_CHANNEL_HANDLE || null;
			} else {
				report.youtube.error = json.error?.message || JSON.stringify(json);
			}
		} catch (err) {
			report.youtube.error = err instanceof Error ? err.message : String(err);
		}
	}

	console.log(JSON.stringify(report, null, 2));
	if (
		(report.x.configured && !report.x.ok) ||
		(report.linkedin.configured && !report.linkedin.ok) ||
		(report.youtube.configured && !report.youtube.ok)
	) {
		process.exitCode = 1;
	}
}

function xPendingPath() {
	return path.join(path.dirname(socialEnvPath()), ".x-oauth-pending.json");
}

async function exchangeXAccessToken({ apiKey, apiSecret, requestToken, requestTokenSecret, verifier }) {
	const url = "https://api.x.com/oauth/access_token";
	const auth = buildOAuth1Header({
		method: "POST",
		url,
		apiKey,
		apiSecret,
		accessToken: requestToken,
		accessTokenSecret: requestTokenSecret,
		extraOAuthParams: { oauth_verifier: verifier },
	});
	const res = await fetch(url, {
		method: "POST",
		headers: { Authorization: auth },
		signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
	});
	const raw = await res.text();
	if (!res.ok) {
		throw new Error(`X oauth/access_token failed (${res.status}): ${raw}`);
	}
	const params = new URLSearchParams(raw);
	const accessToken = params.get("oauth_token");
	const accessTokenSecret = params.get("oauth_token_secret");
	if (!accessToken || !accessTokenSecret) {
		throw new Error("X oauth/access_token response missing tokens");
	}
	saveSocialEnv({
		X_ACCESS_TOKEN: accessToken,
		X_ACCESS_TOKEN_SECRET: accessTokenSecret,
	});
	const env = loadSocialEnv();
	const meRes = await xFetch("https://api.x.com/2/users/me", { env });
	const meJson = await meRes.json().catch(() => ({}));
	console.log(JSON.stringify({
		ok: meRes.ok && Boolean(meJson.data),
		username: meJson.data?.username || params.get("screen_name") || null,
		name: meJson.data?.name || null,
		userId: meJson.data?.id || params.get("user_id") || null,
		envPath: socialEnvPath(),
	}, null, 2));
}

async function runXAuth({ oob = false, initOnly = false, pin = null, noOpen = false, port = 8789 } = {}) {
	const env = loadSocialEnv();
	const { X_API_KEY, X_API_SECRET } = env;
	if (!X_API_KEY || !X_API_SECRET) {
		throw new Error(`Missing X_API_KEY or X_API_SECRET in ${socialEnvPath()}`);
	}

	const pendingFile = xPendingPath();
	if (pin) {
		if (!fs.existsSync(pendingFile)) {
			throw new Error(`No pending X OAuth request found at ${pendingFile} — run: node scripts/social-auth.mjs x --oob --init`);
		}
		const pending = JSON.parse(fs.readFileSync(pendingFile, "utf8"));
		try {
			await exchangeXAccessToken({
				apiKey: X_API_KEY,
				apiSecret: X_API_SECRET,
				requestToken: pending.oauth_token,
				requestTokenSecret: pending.oauth_token_secret,
				verifier: String(pin).trim(),
			});
		} finally {
			try {
				fs.unlinkSync(pendingFile);
			} catch {}
		}
		return;
	}

	const callback = oob || initOnly ? "oob" : `http://127.0.0.1:${port}/callback`;
	const reqUrl = "https://api.x.com/oauth/request_token";
	const reqAuth = buildOAuth1Header({
		method: "POST",
		url: reqUrl,
		apiKey: X_API_KEY,
		apiSecret: X_API_SECRET,
		extraOAuthParams: { oauth_callback: callback },
	});
	const reqRes = await fetch(reqUrl, {
		method: "POST",
		headers: { Authorization: reqAuth },
		signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
	});
	const reqRaw = await reqRes.text();
	if (!reqRes.ok) {
		throw new Error(`X oauth/request_token failed (${reqRes.status}): ${reqRaw}`);
	}
	const reqParams = new URLSearchParams(reqRaw);
	const requestToken = reqParams.get("oauth_token");
	const requestTokenSecret = reqParams.get("oauth_token_secret");
	if (!requestToken || !requestTokenSecret) {
		throw new Error("X oauth/request_token response missing tokens");
	}
	const authUrl = `https://api.x.com/oauth/authorize?oauth_token=${encodeURIComponent(requestToken)}`;

	if (initOnly) {
		fs.mkdirSync(path.dirname(pendingFile), { recursive: true, mode: 0o700 });
		fs.writeFileSync(
			pendingFile,
			JSON.stringify({ oauth_token: requestToken, oauth_token_secret: requestTokenSecret, createdAt: new Date().toISOString() }),
			{ mode: 0o600 },
		);
		fs.chmodSync(pendingFile, 0o600);
		console.log(`AUTH_URL=${authUrl}`);
		if (!noOpen) openBrowser(authUrl);
		return;
	}

	if (oob) {
		console.log(`AUTH_URL=${authUrl}`);
		if (!noOpen) openBrowser(authUrl);
		const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
		const enteredPin = (await rl.question("Enter the PIN displayed by X: ")).trim();
		rl.close();
		if (!enteredPin) throw new Error("Empty PIN");
		await exchangeXAccessToken({
			apiKey: X_API_KEY,
			apiSecret: X_API_SECRET,
			requestToken,
			requestTokenSecret,
			verifier: enteredPin,
		});
		return;
	}

	const verifier = await new Promise((resolve, reject) => {
		const server = http.createServer((req, res) => {
			const cbUrl = new URL(req.url || "/", `http://127.0.0.1:${port}`);
			if (cbUrl.pathname !== "/callback") {
				res.writeHead(404);
				res.end("Not found");
				return;
			}
			const gotToken = cbUrl.searchParams.get("oauth_token");
			const gotVerifier = cbUrl.searchParams.get("oauth_verifier");
			const denied = cbUrl.searchParams.get("denied");
			if (denied) {
				res.writeHead(400, { "Content-Type": "text/plain" });
				res.end("X authorization denied.");
				server.close();
				reject(new Error("X authorization denied"));
				return;
			}
			if (gotToken !== requestToken || !gotVerifier) {
				res.writeHead(400, { "Content-Type": "text/plain" });
				res.end("Invalid X OAuth callback parameters.");
				server.close();
				reject(new Error("Invalid X OAuth callback parameters"));
				return;
			}
			res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
			res.end("<html><body><h3>X authorized for Pine Releases.</h3><p>You can close this tab.</p></body></html>");
			server.close();
			resolve(gotVerifier);
		});
		server.on("error", reject);
		server.listen(port, "127.0.0.1", () => {
			console.log(`AUTH_URL=${authUrl}`);
			console.log(`Listening on ${callback} ...`);
			if (!noOpen) openBrowser(authUrl);
		});
		setTimeout(() => {
			server.close();
			reject(new Error("Timed out waiting for X OAuth callback (180s)"));
		}, 180_000).unref();
	});

	await exchangeXAccessToken({
		apiKey: X_API_KEY,
		apiSecret: X_API_SECRET,
		requestToken,
		requestTokenSecret,
		verifier: String(verifier),
	});
}

async function main() {
	const args = process.argv.slice(2);
	const cmd = args[0] || "check";
	if (cmd === "check") {
		await runCheck();
		return;
	}
	if (cmd === "x") {
		const oob = args.includes("--oob");
		const initOnly = args.includes("--init");
		const noOpen = args.includes("--no-open");
		const portIdx = args.indexOf("--port");
		const port = portIdx >= 0 ? Number(args[portIdx + 1]) : 8789;
		const pinIdx = args.indexOf("--pin");
		const pin = pinIdx >= 0 ? args[pinIdx + 1] : null;
		await runXAuth({ oob, initOnly, pin, noOpen, port });
		return;
	}
	if (cmd === "linkedin") {
		const noOpen = args.includes("--no-open");
		const personal = args.includes("--personal");
		const portIdx = args.indexOf("--port");
		const port = portIdx >= 0 ? Number(args[portIdx + 1]) : 8789;
		const orgIdx = args.indexOf("--org");
		const orgId = orgIdx >= 0 ? args[orgIdx + 1] : null;
		const scopeIdx = args.indexOf("--scope");
		const scopeOverride = scopeIdx >= 0 ? args[scopeIdx + 1] : null;
		await runLinkedinAuth({ port, noOpen, orgId, personal, scopeOverride });
		return;
	}
	if (cmd === "youtube") {
		const noOpen = args.includes("--no-open");
		const portIdx = args.indexOf("--port");
		const port = portIdx >= 0 ? Number(args[portIdx + 1]) : 8789;
		const scopeIdx = args.indexOf("--scope");
		const scopeOverride = scopeIdx >= 0 ? args[scopeIdx + 1] : null;
		await runYoutubeAuth({ port, noOpen, scopeOverride });
		return;
	}
	if (cmd === "refresh") {
		const target = (args[1] || "linkedin").toLowerCase();
		if (target === "youtube") {
			await runYoutubeRefresh();
			return;
		}
		if (target === "all") {
			await runLinkedinRefresh();
			const env = loadSocialEnv();
			if (env.YOUTUBE_REFRESH_TOKEN && env.YOUTUBE_CLIENT_ID && env.YOUTUBE_CLIENT_SECRET) {
				await runYoutubeRefresh();
			}
			return;
		}
		await runLinkedinRefresh();
		return;
	}
	console.error("Usage: node scripts/social-auth.mjs <check|x|linkedin|youtube|refresh> [--oob [--init]] [--pin <code>] [--org <id>] [--personal] [--no-open] [--port 8789]");
	process.exit(2);
}

const isEntry =
	process.argv[1] &&
	pathToFileURL(fs.realpathSync(path.resolve(process.argv[1]))).href === import.meta.url;
if (isEntry) {
	main().catch((err) => {
		console.error(err instanceof Error ? err.message : String(err));
		process.exit(1);
	});
}
