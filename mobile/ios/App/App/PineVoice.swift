// On-device dictation for iOS: turns what the owner says into text using Apple's on-device Speech
// recogniser (requiresOnDeviceRecognition = true), never sending audio off the phone. Mirrors
// src/tui/voice.swift so the page receives the same `voice` events (`ready`, `partial`, `done`).
import AVFoundation
import Foundation
import Speech

@MainActor
final class PineVoice {
	private let emit: ([String: Any]) -> Void
	private let pipeline: PineAudioPipeline?
	private var sessionId = 0
	private var active = false
	private var stopping = false
	private var lastText = ""
	private var audioEngine: AVAudioEngine?
	private var detachPipelineSink: (() -> Void)?
	private var request: SFSpeechAudioBufferRecognitionRequest?
	private var task: SFSpeechRecognitionTask?
	private var finishTask: Task<Void, Never>?
	private var interruptionObserver: NSObjectProtocol?

	init(pipeline: PineAudioPipeline? = nil, emit: @escaping ([String: Any]) -> Void) {
		self.pipeline = pipeline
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

		let req = SFSpeechAudioBufferRecognitionRequest()
		req.requiresOnDeviceRecognition = true
		req.shouldReportPartialResults = true
		request = req

		let usingSharedPipeline = pipeline?.isActive == true
		if usingSharedPipeline, let pipe = pipeline {
			guard let detach = pipe.attachSttSink(request: req, usePreRoll: true, onBars: { [weak self] bars in
				Task { @MainActor [weak self] in
					guard let self, self.active, self.sessionId == mine else { return }
					self.emit(["type": "bars", "bars": bars])
				}
			}) else {
				teardown(notifyDone: false)
				throw VoiceError("The shared audio pipeline could not attach speech recognition.")
			}
			detachPipelineSink = detach
		} else {
			let session = AVAudioSession.sharedInstance()
			do {
				try session.setCategory(.record, mode: .measurement, options: [.duckOthers])
				try session.setActive(true, options: .notifyOthersOnDeactivation)
			} catch {
				active = false
				throw VoiceError("The microphone could not be started (\(error.localizedDescription)).")
			}

			let engine = AVAudioEngine()
			let input = engine.inputNode
			let format = input.outputFormat(forBus: 0)
			guard format.sampleRate > 0 else {
				teardown(notifyDone: false)
				throw VoiceError("This device has no microphone input available.")
			}

			let meter = PineStreamingMeter(sampleRate: format.sampleRate)
			input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
				req.append(buffer)
				guard let data = buffer.floatChannelData?[0], buffer.frameLength > 0 else { return }
				meter.add(samples: data, count: Int(buffer.frameLength)) { bars in
					Task { @MainActor [weak self] in
						guard let self, self.active, self.sessionId == mine else { return }
						self.emit(["type": "bars", "bars": bars])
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

		if let engine = audioEngine {
			engine.prepare()
			do {
				try engine.start()
			} catch {
				teardown(notifyDone: false)
				throw VoiceError("The microphone could not be started (\(error.localizedDescription)).")
			}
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
		if let detach = detachPipelineSink {
			detachPipelineSink = nil
			detach()
		}
		if let engine = audioEngine {
			engine.stop()
			engine.inputNode.removeTap(onBus: 0)
			audioEngine = nil
			try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
		}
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

/// Real-time 24-band FFT meter matching `src/tui/levels.ts` (80 Hz - 8 kHz, 100 ms rows, 42 dB range, fall 56).
final class PineStreamingMeter: @unchecked Sendable {
	private static let bands = 24
	private static let step = 0.1
	private static let range = 42.0
	private static let silence = -58.0
	private static let fall = 56

	private let rate: Double
	private let size: Int
	private let window: [Double]
	private let cosTable: [Double]
	private let sinTable: [Double]
	private let swap: [Int]
	private var re: [Double]
	private var im: [Double]
	private let edges: [Double]
	private var held: [Double]
	private let full: Double
	private var prev = [Int](repeating: 0, count: 24)
	private var loudest = -24.0
	private var at = 0
	private var row = 0
	private var until: Int

	init(sampleRate: Double) {
		self.rate = sampleRate
		var s = 64
		while s * 2 <= Int(sampleRate * Self.step) { s *= 2 }
		self.size = s
		self.window = (0..<s).map { 0.5 - 0.5 * cos(2.0 * Double.pi * Double($0) / Double(s)) }
		self.cosTable = (0..<(s / 2)).map { cos(2.0 * Double.pi * Double($0) / Double(s)) }
		self.sinTable = (0..<(s / 2)).map { sin(2.0 * Double.pi * Double($0) / Double(s)) }
		let bits = Int(round(log2(Double(s))))
		self.swap = (0..<s).map { i in
			var r = 0
			for b in 0..<bits { r |= ((i >> b) & 1) << (bits - 1 - b) }
			return r
		}
		self.re = [Double](repeating: 0, count: s)
		self.im = [Double](repeating: 0, count: s)
		let low = 80.0
		let high = min(8000.0, sampleRate / 2.0)
		self.edges = (0...Self.bands).map { i in
			let hz = low * pow(high / low, Double(i) / Double(Self.bands))
			return hz * Double(s) / sampleRate + 0.5
		}
		self.held = [Double](repeating: 0, count: s)
		self.full = 1.5 * pow(Double(s) / 4.0, 2.0)
		self.until = Int(round(sampleRate * Self.step))
	}

	func add(samples: UnsafePointer<Float>, count: Int, onRow: ([Int]) -> Void) {
		for i in 0..<count {
			if at < size { held[at] = Double(samples[i]) }
			at += 1
			if at >= until {
				onRow(measure())
			}
		}
	}

	private func measure() -> [Int] {
		if at < size {
			for i in at..<size { held[i] = 0 }
		}
		for i in 0..<size {
			re[swap[i]] = held[i] * window[i]
			im[i] = 0
		}
		var half = 1
		while half < size {
			let stride = size / (half * 2)
			var start = 0
			while start < size {
				for k in 0..<half {
					let a = start + k
					let b = a + half
					let wr = cosTable[k * stride]
					let wi = -sinTable[k * stride]
					let tr = re[b] * wr - im[b] * wi
					let ti = re[b] * wi + im[b] * wr
					re[b] = re[a] - tr
					im[b] = im[a] - ti
					re[a] += tr
					im[a] += ti
				}
				start += half * 2
			}
			half *= 2
		}
		var db = [Double](repeating: -.infinity, count: Self.bands)
		var rowMax = -Double.infinity
		for band in 0..<Self.bands {
			let from = edges[band]
			let to = min(edges[band + 1], Double(size) / 2.0)
			var power = 0.0
			var k = Int(floor(from))
			while Double(k) < to {
				let weight = min(Double(k + 1), to) - max(Double(k), from)
				power += (re[k] * re[k] + im[k] * im[k]) * weight
				k += 1
			}
			let val = power > 0 ? 10.0 * log10(power / full) : -.infinity
			db[band] = val
			if val > rowMax { rowMax = val }
		}
		if rowMax > loudest {
			loudest = rowMax
		} else {
			loudest = max(-24.0, loudest - 0.15)
		}
		var out = [Int](repeating: 0, count: Self.bands)
		for b in 0..<Self.bands {
			let level: Int
			if db[b] < Self.silence {
				level = 0
			} else {
				level = Int(round(max(0.0, min(1.0, (db[b] - loudest) / Self.range + 1.0)) * 255.0))
			}
			let v = max(level, max(0, prev[b] - Self.fall))
			prev[b] = v
			out[b] = v
		}
		row += 1
		at = 0
		until = Int(round(Double(row + 1) * rate * Self.step)) - Int(round(Double(row) * rate * Self.step))
		return out
	}
}
