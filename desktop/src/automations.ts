// The sources, schedules and routes of the agents, as `@` in the composer lists and writes them.
import type { Route, Schedule, SourceInfo } from "./api.ts";
import { EVERY } from "./entries.ts";

/** The agent in a line of a source's subscribers: "books", "books/side", "books (a fresh conversation …)". */
const subscriber = (who: string) => who.split(/[/ ]/)[0];

export type Automation = { kind: "source"; source: SourceInfo } | { kind: "schedule"; schedule: Schedule } | { kind: "route"; route: Route };

export interface AutomationLists {
	sources: SourceInfo[];
	schedules: Schedule[];
	routes: Route[];
}

/**
 * Whom an automation is for: agent ids, or `EVERY`. A source is each of its subscribers' (else its scope's), a
 * schedule its scope's, a route its `of`, wake target, or run sandbox agent(s), or else the main agent's.
 */
function ownersOf(a: Automation, main: string): string[] {
	if (a.kind === "schedule") return [a.schedule.scope === "global" ? EVERY : a.schedule.scope];
	if (a.kind === "route") {
		const who = [...new Set([a.route.of, a.route.agent, a.route.run?.agent].filter((x): x is string => Boolean(x)))];
		return who.length ? who : [main];
	}
	const subscribed = a.source.subscribers.map((who) => (who === EVERY ? EVERY : subscriber(who)));
	return subscribed.length ? [...new Set(subscribed)] : [a.source.scope === "global" ? EVERY : a.source.scope];
}

/** What `@` writes for an automation: `@schedule:morning@books`, and `@schedule:morning` where it is for all agents. */
export function automationMention(a: Automation): string {
	const [name, of] = a.kind === "source" ? [a.source.name, a.source.scope] : a.kind === "schedule" ? [a.schedule.name, a.schedule.scope] : [a.route.name, a.route.of];
	return `${a.kind}:${name}${of && of !== "global" ? `@${of}` : ""}`;
}

/** The automations under the agent each is for, in the order of `agents`; what is for all of them (`EVERY`) comes first. */
export function automationsByAgent(lists: AutomationLists, agents: string[], main: string): Array<{ agent: string; items: Automation[] }> {
	const all: Automation[] = [...lists.sources.map((source) => ({ kind: "source" as const, source })), ...lists.schedules.map((schedule) => ({ kind: "schedule" as const, schedule })), ...lists.routes.map((route) => ({ kind: "route" as const, route }))];
	return [EVERY, ...agents].map((agent) => ({ agent, items: all.filter((a) => ownersOf(a, main).includes(agent)) })).filter((s) => s.items.length);
}
