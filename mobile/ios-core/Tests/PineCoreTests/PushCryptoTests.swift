// Unit tests for E2E push encryption (`pine-push-v1`) and signed inline actions (`pine-push-action-v1`).
import Crypto
import Foundation
import XCTest
@testable import PineCore

private final class MemorySecretStore: SecretStore, @unchecked Sendable {
	private var map: [String: Data] = [:]
	private let lock = NSLock()

	func read(_ name: String) throws -> Data? {
		lock.lock(); defer { lock.unlock() }
		return map[name]
	}

	func write(_ name: String, _ value: Data) throws {
		lock.lock(); defer { lock.unlock() }
		map[name] = value
	}

	func remove(_ name: String) throws {
		lock.lock(); defer { lock.unlock() }
		map.removeValue(forKey: name)
	}
}

final class PushCryptoTests: XCTestCase {
	func testSealAndOpenRoundTrip() throws {
		let store = MemorySecretStore()
		let pair = PushKeyPair(store)
		let pub = try pair.publicKey()
		let payload = Data(#"{"kind":"alert","id":"ap-1","title":"dev","body":"Run tests"}"#.utf8)

		let sealed = try PushEnvelope.seal(recipientPublicKeyB64: pub, recipientId: "device-42", plaintext: payload)
		let opened = try pair.open(recipientId: "device-42", sealed: sealed)
		XCTAssertEqual(opened, payload)

		// Cross-platform vector sealed by Node `src/push-crypto.ts` (guards HKDF salt & wire format parity).
		let nodePriv = try XCTUnwrap(PushBase64Url.decode("CNutVuVRAm6ueqBWtHNa2u7P0Ps4xmsOS8ot1o5yOGw"))
		let nodeKey = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: nodePriv)
		let nodeOpened = try PushEnvelope.open(
			privateKey: nodeKey,
			recipientId: "device-interop-1",
			sealed: "AatvcH_H34hJjbmz-vls8MO8qXLgXK6aDX7oMBspyQM9N-nI0_uaVLsGGF8E1hHpwEsopuSBOw9jshuQhOXty9B5H-0uGGBoknVtibqmskIV"
		)
		XCTAssertEqual(String(data: nodeOpened, encoding: .utf8), #"{"hello":"pine-ios"}"#)
	}

	func testOpenRejectsWrongRecipientId() throws {
		let store = MemorySecretStore()
		let pair = PushKeyPair(store)
		let sealed = try PushEnvelope.seal(
			recipientPublicKeyB64: try pair.publicKey(),
			recipientId: "device-A",
			plaintext: Data("secret".utf8)
		)
		XCTAssertThrowsError(try pair.open(recipientId: "device-B", sealed: sealed)) { err in
			XCTAssertEqual(err as? PushCryptoError, .decryptionFailed)
		}
	}

	func testOpenRejectsTamperedCiphertext() throws {
		let store = MemorySecretStore()
		let pair = PushKeyPair(store)
		let sealed = try PushEnvelope.seal(
			recipientPublicKeyB64: try pair.publicKey(),
			recipientId: "device-A",
			plaintext: Data("secret".utf8)
		)
		var bytes = try XCTUnwrap(PushBase64Url.decode(sealed))
		bytes[bytes.count - 1] ^= 0xff
		let tampered = PushBase64Url.encode(bytes)
		XCTAssertThrowsError(try pair.open(recipientId: "device-A", sealed: tampered)) { err in
			XCTAssertEqual(err as? PushCryptoError, .decryptionFailed)
		}
	}

	func testKeyPairPersistsAcrossInstances() throws {
		let store = MemorySecretStore()
		let first = try PushKeyPair(store).publicKey()
		let second = try PushKeyPair(store).publicKey()
		XCTAssertEqual(first, second)
	}

	func testSignedActionRequestVerifiesWithDevicePublicKey() throws {
		let phoneStore = MemorySecretStore()
		let hostStore = MemorySecretStore()
		let device = DeviceKey(phoneStore)
		let hostKeys = PushKeyPair(hostStore)

		let action: [String: Any] = ["kind": "approval", "id": "ap-9", "allow": true, "always": false]
		let reqBytes = try PushEnvelope.buildSignedActionRequest(
			device: device,
			machineId: "m-1",
			hostPushKey: try hostKeys.publicKey(),
			action: action,
			nowMs: 1_700_000_000_000
		)
		let obj = try XCTUnwrap(JSONSerialization.jsonObject(with: reqBytes) as? [String: Any])
		XCTAssertEqual(obj["machineId"] as? String, "m-1")
		XCTAssertEqual(obj["deviceId"] as? String, try device.deviceId())

		let sealed = try XCTUnwrap(obj["sealed"] as? String)
		let opened = try hostKeys.open(recipientId: "m-1", sealed: sealed)
		let env = try XCTUnwrap(JSONSerialization.jsonObject(with: opened) as? [String: Any])
		XCTAssertEqual(env["v"] as? Int, 1)
		XCTAssertEqual(env["machineId"] as? String, "m-1")
		XCTAssertEqual(env["deviceId"] as? String, try device.deviceId())
		XCTAssertEqual(env["exp"] as? Int64, 1_700_000_120_000)
		XCTAssertEqual((env["nonce"] as? String)?.count, 32)
		let act = try XCTUnwrap(env["action"] as? [String: Any])
		XCTAssertEqual(act["kind"] as? String, "approval")
		XCTAssertEqual(act["id"] as? String, "ap-9")
		XCTAssertEqual(act["allow"] as? Bool, true)
		XCTAssertEqual(act["always"] as? Bool, false)

		let sig = try XCTUnwrap(obj["sig"] as? String)
		let sigBytes = try XCTUnwrap(PushBase64Url.decode(sig))
		XCTAssertEqual(sigBytes.count, 64)

		// Extract raw 32-byte Ed25519 public key from the OpenSSH blob and verify `pine-push-action-v1` signature.
		let blob = try device.publicKeyBlob()
		let rawPub = blob.suffix(32)
		let verifyKey = try Curve25519.Signing.PublicKey(rawRepresentation: rawPub)
		let hash = SHA256.hash(data: Data(sealed.utf8)).map { String(format: "%02x", $0) }.joined()
		let msg = Data("pine-push-action-v1\nm-1\n\(hash)".utf8)
		XCTAssertTrue(verifyKey.isValidSignature(sigBytes, for: msg))
	}
}
