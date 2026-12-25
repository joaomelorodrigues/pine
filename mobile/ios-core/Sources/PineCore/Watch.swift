// What the watch may ask of the phone. The watch holds no key and no token and never names an
// address of the control API: it asks one of the few things below, and the phone makes the calls and
// answers in short, plain text. Watch.kt is the same for Wear OS; both replay
// mobile/cases/watch.json.
import Foundation

/** The most characters of one text the watch is sent, and of all the messages of a chat together. */
private let TEXT = 2_000
private let CHAT = 16_000
/** The longest message or answer the watch may send. */
private let SAID = 4_000
/** The largest logo sent, as its `data:` URL: the Apple Watch takes 64 KB a message (Wear OS 100, Watch.kt). */
private let LOGO = 60_000
private let CHATS = 20
private let MESSAGES = 12
private let OUTSIDE = "~u"
private let UNKNOWN = "The phone does not know this request. Update Pine on both."
private let SETTLED = "This was answered already."

private struct Refused: Error {
	let message: String
	init(_ message: String) { self.message = message }
}

public struct WatchDesk: Sendable {
	public typealias Call = @Sendable (_ method: String, _ url: String, _ body: [String: Any]?) async -> CallResult
	private let fresh: @Sendable () -> String
	private let call: Call

	/** `fresh` names a new chat. */
	public init(fresh: @escaping @Sendable () -> String = { "watch-\(UUID().uuidString.lowercased().prefix(8))" }, call: @escaping Call) {
		self.fresh = fresh
		self.call = call
	}

	public static func refusal(_ message: String) -> [String: Any] { ["ok": false, "error": message] }

	/** Answers one request of the watch: `{ok: true, ...}`, or `{ok: false, error}` in words for the owner. */
	public func answer(_ ask: [String: Any]) async -> [String: Any] {
		do {
			var out: [String: Any]
			switch ask["op"] as? String {
			case "home": out = try await home()
			case "brand": out = try await brand()
			case "chats": out = try await chats(word(ask, "agent"))
			case "chat": out = try await chat(word(ask, "agent"), ask["session"] == nil ? nil : session(ask))
			case "send": out = try await send(word(ask, "agent"), ask["session"] == nil ? nil : session(ask), said(ask, "text"))
			case "decide":
				guard let allow = truth(ask["allow"]) else { throw Refused(UNKNOWN) }
				out = try await decide(word(ask, "id"), allow)
			case "answer":
				guard let id = whole(ask["id"]) else { throw Refused(UNKNOWN) }
				out = try await reply(id, said(ask, "text"))
			default: throw Refused(UNKNOWN)
			}
			out["ok"] = true
			return out
		} catch {
			return Self.refusal((error as? Refused)?.message ?? "Pine did not answer.")
		}
	}

	private func home() async throws -> [String: Any] {
		async let sidebar = call("GET", "/ui/sidebar", nil)
		async let all = call("GET", "/agents", nil)
		async let running = call("GET", "/tasks?status=running&limit=100", nil)
		async let open = call("GET", "/approvals", nil)
		async let asked = call("GET", "/questions?status=open&limit=20", nil)
		let order = ((try done(await sidebar) as? [String: Any])?["agentOrder"] as? [Any] ?? []).map { $0 as? String }
		let listed = objects(try done(await all))
		var names: [String: String] = [:]
		for a in listed { if let id = text(a, "id"), let name = text(a, "name") { names[id] = name } }
		let busy = Set(objects(try done(await running)).compactMap { text($0, "agent") })
		// The main agent first, then in the owner's order, as the app lists them.
		func rank(_ a: [String: Any]) -> Int { truth(a["main"]) == true ? -1 : order.firstIndex(of: text(a, "id")) ?? Int.max }
		let ranked = listed.enumerated().sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }
		let agents = ranked.compactMap { _, a -> [String: Any]? in
			guard let id = text(a, "id") else { return nil }
			var out: [String: Any] = ["id": id, "busy": busy.contains(id), "face": faceOf(id, main: truth(a["main"]) ?? false, shape: text(a, "shape"))]
			if let color = text(a, "color") { out["color"] = color }
			if let name = names[id] { out["name"] = name }
			return out
		}
		let approvals = objects(try done(await open)).compactMap(approval)
		let questions = objects(try done(await asked)).compactMap(question)
		return ["agents": agents, "asks": (approvals + questions).map { ask in
			guard let agent = ask["agent"] as? String, let name = names[agent] else { return ask }
			return ask.merging(["name": name]) { $1 }
		}]
	}

	/** What the owner calls the app and its logo (Settings > General > Appearance > Branding). */
	private func brand() async throws -> [String: Any] {
		let brand = (try await get("/ui/brand") as? [String: Any])?["brand"] as? [String: Any] ?? [:]
		let logo = text(brand, "logo").flatMap { $0.utf8.count <= LOGO ? $0 : nil }
		var out: [String: Any] = ["name": text(brand, "name") ?? "Pine", "bare": logo != nil && text(brand, "show") == "logo"]
		if let logo { out["logo"] = logo }
		return out
	}

	private func approval(_ a: [String: Any]) -> [String: Any]? {
		guard let id = text(a, "id") else { return nil }
		let details = a["details"] as? [String: Any] ?? [:]
		var out: [String: Any] = [
			"kind": "approval",
			"id": id,
			"agent": text(a, "agent") ?? "",
			"text": clip(text(details, "headline") ?? text(a, "summary") ?? ""),
			"why": clip(text(a, "why") ?? ""),
			"critical": truth(a["critical"]) ?? false,
			"phone": onPhone(a),
		]
		for key in ["said", "does", "code"] { if let value = text(details, key) { out[key] = clip(value) } }
		return out
	}

	/** Whether a yes to it is for the phone alone: it needs something typed in, or is longer than the watch shows. */
	private func onPhone(_ a: [String: Any]) -> Bool {
		let details = a["details"] as? [String: Any] ?? [:]
		let shown = [text(details, "headline") ?? text(a, "summary"), text(details, "code"), text(details, "said"), text(details, "does"), text(a, "why")]
		return !(a["inputs"] as? [Any] ?? []).isEmpty || !(a["choices"] as? [Any] ?? []).isEmpty || shown.contains { ($0?.unicodeScalars.count ?? 0) > TEXT }
	}

	private func question(_ q: [String: Any]) -> [String: Any]? {
		guard let id = whole(q["id"]) else { return nil }
		return [
			"kind": "question",
			"id": id,
			"agent": text(q, "agent") ?? "",
			"text": clip(plainText(text(q, "question") ?? "")),
			"options": objects(q["options"]).compactMap { text($0, "label") },
			"many": truth(q["multiSelect"]) ?? false,
		]
	}

	/** An agent's chats, the newest first: never one of outsiders, or put away. */
	private func chatsOf(_ agent: String) async throws -> [[String: Any]] {
		let all = objects(try await get("/agents/\(part(agent))/sessions")).filter { c in
			guard let session = text(c, "session") else { return false }
			return !session.hasSuffix(OUTSIDE) && c["archived"] == nil
		}
		func last(_ c: [String: Any]) -> Int { whole(c["last"]) ?? 0 }
		return all.enumerated().sorted { (last($0.element), $1.offset) > (last($1.element), $0.offset) }.map(\.element)
	}

	private func titleOf(_ chat: [String: Any]?) -> String { clip(chat.flatMap { text($0, "name") ?? text($0, "topic") } ?? "", 80) }

	private func chats(_ agent: String) async throws -> [String: Any] {
		["chats": try await chatsOf(agent).prefix(CHATS).map { c -> [String: Any] in
			["session": text(c, "session")!, "title": titleOf(c), "busy": truth(c["working"]) ?? false]
		}]
	}

	/** A chat's latest messages: the one named, else the agent's latest, else (`session` left out) none yet. */
	private func chat(_ agent: String, _ named: String?) async throws -> [String: Any] {
		let chats = try await chatsOf(agent)
		let at = named == nil ? chats.first : chats.first { text($0, "session") == named }
		guard let session = named ?? at.flatMap({ text($0, "session") }) else { return ["title": "", "busy": false, "messages": [Any]()] }
		// The newest first, as the daemon lists them: what no longer fits is the oldest.
		var left = CHAT
		var busy = false
		var out: [[String: Any]] = []
		func add(_ task: Int, _ who: String, _ text: String?) {
			let shown = clip(plainText(text ?? ""))
			if shown.isEmpty || shown == "NO_REPLY" || left <= 0 { return }
			left -= shown.unicodeScalars.count
			out.append(["id": "\(task)-\(who)", "who": who, "text": shown])
		}
		for t in objects(try await get("/tasks?agent=\(part(agent))&session=\(part(session))&limit=\(MESSAGES)")) {
			let id = whole(t["id"]) ?? 0
			switch text(t, "status") {
			// A message that went into work under way has no answer of its own.
			case "done": if (t["meta"] as? [String: Any])?["steered"] == nil { add(id, "agent", text(t, "result")) }
			case "failed": add(id, "error", text(t, "error"))
			case "pending", "running": busy = true
			default: break
			}
			if text(t, "kind") == "prompt" { add(id, "you", text(t["meta"] as? [String: Any] ?? [:], "body") ?? text(t, "prompt")) }
		}
		return ["session": session, "title": titleOf(at), "busy": busy, "messages": Array(out.reversed())]
	}

	private func send(_ agent: String, _ session: String?, _ words: String) async throws -> [String: Any] {
		let to = session ?? fresh()
		_ = try await post("/agents/\(part(agent))/prompt", ["prompt": words, "session": to, "wait": false, "whenBusy": "steer"])
		return ["session": to]
	}

	/** One yes or no, never "always": a standing permission is given where all of it can be read. */
	private func decide(_ id: String, _ allow: Bool) async throws -> [String: Any] {
		if allow {
			guard let asked = objects(try await get("/approvals")).first(where: { text($0, "id") == id }) else { throw Refused(SETTLED) }
			if onPhone(asked) { throw Refused("Answer this one on your phone or computer.") }
		}
		let r = try await post("/approvals/\(part(id))", ["allow": allow, "always": false]) as? [String: Any]
		guard truth(r?["decided"]) == true else { throw Refused(SETTLED) }
		return [:]
	}

	private func reply(_ id: Int, _ words: String) async throws -> [String: Any] {
		let r = try await post("/questions/\(id)/answer", ["answer": words]) as? [String: Any]
		guard truth(r?["decided"]) == true else { throw Refused(SETTLED) }
		return [:]
	}

	private func get(_ url: String) async throws -> Any { try done(await call("GET", url, nil)) }
	private func post(_ url: String, _ body: [String: Any]) async throws -> Any { try done(await call("POST", url, body)) }

	private func done(_ r: CallResult) throws -> Any {
		if r.ok { return r.data }
		throw Refused(text(r.data as? [String: Any] ?? [:], "error").map { clip($0, 300) } ?? "Pine did not answer.")
	}

	/** A conversation's name: never one that holds what others wrote (`~u`). */
	private func session(_ ask: [String: Any]) throws -> String {
		let name = try word(ask, "session")
		if name.hasSuffix(OUTSIDE) { throw Refused(UNKNOWN) }
		return name
	}

	private func word(_ ask: [String: Any], _ key: String) throws -> String {
		guard let value = text(ask, key), value.unicodeScalars.count <= 200 else { throw Refused(UNKNOWN) }
		return value
	}

	private func said(_ ask: [String: Any], _ key: String) throws -> String {
		let words = (text(ask, key) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
		if words.isEmpty { throw Refused("There is nothing to send.") }
		if words.unicodeScalars.count > SAID { throw Refused("That is too long to send from the watch.") }
		return words
	}
}

private func objects(_ list: Any?) -> [[String: Any]] { (list as? [Any])?.compactMap { $0 as? [String: Any] } ?? [] }

private func text(_ from: [String: Any], _ key: String) -> String? { (from[key] as? String).flatMap { $0.isEmpty ? nil : $0 } }

/** JSON's true and false only: `as? Bool` would take the numbers 1 and 0 too. */
private func truth(_ value: Any?) -> Bool? {
	guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
	return n.boolValue
}

private func whole(_ value: Any?) -> Int? {
	guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
	return n.intValue
}

/** One part of a path or a query, with every character that is not a letter, a digit, `-`, `.` or `_` written as `%XX`. */
private func part(_ text: String) -> String {
	let plain = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._")
	return text.addingPercentEncoding(withAllowedCharacters: plain) ?? ""
}

private let FACES = ["pine", "acorn", "mushroom", "leaf", "owl", "sprout", "log", "stone", "mountain", "cabin"]

/** The shape of an agent's avatar: `faceOf` of desktop/src/components/agent-face.tsx. */
private func faceOf(_ id: String, main: Bool, shape: String?) -> String {
	if let shape, FACES.contains(shape) { return shape }
	if main { return FACES[0] }
	let n = id.unicodeScalars.reduce(UInt32(0)) { $0 &* 31 &+ $1.value }
	return FACES[1 + Int(n % UInt32(FACES.count - 1))]
}

private func clip(_ text: String, _ max: Int = TEXT) -> String {
	if text.unicodeScalars.count <= max { return text }
	var cut = String(String.UnicodeScalarView(text.unicodeScalars.prefix(max)))
	while cut.last?.isWhitespace == true { cut.removeLast() }
	return cut + "…"
}

private let MARKS: [(String, String)] = [
	("(?m)^[ \\t]*```[^\\n]*\\n?", ""),
	("!?\\[([^\\]\\n]*)\\]\\([^)\\n]*\\)", "$1"),
	("(?m)^#{1,6}[ \\t]+", ""),
	("\\*\\*([^*\\n]+)\\*\\*", "$1"),
	("`([^`\\n]+)`", "$1"),
	("(?m)^[ \\t]*[-*][ \\t]+", "• "),
	("\\n{3,}", "\n\n"),
]

/** A row of a table as its cells in a line, none for the rule under its head; any other line as it is. */
private func row(_ line: String) -> String? {
	let t = line.trimmingCharacters(in: .whitespaces)
	if t.count < 3 || !t.hasPrefix("|") || !t.hasSuffix("|") { return line }
	if t.allSatisfy({ "|-: ".contains($0) }) { return nil }
	return t.split(separator: "|").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: " · ")
}

/** Markdown as plain text: a watch has no room for its marks. */
func plainText(_ text: String) -> String {
	MARKS.reduce(text.components(separatedBy: "\n").compactMap(row).joined(separator: "\n")) { $0.replacingOccurrences(of: $1.0, with: $1.1, options: .regularExpression) }.trimmingCharacters(in: .whitespacesAndNewlines)
}
