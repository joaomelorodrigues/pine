// Pure streaming text-to-speech preparation: strips markdown, fenced code blocks, URLs, and pine
// control directives, then splits live assistant `delta` chunks into speakable sentences so the
// first utterance begins before a turn finishes.

const MIN_SENTENCE_CHARS = 18;
const MAX_CHUNK_CHARS = 240;

const TRAILING_CONNECTORS = new Set([
	// French
	"et", "ou", "mais", "donc", "car", "ni", "que", "qui", "quoi", "dont", "où", "de", "du", "des",
	"d'", "l'", "qu'", "le", "la", "les", "un", "une", "au", "aux", "en", "dans", "sur", "sous",
	"avec", "sans", "pour", "par", "entre", "vers", "chez", "si", "quand", "comme", "puis", "alors",
	"parce", "pendant", "avant", "après", "euh", "ben", "bah",
	// English
	"and", "or", "but", "so", "yet", "nor", "that", "which", "who", "what", "where", "when", "while",
	"if", "because", "since", "unless", "of", "to", "for", "with", "without", "in", "on", "at", "by",
	"from", "into", "about", "between", "the", "a", "an", "this", "these", "those", "my", "your",
	"uh", "um", "like",
]);

/**
 * Adaptive silence timeout (ms) before Voice Mode auto-commits a paused transcript.
 * Shorter when the phrase looks complete; longer when the speaker trails off on a hesitation,
 * connector, preposition, or very short fragment so mid-sentence pauses do not cut them off.
 */
export function silenceDelayFor(raw: string): number {
	const text = raw.trim();
	if (!text) return 3000;
	// Explicit trailing pause punctuation (comma, colon, dash, ellipsis).
	if (/[,;:\-–—]$|\.{2,}$|…$/.test(text)) return 3000;
	// Explicit sentence-ending punctuation.
	if (/[.!?]$/.test(text)) return 1600;
	const words = text.toLowerCase().match(/[a-zà-öø-ÿœæ']+$/);
	const lastWord = words?.[0] ?? "";
	if (TRAILING_CONNECTORS.has(lastWord) || lastWord.endsWith("'")) return 3000;
	const wordCount = text.split(/\s+/).filter(Boolean).length;
	return wordCount < 3 ? 2600 : 1900;
}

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
			"esto", "esta", "eso", "quiero", "puedo", "hola",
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
 * Detect short, explicit spoken commands asking to exit Voice Mode (FR and EN, tolerant of
 * common STT spellings such as "live voice" / "life voice") so the user can close Voice Mode
 * immediately without waiting for a model turn.
 */
export function isVoiceExitCommand(raw: string): boolean {
	const cleaned = raw
		.toLowerCase()
		.normalize("NFD")
		.replace(/[\u0300-\u036f]/g, "")
		.replace(/[^\p{L}\p{N}\s']/gu, " ")
		.replace(/\s+/g, " ")
		.trim();
	if (!cleaned) return false;
	const words = cleaned.split(" ");
	if (words.length > 10) return false;
	return (
		/^(?:ok\s+|merci\s+|bon\s+|s'il te plait\s+|stp\s+)?(?:coupe|arrete|quitte|ferme|desactive|eteins|stop|stoppe)(?:\s+moi)?(?:\s+le|\s+la)?\s+(?:mode\s+)?(?:vocal|voix|live\s+voice|life\s+voice|voice\s+mode|voice)(?:\s+s'il te plait|\s+stp|\s+merci)?$/.test(cleaned) ||
		/^(?:ok\s+|okay\s+|please\s+|thanks\s+)?(?:stop|exit|quit|close|end|disable|turn off|shut off)(?:\s+the)?\s+(?:voice\s+mode|live\s+voice|life\s+voice|voice)(?:\s+please|\s+thanks)?$/.test(cleaned)
	);
}

/**
 * Lightweight, synchronous, on-device language guess for a spoken assistant reply so TTS selects a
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

	let s = trimmed
		// Strip pine's control directives.
		.replace(/<pine-next>[\s\S]*?<\/pine-next>/gi, " ")
		.replace(/<pine-voice-stop\s*\/?>/gi, " ")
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
	voiceStopRequested = false;

	reset(): void {
		this.inCodeFence = false;
		this.inPineNext = false;
		this.pineNextBuf = "";
		this.lineStart = true;
		this.pendingFence = "";
		this.spoken = "";
		this.voiceStopRequested = false;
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
		const sawStop = this.voiceStopRequested;
		const out = this.drain(true);
		this.reset();
		this.voiceStopRequested = sawStop;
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
					} else if (/<pine-voice-stop\s*\/?>$/i.test(this.spoken)) {
						this.spoken = this.spoken.replace(/<pine-voice-stop\s*\/?>$/i, "");
						this.voiceStopRequested = true;
					}
				}
			}
			i++;
		}
	}

	private drain(final: boolean): string[] {
		const emitted: string[] = [];

		// Never flush a half-typed `<pine-next>` or `<pine-voice-stop/>` directive before final flush.
		let hold = "";
		if (!final && !this.inPineNext) {
			const partialTag = /<p(?:i(?:n(?:e(?:-(?:n(?:e(?:x(?:t)?)?)?|v(?:o(?:i(?:c(?:e(?:-(?:s(?:t(?:o(?:p(?:\s*\/?)?)?)?)?)?)?)?)?)?)?)?)?)?)?)?$/i.exec(this.spoken);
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
