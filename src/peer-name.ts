// What a paired computer is called, and the address it is reached by. The address (`studio-mac` in
// `main@studio-mac`) is part of agent targets, permission rules, file names and model references, so it is
// plain lowercase and never changes after pairing. The name is the owner's, in any letters, and only stands in
// for it where a person reads it. Pure and Node-free: the app uses it too.

export const MAX_PEER_LABEL = 40;

/** A name as it is kept: composed characters, single plain spaces, none around it. */
export const tidyPeerLabel = (given: string): string => given.normalize("NFC").replace(/\s+/gu, " ").trim();

/** Whether a text can be a computer's name: it has a letter or digit, and nothing unseen or that would end it where it stands in a sentence to a model. */
export function isPeerLabel(v: unknown): v is string {
	if (typeof v !== "string" || !v || v !== tidyPeerLabel(v) || [...v].length > MAX_PEER_LABEL) return false;
	return !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}<>"`]/u.test(v) && /[\p{L}\p{N}]/u.test(v);
}

/** The address made of a name ("Living Room Mac" is living-room-mac), or "" where none can be made. */
export const peerAddressFrom = (name: string): string =>
	name.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 28).replace(/-+$/, "");

/** What a peer is called: the owner's name for it, else its address written as a name (studio-mac is Studio Mac). */
export const peerLabel = (peer: { name: string; label?: string }): string =>
	peer.label ?? peer.name.split("-").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");

/** What two names are compared by: "Living Room Mac" and "living-room-mac" would be taken for each other. */
export const peerLabelKey = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[\s_-]+/gu, "-");

/** What an agent of a peer is called by itself: its name, else its id. A main agent without a name goes by its computer: there is one on each, and "main" does not tell them apart. */
export const remoteAgentTitle = (agent: { id: string; name?: string; main?: boolean }, computer: string): string =>
	agent.name ?? ((agent.main ?? agent.id === "main") ? computer : agent.id);

/** The same where nothing beside it says which computer it is on: "Pine Bot on Studio Mac". */
export const remoteAgentLabel = (agent: { id: string; name?: string; main?: boolean }, computer: string): string => {
	const title = remoteAgentTitle(agent, computer);
	return title === computer ? computer : `${title} on ${computer}`;
};

/** Valid peer alias: lowercase alphanumeric + hyphens, 1–32 chars, starting with alphanumeric. */
export const PEER_NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const REMOTE_AGENT_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

/**
 * Whether `patterns` (an agent's `delegates` list) permits delegating to `<agentId>@<peerName>`.
 * Security invariant (Rule 19): bare `"*"` is strictly local-only for non-main agents.
 * The main agent sees all paired remote targets by default in owner turns (`isMain && patterns.includes("*")`);
 * untrusted runs must ALWAYS match an explicit remote pattern (`"<agent>@<peer>"`, `"*@<peer>"`, or `"*@*"`).
 */
export function matchRemoteDelegate(
	patterns: string[],
	agentId: string,
	peerName: string,
	opts?: { isMain?: boolean; trust?: "owner" | "untrusted" },
): boolean {
	if (!REMOTE_AGENT_RE.test(agentId) || !PEER_NAME_RE.test(peerName)) return false;
	if (opts?.isMain && opts?.trust !== "untrusted" && patterns.includes("*")) return true;
	for (const p of patterns) {
		if (p === "*@*") return true;
		if (p === `*@${peerName}`) return true;
		if (p === `${agentId}@*`) return true;
		if (p === `${agentId}@${peerName}`) return true;
	}
	return false;
}
