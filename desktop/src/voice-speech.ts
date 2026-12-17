// Pure streaming text-to-speech preparation: strips markdown, fenced code blocks, URLs, and pine
// control directives, splits live assistant `delta` chunks and full bubbles into speakable
// sentences, detects spoken language, and formats remote messages, questions, and approval alerts.

const MIN_SENTENCE_CHARS = 18;
const MAX_CHUNK_CHARS = 240;

const LANG_STOPWORDS: ReadonlyArray<readonly [locale: string, words: ReadonlySet<string>, exclusiveAccents?: RegExp, softAccents?: RegExp]> = [
	[
		"fr-FR",
		new Set([
			"le", "la", "les", "un", "une", "des", "du", "de", "en", "au", "aux", "et", "est", "sont",
			"je", "tu", "il", "elle", "on", "nous", "vous", "ils", "elles", "pas", "plus", "pour",
			"dans", "avec", "sur", "sous", "que", "qui", "quoi", "mais", "oui", "non", "très", "bien",
			"fait", "être", "avoir", "suis", "peux", "veux", "peut", "faut", "ça", "ce", "cet", "cette",
			"ces", "mon", "ton", "son", "ma", "ta", "sa", "mes", "tes", "ses", "moi", "toi", "tout",
			"tous", "rien", "aussi", "comme", "donc", "alors", "encore", "ici", "là", "quand", "voilà",
			"reçu", "jusqu'à", "c'est", "s'est", "n'est", "j'ai", "qu'il", "qu'on", "d'un", "l'on",
			"d'accord", "salut", "bonjour", "merci",
		]),
		/[çàèêëîïôùûœæ]/i,
		/[é]/i,
	],
	[
		"en-US",
		new Set([
			"the", "and", "is", "are", "was", "were", "be", "do", "have", "has", "not", "it", "we",
			"you", "your", "my", "me", "that", "this", "with", "for", "from", "to", "of", "in", "on",
			"they", "will", "would", "can", "could", "should", "what", "when", "where", "here", "there",
			"sure", "yes", "it's", "don't", "i'm", "we're", "that's", "let's", "hello", "thanks",
		]),
	],
	[
		"es-ES",
		new Set([
			"el", "la", "los", "las", "un", "una", "de", "del", "y", "es", "son", "que", "por", "para",
			"con", "en", "no", "sí", "pero", "como", "muy", "hola", "gracias", "está", "están", "también",
			"esto", "esta", "eso", "quiero", "puedo",
		]),
		/[ñ¿¡]/i,
		/[áéíóúü]/i,
	],
	[
		"de-DE",
		new Set([
			"der", "die", "das", "ein", "eine", "und", "ist", "sind", "nicht", "ich", "du", "wir", "sie",
			"mit", "für", "auf", "von", "zu", "den", "dem", "aber", "auch", "noch", "hallo", "danke",
		]),
		/[ßäöü]/i,
	],
	[
		"it-IT",
		new Set([
			"il", "lo", "la", "gli", "le", "un", "una", "di", "del", "della", "che", "non", "per", "con",
			"sono", "è", "anche", "come", "molto", "ciao", "grazie", "questo", "questa",
		]),
		/[ìò]/i,
		/[àèéù]/i,
	],
	[
		"pt-BR",
		new Set([
			"o", "a", "os", "as", "um", "uma", "de", "do", "da", "e", "é", "são", "não", "para", "com",
			"em", "que", "por", "como", "muito", "olá", "obrigado", "você", "também",
		]),
		/[ãõ]/i,
		/[çáéíóúâêô]/i,
	],
	[
		"nl-NL",
		new Set([
			"de", "het", "een", "en", "van", "in", "op", "te", "dat", "is", "zijn", "niet", "voor",
			"met", "maar", "ook", "naar", "wel", "hallo", "bedankt",
		]),
	],
];

/**
 * Downsample an arbitrary-length FFT bar spectrum (typically 24 bands, 0..255 each) into a compact
 * row of `count` bars (default 5) for inline icon-button meters, preserving bucket peaks.
 */
export function downsampleBars(bars: readonly number[], count = 5): number[] {
	const n = Math.max(0, Math.floor(count));
	if (n === 0) return [];
	if (!bars.length) return Array.from({ length: n }, () => 0);
	const clamp = (v: number) => (Number.isFinite(v) ? Math.max(0, Math.min(255, Math.round(v))) : 0);
	const out = new Array<number>(n);
	if (bars.length <= n) {
		for (let i = 0; i < n; i++) {
			const idx = Math.min(bars.length - 1, Math.floor((i * bars.length) / n));
			out[i] = clamp(bars[idx]);
		}
		return out;
	}
	for (let i = 0; i < n; i++) {
		const start = Math.floor((i * bars.length) / n);
		const end = Math.max(start + 1, Math.floor(((i + 1) * bars.length) / n));
		let peak = 0;
		for (let j = start; j < end; j++) {
			const v = clamp(bars[j]);
			if (v > peak) peak = v;
		}
		out[i] = peak;
	}
	return out;
}

/**
 * Lightweight, synchronous, on-device language guess for a spoken message so TTS selects a
 * matching voice even when the phone or computer UI runs in another language (e.g. English OS,
 * French reply). Returns undefined when the text is too short or ambiguous.
 */
export function detectSpeechLanguage(raw: string): string | undefined {
	const text = raw.trim();
	if (text.length < 4) return undefined;
	// Non-Latin scripts first (unambiguous even on short phrases).
	if (/[\u3040-\u30ff]/.test(text)) return "ja-JP";
	if (/[\uac00-\ud7af]/.test(text)) return "ko-KR";
	if (/[\u4e00-\u9fff]/.test(text)) return "zh-CN";
	if (/[\u0600-\u06ff]/.test(text)) return "ar-SA";
	if (/[\u0590-\u05ff]/.test(text)) return "he-IL";
	if (/[\u0370-\u03ff]/.test(text)) return "el-GR";
	if (/[\u0400-\u04ff]/.test(text)) return /[іїєґ]/i.test(text) ? "uk-UA" : "ru-RU";

	const rawTokens = text.toLowerCase().match(/[a-zà-öø-ÿœæ']+/g);
	if (!rawTokens || rawTokens.length < 2) return undefined;
	// Count unique tokens so a single repeated cross-language word (e.g. "en" in FR/ES) cannot dominate.
	const tokens = new Set(rawTokens);

	let bestLocale: string | undefined;
	let bestScore = 0;
	let runnerUp = 0;
	for (const [locale, words, exclusiveAccents, softAccents] of LANG_STOPWORDS) {
		let score = 0;
		for (const tok of tokens) {
			if (words.has(tok)) score += 2;
		}
		if (exclusiveAccents && exclusiveAccents.test(text)) score += 3;
		else if (softAccents && softAccents.test(text)) score += 0.5;
		if (score > bestScore) {
			runnerUp = bestScore;
			bestScore = score;
			bestLocale = locale;
		} else if (score > runnerUp) {
			runnerUp = score;
		}
	}
	return bestScore >= 2 && bestScore > runnerUp ? bestLocale : undefined;
}

/** Clean a fragment of markdown prose into plain speakable text for an on-device TTS engine. */
export function stripForSpeech(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed || trimmed === "NO_REPLY") return "";

	const s = trimmed
		// Strip pine's control directives.
		.replace(/<pine-next>[\s\S]*?<\/pine-next>/gi, " ")
		// Strip complete fenced code blocks.
		.replace(/```[\s\S]*?```/g, " ")
		// Images: drop completely (paths/URLs are noise aloud).
		.replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
		// Markdown links: keep only readable label.
		.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
		// Drop bare URLs.
		.replace(/https?:\/\/\S+/gi, " ")
		// Drop HTML tags (e.g. <details>, <summary>, <br>).
		.replace(/<\/?[a-z][^>]*>/gi, " ")
		// Inline code: keep content, drop backticks.
		.replace(/`([^`]+)`/g, "$1")
		// Strip headings, blockquotes, and list markers at line start.
		.replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/gm, "")
		// Strip horizontal rules.
		.replace(/^\s*[-*_]{3,}\s*$/gm, " ")
		// Strip emphasis / strikethrough markers.
		.replace(/(\*\*|__|~~|\*|_)/g, "")
		// Collapse whitespace and control chars.
		.replace(/[\x00-\x1f\x7f]+/g, " ")
		.replace(/\s+/g, " ")
		.trim();

	if (s === "NO_REPLY") return "";
	return s;
}

/**
 * Clean a complete message bubble into ordered speakable chunks using the same fence/markdown/URL
 * stripper and length limits as live streaming. Returns an empty array when nothing is speakable.
 */
export function prepareBubbleSpeech(text: string): string[] {
	if (!text.trim()) return [];
	const chunker = new SpeechChunker();
	return [...chunker.push(text), ...chunker.flush()];
}

function isFrench(language?: string): boolean {
	return Boolean(language && /^fr(?:\b|[-_])/i.test(language.trim()));
}

/**
 * Format an incoming remote user or peer message with a short localized speaker prefix so the
 * listener can distinguish it from the agent's own replies.
 */
export function formatRemoteMessageSpeech(text: string, sender?: string, language?: string): string {
	const cleaned = stripForSpeech(text);
	if (!cleaned) return "";
	const lang = language || detectSpeechLanguage(cleaned);
	const name = sender?.trim();
	if (name && name.toLowerCase() !== "elsewhere") {
		return isFrench(lang) ? `${name} : ${cleaned}` : `${name}: ${cleaned}`;
	}
	return isFrench(lang) ? `Toi : ${cleaned}` : `You: ${cleaned}`;
}

/** Extract clean, ordered spoken lines from structured `question` tool cards. */
export function formatQuestionsSpeech(asked: ReadonlyArray<{ question: string; header?: string }>): string {
	const parts: string[] = [];
	for (const item of asked) {
		if (!item) continue;
		const q = stripForSpeech(item.question ?? "");
		if (!q) continue;
		const header = item.header ? stripForSpeech(item.header) : "";
		const line = header && !q.toLowerCase().startsWith(header.toLowerCase()) ? `${header}: ${q}` : q;
		parts.push(/[.!?…]$/.test(line) ? line : `${line}.`);
	}
	return parts.join(" ");
}

/** Short localized spoken alert when a blocking approval card opens on the active Read Aloud tab. */
export function approvalAlertSpeech(language?: string): string {
	return isFrench(language) ? "Validation requise." : "Approval needed.";
}

/**
 * Stateful incremental chunker fed with live `delta` text from an assistant turn.
 * Tracks fenced code blocks (` ``` `) and `<pine-next>` tags across arbitrary token boundaries so
 * code blocks and control directives are never spoken aloud.
 */
export class SpeechChunker {
	private inCodeFence = false;
	private inPineNext = false;
	private pineNextBuf = "";
	private lineStart = true;
	private pendingFence = "";
	private spoken = "";

	reset(): void {
		this.inCodeFence = false;
		this.inPineNext = false;
		this.pineNextBuf = "";
		this.lineStart = true;
		this.pendingFence = "";
		this.spoken = "";
	}

	/** Feed a streamed `delta` token; returns 0..N complete cleaned sentences ready to queue. */
	push(delta: string): string[] {
		if (!delta) return [];
		this.ingest(delta);
		return this.drain(false);
	}

	/** Flush any remaining buffered text when the assistant message ends. */
	flush(): string[] {
		if (this.pendingFence) {
			if (!this.inCodeFence && !this.inPineNext) this.spoken += this.pendingFence;
			this.pendingFence = "";
		}
		const out = this.drain(true);
		this.reset();
		return out;
	}

	private ingest(chunk: string): void {
		// Append incoming characters while toggling fence/tag skip states cleanly across token splits.
		let i = 0;
		while (i < chunk.length) {
			const ch = chunk[i];

			// Detect opening/closing ``` fences at line boundaries.
			if (this.lineStart || this.pendingFence.length > 0) {
				if (ch === "`") {
					this.pendingFence += "`";
					i++;
					if (this.pendingFence === "```") {
						this.inCodeFence = !this.inCodeFence;
						this.pendingFence = "";
						this.lineStart = false;
						// Skip the optional language tag until newline when entering a fence.
						if (this.inCodeFence) this.spoken += "\n";
					}
					continue;
				}
				if (this.pendingFence.length > 0) {
					if (!this.inCodeFence && !this.inPineNext) this.spoken += this.pendingFence;
					this.pendingFence = "";
				}
			}

			if (ch === "\n") {
				this.lineStart = true;
				if (!this.inCodeFence && !this.inPineNext) this.spoken += "\n";
				i++;
				continue;
			}

			if (this.lineStart && (ch === " " || ch === "\t")) {
				if (!this.inCodeFence && !this.inPineNext) this.spoken += ch;
				i++;
				continue;
			}

			this.lineStart = false;
			if (!this.inCodeFence) {
				if (this.inPineNext) {
					this.pineNextBuf = (this.pineNextBuf + ch).slice(-16);
					if (/<\/pine-next>$/i.test(this.pineNextBuf)) {
						this.pineNextBuf = "";
						this.inPineNext = false;
					}
				} else {
					this.spoken += ch;
					if (/<pine-next>$/i.test(this.spoken)) {
						this.spoken = this.spoken.slice(0, -"<pine-next>".length);
						this.pineNextBuf = "";
						this.inPineNext = true;
					}
				}
			}
			i++;
		}
	}

	private drain(final: boolean): string[] {
		const emitted: string[] = [];

		// Never flush a half-typed `<pine-next>` directive before final flush.
		let hold = "";
		if (!final && !this.inPineNext) {
			const partialTag = /<p(?:i(?:n(?:e(?:-(?:n(?:e(?:x(?:t)?)?)?)?)?)?)?)?$/i.exec(this.spoken);
			if (partialTag) {
				hold = partialTag[0];
				this.spoken = this.spoken.slice(0, -hold.length);
			}
		}

		// Split on paragraph breaks or sentence-ending punctuation followed by whitespace.
		const boundary = /(?:\n\s*\n|(?:[.!?…]+\s+))/g;
		let lastCut = 0;
		let match: RegExpExecArray | null;
		while ((match = boundary.exec(this.spoken)) !== null) {
			const end = match.index + match[0].length;
			const candidate = this.spoken.slice(lastCut, end);
			const clean = stripForSpeech(candidate);
			const isParagraph = match[0].includes("\n");
			if (clean && (clean.length >= MIN_SENTENCE_CHARS || isParagraph)) {
				this.pushSplit(emitted, clean);
				lastCut = end;
			}
		}
		if (lastCut > 0) this.spoken = this.spoken.slice(lastCut);

		// If a single sentence grows very long without punctuation, split on a clause/word boundary.
		while (!final && this.spoken.length >= MAX_CHUNK_CHARS) {
			const slice = this.spoken.slice(0, MAX_CHUNK_CHARS);
			const cut = Math.max(slice.lastIndexOf(", "), slice.lastIndexOf("; "), slice.lastIndexOf(": "), slice.lastIndexOf(" "));
			if (cut < MIN_SENTENCE_CHARS) break;
			const clean = stripForSpeech(this.spoken.slice(0, cut + 1));
			if (clean) emitted.push(clean);
			this.spoken = this.spoken.slice(cut + 1);
		}

		if (final) {
			const clean = stripForSpeech(this.spoken);
			if (clean) this.pushSplit(emitted, clean);
			this.spoken = "";
		} else if (hold) {
			this.spoken += hold;
		}

		return emitted;
	}

	private pushSplit(out: string[], text: string): void {
		let rest = text;
		while (rest.length > MAX_CHUNK_CHARS) {
			const slice = rest.slice(0, MAX_CHUNK_CHARS);
			const cut = Math.max(slice.lastIndexOf(". "), slice.lastIndexOf(", "), slice.lastIndexOf(" "));
			if (cut < MIN_SENTENCE_CHARS) break;
			out.push(rest.slice(0, cut + 1).trim());
			rest = rest.slice(cut + 1).trim();
		}
		if (rest) out.push(rest);
	}
}
