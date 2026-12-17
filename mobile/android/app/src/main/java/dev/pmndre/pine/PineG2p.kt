package dev.pmndre.pine

import java.text.Normalizer
import java.util.Locale

/**
 * Lightweight, permissive (MIT, zero GPL / zero espeak-ng) text normaliser and French grapheme-to-IPA
 * phonemiser for Piper VITS models running on sherpa-onnx v2.x.
 *
 * Emits Unicode codepoints matching Piper's canonical `tokens.txt` inventory (notably U+0261 `ɡ`,
 * U+0281 `ʁ`, and combining nasal tilde U+0303 after `ɑ`/`ɔ`/`ɛ`/`œ`).
 */
internal object PineG2p {
	private const val TILDE = "\u0303"
	private val COMBINING_MARKS = Regex("[\\u0300-\\u036f]")

	// High-frequency French words with irregular pronunciation or silent-letter exceptions.
	private val FR_EXCEPTIONS: Map<String, String> = mapOf(
		"a" to "a",
		"à" to "a",
		"accord" to "akɔʁ",
		"ai" to "e",
		"ainsi" to "ɛ${TILDE}si",
		"alors" to "alɔʁ",
		"ans" to "ɑ${TILDE}",
		"après" to "apʁɛ",
		"as" to "a",
		"au" to "o",
		"aussi" to "osi",
		"aux" to "o",
		"avec" to "avɛk",
		"avoir" to "avwaʁ",
		"beaucoup" to "boku",
		"bien" to "bjɛ${TILDE}",
		"bon" to "bɔ${TILDE}",
		"bonjour" to "bɔ${TILDE}ʒuʁ",
		"ça" to "sa",
		"ce" to "sə",
		"ces" to "se",
		"cet" to "sɛt",
		"cette" to "sɛt",
		"chez" to "ʃe",
		"cinq" to "sɛ${TILDE}k",
		"comme" to "kɔm",
		"comment" to "kɔmɑ${TILDE}",
		"d" to "d",
		"dans" to "dɑ${TILDE}",
		"de" to "də",
		"des" to "de",
		"deux" to "dø",
		"dix" to "dis",
		"doit" to "dwa",
		"donc" to "dɔ${TILDE}k",
		"du" to "dy",
		"elle" to "ɛl",
		"elles" to "ɛl",
		"en" to "ɑ${TILDE}",
		"encore" to "ɑ${TILDE}kɔʁ",
		"entre" to "ɑ${TILDE}tʁ",
		"es" to "ɛ",
		"est" to "ɛ",
		"et" to "e",
		"été" to "ete",
		"être" to "ɛtʁ",
		"eux" to "ø",
		"faire" to "fɛʁ",
		"fait" to "fɛ",
		"faut" to "fo",
		"femme" to "fam",
		"femmes" to "fam",
		"fils" to "fis",
		"fois" to "fwa",
		"grand" to "ɡʁɑ${TILDE}",
		"huit" to "ɥit",
		"ici" to "isi",
		"il" to "il",
		"ils" to "il",
		"j" to "ʒ",
		"je" to "ʒə",
		"jour" to "ʒuʁ",
		"l" to "l",
		"la" to "la",
		"là" to "la",
		"le" to "lə",
		"les" to "le",
		"leur" to "lœʁ",
		"leurs" to "lœʁ",
		"lui" to "lɥi",
		"m" to "m",
		"ma" to "ma",
		"maintenant" to "mɛ${TILDE}tənɑ${TILDE}",
		"mais" to "mɛ",
		"me" to "mə",
		"même" to "mɛm",
		"merci" to "mɛʁsi",
		"mes" to "me",
		"moi" to "mwa",
		"moins" to "mwɛ${TILDE}",
		"mon" to "mɔ${TILDE}",
		"monsieur" to "məsjø",
		"n" to "n",
		"ne" to "nə",
		"neuf" to "nœf",
		"non" to "nɔ${TILDE}",
		"nos" to "no",
		"notre" to "nɔtʁ",
		"nous" to "nu",
		"ok" to "oke",
		"on" to "ɔ${TILDE}",
		"ont" to "ɔ${TILDE}",
		"ou" to "u",
		"où" to "u",
		"oui" to "wi",
		"par" to "paʁ",
		"parce" to "paʁsə",
		"pas" to "pa",
		"pays" to "pei",
		"peu" to "pø",
		"peut" to "pø",
		"peux" to "pø",
		"pine" to "pajn",
		"plus" to "ply",
		"point" to "pwɛ${TILDE}",
		"pour" to "puʁ",
		"pourquoi" to "puʁkwa",
		"puis" to "pɥi",
		"qu" to "k",
		"quand" to "kɑ${TILDE}",
		"quatre" to "katʁ",
		"que" to "kə",
		"quel" to "kɛl",
		"quelle" to "kɛl",
		"qui" to "ki",
		"quoi" to "kwa",
		"rien" to "ʁjɛ${TILDE}",
		"s" to "s",
		"sa" to "sa",
		"sans" to "sɑ${TILDE}",
		"se" to "sə",
		"sept" to "sɛt",
		"ses" to "se",
		"si" to "si",
		"six" to "sis",
		"soit" to "swa",
		"son" to "sɔ${TILDE}",
		"sont" to "sɔ${TILDE}",
		"sous" to "su",
		"suis" to "sɥi",
		"sur" to "syʁ",
		"t" to "t",
		"ta" to "ta",
		"te" to "tə",
		"temps" to "tɑ${TILDE}",
		"tes" to "te",
		"toi" to "twa",
		"ton" to "tɔ${TILDE}",
		"toujours" to "tuʒuʁ",
		"tous" to "tu",
		"tout" to "tu",
		"toute" to "tut",
		"toutes" to "tut",
		"très" to "tʁɛ",
		"trois" to "tʁwa",
		"trop" to "tʁo",
		"tu" to "ty",
		"un" to "œ${TILDE}",
		"une" to "yn",
		"va" to "va",
		"vais" to "vɛ",
		"vers" to "vɛʁ",
		"veut" to "vø",
		"veux" to "vø",
		"vingt" to "vɛ${TILDE}",
		"voici" to "vwasi",
		"voilà" to "vwala",
		"voir" to "vwaʁ",
		"vos" to "vo",
		"votre" to "vɔtʁ",
		"vous" to "vu",
		"y" to "i",
	)

	/**
	 * Normalise English text before passing it to sherpa-onnx's lexicon frontend so numbers,
	 * percentages, currencies, and typographic punctuation are spoken rather than dropped as OOV.
	 */
	fun normalizeEnglishForLexicon(raw: String): String {
		var text = raw
			.replace('\u2019', '\'')
			.replace('\u2018', '\'')
			.replace('\u201C', '"')
			.replace('\u201D', '"')
			.replace('\u2013', ' ')
			.replace('\u2014', ' ')
			.replace("…", "...")
		text = Regex("\\$(\\d+(?:\\.\\d+)?)").replace(text) { m ->
			"${numberToEnglish(m.groupValues[1])} dollars"
		}
		text = Regex("€(\\d+(?:\\.\\d+)?)").replace(text) { m ->
			"${numberToEnglish(m.groupValues[1])} euros"
		}
		text = Regex("(\\d+(?:\\.\\d+)?)\\s*%").replace(text) { m ->
			"${numberToEnglish(m.groupValues[1])} percent"
		}
		text = Regex("\\b(\\d+)(st|nd|rd|th)\\b", RegexOption.IGNORE_CASE).replace(text) { m ->
			ordinalToEnglish(m.groupValues[1].toLongOrNull() ?: return@replace m.value)
		}
		text = Regex("\\b\\d+(?:\\.\\d+)?\\b").replace(text) { m ->
			numberToEnglish(m.value)
		}
		return text.replace(Regex("\\s+"), " ").trim()
	}

	/** Convert French text to Piper IPA codepoint arrays (one inner IntArray per sentence). */
	fun frenchToCodepoints(raw: String): Array<IntArray> {
		val normalized = normalizeFrenchText(raw)
		if (normalized.isEmpty()) return emptyArray()
		val sentences = splitSentences(normalized)
		val out = ArrayList<IntArray>(sentences.size)
		for (sentence in sentences) {
			val ipa = frenchSentenceToIpa(sentence)
			if (ipa.isBlank()) continue
			val cps = ArrayList<Int>(ipa.length)
			var i = 0
			while (i < ipa.length) {
				val cp = ipa.codePointAt(i)
				cps.add(cp)
				i += Character.charCount(cp)
			}
			if (cps.isNotEmpty()) out.add(cps.toIntArray())
		}
		return out.toTypedArray()
	}

	private fun normalizeFrenchText(raw: String): String {
		var text = Normalizer.normalize(raw, Normalizer.Form.NFC)
			.replace('\u2019', '\'')
			.replace('\u2018', '\'')
			.replace('\u201C', ' ')
			.replace('\u201D', ' ')
			.replace('\u00AB', ' ')
			.replace('\u00BB', ' ')
			.replace('\u2013', ' ')
			.replace('\u2014', ' ')
			.replace("…", ".")
		text = Regex("\\bM\\.(?=\\s)").replace(text, "monsieur")
		text = Regex("\\bMme\\b", RegexOption.IGNORE_CASE).replace(text, "madame")
		text = Regex("\\betc\\.", RegexOption.IGNORE_CASE).replace(text, "et cetera")
		text = Regex("(\\d+(?:[.,]\\d+)?)\\s*€").replace(text) { m ->
			"${numberToFrench(m.groupValues[1])} euros"
		}
		text = Regex("\\$(\\d+(?:[.,]\\d+)?)").replace(text) { m ->
			"${numberToFrench(m.groupValues[1])} dollars"
		}
		text = Regex("(\\d+(?:[.,]\\d+)?)\\s*%").replace(text) { m ->
			"${numberToFrench(m.groupValues[1])} pour cent"
		}
		text = Regex("\\b\\d+(?:[.,]\\d+)?\\b").replace(text) { m ->
			numberToFrench(m.value)
		}
		return text.replace(Regex("\\s+"), " ").trim()
	}

	private fun splitSentences(text: String): List<String> {
		val parts = ArrayList<String>()
		val cur = StringBuilder()
		for (ch in text) {
			cur.append(ch)
			if (ch == '.' || ch == '!' || ch == '?') {
				val s = cur.toString().trim()
				if (s.isNotEmpty()) parts.add(s)
				cur.setLength(0)
			}
		}
		val tail = cur.toString().trim()
		if (tail.isNotEmpty()) parts.add(tail)
		return parts
	}

	private fun frenchSentenceToIpa(sentence: String): String {
		val out = StringBuilder(sentence.length * 2)
		val token = Regex("[\\p{L}']+|[.,!?;:]")
		var needSpace = false
		var hasPhonemes = false
		for (m in token.findAll(sentence)) {
			val part = m.value
			if (part.length == 1 && part[0] in ".,!?;:") {
				out.append(part)
				needSpace = true
				continue
			}
			val subwords = part.split('\'').filter { it.isNotEmpty() }
			for ((idx, sw) in subwords.withIndex()) {
				val ipa = frenchWordToIpa(sw.lowercase(Locale.FRENCH))
				if (ipa.isEmpty()) continue
				if (needSpace && idx == 0) out.append(' ')
				out.append(ipa)
				hasPhonemes = true
				needSpace = true
			}
		}
		return if (hasPhonemes) out.toString().trim() else ""
	}

	private fun frenchWordToIpa(word: String): String {
		if (word.isEmpty()) return ""
		FR_EXCEPTIONS[word]?.let { return it }

		val s = word.replace("œ", "oe").replace("æ", "ae")
		val n = s.length
		val out = StringBuilder(n * 2)
		var i = 0

		fun isVowel(c: Char?): Boolean = c != null && c in "aeiouyàâäéèêëîïôöùûü"
		fun isFrontVowel(c: Char?): Boolean = c != null && c in "eiyéèêëîï"
		fun next(offset: Int = 1): Char? = if (i + offset < n) s[i + offset] else null
		fun prev(): Char? = if (i > 0) s[i - 1] else null

		while (i < n) {
			val remaining = n - i
			val c = s[i]

			// Common suffixes at word end.
			if (s.endsWith("tion") && i == n - 4 && (prev() != 's')) {
				out.append("sjɔ").append(TILDE)
				i += 4
				continue
			}
			if (s.endsWith("tions") && i == n - 5 && (prev() != 's')) {
				out.append("sjɔ").append(TILDE)
				i += 5
				continue
			}
			if (s.endsWith("ment") && i == n - 4 && n >= 6) {
				out.append("mɑ").append(TILDE)
				i += 4
				continue
			}
			if (s.endsWith("er") && i == n - 2 && n >= 4 && !s.endsWith("ier") && prev() !in listOf('m', 'f', 'h')) {
				out.append('e')
				i += 2
				continue
			}
			if (s.endsWith("ez") && i == n - 2 && n >= 3) {
				out.append('e')
				i += 2
				continue
			}

			// Trigraphs.
			if (remaining >= 3) {
				val tri = s.substring(i, i + 3)
				when (tri) {
					"eau" -> { out.append('o'); i += 3; continue }
					"ain", "ein", "aim" -> if (!isVowel(next(3)) && next(3) != 'n' && next(3) != 'm') {
						out.append('ɛ').append(TILDE); i += 3; continue
					}
					"oin" -> if (!isVowel(next(3)) && next(3) != 'n') {
						out.append("wɛ").append(TILDE); i += 3; continue
					}
					"ien" -> if (!isVowel(next(3)) && next(3) != 'n') {
						out.append("jɛ").append(TILDE); i += 3; continue
					}
					"ill" -> {
						if (i > 0 && isVowel(prev())) {
							out.append('j'); i += 3; continue
						}
					}
					"tch" -> { out.append("tʃ"); i += 3; continue }
					"oeu" -> { out.append(if (i + 3 == n || next(3) in listOf('s', 'x')) 'ø' else 'œ'); i += 3; continue }
				}
			}

			// Digraphs.
			if (remaining >= 2) {
				val di = s.substring(i, i + 2)
				when (di) {
					"ch" -> { out.append('ʃ'); i += 2; continue }
					"ph" -> { out.append('f'); i += 2; continue }
					"gn" -> { out.append('ɲ'); i += 2; continue }
					"qu" -> { out.append('k'); i += 2; continue }
					"gu" -> if (isFrontVowel(next(2))) { out.append('ɡ'); i += 2; continue }
					"ou", "où", "oû" -> {
						out.append(if (isVowel(next(2))) 'w' else 'u'); i += 2; continue
					}
					"oi" -> { out.append("wa"); i += 2; continue }
					"ai", "aî", "ei" -> { out.append('ɛ'); i += 2; continue }
					"au" -> { out.append('o'); i += 2; continue }
					"eu", "eû" -> {
						val closed = i + 2 == n || next(2) in listOf('s', 'x', 't', 'z')
						out.append(if (closed) 'ø' else 'œ'); i += 2; continue
					}
					"an", "am", "en", "em" -> if (!isVowel(next(2)) && next(2) != 'n' && next(2) != 'm') {
						// Verb plural "-ent" at end of word is silent.
						if (di == "en" && i + 3 == n && next(2) == 't' && n >= 5) {
							i += 3; continue
						}
						out.append('ɑ').append(TILDE); i += 2; continue
					}
					"in", "im", "yn", "ym" -> if (!isVowel(next(2)) && next(2) != 'n' && next(2) != 'm') {
						out.append('ɛ').append(TILDE); i += 2; continue
					}
					"on", "om" -> if (!isVowel(next(2)) && next(2) != 'n' && next(2) != 'm') {
						out.append('ɔ').append(TILDE); i += 2; continue
					}
					"un", "um" -> if (!isVowel(next(2)) && next(2) != 'n' && next(2) != 'm') {
						out.append('œ').append(TILDE); i += 2; continue
					}
					"ss" -> { out.append('s'); i += 2; continue }
					"cc" -> if (isFrontVowel(next(2))) { out.append("ks"); i += 2; continue } else { out.append('k'); i += 2; continue }
					"sc" -> if (isFrontVowel(next(2))) { out.append('s'); i += 2; continue }
					"ll", "tt", "pp", "bb", "dd", "ff", "mm", "nn", "rr" -> {
						// Degeminate doubled consonants.
						i += 1; continue
					}
				}
			}

			// Final silent letters.
			if (i == n - 1 && n > 1) {
				when (c) {
					'e' -> { i += 1; continue }
					's', 't', 'd', 'p', 'x', 'z' -> { i += 1; continue }
				}
			}
			// Silent final "-es" (plural/2nd-person).
			if (i == n - 2 && c == 'e' && next() == 's' && n > 3) {
				i += 2; continue
			}

			// Single letters.
			when (c) {
				'a', 'à', 'â', 'ä' -> out.append('a')
				'b' -> out.append('b')
				'c' -> out.append(if (isFrontVowel(next())) 's' else 'k')
				'ç' -> out.append('s')
				'd' -> out.append('d')
				'e' -> {
					val nx = next()
					val nx2 = next(2)
					if (nx != null && !isVowel(nx) && (nx2 == null || (!isVowel(nx2) && nx2 != 'r' && nx2 != 'l'))) {
						out.append('ɛ')
					} else {
						out.append('ə')
					}
				}
				'é' -> out.append('e')
				'è', 'ê', 'ë' -> out.append('ɛ')
				'f' -> out.append('f')
				'g' -> out.append(if (isFrontVowel(next())) 'ʒ' else 'ɡ')
				'h' -> {} // Always silent in French
				'i', 'î', 'ï' -> out.append(if (isVowel(next()) && next() != 'e') 'j' else 'i')
				'j' -> out.append('ʒ')
				'k' -> out.append('k')
				'l' -> out.append('l')
				'm' -> out.append('m')
				'n' -> out.append('n')
				'o' -> out.append(if (i == n - 1 || next() in listOf('s', 't', 'z')) 'o' else 'ɔ')
				'ô' -> out.append('o')
				'ö' -> out.append('ø')
				'p' -> out.append('p')
				'q' -> out.append('k')
				'r' -> out.append('ʁ')
				's' -> out.append(if (isVowel(prev()) && isVowel(next())) 'z' else 's')
				't' -> out.append('t')
				'u', 'ù', 'û', 'ü' -> out.append(if (next() == 'i') 'ɥ' else 'y')
				'v' -> out.append('v')
				'w' -> out.append('w')
				'x' -> out.append(if (i == 1 && prev() == 'e' && isVowel(next())) "ɡz" else "ks")
				'y' -> out.append(if (isVowel(next())) 'j' else 'i')
				'z' -> out.append('z')
				else -> {
					val stripped = COMBINING_MARKS.replace(Normalizer.normalize(c.toString(), Normalizer.Form.NFD), "")
					if (stripped.isNotEmpty() && stripped[0] in 'a'..'z') out.append(stripped[0])
				}
			}
			i += 1
		}
		return out.toString()
	}

	private fun numberToFrench(raw: String): String {
		val parts = raw.split('.', ',')
		val whole = parts[0].toLongOrNull() ?: return raw
		val head = intToFrench(whole)
		if (parts.size < 2 || parts[1].isEmpty()) return head
		val fracStr = parts[1]
		if (fracStr.startsWith('0')) {
			val leadingZeros = fracStr.takeWhile { it == '0' }.length
			val rest = fracStr.substring(leadingZeros)
			val zeros = List(leadingZeros) { "zéro" }.joinToString(" ")
			if (rest.isEmpty()) return "$head virgule $zeros"
			val restVal = rest.toLongOrNull() ?: return "$head virgule $zeros"
			return "$head virgule $zeros ${intToFrench(restVal)}"
		}
		val frac = fracStr.toLongOrNull() ?: return head
		return "$head virgule ${intToFrench(frac)}"
	}

	private fun intToFrench(n: Long): String {
		if (n < 0) return "moins ${intToFrench(-n)}"
		if (n == 0L) return "zéro"
		val units = arrayOf(
			"", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf",
			"dix", "onze", "douze", "treize", "quatorze", "quinze", "seize", "dix-sept", "dix-huit", "dix-neuf",
		)
		val tens = arrayOf("", "dix", "vingt", "trente", "quarante", "cinquante", "soixante", "soixante", "quatre-vingt", "quatre-vingt")
		fun under100(v: Int): String = when {
			v < 20 -> units[v]
			v < 70 -> {
				val t = v / 10
				val u = v % 10
				when (u) {
					0 -> tens[t]
					1 -> "${tens[t]} et un"
					else -> "${tens[t]} ${units[u]}"
				}
			}
			v < 80 -> {
				val u = v - 60
				if (u == 11) "soixante et onze" else "soixante ${units[u]}"
			}
			else -> {
				val u = v - 80
				if (u == 0) "quatre-vingts" else "quatre-vingt ${units[u]}"
			}
		}
		fun under1000(v: Int): String {
			val h = v / 100
			val rem = v % 100
			val hPart = when (h) {
				0 -> ""
				1 -> "cent"
				else -> if (rem == 0) "${units[h]} cents" else "${units[h]} cent"
			}
			val rPart = if (rem == 0) "" else under100(rem)
			return listOf(hPart, rPart).filter { it.isNotEmpty() }.joinToString(" ")
		}
		if (n >= 1_000_000_000L) return n.toString().map { units[it - '0'].ifEmpty { "zéro" } }.joinToString(" ")
		val parts = ArrayList<String>()
		val millions = (n / 1_000_000L).toInt()
		val thousands = ((n % 1_000_000L) / 1_000L).toInt()
		val rest = (n % 1_000L).toInt()
		if (millions > 0) parts.add(if (millions == 1) "un million" else "${under1000(millions)} millions")
		if (thousands > 0) parts.add(if (thousands == 1) "mille" else "${under1000(thousands)} mille")
		if (rest > 0) parts.add(under1000(rest))
		return parts.joinToString(" ")
	}

	private fun numberToEnglish(raw: String): String {
		val parts = raw.split('.')
		val whole = parts[0].toLongOrNull() ?: return raw
		val head = intToEnglish(whole)
		if (parts.size < 2) return head
		val digits = arrayOf("zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine")
		val frac = parts[1].mapNotNull { ch -> digits.getOrNull(ch - '0') }.joinToString(" ")
		return if (frac.isEmpty()) head else "$head point $frac"
	}

	private fun ordinalToEnglish(n: Long): String = when (n) {
		1L -> "first"
		2L -> "second"
		3L -> "third"
		4L -> "fourth"
		5L -> "fifth"
		8L -> "eighth"
		9L -> "ninth"
		12L -> "twelfth"
		else -> "${intToEnglish(n)}th"
	}

	private fun intToEnglish(n: Long): String {
		if (n < 0) return "minus ${intToEnglish(-n)}"
		if (n == 0L) return "zero"
		val units = arrayOf(
			"", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
			"ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
		)
		val tens = arrayOf("", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety")
		fun under1000(v: Int): String {
			val h = v / 100
			val rem = v % 100
			val hPart = if (h > 0) "${units[h]} hundred" else ""
			val rPart = when {
				rem == 0 -> ""
				rem < 20 -> units[rem]
				rem % 10 == 0 -> tens[rem / 10]
				else -> "${tens[rem / 10]} ${units[rem % 10]}"
			}
			return listOf(hPart, rPart).filter { it.isNotEmpty() }.joinToString(" ")
		}
		if (n >= 1_000_000_000L) return n.toString().map { units[it - '0'].ifEmpty { "zero" } }.joinToString(" ")
		val parts = ArrayList<String>()
		val millions = (n / 1_000_000L).toInt()
		val thousands = ((n % 1_000_000L) / 1_000L).toInt()
		val rest = (n % 1_000L).toInt()
		if (millions > 0) parts.add("${under1000(millions)} million")
		if (thousands > 0) parts.add("${under1000(thousands)} thousand")
		if (rest > 0) parts.add(under1000(rest))
		return parts.joinToString(" ")
	}
}
