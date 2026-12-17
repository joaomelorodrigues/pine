import CryptoKit
import Darwin
import Foundation

// Direct bindings to iOS system libbz2 (`-lbz2` in OTHER_LDFLAGS) so we can extract official
// sherpa-onnx `.tar.bz2` model archives without adding a third-party dependency.
@_silgen_name("BZ2_bzReadOpen")
private func bz2ReadOpen(
	_ bzerror: UnsafeMutablePointer<Int32>,
	_ file: UnsafeMutablePointer<FILE>,
	_ verbosity: Int32,
	_ small: Int32,
	_ unused: UnsafeMutableRawPointer?,
	_ nUnused: Int32
) -> OpaquePointer?

@_silgen_name("BZ2_bzRead")
private func bz2Read(
	_ bzerror: UnsafeMutablePointer<Int32>,
	_ b: OpaquePointer,
	_ buf: UnsafeMutableRawPointer,
	_ len: Int32
) -> Int32

@_silgen_name("BZ2_bzReadGetUnused")
private func bz2ReadGetUnused(
	_ bzerror: UnsafeMutablePointer<Int32>,
	_ b: OpaquePointer,
	_ unused: UnsafeMutablePointer<UnsafeMutableRawPointer?>,
	_ nUnused: UnsafeMutablePointer<Int32>
)

@_silgen_name("BZ2_bzReadClose")
private func bz2ReadClose(_ bzerror: UnsafeMutablePointer<Int32>, _ b: OpaquePointer)

/// On-demand neural voice pack catalog, SHA-256-verified HTTPS downloader, and bounded on-device
/// storage manager for iOS (ADR 0012).
final class PineVoiceModels: @unchecked Sendable {
	enum Engine: String {
		case supertonic
		case piper
	}

	struct Artifact {
		let url: String
		let sha256: String
		let sizeBytes: Int64
		let isTarBz2: Bool
		let targetFileName: String?
	}

	struct PackSpec {
		let id: String
		let name: String
		let engine: Engine
		let languages: [String]
		let sizeBytes: Int64
		let estimatedDiskBytes: Int64
		let license: String
		let licenseNote: String?
		let artifacts: [Artifact]
		let requiredFiles: [String]
		let modelFile: String
		let lexiconFile: String
		let speakerId: Int
		let numSteps: Int
		let speed: Float

		func supportsLanguage(_ langTag: String?) -> Bool {
			guard let raw = langTag?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
				return true
			}
			let base = raw.lowercased().split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map(String.init) ?? raw.lowercased()
			return languages.contains(base)
		}
	}

	private struct DownloadState {
		var progress: Double
		var error: String?
		var active: Bool
	}

	static let systemId = "system"
	static let maxStorageBytes: Int64 = 300 * 1024 * 1024
	private static let maxDownloadBytes: Int64 = 200 * 1024 * 1024
	private static let maxUnpackedBytes: Int64 = 450 * 1024 * 1024
	private static let prefActiveKey = "pine.voice.activeModelId"
	private static let readyMarker = ".ready"
	private static let releaseBase = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models"

	static let catalog: [PackSpec] = [
		PackSpec(
			id: "supertonic-2",
			name: "Supertonic 2 (Multilingual)",
			engine: .supertonic,
			languages: ["fr", "en", "es", "pt", "ko"],
			sizeBytes: 84_692_981,
			estimatedDiskBytes: 100_000_000,
			license: "OpenRAIL-M",
			licenseNote: "Model weights carry Supertone OpenRAIL-M use restrictions; downloaded on demand.",
			artifacts: [
				Artifact(
					url: "\(releaseBase)/sherpa-onnx-supertonic-tts-int8-2026-03-06.tar.bz2",
					sha256: "8c74359f63edd5045d47747f65331f0f6dbcbc91d7e898dd756d631295fe3259",
					sizeBytes: 84_692_981,
					isTarBz2: true,
					targetFileName: nil
				),
			],
			requiredFiles: [
				"duration_predictor.int8.onnx",
				"text_encoder.int8.onnx",
				"vector_estimator.int8.onnx",
				"vocoder.int8.onnx",
				"tts.json",
				"unicode_indexer.bin",
				"voice.bin",
			],
			modelFile: "",
			lexiconFile: "",
			speakerId: 0,
			numSteps: 5,
			speed: 1.05
		),
		PackSpec(
			id: "supertonic-3",
			name: "Supertonic 3 (31 languages)",
			engine: .supertonic,
			languages: [
				"en", "fr", "de", "it", "es", "pt", "nl", "ja", "ko", "ar", "bg", "cs", "da", "el",
				"et", "fi", "hi", "hr", "hu", "id", "lt", "lv", "pl", "ro", "ru", "sk", "sl", "sv",
				"tr", "uk", "vi",
			],
			sizeBytes: 128_774_318,
			estimatedDiskBytes: 155_000_000,
			license: "OpenRAIL-M",
			licenseNote: "Model weights carry Supertone OpenRAIL-M use restrictions; downloaded on demand.",
			artifacts: [
				Artifact(
					url: "\(releaseBase)/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2",
					sha256: "82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427",
					sizeBytes: 128_774_318,
					isTarBz2: true,
					targetFileName: nil
				),
			],
			requiredFiles: [
				"duration_predictor.int8.onnx",
				"text_encoder.int8.onnx",
				"vector_estimator.int8.onnx",
				"vocoder.int8.onnx",
				"tts.json",
				"unicode_indexer.bin",
				"voice.bin",
			],
			modelFile: "",
			lexiconFile: "",
			speakerId: 0,
			numSteps: 5,
			speed: 1.05
		),
		PackSpec(
			id: "piper-fr-siwis",
			name: "Piper Français (Siwis)",
			engine: .piper,
			languages: ["fr"],
			sizeBytes: 20_914_888,
			estimatedDiskBytes: 22_000_000,
			license: "CC-BY 4.0",
			licenseNote: nil,
			artifacts: [
				Artifact(
					url: "\(releaseBase)/vits-piper-fr_FR-siwis-medium-int8.tar.bz2",
					sha256: "3909cff9b3cfd4820c66aa13bf554315c82e34899c161f0b446ece372bc4b5ec",
					sizeBytes: 20_914_888,
					isTarBz2: true,
					targetFileName: nil
				),
			],
			requiredFiles: ["fr_FR-siwis-medium.onnx", "tokens.txt"],
			modelFile: "fr_FR-siwis-medium.onnx",
			lexiconFile: "",
			speakerId: 0,
			numSteps: 0,
			speed: 1.0
		),
		PackSpec(
			id: "piper-en-lessac",
			name: "Piper English (Lessac)",
			engine: .piper,
			languages: ["en"],
			sizeBytes: 20_969_179 + 6_305_773,
			estimatedDiskBytes: 28_000_000,
			license: "Permissive",
			licenseNote: nil,
			artifacts: [
				Artifact(
					url: "\(releaseBase)/vits-piper-en_US-lessac-medium-int8.tar.bz2",
					sha256: "f1c6d0295cf16087b05f80fdca5b44daca5cd78e2c425d419a42ba34929805f9",
					sizeBytes: 20_969_179,
					isTarBz2: true,
					targetFileName: nil
				),
				Artifact(
					url: "\(releaseBase)/lexicon-en-us.txt",
					sha256: "8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a",
					sizeBytes: 6_305_773,
					isTarBz2: false,
					targetFileName: "lexicon-en-us.txt"
				),
			],
			requiredFiles: ["en_US-lessac-medium.onnx", "tokens.txt", "lexicon-en-us.txt"],
			modelFile: "en_US-lessac-medium.onnx",
			lexiconFile: "lexicon-en-us.txt",
			speakerId: 0,
			numSteps: 0,
			speed: 1.0
		),
	]

	private let rootDir: URL
	private let onChange: ([String: Any]) -> Void
	private let onActiveChanged: (String) -> Void
	private let lock = NSLock()
	private var states = [String: DownloadState]()
	private var tasks = [String: (token: UUID, task: Task<Void, Never>)]()
	private var _activeVoiceId: String = systemId

	init(
		onChange: @escaping ([String: Any]) -> Void,
		onActiveChanged: @escaping (String) -> Void
	) {
		self.onChange = onChange
		self.onActiveChanged = onActiveChanged
		let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
			?? FileManager.default.temporaryDirectory
		self.rootDir = appSupport.appendingPathComponent("pine/voice-models", isDirectory: true)
		self._activeVoiceId = Self.loadInitialActiveId(rootDir: rootDir)
		pruneStaleTempFiles()
	}

	var activeId: String {
		lock.lock()
		defer { lock.unlock() }
		return _activeVoiceId
	}

	func findPack(_ id: String) -> PackSpec? {
		Self.catalog.first { $0.id == id }
	}

	func installedDir(_ id: String) -> URL? {
		guard let spec = findPack(id) else { return nil }
		let dir = rootDir.appendingPathComponent(spec.id, isDirectory: true)
		return Self.isInstalled(spec, dir: dir) ? dir : nil
	}

	func installedPacks() -> [PackSpec] {
		Self.catalog.filter { installedDir($0.id) != nil }
	}

	func statusDict() -> [String: Any] {
		lock.lock()
		let active = _activeVoiceId
		let snapshotStates = states
		lock.unlock()

		var totalBytes: Int64 = 0
		var models = [[String: Any]]()
		for spec in Self.catalog {
			let dir = rootDir.appendingPathComponent(spec.id, isDirectory: true)
			let installed = Self.isInstalled(spec, dir: dir)
			let installedBytes = installed ? Self.directorySize(dir) : 0
			totalBytes += installedBytes
			let dl = snapshotStates[spec.id]
			let status: String
			if dl?.active == true { status = "downloading" }
			else if installed { status = "installed" }
			else if dl?.error != nil { status = "error" }
			else { status = "not_installed" }

			var item: [String: Any] = [
				"id": spec.id,
				"name": spec.name,
				"engine": spec.engine.rawValue,
				"languages": spec.languages,
				"sizeBytes": spec.sizeBytes,
				"installedBytes": installedBytes,
				"license": spec.license,
				"status": status,
			]
			if let note = spec.licenseNote { item["licenseNote"] = note }
			if status == "downloading" { item["progress"] = dl?.progress ?? 0.0 }
			if status == "error", let err = dl?.error { item["error"] = err }
			models.append(item)
		}
		return [
			"active": active,
			"totalBytes": totalBytes,
			"maxBytes": Self.maxStorageBytes,
			"models": models,
		]
	}

	func select(_ id: String) throws -> [String: Any] {
		let clean = id.trimmingCharacters(in: .whitespacesAndNewlines)
		if clean.isEmpty || clean == Self.systemId {
			setActive(Self.systemId)
			return emitStatus()
		}
		guard let spec = findPack(clean) else {
			throw VoiceModelError.message("Unknown voice pack: \(clean)")
		}
		guard installedDir(spec.id) != nil else {
			throw VoiceModelError.message("Voice pack \(spec.name) is not downloaded yet.")
		}
		setActive(spec.id)
		return emitStatus()
	}

	func startDownload(_ id: String) throws -> [String: Any] {
		let clean = id.trimmingCharacters(in: .whitespacesAndNewlines)
		guard let spec = findPack(clean) else {
			throw VoiceModelError.message("Unknown voice pack: \(id)")
		}
		var alreadyActive = false
		lock.lock()
		if installedDir(spec.id) != nil {
			states.removeValue(forKey: spec.id)
			lock.unlock()
			return emitStatus()
		}
		if states[spec.id]?.active == true {
			alreadyActive = true
		} else {
			let currentTotal = installedTotalBytes()
			let reserved = reservedDownloadBytesLocked(excluding: spec.id)
			if currentTotal + reserved + spec.estimatedDiskBytes > Self.maxStorageBytes {
				let limitMb = Self.maxStorageBytes / (1024 * 1024)
				states[spec.id] = DownloadState(
					progress: 0,
					error: "Voice storage cap (\(limitMb) MB) reached. Delete another installed voice first.",
					active: false
				)
				lock.unlock()
				return emitStatus()
			}
			let token = UUID()
			states[spec.id] = DownloadState(progress: 0, error: nil, active: true)
			let task = Task.detached(priority: .utility) { [weak self] () -> Void in
				guard let self else { return }
				await self.runDownload(spec, token: token)
			}
			tasks[spec.id] = (token: token, task: task)
		}
		lock.unlock()
		if alreadyActive { return statusDict() }
		return emitStatus()
	}

	func cancelDownload(_ id: String) -> [String: Any] {
		let clean = id.trimmingCharacters(in: .whitespacesAndNewlines)
		lock.lock()
		let entry = tasks.removeValue(forKey: clean)
		if states[clean]?.active == true {
			states.removeValue(forKey: clean)
		}
		lock.unlock()
		entry?.task.cancel()
		return emitStatus()
	}

	func deletePack(_ id: String) throws -> [String: Any] {
		let clean = id.trimmingCharacters(in: .whitespacesAndNewlines)
		guard let spec = findPack(clean) else {
			throw VoiceModelError.message("Unknown voice pack: \(id)")
		}
		lock.lock()
		let entry = tasks.removeValue(forKey: spec.id)
		states.removeValue(forKey: spec.id)
		let resetActive = _activeVoiceId == spec.id
		if resetActive { _activeVoiceId = Self.systemId }
		let fm = FileManager.default
		try? fm.removeItem(at: rootDir.appendingPathComponent(spec.id, isDirectory: true))
		removeStagingDirs(for: spec.id)
		lock.unlock()
		entry?.task.cancel()
		if resetActive {
			UserDefaults.standard.set(Self.systemId, forKey: Self.prefActiveKey)
			onActiveChanged(Self.systemId)
		}
		return emitStatus()
	}

	func shutdown() {
		lock.lock()
		let all = Array(tasks.values.map(\.task))
		tasks.removeAll()
		lock.unlock()
		all.forEach { $0.cancel() }
	}

	private func isCurrentTask(_ id: String, token: UUID) -> Bool {
		lock.withLock { tasks[id]?.token == token }
	}

	private func removeStagingDirs(for id: String) {
		let fm = FileManager.default
		let prefix = "\(id).staging"
		guard let children = try? fm.contentsOfDirectory(at: rootDir, includingPropertiesForKeys: nil) else { return }
		for child in children where child.lastPathComponent == prefix || child.lastPathComponent.hasPrefix("\(prefix)-") {
			try? fm.removeItem(at: child)
		}
	}

	private func runDownload(_ spec: PackSpec, token: UUID) async {
		let fm = FileManager.default
		let staging = rootDir.appendingPathComponent("\(spec.id).staging-\(token.uuidString)", isDirectory: true)
		let target = rootDir.appendingPathComponent(spec.id, isDirectory: true)
		let totalBytes = max(1, spec.artifacts.reduce(Int64(0)) { $0 + $1.sizeBytes })
		var completedBytes: Int64 = 0
		var lastEmitAt: CFAbsoluteTime = 0

		func reportProgress(_ fraction: Double, force: Bool = false) {
			let now = CFAbsoluteTimeGetCurrent()
			if !force && now - lastEmitAt < 0.18 { return }
			lastEmitAt = now
			let updated = lock.withLock { () -> Bool in
				guard tasks[spec.id]?.token == token else { return false }
				states[spec.id] = DownloadState(progress: min(0.99, max(0.0, fraction)), error: nil, active: true)
				return true
			}
			if updated { _ = emitStatus() }
		}

		do {
			try fm.createDirectory(at: rootDir, withIntermediateDirectories: true)
			var resourceValues = URLResourceValues()
			resourceValues.isExcludedFromBackup = true
			var mutableRoot = rootDir
			try? mutableRoot.setResourceValues(resourceValues)

			try? fm.removeItem(at: staging)
			try fm.createDirectory(at: staging, withIntermediateDirectories: true)

			for artifact in spec.artifacts {
				try Task.checkCancellation()
				let partUrl = staging.appendingPathComponent("download.part")
				let digest = try await downloadAndHash(artifact: artifact, dest: partUrl) { bytes in
					let frac = (Double(completedBytes + bytes) / Double(totalBytes)) * 0.90
					reportProgress(frac)
				}
				try Task.checkCancellation()
				if digest.lowercased() != artifact.sha256.lowercased() {
					throw VoiceModelError.message("SHA-256 verification failed for \(spec.name).")
				}
				completedBytes += artifact.sizeBytes

				if artifact.isTarBz2 {
					reportProgress(0.92, force: true)
					try Self.extractTarBz2Safely(archive: partUrl, destDir: staging)
					try? fm.removeItem(at: partUrl)
				} else {
					guard let destName = artifact.targetFileName else {
						throw VoiceModelError.message("Missing target file name for artifact.")
					}
					let dest = staging.appendingPathComponent(destName)
					try? fm.removeItem(at: dest)
					try fm.moveItem(at: partUrl, to: dest)
				}
			}

			try Task.checkCancellation()
			guard isCurrentTask(spec.id, token: token) else { throw CancellationError() }
			for rel in spec.requiredFiles {
				let path = staging.appendingPathComponent(rel).path
				guard let attrs = try? fm.attributesOfItem(atPath: path),
					let sz = attrs[.size] as? Int64, sz > 0 else {
					throw VoiceModelError.message("Incomplete voice pack: missing \(rel).")
				}
			}
			try "ok\n".write(to: staging.appendingPathComponent(Self.readyMarker), atomically: true, encoding: .utf8)

			let unpackedBytes = Self.directorySize(staging)
			var autoSelected = false
			try lock.withLock {
				guard tasks[spec.id]?.token == token, !Task.isCancelled else {
					throw CancellationError()
				}
				let existingBytes = Self.isInstalled(spec, dir: target) ? Self.directorySize(target) : 0
				if installedTotalBytes() - existingBytes + unpackedBytes > Self.maxStorageBytes {
					let limitMb = Self.maxStorageBytes / (1024 * 1024)
					throw VoiceModelError.message("Voice storage cap (\(limitMb) MB) reached. Delete another installed voice first.")
				}
				try? fm.removeItem(at: target)
				try fm.moveItem(at: staging, to: target)
				states.removeValue(forKey: spec.id)
				if _activeVoiceId == Self.systemId {
					_activeVoiceId = spec.id
					autoSelected = true
				}
			}
			if autoSelected {
				UserDefaults.standard.set(spec.id, forKey: Self.prefActiveKey)
				onActiveChanged(spec.id)
			}
			_ = emitStatus()
		} catch {
			try? fm.removeItem(at: staging)
			let isCancel = error is CancellationError
				|| (error as? URLError)?.code == .cancelled
				|| Task.isCancelled
			let owned = lock.withLock { () -> Bool in
				guard tasks[spec.id]?.token == token else { return false }
				if isCancel {
					states.removeValue(forKey: spec.id)
				} else {
					states[spec.id] = DownloadState(progress: 0, error: error.localizedDescription, active: false)
				}
				return true
			}
			if owned { _ = emitStatus() }
		}

		lock.withLock {
			if tasks[spec.id]?.token == token {
				_ = tasks.removeValue(forKey: spec.id)
			}
		}
	}

	private final class ChunkedDownloadDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
		private let dest: URL
		private let maxBytes: Int64
		private let onBytes: (Int64) -> Void
		private let stateLock = NSLock()
		private var handle: FileHandle?
		private var hasher = SHA256()
		private var total: Int64 = 0
		private var continuation: CheckedContinuation<String, Error>?
		private var failureError: Error?
		private var finished = false

		init(dest: URL, maxBytes: Int64, onBytes: @escaping (Int64) -> Void) {
			self.dest = dest
			self.maxBytes = maxBytes
			self.onBytes = onBytes
		}

		func start(url: URL) async throws -> String {
			let config = URLSessionConfiguration.ephemeral
			config.timeoutIntervalForRequest = 30
			config.timeoutIntervalForResource = 600
			let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
			let task = session.dataTask(with: url)

			return try await withTaskCancellationHandler {
				try await withCheckedThrowingContinuation { cont in
					stateLock.lock()
					self.continuation = cont
					stateLock.unlock()
					task.resume()
				}
			} onCancel: {
				task.cancel()
				session.invalidateAndCancel()
			}
		}

		private func fail(_ error: Error, task: URLSessionTask) {
			stateLock.lock()
			if failureError == nil { failureError = error }
			stateLock.unlock()
			task.cancel()
		}

		func urlSession(
			_ session: URLSession,
			task: URLSessionTask,
			willPerformHTTPRedirection response: HTTPURLResponse,
			newRequest request: URLRequest,
			completionHandler: @escaping (URLRequest?) -> Void
		) {
			guard request.url?.scheme?.lowercased() == "https" else {
				fail(VoiceModelError.message("Download redirected to a non-HTTPS address."), task: task)
				completionHandler(nil)
				return
			}
			completionHandler(request)
		}

		func urlSession(
			_ session: URLSession,
			dataTask: URLSessionDataTask,
			didReceive response: URLResponse,
			completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
		) {
			guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
				let code = (response as? HTTPURLResponse)?.statusCode ?? 0
				fail(VoiceModelError.message("Download failed (HTTP \(code))."), task: dataTask)
				completionHandler(.cancel)
				return
			}
			guard http.url?.scheme?.lowercased() == "https" else {
				fail(VoiceModelError.message("Download redirected to a non-HTTPS address."), task: dataTask)
				completionHandler(.cancel)
				return
			}
			do {
				FileManager.default.createFile(atPath: dest.path, contents: nil)
				let fh = try FileHandle(forWritingTo: dest)
				stateLock.lock()
				self.handle = fh
				stateLock.unlock()
				completionHandler(.allow)
			} catch {
				fail(error, task: dataTask)
				completionHandler(.cancel)
			}
		}

		func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
			stateLock.lock()
			guard !finished, let fh = handle else {
				stateLock.unlock()
				return
			}
			do {
				total += Int64(data.count)
				if total > maxBytes {
					stateLock.unlock()
					fail(VoiceModelError.message("Voice pack exceeded maximum download size."), task: dataTask)
					return
				}
				hasher.update(data: data)
				try fh.write(contentsOf: data)
				let currentTotal = total
				stateLock.unlock()
				onBytes(currentTotal)
			} catch {
				stateLock.unlock()
				fail(error, task: dataTask)
			}
		}

		func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
			stateLock.lock()
			if finished {
				stateLock.unlock()
				return
			}
			finished = true
			let fh = handle
			handle = nil
			let customErr = failureError
			let cont = continuation
			continuation = nil
			let digestHex: String?
			if customErr == nil && error == nil {
				let digest = hasher.finalize()
				digestHex = digest.map { String(format: "%02x", $0) }.joined()
			} else {
				digestHex = nil
			}
			stateLock.unlock()

			try? fh?.close()
			session.finishTasksAndInvalidate()

			if let customErr {
				cont?.resume(throwing: customErr)
			} else if let error {
				if (error as? URLError)?.code == .cancelled {
					cont?.resume(throwing: CancellationError())
				} else {
					cont?.resume(throwing: error)
				}
			} else if let digestHex {
				cont?.resume(returning: digestHex)
			} else {
				cont?.resume(throwing: VoiceModelError.message("Download ended without data."))
			}
		}
	}

	private func downloadAndHash(
		artifact: Artifact,
		dest: URL,
		onBytes: @escaping (Int64) -> Void
	) async throws -> String {
		guard artifact.url.hasPrefix("https://"), let url = URL(string: artifact.url) else {
			throw VoiceModelError.message("Only HTTPS downloads are allowed.")
		}
		let delegate = ChunkedDownloadDelegate(dest: dest, maxBytes: Self.maxDownloadBytes, onBytes: onBytes)
		return try await delegate.start(url: url)
	}

	private static func extractTarBz2Safely(archive: URL, destDir: URL) throws {
		guard let file = fopen(archive.path, "rb") else {
			throw VoiceModelError.message("Could not open downloaded voice archive.")
		}
		defer { fclose(file) }

		let reader = try Bz2TarReader(file: file)
		defer { reader.close() }

		let fm = FileManager.default
		let destCanonical = destDir.standardizedFileURL.path
		let basePrefix = destCanonical.hasSuffix("/") ? destCanonical : destCanonical + "/"
		var extractedBytes: Int64 = 0
		var pendingLongName: String?
		var pendingPaxPath: String?
		var pendingPaxSize: Int64?

		while true {
			try Task.checkCancellation()
			guard let header = try reader.readExact(512) else { break }
			if header.allSatisfy({ $0 == 0 }) { break }

			let typeFlag = header[156]
			let headerSize = try parseOctal(header[124..<136])
			let size = pendingPaxSize ?? headerSize
			let padded = ((size + 511) / 512) * 512

			// GNU longname ('L') and PAX extended header ('x') apply to the next entry.
			if typeFlag == UInt8(ascii: "L") || typeFlag == UInt8(ascii: "x") {
				guard size <= 1024 * 1024 else {
					throw VoiceModelError.message("Oversized tar metadata header.")
				}
				let metaBytes = size > 0 ? (try reader.readExact(Int(size)) ?? []) : []
				let padding = padded - size
				if padding > 0 { try reader.skip(padding) }
				if typeFlag == UInt8(ascii: "L") {
					let trimmed = metaBytes.prefix { $0 != 0 }
					pendingLongName = String(bytes: trimmed, encoding: .utf8)
				} else {
					let pax = parsePaxRecords(Data(metaBytes))
					if let p = pax.path { pendingPaxPath = p }
					if let s = pax.size { pendingPaxSize = s }
				}
				continue
			}

			// PAX global header ('g') — skip payload.
			if typeFlag == UInt8(ascii: "g") {
				try reader.skip(padded)
				continue
			}

			let name = parseCString(header[0..<100])
			let prefix = parseCString(header[345..<500])
			let fullRaw = pendingPaxPath ?? pendingLongName ?? (prefix.isEmpty ? name : "\(prefix)/\(name)")
			pendingLongName = nil
			pendingPaxPath = nil
			pendingPaxSize = nil

			let normalized = fullRaw.replacingOccurrences(of: "\\", with: "/").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
			let stripped: String
			if let slash = normalized.firstIndex(of: "/") {
				stripped = String(normalized[normalized.index(after: slash)...])
			} else {
				stripped = normalized
			}

			let isSkippedEspeak = stripped == "espeak-ng-data" || stripped.hasPrefix("espeak-ng-data/")
			if !isSkippedEspeak && (typeFlag == UInt8(ascii: "1") || typeFlag == UInt8(ascii: "2")) {
				throw VoiceModelError.message("Voice archive contained a symbolic or hard link.")
			}

			// Skip directories and bundled GPL espeak-ng-data.
			let isRegularFile = (typeFlag == 0 || typeFlag == UInt8(ascii: "0"))
			let skip = !isRegularFile || stripped.isEmpty || isSkippedEspeak

			if skip {
				try reader.skip(padded)
				continue
			}
			if stripped.contains("..") {
				throw VoiceModelError.message("Unsafe archive path: \(stripped)")
			}
			let outUrl = destDir.appendingPathComponent(stripped).standardizedFileURL
			guard outUrl.path.hasPrefix(basePrefix) else {
				throw VoiceModelError.message("Archive path escaped destination directory.")
			}

			try fm.createDirectory(at: outUrl.deletingLastPathComponent(), withIntermediateDirectories: true)
			fm.createFile(atPath: outUrl.path, contents: nil)
			let outHandle = try FileHandle(forWritingTo: outUrl)
			do {
				var remaining = size
				while remaining > 0 {
					try Task.checkCancellation()
					let toRead = Int(min(remaining, 65_536))
					guard let data = try reader.readExact(toRead) else {
						throw VoiceModelError.message("Unexpected end of voice archive.")
					}
					extractedBytes += Int64(data.count)
					if extractedBytes > maxUnpackedBytes {
						throw VoiceModelError.message("Voice pack exceeded maximum unpacked size.")
					}
					try outHandle.write(contentsOf: data)
					remaining -= Int64(data.count)
				}
				try outHandle.close()
			} catch {
				try? outHandle.close()
				throw error
			}
			let padding = padded - size
			if padding > 0 { try reader.skip(padding) }
		}
	}

	private final class Bz2TarReader {
		private let file: UnsafeMutablePointer<FILE>
		private var bz: OpaquePointer?
		private var eof = false

		init(file: UnsafeMutablePointer<FILE>) throws {
			self.file = file
			var bzErr: Int32 = 0
			guard let handle = bz2ReadOpen(&bzErr, file, 0, 0, nil, 0), bzErr == 0 else {
				throw VoiceModelError.message("Could not initialise bzip2 reader (\(bzErr)).")
			}
			self.bz = handle
		}

		func close() {
			if let handle = bz {
				var closeErr: Int32 = 0
				bz2ReadClose(&closeErr, handle)
				bz = nil
			}
		}

		private func advanceStreamIfMoreData() throws -> Bool {
			guard let handle = bz else { return false }
			var unusedErr: Int32 = 0
			var unusedPtr: UnsafeMutableRawPointer?
			var nUnused: Int32 = 0
			bz2ReadGetUnused(&unusedErr, handle, &unusedPtr, &nUnused)
			var savedUnused = [UInt8]()
			if unusedErr == 0, nUnused > 0, let ptr = unusedPtr {
				let buf = UnsafeBufferPointer(start: ptr.assumingMemoryBound(to: UInt8.self), count: Int(nUnused))
				savedUnused.append(contentsOf: buf)
			}
			var closeErr: Int32 = 0
			bz2ReadClose(&closeErr, handle)
			bz = nil

			if savedUnused.isEmpty {
				let nextChar = fgetc(file)
				if nextChar == EOF {
					return false
				}
				ungetc(nextChar, file)
			}

			var openErr: Int32 = 0
			let unusedCount = Int32(savedUnused.count)
			let nextHandle: OpaquePointer? = savedUnused.withUnsafeMutableBytes { raw in
				bz2ReadOpen(&openErr, file, 0, 0, raw.baseAddress, unusedCount)
			}
			guard let nextHandle, openErr == 0 else {
				throw VoiceModelError.message("Could not open concatenated bzip2 stream (\(openErr)).")
			}
			bz = nextHandle
			return true
		}

		func readExact(_ count: Int) throws -> [UInt8]? {
			if count == 0 { return [] }
			var out = [UInt8](repeating: 0, count: count)
			var offset = 0
			while offset < count {
				if eof || bz == nil {
					if offset == 0 { return nil }
					throw VoiceModelError.message("Unexpected end of voice archive.")
				}
				guard let handle = bz else { break }
				var bzErr: Int32 = 0
				let n: Int32 = out.withUnsafeMutableBytes { raw in
					guard let base = raw.baseAddress else { return 0 }
					return bz2Read(&bzErr, handle, base.advanced(by: offset), Int32(count - offset))
				}
				if bzErr != 0 && bzErr != 4 { // BZ_OK=0, BZ_STREAM_END=4
					throw VoiceModelError.message("bzip2 decompression error (\(bzErr)).")
				}
				if n > 0 { offset += Int(n) }
				if bzErr == 4 {
					if !(try advanceStreamIfMoreData()) {
						eof = true
					}
				} else if n == 0 {
					eof = true
				}
			}
			return out
		}

		func skip(_ count: Int64) throws {
			var rem = count
			while rem > 0 {
				let step = Int(min(rem, 65_536))
				guard let data = try readExact(step), !data.isEmpty else {
					throw VoiceModelError.message("Unexpected end of voice archive.")
				}
				rem -= Int64(data.count)
			}
		}
	}

	private static func parseCString(_ slice: ArraySlice<UInt8>) -> String {
		let bytes = slice.prefix { $0 != 0 }
		return String(bytes: bytes, encoding: .utf8) ?? ""
	}

	private static func parseOctal(_ slice: ArraySlice<UInt8>) throws -> Int64 {
		// GNU base-256 binary size extension (high bit set on first byte).
		if let first = slice.first, (first & 0x80) != 0 {
			var val: Int64 = 0
			for b in slice.dropFirst() {
				val = (val << 8) | Int64(b)
			}
			guard val >= 0 else {
				throw VoiceModelError.message("Invalid tar member size.")
			}
			return val
		}
		let s = parseCString(slice).trimmingCharacters(in: CharacterSet.whitespacesAndNewlines)
		if s.isEmpty { return 0 }
		guard s.allSatisfy({ $0 >= "0" && $0 <= "7" }), let val = Int64(s, radix: 8), val >= 0 else {
			throw VoiceModelError.message("Invalid tar member size.")
		}
		return val
	}

	private static func parsePaxRecords(_ data: Data) -> (path: String?, size: Int64?) {
		let bytes = [UInt8](data)
		var pos = 0
		var paxPath: String?
		var paxSize: Int64?
		while pos < bytes.count {
			guard let sp = bytes[pos...].firstIndex(of: 0x20) else { break }
			guard let lenStr = String(bytes: bytes[pos..<sp], encoding: .ascii),
				let len = Int(lenStr),
				len > 0,
				pos + len <= bytes.count else { break }
			let recordBytes = bytes[(sp + 1)..<(pos + len)]
			let record = (String(bytes: recordBytes, encoding: .utf8) ?? "").trimmingCharacters(in: .newlines)
			if let eq = record.firstIndex(of: "=") {
				let key = String(record[..<eq])
				let value = String(record[record.index(after: eq)...])
				if key == "path" {
					paxPath = value
				} else if key == "size", let parsed = Int64(value), parsed >= 0 {
					paxSize = parsed
				}
			}
			pos += len
		}
		return (paxPath, paxSize)
	}

	private static func loadInitialActiveId(rootDir: URL) -> String {
		let saved = (UserDefaults.standard.string(forKey: prefActiveKey) ?? systemId).trimmingCharacters(in: .whitespacesAndNewlines)
		if saved.isEmpty || saved == systemId { return systemId }
		guard let spec = catalog.first(where: { $0.id == saved }) else { return systemId }
		let dir = rootDir.appendingPathComponent(spec.id, isDirectory: true)
		return isInstalled(spec, dir: dir) ? spec.id : systemId
	}

	private func setActive(_ id: String) {
		lock.lock()
		let changed = _activeVoiceId != id
		_activeVoiceId = id
		lock.unlock()
		guard changed else { return }
		UserDefaults.standard.set(id, forKey: Self.prefActiveKey)
		onActiveChanged(id)
	}

	private func emitStatus() -> [String: Any] {
		let status = statusDict()
		onChange(status)
		return status
	}

	private static func isInstalled(_ spec: PackSpec, dir: URL) -> Bool {
		let fm = FileManager.default
		var isDir: ObjCBool = false
		guard fm.fileExists(atPath: dir.path, isDirectory: &isDir), isDir.boolValue else { return false }
		guard fm.fileExists(atPath: dir.appendingPathComponent(readyMarker).path) else { return false }
		return spec.requiredFiles.allSatisfy { rel in
			let p = dir.appendingPathComponent(rel).path
			guard let attrs = try? fm.attributesOfItem(atPath: p), let sz = attrs[.size] as? Int64 else { return false }
			return sz > 0
		}
	}

	private func installedTotalBytes() -> Int64 {
		var total: Int64 = 0
		for spec in Self.catalog {
			let dir = rootDir.appendingPathComponent(spec.id, isDirectory: true)
			if Self.isInstalled(spec, dir: dir) {
				total += Self.directorySize(dir)
			}
		}
		return total
	}

	private func reservedDownloadBytesLocked(excluding excludeId: String? = nil) -> Int64 {
		var total: Int64 = 0
		for (id, st) in states {
			guard st.active, id != excludeId, let spec = findPack(id) else { continue }
			total += spec.estimatedDiskBytes
		}
		return total
	}

	private func pruneStaleTempFiles() {
		let fm = FileManager.default
		guard let children = try? fm.contentsOfDirectory(at: rootDir, includingPropertiesForKeys: nil) else { return }
		let valid = Set(Self.catalog.map(\.id))
		for child in children {
			let name = child.lastPathComponent
			if name.contains(".staging") || name.hasSuffix(".tmp") || !valid.contains(name) {
				try? fm.removeItem(at: child)
			}
		}
	}

	private static func directorySize(_ dir: URL) -> Int64 {
		let fm = FileManager.default
		guard let enumerator = fm.enumerator(at: dir, includingPropertiesForKeys: [.fileSizeKey]) else { return 0 }
		var total: Int64 = 0
		for case let url as URL in enumerator {
			if let sz = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize {
				total += Int64(sz)
			}
		}
		return total
	}

	private enum VoiceModelError: LocalizedError {
		case message(String)
		var errorDescription: String? {
			switch self {
			case .message(let s): return s
			}
		}
	}
}
