// The way to a paired computer: two ordered, reliable WebRTC data channels (`pine-control` +
// `pine-bulk`, ADR 0014) made through the meeting service, on libdatachannel (the library the Pine
// app's access host runs on), whose C interface is wrapped here. The meeting service only passes
// the few messages that set the connection up; what crosses the channels is `pine-access-v2`
// (NativeAccess.swift), authenticated end to end with Ed25519 against the computer's machine id.
import Foundation
import libdatachannel

/** Native access control channel (auth, pairing, heartbeat, RPC headers/small responses, events). */
let CONTROL_LABEL = "pine-control"
/** Native access bulk channel (large API payloads, uploads, media, downloads). */
let BULK_LABEL = "pine-bulk"
/** Writes are cut to this: the size every data channel carries without trouble. */
let PEER_PIECE = 16 * 1024
/** Native SCTP pacing thresholds (`pine-access-v2`). */
let HIGH = 128 * 1024
let LOW = 32 * 1024

/** Cooperative cancellation token for in-flight connection attempts (pause, network switch, host switch, retry). */
public final class ConnectCancel: @unchecked Sendable {
	private let lock = NSLock()
	private var _cancelled = false
	private var hooks: [@Sendable () -> Void] = []

	public init() {}

	public var isCancelled: Bool { lock.withLock { _cancelled } }

	public func onCancel(_ fn: @escaping @Sendable () -> Void) {
		let fireNow = lock.withLock { () -> Bool in
			if _cancelled { return true }
			hooks.append(fn)
			return false
		}
		if fireNow { fn() }
	}

	public func cancel() {
		let list = lock.withLock { () -> [@Sendable () -> Void] in
			if _cancelled { return [] }
			_cancelled = true
			defer { hooks.removeAll() }
			return hooks
		}
		for fn in list { fn() }
	}
}

/** The meeting's close codes (web/relay/src/meet.ts `CLOSE`) that say why a meeting ended. */
private let ABSENT = 4404
private let TIMEOUT = 4408
private let LIMITS = 4429

/** Why no channel to the paired computer opened, as the web client's `PeerClosed` says it. */
struct PeerClosed: Error, Equatable, CustomStringConvertible {
	enum Reason: Equatable, Sendable {
		/** No computer waits under its machine id: it is off, asleep, or Pine is closed. */
		case absent
		/** The computer is there, but no connection was made in time. */
		case noPath
		/** The meeting service is over its limits. */
		case limits
		/** The meeting service could not be reached at all. */
		case noService
	}

	let reason: Reason
	let detail: String

	init(_ reason: Reason, _ detail: String = "") {
		self.reason = reason
		self.detail = detail
	}

	var description: String { detail.isEmpty ? "\(reason)" : detail }
}

/** A meeting that ended before the channel opened, by its close code. */
private func whyClosed(_ code: Int) -> PeerClosed {
	if code == ABSENT { return PeerClosed(.absent) }
	if code == LIMITS { return PeerClosed(.limits) }
	if code == TIMEOUT { return PeerClosed(.noPath) }
	// The computer ended the meeting (it has as many phones as it takes), or the service went: no way this time.
	return PeerClosed(.noPath, "The meeting ended before a connection to the computer was made (\(code)).")
}

/** The servers that help a connection, as the service's configuration names them (`{ice: [{urls}]}`); anything that is not a STUN or TURN address is left out. */
func iceServers(_ config: Any?) -> [String] {
	guard let ice = (config as? [String: Any])?["ice"] as? [Any] else { return [] }
	let fits = { (u: Any) -> Bool in (u as? String).map { wholeMatch("(stun|stuns|turn|turns):[^\\s]+", $0) != nil } ?? false }
	var out: [String] = []
	for server in ice {
		guard let urls = (server as? [String: Any])?["urls"] else { continue }
		if fits(urls) { out.append(urls as! String) }
		else if let list = urls as? [Any], !list.isEmpty, list.allSatisfy(fits) { out += list.map { $0 as! String } }
	}
	return out
}

private let OVERLAY_TYPE_PREF: UInt32 = 50
let OVERLAY_DELAY_MS = 2_500
private let OVERLAY_DELAY: Duration = .milliseconds(OVERLAY_DELAY_MS)

/**
 * Tailscale/CGNAT overlay addresses (`100.64.0.0/10` and `fd7a:115c:a1e0::/48`) are virtual VPN
 * interfaces advertised by ICE as `typ host`, outranking direct WAN `typ srflx` candidates and
 * causing ICE to prune working direct Wi-Fi/WAN pairs.
 */
func isOverlayAddress(_ address: String) -> Bool {
	var a = address.lowercased()
	if a.hasPrefix("::ffff:") { a = String(a.dropFirst(7)) }
	let parts = a.split(separator: ".", omittingEmptySubsequences: false)
	if parts.count == 4, parts.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isNumber) }),
	   let x = Int(parts[0]), let y = Int(parts[1]) {
		return x == 100 && (64..<128).contains(y)
	}
	return a.hasPrefix("fd7a:115c:a1e0:")
}

func isOverlayHostCandidate(_ candidate: String) -> Bool {
	let tokens = candidate.split(omittingEmptySubsequences: true, whereSeparator: { $0 == " " || $0 == "\t" })
	guard tokens.count >= 8 else { return false }
	let head = tokens[0].lowercased()
	guard head.hasPrefix("candidate:") || head.hasPrefix("a=candidate:") else { return false }
	return tokens[6].lowercased() == "typ" && tokens[7].lowercased() == "host" && isOverlayAddress(String(tokens[4]))
}

/** Lower the RFC 8445 priority of an overlay `typ host` ICE candidate below `srflx` (100) and above `relay` (0). */
func deprioritizeOverlayCandidate(_ candidate: String) -> String {
	let tokens = candidate.split(omittingEmptySubsequences: true, whereSeparator: { $0 == " " || $0 == "\t" })
	guard tokens.count >= 8 else { return candidate }
	let head = tokens[0].lowercased()
	guard head.hasPrefix("candidate:") || head.hasPrefix("a=candidate:") else { return candidate }
	guard tokens[6].lowercased() == "typ", tokens[7].lowercased() == "host" else { return candidate }
	guard let priority = UInt32(tokens[3]), isOverlayAddress(String(tokens[4])) else { return candidate }
	guard (priority >> 24) > OVERLAY_TYPE_PREF else { return candidate }
	let lowered = (OVERLAY_TYPE_PREF << 24) | (priority & 0x00ff_ffff)
	let range = tokens[3].startIndex..<tokens[3].endIndex
	return candidate.replacingCharacters(in: range, with: String(lowered))
}

/** Apply `deprioritizeOverlayCandidate` to any `a=candidate:` lines embedded in an SDP payload. */
func deprioritizeOverlaySdp(_ sdp: String) -> String {
	var out = ""
	out.reserveCapacity(sdp.count)
	var i = sdp.startIndex
	while i < sdp.endIndex {
		let lineEnd = sdp[i...].firstIndex(where: { $0 == "\r" || $0 == "\n" }) ?? sdp.endIndex
		let line = String(sdp[i..<lineEnd])
		if line.lowercased().hasPrefix("a=candidate:") {
			out += deprioritizeOverlayCandidate(line)
		} else {
			out += line
		}
		var next = lineEnd
		while next < sdp.endIndex && (sdp[next] == "\r" || sdp[next] == "\n") {
			out.append(sdp[next])
			next = sdp.index(after: next)
		}
		i = next
	}
	return out
}

/** `body` with `strings` as an array of C strings that lives as long as the call. */
private func withCStrings<T>(_ strings: [String], _ body: (UnsafeMutablePointer<UnsafePointer<CChar>?>?) -> T) -> T {
	let copies = strings.map { strdup($0) }
	defer { copies.forEach { free($0) } }
	var pointers = copies.map { UnsafePointer<CChar>($0) }
	return pointers.isEmpty ? body(nil) : pointers.withUnsafeMutableBufferPointer { body($0.baseAddress) }
}

/** The service's configuration (`GET /meet/config`), read within a few seconds; nil when it cannot be. */
private func meetConfig(_ service: URL) async -> Any? {
	var request = URLRequest(url: service.appendingPathComponent("meet/config"))
	request.timeoutInterval = 5
	let session = URLSession(configuration: .ephemeral)
	defer { session.finishTasksAndInvalidate() }
	guard let (data, response) = try? await session.data(for: request), (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
	return try? JSONSerialization.jsonObject(with: data)
}

/** Lifecycle events reported by `NativeChannelPair` during meeting setup. */
private enum NativePairEvent: Sendable {
	case bothOpen
	case ended
}

/** Registry mapping opaque C user pointers to live `NativeChannelPair` instances. */
private final class NativeLinks: @unchecked Sendable {
	static let shared = NativeLinks()
	private let lock = NSLock()
	private var next = 1
	private var all: [Int: NativeChannelPair] = [:]

	func add(_ pair: NativeChannelPair) -> Int {
		lock.withLock {
			defer { next += 1 }
			all[next] = pair
			return next
		}
	}

	func remove(_ token: Int) { _ = lock.withLock { all.removeValue(forKey: token) } }

	func find(_ ptr: UnsafeMutableRawPointer?) -> NativeChannelPair? {
		guard let ptr else { return nil }
		return lock.withLock { all[Int(bitPattern: ptr)] }
	}
}

/** Internal transport seam for `NativeChannelPair`, enabling deterministic unit tests of `pairNative`. */
protocol NativeChannels: Sendable {
	var controlStream: AsyncStream<[UInt8]> { get }
	func sendControl(_ bytes: [UInt8]) async throws
	func close()
}

/**
 * Two ordered, reliable WebRTC data channels (`pine-control` + `pine-bulk`) over one libdatachannel
 * PeerConnection. Incoming frames from libdatachannel's C callbacks are immediately copied and
 * yielded into FIFO `AsyncStream`s so application logic (including sending `bulk_ack` on
 * `pine-control`) never executes synchronously inside a libdatachannel callback.
 */
final class NativeChannelPair: NativeChannels, @unchecked Sendable {
	private let lock = NSLock()
	private var token = 0
	private var pc: Int32 = -1
	private var controlDc: Int32 = -1
	private var bulkDc: Int32 = -1
	private var controlOpened = false
	private var bulkOpened = false
	private var over = false
	private var inFlight = 0
	private typealias Handles = (pc: Int32, controlDc: Int32, bulkDc: Int32, token: Int)
	private var pendingDelete: Handles?
	private var handler: ((NativePairEvent) -> Void)?
	private let signal: @Sendable ([String: Any]) -> Void
	private var controlDrainWaiters: [CheckedContinuation<Void, Never>] = []
	private var bulkDrainWaiters: [CheckedContinuation<Void, Never>] = []
	private let controlWriteTurn = Turn()
	private let bulkWriteTurn = Turn()
	private let relay: RelaySession?

	let controlStream: AsyncStream<[UInt8]>
	let bulkStream: AsyncStream<[UInt8]>
	private let controlContinuation: AsyncStream<[UInt8]>.Continuation?
	private let bulkContinuation: AsyncStream<[UInt8]>.Continuation?

	var isOpen: Bool {
		if let relay { return relay.isOpen }
		return lock.withLock { !over }
	}

	fileprivate init(relay: RelaySession) {
		self.relay = relay
		self.signal = { _ in }
		self.handler = nil
		self.controlStream = relay.controlStream
		self.bulkStream = relay.bulkStream
		self.controlContinuation = nil
		self.bulkContinuation = nil
	}

	fileprivate init(ice: [String], signal: @escaping @Sendable ([String: Any]) -> Void, events: @escaping (NativePairEvent) -> Void) throws {
		self.relay = nil
		self.signal = signal
		self.handler = events
		var cCont: AsyncStream<[UInt8]>.Continuation!
		var bCont: AsyncStream<[UInt8]>.Continuation!
		self.controlStream = AsyncStream { cCont = $0 }
		self.bulkStream = AsyncStream { bCont = $0 }
		self.controlContinuation = cCont
		self.bulkContinuation = bCont

		token = NativeLinks.shared.add(self)
		let user = UnsafeMutableRawPointer(bitPattern: token)
		var config = rtcConfiguration()
		let made: Int32 = withCStrings(ice) { servers in
			config.iceServers = servers
			config.iceServersCount = Int32(ice.count)
			return rtcCreatePeerConnection(&config)
		}
		guard made >= 0 else {
			NativeLinks.shared.remove(token)
			token = 0
			controlContinuation?.finish()
			bulkContinuation?.finish()
			throw PeerClosed(.noPath, "No connection could be offered to the computer.")
		}
		pc = made
		rtcSetUserPointer(pc, user)
		rtcSetLocalDescriptionCallback(pc) { _, sdp, type, ptr in
			guard let pair = NativeLinks.shared.find(ptr), let sdp, let type else { return }
			pair.signal(["sdp": ["type": String(cString: type), "sdp": deprioritizeOverlaySdp(String(cString: sdp))]])
		}
		rtcSetLocalCandidateCallback(pc) { _, candidate, mid, ptr in
			guard let pair = NativeLinks.shared.find(ptr), let candidate else { return }
			let text = String(cString: candidate)
			let clean = deprioritizeOverlayCandidate(text.hasPrefix("a=") ? String(text.dropFirst(2)) : text)
			pair.signal(["ice": ["candidate": clean, "sdpMid": mid.map { String(cString: $0) } ?? "0", "sdpMLineIndex": 0]])
		}
		rtcSetStateChangeCallback(pc) { _, state, ptr in
			guard let pair = NativeLinks.shared.find(ptr) else { return }
			if state == RTC_FAILED || state == RTC_CLOSED {
				pair.close()
			}
		}

		controlDc = rtcCreateDataChannel(pc, CONTROL_LABEL)
		bulkDc = rtcCreateDataChannel(pc, BULK_LABEL)
		guard controlDc >= 0, bulkDc >= 0 else {
			close()
			throw PeerClosed(.noPath, "No connection could be offered to the computer.")
		}

		for dc in [controlDc, bulkDc] {
			rtcSetUserPointer(dc, user)
			rtcSetBufferedAmountLowThreshold(dc, Int32(LOW))
			rtcSetOpenCallback(dc) { id, ptr in
				NativeLinks.shared.find(ptr)?.channelOpened(id)
			}
			rtcSetClosedCallback(dc) { _, ptr in
				NativeLinks.shared.find(ptr)?.close()
			}
			rtcSetErrorCallback(dc) { _, _, ptr in
				NativeLinks.shared.find(ptr)?.close()
			}
			rtcSetBufferedAmountLowCallback(dc) { id, ptr in
				NativeLinks.shared.find(ptr)?.channelDrained(id)
			}
			rtcSetMessageCallback(dc) { id, message, size, ptr in
				guard let message, size >= 0, let pair = NativeLinks.shared.find(ptr) else { return }
				let bytes = Array(UnsafeRawBufferPointer(start: message, count: Int(size)))
				pair.channelMessage(id, bytes)
			}
		}
	}

	private func channelOpened(_ id: Int32) {
		let fire: ((NativePairEvent) -> Void)? = lock.withLock {
			if over { return nil }
			if id == controlDc { controlOpened = true }
			if id == bulkDc { bulkOpened = true }
			return (controlOpened && bulkOpened) ? handler : nil
		}
		fire?(.bothOpen)
	}

	private func channelDrained(_ id: Int32) {
		let isBulk = lock.withLock { id == bulkDc }
		wakeDrain(isBulk: isBulk)
	}

	private func channelMessage(_ id: Int32, _ bytes: [UInt8]) {
		// Copy was done in callback; yield dispatches asynchronously off libdatachannel's C thread.
		let target: AsyncStream<[UInt8]>.Continuation? = lock.withLock {
			if over { return nil }
			if id == controlDc { return controlContinuation }
			if id == bulkDc { return bulkContinuation }
			return nil
		}
		target?.yield(bytes)
	}

	private func wakeDrain(isBulk: Bool) {
		let waiters = lock.withLock { () -> [CheckedContinuation<Void, Never>] in
			if isBulk {
				defer { bulkDrainWaiters.removeAll() }
				return bulkDrainWaiters
			} else {
				defer { controlDrainWaiters.removeAll() }
				return controlDrainWaiters
			}
		}
		for w in waiters { w.resume() }
	}

	private func waitDrain(isBulk: Bool) async {
		await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
			let immediate = lock.withLock { () -> Bool in
				if over { return true }
				if isBulk { bulkDrainWaiters.append(c) } else { controlDrainWaiters.append(c) }
				return false
			}
			if immediate {
				c.resume()
				return
			}
			DispatchQueue.global().asyncAfter(deadline: .now() + .milliseconds(50)) { [weak self] in
				self?.wakeDrain(isBulk: isBulk)
			}
		}
	}

	private func withHandles<T>(_ fallback: T, _ body: (Int32, Int32, Int32) -> T) -> T {
		let handles: (Int32, Int32, Int32)? = lock.withLock {
			if over { return nil }
			inFlight += 1
			return (pc, controlDc, bulkDc)
		}
		guard let (pc, controlDc, bulkDc) = handles else { return fallback }
		defer {
			let toDelete: Handles? = lock.withLock {
				inFlight -= 1
				if inFlight == 0, let pending = pendingDelete {
					pendingDelete = nil
					return pending
				}
				return nil
			}
			if let toDelete { Self.dispose(toDelete) }
		}
		return body(pc, controlDc, bulkDc)
	}

	func answer(_ sdp: String) -> Bool {
		let clean = deprioritizeOverlaySdp(sdp)
		return withHandles(false) { pc, _, _ in pc >= 0 && rtcSetRemoteDescription(pc, clean, "answer") >= 0 }
	}

	func candidate(_ line: String, mid: String?) {
		let clean = deprioritizeOverlayCandidate(line)
		withHandles(()) { pc, _, _ in if pc >= 0 { _ = rtcAddRemoteCandidate(pc, clean, mid ?? "0") } }
	}

	var controlBuffered: Int {
		withHandles(0) { _, dc, _ in dc >= 0 ? Int(max(0, rtcGetBufferedAmount(dc))) : 0 }
	}

	var bulkBuffered: Int {
		withHandles(0) { _, _, dc in dc >= 0 ? Int(max(0, rtcGetBufferedAmount(dc))) : 0 }
	}

	/** Sends bytes on `pine-control`, serialized and split into `PEER_PIECE` chunks with bounded SCTP pacing. */
	func sendControl(_ bytes: [UInt8]) async throws {
		if let relay {
			try await relay.sendControl(bytes)
			return
		}
		try await controlWriteTurn.run {
			var offset = 0
			while offset < bytes.count {
				while self.isOpen && self.controlBuffered > HIGH {
					await self.waitDrain(isBulk: false)
				}
				guard self.isOpen else { throw HTTPTrouble("Native access connection is closed.") }
				let n = min(PEER_PIECE, bytes.count - offset)
				let ok = bytes[offset..<(offset + n)].withUnsafeBytes { raw in
					self.withHandles(false) { _, dc, _ in
						dc >= 0 && rtcSendMessage(dc, raw.baseAddress?.assumingMemoryBound(to: CChar.self), Int32(raw.count)) >= 0
					}
				}
				if !ok {
					self.close()
					throw HTTPTrouble("Native access connection is closed.")
				}
				offset += n
			}
		}
	}

	/** Sends one framed binary packet (`<= PEER_PIECE` bytes) on `pine-bulk` with bounded SCTP pacing. */
	func sendBulkFrame(_ frame: [UInt8]) async throws {
		if let relay {
			try await relay.sendBulkFrame(frame)
			return
		}
		try await bulkWriteTurn.run {
			while self.isOpen && self.bulkBuffered > HIGH {
				await self.waitDrain(isBulk: true)
			}
			guard self.isOpen else { throw HTTPTrouble("Native access connection is closed.") }
			let ok = frame.withUnsafeBytes { raw in
				self.withHandles(false) { _, _, dc in
					dc >= 0 && rtcSendMessage(dc, raw.baseAddress?.assumingMemoryBound(to: CChar.self), Int32(raw.count)) >= 0
				}
			}
			if !ok {
				self.close()
				throw HTTPTrouble("Native access connection is closed.")
			}
		}
	}

	func close() {
		if let relay {
			relay.close()
			return
		}
		let (cb, del, cWaiters, bWaiters) = lock.withLock { () -> (((NativePairEvent) -> Void)?, Handles?, [CheckedContinuation<Void, Never>], [CheckedContinuation<Void, Never>]) in
			if over { return (nil, nil, [], []) }
			over = true
			let fn = handler
			handler = nil
			let cw = controlDrainWaiters
			controlDrainWaiters.removeAll()
			let bw = bulkDrainWaiters
			bulkDrainWaiters.removeAll()
			let info = (pc: self.pc, controlDc: self.controlDc, bulkDc: self.bulkDc, token: self.token)
			self.pc = -1
			self.controlDc = -1
			self.bulkDc = -1
			self.token = 0
			guard info.token != 0 else { return (fn, nil, cw, bw) }
			if inFlight > 0 {
				pendingDelete = info
				return (fn, nil, cw, bw)
			}
			return (fn, info, cw, bw)
		}
		controlContinuation?.finish()
		bulkContinuation?.finish()
		for w in cWaiters { w.resume() }
		for w in bWaiters { w.resume() }
		cb?(.ended)
		if let del { Self.dispose(del) }
	}

	// libdatachannel's objects are never deleted from one of its own callbacks.
	private static func dispose(_ handles: Handles) {
		DispatchQueue.global().async {
			if handles.controlDc >= 0 { rtcDelete(handles.controlDc) }
			if handles.bulkDc >= 0 { rtcDelete(handles.bulkDc) }
			if handles.pc >= 0 { rtcDeletePeerConnection(handles.pc) }
			NativeLinks.shared.remove(handles.token)
		}
	}
}

/** Signaling meeting for opening a two-channel native WebRTC `NativeChannelPair`, with automatic encrypted WS relay fallback. */
private final class NativeMeeting: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
	private let lock = NSLock()
	private let url: URL
	private let machineId: String
	private let iceTask: Task<[String], Never>
	private var session: URLSession!
	private var task: URLSessionWebSocketTask!
	private var continuation: CheckedContinuation<NativeChannelPair, Error>?
	private var timeout: Task<Void, Never>?
	private var fallbackTask: Task<Void, Never>?
	private var pair: NativeChannelPair?
	private var starting = false
	private var opened = false
	private var answered = false
	private var canRelay = false
	private var relaying = false
	private var handedToRelay = false
	private var limitDuration: Duration = .seconds(20)
	private var pending: [(String, String?)] = []
	private var earlySignals: [[String: Any]] = []
	private var overlayDeadline: ContinuousClock.Instant?
	private var deferredRemote: [(String, String?)] = []
	private var deferredLocal: [[String: Any]] = []
	private var overlayFlush: Task<Void, Never>?

	init(url: URL, machineId: String, iceTask: Task<[String], Never>) {
		self.url = url
		self.machineId = machineId
		self.iceTask = iceTask
	}

	func run(within limit: Duration, cancel: ConnectCancel? = nil) async throws -> NativeChannelPair {
		try Task.checkCancellation()
		if cancel?.isCancelled == true { throw PeerClosed(.noPath) }
		session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
		task = session.webSocketTask(with: url)
		return try await withTaskCancellationHandler {
			try await withCheckedThrowingContinuation { c in
				lock.withLock {
					limitDuration = limit
					continuation = c
					timeout = Task.detached { [weak self] in
						do { try await Task.sleep(for: limit) } catch { return }
						self?.finish(.failure(PeerClosed(.noPath)))
					}
				}
				cancel?.onCancel { [weak self] in
					self?.finish(.failure(PeerClosed(.noPath)))
				}
				if Task.isCancelled { return finish(.failure(CancellationError())) }
				if cancel?.isCancelled == true { return finish(.failure(PeerClosed(.noPath))) }
				task.resume()
				receive()
			}
		} onCancel: {
			self.finish(.failure(CancellationError()))
		}
	}

	private func finish(_ result: Result<NativeChannelPair, Error>, keepSocket: Bool = false) {
		let (c, pair) = lock.withLock { () -> (CheckedContinuation<NativeChannelPair, Error>?, NativeChannelPair?) in
			guard continuation != nil else { return (nil, nil) }
			timeout?.cancel()
			timeout = nil
			fallbackTask?.cancel()
			fallbackTask = nil
			overlayFlush?.cancel()
			overlayFlush = nil
			deferredRemote.removeAll()
			deferredLocal.removeAll()
			earlySignals.removeAll()
			defer { continuation = nil }
			return (continuation, self.pair)
		}
		guard let c else { return }
		iceTask.cancel()
		switch result {
		case .success:
			if !keepSocket {
				task.cancel(with: .normalClosure, reason: Data("Native channels open.".utf8))
				session.finishTasksAndInvalidate()
			}
		case .failure:
			task.cancel()
			pair?.close()
			session.finishTasksAndInvalidate()
		}
		c.resume(with: result)
	}

	private func startRelay() {
		let pairToClose: NativeChannelPair? = lock.withLock {
			guard continuation != nil, canRelay, !relaying else { return nil }
			relaying = true
			fallbackTask?.cancel()
			fallbackTask = nil
			overlayFlush?.cancel()
			overlayFlush = nil
			deferredLocal.removeAll()
			deferredRemote.removeAll()
			earlySignals.removeAll()
			let prev = pair
			pair = nil
			return prev
		}
		let shouldSend = lock.withLock { relaying && continuation != nil && !handedToRelay }
		pairToClose?.close()
		guard shouldSend else { return }
		task.send(.string("{\"t\":\"relay\"}")) { [weak self] err in
			if err != nil { self?.finish(.failure(PeerClosed(.noPath))) }
		}
	}

	private func send(_ d: [String: Any]) {
		let ok = lock.withLock { !relaying && continuation != nil }
		guard ok, let data = try? JSONSerialization.data(withJSONObject: ["t": "signal", "d": d]) else { return }
		task.send(.string(String(decoding: data, as: UTF8.self))) { _ in }
	}

	private func receive() {
		task.receive { [weak self] result in
			guard let self else { return }
			switch result {
			case .success(let message):
				let text: String
				switch message {
				case .string(let s): text = s
				case .data(let d): text = String(decoding: d, as: UTF8.self)
				@unknown default: text = ""
				}
				if self.heard(text) {
					self.receive()
				}
			case .failure:
				let handed = self.lock.withLock { self.handedToRelay }
				if !handed {
					self.ended(code: self.task.closeCode.rawValue)
				}
			}
		}
	}

	private func ended(code: Int) {
		let (wasOpen, handed) = lock.withLock { (opened, handedToRelay) }
		if handed { return }
		if !wasOpen { return finish(.failure(PeerClosed(.noService))) }
		finish(.failure(whyClosed(code == 0 ? 1006 : code)))
	}

	private func scheduleOverlayFlushLocked() {
		guard overlayFlush == nil, continuation != nil, overlayDeadline != nil else { return }
		overlayFlush = Task.detached { [weak self] in
			while let self {
				let remaining: Duration? = self.lock.withLock {
					guard self.continuation != nil, let deadline = self.overlayDeadline else { return nil }
					return deadline - ContinuousClock.now
				}
				guard let remaining else { return }
				if remaining > .zero {
					do { try await Task.sleep(for: remaining) } catch { return }
					continue
				}
				let (pair, locals, remotes) = self.lock.withLock { () -> (NativeChannelPair?, [[String: Any]], [(String, String?)]) in
					self.overlayFlush = nil
					guard self.continuation != nil else { return (nil, [], []) }
					let l = self.deferredLocal
					self.deferredLocal.removeAll()
					let r: [(String, String?)]
					if self.answered {
						r = self.deferredRemote
						self.deferredRemote.removeAll()
					} else {
						self.pending += self.deferredRemote
						self.deferredRemote.removeAll()
						r = []
					}
					return (self.pair, l, r)
				}
				for d in locals { self.send(d) }
				if let pair {
					for (line, mid) in remotes { pair.candidate(line, mid: mid) }
				}
				return
			}
		}
	}

	private func sendOrDelay(_ d: [String: Any]) {
		if let ice = d["ice"] as? [String: Any], let line = ice["candidate"] as? String, isOverlayHostCandidate(line) {
			let delayed = lock.withLock { () -> Bool in
				guard continuation != nil, let deadline = overlayDeadline, ContinuousClock.now < deadline else { return false }
				deferredLocal.append(d)
				scheduleOverlayFlushLocked()
				return true
			}
			if delayed { return }
		}
		send(d)
	}

	private func applySignal(_ d: [String: Any], to pair: NativeChannelPair) {
		if let sdp = d["sdp"] as? [String: Any], sdp["type"] as? String == "answer", let text = sdp["sdp"] as? String {
			let alreadyAnswered = lock.withLock { answered }
			if alreadyAnswered { return }
			guard pair.answer(text) else { return }
			let waiting = lock.withLock {
				answered = true
				overlayDeadline = ContinuousClock.now + OVERLAY_DELAY
				defer { pending.removeAll() }
				return pending
			}
			for (line, mid) in waiting { pair.candidate(line, mid: mid) }
		} else if let ice = d["ice"] as? [String: Any], let line = ice["candidate"] as? String, !line.isEmpty {
			let mid = ice["sdpMid"] as? String
			if isOverlayHostCandidate(line) {
				let delayed = lock.withLock { () -> Bool in
					guard continuation != nil, let deadline = overlayDeadline, ContinuousClock.now < deadline else { return false }
					deferredRemote.append((line, mid))
					scheduleOverlayFlushLocked()
					return true
				}
				if delayed { return }
			}
			let now = lock.withLock {
				if !answered { pending.append((line, mid)) }
				return answered
			}
			if now { pair.candidate(line, mid: mid) }
		}
	}

	private func heard(_ text: String) -> Bool {
		guard let message = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return true }
		if message["t"] as? String == "relay_ready" {
			let shouldHandshake = lock.withLock { () -> Bool in
				guard relaying, !handedToRelay, continuation != nil else { return false }
				handedToRelay = true
				return true
			}
			guard shouldHandshake else { return false }
			Task.detached { [weak self] in
				guard let self else { return }
				do {
					let relay = try await RelaySession.handshake(session: self.session, task: self.task, expectedMachineId: self.machineId)
					let stillWaiting = self.lock.withLock { self.continuation != nil }
					if !stillWaiting {
						relay.close()
						return
					}
					self.finish(.success(NativeChannelPair(relay: relay)), keepSocket: true)
				} catch let e as PeerClosed {
					self.finish(.failure(e))
				} catch {
					self.finish(.failure(PeerClosed(.noPath)))
				}
			}
			return false
		}
		if message["t"] as? String == "ready" {
			let relayOk = (message["relay"] as? Bool) == true
			let shouldStart = lock.withLock { () -> Bool in
				if starting || pair != nil || continuation == nil { return false }
				starting = true
				canRelay = relayOk
				if relayOk {
					let wait = min(RELAY_FALLBACK_DURATION, max(.seconds(1), limitDuration / 2))
					fallbackTask = Task.detached { [weak self] in
						do { try await Task.sleep(for: wait) } catch { return }
						self?.startRelay()
					}
				}
				return true
			}
			guard shouldStart else { return true }
			Task.detached { [weak self] in
				guard let self else { return }
				let ice = await self.iceTask.value
				let ok = self.lock.withLock { () -> Bool in
					if self.continuation == nil || self.relaying { return false }
					self.overlayDeadline = ContinuousClock.now + OVERLAY_DELAY
					return true
				}
				if !ok { return }
				do {
					let made = try NativeChannelPair(ice: ice, signal: { [weak self] d in self?.sendOrDelay(d) }) { [weak self] event in
						guard let self else { return }
						switch event {
						case .bothOpen:
							let active = self.lock.withLock { !self.relaying ? self.pair : nil }
							if let active { self.finish(.success(active)) }
						case .ended:
							let fallback = self.lock.withLock { self.canRelay && !self.relaying }
							if fallback { self.startRelay() }
							else if self.lock.withLock({ !self.relaying }) { self.finish(.failure(PeerClosed(.noPath))) }
						}
					}
					let (kept, queued) = self.lock.withLock { () -> (Bool, [[String: Any]]) in
						if self.continuation == nil || self.relaying { return (false, []) }
						self.pair = made
						let queued = self.earlySignals
						self.earlySignals.removeAll()
						return (true, queued)
					}
					if !kept {
						made.close()
					} else {
						for d in queued { self.applySignal(d, to: made) }
					}
				} catch {
					if self.lock.withLock({ self.canRelay && !self.relaying }) {
						self.startRelay()
					} else {
						self.finish(.failure(error))
					}
				}
			}
			return true
		}
		guard message["t"] as? String == "signal", let d = message["d"] as? [String: Any] else { return true }
		let livePair: NativeChannelPair? = lock.withLock {
			if relaying { return nil }
			if let pair = self.pair { return pair }
			if starting && continuation != nil { earlySignals.append(d) }
			return nil
		}
		if let livePair { applySignal(d, to: livePair) }
		return true
	}

	func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocol: String?) {
		lock.withLock { opened = true }
	}

	func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didCloseWith closeCode: URLSessionWebSocketTask.CloseCode, reason: Data?) {
		ended(code: closeCode.rawValue)
	}

	func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
		if error != nil { ended(code: self.task.closeCode.rawValue) }
	}
}

/**
 * Opens the native two-channel (`pine-control` + `pine-bulk`) WebRTC peer to a paired computer.
 */
func openNativePeer(service: String, id: String, within limit: Duration, route: (String) -> String = { $0 }, cancel: ConnectCancel? = nil) async throws -> NativeChannelPair {
	if cancel?.isCancelled == true { throw PeerClosed(.noPath) }
	guard httpsOrigin(service)?.origin == service else { throw PeerClosed(.noService, "A meeting service is an https address.") }
	guard let base = URL(string: route(service) + "/"), var join = URLComponents(url: base.appendingPathComponent("meet/join"), resolvingAgainstBaseURL: false) else {
		throw PeerClosed(.noService)
	}
	// Fetch ICE config in parallel with opening the join WebSocket; it is only needed once "ready" arrives.
	let iceTask = Task<[String], Never> { iceServers(await meetConfig(base)) }
	join.scheme = join.scheme == "https" ? "wss" : "ws"
	join.queryItems = [URLQueryItem(name: "id", value: id)]
	guard let url = join.url else {
		iceTask.cancel()
		throw PeerClosed(.noService)
	}
	return try await NativeMeeting(url: url, machineId: id, iceTask: iceTask).run(within: limit, cancel: cancel)
}
