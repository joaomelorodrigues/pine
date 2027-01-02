import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { silent } from "./silent.ts";
import type { AskedQuestion, PineEvent, PublishOptions, Task, TaskStatus, Trust } from "./types.ts";
import { attachedFiles } from "./attached.ts";
import { errText, matchesAny, promptTopic, stripPromptSuffixes, topicMatches, type Logger } from "./util.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, topic TEXT NOT NULL, source TEXT NOT NULL,
  payload TEXT, cause INTEGER, hops INTEGER NOT NULL DEFAULT 0, reply TEXT, trust TEXT NOT NULL DEFAULT 'untrusted'
);
CREATE INDEX IF NOT EXISTS events_topic ON events(topic, id);
CREATE INDEX IF NOT EXISTS events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS events_cause ON events(cause) WHERE cause IS NOT NULL;
CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT, ts INTEGER NOT NULL, source TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, agent TEXT NOT NULL, session TEXT NOT NULL, kind TEXT NOT NULL, prompt TEXT NOT NULL,
  status TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, started INTEGER, finished INTEGER,
  result TEXT, error TEXT, event INTEGER, hops INTEGER NOT NULL DEFAULT 0, parent INTEGER, depth INTEGER NOT NULL DEFAULT 0,
  reply TEXT, meta TEXT
);
CREATE INDEX IF NOT EXISTS tasks_status ON tasks(status, id);
CREATE INDEX IF NOT EXISTS tasks_agent_session ON tasks(agent, session, id);
CREATE INDEX IF NOT EXISTS tasks_messages ON tasks(agent, session, id)
  WHERE parent IS NULL AND (kind = 'prompt' OR (kind = 'event' AND reply IS NOT NULL));
CREATE INDEX IF NOT EXISTS tasks_peer_messages ON tasks(agent, session, id) WHERE parent IS NULL AND kind = 'delegate';
CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(parent);
CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, task INTEGER NOT NULL, at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'open',
  answer TEXT, by TEXT, message INTEGER, created INTEGER NOT NULL, decided INTEGER, UNIQUE (task, at)
);
CREATE INDEX IF NOT EXISTS questions_state ON questions(state, task);
CREATE VIRTUAL TABLE IF NOT EXISTS tasks_fts USING fts5(
  prompt, result, content='tasks', content_rowid='id', tokenize='porter unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS tasks_fts_ai AFTER INSERT ON tasks BEGIN
  INSERT INTO tasks_fts(rowid, prompt, result) VALUES (new.id, new.prompt, COALESCE(new.result, ''));
END;
CREATE TRIGGER IF NOT EXISTS tasks_fts_ad AFTER DELETE ON tasks BEGIN
  INSERT INTO tasks_fts(tasks_fts, rowid, prompt, result) VALUES ('delete', old.id, old.prompt, COALESCE(old.result, ''));
END;
CREATE TRIGGER IF NOT EXISTS tasks_fts_au AFTER UPDATE OF prompt, result ON tasks BEGIN
  INSERT INTO tasks_fts(tasks_fts, rowid, prompt, result) VALUES ('delete', old.id, old.prompt, COALESCE(old.result, ''));
  INSERT INTO tasks_fts(rowid, prompt, result) VALUES (new.id, new.prompt, COALESCE(new.result, ''));
END;
`;

/** The task `t` is in a conversation the owner writes in (`ownerWrites`): only there is a question kept, listed and settled. */
const OWNER_WRITES = "instr(t.session, '~') = 0 AND substr(t.session, 1, 1) != '_'";

function tx<T>(db: DatabaseSync, fn: () => T): T {
	db.exec("BEGIN");
	try {
		const out = fn();
		db.exec("COMMIT");
		return out;
	} catch (e) {
		db.exec("ROLLBACK");
		throw e;
	}
}

export function openDb(dataDir: string): DatabaseSync {
	fs.mkdirSync(dataDir, { recursive: true });
	const db = new DatabaseSync(path.join(dataDir, "pine.db"));
	db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;");
	const questions = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'questions'").get());
	const hadFts = Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tasks_fts'").get());
	db.exec(SCHEMA);
	// Questions asked before they had a table of their own: those of each conversation's latest turn, which were open then.
	if (!questions) db.exec(`INSERT OR IGNORE INTO questions (task, at, created) SELECT t.id, j.key, COALESCE(json_extract(j.value, '$.when'), t.started, t.created) FROM tasks t, json_each(t.meta, '$.asked') j WHERE ${OWNER_WRITES} AND t.id IN (SELECT MAX(id) FROM tasks WHERE (parent IS NULL OR kind = 'thread') AND json_extract(meta, '$.steered') IS NULL GROUP BY agent, session)`);
	if (!hadFts) db.exec("INSERT INTO tasks_fts(tasks_fts) VALUES('rebuild');");
	return db;
}

/**
 * Give back to the system what the database no longer uses: deleting rows only frees pages inside
 * the file. Done when a quarter of it is free (and that is worth the while), since it rewrites the
 * file. Returns whether it did.
 */
export function compact(db: DatabaseSync): boolean {
	const free = Number((db.prepare("PRAGMA freelist_count").get() as any)?.freelist_count ?? 0);
	const pages = Number((db.prepare("PRAGMA page_count").get() as any)?.page_count ?? 0);
	if (free < 256 || free * 4 < pages) return false;
	db.exec("VACUUM");
	db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
	return true;
}

/**
 * Narrow the events read for a topic: an exact topic by `=`, a pattern by its literal prefix
 * (`a/#` covers `a` itself too; `#` and `+/x` have none). A pattern still has to be matched after.
 */
function topicFilter(topic?: string): { sql: string; arg: string } | undefined {
	if (!topic) return undefined;
	if (!/[+#]/.test(topic)) return { sql: "topic = ?", arg: topic };
	let prefix = topic.split(/[+#]/)[0];
	if (`${prefix}#` === topic) prefix = prefix.replace(/\/$/, "");
	return prefix ? { sql: "topic LIKE ? ESCAPE '\\'", arg: `${prefix.replace(/[\\%_]/g, "\\$&")}%` } : undefined;
}

const parse = (s: unknown) => (typeof s === "string" && s.length ? JSON.parse(s) : undefined);

type Handler = (event: PineEvent) => void | Promise<void>;

/** Append-only event log with in-process subscriptions. Everything that happens goes through here. */
export class Bus {
	private db: DatabaseSync;
	private log: Logger;
	private insertStmt: ReturnType<DatabaseSync["prepare"]>;
	private getStmt: ReturnType<DatabaseSync["prepare"]>;
	private subs = new Set<{ patterns: string[]; handler: Handler; name: string }>();
	private pending = new Set<Promise<void>>();
	private nextSeq = 0;
	/** Applied to every payload before it is stored or delivered. */
	redact?: <T>(payload: T) => T;

	constructor(db: DatabaseSync, log: Logger) {
		this.db = db;
		this.log = log;
		this.insertStmt = db.prepare("INSERT INTO events (ts, topic, source, payload, cause, hops, reply, trust) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
		this.getStmt = db.prepare("SELECT * FROM events WHERE id = ?");
	}

	/**
	 * Take a secret out of what is already stored. A token the owner typed into a conversation
	 * ("here is the bot's token") was in events and tasks before anyone knew it was one.
	 */
	scrub(secret: string): void {
		if (secret.length < 8) return;
		const escaped = JSON.stringify(secret).slice(1, -1);
		const scrubValue = (v: unknown): unknown => {
			if (typeof v === "string") return v.includes(secret) ? v.split(secret).join("[redacted]") : v;
			if (Array.isArray(v)) return v.map(scrubValue);
			if (v && typeof v === "object") {
				const out: Record<string, unknown> = {};
				for (const [k, val] of Object.entries(v)) out[k] = scrubValue(val);
				return out;
			}
			return v;
		};
		const scrubJson = (raw: string): string => {
			try {
				return JSON.stringify(scrubValue(JSON.parse(raw)));
			} catch {
				return raw.split(secret).join("[redacted]").split(escaped).join("[redacted]");
			}
		};
		tx(this.db, () => {
			const evRows = this.db.prepare("SELECT id, payload FROM events WHERE instr(payload, ?) > 0 OR instr(payload, ?) > 0").all(secret, escaped) as Array<{ id: number; payload: string }>;
			const updEv = this.db.prepare("UPDATE events SET payload = ? WHERE id = ?");
			for (const r of evRows) updEv.run(scrubJson(r.payload), r.id);

			for (const col of ["prompt", "result", "error"]) this.db.prepare(`UPDATE tasks SET ${col} = replace(${col}, ?, '[redacted]') WHERE instr(${col}, ?) > 0`).run(secret, secret);
			const metaRows = this.db.prepare("SELECT id, meta FROM tasks WHERE instr(meta, ?) > 0 OR instr(meta, ?) > 0").all(secret, escaped) as Array<{ id: number; meta: string }>;
			const updMeta = this.db.prepare("UPDATE tasks SET meta = ? WHERE id = ?");
			for (const r of metaRows) updMeta.run(scrubJson(r.meta), r.id);

			this.db.prepare("UPDATE questions SET answer = replace(answer, ?, '[redacted]') WHERE instr(answer, ?) > 0").run(secret, secret);
			// Messages that were taken back wait in private storage for a redo (src/undo.ts): they are tasks all the same.
			const kvRows = this.db.prepare("SELECT key, value FROM kv WHERE substr(key, 1, 7) = 'undone:' AND (instr(value, ?) > 0 OR instr(value, ?) > 0)").all(secret, escaped) as Array<{ key: string; value: string }>;
			const updKv = this.db.prepare("UPDATE kv SET value = ? WHERE key = ?");
			for (const r of kvRows) updKv.run(scrubJson(r.value), r.key);
		});
	}

	publish(topic: string, payload: unknown = null, opts: PublishOptions = {}): PineEvent {
		if (!topic || /[+#]/.test(topic)) throw new Error(`invalid topic: ${JSON.stringify(topic)}`);
		const cause = opts.cause ?? undefined;
		const event: PineEvent = {
			id: 0,
			seq: ++this.nextSeq,
			ts: Date.now(),
			topic,
			source: opts.source ?? "pine",
			payload,
			cause: cause?.id || undefined,
			hops: (cause?.hops ?? 0) + (opts.hop ? 1 : 0),
			reply: opts.reply,
			trust: opts.trust ?? "untrusted",
		};
		if (this.redact) event.payload = this.redact(event.payload);
		if (opts.persist !== false) {
			const r = this.insertStmt.run(event.ts, topic, event.source, JSON.stringify(event.payload ?? null), event.cause ?? null, event.hops, event.reply ? JSON.stringify(event.reply) : null, event.trust);
			event.id = Number(r.lastInsertRowid);
		}
		for (const sub of this.subs) {
			if (!matchesAny(sub.patterns, topic)) continue;
			const p = Promise.resolve()
				.then(() => sub.handler(event))
				.catch((e) => this.log.error(`subscriber ${sub.name} failed on ${topic}`, errText(e)))
				.finally(() => this.pending.delete(p));
			this.pending.add(p);
		}
		return event;
	}

	/** Handlers run asynchronously after publish() returns; a throwing handler is logged, never rethrown. */
	subscribe(pattern: string | string[], handler: Handler, name = "anonymous"): () => void {
		// Each subscription runs once, even if several of its patterns match.
		const sub = { patterns: Array.isArray(pattern) ? [...pattern] : [pattern], handler, name };
		this.subs.add(sub);
		return () => void this.subs.delete(sub);
	}

	/** Resolve with the next event matching `pattern` (and `filter`), or reject after `timeoutMs`. */
	waitFor(pattern: string, filter: (e: PineEvent) => boolean = () => true, timeoutMs = 10_000): Promise<PineEvent> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				off();
				reject(new Error(`no event on ${pattern} within ${timeoutMs} ms`));
			}, timeoutMs);
			let settled = false;
			const off = this.subscribe(pattern, (e) => {
				if (settled) return;
				try {
					if (!filter(e)) return;
					resolve(e);
				} catch (err) {
					reject(err);
				}
				settled = true;
				clearTimeout(timer);
				off();
			});
		});
	}

	/** Wait until every handler started so far has finished. */
	async drain(): Promise<void> {
		while (this.pending.size) await Promise.allSettled([...this.pending]);
	}

	get(id: number): PineEvent | undefined {
		const row = this.getStmt.get(id);
		return row ? this.fromRow(row) : undefined;
	}

	query(q: { topic?: string; after?: number; limit?: number; trace?: number; allowTopic?: (topic: string) => boolean; allow?: (event: PineEvent) => boolean } = {}): PineEvent[] {
		if (q.trace !== undefined && (!Number.isSafeInteger(q.trace) || q.trace < 1)) return [];
		const fallback = q.trace !== undefined ? 1000 : 100;
		const n = q.limit ?? fallback;
		const limit = Number.isNaN(n) ? fallback : Math.min(Math.max(Math.floor(n), 0), 1000);
		if (!limit) return [];
		const where: string[] = [];
		const args: (string | number)[] = [];
		let cte = "";
		if (q.trace !== undefined) {
			// Walk causal descendants from the requested event; UNION stops cleanly if a cycle ever exists.
			cte = "WITH RECURSIVE tree(id) AS (SELECT id FROM events WHERE id = ? UNION SELECT e.id FROM events e JOIN tree t ON e.cause = t.id) ";
			where.push("id IN (SELECT id FROM tree)");
			args.push(q.trace);
		}
		if (q.after !== undefined) {
			where.push("id > ?");
			args.push(q.after);
		}
		const filter = topicFilter(q.topic);
		if (filter) {
			where.push(filter.sql);
			args.push(filter.arg);
		}
		const asc = q.after !== undefined || q.trace !== undefined;
		const tail = `${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id ${asc ? "ASC" : "DESC"}`;
		const pattern = q.topic && q.topic !== "#" && /[+#]/.test(q.topic) ? q.topic : undefined;
		let events: PineEvent[];
		if (!pattern && !q.allowTopic && !q.allow) events = Array.from(this.db.prepare(`${cte}SELECT * FROM events${tail} LIMIT ?`).iterate(...args, limit), (r) => this.fromRow(r));
		else {
			// No fixed scan window: rows that do not match are skipped, however many there are, and
			// only their id and topic are read; payloads are loaded only for matching rows.
			events = [];
			for (const r of this.db.prepare(`${cte}SELECT id, topic FROM events${tail}`).iterate(...args) as Iterable<{ id: number; topic: string }>) {
				if (pattern && !topicMatches(pattern, r.topic)) continue;
				if (q.allowTopic && !q.allowTopic(r.topic)) continue;
				const e = this.get(r.id);
				if (!e || (q.allow && !q.allow(e))) continue;
				events.push(e);
				if (events.length >= limit) break;
			}
		}
		return asc ? events : events.reverse();
	}

	prune(olderThanMs: number): number {
		return Number(this.db.prepare("DELETE FROM events WHERE ts < ?").run(Date.now() - olderThanMs).changes);
	}

	/** The first and last id stored, or `undefined` when nothing is. */
	bounds(): { min: number; max: number } | undefined {
		// SQLite scans the whole log for min and max in one aggregate. Read the two ends separately.
		const r = this.db.prepare("SELECT (SELECT min(id) FROM events) AS min, (SELECT max(id) FROM events) AS max").get() as { min: number | null; max: number | null } | undefined;
		return r?.max == null || r.min == null ? undefined : { min: Number(r.min), max: Number(r.max) };
	}

	/**
	 * One page of the stored events after `after` whose topic matches, oldest first. `cursor` is the last id looked at,
	 * matched or not, so a pattern that matches little still moves on; `done` once nothing is left to look at.
	 */
	replayPage(after: number, topic: string, size = 500, through = Number.MAX_SAFE_INTEGER): { events: PineEvent[]; cursor: number; done: boolean } {
		// Exact topics use the topic index. For wildcards, limit the scan before matching:
		// a sparse LIKE filter can scan the entire log before LIMIT takes effect.
		const exact = !/[+#]/.test(topic);
		const match = !exact && topic !== "#";
		const rows = this.db.prepare(`SELECT ${match ? "id, topic" : "*"} FROM events WHERE id > ? AND id <= ?${exact ? " AND topic = ?" : ""} ORDER BY id LIMIT ?`);
		const events: PineEvent[] = [];
		let cursor = after;
		let scanned = 0;
		let bytes = 0;
		for (const r of rows.iterate(after, through, ...(exact ? [topic] : []), size)) {
			cursor = Number(r.id);
			scanned++;
			if (match && !topicMatches(topic, r.topic as string)) continue;
			const row = match ? this.getStmt.get(cursor) : r;
			if (!row) continue;
			events.push(this.fromRow(row));
			// Don't hold hundreds of images while the socket drains. Always advance by at least one event.
			bytes += Buffer.byteLength(String(row.payload ?? "")) + Buffer.byteLength(String(row.reply ?? ""));
			if (bytes >= 4 * 1024 * 1024) return { events, cursor, done: cursor === through };
		}
		return { events, cursor, done: scanned < size || cursor === through };
	}

	private fromRow(r: any): PineEvent {
		return { id: r.id, ts: r.ts, topic: r.topic, source: r.source, payload: parse(r.payload) ?? null, cause: r.cause ?? undefined, hops: r.hops, reply: parse(r.reply), trust: r.trust === "owner" ? "owner" : "untrusted" };
	}
}

/** Shared world state: small JSON values under slash-separated keys. Every write is also an event on `state/<key>`. */
export class State {
	private db: DatabaseSync;
	private bus: Bus;
	private getStmt: ReturnType<DatabaseSync["prepare"]>;
	private setStmt: ReturnType<DatabaseSync["prepare"]>;

	constructor(db: DatabaseSync, bus: Bus) {
		this.db = db;
		this.bus = bus;
		this.getStmt = db.prepare("SELECT value FROM state WHERE key = ?");
		this.setStmt = db.prepare("INSERT INTO state (key, value, ts, source) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, ts = excluded.ts, source = excluded.source");
	}

	get<T = unknown>(key: string): T | undefined {
		return parse(this.getStmt.get(key)?.value) as T | undefined;
	}

	/** The `state/<key>` event carries the writer's trust: "untrusted" unless the caller vouches for it. */
	set(key: string, value: unknown, opts: { source?: string; cause?: PineEvent | null; trust?: Trust } = {}): void {
		if (!key || /[+#]/.test(key)) throw new Error(`invalid state key: ${JSON.stringify(key)}`);
		const previous = this.getStmt.get(key)?.value;
		const next = JSON.stringify(value ?? undefined);
		const source = opts.source ?? "pine";
		if (value === undefined || value === null) this.db.prepare("DELETE FROM state WHERE key = ?").run(key);
		else this.setStmt.run(key, next, Date.now(), source);
		if (previous !== next) this.bus.publish(`state/${key}`, { value: value ?? null, previous: parse(previous) ?? null }, { source, cause: opts.cause, hop: Boolean(opts.cause), trust: opts.trust });
	}

	list(patterns: string | string[] = "#"): Array<{ key: string; value: unknown; ts: number; source: string }> {
		const list = Array.isArray(patterns) ? patterns : [patterns];
		const out: Array<{ key: string; value: unknown; ts: number; source: string }> = [];
		for (const r of this.db.prepare("SELECT * FROM state ORDER BY key").iterate()) {
			if (matchesAny(list, r.key as string)) out.push({ key: r.key as string, value: parse(r.value), ts: r.ts as number, source: r.source as string });
		}
		return out;
	}
}

/** Exclusive upper bound for an indexed UTF-8 text prefix range scan, or undefined if not representable safely. */
function prefixBound(prefix: string): string | undefined {
	if (!prefix) return undefined;
	const last = prefix.charCodeAt(prefix.length - 1);
	// Surrogates (0xD800..0xDFFF) and 0xFFFF could cross UTF-8 ordering boundaries; fall back to substr for those.
	if (last >= 0xd7ff) return undefined;
	return prefix.slice(0, -1) + String.fromCharCode(last + 1);
}

/** Private key-value storage for sources and the daemon (cursors, last-run times). No events. */
export class Kv {
	private db: DatabaseSync;
	private getStmt: ReturnType<DatabaseSync["prepare"]>;
	private setStmt: ReturnType<DatabaseSync["prepare"]>;
	private forgetRangeStmt: ReturnType<DatabaseSync["prepare"]>;
	private forgetSubstrStmt: ReturnType<DatabaseSync["prepare"]>;
	private keysRangeStmt: ReturnType<DatabaseSync["prepare"]>;
	private keysSubstrStmt: ReturnType<DatabaseSync["prepare"]>;
	private entriesRangeStmt: ReturnType<DatabaseSync["prepare"]>;
	private entriesSubstrStmt: ReturnType<DatabaseSync["prepare"]>;
	constructor(db: DatabaseSync) {
		this.db = db;
		this.getStmt = db.prepare("SELECT value FROM kv WHERE key = ?");
		this.setStmt = db.prepare("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
		this.forgetRangeStmt = db.prepare("DELETE FROM kv WHERE key >= ? AND key < ?");
		this.forgetSubstrStmt = db.prepare("DELETE FROM kv WHERE substr(key, 1, length(?)) = ?");
		this.keysRangeStmt = db.prepare("SELECT key FROM kv WHERE key >= ? AND key < ? ORDER BY key");
		this.keysSubstrStmt = db.prepare("SELECT key FROM kv WHERE substr(key, 1, length(?)) = ? ORDER BY key");
		this.entriesRangeStmt = db.prepare("SELECT key, value FROM kv WHERE key >= ? AND key < ? ORDER BY key");
		this.entriesSubstrStmt = db.prepare("SELECT key, value FROM kv WHERE substr(key, 1, length(?)) = ? ORDER BY key");
	}
	get<T = unknown>(key: string): T | undefined {
		const row = this.getStmt.get(key) as any;
		return row ? (parse(row.value) as T) : undefined;
	}
	set(key: string, value: unknown): void {
		this.setStmt.run(key, JSON.stringify(value));
	}
	delete(key: string): void {
		this.db.prepare("DELETE FROM kv WHERE key = ?").run(key);
	}
	/** Remove every entry whose key starts with a prefix. */
	forget(prefix: string): void {
		const bound = prefixBound(prefix);
		if (bound !== undefined) this.forgetRangeStmt.run(prefix, bound);
		else this.forgetSubstrStmt.run(prefix, prefix);
	}
	/** The keys that start with a prefix. */
	keys(prefix: string): string[] {
		const bound = prefixBound(prefix);
		const rows = (bound !== undefined ? this.keysRangeStmt.all(prefix, bound) : this.keysSubstrStmt.all(prefix, prefix)) as any[];
		return rows.map((r) => r.key);
	}
	/** Every [key, value] entry whose key starts with a prefix, in key order. */
	entries<T = unknown>(prefix: string): Array<[string, T]> {
		const bound = prefixBound(prefix);
		const rows = (bound !== undefined ? this.entriesRangeStmt.all(prefix, bound) : this.entriesSubstrStmt.all(prefix, prefix)) as any[];
		return rows.map((r) => [r.key as string, parse(r.value) as T]);
	}
}

export type QuestionState = "open" | "answered" | "cancelled";

/**
 * A message of the owner's own came into the question's conversation after it was asked: a message
 * (or one through a source that wants an answer) that is a turn of its own and came after the
 * question's turn, or one steered into running work after the question. That answers it, with
 * whatever else it says. A turn a schedule or an event started is none, nor one marked by outside
 * content (`meta.tainted`), nor the answer to one other question (`meta.answers`). Derived, not stored: a message taken back with undo answers nothing.
 */
const answeredBy = (message: string) => `EXISTS (SELECT 1 FROM tasks a JOIN tasks m ON m.agent = a.agent AND m.session = a.session AND m.id > a.id WHERE a.id = q.task AND m.parent IS NULL AND json_extract(m.meta, '$.trust') = 'owner' AND json_extract(m.meta, '$.tainted') IS NULL AND json_extract(m.meta, '$.answers') IS NULL AND ${message} AND (json_extract(m.meta, '$.steered') IS NULL OR m.created >= q.created))`;
// Two lookups, each with a partial index of its own (`tasks_messages`, `tasks_peer_messages`): an OR over both would use neither.
const ANSWERED_BY_MESSAGE = `(${answeredBy("(m.kind = 'prompt' OR (m.kind = 'event' AND m.reply IS NOT NULL))")} OR ${answeredBy("m.kind = 'delegate' AND json_extract(m.meta, '$.peerDirect') = 1")})`;

/** An explicitly-answered question whose answering task was removed (withdrawn or undone); if redo puts that task back, it is answered again. */
const ANSWER_GONE = "q.state = 'answered' AND q.message IS NOT NULL AND q.message NOT IN (SELECT id FROM tasks)";

/** A question as kept (`TaskStore.questions`): what was asked, from its turn, and how it was settled. `by`: "message" (the owner's next message), "api", or "source:<name>". */
export interface KeptQuestion extends Omit<AskedQuestion, "when"> {
	id: number;
	agent: string;
	session: string;
	task: number;
	at: number;
	state: QuestionState;
	answer?: string;
	by?: string;
	created: number;
	decided?: number;
}

/** A conversation content search hit returned by `TaskStore.search`. */
export interface TaskSearchHit {
	agent: string;
	session: string;
	task: number;
	who: string;
	snippet: string;
	/** Exact matched text fragment in the message, for in-conversation highlight jump. */
	match: string;
	ts: number;
	score: number;
}

/** Extract clean word tokens for FTS5 matching (Unicode letters, digits, underscores). */
function ftsTokens(query: string): string[] {
	const raw = query.match(/[\p{L}\p{N}_]+/gu) ?? [];
	const out: string[] = [];
	for (const w of raw) {
		const lower = w.toLowerCase();
		if (!out.includes(lower)) out.push(lower);
		if (out.length >= 12) break;
	}
	return out;
}

/**
 * Build a short snippet centered near the match with minimal leading context so the matched
 * words stay visible even in narrow, right-truncated rows.
 */
function buildSearchSnippet(rawText: string, query: string, tokens: string[]): { snippet: string; match: string; exact: boolean } | undefined {
	const text = rawText.replace(/\s+/g, " ").trim();
	if (!text) return undefined;
	const lower = text.toLowerCase();
	const q = query.trim().toLowerCase();
	let start = q ? lower.indexOf(q) : -1;
	let len = q.length;
	const exact = start >= 0;
	if (!exact) {
		// Find the earliest token occurrence (preferring a word-start match or prefix).
		let best = -1;
		let bestLen = 0;
		for (const tok of tokens) {
			const at = lower.indexOf(tok);
			if (at >= 0 && (best < 0 || at < best)) {
				best = at;
				bestLen = tok.length;
			}
		}
		if (best < 0) {
			// Stemmed FTS match (e.g. "matching" matched "match"): locate a word sharing at least a 3-char prefix.
			for (const tok of tokens) {
				if (tok.length < 3) continue;
				const stemPrefix = tok.slice(0, Math.min(tok.length, 4));
				const at = lower.indexOf(stemPrefix);
				if (at >= 0 && (best < 0 || at < best)) {
					best = at;
					// Extend to full word end for a clean highlight.
					let end = at + stemPrefix.length;
					while (end < text.length && /[\p{L}\p{N}_]/u.test(text[end])) end++;
					bestLen = end - at;
				}
			}
		}
		if (best < 0) return undefined;
		start = best;
		len = bestLen;
	}
	const match = text.slice(start, start + len);
	// Keep at most ~14 chars before the match (snapping forward to a word boundary) so truncation never hides the hit.
	let from = Math.max(0, start - 14);
	if (from > 0) {
		const space = text.indexOf(" ", from);
		if (space > from && space < start) from = space + 1;
	}
	const to = Math.min(text.length, Math.max(start + len + 72, from + 100));
	const snippet = `${from > 0 ? "…" : ""}${text.slice(from, to).trim()}${to < text.length ? "…" : ""}`;
	return { snippet, match, exact };
}

/** A message as the owner wrote it, without what pine put around it. */
function ownText(prompt: string, meta: Task["meta"] | undefined): string {
	const body = meta?.body;
	return typeof body === "string" && (!meta?.quotes?.length || body.trim()) ? body : prompt;
}
function sessionTopic(prompt: string, meta: Task["meta"] | undefined): string | undefined {
	return promptTopic(ownText(prompt, meta)) ?? promptTopic(prompt);
}

export class TaskStore {
	private db: DatabaseSync;
	private insertStmt: ReturnType<DatabaseSync["prepare"]>;
	private getStmt: ReturnType<DatabaseSync["prepare"]>;
	private byStatusStmt: ReturnType<DatabaseSync["prepare"]>;
	constructor(db: DatabaseSync) {
		this.db = db;
		this.insertStmt = db.prepare("INSERT INTO tasks (agent, session, kind, prompt, status, priority, created, started, finished, result, error, event, hops, parent, depth, reply, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
		this.getStmt = db.prepare("SELECT * FROM tasks WHERE id = ?");
		this.byStatusStmt = db.prepare("SELECT * FROM tasks WHERE status = ? ORDER BY id ASC");
	}

	insert(t: Omit<Task, "id">): Task {
		const r = this.insertStmt.run(t.agent, t.session, t.kind, t.prompt, t.status, t.priority, t.created, t.started ?? null, t.finished ?? null, t.result ?? null, t.error ?? null, t.event ?? null, t.hops, t.parent ?? null, t.depth, t.reply ? JSON.stringify(t.reply) : null, JSON.stringify(t.meta ?? {}));
		return { ...t, id: Number(r.lastInsertRowid) };
	}

	update(id: number, patch: Partial<Pick<Task, "status" | "started" | "finished" | "result" | "error" | "session" | "prompt" | "meta">>): void {
		const cols = Object.keys(patch) as Array<keyof typeof patch>;
		if (!cols.length) return;
		const values = cols.map((c) => (c === "meta" ? JSON.stringify(patch.meta) : ((patch[c] as any) ?? null)));
		this.db.prepare(`UPDATE tasks SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...values, id);
	}

	get(id: number): Task | undefined {
		const row = this.getStmt.get(id);
		return row ? this.fromRow(row) : undefined;
	}

	list(q: { status?: TaskStatus; agent?: string; session?: string; after?: number; before?: number; limit?: number } = {}): Task[] {
		const where: string[] = [];
		const args: any[] = [];
		if (q.status) where.push("status = ?"), args.push(q.status);
		if (q.agent) where.push("agent = ?"), args.push(q.agent);
		if (q.session) where.push("session = ?"), args.push(q.session);
		if (q.after !== undefined && Number.isFinite(q.after)) {
			// Include active in-flight tasks alongside newer ids so delta catch-up never misses running turns.
			where.push("(id > ? OR status IN ('pending', 'running'))");
			args.push(Math.floor(q.after));
		}
		if (q.before !== undefined && Number.isFinite(q.before)) {
			where.push("id < ?");
			args.push(Math.floor(q.before));
		}
		const sql = `SELECT * FROM tasks ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`;
		const raw = q.limit ?? 50;
		const limit = Number.isFinite(raw) ? Math.min(Math.max(Math.floor(raw), 0), 1000) : 50;
		return Array.from(this.db.prepare(sql).iterate(...args, limit), (r) => this.fromRow(r));
	}

	/**
	 * Full-text search across all conversation turns using SQLite FTS5 + BM25, returning the best
	 * matching turn per conversation. Falls back to substring scan for punctuation-only or mid-word queries.
	 */
	search(query: string, opts: { agent?: string; limit?: number } = {}): TaskSearchHit[] {
		const q = query.trim();
		if (q.length < 2) return [];
		const limit = Math.min(Math.max(Math.floor(opts.limit ?? 30), 1), 100);
		const scanLimit = Math.min(limit * 6, 300);
		const tokens = ftsTokens(q);
		const baseWhere = [
			"(t.depth = 0 OR t.kind = 'thread')",
			"t.session NOT LIKE '\\_t%' ESCAPE '\\'",
			"COALESCE(json_extract(t.meta, '$.compact'), 0) != 1",
		];
		if (opts.agent) baseWhere.push("t.agent = ?");

		type Row = { id: number; agent: string; session: string; kind: string; prompt: string; result: string | null; created: number; meta: string | null; rank: number };
		let rows: Row[] = [];
		if (tokens.length) {
			const ftsQuery = tokens.map((w, i) => `"${w}"${i === tokens.length - 1 && w.length >= 2 ? "*" : ""}`).join(" ");
			const args: any[] = [ftsQuery];
			if (opts.agent) args.push(opts.agent);
			args.push(scanLimit);
			try {
				rows = this.db
					.prepare(
						`SELECT t.id, t.agent, t.session, t.kind, t.prompt, t.result, t.created, t.meta, bm25(tasks_fts, 1.2, 1.0) AS rank
						 FROM tasks_fts JOIN tasks t ON t.id = tasks_fts.rowid
						 WHERE tasks_fts MATCH ? AND ${baseWhere.join(" AND ")}
						 ORDER BY rank ASC, t.created DESC
						 LIMIT ?`,
					)
					.all(...args) as Row[];
			} catch {
				rows = [];
			}
		}

		// Fallback for punctuation-only queries or mid-word substrings that FTS5 word tokens cannot match.
		if (!rows.length) {
			const lower = q.toLowerCase();
			const args: any[] = [lower, lower];
			if (opts.agent) args.push(opts.agent);
			args.push(scanLimit);
			rows = this.db
				.prepare(
					`SELECT t.id, t.agent, t.session, t.kind, t.prompt, t.result, t.created, t.meta, -1.0 AS rank
					 FROM tasks t
					 WHERE (instr(lower(t.prompt), ?) > 0 OR instr(lower(COALESCE(t.result, '')), ?) > 0) AND ${baseWhere.join(" AND ")}
					 ORDER BY t.id DESC
					 LIMIT ?`,
				)
				.all(...args) as Row[];
		}

		const byConv = new Map<string, TaskSearchHit>();
		const now = Date.now();
		for (const r of rows) {
			const session = r.session.replace(/~u$/, "");
			const key = `${r.agent}:${session}`;
			const meta = parse(r.meta) as Task["meta"] | undefined;
			const askedText = stripPromptSuffixes(ownText(r.prompt, meta));
			const replyText = r.result ?? "";
			const askedHit = buildSearchSnippet(askedText, q, tokens);
			const replyHit = buildSearchSnippet(replyText, q, tokens);
			// Prefer an exact phrase match over a partial token match; otherwise prefer owner prompt over reply.
			const chosen =
				askedHit && replyHit
					? replyHit.exact && !askedHit.exact
						? { hit: replyHit, who: r.agent }
						: { hit: askedHit, who: r.kind === "prompt" ? "you" : r.kind }
					: askedHit
						? { hit: askedHit, who: r.kind === "prompt" ? "you" : r.kind }
						: replyHit
							? { hit: replyHit, who: r.agent }
							: undefined;
			if (!chosen) continue;
			// bm25() is negative (more negative = better); negate so higher score is better.
			const bm25 = Math.max(0, -Number(r.rank) || 0);
			const ageDays = Math.max(0, (now - r.created) / 86_400_000);
			const recency = 1 / (1 + ageDays / 14);
			const score = bm25 + (chosen.hit.exact ? 10 : 0) + recency * 0.5;
			const prev = byConv.get(key);
			if (!prev || score > prev.score || (score === prev.score && r.created > prev.ts)) {
				byConv.set(key, {
					agent: r.agent,
					session,
					task: r.id,
					who: chosen.who,
					snippet: chosen.hit.snippet,
					match: chosen.hit.match,
					ts: r.created,
					score: Math.round(score * 100) / 100,
				});
			}
		}
		return [...byConv.values()].sort((a, b) => b.score - a.score || b.ts - a.ts).slice(0, limit);
	}

	/** Whether any owner prompt has ever succeeded (proving this pine has already been used past onboarding). */
	hasOwnerAnswer(): boolean {
		return Boolean(this.db.prepare("SELECT 1 FROM tasks WHERE status = 'done' AND kind = 'prompt' AND json_extract(meta, '$.trust') = 'owner' LIMIT 1").get());
	}

	/**
	 * A question a turn asked its owner (`TaskMeta.asked[at]`), kept until it is settled. What was asked
	 * stays in the task; the row holds whether and how it was answered. It belongs to its turn: it goes,
	 * moves and comes back with it (reset, rename, undo and redo, branch).
	 */
	addQuestion(task: number, at: number, created = Date.now()): number {
		return Number(this.db.prepare("INSERT INTO questions (task, at, created) VALUES (?, ?, ?)").run(task, at, created).lastInsertRowid);
	}

	/**
	 * Questions whose turn is still there, newest first: by id, by their place in a turn, or by state,
	 * agent and conversation. One still open counts as answered once a message of the owner's own came
	 * into its conversation after it (`ANSWERED_BY_MESSAGE`): a turn a schedule or an event started does not.
	 */
	questions(q: { id?: number; task?: number; at?: number; state?: QuestionState; agent?: string; session?: string; limit?: number } = {}): KeptQuestion[] {
		const where: string[] = [];
		const args: (string | number)[] = [];
		if (q.id !== undefined) where.push("id = ?"), args.push(q.id);
		if (q.task !== undefined) where.push("task = ?", "at = ?"), args.push(q.task, q.at ?? 0);
		if (q.state === "answered") where.push("now IN ('answered', 'message')");
		else if (q.state) where.push("now = ?"), args.push(q.state);
		if (q.agent) where.push("agent = ?"), args.push(q.agent);
		if (q.session) where.push("session = ?"), args.push(q.session);
		const sql = `SELECT * FROM (
			SELECT q.*, t.agent, t.session, json_extract(t.meta, '$.asked[' || q.at || ']') AS asked,
				CASE WHEN q.state = 'open' OR (${ANSWER_GONE})
					THEN CASE WHEN ${ANSWERED_BY_MESSAGE} THEN 'message' ELSE 'open' END
					ELSE q.state END AS now
			FROM questions q JOIN tasks t ON t.id = q.task WHERE ${OWNER_WRITES}
		)${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY id DESC LIMIT ?`;
		const limit = Number.isFinite(q.limit) ? Math.min(Math.max(Math.floor(q.limit!), 1), 1000) : 100;
		return (this.db.prepare(sql).all(...args, limit) as any[]).flatMap((r) => {
			const asked = parse(r.asked) as AskedQuestion | undefined;
			if (!asked) return [];
			const { when: _, ...shown } = asked;
			const question = { id: r.id, agent: r.agent, session: r.session, task: r.task, at: r.at, ...shown, created: r.created };
			if (r.now === "message") return [{ ...question, state: "answered", by: "message" }];
			if (r.now === "open") return [{ ...question, state: "open" }];
			return [{ ...question, state: r.now, ...(r.answer != null ? { answer: r.answer } : {}), ...(r.by != null ? { by: r.by } : {}), ...(r.decided != null ? { decided: r.decided } : {}) }];
		});
	}

	/** Settle a question that is open, once, in one statement: false when it was settled already, or a message of the owner's answered it. */
	settleQuestion(id: number, state: Exclude<QuestionState, "open">, by: string, answer?: string, message?: number): boolean {
		return Number(this.db.prepare(`UPDATE questions AS q SET state = ?, answer = ?, by = ?, message = ?, decided = ? WHERE q.id = ? AND (q.state = 'open' OR (${ANSWER_GONE})) AND q.task IN (SELECT id FROM tasks) AND NOT ${ANSWERED_BY_MESSAGE}`).run(state, answer ?? null, by, message ?? null, Date.now(), id).changes) === 1;
	}

	/** Move an answered question's task link when a steered answer is requeued as a standalone turn. */
	repointQuestionAnswer(fromTask: number, toTask: number): void {
		this.db.prepare("UPDATE questions SET message = ? WHERE message = ?").run(toTask, fromTask);
	}

	/**
	 * Drop questions settled before the window, by a message too, and those whose turn has been gone for
	 * it. A turn taken back by undo may come back with a redo, so its questions wait out the window too.
	 */
	pruneQuestions(olderThanMs: number): number {
		return Number(this.db.prepare(`DELETE FROM questions AS q WHERE COALESCE(q.decided, q.created) < ? AND ((q.state != 'open' AND NOT (${ANSWER_GONE})) OR q.task NOT IN (SELECT id FROM tasks) OR ${ANSWERED_BY_MESSAGE})`).run(Date.now() - olderThanMs).changes);
	}

	/** Delete tasks for good (a conversation reset or removed, an agent erased), and their questions with them. */
	private drop(sql: string, ...args: string[]): number {
		return tx(this.db, () => {
			const ids = (this.db.prepare(`${sql} RETURNING id`).all(...args) as Array<{ id: number }>).map((r) => r.id);
			for (let i = 0; i < ids.length; i += 400) {
				const chunk = ids.slice(i, i + 400);
				this.db.prepare(`DELETE FROM questions WHERE task IN (${chunk.map(() => "?").join(", ")})`).run(...chunk);
			}
			return ids.length;
		});
	}

	/** Named sessions of an agent that have had tasks, most recently used first, with each session's first owner prompt as `topic`. */
	sessions(agent: string): Array<{ session: string; tasks: number; last: number; topic?: string }> {
		const rows = this.db.prepare(`
			SELECT s.session, s.tasks, s.last, t.prompt, t.meta FROM (
				SELECT session, COUNT(*) AS tasks, MAX(created) AS last,
					MIN(id) FILTER (WHERE kind = 'prompt' AND depth = 0 AND COALESCE(json_extract(meta, '$.compact'), 0) != 1) AS first_id
				FROM tasks WHERE agent = ? AND session NOT LIKE '\\_t%' ESCAPE '\\' GROUP BY session
			) s LEFT JOIN tasks t ON t.id = s.first_id ORDER BY s.last DESC
		`).iterate(agent) as Iterable<{ session: string; tasks: number; last: number; prompt: string | null; meta: string | null }>;
		return Array.from(rows, (r) => {
			const topic = r.prompt == null ? undefined : sessionTopic(r.prompt, parse(r.meta));
			return { session: r.session, tasks: r.tasks, last: r.last, ...(topic ? { topic } : {}) };
		});
	}

	/** Count of top-level owner prompts in a conversation (used to pace auto-title updates). */
	ownerMessageCount(agent: string, session: string): number {
		const row = this.db
			.prepare("SELECT COUNT(*) AS n FROM tasks WHERE agent = ? AND session = ? AND kind = 'prompt' AND depth = 0 AND COALESCE(json_extract(meta, '$.compact'), 0) != 1")
			.get(agent, session) as { n?: number } | undefined;
		return Number(row?.n ?? 0);
	}

	/** Timestamp of the previous top-level owner prompt before `beforeTaskId`, if any (used to detect idle gaps for title refresh). */
	prevOwnerMessageAt(agent: string, session: string, beforeTaskId: number): number | undefined {
		const row = this.db
			.prepare(
				"SELECT COALESCE(finished, created) AS at FROM tasks WHERE agent = ? AND session = ? AND id < ? AND kind = 'prompt' AND depth = 0 AND COALESCE(json_extract(meta, '$.compact'), 0) != 1 ORDER BY id DESC LIMIT 1",
			)
			.get(agent, session, beforeTaskId) as { at?: number } | undefined;
		return typeof row?.at === "number" ? row.at : undefined;
	}

	/** Owner-written prompts in a conversation (oldest first) with attached file names; excludes model/tool output. */
	/** What the owner wrote in a conversation, oldest first, with the names of the files they sent. */
	ownerMessages(agent: string, session: string): string[] {
		const rows = this.db
			.prepare("SELECT prompt, meta FROM tasks WHERE agent = ? AND session = ? AND kind = 'prompt' AND depth = 0 AND COALESCE(json_extract(meta, '$.compact'), 0) != 1 ORDER BY id ASC")
			.all(agent, session) as Array<{ prompt: string; meta: string | null }>;
		return rows.map((r) => [stripPromptSuffixes(ownText(r.prompt, parse(r.meta))).trim(), ...attachedFiles(r.prompt).map((f) => `[file: ${f}]`)].filter(Boolean).join("\n")).filter(Boolean);
	}

	/** First owner prompt topic for a single session (indexed lookup). */
	sessionTopicOf(agent: string, session: string): string | undefined {
		const row = this.db
			.prepare(
				"SELECT prompt, meta FROM tasks WHERE agent = ? AND session = ? AND kind = 'prompt' AND depth = 0 AND COALESCE(json_extract(meta, '$.compact'), 0) != 1 ORDER BY id ASC LIMIT 1",
			)
			.get(agent, session) as { prompt: string; meta: string | null } | undefined;
		return row ? sessionTopic(row.prompt, parse(row.meta)) : undefined;
	}

	/**
	 * Standalone top-level ephemeral sessions (`_t<id>`, `depth = 0`, no parent) worth showing in a UI:
	 * currently active (`pending`/`running`), failed, replied with something other than `NO_REPLY`/`SILENT`,
	 * had an owner prompt, or pinned. Sub-agents, delegated children, and silent `NO_REPLY` checks stay hidden.
	 */
	ephemeralSessions(agent: string, pinned: ReadonlySet<string> = new Set()): Array<{ session: string; tasks: number; last: number; finished: number; topic?: string }> {
		const rows = this.db
			.prepare(
				"SELECT session, kind, status, result, created, finished, prompt, meta FROM tasks WHERE agent = ? AND session LIKE '\\_t%' ESCAPE '\\' AND depth = 0 AND parent IS NULL ORDER BY id ASC",
			)
			.iterate(agent) as Iterable<{ session: string; kind: string; status: string; result: string | null; created: number; finished: number | null; prompt: string; meta: string | null }>;
		const bySession = new Map<string, { tasks: number; last: number; finished: number; notable: boolean; topic?: string }>();
		for (const r of rows) {
			let entry = bySession.get(r.session);
			if (!entry) {
				entry = { tasks: 0, last: 0, finished: 0, notable: pinned.has(r.session) };
				bySession.set(r.session, entry);
			}
			entry.tasks++;
			if (r.created > entry.last) entry.last = r.created;
			let meta: Task["meta"] | undefined;
			if (r.meta) {
				try {
					meta = JSON.parse(r.meta);
				} catch {}
			}
			const endAt = Math.max(r.finished ?? r.created, typeof meta?.restoredAt === "number" ? meta.restoredAt : 0);
			if (endAt > entry.finished) entry.finished = endAt;
			if (
				!entry.notable &&
				(r.status === "pending" ||
					r.status === "running" ||
					r.status === "failed" ||
					(r.status === "done" && !silent(r.result ?? undefined)) ||
					r.kind === "prompt")
			) {
				entry.notable = true;
			}
			if (!entry.topic && r.kind === "prompt" && !meta?.compact) entry.topic = sessionTopic(r.prompt, meta);
		}
		const out: Array<{ session: string; tasks: number; last: number; finished: number; topic?: string }> = [];
		for (const [session, e] of bySession) {
			if (!e.notable) continue;
			out.push({ session, tasks: e.tasks, last: e.last, finished: e.finished, ...(e.topic ? { topic: e.topic } : {}) });
		}
		out.sort((a, b) => b.last - a.last);
		return out;
	}

	/** Delete everything said in these conversations of an agent, with all the work they started (except messages sent into other named conversations). */
	forget(agent: string, sessions: string[]): number {
		if (!sessions.length) return 0;
		const marks = sessions.map(() => "?").join(", ");
		const sql = `WITH RECURSIVE gone(id) AS (SELECT id FROM tasks WHERE agent = ? AND session IN (${marks}) UNION SELECT t.id FROM tasks t JOIN gone g ON t.parent = g.id WHERE t.kind != 'thread') DELETE FROM tasks WHERE id IN (SELECT id FROM gone)`;
		return this.drop(sql, agent, ...sessions);
	}

	/**
	 * Delete what was said in these conversations of an agent and is over, with the one-off work
	 * it started (sub-agents, a task handed to another agent for one run): for a conversation
	 * that starts anew. What waits or runs stays, and so does what another agent did in a
	 * conversation it keeps.
	 */
	clear(agent: string, sessions: string[]): number {
		if (!sessions.length) return 0;
		const marks = sessions.map(() => "?").join(", ");
		const sql = `WITH RECURSIVE gone(id) AS (SELECT id FROM tasks WHERE agent = ? AND session IN (${marks}) AND status NOT IN ('pending', 'running') UNION SELECT t.id FROM tasks t JOIN gone g ON t.parent = g.id WHERE t.session LIKE '\\_t%' ESCAPE '\\' AND t.status NOT IN ('pending', 'running')) DELETE FROM tasks WHERE id IN (SELECT id FROM gone)`;
		return this.drop(sql, agent, ...sessions);
	}

	/** Delete everything an agent was ever asked, with all the work that started (except messages sent into other agents' named conversations): for an agent that is removed. */
	forgetAgent(agent: string): number {
		const sql = "WITH RECURSIVE gone(id) AS (SELECT id FROM tasks WHERE agent = ? UNION SELECT t.id FROM tasks t JOIN gone g ON t.parent = g.id WHERE t.kind != 'thread') DELETE FROM tasks WHERE id IN (SELECT id FROM gone)";
		return this.drop(sql, agent);
	}

	/** Whether an agent has any task in `session`. */
	hasSession(agent: string, session: string): boolean {
		return Boolean(this.db.prepare("SELECT 1 FROM tasks WHERE agent = ? AND session = ? LIMIT 1").get(agent, session));
	}

	/**
	 * Standalone completed ephemeral sessions (`session = "_t..."`) of an agent whose last activity
	 * (or restore timestamp) is older than `olderThanMs`, along with all tasks in each session and
	 * their one-off `_t...` descendants. Skips active, kept (undo/redo), or pinned sessions.
	 */
	expiredEphemeral(agent: string, olderThanMs: number, keep: Set<number> = new Set(), pinnedSessions: Set<string> = new Set()): Array<{ session: string; rows: Task[] }> {
		if (!(olderThanMs > 0)) return [];
		const cutoff = Date.now() - olderThanMs;
		const sessions = this.db
			.prepare(
				"SELECT DISTINCT session FROM tasks WHERE agent = ? AND session LIKE '\\_t%' ESCAPE '\\' AND COALESCE(finished, created) < ? AND (parent IS NULL OR parent NOT IN (SELECT id FROM tasks)) ORDER BY id ASC",
			)
			.all(agent, cutoff) as Array<{ session: string }>;
		const treeStmt = this.db.prepare(`
			WITH RECURSIVE tree(id) AS (
				SELECT id FROM tasks WHERE agent = ? AND session = ?
				UNION
				SELECT t.id FROM tasks t JOIN tree g ON t.parent = g.id WHERE t.session LIKE '\\_t%' ESCAPE '\\'
			)
			SELECT * FROM tasks WHERE id IN (SELECT id FROM tree) ORDER BY id ASC
		`);
		const out: Array<{ session: string; rows: Task[] }> = [];
		for (const { session } of sessions) {
			if (pinnedSessions.has(session)) continue;
			const rows = (treeStmt.all(agent, session) as any[]).map((r) => this.fromRow(r));
			if (!rows.length) continue;
			if (rows.some((r) => r.status === "pending" || r.status === "running" || keep.has(r.id))) continue;
			if (rows.some((r) => Math.max(r.finished ?? r.created, r.meta?.restoredAt ?? 0) >= cutoff)) continue;
			out.push({ session, rows });
		}
		return out;
	}

	/**
	 * Delete completed one-off tasks (`session = "_t..."`) of an agent older than `olderThanMs` that
	 * are roots (e.g. weekly reviews, `session: "new"` schedules) or orphaned, along with their
	 * completed one-off descendants. Tasks whose parent still exists in a kept conversation, tasks
	 * in `keep` (e.g. waiting for redo), and any ancestor of a still-kept task stay.
	 */
	pruneOneOff(agent: string, olderThanMs: number, keep: Set<number> = new Set()): number {
		if (!(olderThanMs > 0)) return 0;
		const cutoff = Date.now() - olderThanMs;
		return tx(this.db, () => {
			const sql = `
				WITH RECURSIVE roots(id) AS (
					SELECT id FROM tasks
					WHERE agent = ?
						AND session LIKE '\\_t%' ESCAPE '\\'
						AND status NOT IN ('pending', 'running')
						AND COALESCE(finished, created) < ? AND COALESCE(json_extract(meta, '$.restoredAt'), 0) < ?
						AND (parent IS NULL OR parent NOT IN (SELECT id FROM tasks))
					UNION
					SELECT t.id FROM tasks t JOIN roots r ON t.parent = r.id
					WHERE t.session LIKE '\\_t%' ESCAPE '\\'
						AND t.status NOT IN ('pending', 'running')
						AND COALESCE(t.finished, t.created) < ? AND COALESCE(json_extract(t.meta, '$.restoredAt'), 0) < ?
				)
				SELECT id, parent FROM tasks WHERE id IN (SELECT id FROM roots)
			`;
			const rows = this.db.prepare(sql).all(agent, cutoff, cutoff, cutoff, cutoff) as Array<{ id: number; parent: number | null }>;
			if (!rows.length) return 0;
			const drop = new Set(rows.map((r) => r.id));
			for (const id of keep) drop.delete(id);
			if (!drop.size) return 0;
			// Any task in `drop` that still has a child NOT in `drop` (active, newer, or kept) must stay, and so must its ancestors.
			const parents = new Map(rows.map((r) => [r.id, r.parent]));
			const protectAncestors = (id: number | null) => {
				for (let cur = id; cur !== null && drop.has(cur); cur = parents.get(cur) ?? null) drop.delete(cur);
			};
			const ids = [...drop];
			for (let i = 0; i < ids.length; i += 400) {
				const chunk = ids.slice(i, i + 400);
				const marks = chunk.map(() => "?").join(", ");
				const children = this.db.prepare(`SELECT id, parent FROM tasks WHERE parent IN (${marks})`).all(...chunk) as Array<{ id: number; parent: number }>;
				for (const c of children) if (!drop.has(c.id)) protectAncestors(c.parent);
			}
			for (const id of keep) protectAncestors(parents.get(id) ?? null);
			if (!drop.size) return 0;
			const finalIds = [...drop];
			let deleted = 0;
			for (let i = 0; i < finalIds.length; i += 400) {
				const chunk = finalIds.slice(i, i + 400);
				deleted += Number(this.db.prepare(`DELETE FROM tasks WHERE id IN (${chunk.map(() => "?").join(", ")})`).run(...chunk).changes);
			}
			return deleted;
		});
	}

	/**
	 * Take tasks out of the list, with the one-off work they started (sub-agents, a task handed
	 * to another agent for one run), and return what was taken. What another agent did in a
	 * conversation it keeps stays in that conversation.
	 */
	take(ids: number[]): Task[] {
		if (!ids.length) return [];
		const gone = `WITH RECURSIVE gone(id) AS (SELECT id FROM tasks WHERE id IN (${ids.map(() => "?").join(", ")}) UNION SELECT t.id FROM tasks t JOIN gone g ON t.parent = g.id WHERE t.session LIKE '\\_t%' ESCAPE '\\')`;
		return tx(this.db, () => {
			const rows = this.db.prepare(`${gone} SELECT * FROM tasks WHERE id IN (SELECT id FROM gone) ORDER BY id ASC`).all(...ids).map((r) => this.fromRow(r));
			this.db.prepare(`${gone} DELETE FROM tasks WHERE id IN (SELECT id FROM gone)`).run(...ids);
			return rows;
		});
	}

	/** Put back tasks that `take` returned, under the numbers they had. */
	putBack(rows: Task[]): void {
		if (!rows.length) return;
		const insert = this.db.prepare("INSERT OR REPLACE INTO tasks (id, agent, session, kind, prompt, status, priority, created, started, finished, result, error, event, hops, parent, depth, reply, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
		tx(this.db, () => {
			for (const t of rows) insert.run(t.id, t.agent, t.session, t.kind, t.prompt, t.status, t.priority, t.created, t.started ?? null, t.finished ?? null, t.result ?? null, t.error ?? null, t.event ?? null, t.hops, t.parent ?? null, t.depth, t.reply ? JSON.stringify(t.reply) : null, JSON.stringify(t.meta ?? {}));
		});
	}

	/**
	 * Copies of tasks under new numbers in another conversation, for a branch; with `agent`, in a
	 * conversation of another agent, for one that is moved there. A copy points at no task outside
	 * the copies (`parent`, `meta.root`), so that removing the conversation it came from does not
	 * take the copy's history with it.
	 */
	copy(rows: Task[], session: string, agent?: string): Map<number, number> {
		const ids = new Map<number, number>();
		if (!rows.length) return ids;
		const sorted = [...rows].sort((a, b) => a.id - b.id);
		const answered: Array<{ id: number; meta: Task["meta"] }> = [];
		const insert = this.db.prepare("INSERT INTO tasks (agent, session, kind, prompt, status, priority, created, started, finished, result, error, event, hops, parent, depth, reply, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
		const readQ = this.db.prepare("SELECT id, at, state, answer, by, message, created, decided FROM questions WHERE task = ? ORDER BY id ASC");
		const insertQ = this.db.prepare("INSERT INTO questions (task, at, state, answer, by, message, created, decided) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
		tx(this.db, () => {
			for (const t of sorted) {
				const meta = { ...(t.meta ?? {}) } as Task["meta"];
				if (meta.root !== undefined) meta.root = ids.get(meta.root);
				if (meta.root === undefined) delete meta.root;
				if (meta.quotes) meta.quotes = meta.quotes.map((q) => (!q.source || typeof q.source === "string" || !ids.has(q.source.task) ? q : { ...q, source: { ...q.source, task: ids.get(q.source.task) as number } }));
				const parent = t.parent !== undefined ? ids.get(t.parent) : undefined;
				const r = insert.run(agent ?? t.agent, session, t.kind, t.prompt, t.status, t.priority, t.created, t.started ?? null, t.finished ?? null, t.result ?? null, t.error ?? null, t.event ?? null, t.hops, parent ?? null, t.depth, t.reply ? JSON.stringify(t.reply) : null, JSON.stringify(meta));
				const newId = Number(r.lastInsertRowid);
				ids.set(t.id, newId);
				if (meta.answers !== undefined) answered.push({ id: newId, meta });
			}
			// Second pass once every copied task has its new id: keep answers whose turn was copied too, and reopen those branched before their answer.
			const qIds = new Map<number, number>();
			for (const t of sorted) {
				if (!t.meta?.asked?.length) continue;
				const taskId = ids.get(t.id)!;
				for (const q of readQ.all(t.id) as Array<{ id: number; at: number; state: string; answer: string | null; by: string | null; message: number | null; created: number; decided: number | null }>) {
					const reopened = q.state === "answered" && q.message != null && !ids.has(q.message);
					const message = q.message != null && ids.has(q.message) ? ids.get(q.message)! : null;
					const r = insertQ.run(taskId, q.at, reopened ? "open" : q.state, reopened ? null : q.answer, reopened ? null : q.by, reopened ? null : message, q.created, reopened ? null : q.decided);
					qIds.set(q.id, Number(r.lastInsertRowid));
				}
			}
			if (qIds.size && answered.length) {
				const updateMeta = this.db.prepare("UPDATE tasks SET meta = ? WHERE id = ?");
				for (const { id, meta } of answered) {
					const mapped = qIds.get(meta.answers!);
					if (mapped !== undefined) updateMeta.run(JSON.stringify({ ...meta, answers: mapped }), id);
				}
			}
		});
		return ids;
	}

	/**
	 * An agent got another id: its tasks carry the new one, and so does every task that is to be
	 * told about them (`meta.notify`), works on one of its boards (`meta.board`), or names it in
	 * its chain of delegation.
	 */
	renameAgent(from: string, to: string): void {
		tx(this.db, () => {
			this.db.prepare("UPDATE tasks SET agent = ? WHERE agent = ?").run(to, from);
			const rows = this.db.prepare("SELECT id, meta FROM tasks WHERE instr(meta, ?) > 0 OR instr(meta, ?) > 0").all(JSON.stringify(from), JSON.stringify(`${from}:`).slice(0, -1)) as Array<{ id: number; meta: string }>;
			const update = this.db.prepare("UPDATE tasks SET meta = ? WHERE id = ?");
			for (const r of rows) {
				const meta = parse(r.meta) ?? {};
				let changed = false;
				if (meta.notify?.agent === from) (meta.notify.agent = to), (changed = true);
				if (typeof meta.board === "string" && meta.board.startsWith(`${from}:`)) (meta.board = `${to}${meta.board.slice(from.length)}`), (changed = true);
				if (Array.isArray(meta.chain) && meta.chain.includes(from)) (meta.chain = meta.chain.map((a: unknown) => (a === from ? to : a))), (changed = true);
				if (changed) update.run(JSON.stringify(meta), r.id);
			}
		});
	}

	/** Give a conversation's tasks another conversation name. */
	rename(agent: string, from: string, to: string): void {
		tx(this.db, () => {
			this.db.prepare("UPDATE tasks SET session = ? WHERE agent = ? AND session = ?").run(to, agent, from);
			const rows = this.db.prepare("SELECT id, meta FROM tasks WHERE instr(meta, ?) > 0 OR instr(meta, ?) > 0").all(JSON.stringify(from), JSON.stringify(`${agent}:${from}`)) as Array<{ id: number; meta: string }>;
			const update = this.db.prepare("UPDATE tasks SET meta = ? WHERE id = ?");
			for (const r of rows) {
				const meta = parse(r.meta) ?? {};
				let changed = false;
				if (meta.notify?.agent === agent && meta.notify.session === from) (meta.notify.session = to), (changed = true);
				if (meta.board === `${agent}:${from}`) (meta.board = `${agent}:${to}`), (changed = true);
				if (changed) update.run(JSON.stringify(meta), r.id);
			}
		});
	}

	batchesOf(agent: string, sessions: string[]): number[] {
		if (!sessions.length) return [];
		const sql = `SELECT c.id FROM tasks c JOIN tasks p ON p.id = c.parent WHERE c.status IN ('pending', 'running') AND instr(c.meta, '"batch":') > 0 AND p.agent = ? AND p.session IN (${sessions.map(() => "?").join(", ")})`;
		return (this.db.prepare(sql).all(agent, ...sessions) as any[]).map((r) => r.id);
	}

	/** Ended sub-agents of a call that did not wait for them, whose answer was not given yet: those that ended while pine stopped. */
	untoldBatches(): Task[] {
		const sql = `SELECT * FROM tasks WHERE status NOT IN ('pending', 'running') AND instr(meta, '"batch":') > 0 AND instr(meta, '"told":true') = 0`;
		return this.db.prepare(sql).all().map((r) => this.fromRow(r));
	}

	/** Tasks handed on without waiting that ended while pine stopped, whose asker was not told yet. */
	untoldNotifies(): Task[] {
		const sql = `SELECT * FROM tasks WHERE status IN ('done', 'failed') AND instr(meta, '"notify":') > 0 AND instr(meta, '"untold":true') > 0 ORDER BY id`;
		return this.db.prepare(sql).all().map((r) => this.fromRow(r));
	}

	/** Tasks interrupted by a daemon stop/crash waiting to auto-continue on startup. */
	resumableInterrupted(): Task[] {
		const sql = `SELECT * FROM tasks WHERE status = 'failed' AND instr(meta, '"interrupted":') > 0 AND instr(meta, '"resume":true') > 0 ORDER BY id`;
		return this.db.prepare(sql).all().map((r) => this.fromRow(r));
	}

	/** Interrupted tasks in a conversation waiting for the owner to re-enable bypass or plan mode. */
	waitingForMode(agent: string, session: string): Task[] {
		const sql = `SELECT * FROM tasks WHERE agent = ? AND session = ? AND status = 'failed' AND instr(meta, '"interrupted":') > 0 AND instr(meta, '"needsMode":') > 0 ORDER BY id`;
		return this.db.prepare(sql).all(agent, session).map((r) => this.fromRow(r));
	}

	/** All interrupted tasks across conversations still waiting for bypass or plan mode. */
	allWaitingForMode(): Task[] {
		const sql = `SELECT * FROM tasks WHERE status = 'failed' AND instr(meta, '"interrupted":') > 0 AND instr(meta, '"needsMode":') > 0 ORDER BY id`;
		return this.db.prepare(sql).all().map((r) => this.fromRow(r));
	}

	byStatus(status: TaskStatus): Task[] {
		return this.byStatusStmt.all(status).map((r) => this.fromRow(r));
	}

	private fromRow(r: any): Task {
		return {
			id: r.id, agent: r.agent, session: r.session, kind: r.kind, prompt: r.prompt, status: r.status, priority: r.priority, created: r.created,
			started: r.started ?? undefined, finished: r.finished ?? undefined, result: r.result ?? undefined, error: r.error ?? undefined,
			event: r.event ?? undefined, hops: r.hops, parent: r.parent ?? undefined, depth: r.depth, reply: parse(r.reply), meta: parse(r.meta) ?? {},
		};
	}
}
