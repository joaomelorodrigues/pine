// On-device wake-word spotter ("Hey Pine" / "Pine") for iOS, backed by sherpa-onnx 2.0.4
// KeywordSpotter and native AVAudioEngine 16 kHz mono capture.
//
// - Opt-in (disabled by default); zero weights are shipped in the IPA.
// - Model archive downloads on demand from a pinned HTTPS URL with SHA-256 verification and
//   safe .tar.bz2 extraction into <Application Support>/pine/wake-word/model/ (excluded from iCloud).
// - Runs strictly in native Swift (Rule 10): WKWebView never gets getUserMedia.
// - Open-app V1: listens only while the app is active in the foreground, pauses automatically
//   during dictation, Read Aloud, audio interruptions, and backgrounding, and stops AVAudioEngine
//   synchronously before handing off to dictation on a trigger (never auto-sent).
import AVFoundation
import Foundation
import SherpaOnnx
import SherpaOnnxC

final class PineWakeWord: @unchecked Sendable {
	static let phraseHeyPine = "hey-pine"
	static let phrasePine = "pine"

	private static let prefEnabledKey = "pine.wakeWord.enabled"
	private static let prefPhraseKey = "pine.wakeWord.phrase"
	private static let readyMarker = ".ready"

	private static let modelId = "kws-zh-en-3m-2025-12-20"
	private static let modelLicense = "Apache-2.0"
	private static let modelUrl = "https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20.tar.bz2"
	private static let modelSha256 = "68447f4fbc67e70eee3a93961f36e81e98f47aef73ce7e7ca00885c6cd3616a6"
	private static let modelSizeBytes: Int64 = 32_885_699
	private static let maxDownloadBytes: Int64 = 60 * 1024 * 1024
	private static let maxUnpackedBytes: Int64 = 80 * 1024 * 1024

	private static let encoderFile = "encoder-epoch-13-avg-2-chunk-16-left-64.int8.onnx"
	private static let decoderFile = "decoder-epoch-13-avg-2-chunk-16-left-64.onnx"
	private static let joinerFile = "joiner-epoch-13-avg-2-chunk-16-left-64.int8.onnx"
	private static let tokensFile = "tokens.txt"
	private static let requiredFiles: Set<String> = [encoderFile, decoderFile, joinerFile, tokensFile]

	private static let sampleRate: Double = 16_000
	private static let cooldownSeconds: TimeInterval = 2.0
	private static let silenceResetSamples: Int64 = 40_000 // 2.5 s
	private static let minStreamSamplesBeforeReset: Int64 = 160_000 // 10 s
	private static let hardStreamResetSamples: Int64 = 1_920_000 // 120 s
	private static let minSilenceRms: Double = 0.005
	private static let maxNoiseFloor: Double = 0.03

	private static let pausePriority = ["sleep", "dictating", "speaking", "hidden"]
	private static let resumeGrace: [String: TimeInterval] = [
		"dictating": 0.35,
		"speaking": 0.45,
		"hidden": 0.15,
		"sleep": 0.60,
	]

	private let rootDir: URL
	private let modelDir: URL
	private let onState: ([String: Any]) -> Void
	private let onTriggered: ([String: Any]) -> Void

	private let lock = NSLock()
	private let kwsQueue = DispatchQueue(label: "dev.pmndre.pine.wake-word", qos: .userInitiated)

	private var enabled: Bool
	private var phrase: String
	private var downloading = false
	private var progress: Double = 0
	private var downloadError: String?
	private var runtimeError: String?
	private var downloadTask: (token: UUID, task: Task<Void, Never>)?

	private var pauseReasons = Set<String>()
	private var resumeWorkItem: DispatchWorkItem?
	private var restartWorkItem: DispatchWorkItem?
	private var consecutiveRestarts = 0
	private var lastTriggerAt: TimeInterval = 0
	private var disposed = false

	private var captureState = "idle" // "idle" | "starting" | "listening"
	private var captureGen = 0
	private var audioEngine: AVAudioEngine?
	private var interruptionObserver: NSObjectProtocol?
	private var configObserver: NSObjectProtocol?

	// Owned strictly by kwsQueue.
	private var spotter: SherpaOnnxKeywordSpotterWrapper?
	private var spotterPhrase: String?
	private var streamSamples: Int64 = 0
	private var silentSamples: Int64 = 0
	private var noiseFloor: Double = minSilenceRms

	init(
		onState: @escaping ([String: Any]) -> Void,
		onTriggered: @escaping ([String: Any]) -> Void
	) {
		self.onState = onState
		self.onTriggered = onTriggered
		let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
			?? FileManager.default.temporaryDirectory
		self.rootDir = appSupport.appendingPathComponent("pine/wake-word", isDirectory: true)
		self.modelDir = rootDir.appendingPathComponent("model", isDirectory: true)
		self.enabled = UserDefaults.standard.bool(forKey: Self.prefEnabledKey)
		self.phrase = Self.normalizePhrase(UserDefaults.standard.string(forKey: Self.prefPhraseKey))
		pruneStaleStaging()
	}

	static func normalizePhrase(_ raw: String?) -> String {
		raw == phrasePine ? phrasePine : phraseHeyPine
	}

	static func keywordRulesForPhrase(_ phrase: String) -> String {
		if phrase == phrasePine {
			return "P AY1 N :1.5 #0.06 @PINE\nHH EY1 P AY1 N :2.5 #0.10 @PINE\n"
		}
		return "HH EY1 P AY1 N :2.5 #0.10 @HEY_PINE\nEY1 P AY1 N :2.2 #0.14 @HEY_PINE\nEH1 P AY1 N :2.2 #0.14 @HEY_PINE\n"
	}

	func hasMicPermission() -> Bool {
		AVAudioApplication.shared.recordPermission == .granted
	}

	func statusDict() -> [String: Any] {
		lock.lock()
		defer { lock.unlock() }
		return buildStatusLocked()
	}

	func setEnabled(_ on: Bool) -> [String: Any] {
		var shouldStartDownload = false
		var shouldStartCapture = false
		var genToStart = 0
		var status: [String: Any]

		lock.lock()
		if disposed {
			status = buildStatusLocked()
			lock.unlock()
			return status
		}
		enabled = on
		runtimeError = nil
		if on {
			downloadError = nil
			savePrefsLocked()
			if !isInstalledLocked() {
				if !downloading {
					shouldStartDownload = true
					downloading = true
					progress = 0
				}
			} else if activePauseReasonLocked() == nil && audioEngine == nil && captureState != "starting" {
				genToStart = prepareCaptureStartLocked()
				shouldStartCapture = true
			}
		} else {
			cancelDownloadLocked()
			clearTimersLocked()
			savePrefsLocked()
			let engine = detachCaptureLocked()
			lock.unlock()
			stopAudioEngine(engine)
			status = statusDict()
			emit(status)
			return status
		}
		status = buildStatusLocked()
		lock.unlock()

		emit(status)
		if shouldStartDownload {
			launchDownload()
		} else if shouldStartCapture {
			startCaptureAsync(gen: genToStart)
		}
		return status
	}

	func setPhrase(_ raw: String?) -> [String: Any] {
		let next = Self.normalizePhrase(raw)
		lock.lock()
		if disposed || next == phrase {
			let status = buildStatusLocked()
			lock.unlock()
			return status
		}
		phrase = next
		runtimeError = nil
		savePrefsLocked()
		let shouldRestart = enabled && isInstalledLocked() && !downloading && activePauseReasonLocked() == nil
		let engine = detachCaptureLocked()
		let genToStart = shouldRestart ? prepareCaptureStartLocked() : 0
		let status = buildStatusLocked()
		lock.unlock()

		stopAudioEngine(engine)
		kwsQueue.async { [weak self] in
			self?.releaseSpotterOnKwsQueue()
		}
		emit(status)
		if shouldRestart {
			startCaptureAsync(gen: genToStart)
		}
		return status
	}

	func cancelDownload() -> [String: Any] {
		lock.lock()
		cancelDownloadLocked()
		if !isInstalledLocked() {
			enabled = false
			savePrefsLocked()
		}
		let status = buildStatusLocked()
		lock.unlock()
		emit(status)
		return status
	}

	func deleteModel() -> [String: Any] {
		lock.lock()
		cancelDownloadLocked()
		clearTimersLocked()
		enabled = false
		downloadError = nil
		runtimeError = nil
		savePrefsLocked()
		let engine = detachCaptureLocked()
		lock.unlock()

		stopAudioEngine(engine)
		kwsQueue.sync {
			self.releaseSpotterOnKwsQueue()
		}
		try? FileManager.default.removeItem(at: modelDir)

		let status = statusDict()
		emit(status)
		return status
	}

	func setPaused(_ reason: String, paused: Bool) {
		var engineToStop: AVAudioEngine?
		var statusToEmit: [String: Any]?

		lock.lock()
		if disposed {
			lock.unlock()
			return
		}
		if paused {
			clearResumeTimerLocked()
			let added = pauseReasons.insert(reason).inserted
			let hadCapture = captureState != "idle" || audioEngine != nil
			if !added && !hadCapture {
				lock.unlock()
				return
			}
			engineToStop = detachCaptureLocked()
			statusToEmit = buildStatusLocked()
		} else {
			guard pauseReasons.remove(reason) != nil else {
				lock.unlock()
				return
			}
			if pauseReasons.isEmpty && enabled && isInstalledLocked() && !downloading {
				let grace = Self.resumeGrace[reason] ?? 0.25
				clearResumeTimerLocked()
				let item = DispatchWorkItem { [weak self] in
					self?.resumeFromTimer()
				}
				resumeWorkItem = item
				DispatchQueue.main.asyncAfter(deadline: .now() + grace, execute: item)
			}
			statusToEmit = buildStatusLocked()
		}
		lock.unlock()

		if let engineToStop {
			stopAudioEngine(engineToStop)
		}
		if let statusToEmit {
			emit(statusToEmit)
		}
	}

	/// Resume listening on app foreground if previously enabled and mic permission is already granted.
	func startIfEnabled() {
		lock.lock()
		guard !disposed, enabled, isInstalledLocked(), !downloading, activePauseReasonLocked() == nil else {
			lock.unlock()
			return
		}
		guard hasMicPermission() else {
			lock.unlock()
			return
		}
		guard audioEngine == nil && captureState != "starting" else {
			lock.unlock()
			return
		}
		let gen = prepareCaptureStartLocked()
		let status = buildStatusLocked()
		lock.unlock()

		emit(status)
		startCaptureAsync(gen: gen)
	}

	func shutdown() {
		lock.lock()
		if disposed {
			lock.unlock()
			return
		}
		disposed = true
		clearTimersLocked()
		cancelDownloadLocked()
		let engine = detachCaptureLocked()
		lock.unlock()

		stopAudioEngine(engine)
		kwsQueue.async { [weak self] in
			self?.releaseSpotterOnKwsQueue()
		}
	}

	private func resumeFromTimer() {
		lock.lock()
		resumeWorkItem = nil
		guard !disposed, enabled, isInstalledLocked(), !downloading, activePauseReasonLocked() == nil, hasMicPermission() else {
			let status = buildStatusLocked()
			lock.unlock()
			emit(status)
			return
		}
		guard audioEngine == nil && captureState != "starting" else {
			lock.unlock()
			return
		}
		let gen = prepareCaptureStartLocked()
		let status = buildStatusLocked()
		lock.unlock()

		emit(status)
		startCaptureAsync(gen: gen)
	}

	private func buildStatusLocked() -> [String: Any] {
		let installed = isInstalledLocked()
		let modelStatus: String = downloading
			? "downloading"
			: installed
				? "installed"
				: (downloadError != nil ? "error" : "not_installed")
		let installedBytes = installed ? Self.directorySize(modelDir) : 0
		let pauseReason = activePauseReasonLocked()
		let err = downloadError ?? runtimeError

		let state: String
		if downloading {
			state = "downloading"
		} else if err != nil && !enabled {
			state = "error"
		} else if !enabled || !installed {
			state = "off"
		} else if pauseReason != nil {
			state = "paused"
		} else if captureState == "listening" {
			state = "listening"
		} else {
			state = "starting"
		}

		var dict: [String: Any] = [
			"supported": true,
			"enabled": enabled,
			"phrase": phrase,
			"modelSizeBytes": Self.modelSizeBytes,
			"installedBytes": installedBytes,
			"license": Self.modelLicense,
			"modelStatus": modelStatus,
			"state": state,
		]
		if let pauseReason { dict["pauseReason"] = pauseReason }
		if downloading { dict["progress"] = progress }
		if let err { dict["error"] = err }
		return dict
	}

	private func emit(_ status: [String: Any]) {
		DispatchQueue.main.async { [onState] in
			onState(status)
		}
	}

	private func activePauseReasonLocked() -> String? {
		Self.pausePriority.first { pauseReasons.contains($0) }
	}

	private func savePrefsLocked() {
		UserDefaults.standard.set(enabled, forKey: Self.prefEnabledKey)
		UserDefaults.standard.set(phrase, forKey: Self.prefPhraseKey)
	}

	private func isInstalledLocked() -> Bool {
		let fm = FileManager.default
		var isDir: ObjCBool = false
		guard fm.fileExists(atPath: modelDir.path, isDirectory: &isDir), isDir.boolValue else { return false }
		guard fm.fileExists(atPath: modelDir.appendingPathComponent(Self.readyMarker).path) else { return false }
		for rel in Self.requiredFiles {
			let path = modelDir.appendingPathComponent(rel).path
			guard let attrs = try? fm.attributesOfItem(atPath: path),
			      let size = attrs[.size] as? NSNumber,
			      size.int64Value > 0 else {
				return false
			}
		}
		return true
	}

	private func cancelDownloadLocked() {
		downloadTask?.task.cancel()
		downloadTask = nil
		downloading = false
		progress = 0
	}

	private func launchDownload() {
		let token = UUID()
		let task = Task.detached(priority: .utility) { [weak self] in
			guard let self else { return }
			await self.runDownload(token: token)
		}
		lock.lock()
		downloadTask = (token: token, task: task)
		lock.unlock()
	}

	private func runDownload(token: UUID) async {
		let fm = FileManager.default
		let staging = rootDir.appendingPathComponent(".staging-\(UUID().uuidString)", isDirectory: true)
		let partUrl = staging.appendingPathComponent("download.part")
		let unpackDir = staging.appendingPathComponent("unpacked", isDirectory: true)

		defer {
			try? fm.removeItem(at: staging)
		}

		do {
			try fm.createDirectory(at: staging, withIntermediateDirectories: true)
			Self.excludeFromBackup(rootDir)

			let digest = try await PineVoiceModels.downloadAndHash(
				urlString: Self.modelUrl,
				dest: partUrl,
				maxBytes: Self.maxDownloadBytes
			) { [weak self] downloaded in
				guard let self else { return }
				let pct = min(0.85, (Double(downloaded) / Double(max(1, Self.modelSizeBytes))) * 0.85)
				self.lock.lock()
				guard self.downloadTask?.token == token, self.downloading, !self.disposed else {
					self.lock.unlock()
					return
				}
				if pct - self.progress < 0.02 && pct < 0.85 {
					self.lock.unlock()
					return
				}
				self.progress = pct
				let status = self.buildStatusLocked()
				self.lock.unlock()
				self.emit(status)
			}

			try Task.checkCancellation()
			guard digest.lowercased() == Self.modelSha256 else {
				throw NSError(domain: "PineWakeWord", code: 1, userInfo: [NSLocalizedDescriptionKey: "Wake-word model checksum mismatch; download rejected."])
			}

			let extractingStatus: [String: Any]? = lock.withLock {
				guard downloadTask?.token == token, !disposed else { return nil }
				progress = 0.88
				return buildStatusLocked()
			}
			guard let extractingStatus else { return }
			emit(extractingStatus)

			try fm.createDirectory(at: unpackDir, withIntermediateDirectories: true)
			try PineVoiceModels.extractTarBz2Safely(
				archive: partUrl,
				destDir: unpackDir,
				allowedFiles: Self.requiredFiles,
				maxUnpackedBytes: Self.maxUnpackedBytes
			)
			try Task.checkCancellation()

			for req in Self.requiredFiles {
				let f = unpackDir.appendingPathComponent(req)
				guard fm.fileExists(atPath: f.path) else {
					throw NSError(domain: "PineWakeWord", code: 2, userInfo: [NSLocalizedDescriptionKey: "Wake-word archive is missing \(req)."])
				}
			}
			try "\(Self.modelId)\n".write(to: unpackDir.appendingPathComponent(Self.readyMarker), atomically: true, encoding: .utf8)
			Self.excludeFromBackup(unpackDir)

			kwsQueue.sync {
				self.releaseSpotterOnKwsQueue()
			}

			let installResult: (status: [String: Any], genToStart: Int?)? = try lock.withLock {
				guard downloadTask?.token == token, !disposed else { return nil }
				try? fm.removeItem(at: modelDir)
				try fm.moveItem(at: unpackDir, to: modelDir)
				Self.excludeFromBackup(modelDir)
				downloading = false
				downloadTask = nil
				progress = 1.0
				downloadError = nil
				var genToStart: Int?
				if enabled && activePauseReasonLocked() == nil && hasMicPermission() {
					genToStart = prepareCaptureStartLocked()
				}
				return (buildStatusLocked(), genToStart)
			}
			guard let installResult else { return }

			emit(installResult.status)
			if let genToStart = installResult.genToStart {
				startCaptureAsync(gen: genToStart)
			}
		} catch is CancellationError {
			let st: [String: Any] = lock.withLock {
				if downloadTask?.token == token {
					downloading = false
					downloadTask = nil
					progress = 0
				}
				return buildStatusLocked()
			}
			emit(st)
		} catch {
			let st: [String: Any] = lock.withLock {
				if downloadTask?.token == token {
					downloading = false
					downloadTask = nil
					progress = 0
					if !disposed {
						downloadError = String(error.localizedDescription.prefix(240))
						enabled = false
						savePrefsLocked()
					}
				}
				return buildStatusLocked()
			}
			emit(st)
		}
	}

	private func prepareCaptureStartLocked() -> Int {
		captureGen += 1
		captureState = "starting"
		runtimeError = nil
		return captureGen
	}

	private func startCaptureAsync(gen: Int) {
		kwsQueue.async { [weak self] in
			guard let self else { return }
			let phraseSnapshot: String? = {
				self.lock.lock()
				defer { self.lock.unlock() }
				guard !self.disposed, gen == self.captureGen, self.enabled, self.activePauseReasonLocked() == nil else {
					return nil
				}
				return self.phrase
			}()
			guard let phraseSnapshot else { return }

			guard self.ensureSpotterOnKwsQueue(phrase: phraseSnapshot) != nil else {
				self.failCapture(gen: gen, message: "Could not initialise on-device wake-word model.")
				return
			}
			self.resetStreamOnKwsQueue()

			DispatchQueue.main.async { [weak self] in
				self?.startAudioEngineOnMain(gen: gen)
			}
		}
	}

	private func startAudioEngineOnMain(gen: Int) {
		lock.lock()
		guard !disposed, gen == captureGen, enabled, activePauseReasonLocked() == nil else {
			lock.unlock()
			return
		}
		lock.unlock()

		let session = AVAudioSession.sharedInstance()
		do {
			try session.setCategory(
				.playAndRecord,
				mode: .measurement,
				options: [.defaultToSpeaker, .allowBluetoothHFP, .mixWithOthers]
			)
			try session.setActive(true)
		} catch {
			failCapture(gen: gen, message: "Microphone could not start (\(error.localizedDescription)).")
			return
		}

		let engine = AVAudioEngine()
		let input = engine.inputNode
		let hwFormat = input.outputFormat(forBus: 0)
		guard hwFormat.sampleRate > 0, hwFormat.channelCount > 0 else {
			failCapture(gen: gen, message: "No microphone input available.")
			return
		}
		guard let targetFormat = AVAudioFormat(
			commonFormat: .pcmFormatFloat32,
			sampleRate: Self.sampleRate,
			channels: 1,
			interleaved: false
		), let converter = AVAudioConverter(from: hwFormat, to: targetFormat) else {
			failCapture(gen: gen, message: "Could not configure 16 kHz audio converter.")
			return
		}

		let ratio = Self.sampleRate / hwFormat.sampleRate
		let tapFrames = AVAudioFrameCount(max(1024, Int(hwFormat.sampleRate * 0.1)))
		input.installTap(onBus: 0, bufferSize: tapFrames, format: hwFormat) { [weak self] buffer, _ in
			guard let self, buffer.frameLength > 0 else { return }
			let outCapacity = AVAudioFrameCount(max(256, Int(ceil(Double(buffer.frameLength) * ratio)) + 32))
			guard let outBuffer = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outCapacity) else { return }

			var consumed = false
			var convErr: NSError?
			converter.convert(to: outBuffer, error: &convErr) { _, outStatus in
				if consumed {
					outStatus.pointee = .noDataNow
					return nil
				}
				consumed = true
				outStatus.pointee = .haveData
				return buffer
			}
			guard convErr == nil, outBuffer.frameLength > 0, let channel = outBuffer.floatChannelData?[0] else { return }
			let count = Int(outBuffer.frameLength)
			let samples = Array(UnsafeBufferPointer(start: channel, count: count))
			self.kwsQueue.async { [weak self] in
				self?.processSamplesOnKwsQueue(samples, gen: gen)
			}
		}

		let centre = NotificationCenter.default
		let intrObs = centre.addObserver(
			forName: AVAudioSession.interruptionNotification,
			object: session,
			queue: .main
		) { [weak self] note in
			guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
			      let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
			if type == .began {
				self?.setPaused("sleep", paused: true)
			} else if type == .ended {
				self?.setPaused("sleep", paused: false)
			}
		}
		let cfgObs = centre.addObserver(
			forName: .AVAudioEngineConfigurationChange,
			object: engine,
			queue: .main
		) { [weak self] _ in
			self?.handleRouteChange(gen: gen)
		}

		engine.prepare()
		do {
			try engine.start()
		} catch {
			centre.removeObserver(intrObs)
			centre.removeObserver(cfgObs)
			input.removeTap(onBus: 0)
			failCapture(gen: gen, message: "Microphone could not start (\(error.localizedDescription)).")
			return
		}

		lock.lock()
		guard !disposed, gen == captureGen, enabled, activePauseReasonLocked() == nil else {
			lock.unlock()
			centre.removeObserver(intrObs)
			centre.removeObserver(cfgObs)
			stopAudioEngine(engine)
			return
		}
		audioEngine = engine
		interruptionObserver = intrObs
		configObserver = cfgObs
		consecutiveRestarts = 0
		lock.unlock()
	}

	private func handleRouteChange(gen: Int) {
		lock.lock()
		guard !disposed, gen == captureGen, enabled, activePauseReasonLocked() == nil else {
			lock.unlock()
			return
		}
		let engine = detachCaptureLocked()
		guard consecutiveRestarts < 4 else {
			runtimeError = "Microphone route changed repeatedly."
			enabled = false
			savePrefsLocked()
			let st = buildStatusLocked()
			lock.unlock()
			stopAudioEngine(engine)
			emit(st)
			return
		}
		consecutiveRestarts += 1
		let delay = 0.5 * Double(consecutiveRestarts)
		clearRestartTimerLocked()
		let item = DispatchWorkItem { [weak self] in
			self?.resumeFromTimer()
		}
		restartWorkItem = item
		DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: item)
		let st = buildStatusLocked()
		lock.unlock()

		stopAudioEngine(engine)
		emit(st)
	}

	private func failCapture(gen: Int, message: String) {
		lock.lock()
		guard gen == captureGen else {
			lock.unlock()
			return
		}
		let engine = detachCaptureLocked()
		runtimeError = String(message.prefix(240))
		enabled = false
		savePrefsLocked()
		let st = buildStatusLocked()
		lock.unlock()

		stopAudioEngine(engine)
		emit(st)
	}

	private func processSamplesOnKwsQueue(_ samples: [Float], gen: Int) {
		guard !samples.isEmpty else { return }

		var flipListeningStatus: [String: Any]?
		lock.lock()
		guard !disposed, gen == captureGen, enabled, activePauseReasonLocked() == nil else {
			lock.unlock()
			return
		}
		if captureState == "starting" {
			captureState = "listening"
			flipListeningStatus = buildStatusLocked()
		}
		lock.unlock()

		if let flipListeningStatus {
			emit(flipListeningStatus)
		}

		guard let wrapper = spotter, wrapper.spotter != nil, wrapper.stream != nil else { return }

		var sumSq: Double = 0
		for v in samples {
			let d = Double(v)
			sumSq += d * d
		}
		let rms = sqrt(sumSq / Double(samples.count))
		let silenceThreshold = max(Self.minSilenceRms, noiseFloor * 2.2)
		if rms < silenceThreshold {
			noiseFloor = max(0.001, noiseFloor * 0.92 + rms * 0.08)
			silentSamples += Int64(samples.count)
			if streamSamples >= Self.minStreamSamplesBeforeReset && silentSamples >= Self.silenceResetSamples {
				resetStreamOnKwsQueue()
			}
		} else {
			silentSamples = 0
			noiseFloor = min(Self.maxNoiseFloor, noiseFloor * 0.998 + rms * 0.002)
			if streamSamples >= Self.hardStreamResetSamples {
				resetStreamOnKwsQueue()
			}
		}

		wrapper.acceptWaveform(samples: samples, sampleRate: Int(Self.sampleRate))
		streamSamples += Int64(samples.count)

		while wrapper.isReady() {
			wrapper.decode()
			let keyword = wrapper.getResult().keyword.trimmingCharacters(in: .whitespacesAndNewlines)
			if !keyword.isEmpty {
				wrapper.reset()
				let now = Date().timeIntervalSince1970
				var acceptedPhrase: String?
				var engineToStop: AVAudioEngine?
				var statusAfterStop: [String: Any]?

				lock.lock()
				if gen == captureGen && enabled && !disposed && (now - lastTriggerAt >= Self.cooldownSeconds) {
					lastTriggerAt = now
					acceptedPhrase = phrase
					engineToStop = detachCaptureLocked()
					clearResumeTimerLocked()
					let item = DispatchWorkItem { [weak self] in
						self?.resumeFromTimer()
					}
					resumeWorkItem = item
					DispatchQueue.main.asyncAfter(deadline: .now() + Self.cooldownSeconds, execute: item)
					statusAfterStop = buildStatusLocked()
				}
				lock.unlock()

				guard let acceptedPhrase else {
					resetStreamOnKwsQueue()
					continue
				}

				// Stop AVAudioEngine before emitting trigger so PineVoice claims the mic cleanly.
				stopAudioEngine(engineToStop)
				if let statusAfterStop {
					emit(statusAfterStop)
				}
				let payload: [String: Any] = [
					"phrase": acceptedPhrase,
					"keyword": keyword,
					"at": Int64(now * 1000.0),
				]
				DispatchQueue.main.async { [onTriggered] in
					onTriggered(payload)
				}
				return
			}
		}
	}

	private func ensureSpotterOnKwsQueue(phrase: String) -> SherpaOnnxKeywordSpotterWrapper? {
		if let existing = spotter, spotterPhrase == phrase, existing.spotter != nil {
			return existing
		}
		releaseSpotterOnKwsQueue()

		let kwFile = modelDir.appendingPathComponent("pine-keywords-\(phrase).txt")
		do {
			try Self.keywordRulesForPhrase(phrase).write(to: kwFile, atomically: true, encoding: .utf8)
		} catch {
			return nil
		}

		return autoreleasepool {
			let threads = max(1, min(2, ProcessInfo.processInfo.activeProcessorCount))
			var keptPaths = [NSString]()
			func keep(_ path: String) -> String {
				keptPaths.append(path as NSString)
				return path
			}
			let transducer = sherpaOnnxOnlineTransducerModelConfig(
				encoder: keep(modelDir.appendingPathComponent(Self.encoderFile).path),
				decoder: keep(modelDir.appendingPathComponent(Self.decoderFile).path),
				joiner: keep(modelDir.appendingPathComponent(Self.joinerFile).path)
			)
			let modelConfig = sherpaOnnxOnlineModelConfig(
				tokens: keep(modelDir.appendingPathComponent(Self.tokensFile).path),
				transducer: transducer,
				numThreads: threads,
				provider: "cpu",
				debug: 0
			)
			let featConfig = sherpaOnnxFeatureConfig(sampleRate: Int(Self.sampleRate), featureDim: 80)
			var kwsConfig = sherpaOnnxKeywordSpotterConfig(
				featConfig: featConfig,
				modelConfig: modelConfig,
				keywordsFile: keep(kwFile.path),
				maxActivePaths: 4,
				numTrailingBlanks: 1,
				keywordsScore: 1.5,
				keywordsThreshold: 0.25
			)
			let created = withExtendedLifetime(keptPaths) {
				SherpaOnnxKeywordSpotterWrapper(config: &kwsConfig)
			}
			guard created.spotter != nil, created.stream != nil else { return nil }
			spotter = created
			spotterPhrase = phrase
			streamSamples = 0
			silentSamples = 0
			noiseFloor = Self.minSilenceRms
			return created
		}
	}

	private func resetStreamOnKwsQueue() {
		guard let wrapper = spotter, wrapper.spotter != nil else { return }
		if let old = wrapper.stream {
			SherpaOnnxDestroyOnlineStream(old)
		}
		wrapper.stream = SherpaOnnxCreateKeywordStream(wrapper.spotter)
		streamSamples = 0
		silentSamples = 0
	}

	private func releaseSpotterOnKwsQueue() {
		spotter = nil
		spotterPhrase = nil
		streamSamples = 0
		silentSamples = 0
	}

	private func detachCaptureLocked() -> AVAudioEngine? {
		captureGen += 1
		captureState = "idle"
		clearRestartTimerLocked()
		if let obs = interruptionObserver {
			NotificationCenter.default.removeObserver(obs)
			interruptionObserver = nil
		}
		if let obs = configObserver {
			NotificationCenter.default.removeObserver(obs)
			configObserver = nil
		}
		let engine = audioEngine
		audioEngine = nil
		return engine
	}

	private func stopAudioEngine(_ engine: AVAudioEngine?) {
		guard let engine else { return }
		let stopBlock = {
			engine.stop()
			engine.inputNode.removeTap(onBus: 0)
			try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
		}
		if Thread.isMainThread {
			stopBlock()
		} else {
			DispatchQueue.main.sync(execute: stopBlock)
		}
	}

	private func clearResumeTimerLocked() {
		resumeWorkItem?.cancel()
		resumeWorkItem = nil
	}

	private func clearRestartTimerLocked() {
		restartWorkItem?.cancel()
		restartWorkItem = nil
	}

	private func clearTimersLocked() {
		clearResumeTimerLocked()
		clearRestartTimerLocked()
	}

	private func pruneStaleStaging() {
		let fm = FileManager.default
		guard let children = try? fm.contentsOfDirectory(at: rootDir, includingPropertiesForKeys: nil) else { return }
		for child in children where child.lastPathComponent.hasPrefix(".staging-") {
			try? fm.removeItem(at: child)
		}
	}

	private static func excludeFromBackup(_ url: URL) {
		var mutable = url
		var values = URLResourceValues()
		values.isExcludedFromBackup = true
		try? mutable.setResourceValues(values)
	}

	private static func directorySize(_ dir: URL) -> Int64 {
		let fm = FileManager.default
		guard let enumerator = fm.enumerator(
			at: dir,
			includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey],
			options: [.skipsHiddenFiles]
		) else { return 0 }
		var total: Int64 = 0
		for case let url as URL in enumerator {
			guard let vals = try? url.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
			      vals.isRegularFile == true,
			      let size = vals.fileSize else { continue }
			total += Int64(size)
		}
		return total
	}
}
