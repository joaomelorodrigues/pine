// End-to-end encryption for Pine mobile push notifications (`pine-push-v1`) and signed background
// inline action requests (`pine-push-action-v1`). Wire-compatible with `src/push-crypto.ts` and
// `mobile/core/.../PushCrypto.kt`:
//   - Key exchange: X25519 ephemeral-static ECDH (`Curve25519.KeyAgreement`)
//   - KDF: HKDF-SHA256, salt = ephPub(32), info = "pine-push-v1"
//   - AEAD: AES-256-GCM, nonce = 12B, AAD = utf8(recipientId)
//   - Envelope: base64url(0x01 || ephPub(32) || nonce(12) || ciphertext || tag(16))
import Crypto
import Foundation

public enum PushCryptoError: Error, Equatable, CustomStringConvertible {
	case invalidPublicKey
	case invalidEnvelope
	case unsupportedVersion(UInt8)
	case decryptionFailed

	public var description: String {
		switch self {
		case .invalidPublicKey: return "Invalid X25519 public key"
		case .invalidEnvelope: return "Invalid push envelope"
		case let .unsupportedVersion(v): return "Unsupported push envelope version: \(v)"
		case .decryptionFailed: return "Push envelope authentication failed"
		}
	}
}

public enum PushBase64Url {
	public static func encode(_ data: Data) -> String {
		data.base64EncodedString()
			.replacingOccurrences(of: "+", with: "-")
			.replacingOccurrences(of: "/", with: "_")
			.replacingOccurrences(of: "=", with: "")
	}

	public static func decode(_ value: String) -> Data? {
		var s = value.trimmingCharacters(in: .whitespacesAndNewlines)
			.replacingOccurrences(of: "-", with: "+")
			.replacingOccurrences(of: "_", with: "/")
		let rem = s.count % 4
		if rem == 2 { s += "==" }
		else if rem == 3 { s += "=" }
		else if rem == 1 { return nil }
		return Data(base64Encoded: s)
	}
}

/**
 * The phone's persistent X25519 key pair for E2E push notification decryption.
 * Stored in the shared SecretStore so both the main app and `PineNotifyService` (NSE) can read it.
 */
public final class PushKeyPair: @unchecked Sendable {
	private static let storageName = "push-key-x25519"
	private let store: SecretStore
	private let lock = NSLock()
	private var rawPrivate: Data?

	public init(_ store: SecretStore) {
		self.store = store
	}

	private func key() throws -> Curve25519.KeyAgreement.PrivateKey {
		lock.lock()
		defer { lock.unlock() }
		if let existing = rawPrivate {
			return try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: existing)
		}
		if let stored = try store.read(Self.storageName), stored.count == 32 {
			rawPrivate = stored
			return try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: stored)
		}
		let fresh = Curve25519.KeyAgreement.PrivateKey()
		let raw = fresh.rawRepresentation
		try store.write(Self.storageName, raw)
		rawPrivate = raw
		return fresh
	}

	/** Base64url-encoded 32-byte raw X25519 public key (sent to the daemon on device registration). */
	public func publicKey() throws -> String {
		PushBase64Url.encode(try key().publicKey.rawRepresentation)
	}

	/** Decrypts and authenticates a `pine-push-v1` sealed envelope addressed to `recipientId`. */
	public func open(recipientId: String, sealed: String) throws -> Data {
		try PushEnvelope.open(privateKey: try key(), recipientId: recipientId, sealed: sealed)
	}
}

public enum PushEnvelope {
	public static let version: UInt8 = 1
	private static let info = Data("pine-push-v1".utf8)
	private static let headerSize = 1 + 32 + 12
	private static let tagSize = 16

	/** Seals `plaintext` for a recipient's raw 32-byte X25519 public key (base64url) bound to `recipientId`. */
	public static func seal(recipientPublicKeyB64: String, recipientId: String, plaintext: Data) throws -> String {
		guard let recipientRaw = PushBase64Url.decode(recipientPublicKeyB64), recipientRaw.count == 32 else {
			throw PushCryptoError.invalidPublicKey
		}
		let recipientPub = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: recipientRaw)
		let ephemeral = Curve25519.KeyAgreement.PrivateKey()
		let ephPubRaw = ephemeral.publicKey.rawRepresentation

		let shared = try ephemeral.sharedSecretFromKeyAgreement(with: recipientPub)
		let symKey = shared.hkdfDerivedSymmetricKey(
			using: SHA256.self,
			salt: ephPubRaw,
			sharedInfo: info,
			outputByteCount: 32
		)

		let nonce = AES.GCM.Nonce()
		let sealed = try AES.GCM.seal(plaintext, using: symKey, nonce: nonce, authenticating: Data(recipientId.utf8))

		var out = Data(capacity: headerSize + sealed.ciphertext.count + tagSize)
		out.append(version)
		out.append(ephPubRaw)
		out.append(contentsOf: nonce)
		out.append(sealed.ciphertext)
		out.append(sealed.tag)
		return PushBase64Url.encode(out)
	}

	/** Opens a `pine-push-v1` sealed envelope using the recipient's X25519 private key. */
	public static func open(privateKey: Curve25519.KeyAgreement.PrivateKey, recipientId: String, sealed: String) throws -> Data {
		guard let raw = PushBase64Url.decode(sealed), raw.count >= headerSize + tagSize else {
			throw PushCryptoError.invalidEnvelope
		}
		let ver = raw[raw.startIndex]
		guard ver == version else { throw PushCryptoError.unsupportedVersion(ver) }

		let ephStart = raw.startIndex + 1
		let nonceStart = ephStart + 32
		let ctStart = nonceStart + 12
		let tagStart = raw.endIndex - tagSize

		let ephPubRaw = raw[ephStart..<nonceStart]
		let nonceBytes = raw[nonceStart..<ctStart]
		let ciphertext = raw[ctStart..<tagStart]
		let tag = raw[tagStart..<raw.endIndex]

		let ephPub = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: ephPubRaw)
		let shared = try privateKey.sharedSecretFromKeyAgreement(with: ephPub)
		let symKey = shared.hkdfDerivedSymmetricKey(
			using: SHA256.self,
			salt: ephPubRaw,
			sharedInfo: info,
			outputByteCount: 32
		)

		do {
			let nonce = try AES.GCM.Nonce(data: nonceBytes)
			let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
			return try AES.GCM.open(box, using: symKey, authenticating: Data(recipientId.utf8))
		} catch {
			throw PushCryptoError.decryptionFailed
		}
	}

	/** Computes the `pine-push-action-v1` Ed25519 signature over a sealed inline action request. */
	public static func signAction(
		device: DeviceKey,
		machineId: String,
		sealed: String
	) throws -> String {
		let hash = SHA256.hash(data: Data(sealed.utf8)).map { String(format: "%02x", $0) }.joined()
		let message = "pine-push-action-v1\n\(machineId)\n\(hash)"
		let sig = try device.signEd25519(Data(message.utf8))
		return PushBase64Url.encode(sig)
	}

	/** Builds the JSON body for `POST <service>/push/action` (E2E-sealed `PushActionEnvelope` + Ed25519-signed). */
	public static func buildSignedActionRequest(
		device: DeviceKey,
		machineId: String,
		hostPushKey: String,
		action: [String: Any],
		nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
	) throws -> Data {
		let deviceId = try device.deviceId()
		var nonceBytes = [UInt8](repeating: 0, count: 16)
		for i in 0..<nonceBytes.count { nonceBytes[i] = UInt8.random(in: 0...255) }
		let nonceHex = nonceBytes.map { String(format: "%02x", $0) }.joined()
		let envelope: [String: Any] = [
			"v": 1,
			"machineId": machineId,
			"deviceId": deviceId,
			"nonce": nonceHex,
			"exp": nowMs + 120_000,
			"action": action,
		]
		let plaintext = try JSONSerialization.data(withJSONObject: envelope)
		let sealed = try seal(recipientPublicKeyB64: hostPushKey, recipientId: machineId, plaintext: plaintext)
		let sig = try signAction(device: device, machineId: machineId, sealed: sealed)
		let obj: [String: Any] = [
			"machineId": machineId,
			"deviceId": deviceId,
			"sealed": sealed,
			"sig": sig,
		]
		return try JSONSerialization.data(withJSONObject: obj)
	}
}
