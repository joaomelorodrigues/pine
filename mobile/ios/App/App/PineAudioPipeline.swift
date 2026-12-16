import Accelerate
import AVFoundation
import Foundation
import Speech

/// Unified 16 kHz mono full-duplex audio pipeline for iOS Voice Mode (iOS 17+).
///
/// Runs a single `AVAudioEngine` with Apple's hardware `VoiceProcessingIO` (`setVoiceProcessingEnabled(true)`)
/// and an attached `AVAudioPlayerNode` for TTS playback:
/// - Both capture and TTS share the exact same VoiceProcessingIO graph, giving true hardware AEC.
/// - Every captured frame is resampled to 16 kHz mono Float32 into a 1.0 s `FloatRingBuffer`.
/// - While TTS plays, frames feed `SileroVad` (`BargeInDetector`) with adaptive AirPods/headset vs
///   speakerphone gating; confirmed human speech cuts `playerNode` in <5 ms and saves the onset
///   sample index so `SFSpeechAudioBufferRecognitionRequest` receives the 200 ms pre-roll contiguously.
/// - Exposes pluggable `PcmConsumer` hooks for Phase 4 wake-word KWS (`sherpa-onnx`).
final class PineAudioPipeline: @unchecked Sendable {
	typealias PcmConsumer = @Sendable (UnsafePointer<Float>, Int) -> Void

	private final class SttSink {
		let request: SFSpeechAudioBufferRecognitionRequest
		let meter: PineStreamingMeter
		let onBars: ([Int]) -> Void
		var preRollPending: Bool

		init(
			request: SFSpeechAudioBufferRecognitionRequest,
			onBars: @escaping ([Int]) -> Void,
			preRollPending: Bool
		) {
			self.request = request
			self.meter = PineStreamingMeter(sampleRate: Double(SileroVad.sampleRate))
			self.onBars = onBars
			self.preRollPending = preRollPending
		}
	}

	private static let vadResourceName = "silero_vad_16k"
	private static let vadResourceExt = "safetensors"
	private static let preRollTtlSeconds: CFAbsoluteTime = 2.5

	let format16k = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Double(SileroVad.sampleRate), channels: 1, interleaved: false)!
	let ttsPlaybackFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24_000, channels: 1, interleaved: false)!

	private let lock = NSLock()
	private let ringBuffer = FloatRingBuffer(capacity: FloatRingBuffer.defaultCapacity)
	private var cachedWeights: SileroVad.Weights?

	private var engine: AVAudioEngine?
	private var playerNode: AVAudioPlayerNode?
	private var inputConverter: AVAudioConverter?
	private var detector: BargeInDetector?
	private var onBargeInCallback: (() -> Void)?
	private var sttSink: SttSink?
	private var extraConsumers: [(UUID, PcmConsumer)] = []
	private var routeObserver: NSObjectProtocol?
	private var interruptionObserver: NSObjectProtocol?

	private var bargeInEnabled = true
	private var bargeInFromSample: Int64 = -1
	private var bargeInAt: CFAbsoluteTime = 0
	private var _isActive = false
	private var _aecAvailable = false

	var isActive: Bool {
		lock.lock()
		defer { lock.unlock() }
		return _isActive
	}

	var aecAvailable: Bool {
		lock.lock()
		defer { lock.unlock() }
		return _aecAvailable
	}

	/// Start the unified VoiceProcessingIO `AVAudioEngine` session. Returns `false` if unavailable
	/// (for example on a headless Simulator without audio hardware or when VAD weights are missing).
	func startSession(bargeInEnabled: Bool = true, onBargeIn: @escaping () -> Void) -> Bool {
		lock.lock()
		self.bargeInEnabled = bargeInEnabled
		self.onBargeInCallback = onBargeIn
		if _isActive {
			detector?.setEnabled(bargeInEnabled)
			lock.unlock()
			return true
		}
		lock.unlock()

		guard let vad = loadVad() else { return false }

		let session = AVAudioSession.sharedInstance()
		do {
			try session.setCategory(
				.playAndRecord,
				mode: .voiceChat,
				options: [.defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP]
			)
			try session.setPreferredSampleRate(Double(SileroVad.sampleRate))
			try session.setPreferredIOBufferDuration(0.02)
			try session.setActive(true)
		} catch {
			return false
		}

		let eng = AVAudioEngine()
		let player = AVAudioPlayerNode()
		eng.attach(player)
		eng.connect(player, to: eng.mainMixerNode, format: ttsPlaybackFormat)

		let input = eng.inputNode
		var vpioOk = false
		do {
			try input.setVoiceProcessingEnabled(true)
			vpioOk = true
		} catch {
			// Headless simulators or restricted hardware may decline VPIO; fall back cleanly to half-duplex.
			try? session.setActive(false, options: .notifyOthersOnDeactivation)
			return false
		}

		let hwFormat = input.outputFormat(forBus: 0)
		guard hwFormat.sampleRate > 0, hwFormat.channelCount > 0 else {
			try? session.setActive(false, options: .notifyOthersOnDeactivation)
			return false
		}

		let converter: AVAudioConverter?
		if hwFormat.sampleRate == format16k.sampleRate && hwFormat.channelCount == 1 && hwFormat.commonFormat == .pcmFormatFloat32 {
			converter = nil
		} else {
			converter = AVAudioConverter(from: hwFormat, to: format16k)
			if converter == nil {
				try? session.setActive(false, options: .notifyOthersOnDeactivation)
				return false
			}
		}

		let det = BargeInDetector(vad: vad)
		det.setEnabled(bargeInEnabled)
		det.setHeadset(Self.isHeadsetConnected(session))

		input.installTap(onBus: 0, bufferSize: 1024, format: hwFormat) { [weak self] buffer, _ in
			self?.handleInputBuffer(buffer)
		}

		eng.prepare()
		do {
			try eng.start()
		} catch {
			input.removeTap(onBus: 0)
			try? session.setActive(false, options: .notifyOthersOnDeactivation)
			return false
		}

		let rObs = NotificationCenter.default.addObserver(
			forName: AVAudioSession.routeChangeNotification,
			object: session,
			queue: nil
		) { [weak self] _ in
			guard let self else { return }
			let isHeadset = Self.isHeadsetConnected(AVAudioSession.sharedInstance())
			self.lock.lock()
			self.detector?.setHeadset(isHeadset)
			self.lock.unlock()
		}
		let iObs = NotificationCenter.default.addObserver(
			forName: AVAudioSession.interruptionNotification,
			object: session,
			queue: .main
		) { [weak self] note in
			guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
			      let type = AVAudioSession.InterruptionType(rawValue: raw),
			      type == .began else { return }
			self?.stopSession()
		}

		lock.lock()
		engine = eng
		playerNode = player
		inputConverter = converter
		detector = det
		routeObserver = rObs
		interruptionObserver = iObs
		bargeInFromSample = -1
		bargeInAt = 0
		ringBuffer.clear()
		_aecAvailable = vpioOk
		_isActive = true
		lock.unlock()
		return true
	}

	func stopSession() {
		lock.lock()
		let eng = engine
		let player = playerNode
		let rObs = routeObserver
		let iObs = interruptionObserver
		engine = nil
		playerNode = nil
		inputConverter = nil
		detector?.resetAll()
		detector = nil
		sttSink = nil
		onBargeInCallback = nil
		routeObserver = nil
		interruptionObserver = nil
		bargeInFromSample = -1
		bargeInAt = 0
		ringBuffer.clear()
		_isActive = false
		_aecAvailable = false
		lock.unlock()

		if let rObs { NotificationCenter.default.removeObserver(rObs) }
		if let iObs { NotificationCenter.default.removeObserver(iObs) }
		player?.stop()
		if let eng {
			eng.inputNode.removeTap(onBus: 0)
			eng.stop()
		}
		try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
	}

	func setBargeInEnabled(_ enabled: Bool) {
		lock.lock()
		bargeInEnabled = enabled
		detector?.setEnabled(enabled)
		lock.unlock()
	}

	func onTtsPlaybackStart() {
		lock.lock()
		if _isActive { detector?.onPlaybackStart() }
		lock.unlock()
	}

	func onTtsPlaybackRms(_ rms: Float) {
		lock.lock()
		if _isActive { detector?.onPlaybackRms(rms) }
		lock.unlock()
	}

	func onTtsPlaybackStop() {
		lock.lock()
		detector?.onPlaybackStop()
		lock.unlock()
	}

	/// Schedule a TTS audio buffer on the shared VPIO `AVAudioPlayerNode`.
	func scheduleTtsBuffer(_ buffer: AVAudioPCMBuffer, onPlayed: (() -> Void)? = nil) -> Bool {
		lock.lock()
		let eng = engine
		let player = playerNode
		let active = _isActive
		lock.unlock()
		guard active, let eng, let player else { return false }
		if !eng.isRunning {
			try? eng.start()
		}
		if let onPlayed {
			player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { _ in
				onPlayed()
			}
		} else {
			player.scheduleBuffer(buffer)
		}
		if !player.isPlaying {
			player.play()
		}
		return true
	}

	/// Immediately silence the shared TTS `AVAudioPlayerNode` (<5 ms acoustic cutoff).
	func stopTtsPlaybackNow() {
		lock.lock()
		let player = playerNode
		detector?.onPlaybackStop()
		lock.unlock()
		player?.stop()
	}

	/// Attach an `SFSpeechAudioBufferRecognitionRequest` to the live 16 kHz capture tap.
	/// Replays any fresh barge-in pre-roll contiguously before streaming live audio buffers.
	func attachSttSink(
		request: SFSpeechAudioBufferRecognitionRequest,
		usePreRoll: Bool = true,
		onBars: @escaping ([Int]) -> Void
	) -> (() -> Void)? {
		let sink = SttSink(request: request, onBars: onBars, preRollPending: usePreRoll)
		lock.lock()
		guard _isActive else {
			lock.unlock()
			return nil
		}
		sttSink = sink
		lock.unlock()
		return { [weak self] in
			guard let self else { return }
			self.lock.lock()
			if self.sttSink === sink { self.sttSink = nil }
			self.lock.unlock()
		}
	}

	@discardableResult
	func addPcmConsumer(_ consumer: @escaping PcmConsumer) -> UUID {
		let id = UUID()
		lock.lock()
		extraConsumers.append((id, consumer))
		lock.unlock()
		return id
	}

	func removePcmConsumer(_ id: UUID) {
		lock.lock()
		extraConsumers.removeAll { $0.0 == id }
		lock.unlock()
	}

	private func handleInputBuffer(_ inputBuffer: AVAudioPCMBuffer) {
		guard inputBuffer.frameLength > 0 else { return }
		lock.lock()
		let active = _isActive
		let conv = inputConverter
		lock.unlock()
		guard active else { return }

		let pcm16k: AVAudioPCMBuffer
		if let conv {
			let ratio = format16k.sampleRate / inputBuffer.format.sampleRate
			let outCapacity = AVAudioFrameCount(ceil(Double(inputBuffer.frameLength) * ratio)) + 16
			guard let converted = AVAudioPCMBuffer(pcmFormat: format16k, frameCapacity: outCapacity) else { return }
			var consumed = false
			var convErr: NSError?
			conv.convert(to: converted, error: &convErr) { _, outStatus in
				if consumed {
					outStatus.pointee = .noDataNow
					return nil
				}
				consumed = true
				outStatus.pointee = .haveData
				return inputBuffer
			}
			guard convErr == nil, converted.frameLength > 0 else { return }
			pcm16k = converted
		} else {
			pcm16k = inputBuffer
		}

		guard let samples = pcm16k.floatChannelData?[0] else { return }
		let count = Int(pcm16k.frameLength)
		guard count > 0 else { return }

		var sinkToFeed: SttSink?
		var preRollSamples: [Float]?
		var bargeInHandler: (() -> Void)?
		var consumersSnapshot: [PcmConsumer] = []

		lock.lock()
		guard _isActive else {
			lock.unlock()
			return
		}
		ringBuffer.write(samples, count: count)
		let absEnd = ringBuffer.totalSamplesWritten

		if let sink = sttSink {
			sinkToFeed = sink
			if sink.preRollPending {
				sink.preRollPending = false
				let fresh = bargeInFromSample >= 0 && (CFAbsoluteTimeGetCurrent() - bargeInAt) <= Self.preRollTtlSeconds
				if fresh {
					preRollSamples = ringBuffer.readFrom(bargeInFromSample)
				}
				bargeInFromSample = -1
			}
		} else if let det = detector {
			if let hit = det.processFloat(samples, count: count, absoluteEndSample: absEnd) {
				bargeInFromSample = hit.fromSample
				bargeInAt = CFAbsoluteTimeGetCurrent()
				playerNode?.stop()
				det.onPlaybackStop()
				bargeInHandler = onBargeInCallback
			}
		}
		if !extraConsumers.isEmpty {
			consumersSnapshot = extraConsumers.map(\.1)
		}
		lock.unlock()

		if let sink = sinkToFeed {
			if let preRoll = preRollSamples, !preRoll.isEmpty,
			   let preBuf = makePcmBuffer(from: preRoll) {
				sink.request.append(preBuf)
			} else {
				sink.request.append(pcm16k)
			}
			sink.meter.add(samples: samples, count: count) { bars in
				sink.onBars(bars)
			}
		}

		for consumer in consumersSnapshot {
			consumer(samples, count)
		}

		if let bargeInHandler {
			bargeInHandler()
		}
	}

	private func makePcmBuffer(from samples: [Float]) -> AVAudioPCMBuffer? {
		guard let buf = AVAudioPCMBuffer(pcmFormat: format16k, frameCapacity: AVAudioFrameCount(samples.count)) else {
			return nil
		}
		buf.frameLength = AVAudioFrameCount(samples.count)
		guard let dst = buf.floatChannelData?[0] else { return nil }
		samples.withUnsafeBufferPointer { src in
			dst.update(from: src.baseAddress!, count: samples.count)
		}
		return buf
	}

	private func loadVad() -> SileroVad? {
		lock.lock()
		if let w = cachedWeights {
			lock.unlock()
			return SileroVad(weights: w)
		}
		lock.unlock()

		guard let url = Bundle.main.url(forResource: Self.vadResourceName, withExtension: Self.vadResourceExt),
		      let data = try? Data(contentsOf: url),
		      let weights = try? SileroVad.Weights(safetensors: data) else {
			return nil
		}
		lock.lock()
		cachedWeights = weights
		lock.unlock()
		return SileroVad(weights: weights)
	}

	private static func isHeadsetConnected(_ session: AVAudioSession) -> Bool {
		for out in session.currentRoute.outputs {
			switch out.portType {
			case .headphones, .bluetoothA2DP, .bluetoothHFP, .bluetoothLE, .usbAudio:
				return true
			default:
				break
			}
		}
		return false
	}
}
