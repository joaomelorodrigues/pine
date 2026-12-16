import Accelerate
import AVFoundation
import Foundation
import NaturalLanguage

/// On-device text-to-speech for iOS Voice Mode (`AVSpeechSynthesizer`).
///
/// - In full-duplex Voice Mode (`PineAudioPipeline.isActive`), synthesises utterances to PCM via
///   `AVSpeechSynthesizer.write(_:toBufferCallback:)` and schedules them onto the shared
///   `VoiceProcessingIO` `AVAudioPlayerNode` so hardware AEC cancels TTS cleanly and emits live
///   24-band FFT `bars` + speaker RMS for residual-echo barge-in gating.
/// - Outside full-duplex mode (or Simulator fallback), speaks directly with `AVSpeechSynthesizer`
///   (`.playback` / `.duckOthers`) and word-range `pulse` events.
@MainActor
final class PineSpeech: NSObject, AVSpeechSynthesizerDelegate {
	private struct Pending {
		let id: String
		let text: String
		let language: String?
	}

	private struct PlaybackSlice {
		let startFrame: Int64
		let endFrame: Int64
		let rms: Float
		let bars: [Int]?
	}

	private static let sliceFrames = 1200 // 50 ms at 24 kHz

	private let emit: ([String: Any]) -> Void
	private let pipeline: PineAudioPipeline?
	private var synthesizer = AVSpeechSynthesizer()
	private var ids = [ObjectIdentifier: String]()
	private var seq = 0
	private var audioActive = false
	private var lastPulseAt: CFAbsoluteTime = 0

	// Full-duplex buffer-backed playback queue state.
	private var queue = [Pending]()
	private var currentItem: Pending?
	private var playbackGen = 0
	private var scheduledBuffers = 0
	private var synthesisFinished = false
	private var startedCurrent = false
	private var writeInFlight = false
	private var playbackTimeline = [PlaybackSlice]()
	private var playbackTimelineIndex = 0
	private var lastEmittedSliceIndex = -1
	private var meterTimer: Timer?

	init(pipeline: PineAudioPipeline? = nil, emit: @escaping ([String: Any]) -> Void) {
		self.pipeline = pipeline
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

		if pipeline?.isActive == true {
			queue.append(Pending(id: uttId, text: clean, language: language))
			if currentItem == nil {
				pumpPipelineQueue()
			}
			return
		}

		let utterance = AVSpeechUtterance(string: clean)
		utterance.voice = Self.resolveVoice(language: language, text: clean)
		ids[ObjectIdentifier(utterance)] = uttId
		activateAudioSession()
		synthesizer.speak(utterance)
	}

	func stop() {
		stopInternal(notifyActive: true)
	}

	/// Called from the audio tap on confirmed vocal barge-in; playerNode is already silenced.
	nonisolated func stopImmediateForBargeIn() {
		Task { @MainActor [weak self] in
			guard let self else { return }
			self.stopInternal(notifyActive: false)
			self.emit(["type": "bargeIn"])
		}
	}

	func stopFromLifecycle() {
		stop()
	}

	/// Called when AVAudioSession is interrupted (phone call, Siri, route failure): stops playback
	/// cleanly and clears the queue without falling back to direct `AVSpeechSynthesizer.speak()`.
	func stopForInterruption() {
		stopInternal(notifyActive: true)
	}

	private func stopInternal(notifyActive: Bool) {
		playbackGen += 1
		stopMeterTimer()
		playbackTimeline.removeAll()
		playbackTimelineIndex = 0
		lastEmittedSliceIndex = -1
		var droppedIds = Array(ids.values)
		ids.removeAll()
		if let cur = currentItem {
			droppedIds.append(cur.id)
			currentItem = nil
		}
		for item in queue {
			droppedIds.append(item.id)
		}
		queue.removeAll()
		scheduledBuffers = 0
		synthesisFinished = false
		startedCurrent = false

		pipeline?.stopTtsPlaybackNow()
		synthesizer.stopSpeaking(at: .immediate)
		if writeInFlight {
			// `write(_:toBufferCallback:)` does not always cancel cleanly via `stopSpeaking`;
			// replace the synthesizer instance so stale render work cannot block the next utterance.
			writeInFlight = false
			synthesizer.delegate = nil
			let fresh = AVSpeechSynthesizer()
			fresh.delegate = self
			synthesizer = fresh
		}
		deactivateAudioSession()
		if notifyActive {
			for id in droppedIds {
				emit(["type": "done", "id": id])
			}
		}
	}

	private func startMeterTimer(gen: Int, id: String) {
		stopMeterTimer()
		let timer = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
			MainActor.assumeIsolated {
				self?.tickMeter(gen: gen, id: id)
			}
		}
		RunLoop.main.add(timer, forMode: .common)
		meterTimer = timer
	}

	private func stopMeterTimer() {
		meterTimer?.invalidate()
		meterTimer = nil
	}

	private func tickMeter(gen: Int, id: String) {
		guard playbackGen == gen, currentItem?.id == id, let pipe = pipeline, pipe.isActive else {
			stopMeterTimer()
			return
		}
		guard let frame = pipe.currentPlaybackFrame(), !playbackTimeline.isEmpty else { return }
		while playbackTimelineIndex + 1 < playbackTimeline.count &&
			playbackTimeline[playbackTimelineIndex + 1].startFrame <= frame {
			playbackTimelineIndex += 1
		}
		let slice = playbackTimeline[playbackTimelineIndex]
		pipe.onTtsPlaybackRms(slice.rms)
		if playbackTimelineIndex != lastEmittedSliceIndex, let bars = slice.bars {
			lastEmittedSliceIndex = playbackTimelineIndex
			emit(["type": "bars", "id": id, "bars": bars])
		}
	}

	private func pumpPipelineQueue() {
		guard currentItem == nil else { return }
		guard let pipe = pipeline, pipe.isActive else {
			// Pipeline stopped mid-queue (background/interruption): finish cleanly without falling
			// back to direct `synthesizer.speak()` over an interrupted audio session.
			let dropped = queue
			queue.removeAll()
			for item in dropped {
				emit(["type": "done", "id": item.id])
			}
			return
		}
		guard !queue.isEmpty else {
			pipe.onTtsPlaybackStop()
			return
		}

		let item = queue.removeFirst()
		currentItem = item
		playbackGen += 1
		let gen = playbackGen
		scheduledBuffers = 0
		synthesisFinished = false
		startedCurrent = false
		writeInFlight = true
		playbackTimeline.removeAll()
		playbackTimelineIndex = 0
		lastEmittedSliceIndex = -1
		stopMeterTimer()

		let utterance = AVSpeechUtterance(string: item.text)
		utterance.voice = Self.resolveVoice(language: item.language, text: item.text)
		let targetFormat = pipe.ttsPlaybackFormat
		let meter = PineStreamingMeter(sampleRate: targetFormat.sampleRate)
		var converter: AVAudioConverter?
		var lastSourceFormat: AVAudioFormat?
		var cursorFrame: Int64 = 0

		synthesizer.write(utterance) { [weak self, weak pipe] buffer in
			guard let pcm = buffer as? AVAudioPCMBuffer else { return }
			if pcm.frameLength == 0 {
				DispatchQueue.main.async {
					MainActor.assumeIsolated {
						guard let self, self.playbackGen == gen, self.currentItem?.id == item.id else { return }
						self.writeInFlight = false
						self.synthesisFinished = true
						if self.scheduledBuffers == 0 {
							self.finishPipelineUtterance(gen: gen, id: item.id)
						}
					}
				}
				return
			}

			// Convert synthesised speech buffer into the fixed VPIO playerNode format (24 kHz mono Float32).
			let playBuffer: AVAudioPCMBuffer
			if pcm.format.sampleRate == targetFormat.sampleRate &&
				pcm.format.channelCount == targetFormat.channelCount &&
				pcm.format.commonFormat == targetFormat.commonFormat {
				playBuffer = pcm
			} else {
				if converter == nil || lastSourceFormat != pcm.format {
					converter = AVAudioConverter(from: pcm.format, to: targetFormat)
					lastSourceFormat = pcm.format
				}
				guard let conv = converter else { return }
				let ratio = targetFormat.sampleRate / pcm.format.sampleRate
				let cap = AVAudioFrameCount(ceil(Double(pcm.frameLength) * ratio)) + 16
				guard let outBuf = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: cap) else { return }
				var consumed = false
				var convErr: NSError?
				conv.convert(to: outBuf, error: &convErr) { _, outStatus in
					if consumed {
						outStatus.pointee = .noDataNow
						return nil
					}
					consumed = true
					outStatus.pointee = .haveData
					return pcm
				}
				guard convErr == nil, outBuf.frameLength > 0 else { return }
				playBuffer = outBuf
			}

			var slices = [PlaybackSlice]()
			if let samples = playBuffer.floatChannelData?[0], playBuffer.frameLength > 0 {
				let total = Int(playBuffer.frameLength)
				var offset = 0
				while offset < total {
					let chunkLen = min(Self.sliceFrames, total - offset)
					let ptr = samples.advanced(by: offset)
					var rms: Float = 0
					vDSP_rmsqv(ptr, 1, &rms, vDSP_Length(chunkLen))
					var chunkBars: [Int]? = nil
					meter.add(samples: ptr, count: chunkLen) { bars in
						chunkBars = bars
					}
					let start = cursorFrame
					let end = cursorFrame + Int64(chunkLen)
					slices.append(PlaybackSlice(startFrame: start, endFrame: end, rms: rms, bars: chunkBars))
					cursorFrame = end
					offset += chunkLen
				}
			}

			// Dispatch strictly FIFO on the main queue so scheduled buffers preserve synthesis order
			// and RMS/bars are emitted at actual playback speed via the 50 ms meter timer.
			DispatchQueue.main.async {
				MainActor.assumeIsolated {
					guard let self, let pipe, self.playbackGen == gen, self.currentItem?.id == item.id else { return }
					self.playbackTimeline.append(contentsOf: slices)
					if !self.startedCurrent {
						self.startedCurrent = true
						pipe.resetTtsPlaybackClock()
						pipe.onTtsPlaybackStart()
						self.emit(["type": "start", "id": item.id])
						self.startMeterTimer(gen: gen, id: item.id)
					}
					self.scheduledBuffers += 1
					let scheduled = pipe.scheduleTtsBuffer(playBuffer) { [weak self] in
						DispatchQueue.main.async {
							MainActor.assumeIsolated {
								guard let self, self.playbackGen == gen, self.currentItem?.id == item.id else { return }
								self.scheduledBuffers = max(0, self.scheduledBuffers - 1)
								if self.synthesisFinished && self.scheduledBuffers == 0 {
									self.finishPipelineUtterance(gen: gen, id: item.id)
								}
							}
						}
					}
					if !scheduled {
						self.scheduledBuffers = max(0, self.scheduledBuffers - 1)
						if self.synthesisFinished && self.scheduledBuffers == 0 {
							self.finishPipelineUtterance(gen: gen, id: item.id)
						}
					}
				}
			}
		}
	}

	private func finishPipelineUtterance(gen: Int, id: String) {
		guard playbackGen == gen, currentItem?.id == id else { return }
		stopMeterTimer()
		playbackTimeline.removeAll()
		playbackTimelineIndex = 0
		lastEmittedSliceIndex = -1
		currentItem = nil
		scheduledBuffers = 0
		synthesisFinished = false
		startedCurrent = false
		writeInFlight = false
		emit(["type": "done", "id": id])
		if queue.isEmpty {
			pipeline?.onTtsPlaybackStop()
		} else {
			pumpPipelineQueue()
		}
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
