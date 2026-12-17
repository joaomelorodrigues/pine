import Foundation

/// Lightweight, permissive (MIT, zero GPL / zero espeak-ng) text normaliser and French
/// grapheme-to-IPA phonemiser for Piper VITS models running on sherpa-onnx v2.x.
///
/// Emits Unicode codepoints matching Piper's canonical `tokens.txt` inventory (notably U+0261 `ɡ`,
/// U+0281 `ʁ`, and combining nasal tilde U+0303 after `ɑ`/`ɔ`/`ɛ`/`œ`).
enum PineG2p {
	private static let tilde = "\u{0303}"

	private static let frExceptions: [String: String] = [
		"a": "a", "à": "a", "accord": "akɔʁ", "ai": "e", "ainsi": "ɛ\(tilde)si",
		"alors": "alɔʁ", "ans": "ɑ\(tilde)", "après": "apʁɛ", "as": "a", "au": "o",
		"aussi": "osi", "aux": "o", "avec": "avɛk", "avoir": "avwaʁ", "beaucoup": "boku",
		"bien": "bjɛ\(tilde)", "bon": "bɔ\(tilde)", "bonjour": "bɔ\(tilde)ʒuʁ", "ça": "sa",
		"ce": "sə", "ces": "se", "cet": "sɛt", "cette": "sɛt", "chez": "ʃe",
		"cinq": "sɛ\(tilde)k", "comme": "kɔm", "comment": "kɔmɑ\(tilde)", "d": "d",
		"dans": "dɑ\(tilde)", "de": "də", "des": "de", "deux": "dø", "dix": "dis",
		"doit": "dwa", "donc": "dɔ\(tilde)k", "du": "dy", "elle": "ɛl", "elles": "ɛl",
		"en": "ɑ\(tilde)", "encore": "ɑ\(tilde)kɔʁ", "entre": "ɑ\(tilde)tʁ", "es": "ɛ",
		"est": "ɛ", "et": "e", "été": "ete", "être": "ɛtʁ", "eux": "ø", "faire": "fɛʁ",
		"fait": "fɛ", "faut": "fo", "femme": "fam", "femmes": "fam", "fils": "fis",
		"fois": "fwa", "grand": "ɡʁɑ\(tilde)", "huit": "ɥit", "ici": "isi", "il": "il",
		"ils": "il", "j": "ʒ", "je": "ʒə", "jour": "ʒuʁ", "l": "l", "la": "la", "là": "la",
		"le": "lə", "les": "le", "leur": "lœʁ", "leurs": "lœʁ", "lui": "lɥi", "m": "m",
		"ma": "ma", "maintenant": "mɛ\(tilde)tənɑ\(tilde)", "mais": "mɛ", "me": "mə",
		"même": "mɛm", "merci": "mɛʁsi", "mes": "me", "moi": "mwa", "moins": "mwɛ\(tilde)",
		"mon": "mɔ\(tilde)", "monsieur": "məsjø", "n": "n", "ne": "nə", "neuf": "nœf",
		"non": "nɔ\(tilde)", "nos": "no", "notre": "nɔtʁ", "nous": "nu", "ok": "oke",
		"on": "ɔ\(tilde)", "ont": "ɔ\(tilde)", "ou": "u", "où": "u", "oui": "wi",
		"par": "paʁ", "parce": "paʁsə", "pas": "pa", "pays": "pei", "peu": "pø",
		"peut": "pø", "peux": "pø", "pine": "pajn", "plus": "ply", "point": "pwɛ\(tilde)",
		"pour": "puʁ", "pourquoi": "puʁkwa", "puis": "pɥi", "qu": "k", "quand": "kɑ\(tilde)",
		"quatre": "katʁ", "que": "kə", "quel": "kɛl", "quelle": "kɛl", "qui": "ki",
		"quoi": "kwa", "rien": "ʁjɛ\(tilde)", "s": "s", "sa": "sa", "sans": "sɑ\(tilde)",
		"se": "sə", "sept": "sɛt", "ses": "se", "si": "si", "six": "sis", "soit": "swa",
		"son": "sɔ\(tilde)", "sont": "sɔ\(tilde)", "sous": "su", "suis": "sɥi",
		"sur": "syʁ", "t": "t", "ta": "ta", "te": "tə", "temps": "tɑ\(tilde)", "tes": "te",
		"toi": "twa", "ton": "tɔ\(tilde)", "toujours": "tuʒuʁ", "tous": "tu", "tout": "tu",
		"toute": "tut", "toutes": "tut", "très": "tʁɛ", "trois": "tʁwa", "trop": "tʁo",
		"tu": "ty", "un": "œ\(tilde)", "une": "yn", "va": "va", "vais": "vɛ", "vers": "vɛʁ",
		"veut": "vø", "veux": "vø", "vingt": "vɛ\(tilde)", "voici": "vwasi", "voilà": "vwala",
		"voir": "vwaʁ", "vos": "vo", "votre": "vɔtʁ", "vous": "vu", "y": "i",
	]

	static func normalizeEnglishForLexicon(_ raw: String) -> String {
		var text = raw
			.replacingOccurrences(of: "\u{2019}", with: "'")
			.replacingOccurrences(of: "\u{2018}", with: "'")
			.replacingOccurrences(of: "\u{201C}", with: "\"")
			.replacingOccurrences(of: "\u{201D}", with: "\"")
			.replacingOccurrences(of: "\u{2013}", with: " ")
			.replacingOccurrences(of: "\u{2014}", with: " ")
			.replacingOccurrences(of: "…", with: "...")

		text = replaceRegex(text, pattern: #"\$(\d+(?:\.\d+)?)"#) { groups in
			"\(numberToEnglish(groups[1])) dollars"
		}
		text = replaceRegex(text, pattern: #"€(\d+(?:\.\d+)?)"#) { groups in
			"\(numberToEnglish(groups[1])) euros"
		}
		text = replaceRegex(text, pattern: #"(\d+(?:\.\d+)?)\s*%"#) { groups in
			"\(numberToEnglish(groups[1])) percent"
		}
		text = replaceRegex(text, pattern: #"\b(\d+)(st|nd|rd|th)\b"#, caseInsensitive: true) { groups in
			guard let val = Int64(groups[1]) else { return groups[0] }
			return ordinalToEnglish(val)
		}
		text = replaceRegex(text, pattern: #"\b\d+(?:\.\d+)?\b"#) { groups in
			numberToEnglish(groups[0])
		}
		return replaceRegex(text, pattern: #"\s+"#) { _ in " " }.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	static func frenchToCodepoints(_ raw: String) -> [[Int32]] {
		let normalized = normalizeFrenchText(raw)
		guard !normalized.isEmpty else { return [] }
		var out = [[Int32]]()
		for sentence in splitSentences(normalized) {
			let ipa = frenchSentenceToIpa(sentence)
			if ipa.isEmpty { continue }
			let cps = ipa.unicodeScalars.map { Int32($0.value) }
			if !cps.isEmpty { out.append(cps) }
		}
		return out
	}

	private static func normalizeFrenchText(_ raw: String) -> String {
		var text = raw.precomposedStringWithCanonicalMapping
			.replacingOccurrences(of: "\u{2019}", with: "'")
			.replacingOccurrences(of: "\u{2018}", with: "'")
			.replacingOccurrences(of: "\u{201C}", with: " ")
			.replacingOccurrences(of: "\u{201D}", with: " ")
			.replacingOccurrences(of: "\u{00AB}", with: " ")
			.replacingOccurrences(of: "\u{00BB}", with: " ")
			.replacingOccurrences(of: "\u{2013}", with: " ")
			.replacingOccurrences(of: "\u{2014}", with: " ")
			.replacingOccurrences(of: "…", with: ".")

		text = replaceRegex(text, pattern: #"\bM\.(?=\s)"#) { _ in "monsieur" }
		text = replaceRegex(text, pattern: #"\bMme\b"#, caseInsensitive: true) { _ in "madame" }
		text = replaceRegex(text, pattern: #"\betc\."#, caseInsensitive: true) { _ in "et cetera" }
		text = replaceRegex(text, pattern: #"(\d+(?:[.,]\d+)?)\s*€"#) { groups in
			"\(numberToFrench(groups[1])) euros"
		}
		text = replaceRegex(text, pattern: #"\$(\d+(?:[.,]\d+)?)"#) { groups in
			"\(numberToFrench(groups[1])) dollars"
		}
		text = replaceRegex(text, pattern: #"(\d+(?:[.,]\d+)?)\s*%"#) { groups in
			"\(numberToFrench(groups[1])) pour cent"
		}
		text = replaceRegex(text, pattern: #"\b\d+(?:[.,]\d+)?\b"#) { groups in
			numberToFrench(groups[0])
		}
		return replaceRegex(text, pattern: #"\s+"#) { _ in " " }.trimmingCharacters(in: .whitespacesAndNewlines)
	}

	private static func splitSentences(_ text: String) -> [String] {
		var parts = [String]()
		var cur = ""
		for ch in text {
			cur.append(ch)
			if ch == "." || ch == "!" || ch == "?" {
				let trimmed = cur.trimmingCharacters(in: .whitespacesAndNewlines)
				if !trimmed.isEmpty { parts.append(trimmed) }
				cur = ""
			}
		}
		let tail = cur.trimmingCharacters(in: .whitespacesAndNewlines)
		if !tail.isEmpty { parts.append(tail) }
		return parts
	}

	private static func frenchSentenceToIpa(_ sentence: String) -> String {
		guard let re = try? NSRegularExpression(pattern: #"[\p{L}']+|[.,!?;:]"#) else { return "" }
		let ns = sentence as NSString
		let matches = re.matches(in: sentence, range: NSRange(location: 0, length: ns.length))
		var out = ""
		var needSpace = false
		var hasPhonemes = false
		let punct: Set<Character> = [".", ",", "!", "?", ";", ":"]
		for m in matches {
			let part = ns.substring(with: m.range)
			if part.count == 1, let first = part.first, punct.contains(first) {
				out.append(part)
				needSpace = true
				continue
			}
			let subwords = part.split(separator: "'").map(String.init).filter { !$0.isEmpty }
			for (idx, sw) in subwords.enumerated() {
				let ipa = frenchWordToIpa(sw.lowercased(with: Locale(identifier: "fr_FR")))
				if ipa.isEmpty { continue }
				if needSpace && idx == 0 { out.append(" ") }
				out.append(ipa)
				hasPhonemes = true
				needSpace = true
			}
		}
		return hasPhonemes ? out.trimmingCharacters(in: .whitespacesAndNewlines) : ""
	}

	private static func frenchWordToIpa(_ word: String) -> String {
		if word.isEmpty { return "" }
		if let hit = frExceptions[word] { return hit }

		let s = word.replacingOccurrences(of: "œ", with: "oe").replacingOccurrences(of: "æ", with: "ae")
		let chars = Array(s)
		let n = chars.count
		var out = ""
		var i = 0

		let vowels: Set<Character> = Set("aeiouyàâäéèêëîïôöùûü")
		let frontVowels: Set<Character> = Set("eiyéèêëîï")
		func isVowel(_ c: Character?) -> Bool { c.map { vowels.contains($0) } ?? false }
		func isFrontVowel(_ c: Character?) -> Bool { c.map { frontVowels.contains($0) } ?? false }
		func next(_ offset: Int = 1) -> Character? { (i + offset < n) ? chars[i + offset] : nil }
		func prev() -> Character? { (i > 0) ? chars[i - 1] : nil }

		while i < n {
			let remaining = n - i
			let c = chars[i]

			if s.hasSuffix("tion") && i == n - 4 && prev() != "s" {
				out.append("sjɔ\(tilde)"); i += 4; continue
			}
			if s.hasSuffix("tions") && i == n - 5 && prev() != "s" {
				out.append("sjɔ\(tilde)"); i += 5; continue
			}
			if s.hasSuffix("ment") && i == n - 4 && n >= 6 {
				out.append("mɑ\(tilde)"); i += 4; continue
			}
			if s.hasSuffix("er") && i == n - 2 && n >= 4 && !s.hasSuffix("ier") && prev() != "m" && prev() != "f" && prev() != "h" {
				out.append("e"); i += 2; continue
			}
			if s.hasSuffix("ez") && i == n - 2 && n >= 3 {
				out.append("e"); i += 2; continue
			}

			if remaining >= 3 {
				let tri = String(chars[i..<(i + 3)])
				switch tri {
				case "eau":
					out.append("o"); i += 3; continue
				case "ain", "ein", "aim":
					if !isVowel(next(3)) && next(3) != "n" && next(3) != "m" {
						out.append("ɛ\(tilde)"); i += 3; continue
					}
				case "oin":
					if !isVowel(next(3)) && next(3) != "n" {
						out.append("wɛ\(tilde)"); i += 3; continue
					}
				case "ien":
					if !isVowel(next(3)) && next(3) != "n" {
						out.append("jɛ\(tilde)"); i += 3; continue
					}
				case "ill":
					if i > 0 && isVowel(prev()) {
						out.append("j"); i += 3; continue
					}
				case "tch":
					out.append("tʃ"); i += 3; continue
				case "oeu":
					let closed = (i + 3 == n) || next(3) == "s" || next(3) == "x"
					out.append(closed ? "ø" : "œ"); i += 3; continue
				default:
					break
				}
			}

			if remaining >= 2 {
				let di = String(chars[i..<(i + 2)])
				switch di {
				case "ch": out.append("ʃ"); i += 2; continue
				case "ph": out.append("f"); i += 2; continue
				case "gn": out.append("ɲ"); i += 2; continue
				case "qu": out.append("k"); i += 2; continue
				case "gu":
					if isFrontVowel(next(2)) { out.append("ɡ"); i += 2; continue }
				case "ou", "où", "oû":
					out.append(isVowel(next(2)) ? "w" : "u"); i += 2; continue
				case "oi": out.append("wa"); i += 2; continue
				case "ai", "aî", "ei": out.append("ɛ"); i += 2; continue
				case "au": out.append("o"); i += 2; continue
				case "eu", "eû":
					let closed = (i + 2 == n) || next(2) == "s" || next(2) == "x" || next(2) == "t" || next(2) == "z"
					out.append(closed ? "ø" : "œ"); i += 2; continue
				case "an", "am", "en", "em":
					if !isVowel(next(2)) && next(2) != "n" && next(2) != "m" {
						if di == "en" && i + 3 == n && next(2) == "t" && n >= 5 {
							i += 3; continue
						}
						out.append("ɑ\(tilde)"); i += 2; continue
					}
				case "in", "im", "yn", "ym":
					if !isVowel(next(2)) && next(2) != "n" && next(2) != "m" {
						out.append("ɛ\(tilde)"); i += 2; continue
					}
				case "on", "om":
					if !isVowel(next(2)) && next(2) != "n" && next(2) != "m" {
						out.append("ɔ\(tilde)"); i += 2; continue
					}
				case "un", "um":
					if !isVowel(next(2)) && next(2) != "n" && next(2) != "m" {
						out.append("œ\(tilde)"); i += 2; continue
					}
				case "ss": out.append("s"); i += 2; continue
				case "cc":
					out.append(isFrontVowel(next(2)) ? "ks" : "k"); i += 2; continue
				case "sc":
					if isFrontVowel(next(2)) { out.append("s"); i += 2; continue }
				case "ll", "tt", "pp", "bb", "dd", "ff", "mm", "nn", "rr":
					i += 1; continue
				default:
					break
				}
			}

			if i == n - 1 && n > 1 {
				if c == "e" || c == "s" || c == "t" || c == "d" || c == "p" || c == "x" || c == "z" {
					i += 1; continue
				}
			}
			if i == n - 2 && c == "e" && next() == "s" && n > 3 {
				i += 2; continue
			}

			switch c {
			case "a", "à", "â", "ä": out.append("a")
			case "b": out.append("b")
			case "c": out.append(isFrontVowel(next()) ? "s" : "k")
			case "ç": out.append("s")
			case "d": out.append("d")
			case "e":
				let nx = next()
				let nx2 = next(2)
				if let nx, !isVowel(nx), nx2 == nil || (!isVowel(nx2) && nx2 != "r" && nx2 != "l") {
					out.append("ɛ")
				} else {
					out.append("ə")
				}
			case "é": out.append("e")
			case "è", "ê", "ë": out.append("ɛ")
			case "f": out.append("f")
			case "g": out.append(isFrontVowel(next()) ? "ʒ" : "ɡ")
			case "h": break
			case "i", "î", "ï": out.append(isVowel(next()) && next() != "e" ? "j" : "i")
			case "j": out.append("ʒ")
			case "k": out.append("k")
			case "l": out.append("l")
			case "m": out.append("m")
			case "n": out.append("n")
			case "o":
				let closed = (i == n - 1) || next() == "s" || next() == "t" || next() == "z"
				out.append(closed ? "o" : "ɔ")
			case "ô": out.append("o")
			case "ö": out.append("ø")
			case "p": out.append("p")
			case "q": out.append("k")
			case "r": out.append("ʁ")
			case "s": out.append(isVowel(prev()) && isVowel(next()) ? "z" : "s")
			case "t": out.append("t")
			case "u", "ù", "û", "ü": out.append(next() == "i" ? "ɥ" : "y")
			case "v": out.append("v")
			case "w": out.append("w")
			case "x": out.append(i == 1 && prev() == "e" && isVowel(next()) ? "ɡz" : "ks")
			case "y": out.append(isVowel(next()) ? "j" : "i")
			case "z": out.append("z")
			default:
				let folded = String(c).folding(options: .diacriticInsensitive, locale: Locale(identifier: "fr_FR"))
				if let ch = folded.first, ch >= "a" && ch <= "z" { out.append(ch) }
			}
			i += 1
		}
		return out
	}

	private static func replaceRegex(
		_ input: String,
		pattern: String,
		caseInsensitive: Bool = false,
		transform: ([String]) -> String
	) -> String {
		let opts: NSRegularExpression.Options = caseInsensitive ? [.caseInsensitive] : []
		guard let re = try? NSRegularExpression(pattern: pattern, options: opts) else { return input }
		let ns = input as NSString
		let matches = re.matches(in: input, range: NSRange(location: 0, length: ns.length))
		if matches.isEmpty { return input }
		var result = input
		for m in matches.reversed() {
			var groups = [String]()
			for g in 0..<m.numberOfRanges {
				let r = m.range(at: g)
				groups.append(r.location != NSNotFound ? ns.substring(with: r) : "")
			}
			if let range = Range(m.range, in: result) {
				result.replaceSubrange(range, with: transform(groups))
			}
		}
		return result
	}

	private static func numberToFrench(_ raw: String) -> String {
		let parts = raw.split(whereSeparator: { $0 == "." || $0 == "," }).map(String.init)
		guard let whole = Int64(parts[0]) else { return raw }
		let head = intToFrench(whole)
		if parts.count < 2 || parts[1].isEmpty { return head }
		let fracStr = parts[1]
		if fracStr.first == "0" {
			let leadingZeros = fracStr.prefix(while: { $0 == "0" }).count
			let rest = String(fracStr.dropFirst(leadingZeros))
			let zeros = Array(repeating: "zéro", count: leadingZeros).joined(separator: " ")
			if rest.isEmpty { return "\(head) virgule \(zeros)" }
			guard let restVal = Int64(rest) else { return "\(head) virgule \(zeros)" }
			return "\(head) virgule \(zeros) \(intToFrench(restVal))"
		}
		guard let frac = Int64(fracStr) else { return head }
		return "\(head) virgule \(intToFrench(frac))"
	}

	private static func intToFrench(_ n: Int64) -> String {
		if n < 0 { return "moins \(intToFrench(-n))" }
		if n == 0 { return "zéro" }
		let units = [
			"", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf",
			"dix", "onze", "douze", "treize", "quatorze", "quinze", "seize", "dix-sept", "dix-huit", "dix-neuf",
		]
		let tens = ["", "dix", "vingt", "trente", "quarante", "cinquante", "soixante", "soixante", "quatre-vingt", "quatre-vingt"]
		func under100(_ v: Int) -> String {
			if v < 20 { return units[v] }
			if v < 70 {
				let t = v / 10
				let u = v % 10
				if u == 0 { return tens[t] }
				if u == 1 { return "\(tens[t]) et un" }
				return "\(tens[t]) \(units[u])"
			}
			if v < 80 {
				let u = v - 60
				return u == 11 ? "soixante et onze" : "soixante \(units[u])"
			}
			let u = v - 80
			return u == 0 ? "quatre-vingts" : "quatre-vingt \(units[u])"
		}
		func under1000(_ v: Int) -> String {
			let h = v / 100
			let rem = v % 100
			let hPart: String
			switch h {
			case 0: hPart = ""
			case 1: hPart = "cent"
			default: hPart = rem == 0 ? "\(units[h]) cents" : "\(units[h]) cent"
			}
			let rPart = rem == 0 ? "" : under100(rem)
			return [hPart, rPart].filter { !$0.isEmpty }.joined(separator: " ")
		}
		if n >= 1_000_000_000 {
			return String(n).map { ch in
				let idx = Int(ch.asciiValue ?? 48) - 48
				return (idx > 0 && idx < 10) ? units[idx] : "zéro"
			}.joined(separator: " ")
		}
		var parts = [String]()
		let millions = Int(n / 1_000_000)
		let thousands = Int((n % 1_000_000) / 1_000)
		let rest = Int(n % 1_000)
		if millions > 0 { parts.append(millions == 1 ? "un million" : "\(under1000(millions)) millions") }
		if thousands > 0 { parts.append(thousands == 1 ? "mille" : "\(under1000(thousands)) mille") }
		if rest > 0 { parts.append(under1000(rest)) }
		return parts.joined(separator: " ")
	}

	private static func numberToEnglish(_ raw: String) -> String {
		let parts = raw.split(separator: ".").map(String.init)
		guard let whole = Int64(parts[0]) else { return raw }
		let head = intToEnglish(whole)
		if parts.count < 2 { return head }
		let digits = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]
		let frac = parts[1].compactMap { ch -> String? in
			guard let ascii = ch.asciiValue else { return nil }
			let idx = Int(ascii) - 48
			return (idx >= 0 && idx < digits.count) ? digits[idx] : nil
		}.joined(separator: " ")
		return frac.isEmpty ? head : "\(head) point \(frac)"
	}

	private static func ordinalToEnglish(_ n: Int64) -> String {
		switch n {
		case 1: return "first"
		case 2: return "second"
		case 3: return "third"
		case 4: return "fourth"
		case 5: return "fifth"
		case 8: return "eighth"
		case 9: return "ninth"
		case 12: return "twelfth"
		default: return "\(intToEnglish(n))th"
		}
	}

	private static func intToEnglish(_ n: Int64) -> String {
		if n < 0 { return "minus \(intToEnglish(-n))" }
		if n == 0 { return "zero" }
		let units = [
			"", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine",
			"ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen",
		]
		let tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
		func under1000(_ v: Int) -> String {
			let h = v / 100
			let rem = v % 100
			let hPart = h > 0 ? "\(units[h]) hundred" : ""
			let rPart: String
			if rem == 0 { rPart = "" }
			else if rem < 20 { rPart = units[rem] }
			else if rem % 10 == 0 { rPart = tens[rem / 10] }
			else { rPart = "\(tens[rem / 10]) \(units[rem % 10])" }
			return [hPart, rPart].filter { !$0.isEmpty }.joined(separator: " ")
		}
		if n >= 1_000_000_000 {
			return String(n).map { ch in
				let idx = Int(ch.asciiValue ?? 48) - 48
				return (idx > 0 && idx < 10) ? units[idx] : "zero"
			}.joined(separator: " ")
		}
		var parts = [String]()
		let millions = Int(n / 1_000_000)
		let thousands = Int((n % 1_000_000) / 1_000)
		let rest = Int(n % 1_000)
		if millions > 0 { parts.append("\(under1000(millions)) million") }
		if thousands > 0 { parts.append("\(under1000(thousands)) thousand") }
		if rest > 0 { parts.append(under1000(rest)) }
		return parts.joined(separator: " ")
	}
}
