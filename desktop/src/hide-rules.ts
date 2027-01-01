/** A user-defined sidebar exclusion rule: either plain text (substring) or `/regex/flags`. */
export interface HideRule {
	pattern: string;
	enabled: boolean;
}

export const MAX_HIDE_RULES = 50;
export const MAX_HIDE_PATTERN = 200;

export type ParsedHidePattern =
	| { ok: true; kind: "regex" | "text"; test: (text: string) => boolean }
	| { ok: false; error: string };

/**
 * Parses a hide pattern into a reusable matcher.
 * - `/body/flags` compiles as a RegExp (defaults to case-insensitive `i` when no flags are given;
 *   rejects stateful `g`/`y` or unknown flags).
 * - Any other non-empty text matches as a case-insensitive substring.
 */
export function parseHidePattern(raw: string): ParsedHidePattern {
	const trimmed = raw.trim();
	if (!trimmed) return { ok: false, error: "Enter a pattern" };
	if (trimmed.length > MAX_HIDE_PATTERN) return { ok: false, error: `Pattern is too long (max ${MAX_HIDE_PATTERN} chars)` };
	if (trimmed.includes("\0")) return { ok: false, error: "Invalid character in pattern" };

	if (trimmed.startsWith("/") && trimmed.lastIndexOf("/") > 0) {
		const last = trimmed.lastIndexOf("/");
		const body = trimmed.slice(1, last);
		const rawFlags = trimmed.slice(last + 1);
		if (!body) return { ok: false, error: "Regex cannot be empty" };
		if (/[^imsuv]/.test(rawFlags)) {
			return { ok: false, error: `Unsupported regex flags "${rawFlags}"` };
		}
		const flags = rawFlags || "i";
		try {
			const re = new RegExp(body, flags);
			return { ok: true, kind: "regex", test: (text) => re.test(text) };
		} catch (err) {
			const msg = err instanceof Error ? err.message : "Invalid regular expression";
			return { ok: false, error: msg.replace(/^Invalid regular expression:\s*/i, "") };
		}
	}

	const needle = trimmed.toLowerCase();
	return { ok: true, kind: "text", test: (text) => text.toLowerCase().includes(needle) };
}

/** Whether a parsed pattern matches a conversation's session id or display title. */
export function matchesHidePattern(compiled: { test: (text: string) => boolean }, session: string, title: string): boolean {
	return compiled.test(session) || (title !== session && compiled.test(title));
}

/** Compiles all enabled, valid rules once per render pass. Invalid persisted patterns are skipped cleanly. */
export function compileHideRules(rules: readonly HideRule[]): Array<{ pattern: string; test: (text: string) => boolean }> {
	const out: Array<{ pattern: string; test: (text: string) => boolean }> = [];
	for (const rule of rules) {
		if (!rule.enabled) continue;
		const parsed = parseHidePattern(rule.pattern);
		if (parsed.ok) out.push({ pattern: rule.pattern, test: parsed.test });
	}
	return out;
}

/** Sanitizes persisted hide rules (deduplicated by trimmed pattern, bounded in length and count). */
export function cleanHideRules(raw: unknown): HideRule[] {
	if (!Array.isArray(raw)) return [];
	const out: HideRule[] = [];
	const seen = new Set<string>();
	for (const entry of raw) {
		if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
		const r = entry as Record<string, unknown>;
		if (typeof r.pattern !== "string") continue;
		const pattern = r.pattern.trim();
		if (!pattern || pattern.length > MAX_HIDE_PATTERN || pattern.includes("\0") || seen.has(pattern)) continue;
		seen.add(pattern);
		out.push({ pattern, enabled: r.enabled !== false });
		if (out.length >= MAX_HIDE_RULES) break;
	}
	return out;
}
