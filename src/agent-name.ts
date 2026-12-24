// What an agent is called where its owner reads it. Its id stays what pine works with: folders, addresses, routes and
// commands carry the id, and a name only ever stands in for it on a screen. Pure and Node-free: the app checks with it too.

export const MAX_AGENT_NAME = 40;

/** A name as it is kept: composed characters, single plain spaces, none around it. */
export const tidyAgentName = (given: string): string => given.normalize("NFC").replace(/\s+/gu, " ").trim();

/** Characters in a name as its reader counts them: an emoji of several parts is one. */
const lengthOf = (text: string): number => [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].length;

/** What joins two letters or the parts of an emoji, where it has both beside it. Anywhere else it is only unseen. */
const JOINERS = /(?<=[\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}])[\u200c\u200d](?=[\p{L}\p{Extended_Pictographic}])/gu;

/**
 * Whether a text can be an agent's name: up to `MAX_AGENT_NAME` characters with a letter, a digit or an emoji among
 * them. Nothing that is not seen or that turns the text around it, and none of the marks that would end the name
 * where it stands in a sentence to a model.
 */
export function isAgentName(v: unknown): v is string {
	if (typeof v !== "string" || !v || v.length > 200 || v !== tidyAgentName(v)) return false;
	if (/[\p{Cc}\p{Cf}\p{Cs}\p{Co}<>"`]/u.test(v.replace(JOINERS, ""))) return false;
	return /[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u.test(v) && lengthOf(v) <= MAX_AGENT_NAME;
}

/** What two names or ids are compared by: "Pine Bot", "pine-bot" and "PINE_BOT" would be taken for each other. */
export const agentNameKey = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/\p{Cf}+/gu, "").replace(/[\s_-]+/gu, "-");

/** The other agent that already goes by a name, by its own name or its id. */
export function agentNameTaken(agents: Iterable<{ id: string; name?: string }>, id: string | undefined, name: string): string | undefined {
	const key = agentNameKey(name);
	for (const a of agents) if (a.id !== id && (agentNameKey(a.id) === key || (a.name && agentNameKey(a.name) === key))) return a.id;
	return undefined;
}

/** An id for a new agent from the name its owner typed ("Estado da Lei" is estado-da-lei), or "" where none can be made. */
export function agentIdFrom(name: string): string {
	const id = name.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9_]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 31).replace(/[-_]+$/, "");
	return id.length > 1 ? id : "";
}

/** The name beside the id, for a list a model reads: it is told of an agent by either, and names it by its id. */
export const calledOf = (agent: { name?: string } | undefined): string => (agent?.name ? `, called "${agent.name}"` : "");
