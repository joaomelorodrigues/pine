import AVFoundation
import Foundation
import MediaPlayer
import NaturalLanguage
import UIKit

/// On-device text-to-speech for iOS Read Aloud (`PineNeuralTts` + `AVSpeechSynthesizer`).
///
/// - When an installed Supertonic neural voice pack supports the detected language, synthesises
///   Float32 PCM off `@MainActor` via `sherpa-onnx`, slices it into 100 ms buffers with 24-band
///   FFT `bars` (`PineStreamingMeter`), and plays it at the pack's native 44.1 kHz format on a
///   unified `AVAudioEngine` (letting `mainMixerNode` resample). Falls back seamlessly to
///   `AVSpeechSynthesizer` if no pack matches or synthesis/playback fails.
/// - When a Read Aloud playback session is active (`setSession(active: true, ...)`):
///   - Activates `.playback` / `.spokenAudio` without `.duckOthers` so iOS recognises Pine as the
///     primary Now Playing background audio source and routes lock-screen controls to it.
///   - Publishes `MPNowPlayingInfoCenter` metadata and handles `MPRemoteCommandCenter`
///     pause/stop/toggle commands by stopping playback and emitting `{ type: "remoteStop" }`.
///   - While in background, loops a tiny silent PCM buffer on the same unified `AVAudioEngine` so
///     iOS keeps the WebView/SSE stream alive between utterances, with a 15-minute idle auto-stop
///     that also unloads the neural TTS engine to reclaim RAM.
/// - For one-shot speaking without an active session, activates `.playback` with `.duckOthers`
///   only while speaking and deactivates cleanly when the queue drains or is stopped.
/// - Emits `{ type: "start" | "pulse" | "bars" | "done" | "remoteStop", id?, bars?, error? }`
///   matching desktop's `pine:speech` contract.
@MainActor
final class PineSpeech: NSObject, AVSpeechSynthesizerDelegate {
	private enum AudioSessionMode {
		case oneShot
		case session
	}

	private struct Pending {
		let id: String
		let text: String
		let language: String?
	}

	private final class AtomicGen: @unchecked Sendable {
		private let lock = NSLock()
		private var value = 0

		func current() -> Int {
			lock.lock()
			defer { lock.unlock() }
			return value
		}

		@discardableResult
		func increment() -> Int {
			lock.lock()
			defer { lock.unlock() }
			value += 1
			return value
		}
	}

	private struct NeuralSlice: @unchecked Sendable {
		let buffer: AVAudioPCMBuffer
		let bars: [Int]?
	}

	private struct PreparedNeuralAudio: @unchecked Sendable {
		let format: AVAudioFormat
		let slices: [NeuralSlice]
	}

	private static let idleTimeoutSeconds: TimeInterval = 15 * 60
	private static let keepAliveSampleRate: Double = 16_000
	private static let keepAliveFrameCount: AVAudioFrameCount = 16_000

	private let emit: ([String: Any]) -> Void
	private let neuralTts: PineNeuralTts?
	private let synthesizer = AVSpeechSynthesizer()
	private var ids = [ObjectIdentifier: String]()
	private var seq = 0
	private var audioSessionMode: AudioSessionMode?
	private var lastPulseAt: CFAbsoluteTime = 0

	// FIFO utterance queue shared by neural TTS and system fallback so utterances never overlap.
	private var queue = [Pending]()
	private var currentItem: Pending?
	private let genCounter = AtomicGen()
	private var isPlayingNeural = false
	private var scheduledBuffers = 0
	private var synthesisFinished = false
	private var startedCurrent = false

	private var sessionActive = false
	private var sessionTitle: String?
	private var sessionSubtitle: String?
	private var inBackground = false
	private var idleTask: Task<Void, Never>?

	// Unified AVAudioEngine hosting both background keep-alive silence and native-rate neural PCM.
	private var audioEngine: AVAudioEngine?
	private var keepAlivePlayer: AVAudioPlayerNode?
	private var keepAliveRunning = false
	private var ttsPlayer: AVAudioPlayerNode?
	private var ttsPlayerSampleRate: Double?

	private var remoteTargets: [(MPRemoteCommand, Any)] = []
	private var observers: [NSObjectProtocol] = []

	init(neuralTts: PineNeuralTts? = nil, emit: @escaping ([String: Any]) -> Void) {
		self.neuralTts = neuralTts
		self.emit = emit
		super.init()
		synthesizer.delegate = self
		inBackground = UIApplication.shared.applicationState == .background
		registerObservers()
	}

	func warmUpNeural() {
		guard let neural = neuralTts else { return }
		Task.detached(priority: .utility) {
			neural.warmUp()
		}
	}

	func setSession(active: Bool, title: String?, subtitle: String?) {
		if active {
			let cleanTitle = title?.trimmingCharacters(in: .whitespacesAndNewlines)
			let cleanSubtitle = subtitle?.trimmingCharacters(in: .whitespacesAndNewlines)
			sessionActive = true
			sessionTitle = (cleanTitle?.isEmpty == false) ? cleanTitle : nil
			sessionSubtitle = (cleanSubtitle?.isEmpty == false) ? cleanSubtitle : nil
			activateAudioSession()
			installRemoteCommands()
			updateNowPlaying()
			syncBackgroundKeepAlive()
		} else {
			clearSession()
			if !isBusy { deactivateAudioSession() }
		}
	}

	func speak(text: String, id: String?, language: String?, flush: Bool) {
		let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !clean.isEmpty else { return }
		if flush { stop(deactivateIfIdle: false) }
		let uttId: String
		if let given = id?.trimmingCharacters(in: .whitespacesAndNewlines), !given.isEmpty {
			uttId = given
		} else {
			seq += 1
			uttId = "utt-\(seq)"
		}
		// Run NLLanguageRecognizer before resolvePack(for:) whenever language is nil/empty so
		// multilingual Supertonic packs get an explicit language tag and unsupported languages
		// fall back cleanly to AVSpeechSynthesizer.
		let resolvedLanguage = Self.detectLanguage(requested: language, text: clean)
		queue.append(Pending(id: uttId, text: clean, language: resolvedLanguage))
		if currentItem == nil {
			pumpQueue()
		}
	}

	func stop() {
		stop(deactivateIfIdle: true)
	}

	func shutdown() {
		for obs in observers { NotificationCenter.default.removeObserver(obs) }
		observers.removeAll()
		endSessionAndStop(emitRemoteStop: false)
		unloadNeuralAsync()
	}

	private var isBusy: Bool {
		currentItem != nil || !queue.isEmpty || !ids.isEmpty || synthesizer.isSpeaking
	}

	private func unloadNeuralAsync() {
		guard let neural = neuralTts else { return }
		Task.detached(priority: .utility) {
			neural.unload()
		}
	}

	private func clearSession() {
		sessionActive = false
		sessionTitle = nil
		sessionSubtitle = nil
		cancelIdleTimer()
		stopKeepAlive()
		MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
		teardownRemoteCommands()
	}

	private func syncBackgroundKeepAlive() {
		guard sessionActive, inBackground else { return }
		startKeepAlive()
		resetIdleTimer()
	}

	private func stop(deactivateIfIdle: Bool) {
		genCounter.increment()
		var droppedIds = [String]()
		var seen = Set<String>()
		for id in ids.values where seen.insert(id).inserted {
			droppedIds.append(id)
		}
		ids.removeAll()
		if let cur = currentItem {
			if seen.insert(cur.id).inserted { droppedIds.append(cur.id) }
			currentItem = nil
		}
		for item in queue {
			if seen.insert(item.id).inserted { droppedIds.append(item.id) }
		}
		queue.removeAll()
		scheduledBuffers = 0
		synthesisFinished = false
		startedCurrent = false

		stopTtsPlayer()
		if synthesizer.isSpeaking || synthesizer.isPaused {
			synthesizer.stopSpeaking(at: .immediate)
		}
		if deactivateIfIdle && !sessionActive {
			deactivateAudioSession()
		}
		for id in droppedIds {
			emit(["type": "done", "id": id])
		}
	}

	private func endSessionAndStop(emitRemoteStop: Bool) {
		let wasActive = sessionActive || isBusy
		clearSession()
		stop(deactivateIfIdle: true)
		if emitRemoteStop && wasActive {
			emit(["type": "remoteStop"])
		}
	}

	private func pumpQueue() {
		guard currentItem == nil else { return }
		guard !queue.isEmpty else {
			stopTtsPlayer()
			if !sessionActive { deactivateAudioSession() }
			return
		}

		let item = queue.removeFirst()
		currentItem = item
		let gen = genCounter.increment()
		scheduledBuffers = 0
		synthesisFinished = false
		startedCurrent = false
		isPlayingNeural = false

		if let neural = neuralTts, let pack = neural.resolvePack(for: item.language) {
			let counter = genCounter
			Task.detached(priority: .userInitiated) { [weak self] in
				let result = neural.synthesize(pack: pack, text: item.text, language: item.language) {
					counter.current() == gen
				}
				guard let result else {
					await MainActor.run { [weak self] in
						self?.speakWithSystem(item: item, gen: gen)
					}
					return
				}
				if result.aborted || counter.current() != gen { return }
				let prepared = Self.prepareNeuralSlices(
					samples: result.samples,
					sampleRate: Double(result.sampleRate),
					shouldContinue: { counter.current() == gen }
				)
				if counter.current() != gen { return }
				await MainActor.run { [weak self] in
					guard let self, self.genCounter.current() == gen, self.currentItem?.id == item.id else { return }
					guard let prepared else {
						self.speakWithSystem(item: item, gen: gen)
						return
					}
					self.playPreparedNeural(item: item, gen: gen, prepared: prepared)
				}
			}
			return
		}

		speakWithSystem(item: item, gen: gen)
	}

	private nonisolated static func prepareNeuralSlices(
		samples: [Float],
		sampleRate: Double,
		shouldContinue: () -> Bool
	) -> PreparedNeuralAudio? {
		guard !samples.isEmpty, sampleRate > 0,
			let format = AVAudioFormat(
				commonFormat: .pcmFormatFloat32,
				sampleRate: sampleRate,
				channels: 1,
				interleaved: false
			) else {
			return nil
		}

		let totalFrames = samples.count
		let chunkFrames = max(240, Int(round(sampleRate * 0.1)))
		let meter = PineStreamingMeter(sampleRate: sampleRate)
		var slices = [NeuralSlice]()
		slices.reserveCapacity((totalFrames + chunkFrames - 1) / chunkFrames)

		return samples.withUnsafeBufferPointer { raw in
			guard let base = raw.baseAddress else { return nil }
			var offset = 0
			while offset < totalFrames {
				if !shouldContinue() { return nil }
				let n = min(chunkFrames, totalFrames - offset)
				guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(n)),
					let dst = buffer.floatChannelData?[0] else {
					return nil
				}
				buffer.frameLength = AVAudioFrameCount(n)
				memcpy(dst, base.advanced(by: offset), n * MemoryLayout<Float>.size)

				var bars: [Int]?
				meter.add(samples: dst, count: n) { measured in bars = measured }
				slices.append(NeuralSlice(buffer: buffer, bars: bars))
				offset += n
			}
			return slices.isEmpty ? nil : PreparedNeuralAudio(format: format, slices: slices)
		}
	}

	private func playPreparedNeural(item: Pending, gen: Int, prepared: PreparedNeuralAudio) {
		guard genCounter.current() == gen, currentItem?.id == item.id else { return }
		activateAudioSession()
		if sessionActive {
			updateNowPlaying()
			syncBackgroundKeepAlive()
		}
		guard let player = ensureTtsPlayer(format: prepared.format) else {
			speakWithSystem(item: item, gen: gen)
			return
		}

		isPlayingNeural = true
		for idx in prepared.slices.indices {
			let slice = prepared.slices[idx]
			if !startedCurrent {
				startedCurrent = true
				if sessionActive && inBackground { resetIdleTimer() }
				emit(["type": "start", "id": item.id])
				if let firstBars = slice.bars {
					emit(["type": "bars", "id": item.id, "bars": firstBars])
				}
			}

			scheduledBuffers += 1
			let nextBars: [Int]? = (idx + 1 < prepared.slices.count) ? prepared.slices[idx + 1].bars : nil
			player.scheduleBuffer(slice.buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
				Task { @MainActor [weak self] in
					guard let self, self.genCounter.current() == gen, self.currentItem?.id == item.id else { return }
					self.scheduledBuffers = max(0, self.scheduledBuffers - 1)
					if let nextBars {
						self.emit(["type": "bars", "id": item.id, "bars": nextBars])
					}
					if self.synthesisFinished && self.scheduledBuffers == 0 {
						self.finishNeuralUtterance(gen: gen, id: item.id)
					}
				}
			}
			if !player.isPlaying {
				player.play()
			}
		}

		synthesisFinished = true
		if scheduledBuffers == 0 {
			finishNeuralUtterance(gen: gen, id: item.id)
		}
	}

	private func finishNeuralUtterance(gen: Int, id: String) {
		guard genCounter.current() == gen, currentItem?.id == id else { return }
		currentItem = nil
		isPlayingNeural = false
		scheduledBuffers = 0
		synthesisFinished = false
		startedCurrent = false
		if sessionActive && inBackground { resetIdleTimer() }
		emit(["type": "done", "id": id])
		if queue.isEmpty {
			stopTtsPlayer()
			if !sessionActive { deactivateAudioSession() }
		} else {
			pumpQueue()
		}
	}

	private func speakWithSystem(item: Pending, gen: Int) {
		guard genCounter.current() == gen, currentItem?.id == item.id else { return }
		let utterance = AVSpeechUtterance(string: item.text)
		utterance.voice = Self.resolveVoice(language: item.language, text: item.text)
		ids[ObjectIdentifier(utterance)] = item.id
		activateAudioSession()
		if sessionActive {
			updateNowPlaying()
			syncBackgroundKeepAlive()
		}
		synthesizer.speak(utterance)
	}

	private func registerObservers() {
		let center = NotificationCenter.default
		observers.append(center.addObserver(
			forName: UIApplication.didEnterBackgroundNotification,
			object: nil,
			queue: .main
		) { [weak self] _ in
			MainActor.assumeIsolated { self?.handleDidEnterBackground() }
		})
		observers.append(center.addObserver(
			forName: UIApplication.willEnterForegroundNotification,
			object: nil,
			queue: .main
		) { [weak self] _ in
			MainActor.assumeIsolated { self?.handleWillEnterForeground() }
		})
		observers.append(center.addObserver(
			forName: AVAudioSession.interruptionNotification,
			object: AVAudioSession.sharedInstance(),
			queue: .main
		) { [weak self] note in
			let rawType = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
			let rawOptions = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt
			MainActor.assumeIsolated {
				self?.handleAudioInterruption(rawType: rawType, rawOptions: rawOptions)
			}
		})
		observers.append(center.addObserver(
			forName: .AVAudioEngineConfigurationChange,
			object: nil,
			queue: .main
		) { [weak self] note in
			let source = note.object as? AVAudioEngine
			MainActor.assumeIsolated {
				self?.handleEngineConfigChange(source: source)
			}
		})
	}

	private func handleDidEnterBackground() {
		inBackground = true
		if sessionActive {
			activateAudioSession()
			updateNowPlaying()
			syncBackgroundKeepAlive()
		} else {
			stop()
		}
	}

	private func handleWillEnterForeground() {
		inBackground = false
		cancelIdleTimer()
		stopKeepAlive()
	}

	private func handleAudioInterruption(rawType: UInt?, rawOptions: UInt?) {
		guard let rawType, let type = AVAudioSession.InterruptionType(rawValue: rawType) else { return }
		switch type {
		case .began:
			stopKeepAlive()
			if isPlayingNeural {
				stop(deactivateIfIdle: false)
			}
		case .ended:
			let options = AVAudioSession.InterruptionOptions(rawValue: rawOptions ?? 0)
			if options.contains(.shouldResume) && sessionActive {
				audioSessionMode = nil
				activateAudioSession()
				updateNowPlaying()
				syncBackgroundKeepAlive()
			}
		@unknown default:
			break
		}
	}

	private func handleEngineConfigChange(source: AVAudioEngine?) {
		guard let engine = audioEngine else { return }
		if let source, source !== engine { return }
		let interruptedNeural = isPlayingNeural ? currentItem : nil
		teardownAudioEngine()
		if let item = interruptedNeural {
			genCounter.increment()
			currentItem = nil
			scheduledBuffers = 0
			synthesisFinished = false
			startedCurrent = false
			emit(["type": "done", "id": item.id])
		}
		if sessionActive && inBackground {
			startKeepAlive()
		}
		if !queue.isEmpty && currentItem == nil {
			pumpQueue()
		}
	}

	private func resetIdleTimer() {
		cancelIdleTimer()
		guard sessionActive, inBackground else { return }
		let seconds = Self.idleTimeoutSeconds
		idleTask = Task { @MainActor [weak self] in
			try? await Task.sleep(for: .seconds(seconds), clock: .continuous)
			guard !Task.isCancelled, let self else { return }
			self.handleIdleTimeout()
		}
	}

	private func cancelIdleTimer() {
		idleTask?.cancel()
		idleTask = nil
	}

	private func handleIdleTimeout() {
		idleTask = nil
		guard sessionActive, inBackground else { return }
		if isBusy {
			resetIdleTimer()
			return
		}
		endSessionAndStop(emitRemoteStop: true)
		unloadNeuralAsync()
	}

	private func ensureAudioEngine() -> AVAudioEngine {
		if let existing = audioEngine { return existing }
		let engine = AVAudioEngine()
		audioEngine = engine
		return engine
	}

	private func ensureTtsPlayer(format: AVAudioFormat) -> AVAudioPlayerNode? {
		let engine = ensureAudioEngine()
		let player: AVAudioPlayerNode
		if let existing = ttsPlayer {
			player = existing
		} else {
			let created = AVAudioPlayerNode()
			engine.attach(created)
			ttsPlayer = created
			player = created
		}

		if ttsPlayerSampleRate != format.sampleRate {
			if player.isPlaying { player.stop() }
			engine.disconnectNodeOutput(player)
			engine.connect(player, to: engine.mainMixerNode, format: format)
			ttsPlayerSampleRate = format.sampleRate
		}

		if !engine.isRunning {
			engine.prepare()
			do {
				try engine.start()
			} catch {
				teardownAudioEngine()
				return nil
			}
		}
		if keepAliveRunning, let ka = keepAlivePlayer, !ka.isPlaying {
			ka.play()
		}
		return player
	}

	private func stopTtsPlayer() {
		isPlayingNeural = false
		ttsPlayer?.stop()
		if !keepAliveRunning {
			teardownAudioEngine()
		}
	}

	private func startKeepAlive() {
		guard sessionActive, inBackground, !keepAliveRunning else { return }
		activateAudioSession()
		guard let format = AVAudioFormat(standardFormatWithSampleRate: Self.keepAliveSampleRate, channels: 1),
			let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: Self.keepAliveFrameCount)
		else {
			return
		}
		buffer.frameLength = Self.keepAliveFrameCount
		if let channelData = buffer.floatChannelData {
			memset(channelData[0], 0, Int(buffer.frameCapacity) * MemoryLayout<Float>.size)
		}
		let engine = ensureAudioEngine()
		let player: AVAudioPlayerNode
		if let existing = keepAlivePlayer {
			player = existing
		} else {
			let created = AVAudioPlayerNode()
			engine.attach(created)
			engine.connect(created, to: engine.mainMixerNode, format: format)
			keepAlivePlayer = created
			player = created
		}
		if !engine.isRunning {
			engine.prepare()
			do {
				try engine.start()
			} catch {
				if !isPlayingNeural { teardownAudioEngine() }
				return
			}
		}
		player.stop()
		player.scheduleBuffer(buffer, at: nil, options: .loops)
		player.play()
		keepAliveRunning = true
	}

	private func stopKeepAlive() {
		keepAliveRunning = false
		keepAlivePlayer?.stop()
		if !isPlayingNeural {
			teardownAudioEngine()
		}
	}

	private func teardownAudioEngine() {
		keepAliveRunning = false
		isPlayingNeural = false
		keepAlivePlayer?.stop()
		ttsPlayer?.stop()
		audioEngine?.stop()
		audioEngine?.reset()
		keepAlivePlayer = nil
		ttsPlayer = nil
		ttsPlayerSampleRate = nil
		audioEngine = nil
	}

	private func updateNowPlaying() {
		guard sessionActive else { return }
		var info: [String: Any] = [
			MPMediaItemPropertyTitle: sessionTitle ?? "Pine",
			MPNowPlayingInfoPropertyPlaybackRate: 1.0,
			MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
			MPNowPlayingInfoPropertyIsLiveStream: true,
		]
		if let subtitle = sessionSubtitle {
			info[MPMediaItemPropertyArtist] = subtitle
		}
		MPNowPlayingInfoCenter.default().nowPlayingInfo = info
	}

	private func installRemoteCommands() {
		guard remoteTargets.isEmpty else { return }
		let center = MPRemoteCommandCenter.shared()
		let handler: (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus = { [weak self] _ in
			Task { @MainActor [weak self] in
				self?.endSessionAndStop(emitRemoteStop: true)
			}
			return .success
		}
		for command in [center.pauseCommand, center.stopCommand, center.togglePlayPauseCommand] {
			command.isEnabled = true
			remoteTargets.append((command, command.addTarget(handler: handler)))
		}
	}

	private func teardownRemoteCommands() {
		guard !remoteTargets.isEmpty else { return }
		for (command, target) in remoteTargets {
			command.removeTarget(target)
			command.isEnabled = false
		}
		remoteTargets.removeAll()
	}

	private static func detectLanguage(requested: String?, text: String) -> String? {
		let trimmed = requested?.trimmingCharacters(in: .whitespacesAndNewlines)
		if let trimmed, !trimmed.isEmpty {
			return trimmed
		}
		let recognizer = NLLanguageRecognizer()
		recognizer.processString(text)
		return recognizer.dominantLanguage?.rawValue
	}

	private static func resolveVoice(language: String?, text: String) -> AVSpeechSynthesisVoice? {
		let target = detectLanguage(requested: language, text: text)
		if let raw = target, !raw.isEmpty {
			if let exact = AVSpeechSynthesisVoice(language: raw) { return exact }
			let base = raw.split(separator: "-").first.map(String.init) ?? raw
			if let matched = AVSpeechSynthesisVoice.speechVoices().first(where: { $0.language.lowercased().hasPrefix(base.lowercased()) }) {
				return matched
			}
		}
		return AVSpeechSynthesisVoice(language: Locale.preferredLanguages.first ?? "en-US")
	}

	private func activateAudioSession() {
		let desired: AudioSessionMode = sessionActive ? .session : .oneShot
		if audioSessionMode == desired { return }
		let session = AVAudioSession.sharedInstance()
		let options: AVAudioSession.CategoryOptions = desired == .session ? [] : [.duckOthers]
		do {
			try session.setCategory(.playback, mode: .spokenAudio, options: options)
			try session.setActive(true)
			audioSessionMode = desired
		} catch {
			// Best effort: AVSpeechSynthesizer still speaks if another session category is already active.
		}
	}

	private func deactivateAudioSession() {
		guard audioSessionMode != nil else { return }
		audioSessionMode = nil
		try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
	}

	private func finishSystemUtterance(_ key: ObjectIdentifier, resetIdle: Bool) {
		guard let id = ids.removeValue(forKey: key) else { return }
		if currentItem?.id == id {
			currentItem = nil
		}
		if resetIdle && sessionActive && inBackground { resetIdleTimer() }
		emit(["type": "done", "id": id])
		if queue.isEmpty {
			if ids.isEmpty && !sessionActive { deactivateAudioSession() }
		} else if currentItem == nil {
			pumpQueue()
		}
	}

	nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
		let key = ObjectIdentifier(utterance)
		Task { @MainActor [weak self] in
			guard let self, let id = self.ids[key] else { return }
			self.lastPulseAt = 0
			if self.sessionActive && self.inBackground { self.resetIdleTimer() }
			self.emit(["type": "start", "id": id])
		}
	}

	nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, willSpeakRangeOfSpeechString characterRange: NSRange, utterance: AVSpeechUtterance) {
		let key = ObjectIdentifier(utterance)
		Task { @MainActor [weak self] in
			guard let self, let id = self.ids[key] else { return }
			let now = CFAbsoluteTimeGetCurrent()
			guard now - self.lastPulseAt >= 0.07 else { return }
			self.lastPulseAt = now
			self.emit(["type": "pulse", "id": id])
		}
	}

	nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
		let key = ObjectIdentifier(utterance)
		Task { @MainActor [weak self] in self?.finishSystemUtterance(key, resetIdle: true) }
	}

	nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
		let key = ObjectIdentifier(utterance)
		Task { @MainActor [weak self] in self?.finishSystemUtterance(key, resetIdle: false) }
	}
}
