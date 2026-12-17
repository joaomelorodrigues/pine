import AVFoundation
import Foundation
import MediaPlayer
import NaturalLanguage
import UIKit

/// On-device text-to-speech for iOS Read Aloud (`AVSpeechSynthesizer`).
///
/// - Uses installed on-device system voices (`AVSpeechSynthesisVoice`).
/// - When a Read Aloud playback session is active (`setSession(active: true, ...)`):
///   - Activates `.playback` / `.spokenAudio` without `.duckOthers` so iOS recognises Pine as the
///     primary Now Playing background audio source and routes lock-screen controls to it.
///   - Publishes `MPNowPlayingInfoCenter` metadata and handles `MPRemoteCommandCenter`
///     pause/stop/toggle commands by stopping playback and emitting `{ type: "remoteStop" }`.
///   - While in background, loops a tiny silent PCM buffer via `AVAudioEngine` so iOS keeps the
///     WebView/SSE stream alive between utterances, with a 15-minute idle auto-stop for battery.
/// - For one-shot speaking without an active session, activates `.playback` with `.duckOthers`
///   only while speaking and deactivates cleanly when the queue drains or is stopped.
/// - Emits `{ type: "start" | "pulse" | "done" | "remoteStop", id?, error? }` matching desktop's
///   `pine:speech` contract.
@MainActor
final class PineSpeech: NSObject, AVSpeechSynthesizerDelegate {
	private enum AudioSessionMode {
		case oneShot
		case session
	}

	private static let idleTimeoutSeconds: TimeInterval = 15 * 60
	private static let keepAliveSampleRate: Double = 16_000
	private static let keepAliveFrameCount: AVAudioFrameCount = 16_000

	private let emit: ([String: Any]) -> Void
	private let synthesizer = AVSpeechSynthesizer()
	private var ids = [ObjectIdentifier: String]()
	private var seq = 0
	private var audioSessionMode: AudioSessionMode?
	private var lastPulseAt: CFAbsoluteTime = 0

	private var sessionActive = false
	private var sessionTitle: String?
	private var sessionSubtitle: String?
	private var inBackground = false
	private var idleTask: Task<Void, Never>?

	private var keepAliveEngine: AVAudioEngine?
	private var keepAlivePlayer: AVAudioPlayerNode?
	private var remoteTargets: [(MPRemoteCommand, Any)] = []
	private var observers: [NSObjectProtocol] = []

	init(emit: @escaping ([String: Any]) -> Void) {
		self.emit = emit
		super.init()
		synthesizer.delegate = self
		inBackground = UIApplication.shared.applicationState == .background
		registerObservers()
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
			if ids.isEmpty { deactivateAudioSession() }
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
		let utterance = AVSpeechUtterance(string: clean)
		utterance.voice = Self.resolveVoice(language: language, text: clean)
		ids[ObjectIdentifier(utterance)] = uttId
		activateAudioSession()
		if sessionActive {
			updateNowPlaying()
			syncBackgroundKeepAlive()
		}
		synthesizer.speak(utterance)
	}

	func stop() {
		stop(deactivateIfIdle: true)
	}

	func shutdown() {
		for obs in observers { NotificationCenter.default.removeObserver(obs) }
		observers.removeAll()
		endSessionAndStop(emitRemoteStop: false)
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
		let activeIds = Array(ids.values)
		ids.removeAll()
		if synthesizer.isSpeaking || synthesizer.isPaused {
			synthesizer.stopSpeaking(at: .immediate)
		}
		if deactivateIfIdle && !sessionActive {
			deactivateAudioSession()
		}
		for id in activeIds {
			emit(["type": "done", "id": id])
		}
	}

	private func endSessionAndStop(emitRemoteStop: Bool) {
		let wasActive = sessionActive || !ids.isEmpty
		clearSession()
		stop(deactivateIfIdle: true)
		if emitRemoteStop && wasActive {
			emit(["type": "remoteStop"])
		}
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
		guard keepAliveEngine != nil, sessionActive, inBackground else { return }
		if let source, source !== keepAliveEngine { return }
		stopKeepAlive()
		startKeepAlive()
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
		if !ids.isEmpty || synthesizer.isSpeaking {
			resetIdleTimer()
			return
		}
		endSessionAndStop(emitRemoteStop: true)
	}

	private func startKeepAlive() {
		guard sessionActive, inBackground, keepAliveEngine == nil else { return }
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
		let engine = AVAudioEngine()
		let player = AVAudioPlayerNode()
		engine.attach(player)
		engine.connect(player, to: engine.mainMixerNode, format: format)
		engine.prepare()
		do {
			try engine.start()
			player.scheduleBuffer(buffer, at: nil, options: .loops)
			player.play()
			keepAliveEngine = engine
			keepAlivePlayer = player
		} catch {
			engine.stop()
		}
	}

	private func stopKeepAlive() {
		guard keepAliveEngine != nil || keepAlivePlayer != nil else { return }
		keepAlivePlayer?.stop()
		keepAliveEngine?.stop()
		keepAliveEngine?.reset()
		keepAlivePlayer = nil
		keepAliveEngine = nil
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

	private static func resolveVoice(language: String?, text: String) -> AVSpeechSynthesisVoice? {
		let requested = language?.trimmingCharacters(in: .whitespacesAndNewlines)
		let target: String?
		if let requested, !requested.isEmpty {
			target = requested
		} else {
			let recognizer = NLLanguageRecognizer()
			recognizer.processString(text)
			target = recognizer.dominantLanguage?.rawValue
		}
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

	private func finishUtterance(_ key: ObjectIdentifier, resetIdle: Bool) {
		guard let id = ids.removeValue(forKey: key) else { return }
		if ids.isEmpty && !sessionActive { deactivateAudioSession() }
		if resetIdle && sessionActive && inBackground { resetIdleTimer() }
		emit(["type": "done", "id": id])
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
		Task { @MainActor [weak self] in self?.finishUtterance(key, resetIdle: true) }
	}

	nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
		let key = ObjectIdentifier(utterance)
		Task { @MainActor [weak self] in self?.finishUtterance(key, resetIdle: false) }
	}
}
