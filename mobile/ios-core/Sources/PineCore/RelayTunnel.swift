// End-to-end encrypted WebSocket relay fallback (`pine-relay-v1`) for iOS / macOS (`CryptoKit`).
// Wire-compatible byte-for-byte with `src/access/relay-tunnel.ts` (Node daemon),
// `web/src/relay-tunnel.ts` (WebCrypto), and `RelayTunnel.kt` (Android):
//   - Handshake:
//       Client -> Host (33 B):  [0x01][clientEphPub(32)]
//       Host -> Client (148 B): [0x01][hostEphPub(32)][hostEd25519Blob(51)][hostSig(64)]
//       Verify SHA-256(hostEd25519Blob) == expectedMachineId and Ed25519 signature over
//       "pine-relay-v1\n<machineId>\n" || clientEphPub || hostEphPub before deriving keys.
//   - Key derivation:
//       shared = X25519(clientEphPriv, hostEphPub) (reject all-zero)
//       salt   = SHA-256(transcript)
//       km     = HKDF-SHA256(ikm: shared, salt, info: "pine-relay-v1 keys", len: 88)
//       c2sKey = km[0..<32], s2cKey = km[32..<64], c2sIv = km[64..<76], s2cIv = km[76..<88]
//   - Records (one binary WebSocket frame per record):
//       [u8 channel (0=control, 1=bulk)][u64be seq][ciphertext][16B AES-256-GCM tag]
//       nonce = ivBase XOR [0, 0, 0, 0, u64be(seq)], AAD = frame[0..<9]
import Crypto
import Foundation

let RELAY_VERSION: UInt8 = 1
let RELAY_SERVER_HELLO_BYTES = 1 + 32 + 51 + 64
let RELAY_CH_CONTROL: UInt8 = 0
let RELAY_CH_BULK: UInt8 = 1
let RELAY_HEADER_BYTES = 9
let RELAY_TAG_BYTES = 16
let RELAY_MAX_PLAINTEXT = 64 * 1024
let RELAY_MAX_RECORD_BYTES = RELAY_HEADER_BYTES + RELAY_MAX_PLAINTEXT + RELAY_TAG_BYTES
let RELAY_FALLBACK_DURATION: Duration = .milliseconds(4500)
private let RELAY_HKDF_INFO = Data("pine-relay-v1 keys".utf8)

func relayHandshakeTranscript(machineId: String, clientEphPub: Data, hostEphPub: Data) -> Data {
	var out = Data("pine-relay-v1\n\(machineId)\n".utf8)
	out.append(clientEphPub)
	out.append(hostEphPub)
	return out
}

func relayHeader(channel: UInt8, seq: UInt64) -> Data {
	var out = Data(capacity: RELAY_HEADER_BYTES)
	out.append(channel)
	var be = seq.bigEndian
	withUnsafeBytes(of: &be) { out.append(contentsOf: $0) }
	return out
}

func relayNonce(ivBase: [UInt8], seq: UInt64) throws -> AES.GCM.Nonce {
	var nonce = ivBase
	var be = seq.bigEndian
	withUnsafeBytes(of: &be) { bytes in
		for i in 0..<8 {
			nonce[4 + i] ^= bytes[i]
		}
	}
	return try AES.GCM.Nonce(data: nonce)
}

func encryptRelayRecord(key: SymmetricKey, ivBase: [UInt8], channel: UInt8, seq: UInt64, plaintext: Data) throws -> Data {
	guard plaintext.count <= RELAY_MAX_PLAINTEXT else {
		throw HTTPTrouble("Relay record plaintext exceeds limit.")
	}
	let header = relayHeader(channel: channel, seq: seq)
	let nonce = try relayNonce(ivBase: ivBase, seq: seq)
	let sealed = try AES.GCM.seal(plaintext, using: key, nonce: nonce, authenticating: header)
	var out = Data(capacity: RELAY_HEADER_BYTES + sealed.ciphertext.count + RELAY_TAG_BYTES)
	out.append(header)
	out.append(sealed.ciphertext)
	out.append(sealed.tag)
	return out
}

func decryptRelayRecord(key: SymmetricKey, ivBase: [UInt8], expectedSeq: UInt64, frame: Data) throws -> (channel: UInt8, plaintext: Data) {
	guard frame.count >= RELAY_HEADER_BYTES + RELAY_TAG_BYTES, frame.count <= RELAY_MAX_RECORD_BYTES else {
		throw HTTPTrouble("Invalid relay record size.")
	}
	let base = frame.startIndex
	let channel = frame[base]
	guard channel == RELAY_CH_CONTROL || channel == RELAY_CH_BULK else {
		throw HTTPTrouble("Invalid relay channel.")
	}
	var seq: UInt64 = 0
	for i in 0..<8 {
		seq = (seq << 8) | UInt64(frame[base + 1 + i])
	}
	guard seq == expectedSeq else {
		throw HTTPTrouble("Relay sequence mismatch.")
	}
	let header = frame[base..<(base + RELAY_HEADER_BYTES)]
	let ctStart = base + RELAY_HEADER_BYTES
	let tagStart = frame.endIndex - RELAY_TAG_BYTES
	let ciphertext = frame[ctStart..<tagStart]
	let tag = frame[tagStart..<frame.endIndex]
	let nonce = try relayNonce(ivBase: ivBase, seq: seq)
	let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
	let plain = try AES.GCM.open(box, using: key, authenticating: header)
	return (channel, plain)
}

/**
 * End-to-end encrypted WebSocket relay session carrying both `pine-control` (channel 0) and
 * `pine-bulk` (channel 1) over a single `URLSessionWebSocketTask`. Owns the task and session
 * once handed over from `NativeMeeting`.
 */
final class RelaySession: @unchecked Sendable {
	private let lock = NSLock()
	private let session: URLSession
	private let task: URLSessionWebSocketTask
	private let sendKey: SymmetricKey
	private let recvKey: SymmetricKey
	private let sendIv: [UInt8]
	private let recvIv: [UInt8]
	private var sendSeq: UInt64 = 0
	private var recvSeq: UInt64 = 0
	private var over = false
	private let sendTurn = Turn()
	private var recvTask: Task<Void, Never>?

	let controlStream: AsyncStream<[UInt8]>
	let bulkStream: AsyncStream<[UInt8]>
	private let controlContinuation: AsyncStream<[UInt8]>.Continuation
	private let bulkContinuation: AsyncStream<[UInt8]>.Continuation

	var isOpen: Bool { lock.withLock { !over } }

	private init(
		session: URLSession,
		task: URLSessionWebSocketTask,
		sendKey: SymmetricKey,
		recvKey: SymmetricKey,
		sendIv: [UInt8],
		recvIv: [UInt8]
	) {
		self.session = session
		self.task = task
		self.sendKey = sendKey
		self.recvKey = recvKey
		self.sendIv = sendIv
		self.recvIv = recvIv
		var cCont: AsyncStream<[UInt8]>.Continuation!
		var bCont: AsyncStream<[UInt8]>.Continuation!
		self.controlStream = AsyncStream { cCont = $0 }
		self.bulkStream = AsyncStream { bCont = $0 }
		self.controlContinuation = cCont
		self.bulkContinuation = bCont
		startReceiveLoop()
	}

	/** Runs the `pine-relay-v1` client handshake over `task` (already after `relay_ready`) pinned to `expectedMachineId`. */
	static func handshake(
		session: URLSession,
		task: URLSessionWebSocketTask,
		expectedMachineId: String
	) async throws -> RelaySession {
		let eph = Curve25519.KeyAgreement.PrivateKey()
		let clientEphPub = eph.publicKey.rawRepresentation
		var clientHello = Data(capacity: 1 + 32)
		clientHello.append(RELAY_VERSION)
		clientHello.append(clientEphPub)
		try await task.send(.data(clientHello))

		let msg = try await task.receive()
		guard case let .data(serverHello) = msg else {
			throw PeerClosed(.noPath, "Unexpected text frame during relay handshake.")
		}
		guard serverHello.count == RELAY_SERVER_HELLO_BYTES, serverHello[serverHello.startIndex] == RELAY_VERSION else {
			throw PeerClosed(.noPath, "Invalid relay server hello.")
		}
		let s = serverHello.startIndex
		let hostEphPub = Data(serverHello[(s + 1)..<(s + 33)])
		let hostBlob = Data(serverHello[(s + 33)..<(s + 84)])
		let hostSig = Data(serverHello[(s + 84)..<(s + 148)])

		guard blobKeyId(hostBlob) == expectedMachineId else {
			throw PeerClosed(.noPath, "Relay host identity mismatch.")
		}
		let transcript = relayHandshakeTranscript(machineId: expectedMachineId, clientEphPub: clientEphPub, hostEphPub: hostEphPub)
		guard verifyEd25519Blob(hostBlob, data: transcript, sig: hostSig) else {
			throw PeerClosed(.noPath, "Relay host signature verification failed.")
		}

		let peerXPub = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: hostEphPub)
		let shared = try eph.sharedSecretFromKeyAgreement(with: peerXPub)
		let zero = shared.withUnsafeBytes { bytes in bytes.allSatisfy { $0 == 0 } }
		guard !zero else {
			throw PeerClosed(.noPath, "Relay key agreement produced an invalid shared secret.")
		}
		let salt = Data(SHA256.hash(data: transcript))
		let derived = shared.hkdfDerivedSymmetricKey(
			using: SHA256.self,
			salt: salt,
			sharedInfo: RELAY_HKDF_INFO,
			outputByteCount: 88
		)
		let raw = derived.withUnsafeBytes { Data($0) }
		let sendKey = SymmetricKey(data: raw[0..<32])
		let recvKey = SymmetricKey(data: raw[32..<64])
		let sendIv = [UInt8](raw[64..<76])
		let recvIv = [UInt8](raw[76..<88])
		return RelaySession(session: session, task: task, sendKey: sendKey, recvKey: recvKey, sendIv: sendIv, recvIv: recvIv)
	}

	private func startReceiveLoop() {
		recvTask = Task.detached { [weak self] in
			while let self, self.isOpen {
				do {
					let message = try await self.task.receive()
					guard case let .data(frame) = message else {
						self.close()
						return
					}
					let seq = self.lock.withLock { () -> UInt64? in
						if self.over { return nil }
						let current = self.recvSeq
						self.recvSeq &+= 1
						return current
					}
					guard let seq else { return }
					let (channel, plain) = try decryptRelayRecord(key: self.recvKey, ivBase: self.recvIv, expectedSeq: seq, frame: frame)
					let bytes = [UInt8](plain)
					let cont: AsyncStream<[UInt8]>.Continuation? = self.lock.withLock {
						if self.over { return nil }
						return channel == RELAY_CH_CONTROL ? self.controlContinuation : self.bulkContinuation
					}
					cont?.yield(bytes)
				} catch {
					self.close()
					return
				}
			}
		}
	}

	private func sendChannel(_ channel: UInt8, bytes: [UInt8]) async throws {
		try await sendTurn.run {
			var offset = 0
			repeat {
				guard self.isOpen else { throw HTTPTrouble("Native access connection is closed.") }
				let n = min(RELAY_MAX_PLAINTEXT, bytes.count - offset)
				let slice = Data(bytes[offset..<(offset + n)])
				let seq = self.lock.withLock { () -> UInt64? in
					if self.over { return nil }
					let current = self.sendSeq
					self.sendSeq &+= 1
					return current
				}
				guard let seq else { throw HTTPTrouble("Native access connection is closed.") }
				let record = try encryptRelayRecord(key: self.sendKey, ivBase: self.sendIv, channel: channel, seq: seq, plaintext: slice)
				do {
					try await self.task.send(.data(record))
				} catch {
					self.close()
					throw HTTPTrouble("Native access connection is closed.")
				}
				offset += n
			} while offset < bytes.count
		}
	}

	func sendControl(_ bytes: [UInt8]) async throws {
		try await sendChannel(RELAY_CH_CONTROL, bytes: bytes)
	}

	func sendBulkFrame(_ frame: [UInt8]) async throws {
		try await sendChannel(RELAY_CH_BULK, bytes: frame)
	}

	func close() {
		let shouldClose = lock.withLock { () -> Bool in
			if over { return false }
			over = true
			return true
		}
		guard shouldClose else { return }
		recvTask?.cancel()
		recvTask = nil
		controlContinuation.finish()
		bulkContinuation.finish()
		task.cancel(with: .normalClosure, reason: nil)
		session.finishTasksAndInvalidate()
	}
}
