import Accelerate
import AVFoundation
import Foundation
import NaturalLanguage

/// On-device text-to-speech for iOS Voice Mode (`PineNeuralTts` + `AVSpeechSynthesizer`).
///
/// - When an on-device neural voice pack is selected and installed (`PineVoiceModels`, ADR 0012),
///   synthesises Float32 PCM off the main thread via `sherpa-onnx` with immediate abort support on
///   barge-in/stop, falling back seamlessly to `AVSpeechSynthesizer` if a language is unsupported
///   or synthesis fails.
/// - In full-duplex Voice Mode (`PineAudioPipeline.isActive`), schedules PCM buffers onto the shared
///   `VoiceProcessingIO` `AVAudioPlayerNode` so hardware AEC cancels TTS cleanly and emits live
///   24-band FFT `bars` + speaker RMS for residual-echo barge-in gating.
/// - Outside full-duplex mode, plays neural PCM via a standalone `AVAudioEngine` (`.playback` /
///   `.duckOthers`) or speaks directly with `AVSpeechSynthesizer` and word-range `pulse` events.
@MainActor
final class PineSpeech: NSObject, AVSpeechSynthesizerDelegate {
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

	private struct PlaybackSlice {
		let startFrame: Int64
		let endFrame: Int64
		let rms: Float
		let bars: [Int]?
	}

	private static let sliceFrames = 1200 // 50 ms at 24 kHz

	private let emit: ([String: Any]) -> Void
	private let pipeline: PineAudioPipeline?
	private let neuralTts: PineNeuralTts?
	private var synthesizer = AVSpeechSynthesizer()
	private var ids = [ObjectIdentifier: String]()
	private var seq = 0
	private var audioActive = false
	private var lastPulseAt: CFAbsoluteTime = 0

	// Buffer-backed playback queue state (shared by full-duplex VPIO and neural standalone playback).
	private var queue = [Pending]()
	private var currentItem: Pending?
	private var directSystemItemId: String?
	private let genCounter = AtomicGen()
	private var scheduledBuffers = 0
	private var synthesisFinished = false
	private var startedCurrent = false
	private var writeInFlight = false
	private var playbackTimeline = [PlaybackSlice]()
	private var playbackTimelineIndex = 0
	private var lastEmittedSliceIndex = -1
	private var meterTimer: Timer?

	// Standalone playback engine used when playing neural PCM outside a full-duplex VPIO session.
	private var soloEngine: AVAudioEngine?
	private var soloPlayer: AVAudioPlayerNode?
	private let soloFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000, channels: 1, interleaved: false)!

	init(
		pipeline: PineAudioPipeline? = nil,
		neuralTts: PineNeuralTts? = nil,
		emit: @escaping ([String: Any]) -> Void
	) {
		self.pipeline = pipeline
		self.neuralTts = neuralTts
		self.emit = emit
		super.init()
		synthesizer.delegate = self
	}

	func warmUpNeural() {
		guard let neural = neuralTts else { return }
		Task.detached(priority: .utility) {
			neural.warmUpActive()
		}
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

		let hasNeural = neuralTts?.resolvePack(language: language) != nil
		if currentItem != nil || !queue.isEmpty || !ids.isEmpty || pipeline?.isActive == true || hasNeural {
			queue.append(Pending(id: uttId, text: clean, language: language))
			if currentItem == nil && ids.isEmpty {
				pumpQueue()
			}
			return
		}

		speakDirectSystem(id: uttId, text: clean, language: language)
	}

	func stop() {
		stopInternal(notifyActive: true)
	}

	/// Called from the audio tap on confirmed vocal barge-in; playerNode is already silenced.
	nonisolated func stopImmediateForBargeIn() {
		genCounter.increment()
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
		genCounter.increment()
		stopMeterTimer()
		playbackTimeline.removeAll()
		playbackTimelineIndex = 0
		lastEmittedSliceIndex = -1
		var droppedIds = [String]()
		var seen = Set<String>()
		for id in ids.values where seen.insert(id).inserted {
			droppedIds.append(id)
		}
		ids.removeAll()
		directSystemItemId = nil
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

		pipeline?.stopTtsPlaybackNow()
		stopSoloPlayer()
		if synthesizer.isSpeaking || synthesizer.isPaused {
			synthesizer.stopSpeaking(at: .immediate)
		}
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
		guard genCounter.current() == gen, currentItem?.id == id, let pipe = pipeline, pipe.isActive else {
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

	private func pumpQueue() {
		guard currentItem == nil else { return }
		guard !queue.isEmpty else {
			pipeline?.onTtsPlaybackStop()
			stopSoloPlayer()
			deactivateAudioSession()
			return
		}

		let item = queue.removeFirst()
		currentItem = item
		let gen = genCounter.increment()
		scheduledBuffers = 0
		synthesisFinished = false
		startedCurrent = false
		writeInFlight = false
		playbackTimeline.removeAll()
		playbackTimelineIndex = 0
		lastEmittedSliceIndex = -1
		stopMeterTimer()

		if let neural = neuralTts, let pack = neural.resolvePack(language: item.language) {
			let counter = genCounter
			Task.detached(priority: .userInitiated) { [weak self] in
				let result = neural.synthesize(pack: pack, text: item.text, language: item.language) {
					counter.current() == gen
				}
				await MainActor.run { [weak self] in
					guard let self, self.genCounter.current() == gen, self.currentItem?.id == item.id else { return }
					guard let result else {
						self.speakWithSystemForQueueItem(item: item, gen: gen)
						return
					}
					if result.aborted { return }
					self.playNeuralResult(item: item, gen: gen, samples: result.samples, sampleRate: result.sampleRate)
				}
			}
			return
		}

		speakWithSystemForQueueItem(item: item, gen: gen)
	}

	private func playNeuralResult(item: Pending, gen: Int, samples: [Float], sampleRate: Int) {
		guard genCounter.current() == gen, currentItem?.id == item.id else { return }
		guard !samples.isEmpty, sampleRate > 0 else {
			speakWithSystemForQueueItem(item: item, gen: gen)
			return
		}

		let usePipeline = pipeline?.isActive == true
		let targetFormat = usePipeline ? (pipeline?.ttsPlaybackFormat ?? soloFormat) : soloFormat
		guard let resampled = convertSamplesToBuffer(samples: samples, sampleRate: Double(sampleRate), targetFormat: targetFormat) else {
			speakWithSystemForQueueItem(item: item, gen: gen)
			return
		}

		if !usePipeline {
			activateAudioSession()
			guard ensureSoloPlayer() else {
				speakWithSystemForQueueItem(item: item, gen: gen)
				return
			}
		}

		// Slice into ~100 ms chunks so live 24-band FFT bars and playback RMS update smoothly.
		let totalFrames = Int(resampled.frameLength)
		let chunkFrames = max(240, Int(targetFormat.sampleRate / 10.0))
		guard let srcPtr = resampled.floatChannelData?[0], totalFrames > 0 else {
			speakWithSystemForQueueItem(item: item, gen: gen)
			return
		}

		let meter = PineStreamingMeter(sampleRate: targetFormat.sampleRate)
		var slices = [(buffer: AVAudioPCMBuffer, rms: Float, bars: [Int]?)]()
		var offset = 0
		while offset < totalFrames {
			let n = min(chunkFrames, totalFrames - offset)
			guard let slice = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: AVAudioFrameCount(n)),
				let dstPtr = slice.floatChannelData?[0] else { break }
			slice.frameLength = AVAudioFrameCount(n)
			memcpy(dstPtr, srcPtr.advanced(by: offset), n * MemoryLayout<Float>.size)

			var rms: Float = 0
			vDSP_rmsqv(dstPtr, 1, &rms, vDSP_Length(n))
			var bars: [Int]?
			meter.add(samples: dstPtr, count: n) { measured in bars = measured }
			slices.append((buffer: slice, rms: rms, bars: bars))
			offset += n
		}
		guard !slices.isEmpty else {
			speakWithSystemForQueueItem(item: item, gen: gen)
			return
		}

		for idx in slices.indices {
			let slice = slices[idx]
			if !startedCurrent {
				startedCurrent = true
				if usePipeline {
					pipeline?.onTtsPlaybackStart()
					pipeline?.onTtsPlaybackRms(slice.rms)
				}
				emit(["type": "start", "id": item.id])
				if let firstBars = slice.bars {
					emit(["type": "bars", "id": item.id, "bars": firstBars])
				}
			}

			scheduledBuffers += 1
			let nextIdx = idx + 1
			let nextRms: Float? = nextIdx < slices.count ? slices[nextIdx].rms : nil
			let nextBars: [Int]? = nextIdx < slices.count ? slices[nextIdx].bars : nil
			let onComplete: @Sendable () -> Void = { [weak self] in
				Task { @MainActor [weak self] in
					guard let self, self.genCounter.current() == gen, self.currentItem?.id == item.id else { return }
					self.scheduledBuffers = max(0, self.scheduledBuffers - 1)
					if let nextRms, usePipeline {
						self.pipeline?.onTtsPlaybackRms(nextRms)
					}
					if let nextBars {
						self.emit(["type": "bars", "id": item.id, "bars": nextBars])
					}
					if self.synthesisFinished && self.scheduledBuffers == 0 {
						self.finishQueueUtterance(gen: gen, id: item.id)
					}
				}
			}

			let scheduled: Bool
			if usePipeline, let pipe = pipeline {
				scheduled = pipe.scheduleTtsBuffer(slice.buffer, onPlayed: onComplete)
			} else if let player = soloPlayer {
				player.scheduleBuffer(slice.buffer, completionCallbackType: .dataPlayedBack) { _ in onComplete() }
				if !player.isPlaying { player.play() }
				scheduled = true
			} else {
				scheduled = false
			}
			if !scheduled {
				scheduledBuffers = max(0, scheduledBuffers - 1)
			}
		}

		synthesisFinished = true
		if scheduledBuffers == 0 {
			finishQueueUtterance(gen: gen, id: item.id)
		}
	}

	private func speakWithSystemForQueueItem(item: Pending, gen: Int) {
		guard genCounter.current() == gen, currentItem?.id == item.id else { return }
		guard let pipe = pipeline, pipe.isActive else {
			// Keep `currentItem` occupied until AVSpeechSynthesizerDelegate reports completion so
			// subsequent queued items never overlap this system fallback utterance.
			directSystemItemId = item.id
			speakDirectSystem(id: item.id, text: item.text, language: item.language)
			return
		}

		let utterance = AVSpeechUtterance(string: item.text)
		utterance.voice = Self.resolveVoice(language: item.language, text: item.text)
		let targetFormat = pipe.ttsPlaybackFormat
		let meter = PineStreamingMeter(sampleRate: targetFormat.sampleRate)
		var converter: AVAudioConverter?
		var lastSourceFormat: AVAudioFormat?
		var cursorFrame: Int64 = 0
		writeInFlight = true

		synthesizer.write(utterance) { [weak self, weak pipe] buffer in
			guard let pcm = buffer as? AVAudioPCMBuffer else { return }
			if pcm.frameLength == 0 {
				DispatchQueue.main.async {
					MainActor.assumeIsolated {
						guard let self, self.genCounter.current() == gen, self.currentItem?.id == item.id else { return }
						self.writeInFlight = false
						self.synthesisFinished = true
						if self.scheduledBuffers == 0 {
							self.finishQueueUtterance(gen: gen, id: item.id)
						}
					}
				}
				return
			}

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
					guard let self, let pipe, self.genCounter.current() == gen, self.currentItem?.id == item.id else { return }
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
								guard let self, self.genCounter.current() == gen, self.currentItem?.id == item.id else { return }
								self.scheduledBuffers = max(0, self.scheduledBuffers - 1)
								if self.synthesisFinished && self.scheduledBuffers == 0 {
									self.finishQueueUtterance(gen: gen, id: item.id)
								}
							}
						}
					}
					if !scheduled {
						self.scheduledBuffers = max(0, self.scheduledBuffers - 1)
						if self.synthesisFinished && self.scheduledBuffers == 0 {
							self.finishQueueUtterance(gen: gen, id: item.id)
						}
					}
				}
			}
		}
	}

	private func speakDirectSystem(id: String, text: String, language: String?) {
		let utterance = AVSpeechUtterance(string: text)
		utterance.voice = Self.resolveVoice(language: language, text: text)
		ids[ObjectIdentifier(utterance)] = id
		activateAudioSession()
		synthesizer.speak(utterance)
	}

	private func finishQueueUtterance(gen: Int, id: String) {
		guard genCounter.current() == gen, currentItem?.id == id else { return }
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
			stopSoloPlayer()
			deactivateAudioSession()
		} else {
			pumpQueue()
		}
	}

	private func convertSamplesToBuffer(
		samples: [Float],
		sampleRate: Double,
		targetFormat: AVAudioFormat
	) -> AVAudioPCMBuffer? {
		guard let srcFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: sampleRate, channels: 1, interleaved: false),
			let srcBuf = AVAudioPCMBuffer(pcmFormat: srcFormat, frameCapacity: AVAudioFrameCount(samples.count)),
			let dst = srcBuf.floatChannelData?[0] else {
			return nil
		}
		srcBuf.frameLength = AVAudioFrameCount(samples.count)
		samples.withUnsafeBufferPointer { ptr in
			guard let base = ptr.baseAddress else { return }
			memcpy(dst, base, samples.count * MemoryLayout<Float>.size)
		}
		if sampleRate == targetFormat.sampleRate { return srcBuf }
		guard let conv = AVAudioConverter(from: srcFormat, to: targetFormat) else { return nil }
		let ratio = targetFormat.sampleRate / sampleRate
		let estimatedFrames = Int(ceil(Double(samples.count) * ratio)) + 128
		let chunkCap = AVAudioFrameCount(max(4096, estimatedFrames))
		var collected = [Float]()
		collected.reserveCapacity(estimatedFrames)
		var consumed = false
		while true {
			guard let chunkBuf = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: chunkCap) else { return nil }
			var convErr: NSError?
			let status = conv.convert(to: chunkBuf, error: &convErr) { _, outStatus in
				if consumed {
					outStatus.pointee = .endOfStream
					return nil
				}
				consumed = true
				outStatus.pointee = .haveData
				return srcBuf
			}
			if convErr != nil || status == .error { return nil }
			if chunkBuf.frameLength > 0, let outPtr = chunkBuf.floatChannelData?[0] {
				let n = Int(chunkBuf.frameLength)
				collected.append(contentsOf: UnsafeBufferPointer(start: outPtr, count: n))
			}
			if status == .endOfStream || chunkBuf.frameLength == 0 {
				break
			}
		}
		guard !collected.isEmpty,
			let merged = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: AVAudioFrameCount(collected.count)),
			let mergedDst = merged.floatChannelData?[0] else {
			return nil
		}
		merged.frameLength = AVAudioFrameCount(collected.count)
		collected.withUnsafeBufferPointer { ptr in
			guard let base = ptr.baseAddress else { return }
			memcpy(mergedDst, base, collected.count * MemoryLayout<Float>.size)
		}
		return merged
	}

	private func ensureSoloPlayer() -> Bool {
		if let eng = soloEngine, eng.isRunning, soloPlayer != nil { return true }
		stopSoloPlayer()
		let eng = AVAudioEngine()
		let player = AVAudioPlayerNode()
		eng.attach(player)
		eng.connect(player, to: eng.mainMixerNode, format: soloFormat)
		do {
			try eng.start()
			soloEngine = eng
			soloPlayer = player
			return true
		} catch {
			return false
		}
	}

	private func stopSoloPlayer() {
		soloPlayer?.stop()
		soloEngine?.stop()
		soloPlayer = nil
		soloEngine = nil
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
			// Best effort: playback still runs if another session category is already active.
		}
	}

	private func deactivateAudioSession() {
		guard audioActive, ids.isEmpty, pipeline?.isActive != true else { return }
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
			let wasQueuedDirect = (self.directSystemItemId == id && self.currentItem?.id == id)
			if wasQueuedDirect {
				self.directSystemItemId = nil
				self.currentItem = nil
			}
			self.emit(["type": "done", "id": id])
			if (wasQueuedDirect || (self.currentItem == nil && self.ids.isEmpty)) && !self.queue.isEmpty {
				self.pumpQueue()
			} else if self.ids.isEmpty && self.currentItem == nil {
				self.deactivateAudioSession()
			}
		}
	}

	nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
		let key = ObjectIdentifier(utterance)
		Task { @MainActor [weak self] in
			guard let self, let id = self.ids.removeValue(forKey: key) else { return }
			let wasQueuedDirect = (self.directSystemItemId == id && self.currentItem?.id == id)
			if wasQueuedDirect {
				self.directSystemItemId = nil
				self.currentItem = nil
			}
			self.emit(["type": "done", "id": id])
			if (wasQueuedDirect || (self.currentItem == nil && self.ids.isEmpty)) && !self.queue.isEmpty {
				self.pumpQueue()
			} else if self.ids.isEmpty && self.currentItem == nil {
				self.deactivateAudioSession()
			}
		}
	}
}
