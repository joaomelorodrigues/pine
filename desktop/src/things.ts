// What Settings and the Agent tab of the side panel share about the things an agent can be given (sources,
// schedules, routes, skills, MCP servers): how one is said in words, whom it concerns, the sign that a list
// changed, and the one dialog a route, a schedule or a skill opens in, wherever its row was clicked.
// No React and no page: Settings.tsx draws the dialog (`ThingDialog`), App.tsx holds it over whatever is in front.
import { api, type AskQuestion, type Route, type Schedule, type Skill, type SourceInfo, type Extension } from "./api.ts";
import type { AutomationLists } from "./lenses.ts";
import { LISTS, Model, store } from "./model.ts";
import type { Place } from "./settings-index.ts";
import { short } from "./text.ts";

/** A route, a schedule or a skill to open in its dialog: one there is, or a new one (for `agent`, or for all agents; `defaultAgent` pre-fills without locking). */
export type Thing =
	| { kind: "route"; route?: Route; agent?: string; defaultAgent?: string }
	| { kind: "schedule"; schedule?: Schedule; agent?: string; defaultAgent?: string }
	| { kind: "source"; agent?: string; defaultAgent?: string }
	| { kind: "skill"; skill?: Skill; agent?: string }
	/** An installed extension, or (without one) a new one to install: from `source` when it is known already. */
	| { kind: "extension"; extension?: Extension; agent?: string; source?: string };

class Opened extends Model {
	thing?: Thing;
}
/** The thing whose dialog is open, if one is. */
export const OPENED = new Opened();
export const openThing = (thing: Thing | undefined) => ((OPENED.thing = thing), OPENED.touch());

/** A schedule's times in a few words, for a row with little room: "every 6h", "once, 2026-12-24 17:00", or its cron line. */
export const whenShort = (x: Schedule) => (x.every ? `every ${x.every}` : x.at ? `once, ${x.at}` : (x.cron ?? x.when));

export { LISTS };
/** Says that one of the lists changed, so that every list on screen asks again (`LISTS`). */
export const changed = () => LISTS.touch();

let automations: { host: string; v: number; lists: Promise<AutomationLists>; known?: AutomationLists } | undefined;
/** The automations as last heard of, for a list that cannot wait: `automationLists` has the present ones. */
export const knownAutomations = () => (automations?.host === (store.service.host ?? "") ? automations.known : undefined);
/** The automations of every agent, asked for again only once one of them changed: `@` wants them at every key. */
export function automationLists(): Promise<AutomationLists> {
	const host = store.service.host ?? "";
	if (automations?.host === host && automations.v === LISTS.v) return automations.lists;
	const lists = Promise.all([api.sources(), api.schedules(), api.routes()]).then(([sources, schedules, routes]) => ({ sources, schedules, routes }));
	const asked: NonNullable<typeof automations> = { host, v: LISTS.v, lists, known: knownAutomations() };
	automations = asked;
	lists.then(
		(known) => void (asked.known = known),
		() => void (automations === asked && (automations = undefined)),
	);
	return lists;
}

// A time in milliseconds as pine.json writes it: 5m, 30s, 2h.
export const span = (ms: number) => (ms % 3_600_000 === 0 ? `${ms / 3_600_000}h` : ms % 60_000 === 0 ? `${ms / 60_000}m` : ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`);

export const conversationOf = (session: string | undefined) => (!session || session === "main" ? "in the main conversation" : session === "new" ? "in a new conversation" : `in the conversation ${session}`);

// The three kinds of answer a decision has (src/ask.ts), and what a filter on each looks like.
export const DECIDE_ANSWERS = {
	yesno: { label: "Yes or no", said: "yes or no", field: "yes", filter: '{"gte": 0.8}', about: "The answer is how likely a yes is, from 0 to 1." },
	choice: { label: "One of several", said: "one of", field: "choice", filter: '"invoice"', about: "The answer is the name of the option that fits best." },
	score: { label: "A level", said: "a level of", field: "score", filter: '{"gte": 1}', about: "The answer is the level that fits and its position, where 0 is the lowest." },
} as const;

export const decideSaid = (questions: Record<string, AskQuestion>) =>
	Object.entries(questions)
		.map(([name, q]) => `${name}: “${short(q.question, 80)}” (${DECIDE_ANSWERS[q.type]?.said ?? q.type}${q.options ? ` ${Object.keys(q.options).join(", ")}` : q.levels ? ` ${q.levels.join(", ")}` : ""})`)
		.join(" and ");

/** A route in the words of the form that makes one: when what arrives, then what happens. */
export function routeSaid(r: Route): { when: string; then: string } {
	const when = [
		r.on.join(" or "),
		r.when ? `only if ${JSON.stringify(r.when)}` : "",
		r.throttleMs ? `at most one per ${span(r.throttleMs)}` : "",
		r.debounceMs ? `a burst all at once, after ${span(r.debounceMs)} without another` : "",
	].filter(Boolean).join(", ");
	const then = [
		r.set ? `set ${Object.entries(r.set).map(([k, v]) => `${k} to ${JSON.stringify(v)}`).join(" and ")}` : "",
		r.call ? `ask ${r.call.model ?? "the default model"} once: “${short(r.call.prompt, 80)}”` : "",
		r.ask ? `decide with ${r.ask.model ?? "the default model"}, ${decideSaid(r.ask.questions)}` : "",
		r.run ? `run “${short(r.run.command, 80)}”${r.run.agent ? ` as ${r.run.agent}` : ""}` : "",
		r.publish ? (r.ask && r.publish.payload === undefined ? `publish the answers as ${r.publish.topic}` : r.call && r.publish.payload === undefined ? `publish the answer as ${r.publish.topic}` : `publish ${r.publish.topic}${r.publish.payload !== undefined ? ` with ${short(JSON.stringify(r.publish.payload), 60)}` : ""}`) : "",
		r.agent ? `wake ${r.agent} ${conversationOf(r.session)}${r.prompt ? `: “${short(r.prompt, 100)}”` : ", with the event"}` : "",
	].filter(Boolean).join(", then ");
	return { when, then };
}

// Whom a schedule wakes, in the words of the form that makes one.
export const wakes = (scope: string, session?: string) => (scope === "global" ? "all agents, each in its main conversation" : `${scope} ${conversationOf(session)}`);

/**
 * What a route saved again from the form keeps of what the form does not show, as text like every field the
 * form sends: whether its events count as yours, and for a route that still wakes an agent, whenBusy and reply.
 */
export const routeKept = (was: Route | undefined, wakesAgent: boolean): Record<string, string> => ({
	...(was?.trust ? { trust: was.trust } : {}),
	...(wakesAgent && was?.whenBusy ? { whenBusy: was.whenBusy } : {}),
	...(wakesAgent && was?.reply !== undefined ? { reply: JSON.stringify(was.reply) } : {}),
});

/** Whether a route concerns an agent: the agent made it, it wakes the agent, or it runs in the agent's sandbox. */
export const routeOf = (r: Route, agent: string) => r.of === agent || r.agent === agent || r.run?.agent === agent;

/** Where a source's row lives in Settings: the Events page's Sources tab for global sources, or its agent's Capabilities tab. */
export function sourcePlace(x: Pick<SourceInfo, "scope" | "name">, hasAgent: boolean): Place {
	const find = `[data-find="source:${x.scope}:${x.name}"]`;
	return x.scope === "global" || !hasAgent ? { section: "events", tab: "sources", find } : { section: "agents", agent: x.scope, tab: "capabilities", find };
}

/** Where a thing found in Settings is: its page opens, and the page shows it (see Settings below). */
export function goTo(place: Place): void {
	store.settingsFind = place.find || place.filter || place.tab ? { find: place.find, filter: place.filter, tab: place.tab } : undefined;
	store.openSettings(place.section, place.agent);
}
