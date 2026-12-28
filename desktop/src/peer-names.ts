// What a paired computer and its agents are called on screen. Keys, addresses (`main@studio-mac`) and what is sent
// to the daemon keep the address (src/peer-name.ts). The store hands its lists over once (`peersFrom`), so that the
// modules without a store say the same.
import { peerLabel, remoteAgentLabel, remoteAgentTitle } from "../../src/peer-name.ts";

interface Listed {
	peers: ReadonlyArray<{ name: string; label?: string }>;
	agents: ReadonlyArray<{ target: string; main?: boolean; online: boolean }>;
}

let listed: () => Listed = () => ({ peers: [], agents: [] });

export const peersFrom = (lists: () => Listed): void => void (listed = lists);

/** A paired computer by its address: the name its owner gave it, else the address written as a name. */
export const computerName = (address: string): string => peerLabel(listed().peers.find((p) => p.name === address) ?? { name: address });

/** An agent of a paired computer by its address; undefined for one that is not of a computer in the list. */
function remote(target: string): { id: string; main?: boolean; online: boolean; computer: string } | undefined {
	const at = target.lastIndexOf("@");
	const computer = target.slice(at + 1);
	const { peers, agents } = listed();
	if (at < 1 || !peers.some((p) => p.name === computer)) return undefined;
	const known = agents.find((a) => a.target === target);
	return { id: target.slice(0, at), main: known?.main, online: known?.online ?? false, computer: computerName(computer) };
}

/** Where it stands by itself: "dev on Studio Mac". */
export function remoteAgentName(target: string): string | undefined {
	const a = remote(target);
	return a && remoteAgentLabel(a, a.computer);
}

/** In a list, where a second text says the computer: "dev" and "Studio Mac". One that goes by its computer's name has no second text. */
export function remoteAgentInList(target: string): { title: string; computer?: string } | undefined {
	const a = remote(target);
	if (!a) return undefined;
	const title = remoteAgentTitle(a, a.computer);
	return { title, ...(title === a.computer ? {} : { computer: a.computer }) };
}

/** The line under it: where it is and whether it can be reached. What its instructions begin with, which a local agent shows here, is seldom written for its owner. */
export function remoteAgentAbout(target: string): string {
	const online = remote(target)?.online ? "Online" : "Offline";
	return [remoteAgentInList(target)?.computer, online].filter(Boolean).join(" · ");
}

/** An agent as the owner reads it: one of a paired computer by its name, one of this pine by its id. */
export const shownAgent = (id: string): string => remoteAgentName(id) ?? id;
