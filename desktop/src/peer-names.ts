// What a paired computer and its agents are called on screen. Keys, addresses (`main@andreia-mac`) and what is sent
// to the daemon keep the address (src/peer-name.ts). The store hands its lists over once (`peersFrom`), so that the
// modules without a store say the same.
import { peerLabel, remoteAgentLabel } from "../../src/peer-name.ts";

interface Listed {
	peers: ReadonlyArray<{ name: string; label?: string }>;
	agents: ReadonlyArray<{ target: string; label?: string }>;
}

let listed: () => Listed = () => ({ peers: [], agents: [] });

export const peersFrom = (lists: () => Listed): void => void (listed = lists);

/** A paired computer by its address: the name its owner gave it, else the address written as a name. */
export const computerName = (address: string): string => peerLabel(listed().peers.find((p) => p.name === address) ?? { name: address });

/** An agent of a paired computer by its address; undefined for one that is not of a computer in the list. */
export function remoteAgentName(target: string): string | undefined {
	const at = target.lastIndexOf("@");
	const computer = target.slice(at + 1);
	const { peers, agents } = listed();
	if (at < 1 || !peers.some((p) => p.name === computer)) return undefined;
	return agents.find((a) => a.target === target)?.label ?? remoteAgentLabel({ id: target.slice(0, at) }, computerName(computer));
}

/** The line under an agent of a paired computer. The main one is known by its computer: what its instructions begin with says nothing of it, whether it can be reached does. */
export function remoteAgentAbout(target: string, agent: { main?: boolean; description?: string; online: boolean } | undefined): string {
	const at = target.lastIndexOf("@");
	if (agent?.main ?? target.slice(0, at) === "main") return agent?.online ? "Online" : "Offline";
	return agent?.description || `On ${computerName(target.slice(at + 1))}`;
}
