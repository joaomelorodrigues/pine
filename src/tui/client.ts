import type { SkillEntry } from "../skill-suggest.ts";
import type { PineEvent, Task, TaskResult, TranscriptEntry } from "../types.ts";
import type { TurnView, UndoResult } from "../undo.ts";

/** One conversation of an agent. `expires`: when it is removed by itself unless something more is said in it. */
export interface Conversation {
	session: string;
	name?: string;
	topic?: string;
	branch?: { from: string; at?: number };
	tasks: number;
	last: number;
	pinned: boolean;
	open: boolean;
	expires?: number;
	/** The folder opened for it, if any. */
	folder?: string;
	/** The model chosen for this conversation alone, if any. */
	model?: string;
	/** The worktree it works in, if it has one: a checkout of its own on a branch pine/<name>. */
	worktree?: { branch: string; base: string; path: string; repo: string };
}

/** A conversation's worktree and where it stands against what it was made from (src/worktrees.ts). */
export interface WorktreeInfo {
	branch: string;
	base: string;
	path: string;
	repo: string;
	ahead: number;
	behind: number;
	dirty: number;
	merged: boolean;
	mergeable: boolean;
	gone?: boolean;
}

/** The swarm of a conversation, as the daemon keeps it (src/swarm.ts). */
export interface SwarmInfo {
	agent: string;
	session: string;
	objective: string;
	status: "active" | "waiting" | "done" | "paused" | "limit";
	round: number;
	until: number;
	/** The sub-agent that checks the answer right now. */
	checking?: number;
	note: string;
}

/** A board (docs/references/boards.md): whom it is for, and how many of its tasks are in which state. */
export interface BoardBrief {
	id: number;
	scope: "local" | "agent" | "global";
	agent: string;
	session: string;
	name: string;
	counts: { open: number; taken: number; done: number; failed: number; blocked: number; notes: number };
}
/** In-place numeric progress on a board task. */
export interface BoardProgress {
	current: number;
	total?: number;
	unit?: string;
	label?: string;
	etaSec?: number;
	updatedAt: number;
}

/** A task or a note of a board. Its text is an agent's or the owner's: shown as plain text, never taken for anything else. */
export interface BoardItem {
	id: number;
	kind: "task" | "note";
	text: string;
	data?: Record<string, unknown>;
	state: "open" | "taken" | "done" | "failed" | "blocked" | "";
	by: string;
	holder?: string;
	/** A sub-agent has it. */
	sub: boolean;
	result?: string;
	progress?: BoardProgress;
	after: number[];
	/** The tasks an open task still waits for. */
	waits: number[];
	about?: number;
	/** It was written by a run that had read outside content. */
	outside: boolean;
	created: number;
	updated: number;
}
export interface BoardView {
	board: BoardBrief;
	tasks: BoardItem[];
	notes: BoardItem[];
}

/** The goal of a conversation, as the daemon keeps it (src/goals.ts). `reason` is the judge's line: text to show, nothing more. */
export interface GoalInfo {
	agent: string;
	session: string;
	objective: string;
	status: "active" | "waiting" | "paused" | "met" | "blocked" | "limit";
	round: number;
	until: number;
	note: string;
	reason?: string;
}

export interface AgentInfo {
	id: string;
	/** What it is called on screen, where that is not its id. */
	name?: string;
	main: boolean;
	description: string;
	workspace: string;
	model: string;
	mode: "manual" | "safe" | "auto" | "bypass" | "plan";
	thinking: string;
	delegates: string[];
	/** Whether UIs notify the owner for this agent when unfocused (default true). */
	notify?: boolean;
	/** Why its model cannot answer, when it cannot. */
	modelProblem?: string;
}

/** The daemon sends one JSON data line per event. A read can split even a single UTF-8 character. */
export async function* readEvents(res: Response): AsyncGenerator<PineEvent> {
	if (!res.ok || !res.body) {
		await res.body?.cancel().catch(() => {});
		throw new Error(`HTTP ${res.status}`);
	}
	const decoder = new TextDecoder();
	let pending = "";
	for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
		const text = decoder.decode(chunk, { stream: true });
		let start = 0;
		for (let end = text.indexOf("\n"); end >= 0; end = text.indexOf("\n", start)) {
			const line = pending + text.slice(start, end);
			pending = "";
			start = end + 1;
			if (!line.startsWith("data: ")) continue;
			let event: PineEvent;
			try {
				event = JSON.parse(line.slice(6));
			} catch {
				continue;
			}
			yield event;
		}
		pending += text.slice(start);
	}
}

/** Control API calls have a fixed deadline so a half-open SSH tunnel fails cleanly instead of hanging. */
export const CALL_TIMEOUT_MS = 30_000;
/** Installing, asking again, or starting the sign-in of an ACP program: a download of hundreds of megabytes, then starting it. */
export const ACP_CALL_TIMEOUT_MS = 15 * 60_000;

function callTimeoutMs(url: string): number {
	const path = url.split("?")[0] ?? url;
	return path === "/acp/add" || path === "/acp/refresh" || path === "/acp/login" ? ACP_CALL_TIMEOUT_MS : CALL_TIMEOUT_MS;
}

/** Event stream silence limit: the daemon sends `: ping` every 20 s, so 45 s of silence means a dead socket. */
export const STREAM_IDLE_MS = 45_000;

/** Talks to a pine daemon over its control API. */
export class Client {
	base: string;
	private token: string;
	private wakeSubscribe?: () => void;

	constructor(base: string, token: string) {
		this.base = base.replace(/\/$/, "");
		this.token = token;
	}

	/** Point this client at a freshly reconnected local forward and wake the event stream at once. */
	retarget(base: string, token: string): void {
		this.base = base.replace(/\/$/, "");
		this.token = token;
		this.wakeSubscribe?.();
	}

	private request(method: string, url: string, body?: unknown): Promise<Response> {
		return fetch(this.base + url, {
			method,
			headers: { authorization: `Bearer ${this.token}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
			body: body !== undefined ? JSON.stringify(body) : undefined,
			signal: AbortSignal.timeout(callTimeoutMs(url)),
		});
	}

	private async call<T>(method: string, url: string, body?: unknown): Promise<T> {
		const res = await this.request(method, url, body);
		const json: any = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(json.error ?? `HTTP ${res.status}`);
		return json as T;
	}

	/** A picture from the daemon, or undefined when there is none (or it is not an image). */
	private async picture(method: string, url: string, body?: unknown): Promise<{ mime: string; bytes: Buffer } | undefined> {
		const res = await this.request(method, url, body);
		if (res.status === 404) {
			await res.body?.cancel().catch(() => {});
			return undefined;
		}
		if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as any).error ?? `HTTP ${res.status}`);
		return { mime: res.headers.get("content-type") ?? "", bytes: Buffer.from(await res.arrayBuffer()) };
	}
	toolImage = (id: string) => this.picture("GET", `/media/tool/${encodeURIComponent(id)}`);
	taskImage = (task: number, n: number) => this.picture("GET", `/tasks/${task}/images/${n}`);
	workspaceImage = (agent: string, file: string, session?: string) => this.picture("GET", `/agents/${encodeURIComponent(agent)}/image?path=${encodeURIComponent(file)}${session ? `&session=${encodeURIComponent(session)}` : ""}`);
	fetchImage = (url: string) => this.picture("POST", "/images/fetch", { url });

	sources = () => this.get<any[]>("/sources");
	subscribeTo = (agent: string, source: string, details: Record<string, unknown> = {}) => this.post<any>(`/agents/${agent}/subscribe`, { source, ...details });
	unsubscribeFrom = (agent: string, source: string, session?: string) => this.post<{ unsubscribed: boolean; sessions: string[] }>(`/agents/${agent}/unsubscribe`, { source, session });
	subscribeAll = (source: string, details: Record<string, unknown> = {}) => this.post<any>("/subscribe", { source, ...details });
	unsubscribeAll = (source: string) => this.post<{ unsubscribed: boolean }>("/unsubscribe", { source });
	/** Tell the daemon a conversation was closed here; returns the sources it was subscribed to on its own. */
	closeSession = (agent: string, session: string) => this.post<{ unsubscribed: string[] }>(`/agents/${agent}/close`, { session });

	get = <T>(url: string) => this.call<T>("GET", url);
	post = <T>(url: string, body: unknown = {}) => this.call<T>("POST", url, body);

	agents = () => this.get<AgentInfo[]>("/agents");
	agentDetail = (agent: string) => this.get<{ id: string; main: boolean; holdings: { conversations: string[] } }>(`/agents/${agent}/detail`);
	eraseAgent = (agent: string, keepFiles = false) => this.post<{ kept?: string; problem?: string }>(`/agents/${agent}/erase`, { agent, keepFiles });
	settings = () => this.get<Array<{ key: string; now: string }>>("/settings");
	status = () => this.get<any>("/status");
	models = () => this.get<string[]>("/models");
	sessions = (agent: string) => this.get<Conversation[]>(`/agents/${agent}/sessions`);
	removeSession = (agent: string, session: string) => this.post<{ removed: boolean; unsubscribed: string[]; sources: string[]; servers: string[] }>(`/agents/${agent}/remove`, { session });
	renameSession = (agent: string, session: string, to: string) => this.post<{ session: string; name?: string }>(`/agents/${agent}/rename`, { session, to });
	pinSession = (agent: string, session: string, pinned: boolean) => this.post<{ pinned: boolean }>(`/agents/${agent}/pin`, { session, pinned });
	folder = (agent: string, session: string) => this.get<{ folder?: string; workspace: string }>(`/agents/${agent}/folder?session=${encodeURIComponent(session)}`);
	sessionModel = (agent: string, session: string) => this.get<{ model?: string; override?: string; modelProblem?: string }>(`/agents/${agent}/model?session=${encodeURIComponent(session)}`);
	sessionThinking = (agent: string, session: string) => this.get<{ thinking: string; override?: string }>(`/agents/${agent}/thinking?session=${encodeURIComponent(session)}`);
	sessionMode = (agent: string, session: string) => this.get<{ mode: AgentInfo["mode"]; override?: AgentInfo["mode"]; level: string }>(`/agents/${agent}/mode?session=${encodeURIComponent(session)}`);
	programs = (agent: string, session: string) => this.get<Array<{ id: number; command: string; processes: number; ports: number[]; seconds: number; background?: boolean; output?: string }>>(`/agents/${agent}/programs?session=${encodeURIComponent(session)}`);
	goal = (agent: string, session: string) => this.get<{ goal?: GoalInfo }>(`/agents/${agent}/goal?session=${encodeURIComponent(session)}`);
	/** The boards a conversation can use (its own first), and one board with everything on it. */
	boards = (agent: string, session: string) => this.get<BoardBrief[]>(`/agents/${agent}/boards?session=${encodeURIComponent(session)}`);
	board = (id: number) => this.get<BoardView>(`/boards/${id}`);
	swarm = (agent: string, session: string) => this.get<{ swarm?: SwarmInfo }>(`/agents/${agent}/swarm?session=${encodeURIComponent(session)}`);
	/** Start a swarm on a job (`objective`), or pause, resume or clear the one there is (`action`). */
	setSwarm = (agent: string, session: string, what: { objective: string } | { action: "pause" | "resume" | "clear" }) => this.post<{ swarm?: SwarmInfo; cleared?: boolean }>(`/agents/${agent}/swarm`, { session, ...what });
	/** Set a goal (`objective`), or pause, resume or clear the one there is (`action`). */
	setGoal = (agent: string, session: string, what: { objective: string } | { action: "pause" | "resume" | "clear" }) => this.post<{ goal?: GoalInfo; cleared?: boolean }>(`/agents/${agent}/goal`, { session, ...what });
	/** Ask an ephemeral side question without steering, pausing a goal, or mutating history. */
	btw = (agent: string, session: string, question: string) => this.post<{ id: string }>(`/agents/${agent}/btw`, { session, question, wait: false });
	cancelBtw = (agent: string, id: string) => this.post<{ cancelled: boolean }>(`/agents/${agent}/btw/cancel`, { id });
	stopProgram = (agent: string, session: string, id: number) => this.post<{ stopped: boolean }>(`/agents/${agent}/programs/stop`, { session, id });
	folders = (agent: string) => this.get<Array<{ session: string; folder: string }>>(`/agents/${agent}/folders`);
	setFolder = (agent: string, session: string, folder: string | null) => this.post<{ folder?: string }>(`/agents/${agent}/folder`, { session, folder });
	changes = (agent: string, session: string) => this.get<{ root: string; repo: boolean; branch?: string; worktree?: { branch: string; base: string; ahead: number; behind: number; dirty: number; merged: boolean }; files: Array<{ path: string; status: string; added?: number; removed?: number }>; more: boolean }>(`/agents/${agent}/view/changes?session=${encodeURIComponent(session)}`);
	diff = (agent: string, session: string, file: string) => this.get<{ diff: string; truncated: boolean }>(`/agents/${agent}/view/diff?session=${encodeURIComponent(session)}&path=${encodeURIComponent(file)}`);
	tree = (agent: string, session: string, dir: string) => this.get<{ entries: Array<{ name: string; dir: boolean; size: number }>; more: boolean }>(`/agents/${agent}/view/tree?session=${encodeURIComponent(session)}&path=${encodeURIComponent(dir)}`);
	file = (agent: string, session: string, file: string) => this.get<{ text?: string; size: number; mtime?: number; binary: boolean; truncated: boolean }>(`/agents/${agent}/view/file?session=${encodeURIComponent(session)}&path=${encodeURIComponent(file)}`);
	/** Take back the owner's last message in a conversation, and bring back what was taken back last. */
	undo = (agent: string, session: string) => this.post<UndoResult>(`/agents/${agent}/undo`, { session });
	redo = (agent: string, session: string) => this.post<UndoResult>(`/agents/${agent}/redo`, { session });
	/** A new conversation that goes on from message `at` of this one (without it: from all of it). */
	branch = (agent: string, session: string, at?: number, to?: string, worktree = false) => this.post<{ session: string; tasks: number; outside?: string; worktree?: { branch: string; path: string; copied: string[] } }>(`/agents/${agent}/branch`, { session, ...(at !== undefined ? { at } : {}), ...(to ? { to } : {}), ...(worktree ? { worktree } : {}) });
	/** A conversation's worktree: where it stands; make one; merge it into its base; bring its base in; discard it. */
	worktree = (agent: string, session: string) => this.get<{ worktree: WorktreeInfo | null }>(`/agents/${agent}/worktree?session=${encodeURIComponent(session)}`);
	makeWorktree = (agent: string, session: string, name?: string) => this.post<{ folder: string; branch: string; base: string; path: string; copied: string[] }>(`/agents/${agent}/worktree`, { session, ...(name ? { name } : {}) });
	mergeWorktree = (agent: string, session: string, how: "merge" | "squash" = "merge") => this.post<{ how: string; commit: string; commits: number; updated?: string }>(`/agents/${agent}/worktree/merge`, { session, how });
	updateWorktree = (agent: string, session: string) => this.post<{ merged: number } | { conflicts: string[] }>(`/agents/${agent}/worktree/update`, { session });
	discardWorktree = (agent: string, session: string, keepBranch = false) => this.post<{ folder?: string }>(`/agents/${agent}/worktree/remove`, { session, keepBranch });
	/** What the last message changed in the conversation's folder, and one file's difference over it. */
	turn = (agent: string, session: string) => this.get<TurnView>(`/agents/${agent}/view/turn?session=${encodeURIComponent(session)}`);
	turnDiff = (agent: string, session: string, file: string) => this.get<{ diff: string; truncated: boolean }>(`/agents/${agent}/view/turndiff?session=${encodeURIComponent(session)}&path=${encodeURIComponent(file)}`);
	output = (task: number) => this.get<{ task: Task; entries: TranscriptEntry[]; model?: string; thinking?: string }>(`/tasks/${task}/transcript?full=1`);
	/** What pine has to tell or ask at a start (src/notices.ts). An older pine has no such call. */
	notices = () => this.get<{ notices: Array<{ id: string; kind: "needed" | "offer" | "news"; title: string; text: string; action?: { do: string }; terminal?: string; here?: boolean }> }>("/notices");
	answerNotice = (id: string, answer: "later" | "seen") => this.post<{ notices: unknown[] }>(`/notices/${encodeURIComponent(id)}`, { answer });
	tabs = () => this.get<{ tabs: Array<{ agent: string; session: string }>; active: number; code?: boolean; notify?: boolean }>("/ui/tabs");
	saveTabs = (tabs: Array<{ agent: string; session: string }>, active: number, code = false, notify = true) => this.post<{ ok: boolean }>("/ui/tabs", { tabs, active, code, notify });
	history = (agent: string, session: string, limit = 30) => this.get<Task[]>(`/tasks?agent=${encodeURIComponent(agent)}&session=${encodeURIComponent(session)}&limit=${limit}`);
	prompt = (agent: string, prompt: string, session: string, attachments?: Array<{ name: string; data: string }>, whenBusy: "steer" | "queue" = "queue", mentions?: string[]) => this.post<{ task: number; steered?: number }>(`/agents/${agent}/prompt`, { prompt, session, wait: false, attachments, whenBusy, mentions });
	/** Files of a conversation's folder whose path fits what was typed. */
	find = (agent: string, session: string, q: string) => this.get<{ files: string[] }>(`/agents/${agent}/view/find?session=${encodeURIComponent(session)}&q=${encodeURIComponent(q)}`);
	ask = (agent: string, prompt: string, session: string) => this.post<TaskResult>(`/agents/${agent}/prompt`, { prompt, session });
	transcript = (task: number) => this.get<{ task: Task; entries: TranscriptEntry[]; model?: string; thinking?: string }>(`/tasks/${task}/transcript`);
	cancel = (task: number) => this.post<{ cancelled: boolean }>(`/tasks/${task}/cancel`);
	reset = (agent: string, session: string) => this.post<{ reset: boolean }>(`/agents/${agent}/reset`, { session });
	untaint = (agent: string, session: string) => this.post<{ untainted: boolean }>(`/agents/${agent}/untaint`, { session });
	todos = (agent: string, session: string) => this.get<Array<{ text: string; status: "pending" | "in_progress" | "done" }>>(`/agents/${agent}/todos?session=${encodeURIComponent(session)}`);
	compact = (agent: string, session: string) => this.post<{ task: number }>(`/agents/${agent}/compact`, { session });
	setThinking = (agent: string, level: string | null, session?: string) => this.post<{ thinking?: string; level?: string; override?: string }>(`/agents/${agent}/thinking`, session ? { session, level } : { level });
	setMode = (agent: string, mode: string | null, session?: string, anyway = false) => this.post<{ mode: AgentInfo["mode"]; override?: AgentInfo["mode"] }>(`/agents/${agent}/mode`, { mode, ...(session ? { session } : {}), ...(anyway ? { anyway: true } : {}) });
	setModel = (agent: string, model: string | null, session?: string) => this.post<{ model?: string; override?: string }>(`/agents/${agent}/model`, session ? { session, model } : { model });
	approvals = () => this.get<any[]>("/approvals");
	skills = (agent?: string, session?: string) => {
		const q = agent ? `?agent=${encodeURIComponent(agent)}&session=${encodeURIComponent(session ?? "main")}` : "";
		return this.get<SkillEntry[]>(`/skills${q}`);
	};
	decide = (id: string, allow: boolean, always = false, values?: Record<string, string>, persist = false) => this.post<{ decided: boolean }>(`/approvals/${id}`, { allow, always, values, ...(persist ? { persist: true } : {}) });
	emit = (topic: string, payload: unknown) => this.post<{ id: number }>("/events", { topic, payload });
	state = (pattern = "#") => this.get<Array<{ key: string; value: unknown }>>(`/state?key=${encodeURIComponent(pattern)}`);

	/** Live events. Reconnects until the returned function is called. */
	subscribe(onEvent: (e: PineEvent) => void, onState: (connected: boolean) => void = () => {}, onLost?: (times: number) => void): () => void {
		const abort = new AbortController();
		let nudge: (() => void) | undefined;
		let activeAttempt: AbortController | undefined;
		this.wakeSubscribe = () => {
			activeAttempt?.abort();
			nudge?.();
		};
		const loop = async () => {
			let down = 0;
			while (!abort.signal.aborted) {
				const attempt = new AbortController();
				activeAttempt = attempt;
				const onOuter = () => attempt.abort();
				abort.signal.addEventListener("abort", onOuter, { once: true });
				let idle: NodeJS.Timeout | undefined;
				const armIdle = () => {
					if (idle) clearTimeout(idle);
					idle = setTimeout(() => attempt.abort(), STREAM_IDLE_MS);
				};
				try {
					armIdle();
					const res = await fetch(`${this.base}/events/stream?topic=%23`, { headers: { authorization: `Bearer ${this.token}` }, signal: attempt.signal });
					if (res.ok && res.body && !abort.signal.aborted) {
						down = 0;
						onState(true);
						armIdle();
						const reader = res.body.getReader();
						const decoder = new TextDecoder();
						let pending = "";
						try {
							while (true) {
								const { done, value } = await reader.read();
								if (done || abort.signal.aborted) break;
								armIdle();
								const text = decoder.decode(value, { stream: true });
								let start = 0;
								for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", start)) {
									const line = (pending + text.slice(start, i)).replace(/\r$/, "");
									pending = "";
									start = i + 1;
									if (!line.startsWith("data:")) continue;
									try {
										onEvent(JSON.parse(line.slice(5).trim()) as PineEvent);
									} catch {
										// An event the UI can't display must not drop the rest of the stream.
									}
								}
								pending += text.slice(start);
							}
						} finally {
							reader.releaseLock();
						}
					}
				} catch {
					// fall through to the retry
				} finally {
					if (idle) clearTimeout(idle);
					abort.signal.removeEventListener("abort", onOuter);
					if (activeAttempt === attempt) activeAttempt = undefined;
				}
				if (abort.signal.aborted) return;
				onState(false);
				down++;
				onLost?.(down);
				await new Promise<void>((resolve) => {
					const timer = setTimeout(done, 1000);
					const onAbort = () => done();
					function done() {
						clearTimeout(timer);
						abort.signal.removeEventListener("abort", onAbort);
						if (nudge === done) nudge = undefined;
						resolve();
					}
					nudge = done;
					abort.signal.addEventListener("abort", onAbort, { once: true });
				});
			}
		};
		void loop();
		return () => {
			this.wakeSubscribe = undefined;
			abort.abort();
		};
	}
}
