// What an agent is called on screen: the name its owner gave it, else its id. Everything the owner reads goes through
// `agentName`; keys, addresses, commands and what is sent to the daemon keep the id. The list is the store's, which
// hands it over once (`namesFrom`), so that the modules without a store say the same.

let listed: () => ReadonlyArray<{ id: string; name?: string }> = () => [];

export const namesFrom = (agents: () => ReadonlyArray<{ id: string; name?: string }>): void => void (listed = agents);

/** An agent that is not this pine's (`scout@laptop`), or that is gone, goes by its id. */
export const agentName = (id: string): string => listed().find((a) => a.id === id)?.name ?? id;
