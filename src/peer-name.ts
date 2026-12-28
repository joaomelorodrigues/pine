// What a paired computer is called, and the address it is reached by. The address (`andreia-mac` in
// `main@andreia-mac`) is part of agent targets, permission rules, file names and model references, so it is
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

/** The address made of a name ("Mac da Andreia" is mac-da-andreia), or "" where none can be made. */
export const peerAddressFrom = (name: string): string =>
	name.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+/, "").slice(0, 28).replace(/-+$/, "");

/** What a peer is called: the owner's name for it, else its address written as a name (andreia-mac is Andreia Mac). */
export const peerLabel = (peer: { name: string; label?: string }): string =>
	peer.label ?? peer.name.split("-").filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");

/** What two names are compared by: "Mac da Andreia" and "mac-da-andreia" would be taken for each other. */
export const peerLabelKey = (text: string): string => text.normalize("NFKC").toLowerCase().replace(/[\s_-]+/gu, "-");

/** What an agent of a peer is called by itself: its name, else its id. A main agent without a name goes by its computer: there is one on each, and "main" does not tell them apart. */
export const remoteAgentTitle = (agent: { id: string; name?: string; main?: boolean }, computer: string): string =>
	agent.name ?? ((agent.main ?? agent.id === "main") ? computer : agent.id);

/** The same where nothing beside it says which computer it is on: "Pine Bot on Andreia Mac". */
export const remoteAgentLabel = (agent: { id: string; name?: string; main?: boolean }, computer: string): string => {
	const title = remoteAgentTitle(agent, computer);
	return title === computer ? computer : `${title} on ${computer}`;
};
