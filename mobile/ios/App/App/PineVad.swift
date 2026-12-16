import Accelerate
import Foundation

/// Pure-Swift 16 kHz Silero VAD inference over `silero_vad_16k.safetensors` (MIT, snakers4/silero-vad).
///
/// Mirrors Android's `PineVad.kt` (STFT -> 4x Conv1d -> LSTMCell(128) -> Conv1d(1) + Sigmoid) with
/// Accelerate `vDSP_dotpr` and zero per-frame allocations (~0.1-0.2 ms per 32 ms frame on iPhone).
final class SileroVad: @unchecked Sendable {
	static let sampleRate = 16_000
	static let chunkSamples = 512
	private static let contextSamples = 64
	private static let paddedSamples = contextSamples + chunkSamples + contextSamples
	private static let stftBins = 129
	private static let hiddenSize = 128

	final class Weights: @unchecked Sendable {
		let stftWeight: [Float] // [258, 256]
		let conv1Weight: [Float] // [128, 129, 3]
		let conv1Bias: [Float] // [128]
		let conv2Weight: [Float] // [64, 128, 3]
		let conv2Bias: [Float] // [64]
		let conv3Weight: [Float] // [64, 64, 3]
		let conv3Bias: [Float] // [64]
		let conv4Weight: [Float] // [128, 64, 3]
		let conv4Bias: [Float] // [128]
		let lstmWeightIh: [Float] // [512, 128]
		let lstmWeightHh: [Float] // [512, 128]
		let lstmBias: [Float] // [512] = bias_ih + bias_hh
		let finalWeight: [Float] // [128]
		let finalBias: Float

		init(safetensors data: Data) throws {
			guard data.count > 8 else {
				throw SileroVadError.invalidFormat("safetensors data too short")
			}
			let headerLen: UInt64 = data.withUnsafeBytes { raw in
				raw.loadUnaligned(fromByteOffset: 0, as: UInt64.self).littleEndian
			}
			guard headerLen > 0, Int(headerLen) < data.count - 8 else {
				throw SileroVadError.invalidFormat("invalid safetensors header length")
			}
			let headerEnd = 8 + Int(headerLen)
			let headerData = data.subdata(in: 8..<headerEnd)
			guard let headerObj = try JSONSerialization.jsonObject(with: headerData) as? [String: Any] else {
				throw SileroVadError.invalidFormat("safetensors header is not a JSON object")
			}

			func loadFloat32(_ name: String, count: Int) throws -> [Float] {
				guard let entry = headerObj[name] as? [String: Any],
				      let offsets = entry["data_offsets"] as? [Int],
				      offsets.count == 2 else {
					throw SileroVadError.missingTensor(name)
				}
				let start = headerEnd + offsets[0]
				let end = headerEnd + offsets[1]
				let byteLen = end - start
				guard byteLen == count * MemoryLayout<Float>.size, end <= data.count else {
					throw SileroVadError.invalidFormat("unexpected size for \(name): \(byteLen)")
				}
				var out = [Float](repeating: 0, count: count)
				data.withUnsafeBytes { raw in
					out.withUnsafeMutableBytes { dst in
						let src = UnsafeRawBufferPointer(rebasing: raw[start..<end])
						dst.copyMemory(from: src)
					}
				}
				return out
			}

			let biasIh = try loadFloat32("lstm_cell.bias_ih", count: 512)
			let biasHh = try loadFloat32("lstm_cell.bias_hh", count: 512)
			var combinedBias = [Float](repeating: 0, count: 512)
			vDSP_vadd(biasIh, 1, biasHh, 1, &combinedBias, 1, 512)

			self.stftWeight = try loadFloat32("stft_conv.weight", count: 258 * 256)
			self.conv1Weight = try loadFloat32("conv1.weight", count: 128 * 129 * 3)
			self.conv1Bias = try loadFloat32("conv1.bias", count: 128)
			self.conv2Weight = try loadFloat32("conv2.weight", count: 64 * 128 * 3)
			self.conv2Bias = try loadFloat32("conv2.bias", count: 64)
			self.conv3Weight = try loadFloat32("conv3.weight", count: 64 * 64 * 3)
			self.conv3Bias = try loadFloat32("conv3.bias", count: 64)
			self.conv4Weight = try loadFloat32("conv4.weight", count: 128 * 64 * 3)
			self.conv4Bias = try loadFloat32("conv4.bias", count: 128)
			self.lstmWeightIh = try loadFloat32("lstm_cell.weight_ih", count: 512 * 128)
			self.lstmWeightHh = try loadFloat32("lstm_cell.weight_hh", count: 512 * 128)
			self.lstmBias = combinedBias
			self.finalWeight = try loadFloat32("final_conv.weight", count: 128)
			self.finalBias = try loadFloat32("final_conv.bias", count: 1)[0]
		}
	}

	private let weights: Weights
	private var context = [Float](repeating: 0, count: contextSamples)
	private var h = [Float](repeating: 0, count: hiddenSize)
	private var c = [Float](repeating: 0, count: hiddenSize)

	// Pre-allocated scratch buffers (zero heap allocation on audio tap).
	private var padded = [Float](repeating: 0, count: paddedSamples)
	private var mag = [Float](repeating: 0, count: stftBins * 4)
	private var enc1 = [Float](repeating: 0, count: 128 * 4)
	private var enc2 = [Float](repeating: 0, count: 64 * 2)
	private var enc3 = [Float](repeating: 0, count: 64 * 1)
	private var enc4 = [Float](repeating: 0, count: 128 * 1)
	private var gates = [Float](repeating: 0, count: hiddenSize * 4)

	init(weights: Weights) {
		self.weights = weights
	}

	convenience init(safetensors data: Data) throws {
		try self.init(weights: Weights(safetensors: data))
	}

	func newSession() -> SileroVad {
		SileroVad(weights: weights)
	}

	func reset() {
		context.withUnsafeMutableBufferPointer { vDSP_vclr($0.baseAddress!, 1, vDSP_Length($0.count)) }
		h.withUnsafeMutableBufferPointer { vDSP_vclr($0.baseAddress!, 1, vDSP_Length($0.count)) }
		c.withUnsafeMutableBufferPointer { vDSP_vclr($0.baseAddress!, 1, vDSP_Length($0.count)) }
	}

	/// Score one 512-sample (32 ms at 16 kHz) chunk in `[-1, 1]`. Returns speech probability in `[0, 1]`.
	func step(_ chunk: UnsafePointer<Float>) -> Float {
		// [64 context][512 new][64 right-reflect]
		for i in 0..<Self.contextSamples { padded[i] = context[i] }
		for i in 0..<Self.chunkSamples { padded[Self.contextSamples + i] = chunk[i] }
		let tailBase = Self.contextSamples + Self.chunkSamples
		for i in 0..<Self.contextSamples {
			padded[tailBase + i] = padded[tailBase - 2 - i]
		}
		for i in 0..<Self.contextSamples {
			context[i] = chunk[Self.chunkSamples - Self.contextSamples + i]
		}

		// STFT Conv1d(1 -> 258, k=256, s=128) -> 4 frames x 129 magnitudes.
		padded.withUnsafeBufferPointer { padPtr in
			weights.stftWeight.withUnsafeBufferPointer { wPtr in
				let pBase = padPtr.baseAddress!
				let wBase = wPtr.baseAddress!
				for f in 0..<4 {
					let xOff = pBase.advanced(by: f * 128)
					for b in 0..<Self.stftBins {
						var re: Float = 0
						var im: Float = 0
						vDSP_dotpr(xOff, 1, wBase.advanced(by: b * 256), 1, &re, 256)
						vDSP_dotpr(xOff, 1, wBase.advanced(by: (b + Self.stftBins) * 256), 1, &im, 256)
						mag[b * 4 + f] = sqrtf(re * re + im * im)
					}
				}
			}
		}

		// Encoder: 4x Conv1d(k=3, p=1) + ReLU.
		Self.conv1dRelu(mag, inC: 129, inL: 4, weight: weights.conv1Weight, bias: weights.conv1Bias, outC: 128, stride: 1, out: &enc1)
		Self.conv1dRelu(enc1, inC: 128, inL: 4, weight: weights.conv2Weight, bias: weights.conv2Bias, outC: 64, stride: 2, out: &enc2)
		Self.conv1dRelu(enc2, inC: 64, inL: 2, weight: weights.conv3Weight, bias: weights.conv3Bias, outC: 64, stride: 2, out: &enc3)
		Self.conv1dRelu(enc3, inC: 64, inL: 1, weight: weights.conv4Weight, bias: weights.conv4Bias, outC: 128, stride: 1, out: &enc4)

		// LSTMCell(128 -> 128), PyTorch gate order: i, f, g, o.
		enc4.withUnsafeBufferPointer { xPtr in
			h.withUnsafeBufferPointer { hPtr in
				weights.lstmWeightIh.withUnsafeBufferPointer { wihPtr in
					weights.lstmWeightHh.withUnsafeBufferPointer { whhPtr in
						let xb = xPtr.baseAddress!
						let hb = hPtr.baseAddress!
						let wih = wihPtr.baseAddress!
						let whh = whhPtr.baseAddress!
						for g in 0..<(Self.hiddenSize * 4) {
							let row = g * Self.hiddenSize
							var d1: Float = 0
							var d2: Float = 0
							vDSP_dotpr(wih.advanced(by: row), 1, xb, 1, &d1, vDSP_Length(Self.hiddenSize))
							vDSP_dotpr(whh.advanced(by: row), 1, hb, 1, &d2, vDSP_Length(Self.hiddenSize))
							gates[g] = weights.lstmBias[g] + d1 + d2
						}
					}
				}
			}
		}
		for j in 0..<Self.hiddenSize {
			let ig = Self.sigmoid(gates[j])
			let fg = Self.sigmoid(gates[Self.hiddenSize + j])
			let gg = tanhf(gates[Self.hiddenSize * 2 + j])
			let og = Self.sigmoid(gates[Self.hiddenSize * 3 + j])
			let cn = fg * c[j] + ig * gg
			c[j] = cn
			h[j] = og * tanhf(cn)
		}

		// Decoder: ReLU -> Conv1d(128 -> 1, k=1) -> Sigmoid.
		var logit = weights.finalBias
		for j in 0..<Self.hiddenSize {
			let hj = h[j]
			if hj > 0 { logit += weights.finalWeight[j] * hj }
		}
		return Self.sigmoid(logit)
	}

	func step(_ chunk: [Float]) -> Float {
		precondition(chunk.count >= Self.chunkSamples)
		return chunk.withUnsafeBufferPointer { step($0.baseAddress!) }
	}

	private static func conv1dRelu(
		_ input: [Float],
		inC: Int,
		inL: Int,
		weight: [Float],
		bias: [Float],
		outC: Int,
		stride: Int,
		out: inout [Float]
	) {
		let outL = (inL + 2 - 3) / stride + 1
		for o in 0..<outC {
			let b = bias[o]
			let wBase = o * inC * 3
			let oBase = o * outL
			for t in 0..<outL {
				var sum = b
				let t0 = t * stride - 1
				let t1 = t0 + 1
				let t2 = t0 + 2
				let v0 = t0 >= 0 && t0 < inL
				let v1 = t1 >= 0 && t1 < inL
				let v2 = t2 >= 0 && t2 < inL
				for c in 0..<inC {
					let wOff = wBase + c * 3
					let iOff = c * inL
					if v0 { sum += input[iOff + t0] * weight[wOff] }
					if v1 { sum += input[iOff + t1] * weight[wOff + 1] }
					if v2 { sum += input[iOff + t2] * weight[wOff + 2] }
				}
				out[oBase + t] = sum > 0 ? sum : 0
			}
		}
	}

	private static func sigmoid(_ x: Float) -> Float {
		1.0 / (1.0 + expf(-x))
	}
}

enum SileroVadError: LocalizedError {
	case invalidFormat(String)
	case missingTensor(String)

	var errorDescription: String? {
		switch self {
		case .invalidFormat(let msg): return "Invalid Silero VAD model: \(msg)"
		case .missingTensor(let name): return "Missing Silero VAD tensor: \(name)"
		}
	}
}

/// Circular Float32 mono 16 kHz ring buffer for barge-in pre-roll so the opening syllable of an
/// interrupting utterance is replayed contiguously into `SFSpeechAudioBufferRecognitionRequest`.
final class FloatRingBuffer: @unchecked Sendable {
	static let defaultCapacity = 16_000 // 1.0 s at 16 kHz

	private let capacity: Int
	private var buf: [Float]
	private var writePos = 0
	private var filled = 0
	private(set) var totalSamplesWritten: Int64 = 0

	init(capacity: Int = defaultCapacity) {
		self.capacity = capacity
		self.buf = [Float](repeating: 0, count: capacity)
	}

	func clear() {
		writePos = 0
		filled = 0
		totalSamplesWritten = 0
	}

	func write(_ samples: UnsafePointer<Float>, count: Int) {
		guard count > 0 else { return }
		if count >= capacity {
			let start = count - capacity
			buf.withUnsafeMutableBufferPointer { dst in
				dst.baseAddress!.update(from: samples.advanced(by: start), count: capacity)
			}
			writePos = 0
			filled = capacity
		} else {
			let first = min(count, capacity - writePos)
			buf.withUnsafeMutableBufferPointer { dst in
				dst.baseAddress!.advanced(by: writePos).update(from: samples, count: first)
				let rem = count - first
				if rem > 0 {
					dst.baseAddress!.update(from: samples.advanced(by: first), count: rem)
				}
			}
			writePos = (writePos + count) % capacity
			filled = min(capacity, filled + count)
		}
		totalSamplesWritten += Int64(count)
	}

	func readFrom(_ fromSample: Int64) -> [Float] {
		let oldest = totalSamplesWritten - Int64(filled)
		let clamped = max(oldest, min(fromSample, totalSamplesWritten))
		let want = Int(totalSamplesWritten - clamped)
		guard want > 0 else { return [] }
		var out = [Float](repeating: 0, count: want)
		let startPos = ((writePos - want) % capacity + capacity) % capacity
		let first = min(want, capacity - startPos)
		out.withUnsafeMutableBufferPointer { dst in
			buf.withUnsafeBufferPointer { src in
				dst.baseAddress!.update(from: src.baseAddress!.advanced(by: startPos), count: first)
				let rem = want - first
				if rem > 0 {
					dst.baseAddress!.advanced(by: first).update(from: src.baseAddress!, count: rem)
				}
			}
		}
		return out
	}
}

/// Anti-false-positive vocal barge-in detector matching Android's `BargeInDetector`.
final class BargeInDetector: @unchecked Sendable {
	struct Trigger {
		let fromSample: Int64
		let peakProb: Float
		let rms: Float
	}

	static let preRollSamples: Int64 = 4_000 // 250 ms before first speech onset frame
	private static let headsetGraceSamples: Int64 = 3_200 // 200 ms
	private static let speakerGraceSamples: Int64 = 4_000 // 250 ms VPIO AEC convergence
	private static let headsetOnsetThreshold: Float = 0.55
	private static let speakerOnsetThreshold: Float = 0.72
	private static let speakerHighConfidence: Float = 0.88
	private static let headsetMinRms: Float = 0.006
	private static let speakerMinRms: Float = 0.015
	private static let speakerEchoRatio: Float = 0.14
	private static let headsetConfirmFrames = 4 // 128 ms
	private static let speakerConfirmFrames = 5 // 160 ms
	private static let minEnergeticFrames = 2
	private static let maxDropoutFrames = 2

	private let vad: SileroVad
	private var frame = [Float](repeating: 0, count: SileroVad.chunkSamples)
	private var frameFill = 0
	private var totalSamples: Int64 = 0

	private var speaking = false
	private var enabled = true
	private var triggered = false
	private var headset = false
	private var samplesSincePlaybackStart: Int64 = 0
	private var playbackRms: Float = 0

	private var speechFrames = 0
	private var energeticFrames = 0
	private var dropoutFrames = 0
	private var onsetSample: Int64 = -1
	private var peakProb: Float = 0
	private var peakRms: Float = 0

	init(vad: SileroVad) {
		self.vad = vad
	}

	func resetAll() {
		vad.reset()
		frameFill = 0
		totalSamples = 0
		speaking = false
		triggered = false
		samplesSincePlaybackStart = 0
		playbackRms = 0
		resetSpeechCounter()
	}

	func setEnabled(_ value: Bool) {
		enabled = value
		if !value { resetSpeechCounter() }
	}

	func setHeadset(_ value: Bool) {
		headset = value
	}

	func onPlaybackStart() {
		guard !speaking else { return }
		speaking = true
		triggered = false
		samplesSincePlaybackStart = 0
		playbackRms = 0
		frameFill = 0
		vad.reset()
		resetSpeechCounter()
	}

	func onPlaybackRms(_ rms: Float) {
		playbackRms = rms > playbackRms ? rms : playbackRms * 0.85 + rms * 0.15
	}

	func onPlaybackStop() {
		speaking = false
		triggered = false
		samplesSincePlaybackStart = 0
		playbackRms = 0
		frameFill = 0
		resetSpeechCounter()
	}

	func processFloat(_ samples: UnsafePointer<Float>, count: Int, absoluteEndSample: Int64? = nil) -> Trigger? {
		let endSample = absoluteEndSample ?? (totalSamples + Int64(count))
		let baseSample = endSample - Int64(count)
		var trigger: Trigger? = nil
		for i in 0..<count {
			frame[frameFill] = samples[i]
			frameFill += 1
			totalSamples += 1
			if frameFill == SileroVad.chunkSamples {
				frameFill = 0
				let chunkEnd = baseSample + Int64(i) + 1
				if let hit = evaluateFrame(chunkEndSample: chunkEnd), trigger == nil {
					trigger = hit
				}
			}
		}
		return trigger
	}

	private func evaluateFrame(chunkEndSample: Int64) -> Trigger? {
		guard speaking, enabled, !triggered else { return nil }
		samplesSincePlaybackStart += Int64(SileroVad.chunkSamples)

		var rms: Float = 0
		vDSP_rmsqv(frame, 1, &rms, vDSP_Length(SileroVad.chunkSamples))

		let prob = vad.step(frame)

		let graceSamples = headset ? Self.headsetGraceSamples : Self.speakerGraceSamples
		if samplesSincePlaybackStart < graceSamples {
			resetSpeechCounter()
			return nil
		}

		let onsetThreshold = headset ? Self.headsetOnsetThreshold : Self.speakerOnsetThreshold
		let minRms = headset ? Self.headsetMinRms : Self.speakerMinRms
		let confirmFrames = headset ? Self.headsetConfirmFrames : Self.speakerConfirmFrames

		let passesEchoGuard = headset ||
			playbackRms < 0.02 ||
			prob >= Self.speakerHighConfidence ||
			rms >= playbackRms * Self.speakerEchoRatio

		let isEnergetic = rms >= minRms && passesEchoGuard
		let isSpeech = prob >= onsetThreshold && (isEnergetic || (speechFrames > 0 && prob >= Self.speakerHighConfidence))
		if isSpeech {
			if speechFrames == 0 {
				onsetSample = max(0, chunkEndSample - Int64(SileroVad.chunkSamples) - Self.preRollSamples)
				peakProb = prob
				peakRms = rms
			} else {
				if prob > peakProb { peakProb = prob }
				if rms > peakRms { peakRms = rms }
			}
			speechFrames += 1
			if isEnergetic { energeticFrames += 1 }
			dropoutFrames = 0
			if speechFrames >= confirmFrames && energeticFrames >= Self.minEnergeticFrames {
				triggered = true
				let from = onsetSample
				let peak = peakProb
				let rmsOut = peakRms
				resetSpeechCounter()
				return Trigger(fromSample: from, peakProb: peak, rms: rmsOut)
			}
		} else if speechFrames > 0 {
			dropoutFrames += 1
			if dropoutFrames > Self.maxDropoutFrames {
				resetSpeechCounter()
			}
		}
		return nil
	}

	private func resetSpeechCounter() {
		speechFrames = 0
		energeticFrames = 0
		dropoutFrames = 0
		onsetSample = -1
		peakProb = 0
		peakRms = 0
	}
}
