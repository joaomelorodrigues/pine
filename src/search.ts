// Web search with a key of the owner's: Brave and Keenable, for the bundled web server (mcp/web.ts).
//
// The owner gives pine a key the way they give it any other: typed into pine's own dialog (the main
// agent's sign_in, Settings, `pine login brave`), never into a conversation. pine tries it with one
// search, keeps it in .env under a fixed name and hands it to every bundled web server it starts.
// Nothing about it is written into pine.json, and no restart is needed: sessions that are idle start
// again with it, busy ones with their next turn.
import { fetch } from "undici";
import type { McpServerConfig, PineConfig } from "./config.ts";
import { ENGINE_NAMES, type Engine, enginesOf, type SearchOptions } from "./engines.ts";
import { setEnv, unsetEnv } from "./env-file.ts";
import { isLocalHost, publicOnlyAgent } from "./net.ts";
import { errText } from "./util.ts";

/**
 * The engines that take a key: where the key is kept, where the owner gets one, and where pine tries it.
 * The addresses are fixed here (mcp/web.ts has the same ones): only a test moves `url`, to a stand-in.
 */
export type KeyedEngine = "brave" | "keenable";
export const SEARCH: Record<KeyedEngine, { name: string; keyName: string; option: "braveApiKey" | "keenableApiKey"; console: string; url: string }> = {
	brave: { name: "Brave", keyName: "BRAVE_API_KEY", option: "braveApiKey", console: "https://api-dashboard.search.brave.com", url: "https://api.search.brave.com" },
	keenable: { name: "Keenable", keyName: "KEENABLE_API_KEY", option: "keenableApiKey", console: "https://app.keenable.ai/console/api-keys", url: "https://api.keenable.ai" },
};
export const KEYED = Object.keys(SEARCH) as KeyedEngine[];
export const isKeyed = (x: unknown): x is KeyedEngine => typeof x === "string" && Object.hasOwn(SEARCH, x);

/**
 * Try a key with one search. Throws with what the owner should know when it does not work. A key that
 * is turned away for now (too many searches, the plan's credit used up) is a key all the same: it is kept.
 */
export async function searchKeyWorks(engine: KeyedEngine, key: string): Promise<void> {
	const s = SEARCH[engine];
	const guard = isLocalHost(new URL(s.url).hostname) ? undefined : publicOnlyAgent(10_000);
	let status: number;
	try {
		// The key goes in a header of the API's own and to that address alone: no redirect is followed.
		const res =
			engine === "brave"
				? await fetch(`${s.url}/res/v1/web/search?q=pine&count=1`, { headers: { accept: "application/json", "x-subscription-token": key }, redirect: "error", signal: AbortSignal.timeout(10_000), ...(guard ? { dispatcher: guard } : {}) })
				: await fetch(`${s.url}/v1/search`, { method: "POST", headers: { accept: "application/json", "content-type": "application/json", "x-api-key": key, "x-keenable-title": "pine" }, body: JSON.stringify({ query: "pine", max_results: 1 }), redirect: "error", signal: AbortSignal.timeout(10_000), ...(guard ? { dispatcher: guard } : {}) });
		status = res.status;
		await res.body?.cancel().catch(() => {});
	} catch (e) {
		throw new Error(`${s.name} could not be reached to try the key: ${errText(e)}. Nothing was kept; try again in a moment`);
	} finally {
		await guard?.close().catch(() => {});
	}
	if (status === 401 || status === 403 || status === 422) throw new Error(`${s.name} did not accept that key. Nothing was kept. A key is made at ${s.console}`);
	if (!(status < 300 || status === 429 || status === 402)) throw new Error(`${s.name} answered ${status} when pine tried the key. Nothing was kept; try again in a moment`);
}

/** Give pine a key for an engine: tried with one search, then kept in .env, and from then on every bundled web server gets it. */
export async function signInSearch(cfg: PineConfig, engine: KeyedEngine, key: string): Promise<void> {
	const value = key.trim();
	if (!value) throw new Error("the key is empty");
	if (/\s/.test(value)) throw new Error("a key has no spaces in it: copy it again from the provider's page");
	await searchKeyWorks(engine, value);
	setEnv(cfg.home, { [SEARCH[engine].keyName]: value });
	clearPreviousKey(cfg, engine);
	cfg.search[engine] = value;
	if (value.length >= 8 && !cfg.secrets.includes(value)) cfg.secrets.push(value);
}

/** Take pine's key for an engine away. Search goes on with the engines that need none. */
export function signOutSearch(cfg: PineConfig, engine: KeyedEngine): void {
	unsetEnv(cfg.home, [SEARCH[engine].keyName]);
	clearPreviousKey(cfg, engine);
	delete cfg.search[engine];
}

// A web server may still have a copy from startup (`${BRAVE_API_KEY:-}`). Clear it on rotation as well as sign-out.
function clearPreviousKey(cfg: PineConfig, engine: KeyedEngine): void {
	const was = cfg.search[engine];
	if (!was) return;
	const option = SEARCH[engine].option;
	for (const server of webServers(cfg)) if (server.options?.[option] === was) delete server.options[option];
}

function webServers(cfg: PineConfig): McpServerConfig[] {
	return [...Object.values(cfg.mcp), ...Object.values(cfg.agents).flatMap((a) => Object.values(a.mcp ?? {}))].filter((s) => s.pine === "web");
}

/**
 * What pine adds to a bundled web server's options when it starts one: the engine the owner chose and the
 * keys pine keeps. What the entry in pine.json sets itself is left as it is.
 */
export function webOptions(cfg: PineConfig, server: McpServerConfig): SearchOptions {
	const own = (server.options ?? {}) as SearchOptions;
	return {
		...(cfg.defaults.search && !own.engine ? { engine: cfg.defaults.search } : {}),
		...(cfg.search.brave && !own.braveApiKey ? { braveApiKey: cfg.search.brave } : {}),
		...(cfg.search.keenable && !own.keenableApiKey ? { keenableApiKey: cfg.search.keenable } : {}),
	};
}

/** The engines a bundled web server searches with, the one used when a call names none first. */
export function enginesFor(cfg: PineConfig, server: McpServerConfig): Engine[] {
	return enginesOf({ ...((server.options ?? {}) as SearchOptions), ...webOptions(cfg, server) });
}

/** One line on a web server's search, for an agent's list of its MCP servers. */
export function searchLine(cfg: PineConfig, server: McpServerConfig, isMain: boolean): string {
	const opts: SearchOptions = { ...((server.options ?? {}) as SearchOptions), ...webOptions(cfg, server) };
	const [first, ...rest] = enginesOf(opts);
	const without = KEYED.filter((e) => !opts[SEARCH[e].option]).map((e) => (e === "brave" ? "Brave (not usable without one)" : "Keenable (works without one, up to 1000 searches an hour)"));
	return `search uses ${ENGINE_NAMES[first]} unless a call names another engine (${rest.join(", ")}).${without.length ? ` No key of your owner's for: ${without.join(", ")}; ${isMain ? "a key they give you goes in with sign_in (brave or keenable), never through the conversation" : "the main agent takes one from them, with pine's dialog"}.` : ""}`;
}

/** Where web search stands, for the owner's Settings. */
export function searchState(cfg: PineConfig): { engine: string; chosen?: string; keys: Record<KeyedEngine, { set: boolean; console: string }> } {
	const web = webServers(cfg)[0] ?? { pine: "web" };
	return {
		engine: enginesFor(cfg, web)[0],
		...(cfg.defaults.search ? { chosen: cfg.defaults.search } : {}),
		keys: Object.fromEntries(KEYED.map((e) => [e, { set: Boolean(cfg.search[e]), console: SEARCH[e].console }])) as Record<KeyedEngine, { set: boolean; console: string }>,
	};
}

export { ENGINE_NAMES };
