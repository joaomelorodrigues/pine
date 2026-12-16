import AVFoundation
import Foundation
import NaturalLanguage

/// On-device text-to-speech for iOS Voice Mode (`AVSpeechSynthesizer`).
///
/// - Uses installed on-device system voices (`AVSpeechSynthesisVoice`).
/// - Activates `.playback` with `.duckOthers` only while speaking and deactivates cleanly when the
///   queue drains or is stopped.
/// - Emits `{ type: "start" | "done", id?, error? }` matching desktop's `pine:speech` contract.
@MainActor
final class PineSpeech: NSObject, AVSpeechSynthesizerDelegate {
	private let emit: ([String: Any]) -> Void
	private let synthesizer = AVSpeechSynthesizer()
	private var ids = [ObjectIdentifier: String]()
	private var seq = 0
	private var audioActive = false
	private var lastPulseAt: CFAbsoluteTime = 0

	init(emit: @escaping ([String: Any]) -> Void) {
		self.emit = emit
		super.init()
		synthesizer.delegate = self
	}

	func speak(text: String, id: String?, language: String?, flush: Bool) {
		let clean = text.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !clean.isEmpty else { return }
		if flush { stop() }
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
		synthesizer.speak(utterance)
	}

	func stop() {
		let activeIds = Array(ids.values)
		ids.removeAll()
		if synthesizer.isSpeaking || synthesizer.isPaused {
			synthesizer.stopSpeaking(at: .immediate)
		}
		deactivateAudioSession()
		for id in activeIds {
			emit(["type": "done", "id": id])
		}
	}

	func stopFromLifecycle() {
		stop()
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
		guard !audioActive else { return }
		let session = AVAudioSession.sharedInstance()
		do {
			try session.setCategory(.playback, mode: .spokenAudio, options: [.duckOthers])
			try session.setActive(true)
			audioActive = true
		} catch {
			// Best effort: AVSpeechSynthesizer still speaks if another session category is already active.
		}
	}

	private func deactivateAudioSession() {
		guard audioActive else { return }
		audioActive = false
		try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
	}

	nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
		let key = ObjectIdentifier(utterance)
		Task { @MainActor [weak self] in
			guard let self, let id = self.ids[key] else { return }
			self.lastPulseAt = 0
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
		Task { @MainActor [weak self] in
			guard let self, let id = self.ids.removeValue(forKey: key) else { return }
			if self.ids.isEmpty { self.deactivateAudioSession() }
			self.emit(["type": "done", "id": id])
		}
	}

	nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
		let key = ObjectIdentifier(utterance)
		Task { @MainActor [weak self] in
			guard let self, let id = self.ids.removeValue(forKey: key) else { return }
			if self.ids.isEmpty { self.deactivateAudioSession() }
			self.emit(["type": "done", "id": id])
		}
	}
}
