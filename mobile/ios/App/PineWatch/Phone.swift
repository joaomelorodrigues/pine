// The way to pine: a request to Pine on the iPhone over WatchConnectivity, answered by its
// WatchLink.swift. The watch keeps nothing and knows no key, token or address.
import Foundation
import UIKit
import WatchConnectivity

/** What went wrong, in words for the owner. */
struct Trouble: LocalizedError {
	let message: String
	init(_ message: String) { self.message = message }
	var errorDescription: String? { message }
}

/** What the owner calls the app; `bare`: the logo alone says it. */
struct Brand: Decodable {
	var name = "Pine"
	var bare = false
	/** A small picture, as a `data:` URL. */
	var logo: String?

	var picture: UIImage? { (logo?.split(separator: ",").last).flatMap { Data(base64Encoded: String($0)) }.flatMap(UIImage.init) }
}

struct Agent: Decodable, Identifiable, Hashable {
	let id: String
	/** What the owner calls it, where that is not its id; the phone is asked by `id`. */
	let name: String?
	let face: String
	let color: String?
	let busy: Bool
	var called: String { name ?? id }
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
	let name: String?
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
	/** The agent that asks, as the owner calls it. */
	var called: String { name ?? agent }
}

struct Home: Decodable {
	let agents: [Agent]
	let asks: [Ask]
}

struct Message: Decodable, Identifiable, Hashable {
	let id: String
	let who: String
	let text: String
}
struct Chat: Decodable, Identifiable {
	let session: String
	let title: String
	let busy: Bool
	var id: String { session }
}
struct Chats: Decodable { let chats: [Chat] }

/** A chat; one without a `session` is not begun yet. */
struct Talk: Decodable {
	let session: String?
	let title: String
	let busy: Bool
	let messages: [Message]
}
struct Sent: Decodable { let session: String }
struct Done: Decodable {}

/** Whether the phone could do it, and why not. */
private struct Head: Decodable {
	let ok: Bool
	let error: String?
}

/** Asks the phone, and gives its answer; throws a `Trouble` when there is none. */
@MainActor
protocol Pine {
	func ask<T: Decodable>(_ op: String, _ fields: [String: Any]) async throws -> T
}

extension Pine {
	func ask<T: Decodable>(_ op: String) async throws -> T { try await ask(op, [:]) }

	/** What the phone answered, as `T`; its refusal as a `Trouble`. */
	func read<T: Decodable>(_ data: Data) throws -> T {
		guard let head = try? JSONDecoder().decode(Head.self, from: data) else { throw Trouble("Your iPhone did not answer.") }
		if !head.ok { throw Trouble(head.error ?? "Your iPhone did not answer.") }
		guard let value = try? JSONDecoder().decode(T.self, from: data) else { throw Trouble("Update Pine on your iPhone.") }
		return value
	}
}

@MainActor
final class Phone: NSObject, Pine {
	private let session = WCSession.default

	override init() {
		super.init()
		session.delegate = self
		session.activate()
	}

	func ask<T: Decodable>(_ op: String, _ fields: [String: Any]) async throws -> T {
		// The session is up a moment after the app starts.
		for _ in 0..<50 where session.activationState != .activated { try await Task.sleep(for: .milliseconds(100)) }
		if session.activationState != .activated { throw Trouble("Your iPhone is not connected.") }
		if !session.isCompanionAppInstalled { throw Trouble("Install Pine on your iPhone.") }
		if !session.isReachable { throw Trouble("Your iPhone is not connected.") }
		let request = try JSONSerialization.data(withJSONObject: fields.merging(["op": op]) { $1 })
		let session = session
		let answer: Data = try await withCheckedThrowingContinuation { waiting in
			let once = Once(waiting)
			session.sendMessageData(request, replyHandler: { once.end(.success($0)) }, errorHandler: { _ in once.end(.failure(Trouble("Your iPhone did not answer."))) })
			Task {
				try? await Task.sleep(for: .seconds(30))
				once.end(.failure(Trouble("Your iPhone did not answer in time.")))
			}
		}
		return try read(answer)
	}
}

/** An answer that is waited for: the first end counts, any later one does nothing. */
private final class Once: @unchecked Sendable {
	private let lock = NSLock()
	private var waiting: CheckedContinuation<Data, Error>?

	init(_ waiting: CheckedContinuation<Data, Error>) { self.waiting = waiting }

	func end(_ result: Result<Data, Error>) {
		lock.withLock {
			waiting?.resume(with: result)
			waiting = nil
		}
	}
}

extension Phone: WCSessionDelegate {
	nonisolated func session(_: WCSession, activationDidCompleteWith _: WCSessionActivationState, error _: Error?) {}
}
