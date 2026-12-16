package dev.pmndre.pine

import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt
import kotlin.math.tanh

/**
 * Pure-Kotlin 16 kHz Silero VAD inference directly over `silero_vad_16k.safetensors` (MIT, snakers4/silero-vad).
 *
 * Runs the exact STFT -> 4x Conv1d -> LSTMCell(128) -> Conv1d(1) + Sigmoid graph in ~0.2-0.4 ms per
 * 32 ms (512-sample) frame with zero native runtime dependency and zero per-frame heap allocations.
 */
internal class SileroVad private constructor(
	private val stftWeight: FloatArray, // [258, 256]
	private val conv1Weight: FloatArray, // [128, 129, 3]
	private val conv1Bias: FloatArray, // [128]
	private val conv2Weight: FloatArray, // [64, 128, 3]
	private val conv2Bias: FloatArray, // [64]
	private val conv3Weight: FloatArray, // [64, 64, 3]
	private val conv3Bias: FloatArray, // [64]
	private val conv4Weight: FloatArray, // [128, 64, 3]
	private val conv4Bias: FloatArray, // [128]
	private val lstmWeightIh: FloatArray, // [512, 128]
	private val lstmWeightHh: FloatArray, // [512, 128]
	private val lstmBias: FloatArray, // [512] = bias_ih + bias_hh
	private val finalWeight: FloatArray, // [128]
	private val finalBias: Float,
) {
	private val context = FloatArray(CONTEXT_SAMPLES)
	private val h = FloatArray(HIDDEN_SIZE)
	private val c = FloatArray(HIDDEN_SIZE)

	// Reusable scratch buffers (no allocations on the audio thread).
	private val padded = FloatArray(PADDED_SAMPLES)
	private val mag = FloatArray(STFT_BINS * 4)
	private val enc1 = FloatArray(128 * 4)
	private val enc2 = FloatArray(64 * 2)
	private val enc3 = FloatArray(64 * 1)
	private val enc4 = FloatArray(128 * 1)
	private val gates = FloatArray(HIDDEN_SIZE * 4)

	/** Reset recurrent LSTM state and 64-sample audio context for a fresh stream. */
	fun reset() {
		context.fill(0f)
		h.fill(0f)
		c.fill(0f)
	}

	/**
	 * Score one 512-sample (32 ms at 16 kHz) chunk of normalized float audio (`-1f..1f`).
	 * Returns speech probability in `[0f, 1f]`.
	 */
	fun step(chunk512: FloatArray, offset: Int = 0): Float {
		require(offset >= 0 && offset + CHUNK_SAMPLES <= chunk512.size) {
			"SileroVad.step requires at least $CHUNK_SAMPLES samples"
		}
		// [64 context][512 new][64 right-reflect]
		System.arraycopy(context, 0, padded, 0, CONTEXT_SAMPLES)
		System.arraycopy(chunk512, offset, padded, CONTEXT_SAMPLES, CHUNK_SAMPLES)
		for (i in 0 until CONTEXT_SAMPLES) {
			padded[CONTEXT_SAMPLES + CHUNK_SAMPLES + i] = padded[CONTEXT_SAMPLES + CHUNK_SAMPLES - 2 - i]
		}
		// Keep last 64 new samples as next step's context.
		System.arraycopy(chunk512, offset + CHUNK_SAMPLES - CONTEXT_SAMPLES, context, 0, CONTEXT_SAMPLES)

		// STFT Conv1d(1 -> 258, k=256, s=128) -> 4 frames x 129 magnitudes.
		for (f in 0 until 4) {
			val base = f * 128
			for (b in 0 until STFT_BINS) {
				var re = 0f
				var im = 0f
				val rOff = b * 256
				val iOff = (b + STFT_BINS) * 256
				for (k in 0 until 256) {
					val s = padded[base + k]
					re += s * stftWeight[rOff + k]
					im += s * stftWeight[iOff + k]
				}
				mag[b * 4 + f] = sqrt((re * re + im * im).toDouble()).toFloat()
			}
		}

		// Encoder: 4x Conv1d(k=3, p=1) + ReLU.
		conv1dRelu(mag, 129, 4, conv1Weight, conv1Bias, 128, 1, enc1)
		conv1dRelu(enc1, 128, 4, conv2Weight, conv2Bias, 64, 2, enc2)
		conv1dRelu(enc2, 64, 2, conv3Weight, conv3Bias, 64, 2, enc3)
		conv1dRelu(enc3, 64, 1, conv4Weight, conv4Bias, 128, 1, enc4)

		// LSTMCell(128 -> 128), PyTorch gate order: i, f, g, o.
		for (g in 0 until HIDDEN_SIZE * 4) {
			var sum = lstmBias[g]
			val row = g * HIDDEN_SIZE
			for (j in 0 until HIDDEN_SIZE) {
				sum += lstmWeightIh[row + j] * enc4[j] + lstmWeightHh[row + j] * h[j]
			}
			gates[g] = sum
		}
		for (j in 0 until HIDDEN_SIZE) {
			val ig = sigmoid(gates[j])
			val fg = sigmoid(gates[HIDDEN_SIZE + j])
			val gg = tanh(gates[HIDDEN_SIZE * 2 + j].toDouble()).toFloat()
			val og = sigmoid(gates[HIDDEN_SIZE * 3 + j])
			val cn = fg * c[j] + ig * gg
			c[j] = cn
			h[j] = og * tanh(cn.toDouble()).toFloat()
		}

		// Decoder: ReLU -> Conv1d(128 -> 1, k=1) -> Sigmoid.
		var logit = finalBias
		for (j in 0 until HIDDEN_SIZE) {
			val hj = h[j]
			if (hj > 0f) logit += finalWeight[j] * hj
		}
		return sigmoid(logit)
	}

	/** Share immutable weights across fresh stateful instances without re-parsing the asset. */
	fun newSession(): SileroVad = SileroVad(
		stftWeight = stftWeight,
		conv1Weight = conv1Weight,
		conv1Bias = conv1Bias,
		conv2Weight = conv2Weight,
		conv2Bias = conv2Bias,
		conv3Weight = conv3Weight,
		conv3Bias = conv3Bias,
		conv4Weight = conv4Weight,
		conv4Bias = conv4Bias,
		lstmWeightIh = lstmWeightIh,
		lstmWeightHh = lstmWeightHh,
		lstmBias = lstmBias,
		finalWeight = finalWeight,
		finalBias = finalBias,
	)

	companion object {
		const val SAMPLE_RATE = 16_000
		const val CHUNK_SAMPLES = 512
		private const val CONTEXT_SAMPLES = 64
		private const val PADDED_SAMPLES = CONTEXT_SAMPLES + CHUNK_SAMPLES + CONTEXT_SAMPLES
		private const val STFT_BINS = 129
		private const val HIDDEN_SIZE = 128

		fun fromSafetensors(bytes: ByteArray): SileroVad {
			require(bytes.size > 8) { "Invalid safetensors file (too short)" }
			val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
			val headerLenLong = bb.getLong(0)
			require(headerLenLong > 0 && headerLenLong < bytes.size - 8L) { "Invalid safetensors header length" }
			val headerLen = headerLenLong.toInt()
			val headerJson = String(bytes, 8, headerLen, Charsets.UTF_8)
			val offsets = parseSafetensorsOffsets(headerJson)
			val dataBase = 8 + headerLen

			fun loadFloat32(name: String, expectedCount: Int): FloatArray {
				val range = offsets[name] ?: error("Missing tensor $name in silero_vad_16k.safetensors")
				val byteLen = range.second - range.first
				require(byteLen == expectedCount * 4) {
					"Unexpected byte length for $name: got $byteLen, expected ${expectedCount * 4}"
				}
				val out = FloatArray(expectedCount)
				val slice = ByteBuffer.wrap(bytes, dataBase + range.first, byteLen).order(ByteOrder.LITTLE_ENDIAN)
				slice.asFloatBuffer().get(out)
				return out
			}

			val biasIh = loadFloat32("lstm_cell.bias_ih", 512)
			val biasHh = loadFloat32("lstm_cell.bias_hh", 512)
			val combinedBias = FloatArray(512) { i -> biasIh[i] + biasHh[i] }

			return SileroVad(
				stftWeight = loadFloat32("stft_conv.weight", 258 * 256),
				conv1Weight = loadFloat32("conv1.weight", 128 * 129 * 3),
				conv1Bias = loadFloat32("conv1.bias", 128),
				conv2Weight = loadFloat32("conv2.weight", 64 * 128 * 3),
				conv2Bias = loadFloat32("conv2.bias", 64),
				conv3Weight = loadFloat32("conv3.weight", 64 * 64 * 3),
				conv3Bias = loadFloat32("conv3.bias", 64),
				conv4Weight = loadFloat32("conv4.weight", 128 * 64 * 3),
				conv4Bias = loadFloat32("conv4.bias", 128),
				lstmWeightIh = loadFloat32("lstm_cell.weight_ih", 512 * 128),
				lstmWeightHh = loadFloat32("lstm_cell.weight_hh", 512 * 128),
				lstmBias = combinedBias,
				finalWeight = loadFloat32("final_conv.weight", 128),
				finalBias = loadFloat32("final_conv.bias", 1)[0],
			)
		}

		/** Minimal JSON parser for safetensors header `"<name>":{..."data_offsets":[start,end]...}` (no org.json dependency in JVM tests). */
		private fun parseSafetensorsOffsets(json: String): Map<String, Pair<Int, Int>> {
			val out = HashMap<String, Pair<Int, Int>>(16)
			val regex = Regex(""""([^"]+)"\s*:\s*\{[^{}]*"data_offsets"\s*:\s*\[\s*(\d+)\s*,\s*(\d+)\s*\][^{}]*\}""")
			for (match in regex.findAll(json)) {
				val name = match.groupValues[1]
				val start = match.groupValues[2].toInt()
				val end = match.groupValues[3].toInt()
				out[name] = start to end
			}
			return out
		}

		private fun conv1dRelu(
			input: FloatArray,
			inC: Int,
			inL: Int,
			weight: FloatArray,
			bias: FloatArray,
			outC: Int,
			stride: Int,
			out: FloatArray,
		) {
			val outL = (inL + 2 - 3) / stride + 1
			for (o in 0 until outC) {
				val b = bias[o]
				val wBase = o * inC * 3
				val oBase = o * outL
				for (t in 0 until outL) {
					var sum = b
					val t0 = t * stride - 1
					val t1 = t0 + 1
					val t2 = t0 + 2
					val v0 = t0 in 0 until inL
					val v1 = t1 in 0 until inL
					val v2 = t2 in 0 until inL
					for (c in 0 until inC) {
						val wOff = wBase + c * 3
						val iOff = c * inL
						if (v0) sum += input[iOff + t0] * weight[wOff]
						if (v1) sum += input[iOff + t1] * weight[wOff + 1]
						if (v2) sum += input[iOff + t2] * weight[wOff + 2]
					}
					out[oBase + t] = if (sum > 0f) sum else 0f
				}
			}
		}

		private fun sigmoid(x: Float): Float = (1.0 / (1.0 + exp(-x.toDouble()))).toFloat()
	}
}

/**
 * Circular PCM16 LE mono 16 kHz ring buffer used for barge-in pre-roll so the opening syllable of
 * an interrupting utterance is never lost while SpeechRecognizer spins up.
 */
internal class PcmRingBuffer(private val capacitySamples: Int = DEFAULT_CAPACITY_SAMPLES) {
	private val capacityBytes = capacitySamples * 2
	private val buf = ByteArray(capacityBytes)
	private var writePos = 0
	private var filledBytes = 0
	var totalSamplesWritten: Long = 0L
		private set

	fun clear() {
		writePos = 0
		filledBytes = 0
		totalSamplesWritten = 0L
	}

	fun write(pcm16: ByteArray, length: Int) {
		val n = length and 1.inv() // whole 16-bit samples only
		if (n <= 0) return
		if (n >= capacityBytes) {
			val start = n - capacityBytes
			System.arraycopy(pcm16, start, buf, 0, capacityBytes)
			writePos = 0
			filledBytes = capacityBytes
		} else {
			val first = min(n, capacityBytes - writePos)
			System.arraycopy(pcm16, 0, buf, writePos, first)
			val rem = n - first
			if (rem > 0) System.arraycopy(pcm16, first, buf, 0, rem)
			writePos = (writePos + n) % capacityBytes
			filledBytes = min(capacityBytes, filledBytes + n)
		}
		totalSamplesWritten += (n / 2).toLong()
	}

	/** Read all buffered bytes starting at `fromSample` (clamped to the oldest buffered sample). */
	fun readFrom(fromSample: Long): ByteArray {
		val availSamples = (filledBytes / 2).toLong()
		val oldest = totalSamplesWritten - availSamples
		val clamped = max(oldest, min(fromSample, totalSamplesWritten))
		val wantSamples = (totalSamplesWritten - clamped).toInt()
		if (wantSamples <= 0) return ByteArray(0)
		val wantBytes = wantSamples * 2
		val out = ByteArray(wantBytes)
		val startPos = ((writePos - wantBytes) % capacityBytes + capacityBytes) % capacityBytes
		val first = min(wantBytes, capacityBytes - startPos)
		System.arraycopy(buf, startPos, out, 0, first)
		val rem = wantBytes - first
		if (rem > 0) System.arraycopy(buf, 0, out, first, rem)
		return out
	}

	companion object {
		const val DEFAULT_CAPACITY_SAMPLES = 16_000 // 1.0 s at 16 kHz
	}
}

/**
 * Anti-false-positive vocal barge-in detector driven by Silero VAD + adaptive speaker/headset gating.
 *
 * - Ignores the initial AEC convergence grace window right after TTS starts.
 * - Uses stricter confidence, energy, duration, and residual-echo gating on speakerphone than on
 *   headphones/earbuds.
 * - Reports the exact sample index (with pre-roll before speech onset) so STT receives the opening
 *   syllable without clipping.
 */
internal class BargeInDetector(private val vad: SileroVad) {
	data class Trigger(
		val fromSample: Long,
		val peakProb: Float,
		val rms: Float,
	)

	private val frame = FloatArray(SileroVad.CHUNK_SAMPLES)
	private var frameFill = 0
	private var totalSamples = 0L

	private var speaking = false
	private var enabled = true
	private var triggered = false
	private var headset = false
	private var samplesSincePlaybackStart = 0L
	private var playbackRms = 0f

	private var speechFrames = 0
	private var energeticFrames = 0
	private var dropoutFrames = 0
	private var onsetSample = -1L
	private var peakProb = 0f
	private var peakRms = 0f

	fun resetAll() {
		vad.reset()
		frameFill = 0
		totalSamples = 0L
		speaking = false
		triggered = false
		samplesSincePlaybackStart = 0L
		playbackRms = 0f
		resetSpeechCounter()
	}

	fun setEnabled(value: Boolean) {
		enabled = value
		if (!value) resetSpeechCounter()
	}

	fun setHeadset(isHeadset: Boolean) {
		headset = isHeadset
	}

	fun onPlaybackStart() {
		if (!speaking) {
			speaking = true
			triggered = false
			frameFill = 0
			samplesSincePlaybackStart = 0L
			playbackRms = 0f
			vad.reset()
			resetSpeechCounter()
		}
	}

	fun onPlaybackRms(rms: Float) {
		// Smooth with fast attack, moderate release to track speaker acoustic energy during tail decay.
		playbackRms = if (rms > playbackRms) rms else playbackRms * 0.85f + rms * 0.15f
	}

	fun onPlaybackStop() {
		speaking = false
		triggered = false
		frameFill = 0
		samplesSincePlaybackStart = 0L
		playbackRms = 0f
		resetSpeechCounter()
	}

	/**
	 * Feed 16 kHz mono PCM16 LE bytes captured from the AEC-processed microphone.
	 * Returns a non-null [Trigger] at most once per TTS speaking turn when human speech is confirmed.
	 */
	fun processPcm16(pcm16: ByteArray, length: Int, absoluteEndSample: Long = totalSamples + (length / 2)): Trigger? {
		val sampleCount = length / 2
		var trigger: Trigger? = null
		val baseSample = absoluteEndSample - sampleCount
		for (i in 0 until sampleCount) {
			val lo = pcm16[i * 2].toInt() and 0xff
			val hi = pcm16[i * 2 + 1].toInt()
			val sample = ((hi shl 8) or lo).toShort() / 32768f
			frame[frameFill++] = sample
			totalSamples++
			if (frameFill == SileroVad.CHUNK_SAMPLES) {
				frameFill = 0
				val chunkEndSample = baseSample + i + 1L
				val hit = evaluateFrame(chunkEndSample)
				if (hit != null && trigger == null) trigger = hit
			}
		}
		return trigger
	}

	private fun evaluateFrame(chunkEndSample: Long): Trigger? {
		if (!speaking || !enabled || triggered) return null
		samplesSincePlaybackStart += SileroVad.CHUNK_SAMPLES

		var energySum = 0.0
		for (i in 0 until SileroVad.CHUNK_SAMPLES) {
			val s = frame[i].toDouble()
			energySum += s * s
		}
		val rms = sqrt(energySum / SileroVad.CHUNK_SAMPLES).toFloat()

		// Always step Silero VAD during TTS so its LSTM hidden state stays warm across the grace window.
		val prob = vad.step(frame)

		val graceSamples = if (headset) HEADSET_GRACE_SAMPLES else SPEAKER_GRACE_SAMPLES
		if (samplesSincePlaybackStart < graceSamples) {
			resetSpeechCounter()
			return null
		}

		val onsetThreshold = if (headset) HEADSET_ONSET_THRESHOLD else SPEAKER_ONSET_THRESHOLD
		val minRms = if (headset) HEADSET_MIN_RMS else SPEAKER_MIN_RMS
		val confirmFrames = if (headset) HEADSET_CONFIRM_FRAMES else SPEAKER_CONFIRM_FRAMES

		// On speakerphone, hardware AEC + NS can momentarily dip RMS for 1-2 frames between syllables
		// during double-talk while Silero VAD stays high. Count voiced frames continuously and require
		// at least MIN_ENERGETIC_FRAMES above minRms & echo guard within the burst.
		val passesEchoGuard = headset ||
			playbackRms < 0.02f ||
			prob >= SPEAKER_HIGH_CONFIDENCE ||
			rms >= playbackRms * SPEAKER_ECHO_RATIO

		val isEnergetic = rms >= minRms && passesEchoGuard
		val isSpeech = prob >= onsetThreshold && (isEnergetic || (speechFrames > 0 && prob >= SPEAKER_HIGH_CONFIDENCE))
		if (isSpeech) {
			if (speechFrames == 0) {
				onsetSample = max(0L, chunkEndSample - SileroVad.CHUNK_SAMPLES - PRE_ROLL_SAMPLES)
				peakProb = prob
				peakRms = rms
			} else {
				if (prob > peakProb) peakProb = prob
				if (rms > peakRms) peakRms = rms
			}
			speechFrames++
			if (isEnergetic) energeticFrames++
			dropoutFrames = 0
			if (speechFrames >= confirmFrames && energeticFrames >= MIN_ENERGETIC_FRAMES) {
				triggered = true
				val from = onsetSample
				val peak = peakProb
				val rmsOut = peakRms
				resetSpeechCounter()
				return Trigger(fromSample = from, peakProb = peak, rms = rmsOut)
			}
		} else if (speechFrames > 0) {
			dropoutFrames++
			if (dropoutFrames > MAX_DROPOUT_FRAMES) {
				resetSpeechCounter()
			}
		}
		return null
	}

	private fun resetSpeechCounter() {
		speechFrames = 0
		energeticFrames = 0
		dropoutFrames = 0
		onsetSample = -1L
		peakProb = 0f
		peakRms = 0f
	}

	companion object {
		const val PRE_ROLL_SAMPLES = 4_000L // 250 ms before first speech onset frame
		private const val HEADSET_GRACE_SAMPLES = 3_200L // 200 ms
		private const val SPEAKER_GRACE_SAMPLES = 4_000L // 250 ms AEC convergence
		private const val HEADSET_ONSET_THRESHOLD = 0.55f
		private const val SPEAKER_ONSET_THRESHOLD = 0.72f
		private const val SPEAKER_HIGH_CONFIDENCE = 0.88f
		private const val HEADSET_MIN_RMS = 0.006f
		private const val SPEAKER_MIN_RMS = 0.015f
		private const val SPEAKER_ECHO_RATIO = 0.14f
		private const val HEADSET_CONFIRM_FRAMES = 4 // 128 ms
		private const val SPEAKER_CONFIRM_FRAMES = 5 // 160 ms
		private const val MIN_ENERGETIC_FRAMES = 2
		private const val MAX_DROPOUT_FRAMES = 2
	}
}
