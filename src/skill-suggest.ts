/**
 * Colon-scoped `/skill:` autocomplete shared by the Pine app and the terminal UI:
 *   /skill:                 -> extension namespaces (`<pack>:`) + standalone skills
 *   /skill:<pack>:          -> skills inside `<pack>`
 *   /skill:<query>          -> matching packs, standalone skills, and pack skills directly
 *   /skill:<pack>:<query>   -> skills inside `<pack>` matching `<query>`
 *
 * Items with `submenu: true` end with `:` and keep autocomplete open for the next segment.
 */

export interface SkillEntry {
	name: string;
	description: string;
	scope: "local" | "agent" | "global";
	agent?: string;
	session?: string;
	agents?: string[];
	fromExtension?: string;
	argumentHint?: string;
	project?: boolean;
	standard?: boolean;
}

export interface SkillSuggestion {
	/** Value after the leading `/`, e.g. `"skill:"`, `"skill:mattpocock-skills:"`, `"skill:mattpocock-skills:grill-me"`, `"skill:invoices"`. */
	value: string;
	/** Displayed label with leading `/` and optional argument hint. */
	label: string;
	about?: string;
	/** True for namespace steps ending in `:` (`/skill:`, `/skill:<pack>:`) — insert without trailing space and open the next menu. */
	submenu?: boolean;
}

/** Precedence among non-extension skills (nearest wins): conversation -> project -> agent -> global -> ~/.agents/skills. */
const skillRank = (s: SkillEntry): number => {
	if (s.standard) return 4;
	if (s.scope === "local") return s.project ? 1 : 0;
	if (s.scope === "agent") return 2;
	return 3;
};

/** Skills active for one conversation, nearest scope first; distinct extensions keep their own entries under their namespace. */
export function activeSkillsFor(all: SkillEntry[], agent: string, session: string): SkillEntry[] {
	const relevant = all
		.filter((s) => (s.scope === "global" && (!s.agents || s.agents.includes(agent))) || (s.agent === agent && (s.scope === "agent" || s.session === session)))
		.sort((a, b) => skillRank(a) - skillRank(b) || Number(Boolean(a.fromExtension)) - Number(Boolean(b.fromExtension)) || a.name.localeCompare(b.name));
	const seen = new Set<string>();
	const out: SkillEntry[] = [];
	for (const s of relevant) {
		const key = `${(s.fromExtension ?? "").toLowerCase()}\0${s.name}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(s);
	}
	return out;
}

/** The top-level `/skill:` command entry shown in `/` command autocomplete. */
export function skillCommandEntry(count: number): SkillSuggestion {
	return {
		value: "skill:",
		label: "/skill:<name>",
		about: count ? `Run a skill (${count} available)` : "Run a skill by name",
		submenu: true,
	};
}

/** Whether `text` is a complete `/skill:<name>` or `/skill:<pack>:<name>` invocation to send to the daemon. */
export function isSkillInvocation(text: string): boolean {
	const t = text.trim();
	if (!/^\/skill:[^\s]+/i.test(t)) return false;
	const token = t.split(/\s+/, 1)[0];
	return !token.endsWith(":");
}

/** Whether `text` is an unfinished `/skill:` or `/skill:<pack>:` namespace waiting for the next segment. */
export function isSkillSubmenu(text: string): boolean {
	return /^\/skill:(?:[^\s/]*:)?$/i.test(text.trim());
}

export interface SlashToken {
	/** Character offset of the leading `/` in `before`. */
	start: number;
	/** The matched `/...` token up to the cursor (never contains whitespace or a second `/`). */
	token: string;
	/** True when the token starts at index 0 of the entire input (where built-in UI commands are allowed). */
	atStart: boolean;
}

/** Whether the end of `before` sits inside an unclosed fenced code block or inline backtick span. */
export function insideCode(before: string): boolean {
	let inFence = false;
	const lines = before.split(/\r?\n/);
	for (const line of lines) {
		const trimmed = line.trimStart();
		if (trimmed.startsWith("```") && !trimmed.slice(3).includes("```")) inFence = !inFence;
	}
	if (inFence) return true;
	const current = lines.at(-1) ?? "";
	let ticks = 0;
	for (let i = 0; i < current.length; i++) {
		if (current[i] === "`") ticks++;
	}
	return ticks % 2 === 1;
}

/**
 * Find an active `/...` token immediately before the cursor, at start-of-input or after whitespace.
 * Ignores paths containing a second `/` (e.g. `/Users/foo`), escaped `//`, and text inside code.
 */
export function slashTokenAt(before: string): SlashToken | undefined {
	const m = /(?:^|\s)(\/(?:skill:[^\s/]*|[a-z0-9._-]*))$/i.exec(before);
	if (!m || insideCode(before)) return undefined;
	const token = m[1];
	const start = before.length - token.length;
	return { start, token, atStart: start === 0 };
}

const skillLeaf = (s: SkillEntry): SkillSuggestion => {
	const target = s.fromExtension ? `skill:${s.fromExtension}:${s.name}` : `skill:${s.name}`;
	return {
		value: target,
		label: `/${target}${s.argumentHint ? ` ${s.argumentHint}` : ""}`,
		about: s.description,
	};
};

/**
 * Compute `/skill:` suggestions for the text before the cursor (at start of input or mid-prompt).
 * Returns `undefined` when the cursor is not in a `/skill:` token.
 */
export function suggestSkills(skills: SkillEntry[], before: string): SkillSuggestion[] | undefined {
	const tok = slashTokenAt(before);
	if (!tok) return undefined;
	const m = /^\/skill:([^\s/]*)$/i.exec(tok.token);
	if (!m) return undefined;
	const rest = m[1];

	const groups = new Map<string, SkillEntry[]>();
	const plain: SkillEntry[] = [];
	for (const s of skills) {
		if (s.fromExtension) {
			const list = groups.get(s.fromExtension) ?? [];
			list.push(s);
			groups.set(s.fromExtension, list);
		} else {
			plain.push(s);
		}
	}
	const packs = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([ext, list]) => [ext, [...list].sort((a, b) => a.name.localeCompare(b.name))] as const);
	plain.sort((a, b) => a.name.localeCompare(b.name));

	const packItem = (ext: string, list: readonly SkillEntry[]): SkillSuggestion => ({
		value: `skill:${ext}:`,
		label: `/skill:${ext}:`,
		about: `${list.length} skill${list.length === 1 ? "" : "s"}`,
		submenu: true,
	});

	// Level 2: `/skill:<pack>:<query>`
	const colon = rest.indexOf(":");
	if (colon >= 0) {
		const extQ = rest.slice(0, colon).toLowerCase();
		const skillQ = rest.slice(colon + 1).toLowerCase();
		const exact = packs.filter(([ext]) => ext.toLowerCase() === extQ);
		const matchedPacks = exact.length ? exact : packs.filter(([ext]) => ext.toLowerCase().startsWith(extQ));
		const inPacks = matchedPacks.flatMap(([, list]) => list);
		if (!skillQ) return inPacks.map(skillLeaf);
		const prefix = inPacks.filter((s) => s.name.toLowerCase().startsWith(skillQ));
		const contains = inPacks.filter((s) => !s.name.toLowerCase().startsWith(skillQ) && s.name.toLowerCase().includes(skillQ));
		return [...prefix, ...contains].map(skillLeaf);
	}

	// Level 1: `/skill:` or `/skill:<query>`
	const q = rest.toLowerCase();
	if (!q) return [...packs.map(([ext, list]) => packItem(ext, list)), ...plain.map(skillLeaf)];

	const packSkills = packs.flatMap(([, list]) => list);
	const ordered: SkillSuggestion[] = [
		...packs.filter(([ext]) => ext.toLowerCase().startsWith(q)).map(([ext, list]) => packItem(ext, list)),
		...plain.filter((s) => s.name.toLowerCase().startsWith(q)).map(skillLeaf),
		...packSkills.filter((s) => s.name.toLowerCase().startsWith(q)).map(skillLeaf),
		...packs.filter(([ext]) => !ext.toLowerCase().startsWith(q) && ext.toLowerCase().includes(q)).map(([ext, list]) => packItem(ext, list)),
		...plain.filter((s) => !s.name.toLowerCase().startsWith(q) && s.name.toLowerCase().includes(q)).map(skillLeaf),
		...packSkills.filter((s) => !s.name.toLowerCase().startsWith(q) && s.name.toLowerCase().includes(q)).map(skillLeaf),
	];
	const seen = new Set<string>();
	return ordered.filter((item) => (seen.has(item.value) ? false : (seen.add(item.value), true)));
}

/**
 * Search active skills when typing `/<query>` (e.g. `/grill` or `/foo`) so skills appear below
 * matching built-in commands and autocomplete straight into `/skill:<pack>:<name>` (or `/skill:<name>`).
 * Returns nothing for an empty query so bare `/` stays clean.
 */
export function searchSkillsForSlash(skills: SkillEntry[], query: string): SkillSuggestion[] {
	const q = query.trim().toLowerCase();
	if (!q) return [];
	const sorted = [...skills].sort((a, b) => a.name.localeCompare(b.name) || (a.fromExtension ?? "").localeCompare(b.fromExtension ?? ""));
	const prefix = sorted.filter((s) => s.name.toLowerCase().startsWith(q));
	const contains = sorted.filter((s) => !s.name.toLowerCase().startsWith(q) && (s.name.toLowerCase().includes(q) || (s.fromExtension ?? "").toLowerCase().includes(q)));
	const seen = new Set<string>();
	return [...prefix, ...contains].map(skillLeaf).filter((item) => (seen.has(item.value) ? false : (seen.add(item.value), true)));
}

export interface CommandHint {
	name: string;
	hint?: string;
}

export interface GhostInput {
	/** Full composer text (caret assumed to be at the end). */
	text: string;
	/** Active skills for the current conversation. */
	skills: SkillEntry[];
	/** Built-in slash commands with optional CLI argument hints. */
	commands?: readonly CommandHint[];
	/** Currently highlighted (or top) popup suggestion while the slash menu is open. */
	activeSuggestion?: SkillSuggestion;
	/** Past inputs in chronological order (oldest first, newest last). */
	history?: readonly string[];
	/** Pre-drafted follow-up reply suggested for the current turn, shown on an empty composer or matching prefix. */
	suggestedReply?: string;
}

export interface GhostSuggestion {
	/** Shadow text shown right after the typed text at the caret. */
	suffix: string;
	/** Full replacement text when accepted with Tab or ArrowRight; omitted for passive hints. */
	accept?: string;
	/** What produced the ghost suggestion. */
	source: "command" | "option" | "hint" | "history" | "reply";
}

interface HintSlot {
	raw: string;
	kind: "flag" | "choice" | "subcommand" | "placeholder";
	optional: boolean;
	options: string[];
	flagNames?: string[];
	valueSlot?: HintSlot;
	subcommand?: string;
	innerSlots?: HintSlot[];
}

type ParsedHint = { structured: false; raw: string } | { structured: true; slots: HintSlot[] };

const isLiteralOption = (s: string): boolean => Boolean(s) && /^[a-z0-9._-]+$/i.test(s);

/** Split a string on a single-character separator only outside `[...]` and `<...>` brackets. */
function splitTopLevel(input: string, sep: string): string[] {
	const parts: string[] = [];
	let depthSq = 0;
	let depthAn = 0;
	let start = 0;
	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (ch === "[") depthSq++;
		else if (ch === "]" && depthSq > 0) depthSq--;
		else if (ch === "<") depthAn++;
		else if (ch === ">" && depthAn > 0) depthAn--;
		else if (ch === sep && depthSq === 0 && depthAn === 0) {
			parts.push(input.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(input.slice(start));
	return parts;
}

/** Tokenize a CLI hint into top-level `[...]`, `<...>`, or bare tokens; returns `undefined` on unbalanced brackets. */
function tokenizeHint(hint: string): string[] | undefined {
	const tokens: string[] = [];
	let i = 0;
	while (i < hint.length) {
		while (i < hint.length && /\s/.test(hint[i])) i++;
		if (i >= hint.length) break;
		const ch = hint[i];
		if (ch === "[" || ch === "<") {
			const open = ch;
			const close = ch === "[" ? "]" : ">";
			let depth = 0;
			const start = i;
			while (i < hint.length) {
				if (hint[i] === open) depth++;
				else if (hint[i] === close) {
					depth--;
					if (depth === 0) {
						i++;
						break;
					}
				}
				i++;
			}
			if (depth !== 0) return undefined;
			tokens.push(hint.slice(start, i));
		} else {
			const start = i;
			while (i < hint.length && !/\s/.test(hint[i])) i++;
			tokens.push(hint.slice(start, i));
		}
	}
	return tokens;
}

/** First whitespace index outside `[...]` and `<...>`, or `-1` if none. */
function firstTopLevelSpace(input: string): number {
	let depthSq = 0;
	let depthAn = 0;
	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (ch === "[") depthSq++;
		else if (ch === "]" && depthSq > 0) depthSq--;
		else if (ch === "<") depthAn++;
		else if (ch === ">" && depthAn > 0) depthAn--;
		else if (/\s/.test(ch) && depthSq === 0 && depthAn === 0) return i;
	}
	return -1;
}

function parseSlot(raw: string): HintSlot {
	const optional = raw.startsWith("[") && raw.endsWith("]");
	const required = raw.startsWith("<") && raw.endsWith(">");
	const inner = (optional || required ? raw.slice(1, -1) : raw).trim();

	// Flag slot: `[--worktree]`, `[--worktree|-w]`, `[--env=staging|prod]`, `[--base <branch>]`, `--dry-run`.
	if (inner.startsWith("-")) {
		const ws = firstTopLevelSpace(inner);
		if (ws > 0) {
			const head = inner.slice(0, ws).trim();
			const tail = inner.slice(ws).trim();
			const flagNames = head.split("|").map((s) => s.trim()).filter((s) => s.startsWith("-"));
			const tailTokens = tokenizeHint(tail);
			const valueSlot = tailTokens?.length === 1 ? parseSlot(tailTokens[0]) : undefined;
			return { raw, kind: "flag", optional, options: flagNames, flagNames, ...(valueSlot ? { valueSlot } : {}) };
		}
		const eq = inner.indexOf("=");
		if (eq > 0) {
			const flagPart = inner.slice(0, eq).trim();
			const valPart = inner.slice(eq + 1).trim();
			const wrapped = (valPart.startsWith("<") && valPart.endsWith(">")) || (valPart.startsWith("[") && valPart.endsWith("]"));
			const unwrapped = wrapped ? valPart.slice(1, -1).trim() : valPart;
			const parts = splitTopLevel(unwrapped, "|").map((s) => s.trim());
			const options =
				parts.length > 1
					? parts.filter(isLiteralOption).map((v) => `${flagPart}=${v}`)
					: wrapped || !isLiteralOption(unwrapped)
						? [`${flagPart}=`]
						: [`${flagPart}=${unwrapped}`];
			return { raw, kind: "flag", optional, options, flagNames: [flagPart] };
		}
		const alts = splitTopLevel(inner, "|").map((s) => s.trim()).filter((s) => s.startsWith("-"));
		return { raw, kind: "flag", optional, options: alts, flagNames: alts };
	}

	// Choice / enum slot: `[auto|safe|plan]`, `[name | -]`, `<json|yaml>`.
	const choices = splitTopLevel(inner, "|").map((s) => s.trim());
	if (choices.length > 1) {
		const options = choices.filter(isLiteralOption);
		return { raw, kind: options.length ? "choice" : "placeholder", optional, options };
	}

	// Nested subcommand slot: `[login [name]]`, `[add <url>]`.
	if (optional) {
		const sub = /^([a-z0-9._-]+)\s+([\[<].*)$/i.exec(inner);
		if (sub) {
			const innerParsed = parseArgumentHint(sub[2]);
			if (innerParsed.structured) {
				return { raw, kind: "subcommand", optional, options: [sub[1]], subcommand: sub[1], innerSlots: innerParsed.slots };
			}
		}
	}

	return { raw, kind: "placeholder", optional, options: [] };
}

/**
 * Parse an `argument-hint` string into CLI slots when it uses standard bracket/flag syntax
 * (`[--flag]`, `[a|b]`, `<arg>`), or mark it as a free-text hint otherwise.
 */
export function parseArgumentHint(hint: string): ParsedHint {
	const raw = hint.trim();
	if (!raw) return { structured: false, raw: "" };
	const tokens = tokenizeHint(raw);
	if (!tokens?.length) return { structured: false, raw };
	const looksStructured = tokens.every((t) => (t.startsWith("[") && t.endsWith("]")) || (t.startsWith("<") && t.endsWith(">")) || t.startsWith("-"));
	if (!looksStructured) return { structured: false, raw };
	return { structured: true, slots: tokens.map(parseSlot) };
}

/** Resolve the active skill invoked by a leading `/skill:<name>` or `/skill:<pack>:<name>` token. */
export function findSkillForInvocation(skills: readonly SkillEntry[], token: string): SkillEntry | undefined {
	const m = /^\/skill:([^\s]+)$/i.exec(token.trim());
	if (!m || m[1].endsWith(":")) return undefined;
	const rest = m[1];
	const colon = rest.indexOf(":");
	if (colon >= 0) {
		const packQ = rest.slice(0, colon).toLowerCase();
		const nameQ = rest.slice(colon + 1).toLowerCase();
		if (!nameQ) return undefined;
		return (
			skills.find((s) => s.fromExtension?.toLowerCase() === packQ && s.name.toLowerCase() === nameQ) ??
			skills.find((s) => s.fromExtension?.toLowerCase().startsWith(packQ) && s.name.toLowerCase() === nameQ)
		);
	}
	const nameQ = rest.toLowerCase();
	return skills.find((s) => !s.fromExtension && s.name.toLowerCase() === nameQ) ?? skills.find((s) => s.name.toLowerCase() === nameQ);
}

/** Match the most recent single-line history entry starting with `text` (case-insensitive). */
function matchHistory(text: string, history?: readonly string[]): GhostSuggestion | undefined {
	if (!history?.length) return undefined;
	const lower = text.toLowerCase();
	for (let i = history.length - 1; i >= 0; i--) {
		const h = history[i];
		if (!h || h.includes("\n") || h.length <= text.length) continue;
		if (!h.toLowerCase().startsWith(lower)) continue;
		const suffix = h.slice(text.length);
		if (!suffix.trim()) continue;
		return { suffix, accept: text + suffix, source: "history" };
	}
	return undefined;
}

/**
 * Compute an inline shadow (ghost) suggestion for the composer:
 *   - On an empty composer:
 *     Pre-drafted follow-up reply suggested for the latest turn (when available).
 *   - While a slash/skill popup is open (at start of input or mid-prompt):
 *     Prefix suffix of the highlighted item, or skill leaf-name suffix for `/<prefix>` shortcuts.
 *   - On leading `/` commands (single-line) and `/skill:` invocations (any line, including inline):
 *     1. Most recent matching history entry on single-line `/` prompts (zsh-autosuggestions style).
 *     2. Token-by-token option completion or remaining shadow hint parsed from `argument-hint`.
 *   - On regular single-line prompts (without an active inline `/skill:` hint):
 *     1. Matching prefix of the current turn's suggested follow-up reply.
 *     2. Most recent matching prompt from session history (2+ non-space chars, zsh-autosuggestions style).
 */
export function ghostSuggestion({ text, skills, commands, activeSuggestion, history, suggestedReply }: GhostInput): GhostSuggestion | undefined {
	const reply = suggestedReply?.trim();
	const usableReply = reply && !reply.includes("\n") && !reply.startsWith("/") ? reply : undefined;
	if (!text) {
		return usableReply ? { suffix: usableReply, accept: usableReply, source: "reply" } : undefined;
	}
	if (text.startsWith("//")) return undefined;

	// While the slash/skill menu is open, keep inline ghost aligned with the highlighted menu item.
	if (activeSuggestion) {
		const tok = slashTokenAt(text);
		if (!tok) return undefined;
		const full = `/${activeSuggestion.value}`;
		const lead = text.slice(0, tok.start);
		const accepted = activeSuggestion.submenu ? `${lead}${full}` : `${lead}${full} `;
		if (full.toLowerCase().startsWith(tok.token.toLowerCase()) && full.length > tok.token.length) {
			return {
				suffix: full.slice(tok.token.length),
				accept: accepted,
				source: "command",
			};
		}
		// Shorthand `/<prefix>` matching a skill's leaf name (e.g. `/code` -> `-review` for `/skill:pack:code-review`).
		if (!activeSuggestion.submenu && /^skill:/i.test(activeSuggestion.value) && !/^\/skill:/i.test(tok.token) && tok.token.length > 1) {
			const leaf = activeSuggestion.value.slice(activeSuggestion.value.lastIndexOf(":") + 1);
			const typed = tok.token.slice(1);
			if (leaf.toLowerCase().startsWith(typed.toLowerCase()) && leaf.length > typed.length) {
				return {
					suffix: leaf.slice(typed.length),
					accept: accepted,
					source: "command",
				};
			}
		}
		return undefined;
	}

	const multiLine = text.includes("\n");
	const currentLine = multiLine ? text.slice(text.lastIndexOf("\n") + 1) : text;

	// History prefix match (newest first) on single-line `/` or `/skill:` prompts after a space.
	if (!multiLine && text.startsWith("/")) {
		const spaceIdx = text.search(/\s/);
		if (spaceIdx >= 0) {
			const fromHistory = matchHistory(text, history);
			if (fromHistory) return fromHistory;
		}
	}

	// Resolve the active `/skill:` invocation on the current line (outside code), or leading built-in `/` command.
	let hint: string | undefined;
	let rest: string | undefined;
	if (currentLine.includes("/") && !insideCode(text)) {
		let lastSkill: { token: string; restStart: number } | undefined;
		let scanned = 0;
		let ticks = 0;
		for (const m of currentLine.matchAll(/(?:^|\s)(\/skill:[^\s/]+)(?=\s)/gi)) {
			const token = m[1];
			if (token.endsWith(":")) continue;
			const tokenEnd = m.index! + m[0].length;
			const tokenStart = tokenEnd - token.length;
			for (; scanned < tokenStart; scanned++) if (currentLine[scanned] === "`") ticks++;
			if (ticks % 2 === 1) continue;
			lastSkill = { token, restStart: tokenEnd };
		}
		if (lastSkill) {
			hint = findSkillForInvocation(skills, lastSkill.token)?.argumentHint;
			rest = currentLine.slice(lastSkill.restStart);
		} else if (!multiLine && text.startsWith("/")) {
			const spaceIdx = text.search(/\s/);
			if (spaceIdx >= 0) {
				const firstToken = text.slice(0, spaceIdx);
				if (!/^\/skill:/i.test(firstToken)) {
					hint = commands?.find((c) => c.name.toLowerCase() === firstToken.slice(1).toLowerCase())?.hint;
					rest = text.slice(spaceIdx);
				}
			}
		}
	}

	if (!hint || rest === undefined) {
		if (!multiLine && !text.startsWith("/")) {
			if (usableReply && usableReply.length > text.length && usableReply.toLowerCase().startsWith(text.toLowerCase())) {
				const suffix = usableReply.slice(text.length);
				if (suffix.trim()) return { suffix, accept: text + suffix, source: "reply" };
			}
			if (text.trim().length >= 2) return matchHistory(text, history);
		}
		return undefined;
	}

	const parsed = parseArgumentHint(hint);
	const trailingSpace = /\s$/.test(rest);
	const words = rest.trim() ? rest.trim().split(/\s+/) : [];
	const committed = trailingSpace ? words : words.slice(0, -1);
	const current = trailingSpace ? "" : (words.at(-1) ?? "");

	if (!parsed.structured) {
		// Free-text hints only show right after the first space, before the user starts typing prose.
		return committed.length === 0 && current === "" && parsed.raw ? { suffix: parsed.raw, source: "hint" } : undefined;
	}

	// Preserve original slot ordering while allowing flags to be provided in any order.
	interface IndexedSlot {
		order: number;
		slot: HintSlot;
	}
	let remainingFlags: IndexedSlot[] = [];
	let remainingPos: IndexedSlot[] = [];
	parsed.slots.forEach((slot, order) => {
		if (slot.kind === "flag") remainingFlags.push({ order, slot });
		else remainingPos.push({ order, slot });
	});

	let pendingFlagValue: HintSlot | undefined;
	for (const tok of committed) {
		const tokLower = tok.toLowerCase();
		if (pendingFlagValue) {
			pendingFlagValue = undefined;
			continue;
		}
		const flagIdx = remainingFlags.findIndex(({ slot }) =>
			slot.flagNames?.some((f) => {
				const fl = f.toLowerCase();
				return tokLower === fl || tokLower.startsWith(`${fl}=`);
			}),
		);
		if (flagIdx >= 0) {
			const matched = remainingFlags.splice(flagIdx, 1)[0].slot;
			if (matched.valueSlot && !tok.includes("=")) pendingFlagValue = matched.valueSlot;
			continue;
		}
		if (tok.startsWith("-")) continue;
		if (!remainingPos.length) continue;
		const head = remainingPos[0];
		if (head.slot.kind === "subcommand" && head.slot.subcommand?.toLowerCase() === tokLower) {
			remainingPos.shift();
			const inner = head.slot.innerSlots ?? [];
			const innerPos: IndexedSlot[] = [];
			inner.forEach((slot, idx) => {
				const entry = { order: head.order + (idx + 1) * 0.01, slot };
				if (slot.kind === "flag") remainingFlags.push(entry);
				else innerPos.push(entry);
			});
			remainingPos = [...innerPos, ...remainingPos];
			continue;
		}
		// Skip an optional choice slot when the typed token doesn't match any of its literals and a follow-up slot exists.
		if (head.slot.optional && head.slot.kind === "choice" && !head.slot.options.some((o) => o.toLowerCase() === tokLower) && remainingPos.length > 1) {
			remainingPos.splice(0, 2);
			continue;
		}
		remainingPos.shift();
	}

	if (!current) {
		const ordered = [...remainingFlags, ...remainingPos].sort((a, b) => a.order - b.order).map((x) => x.slot.raw);
		const parts = pendingFlagValue ? [pendingFlagValue.raw, ...ordered] : ordered;
		return parts.length ? { suffix: parts.join(" "), source: "hint" } : undefined;
	}

	const candidates: string[] = [];
	if (pendingFlagValue) {
		candidates.push(...pendingFlagValue.options);
	} else if (current.startsWith("-")) {
		candidates.push(...remainingFlags.flatMap((x) => x.slot.options));
		if (remainingPos[0]) candidates.push(...remainingPos[0].slot.options.filter((o) => o.startsWith("-")));
	} else {
		if (remainingPos[0]) candidates.push(...remainingPos[0].slot.options);
		if (remainingPos[0]?.slot.optional && remainingPos[0].slot.kind === "choice" && remainingPos[1]) {
			candidates.push(...remainingPos[1].slot.options);
		}
	}

	const curLower = current.toLowerCase();
	const match = candidates.find((opt) => opt.toLowerCase().startsWith(curLower) && opt.length > current.length);
	if (!match) return undefined;
	const suffix = match.slice(current.length);
	const completed = text.slice(0, text.length - current.length) + match;
	return {
		suffix,
		accept: match.endsWith("=") ? completed : `${completed} `,
		source: "option",
	};
}
