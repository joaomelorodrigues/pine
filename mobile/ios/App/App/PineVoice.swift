// On-device dictation for iOS: turns what the owner says into text using Apple's on-device Speech
// recogniser (requiresOnDeviceRecognition = true), never sending audio off the phone. Mirrors
// src/tui/voice.swift so the page receives the same `voice` events (`ready`, `partial`, `done`).
import AVFoundation
import Foundation
import Speech

@MainActor
final class PineVoice {
	private let emit: ([String: Any]) -> Void
	private var sessionId = 0
	private var active = false
	private var stopping = false
	private var lastText = ""
	private var audioEngine: AVAudioEngine?
	private var request: SFSpeechAudioBufferRecognitionRequest?
	private var task: SFSpeechRecognitionTask?
	private var finishTask: Task<Void, Never>?
	private var interruptionObserver: NSObjectProtocol?

	init(emit: @escaping ([String: Any]) -> Void) {
		self.emit = emit
	}

	func start(language: String?) async throws {
		let speechStatus = await withCheckedContinuation { (c: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
			SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) }
		}
		guard speechStatus == .authorized else {
			throw VoiceError("Pine may not use speech recognition. Allow it in Settings > Pine > Speech Recognition, then try again.")
		}

		let micGranted = await AVAudioApplication.requestRecordPermission()
		guard micGranted else {
			throw VoiceError("Pine may not use the microphone. Allow it in Settings > Pine > Microphone, then try again.")
		}

		let wanted = resolveLocale(language)
		guard let recognizer = resolveRecognizer(for: wanted) else {
			throw VoiceError("This device cannot recognise \(wanted.identifier) on the device. Add the language in Settings > General > Keyboard > Dictation Languages, then try again.")
		}
		guard recognizer.isAvailable else {
			throw VoiceError("Speech recognition is not available right now. Try again in a moment.")
		}

		// Replace any active session silently, matching desktop's single recogniser per window.
		teardown(notifyDone: false)
		let mine = sessionId + 1
		sessionId = mine
		active = true
		stopping = false
		lastText = ""

		let session = AVAudioSession.sharedInstance()
		do {
			try session.setCategory(.record, mode: .measurement, options: [.duckOthers])
			try session.setActive(true, options: .notifyOthersOnDeactivation)
		} catch {
			active = false
			throw VoiceError("The microphone could not be started (\(error.localizedDescription)).")
		}

		let req = SFSpeechAudioBufferRecognitionRequest()
		req.requiresOnDeviceRecognition = true
		req.shouldReportPartialResults = true
		request = req

		let engine = AVAudioEngine()
		let input = engine.inputNode
		let format = input.outputFormat(forBus: 0)
		guard format.sampleRate > 0 else {
			teardown(notifyDone: false)
			throw VoiceError("This device has no microphone input available.")
		}

		var lastLevelAt: CFAbsoluteTime = 0
		input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
			req.append(buffer)
			let now = CFAbsoluteTimeGetCurrent()
			if now - lastLevelAt >= 0.065, let data = buffer.floatChannelData?[0], buffer.frameLength > 0 {
				lastLevelAt = now
				let count = Int(buffer.frameLength)
				var sum: Float = 0
				for i in 0..<count {
					let sample = data[i]
					sum += sample * sample
				}
				let rms = sqrt(sum / Float(count))
				let db = 20 * log10(max(rms, 1e-6))
				let level = Double(min(1, max(0, (db + 50) / 42)))
				Task { @MainActor [weak self] in
					guard let self, self.active, self.sessionId == mine else { return }
					self.emit(["type": "level", "level": level])
				}
			}
		}
		audioEngine = engine

		interruptionObserver = NotificationCenter.default.addObserver(
			forName: AVAudioSession.interruptionNotification,
			object: session,
			queue: .main
		) { [weak self] note in
			guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
			      let type = AVAudioSession.InterruptionType(rawValue: raw),
			      type == .began else { return }
			Task { @MainActor [weak self] in
				guard let self, self.active, self.sessionId == mine else { return }
				self.finish(mine: mine, text: self.lastText, error: nil)
			}
		}

		task = recognizer.recognitionTask(with: req) { [weak self] result, error in
			let text = result?.bestTranscription.formattedString
			let isFinal = result?.isFinal ?? false
			let errMessage = error?.localizedDescription
			Task { @MainActor [weak self] in
				guard let self, self.active, self.sessionId == mine else { return }
				if let text {
					self.lastText = text
					if isFinal {
						self.finish(mine: mine, text: text, error: nil)
						return
					}
					self.emit(["type": "partial", "text": text])
				}
				if let errMessage {
					if self.stopping || !self.lastText.isEmpty {
						self.finish(mine: mine, text: self.lastText, error: nil)
					} else if errMessage.contains("Dictation") {
						self.finish(mine: mine, text: "", error: "Speech recognition is switched off on this device. Turn on Dictation in Settings > General > Keyboard, then try again.")
					} else {
						self.finish(mine: mine, text: "", error: errMessage)
					}
				}
			}
		}

		engine.prepare()
		do {
			try engine.start()
		} catch {
			teardown(notifyDone: false)
			throw VoiceError("The microphone could not be started (\(error.localizedDescription)).")
		}

		emit(["type": "ready"])
	}

	func stop(cancel: Bool, notifyDone: Bool = false) {
		guard active else { return }
		if cancel {
			teardown(notifyDone: notifyDone)
			return
		}
		stopping = true
		let mine = sessionId
		stopAudio()
		request?.endAudio()
		// The last words arrive a moment after audio ends; cap the wait so the UI never hangs.
		finishTask?.cancel()
		finishTask = Task { @MainActor [weak self] in
			try? await Task.sleep(nanoseconds: 4_000_000_000)
			guard let self, !Task.isCancelled, self.active, self.sessionId == mine else { return }
			self.finish(mine: mine, text: self.lastText, error: nil)
		}
	}

	func cancelFromLifecycle() {
		stop(cancel: true, notifyDone: true)
	}

	private func finish(mine: Int, text: String, error: String?) {
		guard active, sessionId == mine else { return }
		teardown(notifyDone: false)
		var payload: [String: Any] = ["type": "done"]
		if !text.isEmpty { payload["text"] = text }
		if let error, !error.isEmpty { payload["error"] = error }
		emit(payload)
	}

	private func stopAudio() {
		if let engine = audioEngine {
			engine.stop()
			engine.inputNode.removeTap(onBus: 0)
			audioEngine = nil
		}
		try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
	}

	private func teardown(notifyDone: Bool) {
		finishTask?.cancel()
		finishTask = nil
		if let obs = interruptionObserver {
			NotificationCenter.default.removeObserver(obs)
			interruptionObserver = nil
		}
		let wasActive = active
		active = false
		stopping = false
		let text = lastText
		lastText = ""
		stopAudio()
		request?.endAudio()
		request = nil
		task?.cancel()
		task = nil
		if notifyDone && wasActive {
			var payload: [String: Any] = ["type": "done"]
			if !text.isEmpty { payload["text"] = text }
			emit(payload)
		}
	}

	private func resolveLocale(_ language: String?) -> Locale {
		let trimmed = language?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
		if !trimmed.isEmpty { return Locale(identifier: trimmed) }
		let base = Locale.current.identifier.components(separatedBy: "@").first ?? Locale.current.identifier
		return Locale(identifier: base)
	}

	/**
	 * Resolve a regional locale (such as `en-FR` when UI language is English in France) to an
	 * on-device SFSpeechRecognizer supporting the same primary language (such as `en-US`).
	 */
	private func resolveRecognizer(for wanted: Locale) -> SFSpeechRecognizer? {
		if let direct = SFSpeechRecognizer(locale: wanted), direct.supportsOnDeviceRecognition {
			return direct
		}
		let base = wanted.language.languageCode?.identifier.lowercased()
			?? wanted.identifier.lowercased().replacingOccurrences(of: "_", with: "-").components(separatedBy: "-").first
			?? ""
		guard !base.isEmpty else { return nil }
		let canonical = base == "en" ? "en-us" : "\(base)-\(base)"
		let candidates = SFSpeechRecognizer.supportedLocales()
			.filter {
				let norm = $0.identifier.lowercased().replacingOccurrences(of: "_", with: "-")
				return norm == base || norm.hasPrefix("\(base)-")
			}
			.sorted { lhs, rhs in
				let l = lhs.identifier.lowercased().replacingOccurrences(of: "_", with: "-")
				let r = rhs.identifier.lowercased().replacingOccurrences(of: "_", with: "-")
				if (l == canonical) != (r == canonical) { return l == canonical }
				return l < r
			}
		for candidate in candidates {
			if let rec = SFSpeechRecognizer(locale: candidate), rec.supportsOnDeviceRecognition {
				return rec
			}
		}
		return nil
	}
}

private struct VoiceError: LocalizedError {
	let message: String
	init(_ message: String) { self.message = message }
	var errorDescription: String? { message }
}
