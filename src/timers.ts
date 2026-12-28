import fs from "node:fs";
import path from "node:path";
import { loadConfig, type PineConfig, type RouteConfig, type ScheduleConfig, scheduleCountFor, subscriptionCountFor } from "./config.ts";
import { editJson } from "./mcp-config.ts";
import { reminder, restoreReminders, saveReminders } from "./reminders.ts";
import { automationsChanged, type Router } from "./router.ts";
import type { Bus, Kv } from "./store.ts";
import { errText, type Logger, runAt } from "./util.ts";

type Field = Set<number> | null; // null: any value

const MAX_DAYS_IN_MONTH = [0, 31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function parseField(expr: string, min: number, max: number): Field {
	if (expr === "*" || expr === "*/1") return null;
	const out = new Set<number>();
	for (const part of expr.split(",")) {
		const m = part.match(/^(\*|\d+)(?:-(\d+))?(?:\/(\d+))?$/);
		if (!m || (m[1] === "*" && m[2] !== undefined)) throw new Error(`invalid cron field "${expr}"`);
		const step = m[3] ? Number(m[3]) : 1;
		const from = m[1] === "*" ? min : Number(m[1]);
		const to = m[1] === "*" ? max : m[2] !== undefined ? Number(m[2]) : m[3] ? max : from;
		if (from < min || to > max || from > to || step < 1) throw new Error(`cron field "${expr}" out of range ${min}-${max}`);
		for (let v = from; v <= to; v += step) out.add(v);
	}
	return out;
}

interface CronFields {
	minute: Field;
	hour: Field;
	dom: Field;
	month: Field;
	dow: Field;
}

function parseCronFields(expr: string): CronFields {
	const f = expr.trim().split(/\s+/);
	if (f.length !== 5) throw new Error(`cron expression needs 5 fields: "${expr}"`);
	const minute = parseField(f[0], 0, 59);
	const hour = parseField(f[1], 0, 23);
	const dom = parseField(f[2], 1, 31);
	const month = parseField(f[3], 1, 12);
	const dowRaw = parseField(f[4], 0, 7);
	const dow = dowRaw && new Set([...dowRaw].map((d) => d % 7));
	if (!dow && dom && month) {
		const possible = [...month].some((mo) => [...dom].some((day) => day <= MAX_DAYS_IN_MONTH[mo]));
		if (!possible) throw new Error(`cron expression "${expr}" matches no valid calendar date`);
	}
	return { minute, hour, dom, month, dow };
}

/** Five fields: minute hour day-of-month month day-of-week (0 or 7 is Sunday). Local time. */
export function parseCron(expr: string): (d: Date) => boolean {
	const { minute, hour, dom, month, dow } = parseCronFields(expr);
	return (d) => {
		if (minute && !minute.has(d.getMinutes())) return false;
		if (hour && !hour.has(d.getHours())) return false;
		if (month && !month.has(d.getMonth() + 1)) return false;
		const domOk = !dom || dom.has(d.getDate());
		const dowOk = !dow || dow.has(d.getDay());
		// As in cron: when both day fields are restricted, either may match.
		return dom && dow ? domOk || dowOk : domOk && dowOk;
	};
}

function nextCronTime(expr: string, fromMs: number): number | undefined {
	const { minute, hour, dom, month, dow } = parseCronFields(expr);
	const d = new Date((minuteOf(fromMs) + 1) * 60_000);
	const limitYear = d.getFullYear() + 8;
	const dayMatches = (dt: Date) => {
		const domOk = !dom || dom.has(dt.getDate());
		const dowOk = !dow || dow.has(dt.getDay());
		return dom && dow ? domOk || dowOk : domOk && dowOk;
	};
	while (d.getFullYear() <= limitYear) {
		if (month && !month.has(d.getMonth() + 1)) {
			d.setMonth(d.getMonth() + 1, 1);
			d.setHours(0, 0, 0, 0);
			continue;
		}
		if (!dayMatches(d)) {
			d.setDate(d.getDate() + 1);
			d.setHours(0, 0, 0, 0);
			continue;
		}
		if (hour && !hour.has(d.getHours())) {
			d.setHours(d.getHours() + 1, 0, 0, 0);
			continue;
		}
		if (minute && !minute.has(d.getMinutes())) {
			d.setTime(d.getTime() + 60_000);
			continue;
		}
		return d.getTime();
	}
	return undefined;
}

const minuteOf = (ms: number) => Math.floor(ms / 60_000);
const scheduleKey = (name: string, agent?: string) => agent ? `${name}@${agent}` : name;
/** A moment as it is written into a file and shown to people: local time, to the minute or second. */
export const localTime = (ms: number) => {
	const d = new Date(ms);
	const two = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}${d.getSeconds() ? `:${two(d.getSeconds())}` : ""}`;
};
const span = (ms: number) => (ms % 3_600_000 === 0 ? `${ms / 3_600_000}h` : ms % 60_000 === 0 ? `${ms / 60_000}m` : ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`);
/** When a schedule fires, in words. */
export const whenText = (s: Pick<ScheduleConfig, "cron" | "every" | "at" | "start">) => (s.start ? "each time pine starts" : s.cron ? `at the times "${s.cron}" (minute hour day month weekday)` : s.every ? `every ${span(s.every)}` : `once, at ${localTime(s.at!).replace("T", " ")}`);

export interface ScheduleInfo {
	name: string;
	/** "global", or the agent it belongs to. */
	scope: string;
	/** The conversation it wakes, for an agent's own. */
	session?: string;
	when: string;
	task?: string;
	/** The next time it fires, if that can be said. */
	next?: number;
	/** True while the owning agent's subscriptions and schedules are paused. */
	paused?: boolean;
	topic: string;
	/** Its times as a form takes them again: exactly one of the four. */
	cron?: string;
	every?: string;
	at?: string;
	start?: boolean;
}

interface Entry {
	key: string;
	name: string;
	scope: string;
	s: ScheduleConfig;
}

/**
 * The scheduler: everything in pine that happens because of the time.
 *
 * A schedule fires at set times (cron), every so often, once, or each time pine has started. Firing publishes an event on
 * `timer/<name>` (`timer/<name>@<agent>` for an agent's own). A schedule with a task also wakes
 * whoever it is for with that task: one conversation of an agent, an agent's main conversation,
 * or every agent. Schedules are made by the owner, in the files or by asking an agent, so what
 * they start counts as the owner's wish.
 */
export class Scheduler {
	private cfg: PineConfig;
	private bus: Bus;
	private kv: Kv;
	private router?: Router;
	private log: Logger;
	private handles = new Set<() => void>();
	private intervals = new Map<string, number>();
	private routes: string[] = [];
	private crons = new Map<string, (d: Date) => boolean>();
	/** What pine does itself every so many days (`chore`), and the clock that looks whether one is due. */
	private chores: Array<{ key: string; days: () => number; run: () => void }> = [];
	private choreClock?: NodeJS.Timeout;

	constructor(cfg: PineConfig, bus: Bus, kv: Kv, log: Logger, router?: Router) {
		this.cfg = cfg;
		this.bus = bus;
		this.kv = kv;
		this.log = log;
		this.router = router;
	}

	/** Every schedule with its key: those for all agents by name, an agent's own as name@agent. */
	private all(): Entry[] {
		return [...this.cfg.schedules.map((s) => ({ key: s.name, name: s.name, scope: "global", s })), ...Object.values(this.cfg.agents).flatMap((a) => a.schedules.map((s) => ({ key: scheduleKey(s.name, a.id), name: s.name, scope: a.id, s })))];
	}

	/** An agent's own schedule is paused while that agent is paused. Global schedules still fire for unpaused agents and routes, while paused agents are omitted in `wire()`. */
	private isPaused(e: Entry): boolean {
		return e.scope !== "global" && Boolean(this.cfg.agents[e.scope]?.subscriptionsPaused);
	}

	/** How many schedules apply to an agent (its own plus global task schedules). */
	countFor(agentId: string): number {
		return scheduleCountFor(this.cfg, agentId);
	}

	/** Clear `subscriptionsPaused` once an agent has no remaining subscriptions or schedules, so future ones start live. */
	private clearPausedIfEmpty(agentId: string): void {
		const agent = this.cfg.agents[agentId];
		if (!agent?.subscriptionsPaused || subscriptionCountFor(this.cfg, agentId) > 0 || scheduleCountFor(this.cfg, agentId) > 0) return;
		agent.subscriptionsPaused = false;
		editJson(path.join(agent.dir, "agent.json"), (json) => {
			delete json.subscriptionsPaused;
		});
	}

	/** Re-wire and re-arm schedules after an agent's pause state changed. */
	setPaused(agentId: string, paused: boolean): void {
		if (!paused) {
			const agent = this.cfg.agents[agentId];
			const nowMin = minuteOf(Date.now());
			// Advance last-fired minute for previously run crons so a later restart does not catch up runs skipped while paused.
			for (const s of agent?.schedules ?? []) {
				if (!s.cron) continue;
				const k = `timer:${scheduleKey(s.name, agentId)}`;
				if (this.kv.get<number | null>(k) != null) this.kv.set(k, nowMin);
			}
		}
		this.wire();
		this.arm();
	}

	/** Pause or resume directly when no SourceHost is mounted. */
	setPausedStandalone(agentId: string, paused: boolean): boolean {
		const agent = this.cfg.agents[agentId];
		if (!agent) throw new Error(`unknown agent "${agentId}"`);
		if (agent.subscriptionsPaused === paused) return agent.subscriptionsPaused;
		editJson(path.join(agent.dir, "agent.json"), (json) => {
			if (paused) json.subscriptionsPaused = true;
			else delete json.subscriptionsPaused;
		});
		agent.subscriptionsPaused = paused;
		this.setPaused(agentId, paused);
		automationsChanged(this.bus);
		return agent.subscriptionsPaused;
	}

	private match(expr: string): (d: Date) => boolean {
		let m = this.crons.get(expr);
		if (!m) this.crons.set(expr, (m = parseCron(expr)));
		return m;
	}

	start(): void {
		restoreReminders(this.cfg, this.kv, (message) => this.log.warn(message));
		// The routes before the catching up: a catch-up publishes the wake-up of a schedule with a task, and a
		// wake-up sent before its route is there reaches nobody while the time itself has been written down
		// already, so the run would never come again.
		this.wire();
		const now = minuteOf(Date.now());
		for (const e of this.all()) {
			if (!e.s.cron || !e.s.catchUp || this.isPaused(e)) continue;
			const last = this.kv.get<number | null>(`timer:${e.key}`);
			if (last == null) continue;
			const matches = this.match(e.s.cron);
			for (let m = Math.max(last + 1, now - 7 * 24 * 60); m < now; m++) {
				if (!matches(new Date(m * 60_000))) continue;
				this.log.info(`schedule ${e.key}: catching up a run missed at ${new Date(m * 60_000).toISOString()}`);
				this.fire(e, m * 60_000, true);
				break;
			}
		}
		this.arm();
	}

	/**
	 * pine is up (its agents, its sources, its routes): what was scheduled for that moment fires now. Called
	 * once by what starts pine, and by nothing else: a schedule added while pine runs waits for the next start.
	 */
	started(): void {
		for (const e of this.all()) if (e.s.start && !this.isPaused(e)) this.fire(e, Date.now(), false);
		// And what pine does itself every so many days: looked at now, and every hour from here on.
		this.choresDue();
		this.choreClock = setInterval(() => this.choresDue(), 3_600_000);
		this.choreClock.unref?.();
	}

	/**
	 * Something pine does itself every `days` days, by the owner's setting (0: never): the tidying of the
	 * agents' workspaces. When it was last done is kept, so it does not go by how long this pine has been
	 * running: it is looked at when pine has started and every hour, and one whose time passed while pine
	 * was off is done then. Seen for the first time, it counts from now.
	 */
	chore(key: string, days: () => number, run: () => void): void {
		this.chores.push({ key, days, run });
	}

	private choresDue(now = Date.now()): void {
		for (const c of this.chores) {
			const days = c.days();
			if (!(days > 0)) continue;
			const last = this.kv.get<number>(`chore:${c.key}`);
			if (last !== undefined && now - last < days * 86_400_000) continue;
			this.kv.set(`chore:${c.key}`, now);
			if (last === undefined) continue;
			try {
				c.run();
			} catch (e) {
				this.log.warn(`could not start ${c.key}: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
	}

	private disarm(): void {
		for (const cancel of this.handles) cancel();
		this.handles.clear();
		this.crons.clear();
	}

	stop(): void {
		clearInterval(this.choreClock);
		this.disarm();
		this.intervals.clear();
		for (const name of this.routes) this.router?.remove(name);
		this.routes = [];
	}

	/** A schedule with a task wakes whoever it is for: the routes that do so, rebuilt whenever a schedule or the list of agents changes. */
	private wire(): void {
		if (!this.router) return;
		for (const name of this.routes) this.router.remove(name);
		this.routes = [];
		for (const e of this.all()) {
			if (!e.s.task) continue;
			for (const agent of e.scope === "global" ? Object.keys(this.cfg.agents) : [e.scope]) {
				if (this.cfg.agents[agent]?.subscriptionsPaused) continue;
				const route: RouteConfig = {
					name: `schedule:${agent}:${e.key}`,
					on: [e.s.topic],
					// Only genuine timer events from Scheduler.fire() may trigger a schedule route.
					when: { source: "timer" },
					agent,
					session: e.s.session ?? "main",
					// The task as it was written, and a word on it when it comes late. Not a template of its own: braces in a task stay braces.
					prompt: "{{payload.task}}{{payload.note}}",
					preface: `[It is time for your schedule "${e.name}" (${whenText(e.s)}). It was set up at your owner's wish, and this is what it says to do now. If there is nothing to do or to tell, say so in one line.]`,
					label: `schedule: ${e.name}`,
				};
				this.router.add(route);
				this.routes.push(route.name);
			}
		}
	}

	/** Set the clocks: one look every quarter minute for the cron times, an interval for each "every", a timeout for each "at". */
	private arm(): void {
		this.disarm();
		const entries = this.all().filter((e) => !this.isPaused(e));
		const tick = () => {
			const now = Date.now();
			const date = new Date(now);
			for (const e of this.all()) {
				if (this.isPaused(e) || !e.s.cron || !this.match(e.s.cron)(date) || this.kv.get<number>(`timer:${e.key}`) === minuteOf(now)) continue;
				this.fire(e, now, false);
			}
		};
		if (entries.some((e) => e.s.cron)) {
			tick();
			const clock = setInterval(tick, 15_000).unref();
			this.handles.add(() => clearInterval(clock));
		}
		// Editing another schedule must not restart an interval.
		const previous = this.intervals;
		this.intervals = new Map();
		for (const e of entries) {
			const period = e.s.every;
			if (!period && e.s.at === undefined) continue;
			const due = (at: number) => {
				if (period) this.intervals.set(e.key, at);
				const cancel = runAt(at, () => {
					this.handles.delete(cancel);
					// Updating an agent reloads its schedules as new objects, even if their times didn't change.
					const current = this.all().find((x) => x.key === e.key);
					if (!current || current.s.every !== period || current.s.at !== e.s.at) return;
					const now = Date.now();
					this.fire(current, at, !period && now - at > 60_000);
					if (!period) {
						if (this.drop(e.scope === "global" ? undefined : e.scope, e.name)) automationsChanged(this.bus);
						return;
					}
					// A late interval fires once. Skip missed periods without walking through them one by one.
					due(at + period * (Math.floor((now - at) / period) + 1));
				}, true);
				this.handles.add(cancel);
			};
			due(period ? previous.get(e.key) ?? Date.now() + period : e.s.at!);
		}
	}

	private fire(e: Entry, at: number, late: boolean): void {
		const s = e.s;
		this.kv.set(`timer:${e.key}`, minuteOf(Date.now()));
		const extra = s.payload && typeof s.payload === "object" && !Array.isArray(s.payload) ? s.payload : s.payload !== undefined ? { value: s.payload } : {};
		const note = late ? `\n\n(This was due at ${localTime(at).replace("T", " ")} and comes late: pine was not running then.)` : undefined;
		this.bus.publish(s.topic, { name: s.name, scheduled: new Date(at).toISOString(), late: late || undefined, ...(s.task ? { task: s.task, note } : {}), ...extra }, { source: "timer", trust: "owner" });
	}

	/** The next time a schedule fires. */
	private next(e: Entry, paused = this.isPaused(e)): number | undefined {
		if (paused) return undefined;
		if (e.s.start) return undefined;
		if (e.s.at !== undefined) return e.s.at;
		if (e.s.every) return this.intervals.get(e.key) ?? Date.now() + e.s.every;
		return nextCronTime(e.s.cron!, Date.now());
	}

	private info(e: Entry, paused = this.isPaused(e)): ScheduleInfo {
		return { name: e.name, scope: e.scope, session: e.scope === "global" ? undefined : (e.s.session ?? "main"), when: whenText(e.s), task: e.s.task, next: this.next(e, paused), ...(paused ? { paused: true } : {}), topic: e.s.topic, ...(e.s.start ? { start: true } : e.s.cron ? { cron: e.s.cron } : e.s.every ? { every: span(e.s.every) } : e.s.at !== undefined ? { at: localTime(e.s.at).replace("T", " ").slice(0, 16) } : {}) };
	}

	list(): ScheduleInfo[] {
		return this.all().map((e) => this.info(e));
	}

	/** What one agent has: its own schedules, in whichever conversation, and those for all agents that carry a task. */
	available(agentId: string): ScheduleInfo[] {
		const agentPaused = Boolean(this.cfg.agents[agentId]?.subscriptionsPaused);
		return this.all().filter((e) => e.scope === agentId || (e.scope === "global" && e.s.task)).map((e) => this.info(e, agentPaused || this.isPaused(e)));
	}

	private checkName(name: unknown, replacing?: ScheduleConfig): void {
		if (this.all().some((e) => e.name === name && e.s !== replacing)) throw new Error(`a schedule named "${name}" exists already. Pick another name, or remove that one first`);
	}

	/** Check a schedule before anybody is asked. Keep the exact instant until we know where it will be stored. */
	check(raw: { name: string; task: string; cron?: string; every?: string; at?: string | number; start?: boolean; session?: string }, replacing?: ScheduleConfig): Record<string, unknown> {
		const name = String(raw.name ?? "").trim();
		if (!/^[a-z][a-z0-9_-]{0,39}$/.test(name)) throw new Error(`"${name}" is not a usable name: lowercase letters, digits, - and _, starting with a letter (for example morning, dentist)`);
		this.checkName(name, replacing);
		const task = String(raw.task ?? "").trim();
		if (!task) throw new Error(`a schedule needs a "task": what you are to do when it is time, written so that it is self-contained`);
		if (task.length > 4000) throw new Error("that task is too long for a schedule (4000 characters at most). Write the procedure down as a skill and name it in the task");
		if (raw.cron) parseCron(raw.cron);
		return { name, ...(raw.cron ? { cron: raw.cron.trim() } : {}), ...(raw.every ? { every: raw.every } : {}), ...(raw.at !== undefined ? { at: raw.at } : {}), ...(raw.start ? { start: true } : {}), task, ...(raw.session && raw.session !== "main" ? { session: raw.session } : {}) };
	}

	private file = (agentId?: string) => (agentId ? path.join(this.cfg.agents[agentId].dir, "agent.json") : path.join(this.cfg.home, "pine.json"));

	/** Only one-time schedules made by add_schedule start out in the private store. */
	add(agentId: string | undefined, entry: Record<string, unknown>, origin: "owner" | "tool" = "owner"): ScheduleInfo {
		// A different conversation may have taken the name while the owner was being asked.
		if (origin === "tool") this.checkName(entry.name);
		return this.save(agentId, entry, origin === "tool" && entry.at !== undefined);
	}

	/** Read a file-backed change back through the normal loader, restoring the original on failure. */
	private saveConfig(agentId: string | undefined, entry: Record<string, unknown>, replacing?: ScheduleConfig): ScheduleConfig {
		const file = this.file(agentId);
		const before = fs.readFileSync(file, "utf8");
		editJson(file, (json) => {
			const schedules = Array.isArray(json.schedules) ? json.schedules : [];
			const kept = replacing && !replacing.runtime ? schedules.filter((s: any) => s?.name !== replacing.name) : schedules;
			json.schedules = [...kept, typeof entry.at === "number" ? { ...entry, at: localTime(entry.at) } : entry];
		});
		try {
			const fresh = loadConfig(this.cfg.home);
			const list = agentId ? fresh.agents[agentId].schedules : fresh.schedules;
			const made = list.find((s) => s.name === entry.name)!;
			// Turning a reminder into a recurring schedule moves it to config only after validation.
			if (replacing?.runtime) {
				const live = agentId ? this.cfg.agents[agentId].schedules : this.cfg.schedules;
				saveReminders(this.kv, agentId, live.filter((s) => s !== replacing));
			}
			return made;
		} catch (e) {
			fs.writeFileSync(file, before);
			throw new Error(errText(e).replace(/^[\s\S]*?schedules\[\d+\]: /, ""));
		}
	}

	private save(agentId: string | undefined, entry: Record<string, unknown>, runtime: boolean, replacing?: ScheduleConfig): ScheduleInfo {
		const agent = agentId ? this.cfg.agents[agentId] : undefined;
		if (agentId && !agent) throw new Error(`unknown agent "${agentId}"`);
		const live = agent ? agent.schedules : this.cfg.schedules;
		const made = runtime ? reminder(entry, agentId) : this.saveConfig(agentId, entry, replacing);
		if (runtime) saveReminders(this.kv, agentId, [...live.filter((s) => s !== replacing), made]);
		if (replacing) {
			live.splice(live.indexOf(replacing), 1);
			const oldKey = scheduleKey(replacing.name, agentId);
			if (made.name !== replacing.name || made.cron !== replacing.cron) this.kv.delete(`timer:${oldKey}`);
			if (made.every !== replacing.every) this.intervals.delete(oldKey);
		}
		live.push(made);
		this.wire();
		this.arm();
		automationsChanged(this.bus);
		this.log.info(`schedule ${made.name} added ${agent ? `for ${agent.id}${made.session ? `/${made.session}` : ""}` : "for all agents"} (${whenText(made)})`);
		return this.info({ key: scheduleKey(made.name, agentId), name: made.name, scope: agent?.id ?? "global", s: made });
	}

	/** Firing, cancellation and conversation removal all delete from the schedule's own store. */
	private drop(agentId: string | undefined, name: string): boolean {
		const agent = agentId ? this.cfg.agents[agentId] : undefined;
		const list = agent ? agent.schedules : this.cfg.schedules;
		const at = list.findIndex((s) => s.name === name);
		if (at < 0) return false;
		if (list[at].runtime) {
			saveReminders(this.kv, agentId, list.filter((s) => s.name !== name));
		} else {
			editJson(this.file(agentId), (json) => {
				json.schedules = (Array.isArray(json.schedules) ? json.schedules : []).filter((s: any) => s?.name !== name);
				if (!json.schedules.length) delete json.schedules;
			});
		}
		list.splice(at, 1);
		this.kv.delete(`timer:${scheduleKey(name, agentId)}`);
		if (agentId) this.clearPausedIfEmpty(agentId);
		else for (const a of Object.values(this.cfg.agents)) this.clearPausedIfEmpty(a.id);
		this.wire();
		return true;
	}

	remove(agentId: string | undefined, name: string): boolean {
		const done = this.drop(agentId, name);
		if (done) {
			this.arm();
			automationsChanged(this.bus);
			this.log.info(`schedule ${name} removed ${agentId ? `from ${agentId}` : "for all agents"}`);
		}
		return done;
	}

	/** Keep the old schedule and its last firing until the replacement passes validation. */
	replace(agentId: string | undefined, name: string, raw: Parameters<Scheduler["check"]>[0]): ScheduleInfo {
		const agent = agentId ? this.cfg.agents[agentId] : undefined;
		if (agentId && !agent) throw new Error(`unknown agent "${agentId}"`);
		const list = agent ? agent.schedules : this.cfg.schedules;
		const at = list.findIndex((s) => s.name === name);
		if (at < 0) throw new Error(`there is no schedule "${name}" ${agent ? `of ${agent.id}` : "for all agents"}`);
		const old = list[at];
		return this.save(agentId, this.check(raw, old), Boolean(old.runtime && raw.at !== undefined), old);
	}

	/** A conversation was removed: what was scheduled for it alone goes with it. */
	closeSession(agentId: string, session: string): string[] {
		const names = (this.cfg.agents[agentId]?.schedules ?? []).filter((s) => s.session === session).map((s) => s.name);
		for (const name of names) this.drop(agentId, name);
		if (names.length) this.arm();
		return names;
	}

	/** A conversation got another name: its schedules follow it. */
	renameSession(agentId: string, from: string, to: string): void {
		const agent = this.cfg.agents[agentId];
		const moving = agent?.schedules.filter((s) => s.session === from);
		if (!moving?.length) return;
		if (moving.some((s) => !s.runtime)) {
			editJson(this.file(agentId), (json) => {
				for (const s of Array.isArray(json.schedules) ? json.schedules : []) if (s?.session === from) s.session = to;
			});
		}
		if (moving.some((s) => s.runtime)) saveReminders(this.kv, agentId, agent.schedules.map((s) => s.session === from ? { ...s, session: to } : s));
		for (const s of moving) s.session = to;
		this.wire();
	}

	/** Agents were added or removed: whom a schedule for all agents wakes has changed. */
	agentsChanged(): void {
		this.wire();
		this.arm();
	}

	/** An agent got another id: its schedules are keyed, published and routed under the new one, from now on. */
	agentRenamed(): void {
		this.agentsChanged();
	}
}
