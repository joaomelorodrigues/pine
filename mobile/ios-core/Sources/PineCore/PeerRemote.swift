// A computer paired by its link or discovered nearby, reached over the native two-channel WebRTC
// transport (`pine-control` + `pine-bulk`, ADR 0014) in Peer.swift and NativeAccess.swift. The words
// of every failure are the web client's (web/src/host.ts `peerTrouble`, `notKnown` and its paired
// host-key sentence), "this browser" said "this phone", and the Kotlin core's.
import Foundation

/** What a paired computer is called before it gave a name (desktop/src/machines.ts `YOUR_COMPUTER`). */
let YOUR_COMPUTER = "your computer"

/** The words the owner reads about the paired computer called `label`. */
struct PairedWords {
	let label: String

	/** The label at the start of a sentence. */
	var atStart: String { label == YOUR_COMPUTER ? "Your computer" : label }

	func peer(_ reason: PeerClosed.Reason) -> String {
		switch reason {
		case .absent: "\(atStart) does not answer: it is off, asleep, or Pine is closed. This phone keeps trying, and connects when \(label) is back."
		case .noPath: "\(atStart) is there, but no direct connection could be made from this network. Try another network (another Wi-Fi, or your phone's data); this phone keeps trying meanwhile."
		case .limits: "The meeting service is over its limits for now. Try again later; this phone keeps trying meanwhile."
		case .noService: "Could not connect to \(label). The meeting service could not be reached. Check the network, then try again."
		}
	}

	func changed(was: String, seen: String) -> String {
		"The host key of \(label) changed: it was \(was), it is now \(seen). Someone may stand between this phone and \(label). Forget it here, then open Pine on \(label) and add this device again."
	}

	var notKnown: String { "This phone is no longer known to \(label). Open Pine on \(label) and add this device again." }

	var cut: String { "Could not connect to \(label). The connection to the computer closed before authentication finished." }
}

/** Fast first-attempt ICE/signaling budget before retrying with the full `meet`. */
private let FAST_MEET: Duration = .seconds(8)
/** Fast first-attempt native Ed25519 handshake budget (normal handshakes complete in <300ms). */
private let FAST_HANDSHAKE: Duration = .seconds(5)
/** Retry native Ed25519 handshake budget (never reuse the 60s SSH `answerDuration`). */
private let NATIVE_HANDSHAKE: Duration = .seconds(10)

extension Remote {
	/**
	 * The daemon of a paired computer, through its meeting service, over the native two-channel
	 * `pine-access-v2` protocol (zero SSH framing, zero daemon token on the wire).
	 */
	public func connect(paired computer: PairedComputer, cancel: ConnectCancel? = nil, fast: Bool = false) async throws -> RemoteService {
		let label = computer.name ?? YOUR_COMPUTER
		let words = PairedWords(label: label)
		let host = computer.host
		guard pairedFingerprint(computer.id) != nil else { throw RemoteError("ssh", "This phone has nothing kept for that paired computer: pair it again from the Pine app.") }
		let peerMeet = fast ? min(meet, FAST_MEET) : meet
		let nativeHandshake = fast ? min(answerDuration, FAST_HANDSHAKE) : min(answerDuration, NATIVE_HANDSHAKE)

		let nativePair: NativeChannelPair
		do {
			nativePair = try await openNativePeer(service: computer.service, id: computer.id, within: peerMeet, route: route, cancel: cancel)
		} catch let e as PeerClosed {
			throw RemoteError("ssh", words.peer(e.reason), passing: true)
		} catch {
			throw RemoteError("ssh", words.cut, passing: true)
		}

		let client = try await NativeAccessClient.connect(
			pair: nativePair,
			machineId: computer.id,
			host: host,
			label: label,
			key: key,
			readLimit: readDuration,
			handshakeLimit: nativeHandshake,
			cancel: cancel
		)
		let started: Bool
		if let b = client.info["started"] as? Bool {
			started = b
		} else if let s = client.info["started"] as? String {
			started = !s.isEmpty
		} else {
			started = false
		}
		let rawHome = client.info["home"] as? String ?? ""
		let home = rawHome.isEmpty ? "~/.pine" : rawHome
		let version = client.info["version"] as? String
		return RemoteService(host: host, label: label, started: started, home: home, version: version, native: client)
	}
}
