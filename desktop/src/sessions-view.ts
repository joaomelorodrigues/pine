// Pure data shaping for the built-in "sessions" View: combines live world state, conversations,
// work lists (todos/boards/goals/swarms), open tabs, and lightweight per-session snapshots into
// scannable session cards with rich previews and segmented completion bars. No React, no DOM.
import type { DesignScope, DesignTouch } from "../../src/design.ts";
import type { ToolEditDiff } from "../../src/memory-diff.ts";
import { agentName } from "./agent-names.ts";
import { dedentDiffHunks, parseDiffLines } from "./lib/diff-lines.ts";
import type { BrowserState, ComputerState, Conversation, GoalInfo, SessionSurfaceFacts, SwarmInfo, Todo, TranscriptEntry } from "./api.ts";
import type { Tab } from "./model.ts";
import { baseName, oneLine, short, stripMarkdown } from "./text.ts";
import { type BoardRow, ENDED, type Job, type World } from "./view-world.ts";

export type SessionFilter = "all" | "active" | "needs" | "done";
export type SessionCardCategory = "active" | "needs" | "done";
export type SessionSegmentTone = "done" | "active" | "warn" | "bad" | "empty";
export type SessionStatusTone = "default" | "info" | "warn" | "bad" | "good";

export interface DiffPreviewLine {
	op: "+" | "-" | " ";
	text: string;
}

export interface TerminalPreviewLine {
	tone: "ok" | "fail" | "warn" | "dim" | "plain";
	text: string;
}

export interface ActivityPreviewItem {
	tool: string;
	subject?: string;
	status: "run" | "ok" | "fail";
}

export interface SessionSurface {
	kind: "share" | "browser" | "terminal" | "design" | "canvas" | "computer" | "swarm" | "outside";
	/** Crisp short chip label shown in the preview's top-right overlay. */
	label: string;
	/** Detailed tooltip explanation shown on hover. */
	title?: string;
	active?: boolean;
	count?: number;
}

export type SessionPreview =
	| { kind: "browser"; url?: string; title?: string; own?: boolean; hasFrame?: boolean; hostLabel?: string }
	| { kind: "computer"; app: string; window?: string; hasFrame?: boolean; pointer?: { x: number; y: number } }
	| { kind: "design"; workspace: string; scope?: DesignScope; file?: string; title: string; frameKind?: "html" | "image"; version?: number }
	| { kind: "diff"; file: string; added: number; removed: number; lines: DiffPreviewLine[] }
	| { kind: "terminal"; command: string; lines: TerminalPreviewLine[]; failed?: boolean; testSummary?: string }
	| { kind: "activity"; items: ActivityPreviewItem[] }
	| { kind: "chat"; text: string; footer?: string; live?: boolean };

export interface SessionCardData {
	key: string;
	agent: string;
	session: string;
	title: string;
	agentColor: string;
	agentInitials?: string;
	agentMain?: boolean;
	category: SessionCardCategory;
	statusText: string;
	statusTone: SessionStatusTone;
	/** Elapsed duration of the active/latest turn in ms, when known. */
	elapsedMs?: number;
	/** Start timestamp (page clock ms) of active turn, for live ticking. */
	startedAt?: number;
	/** Most recent activity timestamp (epoch ms). */
	lastAt: number;
	running: boolean;
	checking: boolean;
	needsApproval: boolean;
	needsQuestion: boolean;
	failed: boolean;
	outside: boolean;
	worktreeBranch?: string;
	folder?: string;
	jobId?: number;
	boardId?: number;
	subagents: number;
	swarm?: { status: string; round: number; until: number; checking: boolean };
	goal?: { status: string; round: number; until: number };
	segments: SessionSegmentTone[];
	badge?: { label: string; tone?: SessionStatusTone };
	preview: SessionPreview;
	/** Active or attached surfaces in this session (live share, browser, terminal, design, canvas, worktree, ...). */
	surfaces?: SessionSurface[];
	steps?: readonly Todo[];
	lastTool?: { name: string; subject?: string };
	ask?: { id: string; summary: string };
	/** Hints for the live snapshot fetcher so it only polls active/relevant surfaces. */
	hints: {
		wantsBrowser: boolean;
		wantsComputer: boolean;
		taskId?: number;
		taskStamp?: string;
	};
}

export interface SessionSnapshot {
	taskId?: number;
	stamp?: string;
	entries?: TranscriptEntry[];
	designTouches?: DesignTouch[];
	browser?: BrowserState;
	computer?: ComputerState;
	excerpt?: string;
}

export interface SessionsStats {
	all: number;
	active: number;
	checking: number;
	needs: number;
	done: number;
	finishedToday: number;
}

const BROWSER_TOOL = /(^|__|_)browser_/;
const COMPUTER_TOOL = /(^|__|_)app_|^computer$/;
const EDIT_TOOL = /^(edit|write|mcp_pine_edit|mcp_pine_write)$/;
const BASH_TOOL = /^(bash|mcp_pine_bash)$/;
const DESIGN_TOOL = /^(design|mcp_pine_design)$/;
const CANVAS_TOOL = /(^|__|_)canvas(_|$)/;
const MAX_SEGMENTS = 8;

/** Crisp tabular elapsed formatting: `0:04`, `4:15`, `1h 12m`. */
export function formatElapsed(ms: number): string {
	const clamped = Math.max(0, Math.floor(ms / 1000));
	if (clamped >= 3600) {
		const h = Math.floor(clamped / 3600);
		const m = Math.floor((clamped % 3600) / 60);
		return m ? `${h}h ${m}m` : `${h}h`;
	}
	const m = Math.floor(clamped / 60);
	const s = clamped % 60;
	return `${m}:${String(s).padStart(2, "0")}`;
}

/** Extracts up to `maxLines` clean `+` / `-` / context lines from a `ToolEditDiff`. */
export function parseDiffPreview(diff: ToolEditDiff, file?: string, maxLines = 6): Extract<SessionPreview, { kind: "diff" }> {
	const parsed = parseDiffLines(dedentDiffHunks(diff.diff), { focusChanges: true });
	const lines: DiffPreviewLine[] = [];
	for (const line of parsed) {
		if (line.kind === "hunk" || line.kind === "file" || line.kind === "meta") continue;
		const op = line.kind === "added" ? "+" : line.kind === "removed" ? "-" : " ";
		if (!line.text.trim() && lines.length === 0) continue;
		const text = line.clippedStart ? `…${line.text}` : line.text;
		lines.push({ op, text: text.slice(0, 72) });
		if (lines.length >= maxLines) break;
	}
	return {
		kind: "diff",
		file: shortPath(file),
		added: diff.added,
		removed: diff.removed,
		lines,
	};
}

/** Keeps the last two path segments so filenames stay recognizable inside a compact card. */
export function shortPath(p?: string): string {
	if (!p) return "file";
	const clean = p.replace(/\\/g, "/").replace(/^\/+/, "");
	const parts = clean.split("/").filter(Boolean);
	if (parts.length <= 2) return parts.join("/") || clean;
	return parts.slice(-2).join("/");
}

/** Parses a shell command and its tail output into compact color-coded terminal lines + optional test summary. */
export function parseTerminalPreview(command: string, output?: string, failed = false, maxLines = 5): Extract<SessionPreview, { kind: "terminal" }> {
	const cmd = short(oneLine(command || "shell"), 52);
	const raw = (output ?? "")
		.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
		.split("\n")
		.map((l) => l.trimEnd())
		.filter((l) => l.trim().length > 0);

	// Detect test progress / pass-fail summaries from common test runners (node:test, vitest, jest, pytest, cargo).
	let passed = 0;
	let failCount = 0;
	let total: number | undefined;
	for (const line of raw) {
		const mRatio = /(\d+)\s+(?:of|\/)\s+(\d+)\s+(?:tests?|passing|passed)/i.exec(line);
		if (mRatio) {
			passed = Number(mRatio[1]);
			total = Number(mRatio[2]);
		}
		const mPass = /\bpass(?:ed|ing)?\s*[:=]?\s*(\d+)|\b(\d+)\s+pass(?:ed|ing)\b/i.exec(line);
		if (mPass) passed = Math.max(passed, Number(mPass[1] ?? mPass[2]));
		const mFail = /\bfail(?:ed|ing|ures?)?\s*[:=]?\s*(\d+)|\b(\d+)\s+fail(?:ed|ing)\b/i.exec(line);
		if (mFail) failCount = Math.max(failCount, Number(mFail[1] ?? mFail[2]));
		if (/^\s*(?:✓|✔|PASS\b|ok \d+)/.test(line)) passed = Math.max(passed, 1);
		if (/^\s*(?:✗|✘|×|FAIL\b|not ok \d+)/.test(line)) failCount = Math.max(failCount, 1);
	}

	let testSummary: string | undefined;
	if (failed || failCount > 0) testSummary = failCount > 1 ? `${failCount} failures` : "Found a failure";
	else if (total && total > 0) testSummary = `${Math.min(passed, total)} of ${total} tests`;
	else if (passed > 0 && /\b(test|vitest|jest|pytest|spec|check)\b/i.test(cmd)) testSummary = `${passed} ${passed === 1 ? "test" : "tests"} passing`;

	// Pick the most informative lines: prefer failure/pass lines near the tail.
	const tail = raw.slice(-maxLines);
	const lines: TerminalPreviewLine[] = tail.map((l) => {
		const trimmed = l.trim();
		const text = short(trimmed, 56);
		if (/^(?:✗|✘|×|FAIL\b|not ok\b|Error:|AssertionError|got\s)/i.test(trimmed)) return { tone: "fail", text };
		if (/^(?:✓|✔|PASS\b|ok \d+)/.test(trimmed)) return { tone: "ok", text };
		if (/^(?:⚠|warn|waiting|paused)/i.test(trimmed)) return { tone: "warn", text };
		if (/^(?:expected\s|at\s|\d+\s+of\s+\d+|copying|branch\s)/i.test(trimmed)) return { tone: "dim", text };
		return { tone: "plain", text };
	});

	if (!lines.length && /\bgit\s+worktree\b/i.test(cmd)) {
		lines.push({ tone: "dim", text: "preparing worktree…" });
	}

	return { kind: "terminal", command: cmd, lines, failed: failed || failCount > 0, testSummary };
}

function hostOf(url?: string): string | undefined {
	if (!url) return undefined;
	try {
		const u = new URL(url);
		return u.port ? `${u.hostname}:${u.port}` : u.hostname;
	} catch {
		return short(url, 32);
	}
}

/** Buckets an arbitrary list of segment tones down to at most `max` segments while preserving status visibility. */
function bucketSegments(raw: SessionSegmentTone[], max = MAX_SEGMENTS): SessionSegmentTone[] {
	if (raw.length <= max) return raw;
	const out: SessionSegmentTone[] = [];
	for (let i = 0; i < max; i++) {
		const start = Math.floor((i * raw.length) / max);
		const end = Math.max(start + 1, Math.floor(((i + 1) * raw.length) / max));
		const slice = raw.slice(start, end);
		// Prioritize issues, then active, then done, then empty.
		if (slice.includes("bad")) out.push("bad");
		else if (slice.includes("warn")) out.push("warn");
		else if (slice.includes("active")) out.push("active");
		else if (slice.every((s) => s === "done")) out.push("done");
		else if (slice.includes("done")) out.push("done");
		else out.push("empty");
	}
	return out;
}

/** Derives a 4–8 segment completion bar from boards, todos, goals/swarms, or live tool phase. */
export function deriveSegments(opts: {
	board?: BoardRow;
	todos?: readonly Todo[];
	goal?: { status: string; round: number; until?: number };
	swarm?: { status: string; round: number; until: number; checking: boolean };
	job?: Job;
	running: boolean;
	needsAttention: boolean;
	failed: boolean;
}): SessionSegmentTone[] {
	const { board, todos, goal, swarm, job, running, needsAttention, failed } = opts;

	// 1. Board tasks (swarms / subagent pools).
	if (board) {
		const total = board.counts.done + board.counts.taken + board.counts.blocked + board.counts.failed + board.counts.open;
		if (total > 0) {
			const raw: SessionSegmentTone[] = [
				...Array<SessionSegmentTone>(board.counts.done).fill("done"),
				...Array<SessionSegmentTone>(board.counts.taken).fill("active"),
				...Array<SessionSegmentTone>(board.counts.blocked).fill("warn"),
				...Array<SessionSegmentTone>(board.counts.failed).fill("bad"),
				...Array<SessionSegmentTone>(board.counts.open).fill("empty"),
			];
			return bucketSegments(raw);
		}
	}

	// 2. Todo list (`todo` tool).
	if (todos && todos.length > 0) {
		const raw: SessionSegmentTone[] = todos.map((t) => {
			if (t.status === "done") return "done";
			if (t.status === "in_progress") {
				if (failed) return "bad";
				if (needsAttention) return "warn";
				return running ? "active" : "done";
			}
			return "empty";
		});
		return bucketSegments(raw);
	}

	// 3. Swarm or Goal rounds.
	const rounds = swarm ?? (goal && goal.until ? { status: goal.status, round: goal.round, until: goal.until } : undefined);
	if (rounds && rounds.until > 0) {
		const count = Math.min(MAX_SEGMENTS, Math.max(4, rounds.until));
		const ratio = Math.min(1, rounds.round / rounds.until);
		const filled = Math.round(ratio * count);
		if (rounds.status === "done" || rounds.status === "met") return Array<SessionSegmentTone>(count).fill("done");
		return Array.from({ length: count }, (_, i): SessionSegmentTone => {
			if (i < Math.max(0, filled - 1)) return "done";
			if (i === Math.max(0, filled - 1)) {
				if (failed || rounds.status === "blocked") return "bad";
				if (needsAttention || rounds.status === "waiting" || rounds.status === "paused") return "warn";
				return running ? "active" : "done";
			}
			return "empty";
		});
	}

	// 4. Fallback 6-segment lifecycle bar for ordinary conversations.
	const N = 6;
	if (failed) return ["done", "done", "done", "bad", "empty", "empty"];
	if (needsAttention) return ["done", "done", "done", "done", "warn", "empty"];
	if (!running) {
		if (!job) return Array<SessionSegmentTone>(N).fill("done");
		return job.doing === "done" ? Array<SessionSegmentTone>(N).fill("done") : ["done", "done", "empty", "empty", "empty", "empty"];
	}

	// Running: derive progress from tool steps/count and current phase.
	if (job?.steps && job.steps.total > 0) {
		const count = Math.min(MAX_SEGMENTS, Math.max(4, job.steps.total));
		const doneSegs = Math.min(count - 1, Math.round((job.steps.done / job.steps.total) * count));
		return Array.from({ length: count }, (_, i) => (i < doneSegs ? "done" : i === doneSegs ? "active" : "empty"));
	}
	const tools = job?.tools ?? 0;
	const activeIdx = job?.doing === "writing" ? 5 : tools === 0 ? 0 : tools <= 2 ? 1 : tools <= 5 ? 2 : tools <= 10 ? 3 : 4;
	return Array.from({ length: N }, (_, i) => (i < activeIdx ? "done" : i === activeIdx ? "active" : "empty"));
}

function isFrameTouch(t: DesignTouch): boolean {
	return (t.kind === "created" || t.kind === "updated") && Boolean(t.workspace && t.file) && (t.frameKind === "html" || t.frameKind === "image" || /\.html?$/i.test(t.file ?? ""));
}

function cleanToolName(name: string): string {
	return name.replace(/^mcp_pine_/, "").replace(/^mcp__[^_]+(?:_[^_]+)*?__/, "");
}

/**
 * Picks the live preview for a session strictly by recency within the CURRENT / LATEST turn
 * (never letting an old Design or Browser artifact from an earlier turn hijack active coding/chat).
 * Also collects every active/attached surface indicator (`surfaces`) so you still see at a glance
 * whether the session has browser, terminal/programs, design, canvas, live share, or worktree in use.
 */
function resolvePreview(opts: {
	job?: Job;
	running: boolean;
	tab?: Tab;
	snapshot?: SessionSnapshot;
	fallbackText: string;
	conv?: Conversation;
	daemonSurfaces?: SessionSurfaceFacts;
	isShared: boolean;
	liveShareCount: number;
	programCount: number;
	subagents: number;
	swarm?: { status: string; round: number; until: number; checking: boolean };
	outside: boolean;
}): {
	preview: SessionPreview;
	badge?: SessionCardData["badge"];
	statusHint?: string;
	surfaces: SessionSurface[];
	wantsBrowser: boolean;
	wantsComputer: boolean;
} {
	const { job, running, tab, snapshot, fallbackText, conv, daemonSurfaces, isShared, liveShareCount, programCount, subagents, swarm, outside } = opts;

	// Live parts from the CURRENT turn (for open tabs) or entries from the LATEST task (for fetched snapshots).
	const liveParts = tab?.work?.parts ?? [];
	const entries = snapshot?.entries ?? [];
	const currentTool = running ? (job?.tool ?? "") : "";
	const lastCalls = job?.calls ?? [];

	const currentTurnTools: Array<{ tool: string; subject?: string; status: "run" | "ok" | "fail"; diff?: ToolEditDiff; output?: string }> = [];
	if (liveParts.length > 0) {
		for (const p of liveParts) {
			if (p.p === "tool") {
				currentTurnTools.push({
					tool: p.tool,
					subject: p.subject,
					status: p.status,
					diff: p.diff,
					output: p.output ?? p.preview,
				});
			}
		}
	} else if (entries.length > 0) {
		for (const e of entries) {
			if (e.kind === "tool" && e.tool) {
				currentTurnTools.push({
					tool: e.tool,
					subject: e.subject,
					status: e.ok === false ? "fail" : "ok",
					diff: e.diff,
					output: e.result,
				});
			}
		}
	} else if (lastCalls.length > 0) {
		lastCalls.forEach((c, idx) => {
			const isLatest = idx === lastCalls.length - 1;
			currentTurnTools.push({
				tool: c.tool,
				subject: isLatest && running ? job?.subject : undefined,
				status: c.ms === undefined && isLatest && running ? "run" : c.ok === false ? "fail" : "ok",
			});
		});
	}
	if (running && currentTool && !currentTurnTools.some((t) => t.status === "run" && t.tool === currentTool)) {
		currentTurnTools.push({ tool: currentTool, subject: job?.subject, status: "run" });
	}

	const usedBrowserThisTurn = BROWSER_TOOL.test(currentTool) || currentTurnTools.some((t) => BROWSER_TOOL.test(t.tool));
	const usedComputerThisTurn = COMPUTER_TOOL.test(currentTool) || Boolean(tab?.computerUse) || currentTurnTools.some((t) => COMPUTER_TOOL.test(t.tool));
	const usedBashThisTurn = BASH_TOOL.test(currentTool) || currentTurnTools.some((t) => BASH_TOOL.test(t.tool));
	const usedCanvasThisTurn = CANVAS_TOOL.test(currentTool) || currentTurnTools.some((t) => CANVAS_TOOL.test(t.tool));

	// Design touches scoped strictly to the CURRENT / LATEST task (never older turns).
	const currentTaskTouches: DesignTouch[] = [];
	if (tab && job?.id !== undefined) {
		const list = tab.designTouchesByTask.get(job.id);
		if (list?.length) currentTaskTouches.push(...list);
	}
	if (!currentTaskTouches.length && snapshot?.designTouches?.length) {
		currentTaskTouches.push(...snapshot.designTouches);
	}
	const currentTurnDesign = [...currentTaskTouches].filter(isFrameTouch).sort((a, b) => b.at - a.at)[0];

	// Session-wide surface presence (merged from live turn + open tab + daemon `/work` surfaces — never hijacking the stage).
	const hasAnyDesign = Boolean(
		currentTurnDesign ||
			daemonSurfaces?.design ||
			tab?.design?.open ||
			tab?.design?.workspace ||
			(tab && tab.designTouchesByTask.size > 0) ||
			(tab && tab.items.some((it) => it.t === "answer" && Boolean(it.designTouches?.length))),
	);
	const designActive = Boolean(DESIGN_TOOL.test(currentTool) || currentTurnDesign || tab?.design?.open || daemonSurfaces?.designOpen);

	const canvasCount = Math.max(tab?.canvas?.items?.length ?? 0, daemonSurfaces?.canvas ?? 0);
	const hasAnyCanvas = Boolean(usedCanvasThisTurn || canvasCount > 0);
	const canvasActive = Boolean(CANVAS_TOOL.test(currentTool) || tab?.canvas?.open || daemonSurfaces?.canvasOpen);

	const hasAnyBrowser = Boolean(
		usedBrowserThisTurn ||
			snapshot?.browser?.open ||
			tab?.browserState?.open ||
			(tab?.browserState?.visited?.length ?? 0) > 0 ||
			daemonSurfaces?.browser,
	);
	const browserOwn = Boolean(snapshot?.browser?.own ?? tab?.browserState?.own ?? daemonSurfaces?.browserOwn);
	const browserActive = Boolean(BROWSER_TOOL.test(currentTool) || snapshot?.browser?.open || tab?.browserState?.open);

	const hasAnyComputer = Boolean(
		usedComputerThisTurn ||
			tab?.computerUse ||
			tab?.computerPreviewApp ||
			snapshot?.computer?.active ||
			snapshot?.computer?.hasFrame ||
			daemonSurfaces?.computer,
	);
	const computerActive = Boolean(COMPUTER_TOOL.test(currentTool) || tab?.computerUse || snapshot?.computer?.active);
	const computerApp = snapshot?.computer?.app || tab?.computerUse?.app || tab?.computerPreviewApp;

	const swarmActive = swarm?.status === "active";

	const surfaces: SessionSurface[] = [];
	if (outside) surfaces.push({ kind: "outside", label: "Outside", title: "Read outside content", active: true });
	if (liveShareCount > 0) {
		surfaces.push({
			kind: "share",
			label: `Live · ${liveShareCount}`,
			title: `Live share · ${liveShareCount} ${liveShareCount === 1 ? "guest" : "guests"} online`,
			active: true,
			count: liveShareCount,
		});
	} else if (isShared) {
		surfaces.push({ kind: "share", label: "Shared", title: "Session sharing enabled" });
	}
	if (swarmActive && swarm) {
		surfaces.push({ kind: "swarm", label: `Swarm ${swarm.round}/${swarm.until}`, title: `Swarm round ${swarm.round} of ${swarm.until}`, active: true });
	} else if (subagents > 0) {
		surfaces.push({
			kind: "swarm",
			label: `${subagents} sub`,
			title: `${subagents} active ${subagents === 1 ? "sub-agent" : "sub-agents"}`,
			active: true,
			count: subagents,
		});
	}
	if (hasAnyBrowser) {
		surfaces.push({
			kind: "browser",
			label: browserOwn ? "Chrome" : "Browser",
			title: browserOwn ? "Connected to your browser (Chrome/Brave)" : browserActive ? "Browser open" : "Browser visited in this session",
			active: browserActive,
		});
	}
	if (hasAnyDesign) {
		surfaces.push({
			kind: "design",
			label: "Design",
			title: designActive ? "Design workspace open" : "Has Design workspace",
			active: designActive,
		});
	}
	if (hasAnyCanvas) {
		surfaces.push({
			kind: "canvas",
			label: canvasCount > 1 ? `Canvas · ${canvasCount}` : "Canvas",
			title: canvasCount > 1 ? `${canvasCount} Canvas playgrounds` : canvasActive ? "Canvas open" : "Has Canvas playground",
			active: canvasActive,
			count: canvasCount > 1 ? canvasCount : undefined,
		});
	}
	if (programCount > 0 || usedBashThisTurn) {
		surfaces.push({
			kind: "terminal",
			label: programCount > 0 ? `Terminal · ${programCount}` : "Terminal",
			title: programCount > 0 ? `${programCount} background ${programCount === 1 ? "program" : "programs"} running` : "Running terminal commands",
			active: BASH_TOOL.test(currentTool) || programCount > 0,
			count: programCount > 0 ? programCount : undefined,
		});
	}
	if (hasAnyComputer) {
		surfaces.push({
			kind: "computer",
			label: "App",
			title: computerApp ? `App control · ${computerApp}` : "App control",
			active: computerActive,
		});
	}

	const wantsBrowser = usedBrowserThisTurn;
	const wantsComputer = usedComputerThisTurn;

	const makeBrowser = (): { preview: SessionPreview; statusHint: string } => {
		const cur = snapshot?.browser?.tabs?.[snapshot.browser.current] ?? snapshot?.browser?.tabs?.[0];
		const url = cur?.url ?? snapshot?.browser?.visited?.[0] ?? (BROWSER_TOOL.test(currentTool) ? job?.subject : undefined);
		const own = Boolean(snapshot?.browser?.own);
		const hostLabel = hostOf(url);
		return {
			preview: { kind: "browser", url, title: cur?.title, own, hasFrame: Boolean(snapshot?.browser?.open && !own), hostLabel },
			statusHint: own ? "Trying it in Chrome" : hostLabel ? `Browsing ${hostLabel}` : "Trying it in browser",
		};
	};

	const makeComputer = (): { preview: SessionPreview; statusHint: string } => {
		const app = snapshot?.computer?.app || tab?.computerUse?.app || tab?.computerPreviewApp || job?.subject || "App";
		return {
			preview: {
				kind: "computer",
				app,
				window: snapshot?.computer?.window,
				hasFrame: Boolean(snapshot?.computer?.hasFrame),
				pointer: snapshot?.computer?.activity?.pointer,
			},
			statusHint: snapshot?.computer?.activity?.label || `Working in ${app}`,
		};
	};

	const makeDesign = (touch: DesignTouch): { preview: SessionPreview; statusHint: string } => {
		const title = baseName(touch.file ?? touch.workspace).replace(/\.html?$/i, "") || touch.workspace;
		return {
			preview: {
				kind: "design",
				workspace: touch.workspace,
				scope: touch.scope,
				file: touch.file,
				title,
				frameKind: touch.frameKind,
				version: touch.at,
			},
			statusHint: DESIGN_TOOL.test(currentTool) ? `Updating ${title}` : `Design · ${title}`,
		};
	};

	const makeActivity = (): SessionPreview | undefined => {
		if (!currentTurnTools.length) return undefined;
		return {
			kind: "activity",
			items: currentTurnTools.slice(-5).map((t) => ({
				tool: cleanToolName(t.tool),
				subject: t.subject ? short(oneLine(t.subject), 40) : undefined,
				status: t.status,
			})),
		};
	};

	// 1. Approval waiting: always show the exact paused action immediately.
	if (job?.ask) {
		return {
			preview: {
				kind: "terminal",
				command: job.ask.tool,
				lines: [
					{ tone: "warn", text: "Paused for your approval:" },
					{ tone: "plain", text: short(job.ask.summary || job.ask.tool, 56) },
				],
			},
			badge: { label: "Approval", tone: "warn" },
			surfaces,
			wantsBrowser,
			wantsComputer,
		};
	}

	// 2. Active tool IN FLIGHT right now: mirror the exact live surface being used.
	if (running && currentTool) {
		if (BROWSER_TOOL.test(currentTool)) return { ...makeBrowser(), surfaces, wantsBrowser: true, wantsComputer };
		if (COMPUTER_TOOL.test(currentTool)) return { ...makeComputer(), surfaces, wantsBrowser, wantsComputer: true };
		if (DESIGN_TOOL.test(currentTool) && currentTurnDesign) return { ...makeDesign(currentTurnDesign), surfaces, wantsBrowser, wantsComputer };
		if (BASH_TOOL.test(currentTool)) {
			const lastBash = [...currentTurnTools].reverse().find((t) => BASH_TOOL.test(t.tool));
			const termPrev = parseTerminalPreview(lastBash?.subject || job?.subject || "bash", lastBash?.output, lastBash?.status === "fail");
			return {
				preview: termPrev,
				statusHint: termPrev.testSummary ?? (/\bgit\s+worktree\b/i.test(termPrev.command) ? "Getting ready" : undefined),
				surfaces,
				wantsBrowser,
				wantsComputer,
			};
		}
		if (EDIT_TOOL.test(currentTool)) {
			const lastDiff = [...currentTurnTools].reverse().find((t) => t.diff);
			if (lastDiff?.diff) {
				return {
					preview: parseDiffPreview(lastDiff.diff, lastDiff.subject),
					statusHint: lastDiff.subject ? `Editing ${baseName(lastDiff.subject)}` : "Editing",
					surfaces,
					wantsBrowser,
					wantsComputer,
				};
			}
			const file = job?.subject || "file";
			return {
				preview: { kind: "diff", file: shortPath(file), added: 0, removed: 0, lines: [{ op: " ", text: "editing file…" }] },
				statusHint: `Editing ${baseName(file)}`,
				surfaces,
				wantsBrowser,
				wantsComputer,
			};
		}
		// Any other active tool (read, grep, find, web_search, etc.): show live tool stream of THIS turn!
		const act = makeActivity();
		if (act) return { preview: act, surfaces, wantsBrowser, wantsComputer };
	}

	// 3. Actively streaming a written reply right now: show the live text being written!
	if (running && job?.doing === "writing") {
		const liveAnswer = tab && job.id !== undefined ? tab.answers.get(job.id)?.text : undefined;
		const streamingText = liveAnswer?.trim() ? stripMarkdown(liveAnswer) : undefined;
		if (streamingText) {
			return {
				preview: { kind: "chat", text: short(oneLine(streamingText), 180), footer: "writing reply…", live: true },
				surfaces,
				wantsBrowser,
				wantsComputer,
			};
		}
	}

	// 4. Walk THIS turn's tool history from NEWEST to OLDEST so the most recent real output wins.
	for (let i = currentTurnTools.length - 1; i >= 0; i--) {
		const t = currentTurnTools[i];
		if (t.diff) {
			return {
				preview: parseDiffPreview(t.diff, t.subject),
				surfaces,
				wantsBrowser,
				wantsComputer,
			};
		}
		if (BASH_TOOL.test(t.tool)) {
			const termPrev = parseTerminalPreview(t.subject || "bash", t.output, t.status === "fail");
			return {
				preview: termPrev,
				statusHint: termPrev.testSummary,
				surfaces,
				wantsBrowser,
				wantsComputer,
			};
		}
		if (DESIGN_TOOL.test(t.tool) && currentTurnDesign) {
			return { ...makeDesign(currentTurnDesign), surfaces, wantsBrowser, wantsComputer };
		}
		if (BROWSER_TOOL.test(t.tool) && snapshot?.browser?.open) {
			return { ...makeBrowser(), surfaces, wantsBrowser: true, wantsComputer };
		}
		if (COMPUTER_TOOL.test(t.tool) && (tab?.computerUse || snapshot?.computer?.hasFrame)) {
			return { ...makeComputer(), surfaces, wantsBrowser, wantsComputer: true };
		}
	}

	// 5. If running and thinking after read/search tools, show the live tool stream of THIS turn.
	if (running) {
		const act = makeActivity();
		if (act) return { preview: act, surfaces, wantsBrowser, wantsComputer };
	}

	// 6. Current-turn design touch (if the latest turn created/updated a frame without a subsequent tool).
	if (currentTurnDesign) {
		return { ...makeDesign(currentTurnDesign), surfaces, wantsBrowser, wantsComputer };
	}

	// 7. Chat / assistant reply excerpt fallback (latest text of the session).
	let text = "";
	if (tab) {
		for (let i = tab.items.length - 1; i >= 0; i--) {
			const it = tab.items[i];
			if (it.t === "answer" && it.text.trim()) {
				text = stripMarkdown(it.text);
				break;
			}
			if (it.t === "user" && it.text.trim()) {
				text = it.text;
				break;
			}
		}
	}
	if (!text) {
		for (let i = entries.length - 1; i >= 0; i--) {
			const e = entries[i];
			if ((e.kind === "text" || e.kind === "thinking") && e.text?.trim()) {
				text = stripMarkdown(e.text);
				break;
			}
		}
	}
	if (!text) text = stripMarkdown(snapshot?.excerpt || fallbackText || "");

	const footerParts = [
		currentTool ? cleanToolName(currentTool) : lastCalls.at(-1)?.tool ? cleanToolName(lastCalls.at(-1)!.tool) : undefined,
		conv?.worktree?.branch ? `branch ${conv.worktree.branch}` : conv?.folder ? baseName(conv.folder) : undefined,
	].filter(Boolean);

	return {
		preview: { kind: "chat", text: short(oneLine(text) || "Ready for a message.", 180), footer: footerParts.join(" · ") || undefined },
		surfaces,
		wantsBrowser,
		wantsComputer,
	};
}

function statusLineOf(opts: {
	job?: Job;
	running: boolean;
	needsApproval: boolean;
	needsQuestion: boolean;
	failed: boolean;
	subagents: number;
	swarm?: { status: string; round: number; until: number; checking: boolean };
	goal?: { status: string; round: number; until: number };
	statusHint?: string;
}): { text: string; tone: SessionStatusTone } {
	const { job, running, needsApproval, needsQuestion, failed, subagents, swarm, goal, statusHint } = opts;
	if (needsApproval) return { text: "Needs your approval", tone: "warn" };
	if (needsQuestion) return { text: "Needs your answer", tone: "warn" };
	if (failed) return { text: statusHint || "Found a failure", tone: "bad" };
	if (swarm?.status === "active") {
		if (swarm.checking) return { text: `Checking · round ${swarm.round}/${swarm.until}`, tone: "info" };
		if (subagents > 0) return { text: `Swarm · ${subagents} ${subagents === 1 ? "sub-agent" : "sub-agents"}`, tone: "info" };
		return { text: `Swarm · round ${swarm.round}/${swarm.until}`, tone: "info" };
	}
	if (swarm?.status === "waiting") return { text: "Swarm waiting on you", tone: "warn" };
	if (goal?.status === "active") return { text: statusHint || `Goal · round ${goal.round}/${goal.until}`, tone: "info" };
	if (goal?.status === "blocked") return { text: "Goal blocked", tone: "warn" };
	if (running) {
		if (statusHint) return { text: statusHint, tone: "default" };
		if (subagents > 0) return { text: `Running ${subagents} ${subagents === 1 ? "sub-agent" : "sub-agents"}`, tone: "info" };
		if (!job) return { text: "Working", tone: "default" };
		if (job.doing === "writing") return { text: "Writing reply", tone: "default" };
		if (job.doing === "waiting") return { text: "Waiting on delegation", tone: "default" };
		if (job.doing === "tool" && job.tool) {
			if (job.skill) return { text: `Reading ${job.skill}`, tone: "default" };
			if (EDIT_TOOL.test(job.tool)) return { text: job.subject ? `Editing ${baseName(job.subject)}` : "Editing", tone: "default" };
			if (BASH_TOOL.test(job.tool)) return { text: job.subject ? `Running ${short(oneLine(job.subject), 26)}` : "Running command", tone: "default" };
			if (job.tool === "read" || job.tool === "grep" || job.tool === "find" || job.tool === "ls") return { text: "Reading codebase", tone: "default" };
			if (/web_search|web_fetch/.test(job.tool)) return { text: "Searching the web", tone: "default" };
			return { text: `Using ${job.tool}`, tone: "default" };
		}
		return { text: job.tools === 0 ? "Getting ready" : "Thinking", tone: "default" };
	}
	if (job?.doing === "done") return { text: statusHint || "Ready to review", tone: "good" };
	return { text: "Idle", tone: "default" };
}

export interface BuildSessionsInput {
	world: World;
	now: number;
	agents: ReadonlyArray<{ id: string; main: boolean; color?: string; initials?: string }>;
	colorOf: (agent: string) => string;
	conversations: ReadonlyMap<string, readonly Conversation[]>;
	titleOf: (agent: string, session: string) => string;
	tabs: ReadonlyArray<Tab>;
	todosByKey: ReadonlyMap<string, readonly Todo[]>;
	goalsByKey: ReadonlyMap<string, GoalInfo>;
	swarmsByKey: ReadonlyMap<string, SwarmInfo>;
	daemonSurfacesByKey?: ReadonlyMap<string, SessionSurfaceFacts>;
	snapshots: ReadonlyMap<string, SessionSnapshot>;
	isSharedOf?: (agent: string, session: string) => boolean;
	liveShareCountOf?: (agent: string, session: string) => number;
	backgroundCountOf?: (agent: string, session: string) => number;
	maxDone?: number;
}

/**
 * Builds the sorted list of session cards and header stats from live world state + conversations + snapshots.
 */
export function buildSessionCards(input: BuildSessionsInput): { cards: SessionCardData[]; stats: SessionsStats } {
	const { world, now, agents, colorOf, conversations, titleOf, tabs, todosByKey, goalsByKey, swarmsByKey, daemonSurfacesByKey, snapshots, isSharedOf, liveShareCountOf, backgroundCountOf, maxDone = 16 } = input;
	const agentMap = new Map(agents.map((a) => [a.id, a]));
	const tabMap = new Map<string, Tab>();
	for (const t of tabs) if (t.kind === "chat") tabMap.set(`${t.agent}:${t.session}`, t);

	const convMap = new Map<string, Conversation>();
	for (const [agentId, list] of conversations) {
		for (const c of list) {
			if (c.archived || c.session.endsWith("~u") || c.session.startsWith("_t")) continue;
			convMap.set(`${agentId}:${c.session}`, c);
		}
	}

	// Group root jobs and active sub-agents by `agent:session`.
	const latestJob = new Map<string, Job>();
	const activeSubagents = new Map<string, number>();
	const startOfToday = new Date(now);
	startOfToday.setHours(0, 0, 0, 0);
	const todayMs = startOfToday.getTime();
	let finishedToday = 0;

	for (const j of world.jobs.values()) {
		if (j.session.endsWith("~u") || j.session.startsWith("_t")) continue;
		const key = `${j.agent}:${j.session}`;
		if (j.depth === 0 && j.finished !== undefined && j.doing === "done" && j.finished - world.skew >= todayMs) {
			finishedToday++;
		}
		if (j.depth > 0 && !ENDED.includes(j.doing)) {
			const root = world.jobs.get(j.root);
			const rootKey = root ? `${root.agent}:${root.session}` : key;
			activeSubagents.set(rootKey, (activeSubagents.get(rootKey) ?? 0) + 1);
			continue;
		}
		if (j.depth !== 0) continue;
		const prev = latestJob.get(key);
		const jRunning = !ENDED.includes(j.doing);
		const pRunning = prev ? !ENDED.includes(prev.doing) : false;
		if (!prev || (jRunning && !pRunning) || (jRunning === pRunning && j.id > prev.id)) {
			latestJob.set(key, j);
		}
	}

	// Collect candidate session keys: all active rooms/jobs/swarms/goals + recent conversations.
	const keys = new Set<string>();
	for (const k of latestJob.keys()) keys.add(k);
	for (const [k, r] of world.rooms) if (r.busy && !r.session.endsWith("~u") && !r.session.startsWith("_t")) keys.add(k);
	for (const k of swarmsByKey.keys()) keys.add(k);
	for (const k of goalsByKey.keys()) keys.add(k);
	for (const [k, c] of convMap) if (c.tasks > 0 || tabMap.has(k)) keys.add(k);

	// Map boards by `agent:session`.
	const boardByKey = new Map<string, BoardRow>();
	for (const b of world.boards) {
		if (b.scope === "local" && b.agent && b.session) {
			boardByKey.set(`${b.agent}:${b.session}`, b);
		}
	}

	const allCards: SessionCardData[] = [];
	for (const key of keys) {
		const sep = key.indexOf(":");
		if (sep <= 0) continue;
		const agent = key.slice(0, sep);
		const session = key.slice(sep + 1);
		if (!agentMap.has(agent) && !world.places.has(agent)) continue;

		const agentInfo = agentMap.get(agent);
		const conv = convMap.get(key);
		const tab = tabMap.get(key);
		const job = latestJob.get(key);
		const room = world.rooms.get(key);
		const board = boardByKey.get(key);
		const swarmInfo = swarmsByKey.get(key);
		const goalInfo = goalsByKey.get(key);
		const worldSwarm = world.swarms.get(key);
		const swarm = swarmInfo
			? { status: swarmInfo.status, round: swarmInfo.round, until: swarmInfo.until, checking: swarmInfo.status === "active" && swarmInfo.checking !== undefined }
			: worldSwarm
				? { status: worldSwarm.status, round: worldSwarm.round, until: worldSwarm.until, checking: worldSwarm.status === "active" && worldSwarm.checking !== undefined }
				: undefined;
		const goal = goalInfo
			? { status: goalInfo.status, round: goalInfo.round, until: goalInfo.until }
			: undefined;

		const todos = tab?.steps?.items?.length ? tab.steps.items : todosByKey.get(key);
		const subagents = activeSubagents.get(key) ?? 0;
		const jobRunning = Boolean(job && !ENDED.includes(job.doing));
		const running = jobRunning || Boolean(room?.busy) || Boolean(tab?.busy) || swarm?.status === "active" || subagents > 0;
		const tabAsk = tab ? [...tab.approvals.values()][0]?.req : undefined;
		const ask = job?.ask ?? (tabAsk ? { id: tabAsk.id, summary: tabAsk.summary || tabAsk.tool } : undefined);
		const needsApproval = Boolean(ask);
		const needsQuestion = Boolean((job && world.asksOpen(job)) || swarm?.status === "waiting");
		const failed = Boolean(!running && (job?.doing === "failed" || goal?.status === "blocked"));
		const checking = Boolean(swarm?.checking || (running && job?.tool && /(^|__|_)browser_|test|check/.test(job.tool + " " + (job.subject ?? ""))));
		const needsAttention = needsApproval || needsQuestion || failed;
		const category: SessionCardCategory = needsAttention ? "needs" : running ? "active" : "done";

		const snap = snapshots.get(key);
		const rawTitle = titleOf(agent, session);
		const title =
			rawTitle && rawTitle !== session && rawTitle !== "New conversation"
				? rawTitle
				: job?.label
					? short(job.label, 52)
					: conv?.name || conv?.topic || (session === "main" ? `${agentName(agent)} · main` : session);

		const daemonSurfaces = daemonSurfacesByKey?.get(key);
		const liveShareCount = liveShareCountOf ? liveShareCountOf(agent, session) : 0;
		const isShared = Boolean(liveShareCount > 0 || (isSharedOf ? isSharedOf(agent, session) : false));
		const programCount = Math.max(
			tab?.programs.length ?? 0,
			backgroundCountOf ? backgroundCountOf(agent, session) : 0,
			daemonSurfaces?.programs ?? 0,
		);

		const { preview, badge: previewBadge, statusHint, surfaces, wantsBrowser, wantsComputer } = resolvePreview({
			job,
			running,
			tab,
			snapshot: snap,
			fallbackText: job?.label ?? conv?.topic ?? "",
			conv,
			daemonSurfaces,
			isShared,
			liveShareCount,
			programCount,
			subagents,
			swarm,
			outside: Boolean(room?.outside),
		});

		const status = statusLineOf({
			job,
			running,
			needsApproval,
			needsQuestion,
			failed,
			subagents,
			swarm,
			goal,
			statusHint,
		});

		const segments = deriveSegments({
			board,
			todos,
			goal,
			swarm,
			job,
			running,
			needsAttention: needsApproval || needsQuestion,
			failed,
		});

		let badge = previewBadge;
		if (!badge && checking && running && !surfaces.length) badge = { label: "Checking", tone: "info" };
		else if (!badge && !running && job?.doing === "done" && !surfaces.length) badge = { label: "Done", tone: "good" };

		const startedAt = job ? job.started - world.skew : undefined;
		const elapsedMs = job
			? (job.finished !== undefined ? Math.max(0, job.finished - job.started) : Math.max(0, now - (job.started - world.skew)))
			: undefined;
		const lastAt = Math.max(conv?.last ?? 0, job ? (job.finished ?? job.heard) - world.skew : 0);

		const taskStamp = job ? `${job.id}:${job.tools}:${job.doing}:${job.finished ?? 0}` : undefined;

		allCards.push({
			key,
			agent,
			session,
			title,
			agentColor: colorOf(agent),
			agentInitials: agentInfo?.initials,
			agentMain: agentInfo?.main,
			category,
			statusText: status.text,
			statusTone: status.tone,
			elapsedMs,
			startedAt: running ? startedAt : undefined,
			lastAt,
			running,
			checking,
			needsApproval,
			needsQuestion,
			failed,
			outside: Boolean(room?.outside),
			worktreeBranch: conv?.worktree?.branch,
			folder: conv?.folder,
			jobId: job?.id,
			boardId: board?.id,
			subagents,
			swarm,
			goal,
			segments,
			badge,
			preview,
			surfaces,
			steps: todos,
			lastTool: job?.tool
				? { name: job.tool, subject: job.subject }
				: job?.calls.at(-1)
					? { name: job.calls.at(-1)!.tool }
					: undefined,
			ask,
			hints: {
				wantsBrowser,
				wantsComputer,
				taskId: job?.id,
				taskStamp,
			},
		});
	}

	// Sort: Needs approval/question -> Running (longest running first like a live monitor) -> Failed -> Recent done (newest first).
	const rank = (c: SessionCardData) => {
		if (c.needsApproval) return 0;
		if (c.needsQuestion) return 1;
		if (c.running) return 2;
		if (c.failed) return 3;
		return 4;
	};
	allCards.sort((a, b) => {
		const dr = rank(a) - rank(b);
		if (dr !== 0) return dr;
		if (a.running && b.running) return (a.startedAt ?? a.lastAt) - (b.startedAt ?? b.lastAt);
		return b.lastAt - a.lastAt;
	});

	// Keep all active + needs-you cards, plus the most recent `maxDone` idle/finished cards so the grid stays fast and scannable.
	const kept: SessionCardData[] = [];
	let doneKept = 0;
	for (const c of allCards) {
		if (c.category === "done") {
			if (doneKept >= maxDone) continue;
			doneKept++;
		}
		kept.push(c);
	}

	const stats: SessionsStats = {
		all: kept.length,
		active: kept.filter((c) => c.running).length,
		checking: kept.filter((c) => c.checking).length,
		needs: kept.filter((c) => c.category === "needs").length,
		done: kept.filter((c) => c.category === "done").length,
		finishedToday,
	};

	return { cards: kept, stats };
}
