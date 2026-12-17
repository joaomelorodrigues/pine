// Lightweight, permissive (MIT, zero GPL / zero espeak-ng) text normaliser and French
// grapheme-to-IPA phonemiser for Piper VITS models running on sherpa-onnx v2.x (ADR 0012).
//
// Emits Unicode codepoints matching Piper's canonical `tokens.txt` inventory (notably U+0261 `ɡ`,
// U+0281 `ʁ`, and combining nasal tilde U+0303 after `ɑ`/`ɔ`/`ɛ`/`œ`).

const TILDE = "\u0303";
const COMBINING_MARKS = /[\u0300-\u036f]/g;
const VOWELS = "aeiouyàâäéèêëîïôöùûü";
const FRONT_VOWELS = "eiyéèêëîï";

// High-frequency French words with irregular pronunciation or silent-letter exceptions.
const FR_EXCEPTIONS: Record<string, string> = {
	a: "a",
	à: "a",
	accord: "akɔʁ",
	ai: "e",
	ainsi: `ɛ${TILDE}si`,
	alors: "alɔʁ",
	ans: `ɑ${TILDE}`,
	après: "apʁɛ",
	as: "a",
	au: "o",
	aussi: "osi",
	aux: "o",
	avec: "avɛk",
	avoir: "avwaʁ",
	beaucoup: "boku",
	bien: `bjɛ${TILDE}`,
	bon: `bɔ${TILDE}`,
	bonjour: `bɔ${TILDE}ʒuʁ`,
	ça: "sa",
	ce: "sə",
	ces: "se",
	cet: "sɛt",
	cette: "sɛt",
	chez: "ʃe",
	cinq: `sɛ${TILDE}k`,
	comme: "kɔm",
	comment: `kɔmɑ${TILDE}`,
	d: "d",
	dans: `dɑ${TILDE}`,
	de: "də",
	des: "de",
	deux: "dø",
	dix: "dis",
	doit: "dwa",
	donc: `dɔ${TILDE}k`,
	du: "dy",
	elle: "ɛl",
	elles: "ɛl",
	en: `ɑ${TILDE}`,
	encore: `ɑ${TILDE}kɔʁ`,
	entre: `ɑ${TILDE}tʁ`,
	es: "ɛ",
	est: "ɛ",
	et: "e",
	été: "ete",
	être: "ɛtʁ",
	eux: "ø",
	faire: "fɛʁ",
	fait: "fɛ",
	faut: "fo",
	femme: "fam",
	femmes: "fam",
	fils: "fis",
	fois: "fwa",
	grand: `ɡʁɑ${TILDE}`,
	huit: "ɥit",
	ici: "isi",
	il: "il",
	ils: "il",
	j: "ʒ",
	je: "ʒə",
	jour: "ʒuʁ",
	l: "l",
	la: "la",
	là: "la",
	le: "lə",
	les: "le",
	leur: "lœʁ",
	leurs: "lœʁ",
	lui: "lɥi",
	m: "m",
	ma: "ma",
	maintenant: `mɛ${TILDE}tənɑ${TILDE}`,
	mais: "mɛ",
	me: "mə",
	même: "mɛm",
	merci: "mɛʁsi",
	mes: "me",
	moi: "mwa",
	moins: `mwɛ${TILDE}`,
	mon: `mɔ${TILDE}`,
	monsieur: "məsjø",
	n: "n",
	ne: "nə",
	neuf: "nœf",
	non: `nɔ${TILDE}`,
	nos: "no",
	notre: "nɔtʁ",
	nous: "nu",
	ok: "oke",
	on: `ɔ${TILDE}`,
	ont: `ɔ${TILDE}`,
	ou: "u",
	où: "u",
	oui: "wi",
	par: "paʁ",
	parce: "paʁsə",
	pas: "pa",
	pays: "pei",
	peu: "pø",
	peut: "pø",
	peux: "pø",
	pine: "pajn",
	plus: "ply",
	point: `pwɛ${TILDE}`,
	pour: "puʁ",
	pourquoi: "puʁkwa",
	puis: "pɥi",
	qu: "k",
	quand: `kɑ${TILDE}`,
	quatre: "katʁ",
	que: "kə",
	quel: "kɛl",
	quelle: "kɛl",
	qui: "ki",
	quoi: "kwa",
	rien: `ʁjɛ${TILDE}`,
	s: "s",
	sa: "sa",
	sans: `sɑ${TILDE}`,
	se: "sə",
	sept: "sɛt",
	ses: "se",
	si: "si",
	six: "sis",
	soit: "swa",
	son: `sɔ${TILDE}`,
	sont: `sɔ${TILDE}`,
	sous: "su",
	suis: "sɥi",
	sur: "syʁ",
	t: "t",
	ta: "ta",
	te: "tə",
	temps: `tɑ${TILDE}`,
	tes: "te",
	toi: "twa",
	ton: `tɔ${TILDE}`,
	toujours: "tuʒuʁ",
	tous: "tu",
	tout: "tu",
	toute: "tut",
	toutes: "tut",
	très: "tʁɛ",
	trois: "tʁwa",
	trop: "tʁo",
	tu: "ty",
	un: `œ${TILDE}`,
	une: "yn",
	va: "va",
	vais: "vɛ",
	vers: "vɛʁ",
	veut: "vø",
	veux: "vø",
	vingt: `vɛ${TILDE}`,
	voici: "vwasi",
	voilà: "vwala",
	voir: "vwaʁ",
	vos: "vo",
	votre: "vɔtʁ",
	vous: "vu",
	y: "i",
};

/**
 * Normalise English text before passing it to sherpa-onnx's lexicon frontend so numbers,
 * percentages, currencies, and typographic punctuation are spoken rather than dropped as OOV.
 */
export function normalizeEnglishForLexicon(raw: string): string {
	let text = raw
		.replaceAll("\u2019", "'")
		.replaceAll("\u2018", "'")
		.replaceAll("\u201C", '"')
		.replaceAll("\u201D", '"')
		.replaceAll("\u2013", " ")
		.replaceAll("\u2014", " ")
		.replaceAll("…", "...");
	text = text.replace(/\$(\d+(?:\.\d+)?)/g, (_m, num: string) => `${numberToEnglish(num)} dollars`);
	text = text.replace(/€(\d+(?:\.\d+)?)/g, (_m, num: string) => `${numberToEnglish(num)} euros`);
	text = text.replace(/(\d+(?:\.\d+)?)\s*%/g, (_m, num: string) => `${numberToEnglish(num)} percent`);
	text = text.replace(/\b(\d+)(st|nd|rd|th)\b/gi, (m, digits: string) => {
		const n = Number.parseInt(digits, 10);
		return Number.isSafeInteger(n) ? ordinalToEnglish(n) : m;
	});
	text = text.replace(/\b\d+(?:\.\d+)?\b/g, (m) => numberToEnglish(m));
	return text.replace(/\s+/g, " ").trim();
}

/** Convert French text to Piper IPA codepoint arrays (one inner number[] per sentence). */
export function frenchToCodepoints(raw: string): number[][] {
	const normalized = normalizeFrenchText(raw);
	if (!normalized) return [];
	const sentences = splitSentences(normalized);
	const out: number[][] = [];
	for (const sentence of sentences) {
		const ipa = frenchSentenceToIpa(sentence);
		if (!ipa.trim()) continue;
		const cps: number[] = [];
		for (const ch of ipa) {
			const cp = ch.codePointAt(0);
			if (cp !== undefined) cps.push(cp);
		}
		if (cps.length > 0) out.push(cps);
	}
	return out;
}

function normalizeFrenchText(raw: string): string {
	let text = raw
		.normalize("NFC")
		.replaceAll("\u2019", "'")
		.replaceAll("\u2018", "'")
		.replaceAll("\u201C", " ")
		.replaceAll("\u201D", " ")
		.replaceAll("\u00AB", " ")
		.replaceAll("\u00BB", " ")
		.replaceAll("\u2013", " ")
		.replaceAll("\u2014", " ")
		.replaceAll("…", ".");
	text = text.replace(/\bM\.(?=\s)/g, "monsieur");
	text = text.replace(/\bMme\b/gi, "madame");
	text = text.replace(/\betc\./gi, "et cetera");
	text = text.replace(/(\d+(?:[.,]\d+)?)\s*€/g, (_m, num: string) => `${numberToFrench(num)} euros`);
	text = text.replace(/\$(\d+(?:[.,]\d+)?)/g, (_m, num: string) => `${numberToFrench(num)} dollars`);
	text = text.replace(/(\d+(?:[.,]\d+)?)\s*%/g, (_m, num: string) => `${numberToFrench(num)} pour cent`);
	text = text.replace(/\b\d+(?:[.,]\d+)?\b/g, (m) => numberToFrench(m));
	return text.replace(/\s+/g, " ").trim();
}

function splitSentences(text: string): string[] {
	const parts: string[] = [];
	let cur = "";
	for (const ch of text) {
		cur += ch;
		if (ch === "." || ch === "!" || ch === "?") {
			const s = cur.trim();
			if (s) parts.push(s);
			cur = "";
		}
	}
	const tail = cur.trim();
	if (tail) parts.push(tail);
	return parts;
}

function frenchSentenceToIpa(sentence: string): string {
	let out = "";
	const token = /[\p{L}']+|[.,!?;:]/gu;
	let needSpace = false;
	let hasPhonemes = false;
	for (const match of sentence.matchAll(token)) {
		const part = match[0];
		if (part.length === 1 && ".,!?;:".includes(part)) {
			out += part;
			needSpace = true;
			continue;
		}
		const subwords = part.split("'").filter((w) => w.length > 0);
		for (let idx = 0; idx < subwords.length; idx++) {
			const ipa = frenchWordToIpa(subwords[idx].toLocaleLowerCase("fr"));
			if (!ipa) continue;
			if (needSpace && idx === 0) out += " ";
			out += ipa;
			needSpace = true;
			hasPhonemes = true;
		}
	}
	return hasPhonemes ? out.trim() : "";
}

function frenchWordToIpa(word: string): string {
	if (!word) return "";
	if (Object.hasOwn(FR_EXCEPTIONS, word)) return FR_EXCEPTIONS[word];

	const s = word.replaceAll("œ", "oe").replaceAll("æ", "ae");
	const n = s.length;
	let out = "";
	let i = 0;

	const isVowel = (c: string | undefined): boolean => c !== undefined && VOWELS.includes(c);
	const isFrontVowel = (c: string | undefined): boolean => c !== undefined && FRONT_VOWELS.includes(c);
	const next = (offset = 1): string | undefined => (i + offset < n ? s[i + offset] : undefined);
	const prev = (): string | undefined => (i > 0 ? s[i - 1] : undefined);

	while (i < n) {
		const remaining = n - i;
		const c = s[i];

		// Common suffixes at word end.
		if (s.endsWith("tion") && i === n - 4 && prev() !== "s") {
			out += `sjɔ${TILDE}`;
			i += 4;
			continue;
		}
		if (s.endsWith("tions") && i === n - 5 && prev() !== "s") {
			out += `sjɔ${TILDE}`;
			i += 5;
			continue;
		}
		if (s.endsWith("ment") && i === n - 4 && n >= 6) {
			out += `mɑ${TILDE}`;
			i += 4;
			continue;
		}
		if (s.endsWith("er") && i === n - 2 && n >= 4 && !s.endsWith("ier") && prev() !== "m" && prev() !== "f" && prev() !== "h") {
			out += "e";
			i += 2;
			continue;
		}
		if (s.endsWith("ez") && i === n - 2 && n >= 3) {
			out += "e";
			i += 2;
			continue;
		}

		// Trigraphs.
		if (remaining >= 3) {
			const tri = s.slice(i, i + 3);
			if (tri === "eau") {
				out += "o";
				i += 3;
				continue;
			}
			if ((tri === "ain" || tri === "ein" || tri === "aim") && !isVowel(next(3)) && next(3) !== "n" && next(3) !== "m") {
				out += `ɛ${TILDE}`;
				i += 3;
				continue;
			}
			if (tri === "oin" && !isVowel(next(3)) && next(3) !== "n") {
				out += `wɛ${TILDE}`;
				i += 3;
				continue;
			}
			if (tri === "ien" && !isVowel(next(3)) && next(3) !== "n") {
				out += `jɛ${TILDE}`;
				i += 3;
				continue;
			}
			if (tri === "ill" && i > 0 && isVowel(prev())) {
				out += "j";
				i += 3;
				continue;
			}
			if (tri === "tch") {
				out += "tʃ";
				i += 3;
				continue;
			}
			if (tri === "oeu") {
				const n3 = next(3);
				out += i + 3 === n || n3 === "s" || n3 === "x" ? "ø" : "œ";
				i += 3;
				continue;
			}
		}

		// Digraphs.
		if (remaining >= 2) {
			const di = s.slice(i, i + 2);
			if (di === "ch") {
				out += "ʃ";
				i += 2;
				continue;
			}
			if (di === "ph") {
				out += "f";
				i += 2;
				continue;
			}
			if (di === "gn") {
				out += "ɲ";
				i += 2;
				continue;
			}
			if (di === "qu") {
				out += "k";
				i += 2;
				continue;
			}
			if (di === "gu" && isFrontVowel(next(2))) {
				out += "ɡ";
				i += 2;
				continue;
			}
			if (di === "ou" || di === "où" || di === "oû") {
				out += isVowel(next(2)) ? "w" : "u";
				i += 2;
				continue;
			}
			if (di === "oi") {
				out += "wa";
				i += 2;
				continue;
			}
			if (di === "ai" || di === "aî" || di === "ei") {
				out += "ɛ";
				i += 2;
				continue;
			}
			if (di === "au") {
				out += "o";
				i += 2;
				continue;
			}
			if (di === "eu" || di === "eû") {
				const n2 = next(2);
				const closed = i + 2 === n || n2 === "s" || n2 === "x" || n2 === "t" || n2 === "z";
				out += closed ? "ø" : "œ";
				i += 2;
				continue;
			}
			if ((di === "an" || di === "am" || di === "en" || di === "em") && !isVowel(next(2)) && next(2) !== "n" && next(2) !== "m") {
				// Verb plural "-ent" at end of word is silent.
				if (di === "en" && i + 3 === n && next(2) === "t" && n >= 5) {
					i += 3;
					continue;
				}
				out += `ɑ${TILDE}`;
				i += 2;
				continue;
			}
			if ((di === "in" || di === "im" || di === "yn" || di === "ym") && !isVowel(next(2)) && next(2) !== "n" && next(2) !== "m") {
				out += `ɛ${TILDE}`;
				i += 2;
				continue;
			}
			if ((di === "on" || di === "om") && !isVowel(next(2)) && next(2) !== "n" && next(2) !== "m") {
				out += `ɔ${TILDE}`;
				i += 2;
				continue;
			}
			if ((di === "un" || di === "um") && !isVowel(next(2)) && next(2) !== "n" && next(2) !== "m") {
				out += `œ${TILDE}`;
				i += 2;
				continue;
			}
			if (di === "ss") {
				out += "s";
				i += 2;
				continue;
			}
			if (di === "cc") {
				out += isFrontVowel(next(2)) ? "ks" : "k";
				i += 2;
				continue;
			}
			if (di === "sc" && isFrontVowel(next(2))) {
				out += "s";
				i += 2;
				continue;
			}
			if (di === "ll" || di === "tt" || di === "pp" || di === "bb" || di === "dd" || di === "ff" || di === "mm" || di === "nn" || di === "rr") {
				// Degeminate doubled consonants.
				i += 1;
				continue;
			}
		}

		// Final silent letters.
		if (i === n - 1 && n > 1 && (c === "e" || c === "s" || c === "t" || c === "d" || c === "p" || c === "x" || c === "z")) {
			i += 1;
			continue;
		}
		// Silent final "-es" (plural/2nd-person).
		if (i === n - 2 && c === "e" && next() === "s" && n > 3) {
			i += 2;
			continue;
		}

		// Single letters.
		switch (c) {
			case "a":
			case "à":
			case "â":
			case "ä":
				out += "a";
				break;
			case "b":
				out += "b";
				break;
			case "c":
				out += isFrontVowel(next()) ? "s" : "k";
				break;
			case "ç":
				out += "s";
				break;
			case "d":
				out += "d";
				break;
			case "e": {
				const nx = next();
				const nx2 = next(2);
				if (nx !== undefined && !isVowel(nx) && (nx2 === undefined || (!isVowel(nx2) && nx2 !== "r" && nx2 !== "l"))) {
					out += "ɛ";
				} else {
					out += "ə";
				}
				break;
			}
			case "é":
				out += "e";
				break;
			case "è":
			case "ê":
			case "ë":
				out += "ɛ";
				break;
			case "f":
				out += "f";
				break;
			case "g":
				out += isFrontVowel(next()) ? "ʒ" : "ɡ";
				break;
			case "h":
				// Always silent in French.
				break;
			case "i":
			case "î":
			case "ï":
				out += isVowel(next()) && next() !== "e" ? "j" : "i";
				break;
			case "j":
				out += "ʒ";
				break;
			case "k":
				out += "k";
				break;
			case "l":
				out += "l";
				break;
			case "m":
				out += "m";
				break;
			case "n":
				out += "n";
				break;
			case "o": {
				const nx = next();
				out += i === n - 1 || nx === "s" || nx === "t" || nx === "z" ? "o" : "ɔ";
				break;
			}
			case "ô":
				out += "o";
				break;
			case "ö":
				out += "ø";
				break;
			case "p":
				out += "p";
				break;
			case "q":
				out += "k";
				break;
			case "r":
				out += "ʁ";
				break;
			case "s":
				out += isVowel(prev()) && isVowel(next()) ? "z" : "s";
				break;
			case "t":
				out += "t";
				break;
			case "u":
			case "ù":
			case "û":
			case "ü":
				out += next() === "i" ? "ɥ" : "y";
				break;
			case "v":
				out += "v";
				break;
			case "w":
				out += "w";
				break;
			case "x":
				out += i === 1 && prev() === "e" && isVowel(next()) ? "ɡz" : "ks";
				break;
			case "y":
				out += isVowel(next()) ? "j" : "i";
				break;
			case "z":
				out += "z";
				break;
			default: {
				const stripped = c.normalize("NFD").replace(COMBINING_MARKS, "");
				if (stripped.length > 0 && stripped[0] >= "a" && stripped[0] <= "z") out += stripped[0];
				break;
			}
		}
		i += 1;
	}
	return out;
}

function numberToFrench(raw: string): string {
	const parts = raw.split(/[.,]/);
	const whole = Number.parseInt(parts[0], 10);
	if (!Number.isSafeInteger(whole)) return raw;
	const head = intToFrench(whole);
	if (parts.length < 2) return head;
	const fracRaw = parts[1];
	if (!fracRaw || !/^\d+$/.test(fracRaw)) return head;
	const leadingZeros = fracRaw.match(/^0+/)?.[0].length ?? 0;
	const remainder = fracRaw.slice(leadingZeros);
	const fracWords: string[] = [];
	for (let i = 0; i < leadingZeros; i++) fracWords.push("zéro");
	if (remainder.length > 0) {
		const frac = Number.parseInt(remainder, 10);
		if (!Number.isSafeInteger(frac)) return head;
		fracWords.push(intToFrench(frac));
	}
	return `${head} virgule ${fracWords.join(" ")}`;
}

function intToFrench(n: number): string {
	if (n < 0) return `moins ${intToFrench(-n)}`;
	if (n === 0) return "zéro";
	const units = [
		"", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf",
		"dix", "onze", "douze", "treize", "quatorze", "quinze", "seize", "dix-sept", "dix-huit", "dix-neuf",
	];
	const tens = ["", "dix", "vingt", "trente", "quarante", "cinquante", "soixante", "soixante", "quatre-vingt", "quatre-vingt"];
	const under100 = (v: number): string => {
		if (v < 20) return units[v];
		if (v < 70) {
			const t = Math.floor(v / 10);
			const u = v % 10;
			if (u === 0) return tens[t];
			if (u === 1) return `${tens[t]} et un`;
			return `${tens[t]} ${units[u]}`;
		}
		if (v < 80) {
			const u = v - 60;
			return u === 11 ? "soixante et onze" : `soixante ${units[u]}`;
		}
		const u = v - 80;
		return u === 0 ? "quatre-vingts" : `quatre-vingt ${units[u]}`;
	};
	const under1000 = (v: number): string => {
		const h = Math.floor(v / 100);
		const rem = v % 100;
		const hPart = h === 0 ? "" : h === 1 ? "cent" : rem === 0 ? `${units[h]} cents` : `${units[h]} cent`;
		const rPart = rem === 0 ? "" : under100(rem);
		return [hPart, rPart].filter(Boolean).join(" ");
	};
	if (n >= 1_000_000_000) {
		return [...String(n)].map((ch) => units[ch.charCodeAt(0) - 48] || "zéro").join(" ");
	}
	const parts: string[] = [];
	const millions = Math.floor(n / 1_000_000);
	const thousands = Math.floor((n % 1_000_000) / 1_000);
	const rest = n % 1_000;
	if (millions > 0) parts.push(millions === 1 ? "un million" : `${under1000(millions)} millions`);
	if (thousands > 0) parts.push(thousands === 1 ? "mille" : `${under1000(thousands)} mille`);
	if (rest > 0) parts.push(under1000(rest));
	return parts.join(" ");
}

function numberToEnglish(raw: string): string {
	const parts = raw.split(".");
	const whole = Number.parseInt(parts[0], 10);
	if (!Number.isSafeInteger(whole)) return raw;
	const head = intToEnglish(whole);
	if (parts.length < 2) return head;
	const digits = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
	const frac = [...parts[1]].map((ch) => digits[ch.charCodeAt(0) - 48]).filter(Boolean).join(" ");
	return frac ? `${head} point ${frac}` : head;
}

function ordinalToEnglish(n: number): string {
	switch (n) {
		case 1:
			return "first";
		case 2:
			return "second";
		case 3:
			return "third";
		case 4:
			return "fourth";
		case 5:
			return "fifth";
		case 8:
			return "eighth";
		case 9:
			return "ninth";
		case 12:
			return "twelfth";
		default:
			return `${intToEnglish(n)}th`;
	}
}

function intToEnglish(n: number): string {
	if (n < 0) return `minus ${intToEnglish(-n)}`;
	if (n === 0) return "zero";
	const units = [
		"", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
		"ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
	];
	const tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
	const under1000 = (v: number): string => {
		const h = Math.floor(v / 100);
		const rem = v % 100;
		const hPart = h > 0 ? `${units[h]} hundred` : "";
		const rPart = rem === 0 ? "" : rem < 20 ? units[rem] : rem % 10 === 0 ? tens[Math.floor(rem / 10)] : `${tens[Math.floor(rem / 10)]} ${units[rem % 10]}`;
		return [hPart, rPart].filter(Boolean).join(" ");
	};
	if (n >= 1_000_000_000) {
		return [...String(n)].map((ch) => units[ch.charCodeAt(0) - 48] || "zero").join(" ");
	}
	const parts: string[] = [];
	const millions = Math.floor(n / 1_000_000);
	const thousands = Math.floor((n % 1_000_000) / 1_000);
	const rest = n % 1_000;
	if (millions > 0) parts.push(`${under1000(millions)} million`);
	if (thousands > 0) parts.push(`${under1000(thousands)} thousand`);
	if (rest > 0) parts.push(under1000(rest));
	return parts.join(" ");
}
