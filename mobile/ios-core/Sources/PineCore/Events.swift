// The daemon's live events: `followEvents` of desktop/electron/daemon.ts, as Events.kt on Android.
// The stream is read through a channel of the SSH session held for it, and handed on in small
// batches: a model that writes fast sends a hundred events a second, and each as a message of its
// own would keep the page busy.
import Foundation

/** What the reader of the event stream tells its caller. Called from a task of the core, never from the main thread. */
public protocol EventHandlers: AnyObject, Sendable {
	/** A few events at a time, each a JSON value as `JSONSerialization` gives it. */
	func batch(_ events: [Any])
	/** The stream was opened (true) or was lost (false). */
	func connection(_ up: Bool)
	/** After each loss, with how many in a row: true stops the reading (the caller does something else about it). */
	func lost(_ times: Int) -> Bool
}

extension EventHandlers {
	public func lost(_ times: Int) -> Bool { false }
}

/** A reading of the event stream, until it is stopped. */
public final class Following: @unchecked Sendable {
	private let lock = NSLock()
	private var stopped = false
	private var conn: Duplex?
	private var batch: [Any] = []
	private var timer: Task<Void, Never>?
	private var task: Task<Void, Never>?
	private var onStop: (@Sendable () -> Void)?

	init() {}

	init(onStop: @escaping @Sendable () -> Void) {
		self.onStop = onStop
	}

	/** Ends the reading: nothing more is handed on. */
	public func stop() {
		let (c, reader, flush, custom) = lock.withLock { () -> (Duplex?, Task<Void, Never>?, Task<Void, Never>?, (@Sendable () -> Void)?) in
			if stopped { return (nil, nil, nil, nil) }
			stopped = true
			batch = []
			defer { conn = nil; task = nil; timer = nil; onStop = nil }
			return (conn, task, timer, onStop)
		}
		custom?()
		flush?.cancel()
		c?.close()
		reader?.cancel()
	}

	var isStopped: Bool { lock.withLock { stopped } }

	fileprivate func start(_ daemon: Daemon, _ on: EventHandlers, retry: Duration, batch every: Duration) {
		let t = Task.detached { [self] in
			// Losses in a row: an opened stream starts the count again.
			var down = 0
			var lastEventId: String? = nil
			while !isStopped {
				do {
					let c = try await daemon.open()
					let go = lock.withLock {
						if !stopped { conn = c }
						return !stopped
					}
					if !go {
						c.close()
						return
					}
					defer {
						lock.withLock { conn = nil }
						c.close()
					}
					try await send(daemon, c, method: "GET", url: "/events/stream?topic=%23&ids=1", lastEventId: lastEventId)
					try await read(Reader(c), on, every, lastEventId: &lastEventId) { down = 0 }
				} catch {
					// on to the retry
				}
				if isStopped { return }
				on.connection(false)
				down += 1
				if on.lost(down) { return }
				do { try await Task.sleep(for: retry) } catch { return }
			}
		}
		lock.withLock { task = t }
	}

	private func read(_ reader: Reader, _ on: EventHandlers, _ every: Duration, lastEventId: inout String?, opened: () -> Void) async throws {
		let head = try await readHead(reader)
		if !(200...299).contains(head.status) { throw HTTPTrouble("HTTP \(head.status)") }
		let body = Body(head, reader)
		if isStopped { return }
		opened()
		on.connection(true)
		var pending: [UInt8] = []
		let maxFrameBytes = 16 * 1024 * 1024
		while let bytes = try await body.next() {
			if pending.count + bytes.count > maxFrameBytes { throw HTTPTrouble("event frame too large") }
			// Scan only new bytes. An empty line can straddle reads, and one read can hold many frames.
			let scanned = pending.count
			if pending.isEmpty { pending = bytes } else { pending.append(contentsOf: bytes) }
			var start = 0
			for i in scanned..<pending.count where i > start && pending[i] == 10 && pending[i - 1] == 10 {
				let frame = pending[start..<(i - 1)]
				start = i + 1
				guard let text = String(bytes: frame, encoding: .utf8) else { continue }
				var dataLine: Substring? = nil
				for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
					if line.hasPrefix("id: ") {
						let id = line.dropFirst(4).trimmingCharacters(in: .whitespaces)
						if !id.isEmpty, id.allSatisfy({ $0 >= "0" && $0 <= "9" }) { lastEventId = id }
					} else if line.hasPrefix("data: ") {
						dataLine = line.dropFirst(6)
					}
				}
				guard let payload = dataLine, let raw = payload.data(using: .utf8), let value = try? JSONSerialization.jsonObject(with: raw, options: [.fragmentsAllowed]) else { continue }
				add(value, on, every)
			}
			if start > 0 { pending = Array(pending[start...]) }
		}
	}

	private func add(_ event: Any, _ on: EventHandlers, _ every: Duration) {
		lock.withLock {
			if stopped { return }
			batch.append(event)
			guard timer == nil else { return }
			timer = Task.detached { [self] in
				do { try await Task.sleep(for: every) } catch { return }
				let events = lock.withLock {
					defer { batch = []; timer = nil }
					return batch
				}
				if !events.isEmpty { on.batch(events) }
			}
		}
	}
}

/**
 * The daemon's live events (`GET /events/stream?topic=%23`), read until stopped and handed on in
 * batches of what came within `batch`. A lost stream is opened again `retry` later.
 */
@discardableResult
public func followEvents(_ daemon: Daemon, _ on: EventHandlers, retry: Duration = .seconds(1), batch: Duration = .milliseconds(24)) -> Following {
	if let remote = daemon as? RemoteService, let native = remote.native {
		return native.follow(on, onDead: { _ = on.lost(1) })
	}
	let following = Following()
	following.start(daemon, on, retry: retry, batch: batch)
	return following
}
