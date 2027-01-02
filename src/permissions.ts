// Persistent ordered permission rules ("allow" | "ask" | "deny"), evaluated top-to-bottom where
// the last matching rule wins. Global rules (pine.json) run first, then per-agent rules (agent.json).

export const PERMISSION_EFFECTS = ["allow", "ask", "deny"] as const;
export type PermissionEffect = (typeof PERMISSION_EFFECTS)[number];

export interface PermissionRule {
	/** Tool or action category, e.g. "bash", "browser:local", "browser:login", "computer", "send", "mcp:github", "write", "*". */
	action: string;
	/** Glob matched against the action's target (command, host:port, app name, source, path, tool, or "*"). */
	target: string;
	/** Decision when this rule is the last matching rule. */
	effect: PermissionEffect;
}

/** A reusable rule offered on an approval prompt so the owner can save it permanently with one click. */
export interface PersistOffer {
	action: string;
	target: string;
	/** Short human-readable label shown on the button, e.g. "Safari", "192.168.1.10:8080", "git push --force*". */
	label: string;
}

const CASE_INSENSITIVE_ACTIONS = new Set(["computer", "browser:local", "browser:login", "browser:cdp", "canvas:net", "send"]);

/** Match the fixed-width parts in order. Taking the earliest match leaves the most room for
 * the next part and avoids backtracking across combinations of stars on long commands. */
function matchGlob(pattern: string, value: string, ignoreCase: boolean, question: boolean): boolean {
	if (pattern === "*" || pattern === value) return true;
	if (!pattern || (!ignoreCase && !pattern.includes("*") && !(question && pattern.includes("?")))) return false;
	const parts = pattern.split("*");
	let at = 0;
	for (const [i, part] of parts.entries()) {
		if (!part) continue;
		const literal = part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\?/g, question ? "." : "\\?");
		const re = new RegExp(`${i === 0 ? "^" : ""}${literal}${i === parts.length - 1 ? "$" : ""}`, ignoreCase ? "gi" : "g");
		re.lastIndex = at;
		if (!re.test(value)) return false;
		at = re.lastIndex;
	}
	return true;
}

/** Tool patterns support `*` only. */
export function globMatch(pattern: string, value: string): boolean {
	return matchGlob(pattern, value, false, false);
}

/** Permission rules also accept `?` for one character. */
export function permissionGlob(pattern: string, value: string, ignoreCase = false): boolean {
	return matchGlob(pattern, value, ignoreCase, true);
}

/** Whether a single rule matches an (action, target) pair. */
export function ruleMatches(rule: PermissionRule, action: string, target: string): boolean {
	if (!permissionGlob(rule.action, action, true)) return false;
	const icase = CASE_INSENSITIVE_ACTIONS.has(action.toLowerCase());
	if (permissionGlob(rule.target, target, icase)) return true;
	// Shell convenience: "git push *" matches both "git push" and "git push origin main".
	if (action === "bash" && rule.target.endsWith(" *")) {
		const bare = rule.target.slice(0, -2);
		if (bare && permissionGlob(bare, target, false)) return true;
	}
	return false;
}

/** Evaluate ordered permission rules; the last matching rule wins, or undefined if none match. */
export function matchPermission(rules: readonly PermissionRule[], action: string, target: string): PermissionEffect | undefined {
	return rules.findLast((rule) => ruleMatches(rule, action, target))?.effect;
}

/**
 * Whether a `browser:local` rule names a concrete host or domain suffix (e.g. "app.ts.net:443",
 * "*.home.arpa:*", "intranet:8080") rather than a catch-all host wildcard ("*", "*:*", "*:443").
 */
export function isExplicitBrowserLocalRule(rule: PermissionRule): boolean {
	if (rule.action.toLowerCase() !== "browser:local") return false;
	const raw = rule.target.trim();
	const host = raw.startsWith("[")
		? raw.slice(1, raw.indexOf("]") >= 0 ? raw.indexOf("]") : undefined)
		: raw.includes(":") ? raw.slice(0, raw.lastIndexOf(":")) : raw;
	return /[a-z0-9-]/i.test(host);
}

/** Validate a single raw permission rule, pushing clear problems on error. */
export function parsePermissionRule(raw: unknown, where: string, problems: string[]): PermissionRule | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
		problems.push(`${where}: must be an object with action, target, and effect`);
		return undefined;
	}
	const r = raw as Record<string, unknown>;
	const action = typeof r.action === "string" ? r.action.trim() : "";
	const target = typeof r.target === "string" ? r.target.trim() : "";
	const effect = typeof r.effect === "string" ? r.effect.trim() : "";
	if (!action) problems.push(`${where}: action must be a non-empty string`);
	if (!target) problems.push(`${where}: target must be a non-empty string`);
	if (!PERMISSION_EFFECTS.includes(effect as PermissionEffect)) {
		problems.push(`${where}: effect must be one of ${PERMISSION_EFFECTS.join(", ")} (got "${effect}")`);
	}
	if (!action || !target || !PERMISSION_EFFECTS.includes(effect as PermissionEffect)) return undefined;
	return { action, target, effect: effect as PermissionEffect };
}

/** Validate a permissions array from pine.json or agent.json. */
export function loadPermissions(raw: unknown, where: string, problems: string[]): PermissionRule[] {
	if (raw === undefined) return [];
	if (!Array.isArray(raw)) {
		problems.push(`${where}: must be an array of { action, target, effect } rules`);
		return [];
	}
	const out: PermissionRule[] = [];
	for (let i = 0; i < raw.length; i++) {
		const parsed = parsePermissionRule(raw[i], `${where}[${i}]`, problems);
		if (parsed) out.push(parsed);
	}
	return out;
}

/** Build a clean reusable target pattern for a shell command offered for persistent approval. */
export function suggestBashTarget(command: string): string {
	const text = command.trim().replace(/\s+/g, " ");
	if (!text) return "*";
	const words = text.split(" ");
	if (words[0] === "sudo" && words[1]) return `sudo ${words[1]} *`;
	if (words[0] === "git" && words[1]) {
		if (words[1] === "push" && words.some((w) => w === "--force" || w === "-f")) return "git push --force*";
		return `git ${words[1]} *`;
	}
	if (words.length <= 2) return text;
	return `${words[0]} ${words[1]} *`;
}

export const samePermissionRule = (a: PermissionRule, b: PermissionRule): boolean =>
	a.action === b.action && a.target === b.target && a.effect === b.effect;
