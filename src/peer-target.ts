// Who may hand work to an agent of a paired computer (`<agent>@<peer>`). Pure and Node-free: the daemon decides by it
// (src/peers.ts), and the app says with it beforehand what will be refused.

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
