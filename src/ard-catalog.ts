// Agentic Resource Discovery (ARD v1.0) & AI Catalog v0.9 (JSON-LD) federated catalog adapter.
//
// Reads static AI Catalog / ARD manifests from:
//   - HTTPS origins via RFC 8288 `Link` headers (`rel="ai-catalog"` / `rel="ard"`) and
//     `/.well-known/ai-catalog.json` + `/.well-known/ard.json` (ARD §5.1 normative resolution),
//   - Direct HTTPS manifest URLs (`https://example.com/.../ai-catalog.json`),
//   - Local JSON files or directories containing `.well-known/ai-catalog.json` / `ai-catalog.json`
//     / `.well-known/ard.json` / `ard.json` (strictly confined under the catalog root).
//
// Security boundaries:
//   - HTTPS-only for remote catalogs; blocks loopback, RFC1918, link-local, metadata hosts, and
//     DNS rebinding via `publicOnlyAgent()` (`src/net.ts`), checking every redirect hop manually.
//   - Enforces nesting depth <= 4 (`MAX_ARD_NESTING_DEPTH`), URL cycle detection, fetch count cap,
//     response byte cap, and total entry cap.
//   - Enforces ARD §4.3 value-or-reference exclusivity (`url` XOR `data`) and sanitizes all URIs.
//   - Never auto-invokes remote A2A/MCP endpoints; only `application/agent-plugins+zip` entries
//     are installable, and they pass through #663's verified zip extraction + secret scanner +
//     disabled-by-default automations pipeline.

import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fetch } from "undici";
import { resolveConfined } from "./agent-bundle.ts";
import { isLocalName, isMetadataHost, isPrivateAddress, publicOnlyAgent } from "./net.ts";
import { isInside, realish } from "./security.ts";
import { errText, expandHome } from "./util.ts";

export const ARD_SPEC_VERSION = "0.9" as const;
export const MAX_ARD_NESTING_DEPTH = 4;
export const MAX_ARD_DOC_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_ARD_ENTRIES = 500;
export const MAX_ARD_FETCHES = 32;
export const MAX_ARD_REDIRECTS = 5;
export const ARD_FETCH_TIMEOUT_MS = 15_000;

export const ARD_WELL_KNOWN_PATHS = [
	"/.well-known/ai-catalog.json",
	"/.well-known/ard.json",
] as const;

export const LOCAL_ARD_MANIFEST_PATHS = [
	".well-known/ai-catalog.json",
	"ai-catalog.json",
	".well-known/ard.json",
	"ard.json",
] as const;

export const MEDIA_AI_CATALOG = "application/ai-catalog+json";
export const MEDIA_AI_REGISTRY = "application/ai-registry+json";
export const MEDIA_AGENT_PLUGINS_ZIP = "application/agent-plugins+zip";
export const MEDIA_A2A_AGENT_CARD = "application/a2a-agent-card+json";
export const MEDIA_AGENT_CARD = "application/agent-card+json";
export const MEDIA_MCP_SERVER_CARD = "application/mcp-server-card+json";
export const MEDIA_MCP_SERVER_JSON = "application/mcp-server+json";
export const MEDIA_AGENT_SKILLS_MD = "application/agent-skills+md";
export const MEDIA_AI_SKILL_MD = "application/ai-skill+md";
export const MEDIA_AI_SKILL = "application/ai-skill";
export const MEDIA_AGENT_SKILLS_JSON = "application/agent-skills+json";
export const MEDIA_AGENT_SKILLS_ZIP = "application/agent-skills+zip";

export const MAX_ARD_SKILL_BYTES = 512 * 1024; // 512 KiB cap for single SKILL.md fetch

export function isArdSkillMediaType(mediaType?: string): boolean {
	return mediaType === MEDIA_AGENT_SKILLS_MD || mediaType === MEDIA_AI_SKILL_MD || mediaType === MEDIA_AI_SKILL;
}

export function isArdMcpMediaType(mediaType?: string): boolean {
	return mediaType === MEDIA_MCP_SERVER_CARD || mediaType === MEDIA_MCP_SERVER_JSON;
}

export function isInstallableArdMediaType(mediaType?: string): boolean {
	return mediaType === MEDIA_AGENT_PLUGINS_ZIP || isArdSkillMediaType(mediaType) || isArdMcpMediaType(mediaType);
}

const ABSOLUTE_URI_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:[^\s\u0000-\u001f]+$/;
const MEDIA_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,127}$/i;
const PINE_P2P_URI_RE = /^pine-p2p:\/\/[A-Za-z0-9._~%-]+\/[A-Za-z0-9._~%-]+$/;

const isPlainObject = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

export interface ArdEntry {
	identifier: string;
	displayName: string;
	/** Canonicalized base IANA media type (lowercase, parameters stripped). */
	type: string;
	url?: string;
	data?: Record<string, unknown>;
	description?: string;
	version?: string;
	updatedAt?: string;
	tags?: string[];
	capabilities?: string[];
	representativeQueries?: string[];
	/** True when Pine can install this entry directly through #663's bundle pipeline. */
	installable: boolean;
}

export interface ParsedArdDocument {
	specVersion?: string;
	host?: string;
	entries: ArdEntry[];
	nestedCatalogs: Array<{ identifier: string; url?: string; data?: Record<string, unknown> }>;
	registryUrls: string[];
	warnings: string[];
}

export interface ArdFetchResult {
	status: number;
	url: string;
	body: string;
	linkHeader?: string;
	contentType?: string;
}

export type ArdFetcher = (url: string) => Promise<ArdFetchResult>;

export interface ResolvedArdCatalog {
	manifestPath: string;
	specVersion?: string;
	host?: string;
	entries: ArdEntry[];
	registryUrls?: string[];
	warnings: string[];
	truncated?: boolean;
}

/** Return true when a configured catalog source string should be treated as an ARD / AI Catalog source. */
export function isArdCatalogSource(source: string): boolean {
	const s = source.trim();
	if (!s) return false;
	if (s.startsWith("ard:")) return true;
	if (/^https?:\/\//i.test(s)) {
		try {
			const u = new URL(s);
			const p = u.pathname.toLowerCase();
			if (p.endsWith("/.well-known/ai-catalog.json") || p.endsWith("/.well-known/ard.json") || p.endsWith(".json")) {
				return true;
			}
		} catch {
			return false;
		}
		return false;
	}
	const resolved = path.resolve(expandHome(s));
	if (resolved.toLowerCase().endsWith(".json")) return true;
	try {
		if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
			// A directory with a marketplace manifest stays a Git/marketplace catalog unless explicitly configured as ARD.
			const hasMarketplace =
				fs.existsSync(path.join(resolved, "marketplace.json")) ||
				fs.existsSync(path.join(resolved, ".agents", "plugins", "marketplace.json")) ||
				fs.existsSync(path.join(resolved, ".claude-plugin", "marketplace.json"));
			if (hasMarketplace) return false;
			return LOCAL_ARD_MANIFEST_PATHS.some((rel) => fs.existsSync(path.join(resolved, rel)));
		}
	} catch {
		return false;
	}
	return false;
}

/** Strip optional `ard:` prefix from a catalog source string. */
export function unwrapArdSource(source: string): string {
	const s = source.trim();
	return s.startsWith("ard:") ? s.slice(4).trim() : s;
}

/**
 * Validate a remote ARD catalog or artifact URL.
 * Strictly requires `https:`, forbids embedded credentials and control characters,
 * and rejects loopback, RFC1918, link-local, metadata, and local hostnames.
 */
export function assertSafeArdUrl(raw: unknown, label = "ARD URL"): string {
	if (typeof raw !== "string") throw new Error(`${label} must be a string`);
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
		throw new Error(`${label} contains invalid characters or exceeds length limit`);
	}
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		throw new Error(`${label} is not a valid URL: ${trimmed}`);
	}
	if (parsed.protocol !== "https:") {
		throw new Error(`${label} must use https:// (got ${parsed.protocol})`);
	}
	if (parsed.username || parsed.password) {
		throw new Error(`${label} must not contain credentials`);
	}
	const host = parsed.hostname.replace(/^\[|\]$/g, "");
	if (!host) throw new Error(`${label} must include a hostname`);
	if (isMetadataHost(host) || isLocalName(host) || (net.isIP(host) !== 0 && isPrivateAddress(host))) {
		throw new Error(`${label} targets a private or local address (${host})`);
	}
	return parsed.href;
}

/** Normalize a media type string by stripping optional parameters and lowercasing. */
export function normalizeMediaType(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const base = raw.split(";")[0]?.trim().toLowerCase() ?? "";
	return MEDIA_TYPE_RE.test(base) ? base : undefined;
}

/** Resolve an ARD entry's display name per ARD §4.2 normative precedence order. */
export function resolveArdDisplayName(raw: Record<string, unknown>, identifier: string): string {
	if (typeof raw.displayName === "string" && raw.displayName.trim()) {
		return raw.displayName.trim().slice(0, 120);
	}
	if (isPlainObject(raw.data) && typeof raw.data.name === "string" && raw.data.name.trim()) {
		return raw.data.name.trim().slice(0, 120);
	}
	// Appendix C: `urn:air:<publisher>:<name>[:<kind>]`
	if (identifier.startsWith("urn:air:")) {
		const parts = identifier.split(":");
		if (parts.length >= 4 && parts[3]) return parts[3].slice(0, 120);
	}
	const tail = identifier
		.replace(/\/+$/, "")
		.split(/[/:]/)
		.filter(Boolean)
		.at(-1);
	return (tail || identifier).slice(0, 120);
}

/** Derive a safe kebab-case plugin identifier (`[a-z0-9][a-z0-9_-]{0,63}`) for Pine catalog tables/APIs. */
export function ardEntrySlug(entry: Pick<ArdEntry, "displayName" | "identifier">): string {
	const fromDisplay = entry.displayName
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^[-_]+|[-_]+$/g, "")
		.slice(0, 64);
	if (fromDisplay && /^[a-z0-9]/.test(fromDisplay)) return fromDisplay;
	const fromId = entry.identifier
		.toLowerCase()
		.replace(/[^a-z0-9_-]+/g, "-")
		.replace(/^[-_]+|[-_]+$/g, "")
		.slice(0, 64);
	return fromId && /^[a-z0-9]/.test(fromId) ? fromId : "ard-entry";
}

function stringList(raw: unknown, maxItems = 32, maxLen = 160): string[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (typeof item !== "string") continue;
		const clean = item.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, maxLen);
		if (!clean || seen.has(clean)) continue;
		seen.add(clean);
		out.push(clean);
		if (out.length >= maxItems) break;
	}
	return out.length ? out : undefined;
}

function validateEntryUrl(rawUrl: string, mediaType: string, options: { allowRelative?: boolean; baseUrl?: string }): string {
	const trimmed = rawUrl.trim();
	if (!trimmed || trimmed.length > 2048 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
		throw new Error("entry url contains invalid characters or exceeds length limit");
	}
	// Pine P2P AgentCards may advertise `pine-p2p://<peerId>/<agent>` without opening a public port.
	if ((mediaType === MEDIA_A2A_AGENT_CARD || mediaType === MEDIA_AGENT_CARD) && PINE_P2P_URI_RE.test(trimmed)) {
		return trimmed;
	}
	if (options.baseUrl && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
		const resolved = new URL(trimmed, options.baseUrl).href;
		return assertSafeArdUrl(resolved, "entry url");
	}
	if (options.allowRelative && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) && !trimmed.startsWith("//") && !path.isAbsolute(trimmed)) {
		return trimmed;
	}
	return assertSafeArdUrl(trimmed, "entry url");
}

/**
 * Parse and validate an AI Catalog v0.9 / ARD v1.0 JSON document (pure, zero I/O).
 * Unknown JSON-LD `@context` terms and extension namespaces are tolerated per ARD §3.4 / §4.1.
 */
export function parseArdDocument(
	raw: unknown,
	options: { baseUrl?: string; allowRelative?: boolean } = {},
): ParsedArdDocument {
	if (!isPlainObject(raw)) {
		throw new Error("ARD / AI Catalog document must be a JSON object");
	}
	if (!Array.isArray(raw.entries)) {
		throw new Error('ARD / AI Catalog document must contain an "entries" array');
	}
	const specVersion = typeof raw.specVersion === "string" && raw.specVersion.trim() ? raw.specVersion.trim().slice(0, 32) : undefined;
	const host =
		typeof raw.host === "string" && raw.host.trim()
			? raw.host.trim().slice(0, 253)
			: isPlainObject(raw.host)
				? typeof raw.host.displayName === "string" && raw.host.displayName.trim()
					? raw.host.displayName.trim().slice(0, 253)
					: typeof raw.host.identifier === "string" && raw.host.identifier.trim()
						? raw.host.identifier.trim().slice(0, 253)
						: undefined
				: undefined;

	const entries: ArdEntry[] = [];
	const nestedCatalogs: ParsedArdDocument["nestedCatalogs"] = [];
	const registryUrls: string[] = [];
	const warnings: string[] = [];

	for (let i = 0; i < raw.entries.length; i++) {
		const item = raw.entries[i];
		if (!isPlainObject(item)) {
			warnings.push(`entries[${i}]: skipped non-object entry`);
			continue;
		}
		const identifier = typeof item.identifier === "string" ? item.identifier.trim() : "";
		if (!identifier || identifier.length > 512 || !ABSOLUTE_URI_RE.test(identifier)) {
			warnings.push(`entries[${i}]: invalid or missing absolute URI identifier`);
			continue;
		}
		const mediaType = normalizeMediaType(item.type);
		if (!mediaType) {
			warnings.push(`entries[${i}] (${identifier}): invalid or missing media type`);
			continue;
		}

		// ARD §4.3: `url` and `data` are mutually exclusive — exactly one MUST be present.
		const hasUrl = item.url !== undefined;
		const hasData = item.data !== undefined;
		if (hasUrl === hasData) {
			warnings.push(`entries[${i}] (${identifier}): must carry exactly one of "url" or "data" (ARD §4.3)`);
			continue;
		}

		let validatedUrl: string | undefined;
		let inlineData: Record<string, unknown> | undefined;
		if (hasUrl) {
			if (typeof item.url !== "string") {
				warnings.push(`entries[${i}] (${identifier}): url must be a string`);
				continue;
			}
			try {
				validatedUrl = validateEntryUrl(item.url, mediaType, options);
			} catch (e) {
				warnings.push(`entries[${i}] (${identifier}): ${errText(e)}`);
				continue;
			}
		} else {
			if (!isPlainObject(item.data)) {
				warnings.push(`entries[${i}] (${identifier}): inline data must be a JSON object`);
				continue;
			}
			inlineData = item.data;
		}

		if (mediaType === MEDIA_AI_CATALOG) {
			nestedCatalogs.push({
				identifier,
				...(validatedUrl ? { url: validatedUrl } : {}),
				...(inlineData ? { data: inlineData } : {}),
			});
			continue;
		}

		const displayName = resolveArdDisplayName(item, identifier);
		const description = typeof item.description === "string" && item.description.trim() ? item.description.trim().slice(0, 1000) : undefined;
		const version = typeof item.version === "string" && item.version.trim() ? item.version.trim().slice(0, 64) : undefined;
		const updatedAt = typeof item.updatedAt === "string" && item.updatedAt.trim() ? item.updatedAt.trim().slice(0, 64) : undefined;
		const tags = stringList(item.tags, 24, 64);
		const capabilities = stringList(item.capabilities, 32, 80);
		const representativeQueries = stringList(item.representativeQueries, 10, 240);

		const installable = isInstallableArdMediaType(mediaType) && Boolean(validatedUrl);
		if (mediaType === MEDIA_AI_REGISTRY && validatedUrl && /^https:\/\//i.test(validatedUrl)) {
			if (!registryUrls.includes(validatedUrl)) registryUrls.push(validatedUrl);
		}

		entries.push({
			identifier,
			displayName,
			type: mediaType,
			...(validatedUrl ? { url: validatedUrl } : {}),
			...(inlineData ? { data: inlineData } : {}),
			...(description ? { description } : {}),
			...(version ? { version } : {}),
			...(updatedAt ? { updatedAt } : {}),
			...(tags ? { tags } : {}),
			...(capabilities ? { capabilities } : {}),
			...(representativeQueries ? { representativeQueries } : {}),
			installable,
		});
	}

	return { specVersion, host, entries, nestedCatalogs, registryUrls, warnings };
}

/**
 * Parse an RFC 8288 HTTP `Link` header and return validated HTTPS targets with
 * `rel="ai-catalog"` or `rel="ard"` (ARD §5.1).
 */
export function parseArdLinkHeader(header: string | undefined, baseUrl: string): string[] {
	if (!header) return [];
	const urls: string[] = [];
	const seen = new Set<string>();
	// Split on commas outside angle brackets and quotes.
	const parts = header.split(/,(?=\s*<)/);
	for (const part of parts) {
		const m = /^\s*<([^>]+)>\s*(;.*)?$/.exec(part);
		if (!m) continue;
		const rawTarget = m[1].trim();
		const params = m[2] ?? "";
		const relMatch = /;\s*rel\s*=\s*(?:"([^"]+)"|([^\s;]+))/i.exec(params);
		if (!relMatch) continue;
		const relTokens = (relMatch[1] ?? relMatch[2] ?? "").toLowerCase().split(/\s+/);
		if (!relTokens.includes("ai-catalog") && !relTokens.includes("ard")) continue;
		try {
			const resolved = new URL(rawTarget, baseUrl).href;
			const safe = assertSafeArdUrl(resolved, "Link header target");
			if (!seen.has(safe)) {
				seen.add(safe);
				urls.push(safe);
			}
		} catch {
			// Ignore unsafe or malformed link targets.
		}
	}
	return urls;
}

/**
 * Default SSRF-hardened HTTPS fetcher for ARD/AI Catalog documents.
 * Uses `publicOnlyAgent()` (`src/net.ts`), checks every redirect hop with `assertSafeArdUrl()`,
 * and enforces `MAX_ARD_DOC_BYTES` and `ARD_FETCH_TIMEOUT_MS`.
 */
export async function fetchArdUrl(rawUrl: string, maxBytes = MAX_ARD_DOC_BYTES): Promise<ArdFetchResult> {
	const dispatcher = publicOnlyAgent(ARD_FETCH_TIMEOUT_MS);
	const signal = AbortSignal.timeout(ARD_FETCH_TIMEOUT_MS);
	try {
		let current = assertSafeArdUrl(rawUrl, "ARD catalog URL");
		for (let hop = 0; hop <= MAX_ARD_REDIRECTS; hop++) {
			const res = await fetch(current, {
				dispatcher,
				redirect: "manual",
				signal,
				headers: {
					accept: "application/ai-catalog+json, application/ld+json, application/json;q=0.9, text/markdown;q=0.8, */*;q=0.1",
					"user-agent": "pine",
				},
			});
			if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
				await res.body?.cancel();
				const next = new URL(res.headers.get("location")!, current).href;
				current = assertSafeArdUrl(next, "ARD redirect target");
				continue;
			}
			const chunks: Buffer[] = [];
			let total = 0;
			if (res.body) {
				for await (const chunk of res.body) {
					const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
					total += buf.length;
					if (total > maxBytes) {
						await res.body.cancel().catch(() => {});
						throw new Error(`ARD document at ${current} exceeds ${maxBytes} byte limit`);
					}
					chunks.push(buf);
				}
			}
			return {
				status: res.status,
				url: current,
				body: Buffer.concat(chunks).toString("utf8"),
				linkHeader: res.headers.get("link") ?? undefined,
				contentType: res.headers.get("content-type") ?? undefined,
			};
		}
		throw new Error(`too many redirects fetching ARD catalog ${rawUrl}`);
	} finally {
		void dispatcher.close().catch(() => {});
	}
}

/** SSRF-hardened HTTPS POST helper for ARD v1.0 dynamic registry `/search` endpoints. */
export async function postArdJson(rawUrl: string, payload: unknown, maxBytes = MAX_ARD_DOC_BYTES): Promise<ArdFetchResult> {
	const dispatcher = publicOnlyAgent(ARD_FETCH_TIMEOUT_MS);
	const signal = AbortSignal.timeout(ARD_FETCH_TIMEOUT_MS);
	const encoded = JSON.stringify(payload);
	try {
		let current = assertSafeArdUrl(rawUrl, "ARD registry URL");
		for (let hop = 0; hop <= MAX_ARD_REDIRECTS; hop++) {
			const res = await fetch(current, {
				method: "POST",
				dispatcher,
				redirect: "manual",
				signal,
				headers: {
					"content-type": "application/json",
					accept: "application/json, application/ld+json;q=0.9, */*;q=0.1",
					"user-agent": "pine",
				},
				body: encoded,
			});
			if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
				await res.body?.cancel();
				const next = new URL(res.headers.get("location")!, current).href;
				current = assertSafeArdUrl(next, "ARD redirect target");
				continue;
			}
			const chunks: Buffer[] = [];
			let total = 0;
			if (res.body) {
				for await (const chunk of res.body) {
					const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
					total += buf.length;
					if (total > maxBytes) {
						await res.body.cancel().catch(() => {});
						throw new Error(`ARD registry response at ${current} exceeds ${maxBytes} byte limit`);
					}
					chunks.push(buf);
				}
			}
			return {
				status: res.status,
				url: current,
				body: Buffer.concat(chunks).toString("utf8"),
				contentType: res.headers.get("content-type") ?? undefined,
			};
		}
		throw new Error(`too many redirects posting to ARD registry ${rawUrl}`);
	} finally {
		void dispatcher.close().catch(() => {});
	}
}

function parseRegistryEntryList(raw: unknown, baseUrl: string): { entries: ArdEntry[]; warnings: string[] } {
	if (!isPlainObject(raw)) {
		throw new Error("ARD registry response must be a JSON object");
	}
	const list = Array.isArray(raw.results)
		? raw.results
		: Array.isArray(raw.items)
			? raw.items
			: Array.isArray(raw.entries)
				? raw.entries
				: undefined;
	if (!list) {
		throw new Error('ARD registry response missing "results", "items", or "entries" array');
	}
	const parsed = parseArdDocument({ entries: list }, { baseUrl });
	return { entries: parsed.entries, warnings: parsed.warnings };
}

/**
 * Fetch an initial page of entries from an ARD v1.0 dynamic registry (`GET <base>/agents`).
 * Prefers ARD §5.3.4 typed listings (`agent-skills+md` + `mcp-server-card+json`) so registries
 * like Hugging Face Discover surface curated skills and real MCP-enabled Spaces instead of
 * newly-created static HTML Spaces whose synthesized `SKILL.md` returns upstream HTTP 502;
 * falls back to unfiltered `GET <base>/agents?pageSize=N` when a registry does not support
 * typed filters.
 */
export async function fetchArdRegistryAgents(
	registryUrl: string,
	options: { pageSize?: number; fetcher?: ArdFetcher } = {},
): Promise<{ entries: ArdEntry[]; warnings: string[] }> {
	const safeBase = assertSafeArdUrl(registryUrl, "ARD registry URL").replace(/\/+$/, "");
	const pageSize = Math.max(1, Math.min(100, Math.floor(options.pageSize ?? 50)));
	const fetcher = options.fetcher ?? fetchArdUrl;

	const fetchPage = async (url: string): Promise<{ entries: ArdEntry[]; warnings: string[] } | undefined> => {
		const endpoint = assertSafeArdUrl(url, "ARD registry /agents URL");
		const res = await fetcher(endpoint);
		if (res.status < 200 || res.status >= 300) return undefined;
		try {
			return parseRegistryEntryList(JSON.parse(res.body), res.url);
		} catch {
			return undefined;
		}
	};

	const byId = new Map<string, ArdEntry>();
	const warnings: string[] = [];
	const half = Math.max(10, Math.floor(pageSize / 2));

	// Try ARD §5.3.4 typed filters first (curated skills + remote MCP server cards).
	for (const mediaType of [MEDIA_AGENT_SKILLS_MD, MEDIA_MCP_SERVER_CARD]) {
		const filtered = await fetchPage(
			`${safeBase}/agents?filter=${encodeURIComponent(`type:${mediaType}`)}&pageSize=${half}`,
		);
		if (!filtered) continue;
		// Only keep entries whose type actually matches the filter (some registries ignore unknown filter syntax).
		const matched = filtered.entries.filter((e) => e.type.toLowerCase() === mediaType);
		if (matched.length === 0) continue;
		warnings.push(...filtered.warnings);
		for (const entry of matched) {
			if (!byId.has(entry.identifier)) byId.set(entry.identifier, entry);
		}
	}

	if (byId.size > 0) {
		return { entries: [...byId.values()].slice(0, pageSize), warnings };
	}

	// Fallback: unfiltered GET <base>/agents?pageSize=N
	const endpoint = assertSafeArdUrl(`${safeBase}/agents?pageSize=${pageSize}`, "ARD registry /agents URL");
	const res = await fetcher(endpoint);
	if (res.status < 200 || res.status >= 300) {
		throw new Error(`ARD registry ${safeBase}/agents returned HTTP ${res.status}`);
	}
	let json: unknown;
	try {
		json = JSON.parse(res.body);
	} catch (e) {
		throw new Error(`invalid JSON from ARD registry ${safeBase}/agents: ${errText(e)}`);
	}
	return parseRegistryEntryList(json, res.url);
}

/** Run a dynamic ARD v1.0 search query (`POST <base>/search`) against an advertised `application/ai-registry+json` endpoint. */
export async function searchArdRegistry(
	registryUrl: string,
	queryText: string,
	options: { pageSize?: number } = {},
): Promise<{ entries: ArdEntry[]; warnings: string[] }> {
	const q = queryText.trim();
	if (!q) return { entries: [], warnings: [] };
	const safeBase = assertSafeArdUrl(registryUrl, "ARD registry URL").replace(/\/+$/, "");
	const endpoint = assertSafeArdUrl(`${safeBase}/search`, "ARD registry /search URL");
	const pageSize = Math.max(1, Math.min(50, Math.floor(options.pageSize ?? 25)));
	const res = await postArdJson(endpoint, { query: { text: q }, pageSize });
	if (res.status < 200 || res.status >= 300) {
		throw new Error(`ARD registry ${safeBase}/search returned HTTP ${res.status}`);
	}
	let json: unknown;
	try {
		json = JSON.parse(res.body);
	} catch (e) {
		throw new Error(`invalid JSON from ARD registry ${safeBase}/search: ${errText(e)}`);
	}
	return parseRegistryEntryList(json, res.url);
}

/**
 * Convert a GitHub `blob` Markdown link (used by GitHub Agent Finder) into its raw HTTPS URL,
 * otherwise return the validated HTTPS URL unchanged.
 */
export function resolveArdSkillFetchUrl(rawUrl: string): string {
	const safe = assertSafeArdUrl(rawUrl, "ARD skill URL");
	const u = new URL(safe);
	if (u.hostname.toLowerCase() === "github.com") {
		const m = /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/blob\/([^/]+)\/(.+\.md)$/i.exec(u.pathname);
		if (m) {
			return assertSafeArdUrl(`https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}/${m[4]}`, "ARD raw skill URL");
		}
	}
	return safe;
}

/**
 * Extract a validated remote HTTPS MCP endpoint from an MCP Server Card (`application/mcp-server-card+json`)
 * or GitHub MCP Registry server document (`application/mcp-server+json`).
 * Never extracts stdio `packages` / local commands (zero arbitrary command execution from external registries).
 */
export function extractRemoteMcpFromCard(rawCard: unknown): {
	url: string;
	name?: string;
	description?: string;
	version?: string;
} {
	if (!isPlainObject(rawCard)) throw new Error("MCP server card must be a JSON object");
	const card = isPlainObject(rawCard.server) ? rawCard.server : rawCard;
	const remotes = Array.isArray(card.remotes) ? card.remotes : [];
	let pickedUrl: string | undefined;
	for (const remote of remotes) {
		if (!isPlainObject(remote) || typeof remote.url !== "string" || !remote.url.trim()) continue;
		const rType = typeof remote.type === "string" ? remote.type.toLowerCase() : "";
		if (rType && !["streamable-http", "sse", "http", "https"].includes(rType)) continue;
		pickedUrl = assertSafeArdUrl(remote.url.trim(), "MCP remote endpoint");
		break;
	}
	if (!pickedUrl && typeof card.endpoint === "string" && card.endpoint.trim()) {
		pickedUrl = assertSafeArdUrl(card.endpoint.trim(), "MCP remote endpoint");
	}
	if (!pickedUrl) {
		throw new Error("MCP server card has no remote HTTPS endpoint; open the link to inspect local setup instructions.");
	}
	return {
		url: pickedUrl,
		...(typeof card.name === "string" && card.name.trim() ? { name: card.name.trim() } : {}),
		...(typeof card.description === "string" && card.description.trim() ? { description: card.description.trim() } : {}),
		...(typeof card.version === "string" && card.version.trim() ? { version: card.version.trim() } : {}),
	};
}

/**
 * Resolve a remote HTTPS ARD / AI Catalog source following ARD §5.1 & §5.2:
 *   - Bare origin (`https://example.com` or `ard:https://example.com`): resolves `Link` header
 *     (`rel="ai-catalog"` / `rel="ard"`), plus both `/.well-known/ai-catalog.json` and
 *     `/.well-known/ard.json`.
 *   - Direct manifest URL (`https://example.com/path/ai-catalog.json`): fetches that document.
 *   - Follows nested `application/ai-catalog+json` references up to `MAX_ARD_NESTING_DEPTH` (4)
 *     with visited-URL cycle detection and `MAX_ARD_ENTRIES` / `MAX_ARD_FETCHES` caps.
 */
export async function resolveRemoteArdCatalog(
	source: string,
	fetcher: ArdFetcher = fetchArdUrl,
): Promise<ResolvedArdCatalog> {
	const rawUrl = unwrapArdSource(source);
	const safeStart = assertSafeArdUrl(rawUrl, "ARD catalog source");
	const startUrl = new URL(safeStart);
	const isDirectManifest = startUrl.pathname.toLowerCase().endsWith(".json");

	const visited = new Set<string>();
	const byIdentifier = new Map<string, ArdEntry>();
	const registryUrls = new Set<string>();
	const warnings: string[] = [];
	let fetchCount = 0;
	let truncated = false;
	let specVersion: string | undefined;
	let host: string | undefined;

	const ingestEntries = (entries: ArdEntry[]): boolean => {
		for (const entry of entries) {
			if (byIdentifier.size >= MAX_ARD_ENTRIES && !byIdentifier.has(entry.identifier)) {
				truncated = true;
				warnings.push(`entry limit (${MAX_ARD_ENTRIES}) reached; remaining entries skipped`);
				return false;
			}
			// Reconcile duplicate identifiers across well-known aliases / nested docs (ARD §4.6 / §5.1).
			const existing = byIdentifier.get(entry.identifier);
			if (!existing || (entry.version && (!existing.version || entry.version > existing.version))) {
				byIdentifier.set(entry.identifier, entry);
			}
		}
		return true;
	};

	const ingestParsed = async (parsed: ParsedArdDocument, depth: number, originUrl: string): Promise<void> => {
		if (!specVersion && parsed.specVersion) specVersion = parsed.specVersion;
		if (!host && parsed.host) host = parsed.host;
		for (const r of parsed.registryUrls) registryUrls.add(r);
		warnings.push(...parsed.warnings);

		if (!ingestEntries(parsed.entries)) return;

		for (const nested of parsed.nestedCatalogs) {
			if (depth >= MAX_ARD_NESTING_DEPTH) {
				truncated = true;
				warnings.push(`nested catalog ${nested.identifier} skipped: max nesting depth (${MAX_ARD_NESTING_DEPTH}) reached`);
				continue;
			}
			if (nested.data) {
				try {
					const sub = parseArdDocument(nested.data, { baseUrl: originUrl });
					await ingestParsed(sub, depth + 1, originUrl);
				} catch (e) {
					warnings.push(`nested inline catalog ${nested.identifier}: ${errText(e)}`);
				}
			} else if (nested.url) {
				await ingestUrl(nested.url, depth + 1, true);
			}
		}
	};

	const ingestUrl = async (url: string, depth: number, optional: boolean): Promise<boolean> => {
		let safe: string;
		try {
			safe = assertSafeArdUrl(url, "ARD catalog URL");
		} catch (e) {
			if (optional) {
				warnings.push(`skipped unsafe nested catalog ${url}: ${errText(e)}`);
				return false;
			}
			throw e;
		}
		if (visited.has(safe)) {
			warnings.push(`cycle detected: skipping already-fetched catalog ${safe}`);
			return false;
		}
		if (fetchCount >= MAX_ARD_FETCHES) {
			truncated = true;
			warnings.push(`fetch limit (${MAX_ARD_FETCHES}) reached; skipping ${safe}`);
			return false;
		}
		visited.add(safe);
		fetchCount++;

		let res: ArdFetchResult;
		try {
			res = await fetcher(safe);
		} catch (e) {
			if (optional) {
				warnings.push(`skipped ${safe}: ${errText(e)}`);
				return false;
			}
			throw e;
		}
		if (res.status === 404 || res.status === 410) {
			if (optional) return false;
			throw new Error(`ARD catalog at ${safe} returned HTTP ${res.status}`);
		}
		if (res.status < 200 || res.status >= 300) {
			if (optional) {
				warnings.push(`${safe}: HTTP ${res.status}`);
				return false;
			}
			throw new Error(`ARD catalog at ${safe} returned HTTP ${res.status}`);
		}

		// Check RFC 8288 Link header for additional entry sources on initial fetch.
		if (depth === 0 && res.linkHeader) {
			for (const linked of parseArdLinkHeader(res.linkHeader, res.url)) {
				if (!visited.has(linked)) {
					await ingestUrl(linked, depth + 1, true);
				}
			}
		}

		let json: unknown;
		try {
			json = JSON.parse(res.body);
		} catch (e) {
			if (optional) {
				warnings.push(`${safe}: invalid JSON (${errText(e)})`);
				return false;
			}
			throw new Error(`invalid JSON in ARD catalog ${safe}: ${errText(e)}`);
		}
		let parsed: ParsedArdDocument;
		try {
			parsed = parseArdDocument(json, { baseUrl: res.url });
		} catch (e) {
			if (optional) {
				warnings.push(`${safe}: ${errText(e)}`);
				return false;
			}
			throw e;
		}
		await ingestParsed(parsed, depth, res.url);
		return true;
	};

	const expandRegistriesIfSparse = async (): Promise<void> => {
		if (registryUrls.size === 0 || byIdentifier.size >= 20) return;
		for (const regUrl of registryUrls) {
			if (byIdentifier.size >= MAX_ARD_ENTRIES) break;
			try {
				const listed = await fetchArdRegistryAgents(regUrl, { pageSize: 50, fetcher });
				warnings.push(...listed.warnings);
				ingestEntries(listed.entries);
			} catch (e) {
				warnings.push(`registry ${regUrl}: ${errText(e)}`);
			}
		}
	};

	if (isDirectManifest) {
		await ingestUrl(safeStart, 0, false);
		await expandRegistriesIfSparse();
		const regList = [...registryUrls];
		return {
			manifestPath: safeStart,
			...(specVersion ? { specVersion } : {}),
			...(host ? { host } : {}),
			entries: [...byIdentifier.values()],
			...(regList.length ? { registryUrls: regList } : {}),
			warnings,
			...(truncated ? { truncated } : {}),
		};
	}

	// ARD §5.1 normative well-known discovery: fetch BOTH `/.well-known/ai-catalog.json` and `/.well-known/ard.json`.
	const wellKnownHits: string[] = [];
	for (const wk of ARD_WELL_KNOWN_PATHS) {
		const candidate = new URL(wk, startUrl.origin).href;
		const ok = await ingestUrl(candidate, 0, true);
		if (ok) wellKnownHits.push(wk);
	}
	if (wellKnownHits.length === 0) {
		throw new Error(
			`no ARD / AI Catalog document found at ${startUrl.origin} (checked ${ARD_WELL_KNOWN_PATHS.join(", ")})`,
		);
	}
	await expandRegistriesIfSparse();
	const regList = [...registryUrls];
	return {
		manifestPath: `${startUrl.origin}${wellKnownHits[0]}`,
		...(specVersion ? { specVersion } : {}),
		...(host ? { host } : {}),
		entries: [...byIdentifier.values()],
		...(regList.length ? { registryUrls: regList } : {}),
		warnings,
		...(truncated ? { truncated } : {}),
	};
}

/**
 * Inspect a local ARD / AI Catalog file or directory (zero network, strict path confinement).
 */
export function inspectLocalArdCatalog(source: string): ResolvedArdCatalog {
	const unwrapped = unwrapArdSource(source);
	const resolved = realish(path.resolve(expandHome(unwrapped)));
	if (!fs.existsSync(resolved)) {
		throw new Error(`ARD catalog path not found: ${resolved}`);
	}

	let manifestFull: string;
	let manifestRel: string;
	let rootDir: string;

	const stat = fs.statSync(resolved);
	if (stat.isFile()) {
		manifestFull = resolved;
		manifestRel = path.basename(resolved);
		rootDir = path.dirname(resolved);
	} else if (stat.isDirectory()) {
		rootDir = resolved;
		let found: { rel: string; full: string } | undefined;
		for (const rel of LOCAL_ARD_MANIFEST_PATHS) {
			const full = resolveConfined(rootDir, rel, rel);
			if (fs.existsSync(full) && fs.statSync(full).isFile()) {
				found = { rel, full };
				break;
			}
		}
		if (!found) {
			throw new Error(`no ARD / AI Catalog manifest found in ${rootDir} (checked ${LOCAL_ARD_MANIFEST_PATHS.join(", ")})`);
		}
		manifestFull = found.full;
		manifestRel = found.rel;
	} else {
		throw new Error(`ARD catalog source must be a file or directory: ${resolved}`);
	}

	const visitedFiles = new Set<string>();
	const byIdentifier = new Map<string, ArdEntry>();
	const warnings: string[] = [];
	let truncated = false;
	let specVersion: string | undefined;
	let host: string | undefined;

	const ingestLocalFile = (filePath: string, depth: number): void => {
		const realFile = realish(filePath);
		if (!isInside(rootDir, realFile)) {
			throw new Error(`ARD manifest "${filePath}" escapes catalog root`);
		}
		if (visitedFiles.has(realFile)) {
			warnings.push(`cycle detected: skipping already-read file ${path.relative(rootDir, realFile)}`);
			return;
		}
		visitedFiles.add(realFile);

		const bytes = fs.statSync(realFile).size;
		if (bytes > MAX_ARD_DOC_BYTES) {
			throw new Error(`ARD manifest "${path.basename(realFile)}" exceeds ${MAX_ARD_DOC_BYTES} byte limit`);
		}
		let json: unknown;
		try {
			json = JSON.parse(fs.readFileSync(realFile, "utf8"));
		} catch (e) {
			throw new Error(`invalid JSON in ${path.basename(realFile)}: ${errText(e)}`);
		}
		const parsed = parseArdDocument(json, { allowRelative: true });
		if (!specVersion && parsed.specVersion) specVersion = parsed.specVersion;
		if (!host && parsed.host) host = parsed.host;
		warnings.push(...parsed.warnings);

		for (const entry of parsed.entries) {
			if (byIdentifier.size >= MAX_ARD_ENTRIES && !byIdentifier.has(entry.identifier)) {
				truncated = true;
				warnings.push(`entry limit (${MAX_ARD_ENTRIES}) reached; remaining entries skipped`);
				return;
			}
			byIdentifier.set(entry.identifier, entry);
		}

		for (const nested of parsed.nestedCatalogs) {
			if (depth >= MAX_ARD_NESTING_DEPTH) {
				truncated = true;
				warnings.push(`nested catalog ${nested.identifier} skipped: max nesting depth (${MAX_ARD_NESTING_DEPTH}) reached`);
				continue;
			}
			if (nested.data) {
				const sub = parseArdDocument(nested.data, { allowRelative: true });
				for (const e of sub.entries) byIdentifier.set(e.identifier, e);
				warnings.push(...sub.warnings);
			} else if (nested.url && !/^https?:\/\//i.test(nested.url)) {
				const subPath = resolveConfined(rootDir, nested.url, `nested catalog ${nested.identifier}`);
				ingestLocalFile(subPath, depth + 1);
			}
		}
	};

	ingestLocalFile(manifestFull, 0);
	return {
		manifestPath: manifestRel,
		...(specVersion ? { specVersion } : {}),
		...(host ? { host } : {}),
		entries: [...byIdentifier.values()],
		warnings,
		...(truncated ? { truncated } : {}),
	};
}

export interface GenerateAiCatalogOptions {
	/** Publisher domain or namespace used in `urn:air:<publisher>:<name>:plugin` (e.g. `pmndre.dev`). */
	publisher: string;
	/** Optional host name recorded at top level (e.g. `pmndre.dev`). */
	host?: string;
	/** Base HTTPS URL where packaged `.zip` bundles or plugin paths are hosted (e.g. `https://github.com/pmndre/pine-agents/releases/latest/download`). */
	bundleBaseUrl: string;
	/** Entries from a Pine `marketplace.json` snapshot. */
	entries: Array<{
		name: string;
		description?: string;
		version?: string;
		tags?: string[];
		skills: string[];
		mcpServers: string[];
	}>;
}

/**
 * Generate a conformant AI Catalog v0.9 / ARD v1.0 JSON document from Pine marketplace entries,
 * suitable for publishing at `/.well-known/ai-catalog.json` (e.g. for `pmndre/pine-agents`).
 */
export function generateAiCatalogDocument(opts: GenerateAiCatalogOptions): {
	specVersion: string;
	host?: string;
	entries: Array<Record<string, unknown>>;
} {
	const publisher = opts.publisher.trim().toLowerCase().replace(/[^a-z0-9.-]+/g, "");
	if (!publisher) throw new Error("publisher is required (e.g. pmndre.dev)");
	const base = assertSafeArdUrl(opts.bundleBaseUrl.replace(/\/+$/, ""), "bundleBaseUrl");

	const entries = opts.entries.map((e) => {
		const capabilities = [...e.skills, ...e.mcpServers.map((m) => `mcp:${m}`)];
		const versionSuffix = e.version ? `-${e.version}` : "";
		const entry: Record<string, unknown> = {
			identifier: `urn:air:${publisher}:${e.name}:plugin`,
			displayName: e.name,
			type: MEDIA_AGENT_PLUGINS_ZIP,
			url: `${base}/${e.name}${versionSuffix}.pine-agent.zip`,
			...(e.version ? { version: e.version } : {}),
			...(e.description ? { description: e.description } : {}),
			...(capabilities.length ? { capabilities } : {}),
			...(e.tags?.length ? { tags: e.tags } : {}),
		};
		return entry;
	});

	return {
		specVersion: ARD_SPEC_VERSION,
		...(opts.host ? { host: opts.host } : { host: publisher }),
		entries,
	};
}
