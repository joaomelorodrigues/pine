import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { PINE_ROOT, type PineConfig } from "./config.ts";
import { versionOf } from "./update.ts";

// A UI is a client of the daemon (the terminal UI, an app of its own). Before it can be one,
// there has to be a daemon: this finds the one that runs for this home, or starts one inside
// the process that asks. The terminal UI asks in its own process; another program asks through
// `pine service`, which is this function with its answer on one line.

export interface Service {
	/** Where the control API answers. */
	base: string;
	token: string;
	mode: "attached" | "embedded daemon" | "embedded daemon + claude -p";
	/** Whether this process started the daemon, and so is the one that stops it. */
	started: boolean;
	/** The version of pine the daemon runs, as it says itself; none from a pine too old to say it. */
	version?: string;
	/** Stops what was started here. A daemon that was only attached to goes on. */
	stop(): Promise<void>;
}

let _version: string | undefined;
/** The version of the pine this process runs (a checkout's from its release tag), as `pine version` says it. */
export const pineVersion = (): string => (_version ??= versionOf(PINE_ROOT));

/** How long a local TCP connect may take to tell whether anything holds the control port. */
const CONNECT_TIMEOUT_MS = 500;
/** Shared deadline for confirming an already-listening daemon via /health and /status. */
const ATTACH_TIMEOUT_MS = 5_000;
/** Maximum pause before one retry when a listening socket resets mid-probe. */
const RESET_RETRY_MS = 100;

/** A quick availability probe. The caller needs only the status, not the response body. */
export const reachable = async (url: string, timeoutMs = 800) => {
	try {
		const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
		await res.body?.cancel().catch(() => {});
		return res.ok;
	} catch {
		return false;
	}
};

/**
 * Whether anything is listening on `host:port`. The kernel completes the TCP handshake into the
 * listen backlog even while Node's event loop is blocked, whereas a free port, unknown host, or
 * unassigned address fails without being mistaken for a busy daemon.
 */
export const portHeld = (host: string, port: number, timeoutMs = CONNECT_TIMEOUT_MS): Promise<boolean> => {
	if (port <= 0) return Promise.resolve(false);
	return new Promise((resolve) => {
		let settled = false;
		const finish = (held: boolean) => {
			if (settled) return;
			settled = true;
			socket.setTimeout(0);
			socket.destroy();
			resolve(held);
		};
		const socket = net.createConnection({ host, port });
		socket.setTimeout(timeoutMs);
		socket.once("connect", () => finish(true));
		socket.once("timeout", () => finish(false));
		socket.on("error", () => finish(false));
	});
};

type ProbeReply = { kind: "response"; body?: Record<string, unknown> } | { kind: "timeout" } | { kind: "error" };

const isTimeout = (err: unknown): boolean =>
	Boolean(err && typeof err === "object" && ((err as { name?: unknown }).name === "TimeoutError" || isTimeout((err as { cause?: unknown }).cause)));

const fetchBefore = async (url: string, deadline: number, headers?: Record<string, string>): Promise<ProbeReply> => {
	const left = deadline - Date.now();
	if (left <= 0) return { kind: "timeout" };
	try {
		const res = await fetch(url, { signal: AbortSignal.timeout(left), headers });
		if (!res.ok) {
			await res.body?.cancel().catch(() => {});
			return { kind: "response" };
		}
		// Headers alone are not a reply: the body must arrive within the same deadline.
		const body = await res.json();
		return { kind: "response", body: body && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : undefined };
	} catch (err) {
		return isTimeout(err) ? { kind: "timeout" } : { kind: "error" };
	}
};

/** Probes a listening port under a shared deadline, retrying once on a non-timeout socket error. */
const askListening = async (url: string, deadline: number, headers?: Record<string, string>): Promise<ProbeReply> => {
	const first = await fetchBefore(url, deadline, headers);
	if (first.kind !== "error") return first;
	const wait = Math.min(RESET_RETRY_MS, Math.floor((deadline - Date.now()) / 2));
	if (wait <= 0) return first;
	await new Promise((r) => setTimeout(r, wait));
	return fetchBefore(url, deadline, headers);
};

const wrongDaemonError = (base: string, cfg: PineConfig) =>
	new Error(`something answers on ${base}, but it is not the pine of ${cfg.home}: it does not take this home's token. Another pine home uses the same port. Stop that one, or give this home a different port ("http": { "port": ... } in ${path.join(cfg.home, "pine.json")}).`);

const busyDaemonError = (base: string) =>
	new Error(`${base} did not answer in time (the daemon may be busy or stuck). Try again in a moment.`);

const controlHost = (cfg: PineConfig) => {
	const host = cfg.http?.host.replace(/^\[|\]$/g, "");
	if (!host || host === "0.0.0.0") return "127.0.0.1";
	if (host === "::") return "::1";
	return host;
};

/** Where a home's control API is reached from the same machine. */
export const controlBase = (cfg: PineConfig) => {
	const host = controlHost(cfg);
	return `http://${host.includes(":") ? `[${host}]` : host}:${cfg.http ? cfg.http.port : 0}`;
};

/**
 * The daemon of this home: the one that runs, or one started in this process (logging to
 * data/pine.log), which `stop` ends again.
 */
export async function ensureDaemon(cfg: PineConfig, attachTimeoutMs = ATTACH_TIMEOUT_MS): Promise<Service> {
	const httpCfg = cfg.http;
	if (!httpCfg) throw new Error('a UI needs the control API; remove "http": false from pine.json');
	const base = controlBase(cfg);
	if (await portHeld(controlHost(cfg), httpCfg.port)) {
		// Something listens on the port. Confirm /health and this home's token under one shared
		// deadline so a busy event loop attaches instead of falling through to EADDRINUSE.
		const deadline = Date.now() + attachTimeoutMs;
		const health = await askListening(`${base}/health`, deadline);
		if (health.kind === "timeout") throw busyDaemonError(base);
		if (health.kind === "error" || health.body?.ok !== true) throw wrongDaemonError(base, cfg);

		const tokenFile = path.join(cfg.dataDir, "http-token");
		const token = httpCfg.token ?? (fs.existsSync(tokenFile) ? fs.readFileSync(tokenFile, "utf8").trim() : "");
		if (!token) throw wrongDaemonError(base, cfg);
		const statusReply = await askListening(`${base}/status`, deadline, { authorization: `Bearer ${token}` });
		if (statusReply.kind === "timeout") throw busyDaemonError(base);
		if (statusReply.kind === "error") throw new Error(`${base} stopped answering before confirming its token. Try again in a moment.`);
		const status = statusReply.body;
		if (!status) throw wrongDaemonError(base, cfg);
		// The daemon's own word, never this process's version: it may be another pine's.
		const version = typeof status.version === "string" ? status.version : undefined;
		return { base, token, mode: "attached", started: false, version, stop: async () => {} };
	}
	const cleanup: Array<() => Promise<void> | void> = [];
	const stop = async () => {
		for (const fn of cleanup.splice(0).reverse()) {
			try {
				await fn();
			} catch {
				// Still close the other server.
			}
		}
	};
	let mode: Service["mode"] = "embedded daemon";
	// A provider called "dev" is the claude -p stand-in; bring it up too if nothing serves it.
	try {
		const models = JSON.parse(fs.readFileSync(path.join(cfg.home, "models.json"), "utf8"));
		const dev = models.providers?.dev?.baseUrl as string | undefined;
		const uses = [cfg.defaults.model, ...Object.values(cfg.agents).map((a) => a.model)].some((m) => m?.startsWith("dev/"));
		if (dev && uses && !(await reachable(`${dev}/models`))) {
			const { startClaudeModel } = await import("./dev/claude-model.ts");
			const server = await startClaudeModel({ port: Number(new URL(dev).port) });
			cleanup.push(() => server.close());
			mode = "embedded daemon + claude -p";
		}
	} catch {
		// No models.json or no dev provider: nothing to start.
	}
	try {
		const { startPine } = await import("./pine.ts");
		const pine = await startPine({ config: cfg, logFile: path.join(cfg.dataDir, "pine.log") });
		cleanup.push(() => pine.stop());
		// (With port 0 the system picked one, and the configuration has it now.)
		return {
			base: controlBase(cfg),
			token: pine.token,
			mode,
			started: true,
			version: pineVersion(),
			stop,
		};
	} catch (e) {
		await stop();
		throw e;
	}
}
