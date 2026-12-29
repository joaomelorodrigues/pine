// Daemon-side Canvas store (backed by SQLite `Kv` per conversation) and ephemeral live runtime
// (multi-user cursors/presence across Canvas and Design, plus frame `run` RPC).
import crypto from "node:crypto";
import {
	actorColorFor,
	applyCanvasHtmlEdits,
	applyCanvasOps,
	blankCanvasHtml,
	CANVAS_ID_RE,
	type CanvasActor,
	type CanvasDoc,
	type CanvasError,
	type CanvasHtmlEdit,
	type CanvasItem,
	type CanvasSessionState,
	type CanvasStateOp,
	type CanvasUpdateEvent,
	cleanCanvasId,
	cleanCanvasTitle,
	cleanCursorLabel,
	CURSOR_TTL_MS,
	type CursorSurface,
	MAX_CANVAS_ERROR_LEN,
	MAX_CANVAS_ERRORS,
	MAX_CANVAS_HTML_BYTES,
	MAX_CANVAS_PRESENCE_BYTES,
	MAX_CANVAS_VERSIONS,
	MAX_CANVASES_PER_CONV,
	PRESENCE_TTL_MS,
	sanitizeStateObject,
	slugifyCanvasId,
	type SurfaceCursor,
	upgradeStarterCanvasHtml,
} from "./canvas.ts";
import type { Bus, Kv } from "./store.ts";

interface StoredCanvasVersion {
	version: number;
	at: number;
	by: string;
	html: string;
}

interface StoredCanvasDoc {
	id: string;
	title: string;
	version: number;
	rev: number;
	updatedAt: number;
	updatedBy: CanvasActor;
	html: string;
	state: Record<string, unknown>;
	errors: CanvasError[];
	versions: StoredCanvasVersion[];
}

interface StoredCanvasIndex {
	open: boolean;
	activeId?: string;
	ids: string[];
}

interface PendingRun {
	runId: string;
	agent: string;
	session: string;
	canvasId: string;
	resolve: (res: { ok: boolean; value?: unknown; error?: string }) => void;
	timer: ReturnType<typeof setTimeout>;
}

const indexKey = (agent: string, session: string) => `canvas:${agent}:${session}:index`;
const docKey = (agent: string, session: string, id: string) => `canvas:${agent}:${session}:doc:${id}`;
const roomKey = (agent: string, session: string) => `${agent}:${session}`;

function toItem(doc: StoredCanvasDoc): CanvasItem {
	return {
		id: doc.id,
		title: doc.title,
		version: doc.version,
		rev: doc.rev,
		updatedAt: doc.updatedAt,
		updatedBy: doc.updatedBy,
		errorCount: doc.errors.length,
	};
}

function toPublicDoc(doc: StoredCanvasDoc): CanvasDoc {
	return {
		...toItem(doc),
		html: doc.html,
		state: doc.state,
		errors: doc.errors,
		versions: doc.versions.map((v) => ({ version: v.version, at: v.at, by: v.by })),
	};
}

export class CanvasStore {
	private kv: Kv;
	private bus: Bus;
	private now: () => number;
	/** Live cursors & presence per room (`agent:session`) -> key (`surface:targetId:actorId`) -> SurfaceCursor. */
	private cursors = new Map<string, Map<string, SurfaceCursor>>();
	/** Pending agent `canvas.run` calls waiting for an open owner frame to answer. */
	private pendingRuns = new Map<string, PendingRun>();
	/** Optional hook called whenever a room's canvas changes (wired to ShareManager). */
	onChange?: (agent: string, session: string, ev: CanvasUpdateEvent) => void;
	/** Optional hook called whenever a cursor/presence updates (wired to ShareManager). */
	onCursor?: (agent: string, session: string, cursor: SurfaceCursor, excludeGrantId?: string) => void;

	constructor(kv: Kv, bus: Bus, now: () => number = Date.now) {
		this.kv = kv;
		this.bus = bus;
		this.now = now;
	}

	private readIndex(agent: string, session: string): StoredCanvasIndex {
		const raw = this.kv.get<StoredCanvasIndex>(indexKey(agent, session));
		if (!raw || typeof raw !== "object" || !Array.isArray(raw.ids)) {
			return { open: false, ids: [] };
		}
		const ids = raw.ids.filter((id): id is string => typeof id === "string" && CANVAS_ID_RE.test(id));
		const activeId = typeof raw.activeId === "string" && ids.includes(raw.activeId) ? raw.activeId : ids[0];
		return { open: Boolean(raw.open), activeId, ids };
	}

	private writeIndex(agent: string, session: string, idx: StoredCanvasIndex): void {
		this.kv.set(indexKey(agent, session), idx);
	}

	private readDoc(agent: string, session: string, id: string): StoredCanvasDoc | undefined {
		const clean = cleanCanvasId(id);
		if (!clean) return undefined;
		const raw = this.kv.get<StoredCanvasDoc>(docKey(agent, session, clean));
		if (!raw || typeof raw !== "object" || typeof raw.html !== "string") return undefined;
		const upgraded = raw.version === 1 ? upgradeStarterCanvasHtml(raw.html, raw.title) : null;
		const html = upgraded ?? raw.html;
		const versions = Array.isArray(raw.versions)
			? upgraded
				? raw.versions.map((v) => (v.version === 1 ? { ...v, html } : v))
				: raw.versions
			: [{ version: raw.version || 1, at: raw.updatedAt || this.now(), by: raw.updatedBy?.name || "agent", html }];
		const doc: StoredCanvasDoc = {
			...raw,
			html,
			state: raw.state && typeof raw.state === "object" && !Array.isArray(raw.state) ? raw.state : {},
			errors: Array.isArray(raw.errors) ? raw.errors : [],
			versions,
		};
		if (upgraded) this.writeDoc(agent, session, doc);
		return doc;
	}

	private writeDoc(agent: string, session: string, doc: StoredCanvasDoc): void {
		this.kv.set(docKey(agent, session, doc.id), doc);
	}

	private emit(agent: string, session: string, ev: CanvasUpdateEvent, source = "pine"): void {
		this.bus.publish("pine/canvas", { agent, session, ...ev }, { persist: false, source });
		this.onChange?.(agent, session, ev);
	}

	/** Summary state for a conversation's Canvas tab. */
	sessionState(agent: string, session: string): CanvasSessionState {
		const idx = this.readIndex(agent, session);
		const items: CanvasItem[] = [];
		for (const id of idx.ids) {
			const doc = this.readDoc(agent, session, id);
			if (doc) items.push(toItem(doc));
		}
		items.sort((a, b) => b.updatedAt - a.updatedAt);
		const activeId = idx.activeId && items.some((i) => i.id === idx.activeId) ? idx.activeId : items[0]?.id;
		return { open: idx.open, ...(activeId ? { activeId } : {}), items };
	}

	/** Read one full Canvas document (or a specific historical version's HTML). */
	get(agent: string, session: string, id: string, version?: number): CanvasDoc | undefined {
		const doc = this.readDoc(agent, session, id);
		if (!doc) return undefined;
		const out = toPublicDoc(doc);
		if (typeof version === "number" && Number.isInteger(version) && version !== doc.version) {
			const found = doc.versions.find((v) => v.version === version);
			if (!found) throw new Error(`canvas "${doc.id}" has no saved version ${version}`);
			out.html = found.html;
			out.version = found.version;
		}
		return out;
	}

	/** Create or overwrite a Canvas document with new HTML (and optional initial/replacement state). */
	write(
		agent: string,
		session: string,
		opts: {
			id?: string;
			title?: string;
			html?: string;
			state?: Record<string, unknown>;
			open?: boolean;
			actor: CanvasActor;
			source?: string;
		},
	): CanvasDoc {
		const idx = this.readIndex(agent, session);
		const title = cleanCanvasTitle(opts.title, opts.id ? opts.id : "Playground");
		let id = cleanCanvasId(opts.id);
		if (!id) {
			const base = slugifyCanvasId(title, "canvas");
			id = base;
			let n = 2;
			while (idx.ids.includes(id) && n < 100) id = `${base.slice(0, 58)}-${n++}`;
		}
		const existing = this.readDoc(agent, session, id);
		if (!existing && idx.ids.length >= MAX_CANVASES_PER_CONV) {
			throw new Error(`conversation already has ${MAX_CANVASES_PER_CONV} canvases; delete one first`);
		}
		const html = typeof opts.html === "string" && opts.html.length ? opts.html : existing ? existing.html : blankCanvasHtml(title);
		const htmlBytes = Buffer.byteLength(html, "utf8");
		if (htmlBytes > MAX_CANVAS_HTML_BYTES) {
			throw new Error(`canvas HTML exceeds ${MAX_CANVAS_HTML_BYTES} byte limit`);
		}
		const ts = this.now();
		const nextVersion = existing ? existing.version + 1 : 1;
		const nextState = opts.state !== undefined ? sanitizeStateObject(opts.state) : existing ? existing.state : {};
		const nextRev = existing ? (opts.state !== undefined ? existing.rev + 1 : existing.rev) : opts.state !== undefined ? 1 : 0;
		const versions = existing ? [...existing.versions] : [];
		versions.push({ version: nextVersion, at: ts, by: opts.actor.name, html });
		while (versions.length > MAX_CANVAS_VERSIONS) versions.shift();

		const doc: StoredCanvasDoc = {
			id,
			title: opts.title !== undefined ? cleanCanvasTitle(opts.title, existing?.title ?? title) : existing?.title ?? title,
			version: nextVersion,
			rev: nextRev,
			updatedAt: ts,
			updatedBy: opts.actor,
			html,
			state: nextState,
			errors: [], // Writing a new version clears errors from the previous version.
			versions,
		};
		this.writeDoc(agent, session, doc);

		if (!idx.ids.includes(id)) idx.ids.push(id);
		const shouldOpen = opts.open !== false;
		if (shouldOpen) {
			idx.open = true;
			idx.activeId = id;
		} else if (!idx.activeId) {
			idx.activeId = id;
		}
		this.writeIndex(agent, session, idx);

		const pub = toPublicDoc(doc);
		const sessState = this.sessionState(agent, session);
		this.emit(agent, session, { kind: "doc", doc: pub, sessionState: sessState, open: shouldOpen }, opts.source);
		return pub;
	}

	/** Apply exact search/replace edits to an existing canvas to create the next version. */
	edit(
		agent: string,
		session: string,
		opts: {
			id: string;
			edits: CanvasHtmlEdit[];
			title?: string;
			open?: boolean;
			actor: CanvasActor;
			source?: string;
		},
	): CanvasDoc {
		const existing = this.readDoc(agent, session, opts.id);
		if (!existing) throw new Error(`no such canvas "${opts.id}"`);
		const nextHtml = applyCanvasHtmlEdits(existing.html, opts.edits);
		return this.write(agent, session, {
			id: existing.id,
			title: opts.title ?? existing.title,
			html: nextHtml,
			open: opts.open,
			actor: opts.actor,
			source: opts.source,
		});
	}

	/** Atomically patch shared JSON `pine.state` and broadcast to all viewers + shared guests. */
	patchState(
		agent: string,
		session: string,
		opts: {
			id: string;
			ops: CanvasStateOp[];
			actor: CanvasActor;
			source?: string;
		},
	): { id: string; rev: number; state: Record<string, unknown> } {
		const existing = this.readDoc(agent, session, opts.id);
		if (!existing) throw new Error(`no such canvas "${opts.id}"`);
		const nextState = applyCanvasOps(existing.state, opts.ops);
		existing.state = nextState;
		existing.rev += 1;
		existing.updatedAt = this.now();
		existing.updatedBy = opts.actor;
		this.writeDoc(agent, session, existing);
		this.emit(
			agent,
			session,
			{ kind: "state", id: existing.id, rev: existing.rev, state: nextState, ops: opts.ops, by: opts.actor },
			opts.source,
		);
		return { id: existing.id, rev: existing.rev, state: nextState };
	}

	/** Open, focus, or close the Canvas tab for a conversation. */
	setOpen(agent: string, session: string, opts: { open?: boolean; activeId?: string; source?: string }): CanvasSessionState {
		const idx = this.readIndex(agent, session);
		if (opts.activeId !== undefined) {
			const clean = cleanCanvasId(opts.activeId);
			if (!clean || !idx.ids.includes(clean)) throw new Error(`no such canvas "${opts.activeId}"`);
			idx.activeId = clean;
		}
		if (typeof opts.open === "boolean") idx.open = opts.open;
		this.writeIndex(agent, session, idx);
		const state = this.sessionState(agent, session);
		this.emit(agent, session, { kind: "list", state }, opts.source);
		return state;
	}

	/** Delete a canvas from the conversation. */
	delete(agent: string, session: string, id: string, source = "pine"): CanvasSessionState {
		const clean = cleanCanvasId(id);
		if (!clean) throw new Error(`invalid canvas id "${id}"`);
		const idx = this.readIndex(agent, session);
		if (!idx.ids.includes(clean)) throw new Error(`no such canvas "${id}"`);
		idx.ids = idx.ids.filter((x) => x !== clean);
		if (idx.activeId === clean) idx.activeId = idx.ids[0];
		if (!idx.ids.length) idx.open = false;
		this.kv.set(docKey(agent, session, clean), null);
		this.writeIndex(agent, session, idx);
		const state = this.sessionState(agent, session);
		this.emit(agent, session, { kind: "delete", id: clean, state }, source);
		return state;
	}

	/** Record runtime console/uncaught/CSP errors reported by open frames for the newest version. */
	reportErrors(
		agent: string,
		session: string,
		opts: {
			id: string;
			version: number;
			errors: Array<{ kind: "console" | "uncaught" | "blocked"; text: string }>;
			actor: CanvasActor;
		},
	): CanvasError[] {
		const doc = this.readDoc(agent, session, opts.id);
		if (!doc || doc.version !== opts.version) return [];
		const seen = new Set(doc.errors.map((e) => `${e.kind}:${e.text}`));
		let changed = false;
		for (const raw of opts.errors) {
			if (doc.errors.length >= MAX_CANVAS_ERRORS) break;
			if (!raw || typeof raw.text !== "string") continue;
			const kind = raw.kind === "console" || raw.kind === "blocked" ? raw.kind : "uncaught";
			const text = raw.text.trim().slice(0, MAX_CANVAS_ERROR_LEN);
			if (!text) continue;
			const key = `${kind}:${text}`;
			if (seen.has(key)) continue;
			seen.add(key);
			doc.errors.push({ kind, text, at: this.now(), by: opts.actor.id, name: opts.actor.name });
			changed = true;
		}
		if (changed) {
			this.writeDoc(agent, session, doc);
			this.emit(agent, session, { kind: "errors", id: doc.id, version: doc.version, errors: doc.errors });
		}
		return doc.errors;
	}

	/** Update a participant's or agent's live cursor / ephemeral presence on a Canvas or Design surface. */
	updateCursor(
		agent: string,
		session: string,
		input: {
			surface: CursorSurface;
			targetId: string;
			actorId: string;
			name: string;
			actorKind: CanvasActor["kind"];
			color?: string;
			x?: number;
			y?: number;
			visible?: boolean;
			label?: string;
			data?: unknown;
		},
		excludeGrantId?: string,
	): SurfaceCursor {
		const rk = roomKey(agent, session);
		let map = this.cursors.get(rk);
		if (!map) {
			map = new Map();
			this.cursors.set(rk, map);
		}
		const targetId = String(input.targetId || "").slice(0, 160);
		const key = `${input.surface}:${targetId}:${input.actorId}`;
		const prev = map.get(key);
		let data = input.data !== undefined ? input.data : prev?.data;
		if (data !== undefined && data !== null) {
			const encoded = JSON.stringify(data);
			if (Buffer.byteLength(encoded, "utf8") > MAX_CANVAS_PRESENCE_BYTES) {
				throw new Error(`presence payload exceeds ${MAX_CANVAS_PRESENCE_BYTES} byte limit`);
			}
		}
		if (input.data === null) data = undefined;

		const cursor: SurfaceCursor = {
			surface: input.surface,
			targetId,
			actorId: input.actorId,
			name: input.name.slice(0, 64),
			actorKind: input.actorKind,
			color: actorColorFor(input.actorId, input.color),
			...(typeof input.x === "number" && Number.isFinite(input.x) ? { x: input.x } : prev?.x !== undefined && input.visible !== false ? { x: prev.x } : {}),
			...(typeof input.y === "number" && Number.isFinite(input.y) ? { y: input.y } : prev?.y !== undefined && input.visible !== false ? { y: prev.y } : {}),
			visible: input.visible !== false,
			...(input.label !== undefined ? { label: cleanCursorLabel(input.label) } : prev?.label && input.visible !== false ? { label: prev.label } : {}),
			...(data !== undefined ? { data } : {}),
			ts: this.now(),
		};
		if (cursor.visible === false && cursor.data === undefined) {
			map.delete(key);
		} else {
			map.set(key, cursor);
		}
		this.bus.publish("pine/canvas_cursor", { agent, session, cursor }, { persist: false, source: "pine" });
		this.onCursor?.(agent, session, cursor, excludeGrantId);
		return cursor;
	}

	/** List active (non-expired) cursors/presence entries for a room (optionally filtered by surface/targetId). */
	listCursors(agent: string, session: string, opts?: { surface?: CursorSurface; targetId?: string }): SurfaceCursor[] {
		const map = this.cursors.get(roomKey(agent, session));
		if (!map) return [];
		const now = this.now();
		const out: SurfaceCursor[] = [];
		for (const [k, entry] of map) {
			const ttl = entry.data !== undefined ? PRESENCE_TTL_MS : CURSOR_TTL_MS;
			if (now - entry.ts > ttl) {
				map.delete(k);
				continue;
			}
			if (opts?.surface && entry.surface !== opts.surface) continue;
			if (opts?.targetId !== undefined && entry.targetId !== opts.targetId) continue;
			out.push(entry);
		}
		return out;
	}

	/** Ask an open owner canvas frame to execute an async JS snippet and return its JSON result. */
	requestRun(
		agent: string,
		session: string,
		canvasId: string,
		code: string,
		waitMs = 10_000,
	): Promise<{ ok: boolean; value?: unknown; error?: string }> {
		const doc = this.readDoc(agent, session, canvasId);
		if (!doc) return Promise.resolve({ ok: false, error: `no such canvas "${canvasId}"` });
		const timeout = Math.max(500, Math.min(30_000, Math.floor(waitMs || 10_000)));
		const runId = crypto.randomUUID();
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				this.pendingRuns.delete(runId);
				resolve({ ok: false, error: "no open canvas frame answered in time" });
			}, timeout);
			this.pendingRuns.set(runId, { runId, agent, session, canvasId: doc.id, resolve, timer });
			this.bus.publish(
				"pine/canvas_run",
				{ agent, session, canvasId: doc.id, runId, code },
				{ persist: false, source: `agent:${agent}` },
			);
		});
	}

	/** Settle a pending `canvas.run` call from an open owner frame. */
	resolveRun(runId: string, result: { ok: boolean; value?: unknown; error?: string }): boolean {
		const pending = this.pendingRuns.get(runId);
		if (!pending) return false;
		clearTimeout(pending.timer);
		this.pendingRuns.delete(runId);
		pending.resolve(result);
		return true;
	}

	/** Remove all canvases for a conversation (called when deleting/dropping a conversation). */
	dropConversation(agent: string, session: string): void {
		const idx = this.readIndex(agent, session);
		for (const id of idx.ids) this.kv.set(docKey(agent, session, id), null);
		this.kv.set(indexKey(agent, session), null);
		this.cursors.delete(roomKey(agent, session));
	}

	/** Move all canvases when a conversation is renamed or moved between agents. */
	moveConversation(fromAgent: string, fromSession: string, toAgent: string, toSession: string): void {
		if (fromAgent === toAgent && fromSession === toSession) return;
		const idx = this.readIndex(fromAgent, fromSession);
		if (!idx.ids.length && !idx.open) return;
		for (const id of idx.ids) {
			const doc = this.readDoc(fromAgent, fromSession, id);
			if (doc) this.writeDoc(toAgent, toSession, doc);
			this.kv.set(docKey(fromAgent, fromSession, id), null);
		}
		this.writeIndex(toAgent, toSession, idx);
		this.kv.set(indexKey(fromAgent, fromSession), null);
		this.cursors.delete(roomKey(fromAgent, fromSession));
	}
}
