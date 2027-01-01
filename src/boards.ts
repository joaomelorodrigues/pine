// Boards: a shared place for tasks and notes.
//
// Several runs work on one job (a conversation and its sub-agents, an agent and the agents it hands
// work to) and need to know who does what and what the others found. A board holds that: tasks,
// each taken by one run at a time, and notes. It is rows in pine's database and nothing else; the
// tools in src/tools.ts and the control API read and write it through this class.
//
// What keeps it safe is said where it is done:
//   - A task is taken in one synchronous step, so two runs never both get it.
//   - A task is held by a run of pine's (a task of the task list), and the daemon gives it back
//     when that run ends: nothing is left taken because an agent forgot to say it was done.
//   - A post carries the trust and the outside-content mark of the run that wrote it. The tools
//     mark whoever reads it (src/tools.ts), so a board is no way around that mark.
import type { DatabaseSync } from "node:sqlite";

export const BOARD_SCHEMA = `
CREATE TABLE IF NOT EXISTS boards (
  id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT NOT NULL, agent TEXT NOT NULL DEFAULT '', session TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, UNIQUE(scope, agent, session, name)
);
CREATE TABLE IF NOT EXISTS board_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, board INTEGER NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, data TEXT,
  state TEXT NOT NULL DEFAULT '', by TEXT NOT NULL, trust TEXT NOT NULL DEFAULT 'owner', tainted TEXT,
  holder TEXT, run INTEGER, result TEXT, after TEXT, about INTEGER, progress TEXT, artifacts TEXT, created INTEGER NOT NULL, updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS board_items_board ON board_items(board, id);
CREATE INDEX IF NOT EXISTS board_items_run ON board_items(run);
`;

/** Whom a board is for, in the words the other setup tools use: one conversation, an agent, all agents. */
export type BoardScope = "local" | "agent" | "global";
export type BoardState = "open" | "taken" | "done" | "failed" | "blocked";

export interface Board {
	id: number;
	scope: BoardScope;
	/** The agent it belongs to ("" for a board for all agents). */
	agent: string;
	/** The conversation it belongs to ("" unless `scope` is local). */
	session: string;
	/** "" is a conversation's own board, which needs no name. */
	name: string;
	created: number;
}

/** Live in-place numeric progress on a board task (avoids append-only note spam). */
export interface BoardProgress {
	/** Completed or current value (>= 0). */
	current: number;
	/** Target total (> 0). Omit for open-ended counters. */
	total?: number;
	/** Short unit label, e.g. "frames", "tests", "MB", "%". */
	unit?: string;
	/** Short current phase or step description. */
	label?: string;
	/** Estimated seconds remaining (>= 0). */
	etaSec?: number;
	/** Epoch ms when progress was last updated. */
	updatedAt: number;
}

/** Immutable reference to a staged file artifact attached to a local/room board item (no bytes or host paths). */
export interface BoardArtifactRef {
	id: string;
	name: string;
	mediaType: string;
	bytes: number;
	sha256: string;
	fromAgent?: string;
	fromPeer?: string;
	/** Read-time flag set when the backing blob was evicted from ArtifactStore (TTL/LRU). Never persisted. */
	expired?: boolean;
}

export interface BoardItem {
	id: number;
	board: number;
	kind: "task" | "note";
	text: string;
	/** Fields of a note or a task that others read without picking them out of its text. */
	data?: Record<string, unknown>;
	/** A task's state; "" for a note. */
	state: BoardState | "";
	/** Who posted it: an agent's id, or "owner". */
	by: string;
	trust: "owner" | "untrusted";
	/** Why the run that posted it counted as having read outside content, if it did. */
	tainted?: string;
	/** Who has the task: an agent's id. */
	holder?: string;
	/** The run (a task of pine's task list) that holds it. The claim ends with that run (or its conversation's active background commands). */
	run?: number;
	/** What became of the task: its result, why it failed, or the question it waits on. */
	result?: string;
	/** Tasks that have to be done before this one can be taken. */
	after: number[];
	/** For a note: the task it is about. */
	about?: number;
	/** Live in-place numeric progress for this task. */
	progress?: BoardProgress;
	/** File artifacts attached to this task or note (local/room boards only; refs into ArtifactStore). */
	artifacts?: BoardArtifactRef[];
	created: number;
	updated: number;
}

export interface Counts {
	open: number;
	taken: number;
	done: number;
	failed: number;
	blocked: number;
	notes: number;
}

/** The conversation a run belongs to, and the agent it runs as (a task handed on runs as another agent on the first one's board). */
export interface Who {
	agent: string;
	conversation: { agent: string; session: string };
}

/** How long a task's text, a note and a result may be, and how much a board holds. More is cut or refused. */
export const TASK_CHARS = 4000;
/** A task that holds a report to be checked in full (the check of the whole that pine posts in a swarm): cut short, the check would miss what was left out and call it missing. */
export const LONG_TASK_CHARS = 16_000;
export const NOTE_CHARS = 2000;
/** The note a conversation gives a job's sub-agents: all of them go by it, so it is kept and shown whole, up to this. */
export const JOB_NOTE_CHARS = 8000;
export const RESULT_CHARS = 4000;
export const DATA_CHARS = 2000;
export const PROGRESS_UNIT_CHARS = 24;
export const PROGRESS_LABEL_CHARS = 120;
export const MAX_ITEMS = 500;
export const MAX_BOARDS = 200;
export const MAX_BOARD_ITEM_ARTIFACTS = 20;

const BOARD_ARTIFACT_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const BOARD_SHA256_RE = /^[0-9a-f]{64}$/;
const BOARD_ARTIFACT_MAX_BYTES = 2 * 1024 * 1024 * 1024;

function cleanBoardArtifactName(raw: unknown): string {
	if (typeof raw !== "string") return "artifact";
	const base = raw.trim().replaceAll("\\", "/").split("/").filter(Boolean).pop() ?? "";
	const cleaned = base
		.replace(/[\u0000-\u001f\u007f]/g, "")
		.replace(/[<>:"/\\|?*]/g, "_")
		.replace(/^\.+/, "")
		.trim()
		.slice(0, 120);
	return cleaned || "artifact";
}

/** Validate and sanitize board item artifact references (strips host paths and active MIME types). */
export function normalizeBoardArtifacts(input: unknown): BoardArtifactRef[] {
	if (!Array.isArray(input)) return [];
	const out: BoardArtifactRef[] = [];
	const seen = new Set<string>();
	for (const entry of input) {
		if (!entry || typeof entry !== "object") continue;
		const e = entry as Record<string, unknown>;
		if (typeof e.id !== "string" || !BOARD_ARTIFACT_ID_RE.test(e.id) || seen.has(e.id)) continue;
		if (typeof e.bytes !== "number" || !Number.isFinite(e.bytes) || e.bytes < 0 || e.bytes > BOARD_ARTIFACT_MAX_BYTES) continue;
		if (typeof e.sha256 !== "string" || !BOARD_SHA256_RE.test(e.sha256.toLowerCase())) continue;
		const name = cleanBoardArtifactName(e.name);
		const mediaType =
			typeof e.mediaType === "string" && e.mediaType.trim() && !/html|svg|javascript|ecmascript/i.test(e.mediaType)
				? e.mediaType.trim().slice(0, 128)
				: "application/octet-stream";
		seen.add(e.id);
		out.push({
			id: e.id,
			name,
			mediaType,
			bytes: Math.floor(e.bytes),
			sha256: e.sha256.toLowerCase(),
			...(typeof e.fromAgent === "string" && e.fromAgent.trim() ? { fromAgent: e.fromAgent.trim().slice(0, 64) } : {}),
			...(typeof e.fromPeer === "string" && e.fromPeer.trim() ? { fromPeer: e.fromPeer.trim().slice(0, 64) } : {}),
		});
		if (out.length >= MAX_BOARD_ITEM_ARTIFACTS) break;
	}
	return out;
}

/** Merge newly attached artifact references onto existing ones, preserving order and cap without duplicates. */
export function mergeBoardArtifacts(
	existing: readonly BoardArtifactRef[] | undefined,
	added: readonly BoardArtifactRef[] | undefined,
): BoardArtifactRef[] {
	return normalizeBoardArtifacts([...(existing ?? []), ...(added ?? [])]);
}

/** Project stored artifact references for UI/API consumers, flagging evicted blobs as `expired`. */
export function projectBoardArtifacts(
	refs: readonly BoardArtifactRef[] | undefined,
	isAvailable: (id: string) => boolean,
): BoardArtifactRef[] | undefined {
	const clean = normalizeBoardArtifacts(refs);
	if (!clean.length) return undefined;
	return clean.map((ref) => (isAvailable(ref.id) ? ref : { ...ref, expired: true }));
}

const cleanProgressText = (v: unknown, max: number): string | undefined => {
	if (typeof v !== "string") return undefined;
	const cleaned = v
		.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
		.replace(/[\x00-\x1f\x7f]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, max);
	return cleaned || undefined;
};

const roundMetric = (n: number): number => (Number.isInteger(n) ? n : Math.round(n * 100) / 100);

/** Validate and normalize a board task's live progress payload. */
export function normalizeProgress(input: unknown, now = Date.now()): BoardProgress {
	if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("progress must be an object with a numeric \"current\" field");
	const raw = input as Record<string, unknown>;
	const current = Number(raw.current);
	if (typeof raw.current !== "number" || !Number.isFinite(current) || current < 0) throw new Error('"current" must be a non-negative finite number');
	let total: number | undefined;
	if (raw.total !== undefined && raw.total !== null) {
		const n = Number(raw.total);
		if (typeof raw.total !== "number" || !Number.isFinite(n) || n <= 0) throw new Error('"total" must be a positive finite number');
		total = roundMetric(n);
	}
	let etaSec: number | undefined;
	if (raw.etaSec !== undefined && raw.etaSec !== null) {
		const n = Number(raw.etaSec);
		if (typeof raw.etaSec !== "number" || !Number.isFinite(n) || n < 0) throw new Error('"etaSec" must be a non-negative finite number');
		etaSec = Math.round(n);
	}
	const unit = cleanProgressText(raw.unit, PROGRESS_UNIT_CHARS);
	const label = cleanProgressText(raw.label, PROGRESS_LABEL_CHARS);
	const updatedAt = typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) && raw.updatedAt > 0 ? Math.floor(raw.updatedAt) : now;
	return {
		current: roundMetric(current),
		...(total !== undefined ? { total } : {}),
		...(unit ? { unit } : {}),
		...(label ? { label } : {}),
		...(etaSec !== undefined ? { etaSec } : {}),
		updatedAt,
	};
}

/** Whether two progress snapshots carry identical values (ignoring `updatedAt`). */
export function sameProgress(a: BoardProgress | undefined, b: BoardProgress | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.current === b.current && a.total === b.total && a.unit === b.unit && a.label === b.label && a.etaSec === b.etaSec;
}

/** Input shape accepted by `boardOverallProgress` (all fields beyond `state` are optional for minimal callers). */
export interface BoardOverallTask {
	id?: number;
	state: string;
	progress?: Pick<BoardProgress, "current" | "total">;
	after?: readonly number[];
	created?: number;
	updated?: number;
}

/** Weighted global progress summary for a board's tasks. */
export interface BoardOverallProgress {
	done: number;
	total: number;
	/** Weighted percentage (0..100): done = 1, taken with bounded progress = clamp(current/total, 0, 1), others = 0. */
	pct: number;
}

const isTimestamp = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

/**
 * Weighted overall progress for a board's current active wave (or all tasks when all are `done`),
 * or undefined when the board has no tasks.
 *
 * When any task is non-`done` (`open`, `taken`, `blocked`, `failed`), historical `done` tasks
 * finished before the earliest active task was created are excluded unless linked into the wave
 * via `after` (transitively). When timestamps are absent on minimal inputs, no `done` tasks are
 * dropped. Reduces cleanly to `done / total` when no active task reports bounded progress.
 */
export function boardOverallProgress(tasks: readonly BoardOverallTask[]): BoardOverallProgress | undefined {
	if (!tasks.length) return undefined;
	const active = tasks.filter((t) => t.state !== "done");
	let scoped: readonly BoardOverallTask[];
	if (!active.length) {
		scoped = tasks;
	} else {
		const earliestActiveCreated = active.every((t) => isTimestamp(t.created))
			? Math.min(...active.map((t) => t.created!))
			: undefined;
		const inWave = new Set<BoardOverallTask>();
		const queue: BoardOverallTask[] = [];
		const add = (t: BoardOverallTask) => {
			if (inWave.has(t)) return;
			inWave.add(t);
			queue.push(t);
		};
		for (const t of tasks) {
			if (t.state !== "done" || earliestActiveCreated === undefined || !isTimestamp(t.updated) || t.updated >= earliestActiveCreated) {
				add(t);
			}
		}
		const byId = new Map<number, BoardOverallTask>();
		for (const t of tasks) {
			if (typeof t.id === "number" && Number.isFinite(t.id)) byId.set(t.id, t);
		}
		for (let i = 0; i < queue.length; i++) {
			const deps = queue[i]!.after;
			if (!deps?.length) continue;
			for (const depId of deps) {
				const dep = byId.get(depId);
				if (dep) add(dep);
			}
		}
		scoped = [...inWave];
	}
	const total = scoped.length;
	let done = 0;
	let weighted = 0;
	for (const t of scoped) {
		if (t.state === "done") {
			done++;
			weighted += 1;
		} else if (
			t.state === "taken" &&
			t.progress &&
			t.progress.total !== undefined &&
			Number.isFinite(t.progress.current) &&
			Number.isFinite(t.progress.total) &&
			t.progress.total > 0
		) {
			weighted += Math.max(0, Math.min(1, t.progress.current / t.progress.total));
		}
	}
	return { done, total, pct: Math.round((weighted / total) * 100) };
}

const TASK_STATE_RANK: Record<string, number> = {
	taken: 0,
	blocked: 1,
	open: 2,
	failed: 3,
	done: 4,
};

/**
 * Order board tasks active-first (`taken` -> `blocked` -> `open` -> `failed` -> `done`),
 * ascending `id` within active/non-done groups and descending `id` (newest-first) within `done`.
 * Returns a new array without mutating input.
 */
export function sortBoardTasks<T extends { id: number; state: string }>(tasks: readonly T[]): T[] {
	return [...tasks].sort((a, b) => {
		const ra = TASK_STATE_RANK[a.state] ?? 5;
		const rb = TASK_STATE_RANK[b.state] ?? 5;
		if (ra !== rb) return ra - rb;
		return a.state === "done" ? b.id - a.id : a.id - b.id;
	});
}

/** Integer percentage (0..100) for determinate progress, or undefined when `total` is absent. */
export function progressPercent(p: Pick<BoardProgress, "current" | "total">): number | undefined {
	if (p.total === undefined || p.total <= 0) return undefined;
	return Math.max(0, Math.min(100, Math.round((p.current / p.total) * 100)));
}

/** Concise ETA string ("45s", "2m 15s", "1h 12m"). */
export function formatEta(sec: number): string {
	const s = Math.max(0, Math.round(sec));
	if (s < 60) return `${s}s`;
	if (s < 3600) {
		const m = Math.floor(s / 60);
		const r = s % 60;
		return r ? `${m}m ${r}s` : `${m}m`;
	}
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	return m ? `${h}h ${m}m` : `${h}h`;
}

/** Human-readable single-line progress summary: `120/300 frames · 40% · Rendering · ETA 1m 20s`. */
export function formatProgress(p: Pick<BoardProgress, "current" | "total" | "unit" | "label" | "etaSec">, opts: { includeLabel?: boolean } = {}): string {
	const parts: string[] = [];
	const pct = progressPercent(p);
	if (p.unit === "%" && p.total === 100 && pct !== undefined) {
		parts.push(`${pct}%`);
	} else if (p.total !== undefined && p.total > 0) {
		parts.push(`${p.current}/${p.total}${p.unit ? ` ${p.unit}` : ""}`);
		if (pct !== undefined) parts.push(`${pct}%`);
	} else {
		parts.push(`${p.current}${p.unit ? ` ${p.unit}` : ""}`);
	}
	if (opts.includeLabel !== false && p.label) parts.push(p.label);
	if (p.etaSec !== undefined) parts.push(`ETA ${formatEta(p.etaSec)}`);
	return parts.join(" · ");
}

const parseProgress = (s: unknown): BoardProgress | undefined => {
	const raw = parse(s);
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	try {
		return normalizeProgress(raw);
	} catch {
		return undefined;
	}
};

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);
/** A result that is longer than a board holds says so where it ends: a bare "…" reads like the end of what the sub-agent wrote, or like a fault of whoever shows it. */
const cutResult = (s: string) => (s.length > RESULT_CHARS ? `${s.slice(0, RESULT_CHARS)}\n[pine: cut here. This answer was ${s.length} characters, and a result on a board holds ${RESULT_CHARS}: the rest is not kept. Where all of it is needed, have it written to a file.]` : s);
const parse = (s: unknown) => {
	try {
		return typeof s === "string" && s.length ? JSON.parse(s) : undefined;
	} catch {
		return undefined;
	}
};

/**
 * Whether an answer ends by asking something: its last line is a question. Emphasis, quotes and
 * brackets around it do not count; an answer that ends in a code block is no question.
 */
export function asksAtEnd(answer: string): boolean {
	const text = answer.trim();
	if (!text || text.endsWith("```")) return false;
	const last = text.split("\n").at(-1)!.replace(/[\s*_"'\u201d\u2019)\]]+$/u, "");
	return /[?\uff1f]$/u.test(last);
}

/**
 * What a check says of the work it checked: PASS or FAIL, as a line of its own (whatever emphasis is around it,
 * also after "Verdict:"). It is asked for as the last line, where a model that reasons first puts its conclusion;
 * the last such line counts, then a first or last line that begins with the word. A line that says how one rule
 * of several went ("2. Word count: PASS") is no verdict. Neither: the check is a report, and nothing follows from it.
 */
export function verdictOf(answer: string | undefined): "pass" | "fail" | undefined {
	const lines = String(answer ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
	const word = (m: RegExpExecArray | null) => (m ? (m[1].toLowerCase().startsWith("pass") ? "pass" : "fail") : undefined);
	const alone = (l: string) => word(/^[^a-z0-9]*(?:(?:final\s+)?(?:verdict|result|outcome|status)\s*[:=-]\s*)?[^a-z0-9]*(pass|fail)(?:ed|es|s)?[^a-z0-9]*$/i.exec(l));
	const starts = (l: string | undefined) => word(/^[^a-z0-9]*(?:(?:final\s+)?(?:verdict|result|outcome|status)\s*[:=-]\s*)?[^a-z0-9]*(pass|fail)(?:ed|es|s)?\b/i.exec(l ?? ""));
	for (let i = lines.length - 1; i >= 0; i--) {
		const v = alone(lines[i]);
		if (v) return v;
	}
	return starts(lines.at(-1)) ?? starts(lines[0]);
}

/**
 * How often a task is given out again because the check of its result failed. After that the check's report
 * stands, for whoever gave out the work. Once: whoever does it again is shown what the check found, which settles
 * a slip. What fails a second time is mostly a rule that can be read two ways, and a third and fourth sub-agent
 * for every piece does not settle that.
 */
export const MAX_REWORK = 1;
/** How many checks of the whole may fail one after the other on a board before no further one is made: a check that never passes is not asked a fourth time. */
export const MAX_FAILED_FINALS = 3;

/** A board's name as it is kept: lowercase letters, digits, - and _. */
export function boardName(wanted: unknown): string {
	const name = String(wanted ?? "").trim().toLowerCase().replace(/^#/, "").replace(/[\s./]+/g, "-").replace(/[^a-z0-9_-]+/g, "").slice(0, 40);
	if (!name) throw new Error('a board\'s name is a word or two: lowercase letters, digits, "-" and "_"');
	return name;
}

export class Boards {
	private db: DatabaseSync;
	/** Told after every change, with the board and what happened: the daemon publishes it. */
	onChange?: (board: Board, what: "posted" | "taken" | "released" | "settled" | "removed" | "progress", item?: BoardItem, cause?: unknown) => void;

	constructor(db: DatabaseSync) {
		this.db = db;
		db.exec(BOARD_SCHEMA);
		// Migrate existing databases that predate the live progress or artifacts columns.
		const cols = this.db.prepare("PRAGMA table_info(board_items)").all() as Array<{ name: string }>;
		if (!cols.some((c) => c.name === "progress")) this.db.exec("ALTER TABLE board_items ADD COLUMN progress TEXT");
		if (!cols.some((c) => c.name === "artifacts")) this.db.exec("ALTER TABLE board_items ADD COLUMN artifacts TEXT");
	}

	// ---- boards -------------------------------------------------------------------------------------

	get(id: number): Board | undefined {
		const row = this.db.prepare("SELECT * FROM boards WHERE id = ?").get(id);
		return row ? this.boardOf(row) : undefined;
	}

	find(scope: BoardScope, agent: string, session: string, name: string): Board | undefined {
		const row = this.db.prepare("SELECT * FROM boards WHERE scope = ? AND agent = ? AND session = ? AND name = ?").get(scope, scope === "global" ? "" : agent, scope === "local" ? session : "", name);
		return row ? this.boardOf(row) : undefined;
	}

	/** The board of that place and name, made if there is none. */
	ensure(scope: BoardScope, agent: string, session: string, name: string): Board {
		const found = this.find(scope, agent, session, name);
		if (found) return found;
		if ((this.db.prepare("SELECT COUNT(*) AS n FROM boards").get() as any).n >= MAX_BOARDS) throw new Error(`there are ${MAX_BOARDS} boards already. Remove one whose work is finished (board_remove), or ask your owner to`);
		const r = this.db.prepare("INSERT INTO boards (scope, agent, session, name, created) VALUES (?, ?, ?, ?, ?)").run(scope, scope === "global" ? "" : agent, scope === "local" ? session : "", name, Date.now());
		return this.get(Number(r.lastInsertRowid))!;
	}

	list(): Board[] {
		return this.db.prepare("SELECT * FROM boards ORDER BY id").all().map((r) => this.boardOf(r));
	}

	/** Whether a run may read and write a board: its conversation's, its agent's, or one for all agents. */
	may(board: Board, who: Who): boolean {
		if (board.scope === "global") return true;
		if (board.scope === "agent") return board.agent === who.agent;
		return board.agent === who.conversation.agent && board.session === who.conversation.session;
	}

	/** The boards a run can use. */
	visible(who: Who): Board[] {
		return this.list().filter((b) => this.may(b, who));
	}

	/**
	 * The board a run means by a name: its conversation's own without one; with one, the nearest
	 * board of that name (the conversation's, then the agent's, then one for all agents).
	 */
	resolve(who: Who, name: string): Board | undefined {
		if (!name) return this.find("local", who.conversation.agent, who.conversation.session, "");
		return this.find("local", who.conversation.agent, who.conversation.session, name) ?? this.find("agent", who.agent, "", name) ?? this.find("global", "", "", name);
	}

	counts(board: number): Counts {
		const c: Counts = { open: 0, taken: 0, done: 0, failed: 0, blocked: 0, notes: 0 };
		for (const r of this.db.prepare("SELECT kind, state, COUNT(*) AS n FROM board_items WHERE board = ? GROUP BY kind, state").all(board) as any[]) {
			if (r.kind === "note") c.notes += r.n;
			else if (r.state in c) (c as any)[r.state] += r.n;
		}
		return c;
	}

	/** Remove a board with everything on it. */
	remove(id: number): boolean {
		const board = this.get(id);
		if (!board) return false;
		this.db.prepare("DELETE FROM board_items WHERE board = ?").run(id);
		this.db.prepare("DELETE FROM boards WHERE id = ?").run(id);
		this.onChange?.(board, "removed");
		return true;
	}

	// ---- what is on a board -------------------------------------------------------------------------

	item(id: number): BoardItem | undefined {
		const row = Number.isInteger(id) ? this.db.prepare("SELECT * FROM board_items WHERE id = ?").get(id) : undefined;
		return row ? this.itemOf(row) : undefined;
	}

	items(board: number, q: { kind?: "task" | "note"; after?: number; about?: number } = {}): BoardItem[] {
		const where = ["board = ?"];
		const args: any[] = [board];
		if (q.kind) where.push("kind = ?"), args.push(q.kind);
		if (q.after !== undefined) where.push("id > ?"), args.push(q.after);
		if (q.about !== undefined) where.push("about = ?"), args.push(q.about);
		return this.db.prepare(`SELECT * FROM board_items WHERE ${where.join(" AND ")} ORDER BY id`).all(...args).map((r) => this.itemOf(r));
	}

	/** The newest item's number on a board, or 0. */
	last(board: number): number {
		return Number((this.db.prepare("SELECT MAX(id) AS n FROM board_items WHERE board = ?").get(board) as any)?.n ?? 0);
	}

	post(board: Board, o: { kind: "task" | "note"; text: string; data?: unknown; by: string; trust: "owner" | "untrusted"; tainted?: string; after?: number[]; about?: number; artifacts?: readonly BoardArtifactRef[]; cause?: unknown; long?: boolean }): BoardItem {
		const text = String(o.text ?? "").trim();
		if (!text) throw new Error(o.kind === "task" ? "a task needs a text: what is to be done, self-contained" : "a note needs a text");
		if ((this.db.prepare("SELECT COUNT(*) AS n FROM board_items WHERE board = ?").get(board.id) as any).n >= MAX_ITEMS) throw new Error(`this board holds ${MAX_ITEMS} posts, which is all it takes. Remove what is finished (board_remove with an id, or the whole board), or use a new board`);
		let data: string | null = null;
		if (o.data !== undefined && o.data !== null && o.data !== "") {
			if (typeof o.data !== "object" || Array.isArray(o.data)) throw new Error('"data" is a JSON object of fields, for example {"file": "src/a.css", "line": 12}');
			data = JSON.stringify(o.data);
			if (data.length > DATA_CHARS) throw new Error(`"data" is too long (${data.length} characters, at most ${DATA_CHARS}). Put long text into a file and name the file`);
		}
		const artifacts = normalizeBoardArtifacts(o.artifacts);
		if (artifacts.length && board.scope !== "local" && board.scope !== "agent") {
			throw new Error('artifacts can only be attached on a conversation, agent, or shared room board (scope: "local" or "agent")');
		}
		const after = [...new Set((o.after ?? []).map(Number))];
		for (const id of after) {
			const dep = this.item(id);
			if (!dep || dep.board !== board.id || dep.kind !== "task") throw new Error(`"after": there is no task #${id} on this board`);
		}
		if (o.kind === "note" && after.length) throw new Error('"after" is for a task: a note waits for nothing');
		if (o.about !== undefined) {
			const on = this.item(o.about);
			if (!on || on.board !== board.id || on.kind !== "task") throw new Error(`"on": there is no task #${o.about} on this board`);
		}
		const now = Date.now();
		const r = this.db
			.prepare("INSERT INTO board_items (board, kind, text, data, state, by, trust, tainted, after, about, artifacts, created, updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
			.run(board.id, o.kind, cut(text, o.kind === "task" ? (o.long ? LONG_TASK_CHARS : TASK_CHARS) : o.long ? JOB_NOTE_CHARS : NOTE_CHARS), data, o.kind === "task" ? "open" : "", o.by, o.trust, o.tainted ?? null, after.length ? JSON.stringify(after) : null, o.about ?? null, artifacts.length ? JSON.stringify(artifacts) : null, now, now);
		const item = this.item(Number(r.lastInsertRowid))!;
		this.onChange?.(board, "posted", item, o.cause);
		return item;
	}

	/** Replace the fields of a post (a pool's note names the tasks it is for, and a later call adds to them). */
	setData(id: number, data: Record<string, unknown>): void {
		this.db.prepare("UPDATE board_items SET data = ? WHERE id = ?").run(JSON.stringify(data), id);
	}

	/** Make an open task wait for more tasks of its board: a check of the whole comes after whatever was added while it waited. */
	waitFor(id: number, more: number[]): void {
		const item = this.item(id);
		if (!item || item.kind !== "task" || item.state !== "open") return;
		const after = [...new Set([...item.after, ...more.filter((m) => m !== id && this.item(m)?.board === item.board)])];
		if (after.length !== item.after.length) this.db.prepare("UPDATE board_items SET after = ?, updated = ? WHERE id = ?").run(JSON.stringify(after), Date.now(), id);
	}

	/** The tasks an open task still waits for: those named in `after` that are not done. */
	waitsFor(item: BoardItem, byId?: ReadonlyMap<number, BoardItem>): number[] {
		return item.after.filter((id) => {
			const dependency = byId ? byId.get(id) : this.item(id);
			return dependency && dependency.state !== "done";
		});
	}

	/** Whether a task can be taken now. */
	ready(item: BoardItem, byId?: ReadonlyMap<number, BoardItem>): boolean {
		return item.kind === "task" && item.state === "open" && !this.waitsFor(item, byId).length;
	}

	/**
	 * Take a task for a run: the one named, or the oldest that is ready. One synchronous step, so two
	 * runs that ask at once never both get it. `from` narrows which tasks count as ready (a run takes
	 * only what it may follow). Returns the task, or a sentence saying why there is none.
	 */
	claim(board: Board, o: { id?: number; holder: string; run: number; from?: (item: BoardItem) => boolean; cause?: unknown }): BoardItem | string {
		let item: BoardItem | undefined;
		if (o.id !== undefined) {
			item = this.item(o.id);
			if (!item || item.board !== board.id || item.kind !== "task") return `there is no task #${o.id} on this board`;
			if (item.state === "taken") return item.run === o.run ? `you have task #${item.id} already` : `task #${item.id} is taken by ${item.holder ?? "another run"}. Take another one`;
			if (item.state !== "open") return `task #${item.id} is ${item.state} already`;
			const waits = this.waitsFor(item);
			if (waits.length) return `task #${item.id} waits for ${waits.map((w) => `#${w}`).join(", ")}, which ${waits.length === 1 ? "is" : "are"} not done yet`;
			if (o.from && !o.from(item)) return `task #${item.id} cannot be taken by this run`;
		} else {
			const tasks = this.items(board.id, { kind: "task" });
			const byId = new Map(tasks.map((t) => [t.id, t]));
			item = tasks.find((t) => this.ready(t, byId) && (o.from?.(t) ?? true));
			if (!item) return "no task on this board is ready to be taken";
		}
		const now = Date.now();
		// (The state is checked once more where it is written: nothing ran in between, and nothing may.)
		const done = this.db.prepare("UPDATE board_items SET state = 'taken', holder = ?, run = ?, updated = ? WHERE id = ? AND state = 'open'").run(o.holder, o.run, now, item.id);
		if (!done.changes) return `task #${item.id} was taken a moment ago. Take another one`;
		const taken = this.item(item.id)!;
		this.onChange?.(board, "taken", taken, o.cause);
		return taken;
	}

	/**
	 * Say what became of a task. `run` is the run that says so: only the run that holds a task settles
	 * it, and the owner (no run) settles any. A blocked task waits for an answer; `reopen` puts it back.
	 */
	settle(id: number, outcome: "done" | "failed" | "blocked", result: string, o: { run?: number; tainted?: string; untrusted?: boolean; artifacts?: readonly BoardArtifactRef[]; cause?: unknown } = {}): BoardItem {
		const item = this.item(id);
		if (!item || item.kind !== "task") throw new Error(`there is no task #${id}`);
		if (o.run !== undefined && !(item.state === "taken" && item.run === o.run)) throw new Error(item.state === "taken" ? `task #${id} is taken by ${item.holder ?? "another run"}, not by you` : `task #${id} is ${item.state}: take it first (board_claim) and then say what became of it`);
		const board = this.get(item.board);
		const added = normalizeBoardArtifacts(o.artifacts);
		if (added.length && board?.scope !== "local" && board?.scope !== "agent") {
			throw new Error('artifacts can only be attached on a conversation, agent, or shared room board (scope: "local" or "agent")');
		}
		const merged = added.length ? mergeBoardArtifacts(item.artifacts, added) : item.artifacts;
		// What a run that read outside content wrote as the result is marked like a post of its own.
		this.db
			.prepare("UPDATE board_items SET state = ?, result = ?, run = NULL, progress = CASE WHEN ? = 'done' THEN NULL ELSE progress END, artifacts = ?, tainted = COALESCE(tainted, ?), trust = CASE WHEN ? THEN 'untrusted' ELSE trust END, updated = ? WHERE id = ?")
			.run(outcome, cutResult(String(result ?? "").trim()) || null, outcome, merged?.length ? JSON.stringify(merged) : null, o.tainted ?? null, o.untrusted ? 1 : 0, Date.now(), id);
		const settled = this.item(id)!;
		if (board) this.onChange?.(board, "settled", settled, o.cause);
		return settled;
	}

	/**
	 * Update or clear live numeric progress in place on a task without posting append-only notes.
	 * When `run` is supplied, only the run holding the task may update it.
	 */
	setProgress(id: number, progress: BoardProgress | null, o: { run?: number; tainted?: string; untrusted?: boolean; cause?: unknown } = {}): BoardItem {
		const item = this.item(id);
		if (!item || item.kind !== "task") throw new Error(`there is no task #${id}`);
		if (o.run !== undefined && !(item.state === "taken" && item.run === o.run)) {
			throw new Error(item.state === "taken" ? `task #${id} is taken by ${item.holder ?? "another run"}, not by you` : `task #${id} is ${item.state}: take it first (board_claim) before reporting progress`);
		}
		const normalized = progress === null ? null : normalizeProgress(progress);
		const now = normalized?.updatedAt ?? Date.now();
		this.db
			.prepare("UPDATE board_items SET progress = ?, tainted = COALESCE(tainted, ?), trust = CASE WHEN ? THEN 'untrusted' ELSE trust END, updated = ? WHERE id = ?")
			.run(normalized ? JSON.stringify(normalized) : null, normalized ? (o.tainted ?? null) : null, normalized && o.untrusted ? 1 : 0, now, id);
		const updated = this.item(id)!;
		const board = this.get(item.board);
		if (board) this.onChange?.(board, "progress", updated, o.cause);
		return updated;
	}

	/** Transfer an already-taken claim to a follow-up run of the same conversation (e.g. background wake-up turn). */
	transferClaim(id: number, run: number): boolean {
		const done = this.db.prepare("UPDATE board_items SET run = ? WHERE id = ? AND state = 'taken'").run(run, id);
		return Number(done.changes) > 0;
	}

	/** Put a task back for anyone to take: given up by the run that had it, taken back by the owner, or answered after it was blocked. */
	reopen(id: number, o: { run?: number; cause?: unknown } = {}): BoardItem {
		const item = this.item(id);
		if (!item || item.kind !== "task") throw new Error(`there is no task #${id}`);
		if (o.run !== undefined && !(item.state === "taken" && item.run === o.run)) throw new Error(`task #${id} is not yours to give back`);
		this.db.prepare("UPDATE board_items SET state = 'open', holder = NULL, run = NULL, result = NULL, progress = NULL, updated = ? WHERE id = ?").run(Date.now(), id);
		const open = this.item(id)!;
		const board = this.get(item.board);
		if (board) this.onChange?.(board, "released", open, o.cause);
		return open;
	}

	/**
	 * Answer the question a task waits on: the answer goes into the task's notes, with the question it
	 * answers in `data.question` (`reopen` clears it from the task), and the task is open again for whoever
	 * takes it next.
	 */
	answer(id: number, answer: string, o: { by: string; trust: "owner" | "untrusted"; tainted?: string; cause?: unknown }): BoardItem {
		const item = this.item(id);
		const board = item && this.get(item.board);
		if (!item || !board || item.kind !== "task") throw new Error(`there is no task #${id}`);
		const text = String(answer ?? "").trim();
		if (!text) throw new Error("give the answer");
		// The note is the answer, and says in a field which question it answers: whoever shows it can set the two apart.
		// Copying the blocked task's question into the note carries its taint and untrusted origin along (Rule 14).
		const tainted = o.tainted ?? (item.result ? item.tainted : undefined);
		const trust: "owner" | "untrusted" = o.trust === "untrusted" || (item.result && item.trust === "untrusted") ? "untrusted" : o.trust;
		this.post(board, { kind: "note", text, ...(item.result ? { data: { question: item.result.length > 600 ? `${item.result.slice(0, 600)}…` : item.result } } : {}), by: o.by, trust, tainted, about: item.id, cause: o.cause });
		return this.reopen(id, { cause: o.cause });
	}

	/**
	 * The check of a task's result failed (`data.check` of the check names the task): the task is given out
	 * again with what the check found as a note about it, and the check waits for it once more. At most
	 * MAX_REWORK times for a task; after that, and for a check that is no task's alone, nothing happens here
	 * and the check's report stands. Returns whether the work was given out again.
	 */
	rework(check: BoardItem, o: { by: string; trust: "owner" | "untrusted"; tainted?: string; cause?: unknown }): boolean {
		const work = typeof check.data?.check === "number" ? this.item(check.data.check) : undefined;
		const board = work && this.get(work.board);
		if (!work || !board || work.board !== check.board || work.kind !== "task" || work.state !== "done" || check.state !== "done") return false;
		const rounds = Number(work.data?.reworked ?? 0);
		if (rounds >= MAX_REWORK) return false;
		const was = work.result ? `\n\nWhat the sub-agent before you answered:\n${cut(work.result, 600)}` : "";
		// Both the check's report and the earlier result are embedded in the note, so their taint/trust must carry over (Rule 14).
		const tainted = o.tainted ?? check.tainted ?? work.tainted;
		const trust: "owner" | "untrusted" = o.trust === "untrusted" || check.trust === "untrusted" || work.trust === "untrusted" ? "untrusted" : o.trust;
		// (The task is done again, as it stands: a task that was to look and report is not turned into one that changes
		// what it looked at because a check found its report wrong.)
		this.post(board, { kind: "note", text: `A sub-agent did this task before you, and a check found its result wrong or incomplete. Do the task again, as it is written, and get right what the check found. The task has not changed: change files only where the task itself says to (files it had you write are as that sub-agent left them).\n\nWhat the check found:\n${cut(check.result ?? "", 1200)}${was}`, data: { rework: rounds + 1 }, by: o.by, trust, tainted, about: work.id, cause: o.cause });
		this.setData(work.id, { ...(work.data ?? {}), reworked: rounds + 1 });
		this.reopen(work.id, { cause: o.cause });
		this.reopen(check.id, { cause: o.cause });
		return true;
	}

	/** The tasks a run of pine's holds right now. When the run ends, the daemon settles or gives back each: nothing stays taken for ever. */
	heldBy(run: number): BoardItem[] {
		return this.db.prepare("SELECT * FROM board_items WHERE run = ? AND state = 'taken' ORDER BY id").all(run).map((r) => this.itemOf(r));
	}

	/** At the daemon's start: a task held by a run that is no longer running is open again. */
	releaseStale(running: (run: number) => boolean): number {
		const held = this.db.prepare("SELECT id, run FROM board_items WHERE state = 'taken'").all() as Array<{ id: number; run: number | null }>;
		const stale = held.filter((h) => h.run === null || !running(h.run));
		for (const h of stale) this.reopen(h.id);
		return stale.length;
	}

	removeItem(id: number): boolean {
		const item = this.item(id);
		if (!item) return false;
		// A note about a task goes with it, and nothing waits for a task that is gone.
		this.db.prepare("DELETE FROM board_items WHERE id = ? OR about = ?").run(id, id);
		for (const other of this.items(item.board, { kind: "task" })) {
			if (other.after.includes(id)) this.db.prepare("UPDATE board_items SET after = ? WHERE id = ?").run(JSON.stringify(other.after.filter((a) => a !== id)), other.id);
		}
		const board = this.get(item.board);
		if (board) this.onChange?.(board, "removed", item);
		return true;
	}

	// ---- what goes with a conversation or an agent --------------------------------------------------

	/** A conversation is forgotten or removed: its boards go with it. */
	dropConversation(agent: string, session: string): number {
		const gone = this.list().filter((b) => b.scope === "local" && b.agent === agent && b.session === session);
		for (const b of gone) this.remove(b.id);
		return gone.length;
	}

	/** An agent is removed: its boards go, and so does every post under its name on a board for all agents. */
	dropAgent(agent: string): void {
		for (const b of this.list().filter((x) => x.scope !== "global" && x.agent === agent)) this.remove(b.id);
		const rest = (this.db.prepare("SELECT id FROM board_items WHERE by = ?").all(agent) as any[]).map((r) => r.id as number);
		for (const id of rest) this.removeItem(id);
		this.db.prepare("UPDATE board_items SET state = 'open', holder = NULL, run = NULL WHERE holder = ? AND state = 'taken'").run(agent);
		this.db.prepare("UPDATE board_items SET holder = NULL WHERE holder = ?").run(agent);
	}

	renameAgent(from: string, to: string): void {
		this.db.prepare("UPDATE boards SET agent = ? WHERE agent = ?").run(to, from);
		this.db.prepare("UPDATE board_items SET by = ? WHERE by = ?").run(to, from);
		this.db.prepare("UPDATE board_items SET holder = ? WHERE holder = ?").run(to, from);
	}

	renameConversation(agent: string, from: string, to: string): void {
		this.db.prepare("UPDATE boards SET session = ? WHERE scope = 'local' AND agent = ? AND session = ?").run(to, agent, from);
	}

	/** Take a secret out of what is on the boards (see Bus.scrub). */
	scrub(secret: string): void {
		if (secret.length < 8) return;
		for (const col of ["text", "data", "result", "progress"]) this.db.prepare(`UPDATE board_items SET ${col} = replace(${col}, ?, '[redacted]') WHERE instr(${col}, ?) > 0`).run(secret, secret);
	}

	private boardOf(r: any): Board {
		return { id: r.id, scope: r.scope, agent: r.agent, session: r.session, name: r.name, created: r.created };
	}

	private itemOf(r: any): BoardItem {
		const after = parse(r.after);
		const progress = parseProgress(r.progress);
		const artifacts = normalizeBoardArtifacts(parse(r.artifacts));
		return {
			id: r.id, board: r.board, kind: r.kind, text: r.text, data: parse(r.data), state: r.state, by: r.by, trust: r.trust === "untrusted" ? "untrusted" : "owner",
			tainted: r.tainted ?? undefined, holder: r.holder ?? undefined, run: r.run ?? undefined, result: r.result ?? undefined,
			after: Array.isArray(after) ? after.map(Number) : [], about: r.about ?? undefined, ...(progress ? { progress } : {}), ...(artifacts.length ? { artifacts } : {}), created: r.created, updated: r.updated,
		};
	}
}
