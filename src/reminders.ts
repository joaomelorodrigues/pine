import { loadSchedules, type PineConfig, type ScheduleConfig } from "./config.ts";
import type { Kv } from "./store.ts";

// One private KV entry per scope. Agent ids are nonempty, so the empty suffix is for all agents.
export const remindersKey = (agentId?: string) => `reminders:${agentId ?? ""}`;

/** Rebuild the timer topic from the current scope. Only the fields add_schedule accepts for a reminder travel with it. */
export function reminder(raw: unknown, agentId?: string): ScheduleConfig {
	if (!raw || typeof raw !== "object") throw new Error("invalid reminder");
	const { name, task, at, session, cron, every, start } = raw as Record<string, unknown>;
	if (cron !== undefined || every !== undefined || start !== undefined || (session !== undefined && (typeof session !== "string" || !agentId))) {
		throw new Error("a reminder needs one time and a conversation of its own agent");
	}
	const problems: string[] = [];
	const [s] = loadSchedules([{ name, task, at, session }], problems, "reminders", agentId);
	if (problems.length || typeof name !== "string" || !s?.task || s.task.length > 4000 || s.at === undefined || !Number.isFinite(new Date(s.at).getTime())) {
		throw new Error("a reminder needs a valid name, task and time");
	}
	return { ...s, runtime: true };
}

/** Include reminders in the same list the scheduler, cleanup and agent administration already use. */
export function restoreReminders(cfg: PineConfig, kv: Kv, warn: (message: string) => void): void {
	const restore = (list: ScheduleConfig[], agentId?: string) => {
		const saved = kv.get<unknown>(remindersKey(agentId));
		if (saved == null) return;
		if (!Array.isArray(saved)) return warn(`invalid reminders for ${agentId ?? "all agents"}`);
		const names = new Set(list.map((s) => s.name));
		for (const raw of saved) {
			let s: ScheduleConfig;
			try {
				s = reminder(raw, agentId);
			} catch {
				warn(`skipping an invalid reminder for ${agentId ?? "all agents"}`);
				continue;
			}
			// An owner may have added a schedule by hand while pine was down.
			if (names.has(s.name)) {
				warn(`skipping reminder "${s.name}" for ${agentId ?? "all agents"} because a schedule already has that name`);
				continue;
			}
			list.push(s);
			names.add(s.name);
		}
	};
	restore(cfg.schedules);
	for (const agent of Object.values(cfg.agents)) restore(agent.schedules, agent.id);
}

/** Replace a scope's reminders in a single database write. The last removal leaves no entry behind. */
export function saveReminders(kv: Kv, agentId: string | undefined, list: ScheduleConfig[]): void {
	const key = remindersKey(agentId);
	const saved = list.filter((s) => s.runtime).map(({ name, at, task, session }) => ({ name, at, task, session }));
	if (saved.length) kv.set(key, saved);
	else kv.delete(key);
}
