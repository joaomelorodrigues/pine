import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { PineConfig } from "./config.ts";
import { setEnv, unsetEnv } from "./env-file.ts";
import { errText } from "./util.ts";

// models.json is pi's file, and pi fills a "$NAME" in it from the process environment. pine's
// secrets are in .env and are kept out of that environment on purpose (agent shells and MCP
// servers would inherit them). So a provider's API key that names an .env entry is filled in
// here and handed to pi as a key it holds in memory: it is in no file and in no environment.

/** pi's form for a value: "$NAME" or "${NAME}" is a variable, "$$" a dollar sign, "$!" an exclamation mark. */
const REF = /\$(?:([$!])|\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g;

const namesIn = (value: string): string[] => [...new Set([...value.matchAll(REF)].map((m) => m[2] ?? m[3]).filter(Boolean))];

function read<T>(make: () => T, otherwise: T): T {
	try {
		return make();
	} catch {
		return otherwise;
	}
}

const modelsFile = (home: string) => path.join(home, "models.json");

// A missing or broken models.json is reported where pi loads it.
function readProviders(home: string): Record<string, any> {
	return read(() => JSON.parse(fs.readFileSync(modelsFile(home), "utf8")).providers, undefined) ?? {};
}

/** Read .env once per lookup batch, and only if a key or header actually references it. */
function modelEnv(home: string) {
	const file = path.join(home, ".env");
	let env: Record<string, string> | undefined;
	const local = (name: string) => {
		env ??= read(() => parseEnv(fs.readFileSync(file, "utf8")) as Record<string, string>, {});
		return env[name];
	};
	const known = (name: string) => local(name) || process.env[name] || undefined;
	return { file, local, known };
}

/**
 * The API keys that models.json takes from pine's .env file, by provider, and what is wrong:
 * a name that is nowhere, or a header that names an .env entry (pi reads headers itself, so
 * only `apiKey` can).
 */
export function modelKeys(home: string): { keys: Record<string, string>; problems: string[] } {
	const keys: Record<string, string> = {};
	const problems: string[] = [];
	const providers = readProviders(home);
	const { file: envFile, local, known } = modelEnv(home);

	for (const [id, provider] of Object.entries<any>(providers)) {
		for (const [header, value] of Object.entries<unknown>(provider?.headers ?? {})) {
			const named = typeof value === "string" && !value.startsWith("!") ? namesIn(value).filter((name) => local(name) && !process.env[name]) : [];
			if (named.length) problems.push(`models.json: provider "${id}", header "${header}" names ${named.join(", ")} from .env. Only "apiKey" is filled in from .env`);
		}
		const raw = provider?.apiKey;
		// "!command" is a program pi runs, and a key without a name in it is the key itself.
		if (typeof raw !== "string" || raw.startsWith("!")) continue;
		const names = namesIn(raw);
		if (!names.length) continue;
		const missing = names.filter((name) => !known(name));
		if (missing.length) {
			problems.push(`models.json: provider "${id}" takes the key from ${missing.join(", ")}, which ${missing.length === 1 ? "is" : "are"} not in ${envFile}. The provider's models are not available until you add ${missing.length === 1 ? "a line" : "lines"} ${missing.map((name) => `${name}=...`).join(", ")} there`);
			continue;
		}
		// pi fills in what the environment alone answers.
		if (!names.some(local)) continue;
		keys[id] = raw.replace(REF, (_all, escaped, braced, bare) => escaped ?? known(braced ?? bare)!);
	}
	return { keys, problems };
}

/** Each provider's own settings in models.json, without its `models` list, so a provider-level change (baseUrl, headers, apiKey) is told apart from adding another model. */
export function providerConfigs(home: string): Record<string, unknown> {
	const providers = readProviders(home);
	const out: Record<string, unknown> = {};
	for (const [id, p] of Object.entries<any>(providers)) {
		if (!p || typeof p !== "object") continue;
		const { models: _models, ...rest } = p;
		out[id] = rest;
	}
	return out;
}

/**
 * Auth state of auth.json by provider, without volatile OAuth token fields (`access`, `refresh`,
 * `expires`). Pi rotates OAuth access tokens in auth.json during normal use and reads them fresh
 * from disk on every request, so a routine token refresh must not look like a credential change
 * or tear down active sessions.
 */
export function authEntries(home: string): Record<string, unknown> {
	const raw = read(() => JSON.parse(fs.readFileSync(path.join(home, "auth.json"), "utf8")), undefined);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
	const out: Record<string, unknown> = {};
	for (const [id, entry] of Object.entries<any>(raw)) {
		if (entry && typeof entry === "object" && entry.type === "oauth") {
			const { access: _a, refresh: _r, expires: _e, ...stable } = entry;
			out[id] = stable;
		} else {
			out[id] = entry;
		}
	}
	return out;
}

/**
 * Where the model servers of models.json are. The daemon gives requests to these their own
 * timeouts (pi has none for a stream that goes quiet), so one that is added later is put here
 * before the first request to it.
 */
export const modelOrigins = new Set<string>();

function noteOrigins(home: string): void {
	for (const p of Object.values(readProviders(home))) {
		const origin = typeof p?.baseUrl === "string" ? read(() => new URL(p.baseUrl).origin, undefined) : undefined;
		if (origin) modelOrigins.add(origin);
	}
}

/** pi's model runtime on pine's home, with the keys from .env in place. */
export async function modelRuntime(home: string, warn: (problem: string) => void = () => {}): Promise<ModelRuntime> {
	noteOrigins(home);
	// Loaded here so that commands which only look at the keys (pine check) do not load pi.
	const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
	const modelsPath = modelsFile(home);
	const runtime = await ModelRuntime.create({ authPath: path.join(home, "auth.json"), modelsPath });
	const { keys, problems } = modelKeys(home);
	for (const [provider, key] of Object.entries(keys)) await runtime.setRuntimeApiKey(provider, key);
	for (const problem of problems) warn(problem);
	// pi's createAgentSessionServices calls runtime.refresh() on every new session, which re-reads
	// models.json from disk. Keep a healthy runtime intact if models.json is momentarily unparseable
	// (e.g. mid-edit), so existing and new sessions on known models keep working until the file is fixed.
	const origRefresh = runtime.refresh.bind(runtime);
	runtime.refresh = (async (options?: Parameters<ModelRuntime["refresh"]>[0]) => {
		if (!runtime.getError?.() && fs.existsSync(modelsPath)) {
			try {
				JSON.parse(fs.readFileSync(modelsPath, "utf8"));
			} catch {
				return { aborted: false, errors: new Map() };
			}
		}
		return origRefresh(options);
	}) as ModelRuntime["refresh"];
	return runtime;
}

// Model servers of the owner's own (llama.cpp, vLLM, LM Studio, anything that speaks OpenAI's
// chat API): added and removed by command or by the main agent's tool, never by editing
// models.json. What can be asked of the server is asked of it: which models it has, how much
// context each gets, whether it reads pictures.

export type ThinkingTemplateVar = "effort" | "enabled" | "budget";

export interface ServerThinking {
	/** Levels the model tells apart (e.g. `["none", "low", "medium", "xhigh"]`), or omitted when thinking cannot be tuned. */
	levels?: string[];
	/** How a request names the level: `"reasoning_effort"` (OpenAI field) or chat-template kwargs mapping arg name -> `"effort" | "enabled" | "budget"`. */
	via?: "reasoning_effort" | Record<string, ThinkingTemplateVar>;
}

export interface ServerModel {
	id: string;
	/** Tokens of context one request gets, where the server says. */
	contextWindow?: number;
	/** Most tokens one answer should have, where the server says (`meta.max_output`). */
	maxTokens?: number;
	images: boolean;
	/** Whether the model accepts native video input (stored as `compat.supportsVideo` until upstream pi adds `"video"` to `input`). */
	video?: boolean;
	reasoning: boolean;
	/**
	 * For a model that thinks, on a server that says so (llama.cpp): the levels of effort its chat
	 * template tells apart, lowest first. Its own default is not among them.
	 */
	efforts?: string[];
	/** Richer thinking config where the server declares it (`meta.thinking` on Pinecone). */
	thinking?: ServerThinking;
	/** What the server calls it besides its id, where it says (a router's `meta.title`, `name`): plain words only, never written into a file. */
	title?: string;
	/** Whether it is loaded, where a router says (`meta.state`, `status`): one plain word. */
	state?: string;
}

/**
 * Tracks whether `lookAt` actually received vision, video, or thinking metadata from the server for a
 * `ServerModel`, so `refreshModelServer` updates reported capabilities from the server while
 * preserving owner-configured settings on servers that do not report them.
 */
const reportedByServer = new WeakMap<ServerModel, { images: boolean; video: boolean; reasoning: boolean }>();

/**
 * Whether a model supports native video input: either upstream pi declares `"video"` in `input`,
 * or pine recorded `compat.supportsVideo: true` for its built-in native-video patch.
 */
export function supportsNativeVideo(model: { input?: readonly string[]; compat?: Record<string, unknown> } | undefined): boolean {
	if (!model) return false;
	return (Array.isArray(model.input) && model.input.includes("video")) || (model.compat as Record<string, unknown> | undefined)?.supportsVideo === true;
}

/**
 * A server's own words about a model, kept only when they are plain: letters, digits, spaces and
 * a little punctuation, short. They are shown to an agent, and a server can say anything.
 */
const plainTitle = (v: unknown) => (typeof v === "string" && /^[\p{L}\p{N} .,()+:/_'&-]{1,80}$/u.test(v.trim()) ? v.trim() : undefined);
const plainState = (v: unknown) => (typeof v === "string" && /^[A-Za-z][A-Za-z_-]{0,15}$/.test(v) ? v.toLowerCase() : undefined);

/** What a server answered: its models, or that it wants a key first. */
export type Look = { locked: true } | { locked: false; models: ServerModel[]; ping?: boolean };

const MODEL_ID = /^[A-Za-z0-9._:@/+=,()[\]-]{1,160}$/;
const SERVER_NAME = /^[a-z][a-z0-9-]{0,30}$/;

/** The name under which a server's key is kept in .env. */
export const modelKeyName = (name: string) => `PINE_MODEL_${name.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()}_API_KEY`;

/** The address as it goes into models.json: http or https, no sign-in in it, "/v1" where no path is given. */
export function serverUrl(text: string): string {
	const url = read(() => new URL(text.trim()), undefined);
	if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) throw new Error(`"${text}" is not the address of a model server. Give it as http://host:port, for example http://127.0.0.1:8080`);
	if (url.username || url.password) throw new Error("the address must not contain a user name or password; a server's key is asked for separately and kept in .env");
	if (url.search || url.hash) throw new Error("the address must not contain a query or a fragment");
	const pathname = url.pathname.replace(/\/+$/, "");
	return `${url.origin}${pathname || "/v1"}`;
}

export function checkServerName(name: string, taken: readonly string[]): void {
	if (!SERVER_NAME.test(name)) throw new Error(`"${name}" is not a usable name for a model server: lowercase letters, digits and -, starting with a letter (for example studio)`);
	if (name.startsWith("peer-")) throw new Error(`"${name}" is not a usable name for a model server: names that start with peer- are for models a paired computer shares`);
	if (taken.includes(name)) throw new Error(`a model provider called "${name}" exists already; pick another name`);
}

/** The levels of effort a request can name, lowest first. */
const EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
const ALL_THINKING_LEVELS = new Set(["none", "off", ...EFFORTS]);
const KWARG_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const KWARG_FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);
const TEMPLATE_VARS = new Set<ThinkingTemplateVar>(["effort", "enabled", "budget"]);

/**
 * What is sent for each of pi's thinking levels, for a model whose template knows `efforts`.
 * Without this a level the template does not know is answered with the template's default,
 * which is often its highest, and "off" sends nothing at all, so thinking stays on.
 *  - off: "none", which is how llama.cpp turns thinking off.
 *  - a level the template knows: itself.
 *  - a level it does not know: the next one up that it does (never less than was asked for).
 *  - a level above all it knows is left out: pi lowers xhigh and max to the highest there is,
 *    and "high" goes as it is, to the template's own default.
 */
export function effortMap(efforts: string[]): Record<string, string> {
	const map: Record<string, string> = { off: "none" };
	const known = EFFORTS.filter((level) => efforts.includes(level));
	for (const level of EFFORTS) {
		const next = known.find((k) => EFFORTS.indexOf(k) >= EFFORTS.indexOf(level));
		if (next) map[level] = next;
	}
	return map;
}

/**
 * Like `effortMap`, for a server that declares its full thinking spec (`meta.thinking` on
 * Pinecone): preserves `"none"` / `"off"` explicitly, omits `off` when a separate enabled flag
 * turns thinking off (so pi still offers `off` and omits the effort kwarg while sending
 * `enabled: false`), or sets `off: null` when the model cannot turn thinking off at all.
 */
export function thinkingMap(levels: string[], offByFlag = false): Record<string, string | null> {
	const known = EFFORTS.filter((level) => levels.includes(level));
	const map: Record<string, string | null> = {};
	if (levels.includes("none")) map.off = "none";
	else if (levels.includes("off")) map.off = "off";
	else if (!offByFlag) map.off = null;
	for (const level of EFFORTS) {
		const next = known.find((k) => EFFORTS.indexOf(k) >= EFFORTS.indexOf(level));
		if (next) map[level] = next;
	}
	return map;
}

/** Validate a server's `meta.thinking` declaration against fixed allowlists before anything reaches models.json. */
function parseMetaThinking(raw: unknown): { known: false } | { known: true; reasoning: boolean; thinking?: ServerThinking } {
	if (raw === false) return { known: true, reasoning: false };
	if (raw === true) return { known: true, reasoning: true, thinking: {} };
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { known: false };
	const obj = raw as Record<string, unknown>;
	if (!Array.isArray(obj.levels)) return { known: false };
	const levels = [...new Set(obj.levels.filter((x): x is string => typeof x === "string" && ALL_THINKING_LEVELS.has(x)))];
	if (!levels.some((l) => EFFORTS.includes(l))) return { known: false };
	if (obj.via === "reasoning_effort") return { known: true, reasoning: true, thinking: { levels, via: "reasoning_effort" } };
	if (obj.via && typeof obj.via === "object" && !Array.isArray(obj.via)) {
		const entries = Object.entries(obj.via as Record<string, unknown>);
		if (!entries.length || entries.length > 16) return { known: false };
		const via: Record<string, ThinkingTemplateVar> = {};
		let hasEffort = false;
		for (const [k, v] of entries) {
			if (!KWARG_KEY.test(k) || KWARG_FORBIDDEN.has(k)) return { known: false };
			if (typeof v !== "string" || !TEMPLATE_VARS.has(v as ThinkingTemplateVar)) return { known: false };
			via[k] = v as ThinkingTemplateVar;
			if (v === "effort") hasEffort = true;
		}
		if (!hasEffort) return { known: false };
		return { known: true, reasoning: true, thinking: { levels, via } };
	}
	return { known: false };
}

const positive = (n: unknown): number | undefined => (typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined);

/**
 * Ask a server what it serves. Nothing follows a redirect: the address the owner agreed to is
 * the only one that gets a request, and the only one that sees the key.
 */
export async function lookAt(server: string | Pick<ServerInfo, "baseUrl" | "api">, key?: string, timeoutMs = 10_000): Promise<Look> {
	const { baseUrl, api } = typeof server === "string" ? { baseUrl: server } : server;
	const anthropic = api === "anthropic-messages";
	const headers: Record<string, string> = {};
	if (anthropic) {
		headers["anthropic-version"] = "2023-06-01";
		if (key) headers["x-api-key"] = key;
	} else if (key) headers.authorization = `Bearer ${key}`;
	modelOrigins.add(new URL(baseUrl).origin);
	const get = async (url: string, signal = AbortSignal.timeout(timeoutMs), after?: string) => {
		try {
			const res = await fetch(after ? `${url}?after_id=${encodeURIComponent(after)}` : url, { headers, redirect: "error", signal });
			if (!res.ok) await res.body?.cancel().catch(() => {});
			return res;
		} catch (e) {
			throw new Error(`no model server answers at ${url} (${errText((e as any)?.cause ?? e)})`);
		}
	};
	const root = anthropic ? baseUrl.replace(/\/+$/, "") : baseUrl;
	const url = anthropic && !root.endsWith("/v1") ? `${root}/v1/models` : `${root}/models`;
	const signal = AbortSignal.timeout(timeoutMs);
	const limit = 100;
	let list: any[] = [];
	const cursors = new Set<string>();
	let after: string | undefined;
	for (;;) {
		const res = await get(url, signal, after);
		if (res.status === 401 || res.status === 403) return { locked: true };
		const body: any = res.ok ? await res.json().catch(() => undefined) : undefined;
		if (!Array.isArray(body?.data)) throw new Error(`${url} did not answer with a list of models${res.ok ? "" : ` (HTTP ${res.status})`}. Check the address and the path`);
		if (!anthropic) {
			list = body.data;
			break;
		}
		// Refresh removes models absent from the list. Never give it a partial Anthropic catalog.
		const size = list.length + body.data.length;
		if (size > limit || (size === limit && body.has_more)) throw new Error(`${url} lists more than ${limit} models`);
		list.push(...body.data);
		if (!body.has_more) break;
		after = body.last_id;
		if (!body.data.length || typeof after !== "string" || !after || cursors.has(after)) throw new Error(`${url} did not provide the next page of models`);
		cursors.add(after);
	}

	// llama.cpp (single-model) and Ping report slot context, vision, and reasoning capabilities on /props.
	const isPing = !anthropic && list.some((m) => m?.owned_by === "pmndre-ping");
	let props: any;
	if (!anthropic && baseUrl.endsWith("/v1") && (list.length === 1 || isPing)) {
		const r = await get(`${baseUrl.slice(0, -3)}/props`).catch(() => undefined);
		props = r?.ok ? await r.json().catch(() => undefined) : undefined;
	}
	const models: ServerModel[] = [];
	const caps = props?.chat_template_caps;
	const propsReasoning = caps?.supports_reasoning_effort === true;
	const propsReasoningKnown = typeof caps?.supports_reasoning_effort === "boolean";
	const propsVisionKnown = typeof props?.modalities?.vision === "boolean";
	const propsVideoKnown = typeof props?.modalities?.video === "boolean";
	const propCtx = positive(props?.default_generation_settings?.n_ctx);
	let skippedNonChat = 0;
	for (const m of list.slice(0, limit)) {
		// A name is shown to agents and written into the file, so it is a name and nothing else.
		if (typeof m?.id !== "string" || !MODEL_ID.test(m.id)) continue;
		// Multi-role schedulers (Pinecone's `meta.use`) list embedding and decision models alongside chat models.
		if (typeof m.meta?.use === "string" && m.meta.use !== "chat") {
			skippedNonChat++;
			continue;
		}
		const modelCtx = (anthropic ? positive(m.max_input_tokens) : undefined) ?? positive(m.max_model_len) ?? positive(m.context_length) ?? positive(m.context_window) ?? positive(m.meta?.context);
		const maxTokens = (anthropic ? positive(m.max_tokens) : undefined) ?? positive(m.meta?.max_output);
		const title = plainTitle((anthropic ? m.display_name : undefined) ?? m.meta?.title ?? m.name);
		const state = plainState(m.meta?.state ?? m.status?.value ?? m.status);

		const inputList = Array.isArray(m.meta?.input) ? m.meta.input : Array.isArray(m.architecture?.input_modalities) ? m.architecture.input_modalities : Array.isArray(m.input_modalities) ? m.input_modalities : undefined;
		const imagesKnown = propsVisionKnown || inputList !== undefined || typeof m.capabilities?.vision === "boolean";
		const images = Array.isArray(m.meta?.input)
			? m.meta.input.includes("image")
			: props?.modalities?.vision === true || (inputList !== undefined && inputList.includes("image")) || m.capabilities?.vision === true;
		const videoKnown = propsVideoKnown || inputList !== undefined || typeof m.capabilities?.video === "boolean";
		const video = Array.isArray(m.meta?.input)
			? m.meta.input.includes("video")
			: props?.modalities?.video === true || (inputList !== undefined && inputList.includes("video")) || m.capabilities?.video === true;

		const metaThinking = parseMetaThinking(m.meta?.thinking);
		const reasoningKnown = metaThinking.known || propsReasoningKnown;
		const reasoning = metaThinking.known ? metaThinking.reasoning : propsReasoning;
		const efforts = !metaThinking.known && propsReasoning ? EFFORTS.filter((level) => Array.isArray(caps.reasoning_effort_levels) && caps.reasoning_effort_levels.includes(level)) : undefined;

		const item: ServerModel = {
			id: m.id,
			// Single-model llama.cpp overrides trained ctx with slot n_ctx; multi-model servers report each model's own ctx.
			contextWindow: list.length === 1 ? (propCtx ?? modelCtx) : (modelCtx ?? propCtx),
			...(maxTokens !== undefined ? { maxTokens } : {}),
			images,
			...(video ? { video: true } : {}),
			reasoning,
			// Only the names pine knows are kept: what a server says goes into a file.
			...(efforts !== undefined ? { efforts } : {}),
			...(metaThinking.known && metaThinking.thinking ? { thinking: metaThinking.thinking } : {}),
			...(title && title !== m.id ? { title } : {}),
			...(state ? { state } : {}),
		};
		reportedByServer.set(item, { images: imagesKnown, video: videoKnown, reasoning: reasoningKnown });
		models.push(item);
	}
	if (!models.length) {
		if (skippedNonChat > 0) throw new Error(`${baseUrl} lists no chat models (only embedding or decision models)`);
		throw new Error(`${baseUrl} lists no model with a usable name${list.length ? ` (it has ${list.length}, named with spaces or other characters; llama-server takes a plain name with --alias)` : ""}`);
	}
	return { locked: false, models, ...(isPing ? { ping: true } : {}) };
}

/** A model server that answered on one of the usual ports of this computer, or was detected on disk (Ping). */
export interface LocalServer {
	/** The name it is added under, unless the owner gives another. */
	id: string;
	title: string;
	/** Its address as `POST /models/servers` takes it. */
	url: string;
	/** It wants a key: the owner is asked for one. */
	locked: boolean;
	models: string[];
	/** Pinecone's MCP server, which answered beside it. */
	mcp?: string;
	/** Home directory where a local installation (such as Ping) was detected on disk. */
	home?: string;
}

export const PING_DEFAULT_PORT = 7464;
const PING_MARKERS = ["state.json", "config.json", "models", "app", "ping.pid"];
const PING_AUXILIARY = /(?:^|[-_/])(drafter|mtp|vision)$/i;
const PING_KNOWN_FAMILIES = ["inkling-2-mini", "qwen4-35b-a3b"] as const;

/** Cross-platform Ping home directory matching standalone `ping` (`PING_HOME`, `%LOCALAPPDATA%\ping` on Windows, or `~/.ping`). */
export function pingHomeDir(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
	const p = platform === process.platform ? path : platform === "win32" ? path.win32 : path.posix;
	const custom = env.PINE_PING_HOME?.trim() || env.PING_HOME?.trim();
	if (custom) return p.resolve(custom);
	if (platform === "win32") {
		const localAppData = env.LOCALAPPDATA?.trim();
		if (localAppData) return p.join(localAppData, "ping");
		const profile = env.USERPROFILE?.trim();
		if (profile) return p.join(profile, "AppData", "Local", "ping");
	}
	return p.join(os.homedir(), ".ping");
}

/** Normalize a loopback-only HTTP URL from Ping's state.json so a malformed file can never direct probes off-host. */
function loopbackPingUrl(raw: unknown): { url: string; port: number } | undefined {
	if (typeof raw !== "string" || !raw.trim()) return undefined;
	const parsed = read(() => new URL(raw.trim()), undefined);
	if (!parsed || parsed.protocol !== "http:" || parsed.username || parsed.password || parsed.search || parsed.hash) return undefined;
	if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname)) return undefined;
	const port = Number(parsed.port || "80");
	if (!Number.isInteger(port) || port <= 0 || port >= 65536) return undefined;
	return { url: `${parsed.origin}/v1`, port };
}

/** Detect a standalone Ping installation on disk without running any code from it. */
function detectPingOnDisk(dir: string): { home: string; state?: { url: string; port: number } } | undefined {
	const isDir = read(() => fs.statSync(dir).isDirectory(), false);
	if (!isDir) return undefined;
	if (!PING_MARKERS.some((name) => fs.existsSync(path.join(dir, name)))) return undefined;
	const raw = read(() => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")), undefined);
	const fromUrl = loopbackPingUrl(raw?.url);
	const fromParts = !fromUrl && typeof raw?.host === "string" && typeof raw?.port === "number" ? loopbackPingUrl(`http://${raw.host}:${raw.port}`) : undefined;
	return { home: dir, ...(fromUrl ?? fromParts ? { state: fromUrl ?? fromParts } : {}) };
}

/** Estimate Ping's default context window for a variant when Ping is read offline from disk. */
function pingVariantContext(variant?: string): number {
	if (!variant) return 65536;
	const gb = /^(\d+(?:\.\d+)?)gb$/i.exec(variant);
	if (gb) return Number(gb[1]) >= 8 ? 65536 : 32768;
	if (/-/.test(variant) && /gb$/i.test(variant)) return 32768;
	if (/q[34568]/i.test(variant)) return 65536;
	if (/iq1|iq2|q2/i.test(variant)) return 32768;
	return 65536;
}

/** Read verified installed Ping models from `<pingHome>/models/` without requiring Ping to be running. */
export function readPingDiskModels(dir: string): ServerModel[] {
	const modelsDir = path.join(dir, "models");
	const entries = read(() => fs.readdirSync(modelsDir, { withFileTypes: true }), []);
	if (!entries.length) return [];

	const saved = read(() => JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8")), undefined);
	const savedVariants = new Set<string>();
	if (Array.isArray(saved?.models)) {
		for (const item of saved.models) {
			if (typeof item?.family === "string" && typeof item?.variant === "string") savedVariants.add(`${item.family.toLowerCase()}:${item.variant.toLowerCase()}`);
		}
	} else if (typeof saved?.model === "string" && typeof saved?.variant === "string") {
		savedVariants.add(`${saved.model.toLowerCase()}:${saved.variant.toLowerCase()}`);
	}

	const byFamily = new Map<string, Array<{ variant?: string; contextWindow: number }>>();
	for (const entry of entries) {
		if (!entry.isDirectory()) continue;
		const manifest = read(() => JSON.parse(fs.readFileSync(path.join(modelsDir, entry.name, ".ping-verified.json"), "utf8")), undefined);
		if (!manifest || !manifest.files || typeof manifest.files !== "object" || !Object.keys(manifest.files).length) continue;
		const repo = typeof manifest.repo === "string" && manifest.repo.trim() ? manifest.repo.trim() : entry.name.replace(/__/g, "/");
		if (PING_AUXILIARY.test(repo) || PING_AUXILIARY.test(entry.name)) continue;

		const lower = `${repo} ${entry.name}`.toLowerCase();
		let family: string | undefined = PING_KNOWN_FAMILIES.find((f) => lower.includes(f));
		if (!family) {
			const tail = repo.split("/").pop() ?? entry.name;
			const cleaned = tail
				.replace(/-LookAtMyQuant.*$/i, "")
				.replace(/-GGUF.*$/i, "")
				.toLowerCase()
				.replace(/[^a-z0-9._-]+/g, "-")
				.replace(/^-+|-+$/g, "");
			if (cleaned && MODEL_ID.test(cleaned)) family = cleaned;
		}
		if (!family) continue;

		const lamqVar = /-LookAtMyQuant-([^/]+)$/i.exec(repo)?.[1]?.toLowerCase();
		const ggufVar = /__(?:Mainline_Support__)?((?:ud|q|iq)[^/]+)$/i.exec(entry.name)?.[1]?.toLowerCase();
		const variant = lamqVar ?? ggufVar;
		const list = byFamily.get(family) ?? [];
		if (!list.some((x) => x.variant === variant)) {
			list.push({ variant, contextWindow: pingVariantContext(variant) });
			byFamily.set(family, list);
		}
	}

	const rankVariant = (family: string, variant?: string) => {
		const isSaved = variant && savedVariants.has(`${family}:${variant}`) ? 1 : 0;
		const singleGb = variant ? /^(\d+(?:\.\d+)?)gb$/i.exec(variant) : null;
		return { isSaved, gb: singleGb ? Number(singleGb[1]) : 0 };
	};

	const familyOrder = (a: string, b: string) => {
		const ia = PING_KNOWN_FAMILIES.indexOf(a as (typeof PING_KNOWN_FAMILIES)[number]);
		const ib = PING_KNOWN_FAMILIES.indexOf(b as (typeof PING_KNOWN_FAMILIES)[number]);
		if (ia !== -1 || ib !== -1) return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
		return a.localeCompare(b);
	};

	const models: ServerModel[] = [];
	for (const family of [...byFamily.keys()].sort(familyOrder)) {
		const variants = byFamily.get(family)!;
		variants.sort((a, b) => {
			const ra = rankVariant(family, a.variant);
			const rb = rankVariant(family, b.variant);
			if (ra.isSaved !== rb.isSaved) return rb.isSaved - ra.isSaved;
			if (ra.gb !== rb.gb) return rb.gb - ra.gb;
			return (a.variant ?? "").localeCompare(b.variant ?? "");
		});
		variants.forEach((item, idx) => {
			const id = idx === 0 || !item.variant ? family : `${family}:${item.variant}`;
			if (!MODEL_ID.test(id)) return;
			models.push({ id, contextWindow: item.contextWindow, images: false, reasoning: true, efforts: [...EFFORTS] });
		});
	}
	return models;
}

/**
 * When `baseUrl` points to the local Ping address and Ping is installed on disk, read its verified
 * models from `<pingHome>/models/` so connecting or refreshing Ping does not require Ping to be running.
 */
export function pingDiskModels(baseUrl: string): { home: string; models: ServerModel[] } | undefined {
	const movedPorts = Boolean(process.env.PINE_LOCAL_PORTS);
	const checkDisk = !movedPorts || Boolean(process.env.PINE_PING_HOME?.trim());
	if (!checkDisk) return undefined;
	const parsed = read(() => new URL(baseUrl), undefined);
	if (!parsed || parsed.protocol !== "http:" || !["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname)) return undefined;
	const disk = detectPingOnDisk(pingHomeDir());
	if (!disk) return undefined;
	const port = Number(parsed.port || "80");
	const defaultPort = localPort(PING_DEFAULT_PORT) ?? PING_DEFAULT_PORT;
	const matchesPing = port === defaultPort || port === PING_DEFAULT_PORT || (disk.state !== undefined && port === disk.state.port);
	if (!matchesPing) return undefined;
	return { home: disk.home, models: readPingDiskModels(disk.home) };
}

/**
 * The usual ports of model servers on this computer, in the order they are offered. llama.cpp's
 * 8080 is Pinecone when Pinecone's MCP server answers on 8090 too.
 */
const LOCAL_SERVERS = [
	{ port: 8080, id: "llamacpp", title: "llama.cpp", pinecone: { port: 8090, id: "pinecone", title: "Pinecone" } },
	{ port: 11434, id: "ollama", title: "Ollama" },
	{ port: 1234, id: "lmstudio", title: "LM Studio" },
];

/**
 * Where each usual port is asked. A test moves them to stand-ins (`PINE_LOCAL_PORTS`, for tests
 * only, not a user option: "8080=51234,8090=51235"), and then a port it does not name is not asked.
 */
function localPort(port: number): number | undefined {
	const moved = process.env.PINE_LOCAL_PORTS;
	if (!moved) return port;
	const to = Number(moved.split(",").find((pair) => pair.split("=")[0] === String(port))?.split("=")[1]);
	return Number.isInteger(to) && to > 0 && to < 65536 ? to : undefined;
}

/** Whether an MCP server answers at this address: it takes the protocol's first request. */
async function answersMcp(url: string, timeoutMs: number): Promise<boolean> {
	try {
		const res = await fetch(url, {
			method: "POST",
			headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "pine", version: "1" } } }),
			redirect: "error",
			signal: AbortSignal.timeout(timeoutMs),
		});
		if (!res.ok || (res.headers.get("content-type") ?? "").includes("text/event-stream")) {
			await res.body?.cancel();
			return res.ok;
		}
		const body: any = await res.json().catch(() => undefined);
		return body?.jsonrpc === "2.0";
	} catch {
		return false;
	}
}

/** Check for a running Ping server or a standalone Ping home directory (~/.ping, %LOCALAPPDATA%\ping, or PING_HOME). */
async function probePing(skip: number | undefined, timeoutMs: number): Promise<LocalServer | undefined> {
	const movedPorts = Boolean(process.env.PINE_LOCAL_PORTS);
	const checkDisk = !movedPorts || Boolean(process.env.PINE_PING_HOME?.trim());
	const disk = checkDisk ? detectPingOnDisk(pingHomeDir()) : undefined;
	const defaultPort = localPort(PING_DEFAULT_PORT);

	const candidates: string[] = [];
	if (disk?.state && disk.state.port !== skip) candidates.push(disk.state.url);
	if (defaultPort && defaultPort !== skip) {
		const defUrl = `http://127.0.0.1:${defaultPort}/v1`;
		if (!candidates.includes(defUrl)) candidates.push(defUrl);
	}

	for (const url of candidates) {
		const look = await lookAt(url, undefined, timeoutMs).catch(() => undefined);
		if (look) {
			return { id: "ping", title: "Ping", url, locked: look.locked, models: look.locked ? [] : look.models.map((m) => m.id) };
		}
	}
	if (disk) {
		const diskModels = readPingDiskModels(disk.home);
		if (diskModels.length) {
			const url = disk.state?.url ?? `http://127.0.0.1:${defaultPort ?? PING_DEFAULT_PORT}/v1`;
			return { id: "ping", title: "Ping", url, locked: false, models: diskModels.map((m) => m.id), home: disk.home };
		}
	}
	return undefined;
}

/**
 * Ask the usual ports of this computer what they serve: 127.0.0.1 and those fixed ports alone
 * (plus Ping's ~/.ping home directory), never an address somebody gave, and never `skip` (pine's own control port).
 */
export async function lookAround(skip: number | undefined, timeoutMs = 1500): Promise<LocalServer[]> {
	const [ping, ...rest] = await Promise.all([
		probePing(skip, timeoutMs),
		...LOCAL_SERVERS.map(async (s): Promise<LocalServer | undefined> => {
			const port = localPort(s.port);
			if (!port || port === skip) return undefined;
			const url = `http://127.0.0.1:${port}/v1`;
			const look = await lookAt(url, undefined, timeoutMs).catch(() => undefined);
			if (!look) return undefined;
			const server = { url, locked: look.locked, models: look.locked ? [] : look.models.map((m) => m.id) };
			const mcpPort = s.pinecone ? localPort(s.pinecone.port) : undefined;
			const mcp = mcpPort && mcpPort !== skip ? `http://127.0.0.1:${mcpPort}/mcp` : undefined;
			if (s.pinecone && mcp && (await answersMcp(mcp, timeoutMs))) return { id: s.pinecone.id, title: s.pinecone.title, ...server, mcp };
			return { id: s.id, title: s.title, ...server };
		}),
	]);
	return [ping, ...rest].filter((s) => s !== undefined);
}

export interface NewServer {
	name: string;
	baseUrl: string;
	/** The server's key. It goes into .env; the file gets its name. */
	key?: string;
	models: ServerModel[];
	/** For models whose context the server does not say. */
	context?: number;
	/** Overrides what the server says about images. */
	images?: boolean;
	/** Overrides what the server says about thinking. */
	reasoning?: boolean;
}

function editModels(home: string, change: (providers: Record<string, any>) => void): void {
	const file = modelsFile(home);
	const json = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
	json.providers ??= {};
	change(json.providers);
	fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`, { mode: 0o600 });
}

/** The most tokens of context pine writes for a model: more is a typo, not a model. */
const MAX_CONTEXT = 10_000_000;

export function checkContext(context: number | undefined): void {
	if (context !== undefined && (!positive(context) || context < 512 || context > MAX_CONTEXT)) throw new Error(`the context is a whole number of tokens from 512 to ${MAX_CONTEXT}, for example 65536: what the server was started with`);
}

/** A model's entry in models.json, as pine writes it for a model server of the owner's own. */
function modelEntry(m: ServerModel, context: number, reasoningOverride?: boolean, imagesOverride?: boolean, api?: string) {
	const reasoning = reasoningOverride ?? m.reasoning;
	const images = imagesOverride ?? m.images;
	const maxTokens = m.maxTokens !== undefined && m.maxTokens < context ? m.maxTokens : Math.min(8192, Math.floor(context / 2));
	const base = {
		id: m.id,
		contextWindow: context,
		maxTokens,
		input: images ? ["text", "image"] : ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	};
	if (api === "anthropic-messages") {
		return {
			...base,
			...(reasoning ? { reasoning: true } : {}),
			...(m.video ? { compat: { supportsVideo: true } } : {}),
		};
	}
	// What a plain server may reject is not sent.
	// Video support is kept in `compat.supportsVideo` because upstream pi currently validates `input` as `("text" | "image")[]`.
	const baseCompat = { supportsStore: false, supportsDeveloperRole: false, maxTokensField: "max_tokens", ...(m.video ? { supportsVideo: true } : {}) };
	if (!reasoning) {
		return { ...base, compat: { ...baseCompat, supportsReasoningEffort: false } };
	}
	if (m.thinking) {
		const { levels, via } = m.thinking;
		if (levels && via) {
			if (via === "reasoning_effort") {
				return {
					...base,
					reasoning: true,
					thinkingLevelMap: thinkingMap(levels, false),
					compat: { ...baseCompat, supportsReasoningEffort: true, thinkingFormat: "openai" },
				};
			}
			const offByFlag = Object.values(via).includes("enabled");
			const chatTemplateKwargs = Object.fromEntries(Object.entries(via).map(([k, v]) => [k, { $var: `thinking.${v}` }]));
			return {
				...base,
				reasoning: true,
				thinkingLevelMap: thinkingMap(levels, offByFlag),
				compat: { ...baseCompat, supportsReasoningEffort: false, thinkingFormat: "chat-template", chatTemplateKwargs },
			};
		}
		// Thinks, and how much cannot be chosen (`meta.thinking: true`).
		return { ...base, reasoning: true, compat: { ...baseCompat, supportsReasoningEffort: false } };
	}
	// Where the server said which levels the model knows, the level chosen in pine is the one it gets.
	const mapped = m.efforts !== undefined;
	return {
		...base,
		reasoning: true,
		...(mapped ? { thinkingLevelMap: effortMap(m.efforts!) } : {}),
		compat: { ...baseCompat, supportsReasoningEffort: true, ...(mapped ? { thinkingFormat: "openai" } : {}) },
	};
}

/** Write a server into models.json, and its key into .env. Returns its models as "provider/id". */
export function addModelServer(home: string, server: NewServer): string[] {
	const unsized = server.models.filter((m) => !m.contextWindow && !server.context).map((m) => m.id);
	if (unsized.length) throw new Error(`the server does not say how much context ${unsized.length === 1 ? `the model ${unsized[0]} gets` : "the models get"}. Give it: the number of tokens one request may use (what the server was started with)`);
	if (server.context !== undefined && !positive(server.context)) throw new Error("the context is a whole number of tokens, for example 65536");
	const entry = {
		name: `${server.name} (${new URL(server.baseUrl).host})`,
		baseUrl: server.baseUrl,
		api: "openai-completions",
		apiKey: server.key ? `$${modelKeyName(server.name)}` : "none",
		models: server.models.map((m) => modelEntry(m, server.context ?? m.contextWindow!, server.reasoning, server.images)),
	};
	// Checked before anything is written: the key of a server that is there must not be touched.
	const there = readProviders(home);
	if (there[server.name]) throw new Error(`a model provider called "${server.name}" exists already; pick another name`);
	if (server.key) setEnv(home, { [modelKeyName(server.name)]: server.key });
	try {
		editModels(home, (providers) => {
			providers[server.name] = entry;
		});
	} catch (e) {
		if (server.key) unsetEnv(home, [modelKeyName(server.name)]);
		throw e;
	}
	return entry.models.map((m) => `${server.name}/${m.id}`);
}

/** Who has a model set that `of` says yes to: agents, the default, the judge of goals, the check of a swarm's answer, a route's model call. */
function modelUsers(cfg: PineConfig, of: (ref: string) => boolean): string[] {
	const is = (ref: string | undefined) => typeof ref === "string" && of(ref);
	return [
		...Object.values(cfg.agents).filter((a) => is(a.model)).map((a) => `agent ${a.id}`),
		...(is(cfg.defaults.model) ? [`the default model (${Object.values(cfg.agents).filter((a) => !a.model).map((a) => a.id).join(", ") || "no agent right now"})`] : []),
		...(is(cfg.defaults.judge) ? ["the judge of goals (defaults.judge)"] : []),
		...(is(cfg.defaults.checker) ? ["the check of a swarm's answer (defaults.checker)"] : []),
		...(is(cfg.defaults.titleModel) ? ["chat titles (defaults.titleModel)"] : []),
		...cfg.routes.filter((r) => is(r.call?.model)).map((r) => `the route ${r.name}`),
	];
}

/** Who has a model of this server set. */
export const modelServerUsers = (cfg: PineConfig, name: string): string[] => modelUsers(cfg, (ref) => ref.startsWith(`${name}/`));

/** Who has this one model ("server/id") set. */
export const modelRefUsers = (cfg: PineConfig, ref: string): string[] => modelUsers(cfg, (r) => r === ref);

/** The entry of a model server of the owner's own in models.json, or an error that says what there is. */
function serverEntry(providers: Record<string, any>, name: string): any {
	const entry = providers[name];
	if (!entry || typeof entry.baseUrl !== "string") {
		const own = Object.entries<any>(providers).filter(([, p]) => typeof p?.baseUrl === "string").map(([n]) => n);
		throw new Error(`"${name}" is not a model server of your owner's own${own.length ? `. Those are: ${own.join(", ")}` : ": there is none yet (add_model_server adds one)"}. ${PROVIDER_MODELS}`);
	}
	return entry;
}

/** What can be done with the models of a provider pine signs in to, for the refusals that meet one. */
const PROVIDER_MODELS = `The models of a provider pine signs in to (anthropic, openai, ...) that came with pine stay as they are; only how many runs one takes at a time can be set. One the provider serves and pine does not list yet: add_model as provider/model, with its context`;

/**
 * The models added to a provider pine signs in to (add_model): its entry in models.json, which has
 * no address of its own (that would make it a model server), and the ids listed there.
 */
export function addedModels(home: string, provider: string): string[] {
	const entry = readProviders(home)[provider];
	if (!entry || typeof entry.baseUrl === "string" || !Array.isArray(entry.models)) return [];
	return entry.models.filter((m: any) => typeof m?.id === "string").map((m: any) => m.id);
}

/** The entry whose models pine may change: a server of the owner's own, or a provider's with models added to it. */
function changeable(providers: Record<string, any>, name: string): { entry: any; server: boolean } {
	const entry = providers[name];
	if (entry && typeof entry.baseUrl !== "string" && Array.isArray(entry.models)) return { entry, server: false };
	return { entry: serverEntry(providers, name), server: true };
}

export const isModelId = (id: string): boolean => MODEL_ID.test(id);

/**
 * A model of a provider pine signs in to, as add_model writes it. Where requests go (`api`,
 * `baseUrl`) and how they are written (`compat`, `thinkingLevelMap`) are copied from a model pi
 * itself has for that provider, never given by anybody: so the provider's key goes only where pi
 * sends it already.
 */
export interface ProviderModel {
	id: string;
	api: string;
	baseUrl?: string;
	contextWindow: number;
	maxTokens: number;
	input: string[];
	reasoning?: boolean;
	thinkingLevelMap?: Record<string, string | null>;
	compat?: Record<string, unknown>;
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
}

/** Write a model into a provider's entry in models.json, which is made if there is none. */
export function addProviderModel(home: string, provider: string, model: ProviderModel): void {
	editModels(home, (providers) => {
		const entry = (providers[provider] ??= {});
		if (typeof entry.baseUrl === "string") throw new Error(`"${provider}" is a model server of your owner's own in models.json: add_model asks it instead`);
		entry.models = [...(Array.isArray(entry.models) ? entry.models : []), model];
	});
}

/** Whether `name` is a model server of the owner's own, in models.json. */
export const isModelServer = (home: string, name: string): boolean => typeof readProviders(home)[name]?.baseUrl === "string";

/**
 * The key to ask a server of the owner's own with, as pi would send it: from .env, or written in
 * models.json. A key that a command prints is not run here: pine asks nothing of that server.
 */
export function serverKey(home: string, name: string): string | undefined {
	return resolveServerKey(name, serverEntry(readProviders(home), name).apiKey, modelEnv(home).known);
}

function resolveServerKey(name: string, raw: unknown, known: (name: string) => string | undefined): string | undefined {
	if (typeof raw !== "string" || raw === "" || raw === "none") return undefined;
	if (raw.startsWith("!")) throw new Error(`the key of "${name}" comes from a command, which pine does not run to ask the server. Your owner adds the model to models.json by hand, or removes the server and adds it again`);
	const names = namesIn(raw);
	if (!names.length) return raw;
	if (names.some((v) => !known(v))) throw new Error(`the key of "${name}" is not in pine's .env file: pine check says which line is missing`);
	return raw.replace(REF, (_all, escaped, braced, bare) => escaped ?? known(braced ?? bare)!);
}

/** Add one model that a server of the owner's own serves to its entry. Returns it as "server/id". */
export function addServerModel(home: string, name: string, model: ServerModel, context?: number): string {
	const entry = serverEntry(readProviders(home), name);
	if ((entry.models ?? []).some((m: any) => m?.id === model.id)) throw new Error(`"${name}/${model.id}" is there already. To change how it is set up: configure_model`);
	checkContext(context);
	const size = context ?? model.contextWindow;
	if (!size) throw new Error(`the server does not say how much context ${model.id} gets. Give it: the number of tokens one request may use (what the server was started with)`);
	editModels(home, (providers) => {
		const api = typeof providers[name].api === "string" ? providers[name].api : undefined;
		providers[name].models = [...(Array.isArray(providers[name].models) ? providers[name].models : []), modelEntry(model, size, undefined, undefined, api)];
	});
	return `${name}/${model.id}`;
}

/** What can be changed about a model of a server of the owner's own. */
export interface ModelChange {
	/** Tokens of context one request gets. */
	context?: number;
	/** The most tokens one answer may have. */
	maxTokens?: number;
	/** Whether the model is sent pictures. */
	images?: boolean;
	/** Whether the model is sent native video. */
	video?: boolean;
	/** Whether the model thinks before it answers, and is sent a level of effort. */
	reasoning?: boolean;
}

/** How a model of a server of the owner's own is set up now, as configure_model names it. */
export function serverModel(home: string, name: string, id: string): { context?: number; maxTokens?: number; images: boolean; video: boolean; reasoning: boolean } {
	return modelSettings(findModel(readProviders(home), name, id));
}

function findModel(providers: Record<string, any>, name: string, id: string) {
	const { entry, server } = changeable(providers, name);
	const m = (entry.models ?? []).find((x: any) => x?.id === id);
	if (!m && !server) throw new Error(`"${name}/${id}" is not a model added to "${name}" (those are: ${(entry.models ?? []).map((x: any) => x?.id).join(", ") || "none"}). ${PROVIDER_MODELS}`);
	if (!m) throw new Error(`"${name}" has no model "${id}" in pine. Its models: ${(entry.models ?? []).map((x: any) => x?.id).join(", ") || "none"}. One that the server serves and pine does not have yet: add_model`);
	return m;
}

function modelSettings(m: any) {
	return { context: positive(m.contextWindow), maxTokens: positive(m.maxTokens), images: Array.isArray(m.input) && m.input.includes("image"), video: supportsNativeVideo(m), reasoning: m.reasoning === true };
}

function validateChange(now: ReturnType<typeof serverModel>, change: ModelChange): void {
	checkContext(change.context);
	const context = change.context ?? now.context ?? 0;
	if (change.maxTokens !== undefined && (!positive(change.maxTokens) || change.maxTokens >= context)) throw new Error(`the longest answer is a whole number of tokens below the context (${context})`);
}

/**
 * A change to one model, checked against what it is now. Returns what changes, in words
 * (nothing when nothing would), and writes nothing.
 */
export function checkModelChange(home: string, name: string, id: string, change: ModelChange): string[] {
	const now = serverModel(home, name, id);
	validateChange(now, change);
	const lines: string[] = [];
	if (change.context !== undefined && change.context !== now.context) lines.push(`context: ${now.context ?? "not set"} -> ${change.context} tokens`);
	const max = outputFor(now, change);
	if (max !== now.maxTokens) lines.push(`longest answer: ${now.maxTokens ?? "not set"} -> ${max} tokens`);
	if (change.images !== undefined && change.images !== now.images) lines.push(`pictures: ${now.images ? "sent" : "not sent"} -> ${change.images ? "sent" : "not sent"}`);
	if (change.video !== undefined && change.video !== now.video) lines.push(`video: ${now.video ? "sent" : "not sent"} -> ${change.video ? "sent" : "not sent"}`);
	if (change.reasoning !== undefined && change.reasoning !== now.reasoning) lines.push(`reasoning: ${now.reasoning ? "on" : "off"} -> ${change.reasoning ? "on" : "off"}`);
	return lines;
}

/** The longest answer after a change: as given, else what there was, made to fit a smaller context. */
function outputFor(now: { context?: number; maxTokens?: number }, change: ModelChange): number | undefined {
	if (change.maxTokens !== undefined) return change.maxTokens;
	if (change.context === undefined) return now.maxTokens;
	return Math.min(now.maxTokens ?? 8192, Math.floor(change.context / 2));
}

/** Write a change that checkModelChange let through. */
export function changeServerModel(home: string, name: string, id: string, change: ModelChange): void {
	editModels(home, (providers) => {
		const m = findModel(providers, name, id);
		const now = modelSettings(m);
		validateChange(now, change);
		if (change.context !== undefined) m.contextWindow = change.context;
		const max = outputFor(now, change);
		if (max !== undefined) m.maxTokens = max;
		if (change.images !== undefined) m.input = change.images ? ["text", "image"] : ["text"];
		if (change.video !== undefined) {
			m.compat = typeof m.compat === "object" && m.compat ? m.compat : {};
			if (change.video) m.compat.supportsVideo = true;
			else delete m.compat.supportsVideo;
		}
		if (change.reasoning !== undefined) {
			m.compat = typeof m.compat === "object" && m.compat ? m.compat : {};
			if (change.reasoning) {
				m.reasoning = true;
				m.compat.supportsReasoningEffort = true;
			} else {
				// Off is off: no level is sent, and no map of levels is left to send one.
				delete m.reasoning;
				delete m.thinkingLevelMap;
				delete m.compat.thinkingFormat;
				delete m.compat.chatTemplateKwargs;
				m.compat.supportsReasoningEffort = false;
			}
		}
	});
}

/** Whether one model can be taken out of a server's entry, or out of what was added to a provider: it is there, nothing uses it, and it is not a server's last. */
export function checkServerModelRemoval(cfg: PineConfig, name: string, id: string): void {
	const { entry, server } = changeable(readProviders(cfg.home), name);
	const models: any[] = Array.isArray(entry.models) ? entry.models : [];
	if (!models.some((m) => m?.id === id)) throw new Error(server ? `"${name}" has no model "${id}" in pine. Its models: ${models.map((m) => m?.id).join(", ") || "none"}` : `"${name}/${id}" is not a model added to "${name}" (those are: ${models.map((m) => m?.id).join(", ") || "none"}). ${PROVIDER_MODELS}`);
	const ref = `${name}/${id}`;
	const users = modelRefUsers(cfg, ref);
	if (users.length) throw new Error(`"${ref}" is in use by ${users.join(", ")}. Give ${users.length === 1 ? "it" : "them"} another model first`);
	// A provider keeps the models that came with pine: the last one added can go too.
	if (server && models.length === 1) throw new Error(`"${ref}" is the only model of "${name}". To take the whole server out: remove_model_server`);
}

/** Take one model out of a server's entry, or out of what was added to a provider. The rest stays; its number of runs goes with it. */
export function removeServerModel(cfg: PineConfig, name: string, id: string): void {
	checkServerModelRemoval(cfg, name, id);
	const ref = `${name}/${id}`;
	editModels(cfg.home, (providers) => {
		providers[name].models = providers[name].models.filter((m: any) => m?.id !== id);
		// A provider's entry that held only added models goes with the last: models.json is as it was before.
		const left = providers[name];
		if (typeof left.baseUrl !== "string" && !left.models.length && Object.keys(left).length === 1) delete providers[name];
	});
	dropLimits(cfg, [ref]);
}

/** Take the numbers of runs at a time of these models out of pine.json and the configuration in force. */
function dropLimits(cfg: PineConfig, refs: string[]): void {
	const mine = refs.filter((ref) => cfg.limits.models[ref] !== undefined);
	if (!mine.length) return;
	const file = path.join(cfg.home, "pine.json");
	const json = read(() => JSON.parse(fs.readFileSync(file, "utf8")), undefined);
	if (json?.limits?.models && typeof json.limits.models === "object") {
		for (const k of mine) delete json.limits.models[k];
		if (!Object.keys(json.limits.models).length) delete json.limits.models;
		fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
	}
	for (const ref of mine) delete cfg.limits.models[ref];
}

/** Write a default concurrency limit (`limits.models`) for newly added models that do not already have one. */
export function setDefaultLimits(cfg: PineConfig, refs: string[], limit: number): void {
	const missing = refs.filter((ref) => cfg.limits.models[ref] === undefined);
	if (!missing.length) return;
	const file = path.join(cfg.home, "pine.json");
	const json = read(() => JSON.parse(fs.readFileSync(file, "utf8")), undefined);
	if (json && typeof json === "object") {
		json.limits = typeof json.limits === "object" && json.limits ? json.limits : {};
		json.limits.models = typeof json.limits.models === "object" && json.limits.models && !Array.isArray(json.limits.models) ? json.limits.models : {};
		for (const ref of missing) {
			if (json.limits.models[ref] === undefined) json.limits.models[ref] = limit;
		}
		fs.writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
	}
	for (const ref of missing) cfg.limits.models[ref] = limit;
}

/** Merge a refreshed model entry with its previous saved entry when the server omits capabilities. */
function refreshedModelEntry(m: ServerModel, context: number, prev: any, api?: string) {
	const fresh: Record<string, any> = modelEntry(m, context, undefined, undefined, api);
	if (!prev || typeof prev !== "object") return fresh;
	const seen = reportedByServer.get(m);
	if (typeof prev.name === "string" && prev.name) fresh.name = prev.name;
	if (m.maxTokens === undefined) {
		const prevMax = positive(prev.maxTokens);
		if (prevMax !== undefined) fresh.maxTokens = prevMax < context ? prevMax : Math.floor(context / 2);
	}
	if (seen && !seen.images && Array.isArray(prev.input)) {
		fresh.input = prev.input;
	}
	const prevCompat = prev.compat && typeof prev.compat === "object" && !Array.isArray(prev.compat) ? prev.compat : undefined;
	if (seen && !seen.reasoning) {
		if (prev.reasoning === true) fresh.reasoning = true;
		else delete fresh.reasoning;
		if (prev.thinkingLevelMap && typeof prev.thinkingLevelMap === "object" && !Array.isArray(prev.thinkingLevelMap)) {
			fresh.thinkingLevelMap = prev.thinkingLevelMap;
		} else {
			delete fresh.thinkingLevelMap;
		}
		if (prevCompat) {
			fresh.compat = { ...prevCompat };
		}
	}
	if (seen && !seen.video) {
		if (prevCompat?.supportsVideo === true) {
			fresh.compat = { ...(fresh.compat ?? {}), supportsVideo: true };
		}
	} else if (fresh.compat && typeof fresh.compat === "object") {
		if (m.video) fresh.compat.supportsVideo = true;
		else delete fresh.compat.supportsVideo;
	}
	return fresh;
}

/** Update a connected model server's models in models.json to match what it now serves, keeping limits for models that stay and dropping limits for models that left. */
export function refreshModelServer(cfg: PineConfig, name: string, models: ServerModel[], opts?: { defaultLimit?: number }): { models: string[]; added: string[]; removed: string[] } {
	const entry = serverEntry(readProviders(cfg.home), name);
	const prevList: any[] = Array.isArray(entry.models) ? entry.models : [];
	const prevById = new Map<string, any>(prevList.filter((m) => typeof m?.id === "string").map((m) => [m.id, m]));
	const fallbackCtx = prevList.map((m) => positive(m?.contextWindow)).find((n) => n !== undefined);
	const unsized = models.filter((m) => !m.contextWindow && !positive(prevById.get(m.id)?.contextWindow) && !fallbackCtx).map((m) => m.id);
	if (unsized.length) throw new Error(`the server does not say how much context ${unsized.length === 1 ? `the model ${unsized[0]} gets` : "the models get"}`);
	const api = typeof entry.api === "string" ? entry.api : undefined;
	const nextEntries = models.map((m) => {
		const prev = prevById.get(m.id);
		const context = m.contextWindow ?? positive(prev?.contextWindow) ?? fallbackCtx!;
		return refreshedModelEntry(m, context, prev, api);
	});
	const nextIds = new Set(models.map((m) => m.id));
	const added = models.filter((m) => !prevById.has(m.id)).map((m) => m.id);
	const removed = [...prevById.keys()].filter((id) => !nextIds.has(id));
	editModels(cfg.home, (providers) => {
		providers[name].models = nextEntries;
	});
	if (removed.length) dropLimits(cfg, removed.map((id) => `${name}/${id}`));
	if (opts?.defaultLimit !== undefined && added.length) setDefaultLimits(cfg, added.map((id) => `${name}/${id}`), opts.defaultLimit);
	return { models: nextEntries.map((m) => `${name}/${m.id}`), added, removed };
}

/** Take a server out of models.json again, with the key pine keeps for it. False when there is none of that name. */
export function removeModelServer(cfg: PineConfig, name: string): boolean {
	const providers = readProviders(cfg.home);
	if (!providers[name]) return false;
	const users = modelServerUsers(cfg, name);
	if (users.length) throw new Error(`"${name}" is in use by ${users.join(", ")}. Give ${users.length === 1 ? "it" : "them"} another model first (/model in the terminal UI)`);
	const key = modelKeyName(name);
	// The key pine put into .env goes too. One the owner named themselves stays.
	const ours = [`$${key}`, `\${${key}}`].includes(providers[name].apiKey);
	editModels(cfg.home, (all) => {
		delete all[name];
	});
	if (ours) unsetEnv(cfg.home, [key]);
	// The numbers of runs at a time that the owner gave its models go with it: the next server of that name starts without.
	dropLimits(cfg, Object.keys(cfg.limits.models).filter((ref) => ref.startsWith(`${name}/`)));
	return true;
}

export interface ServerInfo {
	name: string;
	baseUrl: string;
	api?: string;
	/** Where its key comes from, in words. */
	key: string;
	/** `limit`: how many runs that model takes at a time, where the owner gave it a number of its own (`limits.models`). */
	models: Array<{ id: string; contextWindow?: number; images: boolean; video: boolean; reasoning: boolean; limit?: number }>;
}

/** The model servers in models.json. */
export function listModelServers(home: string): ServerInfo[] {
	return describeServers(readProviders(home));
}

function describeServers(providers: Record<string, any>): ServerInfo[] {
	return Object.entries<any>(providers).filter(([, p]) => typeof p?.baseUrl === "string").map(([name, p]) => {
		const raw = typeof p.apiKey === "string" ? p.apiKey : "";
		const names = raw.startsWith("!") ? [] : namesIn(raw);
		return {
			name,
			baseUrl: p.baseUrl,
			...(typeof p.api === "string" ? { api: p.api } : {}),
			key: raw.startsWith("!") ? "from a command" : names.length ? `${names.join(", ")} in .env` : !raw || raw === "none" ? "none" : "written in models.json",
			models: (Array.isArray(p.models) ? p.models : []).filter((m: any) => typeof m?.id === "string").map((m: any) => ({ id: m.id, contextWindow: positive(m.contextWindow), images: Array.isArray(m.input) && m.input.includes("image"), video: supportsNativeVideo(m), reasoning: m.reasoning === true })),
		};
	});
}

/** What one server of the owner's own serves that pine does not have, or why that is not known. */
export type Served = { name: string; missing: ServerModel[]; gone: string[] } | { name: string; error: string };

/**
 * Ask every server of the owner's own what it serves (`/models`), side by side and briefly: only
 * the addresses the owner confirmed, with the key pine sends them anyway, no redirect. `missing`:
 * served and not in pine; `gone`: in pine and no longer served.
 */
export async function servedBy(home: string, timeoutMs = 3000): Promise<Served[]> {
	// Resolve each address and its key from the same snapshot.
	const providers = readProviders(home);
	const { known } = modelEnv(home);
	return Promise.all(
		describeServers(providers).map(async (s): Promise<Served> => {
			try {
				const look = await lookAt(s, resolveServerKey(s.name, providers[s.name].apiKey, known), timeoutMs);
				if (look.locked) return { name: s.name, error: "it did not accept the key pine has for it" };
				const have = new Set(s.models.map((m) => m.id));
				const served = new Set(look.models.map((m) => m.id));
				return { name: s.name, missing: look.models.filter((m) => !have.has(m.id)), gone: [...have].filter((id) => !served.has(id)) };
			} catch (e) {
				// A message of pine's own: the server's answer is not repeated.
				const why = errText(e);
				return { name: s.name, error: /timed? ?out|aborted/i.test(why) ? "it did not answer in time" : /no model server answers/.test(why) ? "it does not answer" : /key/.test(why) ? why : "its list of models could not be read" };
			}
		}),
	);
}

/**
 * pi's own choice of model for each provider (`defaultModelPerProvider`), which pi uses when it
 * starts without one. pi does not export it, so it is read from pi's file; after an upgrade that
 * moves it, nothing is found and the provider's first model is taken instead (`suggestModel`).
 */
let piChoices: Promise<Record<string, string>> | undefined;
export function piDefaults(): Promise<Record<string, string>> {
	piChoices ??= (async () => {
		try {
			const index = new URL(import.meta.resolve("@earendil-works/pi-coding-agent"));
			const table = (await import(new URL("./core/model-resolver.js", index).href)).defaultModelPerProvider;
			return table && typeof table === "object" ? (table as Record<string, string>) : {};
		} catch {
			return {};
		}
	})();
	return piChoices;
}

/**
 * The model to run on, among those that answer (`usable`, as "provider/id"): pi's choice for a
 * provider, the providers in pi's order; else the first. With `provider`, only its models (the one
 * just signed in to, or the model server just added).
 */
export function suggestModel(usable: string[], choices: Record<string, string>, provider?: string): string | undefined {
	const among = provider ? usable.filter((m) => m.startsWith(`${provider}/`)) : usable;
	for (const [p, id] of Object.entries(choices)) if (among.includes(`${p}/${id}`)) return `${p}/${id}`;
	const first = among[0];
	// For an ACP program, prefer its own default over an arbitrary alphabetically-first model.
	if (first?.startsWith("acp-")) {
		const def = `${first.slice(0, first.indexOf("/"))}/default`;
		if (among.includes(def)) return def;
	}
	return first;
}
