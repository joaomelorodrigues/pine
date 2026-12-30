import type { AskedQuestion } from "./api.ts";

/**
 * Whether a task or live turn event is an owner reply that closes earlier open questions,
 * mirroring `ANSWERED_BY_MESSAGE` in `src/store.ts`: a top-level untainted owner `prompt`
 * (or `event` with a `reply` target, such as Telegram, or an owner's message from a peer), excluding single-question API answers
 * (`answers`), `notify` turns (goal rounds, background completions), and non-reply events.
 */
export function isOwnerQuestionReply(t: {
	parent?: number | null;
	kind?: string;
	reply?: unknown;
	trust?: string;
	tainted?: unknown;
	answers?: unknown;
	meta?: { trust?: string; tainted?: unknown; answers?: unknown; peerDirect?: boolean };
}): boolean {
	if (t.parent !== undefined && t.parent !== null) return false;
	const trust = t.trust ?? t.meta?.trust;
	if (trust !== undefined && trust !== "owner") return false;
	if ((t.tainted ?? t.meta?.tainted) != null) return false;
	if ((t.answers ?? t.meta?.answers) != null) return false;
	return t.kind === "prompt" || (t.kind === "event" && t.reply != null) || (t.kind === "delegate" && t.meta?.peerDirect === true);
}

export type QuestionMediaKind = "image" | "video" | "audio";

const QUESTION_IMAGE_EXT = /\.(?:png|jpe?g|gif|webp)$/i;
const QUESTION_VIDEO_EXT = /\.(?:mp4|mov|webm|m4v)$/i;
const QUESTION_AUDIO_EXT = /\.(?:wav|mp3|m4a|ogg|flac|aiff?)$/i;
const QUESTION_MEDIA_URI = /^(?:[a-z][a-z0-9+.-]+:|\/\/)/i;

/** Classifies a validated local option media path as `"image"`, `"video"`, or `"audio"` (never remote or `data:` URLs). */
export function questionMediaKind(raw?: string): QuestionMediaKind | undefined {
	if (!raw) return undefined;
	const clean = raw.trim();
	if (!clean || clean.length > 500 || /[\x00-\x1f\x7f?#]/.test(clean) || QUESTION_MEDIA_URI.test(clean)) return undefined;
	if (QUESTION_IMAGE_EXT.test(clean)) return "image";
	if (QUESTION_VIDEO_EXT.test(clean)) return "video";
	if (QUESTION_AUDIO_EXT.test(clean)) return "audio";
	return undefined;
}

/** Returns `raw` trimmed if it is a safe local image, video, or audio path (never a remote or `data:` URL). */
export function safeQuestionMediaPath(raw?: string): string | undefined {
	return questionMediaKind(raw) ? raw!.trim() : undefined;
}

/** A question's label in the thread and multi-question answers: its number in its turn. */
export const questionLabel = (n: number) => `Q${n}`;

/**
 * The number each of `shown` has in its turn, counted from 1 in the order the turn asked them: its
 * place in the turn's record (`all`, which may have gaps while the turn still asks). The thread says
 * it ("Q2 · ..."), the card's answer names it ("Q2: ..."), and the agent was told it ("Asked as Q2").
 */
export function questionNumbers(all: ReadonlyArray<AskedQuestion | undefined>, shown: ReadonlyArray<AskedQuestion>): number[] {
	return shown.map((q, i) => all.indexOf(q) + 1 || i + 1);
}

/** What the card sends for a question the owner skipped: the agent is told with each question what to do then (`askedAs` in src/tools.ts). */
export const SKIPPED = "Skipped";

/** One-line summary of one question's picked option labels and/or custom typed text, or "" when unanswered. */
export function questionAnswerSummary(q: AskedQuestion, picked?: ReadonlyArray<number>, typed?: string): string {
	const labels = (picked ?? []).map((n) => q.options?.[n - 1]?.label).filter(Boolean) as string[];
	const custom = typed?.replace(/\s+/g, " ").trim();
	if (custom) labels.push(custom);
	return labels.join(", ");
}

/**
 * What the questions' card sends, as the owner's message: for a question alone, the label picked (the
 * ticks joined by ", "); for several, one line per question answered, "Q<n>: <answer>", by the number
 * the agent was told for it (`numbers`, by default their order here). A question without an answer is
 * said to be skipped, so that the agent decides it, unless words of the owner's own follow (`more`),
 * which may well be its answer.
 * `picked` holds the 1-based option indices picked for each question; `typed` holds any custom text
 * typed in that step's input (in multi-question turns).
 */
export function answerText(
	questions: ReadonlyArray<AskedQuestion>,
	picked: ReadonlyArray<ReadonlyArray<number>>,
	numbers?: ReadonlyArray<number>,
	typed?: ReadonlyArray<string | undefined>,
	more = false,
): string {
	const answers = questions.map((q, i) => questionAnswerSummary(q, picked[i], typed?.[i]));
	const said = answers.map((a) => a || (more ? "" : SKIPPED));
	if (questions.length === 1) return said[0] ?? "";
	return questions.flatMap((_, i) => (said[i] ? [`${questionLabel(numbers?.[i] ?? i + 1)}: ${said[i]}`] : [])).join("\n");
}

/**
 * Combine in-progress question answers (composer chips) with any free text typed in the composer.
 * When no question has an answer yet, returns `composerText` unchanged so the composer stays free
 * to ignore open questions. In a multi-question turn, when `composerText` is non-empty and the
 * currently visible step `activeItem` is still unanswered, attributes `composerText` to that step.
 */
export function composeQuestionReply(
	questions: ReadonlyArray<AskedQuestion>,
	picked: ReadonlyArray<ReadonlyArray<number>>,
	typed: ReadonlyArray<string | undefined>,
	numbers: ReadonlyArray<number> | undefined,
	activeItem: number | undefined,
	composerText: string,
): string {
	const extra = composerText.trim();
	const hasAny = questions.some((q, i) => Boolean(questionAnswerSummary(q, picked[i], typed[i])));
	if (!hasAny) return extra;
	const nextTyped = [...typed];
	let consumed = false;
	if (extra && questions.length > 1 && activeItem !== undefined && activeItem >= 0 && activeItem < questions.length) {
		if (!questionAnswerSummary(questions[activeItem], picked[activeItem], typed[activeItem])) {
			nextTyped[activeItem] = extra;
			consumed = true;
		}
	}
	const answered = answerText(questions, picked, numbers, nextTyped, Boolean(extra) && !consumed);
	if (!extra || consumed) return answered;
	return answered ? `${answered}\n${extra}` : extra;
}

/** Result of parsing an owner's reply against a turn's asked questions. */
export interface ParsedQuestionAnswer {
	/** 1-based option indices picked for each question, in ascending order (empty when skipped or custom-only). */
	picked: number[][];
	/** Custom typed answer per question (in multi-question `Q<n>: ...` answers). */
	typed: (string | undefined)[];
	/**
	 * True when every line of the reply is fully represented by the card's `picked` options and
	 * (for multi-question turns) per-question `typed` slots, or says that a question was skipped.
	 */
	exact: boolean;
	/** Any unmatched free-text lines left over after extracting `Q<n>:` answers (multi-question turns). */
	rest?: string;
}

/**
 * Match a single question's answer text against its offered option labels.
 * For `multiSelect`, matches comma-space separated labels greedily (longest label first) so labels
 * containing ", " are still recognized cleanly; when `allowTail` is true, also returns any trailing
 * custom typed text after matched option labels.
 */
function matchOptions(q: AskedQuestion, raw: string, allowTail = false): { picked: number[]; tail?: string } | undefined {
	const options = q.options;
	if (!options?.length) return undefined;
	const value = raw.trim();
	if (!value) return undefined;
	if (!q.multiSelect) {
		const idx = options.findIndex((o) => o.label === value);
		return idx >= 0 ? { picked: [idx + 1] } : undefined;
	}
	// Try longer labels first so a label that itself contains ", " is never split prematurely.
	const order = options.map((o, i) => ({ label: o.label, num: i + 1 })).sort((a, b) => b.label.length - a.label.length);
	const used = new Set<number>();
	let exact: number[] | undefined;
	let bestPrefix: { picked: number[]; tail: string } | undefined;
	const walk = (rest: string, acc: number[]) => {
		if (exact) return;
		if (allowTail && acc.length > 0 && rest && (!bestPrefix || acc.length > bestPrefix.picked.length)) {
			bestPrefix = { picked: [...acc].sort((a, b) => a - b), tail: rest };
		}
		for (const item of order) {
			if (used.has(item.num) || !item.label) continue;
			if (rest === item.label) {
				exact = [...acc, item.num].sort((a, b) => a - b);
				return;
			}
			if (rest.startsWith(`${item.label}, `)) {
				used.add(item.num);
				walk(rest.slice(item.label.length + 2), [...acc, item.num]);
				used.delete(item.num);
				if (exact) return;
			}
		}
	};
	walk(value, []);
	return exact ? { picked: exact } : bestPrefix;
}

/**
 * Inverse of `answerText`: parse an owner's reply back into 1-based option picks and per-question
 * typed text. Returns `exact: true` only when the entire reply is explained by the card (no extra
 * unmatched lines, and for single-question turns, strictly option labels so free-text bubbles stay).
 */
export function parseQuestionAnswer(
	questions: ReadonlyArray<AskedQuestion>,
	text: string,
	numbers?: ReadonlyArray<number>,
): ParsedQuestionAnswer {
	const empty: ParsedQuestionAnswer = { picked: questions.map(() => []), typed: questions.map(() => undefined), exact: false };
	const trimmed = text.trim();
	if (!trimmed || !questions.length) return empty;
	if (questions.length === 1) {
		const q = questions[0];
		const num = numbers?.[0] ?? 1;
		const prefix = `${questionLabel(num)}:`;
		let matched = matchOptions(q, trimmed);
		if (!matched && trimmed.startsWith(prefix)) matched = matchOptions(q, trimmed.slice(prefix.length).trim());
		if (matched?.picked.length) return { picked: [matched.picked], typed: [undefined], exact: true };
		return trimmed === SKIPPED || trimmed === `${prefix} ${SKIPPED}` ? { ...empty, exact: true } : empty;
	}
	const byNum = new Map<number, number>();
	for (let i = 0; i < questions.length; i++) byNum.set(numbers?.[i] ?? i + 1, i);
	const picked = questions.map(() => [] as number[]);
	const typed = questions.map((): string | undefined => undefined);
	const seen = new Set<number>();
	const restLines: string[] = [];
	let allMatched = true;
	let anyAnswered = false;
	for (const line of trimmed.split(/\r?\n/)) {
		const m = /^Q(\d+):\s*(.+)$/.exec(line.trim());
		if (!m) {
			allMatched = false;
			restLines.push(line);
			continue;
		}
		const idx = byNum.get(Number(m[1]));
		if (idx === undefined || seen.has(idx)) {
			allMatched = false;
			restLines.push(line);
			continue;
		}
		seen.add(idx);
		const value = m[2].trim();
		const matched = matchOptions(questions[idx], value, true);
		if (matched?.picked.length) {
			picked[idx] = matched.picked;
			if (matched.tail) typed[idx] = matched.tail;
			anyAnswered = true;
		} else if (value === SKIPPED) {
			anyAnswered = true;
		} else if (value) {
			typed[idx] = value;
			anyAnswered = true;
		} else {
			allMatched = false;
			restLines.push(line);
		}
	}
	const rest = restLines.join("\n").trim();
	return { picked, typed, exact: allMatched && anyAnswered, ...(rest ? { rest } : {}) };
}
