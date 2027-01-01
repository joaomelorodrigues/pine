// Conversations the owner references from the composer: each reference names another conversation
// by `(agent, session)` with optional display metadata (`title`, `last`). The daemon appends
// a short metadata note to the prompt and records a scoped read-only grant (`read_conversation` only,
// that target only, from the referencing conversation only). Pure, with no Node imports: both the
// daemon and the desktop/web/mobile page share it.

export interface SentReference {
	agent: string;
	session: string;
	title?: string;
	last?: number;
}

export const MAX_REFERENCES = 10;

const MAX_AGENT_CHARS = 120;
const MAX_SESSION_CHARS = 200;
const MAX_TITLE_CHARS = 200;
const MAX_LINK_CHARS = 1024;
const URL_PREFIX = "pine://conversation/";
const HASH_PREFIX = "conversation=";

/** Default Pine web client origin used for clickable conversation links when no custom service is configured. */
export const DEFAULT_CONVERSATION_SERVICE = "https://pine-main.drcmda.workers.dev";

export const sameReference = (a: { agent: string; session: string }, b: { agent: string; session: string }): boolean =>
	a.agent === b.agent && a.session === b.session;

export const isUntrustedSession = (session: string): boolean => session.endsWith("~u");

export function readReferences(raw: unknown): SentReference[] | string {
	if (!Array.isArray(raw)) return "references is a list of { agent, session, title? }";
	if (raw.length > MAX_REFERENCES) return `at most ${MAX_REFERENCES} references`;
	const out: SentReference[] = [];
	const seen = new Set<string>();
	for (const item of raw) {
		if (!item || typeof item !== "object") return "each reference is { agent, session, title? }";
		const { agent, session, title, last } = item as { agent?: unknown; session?: unknown; title?: unknown; last?: unknown };
		if (typeof agent !== "string" || !agent.trim()) return "each reference needs a non-empty agent";
		if (typeof session !== "string" || !session.trim()) return "each reference needs a non-empty session";
		const cleanAgent = agent.trim();
		const cleanSession = session.trim();
		if (cleanAgent.length > MAX_AGENT_CHARS) return `a reference's agent has at most ${MAX_AGENT_CHARS} characters`;
		if (cleanSession.length > MAX_SESSION_CHARS) return `a reference's session has at most ${MAX_SESSION_CHARS} characters`;
		if (title !== undefined && typeof title !== "string") return "a reference's title is a string";
		if (last !== undefined && (typeof last !== "number" || !Number.isFinite(new Date(last).getTime()) || last < 0)) return "a reference's last timestamp is a non-negative number";
		const key = `${cleanAgent}\0${cleanSession}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const cleanTitle = typeof title === "string" ? title.trim().slice(0, MAX_TITLE_CHARS) : "";
		out.push({
			agent: cleanAgent,
			session: cleanSession,
			...(cleanTitle ? { title: cleanTitle } : {}),
			...(typeof last === "number" ? { last } : {}),
		});
	}
	return out;
}

export function referenceUrl(ref: { agent: string; session: string }): string {
	return `${URL_PREFIX}${encodeURIComponent(ref.agent)}/${encodeURIComponent(ref.session)}`;
}

/**
 * Clickable HTTPS link to a conversation (`https://<service>/#conversation=<agent>/<session>`).
 * Uses the URL fragment so the target stays client-side and is never sent in HTTP requests,
 * while remaining clickable in GitHub PRs, docs, and chat apps that strip custom `pine://` schemes.
 */
export function conversationLink(ref: { agent: string; session: string }, service?: string): string {
	let origin = DEFAULT_CONVERSATION_SERVICE;
	if (service) {
		try {
			const u = new URL(service.trim());
			if ((u.protocol === "https:" || u.protocol === "http:") && u.hostname && !u.username && !u.password) {
				origin = u.origin;
			}
		} catch {
			// fall back to default service
		}
	}
	return `${origin}/#${HASH_PREFIX}${encodeURIComponent(ref.agent)}/${encodeURIComponent(ref.session)}`;
}

function parseConversationPair(rest: string): { agent: string; session: string } | null {
	if (!rest || /[\s\0-\x1f\x7f]/.test(rest)) return null;
	const slash = rest.indexOf("/");
	if (slash <= 0 || slash === rest.length - 1) return null;
	const rawAgent = rest.slice(0, slash);
	const rawSession = rest.slice(slash + 1);
	if (rawSession.includes("/") || rawSession.includes("?") || rawSession.includes("#")) return null;
	try {
		const agent = decodeURIComponent(rawAgent).trim();
		const session = decodeURIComponent(rawSession).trim();
		if (!agent || !session || agent.length > MAX_AGENT_CHARS || session.length > MAX_SESSION_CHARS) return null;
		return { agent, session };
	} catch {
		return null;
	}
}

/** Parse a `pine://conversation/<agent>/<session>` custom-scheme URL strictly. */
export function parseNativeReferenceUrl(text: string): { agent: string; session: string } | null {
	const trimmed = text.trim();
	if (!trimmed || trimmed.length > MAX_LINK_CHARS) return null;
	if (!trimmed.toLowerCase().startsWith(URL_PREFIX)) return null;
	return parseConversationPair(trimmed.slice(URL_PREFIX.length));
}

/**
 * Parse a Pine conversation link in either custom-scheme form (`pine://conversation/<agent>/<session>`)
 * or clickable HTTPS web form (`https://<service>/#conversation=<agent>/<session>`).
 */
export function parseReferenceUrl(text: string): { agent: string; session: string } | null {
	const trimmed = text.trim();
	if (!trimmed || trimmed.length > MAX_LINK_CHARS || /[\s\0-\x1f\x7f]/.test(trimmed)) return null;
	const native = parseNativeReferenceUrl(trimmed);
	if (native) return native;
	if (!/^https?:\/\//i.test(trimmed)) return null;
	try {
		const u = new URL(trimmed);
		if ((u.protocol !== "https:" && u.protocol !== "http:") || !u.hostname) return null;
		const hash = u.hash.startsWith("#") ? u.hash.slice(1) : "";
		if (!hash.startsWith(HASH_PREFIX)) return null;
		return parseConversationPair(hash.slice(HASH_PREFIX.length));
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
