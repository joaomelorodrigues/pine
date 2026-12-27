// Pairing the phone with a computer by its link or Bonjour announcement, over the native
// `pine-access-v2` `pine-control` channel (Peer.swift + NativeAccess.swift): once the computer's
// `hello` proves its host key matches the link's machine id, the phone signs a `pair` frame (with
// mode `"code"` or `"nearby"` and its secret). The computer answers a host-signed `pair_code` with
// the four digits it shows the owner (and its own name and meeting service), then `pair_end` with
// the owner's answer. Only a yes keeps anything, and that is Pines' to keep. A codeless (`nearby`)
// pairing goes no further when `pair_code.service` is not the service it announced (ADR 0005).
//
// The surface, the same in the Kotlin core: `Remote.pair(link, name, on)` starts a pairing and
// returns a `Pairing`, whose `cancel()` ends it and whose `result()` is its end;
// `Remote.pairNearby(computer, name, on)` does the same without a code. `on` is told
// `pairing(code, computer)` once the computer shows the four digits, then exactly one of
// `allowed(name)`, `refused`, `expired` or `failed(message)`. After `cancel()` nothing more is told.
import Foundation

/** How long a pairing waits for the owner's answer at most: the computer ends it after two minutes itself. */
let PAIR_WAIT: Duration = .seconds(5 * 60)

/** What a pairing reports, in order: `pairing` once the four digits are known, then one end. */
public enum PairingState: Equatable, Sendable {
	/**
	 * The computer shows the owner these four digits beside the phone's name; `computer` is the name
	 * it gave with them (cleaned; nil when it gave none), which a phone that found it by its machine
	 * id alone has no other way to show.
	 */
	case pairing(code: String, computer: String? = nil)
	/** The owner allowed the phone; `name` is the computer's, cleaned, or "your computer". */
	case allowed(name: String)
	/** The owner refused the phone. */
	case refused
	/** No answer in time, a code that is wrong or was used, or a session that closed without an answer. */
	case expired
	/** The computer could not be reached to pair with, or another one answered: `message` says what to do. */
	case failed(message: String)
}

/** The words of a pairing that did not go through: the web client's, "this browser" said "this phone". */
enum PairWords {
	static let refused = "Your computer refused this phone: nothing was kept. To pair it after all, open Pine on your computer and add this device again."
	static let expired = "This pairing link has expired or was used already. Open Pine on your computer and add this device again."
	static let impostor = "The computer that answered is not the one this pairing link names: nothing was trusted. Open Pine on your computer and add this device again."
	static let cut = "Could not reach your computer to pair with it. The connection to the computer closed before pairing finished."
	/** A codeless request the computer did not let in: not visible, busy with another request, or pausing after a refusal. */
	static let notLetIn = "Your computer did not take the request: it may be busy with another one, or no longer visible on this network. Try again in a moment, or pair with the code from Pine > Add a device."
	/** A codeless request that got no answer in time, or whose session closed without one. */
	static let nearbyExpired = "Your computer did not answer in time: nothing was kept. Try again, or pair with the code from Pine > Add a device."
	/** A computer found on the network whose host key is not the machine id it announced. */
	static let nearbyImpostor = "The computer that answered is not the one found on this network: nothing was trusted. Pair with the code from Pine > Add a device instead."
	/** A computer found on the network whose pairing names another meeting service than its announcement. */
	static let nearbyService = "The computer found on this network names another meeting service than its announcement: nothing was kept. Pair with the code from Pine > Add a device instead."
	/** What was found on the network is not a computer this phone can pair with. */
	static let notNearby = "That is not a computer this phone can pair with. Look again, or pair with the code from Pine > Add a device."

	/** While pairing nothing is tried again: the link is for one use and two minutes. */
	static func trouble(_ reason: PeerClosed.Reason) -> String {
		switch reason {
		case .absent: "Your computer does not answer: it is off, asleep, or Pine is closed. Open Pine on your computer and add this device again."
		case .noPath: "Your computer is there, but no direct connection could be made from this network. Try another network (another Wi-Fi, or your phone's data), then add this device again at your computer."
		case .limits: "The meeting service is over its limits for now. Try again later: add this device again at your computer."
		case .noService: "Could not reach your computer to pair with it. The meeting service could not be reached. Check the network, then add this device again at your computer."
		}
	}

	/** What the page is told for an end that is not a yes. `nearby`: a codeless pairing, which had no link. */
	static func of(_ end: PairingState, nearby: Bool = false) -> String? {
		switch end {
		case .pairing, .allowed: nil
		case .refused: refused
		case .expired: nearby ? nearbyExpired : expired
		case let .failed(message): message
		}
	}
}

/**
 * Whom a pairing asks and how: the meeting service, the computer's machine id, the pairing mode
 * (`code` for a link, `nearby` for a computer found on the network) and its secret.
 */
struct PairAs: Sendable {
	let service: String
	let id: String
	let mode: NativePairMode
	let secret: String
	var nearby: Bool { mode == .nearby }
	var impostor: String { nearby ? PairWords.nearbyImpostor : PairWords.impostor }
}

/** One pairing under way: `cancel()` ends it, `result()` waits for its end (nil when it was cancelled). */
public final class Pairing: @unchecked Sendable {
	private let lock = NSLock()
	private var task: Task<PairingState?, Never>?
	let cancelToken = ConnectCancel()

	/** Ends the pairing: its channels are closed, and nothing more is told. */
	public func cancel() {
		cancelToken.cancel()
		let task = lock.withLock { self.task }
		task?.cancel()
	}

	/** The end it came to; nil when it was cancelled. */
	public func result() async -> PairingState? {
		guard let task = lock.withLock({ task }) else { return nil }
		return await task.value
	}

	var isCancelled: Bool { cancelToken.isCancelled }

	fileprivate func run(_ task: Task<PairingState?, Never>) {
		let cancelled = lock.withLock { () -> Bool in
			self.task = task
			return cancelToken.isCancelled
		}
		if cancelled { task.cancel() }
	}
}

extension Remote {
	/**
	 * Pairs with the computer `link` names, as the phone called `name` ("Pine on iPhone 17 Pro"):
	 * `on` hears what the pairing reports (see `PairingState`). Nothing is kept here: on `allowed`
	 * the caller keeps the computer (`Pines.addPaired`) and connects to it as a paired phone.
	 */
	public func pair(_ link: PairLink, name: String, on: @escaping @Sendable (PairingState) -> Void) -> Pairing {
		pair(PairAs(service: link.service, id: link.id, mode: .code, secret: link.code), name: name, on: on)
	}

	/**
	 * Pairs with a computer found on the network, without a code: as `pair`, with mode `"nearby"`
	 * and the announcement's nonce. The machine id it announced is checked before sending `pair`,
	 * and the pairing ends when the computer names another meeting service than it announced.
	 */
	public func pairNearby(_ computer: NearbyComputer, name: String, on: @escaping @Sendable (PairingState) -> Void) -> Pairing {
		pair(PairAs(service: computer.service, id: computer.id, mode: .nearby, secret: computer.nonce), name: name, on: on)
	}

	private func pair(_ link: PairAs, name: String, on: @escaping @Sendable (PairingState) -> Void) -> Pairing {
		let pairing = Pairing()
		let task = Task.detached { [self] () -> PairingState? in
			let end = await runPairing(link, name: name, pairing) { state in
				// Told under no lock of ours; a pairing cancelled meanwhile tells nothing.
				if !pairing.isCancelled { on(state) }
			}
			if pairing.isCancelled { return nil }
			return end
		}
		pairing.run(task)
		return pairing
	}

	private func runPairing(_ link: PairAs, name: String, _ pairing: Pairing, tell: @Sendable (PairingState) -> Void) async -> PairingState {
		let end = await pairingEnd(link, name: name, pairing, tell: tell)
		tell(end)
		return end
	}

	private func pairingEnd(_ link: PairAs, name: String, _ pairing: Pairing, tell: @Sendable (PairingState) -> Void) async -> PairingState {
		guard pairedFingerprint(link.id) != nil else { return .failed(message: link.impostor) }
		do {
			_ = try key.publicKeyBlob()
		} catch {
			return .failed(message: "\(error)")
		}
		// If `pine-control` closed before `hello` arrived, the client never sent `pair` (and never
		// used the code): retry once, as the web client does.
		let first = await attempt(link, name: name, pairing, tell: tell)
		guard case .unused = first else { return first.state }
		if pairing.isCancelled { return .expired }
		return await attempt(link, name: name, pairing, tell: tell).state
	}

	private enum Attempt {
		case end(PairingState)
		/** Closed before `hello` arrived. */
		case unused

		var state: PairingState {
			switch self {
			case let .end(state): state
			case .unused: .failed(message: PairWords.cut)
			}
		}
	}

	/** One native WebRTC peer and one `pine-control` pairing exchange over it. */
	private func attempt(_ link: PairAs, name: String, _ pairing: Pairing, tell: @Sendable (PairingState) -> Void) async -> Attempt {
		let peer: NativeChannelPair
		do {
			peer = try await openNativePeer(service: link.service, id: link.id, within: meet, route: route, cancel: pairing.cancelToken)
		} catch let e as PeerClosed {
			return .end(.failed(message: PairWords.trouble(e.reason)))
		} catch {
			return .end(pairing.isCancelled ? .expired : .failed(message: PairWords.cut))
		}
		if pairing.isCancelled {
			peer.close()
			return .end(.expired)
		}
		let handshake = min(answerDuration, .seconds(15))
		let result = await pairNative(
			pair: peer,
			machineId: link.id,
			mode: link.mode,
			secret: link.secret,
			deviceName: name,
			expectedService: link.service,
			key: key,
			handshakeLimit: handshake,
			answerLimit: PAIR_WAIT,
			cancel: pairing.cancelToken
		) { code, computer in
			tell(.pairing(code: code, computer: computer))
		}
		switch result {
		case let .allowed(computer): return .end(.allowed(name: computer))
		case .refused: return .end(.refused)
		case .expired: return .end(.expired)
		case .notLetIn: return .end(.failed(message: PairWords.notLetIn))
		case .impostor: return .end(.failed(message: link.impostor))
		case .nearbyService: return .end(.failed(message: PairWords.nearbyService))
		case let .closed(beforeHello): return beforeHello ? .unused : .end(.expired)
		case .cancelled: return .end(.expired)
		case let .failed(message): return .end(.failed(message: message))
		}
	}
}
