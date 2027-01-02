// Daemon-mediated host bridge for owner-local interactive Canvases:
// - `pine.fetch`: CORS-free HTTP(S), localhost/LAN, and sealed `.env` secret headers (Rule 6 & Rule 8).
// - `pine.exec`: OS commands & telemetry inside the conversation's mode/sandbox with Hard Red Lines.
// - `pine.fs`: Workspace & host filesystem access reusing `checkPath`, `isProtectedPath`, and `sandboxArgv`.
//
// Pure policy evaluators live alongside the executors so Tier 1 security tests can pin every
// mode/permission/provenance boundary deterministically without subprocesses or network I/O.
import { spawn } from "node:child_process";
import fs from "node:fs";
import * as fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { Agent, fetch } from "undici";
import { criticalCommand, isProtectedPath, pineOwn, readOnlyCommand } from "./actions.ts";
import type {
	CanvasCapabilities,
	CanvasHostExecRequest,
	CanvasHostExecResponse,
	CanvasHostFetchRequest,
	CanvasHostFetchResponse,
	CanvasHostFsEntry,
	CanvasHostFsRequest,
	CanvasHostFsResponse,
} from "./canvas.ts";
import { type AgentConfig, type Mode, PINE_ROOT, type PineConfig, unsandboxed } from "./config.ts";
import { httpTarget, publicOnlyAgent } from "./net.ts";
import { matchPermission, type PermissionRule, type PersistOffer, suggestBashTarget } from "./permissions.ts";
import { sandboxExec } from "./sandbox-fs.ts";
import {
	type ApprovalDecision,
	type ApprovalRequest,
	checkPath,
	isInside,
	realish,
	type Roots,
	sandboxArgv,
	type SandboxVariant,
	shellEnv,
	tilde,
} from "./security.ts";
import { truncate } from "./util.ts";

const MAX_FETCH_RESPONSE_BYTES = 10 * 1024 * 1024;
const MAX_EXEC_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_FS_BYTES = 10 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_TIMEOUT_MS = 120_000;
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const READ_ONLY_HTTP = new Set(["GET", "HEAD", "OPTIONS"]);

export interface CanvasPolicyVerdict {
	decision: "allow" | "ask" | "deny";
	reason?: string;
	critical?: boolean;
	persist?: PersistOffer;
	remember?: string;
	rememberKey?: string;
}

/** Compute live `window.pine.capabilities` for a viewer of a Canvas. */
export function canvasCapabilitiesOf(mode: Mode, opts: { owner: boolean; guestModified?: boolean }): CanvasCapabilities {
	if (!opts.owner || opts.guestModified) {
		return { host: false, mode, net: false, exec: false, fs: false };
	}
	return { host: true, mode, net: true, exec: true, fs: true };
}

/** Pure policy evaluator for `pine.fetch` network destinations (`canvas:net`). */
export function evaluateCanvasNet(o: {
	mode: Mode;
	rules: readonly PermissionRule[];
	target: { host: string; port: number; key: string; local: boolean; loopback: boolean; metadata: boolean };
	method: string;
	controlPort?: number;
	allowedKeys: ReadonlySet<string>;
}): CanvasPolicyVerdict {
	const { mode, rules, target, controlPort, allowedKeys } = o;
	const method = o.method.toUpperCase();
	// Pine's own control API port stays closed to Canvas frames in every mode (Rule 10).
	if (controlPort && target.local && target.port === controlPort) {
		return { decision: "deny", reason: `${target.key} is pine's own control port and is closed to Canvas.` };
	}
	if (mode === "bypass") return { decision: "allow" };
	if (target.metadata) {
		return { decision: "deny", reason: `${target.key} is a link-local / cloud metadata address and is blocked.` };
	}
	const effect = matchPermission(rules, "canvas:net", target.key);
	if (effect === "deny") {
		return { decision: "deny", reason: `Blocked by permission rule: canvas:net denies ${target.key}.` };
	}
	if (mode === "plan") {
		if (!READ_ONLY_HTTP.has(method)) {
			return { decision: "deny", reason: `Plan mode refuses non-read-only HTTP ${method} requests from Canvas.` };
		}
		if (target.local && !target.loopback && effect !== "allow") {
			return { decision: "deny", reason: `Plan mode refuses LAN/private requests to ${target.key} unless explicitly allowed.` };
		}
		if (effect === "ask") {
			const rk = `canvas:net:${target.key}`;
			if (allowedKeys.has(rk)) return { decision: "allow" };
			return {
				decision: "ask",
				remember: `network access to ${target.key}`,
				rememberKey: rk,
				persist: { action: "canvas:net", target: target.key, label: target.key },
			};
		}
		return { decision: "allow" };
	}
	if (effect === "allow") return { decision: "allow" };
	const rk = `canvas:net:${target.key}`;
	if (allowedKeys.has(rk)) return { decision: "allow" };
	if (effect === "ask") {
		return {
			decision: "ask",
			remember: `network access to ${target.key}`,
			rememberKey: rk,
			persist: { action: "canvas:net", target: target.key, label: target.key },
		};
	}
	if (mode === "auto" && (!target.local || target.loopback)) {
		return { decision: "allow" };
	}
	return {
		decision: "ask",
		remember: `network access to ${target.key}`,
		rememberKey: rk,
		persist: { action: "canvas:net", target: target.key, label: target.key },
	};
}

/** Pure policy evaluator for injecting a sealed `.env` secret header (`canvas:secret`). */
export function evaluateCanvasSecret(o: {
	mode: Mode;
	rules: readonly PermissionRule[];
	secretName: string;
	targetKey: string;
	allowedKeys: ReadonlySet<string>;
}): CanvasPolicyVerdict {
	if (!ENV_NAME_RE.test(o.secretName)) {
		return { decision: "deny", reason: `Invalid secret name "${o.secretName}".` };
	}
	if (o.mode === "bypass") return { decision: "allow" };
	const coord = `${o.secretName}@${o.targetKey}`;
	const effect = matchPermission(o.rules, "canvas:secret", coord);
	if (effect === "deny") {
		return { decision: "deny", reason: `Blocked by permission rule: canvas:secret denies ${coord}.` };
	}
	if (effect === "allow") return { decision: "allow" };
	const rk = `canvas:secret:${coord}`;
	if (o.allowedKeys.has(rk)) return { decision: "allow" };
	return {
		decision: "ask",
		remember: `sending .env secret ${o.secretName} to ${o.targetKey}`,
		rememberKey: rk,
		persist: { action: "canvas:secret", target: coord, label: `${o.secretName} → ${o.targetKey}` },
	};
}

/** Pure policy evaluator for `pine.exec` shell commands (`canvas:exec`). */
export function evaluateCanvasExec(o: {
	mode: Mode;
	rules: readonly PermissionRule[];
	command: string;
	cwd?: string;
	pineOwnReason?: string;
	allowedKeys: ReadonlySet<string>;
}): CanvasPolicyVerdict {
	const { mode, rules, command, cwd, pineOwnReason, allowedKeys } = o;
	if (!command.trim()) return { decision: "deny", reason: "Command must not be empty." };
	if (mode === "bypass") return { decision: "allow" };
	if (pineOwnReason) return { decision: "deny", reason: pineOwnReason };

	const critical = criticalCommand(command, cwd);
	const readOnly = !critical && readOnlyCommand(command);
	const effect = matchPermission(rules, "canvas:exec", command);
	if (effect === "deny") {
		return { decision: "deny", reason: `Blocked by permission rule: canvas:exec denies this command.` };
	}
	if (mode === "plan") {
		if (!readOnly) return { decision: "deny", reason: "Plan mode allows read-only Canvas commands only." };
		if (effect === "ask") {
			const target = suggestBashTarget(command);
			const rk = `canvas:exec:${target}`;
			if (allowedKeys.has(rk)) return { decision: "allow" };
			return {
				decision: "ask",
				remember: `canvas commands matching ${target}`,
				rememberKey: rk,
				persist: { action: "canvas:exec", target, label: target },
			};
		}
		return { decision: "allow" };
	}
	if (critical) {
		const rk = `canvas:exec:critical:${critical}`;
		if (allowedKeys.has(rk)) return { decision: "allow" };
		return {
			decision: "ask",
			critical: true,
			reason: critical,
			remember: `critical action (${critical})`,
			rememberKey: rk,
		};
	}
	if (effect === "allow") return { decision: "allow" };
	const target = suggestBashTarget(command);
	const rk = `canvas:exec:${target}`;
	if (allowedKeys.has(rk)) return { decision: "allow" };
	if (effect === "ask") {
		return {
			decision: "ask",
			remember: `canvas commands matching ${target}`,
			rememberKey: rk,
			persist: { action: "canvas:exec", target, label: target },
		};
	}
	if ((mode === "auto" || mode === "safe") && readOnly) {
		return { decision: "allow" };
	}
	return {
		decision: "ask",
		remember: `canvas commands matching ${target}`,
		rememberKey: rk,
		persist: { action: "canvas:exec", target, label: target },
	};
}

/** Pure policy evaluator for `pine.fs` filesystem operations (`canvas:fs`). */
export function evaluateCanvasFs(o: {
	mode: Mode;
	rules: readonly PermissionRule[];
	op: CanvasHostFsRequest["op"];
	absPath: string;
	insideWorkspace: boolean;
	checkPathReason?: string;
	protectedPath?: boolean;
	allowedKeys: ReadonlySet<string>;
}): CanvasPolicyVerdict {
	const { mode, rules, op, absPath, insideWorkspace, checkPathReason, allowedKeys } = o;
	const isWrite = op === "write" || op === "mkdir" || op === "remove";
	const coord = `${isWrite ? "write" : "read"}:${absPath}`;

	if (mode === "bypass") return { decision: "allow" };
	if (checkPathReason) return { decision: "deny", reason: checkPathReason };
	const isProtected = o.protectedPath ?? isProtectedPath(absPath);

	const effect = matchPermission(rules, "canvas:fs", coord);
	if (effect === "deny") {
		return { decision: "deny", reason: `Blocked by permission rule: canvas:fs denies ${coord}.` };
	}
	if (mode === "plan") {
		if (isWrite) return { decision: "deny", reason: `Plan mode refuses Canvas filesystem ${op}.` };
		if (effect === "ask") {
			const rk = `canvas:fs:${coord}`;
			if (allowedKeys.has(rk)) return { decision: "allow" };
			return {
				decision: "ask",
				remember: `reading ${absPath}`,
				rememberKey: rk,
				persist: { action: "canvas:fs", target: coord, label: `${path.basename(absPath) || absPath}` },
			};
		}
		return insideWorkspace || effect === "allow"
			? { decision: "allow" }
			: { decision: "deny", reason: `Plan mode refuses reading outside the workspace (${absPath}).` };
	}
	if (isWrite && isProtected) {
		const rk = `canvas:fs:critical:${absPath}`;
		if (allowedKeys.has(rk)) return { decision: "allow" };
		return {
			decision: "ask",
			critical: true,
			reason: `${absPath} is a protected startup/credential path`,
			remember: `writing protected path ${path.basename(absPath)}`,
			rememberKey: rk,
		};
	}
	if (effect === "allow") return { decision: "allow" };
	const rk = `canvas:fs:${coord}`;
	if (allowedKeys.has(rk)) return { decision: "allow" };
	if (effect === "ask") {
		return {
			decision: "ask",
			remember: `${isWrite ? "writing" : "reading"} ${absPath}`,
			rememberKey: rk,
			persist: { action: "canvas:fs", target: coord, label: `${isWrite ? "write" : "read"} ${path.basename(absPath) || absPath}` },
		};
	}
	if (mode === "auto") return { decision: "allow" };
	if (mode === "safe" && insideWorkspace) return { decision: "allow" };
	return {
		decision: "ask",
		remember: `${isWrite ? "writing" : "reading"} ${absPath}`,
		rememberKey: rk,
		persist: { action: "canvas:fs", target: coord, label: `${isWrite ? "write" : "read"} ${path.basename(absPath) || absPath}` },
	};
}

export interface CanvasHostContext {
	cfg: PineConfig;
	agent: AgentConfig;
	session: string;
	perm: string;
	canvasId: string;
	canvasTitle: string;
	mode: Mode;
	roots: Roots;
	cwd: string;
	rules: readonly PermissionRule[];
	allowed: ReadonlySet<string>;
	remember(key: string): void;
	persistRule(rule: PermissionRule): void;
	requestApproval(req: Omit<ApprovalRequest, "id" | "expires">, signal?: AbortSignal): Promise<ApprovalDecision>;
	sandboxed: boolean;
	signal?: AbortSignal;
}

async function enforceVerdict(
	ctx: CanvasHostContext,
	verdict: CanvasPolicyVerdict,
	prompt: {
		tool: string;
		headline: string;
		summary: string;
		why: string;
		facts: Array<{ label: string; value: string; mono?: boolean }>;
	},
): Promise<void> {
	if (verdict.decision === "allow") return;
	if (verdict.decision === "deny") {
		throw new Error(verdict.reason || "Action denied by Pine security policy.");
	}
	const decision = await ctx.requestApproval(
		{
			agent: ctx.agent.id,
			task: 0,
			session: ctx.session,
			folder: ctx.cwd,
			title: `Canvas: ${ctx.canvasTitle}`,
			tool: prompt.tool,
			summary: prompt.summary,
			details: { headline: prompt.headline, facts: prompt.facts },
			why: prompt.why,
			...(verdict.remember ? { remember: verdict.remember } : {}),
			...(verdict.persist ? { persist: verdict.persist } : {}),
			...(verdict.critical ? { critical: true } : {}),
		},
		ctx.signal,
	);
	if (!decision.allow) {
		throw new Error(`Not approved (${decision.by}).`);
	}
	if (decision.persist && verdict.persist) {
		ctx.persistRule({ action: verdict.persist.action, target: verdict.persist.target, effect: "allow" });
	}
	if ((decision.always || decision.persist) && verdict.rememberKey) {
		ctx.remember(verdict.rememberKey);
	}
}

function readDotEnv(home: string): Record<string, string> {
	const file = path.join(home, ".env");
	if (!fs.existsSync(file)) return {};
	try {
		return parseEnv(fs.readFileSync(file, "utf8")) as Record<string, string>;
	} catch {
		return {};
	}
}

function clampTimeout(ms?: number): number {
	if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return DEFAULT_TIMEOUT_MS;
	return Math.max(500, Math.min(MAX_TIMEOUT_MS, Math.round(ms)));
}

/** Execute a daemon-proxied `pine.fetch` request with mode/permission gating and sealed `.env` headers. */
export async function runCanvasHostFetch(
	ctx: CanvasHostContext,
	req: CanvasHostFetchRequest,
): Promise<CanvasHostFetchResponse> {
	const rawUrl = String(req.url ?? "").trim();
	const target = httpTarget(rawUrl);
	if (!target) throw new Error("pine.fetch requires a valid http(s) URL.");
	const parsed = new URL(rawUrl.includes("://") ? rawUrl : `http://${rawUrl}`);
	if (parsed.username || parsed.password) throw new Error("URLs with embedded credentials are not allowed.");

	const method = (req.method ? String(req.method) : "GET").trim().toUpperCase();
	if (!/^[A-Z]{2,12}$/.test(method)) throw new Error(`Invalid HTTP method "${method}".`);

	const netVerdict = evaluateCanvasNet({
		mode: ctx.mode,
		rules: ctx.rules,
		target,
		method,
		controlPort: ctx.cfg.http?.port,
		allowedKeys: ctx.allowed,
	});
	await enforceVerdict(ctx, netVerdict, {
		tool: "canvas:net",
		headline: `Canvas fetch ${target.key}`,
		summary: `Canvas "${ctx.canvasTitle}" wants to send ${method} ${truncate(parsed.href, 260)}`,
		why: target.local
			? `${target.key} is on this computer or your local network.`
			: `Canvas "${ctx.canvasTitle}" wants outbound network access to ${target.key}.`,
		facts: [
			{ label: "Canvas", value: ctx.canvasTitle },
			{ label: "Method", value: method, mono: true },
			{ label: "URL", value: truncate(parsed.href, 260), mono: true },
		],
	});

	const headers: Record<string, string> = {};
	if (req.headers && typeof req.headers === "object") {
		for (const [k, v] of Object.entries(req.headers)) {
			const name = k.trim();
			if (!name || /[\r\n:]/.test(name)) continue;
			headers[name] = String(v ?? "").replace(/[\r\n]+/g, " ");
		}
	}

	if (req.secretHeaders && typeof req.secretHeaders === "object" && Object.keys(req.secretHeaders).length > 0) {
		const envMap = readDotEnv(ctx.cfg.home);
		for (const [headerName, spec] of Object.entries(req.secretHeaders)) {
			const cleanHeader = headerName.trim();
			if (!cleanHeader || /[\r\n:]/.test(cleanHeader)) continue;
			const secretName = String(spec?.secret ?? "").trim();
			const secVerdict = evaluateCanvasSecret({
				mode: ctx.mode,
				rules: ctx.rules,
				secretName,
				targetKey: target.key,
				allowedKeys: ctx.allowed,
			});
			await enforceVerdict(ctx, secVerdict, {
				tool: "canvas:secret",
				headline: `Send .env secret ${secretName} to ${target.key}`,
				summary: `Canvas "${ctx.canvasTitle}" wants Pine to attach .env secret ${secretName} in header "${cleanHeader}" to ${target.key}.`,
				why: `Pine injects the secret server-side so the Canvas script never sees its raw value, only sending it to ${target.key}.`,
				facts: [
					{ label: "Canvas", value: ctx.canvasTitle },
					{ label: "Secret", value: secretName, mono: true },
					{ label: "Header", value: cleanHeader, mono: true },
					{ label: "Host", value: target.key, mono: true },
				],
			});
			const val = envMap[secretName];
			if (!val) throw new Error(`.env secret "${secretName}" is not configured.`);
			headers[cleanHeader] = `${spec.prefix ?? ""}${val}${spec.suffix ?? ""}`;
		}
	}

	const timeoutMs = clampTimeout(req.timeoutMs);
	const allowPrivate = target.local || ctx.mode === "bypass";
	const insecure = Boolean(req.insecureTls) && allowPrivate;
	const dispatcher = insecure
		? new Agent({ connect: { rejectUnauthorized: false }, headersTimeout: timeoutMs, bodyTimeout: timeoutMs })
		: publicOnlyAgent(timeoutMs, allowPrivate);

	const body =
		req.bodyBase64 !== undefined
			? Buffer.from(String(req.bodyBase64), "base64")
			: req.body !== undefined
				? String(req.body)
				: undefined;

	const ac = new AbortController();
	const timer = setTimeout(() => ac.abort(), timeoutMs);
	const onParentAbort = () => ac.abort();
	ctx.signal?.addEventListener("abort", onParentAbort, { once: true });

	try {
		const res = await fetch(parsed.href, {
			method,
			headers,
			...(body !== undefined && method !== "GET" && method !== "HEAD" ? { body } : {}),
			redirect: "manual",
			dispatcher,
			signal: ac.signal,
		});

		const chunks: Buffer[] = [];
		let total = 0;
		if (res.body) {
			for await (const chunk of res.body) {
				const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
				total += buf.length;
				if (total > MAX_FETCH_RESPONSE_BYTES) {
					throw new Error(`pine.fetch response exceeds ${MAX_FETCH_RESPONSE_BYTES} byte limit.`);
				}
				chunks.push(buf);
			}
		}
		const rawBuf = Buffer.concat(chunks);
		const resHeaders: Record<string, string> = {};
		res.headers.forEach((v, k) => {
			if (k.toLowerCase() !== "set-cookie") resHeaders[k] = v;
		});

		const responseType = req.responseType ?? "text";
		const out: CanvasHostFetchResponse = {
			ok: res.ok,
			status: res.status,
			statusText: res.statusText,
			headers: resHeaders,
		};
		if (responseType === "base64") {
			out.base64 = rawBuf.toString("base64");
		} else if (responseType === "json") {
			out.json = rawBuf.length ? JSON.parse(rawBuf.toString("utf8")) : null;
		} else {
			out.text = rawBuf.toString("utf8");
		}
		return out;
	} finally {
		clearTimeout(timer);
		ctx.signal?.removeEventListener("abort", onParentAbort);
		await dispatcher.close().catch(() => {});
	}
}

/** Execute a daemon-gated shell command (`pine.exec`) inside the conversation's mode and sandbox. */
export async function runCanvasHostExec(
	ctx: CanvasHostContext,
	req: CanvasHostExecRequest,
): Promise<CanvasHostExecResponse> {
	const command = String(req.command ?? "");
	const cwd = req.cwd ? realish(path.isAbsolute(tilde(req.cwd)) ? tilde(req.cwd) : path.resolve(ctx.cwd, tilde(req.cwd))) : ctx.cwd;
	const variant: SandboxVariant = ctx.mode === "bypass" ? "bypass" : unsandboxed(ctx.mode === "plan" ? "auto" : ctx.mode) ? "open" : "normal";
	const boxed = ctx.sandboxed && variant === "normal";

	if (ctx.mode !== "bypass") {
		const cwdErr = checkPath(ctx.roots, "read", cwd, ctx.cwd, variant);
		if (cwdErr) throw new Error(cwdErr);
	}
	if (!boxed && ctx.mode === "safe" && !ctx.sandboxed) {
		throw new Error("Safe mode requires an OS sandbox for shell execution, and this machine has none.");
	}

	const pineOwnReason =
		ctx.mode === "bypass"
			? undefined
			: pineOwn(command, {
					home: ctx.cfg.home,
					own: ctx.roots.write,
					ownRead: ctx.roots.read,
					code: PINE_ROOT,
					cwd,
					ownerHome: os.homedir(),
					port: ctx.cfg.http?.port,
					received: ctx.roots.sources,
					acpRead: ctx.roots.acpRead,
					downloads: ctx.roots.downloads,
				});

	const verdict = evaluateCanvasExec({
		mode: ctx.mode,
		rules: ctx.rules,
		command,
		cwd,
		pineOwnReason,
		allowedKeys: ctx.allowed,
	});
	await enforceVerdict(ctx, verdict, {
		tool: "canvas:exec",
		headline: verdict.critical ? "Critical command from Canvas" : "Run command from Canvas",
		summary: `Canvas "${ctx.canvasTitle}" wants to run:\n${truncate(command, 300)}`,
		why: verdict.critical
			? `Hard Red Line: ${verdict.reason}.`
			: `Canvas "${ctx.canvasTitle}" wants to execute a command in ${cwd}.`,
		facts: [
			{ label: "Canvas", value: ctx.canvasTitle },
			{ label: "Command", value: truncate(command, 260), mono: true },
			{ label: "Folder", value: cwd, mono: true },
		],
	});

	const timeoutMs = clampTimeout(req.timeoutMs);
	const jail = boxed ? sandboxArgv(ctx.cfg, ctx.agent, ctx.roots, "normal", ctx.agent.sandbox.network) : [];
	const shell = process.platform === "win32" ? [process.env.COMSPEC || "cmd.exe", "/d", "/s", "/c", command] : ["/bin/sh", "-c", command];
	const argv = [...jail, ...shell];

	const extraEnv: Record<string, string> = {};
	if (req.env && typeof req.env === "object") {
		for (const [k, v] of Object.entries(req.env)) {
			if (ENV_NAME_RE.test(k)) extraEnv[k] = String(v ?? "");
		}
	}
	const env = shellEnv(ctx.agent, ctx.roots, extraEnv, !boxed);

	return new Promise<CanvasHostExecResponse>((resolve, reject) => {
		if (ctx.signal?.aborted) {
			return resolve({ code: null, stdout: "", stderr: "aborted", truncated: false, timedOut: false });
		}
		const child = spawn(argv[0], argv.slice(1), { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
		const outChunks: Buffer[] = [];
		const errChunks: Buffer[] = [];
		let total = 0;
		let truncated = false;
		let timedOut = false;

		const append = (list: Buffer[], chunk: Buffer) => {
			if (truncated) return;
			if (total + chunk.length > MAX_EXEC_OUTPUT_BYTES) {
				truncated = true;
				const remain = MAX_EXEC_OUTPUT_BYTES - total;
				if (remain > 0) list.push(chunk.subarray(0, remain));
				child.kill("SIGKILL");
			} else {
				list.push(chunk);
				total += chunk.length;
			}
		};
		child.stdout.on("data", (d: Buffer) => append(outChunks, d));
		child.stderr.on("data", (d: Buffer) => append(errChunks, d));

		const onTimeout = () => {
			timedOut = true;
			child.kill("SIGKILL");
		};
		const onAbort = () => child.kill("SIGKILL");
		const timer = setTimeout(onTimeout, timeoutMs);
		ctx.signal?.addEventListener("abort", onAbort, { once: true });
		const cleanup = () => {
			clearTimeout(timer);
			ctx.signal?.removeEventListener("abort", onAbort);
		};
		child.on("error", (e) => {
			cleanup();
			reject(e);
		});
		child.once("close", (code) => {
			cleanup();
			resolve({
				code,
				stdout: Buffer.concat(outChunks).toString("utf8"),
				stderr: Buffer.concat(errChunks).toString("utf8"),
				truncated,
				timedOut,
			});
		});
		child.stdin.on("error", () => {});
		child.stdin.end(req.stdin ?? "");
	});
}

function resolveFsPath(rawPath: string | undefined, cwd: string): string {
	const raw = String(rawPath ?? ".").trim();
	if (!raw || raw.includes("\0")) throw new Error("Invalid path.");
	const expanded = tilde(raw);
	return realish(path.isAbsolute(expanded) ? expanded : path.resolve(cwd, expanded));
}

/** Execute a daemon-gated filesystem operation (`pine.fs`) respecting mode, sandbox, and Hard Red Lines. */
export async function runCanvasHostFs(
	ctx: CanvasHostContext,
	req: CanvasHostFsRequest,
): Promise<CanvasHostFsResponse> {
	const absPath = resolveFsPath("path" in req ? req.path : ".", ctx.cwd);
	const isWrite = req.op === "write" || req.op === "mkdir" || req.op === "remove";
	const variant: SandboxVariant = ctx.mode === "bypass" ? "bypass" : unsandboxed(ctx.mode === "plan" ? "auto" : ctx.mode) ? "open" : "normal";
	const boxed = ctx.sandboxed && variant === "normal";

	const insideWorkspace =
		isInside(realish(ctx.cwd), absPath) ||
		ctx.roots.write.some((r) => isInside(realish(r), absPath)) ||
		(!isWrite && ctx.roots.read.some((r) => isInside(realish(r), absPath)));

	const checkPathReason =
		ctx.mode === "bypass"
			? undefined
			: checkPath(ctx.roots, isWrite ? "write" : "read", absPath, ctx.cwd, variant);

	const verdict = evaluateCanvasFs({
		mode: ctx.mode,
		rules: ctx.rules,
		op: req.op,
		absPath,
		insideWorkspace,
		checkPathReason,
		allowedKeys: ctx.allowed,
	});
	await enforceVerdict(ctx, verdict, {
		tool: "canvas:fs",
		headline: verdict.critical ? `Protected file ${req.op} from Canvas` : `Canvas file ${req.op}`,
		summary: `Canvas "${ctx.canvasTitle}" wants to ${req.op} ${absPath}`,
		why: verdict.critical
			? `Hard Red Line: ${verdict.reason}.`
			: `Canvas "${ctx.canvasTitle}" wants to ${req.op} ${absPath}.`,
		facts: [
			{ label: "Canvas", value: ctx.canvasTitle },
			{ label: "Operation", value: req.op, mono: true },
			{ label: "Path", value: absPath, mono: true },
		],
	});

	if (boxed) {
		// In sandboxed modes (`safe`/`manual`), all file I/O runs inside the OS sandbox (Rule 2).
		const sfs = {
			cwd: ctx.cwd,
			prefix: () => sandboxArgv(ctx.cfg, ctx.agent, ctx.roots, "normal", false),
			env: () => shellEnv(ctx.agent, ctx.roots, {}, false),
		};
		if (req.op === "read") {
			const maxBytes = Math.min(MAX_FS_BYTES, Math.max(1, req.maxBytes ?? MAX_FS_BYTES));
			const res = await sandboxExec(sfs, ["/bin/cat", "--", absPath], { maxBytes: maxBytes + 1, signal: ctx.signal });
			if (res.truncated || res.stdout.length > maxBytes) throw new Error(`File exceeds ${maxBytes} byte limit.`);
			if (res.code !== 0) throw new Error(res.stderr.trim() || `Cannot read ${absPath}`);
			const encoding = req.encoding === "base64" ? "base64" : "utf8";
			return { op: "read", content: res.stdout.toString(encoding), encoding, bytes: res.stdout.length };
		}
		if (req.op === "write") {
			const buf = Buffer.from(req.content ?? "", req.encoding === "base64" ? "base64" : "utf8");
			if (buf.length > MAX_FS_BYTES) throw new Error(`Content exceeds ${MAX_FS_BYTES} byte limit.`);
			const res = await sandboxExec(
				sfs,
				["/bin/sh", "-c", 'mkdir -p "$(dirname "$1")" && cat > "$1"', "sh", absPath],
				{ stdin: buf, signal: ctx.signal },
			);
			if (res.code !== 0) throw new Error(res.stderr.trim() || `Cannot write ${absPath}`);
			return { op: "write", bytes: buf.length };
		}
		if (req.op === "mkdir") {
			const res = await sandboxExec(sfs, ["/bin/mkdir", "-p", "--", absPath], { signal: ctx.signal });
			if (res.code !== 0) throw new Error(res.stderr.trim() || `Cannot create directory ${absPath}`);
			return { op: "mkdir", ok: true };
		}
		if (req.op === "remove") {
			const args = req.recursive ? ["/bin/rm", "-rf", "--", absPath] : ["/bin/rm", "-f", "--", absPath];
			const res = await sandboxExec(sfs, args, { signal: ctx.signal });
			if (res.code !== 0) throw new Error(res.stderr.trim() || `Cannot remove ${absPath}`);
			return { op: "remove", ok: true };
		}
		if (req.op === "list" || req.op === "stat") {
			const script =
				req.op === "list"
					? `const fs=require("node:fs"),p=process.argv[1];console.log(JSON.stringify(fs.readdirSync(p,{withFileTypes:true}).map(e=>{let st;try{st=fs.statSync(p+"/"+e.name)}catch{}return{name:e.name,kind:e.isDirectory()?"dir":e.isFile()?"file":"other",size:st?st.size:0,mtimeMs:st?st.mtimeMs:0}})));`
					: `const fs=require("node:fs"),p=process.argv[1];try{const st=fs.statSync(p);console.log(JSON.stringify({exists:true,kind:st.isDirectory()?"dir":st.isFile()?"file":"other",size:st.size,mtimeMs:st.mtimeMs}))}catch{console.log(JSON.stringify({exists:false}))}`;
			const res = await sandboxExec(sfs, [process.execPath, "-e", script, absPath], { maxBytes: 4 * 1024 * 1024, signal: ctx.signal });
			if (res.code !== 0) throw new Error(res.stderr.trim() || `Cannot ${req.op} ${absPath}`);
			const parsed = JSON.parse(res.stdout.toString("utf8"));
			return req.op === "list" ? { op: "list", entries: parsed as CanvasHostFsEntry[] } : { op: "stat", ...parsed };
		}
	}

	// Unsandboxed (`auto` / `bypass`) direct bounded FS calls.
	if (req.op === "read") {
		const maxBytes = Math.min(MAX_FS_BYTES, Math.max(1, req.maxBytes ?? MAX_FS_BYTES));
		const st = await fsp.stat(absPath);
		if (!st.isFile()) throw new Error(`${absPath} is not a regular file.`);
		if (st.size > maxBytes) throw new Error(`File exceeds ${maxBytes} byte limit.`);
		const buf = await fsp.readFile(absPath);
		const encoding = req.encoding === "base64" ? "base64" : "utf8";
		return { op: "read", content: buf.toString(encoding), encoding, bytes: buf.length };
	}
	if (req.op === "write") {
		const buf = Buffer.from(req.content ?? "", req.encoding === "base64" ? "base64" : "utf8");
		if (buf.length > MAX_FS_BYTES) throw new Error(`Content exceeds ${MAX_FS_BYTES} byte limit.`);
		await fsp.mkdir(path.dirname(absPath), { recursive: true });
		await fsp.writeFile(absPath, buf);
		return { op: "write", bytes: buf.length };
	}
	if (req.op === "list") {
		const dirents = await fsp.readdir(absPath, { withFileTypes: true });
		const entries: CanvasHostFsEntry[] = [];
		for (const d of dirents.slice(0, 2000)) {
			let size = 0;
			let mtimeMs = 0;
			try {
				const st = await fsp.stat(path.join(absPath, d.name));
				size = st.size;
				mtimeMs = st.mtimeMs;
			} catch {}
			entries.push({
				name: d.name,
				kind: d.isDirectory() ? "dir" : d.isFile() ? "file" : "other",
				size,
				mtimeMs,
			});
		}
		return { op: "list", entries };
	}
	if (req.op === "stat") {
		try {
			const st = await fsp.stat(absPath);
			return {
				op: "stat",
				exists: true,
				kind: st.isDirectory() ? "dir" : st.isFile() ? "file" : "other",
				size: st.size,
				mtimeMs: st.mtimeMs,
			};
		} catch {
			return { op: "stat", exists: false };
		}
	}
	if (req.op === "mkdir") {
		await fsp.mkdir(absPath, { recursive: true });
		return { op: "mkdir", ok: true };
	}
	if (req.op === "remove") {
		await fsp.rm(absPath, { recursive: Boolean(req.recursive), force: false });
		return { op: "remove", ok: true };
	}
	throw new Error("Unsupported filesystem operation.");
}
