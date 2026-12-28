// What an agent is called on screen: the name its owner gave it, else its id. Everything the owner reads goes through
// `agentName`; keys, addresses, commands and what is sent to the daemon keep the id. The list is the store's, which
// hands it over once (`namesFrom`), so that the modules without a store say the same.
import { remoteAgentName } from "./peer-names.ts";

let listed: () => ReadonlyArray<{ id: string; name?: string }> = () => [];

export const namesFrom = (agents: () => ReadonlyArray<{ id: string; name?: string }>): void => void (listed = agents);

/** One of a paired computer (`main@andreia-mac`) goes by the computer's name. Any other that is not this pine's, or that is gone, goes by its id. */
export const agentName = (id: string): string => listed().find((a) => a.id === id)?.name ?? remoteAgentName(id) ?? id;
