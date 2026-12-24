// The way to pine: a request to Pine on the iPhone over WatchConnectivity, answered by its
// WatchLink.swift. The watch keeps nothing and knows no key, token or address.
import Foundation
import WatchConnectivity

/** What went wrong, in words for the owner. */
struct Trouble: LocalizedError {
	let message: String
	init(_ message: String) { self.message = message }
	var errorDescription: String? { message }
}

struct Agent: Decodable, Identifiable, Hashable {
	let id: String
	let color: String?
	let busy: Bool
}

struct Ask: Decodable, Hashable {
	/** The id as the phone gave it: an approval's is text, a question's a number. */
	enum Id: Decodable, Hashable {
		case text(String), number(Int)
		init(from decoder: Decoder) throws {
			let value = try decoder.singleValueContainer()
			if let n = try? value.decode(Int.self) { self = .number(n) } else { self = .text(try value.decode(String.self)) }
		}
		var plain: Any {
			switch self {
			case let .text(t): t
			case let .number(n): n
			}
		}
	}
	let kind: String
	let id: Id
	let agent: String
	let text: String
	let said: String?
	let does: String?
	let code: String?
	let why: String?
	let critical: Bool?
	let phone: Bool?
	let options: [String]?
	let many: Bool?
	var approval: Bool { kind == "approval" }
}

struct Home: Decodable {
	let computer: String?
	let agents: [Agent]
	let asks: [Ask]
}

struct Chat: Decodable, Identifiable, Hashable {
	let session: String
	let title: String
	let last: Double
	let busy: Bool
	var id: String { session }
}
struct Chats: Decodable { let chats: [Chat] }

struct Message: Decodable, Identifiable, Hashable {
	let id: String
	let who: String
	let text: String
}
struct Talk: Decodable {
	let busy: Bool
	let messages: [Message]
}
struct Sent: Decodable { let session: String }
struct Done: Decodable {}

/** Asks the phone, and gives its answer; throws a `Trouble` when there is none. */
@MainActor
protocol Pine {
	func ask<T: Decodable>(_ op: String, _ fields: [String: Any]) async throws -> T
}

extension Pine {
	func ask<T: Decodable>(_ op: String) async throws -> T { try await ask(op, [:]) }

	/** What the phone answered, as `T`; its refusal as a `Trouble`. */
	func read<T: Decodable>(_ data: Data) throws -> T {
		struct Head: Decodable { let ok: Bool; let error: String? }
		guard let head = try? JSONDecoder().decode(Head.self, from: data) else { throw Trouble("Your iPhone did not answer.") }
		if !head.ok { throw Trouble(head.error ?? "Your iPhone did not answer.") }
		guard let value = try? JSONDecoder().decode(T.self, from: data) else { throw Trouble("Update Pine on your iPhone.") }
		return value
	}
}

@MainActor
final class Phone: NSObject, Pine {
	private let session = WCSession.default
	private var waiting: [CheckedContinuation<Void, Never>] = []

	override init() {
		super.init()
		session.delegate = self
		session.activate()
	}

	func ask<T: Decodable>(_ op: String, _ fields: [String: Any]) async throws -> T {
		await ready()
		if !session.isCompanionAppInstalled { throw Trouble("Install Pine on your iPhone.") }
		if !session.isReachable { throw Trouble("Your iPhone is not connected.") }
		let request = try JSONSerialization.data(withJSONObject: fields.merging(["op": op]) { $1 })
		let session = session
		let answer: Data = try await withCheckedThrowingContinuation { done in
			session.sendMessageData(request, replyHandler: { done.resume(returning: $0) }, errorHandler: { _ in done.resume(throwing: Trouble("Your iPhone did not answer.")) })
		}
		return try read(answer)
	}

	/** The session is up a moment after the app starts. */
	private func ready() async {
		if session.activationState == .activated { return }
		await withCheckedContinuation { waiting.append($0) }
	}

	fileprivate func activated() {
		waiting.forEach { $0.resume() }
		waiting = []
	}
}

extension Phone: WCSessionDelegate {
	nonisolated func session(_: WCSession, activationDidCompleteWith _: WCSessionActivationState, error _: Error?) {
		Task { @MainActor in self.activated() }
	}
}
