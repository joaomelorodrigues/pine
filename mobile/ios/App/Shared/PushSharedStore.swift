// App Group shared store & zero-dependency CryptoKit E2E decryptor shared by the main iOS app
// (`App`) and the Notification Service Extension (`PineNotifyService`).
// Uses hardware-encrypted iOS Data Protection (`completeUntilFirstUserAuthentication`, excluded
// from iCloud backups) inside `group.<bundleId>` so the NSE stays well under its 24 MB memory cap
// and decrypts notifications reliably even while the device is locked after first unlock.
import CryptoKit
import Foundation

struct PushHostRoute: Codable, Equatable {
	let machineId: String
	let service: String
	let hostPushKey: String
}

enum PushSharedStore {
	private static let keyFileName = "push-key-x25519.bin"
	private static let keyDirName = "push-vault"
	private static let enabledKey = "pine_push_enabled"
	private static let liveKey = "pine_push_live_activities"
	private static let tokenKey = "pine_push_apns_token"
	private static let liveStartTokenKey = "pine_push_live_start_token"
	private static let routesKey = "pine_push_host_routes"
	private static let envelopeInfo = Data("pine-push-v1".utf8)
	private static let lock = NSLock()

	/// Resolves `group.<mainBundleId>` identically from both the main app and any `.appex` extension.
	static var appGroupId: String {
		let raw = Bundle.main.bundleIdentifier ?? "dev.pmndre.pine"
		let base: String
		if Bundle.main.bundleURL.pathExtension == "appex", let dot = raw.lastIndex(of: ".") {
			base = String(raw[..<dot])
		} else {
			base = raw
		}
		return "group.\(base)"
	}

	private static var defaults: UserDefaults {
		UserDefaults(suiteName: appGroupId) ?? .standard
	}

	private static var keyFileURL: URL? {
		let base = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupId)
			?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
		return base?
			.appendingPathComponent(keyDirName, isDirectory: true)
			.appendingPathComponent(keyFileName)
	}

	static var isEnabled: Bool {
		get { defaults.bool(forKey: enabledKey) }
		set { defaults.set(newValue, forKey: enabledKey) }
	}

	static var liveActivitiesEnabled: Bool {
		get {
			if defaults.object(forKey: liveKey) == nil { return true }
			return defaults.bool(forKey: liveKey)
		}
		set { defaults.set(newValue, forKey: liveKey) }
	}

	static var apnsToken: String? {
		get { defaults.string(forKey: tokenKey) }
		set {
			if let v = newValue?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty {
				defaults.set(v, forKey: tokenKey)
			} else {
				defaults.removeObject(forKey: tokenKey)
			}
		}
	}

	static var liveStartToken: String? {
		get { defaults.string(forKey: liveStartTokenKey) }
		set {
			if let v = newValue?.trimmingCharacters(in: .whitespacesAndNewlines), !v.isEmpty {
				defaults.set(v, forKey: liveStartTokenKey)
			} else {
				defaults.removeObject(forKey: liveStartTokenKey)
			}
		}
	}

	static func saveHostRoute(_ route: PushHostRoute) {
		var all = loadHostRoutes()
		all[route.machineId] = route
		if let data = try? JSONEncoder().encode(all) {
			defaults.set(data, forKey: routesKey)
		}
	}

	static func hostRoute(machineId: String) -> PushHostRoute? {
		guard !machineId.isEmpty else { return nil }
		return loadHostRoutes()[machineId]
	}

	private static func loadHostRoutes() -> [String: PushHostRoute] {
		guard let data = defaults.data(forKey: routesKey),
		      let decoded = try? JSONDecoder().decode([String: PushHostRoute].self, from: data) else {
			return [:]
		}
		return decoded
	}

	/// Loads or generates the persistent 32-byte X25519 private key in the shared App Group container.
	static func loadOrCreatePrivateKey() throws -> Curve25519.KeyAgreement.PrivateKey {
		lock.lock()
		defer { lock.unlock() }
		guard let url = keyFileURL else {
			throw NSError(domain: "PinePush", code: 1, userInfo: [NSLocalizedDescriptionKey: "Missing App Group container"])
		}
		if let existing = try? Data(contentsOf: url), existing.count == 32 {
			return try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: existing)
		}
		let dir = url.deletingLastPathComponent()
		try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
		let fresh = Curve25519.KeyAgreement.PrivateKey()
		try fresh.rawRepresentation.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
		try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
		var res = URLResourceValues()
		res.isExcludedFromBackup = true
		var mutableUrl = url
		try? mutableUrl.setResourceValues(res)
		return fresh
	}

	static func publicKeyBase64Url() throws -> String {
		let key = try loadOrCreatePrivateKey()
		return encodeBase64Url(key.publicKey.rawRepresentation)
	}

	/// Decrypts a `pine-push-v1` sealed envelope using the shared X25519 private key.
	static func decryptEnvelope(recipientId: String, sealed: String) -> Data? {
		guard let raw = decodeBase64Url(sealed), raw.count >= 1 + 32 + 12 + 16 else { return nil }
		guard raw[raw.startIndex] == 1 else { return nil }
		guard let priv = try? loadOrCreatePrivateKey() else { return nil }

		let ephStart = raw.startIndex + 1
		let nonceStart = ephStart + 32
		let ctStart = nonceStart + 12
		let tagStart = raw.endIndex - 16

		let ephPubRaw = raw[ephStart..<nonceStart]
		let nonceBytes = raw[nonceStart..<ctStart]
		let ciphertext = raw[ctStart..<tagStart]
		let tag = raw[tagStart..<raw.endIndex]

		do {
			let ephPub = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: ephPubRaw)
			let shared = try priv.sharedSecretFromKeyAgreement(with: ephPub)
			var salt = Data(capacity: 64)
			salt.append(ephPubRaw)
			salt.append(priv.publicKey.rawRepresentation)
			let symKey = shared.hkdfDerivedSymmetricKey(
				using: SHA256.self,
				salt: salt,
				sharedInfo: envelopeInfo,
				outputByteCount: 32
			)
			let nonce = try AES.GCM.Nonce(data: nonceBytes)
			let box = try AES.GCM.SealedBox(nonce: nonce, ciphertext: ciphertext, tag: tag)
			return try AES.GCM.open(box, using: symKey, authenticating: Data(recipientId.utf8))
		} catch {
			return nil
		}
	}

	static func encodeBase64Url(_ data: Data) -> String {
		data.base64EncodedString()
			.replacingOccurrences(of: "+", with: "-")
			.replacingOccurrences(of: "/", with: "_")
			.replacingOccurrences(of: "=", with: "")
	}

	static func decodeBase64Url(_ value: String) -> Data? {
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
