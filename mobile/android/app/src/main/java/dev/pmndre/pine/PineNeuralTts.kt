package dev.pmndre.pine

import android.util.Log
import com.k2fsa.sherpa.onnx.GenerationConfig
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsSupertonicModelConfig
import java.io.File
import java.util.Locale

/**
 * Thread-safe on-device Supertonic neural TTS runner backed by sherpa-onnx v2.0.4 (GPL-free).
 *
 * Keeps at most one native [OfflineTts] instance loaded at a time to bound RAM usage, supports
 * cooperative cancellation via the generation callback, and lets [PineSpeech] fall back cleanly to
 * system TTS whenever no matching pack is installed or synthesis fails.
 */
internal class PineNeuralTts(private val models: PineVoiceModels) {
	data class Result(
		val pcm16: ByteArray,
		val sampleRate: Int,
		val aborted: Boolean,
	)

	private val engineLock = Any()
	private var loadedPackId: String? = null
	private var engine: OfflineTts? = null

	/**
	 * Resolve which installed neural voice pack should speak [language], or `null` to use the
	 * operating system's built-in TTS.
	 */
	fun resolvePack(language: String?): PineVoiceModels.PackSpec? = models.resolvePack(language)

	/**
	 * Synthesise [text] into mono 16-bit PCM using [pack]. Returns `null` on failure so the caller
	 * can seamlessly fall back to system TTS.
	 */
	fun synthesize(
		pack: PineVoiceModels.PackSpec,
		text: String,
		language: String?,
		shouldContinue: () -> Boolean,
	): Result? {
		if (!shouldContinue()) {
			return Result(ByteArray(0), 0, aborted = true)
		}
		val startedAt = System.nanoTime()
		val dir = models.installedDir(pack.id) ?: return null
		val tts = ensureLoaded(pack, dir) ?: return null
		if (!shouldContinue()) {
			return Result(ByteArray(0), 0, aborted = true)
		}

		val genConfig = GenerationConfig(
			sid = pack.speakerId,
			speed = pack.speed,
			numSteps = pack.numSteps,
			silenceScale = 0.2f,
			extra = mapOf("lang" to resolveBaseLang(pack, language)),
		)

		var aborted = false
		val audio = synchronized(engineLock) {
			if (loadedPackId != pack.id || engine !== tts) return null
			try {
				tts.generateWithConfigAndCallback(text, genConfig) { _ ->
					if (shouldContinue()) 1 else {
						aborted = true
						0
					}
				}
			} catch (e: Throwable) {
				Log.w(TAG, "Neural TTS synthesis failed for ${pack.id}: ${e.message}")
				return null
			}
		}

		val synthMs = (System.nanoTime() - startedAt) / 1_000_000L
		if (aborted || !shouldContinue()) {
			return Result(ByteArray(0), audio.sampleRate, aborted = true)
		}
		if (audio.samples.isEmpty() || audio.sampleRate <= 0) return null
		val audioMs = (audio.samples.size * 1000L) / audio.sampleRate
		val rtf = if (audioMs > 0) synthMs.toDouble() / audioMs.toDouble() else 0.0
		Log.i(TAG, "synthesized pack=${pack.id} sr=${audio.sampleRate} synthMs=$synthMs audioMs=$audioMs rtf=${"%.2f".format(rtf)}")
		val pcm16 = floatToPcm16(audio.samples)
		return Result(pcm16, audio.sampleRate, aborted = false)
	}

	/** Warm up the currently selected pack off the main thread (optional, best-effort). */
	fun warmUp() {
		val pack = models.resolvePack(null) ?: return
		val dir = models.installedDir(pack.id) ?: return
		ensureLoaded(pack, dir)
	}

	fun unload() {
		synchronized(engineLock) {
			val prev = engine
			engine = null
			loadedPackId = null
			runCatching { prev?.free() }
		}
	}

	private fun ensureLoaded(pack: PineVoiceModels.PackSpec, dir: File): OfflineTts? {
		synchronized(engineLock) {
			if (loadedPackId == pack.id && engine != null) return engine
			val prev = engine
			engine = null
			loadedPackId = null
			runCatching { prev?.free() }

			val numThreads = Runtime.getRuntime().availableProcessors().coerceIn(2, 4)
			val modelConfig = OfflineTtsModelConfig(
				supertonic = OfflineTtsSupertonicModelConfig(
					durationPredictor = File(dir, "duration_predictor.int8.onnx").absolutePath,
					textEncoder = File(dir, "text_encoder.int8.onnx").absolutePath,
					vectorEstimator = File(dir, "vector_estimator.int8.onnx").absolutePath,
					vocoder = File(dir, "vocoder.int8.onnx").absolutePath,
					ttsJson = File(dir, "tts.json").absolutePath,
					unicodeIndexer = File(dir, "unicode_indexer.bin").absolutePath,
					voiceStyle = File(dir, "voice.bin").absolutePath,
				),
				numThreads = numThreads,
				provider = "cpu",
			)
			val config = OfflineTtsConfig(
				model = modelConfig,
				maxNumSentences = 1,
				silenceScale = 0.2f,
			)
			return try {
				val created = OfflineTts(assetManager = null, config = config)
				engine = created
				loadedPackId = pack.id
				created
			} catch (e: Throwable) {
				Log.w(TAG, "Failed to initialise neural TTS ${pack.id}: ${e.message}")
				null
			}
		}
	}

	private fun resolveBaseLang(pack: PineVoiceModels.PackSpec, language: String?): String {
		val raw = language?.trim()?.takeIf { it.isNotEmpty() }
			?: Locale.getDefault().language
		val base = raw.lowercase(Locale.ROOT).substringBefore('-').substringBefore('_')
		if (base in pack.languages) return base
		return pack.languages.firstOrNull() ?: "en"
	}

	private fun floatToPcm16(samples: FloatArray): ByteArray {
		val out = ByteArray(samples.size * 2)
		var j = 0
		for (s in samples) {
			val clamped = s.coerceIn(-1.0f, 1.0f)
			val v = (clamped * 32767.0f).toInt().coerceIn(-32768, 32767)
			out[j++] = (v and 0xff).toByte()
			out[j++] = ((v ushr 8) and 0xff).toByte()
		}
		return out
	}

	companion object {
		private const val TAG = "PineNeuralTts"
	}
}
