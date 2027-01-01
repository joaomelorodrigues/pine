// Native two-channel WebRTC access client (`pine-access-v2`, ADR 0014).
// Runs directly over `pine-control` (auth, heartbeat, RPC headers/small replies, event push) and
// `pine-bulk` (large API payloads, uploads, media, downloads) with zero SSH framing on WebRTC and
// zero daemon bearer token on the wire.
import Crypto
import Foundation

private let NATIVE_VERSION = 2
private let MAX_CONTROL_FRAME = 256 * 1024
private let INLINE_LIMIT = 48 * 1024
private let BULK_HEADER_BYTES = 5
private let BULK_CHUNK_MAX = 1024
private let BULK_DATA: UInt8 = 0
private let BULK_END: UInt8 = 1
private let BULK_ERROR: UInt8 = 2
private let BULK_INITIAL_CREDIT = 32 * 1024
private let BULK_ACK_STEP = 16 * 1024
private let PING_INTERVAL: Duration = .seconds(5)
private let PING_TIMEOUT: Duration = .seconds(5)
private let PING_MAX_MISSES = 3
private let MAX_API_BYTES = 64 * 1024 * 1024

/** Parses a 51-byte RFC 8709 `ssh-ed25519` public key blob into its 32-byte raw public key. */
func parseEd25519Blob(_ blob: Data) -> Data? {
	guard blob.count == 51 else { return nil }
	let bytes = [UInt8](blob)
	let algoLen = (Int(bytes[0]) << 24) | (Int(bytes[1]) << 16) | (Int(bytes[2]) << 8) | Int(bytes[3])
	guard algoLen == 11, String(bytes: bytes[4..<15], encoding: .isoLatin1) == "ssh-ed25519" else { return nil }
	let keyLen = (Int(bytes[15]) << 24) | (Int(bytes[16]) << 16) | (Int(bytes[17]) << 8) | Int(bytes[18])
	guard keyLen == 32 else { return nil }
	return Data(bytes[19..<51])
}

/** Verifies a 64-byte raw Ed25519 signature against a 51-byte `ssh-ed25519` public key blob. */
func verifyEd25519Blob(_ blob: Data, data: Data, sig: Data) -> Bool {
	guard let raw = parseEd25519Blob(blob), sig.count == 64 else { return false }
	guard let pub = try? Curve25519.Signing.PublicKey(rawRepresentation: raw) else { return false }
	return pub.isValidSignature(sig, for: data)
}

/** SHA-256 base64url (no padding) of an OpenSSH public key blob (matches `AccessStore.keyId`). */
func blobKeyId(_ blob: Data) -> String {
	base64UrlEncode(Data(SHA256.hash(data: blob)))
}

private func base64UrlDecode(_ text: String) -> Data? {
	guard !text.isEmpty else { return nil }
	var s = text
		.replacingOccurrences(of: "-", with: "+")
		.replacingOccurrences(of: "_", with: "/")
	let rem = s.count % 4
	if rem == 1 { return nil }
	if rem > 0 { s += String(repeating: "=", count: 4 - rem) }
	return Data(base64Encoded: s)
}

private func randomNonce() -> String {
	let key = SymmetricKey(size: .bits256)
	return key.withUnsafeBytes { base64UrlEncode(Data($0)) }
}

/** Pairing mode carried in a native `pair` frame (`code` from QR/link, or `nearby` from Bonjour). */
enum NativePairMode: String, Sendable {
	case code
	case nearby
}

/** Result of one native `pine-access-v2` pairing attempt over `pine-control`. */
enum NativePairResult: Equatable, Sendable {
	case allowed(name: String)
	case refused
	case expired
	case notLetIn
	case impostor
	case nearbyService
	case closed(beforeHello: Bool)
	case cancelled
	case failed(message: String)
}

private func clientTranscript(machineId: String, clientId: String, clientNonce: String, hostNonce: String) -> Data {
	Data("pine-access-v2\nclient\n\(machineId)\n\(clientId)\n\(clientNonce)\n\(hostNonce)".utf8)
}

private func hostTranscript(machineId: String, clientId: String, hostNonce: String, clientNonce: String) -> Data {
	Data("pine-access-v2\nhost\n\(machineId)\n\(clientId)\n\(hostNonce)\n\(clientNonce)".utf8)
}

private func pairTranscript(machineId: String, clientId: String, mode: NativePairMode, secret: String, clientNonce: String, hostNonce: String) -> Data {
	Data("pine-access-v2\npair\n\(machineId)\n\(clientId)\n\(mode.rawValue)\n\(secret)\n\(clientNonce)\n\(hostNonce)".utf8)
}

private func hostPairTranscript(machineId: String, clientId: String, hostNonce: String, clientNonce: String) -> Data {
	Data("pine-access-v2\npair-host\n\(machineId)\n\(clientId)\n\(hostNonce)\n\(clientNonce)".utf8)
}

private func encodeControlFrame(_ msg: [String: Any]) throws -> [UInt8] {
	let payload = try JSONSerialization.data(withJSONObject: msg, options: [.withoutEscapingSlashes])
	guard !payload.isEmpty, payload.count <= MAX_CONTROL_FRAME else {
		throw HTTPTrouble("Control frame out of bounds (\(payload.count) bytes)")
	}
	let n = UInt32(payload.count)
	var out = [UInt8]()
	out.reserveCapacity(4 + payload.count)
	out.append(UInt8((n >> 24) & 0xff))
	out.append(UInt8((n >> 16) & 0xff))
	out.append(UInt8((n >> 8) & 0xff))
	out.append(UInt8(n & 0xff))
	out.append(contentsOf: payload)
	return out
}

private func encodeBulkFrame(streamId: Int, flags: UInt8, payload: ArraySlice<UInt8>) -> [UInt8] {
	let s = UInt32(truncatingIfNeeded: streamId)
	var out = [UInt8]()
	out.reserveCapacity(BULK_HEADER_BYTES + payload.count)
	out.append(UInt8((s >> 24) & 0xff))
	out.append(UInt8((s >> 16) & 0xff))
	out.append(UInt8((s >> 8) & 0xff))
	out.append(UInt8(s & 0xff))
	out.append(flags)
	out.append(contentsOf: payload)
	return out
}

private func decodeBulkFrame(_ frame: [UInt8]) -> (streamId: Int, flags: UInt8, payload: [UInt8])? {
	guard frame.count >= BULK_HEADER_BYTES else { return nil }
	let id = (Int(frame[0]) << 24) | (Int(frame[1]) << 16) | (Int(frame[2]) << 8) | Int(frame[3])
	let flags = frame[4]
	let payload = frame.count > BULK_HEADER_BYTES ? Array(frame[BULK_HEADER_BYTES...]) : []
	return (id, flags, payload)
}

private func jsonInt(_ value: Any?) -> Int? {
	guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
	return n.intValue
}

private func jsonInt64(_ value: Any?) -> Int64? {
	guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
	return n.int64Value
}

private func parseHeaders(_ obj: Any?) -> [String: String] {
	guard let dict = obj as? [String: Any] else { return [:] }
	var out: [String: String] = [:]
	for (k, v) in dict {
		if let s = v as? String { out[k.lowercased()] = s }
	}
	return out
}

private struct HostHello {
	let hostBlob: Data
	let hostNonce: String
	let keyId: String
}

private func parseHostHello(_ hello: [String: Any]) -> HostHello? {
	guard hello["t"] as? String == "hello",
	      jsonInt(hello["v"]) == NATIVE_VERSION,
	      let hostKeyB64 = hello["key"] as? String, !hostKeyB64.isEmpty,
	      let hostNonce = hello["nonce"] as? String, !hostNonce.isEmpty,
	      let hostBlob = Data(base64Encoded: hostKeyB64),
	      parseEd25519Blob(hostBlob) != nil else {
		return nil
	}
	return HostHello(hostBlob: hostBlob, hostNonce: hostNonce, keyId: blobKeyId(hostBlob))
}

/** Incremental `[u32be length][utf8 json]` frame reader over `pine-control`. */
private final class ControlFrameReader: @unchecked Sendable {
	private var iterator: AsyncStream<[UInt8]>.AsyncIterator
	private var buffer: [UInt8] = []
	private var at = 0

	init(_ stream: AsyncStream<[UInt8]>) {
		self.iterator = stream.makeAsyncIterator()
	}

	func next() async throws -> [String: Any]? {
		while true {
			let avail = buffer.count - at
			if avail >= 4 {
				let len = (Int(buffer[at]) << 24)
					| (Int(buffer[at + 1]) << 16)
					| (Int(buffer[at + 2]) << 8)
					| Int(buffer[at + 3])
				if len <= 0 || len > MAX_CONTROL_FRAME {
					throw HTTPTrouble("Invalid control frame length: \(len)")
				}
				if avail >= 4 + len {
					let start = at + 4
					let end = start + len
					let data = Data(buffer[start..<end])
					at = end
					if at == buffer.count {
						buffer.removeAll(keepingCapacity: true)
						at = 0
					} else if at > 64 * 1024 {
						buffer.removeFirst(at)
						at = 0
					}
					guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
						throw HTTPTrouble("Control frame must be a JSON object")
					}
					return obj
				}
			}
			guard let chunk = await iterator.next() else {
				if at == buffer.count { return nil }
				throw HTTPTrouble("Truncated control frame")
			}
			if chunk.isEmpty { continue }
			if at == buffer.count {
				buffer = chunk
				at = 0
			} else {
				if at > 0 {
					buffer.removeFirst(at)
					at = 0
				}
				buffer.append(contentsOf: chunk)
			}
		}
	}
}

/** Exactly-once async promise supporting timeout and Task cancellation. */
private final class OneShot<T: Sendable>: @unchecked Sendable {
	private let lock = NSLock()
	private var result: Result<T, Error>?
	private var waiter: CheckedContinuation<T, Error>?

	func complete(_ value: T) { settle(.success(value)) }
	func fail(_ error: Error) { settle(.failure(error)) }

	private func settle(_ r: Result<T, Error>) {
		let c = lock.withLock { () -> CheckedContinuation<T, Error>? in
			guard result == nil else { return nil }
			result = r
			defer { waiter = nil }
			return waiter
		}
		c?.resume(with: r)
	}

	func awaitValue(within limit: Duration) async throws -> T {
		let timer = Task.detached { [weak self] in
			do { try await Task.sleep(for: limit) } catch { return }
			self?.fail(HTTPTrouble("timeout"))
		}
		defer { timer.cancel() }
		return try await withTaskCancellationHandler {
			try await withCheckedThrowingContinuation { c in
				let ready = lock.withLock { () -> Result<T, Error>? in
					if let r = result { return r }
					waiter = c
					return nil
				}
				if let ready { c.resume(with: ready) }
			}
		} onCancel: {
			self.fail(CancellationError())
		}
	}
}

private struct RawReply: Sendable {
	let status: Int
	let type: String
	let encoding: String?
	let headers: [String: String]
	let body: [UInt8]
}

private struct MediaHead: Sendable {
	let status: Int
	let type: String
	let headers: [String: String]
	let body: MediaBody
}

private protocol BulkSink: AnyObject, Sendable {
	func onData(_ bytes: [UInt8])
	func onEnd()
	func onError(_ message: String)
}

private protocol PendingRequest: AnyObject, Sendable {
	func onInline(status: Int, type: String, encoding: String?, headers: [String: String], body: [UInt8])
	func onHead(streamId: Int, status: Int, type: String, encoding: String?, headers: [String: String]) -> BulkSink
	func onError(_ error: Error)
}

private final class BufferedSink: BulkSink, @unchecked Sendable {
	private let lock = NSLock()
	private let streamId: Int
	private let status: Int
	private let type: String
	private let encoding: String?
	private let headers: [String: String]
	private let promise: OneShot<RawReply>
	private let ackBulk: @Sendable (Int, Int) -> Void
	private var out: [UInt8] = []
	private var unacked = 0
	private var finished = false

	init(streamId: Int, status: Int, type: String, encoding: String?, headers: [String: String], promise: OneShot<RawReply>, ackBulk: @escaping @Sendable (Int, Int) -> Void) {
		self.streamId = streamId
		self.status = status
		self.type = type
		self.encoding = encoding
		self.headers = headers
		self.promise = promise
		self.ackBulk = ackBulk
	}

	func onData(_ bytes: [UInt8]) {
		let action: (overflow: Bool, ack: Int) = lock.withLock {
			if finished { return (false, 0) }
			if out.count + bytes.count > MAX_API_BYTES {
				finished = true
				out.removeAll()
				return (true, 0)
			}
			out.append(contentsOf: bytes)
			unacked += bytes.count
			if unacked >= BULK_ACK_STEP {
				let n = unacked
				unacked = 0
				return (false, n)
			}
			return (false, 0)
		}
		if action.overflow {
			promise.fail(HTTPTrouble("Response exceeded \(MAX_API_BYTES) bytes"))
		} else if action.ack > 0 {
			ackBulk(streamId, action.ack)
		}
	}

	func onEnd() {
		let bytes: [UInt8]? = lock.withLock {
			guard !finished else { return nil }
			finished = true
			defer { out.removeAll() }
			return out
		}
		if let bytes {
			promise.complete(RawReply(status: status, type: type, encoding: encoding, headers: headers, body: bytes))
		}
	}

	func onError(_ message: String) {
		let go = lock.withLock { () -> Bool in
			guard !finished else { return false }
			finished = true
			out.removeAll()
			return true
		}
		if go { promise.fail(HTTPTrouble(message.isEmpty ? "bulk stream error" : message)) }
	}
}

private final class BufferedRequest: PendingRequest, @unchecked Sendable {
	let promise: OneShot<RawReply>
	let ackBulk: @Sendable (Int, Int) -> Void

	init(promise: OneShot<RawReply>, ackBulk: @escaping @Sendable (Int, Int) -> Void) {
		self.promise = promise
		self.ackBulk = ackBulk
	}

	func onInline(status: Int, type: String, encoding: String?, headers: [String: String], body: [UInt8]) {
		promise.complete(RawReply(status: status, type: type, encoding: encoding, headers: headers, body: body))
	}

	func onHead(streamId: Int, status: Int, type: String, encoding: String?, headers: [String: String]) -> BulkSink {
		BufferedSink(streamId: streamId, status: status, type: type, encoding: encoding, headers: headers, promise: promise, ackBulk: ackBulk)
	}

	func onError(_ error: Error) {
		promise.fail(error)
	}
}

private final class MediaStreamSink: BulkSink, @unchecked Sendable {
	private let lock = NSLock()
	private let continuation: AsyncThrowingStream<[UInt8], Error>.Continuation
	private var ended = false

	init(continuation: AsyncThrowingStream<[UInt8], Error>.Continuation) {
		self.continuation = continuation
	}

	var isEnded: Bool { lock.withLock { ended } }

	func onData(_ bytes: [UInt8]) {
		let open = lock.withLock { !ended }
		if open, !bytes.isEmpty { continuation.yield(bytes) }
	}

	func onEnd() {
		let first = lock.withLock { () -> Bool in
			if ended { return false }
			ended = true
			return true
		}
		if first { continuation.finish() }
	}

	func onError(_ message: String) {
		let first = lock.withLock { () -> Bool in
			if ended { return false }
			ended = true
			return true
		}
		if first { continuation.finish(throwing: HTTPTrouble(message.isEmpty ? "Media stream interrupted" : message)) }
	}

	func closeFromReader() -> Bool {
		let shouldCancel = lock.withLock { () -> Bool in
			if ended { return false }
			ended = true
			return true
		}
		if shouldCancel { continuation.finish() }
		return shouldCancel
	}
}

private final class MediaStreamReader: @unchecked Sendable {
	private var iterator: AsyncThrowingStream<[UInt8], Error>.AsyncIterator
	private var unacked = 0
	private let streamId: Int
	private let sink: MediaStreamSink
	private let ackBulk: @Sendable (Int, Int) -> Void

	init(stream: AsyncThrowingStream<[UInt8], Error>, streamId: Int, sink: MediaStreamSink, ackBulk: @escaping @Sendable (Int, Int) -> Void) {
		self.iterator = stream.makeAsyncIterator()
		self.streamId = streamId
		self.sink = sink
		self.ackBulk = ackBulk
	}

	func next() async throws -> [UInt8]? {
		guard let chunk = try await iterator.next() else { return nil }
		unacked += chunk.count
		if unacked >= BULK_ACK_STEP && !sink.isEnded {
			let n = unacked
			unacked = 0
			ackBulk(streamId, n)
		}
		return chunk
	}
}

private final class StreamingMediaRequest: PendingRequest, @unchecked Sendable {
	let promise: OneShot<MediaHead>
	let cancelReq: @Sendable () -> Void
	let ackBulk: @Sendable (Int, Int) -> Void

	init(promise: OneShot<MediaHead>, cancelReq: @escaping @Sendable () -> Void, ackBulk: @escaping @Sendable (Int, Int) -> Void) {
		self.promise = promise
		self.cancelReq = cancelReq
		self.ackBulk = ackBulk
	}

	func onInline(status: Int, type: String, encoding: String?, headers: [String: String], body: [UInt8]) {
		promise.complete(MediaHead(status: status, type: type, headers: headers, body: .of(body)))
	}

	func onHead(streamId: Int, status: Int, type: String, encoding: String?, headers: [String: String]) -> BulkSink {
		var cont: AsyncThrowingStream<[UInt8], Error>.Continuation!
		let stream = AsyncThrowingStream<[UInt8], Error> { cont = $0 }
		let sink = MediaStreamSink(continuation: cont)
		let reader = MediaStreamReader(stream: stream, streamId: streamId, sink: sink, ackBulk: ackBulk)
		let cancel = cancelReq
		let body = MediaBody(
			source: { try await reader.next() },
			close: {
				if sink.closeFromReader() { cancel() }
			}
		)
		promise.complete(MediaHead(status: status, type: type, headers: headers, body: body))
		return sink
	}

	func onError(_ error: Error) {
		promise.fail(error)
	}
}

private final class UploadCredit: @unchecked Sendable {
	private let lock = NSLock()
	private var credit = BULK_INITIAL_CREDIT
	private var closed = false
	private var waiters: [CheckedContinuation<Void, Never>] = []

	func add(_ bytes: Int) {
		let toWake = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
			credit += min(bytes, 4 * 1024 * 1024)
			defer { waiters.removeAll() }
			return waiters
		}
		for w in toWake { w.resume() }
	}

	func shutdown() {
		let toWake = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
			closed = true
			defer { waiters.removeAll() }
			return waiters
		}
		for w in toWake { w.resume() }
	}

	func consume(_ n: Int) async throws {
		while true {
			if Task.isCancelled { throw CancellationError() }
			let state: Bool? = lock.withLock {
				if closed { return nil }
				if credit > 0 {
					credit -= n
					return true
				}
				return false
			}
			guard let state else { throw HTTPTrouble("Native access connection closed") }
			if state { return }
			await withTaskCancellationHandler {
				await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
					let immediate = lock.withLock { () -> Bool in
						if closed || credit > 0 || Task.isCancelled { return true }
						waiters.append(c)
						return false
					}
					if immediate { c.resume() }
				}
			} onCancel: { [self] in
				self.shutdown()
			}
		}
	}
}

private final class EventSub: @unchecked Sendable {
	private let lock = NSLock()
	private var _stopped = false
	let handlers: EventHandlers
	let onLastId: @Sendable (Int64) -> Void
	let onDead: @Sendable () -> Void

	init(handlers: EventHandlers, onLastId: @escaping @Sendable (Int64) -> Void, onDead: @escaping @Sendable () -> Void) {
		self.handlers = handlers
		self.onLastId = onLastId
		self.onDead = onDead
	}

	var isStopped: Bool { lock.withLock { _stopped } }

	func markStopped() -> Bool {
		lock.withLock {
			if _stopped { return false }
			_stopped = true
			return true
		}
	}
}

/** Authenticated native two-channel access session (`pine-access-v2`). */
final class NativeAccessClient: @unchecked Sendable {
	private let pair: NativeChannelPair
	let info: [String: Any]
	private let readLimit: Duration
	private let lock = NSLock()
	private var closed = false
	private var paused = false
	private var resumeWaiters: [CheckedContinuation<Void, Never>] = []
	private var lastRx = ContinuousClock.now
	private var nextId = 1
	private var nextUploadStream = 1
	private var pendingPings: [Int: OneShot<Bool>] = [:]
	private var pendingReqs: [Int: PendingRequest] = [:]
	private var bulkSinks: [Int: BulkSink] = [:]
	private var earlyBulk: [Int: [(UInt8, [UInt8])]] = [:]
	private var outgoingUploads: [Int: UploadCredit] = [:]
	private var eventSub: EventSub?
	private var ctrlTask: Task<Void, Never>?
	private var bulkTask: Task<Void, Never>?
	private var pingTask: Task<Void, Never>?

	var isOpen: Bool { lock.withLock { !closed } && pair.isOpen }

	/**
	 * Suspends background heartbeat pings while the app is paused so we do not push SCTP frames
	 * into a frozen OS background socket and trigger multi-second SCTP RTO backoff on resume.
	 */
	func setPaused(_ value: Bool) {
		let waiters = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
			paused = value
			if value { return [] }
			let w = resumeWaiters
			resumeWaiters.removeAll()
			return w
		}
		for w in waiters { w.resume() }
	}

	private func waitUntilResumed() async {
		await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
			let immediate = lock.withLock { () -> Bool in
				if closed || !paused { return true }
				resumeWaiters.append(cont)
				return false
			}
			if immediate { cont.resume() }
		}
	}

	private init(pair: NativeChannelPair, info: [String: Any], readLimit: Duration) {
		self.pair = pair
		self.info = info
		self.readLimit = readLimit
	}

	private func allocateId() -> Int {
		lock.withLock {
			defer { nextId += 1 }
			return nextId
		}
	}

	private func allocateUploadStream() -> Int {
		lock.withLock {
			defer { nextUploadStream += 1 }
			return nextUploadStream
		}
	}

	private func startLoops(reader: ControlFrameReader) {
		// Both loops run on Swift's cooperative pool, completely off libdatachannel's C callback threads.
		let bTask = Task.detached { [weak self] in
			guard let self else { return }
			for await frame in self.pair.bulkStream {
				if self.lock.withLock({ self.closed }) { break }
				self.handleBulkFrame(frame)
			}
		}
		let cTask = Task.detached { [weak self] in
			guard let self else { return }
			defer { self.close() }
			do {
				while !self.lock.withLock({ self.closed }) {
					guard let msg = try await reader.next() else { break }
					self.lock.withLock { self.lastRx = ContinuousClock.now }
					self.handleControlFrame(msg)
				}
			} catch {
				// EOF or closed channel ends the session cleanly.
			}
		}
		let pTask = Task.detached { [weak self] in
			var misses = 0
			while let self, !self.lock.withLock({ self.closed }) {
				if self.lock.withLock({ self.paused }) {
					misses = 0
					await self.waitUntilResumed()
					continue
				}
				if misses == 0 {
					let since = self.lock.withLock { self.lastRx }.duration(to: ContinuousClock.now)
					let sleepFor = since < PING_INTERVAL ? max(PING_INTERVAL - since, .milliseconds(50)) : PING_INTERVAL
					do { try await Task.sleep(for: sleepFor) } catch { break }
				}
				let (isClosed, isPaused, rxBefore) = self.lock.withLock { (self.closed, self.paused, self.lastRx) }
				if isClosed { break }
				if isPaused {
					misses = 0
					continue
				}
				if misses == 0 && rxBefore.duration(to: ContinuousClock.now) < PING_INTERVAL { continue }
				if await self.ping(within: PING_TIMEOUT) {
					misses = 0
				} else if self.lock.withLock({ self.paused || self.lastRx != rxBefore }) {
					// App paused or inbound traffic arrived while the ping was in flight: link is alive/resumable.
					misses = 0
				} else {
					misses += 1
					if misses >= PING_MAX_MISSES {
						self.close()
						break
					}
				}
			}
		}
		let alreadyClosed = lock.withLock { () -> Bool in
			if closed { return true }
			bulkTask = bTask
			ctrlTask = cTask
			pingTask = pTask
			return false
		}
		if alreadyClosed {
			bTask.cancel()
			cTask.cancel()
			pTask.cancel()
		}
	}

	private func sendControl(_ msg: [String: Any]) async throws {
		guard lock.withLock({ !closed }) else { throw HTTPTrouble("Native access connection is closed.") }
		let bytes = try encodeControlFrame(msg)
		try await pair.sendControl(bytes)
	}

	private func sendControlDetached(_ msg: [String: Any]) {
		guard lock.withLock({ !closed }), let bytes = try? encodeControlFrame(msg) else { return }
		let pair = self.pair
		Task.detached { try? await pair.sendControl(bytes) }
	}

	private func sendBulkAck(streamId: Int, bytes: Int) {
		guard bytes > 0 else { return }
		sendControlDetached(["t": "bulk_ack", "stream": streamId, "bytes": bytes])
	}

	private func handleBulkFrame(_ frame: [UInt8]) {
		lock.withLock { lastRx = ContinuousClock.now }
		guard let decoded = decodeBulkFrame(frame) else { return }
		let sink: BulkSink? = lock.withLock {
			if closed { return nil }
			if let existing = bulkSinks[decoded.streamId] {
				if decoded.flags == BULK_END || decoded.flags == BULK_ERROR {
					bulkSinks.removeValue(forKey: decoded.streamId)
				}
				return existing
			}
			if earlyBulk.count < 64 {
				earlyBulk[decoded.streamId, default: []].append((decoded.flags, decoded.payload))
			}
			return nil
		}
		if let sink { deliverBulk(sink, flags: decoded.flags, payload: decoded.payload) }
	}

	private func deliverBulk(_ sink: BulkSink, flags: UInt8, payload: [UInt8]) {
		switch flags {
		case BULK_DATA:
			sink.onData(payload)
		case BULK_END:
			sink.onEnd()
		case BULK_ERROR:
			sink.onError(String(decoding: payload, as: UTF8.self))
		default:
			break
		}
	}

	private func handleControlFrame(_ msg: [String: Any]) {
		guard let t = msg["t"] as? String else { return }
		switch t {
		case "pong":
			guard let id = jsonInt(msg["id"]) else { return }
			let promise = lock.withLock { pendingPings.removeValue(forKey: id) }
			promise?.complete(true)
		case "bulk_ack":
			guard let streamId = jsonInt(msg["stream"]), let bytes = jsonInt(msg["bytes"]), bytes > 0 else { return }
			let st = lock.withLock { outgoingUploads[streamId] }
			st?.add(bytes)
		case "res":
			guard let id = jsonInt(msg["id"]), let pending = lock.withLock({ pendingReqs.removeValue(forKey: id) }) else { return }
			let status = jsonInt(msg["status"]) ?? 500
			let type = msg["type"] as? String ?? "application/octet-stream"
			let rawEncoding = msg["encoding"] as? String
			let encoding = rawEncoding?.isEmpty == false ? rawEncoding : nil
			let headers = parseHeaders(msg["headers"])
			let body: [UInt8]
			if let text = msg["text"] as? String {
				body = Array(text.utf8)
			} else if let b64 = msg["b64"] as? String, let data = Data(base64Encoded: b64) {
				body = Array(data)
			} else {
				body = []
			}
			pending.onInline(status: status, type: type, encoding: encoding, headers: headers, body: body)
		case "res_head":
			guard let id = jsonInt(msg["id"]), let streamId = jsonInt(msg["stream"]),
			      let pending = lock.withLock({ pendingReqs.removeValue(forKey: id) }) else { return }
			let status = jsonInt(msg["status"]) ?? 200
			let type = msg["type"] as? String ?? "application/octet-stream"
			let rawEncoding = msg["encoding"] as? String
			let encoding = rawEncoding?.isEmpty == false ? rawEncoding : nil
			let headers = parseHeaders(msg["headers"])
			let sink = pending.onHead(streamId: streamId, status: status, type: type, encoding: encoding, headers: headers)
			let early: [(UInt8, [UInt8])]? = lock.withLock {
				let queued = earlyBulk.removeValue(forKey: streamId)
				let endedEarly = queued?.contains(where: { $0.0 == BULK_END || $0.0 == BULK_ERROR }) == true
				if !closed && !endedEarly { bulkSinks[streamId] = sink }
				return queued
			}
			if let early {
				for (flags, payload) in early { deliverBulk(sink, flags: flags, payload: payload) }
			}
		case "ev_open":
			if let sub = lock.withLock({ eventSub }), !sub.isStopped {
				sub.handlers.connection(true)
			}
		case "ev":
			guard let sub = lock.withLock({ eventSub }), !sub.isStopped else { return }
			if let lid = jsonInt64(msg["lastId"]), lid >= 0 {
				sub.onLastId(lid)
			}
			guard let arr = msg["events"] as? [Any] else { return }
			let list = arr.filter { !($0 is NSNull) }
			if !list.isEmpty { sub.handlers.batch(list) }
		case "ev_gap":
			if let sub = lock.withLock({ eventSub }), !sub.isStopped {
				sub.handlers.connection(false)
				sub.handlers.connection(true)
			}
		case "ev_end":
			if let sub = lock.withLock({ eventSub }), !sub.isStopped {
				sub.handlers.connection(false)
				sub.onDead()
			}
		default:
			break
		}
	}

	/** Sends an immediate `ping` on `pine-control` and awaits `pong` within `limit`. */
	func ping(within limit: Duration = .milliseconds(2500)) async -> Bool {
		guard isOpen else { return false }
		let id = allocateId()
		let promise = OneShot<Bool>()
		let registered = lock.withLock { () -> Bool in
			if closed { return false }
			pendingPings[id] = promise
			return true
		}
		guard registered else { return false }
		do {
			try await sendControl(["t": "ping", "id": id])
			return try await promise.awaitValue(within: limit)
		} catch {
			_ = lock.withLock { pendingPings.removeValue(forKey: id) }
			return false
		}
	}

	/** Verifies the host AND the daemon behind it answer `GET /health` within `limit`. */
	func probe(within limit: Duration = .milliseconds(2500)) async -> Bool {
		guard isOpen else { return false }
		let rxBefore = lock.withLock { lastRx }
		let id = allocateId()
		let promise = OneShot<RawReply>()
		let req = BufferedRequest(promise: promise, ackBulk: { [weak self] s, n in self?.sendBulkAck(streamId: s, bytes: n) })
		let registered = lock.withLock { () -> Bool in
			if closed { return false }
			pendingReqs[id] = req
			return true
		}
		guard registered else { return false }
		do {
			try await sendControl(["t": "req", "id": id, "method": "GET", "url": "/health"])
			let reply = try await promise.awaitValue(within: limit)
			return (200...299).contains(reply.status)
		} catch {
			_ = lock.withLock { pendingReqs.removeValue(forKey: id) }
			sendControlDetached(["t": "cancel", "id": id])
			return isOpen && lock.withLock { lastRx != rxBefore }
		}
	}

	/** One call of the daemon control API over native `pine-control` / `pine-bulk`. */
	func call(method: String, url: String, body: Any? = nil) async -> CallResult {
		if (method != "GET" && method != "POST") || !url.hasPrefix("/") || url.hasPrefix("//") || unsafeText(url) {
			return CallResult(ok: false, status: 400, data: ["error": "not a call of the control API"])
		}
		var rawBody: [UInt8]?
		if let body {
			guard JSONSerialization.isValidJSONObject([body]),
			      let data = try? JSONSerialization.data(withJSONObject: body, options: [.fragmentsAllowed, .withoutEscapingSlashes]) else {
				return CallResult(ok: false, status: 400, data: ["error": "the body of a call is JSON"])
			}
			rawBody = Array(data)
		}
		guard isOpen else {
			return CallResult(ok: false, status: 0, data: ["error": "pine does not answer (connection closed)"])
		}
		let id = allocateId()
		let promise = OneShot<RawReply>()
		let pending = BufferedRequest(promise: promise, ackBulk: { [weak self] s, n in self?.sendBulkAck(streamId: s, bytes: n) })
		let registered = lock.withLock { () -> Bool in
			if closed { return false }
			pendingReqs[id] = pending
			return true
		}
		guard registered else {
			return CallResult(ok: false, status: 0, data: ["error": "pine does not answer (connection closed)"])
		}
		do {
			var req: [String: Any] = [
				"t": "req",
				"id": id,
				"method": method,
				"url": url,
				"gzip": true,
			]
			if let rawBody, rawBody.count > INLINE_LIMIT {
				let bodyStream = allocateUploadStream()
				req["bodyStream"] = bodyStream
				try await sendControl(req)
				try await streamUploadBody(streamId: bodyStream, raw: rawBody)
			} else {
				if let body { req["body"] = body }
				try await sendControl(req)
			}
			let reply = try await promise.awaitValue(within: readLimit)
			let bytes: [UInt8]
			if reply.encoding?.lowercased().contains("gzip") == true, !reply.body.isEmpty {
				bytes = try gunzipBounded(reply.body, max: MAX_API_BYTES)
			} else {
				bytes = reply.body
			}
			let ok = (200...299).contains(reply.status)
			if reply.type.hasPrefix("application/json") {
				return CallResult(ok: ok, status: reply.status, data: parsed(bytes))
			}
			return CallResult(ok: ok, status: reply.status, data: ["mime": reply.type, "base64": Data(bytes).base64EncodedString()])
		} catch {
			_ = lock.withLock { pendingReqs.removeValue(forKey: id) }
			sendControlDetached(["t": "cancel", "id": id])
			return CallResult(ok: false, status: 0, data: ["error": "pine does not answer (\(error))"])
		}
	}

	private func streamUploadBody(streamId: Int, raw: [UInt8]) async throws {
		let st = UploadCredit()
		let registered = lock.withLock { () -> Bool in
			if closed { return false }
			outgoingUploads[streamId] = st
			return true
		}
		guard registered else { throw HTTPTrouble("Native access connection closed") }
		let limit = readLimit
		let timeout = Task.detached {
			do { try await Task.sleep(for: limit) } catch { return }
			st.shutdown()
		}
		defer {
			timeout.cancel()
			_ = lock.withLock { outgoingUploads.removeValue(forKey: streamId) }
		}
		var offset = 0
		while offset < raw.count {
			let n = min(BULK_CHUNK_MAX, raw.count - offset)
			try await st.consume(n)
			guard isOpen else { throw HTTPTrouble("Native access connection closed") }
			let frame = encodeBulkFrame(streamId: streamId, flags: BULK_DATA, payload: raw[offset..<(offset + n)])
			try await pair.sendBulkFrame(frame)
			offset += n
		}
		let endFrame = encodeBulkFrame(streamId: streamId, flags: BULK_END, payload: [][...])
		try await pair.sendBulkFrame(endFrame)
	}

	/** Media streaming (image, video, audio, never SVG) over `pine-bulk` with Range support. */
	func media(method: String, path: String, search: String, range: String? = nil) async -> MediaAnswer {
		let target = path + search
		guard !Task.isCancelled, isOpen,
		      (method == "GET" || method == "HEAD"),
		      MEDIA.contains(where: { wholeMatch($0, path) != nil }),
		      (search.isEmpty || search.hasPrefix("?")),
		      !unsafeText(target) else {
			return plain(404, "not found")
		}
		let id = allocateId()
		let promise = OneShot<MediaHead>()
		let cancelReq: @Sendable () -> Void = { [weak self] in
			self?.sendControlDetached(["t": "cancel", "id": id])
		}
		let pending = StreamingMediaRequest(
			promise: promise,
			cancelReq: cancelReq,
			ackBulk: { [weak self] s, n in self?.sendBulkAck(streamId: s, bytes: n) }
		)
		let registered = lock.withLock { () -> Bool in
			if closed { return false }
			pendingReqs[id] = pending
			return true
		}
		guard registered else { return plain(404, "not found") }
		do {
			var req: [String: Any] = [
				"t": "req",
				"id": id,
				"method": method,
				"url": target,
				"kind": "media",
			]
			if let clean = plainRange(range) { req["range"] = clean }
			try await sendControl(req)
			let head = try await promise.awaitValue(within: readLimit)
			if head.status == 416 {
				head.body.close()
				var extra = ["accept-ranges": "bytes"]
				if let cr = head.headers["content-range"] { extra["content-range"] = cr }
				return plain(416, "not there", extra)
			}
			if head.status == 415 {
				head.body.close()
				return plain(415, "not shown")
			}
			guard (200...299).contains(head.status) else {
				head.body.close()
				return plain(404, "not found")
			}
			guard mediaShown(status: head.status, contentType: head.type) == 200 else {
				head.body.close()
				return plain(415, "not shown")
			}
			var headers = mediaHeaders(contentType: head.type, contentLength: head.headers["content-length"])
			if let ar = head.headers["accept-ranges"] { headers["accept-ranges"] = ar }
			if let cr = head.headers["content-range"] { headers["content-range"] = cr }
			return MediaAnswer(status: head.status, headers: headers, body: head.body)
		} catch {
			_ = lock.withLock { pendingReqs.removeValue(forKey: id) }
			cancelReq()
			return plain(404, "not found")
		}
	}

	/** Subscribes to native event push on `pine-control` starting after `after`. */
	func follow(
		_ on: EventHandlers,
		after: Int64? = nil,
		onLastId: @escaping @Sendable (Int64) -> Void = { _ in },
		onDead: @escaping @Sendable () -> Void = {}
	) -> Following {
		let sub = EventSub(handlers: on, onLastId: onLastId, onDead: onDead)
		let live = lock.withLock { () -> Bool in
			if closed { return false }
			eventSub = sub
			return true
		}
		if !live {
			if sub.markStopped() {
				on.connection(false)
				onDead()
			}
			return Following(onStop: {})
		}
		var msg: [String: Any] = ["t": "sub"]
		if let after, after >= 0 { msg["after"] = NSNumber(value: after) }
		if let bytes = try? encodeControlFrame(msg) {
			let pair = self.pair
			Task.detached { [weak self] in
				if sub.isStopped { return }
				do {
					try await pair.sendControl(bytes)
				} catch {
					if sub.markStopped() {
						self?.clearEventSub(sub)
						on.connection(false)
						onDead()
					}
				}
			}
		} else if sub.markStopped() {
			clearEventSub(sub)
			on.connection(false)
			onDead()
		}
		return Following { [weak self] in
			guard sub.markStopped() else { return }
			self?.clearEventSub(sub)
			self?.sendControlDetached(["t": "unsub"])
		}
	}

	private func clearEventSub(_ sub: EventSub) {
		lock.withLock {
			if eventSub === sub { eventSub = nil }
		}
	}

	func close() {
		let (pings, reqs, sinks, uploads, sub, tasks, waiters) = lock.withLock { () -> ([OneShot<Bool>], [PendingRequest], [BulkSink], [UploadCredit], EventSub?, [Task<Void, Never>?], [CheckedContinuation<Void, Never>]) in
			if closed { return ([], [], [], [], nil, [], []) }
			closed = true
			let w = resumeWaiters
			resumeWaiters.removeAll()
			let p = Array(pendingPings.values)
			pendingPings.removeAll()
			let r = Array(pendingReqs.values)
			pendingReqs.removeAll()
			earlyBulk.removeAll()
			let s = Array(bulkSinks.values)
			bulkSinks.removeAll()
			let u = Array(outgoingUploads.values)
			outgoingUploads.removeAll()
			let e = eventSub
			eventSub = nil
			let t = [ctrlTask, bulkTask, pingTask]
			ctrlTask = nil
			bulkTask = nil
			pingTask = nil
			return (p, r, s, u, e, t, w)
		}
		for w in waiters { w.resume() }
		let err = HTTPTrouble("Native access connection closed")
		for p in pings { p.fail(err) }
		for r in reqs { r.onError(err) }
		for s in sinks { s.onError("connection closed") }
		for u in uploads { u.shutdown() }
		for t in tasks { t?.cancel() }
		if let sub, !sub.isStopped {
			sub.handlers.connection(false)
			sub.onDead()
		}
		pair.close()
	}

	/**
	 * Performs the mutual Ed25519 `pine-access-v2` handshake over an open `NativeChannelPair`.
	 * Verifies the host's pinned `machineId` BEFORE offering the client's public key, and
	 * verifies the host's signature over `(machineId, clientId, hostNonce, clientNonce)` in `ready`.
	 */
	static func connect(
		pair: NativeChannelPair,
		machineId: String,
		host: String,
		label: String,
		key: DeviceKey,
		readLimit: Duration = .seconds(60),
		handshakeLimit: Duration = .seconds(8),
		cancel: ConnectCancel? = nil
	) async throws -> NativeAccessClient {
		let words = PairedWords(label: label)
		guard let expectedFp = pairedFingerprint(machineId) else {
			pair.close()
			throw RemoteError("ssh", "This phone has nothing kept for that paired computer: pair it again from the Pine app.")
		}
		if cancel?.isCancelled == true {
			pair.close()
			throw RemoteError("ssh", words.cut, passing: true)
		}
		final class Gate: @unchecked Sendable {
			private let lock = NSLock()
			private var done = false
			func finish() { lock.withLock { done = true } }
			var isDone: Bool { lock.withLock { done } }
		}
		let gate = Gate()
		cancel?.onCancel {
			if !gate.isDone { pair.close() }
		}
		let timer = Task.detached {
			do { try await Task.sleep(for: handshakeLimit) } catch { return }
			if !gate.isDone { pair.close() }
		}
		defer {
			gate.finish()
			timer.cancel()
		}

		do {
			let reader = ControlFrameReader(pair.controlStream)
			guard let helloFrame = try await reader.next(), let hello = parseHostHello(helloFrame) else {
				throw RemoteError("ssh", words.cut, passing: true)
			}
			let hostBlob = hello.hostBlob
			let hostNonce = hello.hostNonce
			if hello.keyId != machineId {
				let seenFp = pairedFingerprint(hello.keyId) ?? "SHA256:\(hello.keyId)"
				throw RemoteError("ssh", words.changed(was: expectedFp, seen: seenFp), hostKey: HostKeyRefusal(host: host, port: 0, fingerprint: seenFp, changed: true))
			}

			let clientNonce = randomNonce()
			let clientBlob = try key.publicKeyBlob()
			let clientId = try key.deviceId()
			let sig = try key.signEd25519(clientTranscript(machineId: machineId, clientId: clientId, clientNonce: clientNonce, hostNonce: hostNonce))
			let auth: [String: Any] = [
				"t": "auth",
				"key": clientBlob.base64EncodedString(),
				"nonce": clientNonce,
				"sig": base64UrlEncode(sig),
			]
			try await pair.sendControl(try encodeControlFrame(auth))

			guard let reply = try await reader.next(), let replyType = reply["t"] as? String else {
				throw RemoteError("ssh", words.cut, passing: true)
			}
			switch replyType {
			case "auth_err":
				let msg = reply["error"] as? String ?? ""
				if msg.range(of: "daemon", options: .caseInsensitive) != nil {
					throw RemoteError("failed", "The pine on \(label) did not start: \(msg)", passing: true)
				}
				throw RemoteError("ssh", words.notKnown)
			case "ready":
				guard let hostSigB64Url = reply["sig"] as? String,
				      let hostSig = base64UrlDecode(hostSigB64Url) else {
					throw RemoteError("ssh", words.cut, passing: true)
				}
				let expectedTranscript = hostTranscript(machineId: machineId, clientId: clientId, hostNonce: hostNonce, clientNonce: clientNonce)
				guard verifyEd25519Blob(hostBlob, data: expectedTranscript, sig: hostSig) else {
					throw RemoteError("ssh", words.changed(was: expectedFp, seen: expectedFp), hostKey: HostKeyRefusal(host: host, port: 0, fingerprint: expectedFp, changed: true))
				}
				let info = reply["info"] as? [String: Any] ?? [:]
				let client = NativeAccessClient(pair: pair, info: info, readLimit: readLimit)
				client.startLoops(reader: reader)
				return client
			default:
				throw RemoteError("ssh", words.cut, passing: true)
			}
		} catch let e as RemoteError {
			pair.close()
			throw e
		} catch let e as SecretStoreError {
			pair.close()
			throw e
		} catch {
			pair.close()
			throw RemoteError("ssh", words.cut, passing: true)
		}
	}
}

/**
 * Runs one native `pine-access-v2` pairing exchange over an open `NativeChannelPair`'s
 * `pine-control` channel (`hello` -> `pair` -> `pair_code` -> `pair_end`).
 * Always closes `pair` before returning.
 */
func pairNative(
	pair: any NativeChannels,
	machineId: String,
	mode: NativePairMode,
	secret: String,
	deviceName: String,
	expectedService: String,
	key: DeviceKey,
	handshakeLimit: Duration = .seconds(15),
	answerLimit: Duration = PAIR_WAIT,
	cancel: ConnectCancel? = nil,
	onCode: @Sendable (String, String?) -> Void
) async -> NativePairResult {
	if cancel?.isCancelled == true {
		pair.close()
		return .cancelled
	}
	final class PairGate: @unchecked Sendable {
		private let lock = NSLock()
		private var done = false
		private var awaitingAnswer = false
		private var cancelled = false
		func finish() { lock.withLock { done = true } }
		func enterAnswerWait() { lock.withLock { awaitingAnswer = true } }
		func markCancelled() -> Bool {
			lock.withLock {
				if done { return false }
				cancelled = true
				return true
			}
		}
		func shouldTimeoutHandshake() -> Bool { lock.withLock { !done && !awaitingAnswer } }
		func shouldTimeoutAnswer() -> Bool { lock.withLock { !done } }
		var isCancelled: Bool { lock.withLock { cancelled } }
	}
	let gate = PairGate()
	cancel?.onCancel {
		if gate.markCancelled() { pair.close() }
	}
	let handshakeTimer = Task.detached {
		do { try await Task.sleep(for: handshakeLimit) } catch { return }
		if gate.shouldTimeoutHandshake() { pair.close() }
	}
	var answerTimer: Task<Void, Never>?
	defer {
		gate.finish()
		handshakeTimer.cancel()
		answerTimer?.cancel()
		pair.close()
	}

	var sawHello = false
	do {
		let reader = ControlFrameReader(pair.controlStream)
		guard let helloFrame = try await reader.next() else {
			if gate.isCancelled || cancel?.isCancelled == true { return .cancelled }
			return .closed(beforeHello: true)
		}
		sawHello = true
		guard let hello = parseHostHello(helloFrame), hello.keyId == machineId else {
			return .impostor
		}
		let hostBlob = hello.hostBlob
		let hostNonce = hello.hostNonce

		let clientNonce = randomNonce()
		let clientBlob: Data
		let clientId: String
		let sig: Data
		do {
			clientBlob = try key.publicKeyBlob()
			clientId = try key.deviceId()
			sig = try key.signEd25519(
				pairTranscript(
					machineId: machineId,
					clientId: clientId,
					mode: mode,
					secret: secret,
					clientNonce: clientNonce,
					hostNonce: hostNonce
				)
			)
		} catch {
			return .failed(message: "\(error)")
		}

		let pairMsg: [String: Any] = [
			"t": "pair",
			"mode": mode.rawValue,
			"secret": secret,
			"key": clientBlob.base64EncodedString(),
			"nonce": clientNonce,
			"name": cleanName(deviceName),
			"sig": base64UrlEncode(sig),
		]
		try await pair.sendControl(try encodeControlFrame(pairMsg))

		var sawCode = false
		while let msg = try await reader.next() {
			if gate.isCancelled || cancel?.isCancelled == true { return .cancelled }
			guard let t = msg["t"] as? String else { continue }
			if t == "pair_code" {
				guard !sawCode,
				      let code = msg["code"] as? String,
				      wholeMatch("[0-9]{4}", code) != nil,
				      let hostSigB64Url = msg["sig"] as? String,
				      let hostSig = base64UrlDecode(hostSigB64Url),
				      verifyEd25519Blob(
				      	hostBlob,
				      	data: hostPairTranscript(machineId: machineId, clientId: clientId, hostNonce: hostNonce, clientNonce: clientNonce),
				      	sig: hostSig
				      ) else {
					return .impostor
				}
				if mode == .nearby {
					let announced = (msg["service"] as? String).flatMap { httpsOrigin($0)?.origin }
					if announced != expectedService {
						return .nearbyService
					}
				}
				sawCode = true
				gate.enterAnswerWait()
				handshakeTimer.cancel()
				answerTimer = Task.detached {
					do { try await Task.sleep(for: answerLimit) } catch { return }
					if gate.shouldTimeoutAnswer() { pair.close() }
				}
				let computer = cleanName(msg["computer"] as? String ?? "")
				onCode(code, computer.isEmpty ? nil : computer)
			} else if t == "pair_end" {
				if msg["ok"] as? Bool == true {
					// Never accept `ok: true` without a host-signed `pair_code` proving host key ownership.
					guard sawCode else { return .impostor }
					let named = cleanName(msg["name"] as? String ?? "")
					return .allowed(name: named.isEmpty ? YOUR_COMPUTER : named)
				}
				switch msg["reason"] as? String {
				case "refused": return .refused
				case "not_let_in": return .notLetIn
				default: return .expired
				}
			}
		}
		if gate.isCancelled || cancel?.isCancelled == true { return .cancelled }
		return .closed(beforeHello: false)
	} catch {
		if gate.isCancelled || cancel?.isCancelled == true { return .cancelled }
		return .closed(beforeHello: !sawHello)
	}
}
