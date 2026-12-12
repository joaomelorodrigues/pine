// Conversations the owner references from the composer: each reference names another conversation
// by `(agent, session)` with optional display metadata (`title`, `group`, `last`). The daemon appends
// a short metadata note to the prompt and records a scoped read-only grant (`read_conversation` only,
// that target only, from the referencing conversation only). Pure, with no Node imports: both the
// daemon and the desktop/web/mobile page share it.

export interface SentReference {
	agent: string;
	session: string;
	title?: string;
	group?: string;
	last?: number;
}

export const MAX_REFERENCES = 10;

const MAX_AGENT_CHARS = 120;
const MAX_SESSION_CHARS = 200;
const MAX_TITLE_CHARS = 200;
const MAX_GROUP_CHARS = 120;
const URL_PREFIX = "pine://conversation/";

export const sameReference = (a: { agent: string; session: string }, b: { agent: string; session: string }): boolean =>
	a.agent === b.agent && a.session === b.session;

export const isUntrustedSession = (session: string): boolean => session.endsWith("~u");

export function readReferences(raw: unknown): SentReference[] | string {
	if (!Array.isArray(raw)) return "references is a list of { agent, session, title?, group? }";
	if (raw.length > MAX_REFERENCES) return `at most ${MAX_REFERENCES} references`;
	const out: SentReference[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (!item || typeof item !== "object") return "each reference is { agent, session, title?, group? }";
		const { agent, session, title, group, last } = item as { agent?: unknown; session?: unknown; title?: unknown; group?: unknown; last?: unknown };
		if (typeof agent !== "string" || !agent.trim()) return "each reference needs a non-empty agent";
		if (typeof session !== "string" || !session.trim()) return "each reference needs a non-empty session";
		const cleanAgent = agent.trim();
		const cleanSession = session.trim();
		if (cleanAgent.length > MAX_AGENT_CHARS) return `a reference's agent has at most ${MAX_AGENT_CHARS} characters`;
		if (cleanSession.length > MAX_SESSION_CHARS) return `a reference's session has at most ${MAX_SESSION_CHARS} characters`;
		if (title !== undefined && typeof title !== "string") return "a reference's title is a string";
		if (group !== undefined && typeof group !== "string") return "a reference's group is a string";
		if (last !== undefined && (typeof last !== "number" || !Number.isFinite(new Date(last).getTime()) || last < 0)) return "a reference's last timestamp is a non-negative number";
		const key = `${cleanAgent}\0${cleanSession}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const cleanTitle = typeof title === "string" ? title.trim().slice(0, MAX_TITLE_CHARS) : "";
		const cleanGroup = typeof group === "string" ? group.trim().slice(0, MAX_GROUP_CHARS) : "";
		out.push({
			agent: cleanAgent,
			session: cleanSession,
			...(cleanTitle ? { title: cleanTitle } : {}),
			...(cleanGroup ? { group: cleanGroup } : {}),
			...(typeof last === "number" ? { last } : {}),
		});
	}
	return out;
}

export function referenceUrl(ref: { agent: string; session: string }): string {
	return `${URL_PREFIX}${encodeURIComponent(ref.agent)}/${encodeURIComponent(ref.session)}`;
}

export function parseReferenceUrl(text: string): { agent: string; session: string } | null {
	const trimmed = text.trim();
	if (!trimmed.startsWith(URL_PREFIX)) return null;
	const rest = trimmed.slice(URL_PREFIX.length);
	if (!rest || /\s/.test(rest)) return null;
	const slash = rest.indexOf("/");
	if (slash <= 0 || slash === rest.length - 1) return null;
	const rawAgent = rest.slice(0, slash);
	const rawSession = rest.slice(slash + 1);
	if (rawSession.includes("/") || rawSession.includes("?") || rawSession.includes("#")) return null;
	try {
		const agent = decodeURIComponent(rawAgent).trim();
		const session = decodeURIComponent(rawSession).trim();
		if (!agent || !session) return null;
		return { agent, session };
	} catch {
		return null;
	}
}

export function parseReferenceUrls(text: string): { agent: string; session: string }[] | null {
	const trimmed = text.trim();
	if (!trimmed) return null;
	const parts = trimmed.split(/\s+/);
	const out: { agent: string; session: string }[] = [];
	const seen = new Set<string>();
	for (const part of parts) {
		const parsed = parseReferenceUrl(part);
		if (!parsed) return null;
		const key = `${parsed.agent}\0${parsed.session}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(parsed);
	}
	return out.length ? out : null;
}

/**
 * Format the bracketed pine note appended to an owner's prompt when conversations are referenced.
 * Single reference: one bracketed line. Multiple: a bracketed multi-line block with one line per reference.
 */
export function formatReferencesNote(refs: ReadonlyArray<SentReference>): string {
	if (!refs.length) return "";
	const lineOf = (r: SentReference) => {
		const title = r.title?.trim() || r.session;
		const date = r.last ? new Date(r.last).toISOString().slice(0, 10) : undefined;
		const details = [
			`agent ${r.agent}`,
			`name "${r.session}"`,
			...(r.group ? [`group "${r.group}"`] : []),
			...(date ? [`last activity ${date}`] : []),
		].join(", ");
		return `"${title}" (${details})`;
	};
	if (refs.length === 1) {
		const r = refs[0];
		return `[your owner references another conversation: ${lineOf(r)}. Access: read-only, granted by this message; read it with read_conversation (name "${r.session}", agent "${r.agent}") from this conversation only.]`;
	}
	const lines = refs.map((r) => `- ${lineOf(r)} -> read_conversation (name "${r.session}", agent "${r.agent}")`).join("\n");
	return `[your owner references ${refs.length} other conversations:\n${lines}\nAccess: read-only, granted by this message; read them with read_conversation from this conversation only.]`;
}

const REFERENCES_NOTE_RE = /(?:\n\n)?\[your owner references (?:another conversation|\d+ other conversations):[\s\S]*?from this conversation only\.\]$/;

/** Remove the conversation-references pine note appended to an owner's prompt. */
export function stripReferencesNote(text: string): string {
	return text.replace(REFERENCES_NOTE_RE, "");
}
