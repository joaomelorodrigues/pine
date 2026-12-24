// Phone notifications through an ntfy server (https://ntfy.sh, open source), one the owner runs or any other: for a
// phone that is to be told without Google's push service and without the service pine's own apps are told through.
// The owner names the topic's address and, where the server asks for one, an access token. PushService (src/push.ts)
// decides what is sent and when; this says it to the server. The server reads what it passes on: there is no seal
// here, which is why the address is the owner's to give, in the app, and never an agent's.
import path from "node:path";
import type { PineConfig } from "./config.ts";
import { setEnv, unsetEnv } from "./env-file.ts";
import { editJson } from "./mcp-config.ts";
import { ntfyAddress } from "./ntfy-address.ts";
import type { PushAlertPayload } from "./push-crypto.ts";
import { errText } from "./util.ts";

export const NTFY_TOKEN = "NTFY_TOKEN";
const TIMEOUT_MS = 10_000;

/** The name a notification goes by on the server, from pine's own ("approval:3f…"). */
const sequence = (id: string) => id.replace(/[^-_A-Za-z0-9]/g, "-").slice(0, 64);

/** What the phone shows. The same words as pine's own push, and a tap opens the conversation in the Pine app. */
export function ntfyMessage(topic: string, p: PushAlertPayload): Record<string, unknown> {
	return {
		topic,
		title: p.title.slice(0, 200),
		message: [p.subtitle, p.warning, p.body].filter(Boolean).join("\n").slice(0, 3000) || p.title.slice(0, 200),
		// 4 makes a sound and stays on the screen; an answer that is ready can wait to be seen.
		priority: p.category === "done" ? 3 : 4,
		sequence_id: sequence(p.id),
		click: `pine://chat?${new URLSearchParams({ agent: p.agent, session: p.session, ...(p.machineId ? { machine: p.machineId } : {}) })}`,
	};
}

/** The first message to a server, and the one of Send test. */
const hello = (topic: string) => ({ topic, title: "Pine is connected", message: "The notifications of your agents arrive here.", priority: 4 });

async function ask(cfg: PineConfig, url: string, init: { method: string; body?: string }, token = cfg.ntfyToken): Promise<number> {
	const res = await fetch(url, {
		...init,
		headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
		redirect: "error",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	await res.body?.cancel().catch(() => {});
	return res.status;
}

const wants = (status: number) => (status === 401 ? "the server did not accept the access token" : status === 403 ? "the server does not let this token write to that topic" : `the server answered ${status}`);

/** Tells the phone. Throws when the server cannot be reached or refuses. */
export async function ntfySend(cfg: PineConfig, p: PushAlertPayload): Promise<void> {
	if (!cfg.ui.ntfy) return;
	const at = ntfyAddress(cfg.ui.ntfy);
	const status = await ask(cfg, at.server, { method: "POST", body: JSON.stringify(ntfyMessage(at.topic, p)) });
	if (status >= 300) throw new Error(wants(status));
}

/** Takes a notification back that was dealt with elsewhere. */
export async function ntfyTakeBack(cfg: PineConfig, id: string): Promise<void> {
	if (!cfg.ui.ntfy) return;
	const at = ntfyAddress(cfg.ui.ntfy);
	const status = await ask(cfg, `${at.server}/${at.topic}/${sequence(id)}`, { method: "DELETE" });
	if (status >= 300) throw new Error(wants(status));
}

export async function ntfyTest(cfg: PineConfig): Promise<void> {
	if (!cfg.ui.ntfy) throw new Error("no ntfy server is set");
	const at = ntfyAddress(cfg.ui.ntfy);
	let status: number;
	try {
		status = await ask(cfg, at.server, { method: "POST", body: JSON.stringify(hello(at.topic)) });
	} catch (e) {
		throw new Error(`the server could not be reached: ${errText(e)}`);
	}
	if (status >= 300) throw new Error(wants(status));
}

export const ntfyState = (cfg: PineConfig): { address?: string; token: boolean } => ({ ...(cfg.ui.ntfy ? { address: cfg.ui.ntfy } : {}), token: Boolean(cfg.ntfyToken) });

/** Keeps the owner's server once it took a first message. `token` undefined leaves the one there is, for the same server only. */
export async function setNtfy(cfg: PineConfig, address: string, token: string | undefined): Promise<void> {
	const at = ntfyAddress(address);
	const given = token?.trim();
	if (given && /\s/.test(given)) throw new Error("a token has no spaces in it: copy it again");
	const same = cfg.ui.ntfy !== undefined && ntfyAddress(cfg.ui.ntfy).server === at.server;
	// A token is for the server it was given for: it never goes to another that is typed in later.
	const use = given || (token === undefined && same ? cfg.ntfyToken : undefined);
	let status: number;
	try {
		status = await ask(cfg, at.server, { method: "POST", body: JSON.stringify(hello(at.topic)) }, use ?? "");
	} catch (e) {
		throw new Error(`the server could not be reached: ${errText(e)}. Nothing was kept`);
	}
	if (status >= 300) throw new Error(`${wants(status)}. Nothing was kept`);
	const kept = `${at.server}/${at.topic}`;
	if (use) setEnv(cfg.home, { [NTFY_TOKEN]: use });
	else unsetEnv(cfg.home, [NTFY_TOKEN]);
	editJson(path.join(cfg.home, "pine.json"), (json) => void (json.ui = { ...(json.ui ?? {}), ntfy: kept }));
	cfg.ui.ntfy = kept;
	if (use) cfg.ntfyToken = use;
	else delete cfg.ntfyToken;
	if (use && use.length >= 8 && !cfg.secrets.includes(use)) cfg.secrets.push(use);
}

export function clearNtfy(cfg: PineConfig): void {
	unsetEnv(cfg.home, [NTFY_TOKEN]);
	editJson(path.join(cfg.home, "pine.json"), (json) => {
		if (json.ui) delete json.ui.ntfy;
	});
	delete cfg.ui.ntfy;
	delete cfg.ntfyToken;
}
