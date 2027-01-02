import crypto from "node:crypto";
import path from "node:path";
import { latestSessionJsonl, sessionEntriesToAtif, sessionFileToAtif, writeAtifFile } from "./atif.ts";
import { loadConfig, mainAgentId, MODES, type Mode, type PineConfig } from "./config.ts";
import { startPine } from "./pine.ts";
import { pineVersion } from "./service.ts";
import type { TaskMeta, TaskResult } from "./types.ts";

export interface HeadlessRunOptions {
	home?: string;
	config?: PineConfig;
	prompt: string;
	agent?: string;
	session?: string;
	cwd?: string;
	model?: string;
	thinking?: string;
	mode?: Mode;
	trajectory?: string;
	seedMcp?: boolean;
	signal?: AbortSignal;
}

export interface HeadlessRunResult {
	status: TaskResult["status"] | "interrupted";
	text: string;
	error?: string;
	stats?: TaskMeta["stats"];
	session: string;
	trajectory?: string;
	exitCode: number;
}

/**
 * Run a single headless agent prompt in-process without starting an HTTP control server,
 * optionally writing an ATIF-v1.6 trajectory file incrementally and on completion/abort.
 */
export async function runHeadless(opts: HeadlessRunOptions): Promise<HeadlessRunResult> {
	const base = opts.config ?? loadConfig(opts.home);
	const agentId = opts.agent?.trim() || mainAgentId(base);
	const origAgent = base.agents[agentId];
	if (!origAgent) throw new Error(`unknown agent "${agentId}"`);
	if (opts.mode && !MODES.includes(opts.mode)) {
		throw new Error(`mode must be one of ${MODES.join(", ")}`);
	}

	const cwd = path.resolve(opts.cwd ?? process.cwd());
	const session = opts.session?.trim() || `run-${crypto.randomUUID().slice(0, 8)}`;

	// Clone only the top-level config and target agent so in-memory overrides do not mutate caller state.
	// Keep the agent's own workspace separate from `--cwd` so workspace files (e.g. MEMORY.md)
	// never pollute an opened project directory; open `cwd` as the session's folder below instead.
	const agentCfg = {
		...origAgent,
		// Match AgentManager.setMode: "plan" preserves the underlying level; any other mode sets both level and modeSet.
		...(opts.mode
			? opts.mode === "plan"
				? { mode: opts.mode }
				: { mode: opts.mode, level: opts.mode, modeSet: true }
			: {}),
		...(opts.model ? { model: opts.model } : {}),
		...(opts.thinking ? { thinking: opts.thinking } : {}),
		// Headless runs have no interactive UI (http: false), so any unapproved gate must fail fast instead of hanging.
		unattendedApproval: "deny" as const,
	};
	const cfg: PineConfig = {
		...base,
		security: {
			...base.security,
			unattendedApproval: "deny",
		},
		defaults: {
			...base.defaults,
			introduce: false,
			replySuggestions: false,
			chatTitles: false,
			...(opts.model ? { model: opts.model } : {}),
		},
		agents: {
			...base.agents,
			[agentId]: agentCfg,
		},
	};

	const pine = await startPine({ config: cfg, http: false, seedMcp: opts.seedMcp ?? false });
	const sessionDir = path.join(agentCfg.dir, "sessions", session);
	const trajectoryPath = opts.trajectory ? path.resolve(opts.trajectory) : undefined;
	const version = pineVersion();
	const effectiveModel = opts.model ?? agentCfg.model ?? cfg.defaults.model;
	const effectiveThinking = opts.thinking ?? agentCfg.thinking;

	const flushTrajectory = () => {
		if (!trajectoryPath) return;
		const jsonl = latestSessionJsonl(sessionDir);
		const atif = jsonl
			? sessionFileToAtif(jsonl, {
					version,
					sessionId: session,
					defaultModel: effectiveModel,
					reasoningEffort: effectiveThinking,
					fallbackPrompt: opts.prompt,
				})
			: sessionEntriesToAtif([], {
					version,
					sessionId: session,
					defaultModel: effectiveModel,
					reasoningEffort: effectiveThinking,
					fallbackPrompt: opts.prompt,
				});
		writeAtifFile(trajectoryPath, atif);
	};

	const unsubs: Array<() => void> = [];
	if (trajectoryPath) {
		unsubs.push(
			pine.bus.subscribe(`agent/${agentId}/message`, (e) => {
				if ((e.payload as any)?.session === session) {
					try {
						flushTrajectory();
					} catch {}
				}
			}),
		);
		unsubs.push(
			pine.bus.subscribe(`agent/${agentId}/tool`, (e) => {
				const p = e.payload as any;
				if (p?.session === session && p?.phase === "end") {
					try {
						flushTrajectory();
					} catch {}
				}
			}),
		);
	}

	let activeTaskId: number | undefined;
	let interrupted = false;
	const onAbort = () => {
		interrupted = true;
		if (activeTaskId !== undefined) pine.agents.cancel(activeTaskId);
	};
	if (opts.signal) {
		if (opts.signal.aborted) onAbort();
		else opts.signal.addEventListener("abort", onAbort, { once: true });
	}

	try {
		if (interrupted) {
			flushTrajectory();
			return { status: "interrupted", text: "", session, ...(trajectoryPath ? { trajectory: trajectoryPath } : {}), exitCode: 143 };
		}
		if (path.resolve(cwd) !== path.resolve(origAgent.workspace)) {
			await pine.agents.setFolder(agentId, session, cwd);
		}
		const task = pine.agents.submit({
			agent: agentId,
			session,
			prompt: opts.prompt,
			folder: cwd,
			trust: "owner",
			unattended: true,
			headless: true,
			...(opts.model ? { model: opts.model } : {}),
			...(opts.thinking ? { thinking: opts.thinking } : {}),
		});
		activeTaskId = task.id;
		const res = await pine.agents.wait(task.id);
		const stored = pine.tasks.get(task.id);
		flushTrajectory();
		const status = interrupted ? "interrupted" : res.status;
		const exitCode = interrupted ? 143 : res.status === "done" ? 0 : 1;
		return {
			status,
			text: res.text,
			...(res.error ? { error: res.error } : {}),
			...(stored?.meta.stats ? { stats: stored.meta.stats } : {}),
			session,
			...(trajectoryPath ? { trajectory: trajectoryPath } : {}),
			exitCode,
		};
	} finally {
		if (opts.signal) opts.signal.removeEventListener("abort", onAbort);
		for (const u of unsubs) u();
		try {
			flushTrajectory();
		} catch {}
		await pine.stop();
	}
}
